import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

// In-memory store backing `@/lib/structured-config` (`madrasa_settings`)
const settingsStore = new Map<string, any>();

function settingMapKey(madrasaId: string, namespace: string, settingKey: string) {
  return `${madrasaId}::${namespace}::${settingKey}`;
}

let mockMadrasaId = "mad-1";
let mockUserId = "user-admin-1";
let mockPermAllowed = true;
let mockStudents: Array<Record<string, any>> = [];

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: async (
    madrasaId: string,
    namespace: string,
    settingKey: string
  ) => {
    const key = settingMapKey(madrasaId, namespace, settingKey);
    if (!settingsStore.has(key)) {
      return { found: false, value: null };
    }
    return { found: true, value: structuredClone(settingsStore.get(key)) };
  },
  saveStructuredMadrasaSetting: async (
    madrasaId: string,
    namespace: string,
    settingKey: string,
    value: unknown
  ) => {
    const key = settingMapKey(madrasaId, namespace, settingKey);
    settingsStore.set(key, structuredClone(value));
    return { ok: true };
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
  createAdminClient: async () => ({}),
  getAuthUser: async () => (mockUserId ? { id: mockUserId, email: "admin@test.local" } : null),
  getWebAppSession: async () =>
    mockUserId && mockMadrasaId
      ? {
          user: { id: mockUserId, email: "admin@test.local" },
          session: { madrasa_id: mockMadrasaId },
        }
      : null,
}));

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: async () =>
    mockPermAllowed
      ? {
          allowed: true,
          context: {
            role: "admin",
            profile: { fullName: "মুহতামিম সাহেব" },
          },
        }
      : {
          allowed: false,
          error: "কিতাব মডিউলের সেটিংস পরিবর্তন করার অনুমতি আপনার নেই।",
        },
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => {}),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: async () => mockMadrasaId || null,
  getStudents: async () => mockStudents,
}));

// Import modules under test AFTER mocks
import { KITAB_INCLUDE_HIFZ_LABEL_BN } from "@/lib/kitab-labels";
import {
  MODULE_SCOPE_NAMESPACE,
  MODULE_SCOPE_SETTING_KEY,
  filterKitabStudents,
  getKitabIncludeHifz,
  getModuleClassScopeSettings,
  isHifzStudentForKitab,
  normalizeModuleClassScopeSettings,
  saveKitabIncludeHifz,
  saveModuleClassScope,
} from "@/lib/module-scope";
import {
  getKitabIncludeHifzAction,
  saveKitabIncludeHifzAction,
} from "@/app/actions/module-scope";
import { getKitabStudents } from "@/app/actions/kitab";

const REPO_ROOT = process.cwd();
function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

const SAMPLE_STUDENTS = [
  { id: "st-kitab-1", first_name: "আব্দুল্লাহ", class_name: "মীযান জামাত", department: "কিতাব" },
  { id: "st-kitab-2", first_name: "আব্দুর রহমান", classes: { name: "হেদায়া আউয়াল" }, section: "সাধারণ" },
  { id: "st-hifz-bn", first_name: "ইব্রাহিম", class_name: "হিফজ বিভাগ", department: "হিফজ" },
  { id: "st-hifz-en", first_name: "ইউসুফ", classes: { name: "Hifz Group A" } },
  { id: "st-hifz-dept", first_name: "ইসমাইল", class_name: "মক্তব ৩য়", department: "Hifz" },
  { id: "st-hifz-sec", first_name: "হামজা", class_name: "নাজেরা", section: "হিফজ শাখা" },
];

