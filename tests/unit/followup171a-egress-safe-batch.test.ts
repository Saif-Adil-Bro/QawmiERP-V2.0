import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

import {
  getDashboardAttendance30dSummary,
  getDashboardExamPassSummary,
} from "@/lib/dashboard-summaries";
import { computePortalSnapshotEtag, matchesIfNoneMatch } from "@/lib/portal/etag";

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("FOLLOWUP171A — Safe Egress Reduction Batch", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. Dashboard RPCs (exam pass summary + 30d attendance summary) & Fail-Soft
  // =========================================================================
  describe("1. Dashboard summary RPCs + fail-soft fallback", () => {
    it("uses dashboard_attendance_30d_summary RPC without scanning raw attendance table", async () => {
      const fromSpy = vi.fn();
      const rpcSpy = vi.fn(async (fn: string, args: any) => {
        expect(fn).toBe("dashboard_attendance_30d_summary");
        expect(args).toEqual({ p_madrasa_id: "m-1", p_today: "2026-12-29" });
        return {
          data: { present: 42, absent: 5, leave: 2, late: 1 },
          error: null,
        };
      });

      const res = await getDashboardAttendance30dSummary("m-1", "2026-12-29", "2026-11-29", {
        adminClient: { rpc: rpcSpy, from: fromSpy },
      });

      expect(res).toEqual({ present: 42, absent: 5, leave: 2, late: 1 });
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(fromSpy).not.toHaveBeenCalled();
    });

    it("fails soft to legacy 30-day attendance scan when RPC is missing or errors (respecting active roster)", async () => {
      const rows = [
        { student_id: "s-1", status: "Present" },
        { student_id: "s-1", status: "Absent" },
        { student_id: "s-2", status: "Leave" },
        { student_id: "s-2", status: "Late" },
        { student_id: "s-removed", status: "Present" }, // excluded by activeRosterIds
      ];
      const chain: any = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        gte: vi.fn(() => chain),
        lte: vi.fn(async () => ({ data: rows, error: null })),
      };
      const mockDb = {
        rpc: vi.fn(async () => ({
          data: null,
          error: { code: "PGRST202", message: "function does not exist" },
        })),
        from: vi.fn(() => chain),
      };

      const res = await getDashboardAttendance30dSummary("m-1", "2026-12-29", "2026-11-29", {
        adminClient: mockDb,
        activeRosterIds: new Set(["s-1", "s-2"]),
      });

      expect(mockDb.rpc).toHaveBeenCalledTimes(1);
      expect(mockDb.from).toHaveBeenCalledWith("attendance");
      expect(res).toEqual({ present: 1, absent: 1, leave: 1, late: 1 });
    });

    it("uses dashboard_exam_pass_summary RPC without touching exam_results/exam_subjects/exam_settings", async () => {
      const fromSpy = vi.fn();
      const rpcSpy = vi.fn(async (fn: string, args: any) => {
        expect(fn).toBe("dashboard_exam_pass_summary");
        expect(args).toEqual({ p_madrasa_id: "m-1" });
        return {
          data: [
            { exam_id: "ex-1", exam: "বার্ষিক পরীক্ষা", pass_rate: 83.3, evaluated_students: 6, passed_students: 5 },
          ],
          error: null,
        };
      });

      const res = await getDashboardExamPassSummary("m-1", {
        adminClient: { rpc: rpcSpy, from: fromSpy },
      });

      expect(res).toEqual([{ exam: "বার্ষিক পরীক্ষা", passRate: 83.3 }]);
      expect(rpcSpy).toHaveBeenCalledTimes(1);
      expect(fromSpy).not.toHaveBeenCalled();
    });

    it("fails soft to legacy computeDashboardExamPassRates when dashboard_exam_pass_summary RPC is absent", async () => {
      const examResults = [
        {
          exam_id: "ex-pub",
          student_id: "s-1",
          subject_name: "কুরআন",
          marks_obtained: 80,
          total_marks: 100,
          exams: { id: "ex-pub", title: "প্রথম সাময়িক", status: "Published" },
        },
        {
          exam_id: "ex-pub",
          student_id: "s-2",
          subject_name: "কুরআন",
          marks_obtained: 20,
          total_marks: 100,
          exams: { id: "ex-pub", title: "প্রথম সাময়িক", status: "Published" },
        },
        {
          exam_id: "ex-draft",
          student_id: "s-1",
          subject_name: "কুরআন",
          marks_obtained: 90,
          total_marks: 100,
          exams: { id: "ex-draft", title: "খসড়া পরীক্ষা", status: "Upcoming" },
        },
      ];

      const makeChain = (rows: any[]) => {
        const c: any = {
          select: vi.fn(() => c),
          eq: vi.fn(() => c),
          range: vi.fn(async () => ({ data: rows, error: null })),
          then: (resolve: any, reject?: any) =>
            Promise.resolve({ data: rows, error: null }).then(resolve, reject),
        };
        return c;
      };

      const mockDb = {
        rpc: vi.fn(async () => ({
          data: null,
          error: { code: "42883", message: "function public.dashboard_exam_pass_summary does not exist" },
        })),
        from: vi.fn((table: string) => {
          if (table === "exam_results") return makeChain(examResults);
          return makeChain([]);
        }),
      };

      const res = await getDashboardExamPassSummary("m-1", {
        adminClient: mockDb,
        meta: {},
        studentClassById: { "s-1": "c-1", "s-2": "c-1" },
      });

      expect(mockDb.rpc).toHaveBeenCalledTimes(1);
      expect(mockDb.from).toHaveBeenCalledWith("exam_results");
      // Only published exam counted: 1 passed out of 2 = 50%
      expect(res).toEqual([{ exam: "প্রথম সাময়িক", passRate: 50 }]);
    });

    it("ships additive service_role-only SQL migration for both dashboard RPCs and wires both web + mobile dashboards", () => {
      const sql = readSrc("supabase_followup171a_dashboard_rpc_migration.sql");
      for (const fn of [
        "public.dashboard_attendance_30d_summary",
        "public.dashboard_exam_pass_summary",
      ]) {
        expect(sql).toContain(`CREATE OR REPLACE FUNCTION ${fn}`);
        expect(sql).toContain(`REVOKE ALL ON FUNCTION ${fn}`);
        expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${fn}`);
      }
      expect(sql).toContain("SET search_path = ''");
      expect(sql).toContain("TO service_role");

      const webDash = readSrc("app/dashboard/page.tsx");
      expect(webDash).toContain("getDashboardAttendance30dSummary");
      expect(webDash).toContain("getDashboardExamPassSummary");
      expect(webDash).not.toContain('.from("exam_results")');

      const mobDash = readSrc("app/api/mobile/dashboard/route.ts");
      expect(mobDash).toContain("getDashboardAttendance30dSummary");
      expect(mobDash).toContain("getDashboardExamPassSummary");
      expect(mobDash).not.toContain('.from("exam_results")');
    });
  });

  // =========================================================================
  // 2. /api/mobile/students: single authenticateMobileRequest + explicit cols
  // =========================================================================
  describe("2. /api/mobile/students single auth + explicit select + identical masking", () => {
    it("authenticates exactly once per GET, selects explicit columns (not *), and preserves phone masking", async () => {
      vi.resetModules();

      const selectCols: string[] = [];
      const studentRows = [
        {
          id: "stu-1",
          madrasa_id: "m-1",
          first_name: "আব্দুল্লাহ",
          last_name: "হক",
          roll_number: "1",
          class_id: "cls-1",
          class_name: "হিফজ",
          section_id: null,
          section: null,
          parent_phone: "01712345678",
          father_name: "আব্দুর রহমান",
          address: "ঢাকা",
          photo_url: null,
          created_at: "2026-12-01T00:00:00Z",
          classes: { id: "cls-1", name: "হিফজ" },
        },
      ];

      const getUserSpy = vi.fn(async () => ({
        data: { user: { id: "u-staff", email: "staff@test.edu" } },
        error: null,
      }));
      const currentSessionSpy = vi.fn(async () => ({
        user_id: "u-staff",
        madrasa_id: "m-1",
      }));

      let allowUnmaskedFlag = false;
      const assertActiveAccountSpy = vi.fn(async () => ({
        allowed: true,
        context: {
          status: "ACTIVE",
          role: "office_staff",
          roles: ["office_staff"],
          summary: {
            effectivePermissions: allowUnmaskedFlag
              ? ["student.view", "data.unmask"]
              : ["student.view"],
            deniedPermissions: [],
          },
        },
      }));
      const loadPermsSpy = vi.fn();

      const makeTableQuery = (table: string) => {
        const q: any = {
          select: vi.fn((cols: string) => {
            if (table === "students") selectCols.push(cols);
            return q;
          }),
          eq: vi.fn(() => q),
          or: vi.fn(() => q),
          order: vi.fn(() => q),
          maybeSingle: vi.fn(async () => ({
            data:
              table === "users"
                ? { id: "u-staff", madrasa_id: "m-1", role: "office_staff", is_platform_admin: false }
                : null,
            error: null,
          })),
          range: vi.fn(async () => ({ data: studentRows, count: 1, error: null })),
        };
        return q;
      };

      vi.doMock("@supabase/supabase-js", () => ({
        createClient: vi.fn(() => ({
          auth: { getUser: getUserSpy },
        })),
      }));
      vi.doMock("@/lib/current-app-session", () => ({
        SessionUnavailableError: class SessionUnavailableError extends Error {},
        authUnavailable: () => false,
        currentAppSession: currentSessionSpy,
      }));
      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: vi.fn(async () => ({
          from: vi.fn((table: string) => makeTableQuery(table)),
        })),
      }));
      vi.doMock("@/lib/permissions-server", () => ({
        assertActiveAccount: assertActiveAccountSpy,
        loadServerPermissions: loadPermsSpy,
      }));
      vi.doMock("@/lib/platform-admin-server", () => ({
        checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
      }));

      const prevKey = process.env.MOBILE_API_KEY;
      const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      process.env.MOBILE_API_KEY = "test-mobile-key";
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

      try {
        const { GET } = await import("@/app/api/mobile/students/route");

        // Case A: Masked caller (default)
        allowUnmaskedFlag = false;
        const resMasked = await GET(
          new NextRequest("https://staging.qawmierp.shop/api/mobile/students?page=1&limit=20", {
            headers: {
              "x-api-key": "test-mobile-key",
              authorization: "Bearer token",
            },
          }),
        );
        const bodyMasked = await resMasked.json();

        expect(resMasked.status).toBe(200);
        // authenticateMobileRequest ran STRICTLY ONCE (not twice)
        expect(getUserSpy).toHaveBeenCalledTimes(1);
        expect(assertActiveAccountSpy).toHaveBeenCalledTimes(1);
        expect(loadPermsSpy).not.toHaveBeenCalled();
        expect(selectCols[0]).not.toContain("*");
        expect(selectCols[0]).toContain("classes(id, name)");
        expect(selectCols[0]).toContain("first_name");
        expect(bodyMasked.success).toBe(true);
        expect(bodyMasked.meta).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
        expect(bodyMasked.data).toHaveLength(1);
        expect(bodyMasked.data[0].parent_phone).not.toBe("01712345678");
        expect(bodyMasked.data[0].parent_phone).toContain("*");

        // Case B: Unmasked-permitted caller
        getUserSpy.mockClear();
        assertActiveAccountSpy.mockClear();
        allowUnmaskedFlag = true;
        const resUnmasked = await GET(
          new NextRequest("https://staging.qawmierp.shop/api/mobile/students?page=1&limit=20", {
            headers: {
              "x-api-key": "test-mobile-key",
              authorization: "Bearer token",
            },
          }),
        );
        const bodyUnmasked = await resUnmasked.json();
        expect(resUnmasked.status).toBe(200);
        expect(getUserSpy).toHaveBeenCalledTimes(1);
        expect(assertActiveAccountSpy).toHaveBeenCalledTimes(1);
        expect(bodyUnmasked.data[0].parent_phone).toBe("01712345678");

        // Route file must not import authenticateMobileRequest or loadServerPermissions directly
        const routeSrc = readSrc("app/api/mobile/students/route.ts");
        expect(routeSrc).not.toContain("authenticateMobileRequest");
        expect(routeSrc).not.toContain('select: "*,');
      } finally {
        if (prevKey === undefined) delete process.env.MOBILE_API_KEY;
        else process.env.MOBILE_API_KEY = prevKey;
        if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
        else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
        if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
      }
    });
  });

  // =========================================================================
  // 3. Portal Snapshot ETag + If-None-Match -> 304 (scope-safe + client sync)
  // =========================================================================
  describe("3. Portal snapshot ETag + 304 + scope isolation + client sync", () => {
    it("changes ETag whenever user, tenant, role, student_id, class_id, or payload changes (never false 304)", () => {
      const base = {
        tenantId: "m-1",
        userId: "u-1",
        portal: "student" as const,
        roles: ["parent"],
        studentId: "s-1",
        classId: null,
        payload: { active_student: { id: "s-1" }, notices: [] },
      };

      const tagBase = computePortalSnapshotEtag(base);
      expect(tagBase).toMatch(/^W\/"ps-[0-9a-f]{32}"$/);
      expect(matchesIfNoneMatch(tagBase, tagBase)).toBe(true);
      expect(matchesIfNoneMatch(tagBase.slice(2), tagBase)).toBe(true); // weak comparison
      expect(matchesIfNoneMatch("*", tagBase)).toBe(false); // wildcard refused on private routes

      // Different user -> different ETag
      expect(computePortalSnapshotEtag({ ...base, userId: "u-2" })).not.toBe(tagBase);
      // Different tenant -> different ETag
      expect(computePortalSnapshotEtag({ ...base, tenantId: "m-2" })).not.toBe(tagBase);
      // Different role -> different ETag
      expect(computePortalSnapshotEtag({ ...base, roles: ["student"] })).not.toBe(tagBase);
      // Different student_id param -> different ETag
      expect(computePortalSnapshotEtag({ ...base, studentId: "s-2" })).not.toBe(tagBase);
      // Different class_id param -> different ETag
      expect(computePortalSnapshotEtag({ ...base, classId: "c-1" })).not.toBe(tagBase);
      // Different portal -> different ETag
      expect(computePortalSnapshotEtag({ ...base, portal: "teacher" })).not.toBe(tagBase);
      // Different payload -> different ETag
      expect(
        computePortalSnapshotEtag({
          ...base,
          payload: { active_student: { id: "s-1" }, notices: [{ id: "n-1" }] },
        }),
      ).not.toBe(tagBase);
    });

    it("returns 200+ETag, then 304 on matching If-None-Match, and 200 (never 304) when scope changes on /api/portal/snapshot", async () => {
      vi.resetModules();

      const identityMock = vi.fn();
      const snapshotMock = vi.fn();

      vi.doMock("@/lib/portal/identity", () => ({ webIdentity: identityMock }));
      vi.doMock("@/lib/portal/snapshot", () => ({ portalSnapshot: snapshotMock }));

      const { GET } = await import("@/app/api/portal/snapshot/route");

      const payload = { active_student: { id: "stu-1" }, fees: [] };
      identityMock.mockResolvedValue({
        tenant: "m-1",
        user: { id: "u-guardian-1" },
        userRow: { role: "parent" },
        perms: { role: "parent", roles: ["parent"] },
      });
      snapshotMock.mockResolvedValue(payload);

      // 1) Initial request -> 200 with ETag and private, no-store
      const res1 = await GET(
        new Request("https://stage.example.test/api/portal/snapshot?portal=student&student_id=stu-1"),
      );
      expect(res1.status).toBe(200);
      expect(res1.headers.get("cache-control")).toBe("private, no-store");
      const etag1 = res1.headers.get("etag");
      expect(etag1).toBeTruthy();

      // 2) Same user + same params + matching If-None-Match -> 304 empty body
      const res2 = await GET(
        new Request("https://stage.example.test/api/portal/snapshot?portal=student&student_id=stu-1", {
          headers: { "If-None-Match": etag1! },
        }),
      );
      expect(res2.status).toBe(304);
      expect(res2.headers.get("cache-control")).toBe("private, no-store");
      expect(res2.headers.get("etag")).toBe(etag1);
      expect(await res2.text()).toBe("");

      // 3) Different user with SAME payload + stale If-None-Match -> 200 (NEVER 304!)
      identityMock.mockResolvedValue({
        tenant: "m-1",
        user: { id: "u-guardian-2" },
        userRow: { role: "parent" },
        perms: { role: "parent", roles: ["parent"] },
      });
      const res3 = await GET(
        new Request("https://stage.example.test/api/portal/snapshot?portal=student&student_id=stu-1", {
          headers: { "If-None-Match": etag1! },
        }),
      );
      expect(res3.status).toBe(200);
      expect(res3.headers.get("etag")).not.toBe(etag1);

      // 4) Same user, different role -> 200 (NEVER 304!)
      identityMock.mockResolvedValue({
        tenant: "m-1",
        user: { id: "u-guardian-1" },
        userRow: { role: "student" },
        perms: { role: "student", roles: ["student"] },
      });
      const res4 = await GET(
        new Request("https://stage.example.test/api/portal/snapshot?portal=student&student_id=stu-1", {
          headers: { "If-None-Match": etag1! },
        }),
      );
      expect(res4.status).toBe(200);
      expect(res4.headers.get("etag")).not.toBe(etag1);
    });

    it("supports ETag + 304 and scope isolation on mobile portal student & teacher routes", async () => {
      vi.resetModules();

      const authMock = vi.fn();
      const snapshotMock = vi.fn();

      vi.doMock("@/lib/mobile-api", async (orig) => ({
        ...(await orig<typeof import("@/lib/mobile-api")>()),
        authenticateMobileRequest: authMock,
      }));
      vi.doMock("@/lib/portal/snapshot", () => ({ portalSnapshot: snapshotMock }));

      const { GET: studentGET } = await import("@/app/api/mobile/portal/student/route");
      const { GET: teacherGET } = await import("@/app/api/mobile/portal/teacher/route");

      // Mobile Student route
      authMock.mockResolvedValue({
        ok: true,
        adminClient: {},
        ctx: {
          madrasaId: "m-1",
          userId: "u-g1",
          role: "parent",
          roles: ["parent"],
          user: { id: "u-g1" },
          userRow: { madrasa_id: "m-1", role: "parent" },
          permCtx: { status: "ACTIVE", roles: ["parent"] },
        },
      });
      snapshotMock.mockResolvedValue({ active_student: { id: "stu-1" }, fee_invoices: [] });

      const s1 = await studentGET(
        new NextRequest("https://stage.example.test/api/mobile/portal/student?student_id=stu-1"),
      );
      expect(s1.status).toBe(200);
      expect(s1.headers.get("cache-control")).toBe("private, no-store");
      const sEtag = s1.headers.get("etag");
      expect(sEtag).toBeTruthy();

      const s2 = await studentGET(
        new NextRequest("https://stage.example.test/api/mobile/portal/student?student_id=stu-1", {
          headers: { "If-None-Match": sEtag! },
        }),
      );
      expect(s2.status).toBe(304);
      expect(s2.headers.get("cache-control")).toBe("private, no-store");

      // Mobile Teacher route
      authMock.mockResolvedValue({
        ok: true,
        adminClient: {},
        ctx: {
          madrasaId: "m-1",
          userId: "u-t1",
          role: "teacher",
          roles: ["teacher"],
          user: { id: "u-t1" },
          userRow: { madrasa_id: "m-1", role: "teacher" },
          permCtx: { status: "ACTIVE", roles: ["teacher"] },
        },
      });
      snapshotMock.mockResolvedValue({ classes: [{ id: "cls-1" }], students: [] });

      const t1 = await teacherGET(
        new NextRequest("https://stage.example.test/api/mobile/portal/teacher?class_id=cls-1"),
      );
      expect(t1.status).toBe(200);
      const tEtag = t1.headers.get("etag");
      expect(tEtag).toBeTruthy();

      const t2 = await teacherGET(
        new NextRequest("https://stage.example.test/api/mobile/portal/teacher?class_id=cls-1", {
          headers: { "If-None-Match": tEtag! },
        }),
      );
      expect(t2.status).toBe(304);

      // Different class_id param -> 200, never 304
      snapshotMock.mockResolvedValue({ classes: [{ id: "cls-1" }, { id: "cls-2" }], students: [] });
      const t3 = await teacherGET(
        new NextRequest("https://stage.example.test/api/mobile/portal/teacher?class_id=cls-2", {
          headers: { "If-None-Match": tEtag! },
        }),
      );
      expect(t3.status).toBe(200);
    });

    it("sends If-None-Match from cached snapshot in initialFullSync and handles 304 without rewriting snapshot payload", async () => {
      vi.resetModules();

      const owner = "m-1:u-g1:student";
      const storedRecord: any = {
        id: "student:stu-1",
        owner,
        studentId: "stu-1",
        syncedAt: Date.now() - 120_000,
        etag: 'W/"ps-abc123"',
        data: { activeStudent: { id: "stu-1" }, students: [{ id: "stu-1" }] },
      };

      const putSpy = vi.fn(async (rec: any) => {
        Object.assign(storedRecord, rec);
      });
      const txSpy = vi.fn();

      vi.doMock("@/lib/offline-auth", () => ({
        browserSession: () => ({
          userId: "u-g1",
          madrasaId: "m-1",
          role: "parent",
          roles: ["parent"],
        }),
        ownerKey: () => owner,
        portalOwnerKey: () => owner,
        resolvePortalTypeFromRole: () => "student",
        sessionMatchesExpectedOwner: () => true,
        sessionSupportsPortal: () => true,
      }));
      vi.doMock("@/lib/syncManager", () => ({
        checkIsOnline: async () => true,
        MAX_SYNC_RETRIES: 5,
      }));
      vi.doMock("@/lib/offlineDb", () => ({
        getOfflineDb: () => ({
          portalSnapshots: {
            get: vi.fn(async () => storedRecord),
            put: putSpy,
          },
          transaction: txSpy,
          clearPrivatePortalData: vi.fn(),
        }),
        generateOfflineId: () => "id-1",
        isOutboxItemExpired: () => false,
        pruneExpiredOutboxItems: async () => {},
      }));

      const fetchSpy = vi.fn(async (_url: any, init: any) => {
        expect(init?.headers?.["If-None-Match"]).toBe('W/"ps-abc123"');
        return new Response(null, {
          status: 304,
          headers: { ETag: 'W/"ps-abc123"' },
        });
      });
      vi.stubGlobal("fetch", fetchSpy);

      const { initialFullSync } = await import("@/lib/portal-sync");
      const res = await initialFullSync("student", { studentId: "stu-1" });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(res.ok).toBe(true);
      expect(res.notModified).toBe(true);
      expect(txSpy).not.toHaveBeenCalled(); // did not rewrite full snapshot tables
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect(storedRecord.etag).toBe('W/"ps-abc123"');
    });

    it("wires notModified handling into hooks/useNetworkSync.ts so visibilitychange skips redundant refresh on 304", () => {
      const hookSrc = readSrc("hooks/useNetworkSync.ts");
      expect(hookSrc).toContain("visibilitychange");
      expect(hookSrc).toContain("!result.notModified");
    });
  });
});
