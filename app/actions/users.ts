"use server";

import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "./students";
import { requirePermission } from "@/lib/permissions-server";
import { linkCreatedTeacherAccount } from "@/lib/teacher-profile-write";
import { logAuditEvent } from "@/lib/audit-log";

export interface MadrasaUser {
  id: string;
  madrasa_id: string;
  role: "super_admin" | "admin" | "muhtamim" | "teacher" | "accountant" | "hostel_manager" | "library_manager" | "parent" | "student";
  full_name: string;
  phone?: string | null;
  email: string;
  created_at: string;
  student_id?: string | null;
  teacher_id?: string | null;
  student_info?: {
    first_name?: string;
    last_name?: string;
    roll_number?: string | number | null;
    class_name?: string | null;
  } | null;
  teacher_info?: {
    first_name?: string;
    last_name?: string;
    designation?: string | null;
  } | null;
}

/**
 * Fetch all users for the authenticated madrasa
 */
export async function getMadrasaUsers() {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস", users: [] };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "কোন মাদরাসা পাওয়া যায়নি", users: [] };

    const adminClient = await createAdminClient();
    // HI-8 ফিক্স: আগে `.or(\`madrasa_id.eq.${madrasaId},madrasa_id.is.null\`)` দিয়ে
    // প্লাটফর্মের সব madrasa_id=NULL ইউজারও আনা হতো এবং নিচে সেগুলো নিজের মাদ্রাসায়
    // "দখল" করে নেওয়া হতো (adminClient RLS বাইপাস করে) — ফলে এক অ্যাডমিন অন্য
    // টেন্যান্টের অনাথ ইউজারদের মালিকানা নিয়ে নিতেন। এখন শুধু নিজের মাদ্রাসার ইউজার।
    let { data: users, error } = await adminClient
      .from("users")
      .select("*")
      .eq("madrasa_id", madrasaId)
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error fetching users:", error);
      return { error: error.message, users: [] };
    }

    // HI-8 (পূর্বে এখানে স্বয়ংক্রিয় "দখল" ছিল): মাদ্রাসাহীন ইউজার নিজে নিজে কোনো
    // মাদ্রাসার সাথে যুক্ত হবে না। অ্যাডমিনকে শুধু জানানো হয় যাতে তিনি সচেতনভাবে নিয়োগ করেন।
    return { users: users || [], error: null, unassignedCount: 0 };
  } catch (err: any) {
    console.error("Catch in getMadrasaUsers:", err);
    return { error: err.message || "ইউজার তালিকা লোড করতে সমস্যা হয়েছে", users: [] };
  }
}

/**
 * Fetch linkable teacher and student profiles for quick user creation
 */
