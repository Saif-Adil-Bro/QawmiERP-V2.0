"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";
import { reverseGlJournalEntryAction } from "@/app/actions/double-entry";

export default function ReverseJournalButton({
  entryId,
  disabled,
}: {
  entryId: string;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleConfirm() {
    setError(null);
    startTransition(async () => {
      const res = await reverseGlJournalEntryAction({
        entryId,
        reason: reason.trim() || undefined,
      });
      if (!res.ok) {
        setError(res.error || "রিভার্সাল সম্পন্ন হয়নি।");
        return;
      }
      setOpen(false);
      setReason("");
      router.refresh();
    });
  }

  if (disabled) {
    return (
      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
        রিভার্সড
      </span>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
      >
        <RotateCcw className="h-3 w-3" />
        রিভার্স
      </button>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="রিভার্সালের কারণ..."
          className="w-40 rounded border border-slate-300 px-2 py-1 text-xs"
        />
        <button
          type="button"
          disabled={isPending}
          onClick={handleConfirm}
          className="rounded bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
        >
          {isPending ? "..." : "নিশ্চিত"}
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
          className="rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600"
        >
          বাতিল
        </button>
      </div>
      {error && <p className="text-[11px] text-rose-700">{error}</p>}
    </div>
  );
}
