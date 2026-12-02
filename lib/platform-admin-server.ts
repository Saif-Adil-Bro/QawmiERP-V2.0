import { createAdminClient } from "@/lib/supabase/admin";
import { getWebAppSession } from "@/lib/supabase/server";
import { logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import {
  buildPlatformMadrasaRows,
  buildPlatformOverview,
  isMadrasaSuspended,
  isPlatformSchemaMissingError,
  normalizePlatformStatus,
  parseBackupSummary,
  parseWebsiteSummary,
  PLATFORM_ADMIN_ROLES_PREVIEW,
  type PlatformAdminActor,
  type PlatformAuthCheck,
  type PlatformMadrasaDetailData,
  type PlatformMadrasaRow,
  type PlatformMadrasaStatus,
  type PlatformOverviewData,
} from "@/lib/platform-admin";

/**
 * Checks whether a specific user ID has the platform-level `is_platform_admin` flag.
 * Pre-migration safe: if the column does not exist yet, returns `schemaReady: false`
 * and `authorized: false` without throwing.
 */
export async function checkPlatformAdminForUser(
  userId: string,
  fallbackEmail?: string | null,
  dbClient?: any
): Promise<PlatformAuthCheck> {
  if (!userId) {
    return { authorized: false, schemaReady: true, actor: null };
  }
  const db = dbClient || (await createAdminClient());
  const { data, error } = await db
    .from("users")
    .select("id, email, full_name, madrasa_id, is_platform_admin")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    if (isPlatformSchemaMissingError(error)) {
      return { authorized: false, schemaReady: false, actor: null };
    }
    return { authorized: false, schemaReady: true, actor: null };
  }

  if (!data || data.is_platform_admin !== true) {
    return { authorized: false, schemaReady: true, actor: null };
  }

  return {
    authorized: true,
    schemaReady: true,
    actor: {
      userId: String(data.id),
      email: String(data.email || fallbackEmail || "").trim(),
      fullName: String(data.full_name || data.email || "Platform Admin").trim(),
      madrasaId: data.madrasa_id ? String(data.madrasa_id) : null,
    },
  };
}

/**
 * Verifies the current web session belongs to a platform admin.
 * Madrasa roles (including `super_admin`) are NEVER granted platform access.
 */
export async function requirePlatformAdmin(
  sessionOverride?: { user: { id: string; email?: string | null } } | null,
  dbClient?: any
): Promise<PlatformAuthCheck> {
  let user: { id: string; email?: string | null } | null = null;
  if (sessionOverride !== undefined) {
    user = sessionOverride?.user ?? null;
  } else {
    try {
      const verified = await getWebAppSession();
      user = verified?.user ?? null;
    } catch {
      return { authorized: false, schemaReady: true, actor: null };
    }
  }

  if (!user?.id) {
    return { authorized: false, schemaReady: true, actor: null };
  }

  return checkPlatformAdminForUser(user.id, user.email, dbClient);
}

/**
 * Fast, pre-migration-safe check used by login and session guards so platform
 * admins are never locked out even if their own linked madrasa is suspended.
 */
export async function isUserPlatformAdmin(
  userId: string,
  dbClient?: any
): Promise<boolean> {
  if (!userId) return false;
  try {
    const res = await checkPlatformAdminForUser(userId, null, dbClient);
    return res.authorized;
  } catch {
    return false;
  }
}

/**
 * Pre-migration-safe check for whether a madrasa is currently suspended.
 * If the `platform_status` column has not been migrated yet, returns `false`
 * so existing tenant logins, dashboards, and public websites continue working.
 */
export async function isMadrasaSuspendedById(
  madrasaId: string | null | undefined,
  dbClient?: any
): Promise<boolean> {
  if (!madrasaId) return false;
  try {
    const db = dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("madrasas")
      .select("id, platform_status")
      .eq("id", madrasaId)
      .maybeSingle();

    if (error) {
      if (isPlatformSchemaMissingError(error)) return false;
      return false;
    }
    return isMadrasaSuspended((data as any)?.platform_status);
  } catch {
    return false;
  }
}

