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

/**
 * Fetch fee data directly from relational PostgreSQL tables
 * with fallback to JSON metadata for unmigrated data.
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
    const feeStructures: FeeStructure[] = (fsRes.data || []).map((fs: any) => ({
      id: fs.id,
      madrasa_id: fs.madrasa_id,
      session_id: fs.session_id,
      class_id: fs.class_id,
      class_name: fs.class_name,
      student_category: fs.student_category,
      name: fs.name,
      items: (fs.fee_structure_items || []).map((item: any) => ({
        fee_type_id: item.fee_type_id,
        fee_type_name: item.fee_type_name,
        amount: Number(item.amount) || 0,
        frequency: item.frequency,
      })),
      total_monthly_amount: Number(fs.total_monthly_amount) || 0,
      total_onetime_amount: Number(fs.total_onetime_amount) || 0,
      created_at: fs.created_at,
      updated_at: fs.updated_at,
    }));

    const payments: FeePayment[] = (fpRes.data || []).map((p: any) => ({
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
      total_amount_received: Number(p.total_amount_received) || 0,
      payment_date: p.payment_date,
      payment_method: p.payment_method,
      transaction_ref: p.transaction_ref,
      // CR-8 ফিক্স: ফান্ড ম্যাপিং (fund_id/fund_name) এখন পড়া হয় — আগে এই দুটি ফিল্ড
      // বাদ পড়ত, ফলে রিপোর্টে `alloc.fund_id || p.fund_id` সর্বদা undefined হয়ে
      // ফি-প্রকারের নাম দেখে অনুমান করে ফান্ড ঠিক করা হতো (সব ফি General/Lillah-এ যেত)।
      allocations: receiptAllocations(p),
      discount_total: Number(p.discount_total) || 0,
      fine_total: Number(p.fine_total) || 0,
      advance_amount: Number(p.advance_amount) || 0,
      collector_name: p.collector_name,
      notes: p.notes,
      status: p.status,
      // void/reverse মেটাডেটা আগে পড়া হতো না — ফলে বাতিল রসিদের কারণ ও সময় UI-তে ও
      // রিপোর্টে হারিয়ে যেত (getFeeWithReceiptNo-তে যেগুলো দেখানোর কথা)।
      cancellation_reason:
        p.cancellation_reason || p.reversal_reason || undefined,
      reversal_reason: p.reversal_reason || undefined,
      reversed_at: p.reversed_at ? String(p.reversed_at) : undefined,
      reversed_by: p.reversed_by || undefined,
      voided_at: p.voided_at ? String(p.voided_at) : undefined,
      voided_by: p.voided_by || undefined,
      idempotency_key: p.idempotency_key || undefined,
      created_at: p.created_at,
    }));

    const studentFees: StudentFee[] = (sfRes.data || []).map((sf: any) => ({
      ...sf,
      base_amount: Number(sf.base_amount) || 0,
      discount_amount: Number(sf.discount_amount) || 0,
      fine_amount: Number(sf.fine_amount) || 0,
      payable_amount: Number(sf.payable_amount) || 0,
      paid_amount: Number(sf.paid_amount) || 0,
      due_amount: Number(sf.due_amount) || 0,
    }));

    let receiptCounter = 0;
    if (payments.length > 0) {
      for (const p of payments) {
        if (p.receipt_no) {
          const parts = p.receipt_no.split("-");
          const n = parseInt(parts[parts.length - 1], 10);
          if (!isNaN(n) && n > receiptCounter) {
            receiptCounter = n;
          }
        }
      }
    }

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

    const relationalFeeTypes = mergeFeeTypesWithOverrides({
      baseFeeTypes: sqlFeeTypes,
      overrides,
      includeVirtualDefaults: includeVirtual,
    });

    const isOnlinePayment = (p: { id?: string }) =>
      String(p?.id || "").startsWith("online:");
    const hasRelationalLedger =
      studentFees.length > 0 ||
      feeStructures.length > 0 ||
      payments.some((p) => !isOnlinePayment(p));

    // If genuine relational ledger data exists, prefer it as the single source of truth
    if (hasRelationalLedger) {
      return {
        fee_types: relationalFeeTypes,
        fee_structures: feeStructures,
        student_fees: studentFees,
        payments,
        discounts,
        audit_logs: auditLogs,
        receipt_counter: receiptCounter,
        student_profiles: meta.student_profiles || {},
      };
    }

    // Metadata / hybrid mode: bills live in metadata while online payments post to relational fee_payments.
    // Merge relational online payments with metadata payments (deduplicated by id; relational wins).
    const mergedHybridPayments = Array.from(
      new Map(
        [...(meta.payments || []), ...payments].map((p: any) => [p.id, p]),
      ).values(),
    );

    const hybridBaseFeeTypes: FeeType[] =
      Array.isArray(meta.fee_types) && meta.fee_types.length > 0
        ? meta.fee_types
        : sqlFeeTypes;

    const hybridFeeTypes = mergeFeeTypesWithOverrides({
      baseFeeTypes: hybridBaseFeeTypes,
      overrides,
      includeVirtualDefaults: includeVirtual,
    });

    return {
      fee_types: hybridFeeTypes,
      fee_structures:
        meta.fee_structures && meta.fee_structures.length > 0
          ? meta.fee_structures
          : feeStructures,
      student_fees: meta.student_fees || [],
      payments: mergedHybridPayments,
      discounts,
      audit_logs:
        meta.audit_logs && meta.audit_logs.length > 0
          ? meta.audit_logs
          : auditLogs,
      receipt_counter: Math.max(Number(meta.receipt_counter || 0), receiptCounter),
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
  const {error}=await db.rpc('finance_edit_bills',{p_tenant:tenant,p_changes:changes(before,after),p_audit:audit??null});
  if (error) throw new Error(error.message);
  invalidateRequestFeeStoreCache(tenant);
  invalidateMadrasaMetadataCache?.(tenant);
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
  const {error}=await db.rpc('finance_fee_config',{p_tenant:tenant,p_key:key,p_changes:diff,p_base:before});
  if (error) {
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
      invalidateRequestFeeStoreCache(tenant);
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
      invalidateRequestFeeStoreCache(tenant);
      return true;
    }

    throw new Error(error.message);
  }
  invalidateRequestFeeStoreCache(tenant);
  invalidateMadrasaMetadataCache?.(tenant);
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
    // row still present in public.fee_types due to un-migrated silent archive or FK)
    // are tombstoned in this tenant's meta.fee_type_overrides.
    if (feeTypeDeletions.length > 0) {
      try {
        const mustTombstone: Array<{ id: string; isSystem: boolean }> = [];
        const customDeletedIds: string[] = [];
        for (const d of feeTypeDeletions) {
          if (SYSTEM_FEE_TYPE_IDS.has(d.id)) {
            mustTombstone.push({ id: d.id, isSystem: true });
          } else {
            customDeletedIds.push(d.id);
          }
        }
        if (customDeletedIds.length > 0) {
          const { data: remainingSql } = await db
            .from("fee_types")
            .select("id")
            .eq("madrasa_id", tenant)
            .in("id", customDeletedIds);
          for (const row of (remainingSql || []) as Array<{ id?: string }>) {
            if (row?.id) {
              mustTombstone.push({ id: String(row.id), isSystem: false });
            }
          }
        }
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
 * avoiding a full-tenant scan of thousands of `student_fees` and `fee_payments`.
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
    getMadrasaMetadata(madrasaId),
  ]);

  const sqlFeeTypes: FeeType[] = (ftRes.data || []).map((ft: any) => ({
    ...ft,
    default_amount: Number(ft.default_amount) || 0,
  }));
  const baseFeeTypes: FeeType[] =
    sqlFeeTypes.length > 0
      ? sqlFeeTypes
      : Array.isArray(meta.fee_types) && meta.fee_types.length > 0
        ? meta.fee_types
        : [];
  const feeTypes = mergeFeeTypesWithOverrides({
    baseFeeTypes,
    overrides: (meta as any)?.fee_type_overrides || null,
    includeVirtualDefaults: usesVirtualDefaults(meta),
  });

  let studentFees: StudentFee[] = (sfData || []).map((sf: any) => ({
    ...sf,
    base_amount: Number(sf.base_amount) || 0,
    discount_amount: Number(sf.discount_amount) || 0,
    fine_amount: Number(sf.fine_amount) || 0,
    payable_amount: Number(sf.payable_amount) || 0,
    paid_amount: Number(sf.paid_amount) || 0,
    due_amount: Number(sf.due_amount) || 0,
  }));

  if (studentFees.length === 0 && Array.isArray(meta.student_fees)) {
    studentFees = meta.student_fees.filter(
      (sf: any) => sf?.student_id === studentId,
    );
  }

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
 * `fee_structures`, and `fee_audit_logs` to avoid slow full-tenant scans.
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

  const payments: FeePayment[] = fpData.map((fp: any) => ({
    id: fp.id,
    db_fee_id: fp.db_fee_id,
    receipt_no: fp.receipt_no,
    madrasa_id: fp.madrasa_id,
    student_id: fp.student_id,
    student_name: fp.student_name,
    class_name: fp.class_name,
    roll_number: fp.roll_number,
    session_id: fp.session_id,
    payment_date: fp.payment_date,
    payment_method: fp.payment_method,
    transaction_ref: fp.transaction_ref,
    total_amount_received: Number(fp.total_amount_received),
    discount_total: Number(fp.discount_total),
    fine_total: Number(fp.fine_total),
    advance_amount: Number(fp.advance_amount || 0),
    allocations: receiptAllocations(fp),
    fund_id: fp.fund_id,
    fund_name: fp.fund_name,
    notes: fp.notes,
    collected_by: fp.collected_by,
    collector_name: fp.collector_name || fp.collected_by_name || "",
    collected_by_name: fp.collected_by_name,
    status: fp.status,
    reversed_at: fp.reversed_at,
    reversed_by: fp.reversed_by,
    reversal_reason: fp.reversal_reason,
    created_at: fp.created_at,
  }));

  const includeVirtual = usesVirtualDefaults(meta);
  const overrides = (meta as any)?.fee_type_overrides || null;

  if (payments.length === 0) {
    const baseFeeTypes: FeeType[] =
      Array.isArray(meta.fee_types) && meta.fee_types.length > 0
        ? meta.fee_types
        : sqlFeeTypes;
    return {
      fee_types: mergeFeeTypesWithOverrides({
        baseFeeTypes,
        overrides,
        includeVirtualDefaults: includeVirtual,
      }),
      payments: meta.payments || [],
      student_fees: meta.student_fees || [],
    };
  }

  return {
    fee_types: mergeFeeTypesWithOverrides({
      baseFeeTypes: sqlFeeTypes,
      overrides,
      includeVirtualDefaults: includeVirtual,
    }),
    payments,
    student_fees: [],
  };
}