export async function getLinkableProfiles() {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { teachers: [], students: [] };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { teachers: [], students: [] };

    const { getMadrasaMetadata } = await import("@/lib/sessions");
    const [teachersRes, studentsRes, meta] = await Promise.all([
      supabase
        .from("teachers")
        .select("id, first_name, last_name, phone, email, designation")
        .eq("madrasa_id", madrasaId)
        .order("first_name"),
      supabase
        .from("students")
        .select("id, first_name, last_name, roll_number, parent_phone, father_name, class_name, classes(name)")
        .eq("madrasa_id", madrasaId)
        .order("created_at", { ascending: true }),
      getMadrasaMetadata(madrasaId, true),
    ]);

    const sqlTeachers = teachersRes.data || [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const seenPhones = new Set<string>();

    const mergedTeachers: any[] = [];
    for (const t of sqlTeachers) {
      seenIds.add(t.id);
      const fullName = `${t.first_name || ""} ${t.last_name || ""}`.trim();
      if (fullName) seenNames.add(fullName);
      const cleanPhone = String(t.phone || "").replace(/[^0-9]/g, "");
      if (cleanPhone) seenPhones.add(cleanPhone);
      mergedTeachers.push(t);
    }

    const staffMembers: any[] = Array.isArray(meta?.staff_members) ? meta.staff_members : [];
    for (const sm of staffMembers) {
      if (!sm || sm.is_deleted) continue;
      const smId = sm.legacy_id || sm.id;
      const fullName = String(sm.personal?.full_name_bn || sm.personal?.full_name_en || "").trim();
      const phone = String(sm.contact?.mobile_primary || "").trim();
      const cleanPhone = phone.replace(/[^0-9]/g, "");
      if (
        (smId && seenIds.has(smId)) ||
        (sm.id && seenIds.has(sm.id)) ||
        (fullName && seenNames.has(fullName)) ||
        (cleanPhone && seenPhones.has(cleanPhone))
      ) {
        continue;
      }
      if (smId) seenIds.add(smId);
      if (sm.id) seenIds.add(sm.id);
      if (fullName) seenNames.add(fullName);
      if (cleanPhone) seenPhones.add(cleanPhone);

      const parts = fullName.split(/\s+/);
      const firstName = parts[0] || "শিক্ষক";
      const lastName = parts.slice(1).join(" ");
      mergedTeachers.push({
        id: sm.legacy_id || sm.id,
        first_name: firstName,
        last_name: lastName,
        phone: phone || null,
        email: sm.contact?.email || null,
        designation: sm.employment?.designation_bn || sm.employment?.role_category || "স্টাফ",
      });
    }

    return {
      teachers: mergedTeachers,
      students: (studentsRes.data || []).map((s: any) => ({
        ...s,
        class_name: s.class_name || s.classes?.name || "",
      })),
    };
  } catch (err: any) {
    console.error("Error fetching linkable profiles:", err);
    return { teachers: [], students: [] };
  }
}

/**
 * Create a new user account (with Supabase Auth + users table)
 */
