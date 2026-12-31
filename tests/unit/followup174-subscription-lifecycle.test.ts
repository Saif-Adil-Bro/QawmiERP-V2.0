import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildPlatformSubscriptionsCsv,
  buildSubscriptionReminderDedupKey,
  buildSubscriptionReminderMessageBn,
  computeEffectiveSubscription,
  DEFAULT_SUBSCRIPTION_SETTINGS,
  endOfDhakaDayIso,
  hasReminderAlreadySent,
  isSubscriptionLifecycleDailyDue,
  PLATFORM_SETTING_KEYS,
  resolveSubscriptionReminderChannels,
  resolveSubscriptionReminderDue,
  SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY,
  SUBSCRIPTION_REMINDER_EVENT_NAME,
  type MadrasaSubscriptionRecord,
  type PlatformSubscriptionListRow,
  type SubscriptionPlanRecord,
} from "@/lib/subscription";
import { isConfidentialOrOtpEvent } from "@/lib/notifications/policy";
import {
  bulkExtendMadrasaTrials,
  bulkSendSubscriptionReminders,
  runSubscriptionLifecycleJob,
  sendSubscriptionReminderNow,
} from "@/lib/subscription-server";
import type { PlatformAdminActor } from "@/lib/platform-admin";
import type { AuditEventInput } from "@/lib/audit-log";

const REPO_ROOT = path.resolve(__dirname, "../..");

const PLATFORM_ACTOR: PlatformAdminActor = {
  userId: "pa-1",
  email: "director@qawmierp.shop",
  fullName: "প্ল্যাটফর্ম পরিচালক",
  madrasaId: "m-1",
};

function makePlan(overrides: Partial<SubscriptionPlanRecord> = {}): SubscriptionPlanRecord {
  return {
    id: "plan-mid",
    slug: "majhari",
    name_bn: "মাঝারি জামিয়া",
    name_en: "Medium Jamia",
    description_bn: null,
    student_limit: 1000,
    teacher_limit: null,
    branch_limit: 1,
    allowed_modules: null,
    price_monthly: 2500,
    price_yearly: 25000,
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
    madrasa_id: "m-1",
    plan_id: "plan-mid",
    status: "trial",
    trial_started_at: "2026-12-01T00:00:00.000+06:00",
    trial_ends_at: endOfDhakaDayIso("2027-01-07"),
    current_period_start: null,
    current_period_end: null,
    grace_ends_at: endOfDhakaDayIso("2027-01-14"),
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
    status_changed_at: "2026-12-01T00:00:00.000+06:00",
    status_changed_by: null,
    ...overrides,
  };
}

interface FakeLifecycleDbState {
  platformSettings: Array<{ key: string; value: unknown }>;
  subscriptions: MadrasaSubscriptionRecord[];
  plans: SubscriptionPlanRecord[];
  madrasas: Array<{
    id: string;
    name: string;
    phone?: string | null;
    email?: string | null;
    platform_status?: string;
    subscription_plan?: string;
  }>;
  users: Array<{
    id: string;
    madrasa_id: string;
    full_name: string | null;
    email: string | null;
    phone?: string | null;
    role: string;
  }>;
  events: Array<{
    id: string;
    madrasa_id: string;
    event_type: string;
    old_value?: any;
    new_value?: any;
    actor_id?: string | null;
    actor_email?: string | null;
    note?: string | null;
    metadata?: Record<string, any> | null;
    created_at: string;
  }>;
  madrasaSettings: Array<{
    madrasa_id: string;
    namespace: string;
    setting_key: string;
    setting_value: unknown;
  }>;
  queryCounts: Record<string, number>;
  failSchemaMissing?: boolean;
  failSubscriptionUpdateForId?: string;
}

