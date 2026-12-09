import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getTodayGatePasses, getVisitors } from "@/app/actions/child-safety";
import { toDhakaDateString } from "@/lib/date-utils";
import GateRegisterClient from "./GateRegisterClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "গেট পাস ও ভিজিটর রেজিস্টার | হাজিরা ও ছুটি",
  description: "আজকের ছাত্র গেট পাস তৈরি ও যাচাই এবং প্রতিষ্ঠানের বহিরাগত ভিজিটর প্রবেশ ও প্রস্থান রেজিস্টার",
};

export default async function GateRegisterPage() {
  const todayDhaka = toDhakaDateString();
  const [initialGatePasses, initialVisitors] = await Promise.all([
    getTodayGatePasses(),
    getVisitors({ date: todayDhaka }),
  ]);

  return (
    <PermissionGuard anyPermissions={["attendance.view", "attendance.mark", "student.view"]}>
      <ModuleIntro />
      <GateRegisterClient
        todayDhaka={todayDhaka}
        initialGatePasses={initialGatePasses}
        initialVisitors={initialVisitors}
      />
    </PermissionGuard>
  );
}
