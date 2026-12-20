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
import { isRestrictedFund } from "@/lib/fund-utils";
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
  const __authz = await writeGuard("library");
  if (!__authz.allowed || !__authz.madrasaId) return [];

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("books")
    .select("*")
    .eq("madrasa_id", __authz.madrasaId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Error fetching books:", error);
    return [];
  }
  return data || [];
}

export async function createBook(prevState: any, formData: FormData) {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const title = (formData.get("title") as string)?.trim();
  const author = (formData.get("author") as string)?.trim();
  const category = (formData.get("category") as string)?.trim();
  const totalCopiesStr = String(formData.get("total_copies") ?? "1").trim();

  if (!title) {
    return { error: "কিতাবের নাম আবশ্যক।" };
  }

  const parsedTotal = Number(totalCopiesStr);
  if (!Number.isInteger(parsedTotal) || parsedTotal < 0) {
    return { error: "মোট কপি সংখ্যা ০ বা তার বেশি পূর্ণসংখ্যা হতে হবে।" };
  }
  const totalCopies = parsedTotal;

  // Generate unique per-tenant accession barcode (LIB-00001, LIB-00002, ...)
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
  const madrasaId = __authz.madrasaId;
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

    const { data: updatedRows, error: updErr } = await supabase
      .from("books")
      .update({ barcode: nextCode })
      .eq("id", book.id)
      .eq("madrasa_id", madrasaId)
      .is("barcode", null)
      .select("id");

    if (updErr) {
      if (isMissingRound16ColumnError(updErr)) {
        return {
          error:
            "বারকোড কলাম তৈরি হয়নি। প্রথমে Round 16 মাইগ্রেশন (supabase_round16_library_barcodes_fines_migration.sql) প্রয়োগ করুন।",
        };
      }
      return { error: `বারকোড আপডেটে ত্রুটি: ${updErr.message}` };
    }
    if (Array.isArray(updatedRows) && updatedRows.length > 0) {
      updatedCount += updatedRows.length;
    }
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
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };
  const supabase = await createClient();

  const title = String(formData.get("title") || "").trim();
  const author = String(formData.get("author") || "").trim();
  const category = String(formData.get("category") || "").trim();
  const totalCopiesRaw = String(formData.get("total_copies") ?? "").trim();

  if (!title) {
    return { error: "কিতাবের নাম আবশ্যক।" };
  }

  const newTotalCopies = Number(totalCopiesRaw);
  if (!totalCopiesRaw || !Number.isInteger(newTotalCopies) || newTotalCopies < 0) {
    return { error: "মোট কপি সংখ্যা ০ বা তার বেশি পূর্ণসংখ্যা হতে হবে।" };
  }

  const { data: book, error: getError } = await supabase
    .from("books")
    .select("*")
    .eq("id", id)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();

  if (getError || !book) {
    return { error: "কিতাবটি খুঁজে পাওয়া যায়নি।" };
  }

  const issuedCount = Math.max(
    0,
    Number(book.total_copies || 0) - Number(book.available_copies || 0)
  );
  if (newTotalCopies < issuedCount) {
    return {
      error: `মোট কপি (${newTotalCopies}) বর্তমানে ইস্যুকৃত কপির (${issuedCount}) চেয়ে কম হতে পারবে না।`,
    };
  }
  const newAvailableCopies = newTotalCopies - issuedCount;

  const { data: updatedRows, error } = await supabase
    .from("books")
    .update({
      title,
      author: author || null,
      category: category || null,
      total_copies: newTotalCopies,
      available_copies: newAvailableCopies,
    })
    .eq("id", id)
    .eq("madrasa_id", madrasaId)
    .select("id");

  if (error) {
    console.error("Error updating book:", error);
    return { error: `আপডেট করতে ত্রুটি: ${error.message}` };
  }
  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    return { error: "কিতাবটি হালনাগাদ করা যায়নি (রেকর্ড পাওয়া যায়নি)।" };
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/books");
  return { success: true };
}

