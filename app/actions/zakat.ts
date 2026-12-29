"use server";

import { toDhakaDateStringFrom, toDhakaDateString, getDhakaYear } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { canRestoreVoidedFinance } from "@/lib/finance/access";
import { revalidatePath } from "next/cache";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {isPostingUuid as isUuid} from "@/lib/finance/collection-links";
import {journalLegs} from '@/lib/finance/journal';
import {isSalaryVoucher,salaryAccess} from "@/lib/finance/staff-access";
import {isDonationIncomeEntry,ledgerEntries,money} from "@/lib/finance/entries";
import {feePortions} from "@/lib/finance/fee-portions";
import {readBooks} from "@/lib/finance/read-books";
import {reconcilePayments} from "@/lib/portal/ledger";
import { changeVoucherStatus } from "@/lib/finance/voucher-status";
import {
  DUPLICATE_FUND_CODE_ERROR_BN,
  ensureTenantFundPresets,
  financeRows,
  fundCatalog,
  isDuplicateFundCodeError,
  postingFund,
} from "@/lib/finance/funds";
import { collectionFund, isRestrictedFund, exactFundLabel, storedFund, bazarFund, REVIEW_FUND, type ReviewRow,type DonorFrequency, settlementIndex, unmatchedMahfil, FundItem, DonorItem, DonationItem, FundTransactionRecord, parseExpenseFund, isVoidedExpense, isVoidDonation, getExpenseVoidReason } from "@/lib/fund-utils";
import { getMadrasaInfo } from "@/lib/getMadrasaInfo";
import { getFeeMetadata, voidFeePayment, unvoidFeePayment } from "./fee-management";
import { getFeePaymentsForLedger } from "@/lib/fee-store";
import { logAuditEvent } from "@/lib/audit-log";
import {
  aggregateFundOverview,
  aggregateZakatReportStats,
  normalizeDonorType,
  type FundReviewTotals,
} from "@/lib/zakat-report-totals";

const EMPTY_REVIEW_TOTALS: FundReviewTotals = {
  total_collected: 0,
  total_expense: 0,
  journal_in: 0,
  journal_out: 0,
  net_movement: 0,
  current_balance: 0,
  donations_count: 0,
  unique_donors_count: 0,
};

const ALLOWED_FUND_CATEGORIES = new Set([
  "General",
  "Lillah",
  "Zakat",
  "Fitra",
  "Development",
  "Education",
  "Other",
]);
const MAX_DONATION_AMOUNT = 100_000_000;
const MAX_FUND_TARGET_AMOUNT = 1_000_000_000;

function isRealIsoDate(val: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// The number is a proposal, not a reservation; the database rejects concurrent collisions.
export async function getNextDonationReceiptNo(tenant:string,prefix="ZR") {
  const guard = await writeGuard("zakatRead");
  const authTenant = guard.allowed ? (guard.madrasaId || await getAuthMadrasaId()) : null;
  if (!guard.allowed || !authTenant || tenant !== authTenant || !/^[A-Z]{1,12}$/.test(prefix)) {
    throw new Error("রসিদের প্রতিষ্ঠান বা সিরিজ সঠিক নয়।");
  }
  const db=await createAdminClient(),year=getDhakaYear();
  const rows=await financeRows(db,tenant,"donations","id,receipt_no");
  const pattern=new RegExp(`^${prefix}(?:-${year}-)?(\\d+)$`,'i');
  const seq=rows.reduce((n,r)=>Math.max(n,Number(r.receipt_no?.match(pattern)?.[1] || 0)),0)+1;
  return `${prefix}-${year}-${String(seq).padStart(4,'0')}`;
}
export async function getNextMahfilVoucherNo(tenant:string,_type:"SURPLUS"|"DEFICIT") {
  const guard = await writeGuard("fundraisingRead");
  const authTenant = guard.allowed ? (guard.madrasaId || await getAuthMadrasaId()) : null;
  if (!guard.allowed || !authTenant || tenant !== authTenant) {
    throw new Error("সমন্বয়ের প্রতিষ্ঠান মেলেনি।");
  }
  const db=await createAdminClient(),year=getDhakaYear();
  const [income,expense]=await Promise.all([financeRows(db,tenant,"donations","id,receipt_no"),financeRows(db,tenant,"expenses","id,voucher_no,description")]);
  const pattern=new RegExp(`MHF(?:-(?:SURP|DEF|SURPLUS|DEFICIT))?-${year}-(\\d+)`,'i');
  const numbers=[...income.map(d=>d.receipt_no),...expense.map(e=>e.voucher_no || parseExpenseFund(e.description).voucherNo || e.description)];
  const seq=numbers.reduce((n,v)=>Math.max(n,Number(v?.match(pattern)?.[1] || 0)),0)+1;
  return `MHF-${year}-${String(seq).padStart(4,'0')}`;
}

// Active Madrasa Header Info for Money Receipts and Invoices
export async function getActiveMadrasaHeaderInfo() {
  try {
    const info = await getMadrasaInfo();
    return {
      name: info.name || "মাদরাসা",
      address: info.address || "",
      phone: info.phone || "",
      email: info.email || "",
      logo_url: info.logo_url || "",
      registration_no: info.registration_no || info.reg_no || "",
      signature_url: info.signature_url || "",
      principal_name: info.principal_name || "",
      slogan: info.slogan || "",
      established_year: info.established_year || "",
    };
  } catch {
    return {
      name: "মাদরাসা",
      address: "",
      phone: "",
      email: "",
      logo_url: "",
      registration_no: "",
      signature_url: "",
      principal_name: "",
      slogan: "",
      established_year: "",
    };
  }
}

// Helper to get all funds (Defaults + Relational Table zakat_funds + Custom funds) with real-time financial balances
export async function getFunds(madrasaIdParam?: string): Promise<FundItem[]> {
  const guard = await writeGuard("zakatRead");
  if (!guard.allowed) throw new Error("অনুমতি নেই।");
  if (madrasaIdParam && guard.madrasaId && madrasaIdParam !== guard.madrasaId) {
    throw new Error("অনুমতি নেই।");
  }
  const overview = await loadFundOverview(madrasaIdParam || guard.madrasaId);
  return overview.funds.filter(f => f.is_active !== false);
}
// Choices need only the tenant catalog, never the contents or balances of other ledgers.
export async function getFundChoices(includeArchived = false): Promise<FundItem[]> {
  const guard = await writeGuard("zakatRead");
  if (!guard.allowed) return [];
  const tenant = guard.madrasaId || await getAuthMadrasaId();
  if (!tenant) return [];
  const funds = await fundCatalog(tenant,true);
  return funds.filter(f => includeArchived || f.is_active !== false)
    .map(({id,name,code,category,is_active,is_default}) => ({id,name,code,category,is_active,is_default}));
}
export async function getFundOverview() {
  const guard = await writeGuard("zakatRead");
  if (!guard.allowed) return { funds: [], review: [], reviewTotals: { ...EMPTY_REVIEW_TOTALS }, error: "অনুমতি নেই।" };
  return loadFundOverview(guard.madrasaId);
}
const readLedgerFeeSlice = (tenant: string) =>
  getFeeMetadata(tenant, {
    slices: ["fee_types", "payments"],
    includeReferencedBillFunds: true,
  });

async function loadFundOverview(expectedTenant?: string): Promise<{funds: FundItem[]; review: ReviewRow[]; reviewTotals: FundReviewTotals; error?: string}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = user && await getAuthMadrasaId(supabase,user);
    if (!finalMadrasaId || (expectedTenant && expectedTenant !== finalMadrasaId)) return {funds: [],review: [],reviewTotals: { ...EMPTY_REVIEW_TOTALS },error:"প্রতিষ্ঠানের পরিচয় মেলেনি।"};
    const books = await readBooks(finalMadrasaId, readLedgerFeeSlice);
    const { funds, review, reviewTotals } = aggregateFundOverview({
      funds: books.funds,
      entries: ledgerEntries(books),
      legs: journalLegs(books.journals, books.funds),
    });
    return { funds, review, reviewTotals };
  } catch (err) {
    console.error("Error in getFunds:", err);
    return {funds: [],review: [],reviewTotals: { ...EMPTY_REVIEW_TOTALS },error: "ফান্ডের পূর্ণ হিসাব পড়া যায়নি।"};
  }
}

