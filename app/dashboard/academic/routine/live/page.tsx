import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getAdminLiveSessionsData } from "@/app/actions/live-sessions";
import LiveSessionsClient from "./LiveSessionsClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function AdminLiveSessionsPage() {
  const data = await getAdminLiveSessionsData();

  return (
    <PermissionGuard permission="routine.view">
      <ModuleIntro />
      <LiveSessionsClient initialData={data} />
    </PermissionGuard>
  );
}
