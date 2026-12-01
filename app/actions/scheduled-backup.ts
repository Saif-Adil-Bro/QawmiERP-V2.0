"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingTableError } from "@/lib/audit-log";
import { changeAutomationList } from "@/lib/automation/setting-cas";
import { computeNextRunAt, DEFAULT_CRON_TIMEZONE } from "@/lib/automation/schedule-evaluator";
import { runTrackedCronJob } from "@/lib/automation/cron-auth";
import {
  getGoogleDriveConnectedIdentity,
  getGoogleDriveServiceAccountEmail,
  isGoogleDriveConfigured,
  listGoogleDriveFolderBackups,
  type DriveAuthMode,
  type DriveFileMeta,
} from "@/lib/backup/google-drive-client";
import {
  buildScheduledBackupCronExpression,
  downloadScheduledBackupForRestore,
  getScheduledBackupConfig,
  getScheduledBackupStatus,
  runScheduledBackupForMadrasa,
  saveScheduledBackupConfig,
  verifyLastScheduledBackup,
  type BackupVerificationReport,
  type ScheduledBackupConfig,
  type ScheduledBackupStatus,
} from "@/lib/backup/scheduled-backup-service";
import { analyzeBackupFile } from "@/app/actions/backup";

const FALLBACK_RULES_KEY = "automation_rules";

export interface ScheduledBackupState {
  driveConfigured: boolean;
  authMode: DriveAuthMode;
  connectedEmail: string | null;
  serviceAccountEmail: string | null;
  config: ScheduledBackupConfig;
  status: ScheduledBackupStatus | null;
}

async function syncScheduledBackupAutomationRule(
  madrasaId: string,
  config: ScheduledBackupConfig,
  userId?: string | null
) {
  const cronExpr = buildScheduledBackupCronExpression(
    config.schedule_hour_bdt,
    config.schedule_minute_bdt
  );
  const now = new Date();
  const nextRun = config.enabled
    ? computeNextRunAt(cronExpr, now, DEFAULT_CRON_TIMEZONE)
    : null;
  const nowIso = now.toISOString();

  const record = {
    madrasa_id: madrasaId,
    rule_key: "scheduled_backup",
    name: "Scheduled Off-Site Google Drive Backup",
    name_bn: "স্বয়ংক্রিয় Google Drive অফ-সাইট ব্যাকআপ",
    description:
      "প্রতিদিন নির্ধারিত সময়ে এই মাদরাসার সম্পূর্ণ ডাটাবেজ Google Drive ফোল্ডারে সংরক্ষণ করে।",
    cron_expression: cronExpr,
    is_enabled: config.enabled,
    config: {
      timezone: DEFAULT_CRON_TIMEZONE,
      destination: "google_drive",
      retention_days: config.retention_days,
    },
    next_run_at: nextRun ? nextRun.toISOString() : null,
    created_by: userId || null,
    updated_at: nowIso,
  };

  const admin = await createAdminClient();
  const { error } = await admin
    .from("automation_rules")
    .upsert(record, { onConflict: "madrasa_id,rule_key" });

  if (!error) return;

  if (isMissingTableError(error)) {
    await changeAutomationList(madrasaId, FALLBACK_RULES_KEY, (stored) => {
      const list = [...stored];
      const idx = list.findIndex((r) => r.rule_key === "scheduled_backup");
      if (idx < 0) list.push(record);
      else list[idx] = { ...list[idx], ...record };
      return list;
    });
    return;
  }

  throw new Error(error.message);
}

