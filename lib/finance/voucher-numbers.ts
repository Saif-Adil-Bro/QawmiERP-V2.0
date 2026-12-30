import { createAdminClient } from "@/lib/supabase/admin";
import { financeRows } from "./funds";

/** A proposal, not a reservation. Both expense books share a tenant's voucher namespace. */
export async function nextVoucherNumber(
  tenant: string,
  date: string,
  kind: "bazar" | "expense",
) {
  if (!tenant || !/^\d{4}-\d\d-\d\d$/.test(date))
    throw Error("ভাউচারের তারিখ ও প্রতিষ্ঠান আবশ্যক।");
  const prefix =
    (kind === "expense" ? "EXP-" : "BV-") +
    date.slice(2, 4) +
    date.slice(5, 7) +
    (kind === "expense" ? "-" : "");
  const db = await createAdminClient();
  const [expenses, bazar] = await Promise.all([
    // Issued voucher serials are never reused even if a row were soft-deleted (FOLLOWUP171C)
    financeRows(db, tenant, "expenses", "id,voucher_no,description", undefined, undefined, true),
    financeRows(db, tenant, "bazar_expenses", "id,voucher_no,items_details"),
  ]);
  let max = 0;
  for (const row of [...expenses, ...bazar]) {
    const n = String(
      row.voucher_no ||
        (row.description || row.items_details || "").match(
          /\[VOUCHER:\s*([^|\]]+)/i,
        )?.[1] ||
        "",
    )
      .trim()
      .toUpperCase();
    if (n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)))
      max = Math.max(max, Number(n.slice(prefix.length)));
  }
  if (!Number.isSafeInteger(max + 1)) throw Error("ভাউচার সিরিজ যাচাই করুন।");
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

/**
 * Validates that an expense voucher number matches the canonical series for `expenseDate`:
 * `EXP-YYMM-NNNN` (4+ digits) where `YYMM` equals the voucher date's year+month.
 */
export function validateExpenseVoucherNo(
  voucherNo: string,
  expenseDate: string,
): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(expenseDate)) return false;
  const expectedPrefix = `EXP-${expenseDate.slice(2, 4)}${expenseDate.slice(5, 7)}-`;
  const normalized = String(voucherNo || "").trim().toUpperCase();
  if (!normalized.startsWith(expectedPrefix)) return false;
  const seq = normalized.slice(expectedPrefix.length);
  return /^\d{4,}$/.test(seq) && Number(seq) > 0;
}

export function bumpExpenseVoucherNo(voucherNo: string): string | null {
  const m = String(voucherNo || "").trim().toUpperCase().match(/^(EXP-\d{4}-)(\d{4,})$/);
  if (!m) return null;
  const next = Number(m[2]) + 1;
  if (!Number.isSafeInteger(next)) return null;
  return `${m[1]}${String(next).padStart(Math.max(4, m[2].length), "0")}`;
}

/**
 * Server-side canonical donation receipt serial allocator (`ZR-YYYY-NNNN`).
 * Scans existing tenant receipts for the calendar year so client-supplied
 * strings can never poison or collide with the receipt sequence.
 */
export async function nextDonationReceiptNumber(
  tenant: string,
  date: string,
): Promise<string> {
  if (!tenant || !/^\d{4}-\d\d-\d\d$/.test(date)) {
    throw new Error("রসিদের তারিখ ও প্রতিষ্ঠান আবশ্যক।");
  }
  const year = date.slice(0, 4);
  const prefix = `ZR-${year}-`;
  const db = await createAdminClient();
  const rows = await financeRows(db, tenant, "donations", "id,receipt_no");
  let max = 0;
  for (const row of rows) {
    const r = String(row?.receipt_no || "").trim().toUpperCase();
    if (r.startsWith(prefix)) {
      const tail = r.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const n = Number(tail);
        if (Number.isSafeInteger(n) && n < 10_000_000) {
          max = Math.max(max, n);
        }
      }
    }
  }
  if (!Number.isSafeInteger(max + 1)) {
    throw new Error("অনুদান রসিদ সিরিজ যাচাই করুন।");
  }
  return `${prefix}${String(max + 1).padStart(4, "0")}`;
}

export function validateDonationReceiptNo(receiptNo: string, year?: string): boolean {
  const normalized = String(receiptNo || "").trim().toUpperCase();
  const m = normalized.match(/^ZR-(\d{4})-(\d{4,6})$/);
  if (!m) return false;
  if (year && m[1] !== year) return false;
  return Number(m[2]) > 0;
}


