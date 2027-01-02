import { NextResponse } from "next/server";
import {
  mobileError,
  type MobileAuthContext,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import { salaryAccess } from "@/lib/finance/staff-access";
import {
  ALL_PERMISSION_IDS,
  DEFAULT_SYSTEM_ROLES,
  type DataScope,
} from "@/lib/permissions";
import { MODULE_POLICIES, type ModuleKey } from "@/lib/action-authorization";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { getMadrasaMetadata } from "@/lib/sessions";
import { toDhakaDateString } from "@/lib/date-utils";
import { attendanceStatuses } from "@/lib/portal/rules";
import { canViewUnmaskedField, maskPhoneNumber } from "@/lib/pii-masking";
import { verifyStepUpToken } from "@/lib/step-up-auth";

export const MOBILE_ALLOWED_USER_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "teacher",
  "hifz_teacher",
  "hifz_supervisor",
  "exam_manager",
  "attendance_manager",
  "office_staff",
  "hr_manager",
  "accountant",
  "hostel_manager",
  "library_manager",
  "librarian",
  "parent",
  "student",
  "staff",
]);

const SYSTEM_ROLE_ID_SET = new Set(DEFAULT_SYSTEM_ROLES.map((r) => r.id));
const ALL_PERMISSION_ID_SET = new Set(ALL_PERMISSION_IDS);
const VALID_DATA_SCOPES = new Set<DataScope>([
  "ALL",
  "OWN",
  "ASSIGNED",
  "DEPARTMENT",
  "CLASS",
  "LINKED",
  "SELF",
]);

const FORBIDDEN_USER_PATCH_FIELDS = new Set([
  "is_platform_admin",
  "student_id",
  "teacher_id",
  "branch_id",
  "multi_branch_access",
  "branch",
  "multi_branch",
  "madrasa_id",
  "email",
]);

const ALLOWED_USER_PATCH_FIELDS = new Set(["full_name", "phone", "role"]);

const FORBIDDEN_STAFF_PATCH_FIELDS = new Set([
  "salary",
  "status",
  "auth_user_id",
  "auth_role",
  "leave_balance",
  "id_card",
  "audit_logs",
  "employment_history",
  "staff_id_code",
  "madrasa_id",
  "nid_number",
  "bank_account_no",
  "bank_name",
  "bank_branch",
]);

const FORBIDDEN_LEAVE_CLIENT_FIELDS = new Set([
  "status",
  "reviewed_by",
  "reviewed_at",
  "review_reason",
  "reviewed_by_user_id",
  "approved_by",
  "rejected_by",
]);

function ctxRoles(ctx?: MobileAuthContext): string[] {
  if (!ctx) return [];
  return Array.from(new Set([ctx.role, ...(ctx.roles || [])].map((r) => String(r || "").toLowerCase()).filter(Boolean)));
}

function isSuperAdminCtx(ctx?: MobileAuthContext): boolean {
  return ctxRoles(ctx).includes("super_admin");
}

function isAdminTrioCtx(ctx?: MobileAuthContext): boolean {
  const roles = ctxRoles(ctx);
  return roles.some((r) => ["super_admin", "admin", "muhtamim"].includes(r));
}

function isHrOrAdminCtx(ctx?: MobileAuthContext): boolean {
  const roles = ctxRoles(ctx);
  const perms = ctx?.permissions || [];
  return (
    roles.some((r) => ["super_admin", "admin", "muhtamim", "naib_muhtamim", "hr_manager"].includes(r)) ||
    perms.includes("staff.leave.approve") ||
    perms.includes("leave.approve")
  );
}

// ── 1. Mobile Users beforeWrite / afterUpdate ────────────────────────────────

export const mobileUsersBeforeWrite: MobileWriteCheck = async ({
  db,
  tenant,
  actor,
  ctx,
  id,
  operation,
  payload,
}) => {
  if (operation === "create") {
    return mobileError(
      "মোবাইল জেনেরিক এন্ডপয়েন্ট দিয়ে সরাসরি ইউজার তৈরি করা যাবে না। ইউজার তৈরি ডোমেইন API ব্যবহার করুন।",
      405,
      "DIRECT_USER_CREATE_FORBIDDEN"
    );
  }

  if (operation === "delete") {
    if (!id) return mobileError("ইউজার আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    if (id === actor) {
      return mobileError("নিজের অ্যাকাউন্ট মুছে ফেলা যাবে না।", 403, "SELF_DELETE_FORBIDDEN");
    }
    const { data: target } = await db
      .from("users")
      .select("id, role")
      .eq("id", id)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (!target) return mobileError("ইউজার পাওয়া যায়নি।", 404, "NOT_FOUND");
    if (String(target.role || "").toLowerCase() === "super_admin" && !isSuperAdminCtx(ctx)) {
      return mobileError("সুপার অ্যাডমিন অ্যাকাউন্ট কেবল সুপার অ্যাডমিন মুছতে পারেন।", 403, "FORBIDDEN");
    }
    const lastCheck = await checkMobileLastAdmin(db, tenant, id, null);
    if (lastCheck) return lastCheck;
    return undefined;
  }

  // operation === "update"
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_USER_PATCH_FIELDS.has(key) || !ALLOWED_USER_PATCH_FIELDS.has(key)) {
      return mobileError(
        `এই ফিল্ডটি সরাসরি পরিবর্তন করার অনুমতি নেই: ${key}`,
        403,
        "FORBIDDEN_FIELD"
      );
    }
  }

  if (Object.keys(payload).length === 0) {
    return mobileError("আপডেট করার মতো কোনো বৈধ ফিল্ড পাওয়া যায়নি।", 400, "VALIDATION_ERROR");
  }

  if (payload.role !== undefined) {
    const nextRole = String(payload.role || "").trim().toLowerCase();
    if (!nextRole || !MOBILE_ALLOWED_USER_ROLES.has(nextRole)) {
      return mobileError("অবৈধ রোল নির্বাচন করা হয়েছে।", 400, "INVALID_ROLE");
    }

    const canChangeRole =
      isAdminTrioCtx(ctx) || Boolean(ctx?.permissions?.includes("role.assign"));
    if (!canChangeRole) {
      return mobileError("রোল পরিবর্তনের জন্য role.assign অনুমতি আবশ্যক।", 403, "PERMISSION_DENIED");
    }

    if (id && id === actor) {
      return mobileError("নিজের রোল নিজে পরিবর্তন করা যাবে না।", 403, "SELF_ROLE_CHANGE_FORBIDDEN");
    }

    const { data: target } = await db
      .from("users")
      .select("id, role")
      .eq("id", id || "")
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (!target) return mobileError("ইউজার পাওয়া যায়নি।", 404, "NOT_FOUND");

    const actorSuper = isSuperAdminCtx(ctx);
    const currentRole = String(target.role || "").toLowerCase();
    if ((nextRole === "super_admin" || currentRole === "super_admin") && !actorSuper) {
      return mobileError(
        "সুপার অ্যাডমিন রোল প্রদান বা পরিবর্তন কেবল সুপার অ্যাডমিন করতে পারেন।",
        403,
        "SUPER_ADMIN_ONLY"
      );
    }

    if (nextRole !== currentRole && id) {
      const lastCheck = await checkMobileLastAdmin(db, tenant, id, nextRole);
      if (lastCheck) return lastCheck;
    }

    payload.role = nextRole;
  }

  return undefined;
};

export async function mobileUsersAfterUpdate(row: any, ctx: MobileAuthContext) {
  if (!row?.id || !row?.role) return true;
  try {
    const secStore = await readJsonStore(ctx.madrasaId, "security");
    const profiles = { ...(secStore?.user_security_profiles || {}) };
    if (profiles[row.id]) {
      const prevRole = String(profiles[row.id].primaryRole || "").toLowerCase();
      const nextRole = String(row.role || "").toLowerCase();
      if (prevRole !== nextRole) {
        profiles[row.id] = {
          ...profiles[row.id],
          primaryRole: nextRole,
          roles: [nextRole],
          directPermissions: [],
          temporaryPermissions: [],
        };
        return await writeJsonStore(ctx.madrasaId, "security", {
          ...secStore,
          user_security_profiles: profiles,
        });
      }
    }
    return true;
  } catch {
    return false;
  }
}

