import { createHash } from "node:crypto";
import { toDhakaDateString } from "@/lib/date-utils";
import { createAdminClient } from "@/lib/supabase/admin";
import { getMadrasaMetadata } from "@/lib/sessions";
import { rows as readRows } from "@/lib/portal/queries";
import { logAuditEvent } from "@/lib/audit-log";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import {
  ALL_BACKUP_MODULE_KEYS,
  resolveBackupSelection,
  sanitizeBackupExportData,
  type BackupModuleKey,
} from "@/lib/backup-modules";
import type { BackupManifest, BackupPayload } from "@/app/actions/backup";
import {
  defaultDriveClient,
  type DriveClientAdapter,
  type DriveFileMeta,
} from "@/lib/backup/google-drive-client";

const BACKUP_NAMESPACE = "backup";
const CONFIG_KEY = "scheduled_backup_config";
const STATUS_KEY = "scheduled_backup_status";

export const DEFAULT_RETENTION_DAYS = 30;
export const DEFAULT_SCHEDULE_HOUR_BDT = 2; // 02:00 Asia/Dhaka
export const DEFAULT_SCHEDULE_MINUTE_BDT = 0;

/**
 * Same table list as manual `generateBackupExport` in `app/actions/backup.ts`
 * so scheduled backups produce the exact same `qawmi_cloud_backup_v2` format.
 */
const SCHEDULED_BACKUP_TABLES = [
  "classes",
  "subjects",
  "class_subjects",
  "teacher_subjects",
  "routines",
  "students",
  "teachers",
  "users",
  "attendance",
  "teacher_attendance",
  "biometric_punch_events",
  "hifz_logs",
  "hifz_student_profiles",
  "hifz_weekly_sabina",
  "hifz_special_sabina",
  "kitab_logs",
  "exams",
  "exam_subjects",
  "exam_routines",
  "exam_results",
  "question_bank",
  "exam_papers",
  "fees",
  "expenses",
  "bazar_expenses",
  "donors",
  "donations",
  "zakat_funds",
  "fee_types",
  "fee_structures",
  "fee_structure_items",
  "student_fees",
  "fee_payments",
  "fee_payment_allocations",
  "treasury_days",
  "treasury_fee_tenders",
  "treasury_memo_index",
  "fee_discount_waivers",
  "meal_entries",
  "books",
  "book_issues",
  "notices",
  "sms_templates",
  "sms_logs",
  "alumni",
  "leaves",
  "funds",
  "gateways",
  "staff_leave_requests",
  "exam_settings",
  "madrasa_settings",
  "accounting_periods",
  "academic_sessions",
  "student_risk_scores",
  "system_audit_logs",
];

const OPTIONAL_BACKUP_TABLES = new Set([
  "biometric_punch_events",
  "hifz_student_profiles",
  "hifz_weekly_sabina",
  "hifz_special_sabina",
  "kitab_logs",
  "exam_routines",
  "exam_papers",
  "question_bank",
  "book_issues",
  "funds",
  "sms_templates",
  "sms_logs",
  "alumni",
  "leaves",
  "gateways",
  "staff_leave_requests",
  "exam_settings",
  "madrasa_settings",
  "accounting_periods",
  "academic_sessions",
  "student_risk_scores",
  "system_audit_logs",
]);

export interface ScheduledBackupConfig {
  madrasa_id: string;
  enabled: boolean; // Default OFF — director must explicitly enable and set folder ID
  drive_folder_id: string;
  schedule_hour_bdt: number; // 0..23 Asia/Dhaka (default 2 = 02:00 BDT)
  schedule_minute_bdt: number; // 0..59 (default 0)
  retention_days: number; // Default 30 daily copies
  updated_at?: string;
}

export interface ScheduledBackupRunEntry {
  id: string;
  timestamp: string;
  triggerSource: "cron" | "manual" | "retry";
  status: "SUCCESS" | "FAILED" | "SKIPPED";
  fileId?: string;
  fileName?: string;
  fileSizeBytes?: number;
  driveLink?: string;
  totalRecords?: number;
  keptCount?: number;
  deletedCount?: number;
  error?: string | null;
}

