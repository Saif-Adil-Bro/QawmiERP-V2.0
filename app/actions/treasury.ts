"use server";
import { revalidatePath } from "next/cache";
import { treasuryAccess } from "@/lib/finance/treasury-access";
import {
  daybook,
  validDate,
  spendable,
  type DayFilters,
} from "@/lib/finance/daybook";
import { readBooks } from "@/lib/finance/read-books";
import { financeRows } from "@/lib/finance/funds";
import { getFeeMetadata } from "./fee-management";
import { salaryAccess } from "@/lib/finance/staff-access";
import { getMadrasaMetadata } from "@/lib/sessions";
import { bdtPoisha } from "@/lib/payment-gateway-engine";
import { toDhakaDateString } from "@/lib/date-utils";
import type {
  ActionResult,
  Cashbook,
  Choice,
  Head,
} from "@/lib/finance/treasury-types";
const base = "/dashboard/accounting";
const field = (fd: FormData, k: string) => String(fd.get(k) || "").trim();
function date(s: string) {
  if (!validDate(s)) throw Error("সঠিক তারিখ দিন।");
  return s;
}
function amount(s: string, zero = false) {
  const n = bdtPoisha(s);
  if (n === null || (!zero && n === 0))
    throw Error("পয়সা পর্যন্ত সঠিক পরিমাণ দিন।");
  return n / 100;
}
function failure(e: unknown): ActionResult {
  return {
    message: e instanceof Error ? e.message : "হিসাব সংরক্ষণ করা যায়নি।",
  };
}
function checked<T>(res: {
  data: T;
  error: { message: string; code?: string } | null;
}) {
  if (res.error)
    throw Error(
      ["PGRST202", "42P01", "42883", "PGRST205"].includes(res.error.code || "")
        ? "হিসাবের দ্বিতীয় ধাপের মাইগ্রেশন প্রয়োগ করুন।"
        : res.error.message,
    );
  return res.data;
}
export async function getCashbook(day: string): Promise<Cashbook> {
  const { db, tenant, actor } = await treasuryAccess();
  return checked(
    await db.rpc("treasury_cashbook", { t: tenant, a: actor, d: date(day) }),
  );
}
export async function recordCash(
  _: ActionResult,
  fd: FormData,
): Promise<ActionResult> {
  try {
    const op = field(fd, "op"),
      d = date(field(fd, "date"));
    const isCloseOrCancel = ["CLOSE", "CANCEL"].includes(op);
    const { db, tenant, actor, gate } = await treasuryAccess(
      isCloseOrCancel ? "cashbookClose" : true,
    );
    const n = ["ACCEPT", "CANCEL"].includes(op)
      ? null
      : amount(field(fd, "amount"), ["OPEN", "CLOSE"].includes(op));
    checked(
      await db.rpc("treasury_cash_action", {
        t: tenant,
        a: actor,
        d,
        op,
        k: field(fd, "key") || null,
        n,
        receiver: field(fd, "recipient") || null,
        ref: field(fd, "ref"),
        seen: op === "CLOSE" ? field(fd, "expected") : null,
      }),
    );
    const auditRes = gate.logAudit
      ? await gate.logAudit({
          module: "finance",
          action: `CASHBOOK_${op || "ACTION"}`,
          entityType: "cashbook",
          entityId: `${tenant}:${d}`,
          summary: `ক্যাশবুক অ্যাকশন (${op}) সম্পন্ন হয়েছে (${d})।`,
          newValue: { op, date: d, amount: n },
          severity: isCloseOrCancel ? "WARNING" : "INFO",
        })
      : { success: true };
    revalidatePath(base + "/cashbook");
    return {
      ok: true,
      message:
        auditRes && !auditRes.success
          ? "ক্যাশবই হালনাগাদ হয়েছে (সতর্কতা: অডিট লগ লেখা যায়নি)।"
          : "ক্যাশবই হালনাগাদ হয়েছে।",
    };
  } catch (e) {
    return failure(e);
  }
}
export async function getDaybook(filters: DayFilters) {
  const { tenant, gate } = await treasuryAccess();
  const books = await readBooks(tenant, (t) =>
    getFeeMetadata(t, {
      slices: ["fee_types", "payments"],
      includeReferencedBillFunds: true,
    }),
  );
  const rows = daybook(books, filters, salaryAccess(gate, "read"));
  return { rows, funds: books.funds.map(({ id, name }) => ({ id, name })) };
}
export async function recordJournal(
  _: ActionResult,
  fd: FormData,
): Promise<ActionResult> {
  try {
    const { db, tenant, actor, gate } = await treasuryAccess("manage"),
      kind = field(fd, "kind"),
      d = date(field(fd, "date"));
    if (
      d > toDhakaDateString() ||
      !["TRANSFER", "OPENING", "ADJUST_IN", "ADJUST_OUT"].includes(kind)
    )
      throw Error("তারিখ বা ভাউচারের ধরন সঠিক নয়।");
    const src = field(fd, "src") || null,
      dst = field(fd, "dst") || null,
      n = amount(field(fd, "amount"));
    if (kind === "TRANSFER" && (!src || !dst || src === dst)) {
      throw Error("ফান্ড ট্রান্সফারের জন্য দুটি ভিন্ন উৎস (src) ও গন্তব্য (dst) ফান্ড আবশ্যক।");
    }
    if ((kind === "OPENING" || kind === "ADJUST_IN") && (!dst || src)) {
      throw Error("প্রারম্ভিক স্থিতি বা সমন্বয় জমার জন্য কেবল গন্তব্য (dst) ফান্ড দিতে হবে।");
    }
    if (kind === "ADJUST_OUT" && (!src || dst)) {
      throw Error("সমন্বয় কর্তনের জন্য কেবল উৎস (src) ফান্ড দিতে হবে।");
    }
    let rev = null,
      available = null;
    if (src) {
      // Read revision BEFORE any constituent query. The RPC rechecks under the posting lock.
      rev =
        checked(
          await db
            .from("treasury_epochs")
            .select("revision")
            .eq("madrasa_id", tenant)
            .maybeSingle(),
        )?.revision || 0;
      available = spendable(
        await readBooks(tenant, (t) =>
          getFeeMetadata(t, {
            slices: ["fee_types", "payments"],
            includeReferencedBillFunds: true,
          }),
        ),
        src,
        d,
      );
    }
    if (kind === "OPENING" && dst) {
      const { postFundOpeningJournal } = await import(
        "@/lib/finance/treasury-opening"
      );
      const res = await postFundOpeningJournal(
        {
          tenant,
          actor,
          fundId: dst,
          amount: n,
          effectiveDate: d,
          memo: field(fd, "ref"),
          idempotencyKey: field(fd, "key") || undefined,
        },
        { db },
      );
      if (!res.ok) {
        throw Error(res.error);
      }
      revalidatePath(base, "layout");
      revalidatePath("/dashboard/zakat", "layout");
      return { ok: true, message: `ভাউচার সংরক্ষিত: ${res.voucherNo}` };
    }
    const key = checked(
      await db.rpc("treasury_post_journal", {
        t: tenant,
        a: actor,
        k: field(fd, "key"),
        d,
        kind_: kind,
        src,
        dst,
        n,
        memo: field(fd, "ref"),
        rev,
        available,
      }),
    );
    const { formatJournalVoucherNo, lookupPostedJournalSeq } = await import(
      "@/lib/finance/journal"
    );
    const jvSeq = await lookupPostedJournalSeq(db, tenant, String(key));
    const voucherNo = formatJournalVoucherNo(String(key), jvSeq);

    if (kind === "TRANSFER" && src && dst) {
      const { postGlForFundTransfer, recordGlPendingSync, clearGlPendingSync } = await import(
        "@/lib/finance/double-entry-server"
      );
      const glRes = await postGlForFundTransfer(
        {
          madrasaId: tenant,
          date: d,
          journalId: String(key),
          ...(jvSeq !== null ? { jvSeq } : {}),
          fromFundId: src,
          toFundId: dst,
          amount: n,
          reason: field(fd, "ref"),
          actorId: actor,
        },
        db,
      );
      if (!glRes.ok) {
        await recordGlPendingSync(
          {
            madrasaId: tenant,
            sourceType: "FUND_TRANSFER",
            sourceId: String(key),
            operation: "POST",
            reason: glRes.error || "TRANSFER_GL_POST_FAILED",
          },
          db,
        );
        throw Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
      }
      await clearGlPendingSync(tenant, "FUND_TRANSFER", String(key), db);
    } else if ((kind === "ADJUST_IN" && dst) || (kind === "ADJUST_OUT" && src)) {
      const { postGlForJournalAdjustment, recordGlPendingSync, clearGlPendingSync } = await import(
        "@/lib/finance/double-entry-server"
      );
      const glRes = await postGlForJournalAdjustment(
        {
          madrasaId: tenant,
          date: d,
          journalId: String(key),
          ...(jvSeq !== null ? { jvSeq } : {}),
          direction: kind,
          fundId: kind === "ADJUST_IN" ? dst! : src!,
          amount: n,
          reason: field(fd, "ref"),
          actorId: actor,
        },
        db,
      );
      if (!glRes.ok) {
        await recordGlPendingSync(
          {
            madrasaId: tenant,
            sourceType: kind,
            sourceId: String(key),
            operation: "POST",
            reason: glRes.error || "JOURNAL_ADJUST_GL_POST_FAILED",
          },
          db,
        );
        throw Error(glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।");
      }
      await clearGlPendingSync(tenant, kind, String(key), db);
    }
    const auditRes = gate.logAudit
      ? await gate.logAudit({
          module: "finance",
          action: `TREASURY_JOURNAL_${kind}`,
          entityType: "treasury_journal",
          entityId: String(key),
          entityLabel: voucherNo,
          summary: `ট্রেজারি জার্নাল (${kind}) পোস্ট হয়েছে: ${voucherNo}, ৳${n}`,
          newValue: { kind, src, dst, amount: n, date: d, voucherNo },
          severity: "WARNING",
        })
      : { success: true };
    revalidatePath(base, "layout");
    revalidatePath("/dashboard/zakat", "layout");
    return {
      ok: true,
      message:
        auditRes && !auditRes.success
          ? `ভাউচার সংরক্ষিত: ${voucherNo} (সতর্কতা: অডিট লগ লেখা যায়নি)`
          : `ভাউচার সংরক্ষিত: ${voucherNo}`,
    };
  } catch (e) {
    return failure(e);
  }
}

/**
 * FOLLOWUP101: Post an OPENING balance journal for an existing fund directly
 * from the Funds page / FundLedgerModal.
 * Gated by the exact same `treasuryAccess("manage")` guard and posting helper
 * as `recordJournal`.
 */
export async function addFundOpeningBalance(input: {
  fundId: string;
  fundName?: string;
  amount: string | number;
  effectiveDate?: string;
  reason?: string;
  idempotencyKey?: string;
}): Promise<{
  ok: boolean;
  voucherKey?: string;
  voucherNo?: string;
  message?: string;
  error?: string;
}> {
  try {
    const { db, tenant, actor } = await treasuryAccess("manage");
    const { formatOpeningBalanceMemo, postFundOpeningJournal } = await import(
      "@/lib/finance/treasury-opening"
    );

    const effectiveDate =
      String(input.effectiveDate || "").trim() || toDhakaDateString();
    const memo = formatOpeningBalanceMemo(input.fundName, input.reason);

    const res = await postFundOpeningJournal(
      {
        tenant,
        actor,
        fundId: String(input.fundId || "").trim(),
        ...(input.fundName ? { fundName: String(input.fundName).trim() } : {}),
        amount: input.amount,
        effectiveDate,
        memo,
        idempotencyKey: input.idempotencyKey,
      },
      { db },
    );

    if (!res.ok) {
      return { ok: false, error: res.error };
    }

    revalidatePath(base, "layout");
    revalidatePath("/dashboard/zakat", "layout");
    return {
      ok: true,
      voucherKey: res.voucherKey,
      voucherNo: res.voucherNo,
      message: `প্রারম্ভিক স্থিতি সফলভাবে যোগ হয়েছে (ভাউচার: ${res.voucherNo})।`,
    };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error
          ? e.message
          : "প্রারম্ভিক স্থিতি যোগ করা যায়নি।",
    };
  }
}
export async function getExpenseHeads(): Promise<Head[]> {
  const { db, tenant } = await treasuryAccess();
  return (
    await financeRows(db, tenant, "treasury_heads", "id,name,policy,active")
  ).sort((a, b) => a.name.localeCompare(b.name));
}
export async function editExpenseHead(
  _: ActionResult,
  fd: FormData,
): Promise<ActionResult> {
  try {
    const { db, tenant, actor } = await treasuryAccess("manage");
    checked(
      await db.rpc("treasury_head", {
        t: tenant,
        a: actor,
        k: field(fd, "id") || null,
        label: field(fd, "name"),
        policy_: field(fd, "policy"),
        enabled: field(fd, "active") === "on",
      }),
    );
    revalidatePath(base + "/expense-heads");
    revalidatePath(base + "/expenses/new");
    return { ok: true, message: "খরচের খাত সংরক্ষিত।" };
  } catch (e) {
    return failure(e);
  }
}
export async function getVoucherChoices(): Promise<{
  students: Choice[];
  staff: Choice[];
}> {
  const { db, tenant } = await treasuryAccess();
  const [students, meta] = await Promise.all([
    financeRows(db, tenant, "students", "id,first_name,last_name,roll_number"),
    getMadrasaMetadata(tenant, true),
  ]);
  return {
    students: students.map((s) => ({
      id: s.id,
      name: [s.first_name, s.last_name, s.roll_number]
        .filter(Boolean)
        .join(" "),
    })),
    staff: (meta.staff_members || [])
      .filter((s: any) => !s.madrasa_id || s.madrasa_id === tenant)
      .map((s: any) => ({
        id: s.id,
        name:
          s.personal?.full_name_bn ||
          [s.personal?.first_name, s.personal?.last_name, s.staff_id_code]
            .filter(Boolean)
            .join(" ") ||
          s.id,
      })),
  };
}
