import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import { sanitizeModuleIdList } from "@/lib/module-access";
import { parseWebsiteSummary, type PlatformAdminActor } from "@/lib/platform-admin";
import { toDhakaDateString, toDhakaDateStringFrom, toDhakaMonthString } from "@/lib/date-utils";
import { applyActiveFilter } from "@/lib/soft-delete";
import {
  normalizeNotificationSettings,
  NOTIFICATION_CHANNEL_SETTINGS_KEY,
  NOTIFICATION_SETTINGS_NAMESPACE,
  resolveEffectiveChannelChain,
} from "@/lib/notifications/policy";
import type { NotificationChannel } from "@/lib/notifications/channels";
import type {
  NotificationDispatchPayload,
  NotificationDispatchResult,
} from "@/lib/notifications/orchestrator";
import {
  addDhakaDays,
  buildSubscriptionReminderDedupKey,
  buildSubscriptionReminderMessageBn,
  computeEffectiveSubscription,
  computePaymentPeriod,
  DEFAULT_SUBSCRIPTION_SETTINGS,
  diffDhakaDays,
  endOfDhakaDayIso,
  formatPaymentReceiptNo,
  hasLifecycleEventForDate,
  hasReminderAlreadySent,
  isSubscriptionLifecycleDailyDue,
  isSubscriptionSchemaMissingError,
  mergeSubscriptionSettings,
  normalizeBillingCycle,
  normalizeExpiryBehavior,
  normalizePaymentMethod,
  normalizePlanRow,
  normalizePlanSlug,
  normalizeSubscriptionRow,
  normalizeSubscriptionStatus,
  parsePaymentReceiptSeq,
  parsePlatformSettingsRows,
  parseReminderDaysInput,
  PLATFORM_SETTING_KEYS,
  resolveSubscriptionReminderChannels,
  resolveSubscriptionReminderDue,
  startOfDhakaDayIso,
  SUBSCRIPTION_BANNER_ADMIN_ROLES,
  SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY,
  SUBSCRIPTION_REMINDER_EVENT_NAME,
  SUBSCRIPTION_STATUS_LABEL_BN,
  type BillingCycle,
  type EffectiveSubscription,
  type ExpiryBehavior,
  type MadrasaSubscriptionBundle,
  type MadrasaSubscriptionRecord,
  type PaymentDurationPreset,
  type PaymentMethod,
  type PlatformSubscriptionDetailData,
  type PlatformSubscriptionListRow,
  type PlatformSubscriptionsSummary,
  type SubscriptionEventRecord,
  type SubscriptionEventType,
  type SubscriptionPaymentRecord,
  type SubscriptionPlanRecord,
  type SubscriptionPlatformSettings,
  type SubscriptionStatus,
} from "@/lib/subscription";

/**
 * ============================================================================
 * Batch 29 — Server Subscription Loader & Platform Control Logic
 * ============================================================================
 *
 * INTENTIONAL FAIL-OPEN DESIGN (Spec §1.5):
 * Unlike `lib/module-access-server.ts` (which is fail-closed because module
 * blocks are a security boundary), subscription reads are ALWAYS FAIL-OPEN:
 * if subscription tables are not yet migrated, a madrasa has no row, or a
 * transient DB error occurs, `getEffectiveSubscriptionForMadrasa` returns
 * full access (`lifetime`, `access: "full"`). A billing-system bug must NEVER
 * lock a madrasa out of its ERP.
 */

export type {
  MadrasaSubscriptionBundle,
  PlatformSubscriptionListRow,
  PlatformSubscriptionsSummary,
  PlatformSubscriptionDetailData,
};

export interface SubscriptionWriteDeps {
  dbClient?: any;
  auditWriter?: (input: AuditEventInput) => Promise<unknown>;
  now?: Date;
}

const getRequestSettingsCache = cache(
  () => new Map<string, Promise<{ schemaReady: boolean; settings: SubscriptionPlatformSettings }>>()
);

const getRequestBundleCache = cache(
  () => new Map<string, Promise<MadrasaSubscriptionBundle>>()
);

function invalidateRequestCaches(madrasaId?: string) {
  try {
    if (madrasaId) {
      getRequestBundleCache().delete(madrasaId);
    } else {
      getRequestBundleCache().clear();
    }
    getRequestSettingsCache().clear();
  } catch {
    // outside React render/request cache scope (e.g., unit test)
  }
}

async function loadSubscriptionPlatformSettingsUncached(
  dbClient?: any
): Promise<{ schemaReady: boolean; settings: SubscriptionPlatformSettings }> {
  try {
    const db = dbClient || (await createAdminClient());
    const { data, error } = await db
      .from("platform_settings")
      .select("key, value")
      .in("key", Object.values(PLATFORM_SETTING_KEYS));

    if (error) {
      if (isSubscriptionSchemaMissingError(error)) {
        return {
          schemaReady: false,
          settings: mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS),
        };
      }
      console.warn("[subscription-server] loadSettings fail-open fallback:", error.message);
      return {
        schemaReady: true,
        settings: mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS),
      };
    }

    return {
      schemaReady: true,
      settings: parsePlatformSettingsRows(Array.isArray(data) ? data : []),
    };
  } catch (err: any) {
    if (isSubscriptionSchemaMissingError(err)) {
      return {
        schemaReady: false,
        settings: mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS),
      };
    }
    console.warn("[subscription-server] loadSettings exception (fail-open):", err?.message);
    return {
      schemaReady: false,
      settings: mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS),
    };
  }
}

export async function getSubscriptionPlatformSettings(
  dbClient?: any
): Promise<{ schemaReady: boolean; settings: SubscriptionPlatformSettings }> {
  if (dbClient) {
    return loadSubscriptionPlatformSettingsUncached(dbClient);
  }
  const cacheMap = getRequestSettingsCache();
  const key = "global";
  let pending = cacheMap.get(key);
  if (!pending) {
    pending = loadSubscriptionPlatformSettingsUncached().catch(() => {
      cacheMap.delete(key);
      return {
        schemaReady: false,
        settings: mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS),
      };
    });
    cacheMap.set(key, pending);
  }
  return pending;
}

async function loadMadrasaSubscriptionBundleUncached(
  madrasaId: string,
  dbClient?: any,
  now?: Date
): Promise<MadrasaSubscriptionBundle> {
  const evalNow = now || new Date();
  const fallbackSettings = mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS);
  if (!madrasaId) {
    return {
      schemaReady: true,
      subscription: null,
      plan: null,
      settings: fallbackSettings,
      effective: computeEffectiveSubscription(null, null, fallbackSettings, evalNow),
    };
  }

  try {
    const db = dbClient || (await createAdminClient());
    const [settingsRes, subRes] = await Promise.all([
      getSubscriptionPlatformSettings(dbClient ? db : undefined),
      db
        .from("madrasa_subscriptions")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .maybeSingle(),
    ]);

    if (subRes.error) {
      if (isSubscriptionSchemaMissingError(subRes.error)) {
        return {
          schemaReady: false,
          subscription: null,
          plan: null,
          settings: settingsRes.settings,
          effective: computeEffectiveSubscription(null, null, settingsRes.settings, evalNow),
        };
      }
      console.warn(
        "[subscription-server] loadMadrasaSubscription fail-open fallback:",
        subRes.error.message
      );
      return {
        schemaReady: settingsRes.schemaReady,
        subscription: null,
        plan: null,
        settings: settingsRes.settings,
        effective: computeEffectiveSubscription(null, null, settingsRes.settings, evalNow),
      };
    }

    const subscription = subRes.data ? normalizeSubscriptionRow(subRes.data) : null;
    let plan: SubscriptionPlanRecord | null = null;
    if (subscription?.plan_id) {
      const planRes = await db
        .from("subscription_plans")
        .select("*")
        .eq("id", subscription.plan_id)
        .maybeSingle();
      if (!planRes.error && planRes.data) {
        plan = normalizePlanRow(planRes.data);
      }
    }

    const effective = computeEffectiveSubscription(
      subscription,
      plan,
      settingsRes.settings,
      evalNow
    );

    return {
      schemaReady: settingsRes.schemaReady,
      subscription,
      plan,
      settings: settingsRes.settings,
      effective,
    };
  } catch (err: any) {
    console.warn(
      "[subscription-server] loadMadrasaSubscriptionBundle exception (fail-open):",
      err?.message
    );
    return {
      schemaReady: false,
      subscription: null,
      plan: null,
      settings: fallbackSettings,
      effective: computeEffectiveSubscription(null, null, fallbackSettings, evalNow),
    };
  }
}

/**
 * Loads subscription + plan + global settings + computed effective state for a madrasa
 * (request-cached when using the default admin client, always fail-open).
 */
export async function getMadrasaSubscriptionBundle(
  madrasaId: string,
  dbClient?: any,
  now?: Date
): Promise<MadrasaSubscriptionBundle> {
  if (!madrasaId || dbClient || now) {
    return loadMadrasaSubscriptionBundleUncached(madrasaId, dbClient, now);
  }
  const cacheMap = getRequestBundleCache();
  let pending = cacheMap.get(madrasaId);
  if (!pending) {
    pending = loadMadrasaSubscriptionBundleUncached(madrasaId).catch(() => {
      cacheMap.delete(madrasaId);
      const fallbackSettings = mergeSubscriptionSettings(DEFAULT_SUBSCRIPTION_SETTINGS);
      return {
        schemaReady: false,
        subscription: null,
        plan: null,
        settings: fallbackSettings,
        effective: computeEffectiveSubscription(null, null, fallbackSettings),
      };
    });
    cacheMap.set(madrasaId, pending);
  }
  return pending;
}

/**
 * Primary read entrypoint for computing effective subscription state for any madrasa.
 * Guaranteed fail-soft: never throws, always returns full access if schema/row is missing.
 */
export async function getEffectiveSubscriptionForMadrasa(
  madrasaId: string | null | undefined,
  dbClient?: any,
  now?: Date
): Promise<EffectiveSubscription> {
  if (!madrasaId) {
    return computeEffectiveSubscription(null, null, DEFAULT_SUBSCRIPTION_SETTINGS, now);
  }
  const bundle = await getMadrasaSubscriptionBundle(madrasaId, dbClient, now);
  return bundle.effective;
}

/**
 * Computes plan-restricted blocked modules for a madrasa (Spec §4.5).
 * Strictly fail-open: returns `[]` if subscription schema/row is missing,
 * if `allowed_modules` is `null` (all modules included), if enforcement is bypassed
 * (global kill switch off or per-madrasa `enforcement_override = 'off'`), or on DB error.
 */
export async function getMadrasaPlanBlockedModules(
  madrasaId: string | null | undefined,
  dbClient?: any,
  now?: Date
): Promise<string[]> {
  if (!madrasaId) return [];
  try {
    const effective = await getEffectiveSubscriptionForMadrasa(madrasaId, dbClient, now);
    if (effective.enforcementBypassed || effective.allowedModules === null) {
      return [];
    }
    const { computePlanBlockedModules } = await import("@/lib/module-access");
    return computePlanBlockedModules(effective.allowedModules);
  } catch (err: any) {
    console.warn("[subscription-server] getMadrasaPlanBlockedModules failed (fail-open):", err?.message);
    return [];
  }
}

export interface StudentLimitCheckResult {
  allowed: boolean;
  limit: number | null;
  currentCount: number;
  error?: string;
  errorCode?: string;
}

/**
 * Enforces subscription plan/override student cap on new student creation (Spec §4.4).
 * - Counts active (non-soft-deleted) students only.
 * - Existing students above limit are NEVER hidden or deleted; only adding new students is blocked.
 * - Honors global kill switch (`enforcement_enabled = false`), per-madrasa `enforcement_override = 'off'`,
 *   and platform admin bypass.
 * - Strictly fail-open on transient DB/schema errors so billing glitches never block admissions.
 */
export async function checkMadrasaStudentLimit(
  madrasaId: string | null | undefined,
  addingCount = 1,
  deps?: {
    dbClient?: any;
    now?: Date;
    actorUserId?: string | null;
  }
): Promise<StudentLimitCheckResult> {
  if (!madrasaId) {
    return { allowed: true, limit: null, currentCount: 0 };
  }
  const toAdd = Math.max(1, Math.trunc(Number(addingCount) || 1));

  try {
    const bundle = await getMadrasaSubscriptionBundle(madrasaId, deps?.dbClient, deps?.now);
    const { effective } = bundle;
    if (effective.enforcementBypassed || effective.studentLimit === null) {
      return { allowed: true, limit: effective.studentLimit, currentCount: 0 };
    }

    const db = deps?.dbClient || (await createAdminClient());
    let currentCount: number | null = null;
    try {
      const activeRes = await applyActiveFilter(
        db
          .from("students")
          .select("id", { count: "exact", head: true })
          .eq("madrasa_id", madrasaId)
      );
      if (!activeRes.error && typeof activeRes.count === "number") {
        currentCount = activeRes.count;
      } else if (activeRes.error) {
        // Fallback when deleted_at column is not yet migrated on an older DB
        const plainRes = await db
          .from("students")
          .select("id", { count: "exact", head: true })
          .eq("madrasa_id", madrasaId);
        if (!plainRes.error && typeof plainRes.count === "number") {
          currentCount = plainRes.count;
        }
      }
    } catch {
      // Fail-open if student count query fails
      return { allowed: true, limit: effective.studentLimit, currentCount: 0 };
    }

    if (currentCount === null) {
      return { allowed: true, limit: effective.studentLimit, currentCount: 0 };
    }

    if (currentCount + toAdd > effective.studentLimit) {
      // Platform admin bypass (lazy check only when over limit)
      if (deps?.actorUserId) {
        try {
          const { isUserPlatformAdmin } = await import("@/lib/platform-admin-server");
          if (await isUserPlatformAdmin(deps.actorUserId, db)) {
            return { allowed: true, limit: effective.studentLimit, currentCount };
          }
        } catch {
          // ignore platform admin check error and enforce tenant limit
        }
      }
      const { formatStudentLimitErrorMessageBn, SUBSCRIPTION_STUDENT_LIMIT_CODE } = await import(
        "@/lib/subscription"
      );
      return {
        allowed: false,
        limit: effective.studentLimit,
        currentCount,
        error: formatStudentLimitErrorMessageBn(effective.studentLimit),
        errorCode: SUBSCRIPTION_STUDENT_LIMIT_CODE,
      };
    }

    return { allowed: true, limit: effective.studentLimit, currentCount };
  } catch (err: any) {
    console.warn("[subscription-server] checkMadrasaStudentLimit failed (fail-open):", err?.message);
    return { allowed: true, limit: null, currentCount: 0 };
  }
}

export async function listSubscriptionPlans(
  options?: { activeOnly?: boolean },
  dbClient?: any
): Promise<{
  schemaReady: boolean;
  plans: SubscriptionPlanRecord[];
  subscriberCountsByPlanId: Record<string, number>;
}> {
  try {
    const db = dbClient || (await createAdminClient());
    let planQ = db
      .from("subscription_plans")
      .select("*")
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true });
    if (options?.activeOnly) {
      planQ = planQ.eq("is_active", true);
    }

    const [plansRes, subsRes] = await Promise.all([
      planQ,
      db.from("madrasa_subscriptions").select("plan_id"),
    ]);

    if (plansRes.error) {
      if (isSubscriptionSchemaMissingError(plansRes.error)) {
        return { schemaReady: false, plans: [], subscriberCountsByPlanId: {} };
      }
      return { schemaReady: true, plans: [], subscriberCountsByPlanId: {} };
    }

    const plans = (Array.isArray(plansRes.data) ? plansRes.data : []).map(normalizePlanRow);
    const subscriberCountsByPlanId: Record<string, number> = {};
    if (!subsRes.error && Array.isArray(subsRes.data)) {
      for (const row of subsRes.data as any[]) {
        if (row?.plan_id) {
          const pid = String(row.plan_id);
          subscriberCountsByPlanId[pid] = (subscriberCountsByPlanId[pid] || 0) + 1;
        }
      }
    }

    return { schemaReady: true, plans, subscriberCountsByPlanId };
  } catch (err: any) {
    if (isSubscriptionSchemaMissingError(err)) {
      return { schemaReady: false, plans: [], subscriberCountsByPlanId: {} };
    }
    return { schemaReady: false, plans: [], subscriberCountsByPlanId: {} };
  }
}

