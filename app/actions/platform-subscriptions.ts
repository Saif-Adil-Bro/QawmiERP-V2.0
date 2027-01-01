"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/platform-admin-server";
import {
  bulkExtendMadrasaTrials,
  bulkSendSubscriptionReminders,
  changeMadrasaSubscriptionPlan,
  changeMadrasaSubscriptionStatus,
  createSubscriptionPlan,
  extendMadrasaTrial,
  recordSubscriptionPaymentAndActivate,
  sendSubscriptionReminderNow,
  toggleSubscriptionPlanActive,
  updateMadrasaSubscriptionAdminNote,
  updateMadrasaSubscriptionDates,
  updateMadrasaSubscriptionOverrides,
  updateSubscriptionPlan,
  updateSubscriptionPlatformSettings,
  voidSubscriptionPayment,
  type SubscriptionPlanWriteInput,
} from "@/lib/subscription-server";
import {
  updateUploadStoragePlatformSettings,
} from "@/lib/upload-server";
import type { UploadStorageProvider } from "@/lib/upload-limits";
import {
  updateAiPlatformSettings,
  updateMadrasaAiQuotaOverrides,
} from "@/lib/ai/provider-server";
import type { AiPlatformSettings } from "@/lib/ai/providers";
import type {
  BillingCycle,
  ExpiryBehavior,
  PaymentDurationPreset,
  PaymentMethod,
  SubscriptionPlatformSettings,
  SubscriptionStatus,
} from "@/lib/subscription";

function revalidatePlatformSubscriptionPaths(madrasaId?: string) {
  revalidatePath("/platform");
  revalidatePath("/platform/subscriptions");
  revalidatePath("/platform/plans");
  revalidatePath("/platform/madrasas");
  if (madrasaId) {
    revalidatePath(`/platform/madrasas/${madrasaId}`);
  }
}

