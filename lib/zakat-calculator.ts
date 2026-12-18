export type ZakatNisabStandard = "silver" | "gold";

export interface ZakatCalculatorRates {
  goldRatePerGram: number; // BDT per gram
  silverRatePerGram: number; // BDT per gram
  updatedAt?: string;
}

export interface ZakatCalculatorInput {
  cash?: number;
  bank?: number;
  goldGrams?: number;
  silverGrams?: number;
  tradeGoods?: number;
  receivables?: number;
  other?: number;
  debts?: number;
  standard?: ZakatNisabStandard;
}

export interface ZakatCalculationBreakdown {
  cash: number;
  bank: number;
  goldGrams: number;
  goldValue: number;
  silverGrams: number;
  silverValue: number;
  tradeGoods: number;
  receivables: number;
  other: number;
  totalAssets: number;
  debts: number;
  netZakatable: number;
  nisabGold: number;
  nisabSilver: number;
  chosenStandard: ZakatNisabStandard;
  chosenNisab: number;
  isNisabReached: boolean;
  zakatDue: number;
}

export const ZAKAT_SETTINGS_NAMESPACE = "zakat" as const;
export const ZAKAT_CALCULATOR_RATES_KEY = "calculator_rates" as const;

export const NISAB_GOLD_GRAMS = 85;
export const NISAB_SILVER_GRAMS = 595;
export const GRAMS_PER_BHORI = 11.664;
export const ZAKAT_RATE = 0.025;
export const MAX_GOLD_RATE_PER_GRAM = 500_000;
export const MAX_SILVER_RATE_PER_GRAM = 50_000;

/**
 * Default BD-market bullion rates (MARKED GUESSES — operator should update to
 * current local market rates via the calculator settings panel).
 * - Gold: ৳12,000 / gram (≈ ৳1,39,968 / ভরি)
 * - Silver: ৳215 / gram (≈ ৳2,508 / ভরি)
 */
export const DEFAULT_ZAKAT_CALCULATOR_RATES: ZakatCalculatorRates = {
  goldRatePerGram: 12000,
  silverRatePerGram: 215,
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function nonNegative(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return round2(n);
}

export function sanitizeZakatCalculatorRates(
  raw: Partial<ZakatCalculatorRates> | null | undefined,
): ZakatCalculatorRates {
  const gold = Number(raw?.goldRatePerGram);
  const silver = Number(raw?.silverRatePerGram);
  return {
    goldRatePerGram:
      Number.isFinite(gold) && gold > 0 && gold <= MAX_GOLD_RATE_PER_GRAM
        ? round2(gold)
        : DEFAULT_ZAKAT_CALCULATOR_RATES.goldRatePerGram,
    silverRatePerGram:
      Number.isFinite(silver) && silver > 0 && silver <= MAX_SILVER_RATE_PER_GRAM
        ? round2(silver)
        : DEFAULT_ZAKAT_CALCULATOR_RATES.silverRatePerGram,
    ...(raw?.updatedAt ? { updatedAt: String(raw.updatedAt) } : {}),
  };
}

/**
 * Pure value-based Zakat computation (v1).
 * Compares net zakatable wealth against the chosen nisab standard
 * (silver = 595g × silverRate, gold = 85g × goldRate).
 */
export function calculateZakat(
  input: ZakatCalculatorInput,
  ratesInput?: Partial<ZakatCalculatorRates> | null,
): ZakatCalculationBreakdown {
  const rates = sanitizeZakatCalculatorRates(ratesInput);
  const cash = nonNegative(input.cash);
  const bank = nonNegative(input.bank);
  const goldGrams = nonNegative(input.goldGrams);
  const silverGrams = nonNegative(input.silverGrams);
  const tradeGoods = nonNegative(input.tradeGoods);
  const receivables = nonNegative(input.receivables);
  const other = nonNegative(input.other);
  const debts = nonNegative(input.debts);

  const goldValue = round2(goldGrams * rates.goldRatePerGram);
  const silverValue = round2(silverGrams * rates.silverRatePerGram);

  const totalAssets = round2(
    cash + bank + goldValue + silverValue + tradeGoods + receivables + other,
  );
  const netZakatable = round2(Math.max(0, totalAssets - debts));

  const nisabGold = round2(NISAB_GOLD_GRAMS * rates.goldRatePerGram);
  const nisabSilver = round2(NISAB_SILVER_GRAMS * rates.silverRatePerGram);

  const chosenStandard: ZakatNisabStandard =
    input.standard === "gold" ? "gold" : "silver";
  const chosenNisab = chosenStandard === "gold" ? nisabGold : nisabSilver;

  const isNisabReached = chosenNisab > 0 && netZakatable >= chosenNisab;
  const zakatDue = isNisabReached ? round2(netZakatable * ZAKAT_RATE) : 0;

  return {
    cash,
    bank,
    goldGrams,
    goldValue,
    silverGrams,
    silverValue,
    tradeGoods,
    receivables,
    other,
    totalAssets,
    debts,
    netZakatable,
    nisabGold,
    nisabSilver,
    chosenStandard,
    chosenNisab,
    isNisabReached,
    zakatDue,
  };
}
