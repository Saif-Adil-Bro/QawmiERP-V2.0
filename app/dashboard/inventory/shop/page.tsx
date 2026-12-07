import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getShopPosData } from "@/app/actions/shop-pos";
import ShopPosClient from "./ShopPosClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function ShopPosPage() {
  const data = await getShopPosData();

  return (
    <PermissionGuard permission="expense.view">
      <ModuleIntro />
      <ShopPosClient initialData={data} />
    </PermissionGuard>
  );
}
