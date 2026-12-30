import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_SUBSCRIPTION_SETTINGS,
  PLATFORM_SETTING_KEYS,
  addDhakaDays,
  addDhakaMonths,
  computeEffectiveSubscription,
  computePaymentPeriod,
  diffDhakaDays,
  endOfDhakaDayIso,
  formatPaymentReceiptNo,
  parsePaymentReceiptSeq,
  parsePlatformSettingsRows,
  startOfDhakaDayIso,
  type MadrasaSubscriptionRecord,
  type SubscriptionPlanRecord,
  type SubscriptionPlatformSettings,
} from "@/lib/subscription";
import {
  changeMadrasaSubscriptionPlan,
  changeMadrasaSubscriptionStatus,
  createSubscriptionPlan,
  extendMadrasaTrial,
  getEffectiveSubscriptionForMadrasa,
  getMadrasaSubscriptionBundle,
  getPlatformMadrasaSubscriptionDetail,
  getPlatformSubscriptionsList,
  initializeSubscriptionForNewMadrasa,
  recordSubscriptionPaymentAndActivate,
  toggleSubscriptionPlanActive,
  updateMadrasaSubscriptionAdminNote,
  updateMadrasaSubscriptionDates,
  updateMadrasaSubscriptionOverrides,
  updateSubscriptionPlan,
  updateSubscriptionPlatformSettings,
  voidSubscriptionPayment,
} from "@/lib/subscription-server";
import type { AuditEventInput } from "@/lib/audit-log";
import type { PlatformAdminActor } from "@/lib/platform-admin";

const REPO_ROOT = path.resolve(__dirname, "../..");

const ACTOR: PlatformAdminActor = {
  userId: "platform-admin-1",
  email: "director@qawmierp.test",
  fullName: "Platform Director",
  madrasaId: "madrasa-1",
};

function makePlan(overrides: Partial<SubscriptionPlanRecord> = {}): SubscriptionPlanRecord {
  return {
    id: "plan-majhari",
    slug: "majhari",
    name_bn: "মাঝারি",
    name_en: "Medium",
    description_bn: "মাঝারি মাদরাসার জন্য",
    student_limit: 1000,
    teacher_limit: null,
    branch_limit: 1,
    allowed_modules: null,
    price_monthly: null,
    price_yearly: null,
    trial_days: 30,
    grace_days: 7,
    expiry_behavior: "read_only",
    is_active: true,
    is_default_trial: true,
    sort_order: 2,
    ...overrides,
  };
}

function makeSub(overrides: Partial<MadrasaSubscriptionRecord> = {}): MadrasaSubscriptionRecord {
  return {
    id: "sub-1",
    madrasa_id: "madrasa-1",
    plan_id: "plan-majhari",
    status: "trial",
    trial_started_at: "2026-01-01T00:00:00.000+06:00",
    trial_ends_at: "2026-01-31T23:59:59.999+06:00",
    current_period_start: null,
    current_period_end: null,
    grace_ends_at: "2026-02-07T23:59:59.999+06:00",
    student_limit_override: null,
    price_override_monthly: null,
    discount_percent: null,
    discount_note: null,
    expiry_behavior_override: null,
    enforcement_override: null,
    billing_cycle: null,
    next_billing_date: null,
    auto_renew_note: null,
    grandfathered: false,
    admin_note: null,
    status_changed_at: "2026-01-01T00:00:00.000+06:00",
    status_changed_by: "platform-admin-1",
    ...overrides,
  };
}

interface FakeSubDbState {
  madrasas: Array<Record<string, any>>;
  madrasa_settings: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  subscription_plans: Array<Record<string, any>>;
  madrasa_subscriptions: Array<Record<string, any>>;
  subscription_payments: Array<Record<string, any>>;
  platform_settings: Array<Record<string, any>>;
  subscription_events: Array<Record<string, any>>;
  missingTables?: Set<string>;
  failInsertTables?: Set<string>;
}

