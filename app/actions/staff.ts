"use server";
import {requirePermission} from "@/lib/permissions-server";
import {listWorkflowsForMadrasa,matchApprovalWorkflow} from "@/lib/approval-workflow";
import {salaryApprovalAmount,salaryTerms} from "@/lib/finance/salary-terms";
import {salaryAccess,staffForView} from "@/lib/finance/staff-access";
import {rows} from "@/lib/portal/queries";
import { postingError } from "@/lib/finance/funds";

import { toDhakaDateStringFrom, toDhakaDateString, getDhakaYear } from "@/lib/date-utils";
import { PORTAL_ROLES, writeGuard } from "@/lib/action-authorization";
import { validDate } from "@/lib/portal/rules";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { softDeleteRows } from "@/lib/soft-delete";
import { getAuthMadrasaId } from "@/app/actions/students";
import {
  getMadrasaMetadata,
  invalidateMadrasaMetadataCache,
  saveMadrasaMetadata,
} from "@/lib/sessions";
import { editStaff, promoteStaff, type StaffEdit, type StaffPromotion } from '@/lib/finance/staff-edit';
import {
  listStructuredStaffLeaves,
  upsertStructuredStaffLeave,
  deleteStructuredStaffLeavesForStaff,
} from "@/lib/structured-config";
import { logAuditEvent } from "@/lib/audit-log";
import { getMadrasaInfo,toPublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import {
  StaffMember,
  StaffCategory,
  StaffDepartment,
  StaffDesignation,
  StaffLeaveRequest,
  StaffSalaryPaymentRecord,
  StaffEmploymentHistoryRecord,
  StaffAuditLogRecord,
  StaffStatus,
  DEFAULT_STAFF_CATEGORIES,
  DEFAULT_STAFF_DEPARTMENTS,
  DEFAULT_STAFF_DESIGNATIONS,
  formatStaffIdCode,
  generateStaffVerificationToken,
  normalizeStaffIdPrefix,
  isCategory,
  isTeachingStaff,
} from "@/lib/staff-management";
import { revalidatePath } from "next/cache";

const VALID_STAFF_STATUSES = new Set<StaffStatus>([
  "ACTIVE",
  "ON_LEAVE",
  "INACTIVE",
  "SUSPENDED",
  "RESIGNED",
  "TERMINATED",
]);

const VALID_STAFF_LEAVE_TYPES = new Set<StaffLeaveRequest["leave_type"]>([
  "CASUAL",
  "SICK",
  "ANNUAL",
  "EMERGENCY",
  "HAJJ_UMRAH",
  "MATERNITY",
  "UNPAID",
  "OTHER",
]);

const VALID_STAFF_LEAVE_REVIEW_STATUSES = new Set<"APPROVED" | "REJECTED" | "CANCELLED">([
  "APPROVED",
  "REJECTED",
  "CANCELLED",
]);

const VALID_STAFF_DOC_TYPES = new Set([
  "NID",
  "CERTIFICATE",
  "EXPERIENCE",
  "APPOINTMENT_LETTER",
  "CONTRACT",
  "PHOTO",
  "OTHER",
]);

const VALID_CATEGORY_CODES = new Set([
  "teaching",
  "administration",
  "support",
  "management",
  "custom",
]);

const SYSTEM_STAFF_CATEGORY_IDS = new Set([
  "cat-teaching",
  "cat-admin",
  "cat-support",
  "cat-management",
]);

const HR_ADMIN_ROLES = new Set([
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
  "office_staff",
  "accountant",
]);

const QR_RATE_WINDOW_MS = 60_000;
const QR_RATE_MAX_PER_TOKEN = 20;
const QR_RATE_MAX_GLOBAL = 180;
const qrRateBuckets = new Map<string, number[]>();

function checkQrVerifyRateLimit(tokenKey: string): boolean {
  const now = Date.now();
  const cutoff = now - QR_RATE_WINDOW_MS;

  const touch = (key: string, max: number) => {
    const prev = (qrRateBuckets.get(key) || []).filter((ts) => ts > cutoff);
    if (prev.length >= max) {
      qrRateBuckets.set(key, prev);
      return false;
    }
    prev.push(now);
    qrRateBuckets.set(key, prev);
    return true;
  };

  if (qrRateBuckets.size > 500) {
    for (const [k, list] of qrRateBuckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) qrRateBuckets.delete(k);
      else qrRateBuckets.set(k, fresh);
    }
  }

  return touch("__global__", QR_RATE_MAX_GLOBAL) && touch(`tok:${tokenKey}`, QR_RATE_MAX_PER_TOKEN);
}

function parseStaffSerialFromCode(code?: string | null): number {
  if (!code) return 0;
  const match = String(code).trim().match(/^[A-Z0-9]{2,8}-\d{2}(\d{4,})$/i);
  if (!match) return 0;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function computeInclusiveLeaveDays(start: string, end: string): number | null {
  if (!validDate(start) || !validDate(end) || start > end) return null;
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const d1 = Date.UTC(sy, sm - 1, sd);
  const d2 = Date.UTC(ey, em - 1, ed);
  const days = Math.floor((d2 - d1) / (1000 * 60 * 60 * 24)) + 1;
  if (!Number.isFinite(days) || days < 1 || days > 180) return null;
  return days;
}

function isSafeDocumentUrl(url: string): boolean {
  const trimmed = String(url || "").trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Storage structure in madrasa metadata for staff module
 */
interface MadrasaStaffMetadata {
  staff_members?: StaffMember[];
  staff_categories?: StaffCategory[];
  staff_departments?: StaffDepartment[];
  staff_designations?: StaffDesignation[];
  staff_leave_requests?: StaffLeaveRequest[];
  staff_salary_records?: StaffSalaryPaymentRecord[];
  staff_id_prefix?: string;
  staff_id_serial_counter?: number;
  staff_audit_logs?: StaffAuditLogRecord[];
  [key: string]: any;
}

/**
 * Helper to sync teachers from `teachers` SQL table into staff members
 * so existing teachers are never lost and automatically appear in Staff module.
 */
async function directoryMembers(madrasaId:string,meta:MadrasaStaffMetadata,prefetchedTeachers?:any[]):Promise<StaffMember[]> {
  // Looking at a teacher directory is not onboarding or a salary agreement.
  // Never renumber an old staff ID (it can own payroll), seed a positive salary
  // from a teacher row, or insert a new teacher while serving a read.
  const existingStaff = (meta.staff_members || []).filter(m=>!m.madrasa_id || m.madrasa_id===madrasaId);
  const staffByTeacherId=new Set(existingStaff.flatMap(m=>[m.id,m.legacy_id].filter(Boolean)));
  const teachers = prefetchedTeachers ?? await (async () => {
    const admin=await createAdminClient();
    return rows(()=>admin.from('teachers').select('id,first_name,last_name,phone,email,designation,created_at').eq('madrasa_id',madrasaId));
  })();
  for (let i = 0; i < teachers.length; i++) {
    const t = teachers[i];
    if (!staffByTeacherId.has(t.id)) {
      const code = ""; // assigned only by explicit registration, under lock
      const newStaff: StaffMember = {
        id: t.id,
        directory_only: true,
        madrasa_id: madrasaId,
        staff_id_code: code,
        personal: {
          first_name: t.first_name || "নাম",
          last_name: t.last_name || "",
          full_name_bn: `${t.first_name || ""} ${t.last_name || ""}`.trim(),
          gender: "MALE",
          nationality: "Bangladeshi",
        },
        contact: {
          phone: t.phone || "",
          email: t.email || "",
        },
        employment: {
          staff_id_code: code,
          category_id: "cat-teaching",
          category_name: "শিক্ষক মণ্ডলী (Teaching Staff)",
          department_id: "dept-academic",
          department_name: "একাডেমিক ও পাঠদান বিভাগ",
          designation: t.designation || "সহকারী শিক্ষক (মুদাররিস)",
          joining_date: t.created_at ? toDhakaDateStringFrom(t.created_at) : toDhakaDateString(),
          employment_type: "FULL_TIME",
          status: "ACTIVE",
        },
        salary: {
          basic_salary: 0,
          allowances: { housing: 0, food: 0, transport: 0, medical: 0, other: 0 },
          deductions: { advance: 0, loan: 0, absence: 0, other: 0 },
          net_salary: 0,
          payment_method: "CASH",
        },
        responsibilities: ["ক্লাস পাঠদান"],
        // Do not fabricate unsaved employment_history, leave_balance, or ID card tokens for directory_only teachers.
        employment_history: [],
        created_at: t.created_at || new Date().toISOString(),
        updated_at: t.created_at || new Date().toISOString(),
      };

      existingStaff.push(newStaff);
    }
  }
  return existingStaff;
}

/** For selectors, ID cards and counts: never send contracts, payroll or HR documents. */
export async function getStaffRoster(){
  const access=await writeGuard('staffRead');
  if(!access.allowed || !access.madrasaId) return [];
  const [{getCurrentUserMaskingContext,maskStaffSensitiveFields}, admin] = await Promise.all([
    import('@/lib/data-access-guards'),
    createAdminClient(),
  ]);
  const [meta, teachers, {allowUnmasked}] = await Promise.all([
    getMadrasaMetadata(access.madrasaId, true),
    rows(()=>admin.from('teachers').select('id,first_name,last_name,phone,email,designation,created_at').eq('madrasa_id',access.madrasaId)),
    getCurrentUserMaskingContext('staff','phone'),
  ]);
  const members=await directoryMembers(access.madrasaId, meta, teachers);
  return members.map(m=>({id:m.id,first_name:m.personal.first_name || m.personal.full_name_bn || '',last_name:m.personal.last_name || '',designation:m.employment.designation,phone:maskStaffSensitiveFields({contact:m.contact},allowUnmasked).contact.phone}));
}

export async function registerTeacherStaffProfile(id:string) {
  const access=await writeGuard('staff');
  if(!access.allowed || !access.madrasaId || !access.userId) return {error:'অনুমতি নেই।'};
  try {
    const meta=await getMadrasaMetadata(access.madrasaId,true);
    const record=(await directoryMembers(access.madrasaId,meta)).find(m=>m.id===id && m.directory_only);
    if(!record) return {error:'শিক্ষকের রেকর্ড যাচাই করুন।'};
    const {error}=await (await createAdminClient()).rpc('finance_register_teacher',{t:access.madrasaId,actor:access.userId,profile:record});
    if(error) return {error:error.message};
    revalidatePath('/dashboard/staff');return {success:true};
  } catch {return {error:'প্রোফাইল তৈরি নিশ্চিত হয়নি।'};}
}

/**
 * Fetch staff dashboard aggregated statistics and overview
 */
export async function getStaffDashboardData() {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("staffRead");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) {
      return {
        stats: { total: 0, active: 0, onLeave: 0, inactive: 0, suspended: 0, resigned: 0, terminated: 0 },
        distribution: { teaching: 0, admin: 0, support: 0, management: 0, custom: 0 },
        recentActivity: [],
        pendingLeavesCount: 0,
        expiringDocumentsCount: 0,
        categories: DEFAULT_STAFF_CATEGORIES,
        departments: DEFAULT_STAFF_DEPARTMENTS,
      };
    }

    const meta = (await getMadrasaMetadata(madrasaId,true)) as MadrasaStaffMetadata;
    const members=await directoryMembers(madrasaId,meta);

    const categories: StaffCategory[] = meta.staff_categories || DEFAULT_STAFF_CATEGORIES;
    const departments: StaffDepartment[] = meta.staff_departments || DEFAULT_STAFF_DEPARTMENTS;
    const { leaves: leaveRequests } = await listStructuredStaffLeaves(
      madrasaId,
      meta.staff_leave_requests || []
    );

    // Stats
    const stats = {
      total: members.length,
      active: members.filter((m) => m.employment.status === "ACTIVE").length,
      onLeave: members.filter((m) => m.employment.status === "ON_LEAVE").length,
      inactive: members.filter((m) => m.employment.status === "INACTIVE").length,
      suspended: members.filter((m) => m.employment.status === "SUSPENDED").length,
      resigned: members.filter((m) => m.employment.status === "RESIGNED").length,
      terminated: members.filter((m) => m.employment.status === "TERMINATED").length,
    };

    // Category distribution
    const distribution = {
      teaching: members.filter((m) => isCategory(m.employment?.category_id, "teaching") && m.employment?.status === "ACTIVE").length,
      admin: members.filter((m) => isCategory(m.employment?.category_id, "admin") && m.employment?.status === "ACTIVE").length,
      support: members.filter((m) => isCategory(m.employment?.category_id, "support") && m.employment?.status === "ACTIVE").length,
      management: members.filter((m) => isCategory(m.employment?.category_id, "management") && m.employment?.status === "ACTIVE").length,
      custom: members.filter(
        (m) =>
          !isCategory(m.employment?.category_id, "teaching") &&
          !isCategory(m.employment?.category_id, "admin") &&
          !isCategory(m.employment?.category_id, "support") &&
          !isCategory(m.employment?.category_id, "management") &&
          m.employment?.status === "ACTIVE"
      ).length,
    };

    // Pending leaves
    const pendingLeavesCount = leaveRequests.filter((l) => l.status === "PENDING").length;

    // Expiring documents (within 30 days)
    const today = new Date();
    const next30Days = new Date();
    next30Days.setDate(today.getDate() + 30);
    const todayStr = toDhakaDateString(today);
    const next30Str = toDhakaDateString(next30Days);

    let expiringDocumentsCount = 0;
    members.forEach((m) => {
      (m.documents || []).forEach((doc) => {
        if (doc.expiry_date && doc.expiry_date >= todayStr && doc.expiry_date <= next30Str) {
          expiringDocumentsCount++;
        }
      });
    });

    // Recent activity log
    const recentActivity = salaryAccess(await writeGuard("staffRead"),"read") ? (meta.staff_audit_logs || []).slice(-10).reverse() : [];
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo());

    return {
      stats,
      distribution,
      recentActivity,
      pendingLeavesCount,
      expiringDocumentsCount,
      categories,
      departments,
      madrasa_info: madrasaInfo,
    };
  } catch (err) {
    console.error("Error in getStaffDashboardData:", err);
    return {
      stats: { total: 0, active: 0, onLeave: 0, inactive: 0, suspended: 0, resigned: 0, terminated: 0 },
      distribution: { teaching: 0, admin: 0, support: 0, management: 0, custom: 0 },
      recentActivity: [],
      pendingLeavesCount: 0,
      expiringDocumentsCount: 0,
      categories: DEFAULT_STAFF_CATEGORIES,
      departments: DEFAULT_STAFF_DEPARTMENTS,
      madrasa_info: null,
    };
  }
}

