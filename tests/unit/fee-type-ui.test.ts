import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { FeeType } from "@/lib/fee-management";
import {
  isFeeTypeActive,
  countFeeTypesByStatus,
  buildToggleFeeTypeActivePayload,
  applyFeeTypeUpsert,
  applyFeeTypeRemoval,
  resolveDeleteFeeTypeOutcome,
  resolveToggleFeeTypeOutcome,
} from "@/lib/fee-type-ui";

const sampleFeeTypes: FeeType[] = [
  {
    id: "ft_tuition",
    name: "মাসিক বেতন (Monthly Tuition)",
    code: "MONTHLY",
    category: "ACADEMIC",
    frequency: "MONTHLY",
    default_amount: 1000,
    fund_id: "fund_general",
    fund_name: "সাধারণ ফান্ড",
    is_active: true,
    is_system: true,
  },
  {
    id: "ft_demo",
    name: "যাচাই কাস্টম খাত (Demo)",
    code: "CUSTOM",
    category: "OTHER",
    frequency: "ONETIME",
    default_amount: 500,
    fund_id: "fund_general",
    fund_name: "পুরোনো ফান্ড নাম",
    is_active: true,
    is_system: false,
  },
  {
    id: "ft_inactive",
    name: "পুরোনো ল্যাব ফি",
    code: "LAB",
    category: "ACADEMIC",
    frequency: "TERM",
    default_amount: 300,
    fund_id: "fund_general",
    fund_name: "সাধারণ ফান্ড",
    is_active: false,
  },
];