export interface ScheduledBackupStatus {
  madrasa_id: string;
  lastRunAt: string | null;
  lastStatus: "SUCCESS" | "FAILED" | "SKIPPED" | null;
  lastError: string | null;
  lastSuccessAt: string | null;
  lastFileId: string | null;
  lastFileName: string | null;
  lastFileSizeBytes: number | null;
  lastDriveLink: string | null;
  lastKeptCount: number;
  lastDeletedCount: number;
  recentRuns: ScheduledBackupRunEntry[];
  updatedAt: string;
}

export interface BackupVerificationTableRow {
  table: string;
  labelBn: string;
  backupCount: number;
  liveCount: number;
  diff: number;
}

export interface BackupVerificationReport {
  ok: boolean;
  verifiedAt: string;
  file?: {
    id: string;
    name: string;
    size: number;
    createdTime: string;
    webViewLink: string;
  };
  checks: {
    jsonValid: boolean;
    formatValid: boolean;
    checksumValid: boolean;
    tenantMatches: boolean;
  };
  manifestSummary?: {
    madrasaId: string;
    madrasaName: string;
    generatedAt: string;
    totalRecords: number;
  };
  tableComparison: BackupVerificationTableRow[];
  error?: string;
}

export function defaultScheduledBackupConfig(madrasaId: string): ScheduledBackupConfig {
  return {
    madrasa_id: madrasaId,
    enabled: false,
    drive_folder_id: "",
    schedule_hour_bdt: DEFAULT_SCHEDULE_HOUR_BDT,
    schedule_minute_bdt: DEFAULT_SCHEDULE_MINUTE_BDT,
    retention_days: DEFAULT_RETENTION_DAYS,
  };
}

export function buildScheduledBackupCronExpression(hourBdt: number, minuteBdt: number): string {
  const h = Math.min(23, Math.max(0, Math.floor(Number.isFinite(hourBdt) ? hourBdt : DEFAULT_SCHEDULE_HOUR_BDT)));
  const m = Math.min(59, Math.max(0, Math.floor(Number.isFinite(minuteBdt) ? minuteBdt : DEFAULT_SCHEDULE_MINUTE_BDT)));
  return `${m} ${h} * * *`;
}

export async function getScheduledBackupConfig(madrasaId: string): Promise<ScheduledBackupConfig> {
  const res = await getStructuredMadrasaSetting<Partial<ScheduledBackupConfig>>(
    madrasaId,
    BACKUP_NAMESPACE,
    CONFIG_KEY,
    true
  );
  const base = defaultScheduledBackupConfig(madrasaId);
  if (!res.value || typeof res.value !== "object") return base;
  return {
    ...base,
    ...res.value,
    madrasa_id: madrasaId,
    enabled: Boolean(res.value.enabled),
    drive_folder_id: String(res.value.drive_folder_id || "").trim(),
    schedule_hour_bdt: Math.min(23, Math.max(0, Number(res.value.schedule_hour_bdt ?? DEFAULT_SCHEDULE_HOUR_BDT))),
    schedule_minute_bdt: Math.min(59, Math.max(0, Number(res.value.schedule_minute_bdt ?? DEFAULT_SCHEDULE_MINUTE_BDT))),
    retention_days: Math.min(365, Math.max(1, Number(res.value.retention_days ?? DEFAULT_RETENTION_DAYS))),
  };
}

export async function saveScheduledBackupConfig(
  madrasaId: string,
  input: Partial<ScheduledBackupConfig>
): Promise<ScheduledBackupConfig> {
  const current = await getScheduledBackupConfig(madrasaId);
  const next: ScheduledBackupConfig = {
    madrasa_id: madrasaId,
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
    drive_folder_id:
      input.drive_folder_id !== undefined
        ? String(input.drive_folder_id || "").trim()
        : current.drive_folder_id,
    schedule_hour_bdt:
      input.schedule_hour_bdt !== undefined
        ? Math.min(23, Math.max(0, Math.floor(Number(input.schedule_hour_bdt) || 0)))
        : current.schedule_hour_bdt,
    schedule_minute_bdt:
      input.schedule_minute_bdt !== undefined
        ? Math.min(59, Math.max(0, Math.floor(Number(input.schedule_minute_bdt) || 0)))
        : current.schedule_minute_bdt,
    retention_days:
      input.retention_days !== undefined
        ? Math.min(365, Math.max(1, Math.floor(Number(input.retention_days) || DEFAULT_RETENTION_DAYS)))
        : current.retention_days,
    updated_at: new Date().toISOString(),
  };

  const saved = await saveStructuredMadrasaSetting(madrasaId, BACKUP_NAMESPACE, CONFIG_KEY, next);
  if (!saved.ok) {
    throw new Error("শিডিউলড ব্যাকআপ সেটিংস সংরক্ষণ করা যায়নি।");
  }
  return next;
}