function createFakeSubDb(state: FakeSubDbState) {
  let seq = 1;

  function queryTable(table: keyof Omit<FakeSubDbState, "missingTables" | "failInsertTables">) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: Record<string, any> | null = null;
    let pendingUpsert: { rows: any[]; onConflict?: string } | null = null;
    let orderSpec: { col: string; ascending: boolean } | null = null;
    let limitCount: number | null = null;
    let isHeadCount = false;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      if (state.missingTables?.has(table)) {
        return {
          data: null,
          count: null,
          error: {
            code: "42P01",
            message: `relation "public.${table}" does not exist`,
          },
        };
      }

      const rows = state[table] || [];

      if (pendingUpsert) {
        const conflictKey = pendingUpsert.onConflict || "id";
        const resultRows: any[] = [];
        for (const item of pendingUpsert.rows) {
          const idx = rows.findIndex((r) => r[conflictKey] === item[conflictKey]);
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...item };
            resultRows.push(rows[idx]);
          } else {
            const created = {
              id: item.id || `${table}-${seq++}`,
              created_at: new Date().toISOString(),
              ...item,
            };
            rows.push(created);
            resultRows.push(created);
          }
        }
        return { data: mode === "many" ? resultRows : resultRows[0] ?? null, error: null };
      }

      if (pendingInsert) {
        if (state.failInsertTables?.has(table)) {
          return {
            data: null,
            error: { code: "XX000", message: `forced insert failure on ${table}` },
          };
        }
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: any[] = [];
        for (const item of items) {
          const newRow = {
            id: item.id || `${table}-${seq++}`,
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item,
          };
          rows.push(newRow);
          inserted.push(newRow);
        }
        if (mode === "single" || mode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingUpdate) {
        for (const r of matched) {
          Object.assign(r, pendingUpdate);
        }
        if (mode === "single" || mode === "maybeSingle") {
          return { data: matched[0] ?? null, error: null };
        }
        return { data: matched, error: null };
      }

      if (orderSpec) {
        const { col, ascending } = orderSpec;
        matched = [...matched].sort((a, b) => {
          const av = a[col] ?? "";
          const bv = b[col] ?? "";
          if (av === bv) return 0;
          return ascending ? (av > bv ? 1 : -1) : av < bv ? 1 : -1;
        });
      }

      if (isHeadCount) {
        return { data: null, count: matched.length, error: null };
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (mode === "single" || mode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
    };

    const builder: any = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) isHeadCount = true;
        return builder;
      },
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (patch: Record<string, any>) => {
        pendingUpdate = patch;
        return builder;
      },
      upsert: (payload: any, opts?: { onConflict?: string }) => {
        pendingUpsert = {
          rows: Array.isArray(payload) ? payload : [payload],
          onConflict: opts?.onConflict,
        };
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      neq: (col: string, val: any) => {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
        return builder;
      },
      in: (col: string, vals: any[]) => {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderSpec = { col, ascending: opts?.ascending !== false };
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };

    return builder;
  }

  return {
    from: (table: string) => queryTable(table as any),
  };
}

function makeSeededDbState(): FakeSubDbState {
  return {
    madrasas: [
      {
        id: "madrasa-1",
        name: "জামিয়া ইসলামিয়া ঢাকা",
        email: "info@jamia1.test",
        platform_status: "active",
        subscription_plan: "majhari",
        metadata: { public_website: { slug: "jamia-dhaka", enabled: true } },
      },
      {
        id: "madrasa-2",
        name: "মাদরাসা দারুল উলুম",
        email: "info@darul.test",
        platform_status: "active",
        subscription_plan: "lifetime",
        metadata: {},
      },
    ],
    madrasa_settings: [
      {
        madrasa_id: "madrasa-1",
        namespace: "website",
        setting_key: "public_website_config",
        setting_value: { slug: "jamia-dhaka", enabled: true },
      },
    ],
    students: [
      { id: "st-1", madrasa_id: "madrasa-1", deleted_at: null },
      { id: "st-2", madrasa_id: "madrasa-1", deleted_at: null },
      { id: "st-3", madrasa_id: "madrasa-1", deleted_at: "2026-01-10T00:00:00Z" },
    ],
    subscription_plans: [
      makePlan({ id: "plan-choto", slug: "choto", name_bn: "ছোট", name_en: "Small", student_limit: 200, is_default_trial: false, sort_order: 1 }),
      makePlan({ id: "plan-majhari", slug: "majhari", name_bn: "মাঝারি", name_en: "Medium", student_limit: 1000, is_default_trial: true, sort_order: 2 }),
      makePlan({ id: "plan-multi", slug: "multi-branch", name_bn: "মাল্টি-ব্রাঞ্চ", name_en: "Multi-Branch", student_limit: null, branch_limit: null, is_default_trial: false, sort_order: 3 }),
    ],
    madrasa_subscriptions: [
      makeSub({
        id: "sub-1",
        madrasa_id: "madrasa-1",
        plan_id: "plan-majhari",
        status: "trial",
        trial_started_at: "2026-01-01T00:00:00.000+06:00",
        trial_ends_at: "2026-01-31T23:59:59.999+06:00",
        grace_ends_at: "2026-02-07T23:59:59.999+06:00",
      }),
      makeSub({
        id: "sub-2",
        madrasa_id: "madrasa-2",
        plan_id: null,
        status: "lifetime",
        trial_started_at: null,
        trial_ends_at: null,
        grace_ends_at: null,
        grandfathered: true,
        admin_note: "grandfathered 2026-12-30",
      }),
    ],
    subscription_payments: [],
    platform_settings: [
      { key: PLATFORM_SETTING_KEYS.TRIAL_DAYS_DEFAULT, value: 30 },
      { key: PLATFORM_SETTING_KEYS.GRACE_DAYS_DEFAULT, value: 7 },
      { key: PLATFORM_SETTING_KEYS.EXPIRY_BEHAVIOR_DEFAULT, value: "read_only" },
      { key: PLATFORM_SETTING_KEYS.REMINDER_DAYS, value: [7, 3, 1, 0] },
      { key: PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED, value: true },
      { key: PLATFORM_SETTING_KEYS.WHATSAPP_NUMBER, value: "01600989555" },
      { key: PLATFORM_SETTING_KEYS.CONTACT_HOURS_BN, value: "সকাল ৯টা – রাত ৯টা" },
      { key: PLATFORM_SETTING_KEYS.BANNER_SHOW_DAYS_BEFORE, value: 14 },
    ],
    subscription_events: [],
  };
}

// ============================================================================
// 1. SQL Migration Contract Tests
// ============================================================================

