"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle, Clock, ArrowUpRight } from "lucide-react";
import type { PersistedSchedulerHeartbeat } from "@/lib/automation/in-app-scheduler";
import { evaluateSchedulerHeartbeatHealth } from "@/lib/automation/scheduler-health";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface SchedulerDeadManAlertProps {
  heartbeat: PersistedSchedulerHeartbeat | null | undefined;
  /** Hide the action link when already rendered on /dashboard/settings/automation */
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

export default function SchedulerDeadManAlert({
  heartbeat,
  showLink = true,
}: SchedulerDeadManAlertProps) {
  const status = evaluateSchedulerHeartbeatHealth(heartbeat);
  if (!status.isAlert) return null;

  const isCritical = status.severity === "stale" || status.severity === "missing";

  return (
    <div
      role="alert"
      data-testid="scheduler-dead-man-alert"
      data-scheduler-severity={status.severity}
      className={`rounded-2xl border-2 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
        isCritical
          ? "border-rose-400 bg-rose-50 text-rose-950 dark:border-rose-700 dark:bg-rose-950/60 dark:text-rose-100"
          : "border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-100"
      }`}
    >
      <div className="flex items-start gap-3">
        <div
          className={`p-2 rounded-xl shrink-0 ${
            isCritical
              ? "bg-rose-600 text-white"
              : "bg-amber-600 text-white"
          }`}
        >
          <AlertTriangle className="w-5 h-5" />
        </div>
        <div className="space-y-1 text-xs sm:text-sm">
          <div className="font-extrabold flex flex-wrap items-center gap-2">
            <span>
              {status.isStale && status.staleMinutes !== null
                ? `সতর্কতা: শিডিউলার ${toBanglaNumber(status.staleMinutes)} মিনিট ধরে বন্ধ রয়েছে`
                : status.titleBn}
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-white/80 dark:bg-black/30 border border-current/20">
              <Clock className="w-3 h-3" />
              শেষ হার্টবিট: {formatBdt(status.lastTickAt)}
              {status.lastTriggerSource ? ` (${status.lastTriggerSource})` : ""}
            </span>
          </div>
          <p className="text-xs opacity-90 leading-relaxed">{status.messageBn}</p>
        </div>
      </div>

      {showLink && (
        <Link
          href="/dashboard/settings/automation"
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 transition ${
            isCritical
              ? "bg-rose-700 hover:bg-rose-800 text-white"
              : "bg-amber-700 hover:bg-amber-800 text-white"
          }`}
        >
          <span>শিডিউলার যাচাই করুন</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      )}
    </div>
  );
}
