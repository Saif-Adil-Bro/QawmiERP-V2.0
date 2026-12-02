import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, GraduationCap } from "lucide-react";
import { MAX_NAV_CUSTOM_PAGES } from "@/lib/public-website";
import { resolvePublicWebsitePageBySlug } from "@/lib/public-website-server";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; pageSlug: string }>;
}): Promise<Metadata> {
  const { slug, pageSlug } = await params;
  const resolved = await resolvePublicWebsitePageBySlug(slug, pageSlug);
  if (!resolved) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  return {
    title: `${resolved.page.title} | ${resolved.site.madrasaName}`,
    description:
      resolved.page.body.slice(0, 160) ||
      `${resolved.page.title} — ${resolved.site.madrasaName}`,
  };
}

export default async function PublicCustomPage({
  params,
}: {
  params: Promise<{ slug: string; pageSlug: string }>;
}) {
  const { slug, pageSlug } = await params;
  const resolved = await resolvePublicWebsitePageBySlug(slug, pageSlug);
  if (!resolved) {
    notFound();
  }

  const { site, page } = resolved;
  const { madrasaId, madrasaName, config, theme, pages } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;
  const admissionHref = `/admission?madrasa=${encodeURIComponent(madrasaId)}`;
  const navPages = pages.slice(0, MAX_NAV_CUSTOM_PAGES);

  // Plain-text paragraphs split safely (no raw HTML injection — React escapes by construction)
  const paragraphs = page.body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Sticky Header */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href={baseHref} className="flex items-center gap-3 min-w-0">
            {config.logo_url ? (
              <img
                src={config.logo_url}
                alt={madrasaName}
                className="w-10 h-10 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
              />
            ) : (
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center font-black text-white shrink-0 ${theme.swatchClass}`}
              >
                {madrasaName.charAt(0)}
              </div>
            )}
            <span className="font-extrabold text-sm sm:text-base text-slate-900 truncate">
              {madrasaName}
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-4 text-xs font-bold text-slate-600">
            <Link href={baseHref} className="hover:text-slate-950 transition">
              হোম
            </Link>
            <Link href={`${baseHref}/ifta`} className="hover:text-slate-950 transition">
              দারুল ইফতা
            </Link>
            {navPages.map((p) => (
              <Link
                key={p.slug}
                href={`${baseHref}/p/${encodeURIComponent(p.slug)}`}
                className={`transition ${
                  p.slug === page.slug
                    ? theme.accentTextClass
                    : "hover:text-slate-950"
                }`}
              >
                {p.title}
              </Link>
            ))}
          </nav>

          <Link
            href={admissionHref}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold shadow-xs transition shrink-0 ${theme.primaryBtnClass}`}
          >
            <GraduationCap className="w-4 h-4" />
            <span>অনলাইন ভর্তি</span>
          </Link>
        </div>
      </header>

      {/* Page Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-10 space-y-6">
        <Link
          href={baseHref}
          className={`inline-flex items-center gap-1.5 text-xs font-bold ${theme.accentTextClass} hover:underline`}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>হোম পেজে ফিরে যান</span>
        </Link>

        <article className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-10 shadow-xs space-y-5">
          <h1 className={`text-2xl sm:text-3xl font-black ${theme.accentTextClass}`}>
            {page.title}
          </h1>

          {paragraphs.length === 0 ? (
            <p className="text-sm text-slate-500">
              এই পেজের বিস্তারিত তথ্য শীঘ্রই যুক্ত করা হবে।
            </p>
          ) : (
            <div className="space-y-4 text-sm sm:text-base text-slate-700 leading-relaxed">
              {paragraphs.map((para, idx) => (
                <p key={idx} className="whitespace-pre-line">
                  {para}
                </p>
              ))}
            </div>
          )}
        </article>
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} {madrasaName}
      </footer>
    </div>
  );
}
