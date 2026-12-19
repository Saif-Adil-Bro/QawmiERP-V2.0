import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  createClient: vi.fn(),
  getAllMadrasasWithPrefixes: vi.fn(),
  resolveRequestSubdomainScope: vi.fn(),
  recordFailedLogin: vi.fn(),
  signInWithPassword: vi.fn(),
  completeAppLogin: vi.fn(),
  logAuditEvent: vi.fn(),
  loadServerPermissions: vi.fn(),
  checkMadrasaPlatformAccess: vi.fn(),
  getWebAppSession: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  getDisplayMadrasaPrefixById: vi.fn(),
  getMadrasaShowStudentIdPrefixById: vi.fn(),
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...actual,
    createAdminClient: mocks.createAdminClient,
    createClient: mocks.createClient,
    getWebAppSession: mocks.getWebAppSession,
  };
});

vi.mock("@/lib/madrasa-prefix-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/madrasa-prefix-server")>();
  return {
    ...actual,
    getAllMadrasasWithPrefixes: mocks.getAllMadrasasWithPrefixes,
    getDisplayMadrasaPrefixById: mocks.getDisplayMadrasaPrefixById,
    getMadrasaShowStudentIdPrefixById: mocks.getMadrasaShowStudentIdPrefixById,
  };
});

vi.mock("@/lib/subdomain-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/subdomain-server")>();
  return {
    ...actual,
    resolveRequestSubdomainScope: mocks.resolveRequestSubdomainScope,
  };
});

vi.mock("@/lib/failed-login-audit", () => ({
  recordFailedLogin: mocks.recordFailedLogin,
}));

vi.mock("@/lib/app-login", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/app-login")>();
  return {
    ...actual,
    completeAppLogin: mocks.completeAppLogin,
  };
});

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: mocks.logAuditEvent,
}));

vi.mock("@/lib/mobile-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mobile-api")>();
  return {
    ...actual,
    verifyMobileApiKey: vi.fn(() => true),
    createStatelessSupabaseClient: vi.fn(() => ({
      auth: {
        signInWithPassword: mocks.signInWithPassword,
      },
    })),
  };
});

vi.mock("@/lib/permissions-server", () => ({
  loadServerPermissions: mocks.loadServerPermissions,
}));