export async function getScheduledBackupStatus(madrasaId: string): Promise<ScheduledBackupStatus | null> {
  const res = await getStructuredMadrasaSetting<ScheduledBackupStatus>(
    madrasaId,
    BACKUP_NAMESPACE,
    STATUS_KEY,
    true
  );
  if (!res.value || typeof res.value !== "object") return null;
  return {
    ...res.value,
    madrasa_id: madrasaId,
    recentRuns: Array.isArray(res.value.recentRuns) ? res.value.recentRuns : [],
  };
}

async function saveScheduledBackupStatus(
  madrasaId: string,
  status: ScheduledBackupStatus
): Promise<void> {
  await saveStructuredMadrasaSetting(madrasaId, BACKUP_NAMESPACE, STATUS_KEY, status);
}

function countCollectionItems(val: any): number {
  if (!val) return 0;
  if (Array.isArray(val)) return val.length;
  if (typeof val === "object") {
    const keys = Object.keys(val);
    if (keys.length === 0) return 0;
    let sum = 0;
    for (const k of keys) {
      if (Array.isArray(val[k])) sum += val[k].length;
      else if (val[k] && typeof val[k] === "object") sum += 1;
    }
    return sum > 0 ? sum : keys.length;
  }
  return 0;
}

/**
 * Pure tenant-scoped full export matching `generateBackupExport` (`qawmi_cloud_backup_v2`)
 * so scheduled backups can be verified and restored by the exact existing restore engine.
 */