// Create a new custom Fund manually
export async function createFund(formData: FormData): Promise<{
  success?: boolean;
  fund?: FundItem;
  openingBalancePosted?: boolean;
  voucherKey?: string;
  message?: string;
  warning?: string;
  error?: string;
}> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  let guardActorId: string | undefined;
  let guardMadrasaId: string | undefined;
  {
    const __authz = await writeGuard("financeManage");
    if (!__authz.allowed) return __authz.fallback;
    guardActorId = __authz.userId;
    guardMadrasaId = __authz.madrasaId;
  }

  try {
    const adminClient = await createAdminClient();
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId =
      (await getAuthMadrasaId(supabase, user)) || guardMadrasaId || "";

    if (!finalMadrasaId) {
      return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }

    const name = (formData.get("name") as string)?.trim();
    const rawCodeInput = (formData.get("code") as string)?.trim().toUpperCase() || "";
    const category = ((formData.get("category") as string) || "General").trim();
    const description = (formData.get("description") as string)?.trim() || "";
    const rawTargetInput = String(formData.get("target_amount") ?? "").trim();
    const target_amount = rawTargetInput === "" ? 0 : Number(rawTargetInput);
    const color = (formData.get("color") as string) || "emerald";

    if (!name || name.length > 120) {
      return { error: "ফান্ডের নাম আবশ্যক এবং সর্বোচ্চ ১২০ অক্ষরের হতে হবে।" };
    }
    if (!ALLOWED_FUND_CATEGORIES.has(category)) {
      return { error: "ফান্ডের ক্যাটাগরি সঠিক নয়।" };
    }
    if (rawCodeInput && !/^[A-Z0-9_-]{2,20}$/.test(rawCodeInput)) {
      return { error: "ফান্ড কোড ২ থেকে ২০ অক্ষরের ইংরেজি বড় হাতের বর্ণ, সংখ্যা বা '-'/'_' হতে হবে।" };
    }
    if (!Number.isFinite(target_amount) || target_amount < 0 || target_amount > MAX_FUND_TARGET_AMOUNT) {
      return { error: "লক্ষ্যমাত্রা সঠিক অঙ্কে দিন।" };
    }

    // Parse optional opening balance BEFORE creating the fund so invalid negative/NaN input fails cleanly
    const rawOpeningBalance = String(formData.get("opening_balance") ?? "").trim();
    const rawOpeningDate =
      String(formData.get("opening_date") ?? "").trim() || toDhakaDateString();
    let openingBalanceAmount = 0;
    if (rawOpeningBalance !== "") {
      const parsedOpening = Number(rawOpeningBalance);
      if (!Number.isFinite(parsedOpening) || parsedOpening < 0 || parsedOpening > MAX_FUND_TARGET_AMOUNT) {
        return { error: "প্রারম্ভিক স্থিতি সঠিক ধনাত্মক অঙ্কে দিন।" };
      }
      openingBalanceAmount = parsedOpening;
    }

    // Check existing catalog for duplicate code within this tenant (do not swallow DB errors)
    const existingCatalog = await fundCatalog(finalMadrasaId, true);
    const existingCodes = new Set(
      existingCatalog
        .map((f) => String(f.code || "").trim().toUpperCase())
        .filter(Boolean),
    );

    let code = rawCodeInput;
    if (code) {
      if (existingCodes.has(code)) {
        return { error: DUPLICATE_FUND_CODE_ERROR_BN };
      }
    } else {
      code = existingCodes.has("FND")
        ? `FND-${crypto.randomUUID().slice(0, 4).toUpperCase()}`
        : "FND";
    }

    const newFund: FundItem = {
      id: `fund-${crypto.randomUUID()}`,
      madrasa_id: finalMadrasaId,
      name,
      code,
      category: category as any,
      description,
      target_amount,
      color,
      is_default: false,
      is_active: true,
      created_at: new Date().toISOString(),
    };

    const { error } = await adminClient.from("zakat_funds").insert({
      id: newFund.id,
      madrasa_id: finalMadrasaId,
      name,
      code,
      category,
      description,
      target_amount,
      is_active: true,
    });
    if (error) {
      return {
        error: isDuplicateFundCodeError(error)
          ? DUPLICATE_FUND_CODE_ERROR_BN
          : error.message,
      };
    }

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user?.id || guardActorId || null,
      module: "finance",
      action: "FUND_CREATED",
      entityType: "zakat_fund",
      entityId: newFund.id,
      entityLabel: name,
      summary: `নতুন তহবিল "${name}" (${code}) তৈরি করা হয়েছে`,
      newValue: { id: newFund.id, name, code, category, target_amount, opening_balance: openingBalanceAmount },
    }).catch(() => {});

    // FOLLOWUP101 Part A: If optional opening balance > 0, post OPENING journal via shared helper.
    // If posting fails, keep the created fund and return a clear Bengali warning (never silent).
    let openingBalancePosted = false;
    let voucherKey: string | undefined;
    let voucherNo: string | undefined;
    let warning: string | undefined;

    if (openingBalanceAmount > 0) {
      try {
        const { treasuryAccess } = await import("@/lib/finance/treasury-access");
        const { formatOpeningBalanceMemo, postFundOpeningJournal } = await import(
          "@/lib/finance/treasury-opening"
        );
        const { db: treasuryDb, tenant: treasuryTenant, actor: treasuryActor } =
          await treasuryAccess("manage");
        const openingRes = await postFundOpeningJournal(
          {
            tenant: treasuryTenant,
            actor: treasuryActor,
            fundId: newFund.id,
            fundName: name,
            amount: openingBalanceAmount,
            effectiveDate: rawOpeningDate,
            memo: formatOpeningBalanceMemo(name),
          },
          { db: treasuryDb },
        );
        if (openingRes.ok) {
          openingBalancePosted = true;
          voucherKey = openingRes.voucherKey;
          voucherNo = openingRes.voucherNo;
        } else {
          warning = `ফান্ড "${name}" তৈরি হয়েছে, তবে প্রারম্ভিক স্থিতি পোস্ট করা যায়নি: ${openingRes.error}। পরে খতিয়ান থেকে "প্রারম্ভিক স্থিতি যোগ করুন" ব্যবহার করে যোগ করতে পারবেন।`;
        }
      } catch (openErr: any) {
        const errText =
          openErr instanceof Error
            ? openErr.message
            : "প্রারম্ভিক স্থিতি পোস্ট করা যায়নি";
        warning = `ফান্ড "${name}" তৈরি হয়েছে, তবে প্রারম্ভিক স্থিতি পোস্ট করা যায়নি: ${errText}। পরে খতিয়ান থেকে "প্রারম্ভিক স্থিতি যোগ করুন" ব্যবহার করে যোগ করতে পারবেন।`;
      }
    }

    revalidatePath("/dashboard/zakat", "layout");
    revalidatePath("/dashboard/zakat");
    revalidatePath("/dashboard/zakat/funds");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/zakat/reports");
    revalidatePath("/dashboard/accounting", "layout");

    return {
      success: true,
      fund: newFund,
      openingBalancePosted,
      ...(voucherKey ? { voucherKey } : {}),
      ...(voucherNo ? { voucherNo } : {}),
      ...(warning
        ? { warning }
        : {
            message: openingBalancePosted
              ? `ফান্ড "${name}" তৈরি হয়েছে এবং প্রারম্ভিক স্থিতি (৳${openingBalanceAmount.toLocaleString("bn-BD")}${voucherNo ? `, ভাউচার: ${voucherNo}` : ""}) যুক্ত হয়েছে।`
              : `নতুন ফান্ড "${name}" সফলভাবে তৈরি হয়েছে।`,
          }),
    };
  } catch (err: any) {
    return { error: err.message || "ফান্ড তৈরি করতে সমস্যা হয়েছে" };
  }
}

/**
 * Load preset funds (FOLLOWUP135 B1/B2):
 * Materializes tenant-owned UUID copies (`is_default: false`) of the 6 standard
 * funds in `public.zakat_funds`, fully editable and archivable per tenant.
 */
export async function loadFundPresets(): Promise<{
  success?: boolean;
  funds?: FundItem[];
  createdCount?: number;
  generalFund?: FundItem;
  message?: string;
  error?: string;
}> {
  let guardActorId: string | undefined;
  let guardMadrasaId: string | undefined;
  {
    const __authz = await writeGuard("financeManage");
    if (!__authz.allowed) return __authz.fallback;
    guardActorId = __authz.userId;
    guardMadrasaId = __authz.madrasaId;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId =
      (await getAuthMadrasaId(supabase, user)) || guardMadrasaId || "";
    if (!finalMadrasaId) {
      return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }

    const adminClient = await createAdminClient();
    const { insertedFunds, generalFund, catalog } = await ensureTenantFundPresets(
      finalMadrasaId,
      adminClient,
    );

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user?.id || guardActorId || null,
      module: "finance",
      action: "FUND_PRESETS_LOADED",
      entityType: "zakat_fund",
      entityId: finalMadrasaId,
      entityLabel: "প্রিসেট ফান্ড",
      summary: `${insertedFunds.length} টি প্রিসেট ফান্ড লোড করা হয়েছে`,
      newValue: {
        createdCount: insertedFunds.length,
        generalFundId: generalFund.id,
      },
    }).catch(() => {});

    revalidatePath("/dashboard/zakat", "layout");
    revalidatePath("/dashboard/zakat");
    revalidatePath("/dashboard/zakat/funds");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/zakat/reports");
    revalidatePath("/dashboard/accounting", "layout");
    revalidatePath("/dashboard/accounting/structure");

    return {
      success: true,
      funds: catalog,
      createdCount: insertedFunds.length,
      generalFund,
      message:
        insertedFunds.length > 0
          ? `${insertedFunds.length} টি প্রিসেট ফান্ড সফলভাবে লোড করা হয়েছে।`
          : "সব প্রিসেট ফান্ড ইতিমধ্যে যুক্ত আছে।",
    };
  } catch (err: any) {
    return { error: err?.message || "প্রিসেট ফান্ড লোড করতে সমস্যা হয়েছে।" };
  }
}

