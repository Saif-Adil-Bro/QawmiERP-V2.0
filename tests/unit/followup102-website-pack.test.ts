import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  formatClassDescription,
  parseClassDescription,
  sortClassesBySequence,
  stripClassSequencePrefix,
} from "@/lib/class-description";
import {
  CMS_PAGE_SCOPE_CLASS,
  extractPlainTextFromHtml,
  plainTextToSafeHtml,
  sanitizeAndScopeCss,
  sanitizePublicPageHtml,
  splitStyleBlocksFromHtml,
} from "@/lib/public-website-sanitizer";
import {
  defaultPublicWebsiteConfig,
  normalizeHeroCarouselEffect,
  normalizeHeroCarouselInterval,
  projectPublicWebsiteData,
  sanitizeHeroSlides,
  validateAndNormalizeCustomPages,
  validateAndNormalizeHeroSlides,
  validateHeroCtaHref,
} from "@/lib/public-website";
import { curateClassList } from "@/lib/admissions";

const MADRASA_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const MADRASA_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("FOLLOWUP102 — Part B: Class [seq:N] Strip & Sequence Sorting", () => {
  it("parses, strips, and formats [seq:N] prefixes cleanly without duplication", () => {
    expect(parseClassDescription("[seq:1] প্রাথমিক নূরানী বিভাগ")).toEqual({
      sequence: 1,
      actualDescription: "প্রাথমিক নূরানী বিভাগ",
    });
    expect(parseClassDescription("[seq:12]")).toEqual({
      sequence: 12,
      actualDescription: "",
    });
    expect(parseClassDescription("সাধারণ বিবরণ")).toEqual({
      sequence: 0,
      actualDescription: "সাধারণ বিবরণ",
    });
    expect(parseClassDescription(null)).toEqual({
      sequence: 0,
      actualDescription: "",
    });
    expect(stripClassSequencePrefix("  [seq:3] হিফজুল কুরআন  ")).toBe("হিফজুল কুরআন");
    expect(formatClassDescription(4, "[seq:1] পুরাতন বিবরণ")).toBe(
      "[seq:4] পুরাতন বিবরণ"
    );
    expect(formatClassDescription(2, "নাযেরা")).toBe("[seq:2] নাযেরা");
  });

  it("sorts positive sequences ascending, placing missing/0/9999 after sequenced items alphabetically (bn)", () => {
    const input = [
      { id: "c-unset-b", name: "হিদায়া", description: "বিবরণ নেই" },
      { id: "c-10", name: "দাওরায়ে হাদিস", description: "[seq:10] তাকমীল" },
      { id: "c-9999", name: "আদব", description: "[seq:9999] অতিরিক্ত" },
      { id: "c-1", name: "নূরানী", description: "[seq:1] প্রাথমিক" },
      { id: "c-2", name: "নাযেরা", description: "[seq:2]" },
      { id: "c-0", name: "কিতাব", description: "[seq:0] শূন্য ক্রম" },
    ];

    const sorted = sortClassesBySequence(input);
    expect(sorted.map((c) => c.id)).toEqual([
      "c-1",
      "c-2",
      "c-10",
      "c-9999",
      "c-0",
      "c-unset-b",
    ]);
  });

  it("strips [seq:N] from PublicDepartmentItem.description and sorts departments by sequence in projectPublicWebsiteData", () => {
    const cfg = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_A, name: "Jamia A" }),
      enabled: true,
      slug: "jamia-a",
      show_departments: true,
    };

    const site = projectPublicWebsiteData({
      madrasaId: MADRASA_A,
      madrasaName: "Jamia A",
      config: cfg,
      rawClasses: [
        { id: "c3", madrasa_id: MADRASA_A, name: "দাওরায়ে হাদিস", description: "[seq:3] সর্বোচ্চ জামাত" },
        { id: "c1", madrasa_id: MADRASA_A, name: "নূরানী ১ম", description: "[seq:1] শিশু শ্রেণি" },
        { id: "c2", madrasa_id: MADRASA_A, name: "হিফজ বিভাগ", description: "[seq:2]" },
        { id: "c-none", madrasa_id: MADRASA_A, name: "ইফতা বিভাগ", description: "ফতোয়া গবেষণা" },
      ],
    });

    expect(site.departments.map((d) => d.name)).toEqual([
      "নূরানী ১ম",
      "হিফজ বিভাগ",
      "দাওরায়ে হাদিস",
      "ইফতা বিভাগ",
    ]);
    expect(site.departments[0]).toEqual({
      id: "c1",
      name: "নূরানী ১ম",
      description: "শিশু শ্রেণি",
      sequence: 1,
    });
    expect(site.departments[1]).toEqual({
      id: "c2",
      name: "হিফজ বিভাগ",
      description: null,
      sequence: 2,
    });
    expect(site.departments[2].description).toBe("সর্বোচ্চ জামাত");
    expect(site.departments[3].description).toBe("ফতোয়া গবেষণা");
    expect(JSON.stringify(site.departments)).not.toContain("[seq:");
  });

  it("sorts public admission classes by [seq:N] in curateClassList", () => {
    const curated = curateClassList([
      { id: "c-10", name: "দাওরায়ে হাদিস", description: "[seq:10] তাকমীল" },
      { id: "c-1", name: "নূরানী ১ম", description: "[seq:1] প্রাথমিক" },
      { id: "c-2", name: "হিফজ বিভাগ", description: "[seq:2] কুরআন হিফজ" },
    ]);
    expect(curated.map((c) => c.name)).toEqual([
      "নূরানী ১ম",
      "হিফজ বিভাগ",
      "দাওরায়ে হাদিস",
    ]);
  });
});

