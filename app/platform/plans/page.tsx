export const dynamic = "force-dynamic";

import Link from "next/link";
import { AlertTriangle, CreditCard, Package } from "lucide-react";
import { listSubscriptionPlans } from "@/lib/subscription-server";
import PlatformPlansClient from "./PlatformPlansClient";

export default async function PlatformPlansPage() {
  const { schemaReady, plans, subscriberCountsByPlanId } = await listSubscriptionPlans();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Package className="h-5 w-5 text-emerald-700" />
            <h1 className="text-2xl font-bold text-slate-900">
              সাবস্ক্রিপশন প্যাকেজ ব্যবস্থাপনা
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            নতুন প্যাকেজ তৈরি, ছাত্র/শাখা সীমা, মডিউল বাছাই ও ট্রায়াল নিয়ম সরাসরি এখান থেকেই
            পরিবর্তন করুন।
          </p>
        </div>

        <Link
          href="/platform/subscriptions"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          <CreditCard className="h-4 w-4 text-emerald-700" />
          সাবস্ক্রিপশন তালিকা
        </Link>
      </div>

      {!schemaReady && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">প্যাকেজ টেবিল এখনো তৈরি হয়নি</p>
            <p className="mt-0.5 text-amber-900">
              Supabase SQL Editor-এ{" "}
              <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs">
                supabase_followup172_subscription_migration.sql
              </code>{" "}
              রান করুন।
            </p>
          </div>
        </div>
      )}

      <PlatformPlansClient
        plans={plans}
        subscriberCountsByPlanId={subscriberCountsByPlanId}
        schemaReady={schemaReady}
      />
    </div>
  );
}
