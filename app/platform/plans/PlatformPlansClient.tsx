"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Layers,
  Loader2,
  Package,
  Plus,
  Power,
  Save,
  Star,
  X,
} from "lucide-react";
import { MODULE_REGISTRY } from "@/lib/module-access";
import {
  EXPIRY_BEHAVIOR_LABEL_BN,
  EXPIRY_BEHAVIOR_VALUES,
  normalizePlanSlug,
  toBnNumber,
  type ExpiryBehavior,
  type SubscriptionPlanRecord,
} from "@/lib/subscription";
import {
  createSubscriptionPlanAction,
  toggleSubscriptionPlanActiveAction,
  updateSubscriptionPlanAction,
} from "@/app/actions/platform-subscriptions";

interface PlanFormState {
  slug: string;
  name_bn: string;
  name_en: string;
  description_bn: string;
  student_limit: string;
  teacher_limit: string;
  branch_limit: string;
  allModulesEnabled: boolean;
  allowedModules: string[];
  price_monthly: string;
  price_yearly: string;
  trial_days: string;
  grace_days: string;
  expiry_behavior: "" | ExpiryBehavior;
  is_active: boolean;
  is_default_trial: boolean;
  sort_order: string;
}

function emptyFormState(nextSort: number): PlanFormState {
  return {
    slug: "",
    name_bn: "",
    name_en: "",
    description_bn: "",
    student_limit: "",
    teacher_limit: "",
    branch_limit: "",
    allModulesEnabled: true,
    allowedModules: MODULE_REGISTRY.map((m) => m.id),
    price_monthly: "",
    price_yearly: "",
    trial_days: "",
    grace_days: "",
    expiry_behavior: "",
    is_active: true,
    is_default_trial: false,
    sort_order: String(nextSort),
  };
}

function planToFormState(plan: SubscriptionPlanRecord): PlanFormState {
  return {
    slug: plan.slug,
    name_bn: plan.name_bn,
    name_en: plan.name_en,
    description_bn: plan.description_bn || "",
    student_limit: plan.student_limit !== null ? String(plan.student_limit) : "",
    teacher_limit: plan.teacher_limit !== null ? String(plan.teacher_limit) : "",
    branch_limit: plan.branch_limit !== null ? String(plan.branch_limit) : "",
    allModulesEnabled: plan.allowed_modules === null,
    allowedModules:
      plan.allowed_modules !== null
        ? [...plan.allowed_modules]
        : MODULE_REGISTRY.map((m) => m.id),
    price_monthly: plan.price_monthly !== null ? String(plan.price_monthly) : "",
    price_yearly: plan.price_yearly !== null ? String(plan.price_yearly) : "",
    trial_days: plan.trial_days !== null ? String(plan.trial_days) : "",
    grace_days: plan.grace_days !== null ? String(plan.grace_days) : "",
    expiry_behavior: plan.expiry_behavior || "",
    is_active: plan.is_active,
    is_default_trial: plan.is_default_trial,
    sort_order: String(plan.sort_order),
  };
}

function parseOptionalInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