export async function createUserAccount(prevState: any, formData: FormData) {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    // CR-2 ফিক্স: সার্ভার-সাইড পারমিশন যাচাই। আগে শুধু `if (!user)` ছিল — ফলে সবচেয়ে
    // নিচু অনুমতির অ্যাকাউন্টও (এমনকি অভিভাবক/শিক্ষার্থী) সরাসরি server action কল করে
    // ইউজার তৈরি, ভূমিকা পরিবর্তন, পাসওয়ার্ড রিসেট ও অ্যাকাউন্ট মুছে ফেলতে পারত।
    const guard = await requirePermission({
      userId: user.id,
      madrasaId,
      permissions: ["user.create", "user.edit"],
      roles: ["super_admin", "admin", "muhtamim"],
      requireStepUp: true,
      actionScope: "user.create_account",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "এই কাজটি করার অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        actionScope: guard.actionScope,
        errorCode: guard.errorCode,
      };
    }

    const fullName = (formData.get("full_name") as string)?.trim();
    const role = (formData.get("role") as string)?.trim() || "parent";
    let email = (formData.get("email") as string)?.trim().toLowerCase();
    const phone = (formData.get("phone") as string)?.trim() || "";
    const password = (formData.get("password") as string)?.trim();
    const studentId = (formData.get("student_id") as string)?.trim() || null;
    const teacherId = (formData.get("teacher_id") as string)?.trim() || null;

    if (!fullName) {
      return { error: "ব্যবহারকারীর পুরো নাম আবশ্যক।" };
    }

    if (!password || password.length < 6) {
      return { error: "পাসওয়ার্ড বা পিন অন্তত ৬ অক্ষরের হতে হবে।" };
    }

    // privilege escalation প্রতিরোধ: নিজের চেয়ে উঁচু ভূমিকা তৈরি/দান করা যাবে না।
    const ALLOWED_ROLES = [
      "super_admin", "admin", "muhtamim", "teacher", "accountant",
      "hostel_manager", "library_manager", "parent", "student", "staff",
    ];
    if (!ALLOWED_ROLES.includes(role)) {
      return { error: "অবৈধ ভূমিকা নির্বাচন করা হয়েছে।" };
    }
    const actorIsSuperAdmin = guard.context?.roles.includes("super_admin") === true;
    if (role === "super_admin" && !actorIsSuperAdmin) {
      return { error: "সুপার অ্যাডমিন ভূমিকা কেবল সুপার অ্যাডমিন তৈরি করতে পারেন।" };
    }

    // Auto-generate email if missing (e.g. phone-based or random username)
    if (!email) {
      const sanitizedPhone = phone.replace(/[^0-9]/g, "");
      if (sanitizedPhone.length >= 6) {
        email = `${role}_${sanitizedPhone}@qawmi.app`;
      } else {
        const randomStr = Math.random().toString(36).substring(2, 8);
        email = `${role}_${randomStr}@qawmi.app`;
      }
    }

    // Ensure valid email format
    if (!email.includes("@")) {
      email = `${email.replace(/[^a-zA-Z0-9._-]/g, "")}@qawmi.app`;
    }

    const adminClient = await createAdminClient();

    if (!await validLinks(adminClient,madrasaId,studentId,teacherId)) return {error:'সংযুক্তি এই প্রতিষ্ঠানের নয়।'};
    // Check if user with this email already exists in Auth
    const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: fullName,
        phone,
        role,
        madrasa_id: madrasaId,
        student_id: studentId,
        teacher_id: teacherId,
      },
    });

    if (authError) {
      console.error("Auth creation error:", authError);
      return { error: `লগইন অ্যাকাউন্ট তৈরিতে ত্রুটি: ${authError.message}` };
    }

    const authUserId = authData.user.id;

    // Insert into users table
    const { error: userError } = await adminClient.from("users").upsert({
      id: authUserId,
      madrasa_id: madrasaId,
      student_id: studentId || null,
      teacher_id: teacherId || null,
      full_name: fullName,
      email: email,
      phone: phone || null,
      role: role,
    });

    if (userError) {
      console.error("Users table insertion error:", userError);
      // MD-8 ফিক্স: আগে Auth ইউজার তৈরি হয়ে থাকলেও প্রোফাইল row ছাড়াই থেকে যেত —
      // ফলে অ্যাকাউন্টটি কোথাও দেখা যেত না, আবার একই ইমেইলে আবার চেষ্টা করলে
      // "already registered" error আসত। এখন ব্যর্থ হলে Auth ইউজারটি ফিরিয়ে মুছে দেওয়া হয়।
      try {
        await adminClient.auth.admin.deleteUser(authUserId);
      } catch (rollbackErr) {
        console.warn("Orphan auth user rollback failed:", rollbackErr);
      }
      return { error: `ডাটাবেজ প্রোফাইল তৈরিতে ত্রুটি: ${userError.message}` };
    }

    if (role === "teacher") {
      try { await linkCreatedTeacherAccount(adminClient, madrasaId, authUserId, teacherId, email); }
      catch { console.warn("Teacher account created; SQL profile link needs review."); }
    }

    await logAuditEvent({
      madrasaId,
      actorId: user.id,
      actorName: guard.context?.profile?.fullName || user.email || "অ্যাডমিন",
      actorEmail: user.email || null,
      actorRole: guard.context?.role || null,
      module: "users",
      action: "USER_CREATED",
      entityType: "user",
      entityId: authUserId,
      entityLabel: `${fullName} (${role})`,
      summary: `নতুন ইউজার অ্যাকাউন্ট তৈরি করা হয়েছে: ${fullName} (${email}) — ভূমিকা: ${role}।`,
      newValue: { id: authUserId, full_name: fullName, email, phone, role },
      severity: "WARNING",
    });

    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard/teachers");
    revalidatePath("/dashboard/students");

    return {
      success: true,
      message: "ইউজার অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে!",
      createdUser: {
        id: authUserId,
        full_name: fullName,
        email,
        phone,
        role,
        password,
      },
    };
  } catch (err: any) {
    console.error("Catch in createUserAccount:", err);
    return { error: err.message || "ইউজার তৈরি করতে অপ্রত্যাশিত ত্রুটি ঘটেছে।" };
  }
}