export async function getPlatformSubscriptionsList(
  filters?: {
    q?: string;
    status?: string;
    expiringDays?: number | null;
    now?: Date;
  },
  dbClient?: any
): Promise<{
  schemaReady: boolean;
  rows: PlatformSubscriptionListRow[];
  allRowsCount: number;
  summary: PlatformSubscriptionsSummary;
  plans: SubscriptionPlanRecord[];
  settings: SubscriptionPlatformSettings;
}> {
  const now = filters?.now || new Date();
  const db = dbClient || (await createAdminClient());

  const [
    madrasasRes,
    subsRes,
    plansRes,
    settingsRes,
    studentsRes,
    websiteRes,
    paymentsRes,
  ] = await Promise.all([
    db
      .from("madrasas")
      .select("id, name, email, contact_email, platform_status, subscription_plan, created_at")
      .order("created_at", { ascending: false }),
    db.from("madrasa_subscriptions").select("*"),
    db
      .from("subscription_plans")
      .select("*")
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true }),
    getSubscriptionPlatformSettings(db),
    applyActiveFilter(db.from("students").select("madrasa_id")),
    db
      .from("madrasa_settings")
      .select("madrasa_id, setting_value")
      .eq("namespace", "website")
      .eq("setting_key", "public_website_config"),
    db
      .from("subscription_payments")
      .select("id, receipt_no, madrasa_id, amount, currency, method, paid_at, is_void")
      .eq("is_void", false)
      .order("paid_at", { ascending: false })
      .limit(1000),
  ]);

  const schemaMissing =
    isSubscriptionSchemaMissingError(subsRes.error) ||
    isSubscriptionSchemaMissingError(plansRes.error) ||
    !settingsRes.schemaReady;

  const settings = settingsRes.settings;
  const plans: SubscriptionPlanRecord[] =
    !plansRes.error && Array.isArray(plansRes.data)
      ? plansRes.data.map(normalizePlanRow)
      : [];
  const planById = new Map<string, SubscriptionPlanRecord>(plans.map((p) => [p.id, p]));

  const subByMadrasaId = new Map<string, MadrasaSubscriptionRecord>();
  if (!subsRes.error && Array.isArray(subsRes.data)) {
    for (const r of subsRes.data as any[]) {
      const norm = normalizeSubscriptionRow(r);
      subByMadrasaId.set(norm.madrasa_id, norm);
    }
  }

  const studentCounts = new Map<string, number>();
  if (!studentsRes.error && Array.isArray(studentsRes.data)) {
    for (const s of studentsRes.data as any[]) {
      if (s?.madrasa_id) {
        const mid = String(s.madrasa_id);
        studentCounts.set(mid, (studentCounts.get(mid) || 0) + 1);
      }
    }
  }

  const slugByMadrasaId = new Map<string, string | null>();
  if (!websiteRes.error && Array.isArray(websiteRes.data)) {
    for (const w of websiteRes.data as any[]) {
      if (w?.madrasa_id) {
        slugByMadrasaId.set(String(w.madrasa_id), parseWebsiteSummary(w.setting_value).slug);
      }
    }
  }

  const currentMonthDhaka = toDhakaMonthString(now);
  let collectedThisMonthAmount = 0;
  const latestPaymentByMadrasaId = new Map<
    string,
    { id: string; receipt_no: string; amount: number; method: PaymentMethod; paid_at: string }
  >();

  if (!paymentsRes.error && Array.isArray(paymentsRes.data)) {
    for (const p of paymentsRes.data as any[]) {
      if (p?.is_void) continue;
      const amt = Number(p.amount) || 0;
      const paidAt = String(p.paid_at || "");
      const paidMonth = toDhakaDateStringFrom(paidAt).slice(0, 7);
      if (paidMonth === currentMonthDhaka) {
        collectedThisMonthAmount += amt;
      }
      const mid = String(p.madrasa_id || "");
      if (mid && !latestPaymentByMadrasaId.has(mid)) {
        latestPaymentByMadrasaId.set(mid, {
          id: String(p.id),
          receipt_no: String(p.receipt_no || ""),
          amount: amt,
          method: normalizePaymentMethod(p.method) || "other",
          paid_at: paidAt,
        });
      }
    }
  }

  // Handle legacy schema where contact_email might not exist
  let madrasaList: any[] = [];
  if (!madrasasRes.error && Array.isArray(madrasasRes.data)) {
    madrasaList = madrasasRes.data;
  } else {
    const fallbackRes = await db
      .from("madrasas")
      .select("id, name, email, platform_status, subscription_plan, created_at")
      .order("created_at", { ascending: false });
    madrasaList = Array.isArray(fallbackRes.data) ? fallbackRes.data : [];
  }

  const allRows: PlatformSubscriptionListRow[] = madrasaList.map((m: any) => {
    const mid = String(m.id);
    const sub = subByMadrasaId.get(mid) || null;
    const plan = sub?.plan_id ? planById.get(sub.plan_id) || null : null;
    const effective = computeEffectiveSubscription(sub, plan, settings, now);
    return {
      madrasa_id: mid,
      madrasa_name: String(m.name || "অনামা মাদরাসা"),
      slug: slugByMadrasaId.get(mid) || null,
      contact_email: m.contact_email || m.email || null,
      platform_status: String(m.platform_status || "active"),
      student_count: studentCounts.get(mid) || 0,
      subscription: sub,
      plan,
      effective,
      last_payment: latestPaymentByMadrasaId.get(mid) || null,
    };
  });

  // Build summary over ALL madrasas (before filter/search)
  const summary: PlatformSubscriptionsSummary = {
    totalMadrasas: allRows.length,
    trialCount: 0,
    paidCount: 0,
    unpaidCount: 0,
    graceCount: 0,
    readOnlyCount: 0,
    suspendedCount: 0,
    freeOrLifetimeCount: 0,
    expiringThisMonthCount: 0,
    collectedThisMonthAmount: Math.round(collectedThisMonthAmount * 100) / 100,
  };

  for (const row of allRows) {
    const eff = row.effective;
    if (eff.phase === "trial") summary.trialCount += 1;
    else if (eff.phase === "paid") summary.paidCount += 1;
    else if (eff.phase === "grace") summary.graceCount += 1;
    else if (eff.phase === "suspended") summary.suspendedCount += 1;
    else if (eff.phase === "free" || eff.phase === "lifetime") summary.freeOrLifetimeCount += 1;

    if (eff.status === "unpaid" || eff.phase === "expired") {
      summary.unpaidCount += 1;
    }
    if (eff.access === "read_only") {
      summary.readOnlyCount += 1;
    }
    if (
      (eff.phase === "trial" || eff.phase === "paid" || eff.phase === "grace") &&
      eff.endsAt
    ) {
      const endMonth = toDhakaDateStringFrom(eff.endsAt).slice(0, 7);
      if (endMonth === currentMonthDhaka) {
        summary.expiringThisMonthCount += 1;
      }
    }
  }

  // Apply search & filters
  let filtered = allRows;
  const q = String(filters?.q || "").trim().toLowerCase();
  if (q) {
    filtered = filtered.filter(
      (r) =>
        r.madrasa_name.toLowerCase().includes(q) ||
        (r.slug || "").toLowerCase().includes(q) ||
        (r.contact_email || "").toLowerCase().includes(q) ||
        (r.plan?.name_bn || "").toLowerCase().includes(q) ||
        (r.plan?.slug || "").toLowerCase().includes(q)
    );
  }

  const statusFilter = String(filters?.status || "").trim().toLowerCase();
  if (statusFilter && statusFilter !== "all") {
    filtered = filtered.filter((r) => {
      const eff = r.effective;
      if (statusFilter === "unpaid_or_readonly") {
        return eff.status === "unpaid" || eff.phase === "expired" || eff.access === "read_only";
      }
      if (statusFilter === "read_only") {
        return eff.access === "read_only";
      }
      if (statusFilter === "grace") {
        return eff.phase === "grace";
      }
      if (statusFilter === "expired") {
        return eff.phase === "expired";
      }
      return eff.status === statusFilter || eff.phase === statusFilter;
    });
  }

  const expiringDays =
    typeof filters?.expiringDays === "number" &&
    Number.isFinite(filters.expiringDays) &&
    filters.expiringDays > 0
      ? Math.trunc(filters.expiringDays)
      : null;

  if (expiringDays !== null) {
    filtered = filtered.filter((r) => {
      const eff = r.effective;
      if (eff.phase !== "trial" && eff.phase !== "paid" && eff.phase !== "grace") return false;
      if (!eff.endsAt) return false;
      const diff = diffDhakaDays(eff.endsAt, now);
      return diff !== null && diff >= 0 && diff <= expiringDays;
    });
  }

  return {
    schemaReady: !schemaMissing,
    rows: filtered,
    allRowsCount: allRows.length,
    summary,
    plans,
    settings,
  };
}

