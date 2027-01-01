import { Metadata } from "next";
import { redirect } from "next/navigation";
import { webIdentity } from "@/lib/portal/identity";
import {
  getAiPlatformSettings,
  getMadrasaAiSettingsPublic,
  getMadrasaAiTodayUsage,
  hasAiEncryptionSecret,
} from "@/lib/ai/provider-server";
import AiSettingsClient from "./AiSettingsClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "AI সেটিংস ও নিজস্ব API কী | QawmiERP",
  description: "মাদরাসার AI প্রোভাইডার (Gemini/OpenRouter/Custom), নিজস্ব এনক্রিপ্টেড কী ও দৈনিক ব্যবহার পরিচালনা",
};

const MADRASA_AI_ADMIN_ROLES = new Set(["super_admin", "admin", "muhtamim"]);

export default async function MadrasaAiSettingsPage() {
  const identity = await webIdentity();
  if (!identity) redirect("/login");

  const roles = [
    identity.userRow?.role,
    identity.perms.profile.primaryRole,
    ...identity.perms.roles,
  ].map((r) => String(r || "").toLowerCase());

  if (!roles.some((r) => MADRASA_AI_ADMIN_ROLES.has(r))) {
    redirect("/dashboard");
  }

  const [madrasaRes, platRes, usage] = await Promise.all([
    getMadrasaAiSettingsPublic(identity.tenant, identity.db),
    getAiPlatformSettings(identity.db),
    getMadrasaAiTodayUsage(identity.tenant, identity.user.id, { dbClient: identity.db }),
  ]);

  return (
    <AiSettingsClient
      initialSettings={madrasaRes.settings}
      schemaReady={madrasaRes.schemaReady}
      encryptionSecretConfigured={hasAiEncryptionSecret()}
      platformDefaults={{
        defaultProvider: platRes.settings.defaultProvider,
        geminiModel: platRes.settings.geminiModel,
        openrouterModel: platRes.settings.openrouterModel,
        customName: platRes.settings.customName,
        customModel: platRes.settings.customModel,
      }}
      usage={usage}
    />
  );
}