/**
 * Update an existing user's profile
 */
export async function updateUserAccount(prevState: any, formData: FormData) {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    // CR-2 ফিক্স: সার্ভার-সাইড পারমিশন যাচাই। আগে শুধু `if (!user)` ছিল — ফলে সবচেয়ে
    // নিচু অনুমতির অ্যাকাউন্টও (এমনকি অভিভাবক/শিক্ষার্থী) সরাসরি server action কল করে
    // ইউজার তৈরি, ভূমিকা পরিবর্তন, পাসওয়ার্ড রিসেট ও অ্যাকাউন্ট মুছে ফেলতে পারত।
    const guard = await requirePermission({
      userId: user.id,
      madrasaId,
      permissions: ["user.edit"],
      roles: ["super_admin", "admin", "muhtamim"],
    });
    if (!guard.allowed) return { error: guard.error || "এই কাজটি করার অনুমতি নেই।" };

    const userId = formData.get("user_id") as string;
    const fullName = (formData.get("full_name") as string)?.trim();
    const phone = (formData.get("phone") as string)?.trim() || null;
    const role = (formData.get("role") as string)?.trim();

    if (!userId || !fullName) {
      return { error: "ইউজার আইডি এবং পুরো নাম আবশ্যক।" };
    }

    const adminClient = await createAdminClient();
    const { data: beforeTarget } = await adminClient
      .from("users")
      .select("full_name, phone, role, email")
      .eq("id", userId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    const updatePayload: any = {
      full_name: fullName,
      phone: phone,
    };
    for (const link of ['student_id','teacher_id']) if (formData.has(link)) updatePayload[link]=String(formData.get(link) || '').trim() || null;
    if (!beforeTarget || !await validLinks(adminClient,madrasaId,updatePayload.student_id,updatePayload.teacher_id)) return {error:'অ্যাকাউন্ট বা সংযুক্তি এই প্রতিষ্ঠানের নয়।'};
    if (role) {
      const ALLOWED_ROLES_UPDATE = [
        "super_admin", "admin", "muhtamim", "teacher", "accountant",
        "hostel_manager", "library_manager", "parent", "student", "staff",
      ];
      if (!ALLOWED_ROLES_UPDATE.includes(role)) {
        return { error: "অবৈধ ভূমিকা নির্বাচন করা হয়েছে।" };
      }
      const actorIsSuper = guard.context?.roles.includes("super_admin") === true;
      if (role === "super_admin" && !actorIsSuper) {
        return { error: "সুপার অ্যাডমিন ভূমিকা কেবল সুপার অ্যাডমিন দিতে পারেন।" };
      }
      if (beforeTarget?.role === "super_admin" && !actorIsSuper) {
        return { error: "সুপার অ্যাডমিনের ভূমিকা কেবল সুপার অ্যাডমিন পরিবর্তন করতে পারেন।" };
      }
      updatePayload.role = role;
    }

    const { error } = await adminClient
      .from("users")
      .update(updatePayload)
      .eq("id", userId)
      .eq("madrasa_id", madrasaId);

    if (error) {
      console.error("User update error:", error);
      return { error: error.message };
    }

    const roleChanged = Boolean(role && beforeTarget?.role && role !== beforeTarget.role);
    await logAuditEvent({
      madrasaId,
      actorId: user.id,
      actorName: guard.context?.profile?.fullName || user.email || "অ্যাডমিন",
      actorEmail: user.email || null,
      actorRole: guard.context?.role || null,
      module: roleChanged ? "roles" : "users",
      action: roleChanged ? "USER_ROLE_CHANGED" : "USER_UPDATED",
      entityType: "user",
      entityId: userId,
      entityLabel: `${fullName} (${beforeTarget?.email || userId})`,
      summary: roleChanged
        ? `ইউজার "${fullName}"-এর রোল পরিবর্তন করা হয়েছে: ${beforeTarget?.role} → ${role}।`
        : `ইউজার "${fullName}"-এর প্রোফাইল তথ্য হালনাগাদ করা হয়েছে।`,
      oldValue: beforeTarget || null,
      newValue: updatePayload,
      severity: roleChanged ? "CRITICAL" : "INFO",
    });

    revalidatePath("/dashboard/users");
    return { success: true, message: "ইউজার তথ্য সফলভাবে আপডেট হয়েছে!" };
  } catch (err: any) {
    console.error("Catch in updateUserAccount:", err);
    return { error: err.message || "আপডেট ব্যর্থ হয়েছে" };
  }
}

