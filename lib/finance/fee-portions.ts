import { REVIEW_FUND, storedFund, type FundItem } from "@/lib/fund-utils";

// A fee name identifies a charge, not the destination of a receipt. Keep
// untagged receipts/remainders visible in review rather than guessing a fund.
type Portion = {
  id: string;
  amount: number;
  label: string;
  billId?: string;
  feeTypeId?: string;
  fund?: FundItem;
};
export interface FeePortionRefs {
  bills?: any[];
  feeTypes?: any[];
}
export function feePortions(
  p: any,
  funds: FundItem[],
  refs?: FeePortionRefs,
): Portion[] {
  const total = Math.round(Number(p.total_amount_received || 0) * 100);
  const parts: Portion[] = [];
  if (!Number.isFinite(total) || total <= 0) return parts;
  if (p.finance_review_reason)
    return [
      {
        id: p.id,
        amount: total / 100,
        label: p.finance_review_reason,
        fund: undefined,
      },
    ];
  const billById = new Map<string, any>(
    (refs?.bills || [])
      .filter((b: any) => b?.id)
      .map((b: any) => [String(b.id), b]),
  );
  const feeTypeById = new Map<string, any>(
    (refs?.feeTypes || [])
      .filter((ft: any) => ft?.id)
      .map((ft: any) => [String(ft.id), ft]),
  );
  const allocations: any[] = p.allocations || [];
  const identify = (a: any, allowLinkFallback = false) => {
    const id = a.fund_id || p.fund_id,
      name =
        a.fund_name ||
        (!a.fund_id || a.fund_id === p.fund_id ? p.fund_name : undefined),
      notes = a.notes || (!a.fund_id && !a.fund_name ? p.notes : undefined);
    const direct = storedFund(funds, {
      fund_id: id,
      fund_name: name,
      notes,
    });
    if (direct || !allowLinkFallback) return direct;
    // Never mask explicit fund contradictions or unknown custom fund IDs.
    // Only resolve via explicit foreign-key links (student_fee_id -> bill, fee_type_id -> fee_type)
    // when the allocation lacks fund metadata or only carries the bare SQL default `fund-general` with no label.
    const hasExplicitTag = Boolean(notes && /\bFUND(?:_NAME)?:/i.test(notes));
    if (name || hasExplicitTag || (id && id !== "fund-general")) {
      return undefined;
    }
    const bill = a.student_fee_id
      ? billById.get(String(a.student_fee_id))
      : undefined;
    if (bill) {
      const billFund = storedFund(funds, {
        fund_id: bill.fund_id,
        fund_name: bill.fund_name,
      });
      if (billFund && (!id || billFund.id === id)) return billFund;
    }
    const ftId = a.fee_type_id || bill?.fee_type_id;
    const ft = ftId ? feeTypeById.get(String(ftId)) : undefined;
    if (ft) {
      const ftFund = storedFund(funds, {
        fund_id: ft.fund_id,
        fund_name: ft.fund_name,
      });
      if (ftFund && (!id || ftFund.id === id)) return ftFund;
    }
    return undefined;
  };
  if (!allocations.length)
    return [
      { id: p.id, amount: total / 100, label: "ছাত্র ফি", fund: identify(p) },
    ];
  let allocated = 0;
  for (const [index, a] of allocations.entries()) {
    const cents = Math.round(Number(a.allocated_amount || 0) * 100);
    if (!Number.isFinite(cents) || cents < 0 || allocated + cents > total) {
      return [
        {
          id: p.id,
          amount: total / 100,
          label: "ফি বণ্টন যাচাই প্রয়োজন",
          fund: undefined,
        },
      ];
    }
    if (cents)
      parts.push({
        id: `${p.id}_fee_${index}`,
        amount: cents / 100,
        label: a.fee_type_name || "ছাত্র ফি",
        fund: identify(a, true),
        billId: a.student_fee_id,
        feeTypeId: a.fee_type_id,
      });
    allocated += cents;
  }
  // Fines/advances are part of total_amount_received, not additional cash receipts.
  if (allocated < total)
    parts.push({
      id: `${p.id}_extra`,
      amount: (total - allocated) / 100,
      label: "অতিরিক্ত / জরিমানা / অগ্রিম ফি",
      fund: identify(p),
    });
  return parts;
}

// Both copies of a money receipt must say where its *cash* was attributed, not
// turn a noncash waiver into a deposit or name the first fund for a split.
export function receiptFunds(
  p: any,
  funds: FundItem[],
  refs?: FeePortionRefs,
) {
  const groups = new Map<
    string,
    { id: string; name: string; amount: number }
  >();
  for (const line of feePortions(p, funds, refs)) {
    const fund = line.fund || REVIEW_FUND,
      group = groups.get(fund.id) || {
        id: fund.id,
        name: fund.name,
        amount: 0,
      };
    group.amount = Math.round(100 * (group.amount + line.amount)) / 100;
    groups.set(fund.id, group);
  }
  return [...groups.values()];
}
