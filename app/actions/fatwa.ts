"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { logAuditEvent } from "@/lib/audit-log";
import {
  getMadrasaWebsiteConfig,
  resolvePublicWebsiteBySlug,
} from "@/lib/public-website-server";
import {
  computeFatwaSummary,
  isMissingFatwaTableError,
  projectPublicFatwaArchive,
  projectSinglePublicFatwa,
  ROUND19_MISSING_TABLE_MSG,
  validateFatwaSubmission,
  type FatwaQuestionRow,
  type FatwaQuestionWithNames,
  type FatwaSummary,
  type PublicFatwaArchiveItem,
} from "@/lib/fatwa";
import type { ResolvedPublicWebsite } from "@/lib/public-website";
import { studentRoles } from "@/lib/portal/rules";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PORTAL_NON_STAFF_ROLES = new Set(studentRoles.map((r) => r.toLowerCase()));

function isAssignableStaffRole(role: unknown): boolean {
  const norm = String(role || "").trim().toLowerCase();
  return !PORTAL_NON_STAFF_ROLES.has(norm);
}

export interface IftaStaffOption {
  id: string;
  full_name: string;
  role: string;
}

export interface FatwaWorkspaceData {
  migrationMissing: boolean;
  error?: string | null;
  questions: FatwaQuestionWithNames[];
  staffUsers: IftaStaffOption[];
  summary: FatwaSummary;
  publicWebsiteSlug: string | null;
  publicWebsiteEnabled: boolean;
}

export async function getFatwaWorkspaceData(): Promise<FatwaWorkspaceData> {
  const guard = await writeGuard("classes");
  if (!guard.allowed || !guard.madrasaId) {
    return {
      migrationMissing: false,
      error: guard.allowed ? "প্রতিষ্ঠান পাওয়া যায়নি।" : guard.error,
      questions: [],
      staffUsers: [],
      summary: computeFatwaSummary([]),
      publicWebsiteSlug: null,
      publicWebsiteEnabled: false,
    };
  }
  const madrasaId = guard.madrasaId;

  const adminClient = await createAdminClient();

  const [fatwaRes, usersRes, websiteRes] = await Promise.all([
    adminClient
      .from("fatwa_questions")
      .select(
        "id, madrasa_id, asker_name, asker_contact, question, category, status, assigned_to, answer, references_text, answered_by, answered_at, is_public, source, created_at, updated_at",
      )
      .eq("madrasa_id", madrasaId)
      .order("created_at", { ascending: false }),
    adminClient
      .from("users")
      .select("id, full_name, role")
      .eq("madrasa_id", madrasaId)
      .order("full_name"),
    getMadrasaWebsiteConfig(madrasaId, adminClient).catch(() => null),
  ]);

  if (usersRes.error) {
    console.error("[getFatwaWorkspaceData] users query failed:", usersRes.error);
  }

  const migrationMissing = isMissingFatwaTableError(fatwaRes.error);
  if (fatwaRes.error && !migrationMissing) {
    console.error("[getFatwaWorkspaceData] fatwa_questions query failed:", fatwaRes.error);
  }

  const allUsers: IftaStaffOption[] = ((usersRes.data || []) as any[]).map((u) => ({
    id: String(u.id),
    full_name: String(u.full_name || "ব্যবহারকারী"),
    role: String(u.role || "staff"),
  }));
  // Keep name map across ALL tenant users so historical rows never lose display names
  const userNameMap = new Map<string, string>(
    allUsers.map((u) => [u.id, u.full_name]),
  );
  // Assignable mufti/staff dropdown options exclude student/parent/guardian portal accounts
  const staffUsers: IftaStaffOption[] = allUsers.filter((u) =>
    isAssignableStaffRole(u.role),
  );

  const rawRows: FatwaQuestionRow[] =
    migrationMissing || fatwaRes.error
      ? []
      : ((fatwaRes.data || []) as any[]).map((r) => ({
          id: String(r.id),
          madrasa_id: String(r.madrasa_id),
          asker_name: String(r.asker_name || ""),
          asker_contact: r.asker_contact ? String(r.asker_contact) : null,
          question: String(r.question || ""),
          category: r.category ? String(r.category) : null,
          status: r.status === "answered" ? "answered" : "pending",
          assigned_to: r.assigned_to ? String(r.assigned_to) : null,
          answer: r.answer ? String(r.answer) : null,
          references_text: r.references_text ? String(r.references_text) : null,
          answered_by: r.answered_by ? String(r.answered_by) : null,
          answered_at: r.answered_at ? String(r.answered_at) : null,
          is_public: Boolean(r.is_public),
          source: r.source === "public" ? "public" : "internal",
          created_at: String(r.created_at || ""),
          updated_at: String(r.updated_at || ""),
        }));

  const questions: FatwaQuestionWithNames[] = rawRows.map((q) => ({
    ...q,
    assigned_to_name: q.assigned_to ? userNameMap.get(q.assigned_to) || null : null,
    answered_by_name: q.answered_by ? userNameMap.get(q.answered_by) || null : null,
  }));

  return {
    migrationMissing,
    error: !migrationMissing && fatwaRes.error ? "ফতোয়া প্রশ্ন তালিকা লোড করা যায়নি।" : null,
    questions,
    staffUsers,
    summary: computeFatwaSummary(questions),
    publicWebsiteSlug: websiteRes?.config?.slug || null,
    publicWebsiteEnabled: Boolean(websiteRes?.config?.enabled),
  };
}

