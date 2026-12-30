import {
  financeReadPermissions,
  financeDeniedRoles,
  financeRoles as FINANCE_ROLE_NAMES,
  financeWritePermissions as FINANCE_PERMS,
  financeOnlyCreatePermissions,
  financeOnlyEditPermissions,
  financeDeletePermissions,
  financeManagePermissions,
  financeManageRoles,
  financeRestoreRoles,
  financeAdminDeleteRoles,
  zakatReadPermissions,
  zakatCreatePermissions,
  zakatEditPermissions,
  zakatDeletePermissions,
  zakatApprovePermissions,
  zakatManagePermissions,
  fundraisingReadPermissions,
  fundraisingCreatePermissions,
  fundraisingEditPermissions,
  fundraisingDeletePermissions,
  fundraisingApprovePermissions,
  fundraisingManagePermissions,
} from './finance/access';
export {
  canReadSchoolFinance,
  canReadZakatOrFundraising,
  canApproveZakatOrFundraising,
  canManageZakatOrFundraising,
  canManageFinance,
  canRestoreVoidedFinance,
} from './finance/access';
import { HEALTH_ROLES } from "@/lib/student-health/model";
import { cache } from "react";
import { createAdminClient, getWebAppSession } from "@/lib/supabase/server";
import { requirePermission } from "@/lib/permissions-server";
import { logAuditEvent, type AuditSeverity } from "@/lib/audit-log";
import type { PermissionRiskLevel } from "@/lib/permissions";

export { logAuditEvent };

/**
 * ============================================================================
 * CR-2 · সব Server Action-এর জন্য কেন্দ্রীয় authorization choke point
 * ============================================================================
 *
 * সমস্যা: প্রায় ৫০টি action ফাইলে ৪০০+ server action ছিল, যেগুলোতে কেবল
 * `if (!user) return { error: "Unauthorized" }` ছিল — কোনো Permission/role যাচাই নয়।
 * ফলে কোনো লগইন করা অ্যাকাউন্ট (এমনকি অভিভাবক/শিক্ষার্থী পোর্টালের টোকেন বা সাসপেন্ডেড
 * অ্যাকাউন্টও) ব্রাউজার থেকে সরাসরি যেকোনো action invoke করে ডেটা লেখা/মুছে ফেলতে পারত।
 * RLS থাকলেও একই মাদ্রাসার সব ইউজারের জন্য সমান অনুমতি দেয়, তাই সেটি রক্ষা করে না।
 *
 * সমাধান: প্রতিটি write action-এর শুরুতে একটি একক guard যুক্ত করা হয় (স্ক্রিপ্টে
 * স্বয়ংক্রিয়ভাবে বসানো) — `writeGuard("<module>")`। এটি:
 *   ১. লগইন + অ্যাকাউন্ট স্ট্যাটাস (SUSPENDED/DISABLED → বন্ধ) যাচাই করে
 *   ২. ইউজারের মাদ্রাসা (tenant) রেজলভ করে — না পেলে fail-closed
 *   ৩. মডিউল-ভিত্তিক পারমিশন/রোল নীতি প্রয়োগ করে
 *   ৪. পোর্টাল-রোল (student/parent) কে ড্যাশবোর্ড write path থেকে সরাসরি ব্লক করে
 *   ৫. ইউনিফাইড `logAuditEvent` মিডলওয়্যার সংযুক্ত করে (অননুমোদিত চেষ্টা অটো-লগ + বাউন্ড `logAudit`)
 *
 * `requirePermission`-এর মতোই OR শর্ত: permissions **অথবা** roles-এর যেকোনো একটি মিললেই অনুমতি।
 */

export type ModuleKey =
  | "financeRead"
  | "finance"
  | "financeCreate"
  | "financeEdit"
  | "financeDelete"
  | "financeRestore"
  | "financeManage"
  | "cashbookClose"
  | "feeCreate"
  | "feeEdit"
  | "feeDelete"
  | "zakatRead"
  | "zakat"
  | "zakatEdit"
  | "zakatDelete"
  | "zakatApprove"
  | "zakatManage"
  | "fundraisingRead"
  | "fundraising"
  | "fundraisingEdit"
  | "fundraisingDelete"
  | "fundraisingApprove"
  | "fundraisingManage"
  | "users"
  | "roles"
  | "student_health"
  | "studentsRead"
  | "students"
  | "teachersRead"
  | "teachers"
  | "attendanceRead"
  | "attendance"
  | "attendanceApprove"
  | "attendanceDelete"
  | "exams"
  | "examsAdmin"
  | "hifzRead"
  | "hifz"
  | "hifzDelete"
  | "routineRead"
  | "routine"
  | "routineDelete"
  | "classesRead"
  | "classes"
  | "classesAdmin"
  | "subjectsRead"
  | "subjects"
  | "subjectsAdmin"
  | "library"
  | "inventory"
  | "transportRead"
  | "transport"
  | "communication"
  | "boardingRead"
  | "boarding"
  | "boardingDelete"
  | "staffRead"
  | "staff"
  | "sessionsRead"
  | "sessions"
  | "admissions"
  | "id_cardsRead"
  | "id_cards"
  | "certificates"
  | "backup"
  | "kitabRead"
  | "kitab"
  | "kitabDelete"
  | "leavesRead"
  | "leaves"
  | "leavesApprove"
  | "leavesDelete"
  | "holidaysRead"
  | "holidays"
  | "syllabusRead"
  | "syllabus"
  | "syllabusAdmin"
  | "questionsRead"
  | "questions"
  | "questionsAdmin"
  | "biometricRead"
  | "biometric"
  | "approvalsRead"
  | "approvals"
  | "security"
  | "settingsRead"
  | "settings"
  | "automationRead"
  | "automation"
  | "webhooksRead"
  | "webhooks"
  | "analytics"
  | "anomalyRead"
  | "anomaly"
  | "bi"
  | "generic";

