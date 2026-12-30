import "fake-indexeddb/auto";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

import {
  SOFT_DELETE_CORE_TABLES,
  wrapSupabaseWithSoftDelete,
  fromIncludingDeleted,
  softDeleteRows,
  restoreSoftDeletedRows,
  upsertActiveRows,
  resetSoftDeleteStateForTests,
} from "@/lib/soft-delete";
import { getOfflineDb } from "@/lib/offlineDb";
import { ownerKey } from "@/lib/offline-auth";
import {
  ENTITY_MANIFEST_TABLE_MAP,
  pullEntityFromServer,
  resolveManifestTableKey,
} from "@/lib/syncManager";

const networkState = vi.hoisted(() => ({ connected: true }));
vi.mock("@capacitor/network", () => ({
  Network: { getStatus: async () => networkState },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: vi.fn(async () => ({ value: null })),
    set: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  },
}));

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let seq = 0;

function installBrowserEnv() {
  const store = new Map<string, string>();
  const sessionStore = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    },
    sessionStorage: new Proxy(
      {},
      {
        ownKeys: () => Array.from(sessionStore.keys()),
        getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
        get: (_t, prop) => {
          if (prop === "removeItem") return (k: string) => sessionStore.delete(k);
          if (prop === "setItem") return (k: string, v: string) => sessionStore.set(k, v);
          if (prop === "getItem") return (k: string) => sessionStore.get(k) ?? null;
          return sessionStore.get(String(prop));
        },
      },
    ),
    location: { search: "" },
  });
  return store;
}

function loginAdmin(madrasaId: string, userId = "u-admin") {
  const session = {
    accessToken: `tok-${madrasaId}-${userId}`,
    role: "admin",
    roles: ["admin"],
    madrasaId,
    userId,
    redirectUrl: "/dashboard",
    savedAt: Date.now(),
  };
  window.localStorage.setItem("qawmi_offline_auth_session", JSON.stringify(session));
  return ownerKey(session);
}

/**
 * Stateful in-memory Supabase table simulator supporting select/count/head,
 * insert, update, delete, upsert, `.is()`, `.not()`, `.eq()`, `.in()`, `.gte()`,
 * `.lte()`, `.gt()`, `.lt()`, `.or()`, `.order()`, `.range()`, `.limit()`,
 * `.single()`, `.maybeSingle()`, plus optional pre-migration missing `deleted_at`
 * and PostgreSQL `42P10` partial-unique-index simulation.
 */
