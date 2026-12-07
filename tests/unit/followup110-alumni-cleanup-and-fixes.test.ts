import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mocks = vi.hoisted(() => ({
  writeGuard: vi.fn(),
  createClient: vi.fn(),
  getAuthUser: vi.fn(),
  getAuthMadrasaId: vi.fn(),
  getMadrasaMetadata: vi.fn(),
  saveMadrasaMetadata: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: mocks.writeGuard,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
  getAuthUser: mocks.getAuthUser,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: mocks.getAuthMadrasaId,
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: mocks.getMadrasaMetadata,
  saveMadrasaMetadata: mocks.saveMadrasaMetadata,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));

import * as alumniLib from "@/lib/alumni";
import {
  buildAlumniCsvRows,
  computeAlumniKpis,
  getAlumniInitials,
  getAlumniOccupationLabelBn,
  parseAlumniGraduationYear,
  sortAlumniMembers,
  type AlumniMember,
} from "@/lib/alumni";
import {
  bulkUpdateAlumni,
  deleteAlumniMember,
  getAlumniMemberById,
  getAlumniMembers,
  saveAlumniMember,
  toggleArchiveAlumniMember,
} from "@/app/actions/alumni";

function makeMember(overrides: Partial<AlumniMember> & { id: string }): AlumniMember {
  return {
    madrasa_id: "madrasa-a",
    name_bn: "মাওলানা আব্দুর রহমান",
    graduation_type: "DAWRA_HADITH",
    graduation_year_ce: "২০২২",
    phone: "01700000001",
    present_address: "",
    permanent_address: "",
    current_occupation_type: "IMAM_KHATIB",
    designation_title: "",
    institution_or_org: "",
    is_active_donor: false,
    mahfil_invite_preferred: false,
    willing_to_mentor: false,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("FOLLOWUP110 — Alumni fake-data removal & bug fixes", () => {
  let metadataStore: Record<string, Record<string, any>>;

  beforeEach(() => {
    vi.clearAllMocks();
    metadataStore = {
      "madrasa-a": {},
      "madrasa-b": {
        alumni: [
          makeMember({
            id: "alm_b_01",
            madrasa_id: "madrasa-b",
            name_bn: "হাফেজ ইউসুফ",
            phone: "01800000099",
          }),
        ],
      },
      default_madrasa_id: {
        alumni: [
          makeMember({
            id: "alm_default_leak",
            madrasa_id: "default_madrasa_id",
            name_bn: "লিকেজ সদস্য",
            phone: "01900000000",
          }),
        ],
      },
    };

    mocks.writeGuard.mockResolvedValue({
      allowed: true,
      userId: "user-1",
      madrasaId: "madrasa-a",
    });
    mocks.createClient.mockResolvedValue({});
    mocks.getAuthUser.mockResolvedValue({ id: "user-1" });
    mocks.getAuthMadrasaId.mockResolvedValue("madrasa-a");
    mocks.getMadrasaMetadata.mockImplementation(async (tenantId: string) => {
      return structuredClone(metadataStore[tenantId] || {});
    });
    mocks.saveMadrasaMetadata.mockImplementation(
      async (tenantId: string, meta: Record<string, any>) => {
        metadataStore[tenantId] = structuredClone(meta);
        return true;
      },
    );
  });

  describe("PART 1 — Zero fabricated seed & no resurrection", () => {
    it("(1) empty tenant getAlumniMembers returns [] and NEVER calls saveMadrasaMetadata", async () => {
      const list = await getAlumniMembers();
      expect(list).toEqual([]);
      expect(mocks.saveMadrasaMetadata).not.toHaveBeenCalled();
      expect(metadataStore["madrasa-a"].alumni).toBeUndefined();
    });

    it("(2) deleting seed-shaped records permanently removes them — next read stays empty (no resurrection)", async () => {
      metadataStore["madrasa-a"] = {
        alumni: [
          makeMember({
            id: "alm_madras_01",
            name_bn: "মাওলানা মুফতি আব্দুল্লাহ আল-মামুন",
            phone: "01711223344",
          }),
          makeMember({
            id: "alm_madras_02",
            name_bn: "হাফেজ ক্বারী যুবায়ের আহমদ",
            phone: "01819887766",
          }),
          makeMember({
            id: "alm_madras_03",
            name_bn: "মাওলানা তাওহীদুল ইসলাম",
            phone: "01923456789",
          }),
        ],
      };

      expect((await deleteAlumniMember("alm_madras_01")).success).toBe(true);
      expect((await deleteAlumniMember("alm_madras_02")).success).toBe(true);
      expect((await deleteAlumniMember("alm_madras_03")).success).toBe(true);

      mocks.saveMadrasaMetadata.mockClear();
      const afterRead = await getAlumniMembers();
      expect(afterRead).toEqual([]);
      expect(mocks.saveMadrasaMetadata).not.toHaveBeenCalled();
    });

    it("completely removes getDefaultAlumniSeed and getAlumniStats from lib/alumni.ts and removes all callers", () => {
      expect("getDefaultAlumniSeed" in alumniLib).toBe(false);
      expect("getAlumniStats" in alumniLib).toBe(false);

      const repoRoot = process.cwd();
      const offenders: string[] = [];
      function walk(dir: string) {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
            const content = fs.readFileSync(full, "utf8");
            if (content.includes("getDefaultAlumniSeed")) {
              offenders.push(path.relative(repoRoot, full));
            }
          }
        }
      }
      for (const root of ["app", "components", "lib"]) {
        walk(path.join(repoRoot, root));
      }
      expect(offenders).toEqual([]);
    });
  });

  describe("PART 2 & B3 — No fabricated form/server defaults + email & address persistence", () => {
    it("saves empty blood_group, graduation years, designation, and false opt-ins when omitted", async () => {
      const res = await saveAlumniMember({
        name_bn: "মাওলানা সাঈদ আহমদ",
        phone: "01712345678",
        graduation_type: "DAWRA_HADITH",
      });
      expect(res.success).toBe(true);
      expect(res.member).toBeDefined();
      expect(res.member?.blood_group).toBe("");
      expect(res.member?.graduation_year_hijri).toBe("");
      expect(res.member?.graduation_year_ce).toBe("");
      expect(res.member?.designation_title).toBe("");
      expect(res.member?.mahfil_invite_preferred).toBe(false);
      expect(res.member?.willing_to_mentor).toBe(false);
      expect(res.member?.is_active_donor).toBe(false);
    });

    it("persists email, present_address, and permanent_address on create and update (B3)", async () => {
      const created = await saveAlumniMember({
        name_bn: "হাফেজ কামরুল ইসলাম",
        phone: "01811112222",
        graduation_type: "HIFZ_COMPLETION",
        email: "kamrul@example.org",
        present_address: "মোহাম্মদপুর, ঢাকা",
        permanent_address: "লাকসাম, কুমিল্লা",
      });
      expect(created.success).toBe(true);
      expect(created.member?.email).toBe("kamrul@example.org");
      expect(created.member?.present_address).toBe("মোহাম্মদপুর, ঢাকা");
      expect(created.member?.permanent_address).toBe("লাকসাম, কুমিল্লা");

      const updated = await saveAlumniMember({
        id: created.id,
        name_bn: "হাফেজ কামরুল ইসলাম",
        phone: "01811112222",
        graduation_type: "HIFZ_COMPLETION",
        email: "kamrul.new@example.org",
        present_address: "উত্তরা, ঢাকা",
        permanent_address: "দাউদকান্দি, কুমিল্লা",
      });
      expect(updated.success).toBe(true);

      const loaded = await getAlumniMemberById(created.id!);
      expect(loaded?.email).toBe("kamrul.new@example.org");
      expect(loaded?.present_address).toBe("উত্তরা, ঢাকা");
      expect(loaded?.permanent_address).toBe("দাউদকান্দি, কুমিল্লা");
    });
  });

  describe("B2 — Bangla-digit graduation year sorting", () => {
    it("(3) sorts Bangla and English graduation years properly in YEAR_ASC and YEAR_DESC with missing/0 always last", () => {
      expect(parseAlumniGraduationYear("২০২২")).toBe(2022);
      expect(parseAlumniGraduationYear("2019")).toBe(2019);
      expect(parseAlumniGraduationYear("২০২৪ ইংরেজি")).toBe(2024);
      expect(parseAlumniGraduationYear("০")).toBeNull();
      expect(parseAlumniGraduationYear("0")).toBeNull();
      expect(parseAlumniGraduationYear("")).toBeNull();

      const members: AlumniMember[] = [
        makeMember({ id: "y-empty", graduation_year_ce: "" }),
        makeMember({ id: "y-2024", graduation_year_ce: "২০২৪" }),
        makeMember({ id: "y-zero", graduation_year_ce: "০" }),
        makeMember({ id: "y-2019", graduation_year_ce: "২০১৯" }),
        makeMember({ id: "y-2022", graduation_year_ce: "২০২২" }),
        makeMember({ id: "y-2020-en", graduation_year_ce: "2020" }),
      ];

      const asc = sortAlumniMembers(members, "YEAR_ASC").map((m) => m.id);
      expect(asc.slice(0, 4)).toEqual(["y-2019", "y-2020-en", "y-2022", "y-2024"]);
      expect(new Set(asc.slice(4))).toEqual(new Set(["y-empty", "y-zero"]));

      const desc = sortAlumniMembers(members, "YEAR_DESC").map((m) => m.id);
      expect(desc.slice(0, 4)).toEqual(["y-2024", "y-2022", "y-2020-en", "y-2019"]);
      expect(new Set(desc.slice(4))).toEqual(new Set(["y-empty", "y-zero"]));
    });
  });

  describe("B4 — No default_madrasa_id fallback & protected getAlumniMemberById", () => {
    it("(5) when tenant cannot be resolved (empty or default_madrasa_id), reads return empty/null and NEVER leak default bucket data; writes are rejected", async () => {
      mocks.writeGuard.mockResolvedValue({
        allowed: true,
        userId: "user-orphan",
        madrasaId: "",
      });
      mocks.getAuthMadrasaId.mockResolvedValue("");

      const members = await getAlumniMembers();
      expect(members).toEqual([]);
      expect(mocks.getMadrasaMetadata).not.toHaveBeenCalledWith("default_madrasa_id");

      const byId = await getAlumniMemberById("alm_default_leak");
      expect(byId).toBeNull();

      const saveRes = await saveAlumniMember({
        name_bn: "টেস্ট",
        phone: "01700000000",
        graduation_type: "OTHER",
      });
      expect(saveRes.success).toBeUndefined();
      expect(saveRes.error).toBeTruthy();
      expect(mocks.saveMadrasaMetadata).not.toHaveBeenCalled();

      // Explicit default_madrasa_id returned by session/helper is also blocked
      mocks.writeGuard.mockResolvedValue({
        allowed: true,
        userId: "user-orphan",
        madrasaId: "default_madrasa_id",
      });
      expect(await getAlumniMembers()).toEqual([]);
      expect(await getAlumniMemberById("alm_default_leak")).toBeNull();
      expect((await deleteAlumniMember("alm_default_leak")).error).toBeTruthy();
      expect((await toggleArchiveAlumniMember("alm_default_leak", true)).error).toBeTruthy();
      expect((await bulkUpdateAlumni(["alm_default_leak"], { is_archived: true })).error).toBeTruthy();
    });

    it("getAlumniMemberById enforces auth guard and returns null for another tenant's member id", async () => {
      // Authenticated as madrasa-a trying to read madrasa-b's member
      const crossTenant = await getAlumniMemberById("alm_b_01");
      expect(crossTenant).toBeNull();

      // Unauthenticated / denied guard
      mocks.writeGuard.mockResolvedValue({
        allowed: false,
        error: "লগইন করুন",
        fallback: { error: "লগইন করুন" },
      });
      expect(await getAlumniMemberById("alm_b_01")).toBeNull();
      // getAlumniMembers returns [] (never an error object) when guard denies
      const deniedList = await getAlumniMembers();
      expect(Array.isArray(deniedList)).toBe(true);
      expect(deniedList).toEqual([]);
    });
  });

  describe("B5 — Active-only KPI statistics", () => {
    it("(4) excludes archived members from total, dawra, hifz, mahfil, and donor KPIs while tracking archivedCount", () => {
      const list: AlumniMember[] = [
        makeMember({
          id: "a1",
          graduation_type: "DAWRA_HADITH",
          mahfil_invite_preferred: true,
          is_active_donor: true,
          is_archived: false,
        }),
        makeMember({
          id: "a2",
          graduation_type: "HIFZ_COMPLETION",
          mahfil_invite_preferred: true,
          is_active_donor: false,
          is_archived: false,
        }),
        makeMember({
          id: "arch1",
          graduation_type: "DAWRA_HADITH",
          mahfil_invite_preferred: true,
          is_active_donor: true,
          is_archived: true,
        }),
        makeMember({
          id: "arch2",
          graduation_type: "HIFZ_COMPLETION",
          mahfil_invite_preferred: true,
          is_active_donor: true,
          is_archived: true,
        }),
      ];

      const kpis = computeAlumniKpis(list);
      expect(kpis).toEqual({
        activeCount: 2,
        archivedCount: 2,
        totalWithArchived: 4,
        dawraCount: 1,
        hifzCount: 1,
        mahfilInviteCount: 2,
        donorsCount: 1,
      });
    });
  });

  describe("B6, B7 & U3 — Bulk counts, safe initials avatar, and Bengali CSV labels", () => {
    it("bulkUpdateAlumni reports exact succeeded and failed counts (B6)", async () => {
      metadataStore["madrasa-a"] = {
        alumni: [
          makeMember({ id: "m1" }),
          makeMember({ id: "m2" }),
        ],
      };

      const res = await bulkUpdateAlumni(["m1", "missing-id"], { is_archived: true });
      expect(res.success).toBe(true);
      expect(res.count).toBe(1);
      expect(res.failedCount).toBe(1);
      expect(metadataStore["madrasa-a"].alumni.find((m: AlumniMember) => m.id === "m1").is_archived).toBe(true);
      expect(metadataStore["madrasa-a"].alumni.find((m: AlumniMember) => m.id === "m2").is_archived).toBeUndefined();
    });

    it("produces safe initials for missing photos and exports Bengali occupation/graduation labels in CSV (B7 & U3)", () => {
      expect(getAlumniInitials("মাওলানা আব্দুর রহমান")).toBe("মর");
      expect(getAlumniInitials("আব্দুল্লাহ")).toBe("আ");
      expect(getAlumniInitials("")).toBe("ফ");

      expect(getAlumniOccupationLabelBn("IMAM_KHATIB")).toBe("ইমাম ও খতীব");
      expect(getAlumniOccupationLabelBn("MUHADDIS_TEACHER")).toBe("মুহাদ্দিস / শিক্ষক");

      const { headers, rows } = buildAlumniCsvRows([
        makeMember({
          id: "csv-1",
          graduation_type: "DAWRA_HADITH",
          current_occupation_type: "IMAM_KHATIB",
          designation_title: "",
          email: "test@madrasa.org",
          present_address: "মিরপুর, ঢাকা",
          permanent_address: "ফেনী সদর",
        }),
      ]);

      const gradIdx = headers.indexOf("ফারেগীন বিভাগ");
      const occIdx = headers.indexOf("পেশা / খেদমত");
      const desigIdx = headers.indexOf("পদবি");
      const emailIdx = headers.indexOf("ইমেইল");
      const presentIdx = headers.indexOf("বর্তমান ঠিকানা");
      const permIdx = headers.indexOf("স্থায়ী ঠিকানা");

      expect(rows[0][gradIdx]).toBe("দাওরায়ে হাদিস ফারিগ");
      expect(rows[0][occIdx]).toBe("ইমাম ও খতীব");
      expect(rows[0][desigIdx]).toBe("");
      expect(rows[0][emailIdx]).toBe("test@madrasa.org");
      expect(rows[0][presentIdx]).toBe("মিরপুর, ঢাকা");
      expect(rows[0][permIdx]).toBe("ফেনী সদর");
    });

    it("AlumniClient.tsx includes empty-directory state, blank blood-group placeholder, email/address inputs, and ACTIVE-only bulk archive", () => {
      const clientPath = path.join(process.cwd(), "app/dashboard/alumni/AlumniClient.tsx");
      const src = fs.readFileSync(clientPath, "utf8");
      expect(src).toContain("এখনো কোনো ফারিগীন সদস্য যুক্ত করা হয়নি");
      expect(src).toContain('<option value="">সিলেক্ট করুন</option>');
      expect(src).toContain("ইমেইল (ঐচ্ছিক)");
      expect(src).toContain("বর্তমান ঠিকানা");
      expect(src).toContain("স্থায়ী ঠিকানা");
      expect(src).toContain('filterArchiveStatus === "ACTIVE"');
      expect(src).not.toContain('blood_group: "O+"');
      expect(src).not.toContain('|| "O+"');
      expect(src).not.toContain("খেদমতগুজার");
    });
  });
});
