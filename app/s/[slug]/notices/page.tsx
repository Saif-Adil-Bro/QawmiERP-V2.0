import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, Bell, Calendar } from "lucide-react";
import { makePublicExcerpt } from "@/lib/public-website";
import { computeStaggerDelayMs } from "@/lib/public-website-motion";
import { resolvePublicNoticesArchiveBySlug } from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";
import { PublicReveal } from "@/components/public-website/PublicReveal";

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
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const resolved = await resolvePublicNoticesArchiveBySlug(slug);
  if (!resolved) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  return {
    title: `সকল নোটিশ | ${resolved.site.madrasaName}`,
    description: `${resolved.site.madrasaName}-এর প্রকাশিত সকল নোটিশ ও বিজ্ঞপ্তি।`,
  };
}

export default async function PublicNoticesArchivePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const resolved = await resolvePublicNoticesArchiveBySlug(slug);
  if (!resolved) {
    notFound();
  }

  const { site, notices } = resolved;
  const { madrasaId, madrasaName, config, theme, pages, gallery } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;

  return (
    <div
      data-public-site="true"
      className="min-h-screen bg-slate-50 text-slate-900 flex flex-col"
    >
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

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <Link
          href={baseHref}
          className={`inline-flex items-center gap-1.5 text-xs font-bold ${theme.accentTextClass} hover:underline`}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>হোম পেজে ফিরে যান</span>
        </Link>

        <div className="flex items-center gap-2">
          <Bell className={`w-6 h-6 ${theme.accentTextClass}`} />
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900">
            নোটিশ বোর্ড
          </h1>
        </div>

        {notices.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">
            বর্তমানে কোনো প্রকাশিত নোটিশ নেই।
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {notices.map((notice, idx) => {
              const excerpt = makePublicExcerpt(notice.content, 140);
              return (
                <PublicReveal
                  key={notice.id}
                  delayMs={computeStaggerDelayMs(idx)}
                  className="h-full"
                >
                  <Link
                    href={`${baseHref}/notice/${encodeURIComponent(notice.id)}`}
                    className="group block h-full bg-white rounded-2xl border border-slate-200 hover:border-slate-300 hover:-translate-y-0.5 hover:shadow-md transition duration-200 p-5 shadow-xs space-y-2.5 focus:outline-none focus:ring-2 focus:ring-slate-400"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h2 className="font-extrabold text-slate-900 text-base leading-snug group-hover:underline break-words">
                        {notice.title}
                      </h2>
                      {notice.published_at && (
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${theme.accentBadgeClass}`}
                        >
                          <Calendar className="w-3 h-3" />
                          {formatNoticeDate(notice.published_at)}
                        </span>
                      )}
                    </div>
                    {excerpt && (
                      <p className="text-sm text-slate-600 leading-relaxed break-words">
                        {excerpt}
                      </p>
                    )}
                    <div
                      className={`inline-flex items-center gap-1 text-xs font-bold pt-1 ${theme.accentTextClass}`}
                    >
                      <span>বিস্তারিত পড়ুন</span>
                      <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                    </div>
                  </Link>
                </PublicReveal>
              );
            })}
          </div>
        )}
      </main>

      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} {madrasaName}
      </footer>
    </div>
  );
}
