import {
  REVIEW_FUND,
  type DonationItem,
  type DonorFrequency,
  type DonorItem,
  type FundItem,
  type ReviewRow,
} from "@/lib/fund-utils";

export interface ZakatReportTotalsSummary {
  activeCount: number;
  voidCount: number;
  totalAmount: number;
  monthlyAmount: number;
  annualAmount: number;
  oneTimeAmount: number;
}

export interface OverviewLedgerEntryLike {
  id: string;
  fund_id: string;
  income: boolean;
  source?: string;
  date: string;
  voucher_no: string;
  amount: number;
  status?: string;
  reason?: string;
  donor_id?: string;
}

export interface OverviewJournalLegLike {
  fund_id: string;
  type: string;
  delta: number;
  amount?: number;
}

export interface FundReviewTotals {
  total_collected: number;
  total_expense: number;
  journal_in: number;
  journal_out: number;
  net_movement: number;
  current_balance: number;
  donations_count: number;
  unique_donors_count: number;
}

export interface ZakatFundBreakdownItem {
  id: string;
  name: string;
  total: number;
  expense: number;
  journalIn: number;
  journalOut: number;
  netMovement: number;
  netBalance: number;
  count: number;
  category: string;
  color: string;
}

export interface ZakatReportStatsResult {
  grandTotal: number;
  totalExpense: number;
  totalJournalIn: number;
  totalJournalOut: number;
  totalMovement: number;
  netBalance: number;
  totalDonors: number;
  totalCollectionsCount: number;
  fundBreakdown: ZakatFundBreakdownItem[];
  donorTypeStats: {
    monthly: { count: number; collected: number };
    annual: { count: number; collected: number };
    oneTime: { count: number; collected: number };
  };
  recentDonations: DonationItem[];
  feeCollectionTotal?: number;
}

const roundMoney = (n: number) => Math.round(n * 100) / 100;

/**
 * Normalizes any donor frequency/member type label (English or Bengali)
 * into canonical `"Monthly" | "Annual" | "OneTime"`.
 */
export function normalizeDonorType(rawType?: string | null): DonorFrequency {
  if (!rawType) return "OneTime";
  const upper = String(rawType).trim().toUpperCase();
  if (upper.includes("MONTH") || upper.includes("মাসিক")) return "Monthly";
  if (
    upper.includes("ANNUAL") ||
    upper.includes("YEAR") ||
    upper.includes("LIFE") ||
    upper.includes("বাৎসরিক") ||
    upper.includes("বার্ষিক") ||
    upper.includes("আজীবন")
  ) {
    return "Annual";
  }
  return "OneTime";
}

/**
 * Returns true if a donation receipt has been voided and must be excluded
 * from active collection totals and counts.
 */
export function isDonationVoided(
  donation: (Pick<DonationItem, "status"> & { notes?: string }) | null | undefined,
): boolean {
  if (!donation) return false;
  if (String(donation.status || "").trim().toUpperCase() === "VOID") return true;
  return Boolean(donation.notes && String(donation.notes).includes("[VOID:"));
}

/**
 * Resolves the canonical donor frequency for a donation row, falling back to an
 * optional donor directory map when `donors.donor_type` was not embedded on the row.
 */
export function resolveDonationDonorType(
  donation: Pick<DonationItem, "donor_id" | "donors">,
  donorTypeById?: Map<string, DonorFrequency> | Record<string, DonorFrequency>,
): DonorFrequency {
  const embedded = donation.donors?.donor_type;
  if (embedded) return normalizeDonorType(embedded);
  const id = donation.donor_id || donation.donors?.id || "";
  if (id && donorTypeById) {
    const lookedUp =
      donorTypeById instanceof Map ? donorTypeById.get(id) : donorTypeById[id];
    if (lookedUp) return normalizeDonorType(lookedUp);
  }
  return "OneTime";
}

