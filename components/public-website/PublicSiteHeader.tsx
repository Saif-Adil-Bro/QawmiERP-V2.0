"use client";

import { useState } from "react";
import Link from "next/link";
import { BookOpen, GraduationCap, Menu, X } from "lucide-react";
import {
  MAX_NAV_CUSTOM_PAGES,
  type PublicWebsiteConfig,
  type WebsiteThemePreset,
} from "@/lib/public-website";

export interface PublicSiteHeaderProps {
  slug: string;
  madrasaId: string;
  madrasaName: string;
  logoUrl?: string;
  theme: WebsiteThemePreset;
  config: Pick<
    PublicWebsiteConfig,
    | "show_departments"
    | "show_notices"
    | "show_teachers"
    | "show_committee"
    | "show_student_list"
    | "show_results"
  >;
  hasGallery: boolean;
  hasCommittees?: boolean;
  navPages: Array<{ slug: string; title: string }>;
  /** True on the site home page so section links scroll via #hash; false on sub-pages so they link to /s/[slug]#hash. */
  isHome?: boolean;
  /** Optional active key to highlight in the nav (e.g. "ifta", "notices", "gallery", "teachers", "students", or a custom page slug). */
  activeKey?: string;
  /** Optional small subtitle below madrasa name (e.g. on Darul Ifta pages). */
  subtitle?: string;
}

interface NavLinkItem {
  key: string;
  label: string;
  href: string;
  useAnchor?: boolean;
}

