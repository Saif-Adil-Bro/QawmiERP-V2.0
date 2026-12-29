import { SessionUnavailableError } from "@/lib/current-app-session";
import { webIdentity } from "@/lib/portal/identity";
import { portalSnapshot } from "@/lib/portal/snapshot";
import { computePortalSnapshotEtag, matchesIfNoneMatch } from "@/lib/portal/etag";
import { privateResponseHeaders as headers } from "@/lib/private-response";

export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const i = await webIdentity(true);
    if (!i) return new Response(null, { status: 401, headers });
    const q = new URL(req.url).searchParams,
      portal = q.get("portal");
    if (portal !== "student" && portal !== "teacher")
      return new Response(null, { status: 400, headers });
    const requestedStudentId = q.get("student_id")?.trim() || null;
    const requestedClassId = q.get("class_id")?.trim() || null;
    const data = await portalSnapshot(i, portal, requestedStudentId);
    if (!data) return new Response(null, { status: 403, headers });
    if (
      portal === "student" &&
      requestedStudentId &&
      "active_student" in data &&
      (!data.active_student || data.active_student.id !== requestedStudentId)
    ) {
      return new Response(null, { status: 403, headers });
    }
    if (
      portal === "teacher" &&
      requestedClassId &&
      "classes" in data &&
      (!Array.isArray(data.classes) ||
        !data.classes.some((c: any) => c?.id === requestedClassId))
    ) {
      return new Response(null, { status: 403, headers });
    }

    const etag = computePortalSnapshotEtag({
      tenantId: i.tenant,
      userId: i.user?.id ?? "",
      portal,
      roles: [
        i.userRow?.role,
        i.perms?.role,
        ...(Array.isArray(i.perms?.roles) ? i.perms.roles : []),
      ],
      studentId: requestedStudentId,
      classId: requestedClassId,
      payload: data,
    });
    const responseHeaders = { ...headers, ETag: etag };
    if (matchesIfNoneMatch(req.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers: responseHeaders });
    }
    return Response.json({ data }, { headers: responseHeaders });
  } catch (err) {
    return new Response(null, {
      status: err instanceof SessionUnavailableError ? 503 : 500,
      headers,
    });
  }
}
