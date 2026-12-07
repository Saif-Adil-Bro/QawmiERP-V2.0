import {teacherClass} from '@/lib/portal/teacher-entry';
import {childLogs} from '@/lib/portal/queries';
import {toDhakaDateString} from '@/lib/date-utils';
import {getMadrasaSyllabuses} from '@/lib/syllabus-server';
import KitabEntryClient from "./KitabEntryClient";
export const dynamic = 'force-dynamic';
export default async function Page({searchParams}:{searchParams:Promise<{class_id?:string;date?:string}>}) {
  const params = await searchParams;
  const t = await teacherClass(params.class_id);
  if (!t) return null;
  const {students,current,i,scope} = t;
  const classes = scope.classes;
  const classId = current?.id || '';
  const dateStr = params.date || toDhakaDateString();
  const madrasaId = i.tenant;
  const [logs, allSyllabuses] = await Promise.all([
    childLogs(i.db,madrasaId,'kitab_logs',students.map(s=>s.id),dateStr),
    getMadrasaSyllabuses(madrasaId).catch(() => []),
  ]);
  const classIds = new Set((classes || []).map((c: any) => c.id));
  const activeSyllabuses = (allSyllabuses || []).filter(
    (s) => s.status === "ACTIVE" && classIds.has(s.class_id)
  );
  const teacherId = scope.teacher?.id;
  return (
    <KitabEntryClient
      classes={classes || []}
      students={students}
      existingLogs={logs}
      currentClassId={classId}
      currentDate={dateStr}
      teacherId={teacherId}
      madrasaId={madrasaId}
      activeSyllabuses={activeSyllabuses}
    />
  );
}