export async function createInternalFatwaQuestion(input: {
  askerName: string;
  askerContact?: string;
  category?: string;
  question: string;
  assignedTo?: string | null;
}): Promise<{ success?: boolean; question?: FatwaQuestionRow; error?: string }> {
  const guard = await writeGuard("classes");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const validation = validateFatwaSubmission(input);
  if (!validation.valid) {
    return { error: validation.error };
  }

  const madrasaId = guard.madrasaId;
  const assignedTo = input.assignedTo ? String(input.assignedTo).trim() : null;

  try {
    const adminClient = await createAdminClient();

    if (assignedTo) {
      if (!UUID_RE.test(assignedTo)) {
        return { error: "নির্বাচিত মুফতি/কর্মী সঠিক নয়।" };
      }
      const { data: staffRow } = await adminClient
        .from("users")
        .select("id, role")
        .eq("id", assignedTo)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      if (!staffRow) {
        return { error: "নির্বাচিত মুফতি/কর্মী এই প্রতিষ্ঠানের নয়।" };
      }
      if (!isAssignableStaffRole((staffRow as any).role)) {
        return { error: "শিক্ষার্থী বা অভিভাবক পোর্টাল অ্যাকাউন্টে ফতোয়া নির্ধারণ করা যাবে না।" };
      }
    }

    const { data: inserted, error: insErr } = await adminClient
      .from("fatwa_questions")
      .insert({
        madrasa_id: madrasaId,
        asker_name: validation.askerName,
        asker_contact: validation.askerContact,
        category: validation.category,
        question: validation.question,
        status: "pending",
        assigned_to: assignedTo,
        is_public: false,
        source: "internal",
      })
      .select(
        "id, madrasa_id, asker_name, asker_contact, question, category, status, assigned_to, answer, references_text, answered_by, answered_at, is_public, source, created_at, updated_at",
      )
      .single();

    if (insErr || !inserted) {
      if (isMissingFatwaTableError(insErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[createInternalFatwaQuestion] insert failed:", insErr);
      return { error: "প্রশ্ন সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/ifta");
    return { success: true, question: inserted as FatwaQuestionRow };
  } catch (err: any) {
    if (isMissingFatwaTableError(err)) {
      return { error: ROUND19_MISSING_TABLE_MSG };
    }
    console.error("[createInternalFatwaQuestion] unexpected error:", err);
    return { error: "প্রশ্ন সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
  }
}

export async function assignFatwaQuestion(input: {
  questionId: string;
  assignedTo: string | null;
}): Promise<{ success?: boolean; question?: FatwaQuestionRow; error?: string }> {
  const guard = await writeGuard("classes");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const madrasaId = guard.madrasaId;
  const questionId = String(input.questionId || "").trim();
  if (!questionId || !UUID_RE.test(questionId)) {
    return { error: "প্রশ্নের আইডি সঠিক নয়।" };
  }

  const assignedTo = input.assignedTo ? String(input.assignedTo).trim() : null;

  try {
    const adminClient = await createAdminClient();

    if (assignedTo) {
      if (!UUID_RE.test(assignedTo)) {
        return { error: "নির্বাচিত মুফতি/কর্মী সঠিক নয়।" };
      }
      const { data: staffRow } = await adminClient
        .from("users")
        .select("id, role")
        .eq("id", assignedTo)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      if (!staffRow) {
        return { error: "নির্বাচিত মুফতি/কর্মী এই প্রতিষ্ঠানের নয়।" };
      }
      if (!isAssignableStaffRole((staffRow as any).role)) {
        return { error: "শিক্ষার্থী বা অভিভাবক পোর্টাল অ্যাকাউন্টে ফতোয়া নির্ধারণ করা যাবে না।" };
      }
    }

    const { data: existing, error: fetchErr } = await adminClient
      .from("fatwa_questions")
      .select("id, madrasa_id")
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (fetchErr) {
      if (isMissingFatwaTableError(fetchErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[assignFatwaQuestion] lookup failed:", fetchErr);
      return { error: "প্রশ্ন যাচাই করা যায়নি।" };
    }
    if (!existing) {
      return { error: "প্রশ্নটি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
    }

    const { data: updated, error: updErr } = await adminClient
      .from("fatwa_questions")
      .update({
        assigned_to: assignedTo,
        updated_at: new Date().toISOString(),
      })
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .select(
        "id, madrasa_id, asker_name, asker_contact, question, category, status, assigned_to, answer, references_text, answered_by, answered_at, is_public, source, created_at, updated_at",
      )
      .single();

    if (updErr || !updated) {
      if (isMissingFatwaTableError(updErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[assignFatwaQuestion] update failed:", updErr);
      return { error: "মুফতি নির্ধারণ ব্যর্থ হয়েছে।" };
    }

    revalidatePath("/dashboard/ifta");
    return { success: true, question: updated as FatwaQuestionRow };
  } catch (err: any) {
    if (isMissingFatwaTableError(err)) {
      return { error: ROUND19_MISSING_TABLE_MSG };
    }
    console.error("[assignFatwaQuestion] unexpected error:", err);
    return { error: "মুফতি নির্ধারণ ব্যর্থ হয়েছে।" };
  }
}

export async function answerFatwaQuestion(input: {
  questionId: string;
  answer: string;
  referencesText?: string;
  isPublic?: boolean;
}): Promise<{ success?: boolean; question?: FatwaQuestionRow; error?: string }> {
  const guard = await writeGuard("classes");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const madrasaId = guard.madrasaId;
  const questionId = String(input.questionId || "").trim();
  const answer = String(input.answer || "").trim();
  const referencesText = String(input.referencesText || "").trim().slice(0, 2000) || null;
  const isPublic = Boolean(input.isPublic);

  if (!questionId || !UUID_RE.test(questionId)) {
    return { error: "প্রশ্নের আইডি সঠিক নয়।" };
  }
  if (answer.length < 5) {
    return { error: "ফতোয়ার উত্তর কমপক্ষে ৫ অক্ষরে লিখুন।" };
  }

  try {
    const adminClient = await createAdminClient();
    const { data: existing, error: fetchErr } = await adminClient
      .from("fatwa_questions")
      .select("id, madrasa_id, status, is_public, category")
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (fetchErr) {
      if (isMissingFatwaTableError(fetchErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[answerFatwaQuestion] lookup failed:", fetchErr);
      return { error: "প্রশ্ন যাচাই করা যায়নি।" };
    }
    if (!existing) {
      return { error: "প্রশ্নটি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await adminClient
      .from("fatwa_questions")
      .update({
        status: "answered",
        answer,
        references_text: referencesText,
        answered_by: guard.userId || null,
        answered_at: nowIso,
        is_public: isPublic,
        updated_at: nowIso,
      })
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .select(
        "id, madrasa_id, asker_name, asker_contact, question, category, status, assigned_to, answer, references_text, answered_by, answered_at, is_public, source, created_at, updated_at",
      )
      .single();

    if (updErr || !updated) {
      if (isMissingFatwaTableError(updErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[answerFatwaQuestion] update failed:", updErr);
      return { error: "উত্তর সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      actorName: guard.actorName || null,
      module: "academic",
      action: "FATWA_QUESTION_ANSWERED",
      entityType: "fatwa_question",
      entityId: questionId,
      entityLabel: existing.category || "ফতোয়া",
      summary: `দারুল ইফতা প্রশ্নের উত্তর সংরক্ষণ করা হয়েছে (${isPublic ? "প্রকাশিত" : "অপ্রকাশিত"})`,
      oldValue: { status: existing.status, is_public: existing.is_public },
      newValue: { status: "answered", is_public: isPublic, has_references: Boolean(referencesText) },
    });

    if (!existing.is_public && isPublic) {
      await logAuditEvent({
        madrasaId,
        actorId: guard.userId || null,
        actorEmail: guard.actorEmail || null,
        actorName: guard.actorName || null,
        module: "academic",
        action: "FATWA_PUBLISHED",
        entityType: "fatwa_question",
        entityId: questionId,
        entityLabel: existing.category || "ফতোয়া",
        summary: "ফতোয়াটি পাবলিক আর্কাইভে প্রকাশ করা হয়েছে",
        newValue: { is_public: true },
      });
    }

    revalidatePath("/dashboard/ifta");
    return { success: true, question: updated as FatwaQuestionRow };
  } catch (err: any) {
    if (isMissingFatwaTableError(err)) {
      return { error: ROUND19_MISSING_TABLE_MSG };
    }
    console.error("[answerFatwaQuestion] unexpected error:", err);
    return { error: "উত্তর সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।" };
  }
}

export async function toggleFatwaPublish(input: {
  questionId: string;
  isPublic: boolean;
}): Promise<{ success?: boolean; question?: FatwaQuestionRow; error?: string }> {
  const guard = await writeGuard("classes");
  if (!guard.allowed) return guard.fallback;
  if (!guard.madrasaId) return { error: "প্রতিষ্ঠান পাওয়া যায়নি।" };

  const madrasaId = guard.madrasaId;
  const questionId = String(input.questionId || "").trim();
  const nextPublic = Boolean(input.isPublic);

  if (!questionId || !UUID_RE.test(questionId)) {
    return { error: "প্রশ্নের আইডি সঠিক নয়।" };
  }

  try {
    const adminClient = await createAdminClient();
    const { data: existing, error: fetchErr } = await adminClient
      .from("fatwa_questions")
      .select("id, madrasa_id, status, is_public, category")
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (fetchErr) {
      if (isMissingFatwaTableError(fetchErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[toggleFatwaPublish] lookup failed:", fetchErr);
      return { error: "প্রশ্ন যাচাই করা যায়নি।" };
    }
    if (!existing) {
      return { error: "প্রশ্নটি এই প্রতিষ্ঠানে পাওয়া যায়নি।" };
    }
    if (nextPublic && existing.status !== "answered") {
      return { error: "উত্তর দেওয়ার আগে ফতোয়া প্রকাশ করা যাবে না।" };
    }

    const { data: updated, error: updErr } = await adminClient
      .from("fatwa_questions")
      .update({
        is_public: nextPublic,
        updated_at: new Date().toISOString(),
      })
      .eq("id", questionId)
      .eq("madrasa_id", madrasaId)
      .select(
        "id, madrasa_id, asker_name, asker_contact, question, category, status, assigned_to, answer, references_text, answered_by, answered_at, is_public, source, created_at, updated_at",
      )
      .single();

    if (updErr || !updated) {
      if (isMissingFatwaTableError(updErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[toggleFatwaPublish] update failed:", updErr);
      return { error: "প্রকাশনার অবস্থা পরিবর্তন ব্যর্থ হয়েছে।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: guard.userId || null,
      actorEmail: guard.actorEmail || null,
      actorName: guard.actorName || null,
      module: "academic",
      action: nextPublic ? "FATWA_PUBLISHED" : "FATWA_UNPUBLISHED",
      entityType: "fatwa_question",
      entityId: questionId,
      entityLabel: existing.category || "ফতোয়া",
      summary: nextPublic
        ? "ফতোয়াটি পাবলিক আর্কাইভে প্রকাশ করা হয়েছে"
        : "ফতোয়াটি পাবলিক আর্কাইভ থেকে সরানো হয়েছে",
      oldValue: { is_public: existing.is_public },
      newValue: { is_public: nextPublic },
    });

    revalidatePath("/dashboard/ifta");
    return { success: true, question: updated as FatwaQuestionRow };
  } catch (err: any) {
    if (isMissingFatwaTableError(err)) {
      return { error: ROUND19_MISSING_TABLE_MSG };
    }
    console.error("[toggleFatwaPublish] unexpected error:", err);
    return { error: "প্রকাশনার অবস্থা পরিবর্তন ব্যর্থ হয়েছে।" };
  }
}

/**
 * Public read-only archive resolver for `/s/[slug]/ifta`.
 * Returns `null` when the public website is disabled or slug does not exist
 * (caller renders the exact same neutral 404 as `/s/[slug]`).
 * Never selects or emits asker_name or asker_contact.
 */
export async function getPublicFatwaArchiveBySlug(slug: string): Promise<{
  site: ResolvedPublicWebsite;
  migrationMissing: boolean;
  archive: PublicFatwaArchiveItem[];
} | null> {
  const adminClient = await createAdminClient();
  const site = await resolvePublicWebsiteBySlug(slug, adminClient);
  if (!site) return null;

  const { data, error } = await adminClient
    .from("fatwa_questions")
    .select("id, question, category, answer, references_text, answered_at, status, is_public")
    .eq("madrasa_id", site.madrasaId)
    .eq("status", "answered")
    .eq("is_public", true)
    .order("answered_at", { ascending: false });

  if (error) {
    if (isMissingFatwaTableError(error)) {
      return { site, migrationMissing: true, archive: [] };
    }
    console.error("[getPublicFatwaArchiveBySlug] query failed:", error);
    return { site, migrationMissing: false, archive: [] };
  }

  return {
    site,
    migrationMissing: false,
    archive: projectPublicFatwaArchive((data || []) as any[]),
  };
}

/**
 * Public read-only single fatwa detail resolver for `/s/[slug]/ifta/[questionId]`.
 * Enforces the exact same publication & privacy rules as the archive list:
 * - Site must be enabled and slug valid
 * - Row must belong to `site.madrasaId`, `status === "answered"`, `is_public === true`
 * - Never selects or emits `asker_name` or `asker_contact`.
 * Returns `null` for unpublished, foreign, or invalid IDs (caller renders neutral 404).
 */
export async function getPublicFatwaById(
  slug: string,
  questionId: string,
): Promise<{
  site: ResolvedPublicWebsite;
  fatwa: PublicFatwaArchiveItem;
} | null> {
  const qid = String(questionId || "").trim();
  if (!qid || !UUID_RE.test(qid)) return null;

  const adminClient = await createAdminClient();
  const site = await resolvePublicWebsiteBySlug(slug, adminClient);
  if (!site) return null;

  const { data, error } = await adminClient
    .from("fatwa_questions")
    .select(
      "id, madrasa_id, question, category, answer, references_text, answered_at, status, is_public",
    )
    .eq("id", qid)
    .eq("madrasa_id", site.madrasaId)
    .eq("status", "answered")
    .eq("is_public", true)
    .maybeSingle();

  if (error || !data) return null;

  const fatwa = projectSinglePublicFatwa(data, site.madrasaId);
  if (!fatwa) return null;

  return { site, fatwa };
}

const PUBLIC_FATWA_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const PUBLIC_FATWA_RATE_LIMIT_MAX = 5;
const publicFatwaRateBuckets = new Map<string, number[]>();

async function checkPublicFatwaRateLimit(slug: string): Promise<boolean> {
  let clientIp = "unknown";
  try {
    const { headers } = await import("next/headers");
    const hdrs = await headers();
    const xff = hdrs.get("x-forwarded-for");
    const realIp = hdrs.get("x-real-ip");
    const picked = (xff ? xff.split(",")[0] : realIp || "").trim();
    if (picked) clientIp = picked.slice(0, 64);
  } catch {
    // Non-request / unit-test execution without Next headers context
  }

  const now = Date.now();
  const cutoff = now - PUBLIC_FATWA_RATE_LIMIT_WINDOW_MS;
  const bucketKey = `${String(slug || "").trim().toLowerCase()}:${clientIp}`;

  const existing = publicFatwaRateBuckets.get(bucketKey) || [];
  const recent = existing.filter((ts) => ts > cutoff);

  if (recent.length >= PUBLIC_FATWA_RATE_LIMIT_MAX) {
    publicFatwaRateBuckets.set(bucketKey, recent);
    return false;
  }

  recent.push(now);
  publicFatwaRateBuckets.set(bucketKey, recent);

  // Prevent unbounded growth across long-lived processes
  if (publicFatwaRateBuckets.size > 2000) {
    for (const [k, stamps] of publicFatwaRateBuckets.entries()) {
      const active = stamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        publicFatwaRateBuckets.delete(k);
      } else {
        publicFatwaRateBuckets.set(k, active);
      }
    }
  }

  return true;
}

/**
 * Public question submission for `/s/[slug]/ifta` (no login required).
 * Resolves tenant exclusively from the public website slug; refuses if website is OFF.
 * Not audited (no authenticated actor).
 */
export async function submitPublicFatwaQuestion(input: {
  slug: string;
  askerName: string;
  askerContact?: string;
  category?: string;
  question: string;
}): Promise<{ success?: boolean; error?: string }> {
  const validation = validateFatwaSubmission(input);
  if (!validation.valid) {
    return { error: validation.error };
  }

  const withinLimit = await checkPublicFatwaRateLimit(input.slug);
  if (!withinLimit) {
    return {
      error:
        "অল্প সময়ে অনেকগুলো প্রশ্ন জমা দেওয়া হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  }

  try {
    const adminClient = await createAdminClient();
    const site = await resolvePublicWebsiteBySlug(input.slug, adminClient);
    if (!site) {
      return { error: "ওয়েবসাইট পাওয়া যায়নি।" };
    }

    const { error: insErr } = await adminClient.from("fatwa_questions").insert({
      madrasa_id: site.madrasaId,
      asker_name: validation.askerName,
      asker_contact: validation.askerContact,
      category: validation.category,
      question: validation.question,
      status: "pending",
      is_public: false,
      source: "public",
    });

    if (insErr) {
      if (isMissingFatwaTableError(insErr)) {
        return { error: ROUND19_MISSING_TABLE_MSG };
      }
      console.error("[submitPublicFatwaQuestion] insert failed:", insErr);
      return { error: "প্রশ্ন জমা দেওয়া যায়নি। আবার চেষ্টা করুন।" };
    }

    revalidatePath("/dashboard/ifta");
    return { success: true };
  } catch (err: any) {
    if (isMissingFatwaTableError(err)) {
      return { error: ROUND19_MISSING_TABLE_MSG };
    }
    console.error("[submitPublicFatwaQuestion] unexpected error:", err);
    return { error: "প্রশ্ন জমা দেওয়া যায়নি। আবার চেষ্টা করুন।" };
  }
}
