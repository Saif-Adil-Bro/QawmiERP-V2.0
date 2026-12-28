import { Suspense } from "react";
import { getMadrasaDetails } from "@/app/actions/tenant";
import { getFundChoices } from "@/app/actions/zakat";
import SettingsClient from "./SettingsClient";
import PermissionGuard from "@/components/permissions/PermissionGuard";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  FilterBarSkeleton,
  FormBlockSkeleton,
  PageHeaderSkeleton,
} from "@/components/common/PageSkeletons";

export const dynamic = "force-dynamic";
export const revalidate = 0;

async function SettingsContentSection() {
  const [madrasa, funds] = await Promise.all([
    getMadrasaDetails(),
    getFundChoices().catch(() => []),
  ]);

  if (!madrasa) {
    return (
      <div className="p-8 text-center bg-white rounded-xl border border-slate-100 shadow-sm">
        <p className="text-slate-500">মাদরাসার তথ্য খুঁজে পাওয়া যায়নি। অনুগ্রহ করে আবার লগইন করুন।</p>
      </div>
    );
  }

  return (
    <SettingsClient
      madrasa={madrasa}
      initialLogoUrl={madrasa.logo_url || ""}
      initialSignatureUrl={madrasa.principal_signature_url || ""}
      funds={funds}
    />
  );
}

export default function SettingsPage() {
  return (
    <PermissionGuard permission="settings.view">
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="max-w-5xl mx-auto space-y-6 p-2">
            <PageHeaderSkeleton actions={1} routeLoading={false} />
            <FilterBarSkeleton filters={0} hasTabs routeLoading={false} />
            <FormBlockSkeleton fields={6} sections={2} routeLoading={false} />
          </div>
        }
      >
        <SettingsContentSection />
      </Suspense>
    </PermissionGuard>
  );
}
