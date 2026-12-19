"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { canReadSchoolFinance, writeGuard } from "@/lib/action-authorization";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasRole, webIdentity } from "@/lib/portal/identity";
import { studentRoles, teacherRoles } from "@/lib/portal/rules";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  ALL_BRANCHES_ID,
  computeBranchReconciliation,
  isMissingBranchSchemaError,
  SELECTED_BRANCH_COOKIE,
  type BranchRecord,
  type BranchReconciliationReport,
  type BranchScope,
} from "@/lib/branches";
import { loadMadrasaBranches, resolveServerBranchScope } from "@/lib/branches-server";

export async function getBranchesContextAction(): Promise<{
  success: boolean;
  data?: BranchScope;
  error?: string;
}> {
  const identity = await webIdentity();
  if (!identity) {
    return { success: false, error: "অনুমতি নেই।" };
  }

  try {
    const roles = [
      identity.userRow?.role,
      identity.perms.profile.primaryRole,
      ...identity.perms.roles,
    ];
    const scope = await resolveServerBranchScope({
      madrasaId: identity.tenant,
      roles,
      userRow: identity.userRow,
      dbClient: identity.db,
    });
    return { success: true, data: scope };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "শাখার তথ্য পড়া যায়নি।",
    };
  }
}

export async function setSelectedBranchCookieAction(branchId: string): Promise<{
  success: boolean;
  activeBranchId?: string;
  activeBranchLabel?: string;
  error?: string;
}> {
  const identity = await webIdentity();
  if (!identity) {
    return { success: false, error: "অনুমতি নেই।" };
  }

  const roles = [
    identity.userRow?.role,
    identity.perms.profile.primaryRole,
    ...identity.perms.roles,
  ];
  const requested = String(branchId || "").trim() || ALL_BRANCHES_ID;

  // Enforce server-side branch access rule before persisting cookie
  const resolved = await resolveServerBranchScope({
    madrasaId: identity.tenant,
    roles,
    userRow: identity.userRow,
    requestedBranchId: requested,
    dbClient: identity.db,
  });

  if (resolved.lockedBranchId && requested !== resolved.lockedBranchId) {
    return {
      success: false,
      error: "আপনার অ্যাকাউন্ট নির্ধারিত শাখার মধ্যে সীমাবদ্ধ — অন্য শাখায় পরিবর্তন করার অনুমতি নেই।",
    };
  }

  const cookieStore = await cookies();
  cookieStore.set(SELECTED_BRANCH_COOKIE, resolved.activeBranchId, {
    path: "/",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 90,
  });

  revalidatePath("/dashboard", "layout");
  return {
    success: true,
    activeBranchId: resolved.activeBranchId,
    activeBranchLabel: resolved.activeBranchLabel,
  };
}