// Update Fund
export async function updateFund(fundId: string, formData: FormData): Promise<{ success?: boolean; message?: string; error?: string }> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("financeManage");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) throw new Error("Unauthorized");

    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) throw new Error("Madrasa ID not found");

    const name = (formData.get("name") as string)?.trim();
    const code = (formData.get("code") as string)?.trim().toUpperCase() || "FND";
    const category = ((formData.get("category") as string) || "General").trim();
    const description = (formData.get("description") as string)?.trim() || "";
    const rawTarget = String(formData.get("target_amount") ?? "").trim();
    const target_amount = rawTarget === "" ? 0 : Number(rawTarget);

    if (!name || name.length > 120) {
      return { error: "ফান্ডের নাম আবশ্যক এবং সর্বোচ্চ ১২০ অক্ষরের হতে হবে।" };
    }
    if (!ALLOWED_FUND_CATEGORIES.has(category)) {
      return { error: "ফান্ডের ক্যাটাগরি সঠিক নয়।" };
    }
    if (!/^[A-Z0-9_-]{2,20}$/.test(code)) {
      return { error: "ফান্ড কোড ২ থেকে ২০ অক্ষরের ইংরেজি বড় হাতের বর্ণ, সংখ্যা বা '-'/'_' হতে হবে।" };
    }
    if (!Number.isFinite(target_amount) || target_amount < 0 || target_amount > MAX_FUND_TARGET_AMOUNT) {
      return { error: "লক্ষ্যমাত্রা সঠিক অঙ্কে দিন।" };
    }

    const adminClient = await createAdminClient();
    const original = await postingFund(finalMadrasaId,fundId,"deposit");
    const updatedCandidate = { ...original, name, code, category: category as FundItem["category"] };
    if (
      original.is_default ||
      isRestrictedFund(original) !== isRestrictedFund(updatedCandidate)
    ) {
      return { error: "সুরক্ষিত ফান্ডের পরিচয় বা বিধিনিষেধ বদলানো যাবে না।" };
    }
    if (
      String(original.category || "General").trim().toUpperCase() !==
      String(category || "General").trim().toUpperCase()
    ) {
      return { error: "বিদ্যমান ফান্ডের ক্যাটাগরি পরিবর্তন করা যাবে না।" };
    }

    const existingCatalog = await fundCatalog(finalMadrasaId, true);
    const duplicateCodeExists = existingCatalog.some(
      (f) => f.id !== fundId && String(f.code || "").trim().toUpperCase() === code,
    );
    if (duplicateCodeExists) {
      return { error: DUPLICATE_FUND_CODE_ERROR_BN };
    }

    const patch = {name,code,category,description,target_amount};
    const {data,error} = await adminClient.from("zakat_funds").update(patch).eq("madrasa_id",finalMadrasaId).eq("id",fundId).select("id").maybeSingle();
    if (error) {
      return {
        error: isDuplicateFundCodeError(error)
          ? DUPLICATE_FUND_CODE_ERROR_BN
          : error.message,
      };
    }
    if (!data) {
      // Materialize this tenant's metadata-only fund; never upsert another tenant's PK.
      const insert = await adminClient.from("zakat_funds").insert({...patch,id:fundId,madrasa_id:finalMadrasaId});
      if (insert.error) {
        return {
          error: isDuplicateFundCodeError(insert.error)
            ? DUPLICATE_FUND_CODE_ERROR_BN
            : insert.error.message,
        };
      }
    }

    const { syncFundGlAccountNames } = await import("@/lib/finance/double-entry-server");
    await syncFundGlAccountNames(finalMadrasaId, fundId, name, code, adminClient);

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user.id,
      module: "finance",
      action: "FUND_UPDATED",
      entityType: "zakat_fund",
      entityId: fundId,
      entityLabel: name,
      summary: `তহবিল "${name}" আপডেট করা হয়েছে`,
      newValue: patch,
    });

    revalidatePath("/dashboard/zakat/funds");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/accounting/chart-of-accounts");
    revalidatePath("/dashboard/accounting/general-ledger");
    revalidatePath("/dashboard/accounting/trial-balance");
    return { success: true, message: `ফান্ড "${name}" সফলভাবে হালনাগাদ হয়েছে।` };
  } catch (err: any) {
    return { error: err.message || "আপডেট ব্যর্থ হয়েছে" };
  }
}

// Delete Fund
export async function deleteFund(fundId: string): Promise<{ success?: boolean; error?: string }> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("financeManage");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) throw new Error("Unauthorized");

    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) throw new Error("Madrasa ID not found");

    const adminClient = await createAdminClient();
    const f = await postingFund(finalMadrasaId,fundId,"deposit");
    if (f.is_default) return {error:"ডিফল্ট ফান্ড আর্কাইভ করা যাবে না।"};
    const overview = await loadFundOverview(finalMadrasaId);
    if (overview.error) return { error: overview.error };
    const liveFund = overview.funds.find((item) => item.id === fundId);
    if (liveFund && Math.abs(Number(liveFund.current_balance || 0)) > 0.005) {
      return {
        error: "ব্যালেন্স শূন্য (৳০) না হওয়া পর্যন্ত তহবিল আর্কাইভ করা যাবে না। প্রথমে জার্নাল ট্রান্সফারের মাধ্যমে স্থিতি সমন্বয় করুন।",
      };
    }
    const {data,error} = await adminClient.from("zakat_funds").update({is_active:false}).eq("madrasa_id",finalMadrasaId).eq("id",fundId).select("id").maybeSingle();
    if (error) return {error:error.message};
    if (!data) {
      const insert = await adminClient.from("zakat_funds").insert({id:f.id,madrasa_id:finalMadrasaId,name:f.name,code:f.code,category:f.category,is_active:false});
      if (insert.error) return {error:insert.error.message};
    }

    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user.id,
      module: "finance",
      action: "FUND_ARCHIVED",
      entityType: "zakat_fund",
      entityId: fundId,
      entityLabel: f.name,
      summary: `তহবিল "${f.name}" আর্কাইভ করা হয়েছে`,
    });

    revalidatePath("/dashboard/zakat/funds");
    revalidatePath("/dashboard/zakat/collection");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "মুছে ফেলা সম্ভব হয়নি" };
  }
}

// Fetch all donors with donation aggregates (Unified Master Donors)
export async function getDonors(): Promise<DonorItem[]> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("zakatRead");
    if (!__authz.allowed) throw new Error("অনুমতি নেই।");
  }

  try {
    const adminClient = await createAdminClient();
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return [];

    const [meta,dbDonors,dbDonations,funds]=await Promise.all([getMadrasaMetadata(finalMadrasaId,true),financeRows(adminClient,finalMadrasaId,'donors'),
      financeRows(adminClient,finalMadrasaId,'donations'),fundCatalog(finalMadrasaId,true)]);
    const rawDonors:any[]=meta.life_member_donors || [];
    const donorDonationMap=new Map<string,{total:number;count:number;lastDate:string}>();
    for (const e of ledgerEntries({funds,donations:dbDonations,meta,payments:[],bazar:[],expenses:[]})) {
      if (!e.income || !e.donor_id || e.status==='VOID') continue;
      const stats=donorDonationMap.get(e.donor_id) || {total:0,count:0,lastDate:''};
      stats.total=money(stats.total+e.amount);stats.count++;if (e.date>stats.lastDate) stats.lastDate=e.date;
      donorDonationMap.set(e.donor_id,stats);
    }

    // Master unified donors mapping
    const donorResultMap = new Map<string, DonorItem>();

    // Reading a report must never merge identities or rewrite historical subscription receipts.
    // First, add all DB donors
    (dbDonors || []).forEach((d: any) => {
      const stats = donorDonationMap.get(d.id) || { total: 0, count: 0, lastDate: "" };
      let pledgeAmount:number|undefined;
      let notesText = d.notes || "";
      if (d.notes && d.notes.startsWith("{")) {
        try {
          const parsed = JSON.parse(d.notes);
          pledgeAmount = parsed.pledge_amount;
          notesText = parsed.notes || "";
        } catch {}
      }

      donorResultMap.set(d.id, {
        id: d.id,
        madrasa_id: d.madrasa_id,
        name: d.name,
        phone: d.phone || "",
        email: d.email || "",
        address: d.address || "",
        donor_type: (d.donor_type as any) || "OneTime",
        pledge_amount: pledgeAmount ?? d.pledge_amount ?? 0,
        preferred_fund: d.preferred_fund || "",
        notes: notesText,
        created_at: d.created_at,
        total_donated: stats.total,
        donation_count: stats.count,
        last_donation_date: stats.lastDate,
      });
    });

    // Second, merge any metadata life_member_donors not in DB
    rawDonors.forEach((lm: any) => {
      const existing = donorResultMap.get(lm.id);
      const stats = donorDonationMap.get(lm.id) || { total: 0, count: 0, lastDate: "" };
      const dType = lm.member_type === "LIFE_MEMBER" ? "Annual" : lm.member_type === "MONTHLY_DONOR" || lm.member_type === "MONTHLY" ? "Monthly" : ["YEARLY","ANNUAL_DONOR"].includes(lm.member_type)?"Annual":"OneTime";

      if (existing) {
        existing.pledge_amount = lm.pledge_amount ?? existing.pledge_amount ?? 0;
        existing.preferred_fund = existing.preferred_fund || lm.preferred_fund || "";
        existing.total_donated = stats.total;
      } else {
        donorResultMap.set(lm.id, {
          id: lm.id,
          madrasa_id: finalMadrasaId,
          name: lm.name,
          phone: lm.phone || "",
          email: lm.email || "",
          address: lm.address || "",
          donor_type: dType as any,
          pledge_amount: Number(lm.pledge_amount ?? lm.committed_amount ?? 0),
          preferred_fund: lm.preferred_fund || "",
          notes: lm.notes || "",
          created_at: lm.created_at || new Date().toISOString(),
          total_donated: stats.total,
          donation_count: stats.count,
          last_donation_date: stats.lastDate,
        });
      }
    });

    const { getCurrentUserMaskingContext, maskDonorSensitiveFields } = await import("@/lib/data-access-guards");
    const maskingCtx = await getCurrentUserMaskingContext("zakat", "phone");
    return Array.from(donorResultMap.values()).map((d) =>
      maskDonorSensitiveFields({...d,notes:maskingCtx.allowUnmasked?d.notes:undefined}, maskingCtx.allowUnmasked)
    );
  } catch (err) {
    console.error("Error in getDonors:", err);
    throw new Error("দাতাদের পূর্ণ হিসাব পড়া যায়নি।");
  }
}

