import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { resolvePublicWebsitePageBySlug } from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";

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
  const { madrasaId, madrasaName, config, theme, pages, gallery } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;

  // Plain-text paragraphs split safely (no raw HTML injection — React escapes by construction)
  const paragraphs = page.body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <PublicSiteHeader
        slug={slug}
        madrasaId={madrasaId}
        madrasaName={madrasaName}
        logoUrl={config.logo_url}
        theme={theme}
        config={config}
        hasGallery={gallery.length > 0}
        navPages={pages}
        activeKey={page.slug}
      />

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
