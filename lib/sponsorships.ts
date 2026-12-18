export type SponsorshipStatus = "active" | "paused" | "ended";

export interface SponsorshipRow {
  id: string;
  madrasa_id: string;
  donor_id: string;
  student_id: string;
  monthly_amount: number;
  start_date: string; // YYYY-MM-DD
  end_date: string | null;
  status: SponsorshipStatus;
  notes?: string | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SponsorshipDonationLink {
  id: string;
  sponsorship_id: string | null;
  donor_id?: string | null;
  amount: number;
  donation_date: string; // YYYY-MM-DD
  receipt_no?: string | null;
  fund_name?: string | null;
  status?: string | null;
}

export interface SponsorshipFinancials {
  monthsStarted: number;
  expected: number;
  paid: number;
  due: number;
  thisMonthExpected: number;
  thisMonthPaid: number;
  thisMonthDue: number;
}

export interface SponsorshipWithDetails extends SponsorshipRow {
  donor_name: string;
  donor_phone: string;
  donor_address: string;
  student_name: string;
  student_roll: string;
  class_name: string;
  financials: SponsorshipFinancials;
}

export interface OrphanStudentSummary {
  id: string;
  name: string;
  roll_number: string;
  class_id: string;
  class_name: string;
  father_name: string;
  has_active_sponsorship: boolean;
}

export interface SponsorshipWorkspaceSummary {
  totalOrphans: number;
  sponsoredOrphans: number;
  unsponsoredOrphans: number;
  thisMonthExpected: number;
  thisMonthPaid: number;
  thisMonthDue: number;
  totalExpected: number;
  totalPaid: number;
  totalDue: number;
}

export interface DonorSponsorshipStatement {
  donor_id: string;
  donor_name: string;
  donor_phone: string;
  donor_address: string;
  activeCount: number;
  totalMonthlyCommitment: number;
  totalExpected: number;
  totalPaid: number;
  totalDue: number;
  sponsorships: SponsorshipWithDetails[];
}

export const SPONSORSHIP_STATUS_LABELS_BN: Record<SponsorshipStatus, string> = {
  active: "সক্রিয়",
  paused: "বিরতিতে",
  ended: "সমাপ্ত",
};

export const ROUND18_MIGRATION_FILENAME = "supabase_round18_sponsorships_migration.sql";

export const ROUND18_MISSING_TABLE_MSG =
  `এতিম স্পনসর (কাফিল) টেবিল তৈরি হয়নি। প্রথমে Round 18 মাইগ্রেশন (${ROUND18_MIGRATION_FILENAME}) প্রয়োগ করুন।`;

export function isMissingSponsorshipTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || "").trim();
  const msg = String(err.message || err.details || err.hint || "").toLowerCase();
  if (code === "42P01" || code === "PGRST205") {
    return msg.includes("sponsorship") || msg.includes("schema cache") || msg === "";
  }
  if (code === "42703" || code === "PGRST204") {
    return msg.includes("sponsorship_id") || msg.includes("sponsorships");
  }
  return (
    (msg.includes("sponsorships") || msg.includes("sponsorship_id")) &&
    (msg.includes("does not exist") ||
      msg.includes("could not find") ||
      msg.includes("schema cache"))
  );
}

/**
 * Determines whether a student is marked as an orphan (এতিম).
 * Supports both the student profile metadata `is_orphan` boolean flag
 * and the `student_category === "ORPHAN"` convention used by fee structures.
 */
