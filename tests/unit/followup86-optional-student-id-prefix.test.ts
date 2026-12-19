import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatStudentIdWithPrefix,
  normalizeStudentIdWithPrefix,
  resolveDisplayMadrasaPrefix,
  resolveMadrasaPrefix,
  resolveShowStudentIdPrefix,
} from "@/lib/madrasa-prefix";
import {
  getStudentIdNumber,
  setActiveMadrasaPrefix,
  setActiveShowStudentIdPrefix,
} from "@/lib/student-utils";
import { toPublicMadrasaInfo, toPublicMadrasaInfoFromRecord } from "@/lib/getMadrasaInfo";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  getAllMadrasasWithPrefixes: vi.fn(),
  resolveTenantByWebsiteSlug: vi.fn(),
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...actual,
    createAdminClient: mocks.createAdminClient,
  };
});

vi.mock("@/lib/madrasa-prefix-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/madrasa-prefix-server")>();
  return {
    ...actual,
    getAllMadrasasWithPrefixes: mocks.getAllMadrasasWithPrefixes,
  };
});

vi.mock("@/lib/public-website-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/public-website-server")>();
  return {
    ...actual,
    resolveTenantByWebsiteSlug: mocks.resolveTenantByWebsiteSlug,
  };
});

import { findStudentByIdentifier, isStudentPortalEmailFormat } from "@/lib/student-auth";
import { resolveRequestSubdomainScope } from "@/lib/subdomain-server";

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function makeFakeStudentAuthDb(options: {
  students: Array<Record<string, any>>;
  users?: Array<Record<string, any>>;
}) {
  const studentQueries: Array<{ filteredMadrasaId: string | null }> = [];

  return {
    studentQueries,
    from(table: string) {
      let eqMadrasaId: string | null = null;
      const runQuery = () => {
        if (table === "students") {
          studentQueries.push({ filteredMadrasaId: eqMadrasaId });
          const rows = options.students
            .filter((s) => !eqMadrasaId || s.madrasa_id === eqMadrasaId)
            .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
          return Promise.resolve({ data: rows, error: null });
        }
        if (table === "users") {
          const rows = (options.users || []).filter(
            (u) => !eqMadrasaId || u.madrasa_id === eqMadrasaId
          );
          return Promise.resolve({ data: rows, error: null });
        }
        return Promise.resolve({ data: [], error: null });
      };
      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: any) {
          if (col === "madrasa_id") {
            eqMadrasaId = String(val);
          }
          return builder;
        },
        or() {
          return builder;
        },
        order() {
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

describe("FOLLOWUP86 — Optional Student-ID prefix display toggle & subdomain-scoped login", () => {
  const originalBaseDomain = process.env.SUBDOMAIN_BASE_DOMAIN;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (originalBaseDomain === undefined) {
      delete process.env.SUBDOMAIN_BASE_DOMAIN;
    } else {
      process.env.SUBDOMAIN_BASE_DOMAIN = originalBaseDomain;
    }
  });

  describe("Part A1 — show_student_id_prefix resolution & preserved stored prefix", () => {
    it("defaults show_student_id_prefix to true (ON) when unset or absent", () => {
      expect(resolveShowStudentIdPrefix(null)).toBe(true);
      expect(resolveShowStudentIdPrefix(undefined)).toBe(true);
      expect(resolveShowStudentIdPrefix({})).toBe(true);
      expect(resolveShowStudentIdPrefix({ prefix: "MUSE" })).toBe(true);
      expect(
        resolveShowStudentIdPrefix({
          registration_no: JSON.stringify({ prefix: "MUSE" }),
        })
      ).toBe(true);
    });

    it("detects explicit false/0/'false' across direct, metadata, madrasa_info, and registration_no JSON", () => {
      expect(resolveShowStudentIdPrefix({ show_student_id_prefix: false })).toBe(false);
      expect(resolveShowStudentIdPrefix({ show_student_id_prefix: "false" })).toBe(false);
      expect(resolveShowStudentIdPrefix({ show_student_id_prefix: 0 })).toBe(false);
      expect(
        resolveShowStudentIdPrefix({ metadata: { show_student_id_prefix: false } })
      ).toBe(false);
      expect(
        resolveShowStudentIdPrefix({ madrasa_info: { show_student_id_prefix: false } })
      ).toBe(false);
      expect(
        resolveShowStudentIdPrefix({
          registration_no: JSON.stringify({ prefix: "MUSE", show_student_id_prefix: false }),
        })
      ).toBe(false);
    });

    it("returns empty display prefix when OFF while keeping stored resolveMadrasaPrefix intact", () => {
      const regJson = JSON.stringify({ prefix: "MUSE", show_student_id_prefix: false });
      const madrasaRecord = { name: "Muse Madrasa", registration_no: regJson };

      expect(resolveShowStudentIdPrefix(madrasaRecord)).toBe(false);
      expect(resolveDisplayMadrasaPrefix(madrasaRecord)).toBe("");
      // Stored prefix is NEVER erased or mutated
      expect(resolveMadrasaPrefix(madrasaRecord)).toBe("MUSE");

      const enabledRecord = {
        name: "Muse Madrasa",
        registration_no: JSON.stringify({ prefix: "MUSE", show_student_id_prefix: true }),
      };
      expect(resolveDisplayMadrasaPrefix(enabledRecord)).toBe("MUSE");
    });

    it("forwards show_student_id_prefix in public madrasa DTO helpers without leaking secrets", () => {
      const dto = toPublicMadrasaInfoFromRecord({
        id: "m1",
        name: "Jamia Muse",
        prefix: "MUSE",
        registration_no: JSON.stringify({ prefix: "MUSE", show_student_id_prefix: false }),
        metadata: { sslcommerz_store_passwd: "SECRET" },
      });
      expect(dto?.show_student_id_prefix).toBe(false);
      expect(dto?.prefix).toBe("MUSE");
      expect((dto as any).sslcommerz_store_passwd).toBeUndefined();

      const dto2 = toPublicMadrasaInfo({
        id: "m1",
        name: "Jamia Muse",
        prefix: "MUSE",
        show_student_id_prefix: false,
      } as any);
      expect(dto2?.show_student_id_prefix).toBe(false);
      expect(dto2?.prefix).toBe("MUSE");
    });
  });

  describe("Part A2 — Render-time student ID formatting (ON vs OFF)", () => {
    it("formats with prefix when ON and strips prefix cleanly when OFF (bare digits)", () => {
      expect(formatStudentIdWithPrefix("MUSE", "480001")).toBe("MUSE-480001");
      expect(formatStudentIdWithPrefix("", "480001")).toBe("480001");

      expect(normalizeStudentIdWithPrefix("MUSE-480001", "MUSE")).toBe("MUSE-480001");
      expect(normalizeStudentIdWithPrefix("MUSE-480001", "")).toBe("480001");
      expect(normalizeStudentIdWithPrefix("MUSE480025", "")).toBe("480025");
      expect(normalizeStudentIdWithPrefix("AHM-MUSE-480025", "")).toBe("480025");
      expect(normalizeStudentIdWithPrefix("480001", "")).toBe("480001");
    });

    it("getStudentIdNumber returns MUSE-480001 when ON and 480001 when OFF (without mutating student)", () => {
      const student = {
        id: "stu-1",
        student_id: "MUSE-480001",
        student_id_code: "MUSE-480001",
        madrasa_prefix: "MUSE",
        created_at: "2026-01-01T00:00:00Z",
      };

      expect(getStudentIdNumber(student, [student], "MUSE")).toBe("MUSE-480001");
      expect(getStudentIdNumber(student, [student], "")).toBe("480001");
      expect(getStudentIdNumber(student, [student], "MUSE", { showPrefix: false })).toBe("480001");

      const offStudent = {
        ...student,
        show_student_id_prefix: false,
      };
      // Even if a caller forwards "MUSE" or leaves prefix undefined, student.show_student_id_prefix=false yields bare code
      expect(getStudentIdNumber(offStudent, [offStudent], "MUSE")).toBe("480001");
      expect(getStudentIdNumber(offStudent, [offStudent])).toBe("480001");
      // Original stored object remains untouched
      expect(student.student_id).toBe("MUSE-480001");
    });

    it("does not leak active prefix cache on server side", () => {
      setActiveShowStudentIdPrefix(false);
      setActiveMadrasaPrefix("MUSE");
      const generated = getStudentIdNumber(
        { id: "stu-9", created_at: "2026-01-01T00:00:00Z" },
        undefined,
        ""
      );
      expect(generated).toMatch(/^\d+$/);
      expect(generated).not.toContain("MUSE");
    });
  });

  describe("Part A3 — Settings toggle UI & render-path wiring coverage", () => {
    it("renders Bengali switch and explanatory note in SettingsClient and saves via tenant.ts without new top-level keys", () => {
      const settingsSrc = readWorkspaceFile("app/dashboard/settings/SettingsClient.tsx");
      const tenantSrc = readWorkspaceFile("app/actions/tenant.ts");

      expect(settingsSrc).toContain("ছাত্র আইডিতে মাদ্রাসার prefix দেখাবে");
      expect(settingsSrc).toContain("showStudentIdPrefix");
      expect(settingsSrc).toContain("480001");
      expect(tenantSrc).toContain("show_student_id_prefix");
      expect(tenantSrc).not.toContain("patchTenantJson");
    });

    it("honours show_student_id_prefix across Students, ID Card, Certificate, Portal, Health, and Amal views", () => {
      const filesToCheck = [
        "lib/sessions.ts",
        "app/actions/students.ts",
        "lib/portal/identity.ts",
        "lib/portal-data.ts",
        "app/portal/layout.tsx",
        "app/portal/PortalShell.tsx",
        "lib/student-health/staff.ts",
        "app/dashboard/students/StudentsListClient.tsx",
        "app/dashboard/students/[id]/StudentProfileClient.tsx",
        "app/dashboard/students/[id]/edit/EditStudentForm.tsx",
        "app/dashboard/academic/id-cards/IdCardClient.tsx",
        "app/components/StudentIdCardTemplate.tsx",
        "app/components/DigitalIdCardView.tsx",
        "app/components/CertificateDocumentView.tsx",
        "app/dashboard/academic/certificates/CertificateClient.tsx",
        "app/dashboard/academic/amal-tracker/AmalTrackerClient.tsx",
        "components/common/StudentSearchSelector.tsx",
      ];

      for (const rel of filesToCheck) {
        const src = readWorkspaceFile(rel);
        expect(src, `${rel} should reference show_student_id_prefix / showPrefix`).toMatch(
          /show_student_id_prefix|showStudentIdPrefix|showPrefix|getDisplayMadrasaPrefixById|resolveShowStudentIdPrefix|getStudentIdNumber/
        );
      }

      // Ensure provisioning still keeps auto-generating stored prefixes
      const provSrc = readWorkspaceFile("lib/madrasa-provisioning.ts");
      expect(provSrc).toContain("generateSuggestedPrefix");
      expect(provSrc).toContain("findUniquePrefix");
    });
  });

  describe("Part B — Tenant-subdomain scoped bare-number login & cross-tenant isolation", () => {
    const mMuse = { id: "m-muse", name: "Madrasa Muse", prefix: "MUSE" };
    const mAhm = { id: "m-ahm", name: "Madrasa Ahmadia", prefix: "AHM" };
    const testStudents = [
      { id: "ahm-s1", madrasa_id: "m-ahm", first_name: "Ahm 1", created_at: "2026-01-01T00:00:00Z" },
      { id: "ahm-s2", madrasa_id: "m-ahm", first_name: "Ahm 2", created_at: "2026-01-02T00:00:00Z" },
      { id: "ahm-s3", madrasa_id: "m-ahm", first_name: "Ahm 3", created_at: "2026-01-03T00:00:00Z" },
      { id: "muse-s1", madrasa_id: "m-muse", first_name: "Muse 1", created_at: "2026-01-04T00:00:00Z" },
      { id: "muse-s2", madrasa_id: "m-muse", first_name: "Muse 2", created_at: "2026-01-05T00:00:00Z" },
    ];

    beforeEach(() => {
      mocks.getAllMadrasasWithPrefixes.mockResolvedValue([mAhm, mMuse]);
    });

    it("rejects bare numbers (English & Bengali digits) while scoping prefixed IDs strictly to subdomainMadrasaId", async () => {
      const db = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(db);

      // FOLLOWUP156: bare numbers without prefix are rejected even on a tenant subdomain
      expect(await findStudentByIdentifier("480002", { subdomainMadrasaId: "m-muse" })).toBeNull();
      expect(await findStudentByIdentifier("৪৮০০০২", { subdomainMadrasaId: "m-muse" })).toBeNull();
      expect(db.studentQueries).toHaveLength(0);

      // Prefixed ID (English & Bengali digits) resolves strictly within subdomainMadrasaId
      const resEn = await findStudentByIdentifier("MUSE-480002", { subdomainMadrasaId: "m-muse" });
      expect(resEn).not.toBeNull();
      expect(resEn?.madrasaId).toBe("m-muse");
      expect(resEn?.student.id).toBe("muse-s2");
      expect(resEn?.canonicalStudentId).toBe("MUSE480002");
      expect(resEn?.portalEmail).toBe("student_muse480002@qawmi.app");
      expect(db.studentQueries).toEqual([{ filteredMadrasaId: "m-muse" }]);

      const dbBn = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(dbBn);
      const resBn = await findStudentByIdentifier("MUSE-৪৮০০০২", { subdomainMadrasaId: "m-muse" });
      expect(resBn?.madrasaId).toBe("m-muse");
      expect(resBn?.student.id).toBe("muse-s2");
    });

    it("allows same-tenant prefixed ID and legacy portal emails even when prefix display toggle is OFF", async () => {
      const db = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(db);

      const byPrefixed = await findStudentByIdentifier("MUSE-480002", {
        subdomainMadrasaId: "m-muse",
      });
      expect(byPrefixed?.madrasaId).toBe("m-muse");
      expect(byPrefixed?.student.id).toBe("muse-s2");

      const byHyphenEmail = await findStudentByIdentifier("muse-480002@qawmi.app", {
        subdomainMadrasaId: "m-muse",
      });
      expect(byHyphenEmail?.madrasaId).toBe("m-muse");
      expect(byHyphenEmail?.student.id).toBe("muse-s2");
      expect(byHyphenEmail?.candidateEmails).toContain("muse-480002@qawmi.app");
      expect(byHyphenEmail?.candidateEmails).toContain("student_muse480002@qawmi.app");

      const byCanonicalEmail = await findStudentByIdentifier("student_muse480002@qawmi.app", {
        subdomainMadrasaId: "m-muse",
      });
      expect(byCanonicalEmail?.madrasaId).toBe("m-muse");
      expect(byCanonicalEmail?.student.id).toBe("muse-s2");
    });

    it("rejects cross-tenant explicit prefix IDs and cross-tenant portal emails on a tenant subdomain", async () => {
      const db = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(db);

      expect(
        await findStudentByIdentifier("AHM-480002", { subdomainMadrasaId: "m-muse" })
      ).toBeNull();
      expect(
        await findStudentByIdentifier("ahm-480002@qawmi.app", { subdomainMadrasaId: "m-muse" })
      ).toBeNull();
      expect(
        await findStudentByIdentifier("student_ahm480002@qawmi.app", {
          subdomainMadrasaId: "m-muse",
        })
      ).toBeNull();
      // Should reject before querying students at all
      expect(db.studentQueries).toHaveLength(0);
    });

    it("NEVER falls back to an all-tenants scan when a prefixed ID does not exist in the subdomain tenant", async () => {
      // Student #3 (480003) exists in m-ahm, NOT in m-muse (which only has 2 students)
      const db = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(db);

      const res = await findStudentByIdentifier("MUSE-480003", { subdomainMadrasaId: "m-muse" });
      expect(res).toBeNull();
      // Only queried m-muse; never ran an unfiltered fallback query
      expect(db.studentQueries).toEqual([{ filteredMadrasaId: "m-muse" }]);
    });

    it("fails closed on unknown tenant subdomains without scanning students", async () => {
      const db = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(db);

      const res = await findStudentByIdentifier("480001", {
        subdomainMadrasaId: null,
        isTenantSubdomain: true,
      });
      expect(res).toBeNull();
      expect(db.studentQueries).toHaveLength(0);
    });

    it("preserves unscoped main-domain prefix routing and fallback behavior when subdomainMadrasaId is omitted", async () => {
      const db = makeFakeStudentAuthDb({ students: testStudents });
      mocks.createAdminClient.mockResolvedValue(db);

      const ahmRes = await findStudentByIdentifier("AHM-480003");
      expect(ahmRes?.madrasaId).toBe("m-ahm");
      expect(ahmRes?.student.id).toBe("ahm-s3");

      const museRes = await findStudentByIdentifier("MUSE-480002");
      expect(museRes?.madrasaId).toBe("m-muse");
      expect(museRes?.student.id).toBe("muse-s2");

      const legacyEmailRes = await findStudentByIdentifier("muse-480002@qawmi.app");
      expect(legacyEmailRes?.madrasaId).toBe("m-muse");
      expect(legacyEmailRes?.student.id).toBe("muse-s2");
    });

    it("distinguishes student portal emails from teacher/staff emails", () => {
      expect(isStudentPortalEmailFormat("muse-480004@qawmi.app")).toBe(true);
      expect(isStudentPortalEmailFormat("student_muse480004@qawmi.app")).toBe(true);
      expect(isStudentPortalEmailFormat("480004@qawmi.app")).toBe(true);
      expect(isStudentPortalEmailFormat("teacher_01712345678@qawmi.app")).toBe(false);
      expect(isStudentPortalEmailFormat("admin@qawmi.app")).toBe(false);
    });

    it("resolveRequestSubdomainScope resolves tenant subdomain vs main domain from request headers", async () => {
      process.env.SUBDOMAIN_BASE_DOMAIN = "qawmierp.shop";
      mocks.resolveTenantByWebsiteSlug.mockResolvedValue({
        madrasaId: "m-muse",
        madrasaName: "Jamia Muse",
        slug: "muse",
        publicEnabled: true,
      });

      const tenantHeaders = new Headers({ host: "muse.qawmierp.shop" });
      const tenantScope = await resolveRequestSubdomainScope(tenantHeaders);
      expect(tenantScope).toEqual({
        isTenantSubdomain: true,
        slug: "muse",
        madrasaId: "m-muse",
      });

      const mainHeaders = new Headers({ host: "qawmierp.shop" });
      const mainScope = await resolveRequestSubdomainScope(mainHeaders);
      expect(mainScope).toEqual({
        isTenantSubdomain: false,
        slug: null,
        madrasaId: null,
      });

      const platformHeaders = new Headers({ host: "platform.qawmierp.shop" });
      const platformScope = await resolveRequestSubdomainScope(platformHeaders);
      expect(platformScope).toEqual({
        isTenantSubdomain: false,
        slug: null,
        madrasaId: null,
      });
    });

    it("all login entry points pass subdomain scope into findStudentByIdentifier", () => {
      const entryPoints = [
        "app/actions/auth.ts",
        "app/api/auth/login/route.ts",
        "app/api/mobile/auth/login/route.ts",
      ];

      for (const rel of entryPoints) {
        const src = readWorkspaceFile(rel);
        expect(src, `${rel} should resolve subdomain scope`).toContain(
          "resolveRequestSubdomainScope"
        );
        expect(src, `${rel} should pass subdomainMadrasaId`).toContain("subdomainMadrasaId:");
        expect(src, `${rel} should fail closed on cross-tenant student portal emails`).toContain(
          "isStudentPortalEmailFormat"
        );
      }
    });
  });
});
