export const dynamic = "force-dynamic";

import { AlertTriangle, Inbox } from "lucide-react";
import { listSignupApplications } from "@/lib/signup-applications-server";
import type { SignupApplicationStatus } from "@/lib/signup-applications";
import {
  getSubscriptionPlatformSettings,
  listSubscriptionPlans,
} from "@/lib/subscription-server";
import { getSubdomainBaseDomain } from "@/lib/subdomain";
import PlatformApplicationsClient from "./PlatformApplicationsClient";

function normalizeStatusParam(
  raw?: string
): SignupApplicationStatus | "all" {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "pending" || v === "approved" || v === "rejected" || v === "all") {
    return v;
  }
  return "pending";
}

export default async function PlatformApplicationsPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string }>;
}) {
  const sp = searchParams ? await searchParams : {};
  const activeStatus = normalizeStatusParam(sp.status);
  const [{ schemaReady, applications, counts }, plansRes, settingsRes] =
    await Promise.all([
      listSignupApplications({ status: activeStatus }),
      listSubscriptionPlans({ activeOnly: true }),
      getSubscriptionPlatformSettings(),
    ]);
  const baseDomain = getSubdomainBaseDomain();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Inbox className="h-5 w-5 text-emerald-700" />
            <h1 className="text-2xl font-bold text-slate-900">
              নিবন্ধন আবেদনসমূহ
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            নতুন মাদরাসার নিবন্ধন আবেদন পর্যালোচনা, অনুমোদন ও প্রত্যাখ্যান করুন। অনুমোদনের
            আগে কোনো মাদরাসা বা লগইন অ্যাকাউন্ট তৈরি হয় না।
          </p>
        </div>
      </div>

      {!schemaReady ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">ডাটাবেস মাইগ্রেশন বাকি আছে</p>
            <p className="mt-0.5 text-amber-900">
              আবেদন কিউ চালু করতে Supabase SQL Editor-এ{" "}
              <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">
                supabase_followup85_signup_applications_migration.sql
              </code>{" "}
              রান করুন।
            </p>
          </div>
        </div>
      ) : (
        <PlatformApplicationsClient
          applications={applications}
          counts={counts}
          baseDomain={baseDomain}
          activeStatus={activeStatus}
          plans={plansRes.plans}
          defaultTrialDays={settingsRes.settings.trialDaysDefault}
        />
      )}
    </div>
  );
}