// Add Donor with Frequency: Annual / Monthly / OneTime
async function saveDirectoryDonor(form:FormData,id?:string) {
  const guard=await writeGuard(id ? 'zakatEdit' : 'zakat');if (!guard.allowed) return guard.fallback;
  const {saveLifeMemberDonor}=await import('./fundraising');
  const field=(k:string)=>String(form.get(k) || '').trim();
  const name=field('name'),type=field('donor_type') || 'OneTime',pledge=Number(field('pledge_amount'));
  if (!name || !Number.isFinite(pledge) || pledge<0) return {error:'দাতার নাম ও অঙ্ক সঠিক নয়।'};
  const res=await saveLifeMemberDonor({id,name,phone:field('phone'),address:field('address'),notes:field('notes'),preferred_fund:field('preferred_fund'),
    member_type:type==='Monthly'?'MONTHLY_DONOR':type==='Annual'?'LIFE_MEMBER':'ONETIME',pledge_amount:pledge});
  if (!res.donor || res.error) return {error:res.error || 'দাতা সংরক্ষণ হয়নি।'};
  return {success:true,donor:{...res.donor,donor_type:type as DonorFrequency,total_donated:res.donor.total_donated || 0,donation_count:0,last_donation_date:''}};
}
export async function addDonor(form:FormData) {return saveDirectoryDonor(form);}
export async function updateDonor(id:string,form:FormData) {return saveDirectoryDonor(form,id);}
export async function deleteDonor(id:string) {
  const guard=await writeGuard('zakatDelete');if (!guard.allowed) return guard.fallback;
  return (await import('./fundraising')).deleteLifeMemberDonor(id);
}

// Fetch all donations with fund info and donor details
export async function getDonations(filters?: {
  fund_id?: string;
  donation_type?: string;
  donor_id?: string;
  startDate?: string;
  endDate?: string;
}): Promise<DonationItem[]> {
  const guard = await writeGuard("zakatRead");
  if (!guard.allowed) throw new Error("অনুমতি নেই।");
  const tenant = guard.madrasaId || await getAuthMadrasaId();
  if (!tenant) throw new Error("অনুমতি নেই।");
  const {getCurrentUserMaskingContext}=await import('@/lib/data-access-guards');
  const {allowUnmasked}=await getCurrentUserMaskingContext('zakat','phone');
  const books=await readBooks(tenant,readLedgerFeeSlice,true);
  const fundByLabel=filters?.donation_type && filters.donation_type!=='ALL' ? exactFundLabel(books.funds,filters.donation_type)?.id || 'unknown' : null;
  return ledgerEntries(books).filter(e=>isDonationIncomeEntry(e) && (!filters?.fund_id || e.fund_id===filters.fund_id) &&
    (!fundByLabel || e.fund_id===fundByLabel) && (!filters?.donor_id || e.donor_id===filters.donor_id) &&
    (!filters?.startDate || e.date>=filters.startDate) && (!filters?.endDate || e.date<=filters.endDate))
    .sort((a,b)=>b.date.localeCompare(a.date)).map(e=>({id:e.id,madrasa_id:tenant,donor_id:e.donor_id,amount:e.amount,
      donation_type:e.fund_name,fund_id:e.fund_id,fund_name:e.fund_name,donation_date:e.date,receipt_no:e.voucher_no,payment_method:e.payment_method,
      notes:allowUnmasked?e.notes:undefined,status:e.status,cancellation_reason:e.cancellation_reason,is_mahfil_settlement:e.is_mahfil_settlement,
      donors:{id:e.donor_id,name:e.source_or_recipient,phone:allowUnmasked?e.donor_phone:undefined,address:allowUnmasked?e.donor_address:undefined,donor_type:e.donor_type?normalizeDonorType(e.donor_type):undefined}}));
}

// Receipts use exactly the same source/fund attribution as the list (including metadata-only receipts).
export async function getDonationById(id:string):Promise<DonationItem|null> {
  if (!id) return null;
  const matches=(await getDonations()).filter(d=>d.id===id);
  return matches.length===1?matches[0]:null;
}

// Get Full Financial Ledger & Statement for a specific Fund
export async function getFundLedgerData(fundIdentifier: string): Promise<{
  fund: FundItem | null;
  transactions: FundTransactionRecord[];
  totalInflow: number;
  totalOutflow: number;
  currentBalance: number;
}> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const access = await writeGuard("zakatRead");
  if (!access.allowed) throw new Error("অনুমতি নেই।");

  try {
    const tenant=await getAuthMadrasaId();
    const books=await readBooks(tenant,readLedgerFeeSlice);
    const targetFund=books.funds.find(f=>f.id===fundIdentifier);
    if (!targetFund) throw new Error('অপরিচিত ফান্ড');
    const hiddenPay = salaryAccess(access, "read") ? new Set() : new Set(books.expenses.filter(isSalaryVoucher).map(e => e.id));
    // Donor-contact unmasking is independent of payroll authority. Resolve the fund
    // using the original evidence first, then remove identifying voucher text.
    const transactions=ledgerEntries(books).filter(e=>e.fund_id===fundIdentifier).map(e=>
      !e.income && hiddenPay.has(e.id) ? {...e, source_or_recipient:"বেতন ভাউচার", notes:undefined, cancellation_reason:undefined} : e);
    let baseInflow=0,baseOutflow=0;
    for (const e of transactions) if (e.status!=='VOID') {
      if (e.income) baseInflow=money(baseInflow+e.amount);else baseOutflow=money(baseOutflow+e.amount);
    }
    const legs=journalLegs(books.journals,books.funds).filter(l=>l.fund_id===fundIdentifier);
    const history: FundTransactionRecord[]=[...transactions,...legs].sort((a,b)=>b.date.localeCompare(a.date));
    const currentBalance=money(baseInflow-baseOutflow+legs.reduce((sum,l)=>sum+l.delta,0));
    let totalInflow=baseInflow,totalOutflow=baseOutflow;
    for (const l of legs) {
      if ((l.status as string)==='VOID') continue;
      if (l.type==='JOURNAL_IN' && l.delta>0) totalInflow=money(totalInflow+l.delta);
      else if (l.type==='JOURNAL_OUT') totalOutflow=money(totalOutflow+Number(l.amount||Math.abs(l.delta)));
    }
    const {getCurrentUserMaskingContext}=await import('@/lib/data-access-guards');
    const {allowUnmasked}=await getCurrentUserMaskingContext('zakat','phone');
    return {
      fund: targetFund,
      transactions:allowUnmasked ? history : history.map(row=>{const {notes,donor_phone,donor_address,...safe}=row as FundTransactionRecord & {donor_phone?:string;donor_address?:string};return safe;}),
      totalInflow,
      totalOutflow,
      currentBalance,
    };
  } catch (err) {
    console.error("Error in getFundLedgerData:", err);
    throw new Error("ফান্ড খতিয়ান লোড করা যায়নি। আবার চেষ্টা করুন।");
  }
}

/**
 * Void a specific transaction from Fund Ledger (Soft-Cancel with Reason & Audit Log)
 */