/**
 * Fetch staff list with filters, search, and sorting
 */
export async function getStaffList(filters?: {
  status?: string;
  category_id?: string;
  department_id?: string;
  designation?: string;
  search?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("staffRead");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return [];

    const meta = (await getMadrasaMetadata(madrasaId,true)) as MadrasaStaffMetadata;
    const members=await directoryMembers(madrasaId,meta);

    let filtered = [...members];

    if (filters) {
      if (filters.status && filters.status !== "ALL") {
        filtered = filtered.filter((m) => m.employment.status === filters.status);
      }
      if (filters.category_id && filters.category_id !== "ALL") {
        filtered = filtered.filter((m) => m.employment.category_id === filters.category_id);
      }
      if (filters.department_id && filters.department_id !== "ALL") {
        filtered = filtered.filter((m) => m.employment.department_id === filters.department_id);
      }
      if (filters.designation && filters.designation !== "ALL") {
        filtered = filtered.filter((m) => m.employment.designation === filters.designation);
      }
      if (filters.search) {
        const q = filters.search.toLowerCase().trim();
        filtered = filtered.filter((m) => {
          const name = `${m.personal.first_name} ${m.personal.last_name} ${m.personal.full_name_bn || ""}`.toLowerCase();
          const code = (m.staff_id_code || "").toLowerCase();
          const phone = (m.contact.phone || "").toLowerCase();
          const des = (m.employment.designation || "").toLowerCase();
          const dept = (m.employment.department_name || "").toLowerCase();
          return name.includes(q) || code.includes(q) || phone.includes(q) || des.includes(q) || dept.includes(q);
        });
      }
    }

    const { getCurrentUserMaskingContext, maskStaffSensitiveFields } = await import("@/lib/data-access-guards");
    const maskingCtx = await getCurrentUserMaskingContext("staff", "phone");
    const salaryVisible=salaryAccess(await writeGuard("staffRead"),"read");
    return filtered.map(m=>maskStaffSensitiveFields(staffForView(m,salaryVisible),maskingCtx.allowUnmasked));
  } catch (err) {
    console.error("Error in getStaffList:", err);
    return [];
  }
}

/**
 * Fetch a single staff member by ID with all relations
 */
export async function getStaffMember(id: string): Promise<StaffMember | null> {
  if (!(await writeGuard('staffRead')).allowed) return null;
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return null;

    const meta = (await getMadrasaMetadata(madrasaId,true)) as MadrasaStaffMetadata;
    const members=await directoryMembers(madrasaId,meta);

    const found = members.find((m) => m.id === id);
    if (!found) return null;

    const { getCurrentUserMaskingContext, maskStaffSensitiveFields } = await import("@/lib/data-access-guards");
    const maskingCtx = await getCurrentUserMaskingContext("staff", "phone");
    return maskStaffSensitiveFields(staffForView(found,salaryAccess(await writeGuard("staffRead"),"read")),maskingCtx.allowUnmasked);
  } catch (err) {
    console.error("Error fetching staff member:", err);
    return null;
  }
}

/**
 * Create a new staff member with full validation and auto ID generation
 */
