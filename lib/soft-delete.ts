/**
 * FOLLOWUP171C: Soft-delete (`deleted_at`) core utilities & fail-soft Supabase client wrapper.
 *
 * Guarantees:
 * 1. All 13 core tables default-filter `deleted_at IS NULL` on every read/update query
 *    without missing any of the 120+ files or dynamic `.from(table)` helpers.
 * 2. 100% fail-soft before `supabase_followup171c_soft_delete_migration.sql` is applied:
 *    missing `deleted_at` column (`42703` / `PGRST204` / empty-body HEAD 400) automatically
 *    replays cleanly without `deleted_at` and caches per-table for 60s.
 * 3. Explicit opt-out via `fromIncludingDeleted(db, table)` for delta sync (`deleted_ids`),
 *    issued serial/roll non-reuse checks, voucher serial scans, and record restoration.
 * 4. Unified `softDeleteRows`, `restoreSoftDeletedRows`, and `upsertActiveRows` (handles
 *    `42P10` when table `UNIQUE` constraints become partial unique indexes `WHERE deleted_at IS NULL`).
 */

export const SOFT_DELETE_CORE_TABLES = [
  "students",
  "teachers",
  "classes",
  "subjects",
  "attendance",
  "student_fees",
  "expenses",
  "hifz_logs",
  "kitab_logs",
  "notices",
  "exams",
  "exam_results",
  "routines",
] as const;

export type SoftDeleteCoreTable = (typeof SOFT_DELETE_CORE_TABLES)[number];

export const SOFT_DELETE_CORE_TABLE_SET = new Set<string>(SOFT_DELETE_CORE_TABLES);

export function isSoftDeleteCoreTable(table: string): table is SoftDeleteCoreTable {
  return SOFT_DELETE_CORE_TABLE_SET.has(String(table || "").trim());
}

export function isMissingDeletedAtError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || "");
  const msg = String(err?.message || err?.details || "");
  if (/deleted_at/i.test(msg)) {
    return (
      code === "42703" ||
      code === "PGRST204" ||
      /does not exist|could not find|unknown/i.test(msg)
    );
  }
  return false;
}

export function isMissingUpdatedAtError(err: any): boolean {
  if (!err || isMissingDeletedAtError(err)) return false;
  const code = String(err?.code || "");
  const msg = String(err?.message || err?.details || "");
  if (/updated_at/i.test(msg)) {
    return (
      code === "42703" ||
      code === "PGRST204" ||
      /does not exist|could not find|unknown/i.test(msg)
    );
  }
  return code === "42703" || code === "PGRST204";
}

const MISSING_COLUMN_TTL_MS = 60_000;
const missingDeletedAtUntil = new Map<string, number>();
const partialUniqueActiveTables = new Set<string>();

export function isTableMissingDeletedAt(table: string): boolean {
  const until = missingDeletedAtUntil.get(table);
  if (!until) return false;
  if (Date.now() > until) {
    missingDeletedAtUntil.delete(table);
    return false;
  }
  return true;
}

export function markTableMissingDeletedAt(table: string): void {
  missingDeletedAtUntil.set(table, Date.now() + MISSING_COLUMN_TTL_MS);
}

export function resetSoftDeleteStateForTests(): void {
  missingDeletedAtUntil.clear();
  partialUniqueActiveTables.clear();
}

const RAW_SUPABASE_CLIENT = Symbol.for("qawmi.softDelete.rawSupabaseClient");

/**
 * Returns the raw unwrapped `.from(table)` builder, bypassing the automatic
 * `deleted_at IS NULL` filter. Use ONLY when soft-deleted rows MUST be seen:
 * - delta sync tombstones (`deleted_ids`)
 * - issued roll / student_id / voucher serial non-reuse scans
 * - soft-delete / restore operations
 */
export function fromIncludingDeleted<T = any>(client: T, table: string): any {
  const raw = (client as any)?.[RAW_SUPABASE_CLIENT] ?? client;
  return raw.from(table);
}

/**
 * Safe call-site helper for explicitly enforcing `deleted_at IS NULL` on a
 * query builder (including mocked query builders in unit tests that may or may
 * not implement `.is()`).
 */
export function applyActiveFilter<Q>(query: Q): Q {
  if (query && typeof (query as any).is === "function") {
    return (query as any).is("deleted_at", null);
  }
  return query;
}

interface RecordedCall {
  method: string;
  args: any[];
}

