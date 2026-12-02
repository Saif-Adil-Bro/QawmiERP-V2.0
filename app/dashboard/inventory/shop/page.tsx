import PermissionGuard from "@/components/permissions/PermissionGuard";
import { getShopPosData } from "@/app/actions/shop-pos";
import ShopPosClient from "./ShopPosClient";

export const dynamic = "force-dynamic";

export default async function ShopPosPage() {
  const data = await getShopPosData();

  return (
    <PermissionGuard permission="expense.view">
      <ShopPosClient initialData={data} />
    </PermissionGuard>
  );
}
