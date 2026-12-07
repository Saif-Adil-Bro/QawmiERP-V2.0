import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getLoansWorkspaceData } from "@/app/actions/loans";
import LoansClient from "./LoansClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function LoansPage() {
  const data = await getLoansWorkspaceData();

  return (
    <PermissionGuard permission="finance.view">
      <ModuleIntro />
      <LoansClient initialData={data} />
    </PermissionGuard>
  );
}
