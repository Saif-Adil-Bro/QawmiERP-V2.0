import { describe, expect, it, vi } from "vitest";
import {
  filterClassesByModuleScope,
  filterStudentsByModuleScope,
  isClassInModuleScope,
  isStudentInModuleScope,
  normalizeModuleClassScopeSettings,
  normalizeModuleScopeIds,
} from "@/lib/module-scope";
import {
  DEFAULT_SHOP_FUND,
  normalizeShopPosSettings,
  normalizeShopSales,
  resolveShopSaleFund,
} from "@/lib/shop-pos";

describe("FOLLOWUP96 Part A — Module class scope (Noorani & Hifz)", () => {
  const classes = [
    { id: "cls-noorani-1", name: "নূরানী ১ম" },
    { id: "cls-noorani-2", name: "নূরানী ২য়" },
    { id: "cls-hifz", name: "হিফজ বিভাগ" },
    { id: "cls-kitab", name: "মীযান জামাত" },
  ];

  const students = [
    { id: "s1", class_id: "cls-noorani-1" },
    { id: "s2", class_id: "cls-hifz" },
    { id: "s3", class_id: "cls-kitab" },
    { id: "s4", classes: { id: "cls-noorani-2" } },
    { id: "s5", class_id: null },
  ];

  it("unset (null/undefined) keeps all classes and all students in scope (default behaviour)", () => {
    expect(normalizeModuleScopeIds(null)).toBeNull();
    expect(normalizeModuleScopeIds(undefined)).toBeNull();
    expect(isClassInModuleScope("cls-kitab", null)).toBe(true);
    expect(isClassInModuleScope(null, null)).toBe(true);
    expect(filterClassesByModuleScope(classes, null)).toEqual(classes);
    expect(filterStudentsByModuleScope(students, null)).toEqual(students);
  });

  it("set scope keeps ONLY selected classes and students belonging to them", () => {
    const scope = normalizeModuleScopeIds([
      "cls-noorani-1",
      "cls-noorani-2",
      "cls-noorani-1", // duplicate deduplicated
      "  ",
    ]);
    expect(scope).toEqual(["cls-noorani-1", "cls-noorani-2"]);

    expect(isClassInModuleScope("cls-noorani-1", scope)).toBe(true);
    expect(isClassInModuleScope("cls-hifz", scope)).toBe(false);
    expect(isClassInModuleScope(null, scope)).toBe(false);

    expect(filterClassesByModuleScope(classes, scope).map((c) => c.id)).toEqual([
      "cls-noorani-1",
      "cls-noorani-2",
    ]);
    expect(filterStudentsByModuleScope(students, scope).map((s) => s.id)).toEqual([
      "s1",
      "s4",
    ]);
    expect(isStudentInModuleScope({ class_id: "cls-kitab" }, scope)).toBe(
      false
    );
  });

  it("empty array [] deliberately excludes all classes and all students", () => {
    const emptyScope = normalizeModuleScopeIds([]);
    expect(emptyScope).toEqual([]);
    expect(isClassInModuleScope("cls-noorani-1", emptyScope)).toBe(false);
    expect(isClassInModuleScope("cls-hifz", emptyScope)).toBe(false);
    expect(filterClassesByModuleScope(classes, emptyScope)).toEqual([]);
    expect(filterStudentsByModuleScope(students, emptyScope)).toEqual([]);
  });

  it("keeps noorani_class_ids and hifz_class_ids completely independent", () => {
    const settings = normalizeModuleClassScopeSettings({
      noorani_class_ids: ["cls-noorani-1", "cls-noorani-2"],
      hifz_class_ids: ["cls-hifz"],
    });

    expect(settings.noorani_class_ids).toEqual(["cls-noorani-1", "cls-noorani-2"]);
    expect(settings.hifz_class_ids).toEqual(["cls-hifz"]);

    // Noorani student is in Noorani scope, out of Hifz scope
    expect(isClassInModuleScope("cls-noorani-1", settings.noorani_class_ids)).toBe(true);
    expect(isClassInModuleScope("cls-noorani-1", settings.hifz_class_ids)).toBe(false);

    // Hifz student is in Hifz scope, out of Noorani scope
    expect(isClassInModuleScope("cls-hifz", settings.hifz_class_ids)).toBe(true);
    expect(isClassInModuleScope("cls-hifz", settings.noorani_class_ids)).toBe(false);

    // Setting only one leaves the other null (all classes)
    const partial = normalizeModuleClassScopeSettings({
      noorani_class_ids: ["cls-noorani-1"],
    });
    expect(partial.noorani_class_ids).toEqual(["cls-noorani-1"]);
    expect(partial.hifz_class_ids).toBeNull();
  });
});

