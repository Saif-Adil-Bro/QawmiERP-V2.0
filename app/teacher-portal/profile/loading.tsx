import { RouteSkeletonShell, DetailProfileSkeleton } from "@/components/common/PageSkeletons";

export default function TeacherProfileLoading() {
  return (
    <RouteSkeletonShell>
      <DetailProfileSkeleton routeLoading={false} />
    </RouteSkeletonShell>
  );
}
