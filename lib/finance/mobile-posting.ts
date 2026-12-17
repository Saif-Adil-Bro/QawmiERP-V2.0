import { postExpenseForActor } from "./expense";
import { bdtPoisha } from "@/lib/payment-gateway-engine";
import { nextVoucherNumber } from "./voucher-numbers";
import { toDhakaDateString } from "@/lib/date-utils";
import { changeVoucherStatus } from "./voucher-status";
import { getMadrasaMetadata } from "@/lib/sessions";
import {
  mobileSuccess,
  mobileError,
  type MobileAuthContext,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import { postingFund, type FundUse } from "./funds";

const ALLOWED_BAZAR_KEYS = new Set([
  "madrasa_id",
  "amount",
  "expense_date",
  "items_details",
  "voucher_no",
  "buyer_name",
  "payment_method",
  "fund_id",
  "fund_name",
  "operator_id",
]);

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const dt = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === value;
}

export function validateMobilePosting(use: FundUse): MobileWriteCheck {
  return async ({ db, tenant, actor, id, payload, operation }) => {
    try {
      if (operation === "delete" && id) {
        const done = await changeVoucherStatus(
          tenant,
          actor,
          use === "bazar" ? `bazar_${id}` : id,
          use === "deposit",
          String(payload.reason || ""),
          true,
        );
        if (!done) return mobileError("Posting not found", 404, "NOT_FOUND");
        const { reverseGlForSource } = await import("./double-entry-server");
        const glRev = await reverseGlForSource(
          {
            madrasaId: tenant,
            sourceType:
              use === "deposit" ? "DONATION" : use === "bazar" ? "BAZAR" : "EXPENSE",
            sourceId: id,
            reason: String(payload.reason || "মোবাইল থেকে বাতিল"),
            actorId: actor,
          },
          db,
        );
        if (!glRev.ok) {
          return mobileError(
            glRev.error || "জেনারেল লেজার রিভার্সাল ব্যর্থ হয়েছে।",
            500,
            "GL_REVERSAL_ERROR",
          );
        }
        return mobileSuccess(
          { id, status: "VOID", deleted: false },
          "Posting voided",
        );
      }
      if ('operator_id' in payload || 'head_name' in payload) throw Error('Operator and head label are server assigned');
      if(!id && use!=='expense') {payload.operator_id=actor;payload.payment_method=payload.payment_method||'Unknown';}
      if (payload.amount != null && (!bdtPoisha(payload.amount) || Number(payload.amount) <= 0))
        throw Error("Invalid posting amount");
      if (use === "bazar") {
        if (!id) {
          payload.expense_date = String(payload.expense_date || toDhakaDateString());
        }
        if (payload.expense_date != null) {
          const expDate = String(payload.expense_date);
          if (!isValidIsoDate(expDate) || expDate > toDhakaDateString()) {
            throw Error("সঠিক বাজারের তারিখ (YYYY-MM-DD, ভবিষ্যতের নয়) দিন");
          }
        }
        for (const k of Object.keys(payload)) {
          if (!ALLOWED_BAZAR_KEYS.has(k) || (id && k === "madrasa_id")) {
            delete payload[k];
          }
        }
      }
      if (!id && use === "expense") {
        if ("status" in payload || "payroll_record_id" in payload)
          throw Error("Use the source voucher workflow");
        if (!payload.amount || !payload.category || !payload.fund_id)
          throw Error("Amount, category and fund are required");
        const form = new FormData();
        for (const k of [
          "fund_id",
          "fund_name",
          "restricted_beneficiary",
          "category",
          "amount",
          "description", "head_id", "student_id", "staff_id", "payment_method",
          "voucher_no",
        ])
          if (payload[k] != null) form.set(k, String(payload[k]));
        if(payload.line_items!=null) form.set("line_items",JSON.stringify(payload.line_items));
        form.set(
          "expense_date",
          String(payload.expense_date || toDhakaDateString()),
        );
        const r = await postExpenseForActor(tenant, actor, form);
        return r.error
          ? mobileError(r.error, 400, "EXPENSE_NOT_POSTED")
          : mobileSuccess(
              r.pendingApproval
                ? {
                    pendingApproval: true,
                    approvalRequestId: r.approvalRequestId,
                  }
                : r.expense,
              r.message || "Posted",
              undefined,
              r.pendingApproval ? 202 : 201,
            );
      }
      if (!id && use === "bazar" && !payload.voucher_no)
        payload.voucher_no = await nextVoucherNumber(
          tenant,
          String(payload.expense_date || toDhakaDateString()),
          "bazar",
        );
      let current: any;
      if (id) {
        const table =
          use === "expense"
            ? "expenses"
            : use === "bazar"
              ? "bazar_expenses"
              : "donations";
        const { data, error } = await db
          .from(table)
          .select("*")
          .eq("madrasa_id", tenant)
          .eq("id", id)
          .single();
        if (error || !data)
          return mobileError("Posting not found", 404, "NOT_FOUND");
        current = data;
        if (use === "deposit") {
          const meta = await getMadrasaMetadata(tenant, true);
          if (
            [
              "donor_subscription_payments",
              "donation_box_logs",
              "qurbani_leather_records",
              "leather_batches",
              "online_donations",
            ].some((k) =>
              (meta[k] || []).some(
                (r: any) =>
                  r.id === data.id ||
                  r.accounting_record_id === data.id ||
                  (data.receipt_no &&
                    [r.receipt_no, r.trx_id].includes(data.receipt_no)),
              ),
            )
          )
            return mobileError(
              "Change a linked posting in its source workflow",
              409,
              "SOURCE_VOUCHER",
            );
        }
      }
      if (
        "status" in payload ||
        "voided_at" in payload ||
        "void_reason" in payload
      )
        throw new Error("Use the voucher cancellation or restoration workflow");
      const fund = await postingFund(
        tenant,
        payload.fund_id ?? current?.fund_id,
        use,
        String(payload.category ?? current?.category ?? ""),
        String(
          payload.restricted_beneficiary ??
            current?.restricted_beneficiary ??
            "",
        ),
      );
      if (
        (payload.fund_name && payload.fund_name !== fund.name) ||
        (use === "deposit" &&
          payload.donation_type &&
          payload.donation_type !== fund.name &&
          payload.donation_type !== fund.code)
      )
        throw new Error("Fund label does not match the selected fund");
      payload.fund_name = fund.name;
      if (use === "deposit") payload.donation_type = fund.name;
      if ("payroll_record_id" in payload)
        throw new Error("Use the payroll payment action");
    } catch (e: any) {
      return mobileError(e.message, 400, "INVALID_FUND");
    }
  };
}