/**
 * Reset / Update a user's password
 */
export async function resetUserPassword(userId: string, newPassword: string) {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

    if (!newPassword || newPassword.length < 6) {
      return { error: "পাসওয়ার্ড অন্তত ৬ অক্ষরের হতে হবে।" };
    }

    // ⛔ HI-10 ফিক্স: আগে এই ফাংশনে madrasa স্কোপ, নিজের-অ্যাকাউন্ট চেক বা কোনো
    // পারমিশন যাচাই—কিছুই ছিল না। ফলে যেকোনো লগইন করা ইউজার শুধু একটি UUID জানলেই
    // admin API দিয়ে super_admin সহ যেকোনো অ্যাকাউন্টের পাসওয়ার্ড বদলে দিতে পারত।
    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: user.id,
      madrasaId,
      permissions: ["user.reset", "user.edit"],
      roles: ["super_admin", "admin", "muhtamim"],
      requireStepUp: true,
      actionScope: "user.reset_password",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "এই কাজটি করার অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        actionScope: guard.actionScope,
        errorCode: guard.errorCode,
      };
    }

    if (user.id === userId) {
      return {
        error:
          "নিজের পাসওয়ার্ড এখান থেকে রিসেট করা যাবে না। ‘আমার প্রোফাইল’ থেকে নিজের পাসওয়ার্ড পরিবর্তন করুন।",
      };
    }

    const adminClient = await createAdminClient();

    // টার্গেট ইউজার অবশ্যই একই মাদ্রাসার হতে হবে
    const { data: targetUser } = await adminClient
      .from("users")
      .select("id, role, full_name")
      .eq("id", userId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (!targetUser) {
      return { error: "ইউজার পাওয়া যায়নি বা অন্য মাদ্রাসার ইউজার।" };
    }

    // super_admin-এর পাসওয়ার্ড শুধু অন্য super_admin বদলাতে পারবেন
    const actorIsSuperAdmin = guard.context?.roles.includes("super_admin");
    if (targetUser.role === "super_admin" && !actorIsSuperAdmin) {
      return { error: "সুপার অ্যাডমিনের পাসওয়ার্ড কেবল সুপার অ্যাডমিন রিসেট করতে পারেন।" };
    }

    const { error } = await adminClient.auth.admin.updateUserById(userId, {
      password: newPassword,
    });

    if (error) {
      console.error("Error resetting password:", error);
      return { error: `পাসওয়ার্ড পরিবর্তনে ত্রুটি: ${error.message}` };
    }

    await logAuditEvent({
      madrasaId,
      actorId: user.id,
      actorName: guard.context?.profile?.fullName || user.email || "অ্যাডমিন",
      actorEmail: user.email || null,
      actorRole: guard.context?.role || null,
      module: "security",
      action: "USER_PASSWORD_RESET",
      entityType: "user",
      entityId: userId,
      entityLabel: targetUser.full_name || userId,
      summary: `ইউজার "${targetUser.full_name || userId}"-এর পাসওয়ার্ড অ্যাডমিন কর্তৃক রিসেট করা হয়েছে।`,
      severity: "WARNING",
    });

    return { success: true, message: "পাসওয়ার্ড সফলভাবে পরিবর্তন করা হয়েছে!" };
  } catch (err: any) {
    console.error("Catch in resetUserPassword:", err);
    return { error: err.message || "পাসওয়ার্ড পরিবর্তন ব্যর্থ হয়েছে।" };
  }
}

