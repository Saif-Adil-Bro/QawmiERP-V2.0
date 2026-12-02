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
});
