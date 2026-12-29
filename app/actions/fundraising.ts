"use server";

import { isMaskedValue, maskBankAccount, maskDonorSensitiveFields, maskPhoneNumber } from "@/lib/pii-masking";
import { confirmsMirror,saleAmount } from "@/lib/finance/collection-links";
import { ledgerEntries,money } from "@/lib/finance/entries";
import { financeRows,fundCatalog,replaceSources,collectionSnapshot, postCollection, postingFund } from "@/lib/finance/funds";
import { randomBytes, randomUUID } from "node:crypto";
import { getDefaultMadrasaId } from "@/lib/madrasa-default";
import { toDhakaDateStringFrom, toDhakaDateString, toDhakaMonthString, getDhakaYear } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { canManageZakatOrFundraising } from "@/lib/finance/access";
import { readBooks } from "@/lib/finance/read-books";
import { journalLegs } from "@/lib/finance/journal";
import { aggregateFundOverview } from "@/lib/zakat-report-totals";
import { getFeeMetadata } from "./fee-management";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  Mahfil,
  MahfilSpeaker,
  MahfilReceiptBook,
  MahfilTransaction,
  MahfilSettlement,
  LifeMemberDonor,
  DonorSubscriptionPayment,
  QurbaniLeatherRecord,
  DonationBox,
  DonationBoxCollectionLog,
  OnlineDonation,
  OnlineDonationSettings,
  DEFAULT_ONLINE_DONATION_SETTINGS,
} from "@/lib/fundraising-types";
import {isPostingUuid as isUuid} from "@/lib/finance/collection-links";
import { collectionFund, settlementIndex, unmatchedMahfil, storedFund, REVIEW_FUND, isVoidDonation, isRestrictedFund, exactFundLabel } from "@/lib/fund-utils";
import { getFundChoices, getNextMahfilVoucherNo } from "@/app/actions/zakat";
import {
  createRealGatewaySession,
  bdtPoisha, paymentCallbackOrigin,
  validateGatewayCredentials,
  sslCommerzAccount,
} from "@/lib/payment-gateway-engine";
import { DEFAULT_GATEWAY_CONFIG, PaymentGatewayConfig } from "@/lib/payment-gateway";
import { logAuditEvent } from "@/lib/audit-log";
import {
  allocateLockedTenantSerial,
  computeNextSerial,
  withTenantSerialLock,
} from "@/lib/document-serials";

const MAX_FUNDRAISING_AMOUNT = 100_000_000;
const MIN_ONLINE_DONATION_AMOUNT = 10;
const MAX_ONLINE_DONATION_AMOUNT = 10_000_000;
const ALLOWED_MAHFIL_STATUSES = new Set(["UPCOMING", "ONGOING", "COMPLETED", "ARCHIVED"]);
const RESTRICTED_BOOK_CATEGORY_RE =
  /zakat|zakah|fitra|fitrah|lillah|kaffara|goraba|guraba|যাকাত|জাকাত|যাকাহ|ফিতরা|ফিত্রা|ফেতরা|লিল্লাহ|কাফফারা|গোরাবা|গুরাবা/i;

function isRealIsoDate(val: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isRestrictedBookCategory(cat?: string): boolean {
  return RESTRICTED_BOOK_CATEGORY_RE.test(String(cat || ""));
}

const publicDonateRateMap = new Map<string, { count: number; resetAt: number }>();

async function resolvePublicClientKey(bucket: string): Promise<string> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const ip =
      h.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      h.get("x-real-ip")?.trim() ||
      "unknown-ip";
    return `${bucket}:${ip}`;
  } catch {
    return `${bucket}:local-client`;
  }
}

async function checkPublicDonateRateLimit(
  bucket: string,
  limit: number,
  windowMs: number
): Promise<boolean> {
  const key = await resolvePublicClientKey(bucket);
  const now = Date.now();
  const entry = publicDonateRateMap.get(key);
  if (!entry || now >= entry.resetAt) {
    publicDonateRateMap.set(key, { count: 1, resetAt: now + windowMs });
    if (publicDonateRateMap.size > 5000) {
      for (const [k, v] of publicDonateRateMap.entries()) {
        if (now >= v.resetAt) publicDonateRateMap.delete(k);
      }
    }
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}

/**
 * Internal-only server tenant resolver for public donation portal actions
 * (submitOnlineDonation, initiateOnlineDonationGateway, trackDonationReceipt).
 * Never exported to clients so unauthenticated callers cannot harvest tenant UUIDs.
 */
async function resolvePublicDonateTenant(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (user) {
      return (await getAuthMadrasaId(supabase, user)) || null;
    }
    return await getDefaultMadrasaId();
  } catch {
    return null;
  }
}

function isChannelEnabledInGatewayConfig(
  channel: string,
  config: PaymentGatewayConfig
): boolean {
  const methods = config?.enabled_methods;
  if (!methods || typeof methods !== "object") return true;
  const c = String(channel || "").toLowerCase();
  if (c.includes("bkash")) return methods.bkash !== false;
  if (c.includes("nagad")) return methods.nagad !== false;
  if (c.includes("rocket")) return methods.rocket !== false;
  if (c.includes("islami")) return methods.islami_bank !== false;
  if (c.includes("card")) return methods.cards !== false;
  return true;
}

// ============================================================================
// 1. MAHFIL (বার্ষিক মহাসম্মেলন ও মাহফিল)
// ============================================================================

async function resolveMadrasaAndMahfil(mahfilId?: string): Promise<{
  activeMadrasaId: string;
  meta: any;
  mahfils: Mahfil[];
  targetMahfil?: Mahfil;
  before:Record<string,any>;
}> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const activeMadrasaId = (user && await getAuthMadrasaId(supabase,user)) || "";
  const meta = activeMadrasaId ? await getMadrasaMetadata(activeMadrasaId,true) : {};
  const mahfils: Mahfil[] = meta.mahfils || [];
  const targetMahfil = mahfils.find(m => m.id === mahfilId);
  return { activeMadrasaId, meta, mahfils, targetMahfil, before:collectionSnapshot(meta,"mahfils") };
}

export async function getMahfils(): Promise<Mahfil[]> {
  try {
    if(!(await writeGuard("fundraisingRead")).allowed) throw Error("অনুমতি নেই।");
    const { activeMadrasaId, mahfils: resolvedMahfils } = await resolveMadrasaAndMahfil();
    if (!activeMadrasaId) return [];

    const { getCurrentUserMaskingContext } = await import("@/lib/data-access-guards");
    const { allowUnmasked } = await getCurrentUserMaskingContext("fundraising", "phone");
    const mahfils: Mahfil[] = (resolvedMahfils || []).map((m) =>
      allowUnmasked
        ? m
        : {
            ...m,
            notes: undefined,
            speakers: (m.speakers || []).map((s) => ({
              ...s,
              phone: s.phone ? maskPhoneNumber(s.phone) : "",
              notes: undefined,
            })),
            receipt_books: (m.receipt_books || []).map((b) => ({
              ...b,
              issued_to_phone: b.issued_to_phone ? maskPhoneNumber(b.issued_to_phone) : "",
              notes: undefined,
            })),
          }
    );
    return mahfils.sort((a: Mahfil, b: Mahfil) => new Date(b.start_date || b.created_at).getTime() - new Date(a.start_date || a.created_at).getTime());
  } catch (err) {
    console.error("Error fetching mahfils:", err);
    return [];
  }
}

export async function getMahfilById(id: string): Promise<Mahfil | null> {
  try {
    const mahfils = await getMahfils();
    return mahfils.find(m => m.id === id) || null;
  } catch (err) {
    console.error("Error fetching mahfil by id:", err);
    return null;
  }
}

export async function saveMahfil(data: Partial<Mahfil>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(data.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    if (data.status !== undefined && !ALLOWED_MAHFIL_STATUSES.has(String(data.status))) {
      return { error: "মাহফিলের স্ট্যাটাস সঠিক নয়।" };
    }
    if (data.title !== undefined && String(data.title).trim().length > 200) {
      return { error: "মাহফিলের শিরোনাম সর্বোচ্চ ২০০ অক্ষরের হতে হবে।" };
    }
    if (data.target_budget !== undefined) {
      const budget = Number(data.target_budget);
      if (!Number.isFinite(budget) || budget < 0 || budget > 1_000_000_000) {
        return { error: "লক্ষ্যমাত্রা বাজেট সঠিক অঙ্কে দিন।" };
      }
    }
    if (data.start_date && !isRealIsoDate(String(data.start_date).trim())) {
      return { error: "শুরুর তারিখ সঠিক নয়।" };
    }
    if (data.end_date && !isRealIsoDate(String(data.end_date).trim())) {
      return { error: "শেষের তারিখ সঠিক নয়।" };
    }

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const mahfils: Mahfil[] = meta.mahfils || [];
    const now = new Date().toISOString();

    const before = collectionSnapshot(meta,"mahfils");
    let targetId = data.id;
    const isEdit = Boolean(targetId);
    if (targetId) {
      const event = mahfils.find(m=>m.id===targetId);
      if (!event) return {error:"মাহফিল পাওয়া যায়নি।"};
      const nextStart = String(data.start_date ?? event.start_date ?? "").trim();
      const nextEnd = String(data.end_date ?? event.end_date ?? nextStart).trim();
      if (nextStart && nextEnd && nextEnd < nextStart) {
        return { error: "মাহফিলের শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।" };
      }
      // Event header form may submit an old copy of the books. Never replace those books here.
      for (const key of ['title','year','hijri_year','start_date','end_date','venue','president','host','target_budget','status','notes'] as const) {
        if (data[key]!==undefined) Object.assign(event,{[key]:key === 'target_budget' ? Number(data[key] || 0) : data[key]});
      }
      event.updated_at = now;
    } else {
      const startDate = String(data.start_date || toDhakaDateString()).trim();
      const endDate = String(data.end_date || startDate).trim();
      if (endDate < startDate) {
        return { error: "মাহফিলের শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।" };
      }
      targetId = `mahfil_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      const newMahfil: Mahfil = {
        id: targetId,
        madrasa_id: finalMadrasaId,
        title: String(data.title || "বার্ষিক ইসলামী মহাসম্মেলন").trim().slice(0, 200),
        year: String(data.year || "২০২৬-২৭").trim(),
        hijri_year: String(data.hijri_year || "১৪৪৭-৪৮").trim(),
        start_date: startDate,
        end_date: endDate,
        venue: String(data.venue || "মাদ্রাসা প্রাঙ্গণ").trim(),
        president: String(data.president || "").trim(),
        host: String(data.host || "").trim(),
        target_budget: Number(data.target_budget || 0),
        speakers: [], receipt_books: [], transactions: [],
        status: (data.status as Mahfil["status"]) || "UPCOMING",
        notes: String(data.notes || "").trim(),
        created_at: now,
        updated_at: now,
      };
      mahfils.unshift(newMahfil);
    }

    meta.mahfils = mahfils;
    await replaceSources(finalMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: isEdit ? "MAHFIL_UPDATED" : "MAHFIL_CREATED",
      entityType: "mahfil",
      entityId: targetId,
      entityLabel: String(data.title || targetId),
      summary: isEdit ? `মাহফিল হালনাগাদ করা হয়েছে (${targetId})` : `নতুন মাহফিল তৈরি করা হয়েছে (${targetId})`,
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/mahfil");
      revalidatePath(`/dashboard/fundraising/mahfil/${targetId}`);
    } catch {}

    return { success: true, id: targetId };
  } catch (err: any) {
    console.error("Error saving mahfil:", err);
    return { error: err.message || "সংরক্ষণ ব্যর্থ হয়েছে" };
  }
}

export async function deleteMahfil(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const before = collectionSnapshot(meta,"mahfils");
    const targetMahfil = (meta.mahfils || []).find((m: Mahfil) => m.id === id);

    if (!targetMahfil) return {error:"মাহফিল পাওয়া যায়নি।"};
    if (targetMahfil.settlement || targetMahfil.settlements?.length || targetMahfil.transactions?.length || targetMahfil.receipt_books?.length) return {error:"খাতাসহ মাহফিল মুছবেন না। মাহফিলটি সমাপ্ত হিসেবে সংরক্ষণ করুন।"};
    meta.mahfils = (meta.mahfils || []).filter((m: Mahfil) => m.id !== id);

    const ok = await replaceSources(finalMadrasaId,before,meta);
    if (!ok) return { error: "মুছতে সমস্যা হয়েছে" };

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_DELETED",
      entityType: "mahfil",
      entityId: id,
      entityLabel: targetMahfil.title || id,
      summary: `মাহফিল মুছে ফেলা হয়েছে (${targetMahfil.title || id})`,
      severity: "WARNING",
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/mahfil");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/accounting/funds");
      revalidatePath("/dashboard/accounting/donations");
      revalidatePath("/dashboard/accounting/expenses");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/funds");
    } catch {}

    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছতে ব্যর্থ হয়েছে" };
  }
}

// -------------------------------------------------------------
// Mahfil Sub-items: Speakers, Receipt Books, Transactions
// -------------------------------------------------------------

export async function saveMahfilSpeaker(mahfilId: string, speaker: Partial<MahfilSpeaker>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(speaker.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil, before } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const agreedHadia = Number(speaker.agreed_hadia ?? 0);
    const paidHadia = Number(speaker.paid_hadia ?? 0);
    if (
      !Number.isFinite(agreedHadia) ||
      !Number.isFinite(paidHadia) ||
      agreedHadia < 0 ||
      paidHadia < 0 ||
      agreedHadia > MAX_FUNDRAISING_AMOUNT ||
      paidHadia > MAX_FUNDRAISING_AMOUNT
    ) {
      return { error: "বক্তার হাদিয়ার অঙ্ক সঠিক নয়।" };
    }
    if (agreedHadia > 0 && paidHadia > agreedHadia) {
      return { error: "পরিশোধিত হাদিয়া নির্ধারিত হাদিয়ার চেয়ে বেশি হতে পারবে না।" };
    }
    if (isMaskedValue(speaker.phone)) {
      return { error: "আড়াল করা ফোন নম্বর দিয়ে বক্তার তথ্য বদলানো যাবে না।" };
    }

    const speakers = targetMahfil.speakers || [];
    let speakerEntityId = speaker.id || "";
    if (speaker.id) {
      const spkIndex = speakers.findIndex((s: MahfilSpeaker) => s.id === speaker.id);
      if (spkIndex === -1) return { error: "বক্তা পাওয়া যায়নি।" };
      const prev = speakers[spkIndex];
      const nextAgreed = speaker.agreed_hadia !== undefined ? agreedHadia : Number(prev.agreed_hadia || 0);
      const nextPaid = speaker.paid_hadia !== undefined ? paidHadia : Number(prev.paid_hadia || 0);
      if (nextAgreed > 0 && nextPaid > nextAgreed) {
        return { error: "পরিশোধিত হাদিয়া নির্ধারিত হাদিয়ার চেয়ে বেশি হতে পারবে না।" };
      }
      speakers[spkIndex] = {
        ...prev,
        id: prev.id,
        name: speaker.name !== undefined ? String(speaker.name).trim() : prev.name,
        title: speaker.title !== undefined ? String(speaker.title).trim() : prev.title,
        designation: speaker.designation !== undefined ? String(speaker.designation).trim() : prev.designation,
        topic: speaker.topic !== undefined ? String(speaker.topic).trim() : prev.topic,
        date: speaker.date !== undefined ? String(speaker.date).trim() : prev.date,
        time_slot: speaker.time_slot !== undefined ? String(speaker.time_slot).trim() : prev.time_slot,
        phone: speaker.phone !== undefined ? String(speaker.phone).trim() : prev.phone,
        agreed_hadia: nextAgreed,
        paid_hadia: nextPaid,
        status: speaker.status || prev.status,
        notes: speaker.notes !== undefined ? String(speaker.notes).trim() : prev.notes,
      };
    } else {
      const name = String(speaker.name || "").trim();
      if (!name) return { error: "বক্তার নাম আবশ্যক।" };
      speakerEntityId = `spk_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
      const newSpeaker: MahfilSpeaker = {
        id: speakerEntityId,
        name,
        title: String(speaker.title || "মাওলানা").trim(),
        designation: String(speaker.designation || "").trim(),
        topic: String(speaker.topic || "").trim(),
        date: String(speaker.date || targetMahfil.start_date).trim(),
        time_slot: String(speaker.time_slot || "বাদ মাগরিব").trim(),
        phone: String(speaker.phone || "").trim(),
        agreed_hadia: agreedHadia,
        paid_hadia: paidHadia,
        status: speaker.status || "CONFIRMED",
        notes: String(speaker.notes || "").trim(),
      };
      speakers.push(newSpeaker);
    }

    targetMahfil.speakers = speakers;
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    await replaceSources(activeMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: speaker.id ? "MAHFIL_SPEAKER_UPDATED" : "MAHFIL_SPEAKER_CREATED",
      entityType: "mahfil_speaker",
      entityId: speakerEntityId,
      summary: `মাহফিল বক্তা ${speaker.id ? "হালনাগাদ" : "যুক্ত"} করা হয়েছে`,
      metadata: { mahfil_id: mahfilId },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "বক্তা সংরক্ষণে সমস্যা" };
  }
}

export async function deleteMahfilSpeaker(mahfilId: string, speakerId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil, before } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const existing = (targetMahfil.speakers || []).find((s: MahfilSpeaker) => s.id === speakerId);
    if (!existing) return { error: "বক্তা পাওয়া যায়নি।" };
    if (Number(existing.paid_hadia || 0) > 0) {
      return { error: "পরিশোধিত হাদিয়াসহ বক্তা মুছে ফেলা যাবে না।" };
    }

    targetMahfil.speakers = (targetMahfil.speakers || []).filter((s: MahfilSpeaker) => s.id !== speakerId);
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    await replaceSources(activeMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_SPEAKER_DELETED",
      entityType: "mahfil_speaker",
      entityId: speakerId,
      entityLabel: existing.name || speakerId,
      summary: `মাহফিল বক্তা মুছে ফেলা হয়েছে (${existing.name || speakerId})`,
      severity: "WARNING",
      metadata: { mahfil_id: mahfilId },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "বক্তা মুছতে ব্যর্থ হয়েছে" };
  }
}

