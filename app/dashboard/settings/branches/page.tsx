import { Metadata } from "next";
import { redirect } from "next/navigation";
import { webIdentity } from "@/lib/portal/identity";
import { isAdminBranchRole, isMissingBranchSchemaError } from "@/lib/branches";
import { loadMadrasaBranches } from "@/lib/branches-server";
import { getBranchReconciliationAction } from "@/app/actions/branches";
import BranchesClient from "./BranchesClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "শাখা ব্যবস্থাপনা (Multi-Branch) | QawmiManager",
  description: "একই প্রতিষ্ঠানের অধীনে একাধিক শাখা পরিচালনা, শিক্ষার্থী স্থানান্তর ও রিকনসিলিয়েশন",
};

export default async function BranchesSettingsPage() {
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

  const [{ branches, schemaReady }, studentsRes, reconciliationRes] = await Promise.all([
    loadMadrasaBranches(identity.tenant, identity.db),
    identity.db
      .from("students")
      .select("id, first_name, last_name, roll_number, branch_id")
      .eq("madrasa_id", identity.tenant)
      .order("roll_number", { ascending: true }),
    getBranchReconciliationAction(),
  ]);

  const students =
    studentsRes.error && isMissingBranchSchemaError(studentsRes.error)
      ? (
          await identity.db
            .from("students")
            .select("id, first_name, last_name, roll_number")
            .eq("madrasa_id", identity.tenant)
            .order("roll_number", { ascending: true })
        ).data || []
      : studentsRes.data || [];

  return (
    <BranchesClient
      initialBranches={branches}
      schemaReady={schemaReady}
      students={students}
      initialReconciliation={reconciliationRes.success ? reconciliationRes.report || null : null}
    />
  );
}