function hasExplicitDeletedAtFilter(chain: RecordedCall[]): boolean {
  for (const step of chain) {
    if (
      (step.method === "is" ||
        step.method === "not" ||
        step.method === "filter" ||
        step.method === "eq" ||
        step.method === "neq" ||
        step.method === "gt" ||
        step.method === "gte" ||
        step.method === "lt" ||
        step.method === "lte") &&
      String(step.args[0] || "").trim() === "deleted_at"
    ) {
      return true;
    }
    if (
      step.method === "or" &&
      typeof step.args[0] === "string" &&
      /\bdeleted_at\b/.test(step.args[0])
    ) {
      return true;
    }
  }
  return false;
}

function createReplayableQueryProxy(
  rawClient: any,
  table: SoftDeleteCoreTable,
  rootOp: "select" | "update",
  rootArgs: any[],
): any {
  const chain: RecordedCall[] = [];
  let executionPromise: Promise<any> | null = null;

  const isHeadSelect =
    rootOp === "select" &&
    Boolean(rootArgs[1] && typeof rootArgs[1] === "object" && rootArgs[1].head === true);

  const buildAndRun = async (injectActive: boolean): Promise<any> => {
    let q = rawClient.from(table)[rootOp](...rootArgs);
    if (injectActive && typeof q?.is === "function") {
      q = q.is("deleted_at", null);
    }
    for (const step of chain) {
      if (typeof q?.[step.method] === "function") {
        q = q[step.method](...step.args);
      }
    }
    return await q;
  };

  const execute = (): Promise<any> => {
    if (executionPromise) return executionPromise;
    executionPromise = (async () => {
      const explicit = hasExplicitDeletedAtFilter(chain);
      const shouldInject = !explicit && !isTableMissingDeletedAt(table);
      const first = await buildAndRun(shouldInject);

      if (shouldInject && first?.error) {
        if (isMissingDeletedAtError(first.error)) {
          markTableMissingDeletedAt(table);
          return await buildAndRun(false);
        }
        // PostgREST HEAD requests return HTTP 400 with empty body when `deleted_at` column is absent
        const emptyHead400 =
          isHeadSelect &&
          (first.status === 400 || Number(first.error?.status) === 400) &&
          !String(first.error?.message || "").trim();
        if (emptyHead400) {
          const retry = await buildAndRun(false);
          if (!retry?.error) {
            markTableMissingDeletedAt(table);
            return retry;
          }
        }
      }
      return first;
    })();
    return executionPromise;
  };

  const proxy: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") {
          return (onFulfilled?: any, onRejected?: any) =>
            execute().then(onFulfilled, onRejected);
        }
        if (prop === "catch") {
          return (onRejected?: any) => execute().catch(onRejected);
        }
        if (prop === "finally") {
          return (onFinally?: any) => execute().finally(onFinally);
        }
        if (typeof prop === "symbol") {
          return undefined;
        }
        return (...args: any[]) => {
          chain.push({ method: String(prop), args });
          return proxy;
        };
      },
    },
  );

  return proxy;
}

/**
 * Wraps a Supabase JS client so every `.from(coreTable).select(...)` and
 * `.from(coreTable).update(...)` (except soft-delete/restore payloads touching
 * `deleted_at`) automatically filters `deleted_at IS NULL` with pre-migration
 * fail-soft replay.
 */
