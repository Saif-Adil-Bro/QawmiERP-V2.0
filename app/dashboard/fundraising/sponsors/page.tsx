import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getSponsorshipWorkspaceData } from "@/app/actions/sponsorships";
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
  const initialData = await getSponsorshipWorkspaceData();

  return (
    <PermissionGuard anyPermissions={["finance.view", "finance.manage", "zakat.view", "zakat.manage"]}>
      <ModuleIntro />
      <SponsorsClient
        initialData={initialData}
        initialDonorFilter={params.donor || ""}
      />
    </PermissionGuard>
  );
}
