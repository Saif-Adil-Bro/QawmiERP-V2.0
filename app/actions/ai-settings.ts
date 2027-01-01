"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import {
  getAiPlatformSettings,
  getMadrasaAiSettingsPublic,
  getMadrasaAiTodayUsage,
  hasAiEncryptionSecret,
  saveMadrasaAiSettings,
  testMadrasaAiConnection,
} from "@/lib/ai/provider-server";
import type { MadrasaAiProviderChoice } from "@/lib/ai/providers";

const MADRASA_AI_ADMIN_ROLES = new Set(["super_admin", "admin", "muhtamim"]);

function hasMadrasaAiAdminRole(roles: string[] | undefined, primaryRole?: string | null): boolean {
  const all = [...(roles || []), primaryRole || ""].map((r) => String(r || "").toLowerCase());
  return all.some((r) => MADRASA_AI_ADMIN_ROLES.has(r));
}

export async function getMadrasaAiSettingsAction() {
  const authz = await writeGuard("settings", undefined, { allowInReadOnly: true });
  if (!authz.allowed) {
    return { success: false, error: authz.error || "অনুমতি নেই।" };
  }
  if (!authz.madrasaId || !authz.userId) {
    return { success: false, error: "মাদরাসা বা ব্যবহারকারী পাওয়া যায়নি।" };
  }
  if (!hasMadrasaAiAdminRole(authz.roles, authz.actorRole)) {
    return {
      success: false,
      error: "AI সেটিংস দেখার অনুমতি কেবল মুহতামিম ও অ্যাডমিনের আছে।",
    };
  }

  const [madrasaRes, platRes, usage] = await Promise.all([
    getMadrasaAiSettingsPublic(authz.madrasaId),
    getAiPlatformSettings(),
    getMadrasaAiTodayUsage(authz.madrasaId, authz.userId),
  ]);

  return {
    success: true,
    schemaReady: madrasaRes.schemaReady,
    settings: madrasaRes.settings,
    encryptionSecretConfigured: hasAiEncryptionSecret(),
    platformDefaults: {
      defaultProvider: platRes.settings.defaultProvider,
      geminiModel: platRes.settings.geminiModel,
      openrouterModel: platRes.settings.openrouterModel,
      customName: platRes.settings.customName,
      customModel: platRes.settings.customModel,
    },
    usage,
  };
}

export async function saveMadrasaAiSettingsAction(input: {
  provider: MadrasaAiProviderChoice;
  model?: string | null;
  baseUrl?: string | null;
  newApiKey?: string | null;
  removeApiKey?: boolean;
}) {
  const authz = await writeGuard("settings");
  if (!authz.allowed) {
    return { success: false, error: authz.error || "অনুমতি নেই।" };
  }
  if (!authz.madrasaId || !authz.userId) {
    return { success: false, error: "মাদরাসা বা ব্যবহারকারী পাওয়া যায়নি।" };
  }
  if (!hasMadrasaAiAdminRole(authz.roles, authz.actorRole)) {
    return {
      success: false,
      error: "AI সেটিংস পরিবর্তনের অনুমতি কেবল মুহতামিম ও অ্যাডমিনের আছে।",
    };
  }

  const res = await saveMadrasaAiSettings({
    madrasaId: authz.madrasaId,
    actor: {
      userId: authz.userId,
      email: authz.actorEmail,
      fullName: authz.actorName,
      role: authz.actorRole,
    },
    input,
  });

  if (!res.ok) {
    return {
      success: false,
      error: res.error || "AI সেটিংস সংরক্ষণ করা যায়নি।",
      schemaMissing: res.schemaMissing,
    };
  }

  revalidatePath("/dashboard/settings/ai");
  return {
    success: true,
    settings: res.settings,
  };
}

export async function testMadrasaAiConnectionAction(preview?: {
  provider: MadrasaAiProviderChoice;
  model?: string | null;
  baseUrl?: string | null;
  newApiKey?: string | null;
  removeApiKey?: boolean;
}) {
  const authz = await writeGuard("settings", undefined, { allowInReadOnly: true });
  if (!authz.allowed) {
    return { ok: false, messageBn: authz.error || "অনুমতি নেই।" };
  }
  if (!authz.madrasaId || !authz.userId) {
    return { ok: false, messageBn: "মাদরাসা বা ব্যবহারকারী পাওয়া যায়নি।" };
  }
  if (!hasMadrasaAiAdminRole(authz.roles, authz.actorRole)) {
    return {
      ok: false,
      messageBn: "AI সংযোগ পরীক্ষার অনুমতি কেবল মুহতামিম ও অ্যাডমিনের আছে।",
    };
  }

  return testMadrasaAiConnection({
    madrasaId: authz.madrasaId,
    preview,
  });
}
