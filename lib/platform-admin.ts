/**
 * Pure domain helpers & types for the Platform Admin Panel (/platform).
 * Zero Next.js / DB side effects — safe to import anywhere and unit-test directly.
 */

export type PlatformMadrasaStatus = "active" | "suspended";

/**
 * Exact Bengali message shown when a user belonging to a suspended madrasa
 * attempts to log in (web or mobile) or call a protected tenant action.
 */
export const SUSPENDED_ACCOUNT_MESSAGE_BN =
  "এই প্রতিষ্ঠানের অ্যাকাউন্ট সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে কর্তৃপক্ষের সাথে যোগাযোগ করুন।";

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
}

export interface PlatformOverviewData {
  schemaReady: boolean;
  totals: {
    madrasas: number;
    active_madrasas: number;
    suspended_madrasas: number;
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
  return s === "suspended" ? "suspended" : "active";
}

export function isMadrasaSuspended(rawStatus: unknown): boolean {
  return normalizePlatformStatus(rawStatus) === "suspended";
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
  search?: string;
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

  const query = String(params.search || "").trim().toLowerCase();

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
      };
    })
    .filter((row) => {
      if (!query) return true;
      return (
        row.name.toLowerCase().includes(query) ||
        (row.website.slug || "").toLowerCase().includes(query)
      );
    })
    .sort((a, b) => {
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
  let students = 0;
  let teachers = 0;
  let classes = 0;
  let registrationsThisMonth = 0;

  for (const r of rows) {
    if (r.platform_status === "suspended") suspended += 1;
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
    })),
  };
}
