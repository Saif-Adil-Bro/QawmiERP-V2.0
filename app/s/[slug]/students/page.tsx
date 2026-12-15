import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, GraduationCap } from "lucide-react";
import { canAccessPublicArchiveSection } from "@/lib/public-website";
import { computeStaggerDelayMs } from "@/lib/public-website-motion";
import { resolvePublicWebsiteBySlug } from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";
import { PublicReveal } from "@/components/public-website/PublicReveal";
import { SafePublicStudentAvatar } from "@/components/public-website/SafePublicImage";

export const revalidate = 120;
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const site = await resolvePublicWebsiteBySlug(slug);
  if (!site || !canAccessPublicArchiveSection(site, "students")) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  return {
    title: `আমাদের শিক্ষার্থীরা | ${site.madrasaName}`,
    description: `${site.madrasaName}-এর শিক্ষার্থীদের তালিকা।`,
  };
}

export default async function PublicStudentsArchivePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const site = await resolvePublicWebsiteBySlug(slug);
  // Hard privacy guard: 404 when show_student_list toggle is OFF
  if (!site || !canAccessPublicArchiveSection(site, "students")) {
    notFound();
  }

  const { madrasaId, madrasaName, config, theme, students, pages, gallery } = site;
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
        activeKey="students"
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
          <GraduationCap className={`w-6 h-6 ${theme.accentTextClass}`} />
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900">
            আমাদের শিক্ষার্থীরা
          </h1>
        </div>

        {students.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">
            শিক্ষার্থীদের তালিকা শীঘ্রই হালনাগাদ করা হবে।
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {students.map((student, idx) => (
              <PublicReveal
                key={`${student.name}-${student.class_name || ""}-${idx}`}
                delayMs={computeStaggerDelayMs(idx)}
              >
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs hover:-translate-y-0.5 hover:shadow-md transition duration-200 flex items-center gap-3.5">
                  <SafePublicStudentAvatar
                    imageUrl={student.photo_url}
                    name={student.name}
                    swatchClass={theme.swatchClass}
                  />
                  <div className="min-w-0">
                    <h2 className="font-extrabold text-slate-900 text-sm truncate">
                      {student.name}
                    </h2>
                    {student.class_name && (
                      <p className="text-xs text-slate-500 truncate">
                        {student.class_name}
                      </p>
                    )}
                  </div>
                </div>
              </PublicReveal>
            ))}
          </div>
        )}
      </main>

      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} {madrasaName}
      </footer>
    </div>
  );
}