type ModulePolicy = {
  permissions?: string[];
  roles?: string[];
  denyRoles?: string[];
  errorMessage?: string;
};

/** পোর্টাল ব্যবহারকারীরা ড্যাশবোর্ডের write action সরাসরি চালাতে পারবেন না। */
export const PORTAL_ROLES = ["student", "parent", "guardian", "guardian_student"];

const ACADEMIC_ADMIN_ROLES = [
  "super_admin",
  "admin",
  "muhtamim",
  "naib_muhtamim",
];

const ACADEMIC_ROLES = [
  ...ACADEMIC_ADMIN_ROLES,
  "teacher",
  "hifz_teacher",
  "ustad",
  "hifz_supervisor",
  "exam_manager",
  "attendance_manager",
  "office_staff",
];

export const MODULE_POLICIES: Record<ModuleKey, ModulePolicy> = {
  // ── টাকার লেনদেন: কঠোর নীতি ───────────────────────────────────────────────
  financeRead:{permissions:financeReadPermissions,roles:FINANCE_ROLE_NAMES,denyRoles:financeDeniedRoles,errorMessage:"হিসাব দেখার অনুমতি নেই।"},
  finance: {
    permissions: FINANCE_PERMS,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "আর্থিক লেনদেন করার অনুমতি আপনার নেই।",
  },
  financeCreate: {
    permissions: financeOnlyCreatePermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "নতুন আর্থিক লেনদেন বা ভাউচার তৈরির অনুমতি আপনার নেই।",
  },
  financeEdit: {
    permissions: financeOnlyEditPermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "আর্থিক লেনদেন সংশোধনের অনুমতি আপনার নেই।",
  },
  financeDelete: {
    permissions: financeDeletePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "আর্থিক ভাউচার বা লেনদেন বাতিল/মুছে ফেলার অনুমতি আপনার নেই।",
  },
  financeRestore: {
    permissions: financeDeletePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeRestoreRoles,
    errorMessage: "বাতিলকৃত রশিদ বা ভাউচার পুনরুদ্ধারের অনুমতি কেবল প্রশাসনের আছে।",
  },
  financeManage: {
    permissions: financeManagePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeManageRoles,
    errorMessage: "ফান্ড, খাত, ট্রেজারি বা জিএল পরিচালনার অনুমতি কেবল উচ্চতর প্রশাসনের আছে।",
  },
  cashbookClose: {
    permissions: ["finance.manage", "finance.approve", "finance.delete"],
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "ক্যাশবুক ক্লোজ বা বাতিল করার অনুমতি কেবল প্রশাসনের আছে।",
  },
  feeCreate: {
    permissions: ["fee.create", "fee.edit", "finance.manage"],
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "ফি আদায় বা বিল তৈরির অনুমতি আপনার নেই।",
  },
  feeEdit: {
    permissions: ["fee.edit", "finance.manage"],
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "ফি বা বিল সংশোধনের অনুমতি আপনার নেই।",
  },
  feeDelete: {
    permissions: ["finance.delete", "fee.edit", "finance.manage"],
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "ফি রশিদ বা বিল বাতিল/মুছে ফেলার অনুমতি আপনার নেই।",
  },
  zakatRead: {
    permissions: zakatReadPermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "যাকাত, ফান্ড বা অনুদানের তথ্য দেখার অনুমতি আপনার নেই।",
  },
  zakat: {
    permissions: zakatCreatePermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "যাকাত/অনুদান সংক্রান্ত কাজের অনুমতি আপনার নেই।",
  },
  zakatEdit: {
    permissions: zakatEditPermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "যাকাত বা দাতার তথ্য সংশোধনের অনুমতি আপনার নেই।",
  },
  zakatDelete: {
    permissions: zakatDeletePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "যাকাত বা দাতার রেকর্ড বাতিল/মুছে ফেলার অনুমতি কেবল প্রশাসনের আছে।",
  },
  zakatApprove: {
    permissions: zakatApprovePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "যাকাত বা সংরক্ষিত ফান্ড বণ্টন অনুমোদনের অনুমতি কেবল প্রশাসনের আছে।",
  },
  zakatManage: {
    permissions: zakatManagePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeManageRoles,
    errorMessage: "ফান্ড কাঠামো বা যাকাত নিসাব দর পরিচালনার অনুমতি কেবল উচ্চতর প্রশাসনের আছে।",
  },
  fundraisingRead: {
    permissions: fundraisingReadPermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "ফান্ডরেইজিং, মাহফিল, স্পনসরশিপ বা অনলাইন অনুদানের তথ্য দেখার অনুমতি আপনার নেই।",
  },
  fundraising: {
    permissions: fundraisingCreatePermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "ফান্ডরেইজিং/ফান্ড পরিচালনার অনুমতি আপনার নেই।",
  },
  fundraisingEdit: {
    permissions: fundraisingEditPermissions,
    denyRoles: financeDeniedRoles,
    roles: FINANCE_ROLE_NAMES,
    errorMessage: "ফান্ডরেইজিং রেকর্ড সংশোধনের অনুমতি আপনার নেই।",
  },
  fundraisingDelete: {
    permissions: fundraisingDeletePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "ফান্ডরেইজিং রেকর্ড, দাতা, সেটেলমেন্ট বা স্পনসরশিপ মুছে ফেলা/বাতিলের অনুমতি কেবল প্রশাসনের আছে।",
  },
  fundraisingApprove: {
    permissions: fundraisingApprovePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeAdminDeleteRoles,
    errorMessage: "অনলাইন অনুদান ভেরিফাই বা সেটেলমেন্ট অনুমোদনের অনুমতি কেবল প্রশাসনের আছে।",
  },
  fundraisingManage: {
    permissions: fundraisingManagePermissions,
    denyRoles: financeDeniedRoles,
    roles: financeManageRoles,
    errorMessage: "অনলাইন অনুদান সেটিংস ও অ্যাকাউন্ট পরিচালনার অনুমতি কেবল উচ্চতর প্রশাসনের আছে।",
  },

  // ── ইউজার ও রোল: সর্বোচ্চ সতর্কতা ────────────────────────────────────────
  users: {
    permissions: ["user.create", "user.edit", "user.disable", "user.reset"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ইউজার পরিচালনার অনুমতি আপনার নেই।",
  },
  roles: {
    permissions: ["role.assign", "role.create", "role.edit", "role.delete"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "রোল/নিরাপত্তা সেটিংস পরিবর্তনের অনুমতি আপনার নেই।",
  },

  // ── পড়াশোনা ও প্রশাসন: স্টাফ রোল + সংশ্লিষ্ট পারমিশন ──────────────────────
  student_health: { roles: HEALTH_ROLES, denyRoles: PORTAL_ROLES, errorMessage: "স্বাস্থ্য নথি দেখার বা পরিবর্তনের অনুমতি নেই।" },
  studentsRead: {
    permissions: [
      "student.view",
      "student.create",
      "student.edit",
      "student.archive",
      "student.delete",
      "student.documents.view",
      "student.documents.manage",
      "student.profile.approve",
    ],
    roles: [...ACADEMIC_ROLES, "accountant", "office_staff", "hr_manager"],
    denyRoles: PORTAL_ROLES,
  },
  students: {
    permissions: [
      "student.create",
      "student.edit",
      "student.archive",
      "student.delete",
      "student.documents.manage",
      "student.profile.approve",
    ],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff", "hr_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "শিক্ষার্থীর তথ্য সংরক্ষণ বা পরিবর্তনের অনুমতি আপনার নেই।",
  },
  teachersRead: {
    permissions: ["teacher.view", "teacher.create", "teacher.edit", "teacher.archive"],
    roles: [...ACADEMIC_ROLES, "hr_manager", "accountant", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "শিক্ষক তালিকা দেখার অনুমতি আপনার নেই।",
  },
  teachers: {
    permissions: ["teacher.create", "teacher.edit", "teacher.archive"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "hr_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "শিক্ষক প্রোফাইল তৈরি বা পরিবর্তনের অনুমতি আপনার নেই।",
  },
  attendanceRead: {
    permissions: [
      "attendance.view",
      "attendance.create",
      "attendance.edit",
      "attendance.approve",
      "attendance.export",
      "attendance.delete",
    ],
    roles: [...ACADEMIC_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "উপস্থিতি ও গেট-পাস দেখার অনুমতি আপনার নেই।",
  },
  attendance: {
    permissions: ["attendance.create", "attendance.edit", "attendance.approve"],
    roles: [...ACADEMIC_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "উপস্থিতি সংরক্ষণ বা পরিবর্তনের অনুমতি আপনার নেই।",
  },
  attendanceApprove: {
    permissions: ["attendance.approve"],
    roles: [...ACADEMIC_ADMIN_ROLES, "attendance_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "হাজিরা অনুমোদন, পূর্ববর্তী তারিখ সংশোধন বা গেট-পাস ওভাররাইডের অনুমতি নেই।",
  },
  attendanceDelete: {
    permissions: ["attendance.delete"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "হাজিরা বা গেট-পাস রেকর্ড মুছে ফেলার অনুমতি কেবল প্রশাসনের আছে।",
  },
  exams: {
    permissions: [
      "exam.create",
      "exam.edit",
      "exam.marks.enter",
      "exam.marks.edit",
      "exam.result.publish",
      "exam.result.approve",
    ],
    roles: [...ACADEMIC_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
  },
  examsAdmin: {
    permissions: ["exam.result.publish", "exam.result.approve"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "exam_manager"],
    denyRoles: [
      ...PORTAL_ROLES,
      "teacher",
      "ustad",
      "hifz_teacher",
      "hifz_supervisor",
      "attendance_manager",
      "office_staff",
    ],
    errorMessage:
      "পরীক্ষা পরিচালনা, বিষয়, গ্রেডিং, রুটিন বা বোর্ড সেটিংস পরিবর্তনের অনুমতি কেবল পরীক্ষা নিয়ন্ত্রক বা প্রশাসনের আছে।",
  },
  hifzRead: {
    permissions: ["hifz.view", "hifz.create", "hifz.edit", "hifz.delete", "hifz.approve", "hifz.report"],
    roles: [...ACADEMIC_ADMIN_ROLES, "hifz_teacher", "hifz_supervisor", "teacher", "ustad", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "হিফজ ও নূরানী তথ্য দেখার অনুমতি আপনার নেই।",
  },
  hifz: {
    permissions: ["hifz.create", "hifz.edit", "hifz.approve"],
    roles: [...ACADEMIC_ADMIN_ROLES, "hifz_teacher", "hifz_supervisor", "teacher", "ustad"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "হিফজ ও নূরানী তথ্য পরিবর্তনের অনুমতি আপনার নেই।",
  },
  hifzDelete: {
    permissions: ["hifz.delete"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "হিফজ রেকর্ড মুছে ফেলার অনুমতি কেবল প্রশাসনের (বা hifz.delete অনুমতির) আছে।",
  },
  routineRead: {
    permissions: ["routine.view", "routine.create", "routine.edit", "routine.delete", "routine.publish"],
    roles: [...ACADEMIC_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "রুটিন দেখার অনুমতি আপনার নেই।",
  },
  routine: {
    permissions: ["routine.create", "routine.edit", "routine.publish"],
    roles: [...ACADEMIC_ADMIN_ROLES, "teacher", "ustad", "exam_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "রুটিন তৈরি বা সম্পাদনার অনুমতি আপনার নেই।",
  },
  routineDelete: {
    permissions: ["routine.delete"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "রুটিন মুছে ফেলা বা ক্লিয়ার করার অনুমতি কেবল প্রশাসনের (বা routine.delete অনুমতির) আছে।",
  },
  classesRead: {
    permissions: ["academic.view", "academic.manage"],
    roles: [...ACADEMIC_ROLES, "accountant", "hr_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "জামাত তালিকা দেখার অনুমতি আপনার নেই।",
  },
  classes: {
    permissions: ["academic.create", "academic.edit", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "জামাত তৈরি বা সম্পাদনার অনুমতি কেবল প্রশাসনের আছে।",
  },
  classesAdmin: {
    permissions: ["academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "জামাত বা শাখা মুছে ফেলার অনুমতি কেবল প্রশাসনের আছে।",
  },
  subjectsRead: {
    permissions: ["academic.view", "academic.manage"],
    roles: [...ACADEMIC_ROLES, "accountant", "hr_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বিষয় তালিকা দেখার অনুমতি আপনার নেই।",
  },
  subjects: {
    permissions: ["academic.create", "academic.edit", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বিষয় তৈরি বা সম্পাদনার অনুমতি কেবল প্রশাসনের আছে।",
  },
  subjectsAdmin: {
    permissions: ["academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বিষয় মুছে ফেলার অনুমতি কেবল প্রশাসনের আছে।",
  },
  syllabusRead: {
    permissions: ["academic.view", "academic.manage"],
    roles: [...ACADEMIC_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "সিলেবাস ও অ্যাসাইনমেন্ট দেখার অনুমতি আপনার নেই।",
  },
  syllabus: {
    permissions: ["academic.create", "academic.edit", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "teacher", "ustad", "hifz_teacher", "hifz_supervisor", "exam_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "সিলেবাস বা দৈনিক ক্লাস সংরক্ষণের অনুমতি আপনার নেই।",
  },
  syllabusAdmin: {
    permissions: ["academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "সিলেবাস রিসেট, মুছে ফেলা বা টেমপ্লেট লোড করার অনুমতি কেবল প্রশাসনের আছে।",
  },
  questionsRead: {
    permissions: ["exam.view", "exam.create", "exam.edit", "academic.view", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "exam_manager", "teacher", "ustad", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "প্রশ্নব্যাংক ও প্রশ্নপত্র দেখার অনুমতি আপনার নেই।",
  },
  questions: {
    permissions: ["exam.create", "exam.edit", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "exam_manager", "teacher", "ustad"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "প্রশ্নব্যাংক বা প্রশ্নপত্র সংরক্ষণের অনুমতি আপনার নেই।",
  },
  questionsAdmin: {
    permissions: ["exam.delete", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "প্রশ্ন মুছে ফেলা বা নমুনা প্রশ্ন সিড করার অনুমতি কেবল প্রশাসনের আছে।",
  },
  library: {
    permissions: ["library.manage", "library.issue", "library.return"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "librarian", "office_staff"],
    denyRoles: PORTAL_ROLES,
  },
  inventory: {
    permissions: ["inventory.create", "inventory.edit", "inventory.delete"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff", "accountant"],
    denyRoles: PORTAL_ROLES,
  },
  transportRead: {
    permissions: ["transport.view", "transport.edit", "transport.manage"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "পরিবহন তথ্য দেখার অনুমতি আপনার নেই।",
  },
  transport: {
    permissions: ["transport.edit", "transport.manage"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "পরিবহন ব্যবস্থাপনা পরিবর্তন করার অনুমতি আপনার নেই।",
  },
  kitabRead: {
    permissions: ["kitab.view", "kitab.create", "kitab.edit", "kitab.delete", "academic.view"],
    roles: [...ACADEMIC_ADMIN_ROLES, "teacher", "ustad", "hifz_teacher", "hifz_supervisor", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "কিতাব লগ দেখার অনুমতি আপনার নেই।",
  },
  kitab: {
    permissions: ["kitab.create", "kitab.edit"],
    roles: [...ACADEMIC_ADMIN_ROLES, "teacher", "ustad", "hifz_teacher", "hifz_supervisor"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "কিতাব লগ তৈরি বা সম্পাদনার অনুমতি আপনার নেই।",
  },
  kitabDelete: {
    permissions: ["kitab.delete", "academic.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "কিতাব লগ মুছে ফেলার অনুমতি কেবল প্রশাসনের (বা kitab.delete অনুমতির) আছে।",
  },
  boardingRead: {
    permissions: ["boarding.view", "boarding.create", "boarding.edit", "boarding.delete"],
    roles: [
      "super_admin",
      "admin",
      "muhtamim",
      "naib_muhtamim",
      "office_staff",
      "accountant",
      "teacher",
      "hifz_supervisor",
    ],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বোর্ডিং ও খাবারের তালিকা দেখার অনুমতি আপনার নেই।",
  },
  boarding: {
    permissions: ["boarding.create", "boarding.edit"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff", "accountant"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বোর্ডিং ও মিল এন্ট্রি সংরক্ষণের অনুমতি আপনার নেই।",
  },
  boardingDelete: {
    permissions: ["boarding.delete"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বোর্ডিং বা মিল রেকর্ড মুছে ফেলার অনুমতি কেবল প্রশাসনের আছে।",
  },
  staffRead: {
    permissions:["staff.view","staff.edit","staff.create","staff.salary.view","staff.salary.manage","hr.manage"],
    roles:["super_admin","admin","muhtamim","naib_muhtamim","hr_manager","office_staff"],denyRoles:financeDeniedRoles,
  },
  staff: {
    permissions: ["staff.create", "staff.edit", "staff.archive", "staff.salary.manage", "hr.manage"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "hr_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
  },
  communication: {
    permissions: ["communication.send", "communication.manage", "notice.create", "notice.manage"],
    roles: [...ACADEMIC_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
  },
  sessionsRead: {
    permissions: ["academic.view", "academic.manage", "session.manage"],
    roles: [...ACADEMIC_ROLES, "accountant", "hr_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "শিক্ষাবর্ষ দেখার অনুমতি আপনার নেই।",
  },
  sessions: {
    permissions: [
      "academic.create",
      "academic.edit",
      "academic.manage",
      "session.create",
      "session.edit",
      "session.manage",
    ],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "শিক্ষাবর্ষ পরিচালনা ও পদোন্নতির অনুমতি কেবল প্রশাসনের আছে।",
  },
  admissions: {
    permissions: ["admission.create", "admission.edit", "admission.approve", "student.create"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ভর্তি আবেদন পরিচালনার অনুমতি আপনার নেই।",
  },
  id_cardsRead: {
    permissions: ["id.view", "id.generate", "id.issue", "id.revoke", "student.documents.view", "student.documents.manage"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "আইডি কার্ডের তথ্য দেখার অনুমতি আপনার নেই।",
  },
  id_cards: {
    permissions: ["id.generate", "id.issue", "id.revoke", "student.documents.manage"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "আইডি কার্ড ইস্যু বা পরিচালনার অনুমতি আপনার নেই।",
  },
  certificates: {
    permissions: ["certificate.issue", "certificate.manage", "academic.manage"],
    roles: [...ACADEMIC_ROLES, "office_staff"],
    denyRoles: PORTAL_ROLES,
  },
  leavesRead: {
    permissions: [
      "leave.view",
      "leave.create",
      "leave.approve",
      "leave.delete",
      "staff.leave",
      "staff.leave.approve",
    ],
    roles: [...ACADEMIC_ROLES, "hr_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ছুটির আবেদন তালিকা দেখার অনুমতি আপনার নেই।",
  },
  leaves: {
    permissions: ["staff.leave", "leave.create", "staff.leave.approve", "leave.approve"],
    roles: [...ACADEMIC_ROLES, "hr_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ছুটির আবেদন তৈরি বা পরিবর্তনের অনুমতি আপনার নেই।",
  },
  leavesApprove: {
    permissions: ["leave.approve", "staff.leave.approve"],
    roles: [...ACADEMIC_ADMIN_ROLES, "hr_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ছুটির আবেদন অনুমোদন বা বাতিল করার অনুমতি কেবল প্রশাসন/এইচআর-এর আছে।",
  },
  leavesDelete: {
    permissions: ["leave.delete"],
    roles: [...ACADEMIC_ADMIN_ROLES, "hr_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ছুটির আবেদন মুছে ফেলার অনুমতি কেবল প্রশাসন/এইচআর-এর আছে।",
  },
  holidaysRead: {
    permissions: ["holiday.view", "holiday.manage"],
    roles: [...ACADEMIC_ROLES, "hr_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ছুটির ক্যালেন্ডার দেখার অনুমতি আপনার নেই।",
  },
  holidays: {
    permissions: ["holiday.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES],
    denyRoles: PORTAL_ROLES,
    errorMessage: "একাডেমিক ও সাপ্তাহিক ছুটি পরিচালনার অনুমতি কেবল প্রশাসনের আছে।",
  },
  biometricRead: {
    permissions: ["biometric.view", "biometric.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "attendance_manager", "office_staff"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বায়োমেট্রিক ডিভাইস ও পাঞ্চ লগ দেখার অনুমতি আপনার নেই।",
  },
  biometric: {
    permissions: ["biometric.manage"],
    roles: [...ACADEMIC_ADMIN_ROLES, "attendance_manager"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বায়োমেট্রিক ডিভাইস বা সিঙ্ক পরিচালনার অনুমতি কেবল প্রশাসনের আছে।",
  },
  backup: {
    permissions: ["settings.backup", "settings.manage", "system.backup"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ব্যাকআপ/রিস্টোর করার অনুমতি কেবল প্রশাসনের আছে।",
  },
  approvalsRead: {
    permissions: [
      "approval.view",
      "approval.manage",
      "approval.approve",
      "fee.approve",
      "finance.approve",
    ],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "অনুমোদন ওয়ার্কফ্লো দেখার অনুমতি আপনার নেই।",
  },
  approvals: {
    permissions: [
      "approval.manage",
      "approval.approve",
      "fee.approve",
      "finance.approve",
    ],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "অনুমোদন ওয়ার্কফ্লো পরিচালনার অনুমতি আপনার নেই।",
  },
  security: {
    permissions: ["security.sessions.manage", "security.2fa.manage", "role.assign"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "নিরাপত্তা সেটিংস পরিচালনার অনুমতি আপনার নেই।",
  },
  settingsRead: {
    permissions: ["settings.view", "settings.edit", "settings.manage", "audit.view"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "প্রতিষ্ঠানের সেটিংস ও অডিট লগ দেখার অনুমতি আপনার নেই।",
  },
  settings: {
    permissions: ["settings.edit", "settings.manage"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "প্রতিষ্ঠানের সেটিংস পরিবর্তনের অনুমতি কেবল প্রশাসনের আছে।",
  },
  automationRead: {
    permissions: ["automation.manage", "automation.view", "settings.edit"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "অটোমেশন ও ক্রন দেখার অনুমতি আপনার নেই।",
  },
  automation: {
    permissions: ["automation.manage", "settings.edit"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "অটোমেশন ও ক্রন পরিচালনার অনুমতি আপনার নেই।",
  },
  webhooksRead: {
    permissions: ["webhook.manage", "webhook.view", "settings.edit"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ওয়েবহুক দেখার অনুমতি আপনার নেই।",
  },
  webhooks: {
    permissions: ["webhook.manage", "settings.edit"],
    roles: ["super_admin", "admin", "muhtamim"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "ওয়েবহুক পরিচালনার অনুমতি আপনার নেই।",
  },
  analytics: {
    permissions: [
      "analytics.early_warning",
      "analytics.early_warning.manage",
      "dashboard.analytics",
    ],
    roles: [...ACADEMIC_ROLES, "accountant"],
    denyRoles: PORTAL_ROLES,
    errorMessage: "বিশ্লেষণ ও আর্লি ওয়ার্নিং দেখার অনুমতি আপনার নেই।",
  },
  anomalyRead: {
    permissions: ["anomaly.view", "anomaly.manage", "finance.view", "audit.view"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "accountant"],
    denyRoles: financeDeniedRoles,
    errorMessage: "আর্থিক ও বোর্ডিং অসঙ্গতি দেখার অনুমতি আপনার নেই।",
  },
  anomaly: {
    permissions: ["anomaly.manage"],
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "accountant"],
    denyRoles: financeDeniedRoles,
    errorMessage: "আর্থিক ও বোর্ডিং অসঙ্গতি পরিচালনার অনুমতি আপনার নেই।",
  },
  bi: {
    permissions: financeReadPermissions,
    roles: ["super_admin", "admin", "muhtamim", "naib_muhtamim", "accountant"],
    denyRoles: financeDeniedRoles,
    errorMessage: "এক্সিকিউটিভ BI ড্যাশবোর্ড দেখার অনুমতি আপনার নেই।",
  },

  // ── ডিফল্ট: পোর্টাল রোল ছাড়া সব সক্রিয় অ্যাকাউন্ট (নতুন মডিউলে ভাঙচুর এড়াতে) ──
  generic: {
    denyRoles: PORTAL_ROLES,
  },
};

export interface BoundAuditPayload {
  action: string;
  module?: string;
  entityType?: string | null;
  entityId?: string | null;
  entityLabel?: string | null;
  summary: string;
  oldValue?: unknown;
  newValue?: unknown;
  metadata?: Record<string, unknown>;
  severity?: AuditSeverity;
}

export type ActionGuardAllowed = {
  allowed: true;
  userId?: string;
  user?: any;
  madrasaId?: string;
  actorName?: string;
  actorEmail?: string;
  actorRole?: string;
  roles?: string[];
  permissions?: string[];
  deniedPermissions?: string[];
  /** বাউন্ড অডিট লগার — `writeGuard` থেকেই সরাসরি অপরিবর্তনীয় `system_audit_logs`-এ লগ করার জন্য */
  logAudit: (payload: BoundAuditPayload) => Promise<{
    success: boolean;
    storage: "sql" | "fallback" | "none";
    id?: string;
  }>;
};

/**
 * অনুমতি না থাকলে guard যা ফেরত দেয়।
 *
 * `T` হলো action-এর নিজের রিটার্ন টাইপ — ডিফল্ট `never`। কেন এত জটিলতা?
 *   • `any` হলে guarded action-এর infer হওয়া রিটার্ন টাইপ `any` হয়ে যেত → কলারদের সব
 *     টাইপ-সুরক্ষা নীরবে হারিয়ে যেত (যেমন `getStaffMetadataFull()`-এর `staff_members`)।
 *   • `{ error: string }` হলে সেই union member কলারদের `res.success` ধাঁচের কোড ভেঙে দিত।
 *   • `never` যেকোনো টাইপে assignable, union-এ কিছু যোগ করে না — অর্থাৎ টাইপ-সুরক্ষা অটুট
 *     থাকে এবং `return guard.fallback;` সব ধরনের action-এ (object, array, void) চলে।
 * রানটাইমে এর আসল মান `{ error: "..." }`।
 */
export interface WriteGuardStepUpOptions {
  riskLevel?: PermissionRiskLevel;
  requireStepUp?: boolean;
  stepUpToken?: string | null;
  actionScope?: string;
  /**
   * Explicitly exempts a read-only call site on a dual-purpose module key
   * (e.g. `analytics` or `communication` read helpers) from subscription `read_only` blocking.
   * Never exempts `blocked` / billing-suspended subscriptions.
   */
  allowInReadOnly?: boolean;
}

export type ActionGuardDenied<T = never> = {
  allowed: false;
  error: string;
  fallback: T;
  errorCode?:
    | "UNAUTHENTICATED"
    | "NO_MADRASA"
    | "FORBIDDEN"
    | "STEP_UP_REQUIRED"
    | "SUBSCRIPTION_READ_ONLY"
    | "SUBSCRIPTION_BLOCKED"
    | "SUBSCRIPTION_SUSPENDED"
    | "INTERNAL";
  stepUpRequired?: boolean;
  actionScope?: string;
};

export type ActionGuardResult<T = never> = ActionGuardAllowed | ActionGuardDenied<T>;

const UNAUTHENTICATED_ERROR = "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।";
const NO_MADRASA_ERROR =
  "আপনার অ্যাকাউন্ট কোনো মাদ্রাসার সাথে যুক্ত নয়। মাদ্রাসা প্রশাসনের সাথে যোগাযোগ করুন।";
const INTERNAL_ERROR = "নিরাপত্তা যাচাই করা যায়নি — অনুগ্রহ করে আবার চেষ্টা করুন।";

function denied<T = never>(
  error: string,
  errorCode: ActionGuardDenied<T>["errorCode"],
  extra?: { stepUpRequired?: boolean; actionScope?: string }
): ActionGuardDenied<T> {
  const stepUpRequired = extra?.stepUpRequired || errorCode === "STEP_UP_REQUIRED";
  const isSubscriptionDeny =
    errorCode === "SUBSCRIPTION_READ_ONLY" ||
    errorCode === "SUBSCRIPTION_BLOCKED" ||
    errorCode === "SUBSCRIPTION_SUSPENDED";
  const runtimeFallback = stepUpRequired
    ? {
        error,
        stepUpRequired: true,
        errorCode: "STEP_UP_REQUIRED" as const,
        actionScope: extra?.actionScope,
      }
    : isSubscriptionDeny
      ? { error, errorCode }
      : { error };

  return {
    allowed: false,
    error,
    // রানটাইমে `{ error }` (বা Step-Up / Subscription deny হলে অতিরিক্ত `errorCode`)
    fallback: runtimeFallback as unknown as T,
    errorCode,
    ...(stepUpRequired ? { stepUpRequired: true, actionScope: extra?.actionScope } : {}),
  };
}

async function resolveGuardUncached(
  module: ModuleKey,
  stepUpOptions?: WriteGuardStepUpOptions
): Promise<ActionGuardResult> {
  try {
    const verified = await getWebAppSession();
    if (!verified) return denied(UNAUTHENTICATED_ERROR, "UNAUTHENTICATED");
    const { user, session } = verified;

    const madrasaId = session.madrasa_id as string | undefined;
    if (!madrasaId) return denied(NO_MADRASA_ERROR, "NO_MADRASA");

    const [
      { checkMadrasaPlatformAccess, isUserPlatformAdmin },
      { getEffectiveBlockedModulesForUser },
      { isActionModuleKeyBlocked, MODULE_BLOCKED_MESSAGE_BN },
      { getMadrasaSubscriptionBundle },
      {
        formatBlockedErrorMessageBn,
        formatReadOnlyErrorMessageBn,
        formatSuspendedErrorMessageBn,
        isReadOnlyAllowedActionModule,
        SUBSCRIPTION_BLOCKED_CODE,
        SUBSCRIPTION_READ_ONLY_CODE,
        SUBSCRIPTION_SUSPENDED_CODE,
      },
    ] = await Promise.all([
      import("@/lib/platform-admin-server"),
      import("@/lib/module-access-server"),
      import("@/lib/module-access"),
      import("@/lib/subscription-server"),
      import("@/lib/subscription"),
    ]);

    // INTENTIONAL FAIL-OPEN SUBSCRIPTION LOAD (Batch 29B / Spec §1.5 & §6.3):
    // Subscription lookup is wrapped in `.catch(() => null)` so a transient DB/schema
    // failure NEVER locks a paying/active madrasa out of its ERP. Platform suspension
    // (`checkMadrasaPlatformAccess`) and module blocking (`getEffectiveBlockedModulesForUser`)
    // remain fail-closed security boundaries. Both subscription and module loaders share
    // per-request `React.cache` to keep Supabase egress minimal.
    const [access, moduleAccess, subscriptionBundle] = await Promise.all([
      checkMadrasaPlatformAccess(madrasaId),
      getEffectiveBlockedModulesForUser(madrasaId, user.id),
      getMadrasaSubscriptionBundle(madrasaId).catch((subErr) => {
        console.warn("[writeGuard] Subscription lookup failed (fail-open):", subErr);
        return null;
      }),
    ]);

    let platformAdminChecked: boolean | null = null;
    const checkPlatformAdmin = async (): Promise<boolean> => {
      if (platformAdminChecked === null) {
        platformAdminChecked = await isUserPlatformAdmin(user.id);
      }
      return platformAdminChecked;
    };

    if (!access.allowed) {
      if (!(await checkPlatformAdmin())) {
        return denied(
          access.message || "এই প্রতিষ্ঠানের অ্যাকাউন্ট সক্রিয় নয়।",
          "FORBIDDEN"
        );
      }
    }

    // Batch 29B: Subscription enforcement immediately after platform access check.
    // - `blocked` (billing-suspended or post-grace expiry_behavior='blocked'): denies ALL modules.
    // - `read_only`: denies all write modules outside the centralized exemption list
    //   (`lib/subscription.ts` -> `READ_ONLY_ALLOWED_WRITE_MODULES` / read-only guard keys).
    // - Platform admins always bypass; global kill switch & per-madrasa `enforcement_override='off'`
    //   already yield `effective.access === "full"`.
    if (subscriptionBundle) {
      const { effective, settings } = subscriptionBundle;
      if (effective.access === "blocked") {
        if (!(await checkPlatformAdmin())) {
          const isSuspended = effective.phase === "suspended";
          return denied(
            isSuspended
              ? formatSuspendedErrorMessageBn(settings.whatsappNumber)
              : formatBlockedErrorMessageBn(settings.whatsappNumber),
            isSuspended ? SUBSCRIPTION_SUSPENDED_CODE : SUBSCRIPTION_BLOCKED_CODE
          );
        }
      } else if (
        effective.access === "read_only" &&
        !stepUpOptions?.allowInReadOnly &&
        !isReadOnlyAllowedActionModule(module)
      ) {
        if (!(await checkPlatformAdmin())) {
          return denied(
            formatReadOnlyErrorMessageBn(settings.whatsappNumber),
            SUBSCRIPTION_READ_ONLY_CODE
          );
        }
      }
    }

    // FOLLOWUP99 + Batch 29B: Enforce effective (platform ∪ user ∪ plan) module blocks for ALL tenant users (incl. super_admin)
    if (isActionModuleKeyBlocked(module, moduleAccess.effectiveBlocked)) {
      logAuditEvent({
        madrasaId,
        actorId: user.id,
        actorName: user.email || "সিস্টেম ব্যবহারকারী",
        actorEmail: user.email || undefined,
        module: "security",
        action: "MODULE_ACCESS_BLOCKED",
        entityType: module,
        summary: `বন্ধ মডিউল "${module}"-এ অ্যাকশন চালানোর চেষ্টা ব্লক করা হয়েছে।`,
        metadata: { target_module: module, effective_blocked: moduleAccess.effectiveBlocked },
        severity: "WARNING",
      }).catch(() => {});

      return denied(`${MODULE_BLOCKED_MESSAGE_BN}।`, "FORBIDDEN");
    }

    const policy = MODULE_POLICIES[module] || MODULE_POLICIES.generic;

    const sessionRole = String((session as { role?: string }).role || "").toLowerCase();
    if (
      sessionRole &&
      policy.denyRoles?.includes(sessionRole) &&
      (!PORTAL_ROLES.includes(sessionRole) || !policy.roles?.length)
    ) {
      return denied(policy.errorMessage || "অনুমতি নেই।", "FORBIDDEN");
    }

    const result = await requirePermission({
      userId: user.id,
      madrasaId,
      permissions: policy.permissions,
      roles: policy.roles,
      errorMessage: policy.errorMessage,
      denyRoles: policy.denyRoles,
      riskLevel: stepUpOptions?.riskLevel,
      requireStepUp: stepUpOptions?.requireStepUp,
      stepUpToken: stepUpOptions?.stepUpToken,
      actionScope: stepUpOptions?.actionScope,
    });

    const actorName =
      result.context?.profile?.fullName ||
      user.email ||
      "সিস্টেম ব্যবহারকারী";
    const actorEmail =
      result.context?.profile?.email || user.email || undefined;
    const actorRole = result.context?.role || undefined;

    if (!result.allowed) {
      if (result.stepUpRequired || result.errorCode === "STEP_UP_REQUIRED") {
        // Step-Up 2FA challenge required — DO NOT mislog as UNAUTHORIZED_WRITE_ATTEMPT
        return denied(
          result.error || "এই সংবেদনশীল কাজটি সম্পন্ন করতে ২-ধাপ যাচাইকরণ (Step-Up OTP/2FA) প্রয়োজন।",
          "STEP_UP_REQUIRED",
          { stepUpRequired: true, actionScope: result.actionScope || stepUpOptions?.actionScope }
        );
      }

      // স্বয়ংক্রিয়ভাবে অননুমোদিত রাইট অ্যাক্সেস চেষ্টা অডিট লগে রেকর্ড করুন
      logAuditEvent({
        madrasaId,
        actorId: user.id,
        actorName,
        actorEmail,
        actorRole,
        module: "security",
        action: "UNAUTHORIZED_WRITE_ATTEMPT",
        entityType: module,
        summary: `"${module}" মডিউলে অননুমোদিত পরিবর্তনের চেষ্টা ব্লক করা হয়েছে (${actorRole || "unknown"})।`,
        metadata: { target_module: module, reason: result.error || "FORBIDDEN" },
        severity: "CRITICAL",
      }).catch(() => {});

      return denied(result.error || "অনুমতি নেই।", "FORBIDDEN");
    }

    const boundLogAudit: ActionGuardAllowed["logAudit"] = async (payload) => {
      return logAuditEvent({
        madrasaId,
        actorId: user.id,
        actorName,
        actorEmail,
        actorRole,
        module: payload.module || module,
        action: payload.action,
        entityType: payload.entityType,
        entityId: payload.entityId,
        entityLabel: payload.entityLabel,
        summary: payload.summary,
        oldValue: payload.oldValue,
        newValue: payload.newValue,
        metadata: payload.metadata,
        severity: payload.severity || "INFO",
      });
    };

    return {
      allowed: true,
      userId: user.id,
      madrasaId,
      actorName,
      actorEmail,
      actorRole,
      roles: result.context?.roles || (actorRole ? [actorRole] : []),
      permissions: result.context?.summary.effectivePermissions || [],
      deniedPermissions: result.context?.summary.deniedPermissions || [],
      logAudit: boundLogAudit,
    };
  } catch (err) {
    console.error(`writeGuard(${module}) ব্যর্থ:`, err);
    return denied(INTERNAL_ERROR, "INTERNAL");
  }
}

const resolveGuard = cache(async (module: ModuleKey): Promise<ActionGuardResult> => {
  return resolveGuardUncached(module);
});

/**
 * write action-এর জন্য কেন্দ্রীয় guard + অডিট মিডলওয়্যার।
 */
export async function writeGuard<T = never>(
  module: ModuleKey = "generic",
  autoAudit?: BoundAuditPayload,
  stepUpOptions?: WriteGuardStepUpOptions
): Promise<ActionGuardResult<T>> {
  const bypassCache = Boolean(
    stepUpOptions &&
      (stepUpOptions.requireStepUp ||
        stepUpOptions.riskLevel === "CRITICAL" ||
        stepUpOptions.stepUpToken ||
        stepUpOptions.actionScope ||
        stepUpOptions.allowInReadOnly)
  );

  // Bypass React `cache()` when step-up or read-only exemption options are supplied so earlier calls never mask enforcement
  const res = (
    bypassCache
      ? await resolveGuardUncached(module, stepUpOptions)
      : await resolveGuard(module)
  ) as ActionGuardResult<T>;

  if (res.allowed && autoAudit) {
    // Non-blocking audit record when caller provides autoAudit metadata
    res.logAudit(autoAudit).catch(() => {});
  }
  return res;
}
