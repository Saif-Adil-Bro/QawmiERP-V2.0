"use server";

import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logAuditEvent } from "@/lib/audit-log";

export async function getClassSubjects(classId: string) {
  const { webIdentity } = await import("@/lib/portal/identity");
  const i = await webIdentity(true);
  if (!i) return [];
  const { rows } = await import("@/lib/portal/queries");
  return rows(() =>
    i.db
      .from("class_subjects")
      .select("*,classes!inner(id,madrasa_id),subjects!inner(id,madrasa_id,name,code)")
      .eq("class_id", classId)
      .eq("madrasa_id", i.tenant)
      .eq("madrasa_id", i.tenant, { referencedTable: "classes" })
      .eq("madrasa_id", i.tenant, { referencedTable: "subjects" }),
  );
}

export async function assignSubjectToClass(classId: string, subjectId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  // P2-Fix: function-scope — try-ব্লকের by-ID tenant guard-ও __authz.madrasaId ব্যবহার করবে
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const adminClient = await createAdminClient();

    // 1. Fetch class details and check duplicate assignment in parallel
    const [{ data: clsData }, { data: existing }] = await Promise.all([
      adminClient
        .from("classes")
        .select("id, madrasa_id")
        .eq("id", classId)
        .eq("madrasa_id", __authz.madrasaId)
        .maybeSingle(),
      adminClient
        .from("class_subjects")
        .select("*, subjects(*)")
        .eq("madrasa_id", __authz.madrasaId)
        .eq("class_id", classId)
        .eq("subject_id", subjectId)
        .maybeSingle(),
    ]);

    const madrasaId = clsData?.madrasa_id || __authz.madrasaId;
    if (!madrasaId || !clsData) {
      return { error: "জামাত খুঁজে পাওয়া যায়নি।" };
    }

    if (existing) {
      return { success: true, item: existing };
    }

    const subject = await adminClient
      .from("subjects")
      .select("id,madrasa_id")
      .eq("id", subjectId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();
    if (!subject.data) return { error: "বিষয়টি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };

    const insertRes = await adminClient
      .from("class_subjects")
      .insert({
        madrasa_id: madrasaId,
        class_id: classId,
        subject_id: subjectId,
      })
      .select("*, subjects(*)")
      .single();

    if (insertRes.error) {
      console.error("Error assigning subject to class:", insertRes.error);
      if (insertRes.error.code === "23505") {
        return { error: "এই বিষয়টি ইতিমধ্যেই এই জামাতে বরাদ্দ করা হয়েছে।" };
      }
      return { error: insertRes.error.message || "বিষয় বরাদ্দ করতে সমস্যা হয়েছে।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.user?.id || null,
      module: "settings",
      action: "CLASS_SUBJECT_ASSIGNED",
      entityType: "class_subject",
      entityId: insertRes.data?.id || `${classId}:${subjectId}`,
      entityLabel: insertRes.data?.subjects?.name || subjectId,
      summary: `জামাতে "${insertRes.data?.subjects?.name || subjectId}" বিষয় বরাদ্দ করা হয়েছে`,
      newValue: { class_id: classId, subject_id: subjectId },
    });

    revalidatePath(`/dashboard/classes/${classId}/subjects`);
    revalidatePath("/dashboard/classes");
    return { success: true, item: insertRes.data };
  } catch (err: any) {
    console.error("Exception in assignSubjectToClass:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function removeSubjectFromClass(classSubjectId: string, classId: string, subjectId?: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  // P2-Fix: function-scope — try-ব্লকের by-ID tenant guard-ও __authz.madrasaId ব্যবহার করবে
  const __authz = await writeGuard("classes");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const adminClient = await createAdminClient();

    // P2-Fix: cross-tenant guard — by-ID/by-class ডিলিটের আগে জামাতটিই নিজের মাদ্রাসার কিনা যাচাই
    const { data: clsRow, error: clsErr } = await adminClient
      .from("classes")
      .select("id, madrasa_id")
      .eq("id", classId)
      .eq("madrasa_id", __authz.madrasaId)
      .maybeSingle();
    if (clsErr || !clsRow) return { error: "জামাত খুঁজে পাওয়া যায়নি।" };

    const isUuid = Boolean(classSubjectId) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(classSubjectId);
    
    let error: any = null;
    let deletedCount = 0;

    if (isUuid) {
      const res = await adminClient
        .from("class_subjects")
        .delete()
        .eq("id", classSubjectId)
        .eq("class_id", classId)
        .eq("madrasa_id", __authz.madrasaId)
        .select("id");
      error = res.error;
      deletedCount = Array.isArray(res.data) ? res.data.length : 0;
    }

    // Fallback: if not UUID or no row deleted by ID, delete by class_id + subject_id
    if ((!isUuid || deletedCount === 0 || error) && subjectId) {
      const fallbackRes = await adminClient
        .from("class_subjects")
        .delete()
        .eq("class_id", classId)
        .eq("subject_id", subjectId)
        .eq("madrasa_id", __authz.madrasaId)
        .select("id");
      error = fallbackRes.error;
      deletedCount = Array.isArray(fallbackRes.data) ? fallbackRes.data.length : 0;
    }

    if (error) {
      console.error("Error removing class subject:", error);
      return { error: error.message || "বিষয় ডিলিট করতে সমস্যা হয়েছে।" };
    }
    if (deletedCount === 0) {
      return { error: "জামাতে নির্ধারিত বিষয়টি খুঁজে পাওয়া যায়নি।" };
    }

    if (__authz.madrasaId) {
      await logAuditEvent({
        madrasaId: __authz.madrasaId,
        actorId: __authz.user?.id || null,
        module: "settings",
        action: "CLASS_SUBJECT_REMOVED",
        entityType: "class_subject",
        entityId: classSubjectId,
        summary: `জামাত থেকে বিষয়টি সরানো হয়েছে (${classId})`,
        oldValue: { class_id: classId, subject_id: subjectId, id: classSubjectId },
      });
    }

    revalidatePath(`/dashboard/classes/${classId}/subjects`);
    revalidatePath("/dashboard/classes");
    return { success: true };
  } catch (err: any) {
    console.error("Exception in removeSubjectFromClass:", err);
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}
