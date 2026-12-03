import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Bell, Calendar, GraduationCap } from "lucide-react";
import { MAX_NAV_CUSTOM_PAGES, makePublicExcerpt } from "@/lib/public-website";
import { resolvePublicNoticeById } from "@/lib/public-website-server";

export const dynamic = "force-dynamic";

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
  const { madrasaId, madrasaName, config, theme, pages } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;
  const admissionHref = `/admission?madrasa=${encodeURIComponent(madrasaId)}`;
  const navPages = pages.slice(0, MAX_NAV_CUSTOM_PAGES);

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
            <Link href={`${baseHref}#notices`} className={`${theme.accentTextClass} transition`}>
              নোটিশ
            </Link>
            <Link href={`${baseHref}/ifta`} className="hover:text-slate-950 transition">
              দারুল ইফতা
            </Link>
            {navPages.map((p) => (
              <Link
                key={p.slug}
                href={`${baseHref}/p/${encodeURIComponent(p.slug)}`}
                className="hover:text-slate-950 transition"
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
