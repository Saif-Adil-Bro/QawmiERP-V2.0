import { Suspense } from "react";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import IdCardClient from "./IdCardClient";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import { getIdCardsData } from "@/app/actions/id-card-management";
import { getStudents, getAuthMadrasaId } from "@/app/actions/students";
import { getStaffRoster } from "@/app/actions/staff";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  CardGridSkeleton,
  FilterBarSkeleton,
  StatCardsSkeleton,
} from "@/components/common/PageSkeletons";

export const metadata = {
  title: "আইডি কার্ড ও ডিজিটাল আইডি সিস্টেম | QawmiERP",
};

async function IdCardsWorkspaceSection({
  searchParams,
}: {
  searchParams?: Promise<{ class_id?: string; user_type?: string; status?: string; search?: string }>;
}) {
  const params = searchParams ? (await searchParams) || {} : {};
  const supabase = await createClient();
  const madrasaInfo = await getMadrasaInfo();

  const { data: classes } = await supabase.from("classes").select("id, name").order("name");

  const classId = params?.class_id;
  const userType = params?.user_type || "Student";
  const status = params?.status || "ALL";
  const search = params?.search || "";

  // Fetch all registered ID cards and statistics
  const idCardData = await getIdCardsData({
    class_id: classId,
    status: status,
    search: search,
  });

  // Fetch student records for issue/reissue modals
  const students = await getStudents();

  const user = await getAuthUser(supabase);
  let madrasaId: string | null = null;
  if (user) {
    madrasaId = await getAuthMadrasaId(supabase, user);
  }

  let users = [];
  if (userType === "Student" && classId && classId !== "ALL") {
    let q = supabase.from("students").select("*, classes(name)").eq("class_id", classId);
    if (madrasaId) q = q.eq("madrasa_id", madrasaId);
    const { data } = await q;
    users = data || [];
  } else if (userType === "Teacher") {
    users=await getStaffRoster();
  } else if (userType === "Student") {
    let q = supabase.from("students").select("*, classes(name)").limit(20);
    if (madrasaId) q = q.eq("madrasa_id", madrasaId);
    const { data } = await q;
    users = data || [];
  }

  return (
    <IdCardClient
      initialData={idCardData}
      allStudents={students}
      classes={classes || []}
      users={users}
      userType={userType}
      madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
    />
  );
}

export default function IdCardsPage(props: {
  searchParams?: Promise<{ class_id?: string; user_type?: string; status?: string; search?: string }>;
}) {
  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <ModuleIntro />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 print:hidden">
        <div>
          <h1 className="text-2xl font-black text-slate-900 tracking-tight">স্টুডেন্ট আইডি কার্ড ও কিউআর সিস্টেম</h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            ডিজিটাল ও প্রিন্ট আইডি কার্ড তৈরি, লাইফসাইকেল ম্যানেজমেন্ট, বাল্ক জেনারেটর এবং কিউআর কোড ভেরিফিকেশন
          </p>
        </div>
      </div>

      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-5">
            <StatCardsSkeleton count={4} routeLoading={false} />
            <FilterBarSkeleton filters={3} routeLoading={false} />
            <CardGridSkeleton count={6} columns={3} tall routeLoading={false} />
          </div>
        }
      >
        <IdCardsWorkspaceSection searchParams={props.searchParams} />
      </Suspense>
    </div>
  );
}