/**
 * Computes active (non-VOID) totals and donor-type subtotals for a list of
 * filtered or unfiltered donation rows on the Zakat & Fund Reports page.
 * Every active row maps to strictly one of Monthly, Annual, or OneTime so
 * `monthlyAmount + annualAmount + oneTimeAmount === totalAmount` always holds.
 */
export function summarizeZakatReportDonations(
  donations: DonationItem[],
  donorTypeById?: Map<string, DonorFrequency> | Record<string, DonorFrequency>,
): ZakatReportTotalsSummary {
  let activeCount = 0;
  let voidCount = 0;
  let totalAmount = 0;
  let monthlyAmount = 0;
  let annualAmount = 0;
  let oneTimeAmount = 0;

  for (const d of donations) {
    if (isDonationVoided(d)) {
      voidCount += 1;
      continue;
    }

    const amount = Number(d.amount) || 0;
    const donorType = resolveDonationDonorType(d, donorTypeById);

    activeCount += 1;
    totalAmount = roundMoney(totalAmount + amount);

    if (donorType === "Monthly") {
      monthlyAmount = roundMoney(monthlyAmount + amount);
    } else if (donorType === "Annual") {
      annualAmount = roundMoney(annualAmount + amount);
    } else {
      oneTimeAmount = roundMoney(oneTimeAmount + amount);
    }
  }

  return {
    activeCount,
    voidCount,
    totalAmount,
    monthlyAmount,
    annualAmount,
    oneTimeAmount,
  };
}

/**
 * Single-source fund overview aggregator matching `lib/finance/statement.ts` (`periodLines`):
 *   - `total_collected`: strictly active ledger income entries (donations, fees, mahfil) — NO journal legs.
 *   - `total_expense`:   strictly active ledger expense entries (expenses, bazar) — NO journal legs.
 *   - `journal_in` / `journal_out` / `net_movement`: separate treasury journal movements (transfers, openings, loans, adjustments).
 *   - `current_balance = total_collected - total_expense + net_movement`.
 */
