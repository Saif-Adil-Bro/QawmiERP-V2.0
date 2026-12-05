"use server";

import { toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { getAuthMadrasaId } from "@/app/actions/students";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import { logAuditEvent } from "@/lib/audit-log";
import { postingFund } from "@/lib/finance/funds";
import {
  computeOverdueFine,
  DEFAULT_LIBRARY_FINE_POLICY,
  generateNextLibraryBarcode,
  LIBRARY_FINE_POLICY_KEY,
  LIBRARY_SETTINGS_NAMESPACE,
  sanitizeLibraryFinePolicy,
  type LibraryFinePolicy,
  type LibraryFineStatus,
} from "@/lib/library/library-domain";
import {
  allocateLockedTenantSerial,
  computeNextSerial,
  withTenantSerialLock,
} from "@/lib/document-serials";

function isMissingRound16ColumnError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; details?: string };
  const code = String(err.code || "");
  const msg = `${err.message || ""} ${err.details || ""}`.toLowerCase();
  if (code === "42703" || code === "PGRST204") return true;
  return (
    (msg.includes("barcode") ||
      msg.includes("fine_amount") ||
      msg.includes("fine_status") ||
      msg.includes("fine_paid_at") ||
      msg.includes("fine_waived_reason")) &&
    (msg.includes("does not exist") || msg.includes("schema cache") || msg.includes("could not find"))
  );
}

export async function getBooks() {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return [];

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return [];

  const { data, error } = await supabase
    .from("books")
    .select("*")
    .eq("madrasa_id", madrasaId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Error fetching books:", error);
    return [];
  }
  return data || [];
}