export async function createStaffMember(payload: {
  personal: StaffMember["personal"];
  contact: StaffMember["contact"];
  employment: Omit<StaffMember["employment"], "staff_id_code">;
  academic?: StaffMember["academic"];
  responsibilities?: string[];
  salary?: StaffMember["salary"];
  account?: {
    create_login: boolean;
    email?: string;
    password?: string;
    role?: "teacher" | "admin" | "staff";
  };
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই। অনুগ্রহ করে পুনরায় লগইন করুন।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    if (!payload.personal.first_name) {
      return { error: "কর্মীর প্রথম নাম আবশ্যক।" };
    }

    const meta = (await getMadrasaMetadata(madrasaId,true)) as MadrasaStaffMetadata;
    let existingStaff: StaffMember[] = meta.staff_members || [];

    const startingSalary=salaryTerms({basic_salary:0,net_salary:0,allowances:{},deductions:{}},payload.salary || {});
    if(payload.salary && !salaryAccess(await writeGuard('staff'),'write')) return {error:'বেতন নির্ধারণের অনুমতি নেই।'};
    const amount=salaryApprovalAmount(startingSalary);
    if(amount>0 && matchApprovalWorkflow(await listWorkflowsForMadrasa(madrasaId,true),'SALARY_CHANGE',amount)) return {error:'প্রথমে বেতন ছাড়া কর্মী নিবন্ধন করুন। তারপর বেতন চুক্তি অনুমোদনের জন্য পাঠান।'};
    // Increment monotonic serial and generate unique Staff ID without reusing deleted serials
    const currentYear = getDhakaYear();
    const prefix = normalizeStaffIdPrefix(meta.staff_id_prefix) || "STF";
    const existingCodes = new Set(existingStaff.map((s) => s.staff_id_code).filter(Boolean));
    const maxExistingSerial = existingStaff.reduce(
      (max, s) => Math.max(max, parseStaffSerialFromCode(s.staff_id_code)),
      0
    );
    let serial =
      Math.max(
        Number(meta.staff_id_serial_counter || 0),
        maxExistingSerial,
        existingStaff.length
      ) + 1;
    let staffIdCode = formatStaffIdCode(prefix, currentYear, serial);
    while (existingCodes.has(staffIdCode)) {
      serial++;
      staffIdCode = formatStaffIdCode(prefix, currentYear, serial);
    }
    meta.staff_id_serial_counter = serial;
    const newStaffId = crypto.randomUUID();

    let authUserId: string | null = null;
    let authRole: "teacher" | "admin" | "staff" | "none" = "none";
    let userProfileInserted = false;
    let teacherInserted = false;
    let adminClientRef: Awaited<ReturnType<typeof createAdminClient>> | null = null;

    const rollbackPartialCreate = async () => {
      if (!adminClientRef) return;
      if (teacherInserted) {
        try {
          // HARD DELETE (FOLLOWUP171C): compensating rollback of a brand-new partially created teachers row on failed create.
          await adminClientRef
            .from("teachers")
            .delete()
            .eq("id", newStaffId)
            .eq("madrasa_id", madrasaId);
        } catch (e) {
          console.error("Rollback teachers row failed:", e);
        }
      }
      if (userProfileInserted && authUserId) {
        try {
          await adminClientRef
            .from("users")
            .delete()
            .eq("id", authUserId)
            .eq("madrasa_id", madrasaId);
        } catch (e) {
          console.error("Rollback users row failed:", e);
        }
      }
      if (authUserId) {
        try {
          await adminClientRef.auth.admin.deleteUser(authUserId);
        } catch (e) {
          console.error("Rollback auth user failed:", e);
        }
      }
    };

    const isTeachCategory = isTeachingStaff(payload.employment?.category_id);

    // Create auth account if requested
    if (payload.account?.create_login && payload.account.email && payload.account.password) {
      // An HR writer must not gain a financial administrator through onboarding.
      if (payload.account.role && !["teacher", "staff"].includes(payload.account.role)) {
        return { error: "প্রশাসনিক রোল ইউজার ব্যবস্থাপনা থেকে নির্ধারণ করুন।" };
      }
      const provision = await requirePermission({
        userId: user.id,
        madrasaId,
        permissions: ["user.create"],
        roles: ["admin", "super_admin", "muhtamim"],
        denyRoles: PORTAL_ROLES,
        requireStepUp: true,
        riskLevel: "HIGH",
        actionScope: "staff.create_login",
      });
      if (!provision.allowed) {
        return {
          error: provision.error,
          stepUpRequired: provision.stepUpRequired,
          actionScope: provision.actionScope,
        };
      }
      adminClientRef = await createAdminClient();
      const { data: authData, error: authError } = await adminClientRef.auth.admin.createUser({
        email: payload.account.email,
        password: payload.account.password,
        email_confirm: true,
      });

      if (authError || !authData?.user?.id) {
        return { error: `লগইন অ্যাকাউন্ট তৈরিতে ত্রুটি: ${authError?.message || "অ্যাকাউন্ট তৈরি হয়নি"}` };
      }

      authUserId = authData.user.id;
      authRole = payload.account.role || (payload.employment.category_id === "cat-teaching" ? "teacher" : "staff");

      // Insert into users profile table
      const userInsertRow: Record<string, any> = {
        id: authUserId,
        madrasa_id: madrasaId,
        full_name: `${payload.personal.first_name} ${payload.personal.last_name || ""}`.trim(),
        email: payload.account.email,
        role: authRole,
      };
      const { error: profileError } = await adminClientRef.from("users").insert(userInsertRow);
      if (profileError) {
        await rollbackPartialCreate();
        return {
          error: "লগইন প্রোফাইল সংরক্ষিত হয়নি। পূর্ববর্তী Auth অ্যাকাউন্ট রোলব্যাক করা হয়েছে।",
        };
      }
      userProfileInserted = true;
    }

    // If category is Teaching, also insert in `teachers` table for academic module compatibility
    if (isTeachCategory) {
      adminClientRef = adminClientRef || (await createAdminClient());
      const teacherRow: Record<string, any> = {
        id: newStaffId,
        madrasa_id: madrasaId,
        first_name: payload.personal.first_name,
        last_name: payload.personal.last_name || "",
        phone: payload.contact.phone || null,
        email: payload.contact.email || null,
        designation: payload.employment.designation || "সহকারী শিক্ষক",
      };
      if (authUserId) teacherRow.auth_user_id = authUserId;
      const { error: teacherError } = await adminClientRef.from("teachers").insert(teacherRow);
      if (teacherError) {
        await rollbackPartialCreate();
        return {
          error: "শিক্ষকের রেকর্ড তৈরি নিশ্চিত হয়নি। লগইন অ্যাকাউন্ট রোলব্যাক করা হয়েছে।",
        };
      }
      teacherInserted = true;

      if (authUserId) {
        await adminClientRef
          .from("users")
          .update({ teacher_id: newStaffId })
          .eq("id", authUserId)
          .eq("madrasa_id", madrasaId);
      }
    }

    const categories = meta.staff_categories || DEFAULT_STAFF_CATEGORIES;
    const departments = meta.staff_departments || DEFAULT_STAFF_DEPARTMENTS;
    const isTeach = isTeachingStaff(payload.employment?.category_id);
    const catObj = categories.find((c) => c.id === payload.employment?.category_id || (isTeach && isTeachingStaff(c.id)));
    const deptObj = departments.find((d) => d.id === payload.employment?.department_id);

    const nowStr = new Date().toISOString();
    const newStaff: StaffMember = {
      id: newStaffId,
      madrasa_id: madrasaId,
      staff_id_code: staffIdCode,
      personal: {
        ...payload.personal,
        full_name_bn: payload.personal.full_name_bn || `${payload.personal.first_name} ${payload.personal.last_name || ""}`.trim(),
      },
      contact: payload.contact,
      employment: {
        ...payload.employment,
        staff_id_code: staffIdCode,
        category_name: catObj?.name || (isTeach ? "শিক্ষক মণ্ডলী (Teaching Staff)" : "সাধারণ প্রশাসন"),
        department_name: deptObj?.name || "সাধারণ প্রশাসন",
      },
      academic: payload.academic,
      responsibilities: payload.responsibilities || [],
      salary:startingSalary,
      documents: [],
      employment_history: [
        {
          id: `hist_${Date.now()}`,
          type: "JOINED",
          new_designation: payload.employment.designation,
          new_department: deptObj?.name || "বিভাগ",
          new_salary: startingSalary.basic_salary,
          effective_date: payload.employment.joining_date,
          reason: "মাদ্রাসায় নতুন কর্মী হিসেবে নিয়োগ",
          changed_by: user.email || "অ্যাডমিন",
          created_at: nowStr,
        },
      ],
      audit_logs: [
        {
          id: `audit_${Date.now()}`,
          action: "নতুন কর্মী নিবন্ধন",
          details: `${payload.personal.first_name} কে ${payload.employment.designation} হিসেবে যুক্ত করা হয়েছে।`,
          user_email: user.email || "অ্যাডমিন",
          created_at: nowStr,
        },
      ],
      auth_user_id: authUserId,
      auth_role: authRole,
      id_card: {
        card_number: `QM-${staffIdCode}`,
        issue_date: payload.employment.joining_date || toDhakaDateStringFrom(nowStr),
        expiry_date: `${currentYear + 2}-12-31`,
        verification_token: generateStaffVerificationToken(madrasaId, newStaffId),
        is_revoked: false,
      },
      leave_balance: {
        casual_allocated: 10,
        casual_used: 0,
        sick_allocated: 14,
        sick_used: 0,
        annual_allocated: 20,
        annual_used: 0,
      },
      created_at: nowStr,
      updated_at: nowStr,
    };

    existingStaff.push(newStaff);
    meta.staff_members = existingStaff;

    // Append to global madrasa staff audit log
    if (!meta.staff_audit_logs) meta.staff_audit_logs = [];
    meta.staff_audit_logs.push({
      id: `log_${Date.now()}`,
      action: "কর্মী নিয়োগ",
      details: `${newStaff.personal.first_name} ${newStaff.personal.last_name || ""} (${staffIdCode})`,
      user_email: user.email || "অ্যাডমিন",
      created_at: nowStr,
    });

    if (!(await saveMadrasaMetadata(madrasaId, meta))) {
      await rollbackPartialCreate();
      return {
        error: "কর্মীর প্রোফাইল সংরক্ষণ নিশ্চিত হয়নি। তৈরি হওয়া লগইন ও শিক্ষক রেকর্ড রোলব্যাক করা হয়েছে।",
      };
    }

    revalidatePath("/dashboard/teachers");
    revalidatePath("/dashboard/staff");
    return { success: true, staffId: newStaffId, staffIdCode };
  } catch (err: any) {
    console.error("Error creating staff member:", err);
    return { error: err.message || "কর্মী তৈরিতে ত্রুটি ঘটেছে।" };
  }
}

export async function updateStaffMember(id:string,payload:StaffEdit) {return editStaff(id,payload);}
export async function promoteStaffMember(payload:StaffPromotion) {return promoteStaff(payload);}

/**
 * Transfer Staff (Change Department with History)
 */
export async function transferStaffMember(payload: {
  staffId: string;
  newDepartmentId: string;
  newDepartmentName: string;
  effectiveDate: string;
  reason: string;
  remarks?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    let existingStaff: StaffMember[] = meta.staff_members || [];

    const index = existingStaff.findIndex((s) => s.id === payload.staffId);
    if (index === -1) return { error: "কর্মী পাওয়া যায়নি।" };

    const current = existingStaff[index];
    const prevDept = current.employment.department_name;
    const nowStr = new Date().toISOString();

    const historyRecord: StaffEmploymentHistoryRecord = {
      id: `hist_${Date.now()}`,
      type: "TRANSFER",
      previous_department: prevDept,
      new_department: payload.newDepartmentName,
      effective_date: payload.effectiveDate,
      reason: payload.reason,
      remarks: payload.remarks,
      changed_by: user.email || "অ্যাডমিন",
      created_at: nowStr,
    };

    if (!current.employment_history) current.employment_history = [];
    current.employment_history.unshift(historyRecord);

    current.employment.department_id = payload.newDepartmentId;
    current.employment.department_name = payload.newDepartmentName;
    current.updated_at = nowStr;

    if (!current.audit_logs) current.audit_logs = [];
    current.audit_logs.push({
      id: `audit_${Date.now()}`,
      action: "বিভাগ বদলি / স্থানান্তর",
      details: `${prevDept} থেকে ${payload.newDepartmentName} বিভাগে বদলি`,
      user_email: user.email || "অ্যাডমিন",
      created_at: nowStr,
    });

    existingStaff[index] = current;
    meta.staff_members = existingStaff;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "স্থানান্তর সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/teachers");
    revalidatePath(`/dashboard/teachers/${payload.staffId}`);
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "স্থানান্তর সম্পন্ন করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Change Staff Status (Active, On Leave, Inactive, Suspended, Resigned, Terminated, Reactivated)
 */
export async function changeStaffStatus(payload: {
  staffId: string;
  status: StaffStatus;
  effectiveDate: string;
  reason: string;
  remarks?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    if (!VALID_STAFF_STATUSES.has(payload.status)) {
      return { error: "অবৈধ স্টাফ স্ট্যাটাস।" };
    }

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    let existingStaff: StaffMember[] = meta.staff_members || [];

    const index = existingStaff.findIndex((s) => s.id === payload.staffId);
    if (index === -1) return { error: "কর্মী পাওয়া যায়নি।" };

    const current = existingStaff[index];
    const prevStatus = current.employment.status;
    const nowStr = new Date().toISOString();

    let histType: StaffEmploymentHistoryRecord["type"] = "STATUS_CHANGE";
    if (payload.status === "RESIGNED") histType = "RESIGNATION";
    else if (payload.status === "TERMINATED") histType = "TERMINATION";
    else if (payload.status === "ACTIVE" && ["INACTIVE", "SUSPENDED", "RESIGNED", "TERMINATED"].includes(prevStatus)) {
      histType = "REACTIVATED";
    }

    const historyRecord: StaffEmploymentHistoryRecord = {
      id: `hist_${Date.now()}`,
      type: histType,
      previous_status: prevStatus,
      new_status: payload.status,
      effective_date: payload.effectiveDate,
      reason: payload.reason,
      remarks: payload.remarks,
      changed_by: user.email || "অ্যাডমিন",
      created_at: nowStr,
    };

    if (!current.employment_history) current.employment_history = [];
    current.employment_history.unshift(historyRecord);

    current.employment.status = payload.status;
    if (payload.status === "RESIGNED") {
      current.employment.resignation_date = payload.effectiveDate;
      current.employment.exit_reason = payload.reason;
    } else if (payload.status === "TERMINATED") {
      current.employment.termination_date = payload.effectiveDate;
      current.employment.exit_reason = payload.reason;
    }

    // If terminated or resigned, set ID card to revoked
    if (["TERMINATED", "RESIGNED", "INACTIVE", "SUSPENDED"].includes(payload.status) && current.id_card) {
      current.id_card.is_revoked = payload.status === "TERMINATED" || payload.status === "RESIGNED";
    }

    if (!current.audit_logs) current.audit_logs = [];
    current.audit_logs.push({
      id: `audit_${Date.now()}`,
      action: `স্ট্যাটাস পরিবর্তন: ${payload.status}`,
      details: payload.reason,
      user_email: user.email || "অ্যাডমিন",
      created_at: nowStr,
    });

    current.updated_at = nowStr;
    existingStaff[index] = current;
    meta.staff_members = existingStaff;

    if (!meta.staff_audit_logs) meta.staff_audit_logs = [];
    meta.staff_audit_logs.push({
      id: `log_${Date.now()}`,
      action: `স্ট্যাটাস: ${payload.status}`,
      details: `${current.personal.first_name}: ${payload.reason}`,
      user_email: user.email || "অ্যাডমিন",
      created_at: nowStr,
    });

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "স্ট্যাটাস পরিবর্তন সংরক্ষণ করা যায়নি।" };
    }

    revalidatePath("/dashboard/teachers");
    revalidatePath(`/dashboard/teachers/${payload.staffId}`);
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "স্ট্যাটাস পরিবর্তন ব্যর্থ হয়েছে।" };
  }
}

/**
 * Submit Staff Leave Request
 */