export function aggregateFundOverview(params: {
  funds: FundItem[];
  entries: OverviewLedgerEntryLike[];
  legs: OverviewJournalLegLike[];
}): {
  funds: FundItem[];
  review: ReviewRow[];
  reviewTotals: FundReviewTotals;
} {
  const review: ReviewRow[] = [];
  const groups = new Map(
    params.funds.map((f) => [
      f.id,
      { income: 0, expense: 0, count: 0, donors: new Set<string>() },
    ]),
  );
  const reviewBucket = {
    income: 0,
    expense: 0,
    count: 0,
    donors: new Set<string>(),
  };

  for (const e of params.entries) {
    const g = groups.get(e.fund_id);
    if (!g || e.reason) {
      review.push({
        id: e.id,
        kind: e.income ? "donation" : e.source === "bazar" ? "bazar" : "expense",
        date: e.date,
        voucher: e.voucher_no,
        amount: e.amount,
        reason:
          (e.status === "VOID" ? "বাতিল · " : "") +
          (e.reason || REVIEW_FUND.name),
      });
      if (e.status !== "VOID") {
        if (e.income) {
          reviewBucket.income = roundMoney(reviewBucket.income + e.amount);
          reviewBucket.count += 1;
          reviewBucket.donors.add(e.donor_id || e.voucher_no || e.id);
        } else {
          reviewBucket.expense = roundMoney(reviewBucket.expense + e.amount);
        }
      }
      continue;
    }
    if (e.status === "VOID") continue;
    if (e.income) {
      g.income = roundMoney(g.income + e.amount);
      g.count += 1;
      g.donors.add(e.donor_id || e.voucher_no || e.id);
    } else {
      g.expense = roundMoney(g.expense + e.amount);
    }
  }

  const movement = new Map<string, number>();
  const journalIn = new Map<string, number>();
  const journalOut = new Map<string, number>();
  for (const leg of params.legs) {
    movement.set(leg.fund_id, roundMoney((movement.get(leg.fund_id) || 0) + leg.delta));
    if (leg.type === "JOURNAL_IN" && leg.delta > 0) {
      journalIn.set(leg.fund_id, roundMoney((journalIn.get(leg.fund_id) || 0) + leg.delta));
    } else if (leg.type === "JOURNAL_OUT") {
      journalOut.set(
        leg.fund_id,
        roundMoney((journalOut.get(leg.fund_id) || 0) + Number(leg.amount || Math.abs(leg.delta))),
      );
    }
  }

  const funds = params.funds.map((f) => {
    const g = groups.get(f.id)!;
    const jIn = roundMoney(journalIn.get(f.id) || 0);
    const jOut = roundMoney(journalOut.get(f.id) || 0);
    const netMove = roundMoney(movement.get(f.id) || 0);
    return {
      ...f,
      total_collected: roundMoney(g.income),
      total_expense: roundMoney(g.expense),
      journal_in: jIn,
      journal_out: jOut,
      net_movement: netMove,
      current_balance: roundMoney(g.income - g.expense + netMove),
      donations_count: g.count,
      unique_donors_count: g.donors.size,
    };
  });

  const revJIn = roundMoney(journalIn.get(REVIEW_FUND.id) || 0);
  const revJOut = roundMoney(journalOut.get(REVIEW_FUND.id) || 0);
  const revMove = roundMoney(movement.get(REVIEW_FUND.id) || 0);
  const reviewTotals: FundReviewTotals = {
    total_collected: roundMoney(reviewBucket.income),
    total_expense: roundMoney(reviewBucket.expense),
    journal_in: revJIn,
    journal_out: revJOut,
    net_movement: revMove,
    current_balance: roundMoney(reviewBucket.income - reviewBucket.expense + revMove),
    donations_count: reviewBucket.count,
    unique_donors_count: reviewBucket.donors.size,
  };

  return { funds, review, reviewTotals };
}

/**
 * Single-source Zakat & Fund Report statistics aggregator.
 * Guarantees mutual consistency across:
 *   - Header total collection (`grandTotal`)
 *   - Donor-type cards (`monthly + annual + oneTime === grandTotal`)
 *   - Per-fund breakdown table (`sum(total) === grandTotal`, `sum(expense) === totalExpense`,
 *     `sum(netMovement) === totalMovement`, `sum(netBalance) === netBalance === grandTotal - totalExpense + totalMovement`)
 *   - Collection log active totals (`summarizeZakatReportDonations(incomeDonations)`).
 */