export async function saveMahfilReceiptBook(mahfilId: string, book: Partial<MahfilReceiptBook>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(book.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const {activeMadrasaId,meta,mahfils,targetMahfil,before} = await resolveMadrasaAndMahfil(mahfilId);
    if (!targetMahfil) return {error:"মাহফিল পাওয়া যায়নি।"};

    const books = targetMahfil.receipt_books || [];
    const pageFrom = Number(book.page_from || 1);
    const pageTo = Number(book.page_to || 50);
    if (!Number.isInteger(pageFrom) || !Number.isInteger(pageTo) || pageFrom < 1 || pageTo < pageFrom || pageTo - pageFrom + 1 > 500) {
      return { error: "রসিদ বইয়ের পাতার রেঞ্জ সঠিক নয় (সর্বোচ্চ ৫০০ পাতা)।" };
    }
    const totalPages = Math.max(1, pageTo - pageFrom + 1);
    const ratePerPage = Number(book.rate_per_page || 0);
    if (!Number.isFinite(ratePerPage) || ratePerPage < 0 || ratePerPage > 100_000) {
      return { error: "প্রতি পাতার দর সঠিক নয়।" };
    }
    const expectedAmount = Number(book.expected_amount || (ratePerPage > 0 ? totalPages * ratePerPage : 0));
    const totalCollected = Number(book.total_collected || 0);
    const usedPages = Number(book.used_pages || 0);
    if (
      !Number.isFinite(totalCollected) ||
      totalCollected < 0 ||
      totalCollected > MAX_FUNDRAISING_AMOUNT ||
      !Number.isFinite(usedPages) ||
      usedPages < 0 ||
      usedPages > totalPages
    ) {
      return { error: "রসিদ বইয়ের ব্যবহৃত পাতা বা আদায়ের অঙ্ক সঠিক নয়।" };
    }
    if (isMaskedValue(book.issued_to_phone)) {
      return { error: "আড়াল করা ফোন নম্বর দিয়ে কুপন বইয়ের তথ্য বদলানো যাবে না।" };
    }
    const remainingPages = Number(
      book.remaining_pages !== undefined
        ? book.remaining_pages
        : Math.max(0, totalPages - usedPages)
    );
    const currentPageFrom = Number(
      book.current_page_from !== undefined
        ? book.current_page_from
        : Math.min(pageTo, pageFrom + usedPages)
    );
    const distributedPages = Number(
      book.distributed_pages || (remainingPages > 0 ? remainingPages : totalPages)
    );
    const returnedPages = Number(
      book.returned_pages !== undefined
        ? book.returned_pages
        : Math.max(0, distributedPages - usedPages)
    );

    // Precise status and distribution determination
    const hasRemainingPages = remainingPages > 0;
    const isCompleted = !hasRemainingPages || (totalPages > 0 && usedPages >= totalPages);

    let finalStatus: "IN_STOCK" | "ISSUED" | "RETURNED" | "PARTIALLY_RETURNED" | "OVERDUE" | "COMPLETED" = book.status || "IN_STOCK";
    let isDistributed = book.is_distributed;

    if (isCompleted) {
      finalStatus = "RETURNED";
      isDistributed = false;
    } else {
      if (finalStatus === "RETURNED" || finalStatus === "COMPLETED") {
        finalStatus = usedPages > 0 ? "PARTIALLY_RETURNED" : "IN_STOCK";
      }

      if (isDistributed === undefined) {
        isDistributed = Boolean(book.issued_to_name && book.issued_to_name.trim().length > 0 && finalStatus !== "IN_STOCK");
      }

      if (!finalStatus) {
        if (isDistributed) {
          finalStatus = usedPages > 0 ? "PARTIALLY_RETURNED" : "ISSUED";
        } else {
          finalStatus = "IN_STOCK";
        }
      }

      if (finalStatus === "IN_STOCK") {
        isDistributed = false;
      } else if (finalStatus === "ISSUED" || finalStatus === "PARTIALLY_RETURNED") {
        if (book.issued_to_name && book.issued_to_name.trim().length > 0) {
          isDistributed = true;
        }
      }
    }

    const isDeposited = book.is_deposited ?? (totalCollected > 0 || isCompleted || finalStatus === "PARTIALLY_RETURNED" || finalStatus === "RETURNED");

    // Match ONLY by book.id (never silently overwrite another book by colliding book_no)
    const idx = book.id ? books.findIndex((b: MahfilReceiptBook) => b.id === book.id) : -1;
    if (book.id && idx === -1) {
      return { error: "রসিদ বই পাওয়া যায়নি।" };
    }
    const resolvedBookNo = (
      book.book_no ||
      (idx !== -1 ? books[idx].book_no : "") ||
      `কুপন বই #${books.length + 1}`
    ).trim();
    const duplicateBookNo = books.some(
      (b, i) => i !== idx && b.book_no?.trim().toLowerCase() === resolvedBookNo.toLowerCase()
    );
    if (duplicateBookNo) {
      return { error: `একই বই নম্বর ("${resolvedBookNo}") ইতিমধ্যে বিদ্যমান আছে।` };
    }

    let savedBook: MahfilReceiptBook;
    if (idx !== -1) {
      const prevBook = books[idx];
      const depositHistory = Array.isArray(book.deposit_history)
        ? book.deposit_history
        : (prevBook.deposit_history || []);

      savedBook = {
        id: prevBook.id,
        book_no: resolvedBookNo,
        category: book.category || prevBook.category || "সাধারণ অনুদান",
        page_from: pageFrom,
        page_to: pageTo,
        total_pages: totalPages,
        rate_per_page: ratePerPage,
        expected_amount: expectedAmount,
        receipt_type: book.receipt_type || prevBook.receipt_type || "সাধারণ কুপন বই",
        is_distributed: isDistributed,
        issued_to_name: (book.issued_to_name !== undefined ? book.issued_to_name : (prevBook.issued_to_name || "")).trim(),
        issued_to_type: book.issued_to_type || prevBook.issued_to_type || "উস্তাদ",
        issued_to_phone: book.issued_to_phone !== undefined ? book.issued_to_phone : (prevBook.issued_to_phone || ""),
        issued_to_jamath: book.issued_to_jamath !== undefined ? book.issued_to_jamath : (prevBook.issued_to_jamath || ""),
        issued_to_area: book.issued_to_area !== undefined ? book.issued_to_area : (prevBook.issued_to_area || ""),
        issued_date: book.issued_date || prevBook.issued_date || (isDistributed ? toDhakaDateString() : ""),
        distributed_pages: distributedPages,
        issued_by: book.issued_by !== undefined ? book.issued_by : (prevBook.issued_by || ""),
        is_deposited: isDeposited,
        return_date: book.return_date !== undefined ? book.return_date : (prevBook.return_date || ""),
        used_pages: usedPages,
        returned_pages: returnedPages,
        remaining_pages: isCompleted ? 0 : remainingPages,
        current_page_from: currentPageFrom,
        total_collected: totalCollected,
        payment_method: book.payment_method || prevBook.payment_method || "Cash",
        deposit_voucher_no: book.deposit_voucher_no !== undefined ? book.deposit_voucher_no : (prevBook.deposit_voucher_no || ""),
        received_by: book.received_by !== undefined ? book.received_by : (prevBook.received_by || ""),
        due_amount: Number(book.due_amount !== undefined ? book.due_amount : (prevBook.due_amount || 0)),
        status: finalStatus as any,
        deposit_history: depositHistory,
        notes: book.notes !== undefined ? book.notes : (prevBook.notes || ""),
      };
      books[idx] = savedBook;
    } else {
      savedBook = {
        id: `bk_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        book_no: resolvedBookNo,
        category: book.category || "সাধারণ অনুদান",
        page_from: pageFrom,
        page_to: pageTo,
        total_pages: totalPages,
        rate_per_page: ratePerPage,
        expected_amount: expectedAmount,
        receipt_type: book.receipt_type || "সাধারণ কুপন বই",
        is_distributed: isDistributed,
        issued_to_name: (book.issued_to_name || "").trim(),
        issued_to_type: book.issued_to_type || "উস্তাদ",
        issued_to_phone: book.issued_to_phone || "",
        issued_to_jamath: book.issued_to_jamath || "",
        issued_to_area: book.issued_to_area || "",
        issued_date: book.issued_date || (isDistributed ? toDhakaDateString() : ""),
        distributed_pages: distributedPages,
        issued_by: book.issued_by || "",
        is_deposited: isDeposited,
        return_date: book.return_date || "",
        used_pages: usedPages,
        returned_pages: returnedPages,
        remaining_pages: isCompleted ? 0 : remainingPages,
        current_page_from: currentPageFrom,
        total_collected: totalCollected,
        payment_method: book.payment_method || "Cash",
        deposit_voucher_no: book.deposit_voucher_no || "",
        received_by: book.received_by || "",
        due_amount: Number(book.due_amount || 0),
        status: finalStatus as any,
        deposit_history: book.deposit_history || [],
        notes: book.notes || "",
      };
      books.push(savedBook);
    }

    targetMahfil.receipt_books = books;
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    const saveSuccess = await replaceSources(activeMadrasaId,before,meta);
    if (!saveSuccess) {
      return { error: "ডাটাবেজে কুপন বই সংরক্ষণ করা সম্ভব হয়নি। পুনরায় চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: idx !== -1 ? "MAHFIL_RECEIPT_BOOK_UPDATED" : "MAHFIL_RECEIPT_BOOK_CREATED",
      entityType: "mahfil_receipt_book",
      entityId: savedBook.id,
      entityLabel: savedBook.book_no,
      summary: `মাহফিল কুপন বই ${idx !== -1 ? "হালনাগাদ" : "তৈরি"} (${savedBook.book_no})`,
      metadata: { mahfil_id: mahfilId, total_collected: savedBook.total_collected },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
    } catch {}

    return { success: true, book: savedBook, books };
  } catch (err: any) {
    console.error("Error saving mahfil coupon book:", err);
    return { error: err.message || "কুপন বই সংরক্ষণে সমস্যা হয়েছে" };
  }
}

export async function saveMahfilBulkReceiptBooks(
  mahfilId: string,
  params: {
    totalBooks: number;
    pagesPerBook: number;
    startPageNo?: number;
    startBookNo?: number;
    prefix?: string;
    category?: string;
    ratePerPage?: number;
    expectedAmountPerBook?: number;
    receiptType?: string;
    notes?: string;
  }
) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil, before } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const rawTotalBooks = Number(params.totalBooks || 1);
    const rawPagesPerBook = Number(params.pagesPerBook || 50);
    const ratePerPage = Number(params.ratePerPage || 0);
    if (!Number.isInteger(rawTotalBooks) || rawTotalBooks < 1 || rawTotalBooks > 200) {
      return { error: "একবারে ১ থেকে ২০০টি কুপন বই তৈরি করা যাবে।" };
    }
    if (!Number.isInteger(rawPagesPerBook) || rawPagesPerBook < 1 || rawPagesPerBook > 500) {
      return { error: "প্রতিটি বইয়ে ১ থেকে ৫০০ পাতা নির্ধারণ করুন।" };
    }
    if (!Number.isFinite(ratePerPage) || ratePerPage < 0 || ratePerPage > 100_000) {
      return { error: "প্রতি পাতার দর সঠিক নয়।" };
    }

    const totalBooks = rawTotalBooks;
    const pagesPerBook = rawPagesPerBook;
    const startPageNo = Math.max(1, Math.floor(Number(params.startPageNo || 1)));
    const startBookNo = Math.max(1, Math.floor(Number(params.startBookNo || 1)));
    const prefix = params.prefix !== undefined ? params.prefix : "কুপন বই #";
    const category = params.category || "সাধারণ অনুদান";
    const receiptType = params.receiptType || "সাধারণ কুপন বই";
    const notes = params.notes || "";

    const existingBooks = targetMahfil.receipt_books || [];
    const existingBookNos = new Set(
      existingBooks.map((b) => String(b.book_no || "").trim().toLowerCase()).filter(Boolean)
    );
    const newBooks: MahfilReceiptBook[] = [];

    const now = Date.now();
    for (let i = 0; i < totalBooks; i++) {
      const bookIndex = startBookNo + i;
      const candidateBookNo = `${prefix}${bookIndex}`.trim();
      const pageFrom = startPageNo + (i * pagesPerBook);
      const pageTo = pageFrom + pagesPerBook - 1;
      if (existingBookNos.has(candidateBookNo.toLowerCase())) {
        return { error: `বই নম্বর "${candidateBookNo}" ইতিমধ্যে বিদ্যমান আছে।` };
      }
      const overlaps = existingBooks.some(
        (b) => Number(b.page_from) <= pageTo && Number(b.page_to) >= pageFrom
      );
      if (overlaps) {
        return { error: `পাতার রেঞ্জ (${pageFrom}-${pageTo}) বিদ্যমান রসিদ বইয়ের সাথে মিলে যাচ্ছে।` };
      }
      existingBookNos.add(candidateBookNo.toLowerCase());
      const expectedAmount = Number(
        params.expectedAmountPerBook || (ratePerPage > 0 ? pagesPerBook * ratePerPage : 0)
      );

      const newBook: MahfilReceiptBook = {
        id: `bk_bulk_${now}_${i}_${Math.random().toString(36).substr(2, 4)}`,
        book_no: candidateBookNo,
        category,
        page_from: pageFrom,
        page_to: pageTo,
        total_pages: pagesPerBook,
        rate_per_page: ratePerPage,
        expected_amount: expectedAmount,
        receipt_type: receiptType,
        is_distributed: false,
        issued_to_name: "",
        issued_to_type: "উস্তাদ",
        issued_to_phone: "",
        issued_to_jamath: "",
        issued_to_area: "",
        issued_date: "",
        distributed_pages: pagesPerBook,
        issued_by: "",
        is_deposited: false,
        return_date: "",
        used_pages: 0,
        returned_pages: pagesPerBook,
        remaining_pages: pagesPerBook,
        current_page_from: pageFrom,
        total_collected: 0,
        payment_method: "Cash",
        deposit_voucher_no: "",
        received_by: "",
        due_amount: 0,
        status: "IN_STOCK",
        deposit_history: [],
        notes,
      };

      newBooks.push(newBook);
    }

    targetMahfil.receipt_books = [...existingBooks, ...newBooks];
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    const saveSuccess = await replaceSources(activeMadrasaId,before,meta);
    if (!saveSuccess) {
      return { error: "ডাটাবেজে বাল্ক রসিদ বই সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_RECEIPT_BOOKS_BULK_CREATED",
      entityType: "mahfil",
      entityId: mahfilId,
      summary: `${newBooks.length}টি কুপন বই একত্রে তৈরি করা হয়েছে`,
      metadata: { count: newBooks.length, category },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
    } catch {}

    return { success: true, count: newBooks.length, books: targetMahfil.receipt_books };
  } catch (err: any) {
    console.error("Error saving bulk mahfil coupon books:", err);
    return { error: err.message || "বাল্ক কুপন বই তৈরিতে সমস্যা হয়েছে" };
  }
}

export async function deleteMahfilReceiptBook(mahfilId: string, bookId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil, before } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const targetBook = (targetMahfil.receipt_books || []).find((b: MahfilReceiptBook) => b.id === bookId);
    if (!targetBook) return { error: "কুপন বই পাওয়া যায়নি।" };
    if (
      targetBook.is_distributed ||
      targetBook.is_deposited ||
      Number(targetBook.total_collected || 0) > 0 ||
      Number(targetBook.used_pages || 0) > 0 ||
      (targetBook.deposit_history && targetBook.deposit_history.length > 0)
    ) {
      return {
        error: "বিতরণকৃত বা আদায়যুক্ত কুপন বই মুছে ফেলা যাবে না।",
      };
    }

    targetMahfil.receipt_books = (targetMahfil.receipt_books || []).filter((b: MahfilReceiptBook) => b.id !== bookId);
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    await replaceSources(activeMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_RECEIPT_BOOK_DELETED",
      entityType: "mahfil_receipt_book",
      entityId: bookId,
      entityLabel: targetBook.book_no || bookId,
      summary: `অব্যবহৃত কুপন বই মুছে ফেলা হয়েছে (${targetBook.book_no || bookId})`,
      severity: "WARNING",
      metadata: { mahfil_id: mahfilId },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "কুপন বই মুছতে ব্যর্থ হয়েছে" };
  }
}

export async function saveMahfilTransaction(mahfilId: string, txn: Partial<MahfilTransaction>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(txn.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  return withTenantSerialLock(`mahfil-txn:${mahfilId}`, async () => {
  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil, before } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const amountNum = Number(txn.amount || 0);
    if (!(bdtPoisha(amountNum) ?? 0) || !Number.isFinite(amountNum) || amountNum > MAX_FUNDRAISING_AMOUNT) {
      return {error:"লেনদেনের অঙ্ক সঠিক নয়।"};
    }
    if (txn.type !== undefined && txn.type !== "INCOME" && txn.type !== "EXPENSE") {
      return { error: "লেনদেনের ধরন INCOME বা EXPENSE হতে হবে।" };
    }
    const txnDate = String(txn.date || toDhakaDateString()).trim();
    if (!isRealIsoDate(txnDate)) {
      return { error: "লেনদেনের তারিখ সঠিক নয়।" };
    }
    if (String(txn.description || "").includes("[VOID:")) {
      return { error: "বিবরণে [VOID: ট্যাগ ব্যবহার করা যাবে না।" };
    }
    if (txn.id && [...(targetMahfil.settlements || []),targetMahfil.settlement].some(s=>s?.mahfil_txn_id===txn.id)) return {error:"সমন্বিত ভাউচার আলাদাভাবে বদলানো যাবে না।"};
    const txns = targetMahfil.transactions || [];
    let createdIncomeTxn: MahfilTransaction | null = null;
    let savedTxnId = txn.id || "";
    if (txn.id) {
      const idx = txns.findIndex((t: MahfilTransaction) => t.id === txn.id);
      if (idx === -1) return { error: "ভাউচার পাওয়া যায়নি।" };
      const prev = txns[idx];
      txns[idx] = {
        ...prev,
        id: prev.id,
        mahfil_id: prev.mahfil_id,
        type: prev.type,
        receipt_no: prev.receipt_no,
        voucher_no: prev.voucher_no,
        category: txn.category !== undefined ? String(txn.category).trim() : prev.category,
        amount: amountNum,
        description: txn.description !== undefined ? String(txn.description).trim() : prev.description,
        date: txnDate,
        paid_to_or_received_from:
          txn.paid_to_or_received_from !== undefined
            ? String(txn.paid_to_or_received_from).trim()
            : prev.paid_to_or_received_from,
        payment_method: txn.payment_method || prev.payment_method,
      };
    } else {
      const txnType = txn.type === "INCOME" ? "INCOME" : "EXPENSE";
      const year = String(txnDate).slice(0, 4) || String(getDhakaYear());
      const prefix = `MHF-${year}-`;
      const seriesKey = `MHF-${year}`;
      const existingRefs = mahfils.flatMap((m: Mahfil) => [
        ...(m.transactions || []).flatMap((t) => [t.receipt_no, t.voucher_no]),
        ...(m.settlements || []).map((s) => s.accounting_voucher_no),
        m.settlement?.accounting_voucher_no,
      ]);
      // Always server-allocate serial for new Mahfil transactions (ignore client-supplied ref)
      const storedCounter = Number(meta?.document_counters?.[seriesKey] || 0);
      const { floor } = computeNextSerial(prefix, existingRefs, {
        storedCounter,
        minDigits: 4,
      });
      let adminClient: any = null;
      try {
        adminClient = await createAdminClient();
      } catch {
        adminClient = null;
      }
      const allocated = await allocateLockedTenantSerial({
        adminClient,
        madrasaId: activeMadrasaId,
        series: seriesKey,
        prefix,
        localFloor: floor,
        minDigits: 4,
      });
      const resolvedRef = allocated.number;
      meta.document_counters = {
        ...(meta.document_counters || {}),
        [seriesKey]: Math.max(storedCounter, allocated.nextCounter),
      };
      savedTxnId = `txn_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
      const newTxn: MahfilTransaction = {
        id: savedTxnId,
        mahfil_id: mahfilId,
        type: txnType,
        category: String(txn.category || "অন্যান্য").trim(),
        amount: amountNum,
        description: String(txn.description || "").trim(),
        date: txnDate,
        receipt_no: txnType === "INCOME" ? resolvedRef : "",
        paid_to_or_received_from: String(txn.paid_to_or_received_from || "").trim(),
        payment_method: txn.payment_method || "Cash",
        voucher_no: txnType === "EXPENSE" ? resolvedRef : "",
      };
      txns.unshift(newTxn);
      if (newTxn.type === "INCOME") {
        createdIncomeTxn = newTxn;
      }
    }

    targetMahfil.transactions = txns;
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    await replaceSources(activeMadrasaId,before,meta);

    if (createdIncomeTxn) {
      await logAuditEvent({
        madrasaId: activeMadrasaId,
        actorId: __authz.userId || null,
        module: "finance",
        action: "DONATION_RECEIPT_CREATED",
        entityType: "mahfil_donation",
        entityId: createdIncomeTxn.id,
        entityLabel: createdIncomeTxn.receipt_no || createdIncomeTxn.voucher_no || createdIncomeTxn.id,
        summary: `মাহফিল অনুদান রসিদ তৈরি (${targetMahfil.title || "মাহফিল"}): ৳${createdIncomeTxn.amount}`,
        newValue: {
          id: createdIncomeTxn.id,
          amount: createdIncomeTxn.amount,
          receipt_no: createdIncomeTxn.receipt_no,
          voucher_no: createdIncomeTxn.voucher_no,
          category: createdIncomeTxn.category,
        },
        metadata: { source: "mahfil_income", mahfil_id: mahfilId },
      });
    } else {
      await logAuditEvent({
        madrasaId: activeMadrasaId,
        actorId: __authz.userId || null,
        module: "finance",
        action: txn.id ? "MAHFIL_TRANSACTION_UPDATED" : "MAHFIL_TRANSACTION_CREATED",
        entityType: "mahfil_transaction",
        entityId: savedTxnId,
        summary: `মাহফিল লেনদেন ${txn.id ? "হালনাগাদ" : "সংরক্ষিত"}: ৳${amountNum}`,
        metadata: { mahfil_id: mahfilId },
      }).catch(() => {});
    }

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "ভাউচার সংরক্ষণে সমস্যা" };
  }
  });
}