export async function submitStaffLeaveRequest(payload: {
  staffId: string;
  leaveType: StaffLeaveRequest["leave_type"];
  leaveTypeNameBn: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  reason: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("staff");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    if (!VALID_STAFF_LEAVE_TYPES.has(payload.leaveType)) {
      return { error: "অবৈধ ছুটির ধরন।" };
    }
    const trimmedReason = String(payload.reason || "").trim();
    if (!trimmedReason) {
      return { error: "ছুটির কারণ উল্লেখ করা আবশ্যক।" };
    }
    const serverTotalDays = computeInclusiveLeaveDays(payload.startDate, payload.endDate);
    if (!serverTotalDays) {
      return { error: "ছুটির শুরু ও শেষের তারিখ সঠিক নয় (সর্বোচ্চ ১৮০ দিন)।" };
    }

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const staff = (meta.staff_members || []).find((s) => s.id === payload.staffId);
    if (!staff) return { error: "কর্মী পাওয়া যায়নি।" };

    // Non-HR callers may only apply on behalf of themselves
    const callerRoles = ((__authz as any).roles || []) as string[];
    const callerPerms = ((__authz as any).permissions || []) as string[];
    const isHrOrAdmin =
      callerRoles.some((r) => HR_ADMIN_ROLES.has(String(r).toLowerCase())) ||
      callerPerms.includes("staff.edit") ||
      callerPerms.includes("staff.create");
    if (!isHrOrAdmin && staff.auth_user_id !== user.id) {
      return { error: "অন্য কর্মীর নামে ছুটির আবেদন জমা দেওয়ার অনুমতি নেই।" };
    }

    // Overlap check against existing PENDING / APPROVED leaves for this staff member
    const { leaves: existingLeaves } = await listStructuredStaffLeaves(
      madrasaId,
      meta.staff_leave_requests || []
    );
    const hasOverlap = existingLeaves.some(
      (l) =>
        l.staff_id === staff.id &&
        (l.status === "PENDING" || l.status === "APPROVED") &&
        l.start_date <= payload.endDate &&
        l.end_date >= payload.startDate
    );
    if (hasOverlap) {
      return { error: "এই তারিখের মধ্যে কর্মীর ইতিমধ্যে একটি সক্রিয় বা অপেক্ষমাণ ছুটির আবেদন রয়েছে।" };
    }

    const leaveReq: StaffLeaveRequest = {
      id: `leave_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
      madrasa_id: madrasaId,
      staff_id: staff.id,
      staff_name: `${staff.personal.first_name} ${staff.personal.last_name || ""}`.trim(),
      staff_id_code: staff.staff_id_code,
      leave_type: payload.leaveType,
      leave_type_name_bn: payload.leaveTypeNameBn,
      start_date: payload.startDate,
      end_date: payload.endDate,
      total_days: serverTotalDays,
      reason: trimmedReason,
      status: "PENDING",
      created_at: new Date().toISOString(),
    };

    // 1.2 Write to relational staff_leave_requests table first (no JSON race condition)
    const sqlRes = await upsertStructuredStaffLeave(leaveReq);
    if (!sqlRes.ok) {
      if (!meta.staff_leave_requests) meta.staff_leave_requests = [];
      meta.staff_leave_requests.unshift(leaveReq);
      const saved = await saveMadrasaMetadata(madrasaId, meta);
      if (!saved) {
        return { error: "ছুটির আবেদন সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
      }
    }

    await __authz.logAudit({
      action: "STAFF_LEAVE_REQUESTED",
      entityType: "staff_leave_request",
      entityId: leaveReq.id,
      entityLabel: `${leaveReq.staff_name} (${leaveReq.leave_type_name_bn})`,
      summary: `${leaveReq.staff_name}-এর ${leaveReq.total_days} দিনের ${leaveReq.leave_type_name_bn} আবেদন জমা দেওয়া হয়েছে (${leaveReq.start_date} থেকে ${leaveReq.end_date})।`,
      newValue: leaveReq,
      metadata: { storage: sqlRes.storage },
      severity: "INFO",
    });

    revalidatePath("/dashboard/teachers");
    revalidatePath(`/dashboard/teachers/${payload.staffId}`);
    return { success: true, leaveRequest: leaveReq };
  } catch (err: any) {
    return { error: err.message || "ছুটির আবেদন জমা দিতে সমস্যা হয়েছে।" };
  }
}

/**
 * Review Staff Leave Request (Approve, Reject, or Cancel)
 */
export async function reviewStaffLeaveRequest(payload: {
  requestId: string;
  status: "APPROVED" | "REJECTED" | "CANCELLED";
  reviewReason?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  const __authz = await writeGuard("staff");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    if (!VALID_STAFF_LEAVE_REVIEW_STATUSES.has(payload.status)) {
      return { error: "অবৈধ পর্যালোচনা স্ট্যাটাস।" };
    }

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const { leaves: allLeaves } = await listStructuredStaffLeaves(
      madrasaId,
      meta.staff_leave_requests || []
    );

    const req = allLeaves.find((l) => l.id === payload.requestId);
    if (!req) return { error: "আবেদন পাওয়া যায়নি।" };

    const staffList = meta.staff_members || [];
    const sIndex = staffList.findIndex(
      (s) => s.id === req.staff_id || (s as any).legacy_id === req.staff_id
    );
    const staffMember = sIndex !== -1 ? staffList[sIndex] : undefined;

    // Forbid self-approval / self-review
    let isSelfReview = Boolean(staffMember?.auth_user_id && staffMember.auth_user_id === user.id);
    if (!isSelfReview) {
      try {
        const adminClient = await createAdminClient();
        if (typeof adminClient?.from === "function") {
          const { data: actorUser } = await adminClient
            .from("users")
            .select("teacher_id")
            .eq("id", user.id)
            .eq("madrasa_id", madrasaId)
            .maybeSingle();
          if (actorUser?.teacher_id && String(actorUser.teacher_id) === String(req.staff_id)) {
            isSelfReview = true;
          }
        }
      } catch {
        // ignore if users lookup unavailable in unit mocks
      }
    }
    if (isSelfReview) {
      return { error: "নিজের ছুটির আবেদন নিজে অনুমোদন বা পর্যালোচনা করা যাবে না।" };
    }

    const prevStatus = req.status;
    // State machine: only PENDING can be APPROVED; only PENDING or APPROVED can be REJECTED/CANCELLED
    if (payload.status === "APPROVED" && prevStatus !== "PENDING") {
      return { error: "শুধুমাত্র অপেক্ষমাণ (PENDING) ছুটির আবেদন অনুমোদন করা যাবে।" };
    }
    if (
      (payload.status === "REJECTED" || payload.status === "CANCELLED") &&
      prevStatus !== "PENDING" &&
      prevStatus !== "APPROVED"
    ) {
      return { error: "এই ছুটির আবেদনটি ইতিমধ্যে নিষ্পত্তি হয়েছে।" };
    }

    const nowStr = new Date().toISOString();
    const updatedReq: StaffLeaveRequest = {
      ...req,
      status: payload.status,
      reviewed_by: user.email || "অ্যাডমিন",
      review_reason: payload.reviewReason || "",
      reviewed_at: nowStr,
    };

    // 1.2 Persist update to relational staff_leave_requests table first
    const sqlRes = await upsertStructuredStaffLeave(updatedReq, user.id);

    // Keep legacy metadata updated if record existed there or if SQL table isn't created yet
    const legacyLeaves = meta.staff_leave_requests || [];
    const legacyIdx = legacyLeaves.findIndex((l) => l.id === payload.requestId);
    if (legacyIdx !== -1) {
      legacyLeaves[legacyIdx] = updatedReq;
      meta.staff_leave_requests = legacyLeaves;
    } else if (!sqlRes.ok) {
      meta.staff_leave_requests = [updatedReq, ...legacyLeaves];
    }

    let staffMutated = false;

    // PENDING -> APPROVED: deduct leave balance
    if (payload.status === "APPROVED" && prevStatus === "PENDING" && sIndex !== -1) {
      const staff = staffList[sIndex];
      if (!staff.leave_balance) {
        staff.leave_balance = {
          casual_allocated: 10,
          casual_used: 0,
          sick_allocated: 14,
          sick_used: 0,
          annual_allocated: 20,
          annual_used: 0,
        };
      }

      if (req.leave_type === "CASUAL") staff.leave_balance.casual_used += req.total_days;
      else if (req.leave_type === "SICK") staff.leave_balance.sick_used += req.total_days;
      else if (req.leave_type === "ANNUAL") staff.leave_balance.annual_used += req.total_days;

      const todayStr = toDhakaDateString();
      if (req.start_date <= todayStr && req.end_date >= todayStr) {
        staff.employment.status = "ON_LEAVE";
      }

      if (!staff.audit_logs) staff.audit_logs = [];
      staff.audit_logs.push({
        id: `audit_${Date.now()}`,
        action: "ছুটি অনুমোদন",
        details: `${req.leave_type_name_bn} (${req.total_days} দিন)`,
        user_email: user.email || "অ্যাডমিন",
        created_at: nowStr,
      });

      staffList[sIndex] = staff;
      meta.staff_members = staffList;
      staffMutated = true;
    }

    // APPROVED -> REJECTED / CANCELLED: reverse deducted leave balance
    if (
      prevStatus === "APPROVED" &&
      (payload.status === "REJECTED" || payload.status === "CANCELLED") &&
      sIndex !== -1
    ) {
      const staff = staffList[sIndex];
      if (staff.leave_balance) {
        if (req.leave_type === "CASUAL") {
          staff.leave_balance.casual_used = Math.max(0, staff.leave_balance.casual_used - req.total_days);
        } else if (req.leave_type === "SICK") {
          staff.leave_balance.sick_used = Math.max(0, staff.leave_balance.sick_used - req.total_days);
        } else if (req.leave_type === "ANNUAL") {
          staff.leave_balance.annual_used = Math.max(0, staff.leave_balance.annual_used - req.total_days);
        }
      }
      if (staff.employment.status === "ON_LEAVE") {
        staff.employment.status = "ACTIVE";
      }
      if (!staff.audit_logs) staff.audit_logs = [];
      staff.audit_logs.push({
        id: `audit_${Date.now()}`,
        action: "অনুমোদিত ছুটি বাতিল",
        details: `${req.leave_type_name_bn} (${req.total_days} দিন ফেরত)`,
        user_email: user.email || "অ্যাডমিন",
        created_at: nowStr,
      });
      staffList[sIndex] = staff;
      meta.staff_members = staffList;
      staffMutated = true;
    }

    if (staffMutated || legacyIdx !== -1 || !sqlRes.ok) {
      const saved = await saveMadrasaMetadata(madrasaId, meta);
      if (!saved) {
        return { error: "ছুটির পর্যালোচনা সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
      }
    }

    await __authz.logAudit({
      action:
        payload.status === "APPROVED"
          ? "STAFF_LEAVE_APPROVED"
          : payload.status === "CANCELLED"
            ? "STAFF_LEAVE_CANCELLED"
            : "STAFF_LEAVE_REJECTED",
      entityType: "staff_leave_request",
      entityId: req.id,
      entityLabel: `${req.staff_name} (${req.leave_type_name_bn})`,
      summary: `${req.staff_name}-এর ${req.total_days} দিনের ছুটির আবেদন ${payload.status === "APPROVED" ? "অনুমোদন" : "প্রত্যাখ্যান/বাতিল"} করা হয়েছে।`,
      oldValue: { status: prevStatus },
      newValue: { status: payload.status, review_reason: payload.reviewReason || "" },
      metadata: { storage: sqlRes.storage },
      severity: "INFO",
    });

    revalidatePath("/dashboard/teachers");
    revalidatePath(`/dashboard/teachers/${req.staff_id}`);
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "ছুটি পর্যালোচনায় ত্রুটি হয়েছে।" };
  }
}

/**
 * Generate Monthly Payroll Sheet for all active staff
 */
export async function generateMonthlyPayroll(
  month: string,
  year: string,
  options?: { regenerateCancelled?: boolean }
) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!salaryAccess(__authz,"write")) return {error:"বেতন ব্যবস্থাপনার অনুমতি নেই।"};
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    if (!/^(0?[1-9]|1[0-2])$/.test(month) || !/^\d{4}$/.test(year)) return {error:"মাস ও বছর সঠিক নয়।"};
    month=month.padStart(2,"0");
    const meta = (await getMadrasaMetadata(madrasaId,true)) as MadrasaStaffMetadata;
    const members = (meta.staff_members || []).filter(m=>!m.directory_only && (!m.madrasa_id || m.madrasa_id===madrasaId));

    const activeStaff = members.filter((m) => ["ACTIVE", "ON_LEAVE"].includes(m.employment.status));
    const salaryRecords = meta.staff_salary_records || [], additions:StaffSalaryPaymentRecord[]=[];
    const regenerateCancelled = Boolean(options?.regenerateCancelled);

    let generatedCount = 0;
    const nowStr = new Date().toISOString();

    for (const staff of activeStaff) {
      const samePeriodRecords = salaryRecords.filter(
        (r) =>
          (r.staff_id === staff.id || (staff.legacy_id && r.staff_id === staff.legacy_id)) &&
          Number(r.month) === Number(month) &&
          String(r.year) === year
      );
      const exists = regenerateCancelled
        ? samePeriodRecords.some((r) => r.status !== "CANCELLED")
        : samePeriodRecords.length > 0;

      if (!exists) {
        const contract=salaryTerms(staff.salary,{});
        if(contract.net_salary===0) continue;
        if(Number(staff.salary.net_salary)!==contract.net_salary) return {error:'পুরোনো বেতনের যোগফল মেলেনি। চুক্তি যাচাই করুন।'};
        const sum=(v:object)=>Object.values(v).reduce<number>((a,b)=>a+Math.round(Number(b)*100),0)/100;
        const basic=contract.basic_salary,totAllow=sum(contract.allowances),totDeduct=sum(contract.deductions);
        const cancelledCount = samePeriodRecords.filter((r) => r.status === "CANCELLED").length;
        const recordId =
          regenerateCancelled && cancelledCount > 0
            ? `sal_${staff.id}_${year}_${month}_r${cancelledCount + 1}`
            : `sal_${staff.id}_${year}_${month}`;
        const newRecord: StaffSalaryPaymentRecord = {
          id: recordId,
          madrasa_id: madrasaId,
          staff_id: staff.id,
          staff_name: `${staff.personal.first_name} ${staff.personal.last_name || ""}`.trim(),
          staff_id_code: staff.staff_id_code,
          designation: staff.employment.designation,
          department: staff.employment.department_name || "বিভাগ",
          month: month,
          year: year,
          basic_salary: basic,
          allowances: totAllow,
          deductions: totDeduct,
          net_salary: contract.net_salary,
          status: "PENDING",
          created_at: nowStr,
        };

        additions.push(newRecord);
        generatedCount++;
      }
    }

    const adminDb = await createAdminClient();
    if(additions.length){
      const {error}=await adminDb.rpc('finance_draft_payroll',{t:madrasaId,actor:user.id,staff_before:meta.staff_members || [],payroll_before:salaryRecords,additions});
      if(error) {
        if (regenerateCancelled && String(error.message || "").includes("Invalid payroll draft")) {
          return {
            error:
              "বাতিলকৃত মাসের পেরোল পুনরায় তৈরি করতে supabase_followup148_payroll_regenerate.sql মাইগ্রেশন প্রয়োগ করুন।",
          };
        }
        return {error:'পেরোল সংরক্ষণ হয়নি। বর্তমান চুক্তি ও মাসের পেরোল যাচাই করুন।'};
      }
      invalidateMadrasaMetadataCache?.(madrasaId);
    }

    // Retry-safe GL accrual backfill: ensure all PENDING payroll records for this month/year have a GL accrual posted idempotently.
    const pendingForPeriodMap = new Map<string, StaffSalaryPaymentRecord>();
    for (const r of salaryRecords) {
      if (
        r.status === "PENDING" &&
        Number(r.month) === Number(month) &&
        String(r.year) === year &&
        Number(r.net_salary) > 0 &&
        (!r.madrasa_id || r.madrasa_id === madrasaId)
      ) {
        pendingForPeriodMap.set(r.id, r);
      }
    }
    for (const rec of additions) {
      pendingForPeriodMap.set(rec.id, rec);
    }

    if (pendingForPeriodMap.size > 0) {
      const { postGlForSalaryAccrual } = await import("@/lib/finance/double-entry-server");
      const accrualDate = toDhakaDateString();
      for (const rec of pendingForPeriodMap.values()) {
        const glRes = await postGlForSalaryAccrual(
          {
            madrasaId,
            date: accrualDate,
            payrollRecordId: rec.id,
            staffName: rec.staff_name,
            month: rec.month,
            year: rec.year,
            amount: rec.net_salary,
            actorId: user.id,
          },
          adminDb,
        );
        if (!glRes.ok) {
          return { error: glRes.error || "বেতন বকেয়া জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
        }
      }
    }

    revalidatePath("/dashboard/staff");
    revalidatePath("/dashboard/teachers");
    return { success: true, count: generatedCount };
  } catch (err: any) {
    return { error: err.message || "পেরোল তৈরি করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Process Salary Payment (Mark as Paid and link into Madrasa Accounting Expenses)
 */
export async function processSalaryPayment(payload: {
  recordId: string;
  paymentMethod: string;
  transactionRef?: string;
  remarks?: string;
}) {
  const guard = await writeGuard("staff");
  if (!guard.allowed) return guard.fallback;
  if(!salaryAccess(guard,"write")) return {error:"বেতন পরিশোধের অনুমতি নেই।"};
  if (!guard.madrasaId || !guard.userId) return { error: "প্রতিষ্ঠান বা ব্যবহারকারী পাওয়া যায়নি।" };
  try {
    const db = await createAdminClient();
    const {data,error} = await db.rpc("finance_pay_salary", {
      p_tenant: guard.madrasaId, p_actor: guard.userId, p_record: payload.recordId,p_register:true,
      p_method: payload.paymentMethod, p_ref: payload.transactionRef || "", p_remarks: payload.remarks || "",
    });
    if (error || !data?.expense_id) return { error: error ? postingError(error) : "বেতন ভাউচার নিশ্চিত হয়নি।" };
    invalidateMadrasaMetadataCache?.(guard.madrasaId);
    // Always run idempotent GL payment posting (even when data.already_paid === true) so retries fill any missing GL entry.
    if (typeof db?.from === "function") {
      const { data: expRow, error: expErr } = await db
        .from("expenses")
        .select("id, amount, expense_date, fund_id, fund_name, description")
        .eq("madrasa_id", guard.madrasaId)
        .eq("id", data.expense_id)
        .maybeSingle();
      if (expErr) {
        return { error: expErr.message || "বেতন খরচের তথ্য যাচাই করা যায়নি।" };
      }
      if (expRow && Number(expRow.amount) > 0) {
        const { postGlForSalaryPayment } = await import("@/lib/finance/double-entry-server");
        const glRes = await postGlForSalaryPayment(
          {
            madrasaId: guard.madrasaId,
            date: expRow.expense_date || toDhakaDateString(),
            expenseId: String(data.expense_id),
            payrollRecordId: payload.recordId,
            fundId: expRow.fund_id || "fund-general",
            fundName: expRow.fund_name || undefined,
            amount: Number(expRow.amount),
            description: expRow.description || undefined,
            actorId: guard.userId,
          },
          db,
        );
        if (!glRes.ok) {
          return { error: glRes.error || "বেতন পরিশোধের জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
        }
      }
    }
    for (const path of ["/dashboard/staff", "/dashboard/teachers", "/dashboard/accounting", "/dashboard/accounting/expenses", "/dashboard/accounting/reports", "/dashboard/accounting/chart-of-accounts", "/dashboard/accounting/general-ledger", "/dashboard/accounting/trial-balance"]) revalidatePath(path);
    return { success: true, expenseId: data.expense_id, alreadyPaid: data.already_paid };
  } catch (err: any) {
    return { error: err.message || "বেতন পরিশোধ নিশ্চিত হয়নি।" };
  }
}

/**
 * Cancel an unpaid (PENDING) monthly payroll draft record.
 * - Refuses PAID records (use expense-void flow instead).
 * - Retry-safe if already CANCELLED: idempotently ensures GL accrual reversal completed.
 * - Preserves record history with `status: "CANCELLED"` (excluded from all totals).
 * - Uses CAS update on `madrasas.registration_no` to prevent concurrent lost writes.
 */
export async function cancelPendingSalaryRecord(payload: {
  recordId: string;
  reason?: string;
}) {
  const guard = await writeGuard("staff");
  if (!guard.allowed) return guard.fallback;
  if (!salaryAccess(guard, "write")) {
    return { error: "বেতন ব্যবস্থাপনার অনুমতি নেই।" };
  }
  if (!guard.madrasaId || !guard.userId) {
    return { error: "প্রতিষ্ঠান বা ব্যবহারকারী পাওয়া যায়নি।" };
  }

  const recordId = String(payload?.recordId || "").trim();
  if (!recordId) {
    return { error: "পেরোল রেকর্ড আইডি আবশ্যক।" };
  }

  try {
    const madrasaId = guard.madrasaId;
    const db = await createAdminClient();
    const { data: rawMadrasaRow } = await db
      .from("madrasas")
      .select("id, registration_no")
      .eq("id", madrasaId)
      .maybeSingle();
    const prevRawRegistrationNo =
      typeof rawMadrasaRow?.registration_no === "string" ? rawMadrasaRow.registration_no : null;

    const meta = (await getMadrasaMetadata(madrasaId, true)) as MadrasaStaffMetadata;
    const records = meta.staff_salary_records || [];
    const idx = records.findIndex(
      (r) => r.id === recordId && (!r.madrasa_id || r.madrasa_id === madrasaId)
    );
    if (idx === -1) {
      return { error: "পেরোল রেকর্ড পাওয়া যায়নি।" };
    }

    const target = records[idx];
    if (target.status === "PAID" || Boolean(target.expense_id)) {
      return {
        error:
          "পরিশোধিত বেতন রেকর্ড এখান থেকে বাতিল করা যাবে না। খরচ ভাউচার বাতিল প্রক্রিয়া ব্যবহার করুন।",
      };
    }

    if (target.status === "CANCELLED") {
      // Retry-safe GL reversal: no-op if no accrual exists or already reversed; completes orphaned reversal if previous cancel failed at GL step.
      const { reverseGlForSource } = await import("@/lib/finance/double-entry-server");
      const glRev = await reverseGlForSource(
        {
          madrasaId,
          sourceType: "SALARY_ACCRUAL",
          sourceId: target.id,
          reason:
            target.cancel_reason ||
            String(payload.reason || "").trim() ||
            `পেরোল ড্রাফট বাতিল (${target.month}/${target.year})`,
          actorId: guard.userId,
        },
        db
      );
      if (!glRev.ok) {
        return {
          error:
            glRev.error ||
            "বাতিল পেরোল ড্রাফটের জেনারেল লেজার রিভার্সাল সম্পন্ন হয়নি।",
        };
      }
      return {
        success: true,
        alreadyCancelled: true,
        record: target,
      };
    }

    if (target.status !== "PENDING") {
      return { error: "শুধুমাত্র অপেক্ষমাণ (PENDING) পেরোল ড্রাফট বাতিল করা যাবে।" };
    }

    const nowIso = new Date().toISOString();
    const actorLabel = guard.actorEmail || guard.actorName || guard.userId;
    const cancelReason = String(payload.reason || "").trim();

    const cancelledRecord: StaffSalaryPaymentRecord = {
      ...target,
      status: "CANCELLED",
      cancelled_at: nowIso,
      cancelled_by: actorLabel,
      ...(cancelReason ? { cancel_reason: cancelReason } : {}),
    };

    const updatedRecords = [...records];
    updatedRecords[idx] = cancelledRecord;
    const updatedMeta: MadrasaStaffMetadata = {
      ...meta,
      staff_salary_records: updatedRecords,
    };

    let updateQuery = db
      .from("madrasas")
      .update({ registration_no: JSON.stringify(updatedMeta) })
      .eq("id", madrasaId);
    if (prevRawRegistrationNo !== null) {
      updateQuery = updateQuery.eq("registration_no", prevRawRegistrationNo);
    }
    const { data: savedRow, error: saveError } = await updateQuery.select("id").maybeSingle();

    if (saveError) {
      if (String(saveError.message || "").includes("সংরক্ষিত পেরোল বদলানো যাবে না")) {
        return {
          error:
            "পেরোল ড্রাফট বাতিল চালু করতে Round 15 মাইগ্রেশন (supabase_round15_payroll_cancel_migration.sql) প্রয়োগ করুন।",
        };
      }
      return {
        error: saveError.message || "পেরোল ড্রাফট বাতিল সংরক্ষণ করা যায়নি।",
      };
    }
    if (!savedRow) {
      return {
        error: "রেকর্ডটি অন্য কোথাও পরিবর্তিত হয়েছে। অনুগ্রহ করে রিফ্রেশ করে আবার চেষ্টা করুন।",
      };
    }
    invalidateMadrasaMetadataCache?.(madrasaId);

    // Auto-reverse the GL salary accrual entry idempotently (pre-migration safe: no-op if GL tables absent).
    const { reverseGlForSource } = await import("@/lib/finance/double-entry-server");
    const glRev = await reverseGlForSource(
      {
        madrasaId,
        sourceType: "SALARY_ACCRUAL",
        sourceId: target.id,
        reason: cancelReason || `পেরোল ড্রাফট বাতিল (${target.month}/${target.year})`,
        actorId: guard.userId,
      },
      db
    );
    if (!glRev.ok) {
      return {
        error:
          glRev.error ||
          "পেরোল ড্রাফট বাতিল হয়েছে, তবে জেনারেল লেজার অ্যাক্রুয়াল রিভার্সাল সম্পন্ন হয়নি।",
      };
    }

    await logAuditEvent({
      madrasaId,
      actorId: guard.userId,
      actorEmail: guard.actorEmail || null,
      actorName: guard.actorName || null,
      module: "finance",
      action: "PAYROLL_RECORD_CANCELLED",
      entityType: "payroll_record",
      entityId: target.id,
      entityLabel: `${target.staff_name} (${target.month}/${target.year})`,
      summary: `${actorLabel} পেরোল ড্রাফট বাতিল করেছেন — ${target.staff_name} (${target.month}/${target.year}), ৳${target.net_salary}${cancelReason ? ` — কারণ: ${cancelReason}` : ""}`,
      oldValue: {
        status: target.status,
        net_salary: target.net_salary,
        month: target.month,
        year: target.year,
      },
      newValue: {
        status: "CANCELLED",
        cancelled_at: nowIso,
        cancelled_by: actorLabel,
        cancel_reason: cancelReason || null,
      },
      metadata: {
        staff_id: target.staff_id,
        gl_reversed: Boolean(glRev.entryId && !glRev.alreadyReversed && !glRev.skippedPreMigration),
      },
      severity: "WARNING",
    });

    for (const path of [
      "/dashboard/staff",
      "/dashboard/teachers",
      "/dashboard/accounting",
      "/dashboard/accounting/general-ledger",
      "/dashboard/accounting/trial-balance",
    ]) {
      try {
        revalidatePath(path);
      } catch {}
    }

    return {
      success: true,
      alreadyCancelled: false,
      record: cancelledRecord,
      glReversed: Boolean(glRev.entryId && !glRev.skippedPreMigration),
    };
  } catch (err: any) {
    return { error: err?.message || "পেরোল ড্রাফট বাতিল করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Upload / Add Staff Document
 */
export async function addStaffDocument(payload: {
  staffId: string;
  title: string;
  documentType: "NID" | "CERTIFICATE" | "EXPERIENCE" | "APPOINTMENT_LETTER" | "CONTRACT" | "PHOTO" | "OTHER";
  fileUrl: string;
  fileName?: string;
  issueDate?: string;
  expiryDate?: string;
  notes?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const trimmedTitle = String(payload.title || "").trim();
    if (!trimmedTitle) return { error: "ডকুমেন্টের শিরোনাম আবশ্যক।" };
    if (!VALID_STAFF_DOC_TYPES.has(payload.documentType)) {
      return { error: "অবৈধ ডকুমেন্টের ধরন।" };
    }
    if (!isSafeDocumentUrl(payload.fileUrl)) {
      return { error: "ডকুমেন্টের ফাইল লিংক বৈধ নয়।" };
    }

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    let staffList = meta.staff_members || [];

    const index = staffList.findIndex((s) => s.id === payload.staffId);
    if (index === -1) return { error: "কর্মী পাওয়া যায়নি।" };

    const staff = staffList[index];
    const nowStr = new Date().toISOString();

    const docId = `doc_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
    const newDoc = {
      id: docId,
      title: trimmedTitle,
      document_type: payload.documentType,
      file_url: payload.fileUrl.trim(),
      file_name: (payload.fileName || trimmedTitle).trim(),
      issue_date: payload.issueDate,
      expiry_date: payload.expiryDate,
      uploaded_at: nowStr,
      notes: payload.notes,
    };

    if (!staff.documents) staff.documents = [];
    staff.documents.unshift(newDoc);

    if (!staff.audit_logs) staff.audit_logs = [];
    staff.audit_logs.push({
      id: `audit_${Date.now()}`,
      action: "ডকুমেন্ট আপলোড",
      details: `${trimmedTitle} (${payload.documentType})`,
      user_email: user.email || "অ্যাডমিন",
      created_at: nowStr,
    });

    staffList[index] = staff;
    meta.staff_members = staffList;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "ডকুমেন্ট সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath(`/dashboard/teachers/${payload.staffId}`);
    return { success: true, document: newDoc };
  } catch (err: any) {
    return { error: err.message || "ডকুমেন্ট সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Delete Staff Document
 */
export async function deleteStaffDocument(staffId: string, documentId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    let staffList = meta.staff_members || [];

    const index = staffList.findIndex((s) => s.id === staffId);
    if (index === -1) return { error: "কর্মী পাওয়া যায়নি।" };

    const staff = staffList[index];
    const docs = staff.documents || [];
    if (!docs.some((d) => d.id === documentId)) {
      return { error: "ডকুমেন্ট পাওয়া যায়নি।" };
    }
    staff.documents = docs.filter((d) => d.id !== documentId);

    staffList[index] = staff;
    meta.staff_members = staffList;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "ডকুমেন্ট মুছে ফেলা সংরক্ষণ করা যায়নি।" };
    }

    revalidatePath(`/dashboard/teachers/${staffId}`);
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "ডকুমেন্ট মুছে ফেলতে সমস্যা হয়েছে।" };
  }
}

