import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getSponsorshipWorkspaceData } from "@/app/actions/sponsorships";
import { writeGuard } from "@/lib/action-authorization";
import SponsorsClient from "./SponsorsClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "এতিম স্পনসর (কাফিল) | কালেকশন, দাতা ও মাহফিল",
  description: "এতিম শিক্ষার্থীদের কাফিল বরাদ্দ, মাসিক আদায়, বকেয়া হিসাব ও কাফিল স্টেটমেন্ট",
};

export default async function SponsorsPage({
  searchParams,
}: {
  searchParams?: Promise<{ donor?: string }>;
}) {
  const params = searchParams ? (await searchParams) || {} : {};
  const guard = await writeGuard("fundraisingRead");

  if (!guard.allowed) {
    return (
      <PermissionGuard
        anyPermissions={[
          "finance.view",
          "finance.manage",
          "zakat.view",
          "zakat.manage",
          "fundraising.view",
          "fundraising.manage",
        ]}
      >
        <div className="p-6 text-sm text-rose-700 font-medium">
          {guard.error || "স্পনসরশিপ তথ্য দেখার অনুমতি আপনার নেই।"}
        </div>
      </PermissionGuard>
    );
  }

  const initialData = await getSponsorshipWorkspaceData();

  return (
    <PermissionGuard
      anyPermissions={[
        "finance.view",
        "finance.manage",
        "zakat.view",
        "zakat.manage",
        "fundraising.view",
        "fundraising.manage",
      ]}
    >
      <ModuleIntro />
      <SponsorsClient
        initialData={initialData}
        initialDonorFilter={params.donor || ""}
      />
    </PermissionGuard>
  );
}
