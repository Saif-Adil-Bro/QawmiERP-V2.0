import { webTeacher } from "@/lib/portal/identity";
import { toDhakaDateString } from "@/lib/date-utils";
import { getTeacherTodayGatePasses } from "@/app/actions/child-safety";
import TeacherGateDutyClient from "./TeacherGateDutyClient";

export const dynamic = "force-dynamic";

export default async function TeacherGateDutyPage() {
  const t = await webTeacher(true);
  if (!t || !t.i?.tenant) return null;

  const today = toDhakaDateString();
  const todayPasses = await getTeacherTodayGatePasses();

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
