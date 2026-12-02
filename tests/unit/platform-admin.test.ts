import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  SUSPENDED_ACCOUNT_MESSAGE_BN,
  isMadrasaSuspended,
  isPlatformSchemaMissingError,
  normalizePlatformStatus,
  parseBackupSummary,
  parseWebsiteSummary,
} from "@/lib/platform-admin";
import {
  checkPlatformAdminForUser,
  getPlatformMadrasaDetail,
  getPlatformMadrasasList,
  getPlatformOverviewData,
  isMadrasaSuspendedById,
  requirePlatformAdmin,
  setMadrasaPlatformStatus,
} from "@/lib/platform-admin-server";
import { resolvePublicWebsiteBySlug } from "@/lib/public-website-server";
import type { AuditEventInput } from "@/lib/audit-log";

// ---------------------------------------------------------------------------
// Minimal in-memory Supabase admin client fake supporting select/eq/order/
// limit/maybeSingle/update + simulated pre-migration missing columns.
// ---------------------------------------------------------------------------
type FixtureDbState = {
  users: Array<Record<string, any>>;
  madrasas: Array<Record<string, any>>;
  students: Array<Record<string, any>>;
  teachers: Array<Record<string, any>>;
  classes: Array<Record<string, any>>;
  branches: Array<Record<string, any>>;
  notices: Array<Record<string, any>>;
  madrasa_settings: Array<Record<string, any>>;
  simulateMissingPlatformColumns?: boolean;
};

