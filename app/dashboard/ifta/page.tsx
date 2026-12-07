import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getFatwaWorkspaceData } from "@/app/actions/fatwa";
import IftaClient from "./IftaClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "দারুল ইফতা (ফতোয়া) | একাডেমিক ও পাঠদান",
  description: "ফতোয়ার প্রশ্ন গ্রহণ, মুফতি নির্ধারণ, দলিলসহ উত্তর প্রদান ও পাবলিক আর্কাইভ ব্যবস্থাপনা",
};

export default async function IftaPage() {
  const initialData = await getFatwaWorkspaceData();

  return (
    <PermissionGuard anyPermissions={["academic.view", "academic.manage"]}>
      <ModuleIntro />
      <IftaClient initialData={initialData} />
    </PermissionGuard>
  );
}
