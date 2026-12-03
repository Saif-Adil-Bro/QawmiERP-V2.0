import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  PUBLIC_HOME_GALLERY_LIMIT,
  PUBLIC_HOME_NOTICES_LIMIT,
  PUBLIC_HOME_STUDENTS_LIMIT,
  PUBLIC_HOME_TEACHERS_LIMIT,
  canAccessPublicArchiveSection,
  defaultPublicWebsiteConfig,
  deriveCustomPageSlug,
  formatPublicStudentCount,
  makePublicExcerpt,
  projectPublicWebsiteData,
  projectSinglePublicNotice,
  resolveWebsiteTheme,
  slicePublicSectionPreview,
  suggestWebsiteSlug,
  validateAndNormalizeCustomPages,
  validateGalleryImageUrl,
  validateWebsiteSlug,
} from "@/lib/public-website";
import {
  isWebsiteSlugAvailable,
  resolvePublicNoticeById,
  resolvePublicWebsiteBySlug,
  resolvePublicWebsitePageBySlug,
} from "@/lib/public-website-server";
import {
  computeCountUpValue,
  computeStaggerDelayMs,
  createOnceRevealController,
  formatBanglaCountStep,
  parseNumericStatValue,
} from "@/lib/public-website-motion";
import { projectSinglePublicFatwa } from "@/lib/fatwa";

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