async function checkMobileLastAdmin(
  db: any,
  tenant: string,
  targetId: string,
  nextRole: string | null
): Promise<NextResponse | undefined> {
  const { data: users, error } = await db
    .from("users")
    .select("id, role")
    .eq("madrasa_id", tenant);
  if (error || !Array.isArray(users)) {
    return mobileError("প্রশাসনিক অ্যাকাউন্ট যাচাই করা যায়নি।", 500, "INTERNAL_ERROR");
  }
  const target = users.find((u: any) => u.id === targetId);
  if (!target) return undefined;
  const cur = String(target.role || "").toLowerCase();
  if (cur === "super_admin" && nextRole !== "super_admin") {
    const others = users.filter(
      (u: any) => u.id !== targetId && String(u.role || "").toLowerCase() === "super_admin"
    );
    if (others.length === 0) {
      return mobileError("সর্বশেষ সুপার অ্যাডমিনকে মুছে ফেলা বা অবনমন করা যাবে না।", 400, "LAST_ADMIN");
    }
  }
  if ((cur === "super_admin" || cur === "admin") && nextRole !== "super_admin" && nextRole !== "admin") {
    const others = users.filter(
      (u: any) =>
        u.id !== targetId &&
        ["super_admin", "admin"].includes(String(u.role || "").toLowerCase())
    );
    if (others.length === 0) {
      return mobileError("সর্বশেষ অ্যাডমিনকে মুছে ফেলা বা অবনমন করা যাবে না।", 400, "LAST_ADMIN");
    }
  }
  return undefined;
}

// ── 2. Mobile Roles Validation ───────────────────────────────────────────────

export function validateMobileCustomRoleCreate(
  body: Record<string, any>,
  existingCustomRoles: any[],
  ctx: MobileAuthContext
): { ok: true; role: Record<string, any> } | { ok: false; response: NextResponse } {
  const name = String(body?.name || "").trim();
  if (!name) {
    return { ok: false, response: mobileError("রোলের নাম আবশ্যক।", 400, "VALIDATION_ERROR") };
  }

  const requestedId = typeof body?.id === "string" ? body.id.trim() : "";
  if (requestedId) {
    if (SYSTEM_ROLE_ID_SET.has(requestedId) || MOBILE_ALLOWED_USER_ROLES.has(requestedId.toLowerCase())) {
      return {
        ok: false,
        response: mobileError(
          "সিস্টেম রোলের আইডি দিয়ে কাস্টম রোল তৈরি করা যাবে না।",
          400,
          "SYSTEM_ROLE_ID_FORBIDDEN"
        ),
      };
    }
    if (
      existingCustomRoles.some(
        (r: any) => String(r?.id || "").toLowerCase() === requestedId.toLowerCase()
      )
    ) {
      return {
        ok: false,
        response: mobileError("এই আইডি দিয়ে ইতিমধ্যে একটি কাস্টম রোল রয়েছে।", 409, "DUPLICATE_ROLE_ID"),
      };
    }
  }

  if (!Array.isArray(body?.permissions) || body.permissions.length === 0) {
    return {
      ok: false,
      response: mobileError("কমপক্ষে একটি বৈধ পারমিশন আবশ্যক।", 400, "VALIDATION_ERROR"),
    };
  }

  const cleanPerms: string[] = [];
  for (const p of body.permissions) {
    if (typeof p !== "string" || !ALL_PERMISSION_ID_SET.has(p)) {
      return {
        ok: false,
        response: mobileError(`অবৈধ পারমিশন আইডি: ${String(p)}`, 400, "INVALID_PERMISSION"),
      };
    }
    if (!cleanPerms.includes(p)) cleanPerms.push(p);
  }

  if (!isSuperAdminCtx(ctx)) {
    const actorPermSet = new Set(ctx.permissions || []);
    const excess = cleanPerms.filter((p) => !actorPermSet.has(p));
    if (excess.length > 0) {
      return {
        ok: false,
        response: mobileError(
          `নিজের অনুমতির বাইরে পারমিশন যোগ করা যাবে না (${excess.slice(0, 3).join(", ")})।`,
          403,
          "PRIVILEGE_ESCALATION_DENIED"
        ),
      };
    }
  }

  const cleanDenied: string[] = [];
  if (body.deniedPermissions !== undefined) {
    if (!Array.isArray(body.deniedPermissions)) {
      return {
        ok: false,
        response: mobileError("deniedPermissions অবশ্যই তালিকা হতে হবে।", 400, "VALIDATION_ERROR"),
      };
    }
    for (const p of body.deniedPermissions) {
      if (typeof p !== "string" || !ALL_PERMISSION_ID_SET.has(p)) {
        return {
          ok: false,
          response: mobileError(`অবৈধ নিষিদ্ধ পারমিশন আইডি: ${String(p)}`, 400, "INVALID_PERMISSION"),
        };
      }
      if (!cleanDenied.includes(p)) cleanDenied.push(p);
    }
  }

  const defaultDataScope = (body.defaultDataScope || "ALL") as DataScope;
  if (!VALID_DATA_SCOPES.has(defaultDataScope)) {
    return {
      ok: false,
      response: mobileError("অবৈধ ডেটা স্কোপ।", 400, "VALIDATION_ERROR"),
    };
  }

  const generatedId = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const nowIso = new Date().toISOString();
  return {
    ok: true,
    role: {
      id: generatedId,
      name,
      nameEn: typeof body.nameEn === "string" && body.nameEn.trim() ? body.nameEn.trim() : name,
      description:
        typeof body.description === "string" && body.description.trim()
          ? body.description.trim()
          : "কাস্টম নির্ধারিত রোল",
      isSystem: false,
      isCustom: true,
      colorBg: typeof body.colorBg === "string" ? body.colorBg : "bg-emerald-100",
      colorText: typeof body.colorText === "string" ? body.colorText : "text-emerald-800",
      defaultDataScope,
      permissions: cleanPerms,
      deniedPermissions: cleanDenied,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

// ── 3. Mobile Staff Projection & Write Guard ─────────────────────────────────

export function presentMobileStaffRow(row: any, ctx: MobileAuthContext) {
  if (!row || typeof row !== "object") return row;
  const canSeeSalary = salaryAccess(
    {
      allowed: true,
      roles: ctxRoles(ctx),
      permissions: ctx.permissions || [],
    },
    "read"
  );

  const personal = row.personal && typeof row.personal === "object"
    ? (() => {
        const { nid_number: _nid, ...rest } = row.personal;
        return rest;
      })()
    : undefined;

  const idCard = row.id_card && typeof row.id_card === "object"
    ? (() => {
        const { verification_token: _tok, ...rest } = row.id_card;
        return rest;
      })()
    : undefined;

  const safeSalary =
    canSeeSalary && row.salary && typeof row.salary === "object"
      ? (() => {
          const {
            bank_account_no: _ba,
            bank_name: _bn,
            bank_branch: _bb,
            ...rest
          } = row.salary;
          return rest;
        })()
      : undefined;

  const safeHistory = Array.isArray(row.employment_history)
    ? row.employment_history.map((h: any) => {
        if (canSeeSalary) return h;
        const { previous_salary: _ps, new_salary: _ns, ...rest } = h || {};
        return rest;
      })
    : undefined;

  const {
    salary: _rawSalary,
    nid_number: _topNid,
    bank_account_no: _topBank,
    bank_name: _topBankName,
    bank_branch: _topBankBranch,
    verification_token: _topToken,
    audit_logs: _auditLogs,
    documents: _docs,
    auth_user_id: _authUid,
    ...rest
  } = row;

  return {
    ...rest,
    ...(personal ? { personal } : {}),
    ...(idCard ? { id_card: idCard } : {}),
    ...(safeHistory ? { employment_history: safeHistory } : {}),
    ...(canSeeSalary
      ? safeSalary
        ? { salary: safeSalary }
        : {}
      : { salary_hidden: true }),
  };
}

export async function mobileStaffBeforeCreate(input: {
  body: Record<string, any>;
  ctx: MobileAuthContext;
}) {
  const { body } = input;
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_STAFF_PATCH_FIELDS.has(key)) {
      return {
        error: mobileError(
          `স্টাফ তৈরিতে এই ফিল্ডটি অনুমোদিত নয়: ${key}`,
          403,
          "FORBIDDEN_FIELD"
        ),
      };
    }
  }
  const allowed: Record<string, any> = {};
  for (const key of ["full_name", "name", "phone", "designation", "department", "category", "personal", "contact", "academic", "responsibilities"]) {
    if (body[key] !== undefined) allowed[key] = body[key];
  }
  if (allowed.personal && typeof allowed.personal === "object") {
    const { nid_number: _nid, ...safePersonal } = allowed.personal;
    allowed.personal = safePersonal;
  }
  return { item: allowed };
}

export async function mobileStaffBeforeUpdate(input: {
  body: Record<string, any>;
}) {
  const { body } = input;
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_STAFF_PATCH_FIELDS.has(key)) {
      return {
        error: mobileError(
          `জেনেরিক PATCH দিয়ে "${key}" পরিবর্তন করা নিষিদ্ধ।`,
          403,
          "FORBIDDEN_FIELD"
        ),
      };
    }
  }
  if (body.employment && typeof body.employment === "object") {
    if ("status" in body.employment || "staff_id_code" in body.employment) {
      return {
        error: mobileError(
          "জেনেরিক PATCH দিয়ে employment.status বা staff_id_code পরিবর্তন করা নিষিদ্ধ।",
          403,
          "FORBIDDEN_FIELD"
        ),
      };
    }
  }
  if (body.personal && typeof body.personal === "object" && "nid_number" in body.personal) {
    return {
      error: mobileError("জেনেরিক PATCH দিয়ে NID পরিবর্তন করা নিষিদ্ধ।", 403, "FORBIDDEN_FIELD"),
    };
  }

  const allowedKeys = new Set([
    "full_name",
    "name",
    "phone",
    "designation",
    "department",
    "category",
    "personal",
    "contact",
    "employment",
    "academic",
    "responsibilities",
  ]);
  const patch: Record<string, any> = {};
  for (const [k, v] of Object.entries(body)) {
    if (!allowedKeys.has(k)) {
      return {
        error: mobileError(`অঅনুমোদিত ফিল্ড: ${k}`, 403, "FORBIDDEN_FIELD"),
      };
    }
    patch[k] = v;
  }
  return { patch };
}