function parseOptionalNum(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

export default function PlatformPlansClient({
  plans,
  subscriberCountsByPlanId,
  schemaReady,
}: {
  plans: SubscriptionPlanRecord[];
  subscriberCountsByPlanId: Record<string, number>;
  schemaReady: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [mode, setMode] = useState<"idle" | "create" | "edit">("idle");
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [form, setForm] = useState<PlanFormState>(() => emptyFormState(plans.length + 1));
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const editingSubscriberCount = editingPlanId
    ? subscriberCountsByPlanId[editingPlanId] || 0
    : 0;

  const openCreate = () => {
    setFeedback(null);
    setEditingPlanId(null);
    setForm(emptyFormState(plans.length + 1));
    setMode("create");
  };

  const openEdit = (plan: SubscriptionPlanRecord) => {
    setFeedback(null);
    setEditingPlanId(plan.id);
    setForm(planToFormState(plan));
    setMode("edit");
  };

  const toggleModule = (modId: string) => {
    setForm((prev) => {
      const exists = prev.allowedModules.includes(modId);
      return {
        ...prev,
        allowedModules: exists
          ? prev.allowedModules.filter((id) => id !== modId)
          : [...prev.allowedModules, modId],
      };
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const payload = {
      slug: normalizePlanSlug(form.slug),
      name_bn: form.name_bn.trim(),
      name_en: form.name_en.trim(),
      description_bn: form.description_bn.trim() || null,
      student_limit: parseOptionalInt(form.student_limit),
      teacher_limit: parseOptionalInt(form.teacher_limit),
      branch_limit: parseOptionalInt(form.branch_limit),
      allowed_modules: form.allModulesEnabled ? null : form.allowedModules,
      price_monthly: parseOptionalNum(form.price_monthly),
      price_yearly: parseOptionalNum(form.price_yearly),
      trial_days: parseOptionalInt(form.trial_days),
      grace_days: parseOptionalInt(form.grace_days),
      expiry_behavior: form.expiry_behavior ? form.expiry_behavior : null,
      is_active: form.is_active,
      is_default_trial: form.is_default_trial,
      sort_order: Math.trunc(Number(form.sort_order) || 0),
    };

    startTransition(async () => {
      const res =
        mode === "edit" && editingPlanId
          ? await updateSubscriptionPlanAction({ planId: editingPlanId, data: payload })
          : await createSubscriptionPlanAction(payload);

      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "প্যাকেজ সংরক্ষণ করা যায়নি।",
        });
        return;
      }

      setFeedback({
        type: "success",
        text:
          mode === "edit"
            ? "প্যাকেজ সফলভাবে হালনাগাদ করা হয়েছে।"
            : "নতুন প্যাকেজ সফলভাবে তৈরি করা হয়েছে।",
      });
      setMode("idle");
      setEditingPlanId(null);
      router.refresh();
    });
  };

  const handleToggleActive = (plan: SubscriptionPlanRecord) => {
    setFeedback(null);
    startTransition(async () => {
      const res = await toggleSubscriptionPlanActiveAction({
        planId: plan.id,
        isActive: !plan.is_active,
      });
      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "প্যাকেজের অবস্থা বদলানো যায়নি।",
        });
        return;
      }
      setFeedback({
        type: "success",
        text: `"${plan.name_bn}" প্যাকেজ ${plan.is_active ? "বন্ধ" : "চালু"} করা হয়েছে।`,
      });
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      {/* Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-slate-600">
          মোট {toBnNumber(plans.length)}টি প্যাকেজ · খালি সীমা = সীমাহীন · খালি দাম = কোটেশন নিন।
        </p>
        <button
          type="button"
          disabled={!schemaReady || isPending}
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          নতুন প্যাকেজ তৈরি করুন
        </button>
      </div>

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

      {/* Create / Edit Form */}
      {mode !== "idle" && (
        <form
          onSubmit={handleSubmit}
          className="space-y-5 rounded-2xl border-2 border-emerald-200 bg-white p-6 shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-slate-900">
              {mode === "edit" ? "প্যাকেজ সম্পাদনা করুন" : "নতুন প্যাকেজ তৈরি করুন"}
            </h2>
            <button
              type="button"
              onClick={() => {
                setMode("idle");
                setEditingPlanId(null);
              }}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {mode === "edit" && editingSubscriberCount > 0 && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p>
                <strong>সতর্কতা:</strong> বর্তমানে{" "}
                <strong>{toBnNumber(editingSubscriberCount)}টি মাদরাসা</strong> এই প্যাকেজে
                আছে। এই প্যাকেজ পরিবর্তন করলে ওভাররাইড ছাড়া সব মাদরাসার ক্ষেত্রে সঙ্গে সঙ্গে
                কার্যকর হবে।
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                বাংলা নাম *
              </label>
              <input
                type="text"
                required
                value={form.name_bn}
                onChange={(e) => setForm({ ...form, name_bn: e.target.value })}
                placeholder="যেমন: মাঝারি জামিয়া"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ইংরেজি নাম *
              </label>
              <input
                type="text"
                required
                value={form.name_en}
                onChange={(e) => setForm({ ...form, name_en: e.target.value })}
                placeholder="Medium Jamia"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                স্লাগ (অনন্য) *
              </label>
              <input
                type="text"
                required
                value={form.slug}
                onChange={(e) => setForm({ ...form, slug: e.target.value })}
                placeholder="majhari"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              বিবরণ (বাংলা)
            </label>
            <input
              type="text"
              value={form.description_bn}
              onChange={(e) => setForm({ ...form, description_bn: e.target.value })}
              placeholder="প্যাকেজের সংক্ষিপ্ত বিবরণ..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ছাত্র সীমা (খালি = সীমাহীন)
              </label>
              <input
                type="number"
                min={0}
                value={form.student_limit}
                onChange={(e) => setForm({ ...form, student_limit: e.target.value })}
                placeholder="সীমাহীন"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                শিক্ষক সীমা (খালি = সীমাহীন)
              </label>
              <input
                type="number"
                min={0}
                value={form.teacher_limit}
                onChange={(e) => setForm({ ...form, teacher_limit: e.target.value })}
                placeholder="সীমাহীন"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                শাখা সীমা (খালি = সীমাহীন)
              </label>
              <input
                type="number"
                min={0}
                value={form.branch_limit}
                onChange={(e) => setForm({ ...form, branch_limit: e.target.value })}
                placeholder="সীমাহীন"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                মাসিক দাম (৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={form.price_monthly}
                onChange={(e) => setForm({ ...form, price_monthly: e.target.value })}
                placeholder="কোটেশন"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                বার্ষিক দাম (৳)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={form.price_yearly}
                onChange={(e) => setForm({ ...form, price_yearly: e.target.value })}
                placeholder="কোটেশন"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                ট্রায়াল দিন
              </label>
              <input
                type="number"
                min={0}
                value={form.trial_days}
                onChange={(e) => setForm({ ...form, trial_days: e.target.value })}
                placeholder="গ্লোবাল"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                গ্রেস দিন
              </label>
              <input
                type="number"
                min={0}
                value={form.grace_days}
                onChange={(e) => setForm({ ...form, grace_days: e.target.value })}
                placeholder="গ্লোবাল"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                মেয়াদোত্তীর্ণ আচরণ
              </label>
              <select
                value={form.expiry_behavior}
                onChange={(e) =>
                  setForm({
                    ...form,
                    expiry_behavior: e.target.value as "" | ExpiryBehavior,
                  })
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-emerald-600 focus:outline-none"
              >
                <option value="">গ্লোবাল ডিফল্ট</option>
                {EXPIRY_BEHAVIOR_VALUES.map((v) => (
                  <option key={v} value={v}>
                    {EXPIRY_BEHAVIOR_LABEL_BN[v]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                সাজানোর ক্রম
              </label>
              <input
                type="number"
                value={form.sort_order}
                onChange={(e) => setForm({ ...form, sort_order: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
          </div>

          {/* Module Access Checkboxes (from lib/module-access.ts) */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                <Layers className="h-4 w-4 text-emerald-700" />
                অনুমোদিত মডিউলসমূহ (lib/module-access.ts)
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.allModulesEnabled}
                  onChange={(e) =>
                    setForm({ ...form, allModulesEnabled: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-emerald-700"
                />
                সব মডিউল চালু রাখুন (ডিফল্ট — সীমাহীন)
              </label>
            </div>

            {!form.allModulesEnabled && (
              <div className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-2 lg:grid-cols-3">
                {MODULE_REGISTRY.map((mod) => {
                  const checked = form.allowedModules.includes(mod.id);
                  return (
                    <label
                      key={mod.id}
                      className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs cursor-pointer ${
                        checked
                          ? "border-emerald-300 bg-white text-slate-900"
                          : "border-slate-200 bg-slate-100/70 text-slate-500"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleModule(mod.id)}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-700"
                      />
                      <span className="truncate font-medium">{mod.label}</span>
                      <span className="ml-auto font-mono text-[10px] text-slate-400">
                        {mod.id}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={form.is_default_trial}
                onChange={(e) =>
                  setForm({ ...form, is_default_trial: e.target.checked })
                }
                className="h-4 w-4 rounded border-slate-300 text-emerald-700"
              />
              নতুন সাইনআপে ডিফল্ট ট্রায়াল প্যাকেজ হিসেবে নির্ধারণ করুন
            </label>

            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={form.is_active}
                onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-emerald-700"
              />
              প্যাকেজ সক্রিয় (নতুন মাদরাসায় দেওয়া যাবে)
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => {
                setMode("idle");
                setEditingPlanId(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
            >
              {isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {mode === "edit" ? "পরিবর্তন সংরক্ষণ করুন" : "প্যাকেজ তৈরি করুন"}
            </button>
          </div>
        </form>
      )}

      {/* Plans Grid */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {plans.map((plan) => {
          const count = subscriberCountsByPlanId[plan.id] || 0;
          return (
            <div
              key={plan.id}
              className={`flex flex-col justify-between rounded-xl border bg-white p-5 shadow-sm ${
                plan.is_default_trial
                  ? "border-emerald-300 ring-1 ring-emerald-200"
                  : plan.is_active
                    ? "border-slate-200"
                    : "border-slate-200 opacity-75"
              }`}
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Package className="h-4 w-4 text-emerald-700" />
                      <h3 className="text-base font-bold text-slate-900">{plan.name_bn}</h3>
                    </div>
                    <p className="text-xs text-slate-500">
                      {plan.name_en} · <span className="font-mono">{plan.slug}</span>
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    {plan.is_default_trial && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        <Star className="h-3 w-3" />
                        ডিফল্ট ট্রায়াল
                      </span>
                    )}
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        plan.is_active
                          ? "bg-slate-100 text-slate-700"
                          : "bg-rose-100 text-rose-700"
                      }`}
                    >
                      {plan.is_active ? "সক্রিয়" : "বন্ধ"}
                    </span>
                  </div>
                </div>

                {plan.description_bn && (
                  <p className="text-xs leading-relaxed text-slate-600">
                    {plan.description_bn}
                  </p>
                )}

                <dl className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-xs">
                  <div>
                    <dt className="text-slate-500">ছাত্র সীমা</dt>
                    <dd className="font-bold text-slate-900">
                      {plan.student_limit !== null ? toBnNumber(plan.student_limit) : "সীমাহীন"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">শাখা সীমা</dt>
                    <dd className="font-bold text-slate-900">
                      {plan.branch_limit !== null ? toBnNumber(plan.branch_limit) : "সীমাহীন"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">মাসিক দাম</dt>
                    <dd className="font-bold text-slate-900">
                      {plan.price_monthly !== null
                        ? `৳${plan.price_monthly.toLocaleString("bn-BD")}`
                        : "কোটেশন নিন"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">বার্ষিক দাম</dt>
                    <dd className="font-bold text-slate-900">
                      {plan.price_yearly !== null
                        ? `৳${plan.price_yearly.toLocaleString("bn-BD")}`
                        : "কোটেশন নিন"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">মডিউল</dt>
                    <dd className="font-semibold text-slate-800">
                      {plan.allowed_modules === null
                        ? "সব মডিউল"
                        : `${toBnNumber(plan.allowed_modules.length)}টি মডিউল`}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">মাদরাসা সংখ্যা</dt>
                    <dd className="font-bold text-emerald-800">{toBnNumber(count)}টি</dd>
                  </div>
                </dl>

                <div className="text-[11px] text-slate-500">
                  ট্রায়াল:{" "}
                  {plan.trial_days !== null ? `${toBnNumber(plan.trial_days)} দিন` : "গ্লোবাল"} ·
                  গ্রেস:{" "}
                  {plan.grace_days !== null ? `${toBnNumber(plan.grace_days)} দিন` : "গ্লোবাল"} ·
                  আচরণ:{" "}
                  {plan.expiry_behavior
                    ? EXPIRY_BEHAVIOR_LABEL_BN[plan.expiry_behavior]
                    : "গ্লোবাল"}
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => openEdit(plan)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  সম্পাদনা
                </button>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => handleToggleActive(plan)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                    plan.is_active
                      ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                      : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  {plan.is_active ? "বন্ধ করুন" : "চালু করুন"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