describe("FOLLOWUP172 Batch 29A — SQL migration contract", () => {
  const migrationPath = path.join(REPO_ROOT, "supabase_followup172_subscription_migration.sql");
  const sql = fs.readFileSync(migrationPath, "utf8");

  it("defines all 5 subscription tables idempotently with spec §2 columns", () => {
    for (const table of [
      "public.subscription_plans",
      "public.madrasa_subscriptions",
      "public.subscription_payments",
      "public.platform_settings",
      "public.subscription_events",
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }

    // Key columns from spec §2.1–§2.5
    for (const col of [
      "student_limit",
      "teacher_limit",
      "branch_limit",
      "allowed_modules",
      "price_monthly",
      "price_yearly",
      "is_default_trial",
      "trial_started_at",
      "trial_ends_at",
      "current_period_start",
      "current_period_end",
      "grace_ends_at",
      "student_limit_override",
      "price_override_monthly",
      "discount_percent",
      "discount_note",
      "expiry_behavior_override",
      "enforcement_override",
      "billing_cycle",
      "next_billing_date",
      "auto_renew_note",
      "grandfathered",
      "admin_note",
      "receipt_no",
      "transaction_ref",
      "is_void",
      "void_reason",
      "event_type",
    ]) {
      expect(sql).toContain(col);
    }
  });

  it("enables RLS and restricts all 5 tables strictly to service_role", () => {
    for (const table of [
      "subscription_plans",
      "madrasa_subscriptions",
      "subscription_payments",
      "platform_settings",
      "subscription_events",
    ]) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`REVOKE ALL ON TABLE public.${table} FROM PUBLIC, anon, authenticated`);
      expect(sql).toContain(`GRANT ALL ON TABLE public.${table} TO service_role`);
    }
  });

  it("seeds the 3 initial plans, global defaults, and lifetime grandfathering for existing madrasas", () => {
    // 3 seeded plans with NULL prices & NULL allowed_modules
    expect(sql).toContain("'choto'");
    expect(sql).toContain("ছোট");
    expect(sql).toContain("'majhari'");
    expect(sql).toContain("মাঝারি");
    expect(sql).toContain("'multi-branch'");
    expect(sql).toContain("মাল্টি-ব্রাঞ্চ");

    // Platform defaults
    expect(sql).toContain("'subscription.trial_days_default'");
    expect(sql).toContain("'subscription.grace_days_default'");
    expect(sql).toContain("'subscription.expiry_behavior_default'");
    expect(sql).toContain("'subscription.reminder_days'");
    expect(sql).toContain("'subscription.enforcement_enabled'");
    expect(sql).toContain("'subscription.whatsapp_number'");
    expect(sql).toContain("01600989555");
    expect(sql).toContain("'subscription.banner_show_days_before'");

    // Grandfather existing madrasas as lifetime without overwriting existing rows
    expect(sql).toContain("INSERT INTO public.madrasa_subscriptions");
    expect(sql).toContain("'lifetime'");
    expect(sql).toContain("ON CONFLICT (madrasa_id) DO NOTHING");
    expect(sql).toContain("NOTIFY pgrst, 'reload schema'");
  });
});

// ============================================================================
// 2. Pure Evaluator (`computeEffectiveSubscription`) & Asia/Dhaka Boundaries
// ============================================================================

