import { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Check } from "lucide-react";
import ModuleIntro from "@/components/common/ModuleIntro";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { getSetupProgress } from "@/lib/setup-guide-server";
import { showSetupGuideCardAgain } from "@/app/actions/setup-guide";
import { toBanglaNumber } from "@/lib/numberToBangla";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "কুইক সেটআপ গাইড | QawmiERP",
  description: "নতুন মাদরাসার ধাপে ধাপে সেটআপ গাইড",
};

/**
 * FOLLOWUP130 — Quick Setup Guide page. The guide has no forms of its own:
 * every step links to the existing page where the work is done, and the
 * done state is derived from real tenant data (lib/setup-guide-server.ts).
 */
export default async function SetupGuidePage() {
  const identity = await webIdentity().catch(() => null);
  if (!identity) redirect("/login");
  if (!hasRole(identity, ["admin", "super_admin"])) redirect("/dashboard");

  const state = await getSetupProgress(identity.tenant, identity.user?.id);

  return (
    <div className="space-y-4">
      <ModuleIntro />

      <div className="bg-white border border-slate-100 rounded-2xl shadow-sm p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-800">
              মাদরাসা সেটআপ গাইড
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              ধাপগুলো পরপর শেষ করুন — কাজ হয়ে গেলে ধাপ নিজে থেকেই ✓ হয়ে
              যাবে।
            </p>
          </div>
          <div className="text-sm text-slate-500">
            {toBanglaNumber(state.doneCount)}/{toBanglaNumber(state.totalCount)}{" "}
            ধাপ সম্পন্ন
          </div>
        </div>

        <div className="h-2 rounded-full bg-slate-100 mt-4 overflow-hidden">
          <div
            className="h-full bg-emerald-600 rounded-full transition-all"
            style={{ width: `${state.percent}%` }}
          />
        </div>

        {state.dismissed && !state.isComplete && (
          <form action={showSetupGuideCardAgain} className="mt-4">
            <button
              type="submit"
              className="text-sm text-emerald-700 font-semibold border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-3 py-2 rounded-lg transition-colors"
            >
              ড্যাশবোর্ড কার্ড আবার দেখান
            </button>
          </form>
        )}

        {state.isComplete && (
          <div className="mt-4 bg-emerald-50 border border-emerald-100 text-emerald-800 text-sm rounded-xl px-4 py-3">
            অভিনন্দন! সেটআপের সব ধাপ সম্পন্ন হয়েছে।
          </div>
        )}

        <div className="flex flex-col gap-2.5 mt-5">
          {state.steps.map((step, idx) => (
            <div
              key={step.def.id}
              className={
                step.isCurrent
                  ? "flex items-center gap-3 border-2 border-emerald-500 bg-emerald-50/40 rounded-xl px-3 py-3"
                  : "flex items-center gap-3 border border-slate-200 rounded-xl px-3 py-3"
              }
            >
              {step.done ? (
                <span className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <Check className="w-3.5 h-3.5" />
                </span>
              ) : (
                <span
                  className={
                    step.isCurrent
                      ? "w-6 h-6 rounded-full border-2 border-emerald-600 text-emerald-700 flex items-center justify-center text-xs font-bold shrink-0"
                      : "w-6 h-6 rounded-full border-2 border-slate-200 text-slate-400 flex items-center justify-center text-xs font-bold shrink-0"
                  }
                >
                  {toBanglaNumber(idx + 1)}
                </span>
              )}

              <div className="flex-1 min-w-0">
                <div className="font-semibold text-slate-800 text-sm sm:text-base flex flex-wrap items-center gap-2">
                  {step.def.titleBn}
                  {step.def.optional && (
                    <span className="text-[11px] font-medium border border-slate-200 text-slate-500 rounded-full px-2 py-0.5">
                      ঐচ্ছিক
                    </span>
                  )}
                </div>
                <div className="text-xs sm:text-sm text-slate-500">
                  {step.def.id === "fees" && step.feeSoft
                    ? "এখন ডিফল্ট ফি চলছে — নিজের মতো বদলে নিন"
                    : step.def.whyBn}
                </div>
              </div>

              {step.done ? (
                <span className="text-xs sm:text-sm font-semibold text-emerald-600 shrink-0">
                  হয়ে গেছে
                </span>
              ) : (
                <Link
                  href={step.def.href}
                  className={
                    step.isCurrent
                      ? "bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold px-3 py-2 rounded-lg transition-colors shrink-0"
                      : "border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-medium px-3 py-2 rounded-lg transition-colors shrink-0"
                  }
                >
                  {step.def.actionBn}
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
