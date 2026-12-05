import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const paritySql = readFileSync(
  resolve(ROOT, "supabase_portal_parity_migration.sql"),
  "utf8",
);
const fixSql = readFileSync(
  resolve(ROOT, "supabase_portal_fee_metadata_fix_migration.sql"),
  "utf8",
);
const sqlChecks = readFileSync(
  resolve(ROOT, "tests/sql/portal-parity.sql"),
  "utf8",
);

function extractFunctionBlock(sql: string, fnName: string): string {
  const pattern = new RegExp(
    `CREATE OR REPLACE FUNCTION public\\.${fnName}\\([\\s\\S]*?END \\$\\$;\\s*REVOKE ALL ON FUNCTION public\\.${fnName}\\([^\\n]+\\nGRANT EXECUTE ON FUNCTION public\\.${fnName}\\([^\\n]+`,
  );
  const match = sql.match(pattern);
  if (!match) {
    throw new Error(`Could not extract ${fnName} block`);
  }
  return match[0].trim();
}

describe("Portal fee metadata-mode SQL migration", () => {
  it("keeps write_portal_fee_intent and settle_portal_fee_intent byte-for-byte identical between both SQL files", () => {
    expect(extractFunctionBlock(fixSql, "write_portal_fee_intent")).toBe(
      extractFunctionBlock(paritySql, "write_portal_fee_intent"),
    );
    expect(extractFunctionBlock(fixSql, "settle_portal_fee_intent")).toBe(
      extractFunctionBlock(paritySql, "settle_portal_fee_intent"),
    );
  });

  it("wraps standalone migration in BEGIN/COMMIT and contains no destructive DDL or DML", () => {
    expect(fixSql).toMatch(/^--[\s\S]*?\nBEGIN;/);
    expect(fixSql.trimEnd()).toMatch(/COMMIT;$/);
    expect(fixSql).not.toMatch(/\b(DROP\s+TABLE|DROP\s+FUNCTION|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE)\b/i);

    const functionHeaders = fixSql.match(/CREATE OR REPLACE FUNCTION public\.\w+/g) ?? [];
    expect(functionHeaders).toEqual([
      "CREATE OR REPLACE FUNCTION public.write_portal_fee_intent",
      "CREATE OR REPLACE FUNCTION public.settle_portal_fee_intent",
    ]);
  });

  it("uses SET search_path='' ONLY on function headers (42501 safe — never sets qawmi.registry_write)", () => {
    const fnHeaders = [
      ...fixSql.matchAll(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$/g),
    ].map((m) => m[0]);
    expect(fnHeaders).toHaveLength(2);
    for (const header of fnHeaders) {
      expect(header).toMatch(/SET search_path=(''|TO '')/);
      expect(header).not.toContain("qawmi.registry_write");
      const setClauses = header.match(/\bSET\s+\S+/gi) ?? [];
      expect(setClauses).toHaveLength(1);
    }
    expect(fixSql).not.toContain("qawmi.registry_write");
  });

  it("write_portal_fee_intent accepts relational OR metadata student_fees bills and keeps SSLCommerz/cancel guards intact", () => {
    const fn = extractFunctionBlock(fixSql, "write_portal_fee_intent");
    expect(fn).toContain("IF p_cancel THEN");
    expect(fn).toContain("FROM public.student_fees");
    expect(fn).toContain("meta->'student_fees'");
    expect(fn).toContain("jsonb_typeof(meta->'student_fees')='array'");
    expect(fn).toContain("b->>'id'=allocation->>'student_fee_id'");
    expect(fn).toContain("b->>'student_id'=p_txn->>'student_id'");
    expect(fn).toContain("BETWEEN 0.01 AND (b->>'due_amount')::numeric");
    expect(fn).toContain("INSERT INTO public.portal_fee_checkouts");
    expect(fn).toContain("GRANT EXECUTE ON FUNCTION public.write_portal_fee_intent(uuid,jsonb,boolean) TO service_role;");
  });

  it("settle_portal_fee_intent branches per allocation with relational path intact and FK-safe metadata settlement", () => {
    const fn = extractFunctionBlock(fixSql, "settle_portal_fee_intent");
    // Relational lookup no longer uses STRICT so metadata allocations fall into ELSE
    expect(fn).not.toContain("SELECT * INTO STRICT bill FROM public.student_fees");
    expect(fn).toContain("SELECT * INTO bill FROM public.student_fees WHERE id=alloc->>'student_fee_id' AND madrasa_id=p_tenant AND student_id=pupil FOR UPDATE;");
    expect(fn).toContain("IF FOUND THEN");
    // Relational path intact
    expect(fn).toContain("UPDATE public.student_fees SET paid_amount=paid_amount+slice,due_amount=due_amount-slice,status=CASE WHEN due_amount=slice THEN 'PAID' ELSE 'PARTIAL' END,updated_at=now() WHERE id=bill.id;");
    // Metadata path: locates bill in meta_bills, validates balance, updates paid_amount/due_amount/status/updated_at
    expect(fn).toContain("FROM jsonb_array_elements(meta_bills) WITH ORDINALITY");
    expect(fn).toContain("WHERE value->>'id'=alloc->>'student_fee_id' AND value->>'student_id'=pupil::text");
    expect(fn).toContain("'paid_amount',meta_paid+slice");
    expect(fn).toContain("'due_amount',meta_due-slice");
    expect(fn).toContain("'status',CASE WHEN meta_due=slice THEN 'PAID' ELSE 'PARTIAL' END");
    expect(fn).toContain("meta_bills_dirty:=true;");
    // FK-safe allocation insert: student_fee_id = NULL, fee_type_id verified against public.fee_types
    expect(fn).toContain("SELECT ft.id INTO resolved_fee_type_id FROM public.fee_types ft WHERE ft.id=candidate_fee_type_id AND ft.madrasa_id=p_tenant;");
    expect(fn).toMatch(/VALUES\(\s*payment,\s*NULL,\s*resolved_fee_type_id,/);
    // Single atomic madrasas update merges updated student_fees alongside online_transactions and receipt_counter
    expect(fn).toContain("CASE WHEN meta_bills_dirty THEN jsonb_build_object('student_fees',meta_bills) ELSE '{}'::jsonb END");
    // Already-paid proof and checkout validation_id claim preserved
    expect(fn).toContain("RETURN jsonb_build_object('receipt_no',txn->>'receipt_no','already_paid',true);");
    expect(fn).toContain("UPDATE public.portal_fee_checkouts c SET validation_id=p_ref");
    expect(fn).toContain("GRANT EXECUTE ON FUNCTION public.settle_portal_fee_intent(uuid,jsonb,text,text) TO service_role;");
  });

  it("extends tests/sql/portal-parity.sql with metadata-mode and mixed-mode settlement assertions", () => {
    expect(sqlChecks).toContain("meta-bill-1");
    expect(sqlChecks).toContain("meta-txn-1");
    expect(sqlChecks).toContain("ft-not-in-table");
    expect(sqlChecks).toContain("student_fee_id IS NULL");
    expect(sqlChecks).toContain("mixed-txn-1");
  });
});
