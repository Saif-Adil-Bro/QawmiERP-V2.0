import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { resolvePublicWebsitePageBySlug } from "@/lib/public-website-server";
import {
  CMS_PAGE_SCOPE_CLASS,
  extractPlainTextFromHtml,
  sanitizePublicPageHtml,
} from "@/lib/public-website-sanitizer";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";

export const revalidate = 120;
export function generateStaticParams() {
  return [];
}

const CMS_BASE_SCOPED_STYLES = `
.${CMS_PAGE_SCOPE_CLASS} { color: #334155; font-size: 0.95rem; line-height: 1.75; word-break: break-word; }
.${CMS_PAGE_SCOPE_CLASS} h2 { font-size: 1.45rem; font-weight: 800; color: #0f172a; margin: 1.4rem 0 0.65rem; line-height: 1.3; }
.${CMS_PAGE_SCOPE_CLASS} h3 { font-size: 1.18rem; font-weight: 700; color: #0f172a; margin: 1.15rem 0 0.5rem; line-height: 1.35; }
.${CMS_PAGE_SCOPE_CLASS} h4, .${CMS_PAGE_SCOPE_CLASS} h5, .${CMS_PAGE_SCOPE_CLASS} h6 { font-weight: 700; color: #0f172a; margin: 1rem 0 0.4rem; }
.${CMS_PAGE_SCOPE_CLASS} p { margin: 0.7rem 0; }
.${CMS_PAGE_SCOPE_CLASS} ul { list-style-type: disc; padding-left: 1.5rem; margin: 0.75rem 0; }
.${CMS_PAGE_SCOPE_CLASS} ol { list-style-type: decimal; padding-left: 1.5rem; margin: 0.75rem 0; }
.${CMS_PAGE_SCOPE_CLASS} li { margin: 0.3rem 0; }
.${CMS_PAGE_SCOPE_CLASS} blockquote { border-left: 4px solid #cbd5e1; padding: 0.5rem 1rem; margin: 1rem 0; color: #475569; background: #f8fafc; border-radius: 0 0.5rem 0.5rem 0; }
.${CMS_PAGE_SCOPE_CLASS} a { color: #047857; text-decoration: underline; font-weight: 600; }
.${CMS_PAGE_SCOPE_CLASS} img { max-width: 100%; height: auto; border-radius: 0.75rem; margin: 0.75rem 0; }
.${CMS_PAGE_SCOPE_CLASS} hr { border: 0; border-top: 1px solid #e2e8f0; margin: 1.25rem 0; }
.${CMS_PAGE_SCOPE_CLASS} table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.875rem; }
.${CMS_PAGE_SCOPE_CLASS} th, .${CMS_PAGE_SCOPE_CLASS} td { border: 1px solid #cbd5e1; padding: 0.5rem 0.75rem; text-align: left; }
.${CMS_PAGE_SCOPE_CLASS} th { background: #f1f5f9; font-weight: 700; color: #0f172a; }
`.trim();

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

  const rawDesc =
    resolved.page.content_format === "html"
      ? extractPlainTextFromHtml(resolved.page.body)
      : resolved.page.body;

  return {
    title: `${resolved.page.title} | ${resolved.site.madrasaName}`,
    description:
      rawDesc.slice(0, 160) ||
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
  const { madrasaId, madrasaName, config, theme, pages, gallery, committees } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;

  const isHtmlMode = page.content_format === "html";
  // Defense-in-depth: always re-sanitize HTML server-side before rendering
  const sanitizedHtml = isHtmlMode ? sanitizePublicPageHtml(page.body) : null;

  // Plain-text paragraphs split safely (no raw HTML injection — React escapes by construction)
  const paragraphs = !isHtmlMode
    ? page.body
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
    : [];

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
        hasCommittees={committees.length > 0}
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

          {isHtmlMode ? (
            sanitizedHtml && (sanitizedHtml.html || sanitizedHtml.scopedCss) ? (
              <>
                <style
                  dangerouslySetInnerHTML={{
                    __html: sanitizedHtml.scopedCss
                      ? `${CMS_BASE_SCOPED_STYLES}\n${sanitizedHtml.scopedCss}`
                      : CMS_BASE_SCOPED_STYLES,
                  }}
                />
                <div
                  className={CMS_PAGE_SCOPE_CLASS}
                  dangerouslySetInnerHTML={{ __html: sanitizedHtml.html }}
                />
              </>
            ) : (
              <p className="text-sm text-slate-500">
                এই পেজের বিস্তারিত তথ্য শীঘ্রই যুক্ত করা হবে।
              </p>
            )
          ) : paragraphs.length === 0 ? (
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
