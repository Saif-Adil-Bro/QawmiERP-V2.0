import Link from "next/link";
import { Rocket } from "lucide-react";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { getSetupProgress } from "@/lib/setup-guide-server";
import { dismissSetupGuide } from "@/app/actions/setup-guide";
import { toBanglaNumber } from "@/lib/numberToBangla";

/**
 * FOLLOWUP130 — dashboard "কুইক সেটআপ" card (server component).
 * Renders only for admin/super_admin, only while setup is incomplete and
 * the guide has not been dismissed; otherwise returns null.
 */
export default async function SetupGuideCard() {
  const identity = await webIdentity().catch(() => null);
  if (!identity || !identity.tenant) return null;
  if (!hasRole(identity, ["admin", "super_admin"])) return null;

  const state = await getSetupProgress(identity.tenant, identity.user?.id).catch(
    () => null
  );
  if (!state || state.dismissed || state.isComplete) return null;

  const next = state.nextStep;

  return (
    <div className="bg-white border border-emerald-100 rounded-2xl shadow-sm p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-bold text-slate-800">
          <span className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center">
            <Rocket className="w-5 h-5" />
          </span>
          কুইক সেটআপ
        </div>
        <div className="text-xs sm:text-sm text-slate-500">
          {toBanglaNumber(state.doneCount)}/{toBanglaNumber(state.totalCount)}{" "}
          ধাপ সম্পন্ন
        </div>
      </div>

      <div className="h-2 rounded-full bg-slate-100 mt-3 overflow-hidden">
        <div
          className="h-full bg-emerald-600 rounded-full transition-all"
          style={{ width: `${state.percent}%` }}
        />
      </div>

      {next && (
        <p className="text-sm text-slate-500 mt-3">
          পরের ধাপ:{" "}
          <span className="font-semibold text-slate-800">{next.titleBn}</span>
          {" — "}
          {next.whyBn}।
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 mt-4">
        <Link
          href="/dashboard/settings/setup"
          className="bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors"
        >
          সেটআপ চালিয়ে যান
        </Link>
        <form action={dismissSetupGuide}>
          <button
            type="submit"
            className="border border-slate-200 text-slate-500 hover:text-slate-700 text-sm px-3 py-2 rounded-lg transition-colors"
          >
            পরে করব
          </button>
        </form>
      </div>
    </div>
  );
}