export async function deleteBook(id: string) {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };
  const supabase = await createClient();

  // Block delete if any active "Issued" loan or "DUE" fine exists for this book
  let { data: relatedIssues, error: issueCheckErr } = await supabase
    .from("book_issues")
    .select("id, status, fine_status")
    .eq("book_id", id)
    .eq("madrasa_id", madrasaId);

  if (issueCheckErr && isMissingRound16ColumnError(issueCheckErr)) {
    // Fallback when fine_status column is not yet migrated: STILL check active Issued loans
    const fallbackRes = await supabase
      .from("book_issues")
      .select("id, status")
      .eq("book_id", id)
      .eq("madrasa_id", madrasaId);
    if (fallbackRes.error) {
      return { error: `কিতাবের ইস্যু যাচাই করা যায়নি: ${fallbackRes.error.message}` };
    }
    relatedIssues = (fallbackRes.data || []).map((r: any) => ({ ...r, fine_status: null }));
    issueCheckErr = null;
  }

  if (issueCheckErr) {
    return { error: `কিতাবের ইস্যু যাচাই করা যায়নি: ${issueCheckErr.message}` };
  }

  const issueList = Array.isArray(relatedIssues) ? relatedIssues : [];
  if (issueList.some((r: any) => r.status === "Issued")) {
    return {
      error: "এই কিতাবের ইস্যুকৃত কপি ফেরত না আসা পর্যন্ত কিতাবটি মুছে ফেলা যাবে না।",
    };
  }
  if (issueList.some((r: any) => String(r.fine_status || "").toUpperCase() === "DUE")) {
    return {
      error: "এই কিতাবের বকেয়া জরিমানা নিষ্পত্তি না হওয়া পর্যন্ত মুছে ফেলা যাবে না।",
    };
  }

  const { data: deletedRows, error } = await supabase
    .from("books")
    .delete()
    .eq("id", id)
    .eq("madrasa_id", madrasaId)
    .select("id");

  if (error) {
    console.error("Error deleting book:", error);
    return { error: error.message };
  }
  if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
    return { error: "কিতাবটি খুঁজে পাওয়া যায়নি।" };
  }

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/books");
  return { success: true };
}

