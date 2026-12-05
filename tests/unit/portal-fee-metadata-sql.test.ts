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

const serialFixSql = readFileSync(
  resolve(ROOT, "supabase_portal_fee_serial_fix_migration.sql"),
  "utf8",
);
const sequentialNumberingSql = readFileSync(
  resolve(ROOT, "supabase_sequential_receipt_numbering_migration.sql"),
  "utf8",
);
const financeIntegritySql = readFileSync(
  resolve(ROOT, "supabase_finance_integrity_migration.sql"),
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
  it("keeps write_portal_fee_intent, settle_portal_fee_intent, finance_collect_fee, and allocate_tenant_document_serial byte-for-byte identical across all migration files", () => {
    expect(extractFunctionBlock(fixSql, "write_portal_fee_intent")).toBe(
      extractFunctionBlock(paritySql, "write_portal_fee_intent"),
    );
    expect(extractFunctionBlock(fixSql, "settle_portal_fee_intent")).toBe(
      extractFunctionBlock(paritySql, "settle_portal_fee_intent"),
    );
    expect(extractFunctionBlock(serialFixSql, "settle_portal_fee_intent")).toBe(
      extractFunctionBlock(paritySql, "settle_portal_fee_intent"),
    );
    expect(extractFunctionBlock(sequentialNumberingSql, "settle_portal_fee_intent")).toBe(
      extractFunctionBlock(paritySql, "settle_portal_fee_intent"),
    );
    expect(extractFunctionBlock(sequentialNumberingSql, "finance_collect_fee")).toBe(
      extractFunctionBlock(financeIntegritySql, "finance_collect_fee"),
    );
    expect(extractFunctionBlock(sequentialNumberingSql, "allocate_tenant_document_serial")).toBe(
      extractFunctionBlock(financeIntegritySql, "allocate_tenant_document_serial"),
    );
  });

  it("removes the artificial 100 starting floor from MR serial calculation in both finance_collect_fee and settle_portal_fee_intent", () => {
    const collectFn = extractFunctionBlock(sequentialNumberingSql, "finance_collect_fee");
    const settleFn = extractFunctionBlock(sequentialNumberingSql, "settle_portal_fee_intent");
    expect(collectFn).not.toMatch(/greatest\(\s*100\s*,/);
    expect(settleFn).not.toMatch(/greatest\(\s*100\s*,/);
    expect(collectFn).toContain("SELECT greatest(coalesce((meta->>'receipt_counter')::numeric,0)");
    expect(settleFn).toContain("SELECT greatest(\n    coalesce((meta->>'receipt_counter')::bigint,0),");
  });

  it("wraps standalone migrations in BEGIN/COMMIT and contains no destructive DDL or DML", () => {
    for (const sql of [fixSql, serialFixSql, sequentialNumberingSql]) {
      expect(sql).toMatch(/^--[\s\S]*?\nBEGIN;/);
      expect(sql.trimEnd()).toMatch(/COMMIT;$/);
      expect(sql).not.toMatch(/\b(DROP\s+TABLE|DROP\s+FUNCTION|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE)\b/i);
    }

    const functionHeaders = fixSql.match(/CREATE OR REPLACE FUNCTION public\.\w+/g) ?? [];
    expect(functionHeaders).toEqual([
      "CREATE OR REPLACE FUNCTION public.write_portal_fee_intent",
      "CREATE OR REPLACE FUNCTION public.settle_portal_fee_intent",
    ]);

    const serialHeaders = serialFixSql.match(/CREATE OR REPLACE FUNCTION public\.\w+/g) ?? [];
    expect(serialHeaders).toEqual([
      "CREATE OR REPLACE FUNCTION public.settle_portal_fee_intent",
    ]);

    const seqHeaders = sequentialNumberingSql.match(/CREATE OR REPLACE FUNCTION public\.\w+/g) ?? [];
    expect(seqHeaders).toEqual([
      "CREATE OR REPLACE FUNCTION public.finance_collect_fee",
      "CREATE OR REPLACE FUNCTION public.settle_portal_fee_intent",
      "CREATE OR REPLACE FUNCTION public.allocate_tenant_document_serial",
    ]);
  });

  it("uses SET search_path='' ONLY on function headers (42501 safe — never sets qawmi.registry_write)", () => {
    for (const sql of [fixSql, serialFixSql, sequentialNumberingSql]) {
      const fnHeaders = [
        ...sql.matchAll(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$/g),
      ].map((m) => m[0]);
      expect(fnHeaders.length).toBeGreaterThanOrEqual(1);
      for (const header of fnHeaders) {
        expect(header).toMatch(/SET search_path=(''|TO '')/);
        expect(header).not.toContain("qawmi.registry_write");
        const setClauses = header.match(/\bSET\s+\S+/gi) ?? [];
        expect(setClauses).toHaveLength(1);
      }
      expect(sql).not.toContain("qawmi.registry_write");
    }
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

  it("settle_portal_fee_intent computes serial across both stores, resolves system fee types, bumps finance_source_revision, and settles metadata bills atomically", () => {
    const fn = extractFunctionBlock(fixSql, "settle_portal_fee_intent");
    // Serial computation covers both public.fee_payments and meta->'payments'
    expect(fn).toContain("meta->'payments'");
    expect(fn).toContain("substring(mp->>'receipt_no' FROM ('^MR-'||extract(year FROM d)::text||'-([0-9]+)'))");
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
    // FK-safe allocation insert: student_fee_id = NULL, fee_type_id resolves tenant OR is_system rows
    expect(fn).toContain("SELECT ft.id INTO resolved_fee_type_id FROM public.fee_types ft WHERE ft.id=candidate_fee_type_id AND (ft.madrasa_id=p_tenant OR ft.is_system);");
    expect(fn).toMatch(/VALUES\(\s*payment,\s*NULL,\s*resolved_fee_type_id,/);
    // Single atomic madrasas update merges updated student_fees AND bumps finance_source_revision
    expect(fn).toContain("CASE WHEN meta_bills_dirty THEN jsonb_build_object('student_fees',meta_bills) ELSE '{}'::jsonb END");
    expect(fn).toContain("finance_source_revision=finance_source_revision+1 WHERE id=p_tenant;");
    // Already-paid proof and checkout validation_id claim preserved
    expect(fn).toContain("RETURN jsonb_build_object('receipt_no',txn->>'receipt_no','already_paid',true);");
    expect(fn).toContain("UPDATE public.portal_fee_checkouts c SET validation_id=p_ref");
    expect(fn).toContain("GRANT EXECUTE ON FUNCTION public.settle_portal_fee_intent(uuid,jsonb,text,text) TO service_role;");
  });

  it("folds live metadata-aware finance_check_checkout, finance_new_allocation, and confirm_portal_donation_return revision bump into repo migrations", () => {
    expect(financeIntegritySql).toContain(
      "OR EXISTS(SELECT FROM jsonb_array_elements(coalesce(meta->'student_fees','[]'::jsonb)) b WHERE b->>'id'=a->>'student_fee_id' AND b->>'student_id'=NEW.student_id::text AND b->>'fund_id'=f->>'id' AND b->>'fund_name'=f->>'name')",
    );
    expect(financeIntegritySql).toContain(
      "(a->>'student_fee_id'=NEW.student_fee_id OR (NEW.student_fee_id IS NULL AND EXISTS(SELECT FROM jsonb_array_elements(coalesce(meta->'student_fees','[]'::jsonb)) b WHERE b->>'id'=a->>'student_fee_id' AND b->>'student_id'=fp.student_id::text))))",
    );
    expect(extractFunctionBlock(paritySql, "confirm_portal_donation_return")).toContain(
      "finance_source_revision=finance_source_revision+1",
    );
    expect(extractFunctionBlock(financeIntegritySql, "confirm_portal_donation_return")).toContain(
      "finance_source_revision=finance_source_revision+1",
    );
  });

  it("extends tests/sql/portal-parity.sql with metadata-mode, serial-collision, system fee_type, and mixed-mode assertions", () => {
    expect(sqlChecks).toContain("meta-bill-1");
    expect(sqlChecks).toContain("meta-txn-1");
    expect(sqlChecks).toContain("ft-not-in-table");
    expect(sqlChecks).toContain("sys-ft-global");
    expect(sqlChecks).toContain("00250");
    expect(sqlChecks).toContain("00251");
    expect(sqlChecks).toContain("rev_after IS DISTINCT FROM rev_before + 1");
    expect(sqlChecks).toContain("student_fee_id IS NULL");
    expect(sqlChecks).toContain("mixed-txn-1");
  });
});