describe("Public Website Deepening — Custom Pages, Gallery, Themes & Stats (FOLLOWUP50)", () => {
  beforeEach(() => {
    mockedSettingsStore.clear();
  });

  it("1. page slug derivation & per-site uniqueness enforcement", () => {
    expect(deriveCustomPageSlug("Our History 2026")).toBe("our-history-2026");
    expect(deriveCustomPageSlug("আমাদের ইতিহাস", 2)).toBe("page-2");

    const ok = validateAndNormalizeCustomPages([
      { slug: "history", title: "ইতিহাস", body: "প্যারা ১", is_published: true, sort_order: 2 },
      { slug: "rules", title: "নিয়মাবলি", body: "প্যারা ২", is_published: false, sort_order: 1 },
    ]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      // Sorted by sort_order ascending
      expect(ok.pages.map((p) => p.slug)).toEqual(["rules", "history"]);
    }

    // Duplicate slug within same site -> rejected
    const dup = validateAndNormalizeCustomPages([
      { slug: "history", title: "ইতিহাস ১", body: "", is_published: true, sort_order: 0 },
      { slug: "history", title: "ইতিহাস ২", body: "", is_published: true, sort_order: 1 },
    ]);
    expect(dup.ok).toBe(false);
  });

  it("2. published-only rendering at loader level: unpublished page body is completely ABSENT from public payload and returns null (404)", async () => {
    const secretDraftBody = "SECRET_UNPUBLISHED_DRAFT_BODY_9911";
    const museConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Madrasah" }),
      enabled: true,
      slug: "muse-test",
      pages: [
        {
          slug: "history",
          title: "আমাদের ইতিহাস",
          body: "প্রকাশিত ইতিহাস",
          is_published: true,
          sort_order: 0,
        },
        {
          slug: "secret-draft",
          title: "গোপন খসড়া",
          body: secretDraftBody,
          is_published: false,
          sort_order: 1,
        },
      ],
    };
    mockedSettingsStore.set(`${MADRASA_MUSE}:website:public_website_config`, museConfig);

    const db = buildMockDb({
      madrasas: [{ id: MADRASA_MUSE, name: "Muse Madrasah" }],
      settings: [
        {
          madrasa_id: MADRASA_MUSE,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: museConfig,
        },
      ],
      classes: [],
      notices: [],
      teachers: [],
    });

    const site = await resolvePublicWebsiteBySlug("muse-test", db);
    expect(site).not.toBeNull();
    expect(site!.pages.map((p) => p.slug)).toEqual(["history"]);
    // Unpublished body must not appear ANYWHERE in the resolved public payload
    expect(JSON.stringify(site)).not.toContain(secretDraftBody);

    // Published page resolves cleanly; unpublished & unknown pages return null (404)
    const pubPage = await resolvePublicWebsitePageBySlug("muse-test", "history", db);
    expect(pubPage?.page.title).toBe("আমাদের ইতিহাস");
    expect(await resolvePublicWebsitePageBySlug("muse-test", "secret-draft", db)).toBeNull();
    expect(await resolvePublicWebsitePageBySlug("muse-test", "nonexistent", db)).toBeNull();
  });

  it("3. tenant isolation: site A's custom pages and gallery never appear in site B's payload", async () => {
    const museConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse" }),
      enabled: true,
      slug: "muse-site",
      pages: [
        { slug: "muse-page", title: "Muse Page", body: "Muse Only", is_published: true, sort_order: 0 },
      ],
      gallery: [{ image_url: "https://cdn.example.com/muse-campus.jpg", caption: "Muse Campus" }],
    };
    const ahmConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_AHM, name: "AHM" }),
      enabled: true,
      slug: "ahm-site",
      pages: [
        { slug: "ahm-page", title: "AHM Page", body: "AHM Only", is_published: true, sort_order: 0 },
      ],
      gallery: [{ image_url: "https://cdn.example.com/ahm-hall.jpg", caption: "AHM Hall" }],
    };
    mockedSettingsStore.set(`${MADRASA_MUSE}:website:public_website_config`, museConfig);
    mockedSettingsStore.set(`${MADRASA_AHM}:website:public_website_config`, ahmConfig);

    const db = buildMockDb({
      madrasas: [
        { id: MADRASA_MUSE, name: "Muse" },
        { id: MADRASA_AHM, name: "AHM" },
      ],
      settings: [
        { madrasa_id: MADRASA_MUSE, namespace: "website", setting_key: "public_website_config", setting_value: museConfig },
        { madrasa_id: MADRASA_AHM, namespace: "website", setting_key: "public_website_config", setting_value: ahmConfig },
      ],
      classes: [],
      notices: [],
      teachers: [],
    });

    const ahmResolved = await resolvePublicWebsiteBySlug("ahm-site", db);
    expect(ahmResolved).not.toBeNull();
    expect(ahmResolved!.pages.map((p) => p.slug)).toEqual(["ahm-page"]);
    expect(ahmResolved!.gallery.map((g) => g.image_url)).toEqual(["https://cdn.example.com/ahm-hall.jpg"]);
    expect(JSON.stringify(ahmResolved)).not.toContain("muse-campus.jpg");
    expect(JSON.stringify(ahmResolved)).not.toContain("Muse Only");
  });

  it("4. theme defaulting (missing/unknown -> emerald), maroon & navy presets, and stats strip without student counts", () => {
    expect(resolveWebsiteTheme(undefined).key).toBe("emerald");
    expect(resolveWebsiteTheme("unknown-color").key).toBe("emerald");
    expect(resolveWebsiteTheme("maroon").key).toBe("maroon");
    expect(resolveWebsiteTheme("navy").key).toBe("navy");

    const cfg = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse" }),
      enabled: true,
      slug: "muse",
      theme: "navy" as const,
      show_stats: true,
      established_year: "১৯৯৫",
    };
    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse",
      config: cfg,
      rawClasses: [
        { id: "c1", madrasa_id: MADRASA_MUSE, name: "মিশকাত" },
        { id: "c2", madrasa_id: MADRASA_MUSE, name: "জালালাইন" },
      ],
      rawTeachers: [
        { id: "t1", madrasa_id: MADRASA_MUSE, first_name: "মাওলানা", last_name: "আহমদ", phone: "01700000000" },
      ],
    });
    expect(projected.theme.key).toBe("navy");
    expect(projected.stats).toEqual({
      establishedYear: "১৯৯৫",
      departmentsCount: 2,
      teachersCount: 1,
    });
    expect("studentCount" in (projected.stats || {})).toBe(false);
    expect(JSON.stringify(projected)).not.toContain("01700000000");
  });

  it("5. gallery https validation: accepts valid https:// URLs and rejects http:, javascript:, data:", () => {
    expect(validateGalleryImageUrl("https://cdn.example.com/photo.jpg").ok).toBe(true);
    expect(validateGalleryImageUrl("http://cdn.example.com/photo.jpg").ok).toBe(false);
    expect(validateGalleryImageUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateGalleryImageUrl("data:image/png;base64,AAA").ok).toBe(false);
    expect(validateGalleryImageUrl("not-a-url").ok).toBe(false);
  });
});