export async function createBranchAction(input: {
  name_bn: string;
  name_en?: string;
  address?: string;
  phone?: string;
}): Promise<{
  success: boolean;
  branch?: BranchRecord;
  error?: string;
}> {
  const authz = await writeGuard("sessions");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  const nameBn = String(input.name_bn || "").trim();
  const nameEn = String(input.name_en || "").trim();
  const address = String(input.address || "").trim();
  const phone = String(input.phone || "").trim();
  if (!nameBn) {
    return { success: false, error: "শাখার বাংলা নাম আবশ্যক।" };
  }
  if (nameBn.length > 120 || nameEn.length > 120 || address.length > 400 || phone.length > 30) {
    return { success: false, error: "শাখার তথ্যের দৈর্ঘ্য নির্ধারিত সীমা অতিক্রম করেছে।" };
  }

  const admin = await createAdminClient();

  // Check if branches table exists and ensure main branch exists first
  const existing = await admin
    .from("branches")
    .select("id, is_main")
    .eq("madrasa_id", authz.madrasaId);

  if (existing.error) {
    if (isMissingBranchSchemaError(existing.error)) {
      return {
        success: false,
        error:
          "মাল্টি-ব্রাঞ্চ ডাটাবেজ মাইগ্রেশন (supabase_round11_multi_branch_migration.sql) এখনো Supabase-এ রান করা হয়নি।",
      };
    }
    return { success: false, error: existing.error.message };
  }

  const hasMain = (existing.data || []).some((b: any) => b.is_main);
  if (!hasMain) {
    const { data: madrasa } = await admin
      .from("madrasas")
      .select("name, address, phone")
      .eq("id", authz.madrasaId)
      .maybeSingle();

    await admin.from("branches").insert({
      madrasa_id: authz.madrasaId,
      name_bn: String(madrasa?.name || "মূল শাখা"),
      name_en: String(madrasa?.name || "Main Branch"),
      address: madrasa?.address || null,
      phone: madrasa?.phone || null,
      is_main: true,
      is_active: true,
      created_by: authz.userId || null,
    });
  }

  const { data, error } = await admin
    .from("branches")
    .insert({
      madrasa_id: authz.madrasaId,
      name_bn: nameBn,
      name_en: String(input.name_en || "").trim() || null,
      address: String(input.address || "").trim() || null,
      phone: String(input.phone || "").trim() || null,
      is_main: false,
      is_active: true,
      created_by: authz.userId || null,
      updated_by: authz.userId || null,
    })
    .select("*")
    .single();

  if (error) {
    return { success: false, error: error.message };
  }

  await authz.logAudit({
    module: "settings",
    action: "BRANCH_CREATED",
    entityType: "branches",
    entityId: data.id,
    entityLabel: data.name_bn,
    summary: `নতুন শাখা তৈরি করা হয়েছে: ${data.name_bn}`,
    newValue: data,
  });

  revalidatePath("/dashboard", "layout");
  revalidatePath("/dashboard/settings/branches");
  return { success: true, branch: data as BranchRecord };
}

