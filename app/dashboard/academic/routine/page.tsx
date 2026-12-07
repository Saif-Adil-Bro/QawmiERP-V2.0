import { createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { RoutineFilterWrapper } from "./RoutineClient";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function RoutinePage(props: {
  searchParams?: Promise<{ class_id?: string; type?: string }>;
}) {
  const params = props.searchParams ? (await props.searchParams) || {} : {};
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  let madrasaId: string | null = null;
  if (user) {
    madrasaId = await getAuthMadrasaId(supabase, user);
  }

  const madrasaInfo = await getMadrasaInfo();

  let classesQuery = supabase.from("classes").select("id, name").order("name", { ascending: true });
  if (madrasaId) {
    classesQuery = classesQuery.eq("madrasa_id", madrasaId);
  }
  const { data: classesData } = await classesQuery;
  const classes = classesData || [];

  const classId = params?.class_id || (classes?.[0]?.id || "");
  const routineType = params?.type || "Class";

  let routines: any[] = [];
  if (classId && madrasaId) {
    let q = supabase
      .from("routines")
      .select("*, classes(name), subjects(name), teachers(first_name, last_name)")
      .eq("madrasa_id", madrasaId)
      .eq("class_id", classId);

    if (routineType === "Class") {
      q = q.in("routine_type", ["Class", "OffDay"]);
    } else {
      q = q.eq("routine_type", routineType);
    }

    const { data } = await q.order("start_time", { ascending: true });
    routines = data || [];
  }

  return (
    <>
      <ModuleIntro />
      <RoutineFilterWrapper
      classes={classes}
      initialClassId={classId}
      initialType={routineType}
      initialRoutines={routines}
      madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
    />
    </>
  );
}
