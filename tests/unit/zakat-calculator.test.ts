import { describe, it, expect } from "vitest";
import {
  calculateZakat,
  DEFAULT_ZAKAT_CALCULATOR_RATES,
  NISAB_GOLD_GRAMS,
  NISAB_SILVER_GRAMS,
  sanitizeZakatCalculatorRates,
  ZAKAT_CALCULATOR_RATES_KEY,
  ZAKAT_SETTINGS_NAMESPACE,
} from "@/lib/zakat-calculator";

describe("FOLLOWUP43 — Zakat Calculator (যাকাত ক্যালকুলেটর)", () => {
  const rates = { goldRatePerGram: 10000, silverRatePerGram: 200 };
  // With these rates: nisabGold = 850,000; nisabSilver = 119,000

  it("1. returns 0 zakatDue when net zakatable wealth is below nisab", () => {
    const res = calculateZakat(
      {
        cash: 50000,
        bank: 40000,
        debts: 0,
        standard: "silver",
      },
      rates,
    );
    expect(res.totalAssets).toBe(90000);
    expect(res.netZakatable).toBe(90000);
    expect(res.nisabSilver).toBe(119000);
    expect(res.isNisabReached).toBe(false);
    expect(res.zakatDue).toBe(0);
  });

  it("2. computes 2.5% zakatDue when net zakatable wealth is exactly at nisab (silver & gold)", () => {
    const atSilver = calculateZakat(
      { cash: 119000, standard: "silver" },
      rates,
    );
    expect(atSilver.isNisabReached).toBe(true);
    expect(atSilver.zakatDue).toBe(2975); // 119,000 * 0.025

    const atGold = calculateZakat(
      { bank: 850000, standard: "gold" },
      rates,
    );
    expect(atGold.isNisabReached).toBe(true);
    expect(atGold.chosenStandard).toBe("gold");
    expect(atGold.chosenNisab).toBe(850000);
    expect(atGold.zakatDue).toBe(21250); // 850,000 * 0.025
  });

  it("3. clamps netZakatable and zakatDue to 0 when debts exceed total assets", () => {
    const res = calculateZakat(
      {
        cash: 100000,
        tradeGoods: 50000,
        debts: 250000,
        standard: "silver",
      },
      rates,
    );
    expect(res.totalAssets).toBe(150000);
    expect(res.debts).toBe(250000);
    expect(res.netZakatable).toBe(0);
    expect(res.isNisabReached).toBe(false);
    expect(res.zakatDue).toBe(0);
  });

  it("4. computes gold-only and mixed silver-standard breakdown accurately", () => {
    // 100g gold @ 10,000 = 1,000,000 -> above both gold nisab (850,000) and silver nisab (119,000)
    const goldOnly = calculateZakat(
      { goldGrams: 100, standard: "gold" },
      rates,
    );
    expect(goldOnly.goldValue).toBe(1000000);
    expect(goldOnly.totalAssets).toBe(1000000);
    expect(goldOnly.isNisabReached).toBe(true);
    expect(goldOnly.zakatDue).toBe(25000);

    // Mixed assets with silver standard (default when standard omitted)
    const mixed = calculateZakat(
      {
        cash: 50000,
        bank: 100000,
        goldGrams: 10, // 100,000
        silverGrams: 50, // 10,000
        tradeGoods: 80000,
        receivables: 20000,
        other: 40000,
        debts: 100000,
      },
      rates,
    );
    expect(mixed.chosenStandard).toBe("silver");
    expect(mixed.totalAssets).toBe(400000);
    expect(mixed.netZakatable).toBe(300000);
    expect(mixed.isNisabReached).toBe(true);
    expect(mixed.zakatDue).toBe(7500); // 300,000 * 0.025
  });

  it("5. ships sensible default BD rates, sanitizes invalid rates, and uses zakat/calculator_rates settings keys", () => {
    expect(ZAKAT_SETTINGS_NAMESPACE).toBe("zakat");
    expect(ZAKAT_CALCULATOR_RATES_KEY).toBe("calculator_rates");
    expect(NISAB_GOLD_GRAMS).toBe(85);
    expect(NISAB_SILVER_GRAMS).toBe(595);
    expect(DEFAULT_ZAKAT_CALCULATOR_RATES.goldRatePerGram).toBeGreaterThan(0);
    expect(DEFAULT_ZAKAT_CALCULATOR_RATES.silverRatePerGram).toBeGreaterThan(0);

    const sanitized = sanitizeZakatCalculatorRates({
      goldRatePerGram: -50,
      silverRatePerGram: Number.NaN,
    });
    expect(sanitized.goldRatePerGram).toBe(DEFAULT_ZAKAT_CALCULATOR_RATES.goldRatePerGram);
    expect(sanitized.silverRatePerGram).toBe(DEFAULT_ZAKAT_CALCULATOR_RATES.silverRatePerGram);
  });
});
