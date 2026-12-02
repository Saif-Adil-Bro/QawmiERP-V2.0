import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getLoansWorkspaceData } from "@/app/actions/loans";
import LoansClient from "./LoansClient";

export const dynamic = "force-dynamic";

export default async function LoansPage() {
  const data = await getLoansWorkspaceData();

  return (
    <PermissionGuard permission="finance.view">
      <LoansClient initialData={data} />
    </PermissionGuard>
  );
}