describe("FOLLOWUP96 Part B — Shop sale fund choice & fallback resolution", () => {
  it("normalizes shop_pos settings safely (absent/blank -> null)", () => {
    expect(normalizeShopPosSettings(null)).toEqual({ income_fund_id: null });
    expect(normalizeShopPosSettings({})).toEqual({ income_fund_id: null });
    expect(normalizeShopPosSettings({ income_fund_id: "   " })).toEqual({
      income_fund_id: null,
    });
    expect(normalizeShopPosSettings({ income_fund_id: " fund-canteen " })).toEqual({
      income_fund_id: "fund-canteen",
    });
  });

  it("unset setting resolves to fund-general", async () => {
    const postingFundMock = vi.fn(async (_t: string, id: unknown) => ({
      id: String(id),
      name: id === "fund-general" ? "সাধারণ ফান্ড" : "অন্য ফান্ড",
    }));

    const resolved = await resolveShopSaleFund("madrasa-1", null, postingFundMock);
    expect(resolved).toEqual({ id: "fund-general", name: "সাধারণ ফান্ড" });
    expect(postingFundMock).toHaveBeenCalledTimes(1);
    expect(postingFundMock).toHaveBeenCalledWith("madrasa-1", "fund-general", "deposit");
  });

  it("configured active fund resolves to that fund", async () => {
    const postingFundMock = vi.fn(async (_t: string, id: unknown) => {
      if (id === "fund-canteen") {
        return { id: "fund-canteen", name: "ক্যান্টিন তহবিল" };
      }
      return { id: "fund-general", name: "সাধারণ ফান্ড" };
    });

    const resolved = await resolveShopSaleFund(
      "madrasa-1",
      "fund-canteen",
      postingFundMock
    );
    expect(resolved).toEqual({ id: "fund-canteen", name: "ক্যান্টিন তহবিল" });
    expect(postingFundMock).toHaveBeenCalledTimes(1);
    expect(postingFundMock).toHaveBeenCalledWith("madrasa-1", "fund-canteen", "deposit");
  });

  it("missing or archived configured fund rejects the sale cleanly instead of silently rerouting to fund-general", async () => {
    const postingFundMock = vi.fn(async (_t: string, id: unknown) => {
      if (id === "fund-archived") {
        throw new Error("আর্কাইভ করা ফান্ডে জমা নেওয়া যাবে না।");
      }
      return { id: "fund-general", name: "সাধারণ ফান্ড" };
    });

    await expect(
      resolveShopSaleFund("madrasa-1", "fund-archived", postingFundMock)
    ).rejects.toThrow("আর্কাইভ করা ফান্ডে জমা নেওয়া যাবে না।");
    expect(postingFundMock).toHaveBeenCalledTimes(1);
    expect(postingFundMock).toHaveBeenCalledWith(
      "madrasa-1",
      "fund-archived",
      "deposit"
    );
  });

  it("rejects restricted (zakat/lillah) or unavailable funds instead of silently falling back", async () => {
    const postingFundMock = vi.fn(async (_t: string, id: unknown) => {
      if (id === "fund-custom-lillah") {
        return { id: "fund-custom-lillah", name: "লিল্লাহ তহবিল" };
      }
      throw new Error("RPC unavailable");
    });

    await expect(
      resolveShopSaleFund("madrasa-1", "fund-custom-lillah", postingFundMock)
    ).rejects.toThrow(/লিল্লাহ|যাকাত/);

    await expect(
      resolveShopSaleFund("madrasa-1", "fund-missing", postingFundMock)
    ).rejects.toThrow("RPC unavailable");
  });

  it("normalizeShopSales preserves fund_id and fund_name while keeping historical sales compatible", () => {
    const normalized = normalizeShopSales([
      {
        id: "sale-1",
        receipt_no: "POS-00001",
        lines: [],
        total: 150,
        date: "2026-12-06",
        recorded_by: "u1",
        fund_id: "fund-canteen",
        fund_name: "ক্যান্টিন তহবিল",
      },
      {
        id: "sale-legacy",
        receipt_no: "POS-00002",
        lines: [],
        total: 80,
        date: "2026-12-05",
        recorded_by: "u1",
      },
    ]);

    expect(normalized[0].fund_id).toBe("fund-canteen");
    expect(normalized[0].fund_name).toBe("ক্যান্টিন তহবিল");
    expect(normalized[1].fund_id).toBeNull();
    expect(normalized[1].fund_name).toBeNull();
  });
});