export async function getBookIssues() {
  const __authz = await writeGuard("library");
  if (!__authz.allowed || !__authz.madrasaId) return [];

  const supabase = await createClient();
  const madrasaId = __authz.madrasaId;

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

/**
 * Shared atomic book issue execution (used by both Web Server Action and Mobile API):
 *   - Serialized per `(madrasaId, bookId)` via `withTenantSerialLock`
 *   - Validates book & student belong to the same tenant
 *   - CAS decrements `books.available_copies` (only when `available_copies === current && > 0`)
 *   - Compensates stock if `book_issues` insert fails
 */
export async function issueLibraryBookAtomic(params: {
  db: any;
  madrasaId: string;
  bookId: string;
  studentId: string;
  issueDate?: string | null;
  dueDate?: string | null;
  actorId?: string | null;
  actorEmail?: string | null;
}): Promise<{ success?: boolean; issue?: any; error?: string; status?: number }> {
  const { db, madrasaId, bookId, studentId } = params;
  if (!bookId || !studentId) {
    return { error: "কিতাব এবং শিক্ষার্থী নির্বাচন করা আবশ্যক।", status: 400 };
  }

  return withTenantSerialLock(`library-book:${madrasaId}:${bookId}`, async () => {
    // 1. Validate student belongs to the same tenant
    const { data: student, error: studentErr } = await db
      .from("students")
      .select("id")
      .eq("id", studentId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (studentErr || !student) {
      return { error: "শিক্ষার্থী এই মাদরাসায় খুঁজে পাওয়া যায়নি।", status: 400 };
    }

    // 2. Load book scoped to tenant
    const { data: book, error: bookError } = await db
      .from("books")
      .select("id, available_copies, total_copies, title")
      .eq("id", bookId)
      .eq("madrasa_id", madrasaId)
      .maybeSingle();

    if (bookError || !book) {
      return { error: "কিতাবের তথ্য পাওয়া যায়নি।", status: 404 };
    }

    const currentAvailable = Number(book.available_copies ?? 0);
    if (!Number.isFinite(currentAvailable) || currentAvailable <= 0) {
      return {
        error: `"${book.title}" এই কিতাবটি এখন স্টকে নেই (সবগুলো কপি ইস্যু করা আছে)।`,
        status: 409,
      };
    }

    // 3. Atomic CAS decrement on books.available_copies BEFORE inserting issue
    const nextAvailable = currentAvailable - 1;
    const { data: decRows, error: decError } = await db
      .from("books")
      .update({ available_copies: nextAvailable })
      .eq("id", bookId)
      .eq("madrasa_id", madrasaId)
      .eq("available_copies", currentAvailable)
      .select("id, available_copies");

    if (decError) {
      console.error("Error decrementing book available copies:", decError);
      return { error: `স্টক হালনাগাদ ব্যর্থ: ${decError.message}`, status: 500 };
    }
    if (!Array.isArray(decRows) || decRows.length === 0) {
      return {
        error: `"${book.title}" কিতাবটির স্টক পরিবর্তন হয়েছে বা আর কপি অবশিষ্ট নেই। অনুগ্রহ করে আবার চেষ্টা করুন।`,
        status: 409,
      };
    }

    // 4. Insert book_issues record; compensate stock on failure
    const { data: insertedIssue, error: issueError } = await db
      .from("book_issues")
      .insert({
        madrasa_id: madrasaId,
        book_id: bookId,
        student_id: studentId,
        issue_date: params.issueDate || toDhakaDateString(),
        due_date: params.dueDate || null,
        status: "Issued",
      })
      .select("*")
      .maybeSingle();

    if (issueError) {
      console.error("Error issuing book, compensating stock:", issueError);
      const restoreAvailable = Math.min(
        Number(book.total_copies ?? currentAvailable),
        currentAvailable
      );
      await db
        .from("books")
        .update({ available_copies: restoreAvailable })
        .eq("id", bookId)
        .eq("madrasa_id", madrasaId)
        .eq("available_copies", nextAvailable);
      return { error: `কিতাব ইস্যু করতে ত্রুটি: ${issueError.message}`, status: 500 };
    }

    return { success: true, issue: insertedIssue };
  });
}

export async function issueBook(prevState: any, formData: FormData) {
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  const supabase = await createClient();
  const bookId = String(formData.get("book_id") || "").trim();
  const studentId = String(formData.get("student_id") || "").trim();
  const dueDateStr = String(formData.get("due_date") || "").trim();
  const issueDateStr = String(formData.get("issue_date") || "").trim();

  const res = await issueLibraryBookAtomic({
    db: supabase,
    madrasaId,
    bookId,
    studentId,
    issueDate: issueDateStr || undefined,
    dueDate: dueDateStr || undefined,
    actorId: __authz.userId || null,
    actorEmail: __authz.actorEmail || null,
  });

  if (res.error) return { error: res.error };

  revalidatePath("/dashboard/library");
  revalidatePath("/dashboard/library/issue");
  revalidatePath("/dashboard/library/return");
  return { success: true };
}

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

type CollectLibraryFineResult =
  | {
      success: true;
      alreadyPaid: boolean;
      fineAmount: number;
      fineStatus: "PAID";
      finePaidAt?: string;
      receiptNo?: string;
      error?: undefined;
    }
  | { error: string };

async function collectFineInternal(params: {
  madrasaId: string;
  issueId: string;
  actorId: string | null;
  actorEmail: string | null;
  paymentMethod: string;
}): Promise<CollectLibraryFineResult> {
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

    const bookObj: any = Array.isArray(issue.books) ? issue.books[0] : issue.books;
    const studentObj: any = Array.isArray(issue.students) ? issue.students[0] : issue.students;
    const bookTitle = String(bookObj?.title || "কিতাব");
    const studentName =
      `${studentObj?.first_name || ""} ${studentObj?.last_name || ""}`.trim() || "শিক্ষার্থী";
    const fineAmount = Math.round(Number(issue.fine_amount || 0) * 100) / 100;
    const today = toDhakaDateString();

    const currentStatus = String(issue.fine_status || "NONE").toUpperCase() as LibraryFineStatus;
    const method = String(params.paymentMethod || "Cash").trim() || "Cash";
    const notes = `[লাইব্রেরি জরিমানা] কিতাব: ${bookTitle} | শিক্ষার্থী: ${studentName} | ইস্যু: ${issue.id}`;

    const verifyOrCompletePaidFine = async (
      paidAtRaw: unknown
    ): Promise<CollectLibraryFineResult> => {
      // Retry-safe completion: verify BOTH fund donation receipt (amount + fund) AND GL entry exist.
      // Never return silent success on lookup error, mismatched amount/fund, or missing fund posting.
      if (!Number.isFinite(fineAmount) || fineAmount <= 0) {
        return {
          success: true,
          alreadyPaid: true,
          fineAmount,
          fineStatus: "PAID" as const,
        };
      }

      const baseDonQ = adminClient
        .from("donations")
        .select("id, receipt_no, notes, status, amount, fund_id")
        .eq("madrasa_id", params.madrasaId);
      const { data: existingDonations, error: donLookupErr } =
        typeof (baseDonQ as any)?.ilike === "function"
          ? await (baseDonQ as any).ilike("notes", `%ইস্যু: ${issue.id}%`)
          : await baseDonQ;

      if (donLookupErr) {
        return { error: `ফান্ড রসিদ যাচাই করা যায়নি: ${donLookupErr.message}` };
      }

      const validDonation = (Array.isArray(existingDonations) ? existingDonations : []).find(
        (d: any) =>
          String(d?.notes || "").includes(`ইস্যু: ${issue.id}`) &&
          String(d?.status || "").toUpperCase() !== "VOID" &&
          !String(d?.notes || "").includes("[VOID:")
      );

      let resolvedReceiptNo = validDonation?.receipt_no
        ? String(validDonation.receipt_no).trim()
        : "";

      if (validDonation) {
        // Verify recorded amount matches expected fineAmount
        if (validDonation.amount !== undefined && validDonation.amount !== null) {
          const recordedAmt = Number(validDonation.amount);
          if (!Number.isFinite(recordedAmt) || Math.abs(recordedAmt - fineAmount) > 0.01) {
            return {
              error: `ফান্ড রসিদের পরিমাণ (৳${recordedAmt}) জরিমানার পরিমাণ (৳${fineAmount})-এর সাথে মিলছে না — অনুগ্রহ করে হিসাব যাচাই করুন।`,
            };
          }
        }
        // Verify recorded fund is valid (never restricted) and matches the resolved general fund
        if (validDonation.fund_id !== undefined && validDonation.fund_id !== null && String(validDonation.fund_id).trim() !== "") {
          const recordedFundId = String(validDonation.fund_id).trim();
          let expectedFundId: string | null = null;
          try {
            const expectedFund = await postingFund(params.madrasaId, "fund-general", "deposit");
            expectedFundId = expectedFund?.id ? String(expectedFund.id) : null;
          } catch {
            expectedFundId = null;
          }
          if (
            isRestrictedFund({ id: recordedFundId, name: recordedFundId }) ||
            (expectedFundId && recordedFundId !== expectedFundId)
          ) {
            return {
              error: `ফান্ড রসিদটি সঠিক সাধারণ ফান্ডে (${expectedFundId || "fund-general"}) পোস্ট হয়নি — অনুগ্রহ করে হিসাব যাচাই করুন।`,
            };
          }
        }
      } else {
        // Fund donation was never recorded — resolve fund strictly (no silent fallback) and post ONCE
        let resolvedFund: { id: string; name: string };
        try {
          const resolved = await postingFund(params.madrasaId, "fund-general", "deposit");
          if (!resolved?.id) {
            return { error: "জরিমানা জমার জন্য বৈধ সাধারণ ফান্ড পাওয়া যায়নি।" };
          }
          resolvedFund = { id: resolved.id, name: resolved.name };
        } catch (err: any) {
          return {
            error: err?.message || "জরিমানা জমার জন্য বৈধ সাধারণ ফান্ড পাওয়া যায়নি।",
          };
        }

        resolvedReceiptNo = await nextLibraryFineReceiptNo(adminClient, params.madrasaId);
        const { error: retryFundErr } = await adminClient.rpc("finance_receive_donation", {
          t: params.madrasaId,
          p_operator: params.actorId,
          p_method: method,
          p_donor: null,
          p_receipt: {
            donor_id: null,
            member_id: null,
            amount: fineAmount,
            fund_id: resolvedFund.id,
            fund_name: resolvedFund.name,
            donation_date: String(paidAtRaw || today).slice(0, 10),
            receipt_no: resolvedReceiptNo,
            notes,
          },
        });
        if (retryFundErr) {
          return { error: `ফান্ড খতিয়ানে জরিমানা পোস্টিং ব্যর্থ: ${retryFundErr.message}` };
        }
      }

      const { data: existingGl, error: glLookupErr } = await adminClient
        .from("gl_journal_entries")
        .select("id")
        .eq("madrasa_id", params.madrasaId)
        .eq("source_type", "LIBRARY_FINE")
        .eq("source_id", String(issue.id))
        .limit(1)
        .maybeSingle();

      if (glLookupErr) {
        return { error: `জেনারেল লেজার যাচাই করা যায়নি: ${glLookupErr.message}` };
      }

      if (!existingGl) {
        // Reuse existing donation receipt number (even legacy non-LF) — never burn a fresh LF serial on retry
        // unless the existing donation had no receipt number at all.
        if (!resolvedReceiptNo) {
          resolvedReceiptNo = await nextLibraryFineReceiptNo(adminClient, params.madrasaId);
        }
        const { postGlForLibraryFine } = await import("@/lib/finance/double-entry-server");
        const retryGl = await postGlForLibraryFine(
          {
            madrasaId: params.madrasaId,
            date: String(paidAtRaw || today).slice(0, 10),
            issueId: String(issue.id),
            amount: fineAmount,
            bookTitle,
            studentName,
            receiptNo: resolvedReceiptNo,
            actorId: params.actorId,
          },
          adminClient
        );
        if (!retryGl.ok) {
          return { error: retryGl.error || "জেনারেল লেজার পোস্টিং সম্পন্ন করা যায়নি।" };
        }
      }

      return {
        success: true,
        alreadyPaid: true,
        fineAmount,
        fineStatus: "PAID" as const,
        receiptNo: resolvedReceiptNo || undefined,
      };
    };

    if (currentStatus === "PAID") {
      return await verifyOrCompletePaidFine(issue.fine_paid_at);
    }

    if (currentStatus !== "DUE") {
      return { error: "এই রেকর্ডে কোনো বকেয়া জরিমানা নেই।" };
    }

    if (!Number.isFinite(fineAmount) || fineAmount <= 0) {
      return { error: "জরিমানার পরিমাণ ০-এর বেশি হতে হবে।" };
    }

    // Resolve General fund strictly BEFORE claiming CAS so we never silently fall back
    let fund: { id: string; name: string };
    try {
      const resolved = await postingFund(params.madrasaId, "fund-general", "deposit");
      if (!resolved?.id) {
        return { error: "জরিমানা জমার জন্য বৈধ সাধারণ ফান্ড পাওয়া যায়নি।" };
      }
      fund = { id: resolved.id, name: resolved.name };
    } catch (err: any) {
      return {
        error: err?.message || "জরিমানা জমার জন্য বৈধ সাধারণ ফান্ড পাওয়া যায়নি।",
      };
    }

    const paidAtIso = new Date().toISOString();

    // 1. Atomic CAS claim: DUE -> PAID FIRST so concurrent callers can never double-post
    const { data: claimedRows, error: claimErr } = await adminClient
      .from("book_issues")
      .update({
        fine_status: "PAID",
        fine_paid_at: paidAtIso,
      })
      .eq("id", issue.id)
      .eq("madrasa_id", params.madrasaId)
      .eq("fine_status", "DUE")
      .select("id");

    if (claimErr) {
      return { error: `জরিমানা স্ট্যাটাস আপডেট ব্যর্থ: ${claimErr.message}` };
    }
    if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
      // Inspect actual post-race state: WAIVED or non-PAID must NOT return alreadyPaid success!
      const { data: latestIssue, error: latestErr } = await adminClient
        .from("book_issues")
        .select("fine_status, fine_paid_at")
        .eq("id", issue.id)
        .eq("madrasa_id", params.madrasaId)
        .maybeSingle();
      if (latestErr) {
        return { error: `জরিমানার বর্তমান অবস্থা যাচাই করা যায়নি: ${latestErr.message}` };
      }
      const latestStatus = String(latestIssue?.fine_status || "").toUpperCase();
      if (latestStatus === "PAID") {
        return await verifyOrCompletePaidFine(latestIssue?.fine_paid_at ?? issue.fine_paid_at);
      }
      return {
        error:
          latestStatus === "WAIVED"
            ? "এই জরিমানা ইতিমধ্যে মওকুফ করা হয়েছে।"
            : "জরিমানার অবস্থা ইতিমধ্যে পরিবর্তিত হয়েছে। অনুগ্রহ করে রিফ্রেশ করে আবার দেখুন।",
      };
    }

    const receiptNo = await nextLibraryFineReceiptNo(adminClient, params.madrasaId);

    // 2. Post ONCE into fund books via finance_receive_donation RPC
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
      // Roll back CAS claim so retry can post cleanly
      const { error: rollbackErr } = await adminClient
        .from("book_issues")
        .update({ fine_status: "DUE", fine_paid_at: null })
        .eq("id", issue.id)
        .eq("madrasa_id", params.madrasaId)
        .eq("fine_status", "PAID");
      return {
        error: rollbackErr
          ? `ফান্ড খতিয়ানে জরিমানা পোস্টিং ব্যর্থ (${fundErr.message}) এবং স্ট্যাটাস রোলব্যাকও ব্যর্থ (${rollbackErr.message})।`
          : `ফান্ড খতিয়ানে জরিমানা পোস্টিং ব্যর্থ: ${fundErr.message}`,
      };
    }

    // 3. Post ONCE into double-entry GL (Dr Cash—General / Cr Library Fine Income 4210)
    // If GL fails here, fine_status remains PAID so retry finishes GL without double-posting donation!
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
  const __authz = await writeGuard("library");
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const madrasaId = __authz.madrasaId;
  if (!madrasaId) return { error: "কোনো মাদ্রাসা পাওয়া যায়নি।" };

  // Get issue details first to find the book
  const { data: issue, error: issueError } = await supabase
    .from("book_issues")
    .select("*, books(available_copies, total_copies, title)")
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

  // Atomic status CAS: Issued -> Returned (0 rows => already returned)
  let { data: updatedIssueRows, error: updateIssueError } = await supabase
    .from("book_issues")
    .update({
      status: "Returned",
      return_date: returnDate,
      fine_amount: fineCalc.fineAmount,
      fine_status: fineStatus,
    })
    .eq("id", issueId)
    .eq("madrasa_id", madrasaId)
    .eq("status", "Issued")
    .select("id");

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
      .eq("madrasa_id", madrasaId)
      .eq("status", "Issued")
      .select("id");
    updateIssueError = retry.error;
    updatedIssueRows = retry.data;
  }

  if (updateIssueError) {
    console.error("Error updating issue status:", updateIssueError);
    return { error: `ফেরত নিতে ত্রুটি: ${updateIssueError.message}` };
  }
  if (!Array.isArray(updatedIssueRows) || updatedIssueRows.length === 0) {
    return { error: "কিতাবটি ইতিমধ্যে ফেরত নেওয়া হয়েছে।" };
  }

  // Increase available copies by 1 under tenant book lock + CAS, capped at current total_copies.
  // If stock increment fails, roll back issue status and return error (never fake success).
  if (issue.book_id) {
    const stockRes = await withTenantSerialLock(`${madrasaId}:BOOK:${issue.book_id}`, async () => {
      const { data: freshBook, error: freshBookErr } = await supabase
        .from("books")
        .select("id, available_copies, total_copies")
        .eq("id", issue.book_id)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();

      if (freshBookErr || !freshBook) {
        return {
          error: freshBookErr?.message || "কিতাবের স্টক তথ্য খুঁজে পাওয়া যায়নি।",
        };
      }

      const currentAvail = Number(freshBook.available_copies ?? 0);
      const totalCopies =
        freshBook.total_copies !== undefined && freshBook.total_copies !== null
          ? Number(freshBook.total_copies)
          : currentAvail + 1;
      const cappedAvailable = Math.min(totalCopies, currentAvail + 1);

      const { data: bookUpdatedRows, error: updateBookError } = await supabase
        .from("books")
        .update({ available_copies: cappedAvailable })
        .eq("id", issue.book_id)
        .eq("madrasa_id", madrasaId)
        .eq("available_copies", currentAvail)
        .select("id");

      if (updateBookError) {
        return { error: `স্টক হালনাগাদে ত্রুটি: ${updateBookError.message}` };
      }
      if (!Array.isArray(bookUpdatedRows) || bookUpdatedRows.length === 0) {
        return { error: "একই সময়ে কিতাবের স্টক পরিবর্তিত হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।" };
      }
      return { ok: true as const };
    });

    if ("error" in stockRes && stockRes.error) {
      // Compensate: revert book_issues back to Issued so return can be retried cleanly
      const revertPayload: Record<string, any> = {
        status: "Issued",
        return_date: null,
      };
      if (!fineColumnsMissing) {
        revertPayload.fine_amount = 0;
        revertPayload.fine_status = "NONE";
      }
      const { error: revertErr } = await supabase
        .from("book_issues")
        .update(revertPayload)
        .eq("id", issueId)
        .eq("madrasa_id", madrasaId)
        .eq("status", "Returned");
      return {
        error: revertErr
          ? `${stockRes.error} (ইস্যু স্ট্যাটাস রোলব্যাক ব্যর্থ: ${revertErr.message})`
          : stockRes.error,
      };
    }
  }

  let finalFineStatus: LibraryFineStatus = fineColumnsMissing ? "NONE" : fineStatus;
  let storedFineAmount = fineColumnsMissing ? 0 : fineCalc.fineAmount;
  let receiptNo: string | undefined;
  let warning: string | undefined;

  if (fineColumnsMissing && fineCalc.fineAmount > 0) {
    warning =
      "কিতাব ফেরত নেওয়া হয়েছে, তবে ডাটাবেসে জরিমানা কলাম না থাকায় জরিমানা সংরক্ষণ করা যায়নি।";
  }

  if (options?.collectFineNow && storedFineAmount > 0 && !fineColumnsMissing) {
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
        fineAmount: storedFineAmount,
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
    fineAmount: storedFineAmount,
    fineStatus: finalFineStatus,
    receiptNo,
    ...(warning ? { warning } : {}),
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

  // Atomic CAS: DUE -> WAIVED
  const { data: waivedRows, error: updErr } = await adminClient
    .from("book_issues")
    .update({
      fine_status: "WAIVED",
      fine_waived_reason: cleanReason.slice(0, 500),
    })
    .eq("id", issueId)
    .eq("madrasa_id", madrasaId)
    .eq("fine_status", "DUE")
    .select("id");

  if (updErr) {
    return { error: `জরিমানা মওকুফ সংরক্ষণ ব্যর্থ: ${updErr.message}` };
  }
  if (!Array.isArray(waivedRows) || waivedRows.length === 0) {
    return { error: "জরিমানা স্ট্যাটাস ইতিমধ্যে পরিবর্তিত হয়েছে।" };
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