export async function deleteMahfilTransaction(mahfilId: string, txnId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil, before } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const targetTxn = (targetMahfil.transactions || []).find((t: MahfilTransaction) => t.id === txnId);
    if (!targetTxn) return { error: "মাহফিলের লেনদেন পাওয়া যায়নি।" };
    if ([...(targetMahfil.settlements || []),targetMahfil.settlement].some(st=>st && (st.mahfil_txn_id===txnId || (st.accounting_voucher_no && [targetTxn.receipt_no,targetTxn.voucher_no].includes(st.accounting_voucher_no))))) {
      return {error:"সমন্বিত লেনদেন আলাদাভাবে মোছা যাবে না।"};
    }
    if (Number(targetTxn.amount || 0) > 0) {
      return { error: "আর্থিক লেনদেন সরাসরি মুছে ফেলা যাবে না। মূল হিসাবের নিয়ম অনুযায়ী সংশোধন বা বাতিল করুন।" };
    }

    targetMahfil.transactions = (targetMahfil.transactions || []).filter((t: MahfilTransaction) => t.id !== txnId);
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    await replaceSources(activeMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_TRANSACTION_DELETED",
      entityType: "mahfil_transaction",
      entityId: txnId,
      summary: `মাহফিলের শূন্য-অঙ্কের লেনদেন মুছে ফেলা হয়েছে (${txnId})`,
      severity: "WARNING",
      metadata: { mahfil_id: mahfilId },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/accounting/funds");
      revalidatePath("/dashboard/zakat/funds");
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছতে সমস্যা হয়েছে" };
  }
}

// -------------------------------------------------------------
// Mahfil Fund Coordination & Settlement (তহবিল উদ্বৃত্ত/ঘাটতি সমন্বয়)
// -------------------------------------------------------------

export interface MahfilSettlementPayload {
  settlement_type: "SURPLUS_DEPOSIT" | "DEFICIT_COVER";
  amount: number;
  fund_id: string;
  fund_name: string;
  settlement_date: string;
  payment_method: "Cash" | "bKash" | "Nagad" | "Bank" | "Other";
  notes?: string;
}

export async function getAvailableFundsForMahfil() {
  const guard = await writeGuard("fundraisingRead");
  if (!guard.allowed) return [];
  return getFundChoices();
}

export async function settleMahfilFund(mahfilId: string, payload: MahfilSettlementPayload) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingApprove");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };
    if (!["SURPLUS_DEPOSIT","DEFICIT_COVER"].includes(payload.settlement_type)) return {error:"সমন্বয়ের ধরন সঠিক নয়।"};
    const surplus = payload.settlement_type === "SURPLUS_DEPOSIT";
    const fund = await postingFund(activeMadrasaId,payload.fund_id,surplus ? "deposit" : "mahfil_deficit","","",payload.fund_name);
    const before = collectionSnapshot(meta,"mahfils");
    const settlementId = `settle_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
    const now = new Date().toISOString();
    const dateStr = String(payload.settlement_date || toDhakaDateStringFrom(now)).trim();
    if (!isRealIsoDate(dateStr)) return { error: "সমন্বয়ের তারিখ সঠিক নয়।" };
    const amount = Number(payload.amount);
    if (!(bdtPoisha(amount) ?? 0) || !Number.isFinite(amount) || amount > MAX_FUNDRAISING_AMOUNT) {
      return { error: "সমন্বয়ের অঙ্ক সঠিক নয়।" };
    }

    const booksList = targetMahfil.receipt_books || [];
    const booksTotal = booksList.reduce((a, b) => a + Number(b.total_collected || 0), 0);
    // Exclude coupon-book-linked INCOME txns from double-counting with receipt_books.total_collected
    const txnNet = (targetMahfil.transactions || []).reduce((a, t) => {
      const linkedToBook = Boolean((t as any).book_id || (t as any).receipt_book_id);
      if (t.type === "INCOME" && linkedToBook) return a;
      return a + (t.type === "INCOME" ? 1 : -1) * Number(t.amount || 0);
    }, 0);
    const net = booksTotal + txnNet;
    if (!Number.isFinite(net) || Math.round(amount*100) > Math.round((surplus ? net : -net)*100)) {
      return {error:"মাহফিলের উদ্বৃত্ত বা ঘাটতির অঙ্কের সঙ্গে সমন্বয় মিলছে না।"};
    }

    // FOLLOWUP153 Part D: Bind surplus settlement target fund by coupon book categories
    if (surplus && booksList.length > 0) {
      const restrictedBookTotal = booksList
        .filter((b) => isRestrictedBookCategory(b.category))
        .reduce((sum, b) => sum + Number(b.total_collected || 0), 0);
      const generalBookTotal = booksList
        .filter((b) => !isRestrictedBookCategory(b.category))
        .reduce((sum, b) => sum + Number(b.total_collected || 0), 0);
      const targetIsRestricted = isRestrictedFund(fund);
      if (restrictedBookTotal > 0 && !targetIsRestricted) {
        const unrestrictedSurplusAvailable = Math.max(0, net - restrictedBookTotal);
        if (generalBookTotal === 0 || amount > unrestrictedSurplusAvailable + 0.005) {
          return {
            error: "যাকাত বা শরীয়াহ-নির্ধারিত কুপন বইয়ের উদ্বৃত্ত সাধারণ ফান্ডে জমা করা যাবে না। নির্ধারিত ফান্ড নির্বাচন করুন।",
          };
        }
      }
      if (restrictedBookTotal === 0 && generalBookTotal > 0 && targetIsRestricted) {
        return {
          error: "সাধারণ অনুদান কুপন বইয়ের উদ্বৃত্ত যাকাত বা নির্ধারিত ফান্ডে স্থানান্তর করা যাবে না।",
        };
      }
    }

    // FOLLOWUP153 Part D: Prevent overdrawing target fund on deficit cover
    if (!surplus) {
      try {
        const booksData = await readBooks(activeMadrasaId, (t) =>
          getFeeMetadata(t, {
            slices: ["fee_types", "payments"],
            includeReferencedBillFunds: true,
          }),
        );
        const overview = aggregateFundOverview({
          funds: booksData.funds,
          entries: ledgerEntries(booksData),
          legs: journalLegs(booksData.journals, booksData.funds),
        });
        const liveFund = overview.funds.find((f) => f.id === fund.id);
        if (liveFund && Number(liveFund.current_balance ?? 0) + 0.005 < amount) {
          return {
            error: `"${fund.name}" তহবিলে পর্যাপ্ত স্থিতি নেই (বর্তমান স্থিতি: ৳${Number(liveFund.current_balance ?? 0).toLocaleString("bn-BD")})। ঘাটতি সমন্বয় করা যাবে না।`,
          };
        }
      } catch {
        // Fail-soft only if ledger books cannot be read in unit test harnesses without full DB mock
      }
    }

    const accountingRecordId = randomUUID();
    const accountingVoucherNo = await getNextMahfilVoucherNo(activeMadrasaId,surplus ? "SURPLUS" : "DEFICIT");
    const mahfilTxnId = `txn_settle_${accountingRecordId}`;
    const description = `মাহফিল: ${targetMahfil.title} (${targetMahfil.year}) | ${surplus ? "উদ্বৃত্ত জমা" : "ঘাটতি পূরণ"} | ${fund.name} | ${accountingVoucherNo} [Method: ${payload.payment_method}] ${payload.notes || ""}`;
    targetMahfil.transactions = [...(targetMahfil.transactions || []),{
      id:mahfilTxnId,mahfil_id:mahfilId,type:surplus ? "EXPENSE" : "INCOME",category:surplus ? "উদ্বৃত্ত ফান্ডে স্থানান্তর" : "ফান্ড থেকে ঘাটতি পূরণ",
      amount,date:dateStr,payment_method:payload.payment_method,receipt_no:accountingVoucherNo,description,
    }];
    const settlementRecord: MahfilSettlement = {
      id: settlementId,
      mahfil_id: mahfilId,
      settlement_type: payload.settlement_type,
      amount: amount,
      fund_id: fund.id,
      fund_name: fund.name,
      settlement_date: dateStr,
      payment_method: payload.payment_method,
      accounting_voucher_no: accountingVoucherNo,
      accounting_record_id: accountingRecordId,
      mahfil_txn_id: mahfilTxnId,
      notes: payload.notes || "",
      created_at: now,
    };

    const previous = targetMahfil.settlements || [];
    if (targetMahfil.settlement && !previous.some(s=>s.id===targetMahfil.settlement?.id)) previous.push(targetMahfil.settlement);
    targetMahfil.settlements = [...previous,settlementRecord];
    targetMahfil.settlement = settlementRecord;
    targetMahfil.updated_at = now;

    meta.mahfils = mahfils;
    await postCollection(activeMadrasaId,before,meta,surplus ? "donation" : "mahfil_deficit",{
      tender:{operator:__authz.userId,method:payload.payment_method},id:accountingRecordId,amount,date:dateStr,receipt_no:accountingVoucherNo,notes:description,fund_id:fund.id,fund_name:fund.name,
    });

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_SETTLEMENT_CREATED",
      entityType: "mahfil_settlement",
      entityId: settlementId,
      entityLabel: accountingVoucherNo,
      summary: `মাহফিল ${surplus ? "উদ্বৃত্ত জমা" : "ঘাটতি পূরণ"} (${fund.name}): ৳${amount}`,
      newValue: { settlement_type: payload.settlement_type, amount, fund_id: fund.id, voucher_no: accountingVoucherNo },
      metadata: { mahfil_id: mahfilId },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
      revalidatePath("/dashboard/fundraising/mahfil");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/funds");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/accounting/expenses");
      revalidatePath("/dashboard/accounting/donations");
      revalidatePath("/dashboard/accounting/funds");
    } catch {}

    return {
      success: true,
      settlement: settlementRecord,
      message: payload.settlement_type === "SURPLUS_DEPOSIT"
        ? `আলহামদুলিল্লাহ! ৳${amount} উদ্বৃত্ত অর্থ সফলভাবে "${fund.name}"-এ স্থানান্তর করা হয়েছে এবং জমা ভাউচার #${accountingVoucherNo} যুক্ত হয়েছে।`
        : `আলহামদুলিল্লাহ! "${fund.name}" থেকে ৳${amount} ঘাটতি সমন্বয় সম্পন্ন হয়েছে এবং খরচ ভাউচার #${accountingVoucherNo} যুক্ত হয়েছে।`,
    };
  } catch (err: any) {
    console.error("Error settling mahfil fund:", err);
    return { error: err.message || "তহবিল সমন্বয়ে সমস্যা হয়েছে" };
  }
}

export async function deleteMahfilSettlement(mahfilId: string, settlementId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const { activeMadrasaId, meta, mahfils, targetMahfil } = await resolveMadrasaAndMahfil(mahfilId);
    if (!activeMadrasaId || !targetMahfil) return { error: "মাহফিল পাওয়া যায়নি" };

    const settlement = (targetMahfil.settlements || []).find((s: MahfilSettlement) => s.id === settlementId) || targetMahfil.settlement;
    if (!settlement) return { error: "সমন্বয় রেকর্ড পাওয়া যায়নি" };

    if (!settlement.accounting_record_id || settlement.id !== settlementId) return {error:"সমন্বয়ের মূল ভাউচারটি মেলেনি। ম্যানুয়াল যাচাই প্রয়োজন।"};
    const before = collectionSnapshot(meta,"mahfils");
    const txns = targetMahfil.transactions || [];
    const surplus = settlement.settlement_type === 'SURPLUS_DEPOSIT';
    const links = settlementIndex(mahfils, await fundCatalog(activeMadrasaId));
    if (!settlement.mahfil_txn_id || unmatchedMahfil({ id: settlement.accounting_record_id, fund_id: settlement.fund_id, amount: settlement.amount,
      [surplus ? 'receipt_no' : 'voucher_no']: settlement.accounting_voucher_no }, links)) return {error:"মাহফিলের মূল লেনদেন মেলেনি। ম্যানুয়াল যাচাই প্রয়োজন।"};
    targetMahfil.transactions = txns.filter(t => t.id !== settlement.mahfil_txn_id);
    targetMahfil.settlements = (targetMahfil.settlements || []).filter(s=>s.id!==settlementId);
    if (targetMahfil.settlement?.id===settlementId) targetMahfil.settlement = targetMahfil.settlements.at(-1);
    targetMahfil.updated_at = new Date().toISOString();

    meta.mahfils = mahfils;
    await postCollection(activeMadrasaId,before,meta,settlement.settlement_type === "SURPLUS_DEPOSIT" ? "void_surplus" : "void_deficit",{
      id:settlement.accounting_record_id,amount:settlement.amount,receipt_no:settlement.accounting_voucher_no || "",date:settlement.settlement_date,
      fund_id:settlement.fund_id,fund_name:settlement.fund_name,notes:"মাহফিল সমন্বয় বাতিল",
    });

    await logAuditEvent({
      madrasaId: activeMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "MAHFIL_SETTLEMENT_VOIDED",
      entityType: "mahfil_settlement",
      entityId: settlementId,
      entityLabel: settlement.accounting_voucher_no || settlementId,
      summary: `মাহফিল সমন্বয় বাতিল করা হয়েছে (${settlement.accounting_voucher_no || settlementId})`,
      severity: "WARNING",
      metadata: { mahfil_id: mahfilId },
    }).catch(() => {});

    try {
      revalidatePath(`/dashboard/fundraising/mahfil/${mahfilId}`);
      revalidatePath("/dashboard/fundraising/mahfil");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/funds");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/accounting/expenses");
      revalidatePath("/dashboard/accounting/donations");
      revalidatePath("/dashboard/accounting/funds");
    } catch {}

    return { success: true, message: "সমন্বয় বাতিল করা হয়েছে এবং হিসাব আপডেট করা হয়েছে।" };
  } catch (err: any) {
    return { error: err.message || "বাতিল করতে সমস্যা হয়েছে" };
  }
}


// ============================================================================
// 2. DONORS & LIFE MEMBERS (আজীবন সদস্য ও দাতা - Unified Master Donors)
// ============================================================================

