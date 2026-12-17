"use server";

import { PORTAL_ROLES, writeGuard } from "@/lib/action-authorization";
import { requirePermission } from "@/lib/permissions-server";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "./students";

const TEACHER_PUBLIC_COLUMNS =
  "id, madrasa_id, first_name, last_name, phone, email, designation, auth_user_id, created_at";

export async function createTeacher(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  const __authz = await writeGuard("teachers");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
  if (!finalMadrasaId) {
    return { error: "No Madrasa exists in the system. Please register a Madrasa first." };
  }

  const firstName = String(formData.get("first_name") ?? "").trim();
  const lastName = String(formData.get("last_name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const designation = String(formData.get("designation") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const photoUrl = String(formData.get("photo_url") ?? "").trim();

  if (!firstName || !lastName) {
    return { error: "প্রথম এবং শেষ নাম আবশ্যক।" };
  }

  let authUserId: string | null = null;
  let adminClient: Awaited<ReturnType<typeof createAdminClient>> | null = null;

  if (email && password) {
    const provision = await requirePermission({
      userId: user.id,
      madrasaId: finalMadrasaId,
      permissions: ["user.create"],
      roles: ["super_admin", "admin", "muhtamim"],
      denyRoles: PORTAL_ROLES,
      requireStepUp: true,
      riskLevel: "HIGH",
      actionScope: "teacher.create_login",
    });
    if (!provision.allowed) {
      return {
        error: provision.error || "লগইন অ্যাকাউন্ট তৈরির অনুমতি নেই।",
        stepUpRequired: provision.stepUpRequired,
        actionScope: provision.actionScope,
      };
    }

    adminClient = await createAdminClient();
    const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });

    if (authError || !authData?.user?.id) {
      console.error("Error creating teacher auth user:", authError);
      return { error: `অ্যাকাউন্ট তৈরিতে ত্রুটি: ${authError?.message || "অ্যাকাউন্ট তৈরি হয়নি"}` };
    }

    authUserId = authData.user.id;

    // Insert into users table
    const { error: userError } = await adminClient.from("users").insert({
      id: authUserId,
      madrasa_id: finalMadrasaId,
      full_name: `${firstName} ${lastName}`.trim(),
      email,
      role: "teacher",
    });

    if (userError) {
      console.error("Error creating teacher user profile:", userError);
      try {
        await adminClient.auth.admin.deleteUser(authUserId);
      } catch (rollbackErr) {
        console.error("Rollback auth user failed:", rollbackErr);
      }
      return { error: `প্রোফাইল তৈরিতে ত্রুটি: ${userError.message}` };
    }
  }

  const insertData: Record<string, any> = {
    madrasa_id: finalMadrasaId,
    first_name: firstName,
    last_name: lastName,
    phone: phone || null,
    designation: designation || null,
    email: email || null,
  };
  if (authUserId) insertData.auth_user_id = authUserId;
  if (photoUrl) insertData.photo_url = photoUrl;

  const { data: insertedTeacher, error } = await supabase
    .from("teachers")
    .insert(insertData)
    .select("id")
    .single();

  if (error || !insertedTeacher?.id) {
    console.error("Error creating teacher:", error);
    if (authUserId && adminClient) {
      try {
        await adminClient
          .from("users")
          .delete()
          .eq("id", authUserId)
          .eq("madrasa_id", finalMadrasaId);
      } catch (rollbackUserErr) {
        console.error("Rollback users row failed:", rollbackUserErr);
      }
      try {
        await adminClient.auth.admin.deleteUser(authUserId);
      } catch (rollbackAuthErr) {
        console.error("Rollback auth user failed:", rollbackAuthErr);
      }
    }
    return { error: error?.message || "শিক্ষকের রেকর্ড তৈরি করা যায়নি।" };
  }

  if (authUserId && adminClient) {
    const { error: linkError } = await adminClient
      .from("users")
      .update({ teacher_id: insertedTeacher.id })
      .eq("id", authUserId)
      .eq("madrasa_id", finalMadrasaId);
    if (linkError) {
      console.warn("Could not link teacher_id on users row:", linkError.message);
    }
  }

  revalidatePath("/dashboard/teachers");
  return { success: true, teacherId: insertedTeacher.id };
}

export async function getTeacher(id: string): Promise<{
  id: string;
  madrasa_id: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  designation: string | null;
  auth_user_id: string | null;
  photo_url?: string | null;
  created_at?: string | null;
} | null> {
  const __authz = await writeGuard("teachersRead");
  if (!__authz.allowed || !__authz.madrasaId) return null;

  const trimmedId = String(id || "").trim();
  if (!trimmedId) return null;

  const supabase = await createClient();
  let { data, error } = await supabase
    .from("teachers")
    .select(`${TEACHER_PUBLIC_COLUMNS}, photo_url`)
    .eq("id", trimmedId)
    .eq("madrasa_id", __authz.madrasaId)
    .maybeSingle();

  if (error && (error.code === "42703" || String(error.message || "").includes("photo_url"))) {
    const retry = await supabase
      .from("teachers")
      .select(TEACHER_PUBLIC_COLUMNS)
      .eq("id", trimmedId)
      .eq("madrasa_id", __authz.madrasaId)
      .maybeSingle();
    data = retry.data ? { ...retry.data, photo_url: null } : null;
    error = retry.error;
  }

  if (error) {
    console.error("Error fetching teacher:", error);
    return null;
  }
  return (data as any) ?? null;
}

export async function updateTeacher(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই।
  const __authz = await writeGuard("teachers");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const madrasaId = __authz.madrasaId || (await getAuthMadrasaId(supabase, user));
  if (!madrasaId) return { error: "মাদ্রাসা পাওয়া যায়নি।" };

  const id = String(formData.get("id") ?? "").trim();
  const firstName = String(formData.get("first_name") ?? "").trim();
  const lastName = String(formData.get("last_name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  const designation = String(formData.get("designation") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();
  const photoUrl = formData.get("photo_url");

  if (!id) {
    return { error: "শিক্ষকের আইডি আবশ্যক।" };
  }
  if (!firstName || !lastName) {
    return { error: "প্রথম এবং শেষ নাম আবশ্যক।" };
  }

  const updateData: Record<string, any> = {
    first_name: firstName,
    last_name: lastName,
    phone: phone || null,
    designation: designation || null,
    email: email || null,
  };
  if (typeof photoUrl === "string" && photoUrl.trim().length > 0) {
    updateData.photo_url = photoUrl.trim();
  }

  const { data: updatedRow, error } = await supabase
    .from("teachers")
    .update(updateData)
    .eq("id", id)
    .eq("madrasa_id", madrasaId)
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Error updating teacher:", error);
    return { error: error.message };
  }
  if (!updatedRow) {
    return { error: "শিক্ষক পাওয়া যায়নি বা আপনার প্রতিষ্ঠানের অন্তর্ভুক্ত নয়।" };
  }

  revalidatePath("/dashboard/teachers");
  return { success: true };
}

import { deleteStaffMember } from "./staff";

export async function deleteTeacher(id: string) {
  return await deleteStaffMember(id);
}