describe("FOLLOWUP115 — Per-tenant Kitab Hifz inclusion setting (kitab_include_hifz)", () => {
  beforeEach(() => {
    settingsStore.clear();
    mockMadrasaId = "mad-1";
    mockUserId = "user-admin-1";
    mockPermAllowed = true;
    mockStudents = SAMPLE_STUDENTS.map((s) => ({ ...s }));
  });

  describe("Pure helpers in lib/module-scope.ts", () => {
    it("defaults kitab_include_hifz to false when unset or non-boolean", () => {
      expect(normalizeModuleClassScopeSettings(null).kitab_include_hifz).toBe(false);
      expect(normalizeModuleClassScopeSettings({}).kitab_include_hifz).toBe(false);
      expect(
        normalizeModuleClassScopeSettings({ kitab_include_hifz: "true" }).kitab_include_hifz
      ).toBe(false);
      expect(
        normalizeModuleClassScopeSettings({ kitab_include_hifz: false }).kitab_include_hifz
      ).toBe(false);
      expect(
        normalizeModuleClassScopeSettings({ kitab_include_hifz: true }).kitab_include_hifz
      ).toBe(true);
    });

    it("detects Hifz students by class_name, nested classes.name (object or array), department, or section", () => {
      expect(isHifzStudentForKitab({ class_name: "মীযান জামাত" })).toBe(false);
      expect(isHifzStudentForKitab({ class_name: "হিফজ বিভাগ" })).toBe(true);
      expect(isHifzStudentForKitab({ classes: { name: "HIFZ Batch" } })).toBe(true);
      expect(isHifzStudentForKitab({ classes: [{ name: "হিফজুল কুরআন" }] })).toBe(true);
      expect(isHifzStudentForKitab({ class_name: "জেনারেল", department: "Hifz" })).toBe(true);
      expect(isHifzStudentForKitab({ class_name: "জেনারেল", section: "হিফজ" })).toBe(true);
    });

    it("excludes Hifz students when OFF and preserves 0-student fallback when all students are Hifz", () => {
      const filtered = filterKitabStudents(SAMPLE_STUDENTS, false);
      expect(filtered.map((s) => s.id)).toEqual(["st-kitab-1", "st-kitab-2"]);

      const onlyHifz = SAMPLE_STUDENTS.filter((s) => s.id.startsWith("st-hifz"));
      expect(onlyHifz.length).toBe(4);
      // 0-student fallback: returns all students rather than an empty list
      expect(filterKitabStudents(onlyHifz, false).map((s) => s.id)).toEqual(
        onlyHifz.map((s) => s.id)
      );
    });

    it("returns all students including Hifz without filtering when ON", () => {
      const included = filterKitabStudents(SAMPLE_STUDENTS, true);
      expect(included.map((s) => s.id)).toEqual(SAMPLE_STUDENTS.map((s) => s.id));
    });
  });

  describe("Settings store round-trip and per-tenant isolation", () => {
    it("persists kitab_include_hifz in madrasa_settings (module_scope/module_scope) while preserving Noorani/Hifz class scopes", async () => {
      // Unset defaults to false
      expect(await getKitabIncludeHifz("mad-1")).toBe(false);

      // Existing Noorani & Hifz class scopes
      await saveModuleClassScope("mad-1", "noorani", ["cls-n1"], "user-admin-1");
      await saveModuleClassScope("mad-1", "hifz", ["cls-h1"], "user-admin-1");

      // Turn ON kitab_include_hifz for mad-1
      const savedOn = await saveKitabIncludeHifz("mad-1", true, "user-admin-1");
      expect(savedOn.ok).toBe(true);
      expect(savedOn.kitab_include_hifz).toBe(true);

      // Verify exact storage namespace & key and preserved class scopes
      const rawStored = settingsStore.get(
        settingMapKey("mad-1", MODULE_SCOPE_NAMESPACE, MODULE_SCOPE_SETTING_KEY)
      );
      expect(rawStored).toEqual({
        noorani_class_ids: ["cls-n1"],
        hifz_class_ids: ["cls-h1"],
        kitab_include_hifz: true,
      });

      // Round-trip read
      expect(await getKitabIncludeHifz("mad-1")).toBe(true);

      // Other tenant stays default OFF (strict per-tenant isolation)
      expect(await getKitabIncludeHifz("mad-2")).toBe(false);

      // Subsequent Noorani scope edit MUST NOT wipe kitab_include_hifz
      await saveModuleClassScope("mad-1", "noorani", ["cls-n1", "cls-n2"], "user-admin-1");
      const fullAfter = await getModuleClassScopeSettings("mad-1");
      expect(fullAfter).toEqual({
        noorani_class_ids: ["cls-n1", "cls-n2"],
        hifz_class_ids: ["cls-h1"],
        kitab_include_hifz: true,
      });

      // Turn OFF again
      const savedOff = await saveKitabIncludeHifz("mad-1", false, "user-admin-1");
      expect(savedOff.ok).toBe(true);
      expect(await getKitabIncludeHifz("mad-1")).toBe(false);
    });
  });

  describe("getKitabStudents() and server actions end-to-end", () => {
    it("setting unset / OFF: getKitabStudents excludes Hifz students and keeps 0-student fallback", async () => {
      const students = await getKitabStudents();
      expect(students.map((s: any) => s.id)).toEqual(["st-kitab-1", "st-kitab-2"]);

      // All-Hifz fallback preserved when setting is OFF
      mockStudents = SAMPLE_STUDENTS.filter((s) => s.id.startsWith("st-hifz"));
      const fallbackStudents = await getKitabStudents();
      expect(fallbackStudents.map((s: any) => s.id)).toEqual(
        mockStudents.map((s) => s.id)
      );
    });

    it("toggle save ON -> persists -> getKitabStudents returns all students including Hifz", async () => {
      const before = await getKitabIncludeHifzAction();
      expect(before).toEqual({ includeHifz: false, canEdit: true });

      const saveRes = await saveKitabIncludeHifzAction(true);
      expect(saveRes).toEqual({ success: true, includeHifz: true });

      const after = await getKitabIncludeHifzAction();
      expect(after).toEqual({ includeHifz: true, canEdit: true });

      const students = await getKitabStudents();
      expect(students.map((s: any) => s.id)).toEqual(SAMPLE_STUDENTS.map((s) => s.id));

      // Toggle back OFF -> Hifz students excluded again
      const offRes = await saveKitabIncludeHifzAction(false);
      expect(offRes).toEqual({ success: true, includeHifz: false });

      const filteredAgain = await getKitabStudents();
      expect(filteredAgain.map((s: any) => s.id)).toEqual(["st-kitab-1", "st-kitab-2"]);
    });

    it("enforces admin/settings permission guard on toggle read & save", async () => {
      mockPermAllowed = false;

      const state = await getKitabIncludeHifzAction();
      expect(state).toEqual({ includeHifz: false, canEdit: false });

      const denied = await saveKitabIncludeHifzAction(true);
      expect(denied.error).toBeTruthy();
      expect(denied.success).toBeUndefined();

      // Setting was NOT mutated
      expect(await getKitabIncludeHifz("mad-1")).toBe(false);
    });
  });

  describe("UI integration & single-source-of-truth contract", () => {
    it("places the exact Bengali toggle inside dashboard kitab page gated by canEditKitabSettings", () => {
      expect(KITAB_INCLUDE_HIFZ_LABEL_BN).toBe(
        "হিফজ শিক্ষার্থীদেরও কিতাব তালিকায় দেখান"
      );

      const kitabPage = readRepoFile("app/dashboard/kitab/page.tsx");
      const kitabClient = readRepoFile("components/kitab/KitabDashboardClient.tsx");
      const kitabActions = readRepoFile("app/actions/kitab.ts");

      expect(kitabPage).toContain("getKitabIncludeHifzAction");
      expect(kitabPage).toContain("initialIncludeHifz={kitabScope.includeHifz}");
      expect(kitabPage).toContain("canEditKitabSettings={kitabScope.canEdit}");

      expect(kitabClient).toContain("KITAB_INCLUDE_HIFZ_LABEL_BN");
      expect(kitabClient).toContain("@/lib/kitab-labels");
      expect(kitabClient).not.toContain("@/lib/module-scope");
      expect(kitabClient).toContain("canEditKitabSettings");
      expect(kitabClient).toContain("saveKitabIncludeHifzAction");

      const moduleScopeSrc = readRepoFile("lib/module-scope.ts");
      expect(moduleScopeSrc).not.toContain("KITAB_INCLUDE_HIFZ_LABEL_BN");

      // Single source of truth: app/actions/kitab.ts delegates to filterKitabStudents
      expect(kitabActions).toContain("filterKitabStudents");
      expect(kitabActions).toContain("getKitabIncludeHifz");
      expect(kitabActions).not.toContain('clsName.includes("hifz")');
    });

    it("confirms no duplicate hardcoded Hifz exclusion filter exists in teacher-portal or teacher kitab API", () => {
      const teacherKitabPage = readRepoFile("app/teacher-portal/kitab/page.tsx");
      const teacherKitabClient = readRepoFile("app/teacher-portal/kitab/KitabEntryClient.tsx");
      const saveKitabApi = readRepoFile("app/api/teacher/save-kitab/route.ts");

      for (const src of [teacherKitabPage, teacherKitabClient, saveKitabApi]) {
        expect(src).not.toMatch(/includes\(["']hifz["']\)/i);
        expect(src).not.toMatch(/includes\(["']হিফজ["']\)/);
      }
    });
  });
});
