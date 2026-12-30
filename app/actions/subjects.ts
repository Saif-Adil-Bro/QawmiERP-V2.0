"use server";

import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { logAuditEvent } from "@/lib/audit-log";
import { getMadrasaMetadata } from "@/lib/sessions";
import {
  applyActiveFilter,
  isSoftDeleteCoreTable,
  softDeleteRows,
} from "@/lib/soft-delete";

import {
  mergeAndDedupeSubjectCatalog,
  normalizeSubjectKey,
  type SubjectCatalogRow,
} from "@/lib/subject-catalog";

const SUBJECT_SELECT = "id, madrasa_id, name, code, description, created_at, updated_at";

export async function getSubjects() {
  try {
    const authz = await writeGuard("subjectsRead");
    if (!authz.allowed || !authz.madrasaId) return [];

    const madrasaId = authz.madrasaId;
    const adminClient = await createAdminClient();

    const [scopedRes, classesRes] = await Promise.all([
      adminClient
        .from("subjects")
        .select(SUBJECT_SELECT)
        .eq("madrasa_id", madrasaId)
        .order("name"),
      adminClient
        .from("classes")
        .select("id")
        .eq("madrasa_id", madrasaId),
    ]);

    const collectedRows: SubjectCatalogRow[] = [];
    const assignedSubjectIds = new Set<string>();

    if (!scopedRes.error && Array.isArray(scopedRes.data)) {
      collectedRows.push(...scopedRes.data);
    }

    const classIds = (classesRes.data || [])
      .map((c: any) => c?.id)
      .filter(Boolean);

    if (classIds.length > 0) {
      const [classSubRes, teacherSubRes, routineSubRes] = await Promise.all([
        adminClient
          .from("class_subjects")
          .select("subject_id")
          .eq("madrasa_id", madrasaId)
          .in("class_id", classIds),
        adminClient
          .from("teacher_subjects")
          .select("subject_id")
          .eq("madrasa_id", madrasaId),
        adminClient
          .from("routines")
          .select("subject_id")
          .eq("madrasa_id", madrasaId),
      ]);

      for (const linkList of [
        classSubRes.data || [],
        teacherSubRes.data || [],
        routineSubRes.data || [],
      ]) {
        for (const row of linkList) {
          if (row?.subject_id) {
            assignedSubjectIds.add(row.subject_id);
          }
        }
      }
    }

    return mergeAndDedupeSubjectCatalog(collectedRows, {
      madrasaId,
      assignedSubjectIds,
    });
  } catch (err) {
    console.error("Exception in getSubjects:", err);
    return [];
  }
}

export async function createSubject(prevState: any, formData: FormData) {
  const __authz = await writeGuard("subjects");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) {
      return { error: "কোনো মাদরাসা পাওয়া যায়নি।" };
    }

    const supabase = await createClient();
    const adminClient = await createAdminClient();

    const name = (formData.get("name") as string)?.trim();
    const code = (formData.get("code") as string)?.trim() || null;
    const description = (formData.get("description") as string)?.trim() || null;

    if (!name) {
      return { error: "বিষয়ের নাম আবশ্যক।" };
    }

    // Tenant-scoped duplicate name check
    const { data: existingSubjects, error: existingErr } = await adminClient
      .from("subjects")
      .select("id, name")
      .eq("madrasa_id", madrasaId);
    if (existingErr) {
      return { error: "বিদ্যমান বিষয় যাচাই করা যায়নি।" };
    }

    const targetKey = normalizeSubjectKey(name);
    const duplicate = (existingSubjects || []).find(
      (s: any) => normalizeSubjectKey(s.name) === targetKey,
    );
    if (duplicate) {
      return { error: `"${name}" বিষয়টি ইতিমধ্যেই তালিকায় রয়েছে (${duplicate.name})।` };
    }

    const { data: insertedUser, error: userError } = await supabase
      .from("subjects")
      .insert({
        madrasa_id: madrasaId,
        name,
        code,
        description,
      })
      .select("id")
      .maybeSingle();

    if (!userError && insertedUser) {
      await logAuditEvent({
        madrasaId,
        actorId: __authz.userId || null,
        module: "settings",
        action: "SUBJECT_CREATED",
        entityType: "subject",
        entityId: insertedUser.id,
        entityLabel: name,
        summary: `"${name}" বিষয়টি তৈরি করা হয়েছে`,
        newValue: { name, code, description },
      });
      revalidatePath("/dashboard/subjects");
      return { success: true, id: insertedUser.id };
    }

    const { data: insertedAdmin, error: adminError } = await adminClient
      .from("subjects")
      .insert({
        madrasa_id: madrasaId,
        name,
        code,
        description,
      })
      .select("id")
      .maybeSingle();

    if (adminError || !insertedAdmin) {
      return { error: userError?.message || adminError?.message || "বিষয় তৈরি করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || null,
      module: "settings",
      action: "SUBJECT_CREATED",
      entityType: "subject",
      entityId: insertedAdmin.id,
      entityLabel: name,
      summary: `"${name}" বিষয়টি তৈরি করা হয়েছে`,
      newValue: { name, code, description },
    });

    revalidatePath("/dashboard/subjects");
    return { success: true, id: insertedAdmin.id };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

