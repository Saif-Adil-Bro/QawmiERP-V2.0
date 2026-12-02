"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, PauseCircle, PlayCircle } from "lucide-react";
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
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const isSuspended = currentStatus === "suspended";
  const nextStatus: PlatformMadrasaStatus = isSuspended ? "active" : "suspended";

  function handleConfirm() {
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
      setConfirming(false);
      setReason("");
      setFeedback(
        nextStatus === "suspended"
          ? `"${madrasaName}" স্থগিত করা হয়েছে।`
          : `"${madrasaName}" পুনরায় সক্রিয় করা হয়েছে।`
      );
      router.refresh();
    });
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            অ্যাকাউন্ট স্ট্যাটাস নিয়ন্ত্রণ
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {isSuspended
              ? "এই মাদরাসাটি বর্তমানে স্থগিত আছে। লগইন, ড্যাশবোর্ড ও পাবলিক ওয়েবসাইট বন্ধ আছে; সকল ডেটা সুরক্ষিত আছে।"
              : "এই মাদরাসাটি বর্তমানে সক্রিয় আছে। স্থগিত করলে সকল ইউজার লগইন ও পাবলিক ওয়েবসাইট তাৎক্ষণিকভাবে বন্ধ হবে (কোনো ডেটা মুছে যাবে না)।"}
          </p>
        </div>

        {!confirming && (
          <button
            type="button"
            disabled={!schemaReady || isPending}
            onClick={() => {
              setError(null);
              setFeedback(null);
              setConfirming(true);
            }}
            className={
              isSuspended
                ? "inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
                : "inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
            }
          >
            {isSuspended ? (
              <>
                <PlayCircle className="h-4 w-4" />
                পুনরায় সক্রিয় করুন
              </>
            ) : (
              <>
                <PauseCircle className="h-4 w-4" />
                মাদরাসা স্থগিত করুন
              </>
            )}
          </button>
        )}
      </div>

      {confirming && (
        <div className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex items-start gap-2 text-sm text-slate-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p>
              {nextStatus === "suspended"
                ? `আপনি কি নিশ্চিত "${madrasaName}" স্থগিত করতে চান? এটি অডিট লগে রেকর্ড হবে।`
                : `আপনি কি নিশ্চিত "${madrasaName}" পুনরায় সক্রিয় করতে চান?`}
            </p>
          </div>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="কারণ (ঐচ্ছিক, অডিট লগে সংরক্ষিত হবে)"
            maxLength={300}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isPending}
              onClick={handleConfirm}
              className={
                nextStatus === "suspended"
                  ? "rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:opacity-50"
                  : "rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800 disabled:opacity-50"
              }
            >
              {isPending
                ? "প্রসেস হচ্ছে..."
                : nextStatus === "suspended"
                  ? "হ্যাঁ, স্থগিত করুন"
                  : "হ্যাঁ, সক্রিয় করুন"}
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => {
                setConfirming(false);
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
