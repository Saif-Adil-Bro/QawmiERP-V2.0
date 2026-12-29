import { Suspense } from "react";
import { getStudents, getClasses } from "@/app/actions/students";
import { getAcademicSessions, getCurrentSession } from "@/app/actions/sessions";
import { getMadrasaInfo, toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import StudentsListClient from "./StudentsListClient";
import ModuleIntro from "@/components/common/ModuleIntro";
import {
  FilterBarSkeleton,
  PageHeaderSkeleton,
  StatCardsSkeleton,
  TableSkeleton,
} from "@/components/common/PageSkeletons";

export const metadata = {
  title: "শিক্ষার্থী তালিকা | QawmiERP",
};

async function StudentsListSection() {
  const [allStudents, classes, sessions, currentSession, madrasaInfo] = await Promise.all([
    getStudents({ listProjection: true }),
    getClasses(),
    getAcademicSessions(),
    getCurrentSession(),
    getMadrasaInfo(),
  ]);

  return (
    <StudentsListClient
      initialStudents={allStudents || []}
      classes={classes || []}
      sessions={sessions || []}
      currentSession={currentSession || null}
      madrasaInfo={toPublicMadrasaInfo(madrasaInfo)}
    />
  );
}

export default function StudentsPage() {
  return (
    <>
      <ModuleIntro />
      <Suspense
        fallback={
          <div data-route-loading="true" className="space-y-6">
            <PageHeaderSkeleton actions={2} routeLoading={false} />
            <StatCardsSkeleton count={4} routeLoading={false} />
            <FilterBarSkeleton filters={3} routeLoading={false} />
            <TableSkeleton rows={8} columns={6} showAvatar routeLoading={false} />
          </div>
        }
      >
        <StudentsListSection />
      </Suspense>
    </>
  );
}
