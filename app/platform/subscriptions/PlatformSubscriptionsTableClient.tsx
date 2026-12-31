"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BellRing,
  CalendarPlus,
  CheckCircle2,
  Download,
  Loader2,
  ShieldOff,
  X,
} from "lucide-react";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  buildPlatformSubscriptionsCsv,
  formatSubscriptionDateShortBn,
  PAYMENT_METHOD_LABEL_BN,
  SUBSCRIPTION_ACCESS_LABEL_BN,
  SUBSCRIPTION_PHASE_LABEL_BN,
  SUBSCRIPTION_STATUS_LABEL_BN,
  toBnNumber,
  type EffectiveSubscription,
  type PlatformSubscriptionListRow,
} from "@/lib/subscription";
import {
  bulkExtendMadrasaTrialsAction,
  bulkSendSubscriptionRemindersAction,
} from "@/app/actions/platform-subscriptions";

type PendingBulkOp =
  | { type: "extend"; days: 7 | 30 }
  | { type: "reminder" }
  | null;

function phaseBadgeStyle(eff: EffectiveSubscription): { label: string; cls: string } {
  if (eff.phase === "suspended") {
    return {
      label: SUBSCRIPTION_PHASE_LABEL_BN.suspended,
      cls: "bg-rose-100 text-rose-800 border-rose-200",
    };
  }
  if (eff.phase === "expired") {
    const label =
      eff.access === "read_only"
        ? "Read-only"
        : eff.access === "blocked"
          ? "বন্ধ (Blocked)"
          : "বকেয়া / মেয়াদোত্তীর্ণ";
    return { label, cls: "bg-rose-100 text-rose-800 border-rose-200" };
  }
  if (eff.phase === "grace") {
    return {
      label: SUBSCRIPTION_PHASE_LABEL_BN.grace,
      cls: "bg-amber-100 text-amber-900 border-amber-300",
    };
  }
  if (eff.phase === "trial") {
    return {
      label: SUBSCRIPTION_STATUS_LABEL_BN.trial,
      cls: "bg-sky-100 text-sky-800 border-sky-200",
    };
  }
  if (eff.phase === "paid") {
    return {
      label: SUBSCRIPTION_STATUS_LABEL_BN.paid,
      cls: "bg-emerald-100 text-emerald-800 border-emerald-200",
    };
  }
  if (eff.phase === "lifetime") {
    return {
      label: eff.grandfathered ? "আজীবন (Grandfathered)" : SUBSCRIPTION_STATUS_LABEL_BN.lifetime,
      cls: "bg-indigo-100 text-indigo-800 border-indigo-200",
    };
  }
  return {
    label: SUBSCRIPTION_STATUS_LABEL_BN.free,
    cls: "bg-slate-100 text-slate-700 border-slate-200",
  };
}

function formatDaysLeftLabel(eff: EffectiveSubscription): { text: string; tone: string } {
  if (eff.phase === "free" || eff.phase === "lifetime") {
    return { text: "সীমাহীন", tone: "text-slate-500" };
  }
  if (eff.daysLeft === null) {
    return { text: "—", tone: "text-slate-400" };
  }
  if (eff.phase === "grace") {
    return {
      text: eff.daysLeft === 0 ? "গ্রেস আজ শেষ" : `গ্রেস ${toBnNumber(eff.daysLeft)} দিন`,
      tone: "text-amber-700 font-semibold",
    };
  }
  if (eff.daysLeft < 0) {
    return {
      text: `${toBnNumber(Math.abs(eff.daysLeft))} দিন অতিক্রান্ত`,
      tone: "text-rose-700 font-semibold",
    };
  }
  if (eff.daysLeft === 0) {
    return { text: "আজ শেষ দিন", tone: "text-amber-700 font-semibold" };
  }
  return {
    text: `${toBnNumber(eff.daysLeft)} দিন বাকি`,
    tone: eff.daysLeft <= 7 ? "text-amber-700 font-semibold" : "text-emerald-700 font-medium",
  };
}