async function changeFundTransaction(
  id: string,
  type: string,
  reason: string,
  voiding: boolean
): Promise<{ success?: boolean; message?: string; error?: string; auditWarning?: string; pendingSync?: boolean }> {
  const guard = await writeGuard(voiding ? "financeDelete" : "financeRestore");
  if (!guard.allowed) return guard.fallback;
  if (
    !voiding &&
    !canRestoreVoidedFinance(
      guard.roles || [],
      guard.permissions || [],
      guard.deniedPermissions || []
    )
  ) {
    return { error: "বাতিলকৃত ভাউচার পুনরুদ্ধারের অনুমতি কেবল প্রশাসনের আছে (হিসাবরক্ষক রিস্টোর করতে পারবেন না)।" };
  }
  try {
    if (!guard.madrasaId || !guard.userId) throw new Error("অনুমতি নেই।");
    if (!id || !reason?.trim()) throw new Error("ভাউচার ও কারণ উল্লেখ করুন।");
    if (type!=="INCOME" && type!=="EXPENSE") throw new Error("মাহফিল সমন্বয় মূল মাহফিল ভাউচার হতে বাতিল করুন।");
    // Allocation IDs are display IDs. Resolve only portions that actually exist
    // (including a real remainder), and never accept the caller's receipt number.
    let feeId:string|undefined;
    if (type==='INCOME') {
      const books=await readBooks(guard.madrasaId,readLedgerFeeSlice,true);
      const matches=books.payments.filter(p=>p.id===id || feePortions(p,books.funds).some(part=>part.id===id));
      if (matches[0]?.finance_review_reason || matches.length>1 || (matches.length && ledgerEntries({...books,payments:[]}).some(e=>e.income && e.id===id))) throw new Error('একই আইডিতে একাধিক মূল রসিদ রয়েছে।');
      feeId=matches[0]?.id;
    }
    if (feeId) {
      const result=await (voiding?voidFeePayment:unvoidFeePayment)(feeId,reason.trim());
      if (result.error) return {error:result.error};
    } else {
      const db = await createAdminClient();
      const isBazarPre = type === "EXPENSE" && id.startsWith("bazar_");
      if (type === "EXPENSE" && !isBazarPre) {
        const { data: preExp } = await db
          .from("expenses")
          .select("id, category, description, payroll_record_id")
          .eq("madrasa_id", guard.madrasaId)
          .eq("id", id)
          .maybeSingle();
        if (preExp && isSalaryVoucher(preExp as any) && !salaryAccess(guard, "write")) {
          return { error: "বেতন ভাউচার বাতিল বা পুনরুদ্ধারের অনুমতি নেই।" };
        }
      }
      if (!await changeVoucherStatus(guard.madrasaId,guard.userId,id,type==='INCOME',reason,voiding)) return {error:'সুনির্দিষ্ট মূল ভাউচার পাওয়া যায়নি।'};
      const {
        postGlForBazarExpense,
        postGlForDonation,
        postGlForExpense,
        postGlForSalaryPayment,
        reverseGlForSource,
        recordGlPendingSync,
        clearGlPendingSync,
      } = await import("@/lib/finance/double-entry-server");
      const isBazar = type === "EXPENSE" && id.startsWith("bazar_");
      const sourceType = type === "INCOME" ? "DONATION" : isBazar ? "BAZAR" : "EXPENSE";
      const sourceId = isBazar ? id.slice(6) : id;
      if (voiding) {
        const glRev = await reverseGlForSource(
          {
            madrasaId: guard.madrasaId,
            sourceType,
            sourceId,
            reason: reason.trim(),
            actorId: guard.userId,
          },
          db
        );
        if (!glRev.ok) {
          await recordGlPendingSync(
            {
              madrasaId: guard.madrasaId,
              sourceType,
              sourceId,
              operation: "REVERSE",
              reason: glRev.error || "VOUCHER_VOID_GL_REVERSE_FAILED",
            },
            db
          );
          return { error: glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।" };
        }
        await clearGlPendingSync(guard.madrasaId, sourceType, sourceId, db);
      } else {
        if (type === "INCOME") {
          const { data: donRow } = await db
            .from("donations")
            .select("id, amount, donation_date, fund_id, fund_name, receipt_no, notes")
            .eq("madrasa_id", guard.madrasaId)
            .eq("id", id)
            .maybeSingle();
          let glTarget: {
            donationId: string;
            amount: number;
            date: string;
            fundId: string;
            fundName?: string;
            receiptNo?: string;
            donorLabel: string;
          } | null =
            donRow && Number(donRow.amount || 0) > 0
              ? {
                  donationId: String(donRow.id),
                  amount: Number(donRow.amount),
                  date: donRow.donation_date || toDhakaDateString(),
                  fundId: donRow.fund_id || "fund-general",
                  fundName: donRow.fund_name || undefined,
                  receiptNo: donRow.receipt_no || undefined,
                  donorLabel: donRow.notes ? String(donRow.notes).slice(0, 120) : "সম্মানিত দাতা",
                }
              : null;

          // FOLLOWUP152: Metadata-backed income records (online donations, donation boxes,
          // donor subscriptions, leather records) must also re-post GL on restore.
          if (!glTarget) {
            const meta = await getMadrasaMetadata(guard.madrasaId, true);
            const metaBuckets = [
              ...(Array.isArray(meta?.online_donations) ? meta.online_donations : []),
              ...(Array.isArray(meta?.donation_box_logs) ? meta.donation_box_logs : []),
              ...(Array.isArray(meta?.donor_subscription_payments) ? meta.donor_subscription_payments : []),
              ...(Array.isArray(meta?.qurbani_leather_records) ? meta.qurbani_leather_records : []),
            ];
            const metaRow = metaBuckets.find((r: any) => String(r?.id || "") === id);
            const metaAmount = Number(metaRow?.amount ?? metaRow?.received_amount ?? 0);
            if (metaRow && metaAmount > 0) {
              glTarget = {
                donationId: id,
                amount: metaAmount,
                date:
                  metaRow.payment_date ||
                  metaRow.donation_date ||
                  metaRow.collection_date ||
                  metaRow.date ||
                  toDhakaDateString(),
                fundId: String(metaRow.fund_id || "fund-general"),
                fundName: metaRow.fund_name || undefined,
                receiptNo: metaRow.receipt_no || metaRow.voucher_no || undefined,
                donorLabel: String(
                  metaRow.donor_name || metaRow.box_name || metaRow.notes || "মেটাডাটা অনুদান"
                ).slice(0, 120),
              };
            }
          }

          if (glTarget) {
            const glPost = await postGlForDonation(
              {
                madrasaId: guard.madrasaId,
                date: glTarget.date,
                donationId: glTarget.donationId,
                receiptNo: glTarget.receiptNo,
                fundId: glTarget.fundId,
                fundName: glTarget.fundName,
                amount: glTarget.amount,
                donorLabel: glTarget.donorLabel,
                actorId: guard.userId,
              },
              db
            );
            if (!glPost.ok) {
              if (typeof recordGlPendingSync === "function") {
                await recordGlPendingSync(
                  {
                    madrasaId: guard.madrasaId,
                    sourceType: "DONATION",
                    sourceId: glTarget.donationId,
                    operation: "POST",
                    reason: glPost.error || "DONATION_RESTORE_GL_POST_FAILED",
                  },
                  db
                );
              }
              return { error: glPost.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।", pendingSync: true };
            }
            if (typeof clearGlPendingSync === "function") {
              await clearGlPendingSync(guard.madrasaId, "DONATION", glTarget.donationId, db);
            }
          } else {
            if (typeof recordGlPendingSync === "function") {
              await recordGlPendingSync(
                {
                  madrasaId: guard.madrasaId,
                  sourceType: "DONATION",
                  sourceId: id,
                  operation: "POST",
                  reason: "DONATION_RESTORE_SOURCE_NOT_FOUND",
                },
                db
              );
            }
            return {
              error: "ভাউচার সক্রিয় হয়েছে, কিন্তু মূল অনুদান রেকর্ড না পাওয়ায় জেনারেল লেজার পুনরায় পোস্ট করা যায়নি।",
              pendingSync: true,
            };
          }
        } else if (isBazar) {
          const bazarId = id.slice(6);
          const { data: bazarRow } = await db
            .from("bazar_expenses")
            .select("id, amount, expense_date, fund_id, fund_name, buyer_name")
            .eq("madrasa_id", guard.madrasaId)
            .eq("id", bazarId)
            .maybeSingle();
          if (bazarRow && Number(bazarRow.amount || 0) > 0) {
            const glPost = await postGlForBazarExpense(
              {
                madrasaId: guard.madrasaId,
                date: bazarRow.expense_date || toDhakaDateString(),
                bazarId: String(bazarRow.id),
                fundId: bazarRow.fund_id || "fund-lillah",
                fundName: bazarRow.fund_name || undefined,
                amount: Number(bazarRow.amount),
                buyerName: bazarRow.buyer_name || undefined,
                actorId: guard.userId,
              },
              db
            );
            if (!glPost.ok) {
              if (typeof recordGlPendingSync === "function") {
                await recordGlPendingSync(
                  {
                    madrasaId: guard.madrasaId,
                    sourceType: "BAZAR",
                    sourceId: bazarId,
                    operation: "POST",
                    reason: glPost.error || "BAZAR_RESTORE_GL_POST_FAILED",
                  },
                  db
                );
              }
              return { error: glPost.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।", pendingSync: true };
            }
            if (typeof clearGlPendingSync === "function") {
              await clearGlPendingSync(guard.madrasaId, "BAZAR", bazarId, db);
            }
          } else {
            if (typeof recordGlPendingSync === "function") {
              await recordGlPendingSync(
                {
                  madrasaId: guard.madrasaId,
                  sourceType: "BAZAR",
                  sourceId: bazarId,
                  operation: "POST",
                  reason: "BAZAR_RESTORE_SOURCE_NOT_FOUND",
                },
                db
              );
            }
            return {
              error: "ভাউচার সক্রিয় হয়েছে, কিন্তু মূল বাজার খরচ না পাওয়ায় জেনারেল লেজার পুনরায় পোস্ট করা যায়নি।",
              pendingSync: true,
            };
          }
        } else {
          const { data: expRow } = await db
            .from("expenses")
            .select("id, amount, expense_date, category, fund_id, fund_name, voucher_no, description, payroll_record_id")
            .eq("madrasa_id", guard.madrasaId)
            .eq("id", id)
            .maybeSingle();
          if (expRow && Number(expRow.amount || 0) > 0) {
            const glPost = expRow.payroll_record_id
              ? await postGlForSalaryPayment(
                  {
                    madrasaId: guard.madrasaId,
                    date: expRow.expense_date || toDhakaDateString(),
                    expenseId: String(expRow.id),
                    payrollRecordId: String(expRow.payroll_record_id),
                    fundId: expRow.fund_id || "fund-general",
                    fundName: expRow.fund_name || undefined,
                    amount: Number(expRow.amount),
                    description: expRow.description || undefined,
                    actorId: guard.userId,
                  },
                  db
                )
              : await postGlForExpense(
                  {
                    madrasaId: guard.madrasaId,
                    date: expRow.expense_date || toDhakaDateString(),
                    expenseId: String(expRow.id),
                    voucherNo: expRow.voucher_no || undefined,
                    category: expRow.category || "সাধারণ ব্যয়",
                    fundId: expRow.fund_id || "fund-general",
                    fundName: expRow.fund_name || undefined,
                    amount: Number(expRow.amount),
                    actorId: guard.userId,
                  },
                  db
                );
            if (!glPost.ok) {
              if (typeof recordGlPendingSync === "function") {
                await recordGlPendingSync(
                  {
                    madrasaId: guard.madrasaId,
                    sourceType: "EXPENSE",
                    sourceId: id,
                    operation: "POST",
                    reason: glPost.error || "EXPENSE_RESTORE_GL_POST_FAILED",
                  },
                  db
                );
              }
              return { error: glPost.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।", pendingSync: true };
            }
            if (typeof clearGlPendingSync === "function") {
              await clearGlPendingSync(guard.madrasaId, "EXPENSE", id, db);
            }
          } else {
            if (typeof recordGlPendingSync === "function") {
              await recordGlPendingSync(
                {
                  madrasaId: guard.madrasaId,
                  sourceType: "EXPENSE",
                  sourceId: id,
                  operation: "POST",
                  reason: "EXPENSE_RESTORE_SOURCE_NOT_FOUND",
                },
                db
              );
            }
            return {
              error: "ভাউচার সক্রিয় হয়েছে, কিন্তু মূল ব্যয়ের রেকর্ড না পাওয়ায় জেনারেল লেজার পুনরায় পোস্ট করা যায়নি।",
              pendingSync: true,
            };
          }
        }
      }
    }
    const auditRes = await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "finance",
      action: voiding ? "VOUCHER_VOIDED" : "VOUCHER_UNVOIDED",
      entityType: "voucher",
      entityId: id,
      summary: voiding ? `ভাউচার বাতিল করা হয়েছে (${id}) — কারণ: ${reason}` : `ভাউচার পুনরায় সক্রিয় করা হয়েছে (${id})`,
      newValue: { id, type, reason, voiding },
      severity: voiding ? "WARNING" : "INFO",
    });
    for (const path of ['zakat','zakat/funds','zakat/collection','zakat/reports','accounting','accounting/income','accounting/reports','accounting/expenses','accounting/chart-of-accounts','accounting/general-ledger','accounting/trial-balance','fundraising/collections','fundraising/online-donations']) revalidatePath(`/dashboard/${path}`);
    return {
      success:true,
      message:voiding ? "ভাউচার বাতিল হয়েছে।" : "ভাউচার পুনরায় সক্রিয় হয়েছে।",
      ...(auditRes && !auditRes.success
        ? { auditWarning: "ভাউচার হালনাগাদ হয়েছে, তবে অডিট লগ লেখা যায়নি।" }
        : {}),
    };
  } catch (err:any) {return {error:err.message || "ভাউচার পরিবর্তন হয়নি।"};}
}
export async function voidFundTransaction(id:string,type:string,reason:string,_voucherNo?:string) {
  return changeFundTransaction(id,type,reason,true);
}
export async function unvoidFundTransaction(id:string,type:string,reason:string,_voucherNo?:string) {
  return changeFundTransaction(id,type,reason,false);
}

// Backwards-compatible alias that safely delegates to voidFundTransaction instead of hard deleting
export async function deleteFundTransaction(
  txnId: string,
  txnType: string,
  voucherNo?: string,
  reason: string = "ভুল এন্ট্রি বাতিল"
): Promise<{ success?: boolean; error?: string; message?: string }> {
  return voidFundTransaction(txnId, txnType, reason, voucherNo);
}

// Add Collection with Fund Selection and Auto Receipt Generation
export interface AddDonationResult {
  success?: boolean;
  error?: string;
  healed?: boolean;
  pendingSync?: boolean;
  receiptId?: string;
  receiptNo?: string;
  auditWarning?: string;
  glWarning?: string;
  donation?: any;
  createdDonor?: DonorItem | null;
  tempDonorName?: string;
  tempDonorPhone?: string;
  tempDonorAddress?: string;
  tempDonorType?: string;
}

export async function addDonation(prevState: any, formData: FormData): Promise<AddDonationResult> {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("zakat");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const adminClient = await createAdminClient();
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = await getAuthMadrasaId(supabase, user);

    const fund = await postingFund(finalMadrasaId,formData.get("fund_id"),"deposit","","",formData.get("donation_type"),formData.get("fund_name"));
    const amount = Number(formData.get("amount"));
    if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_DONATION_AMOUNT || !/^\d+(?:\.\d{1,2})?$/.test(String(formData.get("amount")).trim())) return {error:"অনুদানের অঙ্ক সঠিক নয়।"};
    let donor_id = (formData.get("donor_id") as string) || null;
    const is_new_donor = formData.get("is_new_donor") === "true";
    const new_donor_name = (formData.get("new_donor_name") as string)?.trim();
    const new_donor_phone = (formData.get("new_donor_phone") as string)?.trim() || "";
    const new_donor_address = (formData.get("new_donor_address") as string)?.trim() || "";
    const new_donor_type = (formData.get("new_donor_type") as string) || "OneTime";
    const new_donor_pledge=Number(formData.get("new_donor_pledge") || 0);
    const auto_save_donor = formData.get("auto_save_donor") !== "false";

    if (is_new_donor && (!new_donor_name || donor_id || !Number.isFinite(new_donor_pledge) || new_donor_pledge<0)) return {error:'নতুন দাতার তথ্য যাচাই করুন।'};
    const newDonor=is_new_donor && auto_save_donor ? {name:new_donor_name,phone:new_donor_phone,address:new_donor_address,donor_type:new_donor_type,pledge_amount:new_donor_pledge,notes:'সংগ্রহের সময় যুক্ত'} : null;
    const todayDhaka = toDhakaDateString();
    const donation_date = ((formData.get("donation_date") as string) || todayDhaka).trim();
    if (!isRealIsoDate(donation_date) || donation_date > todayDhaka) {
      return { error: "অনুদানের তারিখ সঠিক নয় (ভবিষ্যতের তারিখ গ্রহণযোগ্য নয়)।" };
    }
    const payment_method = String(formData.get("payment_method") || "Unknown").trim() || "Unknown";
    const userNotes = (formData.get("notes") as string)?.trim() || "";
    if (userNotes.includes("[VOID:")) {
      return { error: "নোটের মধ্যে [VOID: ট্যাগ ব্যবহার করা যাবে না।" };
    }
    const idempotencyKeyRaw = String(formData.get("idempotency_key") || "").trim();
    if (idempotencyKeyRaw && !/^[A-Za-z0-9_.:-]{4,100}$/.test(idempotencyKeyRaw)) {
      return { error: "আইডেমপোটেন্সি কী সঠিক নয়।" };
    }
    const idemTag = idempotencyKeyRaw ? `[IDEM:${idempotencyKeyRaw}]` : "";

    if (!amount || isNaN(amount) || amount <= 0) {
      return { error: "অনুগ্রহ করে সঠিক অনুদানের পরিমাণ লিখুন" };
    }

    // Store payment method and walk-in donor details in notes tag if not saved to directory
    let formattedNotes = userNotes;
    if (is_new_donor && new_donor_name && !newDonor) {
      formattedNotes = `[Donor: ${new_donor_name}${new_donor_phone ? `, ${new_donor_phone}` : ""}] ${formattedNotes}`.trim();
    }
    if (payment_method !== "Cash") {
      formattedNotes = `[Method: ${payment_method}] ${formattedNotes}`.trim();
    }
    if (idemTag) {
      formattedNotes = `${idemTag} ${formattedNotes}`.trim();
    }

    // Keep legacy member identity intact instead of merging by name or shared phone.
    const finalDonorId=donor_id && isUuid(donor_id)?donor_id:null;
    let memberId:string|null=null;
    if (donor_id && !finalDonorId) {
      const meta=await getMadrasaMetadata(finalMadrasaId,true);
      if (!(meta.life_member_donors || []).some((d:any)=>d.id===donor_id)) return {error:'দাতা পাওয়া যায়নি।'};
      memberId=donor_id;
    }

    const sponsorshipIdRaw = String(formData.get("sponsorship_id") || "").trim();
    if (sponsorshipIdRaw) {
      if (!isUuid(sponsorshipIdRaw)) {
        return { error: "স্পনসরশিপ আইডি সঠিক নয়।" };
      }
      const { isMissingSponsorshipTableError, ROUND18_MISSING_TABLE_MSG } = await import(
        "@/lib/sponsorships"
      );
      const { data: spRow, error: spErr } = await adminClient
        .from("sponsorships")
        .select("id, madrasa_id, status")
        .eq("id", sponsorshipIdRaw)
        .eq("madrasa_id", finalMadrasaId)
        .maybeSingle();
      if (spErr) {
        if (isMissingSponsorshipTableError(spErr)) {
          return { error: ROUND18_MISSING_TABLE_MSG };
        }
        return { error: "স্পনসরশিপ যাচাই করা যায়নি।" };
      }
      if (!spRow) {
        return { error: "স্পনসরশিপ রেকর্ড পাওয়া যায়নি।" };
      }
      if (spRow.status && spRow.status !== "active") {
        return { error: "বিরতি বা সমাপ্ত স্পনসরশিপে নতুন পেমেন্ট যোগ করা যাবে না।" };
      }
    }

    const { postGlForDonation, recordGlPendingSync, clearGlPendingSync } = await import(
      "@/lib/finance/double-entry-server"
    );

    // FOLLOWUP153 Part J: Idempotency healing — if a previous attempt saved the receipt
    // but failed GL/sponsorship link, retry heals the same receipt without duplicating it.
    if (idemTag) {
      const { data: existingCandidates } = await adminClient
        .from("donations")
        .select("*")
        .eq("madrasa_id", finalMadrasaId)
        .ilike("notes", `%${idemTag}%`);
      const existingRow = (existingCandidates || []).find((r: any) =>
        String(r?.notes || "").includes(idemTag)
      );
      if (existingRow?.id) {
        if (sponsorshipIdRaw && !existingRow.sponsorship_id) {
          const { error: healLinkErr } = await adminClient
            .from("donations")
            .update({ sponsorship_id: sponsorshipIdRaw })
            .eq("id", existingRow.id)
            .eq("madrasa_id", finalMadrasaId);
          if (healLinkErr) {
            return { error: "স্পনসরশিপের সাথে দান রসিদ যুক্ত করা যায়নি।" };
          }
          existingRow.sponsorship_id = sponsorshipIdRaw;
        }
        const healGl = await postGlForDonation(
          {
            madrasaId: finalMadrasaId,
            date: existingRow.donation_date || donation_date,
            donationId: String(existingRow.id),
            receiptNo: existingRow.receipt_no || undefined,
            fundId: existingRow.fund_id || fund.id,
            fundName: existingRow.fund_name || fund.name,
            amount: Number(existingRow.amount || amount),
            donorLabel: new_donor_name || "সম্মানিত দাতা",
            actorId: user?.id || null,
          },
          adminClient
        );
        if (!healGl.ok) {
          if (typeof recordGlPendingSync === "function") {
            await recordGlPendingSync(
              {
                madrasaId: finalMadrasaId,
                sourceType: "DONATION",
                sourceId: String(existingRow.id),
                operation: "POST",
                reason: healGl.error || "DONATION_GL_POST_FAILED",
              },
              adminClient
            );
          }
          return {
            error: healGl.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।",
            pendingSync: true,
            receiptId: String(existingRow.id),
            receiptNo: existingRow.receipt_no,
          };
        }
        if (typeof clearGlPendingSync === "function") {
          await clearGlPendingSync(finalMadrasaId, "DONATION", String(existingRow.id), adminClient);
        }
        return {
          success: true,
          healed: true,
          ...(healGl.skippedPreMigration
            ? { glWarning: "রসিদ সংরক্ষিত হয়েছে, তবে ডাবল-এন্ট্রি মাইগ্রেশন না থাকায় GL এন্ট্রি স্কিপ হয়েছে।" }
            : {}),
          donation: {
            ...existingRow,
            payment_method,
            notes: userNotes,
          },
        };
      }
    }

    // Always server-allocate sequential receipt number (ignore client-supplied receipt_no to prevent serial poisoning)
    const receipt_no = await getNextDonationReceiptNo(finalMadrasaId, "ZR");

    const {data:posted,error}=await adminClient.rpc('finance_receive_donation',{t:finalMadrasaId,p_operator:user?.id,p_method:payment_method,p_donor:newDonor,p_receipt:{donor_id:finalDonorId,member_id:memberId,amount,fund_id:fund.id,fund_name:fund.name,donation_date,receipt_no,notes:formattedNotes}});
    if (error || !posted?.receipt?.id) return {error:error?.message || 'মূল রসিদ নিশ্চিত হয়নি।'};
    const data=posted.receipt;

    if (sponsorshipIdRaw) {
      const { isMissingSponsorshipTableError, ROUND18_MISSING_TABLE_MSG } = await import(
        "@/lib/sponsorships"
      );
      const { error: linkErr } = await adminClient
        .from("donations")
        .update({ sponsorship_id: sponsorshipIdRaw })
        .eq("id", data.id)
        .eq("madrasa_id", finalMadrasaId);
      if (linkErr) {
        if (isMissingSponsorshipTableError(linkErr)) {
          return { error: ROUND18_MISSING_TABLE_MSG };
        }
        return { error: "স্পনসরশিপের সাথে দান রসিদ যুক্ত করা যায়নি।" };
      }
      data.sponsorship_id = sponsorshipIdRaw;
    }

    const createdDonorObj:DonorItem|null=posted.donor ? {...posted.donor,pledge_amount:new_donor_pledge,total_donated:amount,donation_count:1,last_donation_date:donation_date} : null;

    const glRes = await postGlForDonation(
      {
        madrasaId: finalMadrasaId,
        date: donation_date,
        donationId: String(data.id),
        receiptNo: receipt_no,
        fundId: fund.id,
        fundName: fund.name,
        amount,
        donorLabel: createdDonorObj?.name || new_donor_name || "সম্মানিত দাতা",
        actorId: user?.id || null,
      },
      adminClient
    );
    if (!glRes.ok) {
      if (typeof recordGlPendingSync === "function") {
        await recordGlPendingSync(
          {
            madrasaId: finalMadrasaId,
            sourceType: "DONATION",
            sourceId: String(data.id),
            operation: "POST",
            reason: glRes.error || "DONATION_GL_POST_FAILED",
          },
          adminClient
        );
      }
      return {
        error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।",
        pendingSync: true,
        receiptId: String(data.id),
        receiptNo: receipt_no,
      };
    }
    if (typeof clearGlPendingSync === "function") {
      await clearGlPendingSync(finalMadrasaId, "DONATION", String(data.id), adminClient);
    }

    const auditWrite = await logAuditEvent({
        madrasaId: finalMadrasaId,
        actorId: user?.id || null,
        actorEmail: user?.email || null,
        module: "finance",
        action: "DONATION_RECEIPT_CREATED",
        entityType: "donation",
        entityId: data.id,
        entityLabel: receipt_no,
        summary: `"${fund.name}" তহবিলে ৳${amount} দান-রসিদ তৈরি করা হয়েছে (রসিদ: ${receipt_no})`,
        newValue: { id: data.id, receipt_no, amount, fund_id: fund.id, fund_name: fund.name, payment_method, ...(sponsorshipIdRaw ? { sponsorship_id: sponsorshipIdRaw } : {}) },
        metadata: { receipt_no, source: sponsorshipIdRaw ? "sponsorship_donation" : "zakat_donation", ...(sponsorshipIdRaw ? { sponsorship_id: sponsorshipIdRaw } : {}) },
      });

    revalidatePath("/dashboard/zakat");
    revalidatePath("/dashboard/zakat/collection");
    revalidatePath("/dashboard/zakat/donors");
    revalidatePath("/dashboard/zakat/reports");
    revalidatePath("/dashboard/zakat/funds");
    if (sponsorshipIdRaw) {
      revalidatePath("/dashboard/fundraising/sponsors");
    }

    return { 
      success: true,
      auditWarning:auditWrite?.success ? undefined : "রসিদ সংরক্ষিত; অডিট লগ যাচাই করুন, আবার রসিদ তৈরি করবেন না।",
      ...(glRes.skippedPreMigration
        ? { glWarning: "রসিদ সংরক্ষিত হয়েছে, তবে ডাবল-এন্ট্রি মাইগ্রেশন না থাকায় GL এন্ট্রি স্কিপ হয়েছে।" }
        : {}),
      donation: {
        ...data,
        payment_method,
        notes: userNotes,
      },
      createdDonor: createdDonorObj,
      tempDonorName: (is_new_donor && new_donor_name) ? new_donor_name : undefined,
      tempDonorPhone: (is_new_donor && new_donor_phone) ? new_donor_phone : undefined,
      tempDonorAddress: (is_new_donor && new_donor_address) ? new_donor_address : undefined,
      tempDonorType: (is_new_donor && new_donor_type) ? new_donor_type : undefined,
    };
  } catch (err: any) {
    return { error: err.message || "সংগ্রহ সম্পন্ন করতে ব্যর্থ হয়েছে" };
  }
}

