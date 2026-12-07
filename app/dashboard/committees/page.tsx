import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getCommitteesWorkspaceData } from "@/app/actions/committees";
import CommitteesClient from "./CommitteesClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function CommitteesPage() {
  const data = await getCommitteesWorkspaceData();

  return (
    <PermissionGuard permission="approval.view">
      <ModuleIntro />
      <CommitteesClient initialData={data} />
    </PermissionGuard>
  );
}