/**
 * Mirrors mobile CRUD creates and updates on `donations`, `expenses`, and
 * `bazar_expenses` into the double-entry General Ledger.
 * - Create: idempotent GL posting.
 * - Update: reverses prior GL entry for the row (if any) and re-posts updated amounts/fund/category.
 * - Voided rows are skipped so cancelled vouchers are never re-posted.
 */
export function syncMobilePostingGl(
  use: FundUse,
  mode: "create" | "update",
): (row: any, ctx: MobileAuthContext, db?: any) => Promise<boolean> {
  return async (row, ctx, db) => {
    if (!row?.id || !ctx?.madrasaId) return true;
    const isVoid =
      String(row.status || "").toUpperCase() === "VOID" ||
      String(row.description || row.items_details || row.notes || "").includes("[VOID:");
    if (isVoid) return true;

    const {
      postGlForBazarExpense,
      postGlForDonation,
      postGlForExpense,
      reverseGlForSource,
    } = await import("./double-entry-server");

    if (mode === "update") {
      const rev = await reverseGlForSource(
        {
          madrasaId: ctx.madrasaId,
          sourceType:
            use === "deposit" ? "DONATION" : use === "bazar" ? "BAZAR" : "EXPENSE",
          sourceId: String(row.id),
          reason:
            use === "deposit"
              ? "মোবাইল থেকে অনুদান সংশোধন"
              : use === "bazar"
                ? "মোবাইল থেকে বাজার সংশোধন"
                : "মোবাইল থেকে খরচ সংশোধন",
          actorId: ctx.userId,
        },
        db,
      );
      if (!rev.ok) return false;
    }

    if (use === "deposit") {
      const res = await postGlForDonation(
        {
          madrasaId: ctx.madrasaId,
          date: row.donation_date || toDhakaDateString(),
          donationId: String(row.id),
          receiptNo: row.receipt_no || undefined,
          fundId: row.fund_id || "fund-general",
          fundName: row.fund_name || row.donation_type || undefined,
          amount: Number(row.amount || 0),
          donorLabel: row.donors?.name || "সম্মানিত দাতা",
          actorId: ctx.userId,
        },
        db,
      );
      return res.ok;
    }

    if (use === "bazar") {
      const res = await postGlForBazarExpense(
        {
          madrasaId: ctx.madrasaId,
          date: row.expense_date || toDhakaDateString(),
          bazarId: String(row.id),
          fundId: row.fund_id || "fund-lillah",
          fundName: row.fund_name || undefined,
          amount: Number(row.amount || 0),
          buyerName: row.buyer_name || undefined,
          actorId: ctx.userId,
        },
        db,
      );
      return res.ok;
    }

    const res = await postGlForExpense(
      {
        madrasaId: ctx.madrasaId,
        date: row.expense_date || toDhakaDateString(),
        expenseId: String(row.id),
        voucherNo: row.voucher_no || undefined,
        category: row.category || "সাধারণ ব্যয়",
        fundId: row.fund_id || "fund-general",
        fundName: row.fund_name || undefined,
        amount: Number(row.amount || 0),
        actorId: ctx.userId,
      },
      db,
    );
    return res.ok;
  };
}