describe("FOLLOWUP61 — Public Website Notice & Fatwa Cards + Detail Publication Guards", () => {
  it("1. makePublicExcerpt: short text unchanged, long text trimmed at word boundary with ellipsis, Bengali handled by code points", () => {
    // Short text -> unchanged (no ellipsis)
    expect(makePublicExcerpt("বার্ষিক পরীক্ষা আগামী শনিবার থেকে শুরু হবে।", 140)).toBe(
      "বার্ষিক পরীক্ষা আগামী শনিবার থেকে শুরু হবে।",
    );

    // Collapses newlines/extra whitespace
    expect(makePublicExcerpt("প্রথম লাইন\n\nদ্বিতীয়   লাইন", 140)).toBe(
      "প্রথম লাইন দ্বিতীয় লাইন",
    );

    // Long Bengali text -> trimmed by code points at word boundary + ellipsis
    const longBn =
      "আসসালামু আলাইকুম। আগামী পহেলা শাওয়াল থেকে আমাদের মাদরাসার নতুন শিক্ষাবর্ষের ভর্তি কার্যক্রম শুরু হবে। সকল আগ্রহী শিক্ষার্থী ও অভিভাবকদের সকাল নয়টার মধ্যে উপস্থিত থাকতে অনুরোধ করা হলো।";
    const excerpt = makePublicExcerpt(longBn, 60);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(Array.from(excerpt).length).toBeLessThanOrEqual(61);
    // Must not cut in the middle of a word: every word before "…" must match a full word in source
    const withoutEllipsis = excerpt.slice(0, -1);
    expect(longBn.startsWith(withoutEllipsis)).toBe(true);
    const nextChar = longBn[withoutEllipsis.length];
    expect(!nextChar || /[\s,;:।\-–—]/u.test(nextChar)).toBe(true);
  });

  it("2. notice detail guard (projectSinglePublicNotice & resolvePublicNoticeById): published+All resolves; internal/unpublished/foreign/unknown -> null", async () => {
    const publicNotice = {
      id: "notice-pub-1",
      madrasa_id: MADRASA_MUSE,
      title: "ভর্তি বিজ্ঞপ্তি",
      content: "বিস্তারিত নোটিশ",
      target_audience: "All",
      created_at: "2026-12-01T10:00:00Z",
    };

    // Published + All + same tenant -> resolves
    expect(projectSinglePublicNotice(publicNotice, MADRASA_MUSE, true)).toEqual({
      id: "notice-pub-1",
      title: "ভর্তি বিজ্ঞপ্তি",
      content: "বিস্তারিত নোটিশ",
      published_at: "2026-12-01T10:00:00Z",
    });

    // show_notices OFF -> null
    expect(projectSinglePublicNotice(publicNotice, MADRASA_MUSE, false)).toBeNull();

    // Internal audience -> null
    expect(
      projectSinglePublicNotice(
        { ...publicNotice, target_audience: "Teachers" },
        MADRASA_MUSE,
        true,
      ),
    ).toBeNull();

    // Unpublished -> null
    expect(
      projectSinglePublicNotice(
        { ...publicNotice, is_published: false },
        MADRASA_MUSE,
        true,
      ),
    ).toBeNull();

    // Foreign tenant -> null
    expect(projectSinglePublicNotice(publicNotice, MADRASA_AHM, true)).toBeNull();

    // Server resolver end-to-end against mock DB
    const museConfig = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Madrasah" }),
      enabled: true,
      slug: "muse-test",
      show_notices: true,
    };
    mockedSettingsStore.set(`${MADRASA_MUSE}:website:public_website_config`, museConfig);

    const db = buildMockDb({
      madrasas: [{ id: MADRASA_MUSE, name: "Muse Madrasah" }],
      settings: [
        {
          madrasa_id: MADRASA_MUSE,
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: museConfig,
        },
      ],
      classes: [],
      teachers: [],
      notices: [
        publicNotice,
        {
          id: "notice-internal-1",
          madrasa_id: MADRASA_MUSE,
          title: "শিক্ষক মিটিং",
          content: "গোপন",
          target_audience: "Teachers",
          created_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "notice-foreign-1",
          madrasa_id: MADRASA_AHM,
          title: "অন্য মাদ্রাসার নোটিশ",
          content: "অন্য টেন্যান্ট",
          target_audience: "All",
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    });

    const ok = await resolvePublicNoticeById("muse-test", "notice-pub-1", db);
    expect(ok?.notice.id).toBe("notice-pub-1");
    expect(await resolvePublicNoticeById("muse-test", "notice-internal-1", db)).toBeNull();
    expect(await resolvePublicNoticeById("muse-test", "notice-foreign-1", db)).toBeNull();
    expect(await resolvePublicNoticeById("muse-test", "does-not-exist", db)).toBeNull();
  });

  it("3. fatwa detail guard (projectSinglePublicFatwa): answered+public resolves without asker PII; unpublished/pending/foreign -> null", () => {
    const publishedFatwa = {
      id: "fatwa-1",
      madrasa_id: MADRASA_MUSE,
      question: "রোজা অবস্থায় ইনজেকশন নিলে কি রোজা ভেঙে যাবে?",
      category: "ইবাদত",
      answer: "সাধারণ ইনজেকশন নিলে রোজা ভাঙে না, তবে শক্তিবর্ধক গ্লুকোজ স্যালাইন নেওয়া মাকরূহ।",
      references_text: "ফাতাওয়া শামী ২/৩৯৫",
      answered_at: "2026-12-01T12:00:00Z",
      status: "answered",
      is_public: true,
      asker_name: "গোপন প্রশ্নকারী",
      asker_contact: "01799999999",
    };

    const projected = projectSinglePublicFatwa(publishedFatwa, MADRASA_MUSE);
    expect(projected).not.toBeNull();
    expect(projected?.id).toBe("fatwa-1");
    expect(projected?.question).toBe(publishedFatwa.question);
    expect(projected?.answer).toBe(publishedFatwa.answer);
    // Privacy hard rule: asker_name & asker_contact must NEVER appear
    expect("asker_name" in (projected || {})).toBe(false);
    expect("asker_contact" in (projected || {})).toBe(false);
    expect(JSON.stringify(projected)).not.toContain("গোপন প্রশ্নকারী");
    expect(JSON.stringify(projected)).not.toContain("01799999999");

    // Answered-but-unpublished -> null (404)
    expect(
      projectSinglePublicFatwa({ ...publishedFatwa, is_public: false }, MADRASA_MUSE),
    ).toBeNull();

    // Pending -> null (404)
    expect(
      projectSinglePublicFatwa({ ...publishedFatwa, status: "pending" }, MADRASA_MUSE),
    ).toBeNull();

    // Foreign tenant -> null (404)
    expect(projectSinglePublicFatwa(publishedFatwa, MADRASA_AHM)).toBeNull();
  });
});

describe("FOLLOWUP62 — Public Website Opt-In Student Count & Student List", () => {
  const sampleClasses = [
    { id: "cls-hifz", madrasa_id: MADRASA_MUSE, name: "হিফজ বিভাগ" },
    { id: "cls-nurani", madrasa_id: MADRASA_MUSE, name: "নূরানী ১ম" },
  ];

  const sampleStudents = [
    {
      id: "student-secret-uuid-999",
      madrasa_id: MADRASA_MUSE,
      first_name: "আবদুল্লাহ",
      last_name: "আল আমিন",
      class_id: "cls-nurani",
      roll_number: "2",
      photo_url: "https://cdn.example.com/photo-1.jpg",
      parent_phone: "01711111111",
      father_name: "মোঃ করিম",
      address: "গোপন ঠিকানা ঢাকা",
      date_of_birth: "2014-05-01",
      monthly_fee: 2500,
    },
    {
      id: "stu-2",
      madrasa_id: MADRASA_MUSE,
      first_name: "ইউসুফ",
      last_name: "হাসান",
      class_id: "cls-nurani",
      roll_number: "১",
      photo_url: "javascript:alert(1)",
      parent_phone: "01722222222",
      guardian_name: "মোঃ রহিম",
    },
    {
      id: "stu-3",
      madrasa_id: MADRASA_MUSE,
      first_name: "সাঈদ",
      last_name: "আহমদ",
      class_id: "cls-hifz",
      roll_number: "1",
      photo_url: null,
    },
    {
      id: "stu-foreign",
      madrasa_id: MADRASA_AHM,
      first_name: "অন্য মাদ্রাসার ছাত্র",
      class_id: "cls-hifz",
      roll_number: "1",
    },
  ];

  it("1. default OFF: both toggles default false and public payload emits NO student count and NO student entries", () => {
    const baseCfg = defaultPublicWebsiteConfig({
      madrasaId: MADRASA_MUSE,
      name: "Muse Madrasah",
    });
    expect(baseCfg.show_student_count).toBe(false);
    expect(baseCfg.show_student_list).toBe(false);

    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Madrasah",
      config: baseCfg,
      rawClasses: sampleClasses,
      rawStudents: sampleStudents,
      rawStudentCount: 12,
    });

    expect(projected.studentCount).toBeNull();
    expect(projected.studentCountLabel).toBeNull();
    expect(projected.students).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("আবদুল্লাহ");
    expect(JSON.stringify(projected)).not.toContain("১২+");
  });

  it("2. count ON only: formats exact count in Bengali numerals with '+', while keeping student list empty", () => {
    expect(formatPublicStudentCount(10)).toBe("১০+");
    expect(formatPublicStudentCount(12)).toBe("১২+");
    expect(formatPublicStudentCount(0)).toBe("০+");

    const cfg = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Madrasah" }),
      show_student_count: true,
      show_student_list: false,
    };

    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Madrasah",
      config: cfg,
      rawClasses: sampleClasses,
      rawStudents: sampleStudents,
      rawStudentCount: 12,
    });

    expect(projected.studentCount).toBe(12);
    expect(projected.studentCountLabel).toBe("১২+");
    expect(projected.students).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("আবদুল্লাহ");
  });

  it("3. list ON: emits ONLY name, photo_url, class_name sorted by class -> roll -> name and strips all forbidden fields & foreign tenants", () => {
    const cfg = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Madrasah" }),
      show_student_count: false,
      show_student_list: true,
    };

    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Madrasah",
      config: cfg,
      rawClasses: sampleClasses,
      rawStudents: sampleStudents,
    });

    // Count toggle is OFF -> count stays null
    expect(projected.studentCount).toBeNull();
    expect(projected.studentCountLabel).toBeNull();

    // Foreign tenant excluded; ordered by class (নূরানী ১ম before হিফজ বিভাগ), then roll (১ before 2)
    expect(projected.students).toEqual([
      {
        name: "ইউসুফ হাসান",
        photo_url: null, // javascript: URL sanitized away
        class_name: "নূরানী ১ম",
      },
      {
        name: "আবদুল্লাহ আল আমিন",
        photo_url: "https://cdn.example.com/photo-1.jpg",
        class_name: "নূরানী ১ম",
      },
      {
        name: "সাঈদ আহমদ",
        photo_url: null,
        class_name: "হিফজ বিভাগ",
      },
    ]);

    // Every entry must carry ONLY the 3 whitelisted keys
    for (const s of projected.students) {
      expect(Object.keys(s).sort()).toEqual(["class_name", "name", "photo_url"]);
    }

    // Forbidden fields & values must be completely absent from the serialized payload
    const serialized = JSON.stringify(projected.students);
    expect(serialized).not.toContain("student-secret-uuid-999");
    expect(serialized).not.toContain("01711111111");
    expect(serialized).not.toContain("মোঃ করিম");
    expect(serialized).not.toContain("মোঃ রহিম");
    expect(serialized).not.toContain("গোপন ঠিকানা");
    expect(serialized).not.toContain("2014-05-01");
    expect(serialized).not.toContain("2500");
    expect(serialized).not.toContain("roll_number");
    expect(serialized).not.toContain("অন্য মাদ্রাসার ছাত্র");
  });
});

