"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import {
  getMadrasaWebsiteConfig,
  isWebsiteSlugAvailable,
  saveMadrasaWebsiteConfig,
} from "@/lib/public-website-server";
import type { PublicWebsiteConfig } from "@/lib/public-website";

import { getSubdomainBaseDomain } from "@/lib/subdomain";

export async function getWebsiteSettingsAction(): Promise<{
  success: boolean;
  madrasaName?: string;
  config?: PublicWebsiteConfig;
  baseDomain?: string | null;
  error?: string;
}> {
  const authz = await writeGuard("settingsRead");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  try {
    const res = await getMadrasaWebsiteConfig(authz.madrasaId);
    return {
      success: true,
      madrasaName: res.madrasaName,
      config: res.config,
      baseDomain: getSubdomainBaseDomain(),
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "ওয়েবসাইট সেটিংস পড়া যায়নি।",
    };
  }
}

export async function checkWebsiteSlugAvailabilityAction(slug: string): Promise<{
  available: boolean;
  normalized: string;
  error?: string;
  reason?: "invalid" | "reserved" | "taken";
  suggestions?: string[];
}> {
  const authz = await writeGuard("settingsRead");
  if (!authz.allowed || !authz.madrasaId) {
    return { available: false, normalized: "", error: "অনুমতি নেই।" };
  }

  return isWebsiteSlugAvailable(slug, authz.madrasaId);
}

export async function saveWebsiteSettingsAction(
  input: Partial<PublicWebsiteConfig>
): Promise<{
  success: boolean;
  config?: PublicWebsiteConfig;
  error?: string;
}> {
  const authz = await writeGuard("settings");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  try {
    const prev = await getMadrasaWebsiteConfig(authz.madrasaId);
    const saved = await saveMadrasaWebsiteConfig(authz.madrasaId, input);

    await authz.logAudit({
      module: "settings",
      action: "WEBSITE_SETTINGS_UPDATED",
      entityType: "public_website",
      entityId: authz.madrasaId,
      entityLabel: saved.slug,
      summary: `মাদরাসার পাবলিক ওয়েবসাইট সেটিংস আপডেট (${saved.enabled ? "চালু" : "বন্ধ"}, ঠিকানা: /s/${saved.slug})`,
      oldValue: {
        enabled: prev.config.enabled,
        slug: prev.config.slug,
      },
      newValue: {
        enabled: saved.enabled,
        slug: saved.slug,
        theme_color: saved.theme_color,
        layout_theme: saved.layout_theme || "default",
        show_departments: saved.show_departments,
        show_notices: saved.show_notices,
        show_teachers: saved.show_teachers,
        show_committee: Boolean(saved.show_committee),
        show_student_count: Boolean(saved.show_student_count),
        show_student_list: Boolean(saved.show_student_list),
        show_results: Boolean(saved.show_results),
        hero_slides_count: Array.isArray(saved.hero_slides) ? saved.hero_slides.length : 0,
        leader_messages_count: Array.isArray(saved.leader_messages) ? saved.leader_messages.length : 0,
        important_links_count: Array.isArray(saved.important_links) ? saved.important_links.length : 0,
      },
    });

    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/settings/website");
    if (prev.config.slug && prev.config.slug !== saved.slug) {
      revalidatePath(`/s/${prev.config.slug}`, "layout");
    }
    revalidatePath(`/s/${saved.slug}`, "layout");

    return { success: true, config: saved };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "ওয়েবসাইট সেটিংস সংরক্ষণ করা যায়নি।",
    };
  }
}