export async function getPlatformMadrasaSubscriptionDetail(
  madrasaId: string,
  dbClient?: any
): Promise<PlatformSubscriptionDetailData> {
  const db = dbClient || (await createAdminClient());
  const [bundle, plansRes, paymentsRes, eventsRes, studentCountRes, websiteRes] =
    await Promise.all([
      getMadrasaSubscriptionBundle(madrasaId, db),
      listSubscriptionPlans(undefined, db),
      db
        .from("subscription_payments")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .order("paid_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(50),
      db
        .from("subscription_events")
        .select("*")
        .eq("madrasa_id", madrasaId)
        .order("created_at", { ascending: false })
        .limit(60),
      applyActiveFilter(
        db
          .from("students")
          .select("id", { count: "exact", head: true })
          .eq("madrasa_id", madrasaId)
      ),
      db
        .from("madrasa_settings")
        .select("setting_value")
        .eq("madrasa_id", madrasaId)
        .eq("namespace", "website")
        .eq("setting_key", "public_website_config")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  const payments: SubscriptionPaymentRecord[] =
    !paymentsRes.error && Array.isArray(paymentsRes.data)
      ? paymentsRes.data.map((p: any) => ({
          id: String(p.id),
          receipt_no: String(p.receipt_no || ""),
          madrasa_id: String(p.madrasa_id),
          subscription_id: String(p.subscription_id),
          amount: Number(p.amount) || 0,
          currency: String(p.currency || "BDT"),
          method: normalizePaymentMethod(p.method) || "other",
          transaction_ref: p.transaction_ref != null ? String(p.transaction_ref) : null,
          paid_at: String(p.paid_at),
          period_start: String(p.period_start),
          period_end: String(p.period_end),
          plan_id: p.plan_id ? String(p.plan_id) : null,
          recorded_by: p.recorded_by ? String(p.recorded_by) : null,
          recorded_by_email: p.recorded_by_email ? String(p.recorded_by_email) : null,
          note: p.note != null ? String(p.note) : null,
          is_void: p.is_void === true,
          voided_at: p.voided_at ? String(p.voided_at) : null,
          voided_by: p.voided_by ? String(p.voided_by) : null,
          void_reason: p.void_reason != null ? String(p.void_reason) : null,
          created_at: String(p.created_at),
        }))
      : [];

  const events: SubscriptionEventRecord[] =
    !eventsRes.error && Array.isArray(eventsRes.data)
      ? eventsRes.data.map((e: any) => ({
          id: String(e.id),
          madrasa_id: String(e.madrasa_id),
          event_type: e.event_type as SubscriptionEventType,
          old_value: e.old_value ?? null,
          new_value: e.new_value ?? null,
          actor_id: e.actor_id ? String(e.actor_id) : null,
          actor_email: e.actor_email ? String(e.actor_email) : null,
          note: e.note != null ? String(e.note) : null,
          metadata: e.metadata ?? null,
          created_at: String(e.created_at),
        }))
      : [];

  const websiteSlug = !websiteRes.error && websiteRes.data
    ? parseWebsiteSummary(websiteRes.data.setting_value).slug
    : null;

  return {
    schemaReady: bundle.schemaReady && plansRes.schemaReady,
    subscription: bundle.subscription,
    plan: bundle.plan,
    effective: bundle.effective,
    settings: bundle.settings,
    plans: plansRes.plans,
    payments,
    events,
    studentCount: typeof studentCountRes.count === "number" ? studentCountRes.count : 0,
    websiteSlug,
  };
}

// -----------------------------------------------------------------------------
// Internal Persistence & Sync Helpers
// -----------------------------------------------------------------------------

async function syncMadrasaSubscriptionPlanColumn(
  db: any,
  madrasaId: string,
  planSlug: string | null | undefined,
  status: SubscriptionStatus
): Promise<void> {
  if (!madrasaId) return;
  const legacyValue = (planSlug && planSlug.trim()) || status || "free";
  try {
    await db
      .from("madrasas")
      .update({ subscription_plan: legacyValue })
      .eq("id", madrasaId);
  } catch {
    // non-fatal legacy display sync
  }
}

async function resolveAuditMadrasaId(
  db: any,
  actor: PlatformAdminActor,
  explicitMadrasaId?: string | null
): Promise<string> {
  if (explicitMadrasaId) return explicitMadrasaId;
  if (actor.madrasaId) return actor.madrasaId;
  try {
    const { data } = await db.from("madrasas").select("id").limit(1).maybeSingle();
    if (data?.id) return String(data.id);
  } catch {
    // ignore
  }
  return "";
}

async function recordSubscriptionEvent(
  db: any,
  params: {
    madrasaId: string;
    eventType: SubscriptionEventType;
    oldValue?: Record<string, any> | null;
    newValue?: Record<string, any> | null;
    actor: PlatformAdminActor;
    note?: string | null;
    metadata?: Record<string, any> | null;
  }
): Promise<void> {
  try {
    await db.from("subscription_events").insert({
      madrasa_id: params.madrasaId,
      event_type: params.eventType,
      old_value: params.oldValue ?? null,
      new_value: params.newValue ?? null,
      actor_id: params.actor.userId || null,
      actor_email: params.actor.email || null,
      note: params.note?.trim() || null,
      metadata: params.metadata ?? null,
    });
  } catch (err: any) {
    console.warn("[subscription-server] subscription_events insert warning:", err?.message);
  }
}

async function writePlatformSubscriptionAudit(
  db: any,
  deps: SubscriptionWriteDeps | undefined,
  params: {
    madrasaId?: string | null;
    actor: PlatformAdminActor;
    action: string;
    entityType: string;
    entityId: string;
    entityLabel?: string | null;
    summary: string;
    oldValue?: unknown;
    newValue?: unknown;
    metadata?: Record<string, unknown>;
    severity?: "INFO" | "WARNING" | "CRITICAL";
  }
): Promise<void> {
  const writer = deps?.auditWriter || logAuditEvent;
  const auditMadrasaId = await resolveAuditMadrasaId(db, params.actor, params.madrasaId);
  if (!auditMadrasaId) return;
  try {
    await writer({
      madrasaId: auditMadrasaId,
      actorId: params.actor.userId,
      actorName: params.actor.fullName,
      actorEmail: params.actor.email,
      actorRole: "platform_admin",
      module: "platform",
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      entityLabel: params.entityLabel || params.entityId,
      summary: params.summary,
      oldValue: params.oldValue,
      newValue: params.newValue,
      metadata: {
        platform_admin_id: params.actor.userId,
        platform_admin_email: params.actor.email,
        ...(params.metadata || {}),
      },
      severity: params.severity || "INFO",
    });
  } catch (err: any) {
    console.warn("[subscription-server] audit write warning:", err?.message);
  }
}

async function fetchPlanById(db: any, planId: string | null | undefined): Promise<SubscriptionPlanRecord | null> {
  if (!planId) return null;
  const { data, error } = await db
    .from("subscription_plans")
    .select("*")
    .eq("id", planId)
    .maybeSingle();
  if (error || !data) return null;
  return normalizePlanRow(data);
}

async function fetchDefaultTrialPlan(db: any): Promise<SubscriptionPlanRecord | null> {
  const { data, error } = await db
    .from("subscription_plans")
    .select("*")
    .eq("is_default_trial", true)
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();
  if (!error && data) return normalizePlanRow(data);

  const fallback = await db
    .from("subscription_plans")
    .select("*")
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!fallback.error && fallback.data) return normalizePlanRow(fallback.data);
  return null;
}

async function ensureSubscriptionRowForMutation(
  db: any,
  madrasaId: string,
  actor: PlatformAdminActor
): Promise<{ ok: true; row: MadrasaSubscriptionRecord; schemaMissing?: false } | { ok: false; error: string; schemaMissing?: boolean }> {
  const { data: existing, error: readErr } = await db
    .from("madrasa_subscriptions")
    .select("*")
    .eq("madrasa_id", madrasaId)
    .maybeSingle();

  if (readErr) {
    if (isSubscriptionSchemaMissingError(readErr)) {
      return {
        ok: false,
        schemaMissing: true,
        error: "সাবস্ক্রিপশন টেবিল এখনো তৈরি হয়নি — supabase_followup172_subscription_migration.sql রান করুন।",
      };
    }
    return { ok: false, error: readErr.message || "সাবস্ক্রিপশন পড়া যায়নি।" };
  }

  if (existing) {
    return { ok: true, row: normalizeSubscriptionRow(existing) };
  }

  // Create baseline row on-demand if a madrasa had none yet
  const nowIso = new Date().toISOString();
  const { data: inserted, error: insErr } = await db
    .from("madrasa_subscriptions")
    .insert({
      madrasa_id: madrasaId,
      plan_id: null,
      status: "lifetime",
      grandfathered: false,
      status_changed_at: nowIso,
      status_changed_by: actor.userId,
      updated_at: nowIso,
    })
    .select("*")
    .single();

  if (insErr || !inserted) {
    return { ok: false, error: insErr?.message || "সাবস্ক্রিপশন রেকর্ড তৈরি করা যায়নি।" };
  }
  return { ok: true, row: normalizeSubscriptionRow(inserted) };
}

async function allocateNextPaymentReceiptNo(db: any): Promise<string> {
  const { data } = await db
    .from("subscription_payments")
    .select("receipt_no")
    .order("receipt_no", { ascending: false })
    .limit(50);

  let maxSeq = 0;
  for (const row of Array.isArray(data) ? data : []) {
    const seq = parsePaymentReceiptSeq(row?.receipt_no);
    if (seq > maxSeq) maxSeq = seq;
  }
  return formatPaymentReceiptNo(maxSeq + 1);
}

// -----------------------------------------------------------------------------
// Initial Subscription Creation on Signup Approval / Platform Create (Spec §3.5)
// -----------------------------------------------------------------------------

export interface InitializeNewMadrasaSubscriptionInput {
  actor: PlatformAdminActor;
  madrasaId: string;
  madrasaName?: string;
  planId?: string | null;
  status?: SubscriptionStatus;
  trialDays?: number | null;
  note?: string | null;
  /** Default false when invoked inside createMadrasaFromPlatform (which writes PLATFORM_MADRASA_CREATED). */
  writeAudit?: boolean;
}

/**
 * Creates the initial subscription row for a newly approved or platform-created madrasa.
 * Strictly fail-soft (Spec §3.5): errors are logged and returned cleanly so signup
 * approval or madrasa creation is NEVER blocked.
 */
export async function initializeSubscriptionForNewMadrasa(
  input: InitializeNewMadrasaSubscriptionInput,
  deps?: SubscriptionWriteDeps
): Promise<{
  ok: boolean;
  subscription?: MadrasaSubscriptionRecord;
  planSlug?: string | null;
  error?: string;
}> {
  try {
    const db = deps?.dbClient || (await createAdminClient());
    const now = deps?.now || new Date();
    const nowIso = now.toISOString();
    const todayDhaka = toDhakaDateString(now);

    const { schemaReady, settings } = await getSubscriptionPlatformSettings(db);
    if (!schemaReady) {
      return { ok: false, error: "subscription schema not ready" };
    }

    const status = normalizeSubscriptionStatus(input.status || "trial", "trial");

    let plan: SubscriptionPlanRecord | null = null;
    if (input.planId) {
      plan = await fetchPlanById(db, input.planId);
    }
    if (!plan && status !== "free" && status !== "lifetime") {
      plan = await fetchDefaultTrialPlan(db);
    }

    const effectiveTrialDays =
      typeof input.trialDays === "number" && Number.isFinite(input.trialDays) && input.trialDays >= 0
        ? Math.trunc(input.trialDays)
        : plan?.trial_days !== null && plan?.trial_days !== undefined
          ? Math.max(0, Math.trunc(plan.trial_days))
          : settings.trialDaysDefault;

    const effectiveGraceDays =
      plan?.grace_days !== null && plan?.grace_days !== undefined
        ? Math.max(0, Math.trunc(plan.grace_days))
        : settings.graceDaysDefault;

    const insertPayload: Record<string, any> = {
      madrasa_id: input.madrasaId,
      plan_id: plan?.id ?? null,
      status,
      grandfathered: false,
      admin_note: input.note?.trim() || null,
      status_changed_at: nowIso,
      status_changed_by: input.actor.userId || null,
      updated_at: nowIso,
    };

    if (status === "trial") {
      const endDay = addDhakaDays(todayDhaka, effectiveTrialDays);
      insertPayload.trial_started_at = nowIso;
      insertPayload.trial_ends_at = endOfDhakaDayIso(endDay);
      insertPayload.grace_ends_at =
        effectiveGraceDays > 0
          ? endOfDhakaDayIso(addDhakaDays(endDay, effectiveGraceDays))
          : insertPayload.trial_ends_at;
    } else if (status === "paid") {
      const periodRes = computePaymentPeriod({ duration: "1m", paidAt: now, now });
      if (periodRes.ok) {
        insertPayload.current_period_start = periodRes.data.periodStart;
        insertPayload.current_period_end = periodRes.data.periodEnd;
        insertPayload.billing_cycle = periodRes.data.billingCycle;
        insertPayload.next_billing_date = periodRes.data.nextBillingDate;
        insertPayload.grace_ends_at =
          effectiveGraceDays > 0
            ? endOfDhakaDayIso(addDhakaDays(periodRes.data.endDateDhaka, effectiveGraceDays))
            : periodRes.data.periodEnd;
      }
    }

    const { data: inserted, error: insErr } = await db
      .from("madrasa_subscriptions")
      .insert(insertPayload)
      .select("*")
      .single();

    if (insErr || !inserted) {
      if (!isSubscriptionSchemaMissingError(insErr)) {
        console.warn(
          "[subscription-server] initializeSubscriptionForNewMadrasa insert warning:",
          insErr?.message
        );
      }
      return { ok: false, error: insErr?.message || "Subscription insert failed" };
    }

    const subscription = normalizeSubscriptionRow(inserted);

    await syncMadrasaSubscriptionPlanColumn(db, input.madrasaId, plan?.slug, status);

    await recordSubscriptionEvent(db, {
      madrasaId: input.madrasaId,
      eventType: "created",
      oldValue: null,
      newValue: {
        status,
        plan_id: plan?.id ?? null,
        plan_slug: plan?.slug ?? null,
        trial_ends_at: subscription.trial_ends_at,
        current_period_end: subscription.current_period_end,
      },
      actor: input.actor,
      note:
        input.note?.trim() ||
        (status === "trial"
          ? `${effectiveTrialDays} দিনের ফ্রি ট্রায়াল শুরু হয়েছে`
          : `প্রাথমিক অবস্থা: ${SUBSCRIPTION_STATUS_LABEL_BN[status]}`),
    });

    if (input.writeAudit) {
      await writePlatformSubscriptionAudit(db, deps, {
        madrasaId: input.madrasaId,
        actor: input.actor,
        action: "PLATFORM_SUBSCRIPTION_CREATED",
        entityType: "madrasa_subscription",
        entityId: subscription.id,
        entityLabel: input.madrasaName || input.madrasaId,
        summary: `নতুন মাদরাসার সাবস্ক্রিপশন তৈরি করা হয়েছে (${SUBSCRIPTION_STATUS_LABEL_BN[status]}${plan ? ` · ${plan.name_bn}` : ""})।`,
        newValue: {
          status,
          plan_slug: plan?.slug ?? null,
          trial_ends_at: subscription.trial_ends_at,
        },
      });
    }

    invalidateRequestCaches(input.madrasaId);
    return { ok: true, subscription, planSlug: plan?.slug ?? null };
  } catch (err: any) {
    console.warn(
      "[subscription-server] initializeSubscriptionForNewMadrasa exception (fail-soft):",
      err?.message
    );
    return { ok: false, error: err?.message || "Subscription initialization failed" };
  }
}

// -----------------------------------------------------------------------------
// Platform Control Mutations (Spec §3.2, §3.3, §3.4)
// -----------------------------------------------------------------------------

export async function changeMadrasaSubscriptionStatus(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    nextStatus: SubscriptionStatus;
    note?: string;
    trialDays?: number;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; subscription?: MadrasaSubscriptionRecord; error?: string; schemaMissing?: boolean }> {
  const db = deps?.dbClient || (await createAdminClient());
  const now = deps?.now || new Date();
  const nowIso = now.toISOString();
  const todayDhaka = toDhakaDateString(now);

  const nextStatus = normalizeSubscriptionStatus(params.nextStatus, "trial");
  if (params.nextStatus !== nextStatus) {
    return { ok: false, error: "অবৈধ সাবস্ক্রিপশন অবস্থা।" };
  }

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;
  const [{ settings }, plan] = await Promise.all([
    getSubscriptionPlatformSettings(db),
    fetchPlanById(db, prev.plan_id),
  ]);

  const effectiveGraceDays =
    plan?.grace_days !== null && plan?.grace_days !== undefined
      ? Math.max(0, Math.trunc(plan.grace_days))
      : settings.graceDaysDefault;

  const patch: Record<string, any> = {
    status: nextStatus,
    status_changed_at: nowIso,
    status_changed_by: params.actor.userId,
    updated_at: nowIso,
  };

  if (nextStatus === "trial") {
    const days =
      typeof params.trialDays === "number" &&
      Number.isFinite(params.trialDays) &&
      params.trialDays >= 0
        ? Math.trunc(params.trialDays)
        : plan?.trial_days ?? settings.trialDaysDefault;
    const endDay = addDhakaDays(todayDhaka, days);
    patch.trial_started_at = prev.trial_started_at || nowIso;
    patch.trial_ends_at = endOfDhakaDayIso(endDay);
    patch.grace_ends_at =
      effectiveGraceDays > 0
        ? endOfDhakaDayIso(addDhakaDays(endDay, effectiveGraceDays))
        : patch.trial_ends_at;
  } else if (nextStatus === "paid") {
    // If no active period end exists, grant 1 month from today by default
    const existingEnd = prev.current_period_end
      ? diffDhakaDays(prev.current_period_end, now)
      : null;
    if (existingEnd === null || existingEnd < 0) {
      const periodRes = computePaymentPeriod({ duration: "1m", paidAt: now, now });
      if (periodRes.ok) {
        patch.current_period_start = periodRes.data.periodStart;
        patch.current_period_end = periodRes.data.periodEnd;
        patch.billing_cycle = prev.billing_cycle || periodRes.data.billingCycle;
        patch.next_billing_date = periodRes.data.nextBillingDate;
        patch.grace_ends_at =
          effectiveGraceDays > 0
            ? endOfDhakaDayIso(addDhakaDays(periodRes.data.endDateDhaka, effectiveGraceDays))
            : periodRes.data.periodEnd;
      }
    }
  } else if (nextStatus === "free" || nextStatus === "lifetime") {
    patch.grace_ends_at = null;
  }

  const { data: updated, error: updErr } = await db
    .from("madrasa_subscriptions")
    .update(patch)
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "অবস্থা পরিবর্তন করা যায়নি।" };
  }

  const nextRow = normalizeSubscriptionRow(updated);
  await syncMadrasaSubscriptionPlanColumn(db, params.madrasaId, plan?.slug, nextStatus);

  const cleanNote = params.note?.trim().slice(0, 500) || null;
  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "status_changed",
    oldValue: {
      status: prev.status,
      trial_ends_at: prev.trial_ends_at,
      current_period_end: prev.current_period_end,
    },
    newValue: {
      status: nextRow.status,
      trial_ends_at: nextRow.trial_ends_at,
      current_period_end: nextRow.current_period_end,
    },
    actor: params.actor,
    note: cleanNote,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_STATUS_CHANGED",
    entityType: "madrasa_subscription",
    entityId: nextRow.id,
    summary: `সাবস্ক্রিপশন অবস্থা পরিবর্তন: ${SUBSCRIPTION_STATUS_LABEL_BN[prev.status]} → ${SUBSCRIPTION_STATUS_LABEL_BN[nextRow.status]}${cleanNote ? ` (${cleanNote})` : ""}।`,
    oldValue: { status: prev.status },
    newValue: { status: nextRow.status },
    metadata: { reason: cleanNote },
    severity: nextRow.status === "suspended" ? "CRITICAL" : "WARNING",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, subscription: nextRow };
}

