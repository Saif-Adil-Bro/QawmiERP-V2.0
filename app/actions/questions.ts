"use server";

import { writeGuard } from "@/lib/action-authorization";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { generateAiQuestionDrafts } from "@/lib/ai/provider-server";
import {
  aiQuestionBuilderRequestSchema,
  type AiQuestionBuilderRequest,
  type AiQuestionDraftItem,
} from "@/lib/ai/question-builder";

const QUESTION_SELECT_WITH_SAMPLE_COLS =
  "id, madrasa_id, class_id, subject_id, question_type, question_text, options, marks, chapter, difficulty, is_sample, created_at";
const QUESTION_SELECT_COLS =
  "id, madrasa_id, class_id, subject_id, question_type, question_text, options, marks, chapter, difficulty, created_at";
const QUESTION_SELECT_FALLBACK_COLS =
  "id, madrasa_id, class_id, subject_id, question_type, question_text, options, marks, created_at";
const EXAM_PAPER_SELECT_COLS =
  "id, madrasa_id, exam_id, class_id, subject_id, title, total_marks, exam_time, exam_name, questions, academic_year, is_archived, created_at, updated_at";

function isSampleQuestionRow(q: any): boolean {
  return Boolean(q && (q.is_sample === true || q.options?.is_sample === true));
}

async function verifyTenantRefs(
  supabase: any,
  madrasaId: string,
  refs: { class_id?: string; subject_id?: string; exam_id?: string }
): Promise<string | null> {
  if (refs.class_id) {
    const { data } = await supabase
      .from("classes")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("id", refs.class_id)
      .maybeSingle();
    if (!data) return "নির্বাচিত জামাতটি আপনার মাদরাসায় পাওয়া যায়নি।";
  }
  if (refs.subject_id) {
    const { data } = await supabase
      .from("subjects")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("id", refs.subject_id)
      .maybeSingle();
    if (!data) return "নির্বাচিত বিষয়টি আপনার মাদরাসায় পাওয়া যায়নি।";
  }
  if (refs.exam_id) {
    const { data } = await supabase
      .from("exams")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("id", refs.exam_id)
      .maybeSingle();
    if (!data) return "নির্বাচিত পরীক্ষাটি আপনার মাদরাসায় পাওয়া যায়নি।";
  }
  return null;
}

export async function getQuestions(
  classId?: string,
  subjectId?: string,
  chapter?: string,
  difficulty?: string
) {
  const authz = await writeGuard("questionsRead");
  if (!authz.allowed || !authz.madrasaId) return [];

  const supabase = await createClient();
  const buildQuery = (cols: string) => {
    let q = supabase
      .from("question_bank")
      .select(`${cols}, class:classes(name), subject:subjects(name)`)
      .eq("madrasa_id", authz.madrasaId);
    if (classId) q = q.eq("class_id", classId);
    if (subjectId) q = q.eq("subject_id", subjectId);
    return q.order("created_at", { ascending: false });
  };

  let { data, error } = await buildQuery(QUESTION_SELECT_WITH_SAMPLE_COLS);
  if (error) {
    const retry1 = await buildQuery(QUESTION_SELECT_COLS);
    data = retry1.data;
    error = retry1.error;
  }
  if (error) {
    const retry2 = await buildQuery(QUESTION_SELECT_FALLBACK_COLS);
    data = retry2.data;
    error = retry2.error;
  }
  if (error) {
    console.error("Error fetching questions:", error);
    return [];
  }

  let result = (data || []).map((q: any) => ({
    ...q,
    chapter: q.chapter || q.options?.chapter || "",
    difficulty: q.difficulty || q.options?.difficulty || "medium",
    is_sample: isSampleQuestionRow(q),
  }));

  if (chapter && chapter.trim() !== "") {
    result = result.filter(
      (q: any) => q.chapter && q.chapter.toLowerCase().includes(chapter.trim().toLowerCase())
    );
  }

  if (difficulty && difficulty.trim() !== "") {
    result = result.filter((q: any) => q.difficulty === difficulty.trim());
  }

  return result;
}

export async function saveQuestion(data: {
  class_id: string;
  subject_id: string;
  question_type: string;
  question_text: string;
  options?: any;
  marks: number;
  chapter?: string;
  difficulty?: "easy" | "medium" | "hard" | string;
}) {
  const __authz = await writeGuard("questions");
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const classId = String(data.class_id || "").trim();
  const subjectId = String(data.subject_id || "").trim();
  const questionText = String(data.question_text || "").trim();
  const marks = Number(data.marks);

  if (!classId || !subjectId || !questionText) {
    return { error: "জামাত, বিষয় ও প্রশ্নের বিবরণ আবশ্যক।" };
  }
  if (!Number.isFinite(marks) || marks <= 0 || marks > 500) {
    return { error: "প্রশ্নের নম্বর সঠিক নয়।" };
  }

  const supabase = await createClient();
  const refErr = await verifyTenantRefs(supabase, madrasaId, {
    class_id: classId,
    subject_id: subjectId,
  });
  if (refErr) return { error: refErr };

  const chapterVal = String(data.chapter || data.options?.chapter || "").trim();
  const difficultyVal = String(data.difficulty || data.options?.difficulty || "medium").trim();

  const optionsPayload = {
    ...(data.options && typeof data.options === "object" ? data.options : {}),
    chapter: chapterVal,
    difficulty: difficultyVal,
  };

  const { error } = await supabase.from("question_bank").insert({
    class_id: classId,
    subject_id: subjectId,
    question_type: String(data.question_type || "Broad").trim(),
    question_text: questionText,
    marks,
    chapter: chapterVal,
    difficulty: difficultyVal,
    options: optionsPayload,
    madrasa_id: madrasaId,
  });

  if (error) {
    const retry = await supabase.from("question_bank").insert({
      class_id: classId,
      subject_id: subjectId,
      question_type: String(data.question_type || "Broad").trim(),
      question_text: questionText,
      marks,
      options: optionsPayload,
      madrasa_id: madrasaId,
    });
    if (retry.error) {
      console.error("Error saving question:", retry.error);
      return { error: retry.error.message };
    }
  }

  revalidatePath(`/dashboard/exams/question-bank`);
  return { success: true };
}

