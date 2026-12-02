"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  XCircle,
} from "lucide-react";
import { toggleMadrasaPlatformStatusAction } from "@/app/actions/platform";
import type { PlatformMadrasaStatus } from "@/lib/platform-admin";

export default function PlatformStatusToggle({
  madrasaId,
  madrasaName,
  currentStatus,
  schemaReady,
}: {
  madrasaId: string;
  madrasaName: string;
  currentStatus: PlatformMadrasaStatus;
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingTarget, setPendingTarget] = useState<PlatformMadrasaStatus | null>(
    null
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  function executeTransition(nextStatus: PlatformMadrasaStatus) {
    setError(null);
    setFeedback(null);
    startTransition(async () => {
      const res = await toggleMadrasaPlatformStatusAction({
        madrasaId,
        nextStatus,
        reason: reason.trim() || undefined,
      });
      if (!res.success) {
        setError(res.error || "অপারেশন সম্পন্ন করা যায়নি।");
        return;
      }
      setPendingTarget(null);
      setReason("");
      if (nextStatus === "rejected") {
        setFeedback(`"${madrasaName}" এর নিবন্ধন প্রত্যাখ্যান করা হয়েছে।`);
      } else if (
        nextStatus === "active" &&
        (currentStatus === "pending" || currentStatus === "rejected")
      ) {
        setFeedback(`"${madrasaName}" অনুমোদিত ও সক্রিয় করা হয়েছে।`);
      } else if (nextStatus === "suspended") {
        setFeedback(`"${madrasaName}" স্থগিত করা হয়েছে।`);
      } else {
        setFeedback(`"${madrasaName}" পুনরায় সক্রিয় করা হয়েছে।`);
      }
      router.refresh();
    });
  }

  const descriptionByStatus: Record<PlatformMadrasaStatus, string> = {
    pending:
      "এই মাদরাসাটি স্ব-নিবন্ধিত এবং অনুমোদনের অপেক্ষায় আছে। অনুমোদন করলে অ্যাডমিন লগইন করতে পারবেন; প্রত্যাখ্যান করলে কোনো ডেটা মুছে যাবে না।",
    rejected:
      "এই নিবন্ধনটি প্রত্যাখ্যাত আছে। কোনো ডেটা মুছে যায়নি — চাইলে যেকোনো সময় পুনরায় অনুমোদন করে সক্রিয় করা যাবে।",
    suspended:
      "এই মাদরাসাটি বর্তমানে স্থগিত আছে। লগইন, ড্যাশবোর্ড ও পাবলিক ওয়েবসাইট বন্ধ আছে; সকল ডেটা সুরক্ষিত আছে।",
    active:
      "এই মাদরাসাটি বর্তমানে সক্রিয় আছে। স্থগিত করলে সকল ইউজার লগইন ও পাবলিক ওয়েবসাইট তাৎক্ষণিকভাবে বন্ধ হবে (কোনো ডেটা মুছে যাবে না)।",
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-base font-semibold text-slate-900">
            {currentStatus === "pending" || currentStatus === "rejected"
              ? "নিবন্ধন অনুমোদন নিয়ন্ত্রণ"
              : "অ্যাকাউন্ট স্ট্যাটাস নিয়ন্ত্রণ"}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {descriptionByStatus[currentStatus]}
          </p>
        </div>

        {!pendingTarget && (
          <div className="flex flex-wrap items-center gap-2">
            {currentStatus === "pending" && (
              <>
                <button
                  type="button"
                  disabled={!schemaReady || isPending}
                  onClick={() => executeTransition("active")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {isPending ? "প্রসেস হচ্ছে..." : "অনুমোদন করুন"}
                </button>
                <button
                  type="button"
                  disabled={!schemaReady || isPending}
                  onClick={() => {
                    setError(null);
                    setFeedback(null);
                    setPendingTarget("rejected");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <XCircle className="h-4 w-4" />
                  প্রত্যাখ্যান করুন
                </button>
              </>
            )}

            {currentStatus === "rejected" && (
              <button
                type="button"
                disabled={!schemaReady || isPending}
                onClick={() => {
                  setError(null);
                  setFeedback(null);
                  setPendingTarget("active");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                পুনরায় অনুমোদন করুন
              </button>
            )}

            {currentStatus === "suspended" && (
              <button
                type="button"
                disabled={!schemaReady || isPending}
                onClick={() => {
                  setError(null);
                  setFeedback(null);
                  setPendingTarget("active");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <PlayCircle className="h-4 w-4" />
                পুনরায় সক্রিয় করুন
              </button>
            )}

            {currentStatus === "active" && (
              <button
                type="button"
                disabled={!schemaReady || isPending}
                onClick={() => {
                  setError(null);
                  setFeedback(null);
                  setPendingTarget("suspended");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <PauseCircle className="h-4 w-4" />
                মাদরাসা স্থগিত করুন
              </button>
            )}
          </div>
        )}
      </div>

      {pendingTarget && (
        <div className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-start gap-2 text-sm text-slate-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p>
              {pendingTarget === "rejected"
                ? `আপনি কি নিশ্চিত "${madrasaName}" এর নিবন্ধন প্রত্যাখ্যান করতে চান? এটি অডিট লগে রেকর্ড হবে (কোনো ডেটা মুছে যাবে না)।`
                : pendingTarget === "suspended"
                  ? `আপনি কি নিশ্চিত "${madrasaName}" স্থগিত করতে চান? এটি অডিট লগে রেকর্ড হবে।`
                  : currentStatus === "rejected"
                    ? `আপনি কি নিশ্চিত "${madrasaName}" পুনরায় অনুমোদন করে সক্রিয় করতে চান?`
                    : `আপনি কি নিশ্চিত "${madrasaName}" পুনরায় সক্রিয় করতে চান?`}
            </p>
          </div>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="কারণ / মন্তব্য (ঐচ্ছিক, অডিট লগে সংরক্ষিত হবে)"
            maxLength={300}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isPending}
              onClick={() => executeTransition(pendingTarget)}
              className={
                pendingTarget === "suspended" || pendingTarget === "rejected"
                  ? "rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:opacity-50"
                  : "rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:opacity-50"
              }
            >
              {isPending
                ? "প্রসেস হচ্ছে..."
                : pendingTarget === "rejected"
                  ? "হ্যাঁ, প্রত্যাখ্যান করুন"
                  : pendingTarget === "suspended"
                    ? "হ্যাঁ, স্থগিত করুন"
                    : currentStatus === "rejected"
                      ? "হ্যাঁ, অনুমোদন করুন"
                      : "হ্যাঁ, সক্রিয় করুন"}
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => {
                setPendingTarget(null);
                setError(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              বাতিল
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
          {error}
        </p>
      )}
      {feedback && (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
          <CheckCircle2 className="h-4 w-4" />
          {feedback}
        </p>
      )}
    </div>
  );
}