describe("FOLLOWUP102 — Part C: Custom Page HTML + Scoped CSS Sanitizer", () => {
  it("preserves allowed formatting tags, tables, https images, safe links, safe inline styles, and scopes <style> under .qawmi-cms-page", () => {
    const input = `
      <style>
        .hero-box { background-color: #ecfdf5; padding: 16px; border-radius: 12px; }
        h2, p { color: #065f46; }
        body { line-height: 1.8; }
        @media (max-width: 640px) { .hero-box { padding: 10px; } }
      </style>
      <div class="hero-box" style="text-align: center; border: 1px solid #a7f3d0;">
        <h2>ভর্তি নিয়মাবলি</h2>
        <p><strong>জরুরি:</strong> <em>সকল</em> <u>নিয়ম</u> মেনে চলুন।</p>
        <ul><li>প্রথম শর্ত</li><li>দ্বিতীয় শর্ত</li></ul>
        <blockquote>ইলম অর্জন করা ফরজ</blockquote>
        <a href="https://qawmierp.shop/admission" target="_blank">আবেদন লিংক</a>
        <img src="https://cdn.example.com/banner.jpg" alt="ব্যানার" width="600" />
        <table><thead><tr><th>জামাত</th><th>ফি</th></tr></thead><tbody><tr><td colspan="2">নূরানী</td></tr></tbody></table>
      </div>
    `;

    const res = sanitizePublicPageHtml(input);

    // Scoped CSS prefixes every selector under .qawmi-cms-page
    expect(res.scopedCss).toContain(`.${CMS_PAGE_SCOPE_CLASS} .hero-box`);
    expect(res.scopedCss).toContain(`.${CMS_PAGE_SCOPE_CLASS} h2, .${CMS_PAGE_SCOPE_CLASS} p`);
    expect(res.scopedCss).toContain(`.${CMS_PAGE_SCOPE_CLASS} { line-height: 1.8; }`);
    expect(res.scopedCss).toContain("@media (max-width: 640px)");

    // Safe HTML tags and attributes preserved
    expect(res.html).toContain('<div class="hero-box" style="text-align: center; border: 1px solid #a7f3d0">');
    expect(res.html).toContain("<h2>ভর্তি নিয়মাবলি</h2>");
    expect(res.html).toContain("<strong>জরুরি:</strong>");
    expect(res.html).toContain("<blockquote>ইলম অর্জন করা ফরজ</blockquote>");
    expect(res.html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(res.html).toContain('<img src="https://cdn.example.com/banner.jpg" alt="ব্যানার" width="600" loading="lazy" />');
    expect(res.html).toContain('<td colspan="2">নূরানী</td>');

    // Re-sanitizing the combined output is idempotent (no double .qawmi-cms-page prefix)
    const resAgain = sanitizePublicPageHtml(res.combined);
    expect(resAgain.scopedCss).toBe(res.scopedCss);
    expect(resAgain.scopedCss).not.toContain(`.${CMS_PAGE_SCOPE_CLASS} .${CMS_PAGE_SCOPE_CLASS}`);
  });

  it("strips dangerous tags, event handlers, javascript:/data: URLs, DOM-clobbering ids, and unsafe CSS", () => {
    const malicious = `
      <style>
        @import url("https://evil.com/x.css");
        .bad {
          background-image: url(https://evil.com/tracker.png);
          background: url('javascript:alert(1)');
          width: expression(alert(1));
          color: exp\\72 ession(alert(2));
          behavior: url(xss.htc);
          -moz-binding: url(xss.xml);
          position: fixed;
          z-index: 99999;
          padding: 12px;
        }
      </style>
      <script>window.pwned = true; alert("xss");</script>
      <iframe src="https://evil.com/phish">secret iframe</iframe>
      <object data="evil.swf">bad object</object>
      <embed src="evil.swf" />
      <form action="https://evil.com"><input type="password" name="pw" /><button>Steal</button></form>
      <svg onload="alert(1)"><circle r="10" /></svg>
      <meta http-equiv="refresh" content="0;url=https://evil.com" />
      <link rel="stylesheet" href="https://evil.com/a.css" />
      <base href="https://evil.com/" />
      <p id="public-mobile-nav" onclick="alert(1)" onmouseover="evil()" style="color: red; position: fixed; background: url(https://evil.com/x);">নিরাপদ লেখা</p>
      <a href="javascript:alert(1)">খতরনাক লিংক</a>
      <a href="data:text/html,<script>alert(1)</script>">ডেটা লিংক</a>
      <img src="http://insecure.example.com/a.jpg" onerror="alert(1)" />
      <img src="data:image/svg+xml,<svg onload=alert(1)>" />
    `;

    const res = sanitizePublicPageHtml(malicious);

    // Zero dangerous tags or script payloads survive
    expect(res.html).not.toMatch(/<script/i);
    expect(res.html).not.toContain("window.pwned");
    expect(res.html).not.toMatch(/<iframe/i);
    expect(res.html).not.toContain("secret iframe");
    expect(res.html).not.toMatch(/<object|<embed|<form|<input|<button|<svg|<meta|<link|<base/i);

    // Zero event handlers, DOM-clobbering ids, or dangerous URL schemes survive
    expect(res.html).not.toMatch(/onclick|onerror|onload|onmouseover/i);
    expect(res.html).not.toContain("public-mobile-nav");
    expect(res.html).not.toMatch(/javascript:|data:|vbscript:/i);
    expect(res.html).not.toMatch(/<img/i);

    // Safe text inside <p> survives with only safe CSS property `color: red`
    expect(res.html).toContain('<p style="color: red">নিরাপদ লেখা</p>');

    // Dangerous CSS stripped; safe `padding: 12px` preserved & scoped
    expect(res.scopedCss).not.toMatch(/@import|url\(|expression|behavior|-moz-binding|position|z-index/i);
    expect(res.scopedCss).toBe(`.${CMS_PAGE_SCOPE_CLASS} .bad { padding: 12px; }`);
  });

  it("keeps legacy plain-text pages untouched as content_format='text' and sanitizes 'html' pages in validateAndNormalizeCustomPages", () => {
    const res = validateAndNormalizeCustomPages([
      {
        slug: "legacy-plain",
        title: "পুরাতন পেজ",
        body: "প্রথম প্যারা\n\nদ্বিতীয় <প্যারা>",
        is_published: true,
        sort_order: 0,
      },
      {
        slug: "rich-page",
        title: "নতুন রিচ পেজ",
        content_format: "html",
        body: "<h2>স্বাগতম</h2><script>alert(1)</script><p>তথ্য</p>",
        is_published: true,
        sort_order: 1,
      },
    ]);

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.pages[0].content_format).toBe("text");
      // Legacy plain text is NOT HTML-escaped or modified (React escapes at render time)
      expect(res.pages[0].body).toBe("প্রথম প্যারা\n\nদ্বিতীয় <প্যারা>");

      expect(res.pages[1].content_format).toBe("html");
      expect(res.pages[1].body).toBe("<h2>স্বাগতম</h2><p>তথ্য</p>");
      expect(res.pages[1].body).not.toContain("<script");
    }
  });

  it("preserves <style> blocks across Visual <-> Code splits and extracts clean plain text", () => {
    const raw = `<style>.box { color: #111; }</style>\n<div class="box"><h2>হ্যালো</h2><p>বাংলা টেক্সট</p></div>`;
    const split = splitStyleBlocksFromHtml(raw);
    expect(split.styleBlocks).toBe("<style>.box { color: #111; }</style>");
    expect(split.bodyHtml).toBe('<div class="box"><h2>হ্যালো</h2><p>বাংলা টেক্সট</p></div>');

    expect(extractPlainTextFromHtml(raw)).toBe("হ্যালো বাংলা টেক্সট");
    expect(plainTextToSafeHtml("লাইন ১\nলাইন ২\n\nদ্বিতীয় প্যারা")).toBe(
      "<p>লাইন ১<br />লাইন ২</p>\n<p>দ্বিতীয় প্যারা</p>"
    );
    expect(sanitizeAndScopeCss("h2 { color: navy; }")).toBe(
      `.${CMS_PAGE_SCOPE_CLASS} h2 { color: navy; }`
    );
  });
});

