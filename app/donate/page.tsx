import { Suspense } from "react";
import PublicDonateClient from "@/app/portal/donate/PublicDonateClient";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import { getMadrasaMetadata } from "@/lib/sessions";
import { getDefaultMadrasaId } from "@/lib/madrasa-default";
import {
  DEFAULT_ONLINE_DONATION_SETTINGS,
  type OnlineDonationSettings,
} from "@/lib/fundraising-types";
import { resolveMadrasaForAdmission } from "@/lib/madrasa-resolver";
import { resolveSubdomainTenantPrecedence } from "@/lib/subdomain";
import { getRequestSubdomainContext } from "@/lib/subdomain-server";
import { fundCatalog } from "@/lib/finance/funds";
import { Loader2 } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "অনলাইন অনুদান ও দান | QawmiERP",
  description: "মাদ্রাসার লিল্লাহ বোর্ডিং, এতিমখানা ও দ্বীনি শিক্ষা তহবিলে সরাসরি অনলাইন অনুদান প্রদান করুন।",
};

async function loadPublicDonationSettings(madrasaId?: string): Promise<OnlineDonationSettings> {
  if (!madrasaId) return { ...DEFAULT_ONLINE_DONATION_SETTINGS };
  try {
    const meta = await getMadrasaMetadata(madrasaId, true);
    const saved = meta?.online_donation_settings || {};
    const gw = meta?.payment_gateway_config;
    const sslGatewayActive = Boolean(
      gw?.is_active && String(gw?.active_provider || "SSLCOMMERZ").toUpperCase() === "SSLCOMMERZ"
    );
    return {
      ...DEFAULT_ONLINE_DONATION_SETTINGS,
      ...saved,
      gateway_enabled: Boolean(saved?.gateway_enabled && sslGatewayActive),
    };
  } catch {
    return { ...DEFAULT_ONLINE_DONATION_SETTINGS };
  }
}

export default async function PublicDonatePage(props: {
  searchParams?: Promise<{ madrasa?: string; madrasa_id?: string; m?: string }>;
}) {
  const params = props.searchParams ? (await props.searchParams) || {} : {};
  const madrasaParam = params.madrasa || params.madrasa_id || params.m || null;

  const subdomainCtx = await getRequestSubdomainContext();
  const precedence = resolveSubdomainTenantPrecedence(
    subdomainCtx.tenant?.madrasaId ?? null,
    madrasaParam
  );

  let resolvedMadrasaId: string | undefined =
    precedence.isSubdomainLocked && subdomainCtx.tenant?.madrasaId
      ? subdomainCtx.tenant.madrasaId
      : undefined;

  if (!resolvedMadrasaId && precedence.effectiveIdentifier) {
    const resolved = await resolveMadrasaForAdmission(precedence.effectiveIdentifier, {
      allowFallback: false,
    }).catch(() => null);
    if (resolved?.selectedMadrasa?.id) {
      resolvedMadrasaId = resolved.selectedMadrasa.id;
    }
  }

  const effectiveTenant = resolvedMadrasaId || (await getDefaultMadrasaId()) || undefined;

  // ⛔ পেমেন্ট গেটওয়ে কনফিগ আর ক্লায়েন্টে পাঠানো হয় না — এতে store_passwd /
  // app_secret পাবলিক পেজের HTML/RSC পেলোডে চলে যেত (ক্লায়েন্টে এটি ব্যবহৃতও হতো না)।
  const [madrasaInfo, donationSettings, funds] = await Promise.all([
    getMadrasaInfo(effectiveTenant),
    loadPublicDonationSettings(effectiveTenant),
    effectiveTenant
      ? (await fundCatalog(effectiveTenant, true))
          .filter((f) => f.is_active !== false)
          .map(({ id, name, code, category }) => ({ id, name, code, category }))
      : Promise.resolve([]),
  ]);

  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center min-h-[60vh]">
          <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
        </div>
      }
    >
      <PublicDonateClient
        madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
        donationSettings={donationSettings}
        funds={funds}
      />
    </Suspense>
  );
}
