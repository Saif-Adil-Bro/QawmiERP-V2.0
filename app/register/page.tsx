export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { resolveSignupRedirectTarget } from "@/lib/subdomain";

export default async function RegisterPage() {
  redirect(resolveSignupRedirectTarget());
}
