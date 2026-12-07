import { describe, it, expect } from "vitest";
import {
  boardingCharge,
  classifyBoardingCategory,
  matchesBoardingReportFilter,
} from "@/lib/finance/boarding-charges";

describe("FOLLOWUP100 — Canonical Boarding Category Classifier", () => {
  it("classifies all Lillah variants to LILLAH", () => {
    const lillahVariants = [
      "লিল্লাহ বোর্ডিং",
      "লিল্লাহ বোর্ডিং (ফ্রি)",
      "লিল্লাহ বোর্ডিং (বিনামূল্যে খাবার)",
      "লিল্লাহ",
      "  লিল্লাহ বোর্ডিং  ",
      "Lillah",
      "LILLAH",
      "lillah boarding",
    ];
    for (const v of lillahVariants) {
      expect(classifyBoardingCategory(v)).toBe("LILLAH");
    }
  });

  it("classifies all Half-Free variants to HALF", () => {
    const halfVariants = [
      "হাফ-ফ্রি",
      "হাফ ফ্রি",
      "হাফ-ফ্রি বোর্ডিং",
      "হাফ-ফ্রি বোর্ডিং (৫০% ছাড়)",
      "হাফ",
      "half",
      "HALF-FREE",
      "Half Free Boarding",
    ];
    for (const v of halfVariants) {
      expect(classifyBoardingCategory(v)).toBe("HALF");
    }
  });

  it("classifies non-residential and admission day-care variants to NON_RESIDENTIAL", () => {
    const nonResVariants = [
      "অনাবাসিক",
      "অনাবাসিক (বাসা থেকে আসা-যাওয়া)",
      "NON_RESIDENTIAL",
      "non-residential",
      "non residential",
      "ডে-কেয়ার",
      "ডে-কেয়ার",
      "day-care",
    ];
    for (const v of nonResVariants) {
      expect(classifyBoardingCategory(v)).toBe("NON_RESIDENTIAL");
    }
  });

  it("classifies standard paying, empty, null, undefined, and unknown values to PAYING", () => {
    const payingVariants = [
      "সাধারণ পেইং",
      "সাধারণ পেইং বোর্ডিং",
      "PAYING",
      "standard",
      "",
      "   ",
      null,
      undefined,
      "অজানা ক্যাটাগরি",
    ];
    for (const v of payingVariants) {
      expect(classifyBoardingCategory(v)).toBe("PAYING");
    }
  });
});

describe("FOLLOWUP100 — boardingCharge Discounts & Poisha Rounding", () => {
  it("applies 100% discount for all Lillah variants including form-saved 'লিল্লাহ বোর্ডিং'", () => {
    expect(boardingCharge(150000, "লিল্লাহ বোর্ডিং")).toEqual({
      gross_amount: 1500,
      discount_amount: 1500,
      bill_amount: 0,
    });
    expect(boardingCharge(150000, "লিল্লাহ বোর্ডিং (ফ্রি)")).toEqual({
      gross_amount: 1500,
      discount_amount: 1500,
      bill_amount: 0,
    });
    expect(boardingCharge(150000, "লিল্লাহ")).toEqual({
      gross_amount: 1500,
      discount_amount: 1500,
      bill_amount: 0,
    });
  });

  it("applies 50% discount with exact poisha rounding for all Half variants", () => {
    expect(boardingCharge(150000, "হাফ-ফ্রি")).toEqual({
      gross_amount: 1500,
      discount_amount: 750,
      bill_amount: 750,
    });
    expect(boardingCharge(150000, "হাফ ফ্রি")).toEqual({
      gross_amount: 1500,
      discount_amount: 750,
      bill_amount: 750,
    });
    // Odd poisha rounding preserved: Math.round(3 / 2) = 2
    expect(boardingCharge(3, "হাফ-ফ্রি")).toEqual({
      gross_amount: 0.03,
      discount_amount: 0.02,
      bill_amount: 0.01,
    });
    expect(boardingCharge(3, "Half-Free")).toEqual({
      gross_amount: 0.03,
      discount_amount: 0.02,
      bill_amount: 0.01,
    });
  });

  it("applies 0 discount for PAYING and NON_RESIDENTIAL", () => {
    expect(boardingCharge(125050, "সাধারণ পেইং")).toEqual({
      gross_amount: 1250.5,
      discount_amount: 0,
      bill_amount: 1250.5,
    });
    expect(boardingCharge(50000, "অনাবাসিক")).toEqual({
      gross_amount: 500,
      discount_amount: 0,
      bill_amount: 500,
    });
    expect(boardingCharge(50000, "")).toEqual({
      gross_amount: 500,
      discount_amount: 0,
      bill_amount: 500,
    });
  });
});

describe("FOLLOWUP100 — Monthly Boarding Meal Report Category Filter", () => {
  const sampleStudents = [
    { id: "s1", boarding_type: "লিল্লাহ বোর্ডিং", is_boarding: true },
    { id: "s2", boarding_type: "লিল্লাহ বোর্ডিং (ফ্রি)", is_boarding: true },
    { id: "s3", boarding_type: "লিল্লাহ", is_boarding: true },
    { id: "s4", boarding_type: "হাফ-ফ্রি", is_boarding: true },
    { id: "s5", boarding_type: "হাফ ফ্রি", is_boarding: true },
    { id: "s6", boarding_type: "সাধারণ পেইং", is_boarding: true },
    { id: "s7", boarding_type: "অনাবাসিক", is_boarding: false },
  ];

  it("includes form-saved 'লিল্লাহ বোর্ডিং' and all Lillah variants under LILLAH filter", () => {
    const lillah = sampleStudents.filter((s) => matchesBoardingReportFilter(s, "LILLAH"));
    expect(lillah.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("filters HALF, PAYING, NON_RESIDENTIAL, BOARDING_ONLY, and ALL accurately", () => {
    expect(
      sampleStudents.filter((s) => matchesBoardingReportFilter(s, "HALF")).map((s) => s.id)
    ).toEqual(["s4", "s5"]);

    expect(
      sampleStudents.filter((s) => matchesBoardingReportFilter(s, "PAYING")).map((s) => s.id)
    ).toEqual(["s6"]);

    expect(
      sampleStudents
        .filter((s) => matchesBoardingReportFilter(s, "NON_RESIDENTIAL"))
        .map((s) => s.id)
    ).toEqual(["s7"]);

    expect(
      sampleStudents
        .filter((s) => matchesBoardingReportFilter(s, "BOARDING_ONLY"))
        .map((s) => s.id)
    ).toEqual(["s1", "s2", "s3", "s4", "s5", "s6"]);

    expect(
      sampleStudents.filter((s) => matchesBoardingReportFilter(s, "ALL")).map((s) => s.id)
    ).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  });
});