/**
 * Delete a user account (from Auth + users table)
 */
export async function deleteUserAccount(userId: string) {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    // CR-2 ফিক্স: সার্ভার-সাইড পারমিশন যাচাই। আগে শুধু `if (!user)` ছিল — ফলে সবচেয়ে
    // নিচু অনুমতির অ্যাকাউন্টও (এমনকি অভিভাবক/শিক্ষার্থী) সরাসরি server action কল করে
    // ইউজার তৈরি, ভূমিকা পরিবর্তন, পাসওয়ার্ড রিসেট ও অ্যাকাউন্ট মুছে ফেলতে পারত।
    const guard = await requirePermission({
      userId: user.id,
      madrasaId,
      permissions: ["user.disable", "user.delete"],
      roles: ["super_admin", "admin", "muhtamim"],
      riskLevel: "CRITICAL",
      actionScope: "user.delete",
    });
    if (!guard.allowed) {
      return {
        error: guard.error || "এই কাজটি করার অনুমতি নেই।",
        stepUpRequired: guard.stepUpRequired,
        errorCode: guard.errorCode,
      };
    }

    // Prevent self-deletion
    if (user.id === userId) {
      return { error: "আপনি নিজের চলমান অ্যাকাউন্ট মুছে ফেলতে পারবেন না।" };
    }

    const adminClient = await createAdminClient();

    // super_admin অ্যাকাউন্ট কেবল অন্য super_admin মুছতে পারবেন
    const { data: deleteTarget } = await adminClient
      .from("users")
      .select("id, role, full_name, email")
      .eq("id", userId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (!deleteTarget) {
      return { error: "ইউজার পাওয়া যায়নি বা অন্য মাদ্রাসার ইউজার।" };
    }

    const actorIsSuper = guard.context?.roles.includes("super_admin");
    if (deleteTarget.role === "super_admin" && !actorIsSuper) {
      return { error: "সুপার অ্যাডমিন অ্যাকাউন্ট কেবল সুপার অ্যাডমিন মুছতে পারেন।" };
    }

    // Delete from users table
    const { error: dbError } = await adminClient
      .from("users")
      .delete()
      .eq("id", userId)
      .eq("madrasa_id", madrasaId);

    if (dbError) {
      console.error("Error deleting from users table:", dbError);
    }

    // Delete from Auth
    const { error: authError } = await adminClient.auth.admin.deleteUser(userId);
    if (authError) {
      console.error("Error deleting from Supabase Auth:", authError);
      return { error: `লগইন ইউজার মুছে ফেলতে ত্রুটি: ${authError.message}` };
    }

    await logAuditEvent({
      madrasaId,
      actorId: user.id,
      actorName: guard.context?.profile?.fullName || user.email || "অ্যাডমিন",
      actorEmail: user.email || null,
      actorRole: guard.context?.role || null,
      module: "users",
      action: "USER_DELETED",
      entityType: "user",
      entityId: userId,
      entityLabel: `${deleteTarget.full_name || userId} (${deleteTarget.role})`,
      summary: `ইউজার অ্যাকাউন্ট স্থায়ীভাবে মুছে ফেলা হয়েছে: ${deleteTarget.full_name || deleteTarget.email || userId}।`,
      oldValue: deleteTarget,
      severity: "CRITICAL",
    });

    revalidatePath("/dashboard/users");
    return { success: true, message: "ইউজার অ্যাকাউন্ট সফলভাবে মুছে ফেলা হয়েছে।" };
  } catch (err: any) {
    console.error("Catch in deleteUserAccount:", err);
    return { error: err.message || "ইউজার মুছে ফেলতে ব্যর্থ হয়েছে।" };
  }
}

/**
 * FOLLOWUP99: Update per-user blocked modules within the current madrasa.
 * - Requires user-management permission (`user.edit` / `user.create` / `role.assign` or admin roles).
 * - Refuses self-modification (admin cannot block/edit themselves).
 * - Never writes to the platform-only `platform_module_access` namespace (cannot unblock platform blocks).
 */
