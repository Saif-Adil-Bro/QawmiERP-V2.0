import PermissionGuard from "@/components/permissions/PermissionGuard";
import ZakatNav from "@/components/zakat/ZakatNav";
import { getZakatCalculatorRates } from "@/app/actions/zakat";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import { toDhakaDateString } from "@/lib/date-utils";
import ZakatCalculatorClient from "./ZakatCalculatorClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "যাকাত ক্যালকুলেটর | যাকাত ও অনুদান",
  description: "স্বর্ণ ও রৌপ্যের বাজারদর অনুযায়ী সহজ যাকাত ও নিসাব হিসাব ক্যালকুলেটর",
};

export default async function ZakatCalculatorPage() {
  const [{ rates, canEditRates }, madrasaInfoRaw] = await Promise.all([
    getZakatCalculatorRates(),
    getMadrasaInfo().catch(() => null),
  ]);

  const pubInfo = madrasaInfoRaw ? toPublicMadrasaInfo(madrasaInfoRaw) : null;

  return (
    <PermissionGuard anyPermissions={["finance.view", "finance.manage", "zakat.view", "zakat.manage"]}>
      <div className="space-y-6">
        <ModuleIntro />
        <ZakatNav />
        <ZakatCalculatorClient
          initialRates={rates}
          canEditRates={canEditRates}
          todayDhaka={toDhakaDateString()}
          madrasaInfo={{
            name: pubInfo?.name || "মাদরাসা",
            address: pubInfo?.address || "",
            phone: pubInfo?.phone || "",
          }}
        />
      </div>
    </PermissionGuard>
  );
}