/**
 * Generate or Reissue Digital Staff ID Card
 */
export async function generateStaffIdCard(staffId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    let staffList = meta.staff_members || [];

    const index = staffList.findIndex((s) => s.id === staffId);
    if (index === -1) return { error: "কর্মী পাওয়া যায়নি।" };

    const staff = staffList[index];
    const currentYear = getDhakaYear();
    const token = generateStaffVerificationToken(madrasaId, staffId);

    staff.id_card = {
      card_number: `QM-${staff.staff_id_code}`,
      issue_date: toDhakaDateString(),
      expiry_date: `${currentYear + 2}-12-31`,
      verification_token: token,
      is_revoked: false,
    };

    const nowStr = new Date().toISOString();
    if (!staff.audit_logs) staff.audit_logs = [];
    staff.audit_logs.push({
      id: `audit_${Date.now()}`,
      action: "ডিজিটাল আইডি কার্ড তৈরি / রি-ইস্যু",
      details: `কার্ড নম্বর: QM-${staff.staff_id_code}`,
      user_email: user.email || "অ্যাডমিন",
      created_at: nowStr,
    });

    staffList[index] = staff;
    meta.staff_members = staffList;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "আইডি কার্ড সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath(`/dashboard/teachers/${staffId}`);
    return { success: true, idCard: staff.id_card };
  } catch (err: any) {
    return { error: err.message || "আইডি কার্ড তৈরি করতে সমস্যা হয়েছে।" };
  }
}

