import React from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import {
  PORTAL_LOGIN_HREF,
  PORTAL_LOGIN_OPTIONS,
  PublicSiteHeader,
  type PublicSiteHeaderProps,
} from "@/components/public-website/PublicSiteHeader";
import { WEBSITE_THEME_PRESETS } from "@/lib/public-website";

const baseProps: PublicSiteHeaderProps = {
  slug: "jamia-test",
  madrasaId: "madrasa-123",
  madrasaName: "জামিয়া টেস্ট মাদরাসা",
  theme: WEBSITE_THEME_PRESETS.emerald,
  config: {
    show_departments: true,
    show_notices: true,
    show_teachers: true,
    show_committee: false,
    show_student_list: true,
    show_results: true,
  },
  hasGallery: true,
  hasCommittees: false,
  navPages: [],
  isHome: true,
};

describe("FOLLOWUP126: Public website header portal login", () => {
  it("uses plain same-origin /login for both portal options with no ?next= or external host", () => {
    expect(PORTAL_LOGIN_HREF).toBe("/login");
    expect(PORTAL_LOGIN_OPTIONS).toHaveLength(2);
    for (const option of PORTAL_LOGIN_OPTIONS) {
      expect(option.href).toBe("/login");
      expect(option.href).not.toContain("?next=");
      expect(option.href).not.toMatch(/^https?:\/\//);
    }
    expect(PORTAL_LOGIN_OPTIONS[0]).toMatchObject({
      title: "শিক্ষার্থী / অভিভাবক",
      subtitle: "ফলাফল, ফি ও বকেয়া দেখুন",
      href: "/login",
    });
    expect(PORTAL_LOGIN_OPTIONS[1]).toMatchObject({
      title: "শিক্ষক পোর্টাল",
      subtitle: "হাজিরা, নম্বর ও রুটিন",
      href: "/login",
    });
  });

  it("renders desktop portal login button next to admission button and mobile compact login link", () => {
    const html = renderToStaticMarkup(React.createElement(PublicSiteHeader, baseProps));

    // Existing admission button and nav items untouched
    expect(html).toContain("অনলাইন ভর্তি");
    expect(html).toContain('href="/admission?madrasa=madrasa-123"');
    expect(html).toContain("দারুল ইফতা");
    expect(html).toContain("ফলাফল");

    // Desktop outline trigger button
    expect(html).toContain("পোর্টাল লগইন");
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain(WEBSITE_THEME_PRESETS.emerald.accentTextClass);

    // Mobile compact login icon button linking to plain /login
    expect(html).toContain('href="/login"');
    expect(html).toContain(">লগইন<");
    expect(html).not.toContain("/login?next=");
  });

  it("renders both portal login rows in the desktop dropdown with plain /login links and theme classes", () => {
    const html = renderToStaticMarkup(
      React.createElement(PublicSiteHeader, {
        ...baseProps,
        theme: WEBSITE_THEME_PRESETS.maroon,
        defaultLoginMenuOpen: true,
      }),
    );

    expect(html).toContain('id="public-portal-login-menu"');
    expect(html).toContain("শিক্ষার্থী / অভিভাবক");
    expect(html).toContain("ফলাফল, ফি ও বকেয়া দেখুন");
    expect(html).toContain("শিক্ষক পোর্টাল");
    expect(html).toContain("হাজিরা, নম্বর ও রুটিন");

    // Theme classes applied (no hardcoded emerald when maroon theme is active)
    expect(html).toContain(WEBSITE_THEME_PRESETS.maroon.accentTextClass);
    expect(html).toContain(WEBSITE_THEME_PRESETS.maroon.accentBadgeClass);

    // All login anchors point strictly to /login (2 dropdown rows + 1 mobile compact button = 3)
    const loginHrefMatches = html.match(/href="\/login"/g) ?? [];
    expect(loginHrefMatches.length).toBe(3);
    expect(html).not.toContain("?next=");
  });

  it("renders the portal login section with both rows inside the mobile menu", () => {
    const html = renderToStaticMarkup(
      React.createElement(PublicSiteHeader, {
        ...baseProps,
        defaultMenuOpen: true,
      }),
    );

    expect(html).toContain('id="public-mobile-nav"');
    expect(html).toContain("শিক্ষার্থী / অভিভাবক");
    expect(html).toContain("ফলাফল, ফি ও বকেয়া দেখুন");
    expect(html).toContain("শিক্ষক পোর্টাল");
    expect(html).toContain("হাজিরা, নম্বর ও রুটিন");

    // 1 mobile compact button + 2 mobile menu rows = 3 plain /login links
    const loginHrefMatches = html.match(/href="\/login"/g) ?? [];
    expect(loginHrefMatches.length).toBe(3);
    expect(html).not.toContain("?next=");
  });

  it("covers the Classic public website variant via shared PublicSiteHeader", () => {
    const classicSrc = fs.readFileSync(
      path.join(process.cwd(), "components/public-website/ClassicPublicHome.tsx"),
      "utf8",
    );
    expect(classicSrc).toContain("<PublicSiteHeader");
    expect(classicSrc).not.toContain("<header");
  });
});
