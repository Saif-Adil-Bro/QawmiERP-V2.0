"use server";

/**
 * FOLLOWUP130 — Quick Setup Guide dismissal actions.
 * Dismissal is a tenant-level flag in `madrasa_settings`
 * (namespace "setup_guide", key "state") — see lib/setup-guide-server.ts.
 */

import { revalidatePath } from "next/cache";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { saveStructuredMadrasaSetting } from "@/lib/structured-config";
import {
  SETUP_GUIDE_NAMESPACE,
  SETUP_GUIDE_SETTING_KEY,
} from "@/lib/setup-guide";

async function setSetupGuideDismissed(dismissed: boolean): Promise<void> {
  const identity = await webIdentity().catch(() => null);
  if (!identity || !identity.tenant) return;
  if (!hasRole(identity, ["admin", "super_admin"])) return;

  await saveStructuredMadrasaSetting(
    identity.tenant,
    SETUP_GUIDE_NAMESPACE,
    SETUP_GUIDE_SETTING_KEY,
    { dismissed },
    identity.user?.id ?? null
  );
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/settings/setup");
}

export async function dismissSetupGuide(): Promise<void> {
  await setSetupGuideDismissed(true);
}

export async function showSetupGuideCardAgain(): Promise<void> {
  await setSetupGuideDismissed(false);
}