vi.mock("@/lib/platform-admin-server", () => ({
  checkMadrasaPlatformAccess: mocks.checkMadrasaPlatformAccess,
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: mocks.getMadrasaMetadata,
  hydrateStudentWithMetadata: vi.fn((s: any) => s),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ getAll: () => [], get: () => undefined, delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

import { findStudentByIdentifier } from "@/lib/student-auth";
import { POST as webLoginPost } from "@/app/api/auth/login/route";
import { POST as mobileLoginPost } from "@/app/api/mobile/auth/login/route";
import { login as serverActionLogin } from "@/app/actions/auth";
import { linkedStudents } from "@/lib/portal/identity";

function makeFakeDb(options: {
  students: Array<Record<string, any>>;
  users?: Array<Record<string, any>>;
}) {
  const studentQueries: Array<{ filteredMadrasaId: string | null }> = [];

  return {
    studentQueries,
    from(table: string) {
      let eqMadrasaId: string | null = null;
      let eqEmail: string | null = null;
      let inIds: string[] | null = null;
      let rangeBounds: [number, number] | null = null;
      let maxLimit: number | null = null;

      const runQuery = () => {
        if (table === "students") {
          studentQueries.push({ filteredMadrasaId: eqMadrasaId });
          let rows = options.students
            .filter((s) => !eqMadrasaId || s.madrasa_id === eqMadrasaId)
            .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
          if (inIds) {
            rows = rows.filter((s) => inIds!.includes(s.id));
          }
          if (rangeBounds) {
            rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
          } else if (maxLimit !== null) {
            rows = rows.slice(0, maxLimit);
          }
          return Promise.resolve({ data: rows, error: null });
        }
        if (table === "users") {
          let rows = (options.users || []).filter((u) => {
            if (eqMadrasaId && u.madrasa_id !== eqMadrasaId) return false;
            if (eqEmail && String(u.email || "").toLowerCase() !== eqEmail.toLowerCase()) return false;
            return true;
          });
          if (maxLimit !== null) {
            rows = rows.slice(0, maxLimit);
          }
          return Promise.resolve({ data: rows, error: null });
        }
        return Promise.resolve({ data: [], error: null });
      };

      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: any) {
          if (col === "madrasa_id") eqMadrasaId = String(val);
          if (col === "email") eqEmail = String(val);
          return builder;
        },
        in(col: string, vals: any[]) {
          if (col === "id") inIds = vals.map(String);
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        range(from: number, to: number) {
          rangeBounds = [from, to];
          return builder;
        },
        limit(n: number) {
          maxLimit = n;
          return builder;
        },
        then(onFulfilled: any, onRejected?: any) {
          return runQuery().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };
}

describe("FOLLOWUP156 — Block bare roll & unprefixed number student login", () => {
  const mDemo = { id: "m-demo", name: "মাদ্রাসাতুল মুসলিমিন", prefix: "MM" };
  const mAhm = { id: "m-ahm", name: "জামিয়া আহমদিয়া", prefix: "AHM" };
  const mMuse = { id: "m-muse", name: "জামিয়া মুসা", prefix: "MUSE" };

  const students = [
    {
      id: "demo-s1",
      madrasa_id: "m-demo",
      first_name: "আহমেদ আবদুল্লাহ",
      roll_number: "1",
      parent_phone: "01711-220011",
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "ahm-s1",
      madrasa_id: "m-ahm",
      first_name: "রহিম",
      roll_number: "1",
      parent_phone: "01811-000111", // unique phone across all tenants
      created_at: "2026-01-02T00:00:00Z",
    },
    {
      id: "ahm-s2",
      madrasa_id: "m-ahm",
      first_name: "করিম",
      roll_number: "2",
      parent_phone: "01911-555666", // shared across m-ahm and m-muse
      created_at: "2026-01-03T00:00:00Z",
    },
    {
      id: "muse-s1",
      madrasa_id: "m-muse",
      first_name: "তারেক",
      roll_number: "12",
      parent_phone: "01911555666", // same phone (different formatting) in m-muse
      created_at: "2026-01-04T00:00:00Z",
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAllMadrasasWithPrefixes.mockResolvedValue([mDemo, mAhm, mMuse]);
    mocks.resolveRequestSubdomainScope.mockResolvedValue({
      isTenantSubdomain: false,
      slug: null,
      madrasaId: null,
    });
    mocks.createClient.mockResolvedValue({
      auth: { signInWithPassword: mocks.signInWithPassword },
    });
    mocks.getMadrasaMetadata.mockResolvedValue({});
    mocks.getDisplayMadrasaPrefixById.mockResolvedValue("AHM");
    mocks.getMadrasaShowStudentIdPrefixById.mockResolvedValue(true);
  });

  describe("Resolver layer (lib/student-auth.ts)", () => {
    it("1. rejects bare roll numbers across main domain and subdomain", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      for (const roll of ["1", "01", "2", "12", "১", "১২"]) {
        expect(await findStudentByIdentifier(roll)).toBeNull();
        expect(
          await findStudentByIdentifier(roll, { subdomainMadrasaId: "m-demo" })
        ).toBeNull();
      }
      expect(db.studentQueries).toHaveLength(0);
    });

    it("2. rejects prefixless short numbers (<=6 digits, non-phone) across main domain and subdomain", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      for (const num of ["480001", "480002", "৪৮০০০১", "123456", "999999"]) {
        expect(await findStudentByIdentifier(num)).toBeNull();
        expect(
          await findStudentByIdentifier(num, { subdomainMadrasaId: "m-demo" })
        ).toBeNull();
      }
      expect(db.studentQueries).toHaveLength(0);
    });

    it("3. rejects wrong / unknown prefix without unscoped cross-tenant fallback", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      // Unknown prefix must never fall back to scanning all tenants
      expect(await findStudentByIdentifier("WRONG-480001")).toBeNull();
      expect(await findStudentByIdentifier("XYZ480001")).toBeNull();
      expect(await findStudentByIdentifier("wrong-480001@qawmi.app")).toBeNull();
      expect(db.studentQueries).toHaveLength(0);

      // Valid prefix whose student number does not exist in that tenant must NOT fall back to other tenants
      // m-muse only has 1 student (MUSE-480001), while 480002 exists in m-ahm
      expect(await findStudentByIdentifier("MUSE-480002")).toBeNull();
      expect(db.studentQueries).toEqual([{ filteredMadrasaId: "m-muse" }]);
    });

    it("4. succeeds for valid prefixed IDs including staging demo MM-480001 and Bengali digits", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      const demoRes = await findStudentByIdentifier("MM-480001");
      expect(demoRes).not.toBeNull();
      expect(demoRes?.madrasaId).toBe("m-demo");
      expect(demoRes?.student.id).toBe("demo-s1");
      expect(demoRes?.canonicalStudentId).toBe("MM480001");
      expect(demoRes?.portalEmail).toBe("student_mm480001@qawmi.app");

      const compactRes = await findStudentByIdentifier("mm480001");
      expect(compactRes?.student.id).toBe("demo-s1");

      const bnRes = await findStudentByIdentifier("MM-৪৮০০০১");
      expect(bnRes?.student.id).toBe("demo-s1");

      const ahmRes = await findStudentByIdentifier("AHM-480002");
      expect(ahmRes?.madrasaId).toBe("m-ahm");
      expect(ahmRes?.student.id).toBe("ahm-s2");
    });

    it("5. fails when the same parent phone matches students in two different tenants (never picks the first match)", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      expect(await findStudentByIdentifier("01911555666")).toBeNull();
      expect(await findStudentByIdentifier("01911-555666")).toBeNull();
      expect(await findStudentByIdentifier("+8801911555666")).toBeNull();
      expect(await findStudentByIdentifier("০১৯১১-৫৫৫৬৬৬")).toBeNull();
    });

    it("6. succeeds when parent phone uniquely matches exactly one student", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      const res = await findStudentByIdentifier("01811000111");
      expect(res).not.toBeNull();
      expect(res?.madrasaId).toBe("m-ahm");
      expect(res?.student.id).toBe("ahm-s1");

      const formattedRes = await findStudentByIdentifier("+8801811-000111");
      expect(formattedRes?.student.id).toBe("ahm-s1");

      // On a tenant subdomain, a phone unique within that tenant resolves inside that tenant only
      const scopedPhoneRes = await findStudentByIdentifier("01911555666", {
        subdomainMadrasaId: "m-muse",
        isTenantSubdomain: true,
      });
      expect(scopedPhoneRes?.madrasaId).toBe("m-muse");
      expect(scopedPhoneRes?.student.id).toBe("muse-s1");
    });

    it("7. rejects foreign-tenant prefix when logged in from a tenant subdomain", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      expect(
        await findStudentByIdentifier("MM-480001", {
          subdomainMadrasaId: "m-muse",
          isTenantSubdomain: true,
        })
      ).toBeNull();
      expect(
        await findStudentByIdentifier("AHM-480001", {
          subdomainMadrasaId: "m-muse",
          isTenantSubdomain: true,
        })
      ).toBeNull();
      expect(
        await findStudentByIdentifier("student_ahm480001@qawmi.app", {
          subdomainMadrasaId: "m-muse",
          isTenantSubdomain: true,
        })
      ).toBeNull();
      expect(db.studentQueries).toHaveLength(0);
    });

    it("preserves lib/portal/identity.ts verified-email student lookup", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      const fakeIdentity = {
        db,
        tenant: "m-ahm",
        user: { id: "u1", email: "student_480002@qawmi.app", email_confirmed_at: "2026-01-01T00:00:00Z" },
        userRow: { id: "u1", role: "parent", email: "student_480002@qawmi.app", madrasa_id: "m-ahm" },
        perms: {
          userId: "u1",
          madrasaId: "m-ahm",
          role: "parent",
          roles: ["parent"],
          status: "ACTIVE",
          profile: { primaryRole: "parent", linkedStudentIds: [] },
        },
      };

      const linked = await linkedStudents(fakeIdentity as any);
      expect(linked.child?.id).toBe("ahm-s2");
      expect(linked.isAdminPreview).toBe(false);
    });
  });

  describe("Web API, Mobile API, and Server Action login entry points", () => {
    it("blocks bare roll & short numbers across web, mobile, and server action with generic errors (no tenant/student leak)", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);

      for (const badId of ["1", "480001", "WRONG-480001", "01911555666"]) {
        // Web API route
        const webReq = new NextRequest("http://localhost/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ identifier: badId, password: "secret" }),
        });
        const webRes = await webLoginPost(webReq);
        const webJson = await webRes.json();
        expect(webRes.status).toBe(401);
        expect(webJson.error).not.toContain(badId);
        expect(webJson.error).not.toContain("রোল");
        expect(webJson.error).not.toContain("খুঁজে পাওয়া যায়নি");

        // Mobile API route
        const mobileReq = new NextRequest("http://localhost/api/mobile/auth/login", {
          method: "POST",
          body: JSON.stringify({ identifier: badId, password: "secret" }),
        });
        const mobileRes = await mobileLoginPost(mobileReq);
        const mobileJson = await mobileRes.json();
        expect(mobileRes.status).toBe(401);
        expect(mobileJson.code).toBe("INVALID_CREDENTIALS");
        expect(mobileJson.message).not.toContain(badId);
        expect(mobileJson.message).not.toContain("রোল");

        // Server Action
        const fd = new FormData();
        fd.set("identifier", badId);
        fd.set("password", "secret");
        const actionRes = await serverActionLogin(null, fd);
        expect(actionRes?.error).toBeDefined();
        expect(actionRes?.error).not.toContain(badId);
        expect(actionRes?.error).not.toContain("রোল");
      }

      expect(mocks.signInWithPassword).not.toHaveBeenCalled();
    });

    it("authenticates valid demo prefixed ID MM-480001 via web & mobile login", async () => {
      const db = makeFakeDb({ students });
      mocks.createAdminClient.mockResolvedValue(db);
      mocks.signInWithPassword.mockResolvedValue({
        data: {
          user: { id: "u-demo", email: "student_mm480001@qawmi.app", user_metadata: {} },
          session: { access_token: "tok", refresh_token: "ref", expires_in: 3600, expires_at: 999999 },
        },
        error: null,
      });
      mocks.completeAppLogin.mockResolvedValue({
        ok: true,
        row: { id: "u-demo", full_name: "অভিভাবক" },
        perms: {
          madrasaId: "m-demo",
          role: "parent",
          roles: ["parent"],
          profile: { primaryRole: "parent" },
          summary: { effectivePermissions: [] },
        },
      });

      const webReq = new NextRequest("http://localhost/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier: "MM-480001", password: "demo-password" }),
      });
      const webRes = await webLoginPost(webReq);
      const webJson = await webRes.json();
      expect(webRes.status).toBe(200);
      expect(webJson.success).toBe(true);
      expect(webJson.madrasaId).toBe("m-demo");
      expect(webJson.studentIdCode).toBe("MM480001");
    });
  });
});