export async function updateQuestion(
  id: string,
  data: {
    class_id: string;
    subject_id: string;
    question_type: string;
    question_text: string;
    options?: any;
    marks: number;
    chapter?: string;
    difficulty?: "easy" | "medium" | "hard" | string;
  }
) {
  const __authz = await writeGuard("questions");
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const questionId = String(id || "").trim();
  const classId = String(data.class_id || "").trim();
  const subjectId = String(data.subject_id || "").trim();
  const questionText = String(data.question_text || "").trim();
  const marks = Number(data.marks);

  if (!questionId || !classId || !subjectId || !questionText) {
    return { error: "প্রশ্ন আইডি, জামাত, বিষয় ও প্রশ্নের বিবরণ আবশ্যক।" };
  }
  if (!Number.isFinite(marks) || marks <= 0 || marks > 500) {
    return { error: "প্রশ্নের নম্বর সঠিক নয়।" };
  }

  const supabase = await createClient();
  const refErr = await verifyTenantRefs(supabase, madrasaId, {
    class_id: classId,
    subject_id: subjectId,
  });
  if (refErr) return { error: refErr };

  const chapterVal = String(data.chapter || data.options?.chapter || "").trim();
  const difficultyVal = String(data.difficulty || data.options?.difficulty || "medium").trim();

  const optionsPayload = {
    ...(data.options && typeof data.options === "object" ? data.options : {}),
    chapter: chapterVal,
    difficulty: difficultyVal,
  };

  let { data: updated, error } = await supabase
    .from("question_bank")
    .update({
      class_id: classId,
      subject_id: subjectId,
      question_type: String(data.question_type || "Broad").trim(),
      question_text: questionText,
      marks,
      chapter: chapterVal,
      difficulty: difficultyVal,
      options: optionsPayload,
    })
    .eq("id", questionId)
    .eq("madrasa_id", madrasaId)
    .select("id")
    .maybeSingle();

  if (error) {
    const retry = await supabase
      .from("question_bank")
      .update({
        class_id: classId,
        subject_id: subjectId,
        question_type: String(data.question_type || "Broad").trim(),
        question_text: questionText,
        marks,
        options: optionsPayload,
      })
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .select("id")
      .maybeSingle();

    if (retry.error) {
      console.error("Error updating question:", retry.error);
      return { error: retry.error.message };
    }
    updated = retry.data;
  }

  if (!updated) {
    return { error: "প্রশ্নটি পাওয়া যায়নি বা আপডেট করা যায়নি।" };
  }

  revalidatePath(`/dashboard/exams/question-bank`);
  return { success: true };
}

export async function bulkSaveQuestions(
  questionsList: Array<{
    class_id: string;
    subject_id: string;
    question_type: string;
    question_text: string;
    marks: number;
    chapter?: string;
    difficulty?: "easy" | "medium" | "hard" | string;
    options?: any;
  }>
) {
  const __authz = await writeGuard("questions");
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  if (!Array.isArray(questionsList) || questionsList.length === 0) {
    return { error: "কোনো প্রশ্ন প্রদান করা হয়নি।" };
  }
  if (questionsList.length > 200) {
    return { error: "একবারে সর্বোচ্চ ২০০টি প্রশ্ন সংরক্ষণ করা যাবে।" };
  }

  const supabase = await createClient();
  const uniqueClassIds = Array.from(new Set(questionsList.map((q) => String(q.class_id || "").trim()).filter(Boolean)));
  const uniqueSubjectIds = Array.from(new Set(questionsList.map((q) => String(q.subject_id || "").trim()).filter(Boolean)));

  const [{ data: validClasses }, { data: validSubjects }] = await Promise.all([
    supabase.from("classes").select("id").eq("madrasa_id", madrasaId).in("id", uniqueClassIds),
    supabase.from("subjects").select("id").eq("madrasa_id", madrasaId).in("id", uniqueSubjectIds),
  ]);
  const classSet = new Set((validClasses || []).map((c: any) => String(c.id)));
  const subjectSet = new Set((validSubjects || []).map((s: any) => String(s.id)));

  for (const q of questionsList) {
    const cid = String(q.class_id || "").trim();
    const sid = String(q.subject_id || "").trim();
    if (!cid || !classSet.has(cid) || !sid || !subjectSet.has(sid)) {
      return { error: "তালিকায় আপনার মাদরাসার বাইরের জামাত বা বিষয় রয়েছে।" };
    }
    if (!String(q.question_text || "").trim()) {
      return { error: "প্রতিটি প্রশ্নের বিবরণ আবশ্যক।" };
    }
  }

  const rows = questionsList.map((q) => {
    const chapterVal = String(q.chapter || q.options?.chapter || "").trim();
    const difficultyVal = String(q.difficulty || q.options?.difficulty || "medium").trim();
    const opts = {
      ...(q.options && typeof q.options === "object" ? q.options : {}),
      chapter: chapterVal,
      difficulty: difficultyVal,
    };
    return {
      class_id: String(q.class_id).trim(),
      subject_id: String(q.subject_id).trim(),
      question_type: String(q.question_type || "Broad").trim(),
      question_text: String(q.question_text).trim(),
      marks: Math.max(1, Number(q.marks) || 10),
      chapter: chapterVal,
      difficulty: difficultyVal,
      options: opts,
      madrasa_id: madrasaId,
    };
  });

  const { data: inserted, error } = await supabase
    .from("question_bank")
    .insert(rows)
    .select(QUESTION_SELECT_COLS);

  if (error) {
    const fallbackRows = rows.map((r) => ({
      class_id: r.class_id,
      subject_id: r.subject_id,
      question_type: r.question_type,
      question_text: r.question_text,
      marks: r.marks,
      options: r.options,
      madrasa_id: r.madrasa_id,
    }));
    const retry = await supabase
      .from("question_bank")
      .insert(fallbackRows)
      .select(QUESTION_SELECT_FALLBACK_COLS);
    if (retry.error) {
      console.error("Bulk save error:", retry.error);
      return { error: retry.error.message };
    }
    revalidatePath(`/dashboard/exams/question-bank`);
    return { success: true, count: retry.data?.length || fallbackRows.length, questions: retry.data };
  }

  revalidatePath(`/dashboard/exams/question-bank`);
  return { success: true, count: inserted?.length || rows.length, questions: inserted };
}

export async function deleteQuestion(id: string, stepUpToken?: string) {
  const __authz = await writeGuard("questionsAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "question.delete",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const questionId = String(id || "").trim();
  if (!questionId) return { error: "প্রশ্ন আইডি পাওয়া যায়নি।" };

  const supabase = await createClient();
  const { data: deleted, error } = await supabase
    .from("question_bank")
    .delete()
    .eq("id", questionId)
    .eq("madrasa_id", __authz.madrasaId)
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Error deleting question:", error);
    return { error: error.message };
  }
  if (!deleted) {
    return { error: "প্রশ্নটি পাওয়া যায়নি বা মুছে ফেলা যায়নি।" };
  }

  revalidatePath(`/dashboard/exams/question-bank`);
  return { success: true };
}

