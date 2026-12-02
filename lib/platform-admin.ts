/**
 * Pure domain helpers & types for the Platform Admin Panel (/platform).
 * Zero Next.js / DB side effects — safe to import anywhere and unit-test directly.
 */

export type PlatformMadrasaStatus = "active" | "suspended" | "pending" | "rejected";

/**
 * Exact Bengali messages shown when a user belonging to a non-active madrasa
 * attempts to log in (web or mobile) or call a protected tenant action.
 */
export const SUSPENDED_ACCOUNT_MESSAGE_BN =
  "এই প্রতিষ্ঠানের অ্যাকাউন্ট সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে কর্তৃপক্ষের সাথে যোগাযোগ করুন।";

export const PENDING_ACCOUNT_MESSAGE_BN =
  "আপনার প্রতিষ্ঠানের নিবন্ধন অনুমোদনের অপেক্ষায় আছে। অনুমোদন সম্পন্ন হলে লগইন করতে পারবেন।";

export const REJECTED_ACCOUNT_MESSAGE_BN =
  "আপনার প্রতিষ্ঠানের নিবন্ধন অনুমোদিত হয়নি। অনুগ্রহ করে কর্তৃপক্ষের সাথে যোগাযোগ করুন।";

export const REGISTRATION_PENDING_NOTICE_BN =
  "আপনার নিবন্ধন গৃহীত হয়েছে। প্ল্যাটফর্ম কর্তৃপক্ষের অনুমোদনের পর লগইন করতে পারবেন।";

export const PLATFORM_STATUS_LABEL_BN: Record<PlatformMadrasaStatus, string> = {
  active: "সক্রিয়",
  suspended: "স্থগিত",
  pending: "অপেক্ষমাণ",
  rejected: "প্রত্যাখ্যাত",
};

export const PLATFORM_ADMIN_ROLES_PREVIEW = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "nazime_talimat",
]);

export interface PlatformAdminActor {
  userId: string;
  email: string;
  fullName: string;
  madrasaId: string | null;
}

export interface PlatformAuthCheck {
  authorized: boolean;
  schemaReady: boolean;
  actor: PlatformAdminActor | null;
}

export interface PlatformBackupSummary {
  status: "success" | "failed" | "never";
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  errorMessage: string | null;
}

export interface PlatformWebsiteSummary {
  enabled: boolean;
  slug: string | null;
}

export interface PlatformApplicantInfo {
  full_name: string;
  email: string;
}

export interface PlatformMadrasaRow {
  id: string;
  name: string;
  created_at: string | null;
  platform_status: PlatformMadrasaStatus;
  student_count: number;
  teacher_count: number;
  class_count: number;
  branch_count: number;
  website: PlatformWebsiteSummary;
  backup: PlatformBackupSummary;
  applicant?: PlatformApplicantInfo | null;
}

export interface PlatformOverviewData {
  schemaReady: boolean;
  totals: {
    madrasas: number;
    active_madrasas: number;
    suspended_madrasas: number;
    pending_madrasas: number;
    rejected_madrasas: number;
    students: number;
    teachers: number;
    classes: number;
    registrations_this_month: number;
  };
  recent_madrasas: Array<{
    id: string;
    name: string;
    created_at: string | null;
    platform_status: PlatformMadrasaStatus;
    student_count: number;
    teacher_count: number;
    applicant?: PlatformApplicantInfo | null;
  }>;
}

export interface PlatformMadrasaDetailData {
  schemaReady: boolean;
  madrasa: {
    id: string;
    name: string;
    address: string;
    phone: string;
    email: string;
    logo_url: string;
    created_at: string | null;
    platform_status: PlatformMadrasaStatus;
  };
  counts: {
    students: number;
    teachers: number;
    classes: number;
    branches: number;
  };
  admins: Array<{
    id: string;
    full_name: string;
    email: string;
    role: string;
    created_at?: string | null;
  }>;
  branches: Array<{
    id: string;
    name: string;
    name_bn: string;
    name_en: string;
    is_main: boolean;
    is_active: boolean;
  }>;
  website: PlatformWebsiteSummary;
  backup: PlatformBackupSummary;
  queryErrors?: {
    branches?: string | null;
    admins?: string | null;
  };
}

export function normalizePlatformStatus(raw: unknown): PlatformMadrasaStatus {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "suspended") return "suspended";
  if (s === "pending") return "pending";
  if (s === "rejected") return "rejected";
  return "active";
}

export function isMadrasaSuspended(rawStatus: unknown): boolean {
  return normalizePlatformStatus(rawStatus) === "suspended";
}

export function getPlatformAccessBlockMessage(
  status: PlatformMadrasaStatus
): string | null {
  if (status === "suspended") return SUSPENDED_ACCOUNT_MESSAGE_BN;
  if (status === "pending") return PENDING_ACCOUNT_MESSAGE_BN;
  if (status === "rejected") return REJECTED_ACCOUNT_MESSAGE_BN;
  return null;
}

