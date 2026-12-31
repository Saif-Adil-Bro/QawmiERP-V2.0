"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Ban,
  BellRing,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Clock,
  CreditCard,
  History,
  Loader2,
  Package,
  Receipt,
  Save,
  ShieldOff,
  Sliders,
  StickyNote,
  X,
} from "lucide-react";
import { toDhakaDateString, toDhakaDateStringFrom } from "@/lib/date-utils";
import {
  BILLING_CYCLE_LABEL_BN,
  BILLING_CYCLE_VALUES,
  EXPIRY_BEHAVIOR_LABEL_BN,
  EXPIRY_BEHAVIOR_VALUES,
  formatSubscriptionDateShortBn,
  formatSubscriptionDateTimeBn,
  PAYMENT_METHOD_LABEL_BN,
  PAYMENT_METHOD_VALUES,
  SUBSCRIPTION_ACCESS_LABEL_BN,
  SUBSCRIPTION_EVENT_LABEL_BN,
  SUBSCRIPTION_PHASE_LABEL_BN,
  SUBSCRIPTION_STATUS_LABEL_BN,
  SUBSCRIPTION_STATUS_VALUES,
  toBnNumber,
  type BillingCycle,
  type ExpiryBehavior,
  type PaymentDurationPreset,
  type PaymentMethod,
  type PlatformSubscriptionDetailData,
  type SubscriptionStatus,
} from "@/lib/subscription";
import {
  changeMadrasaSubscriptionPlanAction,
  changeMadrasaSubscriptionStatusAction,
  extendMadrasaTrialAction,
  recordSubscriptionPaymentAction,
  sendSubscriptionReminderNowAction,
  updateMadrasaSubscriptionAdminNoteAction,
  updateMadrasaSubscriptionDatesAction,
  updateMadrasaSubscriptionOverridesAction,
  voidSubscriptionPaymentAction,
} from "@/app/actions/platform-subscriptions";

type ActiveTab = "control" | "payment" | "overrides" | "dates" | "timeline";