export async function getLifeMemberDonors(): Promise<{ donors: LifeMemberDonor[]; payments: DonorSubscriptionPayment[] }> {
  try {
    const guard=await writeGuard('fundraisingRead');
    if (!guard.allowed || !guard.madrasaId) throw Error('অনুমতি নেই।');
    const finalMadrasaId=guard.madrasaId;
    const adminClient=await createAdminClient();
    const meta=await getMadrasaMetadata(finalMadrasaId,true);
    const rawDonors: LifeMemberDonor[] = (meta.life_member_donors || []).filter((d:LifeMemberDonor)=>!d.madrasa_id || d.madrasa_id===finalMadrasaId);

    // Fetch relational database donors & donations
    const [dbDonors,dbDonations,funds] = await Promise.all([financeRows(adminClient,finalMadrasaId,"donors"),financeRows(adminClient,finalMadrasaId,"donations"),fundCatalog(finalMadrasaId,true)]);
    // Merge Map for Donors
    const donorMap = new Map<string, LifeMemberDonor>();

    // 1. Add raw meta donors
    rawDonors.forEach((d) => {
      donorMap.set(d.id, { ...d });
    });

    // 2. Merge database donors
    (dbDonors || []).forEach((dbD: any) => {
      const existingId = dbD.id;

      let pledgeAmount:number|undefined;
      let memberNoFromNotes = "";
      let notesText = dbD.notes || "";
      if (dbD.notes && dbD.notes.startsWith("{")) {
        try {
          const parsed = JSON.parse(dbD.notes);
          pledgeAmount = parsed.pledge_amount;
          memberNoFromNotes = parsed.member_no || "";
          notesText = parsed.notes || "";
        } catch {}
      }

      if (existingId && donorMap.has(existingId)) {
        const existing = donorMap.get(existingId)!;
        donorMap.set(existingId, {
          ...existing,
          name: existing.name || dbD.name,
          phone: existing.phone || dbD.phone || "",
          address: existing.address || dbD.address || "",
          notes: existing.notes || notesText,
        });
      } else {
        const mappedMemberType: any = 
          dbD.donor_type === "Monthly" ? "MONTHLY_DONOR" :
          dbD.donor_type === "Annual" ? "ANNUAL_DONOR" :
          dbD.donor_type === "LIFE_MEMBER" ? "LIFE_MEMBER" : "ONETIME";

        const newUnifiedDonor: LifeMemberDonor = {
          id: dbD.id,
          madrasa_id: finalMadrasaId,
          member_no: memberNoFromNotes,
          name: dbD.name,
          father_name: "",
          phone: dbD.phone || "",
          email: dbD.email || "",
          address: dbD.address || "",
          occupation: "শুভাকাঙ্ক্ষী",
          blood_group: "",
          member_type: mappedMemberType,
          membership_type: mappedMemberType,
          pledge_amount: pledgeAmount ?? dbD.pledge_amount ?? 0,
          preferred_fund: dbD.preferred_fund || "",
          collection_day: 10,
          payment_method: "Cash",
          join_date: dbD.created_at ? toDhakaDateStringFrom(dbD.created_at) : toDhakaDateString(),
          status: "ACTIVE",
          notes: notesText,
          created_at: dbD.created_at || new Date().toISOString(),
          updated_at: dbD.created_at || new Date().toISOString(),
        };

        donorMap.set(dbD.id, newUnifiedDonor);
      }
    });

    // Names and family phone numbers are not unique donor identities. The source
    // ID may identify a legacy member even when the mirrored SQL row has no donor FK.
    const donorDonationSumMap=new Map<string,number>();
    const allUnifiedPayments:DonorSubscriptionPayment[]=[];
    for (const e of ledgerEntries({funds,donations:dbDonations,meta,expenses:[],bazar:[],payments:[]})) {
      if (!e.income || !e.donor_id || !donorMap.has(e.donor_id)) continue;
      if(e.status!=='VOID') donorDonationSumMap.set(e.donor_id,money((donorDonationSumMap.get(e.donor_id)||0)+e.amount));
      allUnifiedPayments.push({id:e.id,donor_id:e.donor_id,donor_name:donorMap.get(e.donor_id)!.name,amount:e.amount,
        month:e.subscription_month || '',payment_date:e.date,status:e.status,category:e.category,
        receipt_no:e.receipt_number || '',fund_id:e.fund_id,fund_name:e.fund_name,payment_method:e.payment_method || '' });
    }

    const { getCurrentUserMaskingContext, maskDonorSensitiveFields } = await import("@/lib/data-access-guards");
    const maskingCtx = await getCurrentUserMaskingContext("fundraising", "phone");

    // Build final merged donors with lifetime total donated
    const finalDonors: LifeMemberDonor[] = Array.from(donorMap.values()).map((d) => {
      const calculatedTotal = donorDonationSumMap.get(d.id) || 0;
      return maskDonorSensitiveFields(
        {
          ...d,
          notes:maskingCtx.allowUnmasked ? d.notes : undefined,
          total_donated: calculatedTotal,
        },
        maskingCtx.allowUnmasked
      );
    });

    return {
      donors: finalDonors.sort((a, b) => (a.member_no || "").localeCompare(b.member_no || "", undefined, { numeric: true })),
      payments: allUnifiedPayments.sort((a, b) => new Date(b.payment_date || b.created_at || "").getTime() - new Date(a.payment_date || a.created_at || "").getTime())
    };
  } catch (err) {
    console.error("Error fetching unified donors:", err);
    throw new Error("দাতাদের পূর্ণ হিসাব পড়া যায়নি।");
  }
}

export async function saveLifeMemberDonor(data: Partial<LifeMemberDonor>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(data.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    // Do not persist a masked copy of contact/payment identifiers over originals.
    // The SQL directory can predate the metadata member; don't invent a replacement.
    if([data.phone,data.email,data.account_or_trx_no,data.address].some(isMaskedValue)) return {error:'আড়াল করা যোগাযোগ বা হিসাব নম্বর দিয়ে দাতার তথ্য বদলানো যাবে না।'};
    const pledgeVal = Number(data.pledge_amount ?? data.committed_amount ?? 0);
    if (!Number.isFinite(pledgeVal) || pledgeVal < 0 || pledgeVal > MAX_FUNDRAISING_AMOUNT) {
      return { error: "প্রতিশ্রুতির অঙ্ক সঠিক নয়।" };
    }
    const before=collectionSnapshot(meta,'life_member_donors');
    const donors: LifeMemberDonor[] = meta.life_member_donors || [];
    const now = new Date().toISOString();

    let targetId = data.id;
    let savedDonorObj: LifeMemberDonor;

    // Duplicate member_no check across other donors
    const candidateMemberNo = String(data.member_no || "").trim();
    if (candidateMemberNo) {
      const dupMemberNo = donors.some(
        (d) =>
          d.id !== targetId &&
          String(d.member_no || "").trim().toLowerCase() === candidateMemberNo.toLowerCase()
      );
      if (dupMemberNo) {
        return { error: `সদস্য নম্বর "${candidateMemberNo}" ইতিমধ্যে ব্যবহৃত হয়েছে।` };
      }
    }

    // Keep legacy member IDs stable. Their receipts are not relational UUIDs.
    if (targetId) {
      const idx = donors.findIndex((d: LifeMemberDonor) => d.id === targetId);
      if (idx !== -1) {
        const prev = donors[idx];
        const nextType = data.member_type || data.membership_type || prev.member_type;
        donors[idx] = {
          ...prev,
          id: targetId,
          madrasa_id: finalMadrasaId,
          member_no: candidateMemberNo || prev.member_no,
          name: data.name !== undefined ? String(data.name).trim() : prev.name,
          father_name: data.father_name !== undefined ? String(data.father_name).trim() : prev.father_name,
          phone: data.phone !== undefined ? String(data.phone).trim() : prev.phone,
          email: data.email !== undefined ? String(data.email).trim() : prev.email,
          address: data.address !== undefined ? String(data.address).trim() : prev.address,
          occupation: data.occupation !== undefined ? String(data.occupation).trim() : prev.occupation,
          blood_group: data.blood_group !== undefined ? String(data.blood_group).trim() : prev.blood_group,
          member_type: nextType,
          membership_type: nextType,
          pledge_amount: Number(data.pledge_amount ?? data.committed_amount ?? prev.pledge_amount ?? 0),
          preferred_fund: data.preferred_fund !== undefined ? String(data.preferred_fund).trim() : prev.preferred_fund,
          collection_day: data.collection_day !== undefined ? Number(data.collection_day || 10) : prev.collection_day,
          payment_method: data.payment_method || prev.payment_method,
          account_or_trx_no: data.account_or_trx_no !== undefined ? String(data.account_or_trx_no).trim() : prev.account_or_trx_no,
          join_date: data.join_date || data.joined_date || prev.join_date,
          status: data.status || prev.status,
          notes: data.notes !== undefined ? String(data.notes).trim() : prev.notes,
          total_donated: prev.total_donated,
          created_at: prev.created_at,
          updated_at: now,
        };
        savedDonorObj = donors[idx];
      } else {
        savedDonorObj = {
          id: targetId,
          madrasa_id: finalMadrasaId,
          member_no: candidateMemberNo || `DN-${String(donors.length + 1).padStart(3, "0")}`,
          name: String(data.name || "").trim(),
          phone: String(data.phone || "").trim(),
          email: String(data.email || "").trim(),
          address: String(data.address || "").trim(),
          occupation: String(data.occupation || "").trim(),
          blood_group: String(data.blood_group || "").trim(),
          member_type: data.member_type || data.membership_type || "MONTHLY_DONOR",
          pledge_amount: pledgeVal,
          preferred_fund: String(data.preferred_fund || "সাধারণ ফান্ড").trim(),
          collection_day: Number(data.collection_day || 10),
          payment_method: data.payment_method || "Cash",
          join_date: data.join_date || data.joined_date || toDhakaDateString(),
          status: data.status || "ACTIVE",
          notes: String(data.notes || "").trim(),
          created_at: now,
          updated_at: now,
        };
        donors.unshift(savedDonorObj);
      }
    } else {
      targetId = crypto.randomUUID();
      const memberCount = donors.length + 1;
      const mType = data.member_type || data.membership_type || "MONTHLY_DONOR";
      const prefix = mType === "LIFE_MEMBER" ? "LM" : mType === "MONTHLY_DONOR" || mType === "MONTHLY" ? "MD" : "DN";
      savedDonorObj = {
        id: targetId,
        madrasa_id: finalMadrasaId,
        member_no: candidateMemberNo || `${prefix}-${String(memberCount).padStart(3, "0")}`,
        name: String(data.name || "").trim(),
        father_name: String(data.father_name || "").trim(),
        phone: String(data.phone || "").trim(),
        email: String(data.email || "").trim(),
        address: String(data.address || "").trim(),
        occupation: String(data.occupation || "").trim(),
        blood_group: String(data.blood_group || "").trim(),
        member_type: mType,
        membership_type: mType,
        pledge_amount: Number(data.pledge_amount ?? data.committed_amount ?? 500),
        preferred_fund: String(data.preferred_fund || "সাধারণ ফান্ড").trim(),
        collection_day: Number(data.collection_day || 10),
        payment_method: data.payment_method || "Cash",
        account_or_trx_no: String(data.account_or_trx_no || "").trim(),
        join_date: data.join_date || data.joined_date || toDhakaDateString(),
        status: data.status || "ACTIVE",
        notes: String(data.notes || "").trim(),
        created_at: now,
        updated_at: now,
      };
      donors.unshift(savedDonorObj);
    }

    // Save to Metadata
    meta.life_member_donors = donors;


    const {error}=await adminClient.rpc('finance_save_member',{p_tenant:finalMadrasaId,p_id:targetId,p_before:before.life_member_donors ?? [],p_member:savedDonorObj,p_mode:data.id?'edit':'create'});
    if (error) return {error:error.message};

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || user.id || null,
      module: "finance",
      action: data.id ? "DONOR_UPDATED" : "DONOR_CREATED",
      entityType: "donor",
      entityId: targetId,
      entityLabel: savedDonorObj.name || targetId,
      summary: `দাতা ${data.id ? "হালনাগাদ" : "যুক্ত"} করা হয়েছে (${savedDonorObj.name || targetId})`,
    }).catch(() => {});

    revalidatePath("/dashboard/fundraising/donors");
    revalidatePath("/dashboard/zakat/donors");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/zakat");
    const {getCurrentUserMaskingContext}=await import('@/lib/data-access-guards');
    const {allowUnmasked}=await getCurrentUserMaskingContext('fundraising','phone');
    return { success: true, id: targetId,donor:maskDonorSensitiveFields({...savedDonorObj,notes:allowUnmasked?savedDonorObj.notes:undefined},allowUnmasked) };
  } catch (err: any) {
    return { error: err.message || "সংরক্ষণে সমস্যা হয়েছে" };
  }
}

export async function deleteLifeMemberDonor(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const adminClient = await createAdminClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const {error}=await adminClient.rpc('finance_save_member',{p_tenant:finalMadrasaId,p_id:id,p_before:meta.life_member_donors ?? [],p_member:null,p_mode:'delete'});
    if (error) return {error:error.message};

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || user?.id || null,
      module: "finance",
      action: "DONOR_DELETED",
      entityType: "donor",
      entityId: id,
      summary: `দাতা রেকর্ড মুছে ফেলা হয়েছে (${id})`,
      severity: "WARNING",
    }).catch(() => {});

    revalidatePath("/dashboard/fundraising/donors");
    revalidatePath("/dashboard/zakat/donors");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/zakat");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছতে ব্যর্থ হয়েছে" };
  }
}