describe("FOLLOWUP102 — Part A: Committee Section Whitelist Projection", () => {
  const sampleCommittees = [
    {
      id: "com-1",
      name: "মজলিসে শুরা",
      type: "shura",
      formed_date: "2024-01-01",
      is_active: true,
      created_by: "admin-secret-uuid",
      meetings: [{ title: "গোপন বাজেট মিটিং", minutes: "গোপন সিদ্ধান্ত" }],
      decisions: ["বেতন বৃদ্ধি"],
      members: [
        {
          id: "m-1",
          name: "মাওলানা আব্দুর রহমান",
          role: "সভাপতি",
          staff_id: "staff-secret-1",
          phone: "01711000001",
          address: "গোপন ঠিকানা",
          photo_url: "https://cdn.example.com/chair.jpg",
        },
        {
          id: "m-2",
          name: "মুফতি সাইফুল্লাহ",
          role: "সম্পাদক",
          phone: "01711000002",
          photo_url: "javascript:alert(1)",
        },
      ],
    },
    {
      id: "com-inactive",
      name: "বিলুপ্ত কমিটি",
      is_active: false,
      members: [{ id: "m-x", name: "পুরাতন সদস্য", role: "সদস্য" }],
    },
    {
      id: "com-empty",
      name: "খালি কমিটি",
      is_active: true,
      members: [],
    },
    {
      id: "com-2",
      name: "কার্যনির্বাহী কমিটি",
      is_active: true,
      members: [{ id: "m-3", name: "হাফেজ মাহমুদ", role: "সদস্য", photo_url: "" }],
    },
    {
      id: "com-foreign",
      madrasa_id: MADRASA_B,
      name: "অন্য মাদ্রাসার কমিটি",
      is_active: true,
      members: [{ id: "m-f", name: "বিদেশী সদস্য", role: "সভাপতি" }],
    },
  ];

  it("defaults show_committee to false and omits all committee data when OFF", () => {
    const cfg = defaultPublicWebsiteConfig({ madrasaId: MADRASA_A, name: "Jamia A" });
    expect(cfg.show_committee).toBe(false);

    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_A,
      madrasaName: "Jamia A",
      config: cfg,
      rawCommittees: sampleCommittees,
    });

    expect(projected.committees).toEqual([]);
    expect(JSON.stringify(projected)).not.toContain("মজলিসে শুরা");
    expect(JSON.stringify(projected)).not.toContain("মাওলানা আব্দুর রহমান");
  });

  it("projects strictly whitelisted committee fields in saved order and strips phone/staff_id/meetings/decisions/created_by", () => {
    const cfg = {
      ...defaultPublicWebsiteConfig({ madrasaId: MADRASA_A, name: "Jamia A" }),
      enabled: true,
      show_committee: true,
    };

    const projected = projectPublicWebsiteData({
      madrasaId: MADRASA_A,
      madrasaName: "Jamia A",
      config: cfg,
      rawCommittees: sampleCommittees,
    });

    // Only active committees with members from MADRASA_A, preserving saved order
    expect(projected.committees).toEqual([
      {
        id: "com-1",
        name: "মজলিসে শুরা",
        members: [
          {
            name: "মাওলানা আব্দুর রহমান",
            role: "সভাপতি",
            photo_url: "https://cdn.example.com/chair.jpg",
          },
          {
            name: "মুফতি সাইফুল্লাহ",
            role: "সম্পাদক",
            photo_url: null, // unsafe javascript: photo stripped
          },
        ],
      },
      {
        id: "com-2",
        name: "কার্যনির্বাহী কমিটি",
        members: [
          {
            name: "হাফেজ মাহমুদ",
            role: "সদস্য",
            photo_url: null,
          },
        ],
      },
    ]);

    // Strict key whitelist & zero private data leaks
    for (const committee of projected.committees) {
      expect(Object.keys(committee).sort()).toEqual(["id", "members", "name"]);
      for (const member of committee.members) {
        expect(Object.keys(member).sort()).toEqual(["name", "photo_url", "role"]);
      }
    }
    const serialized = JSON.stringify(projected.committees);
    expect(serialized).not.toContain("01711000001");
    expect(serialized).not.toContain("01711000002");
    expect(serialized).not.toContain("staff-secret-1");
    expect(serialized).not.toContain("admin-secret-uuid");
    expect(serialized).not.toContain("গোপন বাজেট মিটিং");
    expect(serialized).not.toContain("বেতন বৃদ্ধি");
    expect(serialized).not.toContain("গোপন ঠিকানা");
    expect(serialized).not.toContain("অন্য মাদ্রাসার কমিটি");
  });
});