export async function updateUserBlockedModulesAction(
  targetUserId: string,
  blockedModules: string[]
): Promise<{
  success?: boolean;
  userBlocked?: string[];
  tenantBlocked?: string[];
  effectiveBlocked?: string[];
  message?: string;
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

    const madrasaId = await getAuthMadrasaId(supabase, user);
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const guard = await requirePermission({
      userId: user.id,
      madrasaId,
      permissions: ["user.edit", "user.create", "role.assign"],
      roles: ["super_admin", "admin", "muhtamim"],
    });
    if (!guard.allowed) {
      return { error: guard.error || "ইউজার মডিউল অ্যাক্সেস পরিবর্তনের অনুমতি নেই।" };
    }

    // Prevent self-modification / self-lockout
    if (user.id === targetUserId) {
      return { error: "আপনি নিজের মডিউল অ্যাক্সেস পরিবর্তন করতে পারবেন না।" };
    }

    // Enforce module access for `system_users` on the actor too
    const { getEffectiveBlockedModulesForUser, setUserBlockedModulesForUser } = await import(
      "@/lib/module-access-server"
    );
    const { isRouteBlocked, MODULE_BLOCKED_MESSAGE_BN } = await import("@/lib/module-access");
    const actorAccess = await getEffectiveBlockedModulesForUser(madrasaId, user.id);
    if (isRouteBlocked("/dashboard/users", actorAccess.effectiveBlocked)) {
      return { error: `${MODULE_BLOCKED_MESSAGE_BN}।` };
    }

    const adminClient = await createAdminClient();
    const { data: targetUser } = await adminClient
      .from("users")
      .select("id, role, full_name, email")
      .eq("id", targetUserId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (!targetUser) {
      return { error: "ইউজার পাওয়া যায়নি বা অন্য মাদ্রাসার ইউজার।" };
    }

    const actorIsSuper = guard.context?.roles.includes("super_admin") === true;
    if (targetUser.role === "super_admin" && !actorIsSuper) {
      return { error: "সুপার অ্যাডমিনের মডিউল অ্যাক্সেস কেবল সুপার অ্যাডমিন পরিবর্তন করতে পারেন।" };
    }

    const saved = await setUserBlockedModulesForUser({
      actor: {
        userId: user.id,
        fullName: guard.context?.profile?.fullName || user.email || "অ্যাডমিন",
        email: user.email || null,
        role: guard.context?.role || null,
      },
      madrasaId,
      targetUserId,
      targetUserLabel: `${targetUser.full_name || targetUser.email || targetUserId}`,
      blockedModules: Array.isArray(blockedModules) ? blockedModules : [],
    });

    if (!saved.ok) {
      return { error: saved.error || "মডিউল অ্যাক্সেস সংরক্ষণ করা যায়নি।" };
    }

    revalidatePath("/dashboard/users");
    revalidatePath("/dashboard", "layout");

    return {
      success: true,
      userBlocked: saved.userBlocked,
      tenantBlocked: saved.tenantBlocked,
      effectiveBlocked: saved.effectiveBlocked,
      message: "ইউজারের মডিউল অ্যাক্সেস সফলভাবে সংরক্ষণ করা হয়েছে!",
    };
  } catch (err: any) {
    console.error("Catch in updateUserBlockedModulesAction:", err);
    return { error: err?.message || "মডিউল অ্যাক্সেস সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

async function validLinks(db:any,tenant:string,student?:string|null,teacher?:string|null) {
  if (student && !(await db.from('students').select('id').eq('madrasa_id',tenant).eq('id',student).maybeSingle()).data) return false;
  if (teacher && !(await db.from('teachers').select('id').eq('madrasa_id',tenant).eq('id',teacher).maybeSingle()).data) {
    const {getMadrasaMetadata}=await import('@/lib/sessions');
    return (await getMadrasaMetadata(tenant,true)).staff_members?.some((s:any)=>s.id===teacher || s.legacy_id===teacher) ?? false;
  }
  return true;
}