async function safeSelectRows<T = any>(
  queryFn: () => Promise<{ data: T[] | null; error: any }>
): Promise<T[]> {
  try {
    const { data, error } = await queryFn();
    if (error || !Array.isArray(data)) return [];
    return data;
  } catch {
    return [];
  }
}

export async function getPlatformMadrasasList(
  search?: string,
  dbClient?: any
): Promise<{ schemaReady: boolean; rows: PlatformMadrasaRow[] }> {
  const db = dbClient || (await createAdminClient());

  let schemaReady = true;
  let madrasas: Array<{
    id: string;
    name?: string | null;
    created_at?: string | null;
    platform_status?: string | null;
  }> = [];

  const firstTry = await db
    .from("madrasas")
    .select("id, name, created_at, platform_status")
    .order("created_at", { ascending: false });

  if (firstTry.error) {
    if (isPlatformSchemaMissingError(firstTry.error)) {
      schemaReady = false;
      const fallback = await db
        .from("madrasas")
        .select("id, name, created_at")
        .order("created_at", { ascending: false });
      madrasas = Array.isArray(fallback.data) ? fallback.data : [];
    } else {
      madrasas = [];
    }
  } else {
    madrasas = Array.isArray(firstTry.data) ? firstTry.data : [];
  }

  const [students, teachers, classes, branches, websiteSettings, backupSettings] =
    await Promise.all([
      safeSelectRows(() => db.from("students").select("madrasa_id")),
      safeSelectRows(() => db.from("teachers").select("madrasa_id")),
      safeSelectRows(() => db.from("classes").select("madrasa_id")),
      safeSelectRows(() => db.from("branches").select("madrasa_id")),
      safeSelectRows(() =>
        db
          .from("madrasa_settings")
          .select("madrasa_id, setting_value, updated_at")
          .eq("namespace", "website")
          .eq("setting_key", "public_website_config")
          .order("updated_at", { ascending: false })
      ),
      safeSelectRows(() =>
        db
          .from("madrasa_settings")
          .select("madrasa_id, setting_value, updated_at")
          .eq("namespace", "backup")
          .eq("setting_key", "scheduled_backup_status")
          .order("updated_at", { ascending: false })
      ),
    ]);

  const rows = buildPlatformMadrasaRows({
    madrasas,
    students,
    teachers,
    classes,
    branches,
    websiteSettings,
    backupSettings,
    search,
  });

  return { schemaReady, rows };
}

export async function getPlatformOverviewData(
  dbClient?: any,
  now: Date = new Date()
): Promise<PlatformOverviewData> {
  const { schemaReady, rows } = await getPlatformMadrasasList(undefined, dbClient);
  return buildPlatformOverview(rows, schemaReady, now);
}

async function selectRowsTracked<T = any>(
  label: string,
  queryFn: () => Promise<{ data: T[] | null; error: any }>
): Promise<{ rows: T[]; error: string | null }> {
  try {
    const { data, error } = await queryFn();
    if (error) {
      const msg = [error.code, error.message].filter(Boolean).join(": ") || String(error);
      console.error(`[platform-admin] Query failed (${label}):`, msg);
      return { rows: [], error: msg };
    }
    return { rows: Array.isArray(data) ? data : [], error: null };
  } catch (err: any) {
    const msg = err?.message || String(err);
    console.error(`[platform-admin] Query threw (${label}):`, msg);
    return { rows: [], error: msg };
  }
}

