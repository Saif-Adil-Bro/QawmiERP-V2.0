export const dynamic = "force-dynamic";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import {
  getSubscriptionPlatformSettings,
  listSubscriptionPlans,
} from "@/lib/subscription-server";
import PlatformCreateMadrasaForm from "./PlatformCreateMadrasaForm";

export default async function PlatformCreateMadrasaPage() {
  const [plansRes, settingsRes] = await Promise.all([
    listSubscriptionPlans({ activeOnly: true }),
    getSubscriptionPlatformSettings(),
  ]);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link
          href="/platform/madrasas"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          সকল মাদরাসার তালিকায় ফিরুন
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-slate-900">
          নতুন মাদরাসা যোগ করুন
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          প্ল্যাটফর্ম থেকে সরাসরি নতুন মাদরাসা ও এর মূল অ্যাডমিন (super_admin)
          অ্যাকাউন্ট তৈরি করুন। তৈরি হওয়ামাত্রই মাদরাসাটি সক্রিয় থাকবে।
        </p>
      </div>

      <PlatformCreateMadrasaForm
        plans={plansRes.plans}
        defaultTrialDays={settingsRes.settings.trialDaysDefault}
      />
    </div>
  );
}