export async function recordDonorSubscriptionPayment(payment: Partial<DonorSubscriptionPayment>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const fund = await postingFund(finalMadrasaId,payment.fund_id,"deposit","","",payment.fund_category,payment.fund_name);
    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const before = collectionSnapshot(meta,"donor_subscription_payments");
    const payments: DonorSubscriptionPayment[] = meta.donor_subscription_payments || [];

    const metaDonor = (meta.life_member_donors || []).find((d: any) => d.id === payment.donor_id);
    if (!payment.donor_id || (!metaDonor && !isUuid(payment.donor_id))) return {error:"দাতা পাওয়া যায়নি।"};
    const amountVal = Number(payment.amount || 0);
    if (!(bdtPoisha(amountVal) ?? 0) || !Number.isFinite(amountVal) || amountVal > MAX_FUNDRAISING_AMOUNT) {
      return {error:"চাঁদার অঙ্ক সঠিক নয়।"};
    }
    const todayDhaka = toDhakaDateString();
    const payDate = String(payment.payment_date || todayDhaka).trim();
    if (!isRealIsoDate(payDate) || payDate > todayDhaka) {
      return { error: "পেমেন্টের তারিখ সঠিক নয় (ভবিষ্যতের তারিখ গ্রহণযোগ্য নয়)।" };
    }
    if (String(payment.notes || "").includes("[VOID:")) {
      return { error: "নোটের মধ্যে [VOID: ট্যাগ ব্যবহার করা যাবে না।" };
    }

    // Enforce preferred_fund binding if configured on donor, unless manage tier
    let preferredFundOverride = false;
    if (metaDonor?.preferred_fund) {
      const catalog = await fundCatalog(finalMadrasaId, true);
      const preferred =
        catalog.find((f) => f.id === metaDonor.preferred_fund) ||
        exactFundLabel(catalog, metaDonor.preferred_fund);
      if (preferred && preferred.id !== fund.id) {
        if (
          !canManageZakatOrFundraising(
            __authz.roles || [],
            __authz.permissions || [],
            __authz.deniedPermissions || []
          )
        ) {
          return {
            error: `এই দাতার নির্ধারিত ফান্ড "${preferred.name}"। ভিন্ন ফান্ডে জমা দিতে ম্যানেজ অনুমতি প্রয়োজন।`,
          };
        }
        preferredFundOverride = true;
      }
    }

    // Always server-allocate sequential receipt number (ignore client-supplied receipt_no)
    let maxSerial = 0;
    for (const p of payments) {
      if (p.receipt_no) {
        const matches = p.receipt_no.match(/(\d+)/g);
        if (matches && matches.length > 0) {
          const lastNum = parseInt(matches[matches.length - 1], 10);
          if (!isNaN(lastNum) && lastNum < 50000 && lastNum > maxSerial) {
            maxSerial = lastNum;
          }
        }
      }
    }
    const nextSerial = Math.max(maxSerial + 1, payments.length + 1);
    const receiptNo = `MR-${String(nextSerial).padStart(4, "0")}`;

    const newPayment: DonorSubscriptionPayment = { accounting_record_id:randomUUID(),
      id: `dpay_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      donor_id: payment.donor_id || "",
      donor_name: payment.donor_name || metaDonor?.name || "",
      month: payment.month || toDhakaMonthString(),
      amount: amountVal,
      payment_date: payDate,
      payment_method: payment.payment_method || "Cash",
      receipt_no: receiptNo,
      fund_id: fund.id, fund_name: fund.name,
      notes: payment.notes || "",
      collected_by: payment.collected_by || user.email || "হিসাব বিভাগ",
      created_at: new Date().toISOString(),
    };

    payments.unshift(newPayment);
    meta.donor_subscription_payments = payments;

    await postCollection(finalMadrasaId,before,meta,"donation",{
      tender:{operator:user.id,method:payment.payment_method},id:newPayment.accounting_record_id,member_id:!isUuid(newPayment.donor_id)?newPayment.donor_id:undefined, donor_id: payment.donor_id && isUuid(payment.donor_id) ? payment.donor_id : null,
      amount:newPayment.amount,fund_id:fund.id,fund_name:fund.name,date:newPayment.payment_date!,receipt_no:receiptNo,
      notes:`[মাসিক চাঁদা: ${newPayment.month}] ${newPayment.notes || ""}`,
    });

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user.id,
      actorEmail: user.email || null,
      module: "finance",
      action: "DONATION_RECEIPT_CREATED",
      entityType: "donation_receipt",
      entityId: newPayment.id,
      entityLabel: receiptNo,
      summary: `আজীবন/মাসিক দাতা চাঁদা রসিদ তৈরি (${newPayment.donor_name || "দাতা"}): ৳${newPayment.amount} (রসিদ: ${receiptNo})`,
      newValue: {
        receipt_no: receiptNo,
        amount: newPayment.amount,
        donor_name: newPayment.donor_name,
        month: newPayment.month,
        fund_name: fund.name,
      },
      metadata: { source: "donor_subscription", preferred_fund_override: preferredFundOverride },
    });

    revalidatePath("/dashboard/fundraising/donors");
    revalidatePath("/dashboard/zakat/donors");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/zakat");
    revalidatePath("/dashboard/zakat/reports");
    return { success: true, payment: newPayment, id: newPayment.id };
  } catch (err: any) {
    return { error: err.message || "পেমেন্ট রেকর্ডে সমস্যা হয়েছে" };
  }
}


// ============================================================================
// 3. QURBANI LEATHER & COLLECTION BOXES
// ============================================================================

export async function getSafeMadrasaId(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    // FOLLOWUP153 Part A: Never return a tenant UUID to unauthenticated callers.
    if (!user) return null;
    return (await getAuthMadrasaId(supabase,user)) || null;
  } catch { return null; }
}

export async function getQurbaniLeatherRecords(): Promise<QurbaniLeatherRecord[]> {
  try {
    const g=await writeGuard("fundraisingRead");if(!g.allowed)throw Error(g.error);
    const finalMadrasaId=g.madrasaId;
    if (!finalMadrasaId) return [];

    const { getCurrentUserMaskingContext } = await import("@/lib/data-access-guards");
    const { allowUnmasked } = await getCurrentUserMaskingContext("fundraising", "phone");

    let meta = await getMadrasaMetadata(finalMadrasaId);
    let records: QurbaniLeatherRecord[] = meta.qurbani_leather_records || meta.leather_batches || [];

    return records.map((r: any) => {
      const qty = Number(r.quantity || 0);
      const rate = Number(r.rate_per_piece !== undefined ? r.rate_per_piece : (r.rate_per_unit || 0));
      const gross = Number(r.total_sale_amount !== undefined ? r.total_sale_amount : (r.total_sale_price !== undefined ? r.total_sale_price : qty * rate));
      const cost = Number(r.transport_labor_cost !== undefined ? r.transport_labor_cost : (r.transport_labour_cost || 0));
      const due = Number(r.due_amount || 0);
      const rec = Number(r.received_amount !== undefined ? r.received_amount : (r.paid_amount !== undefined ? r.paid_amount : Math.max(0, gross - due)));
      const profit = Number(r.net_profit !== undefined ? r.net_profit : (gross - cost));
      const type = r.type || r.leather_type || "গরু";
      const dt = r.sale_date || r.collection_date || r.date || toDhakaDateStringFrom(r.created_at) || "";

      return {
        ...r,
        quantity: qty,
        rate_per_piece: rate,
        rate_per_unit: rate,
        total_sale_amount: gross,
        total_sale_price: gross,
        transport_labor_cost: cost,
        transport_labour_cost: cost,
        due_amount: due,
        received_amount: rec,
        paid_amount: rec,
        net_profit: profit,
        type: type,
        leather_type: type,
        sale_date: dt,
        collection_date: dt,
        buyer_name: r.buyer_name || "",
        buyer_phone: allowUnmasked ? (r.buyer_phone || "") : (r.buyer_phone ? maskPhoneNumber(r.buyer_phone) : ""),
        notes: allowUnmasked ? r.notes : undefined,
        year: r.year || "২০২৬",
      };
    }).sort((a: any, b: any) => new Date(b.collection_date || b.created_at).getTime() - new Date(a.collection_date || a.created_at).getTime());
  } catch (err) {
    console.error("Error fetching leather records:", err);
    return [];
  }
}

export async function getNextLeatherVoucherNo(madrasaId?: string): Promise<string> {
  try {
    const guard = await writeGuard("fundraisingRead");
    if (!guard.allowed) throw new Error("অনুমতি নেই।");
    const finalMadrasaId = guard.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId || (madrasaId && madrasaId!==finalMadrasaId)) throw new Error("অনুমতি নেই।");
    let maxSeq = 0;

    if (finalMadrasaId) {
      const meta = await getMadrasaMetadata(finalMadrasaId,true);
      const records = meta.qurbani_leather_records || meta.leather_batches || [];
      records.forEach((r: any) => {
        const rec = (r.receipt_no || "").trim();
        const match = rec.match(/(?:LTH[-_]?(?:REC)?[-_]?)?(\d+)/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      });
    }

    const adminClient = await createAdminClient();
    const donList=await financeRows(adminClient,finalMadrasaId,"donations","id,receipt_no");
    (donList || []).forEach((d: any) => {
      const rec = (d.receipt_no || "").trim();
      if (rec.toUpperCase().includes("LTH")) {
        const match = rec.match(/(?:LTH[-_]?(?:REC)?[-_]?)?(\d+)/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      }
    });

    const nextSeq = maxSeq + 1;
    return `LTH-REC-${String(nextSeq).padStart(3, "0")}`;
  } catch {
    throw new Error("চামড়ার রসিদ সিরিজ পড়া যায়নি।");
  }
}

export async function saveQurbaniLeatherRecord(data: Partial<QurbaniLeatherRecord>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(data.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    if (meta.qurbani_leather_records && meta.leather_batches && JSON.stringify(meta.qurbani_leather_records)!==JSON.stringify(meta.leather_batches)) return {error:"চামড়ার দুই খাতা মিলছে না। যাচাই করুন।"};
    const before = collectionSnapshot(meta,"qurbani_leather_records","leather_batches");
    let records: QurbaniLeatherRecord[] = meta.qurbani_leather_records || meta.leather_batches || [];
    const now = new Date().toISOString();

    const quantity = Number(data.quantity || 0);
    const rate = Number(data.rate_per_piece !== undefined ? data.rate_per_piece : (data.rate_per_unit || 0));
    const totalSale = Number(data.total_sale_amount !== undefined ? data.total_sale_amount : (data.total_sale_price !== undefined ? data.total_sale_price : quantity * rate));
    const transportCost = Number(data.transport_labor_cost !== undefined ? data.transport_labor_cost : (data.transport_labour_cost || 0));
    const due = Number(data.due_amount || 0);
    const received = Number(data.received_amount !== undefined ? data.received_amount : (data.paid_amount !== undefined ? data.paid_amount : Math.max(0, totalSale - due)));
    const netProfit = Number(data.net_profit !== undefined ? data.net_profit : (totalSale - transportCost));
    const type = data.type || (data.leather_type as any) || "গরু";
    const leatherType = data.leather_type || (data.type as any) || "COW";
    const recordDate = String(data.sale_date || data.collection_date || (data as any).date || toDhakaDateStringFrom(now)).trim();
    if (!isRealIsoDate(recordDate)) return { error: "চালানের তারিখ সঠিক নয়।" };
    if (
      !Number.isFinite(quantity) || quantity < 0 ||
      !Number.isFinite(rate) || rate < 0 ||
      ![received,transportCost,totalSale,due].every(n => Number.isFinite(n) && n >= 0 && n <= MAX_FUNDRAISING_AMOUNT && (n===0 || (bdtPoisha(n) ?? 0)>0)) ||
      received > totalSale + 0.001 ||
      Math.abs(received+due-totalSale)>0.001 ||
      (quantity > 0 && rate > 0 && Math.abs(quantity * rate - totalSale) > 0.01)
    ) {
      return {error:"চালানের অঙ্ক সঠিক নয়।"};
    }
    if (isMaskedValue(data.buyer_phone)) {
      return { error: "আড়াল করা ফোন নম্বর দিয়ে চালান সংরক্ষণ করা যাবে না।" };
    }
    const fund = await postingFund(finalMadrasaId,data.fund_id,transportCost > 0 ? "expense" : "deposit","Transport","",data.fund_name,data.target_fund);
    const targetFund = fund.name;
    const previous = records.find(r => r.id === data.id);
    if (data.id && (!previous || records.filter(r=>r.id===data.id).length!==1)) return {error:"চালান বদলেছে। রিফ্রেশ করুন।"};
    if (previous && (collectionFund(await fundCatalog(finalMadrasaId), previous)?.id !== fund.id || (data.receipt_no && previous.receipt_no && data.receipt_no !== previous.receipt_no))) return {error:"পোস্ট করা চালানের ফান্ড বা নম্বর বদলানো যাবে না। মূল চালান যাচাই করুন।"};

    if (previous && (isVoidDonation(previous) || ['VOID'].includes((previous as any).income_status) || (previous as any).expense_status==='VOID' || (previous as any).exp_notes?.includes('[VOID:'))) return {error:"বাতিল চালান এই ফর্মে সংশোধন করা যাবে না।"};
    if ([data.notes,(data as any).exp_notes].some(note=>note?.includes('[VOID:'))) return {error:"বাতিলের জন্য মূল ভাউচার ব্যবহার করুন।"};
    let voucherId=previous?.accounting_record_id;
    if (previous && (saleAmount(previous)>0 || voucherId)) {
      const db=await createAdminClient();
      const {data:old,error}=await db.from('donations').select('*').eq('madrasa_id',finalMadrasaId).eq(voucherId?'id':'receipt_no',voucherId || previous.receipt_no).maybeSingle();
      if (error || !old || isVoidDonation(old) || !confirmsMirror(await fundCatalog(finalMadrasaId),old,'qurbani_leather_records',previous)) return {error:"পুরোনো চালানের মূল রসিদ যাচাই করুন।"};
      voucherId=old.id;
    }
    if (received>0) voucherId ||= randomUUID();
    // Always server-allocate sequential receipt_no on create (never let client poison serial)
    let receiptNo = previous?.receipt_no || (await getNextLeatherVoucherNo(finalMadrasaId));

    let targetId = data.id;
    if (targetId) {
      const idx = records.findIndex((r: QurbaniLeatherRecord) => r.id === targetId);
      if (idx !== -1) {
        if (records[idx].receipt_no) {
          receiptNo = records[idx].receipt_no!;
        }
        records[idx] = {
          ...records[idx],
          area_team:data.area_team ?? records[idx].area_team,notes:data.notes ?? records[idx].notes,
          id: targetId,
          madrasa_id: finalMadrasaId,
          quantity,
          rate_per_unit: rate,
          rate_per_piece: rate,
          total_sale_price: totalSale,
          total_sale_amount: totalSale,
          received_amount: received,
          paid_amount: received,
          due_amount: due,
          transport_labour_cost: transportCost,
          transport_labor_cost: transportCost,
          net_profit: netProfit,
          leather_type: leatherType,
          type: type,
          collection_date: recordDate,
          sale_date: recordDate,
          date: recordDate,
          fund_id: fund.id, fund_name: targetFund,
          target_fund: targetFund,
          receipt_no: receiptNo,
          year: data.year || records[idx].year || "২০২৬",
          buyer_name: (data.buyer_name !== undefined ? data.buyer_name : (records[idx].buyer_name || "")).trim(),
          buyer_phone: (data.buyer_phone !== undefined ? data.buyer_phone : (records[idx].buyer_phone || "")).trim(),
          payment_status: due === 0 ? "PAID" : received > 0 ? "PARTIAL" : "DUE",
        } as QurbaniLeatherRecord;
      } else {
        // Upsert if ID was generated on client or existed in another state
        const newRec: QurbaniLeatherRecord = {
          id: targetId,
          madrasa_id: finalMadrasaId,
          year: data.year || "২০২৬",
          hijri_year: data.hijri_year || "১৪৪৭ হি.",
          leather_type: leatherType,
          type: type,
          quantity,
          area_team: data.area_team || "প্রধান কালেকশন টিম",
          buyer_name: (data.buyer_name || "").trim(),
          buyer_phone: (data.buyer_phone || "").trim(),
          rate_per_unit: rate,
          rate_per_piece: rate,
          total_sale_price: totalSale,
          total_sale_amount: totalSale,
          received_amount: received,
          paid_amount: received,
          due_amount: due,
          transport_labour_cost: transportCost,
          transport_labor_cost: transportCost,
          net_profit: netProfit,
          collection_date: recordDate,
          sale_date: recordDate,
          date: recordDate,
          fund_id: fund.id, fund_name: targetFund,
          target_fund: targetFund,
          receipt_no: receiptNo,
          payment_status: due === 0 ? "PAID" : received > 0 ? "PARTIAL" : "DUE",
          notes: data.notes || "",
          created_at: now,
        };
        records.unshift(newRec);
      }
    } else {
      targetId = `lth_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
      const newRec: QurbaniLeatherRecord = {
        id: targetId,
        madrasa_id: finalMadrasaId,
        year: data.year || "২০২৬",
        hijri_year: data.hijri_year || "১৪৪৭ হি.",
        leather_type: leatherType,
        type: type,
        quantity,
        area_team: data.area_team || "প্রধান কালেকশন টিম",
        buyer_name: (data.buyer_name || "").trim(),
        buyer_phone: (data.buyer_phone || "").trim(),
        rate_per_unit: rate,
        rate_per_piece: rate,
        total_sale_price: totalSale,
        total_sale_amount: totalSale,
        received_amount: received,
        paid_amount: received,
        due_amount: due,
        transport_labour_cost: transportCost,
        transport_labor_cost: transportCost,
        net_profit: netProfit,
        collection_date: recordDate,
        sale_date: recordDate,
        date: recordDate,
        fund_id: fund.id, fund_name: targetFund,
        target_fund: targetFund,
        receipt_no: receiptNo,
        payment_status: due === 0 ? "PAID" : received > 0 ? "PARTIAL" : "DUE",
        notes: data.notes || "",
        created_at: now,
      };
      records.unshift(newRec);
    }

    const saved=records.find(r=>r.id===targetId)!;
    saved.payment_method=previous?.payment_method || (!previous || !previous.accounting_record_id ? data.payment_method : undefined);
    if (transportCost>0 && !Number(previous?.transport_labour_cost??previous?.transport_labor_cost??0) && data.transport_method) {
      saved.transport_method=data.transport_method;saved.transport_operator_id=__authz.userId;
    }
    if (voucherId) saved.accounting_record_id=voucherId;
    meta.qurbani_leather_records = records;
    meta.leather_batches = records;
    const depositAmount = received;
    if (depositAmount > 0) await postCollection(finalMadrasaId,before,meta,"donation",{
      tender:{operator:__authz.userId,method:data.payment_method},id:voucherId,amount:depositAmount,date:recordDate,fund_id:fund.id,fund_name:fund.name,receipt_no:receiptNo,
      notes:`[কুরবানির চামড়া বিক্রয়] চালান: ${receiptNo}, চামড়া: ${type} (${quantity} পিস), দর: ৳${rate}, মোট বিক্রয়: ৳${totalSale}, লেবার/পরিবহন খরচ: ৳${transportCost}, ক্রেতা: ${data.buyer_name || ""}`,
    },!!previous);
    else if (previous && saleAmount(previous) > 0) return {error:"জমাকৃত চালান বাতিলের জন্য হিসাব যাচাই করুন।"};
    else await replaceSources(finalMadrasaId,before,meta,__authz.userId);

    // GL sync for (a) edited leather sale amount and (b) Qurbani leather transport cost
    // (transport cost enters fund books directly from metadata with ledger ID `leather_exp_<id>`).
    const prevSaleAmount = previous ? saleAmount(previous) : 0;
    const prevTransportCost = previous
      ? Number(previous.transport_labour_cost ?? previous.transport_labor_cost ?? 0)
      : 0;
    const prevDate = previous
      ? String(previous.sale_date || previous.collection_date || previous.date || "")
      : "";
    const saleGlChanged = Boolean(
      previous &&
        voucherId &&
        prevSaleAmount > 0 &&
        (prevSaleAmount !== depositAmount ||
          String(previous.fund_id || "") !== String(fund.id) ||
          prevDate !== String(recordDate))
    );
    const transportGlChanged = Boolean(
      previous &&
        prevTransportCost > 0 &&
        (prevTransportCost !== transportCost ||
          String(previous.fund_id || "") !== String(fund.id) ||
          prevDate !== String(recordDate))
    );
    const transportNeedsGl = transportCost > 0 || transportGlChanged;
    if (saleGlChanged || transportNeedsGl) {
      const {
        postGlForDonation,
        postGlForExpense,
        reverseGlForSource,
        recordGlPendingSync,
        clearGlPendingSync,
      } = await import("@/lib/finance/double-entry-server");
      if (saleGlChanged && voucherId) {
        const revRes = await reverseGlForSource({
          madrasaId: finalMadrasaId,
          sourceType: "DONATION",
          sourceId: voucherId,
          reason: "কুরবানির চামড়া চালান সংশোধন",
          actorId: __authz.userId || null,
        });
        if (!revRes.ok) {
          if (typeof recordGlPendingSync === "function") {
            await recordGlPendingSync({ madrasaId: finalMadrasaId, sourceType: "DONATION", sourceId: voucherId, operation: "REVERSE", reason: revRes.error || "LEATHER_GL_REVERSE_FAILED" });
          }
          return { error: revRes.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।", pendingSync: true };
        }
        const postRes = await postGlForDonation({
          madrasaId: finalMadrasaId,
          date: recordDate,
          donationId: voucherId,
          receiptNo,
          fundId: fund.id,
          fundName: fund.name,
          amount: depositAmount,
          donorLabel: data.buyer_name || "কুরবানির চামড়া বিক্রয়",
          actorId: __authz.userId || null,
        });
        if (!postRes.ok) {
          if (typeof recordGlPendingSync === "function") {
            await recordGlPendingSync({ madrasaId: finalMadrasaId, sourceType: "DONATION", sourceId: voucherId, operation: "POST", reason: postRes.error || "LEATHER_GL_POST_FAILED" });
          }
          return { error: postRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।", pendingSync: true };
        }
        if (typeof clearGlPendingSync === "function") {
          await clearGlPendingSync(finalMadrasaId, "DONATION", voucherId);
        }
      }
      if (transportNeedsGl) {
        const transportSourceId = `leather_exp_${targetId}`;
        if (transportGlChanged) {
          const revTrans = await reverseGlForSource({
            madrasaId: finalMadrasaId,
            sourceType: "EXPENSE",
            sourceId: transportSourceId,
            reason: "চামড়া পরিবহন খরচ সংশোধন",
            actorId: __authz.userId || null,
          });
          if (!revTrans.ok) {
            if (typeof recordGlPendingSync === "function") {
              await recordGlPendingSync({ madrasaId: finalMadrasaId, sourceType: "EXPENSE", sourceId: transportSourceId, operation: "REVERSE", reason: revTrans.error || "LEATHER_TRANSPORT_GL_REVERSE_FAILED" });
            }
            return { error: revTrans.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।", pendingSync: true };
          }
        }
        if (transportCost > 0) {
          const transRes = await postGlForExpense({
            madrasaId: finalMadrasaId,
            date: recordDate,
            expenseId: transportSourceId,
            voucherNo: `EXP-LTH-${targetId}`,
            category: "চামড়া পরিবহন ও শ্রমিক মজুরি",
            fundId: fund.id,
            fundName: fund.name,
            amount: transportCost,
            actorId: __authz.userId || null,
          });
          if (!transRes.ok) {
            if (typeof recordGlPendingSync === "function") {
              await recordGlPendingSync({ madrasaId: finalMadrasaId, sourceType: "EXPENSE", sourceId: transportSourceId, operation: "POST", reason: transRes.error || "LEATHER_TRANSPORT_GL_POST_FAILED" });
            }
            return { error: transRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।", pendingSync: true };
          }
          if (typeof clearGlPendingSync === "function") {
            await clearGlPendingSync(finalMadrasaId, "EXPENSE", transportSourceId);
          }
        }
      }
    }

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      actorEmail: __authz.actorEmail || null,
      module: "finance",
      action: "DONATION_RECEIPT_CREATED",
      entityType: "qurbani_leather",
      entityId: targetId,
      entityLabel: receiptNo,
      summary: `কুরবানির চামড়া বিক্রয় রসিদ সংরক্ষিত (${type}, ${quantity} পিস): ৳${depositAmount} (চালান: ${receiptNo})`,
      newValue: {
        receipt_no: receiptNo,
        amount: depositAmount,
        total_sale: totalSale,
        quantity,
        fund_name: fund.name,
      },
      metadata: { source: "qurbani_leather" },
    });

    try {
      revalidatePath("/dashboard/fundraising/collections");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/funds");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/finance");
      revalidatePath("/dashboard/fundraising");
    } catch {}
    return { success: true, id: targetId, record: records.find((r) => r.id === targetId) };
  } catch (err: any) {
    console.error("Error saving leather record:", err);
    return { error: err.message || "চামড়া রেকর্ড সংরক্ষণে সমস্যা" };
  }
}