export async function getSubjectById(subjectId: string) {
  try {
    const authz = await writeGuard("subjectsRead");
    if (!authz.allowed || !authz.madrasaId) return null;

    const cleanId = String(subjectId || "").trim();
    if (!cleanId) return null;

    const adminClient = await createAdminClient();
    const { data, error } = await adminClient
      .from("subjects")
      .select(SUBJECT_SELECT)
      .eq("id", cleanId)
      .eq("madrasa_id", authz.madrasaId)
      .maybeSingle();

    if (error || !data) return null;
    return data;
  } catch (err) {
    console.error("Exception in getSubjectById:", err);
    return null;
  }
}

export async function updateSubject(subjectId: string, prevState: any, formData: FormData) {
  const __authz = await writeGuard("subjects");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) {
      return { error: "কোনো মাদরাসা পাওয়া যায়নি।" };
    }

    const cleanId = String(subjectId || "").trim();
    if (!cleanId) {
      return { error: "বৈধ বিষয় আইডি আবশ্যক।" };
    }

    const adminClient = await createAdminClient();

    const name = (formData.get("name") as string)?.trim();
    const code = (formData.get("code") as string)?.trim();
    const description = (formData.get("description") as string)?.trim();

    if (!name) {
      return { error: "বিষয়ের নাম আবশ্যক।" };
    }

    const { data: existingSubjects, error: existingErr } = await adminClient
      .from("subjects")
      .select("id, name")
      .eq("madrasa_id", madrasaId);
    if (existingErr) {
      return { error: "বিদ্যমান বিষয় যাচাই করা যায়নি।" };
    }

    const currentRow = (existingSubjects || []).find((s: any) => s.id === cleanId);
    if (!currentRow) {
      return { error: "বিষয়টি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
    }

    const targetKey = normalizeSubjectKey(name);
    const duplicate = (existingSubjects || []).find(
      (s: any) => s.id !== cleanId && normalizeSubjectKey(s.name) === targetKey,
    );
    if (duplicate) {
      return { error: `"${name}" বিষয়টি ইতিমধ্যেই তালিকায় রয়েছে (${duplicate.name})।` };
    }

    const updatePayload = {
      name,
      code: code || null,
      description: description || null,
      updated_at: new Date().toISOString(),
    };

    const { data: updatedRows, error: adminError } = await adminClient
      .from("subjects")
      .update(updatePayload)
      .eq("id", cleanId)
      .eq("madrasa_id", madrasaId)
      .select("id");

    if (adminError) {
      return { error: adminError.message || "বিষয় আপডেট করা যায়নি।" };
    }
    if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
      return { error: "বিষয়টি এই প্রতিষ্ঠানে পাওয়া যায়নি বা আপডেট করা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || null,
      module: "settings",
      action: "SUBJECT_UPDATED",
      entityType: "subject",
      entityId: cleanId,
      entityLabel: name,
      summary: `"${name}" বিষয়টি আপডেট করা হয়েছে`,
      newValue: updatePayload,
    });

    revalidatePath("/dashboard/subjects");
    revalidatePath("/dashboard/classes");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}

async function safeCountBySubject(
  adminClient: any,
  table: string,
  subjectId: string,
  madrasaId: string,
  includeMadrasaFilter = true,
): Promise<number> {
  try {
    let q = adminClient
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("subject_id", subjectId);
    if (includeMadrasaFilter) {
      q = q.eq("madrasa_id", madrasaId);
    }
    if (isSoftDeleteCoreTable(table)) {
      q = applyActiveFilter(q);
    }
    const { count, error } = await q;
    if (error) {
      // Table or column may not exist on older DBs; fail-soft only for missing relation/column
      const code = String(error.code || "");
      const msg = String(error.message || "");
      if (code === "42P01" || code === "42703" || /does not exist|schema cache/i.test(msg)) {
        return 0;
      }
      return -1;
    }
    return Number(count || 0);
  } catch {
    return 0;
  }
}