export async function getPlatformMadrasaDetail(
  madrasaId: string,
  dbClient?: any
): Promise<PlatformMadrasaDetailData | null> {
  if (!madrasaId) return null;
  const db = dbClient || (await createAdminClient());

  let schemaReady = true;
  let madrasaRow: any = null;

  const firstTry = await db
    .from("madrasas")
    .select("id, name, address, phone, email, logo_url, created_at, platform_status")
    .eq("id", madrasaId)
    .maybeSingle();

  if (firstTry.error) {
    if (isPlatformSchemaMissingError(firstTry.error)) {
      schemaReady = false;
      const fallback = await db
        .from("madrasas")
        .select("id, name, address, phone, email, logo_url, created_at")
        .eq("id", madrasaId)
        .maybeSingle();
      madrasaRow = fallback.data || null;
    } else {
      return null;
    }
  } else {
    madrasaRow = firstTry.data || null;
  }

  if (!madrasaRow?.id) return null;

  let logoUrl = String(madrasaRow.logo_url || "").trim();
  if (!logoUrl) {
    try {
      const { data: pub } = db.storage
        .from("logos")
        .getPublicUrl(`madrasa_logo_${madrasaRow.id}.png`);
      if (pub?.publicUrl) logoUrl = pub.publicUrl;
    } catch {
      // non-fatal
    }
  }

  const [students, teachers, classes, branchesRes, usersRes, websiteSetting, backupSetting] =
    await Promise.all([
      safeSelectRows(() => db.from("students").select("id").eq("madrasa_id", madrasaId)),
      safeSelectRows(() => db.from("teachers").select("id").eq("madrasa_id", madrasaId)),
      safeSelectRows(() => db.from("classes").select("id").eq("madrasa_id", madrasaId)),
      selectRowsTracked("detail.branches", () =>
        db
          .from("branches")
          .select("id, name_bn, name_en, is_main, is_active")
          .eq("madrasa_id", madrasaId)
          .order("is_main", { ascending: false })
      ),
      selectRowsTracked("detail.users", () =>
        db
          .from("users")
          .select("id, full_name, email, role, created_at")
          .eq("madrasa_id", madrasaId)
          .order("created_at", { ascending: true })
      ),
      safeSelectRows(() =>
        db
          .from("madrasa_settings")
          .select("setting_value, updated_at")
          .eq("madrasa_id", madrasaId)
          .eq("namespace", "website")
          .eq("setting_key", "public_website_config")
          .order("updated_at", { ascending: false })
          .limit(1)
      ),
      safeSelectRows(() =>
        db
          .from("madrasa_settings")
          .select("setting_value, updated_at")
          .eq("madrasa_id", madrasaId)
          .eq("namespace", "backup")
          .eq("setting_key", "scheduled_backup_status")
          .order("updated_at", { ascending: false })
          .limit(1)
      ),
    ]);

  const branches = branchesRes.rows;
  const users = usersRes.rows;

  const admins = users
    .filter((u: any) =>
      PLATFORM_ADMIN_ROLES_PREVIEW.has(String(u?.role || "").trim().toLowerCase())
    )
    .map((u: any) => ({
      id: String(u.id),
      full_name: String(u.full_name || "—").trim(),
      email: String(u.email || "—").trim(),
      role: String(u.role || "admin").trim(),
      created_at: u.created_at || null,
    }));

  const queryErrors =
    branchesRes.error || usersRes.error
      ? {
          branches: branchesRes.error,
          admins: usersRes.error,
        }
      : undefined;

  return {
    schemaReady,
    madrasa: {
      id: String(madrasaRow.id),
      name: String(madrasaRow.name || "নামবিহীন মাদরাসা").trim(),
      address: String(madrasaRow.address || "").trim(),
      phone: String(madrasaRow.phone || "").trim(),
      email: String(madrasaRow.email || "").trim(),
      logo_url: logoUrl,
      created_at: madrasaRow.created_at || null,
      platform_status: normalizePlatformStatus(madrasaRow.platform_status),
    },
    counts: {
      students: students.length,
      teachers: teachers.length,
      classes: classes.length,
      branches: branches.length,
    },
    admins,
    branches: branches.map((b: any) => {
      const nameBn = String(b.name_bn || "").trim();
      const nameEn = String(b.name_en || "").trim();
      return {
        id: String(b.id),
        name: nameBn || nameEn || "শাখা",
        name_bn: nameBn,
        name_en: nameEn,
        is_main: Boolean(b.is_main),
        is_active: b.is_active !== false,
      };
    }),
    website: parseWebsiteSummary(websiteSetting[0]?.setting_value),
    backup: parseBackupSummary(backupSetting[0]?.setting_value),
    ...(queryErrors ? { queryErrors } : {}),
  };
}

