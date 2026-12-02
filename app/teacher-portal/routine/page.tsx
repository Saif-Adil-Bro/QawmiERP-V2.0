import {webTeacher,teacherSchedule} from '@/lib/portal/identity';
import {portalHolidays} from '@/lib/portal/rules';
import {toDhakaDateString} from '@/lib/date-utils';
import {normalizeLiveSessions} from '@/lib/live-sessions';
import TeacherRoutineViewClient from './TeacherRoutineViewClient';
export default async function Page() {
  const t = await webTeacher(true); if (!t) return null;
  const {i,scope} = t;
  const userId = String(i.user?.id || '');
  const teacherId = scope.teacher?.id ? String(scope.teacher.id) : null;
  const allowedClassIds = new Set(
    (scope.classes || []).map((c: any) => String(c?.id || "")).filter(Boolean)
  );
  const allLive = normalizeLiveSessions(scope.meta?.live_sessions);
  const teacherLiveSessions = allLive.filter(
    (s) =>
      allowedClassIds.has(s.jamaat_id) ||
      s.created_by === userId ||
      (teacherId && s.teacher_id === teacherId)
  );
  const teacherClasses = (scope.classes || []).map((c: any) => ({
    id: String(c.id),
    name: String(c.name || c.id),
  }));
  return <TeacherRoutineViewClient schedule={await teacherSchedule(i,scope)} holidays={portalHolidays(scope.meta.academic_holidays,scope.classes)}
    teacherName={scope.display.name} teacherDesignation={scope.display.designation}
    liveSessions={teacherLiveSessions} teacherClasses={teacherClasses}
    teacherUserId={userId} teacherId={teacherId} todayDate={toDhakaDateString()} />;
}