export async function getExamPaper(examId: string, classId: string, subjectId: string) {
  const authz = await writeGuard("questionsRead");
  if (!authz.allowed || !authz.madrasaId) return null;

  const madrasaId = authz.madrasaId;
  const supabase = await createClient();

  try {
    const { data, error } = await supabase
      .from("exam_papers")
      .select(EXAM_PAPER_SELECT_COLS)
      .eq("madrasa_id", madrasaId)
      .eq("exam_id", examId)
      .eq("class_id", classId)
      .eq("subject_id", subjectId)
      .maybeSingle();

    if (!error && data) {
      return data;
    }
  } catch (dbErr) {
    console.warn("DB query for exam paper failed, checking metadata fallback:", dbErr);
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const papersDict = meta.exam_papers_data || {};
    const key = `${examId}_${classId}_${subjectId}`;
    if (papersDict[key]) {
      return papersDict[key];
    }
  } catch (metaErr) {
    console.error("Error retrieving exam paper from metadata:", metaErr);
  }

  return null;
}

export async function saveExamPaper(data: {
  exam_id: string;
  class_id: string;
  subject_id: string;
  title: string;
  total_marks: number;
  exam_time?: string;
  exam_name?: string;
  questions: any;
}) {
  const __authz = await writeGuard("questions");
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const examId = String(data.exam_id || "").trim();
  const classId = String(data.class_id || "").trim();
  const subjectId = String(data.subject_id || "").trim();
  const title = String(data.title || "").trim();
  const totalMarks = Number(data.total_marks);

  if (!examId || !classId || !subjectId || !title) {
    return { error: "পরীক্ষা, জামাত, বিষয় ও প্রশ্নপত্রের শিরোনাম আবশ্যক।" };
  }
  if (!Number.isFinite(totalMarks) || totalMarks <= 0 || totalMarks > 1000) {
    return { error: "পূর্ণমান সঠিক নয়।" };
  }

  const supabase = await createClient();
  const refErr = await verifyTenantRefs(supabase, madrasaId, {
    exam_id: examId,
    class_id: classId,
    subject_id: subjectId,
  });
  if (refErr) return { error: refErr };

  let savedDb = false;
  let dbError: string | null = null;

  const paperKey = `${examId}_${classId}_${subjectId}`;
  const nowIso = new Date().toISOString();
  const paperObj = {
    id: `paper-${examId}-${classId}-${subjectId}`,
    exam_id: examId,
    class_id: classId,
    subject_id: subjectId,
    title,
    total_marks: totalMarks,
    exam_time: data.exam_time || "",
    exam_name: data.exam_name || "",
    questions: data.questions,
    madrasa_id: madrasaId,
    updated_at: nowIso,
    created_at: nowIso,
  };

  try {
    const existing = await getExamPaper(examId, classId, subjectId);

    if (existing && existing.id && !String(existing.id).startsWith("paper-")) {
      const { data: updatedRow, error } = await supabase
        .from("exam_papers")
        .update({
          title,
          total_marks: totalMarks,
          exam_time: data.exam_time || "",
          exam_name: data.exam_name || "",
          questions: data.questions,
          updated_at: nowIso,
        })
        .eq("id", existing.id)
        .eq("madrasa_id", madrasaId)
        .select("id")
        .maybeSingle();
      if (!error && updatedRow) {
        savedDb = true;
      } else {
        dbError = error?.message || "প্রশ্নপত্র আপডেট করা যায়নি।";
      }
    } else {
      const { data: insertedRow, error } = await supabase
        .from("exam_papers")
        .insert({
          exam_id: examId,
          class_id: classId,
          subject_id: subjectId,
          title,
          total_marks: totalMarks,
          exam_time: data.exam_time || "",
          exam_name: data.exam_name || "",
          questions: data.questions,
          madrasa_id: madrasaId,
        })
        .select("id")
        .maybeSingle();
      if (!error && insertedRow) {
        savedDb = true;
      } else {
        dbError = error?.message || "প্রশ্নপত্র সংরক্ষণ করা যায়নি।";
      }
    }
  } catch (err: any) {
    dbError = err?.message || "প্রশ্নপত্র সংরক্ষণে ত্রুটি ঘটেছে।";
  }

  let savedMeta = false;
  try {
    const meta = await getMadrasaMetadata(madrasaId);
    meta.exam_papers_data = meta.exam_papers_data || {};
    meta.exam_papers_data[paperKey] = paperObj;
    savedMeta = Boolean(await saveMadrasaMetadata(madrasaId, meta));
  } catch (metaErr) {
    console.error("Error persisting exam paper in madrasa metadata:", metaErr);
  }

  if (!savedDb && !savedMeta) {
    return { error: dbError || "প্রশ্নপত্র সংরক্ষণ করা যায়নি।" };
  }

  revalidatePath(`/dashboard/exams/${examId}/paper`);
  revalidatePath(`/dashboard/exams/archives`);
  return { success: true };
}