describe("FOLLOWUP67 — Fee-type UI state helpers & controls", () => {
  it("classifies active vs inactive fee types (treating undefined as active) and counts statuses accurately", () => {
    expect(isFeeTypeActive({ is_active: true })).toBe(true);
    expect(isFeeTypeActive({ is_active: undefined as unknown as boolean })).toBe(true);
    expect(isFeeTypeActive({ is_active: false })).toBe(false);

    expect(countFeeTypesByStatus(sampleFeeTypes)).toEqual({
      total: 3,
      active: 2,
      inactive: 1,
    });
  });

  it("builds toggle payload using canonical active fund name and flips is_active cleanly", () => {
    const funds = [
      { id: "fund_general", name: "সাধারণ ফান্ড", is_active: true },
      { id: "fund_lillah", name: "লিল্লাহ ফান্ড", is_active: true },
    ];

    const deactivatePayload = buildToggleFeeTypeActivePayload(sampleFeeTypes[1], funds);
    expect(deactivatePayload.id).toBe("ft_demo");
    expect(deactivatePayload.is_active).toBe(false);
    // Resolves stale fund_name ("পুরোনো ফান্ড নাম") to authoritative active fund catalog name
    expect(deactivatePayload.fund_id).toBe("fund_general");
    expect(deactivatePayload.fund_name).toBe("সাধারণ ফান্ড");

    const reactivatePayload = buildToggleFeeTypeActivePayload(sampleFeeTypes[2], funds);
    expect(reactivatePayload.id).toBe("ft_inactive");
    expect(reactivatePayload.is_active).toBe(true);
  });

  it("updates and removes fee types in place without mutating the source array", () => {
    const before = [...sampleFeeTypes];
    const toggled: FeeType = { ...sampleFeeTypes[1], is_active: false };
    const upserted = applyFeeTypeUpsert(before, toggled);

    expect(upserted).toHaveLength(3);
    expect(upserted[1].is_active).toBe(false);
    expect(before[1].is_active).toBe(true);

    const added: FeeType = {
      id: "ft_new",
      name: "কম্পিউটার ফি",
      code: "COMP",
      category: "ACADEMIC",
      frequency: "MONTHLY",
      default_amount: 250,
      fund_id: "fund_general",
      fund_name: "সাধারণ ফান্ড",
      is_active: true,
    };
    const withAdded = applyFeeTypeUpsert(upserted, added);
    expect(withAdded).toHaveLength(4);
    expect(withAdded[3].id).toBe("ft_new");

    const afterDelete = applyFeeTypeRemoval(withAdded, "ft_demo");
    expect(afterDelete.map((f) => f.id)).toEqual(["ft_tuition", "ft_inactive", "ft_new"]);
  });

  it("preserves FOLLOWUP66 server guard Bengali refusal errors verbatim without paraphrasing", () => {
    const systemRefusal =
      "সিস্টেম নির্ধারিত ফি খাত মুছে ফেলা যাবে না। প্রয়োজনে খাতটি নিষ্ক্রিয় করুন।";
    const billsRefusal =
      "এই ফি খাতে ইতিমধ্যে ১২টি বিল তৈরি রয়েছে, তাই এটি মুছে ফেলা যাবে না। প্রয়োজনে খাতটি নিষ্ক্রিয় করুন।";

    const resSystem = resolveDeleteFeeTypeOutcome({ error: systemRefusal }, sampleFeeTypes[0]);
    expect(resSystem).toEqual({
      ok: false,
      feedbackType: "error",
      feedbackText: systemRefusal,
    });

    const resBills = resolveDeleteFeeTypeOutcome({ error: billsRefusal }, sampleFeeTypes[0]);
    expect(resBills).toEqual({
      ok: false,
      feedbackType: "error",
      feedbackText: billsRefusal,
    });

    const resSuccess = resolveDeleteFeeTypeOutcome(
      { success: true, message: "ফি টাইপ মুছে ফেলা হয়েছে।" },
      sampleFeeTypes[1]
    );
    expect(resSuccess.ok).toBe(true);
    expect(resSuccess.feedbackType).toBe("success");
    expect(resSuccess.feedbackText).toBe("ফি টাইপ মুছে ফেলা হয়েছে।");
  });

  it("resolves toggle active/inactive outcomes for both success and error responses", () => {
    const okDeactivate = resolveToggleFeeTypeOutcome(
      {
        success: true,
        feeType: { ...sampleFeeTypes[1], is_active: false },
      },
      sampleFeeTypes[1],
      false
    );
    expect(okDeactivate.ok).toBe(true);
    expect(okDeactivate.updatedFeeType?.is_active).toBe(false);
    expect(okDeactivate.feedbackText).toContain("নিষ্ক্রিয়");

    const okReactivate = resolveToggleFeeTypeOutcome(
      {
        success: true,
        feeType: { ...sampleFeeTypes[2], is_active: true },
      },
      sampleFeeTypes[2],
      true
    );
    expect(okReactivate.ok).toBe(true);
    expect(okReactivate.updatedFeeType?.is_active).toBe(true);
    expect(okReactivate.feedbackText).toContain("সক্রিয়");

    const failedToggle = resolveToggleFeeTypeOutcome(
      { error: "এই কাজটি করার অনুমতি নেই।" },
      sampleFeeTypes[1],
      false
    );
    expect(failedToggle.ok).toBe(false);
    expect(failedToggle.feedbackText).toBe("এই কাজটি করার অনুমতি নেই।");
  });

  it("wires StructureClient.tsx to deleteFeeType, toggle active/inactive, and an in-app Bengali modal (no native confirm for fee types)", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/accounting/structure/StructureClient.tsx"),
      "utf8"
    );
    expect(src).toContain("deleteFeeType");
    expect(src).toContain("handleToggleTypeActive");
    expect(src).toContain("handleConfirmDeleteType");
    expect(src).toContain('data-testid="delete-fee-type-modal"');
    expect(src).toContain("নিষ্ক্রিয় করুন");
    expect(src).toContain("সক্রিয় করুন");
    expect(src).toContain("হ্যাঁ, মুছে ফেলুন");

    // Ensure handleConfirmDeleteType does not use native window.confirm / confirm()
    const deleteFnStart = src.indexOf("const handleConfirmDeleteType");
    const deleteFnEnd = src.indexOf("return (", deleteFnStart);
    const deleteFnBody = src.slice(deleteFnStart, deleteFnEnd);
    expect(deleteFnBody).not.toContain("confirm(");
  });
});
