import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWebAppSession } from "@/lib/supabase/server";
import { logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import {
  buildPlatformMadrasaRows,
  buildPlatformOverview,
  getPlatformAccessBlockCode,
  getPlatformAccessBlockMessage,
  isPlatformCheckConstraintError,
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

const getRequestPlatformAdminUserCache = cache(
  () => new Map<string, Promise<PlatformAuthCheck>>()
);

const getRequestMadrasaPlatformAccessCache = cache(
  () => new Map<string, Promise<MadrasaPlatformAccessResult>>()
);

async function checkPlatformAdminForUserUncached(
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
  if (dbClient) {
    return checkPlatformAdminForUserUncached(userId, fallbackEmail, dbClient);
  }
  const cacheMap = getRequestPlatformAdminUserCache();
  const key = `${userId}:${fallbackEmail || ""}`;
  let pending = cacheMap.get(key);
  if (!pending) {
    pending = checkPlatformAdminForUserUncached(userId, fallbackEmail).catch((err) => {
      cacheMap.delete(key);
      throw err;
    });
    cacheMap.set(key, pending);
  }
  return pending;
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

export interface MadrasaPlatformAccessResult {
  allowed: boolean;
  status: PlatformMadrasaStatus;
  message: string | null;
  code: "MADRASA_SUSPENDED" | "MADRASA_PENDING" | "MADRASA_REJECTED" | null;
}

async function checkMadrasaPlatformAccessUncached(
  madrasaId: string,
  dbClient?: any
): Promise<MadrasaPlatformAccessResult> {
  try {
    const db = dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("madrasas")
      .select("id, platform_status")
      .eq("id", madrasaId)
      .maybeSingle();

    if (error) {
      if (isPlatformSchemaMissingError(error)) {
        return { allowed: true, status: "active", message: null, code: null };
      }
      return { allowed: true, status: "active", message: null, code: null };
    }

    const status = normalizePlatformStatus((data as any)?.platform_status);
    if (status === "active") {
      return { allowed: true, status: "active", message: null, code: null };
    }

    return {
      allowed: false,
      status,
      message: getPlatformAccessBlockMessage(status),
      code: getPlatformAccessBlockCode(status),
    };
  } catch {
    return { allowed: true, status: "active", message: null, code: null };
  }
}

/**
 * Single shared platform-access resolver used by login, web/mobile session guards,
 * action authorization, and public websites.
 * Allowed ONLY when `madrasas.platform_status === 'active'`.
 * Pre-migration safe: if `platform_status` column is missing, returns `allowed: true` ('active').
 */
export async function checkMadrasaPlatformAccess(
  madrasaId: string | null | undefined,
  dbClient?: any
): Promise<MadrasaPlatformAccessResult> {
  if (!madrasaId) {
    return { allowed: true, status: "active", message: null, code: null };
  }
  if (dbClient) {
    return checkMadrasaPlatformAccessUncached(madrasaId, dbClient);
  }
  const cacheMap = getRequestMadrasaPlatformAccessCache();
  let pending = cacheMap.get(madrasaId);
  if (!pending) {
    pending = checkMadrasaPlatformAccessUncached(madrasaId).catch((err) => {
      cacheMap.delete(madrasaId);
      throw err;
    });
    cacheMap.set(madrasaId, pending);
  }
  return pending;
}

/**
 * Pre-migration-safe check for whether a madrasa is currently suspended.
 */
export async function isMadrasaSuspendedById(
  madrasaId: string | null | undefined,
  dbClient?: any
): Promise<boolean> {
  const access = await checkMadrasaPlatformAccess(madrasaId, dbClient);
  return access.status === "suspended";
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
  dbClient?: any,
  statusFilter?: PlatformMadrasaStatus | "all"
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

  const [students, teachers, classes, branches, websiteSettings, backupSettings, adminUsers] =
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
      safeSelectRows(() =>
        db
          .from("users")
          .select("id, madrasa_id, full_name, email, role, created_at")
          .order("created_at", { ascending: true })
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
    adminUsers,
    search,
    statusFilter,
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
 * Updates `madrasas.platform_status` across supported platform lifecycle
 * transitions and records an immutable entry in `system_audit_logs` naming the
 * platform admin actor:
 *   - pending -> active   (PLATFORM_MADRASA_APPROVED)
 *   - rejected -> active  (PLATFORM_MADRASA_APPROVED)
 *   - pending -> rejected (PLATFORM_MADRASA_REJECTED)
 *   - active -> suspended (PLATFORM_MADRASA_SUSPENDED)
 *   - suspended -> active (PLATFORM_MADRASA_ACTIVATED)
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
  if (
    nextStatus !== "active" &&
    nextStatus !== "suspended" &&
    nextStatus !== "rejected"
  ) {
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

  if (nextStatus === "rejected" && previousStatus !== "pending") {
    return {
      ok: false,
      error: "শুধুমাত্র অপেক্ষমাণ নিবন্ধন প্রত্যাখ্যান করা যাবে।",
    };
  }
  if (nextStatus === "suspended" && previousStatus !== "active") {
    return {
      ok: false,
      error: "শুধুমাত্র সক্রিয় মাদরাসা স্থগিত করা যাবে।",
    };
  }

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
    if (isPlatformCheckConstraintError(updateError)) {
      return {
        ok: false,
        schemaMissing: true,
        error:
          "সেটআপ বাকি আছে। প্রথমে Supabase SQL Editor-এ supabase_round13_platform_approval_migration.sql রান করুন।",
      };
    }
    return { ok: false, error: "মাদরাসার স্ট্যাটাস আপডেট করা যায়নি।" };
  }

  getRequestMadrasaPlatformAccessCache().delete(madrasaId);

  const cleanReason = String(reason || "").trim().slice(0, 300) || null;
  let action: string;
  let summary: string;
  let severity: "INFO" | "WARNING" | "CRITICAL" = "WARNING";

  if (nextStatus === "rejected") {
    action = "PLATFORM_MADRASA_REJECTED";
    summary = `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${madrasaName}" এর নিবন্ধন প্রত্যাখ্যান করেছেন (${previousStatus} → ${nextStatus})।`;
    severity = "WARNING";
  } else if (
    nextStatus === "active" &&
    (previousStatus === "pending" || previousStatus === "rejected")
  ) {
    action = "PLATFORM_MADRASA_APPROVED";
    summary = `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${madrasaName}" এর নিবন্ধন অনুমোদন করেছেন (${previousStatus} → ${nextStatus})।`;
    severity = "INFO";
  } else if (nextStatus === "suspended") {
    action = "PLATFORM_MADRASA_SUSPENDED";
    summary = `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${madrasaName}" স্থগিত করেছেন (${previousStatus} → ${nextStatus})।`;
    severity = "CRITICAL";
  } else {
    action = "PLATFORM_MADRASA_ACTIVATED";
    summary = `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${madrasaName}" পুনরায় সক্রিয় করেছেন (${previousStatus} → ${nextStatus})।`;
    severity = "WARNING";
  }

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
    summary,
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
    severity,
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
      .order("updated_at", { ascending: false })
      .limit(1)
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

export interface CreatePlatformMadrasaResult {
  ok: boolean;
  madrasaId?: string;
  madrasaName?: string;
  prefix?: string;
  adminName?: string;
  adminEmail?: string;
  subscriptionStatus?: string;
  subscriptionPlanSlug?: string | null;
  subscriptionCreated?: boolean;
  error?: string;
}

/**
 * Platform-admin direct madrasa creation.
 * Reuses the shared `provisionMadrasaTenant` helper with `initialStatus: 'active'`
 * and writes a `PLATFORM_MADRASA_CREATED` audit entry naming the platform admin
 * and the new madrasa (NEVER the password).
 * Also initializes the initial subscription row (default: trial on default plan)
 * fail-softly so subscription setup failure never blocks madrasa creation.
 */
export async function createMadrasaFromPlatform(
  params: {
    actor: PlatformAdminActor;
    madrasaName: string;
    contactEmail: string;
    adminName: string;
    adminEmail: string;
    adminPassword: string;
    rawPrefix?: string;
    subscriptionPlanId?: string | null;
    subscriptionStatus?: "trial" | "paid" | "unpaid" | "suspended" | "free" | "lifetime";
    trialDays?: number | null;
  },
  deps?: {
    dbClient?: any;
    existingPrefixes?: string[];
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
  }
): Promise<CreatePlatformMadrasaResult> {
  const { provisionMadrasaTenant } = await import("@/lib/madrasa-provisioning");
  const res = await provisionMadrasaTenant(
    {
      madrasaName: params.madrasaName,
      contactEmail: params.contactEmail,
      adminName: params.adminName,
      adminEmail: params.adminEmail,
      adminPassword: params.adminPassword,
      rawPrefix: params.rawPrefix,
      initialStatus: "active",
    },
    {
      dbClient: deps?.dbClient,
      existingPrefixes: deps?.existingPrefixes,
    }
  );

  if (!res.ok || !res.madrasaId) {
    return {
      ok: false,
      error: res.error || "মাদরাসা তৈরি করা যায়নি।",
    };
  }

  // Batch 29A: Initialize subscription (fail-soft — never blocks tenant creation)
  let subscriptionCreated = false;
  let subscriptionPlanSlug: string | null = null;
  const requestedSubStatus = params.subscriptionStatus || "trial";
  try {
    const { initializeSubscriptionForNewMadrasa } = await import(
      "@/lib/subscription-server"
    );
    const subRes = await initializeSubscriptionForNewMadrasa(
      {
        actor: params.actor,
        madrasaId: res.madrasaId,
        madrasaName: res.madrasaName || params.madrasaName,
        planId: params.subscriptionPlanId ?? null,
        status: requestedSubStatus,
        trialDays: params.trialDays ?? null,
        writeAudit: false,
      },
      {
        dbClient: deps?.dbClient,
        auditWriter: deps?.auditWriter,
      }
    );
    subscriptionCreated = subRes.ok;
    subscriptionPlanSlug = subRes.planSlug ?? null;
  } catch (subErr: any) {
    console.warn(
      "[platform-admin-server] Initial subscription setup warning (fail-soft):",
      subErr?.message
    );
  }

  const auditWriter = deps?.auditWriter || logAuditEvent;
  await auditWriter({
    madrasaId: res.madrasaId,
    actorId: params.actor.userId,
    actorName: params.actor.fullName,
    actorEmail: params.actor.email,
    actorRole: "platform_admin",
    module: "platform",
    action: "PLATFORM_MADRASA_CREATED",
    entityType: "madrasa",
    entityId: res.madrasaId,
    entityLabel: res.madrasaName || params.madrasaName,
    summary: `প্ল্যাটফর্ম অ্যাডমিন (${params.actor.email}) নতুন মাদরাসা "${res.madrasaName}" তৈরি করেছেন (অ্যাডমিন: ${res.adminEmail})।`,
    newValue: {
      madrasa_id: res.madrasaId,
      madrasa_name: res.madrasaName,
      prefix: res.prefix,
      admin_email: res.adminEmail,
      admin_name: res.adminName,
      platform_status: "active",
      subscription_status: requestedSubStatus,
      subscription_plan: subscriptionPlanSlug,
    },
    metadata: {
      platform_admin_id: params.actor.userId,
      platform_admin_email: params.actor.email,
      admin_email: res.adminEmail,
      prefix: res.prefix,
      subscription_created: subscriptionCreated,
      created_at: new Date().toISOString(),
    },
    severity: "INFO",
  });

  return {
    ok: true,
    madrasaId: res.madrasaId,
    madrasaName: res.madrasaName,
    prefix: res.prefix,
    adminName: res.adminName,
    adminEmail: res.adminEmail,
    subscriptionStatus: requestedSubStatus,
    subscriptionPlanSlug,
    subscriptionCreated,
  };
}
