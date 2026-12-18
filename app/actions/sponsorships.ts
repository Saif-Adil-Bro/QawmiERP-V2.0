"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { canManageZakatOrFundraising } from "@/lib/finance/access";
import { maskDonorSensitiveFields } from "@/lib/pii-masking";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getMadrasaMetadata, hydrateStudentWithMetadata } from "@/lib/sessions";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import { logAuditEvent } from "@/lib/audit-log";
import { toDhakaDateString } from "@/lib/date-utils";
import { addDonation, getFunds } from "@/app/actions/zakat";
import { saveLifeMemberDonor } from "@/app/actions/fundraising";
import {
  buildDonorStatements,
  computeSponsorshipFinancials,
  computeSponsorshipWorkspaceSummary,
  isMissingSponsorshipTableError,
  isOrphanStudent,
  ROUND18_MISSING_TABLE_MSG,
  SPONSORSHIP_STATUS_LABELS_BN,
  suggestDefaultSponsorshipFund,
  type DonorSponsorshipStatement,
  type OrphanStudentSummary,
  type SponsorshipDonationLink,
  type SponsorshipRow,
  type SponsorshipStatus,
  type SponsorshipWithDetails,
  type SponsorshipWorkspaceSummary,
} from "@/lib/sponsorships";
import type { FundItem } from "@/lib/fund-utils";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SPONSORSHIP_AMOUNT = 10_000_000;
const ALLOWED_PAYMENT_METHODS = new Set([
  "cash",
  "bank",
  "bank transfer",
  "bkash",
  "nagad",
  "rocket",
  "mobile banking",
  "online",
  "card",
  "cheque",
  "other",
]);

