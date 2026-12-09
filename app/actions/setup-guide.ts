"use server";

/**
 * FOLLOWUP130 — Quick Setup Guide dismissal actions.
 * Dismissal is a tenant-level flag in `madrasa_settings`
 * (namespace "setup_guide", key "state") — see lib/setup-guide-server.ts.
 *
 * Both actions return the VERIFIED state (read back after the write), so a
 * silent write failure can never masquerade as success in the UI.
 */

import { revalidatePath } from "next/cache";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { saveStructuredMadrasaSetting } from "@/lib/structured-config";
import { isSetupGuideDismissed } from "@/lib/setup-guide-server";
import {
  SETUP_GUIDE_NAMESPACE,
  SETUP_GUIDE_SETTING_KEY,
} from "@/lib/setup-guide";

async function setSetupGuideDismissed(dismissed: boolean): Promise<boolean> {
  const identity = await webIdentity().catch(() => null);
  if (!identity || !identity.tenant) return false;
  if (!hasRole(identity, ["admin", "super_admin"])) return false;

  const res = await saveStructuredMadrasaSetting(
    identity.tenant,
    SETUP_GUIDE_NAMESPACE,
    SETUP_GUIDE_SETTING_KEY,
    { dismissed },
    identity.user?.id ?? null
  );
  if (!res.ok) return false;

  const verified = await isSetupGuideDismissed(identity.tenant).catch(
    () => !dismissed
  );
  if (verified !== dismissed) return false;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/settings/setup");
  return true;
}

export async function dismissSetupGuide(): Promise<boolean> {
  return setSetupGuideDismissed(true);
}

export async function showSetupGuideCardAgain(): Promise<boolean> {
  return setSetupGuideDismissed(false);
}
