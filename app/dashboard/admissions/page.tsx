import { getAdmissionApplications } from "@/app/actions/admissions";
import { getClasses } from "@/app/actions/students";
import { getMadrasaInfo, toPublicMadrasaInfoFromRecord } from "@/lib/getMadrasaInfo";
import AdmissionsClient from "./AdmissionsClient";
import PermissionGuard from "@/components/permissions/PermissionGuard";
import ModuleIntro from "@/components/common/ModuleIntro";

export default async function AdmissionsPage() {
  const [applications, classes, madrasa] = await Promise.all([
    getAdmissionApplications(),
    getClasses(),
    getMadrasaInfo(),
  ]);

  return (
    <PermissionGuard permission="student.view">
      <ModuleIntro />
      <AdmissionsClient
        initialApplications={applications || []}
        classes={classes || []}
        madrasaInfo={toPublicMadrasaInfoFromRecord(madrasa)}
      />
    </PermissionGuard>
  );
}
