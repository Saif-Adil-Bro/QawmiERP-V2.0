import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
  type MobileAuthContext,
} from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { mobileLeavesBeforeCreate, presentMobileLeaveRow } from "@/lib/mobile-hr-guard";
import { teacherRoles } from "@/lib/portal/rules";

export const dynamic = "force-dynamic";

const TEACHER_ROLE_SET = new Set(teacherRoles);

function isActiveTeacher(ctx: MobileAuthContext) {
  if (!ctx.permCtx || ctx.permCtx.status !== "ACTIVE" || ctx.userRow?.madrasa_id !== ctx.madrasaId)
    return false;
  const roles = [ctx.role, ctx.userRow?.role, ...(ctx.roles || [])].map((r) =>
    String(r || "").toLowerCase()
  );
  return roles.some((r) => TEACHER_ROLE_SET.has(r));
}

/** Ids that identify the calling teacher on a leave row. */
function ownKeys(ctx: MobileAuthContext, store: Record<string, any>) {
  const keys = new Set<string>([ctx.userId]);
  const teacherId = ctx.userRow?.teacher_id;
  if (teacherId) keys.add(String(teacherId));
  const staff = (Array.isArray(store?.staff_members) ? store.staff_members : []).find(
    (s: any) =>
      s?.auth_user_id === ctx.userId ||
      (teacherId && (s?.id === teacherId || s?.legacy_id === teacherId))
  );
  if (staff?.id) keys.add(String(staff.id));
  return keys;
}

const FORBIDDEN = () => mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, { requireWrite: false, allowPortalRoles: true });
  if (!auth.ok) return auth.response;
  if (!isActiveTeacher(auth.ctx)) return FORBIDDEN();

  try {
    const { page, limit } = parsePagination(req);
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const keys = ownKeys(auth.ctx, store);
    const own = (Array.isArray(store.leave_applications) ? store.leave_applications : []).filter(
      (l: any) =>
        (!l?.madrasa_id || l.madrasa_id === auth.ctx.madrasaId) &&
        [l?.applicant_user_id, l?.applicant_id, l?.staff_id].some((k) => k && keys.has(String(k)))
    );
    const total = own.length;
    const start = (page - 1) * limit;
    return mobileSuccess(
      own.slice(start, start + limit).map((r: any) => presentMobileLeaveRow(r, auth.ctx)),
      "Success",
      { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      200,
      req
    );
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, { requireWrite: true, allowPortalRoles: true });
  if (!auth.ok) return auth.response;
  if (!isActiveTeacher(auth.ctx)) return FORBIDDEN();

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }
    const has = (f: string) => body[f] && String(body[f]).trim() !== "";
    if (!(has("from_date") || has("start_date")) || !(has("to_date") || has("end_date"))) {
      return mobileError("শুরুর ও শেষের তারিখ আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    const items: any[] = Array.isArray(store.leave_applications) ? store.leave_applications : [];
    const check = await mobileLeavesBeforeCreate({ body, ctx: auth.ctx, items, store });
    if (check?.error) return check.error;
    const { id: _i, madrasa_id: _m, ...safe } = (check?.item || body) as Record<string, any>;
    const now = new Date().toISOString();
    const item = {
      ...safe,
      id: `lv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      madrasa_id: auth.ctx.madrasaId,
      created_at: now,
      updated_at: now,
    };
    store.leave_applications = [item, ...items];
    if (!(await writeJsonStore(auth.ctx.madrasaId, "meta", store))) {
      return mobileError("তথ্য সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }
    return mobileSuccess(presentMobileLeaveRow(item, auth.ctx), "Created successfully", undefined, 201, req);
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