export async function getScheduledBackupStateAction(): Promise<{
  success: boolean;
  data?: ScheduledBackupState;
  error?: string;
}> {
  const authz = await writeGuard("backup");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  try {
    const [config, status, identity] = await Promise.all([
      getScheduledBackupConfig(authz.madrasaId),
      getScheduledBackupStatus(authz.madrasaId),
      getGoogleDriveConnectedIdentity(),
    ]);

    return {
      success: true,
      data: {
        driveConfigured: identity.mode !== "none",
        authMode: identity.mode,
        connectedEmail: identity.email,
        serviceAccountEmail: getGoogleDriveServiceAccountEmail(),
        config,
        status,
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "শিডিউলড ব্যাকআপ তথ্য পড়া যায়নি।",
    };
  }
}

export async function saveScheduledBackupConfigAction(input: {
  enabled: boolean;
  drive_folder_id: string;
  schedule_hour_bdt: number;
  schedule_minute_bdt: number;
  retention_days: number;
}): Promise<{
  success: boolean;
  config?: ScheduledBackupConfig;
  error?: string;
}> {
  const authz = await writeGuard("backup");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  const trimmedFolderId = String(input.drive_folder_id || "").trim();
  if (input.enabled && !trimmedFolderId) {
    return {
      success: false,
      error: "অটোমেটিক ব্যাকআপ চালু করতে Google Drive Folder ID প্রদান করুন।",
    };
  }

  try {
    const saved = await saveScheduledBackupConfig(authz.madrasaId, {
      enabled: Boolean(input.enabled),
      drive_folder_id: trimmedFolderId,
      schedule_hour_bdt: input.schedule_hour_bdt,
      schedule_minute_bdt: input.schedule_minute_bdt,
      retention_days: input.retention_days,
    });

    await syncScheduledBackupAutomationRule(authz.madrasaId, saved, authz.userId);

    const hh = String(saved.schedule_hour_bdt).padStart(2, "0");
    const mm = String(saved.schedule_minute_bdt).padStart(2, "0");

    await authz.logAudit({
      module: "settings",
      action: "SCHEDULED_BACKUP_CONFIG_UPDATED",
      entityType: "scheduled_backup",
      entityId: authz.madrasaId,
      summary: `অটোমেটিক ব্যাকআপ সেটিংস আপডেট (${saved.enabled ? "চালু" : "বন্ধ"}, প্রতিদিন ${hh}:${mm} BDT, রিটেনশন ${saved.retention_days} কপি)`,
      newValue: {
        enabled: saved.enabled,
        drive_folder_id: saved.drive_folder_id,
        schedule_hour_bdt: saved.schedule_hour_bdt,
        schedule_minute_bdt: saved.schedule_minute_bdt,
        retention_days: saved.retention_days,
      },
    });

    revalidatePath("/dashboard/settings/backup");
    revalidatePath("/dashboard/settings/automation");

    return { success: true, config: saved };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "শিডিউলড ব্যাকআপ সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }
}

export async function runScheduledBackupNowAction(): Promise<{
  success: boolean;
  status?: ScheduledBackupStatus | null;
  error?: string;
}> {
  const authz = await writeGuard("backup");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  try {
    const res = await runTrackedCronJob("scheduled_backup", authz.madrasaId, "manual", () =>
      runScheduledBackupForMadrasa(authz.madrasaId!, "manual")
    );
    const freshStatus = await getScheduledBackupStatus(authz.madrasaId);

    revalidatePath("/dashboard/settings/backup");
    revalidatePath("/dashboard");

    if (!res.ok || res.status === "FAILED") {
      const errMsg =
        (res.summary as any)?.error ||
        (res as any)?.error ||
        freshStatus?.lastError ||
        "অটোমেটিক Google Drive ব্যাকআপ ব্যর্থ হয়েছে।";
      return { success: false, status: freshStatus, error: String(errMsg) };
    }

    return { success: true, status: freshStatus };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "ব্যাকআপ রান করতে ত্রুটি হয়েছে।",
    };
  }
}

export async function verifyLastScheduledBackupAction(): Promise<{
  success: boolean;
  report?: BackupVerificationReport;
  error?: string;
}> {
  const authz = await writeGuard("backup");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  try {
    const report = await verifyLastScheduledBackup(authz.madrasaId);
    return { success: report.ok, report, error: report.error };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "সর্বশেষ ব্যাকআপ যাচাই করা যায়নি।",
    };
  }
}

export async function listScheduledDriveBackupsAction(): Promise<{
  success: boolean;
  files: DriveFileMeta[];
  error?: string;
}> {
  const authz = await writeGuard("backup");
  if (!authz.allowed) return { success: false, files: [], error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, files: [], error: "মাদরাসা পাওয়া যায়নি।" };

  if (!isGoogleDriveConfigured()) {
    return { success: true, files: [] };
  }

  try {
    const config = await getScheduledBackupConfig(authz.madrasaId);
    if (!config.drive_folder_id) {
      return { success: true, files: [] };
    }
    const files = await listGoogleDriveFolderBackups(config.drive_folder_id);
    return { success: true, files };
  } catch (err: any) {
    return {
      success: false,
      files: [],
      error: err?.message || "Google Drive ব্যাকআপ তালিকা লোড করা যায়নি।",
    };
  }
}

export async function loadScheduledBackupForRestoreAction(fileId: string): Promise<{
  success: boolean;
  fileName?: string;
  analysis?: Awaited<ReturnType<typeof analyzeBackupFile>>;
  error?: string;
}> {
  const authz = await writeGuard("backup");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  if (!fileId || typeof fileId !== "string") {
    return { success: false, error: "সঠিক ফাইল আইডি প্রদান করুন।" };
  }

  try {
    const downloaded = await downloadScheduledBackupForRestore(authz.madrasaId, fileId);
    if (!downloaded.ok || !downloaded.fileContent) {
      return {
        success: false,
        error: downloaded.error || "Google Drive থেকে ব্যাকআপ ফাইল ডাউনলোড করা যায়নি।",
      };
    }

    const analysis = await analyzeBackupFile(downloaded.fileContent);
    if (!analysis.isValid) {
      return {
        success: false,
        error: analysis.error || "ডাউনলোডকৃত ব্যাকআপ ফাইলটি যাচাইয়ে উত্তীর্ণ হয়নি।",
      };
    }

    return {
      success: true,
      fileName: downloaded.fileName || "scheduled_backup.json",
      analysis,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "রিস্টোরের জন্য শিডিউলড ব্যাকআপ লোড করা যায়নি।",
    };
  }
}
