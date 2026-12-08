import { rows } from "./queries";
import { toDhakaMonthString } from "../date-utils";

// Older imports can contain the same allocation twice. Preserve distinct funds and discounts.
export function receiptAllocations(p: any): any[] {
  const seen = new Set<string>();
  return (p.allocations ?? p.fee_payment_allocations ?? []).filter((a: any) => {
    const key = JSON.stringify([
      a.student_fee_id,
      a.fee_type_id,
      a.fee_type_name,
      a.billing_period,
      a.fund_id,
      Number(a.allocated_amount),
      Number(a.discount_applied || 0),
      Number(a.fine_applied || 0),
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function mergeWaivers(legacy: any[] = [], sql: any[] = []) {
  // Admin writes the legacy store; values with the same ID there supersede backfilled copies.
  return Array.from(
    new Map([...sql, ...legacy].map((w) => [w.id, w])).values(),
  );
}
// A receipt is identified by its stable link/number, never by date + amount.
export function reconcilePayments(
  payments: any[],
  legacy: any[],
  includeCancelled = false,
) {
  const key = (v: any) =>
    String(v ?? "")
      .trim()
      .toUpperCase();
  const stored=payments.map(p=>({...p,allocations:receiptAllocations(p)}));
  const byId=new Map<string,Set<any>>(), byNumber=new Map<string,Set<any>>(),legacyIds=new Map<string,number>(), legacyNumbers=new Map<string,number>();
  const numberOf=(f:any)=>f.receipt_no || f.receipt_number || f.notes?.match(/\[(?:রিসিট(?:\s*নং)?|রসিদ(?:\s*নং)?|অনলাইন পেমেন্ট|Receipt(?:\s*No\.?)?):\s*([^|\]]+)/i)?.[1]?.trim();
  const isCancelledRow = (r: any) =>
    ["VOID", "VOIDED", "REVERSED"].includes(String(r?.status || "").trim().toUpperCase()) ||
    /\[VOID:/i.test(String(r?.notes || ""));
  const poisha = (n: unknown) => Math.round(Number(n || 0) * 100);
  const add=(m:Map<string,Set<any>>,k:string,row:any)=>{if(k){if(!m.has(k))m.set(k,new Set());m.get(k)!.add(row);}};
  const mark=(r:any)=>{r.finance_review_reason='ফি রসিদ ও পুরোনো খাতার পরিচয় যাচাই প্রয়োজন';};
  for (const p of stored){add(byId,key(p.id),p);add(byId,key(p.db_fee_id),p);add(byNumber,key(p.receipt_no),p);}
  for(const f of legacy){const id=key(f.id),num=key(numberOf(f));legacyIds.set(id,(legacyIds.get(id)||0)+1);if(num)legacyNumbers.set(num,(legacyNumbers.get(num)||0)+1);}
  const isOnlineRow = (p: any) => String(p?.id || "").startsWith("online:");
  const isCrossStoreSerialPair = (group: Set<any> | undefined) => {
    if (!group || group.size !== 2) return false;
    const [a, b] = [...group];
    const onlineCount = Number(isOnlineRow(a)) + Number(isOnlineRow(b));
    if (onlineCount !== 1) return false;
    if (!a.id || !b.id || key(a.id) === key(b.id)) return false;
    if (a.db_fee_id && b.db_fee_id && key(a.db_fee_id) === key(b.db_fee_id))
      return false;
    return true;
  };
  for (const p of stored) {
    const dupNumber =
      (byNumber.get(key(p.receipt_no))?.size || 0) > 1 &&
      !isCrossStoreSerialPair(byNumber.get(key(p.receipt_no)));
    if (
      !p.id ||
      (p.db_fee_id && !legacyIds.has(key(p.db_fee_id))) ||
      byId.get(key(p.id))!.size > 1 ||
      dupNumber
    ) {
      mark(p);
    }
  }
  const matchedLegacyIdx = new Set<number>();
  const directMatchedStored = new Set<any>();
  // Pass 1: Direct db_fee_id link — a legacy fees row uniquely referenced by fee_payments.db_fee_id
  // is the exact same payment, even when an unrelated receipt shares a historical receipt number.
  for (let idx = 0; idx < legacy.length; idx++) {
    const f = legacy[idx];
    const number = numberOf(f),
      num = key(number),
      id = key(f.id);
    const amount = Number(f.amount_paid ?? f.amount ?? 0),
      cancelled = isCancelledRow(f);
    const directOwners = id
      ? [...(byId.get(id) || [])].filter(
          (p) => p.db_fee_id && key(p.db_fee_id) === id,
        )
      : [];
    if (directOwners.length === 1 && (legacyIds.get(id) || 0) === 1) {
      const [p] = directOwners;
      const directCompatible =
        (!number || !p.receipt_no || num === key(p.receipt_no)) &&
        (!f.madrasa_id || !p.madrasa_id || f.madrasa_id === p.madrasa_id) &&
        (!f.student_id || !p.student_id || f.student_id === p.student_id) &&
        poisha(p.total_amount_received) === poisha(amount);
      if (directCompatible) {
        if (f.status && isCancelledRow(p) !== cancelled) mark(p);
        matchedLegacyIdx.add(idx);
        directMatchedStored.add(p);
      }
    }
  }
  // Pass 1.5: Multi-head legacy mirrors — pre-migration cashier writes inserted one `fees` row
  // per fee head sharing the same `[রিসিট: MR-...]` whose exact sum equals `p.total_amount_received`.
  const remLegacyByNum = new Map<string, number[]>();
  for (let idx = 0; idx < legacy.length; idx++) {
    if (matchedLegacyIdx.has(idx)) continue;
    const num = key(numberOf(legacy[idx]));
    if (!num) continue;
    const list = remLegacyByNum.get(num) || [];
    list.push(idx);
    remLegacyByNum.set(num, list);
  }
  for (const [num, indices] of remLegacyByNum) {
    if (indices.length < 2) continue;
    const candidates = [...(byNumber.get(num) || [])].filter(
      (p) => !directMatchedStored.has(p),
    );
    if (candidates.length !== 1) continue;
    const [p] = candidates;
    if (p.db_fee_id) continue;
    const rowsForNum = indices.map((i) => legacy[i]);
    const allDistinctIds = rowsForNum.every(
      (f) => key(f.id) && (legacyIds.get(key(f.id)) || 0) === 1,
    );
    const pCancelled = isCancelledRow(p);
    const allCompatible =
      allDistinctIds &&
      rowsForNum.every(
        (f) =>
          (!f.madrasa_id || !p.madrasa_id || f.madrasa_id === p.madrasa_id) &&
          (!f.student_id || !p.student_id || f.student_id === p.student_id) &&
          (!f.status || isCancelledRow(f) === pCancelled),
      );
    const totalPoisha = rowsForNum.reduce(
      (sum, f) => sum + poisha(f.amount_paid ?? f.amount ?? 0),
      0,
    );
    if (allCompatible && totalPoisha === poisha(p.total_amount_received)) {
      for (const i of indices) matchedLegacyIdx.add(i);
      directMatchedStored.add(p);
    }
  }
  // Pass 2: Reconcile remaining unmatched legacy rows against remaining unmatched stored payments.
  const remLegacyNumbers = new Map<string, number>();
  for (let idx = 0; idx < legacy.length; idx++) {
    if (matchedLegacyIdx.has(idx)) continue;
    const num = key(numberOf(legacy[idx]));
    if (num) remLegacyNumbers.set(num, (remLegacyNumbers.get(num) || 0) + 1);
  }
  const others: any[] = [];
  for (let idx = 0; idx < legacy.length; idx++) {
    if (matchedLegacyIdx.has(idx)) continue;
    const f = legacy[idx];
    const number = numberOf(f),
      num = key(number),
      id = key(f.id);
    const amount = Number(f.amount_paid ?? f.amount ?? 0),
      cancelled = isCancelledRow(f);
    const candidates = new Set(
      [...(byId.get(id) || []), ...(byNumber.get(num) || [])].filter(
        (p) => !directMatchedStored.has(p),
      ),
    );
    const row = {
      ...f,
      db_fee_id: f.id,
      receipt_no: number || "",
      status: cancelled ? "VOID" : "COMPLETED",
      total_amount_received: amount,
      discount_total: 0,
      fine_total: 0,
      advance_amount: 0,
      allocations: [{ fee_type_name: f.fee_type, allocated_amount: amount }],
    };
    const duplicate =
      !id ||
      (legacyIds.get(id) || 0) > 1 ||
      (remLegacyNumbers.get(num) || 0) > 1;
    if (candidates.size === 1 && !duplicate) {
      const [p] = candidates;
      const compatible =
        (!p.db_fee_id || key(p.db_fee_id) === id) &&
        (!number || !p.receipt_no || num === key(p.receipt_no)) &&
        (!f.madrasa_id || !p.madrasa_id || f.madrasa_id === p.madrasa_id) &&
        (!f.student_id || !p.student_id || f.student_id === p.student_id) &&
        poisha(p.total_amount_received) === poisha(amount);
      // In old books the legacy copy often had no status. Do not revive a cancelled receipt.
      if (compatible) {
        if (f.status && isCancelledRow(p) !== cancelled) mark(p);
        continue;
      }
    }
    if (duplicate || candidates.size) {
      mark(row);
      for (const p of candidates) mark(p);
    }
    others.push(row);
  }
  const isActivePayment = (r: any) => {
    if (isCancelledRow(r)) return false;
    const st = String(r?.status || "").trim().toUpperCase();
    return !st || st === "COMPLETED" || st === "PAID" || st === "SUCCESS";
  };
  const merged = [...stored, ...others].filter(
    (p) => includeCancelled || (isActivePayment(p) && !p.finance_review_reason),
  );
  return merged.sort(
    (a, b) =>
      String(b.payment_date || "").localeCompare(
        String(a.payment_date || ""),
      ) ||
      String(b.receipt_no || "").localeCompare(
        String(a.receipt_no || ""),
        undefined,
        { numeric: true },
      ) ||
      String(b.id).localeCompare(String(a.id)),
  );
}
export async function studentLedger(
  db: any,
  tenant: string,
  id: string,
  meta: any,
  sessionId?: string,
) {
  const scoped = (table: string, select = "*", optional = false) =>
    rows(
      () =>
        db
          .from(table)
          .select(select)
          .eq("madrasa_id", tenant)
          .eq("student_id", id),
      optional,
    );
  const [sqlBills, sqlPayments, legacy, waivers] = await Promise.all([
    scoped("student_fees", "*", true),
    scoped("fee_payments", "*,fee_payment_allocations(*)", true),
    scoped("fees"),
    scoped("fee_discount_waivers", "*", true),
  ]);
  // Follow Admin's relational-first cutover. An empty student ledger in a migrated tenant is authoritative.
  // Online fee payments write directly to relational fee_payments even for metadata-bill tenants,
  // so relational online:* payment rows alone must NOT flip metadata bills into relational mode.
  const isOnlinePayment = (p: any) => String(p?.id || "").startsWith("online:");
  let relationalBills =
    sqlBills.length > 0 || sqlPayments.some((p: any) => !isOnlinePayment(p));
  if (!relationalBills && (meta.payments?.length || meta.student_fees?.length)) {
    const [sfProbe, fsProbe, fpProbe] = await Promise.all([
      db.from("student_fees").select("id").eq("madrasa_id", tenant).limit(1),
      db.from("fee_structures").select("id").eq("madrasa_id", tenant).limit(1),
      db.from("fee_payments").select("id").eq("madrasa_id", tenant).limit(50),
    ]);
    for (const p of [sfProbe, fsProbe, fpProbe])
      if (p.error && !["PGRST205", "42P01"].includes(p.error.code))
        throw new Error(p.error.message);
    relationalBills = Boolean(
      sfProbe.data?.length ||
      fsProbe.data?.length ||
      (fpProbe.data || []).some((row: any) => !isOnlinePayment(row)),
    );
  }
  const own = (list: any[] = []) => list.filter((x) => x.student_id === id);
  const inPeriod = (x: any) =>
    !sessionId || sessionId === "ALL" || x.session_id === sessionId;
  const fees: any[] = (relationalBills ? sqlBills : own(meta.student_fees)).filter(
    inPeriod,
  );
  const feeIdsInPeriod = new Set(fees.map((f) => String(f.id || "")).filter(Boolean));
  const feeBillingPeriodsInPeriod = new Set(
    fees.map((f) => String(f.billing_period || "").trim()).filter(Boolean),
  );
  const paymentInPeriod = (p: any) => {
    if (!sessionId || sessionId === "ALL") return true;
    if (p.session_id === sessionId) return true;
    // Online payments and legacy cash rows may carry generic session markers ('online', 'default', or empty)
    // while paying bills that belong to the selected academic session.
    // Metadata-mode online payment allocations store student_fee_id = NULL (FK constraint) and match via billing_period.
    const allocs: any[] = Array.isArray(p.allocations) ? p.allocations : [];
    if (
      allocs.some(
        (a) =>
          (a?.student_fee_id && feeIdsInPeriod.has(String(a.student_fee_id))) ||
          (a?.billing_period &&
            feeBillingPeriodsInPeriod.has(String(a.billing_period).trim())),
      )
    ) {
      return true;
    }
    const sid = String(p.session_id || "").trim();
    return (!sid || sid === "online" || sid === "default") && feeIdsInPeriod.size === 0;
  };
  const basePayments = relationalBills
    ? sqlPayments
    : Array.from(
        new Map(
          [...own(meta.payments), ...sqlPayments].map((p: any) => [p.id, p]),
        ).values(),
      );
  const payments = reconcilePayments(basePayments, legacy).filter(paymentInPeriod);
  const outstanding = fees.filter((f) => Number(f.due_amount) > 0);
  const month = toDhakaMonthString();
  const inMonth = (f: any) =>
    f.billing_period === month || String(f.due_date || "").startsWith(month);
  const sum = (items: any[], field: string) =>
    items.reduce((n, x) => n + Number(x[field] ?? 0), 0);
  return {
    student_id: id,
    fees,
    payments,
    discounts: mergeWaivers(own(meta.discounts), waivers).filter(inPeriod),
    total_paid: sum(payments, "total_amount_received"),
    total_payable: sum(fees, "payable_amount"),
    total_due: sum(fees, "due_amount"),
    current_month_due: sum(outstanding.filter(inMonth), "due_amount"),
  };
}
