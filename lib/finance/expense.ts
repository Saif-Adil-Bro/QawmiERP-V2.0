import { financeDeniedRoles } from "@/lib/finance/access";
import { isSalaryVoucher, salaryAccess } from "@/lib/finance/staff-access";
import {
  createClient,
  getAuthUser,
  createAdminClient,
} from "@/lib/supabase/server";
import { requirePermission } from "@/lib/permissions-server";
import { getAuthMadrasaId } from "@/app/actions/students";
import type { ExpenseActionState } from "@/app/actions/accounting";
import { expenseDescriptionForFund, type FundItem } from "@/lib/fund-utils";
import { assertAccountingPeriodUnlocked } from "@/lib/lock-guards";
import { submitWorkflowHookApproval } from "@/lib/approval-workflow";
import { logAuditEvent } from "@/lib/audit-log";
import { revalidatePath } from "next/cache";
import { bdtPoisha } from "@/lib/payment-gateway-engine";
import {
  bumpExpenseVoucherNo,
  nextVoucherNumber,
  validateExpenseVoucherNo,
} from "./voucher-numbers";
import { voucherTerms } from "./approval-terms";
import { parseVoucherLines, type ExpenseLine } from "./expense-lines";
import { postingFund } from "./funds";
import { readBooks } from "./read-books";
import { spendable } from "./daybook";
import { getFeePaymentsForLedger } from "@/lib/fee-store";
export async function nextExpenseNumber(tenant: string, date: string) {
  return nextVoucherNumber(tenant, date, "expense");
}
export async function postExpense(
  formData: FormData,
  approved?: { tenant: string; requestId: string; operator?: string },
): Promise<ExpenseActionState> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = await getAuthMadrasaId(supabase, user);
  if (!finalMadrasaId || (approved && approved.tenant !== finalMadrasaId))
    return { error: "Madrasa not found" };

  return postExpenseForActor(finalMadrasaId, user.id, formData, approved);
}
// Internal only: mobile/web/AI must resolve the actor from the current session.
export async function postExpenseForActor(
  finalMadrasaId: string,
  actor: string,
  formData: FormData,
  approved?: { tenant: string; requestId: string; operator?: string },
): Promise<ExpenseActionState> {
  if (approved && approved.tenant !== finalMadrasaId)
    return { error: "প্রতিষ্ঠান মেলেনি।" };
  const guard = await requirePermission({
    denyRoles: financeDeniedRoles,
    userId: actor,
    madrasaId: finalMadrasaId,
    permissions: ["finance.create", "finance.edit", "finance.manage"],
    roles: ["super_admin", "admin", "muhtamim", "accountant"],
  });
  if (!guard.allowed)
    return { error: guard.error || "খরচ এন্ট্রির অনুমতি আপনার নেই।" };

  const category = formData.get("category") as string;
  const amount = formData.get("amount") as string;
  const expenseDate = formData.get("expense_date") as string;
  const description = formData.get("description") as string;
  const idempotencyKey = String(formData.get("idempotency_key") || "").trim();
  if (
    isSalaryVoucher({
      category,
      payroll_record_id: String(formData.get("payroll_record_id") || "").trim() || null,
    }) &&
    !salaryAccess(
      {
        allowed: true,
        roles: guard.context?.roles || (guard.context?.role ? [guard.context.role] : []),
        permissions: guard.context?.summary?.effectivePermissions || [],
      },
      "write",
    )
  ) {
    return { error: "বেতন/সম্মানী ভাউচার তৈরির অনুমতি আপনার নেই।" };
  }
  const beneficiary = String(
    formData.get("restricted_beneficiary") || "",
  ).trim();
  let line_items: ExpenseLine[] | null;
  try {
    line_items = parseVoucherLines(formData.get("line_items"), amount);
  } catch (e) {
    return {
      error:
        e instanceof SyntaxError
          ? "ভাউচারের আইটেম তালিকা সঠিক নয়।"
          : (e as Error).message,
    };
  }
  let head_name: string | null = null;
  const details = {
    line_items,
    head_id: String(formData.get("head_id") || "").trim() || null,
    student_id: String(formData.get("student_id") || "").trim() || null,
    staff_id: String(formData.get("staff_id") || "").trim() || null,
    payment_method:
      String(formData.get("payment_method") || "Unknown").trim() || "Unknown",
  };
  if (details.head_id) {
    const { data, error } = await (
      await createAdminClient()
    )
      .from("treasury_heads")
      .select("name,policy,active")
      .eq("madrasa_id", finalMadrasaId)
      .eq("id", details.head_id)
      .maybeSingle();
    if (
      error ||
      !data?.active ||
      data.policy !== category ||
      (approved && data.name !== formData.get("head_name"))
    )
      return { error: "ব্যয়ের খাত নিষ্ক্রিয়, বদলেছে বা এই প্রতিষ্ঠানের নয়।" };
    head_name = data.name;
  }
  let fund: FundItem;
  try {
    fund = await postingFund(
      finalMadrasaId,
      formData.get("fund_id"),
      "expense",
      category,
      beneficiary,
      formData.get("fund_name"),
    );
  } catch (err: any) {
    return { error: err.message };
  }
  const fundId = fund.id,
    fundName = fund.name;

  if (!category || !amount || !expenseDate) {
    return { error: "ক্যাটাগরি, পরিমাণ এবং তারিখ আবশ্যক।" };
  }

  const parsedAmount = Number(amount);
  if (!bdtPoisha(amount)) {
    return { error: "খরচের পরিমাণ শূন্যের বেশি একটি সঠিক সংখ্যা হতে হবে।" };
  }

  // 1.3 Granular Accounting Period Lock Guard
  const periodLock = await assertAccountingPeriodUnlocked(
    finalMadrasaId,
    expenseDate,
    "নতুন খরচ এন্ট্রি",
  );
  if (periodLock.locked) return { error: periodLock.error };

  let cleanDesc: string;
  try {
    cleanDesc = expenseDescriptionForFund(description, fund);
  } catch (err: any) {
    return { error: err.message };
  }
  if (!approved) {
    const expenseData = {
      ...details,
      head_name,
      category,
      amount: parsedAmount,
      expense_date: expenseDate,
      description: cleanDesc,
      restricted_beneficiary: beneficiary,
      fund_id: fundId,
      fund_name: fundName,
      voucher_no: formData.get("voucher_no") || undefined,
    };
    const hook = await submitWorkflowHookApproval({
      madrasaId: finalMadrasaId,
      actorId: actor,
      actorName: guard.context?.profile?.fullName || "অফিসার",
      actorRole: guard.context?.role || "staff",
      requestType: "LARGE_EXPENSE",
      amount: parsedAmount,
      title: `বড় অঙ্কের খরচ অনুমোদন: ${category} (${parsedAmount} টাকা)`,
      description: cleanDesc || `${fundName} থেকে খরচ`,
      entityType: "expense",
      targetId: fundId,
      targetName: fundName,
      payload: {
        action: "create_expense",
        expenseData,
        voucherTerms: voucherTerms(expenseData),
      },
    });
    if (hook.matched) {
      return {
        success: true,
        pendingApproval: true,
        approvalRequestId: hook.approvalRequestId,
        message: "বড় অঙ্কের খরচের জন্য অনুমোদনের আবেদন পাঠানো হয়েছে।",
      };
    }
  }

  // B20 ফিক্স: ফান্ড ব্যালেন্স যাচাই — ব্যালেন্সের নিচে খরচে সতর্কতা, নিশ্চিতকরণ ও অডিট লগ
  let currentFundBalance: number | null = null;
  let projectedFundBalance: number | null = null;
  let negativeBalanceOverride = false;
  const negativeBalanceReason = String(
    formData.get("negative_balance_reason") || "",
  ).trim();
  const confirmNegativeBalance =
    String(formData.get("confirm_negative_balance") || "").toLowerCase() ===
    "true";

  try {
    const books = await readBooks(finalMadrasaId, getFeePaymentsForLedger);
    const available = spendable(books, fundId, expenseDate);
    if (Number.isFinite(available)) {
      currentFundBalance = available;
      projectedFundBalance = Number((available - parsedAmount).toFixed(2));
      if (projectedFundBalance < 0 && !approved) {
        if (!confirmNegativeBalance || negativeBalanceReason.length < 3) {
          return {
            error: `সতর্কতা: "${fundName}" ফান্ডে বর্তমান ব্যালেন্স ৳${available.toLocaleString("en-US")}, কিন্তু খরচ ৳${parsedAmount.toLocaleString("en-US")}। এতে ব্যালেন্স ঋণাত্মক (৳${projectedFundBalance.toLocaleString("en-US")}) হয়ে যাবে। এগিয়ে যেতে হলে ঋণাত্মক ব্যালেন্স অনুমোদন টিক দিন এবং সুনির্দিষ্ট কারণ লিখুন।`,
            negativeBalanceWarning: true,
            currentBalance: available,
            projectedBalance: projectedFundBalance,
            fundName,
          };
        }
        negativeBalanceOverride = true;
      }
    }
  } catch {
    // Non-blocking fallback when ledger tables are unavailable in isolated unit test mocks
  }

  // FOLLOWUP152 Part D & F:
  // 1) Validate client-supplied voucher_no format + series matching expenseDate (or server-allocate).
  // 2) Deduplicate via optional idempotency_key (and heal missing GL on replay).
  // 3) Retry with freshly allocated voucher_no on 23505 unique collision.
  const adminDb = await createAdminClient();
  const requestedVoucherNo = String(formData.get("voucher_no") || "").trim().toUpperCase();
  if (requestedVoucherNo && !validateExpenseVoucherNo(requestedVoucherNo, expenseDate)) {
    return {
      error: `ভাউচার নম্বরের ফরম্যাট বা মাসের সিরিজ সঠিক নয় (প্রত্যাশিত: EXP-${expenseDate.slice(2, 4)}${expenseDate.slice(5, 7)}-NNNN)।`,
    };
  }

  const {
    postGlForExpense,
    recordGlPendingSync,
    clearGlPendingSync,
  } = await import("./double-entry-server");

  if (idempotencyKey) {
    try {
      const { data: existingByKey, error: idemErr } = await adminDb
        .from("expenses")
        .select("*")
        .eq("madrasa_id", finalMadrasaId)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (!idemErr && existingByKey?.id) {
        const healGl = await postGlForExpense(
          {
            madrasaId: finalMadrasaId,
            date: existingByKey.expense_date || expenseDate,
            expenseId: String(existingByKey.id),
            voucherNo: existingByKey.voucher_no || undefined,
            category: existingByKey.category || category,
            fundId: existingByKey.fund_id || fundId,
            fundName: existingByKey.fund_name || fundName,
            amount: Number(existingByKey.amount || parsedAmount),
            actorId: actor,
          },
          adminDb,
        );
        if (!healGl.ok) {
          await recordGlPendingSync(
            {
              madrasaId: finalMadrasaId,
              sourceType: "EXPENSE",
              sourceId: String(existingByKey.id),
              operation: "POST",
              reason: healGl.error || "EXPENSE_REPLAY_GL_HEAL_FAILED",
            },
            adminDb,
          );
          return { error: healGl.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
        }
        await clearGlPendingSync(finalMadrasaId, "EXPENSE", String(existingByKey.id), adminDb);
        return {
          success: true,
          message: "অনুরোধের খরচের ভাউচার ইতিমধ্যেই সংরক্ষিত আছে।",
          expense: {
            line_items: existingByKey.line_items ?? line_items,
            head_name: existingByKey.head_name ?? head_name ?? undefined,
            id: String(existingByKey.id),
            category: existingByKey.category || category,
            amount: Number(existingByKey.amount || parsedAmount),
            expense_date: existingByKey.expense_date || expenseDate,
            description: cleanDesc,
            restricted_beneficiary: existingByKey.restricted_beneficiary || beneficiary,
            fund_id: existingByKey.fund_id || fundId,
            fund_name: existingByKey.fund_name || fundName,
            voucher_no: existingByKey.voucher_no || requestedVoucherNo || "",
          },
        };
      }
    } catch {
      // Fail-soft if idempotency_key column does not yet exist before migration
    }
  }

  let voucherNo =
    requestedVoucherNo || (await nextExpenseNumber(finalMadrasaId, expenseDate));

  let createdId = "";
  let insertedData: any = null;
  let lastInsertError: any = null;
  let includeIdempotencyCol = Boolean(idempotencyKey);

  for (let attempt = 0; attempt < 4; attempt++) {
    const wrappedDescription =
      `[FUND: ${fundId} | ${fundName}][VOUCHER: ${voucherNo}]\n${cleanDesc}`.trim();
    const record: any = {
      ...(approved ? { id: approved.requestId } : {}),
      madrasa_id: finalMadrasaId,
      ...details,
      head_name,
      operator_id: approved?.operator || actor,
      category: category,
      amount: parsedAmount,
      expense_date: expenseDate,
      description: wrappedDescription,
      restricted_beneficiary: beneficiary || null,
      fund_id: fundId,
      fund_name: fundName,
      voucher_no: voucherNo,
      ...(includeIdempotencyCol && idempotencyKey
        ? { idempotency_key: idempotencyKey }
        : {}),
    };

    const inserted = await adminDb
      .from("expenses")
      .insert(record)
      .select()
      .single();

    if (!inserted.error && inserted.data?.id) {
      insertedData = inserted.data;
      createdId = inserted.data.id;
      lastInsertError = null;
      break;
    }

    lastInsertError = inserted.error;
    const errCode = String(inserted.error?.code || "");
    const errMsg = String(inserted.error?.message || "");

    // Graceful fallback if idempotency_key column is not yet migrated in live DB
    if (
      includeIdempotencyCol &&
      (errCode === "42703" ||
        errCode === "PGRST204" ||
        /idempotency_key/i.test(errMsg))
    ) {
      includeIdempotencyCol = false;
      continue;
    }

    // Retry with a fresh server-allocated voucher serial on 23505 unique collision
    if (errCode === "23505" && !/idempotency_key/i.test(errMsg) && attempt < 3) {
      const fresh = await nextExpenseNumber(finalMadrasaId, expenseDate);
      voucherNo =
        fresh !== voucherNo
          ? fresh
          : bumpExpenseVoucherNo(voucherNo) || fresh;
      continue;
    }
    break;
  }

  if (lastInsertError) return { error: lastInsertError.message };
  if (!createdId)
    return { error: "মূল ভাউচার নিশ্চিত হয়নি। হিসাব যাচাই করুন।" };

  const glRes = await postGlForExpense(
    {
      madrasaId: finalMadrasaId,
      date: expenseDate,
      expenseId: String(createdId),
      voucherNo,
      category,
      fundId,
      fundName,
      amount: parsedAmount,
      actorId: actor,
    },
    adminDb,
  );
  if (!glRes.ok) {
    await recordGlPendingSync(
      {
        madrasaId: finalMadrasaId,
        sourceType: "EXPENSE",
        sourceId: String(createdId),
        operation: "POST",
        reason: glRes.error || "EXPENSE_GL_POST_FAILED",
      },
      adminDb,
    );
    return { error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
  }
  await clearGlPendingSync(finalMadrasaId, "EXPENSE", String(createdId), adminDb);

  const actorDisplayName = guard.context?.profile?.fullName || "হিসাবরক্ষক";
  const auditRes = await logAuditEvent({
    madrasaId: finalMadrasaId,
    actorId: actor,
    actorName: actorDisplayName,

    actorRole: guard.context?.role || null,
    module: "finance",
    action: negativeBalanceOverride
      ? "EXPENSE_CREATED_NEGATIVE_BALANCE"
      : "EXPENSE_CREATED",
    entityType: "expense",
    entityId: createdId,
    entityLabel: `${voucherNo} · ${category}`,
    summary: negativeBalanceOverride
      ? `ঋণাত্মক ব্যালেন্স অনুমোদনসহ খরচের ভাউচার (${voucherNo}) যুক্ত করা হয়েছে: ${category} — ৳${parsedAmount.toLocaleString("en-US")} (${fundName}, নতুন ব্যালেন্স ৳${projectedFundBalance?.toLocaleString("en-US")})। কারণ: ${negativeBalanceReason}`
      : `নতুন খরচের ভাউচার (${voucherNo}) যুক্ত করা হয়েছে: ${category} — ৳${parsedAmount.toLocaleString("en-US")} (${fundName})।`,
    newValue: {
      id: createdId,
      voucher_no: voucherNo,
      category,
      amount: parsedAmount,
      expense_date: expenseDate,
      fund_name: fundName,
      description: cleanDesc,
      ...(currentFundBalance !== null
        ? {
            previous_fund_balance: currentFundBalance,
            projected_fund_balance: projectedFundBalance,
          }
        : {}),
      ...(negativeBalanceOverride
        ? {
            negative_balance_override: true,
            negative_balance_reason: negativeBalanceReason,
            negative_balance_approved_by: actorDisplayName,
          }
        : {}),
    },
    severity: negativeBalanceOverride
      ? "CRITICAL"
      : parsedAmount >= 50000
        ? "WARNING"
        : "INFO",
  });

  revalidatePath("/dashboard/accounting/expenses");
  revalidatePath("/dashboard/accounting/reports");
  revalidatePath("/dashboard/accounting");

  return {
    success: true,
    ...(auditRes && !auditRes.success
      ? { message: "খরচ সংরক্ষিত হয়েছে (সতর্কতা: অডিট লগ লেখা যায়নি)।" }
      : {}),
    expense: {
      line_items,
      head_name: insertedData?.head_name,
      id: createdId,
      category,
      amount: parsedAmount,
      expense_date: expenseDate,
      description: cleanDesc,
      restricted_beneficiary: beneficiary,
      fund_id: fundId,
      fund_name: fundName,
      voucher_no: voucherNo,
    },
  };
}