function createFakeDb(state: FixtureDbState) {
  function queryTable(table: keyof FixtureDbState) {
    const filters: Array<(row: any) => boolean> = [];
    let selectedCols = "*";
    let limitCount: number | null = null;
    let pendingUpdate: Record<string, any> | null = null;

    const execute = async (singleMode: "many" | "maybeSingle") => {
      if (
        state.simulateMissingPlatformColumns &&
        (selectedCols.includes("is_platform_admin") ||
          selectedCols.includes("platform_status") ||
          (pendingUpdate && "platform_status" in pendingUpdate))
      ) {
        return {
          data: null,
          error: {
            code: "42703",
            message: `column does not exist (${selectedCols})`,
          },
        };
      }

      const tableRows = Array.isArray(state[table])
        ? (state[table] as Array<Record<string, any>>)
        : [];
      const matched = tableRows.filter((row) => filters.every((fn) => fn(row)));

      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        return { data: matched, error: null };
      }

      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (singleMode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
    };

    const builder: any = {
      select(cols = "*") {
        selectedCols = cols;
        return builder;
      },
      update(patch: Record<string, any>) {
        pendingUpdate = patch;
        return builder;
      },
      eq(col: string, val: any) {
        filters.push((row) => row[col] === val);
        return builder;
      },
      order() {
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      maybeSingle() {
        return execute("maybeSingle");
      },
      then(resolve: any, reject: any) {
        return execute("many").then(resolve, reject);
      },
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table as keyof FixtureDbState);
    },
    storage: {
      from() {
        return {
          getPublicUrl(p: string) {
            return { data: { publicUrl: `https://cdn.example.test/${p}` } };
          },
        };
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Mocks for testing `completeAppLogin` & `toggleMadrasaPlatformStatusAction`
// ---------------------------------------------------------------------------
const mockState = vi.hoisted(() => ({
  db: null as any,
  session: null as { user: { id: string; email?: string } } | null,
  registerUserSession: vi.fn().mockResolvedValue(undefined),
  loadServerPermissions: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => mockState.db),
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: vi.fn(async () => mockState.db),
  getWebAppSession: vi.fn(async () => mockState.session),
}));

vi.mock("@/lib/session-manager", () => ({
  registerUserSession: (...args: any[]) => mockState.registerUserSession(...args),
}));

vi.mock("@/lib/permissions-server", () => ({
  loadServerPermissions: (...args: any[]) =>
    mockState.loadServerPermissions(...args),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(
    async (madrasaId: string, namespace: string, settingKey: string) => {
      const db = mockState.db;
      if (!db) return null;
      const { data } = await db
        .from("madrasa_settings")
        .select("setting_value")
        .eq("madrasa_id", madrasaId)
        .eq("namespace", namespace)
        .eq("setting_key", settingKey)
        .maybeSingle();
      return data ? { value: data.setting_value } : null;
    }
  ),
  saveStructuredMadrasaSetting: vi.fn(async () => ({ ok: true })),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import { completeAppLogin } from "@/lib/app-login";
import { toggleMadrasaPlatformStatusAction } from "@/app/actions/platform";

function makeBaseFixture(): FixtureDbState {
  return {
    users: [
      {
        id: "user-platform-admin",
        email: "director@qawmierp.test",
        full_name: "Platform Director",
        role: "super_admin",
        madrasa_id: "madrasa-a",
        status: "ACTIVE",
        is_platform_admin: true,
      },
      {
        id: "user-super-admin-a",
        email: "muhtamim@madrasa-a.test",
        full_name: "Muhtamim A",
        role: "super_admin",
        madrasa_id: "madrasa-a",
        status: "ACTIVE",
        is_platform_admin: false,
      },
      {
        id: "user-teacher-a",
        email: "teacher@madrasa-a.test",
        full_name: "Ustad A",
        role: "teacher",
        madrasa_id: "madrasa-a",
        status: "ACTIVE",
        is_platform_admin: false,
      },
      {
        id: "user-admin-b",
        email: "admin@madrasa-b.test",
        full_name: "Admin B",
        role: "admin",
        madrasa_id: "madrasa-b",
        status: "ACTIVE",
        is_platform_admin: false,
      },
    ],
    madrasas: [
      {
        id: "madrasa-a",
        name: "জামিয়া আরাবিয়া আল-হেরা",
        address: "ঢাকা",
        phone: "01711000001",
        email: "info@alhera.test",
        logo_url: "",
        created_at: "2026-12-01T06:00:00.000Z",
        platform_status: "active",
      },
      {
        id: "madrasa-b",
        name: "দারুল উলুম মদিনাতুল উলুম",
        address: "চট্টগ্রাম",
        phone: "01811000002",
        email: "info@darul.test",
        logo_url: "",
        created_at: "2026-11-10T06:00:00.000Z",
        platform_status: "active",
      },
      {
        id: "madrasa-c",
        name: "মাদরাসায়ে নূরে মদিনা",
        address: "সিলেট",
        phone: "01911000003",
        email: "info@noor.test",
        logo_url: "",
        created_at: "2026-12-02T03:00:00.000Z",
        platform_status: "suspended",
      },
    ],
    students: [
      { id: "s1", madrasa_id: "madrasa-a" },
      { id: "s2", madrasa_id: "madrasa-a" },
      { id: "s3", madrasa_id: "madrasa-a" },
      { id: "s4", madrasa_id: "madrasa-b" },
      { id: "s5", madrasa_id: "madrasa-b" },
    ],
    teachers: [
      { id: "t1", madrasa_id: "madrasa-a", full_name: "মাওলানা করিম", designation: "মুহাদ্দিস" },
      { id: "t2", madrasa_id: "madrasa-b", full_name: "মাওলানা রহিম", designation: "উস্তাদ" },
      { id: "t3", madrasa_id: "madrasa-b", full_name: "হাফেজ সালাম", designation: "শিক্ষক" },
    ],
    classes: [
      { id: "c1", madrasa_id: "madrasa-a", name: "হিফজ বিভাগ" },
      { id: "c2", madrasa_id: "madrasa-a", name: "কিতাব বিভাগ" },
      { id: "c3", madrasa_id: "madrasa-b", name: "নূরানী" },
    ],
    branches: [
      { id: "b1", madrasa_id: "madrasa-a", name: "মূল শাখা", code: "MAIN", is_main: true, is_active: true },
      { id: "b2", madrasa_id: "madrasa-a", name: "বালিকা শাখা", code: "GIRL", is_main: false, is_active: true },
    ],
    notices: [
      { id: "n1", madrasa_id: "madrasa-a", title: "ভর্তি চলছে", content: "নতুন সেশন", target_audience: "All" },
    ],
    madrasa_settings: [
      {
        madrasa_id: "madrasa-a",
        namespace: "website",
        setting_key: "public_website_config",
        setting_value: { enabled: true, slug: "al-hera", show_departments: true, show_notices: true },
      },
      {
        madrasa_id: "madrasa-a",
        namespace: "backup",
        setting_key: "scheduled_backup_status",
        setting_value: { last_status: "success", last_success_at: "2026-12-01T20:00:00.000Z" },
      },
      {
        madrasa_id: "madrasa-b",
        namespace: "backup",
        setting_key: "scheduled_backup_status",
        setting_value: { last_status: "failed", last_error: "Drive quota" },
      },
    ],
  };
}

describe("FOLLOWUP24 — Platform Admin Panel", () => {
  let state: FixtureDbState;
  let db: ReturnType<typeof createFakeDb>;

  beforeEach(() => {
    state = makeBaseFixture();
    db = createFakeDb(state);
    mockState.db = db;
    mockState.session = null;
    mockState.registerUserSession.mockClear();
    mockState.loadServerPermissions.mockImplementation(
      async (_userId: string, madrasaId: string) => ({
        status: "ACTIVE",
        madrasaId,
        roles: ["super_admin"],
        profile: { primaryRole: "super_admin" },
      })
    );
  });

  describe("1. Access boundary — separate platform privilege", () => {
    it("denies a madrasa super_admin who does NOT have is_platform_admin = true", async () => {
      const check = await checkPlatformAdminForUser("user-super-admin-a", null, db);
      expect(check.authorized).toBe(false);
      expect(check.schemaReady).toBe(true);
      expect(check.actor).toBeNull();

      const req = await requirePlatformAdmin(
        { user: { id: "user-super-admin-a", email: "muhtamim@madrasa-a.test" } },
        db
      );
      expect(req.authorized).toBe(false);
    });

    it("denies regular tenant roles (teacher, admin) and unauthenticated callers", async () => {
      expect((await requirePlatformAdmin(null, db)).authorized).toBe(false);
      expect(
        (await requirePlatformAdmin({ user: { id: "user-teacher-a" } }, db)).authorized
      ).toBe(false);
      expect(
        (await requirePlatformAdmin({ user: { id: "user-admin-b" } }, db)).authorized
      ).toBe(false);
    });

    it("returns neutral 404 from toggleMadrasaPlatformStatusAction for a madrasa super_admin", async () => {
      mockState.session = {
        user: { id: "user-super-admin-a", email: "muhtamim@madrasa-a.test" },
      };
      const res = await toggleMadrasaPlatformStatusAction({
        madrasaId: "madrasa-b",
        nextStatus: "suspended",
      });
      expect(res.success).toBe(false);
      expect(res.status).toBe(404);
      // Madrasa B remains untouched
      expect(state.madrasas.find((m) => m.id === "madrasa-b")?.platform_status).toBe("active");
    });

    it("authorizes a verified platform admin (is_platform_admin = true)", async () => {
      const check = await requirePlatformAdmin(
        { user: { id: "user-platform-admin", email: "director@qawmierp.test" } },
        db
      );
      expect(check.authorized).toBe(true);
      expect(check.schemaReady).toBe(true);
      expect(check.actor?.email).toBe("director@qawmierp.test");
    });

    it("is pre-migration safe when Round 12 columns are missing", async () => {
      state.simulateMissingPlatformColumns = true;
      const check = await checkPlatformAdminForUser("user-platform-admin", null, db);
      expect(check.authorized).toBe(false);
      expect(check.schemaReady).toBe(false);
      // Missing platform_status defaults safely to active (not suspended)
      expect(await isMadrasaSuspendedById("madrasa-c", db)).toBe(false);
    });
  });

  describe("2. Cross-tenant overview & per-tenant aggregates", () => {
    it("returns all madrasas with exact per-tenant counts, website & backup summaries", async () => {
      const { schemaReady, rows } = await getPlatformMadrasasList(undefined, db);
      expect(schemaReady).toBe(true);
      expect(rows).toHaveLength(3);

      const mA = rows.find((r) => r.id === "madrasa-a")!;
      expect(mA.student_count).toBe(3);
      expect(mA.teacher_count).toBe(1);
      expect(mA.class_count).toBe(2);
      expect(mA.branch_count).toBe(2);
      expect(mA.website).toEqual({ enabled: true, slug: "al-hera" });
      expect(mA.backup.status).toBe("success");
      expect(mA.platform_status).toBe("active");

      const mB = rows.find((r) => r.id === "madrasa-b")!;
      expect(mB.student_count).toBe(2);
      expect(mB.teacher_count).toBe(2);
      expect(mB.class_count).toBe(1);
      expect(mB.branch_count).toBe(0);
      expect(mB.website.enabled).toBe(false);
      expect(mB.backup.status).toBe("failed");

      const mC = rows.find((r) => r.id === "madrasa-c")!;
      expect(mC.platform_status).toBe("suspended");
      expect(mC.backup.status).toBe("never");

      const overview = await getPlatformOverviewData(db, new Date("2026-12-02T10:00:00.000Z"));
      expect(overview.totals).toEqual({
        madrasas: 3,
        active_madrasas: 2,
        suspended_madrasas: 1,
        pending_madrasas: 0,
        rejected_madrasas: 0,
        students: 5,
        teachers: 3,
        classes: 3,
        registrations_this_month: 2, // madrasa-a & madrasa-c in Dec 2026
      });
    });

    it("filters madrasas by search query (name or slug) and loads detail with read-only admins", async () => {
      const filtered = await getPlatformMadrasasList("al-hera", db);
      expect(filtered.rows).toHaveLength(1);
      expect(filtered.rows[0].id).toBe("madrasa-a");

      const detail = await getPlatformMadrasaDetail("madrasa-a", db);
      expect(detail).not.toBeNull();
      expect(detail!.counts).toEqual({ students: 3, teachers: 1, classes: 2, branches: 2 });
      expect(detail!.admins.map((a) => a.email)).toContain("muhtamim@madrasa-a.test");
      expect(detail!.admins.map((a) => a.email)).not.toContain("teacher@madrasa-a.test");
      expect(detail!.branches).toHaveLength(2);
    });
  });

  describe("3. Suspend & Activate lifecycle + audit trail", () => {
    it("blocks tenant login with exact Bengali message and returns 404 on public website when suspended; restores both on activate; never locks out platform admin", async () => {
      const audits: AuditEventInput[] = [];
      const auditWriter = async (entry: AuditEventInput) => {
        audits.push(entry);
        return { success: true };
      };

      const actor = {
        userId: "user-platform-admin",
        email: "director@qawmierp.test",
        fullName: "Platform Director",
        madrasaId: "madrasa-a",
      };

      const signOut = vi.fn().mockResolvedValue({ error: null });
      const fakeAuthClient = { auth: { signOut } } as any;

      // Before suspend: public website works
      const siteBefore = await resolvePublicWebsiteBySlug("al-hera", db);
      expect(siteBefore).not.toBeNull();
      expect(siteBefore?.madrasaName).toBe("জামিয়া আরাবিয়া আল-হেরা");

      // 1) SUSPEND madrasa-a
      const suspendRes = await setMadrasaPlatformStatus(
        { actor, madrasaId: "madrasa-a", nextStatus: "suspended", reason: "বকেয়া যাচাই" },
        db,
        auditWriter
      );
      expect(suspendRes.ok).toBe(true);
      expect(suspendRes.previousStatus).toBe("active");
      expect(suspendRes.nextStatus).toBe("suspended");

      // Audit entry recorded naming the platform admin
      expect(audits).toHaveLength(1);
      expect(audits[0].action).toBe("PLATFORM_MADRASA_SUSPENDED");
      expect(audits[0].actorEmail).toBe("director@qawmierp.test");
      expect(audits[0].actorId).toBe("user-platform-admin");
      expect(audits[0].metadata).toMatchObject({
        from: "active",
        to: "suspended",
        platform_admin_email: "director@qawmierp.test",
      });

      // Tenant super_admin login is REFUSED with exact Bengali message
      const tenantLogin = await completeAppLogin(
        fakeAuthClient,
        { user: { id: "user-super-admin-a" }, access_token: "tok-tenant" } as any,
        "web",
        false
      );
      expect(tenantLogin.ok).toBe(false);
      if (!tenantLogin.ok) {
        expect(tenantLogin.code).toBe("MADRASA_SUSPENDED");
        expect(tenantLogin.message).toBe(SUSPENDED_ACCOUNT_MESSAGE_BN);
        expect(tenantLogin.message).toBe(
          "এই প্রতিষ্ঠানের অ্যাকাউন্ট সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে কর্তৃপক্ষের সাথে যোগাযোগ করুন।"
        );
      }
      expect(signOut).toHaveBeenCalledWith({ scope: "local" });

      // Public website returns null (neutral 404)
      const siteWhileSuspended = await resolvePublicWebsiteBySlug("al-hera", db);
      expect(siteWhileSuspended).toBeNull();

      // Platform admin's OWN login is UNAFFECTED even though linked to madrasa-a
      const platformLogin = await completeAppLogin(
        fakeAuthClient,
        { user: { id: "user-platform-admin" }, access_token: "tok-platform" } as any,
        "web",
        false
      );
      expect(platformLogin.ok).toBe(true);

      // 2) RE-ACTIVATE madrasa-a
      const activateRes = await setMadrasaPlatformStatus(
        { actor, madrasaId: "madrasa-a", nextStatus: "active" },
        db,
        auditWriter
      );
      expect(activateRes.ok).toBe(true);
      expect(activateRes.previousStatus).toBe("suspended");
      expect(activateRes.nextStatus).toBe("active");

      expect(audits).toHaveLength(2);
      expect(audits[1].action).toBe("PLATFORM_MADRASA_ACTIVATED");
      expect(audits[1].actorEmail).toBe("director@qawmierp.test");
      expect(audits[1].metadata).toMatchObject({ from: "suspended", to: "active" });

      // Tenant login works again
      const tenantLoginAfter = await completeAppLogin(
        fakeAuthClient,
        { user: { id: "user-super-admin-a" }, access_token: "tok-tenant-2" } as any,
        "web",
        false
      );
      expect(tenantLoginAfter.ok).toBe(true);

      // Public website works again
      const siteAfter = await resolvePublicWebsiteBySlug("al-hera", db);
      expect(siteAfter).not.toBeNull();
      expect(siteAfter?.config.slug).toBe("al-hera");
    });
  });

  describe("4. Helper edge cases, SQL migration & privilege-isolation invariants", () => {
    it("normalizes statuses, schema errors, and summaries safely", () => {
      expect(normalizePlatformStatus(undefined)).toBe("active");
      expect(normalizePlatformStatus("SUSPENDED")).toBe("suspended");
      expect(isMadrasaSuspended("suspended")).toBe(true);
      expect(isMadrasaSuspended(null)).toBe(false);
      expect(
        isPlatformSchemaMissingError({
          code: "42703",
          message: 'column users.is_platform_admin does not exist',
        })
      ).toBe(true);
      expect(parseBackupSummary(null).status).toBe("never");
      expect(parseWebsiteSummary({ enabled: true, slug: " Test-Slug " })).toEqual({
        enabled: true,
        slug: "test-slug",
      });
    });

    it("ships an idempotent, function-free Round 12 SQL migration with manual grant template", () => {
      const sqlPath = path.resolve(
        process.cwd(),
        "supabase_round12_platform_admin_migration.sql"
      );
      const sql = fs.readFileSync(sqlPath, "utf8");
      const nonCommentSql = sql
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n");
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS is_platform_admin boolean NOT NULL DEFAULT false");
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS platform_status text NOT NULL DEFAULT 'active'");
      expect(sql).toContain("-- UPDATE public.users SET is_platform_admin = true WHERE email = '<operator-email>';");
      expect(nonCommentSql).not.toMatch(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/i);
      expect(nonCommentSql).not.toMatch(/SECURITY\s+DEFINER/i);
    });

    it("never writes is_platform_admin from any app/ or lib/ source file", () => {
      const roots = ["app", "lib"].map((d) => path.resolve(process.cwd(), d));
      const offenders: string[] = [];

      function walk(dir: string) {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
            const content = fs.readFileSync(full, "utf8");
            if (/is_platform_admin\s*:/.test(content)) {
              offenders.push(path.relative(process.cwd(), full));
            }
          }
        }
      }

      for (const r of roots) walk(r);
      expect(offenders).toEqual([]);
    });
  });

  describe("5. FOLLOWUP25 regressions — real branches/users columns, schema-error logging & real backup shape", () => {
    // Real Postgres column sets verified from supabase_round11_multi_branch_migration.sql
    // and supabase_schema.sql + migrations. Requesting any column outside these sets
    // returns Postgres 42703 — exactly what happened in production before FOLLOWUP25.
    const REAL_TABLE_COLUMNS: Record<string, Set<string>> = {
      branches: new Set([
        "id",
        "madrasa_id",
        "name_bn",
        "name_en",
        "address",
        "phone",
        "is_main",
        "is_active",
        "created_by",
        "updated_by",
        "created_at",
        "updated_at",
      ]),
      users: new Set([
        "id",
        "madrasa_id",
        "role",
        "full_name",
        "email",
        "phone",
        "student_id",
        "teacher_id",
        "is_platform_admin",
        "created_at",
        "updated_at",
      ]),
    };

    function createStrictDb(state: FixtureDbState) {
      const base = createFakeDb(state);
      return {
        ...base,
        from(table: string) {
          const allowed = REAL_TABLE_COLUMNS[table];
          const inner = base.from(table);
          const origSelect = inner.select.bind(inner);
          const origMaybeSingle = inner.maybeSingle.bind(inner);
          const origThen = inner.then.bind(inner);
          let badColumn: string | null = null;

          inner.select = (cols = "*") => {
            if (allowed && cols.trim() !== "*") {
              const requested = cols
                .split(",")
                .map((c: string) => c.trim())
                .filter(Boolean);
              for (const col of requested) {
                if (!allowed.has(col)) {
                  badColumn = col;
                  break;
                }
              }
            }
            return origSelect(cols);
          };

          inner.maybeSingle = () => {
            if (badColumn) {
              return Promise.resolve({
                data: null,
                error: {
                  code: "42703",
                  message: `column ${table}.${badColumn} does not exist`,
                },
              });
            }
            return origMaybeSingle();
          };

          inner.then = (resolve: any, reject: any) => {
            if (badColumn) {
              return Promise.resolve({
                data: null,
                error: {
                  code: "42703",
                  message: `column ${table}.${badColumn} does not exist`,
                },
              }).then(resolve, reject);
            }
            return origThen(resolve, reject);
          };

          return inner;
        },
      };
    }

    it("returns branches with name_bn (and name_en fallback) using REAL branches columns (no name/code)", async () => {
      const state = makeBaseFixture();
      state.branches = [
        {
          id: "br-real-1",
          madrasa_id: "madrasa-a",
          name_bn: "মূল শাখা (ঢাকা)",
          name_en: "Main Campus",
          address: "ঢাকা",
          phone: "01700000001",
          is_main: true,
          is_active: true,
        },
        {
          id: "br-real-2",
          madrasa_id: "madrasa-a",
          name_bn: "",
          name_en: "Uttara Branch",
          address: "উত্তরা",
          phone: "01700000002",
          is_main: false,
          is_active: true,
        },
      ];
      state.users = [
        {
          id: "u-muse-1",
          madrasa_id: "madrasa-a",
          full_name: "Muse Admin",
          email: "muse@test.com",
          role: "super_admin",
          created_at: "2026-11-01T00:00:00.000Z",
          is_platform_admin: false,
        },
      ];

      const strictDb = createStrictDb(state);
      const detail = await getPlatformMadrasaDetail("madrasa-a", strictDb);

      expect(detail).not.toBeNull();
      expect(detail?.queryErrors).toBeUndefined();
      expect(detail?.counts.branches).toBe(2);
      expect(detail?.branches).toHaveLength(2);
      expect(detail?.branches[0].name).toBe("মূল শাখা (ঢাকা)");
      expect(detail?.branches[0].name_bn).toBe("মূল শাখা (ঢাকা)");
      expect(detail?.branches[0].name_en).toBe("Main Campus");
      expect(detail?.branches[0].is_main).toBe(true);
      // Fallback to name_en when name_bn is empty
      expect(detail?.branches[1].name).toBe("Uttara Branch");
    });

    it("lists super_admin user row (muse@test.com) using REAL users columns (no status column)", async () => {
      const state = makeBaseFixture();
      state.users = [
        {
          id: "u-muse-super",
          madrasa_id: "madrasa-a",
          full_name: "Muse Test Muhtamim",
          email: "muse@test.com",
          role: "super_admin",
          created_at: "2026-11-01T00:00:00.000Z",
          is_platform_admin: false,
        },
        {
          id: "u-muse-teacher",
          madrasa_id: "madrasa-a",
          full_name: "Regular Teacher",
          email: "ustad@test.com",
          role: "teacher",
          created_at: "2026-11-02T00:00:00.000Z",
          is_platform_admin: false,
        },
      ];
      state.branches = [];

      const strictDb = createStrictDb(state);
      const detail = await getPlatformMadrasaDetail("madrasa-a", strictDb);

      expect(detail).not.toBeNull();
      expect(detail?.queryErrors).toBeUndefined();
      expect(detail?.admins).toHaveLength(1);
      expect(detail?.admins[0]).toMatchObject({
        id: "u-muse-super",
        full_name: "Muse Test Muhtamim",
        email: "muse@test.com",
        role: "super_admin",
      });
    });

    it("logs and flags schema errors distinctly from empty results in getPlatformMadrasaDetail", async () => {
      const state = makeBaseFixture();
      const base = createFakeDb(state);
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const brokenDb = {
        ...base,
        from(table: string) {
          if (table === "branches") {
            const chain: any = {
              select: () => chain,
              eq: () => chain,
              order: () => chain,
              then: (resolve: any) =>
                Promise.resolve({
                  data: null,
                  error: { code: "42703", message: "column branches.missing_col does not exist" },
                }).then(resolve),
            };
            return chain;
          }
          return base.from(table);
        },
      };

      const detail = await getPlatformMadrasaDetail("madrasa-a", brokenDb);
      expect(detail?.queryErrors?.branches).toContain("42703");
      expect(errorSpy).toHaveBeenCalledWith(
        "[platform-admin] Query failed (detail.branches):",
        expect.stringContaining("42703")
      );
      errorSpy.mockRestore();
    });

    it("parses real ScheduledBackupStatus stored shape (camelCase from scheduled-backup-service.ts) to success + timestamp", async () => {
      // Exact shape written by saveScheduledBackupStatus in lib/backup/scheduled-backup-service.ts
      // and verified in tests/unit/scheduled-backup.test.ts
      const realStoredBackupStatus = {
        madrasa_id: "madrasa-a",
        lastRunAt: "2026-12-01T08:15:00.000Z",
        lastStatus: "SUCCESS",
        lastError: null,
        lastSuccessAt: "2026-12-01T08:15:00.000Z",
        lastFileId: "drive-file-123",
        lastFileName: "qawmi-backup-madrasa-a-2026-12-01.json",
        lastFileSizeBytes: 54321,
        lastDriveLink: "https://drive.google.com/file/d/drive-file-123/view",
        lastKeptCount: 3,
        lastDeletedCount: 0,
        recentRuns: [
          {
            id: "run-1",
            timestamp: "2026-12-01T08:15:00.000Z",
            triggerSource: "manual",
            status: "SUCCESS",
            fileId: "drive-file-123",
          },
        ],
        updatedAt: "2026-12-01T08:15:00.000Z",
      };

      const parsed = parseBackupSummary(realStoredBackupStatus);
      expect(parsed).toEqual({
        status: "success",
        lastRunAt: "2026-12-01T08:15:00.000Z",
        lastSuccessAt: "2026-12-01T08:15:00.000Z",
        errorMessage: null,
      });

      // Also verify end-to-end through getPlatformMadrasasList
      const state = makeBaseFixture();
      state.madrasa_settings = [
        {
          madrasa_id: "madrasa-a",
          namespace: "backup",
          setting_key: "scheduled_backup_status",
          setting_value: realStoredBackupStatus,
        },
        {
          madrasa_id: "madrasa-b",
          namespace: "backup",
          setting_key: "scheduled_backup_status",
          setting_value: {
            madrasa_id: "madrasa-b",
            lastRunAt: "2026-12-01T09:00:00.000Z",
            lastStatus: "FAILED",
            lastError: "Google Drive 503 Service Unavailable",
            lastSuccessAt: "2026-11-30T02:00:00.000Z",
            lastFileId: null,
            lastFileName: null,
            lastFileSizeBytes: null,
            lastDriveLink: null,
            lastKeptCount: 1,
            lastDeletedCount: 0,
            recentRuns: [],
            updatedAt: "2026-12-01T09:00:00.000Z",
          },
        },
      ];

      const { rows } = await getPlatformMadrasasList(undefined, createFakeDb(state));
      const rowA = rows.find((r) => r.id === "madrasa-a")!;
      const rowB = rows.find((r) => r.id === "madrasa-b")!;
      expect(rowA.backup.status).toBe("success");
      expect(rowA.backup.lastSuccessAt).toBe("2026-12-01T08:15:00.000Z");
      expect(rowB.backup.status).toBe("failed");
      expect(rowB.backup.errorMessage).toContain("503");
    });
  });

  describe("6. FOLLOWUP26 regressions — duplicate settings rows & deterministic updated_at DESC ordering", () => {
    it("keeps the latest (first) backup-status and website-config row when duplicates exist in buildPlatformMadrasaRows", async () => {
      const { buildPlatformMadrasaRows } = await import("@/lib/platform-admin");

      // Ordered updated_at DESC (latest first, older empty/stale row second).
      // Before FOLLOWUP26, buildPlatformMadrasaRows overwrote the map on every row,
      // so the older second row clobbered the newer SUCCESS / enabled row.
      const rows = buildPlatformMadrasaRows({
        madrasas: [
          {
            id: "madrasa-dup",
            name: "মাদরাসা ডুপ্লিকেট টেস্ট",
            created_at: "2026-11-01T00:00:00.000Z",
            platform_status: "active",
          },
        ],
        students: [],
        teachers: [],
        classes: [],
        branches: [],
        backupSettings: [
          {
            madrasa_id: "madrasa-dup",
            updated_at: "2026-12-01T08:15:00.000Z",
            setting_value: {
              madrasa_id: "madrasa-dup",
              lastRunAt: "2026-12-01T08:15:00.000Z",
              lastStatus: "SUCCESS",
              lastError: null,
              lastSuccessAt: "2026-12-01T08:15:00.000Z",
              recentRuns: [],
              updatedAt: "2026-12-01T08:15:00.000Z",
            },
          },
          {
            madrasa_id: "madrasa-dup",
            updated_at: "2026-11-20T01:00:00.000Z",
            setting_value: {},
          },
        ],
        websiteSettings: [
          {
            madrasa_id: "madrasa-dup",
            updated_at: "2026-12-01T09:00:00.000Z",
            setting_value: { enabled: true, slug: "muse-test" },
          },
          {
            madrasa_id: "madrasa-dup",
            updated_at: "2026-11-15T01:00:00.000Z",
            setting_value: { enabled: false, slug: "" },
          },
        ],
      });

      expect(rows).toHaveLength(1);
      expect(rows[0].backup.status).toBe("success");
      expect(rows[0].backup.lastSuccessAt).toBe("2026-12-01T08:15:00.000Z");
      expect(rows[0].website).toEqual({ enabled: true, slug: "muse-test" });
    });

    it("orders madrasa_settings by updated_at DESC in both getPlatformMadrasasList and getPlatformMadrasaDetail", async () => {
      const state = makeBaseFixture();
      // Deliberately store the older empty row BEFORE the newer SUCCESS row in table order.
      // Only a query that sorts by updated_at DESC will return the newer row first.
      state.madrasa_settings = [
        {
          madrasa_id: "madrasa-a",
          namespace: "backup",
          setting_key: "scheduled_backup_status",
          updated_at: "2026-11-20T01:00:00.000Z",
          setting_value: {},
        },
        {
          madrasa_id: "madrasa-a",
          namespace: "backup",
          setting_key: "scheduled_backup_status",
          updated_at: "2026-12-01T08:15:00.000Z",
          setting_value: {
            madrasa_id: "madrasa-a",
            lastRunAt: "2026-12-01T08:15:00.000Z",
            lastStatus: "SUCCESS",
            lastError: null,
            lastSuccessAt: "2026-12-01T08:15:00.000Z",
          },
        },
        {
          madrasa_id: "madrasa-a",
          namespace: "website",
          setting_key: "public_website_config",
          updated_at: "2026-11-15T01:00:00.000Z",
          setting_value: { enabled: false, slug: "" },
        },
        {
          madrasa_id: "madrasa-a",
          namespace: "website",
          setting_key: "public_website_config",
          updated_at: "2026-12-01T09:00:00.000Z",
          setting_value: { enabled: true, slug: "al-hera-live" },
        },
      ];

      // Order-aware DB wrapper that actually applies .order(col, { ascending })
      const base = createFakeDb(state);
      const orderedDb = {
        ...base,
        from(table: string) {
          const filters: Array<(r: any) => boolean> = [];
          let orderSpec: { col: string; ascending: boolean } | null = null;
          let limitCount: number | null = null;

          const run = async (singleMode: "many" | "maybeSingle") => {
            const raw = Array.isArray((state as any)[table])
              ? [...((state as any)[table] as Array<Record<string, any>>)]
              : [];
            let matched = raw.filter((r) => filters.every((fn) => fn(r)));
            if (orderSpec) {
              const { col, ascending } = orderSpec;
              matched.sort((a, b) => {
                const av = String(a?.[col] ?? "");
                const bv = String(b?.[col] ?? "");
                return ascending ? av.localeCompare(bv) : bv.localeCompare(av);
              });
            }
            if (limitCount !== null) matched = matched.slice(0, limitCount);
            return singleMode === "maybeSingle"
              ? { data: matched[0] ?? null, error: null }
              : { data: matched, error: null };
          };

          const chain: any = {
            select: () => chain,
            eq: (col: string, val: any) => {
              filters.push((r) => r[col] === val);
              return chain;
            },
            order: (col: string, opts?: { ascending?: boolean }) => {
              orderSpec = { col, ascending: opts?.ascending !== false };
              return chain;
            },
            limit: (n: number) => {
              limitCount = n;
              return chain;
            },
            maybeSingle: () => run("maybeSingle"),
            then: (resolve: any, reject: any) => run("many").then(resolve, reject),
          };
          return chain;
        },
      };

      const { rows } = await getPlatformMadrasasList(undefined, orderedDb);
      const listRow = rows.find((r) => r.id === "madrasa-a")!;
      expect(listRow.backup.status).toBe("success");
      expect(listRow.backup.lastSuccessAt).toBe("2026-12-01T08:15:00.000Z");
      expect(listRow.website).toEqual({ enabled: true, slug: "al-hera-live" });

      const detail = await getPlatformMadrasaDetail("madrasa-a", orderedDb);
      expect(detail?.backup.status).toBe("success");
      expect(detail?.backup.lastSuccessAt).toBe("2026-12-01T08:15:00.000Z");
      expect(detail?.website).toEqual({ enabled: true, slug: "al-hera-live" });
    });
  });
});
