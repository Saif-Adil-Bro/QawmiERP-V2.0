"use server";

import { revalidatePath } from "next/cache";
import {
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

/**
 * Platform-level action to suspend or re-activate a madrasa.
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
    revalidatePath(`/s/${res.websiteSlug}`);
  }

  return {
    success: true,
    previousStatus: res.previousStatus,
    nextStatus: res.nextStatus,
  };
}
