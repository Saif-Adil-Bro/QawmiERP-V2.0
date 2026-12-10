import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_FEE_TYPES,
  SYSTEM_FEE_TYPE_IDS,
  buildFeeTypeMirrorRows,
  evaluateDeleteFeeTypeGuard,
  type FeeType,
} from "@/lib/fee-management";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

describe("FOLLOWUP66 — Fee-Type Guard, Mirroring & Reference Protection", () => {
  it("1. delete-guard decision (updated by FOLLOWUP136 A4): allows system templates, referenced types, and unreferenced custom types; rejects missing ID", () => {
    // All 11 built-in system types remain registered in SYSTEM_FEE_TYPE_IDS and are now deletable per tenant (tombstoned in meta.fee_type_overrides)
    expect(SYSTEM_FEE_TYPE_IDS.size).toBe(11);
    for (const def of DEFAULT_FEE_TYPES) {
      const res = evaluateDeleteFeeTypeGuard({
        feeTypeId: def.id,
        feeType: def,
        referencedBillCount: 0,
      });
      expect(res).toEqual({ allowed: true });
    }

    // Any row flagged is_system=true is allowed (per-tenant tombstone)
    const flaggedSystem = evaluateDeleteFeeTypeGuard({
      feeTypeId: "ft_legacy_sys",
      feeType: { id: "ft_legacy_sys", is_system: true },
      referencedBillCount: 0,
    });
    expect(flaggedSystem).toEqual({ allowed: true });

    // Custom fee type with existing bills -> allowed (past bills stay untouched; tombstoned per tenant)
    const referencedCustom = evaluateDeleteFeeTypeGuard({
      feeTypeId: "ft_custom_sports",
      feeType: { id: "ft_custom_sports", is_system: false },
      referencedBillCount: 3,
    });
    expect(referencedCustom).toEqual({ allowed: true });

    // Unreferenced custom fee type -> allowed
    const freeCustom = evaluateDeleteFeeTypeGuard({
      feeTypeId: "ft_custom_unused",
      feeType: { id: "ft_custom_unused", is_system: false },
      referencedBillCount: 0,
    });
    expect(freeCustom).toEqual({ allowed: true });

    // Empty/missing ID -> still refused
    const emptyId = evaluateDeleteFeeTypeGuard({
      feeTypeId: "   ",
      feeType: null,
      referencedBillCount: 0,
    });
    expect(emptyId.allowed).toBe(false);
    if (!emptyId.allowed) expect(emptyId.reason).toBe("invalid");
  });

  it("2. mirror row-shaping: marks the 11 defaults is_system=true, custom types is_system=false, and skips foreign-owned PKs", () => {
    const tenantFeeTypes: FeeType[] = [
      // Built-in default with stale is_system=false from old metadata
      {
        ...DEFAULT_FEE_TYPES[0],
        is_system: false,
      },
      // Built-in default already owned by another tenant in public.fee_types
      {
        ...DEFAULT_FEE_TYPES[3], // ft_hostel
        is_system: false,
      },
      // Custom fee type belonging to TENANT_A (new)
      {
        id: "ft_custom_quran_comp",
        name: "কুরআন প্রতিযোগিতা ফি",
        code: "QURAN_COMP",
        category: "OTHER",
        frequency: "ONETIME",
        default_amount: 250,
        fund_id: "fund-general",
        fund_name: "সাধারণ ফান্ড",
        is_active: true,
        is_system: false,
      },
      // Custom fee type whose ID collides with another tenant's row
      {
        id: "ft_foreign_collision",
        name: "সংঘর্ষ খাত",
        code: "COLLIDE",
        category: "OTHER",
        frequency: "MONTHLY",
        default_amount: 500,
        is_active: true,
      },
    ];

    const existingOwnersById = new Map<string, string | null>([
      [DEFAULT_FEE_TYPES[0].id, TENANT_A], // owned by self -> OK to update
      [DEFAULT_FEE_TYPES[3].id, TENANT_B], // owned by TENANT_B -> MUST skip
      ["ft_foreign_collision", TENANT_B], // owned by TENANT_B -> MUST skip
    ]);

    const { rowsToUpsert, skippedForeignIds } = buildFeeTypeMirrorRows({
      madrasaId: TENANT_A,
      feeTypes: tenantFeeTypes,
      existingOwnersById,
    });

    // Foreign-owned rows skipped, never overwritten or claimed
    expect(skippedForeignIds.sort()).toEqual(
      [DEFAULT_FEE_TYPES[3].id, "ft_foreign_collision"].sort(),
    );

    expect(rowsToUpsert).toHaveLength(2);

    const admissionRow = rowsToUpsert.find((r) => r.id === DEFAULT_FEE_TYPES[0].id);
    expect(admissionRow).toBeDefined();
    expect(admissionRow?.is_system).toBe(true);
    expect(admissionRow?.madrasa_id).toBe(TENANT_A);

    const customRow = rowsToUpsert.find((r) => r.id === "ft_custom_quran_comp");
    expect(customRow).toBeDefined();
    expect(customRow?.is_system).toBe(false);
    expect(customRow?.madrasa_id).toBe(TENANT_A);
    expect(customRow?.default_amount).toBe(250);
  });

  it("3. repo migration mirrors all four live OR is_system EXISTS conditions", () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "supabase_finance_integrity_migration.sql"),
      "utf8",
    );
    expect(sql).toContain(
      "WHERE id=k AND is_active AND (madrasa_id=t OR is_system)",
    );
    expect(sql).toContain(
      "WHERE id=type_id AND (madrasa_id=p_tenant OR is_system)",
    );
    expect(sql).toContain(
      "WHERE id=item->>'fee_type_id' AND is_active AND (madrasa_id=p_tenant OR is_system)",
    );
    expect(sql).toContain(
      "WHERE id=v.fee_type_id AND (madrasa_id=p_tenant OR is_system)",
    );
  });
});