export async function mobileStaffBeforeDelete(input: {
  id: string;
  existing: any;
  store: Record<string, any>;
}) {
  const payroll: any[] = Array.isArray(input.store?.staff_salary_records)
    ? input.store.staff_salary_records
    : [];
  const hasPayroll = payroll.some(
    (r: any) =>
      (r?.staff_id === input.id || (input.existing?.legacy_id && r?.staff_id === input.existing.legacy_id)) &&
      (r?.status === "PAID" || Boolean(r?.expense_id) || Boolean(r?.finance_drafted))
  );
  if (hasPayroll) {
    return mobileError(
      "পেরোল রেকর্ড থাকা কর্মীকে মুছে ফেলা যাবে না। অনুগ্রহ করে আর্কাইভ করুন।",
      400,
      "PAYROLL_LINKED_STAFF"
    );
  }
  return undefined;
}

// ── 4. Mobile Teachers & Teacher-Subjects Guards ─────────────────────────────

const ALLOWED_TEACHER_CREATE_FIELDS = new Set([
  "madrasa_id",
  "first_name",
  "last_name",
  "phone",
  "email",
  "designation",
]);

const ALLOWED_TEACHER_UPDATE_FIELDS = new Set([
  "first_name",
  "last_name",
  "phone",
  "designation",
]);

