import { teacherRoles } from "@/lib/portal/rules";
import { hasRole } from "@/lib/portal/identity";
import {
  checkHifzRateLimit,
  parseHifzJsonBody,
  staffScope,
} from "@/lib/hifz/access";
import { writeHifz } from "@/lib/hifz/write";
import { EntryError } from "@/lib/hifz/entries";
import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { portalSnapshot } from "@/lib/portal/snapshot";
import { computePortalSnapshotEtag, matchesIfNoneMatch } from "@/lib/portal/etag";
import { privateResponseHeaders } from "@/lib/private-response";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, { allowPortalRoles: true });
  if (!auth.ok) return auth.response;
  const { ctx, adminClient: db } = auth;
  if (
    ctx.permCtx?.status !== "ACTIVE" ||
    ctx.userRow?.madrasa_id !== ctx.madrasaId
  )
    return mobileError("অনুমতি নেই।", 403, "FORBIDDEN");
  try {
    const requestedClassId = req.nextUrl.searchParams.get("class_id")?.trim() || null;
    const requestedStudentId = req.nextUrl.searchParams.get("student_id")?.trim() || null;
    const data = await portalSnapshot(
      {
        db,
        tenant: ctx.madrasaId,
        user: ctx.user,
        userRow: ctx.userRow,
        perms: ctx.permCtx,
      },
      "teacher",
      requestedStudentId,
    );
    if (!data) {
      return mobileError("অনুমতি নেই।", 403, "FORBIDDEN");
    }
    if (
      requestedClassId &&
      "classes" in data &&
      (!Array.isArray(data.classes) ||
        !data.classes.some((c: any) => c?.id === requestedClassId))
    ) {
      return mobileError("এই জামাতের তথ্য দেখার অনুমতি নেই।", 403, "FORBIDDEN");
    }
    const etag = computePortalSnapshotEtag({
      tenantId: ctx.madrasaId,
      userId: ctx.user?.id ?? ctx.userId ?? "",
      portal: "teacher",
      roles: [
        ctx.userRow?.role,
        ctx.role,
        ...(Array.isArray(ctx.roles) ? ctx.roles : []),
        ...(Array.isArray(ctx.permCtx?.roles) ? ctx.permCtx.roles : []),
      ],
      studentId: requestedStudentId,
      classId: requestedClassId,
      payload: data,
    });
    if (matchesIfNoneMatch(req.headers.get("if-none-match"), etag)) {
      return new Response(null, {
        status: 304,
        headers: { ...privateResponseHeaders, ETag: etag },
      });
    }
    const res = mobileSuccess(data, "Success", undefined, 200, req);
    res.headers.set("ETag", etag);
    return res;
  } catch (err) {
    console.error("Portal snapshot failed", err);
    return mobileError("পোর্টালের তথ্য লোড হয়নি।", 500, "READ_FAILED");
  }
}

/** Bearer-only clients use the same mutation contract as the WebView's cookie route. */
export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "hifz",
    requireWrite: true,
    allowPortalRoles: true,
    portalSyncOwner: "teacher",
  });
  if (!auth.ok) return auth.response;
  const { ctx, adminClient: db } = auth;
  if (
    ctx.permCtx?.status !== "ACTIVE" ||
    ctx.userRow.madrasa_id !== ctx.madrasaId
  )
    return mobileError("অনুমতি নেই।", 403);
  const i = {
    db,
    tenant: ctx.madrasaId,
    user: ctx.user,
    userRow: ctx.userRow,
    perms: ctx.permCtx,
  };
  if (!hasRole(i, teacherRoles))
    return mobileError("শিক্ষকের অনুমতি প্রয়োজন।", 403);

  const rate = checkHifzRateLimit(`mobile-portal-teacher:${ctx.madrasaId}:${ctx.user.id}`);
  if (!rate.allowed) {
    return mobileError(
      "অতিরিক্ত অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।",
      429,
      "RATE_LIMITED",
    );
  }

  try {
    const body = await parseHifzJsonBody(req);
    if (!body.current_class_id || body.current_class_id === "All")
      throw new EntryError("জামাত নির্বাচন করুন।");
    const c = await staffScope(i, body.current_class_id, undefined, "write");
    if (!c.roster.length) throw new EntryError("এই জামাতের অনুমতি নেই।", 403);
    return mobileSuccess(await writeHifz(c, body), "সংরক্ষিত");
  } catch (e) {
    return mobileError(
      e instanceof EntryError ? e.message : "হিফজ এন্ট্রি সংরক্ষণ হয়নি।",
      e instanceof EntryError ? e.status : 500,
    );
  }
}