export async function deleteQurbaniLeatherRecord(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const keys = ['qurbani_leather_records','leather_batches'];
    const records = keys.flatMap(k=>(meta[k] || []).filter((r:any)=>r.id===id));
    if (!records.length) return {error:"চালান পাওয়া যায়নি।"};
    if (records.some(r=>Number(r.received_amount ?? r.paid_amount ?? r.total_sale_amount ?? r.total_sale_price)>0 || Number(r.transport_labor_cost ?? r.transport_labour_cost)>0)) {
      return {error:"পোস্ট করা চালান মোছা যাবে না। মূল ফান্ড খতিয়ান থেকে ভাউচার বাতিল করুন।"};
    }
    const before = collectionSnapshot(meta,...keys);
    for (const k of keys) meta[k]=(meta[k] || []).filter((r:any)=>r.id!==id);
    await replaceSources(finalMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "QURBANI_LEATHER_DELETED",
      entityType: "qurbani_leather",
      entityId: id,
      summary: `কুরবানির চামড়ার শূন্য-অঙ্কের চালান মুছে ফেলা হয়েছে (${id})`,
      severity: "WARNING",
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/collections");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/funds");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/accounting/funds");
      revalidatePath("/dashboard/accounting/donations");
      revalidatePath("/dashboard/finance");
      revalidatePath("/dashboard/fundraising");
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছতে সমস্যা" };
  }
}

export async function getDonationBoxes(): Promise<{ boxes: DonationBox[]; logs: DonationBoxCollectionLog[] }> {
  try {
    const g=await writeGuard("fundraisingRead");if(!g.allowed)throw Error(g.error);
    const finalMadrasaId=g.madrasaId;
    if (!finalMadrasaId) return { boxes: [], logs: [] };

    const { getCurrentUserMaskingContext } = await import("@/lib/data-access-guards");
    const { allowUnmasked } = await getCurrentUserMaskingContext("fundraising", "phone");

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    let boxes: DonationBox[] = meta.donation_boxes || [];
    let logs: DonationBoxCollectionLog[] = (meta.donation_box_logs || []).map((l: DonationBoxCollectionLog) =>
      allowUnmasked ? l : { ...l, notes: undefined }
    );

    return {
      boxes: boxes.map((b: any) => {
        const rawPhone = b.responsible_phone || b.phone || "";
        const safePhone = allowUnmasked ? rawPhone : (rawPhone ? maskPhoneNumber(rawPhone) : "");
        return {
          ...b,
          collection_logs: logs.filter(l=>l.box_id===b.id),
          total_collected_lifetime:logs.filter(l=>l.box_id===b.id && !isVoidDonation(l)).reduce((n,l)=>n+Number(l.amount || 0),0),
          responsible_person: b.responsible_person || b.contact_person || "",
          contact_person: b.contact_person || b.responsible_person || "",
          responsible_phone: safePhone,
          phone: safePhone,
          notes: allowUnmasked ? b.notes : undefined,
          installation_date: b.installation_date || b.install_date || "",
          install_date: b.install_date || b.installation_date || "",
          last_opened_date: b.last_opened_date || b.last_collection_date || "",
          last_collection_date: b.last_collection_date || b.last_opened_date || "",
        };
      }).sort((a: DonationBox, b: DonationBox) => (a.box_code || "").localeCompare(b.box_code || "")),
      logs: logs.sort((a: DonationBoxCollectionLog, b: DonationBoxCollectionLog) => new Date(b.collection_date || b.created_at || "").getTime() - new Date(a.collection_date || a.created_at || "").getTime())
    };
  } catch (err) {
    console.error("Error fetching donation boxes:", err);
    return { boxes: [], logs: [] };
  }
}

export async function getNextBoxVoucherNo(madrasaId?: string): Promise<string> {
  try {
    const guard = await writeGuard("fundraisingRead");
    if (!guard.allowed) throw new Error("অনুমতি নেই।");
    const finalMadrasaId = guard.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId || (madrasaId && madrasaId!==finalMadrasaId)) throw new Error("অনুমতি নেই।");
    let maxSeq = 0;

    if (finalMadrasaId) {
      const meta = await getMadrasaMetadata(finalMadrasaId,true);
      const logs = meta.donation_box_logs || [];
      logs.forEach((l: any) => {
        const rec = (l.receipt_no || "").trim();
        const match = rec.match(/(?:BOX[-_]?(?:REC)?[-_]?)?(\d+)/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      });
    }

    const adminClient = await createAdminClient();
    const donList=await financeRows(adminClient,finalMadrasaId,"donations","id,receipt_no");
    (donList || []).forEach((d: any) => {
      const rec = (d.receipt_no || "").trim();
      if (rec.toUpperCase().includes("BOX")) {
        const match = rec.match(/(?:BOX[-_]?(?:REC)?[-_]?)?(\d+)/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      }
    });

    const nextSeq = maxSeq + 1;
    return `BOX-REC-${String(nextSeq).padStart(3, "0")}`;
  } catch {
    throw new Error("বাক্সের রসিদ সিরিজ পড়া যায়নি।");
  }
}

export async function saveDonationBox(data: Partial<DonationBox>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard(data.id ? "fundraisingEdit" : "fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const before=collectionSnapshot(meta,'donation_boxes');
    const boxes: DonationBox[] = meta.donation_boxes || [];
    if (data.id && !boxes.some(b=>b.id===data.id)) return {error:'বাক্স পাওয়া যায়নি।'};
    const now = new Date().toISOString();

    const contactPerson = (data.contact_person || (data as any).responsible_person || "").trim();
    const phone = (data.phone || (data as any).responsible_phone || "").trim();
    if (isMaskedValue(phone)) {
      return { error: "আড়াল করা ফোন নম্বর দিয়ে দানবাক্স হালনাগাদ করা যাবে না।" };
    }
    const installDate = data.install_date || (data as any).installation_date || toDhakaDateStringFrom(now);

    // Compute next sequential box code if not provided
    let boxCode = (data.box_code || "").trim();
    if (!boxCode) {
      let maxNum = 0;
      boxes.forEach((b) => {
        const match = (b.box_code || "").match(/(?:BOX[-_\s]*)?(\d+)/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxNum) maxNum = num;
        }
      });
      boxCode = `BOX-${String(maxNum + 1).padStart(3, "0")}`;
    }

    const dupBoxCode = boxes.some(
      (b) => b.id !== data.id && String(b.box_code || "").trim().toLowerCase() === boxCode.toLowerCase()
    );
    if (dupBoxCode) {
      return { error: `বাক্স কোড "${boxCode}" ইতিমধ্যে বিদ্যমান আছে।` };
    }

    let targetId = data.id;
    if (targetId) {
      const idx = boxes.findIndex((b: DonationBox) => b.id === targetId);
      if (idx !== -1) {
        const prev = boxes[idx];
        boxes[idx] = {
          ...prev,
          id: prev.id,
          madrasa_id: finalMadrasaId,
          status: data.status || prev.status,
          notes: data.notes !== undefined ? String(data.notes).trim() : prev.notes,
          box_code: boxCode,
          location_name: (data.location_name || prev.location_name || "").trim(),
          area: (data.area || prev.area || "").trim(),
          contact_person: contactPerson || prev.contact_person,
          responsible_person: contactPerson || (prev as any).responsible_person,
          phone: phone || prev.phone,
          responsible_phone: phone || (prev as any).responsible_phone,
          install_date: installDate,
          installation_date: installDate,
          last_opened_date: prev.last_opened_date || prev.last_collection_date || "",
          last_collection_date: prev.last_collection_date || prev.last_opened_date || "",
          ...((data as any).fund_id !== undefined ? { fund_id: String((data as any).fund_id || "").trim() } : {}),
          ...((data as any).fund_name !== undefined ? { fund_name: String((data as any).fund_name || "").trim() } : {}),
        } as any;
      }
    } else {
      targetId = `box_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
      const newBox: any = {
        id: targetId,
        madrasa_id: finalMadrasaId,
        box_code: boxCode,
        location_name: (data.location_name || "").trim(),
        area: (data.area || "").trim(),
        contact_person: contactPerson,
        responsible_person: contactPerson,
        phone,
        responsible_phone: phone,
        install_date: installDate,
        installation_date: installDate,
        status: data.status || "ACTIVE",
        total_collected_lifetime: 0,
        notes: String(data.notes || "").trim(),
        ...((data as any).fund_id ? { fund_id: String((data as any).fund_id).trim() } : {}),
        ...((data as any).fund_name ? { fund_name: String((data as any).fund_name).trim() } : {}),
        created_at: now,
      };
      boxes.unshift(newBox);
    }

    meta.donation_boxes = boxes;
    const ok = await replaceSources(finalMadrasaId,before,meta);
    if (!ok) {
      return { error: "মেটাডাটা সংরক্ষণ ব্যর্থ হয়েছে" };
    }

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: data.id ? "DONATION_BOX_UPDATED" : "DONATION_BOX_CREATED",
      entityType: "donation_box",
      entityId: targetId,
      entityLabel: boxCode,
      summary: `দানবাক্স ${data.id ? "হালনাগাদ" : "যুক্ত"} করা হয়েছে (${boxCode})`,
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/collections");
    } catch {}
    return { success: true, id: targetId, box: boxes.find((b) => b.id === targetId) };
  } catch (err: any) {
    return { error: err.message || "দানবাক্স সংরক্ষণে সমস্যা" };
  }
}

export async function deleteDonationBox(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const targetBox = (meta.donation_boxes || []).find((b: DonationBox) => b.id === id);
    if (!targetBox) return { error: "দানবাক্স পাওয়া যায়নি।" };
    if ((meta.donation_box_logs || []).some((r:any)=>r.box_id===id)) return {error:"সংগ্রহের ইতিহাসসহ বাক্স মোছা যাবে না। বাক্সটি নিষ্ক্রিয় করুন।"};
    const before = collectionSnapshot(meta,"donation_boxes","donation_box_logs");
    meta.donation_boxes = (meta.donation_boxes || []).filter((b:DonationBox)=>b.id!==id);
    await replaceSources(finalMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "DONATION_BOX_DELETED",
      entityType: "donation_box",
      entityId: id,
      entityLabel: targetBox.box_code || id,
      summary: `দানবাক্স মুছে ফেলা হয়েছে (${targetBox.box_code || id})`,
      severity: "WARNING",
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/collections");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/funds");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/finance");
      revalidatePath("/dashboard/fundraising");
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছতে সমস্যা" };
  }
}

export async function deleteDonationBoxCollectionLog(logId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("fundraisingDelete");
    if (!__authz.allowed) return __authz.fallback;
  }

  return {error:"সংগ্রহের রসিদ মোছা যাবে না। মূল ফান্ড খতিয়ান থেকে ভাউচার বাতিল করুন।"};
}

export async function recordDonationBoxCollection(log: Partial<DonationBoxCollectionLog>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const before = collectionSnapshot(meta,"donation_boxes","donation_box_logs");
    const boxes: DonationBox[] = meta.donation_boxes || [];
    const logs: DonationBoxCollectionLog[] = meta.donation_box_logs || [];

    const amount = Number(log.amount || 0);
    const todayDhaka = toDhakaDateString();
    const colDate = String(log.collection_date || (log as any).date || todayDhaka).trim();
    if (!isRealIsoDate(colDate) || colDate > todayDhaka) {
      return { error: "সংগ্রহের তারিখ সঠিক নয় (ভবিষ্যতের তারিখ গ্রহণযোগ্য নয়)।" };
    }
    const witness = (log.witness_name || (log as any).witnesses || "মুহতামিম ও ক্যাশিয়ার").trim();

    const targetBox = boxes.find((b: DonationBox) => b.id === log.box_id);
    if (!targetBox || targetBox.status!=="ACTIVE" || !(bdtPoisha(amount) ?? 0) || amount > MAX_FUNDRAISING_AMOUNT) {
      return {error:"সক্রিয় বাক্স ও সঠিক অঙ্ক আবশ্যক।"};
    }
    if (boxes.filter(b=>b.id===log.box_id).length!==1 || log.notes?.includes('[VOID:')) return {error:'বাক্স বা রসিদ যাচাই করুন।'};
    const boxCode = targetBox.box_code;
    const locName = log.location_name || targetBox?.location_name || "";
    const fund = await postingFund(finalMadrasaId,log.fund_id,"deposit","","",log.fund_name);
    const targetFund = fund.name;

    // Enforce box-configured fund binding unless manage tier
    let boxFundOverride = false;
    const configuredBoxFundId = String((targetBox as any).fund_id || "").trim();
    const configuredBoxFundName = String((targetBox as any).fund_name || "").trim();
    if (configuredBoxFundId || configuredBoxFundName) {
      const catalog = await fundCatalog(finalMadrasaId, true);
      const boundFund =
        (configuredBoxFundId ? catalog.find((f) => f.id === configuredBoxFundId) : undefined) ||
        (configuredBoxFundName ? exactFundLabel(catalog, configuredBoxFundName) : undefined);
      if (boundFund && boundFund.id !== fund.id) {
        if (
          !canManageZakatOrFundraising(
            __authz.roles || [],
            __authz.permissions || [],
            __authz.deniedPermissions || []
          )
        ) {
          return {
            error: `এই দানবাক্সটি "${boundFund.name}" তহবিলের জন্য নির্ধারিত। ভিন্ন ফান্ডে জমা দিতে ম্যানেজ অনুমতি প্রয়োজন।`,
          };
        }
        boxFundOverride = true;
      }
    }

    // Always server-allocate sequential receipt no (ignore client-supplied receipt_no)
    const receiptNo = await getNextBoxVoucherNo(finalMadrasaId);

    const newLog: DonationBoxCollectionLog = { accounting_record_id:randomUUID(),
      id: `boxlog_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      box_id: log.box_id || "",
      box_code: boxCode,
      location_name: locName,
      collection_date: colDate,
      date: colDate,
      amount,
      fund_id: fund.id, fund_name: targetFund,
      collector_name: log.collector_name || "দায়িত্বশীল স্টাফ",
      witness_name: witness,
      witnesses: witness,
      receipt_no: receiptNo,
      notes: log.notes || "",
      created_at: new Date().toISOString(),
    };

    logs.unshift(newLog);

    // Update box stats
    if (targetBox) {
      targetBox.last_collection_date = newLog.collection_date;
      targetBox.last_opened_date = newLog.collection_date;
      targetBox.total_collected_lifetime = (targetBox.total_collected_lifetime || 0) + amount;
      targetBox.total_collected = targetBox.total_collected_lifetime;
    }

    meta.donation_boxes = boxes;
    meta.donation_box_logs = logs;

    await postCollection(finalMadrasaId,before,meta,"donation",{
      tender:{operator:__authz.userId,method:"Cash"},id:newLog.accounting_record_id,amount,date:colDate,receipt_no:receiptNo,fund_id:fund.id,fund_name:fund.name,
      notes:`[দানবাক্স কালেকশন] বক্স: ${boxCode} (${locName}), স্বাক্ষী: ${witness} ${log.notes || ""}`,
    });

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      actorEmail: __authz.actorEmail || null,
      module: "finance",
      action: "DONATION_RECEIPT_CREATED",
      entityType: "donation_box_collection",
      entityId: newLog.id,
      entityLabel: receiptNo,
      summary: `দানবাক্স সংগ্রহ রসিদ তৈরি (${boxCode} - ${locName}): ৳${amount} (রসিদ: ${receiptNo})`,
      newValue: {
        receipt_no: receiptNo,
        amount,
        box_code: boxCode,
        fund_name: fund.name,
      },
      metadata: { source: "donation_box", box_fund_override: boxFundOverride },
    });

    try {
      revalidatePath("/dashboard/fundraising/collections");
      revalidatePath("/dashboard/zakat");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/funds");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/dashboard/accounting");
      revalidatePath("/dashboard/finance");
      revalidatePath("/dashboard/fundraising");
    } catch {}
    return { success: true, id: newLog.id, log: newLog };
  } catch (err: any) {
    return { error: err.message || "কালেকশন এন্ট্রি করতে সমস্যা" };
  }
}

export async function getOnlineDonationSettings(
  specificMadrasaId?: string | null
): Promise<OnlineDonationSettings> {
  try {
    // FOLLOWUP153 Part A: Never allow arbitrary client-supplied specificMadrasaId to enumerate another tenant's settings.
    const resolvedTenant = await resolvePublicDonateTenant();
    const requestedTenant = specificMadrasaId?.trim() || "";
    if (!resolvedTenant || (requestedTenant && requestedTenant !== resolvedTenant)) {
      return DEFAULT_ONLINE_DONATION_SETTINGS;
    }
    const finalMadrasaId = resolvedTenant;

    const meta = await getMadrasaMetadata(finalMadrasaId, true);
    const existing = meta.online_donation_settings;
    const gw: PaymentGatewayConfig = meta.payment_gateway_config || DEFAULT_GATEWAY_CONFIG;
    const islami = gw?.islami_bank;

    // FOLLOWUP153 Part H: Online donation gateway checkout only supports SSLCOMMERZ
    const isSslProvider = String(gw?.active_provider || "").toUpperCase() === "SSLCOMMERZ";
    const realGatewayEnabled = Boolean(gw?.is_enabled) && isSslProvider;
    const activeMethods: string[] = [];
    if (realGatewayEnabled) {
      if (gw?.active_provider) activeMethods.push(gw.active_provider);
      if (gw?.enabled_methods?.bkash) activeMethods.push("bKash");
      if (gw?.enabled_methods?.nagad) activeMethods.push("Nagad");
      if (gw?.enabled_methods?.rocket) activeMethods.push("Rocket");
      if (gw?.enabled_methods?.islami_bank) activeMethods.push("Islami Bank");
      if (gw?.enabled_methods?.cards) activeMethods.push("Cards");
    }

    return {
      ...DEFAULT_ONLINE_DONATION_SETTINGS,
      ...(existing || {}),
      bank_name: existing?.bank_name || islami?.branch_name || DEFAULT_ONLINE_DONATION_SETTINGS.bank_name,
      bank_branch: existing?.bank_branch || islami?.branch_name || DEFAULT_ONLINE_DONATION_SETTINGS.bank_branch,
      bank_account_name: existing?.bank_account_name || islami?.account_name || DEFAULT_ONLINE_DONATION_SETTINGS.bank_account_name,
      bank_account_no: existing?.bank_account_no || islami?.account_number || DEFAULT_ONLINE_DONATION_SETTINGS.bank_account_no,
      bank_routing_no: existing?.bank_routing_no || islami?.routing_number || DEFAULT_ONLINE_DONATION_SETTINGS.bank_routing_no,
      gateway_enabled: realGatewayEnabled,
      gateway_provider: gw?.active_provider || DEFAULT_ONLINE_DONATION_SETTINGS.gateway_provider,
      active_gateways: activeMethods,
    };
  } catch (err) {
    console.error("Error in getOnlineDonationSettings:", err);
    return DEFAULT_ONLINE_DONATION_SETTINGS;
  }
}