export function getPlatformAccessBlockCode(
  status: PlatformMadrasaStatus
): "MADRASA_SUSPENDED" | "MADRASA_PENDING" | "MADRASA_REJECTED" | null {
  if (status === "suspended") return "MADRASA_SUSPENDED";
  if (status === "pending") return "MADRASA_PENDING";
  if (status === "rejected") return "MADRASA_REJECTED";
  return null;
}

/**
 * Detects Postgres/PostgREST errors indicating the Round 12 columns
 * (`is_platform_admin` or `platform_status`) have not been migrated yet.
 */
export function isPlatformSchemaMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; details?: string; hint?: string };
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  if (code === "42703" || code === "PGRST204") {
    return text.includes("is_platform_admin") || text.includes("platform_status") || text.includes("column");
  }
  return (
    (text.includes("is_platform_admin") || text.includes("platform_status")) &&
    (text.includes("does not exist") || text.includes("schema cache") || text.includes("could not find"))
  );
}

/**
 * Detects Postgres check-constraint violation (23514) when writing 'pending' or
 * 'rejected' before Round 13 SQL (`supabase_round13_platform_approval_migration.sql`)
 * has widened `madrasas_platform_status_check`.
 */
export function isPlatformCheckConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; details?: string; hint?: string };
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  if (code === "23514") return true;
  return (
    text.includes("madrasas_platform_status_check") ||
    (text.includes("check constraint") && text.includes("platform_status"))
  );
}

/**
 * Computes the YYYY-MM prefix for Asia/Dhaka (BDT, UTC+6) so "registrations
 * this month" aligns with Bangladesh local calendar months.
 */
