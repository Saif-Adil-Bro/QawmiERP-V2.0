import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BookOpen, Calendar } from "lucide-react";
import { getPublicFatwaById } from "@/app/actions/fatwa";
import { makePublicExcerpt } from "@/lib/public-website";

export const dynamic = "force-dynamic";

function formatDateBn(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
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
  params: Promise<{ slug: string; questionId: string }>;
}): Promise<Metadata> {
  const { slug, questionId } = await params;
  const resolved = await getPublicFatwaById(slug, questionId);
  if (!resolved) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  // Privacy: NEVER include asker name/contact — only question, answer, category, dates
  const titleExcerpt = makePublicExcerpt(resolved.fatwa.question, 80);
  const description = makePublicExcerpt(resolved.fatwa.answer, 160);

  return {
    title: `${titleExcerpt} | দারুল ইফতা — ${resolved.site.madrasaName}`,
    description,
  };
}

export default async function PublicFatwaDetailPage({
  params,
}: {
  params: Promise<{ slug: string; questionId: string }>;
}) {
  const { slug, questionId } = await params;
  const resolved = await getPublicFatwaById(slug, questionId);
  if (!resolved) {
    notFound();
  }

  const { site, fatwa } = resolved;
  const { madrasaName, config, theme } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;
  const iftaHref = `${baseHref}/ifta`;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Sticky Header matching public ifta */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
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
            <div className="min-w-0">
              <span className="font-extrabold text-sm sm:text-base text-slate-900 truncate block">
                {madrasaName}
              </span>
              <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                <BookOpen className="w-3 h-3" /> দারুল ইফতা (ফতোয়া বিভাগ)
              </span>
            </div>
          </Link>

          <Link
            href={iftaHref}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>আর্কাইভে ফিরুন</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6">
        <Link
          href={iftaHref}
          className={`inline-flex items-center gap-1.5 text-xs font-bold ${theme.accentTextClass} hover:underline`}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>ফতোয়া তালিকায় ফিরে যান</span>
        </Link>

        <article className="bg-white rounded-3xl border border-slate-200/80 shadow-xs p-6 sm:p-10 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            {fatwa.category ? (
              <span
                className={`px-2.5 py-0.5 rounded-full border font-bold ${theme.accentBadgeClass}`}
              >
                {fatwa.category}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-slate-500 font-bold">
                <BookOpen className={`w-3.5 h-3.5 ${theme.accentTextClass}`} />
                দারুল ইফতা
              </span>
            )}
            {fatwa.answered_at && (
              <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
                <Calendar className="w-3.5 h-3.5" />
                প্রকাশিত: {formatDateBn(fatwa.answered_at)}
              </span>
            )}
          </div>

          <div className="space-y-2">
            <h1 className="text-xs font-bold text-slate-500 uppercase tracking-wide">
              প্রশ্ন
            </h1>
            <p className="text-base sm:text-lg font-bold text-slate-900 whitespace-pre-line leading-relaxed break-words">
              {fatwa.question}
            </p>
          </div>

          <div className="p-5 sm:p-6 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-3">
            <h2 className={`text-xs font-bold uppercase tracking-wide ${theme.accentTextClass}`}>
              উত্তর
            </h2>
            <p className="text-sm sm:text-base text-slate-800 whitespace-pre-line leading-relaxed break-words">
              {fatwa.answer}
            </p>
            {fatwa.references_text && (
              <div className="pt-3 border-t border-slate-200 text-xs sm:text-sm text-slate-600">
                <strong className={theme.accentTextClass}>দলিল / উৎস:</strong>{" "}
                <span className="whitespace-pre-line break-words">
                  {fatwa.references_text}
                </span>
              </div>
            )}
          </div>
        </article>
      </main>

      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} {madrasaName}
      </footer>
    </div>
  );
}