export function aggregateZakatReportStats(params: {
  funds: FundItem[];
  entries: OverviewLedgerEntryLike[];
  legs: OverviewJournalLegLike[];
  donors: DonorItem[];
  incomeDonations: DonationItem[];
}): ZakatReportStatsResult {
  // FOLLOWUP137 Part A: Student fee receipts (`source === "fee"`) belong to fee collections
  // and fund ledgers, NOT the donation audit. Exclude them from donation totals and rows.
  const donationScopeEntries = params.entries.filter(
    (e) => !(e.income && e.source === "fee"),
  );
  const feeCollectionTotal = roundMoney(
    params.entries
      .filter((e) => e.income && e.source === "fee" && e.status !== "VOID")
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
  );
  const donationRows = params.incomeDonations.filter(
    (d) => (d as DonationItem & { source?: string }).source !== "fee",
  );

  const overview = aggregateFundOverview({
    funds: params.funds,
    entries: donationScopeEntries,
    legs: params.legs,
  });

  const fundBreakdown: ZakatFundBreakdownItem[] = overview.funds.map((f) => ({
    id: f.id,
    name: f.name,
    total: Number(f.total_collected || 0),
    expense: Number(f.total_expense || 0),
    journalIn: Number(f.journal_in || 0),
    journalOut: Number(f.journal_out || 0),
    netMovement: Number(f.net_movement || 0),
    netBalance: Number(f.current_balance || 0),
    count: Number(f.donations_count || 0),
    category: f.category,
    color: f.color || "emerald",
  }));

  const rev = overview.reviewTotals;
  if (
    rev.total_collected !== 0 ||
    rev.total_expense !== 0 ||
    rev.journal_in !== 0 ||
    rev.journal_out !== 0 ||
    rev.donations_count > 0
  ) {
    fundBreakdown.push({
      id: REVIEW_FUND.id,
      name: REVIEW_FUND.name,
      total: rev.total_collected,
      expense: rev.total_expense,
      journalIn: rev.journal_in,
      journalOut: rev.journal_out,
      netMovement: rev.net_movement,
      netBalance: rev.current_balance,
      count: rev.donations_count,
      category: "Other",
      color: "amber",
    });
  }

  const donorTypeMap = new Map<string, DonorFrequency>(
    params.donors.map((d) => [d.id, normalizeDonorType(d.donor_type)]),
  );

  const summary = summarizeZakatReportDonations(donationRows, donorTypeMap);

  const monthlyDonorSet = new Set<string>();
  const annualDonorSet = new Set<string>();
  const oneTimeDonorSet = new Set<string>();

  for (const d of donationRows) {
    if (isDonationVoided(d)) continue;
    const dtype = resolveDonationDonorType(d, donorTypeMap);
    const donorKey = d.donor_id || d.receipt_no || d.id;
    if (!donorKey) continue;
    if (dtype === "Monthly") monthlyDonorSet.add(donorKey);
    else if (dtype === "Annual") annualDonorSet.add(donorKey);
    else oneTimeDonorSet.add(donorKey);
  }

  const regMonthly = params.donors.filter(
    (d) => normalizeDonorType(d.donor_type) === "Monthly",
  ).length;
  const regAnnual = params.donors.filter(
    (d) => normalizeDonorType(d.donor_type) === "Annual",
  ).length;
  const regOneTime = params.donors.filter(
    (d) => normalizeDonorType(d.donor_type) === "OneTime",
  ).length;

  const allUniqueDonorKeys = new Set<string>([
    ...monthlyDonorSet,
    ...annualDonorSet,
    ...oneTimeDonorSet,
  ]);

  const grandTotal = roundMoney(
    fundBreakdown.reduce((sum, f) => sum + f.total, 0),
  );
  const totalExpense = roundMoney(
    fundBreakdown.reduce((sum, f) => sum + f.expense, 0),
  );
  const totalJournalIn = roundMoney(
    fundBreakdown.reduce((sum, f) => sum + f.journalIn, 0),
  );
  const totalJournalOut = roundMoney(
    fundBreakdown.reduce((sum, f) => sum + f.journalOut, 0),
  );
  const totalMovement = roundMoney(
    fundBreakdown.reduce((sum, f) => sum + f.netMovement, 0),
  );
  const netBalance = roundMoney(
    fundBreakdown.reduce((sum, f) => sum + f.netBalance, 0),
  );

  return {
    grandTotal,
    totalExpense,
    totalJournalIn,
    totalJournalOut,
    totalMovement,
    netBalance,
    totalDonors: Math.max(params.donors.length, allUniqueDonorKeys.size),
    totalCollectionsCount: summary.activeCount,
    fundBreakdown,
    donorTypeStats: {
      monthly: {
        count: Math.max(regMonthly, monthlyDonorSet.size),
        collected: summary.monthlyAmount,
      },
      annual: {
        count: Math.max(regAnnual, annualDonorSet.size),
        collected: summary.annualAmount,
      },
      oneTime: {
        count: Math.max(regOneTime, oneTimeDonorSet.size),
        collected: summary.oneTimeAmount,
      },
    },
    recentDonations: donationRows.slice(0, 10),
    feeCollectionTotal,
  };
}