export async function buildScheduledBackupExport(madrasaId: string): Promise<{
  payload: BackupPayload;
  jsonContent: string;
  filename: string;
  totalRecords: number;
}> {
  const admin = await createAdminClient();
  const { data: madrasaData, error: headerError } = await admin
    .from("madrasas")
    .select("id,name,contact_email,phone,address,logo_url")
    .eq("id", madrasaId)
    .single();

  if (headerError || !madrasaData) {
    throw new Error("প্রতিষ্ঠানের পরিচয় পড়া যায়নি।");
  }

  const fullMeta = await getMadrasaMetadata(madrasaId, true);
  const selection = resolveBackupSelection(undefined);
  const payloadData: BackupPayload["data"] = {};
  const stats: Record<string, number> = {};
  let totalCount = 0;

  const fetchTableSafe = async (tableName: string) => {
    if (tableName === "treasury_memo_index") {
      const out: any[] = [];
      for (let after: string | null = null; ; ) {
        const { data, error }: { data: any; error: unknown } = await admin.rpc(
          "treasury_memo_index",
          { t: madrasaId, after_id: after }
        );
        if (error || !Array.isArray(data)) return out;
        out.push(...data);
        if (data.length < 500) return out;
        after = data.at(-1).expense_id;
      }
    }
    if (tableName === "treasury_days" || tableName === "treasury_fee_tenders") {
      const q = () => admin.from(tableName).select("*").eq("madrasa_id", madrasaId);
      return tableName === "treasury_days"
        ? readRows(() => q().order("operator_id"), true, "cash_date")
        : readRows(q, true, "payment_id");
    }
    if (["fee_payment_allocations", "fee_structure_items"].includes(tableName)) {
      const out: any[] = [];
      for (let after: string | null = null; ; ) {
        const { data, error }: { data: unknown; error: unknown } = await admin.rpc(
          "finance_backup_children",
          { t: madrasaId, k: tableName, after_id: after }
        );
        if (error || !Array.isArray(data)) return out;
        out.push(...data);
        if (data.length < 500) return out;
        after = data[data.length - 1].id;
      }
    }
    return readRows(
      () => admin.from(tableName).select("*").eq("madrasa_id", madrasaId),
      OPTIONAL_BACKUP_TABLES.has(tableName)
    );
  };

  const tableResults = await Promise.all(
    SCHEDULED_BACKUP_TABLES.map(async (table) => ({
      table,
      rows: await fetchTableSafe(table),
    }))
  );

  for (const { table, rows } of tableResults) {
    if (rows && rows.length > 0) {
      if (table === "users") {
        payloadData.users = rows.map((u: any) => ({
          id: u.id,
          role: u.role,
          full_name: u.full_name,
          email: u.email,
          phone: u.phone,
          created_at: u.created_at,
        }));
        stats[table] = payloadData.users.length;
        totalCount += payloadData.users.length;
      } else {
        payloadData[table] = rows;
        stats[table] = rows.length;
        totalCount += rows.length;
      }
    }
  }

  payloadData.metadata = fullMeta;
  payloadData.madrasa = madrasaData || {};

  for (const [key, val] of Object.entries(fullMeta)) {
    if (val !== undefined && val !== null) {
      if (!SCHEDULED_BACKUP_TABLES.includes(key) && !payloadData[key]) {
        payloadData[key] = val;
      }
      const itemCount = countCollectionItems(val);
      if (itemCount > 0 && !stats[key]) {
        stats[key] = itemCount;
        if (!SCHEDULED_BACKUP_TABLES.includes(key)) {
          totalCount += itemCount;
        }
      }
    }
  }

  const includedTables = Object.keys(payloadData).filter(
    (key) =>
      key !== "metadata" &&
      key !== "madrasa" &&
      SCHEDULED_BACKUP_TABLES.includes(key) &&
      Array.isArray((payloadData as any)[key])
  );

  const now = new Date();
  const isoDate = now.toISOString();
  const dateFormatted = toDhakaDateString(now);
  const safeName = (madrasaData?.name || "madrasa")
    .replace(/[^a-zA-Z0-9\u0980-\u09FF]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40) || "madrasa";
  const filename = `Qawmi_Scheduled_Backup_${safeName}_${dateFormatted}_${Math.floor(now.getTime() / 1000)}.json`;

  const sanitizedPayloadData = sanitizeBackupExportData(payloadData);
  const rawDataString = JSON.stringify(sanitizedPayloadData);
  const checksum = "sha256:" + createHash("sha256").update(rawDataString).digest("hex");

  const manifest: BackupManifest = {
    app_name: "QawmiManager Pro",
    version: "3.0.0",
    format: "qawmi_cloud_backup_v2",
    generated_at: isoDate,
    generated_by: "scheduled-backup",
    madrasa_id: madrasaId,
    madrasa_name: madrasaData?.name || "কওমি মাদরাসা",
    modules: selection.modules as BackupModuleKey[],
    total_records: totalCount,
    stats,
    checksum,
    is_dynamic_universal_schema: true,
    is_selective: false,
    included_tables: includedTables,
    included_metadata_keys: "ALL",
  };

  const payload: BackupPayload = {
    manifest,
    data: sanitizedPayloadData,
  };

  return {
    payload,
    jsonContent: JSON.stringify(payload),
    filename,
    totalRecords: totalCount,
  };
}

/**
 * Pure retention selector: given Drive files sorted newest-first, returns which
 * files to KEEP and which to DELETE. Guarantees `newlyUploadedId` is NEVER deleted.
 */
export function selectRetentionDeletions(
  files: DriveFileMeta[],
  retentionCount: number,
  newlyUploadedId: string
): { kept: DriveFileMeta[]; toDelete: DriveFileMeta[] } {
  const keepLimit = Math.max(1, Math.floor(retentionCount || DEFAULT_RETENTION_DAYS));
  const sorted = [...files].sort((a, b) =>
    String(b.createdTime || "").localeCompare(String(a.createdTime || ""))
  );

  // Ensure the newly uploaded file is always in the kept set first
  const kept: DriveFileMeta[] = [];
  const toDelete: DriveFileMeta[] = [];

  if (newlyUploadedId) {
    const protectedFile = sorted.find((f) => f.id === newlyUploadedId);
    if (protectedFile) kept.push(protectedFile);
  }

  for (const f of sorted) {
    if (newlyUploadedId && f.id === newlyUploadedId) continue;
    if (kept.length < keepLimit) {
      kept.push(f);
    } else {
      toDelete.push(f);
    }
  }

  return { kept, toDelete };
}

