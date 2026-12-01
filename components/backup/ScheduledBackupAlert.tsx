"use client";

import React from "react";
import Link from "next/link";
import { CloudOff, Clock, ArrowUpRight } from "lucide-react";
import type { ScheduledBackupStatus } from "@/lib/backup/scheduled-backup-service";

interface ScheduledBackupAlertProps {
  status: ScheduledBackupStatus | null | undefined;
  /** Hide the action link when already rendered on /dashboard/settings/backup */
  showLink?: boolean;
}

function formatBdt(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("bn-BD", {
    timeZone: "Asia/Dhaka",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export default function ScheduledBackupAlert({
  status,
  showLink = true,
}: ScheduledBackupAlertProps) {
  if (!status || status.lastStatus !== "FAILED") return null;

  return (
    <div
      role="alert"
      data-testid="scheduled-backup-failure-alert"
      className="rounded-2xl border-2 border-rose-400 bg-rose-50 text-rose-950 dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-100 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
    >
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-xl shrink-0 bg-rose-600 text-white">
          <CloudOff className="w-5 h-5" />
        </div>
        <div className="space-y-1 text-xs sm:text-sm">
          <div className="font-extrabold flex flex-wrap items-center gap-2">
            <span>সতর্কতা: সর্বশেষ অটোমেটিক Google Drive ব্যাকআপ ব্যর্থ হয়েছে</span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-white/80 dark:bg-black/30 border border-current/20">
              <Clock className="w-3 h-3" />
              শেষ চেষ্টা: {formatBdt(status.lastRunAt)}
            </span>
          </div>
          <p className="text-xs opacity-90 leading-relaxed">
            {status.lastError || "ব্যাকআপ আপলোড সম্পন্ন হয়নি। পূর্বের নিরাপদ ব্যাকআপ কপি অক্ষত আছে।"}
            {status.lastSuccessAt
              ? ` (শেষ সফল ব্যাকআপ: ${formatBdt(status.lastSuccessAt)})`
              : ""}
          </p>
        </div>
      </div>

      {showLink && (
        <Link
          href="/dashboard/settings/backup"
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 transition bg-rose-700 hover:bg-rose-800 text-white"
        >
          <span>ব্যাকআপ সেটিংস দেখুন</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      )}
    </div>
  );
}