export async function extendMadrasaTrial(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    addDays?: number;
    exactEndDate?: string;
    note?: string;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; subscription?: MadrasaSubscriptionRecord; error?: string; schemaMissing?: boolean }> {
  const db = deps?.dbClient || (await createAdminClient());
  const now = deps?.now || new Date();
  const nowIso = now.toISOString();
  const todayDhaka = toDhakaDateString(now);

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;
  const [{ settings }, plan] = await Promise.all([
    getSubscriptionPlatformSettings(db),
    fetchPlanById(db, prev.plan_id),
  ]);

  let targetEndDay = "";
  if (params.exactEndDate && params.exactEndDate.trim()) {
    const cleanDay = toDhakaDateStringFrom(params.exactEndDate.trim());
    if (!cleanDay || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDay)) {
      return { ok: false, error: "সঠিক ট্রায়াল শেষের তারিখ দিন (YYYY-MM-DD)।" };
    }
    targetEndDay = cleanDay;
  } else if (
    typeof params.addDays === "number" &&
    Number.isFinite(params.addDays) &&
    params.addDays > 0 &&
    params.addDays <= 3650
  ) {
    const days = Math.trunc(params.addDays);
    const existingDay = prev.trial_ends_at ? toDhakaDateStringFrom(prev.trial_ends_at) : "";
    const baseDay =
      existingDay && (diffDhakaDays(existingDay, todayDhaka) ?? -1) >= 0
        ? existingDay
        : todayDhaka;
    targetEndDay = addDhakaDays(baseDay, days);
  } else {
    return { ok: false, error: "সঠিক দিন সংখ্যা বা তারিখ নির্ধারণ করুন।" };
  }

  const effectiveGraceDays =
    plan?.grace_days !== null && plan?.grace_days !== undefined
      ? Math.max(0, Math.trunc(plan.grace_days))
      : settings.graceDaysDefault;

  const nextTrialEndsAt = endOfDhakaDayIso(targetEndDay);
  const nextGraceEndsAt =
    effectiveGraceDays > 0
      ? endOfDhakaDayIso(addDhakaDays(targetEndDay, effectiveGraceDays))
      : nextTrialEndsAt;

  const nextStatus: SubscriptionStatus =
    prev.status === "unpaid" || prev.status === "trial" ? "trial" : prev.status;

  const { data: updated, error: updErr } = await db
    .from("madrasa_subscriptions")
    .update({
      status: nextStatus,
      trial_started_at: prev.trial_started_at || nowIso,
      trial_ends_at: nextTrialEndsAt,
      grace_ends_at: nextGraceEndsAt,
      status_changed_at: nextStatus !== prev.status ? nowIso : prev.status_changed_at,
      status_changed_by: nextStatus !== prev.status ? params.actor.userId : prev.status_changed_by,
      updated_at: nowIso,
    })
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "ট্রায়াল বাড়ানো যায়নি।" };
  }

  const nextRow = normalizeSubscriptionRow(updated);
  await syncMadrasaSubscriptionPlanColumn(db, params.madrasaId, plan?.slug, nextRow.status);

  const cleanNote =
    params.note?.trim().slice(0, 500) ||
    (params.addDays
      ? `ট্রায়াল +${Math.trunc(params.addDays)} দিন বাড়ানো হয়েছে (${targetEndDay} পর্যন্ত)`
      : `ট্রায়াল শেষের তারিখ ${targetEndDay} নির্ধারণ করা হয়েছে`);

  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "trial_extended",
    oldValue: {
      status: prev.status,
      trial_ends_at: prev.trial_ends_at,
      grace_ends_at: prev.grace_ends_at,
    },
    newValue: {
      status: nextRow.status,
      trial_ends_at: nextRow.trial_ends_at,
      grace_ends_at: nextRow.grace_ends_at,
    },
    actor: params.actor,
    note: cleanNote,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_TRIAL_EXTENDED",
    entityType: "madrasa_subscription",
    entityId: nextRow.id,
    summary: cleanNote,
    oldValue: { trial_ends_at: prev.trial_ends_at },
    newValue: { trial_ends_at: nextRow.trial_ends_at },
    severity: "INFO",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, subscription: nextRow };
}

export async function recordSubscriptionPaymentAndActivate(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    amount: number;
    method: PaymentMethod;
    transactionRef?: string | null;
    paidAt?: string | null;
    duration: PaymentDurationPreset;
    customStartDate?: string | null;
    customEndDate?: string | null;
    planId?: string | null;
    note?: string | null;
  },
  deps?: SubscriptionWriteDeps
): Promise<{
  ok: boolean;
  payment?: SubscriptionPaymentRecord;
  subscription?: MadrasaSubscriptionRecord;
  error?: string;
  schemaMissing?: boolean;
}> {
  const db = deps?.dbClient || (await createAdminClient());
  const now = deps?.now || new Date();
  const nowIso = now.toISOString();

  const amount = Number(params.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 100_000_000) {
    return { ok: false, error: "সঠিক টাকার পরিমাণ লিখুন (০ বা ততোধিক)।" };
  }
  const roundedAmount = Math.round(amount * 100) / 100;

  const method = normalizePaymentMethod(params.method);
  if (!method) {
    return { ok: false, error: "পেমেন্ট মাধ্যম সঠিক নয়।" };
  }

  let paidAtIso = nowIso;
  if (params.paidAt && params.paidAt.trim()) {
    const rawPaid = params.paidAt.trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(rawPaid)
      ? new Date(`${rawPaid}T12:00:00+06:00`)
      : new Date(rawPaid);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "পেমেন্টের তারিখ সঠিক নয়।" };
    }
    paidAtIso = parsed.toISOString();
  }

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;

  const effectivePlanId = params.planId !== undefined ? params.planId || null : prev.plan_id;
  const [{ settings }, plan] = await Promise.all([
    getSubscriptionPlatformSettings(db),
    fetchPlanById(db, effectivePlanId),
  ]);

  if (effectivePlanId && !plan) {
    return { ok: false, error: "নির্বাচিত প্যাকেজ খুঁজে পাওয়া যায়নি।" };
  }

  const periodRes = computePaymentPeriod({
    currentPeriodEnd: prev.status === "paid" ? prev.current_period_end : null,
    paidAt: paidAtIso,
    duration: params.duration,
    customStartDate: params.customStartDate,
    customEndDate: params.customEndDate,
    now,
  });

  if (!periodRes.ok) {
    return { ok: false, error: periodRes.error };
  }
  const period = periodRes.data;

  const effectiveGraceDays =
    plan?.grace_days !== null && plan?.grace_days !== undefined
      ? Math.max(0, Math.trunc(plan.grace_days))
      : settings.graceDaysDefault;
  const nextGraceEndsAt =
    effectiveGraceDays > 0
      ? endOfDhakaDayIso(addDhakaDays(period.endDateDhaka, effectiveGraceDays))
      : period.periodEnd;

  const cleanRef = params.transactionRef?.trim().slice(0, 120) || null;
  const cleanNote = params.note?.trim().slice(0, 500) || null;

  // Insert payment with platform-wide sequential receipt number (retry on 23505 race)
  let insertedPayment: any = null;
  let lastPayErr: any = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const receiptNo = await allocateNextPaymentReceiptNo(db);
    const { data, error } = await db
      .from("subscription_payments")
      .insert({
        receipt_no: receiptNo,
        madrasa_id: params.madrasaId,
        subscription_id: prev.id,
        amount: roundedAmount,
        currency: "BDT",
        method,
        transaction_ref: cleanRef,
        paid_at: paidAtIso,
        period_start: period.periodStart,
        period_end: period.periodEnd,
        plan_id: plan?.id ?? null,
        recorded_by: params.actor.userId || null,
        recorded_by_email: params.actor.email || null,
        note: cleanNote,
        is_void: false,
      })
      .select("*")
      .single();

    if (!error && data) {
      insertedPayment = data;
      lastPayErr = null;
      break;
    }
    lastPayErr = error;
    if (String(error?.code || "") !== "23505") break;
  }

  if (!insertedPayment) {
    return { ok: false, error: lastPayErr?.message || "পেমেন্ট সংরক্ষণ করা যায়নি।" };
  }

  const { data: updatedSub, error: subUpdErr } = await db
    .from("madrasa_subscriptions")
    .update({
      plan_id: plan?.id ?? prev.plan_id,
      status: "paid",
      current_period_start: period.periodStart,
      current_period_end: period.periodEnd,
      grace_ends_at: nextGraceEndsAt,
      billing_cycle: period.billingCycle,
      next_billing_date: period.nextBillingDate,
      status_changed_at: nowIso,
      status_changed_by: params.actor.userId,
      updated_at: nowIso,
    })
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (subUpdErr || !updatedSub) {
    // Compensate: mark inserted payment void so ledger stays honest
    await db
      .from("subscription_payments")
      .update({
        is_void: true,
        voided_at: nowIso,
        voided_by: params.actor.userId,
        void_reason: "সাবস্ক্রিপশন হালনাগাদ ব্যর্থ হওয়ায় স্বয়ংক্রিয় বাতিল",
      })
      .eq("id", insertedPayment.id);
    return { ok: false, error: subUpdErr?.message || "সাবস্ক্রিপশন পেইড করা যায়নি।" };
  }

  const nextSub = normalizeSubscriptionRow(updatedSub);
  await syncMadrasaSubscriptionPlanColumn(db, params.madrasaId, plan?.slug, "paid");

  const paymentRecord: SubscriptionPaymentRecord = {
    id: String(insertedPayment.id),
    receipt_no: String(insertedPayment.receipt_no),
    madrasa_id: String(insertedPayment.madrasa_id),
    subscription_id: String(insertedPayment.subscription_id),
    amount: Number(insertedPayment.amount),
    currency: String(insertedPayment.currency || "BDT"),
    method,
    transaction_ref: cleanRef,
    paid_at: String(insertedPayment.paid_at),
    period_start: String(insertedPayment.period_start),
    period_end: String(insertedPayment.period_end),
    plan_id: insertedPayment.plan_id ? String(insertedPayment.plan_id) : null,
    recorded_by: insertedPayment.recorded_by ? String(insertedPayment.recorded_by) : null,
    recorded_by_email: insertedPayment.recorded_by_email
      ? String(insertedPayment.recorded_by_email)
      : null,
    note: cleanNote,
    is_void: false,
    created_at: String(insertedPayment.created_at),
  };

  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "payment_recorded",
    oldValue: {
      status: prev.status,
      current_period_end: prev.current_period_end,
    },
    newValue: {
      status: "paid",
      receipt_no: paymentRecord.receipt_no,
      amount: roundedAmount,
      method,
      transaction_ref: cleanRef,
      period_start: period.periodStart,
      period_end: period.periodEnd,
      plan_slug: plan?.slug ?? null,
    },
    actor: params.actor,
    note: cleanNote || `রসিদ ${paymentRecord.receipt_no} · ৳${roundedAmount} (${period.startDateDhaka} → ${period.endDateDhaka})`,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_PAYMENT_RECORDED",
    entityType: "subscription_payment",
    entityId: paymentRecord.id,
    entityLabel: paymentRecord.receipt_no,
    summary: `সাবস্ক্রিপশন পেমেন্ট নথিভুক্ত (${paymentRecord.receipt_no}): ৳${roundedAmount} (${method}) — মেয়াদ ${period.startDateDhaka} থেকে ${period.endDateDhaka}।`,
    oldValue: { status: prev.status, current_period_end: prev.current_period_end },
    newValue: {
      receipt_no: paymentRecord.receipt_no,
      amount: roundedAmount,
      method,
      period_start: period.periodStart,
      period_end: period.periodEnd,
      status: "paid",
    },
    severity: "INFO",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, payment: paymentRecord, subscription: nextSub };
}

export async function voidSubscriptionPayment(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    paymentId: string;
    reason: string;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; error?: string }> {
  const cleanReason = String(params.reason || "").trim().slice(0, 500);
  if (cleanReason.length < 3) {
    return { ok: false, error: "পেমেন্ট বাতিলের কারণ স্পষ্টভাবে লিখুন।" };
  }

  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const { data: payment, error: readErr } = await db
    .from("subscription_payments")
    .select("*")
    .eq("id", params.paymentId)
    .eq("madrasa_id", params.madrasaId)
    .maybeSingle();

  if (readErr) {
    return { ok: false, error: readErr.message || "পেমেন্ট রেকর্ড পড়া যায়নি।" };
  }
  if (!payment) {
    return { ok: false, error: "পেমেন্ট রেকর্ড খুঁজে পাওয়া যায়নি।" };
  }
  if (payment.is_void) {
    return { ok: false, error: "এই পেমেন্ট রেকর্ডটি ইতিমধ্যেই বাতিল করা হয়েছে।" };
  }

  const { error: updErr } = await db
    .from("subscription_payments")
    .update({
      is_void: true,
      voided_at: nowIso,
      voided_by: params.actor.userId,
      void_reason: cleanReason,
    })
    .eq("id", params.paymentId)
    .eq("madrasa_id", params.madrasaId)
    .eq("is_void", false);

  if (updErr) {
    return { ok: false, error: updErr.message || "পেমেন্ট বাতিল করা যায়নি।" };
  }

  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "payment_voided",
    oldValue: {
      payment_id: payment.id,
      receipt_no: payment.receipt_no,
      amount: payment.amount,
      is_void: false,
    },
    newValue: {
      payment_id: payment.id,
      receipt_no: payment.receipt_no,
      is_void: true,
      void_reason: cleanReason,
    },
    actor: params.actor,
    note: `রসিদ ${payment.receipt_no} বাতিল: ${cleanReason}`,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_PAYMENT_VOIDED",
    entityType: "subscription_payment",
    entityId: String(payment.id),
    entityLabel: String(payment.receipt_no || payment.id),
    summary: `সাবস্ক্রিপশন পেমেন্ট বাতিল (Void): ${payment.receipt_no} (৳${payment.amount}) — কারণ: ${cleanReason}।`,
    oldValue: { is_void: false, amount: payment.amount },
    newValue: { is_void: true, void_reason: cleanReason },
    severity: "WARNING",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true };
}

export async function changeMadrasaSubscriptionPlan(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    planId: string | null;
    note?: string;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; subscription?: MadrasaSubscriptionRecord; error?: string; schemaMissing?: boolean }> {
  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;

  let nextPlan: SubscriptionPlanRecord | null = null;
  if (params.planId) {
    nextPlan = await fetchPlanById(db, params.planId);
    if (!nextPlan) {
      return { ok: false, error: "নির্বাচিত প্যাকেজ খুঁজে পাওয়া যায়নি।" };
    }
    if (!nextPlan.is_active && prev.plan_id !== nextPlan.id) {
      return { ok: false, error: "নিষ্ক্রিয় প্যাকেজ নতুন করে নির্ধারণ করা যাবে না।" };
    }
  }

  const prevPlan = await fetchPlanById(db, prev.plan_id);

  const { data: updated, error: updErr } = await db
    .from("madrasa_subscriptions")
    .update({
      plan_id: nextPlan?.id ?? null,
      updated_at: nowIso,
    })
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "প্যাকেজ পরিবর্তন করা যায়নি।" };
  }

  const nextRow = normalizeSubscriptionRow(updated);
  await syncMadrasaSubscriptionPlanColumn(db, params.madrasaId, nextPlan?.slug, nextRow.status);

  const cleanNote = params.note?.trim().slice(0, 500) || null;
  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "plan_changed",
    oldValue: { plan_id: prev.plan_id, plan_slug: prevPlan?.slug ?? null },
    newValue: { plan_id: nextRow.plan_id, plan_slug: nextPlan?.slug ?? null },
    actor: params.actor,
    note: cleanNote || `${prevPlan?.name_bn || "কাস্টম/নেই"} → ${nextPlan?.name_bn || "কাস্টম/নেই"}`,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_PLAN_CHANGED",
    entityType: "madrasa_subscription",
    entityId: nextRow.id,
    summary: `প্যাকেজ পরিবর্তন: ${prevPlan?.name_bn || "কাস্টম"} → ${nextPlan?.name_bn || "কাস্টম"}।`,
    oldValue: { plan_id: prev.plan_id, plan_slug: prevPlan?.slug ?? null },
    newValue: { plan_id: nextRow.plan_id, plan_slug: nextPlan?.slug ?? null },
    severity: "INFO",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, subscription: nextRow };
}