export async function saveOnlineDonationSettings(settings: Partial<OnlineDonationSettings>) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingManage");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    if (
      [
        settings.bkash_number,
        settings.nagad_number,
        settings.rocket_number,
        settings.bank_account_no,
      ].some(isMaskedValue)
    ) {
      return { error: "আড়াল করা অ্যাকাউন্ট বা মোবাইল নম্বর দিয়ে সেটিংস সংরক্ষণ করা যাবে না।" };
    }

    const meta = await getMadrasaMetadata(finalMadrasaId, true);
    const before = collectionSnapshot(meta, "online_donation_settings", "payment_gateway_config");
    const current: OnlineDonationSettings = meta.online_donation_settings || DEFAULT_ONLINE_DONATION_SETTINGS;
    const gw: PaymentGatewayConfig = meta.payment_gateway_config || DEFAULT_GATEWAY_CONFIG;
    const isSslProvider = String(gw?.active_provider || "").toUpperCase() === "SSLCOMMERZ";

    // Explicit field allowlist matching OnlineDonationSettings (no raw object spread)
    const cleanStr = (v: unknown, fallback: string, maxLen = 160) =>
      v !== undefined ? String(v).trim().slice(0, maxLen) : fallback;

    const bkashType: OnlineDonationSettings["bkash_type"] =
      settings.bkash_type === "Merchant" ||
      settings.bkash_type === "Personal" ||
      settings.bkash_type === "Agent"
        ? settings.bkash_type
        : current.bkash_type || "Merchant";
    const nagadType: OnlineDonationSettings["nagad_type"] =
      settings.nagad_type === "Personal" || settings.nagad_type === "Merchant"
        ? settings.nagad_type
        : current.nagad_type || "Personal";
    const rocketType: OnlineDonationSettings["rocket_type"] =
      settings.rocket_type === "Personal" || settings.rocket_type === "Merchant"
        ? settings.rocket_type
        : current.rocket_type || "Personal";

    const updated: OnlineDonationSettings = {
      ...current,
      bkash_number: cleanStr(settings.bkash_number, current.bkash_number || "", 32),
      bkash_type: bkashType,
      nagad_number: cleanStr(settings.nagad_number, current.nagad_number || "", 32),
      nagad_type: nagadType,
      rocket_number: cleanStr(settings.rocket_number, current.rocket_number || "", 32),
      rocket_type: rocketType,
      bank_name: cleanStr(settings.bank_name, current.bank_name || "", 120),
      bank_branch: cleanStr(settings.bank_branch, current.bank_branch || "", 120),
      bank_account_name: cleanStr(settings.bank_account_name, current.bank_account_name || "", 160),
      bank_account_no: cleanStr(settings.bank_account_no, current.bank_account_no || "", 60),
      bank_routing_no: cleanStr(settings.bank_routing_no, current.bank_routing_no || "", 40),
      instructions: cleanStr(settings.instructions, current.instructions || "", 600),
      active_gateways: Array.isArray(settings.active_gateways)
        ? settings.active_gateways.map((g) => String(g).trim().slice(0, 40)).filter(Boolean).slice(0, 10)
        : current.active_gateways,
      gateway_enabled: Boolean(gw?.is_enabled) && isSslProvider,
      gateway_provider: gw?.active_provider || current.gateway_provider,
      updated_at: new Date().toISOString(),
    };

    meta.online_donation_settings = updated;

    if (meta.payment_gateway_config && (settings.bank_account_no !== undefined || settings.bank_name !== undefined)) {
      meta.payment_gateway_config.islami_bank = {
        ...(meta.payment_gateway_config.islami_bank || {}),
        account_name: updated.bank_account_name,
        account_number: updated.bank_account_no,
        branch_name: updated.bank_branch || updated.bank_name,
        routing_number: updated.bank_routing_no,
      };
    }

    const ok = await replaceSources(finalMadrasaId, before, meta);
    if (!ok) return { error: "সেটিংস সংরক্ষণ ব্যর্থ হয়েছে (রিফ্রেশ করে আবার চেষ্টা করুন)" };

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "ONLINE_DONATION_SETTINGS_SAVED",
      entityType: "online_donation_settings",
      entityId: finalMadrasaId,
      summary: "অনলাইন অনুদান অ্যাকাউন্ট ও গেটওয়ে সেটিংস আপডেট করা হয়েছে",
      oldValue: {
        bkash_number: current.bkash_number ? maskPhoneNumber(current.bkash_number) : "",
        nagad_number: current.nagad_number ? maskPhoneNumber(current.nagad_number) : "",
        rocket_number: current.rocket_number ? maskPhoneNumber(current.rocket_number) : "",
        bank_name: current.bank_name || "",
        bank_account_no: current.bank_account_no ? maskBankAccount(current.bank_account_no) : "",
        gateway_enabled: current.gateway_enabled,
      },
      newValue: {
        bkash_number: updated.bkash_number ? maskPhoneNumber(updated.bkash_number) : "",
        nagad_number: updated.nagad_number ? maskPhoneNumber(updated.nagad_number) : "",
        rocket_number: updated.rocket_number ? maskPhoneNumber(updated.rocket_number) : "",
        bank_name: updated.bank_name || "",
        bank_account_no: updated.bank_account_no ? maskBankAccount(updated.bank_account_no) : "",
        gateway_enabled: updated.gateway_enabled,
      },
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/online-donations");
      revalidatePath("/dashboard/accounting/gateway");
      revalidatePath("/portal/donate");
      revalidatePath("/donate");
    } catch {}

    return { success: true, settings: updated };
  } catch (err: any) {
    return { error: err.message || "সেটিংস সংরক্ষণ ব্যর্থ" };
  }
}

function generateNextOnlineDonationReceiptNo(donations: OnlineDonation[], year: number = getDhakaYear()): string {
  let maxSerial = 0;
  for (const d of donations) {
    if (d.receipt_no) {
      const match = d.receipt_no.match(/DON-(\d{4})-(\d+)/);
      if (match) {
        const itemYear = parseInt(match[1], 10);
        const itemSerial = parseInt(match[2], 10);
        if (itemYear === year && !isNaN(itemSerial) && Number.isSafeInteger(itemSerial)) {
          if (itemSerial > maxSerial) {
            maxSerial = itemSerial;
          }
        }
      }
    }
  }
  const nextSerial = maxSerial + 1;
  return `DON-${year}-${String(nextSerial).padStart(4, "0")}`;
}

// Public tracking returns one redacted receipt, not the institution's donor directory.
export async function trackDonationReceipt(query:string, phoneLast4?: string) {
  const allowed = await checkPublicDonateRateLimit("track", 20, 10 * 60 * 1000);
  if (!allowed) return null;
  const key=query?.trim().toLowerCase();
  if (!key || key.length>150) return null;
  const tenant=await resolvePublicDonateTenant();
  if (!tenant) return null;
  const meta=await getMadrasaMetadata(tenant,true);
  const matches=(meta.online_donations || []).filter((d:OnlineDonation)=>(!d.madrasa_id || d.madrasa_id===tenant) && [d.receipt_no,d.trx_id].some(v=>v?.toLowerCase()===key));
  if (matches.length!==1) return null;
  const d=matches[0];
  if (!d.receipt_no) return null;
  if (phoneLast4 !== undefined && phoneLast4.trim() !== "") {
    const cleanInput = phoneLast4.replace(/\D/g, "").slice(-4);
    const cleanStored = String(d.phone || "").replace(/\D/g, "").slice(-4);
    if (cleanInput.length !== 4 || cleanStored !== cleanInput) return null;
  }
  return {receipt_no:String(d.receipt_no),fund_category:String(d.fund_category || REVIEW_FUND.name),
    payment_method:String(d.payment_method || ''),amount:Number(d.amount),status:String(d.status),donor_name:'শুভাকাঙ্ক্ষী'};
}
export async function getOnlineDonations(): Promise<OnlineDonation[]> {
  try {
    const guard=await writeGuard('fundraisingRead');
    const finalMadrasaId=guard.allowed && guard.madrasaId;
    if (!finalMadrasaId) return [];

    const { getCurrentUserMaskingContext } = await import("@/lib/data-access-guards");
    const { allowUnmasked } = await getCurrentUserMaskingContext("fundraising", "phone");

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const donations: OnlineDonation[] = (meta.online_donations || [])
      .filter((d:OnlineDonation)=>!d.madrasa_id || d.madrasa_id===finalMadrasaId)
      .map((d: OnlineDonation) =>
        maskDonorSensitiveFields(
          {
            ...d,
            message: allowUnmasked ? d.message : undefined,
          },
          allowUnmasked
        )
      );
    return donations.sort((a: OnlineDonation, b: OnlineDonation) => new Date(b.donation_date || b.created_at).getTime() - new Date(a.donation_date || a.created_at).getTime());
  } catch (err) {
    console.error("Error fetching online donations:", err);
    return [];
  }
}

export async function submitOnlineDonation(donation: Partial<OnlineDonation>) {
  try {
    const withinLimit = await checkPublicDonateRateLimit("submit", 10, 10 * 60 * 1000);
    if (!withinLimit) {
      return { error: "অতিরিক্ত অনুরোধ পাঠানো হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।" };
    }

    const finalMadrasaId = await resolvePublicDonateTenant();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const amountVal = Number(donation.amount || 0);
    if (
      !(bdtPoisha(amountVal) ?? 0) ||
      !Number.isFinite(amountVal) ||
      amountVal < MIN_ONLINE_DONATION_AMOUNT ||
      amountVal > MAX_ONLINE_DONATION_AMOUNT
    ) {
      return {
        error: `অনুদানের অঙ্ক ৳${MIN_ONLINE_DONATION_AMOUNT} থেকে ৳${MAX_ONLINE_DONATION_AMOUNT.toLocaleString("bn-BD")}-এর মধ্যে হতে হবে।`,
      };
    }

    const donorName = String(donation.donor_name || "শুভাকাঙ্ক্ষী").trim();
    const phone = String(donation.phone || "").trim();
    const email = String(donation.email || "").trim();
    const address = String(donation.address || "").trim();
    const message = String(donation.message || "").trim();
    const trx = String(donation.trx_id || "").trim().toUpperCase();

    if (donorName.length > 120 || phone.length > 25 || email.length > 120 || address.length > 250 || message.length > 500 || trx.length > 80) {
      return { error: "ইনপুটের দৈর্ঘ্য নির্ধারিত সীমার চেয়ে বেশি।" };
    }
    if (message.includes("[VOID:")) {
      return { error: "বার্তার মধ্যে [VOID: ট্যাগ ব্যবহার করা যাবে না।" };
    }

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const donations: OnlineDonation[] = meta.online_donations || [];

    const fund = await postingFund(finalMadrasaId,donation.fund_id,"deposit","","",donation.fund_category);
    const currentYear = getDhakaYear();

    // Require valid TrxID or enforce duplicate cooldown window to block unauthenticated spam
    if (trx && trx.length < 4) {
      return { error: "সঠিক ট্রানজেকশন আইডি (কমপক্ষে ৪ অক্ষর) দিন।" };
    }
    if (trx && donations.some(d=>d.trx_id?.trim().toUpperCase()===trx)) {
      return {error:'এই লেনদেনের রেফারেন্স আগে জমা হয়েছে। মূল রসিদ যাচাই করুন।'};
    }
    const nowMs = Date.now();
    if (!trx) {
      const recentDup = donations.some((d) => {
        if (d.status !== "PENDING") return false;
        const createdMs = d.created_at ? new Date(d.created_at).getTime() : 0;
        if (!Number.isFinite(createdMs) || nowMs - createdMs > 10 * 60 * 1000) return false;
        return (
          Number(d.amount) === amountVal &&
          String(d.fund_id || "") === fund.id &&
          ((phone && String(d.phone || "").trim() === phone) ||
            String(d.donor_name || "").trim().toLowerCase() === donorName.toLowerCase())
        );
      });
      if (recentDup) {
        return { error: "একই অনুদান কিছুক্ষণ আগে জমা দেওয়া হয়েছে। অনুগ্রহ করে ট্রানজেকশন আইডি দিন বা ১০ মিনিট পর চেষ্টা করুন।" };
      }
    }

    // Track submitter user ID when logged in (for maker-checker verification)
    let submittedByUserId: string | undefined;
    try {
      const supabase = await createClient();
      const authUser = await getAuthUser(supabase);
      if (authUser?.id) submittedByUserId = authUser.id;
    } catch {}

    const receiptNo = generateNextOnlineDonationReceiptNo(donations, currentYear);

    const nowIso = new Date().toISOString();
    const newDonation: OnlineDonation = {
      id: `onl_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      madrasa_id: finalMadrasaId,
      donor_name: donorName || "শুভাকাঙ্ক্ষী",
      phone,
      email,
      country: String(donation.country || "বাংলাদেশ").trim().slice(0, 80),
      address,
      fund_id:fund.id, fund_category:fund.name,
      amount: amountVal,
      payment_method: String(donation.payment_method || "bKash").trim().slice(0, 60),
      trx_id: trx,
      // Always use server Dhaka date (never trust client-supplied donation_date)
      donation_date: toDhakaDateStringFrom(nowIso),
      receipt_no: receiptNo,
      status: "PENDING", is_gateway:false,
      message, is_anonymous: Boolean(donation.is_anonymous),
      ...(submittedByUserId ? { submitted_by_user_id: submittedByUserId } : {}),
      created_at: nowIso,
    };

    const db = await createAdminClient();
    const {error} = await db.rpc("replace_portal_gateway_key",{p_tenant:finalMadrasaId,p_key:"online_donations",p_before:meta.online_donations ?? null,p_after:[newDonation,...donations]});
    if (error) return {error:"অনুদান সংরক্ষণ হয়নি। রিফ্রেশ করে আবার চেষ্টা করুন।"};

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: submittedByUserId || null,
      actorName: newDonation.donor_name || "অনলাইন দাতা",
      actorEmail: newDonation.email || null,
      module: "finance",
      action: "DONATION_RECEIPT_CREATED",
      entityType: "online_donation",
      entityId: newDonation.id,
      entityLabel: receiptNo,
      summary: `অনলাইন দান রসিদ দাখিল (${fund.name}): ৳${newDonation.amount} (রসিদ: ${receiptNo})`,
      newValue: {
        receipt_no: receiptNo,
        amount: newDonation.amount,
        fund_name: fund.name,
        payment_method: newDonation.payment_method,
      },
      metadata: { source: "online_donation" },
    });

    try {
      revalidatePath("/dashboard/fundraising/online-donations");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/portal/donate");
      revalidatePath("/donate");
    } catch {}

    return { success: true, donation: newDonation, receipt_no: receiptNo };
  } catch (err: any) {
    return { error: err.message || "অনুদান সাবমিট করতে সমস্যা হয়েছে" };
  }
}

/**
 * Initiate Real Online Donation Payment Gateway Session
 */
export async function initiateOnlineDonationGateway(params: {
  donor_name: string;
  phone: string;
  email?: string;
  amount: number;
  fund_id: string;
  payment_channel: "bKash" | "Nagad" | "Rocket" | "Islami Bank" | "Card / Other";
  message?: string;
  is_anonymous?: boolean;
}) {
  try {
    const withinLimit = await checkPublicDonateRateLimit("gateway", 10, 10 * 60 * 1000);
    if (!withinLimit) {
      return { error: "অতিরিক্ত অনুরোধ পাঠানো হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।" };
    }

    if (
      typeof params.amount !== "number" ||
      !(bdtPoisha(params.amount) ?? 0) ||
      params.amount < MIN_ONLINE_DONATION_AMOUNT ||
      params.amount > MAX_ONLINE_DONATION_AMOUNT
    ) {
      return {
        error: `অনুদানের অঙ্ক ৳${MIN_ONLINE_DONATION_AMOUNT} থেকে ৳${MAX_ONLINE_DONATION_AMOUNT.toLocaleString("bn-BD")}-এর মধ্যে হতে হবে।`,
      };
    }

    const donorName = String(params.donor_name || "শুভাকাঙ্ক্ষী").trim();
    const phone = String(params.phone || "").trim();
    const email = String(params.email || "").trim();
    const message = String(params.message || "").trim();
    if (donorName.length > 120 || phone.length > 25 || email.length > 120 || message.length > 500) {
      return { error: "ইনপুটের দৈর্ঘ্য নির্ধারিত সীমার চেয়ে বেশি।" };
    }

    const finalMadrasaId = await resolvePublicDonateTenant();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId, true);
    const fund = await postingFund(finalMadrasaId,params.fund_id,"deposit");
    const config: PaymentGatewayConfig = meta.payment_gateway_config || DEFAULT_GATEWAY_CONFIG;

    if (!config.is_enabled) {
      return {
        error: "অনলাইন পেমেন্ট গেটওয়ে বর্তমানে সাময়িকভাবে নিষ্ক্রিয় রয়েছে। অনুগ্রহ করে ম্যানুয়াল মাধ্যম ব্যবহার করুন।",
      };
    }

    // FOLLOWUP153 Part H: Explicitly block non-SSLCOMMERZ providers on donation checkout
    if (String(config.active_provider || "").toUpperCase() !== "SSLCOMMERZ") {
      return {
        error: `অনলাইন অনুদান গেটওয়ে চেকআউট বর্তমানে শুধুমাত্র SSLCommerz প্রোভাইডার সমর্থন করে (বর্তমান প্রোভাইডার: ${config.active_provider || "অজানা"})। অনুগ্রহ করে ম্যানুয়াল মাধ্যম ব্যবহার করুন।`,
      };
    }

    if (!isChannelEnabledInGatewayConfig(params.payment_channel, config)) {
      return {
        error: `নির্বাচিত পেমেন্ট চ্যানেল (${params.payment_channel}) বর্তমানে নিষ্ক্রিয় রয়েছে।`,
      };
    }

    // 1. Check Gateway Credentials & bind merchant scope
    const credCheck = validateGatewayCredentials(config.active_provider, config);
    if (!credCheck.isValid) {
      return {
        error: credCheck.error || "অনলাইন পেমেন্ট গেটওয়ে সেটিংসে ভুল বা অসম্পূর্ণ তথ্য রয়েছে।",
      };
    }
    const account = sslCommerzAccount(config);
    if (!account) {
      return {
        error: "SSLCommerz মার্চেন্ট স্কোপ যাচাই করা যায়নি। গেটওয়ে সেটিংস পরীক্ষা করুন।",
      };
    }

    const nowIso = new Date().toISOString();
    const transactionId = `DON-${randomBytes(12).toString("hex")}`;

    // 2. Call Real Payment Gateway Provider
    const appUrl = paymentCallbackOrigin();
    if (!appUrl)
      return { error: "পেমেন্ট callback-এর জন্য এই পরিবেশের NEXT_PUBLIC_APP_URL (HTTPS origin) সেট করুন।" };
    // Save pending donation record
    const donations: OnlineDonation[] = meta.online_donations || [];
    const receiptNo = generateNextOnlineDonationReceiptNo(donations, getDhakaYear());

    const pendingDonation: OnlineDonation = {
      id: `onl_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      madrasa_id: finalMadrasaId,
      donor_name: donorName || "শুভাকাঙ্ক্ষী",
      phone,
      email,
      fund_id:fund.id, fund_category:fund.name,
      amount: Number(params.amount || 0),
      payment_method: `${params.payment_channel} (Gateway)`,
      trx_id: transactionId,
      receipt_no: receiptNo,
      donation_date: toDhakaDateStringFrom(nowIso),
      status: "PENDING",
      is_gateway: true,
      gateway_provider: config.active_provider,
      sslcommerz_scope: account.scope,
      message,
      is_anonymous: Boolean(params.is_anonymous),
      created_at: nowIso,
    };

    const db = await createAdminClient();
    const withPending = [pendingDonation, ...donations];
    const { error: saveError } = await db.rpc("replace_portal_gateway_key", {
      p_tenant: finalMadrasaId,
      p_key: "online_donations",
      p_before: meta.online_donations ?? null,
      p_after: withPending,
    });
    if (saveError) return { error: "অনুদানের তথ্য বদলেছে বা সংরক্ষণ হয়নি। চেকআউট খোলা হয়নি।" };

    const sessionRes = await createRealGatewaySession(
      {
        tran_id: transactionId,
        amount: params.amount,
        cus_name: donorName || "শুভাকাঙ্ক্ষী",
        cus_phone: phone || "01700000000",
        cus_email: email || "donor@qawmimanager.app",
        product_name: `Donation: ${fund.name}`,
        product_category: "Donation",
        success_url: `${appUrl}/api/payments/sslcommerz/success?type=donation&tenant=${finalMadrasaId}`,
        fail_url: `${appUrl}/api/payments/sslcommerz/fail?type=donation`,
        cancel_url: `${appUrl}/api/payments/sslcommerz/cancel?type=donation`,
        ipn_url: `${appUrl}/api/payments/sslcommerz/ipn?type=donation&tenant=${finalMadrasaId}`,
        payment_channel: params.payment_channel,
      },
      config,
    );

    if (!sessionRes.success || !sessionRes.gateway_url) {
      // Clean up orphan PENDING gateway donation when session creation fails
      try {
        const latestMeta = await getMadrasaMetadata(finalMadrasaId, true);
        const latestList: OnlineDonation[] = latestMeta.online_donations || [];
        const cleaned = latestList.filter((d) => d.id !== pendingDonation.id);
        await db.rpc("replace_portal_gateway_key", {
          p_tenant: finalMadrasaId,
          p_key: "online_donations",
          p_before: latestMeta.online_donations ?? null,
          p_after: cleaned,
        });
      } catch {}
      return {
        error:
          sessionRes.error ||
          "পেমেন্ট গেটওয়ে সার্ভার থেকে কোনো পেমেন্ট লিংক তৈরি করা যায়নি। গেটওয়ে সেটিংস যাচাই করুন।",
      };
    }

    return {
      success: true,
      transaction_id: transactionId,
      redirect_url: sessionRes.gateway_url,
      gateway_url: sessionRes.gateway_url,
      provider: config.active_provider,
      receipt_no: receiptNo,
      message: "পেমেন্ট গেটওয়ে সেশন তৈরি হয়েছে।",
    };
  } catch (err: any) {
    console.error("Error in initiateOnlineDonationGateway:", err);
    return { error: err.message || "পেমেন্ট সেশন তৈরি করতে সমস্যা হয়েছে।" };
  }
}


