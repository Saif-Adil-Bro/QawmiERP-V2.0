import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE,
  canAccessPublicArchiveSection,
  computePublicClassStudentCounts,
  defaultPublicWebsiteConfig,
  extractPublicRegistrationNo,
  matchTenantStudentByPublicId,
  normalizeWebsiteLayoutTheme,
  projectPublicWebsiteData,
  projectSingleStudentPublicExamResult,
  sanitizeImportantLinks,
  sanitizeLeaderMessages,
  toBanglaDigits,
  validateAndNormalizeImportantLinks,
  validateAndNormalizeLeaderMessages,
  type ResolvedPublicWebsite,
} from "@/lib/public-website";
import { lookupPublicStudentExamResult, resolvePublicWebsiteBySlug } from "@/lib/public-website-server";
import { resolveSubdomainPublicRewrite } from "@/lib/subdomain";
import { ClassicExpandableText, ClassicLeaderAvatar } from "@/components/public-website/ClassicExpandableText";
import { ClassicPublicHome } from "@/components/public-website/ClassicPublicHome";

function createInMemoryResultDb(fixtures: {
  madrasa: Record<string, unknown>;
  madrasaSettings?: Record<string, unknown>[];
  classes: Record<string, unknown>[];
  students: Record<string, unknown>[];
  exams: Record<string, unknown>[];
  subjects: Record<string, unknown>[];
  examResults: Record<string, unknown>[];
  notices?: Record<string, unknown>[];
}) {
  return {
    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];

      const getTableRows = (): Record<string, unknown>[] => {
        switch (table) {
          case "madrasas":
            return [fixtures.madrasa];
          case "madrasa_settings":
            return fixtures.madrasaSettings ?? [];
          case "classes":
            return fixtures.classes;
          case "students":
            return fixtures.students;
          case "exams":
            return fixtures.exams;
          case "subjects":
          case "exam_subjects":
            return fixtures.subjects;
          case "exam_results":
            return fixtures.examResults;
          case "notices":
            return fixtures.notices ?? [];
          default:
            return [];
        }
      };

      const applyFilters = () => getTableRows().filter((row) => filters.every((fn) => fn(row)));

      const query: Record<string, unknown> = {
        select() {
          return query;
        },
        eq(column: string, value: unknown) {
          filters.push((row) => row[column] === value);
          return query;
        },
        in(column: string, values: unknown[]) {
          filters.push((row) => values.includes(row[column]));
          return query;
        },
        order() {
          return query;
        },
        range(start: number, end: number) {
          const rows = applyFilters().slice(start, end + 1);
          return Promise.resolve({ data: rows, error: null });
        },
        limit(n: number) {
          const rows = applyFilters().slice(0, n);
          return Promise.resolve({ data: rows, error: null });
        },
        maybeSingle() {
          const rows = applyFilters();
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        then(onFulfilled: (value: { data: Record<string, unknown>[]; error: null }) => unknown) {
          return Promise.resolve({ data: applyFilters(), error: null }).then(onFulfilled);
        },
      };

      return query;
    },
  };
}