export async function updateMadrasaSubscriptionOverrides(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    studentLimitOverride: number | null;
    priceOverrideMonthly: number | null;
    discountPercent: number | null;
    discountNote: string | null;
    expiryBehaviorOverride: ExpiryBehavior | null;
    enforcementOverride: "off" | null;
    autoRenewNote?: string | null;
    note?: string | null;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; subscription?: MadrasaSubscriptionRecord; error?: string; schemaMissing?: boolean }> {
  if (
    params.studentLimitOverride !== null &&
    (!Number.isInteger(params.studentLimitOverride) || params.studentLimitOverride < 0)
  ) {
    return { ok: false, error: "ছাত্র সীমা ০ বা ততোধিক পূর্ণসংখ্যা হতে হবে।" };
  }
  if (
    params.priceOverrideMonthly !== null &&
    (!Number.isFinite(params.priceOverrideMonthly) || params.priceOverrideMonthly < 0)
  ) {
    return { ok: false, error: "মাসিক বিশেষ দাম ০ বা ততোধিক হতে হবে।" };
  }
  if (
    params.discountPercent !== null &&
    (!Number.isFinite(params.discountPercent) ||
      params.discountPercent < 0 ||
      params.discountPercent > 100)
  ) {
    return { ok: false, error: "ছাড় ০ থেকে ১০০ শতাংশের মধ্যে হতে হবে।" };
  }

  const expiryOverride =
    params.expiryBehaviorOverride === null
      ? null
      : normalizeExpiryBehavior(params.expiryBehaviorOverride, null);
  if (params.expiryBehaviorOverride !== null && !expiryOverride) {
    return { ok: false, error: "অবৈধ মেয়াদোত্তীর্ণ আচরণ নির্বাচন করা হয়েছে।" };
  }

  const enforcementOverride = params.enforcementOverride === "off" ? "off" : null;

  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;

  const patch: Record<string, any> = {
    student_limit_override: params.studentLimitOverride,
    price_override_monthly:
      params.priceOverrideMonthly !== null
        ? Math.round(params.priceOverrideMonthly * 100) / 100
        : null,
    discount_percent:
      params.discountPercent !== null ? Math.round(params.discountPercent * 100) / 100 : null,
    discount_note: params.discountNote?.trim().slice(0, 300) || null,
    expiry_behavior_override: expiryOverride,
    enforcement_override: enforcementOverride,
    updated_at: nowIso,
  };
  if (params.autoRenewNote !== undefined) {
    patch.auto_renew_note = params.autoRenewNote?.trim().slice(0, 300) || null;
  }

  const { data: updated, error: updErr } = await db
    .from("madrasa_subscriptions")
    .update(patch)
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "ওভাররাইড সংরক্ষণ করা যায়নি।" };
  }

  const nextRow = normalizeSubscriptionRow(updated);
  const cleanNote = params.note?.trim().slice(0, 500) || null;

  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "override_changed",
    oldValue: {
      student_limit_override: prev.student_limit_override,
      price_override_monthly: prev.price_override_monthly,
      discount_percent: prev.discount_percent,
      expiry_behavior_override: prev.expiry_behavior_override,
      enforcement_override: prev.enforcement_override,
    },
    newValue: {
      student_limit_override: nextRow.student_limit_override,
      price_override_monthly: nextRow.price_override_monthly,
      discount_percent: nextRow.discount_percent,
      expiry_behavior_override: nextRow.expiry_behavior_override,
      enforcement_override: nextRow.enforcement_override,
    },
    actor: params.actor,
    note: cleanNote,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_OVERRIDE_UPDATED",
    entityType: "madrasa_subscription",
    entityId: nextRow.id,
    summary: `কাস্টম ওভাররাইড হালনাগাদ করা হয়েছে${cleanNote ? ` (${cleanNote})` : ""}।`,
    oldValue: {
      student_limit_override: prev.student_limit_override,
      enforcement_override: prev.enforcement_override,
      expiry_behavior_override: prev.expiry_behavior_override,
    },
    newValue: {
      student_limit_override: nextRow.student_limit_override,
      enforcement_override: nextRow.enforcement_override,
      expiry_behavior_override: nextRow.expiry_behavior_override,
    },
    severity: "WARNING",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, subscription: nextRow };
}

export async function updateMadrasaSubscriptionDates(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    trialEndsDate?: string | null;
    currentPeriodStartDate?: string | null;
    currentPeriodEndDate?: string | null;
    graceEndsDate?: string | null;
    nextBillingDate?: string | null;
    billingCycle?: BillingCycle | null;
    note?: string | null;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; subscription?: MadrasaSubscriptionRecord; error?: string; schemaMissing?: boolean }> {
  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;

  const parseEndDate = (raw: string | null | undefined, label: string) => {
    if (raw === undefined) return { touched: false, iso: undefined as string | null | undefined };
    if (raw === null || raw.trim() === "") return { touched: true, iso: null };
    const clean = toDhakaDateStringFrom(raw.trim());
    if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      return { touched: true, error: `${label} সঠিক নয় (YYYY-MM-DD)।` };
    }
    return { touched: true, iso: endOfDhakaDayIso(clean), dateStr: clean };
  };

  const parseStartDate = (raw: string | null | undefined, label: string) => {
    if (raw === undefined) return { touched: false, iso: undefined as string | null | undefined };
    if (raw === null || raw.trim() === "") return { touched: true, iso: null };
    const clean = toDhakaDateStringFrom(raw.trim());
    if (!clean || !/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
      return { touched: true, error: `${label} সঠিক নয় (YYYY-MM-DD)।` };
    }
    return { touched: true, iso: startOfDhakaDayIso(clean), dateStr: clean };
  };

  const tEnd = parseEndDate(params.trialEndsDate, "ট্রায়াল শেষের তারিখ");
  if ("error" in tEnd && tEnd.error) return { ok: false, error: tEnd.error };

  const pStart = parseStartDate(params.currentPeriodStartDate, "মেয়াদ শুরুর তারিখ");
  if ("error" in pStart && pStart.error) return { ok: false, error: pStart.error };

  const pEnd = parseEndDate(params.currentPeriodEndDate, "মেয়াদ শেষের তারিখ");
  if ("error" in pEnd && pEnd.error) return { ok: false, error: pEnd.error };

  const gEnd = parseEndDate(params.graceEndsDate, "গ্রেস শেষের তারিখ");
  if ("error" in gEnd && gEnd.error) return { ok: false, error: gEnd.error };

  if (
    pStart.touched &&
    pEnd.touched &&
    pStart.iso &&
    pEnd.iso &&
    (diffDhakaDays(pEnd.iso, pStart.iso) ?? -1) < 0
  ) {
    return { ok: false, error: "মেয়াদ শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।" };
  }

  const patch: Record<string, any> = { updated_at: nowIso };
  if (tEnd.touched) patch.trial_ends_at = tEnd.iso;
  if (pStart.touched) patch.current_period_start = pStart.iso;
  if (pEnd.touched) patch.current_period_end = pEnd.iso;
  if (gEnd.touched) patch.grace_ends_at = gEnd.iso;
  if (params.nextBillingDate !== undefined) {
    if (!params.nextBillingDate || !params.nextBillingDate.trim()) {
      patch.next_billing_date = null;
    } else {
      const cleanNb = toDhakaDateStringFrom(params.nextBillingDate.trim());
      if (!cleanNb || !/^\d{4}-\d{2}-\d{2}$/.test(cleanNb)) {
        return { ok: false, error: "পরবর্তী বিলিং তারিখ সঠিক নয়।" };
      }
      patch.next_billing_date = cleanNb;
    }
  }
  if (params.billingCycle !== undefined) {
    patch.billing_cycle = normalizeBillingCycle(params.billingCycle);
  }

  const { data: updated, error: updErr } = await db
    .from("madrasa_subscriptions")
    .update(patch)
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "তারিখ হালনাগাদ করা যায়নি।" };
  }

  const nextRow = normalizeSubscriptionRow(updated);
  const cleanNote = params.note?.trim().slice(0, 500) || null;

  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "period_updated",
    oldValue: {
      trial_ends_at: prev.trial_ends_at,
      current_period_start: prev.current_period_start,
      current_period_end: prev.current_period_end,
      grace_ends_at: prev.grace_ends_at,
    },
    newValue: {
      trial_ends_at: nextRow.trial_ends_at,
      current_period_start: nextRow.current_period_start,
      current_period_end: nextRow.current_period_end,
      grace_ends_at: nextRow.grace_ends_at,
    },
    actor: params.actor,
    note: cleanNote,
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_DATES_UPDATED",
    entityType: "madrasa_subscription",
    entityId: nextRow.id,
    summary: `মেয়াদ/গ্রেস তারিখ পরিবর্তন করা হয়েছে${cleanNote ? ` (${cleanNote})` : ""}।`,
    oldValue: {
      trial_ends_at: prev.trial_ends_at,
      current_period_end: prev.current_period_end,
      grace_ends_at: prev.grace_ends_at,
    },
    newValue: {
      trial_ends_at: nextRow.trial_ends_at,
      current_period_end: nextRow.current_period_end,
      grace_ends_at: nextRow.grace_ends_at,
    },
    severity: "INFO",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, subscription: nextRow };
}

export async function updateMadrasaSubscriptionAdminNote(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    adminNote: string | null;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; subscription?: MadrasaSubscriptionRecord; error?: string; schemaMissing?: boolean }> {
  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const ensured = await ensureSubscriptionRowForMutation(db, params.madrasaId, params.actor);
  if (!ensured.ok) {
    return { ok: false, error: ensured.error, schemaMissing: ensured.schemaMissing };
  }
  const prev = ensured.row;
  const cleanNote = params.adminNote?.trim().slice(0, 2000) || null;

  const { data: updated, error: updErr } = await db
    .from("madrasa_subscriptions")
    .update({ admin_note: cleanNote, updated_at: nowIso })
    .eq("madrasa_id", params.madrasaId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "অ্যাডমিন নোট সংরক্ষণ করা যায়নি।" };
  }

  const nextRow = normalizeSubscriptionRow(updated);
  await recordSubscriptionEvent(db, {
    madrasaId: params.madrasaId,
    eventType: "note_updated",
    oldValue: { admin_note: prev.admin_note },
    newValue: { admin_note: nextRow.admin_note },
    actor: params.actor,
    note: cleanNote ? cleanNote.slice(0, 160) : "অ্যাডমিন নোট মুছে ফেলা হয়েছে",
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId: params.madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_NOTE_UPDATED",
    entityType: "madrasa_subscription",
    entityId: nextRow.id,
    summary: "প্ল্যাটফর্ম অ্যাডমিন নোট হালনাগাদ করা হয়েছে।",
    oldValue: { admin_note: prev.admin_note },
    newValue: { admin_note: nextRow.admin_note },
    severity: "INFO",
  });

  invalidateRequestCaches(params.madrasaId);
  return { ok: true, subscription: nextRow };
}

// -----------------------------------------------------------------------------
// Plan CRUD (Spec §3.3)
// -----------------------------------------------------------------------------

export interface SubscriptionPlanWriteInput {
  slug: string;
  name_bn: string;
  name_en: string;
  description_bn?: string | null;
  student_limit?: number | null;
  teacher_limit?: number | null;
  branch_limit?: number | null;
  /** null = all modules allowed; string[] = restricted to those module IDs. */
  allowed_modules?: string[] | null;
  price_monthly?: number | null;
  price_yearly?: number | null;
  trial_days?: number | null;
  grace_days?: number | null;
  expiry_behavior?: ExpiryBehavior | null;
  is_active?: boolean;
  is_default_trial?: boolean;
  sort_order?: number;
}

function validatePlanInput(input: SubscriptionPlanWriteInput):
  | { ok: true; payload: Record<string, any> }
  | { ok: false; error: string } {
  const slug = normalizePlanSlug(input.slug);
  if (!slug || slug.length < 2) {
    return { ok: false, error: "সঠিক প্যাকেজ স্লাগ দিন (ইংরেজি অক্ষর/সংখ্যা/হাইফেন)।" };
  }
  const nameBn = String(input.name_bn || "").trim().slice(0, 120);
  const nameEn = String(input.name_en || "").trim().slice(0, 120);
  if (!nameBn || !nameEn) {
    return { ok: false, error: "প্যাকেজের বাংলা ও ইংরেজি উভয় নাম আবশ্যক।" };
  }

  const checkOptInt = (v: number | null | undefined, label: string) => {
    if (v === null || v === undefined) return { ok: true, val: null as number | null };
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) return { ok: false, error: `${label} ০ বা ততোধিক পূর্ণসংখ্যা হতে হবে।` };
    return { ok: true, val: n };
  };
  const checkOptNum = (v: number | null | undefined, label: string) => {
    if (v === null || v === undefined) return { ok: true, val: null as number | null };
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return { ok: false, error: `${label} ০ বা ততোধিক সংখ্যা হতে হবে।` };
    return { ok: true, val: Math.round(n * 100) / 100 };
  };

  const sLim = checkOptInt(input.student_limit, "ছাত্র সীমা");
  if (!sLim.ok) return { ok: false, error: sLim.error! };
  const tLim = checkOptInt(input.teacher_limit, "শিক্ষক সীমা");
  if (!tLim.ok) return { ok: false, error: tLim.error! };
  const bLim = checkOptInt(input.branch_limit, "শাখা সীমা");
  if (!bLim.ok) return { ok: false, error: bLim.error! };
  const tDays = checkOptInt(input.trial_days, "ট্রায়াল দিন");
  if (!tDays.ok) return { ok: false, error: tDays.error! };
  const gDays = checkOptInt(input.grace_days, "গ্রেস দিন");
  if (!gDays.ok) return { ok: false, error: gDays.error! };
  const pMonth = checkOptNum(input.price_monthly, "মাসিক দাম");
  if (!pMonth.ok) return { ok: false, error: pMonth.error! };
  const pYear = checkOptNum(input.price_yearly, "বার্ষিক দাম");
  if (!pYear.ok) return { ok: false, error: pYear.error! };

  const expBeh =
    input.expiry_behavior === null || input.expiry_behavior === undefined
      ? null
      : normalizeExpiryBehavior(input.expiry_behavior, null);
  if (input.expiry_behavior && !expBeh) {
    return { ok: false, error: "অবৈধ মেয়াদোত্তীর্ণ আচরণ।" };
  }

  const allowedModules =
    input.allowed_modules === null || input.allowed_modules === undefined
      ? null
      : sanitizeModuleIdList(input.allowed_modules);

  const isActive = input.is_active !== false;
  const isDefaultTrial = Boolean(input.is_default_trial) && isActive;

  return {
    ok: true,
    payload: {
      slug,
      name_bn: nameBn,
      name_en: nameEn,
      description_bn: input.description_bn?.trim().slice(0, 500) || null,
      student_limit: sLim.val,
      teacher_limit: tLim.val,
      branch_limit: bLim.val,
      allowed_modules: allowedModules,
      price_monthly: pMonth.val,
      price_yearly: pYear.val,
      trial_days: tDays.val,
      grace_days: gDays.val,
      expiry_behavior: expBeh,
      is_active: isActive,
      is_default_trial: isDefaultTrial,
      sort_order: Number.isFinite(Number(input.sort_order)) ? Math.trunc(Number(input.sort_order)) : 0,
    },
  };
}