/**
 * Void a Donation Receipt (Soft Delete with Reason, Balance Rollback, Immutable Audit Log)
 */
export async function voidDonationReceipt(id:string,reason:string) {
  return voidFundTransaction(id,"INCOME",reason);
}
export async function unvoidDonationReceipt(id:string,reason:string) {
  return unvoidFundTransaction(id,"INCOME",reason);
}

/**
 * Backwards compatible deleteDonation alias to prevent hard deletions
 */
export async function deleteDonation(id: string, reason: string = "ভুল এন্ট্রি বাতিল") {
  return voidDonationReceipt(id, reason);
}

// Comprehensive Fund & Zakat Report Statistics (single-source aggregation)
export async function getZakatReportStats() {
  const guard = await writeGuard("zakatRead");
  if (!guard.allowed) return null;
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const finalMadrasaId = guard.madrasaId || await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) return null;

    const { getCurrentUserMaskingContext } = await import("@/lib/data-access-guards");
    const [books, donors, maskingCtx] = await Promise.all([
      readBooks(finalMadrasaId, readLedgerFeeSlice),
      getDonors().catch(() => [] as DonorItem[]),
      getCurrentUserMaskingContext("zakat", "phone"),
    ]);

    const entries = ledgerEntries(books);
    const legs = journalLegs(books.journals, books.funds);
    const donorTypeById = new Map(
      donors.map((d) => [d.id, normalizeDonorType(d.donor_type)]),
    );

    const incomeDonations: DonationItem[] = entries
      .filter((e) => isDonationIncomeEntry(e))
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((e) => ({
        id: e.id,
        madrasa_id: finalMadrasaId,
        donor_id: e.donor_id,
        amount: e.amount,
        donation_type: e.fund_name,
        fund_id: e.fund_id,
        fund_name: e.fund_name,
        donation_date: e.date,
        receipt_no: e.voucher_no,
        payment_method: e.payment_method,
        notes: maskingCtx.allowUnmasked ? e.notes : undefined,
        status: e.status,
        cancellation_reason: e.cancellation_reason,
        is_mahfil_settlement: e.is_mahfil_settlement,
        donors: {
          id: e.donor_id,
          name: e.source_or_recipient,
          phone: maskingCtx.allowUnmasked ? e.donor_phone : undefined,
          address: maskingCtx.allowUnmasked ? e.donor_address : undefined,
          donor_type: e.donor_type
            ? normalizeDonorType(e.donor_type)
            : e.donor_id
              ? donorTypeById.get(e.donor_id) || "OneTime"
              : "OneTime",
        },
      }));

    return aggregateZakatReportStats({
      funds: books.funds,
      entries,
      legs,
      donors,
      incomeDonations,
    });
  } catch (err) {
    console.error("Error in getZakatReportStats:", err);
    return null;
  }
}