function createInMemorySupabase(
  initialTables: Record<string, Array<Record<string, any>>>,
  opts?: {
    missingDeletedAtTables?: Set<string>;
    partialUniqueTables?: Record<string, string[]>;
    rpcHandler?: (fn: string, params: Record<string, any>) => Promise<any>;
  },
) {
  const tables: Record<string, Array<Record<string, any>>> = {};
  for (const [k, rows] of Object.entries(initialTables)) {
    tables[k] = rows.map((r) => ({ ...r }));
  }
  const missingDeletedAt = opts?.missingDeletedAtTables || new Set<string>();
  const partialUnique = opts?.partialUniqueTables || {};
  let autoId = 100;

  const evalPred = (row: Record<string, any>, pred: { op: string; col: string; val: any }) => {
    const v = row[pred.col];
    switch (pred.op) {
      case "eq":
        return v === pred.val;
      case "neq":
        return v !== pred.val;
      case "in":
        return Array.isArray(pred.val) && pred.val.includes(v);
      case "is":
        return pred.val === null ? v === null || v === undefined : v === pred.val;
      case "not_is":
        return pred.val === null ? v !== null && v !== undefined : v !== pred.val;
      case "gte":
        return v !== null && v !== undefined && String(v) >= String(pred.val);
      case "lte":
        return v !== null && v !== undefined && String(v) <= String(pred.val);
      case "gt":
        return v !== null && v !== undefined && String(v) > String(pred.val);
      case "lt":
        return v !== null && v !== undefined && String(v) < String(pred.val);
      case "or_cursor": {
        // Handles `updated_at.gt.<ts>,and(updated_at.eq.<ts>,id.gt.<id>)`
        const raw = String(pred.val || "");
        const m = raw.match(/updated_at\.gt\.([^,]+),and\(updated_at\.eq\.([^,]+),id\.gt\.([^)]+)\)/);
        if (!m) return true;
        const [, ts1, ts2, cid] = m;
        const rTs = String(row.updated_at || "");
        const rId = String(row.id || "");
        return rTs > ts1 || (rTs === ts2 && rId > cid);
      }
      default:
        return true;
    }
  };

  const makeQuery = (
    table: string,
    op: "select" | "update" | "delete" | "insert" | "upsert",
    payload?: any,
    selectOpts?: { count?: string; head?: boolean },
    selectCols?: string,
    upsertOpts?: { onConflict?: string; ignoreDuplicates?: boolean },
  ) => {
    const preds: Array<{ op: string; col: string; val: any }> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let rangeSpec: [number, number] | null = null;
    let limitVal: number | null = null;
    let wantSingle = false;
    let wantMaybeSingle = false;
    let postSelectCols: string | null = selectCols ?? null;
    let touchedDeletedAt = false;

    const checkMissingColumn = () => {
      if (!missingDeletedAt.has(table)) return null;
      const mentionsDeletedAt =
        touchedDeletedAt ||
        (postSelectCols && /\bdeleted_at\b/.test(postSelectCols)) ||
        (op === "update" && payload && Object.prototype.hasOwnProperty.call(payload, "deleted_at"));
      if (!mentionsDeletedAt) return null;
      if (selectOpts?.head) {
        return {
          data: null,
          count: null,
          status: 400,
          error: { status: 400, message: "" },
        };
      }
      return {
        data: null,
        count: null,
        error: {
          code: "42703",
          message: `column ${table}.deleted_at does not exist`,
        },
      };
    };

    const run = async (): Promise<any> => {
      const colErr = checkMissingColumn();
      if (colErr) return colErr;

      if (!tables[table]) tables[table] = [];
      const rows = tables[table];

      const matches = (r: Record<string, any>) => preds.every((p) => evalPred(r, p));

      if (op === "select") {
        let out = rows.filter(matches).map((r) => ({ ...r }));
        for (let i = orders.length - 1; i >= 0; i--) {
          const { col, asc } = orders[i];
          out.sort((a, b) => {
            const av = String(a[col] ?? "");
            const bv = String(b[col] ?? "");
            return asc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        const total = out.length;
        if (rangeSpec) out = out.slice(rangeSpec[0], rangeSpec[1] + 1);
        if (limitVal !== null) out = out.slice(0, limitVal);
        if (selectOpts?.head) {
          return { data: null, count: total, error: null };
        }
        if (wantSingle) {
          if (out.length === 0) {
            return { data: null, error: { code: "PGRST116", message: "No rows" } };
          }
          return { data: out[0], error: null };
        }
        if (wantMaybeSingle) {
          return { data: out[0] ?? null, error: null };
        }
        return { data: out, count: selectOpts?.count === "exact" ? total : null, error: null };
      }

      if (op === "update") {
        const updated: any[] = [];
        for (const r of rows) {
          if (matches(r)) {
            Object.assign(r, payload);
            r.updated_at = r.updated_at || new Date().toISOString();
            updated.push({ ...r });
          }
        }
        if (wantSingle) {
          if (updated.length === 0) {
            return { data: null, error: { code: "PGRST116", message: "No rows" } };
          }
          return { data: updated[0], error: null };
        }
        if (wantMaybeSingle) {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      if (op === "delete") {
        const kept: any[] = [];
        const removed: any[] = [];
        for (const r of rows) {
          if (matches(r)) removed.push({ ...r });
          else kept.push(r);
        }
        tables[table] = kept;
        if (wantSingle) {
          return removed.length > 0
            ? { data: removed[0], error: null }
            : { data: null, error: { code: "PGRST116", message: "No rows" } };
        }
        if (wantMaybeSingle) {
          return { data: removed[0] ?? null, error: null };
        }
        return { data: removed, error: null };
      }

      if (op === "upsert") {
        if (partialUnique[table]) {
          // Real PostgreSQL rejects ON CONFLICT (cols) without WHERE deleted_at IS NULL predicate!
          return {
            data: null,
            error: {
              code: "42P10",
              message: "there is no unique or exclusion constraint matching the ON CONFLICT specification",
            },
          };
        }
        const batch = Array.isArray(payload) ? payload : [payload];
        const inserted: any[] = [];
        for (const item of batch) {
          const copy = { id: item.id || `auto-${++autoId}`, deleted_at: null, ...item };
          rows.push(copy);
          inserted.push({ ...copy });
        }
        return { data: inserted, error: null };
      }

      if (op === "insert") {
        const batch = Array.isArray(payload) ? payload : [payload];
        const uniqCols = partialUnique[table];
        const inserted: any[] = [];
        for (const item of batch) {
          if (uniqCols) {
            const conflict = rows.find(
              (r) =>
                (r.deleted_at === null || r.deleted_at === undefined) &&
                uniqCols.every((c) => r[c] === item[c]),
            );
            if (conflict) {
              return {
                data: null,
                error: {
                  code: "23505",
                  message: `duplicate key value violates unique index on ${table}`,
                },
              };
            }
          }
          const copy = {
            id: item.id || `auto-${++autoId}`,
            deleted_at: null,
            updated_at: new Date().toISOString(),
            ...item,
          };
          rows.push(copy);
          inserted.push({ ...copy });
        }
        if (wantSingle) return { data: inserted[0], error: null };
        if (wantMaybeSingle) return { data: inserted[0] ?? null, error: null };
        return { data: inserted, error: null };
      }

      return { data: null, error: null };
    };

    const builder: any = {
      eq(col: string, val: any) {
        if (col === "deleted_at") touchedDeletedAt = true;
        preds.push({ op: "eq", col, val });
        return builder;
      },
      neq(col: string, val: any) {
        if (col === "deleted_at") touchedDeletedAt = true;
        preds.push({ op: "neq", col, val });
        return builder;
      },
      in(col: string, val: any[]) {
        preds.push({ op: "in", col, val });
        return builder;
      },
      is(col: string, val: any) {
        if (col === "deleted_at") touchedDeletedAt = true;
        preds.push({ op: "is", col, val });
        return builder;
      },
      not(col: string, opName: string, val: any) {
        if (col === "deleted_at") touchedDeletedAt = true;
        if (opName === "is") preds.push({ op: "not_is", col, val });
        return builder;
      },
      gte(col: string, val: any) {
        preds.push({ op: "gte", col, val });
        return builder;
      },
      lte(col: string, val: any) {
        preds.push({ op: "lte", col, val });
        return builder;
      },
      gt(col: string, val: any) {
        preds.push({ op: "gt", col, val });
        return builder;
      },
      lt(col: string, val: any) {
        preds.push({ op: "lt", col, val });
        return builder;
      },
      or(expr: string) {
        preds.push({ op: "or_cursor", col: "updated_at", val: expr });
        return builder;
      },
      order(col: string, o?: { ascending?: boolean }) {
        orders.push({ col, asc: o?.ascending !== false });
        return builder;
      },
      range(from: number, to: number) {
        rangeSpec = [from, to];
        return builder;
      },
      limit(n: number) {
        limitVal = n;
        return builder;
      },
      select(cols?: string) {
        if (cols) postSelectCols = cols;
        return builder;
      },
      single() {
        wantSingle = true;
        return builder;
      },
      maybeSingle() {
        wantMaybeSingle = true;
        return builder;
      },
      then(onFulfilled: any, onRejected?: any) {
        return run().then(onFulfilled, onRejected);
      },
    };
    return builder;
  };

  const rawClient = {
    tables,
    from(table: string) {
      return {
        select(cols?: string, sOpts?: { count?: string; head?: boolean }) {
          return makeQuery(table, "select", undefined, sOpts, cols);
        },
        update(payload: any) {
          return makeQuery(table, "update", payload);
        },
        delete() {
          return makeQuery(table, "delete");
        },
        insert(payload: any) {
          return makeQuery(table, "insert", payload);
        },
        upsert(payload: any, uOpts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
          return makeQuery(table, "upsert", payload, undefined, undefined, uOpts);
        },
      };
    },
    rpc: vi.fn(async (fn: string, params: Record<string, any>) => {
      if (opts?.rpcHandler) return opts.rpcHandler(fn, params);
      return { data: null, error: { code: "PGRST202", message: "function not found" } };
    }),
  };

  return { rawClient, client: wrapSupabaseWithSoftDelete(rawClient), tables };
}

describe("FOLLOWUP171C — Core Soft Delete, Delta deleted_ids & Partial Unique Indexes", () => {
  beforeEach(() => {
    seq += 1;
    networkState.connected = true;
    resetSoftDeleteStateForTests();
    installBrowserEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. SQL Migration & Static Delete Audit Contract
  // =========================================================================
  describe("1. SQL migration contract & core delete audit", () => {
    it("adds deleted_at + active/deleted indexes on all 13 core tables, converts 4 natural-key uniques to partial indexes, preserves financial history, and updates aggregate RPCs + BI MVs", () => {
      const sql = readSrc("supabase_followup171c_soft_delete_migration.sql");

      // All 13 core tables present
      for (const tbl of SOFT_DELETE_CORE_TABLES) {
        expect(sql, `Missing core table ${tbl}`).toContain(`'${tbl}'`);
      }

      // Additive deleted_at column + partial indexes
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL");
      expect(sql).toContain("WHERE deleted_at IS NULL");
      expect(sql).toContain("WHERE deleted_at IS NOT NULL");

      // 4 natural-key partial unique indexes with rationale documented before dropping legacy constraints
      expect(sql).toContain("idx_attendance_student_date_active");
      expect(sql).toContain("idx_hifz_logs_student_date_active");
      expect(sql).toContain("idx_exam_results_unique_active");
      expect(sql).toContain("idx_student_fees_unique_active");

      // Issued serial / voucher / financial immutability preserved
      expect(sql).toContain("expenses");
      expect(sql).toContain("fee_payments");

      // Updated RPCs filter deleted_at IS NULL & soft-delete unpaid bills
      for (const fnName of [
        "public.dashboard_attendance_30d_summary",
        "public.dashboard_exam_pass_summary",
        "public.attendance_monthly_summary",
        "public.finance_fee_dashboard_summary",
        "public.finance_dashboard_summary",
        "public.messaging_list_conversations_page",
        "public.messaging_unread_summary",
        "public.hifz_recount",
        "public.hifz_log_activity",
        "public.treasury_cash_rows",
        "public.finance_edit_bills",
        "public.finance_collect_fee",
        "public.write_portal_fee_intent",
        "public.settle_portal_fee_intent",
        "public.biometric_apply_events",
        "public.apply_portal_promotion",
        "public.set_portal_exam_publication",
        "public.round7_set_subject_teacher",
      ]) {
        expect(sql, `Missing updated RPC ${fnName}`).toContain(fnName);
      }

      // finance_edit_bills soft-deletes unpaid bills instead of hard DELETE FROM public.student_fees
      expect(sql).toContain("SET deleted_at = now()");
      expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.student_fees/i);

      // biometric_apply_events uses partial-index ON CONFLICT predicate
      expect(sql).toContain("ON CONFLICT (student_id, date) WHERE deleted_at IS NULL DO NOTHING");

      // BI Materialized Views exclude deleted_at IS NULL
      expect(sql).toContain("mv_bi_boarding_monthly");
      expect(sql).toContain("mv_bi_class_fee_dues");
      expect(sql).toContain("mv_bi_session_exam_results");
      expect(sql).toContain("NOTIFY pgrst, 'reload schema'");
    });

    it("has zero uncommented hard .delete() calls on core tables across app/actions", () => {
      const actionsDir = path.join(ROOT, "app", "actions");
      const files = fs.readdirSync(actionsDir).filter((f) => f.endsWith(".ts"));
      const coreSet = new Set<string>(SOFT_DELETE_CORE_TABLES);
      const violations: string[] = [];

      for (const file of files) {
        const lines = fs.readFileSync(path.join(actionsDir, file), "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (!/\.delete\(\)/.test(lines[i])) continue;
          const prevWindow = lines.slice(Math.max(0, i - 5), i + 1).join("\n");
          const fromMatches = Array.from(
            prevWindow.matchAll(/\.from\(\s*["'`]([a-z_]+)["'`]\s*\)/g),
          );
          const lastMatch = fromMatches[fromMatches.length - 1];
          if (!lastMatch || !coreSet.has(lastMatch[1])) continue;
          if (!prevWindow.includes("HARD DELETE (FOLLOWUP171C)")) {
            violations.push(`${file}:${i + 1} (${lastMatch[1]})`);
          }
        }
      }
      expect(violations).toEqual([]);
    });
  });

  // =========================================================================
  // 2. Fail-Soft Wrapper & Soft-Delete Core Utilities
  // =========================================================================
  describe("2. wrapSupabaseWithSoftDelete, softDeleteRows & pre-migration fail-soft", () => {
    it("filters deleted_at IS NULL on core tables, ignores non-core tables, and bypasses via fromIncludingDeleted", async () => {
      const { client, tables } = createInMemorySupabase({
        students: [
          { id: "s1", madrasa_id: "m1", first_name: "Active", roll_number: "1", deleted_at: null },
          {
            id: "s2",
            madrasa_id: "m1",
            first_name: "Deleted",
            roll_number: "2",
            deleted_at: "2026-12-28T10:00:00.000Z",
          },
        ],
        audit_logs: [
          { id: "a1", madrasa_id: "m1", action: "X", deleted_at: "2026-12-28T00:00:00.000Z" },
        ],
      });

      // Default select excludes soft-deleted student
      const activeRes = await client.from("students").select("*").eq("madrasa_id", "m1");
      expect(activeRes.data.map((r: any) => r.id)).toEqual(["s1"]);

      // Count head query excludes soft-deleted student
      const countRes = await client
        .from("students")
        .select("id", { count: "exact", head: true })
        .eq("madrasa_id", "m1");
      expect(countRes.count).toBe(1);

      // Ordinary update cannot touch soft-deleted student
      await client.from("students").update({ first_name: "Hacked" }).eq("id", "s2");
      expect(tables.students.find((s) => s.id === "s2")?.first_name).toBe("Deleted");

      // fromIncludingDeleted sees both active and soft-deleted rows
      const allRes = await fromIncludingDeleted(client, "students").select("*").eq("madrasa_id", "m1");
      expect(allRes.data.map((r: any) => r.id)).toEqual(["s1", "s2"]);

      // Non-core tables are completely untouched
      const auditRes = await client.from("audit_logs").select("*").eq("madrasa_id", "m1");
      expect(auditRes.data.map((r: any) => r.id)).toEqual(["a1"]);
    });

    it("fails soft pre-migration on 42703 and empty-body HEAD 400 without breaking reads or deletes", async () => {
      const { client, tables } = createInMemorySupabase(
        {
          students: [
            { id: "s1", madrasa_id: "m1", first_name: "PreMig" },
            { id: "s2", madrasa_id: "m1", first_name: "ToRemove" },
          ],
          classes: [{ id: "c1", madrasa_id: "m1", name: "Hifz" }],
        },
        { missingDeletedAtTables: new Set(["students", "classes"]) },
      );

      // HEAD count receives empty-body 400 first -> replays cleanly without deleted_at
      const headRes = await client
        .from("classes")
        .select("id", { count: "exact", head: true })
        .eq("madrasa_id", "m1");
      expect(headRes.error).toBeNull();
      expect(headRes.count).toBe(1);

      // Normal select receives 42703 -> replays cleanly without deleted_at
      const listRes = await client.from("students").select("*").eq("madrasa_id", "m1");
      expect(listRes.error).toBeNull();
      expect(listRes.data.map((r: any) => r.id)).toEqual(["s1", "s2"]);

      // softDeleteRows falls back cleanly to hard delete pre-migration
      const delRes = await softDeleteRows(client, "students", (q) =>
        q.eq("id", "s2").eq("madrasa_id", "m1"),
      );
      expect(delRes.error).toBeNull();
      expect(delRes.mode).toBe("hard_fallback");
      expect(tables.students.map((s) => s.id)).toEqual(["s1"]);
    });
  });

  // =========================================================================
  // 3. Soft-Deleted Rows Excluded from List, Count, Dashboard & Fee Calculations
  // =========================================================================
  describe("3. Soft-deleted rows excluded from list, count, dashboard & fee/due totals", () => {
    it("excludes soft-deleted attendance and exam_results from dashboard summary fallbacks", async () => {
      vi.resetModules();
      const { client } = createInMemorySupabase({
        attendance: [
          {
            id: "att-1",
            madrasa_id: "m1",
            student_id: "s1",
            date: "2026-12-29",
            status: "Present",
            deleted_at: null,
          },
          {
            id: "att-2",
            madrasa_id: "m1",
            student_id: "s2",
            date: "2026-12-29",
            status: "Absent",
            deleted_at: null,
          },
        ],
        exam_results: [
          {
            id: "er-1",
            madrasa_id: "m1",
            exam_id: "ex1",
            student_id: "s1",
            subject_name: "Fiqh",
            marks_obtained: 80,
            total_marks: 100,
            exams: { id: "ex1", title: "Annual Exam", status: "Published" },
            deleted_at: null,
          },
          {
            id: "er-2",
            madrasa_id: "m1",
            exam_id: "ex1",
            student_id: "s2",
            subject_name: "Fiqh",
            marks_obtained: 10,
            total_marks: 100,
            exams: { id: "ex1", title: "Annual Exam", status: "Published" },
            deleted_at: null,
          },
        ],
        exam_subjects: [],
        exam_settings: [],
      });

      vi.doMock("@/lib/structured-config", () => ({
        getStructuredExamGradingConfig: vi.fn(async () => undefined),
      }));

      // Soft-delete the absent attendance row and the failing exam_result row
      await softDeleteRows(client, "attendance", (q) => q.eq("id", "att-2").eq("madrasa_id", "m1"));
      await softDeleteRows(client, "exam_results", (q) => q.eq("id", "er-2").eq("madrasa_id", "m1"));

      const { getDashboardAttendance30dSummary, getDashboardExamPassSummary } = await import(
        "@/lib/dashboard-summaries"
      );

      const attSummary = await getDashboardAttendance30dSummary("m1", "2026-12-29", "2026-11-29", {
        adminClient: client,
        fallbackClient: client,
      });
      expect(attSummary).toEqual({ present: 1, absent: 0, leave: 0, late: 0 });

      const examSummary = await getDashboardExamPassSummary("m1", {
        adminClient: client,
        fallbackClient: client,
        meta: {},
      });
      expect(examSummary).toEqual([{ exam: "Annual Exam", passRate: 100 }]);
    });

    it("excludes soft-deleted student_fees from fee due totals and existence checks while keeping paid bills intact", async () => {
      vi.resetModules();
      const { client } = createInMemorySupabase({
        student_fees: [
          {
            id: "bill-active",
            madrasa_id: "m1",
            session_id: "ses1",
            student_id: "s1",
            fee_type_id: "ft1",
            billing_period: "2026-12",
            amount: 500,
            discount: 0,
            net_amount: 500,
            paid_amount: 200,
            status: "PARTIAL",
            due_date: "2026-12-10",
            deleted_at: null,
          },
          {
            id: "bill-deleted",
            madrasa_id: "m1",
            session_id: "ses1",
            student_id: "s2",
            fee_type_id: "ft1",
            billing_period: "2026-12",
            amount: 900,
            discount: 0,
            net_amount: 900,
            paid_amount: 0,
            status: "UNPAID",
            due_date: "2026-12-10",
            deleted_at: null,
          },
        ],
        fee_payments: [],
        fee_payment_allocations: [],
        fee_types: [
          {
            id: "ft1",
            madrasa_id: "m1",
            name: "Tuition",
            code: "TUITION",
            category: "TUITION",
            is_active: true,
          },
        ],
        fee_structures: [],
        fee_structure_items: [],
        fee_audit_logs: [],
      });

      // Soft-delete s2's unpaid bill
      const del = await softDeleteRows(client, "student_fees", (q) =>
        q.eq("id", "bill-deleted").eq("madrasa_id", "m1"),
      );
      expect(del.mode).toBe("soft");
      expect(del.error).toBeNull();

      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: vi.fn(async () => client),
      }));
      vi.doMock("@/lib/madrasa-store", () => ({
        getMadrasaMetadata: vi.fn(async () => ({})),
        saveMadrasaMetadata: vi.fn(async () => true),
        getMadrasaSecurityConfig: vi.fn(async () => ({})),
      }));
      vi.doMock("@/lib/sessions", () => ({
        getCurrentSession: vi.fn(async () => ({ id: "ses1", name: "2026" })),
        getMadrasaMetadata: vi.fn(async () => ({})),
        saveMadrasaMetadata: vi.fn(async () => true),
      }));

      const { getFeeMetadata, readStudentFeeExistenceCheck } = await import("@/lib/fee-store");
      const feeData = await getFeeMetadata("m1", { slices: ["student_fees"] });
      const activeBills = feeData.student_fees || [];
      expect(activeBills.map((b: any) => b.id)).toEqual(["bill-active"]);
      const totalDue = activeBills.reduce(
        (sum: number, b: any) => sum + Math.max(0, Number(b.net_amount) - Number(b.paid_amount)),
        0,
      );
      expect(totalDue).toBe(300); // s2's 900 soft-deleted bill is NOT counted

      // Student s2 now has no active bills or payments
      const s2Check = await readStudentFeeExistenceCheck("m1", "s2");
      expect(s2Check).toEqual({ hasBills: false, hasPayments: false });

      // Student s1 still has active bill
      const s1Check = await readStudentFeeExistenceCheck("m1", "s1");
      expect(s1Check).toEqual({ hasBills: true, hasPayments: false });
    });
  });

  // =========================================================================
  // 4. Mobile CRUD Soft Delete + Delta Sync `deleted_ids` + Dexie Eviction
  // =========================================================================
  describe("4. Mobile CRUD soft delete, delta sync deleted_ids & Dexie eviction", () => {
    function mockMobileAuthEnv(adminClient: any) {
      vi.doMock("@supabase/supabase-js", () => ({
        createClient: vi.fn(() => ({
          auth: {
            getUser: vi.fn(async () => ({
              data: { user: { id: "u1", email: "admin@test.local" } },
              error: null,
            })),
          },
        })),
      }));
      vi.doMock("@/lib/current-app-session", () => ({
        SessionUnavailableError: class SessionUnavailableError extends Error {},
        authUnavailable: () => false,
        currentAppSession: vi.fn(async () => ({ user_id: "u1", madrasa_id: "m1" })),
      }));
      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: vi.fn(async () => adminClient),
      }));
      vi.doMock("@/lib/permissions-server", () => ({
        assertActiveAccount: vi.fn(async () => ({
          allowed: true,
          context: {
            status: "ACTIVE",
            role: "admin",
            roles: ["admin"],
            summary: { effectivePermissions: ["class.view", "class.manage"], deniedPermissions: [] },
          },
        })),
      }));
      vi.doMock("@/lib/platform-admin-server", () => ({
        checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
      }));
    }

    it("delta GET fails soft pre-migration when deleted_at column does not exist yet (returns deleted_ids: [])", async () => {
      vi.resetModules();

      const { client } = createInMemorySupabase(
        {
          classes: [
            {
              id: "00000000-0000-4000-8000-000000000011",
              madrasa_id: "m1",
              name: "PreMigClass",
              updated_at: "2026-12-29T10:05:00.000Z",
            },
          ],
          users: [
            {
              id: "u1",
              madrasa_id: "m1",
              role: "admin",
              is_platform_admin: false,
            },
          ],
        },
        { missingDeletedAtTables: new Set(["classes"]) },
      );

      mockMobileAuthEnv(client);
      const prevKey = process.env.MOBILE_API_KEY;
      const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      process.env.MOBILE_API_KEY = "k171c";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";

      try {
        const { createMobileTableHandlers } = await import("@/lib/mobile-api");
        const handlers = createMobileTableHandlers({
          table: "classes",
          module: "classes",
          select: "id, madrasa_id, name",
          defaultSort: "name",
        });

        const res = await handlers.GET(
          new NextRequest(
            "https://stage.test/api/mobile/classes?updated_since=2026-12-29T10:00:00.000Z",
            { headers: { "x-api-key": "k171c", authorization: "Bearer test-token" } },
          ),
        );
        const json = await res.json();
        expect(res.status).toBe(200);
        expect(json.data.map((r: any) => r.id)).toEqual([
          "00000000-0000-4000-8000-000000000011",
        ]);
        expect(json.meta.server_time).toBeTruthy();
        expect(json.meta.has_more).toBe(false);
        expect(json.meta.deleted_ids).toEqual([]);
      } finally {
        if (prevKey === undefined) delete process.env.MOBILE_API_KEY;
        else process.env.MOBILE_API_KEY = prevKey;
        if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
        else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
        if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
      }
    });

    it("delta sync returns deleted_ids without leaking deleted PII, advances cursor on 100%-deleted page, and evicts deleted_ids from Dexie while protecting _offlinePending rows", async () => {
      const madrasaId = `m-171c-${seq}`;
      const owner = loginAdmin(madrasaId, "u-admin");
      const db = getOfflineDb(owner);

      // Seed local Dexie with 3 students (s-del will be soft-deleted, s-pending has local edit, s-stay stays)
      await db.students.bulkPut([
        { id: "s-stay", madrasa_id: madrasaId, first_name: "Stay", roll_number: "1" } as any,
        { id: "s-del", madrasa_id: madrasaId, first_name: "ToDelete", roll_number: "2" } as any,
        {
          id: "s-pending",
          madrasa_id: madrasaId,
          first_name: "LocalEdit",
          roll_number: "3",
          _offlinePending: true,
        } as any,
      ]);
      await db.classes.bulkPut([
        { id: "cls-1", madrasa_id: madrasaId, name: "Hifz" } as any,
        { id: "cls-del", madrasa_id: madrasaId, name: "RemovedClass" } as any,
      ]);
      await db.kitabLogs.bulkPut([
        { id: "kl-1", madrasa_id: madrasaId, student_id: "s-stay" } as any,
        { id: "kl-del", madrasa_id: madrasaId, student_id: "s-stay" } as any,
      ]);

      // Seed syncMeta at revision 1 with serverCursor so revision 2 triggers incremental delta pull
      await db.syncMeta.bulkPut([
        {
          entity: "students",
          lastSyncedAt: Date.parse("2026-12-29T10:00:00.000Z"),
          serverCursor: "2026-12-29T10:00:00.000Z",
          revision: 1,
        },
        {
          entity: "classes",
          lastSyncedAt: Date.parse("2026-12-29T10:00:00.000Z"),
          serverCursor: "2026-12-29T10:00:00.000Z",
          revision: 1,
        },
        {
          entity: "kitabLogs",
          lastSyncedAt: Date.parse("2026-12-29T10:00:00.000Z"),
          serverCursor: "2026-12-29T10:00:00.000Z",
          revision: 1,
        },
      ]);

      const fetchMock = vi.fn(async (input: any) => {
        const url = String(input);
        if (url.includes("/api/mobile/sync-manifest")) {
          return new Response(
            JSON.stringify({
              success: true,
              data: {
                students: { revision: 2, last_changed_at: "2026-12-29T10:15:00.000Z" },
                classes: { revision: 2, last_changed_at: "2026-12-29T10:15:00.000Z" },
                kitab_logs: { revision: 2, last_changed_at: "2026-12-29T10:15:00.000Z" },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/mobile/students")) {
          // Page 1: 100%-deleted page with has_more: true + next_cursor
          if (!url.includes("cursor=")) {
            return new Response(
              JSON.stringify({
                success: true,
                data: [],
                meta: {
                  delta: true,
                  server_time: "2026-12-29T10:16:00.000Z",
                  has_more: true,
                  next_cursor: "cursor-page-2",
                  deleted_ids: ["s-del", "s-pending"],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          // Page 2: newly added student
          return new Response(
            JSON.stringify({
              success: true,
              data: [{ id: "s-new", madrasa_id: madrasaId, first_name: "NewBoy", roll_number: "4" }],
              meta: {
                delta: true,
                server_time: "2026-12-29T10:16:01.000Z",
                has_more: false,
                next_cursor: null,
                deleted_ids: [],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/mobile/classes")) {
          return new Response(
            JSON.stringify({
              success: true,
              data: [],
              meta: {
                delta: true,
                server_time: "2026-12-29T10:16:02.000Z",
                has_more: false,
                next_cursor: null,
                deleted_ids: ["cls-del"],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/mobile/kitab")) {
          return new Response(
            JSON.stringify({
              success: true,
              data: [],
              meta: {
                delta: true,
                server_time: "2026-12-29T10:16:03.000Z",
                has_more: false,
                next_cursor: null,
                deleted_ids: ["kl-del"],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      // 1) Pilot: students — evicts s-del, preserves _offlinePending s-pending, adds s-new
      const stuPull = await pullEntityFromServer("students");
      expect(stuPull.map((s) => s.id).sort()).toEqual(["s-new", "s-pending", "s-stay"]);
      expect((await db.students.toArray()).map((s) => s.id).sort()).toEqual([
        "s-new",
        "s-pending",
        "s-stay",
      ]);
      expect((await db.syncMeta.get("students"))?.revision).toBe(2);

      // 2) Pilot: classes — evicts cls-del even with 0 active rows in delta
      const clsPull = await pullEntityFromServer("classes");
      expect(clsPull.map((c) => c.id)).toEqual(["cls-1"]);
      expect((await db.classes.toArray()).map((c) => c.id)).toEqual(["cls-1"]);
      expect((await db.syncMeta.get("classes"))?.revision).toBe(2);

      // 3) Ready path for non-pilot core entity: kitabLogs -> manifest table "kitab_logs"
      expect(resolveManifestTableKey("kitabLogs")).toBe("kitab_logs");
      expect(ENTITY_MANIFEST_TABLE_MAP.hifzLogs).toBe("hifz_logs");
      expect(ENTITY_MANIFEST_TABLE_MAP.examResults).toBe("exam_results");
      const kitabPull = await pullEntityFromServer("kitabLogs", "limit=200", {
        useDeltaSync: true,
      });
      expect(kitabPull.map((k) => k.id)).toEqual(["kl-1"]);
      expect((await db.kitabLogs.toArray()).map((k) => k.id)).toEqual(["kl-1"]);
      expect((await db.syncMeta.get("kitabLogs"))?.revision).toBe(2);

      await db.delete();
    });

    it("createMobileTableHandlers GET delta separates active rows from deleted_ids, advances next_cursor on 100%-deleted page, and DELETE soft-deletes core table", async () => {
      vi.resetModules();

      const { client, tables } = createInMemorySupabase({
        classes: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            madrasa_id: "m1",
            name: "ActiveClass",
            updated_at: "2026-12-29T10:01:00.000Z",
            deleted_at: null,
          },
          {
            id: "00000000-0000-4000-8000-000000000002",
            madrasa_id: "m1",
            name: "SecretRemovedClass",
            updated_at: "2026-12-29T10:02:00.000Z",
            deleted_at: "2026-12-29T10:02:00.000Z",
          },
          {
            id: "00000000-0000-4000-8000-000000000003",
            madrasa_id: "m1",
            name: "SecondRemovedClass",
            updated_at: "2026-12-29T10:03:00.000Z",
            deleted_at: "2026-12-29T10:03:00.000Z",
          },
        ],
        users: [
          {
            id: "u1",
            madrasa_id: "m1",
            role: "admin",
            is_platform_admin: false,
          },
        ],
      });

      mockMobileAuthEnv(client);
      const prevKey = process.env.MOBILE_API_KEY;
      const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      process.env.MOBILE_API_KEY = "k171c";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";

      try {
        const { createMobileTableHandlers, createMobileTableItemHandlers } = await import(
          "@/lib/mobile-api"
        );
        const cfg = {
          table: "classes",
          module: "classes" as const,
          select: "id, madrasa_id, name",
          defaultSort: "name",
        };
        const handlers = createMobileTableHandlers(cfg);
        const itemHandlers = createMobileTableItemHandlers(cfg);

        const headers = {
          authorization: "Bearer test-token",
          "x-api-key": "k171c",
        };

        // 1) Non-delta GET returns ONLY active row
        const listRes = await handlers.GET(
          new NextRequest("https://stage.test/api/mobile/classes", { headers }),
        );
        const listJson = await listRes.json();
        expect(listRes.status).toBe(200);
        expect(listJson.data.map((r: any) => r.id)).toEqual([
          "00000000-0000-4000-8000-000000000001",
        ]);

        // 2) Delta GET with limit=2 splits active data & deleted_ids and advances cursor
        const delta1Res = await handlers.GET(
          new NextRequest(
            "https://stage.test/api/mobile/classes?updated_since=2026-12-29T10:00:00.000Z&limit=2",
            { headers },
          ),
        );
        const delta1 = await delta1Res.json();
        expect(delta1Res.status).toBe(200);
        expect(delta1.data.map((r: any) => r.id)).toEqual([
          "00000000-0000-4000-8000-000000000001",
        ]);
        expect(delta1.meta.deleted_ids).toEqual(["00000000-0000-4000-8000-000000000002"]);
        expect(delta1.meta.has_more).toBe(true);
        expect(delta1.meta.next_cursor).toBeTruthy();
        // No deleted row PII leaked into data
        expect(JSON.stringify(delta1.data)).not.toContain("SecretRemovedClass");

        // 3) Page 2 is 100% deleted -> data is [], deleted_ids has 3rd row, has_more is false
        const delta2Res = await handlers.GET(
          new NextRequest(
            `https://stage.test/api/mobile/classes?updated_since=2026-12-29T10:00:00.000Z&limit=2&cursor=${encodeURIComponent(delta1.meta.next_cursor)}`,
            { headers },
          ),
        );
        const delta2 = await delta2Res.json();
        expect(delta2Res.status).toBe(200);
        expect(delta2.data).toEqual([]);
        expect(delta2.meta.deleted_ids).toEqual(["00000000-0000-4000-8000-000000000003"]);
        expect(delta2.meta.has_more).toBe(false);

        // 4) DELETE performs soft delete (row kept in DB with deleted_at set)
        const delRes = await itemHandlers.DELETE(
          new NextRequest(
            "https://stage.test/api/mobile/classes/00000000-0000-4000-8000-000000000001",
            { method: "DELETE", headers },
          ),
          { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) },
        );
        expect(delRes.status).toBe(200);
        const dbRow = tables.classes.find(
          (c) => c.id === "00000000-0000-4000-8000-000000000001",
        );
        expect(dbRow).toBeTruthy();
        expect(dbRow?.deleted_at).toBeTruthy();

        // 5) GET and PATCH by ID now reject the soft-deleted row with 404
        const getAfter = await itemHandlers.GET(
          new NextRequest(
            "https://stage.test/api/mobile/classes/00000000-0000-4000-8000-000000000001",
            { headers },
          ),
          { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) },
        );
        expect(getAfter.status).toBe(404);

        const patchAfter = await itemHandlers.PATCH(
          new NextRequest(
            "https://stage.test/api/mobile/classes/00000000-0000-4000-8000-000000000001",
            {
              method: "PATCH",
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify({ name: "ReviveAttempt", deleted_at: null }),
            },
          ),
          { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) },
        );
        expect(patchAfter.status).toBe(404);
      } finally {
        if (prevKey === undefined) delete process.env.MOBILE_API_KEY;
        else process.env.MOBILE_API_KEY = prevKey;
        if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
        else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
        if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
      }
    });
  });

  // =========================================================================
  // 5. Partial Unique Index (No Collision After Soft Delete via upsertActiveRows)
  // =========================================================================
  describe("5. Partial unique index — zero conflict on re-create after soft delete", () => {
    it("recovers from Postgres 42P10 and inserts new active attendance & exam_results row after prior row was soft-deleted", async () => {
      const { client, tables } = createInMemorySupabase(
        {
          attendance: [
            {
              id: "att-old",
              madrasa_id: "m1",
              student_id: "s1",
              date: "2026-12-29",
              status: "Absent",
              deleted_at: "2026-12-29T08:00:00.000Z",
            },
          ],
          exam_results: [
            {
              id: "er-old",
              madrasa_id: "m1",
              exam_id: "ex1",
              student_id: "s1",
              subject_name: "Hadith",
              obtained_marks: 40,
              total_marks: 100,
              deleted_at: "2026-12-29T08:00:00.000Z",
            },
          ],
        },
        {
          partialUniqueTables: {
            attendance: ["student_id", "date"],
            exam_results: ["exam_id", "student_id", "subject_name"],
          },
        },
      );

      // Re-record attendance for same (student_id, date) -> succeeds without unique conflict!
      const attRes = await upsertActiveRows(
        client,
        "attendance",
        [
          {
            madrasa_id: "m1",
            student_id: "s1",
            date: "2026-12-29",
            status: "Present",
          },
        ],
        {
          onConflict: "student_id, date",
          conflictColumns: ["student_id", "date"],
          madrasaId: "m1",
        },
      );
      expect(attRes.error).toBeNull();
      const activeAtt = await client
        .from("attendance")
        .select("*")
        .eq("madrasa_id", "m1")
        .eq("student_id", "s1");
      expect(activeAtt.data).toHaveLength(1);
      expect(activeAtt.data[0].status).toBe("Present");
      expect(tables.attendance).toHaveLength(2); // Old soft-deleted row preserved alongside new active row

      // Update active attendance row again -> updates in place instead of duplicating
      const attUpd = await upsertActiveRows(
        client,
        "attendance",
        [
          {
            madrasa_id: "m1",
            student_id: "s1",
            date: "2026-12-29",
            status: "Late",
          },
        ],
        {
          onConflict: "student_id, date",
          conflictColumns: ["student_id", "date"],
          madrasaId: "m1",
        },
      );
      expect(attUpd.error).toBeNull();
      const activeAtt2 = await client.from("attendance").select("*").eq("madrasa_id", "m1");
      expect(activeAtt2.data).toHaveLength(1);
      expect(activeAtt2.data[0].status).toBe("Late");

      // ignoreDuplicates skips already-active row
      const attIgnore = await upsertActiveRows(
        client,
        "attendance",
        [
          {
            madrasa_id: "m1",
            student_id: "s1",
            date: "2026-12-29",
            status: "Holiday",
          },
        ],
        {
          onConflict: "student_id, date",
          conflictColumns: ["student_id", "date"],
          madrasaId: "m1",
          ignoreDuplicates: true,
          select: "id",
        },
      );
      expect(attIgnore.error).toBeNull();
      expect(attIgnore.data).toEqual([]);
      const stillLate = await client.from("attendance").select("*").eq("madrasa_id", "m1");
      expect(stillLate.data[0].status).toBe("Late");

      // Re-record exam_result for same (exam_id, student_id, subject_name) after soft delete
      const examRes = await upsertActiveRows(
        client,
        "exam_results",
        [
          {
            madrasa_id: "m1",
            exam_id: "ex1",
            student_id: "s1",
            subject_name: "Hadith",
            obtained_marks: 92,
            total_marks: 100,
          },
        ],
        {
          onConflict: "exam_id,student_id,subject_name",
          conflictColumns: ["exam_id", "student_id", "subject_name"],
          madrasaId: "m1",
        },
      );
      expect(examRes.error).toBeNull();
      const activeExam = await client.from("exam_results").select("*").eq("madrasa_id", "m1");
      expect(activeExam.data).toHaveLength(1);
      expect(activeExam.data[0].obtained_marks).toBe(92);
    });
  });

  // =========================================================================
  // 6. Issued Serial & Roll Non-Reuse + Restore Path
  // =========================================================================
  describe("6. Issued serial/roll non-reuse & restore paths", () => {
    it("never reuses a soft-deleted student's roll_number or EXP voucher serial, and restores student + archived metadata cleanly", async () => {
      vi.resetModules();

      const { client, tables } = createInMemorySupabase({
        students: [
          {
            id: "stu-1",
            madrasa_id: "m1",
            class_id: "cls-1",
            first_name: "Abdullah",
            last_name: "Hasan",
            roll_number: "1",
            deleted_at: null,
          },
          {
            id: "stu-2",
            madrasa_id: "m1",
            class_id: "cls-1",
            first_name: "Zaid",
            last_name: "Karim",
            roll_number: "2",
            deleted_at: null,
          },
        ],
        classes: [{ id: "cls-1", madrasa_id: "m1", name: "Hifz", deleted_at: null }],
        student_fees: [],
        fee_payments: [],
        expenses: [
          {
            id: "exp-1",
            madrasa_id: "m1",
            voucher_no: "EXP-2612-0005",
            amount: 500,
            deleted_at: "2026-12-28T00:00:00.000Z",
          },
        ],
        bazar_expenses: [],
      });

      const metaStore: Record<string, any> = {
        student_profiles: {
          "stu-2": { student_id: "260002", father_name: "Karim", guardian_phone: "01700000000" },
        },
        enrollments: [{ student_id: "stu-2", class_id: "cls-1" }],
      };

      const adminWithAuth = Object.assign(client, {
        auth: {
          getUser: vi.fn(async () => ({
            data: { user: { id: "u-admin", email: "admin@test.local" } },
            error: null,
          })),
          admin: { deleteUser: vi.fn(async () => ({ error: null })) },
        },
      });

      vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
      vi.doMock("@/lib/supabase/server", () => ({
        createClient: vi.fn(async () => adminWithAuth),
        createAdminClient: vi.fn(async () => adminWithAuth),
        getWebAppSession: vi.fn(async () => ({
          user: { id: "u-admin", email: "admin@test.local" },
          session: { user_id: "u-admin", madrasa_id: "m1" },
        })),
        getAuthUser: vi.fn(async () => ({ id: "u-admin", email: "admin@test.local" })),
      }));
      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: vi.fn(async () => adminWithAuth),
      }));
      const readMeta = vi.fn(async () => structuredClone(metaStore));
      const writeMeta = vi.fn(async (_m: string, next: any) => {
        Object.keys(metaStore).forEach((k) => delete metaStore[k]);
        Object.assign(metaStore, structuredClone(next));
        return true;
      });
      vi.doMock("@/lib/madrasa-store", () => ({
        getMadrasaMetadata: readMeta,
        saveMadrasaMetadata: writeMeta,
        getMadrasaSecurityConfig: vi.fn(async () => ({})),
      }));
      vi.doMock("@/lib/sessions", () => ({
        getMadrasaMetadata: readMeta,
        saveMadrasaMetadata: writeMeta,
        getCurrentSession: vi.fn(async () => ({ id: "ses1", name: "2026" })),
      }));
      vi.doMock("@/lib/action-authorization", async (orig) => {
        const mod = await orig<typeof import("@/lib/action-authorization")>();
        return {
          ...mod,
          writeGuard: vi.fn(async () => ({
            allowed: true,
            madrasaId: "m1",
            userId: "u-admin",
            user: { id: "u-admin", email: "admin@test.local" },
            actorEmail: "admin@test.local",
            logAudit: vi.fn(async () => {}),
          })),
          readGuard: vi.fn(async () => ({
            allowed: true,
            madrasaId: "m1",
            userId: "u-admin",
          })),
        };
      });
      vi.doMock("@/app/actions/activity-logs", () => ({
        recordActivityLog: vi.fn(async () => {}),
      }));
      vi.doMock("@/lib/audit-log", () => ({
        logAuditEvent: vi.fn(async () => {}),
      }));
      vi.doMock("@/lib/fee-store", () => ({
        readStudentFeeExistenceCheck: vi.fn(async () => ({ hasBills: false, hasPayments: false })),
        getFeeMetadata: vi.fn(async () => ({ student_fees: [], fee_payments: [] })),
      }));

      const { deleteStudent, restoreStudent, checkRollAvailability, getNextClassRoll } =
        await import("@/app/actions/students");
      const { nextVoucherNumber } = await import("@/lib/finance/voucher-numbers");

      // 1) Soft-delete stu-2 (roll "2")
      const delRes = await deleteStudent("stu-2");
      expect(delRes).toEqual({ success: true });

      // Row stays in DB with deleted_at set, hidden from default select
      expect(tables.students.find((s) => s.id === "stu-2")?.deleted_at).toBeTruthy();
      const visible = await client.from("students").select("id").eq("madrasa_id", "m1");
      expect(visible.data.map((s: any) => s.id)).toEqual(["stu-1"]);

      // Profile archived into deleted_student_profiles (not lost!)
      expect(metaStore.student_profiles["stu-2"]).toBeUndefined();
      expect(metaStore.deleted_student_profiles["stu-2"]?.student_id).toBe("260002");

      // 2) Issued roll "2" is NEVER reused!
      const rollCheck = await checkRollAvailability("cls-1", "2");
      expect(rollCheck.available).toBe(false);
      const nextRoll = await getNextClassRoll("cls-1");
      expect(nextRoll.nextRoll).toBe("3");

      // 3) Issued EXP voucher serial on soft-deleted expense is NEVER reused!
      const nextExp = await nextVoucherNumber("m1", "2026-12-29", "expense");
      expect(nextExp).toBe("EXP-2612-0006");

      // 4) Restore stu-2 -> deleted_at cleared, archived profile restored, visible again
      const resRes = await restoreStudent("stu-2");
      expect(resRes).toEqual({ success: true });
      expect(tables.students.find((s) => s.id === "stu-2")?.deleted_at).toBeNull();
      expect(metaStore.student_profiles["stu-2"]?.student_id).toBe("260002");
      expect(metaStore.deleted_student_profiles["stu-2"]).toBeUndefined();

      const visibleAfterRestore = await client.from("students").select("id").eq("madrasa_id", "m1");
      expect(visibleAfterRestore.data.map((s: any) => s.id).sort()).toEqual(["stu-1", "stu-2"]);

      // 5) Restore class works via restoreClass
      await softDeleteRows(client, "classes", (q) => q.eq("id", "cls-1").eq("madrasa_id", "m1"));
      expect((await client.from("classes").select("id").eq("madrasa_id", "m1")).data).toEqual([]);
      const { restoreClass } = await import("@/app/actions/classes");
      const clsRestored = await restoreClass("cls-1");
      expect(clsRestored).toEqual({ success: true });
      expect(
        (await client.from("classes").select("id").eq("madrasa_id", "m1")).data.map(
          (c: any) => c.id,
        ),
      ).toEqual(["cls-1"]);
    });
  });
});