export async function getArchivedExamPapers(filters?: {
  year?: string;
  examId?: string;
  classId?: string;
  subjectId?: string;
  search?: string;
}) {
  const authz = await writeGuard("questionsRead");
  if (!authz.allowed || !authz.madrasaId) return [];

  const madrasaId = authz.madrasaId;
  const supabase = await createClient();

  let dbPapers: any[] = [];
  try {
    let query = supabase
      .from("exam_papers")
      .select(`
        ${EXAM_PAPER_SELECT_COLS},
        exam:exams(id, title, year, start_date, status),
        class:classes(id, name),
        subject:subjects(id, name, code)
      `)
      .eq("madrasa_id", madrasaId)
      .order("created_at", { ascending: false });

    if (filters?.examId) query = query.eq("exam_id", filters.examId);
    if (filters?.classId) query = query.eq("class_id", filters.classId);
    if (filters?.subjectId) query = query.eq("subject_id", filters.subjectId);

    const { data, error } = await query;
    if (!error && data) {
      dbPapers = data;
    }
  } catch (err) {
    console.warn("DB fetch for archived exam papers failed, merging with metadata:", err);
  }

  let metaPapers: any[] = [];
  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const papersDict = meta.exam_papers_data || {};
    metaPapers = Object.values(papersDict).filter((p: any) => {
      if (!p || typeof p !== "object") return false;
      if (filters?.examId && p.exam_id !== filters.examId) return false;
      if (filters?.classId && p.class_id !== filters.classId) return false;
      if (filters?.subjectId && p.subject_id !== filters.subjectId) return false;
      return true;
    });
  } catch (metaErr) {
    console.error("Error reading archived papers from metadata:", metaErr);
  }

  const papersMap = new Map<string, any>();
  metaPapers.forEach((p) => {
    const key = `${p.exam_id}_${p.class_id}_${p.subject_id}`;
    papersMap.set(key, p);
  });
  dbPapers.forEach((p) => {
    const key = `${p.exam_id}_${p.class_id}_${p.subject_id}`;
    papersMap.set(key, p);
  });

  const combinedPapers = Array.from(papersMap.values());

  let result = combinedPapers.map((paper: any) => {
    const qData = paper.questions || {};
    let totalQuestionsCount = 0;
    let sectionsCount = 0;
    const questionTypesBreakdown: Record<string, number> = {};
    const sectionNames: string[] = [];

    if (qData.is_sectioned && Array.isArray(qData.sections)) {
      sectionsCount = qData.sections.length;
      qData.sections.forEach((sec: any) => {
        sectionNames.push(sec.name || "");
        (sec.questions || []).forEach((q: any) => {
          totalQuestionsCount++;
          const type = q.question_type || "Broad";
          questionTypesBreakdown[type] = (questionTypesBreakdown[type] || 0) + 1;
        });
      });
    } else if (Array.isArray(qData)) {
      totalQuestionsCount = qData.length;
      qData.forEach((q: any) => {
        const type = q.question_type || "Broad";
        questionTypesBreakdown[type] = (questionTypesBreakdown[type] || 0) + 1;
      });
    } else if (Array.isArray(qData.questions)) {
      totalQuestionsCount = qData.questions.length;
      qData.questions.forEach((q: any) => {
        const type = q.question_type || "Broad";
        questionTypesBreakdown[type] = (questionTypesBreakdown[type] || 0) + 1;
      });
    }

    const academicYear =
      paper.academic_year ||
      paper.exam?.year ||
      (paper.created_at ? new Date(paper.created_at).getFullYear().toString() : "");

    return {
      ...paper,
      academic_year: academicYear,
      total_questions_count: totalQuestionsCount,
      sections_count: sectionsCount,
      section_names: sectionNames,
      question_types_breakdown: questionTypesBreakdown,
    };
  });

  if (filters?.year && filters.year.trim() !== "") {
    result = result.filter(
      (p) => p.academic_year === filters.year || p.exam?.year === filters.year
    );
  }

  if (filters?.search && filters.search.trim() !== "") {
    const searchLower = filters.search.toLowerCase().trim();
    result = result.filter((p) => {
      return (
        (p.title && p.title.toLowerCase().includes(searchLower)) ||
        (p.exam_name && p.exam_name.toLowerCase().includes(searchLower)) ||
        (p.exam?.title && p.exam.title.toLowerCase().includes(searchLower)) ||
        (p.class?.name && p.class.name.toLowerCase().includes(searchLower)) ||
        (p.subject?.name && p.subject.name.toLowerCase().includes(searchLower)) ||
        (p.academic_year && p.academic_year.includes(searchLower))
      );
    });
  }

  return result;
}

export async function cloneExamPaper(params: {
  sourcePaperId: string;
  targetExamId: string;
  targetClassId?: string;
  targetSubjectId?: string;
  newTitle?: string;
  newExamName?: string;
  newExamTime?: string;
  totalMarks?: number;
  syncToQuestionBank?: boolean;
  selectedQuestionIds?: string[];
}) {
  const __authz = await writeGuard("questions");
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const supabase = await createClient();

  // 1. Fetch source paper strictly within tenant
  const { data: sourcePaper, error: fetchErr } = await supabase
    .from("exam_papers")
    .select(`${EXAM_PAPER_SELECT_COLS}, exam:exams(title, year)`)
    .eq("id", params.sourcePaperId)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();

  if (fetchErr || !sourcePaper) {
    return { error: "সোর্স প্রশ্নপত্রটি খুঁজে পাওয়া যায়নি।" };
  }

  // 2. Fetch target exam strictly within tenant
  const { data: targetExam } = await supabase
    .from("exams")
    .select("id, title, year")
    .eq("id", params.targetExamId)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();
  if (!targetExam) {
    return { error: "নির্বাচিত টার্গেট পরীক্ষাটি পাওয়া যায়নি।" };
  }

  const finalClassId = params.targetClassId || sourcePaper.class_id;
  const finalSubjectId = params.targetSubjectId || sourcePaper.subject_id;
  const refErr = await verifyTenantRefs(supabase, madrasaId, {
    class_id: finalClassId,
    subject_id: finalSubjectId,
  });
  if (refErr) return { error: refErr };

  const finalTitle =
    params.newTitle || `${targetExam.title || "পরীক্ষা"} - ${targetExam.year || ""}`;
  const finalExamName = params.newExamName || targetExam.title || sourcePaper.exam_name || "";
  const finalExamTime = params.newExamTime || sourcePaper.exam_time || "২ ঘণ্টা ৩০ মিনিট";
  const finalTotalMarks = params.totalMarks || sourcePaper.total_marks || 100;

  const rawQuestions = sourcePaper.questions;
  let clonedQuestions: any = rawQuestions;

  if (rawQuestions && typeof rawQuestions === "object") {
    if (rawQuestions.is_sectioned && Array.isArray(rawQuestions.sections)) {
      clonedQuestions = {
        ...rawQuestions,
        sections: rawQuestions.sections.map((sec: any, sIdx: number) => {
          let questionsInSec = sec.questions || [];
          if (params.selectedQuestionIds && params.selectedQuestionIds.length > 0) {
            questionsInSec = questionsInSec.filter((q: any) =>
              params.selectedQuestionIds!.includes(String(q.id))
            );
          }
          return {
            ...sec,
            id: `cloned-sec-${Date.now()}-${sIdx}`,
            questions: questionsInSec.map((q: any, qIdx: number) => ({
              ...q,
              id: `cloned-q-${Date.now()}-${sIdx}-${qIdx}`,
              class_id: finalClassId,
              subject_id: finalSubjectId,
            })),
          };
        }),
      };
    } else if (Array.isArray(rawQuestions)) {
      let qList = rawQuestions;
      if (params.selectedQuestionIds && params.selectedQuestionIds.length > 0) {
        qList = qList.filter((q: any) => params.selectedQuestionIds!.includes(String(q.id)));
      }
      clonedQuestions = qList.map((q: any, qIdx: number) => ({
        ...q,
        id: `cloned-q-${Date.now()}-${qIdx}`,
        class_id: finalClassId,
        subject_id: finalSubjectId,
      }));
    }
  }

  const existingTarget = await getExamPaper(params.targetExamId, finalClassId, finalSubjectId);

  let targetPaperId: string;
  if (existingTarget && existingTarget.id && !String(existingTarget.id).startsWith("paper-")) {
    const { data: updated, error: updateErr } = await supabase
      .from("exam_papers")
      .update({
        title: finalTitle,
        total_marks: finalTotalMarks,
        exam_time: finalExamTime,
        exam_name: finalExamName,
        questions: clonedQuestions,
        academic_year: targetExam.year || "",
        updated_at: new Date().toISOString(),
      })
      .eq("id", existingTarget.id)
      .eq("madrasa_id", madrasaId)
      .select("id")
      .maybeSingle();

    if (updateErr || !updated) {
      return { error: updateErr?.message || "প্রশ্নপত্র আপডেট করা যায়নি।" };
    }
    targetPaperId = existingTarget.id;
  } else {
    const { data: inserted, error: insertErr } = await supabase
      .from("exam_papers")
      .insert({
        exam_id: params.targetExamId,
        class_id: finalClassId,
        subject_id: finalSubjectId,
        title: finalTitle,
        total_marks: finalTotalMarks,
        exam_time: finalExamTime,
        exam_name: finalExamName,
        questions: clonedQuestions,
        academic_year: targetExam.year || "",
        madrasa_id: madrasaId,
      })
      .select("id")
      .maybeSingle();

    if (insertErr || !inserted) {
      return { error: insertErr?.message || "প্রশ্নপত্র ক্লোন করা যায়নি।" };
    }
    targetPaperId = inserted.id;
  }

  if (params.syncToQuestionBank) {
    const questionsToSync: any[] = [];
    if (clonedQuestions?.is_sectioned && Array.isArray(clonedQuestions?.sections)) {
      clonedQuestions.sections.forEach((sec: any) => {
        (sec.questions || []).forEach((q: any) => questionsToSync.push(q));
      });
    } else if (Array.isArray(clonedQuestions)) {
      clonedQuestions.forEach((q: any) => questionsToSync.push(q));
    }

    if (questionsToSync.length > 0) {
      const bankRows = questionsToSync.map((q: any) => ({
        class_id: finalClassId,
        subject_id: finalSubjectId,
        question_type: q.question_type || "Broad",
        question_text: q.question_text,
        marks: Number(q.marks) || 10,
        chapter: q.chapter || q.options?.chapter || "",
        difficulty: q.difficulty || q.options?.difficulty || "medium",
        options: q.options || {},
        madrasa_id: madrasaId,
      }));
      await supabase.from("question_bank").insert(bankRows);
    }
  }

  revalidatePath(`/dashboard/exams/${params.targetExamId}/paper`);
  revalidatePath(`/dashboard/exams/archives`);
  revalidatePath(`/dashboard/exams/question-bank`);

  return {
    success: true,
    paperId: targetPaperId,
    targetExamId: params.targetExamId,
    classId: finalClassId,
    subjectId: finalSubjectId,
  };
}

