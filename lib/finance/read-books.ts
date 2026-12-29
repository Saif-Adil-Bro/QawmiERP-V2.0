import { createAdminClient } from "@/lib/supabase/admin";
import { getMadrasaMetadata } from "@/lib/sessions";
import { reconcilePayments } from "@/lib/portal/ledger";
import { LEGACY_FEE_COLUMNS } from "@/lib/fee-store";
import { financeRows, fundCatalog } from "./funds";
import type { Books } from "./entries";

const READ_BOOKS_DONATION_COLUMNS =
  "id,madrasa_id,donor_id,member_id,amount,donation_type,fund_id,fund_name,donation_date,receipt_no,notes,status,void_reason,voided_at,operator_id,payment_method,created_at,donors(id,madrasa_id,name,phone,address,donor_type)";
const READ_BOOKS_EXPENSE_COLUMNS =
  "id,madrasa_id,category,amount,expense_date,description,fund_id,fund_name,voucher_no,status,void_reason,voided_at,restricted_beneficiary,payroll_record_id,operator_id,payment_method,head_id,head_name,created_at";
const READ_BOOKS_BAZAR_COLUMNS =
  "id,madrasa_id,amount,expense_date,items_details,voucher_no,buyer_name,payment_method,fund_id,fund_name,status,voided_at,void_reason,operator_id,created_at";
const READ_BOOKS_JOURNAL_COLUMNS = "*";

// Server only. Caller supplies its authorized institution and fee reader (web RBAC or scheduled BI).
export async function readBooks(
  tenant: string,
  readFees: (
    tenant: string,
  ) => Promise<{ payments?: any[]; student_fees?: any[]; fee_types?: any[] }>,
  incomeOnly = false,
  opts?: { through?: string; since?: string },
): Promise<Books> {
  if (!tenant) throw new Error("প্রতিষ্ঠান মেলেনি।");
  const db = await createAdminClient();
  const through = opts?.through;
  const since = opts?.since;
  const [funds, donations, expenses, bazar, meta, fees, legacy, journals] =
    await Promise.all([
      fundCatalog(tenant, true),
      financeRows(db, tenant, "donations", READ_BOOKS_DONATION_COLUMNS, through, since),
      incomeOnly
        ? []
        : financeRows(db, tenant, "expenses", READ_BOOKS_EXPENSE_COLUMNS, through, since),
      incomeOnly
        ? []
        : financeRows(db, tenant, "bazar_expenses", READ_BOOKS_BAZAR_COLUMNS, through, since),
      getMadrasaMetadata(tenant, true),
      readFees(tenant),
      financeRows(db, tenant, "fees", LEGACY_FEE_COLUMNS, through, since),
      incomeOnly
        ? []
        : financeRows(db, tenant, "treasury_journals", READ_BOOKS_JOURNAL_COLUMNS, through, since),
    ]);
  return {
    funds,
    journals,
    donations: donations.map((r) => ({
      ...r,
      donors: r.donors?.madrasa_id === tenant ? r.donors : null,
    })),
    expenses,
    bazar,
    meta,
    bills: fees.student_fees ?? [],
    feeTypes: fees.fee_types ?? [],
    payments: reconcilePayments(fees.payments || [], legacy, true),
  };
}