export function PublicSiteHeader({
  slug,
  madrasaId,
  madrasaName,
  logoUrl,
  theme,
  config,
  hasGallery,
  hasCommittees = false,
  navPages,
  isHome = false,
  activeKey,
  subtitle,
}: PublicSiteHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const baseHref = `/s/${encodeURIComponent(slug)}`;
  const admissionHref = `/admission?madrasa=${encodeURIComponent(madrasaId)}`;
  const sectionHref = (hash: string) => (isHome ? `#${hash}` : `${baseHref}#${hash}`);

  const links: NavLinkItem[] = [
    {
      key: "home",
      label: "হোম",
      href: isHome ? "#home" : baseHref,
      useAnchor: isHome,
    },
    {
      key: "about",
      label: "পরিচিতি",
      href: sectionHref("about"),
      useAnchor: isHome,
    },
    {
      key: "ifta",
      label: "দারুল ইফতা",
      href: `${baseHref}/ifta`,
    },
    ...(config.show_departments
      ? [
          {
            key: "departments",
            label: "বিভাগসমূহ",
            href: sectionHref("departments"),
            useAnchor: isHome,
          },
        ]
      : []),
    ...(config.show_notices
      ? [
          {
            key: "notices",
            label: "নোটিশ",
            href: sectionHref("notices"),
            useAnchor: isHome,
          },
        ]
      : []),
    ...(config.show_results
      ? [
          {
            key: "results",
            label: "ফলাফল",
            href: `${baseHref}/results`,
          },
        ]
      : []),
    ...(config.show_teachers
      ? [
          {
            key: "teachers",
            label: "শিক্ষকবৃন্দ",
            href: sectionHref("teachers"),
            useAnchor: isHome,
          },
        ]
      : []),
    ...(config.show_committee && hasCommittees
      ? [
          {
            key: "committee",
            label: "কমিটি",
            href: sectionHref("committee"),
            useAnchor: isHome,
          },
        ]
      : []),
    ...(config.show_student_list
      ? [
          {
            key: "students",
            label: "শিক্ষার্থী",
            href: sectionHref("students"),
            useAnchor: isHome,
          },
        ]
      : []),
    ...(hasGallery
      ? [
          {
            key: "gallery",
            label: "গ্যালারি",
            href: sectionHref("gallery"),
            useAnchor: isHome,
          },
        ]
      : []),
    ...navPages.slice(0, MAX_NAV_CUSTOM_PAGES).map((p) => ({
      key: p.slug,
      label: p.title,
      href: `${baseHref}/p/${encodeURIComponent(p.slug)}`,
    })),
    {
      key: "contact",
      label: "যোগাযোগ",
      href: sectionHref("contact"),
      useAnchor: isHome,
    },
  ];

  const closeMenu = () => setMenuOpen(false);

  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200/80">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        {isHome ? (
          <a href="#home" className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            {logoUrl ? (
              <img
                src={logoUrl}
                alt={madrasaName}
                className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
              />
            ) : (
              <div
                className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center font-black text-white shrink-0 ${theme.swatchClass}`}
              >
                {madrasaName.charAt(0)}
              </div>
            )}
            <div className="min-w-0">
              <span className="font-extrabold text-sm sm:text-base text-slate-900 truncate block">
                {madrasaName}
              </span>
              {subtitle && (
                <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1 truncate">
                  <BookOpen className="w-3 h-3 shrink-0" />
                  <span className="truncate">{subtitle}</span>
                </span>
              )}
            </div>
          </a>
        ) : (
          <Link href={baseHref} className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            {logoUrl ? (
              <img
                src={logoUrl}
                alt={madrasaName}
                className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
              />
            ) : (
              <div
                className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center font-black text-white shrink-0 ${theme.swatchClass}`}
              >
                {madrasaName.charAt(0)}
              </div>
            )}
            <div className="min-w-0">
              <span className="font-extrabold text-sm sm:text-base text-slate-900 truncate block">
                {madrasaName}
              </span>
              {subtitle && (
                <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1 truncate">
                  <BookOpen className="w-3 h-3 shrink-0" />
                  <span className="truncate">{subtitle}</span>
                </span>
              )}
            </div>
          </Link>
        )}

        {/* Desktop navigation (unchanged) */}
        <nav
          aria-label="প্রধান নেভিগেশন"
          className="hidden md:flex items-center gap-4 text-xs font-bold text-slate-600"
        >
          {links.map((item) => {
            const isActive = activeKey && activeKey === item.key;
            const cls = isActive
              ? `${theme.accentTextClass} transition`
              : "hover:text-slate-950 transition";
            return item.useAnchor ? (
              <a key={item.key} href={item.href} className={cls}>
                {item.label}
              </a>
            ) : (
              <Link key={item.key} href={item.href} className={cls}>
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Right actions: Admission CTA + mobile hamburger toggle */}
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href={admissionHref}
            className={`inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-xl text-xs font-bold shadow-xs transition shrink-0 ${theme.primaryBtnClass}`}
          >
            <GraduationCap className="w-4 h-4 shrink-0" />
            <span>অনলাইন ভর্তি</span>
          </Link>

          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-expanded={menuOpen}
            aria-controls="public-mobile-nav"
            aria-label="মেনু"
            className="md:hidden inline-flex items-center justify-center w-10 h-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer shrink-0 transition"
          >
            {menuOpen ? (
              <X className="w-5 h-5" aria-hidden="true" />
            ) : (
              <Menu className="w-5 h-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile full-width dropdown panel below header bar */}
      {menuOpen && (
        <nav
          id="public-mobile-nav"
          aria-label="মোবাইল নেভিগেশন"
          className="md:hidden border-t border-slate-200 bg-white shadow-lg"
        >
          <div className="max-w-6xl mx-auto px-4 py-3 flex flex-col divide-y divide-slate-100">
            {links.map((item) => {
              const isActive = activeKey && activeKey === item.key;
              const cls = `py-2.5 px-2 rounded-lg text-sm font-bold transition block ${
                isActive
                  ? `${theme.accentTextClass} bg-slate-50`
                  : "text-slate-700 hover:bg-slate-50 hover:text-slate-950"
              }`;
              return item.useAnchor ? (
                <a
                  key={item.key}
                  href={item.href}
                  onClick={closeMenu}
                  className={cls}
                >
                  {item.label}
                </a>
              ) : (
                <Link
                  key={item.key}
                  href={item.href}
                  onClick={closeMenu}
                  className={cls}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </header>
  );
}