/**
 * Public Safe Verification of Staff ID QR Code
 */
export async function verifyStaffQrToken(token: string, scopedMadrasaId?: string) {
  try {
    const trimmed = String(token || "").trim();
    if (trimmed.length < 12 || trimmed.length > 128 || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
      return { status: "INVALID", message: "অকার্যকর বা অননুমোদিত কিউআর কোড।" };
    }

    if (!checkQrVerifyRateLimit(trimmed.slice(0, 24))) {
      return { status: "RATE_LIMITED", message: "অত্যধিক ভেরিফিকেশন অনুরোধ। কিছুক্ষণ পর আবার চেষ্টা করুন।" };
    }

    const adminClient = await createAdminClient();
    let query = adminClient.from("madrasas").select("id, name, registration_no");
    if (scopedMadrasaId && String(scopedMadrasaId).trim()) {
      query = query.eq("id", String(scopedMadrasaId).trim());
    }
    const { data: madrasas, error } = await query;

    if (error || !madrasas) {
      return { status: "NOT_FOUND", message: "ভেরিফিকেশন রেকর্ড পাওয়া যায়নি।" };
    }

    const todayStr = toDhakaDateString();

    for (const m of madrasas) {
      if (m.registration_no && m.registration_no.startsWith("{")) {
        try {
          const parsed = JSON.parse(m.registration_no);
          const staffList: StaffMember[] = parsed.staff_members || [];
          const matched = staffList.find((s) => s.id_card?.verification_token === trimmed);

          if (matched) {
            let cardStatus: "VERIFIED" | "INACTIVE" | "REVOKED" | "EXPIRED" = "VERIFIED";
            if (matched.id_card?.is_revoked || matched.employment.status === "TERMINATED") {
              cardStatus = "REVOKED";
            } else if (
              matched.employment.status === "INACTIVE" ||
              matched.employment.status === "RESIGNED" ||
              matched.employment.status === "SUSPENDED"
            ) {
              cardStatus = "INACTIVE";
            } else if (
              matched.id_card?.expiry_date &&
              matched.id_card.expiry_date < todayStr
            ) {
              cardStatus = "EXPIRED";
            }

            return {
              status: cardStatus,
              staff: {
                name: `${matched.personal.first_name} ${matched.personal.last_name || ""}`.trim(),
                name_bn: matched.personal.full_name_bn,
                designation: matched.employment.designation,
                department: matched.employment.department_name,
                staff_id: matched.staff_id_code,
                card_number: matched.id_card?.card_number,
                madrasa_name: m.name,
                issue_date: matched.id_card?.issue_date,
                expiry_date: matched.id_card?.expiry_date,
                photo_url: matched.personal.photo_url,
              },
            };
          }
        } catch {
          // continue
        }
      }
    }

    return { status: "INVALID", message: "অকার্যকর বা অননুমোদিত কিউআর কোড।" };
  } catch (err: any) {
    return { status: "ERROR", message: "ভেরিফিকেশন সার্ভার ত্রুটি।" };
  }
}