export default function PlatformSubscriptionsTableClient({
  rows,
  schemaReady,
}: {
  rows: PlatformSubscriptionListRow[];
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pendingOp, setPendingOp] = useState<PendingBulkOp>(null);
  const [bulkNote, setBulkNote] = useState("");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const visibleIdSet = useMemo(() => new Set(rows.map((r) => r.madrasa_id)), [rows]);
  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet]
  );
  const selectedSet = useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds]);

  const allSelected = rows.length > 0 && effectiveSelectedIds.length === rows.length;
  const someSelected = effectiveSelectedIds.length > 0;

  const toggleAll = () => {
    if (allSelected) {
      setSelectedIds([]);
      setPendingOp(null);
    } else {
      setSelectedIds(rows.map((r) => r.madrasa_id));
    }
  };

  const toggleOne = (madrasaId: string) => {
    setSelectedIds((prev) =>
      prev.includes(madrasaId)
        ? prev.filter((id) => id !== madrasaId)
        : [...prev, madrasaId]
    );
  };

  const handleExportCsv = () => {
    const targetRows = someSelected
      ? rows.filter((r) => selectedSet.has(r.madrasa_id))
      : rows;
    if (targetRows.length === 0) {
      setFeedback({ type: "error", text: "CSV এক্সপোর্ট করার মতো কোনো সারি নেই।" });
      return;
    }
    const csv = buildPlatformSubscriptionsCsv(targetRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const today = toDhakaDateString(new Date());
    a.href = url;
    a.download = `qawmierp-subscriptions-${today}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setFeedback({
      type: "success",
      text: `${toBnNumber(targetRows.length)}টি মাদরাসার তালিকা CSV হিসেবে ডাউনলোড হয়েছে।`,
    });
  };

  const handleExecuteBulk = () => {
    if (!pendingOp || effectiveSelectedIds.length === 0) return;
    const ids = [...effectiveSelectedIds];
    const op = pendingOp;
    const note = bulkNote.trim() || undefined;
    setFeedback(null);

    startTransition(async () => {
      try {
        if (op.type === "extend") {
          const res = await bulkExtendMadrasaTrialsAction({
            madrasaIds: ids,
            addDays: op.days,
            note,
          });
          setPendingOp(null);
          setBulkNote("");
          if (!res.success && res.succeeded === 0) {
            setFeedback({
              type: "error",
              text: res.error || "বাল্ক ট্রায়াল বাড়ানো যায়নি।",
            });
            return;
          }
          setSelectedIds([]);
          setFeedback({
            type: res.failed > 0 ? "error" : "success",
            text: `ট্রায়াল +${toBnNumber(op.days)} দিন: ${toBnNumber(res.succeeded)}/${toBnNumber(res.total)} সফল${
              res.failed > 0 ? `, ${toBnNumber(res.failed)} ব্যর্থ` : ""
            } (প্রতিটির আলাদা অডিট ও টাইমলাইন সংরক্ষিত)।`,
          });
          router.refresh();
          return;
        }

        const res = await bulkSendSubscriptionRemindersAction({
          madrasaIds: ids,
          note,
        });
        setPendingOp(null);
        setBulkNote("");
        if (!res.success && res.succeeded === 0) {
          setFeedback({
            type: "error",
            text: res.error || "বাল্ক রিমাইন্ডার পাঠানো যায়নি।",
          });
          return;
        }
        setSelectedIds([]);
        setFeedback({
          type: res.failed > 0 ? "error" : "success",
          text: `বাল্ক রিমাইন্ডার: ${toBnNumber(res.succeeded)}/${toBnNumber(res.total)} মাদরাসায় পাঠানো হয়েছে${
            res.failed > 0 ? `, ${toBnNumber(res.failed)} ব্যর্থ` : ""
          } (প্রতিটির আলাদা অডিট ও টাইমলাইন সংরক্ষিত)।`,
        });
        router.refresh();
      } catch (err: any) {
        setFeedback({
          type: "error",
          text: err?.message || "বাল্ক কার্যক্রম সম্পন্ন করতে ত্রুটি হয়েছে।",
        });
      }
    });
  };

  return (
    <div className="space-y-3">
      {/* Bulk Toolbar & CSV Export (Spec §3.1) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {someSelected ? (
            <>
              <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-900">
                {toBnNumber(effectiveSelectedIds.length)}টি নির্বাচিত
              </span>
              <button
                type="button"
                disabled={!schemaReady || isPending}
                onClick={() => setPendingOp({ type: "extend", days: 7 })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-900 transition hover:bg-sky-100 disabled:opacity-50 cursor-pointer"
              >
                <CalendarPlus className="h-3.5 w-3.5 text-sky-700" />
                ট্রায়াল +৭ দিন
              </button>
              <button
                type="button"
                disabled={!schemaReady || isPending}
                onClick={() => setPendingOp({ type: "extend", days: 30 })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-900 transition hover:bg-sky-100 disabled:opacity-50 cursor-pointer"
              >
                <CalendarPlus className="h-3.5 w-3.5 text-sky-700" />
                ট্রায়াল +৩০ দিন
              </button>
              <button
                type="button"
                disabled={!schemaReady || isPending}
                onClick={() => setPendingOp({ type: "reminder" })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
              >
                <BellRing className="h-3.5 w-3.5 text-amber-700" />
                রিমাইন্ডার পাঠান
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={() => {
                  setSelectedIds([]);
                  setPendingOp(null);
                }}
                className="rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
              >
                নির্বাচন মুছুন
              </button>
            </>
          ) : (
            <span className="text-xs text-slate-500">
              বাল্ক ট্রায়াল বাড়ানো বা রিমাইন্ডার পাঠাতে তালিকা থেকে মাদরাসা নির্বাচন করুন।
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={rows.length === 0 || isPending}
          onClick={handleExportCsv}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
        >
          <Download className="h-3.5 w-3.5 text-emerald-700" />
          {someSelected
            ? `CSV ডাউনলোড (${toBnNumber(effectiveSelectedIds.length)}টি)`
            : "CSV ডাউনলোড"}
        </button>
      </div>

      {/* Inline Bulk Confirmation Box */}
      {pendingOp && someSelected && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-2.5 shadow-sm">
          <p className="text-xs font-bold text-amber-950">
            {pendingOp.type === "extend"
              ? `নির্বাচিত ${toBnNumber(effectiveSelectedIds.length)}টি মাদরাসার ট্রায়াল +${toBnNumber(pendingOp.days)} দিন বাড়াতে চান? প্রতিটির আলাদা অডিট ও টাইমলাইন সংরক্ষিত হবে।`
              : `নির্বাচিত ${toBnNumber(effectiveSelectedIds.length)}টি মাদরাসার অ্যাডমিনদের এখনই সাবস্ক্রিপশন রিমাইন্ডার পাঠাতে চান? প্রতিটির আলাদা অডিট ও টাইমলাইন সংরক্ষিত হবে।`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={bulkNote}
              onChange={(e) => setBulkNote(e.target.value)}
              placeholder="ঐচ্ছিক কারণ / নোট..."
              disabled={isPending}
              className="flex-1 min-w-[200px] rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
            />
            <button
              type="button"
              disabled={isPending}
              onClick={handleExecuteBulk}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              নিশ্চিত করুন
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={() => {
                setPendingOp(null);
                setBulkNote("");
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              বাতিল
            </button>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          <span className="flex items-center gap-2">
            {feedback.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            {feedback.text}
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="বন্ধ করুন"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Subscriptions Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
              <tr>
                <th className="w-10 px-3 py-3 text-center">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    disabled={rows.length === 0 || isPending}
                    aria-label="সব মাদরাসা নির্বাচন করুন"
                    className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                  />
                </th>
                <th className="px-4 py-3">মাদরাসা ও স্লাগ</th>
                <th className="px-4 py-3">অবস্থা ও অ্যাক্সেস</th>
                <th className="px-4 py-3">প্যাকেজ</th>
                <th className="px-4 py-3 text-right">ছাত্র / সীমা</th>
                <th className="px-4 py-3">মেয়াদ শেষ</th>
                <th className="px-4 py-3">বাকি দিন</th>
                <th className="px-4 py-3">শেষ পেমেন্ট</th>
                <th className="px-4 py-3 text-right">কার্যক্রম</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-10 text-center text-sm text-slate-500">
                    এই ফিল্টারে কোনো মাদরাসা পাওয়া যায়নি।
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const badge = phaseBadgeStyle(row.effective);
                  const daysInfo = formatDaysLeftLabel(row.effective);
                  const overLimit =
                    row.effective.studentLimit !== null &&
                    row.student_count > row.effective.studentLimit;
                  const checked = selectedSet.has(row.madrasa_id);

                  return (
                    <tr
                      key={row.madrasa_id}
                      className={checked ? "bg-emerald-50/40 hover:bg-emerald-50/70" : "hover:bg-slate-50/70"}
                    >
                      <td className="px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOne(row.madrasa_id)}
                          disabled={isPending}
                          aria-label={`${row.madrasa_name} নির্বাচন করুন`}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600 cursor-pointer"
                        />
                      </td>

                      <td className="px-4 py-3">
                        <Link
                          href={`/platform/madrasas/${row.madrasa_id}#subscription-panel`}
                          className="font-semibold text-slate-900 hover:text-emerald-700 hover:underline"
                        >
                          {row.madrasa_name}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          {row.slug && (
                            <span className="font-mono text-[11px] text-slate-600">
                              {row.slug}
                            </span>
                          )}
                          {row.contact_email && (
                            <span className="truncate max-w-[200px]">{row.contact_email}</span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {SUBSCRIPTION_ACCESS_LABEL_BN[row.effective.access]}
                          </span>
                          {row.effective.enforcementBypassed && (
                            <span className="inline-flex items-center gap-1 rounded bg-purple-50 px-1.5 py-0.5 text-[10px] font-semibold text-purple-800">
                              <ShieldOff className="h-3 w-3" />
                              এনফোর্সমেন্ট বন্ধ
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <p className="text-xs font-semibold text-slate-800">
                          {row.plan?.name_bn ||
                            (row.effective.grandfathered
                              ? "Grandfathered"
                              : "কাস্টম / নির্ধারিত নয়")}
                        </p>
                        {row.plan?.slug && (
                          <p className="font-mono text-[11px] text-slate-500">{row.plan.slug}</p>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right">
                        <span
                          className={`text-xs font-semibold ${
                            overLimit ? "text-rose-700" : "text-slate-800"
                          }`}
                        >
                          {toBnNumber(row.student_count)} /{" "}
                          {row.effective.studentLimit !== null
                            ? toBnNumber(row.effective.studentLimit)
                            : "সীমাহীন"}
                        </span>
                        {row.subscription?.student_limit_override !== null &&
                          row.subscription?.student_limit_override !== undefined && (
                            <p className="text-[10px] text-indigo-700">ওভাররাইড</p>
                          )}
                      </td>

                      <td className="px-4 py-3 text-xs text-slate-700">
                        <p>{formatSubscriptionDateShortBn(row.effective.endsAt)}</p>
                        {row.effective.phase === "grace" && row.effective.graceEndsAt && (
                          <p className="text-[11px] text-amber-700">
                            গ্রেস: {formatSubscriptionDateShortBn(row.effective.graceEndsAt)}
                          </p>
                        )}
                      </td>

                      <td className={`px-4 py-3 text-xs ${daysInfo.tone}`}>
                        {daysInfo.text}
                      </td>

                      <td className="px-4 py-3 text-xs text-slate-700">
                        {row.last_payment ? (
                          <div>
                            <p className="font-semibold text-emerald-800">
                              ৳{row.last_payment.amount.toLocaleString("bn-BD")} ·{" "}
                              {PAYMENT_METHOD_LABEL_BN[row.last_payment.method]}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {row.last_payment.receipt_no} ·{" "}
                              {formatSubscriptionDateShortBn(row.last_payment.paid_at)}
                            </p>
                          </div>
                        ) : (
                          <span className="text-slate-400">কোনো পেমেন্ট নেই</span>
                        )}
                      </td>

                      <td className="px-4 py-3 text-right">
                        <Link
                          href={`/platform/madrasas/${row.madrasa_id}#subscription-panel`}
                          className="inline-flex items-center rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100"
                        >
                          নিয়ন্ত্রণ
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