export interface SetPlatformStatusResult {
  ok: boolean;
  previousStatus?: PlatformMadrasaStatus;
  nextStatus?: PlatformMadrasaStatus;
  websiteSlug?: string | null;
  schemaMissing?: boolean;
  error?: string;
}

/**
 * Updates `madrasas.platform_status` ('active' <-> 'suspended') and records an
 * immutable entry in `system_audit_logs` naming the platform admin actor.
 */
export async function setMadrasaPlatformStatus(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    nextStatus: PlatformMadrasaStatus;
    reason?: string;
  },
  dbClient?: any,
  auditWriter: (input: AuditEventInput) => Promise<unknown> = logAuditEvent
): Promise<SetPlatformStatusResult> {
  const { actor, madrasaId, nextStatus, reason } = params;
  if (!madrasaId) {
    return { ok: false, error: "মাদরাসা আইডি সঠিক নয়।" };
  }
  if (nextStatus !== "active" && nextStatus !== "suspended") {
    return { ok: false, error: "অবৈধ স্ট্যাটাস।" };
  }

  const db = dbClient || (await createAdminClient());
  const { data: current, error: readError } = await db
    .from("madrasas")
    .select("id, name, platform_status")
    .eq("id", madrasaId)
    .maybeSingle();

  if (readError) {
    if (isPlatformSchemaMissingError(readError)) {
      return {
        ok: false,
        schemaMissing: true,
        error:
          "ডাটাবেস সেটআপ বাকি আছে। প্রথমে supabase_round12_platform_admin_migration.sql রান করুন।",
      };
    }
    return { ok: false, error: "মাদরাসার তথ্য পড়া যায়নি।" };
  }

  if (!current?.id) {
    return { ok: false, error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };
  }

  const previousStatus = normalizePlatformStatus((current as any).platform_status);
  const madrasaName = String((current as any).name || madrasaId).trim();

  const { error: updateError } = await db
    .from("madrasas")
    .update({ platform_status: nextStatus })
    .eq("id", madrasaId);

  if (updateError) {
    if (isPlatformSchemaMissingError(updateError)) {
      return {
        ok: false,
        schemaMissing: true,
        error:
          "ডাটাবেস সেটআপ বাকি আছে। প্রথমে supabase_round12_platform_admin_migration.sql রান করুন।",
      };
    }
    return { ok: false, error: "মাদরাসার স্ট্যাটাস আপডেট করা যায়নি।" };
  }

  const cleanReason = String(reason || "").trim().slice(0, 300) || null;
  const action =
    nextStatus === "suspended"
      ? "PLATFORM_MADRASA_SUSPENDED"
      : "PLATFORM_MADRASA_ACTIVATED";

  await auditWriter({
    madrasaId,
    actorId: actor.userId,
    actorName: actor.fullName,
    actorEmail: actor.email,
    actorRole: "platform_admin",
    module: "platform",
    action,
    entityType: "madrasa",
    entityId: madrasaId,
    entityLabel: madrasaName,
    summary:
      nextStatus === "suspended"
        ? `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${madrasaName}" স্থগিত করেছেন (${previousStatus} → ${nextStatus})।`
        : `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${madrasaName}" পুনরায় সক্রিয় করেছেন (${previousStatus} → ${nextStatus})।`,
    oldValue: { platform_status: previousStatus },
    newValue: { platform_status: nextStatus },
    metadata: {
      from: previousStatus,
      to: nextStatus,
      reason: cleanReason,
      platform_admin_id: actor.userId,
      platform_admin_email: actor.email,
      changed_at: new Date().toISOString(),
    },
    severity: nextStatus === "suspended" ? "CRITICAL" : "WARNING",
  });

  // Read website slug so caller can revalidate `/s/<slug>`
  let websiteSlug: string | null = null;
  try {
    const { data: ws } = await db
      .from("madrasa_settings")
      .select("setting_value")
      .eq("madrasa_id", madrasaId)
      .eq("namespace", "website")
      .eq("setting_key", "public_website_config")
      .maybeSingle();
    websiteSlug = parseWebsiteSummary(ws?.setting_value).slug;
  } catch {
    // non-fatal
  }

  return {
    ok: true,
    previousStatus,
    nextStatus,
    websiteSlug,
  };
}