export function getDhakaYearMonth(date: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value || "";
    const m = parts.find((p) => p.type === "month")?.value || "";
    if (y && m) return `${y}-${m}`;
  } catch {
    // fallback below
  }
  const shifted = new Date(date.getTime() + 6 * 60 * 60 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function isSameDhakaMonth(isoDate: string | null | undefined, now: Date = new Date()): boolean {
  if (!isoDate) return false;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return false;
  return getDhakaYearMonth(parsed) === getDhakaYearMonth(now);
}

/**
 * Parses `ScheduledBackupStatus` stored in `madrasa_settings` under
 * `namespace = 'backup'`, `setting_key = 'scheduled_backup_status'`
 * (see `lib/backup/scheduled-backup-service.ts`).
 */
export function parseBackupSummary(settingValue: unknown): PlatformBackupSummary {
  if (!settingValue || typeof settingValue !== "object") {
    return { status: "never", lastRunAt: null, lastSuccessAt: null, errorMessage: null };
  }
  const v = settingValue as Record<string, unknown>;
  const rawStatus = String(
    v.lastStatus ?? v.last_status ?? v.status ?? ""
  )
    .trim()
    .toLowerCase();
  const lastRunAt =
    typeof v.lastRunAt === "string"
      ? v.lastRunAt
      : typeof v.last_run_at === "string"
        ? v.last_run_at
        : null;
  const lastSuccessAt =
    typeof v.lastSuccessAt === "string"
      ? v.lastSuccessAt
      : typeof v.last_success_at === "string"
        ? v.last_success_at
        : null;
  const rawError = v.lastError ?? v.last_error;
  const errorMessage =
    typeof rawError === "string" && rawError.trim() ? rawError.trim() : null;

  if (rawStatus === "success" || rawStatus === "ok" || rawStatus === "completed") {
    return {
      status: "success",
      lastRunAt,
      lastSuccessAt: lastSuccessAt || lastRunAt,
      errorMessage: null,
    };
  }
  if (rawStatus === "failed" || rawStatus === "error") {
    return { status: "failed", lastRunAt, lastSuccessAt, errorMessage };
  }
  if (lastSuccessAt) {
    return {
      status: "success",
      lastRunAt: lastRunAt || lastSuccessAt,
      lastSuccessAt,
      errorMessage: null,
    };
  }
  return { status: "never", lastRunAt, lastSuccessAt, errorMessage };
}

export function parseWebsiteSummary(settingValue: unknown): PlatformWebsiteSummary {
  if (!settingValue || typeof settingValue !== "object") {
    return { enabled: false, slug: null };
  }
  const v = settingValue as Record<string, unknown>;
  const enabled = Boolean(v.enabled);
  const slug = typeof v.slug === "string" && v.slug.trim() ? v.slug.trim().toLowerCase() : null;
  return { enabled, slug };
}

/**
 * Pure aggregation builder used by both `/platform` overview and `/platform/madrasas`
 * list (and directly unit-testable with multi-tenant fixtures).
 */
export function buildPlatformMadrasaRows(params: {
  madrasas: Array<{ id: string; name?: string | null; created_at?: string | null; platform_status?: string | null }>;
  students: Array<{ madrasa_id?: string | null }>;
  teachers: Array<{ madrasa_id?: string | null }>;
  classes: Array<{ madrasa_id?: string | null }>;
  branches: Array<{ madrasa_id?: string | null }>;
  websiteSettings: Array<{ madrasa_id?: string | null; setting_value?: unknown; updated_at?: string | null }>;
  backupSettings: Array<{ madrasa_id?: string | null; setting_value?: unknown; updated_at?: string | null }>;
  adminUsers?: Array<{ madrasa_id?: string | null; full_name?: string | null; email?: string | null; role?: string | null }>;
  search?: string;
  statusFilter?: PlatformMadrasaStatus | "all";
}): PlatformMadrasaRow[] {
  const countBy = (rows: Array<{ madrasa_id?: string | null }>) => {
    const map = new Map<string, number>();
    for (const r of rows) {
      const mid = String(r?.madrasa_id || "").trim();
      if (!mid) continue;
      map.set(mid, (map.get(mid) || 0) + 1);
    }
    return map;
  };

  const studentCounts = countBy(params.students);
  const teacherCounts = countBy(params.teachers);
  const classCounts = countBy(params.classes);
  const branchCounts = countBy(params.branches);

  const websiteMap = new Map<string, PlatformWebsiteSummary>();
  for (const row of params.websiteSettings) {
    const mid = String(row?.madrasa_id || "").trim();
    if (mid && !websiteMap.has(mid)) {
      websiteMap.set(mid, parseWebsiteSummary(row.setting_value));
    }
  }

  const backupMap = new Map<string, PlatformBackupSummary>();
  for (const row of params.backupSettings) {
    const mid = String(row?.madrasa_id || "").trim();
    if (mid && !backupMap.has(mid)) {
      backupMap.set(mid, parseBackupSummary(row.setting_value));
    }
  }

  const applicantMap = new Map<string, PlatformApplicantInfo>();
  for (const u of params.adminUsers || []) {
    const mid = String(u?.madrasa_id || "").trim();
    const role = String(u?.role || "").trim().toLowerCase();
    if (!mid || !PLATFORM_ADMIN_ROLES_PREVIEW.has(role)) continue;
    if (!applicantMap.has(mid)) {
      applicantMap.set(mid, {
        full_name: String(u.full_name || "—").trim(),
        email: String(u.email || "—").trim(),
      });
    }
  }

  const query = String(params.search || "").trim().toLowerCase();
  const statusFilter = params.statusFilter && params.statusFilter !== "all" ? params.statusFilter : null;

  const rows: PlatformMadrasaRow[] = params.madrasas
    .map((m) => {
      const id = String(m.id);
      const name = String(m.name || "নামবিহীন মাদরাসা").trim();
      return {
        id,
        name,
        created_at: m.created_at || null,
        platform_status: normalizePlatformStatus(m.platform_status),
        student_count: studentCounts.get(id) || 0,
        teacher_count: teacherCounts.get(id) || 0,
        class_count: classCounts.get(id) || 0,
        branch_count: branchCounts.get(id) || 0,
        website: websiteMap.get(id) || { enabled: false, slug: null },
        backup: backupMap.get(id) || {
          status: "never",
          lastRunAt: null,
          lastSuccessAt: null,
          errorMessage: null,
        },
        applicant: applicantMap.get(id) || null,
      };
    })
    .filter((row) => {
      if (statusFilter && row.platform_status !== statusFilter) return false;
      if (!query) return true;
      return (
        row.name.toLowerCase().includes(query) ||
        (row.website.slug || "").toLowerCase().includes(query) ||
        (row.applicant?.email || "").toLowerCase().includes(query) ||
        (row.applicant?.full_name || "").toLowerCase().includes(query)
      );
    })
    .sort((a, b) => {
      // Surface pending registrations first so the operator sees the queue immediately
      const pa = a.platform_status === "pending" ? 0 : 1;
      const pb = b.platform_status === "pending" ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return tb - ta;
    });

  return rows;
}

export function buildPlatformOverview(
  rows: PlatformMadrasaRow[],
  schemaReady: boolean,
  now: Date = new Date()
): PlatformOverviewData {
  let active = 0;
  let suspended = 0;
  let pending = 0;
  let rejected = 0;
  let students = 0;
  let teachers = 0;
  let classes = 0;
  let registrationsThisMonth = 0;

  for (const r of rows) {
    if (r.platform_status === "suspended") suspended += 1;
    else if (r.platform_status === "pending") pending += 1;
    else if (r.platform_status === "rejected") rejected += 1;
    else active += 1;
    students += r.student_count;
    teachers += r.teacher_count;
    classes += r.class_count;
    if (isSameDhakaMonth(r.created_at, now)) {
      registrationsThisMonth += 1;
    }
  }

  return {
    schemaReady,
    totals: {
      madrasas: rows.length,
      active_madrasas: active,
      suspended_madrasas: suspended,
      pending_madrasas: pending,
      rejected_madrasas: rejected,
      students,
      teachers,
      classes,
      registrations_this_month: registrationsThisMonth,
    },
    recent_madrasas: rows.slice(0, 8).map((r) => ({
      id: r.id,
      name: r.name,
      created_at: r.created_at,
      platform_status: r.platform_status,
      student_count: r.student_count,
      teacher_count: r.teacher_count,
      applicant: r.applicant || null,
    })),
  };
}