/**
 * Configure Custom Categories, Departments, Designations & ID Prefix
 */
export async function updateStaffSettings(payload: {
  categories?: StaffCategory[];
  departments?: StaffDepartment[];
  designations?: StaffDesignation[];
  idPrefix?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;

    if (payload.idPrefix !== undefined) {
      const normalized = normalizeStaffIdPrefix(payload.idPrefix);
      if (!normalized) {
        return { error: "স্টাফ আইডি প্রিফিক্স অবশ্যই ২ থেকে ৮ অক্ষরের ইংরেজি অক্ষর বা সংখ্যা (A-Z, 0-9) হতে হবে।" };
      }
      meta.staff_id_prefix = normalized;
    }

    if (payload.categories !== undefined) {
      if (!Array.isArray(payload.categories)) return { error: "ক্যাটাগরি তালিকা সঠিক নয়।" };
      const seenIds = new Set<string>();
      const cleaned: StaffCategory[] = [];
      for (const c of payload.categories) {
        const id = String(c?.id || "").trim();
        const name = String(c?.name || "").trim();
        if (!id || !name || seenIds.has(id)) {
          return { error: "প্রতিটি ক্যাটাগরির ইউনিক আইডি ও নাম আবশ্যক।" };
        }
        const code = VALID_CATEGORY_CODES.has(String(c?.code || "custom"))
          ? (c.code as StaffCategory["code"])
          : "custom";
        seenIds.add(id);
        cleaned.push({
          id,
          name,
          name_en: String(c?.name_en || name).trim(),
          code,
          description: c?.description ? String(c.description).trim() : undefined,
          is_system: Boolean(c?.is_system || SYSTEM_STAFF_CATEGORY_IDS.has(id)),
        });
      }
      meta.staff_categories = cleaned;
    }

    if (payload.departments !== undefined) {
      if (!Array.isArray(payload.departments)) return { error: "বিভাগ তালিকা সঠিক নয়।" };
      const seenIds = new Set<string>();
      const cleaned: StaffDepartment[] = [];
      for (const d of payload.departments) {
        const id = String(d?.id || "").trim();
        const name = String(d?.name || "").trim();
        if (!id || !name || seenIds.has(id)) {
          return { error: "প্রতিটি বিভাগের ইউনিক আইডি ও নাম আবশ্যক।" };
        }
        seenIds.add(id);
        cleaned.push({
          id,
          name,
          name_en: String(d?.name_en || name).trim(),
          code: String(d?.code || id).trim(),
          head_staff_id: d?.head_staff_id ? String(d.head_staff_id).trim() : undefined,
          description: d?.description ? String(d.description).trim() : undefined,
        });
      }
      meta.staff_departments = cleaned;
    }

    if (payload.designations !== undefined) {
      if (!Array.isArray(payload.designations)) return { error: "পদবী তালিকা সঠিক নয়।" };
      const seenIds = new Set<string>();
      const cleaned: StaffDesignation[] = [];
      for (const ds of payload.designations) {
        const id = String(ds?.id || "").trim();
        const name = String(ds?.name || "").trim();
        if (!id || !name || seenIds.has(id)) {
          return { error: "প্রতিটি পদবীর ইউনিক আইডি ও নাম আবশ্যক।" };
        }
        seenIds.add(id);
        cleaned.push({
          id,
          name,
          category_id: String(ds?.category_id || "cat-teaching").trim(),
          department_id: ds?.department_id ? String(ds.department_id).trim() : undefined,
          description: ds?.description ? String(ds.description).trim() : undefined,
        });
      }
      meta.staff_designations = cleaned;
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "সেটিংস সংরক্ষণ করা যায়নি। অনুগ্রহ করে পুনরায় চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/teachers");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সেটিংস সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Fetch all staff metadata for the current user's madrasa
 */
export async function getStaffMetadataFull() {
  const access=await writeGuard('staffRead');
  if(!access.allowed || !access.madrasaId) throw Error('কর্মীর প্রোফাইল দেখার অনুমতি নেই।');
  const madrasaId=access.madrasaId, madrasaInfo=toPublicMadrasaInfo(await getMadrasaInfo(madrasaId));
  const meta = (await getMadrasaMetadata(madrasaId,true)) as MadrasaStaffMetadata;
  const members=await directoryMembers(madrasaId,meta);
  const salaryVisible=salaryAccess(access,"read"),salaryEditable=salaryAccess(access,"write");
  const {getCurrentUserMaskingContext,maskStaffSensitiveFields}=await import('@/lib/data-access-guards');
  const {allowUnmasked}=await getCurrentUserMaskingContext('staff','phone');
  const leaveRequestsRes = await listStructuredStaffLeaves(
    madrasaId,
    meta.staff_leave_requests || []
  );

  return {
    salaryVisible,salaryEditable,staff_members:members.map(m=>maskStaffSensitiveFields(staffForView(m,salaryVisible),allowUnmasked)),
    categories: meta.staff_categories && meta.staff_categories.length > 0 ? meta.staff_categories : DEFAULT_STAFF_CATEGORIES,
    departments: meta.staff_departments && meta.staff_departments.length > 0 ? meta.staff_departments : DEFAULT_STAFF_DEPARTMENTS,
    designations: meta.staff_designations && meta.staff_designations.length > 0 ? meta.staff_designations : DEFAULT_STAFF_DESIGNATIONS,
    leave_requests: leaveRequestsRes.leaves,
    salary_records: salaryVisible ? (meta.staff_salary_records || []).filter(r=>!r.madrasa_id || r.madrasa_id===madrasaId).map(r=>allowUnmasked ? r : {...r,transaction_ref:undefined,remarks:undefined}) : [],
    madrasa_info: madrasaInfo,
  };
}

export async function addStaffDepartment(name: string, nameEn?: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const trimmedName = String(name || "").trim();
    if (!trimmedName) return { error: "বিভাগের নাম আবশ্যক।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const depts = meta.staff_departments || DEFAULT_STAFF_DEPARTMENTS;
    if (depts.some((d) => d.name.trim().toLowerCase() === trimmedName.toLowerCase())) {
      return { error: "এই নামের বিভাগ ইতিমধ্যে রয়েছে।" };
    }
    const newDept: StaffDepartment = {
      id: `dept_${Date.now()}_${crypto.randomUUID().slice(0, 4)}`,
      name: trimmedName,
      name_en: String(nameEn || trimmedName).trim(),
      code: `DEPT-${depts.length + 1}`,
    };
    meta.staff_departments = [...depts, newDept];
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "বিভাগ সংরক্ষণ করা যায়নি।" };
    return { success: true, department: newDept };
  } catch (err: any) {
    return { error: err.message || "বিভাগ যোগ করা যায়নি।" };
  }
}

export async function deleteStaffDepartment(deptId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const depts = meta.staff_departments || DEFAULT_STAFF_DEPARTMENTS;
    if (!depts.some((d) => d.id === deptId)) {
      return { error: "বিভাগটি পাওয়া যায়নি।" };
    }
    const inUse = (meta.staff_members || []).some((m) => m.employment?.department_id === deptId);
    if (inUse) {
      return { error: "এই বিভাগে কর্মী যুক্ত রয়েছেন; আগে কর্মীদের অন্য বিভাগে স্থানান্তর করুন।" };
    }
    meta.staff_departments = depts.filter((d) => d.id !== deptId);
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "বিভাগ মুছে ফেলা সংরক্ষণ করা যায়নি।" };
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "বিভাগ মুছে ফেলা যায়নি।" };
  }
}

export async function addStaffDesignation(name: string, departmentId?: string, nameEn?: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const trimmedName = String(name || "").trim();
    if (!trimmedName) return { error: "পদবীর নাম আবশ্যক।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const designations = meta.staff_designations || DEFAULT_STAFF_DESIGNATIONS;
    const depts = meta.staff_departments || DEFAULT_STAFF_DEPARTMENTS;
    if (designations.some((d) => d.name.trim().toLowerCase() === trimmedName.toLowerCase())) {
      return { error: "এই নামের পদবী ইতিমধ্যে রয়েছে।" };
    }
    const dept = departmentId ? depts.find((d) => d.id === departmentId) : undefined;
    if (departmentId && !dept) {
      return { error: "নির্বাচিত বিভাগটি পাওয়া যায়নি।" };
    }

    let derivedCat = "cat-teaching";
    if (dept) {
      if (dept.id === "dept-academic" || dept.code === "academic") derivedCat = "cat-teaching";
      else if (dept.id === "dept-admin" || dept.id === "dept-accounts" || dept.code === "admin" || dept.code === "accounts") derivedCat = "cat-admin";
      else if (dept.id === "dept-library" || dept.id === "dept-hostel" || dept.id === "dept-maintenance" || dept.code === "library" || dept.code === "hostel" || dept.code === "maintenance") derivedCat = "cat-support";
      else derivedCat = "cat-management";
    }

    const newDes: StaffDesignation = {
      id: `des_${Date.now()}_${crypto.randomUUID().slice(0, 4)}`,
      name: trimmedName,
      category_id: derivedCat,
      department_id: departmentId,
    };
    meta.staff_designations = [...designations, newDes];
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "পদবী সংরক্ষণ করা যায়নি।" };
    return { success: true, designation: newDes };
  } catch (err: any) {
    return { error: err.message || "পদবী যোগ করা যায়নি।" };
  }
}

export async function deleteStaffDesignation(desId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const designations = meta.staff_designations || DEFAULT_STAFF_DESIGNATIONS;
    const target = designations.find((d) => d.id === desId);
    if (!target) {
      return { error: "পদবীটি পাওয়া যায়নি।" };
    }
    const inUse = (meta.staff_members || []).some(
      (m) => String(m.employment?.designation || "").trim().toLowerCase() === target.name.trim().toLowerCase()
    );
    if (inUse) {
      return { error: "এই পদবীতে কর্মী যুক্ত রয়েছেন; আগে কর্মীদের পদবী পরিবর্তন করুন।" };
    }
    meta.staff_designations = designations.filter((d) => d.id !== desId);
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "পদবী মুছে ফেলা সংরক্ষণ করা যায়নি।" };
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "পদবী মুছে ফেলা যায়নি।" };
  }
}