export async function deleteSubject(subjectId: string, stepUpToken?: string) {
  const __authz = await writeGuard("subjectsAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "subject.delete",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId;
    if (!madrasaId) {
      return { error: "কোনো মাদরাসা পাওয়া যায়নি।" };
    }

    const cleanId = String(subjectId || "").trim();
    if (!cleanId) {
      return { error: "বৈধ বিষয় আইডি আবশ্যক।" };
    }

    const adminClient = await createAdminClient();

    // Verify subject belongs to current tenant
    const { data: existing, error: lookupErr } = await adminClient
      .from("subjects")
      .select("id, name")
      .eq("id", cleanId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (lookupErr) {
      return { error: "বিষয় যাচাই করা যায়নি।" };
    }
    if (!existing) {
      return { error: "বিষয়টি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
    }

    // Linked-record delete safety check
    const [
      classSubCount,
      teacherSubCount,
      routineCount,
      examRoutineCount,
      questionCount,
      examPaperCount,
      meta,
    ] = await Promise.all([
      safeCountBySubject(adminClient, "class_subjects", cleanId, madrasaId, true),
      safeCountBySubject(adminClient, "teacher_subjects", cleanId, madrasaId, true),
      safeCountBySubject(adminClient, "routines", cleanId, madrasaId, true),
      safeCountBySubject(adminClient, "exam_routines", cleanId, madrasaId, true),
      safeCountBySubject(adminClient, "question_bank", cleanId, madrasaId, true),
      safeCountBySubject(adminClient, "exam_papers", cleanId, madrasaId, true),
      getMadrasaMetadata(madrasaId, false).catch(() => ({} as any)),
    ]);

    if (
      [classSubCount, teacherSubCount, routineCount, examRoutineCount, questionCount, examPaperCount].some(
        (c) => c < 0,
      )
    ) {
      return { error: "সংযুক্ত রেকর্ড যাচাই করা যায়নি। নিরাপত্তা স্বার্থে বিষয় মোছা স্থগিত করা হয়েছে।" };
    }

    const syllabusCount = Array.isArray((meta as any)?.syllabuses)
      ? (meta as any).syllabuses.filter((s: any) => s?.subject_id === cleanId).length
      : 0;

    const blockers: string[] = [];
    if (classSubCount > 0) blockers.push(`জামাত-বিষয় (${classSubCount})`);
    if (teacherSubCount > 0) blockers.push(`শিক্ষক বরাদ্দ (${teacherSubCount})`);
    if (routineCount > 0) blockers.push(`ক্লাস রুটিন (${routineCount})`);
    if (examRoutineCount > 0) blockers.push(`পরীক্ষার রুটিন (${examRoutineCount})`);
    if (questionCount > 0) blockers.push(`প্রশ্নব্যাংক (${questionCount})`);
    if (examPaperCount > 0) blockers.push(`প্রশ্নপত্র (${examPaperCount})`);
    if (syllabusCount > 0) blockers.push(`সিলেবাস (${syllabusCount})`);

    if (blockers.length > 0) {
      return {
        error: `"${existing.name}" বিষয়টি মুছে ফেলা যাবে না কারণ এর সাথে সংযুক্ত তথ্য রয়েছে: ${blockers.join(", ")}। আগে সংযুক্ত রেকর্ডগুলো সরান।`,
      };
    }

    const { data: deletedRows, error: adminError } = await softDeleteRows(
      adminClient,
      "subjects",
      (q) => q.eq("id", cleanId).eq("madrasa_id", madrasaId),
      { select: "id" },
    );

    if (adminError) {
      return { error: adminError.message || "বিষয় মুছে ফেলা যায়নি।" };
    }
    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      return { error: "বিষয়টি এই প্রতিষ্ঠানে পাওয়া যায়নি বা মুছে ফেলা যায়নি।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: __authz.userId || null,
      module: "settings",
      action: "SUBJECT_DELETED",
      entityType: "subject",
      entityId: cleanId,
      entityLabel: existing.name,
      summary: `"${existing.name}" বিষয় মুছে ফেলা হয়েছে (${cleanId})`,
      severity: "CRITICAL",
    });

    revalidatePath("/dashboard/subjects");
    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সার্ভার এরর হয়েছে।" };
  }
}
