import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { validDate } from "@/lib/finance/daybook";
import { bdtPoisha } from "@/lib/payment-gateway-engine";
import { toDhakaDateString } from "@/lib/date-utils";
import type { PostJournalEntryResult } from "@/lib/finance/double-entry-server";
import {
  formatJournalVoucherNo,
  lookupPostedJournalSeq,
} from "@/lib/finance/journal";
export {
  OPENING_BALANCE_LABEL_BN,
  OPENING_BALANCE_IMMUTABILITY_HINT_BN,
  formatOpeningBalanceMemo,
} from "@/lib/finance/journal";

export interface PostFundOpeningJournalParams {
  tenant: string;
  actor: string;
  fundId: string;
  fundName?: string;
  amount: string | number;
  effectiveDate: string;
  memo: string;
  idempotencyKey?: string;
}

export type PostFundOpeningJournalResult =
  | {
      ok: true;
      voucherKey: string;
      voucherNo: string;
      jvSeq: number | null;
      amount: number;
      date: string;
      memo: string;
    }
  | {
      ok: false;
      error: string;
    };

export interface PostFundOpeningJournalDeps {
  db?: any;
  postGl?: (
    params: {
      madrasaId: string;
      date: string;
      journalId: string;
      jvSeq?: number | null;
      fundId: string;
      fundName?: string;
      amount: number;
      reason?: string;
      actorId?: string | null;
    },
    dbClient?: any,
  ) => Promise<PostJournalEntryResult>;
}

/**
 * Single shared server helper for posting a fund OPENING balance journal.
 * Reuses the exact `treasury_post_journal` RPC (`kind_ = "OPENING"`) +
 * `postGlForJournalOpening` GL posting path used by `recordJournal`.
 */
export async function postFundOpeningJournal(
  params: PostFundOpeningJournalParams,
  deps?: PostFundOpeningJournalDeps,
): Promise<PostFundOpeningJournalResult> {
  const { tenant, actor, fundId } = params;
  if (!tenant || !actor || !fundId) {
    return { ok: false, error: "প্রতিষ্ঠান, ব্যবহারকারী ও ফান্ড নির্বাচন আবশ্যক।" };
  }

  const effectiveDate = String(params.effectiveDate || "").trim();
  if (!validDate(effectiveDate)) {
    return { ok: false, error: "সঠিক কার্যকর তারিখ দিন।" };
  }
  if (effectiveDate > toDhakaDateString()) {
    return { ok: false, error: "ভবিষ্যতের তারিখে প্রারম্ভিক স্থিতি পোস্ট করা যাবে না।" };
  }

  const poisha = bdtPoisha(String(params.amount ?? "").trim());
  if (poisha === null || poisha <= 0) {
    return { ok: false, error: "পয়সা পর্যন্ত সঠিক ধনাত্মক পরিমাণ দিন।" };
  }
  const normalizedAmount = poisha / 100;

  const cleanMemo = String(params.memo || "").trim().slice(0, 500);
  if (!cleanMemo) {
    return { ok: false, error: "কারণ বা বিবরণ আবশ্যক।" };
  }

  const key = String(params.idempotencyKey || "").trim() || randomUUID();

  try {
    const db = deps?.db || (await createAdminClient());
    const { data: postedKey, error } = await db.rpc("treasury_post_journal", {
      t: tenant,
      a: actor,
      k: key,
      d: effectiveDate,
      kind_: "OPENING",
      src: null,
      dst: fundId,
      n: normalizedAmount,
      memo: cleanMemo,
      rev: null,
      available: null,
    });

    if (error) {
      const msg = ["PGRST202", "42P01", "42883", "PGRST205"].includes(error.code || "")
        ? "হিসাবের দ্বিতীয় ধাপের মাইগ্রেশন প্রয়োগ করুন।"
        : error.message || "প্রারম্ভিক স্থিতি পোস্ট করা যায়নি।";
      return { ok: false, error: msg };
    }

    const voucherKey = String(postedKey || key);
    const jvSeq = await lookupPostedJournalSeq(db, tenant, voucherKey);
    const voucherNo = formatJournalVoucherNo(voucherKey, jvSeq);

    const postGl =
      deps?.postGl ||
      (await import("@/lib/finance/double-entry-server")).postGlForJournalOpening;

    const glRes = await postGl(
      {
        madrasaId: tenant,
        date: effectiveDate,
        journalId: voucherKey,
        ...(jvSeq !== null ? { jvSeq } : {}),
        fundId,
        ...(params.fundName ? { fundName: params.fundName } : {}),
        amount: normalizedAmount,
        reason: cleanMemo,
        actorId: actor,
      },
      db,
    );

    if (!glRes.ok) {
      return {
        ok: false,
        error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।",
      };
    }

    return {
      ok: true,
      voucherKey,
      voucherNo,
      jvSeq,
      amount: normalizedAmount,
      date: effectiveDate,
      memo: cleanMemo,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || "প্রারম্ভিক স্থিতি পোস্ট করতে অপ্রত্যাশিত ত্রুটি হয়েছে।",
    };
  }
}
