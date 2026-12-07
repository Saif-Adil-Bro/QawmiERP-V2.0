import type { FundItem } from "@/lib/fund-utils";
export type JournalKind = "TRANSFER" | "OPENING" | "ADJUST_IN" | "ADJUST_OUT";
export interface Journal {
  id: string;
  jv_seq?: number | string | null;
  posting_date: string;
  kind: JournalKind;
  from_fund: string | null;
  to_fund: string | null;
  amount: number | string;
  reason: string;
}

export const JV_VOUCHER_PREFIX = "JV-";
export const JV_SEQ_PAD_WIDTH = 5;

/**
 * Normalizes a journal sequential counter (`jv_seq`) into a positive safe integer,
 * or returns `null` when absent/invalid (e.g. legacy journals with `jv_seq = NULL`).
 */
export function normalizeJournalSeq(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
  }
  return null;
}

/**
 * Formats a journal voucher display reference:
 * - When `jv_seq` is present (positive integer): `JV-00001`, `JV-00123`, `JV-100000`
 * - Legacy fallback when `jv_seq` is absent/null: `JV-<uuid/id>` (never renumbered)
 */
export function formatJournalVoucherNo(
  id: string,
  jvSeq?: number | string | null,
): string {
  const seq = normalizeJournalSeq(jvSeq);
  if (seq !== null) {
    return `${JV_VOUCHER_PREFIX}${String(seq).padStart(JV_SEQ_PAD_WIDTH, "0")}`;
  }
  return `${JV_VOUCHER_PREFIX}${String(id || "").trim()}`;
}

/**
 * Parses a sequential JV voucher string (e.g. `"JV-00001"` or `"jv-123"`) into its
 * positive integer counter. Returns `null` for legacy UUID references or non-JV strings.
 */
export function parseJournalVoucherSeq(
  voucherNo: string | null | undefined,
): number | null {
  const clean = String(voucherNo || "").trim();
  const match = /^JV-(\d+)$/i.exec(clean);
  if (!match) return null;
  return normalizeJournalSeq(match[1]);
}

/**
 * Computes the next per-tenant sequential journal number strictly as `max + 1`
 * (starts at 1 when there are no prior sequential journals; ignores legacy NULL rows;
 * no artificial floor).
 */
export function nextJournalSeq(
  existing: Iterable<
    { jv_seq?: number | string | null } | number | string | null | undefined
  >,
): number {
  let max = 0;
  for (const entry of existing) {
    const raw =
      entry && typeof entry === "object"
        ? (entry as { jv_seq?: number | string | null }).jv_seq
        : entry;
    const seq = normalizeJournalSeq(raw);
    if (seq !== null && seq > max) {
      max = seq;
    }
  }
  return max + 1;
}

/**
 * Looks up the atomically DB-allocated `jv_seq` for a newly posted `treasury_journals`
 * row. Gracefully returns `null` if the column migration has not been applied yet or if
 * the DB client does not expose the table (e.g. unit test stubs), preserving `JV-<uuid>` fallback.
 */
export async function lookupPostedJournalSeq(
  db: any,
  tenant: string,
  journalId: string,
): Promise<number | null> {
  if (!db || typeof db.from !== "function" || !tenant || !journalId) {
    return null;
  }
  try {
    const query = db.from("treasury_journals");
    if (!query || typeof query.select !== "function") return null;
    const res = await query
      .select("jv_seq")
      .eq("id", journalId)
      .eq("madrasa_id", tenant)
      .maybeSingle();
    if (res?.error) return null;
    return normalizeJournalSeq(res?.data?.jv_seq);
  } catch {
    return null;
  }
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
              voucher_no: formatJournalVoucherNo(j.id, j.jv_seq),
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