export async function createBook(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("library");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "অননুমোদিত অ্যাক্সেস (Unauthorized)" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const title = (formData.get("title") as string)?.trim();
  const author = (formData.get("author") as string)?.trim();
  const category = (formData.get("category") as string)?.trim();
  const totalCopiesStr = formData.get("total_copies") as string;

  if (!title) {
    return { error: "কিতাবের নাম আবশ্যক।" };
  }

  const totalCopies = Math.max(1, parseInt(totalCopiesStr, 10) || 1);

  // Generate unique per-tenant accession barcode (LIB-0001, LIB-0002, ...)
  let barcode: string | null = null;
  try {
    const { data: existingRows, error: codeErr } = await supabase
      .from("books")
      .select("barcode")
      .eq("madrasa_id", madrasaId);
    if (!codeErr && Array.isArray(existingRows)) {
      barcode = generateNextLibraryBarcode(existingRows.map((r: any) => r.barcode));
    }
  } catch {
    barcode = null;
  }

  const basePayload = {
    madrasa_id: madrasaId,
    title,
    author: author || null,
    category: category || null,
    total_copies: totalCopies,
    available_copies: totalCopies,
  };

  let insertError: any = null;
  if (barcode) {
    const res = await supabase.from("books").insert({ ...basePayload, barcode });
    insertError = res.error;
    // Pre-migration safety: if Round 16 `barcode` column is not yet added, retry without it
    if (insertError && isMissingRound16ColumnError(insertError)) {
      const retry = await supabase.from("books").insert(basePayload);
      insertError = retry.error;
      barcode = null;
    }
  } else {
    const res = await supabase.from("books").insert(basePayload);
    insertError = res.error;
  }

  if (insertError) {
    console.error("Error creating book:", insertError);
    return { error: `কিতাব যোগ করতে ত্রুটি: ${insertError.message}` };
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/books");
  return { success: true, barcode };
}

export async function backfillBookBarcodes() {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const { data: rows, error } = await supabase
    .from("books")
    .select("id, barcode, created_at")
    .eq("madrasa_id", madrasaId)
    .order("created_at", { ascending: true });

  if (error) {
    if (isMissingRound16ColumnError(error)) {
      return {
        error:
          "বারকোড কলাম তৈরি হয়নি। প্রথমে Round 16 মাইগ্রেশন (supabase_round16_library_barcodes_fines_migration.sql) প্রয়োগ করুন।",
      };
    }
    return { error: `বারকোড লোড করতে ত্রুটি: ${error.message}` };
  }

  const allBooks = Array.isArray(rows) ? rows : [];
  const existingCodes: Array<string | null | undefined> = allBooks.map((b: any) => b.barcode);
  const missing = allBooks.filter((b: any) => !b.barcode || !String(b.barcode).trim());

  let updatedCount = 0;
  for (const book of missing) {
    const nextCode = generateNextLibraryBarcode(existingCodes);
    existingCodes.push(nextCode);

    const { error: updErr } = await supabase
      .from("books")
      .update({ barcode: nextCode })
      .eq("id", book.id)
      .eq("madrasa_id", madrasaId)
      .is("barcode", null);

    if (updErr) {
      if (isMissingRound16ColumnError(updErr)) {
        return {
          error:
            "বারকোড কলাম তৈরি হয়নি। প্রথমে Round 16 মাইগ্রেশন (supabase_round16_library_barcodes_fines_migration.sql) প্রয়োগ করুন।",
        };
      }
      return { error: `বারকোড আপডেটে ত্রুটি: ${updErr.message}` };
    }
    updatedCount += 1;
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/books");
  revalidatePath("/dashboard/library/issue");
  revalidatePath("/dashboard/library/return");

  return {
    success: true,
    updatedCount,
    totalBooks: allBooks.length,
  };
}

export async function updateBook(id: string, prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("library");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

  const title = formData.get("title") as string;
  const author = formData.get("author") as string;
  const category = formData.get("category") as string;
  const totalCopiesStr = formData.get("total_copies") as string;

  if (!title) {
    return { error: "কিতাবের নাম আবশ্যক।" };
  }

  // Get current book to adjust available copies
  const { data: book, error: getError } = await supabase
    .from("books")
    .select("*")
    .eq("id", id)
    .single();

  if (getError || !book) {
    return { error: "কিতাবটি খুঁজে পাওয়া যায়নি।" };
  }

  const newTotalCopies = parseInt(totalCopiesStr, 10) || 1;
  const difference = newTotalCopies - book.total_copies;
  const newAvailableCopies = Math.max(0, book.available_copies + difference);

  const { error } = await supabase
    .from("books")
    .update({
      title,
      author: author || null,
      category: category || null,
      total_copies: newTotalCopies,
      available_copies: newAvailableCopies,
    })
    .eq("id", id);

  if (error) {
    console.error("Error updating book:", error);
    return { error: `আপডেট করতে ত্রুটি: ${error.message}` };
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/books");
  return { success: true };
}

export async function deleteBook(id: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("library");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const { error } = await supabase.from("books").delete().eq("id", id);

  if (error) {
    console.error("Error deleting book:", error);
    return { error: error.message };
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/books");
  return { success: true };
}

export async function getBookIssues() {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return [];

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return [];

  const { data, error } = await supabase
    .from("book_issues")
    .select(`
      *,
      books ( id, title, author, category, barcode ),
      students ( id, first_name, last_name, roll_number, classes ( id, name ) )
    `)
    .eq("madrasa_id", madrasaId)
    .order("created_at", { ascending: false });

  if (error) {
    // Pre-migration fallback if Round 16 `books.barcode` column is not yet present
    if (isMissingRound16ColumnError(error)) {
      const retry = await supabase
        .from("book_issues")
        .select(`
          *,
          books ( id, title, author, category ),
          students ( id, first_name, last_name, roll_number, classes ( id, name ) )
        `)
        .eq("madrasa_id", madrasaId)
        .order("created_at", { ascending: false });
      return retry.data || [];
    }
    console.error("Error fetching book issues:", error);
    return [];
  }
  return data || [];
}

export async function getLibraryFinePolicy(): Promise<LibraryFinePolicy> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { ...DEFAULT_LIBRARY_FINE_POLICY };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { ...DEFAULT_LIBRARY_FINE_POLICY };

  const res = await getStructuredMadrasaSetting<LibraryFinePolicy>(
    madrasaId,
    LIBRARY_SETTINGS_NAMESPACE,
    LIBRARY_FINE_POLICY_KEY
  );
  if (!res.found || !res.value) {
    return { ...DEFAULT_LIBRARY_FINE_POLICY };
  }
  return sanitizeLibraryFinePolicy(res.value);
}

export async function saveLibraryFinePolicy(payload: {
  fine_per_day: number;
  grace_days: number;
}) {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const rate = Number(payload?.fine_per_day);
  const grace = Number(payload?.grace_days);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100000) {
    return { error: "দৈনিক জরিমানার হার ০ বা তার বেশি সঠিক সংখ্যা হতে হবে।" };
  }
  if (!Number.isFinite(grace) || grace < 0 || grace > 365) {
    return { error: "গ্রেস দিন ০ থেকে ৩৬৫-এর মধ্যে হতে হবে।" };
  }

  const sanitized = sanitizeLibraryFinePolicy({
    fine_per_day: rate,
    grace_days: grace,
  });

  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    LIBRARY_SETTINGS_NAMESPACE,
    LIBRARY_FINE_POLICY_KEY,
    sanitized,
    __authz.userId || null
  );

  if (!saved.ok) {
    return { error: "লাইব্রেরি জরিমানা নীতিমালা সংরক্ষণ করা যায়নি।" };
  }

  await logAuditEvent({
    madrasaId,
    actorId: __authz.userId || null,
    actorEmail: __authz.actorEmail || null,
    module: "library",
    action: "LIBRARY_FINE_POLICY_UPDATED",
    entityType: "madrasa_settings",
    entityId: `${LIBRARY_SETTINGS_NAMESPACE}:${LIBRARY_FINE_POLICY_KEY}`,
    summary: `লাইব্রেরি জরিমানা নীতিমালা আপডেট: দৈনিক ৳${sanitized.fine_per_day}, গ্রেস ${sanitized.grace_days} দিন`,
    newValue: sanitized,
  });

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/return");
  revalidatePath("/dashboard/library/fines");
  return { success: true, policy: sanitized };
}

export async function issueBook(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("library");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const bookId = formData.get("book_id") as string;
  const studentId = formData.get("student_id") as string;
  const dueDateStr = formData.get("due_date") as string;
  const issueDateStr = formData.get("issue_date") as string;

  if (!bookId || !studentId) {
    return { error: "কিতাব এবং শিক্ষার্থী নির্বাচন করা আবশ্যক।" };
  }

  // Check if book has available copies
  const { data: book, error: bookError } = await supabase
    .from("books")
    .select("available_copies, title")
    .eq("id", bookId)
    .single();

  if (bookError || !book) {
    return { error: "কিতাবের তথ্য পাওয়া যায়নি।" };
  }

  if (book.available_copies <= 0) {
    return { error: `"${book.title}" এই কিতাবটি এখন স্টকে নেই (সবগুলো কপি ইস্যু করা আছে)।` };
  }

  // Issue the book
  const { error: issueError } = await supabase.from("book_issues").insert({
    madrasa_id: madrasaId,
    book_id: bookId,
    student_id: studentId,
    issue_date: issueDateStr || toDhakaDateString(),
    due_date: dueDateStr || null,
    status: "Issued",
  });

  if (issueError) {
    console.error("Error issuing book:", issueError);
    return { error: `কিতাব ইস্যু করতে ত্রুটি: ${issueError.message}` };
  }

  // Decrease available copies by 1
  const { error: updateError } = await supabase
    .from("books")
    .update({ available_copies: book.available_copies - 1 })
    .eq("id", bookId);

  if (updateError) {
    console.error("Error updating book available copies:", updateError);
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/issue");
  revalidatePath("/dashboard/library/return");
  return { success: true };
}

/**
 * Internal helper that posts a collected library fine ONCE into:
 *   1. General fund books via `finance_receive_donation` RPC (same standalone cash income seam as `addDonation`)
 *   2. Double-entry GL via `postGlForLibraryFine` (`Dr Cash—General / Cr Library Fine Income 4210`,
 *      `source_type = LIBRARY_FINE`, `source_id = issueId`, idempotency-guarded)
 *   3. Updates `book_issues.fine_status = 'PAID'` + `fine_paid_at`
 *   4. Writes `LIBRARY_FINE_COLLECTED` audit log
 */
async function nextLibraryFineReceiptNo(
  adminClient: any,
  madrasaId: string,
): Promise<string> {
  const existingReceiptNos: Array<string | null | undefined> = [];
  let legacyPaidCount = 0;

  try {
    const { data: donationRows } = await adminClient
      .from("donations")
      .select("receipt_no")
      .eq("madrasa_id", madrasaId);
    if (Array.isArray(donationRows)) {
      for (const row of donationRows) {
        const r = String(row?.receipt_no || "").trim();
        if (r) existingReceiptNos.push(r);
        if (/^LF-/i.test(r)) legacyPaidCount += 1;
      }
    }
  } catch {
    // Graceful fallback when mocked DBs do not model donations table
  }

  try {
    const { data: paidIssues } = await adminClient
      .from("book_issues")
      .select("id")
      .eq("madrasa_id", madrasaId)
      .eq("fine_status", "PAID");
    if (Array.isArray(paidIssues) && paidIssues.length > legacyPaidCount) {
      legacyPaidCount = paidIssues.length;
    }
  } catch {
    // Graceful fallback
  }

  const { floor } = computeNextSerial("LF-", existingReceiptNos, {
    minExistingCount: legacyPaidCount,
    minDigits: 5,
  });

  const allocated = await allocateLockedTenantSerial({
    adminClient,
    madrasaId,
    series: "LF",
    prefix: "LF-",
    localFloor: floor,
    minDigits: 5,
  });

  return allocated.number;
}

async function collectFineInternal(params: {
  madrasaId: string;
  issueId: string;
  actorId: string | null;
  actorEmail: string | null;
  paymentMethod: string;
}) {
  return withTenantSerialLock(`library-fine:${params.madrasaId}`, async () => {
  const adminClient = await createAdminClient();

  const { data: issue, error: issueErr } = await adminClient
    .from("book_issues")
    .select(
      "id, madrasa_id, book_id, student_id, due_date, return_date, status, fine_amount, fine_status, fine_paid_at, books(title), students(first_name, last_name)"
    )
    .eq("id", params.issueId)
    .eq("madrasa_id", params.madrasaId)
    .single();

  if (issueErr) {
    if (isMissingRound16ColumnError(issueErr)) {
      return {
        error:
          "জরিমানা কলাম তৈরি হয়নি। প্রথমে Round 16 মাইগ্রেশন (supabase_round16_library_barcodes_fines_migration.sql) প্রয়োগ করুন।",
      };
    }
    return { error: "ইস্যু রেকর্ড খুঁজে পাওয়া যায়নি।" };
  }
  if (!issue) return { error: "ইস্যু রেকর্ড খুঁজে পাওয়া যায়নি।" };

  const currentStatus = String(issue.fine_status || "NONE").toUpperCase() as LibraryFineStatus;
  if (currentStatus === "PAID") {
    return {
      success: true,
      alreadyPaid: true,
      fineAmount: Number(issue.fine_amount || 0),
      fineStatus: "PAID" as const,
    };
  }
  if (currentStatus !== "DUE") {
    return { error: "এই রেকর্ডে কোনো বকেয়া জরিমানা নেই।" };
  }

  const fineAmount = Math.round(Number(issue.fine_amount || 0) * 100) / 100;
  if (!Number.isFinite(fineAmount) || fineAmount <= 0) {
    return { error: "জরিমানার পরিমাণ ০-এর বেশি হতে হবে।" };
  }

  const today = toDhakaDateString();
  const paidAtIso = new Date().toISOString();
  const bookObj: any = Array.isArray(issue.books) ? issue.books[0] : issue.books;
  const studentObj: any = Array.isArray(issue.students) ? issue.students[0] : issue.students;
  const bookTitle = String(bookObj?.title || "কিতাব");
  const studentName = `${studentObj?.first_name || ""} ${studentObj?.last_name || ""}`.trim() || "শিক্ষার্থী";
  const receiptNo = await nextLibraryFineReceiptNo(adminClient, params.madrasaId);
  const method = String(params.paymentMethod || "Cash").trim() || "Cash";

  // 1. Resolve General fund & post ONCE into fund books via finance_receive_donation RPC
  let fund = { id: "fund-general", name: "সাধারণ ফান্ড" };
  try {
    const resolved = await postingFund(params.madrasaId, "fund-general", "deposit");
    if (resolved?.id) fund = { id: resolved.id, name: resolved.name };
  } catch {
    // Fallback to canonical General fund id/name when legacy RPC is absent in unit tests
  }

  const notes = `[লাইব্রেরি জরিমানা] কিতাব: ${bookTitle} | শিক্ষার্থী: ${studentName} | ইস্যু: ${issue.id}`;
  const { data: posted, error: fundErr } = await adminClient.rpc("finance_receive_donation", {
    t: params.madrasaId,
    p_operator: params.actorId,
    p_method: method,
    p_donor: null,
    p_receipt: {
      donor_id: null,
      member_id: null,
      amount: fineAmount,
      fund_id: fund.id,
      fund_name: fund.name,
      donation_date: today,
      receipt_no: receiptNo,
      notes,
    },
  });

  if (fundErr) {
    return { error: `ফান্ড খতিয়ানে জরিমানা পোস্টিং ব্যর্থ: ${fundErr.message}` };
  }

  // 2. Mark book_issues fine as PAID with timestamp
  const { error: updErr } = await adminClient
    .from("book_issues")
    .update({
      fine_status: "PAID",
      fine_paid_at: paidAtIso,
    })
    .eq("id", issue.id)
    .eq("madrasa_id", params.madrasaId);

  if (updErr) {
    return { error: `জরিমানা স্ট্যাটাস আপডেট ব্যর্থ: ${updErr.message}` };
  }

  // 3. Post ONCE into double-entry GL (Dr Cash—General / Cr Library Fine Income 4210)
  // Pre-migration safe: no-ops cleanly if Round 14 GL tables do not exist.
  const { postGlForLibraryFine } = await import("@/lib/finance/double-entry-server");
  const glRes = await postGlForLibraryFine(
    {
      madrasaId: params.madrasaId,
      date: today,
      issueId: String(issue.id),
      amount: fineAmount,
      bookTitle,
      studentName,
      receiptNo,
      actorId: params.actorId,
    },
    adminClient
  );
  if (!glRes.ok) {
    return { error: glRes.error || "জেনারেল লেজার পোস্টিং ব্যর্থ হয়েছে।" };
  }

  // 4. Audit log
  await logAuditEvent({
    madrasaId: params.madrasaId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    module: "library",
    action: "LIBRARY_FINE_COLLECTED",
    entityType: "book_issue",
    entityId: String(issue.id),
    entityLabel: `${studentName} — ${bookTitle}`,
    summary: `লাইব্রেরি বিলম্ব জরিমানা আদায়: ৳${fineAmount} (${studentName}, কিতাব: ${bookTitle}, রসিদ: ${receiptNo})`,
    oldValue: { fine_status: "DUE", fine_amount: fineAmount },
    newValue: {
      fine_status: "PAID",
      fine_amount: fineAmount,
      fine_paid_at: paidAtIso,
      receipt_no: receiptNo,
      fund_id: fund.id,
      donation_id: posted?.receipt?.id || null,
    },
    metadata: {
      payment_method: method,
      gl_entry_id: glRes.entryId || null,
    },
  });

  for (const path of [
    "/dashboard/library",
    "/dashboard/library/return",
    "/dashboard/library/fines",
    "/dashboard/accounting",
    "/dashboard/accounting/general-ledger",
    "/dashboard/accounting/trial-balance",
    "/dashboard/zakat/funds",
  ]) {
    try {
      revalidatePath(path);
    } catch {}
  }

  return {
    success: true,
    alreadyPaid: false,
    fineAmount,
    fineStatus: "PAID" as const,
    finePaidAt: paidAtIso,
    receiptNo,
  };
  });
}

export async function returnBook(
  issueId: string,
  options?: { collectFineNow?: boolean; paymentMethod?: string }
) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  // Get issue details first to find the book
  const { data: issue, error: issueError } = await supabase
    .from("book_issues")
    .select("*, books(available_copies, title)")
    .eq("id", issueId)
    .eq("madrasa_id", madrasaId)
    .single();

  if (issueError || !issue) {
    return { error: "ইস্যুর তথ্য খুঁজে পাওয়া যায়নি।" };
  }

  if (issue.status === "Returned") {
    return { error: "কিতাবটি ইতিমধ্যে ফেরত নেওয়া হয়েছে।" };
  }

  const returnDate = toDhakaDateString();
  const policy = await getLibraryFinePolicy();
  const fineCalc = computeOverdueFine({
    dueDate: issue.due_date,
    returnDate,
    finePerDay: policy.fine_per_day,
    graceDays: policy.grace_days,
  });

  const fineStatus: LibraryFineStatus = fineCalc.fineAmount > 0 ? "DUE" : "NONE";

  // Update issue status to Returned + store computed fine (pre-migration safe)
  let { error: updateIssueError } = await supabase
    .from("book_issues")
    .update({
      status: "Returned",
      return_date: returnDate,
      fine_amount: fineCalc.fineAmount,
      fine_status: fineStatus,
    })
    .eq("id", issueId)
    .eq("madrasa_id", madrasaId);

  let fineColumnsMissing = false;
  if (updateIssueError && isMissingRound16ColumnError(updateIssueError)) {
    fineColumnsMissing = true;
    const retry = await supabase
      .from("book_issues")
      .update({
        status: "Returned",
        return_date: returnDate,
      })
      .eq("id", issueId)
      .eq("madrasa_id", madrasaId);
    updateIssueError = retry.error;
  }

  if (updateIssueError) {
    console.error("Error updating issue status:", updateIssueError);
    return { error: `ফেরত নিতে ত্রুটি: ${updateIssueError.message}` };
  }

  // Increase available copies by 1
  if (issue.books) {
    const bookObj: any = Array.isArray(issue.books) ? issue.books[0] : issue.books;
    const { error: updateBookError } = await supabase
      .from("books")
      .update({ available_copies: Number(bookObj.available_copies || 0) + 1 })
      .eq("id", issue.book_id)
      .eq("madrasa_id", madrasaId);

    if (updateBookError) {
      console.error("Error updating available copies on return:", updateBookError);
    }
  }

  let finalFineStatus: LibraryFineStatus = fineStatus;
  let receiptNo: string | undefined;

  if (options?.collectFineNow && fineCalc.fineAmount > 0 && !fineColumnsMissing) {
    const colRes = await collectFineInternal({
      madrasaId,
      issueId,
      actorId: __authz.userId || null,
      actorEmail: __authz.actorEmail || null,
      paymentMethod: options.paymentMethod || "Cash",
    });
    if ("error" in colRes && colRes.error) {
      return {
        success: true,
        returnDate,
        fineAmount: fineCalc.fineAmount,
        fineStatus: "DUE" as const,
        warning: `কিতাব ফেরত নেওয়া হয়েছে, তবে জরিমানা আদায় সম্পন্ন হয়নি: ${colRes.error}`,
      };
    }
    finalFineStatus = "PAID";
    if ("receiptNo" in colRes) receiptNo = colRes.receiptNo;
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/return");
  revalidatePath("/dashboard/library/fines");
  return {
    success: true,
    returnDate,
    daysLate: fineCalc.daysLate,
    chargeableDays: fineCalc.chargeableDays,
    fineAmount: fineCalc.fineAmount,
    fineStatus: finalFineStatus,
    receiptNo,
  };
}

export async function collectLibraryFine(issueId: string, paymentMethod = "Cash") {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  if (!__authz.madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };
  if (!issueId) return { error: "ইস্যু আইডি আবশ্যক।" };

  return collectFineInternal({
    madrasaId: __authz.madrasaId,
    issueId,
    actorId: __authz.userId || null,
    actorEmail: __authz.actorEmail || null,
    paymentMethod,
  });
}

export async function waiveLibraryFine(issueId: string, reason: string) {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const cleanReason = String(reason || "").trim();
  if (!cleanReason) {
    return { error: "জরিমানা মওকুফের কারণ উল্লেখ করা আবশ্যক।" };
  }

  const adminClient = await createAdminClient();
  const { data: issue, error: issueErr } = await adminClient
    .from("book_issues")
    .select(
      "id, madrasa_id, fine_amount, fine_status, books(title), students(first_name, last_name)"
    )
    .eq("id", issueId)
    .eq("madrasa_id", madrasaId)
    .single();

  if (issueErr) {
    if (isMissingRound16ColumnError(issueErr)) {
      return {
        error:
          "জরিমানা কলাম তৈরি হয়নি। প্রথমে Round 16 মাইগ্রেশন (supabase_round16_library_barcodes_fines_migration.sql) প্রয়োগ করুন।",
      };
    }
    return { error: "ইস্যু রেকর্ড খুঁজে পাওয়া যায়নি।" };
  }
  if (!issue) return { error: "ইস্যু রেকর্ড খুঁজে পাওয়া যায়নি।" };

  const currentStatus = String(issue.fine_status || "NONE").toUpperCase() as LibraryFineStatus;
  if (currentStatus === "WAIVED") {
    return { success: true, alreadyWaived: true, fineStatus: "WAIVED" as const };
  }
  if (currentStatus !== "DUE") {
    return { error: "শুধুমাত্র বকেয়া (DUE) জরিমানা মওকুফ করা যাবে।" };
  }

  const { error: updErr } = await adminClient
    .from("book_issues")
    .update({
      fine_status: "WAIVED",
      fine_waived_reason: cleanReason.slice(0, 500),
    })
    .eq("id", issueId)
    .eq("madrasa_id", madrasaId);

  if (updErr) {
    return { error: `জরিমানা মওকুফ সংরক্ষণ ব্যর্থ: ${updErr.message}` };
  }

  const bookObj: any = Array.isArray(issue.books) ? issue.books[0] : issue.books;
  const studentObj: any = Array.isArray(issue.students) ? issue.students[0] : issue.students;
  const bookTitle = String(bookObj?.title || "কিতাব");
  const studentName = `${studentObj?.first_name || ""} ${studentObj?.last_name || ""}`.trim() || "শিক্ষার্থী";

  await logAuditEvent({
    madrasaId,
    actorId: __authz.userId || null,
    actorEmail: __authz.actorEmail || null,
    module: "library",
    action: "LIBRARY_FINE_WAIVED",
    entityType: "book_issue",
    entityId: String(issue.id),
    entityLabel: `${studentName} — ${bookTitle}`,
    summary: `লাইব্রেরি জরিমানা মওকুফ: ৳${issue.fine_amount || 0} (${studentName}, কিতাব: ${bookTitle}) — কারণ: ${cleanReason}`,
    oldValue: { fine_status: "DUE", fine_amount: Number(issue.fine_amount || 0) },
    newValue: { fine_status: "WAIVED", fine_waived_reason: cleanReason },
    severity: "WARNING",
  });

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/return");
  revalidatePath("/dashboard/library/fines");

  return { success: true, alreadyWaived: false, fineStatus: "WAIVED" as const };
}
