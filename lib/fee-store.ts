import { cache } from "react";
import { mergeWaivers, receiptAllocations } from "./portal/ledger";
// Server-only persistence; not a callable Next.js Server Action. Payment callbacks already validate their transaction/tenant.
import { createAdminClient } from "./supabase/admin";
import { getRequestJsonStoreRevision } from "./madrasa-store";
import {
  getMadrasaMetadata,
  invalidateMadrasaMetadataCache,
  saveMadrasaMetadata,
} from "./sessions";
import { getDhakaYear, toDhakaDateString } from "./date-utils";
import {
  DEFAULT_FEE_TYPES,
  SYSTEM_FEE_TYPE_IDS,
  buildFeeTypeMirrorRows,
  mergeFeeTypesWithOverrides,
  type FeeStructure,
  type FeePayment,
  type FeeType,
  type FeeAuditLog,
  type StudentFee,
  type MadrasaFeeData,
} from "./fee-management";
import { usesVirtualDefaults } from "./fund-utils";
import { rows } from "./portal/queries";

const getRequestFeeStoreCache = cache(
  () => new Map<string, Promise<MadrasaFeeData>>(),
);
const getRequestFeeStoreRevisionMap = cache(() => new Map<string, number>());

function cloneFeeData(data: MadrasaFeeData): MadrasaFeeData {
  try {
    return structuredClone(data);
  } catch {
    return JSON.parse(JSON.stringify(data));
  }
}

function invalidateRequestFeeStoreCache(madrasaId: string): void {
  if (!madrasaId) return;
  try {
    const revMap = getRequestFeeStoreRevisionMap();
    revMap.set(madrasaId, (revMap.get(madrasaId) || 0) + 1);
    const cacheMap = getRequestFeeStoreCache();
    for (const k of Array.from(cacheMap.keys())) {
      if (k.startsWith(`${madrasaId}:`)) {
        cacheMap.delete(k);
      }
    }
  } catch {
    // Ignore outside React request context
  }
}

export function invalidateFeeStoreCache(madrasaId: string): void {
  if (!madrasaId) return;
  invalidateRequestFeeStoreCache(madrasaId);
  invalidateMadrasaMetadataCache?.(madrasaId);
}

/**
 * Pure merge helper (FOLLOWUP140): combines relational SQL rows with legacy metadata rows,
 * deduplicated strictly by `id`.
 * - When the same `id` exists in both stores, the relational row ALWAYS wins.
 * - Metadata-only rows whose `id` is in `tombstonedIds` (explicitly deleted on a mixed tenant)
 *   are excluded so deleted bills/structures can never resurrect.
 * - Never double-counts any record.
 */
export function mergeFeeRecordsById<T extends { id?: string | null }>(
  relational: T[],
  metadata: T[],
  tombstonedIds?: ReadonlySet<string>,
): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];

  for (const row of relational || []) {
    const id = String(row?.id || "").trim();
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    merged.push(row);
  }

  for (const row of metadata || []) {
    const id = String(row?.id || "").trim();
    if (!id) continue;
    if (seen.has(id)) continue;
    if (tombstonedIds?.has(id)) continue;
    seen.add(id);
    merged.push(row);
  }

  return merged;
}

function normalizeStudentFeeRow(sf: any): StudentFee {
  return {
    ...sf,
    base_amount: Number(sf?.base_amount) || 0,
    discount_amount: Number(sf?.discount_amount) || 0,
    fine_amount: Number(sf?.fine_amount) || 0,
    payable_amount: Number(sf?.payable_amount) || 0,
    paid_amount: Number(sf?.paid_amount) || 0,
    due_amount: Number(sf?.due_amount) || 0,
  };
}

function normalizeFeeStructureRow(fs: any): FeeStructure {
  const rawItems = Array.isArray(fs?.fee_structure_items)
    ? fs.fee_structure_items
    : Array.isArray(fs?.items)
      ? fs.items
      : [];
  return {
    id: fs.id,
    madrasa_id: fs.madrasa_id,
    session_id: fs.session_id,
    class_id: fs.class_id,
    class_name: fs.class_name,
    student_category: fs.student_category,
    name: fs.name,
    items: rawItems.map((item: any) => ({
      fee_type_id: item.fee_type_id,
      fee_type_name: item.fee_type_name,
      amount: Number(item.amount) || 0,
      frequency: item.frequency,
    })),
    total_monthly_amount: Number(fs?.total_monthly_amount) || 0,
    total_onetime_amount: Number(fs?.total_onetime_amount) || 0,
    created_at: fs?.created_at,
    updated_at: fs?.updated_at,
  };
}

function normalizeFeePaymentRow(p: any): FeePayment {
  const allocations =
    Array.isArray(p?.fee_payment_allocations)
      ? receiptAllocations(p)
      : Array.isArray(p?.allocations)
        ? p.allocations
        : receiptAllocations(p);
  return {
    id: p.id,
    receipt_no: p.receipt_no,
    db_fee_id: p.db_fee_id,
    madrasa_id: p.madrasa_id,
    session_id: p.session_id,
    student_id: p.student_id,
    student_name: p.student_name,
    student_roll: p.student_roll,
    class_name: p.class_name,
    fund_id: p.fund_id || undefined,
    fund_name: p.fund_name || undefined,
    total_amount_received: Number(p?.total_amount_received) || 0,
    payment_date: p.payment_date,
    payment_method: p.payment_method,
    transaction_ref: p.transaction_ref,
    allocations,
    discount_total: Number(p?.discount_total) || 0,
    fine_total: Number(p?.fine_total) || 0,
    advance_amount: Number(p?.advance_amount) || 0,
    collector_name: p.collector_name,
    notes: p.notes,
    status: p.status,
    cancellation_reason:
      p.cancellation_reason || p.reversal_reason || undefined,
    reversal_reason: p.reversal_reason || undefined,
    reversed_at: p.reversed_at ? String(p.reversed_at) : undefined,
    reversed_by: p.reversed_by || undefined,
    voided_at: p.voided_at ? String(p.voided_at) : undefined,
    voided_by: p.voided_by || undefined,
    idempotency_key: p.idempotency_key || undefined,
    created_at: p.created_at,
  };
}

