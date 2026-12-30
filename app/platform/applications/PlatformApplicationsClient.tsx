"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Globe,
  Loader2,
  Mail,
  MapPin,
  Phone,
  ShieldCheck,
  User,
  XCircle,
} from "lucide-react";
import {
  SIGNUP_APPLICATION_STATUS_LABEL_BN,
  type SignupApplicationRecord,
  type SignupApplicationStatus,
} from "@/lib/signup-applications";
import { normalizeWebsiteSlug } from "@/lib/public-website";
import {
  approveSignupApplicationAction,
  checkPlatformApplicationSlugAction,
  rejectSignupApplicationAction,
  type ApproveSignupApplicationActionResult,
} from "@/app/actions/platform-applications";
import {
  SUBSCRIPTION_STATUS_LABEL_BN,
  toBnNumber,
  type SubscriptionPlanRecord,
} from "@/lib/subscription";

type InitialSubscriptionStatus = "trial" | "free" | "lifetime" | "paid";

const INITIAL_SUBSCRIPTION_STATUSES: InitialSubscriptionStatus[] = [
  "trial",
  "free",
  "lifetime",
  "paid",
];

interface PlatformApplicationsClientProps {
  applications: SignupApplicationRecord[];
  counts: { all: number; pending: number; approved: number; rejected: number };
  baseDomain: string | null;
  activeStatus: SignupApplicationStatus | "all";
  plans?: SubscriptionPlanRecord[];
  defaultTrialDays?: number;
}

