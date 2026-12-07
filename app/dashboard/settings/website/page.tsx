import { Metadata } from "next";
import { redirect } from "next/navigation";
import { webIdentity } from "@/lib/portal/identity";
import { isAdminBranchRole } from "@/lib/branches";
import { getMadrasaWebsiteConfig } from "@/lib/public-website-server";
import { getSubdomainBaseDomain } from "@/lib/subdomain";
import WebsiteSettingsPanel from "@/components/settings/WebsiteSettingsPanel";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "পাবলিক ওয়েবসাইট সেটিংস | QawmiManager",
  description: "মাদরাসার পাবলিক ওয়েবসাইট চালু/বন্ধ, স্লাগ, পরিচিতি ও সেকশন পরিচালনা",
};

export default async function WebsiteSettingsPage() {
  const identity = await webIdentity();
  if (!identity) redirect("/login");

  const roles = [
    identity.userRow?.role,
    identity.perms.profile.primaryRole,
    ...identity.perms.roles,
  ];
  if (!isAdminBranchRole(roles)) {
    redirect("/dashboard");
  }

  const { madrasaName, config } = await getMadrasaWebsiteConfig(
    identity.tenant,
    identity.db
  );

  const baseDomain = getSubdomainBaseDomain();

  return (
    <>
      <ModuleIntro />
      <WebsiteSettingsPanel
      madrasaName={madrasaName}
      initialConfig={config}
      baseDomain={baseDomain}
    />
    </>
  );
}
