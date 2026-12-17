/**
 * Pure domain logic for Library Barcodes, Scan Resolution, and Overdue Fines.
 * Zero DB / Next.js side effects — directly unit-testable.
 */

export type LibraryFineStatus = "NONE" | "DUE" | "PAID" | "WAIVED";

export interface LibraryFinePolicy {
  /** Fine per overdue day in BDT (default guess: 5 — director can configure in Library settings) */
  fine_per_day: number;
  /** Grace period in days after due_date before fines start accruing (default guess: 0) */
  grace_days: number;
}

export const DEFAULT_LIBRARY_FINE_POLICY: LibraryFinePolicy = {
  fine_per_day: 5,
  grace_days: 0,
};

export const LIBRARY_SETTINGS_NAMESPACE = "library";
export const LIBRARY_FINE_POLICY_KEY = "fine_policy";

export function sanitizeLibraryFinePolicy(raw: unknown): LibraryFinePolicy {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_LIBRARY_FINE_POLICY };
  const obj = raw as Record<string, unknown>;
  const rate = Number(obj.fine_per_day);
  const grace = Number(obj.grace_days);
  return {
    fine_per_day:
      Number.isFinite(rate) && rate >= 0 && rate <= 100000
        ? Math.round(rate * 100) / 100
        : DEFAULT_LIBRARY_FINE_POLICY.fine_per_day,
    grace_days:
      Number.isFinite(grace) && grace >= 0 && grace <= 365
        ? Math.floor(grace)
        : DEFAULT_LIBRARY_FINE_POLICY.grace_days,
  };
}

/**
 * Formats a positive integer sequence into the short human-readable accession
 * code scheme: `LIB-00001`, `LIB-00002`, ... (expanding naturally beyond 99999).
 */
export function formatLibraryBarcode(sequence: number): string {
  const n = Math.max(1, Math.floor(sequence));
  return `LIB-${String(n).padStart(5, "0")}`;
}

/**
 * Normalizes a scanned or hand-typed barcode string.
 */
export function normalizeBarcodeInput(raw: string | null | undefined): string {
  return String(raw || "").trim().toUpperCase();
}

/**
 * Generates the next unique per-tenant library barcode from existing codes.
 */
export function generateNextLibraryBarcode(
  existingBarcodes: Array<string | null | undefined>
): string {
  const used = new Set<string>();
  let maxSeq = 0;

  for (const raw of existingBarcodes) {
    const norm = normalizeBarcodeInput(raw);
    if (!norm) continue;
    used.add(norm);
    const match = norm.match(/^LIB-(\d+)$/);
    if (match) {
      const num = parseInt(match[1], 10);
      if (Number.isSafeInteger(num) && num > maxSeq) {
        maxSeq = num;
      }
    }
  }

  let seq = maxSeq + 1;
  let candidate = formatLibraryBarcode(seq);
  while (used.has(candidate)) {
    seq += 1;
    candidate = formatLibraryBarcode(seq);
  }
  return candidate;
}

/**
 * Parses a YYYY-MM-DD date string into UTC midnight milliseconds to avoid
 * local timezone / DST off-by-one errors.
 */
function parseIsoDateToUtcMs(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const clean = String(dateStr).trim().slice(0, 10);
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  return Number.isNaN(ms) ? null : ms;
}

export interface OverdueFineComputation {
  /** Raw calendar days past due_date (>= 0) */
  daysLate: number;
  /** Days late after subtracting grace_days (>= 0) */
  chargeableDays: number;
  /** Exact fine in BDT rounded to 2 decimal places (>= 0) */
  fineAmount: number;
}

/**
 * Computes overdue days and fine amount:
 *   overdue_days = max(0, (return_date - due_date) - grace_days)
 * Returning ON or BEFORE due_date always yields 0 fine.
 */
export function computeOverdueFine(params: {
  dueDate: string | null | undefined;
  returnDate: string;
  finePerDay: number;
  graceDays?: number;
}): OverdueFineComputation {
  const dueMs = parseIsoDateToUtcMs(params.dueDate);
  const retMs = parseIsoDateToUtcMs(params.returnDate);
  if (dueMs === null || retMs === null) {
    return { daysLate: 0, chargeableDays: 0, fineAmount: 0 };
  }

  const MS_PER_DAY = 86_400_000;
  const rawDiff = Math.floor((retMs - dueMs) / MS_PER_DAY);
  if (rawDiff <= 0) {
    return { daysLate: 0, chargeableDays: 0, fineAmount: 0 };
  }

  const grace = Math.max(0, Math.floor(Number(params.graceDays || 0)));
  const rate = Math.max(0, Number(params.finePerDay || 0));
  const chargeableDays = Math.max(0, rawDiff - grace);
  const fineAmount = Math.round(chargeableDays * rate * 100) / 100;

  return {
    daysLate: rawDiff,
    chargeableDays,
    fineAmount: fineAmount === 0 ? 0 : fineAmount,
  };
}

export interface ScannableBook {
  id: string;
  title: string;
  author?: string | null;
  barcode?: string | null;
  available_copies?: number;
}

export interface ScannableIssue {
  id: string;
  book_id: string;
  status: string;
  due_date?: string | null;
  issue_date?: string;
}

/**
 * Resolves a scanned or hand-typed barcode to a book in the tenant's catalog.
 */
export function resolveScannedBook<T extends ScannableBook>(
  books: T[],
  rawCode: string
): T | null {
  const code = normalizeBarcodeInput(rawCode);
  if (!code) return null;
  return books.find((b) => normalizeBarcodeInput(b.barcode) === code) || null;
}

/**
 * Resolves a scanned barcode on the Return screen into active ("Issued") candidate
 * issues. Never guesses when multiple copies of the same title are out.
 */
export function resolveScannedReturnCandidates<
  TBook extends ScannableBook,
  TIssue extends ScannableIssue
>(
  books: TBook[],
  issues: TIssue[],
  rawCode: string
):
  | { status: "empty" }
  | { status: "not_found"; code: string }
  | { status: "no_active_issue"; book: TBook }
  | { status: "single"; book: TBook; issue: TIssue }
  | { status: "multiple"; book: TBook; issues: TIssue[] } {
  const code = normalizeBarcodeInput(rawCode);
  if (!code) return { status: "empty" };

  const book = resolveScannedBook(books, code);
  if (!book) return { status: "not_found", code };

  const active = issues.filter(
    (i) => i.book_id === book.id && i.status === "Issued"
  );

  if (active.length === 0) {
    return { status: "no_active_issue", book };
  }
  if (active.length === 1) {
    return { status: "single", book, issue: active[0] };
  }
  return { status: "multiple", book, issues: active };
}