function createFakeLifecycleDb(init: Partial<FakeLifecycleDbState> = {}) {
  const state: FakeLifecycleDbState = {
    platformSettings: init.platformSettings || [
      { key: PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED, value: true },
      { key: PLATFORM_SETTING_KEYS.REMINDER_DAYS, value: [7, 3, 1, 0] },
      { key: PLATFORM_SETTING_KEYS.GRACE_DAYS_DEFAULT, value: 7 },
      { key: PLATFORM_SETTING_KEYS.WHATSAPP_NUMBER, value: "01600989555" },
      { key: PLATFORM_SETTING_KEYS.CONTACT_HOURS_BN, value: "সকাল ৯টা – রাত ৯টা" },
      { key: PLATFORM_SETTING_KEYS.REMINDER_ENABLE_WHATSAPP, value: false },
      { key: PLATFORM_SETTING_KEYS.REMINDER_ENABLE_SMS, value: false },
    ],
    subscriptions: init.subscriptions ? init.subscriptions.map((s) => ({ ...s })) : [],
    plans: init.plans ? init.plans.map((p) => ({ ...p })) : [makePlan()],
    madrasas: init.madrasas ? init.madrasas.map((m) => ({ ...m })) : [],
    users: init.users ? init.users.map((u) => ({ ...u })) : [],
    events: init.events ? init.events.map((e) => ({ ...e })) : [],
    madrasaSettings: init.madrasaSettings ? init.madrasaSettings.map((ms) => ({ ...ms })) : [],
    queryCounts: {},
    failSchemaMissing: init.failSchemaMissing,
    failSubscriptionUpdateForId: init.failSubscriptionUpdateForId,
  };

  function matchesFilters(row: Record<string, any>, filters: Array<{ op: string; col: string; val: any }>) {
    for (const f of filters) {
      if (f.op === "eq") {
        if (row[f.col] !== f.val) return false;
      } else if (f.op === "in") {
        if (!Array.isArray(f.val) || !f.val.includes(row[f.col])) return false;
      } else if (f.op === "gte") {
        if (String(row[f.col] || "") < String(f.val || "")) return false;
      }
    }
    return true;
  }

  function getTableRows(table: string): any[] {
    switch (table) {
      case "platform_settings":
        return state.platformSettings;
      case "madrasa_subscriptions":
        return state.subscriptions;
      case "subscription_plans":
        return state.plans;
      case "madrasas":
        return state.madrasas;
      case "users":
        return state.users;
      case "subscription_events":
        return state.events;
      case "madrasa_settings":
        return state.madrasaSettings;
      default:
        return [];
    }
  }

  const db = {
    from: (table: string) => {
      state.queryCounts[table] = (state.queryCounts[table] || 0) + 1;
      const filters: Array<{ op: string; col: string; val: any }> = [];
      let mode: "select" | "insert" | "update" | "upsert" = "select";
      let writePayload: any = null;
      let wantSingle = false;
      let wantMaybeSingle = false;

      const execute = async () => {
        if (
          state.failSchemaMissing &&
          (table === "platform_settings" || table === "madrasa_subscriptions")
        ) {
          return {
            data: null,
            error: {
              code: "42P01",
              message: `relation "public.${table}" does not exist`,
            },
          };
        }

        if (mode === "insert") {
          const items = Array.isArray(writePayload) ? writePayload : [writePayload];
          const inserted: any[] = [];
          for (const item of items) {
            const row = {
              id: item.id || `${table}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              created_at: item.created_at || new Date().toISOString(),
              ...item,
            };
            getTableRows(table).push(row);
            inserted.push(row);
          }
          return { data: wantSingle || wantMaybeSingle ? inserted[0] || null : inserted, error: null };
        }

        if (mode === "upsert") {
          const items = Array.isArray(writePayload) ? writePayload : [writePayload];
          for (const item of items) {
            if (table === "platform_settings") {
              const idx = state.platformSettings.findIndex((r) => r.key === item.key);
              if (idx >= 0) state.platformSettings[idx] = { key: item.key, value: item.value };
              else state.platformSettings.push({ key: item.key, value: item.value });
            }
          }
          return { data: items, error: null };
        }

        if (mode === "update") {
          const rows = getTableRows(table).filter((r) => matchesFilters(r, filters));
          if (
            table === "madrasa_subscriptions" &&
            state.failSubscriptionUpdateForId &&
            rows.some((r) => r.id === state.failSubscriptionUpdateForId)
          ) {
            return { data: null, error: { message: "Simulated subscription update failure" } };
          }
          for (const r of rows) {
            Object.assign(r, writePayload);
          }
          return { data: wantSingle || wantMaybeSingle ? rows[0] || null : rows, error: null };
        }

        const matched = getTableRows(table).filter((r) => matchesFilters(r, filters));
        if (wantSingle) {
          return matched[0]
            ? { data: matched[0], error: null }
            : { data: null, error: { message: "Not found" } };
        }
        if (wantMaybeSingle) {
          return { data: matched[0] || null, error: null };
        }
        return { data: matched, error: null };
      };

      const builder: any = {
        select: () => builder,
        eq: (col: string, val: any) => {
          filters.push({ op: "eq", col, val });
          return builder;
        },
        in: (col: string, val: any) => {
          filters.push({ op: "in", col, val });
          return builder;
        },
        gte: (col: string, val: any) => {
          filters.push({ op: "gte", col, val });
          return builder;
        },
        limit: () => builder,
        order: () => builder,
        insert: (payload: any) => {
          mode = "insert";
          writePayload = payload;
          return builder;
        },
        update: (payload: any) => {
          mode = "update";
          writePayload = payload;
          return builder;
        },
        upsert: (payload: any) => {
          mode = "upsert";
          writePayload = payload;
          return builder;
        },
        single: () => {
          wantSingle = true;
          return execute();
        },
        maybeSingle: () => {
          wantMaybeSingle = true;
          return execute();
        },
        then: (resolve: any, reject: any) => execute().then(resolve, reject),
      };
      return builder;
    },
  };

  return { db, state };
}

// ============================================================================
// 1. Pure Reminder Due Calculation, Dhaka Schedule Gate, Template & Channels
// ============================================================================

describe("Batch 29C — Reminder due calculation (Asia/Dhaka) & 09:00 daily gate", () => {
  it("matches reminder_days [7, 3, 1, 0] strictly by Asia/Dhaka calendar day boundaries", () => {
    const sub = makeSub({
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-10"),
    });
    const plan = makePlan();

    // 7 days before: 2027-01-03 00:05+06:00 (still 2027-01-02 UTC!)
    const day7 = resolveSubscriptionReminderDue(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2027-01-03T00:05:00+06:00")
    );
    expect(day7.due).toBe(true);
    expect(day7.daysLeft).toBe(7);
    expect(day7.endsAtDate).toBe("2027-01-10");

    // 6 days before -> NOT in [7, 3, 1, 0]
    const day6 = resolveSubscriptionReminderDue(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2027-01-04T09:00:00+06:00")
    );
    expect(day6.due).toBe(false);
    expect(day6.daysLeft).toBe(6);

    // 3 days before -> due
    expect(
      resolveSubscriptionReminderDue(
        sub,
        plan,
        DEFAULT_SUBSCRIPTION_SETTINGS,
        new Date("2027-01-07T09:00:00+06:00")
      ).due
    ).toBe(true);

    // 0 days left (Dhaka expiry day itself until 23:59+06:00) -> due
    const day0 = resolveSubscriptionReminderDue(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2027-01-10T23:30:00+06:00")
    );
    expect(day0.due).toBe(true);
    expect(day0.daysLeft).toBe(0);

    // Past expiry (-1 day) -> NOT a pre-expiry reminder (housekeeping handles it)
    const dayPast = resolveSubscriptionReminderDue(
      sub,
      plan,
      DEFAULT_SUBSCRIPTION_SETTINGS,
      new Date("2027-01-11T00:05:00+06:00")
    );
    expect(dayPast.due).toBe(false);
    expect(dayPast.daysLeft).toBe(-1);

    // Free, lifetime, suspended, override=off, kill switch off -> never due
    expect(
      resolveSubscriptionReminderDue(
        makeSub({ status: "lifetime" }),
        plan,
        DEFAULT_SUBSCRIPTION_SETTINGS,
        new Date("2027-01-03T09:00:00+06:00")
      ).due
    ).toBe(false);
    expect(
      resolveSubscriptionReminderDue(
        makeSub({ status: "trial", trial_ends_at: endOfDhakaDayIso("2027-01-10"), enforcement_override: "off" }),
        plan,
        DEFAULT_SUBSCRIPTION_SETTINGS,
        new Date("2027-01-03T09:00:00+06:00")
      ).due
    ).toBe(false);
    expect(
      resolveSubscriptionReminderDue(
        sub,
        plan,
        { ...DEFAULT_SUBSCRIPTION_SETTINGS, enforcementEnabled: false },
        new Date("2027-01-03T09:00:00+06:00")
      ).due
    ).toBe(false);
  });

  it("enforces daily 09:00 AM Asia/Dhaka schedule window and skips already-completed runs today", () => {
    // 08:59 AM Dhaka -> NOT due
    expect(isSubscriptionLifecycleDailyDue(new Date("2027-01-03T08:59:00+06:00"), null)).toBe(false);
    // 09:00 AM Dhaka -> due
    expect(isSubscriptionLifecycleDailyDue(new Date("2027-01-03T09:00:00+06:00"), null)).toBe(true);
    // Already cleanly ran at 09:02 AM Dhaka today -> NOT due at 09:10 AM or 21:00 PM
    const ranToday = new Date("2027-01-03T09:02:00+06:00").toISOString();
    expect(isSubscriptionLifecycleDailyDue(new Date("2027-01-03T09:10:00+06:00"), ranToday)).toBe(false);
    expect(isSubscriptionLifecycleDailyDue(new Date("2027-01-03T21:00:00+06:00"), ranToday)).toBe(false);
    // Next morning before 09:00 AM -> NOT due; at 09:00 AM -> due again
    expect(isSubscriptionLifecycleDailyDue(new Date("2027-01-04T08:45:00+06:00"), ranToday)).toBe(false);
    expect(isSubscriptionLifecycleDailyDue(new Date("2027-01-04T09:00:00+06:00"), ranToday)).toBe(true);
  });

  it("builds Bengali reminder without monetary amounts and keeps paid WhatsApp/SMS OFF by default", () => {
    const msg = buildSubscriptionReminderMessageBn({
      madrasaName: "জামিয়া ইসলামিয়া ঢাকা",
      status: "trial",
      endsAt: endOfDhakaDayIso("2027-01-10"),
      daysLeft: 3,
      whatsappNumber: "01600989555",
      contactHoursBn: "সকাল ৯টা – রাত ৯টা",
    });

    expect(msg.subject).toContain("জামিয়া ইসলামিয়া ঢাকা");
    expect(msg.body).toContain("জামিয়া ইসলামিয়া ঢাকা");
    expect(msg.body).toContain("৩ দিন বাকি");
    expect(msg.body).toContain("01600989555");
    // Must NEVER leak Taka/amount details (Telegram safety rule)
    expect(msg.body).not.toMatch(/৳|টাকা|2500|২,৫০০|BDT/i);
    expect(isConfidentialOrOtpEvent(SUBSCRIPTION_REMINDER_EVENT_NAME)).toBe(false);

    // Default channel resolution: excludes whatsapp & sms, keeps push/telegram/email + in_app
    const defaultResolved = resolveSubscriptionReminderChannels(
      ["push", "telegram", "whatsapp", "sms", "email", "in_app"],
      { reminderEnableWhatsapp: false, reminderEnableSms: false }
    );
    expect(defaultResolved.inApp).toBe(true);
    expect(defaultResolved.externalChannels).toEqual(["push", "telegram", "email"]);

    // When platform settings explicitly enable whatsapp & sms -> included in chain order
    const paidEnabled = resolveSubscriptionReminderChannels(
      ["push", "telegram", "whatsapp", "sms", "email", "in_app"],
      { reminderEnableWhatsapp: true, reminderEnableSms: true }
    );
    expect(paidEnabled.externalChannels).toEqual(["push", "telegram", "whatsapp", "sms", "email"]);
  });
});

// ============================================================================
// 2. Lifecycle Job Execution: Dedup, Failure Retry, Housekeeping, Kill Switch
// ============================================================================

describe("Batch 29C — runSubscriptionLifecycleJob end-to-end", () => {
  it("sends reminder once to admin roles only, deduplicates on second tick, and uses batched queries (no N+1)", async () => {
    const now = new Date("2027-01-03T09:05:00+06:00");
    const sub1 = makeSub({
      id: "sub-1",
      madrasa_id: "m-1",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-10"), // exactly 7 days left -> due!
      grace_ends_at: endOfDhakaDayIso("2027-01-17"),
    });
    const sub2 = makeSub({
      id: "sub-2",
      madrasa_id: "m-2",
      status: "paid",
      current_period_end: endOfDhakaDayIso("2027-01-03"), // 0 days left -> due!
      grace_ends_at: endOfDhakaDayIso("2027-01-10"),
    });
    const { db, state } = createFakeLifecycleDb({
      subscriptions: [sub1, sub2],
      madrasas: [
        { id: "m-1", name: "জামিয়া নূরিয়া", phone: "01711000001", platform_status: "active" },
        { id: "m-2", name: "মাদরাসা হিদায়া", phone: "01711000002", platform_status: "active" },
      ],
      users: [
        { id: "u-m1-muhtamim", madrasa_id: "m-1", full_name: "মুহতামিম", email: "m@m1.test", role: "muhtamim" },
        { id: "u-m1-teacher", madrasa_id: "m-1", full_name: "শিক্ষক", email: "t@m1.test", role: "teacher" },
        { id: "u-m2-admin", madrasa_id: "m-2", full_name: "অ্যাডমিন", email: "a@m2.test", role: "super_admin" },
      ],
    });

    const dispatchMock = vi.fn(async (_event: string, payload: any) => ({
      ok: true,
      status: "SENT" as const,
      deliveredChannel: payload.channels?.[0] || "in_app",
      attemptedChannels: [],
      renderedBody: payload.body || "",
    }));

    const res1 = await runSubscriptionLifecycleJob({ now }, { dbClient: db, dispatchNotificationFn: dispatchMock });
    expect(res1.ok).toBe(true);
    expect(res1.skipped).toBe(false);
    expect(res1.remindersDue).toBe(2);
    expect(res1.remindersSent).toBe(2);
    expect(res1.remindersDeduped).toBe(0);
    expect(res1.remindersFailed).toBe(0);

    // Teacher was NEVER notified; only muhtamim & super_admin received reminders
    const notifiedUserIds = new Set(dispatchMock.mock.calls.map((c) => c[1].recipientUserId));
    expect(notifiedUserIds.has("u-m1-muhtamim")).toBe(true);
    expect(notifiedUserIds.has("u-m2-admin")).toBe(true);
    expect(notifiedUserIds.has("u-m1-teacher")).toBe(false);

    // Default channels exclude whatsapp & sms
    for (const [, payload] of dispatchMock.mock.calls) {
      expect(payload.channels).not.toContain("whatsapp");
      expect(payload.channels).not.toContain("sms");
      expect(payload.body).not.toMatch(/৳|2500/);
    }

    // Batched query discipline: 1 read on subscriptions, 1 read on users, 1 read on plans (NO per-tenant loop reads!)
    expect(state.queryCounts.madrasa_subscriptions).toBe(1);
    expect(state.queryCounts.users).toBe(1);
    expect(state.queryCounts.subscription_plans).toBe(1);
    expect(state.queryCounts.madrasas).toBe(1);

    // Dedup events persisted with exact keys
    expect(hasReminderAlreadySent(state.events, "m-1", "2027-01-10", 7)).toBe(true);
    expect(hasReminderAlreadySent(state.events, "m-2", "2027-01-03", 0)).toBe(true);
    expect(state.events[0].metadata?.dedup_key).toBe(buildSubscriptionReminderDedupKey("2027-01-10", 7));

    // Subsequent tick same day (non-forced) skips via daily cursor with only 1 platform_settings read
    const dispatchCallsBefore = dispatchMock.mock.calls.length;
    const resSameDay = await runSubscriptionLifecycleJob(
      { now: new Date("2027-01-03T14:00:00+06:00") },
      { dbClient: db, dispatchNotificationFn: dispatchMock }
    );
    expect(resSameDay.skipped).toBe(true);
    expect(resSameDay.reason).toBe("NOT_DUE");
    expect(dispatchMock.mock.calls.length).toBe(dispatchCallsBefore);

    // Even when forced on same day, dedup blocks re-sending!
    const resForced = await runSubscriptionLifecycleJob(
      { now, force: true },
      { dbClient: db, dispatchNotificationFn: dispatchMock }
    );
    expect(resForced.remindersDue).toBe(2);
    expect(resForced.remindersSent).toBe(0);
    expect(resForced.remindersDeduped).toBe(2);
    expect(dispatchMock.mock.calls.length).toBe(dispatchCallsBefore);
  });

  it("does NOT write dedup event or lock daily cursor when dispatch fails, allowing retry on next tick", async () => {
    const now = new Date("2027-01-03T09:05:00+06:00");
    const sub = makeSub({
      id: "sub-fail",
      madrasa_id: "m-fail",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-04"), // 1 day left -> due
    });
    const { db, state } = createFakeLifecycleDb({
      subscriptions: [sub],
      madrasas: [{ id: "m-fail", name: "জামিয়া ফয়জিয়া", platform_status: "active" }],
      users: [{ id: "u-1", madrasa_id: "m-fail", full_name: "অ্যাডমিন", email: "a@f.test", role: "admin" }],
    });

    const failingDispatch = vi.fn(async () => ({
      ok: false,
      status: "FAILED" as const,
      attemptedChannels: [],
      renderedBody: "",
      error: "Provider outage",
    }));

    // Tick 1: delivery fails -> NO reminder_sent event written, NO daily cursor lock
    const resFail = await runSubscriptionLifecycleJob(
      { now },
      { dbClient: db, dispatchNotificationFn: failingDispatch }
    );
    expect(resFail.ok).toBe(false);
    expect(resFail.remindersSent).toBe(0);
    expect(resFail.remindersFailed).toBe(1);
    expect(state.events.filter((e) => e.event_type === "reminder_sent")).toHaveLength(0);
    expect(
      state.platformSettings.find((s) => s.key === SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY)
    ).toBeUndefined();

    // Tick 2 (10 minutes later, NOT forced!): automatically retries and succeeds!
    const okDispatch = vi.fn(async (_ev: string, p: any) => ({
      ok: true,
      status: "SENT" as const,
      deliveredChannel: p.channels?.[0] || "in_app",
      attemptedChannels: [],
      renderedBody: p.body || "",
    }));
    const resRetry = await runSubscriptionLifecycleJob(
      { now: new Date("2027-01-03T09:15:00+06:00") },
      { dbClient: db, dispatchNotificationFn: okDispatch }
    );
    expect(resRetry.ok).toBe(true);
    expect(resRetry.skipped).toBe(false);
    expect(resRetry.remindersSent).toBe(1);
    expect(state.events.filter((e) => e.event_type === "reminder_sent")).toHaveLength(1);
    expect(
      state.platformSettings.find((s) => s.key === SUBSCRIPTION_LIFECYCLE_LAST_RUN_KEY)?.value
    ).toBeTruthy();
  });

  it("performs housekeeping: marks expired trial/paid as unpaid, logs grace_started and read_only_started idempotently", async () => {
    const now = new Date("2027-01-12T09:05:00+06:00");
    // m-grace: trial ended 2027-01-10 -> now in grace until 2027-01-17
    const subInGrace = makeSub({
      id: "sub-grace",
      madrasa_id: "m-grace",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-10"),
      grace_ends_at: endOfDhakaDayIso("2027-01-17"),
    });
    // m-ro: paid ended 2027-01-01, grace ended 2027-01-08 -> past grace (read_only)
    const subPastGrace = makeSub({
      id: "sub-ro",
      madrasa_id: "m-ro",
      status: "paid",
      trial_ends_at: null,
      current_period_end: endOfDhakaDayIso("2027-01-01"),
      grace_ends_at: endOfDhakaDayIso("2027-01-08"),
    });
    // m-unpaid-ended: already unpaid, grace ended 2027-01-11 -> should log read_only_started once
    const subUnpaidGraceEnded = makeSub({
      id: "sub-unpaid-ended",
      madrasa_id: "m-unpaid-ended",
      status: "unpaid",
      trial_ends_at: endOfDhakaDayIso("2027-01-04"),
      grace_ends_at: endOfDhakaDayIso("2027-01-11"),
    });

    const { db, state } = createFakeLifecycleDb({
      subscriptions: [subInGrace, subPastGrace, subUnpaidGraceEnded],
      madrasas: [
        { id: "m-grace", name: "মাদরাসা গ্রেস", platform_status: "active" },
        { id: "m-ro", name: "মাদরাসা রিড-অনলি", platform_status: "active" },
        { id: "m-unpaid-ended", name: "মাদরাসা গ্রেস শেষ", platform_status: "active" },
      ],
    });

    const res = await runSubscriptionLifecycleJob({ now }, { dbClient: db });
    expect(res.ok).toBe(true);
    // sub-grace stays in grace (NOT prematurely flipped to unpaid!); sub-ro is past grace -> marked unpaid
    expect(res.statusMarkedUnpaid).toBe(1);
    expect(res.graceStartedEvents).toBe(1);
    expect(res.graceEndedEvents).toBe(2);

    // Grace-window madrasa stays 'trial' with full access during grace; past-grace madrasa becomes 'unpaid'
    expect(state.subscriptions.find((s) => s.id === "sub-grace")?.status).toBe("trial");
    expect(
      computeEffectiveSubscription(
        state.subscriptions.find((s) => s.id === "sub-grace")!,
        makePlan(),
        DEFAULT_SUBSCRIPTION_SETTINGS,
        now
      ).phase
    ).toBe("grace");
    expect(state.subscriptions.find((s) => s.id === "sub-ro")?.status).toBe("unpaid");

    // Events recorded
    expect(state.events.some((e) => e.madrasa_id === "m-grace" && e.event_type === "grace_started")).toBe(true);
    expect(state.events.some((e) => e.madrasa_id === "m-ro" && e.event_type === "expired")).toBe(true);
    expect(state.events.some((e) => e.madrasa_id === "m-ro" && e.event_type === "read_only_started")).toBe(true);
    expect(
      state.events.some((e) => e.madrasa_id === "m-unpaid-ended" && e.event_type === "read_only_started")
    ).toBe(true);

    // Re-running with force: true does NOT duplicate grace_started, read_only_started, or expired events
    const eventCountBefore = state.events.length;
    const resAgain = await runSubscriptionLifecycleJob({ now, force: true }, { dbClient: db });
    expect(resAgain.statusMarkedUnpaid).toBe(0);
    expect(resAgain.graceStartedEvents).toBe(0);
    expect(resAgain.graceEndedEvents).toBe(0);
    expect(state.events.length).toBe(eventCountBefore);
  });

  it("sends NOTHING and makes ZERO mutations when global kill switch is OFF or DISABLE_IN_APP_SCHEDULER=true", async () => {
    const now = new Date("2027-01-03T09:05:00+06:00");
    const subDue = makeSub({
      id: "sub-due",
      madrasa_id: "m-1",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-03"), // 0 days left -> would be due
    });
    const subExpired = makeSub({
      id: "sub-exp",
      madrasa_id: "m-2",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2026-12-20"),
      grace_ends_at: endOfDhakaDayIso("2026-12-27"), // past grace -> would be marked unpaid
    });

    const { db, state } = createFakeLifecycleDb({
      platformSettings: [
        { key: PLATFORM_SETTING_KEYS.ENFORCEMENT_ENABLED, value: false },
        { key: PLATFORM_SETTING_KEYS.REMINDER_DAYS, value: [7, 3, 1, 0] },
      ],
      subscriptions: [subDue, subExpired],
      madrasas: [
        { id: "m-1", name: "মাদরাসা ১", platform_status: "active" },
        { id: "m-2", name: "মাদরাসা ২", platform_status: "active" },
      ],
      users: [{ id: "u-1", madrasa_id: "m-1", full_name: "অ্যাডমিন", email: "a@1.test", role: "admin" }],
    });

    const dispatchMock = vi.fn();
    const resKillOff = await runSubscriptionLifecycleJob(
      { now, force: true },
      { dbClient: db, dispatchNotificationFn: dispatchMock }
    );
    expect(resKillOff.ok).toBe(true);
    expect(resKillOff.skipped).toBe(true);
    expect(resKillOff.reason).toBe("ENFORCEMENT_DISABLED");
    expect(resKillOff.remindersSent).toBe(0);
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(state.subscriptions.find((s) => s.id === "sub-exp")?.status).toBe("trial");
    expect(state.events).toHaveLength(0);

    // DISABLE_IN_APP_SCHEDULER=true -> skips immediately with ZERO DB queries
    const { db: db2, state: state2 } = createFakeLifecycleDb({ subscriptions: [subDue] });
    const resDisabled = await runSubscriptionLifecycleJob(
      { now, force: true },
      { dbClient: db2, dispatchNotificationFn: dispatchMock, env: { DISABLE_IN_APP_SCHEDULER: "true" } }
    );
    expect(resDisabled.ok).toBe(true);
    expect(resDisabled.skipped).toBe(true);
    expect(resDisabled.reason).toBe("DISABLE_IN_APP_SCHEDULER");
    expect(Object.keys(state2.queryCounts)).toHaveLength(0);
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("stays strictly fail-soft when schema is missing or housekeeping update fails", async () => {
    const now = new Date("2027-01-12T09:05:00+06:00");
    const { db: missingDb } = createFakeLifecycleDb({ failSchemaMissing: true });
    const missingRes = await runSubscriptionLifecycleJob({ now }, { dbClient: missingDb });
    expect(missingRes.ok).toBe(true);
    expect(missingRes.skipped).toBe(true);
    expect(missingRes.reason).toBe("SCHEMA_NOT_READY");

    // Partial failure on one past-grace madrasa does not stop other madrasa
    const sub1 = makeSub({
      id: "sub-err",
      madrasa_id: "m-err",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-01"),
      grace_ends_at: endOfDhakaDayIso("2027-01-08"),
    });
    const sub2 = makeSub({
      id: "sub-ok",
      madrasa_id: "m-ok",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-01"),
      grace_ends_at: endOfDhakaDayIso("2027-01-08"),
    });
    const { db: partialDb, state: partialState } = createFakeLifecycleDb({
      subscriptions: [sub1, sub2],
      madrasas: [
        { id: "m-err", name: "ত্রুটি মাদরাসা", platform_status: "active" },
        { id: "m-ok", name: "সফল মাদরাসা", platform_status: "active" },
      ],
      failSubscriptionUpdateForId: "sub-err",
    });

    const partialRes = await runSubscriptionLifecycleJob({ now }, { dbClient: partialDb });
    expect(partialRes.ok).toBe(false);
    expect(partialRes.housekeepingFailed).toBe(1);
    expect(partialRes.statusMarkedUnpaid).toBe(1);
    expect(partialState.subscriptions.find((s) => s.id === "sub-ok")?.status).toBe("unpaid");
    // Effective computation still relies on dates regardless of stored status!
    const effErr = computeEffectiveSubscription(
      partialState.subscriptions.find((s) => s.id === "sub-err")!,
      makePlan(),
      DEFAULT_SUBSCRIPTION_SETTINGS,
      now
    );
    expect(effErr.access).toBe("read_only");
  });
});

// ============================================================================
// 3. Manual Reminder, Bulk Trial Extend, Bulk Reminder & CSV Export
// ============================================================================

describe("Batch 29C — Manual reminder, bulk actions (separate audit/event) & CSV export", () => {
  it("records separate subscription_events and audit entries for each madrasa in bulk trial extend and bulk reminder", async () => {
    const now = new Date("2027-01-03T10:00:00+06:00");
    const sub1 = makeSub({
      id: "sub-1",
      madrasa_id: "m-1",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-10"),
    });
    const sub2 = makeSub({
      id: "sub-2",
      madrasa_id: "m-2",
      status: "trial",
      trial_ends_at: endOfDhakaDayIso("2027-01-12"),
    });

    const { db, state } = createFakeLifecycleDb({
      subscriptions: [sub1, sub2],
      madrasas: [
        { id: "m-1", name: "জামিয়া ১", platform_status: "active" },
        { id: "m-2", name: "জামিয়া ২", platform_status: "active" },
      ],
      users: [
        { id: "u-1", madrasa_id: "m-1", full_name: "মুহতামিম ১", email: "a@1.test", role: "muhtamim" },
        { id: "u-2", madrasa_id: "m-2", full_name: "অ্যাডমিন ২", email: "a@2.test", role: "admin" },
      ],
    });

    const audits: AuditEventInput[] = [];
    const auditWriter = vi.fn(async (a: AuditEventInput) => {
      audits.push(a);
    });
    const dispatchMock = vi.fn(async (_ev: string, p: any) => ({
      ok: true,
      status: "SENT" as const,
      deliveredChannel: p.channels?.[0] || "in_app",
      attemptedChannels: [],
      renderedBody: p.body || "",
    }));

    // 1. Bulk trial extend (+7 days) on 2 madrasas
    const extRes = await bulkExtendMadrasaTrials(
      { actor: PLATFORM_ACTOR, madrasaIds: ["m-1", "m-2", "m-1"], addDays: 7, note: "রমজান বিশেষ ছাড়" },
      { dbClient: db, auditWriter, now }
    );
    expect(extRes.ok).toBe(true);
    expect(extRes.total).toBe(2); // deduped
    expect(extRes.succeeded).toBe(2);
    expect(extRes.failed).toBe(0);

    const trialEvents = state.events.filter((e) => e.event_type === "trial_extended");
    expect(trialEvents).toHaveLength(2);
    expect(trialEvents.map((e) => e.madrasa_id).sort()).toEqual(["m-1", "m-2"]);

    const trialAudits = audits.filter((a) => a.action === "PLATFORM_SUBSCRIPTION_TRIAL_EXTENDED");
    expect(trialAudits).toHaveLength(2);
    expect(trialAudits.map((a) => a.madrasaId).sort()).toEqual(["m-1", "m-2"]);

    // 2. Bulk reminder on 2 madrasas
    const remRes = await bulkSendSubscriptionReminders(
      { actor: PLATFORM_ACTOR, madrasaIds: ["m-1", "m-2"] },
      { dbClient: db, auditWriter, dispatchNotificationFn: dispatchMock, now }
    );
    expect(remRes.ok).toBe(true);
    expect(remRes.succeeded).toBe(2);
    const remEvents = state.events.filter((e) => e.event_type === "reminder_sent");
    expect(remEvents).toHaveLength(2);
    expect(remEvents.every((e) => e.metadata?.manual === true)).toBe(true);
    const remAudits = audits.filter((a) => a.action === "PLATFORM_SUBSCRIPTION_REMINDER_SENT");
    expect(remAudits).toHaveLength(2);
    expect(remAudits.map((a) => a.madrasaId).sort()).toEqual(["m-1", "m-2"]);

    // 3. Single manual reminder fails cleanly if no active admins exist (and writes NO event)
    const { db: noAdminDb, state: noAdminState } = createFakeLifecycleDb({
      subscriptions: [sub1],
      madrasas: [{ id: "m-1", name: "জামিয়া ১", platform_status: "active" }],
      users: [],
    });
    const noAdminRes = await sendSubscriptionReminderNow(
      { actor: PLATFORM_ACTOR, madrasaId: "m-1" },
      { dbClient: noAdminDb, auditWriter, dispatchNotificationFn: dispatchMock, now }
    );
    expect(noAdminRes.ok).toBe(false);
    expect(noAdminState.events).toHaveLength(0);
  });

  it("exports UTF-8 BOM CSV with safe escaping and verifies master-dispatcher wiring & client-bundle hygiene", () => {
    const sampleRow: PlatformSubscriptionListRow = {
      madrasa_id: "m-csv-1",
      madrasa_name: '=জামিয়া, "নূরিয়া"',
      slug: "jamia-nuria",
      contact_email: "admin@nuria.bd",
      platform_status: "active",
      student_count: 145,
      subscription: makeSub({ madrasa_id: "m-csv-1" }),
      plan: makePlan(),
      effective: computeEffectiveSubscription(
        makeSub({ madrasa_id: "m-csv-1" }),
        makePlan(),
        DEFAULT_SUBSCRIPTION_SETTINGS,
        new Date("2027-01-03T09:00:00+06:00")
      ),
      last_payment: {
        id: "pay-1",
        receipt_no: "SUB-2027-0001",
        amount: 2500,
        method: "bkash",
        paid_at: "2026-12-20T06:00:00.000Z",
      },
    };

    const csv = buildPlatformSubscriptionsCsv([sampleRow]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("মাদরাসার নাম");
    expect(csv).toContain(`"'=জামিয়া, ""নূরিয়া"""`);
    expect(csv).toContain("jamia-nuria");
    expect(csv).toContain("2500");

    // Verify master-dispatcher runs platform-level subscription_lifecycle before per-tenant rules
    const dispSrc = fs.readFileSync(
      path.join(REPO_ROOT, "lib/automation/master-dispatcher.ts"),
      "utf8"
    );
    const dispatchBody = dispSrc.slice(dispSrc.indexOf("export async function runMasterCronDispatch"));
    expect(dispatchBody).toContain("runSubscriptionLifecycleJob");
    expect(dispatchBody).toContain('process.env.DISABLE_IN_APP_SCHEDULER !== "true"');
    expect(dispatchBody.indexOf("runSubscriptionLifecycleJob")).toBeLessThan(
      dispatchBody.indexOf("loadAllMadrasaRules")
    );

    // Verify client components NEVER import server-only lib/subscription-server
    for (const rel of [
      "app/platform/subscriptions/PlatformSubscriptionsTableClient.tsx",
      "app/platform/subscriptions/PlatformGlobalSettingsPanel.tsx",
      "app/platform/madrasas/[id]/PlatformSubscriptionPanel.tsx",
    ]) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(src).not.toContain("subscription-server");
    }
  });
});
