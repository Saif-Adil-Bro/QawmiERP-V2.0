import { matchesSyncOwner, teacherClass } from "@/lib/portal/teacher-entry";
import { authorizeApi } from "@/lib/api-auth";
import { EntryError } from "@/lib/hifz/entries";
import { writeHifz } from "@/lib/hifz/write";
import {
  checkHifzRateLimit,
  collectIdentityRoles,
  HIFZ_ADMIN_TIER_ROLES,
  parseHifzJsonBody,
} from "@/lib/hifz/access";
import {
  filterStudentsByModuleScope,
  getModuleClassScope,
  HIFZ_OUT_OF_SCOPE_ERROR_BN,
  isClassInModuleScope,
} from "@/lib/module-scope";
import { revalidatePath } from "next/cache";
import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  try {
    if (!(await matchesSyncOwner(req)))
      return NextResponse.json(
        { error: "সিঙ্ক অ্যাকাউন্ট বদলেছে।", code: "OWNER_CHANGED" },
        { status: 409 },
      );
    const auth = await authorizeApi("hifz");
    if (!auth.ok) return auth.response;

    const rate = checkHifzRateLimit(`save-hifz:${auth.ctx.madrasaId}:${auth.ctx.userId}`);
    if (!rate.allowed) {
      return NextResponse.json(
        { error: "অতিরিক্ত অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।" },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
      );
    }

    const body = await parseHifzJsonBody(req);
    if (!body?.current_class_id) throw new EntryError("জামাত নির্বাচন করুন।");
    const t = await teacherClass(body.current_class_id);
    if (
      !t?.current ||
      t.i.tenant !== auth.ctx.madrasaId ||
      t.current.id !== body.current_class_id
    )
      throw new EntryError("এই জামাতের অনুমতি নেই।", 403);

    // Fail-closed on module-class-scope lookup failure
    let hifzScope: string[] | null;
    try {
      hifzScope = await getModuleClassScope(t.i.tenant, "hifz", true);
    } catch {
      throw new EntryError(
        "হিফজ জামাত স্কোপ যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
        503,
      );
    }
    if (!isClassInModuleScope(body.current_class_id, hifzScope)) {
      throw new EntryError(HIFZ_OUT_OF_SCOPE_ERROR_BN, 403);
    }

    const roles = collectIdentityRoles(t.i);
    const data = await writeHifz(
      {
        db: t.i.db,
        tenant: t.i.tenant,
        actor: t.i.user.id,
        teacherId: t.scope.teacher?.id,
        roster: filterStudentsByModuleScope(t.students, hifzScope),
        legacy: t.scope.meta.student_profiles,
        roles,
        permissions: t.i.perms.summary.effectivePermissions || [],
        deniedPermissions: t.i.perms.summary.deniedPermissions || [],
        isAdminTier: roles.some((r) => HIFZ_ADMIN_TIER_ROLES.includes(r)),
      },
      body,
    );
    for (const path of [
      "/dashboard/hifz",
      "/teacher-portal/hifz",
      "/portal/academic",
      "/portal",
      "/teacher-portal",
    ])
      revalidatePath(path);
    return NextResponse.json({
      success: true,
      count: Array.isArray(data) ? data.length : 1,
      data,
    });
  } catch (e) {
    if (!(e instanceof EntryError)) console.error("Hifz write failed", e);
    return NextResponse.json(
      {
        error:
          e instanceof EntryError
            ? e.message
            : "সংরক্ষণ হয়নি। আবার চেষ্টা করুন।",
      },
      { status: e instanceof EntryError ? e.status : 500 },
    );
  }
}
