import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { computeFeeStructureTotals } from "@/lib/fee-type-ui";
import type { FeeStructure, FeeStructureItem } from "@/lib/fee-management";

const MADRASA_ID = "madrasa-f133";

const storeHolder: {
  existingStructures: FeeStructure[];
  lastSavedAfter: FeeStructure[] | null;
} = {
  existingStructures: [],
  lastSavedAfter: null,
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({})),
  createAdminClient: vi.fn(async () => ({})),
  getAuthUser: vi.fn(async () => ({ id: "admin-1", email: "admin@test.local" })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => MADRASA_ID),
}));

vi.mock("@/lib/permissions-server", () => ({
  requirePermission: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/action-authorization", () => ({
  canReadSchoolFinance: vi.fn(() => true),
  writeGuard: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () => ({
    tenant: MADRASA_ID,
    user: { id: "admin-1", email: "admin@test.local" },
    userRow: { role: "admin" },
    perms: {
      profile: { primaryRole: "admin" },
      roles: ["admin"],
      summary: { effectivePermissions: ["fee.edit", "fee.read"] },
    },
  })),
  hasRole: vi.fn(() => false),
  linkedStudents: vi.fn(async () => []),
}));

vi.mock("@/lib/finance/billing-session", () => ({
  billingSession: vi.fn(async () => "sess-1447"),
}));

vi.mock("@/lib/fee-store", () => ({
  getFeeMetadata: vi.fn(async () => ({
    fee_types: [],
    fee_structures: storeHolder.existingStructures,
    student_fees: [],
    payments: [],
    discounts: [],
  })),
  saveFeeMetadata: vi.fn(
    async (_tenant: string, _key: string, _before: FeeStructure[], after: FeeStructure[]) => {
      storeHolder.lastSavedAfter = after;
      return true;
    },
  ),
  saveBillChanges: vi.fn(async () => true),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async () => {}),
}));

const mixedItems: FeeStructureItem[] = [
  { fee_type_id: "ft-1", fee_type_name: "মাসিক বেতন", frequency: "MONTHLY", amount: 1500 },
  { fee_type_id: "ft-2", fee_type_name: "বোর্ডিং ফি", frequency: "MONTHLY", amount: 2500.5 },
  { fee_type_id: "ft-3", fee_type_name: "ভর্তি ফি", frequency: "ONETIME", amount: 3000 },
  { fee_type_id: "ft-4", fee_type_name: "আইডি কার্ড ফি", frequency: "ONETIME", amount: 150 },
  { fee_type_id: "ft-5", fee_type_name: "পরীক্ষার ফি", frequency: "TERM", amount: 300 },
  { fee_type_id: "ft-6", fee_type_name: "লাইব্রেরি ফি", frequency: "YEARLY", amount: 200 },
];

describe("FOLLOWUP133: Fee structure totals match DB finance_fee_config contract", () => {
  beforeEach(() => {
    storeHolder.existingStructures = [];
    storeHolder.lastSavedAfter = null;
  });

  it("1. computeFeeStructureTotals sums MONTHLY separately and all non-MONTHLY (ONETIME + TERM + YEARLY) into onetimeTotal with paise rounding", () => {
    const totals = computeFeeStructureTotals(mixedItems);
    expect(totals.monthlyTotal).toBe(4000.5);
    // 3000 (ONETIME) + 150 (ONETIME) + 300 (TERM) + 200 (YEARLY) = 3650
    expect(totals.onetimeTotal).toBe(3650);

    // Floating-point paise rounding check
    const fractional = computeFeeStructureTotals([
      { frequency: "MONTHLY", amount: 100.1 },
      { frequency: "MONTHLY", amount: 200.2 },
      { frequency: "ONETIME", amount: 0.1 },
      { frequency: "TERM", amount: 0.2 },
      { frequency: "YEARLY", amount: 0.3 },
    ]);
    expect(fractional.monthlyTotal).toBe(300.3);
    expect(fractional.onetimeTotal).toBe(0.6);
  });

  it("2. saveFeeStructure persists total_monthly_amount = MONTHLY sum and total_onetime_amount = all non-MONTHLY sum on create and update", async () => {
    const { saveFeeStructure } = await import("@/app/actions/fee-management");

    const createRes = await saveFeeStructure({
      class_id: "cls-1",
      class_name: "হিফজ",
      student_category: "ALL",
      name: "হিফজ - সাধারণ ফি কাঠামো",
      items: mixedItems,
    });
    expect(createRes.success).toBe(true);
    expect(storeHolder.lastSavedAfter).toHaveLength(1);
    const created = storeHolder.lastSavedAfter![0];
    expect(created.total_monthly_amount).toBe(4000.5);
    expect(created.total_onetime_amount).toBe(3650);

    // Update existing structure with modified YEARLY + TERM amounts
    storeHolder.existingStructures = [created];
    const updatedItems: FeeStructureItem[] = [
      ...mixedItems.slice(0, 4),
      { fee_type_id: "ft-5", fee_type_name: "পরীক্ষার ফি", frequency: "TERM", amount: 450 },
      { fee_type_id: "ft-6", fee_type_name: "লাইব্রেরি ফি", frequency: "YEARLY", amount: 350 },
    ];
    const updateRes = await saveFeeStructure({
      id: created.id,
      class_id: "cls-1",
      class_name: "হিফজ",
      name: "হিফজ - আপডেট ফি কাঠামো",
      items: updatedItems,
    });
    expect(updateRes.success).toBe(true);
    expect(storeHolder.lastSavedAfter).toHaveLength(1);
    expect(storeHolder.lastSavedAfter![0].total_monthly_amount).toBe(4000.5);
    expect(storeHolder.lastSavedAfter![0].total_onetime_amount).toBe(3950);
  });

  it("3. StructureClient aligns its displayed one-time total with computeFeeStructureTotals (non-MONTHLY sum)", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/accounting/structure/StructureClient.tsx"),
      "utf8",
    );
    expect(src).toContain("computeFeeStructureTotals(items)");
    expect(src).not.toContain('.filter((i) => i.frequency === "ONETIME")');
  });
});