export async function addStaffCategory(name: string, code: any = "custom", nameEn?: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const trimmedName = String(name || "").trim();
    if (!trimmedName) return { error: "ক্যাটাগরির নাম আবশ্যক।" };
    const safeCode = VALID_CATEGORY_CODES.has(String(code || "custom"))
      ? (String(code || "custom") as StaffCategory["code"])
      : "custom";

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const cats = meta.staff_categories || DEFAULT_STAFF_CATEGORIES;
    if (cats.some((c) => c.name.trim().toLowerCase() === trimmedName.toLowerCase())) {
      return { error: "এই নামের ক্যাটাগরি ইতিমধ্যে রয়েছে।" };
    }
    const newCat: StaffCategory = {
      id: `cat_${Date.now()}_${crypto.randomUUID().slice(0, 4)}`,
      name: trimmedName,
      name_en: String(nameEn || trimmedName).trim(),
      code: safeCode,
    };
    meta.staff_categories = [...cats, newCat];
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "ক্যাটাগরি সংরক্ষণ করা যায়নি।" };
    return { success: true, category: newCat };
  } catch (err: any) {
    return { error: err.message || "ক্যাটাগরি যোগ করা যায়নি।" };
  }
}

export async function deleteStaffCategory(catId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  {
    const __authz = await writeGuard("staff");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অনুমতি নেই।" };
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const cats = meta.staff_categories || DEFAULT_STAFF_CATEGORIES;
    const target = cats.find((c) => c.id === catId);
    if (!target) {
      return { error: "ক্যাটাগরিটি পাওয়া যায়নি।" };
    }
    if (target.is_system || SYSTEM_STAFF_CATEGORY_IDS.has(target.id)) {
      return { error: "সিস্টেম ক্যাটাগরি মুছে ফেলা যাবে না।" };
    }
    const inUse = (meta.staff_members || []).some((m) => m.employment?.category_id === catId);
    if (inUse) {
      return { error: "এই ক্যাটাগরিতে কর্মী যুক্ত রয়েছেন; আগে কর্মীদের ক্যাটাগরি পরিবর্তন করুন।" };
    }
    meta.staff_categories = cats.filter((c) => c.id !== catId);
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "ক্যাটাগরি মুছে ফেলা সংরক্ষণ করা যায়নি।" };
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "ক্যাটাগরি মুছে ফেলা যায়নি।" };
  }
}

/**
 * Permanently delete a teacher or staff member from both metadata and SQL tables with full safety checks.
 * - Blocks delete when payroll, attendance, or subject assignments exist (instructs admin to archive).
 * - Deletes teachers/teacher_subjects strictly by ID + madrasa_id (never by email).
 * - Disables/deletes linked auth/users login account (protecting last active admin & self-delete).
 */
export async function deleteStaffMember(staffId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  const __authz = await writeGuard("staff");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

    const adminClient = await createAdminClient();

    // 1. Fetch metadata
    const meta = (await getMadrasaMetadata(madrasaId)) as MadrasaStaffMetadata;
    const staffMembers = meta.staff_members || [];

    const targetStaff = staffMembers.find((s) => s.id === staffId || (s as any).legacy_id === staffId);
    if (!targetStaff) {
      return { error: "কর্মী পাওয়া যায়নি।" };
    }

    const idsToDelete = Array.from(
      new Set([targetStaff.id, (targetStaff as any).legacy_id, staffId].filter(Boolean) as string[])
    );

    if (
      (meta.staff_salary_records || []).some(
        (r) =>
          idsToDelete.includes(r.staff_id) &&
          (r.status === "PAID" || r.expense_id || r.finance_drafted)
      )
    ) {
      return { error: "পেরোলসহ কর্মী মুছবেন না। আর্কাইভ করুন।" };
    }

    // Check teacher_attendance and teacher_subjects before allowing hard delete
    if (typeof adminClient?.from === "function") {
      const { data: attRows, error: attErr } = await adminClient
        .from("teacher_attendance")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .in("teacher_id", idsToDelete)
        .limit(1);
      if (attErr && attErr.code !== "42P01") {
        return { error: "শিক্ষকের হাজিরা রেকর্ড যাচাই করা যায়নি।" };
      }
      if (Array.isArray(attRows) && attRows.length > 0) {
        return {
          error: "এই কর্মী/শিক্ষকের হাজিরা রেকর্ড রয়েছে; স্থায়ীভাবে মুছে না ফেলে আর্কাইভ (Inactive/Resigned) করুন।",
        };
      }

      const { data: subRows, error: subErr } = await adminClient
        .from("teacher_subjects")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .in("teacher_id", idsToDelete)
        .limit(1);
      if (subErr && subErr.code !== "42P01") {
        return { error: "শিক্ষকের বিষয় বণ্টন যাচাই করা যায়নি।" };
      }
      if (Array.isArray(subRows) && subRows.length > 0) {
        return {
          error: "এই শিক্ষকের ক্লাস/বিষয় বণ্টন সক্রিয় রয়েছে; আগে বিষয় বণ্টন সরান বা আর্কাইভ করুন।",
        };
      }
    }

    // Identify linked login user (via staff.auth_user_id or users.teacher_id)
    let linkedUserId: string | null = targetStaff.auth_user_id || null;
    if (!linkedUserId && typeof adminClient?.from === "function") {
      const { data: linkedUserRows } = await adminClient
        .from("users")
        .select("id")
        .eq("madrasa_id", madrasaId)
        .in("teacher_id", idsToDelete)
        .limit(1);
      if (Array.isArray(linkedUserRows) && linkedUserRows[0]?.id) {
        linkedUserId = String(linkedUserRows[0].id);
      }
    }

    if (linkedUserId) {
      if (linkedUserId === user.id) {
        return { error: "নিজের সক্রিয় লগইনযুক্ত কর্মী রেকর্ড মুছে ফেলা যাবে না।" };
      }
      if (typeof adminClient?.from === "function") {
        const { data: tenantUsers } = await adminClient
          .from("users")
          .select("id, role")
          .eq("madrasa_id", madrasaId);
        const linkedRow = (tenantUsers || []).find((u: any) => u.id === linkedUserId);
        if (linkedRow && (linkedRow.role === "super_admin" || linkedRow.role === "admin")) {
          const remainingAdmins = (tenantUsers || []).filter(
            (u: any) =>
              u.id !== linkedUserId &&
              (u.role === "super_admin" || u.role === "admin")
          );
          if (remainingAdmins.length === 0) {
            return {
              error: "মাদ্রাসার সর্বশেষ অ্যাডমিন অ্যাকাউন্টযুক্ত কর্মী মুছে ফেলা যাবে না।",
            };
          }
        }
      }
    }

    const targetEmail = targetStaff?.contact?.email?.trim();

    // 2. Remove from staff_members array and associated metadata
    meta.staff_members = staffMembers.filter(
      (s) => !idsToDelete.includes(s.id) && !idsToDelete.includes((s as any).legacy_id)
    );

    if (meta.staff_leave_requests) {
      meta.staff_leave_requests = meta.staff_leave_requests.filter(
        (l) => !idsToDelete.includes(l.staff_id)
      );
    }
    if (meta.staff_salary_records) {
      meta.staff_salary_records = meta.staff_salary_records.filter(
        (r) => !idsToDelete.includes(r.staff_id)
      );
    }
    if (linkedUserId && meta.user_security_profiles && typeof meta.user_security_profiles === "object") {
      const nextSec = { ...meta.user_security_profiles };
      delete nextSec[linkedUserId];
      meta.user_security_profiles = nextSec;
    }

    // Add Audit Log
    const auditLogs = meta.staff_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      action: "DELETE_STAFF",
      details: `${targetStaff?.personal?.full_name_bn || targetStaff?.personal?.first_name || "স্টাফ"} সদস্যকে ডাটাবেজ থেকে মুছে ফেলা হয়েছে।`,
      user_email: user.email || "অ্যাডমিন",
      created_at: new Date().toISOString(),
    });
    meta.staff_audit_logs = auditLogs.slice(0, 50);

    if (!(await saveMadrasaMetadata(madrasaId, meta))) {
      return { error: "রেকর্ড বদলেছে। রিফ্রেশ করুন।" };
    }
    for (const delId of idsToDelete) {
      await deleteStructuredStaffLeavesForStaff(madrasaId, delId);
    }

    // 3. Soft-delete from SQL `teachers` table strictly by ID + madrasa_id (never by email!)
    const { error: teacherDelErr } = await softDeleteRows(
      adminClient,
      "teachers",
      (q) => q.in("id", idsToDelete).eq("madrasa_id", madrasaId),
    );
    if (teacherDelErr) {
      return { error: `শিক্ষক টেবিল থেকে মুছে ফেলা ব্যর্থ হয়েছে: ${teacherDelErr.message}` };
    }

    // 4. Delete from `teacher_subjects` table strictly scoped by madrasa_id
    const { error: subDelErr } = await adminClient
      .from("teacher_subjects")
      .delete()
      .in("teacher_id", idsToDelete)
      .eq("madrasa_id", madrasaId);
    if (subDelErr && subDelErr.code !== "42P01") {
      return { error: `শিক্ষকের বিষয় বণ্টন পরিষ্কার করতে ব্যর্থ হয়েছে: ${subDelErr.message}` };
    }

    // 5. Disable/delete linked Auth + users login account so terminated/deleted staff cannot log back in
    if (linkedUserId) {
      const { error: usersDelErr } = await adminClient
        .from("users")
        .delete()
        .eq("id", linkedUserId)
        .eq("madrasa_id", madrasaId);
      if (usersDelErr) {
        return { error: `সংযুক্ত ইউজার প্রোফাইল মুছে ফেলা ব্যর্থ হয়েছে: ${usersDelErr.message}` };
      }

      if (adminClient.auth?.admin?.deleteUser) {
        const { error: authDelErr } = await adminClient.auth.admin.deleteUser(linkedUserId);
        if (authDelErr) {
          return { error: `সংযুক্ত লগইন অ্যাকাউন্ট বন্ধ করা যায়নি: ${authDelErr.message}` };
        }
      }
    }

    const staffName =
      targetStaff?.personal?.full_name_bn ||
      targetStaff?.personal?.first_name ||
      "স্টাফ";
    await __authz.logAudit({
      module: "staff",
      action: "STAFF_DELETED",
      entityType: "staff",
      entityId: staffId,
      entityLabel: staffName,
      summary: `${staffName} (স্টাফ/শিক্ষক) সদস্যকে ডাটাবেজ থেকে মুছে ফেলা হয়েছে।`,
      oldValue: {
        id: targetStaff.id,
        name: staffName,
        email: targetEmail || null,
        linked_user_id: linkedUserId,
        designation: targetStaff.employment?.designation || null,
        department_id: targetStaff.employment?.department_id || null,
      },
      severity: "CRITICAL",
    });

    revalidatePath("/dashboard/staff");
    revalidatePath("/dashboard/teachers");

    return {
      success: true,
      message: `${targetStaff?.personal?.full_name_bn || targetStaff?.personal?.first_name || "শিক্ষক/স্টাফ"} সদস্যকে সফলভাবে মুছে ফেলা হয়েছে।`,
    };
  } catch (err: any) {
    console.error("Catch in deleteStaffMember:", err);
    return { error: err.message || "স্টাফ সদস্য মুছে ফেলতে সমস্যা হয়েছে।" };
  }
}