describe("FOLLOWUP172 Batch 29A — computeEffectiveSubscription (all phases)", () => {
  const plan = makePlan();

  it("returns fail-soft lifetime full access when subscription row is missing", () => {
    const eff = computeEffectiveSubscription(null, null, DEFAULT_SUBSCRIPTION_SETTINGS);
    expect(eff.status).toBe("lifetime");
    expect(eff.phase).toBe("lifetime");
    expect(eff.access).toBe("full");
    expect(eff.grandfathered).toBe(true);
    expect(eff.daysLeft).toBeNull();
    expect(eff.banner).toBeNull();
  });

  it("evaluates trial within period: no banner far from expiry, info banner <=14d, warning banner <=3d", () => {
    const sub = makeSub({
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2026-01-31"),
      grace_ends_at: endOfDhakaDayIso("2026-02-07"),
    });

    // 20 days left -> no banner (bannerShowDaysBefore = 14)
    const far = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-01-11T12:00:00+06:00")
    );
    expect(far.phase).toBe("trial");
    expect(far.access).toBe("full");
    expect(far.daysLeft).toBe(20);
    expect(far.banner).toBeNull();

    // 10 days left -> info banner
    const soon = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-01-21T12:00:00+06:00")
    );
    expect(soon.phase).toBe("trial");
    expect(soon.access).toBe("full");
    expect(soon.daysLeft).toBe(10);
    expect(soon.banner?.level).toBe("info");
    expect(soon.banner?.messageBn).toContain("01600989555");

    // 3 days left -> warning banner
    const urgent = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-01-28T12:00:00+06:00")
    );
    expect(urgent.phase).toBe("trial");
    expect(urgent.access).toBe("full");
    expect(urgent.daysLeft).toBe(3);
    expect(urgent.banner?.level).toBe("warning");
  });

  it("enforces exact Asia/Dhaka midnight boundaries (full final day until 23:59:59+06:00, transitions at 00:00:01+06:00)", () => {
    const sub = makeSub({
      status: "trial",
      trial_ends_at: "2026-01-31T10:00:00.000+06:00", // ends on Dhaka date 2026-01-31
      grace_ends_at: null, // derived as 2026-02-07 (7 grace days)
    });

    // 2026-01-31 23:59:59 +06:00 === 2026-01-31T17:59:59.000Z -> STILL trial (full final day!)
    const lastSecondOfTrialDay = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-01-31T17:59:59.000Z")
    );
    expect(lastSecondOfTrialDay.phase).toBe("trial");
    expect(lastSecondOfTrialDay.access).toBe("full");
    expect(lastSecondOfTrialDay.daysLeft).toBe(0);
    expect(lastSecondOfTrialDay.banner?.level).toBe("warning");

    // 2026-02-01 00:00:01 +06:00 === 2026-01-31T18:00:01.000Z -> enters GRACE
    const firstSecondAfterTrial = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-01-31T18:00:01.000Z")
    );
    expect(firstSecondAfterTrial.phase).toBe("grace");
    expect(firstSecondAfterTrial.access).toBe("full");
    expect(firstSecondAfterTrial.daysLeft).toBe(6); // Feb 1 -> Feb 7 inclusive = 6 days left
    expect(firstSecondAfterTrial.banner?.level).toBe("danger");

    // 2026-02-07 23:59:59 +06:00 === 2026-02-07T17:59:59.000Z -> STILL grace (last grace day)
    const lastSecondOfGrace = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-02-07T17:59:59.000Z")
    );
    expect(lastSecondOfGrace.phase).toBe("grace");
    expect(lastSecondOfGrace.access).toBe("full");
    expect(lastSecondOfGrace.daysLeft).toBe(0);

    // 2026-02-08 00:00:01 +06:00 === 2026-02-07T18:00:01.000Z -> EXPIRED (read_only)
    const firstSecondAfterGrace = computeEffectiveSubscription(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2026-02-07T18:00:01.000Z")
    );
    expect(firstSecondAfterGrace.phase).toBe("expired");
    expect(firstSecondAfterGrace.access).toBe("read_only");
    expect(firstSecondAfterGrace.banner?.level).toBe("danger");
  });

  it("supports all 3 expiry behaviors after grace: read_only, blocked, and warn_only", () => {
    const expiredSub = makeSub({
      status: "paid",
      current_period_start: startOfDhakaDayIso("2026-01-01"),
      current_period_end: endOfDhakaDayIso("2026-01-31"),
      grace_ends_at: endOfDhakaDayIso("2026-02-07"),
    });
    const afterGrace = new Date("2026-02-10T10:00:00+06:00");

    const ro = computeEffectiveSubscription(
      { ...expiredSub, expiry_behavior_override: "read_only" },
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      afterGrace
    );
    expect(ro.phase).toBe("expired");
    expect(ro.access).toBe("read_only");
    expect(ro.banner?.level).toBe("danger");

    const blk = computeEffectiveSubscription(
      { ...expiredSub, expiry_behavior_override: "blocked" },
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      afterGrace
    );
    expect(blk.phase).toBe("expired");
    expect(blk.access).toBe("blocked");
    expect(blk.banner?.level).toBe("danger");

    const warn = computeEffectiveSubscription(
      { ...expiredSub, expiry_behavior_override: "warn_only" },
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      afterGrace
    );
    expect(warn.phase).toBe("expired");
    expect(warn.access).toBe("full");
    expect(warn.banner?.level).toBe("warning");
  });

  it("evaluates free, lifetime, unpaid, and suspended statuses properly", () => {
    const now = new Date("2026-03-01T10:00:00+06:00");

    const freeEff = computeEffectiveSubscription(
      makeSub({ status: "free" }),
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      now
    );
    expect(freeEff.phase).toBe("free");
    expect(freeEff.access).toBe("full");
    expect(freeEff.daysLeft).toBeNull();
    expect(freeEff.banner).toBeNull();

    const lifeEff = computeEffectiveSubscription(
      makeSub({ status: "lifetime", grandfathered: true }),
      null,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      now
    );
    expect(lifeEff.phase).toBe("lifetime");
    expect(lifeEff.access).toBe("full");
    expect(lifeEff.grandfathered).toBe(true);
    expect(lifeEff.banner).toBeNull();

    const unpaidEff = computeEffectiveSubscription(
      makeSub({ status: "unpaid" }),
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      now
    );
    expect(unpaidEff.phase).toBe("expired");
    expect(unpaidEff.access).toBe("read_only");
    expect(unpaidEff.banner?.level).toBe("danger");

    const suspEff = computeEffectiveSubscription(
      makeSub({ status: "suspended" }),
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      now
    );
    expect(suspEff.phase).toBe("suspended");
    expect(suspEff.access).toBe("blocked");
    expect(suspEff.banner?.level).toBe("danger");
  });

  it("bypasses enforcement completely when per-madrasa enforcement_override='off' or global kill switch is off", () => {
    const afterGrace = new Date("2026-03-01T10:00:00+06:00");
    const expiredSub = makeSub({
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2026-01-31"),
      grace_ends_at: endOfDhakaDayIso("2026-02-07"),
      expiry_behavior_override: "blocked",
    });

    // Per-madrasa override off
    const perOverride = computeEffectiveSubscription(
      { ...expiredSub, enforcement_override: "off" },
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      afterGrace
    );
    expect(perOverride.access).toBe("full");
    expect(perOverride.enforcementBypassed).toBe(true);
    expect(perOverride.banner).toBeNull();

    // Global kill switch off
    const globalOff = computeEffectiveSubscription(
      makeSub({ status: "suspended" }),
      plan,
      { ...DEFAULT_SUBSCRIPTION_SETTINGS, enforcementEnabled: false },
      afterGrace
    );
    expect(globalOff.access).toBe("full");
    expect(globalOff.enforcementBypassed).toBe(true);
    expect(globalOff.banner).toBeNull();
  });

  it("applies override hierarchy: student_limit_override > plan.student_limit and expiry_behavior_override > plan > global", () => {
    const sub = makeSub({
      status: "paid",
      current_period_start: startOfDhakaDayIso("2026-01-01"),
      current_period_end: endOfDhakaDayIso("2026-12-31"),
      student_limit_override: 500,
      expiry_behavior_override: "blocked",
    });
    const restrictedPlan = makePlan({
      student_limit: 1000,
      allowed_modules: ["students", "fees", "attendance"],
      expiry_behavior: "warn_only",
    });

    const eff = computeEffectiveSubscription(
      sub,
      restrictedPlan,
      { ...DEFAULT_SUBSCRIPTION_SETTINGS, expiryBehaviorDefault: "read_only" },
      new Date("2026-06-01T12:00:00+06:00")
    );
    expect(eff.studentLimit).toBe(500);
    expect(eff.expiryBehavior).toBe("blocked");
    expect(eff.allowedModules).toEqual(["students", "fees", "attendance"]);

    // Without override -> plan wins over global
    const eff2 = computeEffectiveSubscription(
      { ...sub, student_limit_override: null, expiry_behavior_override: null },
      restrictedPlan,
      { ...DEFAULT_SUBSCRIPTION_SETTINGS, expiryBehaviorDefault: "read_only" },
      new Date("2026-06-01T12:00:00+06:00")
    );
    expect(eff2.studentLimit).toBe(1000);
    expect(eff2.expiryBehavior).toBe("warn_only");
  });
});

