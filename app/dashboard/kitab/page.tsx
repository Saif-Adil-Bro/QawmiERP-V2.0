import { getKitabStudents, getAllRecentKitabLogs } from "@/app/actions/kitab";
import { getKitabIncludeHifzAction } from "@/app/actions/module-scope";
import { getAuthMadrasaId, getClasses } from "@/app/actions/students";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import { getMadrasaSyllabuses } from "@/lib/syllabus-server";
import KitabDashboardClient from "@/components/kitab/KitabDashboardClient";

export default async function KitabPage() {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;

  const [students, logs, classes, allSyllabuses, kitabScope] = await Promise.all([
    getKitabStudents(madrasaId || undefined),
    getAllRecentKitabLogs(100),
    getClasses(),
    madrasaId ? getMadrasaSyllabuses(madrasaId).catch(() => []) : Promise.resolve([]),
    getKitabIncludeHifzAction().catch(() => ({ includeHifz: false, canEdit: false })),
  ]);

  const activeSyllabuses = (allSyllabuses || []).filter((s) => s.status === "ACTIVE");

  return (
    <KitabDashboardClient
      students={students}
      logs={logs}
      classes={classes}
      activeSyllabuses={activeSyllabuses}
      initialIncludeHifz={kitabScope.includeHifz}
      canEditKitabSettings={kitabScope.canEdit}
    />
  );
}

