import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicFatwaArchiveBySlug } from "@/app/actions/fatwa";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";
import PublicIftaClient from "./PublicIftaClient";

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
  const { madrasaId, madrasaName, config, theme, pages, gallery } = site;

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
        activeKey="ifta"
        subtitle="দারুল ইফতা (ফতোয়া বিভাগ)"
      />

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