// ============================================================================
// 3. Payment Period & Sequential Receipt Calculation
// ============================================================================

describe("FOLLOWUP172 Batch 29A — Payment period & receipt serial helpers", () => {
  it("computes inclusive Dhaka calendar periods for 1m, 3m, 6m, 1y from fresh payment", () => {
    const r1m = computePaymentPeriod({
      duration: "1m",
      paidAt: "2026-01-01T12:00:00+06:00",
    });
    expect(r1m.ok).toBe(true);
    if (r1m.ok) {
      expect(r1m.data.startDateDhaka).toBe("2026-01-01");
      expect(r1m.data.endDateDhaka).toBe("2026-01-31");
      expect(r1m.data.nextBillingDate).toBe("2026-02-01");
      expect(r1m.data.billingCycle).toBe("monthly");
    }

    const rMid = computePaymentPeriod({
      duration: "1m",
      paidAt: "2026-01-15T12:00:00+06:00",
    });
    expect(rMid.ok).toBe(true);
    if (rMid.ok) {
      expect(rMid.data.startDateDhaka).toBe("2026-01-15");
      expect(rMid.data.endDateDhaka).toBe("2026-02-14");
      expect(rMid.data.nextBillingDate).toBe("2026-02-15");
    }

    const r1y = computePaymentPeriod({
      duration: "1y",
      paidAt: "2026-03-01T12:00:00+06:00",
    });
    expect(r1y.ok).toBe(true);
    if (r1y.ok) {
      expect(r1y.data.startDateDhaka).toBe("2026-03-01");
      expect(r1y.data.endDateDhaka).toBe("2027-02-28");
      expect(r1y.data.nextBillingDate).toBe("2027-03-01");
      expect(r1y.data.billingCycle).toBe("yearly");
    }
  });

  it("extends active paid period seamlessly without losing remaining days", () => {
    const renew = computePaymentPeriod({
      currentPeriodEnd: endOfDhakaDayIso("2026-01-31"),
      paidAt: "2026-01-20T12:00:00+06:00",
      duration: "1m",
    });
    expect(renew.ok).toBe(true);
    if (renew.ok) {
      expect(renew.data.startDateDhaka).toBe("2026-02-01");
      expect(renew.data.endDateDhaka).toBe("2026-02-28"); // non-leap Feb clamp
      expect(renew.data.nextBillingDate).toBe("2026-03-01");
    }

    // Leap year month-end clamp (2028)
    expect(addDhakaMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addDhakaMonths("2026-01-31", 1)).toBe("2026-02-28");
  });

  it("starts from paidAt when previous period has already expired and validates custom dates", () => {
    const expiredRenew = computePaymentPeriod({
      currentPeriodEnd: endOfDhakaDayIso("2026-01-10"),
      paidAt: "2026-02-05T12:00:00+06:00",
      duration: "3m",
    });
    expect(expiredRenew.ok).toBe(true);
    if (expiredRenew.ok) {
      expect(expiredRenew.data.startDateDhaka).toBe("2026-02-05");
      expect(expiredRenew.data.endDateDhaka).toBe("2026-05-04");
      expect(expiredRenew.data.billingCycle).toBe("custom");
    }

    const badCustom = computePaymentPeriod({
      duration: "custom",
      customStartDate: "2026-05-10",
      customEndDate: "2026-05-01",
    });
    expect(badCustom.ok).toBe(false);

    const goodCustom = computePaymentPeriod({
      duration: "custom",
      customStartDate: "2026-05-01",
      customEndDate: "2026-05-10",
    });
    expect(goodCustom.ok).toBe(true);
    if (goodCustom.ok) {
      expect(goodCustom.data.startDateDhaka).toBe("2026-05-01");
      expect(goodCustom.data.endDateDhaka).toBe("2026-05-10");
      expect(goodCustom.data.nextBillingDate).toBe("2026-05-11");
    }
  });

  it("formats and parses sequential SUB-00001 receipt numbers and settings rows", () => {
    expect(formatPaymentReceiptNo(1)).toBe("SUB-00001");
    expect(formatPaymentReceiptNo(42)).toBe("SUB-00042");
    expect(formatPaymentReceiptNo(123456)).toBe("SUB-123456");
    expect(parsePaymentReceiptSeq("SUB-00042")).toBe(42);
    expect(parsePaymentReceiptSeq("INVALID")).toBe(0);
    expect(diffDhakaDays("2026-02-01", "2026-01-31")).toBe(1);
    expect(addDhakaDays("2026-01-31", 1)).toBe("2026-02-01");

    const parsed = parsePlatformSettingsRows([
      { key: PLATFORM_SETTING_KEYS.TRIAL_DAYS_DEFAULT, value: 45 },
      { key: PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED, value: false },
      { key: PLATFORM_SETTING_KEYS.REMINDER_DAYS, value: [10, 5, 1, 0] },
    ]);
    expect(parsed.trialDaysDefault).toBe(45);
    expect(parsed.enforcementEnabled).toBe(false);
    expect(parsed.reminderDays).toEqual([10, 5, 1, 0]);
    expect(parsed.whatsappNumber).toBe("01600989555");
  });
});

