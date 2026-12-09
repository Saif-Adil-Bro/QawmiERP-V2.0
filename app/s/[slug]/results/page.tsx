import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import {
  lookupPublicStudentExamResult,
  resolvePublicWebsiteBySlug,
} from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";
import { PublicExamResultsClient } from "@/components/public-website/PublicExamResultsClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const site = await resolvePublicWebsiteBySlug(slug);
  if (!site || !site.config.show_results) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  return {
    title: `পরীক্ষার ফলাফল — ${site.madrasaName}`,
    description: `${site.madrasaName}-এর প্রকাশিত পরীক্ষার ফলাফল অনুসন্ধান`,
  };
}

export default async function PublicExamResultsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ exam?: string; studentId?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const requestedExamId = typeof sp?.exam === "string" ? sp.exam.trim() : "";
  const requestedStudentId =
    typeof sp?.studentId === "string" ? sp.studentId.trim() : "";

  const lookup = await lookupPublicStudentExamResult({
    slug,
    examId: requestedExamId,
    studentIdentifier: requestedStudentId,
  });

  if (!lookup.allowed || !lookup.site) {
    notFound();
  }

  const {
    site,
    exams,
    selectedExamId,
    studentIdQuery,
    studentIdPlaceholder,
    result,
    notFoundMessage,
  } = lookup;
  const { madrasaId, madrasaName, config, theme, gallery, committees, pages } =
    site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;

  return (
    <div
      data-public-site="true"
      data-public-results-page="true"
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
        hasCommittees={committees.length > 0}
        navPages={pages}
        activeKey="results"
        subtitle="পরীক্ষার ফলাফল"
      />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Link
            href={baseHref}
            className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-slate-600 hover:text-slate-900 transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>হোমপেজে ফিরে যান</span>
          </Link>
        </div>

        <PublicExamResultsClient
          slug={slug}
          exams={exams}
          initialSelectedExamId={selectedExamId}
          initialStudentIdQuery={studentIdQuery}
          initialResult={result}
          initialNotFoundMessage={notFoundMessage}
          studentIdPlaceholder={studentIdPlaceholder}
          theme={{
            swatchClass: theme.swatchClass,
            primaryBtnClass: theme.primaryBtnClass,
            accentTextClass: theme.accentTextClass,
          }}
        />
      </main>
    </div>
  );
}
