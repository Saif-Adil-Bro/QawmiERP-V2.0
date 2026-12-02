import type { DonationItem } from "@/lib/fund-utils";

export interface ZakatReportTotalsSummary {
  activeCount: number;
  voidCount: number;
  totalAmount: number;
  monthlyAmount: number;
  annualAmount: number;
  oneTimeAmount: number;
}

/**
 * Returns true if a donation receipt has been voided and must be excluded
 * from active collection totals and counts.
 */
export function isDonationVoided(
  donation: Pick<DonationItem, "status"> | null | undefined
): boolean {
  return String(donation?.status || "").trim().toUpperCase() === "VOID";
}

/**
 * Computes active (non-VOID) totals and donor-type subtotals for a list of
 * filtered or unfiltered donation rows on the Zakat & Fund Reports page.
 */
export function summarizeZakatReportDonations(
  donations: DonationItem[]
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
    const donorType = d.donors?.donor_type || "OneTime";

    activeCount += 1;
    totalAmount += amount;

    if (donorType === "Monthly") {
      monthlyAmount += amount;
    } else if (donorType === "Annual") {
      annualAmount += amount;
    } else if (donorType === "OneTime") {
      oneTimeAmount += amount;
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
