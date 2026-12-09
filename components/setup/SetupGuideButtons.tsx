"use client";

/**
 * FOLLOWUP130 — Quick Setup Guide dismiss / restore buttons.
 *
 * Client buttons calling the server actions directly (the app's proven
 * idiom) with a router refresh afterwards. The plain <form action> version
 * shipped first did not land the write live (verified 2026-12-09: no
 * madrasa_settings row after clicks), so the buttons now surface a failure
 * message instead of failing silently.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  dismissSetupGuide,
  showSetupGuideCardAgain,
} from "@/app/actions/setup-guide";

export function SetupGuideDismissButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const ok = await dismissSetupGuide().catch(() => false);
            if (ok) {
              router.refresh();
            } else {
              setFailed(true);
            }
          })
        }
        className="border border-slate-200 text-slate-500 hover:text-slate-700 text-sm px-3 py-2 rounded-lg transition-colors disabled:opacity-60"
      >
        {pending ? "অপেক্ষা করুন…" : "পরে করব"}
      </button>
      {failed && (
        <span className="text-xs text-red-600">
          সংরক্ষণ করা যায়নি — আবার চেষ্টা করুন
        </span>
      )}
    </span>
  );
}

export function SetupGuideRestoreButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [failed, setFailed] = useState(false);

  return (
    <span className="inline-flex items-center gap-2 mt-4">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const ok = await showSetupGuideCardAgain().catch(() => false);
            if (ok) {
              router.refresh();
            } else {
              setFailed(true);
            }
          })
        }
        className="text-sm text-emerald-700 font-semibold border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-3 py-2 rounded-lg transition-colors disabled:opacity-60"
      >
        {pending ? "অপেক্ষা করুন…" : "ড্যাশবোর্ড কার্ড আবার দেখান"}
      </button>
      {failed && (
        <span className="text-xs text-red-600">
          সংরক্ষণ করা যায়নি — আবার চেষ্টা করুন
        </span>
      )}
    </span>
  );
}