export function wrapSupabaseWithSoftDelete<T extends object>(client: T): T {
  if (!client || typeof client !== "object") return client;
  if ((client as any)[RAW_SUPABASE_CLIENT]) return client;

  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === RAW_SUPABASE_CLIENT) return target;
      if (prop === "from") {
        return (table: string) => {
          if (!isSoftDeleteCoreTable(table)) {
            return (target as any).from(table);
          }
          const rawBuilder = (target as any).from(table);
          return new Proxy(rawBuilder, {
            get(bTarget, bProp, bReceiver) {
              if (bProp === "select") {
                return (...args: any[]) =>
                  createReplayableQueryProxy(target, table, "select", args);
              }
              if (bProp === "update") {
                return (...args: any[]) => {
                  const payload = args[0];
                  if (
                    payload &&
                    typeof payload === "object" &&
                    Object.prototype.hasOwnProperty.call(payload, "deleted_at")
                  ) {
                    return bTarget.update(...args);
                  }
                  return createReplayableQueryProxy(target, table, "update", args);
                };
              }
              const val = Reflect.get(bTarget, bProp, bReceiver);
              return typeof val === "function" ? val.bind(bTarget) : val;
            },
          });
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export interface SoftDeleteRowsOptions {
  select?: string;
  single?: boolean;
  maybeSingle?: boolean;
  nowIso?: string;
}

/**
 * Converts a core-table delete into a soft delete (`UPDATE SET deleted_at = now()
 * WHERE ... AND deleted_at IS NULL`), failing soft to hard `.delete()` ONLY if
 * `deleted_at` has not yet been migrated (`42703` / `PGRST204`) or a legacy unit
 * test mock lacks `.update()`.
 */
export async function softDeleteRows(
  db: any,
  table: SoftDeleteCoreTable,
  applyFilters: (query: any) => any,
  options?: SoftDeleteRowsOptions,
): Promise<{ data: any; error: any; mode: "soft" | "hard_fallback" }> {
  const nowIso = options?.nowIso || new Date().toISOString();
  const rawTable = fromIncludingDeleted(db, table);

  const finalize = async (query: any) => {
    let q = query;
    if (options?.select && typeof q?.select === "function") {
      q = q.select(options.select);
    }
    if (options?.single && typeof q?.single === "function") {
      return await q.single();
    }
    if (options?.maybeSingle && typeof q?.maybeSingle === "function") {
      return await q.maybeSingle();
    }
    return await q;
  };

  if (typeof rawTable?.update === "function" && !isTableMissingDeletedAt(table)) {
    let softQuery = applyFilters(rawTable.update({ deleted_at: nowIso }));
    if (typeof softQuery?.is === "function") {
      softQuery = softQuery.is("deleted_at", null);
    }
    const softRes = await finalize(softQuery);
    if (!softRes?.error) {
      return { data: softRes?.data ?? null, error: null, mode: "soft" };
    }
    if (!isMissingDeletedAtError(softRes.error)) {
      return { data: softRes?.data ?? null, error: softRes.error, mode: "soft" };
    }
    markTableMissingDeletedAt(table);
  }

  // Fail-soft fallback before FOLLOWUP171C SQL migration runs (or minimal mock without `.update`)
  const hardQuery = applyFilters(fromIncludingDeleted(db, table).delete());
  const hardRes = await finalize(hardQuery);
  return {
    data: hardRes?.data ?? null,
    error: hardRes?.error ?? null,
    mode: "hard_fallback",
  };
}

export interface RestoreRowsOptions {
  select?: string;
  single?: boolean;
  maybeSingle?: boolean;
}

/**
 * Restores soft-deleted core-table rows (`UPDATE SET deleted_at = NULL WHERE ... AND deleted_at IS NOT NULL`).
 */
export async function restoreSoftDeletedRows(
  db: any,
  table: SoftDeleteCoreTable,
  applyFilters: (query: any) => any,
  options?: RestoreRowsOptions,
): Promise<{ data: any; error: any }> {
  const rawTable = fromIncludingDeleted(db, table);
  let q = applyFilters(rawTable.update({ deleted_at: null }));
  if (typeof q?.not === "function") {
    q = q.not("deleted_at", "is", null);
  }
  if (options?.select && typeof q?.select === "function") {
    q = q.select(options.select);
  }
  if (options?.single && typeof q?.single === "function") {
    return await q.single();
  }
  if (options?.maybeSingle && typeof q?.maybeSingle === "function") {
    return await q.maybeSingle();
  }
  return await q;
}

function isOnConflictPartialIndexError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "42P10" ||
    /no unique or exclusion constraint matching the ON CONFLICT/i.test(msg)
  );
}

/**
 * Upserts rows on a soft-delete core table whose table-level `UNIQUE` constraint
 * has been converted to a partial unique index `WHERE deleted_at IS NULL`.
 *
 * - Pre-migration / unit-test mocks: executes `.upsert(rows, { onConflict, ignoreDuplicates })`.
 * - Post-migration (PostgreSQL `42P10` on partial unique index): automatically switches
 *   to active-row lookup (`deleted_at IS NULL`) + update existing by `id` + insert new
 *   (with single `23505` race retry).
 */