export async function createSubscriptionPlan(
  params: {
    actor: PlatformAdminActor;
    input: SubscriptionPlanWriteInput;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; plan?: SubscriptionPlanRecord; error?: string; schemaMissing?: boolean }> {
  const validated = validatePlanInput(params.input);
  if (!validated.ok) return { ok: false, error: validated.error };

  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  if (validated.payload.is_default_trial) {
    await db
      .from("subscription_plans")
      .update({ is_default_trial: false, updated_at: nowIso })
      .eq("is_default_trial", true);
  }

  const { data, error } = await db
    .from("subscription_plans")
    .insert({ ...validated.payload, updated_at: nowIso })
    .select("*")
    .single();

  if (error || !data) {
    if (isSubscriptionSchemaMissingError(error)) {
      return { ok: false, schemaMissing: true, error: "সাবস্ক্রিপশন টেবিল এখনো মাইগ্রেট হয়নি।" };
    }
    if (String(error?.code || "") === "23505") {
      return { ok: false, error: "এই স্লাগ দিয়ে ইতিমধ্যে একটি প্যাকেজ রয়েছে।" };
    }
    return { ok: false, error: error?.message || "প্যাকেজ তৈরি করা যায়নি।" };
  }

  const plan = normalizePlanRow(data);
  await writePlatformSubscriptionAudit(db, deps, {
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_PLAN_CREATED",
    entityType: "subscription_plan",
    entityId: plan.id,
    entityLabel: `${plan.name_bn} (${plan.slug})`,
    summary: `নতুন সাবস্ক্রিপশন প্যাকেজ তৈরি: ${plan.name_bn} (${plan.slug})।`,
    newValue: plan,
    severity: "INFO",
  });

  invalidateRequestCaches();
  return { ok: true, plan };
}

export async function updateSubscriptionPlan(
  params: {
    actor: PlatformAdminActor;
    planId: string;
    input: SubscriptionPlanWriteInput;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; plan?: SubscriptionPlanRecord; error?: string }> {
  const validated = validatePlanInput(params.input);
  if (!validated.ok) return { ok: false, error: validated.error };

  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const prev = await fetchPlanById(db, params.planId);
  if (!prev) {
    return { ok: false, error: "প্যাকেজ খুঁজে পাওয়া যায়নি।" };
  }

  if (validated.payload.is_default_trial && !prev.is_default_trial) {
    await db
      .from("subscription_plans")
      .update({ is_default_trial: false, updated_at: nowIso })
      .eq("is_default_trial", true)
      .neq("id", params.planId);
  }

  const { data, error } = await db
    .from("subscription_plans")
    .update({ ...validated.payload, updated_at: nowIso })
    .eq("id", params.planId)
    .select("*")
    .single();

  if (error || !data) {
    if (String(error?.code || "") === "23505") {
      return { ok: false, error: "এই স্লাগটি অন্য একটি প্যাকেজে ব্যবহৃত হচ্ছে।" };
    }
    return { ok: false, error: error?.message || "প্যাকেজ হালনাগাদ করা যায়নি।" };
  }

  const plan = normalizePlanRow(data);

  // If plan slug changed, keep legacy `madrasas.subscription_plan` synced for all subscribers on this plan
  if (prev.slug !== plan.slug) {
    try {
      const { data: subs } = await db
        .from("madrasa_subscriptions")
        .select("madrasa_id")
        .eq("plan_id", plan.id);
      const ids = (Array.isArray(subs) ? subs : []).map((s: any) => s.madrasa_id).filter(Boolean);
      if (ids.length > 0) {
        await db.from("madrasas").update({ subscription_plan: plan.slug }).in("id", ids);
      }
    } catch {
      // non-fatal sync
    }
  }

  await writePlatformSubscriptionAudit(db, deps, {
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_PLAN_UPDATED",
    entityType: "subscription_plan",
    entityId: plan.id,
    entityLabel: `${plan.name_bn} (${plan.slug})`,
    summary: `সাবস্ক্রিপশন প্যাকেজ হালনাগাদ: ${plan.name_bn} (${plan.slug})।`,
    oldValue: prev,
    newValue: plan,
    severity: "WARNING",
  });

  invalidateRequestCaches();
  return { ok: true, plan };
}

export async function toggleSubscriptionPlanActive(
  params: {
    actor: PlatformAdminActor;
    planId: string;
    isActive: boolean;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; plan?: SubscriptionPlanRecord; error?: string }> {
  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const prev = await fetchPlanById(db, params.planId);
  if (!prev) return { ok: false, error: "প্যাকেজ খুঁজে পাওয়া যায়নি।" };

  const patch: Record<string, any> = {
    is_active: Boolean(params.isActive),
    updated_at: nowIso,
  };
  if (!params.isActive && prev.is_default_trial) {
    patch.is_default_trial = false;
  }

  const { data, error } = await db
    .from("subscription_plans")
    .update(patch)
    .eq("id", params.planId)
    .select("*")
    .single();

  if (error || !data) {
    return { ok: false, error: error?.message || "প্যাকেজের অবস্থা বদলানো যায়নি।" };
  }

  const plan = normalizePlanRow(data);
  await writePlatformSubscriptionAudit(db, deps, {
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_PLAN_TOGGLED",
    entityType: "subscription_plan",
    entityId: plan.id,
    entityLabel: `${plan.name_bn} (${plan.slug})`,
    summary: `প্যাকেজ "${plan.name_bn}" ${plan.is_active ? "চালু" : "বন্ধ"} করা হয়েছে।`,
    oldValue: { is_active: prev.is_active, is_default_trial: prev.is_default_trial },
    newValue: { is_active: plan.is_active, is_default_trial: plan.is_default_trial },
    severity: "WARNING",
  });

  invalidateRequestCaches();
  return { ok: true, plan };
}

// -----------------------------------------------------------------------------
// Global Platform Settings Update (Spec §3.4)
// -----------------------------------------------------------------------------

export async function updateSubscriptionPlatformSettings(
  params: {
    actor: PlatformAdminActor;
    settings: Partial<SubscriptionPlatformSettings>;
  },
  deps?: SubscriptionWriteDeps
): Promise<{ ok: boolean; settings?: SubscriptionPlatformSettings; error?: string; schemaMissing?: boolean }> {
  const db = deps?.dbClient || (await createAdminClient());
  const nowIso = (deps?.now || new Date()).toISOString();

  const currentRes = await getSubscriptionPlatformSettings(db);
  if (!currentRes.schemaReady) {
    return {
      ok: false,
      schemaMissing: true,
      error: "platform_settings টেবিল এখনো তৈরি হয়নি — supabase_followup172_subscription_migration.sql রান করুন।",
    };
  }

  const merged = mergeSubscriptionSettings({
    ...currentRes.settings,
    ...params.settings,
  });

  if (merged.trialDaysDefault < 0 || merged.trialDaysDefault > 365) {
    return { ok: false, error: "ডিফল্ট ট্রায়াল দিন ০ থেকে ৩৬৫-এর মধ্যে হতে হবে।" };
  }
  if (merged.graceDaysDefault < 0 || merged.graceDaysDefault > 90) {
    return { ok: false, error: "ডিফল্ট গ্রেস দিন ০ থেকে ৯০-এর মধ্যে হতে হবে।" };
  }
  if (merged.bannerShowDaysBefore < 0 || merged.bannerShowDaysBefore > 90) {
    return { ok: false, error: "ব্যানার দেখানোর দিন ০ থেকে ৯০-এর মধ্যে হতে হবে।" };
  }
  const cleanReminderDays = parseReminderDaysInput(merged.reminderDays);
  if (cleanReminderDays.length === 0) {
    return { ok: false, error: "কমপক্ষে একটি বৈধ রিমাইন্ডার দিন দিন (যেমন: 7, 3, 1, 0)।" };
  }
  merged.reminderDays = cleanReminderDays;

  const rows = [
    { key: PLATFORM_SETTING_KEYS.TRIAL_DAYS_DEFAULT, value: merged.trialDaysDefault },
    { key: PLATFORM_SETTING_KEYS.GRACE_DAYS_DEFAULT, value: merged.graceDaysDefault },
    { key: PLATFORM_SETTING_KEYS.EXPIRY_BEHAVIOR_DEFAULT, value: merged.expiryBehaviorDefault },
    { key: PLATFORM_SETTING_KEYS.REMINDER_DAYS, value: merged.reminderDays },
    { key: PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED, value: merged.enforcementEnabled },
    { key: PLATFORM_SETTING_KEYS.WHATSAPP_NUMBER, value: merged.whatsappNumber },
    { key: PLATFORM_SETTING_KEYS.CONTACT_HOURS_BN, value: merged.contactHoursBn },
    { key: PLATFORM_SETTING_KEYS.BANNER_SHOW_DAYS_BEFORE, value: merged.bannerShowDaysBefore },
    { key: PLATFORM_SETTING_KEYS.REMINDER_ENABLE_WHATSAPP, value: merged.reminderEnableWhatsapp },
    { key: PLATFORM_SETTING_KEYS.REMINDER_ENABLE_SMS, value: merged.reminderEnableSms },
  ].map((item) => ({
    ...item,
    updated_at: nowIso,
    updated_by: params.actor.userId,
  }));

  const { error } = await db
    .from("platform_settings")
    .upsert(rows, { onConflict: "key" });

  if (error) {
    return { ok: false, error: error.message || "প্ল্যাটফর্ম সেটিংস সংরক্ষণ করা যায়নি।" };
  }

  await writePlatformSubscriptionAudit(db, deps, {
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_SETTINGS_UPDATED",
    entityType: "platform_settings",
    entityId: "subscription",
    entityLabel: "সাবস্ক্রিপশন গ্লোবাল সেটিংস",
    summary: `সাবস্ক্রিপশন গ্লোবাল সেটিংস হালনাগাদ (Enforcement: ${merged.enforcementEnabled ? "চালু" : "বন্ধ"}, Trial: ${merged.trialDaysDefault} দিন, Grace: ${merged.graceDaysDefault} দিন)।`,
    oldValue: currentRes.settings,
    newValue: merged,
    severity:
      currentRes.settings.enforcementEnabled !== merged.enforcementEnabled
        ? "CRITICAL"
        : "WARNING",
  });

  invalidateRequestCaches();
  return { ok: true, settings: merged };
}

// =============================================================================
// Batch 29C: Subscription Reminder + Lifecycle Scheduler Job + Bulk Actions
// =============================================================================

export type NotificationDispatchFn = (
  event: string,
  payload: NotificationDispatchPayload
) => Promise<NotificationDispatchResult>;

export interface SubscriptionLifecycleDeps {
  dbClient?: any;
  dispatchNotificationFn?: NotificationDispatchFn;
  env?: Record<string, string | undefined>;
}

export interface SubscriptionLifecycleRunResult {
  ok: boolean;
  jobKey: "subscription_lifecycle";
  skipped: boolean;
  reason?:
    | "DISABLE_IN_APP_SCHEDULER"
    | "SCHEMA_NOT_READY"
    | "SETTINGS_LOAD_FAILED"
    | "ENFORCEMENT_DISABLED"
    | "NOT_DUE"
    | "ERROR";
  checkedSubscriptions: number;
  remindersDue: number;
  remindersSent: number;
  remindersDeduped: number;
  remindersFailed: number;
  statusMarkedUnpaid: number;
  graceStartedEvents: number;
  graceEndedEvents: number;
  housekeepingFailed: number;
  ranAt: string;
  error?: string;
}

interface AdminContactRow {
  id: string;
  madrasa_id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  role: string;
}

const ADMIN_ROLE_LIST = Array.from(SUBSCRIPTION_BANNER_ADMIN_ROLES);

async function resolveDispatchNotificationFn(
  override?: NotificationDispatchFn
): Promise<NotificationDispatchFn> {
  if (override) return override;
  const mod = await import("@/lib/notifications/orchestrator");
  return mod.dispatchNotification;
}

async function dispatchReminderToMadrasaAdmins(params: {
  madrasaId: string;
  madrasaName: string;
  madrasaPhone?: string | null;
  admins: AdminContactRow[];
  configuredChain: NotificationChannel[];
  status: SubscriptionStatus;
  endsAt?: string | null;
  daysLeft?: number | null;
  settings: SubscriptionPlatformSettings;
  dispatchFn: NotificationDispatchFn;
  actorId?: string | null;
  manual: boolean;
}): Promise<{
  ok: boolean;
  deliveredCount: number;
  totalAdmins: number;
  deliveredChannels: NotificationChannel[];
  errors: string[];
}> {
  if (params.admins.length === 0) {
    return {
      ok: false,
      deliveredCount: 0,
      totalAdmins: 0,
      deliveredChannels: [],
      errors: ["কোনো সক্রিয় অ্যাডমিন ব্যবহারকারী পাওয়া যায়নি।"],
    };
  }

  const { subject, body } = buildSubscriptionReminderMessageBn({
    madrasaName: params.madrasaName,
    status: params.status,
    endsAt: params.endsAt,
    daysLeft: params.daysLeft,
    whatsappNumber: params.settings.whatsappNumber,
    contactHoursBn: params.settings.contactHoursBn,
  });

  const { inApp, externalChannels } = resolveSubscriptionReminderChannels(
    params.configuredChain,
    params.settings
  );

  const endsAtDate = params.endsAt ? toDhakaDateStringFrom(params.endsAt) || null : null;
  const baseMetadata: Record<string, unknown> = {
    category: "SYSTEM",
    link: "/dashboard",
    subscription_reminder: true,
    manual: params.manual,
    ends_at_date: endsAtDate,
    reminder_day: params.daysLeft ?? null,
  };

  let deliveredCount = 0;
  const deliveredChannelsSet = new Set<NotificationChannel>();
  const errors: string[] = [];

  for (const admin of params.admins) {
    let adminDelivered = false;
    const recipientPhone = admin.phone || params.madrasaPhone || null;

    if (inApp) {
      try {
        const res = await params.dispatchFn(SUBSCRIPTION_REMINDER_EVENT_NAME, {
          madrasaId: params.madrasaId,
          recipientUserId: admin.id,
          recipientEmail: admin.email || null,
          recipientPhone,
          subject,
          body,
          channels: ["in_app"],
          actorId: params.actorId || null,
          maxAttempts: 1,
          metadata: baseMetadata,
        });
        if (res?.ok) {
          adminDelivered = true;
          deliveredChannelsSet.add(res.deliveredChannel || "in_app");
        } else if (res?.error) {
          errors.push(`in_app(${admin.id}): ${res.error}`);
        }
      } catch (err: any) {
        errors.push(`in_app(${admin.id}): ${err?.message || "dispatch failed"}`);
      }
    }

    if (externalChannels.length > 0) {
      try {
        const res = await params.dispatchFn(SUBSCRIPTION_REMINDER_EVENT_NAME, {
          madrasaId: params.madrasaId,
          recipientUserId: admin.id,
          recipientEmail: admin.email || null,
          recipientPhone,
          subject,
          body,
          channels: externalChannels,
          actorId: params.actorId || null,
          maxAttempts: 1,
          metadata: baseMetadata,
        });
        if (res?.ok) {
          adminDelivered = true;
          if (res.deliveredChannel) {
            deliveredChannelsSet.add(res.deliveredChannel);
          }
        } else if (res?.error) {
          errors.push(`external(${admin.id}): ${res.error}`);
        }
      } catch (err: any) {
        errors.push(`external(${admin.id}): ${err?.message || "dispatch failed"}`);
      }
    }

    if (adminDelivered) {
      deliveredCount += 1;
    }
  }

  return {
    ok: deliveredCount > 0,
    deliveredCount,
    totalAdmins: params.admins.length,
    deliveredChannels: Array.from(deliveredChannelsSet),
    errors,
  };
}

/**
 * Platform-level scheduled job `subscription_lifecycle` (Spec §5 / Batch 29C).
 * - Invoked once at the start of `runMasterCronDispatch` (cannot be disabled by tenants).
 * - Respects `DISABLE_IN_APP_SCHEDULER=true` (skips with 0 DB queries).
 * - Respects global kill switch (`enforcementEnabled=false`): sends NOTHING, mutates NOTHING.
 * - Daily 09:00 AM Asia/Dhaka due check using `subscription.lifecycle_last_run_at`.
 * - Zero N+1 per-tenant queries: loads all subscriptions, plans, madrasas, admin users,
 *   dedup events, and notification settings in ONE batched parallel wave.
 * - Dedup: writes `reminder_sent` ONLY when delivery succeeds (never on failure).
 * - Housekeeping: marks expired trial/paid rows `unpaid` + logs `expired`/`grace_started`/`read_only_started`.
 * - Strictly fail-soft: never throws, never blocks other cron jobs, retries next tick on failure.
 */
export async function runSubscriptionLifecycleJob(
  opts: {
    now?: Date;
    force?: boolean;
    triggerSource?: "cron" | "manual";
  } = {},
  deps?: SubscriptionLifecycleDeps
): Promise<SubscriptionLifecycleRunResult> {
  const now = opts.now || new Date();
  const nowIso = now.toISOString();
  const baseResult = (
    partial: Partial<SubscriptionLifecycleRunResult>
  ): SubscriptionLifecycleRunResult => ({
    ok: true,
    jobKey: "subscription_lifecycle",
    skipped: false,
    checkedSubscriptions: 0,
    remindersDue: 0,
    remindersSent: 0,
    remindersDeduped: 0,
    remindersFailed: 0,
    statusMarkedUnpaid: 0,
    graceStartedEvents: 0,
    graceEndedEvents: 0,
    housekeepingFailed: 0,
    ranAt: nowIso,
    ...partial,
  });

  const envDisable =
    deps?.env && "DISABLE_IN_APP_SCHEDULER" in deps.env
      ? deps.env.DISABLE_IN_APP_SCHEDULER
      : process.env.DISABLE_IN_APP_SCHEDULER;
  if (envDisable === "true") {
    return baseResult({ skipped: true, reason: "DISABLE_IN_APP_SCHEDULER" });
  }

  try {
    const db = deps?.dbClient || (await createAdminClient());

    // Gate query: 1 tiny platform_settings read (checks kill switch + daily 09:00 Dhaka cursor)
    const settingKeys = [
      ...Object.values(PLATFORM_SETTING_KEYS),
      SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY,
    ];
    const { data: settingsRows, error: settingsErr } = await db
      .from("platform_settings")
      .select("key, value")
      .in("key", settingKeys);

    if (settingsErr) {
      if (isSubscriptionSchemaMissingError(settingsErr)) {
        return baseResult({ skipped: true, reason: "SCHEMA_NOT_READY" });
      }
      console.warn(
        "[subscription-lifecycle] platform_settings load failed (fail-soft):",
        settingsErr.message
      );
      return baseResult({ ok: false, skipped: true, reason: "SETTINGS_LOAD_FAILED", error: settingsErr.message });
    }

    const rowList = Array.isArray(settingsRows) ? settingsRows : [];
    const settings = parsePlatformSettingsRows(rowList);
    const lastRunRow = rowList.find((r: any) => r?.key === SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY);
    const lastRunAt =
      typeof lastRunRow?.value === "string" && lastRunRow.value.trim()
        ? lastRunRow.value.trim()
        : null;

    // Global kill switch: when OFF, send nothing and perform zero housekeeping mutations
    if (!settings.enforcementEnabled) {
      return baseResult({ skipped: true, reason: "ENFORCEMENT_DISABLED" });
    }

    // Daily 09:00 AM Asia/Dhaka schedule window
    if (!opts.force && !isSubscriptionLifecycleDailyDue(now, lastRunAt)) {
      return baseResult({ skipped: true, reason: "NOT_DUE" });
    }

    // Single parallel batched wave — ZERO per-tenant queries inside loops
    const lookbackIso = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();

    const loadMadrasas = async () => {
      const primary = await db
        .from("madrasas")
        .select("id, name, phone, email, platform_status");
      if (!primary.error) return primary;
      return db.from("madrasas").select("id, name, phone, email");
    };

    const loadAdmins = async () => {
      const primary = await db
        .from("users")
        .select("id, madrasa_id, full_name, email, phone, role")
        .in("role", ADMIN_ROLE_LIST);
      if (!primary.error) return primary;
      return db
        .from("users")
        .select("id, madrasa_id, full_name, email, role")
        .in("role", ADMIN_ROLE_LIST);
    };

    const [subsRes, plansRes, madrasasRes, adminsRes, eventsRes, notifSettingsRes] =
      await Promise.all([
        db
          .from("madrasa_subscriptions")
          .select("*")
          .in("status", ["trial", "paid", "unpaid"]),
        db.from("subscription_plans").select("*"),
        loadMadrasas(),
        loadAdmins(),
        db
          .from("subscription_events")
          .select("id, madrasa_id, event_type, metadata, created_at")
          .in("event_type", [
            "reminder_sent",
            "expired",
            "grace_started",
            "read_only_started",
          ])
          .gte("created_at", lookbackIso),
        db
          .from("madrasa_settings")
          .select("madrasa_id, setting_value")
          .eq("namespace", NOTIFICATION_SETTINGS_NAMESPACE)
          .eq("setting_key", NOTIFICATION_CHANNEL_SETTINGS_KEY),
      ]);

    if (subsRes.error) {
      if (isSubscriptionSchemaMissingError(subsRes.error)) {
        return baseResult({ skipped: true, reason: "SCHEMA_NOT_READY" });
      }
      console.warn(
        "[subscription-lifecycle] madrasa_subscriptions load failed (fail-soft):",
        subsRes.error.message
      );
      return baseResult({ ok: false, skipped: true, reason: "ERROR", error: subsRes.error.message });
    }

    const subscriptions: MadrasaSubscriptionRecord[] = (
      Array.isArray(subsRes.data) ? subsRes.data : []
    ).map((r: any) => normalizeSubscriptionRow(r));
    const planMap = new Map<string, SubscriptionPlanRecord>();
    for (const rawPlan of Array.isArray(plansRes.data) ? plansRes.data : []) {
      const p = normalizePlanRow(rawPlan);
      planMap.set(p.id, p);
    }

    const madrasaMap = new Map<
      string,
      { id: string; name: string; phone: string | null; email: string | null; platform_status: string }
    >();
    for (const m of Array.isArray(madrasasRes.data) ? madrasasRes.data : []) {
      madrasaMap.set(String(m.id), {
        id: String(m.id),
        name: String(m.name || "মাদরাসা"),
        phone: m.phone ? String(m.phone) : null,
        email: m.email ? String(m.email) : null,
        platform_status: String((m as any).platform_status || "active").toLowerCase(),
      });
    }

    const adminsByMadrasa = new Map<string, AdminContactRow[]>();
    for (const u of Array.isArray(adminsRes.data) ? adminsRes.data : []) {
      const mId = String(u.madrasa_id || "");
      const role = String(u.role || "").trim().toLowerCase();
      if (!mId || !SUBSCRIPTION_BANNER_ADMIN_ROLES.has(role)) continue;
      const list = adminsByMadrasa.get(mId) || [];
      list.push({
        id: String(u.id),
        madrasa_id: mId,
        full_name: u.full_name ? String(u.full_name) : null,
        email: u.email ? String(u.email) : null,
        phone: (u as any).phone ? String((u as any).phone) : null,
        role,
      });
      adminsByMadrasa.set(mId, list);
    }

    const notifSettingByMadrasa = new Map<string, unknown>();
    for (const row of Array.isArray(notifSettingsRes.data) ? notifSettingsRes.data : []) {
      if (row?.madrasa_id) {
        notifSettingByMadrasa.set(String(row.madrasa_id), row.setting_value);
      }
    }

    const trackedEvents: Array<{
      madrasa_id: string;
      event_type: string;
      metadata: Record<string, any> | null;
    }> = (Array.isArray(eventsRes.data) ? eventsRes.data : []).map((ev: any) => ({
      madrasa_id: String(ev.madrasa_id || ""),
      event_type: String(ev.event_type || ""),
      metadata: ev.metadata && typeof ev.metadata === "object" ? ev.metadata : null,
    }));

    let dispatchFn: NotificationDispatchFn | null = null;
    let remindersDue = 0;
    let remindersSent = 0;
    let remindersDeduped = 0;
    let remindersFailed = 0;
    let statusMarkedUnpaid = 0;
    let graceStartedEvents = 0;
    let graceEndedEvents = 0;
    let housekeepingFailed = 0;

    const recordSystemEvent = async (
      madrasaId: string,
      eventType: SubscriptionEventType,
      payload: {
        oldValue?: Record<string, any> | null;
        newValue?: Record<string, any> | null;
        note: string;
        metadata: Record<string, any>;
      }
    ): Promise<boolean> => {
      try {
        const { error } = await db.from("subscription_events").insert({
          madrasa_id: madrasaId,
          event_type: eventType,
          old_value: payload.oldValue ?? null,
          new_value: payload.newValue ?? null,
          actor_id: null,
          actor_email: "system:subscription_lifecycle",
          note: payload.note,
          metadata: payload.metadata,
        });
        if (error) {
          console.warn(
            `[subscription-lifecycle] event insert failed (${eventType}, ${madrasaId}):`,
            error.message
          );
          return false;
        }
        trackedEvents.push({
          madrasa_id: madrasaId,
          event_type: eventType,
          metadata: payload.metadata,
        });
        return true;
      } catch (err: any) {
        console.warn(
          `[subscription-lifecycle] event insert threw (${eventType}, ${madrasaId}):`,
          err?.message
        );
        return false;
      }
    };

    for (const sub of subscriptions) {
      if (sub.enforcement_override === "off") continue;
      const madrasa = madrasaMap.get(sub.madrasa_id);
      if (madrasa && (madrasa.platform_status === "suspended" || madrasa.platform_status === "archived")) {
        continue;
      }
      const plan = sub.plan_id ? planMap.get(sub.plan_id) || null : null;
      const effective = computeEffectiveSubscription(sub, plan, settings, now);
      if (effective.enforcementBypassed) continue;

      // -----------------------------------------------------------------------
      // A. Scheduled Expiry Reminder (Asia/Dhaka reminder_days milestone)
      // -----------------------------------------------------------------------
      const reminderDue = resolveSubscriptionReminderDue(sub, plan, settings, now);
      if (reminderDue.due && reminderDue.endsAtDate && reminderDue.daysLeft !== null) {
        remindersDue += 1;
        if (
          hasReminderAlreadySent(
            trackedEvents,
            sub.madrasa_id,
            reminderDue.endsAtDate,
            reminderDue.daysLeft
          )
        ) {
          remindersDeduped += 1;
        } else {
          const admins = adminsByMadrasa.get(sub.madrasa_id) || [];
          if (admins.length > 0) {
            if (!dispatchFn) {
              dispatchFn = await resolveDispatchNotificationFn(deps?.dispatchNotificationFn);
            }
            const madrasaNotifSettings = normalizeNotificationSettings(
              notifSettingByMadrasa.get(sub.madrasa_id)
            );
            const configuredChain = resolveEffectiveChannelChain(madrasaNotifSettings);

            const sendRes = await dispatchReminderToMadrasaAdmins({
              madrasaId: sub.madrasa_id,
              madrasaName: madrasa?.name || "আপনার মাদরাসা",
              madrasaPhone: madrasa?.phone || null,
              admins,
              configuredChain,
              status: sub.status,
              endsAt: reminderDue.endsAt,
              daysLeft: reminderDue.daysLeft,
              settings,
              dispatchFn,
              actorId: null,
              manual: false,
            });

            if (sendRes.ok) {
              // Dedup event written ONLY on successful delivery (Spec §5)
              const dedupKey = buildSubscriptionReminderDedupKey(
                reminderDue.endsAtDate,
                reminderDue.daysLeft
              );
              const recorded = await recordSystemEvent(sub.madrasa_id, "reminder_sent", {
                note: `স্বয়ংক্রিয় রিমাইন্ডার পাঠানো হয়েছে (${reminderDue.daysLeft} দিন বাকি, মেয়াদ ${reminderDue.endsAtDate})`,
                metadata: {
                  dedup_key: dedupKey,
                  ends_at_date: reminderDue.endsAtDate,
                  reminder_day: reminderDue.daysLeft,
                  phase: reminderDue.phase,
                  manual: false,
                  recipients_count: sendRes.totalAdmins,
                  delivered_count: sendRes.deliveredCount,
                  delivered_channels: sendRes.deliveredChannels,
                  source: "subscription_lifecycle",
                },
              });
              if (recorded) {
                remindersSent += 1;
              } else {
                remindersFailed += 1;
              }
            } else {
              // Delivery failed -> NEVER write dedup event so next tick can retry
              remindersFailed += 1;
            }
          }
        }
      }

      // -----------------------------------------------------------------------
      // B. Housekeeping:
      //    1. Expired trial/paid still inside grace -> preserve grace period (do NOT
      //       flip stored status to 'unpaid' prematurely since 'unpaid' represents
      //       post-grace expired in computeEffectiveSubscription), fill missing
      //       grace_ends_at, and write deduped 'grace_started' event.
      //    2. Expired trial/paid past grace -> update stored status to 'unpaid' +
      //       write deduped 'expired' & 'read_only_started' events.
      //    3. Already 'unpaid' & past grace -> write deduped 'read_only_started' event once.
      // -----------------------------------------------------------------------
      if (sub.status === "trial" || sub.status === "paid") {
        const periodEnd = sub.status === "trial" ? sub.trial_ends_at : sub.current_period_end;
        const daysToEnd = periodEnd ? diffDhakaDays(periodEnd, now) : null;
        if (periodEnd && daysToEnd !== null && daysToEnd < 0) {
          const periodEndDate = toDhakaDateStringFrom(periodEnd) || toDhakaDateString(now);
          const resolvedGraceEndsAt = sub.grace_ends_at || effective.graceEndsAt;
          const graceEndDate =
            (resolvedGraceEndsAt ? toDhakaDateStringFrom(resolvedGraceEndsAt) : null) ||
            periodEndDate;

          try {
            if (effective.phase === "grace") {
              if (!sub.grace_ends_at && resolvedGraceEndsAt) {
                const { error: graceUpdErr } = await db
                  .from("madrasa_subscriptions")
                  .update({
                    grace_ends_at: resolvedGraceEndsAt,
                    updated_at: nowIso,
                  })
                  .eq("id", sub.id);
                if (graceUpdErr) {
                  console.warn(
                    `[subscription-lifecycle] fill grace_ends_at failed (${sub.madrasa_id}):`,
                    graceUpdErr.message
                  );
                  housekeepingFailed += 1;
                  continue;
                }
              }

              if (
                !hasLifecycleEventForDate(
                  trackedEvents,
                  sub.madrasa_id,
                  "grace_started",
                  periodEndDate
                )
              ) {
                const okGrace = await recordSystemEvent(sub.madrasa_id, "grace_started", {
                  oldValue: { status: sub.status, ends_at: periodEnd },
                  newValue: { phase: "grace", grace_ends_at: resolvedGraceEndsAt },
                  note: `${SUBSCRIPTION_STATUS_LABEL_BN[sub.status]}-এর মেয়াদ শেষ হয়ে গ্রেস পিরিয়ড শুরু হয়েছে (${graceEndDate} পর্যন্ত)।`,
                  metadata: {
                    milestone_date: periodEndDate,
                    period_end_date: periodEndDate,
                    grace_end_date: graceEndDate,
                    previous_status: sub.status,
                    source: "subscription_lifecycle",
                  },
                });
                if (okGrace) graceStartedEvents += 1;
                else housekeepingFailed += 1;
              }
            } else if (effective.phase === "expired") {
              const { error: updErr } = await db
                .from("madrasa_subscriptions")
                .update({
                  status: "unpaid",
                  grace_ends_at: resolvedGraceEndsAt,
                  status_changed_at: nowIso,
                  updated_at: nowIso,
                })
                .eq("id", sub.id)
                .eq("status", sub.status);

              if (updErr) {
                console.warn(
                  `[subscription-lifecycle] mark unpaid failed (${sub.madrasa_id}):`,
                  updErr.message
                );
                housekeepingFailed += 1;
                continue;
              }

              statusMarkedUnpaid += 1;
              await syncMadrasaSubscriptionPlanColumn(db, sub.madrasa_id, plan?.slug, "unpaid");

              if (!hasLifecycleEventForDate(trackedEvents, sub.madrasa_id, "expired", periodEndDate)) {
                await recordSystemEvent(sub.madrasa_id, "expired", {
                  oldValue: { status: sub.status, ends_at: periodEnd },
                  newValue: { status: "unpaid", grace_ends_at: resolvedGraceEndsAt },
                  note: `${SUBSCRIPTION_STATUS_LABEL_BN[sub.status]}-এর মেয়াদ ও গ্রেস শেষ হওয়ায় অবস্থা স্বয়ংক্রিয়ভাবে বকেয়া (Unpaid) চিহ্নিত করা হয়েছে।`,
                  metadata: {
                    milestone_date: periodEndDate,
                    period_end_date: periodEndDate,
                    previous_status: sub.status,
                    source: "subscription_lifecycle",
                  },
                });
              }

              const eventType: SubscriptionEventType =
                effective.access === "read_only" ? "read_only_started" : "expired";
              const alreadyLogged =
                eventType === "read_only_started"
                  ? hasLifecycleEventForDate(
                      trackedEvents,
                      sub.madrasa_id,
                      "read_only_started",
                      graceEndDate
                    )
                  : trackedEvents.some(
                      (ev) =>
                        ev.madrasa_id === sub.madrasa_id &&
                        ev.event_type === "expired" &&
                        ev.metadata?.grace_ended === true &&
                        String(ev.metadata?.grace_end_date || "") === graceEndDate
                    );
              if (!alreadyLogged) {
                const okEnded = await recordSystemEvent(sub.madrasa_id, eventType, {
                  newValue: { phase: "expired", access: effective.access },
                  note:
                    effective.access === "read_only"
                      ? "মেয়াদ ও গ্রেস পিরিয়ড শেষ হওয়ায় Read-only মোড কার্যকর হয়েছে।"
                      : "মেয়াদ ও গ্রেস পিরিয়ড শেষ হয়েছে।",
                  metadata: {
                    milestone_date: graceEndDate,
                    grace_end_date: graceEndDate,
                    grace_ended: true,
                    access: effective.access,
                    source: "subscription_lifecycle",
                  },
                });
                if (okEnded) graceEndedEvents += 1;
              }
            }
          } catch (err: any) {
            console.warn(
              `[subscription-lifecycle] housekeeping threw (${sub.madrasa_id}):`,
              err?.message
            );
            housekeepingFailed += 1;
          }
        }
      } else if (sub.status === "unpaid" && effective.phase === "expired") {
        // Grace period has ended for an already-unpaid subscription -> log once
        const graceEndDate =
          toDhakaDateStringFrom(
            sub.grace_ends_at ||
              effective.graceEndsAt ||
              effective.endsAt ||
              sub.current_period_end ||
              sub.trial_ends_at
          ) || toDhakaDateString(now);
        const eventType: SubscriptionEventType =
          effective.access === "read_only" ? "read_only_started" : "expired";
        const alreadyLogged =
          eventType === "read_only_started"
            ? hasLifecycleEventForDate(
                trackedEvents,
                sub.madrasa_id,
                "read_only_started",
                graceEndDate
              )
            : trackedEvents.some(
                (ev) =>
                  ev.madrasa_id === sub.madrasa_id &&
                  ev.event_type === "expired" &&
                  ev.metadata?.grace_ended === true &&
                  String(ev.metadata?.grace_end_date || "") === graceEndDate
              );

        if (!alreadyLogged) {
          const okEnded = await recordSystemEvent(sub.madrasa_id, eventType, {
            newValue: { phase: "expired", access: effective.access },
            note:
              effective.access === "read_only"
                ? "গ্রেস পিরিয়ড শেষ হওয়ায় Read-only মোড কার্যকর হয়েছে।"
                : "গ্রেস পিরিয়ড শেষ হয়েছে।",
            metadata: {
              milestone_date: graceEndDate,
              grace_end_date: graceEndDate,
              grace_ended: true,
              access: effective.access,
              source: "subscription_lifecycle",
            },
          });
          if (okEnded) graceEndedEvents += 1;
          else housekeepingFailed += 1;
        }
      }
    }

    const hadFailures = remindersFailed > 0 || housekeepingFailed > 0;
    if (!hadFailures) {
      // Advance daily cursor ONLY when the run completes cleanly so failed items retry on next tick
      try {
        await db.from("platform_settings").upsert(
          {
            key: SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY,
            value: nowIso,
            updated_at: nowIso,
          },
          { onConflict: "key" }
        );
      } catch (cursorErr: any) {
        console.warn("[subscription-lifecycle] cursor update warning:", cursorErr?.message);
      }
    }

    return baseResult({
      ok: !hadFailures,
      skipped: false,
      checkedSubscriptions: subscriptions.length,
      remindersDue,
      remindersSent,
      remindersDeduped,
      remindersFailed,
      statusMarkedUnpaid,
      graceStartedEvents,
      graceEndedEvents,
      housekeepingFailed,
    });
  } catch (err: any) {
    console.warn("[subscription-lifecycle] unexpected failure (fail-soft):", err?.message);
    return baseResult({
      ok: false,
      skipped: false,
      reason: "ERROR",
      error: err?.message || "subscription_lifecycle failed",
    });
  }
}

/**
 * Manual immediate reminder trigger from Platform Admin detail panel (Spec §3.2)
 * or bulk reminder action (Spec §3.1). Records a separate `subscription_events` row
 * and `logAuditEvent` (`module: "platform"`) ONLY when at least one delivery succeeds.
 */
export async function sendSubscriptionReminderNow(
  params: {
    actor: PlatformAdminActor;
    madrasaId: string;
    note?: string | null;
  },
  deps?: SubscriptionWriteDeps & { dispatchNotificationFn?: NotificationDispatchFn }
): Promise<{
  ok: boolean;
  deliveredCount?: number;
  totalAdmins?: number;
  deliveredChannels?: NotificationChannel[];
  error?: string;
  schemaMissing?: boolean;
}> {
  const madrasaId = String(params.madrasaId || "").trim();
  if (!madrasaId) {
    return { ok: false, error: "মাদরাসা আইডি আবশ্যক।" };
  }

  const db = deps?.dbClient || (await createAdminClient());
  const now = deps?.now || new Date();

  const bundle = await getMadrasaSubscriptionBundle(madrasaId, db, now);
  if (!bundle.schemaReady) {
    return {
      ok: false,
      schemaMissing: true,
      error: "সাবস্ক্রিপশন টেবিল এখনো মাইগ্রেট হয়নি।",
    };
  }

  const loadAdmins = async () => {
    const primary = await db
      .from("users")
      .select("id, madrasa_id, full_name, email, phone, role")
      .eq("madrasa_id", madrasaId)
      .in("role", ADMIN_ROLE_LIST);
    if (!primary.error) return primary;
    return db
      .from("users")
      .select("id, madrasa_id, full_name, email, role")
      .eq("madrasa_id", madrasaId)
      .in("role", ADMIN_ROLE_LIST);
  };

  const [madrasaRes, adminsRes, notifRes] = await Promise.all([
    db.from("madrasas").select("id, name, phone, email").eq("id", madrasaId).maybeSingle(),
    loadAdmins(),
    db
      .from("madrasa_settings")
      .select("setting_value")
      .eq("madrasa_id", madrasaId)
      .eq("namespace", NOTIFICATION_SETTINGS_NAMESPACE)
      .eq("setting_key", NOTIFICATION_CHANNEL_SETTINGS_KEY)
      .maybeSingle(),
  ]);

  if (!madrasaRes.data) {
    return { ok: false, error: "মাদরাসা খুঁজে পাওয়া যায়নি।" };
  }

  const admins: AdminContactRow[] = (Array.isArray(adminsRes.data) ? adminsRes.data : [])
    .filter((u: any) => SUBSCRIPTION_BANNER_ADMIN_ROLES.has(String(u.role || "").toLowerCase()))
    .map((u: any) => ({
      id: String(u.id),
      madrasa_id: madrasaId,
      full_name: u.full_name ? String(u.full_name) : null,
      email: u.email ? String(u.email) : null,
      phone: u.phone ? String(u.phone) : null,
      role: String(u.role || "").toLowerCase(),
    }));

  if (admins.length === 0) {
    return {
      ok: false,
      error: "এই মাদরাসার কোনো সক্রিয় অ্যাডমিন ব্যবহারকারী (মুহতামিম/অ্যাডমিন) পাওয়া যায়নি।",
    };
  }

  const madrasaNotifSettings = normalizeNotificationSettings(notifRes.data?.setting_value);
  const configuredChain = resolveEffectiveChannelChain(madrasaNotifSettings);
  const dispatchFn = await resolveDispatchNotificationFn(deps?.dispatchNotificationFn);

  const subStatus: SubscriptionStatus = bundle.subscription?.status || bundle.effective.status;
  const endsAt = bundle.effective.endsAt;
  const daysLeft = endsAt ? diffDhakaDays(endsAt, now) : null;
  const endsAtDate = endsAt ? toDhakaDateStringFrom(endsAt) || null : null;

  const sendRes = await dispatchReminderToMadrasaAdmins({
    madrasaId,
    madrasaName: String(madrasaRes.data.name || "মাদরাসা"),
    madrasaPhone: madrasaRes.data.phone ? String(madrasaRes.data.phone) : null,
    admins,
    configuredChain,
    status: subStatus,
    endsAt,
    daysLeft,
    settings: bundle.settings,
    dispatchFn,
    actorId: params.actor.userId,
    manual: true,
  });

  if (!sendRes.ok) {
    return {
      ok: false,
      deliveredCount: 0,
      totalAdmins: sendRes.totalAdmins,
      error: "রিমাইন্ডার পাঠানো যায়নি (কোনো নোটিফিকেশন চ্যানেল সফল হয়নি)।",
    };
  }

  const cleanNote =
    params.note?.trim().slice(0, 500) ||
    `প্ল্যাটফর্ম প্যানেল থেকে তাৎক্ষণিক রিমাইন্ডার পাঠানো হয়েছে (${sendRes.deliveredCount}/${sendRes.totalAdmins} জন অ্যাডমিন)।`;

  await recordSubscriptionEvent(db, {
    madrasaId,
    eventType: "reminder_sent",
    actor: params.actor,
    note: cleanNote,
    metadata: {
      manual: true,
      ends_at_date: endsAtDate,
      reminder_day: daysLeft,
      phase: bundle.effective.phase,
      recipients_count: sendRes.totalAdmins,
      delivered_count: sendRes.deliveredCount,
      delivered_channels: sendRes.deliveredChannels,
      source: "platform_panel",
    },
  });

  await writePlatformSubscriptionAudit(db, deps, {
    madrasaId,
    actor: params.actor,
    action: "PLATFORM_SUBSCRIPTION_REMINDER_SENT",
    entityType: "madrasa_subscription",
    entityId: bundle.subscription?.id || madrasaId,
    entityLabel: String(madrasaRes.data.name || madrasaId),
    summary: cleanNote,
    metadata: {
      manual: true,
      delivered_count: sendRes.deliveredCount,
      total_admins: sendRes.totalAdmins,
      delivered_channels: sendRes.deliveredChannels,
    },
    severity: "INFO",
  });

  return {
    ok: true,
    deliveredCount: sendRes.deliveredCount,
    totalAdmins: sendRes.totalAdmins,
    deliveredChannels: sendRes.deliveredChannels,
  };
}

export interface BulkSubscriptionActionResult {
  ok: boolean;
  total: number;
  succeeded: number;
  failed: number;
  results: Array<{
    madrasaId: string;
    ok: boolean;
    error?: string;
  }>;
  error?: string;
}

const MAX_BULK_SUBSCRIPTION_IDS = 200;

/**
 * Bulk trial extension (+7/+30 days) from `/platform/subscriptions` (Spec §3.1).
 * Executes `extendMadrasaTrial` per madrasa so each madrasa receives its own
 * individual `subscription_events` row and `logAuditEvent` entry.
 */
export async function bulkExtendMadrasaTrials(
  params: {
    actor: PlatformAdminActor;
    madrasaIds: string[];
    addDays: number;
    note?: string | null;
  },
  deps?: SubscriptionWriteDeps
): Promise<BulkSubscriptionActionResult> {
  const uniqueIds = Array.from(
    new Set((params.madrasaIds || []).map((id) => String(id || "").trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      total: 0,
      succeeded: 0,
      failed: 0,
      results: [],
      error: "কমপক্ষে একটি মাদরাসা নির্বাচন করুন।",
    };
  }
  if (uniqueIds.length > MAX_BULK_SUBSCRIPTION_IDS) {
    return {
      ok: false,
      total: uniqueIds.length,
      succeeded: 0,
      failed: uniqueIds.length,
      results: [],
      error: `একবারে সর্বোচ্চ ${MAX_BULK_SUBSCRIPTION_IDS}টি মাদরাসা নির্বাচন করা যাবে।`,
    };
  }
  const days = Math.trunc(Number(params.addDays) || 0);
  if (days <= 0 || days > 3650) {
    return {
      ok: false,
      total: uniqueIds.length,
      succeeded: 0,
      failed: uniqueIds.length,
      results: [],
      error: "সঠিক দিন সংখ্যা দিন (যেমন: ৭ বা ৩০ দিন)।",
    };
  }

  const results: BulkSubscriptionActionResult["results"] = [];
  let succeeded = 0;
  let failed = 0;

  for (const madrasaId of uniqueIds) {
    const res = await extendMadrasaTrial(
      {
        actor: params.actor,
        madrasaId,
        addDays: days,
        note: params.note?.trim() || `বাল্ক অ্যাকশন: ট্রায়াল +${days} দিন বাড়ানো হয়েছে`,
      },
      deps
    );
    if (res.ok) {
      succeeded += 1;
      results.push({ madrasaId, ok: true });
    } else {
      failed += 1;
      results.push({ madrasaId, ok: false, error: res.error || "ট্রায়াল বাড়ানো যায়নি।" });
    }
  }

  return {
    ok: succeeded > 0,
    total: uniqueIds.length,
    succeeded,
    failed,
    results,
    ...(succeeded === 0 ? { error: results[0]?.error || "কোনো মাদরাসার ট্রায়াল বাড়ানো যায়নি।" } : {}),
  };
}

/**
 * Bulk reminder sending from `/platform/subscriptions` (Spec §3.1).
 * Executes `sendSubscriptionReminderNow` per madrasa so each madrasa receives its own
 * individual `subscription_events` row and `logAuditEvent` entry.
 */
export async function bulkSendSubscriptionReminders(
  params: {
    actor: PlatformAdminActor;
    madrasaIds: string[];
    note?: string | null;
  },
  deps?: SubscriptionWriteDeps & { dispatchNotificationFn?: NotificationDispatchFn }
): Promise<BulkSubscriptionActionResult> {
  const uniqueIds = Array.from(
    new Set((params.madrasaIds || []).map((id) => String(id || "").trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      total: 0,
      succeeded: 0,
      failed: 0,
      results: [],
      error: "কমপক্ষে একটি মাদরাসা নির্বাচন করুন।",
    };
  }
  if (uniqueIds.length > MAX_BULK_SUBSCRIPTION_IDS) {
    return {
      ok: false,
      total: uniqueIds.length,
      succeeded: 0,
      failed: uniqueIds.length,
      results: [],
      error: `একবারে সর্বোচ্চ ${MAX_BULK_SUBSCRIPTION_IDS}টি মাদরাসা নির্বাচন করা যাবে।`,
    };
  }

  const results: BulkSubscriptionActionResult["results"] = [];
  let succeeded = 0;
  let failed = 0;

  for (const madrasaId of uniqueIds) {
    const res = await sendSubscriptionReminderNow(
      {
        actor: params.actor,
        madrasaId,
        note: params.note?.trim() || "বাল্ক অ্যাকশন: প্ল্যাটফর্ম প্যানেল থেকে রিমাইন্ডার পাঠানো হয়েছে",
      },
      deps
    );
    if (res.ok) {
      succeeded += 1;
      results.push({ madrasaId, ok: true });
    } else {
      failed += 1;
      results.push({ madrasaId, ok: false, error: res.error || "রিমাইন্ডার পাঠানো যায়নি।" });
    }
  }

  return {
    ok: succeeded > 0,
    total: uniqueIds.length,
    succeeded,
    failed,
    results,
    ...(succeeded === 0 ? { error: results[0]?.error || "কোনো মাদরাসায় রিমাইন্ডার পাঠানো যায়নি।" } : {}),
  };
}

