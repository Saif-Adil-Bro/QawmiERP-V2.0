export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import RegisterForm from "@/app/RegisterForm";
import { getSubdomainBaseDomain } from "@/lib/subdomain";
import { getRequestHostRole } from "@/lib/subdomain-server";

export const metadata: Metadata = {
  title: "নতুন মাদরাসা নিবন্ধন আবেদন | QawmiERP",
  description: "কওমি মাদরাসার জন্য QawmiERP নিবন্ধন আবেদন জমা দিন।",
};

export default async function SignupPortalPage() {
  const baseDomain = getSubdomainBaseDomain();
  const hostRole = await getRequestHostRole();

  return (
    <RegisterForm
      baseDomain={baseDomain}
      isSignupHost={hostRole === "signup"}
    />
  );
}