describe("FOLLOWUP102 — Part D & Part E: Hero Carousel Config & Save Feedback Controls", () => {
  it("normalizes hero carousel settings and validates image slides, text-only slides, and CTA hrefs", () => {
    expect(normalizeHeroCarouselEffect(undefined)).toBe("fade");
    expect(normalizeHeroCarouselEffect("slide")).toBe("slide");
    expect(normalizeHeroCarouselEffect("invalid")).toBe("fade");

    expect(normalizeHeroCarouselInterval(undefined)).toBe(5);
    expect(normalizeHeroCarouselInterval(1)).toBe(2);
    expect(normalizeHeroCarouselInterval(99)).toBe(15);
    expect(normalizeHeroCarouselInterval(7)).toBe(7);

    expect(validateHeroCtaHref("/admission").ok).toBe(true);
    expect(validateHeroCtaHref("#contact").ok).toBe(true);
    expect(validateHeroCtaHref("https://qawmierp.shop").ok).toBe(true);
    expect(validateHeroCtaHref("javascript:alert(1)").ok).toBe(false);
    expect(validateHeroCtaHref("data:text/html,hi").ok).toBe(false);
    expect(validateHeroCtaHref("//evil.com").ok).toBe(false);

    // Valid image slide + valid text-only slide
    const ok = validateAndNormalizeHeroSlides([
      {
        image_url: "https://cdn.example.com/hero1.jpg",
        title: "স্বাগতম",
        subtitle: "দ্বীনি শিক্ষার প্রাণকেন্দ্র",
        cta_label: "ভর্তি হোন",
        cta_href: "/admission",
      },
      {
        title: "শুধু টেক্সট স্লাইড",
        subtitle: "থিম গ্রেডিয়েন্টে দেখাবে",
      },
    ]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.slides).toHaveLength(2);
      expect(ok.slides[0].image_url).toBe("https://cdn.example.com/hero1.jpg");
      expect(ok.slides[1].image_url).toBeUndefined();
      expect(ok.slides[1].title).toBe("শুধু টেক্সট স্লাইড");
    }

    // Rejects http:// or javascript: image on save
    expect(
      validateAndNormalizeHeroSlides([
        { title: "Bad", image_url: "http://insecure.example.com/a.jpg" },
      ]).ok
    ).toBe(false);
    expect(
      validateAndNormalizeHeroSlides([
        { title: "Bad CTA", cta_label: "Click", cta_href: "javascript:alert(1)" },
      ]).ok
    ).toBe(false);

    // Read-time sanitizer drops unsafe image URLs and unsafe CTAs defensively
    const sanitized = sanitizeHeroSlides([
      {
        title: "সুরক্ষিত স্লাইড",
        image_url: "javascript:alert(1)",
        cta_label: "লিংক",
        cta_href: "javascript:void(0)",
      },
    ]);
    expect(sanitized).toEqual([{ title: "সুরক্ষিত স্লাইড" }]);
  });

  it("wires save instructions, unsaved badge, open/copy buttons, and floating toast in WebsiteSettingsPanel", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "components/settings/WebsiteSettingsPanel.tsx"),
      "utf8"
    );
    expect(src).toContain("কমিটি সেকশন দেখান");
    expect(src).toContain("হিরো ক্যারোসেল / স্লাইডার");
    expect(src).toContain("WebsitePageEditor");
    expect(src).toContain("অসংরক্ষিত পরিবর্তন");
    expect(src).toContain("<span>খুলুন</span>");
    expect(src).toContain("<span>কপি</span>");
    expect(src).toContain("fixed bottom-5 right-5");
  });
});
