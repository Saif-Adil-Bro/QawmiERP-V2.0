import { createClient, createAdminClient } from "@/lib/supabase/server";
import { getKitabLogs } from "@/app/actions/kitab";
import { getMadrasaSyllabuses } from "@/lib/syllabus-server";
import StudentKitabLogsClient from "@/components/kitab/StudentKitabLogsClient";

export default async function StudentKitabLogsPage({ params }: { params: Promise<{ studentId: string }> }) {
  const resolvedParams = await params;
  const studentId = resolvedParams.studentId;
  const supabase = await createClient();

  let { data: student } = await supabase
    .from("students")
    .select("*, classes(*)")
    .eq("id", studentId)
    .maybeSingle();

  if (!student) {
    try {
      const admin = await createAdminClient();
      const { data: aStudent } = await admin
        .from("students")
        .select("*, classes(*)")
        .eq("id", studentId)
        .maybeSingle();
      student = aStudent;
    } catch {
      // ignore
    }
  }

  if (!student) {
    return <div className="p-8 text-center text-red-500 font-bold">শিক্ষার্থী পাওয়া যায়নি।</div>;
  }

  const [logs, allSyllabuses] = await Promise.all([
    getKitabLogs(studentId, 50),
    student.madrasa_id ? getMadrasaSyllabuses(student.madrasa_id).catch(() => []) : Promise.resolve([]),
  ]);

  const activeSyllabuses = (allSyllabuses || []).filter(
    (s) => s.status === "ACTIVE" && (!student.class_id || s.class_id === student.class_id)
  );

  return (
    <StudentKitabLogsClient
      student={student}
      logs={logs}
      activeSyllabuses={activeSyllabuses}
    />
  );
}
