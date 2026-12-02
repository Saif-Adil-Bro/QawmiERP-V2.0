import { describe, expect, it } from "vitest";
import type { DonationItem } from "@/lib/fund-utils";
import {
  isDonationVoided,
  summarizeZakatReportDonations,
} from "@/lib/zakat-report-totals";

describe("zakat report filtered totals (FOLLOWUP52)", () => {
  it("excludes VOID donations from all totals and activeCount while keeping non-void totals exact", () => {
    const donations: DonationItem[] = [
      {
        id: "d-1",
        amount: 5000,
        donation_date: "2026-04-01",
        receipt_no: "ZR-001",
        status: "COMPLETED",
        donors: { name: "মাসিক দাতা", donor_type: "Monthly" },
      },
      {
        id: "d-2",
        amount: 15000,
        donation_date: "2026-04-02",
        receipt_no: "ZR-002",
        status: "COMPLETED",
        donors: { name: "বার্ষিক দাতা", donor_type: "Annual" },
      },
      {
        id: "d-3",
        amount: 6305,
        donation_date: "2026-04-03",
        receipt_no: "ZR-003",
        donors: { name: "এককালীন দাতা", donor_type: "OneTime" },
      },
      {
        id: "d-void-pos",
        amount: 100,
        donation_date: "2026-04-04",
        receipt_no: "POS-B42AC1FC",
        status: "VOID",
        donors: { name: "ক্যান্টিন বিক্রয়" },
      },
      {
        id: "d-void-monthly",
        amount: 2500,
        donation_date: "2026-04-05",
        receipt_no: "ZR-004",
        status: "VOID",
        donors: { name: "বাতিল মাসিক দাতা", donor_type: "Monthly" },
      },
      {
        id: "d-void-annual",
        amount: 8000,
        donation_date: "2026-04-06",
        receipt_no: "ZR-005",
        status: "VOID",
        donors: { name: "বাতিল বার্ষিক দাতা", donor_type: "Annual" },
      },
    ];

    const summary = summarizeZakatReportDonations(donations);

    expect(summary).toEqual({
      activeCount: 3,
      voidCount: 3,
      totalAmount: 26305,
      monthlyAmount: 5000,
      annualAmount: 15000,
      oneTimeAmount: 6305,
    });
  });

  it("returns zero totals and zero activeCount when all filtered donations are VOID", () => {
    const onlyVoid: DonationItem[] = [
      {
        id: "v-1",
        amount: 100,
        donation_date: "2026-04-04",
        receipt_no: "POS-B42AC1FC",
        status: "VOID",
        donors: { name: "দোকান বিক্রয়", donor_type: "OneTime" },
      },
      {
        id: "v-2",
        amount: 1200,
        donation_date: "2026-04-05",
        status: "VOID",
        donors: { name: "দাতা ২", donor_type: "Monthly" },
      },
    ];

    const summary = summarizeZakatReportDonations(onlyVoid);

    expect(summary).toEqual({
      activeCount: 0,
      voidCount: 2,
      totalAmount: 0,
      monthlyAmount: 0,
      annualAmount: 0,
      oneTimeAmount: 0,
    });
  });

  it("detects VOID status case-insensitively and treats missing/COMPLETED as active", () => {
    expect(isDonationVoided({ status: "VOID" })).toBe(true);
    expect(isDonationVoided({ status: "void" as DonationItem["status"] })).toBe(true);
    expect(isDonationVoided({ status: "COMPLETED" })).toBe(false);
    expect(isDonationVoided({})).toBe(false);
    expect(isDonationVoided(null)).toBe(false);
  });
});