export async function changeMadrasaSubscriptionStatusAction(input: {
  madrasaId: string;
  nextStatus: SubscriptionStatus;
  note?: string;
  trialDays?: number;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await changeMadrasaSubscriptionStatus({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    nextStatus: input.nextStatus,
    note: input.note,
    trialDays: input.trialDays,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "অবস্থা পরিবর্তন করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, subscription: res.subscription };
}

export async function extendMadrasaTrialAction(input: {
  madrasaId: string;
  addDays?: number;
  exactEndDate?: string;
  note?: string;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await extendMadrasaTrial({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    addDays: input.addDays,
    exactEndDate: input.exactEndDate,
    note: input.note,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "ট্রায়াল বাড়ানো যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, subscription: res.subscription };
}

export async function recordSubscriptionPaymentAction(input: {
  madrasaId: string;
  amount: number;
  method: PaymentMethod;
  transactionRef?: string | null;
  paidAt?: string | null;
  duration: PaymentDurationPreset;
  customStartDate?: string | null;
  customEndDate?: string | null;
  planId?: string | null;
  note?: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await recordSubscriptionPaymentAndActivate({
    actor: auth.actor,
    ...input,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "পেমেন্ট সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, payment: res.payment, subscription: res.subscription };
}

export async function voidSubscriptionPaymentAction(input: {
  madrasaId: string;
  paymentId: string;
  reason: string;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await voidSubscriptionPayment({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    paymentId: input.paymentId,
    reason: input.reason,
  });

  if (!res.ok) {
    return {
      success: false,
      status: 400,
      error: res.error || "পেমেন্ট বাতিল করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true };
}

export async function changeMadrasaSubscriptionPlanAction(input: {
  madrasaId: string;
  planId: string | null;
  note?: string;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await changeMadrasaSubscriptionPlan({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    planId: input.planId,
    note: input.note,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "প্যাকেজ পরিবর্তন করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, subscription: res.subscription };
}

export async function updateMadrasaSubscriptionOverridesAction(input: {
  madrasaId: string;
  studentLimitOverride: number | null;
  priceOverrideMonthly: number | null;
  discountPercent: number | null;
  discountNote: string | null;
  expiryBehaviorOverride: ExpiryBehavior | null;
  enforcementOverride: "off" | null;
  autoRenewNote?: string | null;
  note?: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateMadrasaSubscriptionOverrides({
    actor: auth.actor,
    ...input,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "ওভাররাইড সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, subscription: res.subscription };
}

export async function updateMadrasaSubscriptionDatesAction(input: {
  madrasaId: string;
  trialEndsDate?: string | null;
  currentPeriodStartDate?: string | null;
  currentPeriodEndDate?: string | null;
  graceEndsDate?: string | null;
  nextBillingDate?: string | null;
  billingCycle?: BillingCycle | null;
  note?: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateMadrasaSubscriptionDates({
    actor: auth.actor,
    ...input,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "তারিখ হালনাগাদ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, subscription: res.subscription };
}

export async function updateMadrasaSubscriptionAdminNoteAction(input: {
  madrasaId: string;
  adminNote: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateMadrasaSubscriptionAdminNote({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    adminNote: input.adminNote,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "অ্যাডমিন নোট সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, subscription: res.subscription };
}

export async function createSubscriptionPlanAction(input: SubscriptionPlanWriteInput) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await createSubscriptionPlan({
    actor: auth.actor,
    input,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "প্যাকেজ তৈরি করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths();
  return { success: true, plan: res.plan };
}

export async function updateSubscriptionPlanAction(input: {
  planId: string;
  data: SubscriptionPlanWriteInput;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateSubscriptionPlan({
    actor: auth.actor,
    planId: input.planId,
    input: input.data,
  });

  if (!res.ok) {
    return {
      success: false,
      status: 400,
      error: res.error || "প্যাকেজ হালনাগাদ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths();
  return { success: true, plan: res.plan };
}

export async function toggleSubscriptionPlanActiveAction(input: {
  planId: string;
  isActive: boolean;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await toggleSubscriptionPlanActive({
    actor: auth.actor,
    planId: input.planId,
    isActive: input.isActive,
  });

  if (!res.ok) {
    return {
      success: false,
      status: 400,
      error: res.error || "প্যাকেজের অবস্থা বদলানো যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths();
  return { success: true, plan: res.plan };
}

export async function updateSubscriptionPlatformSettingsAction(
  settings: Partial<SubscriptionPlatformSettings>
) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateSubscriptionPlatformSettings({
    actor: auth.actor,
    settings,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths();
  return { success: true, settings: res.settings };
}

export async function sendSubscriptionReminderNowAction(input: {
  madrasaId: string;
  note?: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await sendSubscriptionReminderNow({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    note: input.note,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "রিমাইন্ডার পাঠানো যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return {
    success: true,
    deliveredCount: res.deliveredCount ?? 0,
    totalAdmins: res.totalAdmins ?? 0,
    deliveredChannels: res.deliveredChannels ?? [],
  };
}

export async function bulkExtendMadrasaTrialsAction(input: {
  madrasaIds: string[];
  addDays: number;
  note?: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return {
      success: false,
      status: 404,
      error: "Not found",
      total: 0,
      succeeded: 0,
      failed: 0,
      results: [] as Array<{ madrasaId: string; ok: boolean; error?: string }>,
    };
  }

  const res = await bulkExtendMadrasaTrials({
    actor: auth.actor,
    madrasaIds: input.madrasaIds,
    addDays: input.addDays,
    note: input.note,
  });

  for (const r of res.results) {
    if (r.ok) {
      revalidatePath(`/platform/madrasas/${r.madrasaId}`);
    }
  }
  revalidatePlatformSubscriptionPaths();

  return {
    success: res.ok,
    total: res.total,
    succeeded: res.succeeded,
    failed: res.failed,
    results: res.results,
    ...(res.error ? { error: res.error } : {}),
  };
}

export async function bulkSendSubscriptionRemindersAction(input: {
  madrasaIds: string[];
  note?: string | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return {
      success: false,
      status: 404,
      error: "Not found",
      total: 0,
      succeeded: 0,
      failed: 0,
      results: [] as Array<{ madrasaId: string; ok: boolean; error?: string }>,
    };
  }

  const res = await bulkSendSubscriptionReminders({
    actor: auth.actor,
    madrasaIds: input.madrasaIds,
    note: input.note,
  });

  for (const r of res.results) {
    if (r.ok) {
      revalidatePath(`/platform/madrasas/${r.madrasaId}`);
    }
  }
  revalidatePlatformSubscriptionPaths();

  return {
    success: res.ok,
    total: res.total,
    succeeded: res.succeeded,
    failed: res.failed,
    results: res.results,
    ...(res.error ? { error: res.error } : {}),
  };
}

/**
 * Batch 30B: Platform-admin-only action to update global image upload storage provider,
 * fallback toggle, and fallback order in `platform_settings` (with platform audit log).
 */
export async function updateUploadStoragePlatformSettingsAction(input: {
  provider: UploadStorageProvider;
  fallbackEnabled: boolean;
  fallbackOrder: UploadStorageProvider[];
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateUploadStoragePlatformSettings({
    actor: auth.actor,
    settings: {
      provider: input.provider,
      fallbackEnabled: input.fallbackEnabled,
      fallbackOrder: input.fallbackOrder,
    },
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "স্টোরেজ সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths();
  return { success: true, settings: res.settings };
}

/**
 * Batch 31A: Platform-admin-only action to update global AI default provider,
 * model names, custom endpoint, fallback toggle, and daily quotas.
 */
export async function updateAiPlatformSettingsAction(
  settings: Partial<AiPlatformSettings>
) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateAiPlatformSettings({
    actor: auth.actor,
    settings,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "AI সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths();
  return { success: true, settings: res.settings };
}

/**
 * Batch 31A: Platform-admin-only action to set per-madrasa daily AI quota overrides.
 */
export async function updateMadrasaAiQuotaOverridesAction(input: {
  madrasaId: string;
  quotaMadrasaDailyOverride: number | null;
  quotaUserDailyOverride: number | null;
  quotaBuilderDailyOverride: number | null;
}) {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await updateMadrasaAiQuotaOverrides({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    overrides: {
      quotaMadrasaDailyOverride: input.quotaMadrasaDailyOverride,
      quotaUserDailyOverride: input.quotaUserDailyOverride,
      quotaBuilderDailyOverride: input.quotaBuilderDailyOverride,
    },
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "AI কোটা ওভাররাইড সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePlatformSubscriptionPaths(input.madrasaId);
  return { success: true, settings: res.settings };
}