describe("FOLLOWUP107 — Classic public website layout theme", () => {
  it("normalizes layout_theme safely to 'default' or 'classic' without colliding with color theme", () => {
    expect(normalizeWebsiteLayoutTheme(undefined)).toBe("default");
    expect(normalizeWebsiteLayoutTheme(null)).toBe("default");
    expect(normalizeWebsiteLayoutTheme("default")).toBe("default");
    expect(normalizeWebsiteLayoutTheme("classic")).toBe("classic");
    expect(normalizeWebsiteLayoutTheme("CLASSIC")).toBe("classic");
    expect(normalizeWebsiteLayoutTheme("emerald-gold")).toBe("default");

    const defaults = defaultPublicWebsiteConfig({ name: "জামিয়া দারুল উলুম" });
    expect(defaults.theme).toBe("emerald");
    expect(defaults.layout_theme).toBe("default");
    expect(defaults.show_results).toBe(false);
  });

  it("extracts plain registration_no and ignores legacy JSON metadata blobs or empty strings", () => {
    expect(extractPublicRegistrationNo("রেজি-১২৩৪৫")).toBe("রেজি-১২৩৪৫");
    expect(extractPublicRegistrationNo("  REG-2026-09  ")).toBe("REG-2026-09");
    expect(extractPublicRegistrationNo("")).toBeNull();
    expect(extractPublicRegistrationNo(null)).toBeNull();
    expect(extractPublicRegistrationNo('{"public_website":{"enabled":true}}')).toBeNull();
  });

  it("validates and projects leader_messages (max 2, plain text only, initials avatar fallback)", () => {
    expect(sanitizeLeaderMessages([])).toEqual([]);
    expect(sanitizeLeaderMessages(null)).toEqual([]);

    const validTwo = validateAndNormalizeLeaderMessages([
      {
        role_label: "মুহতামিমের বাণী",
        name: "মাওলানা আবদুল্লাহ",
        photo_url: "https://cdn.example.com/muhtamim.webp",
        message: "ইলম অর্জন প্রত্যেক মুসলিমের ওপর ফরজ।",
        phone: "01700000000",
      },
      {
        role_label: "নায়েবে মুহতামিমের বাণী",
        name: "মাওলানা মাহমুদ",
        photo_url: "",
        message: "আদব ও আমলের সমন্বয়ে দ্বীনি শিক্ষা।",
      },
    ]);

    expect(validTwo.ok).toBe(true);
    if (validTwo.ok) {
      expect(validTwo.messages).toHaveLength(2);
      expect(validTwo.messages[0]).toEqual({
        role_label: "মুহতামিমের বাণী",
        name: "মাওলানা আবদুল্লাহ",
        photo_url: "https://cdn.example.com/muhtamim.webp",
        message: "ইলম অর্জন প্রত্যেক মুসলিমের ওপর ফরজ।",
      });
      expect("phone" in (validTwo.messages[0] as unknown as Record<string, unknown>)).toBe(false);
      expect(validTwo.messages[1].photo_url).toBeUndefined();
    }

    const tooMany = validateAndNormalizeLeaderMessages([
      { role_label: "১", name: "ক", message: "বাণী ১" },
      { role_label: "২", name: "খ", message: "বাণী ২" },
      { role_label: "৩", name: "গ", message: "বাণী ৩" },
    ]);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) {
      expect(tooMany.error).toContain("সর্বোচ্চ ২টি");
    }

    const badPhoto = validateAndNormalizeLeaderMessages([
      {
        role_label: "মুহতামিমের বাণী",
        name: "মাওলানা ক",
        photo_url: "http://insecure.example.com/photo.jpg",
        message: "বাণী",
      },
    ]);
    expect(badPhoto.ok).toBe(false);
    if (!badPhoto.ok) {
      expect(badPhoto.error).toContain("https://");
    }

    const avatarHtml = renderToStaticMarkup(
      createElement(ClassicLeaderAvatar, {
        name: "মাওলানা মাহমুদ",
        photoUrl: undefined,
        swatchClass: "bg-emerald-700",
      })
    );
    expect(avatarHtml).toContain('data-leader-initials-avatar="true"');

    const escapedHtml = renderToStaticMarkup(
      createElement(ClassicExpandableText, {
        text: "<script>alert('xss')</script> দ্বীনি তালিম",
        maxChars: 500,
      })
    );
    expect(escapedHtml).toContain("&lt;script&gt;alert(&#x27;xss&#x27;)&lt;/script&gt;");
    expect(escapedHtml).not.toContain("<script>");
  });

  it("computes classCounts sorted by F102 class sequence ascending, excluding 0-student classes, only when show_stats is ON", () => {
    const rawClasses = [
      { id: "c-3", name: "মেশকাত", department: "কিতাব", description: "[seq:3] উচ্চতর মারহালা" },
      { id: "c-1", name: "ইবতেদায়ী", department: "সাধারণ", description: "[seq:1] প্রাথমিক" },
      { id: "c-2", name: "নাহবেমীর", department: "কিতাব", description: "[seq:2]" },
      { id: "c-empty", name: "ফাঁকা জামাত", department: "কিতাব", description: "[seq:0]" },
    ];
    const rawStudents = [
      { id: "s1", class_id: "c-3", name: "আহমদ" },
      { id: "s2", class_id: "c-1", name: "বেলাল" },
      { id: "s3", class_id: "c-1", name: "খালেদ" },
      { id: "s4", class_id: "c-2", name: "মাহমুদ" },
      { id: "s5", class_id: "c-3", name: "ওমর" },
      { id: "s6", class_id: "c-3", name: "সাঈদ" },
    ];

    const counts = computePublicClassStudentCounts(rawClasses, rawStudents);
    expect(counts).toEqual([
      { className: "ইবতেদায়ী", count: 2 },
      { className: "নাহবেমীর", count: 1 },
      { className: "মেশকাত", count: 3 },
    ]);
    expect(toBanglaDigits(counts[0].count)).toBe("২");

    const statsOffProjected = projectPublicWebsiteData({
      madrasaId: "m1",
      madrasaName: "জামিয়া",
      config: {
        ...defaultPublicWebsiteConfig({ name: "জামিয়া" }),
        show_stats: false,
      },
      rawClasses,
      rawTeachers: [],
      rawNotices: [],
      rawStudents,
    });
    expect(statsOffProjected.stats).toBeNull();

    const statsOnProjected = projectPublicWebsiteData({
      madrasaId: "m1",
      madrasaName: "জামিয়া",
      config: {
        ...defaultPublicWebsiteConfig({ name: "জামিয়া" }),
        show_stats: true,
        show_student_list: false,
      },
      rawClasses,
      rawTeachers: [],
      rawNotices: [],
      rawStudents,
    });
    expect(statsOnProjected.stats?.classCounts).toEqual([
      { className: "ইবতেদায়ী", count: 2 },
      { className: "নাহবেমীর", count: 1 },
      { className: "মেশকাত", count: 3 },
    ]);
    expect(statsOnProjected.students).toEqual([]);
  });

  it("validates important_links with strict href scheme check (https://, http://, /, # only)", () => {
    const valid = validateAndNormalizeImportantLinks([
      { label: "বেফাকুল মাদারিসিল আরাবিয়া", href: "https://wifaqbd.org" },
      { label: "ফলাফল পাতা", href: "/results" },
      { label: "যোগাযোগ", href: "#contact" },
    ]);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.links).toHaveLength(3);
    }

    const jsLink = validateAndNormalizeImportantLinks([
      { label: "ক্ষতিকর লিঙ্ক", href: "javascript:alert(1)" },
    ]);
    expect(jsLink.ok).toBe(false);

    const dataLink = validateAndNormalizeImportantLinks([
      { label: "ডাটা লিঙ্ক", href: "data:text/html,<script>alert(1)</script>" },
    ]);
    expect(dataLink.ok).toBe(false);

    const protocolRelative = validateAndNormalizeImportantLinks([
      { label: "প্রোটোকল রিলেটিভ", href: "//evil.example.com" },
    ]);
    expect(protocolRelative.ok).toBe(false);

    expect(
      sanitizeImportantLinks([
        { label: "বৈধ", href: "https://example.com" },
        { label: "অবৈধ", href: "javascript:void(0)" },
      ])
    ).toEqual([{ label: "বৈধ", href: "https://example.com/" }]);
  });

  it("renders ClassicPublicHome with ticker, registration block, leader messages, classCounts, important links, and omits empty blocks", () => {
    const baseConfig = defaultPublicWebsiteConfig({
      name: "জামিয়া ইসলামিয়া",
      address: "ঢাকা",
      phone: "০১৭০০০০০০০০",
      email: "info@jamia.edu.bd",
    });

    const siteEmpty: ResolvedPublicWebsite = projectPublicWebsiteData({
      madrasaId: "m1",
      madrasaName: "জামিয়া ইসলামিয়া",
      rawRegistrationNo: null,
      config: {
        ...baseConfig,
        layout_theme: "classic",
        show_notices: true,
        show_stats: false,
        leader_messages: [],
        important_links: [],
      },
      rawClasses: [],
      rawTeachers: [],
      rawNotices: [],
      rawStudents: [],
    });

    const emptyHtml = renderToStaticMarkup(
      createElement(ClassicPublicHome, { slug: "jamia", site: siteEmpty })
    );
    expect(emptyHtml).toContain('data-layout-theme="classic"');
    expect(emptyHtml).not.toContain('data-classic-ticker="true"');
    expect(emptyHtml).not.toContain('data-classic-identity-block="true"');
    expect(emptyHtml).not.toContain('data-classic-section="leader-messages"');
    expect(emptyHtml).not.toContain('data-classic-section="important-links"');
    expect(emptyHtml).not.toContain("EIIN");
    expect(emptyHtml).not.toContain("School Code");

    const siteFull: ResolvedPublicWebsite = projectPublicWebsiteData({
      madrasaId: "m1",
      madrasaName: "জামিয়া ইসলামিয়া",
      rawRegistrationNo: "বেফাক-৪৫৬৭",
      config: {
        ...baseConfig,
        layout_theme: "classic",
        show_notices: true,
        show_stats: true,
        show_results: true,
        leader_messages: [
          {
            role_label: "মুহতামিমের বাণী",
            name: "মাওলানা আবদুল করিম",
            message: "দ্বীনি শিক্ষার আলো ঘরে ঘরে পৌঁছে দিন।",
          },
        ],
        important_links: [
          { label: "বেফাক ওয়েবসাইট", href: "https://wifaqbd.org" },
        ],
      },
      rawClasses: [{ id: "c1", name: "তাকমীল", department: "কিতাব", description: "[seq:1]" }],
      rawTeachers: [{ id: "t1", name: "উস্তাদ ১", role: "teacher" }],
      rawNotices: [
        { id: "n1", title: "ভর্তি বিজ্ঞপ্তি ২০২৬", content: "ভর্তি চলছে", target_audience: "All", created_at: "2026-01-10T00:00:00Z" },
      ],
      rawStudents: [{ id: "s1", class_id: "c1", name: "ছাত্র ১" }],
      rawPublishedExams: [
        { id: "ex-1", name: "বার্ষিক পরীক্ষা ২০২৬", is_published: true, start_date: "2026-03-01" },
      ],
    });

    const fullHtml = renderToStaticMarkup(
      createElement(ClassicPublicHome, { slug: "jamia", site: siteFull })
    );
    expect(fullHtml).toContain('data-classic-ticker="true"');
    expect(fullHtml).toContain("public-notice-ticker-track");
    expect(fullHtml).not.toContain("<marquee");
    expect(fullHtml).toContain('data-classic-identity-block="true"');
    expect(fullHtml).toContain("রেজি. নং: বেফাক-৪৫৬৭");
    expect(fullHtml).toContain('data-classic-section="leader-messages"');
    expect(fullHtml).toContain("পরিচালকদের বাণী");
    expect(fullHtml).toContain("মাওলানা আবদুল করিম");
    expect(fullHtml).toContain('data-classic-section="results"');
    expect(fullHtml).toContain("বার্ষিক পরীক্ষা ২০২৬");
    expect(fullHtml).toContain('data-classic-section="stats"');
    expect(fullHtml).toContain("জামাতভিত্তিক শিক্ষার্থী পরিসংখ্যান");
    expect(fullHtml).toContain("তাকমীল");
    expect(fullHtml).toContain('data-classic-section="important-links"');
    expect(fullHtml).toContain("গুরুত্বপূর্ণ লিঙ্ক সমূহ");

    const globalsCss = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
    expect(globalsCss).toContain("@keyframes publicNoticeTicker");
    expect(globalsCss).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("FOLLOWUP108 — Notice publishing label & public exam results section", () => {
  it("shows explicit website publishing hint on 'All' audience option in notice page", () => {
    const noticePageSource = readFileSync(
      join(process.cwd(), "app/dashboard/communication/notices/page.tsx"),
      "utf8"
    );
    expect(noticePageSource).toContain(
      '<option value="All">সকলের জন্য (ওয়েবসাইটে প্রকাশিত হবে)</option>'
    );
  });

  it("rewrites subdomain /results route to /s/[slug]/results", () => {
    const rewritePath = resolveSubdomainPublicRewrite("/results", "jamia");
    expect(rewritePath).toBe("/s/jamia/results");
  });

  it("matches student by full prefixed ID or bare number scoped to tenant, rejecting foreign prefixes and phone numbers", () => {
    const tenantStudents = [
      {
        id: "stu-uuid-1",
        madrasa_id: "m-muse",
        student_id: "480001",
        name: "মুহাম্মাদ ওমর",
        roll_number: 1,
        class_id: "c-1",
      },
      {
        id: "stu-uuid-2",
        madrasa_id: "m-muse",
        student_id: "480002",
        name: "আবদুর রহমান",
        roll_number: 2,
        class_id: "c-1",
      },
    ];

    const byFullWithHyphen = matchTenantStudentByPublicId({
      rawIdentifier: "MUSE-480001",
      tenantPrefix: "MUSE",
      showPrefix: true,
      students: tenantStudents,
    });
    expect(byFullWithHyphen?.student.id).toBe("stu-uuid-1");
    expect(byFullWithHyphen?.displayId).toBe("MUSE-480001");

    const byFullWithoutHyphenBangla = matchTenantStudentByPublicId({
      rawIdentifier: "muse৪৮০০০১",
      tenantPrefix: "MUSE",
      showPrefix: true,
      students: tenantStudents,
    });
    expect(byFullWithoutHyphenBangla?.student.id).toBe("stu-uuid-1");

    const byBareNumber = matchTenantStudentByPublicId({
      rawIdentifier: "480001",
      tenantPrefix: "MUSE",
      showPrefix: true,
      students: tenantStudents,
    });
    expect(byBareNumber?.student.id).toBe("stu-uuid-1");

    const byBareBanglaNumber = matchTenantStudentByPublicId({
      rawIdentifier: "৪৮০০০২",
      tenantPrefix: "MUSE",
      showPrefix: true,
      students: tenantStudents,
    });
    expect(byBareBanglaNumber?.student.id).toBe("stu-uuid-2");

    const foreignPrefix = matchTenantStudentByPublicId({
      rawIdentifier: "OTHER-480001",
      tenantPrefix: "MUSE",
      showPrefix: true,
      students: tenantStudents,
    });
    expect(foreignPrefix).toBeNull();

    const phoneNumber = matchTenantStudentByPublicId({
      rawIdentifier: "01711000000",
      tenantPrefix: "MUSE",
      showPrefix: true,
      students: tenantStudents,
    });
    expect(phoneNumber).toBeNull();
  });

  it("enforces show_results guard (404 when OFF), hides unpublished exams, and isolates single student result with zero classmate leakage", async () => {
    const madrasaBase = {
      id: "m-muse",
      name: "জামিয়া মুসআব",
      slug: "muse",
      address: "ঢাকা",
      phone: "০১৭০০০০০০০০",
      email: "info@muse.edu.bd",
      madrasa_prefix: "MUSE",
      show_student_id_prefix: true,
    };

    const fixtures = {
      madrasa: {
        ...madrasaBase,
        registration_no: "বেফাক-৯৯৮৮",
      },
      madrasaSettings: [
        {
          madrasa_id: "m-muse",
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: {
            ...defaultPublicWebsiteConfig({ name: "জামিয়া মুসআব" }),
            enabled: true,
            slug: "muse",
            show_results: false,
          },
        },
      ],
      classes: [{ id: "cls-1", madrasa_id: "m-muse", name: "শরহে বেকায়া", department: "কিতাব" }],
      students: [
        {
          id: "stu-1",
          madrasa_id: "m-muse",
          student_id: "480001",
          first_name: "মুহাম্মাদ",
          last_name: "ওমর",
          name: "মুহাম্মাদ ওমর",
          roll_number: "১",
          class_name: "শরহে বেকায়া",
          class_id: "cls-1",
          guardian_phone: "01711111111",
          address: "গোপন ঠিকানা ১",
        },
        {
          id: "stu-2",
          madrasa_id: "m-muse",
          student_id: "480002",
          first_name: "সহপাঠী",
          last_name: "যায়েদ",
          name: "সহপাঠী যায়েদ",
          roll_number: "২",
          class_name: "শরহে বেকায়া",
          class_id: "cls-1",
          guardian_phone: "01822222222",
          address: "গোপন ঠিকানা ২",
        },
      ],
      exams: [
        {
          id: "exam-pub",
          madrasa_id: "m-muse",
          class_id: "cls-1",
          name: "অর্ধবার্ষিক পরীক্ষা ২০২৬",
          start_date: "2026-06-15",
          status: "Published",
          is_published: true,
          ranking_method: "points",
          classes: { name: "শরহে বেকায়া" },
        },
        {
          id: "exam-unpub",
          madrasa_id: "m-muse",
          class_id: "cls-1",
          name: "অপ্রকাশিত পরীক্ষা ২০২৬",
          start_date: "2026-09-15",
          status: "Draft",
          is_published: false,
          ranking_method: "points",
          classes: { name: "শরহে বেকায়া" },
        },
      ],
      subjects: [
        {
          id: "sub-1",
          madrasa_id: "m-muse",
          exam_id: "exam-pub",
          class_id: "cls-1",
          name: "হিদায়া",
          subject_name: "হিদায়া",
          total_marks: 100,
          pass_marks: 33,
          sub_parts: [
            { key: "written", name: "লিখিত", max_marks: 70 },
            { key: "oral", name: "মৌখিক", max_marks: 30 },
          ],
        },
      ],
      examResults: [
        {
          id: "res-1",
          madrasa_id: "m-muse",
          exam_id: "exam-pub",
          student_id: "stu-1",
          class_id: "cls-1",
          subject_id: "sub-1",
          subject_name: "হিদায়া",
          total_marks: 100,
          marks_obtained: 85,
          sub_part_marks: { written: 60, oral: 25 },
        },
        {
          id: "res-2",
          madrasa_id: "m-muse",
          exam_id: "exam-pub",
          student_id: "stu-2",
          class_id: "cls-1",
          subject_id: "sub-1",
          subject_name: "হিদায়া",
          total_marks: 100,
          marks_obtained: 92,
          sub_part_marks: { written: 65, oral: 27 },
        },
        {
          id: "res-3",
          madrasa_id: "m-muse",
          exam_id: "exam-unpub",
          student_id: "stu-1",
          class_id: "cls-1",
          subject_id: "sub-1",
          subject_name: "হিদায়া",
          total_marks: 100,
          marks_obtained: 90,
        },
      ],
    };

    const metaOverride = {
      examsIsPublished: true,
      examsRankingMethod: true,
      examResultsMadrasaId: true,
      subjectsPassMarks: true,
      subjectsSubParts: true,
      examResultsSubMarks: true,
    };

    // 1. When show_results is OFF: route guard denies access (404) & publishedExams is empty
    const dbOff = createInMemoryResultDb(fixtures);
    const siteOff = await resolvePublicWebsiteBySlug("muse", dbOff as never);
    expect(siteOff).not.toBeNull();
    expect(canAccessPublicArchiveSection(siteOff!, "results")).toBe(false);
    expect(siteOff!.publishedExams).toEqual([]);

    const lookupWhenOff = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-pub",
      studentIdentifier: "MUSE-480001",
      dbClient: dbOff as never,
      metaOverride,
    });
    expect(lookupWhenOff.allowed).toBe(false);

    // 2. Turn show_results ON
    fixtures.madrasaSettings[0].setting_value = {
      ...defaultPublicWebsiteConfig({ name: "জামিয়া মুসআব" }),
      enabled: true,
      slug: "muse",
      show_results: true,
    };
    const dbOn = createInMemoryResultDb(fixtures);
    const siteOn = await resolvePublicWebsiteBySlug("muse", dbOn as never);
    expect(canAccessPublicArchiveSection(siteOn!, "results")).toBe(true);
    expect(siteOn!.publishedExams).toEqual([
      {
        id: "exam-pub",
        name: "অর্ধবার্ষিক পরীক্ষা ২০২৬",
        start_date: "2026-06-15",
        published_at: null,
      },
    ]);

    // 3. Direct query with unpublished exam ID returns generic not-found message and no result
    const unpublishedLookup = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-unpub",
      studentIdentifier: "MUSE-480001",
      dbClient: dbOn as never,
      metaOverride,
    });
    expect(unpublishedLookup.allowed).toBe(true);
    expect(unpublishedLookup.result).toBeNull();
    expect(unpublishedLookup.notFoundMessage).toBe(PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE);

    // 4. Published exam + valid full ID OR bare number returns ONLY single student's result
    const fullIdLookup = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-pub",
      studentIdentifier: "MUSE-480001",
      dbClient: dbOn as never,
      metaOverride,
    });
    expect(fullIdLookup.allowed).toBe(true);
    expect(fullIdLookup.notFoundMessage).toBeNull();
    expect(fullIdLookup.result).not.toBeNull();
    expect(fullIdLookup.result?.studentName).toBe("মুহাম্মাদ ওমর");
    expect(fullIdLookup.result?.studentDisplayId).toBe("MUSE-480001");
    expect(fullIdLookup.result?.className).toBe("শরহে বেকায়া");
    expect(fullIdLookup.result?.rollNumber).toBe("১");
    expect(fullIdLookup.result?.totalObtained).toBe(85);
    expect(fullIdLookup.result?.totalMax).toBe(100);
    expect(fullIdLookup.result?.meritPosition).toBe(2);
    expect(fullIdLookup.result?.subjects[0].subParts).toEqual([
      { key: "written", name: "লিখিত", maxMarks: 70, obtainedMarks: "60" },
      { key: "oral", name: "মৌখিক", maxMarks: 30, obtainedMarks: "25" },
    ]);

    // Proof that zero classmate data or PII is present in the lookup payload
    const serialized = JSON.stringify(fullIdLookup);
    expect(serialized).not.toContain("সহপাঠী যায়েদ");
    expect(serialized).not.toContain("480002");
    expect(serialized).not.toContain("01711111111");
    expect(serialized).not.toContain("01822222222");
    expect(serialized).not.toContain("গোপন ঠিকানা");

    const bareNumberLookup = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-pub",
      studentIdentifier: "480001",
      dbClient: dbOn as never,
      metaOverride,
    });
    expect(bareNumberLookup.result?.studentDisplayId).toBe("MUSE-480001");
    expect(bareNumberLookup.result?.studentName).toBe("মুহাম্মাদ ওমর");

    // 5. Unknown ID or phone number returns generic Bengali not-found message
    const unknownIdLookup = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-pub",
      studentIdentifier: "999999",
      dbClient: dbOn as never,
      metaOverride,
    });
    expect(unknownIdLookup.result).toBeNull();
    expect(unknownIdLookup.notFoundMessage).toBe(PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE);

    const phoneLookup = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-pub",
      studentIdentifier: "01711111111",
      dbClient: dbOn as never,
      metaOverride,
    });
    expect(phoneLookup.result).toBeNull();
    expect(phoneLookup.notFoundMessage).toBe(PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE);
  });

  it("projects single-student exam result with strict whitelist fields only", () => {
    const projected = projectSingleStudentPublicExamResult({
      exam: {
        id: "ex-1",
        name: "বার্ষিক পরীক্ষা",
      },
      student: {
        first_name: "মুহাম্মাদ",
        last_name: "ওমর",
        roll_number: "১",
        class_name: "মেশকাত",
      },
      studentDisplayId: "MUSE-480001",
      summary: {
        hasMarks: true,
        totalObtained: 88,
        totalMax: 100,
        percentage: 88,
        gpa: 5,
        gradeLabel: "মুমতাজ (A+)",
        gradeColor: "emerald",
        isPassed: true,
        statusLabel: "উত্তীর্ণ",
        subjects: [
          {
            subjectName: "মেশকাত শরীফ",
            hasEntered: true,
            marksObtained: 88,
            totalMarks: 100,
            percentage: 88,
            gpa: 5,
            gradeLabel: "মুমতাজ (A+)",
            gradeColor: "emerald",
            isFailed: false,
            subParts: [],
          },
        ],
      },
      merit: {
        meritPosition: 1,
        formattedPosition: "১ম স্থান",
      },
    });

    expect(projected).not.toBeNull();
    expect(Object.keys(projected!).sort()).toEqual(
      [
        "className",
        "examId",
        "examName",
        "formattedMeritPosition",
        "gpa",
        "gradeColor",
        "gradeLabel",
        "isPassed",
        "meritPosition",
        "percentage",
        "rollNumber",
        "statusLabel",
        "studentDisplayId",
        "studentName",
        "subjects",
        "totalMax",
        "totalObtained",
      ].sort()
    );
  });

  it("FOLLOWUP122: resolves exam label from DB `title` column in both projectPublicWebsiteData and lookupPublicStudentExamResult", async () => {
    const cfg = {
      ...defaultPublicWebsiteConfig({ name: "জামিয়া মুসআব" }),
      enabled: true,
      slug: "muse",
      show_results: true,
    };

    // Real DB exam rows carry `title` (no `name` property)
    const projectedSite = projectPublicWebsiteData({
      madrasaId: "madrasa-muse",
      madrasaName: "জামিয়া মুসআব",
      config: cfg,
      rawPublishedExams: [
        {
          id: "exam-db-1",
          madrasa_id: "madrasa-muse",
          title: "বার্ষিক পরীক্ষা ২০২৬ (তালিমাত)",
          is_published: true,
          start_date: "2026-11-20",
        },
        {
          id: "exam-db-draft",
          madrasa_id: "madrasa-muse",
          title: "খসড়া পরীক্ষা",
          is_published: false,
        },
        {
          id: "exam-db-other-tenant",
          madrasa_id: "madrasa-other",
          title: "অন্য মাদরাসার পরীক্ষা",
          is_published: true,
        },
      ],
    });

    expect(projectedSite.publishedExams).toEqual([
      {
        id: "exam-db-1",
        name: "বার্ষিক পরীক্ষা ২০২৬ (তালিমাত)",
        start_date: "2026-11-20",
        published_at: null,
      },
    ]);

    // End-to-end through lookupPublicStudentExamResult with real DB-shaped exam row
    const fixtures = {
      madrasa: {
        id: "madrasa-muse",
        name: "জামিয়া মুসআব",
        slug: "muse",
        prefix: "MUSE",
        platform_status: "active",
        registration_no: JSON.stringify({
          prefix: "MUSE",
          show_student_id_prefix: true,
        }),
      },
      madrasaSettings: [
        {
          madrasa_id: "madrasa-muse",
          namespace: "website",
          setting_key: "public_website_config",
          setting_value: cfg,
        },
      ],
      classes: [{ id: "cls-1", madrasa_id: "madrasa-muse", name: "শরহে বেকায়া" }],
      exams: [
        {
          id: "exam-db-1",
          madrasa_id: "madrasa-muse",
          class_id: "cls-1",
          title: "বার্ষিক পরীক্ষা ২০২৬ (তালিমাত)",
          is_published: true,
          start_date: "2026-11-20",
          status: "Published",
          ranking_method: "points",
          classes: { name: "শরহে বেকায়া" },
        },
      ],
      subjects: [
        {
          id: "sub-1",
          madrasa_id: "madrasa-muse",
          exam_id: "exam-db-1",
          class_id: "cls-1",
          name: "হিদায়া",
          subject_name: "হিদায়া",
          total_marks: 100,
          pass_marks: 33,
        },
      ],
      examResults: [
        {
          id: "res-1",
          madrasa_id: "madrasa-muse",
          exam_id: "exam-db-1",
          student_id: "stu-1",
          class_id: "cls-1",
          subject_id: "sub-1",
          subject_name: "হিদায়া",
          total_marks: 100,
          marks_obtained: 90,
        },
      ],
      students: [
        {
          id: "stu-1",
          madrasa_id: "madrasa-muse",
          first_name: "মুহাম্মাদ",
          last_name: "ওমর",
          roll_number: "১",
          class_id: "cls-1",
          class_name: "শরহে বেকায়া",
          student_id: "MUSE-480001",
          created_at: "2026-01-01T00:00:00Z",
          classes: { id: "cls-1", name: "শরহে বেকায়া" },
        },
      ],
    };

    const db = createInMemoryResultDb(fixtures);
    const metaOverride = {
      examsIsPublished: true,
      examsRankingMethod: true,
      examResultsMadrasaId: true,
      subjectsPassMarks: true,
    };

    const lookup = await lookupPublicStudentExamResult({
      slug: "muse",
      examId: "exam-db-1",
      studentIdentifier: "MUSE-480001",
      dbClient: db as never,
      metaOverride,
    });

    expect(lookup.allowed).toBe(true);
    expect(lookup.exams).toEqual([
      {
        id: "exam-db-1",
        name: "বার্ষিক পরীক্ষা ২০২৬ (তালিমাত)",
        start_date: "2026-11-20",
        published_at: null,
      },
    ]);
    expect(lookup.result?.examName).toBe("বার্ষিক পরীক্ষা ২০২৬ (তালিমাত)");
  });
});
