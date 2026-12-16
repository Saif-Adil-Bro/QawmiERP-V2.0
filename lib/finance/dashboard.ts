import { REVIEW_FUND } from "@/lib/fund-utils";
import { journalLegs } from "./journal";
import { ledgerEntries, money, type Books } from "./entries";

// Completed central postings; unsettled event books are not deposits into a central fund.
// Review-flagged entries are excluded from confirmed fund balance (`balance`) and surfaced
// separately (`reviewBalance`, `reviewCount`) so dashboard fund balance agrees with the Funds
// page and `balance + reviewBalance === ledgerNetBalance` always holds.
export function dashboardFinance(books: Books, today: string) {
  const fundIds = new Set(books.funds.map((f) => f.id));
  let totalIncome = 0,
    totalExpense = 0,
    todayIncome = 0,
    todayExpense = 0,
    bazarSum = 0,
    reviewIncome = 0,
    reviewExpense = 0,
    reviewCount = 0;
  const monthlyData: Record<string, { income: number; expense: number }> = {};
  for (const e of ledgerEntries(books)) {
    if (e.status === "VOID" || e.date > today) continue;
    const isReview =
      Boolean(e.reason) ||
      e.fund_id === REVIEW_FUND.id ||
      !fundIds.has(e.fund_id);
    if (isReview) {
      reviewCount += 1;
      if (e.income) reviewIncome = money(reviewIncome + e.amount);
      else reviewExpense = money(reviewExpense + e.amount);
    }
    if (e.income) {
      totalIncome = money(totalIncome + e.amount);
      if (e.date === today) todayIncome = money(todayIncome + e.amount);
    } else {
      totalExpense = money(totalExpense + e.amount);
      if (e.date === today) todayExpense = money(todayExpense + e.amount);
      if (e.source === "bazar") bazarSum = money(bazarSum + e.amount);
    }
    if (!e.date) continue;
    const m = e.date.slice(0, 7),
      key = e.income ? "income" : "expense";
    monthlyData[m] ??= { income: 0, expense: 0 };
    monthlyData[m][key] = money(monthlyData[m][key] + e.amount);
  }
  const activeLegs = journalLegs(books.journals, books.funds).filter(
    (l) => l.date <= today,
  );
  const totalJournalDelta = activeLegs.reduce((sum, l) => sum + l.delta, 0);
  const reviewJournalDelta = activeLegs
    .filter((l) => l.fund_id === REVIEW_FUND.id || !fundIds.has(l.fund_id))
    .reduce((sum, l) => sum + l.delta, 0);
  const ledgerNetBalance = money(totalIncome - totalExpense + totalJournalDelta);
  const reviewBalance = money(reviewIncome - reviewExpense + reviewJournalDelta);
  const balance = money(ledgerNetBalance - reviewBalance);

  return {
    totalIncome,
    balance,
    ledgerNetBalance,
    reviewIncome,
    reviewExpense,
    reviewBalance,
    reviewCount,
    totalExpense,
    todayIncome,
    todayExpense,
    bazarSum,
    expensesSum: money(totalExpense - bazarSum),
    monthlyData,
  };
}
