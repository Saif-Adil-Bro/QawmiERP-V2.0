import { webTeacher } from "@/lib/portal/identity";
import { getMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import type { StudentGatePassRecord } from "@/lib/child-safety-utils";
import TeacherGateDutyClient from "./TeacherGateDutyClient";

export const dynamic = "force-dynamic";

export default async function TeacherGateDutyPage() {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) return null;

  const today = toDhakaDateString();
  const meta = await getMadrasaMetadata(t.i.tenant);
  const allPasses: StudentGatePassRecord[] = Array.isArray((meta as any)?.gate_passes)
    ? (meta as any).gate_passes
    : [];
  const todayPasses = allPasses.filter((p) => p.date === today);

  const teacherName =
    (t.scope.teacher
      ? `${t.scope.teacher.first_name || ""} ${t.scope.teacher.last_name || ""}`.trim()
      : "") ||
    String(t.i.userRow?.full_name || "").trim() ||
    String(t.i.perms?.profile?.fullName || "").trim() ||
    "গেটে কর্তব্যরত উস্তাদ";

  return (
    <TeacherGateDutyClient
      todayDhaka={today}
      teacherName={teacherName}
      initialGatePasses={todayPasses}
    />
  );
}