export function isOrphanStudent(
  student: { is_orphan?: boolean | null; student_category?: string | null } | null | undefined,
  profile?: { is_orphan?: boolean | null; student_category?: string | null } | null,
): boolean {
  if (Boolean(profile?.is_orphan) || Boolean(student?.is_orphan)) return true;
  const cat = String(
    profile?.student_category || student?.student_category || "",
  )
    .trim()
    .toUpperCase();
  return cat === "ORPHAN";
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number } | null {
  const m = String(dateStr || "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/**
 * Counts how many monthly billing periods have started from `startDate`
 * up to `asOfDate` (or `endDate` if ended earlier).
 *
 * Starting assumption (v1): a started calendar month counts as due.
 * - start=2026-10-15, asOf=2026-10-20 => 1 period (Oct)
 * - start=2026-10-15, asOf=2026-12-02 => 3 periods (Oct, Nov, Dec)
 * - start=2026-12-15, asOf=2026-12-02 => 0 periods (not yet started)
 * - start=2026-01-10, end=2026-03-05, asOf=2026-12-02 => 3 periods (Jan, Feb, Mar)
 */
export function countStartedMonthlyPeriods(
  startDate: string,
  asOfDate: string,
  endDate?: string | null,
): number {
  const start = parseIsoDateParts(startDate);
  const asOf = parseIsoDateParts(asOfDate);
  if (!start || !asOf) return 0;

  let effectiveEndStr = asOfDate.slice(0, 10);
  if (endDate) {
    const endParsed = parseIsoDateParts(endDate);
    if (endParsed) {
      const endNorm = endDate.slice(0, 10);
      if (endNorm < effectiveEndStr) {
        effectiveEndStr = endNorm;
      }
    }
  }

  const startNorm = startDate.slice(0, 10);
  if (effectiveEndStr < startNorm) return 0;

  const eff = parseIsoDateParts(effectiveEndStr)!;
  const diffMonths = (eff.year - start.year) * 12 + (eff.month - start.month);
  return Math.max(0, diffMonths + 1);
}

const EXCLUDED_SPONSORSHIP_DONATION_STATUSES = new Set([
  "VOID",
  "PENDING",
  "REJECTED",
  "FAILED",
]);

/**
 * Computes expected, paid, and due amounts for a sponsorship (overall + current month).
 * Voided/pending/rejected/failed donations and donations dated before `start_date` are excluded.
 * Paused sponsorships stop accruing expected months after `end_date` / `updated_at`.
 * Overpayment clamps due to 0.
 */
export function computeSponsorshipFinancials(
  sponsorship: Pick<SponsorshipRow, "id" | "monthly_amount" | "start_date" | "end_date" | "status"> & {
    updated_at?: string | null;
  },
  linkedDonations: SponsorshipDonationLink[],
  asOfDate: string,
): SponsorshipFinancials {
  const monthlyAmount = Math.max(0, Number(sponsorship.monthly_amount) || 0);
  const pausedCutoff =
    sponsorship.status === "paused"
      ? sponsorship.end_date ||
        (sponsorship.updated_at ? String(sponsorship.updated_at).slice(0, 10) : null)
      : null;
  const effectiveEnd =
    sponsorship.status === "paused" ? pausedCutoff : sponsorship.end_date || null;
  const monthsStarted = countStartedMonthlyPeriods(
    sponsorship.start_date,
    asOfDate,
    effectiveEnd,
  );
  const expected = round2(monthlyAmount * monthsStarted);

  const startNorm = String(sponsorship.start_date || "").slice(0, 10);
  const validDonations = (linkedDonations || []).filter((d) => {
    if (String(d.sponsorship_id || "") !== String(sponsorship.id)) return false;
    const status = String(d.status || "COMPLETED").trim().toUpperCase();
    if (EXCLUDED_SPONSORSHIP_DONATION_STATUSES.has(status)) return false;
    const dDate = String(d.donation_date || "").slice(0, 10);
    if (startNorm && dDate && dDate < startNorm) return false;
    return true;
  });

  const paid = round2(
    validDonations.reduce((sum, d) => sum + Math.max(0, Number(d.amount) || 0), 0),
  );
  const due = round2(Math.max(0, expected - paid));

  // Current month expected / paid / due
  const currentMonthPrefix = String(asOfDate || "").slice(0, 7); // YYYY-MM
  const startMonthPrefix = String(sponsorship.start_date || "").slice(0, 7);
  const endMonthPrefix = effectiveEnd ? String(effectiveEnd).slice(0, 7) : null;

  const isStartedByNow =
    Boolean(currentMonthPrefix) &&
    String(sponsorship.start_date || "").slice(0, 10) <= String(asOfDate || "").slice(0, 10);
  const isActiveInCurrentMonth =
    isStartedByNow &&
    sponsorship.status === "active" &&
    startMonthPrefix <= currentMonthPrefix &&
    (!endMonthPrefix || endMonthPrefix >= currentMonthPrefix);

  const thisMonthExpected = isActiveInCurrentMonth ? round2(monthlyAmount) : 0;
  const thisMonthPaid = round2(
    validDonations
      .filter((d) => String(d.donation_date || "").slice(0, 7) === currentMonthPrefix)
      .reduce((sum, d) => sum + Math.max(0, Number(d.amount) || 0), 0),
  );
  const thisMonthDue = round2(Math.max(0, thisMonthExpected - thisMonthPaid));

  return {
    monthsStarted,
    expected,
    paid,
    due,
    thisMonthExpected,
    thisMonthPaid,
    thisMonthDue,
  };
}

/**
 * Computes workspace-level summary cards from orphan students and sponsorships.
 */
export function computeSponsorshipWorkspaceSummary(
  orphans: OrphanStudentSummary[],
  sponsorships: SponsorshipWithDetails[],
): SponsorshipWorkspaceSummary {
  const activeStudentIds = new Set(
    sponsorships.filter((s) => s.status === "active").map((s) => s.student_id),
  );
  const totalOrphans = orphans.length;
  const sponsoredOrphans = orphans.filter((o) => activeStudentIds.has(o.id)).length;
  const unsponsoredOrphans = Math.max(0, totalOrphans - sponsoredOrphans);

  let thisMonthExpected = 0;
  let thisMonthPaid = 0;
  let thisMonthDue = 0;
  let totalExpected = 0;
  let totalPaid = 0;
  let totalDue = 0;

  for (const s of sponsorships) {
    thisMonthExpected += s.financials.thisMonthExpected;
    thisMonthPaid += s.financials.thisMonthPaid;
    thisMonthDue += s.financials.thisMonthDue;
    totalExpected += s.financials.expected;
    totalPaid += s.financials.paid;
    totalDue += s.financials.due;
  }

  return {
    totalOrphans,
    sponsoredOrphans,
    unsponsoredOrphans,
    thisMonthExpected: round2(thisMonthExpected),
    thisMonthPaid: round2(thisMonthPaid),
    thisMonthDue: round2(thisMonthDue),
    totalExpected: round2(totalExpected),
    totalPaid: round2(totalPaid),
    totalDue: round2(totalDue),
  };
}

/**
 * Builds per-donor (কাফিল) printable statements.
 */
export function buildDonorStatements(
  sponsorships: SponsorshipWithDetails[],
): DonorSponsorshipStatement[] {
  const byDonor = new Map<string, DonorSponsorshipStatement>();
  for (const s of sponsorships) {
    let stmt = byDonor.get(s.donor_id);
    if (!stmt) {
      stmt = {
        donor_id: s.donor_id,
        donor_name: s.donor_name,
        donor_phone: s.donor_phone,
        donor_address: s.donor_address,
        activeCount: 0,
        totalMonthlyCommitment: 0,
        totalExpected: 0,
        totalPaid: 0,
        totalDue: 0,
        sponsorships: [],
      };
      byDonor.set(s.donor_id, stmt);
    }
    stmt.sponsorships.push(s);
    if (s.status === "active") {
      stmt.activeCount += 1;
      stmt.totalMonthlyCommitment = round2(
        stmt.totalMonthlyCommitment + Number(s.monthly_amount || 0),
      );
    }
    stmt.totalExpected = round2(stmt.totalExpected + s.financials.expected);
    stmt.totalPaid = round2(stmt.totalPaid + s.financials.paid);
    stmt.totalDue = round2(stmt.totalDue + s.financials.due);
  }
  return Array.from(byDonor.values()).sort((a, b) =>
    a.donor_name.localeCompare(b.donor_name, "bn"),
  );
}

/**
 * Suggests the Lillah fund by default for orphan sponsorship payments,
 * falling back to the first available fund.
 */
export function suggestDefaultSponsorshipFund<
  T extends { id: string; name: string; code?: string | null },
>(funds: T[]): T | null {
  if (!Array.isArray(funds) || funds.length === 0) return null;
  const lillah = funds.find((f) =>
    /লিল্লাহ|lillah/i.test(`${f.name || ""} ${f.id || ""} ${f.code || ""}`),
  );
  return lillah || funds[0];
}
