import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Bell, Calendar } from "lucide-react";
import { makePublicExcerpt } from "@/lib/public-website";
import { resolvePublicNoticeById } from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";

export const revalidate = 120;
export function generateStaticParams() {
  return [];
}

function formatNoticeDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("bn-BD", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Dhaka",
  });
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string; noticeId: string }>;
}): Promise<Metadata> {
  const { slug, noticeId } = await params;
  const resolved = await resolvePublicNoticeById(slug, noticeId);
  if (!resolved) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  const titleExcerpt = makePublicExcerpt(resolved.notice.title, 80);
  const description =
    makePublicExcerpt(resolved.notice.content, 160) ||
    `${resolved.notice.title} — ${resolved.site.madrasaName}`;

  return {
    title: `${titleExcerpt} | ${resolved.site.madrasaName}`,
    description,
  };
}

export default async function PublicNoticeDetailPage({
  params,
}: {
  params: Promise<{ slug: string; noticeId: string }>;
}) {
  const { slug, noticeId } = await params;
  const resolved = await resolvePublicNoticeById(slug, noticeId);
  if (!resolved) {
    notFound();
  }

  const { site, notice } = resolved;
  const { madrasaId, madrasaName, config, theme, pages, gallery } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;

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
        hasCommittees={site.committees.length > 0}
        navPages={pages}
        activeKey="notices"
      />

      {/* Notice Detail Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <Link
          href={`${baseHref}#notices`}
          className={`inline-flex items-center gap-1.5 text-xs font-bold ${theme.accentTextClass} hover:underline`}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>ফিরে যান</span>
        </Link>

        <article className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-10 shadow-xs space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500">
              <Bell className={`w-3.5 h-3.5 ${theme.accentTextClass}`} />
              <span>নোটিশ বোর্ড</span>
            </span>
            {notice.published_at && (
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${theme.accentBadgeClass}`}
              >
                <Calendar className="w-3 h-3" />
                {formatNoticeDate(notice.published_at)}
              </span>
            )}
          </div>

          <h1 className="text-xl sm:text-3xl font-black text-slate-900 leading-snug break-words">
            {notice.title}
          </h1>

          <div className="border-t border-slate-100 pt-5">
            {notice.content ? (
              <p className="text-sm sm:text-base text-slate-700 leading-relaxed whitespace-pre-line break-words">
                {notice.content}
              </p>
            ) : (
              <p className="text-sm text-slate-500">
                এই নোটিশের বিস্তারিত বিবরণ যুক্ত করা হয়নি।
              </p>
            )}
          </div>
        </article>
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} {madrasaName}
      </footer>
    </div>
  );
}