function isRealIsoDate(val: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export interface SponsorDonorOption {
  id: string;
  name: string;
  phone: string;
  address: string;
  donor_type: string;
}

export interface SponsorshipWorkspaceData {
  migrationMissing: boolean;
  error?: string | null;
  asOfDate: string;
  sponsorships: SponsorshipWithDetails[];
  orphanStudents: OrphanStudentSummary[];
  allStudents: Array<{ id: string; name: string; roll_number: string; class_name: string; is_orphan: boolean }>;
  donors: SponsorDonorOption[];
  funds: FundItem[];
  suggestedFundId: string;
  summary: SponsorshipWorkspaceSummary;
  donorStatements: DonorSponsorshipStatement[];
  madrasaInfo: { name: string; address: string; phone: string; logo_url?: string };
}

export async function getSponsorshipWorkspaceData(
  asOfDateInput?: string,
): Promise<SponsorshipWorkspaceData> {
  const guard = await writeGuard("fundraisingRead");
  if (!guard.allowed) {
    throw new Error(guard.error || "স্পনসরশিপ তথ্য দেখার অনুমতি নেই।");
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = guard.madrasaId || (await getAuthMadrasaId(supabase, user));
  if (!madrasaId) {
    throw new Error("প্রতিষ্ঠান পাওয়া যায়নি।");
  }

  const actorRoles = Array.isArray(guard.roles)
    ? guard.roles
    : guard.actorRole
      ? [guard.actorRole]
      : [];
  const deniedPerms = Array.isArray(guard.deniedPermissions) ? guard.deniedPermissions : [];
  const effectivePerms = Array.isArray(guard.permissions) ? guard.permissions : [];
  const allowUnmasked =
    !deniedPerms.includes("data.unmask") &&
    (actorRoles.includes("super_admin") ||
      actorRoles.includes("muhtamim") ||
      effectivePerms.includes("data.unmask"));

  const asOfDate =
    asOfDateInput && isRealIsoDate(asOfDateInput)
      ? asOfDateInput
      : toDhakaDateString();

  const adminClient = await createAdminClient();

  const [
    madrasaInfoRaw,
    meta,
    studentsRes,
    classesRes,
    donorsRes,
    fundsRaw,
    sponsorshipsRes,
    linkedDonationsRes,
  ] = await Promise.all([
    getMadrasaInfo(madrasaId).catch(() => null),
    getMadrasaMetadata(madrasaId, false).catch(() => ({} as any)),
    adminClient
      .from("students")
      .select("id, first_name, last_name, roll_number, class_id, father_name")
      .eq("madrasa_id", madrasaId)
      .order("first_name"),
    adminClient
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", madrasaId),
    adminClient
      .from("donors")
      .select("id, name, phone, address, donor_type")
      .eq("madrasa_id", madrasaId)
      .order("name"),
    getFunds(madrasaId).catch(() => [] as FundItem[]),
    adminClient
      .from("sponsorships")
      .select(
        "id, madrasa_id, donor_id, student_id, monthly_amount, start_date, end_date, status, notes, created_by, created_at, updated_at",
      )
      .eq("madrasa_id", madrasaId)
      .order("created_at", { ascending: false }),
    adminClient
      .from("donations")
      .select("id, sponsorship_id, donor_id, amount, donation_date, receipt_no, fund_name, status")
      .eq("madrasa_id", madrasaId)
      .not("sponsorship_id", "is", null),
  ]);

  if (studentsRes.error) {
    console.error("[getSponsorshipWorkspaceData] students query failed:", studentsRes.error);
  }
  if (classesRes.error) {
    console.error("[getSponsorshipWorkspaceData] classes query failed:", classesRes.error);
  }
  if (donorsRes.error) {
    console.error("[getSponsorshipWorkspaceData] donors query failed:", donorsRes.error);
  }

  const workspaceError = studentsRes.error
    ? "শিক্ষার্থীদের তালিকা লোড করা যায়নি।"
    : classesRes.error || donorsRes.error
      ? "স্পনসরশিপ তথ্য লোড করতে সমস্যা হয়েছে।"
      : null;

  const migrationMissing =
    isMissingSponsorshipTableError(sponsorshipsRes.error) ||
    isMissingSponsorshipTableError(linkedDonationsRes.error);

  const classMap = new Map<string, string>(
    (classesRes.data || []).map((c: any) => [String(c.id), String(c.name || "")]),
  );

  const donorMap = new Map<string, SponsorDonorOption>();
  const donors: SponsorDonorOption[] = (donorsRes.data || []).map((rawDonor: any) => {
    const d = maskDonorSensitiveFields(rawDonor, allowUnmasked);
    const item: SponsorDonorOption = {
      id: String(d.id),
      name: String(d.name || "দাতা"),
      phone: String(d.phone || ""),
      address: String(d.address || ""),
      donor_type: String(d.donor_type || "General"),
    };
    donorMap.set(item.id, item);
    return item;
  });

  type HydratedStudentRow = {
    id: string;
    name: string;
    roll_number: string;
    class_id: string;
    class_name: string;
    father_name: string;
    is_orphan: boolean;
    student_status: string;
  };

  const hydratedStudents: HydratedStudentRow[] = (studentsRes.data || []).map((raw: any) => {
    const h = hydrateStudentWithMetadata(raw, meta);
    const fullName = `${h.first_name || ""} ${h.last_name || ""}`.trim() || "শিক্ষার্থী";
    const className = classMap.get(String(h.class_id || "")) || h.class_name || "অনির্ধারিত";
    const profile = meta?.student_profiles?.[raw.id];
    const orphan = isOrphanStudent(h, profile);
    return {
      id: String(raw.id),
      name: fullName,
      roll_number: String(h.roll_number || ""),
      class_id: String(h.class_id || ""),
      class_name: className,
      father_name: String(h.father_name || ""),
      is_orphan: orphan,
      student_status: String(h.student_status || "ACTIVE").toUpperCase(),
    };
  });

  const studentMap = new Map<string, HydratedStudentRow>(
    hydratedStudents.map((s) => [s.id, s]),
  );

  const rawSponsorships: SponsorshipRow[] = migrationMissing
    ? []
    : ((sponsorshipsRes.data || []) as any[]).map((r) => ({
        id: String(r.id),
        madrasa_id: String(r.madrasa_id),
        donor_id: String(r.donor_id),
        student_id: String(r.student_id),
        monthly_amount: Number(r.monthly_amount) || 0,
        start_date: String(r.start_date || "").slice(0, 10),
        end_date: r.end_date ? String(r.end_date).slice(0, 10) : null,
        status: (r.status || "active") as SponsorshipStatus,
        notes: r.notes || null,
        created_by: r.created_by || null,
        created_at: r.created_at,
        updated_at: r.updated_at,
      }));

  const linkedDonations: SponsorshipDonationLink[] = migrationMissing
    ? []
    : ((linkedDonationsRes.data || []) as any[]).map((d) => ({
        id: String(d.id),
        sponsorship_id: d.sponsorship_id ? String(d.sponsorship_id) : null,
        donor_id: d.donor_id ? String(d.donor_id) : null,
        amount: Number(d.amount) || 0,
        donation_date: String(d.donation_date || "").slice(0, 10),
        receipt_no: d.receipt_no || null,
        fund_name: d.fund_name || null,
        status: d.status || "COMPLETED",
      }));

  const sponsorships: SponsorshipWithDetails[] = rawSponsorships.map((sp) => {
    const donor = donorMap.get(sp.donor_id);
    const stu = studentMap.get(sp.student_id);
    const financials = computeSponsorshipFinancials(sp, linkedDonations, asOfDate);
    return {
      ...sp,
      donor_name: donor?.name || "অজানা কাফিল",
      donor_phone: donor?.phone || "",
      donor_address: donor?.address || "",
      student_name: stu?.name || "অজানা শিক্ষার্থী",
      student_roll: stu?.roll_number || "",
      class_name: stu?.class_name || "অনির্ধারিত",
      financials,
    };
  });

  const activeStudentIds = new Set(
    sponsorships.filter((s) => s.status === "active").map((s) => s.student_id),
  );

  const orphanStudents: OrphanStudentSummary[] = hydratedStudents
    .filter((s) => s.is_orphan && !["GRADUATED", "DROPOUT", "ALUMNI", "TC"].includes(s.student_status))
    .map((s) => ({
      id: s.id,
      name: s.name,
      roll_number: s.roll_number,
      class_id: s.class_id,
      class_name: s.class_name,
      father_name: s.father_name,
      has_active_sponsorship: activeStudentIds.has(s.id),
    }));

  const activeFunds: FundItem[] = ((fundsRaw || []) as FundItem[]).filter(
    (f) => f && f.is_active !== false,
  );
  const suggestedFund = suggestDefaultSponsorshipFund(activeFunds);

  const summary = computeSponsorshipWorkspaceSummary(orphanStudents, sponsorships);
  const donorStatements = buildDonorStatements(sponsorships);
  const pubInfo = madrasaInfoRaw ? toPublicMadrasaInfo(madrasaInfoRaw) : null;

  return {
    migrationMissing,
    error: workspaceError,
    asOfDate,
    sponsorships,
    orphanStudents,
    allStudents: hydratedStudents.map((s) => ({
      id: s.id,
      name: s.name,
      roll_number: s.roll_number,
      class_name: s.class_name,
      is_orphan: s.is_orphan,
    })),
    donors,
    funds: activeFunds,
    suggestedFundId: suggestedFund?.id || "",
    summary,
    donorStatements,
    madrasaInfo: {
      name: pubInfo?.name || "মাদরাসা",
      address: pubInfo?.address || "",
      phone: pubInfo?.phone || "",
      logo_url: pubInfo?.logo_url || "",
    },
  };
}

export async function createSponsorship(input: {
  donorId?: string;
  newDonor?: {
    name: string;
    phone?: string;
    address?: string;
  };
  studentId: string;
  monthlyAmount: number;
  startDate: string;
  notes?: string;
}): Promise<{ success?: boolean; sponsorship?: SponsorshipRow; error?: string }> {
  const guard = await writeGuard("fundraising");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const madrasaId = guard.madrasaId;
  const studentId = String(input.studentId || "").trim();
  const monthlyAmount = Number(input.monthlyAmount);
  const startDate = String(input.startDate || "").trim();
  const notes = String(input.notes || "").trim().slice(0, 400) || null;
  const requestedDonorId = String(input.donorId || "").trim();
  const newDonorName = String(input.newDonor?.name || "").trim();

  if (!studentId || !UUID_RE.test(studentId)) {
    return { error: "সঠিক শিক্ষার্থী নির্বাচন করুন।" };
  }
  if (!Number.isFinite(monthlyAmount) || monthlyAmount <= 0 || monthlyAmount > MAX_SPONSORSHIP_AMOUNT) {
    return { error: "মাসিক স্পনসরশিপের অঙ্ক ০-এর বেশি হতে হবে।" };
  }
  if (!isRealIsoDate(startDate)) {
    return { error: "শুরুর তারিখ সঠিক নয় (YYYY-MM-DD)।" };
  }
  if (!requestedDonorId && !newDonorName) {
    return { error: "সঠিক কাফিল (দাতা) নির্বাচন করুন বা নতুন কাফিল যোগ করুন।" };
  }
  if (requestedDonorId && !UUID_RE.test(requestedDonorId)) {
    return { error: "সঠিক কাফিল (দাতা) নির্বাচন করুন বা নতুন কাফিল যোগ করুন।" };
  }

  try {
    const adminClient = await createAdminClient();

    // 1. Validate student ownership & check active sponsorship BEFORE creating any new donor (zero orphans)
    const [studentRes, existingActiveRes] = await Promise.all([
      adminClient
        .from("students")
        .select("id, first_name, last_name, madrasa_id")
        .eq("id", studentId)
        .eq("madrasa_id", madrasaId)
        .maybeSingle(),
      adminClient
        .from("sponsorships")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("student_id", studentId)
        .eq("status", "active")
        .maybeSingle(),
    ]);

    if (studentRes.error) {
      console.error("[createSponsorship] student check failed:", studentRes.error);
      return { error: "শিক্ষার্থী যাচাই করা যায়নি। আবার চেষ্টা করুন।" };
    }
    if (!studentRes.data) {
      return { error: "নির্বাচিত শিক্ষার্থী এই প্রতিষ্ঠানের নয়।" };
    }
    if (existingActiveRes.error) {
      if (isMissingSponsorshipTableError(existingActiveRes.error)) {
        return { error: ROUND18_MISSING_TABLE_MSG };
      }
      console.error("[createSponsorship] active check failed:", existingActiveRes.error);
      return { error: "স্পনসরশিপ যাচাই করা যায়নি। আবার চেষ্টা করুন।" };
    }
    if (existingActiveRes.data) {
      return {
        error: "এই শিক্ষার্থীর ইতিমধ্যেই একজন সক্রিয় কাফিল (স্পনসর) আছেন। নতুন কাফিল যোগ করার আগে বর্তমান স্পনসরশিপ সমাপ্ত বা বিরতিতে নিন।",
      };
    }

    const studentName = `${studentRes.data.first_name || ""} ${studentRes.data.last_name || ""}`.trim() || "শিক্ষার্থী";

    // 2. Resolve existing donor or create new donor ONLY after all pre-checks pass
    let donorId = requestedDonorId;
    let donorName = "";

    if (!donorId && newDonorName) {
      const created = await saveLifeMemberDonor({
        name: newDonorName.slice(0, 120),
        phone: String(input.newDonor?.phone || "").trim().slice(0, 30),
        address: String(input.newDonor?.address || "").trim().slice(0, 250),
        member_type: "MONTHLY_DONOR",
        pledge_amount: monthlyAmount,
        notes: "এতিম স্পনসর (কাফিল)",
      });
      if (created?.error || !created?.id) {
        return { error: created?.error || "নতুন কাফিল তৈরি করা যায়নি।" };
      }
      donorId = String(created.id);
      donorName = newDonorName;
    }

    if (!donorId || !UUID_RE.test(donorId)) {
      return { error: "সঠিক কাফিল (দাতা) নির্বাচন করুন বা নতুন কাফিল যোগ করুন।" };
    }

    const donorRes = await adminClient
      .from("donors")
      .select("id, name, madrasa_id")
      .eq("id", donorId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (donorRes.error || !donorRes.data) {
      return { error: "নির্বাচিত কাফিল (দাতা) এই প্রতিষ্ঠানের নয়।" };
    }
    donorName = donorName || String(donorRes.data.name || "কাফিল");

    // 3. Insert sponsorship (moves NO money, posts NOTHING to books/GL)
    const { data: inserted, error: insErr } = await adminClient
      .from("sponsorships")
      .insert({
        madrasa_id: madrasaId,
        donor_id: donorId,
        student_id: studentId,
        monthly_amount: Math.round(monthlyAmount * 100) / 100,
        start_date: startDate,
        status: "active",
        notes,
        created_by: guard.userId || null,
      })
      .select(
        "id, madrasa_id, donor_id, student_id, monthly_amount, start_date, end_date, status, notes, created_by, created_at, updated_at",
      )
      .single();

    if (insErr || !inserted) {
      if (isMissingSponsorshipTableError(insErr)) {
        return { error: ROUND18_MISSING_TABLE_MSG };
      }
      if (String(insErr?.code || "") === "23505") {
        return {
          error: "এই শিক্ষার্থীর ইতিমধ্যেই একজন সক্রিয় কাফিল (স্পনসর) আছেন।",
        };
      }
      console.error("[createSponsorship] insert failed:", insErr);
      return { error: "স্পনসরশিপ সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      actorName: guard.actorName || null,
      module: "finance",
      action: "SPONSORSHIP_CREATED",
      entityType: "sponsorship",
      entityId: String(inserted.id),
      entityLabel: `${donorName} → ${studentName}`,
      summary: `কাফিল "${donorName}"-কে শিক্ষার্থী "${studentName}"-এর জন্য মাসিক ৳${monthlyAmount} স্পনসরশিপ বরাদ্দ করা হয়েছে (${startDate} থেকে)`,
      newValue: {
        id: inserted.id,
        donor_id: donorId,
        student_id: studentId,
        monthly_amount: inserted.monthly_amount,
        start_date: startDate,
        status: "active",
      },
    });

    revalidatePath("/dashboard/fundraising/sponsors");
    revalidatePath("/dashboard/fundraising/donors");

    return { success: true, sponsorship: inserted as SponsorshipRow };
  } catch (err: any) {
    if (isMissingSponsorshipTableError(err)) {
      return { error: ROUND18_MISSING_TABLE_MSG };
    }
    console.error("[createSponsorship] unexpected error:", err);
    return { error: "স্পনসরশিপ সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
  }
}

export async function updateSponsorshipStatus(input: {
  sponsorshipId: string;
  status: SponsorshipStatus;
  endDate?: string;
  notes?: string;
}): Promise<{ success?: boolean; sponsorship?: SponsorshipRow; error?: string }> {
  const nextStatus = input.status;
  if (!["active", "paused", "ended"].includes(nextStatus)) {
    return { error: "অবস্থা সঠিক নয়।" };
  }

  // Ending a sponsorship requires delete tier; pausing/resuming requires edit tier (never create-only).
  const guard = await writeGuard(nextStatus === "ended" ? "fundraisingDelete" : "fundraisingEdit");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const madrasaId = guard.madrasaId;
  const sponsorshipId = String(input.sponsorshipId || "").trim();

  if (!sponsorshipId || !UUID_RE.test(sponsorshipId)) {
    return { error: "স্পনসরশিপ আইডি সঠিক নয়।" };
  }

  try {
    const adminClient = await createAdminClient();
    const { data: current, error: fetchErr } = await adminClient
      .from("sponsorships")
      .select(
        "id, madrasa_id, donor_id, student_id, monthly_amount, start_date, end_date, status, notes",
      )
      .eq("id", sponsorshipId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (fetchErr) {
      if (isMissingSponsorshipTableError(fetchErr)) {
        return { error: ROUND18_MISSING_TABLE_MSG };
      }
      console.error("[updateSponsorshipStatus] fetch failed:", fetchErr);
      return { error: "স্পনসরশিপ তথ্য পড়া যায়নি।" };
    }
    if (!current) {
      return { error: "স্পনসরশিপ রেকর্ড পাওয়া যায়নি।" };
    }

    if (current.status === nextStatus) {
      return { success: true, sponsorship: current as SponsorshipRow };
    }

    // Reopening an ended sponsorship requires manage tier
    if (current.status === "ended" && nextStatus === "active") {
      const actorRoles = Array.isArray(guard.roles)
        ? guard.roles
        : guard.actorRole
          ? [guard.actorRole]
          : [];
      const canReopen = canManageZakatOrFundraising(
        actorRoles,
        guard.permissions || [],
        guard.deniedPermissions || [],
      );
      if (!canReopen) {
        return { error: "সমাপ্ত স্পনসরশিপ পুনরায় সক্রিয় করার অনুমতি কেবল প্রশাসনের রয়েছে।" };
      }
    }

    // If resuming to active, ensure no other active sponsorship exists for the same student
    if (nextStatus === "active") {
      const { data: otherActive, error: otherErr } = await adminClient
        .from("sponsorships")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .eq("student_id", current.student_id)
        .eq("status", "active")
        .neq("id", sponsorshipId)
        .maybeSingle();
      if (otherErr) {
        if (isMissingSponsorshipTableError(otherErr)) {
          return { error: ROUND18_MISSING_TABLE_MSG };
        }
        console.error("[updateSponsorshipStatus] active conflict check failed:", otherErr);
        return { error: "অন্যান্য সক্রিয় স্পনসরশিপ যাচাই করা যায়নি।" };
      }
      if (otherActive) {
        return {
          error: "এই শিক্ষার্থীর অন্য একটি সক্রিয় স্পনসরশিপ ইতিমধ্যেই চালু আছে।",
        };
      }
    }

    let effectiveEndDate: string | null = current.end_date || null;
    if (nextStatus === "ended") {
      if (input.endDate !== undefined && String(input.endDate).trim() !== "") {
        const cleanEnd = String(input.endDate).trim();
        if (!isRealIsoDate(cleanEnd)) {
          return { error: "সমাপ্তির তারিখ সঠিক নয় (YYYY-MM-DD)।" };
        }
        if (current.start_date && cleanEnd < String(current.start_date).slice(0, 10)) {
          return { error: "সমাপ্তির তারিখ শুরুর তারিখের আগে হতে পারবে না।" };
        }
        effectiveEndDate = cleanEnd;
      } else {
        const today = toDhakaDateString();
        const startStr = String(current.start_date || "").slice(0, 10);
        effectiveEndDate = startStr && today < startStr ? startStr : today;
      }
    } else if (nextStatus === "active") {
      effectiveEndDate = null;
    }

    const updatedNotes =
      input.notes !== undefined
        ? String(input.notes || "").trim().slice(0, 400) || null
        : current.notes;

    const { data: updated, error: updErr } = await adminClient
      .from("sponsorships")
      .update({
        status: nextStatus,
        end_date: effectiveEndDate,
        notes: updatedNotes,
        updated_at: new Date().toISOString(),
      })
      .eq("id", sponsorshipId)
      .eq("madrasa_id", madrasaId)
      .select(
        "id, madrasa_id, donor_id, student_id, monthly_amount, start_date, end_date, status, notes, created_by, created_at, updated_at",
      )
      .single();

    if (updErr || !updated) {
      if (isMissingSponsorshipTableError(updErr)) {
        return { error: ROUND18_MISSING_TABLE_MSG };
      }
      if (String(updErr?.code || "") === "23505") {
        return {
          error: "এই শিক্ষার্থীর অন্য একটি সক্রিয় স্পনসরশিপ ইতিমধ্যেই চালু আছে।",
        };
      }
      console.error("[updateSponsorshipStatus] update failed:", updErr);
      return { error: "স্পনসরশিপের অবস্থা পরিবর্তন ব্যর্থ হয়েছে।" };
    }

    const auditAction =
      nextStatus === "paused"
        ? "SPONSORSHIP_PAUSED"
        : nextStatus === "ended"
          ? "SPONSORSHIP_ENDED"
          : "SPONSORSHIP_RESUMED";

    await logAuditEvent({
      madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      actorName: guard.actorName || null,
      module: "finance",
      action: auditAction,
      entityType: "sponsorship",
      entityId: sponsorshipId,
      entityLabel: sponsorshipId,
      summary: `স্পনসরশিপের অবস্থা "${SPONSORSHIP_STATUS_LABELS_BN[current.status as SponsorshipStatus] || current.status}" থেকে "${SPONSORSHIP_STATUS_LABELS_BN[nextStatus]}" করা হয়েছে`,
      oldValue: { status: current.status, end_date: current.end_date },
      newValue: { status: nextStatus, end_date: effectiveEndDate },
    });

    revalidatePath("/dashboard/fundraising/sponsors");
    revalidatePath("/dashboard/fundraising/donors");

    return { success: true, sponsorship: updated as SponsorshipRow };
  } catch (err: any) {
    if (isMissingSponsorshipTableError(err)) {
      return { error: ROUND18_MISSING_TABLE_MSG };
    }
    console.error("[updateSponsorshipStatus] unexpected error:", err);
    return { error: "স্পনসরশিপের অবস্থা পরিবর্তন ব্যর্থ হয়েছে।" };
  }
}

/**
 * Records a sponsorship payment THROUGH the existing `addDonation` seam so the
 * fund books (`finance_receive_donation`), double-entry GL (`postGlForDonation`),
 * and donation audit (`DONATION_RECEIPT_CREATED`) each execute EXACTLY ONCE.
 */
export async function recordSponsorshipPayment(input: {
  sponsorshipId: string;
  donorId?: string;
  amount: number;
  fundId: string;
  fundName?: string;
  donationDate?: string;
  paymentMethod?: string;
  notes?: string;
  idempotencyKey?: string;
}): Promise<{ success?: boolean; donation?: any; error?: string }> {
  const guard = await writeGuard("zakat");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const madrasaId = guard.madrasaId;
  const sponsorshipId = String(input.sponsorshipId || "").trim();
  const amount = Number(input.amount);

  if (!sponsorshipId || !UUID_RE.test(sponsorshipId)) {
    return { error: "স্পনসরশিপ আইডি সঠিক নয়।" };
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_SPONSORSHIP_AMOUNT) {
    return { error: "পেমেন্টের অঙ্ক সঠিক নয়।" };
  }

  const today = toDhakaDateString();
  let effectiveDate = today;
  if (input.donationDate !== undefined && String(input.donationDate).trim() !== "") {
    const cleanDate = String(input.donationDate).trim();
    if (!isRealIsoDate(cleanDate)) {
      return { error: "পেমেন্টের তারিখ সঠিক নয় (YYYY-MM-DD)।" };
    }
    if (cleanDate > today) {
      return { error: "ভবিষ্যতের তারিখে স্পনসরশিপ পেমেন্ট গ্রহণ করা যাবে না।" };
    }
    effectiveDate = cleanDate;
  }

  const rawMethod = String(input.paymentMethod || "Cash").trim();
  if (!ALLOWED_PAYMENT_METHODS.has(rawMethod.toLowerCase())) {
    return { error: "পেমেন্ট মাধ্যম সঠিক নয়।" };
  }

  try {
    const adminClient = await createAdminClient();
    const { data: sp, error: spErr } = await adminClient
      .from("sponsorships")
      .select("id, madrasa_id, donor_id, student_id, status")
      .eq("id", sponsorshipId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (spErr) {
      if (isMissingSponsorshipTableError(spErr)) {
        return { error: ROUND18_MISSING_TABLE_MSG };
      }
      console.error("[recordSponsorshipPayment] lookup failed:", spErr);
      return { error: "স্পনসরশিপ যাচাই করা যায়নি।" };
    }
    if (!sp) {
      return { error: "স্পনসরশিপ রেকর্ড পাওয়া যায়নি।" };
    }
    if (sp.status && String(sp.status).toLowerCase() !== "active") {
      return { error: "বিরতিতে থাকা বা সমাপ্ত স্পনসরশিপে পেমেন্ট গ্রহণ করা যাবে না।" };
    }
    if (input.donorId && String(input.donorId).trim() !== String(sp.donor_id)) {
      return { error: "দাতা ও স্পনসরশিপের তথ্য মেলেনি।" };
    }

    const formData = new FormData();
    formData.set("donor_id", String(sp.donor_id));
    formData.set("sponsorship_id", sponsorshipId);
    formData.set("amount", String(Math.round(amount * 100) / 100));
    formData.set("fund_id", String(input.fundId || ""));
    if (input.fundName) formData.set("fund_name", String(input.fundName));
    formData.set("donation_date", effectiveDate);
    formData.set("payment_method", rawMethod);
    formData.set(
      "notes",
      String(input.notes || "").trim().slice(0, 400) || "এতিম স্পনসরশিপ (কাফিল) পেমেন্ট",
    );
    if (input.idempotencyKey && String(input.idempotencyKey).trim()) {
      formData.set("idempotency_key", String(input.idempotencyKey).trim().slice(0, 64));
    }

    // Delegate to the single existing donation seam (funds + GL + audit once)
    return await addDonation(null, formData);
  } catch (err: any) {
    if (isMissingSponsorshipTableError(err)) {
      return { error: ROUND18_MISSING_TABLE_MSG };
    }
    console.error("[recordSponsorshipPayment] unexpected error:", err);
    return { error: "স্পনসরশিপ পেমেন্ট সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}