describe("FOLLOWUP63 — Homepage Fixed-Count Section Previews & Archive Guards", () => {
  it("1. slicePublicSectionPreview: enforces 4/8/8/12 limits with accurate hasMore flag", () => {
    expect(PUBLIC_HOME_NOTICES_LIMIT).toBe(4);
    expect(PUBLIC_HOME_GALLERY_LIMIT).toBe(8);
    expect(PUBLIC_HOME_TEACHERS_LIMIT).toBe(8);
    expect(PUBLIC_HOME_STUDENTS_LIMIT).toBe(12);

    const makeItems = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));

    // Notices (limit 4)
    const noticesUnder = slicePublicSectionPreview(makeItems(1), PUBLIC_HOME_NOTICES_LIMIT);
    expect(noticesUnder.items).toHaveLength(1);
    expect(noticesUnder.hasMore).toBe(false);

    const noticesExact = slicePublicSectionPreview(makeItems(4), PUBLIC_HOME_NOTICES_LIMIT);
    expect(noticesExact.items).toHaveLength(4);
    expect(noticesExact.hasMore).toBe(false);

    const noticesOver = slicePublicSectionPreview(makeItems(6), PUBLIC_HOME_NOTICES_LIMIT);
    expect(noticesOver.items).toHaveLength(4);
    expect(noticesOver.total).toBe(6);
    expect(noticesOver.hasMore).toBe(true);

    // Gallery (limit 8)
    const galleryOver = slicePublicSectionPreview(makeItems(10), PUBLIC_HOME_GALLERY_LIMIT);
    expect(galleryOver.items).toHaveLength(8);
    expect(galleryOver.hasMore).toBe(true);
    expect(slicePublicSectionPreview(makeItems(8), PUBLIC_HOME_GALLERY_LIMIT).hasMore).toBe(false);

    // Teachers (limit 8)
    const teachersOver = slicePublicSectionPreview(makeItems(9), PUBLIC_HOME_TEACHERS_LIMIT);
    expect(teachersOver.items).toHaveLength(8);
    expect(teachersOver.hasMore).toBe(true);
    expect(slicePublicSectionPreview(makeItems(3), PUBLIC_HOME_TEACHERS_LIMIT).hasMore).toBe(false);

    // Students (limit 12)
    const studentsOver = slicePublicSectionPreview(makeItems(15), PUBLIC_HOME_STUDENTS_LIMIT);
    expect(studentsOver.items).toHaveLength(12);
    expect(studentsOver.hasMore).toBe(true);
    expect(slicePublicSectionPreview(makeItems(12), PUBLIC_HOME_STUDENTS_LIMIT).hasMore).toBe(false);
  });

  it("2. canAccessPublicArchiveSection: students archive returns false (404) when show_student_list is OFF, true when ON", () => {
    const baseCfg = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_MUSE, name: "Muse Madrasah" }),
      enabled: true,
      slug: "muse-test",
      show_notices: true,
      show_teachers: true,
      show_student_list: false,
    };

    const siteOff = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Madrasah",
      config: baseCfg,
    });

    expect(canAccessPublicArchiveSection(siteOff, "students")).toBe(false);
    expect(canAccessPublicArchiveSection(siteOff, "notices")).toBe(true);
    expect(canAccessPublicArchiveSection(siteOff, "teachers")).toBe(true);
    expect(canAccessPublicArchiveSection(siteOff, "gallery")).toBe(true);

    const siteOn = projectPublicWebsiteData({
      madrasaId: MADRASA_MUSE,
      madrasaName: "Muse Madrasah",
      config: { ...baseCfg, show_student_list: true, show_notices: false, show_teachers: false },
    });

    expect(canAccessPublicArchiveSection(siteOn, "students")).toBe(true);
    expect(canAccessPublicArchiveSection(siteOn, "notices")).toBe(false);
    expect(canAccessPublicArchiveSection(siteOn, "teachers")).toBe(false);
    expect(canAccessPublicArchiveSection(null, "students")).toBe(false);
  });
});

