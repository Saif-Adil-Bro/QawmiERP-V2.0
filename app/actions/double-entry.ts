"use server";

import { revalidatePath } from "next/cache";
import { treasuryAccess } from "@/lib/finance/treasury-access";
import { readBooks } from "@/lib/finance/read-books";
import { periodLines } from "@/lib/finance/statement";
import { financeRows } from "@/lib/finance/funds";
import { getFeeMetadata } from "./fee-management";
import { toDhakaDateString } from "@/lib/date-utils";
import {
  getGlOverviewStatus,
  postOpeningBalanceJournal,
  reverseJournalEntry,
} from "@/lib/finance/double-entry-server";

const ACCOUNTING_BASE = "/dashboard/accounting";

export async function getGlHubStatusAction() {
  try {
    const { db, tenant } = await treasuryAccess();
    return await getGlOverviewStatus(tenant, db);
  } catch {
    return {
      schemaReady: false,
      openingPosted: false,
      openingDate: null,
      journalCount: 0,
    };
  }
}

/**
 * One-time idempotent action (tenant admin only, audit-logged) that generates
 * ONE opening journal entry per madrasa from the current single-entry books:
 *   - Fee Receivables = current total unpaid student dues
 *   - Per-fund Cash & Fund Balances = current per-fund net closing balances
 *     (faithfully supporting negative fund nets)
 *   - Income & Expense accounts start at 0 from the activation date.
 */
export async function activateDoubleEntryOpeningBalancesAction(): Promise<{
  ok: boolean;
  alreadyInitialized?: boolean;
  entryId?: string;
  message?: string;
  error?: string;
}> {
  try {
    const { db, tenant, actor, gate } = await treasuryAccess("manage");
    const today = toDhakaDateString();

    const [books, expenseHeads] = await Promise.all([
      readBooks(tenant, getFeeMetadata),
      financeRows(db, tenant, "treasury_heads", "id,name,policy,active").catch(() => []),
    ]);

    // Compute exact current per-fund net balances from the existing books
    const statementLines = periodLines({
      funds: books.funds,
      start: "1970-01-01",
      end: "2099-12-31",
      donations: books.donations,
      expenses: books.expenses,
      bazar: books.bazar,
      meta: books.meta,
      payments: books.payments,
      journals: books.journals,
      bills: books.bills,
      feeTypes: books.feeTypes,
    });

    const fundNets = statementLines
      .filter((l) => l.fundId !== "__review__")
      .map((l) => ({
        fundId: l.fundId,
        fundName: l.fundName,
        netBalance: l.closingBalance,
      }));

    // Compute exact current total student fee dues from the merged fee store
    const totalDue = (books.bills || []).reduce((sum: number, b: any) => {
      if (String(b?.status || "").toUpperCase() === "WAIVED") return sum;
      const due = Number(b?.due_amount ?? 0);
      return sum + (Number.isFinite(due) && due > 0 ? due : 0);
    }, 0);

    const res = await postOpeningBalanceJournal(
      {
        madrasaId: tenant,
        asOfDate: today,
        totalDue: Math.round(totalDue * 100) / 100,
        fundNets,
        funds: books.funds,
        feeTypes: books.feeTypes,
        expenseHeads,
        actorId: actor,
        actorEmail: gate.user?.email || null,
      },
      db
    );

    if (!res.ok) {
      return { ok: false, error: res.error || "প্রারম্ভিক স্থিতি পোস্ট করা যায়নি।" };
    }

    revalidatePath(ACCOUNTING_BASE, "layout");
    revalidatePath(`${ACCOUNTING_BASE}/chart-of-accounts`);
    revalidatePath(`${ACCOUNTING_BASE}/general-ledger`);
    revalidatePath(`${ACCOUNTING_BASE}/trial-balance`);

    if (res.alreadyInitialized) {
      return {
        ok: true,
        alreadyInitialized: true,
        entryId: res.entryId,
        message: "প্রারম্ভিক স্থিতি ইতিমধ্যেই চালু করা হয়েছে।",
      };
    }

    return {
      ok: true,
      entryId: res.entryId,
      message: "প্রারম্ভিক স্থিতি সফলভাবে জেনারেল লেজারে পোস্ট হয়েছে।",
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || "প্রারম্ভিক স্থিতি চালু করতে সমস্যা হয়েছে।",
    };
  }
}

/**
 * Immutable reversal action for a posted GL journal entry (tenant admin / finance.manage only).
 */
export async function reverseGlJournalEntryAction(input: {
  entryId: string;
  reason?: string;
}): Promise<{
  ok: boolean;
  reversalEntryId?: string;
  divergenceWarning?: string;
  linkedSource?: { sourceType: string; sourceId: string | null } | null;
  auditWarning?: string;
  error?: string;
}> {
  try {
    const { db, tenant, actor, gate } = await treasuryAccess("manage");
    const res = await reverseJournalEntry(
      {
        madrasaId: tenant,
        originalEntryId: input.entryId,
        reason: input.reason,
        actorId: actor,
      },
      db
    );
    if (!res.ok) {
      return { ok: false, error: res.error || "জার্নাল রিভার্স করা যায়নি।" };
    }

    const auditRes = gate.logAudit
      ? await gate.logAudit({
          module: "finance",
          action: "GL_JOURNAL_REVERSED",
          entityType: "gl_journal_entry",
          entityId: input.entryId,
          entityLabel: res.entryId || input.entryId,
          summary: `ম্যানুয়াল GL রিভার্সাল সম্পন্ন (${input.entryId} → ${res.entryId || ""})। কারণ: ${input.reason || "সংশোধন"}`,
          newValue: {
            originalEntryId: input.entryId,
            reversalEntryId: res.entryId || null,
            linkedSource: res.linkedSource || null,
            divergenceWarning: res.divergenceWarning || null,
          },
          severity: "CRITICAL",
        })
      : { success: true };

    revalidatePath(ACCOUNTING_BASE, "layout");
    revalidatePath(`${ACCOUNTING_BASE}/chart-of-accounts`);
    revalidatePath(`${ACCOUNTING_BASE}/general-ledger`);
    revalidatePath(`${ACCOUNTING_BASE}/trial-balance`);

    return {
      ok: true,
      reversalEntryId: res.entryId,
      ...(res.divergenceWarning ? { divergenceWarning: res.divergenceWarning } : {}),
      ...(res.linkedSource ? { linkedSource: res.linkedSource } : {}),
      ...(auditRes && !auditRes.success
        ? { auditWarning: "জার্নাল রিভার্স হয়েছে, তবে অডিট লগ লেখা যায়নি।" }
        : {}),
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || "জার্নাল রিভার্স করা যায়নি।" };
  }
}

