import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BookOpen } from "lucide-react";
import { getPublicFatwaArchiveBySlug } from "@/app/actions/fatwa";
import PublicIftaClient from "./PublicIftaClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const resolved = await getPublicFatwaArchiveBySlug(slug);
  if (!resolved) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  return {
    title: `দারুল ইফতা (ফতোয়া) — ${resolved.site.madrasaName}`,
    description: `${resolved.site.madrasaName}-এর দারুল ইফতা বিভাগ: মাসআলা জিজ্ঞাসা করুন ও প্রকাশিত ফতোয়া আর্কাইভ পড়ুন।`,
  };
}

export default async function PublicIftaPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const resolved = await getPublicFatwaArchiveBySlug(slug);
  if (!resolved) {
    notFound();
  }

  const { site, archive, migrationMissing } = resolved;
  const { madrasaName, config, theme } = site;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Sticky Header matching public website */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            href={`/s/${encodeURIComponent(slug)}`}
            className="flex items-center gap-3 min-w-0"
          >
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
            href={`/s/${encodeURIComponent(slug)}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>ওয়েবসাইটে ফিরুন</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8">
        <PublicIftaClient
          slug={slug}
          madrasaName={madrasaName}
          archive={archive}
          migrationMissing={migrationMissing}
          theme={theme}
        />
      </main>
    </div>
  );
}