describe("FOLLOWUP64 — Icon-Only Mobile Menu & Landing Animations (Reveal + Count-Up)", () => {
  it("1. count-up formatting: Bengali digits at every intermediate step, exact final value, and numeric year parsing", () => {
    expect(formatBanglaCountStep(0)).toBe("০");
    expect(formatBanglaCountStep(12)).toBe("১২");
    expect(formatBanglaCountStep(2010)).toBe("২০১০");

    // Ease-out count-up: starts at 0, increases monotonically, lands on exact target
    const target = 2010;
    const atStart = computeCountUpValue(target, 0);
    const atMid = computeCountUpValue(target, 0.5);
    const atEnd = computeCountUpValue(target, 1);

    expect(atStart).toBe(0);
    expect(formatBanglaCountStep(atStart)).toBe("০");
    expect(atMid).toBeGreaterThan(target / 2); // ease-out is past linear midpoint at t=0.5
    expect(atMid).toBeLessThan(target);
    expect(formatBanglaCountStep(atMid)).toMatch(/^[০-৯]+$/);
    expect(atEnd).toBe(target);
    expect(formatBanglaCountStep(atEnd)).toBe("২০১০");

    // Numeric stat parser handles Bengali and ASCII digits and ignores non-numeric strings
    expect(parseNumericStatValue("২০১০")).toBe(2010);
    expect(parseNumericStatValue("1995")).toBe(1995);
    expect(parseNumericStatValue("১৪২০ হিজরি")).toBeNull();
    expect(parseNumericStatValue("")).toBeNull();
  });

  it("2. once-only reveal controller & capped stagger delay", () => {
    const onReveal = vi.fn();
    const ctrl = createOnceRevealController(onReveal);

    expect(ctrl.isRevealed()).toBe(false);
    expect(ctrl.trigger(false)).toBe(false);
    expect(onReveal).not.toHaveBeenCalled();

    // First intersection fires reveal
    expect(ctrl.trigger(true)).toBe(true);
    expect(ctrl.isRevealed()).toBe(true);
    expect(onReveal).toHaveBeenCalledTimes(1);

    // Subsequent scroll intersections never re-fire or re-hide
    expect(ctrl.trigger(false)).toBe(false);
    expect(ctrl.trigger(true)).toBe(false);
    expect(onReveal).toHaveBeenCalledTimes(1);

    // Stagger delay increases gently and caps cleanly
    expect(computeStaggerDelayMs(0)).toBe(0);
    expect(computeStaggerDelayMs(1)).toBe(70);
    expect(computeStaggerDelayMs(3)).toBe(210);
    expect(computeStaggerDelayMs(20)).toBe(420);
  });

  it("3. mobile menu button is icon-only with accessible aria-label and aria-expanded", () => {
    const headerSrc = fs.readFileSync(
      path.join(process.cwd(), "components/public-website/PublicSiteHeader.tsx"),
      "utf8",
    );
    expect(headerSrc).toContain('aria-label="মেনু"');
    expect(headerSrc).toContain("aria-expanded={menuOpen}");
    expect(headerSrc).not.toContain("<span>মেনু</span>");
  });
});
