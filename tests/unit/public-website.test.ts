import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  defaultPublicWebsiteConfig,
  projectPublicWebsiteData,
  suggestWebsiteSlug,
  validateWebsiteSlug,
} from "@/lib/public-website";
import {
  isWebsiteSlugAvailable,
  resolvePublicWebsiteBySlug,
} from "@/lib/public-website-server";

const MADRASA_MUSE = "11111111-1111-1111-1111-111111111111";
const MADRASA_AHM = "22222222-2222-2222-2222-222222222222";

const mockedSettingsStore = new Map<string, any>();

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(async (madrasaId: string, ns: string, key: string) => ({
    value: mockedSettingsStore.get(`${madrasaId}:${ns}:${key}`) ?? null,
    storage: "sql",
  })),
  saveStructuredMadrasaSetting: vi.fn(async (madrasaId: string, ns: string, key: string, val: any) => {
    mockedSettingsStore.set(`${madrasaId}:${ns}:${key}`, val);
    return { ok: true, storage: "sql" };
  }),
}));

function buildMockDb(fixture: {
  madrasas: Array<Record<string, any>>;
  settings: Array<{ madrasa_id: string; namespace: string; setting_key: string; setting_value: any }>;
  classes: Array<Record<string, any>>;
  notices: Array<Record<string, any>>;
  teachers: Array<Record<string, any>>;
}) {
  const tableData: Record<string, Array<Record<string, any>>> = {
    madrasas: fixture.madrasas,
    madrasa_settings: fixture.settings,
    classes: fixture.classes,
    notices: fixture.notices,
    teachers: fixture.teachers,
  };

  return {
    storage: {
      from: () => ({
        getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.example.com/${p}` } }),
      }),
    },
    from(table: string) {
      let rows = [...(tableData[table] || [])];
      const chain: any = {
        select: () => chain,
        eq(col: string, val: any) {
          rows = rows.filter((r) => String(r[col]) === String(val));
          return chain;
        },
        order: () => chain,
        limit(n: number) {
          rows = rows.slice(0, n);
          return chain;
        },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then(resolve: any, reject: any) {
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

describe("Per-Madrasa Public Website /s/[slug] (FOLLOWUP22)", () => {
  beforeEach(() => {
    mockedSettingsStore.clear();
  });

  it("enforces safe defaults: website OFF, departments ON, notices OFF, teachers OFF", () => {
    const cfg = defaultPublicWebsiteConfig({
      madrasaId: MADRASA_MUSE,
      name: "Muse Test Madrasah",
      address: "Dhaka",
      phone: "01700000000",
    });

    expect(cfg.enabled).toBe(false);
    expect(cfg.show_departments).toBe(true);
    expect(cfg.show_notices).toBe(false);
    expect(cfg.show_teachers).toBe(false);
    expect(cfg.slug).toBe("muse-test-madrasah");
  });

  it("validates slug format, blocks reserved routes, and suggests clean ASCII slugs without touching student prefix", () => {
    expect(validateWebsiteSlug("muse-test").valid).toBe(true);
    expect(validateWebsiteSlug("ahm-2026").valid).toBe(true);

    // Invalid characters / format
    expect(validateWebsiteSlug("a").valid).toBe(false);
    expect(validateWebsiteSlug("-bad-").valid).toBe(false);
    expect(validateWebsiteSlug("bad--slug").valid).toBe(false);
    expect(validateWebsiteSlug("bad_slug").valid).toBe(false);
    expect(validateWebsiteSlug("bad slug").valid).toBe(false);

    // Reserved routes blocked
    expect(validateWebsiteSlug("api").valid).toBe(false);
    expect(validateWebsiteSlug("dashboard").valid).toBe(false);
    expect(validateWebsiteSlug("admission").valid).toBe(false);
    expect(validateWebsiteSlug("s").valid).toBe(false);

    // Non-ASCII madrasa name falls back to neutral madrasa-<shortId>
    expect(suggestWebsiteSlug("জামিয়া আরাবিয়া", MADRASA_MUSE)).toBe("madrasa-11111111");
  });

  it("enforces cross-madrasa slug uniqueness while allowing a madrasa to keep its own slug", async () => {
    const db = buildMockDb({
      madrasas: [],
      settings: [
        {
          madrasa_id: MADRASA_MUSE,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: { enabled: true, slug: "muse-test" },
        },
      ],
      classes: [],
      notices: [],
      teachers: [],
    });

    // Same madrasa keeping its own slug -> allowed
    const selfRes = await isWebsiteSlugAvailable("muse-test", MADRASA_MUSE, db);
    expect(selfRes.available).toBe(true);

    // Another madrasa trying to steal "muse-test" -> rejected
    const conflictRes = await isWebsiteSlugAvailable("muse-test", MADRASA_AHM, db);
    expect(conflictRes.available).toBe(false);
    expect(conflictRes.error).toBeTruthy();

    // Unused slug -> allowed
    const freeRes = await isWebsiteSlugAvailable("ahm-madrasa", MADRASA_AHM, db);
    expect(freeRes.available).toBe(true);
  });

  it("returns null (neutral 404) when website is OFF or slug is unknown", async () => {
    const offConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Test" }),
      enabled: false,
      slug: "muse-test",
    };
    mockedSettingsStore.set(`${MADRASA_MUSE}:website:public_website_config`, offConfig);

    const db = buildMockDb({
      madrasas: [{ id: MADRASA_MUSE, name: "Muse Test" }],
      settings: [
        {
          madrasa_id: MADRASA_MUSE,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: offConfig,
        },
      ],
      classes: [],
      notices: [],
      teachers: [],
    });

    expect(await resolvePublicWebsiteBySlug("muse-test", db)).toBeNull();
    expect(await resolvePublicWebsiteBySlug("nonexistent-madrasa", db)).toBeNull();
  });

  it("strictly isolates two live tenants (Muse + AHM both ON) and strips private fields (phones, salaries, student counts)", async () => {
    const museConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Test Madrasah" }),
      enabled: true,
      slug: "muse-test",
      about_text: "Muse Test About",
      contact_phone: "01711111111",
      show_departments: true,
      show_notices: true,
      show_teachers: true,
    };
    const ahmConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_AHM, name: "AHM Madrasah" }),
      enabled: true,
      slug: "ahm-madrasa",
      about_text: "AHM About",
      contact_phone: "01822222222",
      show_departments: true,
      show_notices: true,
      show_teachers: true,
    };

    mockedSettingsStore.set(`${MADRASA_MUSE}:website:public_website_config`, museConfig);
    mockedSettingsStore.set(`${MADRASA_AHM}:website:public_website_config`, ahmConfig);

    const db = buildMockDb({
      madrasas: [
        { id: MADRASA_MUSE, name: "Muse Test Madrasah" },
        { id: MADRASA_AHM, name: "AHM Madrasah" },
      ],
      settings: [
        {
          madrasa_id: MADRASA_MUSE,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: museConfig,
        },
        {
          madrasa_id: MADRASA_AHM,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: ahmConfig,
        },
      ],
      classes: [
        { id: "c-m1", madrasa_id: MADRASA_MUSE, name: "হিফজ বিভাগ (Muse)", description: "কুরআন হিফজ", student_count: 99 },
        { id: "c-a1", madrasa_id: MADRASA_AHM, name: "দাওরায়ে হাদিস (AHM)", description: "তাকমীল", student_count: 50 },
      ],
      notices: [
        { id: "n-m1", madrasa_id: MADRASA_MUSE, title: "ওয়েবসাইট যাচাই নোটিশ", content: "Muse নোটিশ", target_audience: "All", created_at: "2026-12-01T10:00:00Z" },
        { id: "n-a1", madrasa_id: MADRASA_AHM, title: "AHM গোপন নোটিশ", content: "AHM কনটেন্ট", target_audience: "All", created_at: "2026-12-01T10:00:00Z" },
      ],
      teachers: [
        { id: "t-m1", madrasa_id: MADRASA_MUSE, first_name: "মাওলানা", last_name: "আহমাদ", designation: "মুহতামিম", phone: "01999999999", salary: 25000 },
        { id: "t-a1", madrasa_id: MADRASA_AHM, first_name: "হাফেজ", last_name: "করিম", designation: "হিফজ শিক্ষক", phone: "01666666666", salary: 20000 },
      ],
    });

    const museSite = await resolvePublicWebsiteBySlug("muse-test", db);
    const ahmSite = await resolvePublicWebsiteBySlug("ahm-madrasa", db);

    expect(museSite).not.toBeNull();
    expect(ahmSite).not.toBeNull();

    // Muse site contains ONLY Muse data
    expect(museSite!.madrasaId).toBe(MADRASA_MUSE);
    expect(museSite!.madrasaName).toBe("Muse Test Madrasah");
    expect(museSite!.departments.map((d) => d.name)).toEqual(["হিফজ বিভাগ (Muse)"]);
    expect(museSite!.notices.map((n) => n.title)).toEqual(["ওয়েবসাইট যাচাই নোটিশ"]);
    expect(museSite!.teachers.map((t) => t.name)).toEqual(["মাওলানা আহমাদ"]);

    // AHM site contains ONLY AHM data
    expect(ahmSite!.madrasaId).toBe(MADRASA_AHM);
    expect(ahmSite!.madrasaName).toBe("AHM Madrasah");
    expect(ahmSite!.departments.map((d) => d.name)).toEqual(["দাওরায়ে হাদিস (AHM)"]);
    expect(ahmSite!.notices.map((n) => n.title)).toEqual(["AHM গোপন নোটিশ"]);
    expect(ahmSite!.teachers.map((t) => t.name)).toEqual(["হাফেজ করিম"]);

    // Public-safe projection strips phones, salaries, student counts
    const serializedMuse = JSON.stringify(museSite);
    expect(serializedMuse).not.toContain("01999999999");
    expect(serializedMuse).not.toContain("25000");
    expect(serializedMuse).not.toContain("student_count");
    expect(serializedMuse).not.toContain("AHM");

    // Verify projectPublicWebsiteData respects OFF toggles
    const noticesOff = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Test",
      config: { ...museConfig, show_notices: false, show_teachers: false },
      rawNotices: [{ id: "n1", madrasa_id: MADRASA_MUSE, title: "Hidden", content: "x", target_audience: "All", created_at: "2026-12-01" }],
      rawTeachers: [{ id: "t1", madrasa_id: MADRASA_MUSE, first_name: "Hidden", last_name: "Teacher" }],
    });
    expect(noticesOff.notices).toEqual([]);
    expect(noticesOff.teachers).toEqual([]);
  });

  it("excludes Teachers-only and Students-only notices from public site even when show_notices is ON (FOLLOWUP23)", async () => {
    const museConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Test Madrasah" }),
      enabled: true,
      slug: "muse-test",
      show_notices: true,
    };
    mockedSettingsStore.set(`${MADRASA_MUSE}:website:public_website_config`, museConfig);

    const mixedNotices = [
      { id: "n-all", madrasa_id: MADRASA_MUSE, title: "সকলের জন্য সাধারণ নোটিশ", content: "পাবলিক", target_audience: "All", created_at: "2026-12-01T10:00:00Z" },
      { id: "n-teachers", madrasa_id: MADRASA_MUSE, title: "শিক্ষকদের অভ্যন্তরীণ মিটিং", content: "বেতন ও শৃঙ্খলা", target_audience: "Teachers", created_at: "2026-12-01T11:00:00Z" },
      { id: "n-students", madrasa_id: MADRASA_MUSE, title: "আবাসিক ছাত্রদের নির্দেশনা", content: "হোস্টেল নিয়ম", target_audience: "Students", created_at: "2026-12-01T12:00:00Z" },
    ];

    // 1. Server query filter in resolvePublicWebsiteBySlug
    const db = buildMockDb({
      madrasas: [{ id: MADRASA_MUSE, name: "Muse Test Madrasah" }],
      settings: [
        {
          madrasa_id: MADRASA_MUSE,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: museConfig,
        },
      ],
      classes: [],
      notices: mixedNotices,
      teachers: [],
    });

    const resolved = await resolvePublicWebsiteBySlug("muse-test", db);
    expect(resolved).not.toBeNull();
    expect(resolved!.notices.map((n) => n.title)).toEqual(["সকলের জন্য সাধারণ নোটিশ"]);

    // 2. Defense-in-depth filter directly in projectPublicWebsiteData
    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Test Madrasah",
      config: museConfig,
      rawNotices: mixedNotices,
    });
    expect(projected.notices.map((n) => n.title)).toEqual(["সকলের জন্য সাধারণ নোটিশ"]);
  });

  it("registers /s in middleware PUBLIC_ROUTE_PREFIXES with exact-prefix isSameOrChildPath guard", () => {
    const mw = fs.readFileSync(path.resolve(process.cwd(), "middleware.ts"), "utf8");
    expect(mw).toContain('"/s",');
    expect(mw).toContain("isSameOrChildPath(pathname, prefix)");
  });
});