export interface ScheduledBackupDeps {
  driveClient?: DriveClientAdapter;
  exportBuilder?: (madrasaId: string) => Promise<{
    payload: BackupPayload;
    jsonContent: string;
    filename: string;
    totalRecords: number;
  }>;
  getConfig?: (madrasaId: string) => Promise<ScheduledBackupConfig>;
  getStatus?: (madrasaId: string) => Promise<ScheduledBackupStatus | null>;
  saveStatus?: (madrasaId: string, status: ScheduledBackupStatus) => Promise<void>;
  auditLogger?: typeof logAuditEvent;
}

/**
 * Executes one scheduled off-site Google Drive backup for a single madrasa.
 * - Never runs if disabled for this madrasa (when triggered by cron).
 * - Never deletes any previous good copy before the new upload is confirmed.
 * - Writes both job outcome and audit log + persisted status for dashboard/backup alerts.
 */
export async function runScheduledBackupForMadrasa(
  madrasaId: string,
  triggerSource: "cron" | "manual" | "retry",
  deps?: ScheduledBackupDeps
): Promise<{
  processedCount: number;
  successCount: number;
  failedCount: number;
  summary: Record<string, unknown>;
}> {
  const drive = deps?.driveClient || defaultDriveClient;
  const loadConfig = deps?.getConfig || getScheduledBackupConfig;
  const loadStatus = deps?.getStatus || getScheduledBackupStatus;
  const persistStatus = deps?.saveStatus || saveScheduledBackupStatus;
  const buildExport = deps?.exportBuilder || buildScheduledBackupExport;
  const writeAudit = deps?.auditLogger || logAuditEvent;

  const config = await loadConfig(madrasaId);
  const existingStatus = await loadStatus(madrasaId);
  const nowIso = new Date().toISOString();

  // Safely inert when disabled during scheduled cron runs
  if (!config.enabled && triggerSource === "cron") {
    return {
      processedCount: 0,
      successCount: 0,
      failedCount: 0,
      summary: { skipped: true, reason: "Scheduled backup disabled for this madrasa" },
    };
  }

  const recordFailure = async (errorMessage: string) => {
    const cleanErr = String(errorMessage || "Scheduled backup failed").slice(0, 400);
    const runEntry: ScheduledBackupRunEntry = {
      id: `sbk_${Date.now()}`,
      timestamp: nowIso,
      triggerSource,
      status: "FAILED",
      error: cleanErr,
    };
    const nextStatus: ScheduledBackupStatus = {
      madrasa_id: madrasaId,
      lastRunAt: nowIso,
      lastStatus: "FAILED",
      lastError: cleanErr,
      // Preserve last good backup reference untouched!
      lastSuccessAt: existingStatus?.lastSuccessAt || null,
      lastFileId: existingStatus?.lastFileId || null,
      lastFileName: existingStatus?.lastFileName || null,
      lastFileSizeBytes: existingStatus?.lastFileSizeBytes ?? null,
      lastDriveLink: existingStatus?.lastDriveLink || null,
      lastKeptCount: existingStatus?.lastKeptCount ?? 0,
      lastDeletedCount: 0,
      recentRuns: [runEntry, ...(existingStatus?.recentRuns || [])].slice(0, 30),
      updatedAt: nowIso,
    };
    await persistStatus(madrasaId, nextStatus).catch(() => {});
    await writeAudit({
      madrasaId,
      module: "settings",
      action: "SCHEDULED_BACKUP_FAILED",
      entityType: "scheduled_backup",
      entityId: madrasaId,
      summary: `অটোমেটিক Google Drive ব্যাকআপ ব্যর্থ (${triggerSource}): ${cleanErr}`,
      metadata: { triggerSource, folderId: config.drive_folder_id || null, error: cleanErr },
      severity: "WARNING",
    }).catch(() => {});

    return {
      processedCount: 1,
      successCount: 0,
      failedCount: 1,
      summary: { error: cleanErr, triggerSource, retentionUntouched: true },
    };
  };

  if (!drive.isConfigured()) {
    return recordFailure(
      "Google Drive সার্ভিস অ্যাকাউন্ট কনফিগার করা নেই (Railway ENV: GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL ও GOOGLE_DRIVE_PRIVATE_KEY)।"
    );
  }

  if (!config.drive_folder_id) {
    return recordFailure("এই মাদরাসার Google Drive Folder ID সেট করা নেই।");
  }

  try {
    // 1. Build full madrasa export in the exact existing qawmi_cloud_backup_v2 format
    const exported = await buildExport(madrasaId);
    if (exported.payload.manifest.madrasa_id !== madrasaId) {
      throw new Error("Tenant isolation check failed on generated backup manifest.");
    }

    // 2. Upload new backup FIRST — never delete any old copy before this succeeds
    const uploaded = await drive.uploadJsonFile({
      folderId: config.drive_folder_id,
      filename: exported.filename,
      content: exported.jsonContent,
    });

    if (!uploaded?.id || uploaded.size <= 0) {
      throw new Error("Google Drive upload returned empty file metadata; previous copies preserved.");
    }

    // 3. ONLY AFTER upload is confirmed, apply retention (keep last N copies, default 30)
    let keptCount = 1;
    let deletedCount = 0;
    try {
      const allFiles = await drive.listBackupFiles(config.drive_folder_id);
      const { kept, toDelete } = selectRetentionDeletions(
        allFiles,
        config.retention_days,
        uploaded.id
      );
      keptCount = kept.length;
      for (const oldFile of toDelete) {
        await drive.deleteFile(oldFile.id);
        deletedCount += 1;
      }
    } catch (retErr: any) {
      // Retention cleanup failure does NOT invalidate the confirmed backup upload
      console.warn("[scheduled-backup] Retention cleanup warning:", retErr?.message || retErr);
    }

    const runEntry: ScheduledBackupRunEntry = {
      id: `sbk_${Date.now()}`,
      timestamp: nowIso,
      triggerSource,
      status: "SUCCESS",
      fileId: uploaded.id,
      fileName: uploaded.name,
      fileSizeBytes: uploaded.size,
      driveLink: uploaded.webViewLink,
      totalRecords: exported.totalRecords,
      keptCount,
      deletedCount,
      error: null,
    };

    const nextStatus: ScheduledBackupStatus = {
      madrasa_id: madrasaId,
      lastRunAt: nowIso,
      lastStatus: "SUCCESS",
      lastError: null,
      lastSuccessAt: nowIso,
      lastFileId: uploaded.id,
      lastFileName: uploaded.name,
      lastFileSizeBytes: uploaded.size,
      lastDriveLink: uploaded.webViewLink,
      lastKeptCount: keptCount,
      lastDeletedCount: deletedCount,
      recentRuns: [runEntry, ...(existingStatus?.recentRuns || [])].slice(0, 30),
      updatedAt: nowIso,
    };

    await persistStatus(madrasaId, nextStatus);

    await writeAudit({
      madrasaId,
      module: "settings",
      action: "SCHEDULED_BACKUP_COMPLETED",
      entityType: "scheduled_backup",
      entityId: uploaded.id,
      entityLabel: uploaded.name,
      summary: `অটোমেটিক Google Drive ব্যাকআপ সফল: ${uploaded.name} (${Math.round(uploaded.size / 1024)} KB, সংরক্ষিত ${keptCount}টি, পুরোনো মুছে ফেলা ${deletedCount}টি)`,
      newValue: {
        fileId: uploaded.id,
        fileName: uploaded.name,
        fileSizeBytes: uploaded.size,
        driveLink: uploaded.webViewLink,
        totalRecords: exported.totalRecords,
        keptCount,
        deletedCount,
      },
      severity: "INFO",
    }).catch(() => {});

    return {
      processedCount: 1,
      successCount: 1,
      failedCount: 0,
      summary: {
        fileId: uploaded.id,
        fileName: uploaded.name,
        fileSizeBytes: uploaded.size,
        driveLink: uploaded.webViewLink,
        totalRecords: exported.totalRecords,
        keptCount,
        deletedCount,
      },
    };
  } catch (err: any) {
    return recordFailure(err?.message || "অটোমেটিক ব্যাকআপ তৈরিতে ত্রুটি ঘটেছে।");
  }
}