export async function deleteExamPaper(
  paperId: string,
  stepUpToken?: string
): Promise<{ success?: boolean; error?: string }> {
  const __authz = await writeGuard("questionsAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "exam_paper.delete",
    stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const cleanPaperId = String(paperId || "").trim();
  if (!cleanPaperId) return { error: "প্রশ্নপত্র আইডি পাওয়া যায়নি।" };

  const supabase = await createClient();
  let deletedFromDb = false;
  let dbErrMsg: string | null = null;

  try {
    const { data: deleted, error } = await supabase
      .from("exam_papers")
      .delete()
      .eq("id", cleanPaperId)
      .eq("madrasa_id", madrasaId)
      .select("id")
      .maybeSingle();
    if (error) {
      dbErrMsg = error.message;
    } else if (deleted) {
      deletedFromDb = true;
    }
  } catch (err: any) {
    dbErrMsg = err?.message || "প্রশ্নপত্র মুছে ফেলা ব্যর্থ হয়েছে।";
  }

  let deletedFromMeta = false;
  try {
    const meta = await getMadrasaMetadata(madrasaId);
    if (meta.exam_papers_data) {
      const matchedKeys = Object.entries(meta.exam_papers_data as Record<string, any>)
        .filter(([key, p]) => p?.id === cleanPaperId || key === cleanPaperId)
        .map(([key]) => key);
      if (matchedKeys.length > 0) {
        for (const k of matchedKeys) {
          delete meta.exam_papers_data[k];
        }
        const saved = await saveMadrasaMetadata(madrasaId, meta);
        if (!saved) {
          return { error: "প্রশ্নপত্র মোছা সংরক্ষণ করা যায়নি।" };
        }
        deletedFromMeta = true;
      }
    }
  } catch (metaErr) {
    console.error("Error deleting paper from metadata:", metaErr);
  }

  if (!deletedFromDb && !deletedFromMeta) {
    return { error: dbErrMsg || "প্রশ্নপত্রটি পাওয়া যায়নি।" };
  }

  revalidatePath(`/dashboard/exams/archives`);
  return { success: true };
}

export async function toggleArchivePaper(
  paperId: string,
  isArchived: boolean
): Promise<{ success?: boolean; error?: string }> {
  const __authz = await writeGuard("questions");
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const cleanPaperId = String(paperId || "").trim();
  if (!cleanPaperId) return { error: "প্রশ্নপত্র আইডি পাওয়া যায়নি।" };

  const supabase = await createClient();
  let updatedDb = false;

  try {
    const { data: updated, error } = await supabase
      .from("exam_papers")
      .update({ is_archived: Boolean(isArchived) })
      .eq("id", cleanPaperId)
      .eq("madrasa_id", madrasaId)
      .select("id")
      .maybeSingle();
    if (!error && updated) {
      updatedDb = true;
    }
  } catch (err) {
    console.warn("DB toggle archive paper failed:", err);
  }

  let updatedMeta = false;
  try {
    const meta = await getMadrasaMetadata(madrasaId);
    if (meta.exam_papers_data) {
      let touched = false;
      for (const [key, p] of Object.entries(meta.exam_papers_data as Record<string, any>)) {
        if (p?.id === cleanPaperId) {
          meta.exam_papers_data[key].is_archived = Boolean(isArchived);
          touched = true;
        }
      }
      if (touched) {
        const saved = await saveMadrasaMetadata(madrasaId, meta);
        if (!saved) {
          return { error: "আর্কাইভ স্ট্যাটাস সংরক্ষণ করা যায়নি।" };
        }
        updatedMeta = true;
      }
    }
  } catch (metaErr) {
    console.error("Error updating archive in metadata:", metaErr);
  }

  if (!updatedDb && !updatedMeta) {
    return { error: "প্রশ্নপত্রটি পাওয়া যায়নি।" };
  }

  revalidatePath(`/dashboard/exams/archives`);
  return { success: true };
}

export async function getPastPapersForSubject(
  classId: string,
  subjectId: string,
  excludeExamId?: string
) {
  const authz = await writeGuard("questionsRead");
  if (!authz.allowed || !authz.madrasaId) return [];

  const supabase = await createClient();
  let query = supabase
    .from("exam_papers")
    .select(`
      ${EXAM_PAPER_SELECT_COLS},
      exam:exams(id, title, year, start_date, status),
      class:classes(id, name),
      subject:subjects(id, name, code)
    `)
    .eq("madrasa_id", authz.madrasaId)
    .eq("class_id", classId)
    .eq("subject_id", subjectId)
    .order("created_at", { ascending: false });

  if (excludeExamId) {
    query = query.neq("exam_id", excludeExamId);
  }

  const { data, error } = await query;
  if (error) {
    console.error("Error fetching past papers for subject:", error);
    return [];
  }

  return data || [];
}

export async function seedSampleQuestionsForSubject(
  classId: string,
  subjectId: string,
  options?: { stepUpToken?: string }
) {
  const __authz = await writeGuard("questionsAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "question.seed",
    stepUpToken: options?.stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const cleanClassId = String(classId || "").trim();
  const cleanSubjectId = String(subjectId || "").trim();
  if (!cleanClassId || !cleanSubjectId) {
    return { error: "জামাত এবং বিষয় নির্বাচন আবশ্যক।" };
  }

  const supabase = await createClient();
  const refErr = await verifyTenantRefs(supabase, madrasaId, {
    class_id: cleanClassId,
    subject_id: cleanSubjectId,
  });
  if (refErr) return { error: refErr };

  const sampleQuestions = [
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Broad",
      question_text:
        "ইলমে হাদীসের পরিভাষায় ‘মুতাওয়াতির’ ও ‘খবরে ওয়াহিদ’ বলতে কী বোঝায়? উভয়ের প্রকারভেদ, হুকুম ও গ্রহণযোগ্যতার শর্তাবলী বিস্তারিত আলোচনা কর।",
      marks: 10,
      chapter: "مقدمة علم الحديث (উসূলে হাদীস)",
      difficulty: "hard",
      options: { chapter: "مقدمة علم الحديث (উসূলে হাদীস)", difficulty: "hard" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Broad",
      question_text:
        "কিতাবুল বুয়ূ এর আলোকে ‘বায়য়ে সহীহ’, ‘বায়য়ে ফাসিদ’ ও ‘বায়য়ে বাতেল’-এর মধ্যকার পার্থক্য ও প্রতিটি প্রকারের শারঈ বিধান বিশদভাবে বর্ণনা কর।",
      marks: 10,
      chapter: "كتاب البيوع (মুআমালাত ও ব্যবসা)",
      difficulty: "medium",
      options: { chapter: "كتاب البيوع (মুআমালাত ও ব্যবসা)", difficulty: "medium" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Broad",
      question_text:
        "নাহুর পরিভাষায় ‘তারকীব’ ও ‘মামূল’-এর প্রকারভেদ কয়টি ও কী কী? উদাহরণসহ বিস্তারিত আলোচনা কর।",
      marks: 10,
      chapter: "باب العوامل والمفاعيل (নাহু)",
      difficulty: "medium",
      options: { chapter: "باب العوامل والمفاعيل (নাহু)", difficulty: "medium" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Broad",
      question_text:
        "তাফসিরে বির-রায় এবং তাফসিরে বিল-মাছুর-এর পরিচয় দিয়ে তাফসির শাস্ত্রের গ্রহণযোগ্য মূলনীতিসমূহ ব্যাখ্যা কর।",
      marks: 10,
      chapter: "أصول التفسير (উসূলে তাফসীর)",
      difficulty: "hard",
      options: { chapter: "أصول التفسير (উসূলে তাফসীর)", difficulty: "hard" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Short",
      question_text: "‘মুদাল্লাস’ হাদীস কাকে বলে? তাদুলীসের প্রধান দুটি কারণ উল্লেখ কর।",
      marks: 5,
      chapter: "مقدمة علم الحديث (উসূলে হাদীস)",
      difficulty: "medium",
      options: { chapter: "مقدمة علم الحديث (উসূলে হাদীস)", difficulty: "medium" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Short",
      question_text: "সাহু সিজদার ওয়াজিব হওয়ার তিনটি কারণ সংক্ষেপে লেখ।",
      marks: 5,
      chapter: "كتاب الصلاة (নামাজ)",
      difficulty: "easy",
      options: { chapter: "كتاب الصلاة (নামাজ)", difficulty: "easy" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Short",
      question_text: "আমিল ও মামূলের পারিভাষিক সংজ্ঞা দাও।",
      marks: 5,
      chapter: "باب العوامل والمفاعيل (নাহু)",
      difficulty: "easy",
      options: { chapter: "باب العوامل والمفاعيل (নাহু)", difficulty: "easy" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Short",
      question_text: "মুফরাদ ও মুরাক্কাব কাকে বলে? উদাহরণ দাও।",
      marks: 5,
      chapter: "مبادئ العربية (নাহু ও বালাগাত)",
      difficulty: "easy",
      options: { chapter: "مبادئ العربية (নাহু ও বালাগাত)", difficulty: "easy" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Short",
      question_text: "যাকাত ওয়াজিব হওয়ার প্রধান শর্তাবলী সংক্ষেপে লেখ।",
      marks: 5,
      chapter: "كتاب الزكاة (যাকাত)",
      difficulty: "easy",
      options: { chapter: "كتاب الزكاة (যাকাত)", difficulty: "easy" },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Irab",
      question_text:
        "أعرب الكلمات التي تحتها خط في العبارة الآتية مع الضبط بالشكل وبيان موقعها الإعرابي:",
      marks: 10,
      chapter: "إعراب القرآن والحديث (এরাব)",
      difficulty: "hard",
      options: {
        chapter: "إعراب القرآن والحديث (এরাব)",
        difficulty: "hard",
        irab_text:
          "إِنَّمَا يَخْشَى اللَّهَ مِنْ عِبَادِهِ الْعُلَمَاءُ، وَإِنَّ الدِّينَ عِنْدَ اللَّهِ الْإِسْلَامُ، وَمَنْ يَبْتَغِ غَيْرَ الْإِسْلَامِ دِينًا فَلَنْ يُقْبَلَ مِنْهُ",
        target_words: "اللهَ، الْعُلَمَاءُ، دِينًا",
      },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Tahqeeq",
      question_text: "حقق الكلمات الآتية ببيان الصيغة والبحث والباب والمصدر والمادة:",
      marks: 5,
      chapter: "علم الصرف والإعلال (ছরফ)",
      difficulty: "medium",
      options: {
        chapter: "علم الصرف والإعلال (ছরফ)",
        difficulty: "medium",
        tahqeeq_words: ["يَنْصُرُونَ", "اِسْتَغْفَرَ", "تُسَبِّحُونَ", "مُسْتَقِيمٌ", "لَا تَقْنَطُوا"],
      },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Broad",
      question_text: "নিম্নোক্ত নসের প্রাঞ্জল বঙ্গানুবাদ ও ব্যাখ্যা লেখ:",
      marks: 10,
      chapter: "كتاب العلم والفضل (হাদীস)",
      difficulty: "medium",
      options: {
        chapter: "كتاب العلم والفضل (হাদীস)",
        difficulty: "medium",
        irab_text:
          "طَلَبُ الْعِلْمِ فَرِيضَةٌ عَلَى كُلِّ مُسْلِمٍ، وَإِنَّ الْمَلَائِكَةَ لَتَضَعُ أَجْنِحَتَهَا لِطَالِبِ الْعِلْمِ رِضًا بِمَا يَصْنَعُ",
      },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Broad",
      question_text: "নিম্নোক্ত হাদিসটির তরজমা ও মূল শিক্ষা বিস্তারিত বর্ণনা কর:",
      marks: 10,
      chapter: "كتاب الإيمان والنية (হাদীস)",
      difficulty: "easy",
      options: {
        chapter: "كتاب الإيمان والنية (হাদীস)",
        difficulty: "easy",
        irab_text:
          "إِنَّمَا الأَعْمَالُ بِالنِّيَّاتِ، وَإِنَّمَا لِكُلِّ امْرِئٍ مَا نَوَى، فَمَنْ كَانَتْ هِجْرَتُهُ إِلَى دُنْيَا يُصِيبُهَا أَوْ إِلَى امْرَأَةٍ يَنْكِحُهَا فَهِجْرَتُهُ إِلَى مَا هَاجَرَ إِلَيْهِ",
      },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Masala",
      question_text: "নিম্নোক্ত সুরতহালের ফিকহি সমাধান ও দলীল বিশদভাবে লেখ:",
      marks: 10,
      chapter: "كتاب الصلاة (নামাজ ও সাহু সিজদা)",
      difficulty: "hard",
      options: {
        chapter: "كتاب الصلاة (নামাজ ও সাহু সিজদা)",
        difficulty: "hard",
        scenario:
          "এক ব্যক্তি জোহরের চার রাকাত ফরজ নামাজ পড়ার সময় প্রথম বৈঠকে তাশাহহুদ না পড়ে ভুলবশত ৩য় রাকাতে দাঁড়িয়ে গেল এবং সুরা ফাতিহা পড়ে রুকুতে চলে গেল।",
        sub_questions: [
          "১) এমতাবস্থায় সে কি পুনরায় প্রথম বৈঠকে ফিরে আসবে নাকি নামাজ চালিয়ে যাবে?",
          "২) এই অবস্থায় সাহু সিজদা কখন এবং কীভাবে আদায় করতে হবে? দলীলসহ ব্যাখ্যা কর।",
        ],
      },
    },
    {
      class_id: cleanClassId,
      subject_id: cleanSubjectId,
      question_type: "Sher",
      question_text:
        "اشرح الأبيات الآتية شرحاً وافياً مع ترجمة المفردات وبيان المعنى الإجمالي:",
      marks: 10,
      chapter: "ديوان الحماسة والمتنبي (আদব)",
      difficulty: "hard",
      options: {
        chapter: "ديوان الحماسة والمتنبي (আদব)",
        difficulty: "hard",
        poet_name: "أبو الطيب المتنبي",
        verses: [
          { first: "إذا غامَرْتَ في شَرَفٍ مَرُومِ", second: "فَلا تَقْنَعْ بما دونَ النّجومِ" },
          { first: "فَطَعْمُ المَوْتِ في أمْرٍ حَقِيرٍ", second: "كطَعْمِ المَوْتِ في أمْرٍ عَظِيمِ" },
        ],
      },
    },
  ];

  // Idempotent seed: skip sample questions that already exist for this (madrasa, class, subject)
  const { data: existingRows } = await supabase
    .from("question_bank")
    .select("question_text")
    .eq("madrasa_id", madrasaId)
    .eq("class_id", cleanClassId)
    .eq("subject_id", cleanSubjectId);
  const existingTexts = new Set(
    (existingRows || []).map((r: any) => String(r.question_text || "").trim())
  );

  const formattedRows = sampleQuestions
    .filter((q) => !existingTexts.has(q.question_text.trim()))
    .map((q) => ({
      ...q,
      is_sample: true,
      options: {
        ...(q.options && typeof q.options === "object" ? q.options : {}),
        is_sample: true,
      },
      madrasa_id: madrasaId,
    }));

  if (formattedRows.length === 0) {
    return { success: true, count: 0, questions: [] };
  }

  let { data: inserted, error } = await supabase
    .from("question_bank")
    .insert(formattedRows)
    .select(QUESTION_SELECT_WITH_SAMPLE_COLS);

  if (error) {
    const withoutSampleColRows = formattedRows.map(({ is_sample: _omit, ...rest }) => rest);
    const retry1 = await supabase
      .from("question_bank")
      .insert(withoutSampleColRows)
      .select(QUESTION_SELECT_COLS);
    if (!retry1.error) {
      inserted = retry1.data as any;
      error = null;
    } else {
      const fallbackRows = formattedRows.map((r) => ({
        class_id: r.class_id,
        subject_id: r.subject_id,
        question_type: r.question_type,
        question_text: r.question_text,
        marks: r.marks,
        options: r.options,
        madrasa_id: r.madrasa_id,
      }));
      const retry2 = await supabase
        .from("question_bank")
        .insert(fallbackRows)
        .select(QUESTION_SELECT_FALLBACK_COLS);
      if (retry2.error) {
        console.error("Error seeding sample questions:", retry2.error);
        return { error: retry2.error.message };
      }
      inserted = retry2.data as any;
    }
  }

  const taggedInserted = (inserted || []).map((q: any) => ({
    ...q,
    is_sample: true,
  }));

  revalidatePath(`/dashboard/exams/question-bank`);
  return { success: true, count: taggedInserted.length, questions: taggedInserted };
}

export async function listSampleQuestionsForSubject(
  classId: string,
  subjectId: string
) {
  const authz = await writeGuard("questionsRead");
  if (!authz.allowed || !authz.madrasaId) return [];

  const cleanClassId = String(classId || "").trim();
  const cleanSubjectId = String(subjectId || "").trim();
  if (!cleanClassId || !cleanSubjectId) return [];

  const all = await getQuestions(cleanClassId, cleanSubjectId);
  return all.filter((q: any) => isSampleQuestionRow(q));
}

export async function removeSampleQuestionsForSubject(
  classId: string,
  subjectId: string,
  options?: { stepUpToken?: string }
): Promise<{ success?: boolean; deletedCount?: number; error?: string }> {
  const __authz = await writeGuard("questionsAdmin", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "question.remove_samples",
    stepUpToken: options?.stepUpToken,
  });
  if (!__authz.allowed) return __authz.fallback;
  if (!__authz.madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

  const madrasaId = __authz.madrasaId;
  const cleanClassId = String(classId || "").trim();
  const cleanSubjectId = String(subjectId || "").trim();
  if (!cleanClassId || !cleanSubjectId) {
    return { error: "জামাত এবং বিষয় নির্বাচন আবশ্যক।" };
  }

  const supabase = await createClient();
  const refErr = await verifyTenantRefs(supabase, madrasaId, {
    class_id: cleanClassId,
    subject_id: cleanSubjectId,
  });
  if (refErr) return { error: refErr };

  const buildFetch = (cols: string) =>
    supabase
      .from("question_bank")
      .select(cols)
      .eq("madrasa_id", madrasaId)
      .eq("class_id", cleanClassId)
      .eq("subject_id", cleanSubjectId);

  let { data: rows, error: fetchErr } = await buildFetch("id, is_sample, options");
  if (fetchErr) {
    const retry = await buildFetch("id, options");
    rows = retry.data;
    fetchErr = retry.error;
  }
  if (fetchErr) {
    console.error("Error listing sample questions for removal:", fetchErr);
    return { error: fetchErr.message };
  }

  const sampleIds = (rows || [])
    .filter((r: any) => isSampleQuestionRow(r))
    .map((r: any) => String(r.id))
    .filter(Boolean);

  if (sampleIds.length === 0) {
    return { success: true, deletedCount: 0 };
  }

  const { data: deleted, error: delErr } = await supabase
    .from("question_bank")
    .delete()
    .eq("madrasa_id", madrasaId)
    .in("id", sampleIds)
    .select("id");

  if (delErr) {
    console.error("Error removing sample questions:", delErr);
    return { error: delErr.message };
  }

  revalidatePath(`/dashboard/exams/question-bank`);
  return { success: true, deletedCount: deleted?.length ?? sampleIds.length };
}

export interface GenerateAiQuestionDraftsActionResult {
  ok: boolean;
  drafts?: AiQuestionDraftItem[];
  meta?: {
    classId: string;
    className: string;
    subjectId: string;
    subjectName: string;
    provider: string;
    providerLabel: string;
    model: string;
    usesOwnKey: boolean;
    showProviderBadge: boolean;
    remainingBuilderQuota: number | null;
  };
  code?: string;
  error?: string;
}

/**
 * Batch 31C (Spec §6) — Generates strictly Zod-validated DRAFT exam questions
 * inside the existing Question Bank module.
 * - Guarded by `writeGuard("questions")` (permission + tenant + subscription read-only).
 * - Verifies `classId` and `subjectId` belong to the caller's madrasa.
 * - Sends ONLY academic context (class/subject/chapter/topic) to AI — ZERO student data.
 * - NEVER writes to `question_bank` or auto-publishes; teacher reviews/edits/removes
 *   drafts and saves explicitly via existing `bulkSaveQuestions`.
 */
export async function generateAiQuestionDraftsAction(
  input: AiQuestionBuilderRequest
): Promise<GenerateAiQuestionDraftsActionResult> {
  const authz = await writeGuard("questions");
  if (!authz.allowed) {
    return {
      ok: false,
      code: authz.errorCode || "FORBIDDEN",
      error:
        authz.error ||
        (authz.fallback as any)?.error ||
        "প্রশ্নব্যাংকে AI প্রশ্ন তৈরির অনুমতি আপনার নেই।",
    };
  }
  if (!authz.madrasaId || !authz.userId) {
    return {
      ok: false,
      code: "TENANT_REQUIRED",
      error: "মাদরাসা বা ব্যবহারকারীর পরিচয় পাওয়া যায়নি।",
    };
  }

  const parsed = aiQuestionBuilderRequestSchema.safeParse({
    ...input,
    count: Number(input?.count),
    marksPerQuestion:
      input?.marksPerQuestion !== undefined &&
      (input.marksPerQuestion as unknown) !== ""
        ? Number(input.marksPerQuestion)
        : undefined,
  });
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error:
        parsed.error.issues[0]?.message ||
        "প্রশ্ন তৈরির ইনপুট তথ্য সঠিক নয়।",
    };
  }

  const madrasaId = authz.madrasaId;
  const req = parsed.data;
  const supabase = await createClient();

  // Strictly verify tenant ownership of class & subject and fetch official academic names only
  const [classRes, subjectRes] = await Promise.all([
    supabase
      .from("classes")
      .select("id, name")
      .eq("madrasa_id", madrasaId)
      .eq("id", req.classId)
      .maybeSingle(),
    supabase
      .from("subjects")
      .select("id, name")
      .eq("madrasa_id", madrasaId)
      .eq("id", req.subjectId)
      .maybeSingle(),
  ]);

  if (!classRes?.data) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "নির্বাচিত জামাতটি আপনার মাদরাসায় পাওয়া যায়নি।",
    };
  }
  if (!subjectRes?.data) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "নির্বাচিত বিষয়টি আপনার মাদরাসায় পাওয়া যায়নি।",
    };
  }

  const className = String((classRes.data as any).name || "জামাত").trim();
  const subjectName = String((subjectRes.data as any).name || "বিষয়").trim();

  const generated = await generateAiQuestionDrafts({
    madrasaId,
    userId: authz.userId,
    className,
    subjectName,
    request: req,
  });

  if (!generated.ok) {
    return {
      ok: false,
      code: generated.code,
      error: generated.error,
    };
  }

  return {
    ok: true,
    drafts: generated.drafts,
    meta: {
      classId: req.classId,
      className,
      subjectId: req.subjectId,
      subjectName,
      provider: generated.provider,
      providerLabel: generated.providerLabel,
      model: generated.model,
      usesOwnKey: generated.usesOwnKey,
      showProviderBadge: generated.showProviderBadge,
      remainingBuilderQuota: generated.remainingBuilderQuota,
    },
  };
}


