export type FatwaStatus = "pending" | "answered";
export type FatwaSource = "public" | "internal";

export interface FatwaQuestionRow {
  id: string;
  madrasa_id: string;
  asker_name: string;
  asker_contact: string | null;
  question: string;
  category: string | null;
  status: FatwaStatus;
  assigned_to: string | null;
  answer: string | null;
  references_text: string | null;
  answered_by: string | null;
  answered_at: string | null;
  is_public: boolean;
  source: FatwaSource;
  created_at: string;
  updated_at: string;
}

export interface FatwaQuestionWithNames extends FatwaQuestionRow {
  assigned_to_name: string | null;
  answered_by_name: string | null;
}

/**
 * STRICT PUBLIC ARCHIVE PROJECTION — whitelist only.
 * NEVER includes asker_name, asker_contact, assigned_to, answered_by, source, or madrasa_id.
 */
export interface PublicFatwaArchiveItem {
  id: string;
  question: string;
  category: string | null;
  answer: string;
  references_text: string | null;
  answered_at: string | null;
}

export interface FatwaSummary {
  total: number;
  pending: number;
  answered: number;
  published: number;
}

export const FATWA_SUGGESTED_CATEGORIES = [
  "ইবাদত",
  "মুআমালাত",
  "পরিবার",
  "আকীদা",
  "হালাল-হারাম",
  "অন্যান্য",
] as const;

export const ROUND19_MIGRATION_FILENAME = "supabase_round19_fatwa_migration.sql";

export const ROUND19_MISSING_TABLE_MSG =
  `দারুল ইফতা (ফতোয়া) টেবিল তৈরি হয়নি। প্রথমে Round 19 মাইগ্রেশন (${ROUND19_MIGRATION_FILENAME}) প্রয়োগ করুন।`;

export function isMissingFatwaTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "").trim();
  const msg = String(err.message || err.details || err.hint || "").toLowerCase();
  if (code === "42P01" || code === "PGRST205") {
    return msg.includes("fatwa_questions") || msg.includes("schema cache") || msg === "";
  }
  return (
    msg.includes("fatwa_questions") &&
    (msg.includes("does not exist") ||
      msg.includes("could not find") ||
      msg.includes("schema cache"))
  );
}

/**
 * Projects raw database rows into the public fatwa archive whitelist.
 * Defense-in-depth: filters to `status === "answered" && is_public === true`
 * AND strips every private/internal field (especially asker_name & asker_contact).
 */
export function projectPublicFatwaArchive(
  rows: Array<Record<string, any>>,
): PublicFatwaArchiveItem[] {
  if (!Array.isArray(rows)) return [];
  const out: PublicFatwaArchiveItem[] = [];
  for (const r of rows) {
    if (!r || r.status !== "answered" || r.is_public !== true) continue;
    const answer = String(r.answer || "").trim();
    const question = String(r.question || "").trim();
    if (!answer || !question) continue;
    out.push({
      id: String(r.id || ""),
      question,
      category: r.category ? String(r.category).trim() : null,
      answer,
      references_text: r.references_text ? String(r.references_text).trim() : null,
      answered_at: r.answered_at ? String(r.answered_at) : null,
    });
  }
  return out;
}

/**
 * Publication & privacy guard for a single public fatwa detail route
 * (`/s/[slug]/ifta/[questionId]`).
 * Enforces tenant match, `status === "answered"`, `is_public === true`,
 * and NEVER emits `asker_name` or `asker_contact`.
 */
export function projectSinglePublicFatwa(
  rawRow: any,
  expectedMadrasaId: string,
): PublicFatwaArchiveItem | null {
  if (!rawRow || typeof rawRow !== "object") return null;
  const tenantId = String(expectedMadrasaId || "").trim();
  if (!tenantId) return null;

  const rowMadrasaId = String(rawRow.madrasa_id || "").trim();
  if (!rowMadrasaId || rowMadrasaId !== tenantId) return null;

  if (rawRow.status !== "answered" || !rawRow.is_public) return null;

  const id = String(rawRow.id || "").trim();
  const question = String(rawRow.question || "").trim();
  const answer = String(rawRow.answer || "").trim();
  if (!id || !question || !answer) return null;

  return {
    id,
    question,
    category: rawRow.category ? String(rawRow.category).trim() : null,
    answer,
    references_text: rawRow.references_text
      ? String(rawRow.references_text).trim()
      : null,
    answered_at: rawRow.answered_at ? String(rawRow.answered_at) : null,
  };
}

export function computeFatwaSummary(
  rows: Array<Pick<FatwaQuestionRow, "status" | "is_public">>,
): FatwaSummary {
  let pending = 0;
  let answered = 0;
  let published = 0;
  for (const r of rows || []) {
    if (r.status === "answered") {
      answered += 1;
      if (r.is_public) published += 1;
    } else {
      pending += 1;
    }
  }
  return {
    total: (rows || []).length,
    pending,
    answered,
    published,
  };
}

export function validateFatwaSubmission(input: {
  askerName?: string | null;
  askerContact?: string | null;
  category?: string | null;
  question?: string | null;
}):
  | {
      valid: true;
      askerName: string;
      askerContact: string | null;
      category: string | null;
      question: string;
    }
  | { valid: false; error: string } {
  const askerName = String(input.askerName || "").trim();
  const askerContact = String(input.askerContact || "").trim().slice(0, 120) || null;
  const category = String(input.category || "").trim().slice(0, 80) || null;
  const question = String(input.question || "").trim();

  if (askerName.length < 2) {
    return { valid: false, error: "প্রশ্নকারীর নাম কমপক্ষে ২ অক্ষরের হতে হবে।" };
  }
  if (askerName.length > 120) {
    return { valid: false, error: "প্রশ্নকারীর নাম ১২০ অক্ষরের মধ্যে হতে হবে।" };
  }
  if (question.length < 10) {
    return { valid: false, error: "প্রশ্নটি কমপক্ষে ১০ অক্ষরে বিস্তারিত লিখুন।" };
  }
  if (question.length > 4000) {
    return { valid: false, error: "প্রশ্নটি ৪০০০ অক্ষরের মধ্যে হতে হবে।" };
  }

  return { valid: true, askerName, askerContact, category, question };
}