const VERIFY_MAIN_TABLES: ReadonlyArray<{ table: string; labelBn: string }> = [
  { table: "students", labelBn: "শিক্ষার্থী" },
  { table: "classes", labelBn: "শ্রেণি / জামাত" },
  { table: "teachers", labelBn: "শিক্ষক" },
  { table: "student_fees", labelBn: "শিক্ষার্থী ফি ইনভয়েস" },
  { table: "expenses", labelBn: "খরচ" },
  { table: "attendance", labelBn: "হাজিরা" },
];

/**
 * Verifies the latest scheduled Google Drive backup WITHOUT restoring anything:
 * downloads the latest file, verifies JSON parse, v2 format, sha256 checksum,
 * strict madrasa_id tenant match, and compares row counts per main table vs live DB.
 */
export async function verifyLastScheduledBackup(
  madrasaId: string,
  deps?: {
    driveClient?: DriveClientAdapter;
    getConfig?: (madrasaId: string) => Promise<ScheduledBackupConfig>;
    getLiveCounts?: (madrasaId: string) => Promise<Record<string, number>>;
  }
): Promise<BackupVerificationReport> {
  const verifiedAt = new Date().toISOString();
  const drive = deps?.driveClient || defaultDriveClient;
  const loadConfig = deps?.getConfig || getScheduledBackupConfig;

  const emptyChecks = {
    jsonValid: false,
    formatValid: false,
    checksumValid: false,
    tenantMatches: false,
  };

  if (!drive.isConfigured()) {
    return {
      ok: false,
      verifiedAt,
      checks: emptyChecks,
      tableComparison: [],
      error: "Google Drive সার্ভিস অ্যাকাউন্ট কনফিগার করা নেই।",
    };
  }

  const config = await loadConfig(madrasaId);
  if (!config.drive_folder_id) {
    return {
      ok: false,
      verifiedAt,
      checks: emptyChecks,
      tableComparison: [],
      error: "এই মাদরাসার Google Drive Folder ID সেট করা নেই।",
    };
  }

  try {
    const files = await drive.listBackupFiles(config.drive_folder_id);
    if (files.length === 0) {
      return {
        ok: false,
        verifiedAt,
        checks: emptyChecks,
        tableComparison: [],
        error: "নির্ধারিত Google Drive ফোল্ডারে কোনো ব্যাকআপ ফাইল পাওয়া যায়নি।",
      };
    }

    const latest = files[0];
    const content = await drive.downloadFileContent(latest.id);

    let parsed: any;
    try {
      parsed = JSON.parse(content);
    } catch {
      return {
        ok: false,
        verifiedAt,
        file: latest,
        checks: emptyChecks,
        tableComparison: [],
        error: "সর্বশেষ ব্যাকআপ ফাইলটি বৈধ JSON নয়।",
      };
    }

    const formatValid = Boolean(
      parsed &&
        parsed.manifest &&
        parsed.data &&
        parsed.manifest.format === "qawmi_cloud_backup_v2"
    );

    const declaredChecksum = String(parsed?.manifest?.checksum || "");
    let checksumValid = false;
    if (formatValid && declaredChecksum.startsWith("sha256:")) {
      const recomputed =
        "sha256:" + createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex");
      checksumValid = recomputed === declaredChecksum;
    }

    const manifestMadrasaId = String(parsed?.manifest?.madrasa_id || "");
    const tenantMatches = Boolean(manifestMadrasaId && manifestMadrasaId === madrasaId);

    const liveCounts = deps?.getLiveCounts
      ? await deps.getLiveCounts(madrasaId)
      : await (async () => {
          const admin = await createAdminClient();
          const counts: Record<string, number> = {};
          await Promise.all(
            VERIFY_MAIN_TABLES.map(async ({ table }) => {
              const { count, error } = await admin
                .from(table)
                .select("id", { count: "exact", head: true })
                .eq("madrasa_id", madrasaId);
              counts[table] = error ? 0 : count || 0;
            })
          );
          return counts;
        })();

    const tableComparison: BackupVerificationTableRow[] = VERIFY_MAIN_TABLES.map(
      ({ table, labelBn }) => {
        const backupRows = parsed?.data?.[table];
        const backupCount = Array.isArray(backupRows) ? backupRows.length : 0;
        const liveCount = liveCounts[table] || 0;
        return {
          table,
          labelBn,
          backupCount,
          liveCount,
          diff: backupCount - liveCount,
        };
      }
    );

    const ok = formatValid && checksumValid && tenantMatches;

    return {
      ok,
      verifiedAt,
      file: latest,
      checks: {
        jsonValid: true,
        formatValid,
        checksumValid,
        tenantMatches,
      },
      manifestSummary: parsed?.manifest
        ? {
            madrasaId: manifestMadrasaId,
            madrasaName: String(parsed.manifest.madrasa_name || ""),
            generatedAt: String(parsed.manifest.generated_at || ""),
            totalRecords: Number(parsed.manifest.total_records || 0),
          }
        : undefined,
      tableComparison,
      ...(!tenantMatches
        ? { error: "ব্যাকআপ ফাইলটি অন্য মাদরাসার (madrasa_id মেলে না)!" }
        : !checksumValid
        ? { error: "ব্যাকআপ ফাইলের SHA-256 চেকসাম মেলে না — ফাইলটি ক্ষতিগ্রস্ত হতে পারে।" }
        : !formatValid
        ? { error: "ব্যাকআপ ফাইল ফরম্যাট অসামঞ্জস্যপূর্ণ।" }
        : {}),
    };
  } catch (err: any) {
    return {
      ok: false,
      verifiedAt,
      checks: emptyChecks,
      tableComparison: [],
      error: err?.message || "সর্বশেষ ব্যাকআপ যাচাই করা যায়নি।",
    };
  }
}