// ============================================================================
// 4. Server Logic (`lib/subscription-server.ts`) — Fail-Soft, Mutations, Audit
// ============================================================================

describe("FOLLOWUP172 Batch 29A — subscription-server fail-soft & mutations", () => {
  it("fails soft to full access when subscription tables are missing (42P01) or row is absent", async () => {
    const missingState = makeSeededDbState();
    missingState.missingTables = new Set([
      "platform_settings",
      "madrasa_subscriptions",
      "subscription_plans",
    ]);
    const missingDb = createFakeSubDb(missingState);

    const effMissing = await getEffectiveSubscriptionForMadrasa("madrasa-1", missingDb);
    expect(effMissing.access).toBe("full");
    expect(effMissing.phase).toBe("lifetime");
    expect(effMissing.grandfathered).toBe(true);

    const bundleMissing = await getMadrasaSubscriptionBundle("madrasa-1", missingDb);
    expect(bundleMissing.schemaReady).toBe(false);
    expect(bundleMissing.effective.access).toBe("full");

    // Row absent for unknown madrasa -> fail-soft full access
    const normalDb = createFakeSubDb(makeSeededDbState());
    const effNoRow = await getEffectiveSubscriptionForMadrasa("madrasa-unknown", normalDb);
    expect(effNoRow.access).toBe("full");
    expect(effNoRow.phase).toBe("lifetime");
    expect(effNoRow.grandfathered).toBe(true);
  });

  it("initializes subscription for new madrasa on default trial plan and stays fail-soft on DB failure", async () => {
    const state = makeSeededDbState();
    state.madrasas.push({
      id: "madrasa-new",
      name: "নতুন মাদরাসা",
      platform_status: "active",
      subscription_plan: "free",
    });
    const db = createFakeSubDb(state);
    const audits: AuditEventInput[] = [];
    const fixedNow = new Date("2026-04-01T10:00:00+06:00");

    const res = await initializeSubscriptionForNewMadrasa(
      {
        madrasaId: "madrasa-new",
        madrasaName: "নতুন মাদরাসা",
        actor: ACTOR,
        writeAudit: true,
      },
      { dbClient: db, auditWriter: async (a) => { audits.push(a); }, now: fixedNow }
    );

    expect(res.ok).toBe(true);
    expect(res.subscription?.status).toBe("trial");
    expect(res.subscription?.plan_id).toBe("plan-majhari");
    expect(res.planSlug).toBe("majhari");
    // Synced legacy madrasas.subscription_plan column
    expect(state.madrasas.find((m) => m.id === "madrasa-new")?.subscription_plan).toBe("majhari");
    // Recorded subscription_events + audit event
    expect(state.subscription_events.some((e) => e.madrasa_id === "madrasa-new" && e.event_type === "created")).toBe(true);
    expect(audits.some((a) => a.module === "platform" && a.action === "PLATFORM_SUBSCRIPTION_CREATED")).toBe(true);

    // Fail-soft when insert fails: returns ok: false and never throws
    state.failInsertTables = new Set(["madrasa_subscriptions"]);
    const failRes = await initializeSubscriptionForNewMadrasa(
      { madrasaId: "madrasa-fail", actor: ACTOR },
      { dbClient: db, now: fixedNow }
    );
    expect(failRes.ok).toBe(false);
  });

  it("records sequential payments (SUB-00001, SUB-00002), activates paid status, voids without delete, and writes audit+events", async () => {
    const state = makeSeededDbState();
    const db = createFakeSubDb(state);
    const audits: AuditEventInput[] = [];
    const deps = {
      dbClient: db,
      auditWriter: async (a: AuditEventInput) => { audits.push(a); },
      now: new Date("2026-01-15T12:00:00+06:00"),
    };

    const pay1 = await recordSubscriptionPaymentAndActivate(
      {
        actor: ACTOR,
        madrasaId: "madrasa-1",
        amount: 1500,
        method: "bkash",
        transactionRef: "TRX1001",
        duration: "1m",
        planId: "plan-choto",
        note: "জানুয়ারি পেমেন্ট",
      },
      deps
    );
    expect(pay1.ok).toBe(true);
    expect(pay1.payment?.receipt_no).toBe("SUB-00001");
    expect(pay1.subscription?.status).toBe("paid");
    expect(pay1.subscription?.plan_id).toBe("plan-choto");
    expect(state.madrasas.find((m) => m.id === "madrasa-1")?.subscription_plan).toBe("choto");

    // Second payment extends seamlessly & allocates SUB-00002
    const pay2 = await recordSubscriptionPaymentAndActivate(
      {
        actor: ACTOR,
        madrasaId: "madrasa-1",
        amount: 1500,
        method: "nagad",
        transactionRef: "TRX1002",
        duration: "1m",
      },
      deps
    );
    expect(pay2.ok).toBe(true);
    expect(pay2.payment?.receipt_no).toBe("SUB-00002");
    expect(pay2.payment?.period_start.startsWith("2026-02-14") || pay2.payment?.period_start.startsWith("2026-02-15")).toBe(true);

    // Void rejects short reason
    const badVoid = await voidSubscriptionPayment(
      { actor: ACTOR, madrasaId: "madrasa-1", paymentId: pay2.payment!.id, reason: "no" },
      deps
    );
    expect(badVoid.ok).toBe(false);

    // Void marks is_void=true without deleting the row
    const okVoid = await voidSubscriptionPayment(
      { actor: ACTOR, madrasaId: "madrasa-1", paymentId: pay2.payment!.id, reason: "ভুল এন্ট্রি" },
      deps
    );
    expect(okVoid.ok).toBe(true);
    expect(state.subscription_payments).toHaveLength(2);
    expect(state.subscription_payments.find((p) => p.id === pay2.payment!.id)?.is_void).toBe(true);

    // Double-void blocked
    const dupVoid = await voidSubscriptionPayment(
      { actor: ACTOR, madrasaId: "madrasa-1", paymentId: pay2.payment!.id, reason: "দ্বিতীয়বার" },
      deps
    );
    expect(dupVoid.ok).toBe(false);

    // Audit & subscription_events both logged
    expect(audits.filter((a) => a.module === "platform").length).toBe(3);
    expect(state.subscription_events.map((e) => e.event_type)).toEqual([
      "payment_recorded",
      "payment_recorded",
      "payment_voided",
    ]);
  });

  it("handles status change, trial extend, plan switch, overrides, dates, admin note, plan CRUD, and global settings", async () => {
    const state = makeSeededDbState();
    const db = createFakeSubDb(state);
    const audits: AuditEventInput[] = [];
    const deps = {
      dbClient: db,
      auditWriter: async (a: AuditEventInput) => { audits.push(a); },
      now: new Date("2026-01-20T12:00:00+06:00"),
    };

    // Extend trial +14 days from existing end 2026-01-31 -> 2026-02-14
    const ext = await extendMadrasaTrial(
      { actor: ACTOR, madrasaId: "madrasa-1", addDays: 14, note: "অনুরোধে বাড়ানো হলো" },
      deps
    );
    expect(ext.ok).toBe(true);
    expect(ext.subscription?.trial_ends_at).toBe(endOfDhakaDayIso("2026-02-14"));

    // Change plan -> multi-branch & verify legacy column sync
    const sw = await changeMadrasaSubscriptionPlan(
      { actor: ACTOR, madrasaId: "madrasa-1", planId: "plan-multi", note: "আপগ্রেড" },
      deps
    );
    expect(sw.ok).toBe(true);
    expect(state.madrasas.find((m) => m.id === "madrasa-1")?.subscription_plan).toBe("multi-branch");

    // Change status -> suspended
    const st = await changeMadrasaSubscriptionStatus(
      { actor: ACTOR, madrasaId: "madrasa-1", nextStatus: "suspended", note: "বকেয়া" },
      deps
    );
    expect(st.ok).toBe(true);
    expect(st.subscription?.status).toBe("suspended");

    // Set overrides
    const ov = await updateMadrasaSubscriptionOverrides(
      {
        actor: ACTOR,
        madrasaId: "madrasa-1",
        studentLimitOverride: 350,
        priceOverrideMonthly: null,
        expiryBehaviorOverride: "warn_only",
        enforcementOverride: "off",
        discountPercent: 20,
        discountNote: "প্রথম বছর ছাড়",
      },
      deps
    );
    expect(ov.ok).toBe(true);
    expect(ov.subscription?.student_limit_override).toBe(350);
    expect(ov.subscription?.enforcement_override).toBe("off");

    // Update dates + admin note
    const dt = await updateMadrasaSubscriptionDates(
      {
        actor: ACTOR,
        madrasaId: "madrasa-1",
        graceEndsDate: "2026-03-01",
        billingCycle: "yearly",
      },
      deps
    );
    expect(dt.ok).toBe(true);
    expect(dt.subscription?.billing_cycle).toBe("yearly");

    const noteRes = await updateMadrasaSubscriptionAdminNote(
      { actor: ACTOR, madrasaId: "madrasa-1", adminNote: "VIP মাদরাসা" },
      deps
    );
    expect(noteRes.ok).toBe(true);
    expect(noteRes.subscription?.admin_note).toBe("VIP মাদরাসা");

    // Plan CRUD: create, update (with slug propagation), toggle
    const createdPlan = await createSubscriptionPlan(
      {
        actor: ACTOR,
        input: {
          slug: "special-qawmi",
          name_bn: "বিশেষ",
          name_en: "Special",
          student_limit: 500,
          allowed_modules: ["students", "fees"],
          is_active: true,
        },
      },
      deps
    );
    expect(createdPlan.ok).toBe(true);
    expect(createdPlan.plan?.slug).toBe("special-qawmi");

    const updatedPlan = await updateSubscriptionPlan(
      {
        actor: ACTOR,
        planId: "plan-multi",
        input: {
          slug: "enterprise",
          name_bn: "এন্টারপ্রাইজ",
          name_en: "Enterprise",
          student_limit: null,
          is_active: true,
        },
      },
      deps
    );
    expect(updatedPlan.ok).toBe(true);
    // Subscriber's madrasas.subscription_plan synced to new slug
    expect(state.madrasas.find((m) => m.id === "madrasa-1")?.subscription_plan).toBe("enterprise");

    const toggled = await toggleSubscriptionPlanActive(
      { actor: ACTOR, planId: createdPlan.plan!.id, isActive: false },
      deps
    );
    expect(toggled.ok).toBe(true);
    expect(toggled.plan?.is_active).toBe(false);

    // Global settings update (kill switch off)
    const setRes = await updateSubscriptionPlatformSettings(
      {
        actor: ACTOR,
        settings: { enforcementEnabled: false, trialDaysDefault: 45, reminderDays: [7, 1, 0] },
      },
      deps
    );
    expect(setRes.ok).toBe(true);
    expect(setRes.settings?.enforcementEnabled).toBe(false);
    expect(setRes.settings?.trialDaysDefault).toBe(45);

    // List & Detail loaders work end-to-end and count only non-deleted students
    const listRes = await getPlatformSubscriptionsList({ now: deps.now }, db);
    expect(listRes.schemaReady).toBe(true);
    expect(listRes.rows).toHaveLength(2);
    const m1Row = listRes.rows.find((r) => r.madrasa_id === "madrasa-1");
    expect(m1Row?.student_count).toBe(2); // st-3 is soft-deleted
    expect(m1Row?.slug).toBe("jamia-dhaka");

    const filteredList = await getPlatformSubscriptionsList(
      { status: "suspended", now: deps.now },
      db
    );
    expect(filteredList.rows).toHaveLength(1);
    expect(filteredList.rows[0]?.madrasa_id).toBe("madrasa-1");

    const detailRes = await getPlatformMadrasaSubscriptionDetail("madrasa-1", db);
    expect(detailRes.schemaReady).toBe(true);
    expect(detailRes.studentCount).toBe(2);
    expect(detailRes.websiteSlug).toBe("jamia-dhaka");
    expect(detailRes.events.length).toBeGreaterThanOrEqual(6);

    // Every single mutation wrote a platform module audit log
    expect(audits.length).toBeGreaterThanOrEqual(10);
    expect(audits.every((a) => a.module === "platform")).toBe(true);
  });
});