function formatDateBn(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("bn-BD", {
      timeZone: "Asia/Dhaka",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

function statusBadgeClass(status: SignupApplicationStatus): string {
  if (status === "pending") {
    return "inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800";
  }
  if (status === "approved") {
    return "inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800";
  }
  return "inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-semibold text-slate-700";
}

export default function PlatformApplicationsClient({
  applications,
  counts,
  baseDomain,
  activeStatus,
  plans = [],
  defaultTrialDays = 30,
}: PlatformApplicationsClientProps) {
  const router = useRouter();
  const defaultPlan =
    plans.find((p) => p.is_default_trial) || plans[0] || null;
  const initialPlanId = defaultPlan?.id || "";
  const initialTrialDays = String(defaultPlan?.trial_days ?? defaultTrialDays);

  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);

  // Inline approve form state
  const [slugOverride, setSlugOverride] = useState("");
  const [prefixOverride, setPrefixOverride] = useState("");
  const [customPassword, setCustomPassword] = useState("");
  const [subscriptionStatus, setSubscriptionStatus] =
    useState<InitialSubscriptionStatus>("trial");
  const [subscriptionPlanId, setSubscriptionPlanId] = useState(initialPlanId);
  const [trialDays, setTrialDays] = useState(initialTrialDays);
  const [slugCheckState, setSlugCheckState] = useState<
    | { status: "idle" }
    | { status: "checking" }
    | { status: "available"; normalized: string }
    | { status: "conflict"; message: string; suggestions?: string[] }
  >({ status: "idle" });
  const slugSeqRef = useRef(0);

  // Inline reject form state
  const [rejectReason, setRejectReason] = useState("");

  // Action feedback
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [approvedBanner, setApprovedBanner] =
    useState<ApproveSignupApplicationActionResult | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const openApprovePanel = (app: SignupApplicationRecord) => {
    setRejectingId(null);
    setActionError(null);
    setApprovingId(app.id);
    setSlugOverride(app.proposed_slug);
    setPrefixOverride(app.prefix || "");
    setCustomPassword("");
    setSubscriptionStatus("trial");
    setSubscriptionPlanId(initialPlanId);
    setTrialDays(initialTrialDays);
    if (app.slug_available === false) {
      setSlugCheckState({
        status: "conflict",
        message:
          app.slug_conflict_reason ||
          "এই স্লাগটি এখন আর ব্যবহারযোগ্য নয় — অন্য একটি স্লাগ বেছে নিন।",
      });
    } else {
      setSlugCheckState({ status: "available", normalized: app.proposed_slug });
    }
  };

  const handlePlanChange = (nextPlanId: string) => {
    setSubscriptionPlanId(nextPlanId);
    const matched = plans.find((p) => p.id === nextPlanId);
    if (matched) {
      setTrialDays(String(matched.trial_days ?? defaultTrialDays));
    }
  };

  const openRejectPanel = (app: SignupApplicationRecord) => {
    setApprovingId(null);
    setActionError(null);
    setRejectingId(app.id);
    setRejectReason("");
  };

  // Debounced live slug re-check when editing slug in approve panel
  useEffect(() => {
    if (!approvingId) return;
    const clean = normalizeWebsiteSlug(slugOverride);
    if (!clean) {
      setSlugCheckState({
        status: "conflict",
        message: "স্লাগ খালি রাখা যাবে না।",
      });
      return;
    }

    const seq = ++slugSeqRef.current;
    setSlugCheckState({ status: "checking" });
    const timer = setTimeout(async () => {
      try {
        const res = await checkPlatformApplicationSlugAction(clean);
        if (seq !== slugSeqRef.current) return;
        if (res.available) {
          setSlugCheckState({ status: "available", normalized: res.normalized });
        } else {
          setSlugCheckState({
            status: "conflict",
            message: res.error || "এই স্লাগটি ব্যবহারযোগ্য নয়।",
            suggestions: res.suggestions,
          });
        }
      } catch {
        if (seq !== slugSeqRef.current) return;
        setSlugCheckState({ status: "idle" });
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [approvingId, slugOverride]);

  const handleConfirmApprove = async (applicationId: string) => {
    const parsedTrialDays = Number.parseInt(trialDays, 10);
    if (
      subscriptionStatus === "trial" &&
      (!Number.isFinite(parsedTrialDays) || parsedTrialDays < 1 || parsedTrialDays > 3650)
    ) {
      setActionError("ট্রায়াল দিন ১ থেকে ৩৬৫০-এর মধ্যে হতে হবে।");
      return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      const res = await approveSignupApplicationAction({
        applicationId,
        slugOverride: normalizeWebsiteSlug(slugOverride),
        prefixOverride: prefixOverride.trim() || undefined,
        initialPassword: customPassword.trim() || undefined,
        subscriptionPlanId: subscriptionPlanId || null,
        subscriptionStatus,
        trialDays: subscriptionStatus === "trial" ? parsedTrialDays : null,
      });

      if (!res.success) {
        setActionError(res.error || "আবেদন অনুমোদন করা যায়নি।");
        return;
      }

      setApprovedBanner(res);
      setApprovingId(null);
      router.refresh();
    } catch (err: any) {
      setActionError(err?.message || "আবেদন অনুমোদনে ত্রুটি হয়েছে।");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmReject = async (applicationId: string) => {
    const cleanReason = rejectReason.trim();
    if (cleanReason.length < 3) {
      setActionError("প্রত্যাখ্যানের কারণ স্পষ্টভাবে লিখুন।");
      return;
    }
    setSubmitting(true);
    setActionError(null);
    try {
      const res = await rejectSignupApplicationAction({
        applicationId,
        reason: cleanReason,
      });
      if (!res.success) {
        setActionError(res.error || "আবেদন প্রত্যাখ্যান করা যায়নি।");
        return;
      }
      setRejectingId(null);
      setRejectReason("");
      router.refresh();
    } catch (err: any) {
      setActionError(err?.message || "আবেদন প্রত্যাখ্যানে ত্রুটি হয়েছে।");
    } finally {
      setSubmitting(false);
    }
  };

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // clipboard unavailable
    }
  };

  const tabs: Array<{
    key: SignupApplicationStatus | "all";
    label: string;
    count: number;
  }> = [
    { key: "pending", label: "অপেক্ষমাণ", count: counts.pending },
    { key: "approved", label: "অনুমোদিত", count: counts.approved },
    { key: "rejected", label: "প্রত্যাখ্যাত", count: counts.rejected },
    { key: "all", label: "সব", count: counts.all },
  ];

  const formatSlugPreview = (slug: string) =>
    baseDomain ? `${slug}.${baseDomain}` : `/s/${slug}`;

  return (
    <div className="space-y-6">
      {/* One-time approval result banner with credentials */}
      {approvedBanner && approvedBanner.success && (
        <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50 p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 text-emerald-900">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" />
              <div>
                <h2 className="text-base font-bold">
                  আবেদন অনুমোদিত হয়েছে — নতুন মাদরাসা তৈরি সম্পন্ন
                </h2>
                <p className="text-xs text-emerald-800">
                  {approvedBanner.madrasaName}
                  {approvedBanner.prefix ? ` (প্রিফিক্স: ${approvedBanner.prefix})` : ""}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setApprovedBanner(null)}
              className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 cursor-pointer"
            >
              বন্ধ করুন
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-emerald-200 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">
                মাদরাসার সাবডোমেইন ঠিকানা
              </p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="truncate text-xs font-bold text-emerald-800">
                  {approvedBanner.subdomainUrl ||
                    (approvedBanner.slug ? `/s/${approvedBanner.slug}` : "—")}
                </code>
                {(approvedBanner.subdomainUrl || approvedBanner.slug) && (
                  <button
                    type="button"
                    onClick={() =>
                      void copyValue(
                        "url",
                        approvedBanner.subdomainUrl || `/s/${approvedBanner.slug}`
                      )
                    }
                    className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    title="কপি করুন"
                  >
                    {copiedField === "url" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">
                অ্যাডমিন লগইন ইমেইল
              </p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="truncate text-xs font-bold text-slate-900">
                  {approvedBanner.adminEmail}
                </code>
                {approvedBanner.adminEmail && (
                  <button
                    type="button"
                    onClick={() => void copyValue("email", approvedBanner.adminEmail!)}
                    className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    title="কপি করুন"
                  >
                    {copiedField === "email" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-white p-3">
              <p className="text-[11px] font-semibold text-slate-500">
                একবারের অস্থায়ী পাসওয়ার্ড
              </p>
              <div className="mt-1 flex items-center justify-between gap-2">
                <code className="truncate text-xs font-bold text-rose-700">
                  {approvedBanner.initialPassword}
                </code>
                {approvedBanner.initialPassword && (
                  <button
                    type="button"
                    onClick={() =>
                      void copyValue("password", approvedBanner.initialPassword!)
                    }
                    className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    title="কপি করুন"
                  >
                    {copiedField === "password" ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <p>
              <strong>গুরুত্বপূর্ণ:</strong> প্ল্যাটফর্ম থেকে স্বয়ংক্রিয় ইমেইল পাঠানো এখনো চালু
              নয় এবং এই অস্থায়ী পাসওয়ার্ডটি আর পরে দেখানো হবে না। অনুগ্রহ করে উপরের
              সাবডোমেইন ঠিকানা, অ্যাডমিন ইমেইল ও অস্থায়ী পাসওয়ার্ড কপি করে মাদরাসার
              অ্যাডমিনের কাছে নিরাপদে পৌঁছে দিন।
            </p>
          </div>
        </div>
      )}

      {/* Status filter tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => {
          const active = activeStatus === t.key;
          const href =
            t.key === "pending"
              ? "/platform/applications"
              : `/platform/applications?status=${t.key}`;
          return (
            <Link
              key={t.key}
              href={href}
              className={
                active
                  ? "inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white"
                  : t.key === "pending" && t.count > 0
                    ? "inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    : "inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              }
            >
              {t.label}
              <span
                className={
                  active
                    ? "rounded-full bg-white/20 px-1.5 py-0.5 text-[11px]"
                    : "rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600"
                }
              >
                {t.count.toLocaleString("bn-BD")}
              </span>
            </Link>
          );
        })}
      </div>

      {/* Applications list */}
      {applications.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center shadow-sm">
          <Clock className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-3 text-sm font-medium text-slate-600">
            এই তালিকায় কোনো আবেদন নেই।
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {applications.map((app) => {
            const isApproving = approvingId === app.id;
            const isRejecting = rejectingId === app.id;

            return (
              <article
                key={app.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="text-lg font-bold text-slate-900">
                        {app.madrasa_name}
                      </h2>
                      <span className={statusBadgeClass(app.status)}>
                        {SIGNUP_APPLICATION_STATUS_LABEL_BN[app.status]}
                      </span>
                      {app.prefix && (
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                          প্রিফিক্স: {app.prefix}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1 font-mono font-semibold text-emerald-800">
                        <Globe className="h-3.5 w-3.5 text-emerald-600" />
                        {formatSlugPreview(app.approved_slug || app.proposed_slug)}
                      </span>

                      {app.status === "pending" && (
                        app.slug_available === false ? (
                          <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-2 py-0.5 font-semibold text-rose-700">
                            <AlertTriangle className="h-3 w-3" />
                            {app.slug_conflict_reason || "স্লাগ দ্বন্দ্ব"}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" />
                            স্লাগ ফাঁকা আছে
                          </span>
                        )
                      )}

                      <span className="text-slate-400">
                        আবেদন: {formatDateBn(app.created_at)}
                      </span>
                    </div>
                  </div>

                  {app.status === "pending" && !isApproving && !isRejecting && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openApprovePanel(app)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-emerald-800 cursor-pointer"
                      >
                        <ShieldCheck className="h-4 w-4" />
                        অনুমোদন করুন
                      </button>
                      <button
                        type="button"
                        onClick={() => openRejectPanel(app)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 cursor-pointer"
                      >
                        <XCircle className="h-4 w-4" />
                        প্রত্যাখ্যান করুন
                      </button>
                    </div>
                  )}

                  {app.status === "approved" && app.approved_madrasa_id && (
                    <Link
                      href={`/platform/madrasas/${app.approved_madrasa_id}`}
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      মাদরাসার বিবরণ দেখুন
                    </Link>
                  )}
                </div>

                {/* Applicant details grid */}
                <div className="mt-4 grid grid-cols-1 gap-2.5 rounded-xl bg-slate-50 p-3.5 text-xs text-slate-700 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="flex items-start gap-2">
                    <User className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-500">অ্যাডমিন / যোগাযোগকারী</p>
                      <p className="font-semibold text-slate-900 truncate">{app.admin_name}</p>
                      <p className="font-mono text-[11px] text-slate-600 truncate">
                        {app.admin_email}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2">
                    <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-500">প্রতিষ্ঠানের ইমেইল</p>
                      <p className="font-mono text-slate-800 truncate">{app.contact_email}</p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2">
                    <Phone className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-500">ফোন নম্বর</p>
                      <p className="text-slate-800">{app.contact_phone || "—"}</p>
                    </div>
                  </div>

                  <div className="flex items-start gap-2">
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-500">ঠিকানা</p>
                      <p className="text-slate-800">{app.address || "—"}</p>
                    </div>
                  </div>
                </div>

                {/* Review audit metadata for approved / rejected */}
                {app.status !== "pending" && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span>
                      পর্যালোচনাকারী: {app.reviewed_by_email || "প্ল্যাটফর্ম অ্যাডমিন"} ·{" "}
                      {formatDateBn(app.reviewed_at)}
                    </span>
                    {app.status === "rejected" && app.rejection_reason && (
                      <span className="rounded-lg bg-rose-50 px-2.5 py-1 font-medium text-rose-800">
                        কারণ: {app.rejection_reason}
                      </span>
                    )}
                  </div>
                )}

                {/* Inline Approval Panel */}
                {isApproving && (
                  <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                    <p className="text-xs font-bold text-emerald-950">
                      অনুমোদনের আগে চূড়ান্ত স্লাগ ও সেটআপ নিশ্চিত করুন
                    </p>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-1">
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          চূড়ান্ত ওয়েবসাইট স্লাগ *
                        </label>
                        <div className="flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-600/20">
                          <input
                            type="text"
                            value={slugOverride}
                            onChange={(e) =>
                              setSlugOverride(e.target.value.toLowerCase())
                            }
                            className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:outline-none"
                            placeholder="jamia-dhaka"
                          />
                          {baseDomain && (
                            <span className="border-l border-slate-200 bg-slate-50 px-2 py-1.5 font-mono text-[11px] text-slate-500">
                              .{baseDomain}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-[11px]">
                          {slugCheckState.status === "checking" && (
                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              যাচাই করা হচ্ছে...
                            </span>
                          )}
                          {slugCheckState.status === "available" && (
                            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              {formatSlugPreview(slugCheckState.normalized)} ব্যবহারযোগ্য
                            </span>
                          )}
                          {slugCheckState.status === "conflict" && (
                            <div className="space-y-1 text-rose-700">
                              <span className="inline-flex items-center gap-1 font-semibold">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                {slugCheckState.message}
                              </span>
                              {slugCheckState.suggestions &&
                                slugCheckState.suggestions.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                    <span className="text-[10px] text-slate-600">
                                      বিকল্প:
                                    </span>
                                    {slugCheckState.suggestions.map((alt) => (
                                      <button
                                        key={alt}
                                        type="button"
                                        onClick={() => setSlugOverride(alt)}
                                        className="rounded border border-emerald-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800 hover:bg-emerald-50 cursor-pointer"
                                      >
                                        {alt}
                                      </button>
                                    ))}
                                  </div>
                                )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          প্রিফিক্স কোড (ঐচ্ছিক)
                        </label>
                        <input
                          type="text"
                          value={prefixOverride}
                          onChange={(e) =>
                            setPrefixOverride(
                              e.target.value
                                .toUpperCase()
                                .replace(/[^A-Z0-9]/g, "")
                                .slice(0, 4)
                            )
                          }
                          placeholder="খালি থাকলে স্বয়ংক্রিয়"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          অস্থায়ী পাসওয়ার্ড (ঐচ্ছিক)
                        </label>
                        <input
                          type="text"
                          value={customPassword}
                          onChange={(e) => setCustomPassword(e.target.value)}
                          placeholder="খালি থাকলে নিরাপদ পাসওয়ার্ড তৈরি হবে"
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 border-t border-emerald-200/70 pt-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          শুরুর সাবস্ক্রিপশন অবস্থা
                        </label>
                        <select
                          value={subscriptionStatus}
                          onChange={(e) =>
                            setSubscriptionStatus(
                              e.target.value as InitialSubscriptionStatus
                            )
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                        >
                          {INITIAL_SUBSCRIPTION_STATUSES.map((st) => (
                            <option key={st} value={st}>
                              {SUBSCRIPTION_STATUS_LABEL_BN[st]}
                              {st === "trial" ? " (ডিফল্ট)" : ""}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">
                          সাবস্ক্রিপশন প্যাকেজ
                        </label>
                        <select
                          value={subscriptionPlanId}
                          onChange={(e) => handlePlanChange(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                        >
                          {plans.length === 0 ? (
                            <option value="">ডিফল্ট ট্রায়াল প্যাকেজ</option>
                          ) : (
                            plans.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name_bn}
                                {p.student_limit !== null
                                  ? ` (${toBnNumber(p.student_limit)} ছাত্র)`
                                  : " (সীমাহীন)"}
                                {p.is_default_trial ? " ★" : ""}
                              </option>
                            ))
                          )}
                        </select>
                      </div>

                      {subscriptionStatus === "trial" ? (
                        <div>
                          <label className="mb-1 block text-xs font-semibold text-slate-700">
                            ট্রায়াল দিন
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={3650}
                            value={trialDays}
                            onChange={(e) => setTrialDays(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
                          />
                        </div>
                      ) : (
                        <div className="flex items-end pb-1.5 text-[11px] text-slate-600">
                          {subscriptionStatus === "free" ||
                          subscriptionStatus === "lifetime"
                            ? "মেয়াদহীন পূর্ণ প্রবেশাধিকার পাবে।"
                            : "অনুমোদনের পর মাদরাসা পাতা থেকে পেমেন্ট যোগ করুন।"}
                        </div>
                      )}
                    </div>

                    {actionError && (
                      <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                        {actionError}
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setApprovingId(null);
                          setActionError(null);
                        }}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        বাতিল
                      </button>
                      <button
                        type="button"
                        disabled={
                          submitting ||
                          slugCheckState.status === "checking" ||
                          slugCheckState.status === "conflict"
                        }
                        onClick={() => void handleConfirmApprove(app.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-1.5 text-xs font-bold text-white transition hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                      >
                        {submitting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        নিশ্চিত অনুমোদন ও মাদরাসা তৈরি করুন
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Rejection Panel */}
                {isRejecting && (
                  <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50/50 p-4 space-y-3">
                    <label className="block text-xs font-bold text-rose-950">
                      প্রত্যাখ্যানের কারণ (আবশ্যক) *
                    </label>
                    <textarea
                      rows={2}
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="যেমন: অসম্পূর্ণ তথ্য / ভুয়া আবেদন / ডুপ্লিকেট প্রতিষ্ঠান..."
                      className="w-full rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-rose-500 focus:outline-none"
                    />
                    {actionError && (
                      <div className="rounded-lg border border-rose-200 bg-rose-100 px-3 py-2 text-xs font-semibold text-rose-900">
                        {actionError}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setRejectingId(null);
                          setActionError(null);
                        }}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        বাতিল
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleConfirmReject(app.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-bold text-white transition hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                      >
                        {submitting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        প্রত্যাখ্যান নিশ্চিত করুন
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
