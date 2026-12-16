"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  DEMO_MADRASA_NAME,
  DEMO_MADRASA_PREFIX,
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_ADMIN_NAME,
  getFullDemoDataset,
} from "@/lib/demo-data";
import { saveMadrasaMetadata } from "@/lib/sessions";
import { revalidatePath } from "next/cache";

async function safeSeedTable(
  admin: any,
  table: string,
  records: any[],
  madrasaId: string,
  onConflict = "id"
) {
  if (!records || records.length === 0) return;
  const { error: upErr } = await admin.from(table).upsert(records, { onConflict });
  if (!upErr) return;

  console.warn(`Upsert into ${table} failed (${upErr.message}). Falling back to scoped delete + insert...`);
  const { error: delErr } = await admin
    .from(table)
    .delete()
    .eq("madrasa_id", madrasaId);
  if (delErr) {
    throw new Error(`Demo seed failed clearing ${table}: ${delErr.message}`);
  }
  const { error: inErr } = await admin.from(table).insert(records);
  if (inErr) {
    throw new Error(`Demo seed failed inserting ${table}: ${inErr.message}`);
  }
}

export async function ensureDemoMadrasaExists(): Promise<{
  success: boolean;
  madrasaId: string;
  email: string;
  password: string;
  message?: string;
  error?: string;
}> {
  try {
    const admin = await createAdminClient();

    // 1. Check if demo madrasa already exists
    let { data: existingMadrasa, error: lookupErr } = await admin
      .from("madrasas")
      .select("id, name, registration_no")
      .or(`name.eq.${DEMO_MADRASA_NAME},contact_email.eq.${DEMO_ADMIN_EMAIL}`)
      .maybeSingle();
    if (lookupErr) {
      throw new Error(`Demo madrasa lookup failed: ${lookupErr.message}`);
    }

    let madrasaId = existingMadrasa?.id;

    if (!madrasaId) {
      // Create new demo madrasa using registration_no for broad schema compatibility
      const initialMeta = { prefix: DEMO_MADRASA_PREFIX, short_code: DEMO_MADRASA_PREFIX };
      const { data: created, error: mErr } = await admin
        .from("madrasas")
        .insert({
          name: DEMO_MADRASA_NAME,
          contact_email: DEMO_ADMIN_EMAIL,
          contact_phone: "01711-987654",
          address: "ঢাকা, বাংলাদেশ",
          subscription_plan: "pro",
          registration_no: JSON.stringify(initialMeta),
        })
        .select("id")
        .single();

      if (mErr || !created) {
        // Fallback without subscription_plan or optional columns
        const { data: fbCreated, error: fbErr } = await admin
          .from("madrasas")
          .insert({
            name: DEMO_MADRASA_NAME,
            contact_email: DEMO_ADMIN_EMAIL,
            subscription_plan: "free",
            registration_no: JSON.stringify(initialMeta),
          })
          .select("id")
          .single();

        if (fbErr || !fbCreated) {
          throw new Error(fbErr?.message || mErr?.message || "ডেমো মাদরাসা তৈরিতে ব্যর্থ হয়েছে।");
        }
        madrasaId = fbCreated.id;
      } else {
        madrasaId = created.id;
      }
    } else {
      // Ensure name is updated to "মাদ্রাসাতুল মুসলিমিন"
      const { error: upErr } = await admin
        .from("madrasas")
        .update({
          name: DEMO_MADRASA_NAME,
          contact_email: DEMO_ADMIN_EMAIL,
        })
        .eq("id", madrasaId);
      if (upErr) {
        throw new Error(`Demo madrasa update failed: ${upErr.message}`);
      }
    }

    // 2. Ensure Demo Auth user exists
    let authUserId: string | null = null;
    const { data: userList, error: listUsersErr } = await admin.auth.admin.listUsers({ perPage: 1000 });
    if (listUsersErr) {
      throw new Error(`Demo user lookup failed: ${listUsersErr.message}`);
    }
    const existingUser = userList?.users?.find(
      (u) => u.email?.toLowerCase() === DEMO_ADMIN_EMAIL.toLowerCase()
    );

    if (existingUser) {
      authUserId = existingUser.id;
      // Guarantee password is always demo password for easy login
      const { error: updateUserErr } = await admin.auth.admin.updateUserById(authUserId, {
        password: DEMO_ADMIN_PASSWORD,
        email_confirm: true,
        user_metadata: {
          full_name: DEMO_ADMIN_NAME,
          role: "super_admin",
          madrasa_id: madrasaId,
        },
      });
      if (updateUserErr) {
        throw new Error(`Demo user update failed: ${updateUserErr.message}`);
      }
    } else {
      const { data: newUser, error: uErr } = await admin.auth.admin.createUser({
        email: DEMO_ADMIN_EMAIL,
        password: DEMO_ADMIN_PASSWORD,
        email_confirm: true,
        user_metadata: {
          full_name: DEMO_ADMIN_NAME,
          role: "super_admin",
          madrasa_id: madrasaId,
        },
      });
      if (uErr || !newUser?.user) {
        throw new Error(uErr?.message || "ডেমো ইউজার তৈরিতে ব্যর্থ হয়েছে।");
      }
      authUserId = newUser.user.id;
    }

    // 3. Ensure public.users entry exists with correct madrasa_id
    const { error: publicUserErr } = await admin.from("users").upsert(
      {
        id: authUserId,
        madrasa_id: madrasaId,
        role: "super_admin",
        full_name: DEMO_ADMIN_NAME,
        email: DEMO_ADMIN_EMAIL,
      },
      { onConflict: "id" }
    );
    if (publicUserErr) {
      throw new Error(`Demo public.users upsert failed: ${publicUserErr.message}`);
    }

    // 4. Generate & Seed complete demo tables and metadata
    const dataset = getFullDemoDataset(madrasaId, authUserId);

    // Seed master tables first
    await safeSeedTable(admin, "classes", dataset.classes, madrasaId);
    await safeSeedTable(admin, "subjects", dataset.subjects, madrasaId);
    await safeSeedTable(admin, "teachers", dataset.teachers, madrasaId);
    await safeSeedTable(admin, "donors", dataset.donors, madrasaId);
    await safeSeedTable(admin, "exams", dataset.exams, madrasaId);
    await safeSeedTable(admin, "academic_sessions", dataset.academic_sessions, madrasaId);

    // Seed dependent tables
    await safeSeedTable(admin, "students", dataset.students, madrasaId);
    await safeSeedTable(admin, "attendance", dataset.attendance, madrasaId, "id");
    await safeSeedTable(admin, "hifz_logs", dataset.hifz_logs, madrasaId, "id");
    await safeSeedTable(admin, "expenses", dataset.expenses, madrasaId);
    await safeSeedTable(admin, "donations", dataset.donations, madrasaId);
    await safeSeedTable(admin, "fees", dataset.fees, madrasaId);
    await safeSeedTable(admin, "bazar_expenses", dataset.bazar_expenses, madrasaId);
    await safeSeedTable(admin, "meal_entries", dataset.meal_entries, madrasaId, "id");
    await safeSeedTable(admin, "exam_results", dataset.exam_results, madrasaId, "id");

    // 5. Save all metadata and explicitly remove legacy fake/misnamed keys (`funds`, `fee_payments`, etc.)
    const metaSaved = await saveMadrasaMetadata(madrasaId, dataset.metadata, {
      deleteKeys: ["funds", "fee_payments", "donations", "bazar_expenses"],
    });
    if (!metaSaved) {
      throw new Error("Demo metadata সংরক্ষণ ব্যর্থ হয়েছে।");
    }

    // 6. Revalidate key dashboard paths
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/staff");
    revalidatePath("/dashboard/attendance");
    revalidatePath("/dashboard/accounting");
    revalidatePath("/dashboard/accounting/expenses");
    revalidatePath("/dashboard/accounting/income");
    revalidatePath("/dashboard/zakat");
    revalidatePath("/dashboard/zakat/funds");

    return {
      success: true,
      madrasaId,
      email: DEMO_ADMIN_EMAIL,
      password: DEMO_ADMIN_PASSWORD,
      message: "ডেমো মাদরাসা প্রোফাইল ও পূর্ণাঙ্গ ডাটা সফলভাবে সক্রিয় হয়েছে!",
    };
  } catch (err: any) {
    console.error("ensureDemoMadrasaExists error:", err);
    return {
      success: false,
      madrasaId: "",
      email: DEMO_ADMIN_EMAIL,
      password: DEMO_ADMIN_PASSWORD,
      error: err?.message || "ডেমো ডাটাবেজ সক্রিয় করতে সমস্যা হয়েছে।",
    };
  }
}
