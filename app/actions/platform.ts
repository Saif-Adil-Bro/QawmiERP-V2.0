"use server";

import { revalidatePath } from "next/cache";
import {
  createMadrasaFromPlatform,
  requirePlatformAdmin,
  setMadrasaPlatformStatus,
} from "@/lib/platform-admin-server";
import type { PlatformMadrasaStatus } from "@/lib/platform-admin";

export interface TogglePlatformStatusActionResult {
  success: boolean;
  status?: number;
  previousStatus?: PlatformMadrasaStatus;
  nextStatus?: PlatformMadrasaStatus;
  error?: string;
}

export interface CreatePlatformMadrasaActionResult {
  success: boolean;
  status?: number;
  madrasaId?: string;
  madrasaName?: string;
  prefix?: string;
  adminName?: string;
  adminEmail?: string;
  error?: string;
}

/**
 * Platform-level action to approve, reject, suspend, or re-activate a madrasa.
 * Strictly gated by `users.is_platform_admin === true`.
 * Non-platform users (including any madrasa's `super_admin`) receive a neutral 404.
 *
 * NOTE: There is intentionally NO server action anywhere in this app that can
 * write `users.is_platform_admin`. That flag is granted only via direct SQL.
 */
export async function toggleMadrasaPlatformStatusAction(input: {
  madrasaId: string;
  nextStatus: PlatformMadrasaStatus;
  reason?: string;
}): Promise<TogglePlatformStatusActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await setMadrasaPlatformStatus({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    nextStatus: input.nextStatus,
    reason: input.reason,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.schemaMissing ? 503 : 400,
      error: res.error || "স্ট্যাটাস পরিবর্তন করা যায়নি।",
    };
  }

  revalidatePath("/platform");
  revalidatePath("/platform/madrasas");
  revalidatePath(`/platform/madrasas/${input.madrasaId}`);
  if (res.websiteSlug) {
    revalidatePath(`/s/${res.websiteSlug}`, "layout");
  }

  return {
    success: true,
    previousStatus: res.previousStatus,
    nextStatus: res.nextStatus,
  };
}

/**
 * Platform-level action to create a new madrasa directly (active immediately)
 * with its initial `super_admin` user and password.
 * Strictly gated by `users.is_platform_admin === true`; non-platform users get 404.
 */
export async function createMadrasaFromPlatformAction(input: {
  madrasaName: string;
  contactEmail: string;
  adminName: string;
  adminEmail: string;
  adminPassword: string;
  prefix?: string;
  subscriptionPlanId?: string | null;
  subscriptionStatus?: "trial" | "paid" | "unpaid" | "suspended" | "free" | "lifetime";
  trialDays?: number | null;
}): Promise<CreatePlatformMadrasaActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await createMadrasaFromPlatform({
    actor: auth.actor,
    madrasaName: input.madrasaName,
    contactEmail: input.contactEmail,
    adminName: input.adminName,
    adminEmail: input.adminEmail,
    adminPassword: input.adminPassword,
    rawPrefix: input.prefix,
    subscriptionPlanId: input.subscriptionPlanId ?? null,
    subscriptionStatus: input.subscriptionStatus || "trial",
    trialDays: input.trialDays ?? null,
  });

  if (!res.ok || !res.madrasaId) {
    return {
      success: false,
      status: 400,
      error: res.error || "মাদরাসা তৈরি করা যায়নি।",
    };
  }

  revalidatePath("/platform");
  revalidatePath("/platform/madrasas");
  revalidatePath("/platform/subscriptions");

  return {
    success: true,
    madrasaId: res.madrasaId,
    madrasaName: res.madrasaName,
    prefix: res.prefix,
    adminName: res.adminName,
    adminEmail: res.adminEmail,
  };
}

export interface UpdateMadrasaModuleAccessResult {
  success: boolean;
  status?: number;
  blockedModules?: string[];
  error?: string;
}

/**
 * Platform-level action to configure custom blocked modules for a specific madrasa.
 * Strictly gated by `users.is_platform_admin === true`; non-platform users receive 404.
 * Writes exclusively to the platform-only `platform_module_access` namespace.
 */
export async function updateMadrasaModuleAccessAction(input: {
  madrasaId: string;
  blockedModules: string[];
}): Promise<UpdateMadrasaModuleAccessResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const { setPlatformBlockedModulesForMadrasa } = await import(
    "@/lib/module-access-server"
  );
  const res = await setPlatformBlockedModulesForMadrasa({
    actor: auth.actor,
    madrasaId: input.madrasaId,
    blockedModules: Array.isArray(input.blockedModules) ? input.blockedModules : [],
  });

  if (!res.ok) {
    return {
      success: false,
      status: 400,
      error: res.error || "মডিউল অ্যাক্সেস সংরক্ষণ করা যায়নি।",
    };
  }

  revalidatePath(`/platform/madrasas/${input.madrasaId}`);
  revalidatePath("/dashboard", "layout");
  revalidatePath("/dashboard/users");

  return {
    success: true,
    blockedModules: res.blockedModules,
  };
}