/**
 * Downloads a specific scheduled backup file from this madrasa's Drive folder
 * for loading into the existing manual restore flow. Refuses files outside the
 * madrasa's folder or belonging to another madrasa.
 */
export async function downloadScheduledBackupForRestore(
  madrasaId: string,
  fileId: string,
  deps?: {
    driveClient?: DriveClientAdapter;
    getConfig?: (madrasaId: string) => Promise<ScheduledBackupConfig>;
  }
): Promise<{
  ok: boolean;
  fileContent?: string;
  fileName?: string;
  error?: string;
}> {
  const drive = deps?.driveClient || defaultDriveClient;
  const loadConfig = deps?.getConfig || getScheduledBackupConfig;

  if (!drive.isConfigured()) {
    return { ok: false, error: "Google Drive কনফিগার করা নেই।" };
  }

  const config = await loadConfig(madrasaId);
  if (!config.drive_folder_id) {
    return { ok: false, error: "Google Drive Folder ID সেট করা নেই।" };
  }

  // Strictly verify fileId belongs to THIS madrasa's configured Drive folder
  const folderFiles = await drive.listBackupFiles(config.drive_folder_id);
  const target = folderFiles.find((f) => f.id === fileId);
  if (!target) {
    return {
      ok: false,
      error: "নির্বাচিত ফাইলটি এই মাদরাসার নির্ধারিত Google Drive ফোল্ডারে পাওয়া যায়নি।",
    };
  }

  const fileContent = await drive.downloadFileContent(target.id);
  let parsed: any;
  try {
    parsed = JSON.parse(fileContent);
  } catch {
    return { ok: false, error: "ডাউনলোডকৃত ব্যাকআপ ফাইলটি বৈধ JSON নয়।" };
  }

  if (String(parsed?.manifest?.madrasa_id || "") !== madrasaId) {
    return {
      ok: false,
      error: "অন্য প্রতিষ্ঠানের ব্যাকআপ ফাইল এখানে লোড বা রিস্টোর করা যাবে না।",
    };
  }

  return {
    ok: true,
    fileContent,
    fileName: target.name,
  };
}

// Keep unused import lint clean
export { ALL_BACKUP_MODULE_KEYS };