export async function getZakatCalculatorRates(): Promise<{
  rates: import("@/lib/zakat-calculator").ZakatCalculatorRates;
  canEditRates: boolean;
}> {
  const {
    DEFAULT_ZAKAT_CALCULATOR_RATES,
    sanitizeZakatCalculatorRates,
    ZAKAT_CALCULATOR_RATES_KEY,
    ZAKAT_SETTINGS_NAMESPACE,
  } = await import("@/lib/zakat-calculator");
  const { getStructuredMadrasaSetting } = await import("@/lib/structured-config");

  const readCheck = await writeGuard("zakatRead").catch(() => ({ allowed: false as const, madrasaId: undefined }));
  if (!readCheck.allowed) {
    return { rates: { ...DEFAULT_ZAKAT_CALCULATOR_RATES }, canEditRates: false };
  }
  const madrasaId = readCheck.madrasaId || await getAuthMadrasaId();
  if (!madrasaId) {
    return { rates: { ...DEFAULT_ZAKAT_CALCULATOR_RATES }, canEditRates: false };
  }

  const [settingRes, manageCheck] = await Promise.all([
    getStructuredMadrasaSetting<import("@/lib/zakat-calculator").ZakatCalculatorRates>(
      madrasaId,
      ZAKAT_SETTINGS_NAMESPACE,
      ZAKAT_CALCULATOR_RATES_KEY,
    ),
    writeGuard("zakatManage").catch(() => ({ allowed: false as const })),
  ]);

  const rates =
    settingRes.found && settingRes.value
      ? sanitizeZakatCalculatorRates(settingRes.value)
      : { ...DEFAULT_ZAKAT_CALCULATOR_RATES };

  return {
    rates,
    canEditRates: Boolean(manageCheck.allowed),
  };
}

