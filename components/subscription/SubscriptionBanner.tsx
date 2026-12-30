"use client";

import { AlertTriangle, Clock, MessageCircle, ShieldAlert } from "lucide-react";
import type { DashboardSubscriptionBannerData } from "@/lib/subscription";

/**
 * Dashboard subscription/trial status banner (Spec §4.1).
 * Rendered only for madrasa admin roles (`super_admin`, `admin`, `muhtamim`)
 * when an active banner exists (expiring soon, grace period, read-only, or warn-only).
 * Never rendered for `free`, `lifetime`, normal `paid`, or bypassed tenants.
 */
export default function SubscriptionBanner({
  banner,
}: {
  banner?: DashboardSubscriptionBannerData | null;
}) {
  if (!banner) return null;

  const isDanger = banner.level === "danger";
  const isWarning = banner.level === "warning";

  const containerClass = isDanger
    ? "bg-gradient-to-r from-rose-700 via-red-600 to-rose-700 text-white border-b border-rose-900/30"
    : isWarning
      ? "bg-gradient-to-r from-amber-600 via-amber-500 to-yellow-600 text-white border-b border-amber-800/20"
      : "bg-gradient-to-r from-emerald-700 via-emerald-600 to-teal-700 text-white border-b border-emerald-900/20";

  const badgeLabel =
    banner.access === "read_only"
      ? "রিড-অনলি মোড"
      : banner.phase === "grace"
        ? "গ্রেস পিরিয়ড"
        : banner.phase === "trial"
          ? "ফ্রি ট্রায়াল"
          : "সাবস্ক্রিপশন";

  const Icon = isDanger ? ShieldAlert : isWarning ? AlertTriangle : Clock;

  return (
    <div
      data-testid="subscription-banner"
      data-subscription-phase={banner.phase}
      data-subscription-access={banner.access}
      role={isDanger ? "alert" : "status"}
      className={`${containerClass} px-3 py-2.5 sm:px-4 shadow-sm text-xs sm:text-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 print:hidden animate-in slide-in-from-top-2`}
    >
      <div className="flex items-start sm:items-center gap-2 min-w-0">
        <Icon className="w-4 h-4 shrink-0 mt-0.5 sm:mt-0 opacity-95" />
        <div className="min-w-0 leading-snug">
          <span className="inline-block rounded-md bg-black/20 px-1.5 py-0.5 text-[10px] sm:text-[11px] font-bold tracking-wide mr-1.5 align-middle">
            {badgeLabel}
          </span>
          <span className="font-medium align-middle">{banner.messageBn}</span>
        </div>
      </div>

      <a
        href={banner.whatsappUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-slate-900 hover:bg-white/90 font-bold text-xs shadow-xs transition shrink-0 self-stretch sm:self-auto justify-center"
        title={`WhatsApp: ${banner.whatsappNumber}${banner.contactHoursBn ? ` (${banner.contactHoursBn})` : ""}`}
      >
        <MessageCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        <span>WhatsApp-এ যোগাযোগ</span>
      </a>
    </div>
  );
}
