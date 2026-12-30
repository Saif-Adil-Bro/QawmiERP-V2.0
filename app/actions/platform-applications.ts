"use server";

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/platform-admin-server";
import { isWebsiteSlugAvailable } from "@/lib/public-website-server";
import {
  approveSignupApplication,
  rejectSignupApplication,
  submitMadrasaSignupApplication,
} from "@/lib/signup-applications-server";
import type { SignupApplicationInput } from "@/lib/signup-applications";

export interface SubmitSignupApplicationActionResult {
  success?: boolean;
  pending?: boolean;
  applicationId?: string;
  message?: string;
  error?: string;
}

/**
 * Public action called by the signup application form on `signup.<baseDomain>`.
 * Creates ONLY a pending application row — NEVER creates a tenant or login.
 */
export async function submitSignupApplicationAction(
  input: SignupApplicationInput
): Promise<SubmitSignupApplicationActionResult> {
  const res = await submitMadrasaSignupApplication(input);
  if (!res.ok) {
    return { error: res.error || "আবেদন জমা দেওয়া যায়নি।" };
  }

  revalidatePath("/platform");
  revalidatePath("/platform/applications");

  return {
    success: true,
    pending: true,
    applicationId: res.applicationId,
    message: res.message,
  };
}

/**
 * Public read-only slug availability check used by the registration form.
 * Returns only availability + normalized slug + safe alternatives (never leaks tenant PII).
 */
export async function checkPublicWebsiteSlugAction(slug: string): Promise<{
  available: boolean;
  normalized: string;
  error?: string;
  reason?: "invalid" | "reserved" | "taken";
  suggestions?: string[];
}> {
  return isWebsiteSlugAvailable(slug);
}

/**
 * Platform-admin-gated live slug check used while approving an application.
 */
export async function checkPlatformApplicationSlugAction(slug: string): Promise<{
  available: boolean;
  normalized: string;
  error?: string;
  reason?: "invalid" | "reserved" | "taken";
  suggestions?: string[];
}> {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { available: false, normalized: "", error: "Not found" };
  }
  return isWebsiteSlugAvailable(slug);
}

export interface ApproveSignupApplicationActionResult {
  success: boolean;
  status?: number;
  madrasaId?: string;
  madrasaName?: string;
  prefix?: string;
  slug?: string;
  subdomainUrl?: string | null;
  adminName?: string;
  adminEmail?: string;
  initialPassword?: string;
  slugConflict?: boolean;
  error?: string;
}

/**
 * Approves a pending signup application and provisions the madrasa via the
 * existing platform creation pipeline.
 * Strictly gated server-side by `users.is_platform_admin === true`.
 */
export async function approveSignupApplicationAction(input: {
  applicationId: string;
  slugOverride?: string;
  prefixOverride?: string;
  initialPassword?: string;
  subscriptionPlanId?: string | null;
  subscriptionStatus?: "trial" | "paid" | "unpaid" | "suspended" | "free" | "lifetime";
  trialDays?: number | null;
}): Promise<ApproveSignupApplicationActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await approveSignupApplication({
    actor: auth.actor,
    applicationId: input.applicationId,
    slugOverride: input.slugOverride,
    prefixOverride: input.prefixOverride,
    initialPassword: input.initialPassword,
    subscriptionPlanId: input.subscriptionPlanId ?? null,
    subscriptionStatus: input.subscriptionStatus || "trial",
    trialDays: input.trialDays ?? null,
  });

  if (!res.ok) {
    return {
      success: false,
      status: res.slugConflict ? 409 : 400,
      slugConflict: res.slugConflict,
      error: res.error || "আবেদন অনুমোদন করা যায়নি।",
    };
  }

  revalidatePath("/platform");
  revalidatePath("/platform/applications");
  revalidatePath("/platform/madrasas");
  revalidatePath("/platform/subscriptions");

  return {
    success: true,
    madrasaId: res.madrasaId,
    madrasaName: res.madrasaName,
    prefix: res.prefix,
    slug: res.slug,
    subdomainUrl: res.subdomainUrl,
    adminName: res.adminName,
    adminEmail: res.adminEmail,
    initialPassword: res.initialPassword,
  };
}

export interface RejectSignupApplicationActionResult {
  success: boolean;
  status?: number;
  error?: string;
}

/**
 * Rejects a pending signup application with a Bengali reason.
 * Strictly gated server-side by `users.is_platform_admin === true`.
 */
export async function rejectSignupApplicationAction(input: {
  applicationId: string;
  reason: string;
}): Promise<RejectSignupApplicationActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.authorized || !auth.actor) {
    return { success: false, status: 404, error: "Not found" };
  }

  const res = await rejectSignupApplication({
    actor: auth.actor,
    applicationId: input.applicationId,
    reason: input.reason,
  });

  if (!res.ok) {
    return {
      success: false,
      status: 400,
      error: res.error || "আবেদন প্রত্যাখ্যান করা যায়নি।",
    };
  }

  revalidatePath("/platform");
  revalidatePath("/platform/applications");

  return { success: true };
}