export default function PlatformSubscriptionPanel({
  madrasaId,
  detail,
}: {
  madrasaId: string;
  detail: PlatformSubscriptionDetailData;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<ActiveTab>("control");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const sub = detail.subscription;
  const eff = detail.effective;
  const activePlans = detail.plans.filter((p) => p.is_active || p.id === sub?.plan_id);

  // 1. Status change confirmation state
  const [pendingStatus, setPendingStatus] = useState<SubscriptionStatus | null>(null);
  const [statusNote, setStatusNote] = useState("");
  const [statusTrialDays, setStatusTrialDays] = useState(
    String(detail.plan?.trial_days ?? detail.settings.trialDaysDefault)
  );

  // 2. Trial extend state
  const [trialExactDate, setTrialExactDate] = useState(
    sub?.trial_ends_at ? toDhakaDateStringFrom(sub.trial_ends_at) : ""
  );
  const [trialNote, setTrialNote] = useState("");

  // 3. Plan switch state
  const [selectedPlanId, setSelectedPlanId] = useState<string>(sub?.plan_id || "");
  const [planNote, setPlanNote] = useState("");

  // 4. Payment record + void state
  const [payAmount, setPayAmount] = useState(
    sub?.price_override_monthly !== null && sub?.price_override_monthly !== undefined
      ? String(sub.price_override_monthly)
      : detail.plan?.price_monthly !== null && detail.plan?.price_monthly !== undefined
        ? String(detail.plan.price_monthly)
        : ""
  );
  const [payMethod, setPayMethod] = useState<PaymentMethod>("bkash");
  const [payRef, setPayRef] = useState("");
  const [payDate, setPayDate] = useState(() => toDhakaDateString(new Date()));
  const [payDuration, setPayDuration] = useState<PaymentDurationPreset>("1m");
  const [payCustomStart, setPayCustomStart] = useState(() => toDhakaDateString(new Date()));
  const [payCustomEnd, setPayCustomEnd] = useState("");
  const [payPlanId, setPayPlanId] = useState<string>(sub?.plan_id || "");
  const [payNote, setPayNote] = useState("");
  const [voidingPaymentId, setVoidingPaymentId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");

  // 5. Overrides state
  const [studentLimitOverride, setStudentLimitOverride] = useState(
    sub?.student_limit_override !== null && sub?.student_limit_override !== undefined
      ? String(sub.student_limit_override)
      : ""
  );
  const [priceOverrideMonthly, setPriceOverrideMonthly] = useState(
    sub?.price_override_monthly !== null && sub?.price_override_monthly !== undefined
      ? String(sub.price_override_monthly)
      : ""
  );
  const [discountPercent, setDiscountPercent] = useState(
    sub?.discount_percent !== null && sub?.discount_percent !== undefined
      ? String(sub.discount_percent)
      : ""
  );
  const [discountNote, setDiscountNote] = useState(sub?.discount_note || "");
  const [expiryOverride, setExpiryOverride] = useState<"" | ExpiryBehavior>(
    sub?.expiry_behavior_override || ""
  );
  const [enforcementOff, setEnforcementOff] = useState(sub?.enforcement_override === "off");
  const [autoRenewNote, setAutoRenewNote] = useState(sub?.auto_renew_note || "");
  const [overrideNote, setOverrideNote] = useState("");

  // 6. Direct date/grace state
  const [dateTrialEnd, setDateTrialEnd] = useState(
    sub?.trial_ends_at ? toDhakaDateStringFrom(sub.trial_ends_at) : ""
  );
  const [datePeriodStart, setDatePeriodStart] = useState(
    sub?.current_period_start ? toDhakaDateStringFrom(sub.current_period_start) : ""
  );
  const [datePeriodEnd, setDatePeriodEnd] = useState(
    sub?.current_period_end ? toDhakaDateStringFrom(sub.current_period_end) : ""
  );
  const [dateGraceEnd, setDateGraceEnd] = useState(
    sub?.grace_ends_at ? toDhakaDateStringFrom(sub.grace_ends_at) : ""
  );
  const [dateNextBilling, setDateNextBilling] = useState(sub?.next_billing_date || "");
  const [dateBillingCycle, setDateBillingCycle] = useState<"" | BillingCycle>(
    sub?.billing_cycle || ""
  );
  const [datesNote, setDatesNote] = useState("");

  // 7. Admin note state
  const [adminNote, setAdminNote] = useState(sub?.admin_note || "");

  // 8. Manual reminder state (Spec §3.2 / Batch 29C)
  const [showReminderConfirm, setShowReminderConfirm] = useState(false);
  const [reminderNote, setReminderNote] = useState("");

  const runAction = (fn: () => Promise<{ success?: boolean; error?: string }>, okText: string) => {
    setFeedback(null);
    startTransition(async () => {
      try {
        const res = await fn();
        if (!res?.success) {
          setFeedback({ type: "error", text: res?.error || "কাজটি সম্পন্ন করা যায়নি।" });
          return;
        }
        setFeedback({ type: "success", text: okText });
        router.refresh();
      } catch (err: any) {
        setFeedback({ type: "error", text: err?.message || "অপ্রত্যাশিত ত্রুটি হয়েছে।" });
      }
    });
  };

  const handleConfirmStatus = () => {
    if (!pendingStatus) return;
    const next = pendingStatus;
    runAction(async () => {
      const res = await changeMadrasaSubscriptionStatusAction({
        madrasaId,
        nextStatus: next,
        note: statusNote.trim() || undefined,
        trialDays: next === "trial" ? Math.max(0, Math.trunc(Number(statusTrialDays) || 0)) : undefined,
      });
      if (res.success) {
        setPendingStatus(null);
        setStatusNote("");
      }
      return res;
    }, `সাবস্ক্রিপশন অবস্থা "${SUBSCRIPTION_STATUS_LABEL_BN[next]}" করা হয়েছে।`);
  };

  const handleExtendDays = (days: number) => {
    runAction(
      () =>
        extendMadrasaTrialAction({
          madrasaId,
          addDays: days,
          note: trialNote.trim() || undefined,
        }),
      `ট্রায়াল +${toBnNumber(days)} দিন বাড়ানো হয়েছে।`
    );
  };

  const handleExtendExactDate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trialExactDate.trim()) {
      setFeedback({ type: "error", text: "ট্রায়াল শেষের তারিখ নির্বাচন করুন।" });
      return;
    }
    runAction(
      () =>
        extendMadrasaTrialAction({
          madrasaId,
          exactEndDate: trialExactDate.trim(),
          note: trialNote.trim() || undefined,
        }),
      `ট্রায়াল শেষের তারিখ ${trialExactDate} নির্ধারণ করা হয়েছে।`
    );
  };

  const handlePlanSave = (e: React.FormEvent) => {
    e.preventDefault();
    runAction(
      () =>
        changeMadrasaSubscriptionPlanAction({
          madrasaId,
          planId: selectedPlanId || null,
          note: planNote.trim() || undefined,
        }),
      "প্যাকেজ সফলভাবে পরিবর্তন করা হয়েছে।"
    );
  };

  const handlePaymentSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt < 0 || payAmount.trim() === "") {
      setFeedback({ type: "error", text: "সঠিক টাকার পরিমাণ লিখুন।" });
      return;
    }
    runAction(async () => {
      const res = await recordSubscriptionPaymentAction({
        madrasaId,
        amount: amt,
        method: payMethod,
        transactionRef: payRef.trim() || null,
        paidAt: payDate || null,
        duration: payDuration,
        customStartDate: payDuration === "custom" ? payCustomStart : null,
        customEndDate: payDuration === "custom" ? payCustomEnd : null,
        planId: payPlanId || null,
        note: payNote.trim() || null,
      });
      if (res.success) {
        setPayRef("");
        setPayNote("");
      }
      return res;
    }, "পেমেন্ট নথিভুক্ত করে সাবস্ক্রিপশন পেইড (সক্রিয়) করা হয়েছে।");
  };

  const handleConfirmVoid = (paymentId: string) => {
    if (voidReason.trim().length < 3) {
      setFeedback({ type: "error", text: "বাতিলের কারণ কমপক্ষে ৩ অক্ষরের হতে হবে।" });
      return;
    }
    runAction(async () => {
      const res = await voidSubscriptionPaymentAction({
        madrasaId,
        paymentId,
        reason: voidReason.trim(),
      });
      if (res.success) {
        setVoidingPaymentId(null);
        setVoidReason("");
      }
      return res;
    }, "পেমেন্ট রেকর্ডটি বাতিল (Void) চিহ্নিত করা হয়েছে।");
  };

  const handleSaveOverrides = (e: React.FormEvent) => {
    e.preventDefault();
    const optInt = (v: string) => (v.trim() === "" ? null : Math.trunc(Number(v)));
    const optNum = (v: string) => (v.trim() === "" ? null : Number(v));

    runAction(
      () =>
        updateMadrasaSubscriptionOverridesAction({
          madrasaId,
          studentLimitOverride: optInt(studentLimitOverride),
          priceOverrideMonthly: optNum(priceOverrideMonthly),
          discountPercent: optNum(discountPercent),
          discountNote: discountNote.trim() || null,
          expiryBehaviorOverride: expiryOverride || null,
          enforcementOverride: enforcementOff ? "off" : null,
          autoRenewNote: autoRenewNote.trim() || null,
          note: overrideNote.trim() || null,
        }),
      "কাস্টম ওভাররাইড সফলভাবে সংরক্ষিত হয়েছে।"
    );
  };

  const handleSaveDates = (e: React.FormEvent) => {
    e.preventDefault();
    runAction(
      () =>
        updateMadrasaSubscriptionDatesAction({
          madrasaId,
          trialEndsDate: dateTrialEnd.trim() || null,
          currentPeriodStartDate: datePeriodStart.trim() || null,
          currentPeriodEndDate: datePeriodEnd.trim() || null,
          graceEndsDate: dateGraceEnd.trim() || null,
          nextBillingDate: dateNextBilling.trim() || null,
          billingCycle: dateBillingCycle || null,
          note: datesNote.trim() || null,
        }),
      "মেয়াদ ও গ্রেস তারিখ সফলভাবে হালনাগাদ করা হয়েছে।"
    );
  };

  const handleSaveAdminNote = (e: React.FormEvent) => {
    e.preventDefault();
    runAction(
      () =>
        updateMadrasaSubscriptionAdminNoteAction({
          madrasaId,
          adminNote: adminNote.trim() || null,
        }),
      "প্ল্যাটফর্ম অ্যাডমিন নোট সংরক্ষিত হয়েছে।"
    );
  };

  const handleSendReminderNow = () => {
    setFeedback(null);
    startTransition(async () => {
      try {
        const res = await sendSubscriptionReminderNowAction({
          madrasaId,
          note: reminderNote.trim() || undefined,
        });
        if (!res?.success) {
          setFeedback({ type: "error", text: res?.error || "রিমাইন্ডার পাঠানো যায়নি।" });
          return;
        }
        const channelsText =
          Array.isArray(res.deliveredChannels) && res.deliveredChannels.length > 0
            ? ` (${res.deliveredChannels.join(", ")})`
            : "";
        setShowReminderConfirm(false);
        setReminderNote("");
        setFeedback({
          type: "success",
          text: `রিমাইন্ডার পাঠানো হয়েছে — ${toBnNumber(res.deliveredCount ?? 0)}/${toBnNumber(res.totalAdmins ?? 0)} জন অ্যাডমিন${channelsText}।`,
        });
        router.refresh();
      } catch (err: any) {
        setFeedback({ type: "error", text: err?.message || "রিমাইন্ডার পাঠাতে ত্রুটি হয়েছে।" });
      }
    });
  };

  const tabs: Array<{ id: ActiveTab; label: string; icon: React.ReactNode }> = [
    { id: "control", label: "অবস্থা, ট্রায়াল ও প্যাকেজ", icon: <CreditCard className="h-3.5 w-3.5" /> },
    {
      id: "payment",
      label: `পেমেন্ট (${toBnNumber(detail.payments.length)})`,
      icon: <Receipt className="h-3.5 w-3.5" />,
    },
    { id: "overrides", label: "কাস্টম ওভাররাইড", icon: <Sliders className="h-3.5 w-3.5" /> },
    { id: "dates", label: "মেয়াদ ও গ্রেস তারিখ", icon: <Calendar className="h-3.5 w-3.5" /> },
    {
      id: "timeline",
      label: `টাইমলাইন (${toBnNumber(detail.events.length)})`,
      icon: <History className="h-3.5 w-3.5" />,
    },
  ];

  return (
    <section
      id="subscription-panel"
      className="rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      {/* Header Summary */}
      <div className="border-b border-slate-200 px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CreditCard className="h-4 w-4 text-emerald-700" />
              <h2 className="text-base font-semibold text-slate-900">
                সাবস্ক্রিপশন ও বিলিং নিয়ন্ত্রণ
              </h2>
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                {SUBSCRIPTION_PHASE_LABEL_BN[eff.phase]}
              </span>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                {SUBSCRIPTION_ACCESS_LABEL_BN[eff.access]}
              </span>
              {eff.enforcementBypassed && (
                <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2.5 py-0.5 text-xs font-semibold text-purple-800">
                  <ShieldOff className="h-3 w-3" />
                  এনফোর্সমেন্ট বাইপাস চালু
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600">
              প্যাকেজ: <strong>{detail.plan?.name_bn || (eff.grandfathered ? "আজীবন (Grandfathered)" : "কাস্টম")}</strong> ·
              ছাত্র: <strong>{toBnNumber(detail.studentCount)} / {eff.studentLimit !== null ? toBnNumber(eff.studentLimit) : "সীমাহীন"}</strong> ·
              মেয়াদ শেষ: <strong>{formatSubscriptionDateShortBn(eff.endsAt)}</strong>
              {eff.graceEndsAt ? ` · গ্রেস শেষ: ${formatSubscriptionDateShortBn(eff.graceEndsAt)}` : ""}
              {eff.daysLeft !== null
                ? eff.daysLeft >= 0
                  ? ` · বাকি ${toBnNumber(eff.daysLeft)} দিন`
                  : ` · ${toBnNumber(Math.abs(eff.daysLeft))} দিন অতিক্রান্ত`
                : ""}
            </p>
          </div>

          <button
            type="button"
            disabled={!detail.schemaReady || isPending}
            onClick={() => setShowReminderConfirm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
          >
            <BellRing className="h-3.5 w-3.5 text-amber-700" />
            রিমাইন্ডার এখনই পাঠান
          </button>
        </div>

        {showReminderConfirm && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 space-y-2.5">
            <p className="text-xs font-semibold text-amber-950">
              এই মাদরাসার সব অ্যাডমিনকে (মুহতামিম/অ্যাডমিন) এখনই সাবস্ক্রিপশন রিমাইন্ডার পাঠাতে চান?
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={reminderNote}
                onChange={(e) => setReminderNote(e.target.value)}
                placeholder="ঐচ্ছিক নোট (টাইমলাইনে সংরক্ষিত হবে)..."
                disabled={isPending}
                className="flex-1 min-w-[200px] rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="button"
                disabled={isPending}
                onClick={handleSendReminderNow}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
              >
                {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BellRing className="h-3.5 w-3.5" />}
                নিশ্চিত করে পাঠান
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={() => {
                  setShowReminderConfirm(false);
                  setReminderNote("");
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                বাতিল
              </button>
            </div>
          </div>
        )}

        {!detail.schemaReady && (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              সাবস্ক্রিপশন টেবিল এখনো মাইগ্রেট হয়নি — পরিবর্তন সংরক্ষণ করতে{" "}
              <code>supabase_followup172_subscription_migration.sql</code> রান করুন।
            </span>
          </div>
        )}

        {/* Sub-navigation tabs */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setActiveTab(t.id);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                activeTab === t.id
                  ? "bg-slate-900 text-white"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div className="border-b border-slate-100 px-5 py-3">
          <div
            role={feedback.type === "error" ? "alert" : "status"}
            className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold ${
              feedback.type === "success"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            <span className="flex items-center gap-2">
              {feedback.type === "success" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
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
        </div>
      )}

      {/* TAB 1: Status Change + Trial Extend + Plan Switch + Admin Note */}
      {activeTab === "control" && (
        <div className="space-y-6 p-5">
          {/* 1A. Quick Status Buttons with Confirm + Note */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
              অবস্থা পরিবর্তন (নিশ্চিতকরণ ও নোটসহ)
            </h3>
            <div className="flex flex-wrap gap-2">
              {SUBSCRIPTION_STATUS_VALUES.map((st) => {
                const isCurrent = (sub?.status || eff.status) === st;
                const isDanger = st === "suspended" || st === "unpaid";
                return (
                  <button
                    key={st}
                    type="button"
                    disabled={!detail.schemaReady || isPending}
                    onClick={() => {
                      setPendingStatus(st);
                      setStatusNote("");
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-50 ${
                      isCurrent
                        ? "border-emerald-600 bg-emerald-700 text-white"
                        : isDanger
                          ? "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100"
                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {SUBSCRIPTION_STATUS_LABEL_BN[st]}
                    {isCurrent ? " (বর্তমান)" : ""}
                  </button>
                );
              })}
            </div>

            {pendingStatus && (
              <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50/70 p-4">
                <p className="text-xs font-bold text-slate-900">
                  অবস্থা বদলে &ldquo;{SUBSCRIPTION_STATUS_LABEL_BN[pendingStatus]}&rdquo; করতে চান?
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {pendingStatus === "trial" && (
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                        ট্রায়াল মেয়াদ (দিন)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={statusTrialDays}
                        onChange={(e) => setStatusTrialDays(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                  )}
                  <div className={pendingStatus === "trial" ? "sm:col-span-2" : "sm:col-span-3"}>
                    <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                      কারণ / নোট (ঐচ্ছিক)
                    </label>
                    <input
                      type="text"
                      value={statusNote}
                      onChange={(e) => setStatusNote(e.target.value)}
                      placeholder="কেন অবস্থা পরিবর্তন করা হচ্ছে..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => setPendingStatus(null)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    বাতিল
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={handleConfirmStatus}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    নিশ্চিত পরিবর্তন করুন
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 1B. Trial Extension */}
          <div className="space-y-3 border-t border-slate-100 pt-5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
              <CalendarPlus className="h-3.5 w-3.5 text-sky-700" />
              ট্রায়াল বাড়ানো (+৭ / +১৪ / +৩০ দিন বা নির্দিষ্ট তারিখ)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {[7, 14, 30].map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={!detail.schemaReady || isPending}
                  onClick={() => handleExtendDays(d)}
                  className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-900 transition hover:bg-sky-100 disabled:opacity-50 cursor-pointer"
                >
                  +{toBnNumber(d)} দিন
                </button>
              ))}
            </div>
            <form
              onSubmit={handleExtendExactDate}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
            >
              <input
                type="date"
                value={trialExactDate}
                onChange={(e) => setTrialExactDate(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
              <input
                type="text"
                value={trialNote}
                onChange={(e) => setTrialNote(e.target.value)}
                placeholder="কারণ/নোট (ঐচ্ছিক)"
                disabled={!detail.schemaReady || isPending}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
              <button
                type="submit"
                disabled={!detail.schemaReady || isPending}
                className="rounded-lg bg-sky-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer"
              >
                নির্দিষ্ট তারিখ সেট করুন
              </button>
            </form>
          </div>

          {/* 1C. Plan Switcher */}
          <form onSubmit={handlePlanSave} className="space-y-3 border-t border-slate-100 pt-5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
              <Package className="h-3.5 w-3.5 text-emerald-700" />
              প্যাকেজ পরিবর্তন
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <select
                value={selectedPlanId}
                onChange={(e) => setSelectedPlanId(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              >
                <option value="">কাস্টম / কোনো প্যাকেজ নয়</option>
                {activePlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name_bn} ({p.student_limit !== null ? `${toBnNumber(p.student_limit)} ছাত্র` : "সীমাহীন"})
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={planNote}
                onChange={(e) => setPlanNote(e.target.value)}
                placeholder="প্যাকেজ পরিবর্তনের নোট (ঐচ্ছিক)"
                disabled={!detail.schemaReady || isPending}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
              <button
                type="submit"
                disabled={!detail.schemaReady || isPending}
                className="rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                প্যাকেজ হালনাগাদ করুন
              </button>
            </div>
          </form>

          {/* 1D. Platform-only Admin Note */}
          <form onSubmit={handleSaveAdminNote} className="space-y-2 border-t border-slate-100 pt-5">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-500">
              <StickyNote className="h-3.5 w-3.5 text-amber-600" />
              প্ল্যাটফর্ম অ্যাডমিন নোট (মাদরাসা দেখতে পাবে না)
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <textarea
                rows={2}
                value={adminNote}
                onChange={(e) => setAdminNote(e.target.value)}
                placeholder="অভ্যন্তরীণ যোগাযোগ, চুক্তি বা বিশেষ মন্তব্য..."
                disabled={!detail.schemaReady || isPending}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!detail.schemaReady || isPending}
                className="inline-flex h-fit items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                নোট সংরক্ষণ
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 2: Record Payment + Activate Paid + Payment History + Void */}
      {activeTab === "payment" && (
        <div className="space-y-6 p-5">
          <form
            onSubmit={handlePaymentSubmit}
            className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4"
          >
            <h3 className="text-sm font-bold text-slate-900">
              পেমেন্ট নথিভুক্ত করুন ও একসাথে পেইড (সক্রিয়) করুন
            </h3>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  টাকার পরিমাণ (৳) *
                </label>
                <input
                  type="number"
                  required
                  min={0}
                  step="0.01"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder="যেমন: 2000"
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  পেমেন্ট মাধ্যম *
                </label>
                <select
                  value={payMethod}
                  onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                >
                  {PAYMENT_METHOD_VALUES.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHOD_LABEL_BN[m]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  TrxID / ব্যাংক রেফারেন্স
                </label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="যেমন: BK98XYZ..."
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  পেমেন্টের তারিখ
                </label>
                <input
                  type="date"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  মেয়াদকাল *
                </label>
                <select
                  value={payDuration}
                  onChange={(e) => setPayDuration(e.target.value as PaymentDurationPreset)}
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                >
                  <option value="1m">১ মাস</option>
                  <option value="3m">৩ মাস</option>
                  <option value="6m">৬ মাস</option>
                  <option value="1y">১ বছর</option>
                  <option value="custom">কাস্টম তারিখ</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  প্যাকেজ
                </label>
                <select
                  value={payPlanId}
                  onChange={(e) => setPayPlanId(e.target.value)}
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                >
                  <option value="">বর্তমান / কাস্টম</option>
                  {activePlans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name_bn}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  মন্তব্য (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  placeholder="পেমেন্ট সংক্রান্ত নোট..."
                  disabled={!detail.schemaReady || isPending}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                />
              </div>
            </div>

            {payDuration === "custom" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    মেয়াদ শুরু *
                  </label>
                  <input
                    type="date"
                    required
                    value={payCustomStart}
                    onChange={(e) => setPayCustomStart(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    মেয়াদ শেষ *
                  </label>
                  <input
                    type="date"
                    required
                    value={payCustomEnd}
                    onChange={(e) => setPayCustomEnd(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!detail.schemaReady || isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
              >
                {isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Receipt className="h-3.5 w-3.5" />
                )}
                পেমেন্ট সংরক্ষণ ও পেইড করুন
              </button>
            </div>
          </form>

          {/* Payment History Table */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
              আগের পেমেন্টের তালিকা
            </h3>
            {detail.payments.length === 0 ? (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                এখনো কোনো সাবস্ক্রিপশন পেমেন্ট নথিভুক্ত হয়নি।
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 font-semibold text-slate-600">
                    <tr>
                      <th className="px-3 py-2.5">রসিদ</th>
                      <th className="px-3 py-2.5">পরিমাণ ও মাধ্যম</th>
                      <th className="px-3 py-2.5">মেয়াদ</th>
                      <th className="px-3 py-2.5">তারিখ ও নথিভুক্তকারী</th>
                      <th className="px-3 py-2.5 text-right">অবস্থা / Void</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detail.payments.map((p) => (
                      <tr key={p.id} className={p.is_void ? "bg-rose-50/40 text-slate-400" : ""}>
                        <td className="px-3 py-2.5 font-mono font-bold text-slate-800">
                          <span className={p.is_void ? "line-through text-slate-400" : ""}>
                            {p.receipt_no}
                          </span>
                          {p.transaction_ref && (
                            <p className="text-[10px] font-normal text-slate-500">
                              Ref: {p.transaction_ref}
                            </p>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <p className={`font-bold ${p.is_void ? "line-through" : "text-emerald-800"}`}>
                            ৳{p.amount.toLocaleString("bn-BD")}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            {PAYMENT_METHOD_LABEL_BN[p.method]}
                          </p>
                        </td>
                        <td className="px-3 py-2.5 text-slate-700">
                          {formatSubscriptionDateShortBn(p.period_start)} →{" "}
                          {formatSubscriptionDateShortBn(p.period_end)}
                          {p.note && (
                            <p className="text-[10px] text-slate-500">{p.note}</p>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          <p>{formatSubscriptionDateTimeBn(p.paid_at)}</p>
                          {p.recorded_by_email && (
                            <p className="text-[10px] text-slate-500">{p.recorded_by_email}</p>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {p.is_void ? (
                            <div className="inline-flex flex-col items-end">
                              <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                                বাতিল (Void)
                              </span>
                              {p.void_reason && (
                                <span className="mt-0.5 text-[10px] text-rose-700">
                                  {p.void_reason}
                                </span>
                              )}
                            </div>
                          ) : voidingPaymentId === p.id ? (
                            <div className="flex flex-col items-end gap-1.5">
                              <input
                                type="text"
                                value={voidReason}
                                onChange={(e) => setVoidReason(e.target.value)}
                                placeholder="বাতিলের কারণ লিখুন..."
                                className="w-48 rounded border border-rose-300 px-2 py-1 text-[11px] text-slate-900"
                              />
                              <div className="flex gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setVoidingPaymentId(null);
                                    setVoidReason("");
                                  }}
                                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-700 cursor-pointer"
                                >
                                  না
                                </button>
                                <button
                                  type="button"
                                  disabled={isPending}
                                  onClick={() => handleConfirmVoid(p.id)}
                                  className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white cursor-pointer"
                                >
                                  নিশ্চিত Void
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isPending}
                              onClick={() => {
                                setVoidingPaymentId(p.id);
                                setVoidReason("");
                              }}
                              className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                            >
                              <Ban className="h-3 w-3" />
                              Void
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Custom Overrides */}
      {activeTab === "overrides" && (
        <form onSubmit={handleSaveOverrides} className="space-y-4 p-5">
          <p className="text-xs text-slate-600">
            কোনো ঘর খালি রাখলে প্যাকেজ বা গ্লোবাল ডিফল্ট প্রযোজ্য হবে। যেকোনো ওভাররাইড আলাদা করে বসানো বা তুলে নেওয়া যায়।
          </p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ছাত্র সীমা ওভাররাইড
              </label>
              <input
                type="number"
                min={0}
                value={studentLimitOverride}
                onChange={(e) => setStudentLimitOverride(e.target.value)}
                placeholder="প্যাকেজ ডিফল্ট"
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                বিশেষ মাসিক দাম (৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={priceOverrideMonthly}
                onChange={(e) => setPriceOverrideMonthly(e.target.value)}
                placeholder="প্যাকেজ ডিফল্ট"
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ছাড় (Discount %)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step="0.01"
                value={discountPercent}
                onChange={(e) => setDiscountPercent(e.target.value)}
                placeholder="0 – 100"
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ছাড়ের কারণ
              </label>
              <input
                type="text"
                value={discountNote}
                onChange={(e) => setDiscountNote(e.target.value)}
                placeholder="যেমন: এতিমখানা / বিশেষ ছাড়"
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                মেয়াদোত্তীর্ণ আচরণ ওভাররাইড
              </label>
              <select
                value={expiryOverride}
                onChange={(e) => setExpiryOverride(e.target.value as "" | ExpiryBehavior)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              >
                <option value="">প্যাকেজ / গ্লোবাল ডিফল্ট</option>
                {EXPIRY_BEHAVIOR_VALUES.map((v) => (
                  <option key={v} value={v}>
                    {EXPIRY_BEHAVIOR_LABEL_BN[v]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                অটো-রিনিউ / বিলিং নোট
              </label>
              <input
                type="text"
                value={autoRenewNote}
                onChange={(e) => setAutoRenewNote(e.target.value)}
                placeholder="ম্যানুয়াল বিলিং মন্তব্য..."
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="rounded-xl border border-purple-200 bg-purple-50/50 p-3.5">
            <label className="inline-flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={enforcementOff}
                onChange={(e) => setEnforcementOff(e.target.checked)}
                disabled={!detail.schemaReady || isPending}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-purple-700"
              />
              <span className="text-xs text-slate-800">
                <strong>এই মাদরাসার জন্য এনফোর্সমেন্ট সম্পূর্ণ বন্ধ রাখুন (enforcement_override = off)</strong>
                <span className="block text-[11px] text-slate-600">
                  চালু রাখলে মেয়াদ শেষ হলেও এই মাদরাসা কখনো read-only/blocked হবে না এবং কোনো ব্যানার দেখবে না।
                </span>
              </span>
            </label>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              পরিবর্তনের কারণ / নোট (ঐচ্ছিক)
            </label>
            <input
              type="text"
              value={overrideNote}
              onChange={(e) => setOverrideNote(e.target.value)}
              placeholder="কেন ওভাররাইড বসানো বা তোলা হচ্ছে..."
              disabled={!detail.schemaReady || isPending}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!detail.schemaReady || isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              ওভাররাইড সংরক্ষণ করুন
            </button>
          </div>
        </form>
      )}

      {/* TAB 4: Direct Dates & Grace Adjustment */}
      {activeTab === "dates" && (
        <form onSubmit={handleSaveDates} className="space-y-4 p-5">
          <p className="text-xs text-slate-600">
            সব তারিখ Asia/Dhaka দিন অনুযায়ী হিসাব হয় (মেয়াদ শেষের দিনটা রাত ১২টা পর্যন্ত পূর্ণ অ্যাক্সেস থাকে)।
          </p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ট্রায়াল শেষের তারিখ
              </label>
              <input
                type="date"
                value={dateTrialEnd}
                onChange={(e) => setDateTrialEnd(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                পেইড মেয়াদ শুরু
              </label>
              <input
                type="date"
                value={datePeriodStart}
                onChange={(e) => setDatePeriodStart(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                পেইড মেয়াদ শেষ
              </label>
              <input
                type="date"
                value={datePeriodEnd}
                onChange={(e) => setDatePeriodEnd(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                গ্রেস শেষের তারিখ (সরাসরি পরিবর্তন)
              </label>
              <input
                type="date"
                value={dateGraceEnd}
                onChange={(e) => setDateGraceEnd(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                পরবর্তী বিলিং তারিখ
              </label>
              <input
                type="date"
                value={dateNextBilling}
                onChange={(e) => setDateNextBilling(e.target.value)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                বিলিং সাইকেল
              </label>
              <select
                value={dateBillingCycle}
                onChange={(e) => setDateBillingCycle(e.target.value as "" | BillingCycle)}
                disabled={!detail.schemaReady || isPending}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
              >
                <option value="">নির্ধারিত নয়</option>
                {BILLING_CYCLE_VALUES.map((c) => (
                  <option key={c} value={c}>
                    {BILLING_CYCLE_LABEL_BN[c]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              কারণ / নোট (ঐচ্ছিক)
            </label>
            <input
              type="text"
              value={datesNote}
              onChange={(e) => setDatesNote(e.target.value)}
              placeholder="মেয়াদ বা গ্রেস পরিবর্তনের কারণ..."
              disabled={!detail.schemaReady || isPending}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!detail.schemaReady || isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              তারিখ সংরক্ষণ করুন
            </button>
          </div>
        </form>
      )}

      {/* TAB 5: Subscription Timeline (`subscription_events`) */}
      {activeTab === "timeline" && (
        <div className="p-5">
          {detail.events.length === 0 ? (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
              এখনো কোনো সাবস্ক্রিপশন ইভেন্ট রেকর্ড হয়নি।
            </p>
          ) : (
            <ol className="space-y-3">
              {detail.events.map((ev) => (
                <li
                  key={ev.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      {SUBSCRIPTION_EVENT_LABEL_BN[ev.event_type] || ev.event_type}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                      <Clock className="h-3 w-3" />
                      {formatSubscriptionDateTimeBn(ev.created_at)}
                    </span>
                  </div>
                  {ev.note && <p className="mt-1 text-slate-700">{ev.note}</p>}
                  {ev.actor_email && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      অপারেটর: <span className="font-mono">{ev.actor_email}</span>
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
