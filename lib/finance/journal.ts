import type { FundItem } from "@/lib/fund-utils";
export type JournalKind = "TRANSFER" | "OPENING" | "ADJUST_IN" | "ADJUST_OUT";
export interface Journal {
  id: string;
  posting_date: string;
  kind: JournalKind;
  from_fund: string | null;
  to_fund: string | null;
  amount: number | string;
  reason: string;
}
export const journalNames: Record<JournalKind, string> = {
  TRANSFER: "ফান্ড স্থানান্তর",
  OPENING: "প্রারম্ভিক স্থিতি",
  ADJUST_IN: "জমা সমন্বয়",
  ADJUST_OUT: "বিয়োগ সমন্বয়",
};

export const OPENING_BALANCE_LABEL_BN = journalNames.OPENING;
export const OPENING_BALANCE_IMMUTABILITY_HINT_BN =
  "প্রারম্ভিক স্থিতি একবার পোস্ট হলে সম্পাদনা বা মুছে ফেলা যায় না; সংশোধনের জন্য সমন্বয় জার্নাল ব্যবহার করুন।";

/**
 * Formats an opening-balance memo so it always includes "প্রারম্ভিক স্থিতি"
 * and stays within the 500-character DB limit.
 */
export function formatOpeningBalanceMemo(
  fundName?: string | null,
  reason?: string | null,
): string {
  const cleanReason = String(reason || "").trim();
  const cleanFund = String(fundName || "").trim();
  let memo = "";
  if (cleanReason) {
    memo = cleanReason.includes(OPENING_BALANCE_LABEL_BN)
      ? cleanReason
      : `${OPENING_BALANCE_LABEL_BN} — ${cleanReason}`;
  } else if (cleanFund) {
    memo = `${OPENING_BALANCE_LABEL_BN} (${cleanFund})`;
  } else {
    memo = OPENING_BALANCE_LABEL_BN;
  }
  return memo.slice(0, 500);
}

/**
 * Maps loan journal memo prefixes to specific Bengali loan categories,
 * keeping all other journal kinds (transfer/opening/plain adjustments) unchanged.
 */
export function resolveJournalCategory(
  kind: JournalKind,
  reason?: string | null,
): string {
  const memo = String(reason || "").trim();
  if (memo.startsWith("[ঋণ গ্রহণ]")) return "ঋণ গ্রহণ";
  if (memo.startsWith("[ঋণ প্রদান]")) return "ঋণ প্রদান";
  if (memo.startsWith("[ঋণ পরিশোধ]")) return "ঋণ পরিশোধ";
  return journalNames[kind];
}

// A transfer cannot have a missing leg: the two account IDs are on ONE immutable voucher.
// These are balance movements, never donations, institutional revenue/expense, or physical cash.
export function journalLegs(journals: Journal[] = [], funds: FundItem[]) {
  const names = new Map(funds.map((f) => [f.id, f.name]));
  return journals.flatMap((j) =>
    [j.from_fund, j.to_fund].flatMap((id, i) =>
      id
        ? [
            {
              id: `journal:${j.id}:${i}`,
              voucher_no: `JV-${j.id}`,
              fund_id: id,
              fund_name: names.get(id) || id,
              date: j.posting_date,
              amount: Number(j.amount),
              delta: (i ? 1 : -1) * Number(j.amount),
              category: resolveJournalCategory(j.kind, j.reason),
              notes: j.reason,
              source_or_recipient:
                names.get((i ? j.from_fund : j.to_fund) || "") ||
                journalNames[j.kind],
              type: i ? ("JOURNAL_IN" as const) : ("JOURNAL_OUT" as const),
              status: "COMPLETED" as const,
              journal_kind: j.kind,
            },
          ]
        : [],
    ),
  );
}