function readMetaTombstoneSet(meta: any, key: string): Set<string> {
  const raw = meta?.[key];
  if (!Array.isArray(raw)) return new Set<string>();
  return new Set(raw.map((id) => String(id || "").trim()).filter(Boolean));
}

function computeMaxReceiptCounter(payments: FeePayment[]): number {
  let receiptCounter = 0;
  for (const p of payments) {
    if (p?.receipt_no) {
      const parts = String(p.receipt_no).split("-");
      const n = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(n) && n > receiptCounter) {
        receiptCounter = n;
      }
    }
  }
  return receiptCounter;
}

/**
 * Fetch fee data directly from relational PostgreSQL tables
 * merged with any legacy JSON metadata records (deduplicated by id; relational wins).
 * Deduplicated per request (keyed by tenant + write revision) with cloned snapshots.
 */
export async function getFeeMetadata(
  madrasaId: string,
): Promise<MadrasaFeeData> {
  if (!madrasaId) {
    return fetchFeeMetadataUncached(madrasaId);
  }
  let cacheMap: Map<string, Promise<MadrasaFeeData>> | null = null;
  let cacheKey = "";
  try {
    cacheMap = getRequestFeeStoreCache();
    const metaRev = getRequestJsonStoreRevision(madrasaId, "meta");
    const feeRev = getRequestFeeStoreRevisionMap().get(madrasaId) || 0;
    cacheKey = `${madrasaId}:${metaRev}:${feeRev}`;
    const existing = cacheMap.get(cacheKey);
    if (existing) {
      return cloneFeeData(await existing);
    }
  } catch {
    cacheMap = null;
  }

  const pending = fetchFeeMetadataUncached(madrasaId).catch((err) => {
    if (cacheMap && cacheKey) cacheMap.delete(cacheKey);
    throw err;
  });
  if (cacheMap && cacheKey) {
    cacheMap.set(cacheKey, pending);
  }
  return cloneFeeData(await pending);
}

