import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { saveStructuredMadrasaSetting } from "@/lib/structured-config";
import { isMissingTableError, logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import {
  computeEffectiveBlockedModules,
  MODULE_ACCESS_SETTING_KEY,
  parsePlatformBlockedModulesValue,
  parseUserBlockedModulesMapValue,
  PLATFORM_MODULE_ACCESS_NAMESPACE,
  sanitizeModuleIdList,
  USER_MODULE_ACCESS_NAMESPACE,
} from "@/lib/module-access";

export interface MadrasaModuleAccessState {
  tenantBlocked: string[];
  userBlockedByUserId: Record<string, string[]>;
}

export interface EffectiveUserModuleAccess {
  tenantBlocked: string[];
  userBlocked: string[];
  planBlocked: string[];
  effectiveBlocked: string[];
}

const getRequestModuleAccessCache = cache(
  () => new Map<string, Promise<MadrasaModuleAccessState>>()
);

async function loadMadrasaModuleAccessUncached(
  madrasaId: string,
  dbClient?: any
): Promise<MadrasaModuleAccessState> {
  if (!madrasaId) {
    return { tenantBlocked: [], userBlockedByUserId: {} };
  }

  try {
    const db = dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("madrasa_settings")
      .select("namespace, setting_value, updated_at")
      .eq("madrasa_id", madrasaId)
      .in("namespace", [PLATFORM_MODULE_ACCESS_NAMESPACE, USER_MODULE_ACCESS_NAMESPACE])
      .eq("setting_key", MODULE_ACCESS_SETTING_KEY);

    if (error) {
      if (isMissingTableError(error)) {
        return { tenantBlocked: [], userBlockedByUserId: {} };
      }
      console.error("loadMadrasaModuleAccessUncached error (fail-closed):", error.message);
      throw new Error(`Module access lookup failed: ${error.message || "DB error"}`);
    }

    let tenantBlocked: string[] = [];
    let userBlockedByUserId: Record<string, string[]> = {};

    for (const row of Array.isArray(data) ? data : []) {
      if (row.namespace === PLATFORM_MODULE_ACCESS_NAMESPACE) {
        tenantBlocked = parsePlatformBlockedModulesValue(row.setting_value);
      } else if (row.namespace === USER_MODULE_ACCESS_NAMESPACE) {
        userBlockedByUserId = parseUserBlockedModulesMapValue(row.setting_value);
      }
    }

    return { tenantBlocked, userBlockedByUserId };
  } catch (err: any) {
    if (isMissingTableError(err)) {
      return { tenantBlocked: [], userBlockedByUserId: {} };
    }
    console.error("loadMadrasaModuleAccessUncached catch (fail-closed):", err);
    throw err instanceof Error ? err : new Error("Module access lookup failed");
  }
}

/**
 * Loads both platform-level and per-user blocked modules for a madrasa in one
 * indexed `madrasa_settings` query (request-cached when using the default admin client).
 */
export async function getMadrasaModuleAccessState(
  madrasaId: string,
  dbClient?: any
): Promise<MadrasaModuleAccessState> {
  if (!madrasaId) {
    return { tenantBlocked: [], userBlockedByUserId: {} };
  }
  if (dbClient) {
    return loadMadrasaModuleAccessUncached(madrasaId, dbClient);
  }
  const cacheMap = getRequestModuleAccessCache();
  let pending = cacheMap.get(madrasaId);
  if (!pending) {
    pending = loadMadrasaModuleAccessUncached(madrasaId).catch((err) => {
      cacheMap.delete(madrasaId);
      throw err;
    });
    cacheMap.set(madrasaId, pending);
  }
  return pending;
}

export async function getPlatformBlockedModulesForMadrasa(
  madrasaId: string,
  dbClient?: any
): Promise<string[]> {
  const state = await getMadrasaModuleAccessState(madrasaId, dbClient);
  return state.tenantBlocked;
}

export async function getPlanBlockedModulesForMadrasa(
  madrasaId: string | null | undefined,
  dbClient?: any
): Promise<string[]> {
  if (!madrasaId) return [];
  try {
    const { getMadrasaPlanBlockedModules } = await import("@/lib/subscription-server");
    return await getMadrasaPlanBlockedModules(madrasaId, dbClient);
  } catch {
    // Fail-open: subscription/plan read failure must never lock modules
    return [];
  }
}

export async function getEffectiveBlockedModulesForUser(
  madrasaId: string | null | undefined,
  userId: string | null | undefined,
  dbClient?: any
): Promise<EffectiveUserModuleAccess> {
  if (!madrasaId) {
    return { tenantBlocked: [], userBlocked: [], planBlocked: [], effectiveBlocked: [] };
  }
  // Keep tenant/user module blocks fail-closed (FOLLOWUP99 security boundary),
  // while subscription plan module limits remain strictly fail-open (Batch 29B).
  const [state, planBlocked] = await Promise.all([
    getMadrasaModuleAccessState(madrasaId, dbClient),
    getPlanBlockedModulesForMadrasa(madrasaId, dbClient),
  ]);
  const userBlocked = userId ? state.userBlockedByUserId[userId] || [] : [];
  const effectiveBlocked = computeEffectiveBlockedModules(
    state.tenantBlocked,
    userBlocked,
    planBlocked
  );
  return {
    tenantBlocked: state.tenantBlocked,
    userBlocked,
    planBlocked,
    effectiveBlocked,
  };
}

/**
 * Platform-admin-only writer for tenant-level module blocks.
 * Callers MUST verify `requirePlatformAdmin()` before invoking this function.
 */
export async function setPlatformBlockedModulesForMadrasa(
  params: {
    actor: { userId: string; fullName?: string | null; email?: string | null };
    madrasaId: string;
    blockedModules: string[];
  },
  deps?: {
    dbClient?: any;
    saveSetting?: typeof saveStructuredMadrasaSetting;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
  }
): Promise<{ ok: boolean; blockedModules: string[]; error?: string }> {
  const { actor, madrasaId } = params;
  if (!madrasaId) {
    return { ok: false, blockedModules: [], error: "মাদরাসা আইডি পাওয়া যায়নি।" };
  }

  const sanitized = sanitizeModuleIdList(params.blockedModules);
  const previous = await loadMadrasaModuleAccessUncached(madrasaId, deps?.dbClient);

  const payload = {
    blocked_modules: sanitized,
    updated_at: new Date().toISOString(),
    updated_by: actor.userId,
  };

  let savedOk = false;
  if (deps?.saveSetting) {
    const res = await deps.saveSetting(
      madrasaId,
      PLATFORM_MODULE_ACCESS_NAMESPACE,
      MODULE_ACCESS_SETTING_KEY,
      payload,
      actor.userId
    );
    savedOk = res.ok;
  } else if (deps?.dbClient) {
    const { error } = await deps.dbClient.from("madrasa_settings").upsert(
      {
        madrasa_id: madrasaId,
        namespace: PLATFORM_MODULE_ACCESS_NAMESPACE,
        setting_key: MODULE_ACCESS_SETTING_KEY,
        setting_value: payload,
        updated_by: actor.userId,
        updated_at: payload.updated_at,
      },
      { onConflict: "madrasa_id,namespace,setting_key" }
    );
    savedOk = !error;
  } else {
    const res = await saveStructuredMadrasaSetting(
      madrasaId,
      PLATFORM_MODULE_ACCESS_NAMESPACE,
      MODULE_ACCESS_SETTING_KEY,
      payload,
      actor.userId
    );
    savedOk = res.ok;
  }

  if (!savedOk) {
    return {
      ok: false,
      blockedModules: previous.tenantBlocked,
      error: "মডিউল অ্যাক্সেস সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
    };
  }

  // Clear request cache if active
  try {
    getRequestModuleAccessCache().delete(madrasaId);
  } catch {
    // outside Next.js request context (e.g. unit tests)
  }

  const writeAudit = deps?.auditWriter || logAuditEvent;
  await writeAudit({
    madrasaId,
    actorId: actor.userId,
    actorName: actor.fullName || actor.email || "Platform Admin",
    actorEmail: actor.email || null,
    actorRole: "platform_admin",
    module: "security",
    action: "PLATFORM_MODULE_ACCESS_UPDATED",
    entityType: "madrasa_settings",
    entityId: madrasaId,
    summary: `প্ল্যাটফর্ম অ্যাডমিন মাদরাসার মডিউল অ্যাক্সেস হালনাগাদ করেছেন (বন্ধ মডিউল: ${sanitized.length}টি)।`,
    oldValue: { blocked_modules: previous.tenantBlocked },
    newValue: { blocked_modules: sanitized },
    severity: "WARNING",
  }).catch(() => {});

  return { ok: true, blockedModules: sanitized };
}

/**
 * Madrasa-admin writer for per-user module blocks.
 * - Never writes to `platform_module_access`.
 * - User-level settings can NEVER unblock platform-blocked modules.
 * - Refuses self-modification (prevents admin self-lockout).
 */
export async function setUserBlockedModulesForUser(
  params: {
    actor: { userId: string; fullName?: string | null; email?: string | null; role?: string | null };
    madrasaId: string;
    targetUserId: string;
    targetUserLabel?: string;
    blockedModules: string[];
  },
  deps?: {
    dbClient?: any;
    saveSetting?: typeof saveStructuredMadrasaSetting;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
  }
): Promise<{
  ok: boolean;
  userBlocked: string[];
  tenantBlocked: string[];
  effectiveBlocked: string[];
  error?: string;
}> {
  const { actor, madrasaId, targetUserId } = params;
  if (!madrasaId || !targetUserId) {
    return {
      ok: false,
      userBlocked: [],
      tenantBlocked: [],
      effectiveBlocked: [],
      error: "অবৈধ অনুরোধ।",
    };
  }

  if (actor.userId === targetUserId) {
    return {
      ok: false,
      userBlocked: [],
      tenantBlocked: [],
      effectiveBlocked: [],
      error: "আপনি নিজের মডিউল অ্যাক্সেস পরিবর্তন করতে পারবেন না।",
    };
  }

  const current = await loadMadrasaModuleAccessUncached(madrasaId, deps?.dbClient);
  const tenantBlockedSet = new Set(current.tenantBlocked);

  // Store only non-platform-redundant user blocks; platform blocks remain enforced via union.
  const sanitizedRequested = sanitizeModuleIdList(params.blockedModules).filter(
    (id) => !tenantBlockedSet.has(id)
  );

  const nextUsersMap: Record<string, string[]> = { ...current.userBlockedByUserId };
  const previousUserBlocks = current.userBlockedByUserId[targetUserId] || [];

  if (sanitizedRequested.length > 0) {
    nextUsersMap[targetUserId] = sanitizedRequested;
  } else {
    delete nextUsersMap[targetUserId];
  }

  const payload = {
    users: nextUsersMap,
    updated_at: new Date().toISOString(),
    updated_by: actor.userId,
  };

  let savedOk = false;
  if (deps?.saveSetting) {
    const res = await deps.saveSetting(
      madrasaId,
      USER_MODULE_ACCESS_NAMESPACE,
      MODULE_ACCESS_SETTING_KEY,
      payload,
      actor.userId
    );
    savedOk = res.ok;
  } else if (deps?.dbClient) {
    const { error } = await deps.dbClient.from("madrasa_settings").upsert(
      {
        madrasa_id: madrasaId,
        namespace: USER_MODULE_ACCESS_NAMESPACE,
        setting_key: MODULE_ACCESS_SETTING_KEY,
        setting_value: payload,
        updated_by: actor.userId,
        updated_at: payload.updated_at,
      },
      { onConflict: "madrasa_id,namespace,setting_key" }
    );
    savedOk = !error;
  } else {
    const res = await saveStructuredMadrasaSetting(
      madrasaId,
      USER_MODULE_ACCESS_NAMESPACE,
      MODULE_ACCESS_SETTING_KEY,
      payload,
      actor.userId
    );
    savedOk = res.ok;
  }

  if (!savedOk) {
    return {
      ok: false,
      userBlocked: previousUserBlocks,
      tenantBlocked: current.tenantBlocked,
      effectiveBlocked: computeEffectiveBlockedModules(current.tenantBlocked, previousUserBlocks),
      error: "ইউজারের মডিউল অ্যাক্সেস সংরক্ষণ করা যায়নি।",
    };
  }

  try {
    getRequestModuleAccessCache().delete(madrasaId);
  } catch {
    // outside Next.js request context
  }

  const effectiveBlocked = computeEffectiveBlockedModules(
    current.tenantBlocked,
    sanitizedRequested
  );

  const writeAudit = deps?.auditWriter || logAuditEvent;
  await writeAudit({
    madrasaId,
    actorId: actor.userId,
    actorName: actor.fullName || actor.email || "অ্যাডমিন",
    actorEmail: actor.email || null,
    actorRole: actor.role || null,
    module: "users",
    action: "USER_MODULE_ACCESS_UPDATED",
    entityType: "user",
    entityId: targetUserId,
    entityLabel: params.targetUserLabel || targetUserId,
    summary: `ইউজার "${params.targetUserLabel || targetUserId}"-এর মডিউল অ্যাক্সেস হালনাগাদ করা হয়েছে (ইউজার-ব্লক: ${sanitizedRequested.length}টি)।`,
    oldValue: { blocked_modules: previousUserBlocks },
    newValue: { blocked_modules: sanitizedRequested },
    severity: "WARNING",
  }).catch(() => {});

  return {
    ok: true,
    userBlocked: sanitizedRequested,
    tenantBlocked: current.tenantBlocked,
    effectiveBlocked,
  };
}