export async function upsertActiveRows(
  db: any,
  table: SoftDeleteCoreTable,
  rows: Array<Record<string, any>>,
  options: {
    onConflict: string;
    conflictColumns: string[];
    madrasaId?: string;
    ignoreDuplicates?: boolean;
    select?: string;
  },
): Promise<{ data?: any; error: any }> {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { data: [], error: null };
  }

  const rawTable = fromIncludingDeleted(db, table);
  if (
    !partialUniqueActiveTables.has(table) &&
    typeof rawTable?.upsert === "function"
  ) {
    const upsertOpts: Record<string, any> = { onConflict: options.onConflict };
    if (options.ignoreDuplicates) upsertOpts.ignoreDuplicates = true;
    let q = rawTable.upsert(rows, upsertOpts);
    if (options.select && typeof q?.select === "function") {
      q = q.select(options.select);
    }
    const res = await q;
    if (!res?.error) {
      return { data: res?.data, error: null };
    }
    if (!isOnConflictPartialIndexError(res.error)) {
      return { data: res?.data, error: res.error };
    }
    partialUniqueActiveTables.add(table);
  }

  const runMerge = async (attempt: number): Promise<{ data?: any; error: any }> => {
    const cols = options.conflictColumns;
    const selectCols = Array.from(new Set(["id", ...cols])).join(", ");

    // Deduplicate incoming batch by conflict key (last wins, matching Postgres upsert)
    const keyOf = (row: Record<string, any>) =>
      cols.map((c) => String(row[c] ?? "")).join("\u0000");

    const dedupMap = new Map<string, Record<string, any>>();
    for (const row of rows) {
      const k = keyOf(row);
      if (options.ignoreDuplicates && dedupMap.has(k)) continue;
      dedupMap.set(k, row);
    }
    const dedupRows = Array.from(dedupMap.values());

    // Fetch currently active rows covering all incoming conflict keys
    let lookupQuery = fromIncludingDeleted(db, table).select(selectCols);
    if (typeof lookupQuery?.is === "function") {
      lookupQuery = lookupQuery.is("deleted_at", null);
    }
    if (options.madrasaId) {
      lookupQuery = lookupQuery.eq("madrasa_id", options.madrasaId);
    }
    for (const col of cols) {
      const uniqueVals = Array.from(
        new Set(dedupRows.map((r) => r[col]).filter((v) => v !== undefined && v !== null)),
      );
      if (uniqueVals.length === 1) {
        lookupQuery = lookupQuery.eq(col, uniqueVals[0]);
      } else if (uniqueVals.length > 1) {
        lookupQuery = lookupQuery.in(col, uniqueVals);
      }
    }

    const { data: existingRows, error: lookupErr } = await lookupQuery;
    if (lookupErr) {
      return { error: lookupErr };
    }

    const existingByKey = new Map<string, any>();
    for (const ex of existingRows || []) {
      existingByKey.set(keyOf(ex), ex);
    }

    const toInsert: Array<Record<string, any>> = [];
    const toUpdate: Array<{ id: string; payload: Record<string, any> }> = [];

    for (const row of dedupRows) {
      const ex = existingByKey.get(keyOf(row));
      if (ex?.id) {
        if (!options.ignoreDuplicates) {
          const patch = { ...row };
          delete patch.id;
          toUpdate.push({ id: String(ex.id), payload: patch });
        }
      } else {
        toInsert.push(row);
      }
    }

    const UPDATE_CHUNK_SIZE = 25;
    for (let i = 0; i < toUpdate.length; i += UPDATE_CHUNK_SIZE) {
      const slice = toUpdate.slice(i, i + UPDATE_CHUNK_SIZE);
      const results = await Promise.all(
        slice.map((item) => {
          let updQ = fromIncludingDeleted(db, table)
            .update(item.payload)
            .eq("id", item.id);
          if (options.madrasaId) {
            updQ = updQ.eq("madrasa_id", options.madrasaId);
          }
          if (typeof updQ?.is === "function") {
            updQ = updQ.is("deleted_at", null);
          }
          return updQ;
        }),
      );
      const failed = results.find((r: any) => r?.error);
      if (failed?.error) return { error: failed.error };
    }

    let insertedData: any[] = [];
    if (toInsert.length > 0) {
      let insQ = fromIncludingDeleted(db, table).insert(toInsert);
      if (options.select && typeof insQ?.select === "function") {
        insQ = insQ.select(options.select);
      }
      const { data: insRows, error: insErr } = await insQ;
      if (insErr) {
        if (String(insErr?.code || "") === "23505" && attempt === 0) {
          return runMerge(1);
        }
        return { error: insErr };
      }
      insertedData = Array.isArray(insRows) ? insRows : toInsert;
    }

    return {
      data: options.ignoreDuplicates ? insertedData : dedupRows,
      error: null,
    };
  };

  return runMerge(0);
}