async function fetchFeeMetadataUncached(
  madrasaId: string,
): Promise<MadrasaFeeData> {
  try {
    const adminClient = await createAdminClient();

    // 1. Fire metadata + waiver reads concurrently with the 5 relational table reads
    const metaPromise = getMadrasaMetadata(madrasaId, true);
    const metaCatchGuard = metaPromise.catch(() => null);
    const waiversPromise = rows(
      () =>
        adminClient
          .from("fee_discount_waivers")
          .select("*")
          .eq("madrasa_id", madrasaId),
      true,
    );
    const waiversCatchGuard = waiversPromise.catch(() => []);

    const [ftRes, fsRes, sfRes, fpRes, alRes] = await Promise.all([
      rows(()=>adminClient.from('fee_types').select('*').eq('madrasa_id',madrasaId).order('created_at'),true).then(data=>({data})),
      rows(()=>adminClient.from('fee_structures').select('*, fee_structure_items(*)').eq('madrasa_id',madrasaId),true).then(data=>({data})),
      rows(
        () =>
          adminClient
            .from("student_fees")
            .select("*")
            .eq("madrasa_id", madrasaId)
            .order("created_at", { ascending: false }),
        true,
      ).then((data) => ({ data })),
      rows(
        () =>
          adminClient
            .from("fee_payments")
            .select("*, fee_payment_allocations(*)")
            .eq("madrasa_id", madrasaId)
            .order("created_at", { ascending: false }),
        true,
      ).then((data) => ({ data })),
      adminClient
        .from("fee_audit_logs")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);

    if (alRes.error && !['42P01','PGRST205'].includes(alRes.error.code)) {
      await Promise.all([metaCatchGuard, waiversCatchGuard]);
      throw new Error(alRes.error.message);
    }
    const feeStructures: FeeStructure[] = (fsRes.data || []).map((fs: any) =>
      normalizeFeeStructureRow(fs),
    );

    const payments: FeePayment[] = (fpRes.data || []).map((p: any) =>
      normalizeFeePaymentRow(p),
    );

    const studentFees: StudentFee[] = (sfRes.data || []).map((sf: any) =>
      normalizeStudentFeeRow(sf),
    );

    const sqlFeeTypes: FeeType[] = (ftRes.data || []).map((ft: any) => ({
      ...ft,
      default_amount: Number(ft.default_amount) || 0,
    }));

    const auditLogs: FeeAuditLog[] = (alRes.data || []).map((al: any) => ({
      ...al,
    }));

    const [meta, rawWaivers] = await Promise.all([metaPromise, waiversPromise]);
    const discounts = mergeWaivers(meta.discounts, rawWaivers);
    const includeVirtual = usesVirtualDefaults(meta);
    const overrides = (meta as any)?.fee_type_overrides || null;

    const deletedMetaBillIds = readMetaTombstoneSet(
      meta,
      "deleted_meta_student_fee_ids",
    );
    const deletedMetaStructureIds = readMetaTombstoneSet(
      meta,
      "deleted_meta_fee_structure_ids",
    );

    // FOLLOWUP140: Always merge relational rows and metadata rows deduplicated by `id`
    // (relational wins on same id, tombstoned deleted metadata rows excluded).
    // Never discard metadata bills/payments/structures simply because relational rows exist.
    const metaStudentFees: StudentFee[] = Array.isArray(meta.student_fees)
      ? meta.student_fees.map((sf: any) => normalizeStudentFeeRow(sf))
      : [];
    const metaPayments: FeePayment[] = Array.isArray(meta.payments)
      ? meta.payments.map((p: any) => normalizeFeePaymentRow(p))
      : [];
    const metaFeeStructures: FeeStructure[] = Array.isArray(meta.fee_structures)
      ? meta.fee_structures.map((fs: any) => normalizeFeeStructureRow(fs))
      : [];
    const metaFeeTypes: FeeType[] = Array.isArray(meta.fee_types)
      ? meta.fee_types.map((ft: any) => ({
          ...ft,
          default_amount: Number(ft?.default_amount) || 0,
        }))
      : [];
    const metaAuditLogs: FeeAuditLog[] = Array.isArray(meta.audit_logs)
      ? meta.audit_logs
      : [];

    const mergedStudentFees = mergeFeeRecordsById(
      studentFees,
      metaStudentFees,
      deletedMetaBillIds,
    );
    const mergedPayments = mergeFeeRecordsById(payments, metaPayments);
    const mergedFeeStructures = mergeFeeRecordsById(
      feeStructures,
      metaFeeStructures,
      deletedMetaStructureIds,
    );
    const mergedBaseFeeTypes = mergeFeeRecordsById(sqlFeeTypes, metaFeeTypes);
    const mergedFeeTypes = mergeFeeTypesWithOverrides({
      baseFeeTypes: mergedBaseFeeTypes,
      overrides,
      includeVirtualDefaults: includeVirtual,
    });
    const mergedAuditLogs = mergeFeeRecordsById(auditLogs, metaAuditLogs);
    const receiptCounter = Math.max(
      Number(meta.receipt_counter || 0),
      computeMaxReceiptCounter(mergedPayments),
    );

    return {
      fee_types: mergedFeeTypes,
      fee_structures: mergedFeeStructures,
      student_fees: mergedStudentFees,
      payments: mergedPayments,
      discounts,
      audit_logs: mergedAuditLogs,
      receipt_counter: receiptCounter,
      student_profiles: meta.student_profiles || {},
    };
  } catch (err) {
    throw err;
  }
}

/** Generate a minimal set of create/update/delete operations; never upsert unrelated receipts or dues. */
function changes<T extends {id:string}>(before:T[],after:T[]) {
  const old=new Map(before.map(r=>[r.id,r])),next=new Map(after.map(r=>[r.id,r]));
  if (old.size!==before.length || next.size!==after.length) throw new Error('খাতার আইডি একাধিকবার আছে।');
  return [...new Set([...old.keys(),...next.keys()])].filter(id=>JSON.stringify(old.get(id))!==JSON.stringify(next.get(id))).map(id=>({id,before:old.get(id)??null,after:next.get(id)??null}));
}
/**
 * Safely mirrors a tenant's fee types into `public.fee_types` without ever
 * overwriting or claiming a row owned by another tenant (PK is `id` alone).
 */
export async function mirrorFeeTypesToSql(
  db: any,
  madrasaId: string,
  feeTypes: FeeType[],
): Promise<void> {
  if (!madrasaId || !Array.isArray(feeTypes) || feeTypes.length === 0) return;
  try {
    const ids = Array.from(
      new Set(feeTypes.map((ft) => String(ft?.id || "").trim()).filter(Boolean)),
    );
    if (ids.length === 0) return;

    const { data: existing, error: selErr } = await db
      .from("fee_types")
      .select("id, madrasa_id")
      .in("id", ids);

    if (selErr) return;

    const existingOwnersById = new Map<string, string | null>();
    for (const row of (existing || []) as Array<{ id?: string; madrasa_id?: string | null }>) {
      if (row?.id) {
        existingOwnersById.set(String(row.id), row.madrasa_id ? String(row.madrasa_id) : null);
      }
    }

    const { rowsToUpsert } = buildFeeTypeMirrorRows({
      madrasaId,
      feeTypes,
      existingOwnersById,
    });

    if (rowsToUpsert.length > 0) {
      await db.from("fee_types").upsert(rowsToUpsert, { onConflict: "id" });
    }
  } catch {
    // Best-effort mirror so callers/tests without public.fee_types are unaffected
  }
}

async function isTenantRelationalFeeBook(db: any, tenant: string): Promise<boolean> {
  if (!db || typeof db.from !== "function" || !tenant) return false;
  try {
    const [sfRes, fpRes, fsRes] = await Promise.all([
      db.from("student_fees").select("id").eq("madrasa_id", tenant).limit(1),
      db.from("fee_payments").select("id").eq("madrasa_id", tenant).limit(1),
      db.from("fee_structures").select("id").eq("madrasa_id", tenant).limit(1),
    ]);
    return Boolean(
      (Array.isArray(sfRes?.data) && sfRes.data.length > 0) ||
        (Array.isArray(fpRes?.data) && fpRes.data.length > 0) ||
        (Array.isArray(fsRes?.data) && fsRes.data.length > 0),
    );
  } catch {
    return false;
  }
}

/**
 * Promotes metadata-sourced `student_fees` bills into relational `public.student_fees`
 * right before a relational-mode RPC (`finance_edit_bills` or `finance_collect_fee`)
 * runs on a mixed tenant, so the RPC finds & locks the row atomically with full guards
 * and the updated relational row permanently shadows the old metadata copy on read.
 * No-op on pure-metadata tenants or when the bills already exist in `public.student_fees`.
 */
export async function promoteMetadataBillsForRelationalWrite(
  tenant: string,
  bills: StudentFee[],
  dbClient?: any,
): Promise<{ promotedIds: string[]; updatedAtById: Map<string, string> }> {
  const promotedIds: string[] = [];
  const updatedAtById = new Map<string, string>();
  if (!tenant || !Array.isArray(bills) || bills.length === 0) {
    return { promotedIds, updatedAtById };
  }
  const db = dbClient || (await createAdminClient());
  if (!db || typeof db.from !== "function") {
    return { promotedIds, updatedAtById };
  }

  const candidateBills = bills.filter(
    (b) =>
      b &&
      String(b.id || "").trim() &&
      (!b.madrasa_id || String(b.madrasa_id) === String(tenant)),
  );
  if (candidateBills.length === 0) {
    return { promotedIds, updatedAtById };
  }

  const ids = Array.from(new Set(candidateBills.map((b) => String(b.id))));
  let existingIds = new Set<string>();
  try {
    const { data: existingRows, error } = await db
      .from("student_fees")
      .select("id")
      .eq("madrasa_id", tenant)
      .in("id", ids);
    if (error) return { promotedIds, updatedAtById };
    existingIds = new Set(
      (existingRows || []).map((r: any) => String(r?.id || "")).filter(Boolean),
    );
  } catch {
    return { promotedIds, updatedAtById };
  }

  const missingBills = candidateBills.filter((b) => !existingIds.has(String(b.id)));
  if (missingBills.length === 0) {
    return { promotedIds, updatedAtById };
  }

  if (existingIds.size === 0) {
    const relational = await isTenantRelationalFeeBook(db, tenant);
    if (!relational) {
      return { promotedIds, updatedAtById };
    }
  }

  // Ensure FK parent fee_types exist before promoting metadata bills into student_fees
  try {
    const meta = await getMadrasaMetadata(tenant).catch(() => ({} as Record<string, any>));
    const neededTypeIds = new Set(
      missingBills.map((b) => String(b.fee_type_id || "").trim()).filter(Boolean),
    );
    const metaTypes: FeeType[] = Array.isArray(meta?.fee_types) ? meta.fee_types : [];
    const candidateTypes: FeeType[] = [
      ...metaTypes,
      ...DEFAULT_FEE_TYPES.filter((d) => neededTypeIds.has(d.id)),
    ].filter((ft) => neededTypeIds.has(ft.id));
    if (candidateTypes.length > 0) {
      await mirrorFeeTypesToSql(db, tenant, candidateTypes);
    }
  } catch {
    // Best-effort FK pre-sync
  }

  const rowsToInsert = missingBills.map((b) => {
    const nowIso = new Date().toISOString();
    const row: Record<string, any> = {
      id: String(b.id),
      madrasa_id: tenant,
      session_id: String(b.session_id || "default"),
      student_id: String(b.student_id),
      student_name: b.student_name ?? null,
      student_roll: b.student_roll ?? null,
      class_id: b.class_id ?? null,
      class_name: b.class_name ?? null,
      fee_type_id: String(b.fee_type_id),
      fee_type_name: String(b.fee_type_name || "ফি"),
      billing_period: String(b.billing_period || ""),
      month_name: b.month_name ?? null,
      year: b.year ?? null,
      due_date: b.due_date ? String(b.due_date) : null,
      base_amount: Number(b.base_amount) || 0,
      discount_amount: Number(b.discount_amount) || 0,
      discount_reason: b.discount_reason ?? null,
      fine_amount: Number(b.fine_amount) || 0,
      fine_reason: b.fine_reason ?? null,
      payable_amount: Number(b.payable_amount) || 0,
      paid_amount: Number(b.paid_amount) || 0,
      due_amount: Number(b.due_amount) || 0,
      status: String(b.status || "UNPAID"),
      created_at: b.created_at || nowIso,
      updated_at: b.updated_at || b.created_at || nowIso,
    };
    if (b.fund_id !== undefined) row.fund_id = b.fund_id;
    if (b.fund_name !== undefined) row.fund_name = b.fund_name;
    return row;
  });

  try {
    const insertBuilder = db.from("student_fees").insert(rowsToInsert);
    const res =
      typeof insertBuilder?.select === "function"
        ? await insertBuilder.select("id, updated_at")
        : await insertBuilder;
    if (res?.error) {
      throw new Error(res.error.message || "মেটাডেটা বিল সিঙ্ক করা যায়নি।");
    }
    for (const r of rowsToInsert) {
      promotedIds.push(String(r.id));
      updatedAtById.set(String(r.id), String(r.updated_at));
    }
    if (Array.isArray(res?.data)) {
      for (const inserted of res.data) {
        if (inserted?.id && inserted?.updated_at) {
          updatedAtById.set(String(inserted.id), String(inserted.updated_at));
        }
      }
    }
  } catch (err) {
    throw err;
  }

  return { promotedIds, updatedAtById };
}

export async function rollbackPromotedMetadataBills(
  tenant: string,
  promotedIds: string[],
  dbClient?: any,
): Promise<void> {
  if (!tenant || !Array.isArray(promotedIds) || promotedIds.length === 0) return;
  try {
    const db = dbClient || (await createAdminClient());
    if (!db || typeof db.from !== "function") return;
    await db
      .from("student_fees")
      .delete()
      .eq("madrasa_id", tenant)
      .in("id", promotedIds);
  } catch {
    // Best-effort rollback of unreferenced promoted rows
  }
}

async function persistDeletedMetaRecordIdsIfInMetadata(
  tenant: string,
  sourceKey: "student_fees" | "fee_structures",
  metaKey: "deleted_meta_student_fee_ids" | "deleted_meta_fee_structure_ids",
  candidateIds: string[],
  guaranteedIds: string[] = [],
): Promise<boolean> {
  const cleanCandidates = Array.from(
    new Set(candidateIds.map((id) => String(id || "").trim()).filter(Boolean)),
  );
  if (!tenant || cleanCandidates.length === 0) return true;

  const meta = await getMadrasaMetadata(tenant, true).catch(() => null);
  if (!meta) return false;

  const metaSourceIds = new Set(
    (Array.isArray((meta as any)[sourceKey]) ? (meta as any)[sourceKey] : [])
      .map((r: any) => String(r?.id || "").trim())
      .filter(Boolean),
  );
  const guaranteedSet = new Set(
    guaranteedIds.map((id) => String(id || "").trim()).filter(Boolean),
  );

  const idsToAdd = cleanCandidates.filter(
    (id) => metaSourceIds.has(id) || guaranteedSet.has(id),
  );
  if (idsToAdd.length === 0) return true;

  const existing = readMetaTombstoneSet(meta, metaKey);
  let changed = false;
  for (const id of idsToAdd) {
    if (!existing.has(id)) {
      existing.add(id);
      changed = true;
    }
  }
  if (!changed) return true;
  return saveMadrasaMetadata(tenant, {
    ...meta,
    [metaKey]: Array.from(existing),
  } as any);
}

export async function recordDeletedMetadataBillIds(
  tenant: string,
  deletedIds: string[],
  promotedIds: string[] = [],
): Promise<boolean> {
  return persistDeletedMetaRecordIdsIfInMetadata(
    tenant,
    "student_fees",
    "deleted_meta_student_fee_ids",
    deletedIds,
    promotedIds,
  );
}

async function rollbackPromotedMetadataStructures(
  tenant: string,
  promotedIds: string[],
  db: any,
): Promise<void> {
  if (!tenant || !Array.isArray(promotedIds) || promotedIds.length === 0) return;
  try {
    if (!db || typeof db.from !== "function") return;
    await db
      .from("fee_structures")
      .delete()
      .eq("madrasa_id", tenant)
      .in("id", promotedIds);
  } catch {
    // Best-effort rollback of unreferenced promoted rows
  }
}

async function promoteMetadataStructuresForRelationalWrite(
  tenant: string,
  structures: FeeStructure[],
  db: any,
): Promise<{ promotedIds: string[]; updatedAtById: Map<string, string> }> {
  const promotedIds: string[] = [];
  const updatedAtById = new Map<string, string>();
  if (!tenant || !Array.isArray(structures) || structures.length === 0) {
    return { promotedIds, updatedAtById };
  }
  if (!db || typeof db.from !== "function") {
    return { promotedIds, updatedAtById };
  }
  const relational = await isTenantRelationalFeeBook(db, tenant);
  if (!relational) {
    return { promotedIds, updatedAtById };
  }

  const candidates = structures.filter(
    (s) =>
      s &&
      String(s.id || "").trim() &&
      (!s.madrasa_id || String(s.madrasa_id) === String(tenant)),
  );
  if (candidates.length === 0) return { promotedIds, updatedAtById };

  const ids = Array.from(new Set(candidates.map((s) => String(s.id))));
  let existingIds = new Set<string>();
  try {
    const { data: existingRows, error } = await db
      .from("fee_structures")
      .select("id")
      .eq("madrasa_id", tenant)
      .in("id", ids);
    if (error) return { promotedIds, updatedAtById };
    existingIds = new Set(
      (existingRows || []).map((r: any) => String(r?.id || "")).filter(Boolean),
    );
  } catch {
    return { promotedIds, updatedAtById };
  }

  const missing = candidates.filter((s) => !existingIds.has(String(s.id)));
  if (missing.length === 0) return { promotedIds, updatedAtById };

  const rowsToInsert = missing.map((s) => {
    const nowIso = new Date().toISOString();
    return {
      id: String(s.id),
      madrasa_id: tenant,
      session_id: String(s.session_id || "default"),
      class_id: String(s.class_id || "ALL"),
      class_name: s.class_name ?? null,
      student_category: s.student_category || "ALL",
      name: s.name || "ফি কাঠামো",
      total_monthly_amount: Number(s.total_monthly_amount) || 0,
      total_onetime_amount: Number(s.total_onetime_amount) || 0,
      created_at: s.created_at || nowIso,
      updated_at: s.updated_at || s.created_at || nowIso,
    };
  });

  const insertBuilder = db.from("fee_structures").insert(rowsToInsert);
  const res =
    typeof insertBuilder?.select === "function"
      ? await insertBuilder.select("id, updated_at")
      : await insertBuilder;
  if (res?.error) {
    throw new Error(res.error.message || "মেটাডেটা ফি কাঠামো সিঙ্ক করা যায়নি।");
  }
  for (const r of rowsToInsert) {
    promotedIds.push(String(r.id));
    updatedAtById.set(String(r.id), String(r.updated_at));
  }
  if (Array.isArray(res?.data)) {
    for (const inserted of res.data) {
      if (inserted?.id && inserted?.updated_at) {
        updatedAtById.set(String(inserted.id), String(inserted.updated_at));
      }
    }
  }
  return { promotedIds, updatedAtById };
}

export async function saveBillChanges(tenant:string,before:StudentFee[],after:StudentFee[],audit?:FeeAuditLog) {
  const db=await createAdminClient();
  // Ensure fee types are mirrored into public.fee_types when relational bills are first written
  if (before.length === 0 && after.length > 0) {
    try {
      const meta = await getMadrasaMetadata(tenant);
      const list =
        Array.isArray(meta?.fee_types) && meta.fee_types.length > 0
          ? meta.fee_types
          : usesVirtualDefaults(meta)
            ? DEFAULT_FEE_TYPES
            : [];
      if (list.length > 0) {
        await mirrorFeeTypesToSql(db, tenant, list);
      }
    } catch {
      // Best-effort pre-sync
    }
  }
  const diff = changes(before, after);
  const existingChangedBills = diff
    .filter((c) => c.before !== null)
    .map((c) => c.before as StudentFee);
  const { promotedIds, updatedAtById } =
    existingChangedBills.length > 0
      ? await promoteMetadataBillsForRelationalWrite(tenant, existingChangedBills, db)
      : { promotedIds: [] as string[], updatedAtById: new Map<string, string>() };

  const rpcChanges =
    updatedAtById.size > 0
      ? diff.map((c) => {
          const syncedUpdatedAt = updatedAtById.get(c.id);
          if (c.before && syncedUpdatedAt) {
            return { ...c, before: { ...c.before, updated_at: syncedUpdatedAt } };
          }
          return c;
        })
      : diff;

  const {error}=await db.rpc('finance_edit_bills',{p_tenant:tenant,p_changes:rpcChanges,p_audit:audit??null});
  if (error) {
    await rollbackPromotedMetadataBills(tenant, promotedIds, db);
    throw new Error(error.message);
  }
  const deletedIds = diff
    .filter((c) => c.after === null)
    .map((c) => c.id);
  if (deletedIds.length > 0) {
    await recordDeletedMetadataBillIds(tenant, deletedIds, promotedIds);
  }
  invalidateFeeStoreCache(tenant);
  return true;
}

function isLegacySystemTemplateOwnershipError(message: string): boolean {
  const msg = String(message || "");
  return (
    msg.includes("অন্য প্রতিষ্ঠানের খাত") ||
    msg.includes("ফি খাত বদলেছে") ||
    msg.includes("ফি কাঠামো বদলেছে")
  );
}

function isLegacyFeeTypeDeleteBlockedError(message: string): boolean {
  const msg = String(message || "");
  return (
    msg.includes("সিস্টেমের নির্ধারিত ফি খাত মুছে ফেলা যাবে না") ||
    msg.includes("এই ফি খাতে ইতিমধ্যে শিক্ষার্থীর বিল তৈরি করা আছে") ||
    msg.includes("ফি খাত বদলেছে") ||
    msg.includes("ফি কাঠামো বদলেছে")
  );
}

async function persistSystemTemplateOverrides(
  tenant: string,
  edits: Array<{ id: string; after: FeeType }>,
): Promise<boolean> {
  const meta = await getMadrasaMetadata(tenant, true);
  const prevOverrides =
    (meta as any)?.fee_type_overrides &&
    typeof (meta as any).fee_type_overrides === "object"
      ? { ...(meta as any).fee_type_overrides }
      : {};
  let changed = false;
  const nowIso = new Date().toISOString();
  for (const { id, after: nextRow } of edits) {
    const existing = prevOverrides[id];
    const desiredActive = nextRow.is_active !== false;
    if (
      existing &&
      existing.is_deleted !== true &&
      existing.name === nextRow.name &&
      Number(existing.default_amount) === Number(nextRow.default_amount) &&
      existing.fund_id === nextRow.fund_id &&
      existing.fund_name === nextRow.fund_name &&
      existing.category === nextRow.category &&
      existing.frequency === nextRow.frequency &&
      (existing.is_active !== false) === desiredActive
    ) {
      continue;
    }
    prevOverrides[id] = {
      ...nextRow,
      id,
      madrasa_id: tenant,
      is_system: true,
      is_active: desiredActive,
      is_deleted: false,
      updated_at: nowIso,
    };
    changed = true;
  }
  if (!changed) return true;
  return saveMadrasaMetadata(tenant, {
    ...meta,
    fee_type_overrides: prevOverrides,
  } as any);
}

async function persistDeletedFeeTypeTombstones(
  tenant: string,
  deletions: Array<{ id: string; isSystem: boolean }>,
): Promise<boolean> {
  if (deletions.length === 0) return true;
  const meta = await getMadrasaMetadata(tenant, true);
  const prevOverrides =
    (meta as any)?.fee_type_overrides &&
    typeof (meta as any).fee_type_overrides === "object"
      ? { ...(meta as any).fee_type_overrides }
      : {};
  let changed = false;
  const nowIso = new Date().toISOString();
  for (const { id, isSystem } of deletions) {
    const existing = prevOverrides[id];
    if (existing && existing.is_deleted === true) continue;
    prevOverrides[id] = {
      id,
      madrasa_id: tenant,
      is_system: isSystem,
      is_active: false,
      is_deleted: true,
      deleted_at: nowIso,
      updated_at: nowIso,
    };
    changed = true;
  }
  if (!changed) return true;
  return saveMadrasaMetadata(tenant, {
    ...meta,
    fee_type_overrides: prevOverrides,
  } as any);
}

export async function saveFeeMetadata<T extends FeeType|FeeStructure>(tenant:string,key:'fee_types'|'fee_structures',before:T[],after:T[]) {
  const db=await createAdminClient();
  const diff = changes(before, after);
  const systemTemplateEdits =
    key === "fee_types"
      ? diff
          .filter(
            (c) =>
              SYSTEM_FEE_TYPE_IDS.has(String(c.id)) &&
              c.after !== null &&
              c.after !== undefined,
          )
          .map((c) => ({ id: c.id, after: c.after as unknown as FeeType }))
      : [];
  const feeTypeDeletions =
    key === "fee_types"
      ? diff
          .filter((c) => c.after === null && c.before !== null)
          .map((c) => ({
            id: String(c.id),
            isSystem:
              SYSTEM_FEE_TYPE_IDS.has(String(c.id)) ||
              Boolean((c.before as unknown as FeeType)?.is_system),
          }))
      : [];

  let promotedStructIds: string[] = [];
  let rpcDiff = diff;
  if (key === "fee_structures") {
    const existingChangedStructures = diff
      .filter((c) => c.before !== null)
      .map((c) => c.before as unknown as FeeStructure);
    if (existingChangedStructures.length > 0) {
      const promo = await promoteMetadataStructuresForRelationalWrite(
        tenant,
        existingChangedStructures,
        db,
      );
      promotedStructIds = promo.promotedIds;
      if (promo.updatedAtById.size > 0) {
        rpcDiff = diff.map((c) => {
          const syncedUpdatedAt = promo.updatedAtById.get(c.id);
          if (c.before && syncedUpdatedAt) {
            return {
              ...c,
              before: { ...(c.before as any), updated_at: syncedUpdatedAt },
            };
          }
          return c;
        });
      }
    }
  }

  const {error}=await db.rpc('finance_fee_config',{p_tenant:tenant,p_key:key,p_changes:rpcDiff,p_base:before});
  if (error) {
    if (promotedStructIds.length > 0) {
      await rollbackPromotedMetadataStructures(tenant, promotedStructIds, db);
    }
    // Deploy-safe fail-soft (FOLLOWUP135 A1): if an un-migrated live finance_fee_config
    // rejects a relational tenant editing/deactivating one of the 11 system templates
    // owned by another tenant in public.fee_types, persist the override in this tenant's
    // own `meta.fee_type_overrides[id]` without touching any other tenant's row.
    const allSystemTemplateEdits =
      key === "fee_types" &&
      diff.length > 0 &&
      systemTemplateEdits.length === diff.length;
    if (allSystemTemplateEdits && isLegacySystemTemplateOwnershipError(error.message)) {
      const savedOv = await persistSystemTemplateOverrides(tenant, systemTemplateEdits);
      if (!savedOv) throw new Error(error.message);
      await mirrorFeeTypesToSql(db, tenant, after as FeeType[]);
      invalidateFeeStoreCache(tenant);
      return true;
    }

    // Deploy-safe fail-soft (FOLLOWUP136 A2/A4): if an un-migrated live finance_fee_config
    // still blocks deleting a system template or bill-referenced fee type, persist a
    // per-tenant tombstone (`is_deleted: true`) in `meta.fee_type_overrides[id]`.
    // Foreign custom-ID ownership guard is strictly preserved.
    const allFeeTypeDeletions =
      key === "fee_types" &&
      diff.length > 0 &&
      feeTypeDeletions.length === diff.length;
    if (allFeeTypeDeletions && isLegacyFeeTypeDeleteBlockedError(error.message)) {
      const customIds = feeTypeDeletions
        .filter((d) => !SYSTEM_FEE_TYPE_IDS.has(d.id))
        .map((d) => d.id);
      if (customIds.length > 0) {
        try {
          const { data: existingRows } = await db
            .from("fee_types")
            .select("id, madrasa_id")
            .in("id", customIds);
          const hasForeign = (existingRows || []).some(
            (r: any) => r?.madrasa_id && String(r.madrasa_id) !== String(tenant),
          );
          if (hasForeign) {
            throw new Error("অন্য প্রতিষ্ঠানের খাত। নতুন খাত তৈরি করুন।");
          }
        } catch (ownershipErr: any) {
          if (String(ownershipErr?.message || "").includes("অন্য প্রতিষ্ঠানের খাত")) {
            throw ownershipErr;
          }
        }
      }
      const savedTombstone = await persistDeletedFeeTypeTombstones(tenant, feeTypeDeletions);
      if (!savedTombstone) throw new Error(error.message);
      invalidateFeeStoreCache(tenant);
      return true;
    }

    throw new Error(error.message);
  }
  if (key === "fee_structures") {
    const deletedStructIds = diff
      .filter((c) => c.after === null)
      .map((c) => c.id);
    if (deletedStructIds.length > 0) {
      await persistDeletedMetaRecordIdsIfInMetadata(
        tenant,
        "fee_structures",
        "deleted_meta_fee_structure_ids",
        deletedStructIds,
        promotedStructIds,
      );
    }
  }
  invalidateFeeStoreCache(tenant);
  if (key === 'fee_types') {
    // Pre-migration safety for the tenant that owns a shared system template row:
    // ensure meta.fee_type_overrides captures the tenant's edit/deactivation before
    // mirrorFeeTypesToSql keeps the shared FK-parent row active.
    if (systemTemplateEdits.length > 0) {
      try {
        await persistSystemTemplateOverrides(tenant, systemTemplateEdits);
      } catch {
        // Non-fatal if metadata write unavailable in unit mocks
      }
    }
    // Pre-migration safety for deletes: ensure deleted system templates (and any custom
    // row still present in public.fee_types or legacy meta.fee_types)
    // are tombstoned in this tenant's meta.fee_type_overrides.
    if (feeTypeDeletions.length > 0) {
      try {
        const mustTombstoneMap = new Map<string, boolean>();
        const customDeletedIds: string[] = [];
        for (const d of feeTypeDeletions) {
          if (SYSTEM_FEE_TYPE_IDS.has(d.id)) {
            mustTombstoneMap.set(d.id, true);
          } else {
            customDeletedIds.push(d.id);
          }
        }
        if (customDeletedIds.length > 0) {
          const [remainingSqlRes, freshMeta] = await Promise.all([
            db
              .from("fee_types")
              .select("id")
              .eq("madrasa_id", tenant)
              .in("id", customDeletedIds),
            getMadrasaMetadata(tenant, true).catch(() => null),
          ]);
          for (const row of ((remainingSqlRes as any)?.data || []) as Array<{ id?: string }>) {
            if (row?.id && !mustTombstoneMap.has(String(row.id))) {
              mustTombstoneMap.set(String(row.id), false);
            }
          }
          const metaTypeIds = new Set(
            (Array.isArray((freshMeta as any)?.fee_types)
              ? (freshMeta as any).fee_types
              : []
            )
              .map((ft: any) => String(ft?.id || "").trim())
              .filter(Boolean),
          );
          for (const id of customDeletedIds) {
            if (metaTypeIds.has(id) && !mustTombstoneMap.has(id)) {
              mustTombstoneMap.set(id, false);
            }
          }
        }
        const mustTombstone = Array.from(mustTombstoneMap.entries()).map(
          ([id, isSystem]) => ({ id, isSystem }),
        );
        if (mustTombstone.length > 0) {
          await persistDeletedFeeTypeTombstones(tenant, mustTombstone);
        }
      } catch {
        // Non-fatal if metadata/sql check unavailable in unit mocks
      }
    }
    await mirrorFeeTypesToSql(db, tenant, after as FeeType[]);
  }
  return true;
}

/**
 * Targeted reader for single-student fee collection (`collectFeePayment`).
 * Loads only `fee_types`, the target student's `student_fees`, and lightweight madrasa metadata,
 * merging relational rows with any legacy metadata records deduplicated by `id`.
 */
export async function readStudentFeeCollectionContext(
  madrasaId: string,
  studentId: string,
): Promise<{
  fee_types: FeeType[];
  student_fees: StudentFee[];
  audit_logs: FeeAuditLog[];
  idempotent_payment: FeePayment | null;
}> {
  const adminClient = await createAdminClient();
  const [ftRes, sfData, meta] = await Promise.all([
    adminClient
      .from("fee_types")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .order("created_at", { ascending: true }),
    rows(
      () =>
        adminClient
          .from("student_fees")
          .select("*")
          .eq("madrasa_id", madrasaId)
          .eq("student_id", studentId)
          .order("created_at", { ascending: false }),
      true,
    ),
    getMadrasaMetadata(madrasaId, true),
  ]);

  const sqlFeeTypes: FeeType[] = (ftRes.data || []).map((ft: any) => ({
    ...ft,
    default_amount: Number(ft.default_amount) || 0,
  }));
  const metaFeeTypes: FeeType[] = Array.isArray(meta.fee_types)
    ? meta.fee_types.map((ft: any) => ({
        ...ft,
        default_amount: Number(ft?.default_amount) || 0,
      }))
    : [];
  const baseFeeTypes = mergeFeeRecordsById(sqlFeeTypes, metaFeeTypes);
  const feeTypes = mergeFeeTypesWithOverrides({
    baseFeeTypes,
    overrides: (meta as any)?.fee_type_overrides || null,
    includeVirtualDefaults: usesVirtualDefaults(meta),
  });

  const sqlStudentFees: StudentFee[] = (sfData || []).map((sf: any) =>
    normalizeStudentFeeRow(sf),
  );
  const metaOwnStudentFees: StudentFee[] = Array.isArray(meta.student_fees)
    ? meta.student_fees
        .filter((sf: any) => sf?.student_id === studentId)
        .map((sf: any) => normalizeStudentFeeRow(sf))
    : [];
  const deletedMetaBillIds = readMetaTombstoneSet(
    meta,
    "deleted_meta_student_fee_ids",
  );
  const studentFees = mergeFeeRecordsById(
    sqlStudentFees,
    metaOwnStudentFees,
    deletedMetaBillIds,
  );

  return {
    fee_types: feeTypes,
    student_fees: studentFees,
    audit_logs: Array.isArray(meta.audit_logs) ? meta.audit_logs : [],
    idempotent_payment: null,
  };
}

/**
 * Lightweight reader for fund ledgers, fund overview, and expense balance checks (B21).
 * Fetches only `fee_types` and `fee_payments` (with allocations), skipping `student_fees`,
 * `fee_structures`, and `fee_audit_logs` to avoid slow full-tenant scans, while merging
 * relational rows with legacy metadata rows deduplicated by `id`.
 */
export async function getFeePaymentsForLedger(madrasaId: string): Promise<{
  fee_types: FeeType[];
  payments: FeePayment[];
  student_fees: StudentFee[];
}> {
  const adminClient = await createAdminClient();
  const [ftData, fpData, meta] = await Promise.all([
    rows(
      () =>
        adminClient
          .from("fee_types")
          .select("*")
          .eq("madrasa_id", madrasaId)
          .order("created_at"),
      true,
    ),
    rows(
      () =>
        adminClient
          .from("fee_payments")
          .select("*, fee_payment_allocations(*)")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: false }),
      true,
    ),
    getMadrasaMetadata(madrasaId).catch(() => ({} as Record<string, any>)),
  ]);

  const sqlFeeTypes: FeeType[] = ftData.map((ft: any) => ({
    id: ft.id,
    name: ft.name,
    code: ft.code || "",
    category: ft.category,
    frequency: ft.frequency,
    default_amount: Number(ft.default_amount),
    is_active: ft.is_active !== false,
    is_system: ft.is_system,
    fund_id: ft.fund_id,
    fund_name: ft.fund_name,
  }));
  const metaFeeTypes: FeeType[] = Array.isArray(meta.fee_types)
    ? meta.fee_types.map((ft: any) => ({
        ...ft,
        default_amount: Number(ft?.default_amount) || 0,
      }))
    : [];

  const sqlPayments: FeePayment[] = fpData.map((fp: any) => ({
    ...normalizeFeePaymentRow(fp),
    roll_number: fp.roll_number,
    collected_by: fp.collected_by,
    collector_name: fp.collector_name || fp.collected_by_name || "",
    collected_by_name: fp.collected_by_name,
  }));
  const metaPayments: FeePayment[] = Array.isArray(meta.payments)
    ? meta.payments.map((p: any) => normalizeFeePaymentRow(p))
    : [];

  const includeVirtual = usesVirtualDefaults(meta);
  const overrides = (meta as any)?.fee_type_overrides || null;
  const deletedMetaBillIds = readMetaTombstoneSet(
    meta,
    "deleted_meta_student_fee_ids",
  );
  const metaStudentFees: StudentFee[] = Array.isArray(meta.student_fees)
    ? meta.student_fees
        .filter((sf: any) => !deletedMetaBillIds.has(String(sf?.id || "").trim()))
        .map((sf: any) => normalizeStudentFeeRow(sf))
    : [];

  return {
    fee_types: mergeFeeTypesWithOverrides({
      baseFeeTypes: mergeFeeRecordsById(sqlFeeTypes, metaFeeTypes),
      overrides,
      includeVirtualDefaults: includeVirtual,
    }),
    payments: mergeFeeRecordsById(sqlPayments, metaPayments),
    student_fees: metaStudentFees,
  };
}