// ============================================================================
// 5. Security & Batch 29A Scope Boundary Checks
// ============================================================================

describe("FOLLOWUP172 Batch 29A — security & scope boundaries", () => {
  it("gates every platform subscription server action with requirePlatformAdmin and neutral 404", () => {
    const actionsPath = path.join(REPO_ROOT, "app/actions/platform-subscriptions.ts");
    const src = fs.readFileSync(actionsPath, "utf8");
    const exportedFns = src.match(/export async function \w+/g) || [];
    expect(exportedFns.length).toBeGreaterThanOrEqual(12);

    const authChecks = src.match(/await requirePlatformAdmin\(\)/g) || [];
    expect(authChecks.length).toBe(exportedFns.length);

    const notFoundReturns = src.match(/status:\s*404,\s*error:\s*"Not found"/g) || [];
    expect(notFoundReturns.length).toBe(exportedFns.length);
  });

  it("ensures no client component in app/platform imports from lib/subscription-server", () => {
    const clientFiles = [
      "app/platform/madrasas/[id]/PlatformSubscriptionPanel.tsx",
      "app/platform/plans/PlatformPlansClient.tsx",
      "app/platform/subscriptions/PlatformGlobalSettingsPanel.tsx",
      "app/platform/madrasas/new/PlatformCreateMadrasaForm.tsx",
      "app/platform/applications/PlatformApplicationsClient.tsx",
    ];
    for (const rel of clientFiles) {
      const content = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(content).not.toContain("subscription-server");
    }
  });

  it("does not wire enforcement into writeGuard, mobile-api, or dashboard layout in Batch 29A", () => {
    const writeGuardSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/action-authorization.ts"), "utf8");
    const mobileApiSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/mobile-api.ts"), "utf8");
    const dashLayoutSrc = fs.readFileSync(path.join(REPO_ROOT, "app/dashboard/layout.tsx"), "utf8");

    expect(writeGuardSrc).not.toContain("getEffectiveSubscriptionForMadrasa");
    expect(mobileApiSrc).not.toContain("getEffectiveSubscriptionForMadrasa");
    expect(dashLayoutSrc).not.toContain("getEffectiveSubscriptionForMadrasa");
  });
});