export async function saveZakatCalculatorRates(payload: {
  goldRatePerGram: number;
  silverRatePerGram: number;
}): Promise<{
  success?: boolean;
  rates?: import("@/lib/zakat-calculator").ZakatCalculatorRates;
  error?: string;
}> {
  const guard = await writeGuard("zakatManage");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const {
    MAX_GOLD_RATE_PER_GRAM,
    MAX_SILVER_RATE_PER_GRAM,
    sanitizeZakatCalculatorRates,
    ZAKAT_CALCULATOR_RATES_KEY,
    ZAKAT_SETTINGS_NAMESPACE,
  } = await import("@/lib/zakat-calculator");

  const gold = Number(payload?.goldRatePerGram);
  const silver = Number(payload?.silverRatePerGram);
  if (!Number.isFinite(gold) || gold <= 0 || gold > MAX_GOLD_RATE_PER_GRAM) {
    return { error: `স্বর্ণের দর (প্রতি গ্রাম) ১ থেকে ৳${MAX_GOLD_RATE_PER_GRAM.toLocaleString("bn-BD")}-এর মধ্যে হতে হবে।` };
  }
  if (!Number.isFinite(silver) || silver <= 0 || silver > MAX_SILVER_RATE_PER_GRAM) {
    return { error: `রৌপ্যের দর (প্রতি গ্রাম) ১ থেকে ৳${MAX_SILVER_RATE_PER_GRAM.toLocaleString("bn-BD")}-এর মধ্যে হতে হবে।` };
  }

  const { saveStructuredMadrasaSetting } = await import("@/lib/structured-config");

  const sanitized = sanitizeZakatCalculatorRates({
    goldRatePerGram: gold,
    silverRatePerGram: silver,
    updatedAt: new Date().toISOString(),
  });

  const saved = await saveStructuredMadrasaSetting(
    guard.madrasaId,
    ZAKAT_SETTINGS_NAMESPACE,
    ZAKAT_CALCULATOR_RATES_KEY,
    sanitized,
    guard.userId || null,
  );

  if (!saved.ok) {
    return { error: "স্বর্ণ ও রৌপ্যের দর সংরক্ষণ করা যায়নি।" };
  }

  await logAuditEvent({
    madrasaId: guard.madrasaId,
    actorId: guard.userId || null,
    module: "finance",
    action: "ZAKAT_CALCULATOR_RATES_UPDATED",
    entityType: "zakat_calculator_rates",
    entityId: guard.madrasaId,
    summary: `যাকাত ক্যালকুলেটরের স্বর্ণ (৳${sanitized.goldRatePerGram}/গ্রাম) ও রৌপ্য (৳${sanitized.silverRatePerGram}/গ্রাম) দর হালনাগাদ করা হয়েছে`,
    newValue: sanitized,
  }).catch(() => {});

  revalidatePath("/dashboard/zakat/calculator");
  return { success: true, rates: sanitized };
}