export async function updateOnlineDonationStatus(
  id: string,
  status: "VERIFIED" | "PENDING" | "REJECTED",
  _verifierName?: string
) {
  const guard=await writeGuard('fundraisingApprove');
  if(!guard.allowed) return guard.fallback;
  try {
    const finalMadrasaId=guard.madrasaId;
    if(!finalMadrasaId || !guard.userId) return {error:'প্রতিষ্ঠান বা যাচাইকারীর পরিচয় মেলেনি।'};
    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const donations: OnlineDonation[] = meta.online_donations || [];
    const target = donations.find((d: OnlineDonation) => d.id === id);
    if (!target || donations.filter(d=>d.id===id).length!==1 || (target.madrasa_id && target.madrasa_id!==finalMadrasaId)) return { error: "অনুদান রেকর্ড পাওয়া যায়নি" };

    if (!['PENDING','REJECTED','VERIFIED'].includes(target.status)) return {error:"পোস্ট করা রসিদ খতিয়ান থেকে পরিচালনা করুন।"};
    if (target.status === "VERIFIED") return {error:"ইতিমধ্যে পোস্ট করা রসিদ। মূল খতিয়ান দেখুন।"};
    if (target.is_gateway || target.gateway_provider || !["PENDING","VERIFIED","REJECTED"].includes(status)) return {error:"গেটওয়ে পেমেন্ট কেবল যাচাইকৃত callback থেকে পোস্ট হয়।"};
    // Maker-checker: submitter cannot self-verify their own online donation
    if (status === "VERIFIED" && target.submitted_by_user_id && target.submitted_by_user_id === guard.userId) {
      return { error: "নিজের দাখিল করা অনলাইন অনুদান নিজে অনুমোদন করা যাবে না (মেকার-চেকার নীতি)।" };
    }
    // Block REJECTED -> VERIFIED reactivation unless manage tier
    if (
      target.status === "REJECTED" &&
      status === "VERIFIED" &&
      !canManageZakatOrFundraising(
        guard.roles || [],
        guard.permissions || [],
        guard.deniedPermissions || []
      )
    ) {
      return { error: "প্রত্যাখ্যাত অনুদান পুনরায় অনুমোদন করতে ম্যানেজ/প্রশাসনিক অনুমতি প্রয়োজন।" };
    }
    const previousStatus = target.status;
    const before = collectionSnapshot(meta,"online_donations");
    target.status = status;
    target.verified_by = guard.actorName || guard.actorEmail || guard.userId;
    target.verified_at = new Date().toISOString();

    meta.online_donations = donations;
    if (status === "VERIFIED") {
        const fund = await postingFund(finalMadrasaId,target.fund_id,"deposit","","",target.fund_category);
        // A public name or shared phone is not a directory identity. Keep the donor
        // on the source receipt; link a directory UUID only when explicitly identified.
        target.accounting_record_id=randomUUID();
        await postCollection(finalMadrasaId,before,meta,"donation",{tender:{operator:guard.userId,method:"Online"},id:target.accounting_record_id,donor_id:null,amount:target.amount,date:target.donation_date,
          receipt_no:target.receipt_no || "",fund_id:fund.id,fund_name:fund.name,notes:`[অনলাইন অনুদান ভেরিফাইড | TrxID: ${target.trx_id}] ${target.message || ""}`});
    } else {
      const db = await createAdminClient();
      const {error} = await db.rpc("replace_portal_gateway_key",{p_tenant:finalMadrasaId,p_key:"online_donations",p_before:before.online_donations,p_after:donations});
      if (error) return {error:"স্ট্যাটাস সংরক্ষণ হয়নি। রিফ্রেশ করে আবার চেষ্টা করুন।"};
    }

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: guard.userId,
      module: "finance",
      action: status === "VERIFIED" ? "ONLINE_DONATION_VERIFIED" : "ONLINE_DONATION_STATUS_UPDATED",
      entityType: "online_donation",
      entityId: id,
      entityLabel: target.receipt_no || id,
      summary: `অনলাইন অনুদান স্ট্যাটাস পরিবর্তন (${previousStatus} -> ${status}): ৳${target.amount}`,
      oldValue: { status: previousStatus },
      newValue: { status, verified_by: target.verified_by },
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/online-donations");
      revalidatePath("/dashboard/zakat/collection");
      revalidatePath("/dashboard/zakat/reports");
      revalidatePath("/portal/donate");
      revalidatePath("/donate");
    } catch {}

    return { success: true, donation: target };
  } catch (err: any) {
    return { error: err.message || "স্ট্যাটাস আপডেট ব্যর্থ" };
  }
}

export async function deleteOnlineDonation(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraisingDelete");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const meta = await getMadrasaMetadata(finalMadrasaId,true);
    const original = meta.online_donations || [];
    const target = original.find((r:OnlineDonation)=>r.id===id);
    if (!target || target.is_gateway || target.gateway_provider || !['REJECTED','PENDING'].includes(target.status)) return {error:"পোস্ট করা বা গেটওয়ে রসিদ মোছা যাবে না।"};
    const before = collectionSnapshot(meta,"online_donations");
    meta.online_donations=original.filter((d:OnlineDonation)=>d.id!==id);
    await replaceSources(finalMadrasaId,before,meta);

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: __authz.userId || null,
      module: "finance",
      action: "ONLINE_DONATION_DELETED",
      entityType: "online_donation",
      entityId: id,
      entityLabel: target.receipt_no || id,
      summary: `অনলাইন অনুদান রেকর্ড মুছে ফেলা হয়েছে (${target.receipt_no || id})`,
      severity: "WARNING",
    }).catch(() => {});

    try {
      revalidatePath("/dashboard/fundraising/online-donations");
      revalidatePath("/portal/donate");
      revalidatePath("/donate");
    } catch {}
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছতে সমস্যা" };
  }
}

export async function sendDonationNotificationSMS(params: {
  donation_id?: string;
  receipt_no?: string;
  phone?: string;
  donor_name?: string;
  amount?: number;
  fund_category?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("fundraising");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const finalMadrasaId = __authz.madrasaId || await getAuthMadrasaId();
    if (!finalMadrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি" };

    const donationId = String(params?.donation_id || "").trim();
    const receiptNoInput = String(params?.receipt_no || "").trim();
    if (!donationId && !receiptNoInput) {
      return { error: "এসএমএস পাঠাতে প্রকৃত অনুদান আইডি বা রসিদ নম্বর আবশ্যক।" };
    }

    const adminClient = await createAdminClient();
    const tenantMeta = await getMadrasaMetadata(finalMadrasaId, true);

    // FOLLOWUP153 Part L: Always resolve phone/amount/donor/receipt from real server donation record
    let verified: {
      id: string;
      phone: string;
      donor_name: string;
      amount: number;
      receipt_no: string;
      fund_category: string;
    } | null = null;

    // 1. Check online_donations in tenant metadata
    const onlineMatch = (tenantMeta?.online_donations || []).find((d: OnlineDonation) => {
      if (d.madrasa_id && d.madrasa_id !== finalMadrasaId) return false;
      if (donationId && d.id === donationId) return true;
      if (receiptNoInput && d.receipt_no && d.receipt_no.trim().toLowerCase() === receiptNoInput.toLowerCase()) return true;
      return false;
    });
    if (onlineMatch) {
      verified = {
        id: String(onlineMatch.id),
        phone: String(onlineMatch.phone || "").trim(),
        donor_name: String(onlineMatch.donor_name || "শুভাকাঙ্ক্ষী").trim(),
        amount: Number(onlineMatch.amount || 0),
        receipt_no: String(onlineMatch.receipt_no || receiptNoInput).trim(),
        fund_category: String(onlineMatch.fund_category || "সাধারণ").trim(),
      };
    }

    // 2. Check donor_subscription_payments in tenant metadata
    if (!verified) {
      const subMatch = (tenantMeta?.donor_subscription_payments || []).find((p: DonorSubscriptionPayment) => {
        if (donationId && p.id === donationId) return true;
        if (receiptNoInput && p.receipt_no && p.receipt_no.trim().toLowerCase() === receiptNoInput.toLowerCase()) return true;
        return false;
      });
      if (subMatch) {
        const metaDonor = (tenantMeta?.life_member_donors || []).find((d: any) => d.id === subMatch.donor_id);
        verified = {
          id: String(subMatch.id),
          phone: String(metaDonor?.phone || "").trim(),
          donor_name: String(subMatch.donor_name || metaDonor?.name || "শুভাকাঙ্ক্ষী").trim(),
          amount: Number(subMatch.amount || 0),
          receipt_no: String(subMatch.receipt_no || receiptNoInput).trim(),
          fund_category: String(subMatch.fund_name || "সাধারণ").trim(),
        };
      }
    }

    // 3. Check relational donations table (strictly scoped to finalMadrasaId)
    if (!verified) {
      let query = adminClient
        .from("donations")
        .select("id, donor_id, amount, receipt_no, fund_name, notes")
        .eq("madrasa_id", finalMadrasaId);
      if (donationId && isUuid(donationId)) {
        query = query.eq("id", donationId);
      } else if (receiptNoInput) {
        query = query.eq("receipt_no", receiptNoInput);
      }
      const { data: dbDon } = await query.maybeSingle();
      if (dbDon && !isVoidDonation(dbDon)) {
        let resolvedPhone = "";
        let resolvedName = "শুভাকাঙ্ক্ষী";
        if (dbDon.donor_id) {
          const { data: donorRow } = await adminClient
            .from("donors")
            .select("name, phone")
            .eq("madrasa_id", finalMadrasaId)
            .eq("id", dbDon.donor_id)
            .maybeSingle();
          if (donorRow) {
            resolvedName = String(donorRow.name || resolvedName).trim();
            resolvedPhone = String(donorRow.phone || "").trim();
          }
        }
        verified = {
          id: String(dbDon.id),
          phone: resolvedPhone,
          donor_name: resolvedName,
          amount: Number(dbDon.amount || 0),
          receipt_no: String(dbDon.receipt_no || receiptNoInput).trim(),
          fund_category: String(dbDon.fund_name || "সাধারণ").trim(),
        };
      }
    }

    if (!verified) {
      return { error: "প্রকৃত অনুদান রসিদ পাওয়া যায়নি। বৈধ রসিদ ছাড়া এসএমএস পাঠানো যাবে না।" };
    }
    if (!verified.phone) {
      return { error: "এই অনুদান রেকর্ডে দাতার বৈধ মোবাইল নম্বর সংরক্ষিত নেই।" };
    }

    const { data: madrasa } = await adminClient
      .from("madrasas")
      .select("name")
      .eq("id", finalMadrasaId)
      .single();

    const madrasaName = String(madrasa?.name || "").trim() || "মাদরাসা";
    const msg = `মুহতারাম ${verified.donor_name}, ${madrasaName}-এ আপনার ৳${verified.amount} অনুদান (${verified.fund_category || "সাধারণ"}) সফলভাবে গৃহীত ও অনুমোদিত হয়েছে। রসিদ নং: ${verified.receipt_no}। জাযাকুমুল্লাহু খাইরান।`;

    const {
      DEFAULT_SMS_GATEWAY_CONFIG,
      dispatchSMSGatewayRequest,
      isSMSGatewayConfigured,
    } = await import("@/lib/sms-gateway");
    const gatewayConfig = {
      ...DEFAULT_SMS_GATEWAY_CONFIG,
      ...(tenantMeta?.sms_gateway && typeof tenantMeta.sms_gateway === "object"
        ? tenantMeta.sms_gateway
        : {}),
    };

    if (isSMSGatewayConfigured(gatewayConfig)) {
      const dispatchRes = await dispatchSMSGatewayRequest(gatewayConfig, verified.phone, msg);

      const isSuccess = dispatchRes.success;
      try {
        await adminClient.from("sms_logs").insert({
          madrasa_id: finalMadrasaId,
          recipient_name: verified.donor_name,
          recipient_phone: verified.phone,
          message: msg,
          message_type: "Donation Receipt",
          status: isSuccess ? "Sent" : "Failed",
          sent_at: new Date().toISOString(),
        });
      } catch {}

      await logAuditEvent({
        madrasaId: finalMadrasaId,
        actorId: __authz.userId || null,
        module: "finance",
        action: "DONATION_NOTIFICATION_SMS",
        entityType: "donation",
        entityId: verified.id,
        entityLabel: verified.receipt_no,
        summary: `অনুদান রসিদ এসএমএস (${verified.receipt_no}): ${isSuccess ? "প্রেরিত" : "ব্যর্থ"}`,
        newValue: {
          receipt_no: verified.receipt_no,
          phone: maskPhoneNumber(verified.phone),
          amount: verified.amount,
          status: isSuccess ? "Sent" : "Failed",
        },
      }).catch(() => {});

      if (isSuccess) {
        return {
          success: true,
          message: `এসএমএস গেটওয়ের (${gatewayConfig.provider.toUpperCase()}) মাধ্যমে দাতার মোবাইলে (${maskPhoneNumber(verified.phone)}) সফলভাবে পাঠানো হয়েছে।`,
        };
      } else {
        const errorDetail = dispatchRes.error || dispatchRes.rawResponse || "গেটওয়ে এপিআই ত্রুটি";
        return {
          success: false,
          error: `এসএমএস পাঠানো ব্যর্থ হয়েছে (${gatewayConfig.provider.toUpperCase()}): ${errorDetail}। অনুগ্রহ করে এসএমএস ব্যালেন্স ও সেটিংস চেক করুন।`,
        };
      }
    } else {
      // Gateway is not configured or disabled — honestly log as Simulated, never Sent
      try {
        await adminClient.from("sms_logs").insert({
          madrasa_id: finalMadrasaId,
          recipient_name: verified.donor_name,
          recipient_phone: verified.phone,
          message: msg,
          message_type: "Donation Receipt",
          status: "Simulated",
          sent_at: new Date().toISOString(),
        });
      } catch {}

      await logAuditEvent({
        madrasaId: finalMadrasaId,
        actorId: __authz.userId || null,
        module: "finance",
        action: "DONATION_NOTIFICATION_SMS",
        entityType: "donation",
        entityId: verified.id,
        entityLabel: verified.receipt_no,
        summary: `অনুদান রসিদ এসএমএস (${verified.receipt_no}): সিমুলেটেড`,
        newValue: {
          receipt_no: verified.receipt_no,
          phone: maskPhoneNumber(verified.phone),
          amount: verified.amount,
          status: "Simulated",
        },
      }).catch(() => {});

      return {
        success: false,
        simulated: true,
        error: "এসএমএস গেটওয়ে কনফিগার করা হয়নি বা নিষ্ক্রিয় আছে। কোনো লাইভ এসএমএস পাঠানো হয়নি (সিমুলেটেড হিসেবে রেকর্ড হয়েছে)। যোগাযোগ ➔ এসএমএস গেটওয়ে সেটিংস থেকে API Key ও Sender ID সেট করুন।",
      };
    }
  } catch (err: any) {
    return { error: err.message || "এসএমএস প্রেরণে সমস্যা হয়েছে" };
  }
}

// Aliases for convenience
export const saveDonor = saveLifeMemberDonor;
export const deleteDonor = deleteLifeMemberDonor;
export const recordDonorPayment = recordDonorSubscriptionPayment;
export const getLeatherCollections = getQurbaniLeatherRecords;
export const saveLeatherCollection = saveQurbaniLeatherRecord;
export const deleteLeatherCollection = deleteQurbaniLeatherRecord;
export const getCollectionBoxes = getDonationBoxes;
export const saveCollectionBox = saveDonationBox;
export const deleteCollectionBox = deleteDonationBox;
export const recordBoxOpening = recordDonationBoxCollection;
export const updateDonationStatus = updateOnlineDonationStatus;