export async function updateBranchAction(
  branchId: string,
  input: {
    name_bn: string;
    name_en?: string;
    address?: string;
    phone?: string;
  }
): Promise<{ success: boolean; branch?: BranchRecord; error?: string }> {
  const authz = await writeGuard("sessions");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  const nameBn = String(input.name_bn || "").trim();
  const nameEn = String(input.name_en || "").trim();
  const address = String(input.address || "").trim();
  const phone = String(input.phone || "").trim();
  if (!nameBn) return { success: false, error: "শাখার নাম খালি রাখা যাবে না।" };
  if (nameBn.length > 120 || nameEn.length > 120 || address.length > 400 || phone.length > 30) {
    return { success: false, error: "শাখার তথ্যের দৈর্ঘ্য নির্ধারিত সীমা অতিক্রম করেছে।" };
  }

  const admin = await createAdminClient();
  const { data: prevBranch } = await admin
    .from("branches")
    .select("id, name_bn, name_en, address, phone")
    .eq("id", branchId)
    .eq("madrasa_id", authz.madrasaId)
    .maybeSingle();

  const { data, error } = await admin
    .from("branches")
    .update({
      name_bn: nameBn,
      name_en: nameEn || null,
      address: address || null,
      phone: phone || null,
      updated_by: authz.userId || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", branchId)
    .eq("madrasa_id", authz.madrasaId)
    .select("*")
    .maybeSingle();

  if (error) return { success: false, error: error.message };
  if (!data) return { success: false, error: "শাখা পাওয়া যায়নি।" };

  await authz.logAudit({
    module: "settings",
    action: "BRANCH_UPDATED",
    entityType: "branches",
    entityId: data.id,
    entityLabel: data.name_bn,
    summary: `শাখার তথ্য আপডেট করা হয়েছে: ${data.name_bn}`,
    oldValue: prevBranch || null,
    newValue: data,
  });

  revalidatePath("/dashboard", "layout");
  revalidatePath("/dashboard/settings/branches");
  return { success: true, branch: data as BranchRecord };
}

/**
 * Transfers a student from one branch to another within the SAME madrasa.
 * - Strictly tenant-scoped (verifies student & target branch belong to authz.madrasaId).
 * - Keeps student_id / serial / prefix 100% unchanged.
 * - Fee history stays attached to the student.
 * - Writes an explicit STUDENT_BRANCH_TRANSFERRED audit log entry.
 */
export async function transferStudentBranchAction(input: {
  studentId: string;
  targetBranchId: string;
  note?: string;
}): Promise<{ success: boolean; error?: string }> {
  const authz = await writeGuard("students");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  const studentId = String(input.studentId || "").trim();
  const targetBranchId = String(input.targetBranchId || "").trim();
  if (!studentId || !targetBranchId) {
    return { success: false, error: "শিক্ষার্থী এবং গন্তব্য শাখা নির্বাচন করুন।" };
  }

  const admin = await createAdminClient();

  const [studentRes, branchRes] = await Promise.all([
    admin
      .from("students")
      .select("id, first_name, last_name, roll_number, branch_id")
      .eq("id", studentId)
      .eq("madrasa_id", authz.madrasaId)
      .maybeSingle(),
    admin
      .from("branches")
      .select("id, name_bn")
      .eq("id", targetBranchId)
      .eq("madrasa_id", authz.madrasaId)
      .eq("is_active", true)
      .maybeSingle(),
  ]);

  if (studentRes.error) {
    if (isMissingBranchSchemaError(studentRes.error)) {
      return {
        success: false,
        error:
          "মাল্টি-ব্রাঞ্চ ডাটাবেজ মাইগ্রেশন (supabase_round11_multi_branch_migration.sql) এখনো রান করা হয়নি।",
      };
    }
    return { success: false, error: studentRes.error.message };
  }
  if (!studentRes.data) {
    return { success: false, error: "এই মাদরাসায় শিক্ষার্থী পাওয়া যায়নি।" };
  }
  if (branchRes.error || !branchRes.data) {
    return { success: false, error: "গন্তব্য শাখা এই মাদরাসায় পাওয়া যায়নি।" };
  }

  const prevBranchId = studentRes.data.branch_id || null;
  if (prevBranchId === targetBranchId) {
    return { success: false, error: "শিক্ষার্থী ইতিমধ্যেই এই শাখায় আছেন।" };
  }

  const { error: updateErr } = await admin
    .from("students")
    .update({ branch_id: targetBranchId })
    .eq("id", studentId)
    .eq("madrasa_id", authz.madrasaId);

  if (updateErr) {
    return { success: false, error: updateErr.message };
  }

  const studentName = `${studentRes.data.first_name || ""} ${studentRes.data.last_name || ""}`.trim();

  await authz.logAudit({
    module: "students",
    action: "STUDENT_BRANCH_TRANSFERRED",
    entityType: "students",
    entityId: studentId,
    entityLabel: studentName,
    summary: `শিক্ষার্থী '${studentName}' কে শাখা '${branchRes.data.name_bn}'-এ স্থানান্তর করা হয়েছে (আইডি ও ফি ইতিহাস অপরিবর্তিত)।`,
    oldValue: { branch_id: prevBranchId },
    newValue: {
      branch_id: targetBranchId,
      branch_name: branchRes.data.name_bn,
      note: String(input.note || "").trim() || null,
    },
  });

  revalidatePath("/dashboard", "layout");
  revalidatePath("/dashboard/students");
  revalidatePath("/dashboard/settings/branches");
  return { success: true };
}

export async function assignUserBranchAccessAction(input: {
  userId: string;
  branchId: string | null;
  multiBranchAccess: boolean;
}): Promise<{ success: boolean; error?: string }> {
  const authz = await writeGuard("sessions");
  if (!authz.allowed) return { success: false, error: authz.error || "অনুমতি নেই।" };
  if (!authz.madrasaId) return { success: false, error: "মাদরাসা পাওয়া যায়নি।" };

  const targetUserId = String(input.userId || "").trim();
  if (!targetUserId) {
    return { success: false, error: "ব্যবহারকারী নির্বাচন করুন।" };
  }

  const admin = await createAdminClient();
  const cleanBranchId = input.branchId ? String(input.branchId).trim() : null;

  const { data: prevUser } = await admin
    .from("users")
    .select("id, branch_id, multi_branch_access")
    .eq("id", targetUserId)
    .eq("madrasa_id", authz.madrasaId)
    .maybeSingle();

  if (!prevUser) {
    return { success: false, error: "এই মাদরাসায় ব্যবহারকারী পাওয়া যায়নি।" };
  }

  if (cleanBranchId) {
    const { data: validBranch } = await admin
      .from("branches")
      .select("id")
      .eq("id", cleanBranchId)
      .eq("madrasa_id", authz.madrasaId)
      .maybeSingle();
    if (!validBranch) {
      return { success: false, error: "শাখাটি এই মাদরাসার নয়।" };
    }
  }

  const { error } = await admin
    .from("users")
    .update({
      branch_id: cleanBranchId,
      multi_branch_access: Boolean(input.multiBranchAccess),
    })
    .eq("id", targetUserId)
    .eq("madrasa_id", authz.madrasaId);

  if (error) {
    if (isMissingBranchSchemaError(error)) {
      return {
        success: false,
        error: "মাল্টি-ব্রাঞ্চ ডাটাবেজ মাইগ্রেশন এখনো রান করা হয়নি।",
      };
    }
    return { success: false, error: error.message };
  }

  await authz.logAudit({
    module: "settings",
    action: "USER_BRANCH_ACCESS_UPDATED",
    entityType: "users",
    entityId: targetUserId,
    summary: `ব্যবহারকারীর শাখা অনুমতি আপডেট (multi_branch_access=${Boolean(input.multiBranchAccess)})`,
    oldValue: {
      branch_id: prevUser.branch_id ?? null,
      multi_branch_access: Boolean(prevUser.multi_branch_access),
    },
    newValue: {
      branch_id: cleanBranchId,
      multi_branch_access: Boolean(input.multiBranchAccess),
    },
  });

  revalidatePath("/dashboard/settings/branches");
  return { success: true };
}

export async function getBranchReconciliationAction(): Promise<{
  success: boolean;
  report?: BranchReconciliationReport;
  error?: string;
}> {
  const identity = await webIdentity();
  if (!identity) return { success: false, error: "অনুমতি নেই।" };

  const isAuthorized =
    !hasRole(identity, [...studentRoles, ...teacherRoles]) &&
    (canReadSchoolFinance(
      [identity.userRow.role, identity.perms.profile.primaryRole, ...identity.perms.roles],
      identity.perms.summary.effectivePermissions,
    ) ||
      hasRole(identity, ["super_admin", "admin", "muhtamim", "naib_muhtamim", "accountant"]));
  if (!isAuthorized) {
    return { success: false, error: "শাখা রিকনসিলিয়েশন দেখার অনুমতি আপনার নেই।" };
  }

  try {
    const { branches } = await loadMadrasaBranches(identity.tenant, identity.db);
    const today = toDhakaDateString();
    const { getFeeMetadata } = await import("@/lib/fee-store");
    const { normalizeStudentFeesForReconciliation } = await import("@/lib/branches");

    const [studentsRes, feeMeta, expensesRes, attendanceRes] = await Promise.all([
      identity.db
        .from("students")
        .select("id, branch_id")
        .eq("madrasa_id", identity.tenant),
      getFeeMetadata(identity.tenant),
      identity.db
        .from("expenses")
        .select("branch_id, amount")
        .eq("madrasa_id", identity.tenant),
      identity.db
        .from("attendance")
        .select("student_id, branch_id, status")
        .eq("madrasa_id", identity.tenant)
        .eq("date", today),
    ]);

    // Pre-migration graceful retry without branch_id column if needed
    const students =
      studentsRes.error && isMissingBranchSchemaError(studentsRes.error)
        ? (
            await identity.db
              .from("students")
              .select("id")
              .eq("madrasa_id", identity.tenant)
          ).data || []
        : studentsRes.data || [];

    const invoices = normalizeStudentFeesForReconciliation(
      feeMeta?.student_fees || []
    );

    const expenses =
      expensesRes.error && isMissingBranchSchemaError(expensesRes.error)
        ? (
            await identity.db
              .from("expenses")
              .select("amount")
              .eq("madrasa_id", identity.tenant)
          ).data || []
        : expensesRes.data || [];

    const attendanceDay =
      attendanceRes.error && isMissingBranchSchemaError(attendanceRes.error)
        ? (
            await identity.db
              .from("attendance")
              .select("student_id, status")
              .eq("madrasa_id", identity.tenant)
              .eq("date", today)
          ).data || []
        : attendanceRes.data || [];

    const report = computeBranchReconciliation({
      branches,
      students,
      invoices,
      expenses,
      attendanceDay,
    });

    return { success: true, report };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "শাখা রিকনসিলিয়েশন হিসাব করা যায়নি।",
    };
  }
}