export const mobileTeachersBeforeWrite: MobileWriteCheck = async ({
  operation,
  payload,
}) => {
  if (operation === "delete") return undefined;

  if ("auth_user_id" in payload) {
    return mobileError("auth_user_id সরাসরি পরিবর্তন করা নিষিদ্ধ।", 403, "FORBIDDEN_FIELD");
  }
  if (operation === "update" && "email" in payload) {
    return mobileError("শিক্ষকের ইমেইল জেনেরিক PATCH দিয়ে পরিবর্তন করা নিষিদ্ধ।", 403, "FORBIDDEN_FIELD");
  }

  const allowed =
    operation === "create" ? ALLOWED_TEACHER_CREATE_FIELDS : ALLOWED_TEACHER_UPDATE_FIELDS;
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) {
      return mobileError(`অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD");
    }
  }
  return undefined;
};

export const mobileTeacherSubjectsBeforeWrite: MobileWriteCheck = async ({
  db,
  tenant,
  operation,
  payload,
}) => {
  if (operation !== "create") return undefined;
  const teacherId = String(payload.teacher_id || "").trim();
  const classId = String(payload.class_id || "").trim();
  const subjectId = String(payload.subject_id || "").trim();

  if (!teacherId || !classId || !subjectId) {
    return mobileError("teacher_id, class_id এবং subject_id আবশ্যক।", 400, "VALIDATION_ERROR");
  }

  const [teacherRes, classRes, subjectRes, dupRes] = await Promise.all([
    db.from("teachers").select("id").eq("id", teacherId).eq("madrasa_id", tenant).maybeSingle(),
    db.from("classes").select("id").eq("id", classId).eq("madrasa_id", tenant).maybeSingle(),
    db.from("subjects").select("id").eq("id", subjectId).eq("madrasa_id", tenant).maybeSingle(),
    db
      .from("teacher_subjects")
      .select("id")
      .eq("madrasa_id", tenant)
      .eq("teacher_id", teacherId)
      .eq("class_id", classId)
      .eq("subject_id", subjectId)
      .maybeSingle(),
  ]);

  if (!teacherRes.data) {
    return mobileError("নির্বাচিত শিক্ষক এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH");
  }
  if (!classRes.data) {
    return mobileError("নির্বাচিত জামাত এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH");
  }
  if (!subjectRes.data) {
    return mobileError("নির্বাচিত বিষয় এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH");
  }
  if (dupRes.data) {
    return mobileError("এই শিক্ষকের জন্য একই জামাত ও বিষয় ইতিমধ্যে নির্ধারিত রয়েছে।", 409, "DUPLICATE_ASSIGNMENT");
  }

  for (const key of Object.keys(payload)) {
    if (!["madrasa_id", "teacher_id", "class_id", "subject_id"].includes(key)) {
      delete payload[key];
    }
  }
  return undefined;
};

// ── 5. Mobile Leaves Guard (Unified with Web Rules) ──────────────────────────

function parseIsoDateYmd(value: unknown): string | null {
  const s = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10) === s ? s : null;
}

function calcInclusiveDays(startYmd: string, endYmd: string): number {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const e = Date.parse(`${endYmd}T00:00:00Z`);
  return Math.floor((e - s) / 86400000) + 1;
}

function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

export async function mobileLeavesBeforeCreate(input: {
  body: Record<string, any>;
  ctx: MobileAuthContext;
  items: any[];
  store: Record<string, any>;
}) {
  const { body, ctx, items, store } = input;
  for (const key of Object.keys(body)) {
    if (FORBIDDEN_LEAVE_CLIENT_FIELDS.has(key)) {
      return {
        error: mobileError(
          `ছুটির আবেদনে "${key}" ক্লায়েন্ট থেকে পাঠানো নিষিদ্ধ।`,
          403,
          "FORBIDDEN_FIELD"
        ),
      };
    }
  }

  const fromDate = parseIsoDateYmd(body.from_date || body.start_date);
  const toDate = parseIsoDateYmd(body.to_date || body.end_date);
  if (!fromDate || !toDate || fromDate > toDate) {
    return {
      error: mobileError("শুরুর ও শেষের তারিখ সঠিক নয়।", 400, "INVALID_DATE_RANGE"),
    };
  }
  const totalDays = calcInclusiveDays(fromDate, toDate);
  if (totalDays < 1 || totalDays > 365) {
    return {
      error: mobileError("ছুটির দিনের সংখ্যা ১ থেকে ৩৬৫ দিনের মধ্যে হতে হবে।", 400, "INVALID_DURATION"),
    };
  }

  const hrOrAdmin = isHrOrAdminCtx(ctx);
  const staffList: any[] = Array.isArray(store?.staff_members) ? store.staff_members : [];
  const actorStaff = staffList.find(
    (s: any) =>
      s?.auth_user_id === ctx.userId ||
      (ctx.userRow?.teacher_id && (s?.id === ctx.userRow.teacher_id || s?.legacy_id === ctx.userRow.teacher_id))
  );

  let applicantId = String(body.applicant_id || body.staff_id || "").trim();
  if (!hrOrAdmin) {
    if (applicantId && actorStaff && applicantId !== actorStaff.id && applicantId !== ctx.userId) {
      return {
        error: mobileError("অন্য কারো পক্ষে ছুটির আবেদন করার অনুমতি আপনার নেই।", 403, "FORBIDDEN"),
      };
    }
    applicantId = actorStaff?.id || ctx.userId;
  }

  // Overlap check against active PENDING/APPROVED applications for same applicant
  const applicantKey = applicantId || ctx.userId;
  const overlapping = items.some((l: any) => {
    if (l?.madrasa_id && l.madrasa_id !== ctx.madrasaId) return false;
    const st = String(l?.status || "").toUpperCase();
    if (st !== "PENDING" && st !== "APPROVED") return false;
    const samePerson =
      (applicantKey && (l?.applicant_id === applicantKey || l?.staff_id === applicantKey)) ||
      (!applicantId && l?.applicant_user_id === ctx.userId);
    if (!samePerson) return false;
    const lStart = String(l?.from_date || l?.start_date || "");
    const lEnd = String(l?.to_date || l?.end_date || "");
    return Boolean(lStart && lEnd && rangesOverlap(fromDate, toDate, lStart, lEnd));
  });
  if (overlapping) {
    return {
      error: mobileError("এই তারিখে ইতিমধ্যে একটি ছুটির আবেদন রয়েছে।", 409, "OVERLAPPING_LEAVE"),
    };
  }

  const applicantName = hrOrAdmin
    ? String(body.applicant_name || "").trim()
    : String(
        actorStaff?.personal?.full_name_bn ||
          ctx.userRow?.full_name ||
          body.applicant_name ||
          ctx.email
      ).trim();

  return {
    item: {
      applicant_id: applicantKey,
      applicant_user_id: hrOrAdmin && body.applicant_user_id ? String(body.applicant_user_id) : ctx.userId,
      applicant_name: applicantName || "আবেদনকারী",
      type: String(body.type || body.leave_type || "CASUAL").trim().toUpperCase(),
      from_date: fromDate,
      to_date: toDate,
      start_date: fromDate,
      end_date: toDate,
      total_days: totalDays,
      reason: String(body.reason || "").trim(),
      status: "PENDING",
    },
  };
}

export async function mobileLeavesBeforeUpdate(input: {
  body: Record<string, any>;
  existing: any;
  ctx: MobileAuthContext;
  store: Record<string, any>;
}) {
  const { body, existing, ctx, store } = input;
  const hrOrAdmin = isHrOrAdminCtx(ctx);
  const currentStatus = String(existing?.status || "PENDING").toUpperCase();

  // Client can never spoof reviewer identity fields
  for (const field of ["reviewed_by", "reviewed_at", "reviewed_by_user_id", "approved_by", "rejected_by"]) {
    if (field in body) {
      return {
        error: mobileError(`"${field}" ক্লায়েন্ট থেকে পাঠানো নিষিদ্ধ।`, 403, "FORBIDDEN_FIELD"),
      };
    }
  }

  if (body.status !== undefined) {
    const nextStatus = String(body.status || "").trim().toUpperCase();
    if (!["APPROVED", "REJECTED", "CANCELLED"].includes(nextStatus)) {
      return {
        error: mobileError("অবৈধ ছুটির স্ট্যাটাস।", 400, "INVALID_STATUS"),
      };
    }

    if (nextStatus === "APPROVED" || nextStatus === "REJECTED") {
      if (!hrOrAdmin) {
        return {
          error: mobileError("ছুটি অনুমোদন বা প্রত্যাখ্যানের অনুমতি আপনার নেই।", 403, "PERMISSION_DENIED"),
        };
      }
      // Prevent self-approval
      const staffList: any[] = Array.isArray(store?.staff_members) ? store.staff_members : [];
      const applicantStaff = staffList.find(
        (s: any) => s?.id === existing?.applicant_id || s?.id === existing?.staff_id
      );
      const isSelf =
        existing?.applicant_user_id === ctx.userId ||
        existing?.applicant_id === ctx.userId ||
        (applicantStaff && applicantStaff.auth_user_id === ctx.userId) ||
        (ctx.userRow?.teacher_id &&
          (existing?.applicant_id === ctx.userRow.teacher_id ||
            existing?.staff_id === ctx.userRow.teacher_id));

      if (isSelf) {
        return {
          error: mobileError("নিজের ছুটির আবেদন নিজে অনুমোদন বা পর্যালোচনা করা যাবে না।", 403, "SELF_APPROVAL_FORBIDDEN"),
        };
      }
    }

    // State transition rules:
    // - Approving ONLY from PENDING (prevents double-approval)
    // - Rejecting/Cancelling from PENDING or APPROVED (if APPROVED -> reverse balance!)
    if (nextStatus === "APPROVED" && currentStatus !== "PENDING") {
      return {
        error: mobileError(
          `শুধুমাত্র PENDING আবেদন অনুমোদন করা যাবে (বর্তমান স্ট্যাটাস: ${currentStatus})।`,
          409,
          "INVALID_STATUS_TRANSITION"
        ),
      };
    }
    if (nextStatus === "REJECTED" && currentStatus !== "PENDING" && currentStatus !== "APPROVED") {
      return {
        error: mobileError(
          `বর্তমান স্ট্যাটাস (${currentStatus}) থেকে প্রত্যাখ্যান করা যাবে না।`,
          409,
          "INVALID_STATUS_TRANSITION"
        ),
      };
    }
    if (nextStatus === "CANCELLED") {
      const isOwner = existing?.applicant_user_id === ctx.userId || existing?.applicant_id === ctx.userId;
      if (!hrOrAdmin && !isOwner) {
        return {
          error: mobileError("এই ছুটির আবেদন বাতিল করার অনুমতি নেই।", 403, "PERMISSION_DENIED"),
        };
      }
      if (!hrOrAdmin && currentStatus !== "PENDING") {
        return {
          error: mobileError("অনুমোদিত ছুটি কেবল HR/অ্যাডমিন বাতিল করতে পারবেন।", 403, "PERMISSION_DENIED"),
        };
      }
      if (currentStatus === "CANCELLED") {
        return {
          error: mobileError("এই আবেদনটি ইতিমধ্যে বাতিল করা হয়েছে।", 409, "ALREADY_CANCELLED"),
        };
      }
    }

    // Balance adjustment on APPROVED -> REJECTED/CANCELLED
    if (currentStatus === "APPROVED" && (nextStatus === "REJECTED" || nextStatus === "CANCELLED")) {
      const staffList: any[] = Array.isArray(store?.staff_members) ? store.staff_members : [];
      const sIdx = staffList.findIndex(
        (s: any) => s?.id === existing?.applicant_id || s?.id === existing?.staff_id
      );
      if (sIdx !== -1 && staffList[sIdx]?.leave_balance) {
        const days = Number(existing?.total_days || 0);
        const lType = String(existing?.type || existing?.leave_type || "").toUpperCase();
        const bal = { ...staffList[sIdx].leave_balance };
        if (lType === "CASUAL") bal.casual_used = Math.max(0, Number(bal.casual_used || 0) - days);
        else if (lType === "SICK") bal.sick_used = Math.max(0, Number(bal.sick_used || 0) - days);
        else if (lType === "ANNUAL") bal.annual_used = Math.max(0, Number(bal.annual_used || 0) - days);
        staffList[sIdx] = { ...staffList[sIdx], leave_balance: bal };
        store.staff_members = staffList;
      }
    }

    return {
      patch: {
        status: nextStatus,
        reviewed_by: ctx.email || ctx.userId,
        reviewed_by_user_id: ctx.userId,
        reviewed_at: new Date().toISOString(),
        review_reason: typeof body.review_reason === "string" ? body.review_reason.trim() : "",
      },
    };
  }

  // Non-status edit: only PENDING allowed, by owner or HR/admin
  if (currentStatus !== "PENDING") {
    return {
      error: mobileError("শুধুমাত্র PENDING আবেদন সম্পাদনা করা যাবে।", 409, "NOT_PENDING"),
    };
  }
  const isOwner = existing?.applicant_user_id === ctx.userId || existing?.applicant_id === ctx.userId;
  if (!hrOrAdmin && !isOwner) {
    return {
      error: mobileError("এই ছুটির আবেদন পরিবর্তনের অনুমতি নেই।", 403, "PERMISSION_DENIED"),
    };
  }

  const nextFrom = parseIsoDateYmd(body.from_date || body.start_date || existing.from_date || existing.start_date);
  const nextTo = parseIsoDateYmd(body.to_date || body.end_date || existing.to_date || existing.end_date);
  if (!nextFrom || !nextTo || nextFrom > nextTo) {
    return { error: mobileError("তারিখের সীমা সঠিক নয়।", 400, "INVALID_DATE_RANGE") };
  }
  return {
    patch: {
      from_date: nextFrom,
      to_date: nextTo,
      start_date: nextFrom,
      end_date: nextTo,
      total_days: calcInclusiveDays(nextFrom, nextTo),
      ...(body.reason !== undefined ? { reason: String(body.reason).trim() } : {}),
      ...(body.type !== undefined ? { type: String(body.type).trim().toUpperCase() } : {}),
    },
  };
}

export async function mobileLeavesBeforeDelete() {
  return mobileError(
    "ছুটির রেকর্ড সরাসরি মুছে ফেলা নিষিদ্ধ। অনুগ্রহ করে স্ট্যাটাস CANCELLED হিসেবে হালনাগাদ করুন।",
    405,
    "HARD_DELETE_FORBIDDEN"
  );
}

// ── 6. Mobile Search Per-Module Read Check & Safe Literal Escaping ───────────

export function canMobileReadModule(ctx: MobileAuthContext, moduleKey: ModuleKey): boolean {
  if (ctx.isPortalUser) return false;
  const roles = ctxRoles(ctx);
  if (roles.includes("super_admin")) return true;

  const policy = MODULE_POLICIES[moduleKey];
  if (!policy) return false;

  if (policy.denyRoles?.some((r) => roles.includes(r.toLowerCase()))) {
    return false;
  }

  const deniedPerms = new Set(ctx.permCtx?.summary?.deniedPermissions || []);
  const perms = ctx.permissions || [];
  const policyPerms = policy.permissions || [];
  const readPerms = new Set<string>(policyPerms);
  for (const p of policyPerms) {
    const prefix = p.split(".")[0];
    if (prefix) readPerms.add(`${prefix}.view`);
  }
  const readPermList = Array.from(readPerms);
  if (readPermList.length > 0 && readPermList.every((p) => deniedPerms.has(p))) {
    return false;
  }

  const hasRole = policy.roles?.some((r) => roles.includes(r.toLowerCase())) ?? false;
  const hasPerm = readPermList.some((p) => perms.includes(p));
  return hasRole || hasPerm;
}

export function postgrestIlikePattern(query: string): string {
  return JSON.stringify(`%${query}%`);
}

// ── 7. Mobile Attendance & Teacher Attendance Guards ─────────────────────────

const ATTENDANCE_STATUS_SET = new Set<string>(attendanceStatuses as readonly string[]);
const ATTENDANCE_ADMIN_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "attendance_manager",
]);
const ALLOWED_MOBILE_ATTENDANCE_FIELDS = new Set([
  "madrasa_id",
  "student_id",
  "date",
  "status",
  "notes",
]);
const ALLOWED_MOBILE_TEACHER_ATTENDANCE_FIELDS = new Set([
  "madrasa_id",
  "teacher_id",
  "date",
  "status",
  "notes",
]);

export function parseIsoDateYmdStrict(value: unknown): string | null {
  return parseIsoDateYmd(value);
}

export function isAttendanceAdminOrApprover(ctx?: MobileAuthContext): boolean {
  if (!ctx) return false;
  const roles = ctxRoles(ctx);
  if (roles.includes("super_admin")) return true;
  const denied = new Set(ctx.permCtx?.summary?.deniedPermissions || []);
  if (denied.has("attendance.approve")) return false;
  const perms = ctx.permissions || [];
  return roles.some((r) => ATTENDANCE_ADMIN_ROLES.has(r)) || perms.includes("attendance.approve");
}

export function canEditPastAttendanceCtx(ctx?: MobileAuthContext): boolean {
  if (!ctx) return false;
  if (isAttendanceAdminOrApprover(ctx)) return true;
  const denied = new Set(ctx.permCtx?.summary?.deniedPermissions || []);
  if (denied.has("attendance.edit")) return false;
  return (ctx.permissions || []).includes("attendance.edit");
}

function normalizeNotesRemark(payload: Record<string, unknown>) {
  if ("remarks" in payload) {
    if (payload.notes === undefined && payload.remarks !== undefined) {
      payload.notes = payload.remarks;
    }
    delete payload.remarks;
  }
}

export const mobileAttendanceBeforeWrite: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  const canApprove = isAttendanceAdminOrApprover(ctx);

  if (operation === "delete") {
    if (!id) return mobileError("হাজিরা আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    const { data: existing } = await db
      .from("attendance")
      .select("id, leave_request_id")
      .eq("id", id)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (!existing) return mobileError("হাজিরা রেকর্ড পাওয়া যায়নি।", 404, "NOT_FOUND");
    if (existing.leave_request_id && !canApprove) {
      return mobileError(
        "অনুমোদিত ছুটির হাজিরা রেকর্ড মুছে ফেলার জন্য attendance.approve অনুমতি প্রয়োজন।",
        403,
        "LEAVE_OVERRIDE_FORBIDDEN"
      );
    }
    return undefined;
  }

  normalizeNotesRemark(payload);

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_MOBILE_ATTENDANCE_FIELDS.has(key)) {
      return mobileError(`অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD");
    }
  }
  if (operation === "update" && Object.keys(payload).length === 0) {
    return mobileError("আপডেট করার মতো কোনো বৈধ ফিল্ড পাওয়া যায়নি।", 400, "VALIDATION_ERROR");
  }

  if (payload.notes !== undefined && payload.notes !== null) {
    payload.notes = String(payload.notes).slice(0, 300);
  }

  let existing: any = null;
  if (operation === "update") {
    if (!id) return mobileError("হাজিরা আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    const { data: found } = await db
      .from("attendance")
      .select("id, student_id, date, status, leave_request_id")
      .eq("id", id)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (!found) return mobileError("হাজিরা রেকর্ড পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = found;
  }

  const targetDateRaw = payload.date !== undefined ? payload.date : existing?.date;
  const targetDate = parseIsoDateYmd(targetDateRaw);
  const todayStr = toDhakaDateString();
  if (!targetDate) {
    return mobileError("তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।", 400, "INVALID_DATE");
  }
  if (targetDate > todayStr) {
    return mobileError("ভবিষ্যতের তারিখে হাজিরা সংরক্ষণ করা যাবে না।", 400, "FUTURE_DATE_FORBIDDEN");
  }
  if (payload.date !== undefined) {
    payload.date = targetDate;
  }

  const nextStatus =
    payload.status !== undefined ? String(payload.status).trim() : String(existing?.status || "");
  if (!ATTENDANCE_STATUS_SET.has(nextStatus)) {
    return mobileError(
      "অবৈধ হাজিরা স্ট্যাটাস (Present, Absent, Late, Leave অনুমোদিত)।",
      400,
      "INVALID_STATUS"
    );
  }
  if (payload.status !== undefined) {
    payload.status = nextStatus;
  }

  const daysDiff = Math.floor(
    (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${targetDate}T00:00:00Z`)) / 86400000
  );
  if (daysDiff > 7 && !canApprove) {
    return mobileError(
      "৭ দিনের বেশি পুরোনো হাজিরা সংশোধনের জন্য attendance.approve অনুমতি প্রয়োজন।",
      403,
      "BACKDATE_REQUIRES_APPROVAL"
    );
  }

  const targetStudentId = String(payload.student_id ?? existing?.student_id ?? "").trim();
  if (!targetStudentId) {
    return mobileError("শিক্ষার্থী আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  const { data: studentRow } = await db
    .from("students")
    .select("id, class_id")
    .eq("id", targetStudentId)
    .eq("madrasa_id", tenant)
    .maybeSingle();
  if (!studentRow) {
    return mobileError("নির্বাচিত শিক্ষার্থী এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH");
  }

  const assignedClassIds = ctx?.permCtx?.profile?.assignedClassIds;
  if (
    !canApprove &&
    !isAdminTrioCtx(ctx) &&
    Array.isArray(assignedClassIds) &&
    assignedClassIds.length > 0 &&
    !assignedClassIds.includes(String(studentRow.class_id || ""))
  ) {
    return mobileError(
      "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর হাজিরা পরিবর্তন করার অনুমতি নেই।",
      403,
      "CLASS_SCOPE_FORBIDDEN"
    );
  }

  if (operation === "create") {
    const { data: existingRow } = await db
      .from("attendance")
      .select("id, leave_request_id")
      .eq("madrasa_id", tenant)
      .eq("student_id", targetStudentId)
      .eq("date", targetDate)
      .maybeSingle();
    if (existingRow) {
      if (existingRow.leave_request_id && nextStatus !== "Leave" && !canApprove) {
        return mobileError(
          "অনুমোদিত ছুটির রেকর্ড পরিবর্তন করার অনুমতি (attendance.approve) আপনার নেই।",
          403,
          "LEAVE_OVERRIDE_FORBIDDEN"
        );
      }
      if (targetDate < todayStr && !canEditPastAttendanceCtx(ctx)) {
        return mobileError(
          "পূর্ববর্তী তারিখের সংরক্ষিত হাজিরা সংশোধনের (attendance.edit) অনুমতি নেই।",
          403,
          "PAST_ATTENDANCE_EDIT_FORBIDDEN"
        );
      }
    }
  } else if (existing) {
    if (existing.leave_request_id && nextStatus !== "Leave" && !canApprove) {
      return mobileError(
        "অনুমোদিত ছুটির রেকর্ড পরিবর্তন করার অনুমতি (attendance.approve) আপনার নেই।",
        403,
        "LEAVE_OVERRIDE_FORBIDDEN"
      );
    }
    if (targetDate < todayStr && !canEditPastAttendanceCtx(ctx)) {
      return mobileError(
        "পূর্ববর্তী তারিখের সংরক্ষিত হাজিরা সংশোধনের (attendance.edit) অনুমতি নেই।",
        403,
        "PAST_ATTENDANCE_EDIT_FORBIDDEN"
      );
    }
  }

  return undefined;
};

export function presentMobileTeacherAttendanceRow(row: any, ctx: MobileAuthContext) {
  if (!row || typeof row !== "object") return row;
  if (canViewUnmaskedField(ctx.permCtx?.summary) || !row.teachers || typeof row.teachers !== "object") {
    return row;
  }
  return {
    ...row,
    teachers: {
      ...row.teachers,
      phone: row.teachers.phone ? maskPhoneNumber(row.teachers.phone) : row.teachers.phone,
    },
  };
}

export const mobileTeacherAttendanceBeforeWrite: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  operation,
  payload,
}) => {
  if (operation === "delete") return undefined;

  const canManageTeacherAtt =
    isAttendanceAdminOrApprover(ctx) ||
    Boolean((ctx?.permissions || []).includes("staff.attendance")) ||
    Boolean((ctx?.permissions || []).includes("attendance.edit"));
  if (!canManageTeacherAtt) {
    return mobileError(
      "শিক্ষকদের হাজিরা সংরক্ষণ করার অনুমতি আপনার নেই।",
      403,
      "PERMISSION_DENIED"
    );
  }

  normalizeNotesRemark(payload);

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_MOBILE_TEACHER_ATTENDANCE_FIELDS.has(key)) {
      return mobileError(`অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD");
    }
  }

  if (payload.notes !== undefined && payload.notes !== null) {
    payload.notes = String(payload.notes).slice(0, 300);
  }

  const targetDate = parseIsoDateYmd(payload.date);
  const todayStr = toDhakaDateString();
  if (!targetDate) {
    return mobileError("তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।", 400, "INVALID_DATE");
  }
  if (targetDate > todayStr) {
    return mobileError("ভবিষ্যতের তারিখে হাজিরা সংরক্ষণ করা যাবে না।", 400, "FUTURE_DATE_FORBIDDEN");
  }
  payload.date = targetDate;

  const nextStatus = String(payload.status || "").trim();
  if (!ATTENDANCE_STATUS_SET.has(nextStatus)) {
    return mobileError("অবৈধ হাজিরা স্ট্যাটাস।", 400, "INVALID_STATUS");
  }
  payload.status = nextStatus;

  const daysDiff = Math.floor(
    (Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${targetDate}T00:00:00Z`)) / 86400000
  );
  if (daysDiff > 7 && !isAttendanceAdminOrApprover(ctx)) {
    return mobileError(
      "৭ দিনের বেশি পুরোনো হাজিরা সংশোধনের জন্য attendance.approve অনুমতি প্রয়োজন।",
      403,
      "BACKDATE_REQUIRES_APPROVAL"
    );
  }

  const teacherId = String(payload.teacher_id || "").trim();
  if (!teacherId) {
    return mobileError("শিক্ষক আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
  }
  const { data: teacherRow } = await db
    .from("teachers")
    .select("id")
    .eq("id", teacherId)
    .eq("madrasa_id", tenant)
    .maybeSingle();
  if (!teacherRow) {
    return mobileError("নির্বাচিত শিক্ষক এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH");
  }

  return undefined;
};

// ── 8. Mobile Leaves Projection (Scope + Phone Masking) ──────────────────────

export function presentMobileLeaveRow(row: any, ctx: MobileAuthContext) {
  if (!row || typeof row !== "object") return row;
  const allowUnmasked = canViewUnmaskedField(ctx.permCtx?.summary);
  const hrOrAdmin = isHrOrAdminCtx(ctx);
  const isOwner =
    row?.applicant_user_id === ctx.userId ||
    row?.applicant_id === ctx.userId ||
    (ctx.userRow?.teacher_id &&
      (row?.applicant_id === ctx.userRow.teacher_id || row?.staff_id === ctx.userRow.teacher_id));

  const out: Record<string, any> = { ...row };
  for (const phoneKey of ["phone", "guardian_phone", "contact_phone"] as const) {
    if (out[phoneKey]) {
      out[phoneKey] = allowUnmasked ? out[phoneKey] : maskPhoneNumber(out[phoneKey]);
    }
  }
  if (!hrOrAdmin && !isOwner) {
    out.reason = "";
    out.review_reason = "";
    out.admin_remarks = "";
  }
  return out;
}

// ── 9. Mobile Holidays Validation Guard ──────────────────────────────────────

const ALLOWED_MOBILE_HOLIDAY_FIELDS = new Set([
  "title",
  "start_date",
  "end_date",
  "type",
  "category",
  "is_half_day",
  "description",
  "target_classes",
  "applicable_classes",
  "applicable_class_ids",
  "applicable_to",
  "reopen_date",
  "reopen_time",
  "notice_number",
  "publish_to_portal",
  "is_archived",
  "notice_id",
]);

const VALID_HOLIDAY_CATEGORIES = new Set([
  "exam_vacation",
  "eid_vacation",
  "ramadan",
  "religious",
  "national",
  "general",
  "emergency",
]);

export async function mobileHolidaysBeforeCreate(input: {
  body: Record<string, any>;
}) {
  const { body } = input;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_MOBILE_HOLIDAY_FIELDS.has(key)) {
      return {
        error: mobileError(`ছুটি তৈরিতে অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD"),
      };
    }
  }

  const title = String(body.title || "").trim();
  if (!title || title.length > 200) {
    return {
      error: mobileError("ছুটির শিরোনাম সঠিক নয়।", 400, "VALIDATION_ERROR"),
    };
  }
  const startDate = parseIsoDateYmd(body.start_date);
  const endDate = parseIsoDateYmd(body.end_date ?? body.start_date);
  if (!startDate || !endDate || startDate > endDate) {
    return {
      error: mobileError("শুরু ও শেষের তারিখ সঠিক হতে হবে (start_date <= end_date)।", 400, "INVALID_DATE_RANGE"),
    };
  }
  if (calcInclusiveDays(startDate, endDate) > 365) {
    return {
      error: mobileError("ছুটির মেয়াদ সর্বোচ্চ ৩৬৫ দিন হতে পারে।", 400, "INVALID_DURATION"),
    };
  }
  if (body.reopen_date !== undefined && body.reopen_date !== null && body.reopen_date !== "") {
    if (!parseIsoDateYmd(body.reopen_date)) {
      return {
        error: mobileError("ক্লাস শুরুর তারিখ (reopen_date) সঠিক নয়।", 400, "INVALID_DATE"),
      };
    }
  }
  if (body.category !== undefined && !VALID_HOLIDAY_CATEGORIES.has(String(body.category))) {
    return {
      error: mobileError("অবৈধ ছুটির ক্যাটাগরি।", 400, "INVALID_CATEGORY"),
    };
  }

  const item: Record<string, any> = {};
  for (const key of ALLOWED_MOBILE_HOLIDAY_FIELDS) {
    if (body[key] !== undefined) item[key] = body[key];
  }
  item.title = title;
  item.start_date = startDate;
  item.end_date = endDate;
  return { item };
}

export async function mobileHolidaysBeforeUpdate(input: {
  body: Record<string, any>;
  existing: any;
}) {
  const { body, existing } = input;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_MOBILE_HOLIDAY_FIELDS.has(key)) {
      return {
        error: mobileError(`ছুটি হালনাগাদে অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD"),
      };
    }
  }

  const patch: Record<string, any> = {};
  for (const key of ALLOWED_MOBILE_HOLIDAY_FIELDS) {
    if (body[key] !== undefined) patch[key] = body[key];
  }

  if (patch.title !== undefined) {
    const title = String(patch.title || "").trim();
    if (!title || title.length > 200) {
      return { error: mobileError("ছুটির শিরোনাম সঠিক নয়।", 400, "VALIDATION_ERROR") };
    }
    patch.title = title;
  }

  const startDate = parseIsoDateYmd(patch.start_date ?? existing?.start_date);
  const endDate = parseIsoDateYmd(patch.end_date ?? existing?.end_date ?? startDate);
  if (!startDate || !endDate || startDate > endDate) {
    return {
      error: mobileError("শুরু ও শেষের তারিখ সঠিক হতে হবে (start_date <= end_date)।", 400, "INVALID_DATE_RANGE"),
    };
  }
  if (calcInclusiveDays(startDate, endDate) > 365) {
    return {
      error: mobileError("ছুটির মেয়াদ সর্বোচ্চ ৩৬৫ দিন হতে পারে।", 400, "INVALID_DURATION"),
    };
  }
  if (patch.start_date !== undefined) patch.start_date = startDate;
  if (patch.end_date !== undefined) patch.end_date = endDate;

  if (patch.reopen_date !== undefined && patch.reopen_date !== null && patch.reopen_date !== "") {
    if (!parseIsoDateYmd(patch.reopen_date)) {
      return { error: mobileError("reopen_date সঠিক নয়।", 400, "INVALID_DATE") };
    }
  }
  if (patch.category !== undefined && !VALID_HOLIDAY_CATEGORIES.has(String(patch.category))) {
    return { error: mobileError("অবৈধ ছুটির ক্যাটাগরি।", 400, "INVALID_CATEGORY") };
  }

  return { patch };
}

// ── 10. Mobile Boarding Meals Guard ──────────────────────────────────────────

const ALLOWED_MOBILE_MEAL_FIELDS = new Set([
  "madrasa_id",
  "student_id",
  "entry_date",
  "meal_status",
]);

function canEditPastMealCtx(ctx?: MobileAuthContext): boolean {
  if (!ctx) return false;
  const roles = ctxRoles(ctx);
  if (roles.includes("super_admin")) return true;
  const denied = new Set(ctx.permCtx?.summary?.deniedPermissions || []);
  if (denied.has("boarding.edit")) return false;
  return (
    roles.some((r) => ["admin", "muhtamim", "naib_muhtamim", "hostel_manager"].includes(r)) ||
    (ctx.permissions || []).includes("boarding.edit")
  );
}

function isStudentActiveBoardingInStore(studentId: string, store: any): boolean {
  const profile = store?.student_profiles?.[studentId] || {};
  const admission = (Array.isArray(store?.admissions) ? store.admissions : []).find(
    (a: any) => a?.confirmed_student_id === studentId
  );
  const residentialStatus =
    profile.residential_status !== undefined
      ? profile.residential_status
      : admission?.residential_status || "অনাবাসিক";
  return profile.is_boarding !== undefined
    ? Boolean(profile.is_boarding)
    : residentialStatus === "আবাসিক";
}

export const mobileMealsBeforeWrite: MobileWriteCheck = async ({
  db,
  tenant,
  ctx,
  id,
  operation,
  payload,
}) => {
  if (operation === "delete") {
    if (!id) return mobileError("মিল এন্ট্রি আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    const { data: existing } = await db
      .from("meal_entries")
      .select("id")
      .eq("id", id)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (!existing) return mobileError("মিল এন্ট্রি পাওয়া যায়নি।", 404, "NOT_FOUND");
    return undefined;
  }

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_MOBILE_MEAL_FIELDS.has(key)) {
      return mobileError(`মিল এন্ট্রিতে অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD");
    }
  }

  let existing: any = null;
  if (operation === "update") {
    if (!id) return mobileError("মিল এন্ট্রি আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
    if (Object.keys(payload).length === 0) {
      return mobileError("আপডেট করার মতো কোনো বৈধ ফিল্ড পাওয়া যায়নি।", 400, "VALIDATION_ERROR");
    }
    const { data: found } = await db
      .from("meal_entries")
      .select("id, student_id, entry_date, meal_status")
      .eq("id", id)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (!found) return mobileError("মিল এন্ট্রি পাওয়া যায়নি।", 404, "NOT_FOUND");
    existing = found;
  }

  const entryDate = parseIsoDateYmd(payload.entry_date ?? existing?.entry_date);
  const todayStr = toDhakaDateString();
  if (!entryDate) {
    return mobileError("মিলের তারিখ সঠিক নয় (YYYY-MM-DD)।", 400, "INVALID_DATE");
  }
  if (entryDate > todayStr) {
    return mobileError("ভবিষ্যতের তারিখে মিল এন্ট্রি সংরক্ষণ করা যাবে না।", 400, "FUTURE_DATE_FORBIDDEN");
  }
  if (payload.entry_date !== undefined) {
    payload.entry_date = entryDate;
  }

  const mealStatus =
    payload.meal_status !== undefined
      ? String(payload.meal_status).trim()
      : existing?.meal_status ?? "On";
  if (mealStatus !== "On" && mealStatus !== "Off") {
    return mobileError("meal_status অবশ্যই On বা Off হতে হবে।", 400, "INVALID_STATUS");
  }
  if (payload.meal_status !== undefined || operation === "create") {
    payload.meal_status = mealStatus;
  }

  const targetStudentId = String(payload.student_id ?? existing?.student_id ?? "").trim();
  if (!targetStudentId) {
    return mobileError("শিক্ষার্থী আইডি আবশ্যক।", 400, "VALIDATION_ERROR");
  }

  const { data: studentRow } = await db
    .from("students")
    .select("id")
    .eq("id", targetStudentId)
    .eq("madrasa_id", tenant)
    .maybeSingle();
  if (!studentRow) {
    return mobileError("নির্বাচিত শিক্ষার্থী এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH");
  }

  const meta = await getMadrasaMetadata(tenant);
  if (!isStudentActiveBoardingInStore(targetStudentId, meta)) {
    return mobileError(
      "শুধুমাত্র সক্রিয় আবাসিক শিক্ষার্থীর মিল এন্ট্রি সংরক্ষণ করা যাবে।",
      400,
      "NON_BOARDING_STUDENT"
    );
  }

  if (entryDate < todayStr && !canEditPastMealCtx(ctx)) {
    if (operation === "update") {
      return mobileError(
        "পূর্ববর্তী তারিখের মিল এন্ট্রি পরিবর্তনের (boarding.edit) অনুমতি নেই।",
        403,
        "PAST_MEAL_EDIT_FORBIDDEN"
      );
    }
    const { data: prevEntry } = await db
      .from("meal_entries")
      .select("id")
      .eq("madrasa_id", tenant)
      .eq("student_id", targetStudentId)
      .eq("entry_date", entryDate)
      .maybeSingle();
    if (prevEntry) {
      return mobileError(
        "পূর্ববর্তী তারিখের সংরক্ষিত মিল এন্ট্রি সংশোধনের (boarding.edit) অনুমতি নেই।",
        403,
        "PAST_MEAL_EDIT_FORBIDDEN"
      );
    }
  }

  return undefined;
};

// ── 11. Mobile Child Safety Guard ────────────────────────────────────────────

const ALLOWED_CHILD_SAFETY_FIELDS = new Set([
  "title",
  "description",
  "status",
  "student_id",
  "class_id",
  "incident_date",
  "severity",
  "category",
  "action_taken",
  "reported_by",
  "is_override",
  "override_reason",
  "stepUpToken",
]);

const VALID_CHILD_SAFETY_STATUSES = new Set([
  "OPEN",
  "IN_REVIEW",
  "RESOLVED",
  "CLOSED",
]);

export function presentMobileChildSafetyRow(row: any, ctx: MobileAuthContext) {
  if (!row || typeof row !== "object") return row;
  if (canViewUnmaskedField(ctx.permCtx?.summary)) return row;
  const out: Record<string, any> = { ...row };
  for (const k of ["phone", "parent_phone", "guardian_phone", "pickup_phone", "visitor_phone"] as const) {
    if (out[k]) out[k] = maskPhoneNumber(out[k]);
  }
  return out;
}

export async function mobileChildSafetyBeforeCreate(input: {
  db?: any;
  body: Record<string, any>;
  ctx: MobileAuthContext;
}) {
  const { db, body, ctx } = input;
  for (const key of Object.keys(body)) {
    if (!ALLOWED_CHILD_SAFETY_FIELDS.has(key)) {
      return {
        error: mobileError(`চাইল্ড সেফটি এন্ট্রিতে অঅনুমোদিত ফিল্ড: ${key}`, 403, "FORBIDDEN_FIELD"),
      };
    }
  }

  const title = String(body.title || "").trim();
  if (!title || title.length > 250) {
    return { error: mobileError("শিরোনাম সঠিক নয়।", 400, "VALIDATION_ERROR") };
  }

  const status = body.status !== undefined ? String(body.status).trim().toUpperCase() : "OPEN";
  if (!VALID_CHILD_SAFETY_STATUSES.has(status)) {
    return { error: mobileError("অবৈধ স্ট্যাটাস।", 400, "INVALID_STATUS") };
  }

  if (body.is_override || body.override_reason) {
    const roles = ctxRoles(ctx);
    const isAdminOverride = roles.some((r) =>
      ["super_admin", "admin", "muhtamim", "naib_muhtamim"].includes(r)
    );
    if (!isAdminOverride || !isAttendanceAdminOrApprover(ctx)) {
      return {
        error: mobileError(
          "গেট-পাস বা চাইল্ড সেফটি ওভাররাইডের অনুমতি কেবল প্রশাসনের আছে।",
          403,
          "PERMISSION_DENIED"
        ),
      };
    }
    // Override is unconditionally CRITICAL-gated; enforce Step-Up token for gate_pass.override scope.
    const stepUpRes = await verifyStepUpToken({
      token: typeof body.stepUpToken === "string" ? body.stepUpToken : null,
      userId: ctx.userId,
      madrasaId: ctx.madrasaId,
      actionScope: "gate_pass.override",
    });
    if (!stepUpRes.valid) {
      return {
        error: mobileError(
          "ওভাররাইড রেকর্ডের জন্য Step-Up যাচাইকরণ আবশ্যক।",
          403,
          "STEP_UP_REQUIRED"
        ),
      };
    }
  }

  let verifiedClassId: string | undefined = body.class_id ? String(body.class_id) : undefined;
  if (body.student_id && db) {
    const { data: studentRow } = await db
      .from("students")
      .select("id, class_id")
      .eq("id", String(body.student_id).trim())
      .eq("madrasa_id", ctx.madrasaId)
      .maybeSingle();
    if (!studentRow) {
      return { error: mobileError("নির্বাচিত শিক্ষার্থী এই প্রতিষ্ঠানের নয়।", 404, "TENANT_MISMATCH") };
    }
    verifiedClassId = studentRow.class_id ? String(studentRow.class_id) : verifiedClassId;
    const assignedClassIds = ctx.permCtx?.profile?.assignedClassIds;
    if (
      !isAttendanceAdminOrApprover(ctx) &&
      !isAdminTrioCtx(ctx) &&
      Array.isArray(assignedClassIds) &&
      assignedClassIds.length > 0 &&
      !assignedClassIds.includes(verifiedClassId || "")
    ) {
      return {
        error: mobileError(
          "নির্ধারিত জামাতের বাইরের শিক্ষার্থীর চাইল্ড সেফটি রেকর্ড তৈরি করা যাবে না।",
          403,
          "CLASS_SCOPE_FORBIDDEN"
        ),
      };
    }
  }

  const item: Record<string, any> = {};
  for (const key of ALLOWED_CHILD_SAFETY_FIELDS) {
    if (key === "stepUpToken") continue;
    if (body[key] !== undefined) item[key] = body[key];
  }
  item.title = title;
  item.status = status;
  if (verifiedClassId) item.class_id = verifiedClassId;
  return { item };
}

/**
 * Student ids a portal teacher may mark attendance for (same scope logic as the
 * portal teacher snapshot: in-charge + assigned classes). Returns null when the
 * caller is not an active teacher of this tenant (guardian/student/other), so
 * callers can reject with a generic 403.
 */
export async function resolvePortalTeacherStudentIds(auth: {
  adminClient: any;
  ctx: MobileAuthContext;
}): Promise<Set<string> | null> {
  const { ctx } = auth;
  if (
    !ctx.permCtx ||
    ctx.permCtx.status !== "ACTIVE" ||
    !ctx.userRow ||
    ctx.userRow.madrasa_id !== ctx.madrasaId
  )
    return null;
  const { hasRole, teacherScope, teacherStudents } = await import("@/lib/portal/identity");
  const { teacherRoles } = await import("@/lib/portal/rules");
  const identity = {
    db: auth.adminClient,
    tenant: ctx.madrasaId,
    user: ctx.user,
    userRow: ctx.userRow,
    perms: ctx.permCtx,
  };
  if (!hasRole(identity, teacherRoles)) return null;
  const scope = await teacherScope(identity);
  const roster = await teacherStudents(identity, scope);
  return new Set(roster.map((r: any) => String(r.id)));
}

/**
 * Student ids a portal GUARDIAN may access: server-owned links only (same
 * resolver as the portal snapshot: users.student_id / linkedStudentIds / verified
 * email match). Null for non-guardians or inactive/mismatched accounts.
 */
export async function resolvePortalGuardianStudentIds(auth: {
  adminClient: any;
  ctx: MobileAuthContext;
}): Promise<Set<string> | null> {
  const { ctx } = auth;
  if (
    !ctx.permCtx ||
    ctx.permCtx.status !== "ACTIVE" ||
    !ctx.userRow ||
    ctx.userRow.madrasa_id !== ctx.madrasaId
  )
    return null;
  const { hasRole, linkedStudents } = await import("@/lib/portal/identity");
  const { studentRoles, teacherRoles } = await import("@/lib/portal/rules");
  const identity = {
    db: auth.adminClient,
    tenant: ctx.madrasaId,
    user: ctx.user,
    userRow: ctx.userRow,
    perms: ctx.permCtx,
  };
  if (!hasRole(identity, studentRoles) || hasRole(identity, teacherRoles)) return null;
  const linked = await linkedStudents(identity);
  if (linked.isAdminPreview) return null;
  const ids = (linked.students || []).map((s: any) => String(s.id)).filter(Boolean);
  return new Set(ids);
}

/** Guardian: linked children. Teacher: own roster. Anyone else: null (403). */
export async function resolvePortalLinkedStudentIds(auth: {
  adminClient: any;
  ctx: MobileAuthContext;
}): Promise<Set<string> | null> {
  const guardian = await resolvePortalGuardianStudentIds(auth);
  if (guardian) return guardian;
  return resolvePortalTeacherStudentIds(auth);
}
