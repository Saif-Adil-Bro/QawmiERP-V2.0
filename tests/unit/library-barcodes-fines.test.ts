import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  computeOverdueFine,
  generateNextLibraryBarcode,
  resolveScannedBook,
  resolveScannedReturnCandidates,
} from "@/lib/library/library-domain";
import { encodeCode128B } from "@/lib/library/barcode-svg";
import {
  GL_REF_KEYS,
  buildDefaultChartOfAccountsSeed,
} from "@/lib/finance/double-entry";
import { getGlTrialBalance } from "@/lib/finance/double-entry-server";

type FakeLibraryState = {
  madrasaId: string;
  books: Array<Record<string, any>>;
  book_issues: Array<Record<string, any>>;
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
  finePolicy: { fine_per_day: number; grace_days: number };
  simulateMissingGlTables?: boolean;
  audits: Array<Record<string, any>>;
  donationRpcs: Array<Record<string, any>>;
};

const stHolder: { current: FakeLibraryState } = {
  current: {
    madrasaId: "m-lib",
    books: [],
    book_issues: [],
    gl_accounts: [],
    gl_journal_entries: [],
    gl_journal_lines: [],
    finePolicy: { fine_per_day: 5, grace_days: 0 },
    audits: [],
    donationRpcs: [],
  },
};

function createFakeDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;
    let pendingDelete = false;
    let limitCount: number | null = null;
    let orderCol: string | null = null;
    let orderAsc = true;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = stHolder.current;
      if (
        st.simulateMissingGlTables &&
        (table === "gl_accounts" || table === "gl_journal_entries" || table === "gl_journal_lines")
      ) {
        return {
          data: null,
          error: { code: "42P01", message: `relation "public.${table}" does not exist` },
        };
      }

      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${table}-${seq++}`,
            created_at: new Date(Date.now() + seq).toISOString(),
            ...item,
          };
          rows.push(row);
          inserted.push(row);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: inserted[0] ?? null, error: null }
          : { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));

      if (pendingUpdate) {
        for (const row of matched) {
          Object.assign(row, pendingUpdate);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: matched[0] ?? null, error: null }
          : { data: matched, error: null };
      }

      if (pendingDelete) {
        for (let i = rows.length - 1; i >= 0; i--) {
          if (filters.every((fn) => fn(rows[i]))) rows.splice(i, 1);
        }
        return { data: matched, error: null };
      }

      if (orderCol) {
        const col = orderCol;
        matched = [...matched].sort((a, b) => {
          const av = String(a[col] ?? "");
          const bv = String(b[col] ?? "");
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }

      // Attach joined `books` and `students` for book_issues reads
      const hydrated =
        table === "book_issues"
          ? matched.map((row) => ({
              ...row,
              books: st.books.find((b) => b.id === row.book_id) || row.books || null,
              students: row.students || { first_name: "আহমদ", last_name: "উল্লাহ" },
            }))
          : matched;

      const sliced = limitCount !== null ? hydrated.slice(0, limitCount) : hydrated;
      return mode === "single" || mode === "maybeSingle"
        ? { data: sliced[0] ?? null, error: null }
        : { data: sliced, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    rpc: vi.fn(async (name: string, args: any) => {
      if (name === "finance_receive_donation") {
        stHolder.current.donationRpcs.push(args);
        const rec = {
          id: `don-${stHolder.current.donationRpcs.length}`,
          madrasa_id: args.t,
          ...(args.p_receipt || {}),
        };
        if (!Array.isArray((stHolder.current as any).donations)) {
          (stHolder.current as any).donations = [];
        }
        (stHolder.current as any).donations.push(rec);
        return { data: { receipt: { id: rec.id } }, error: null };
      }
      return { data: null, error: null };
    }),
    from(table: string) {
      return queryTable(table);
    },
  };
}

const fakeDb = createFakeDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({ id: "librarian-1", email: "lib@test.com" })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => fakeDb),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => stHolder.current.madrasaId),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stHolder.current.madrasaId,
    userId: "librarian-1",
    actorEmail: "lib@test.com",
    actorName: "Librarian",
  })),
}));

vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: vi.fn(async () => ({
    found: true,
    value: stHolder.current.finePolicy,
    source: "sql",
  })),
  saveStructuredMadrasaSetting: vi.fn(async (_m: string, _ns: string, _k: string, val: any) => {
    stHolder.current.finePolicy = val;
    return { ok: true, storage: "sql" };
  }),
}));

vi.mock("@/lib/finance/funds", () => ({
  postingFund: vi.fn(async () => ({ id: "fund-general", name: "সাধারণ ফান্ড" })),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stHolder.current.audits.push(evt);
  }),
}));

describe("FOLLOWUP33 — Library Barcodes, Scan Issue/Return & Overdue Fines", () => {
  beforeEach(() => {
    fakeDb.rpc.mockClear();
    stHolder.current = {
      madrasaId: "m-lib",
      books: [],
      book_issues: [],
      gl_accounts: [],
      gl_journal_entries: [],
      gl_journal_lines: [],
      finePolicy: { fine_per_day: 5, grace_days: 0 },
      audits: [],
      donationRpcs: [],
    };
  });

  it("1. fine math: on due date = 0, return before due = 0, grace absorbs, overdue days × rate exact", () => {
    // On due date -> 0
    expect(
      computeOverdueFine({ dueDate: "2026-12-02", returnDate: "2026-12-02", finePerDay: 5, graceDays: 0 })
    ).toEqual({ daysLate: 0, chargeableDays: 0, fineAmount: 0 });

    // Before due date -> 0
    expect(
      computeOverdueFine({ dueDate: "2026-12-10", returnDate: "2026-12-02", finePerDay: 5, graceDays: 0 })
    ).toEqual({ daysLate: 0, chargeableDays: 0, fineAmount: 0 });

    // Grace absorbs completely (3 days late with 3 grace days -> 0)
    expect(
      computeOverdueFine({ dueDate: "2026-11-29", returnDate: "2026-12-02", finePerDay: 5, graceDays: 3 })
    ).toEqual({ daysLate: 3, chargeableDays: 0, fineAmount: 0 });

    // Overdue beyond grace: 7 days late - 2 grace = 5 chargeable days × ৳5 = ৳25
    expect(
      computeOverdueFine({ dueDate: "2026-11-25", returnDate: "2026-12-02", finePerDay: 5, graceDays: 2 })
    ).toEqual({ daysLate: 7, chargeableDays: 5, fineAmount: 25 });

    // Zero grace: 4 days late × ৳7.5 = ৳30
    expect(
      computeOverdueFine({ dueDate: "2026-11-28", returnDate: "2026-12-02", finePerDay: 7.5, graceDays: 0 })
    ).toEqual({ daysLate: 4, chargeableDays: 4, fineAmount: 30 });
  });

  it("2. barcode generation is unique per tenant, Code128-B renders bars, and backfill fills ONLY NULLs idempotently", async () => {
    expect(generateNextLibraryBarcode([])).toBe("LIB-00001");
    expect(generateNextLibraryBarcode(["LIB-0001", "LIB-0004"])).toBe("LIB-00005");
    expect(encodeCode128B("LIB-00001").bars.length).toBeGreaterThan(20);

    stHolder.current.books = [
      { id: "b1", madrasa_id: "m-lib", title: "বুখারী শরীফ", barcode: "LIB-0002", created_at: "2026-12-01T00:00:00Z" },
      { id: "b2", madrasa_id: "m-lib", title: "মুসলিম শরীফ", barcode: null, created_at: "2026-12-01T01:00:00Z" },
      { id: "b3", madrasa_id: "m-lib", title: "হেদায়া", barcode: null, created_at: "2026-12-01T02:00:00Z" },
    ];

    const { backfillBookBarcodes } = await import("@/app/actions/library");
    const first = await backfillBookBarcodes();
    expect(first).toMatchObject({ success: true, updatedCount: 2, totalBooks: 3 });

    // Existing barcode preserved; NULLs filled with unique 5-digit codes
    expect(stHolder.current.books[0].barcode).toBe("LIB-0002");
    expect(stHolder.current.books[1].barcode).toBe("LIB-00003");
    expect(stHolder.current.books[2].barcode).toBe("LIB-00004");

    // Second run is idempotent -> 0 updates
    const second = await backfillBookBarcodes();
    expect(second).toMatchObject({ success: true, updatedCount: 0, totalBooks: 3 });
  });

  it("3. scan resolution handles unknown code, 1 active issue, and multiple active issues without guessing", () => {
    const books = [
      { id: "b1", title: "বুখারী", barcode: "LIB-0001", available_copies: 1 },
      { id: "b2", title: "তিরমিযী", barcode: "LIB-0002", available_copies: 0 },
    ];
    const issues = [
      { id: "i1", book_id: "b1", status: "Issued", due_date: "2026-12-01" },
      { id: "i2", book_id: "b2", status: "Issued", due_date: "2026-12-01" },
      { id: "i3", book_id: "b2", status: "Issued", due_date: "2026-12-05" },
      { id: "i4", book_id: "b1", status: "Returned", due_date: "2026-11-20" },
    ];

    expect(resolveScannedBook(books, "lib-0001")?.id).toBe("b1");
    expect(resolveScannedReturnCandidates(books, issues, "LIB-9999")).toEqual({
      status: "not_found",
      code: "LIB-9999",
    });
    expect(resolveScannedReturnCandidates(books, issues, "LIB-0001")).toMatchObject({
      status: "single",
      issue: { id: "i1" },
    });
    const multi = resolveScannedReturnCandidates(books, issues, "LIB-0002");
    expect(multi.status).toBe("multiple");
    if (multi.status === "multiple") {
      expect(multi.issues.map((i) => i.id)).toEqual(["i2", "i3"]);
    }
  });

  it("4. return with fine stores DUE amount, DUE->PAID posts fund + GL 4210 ONCE (repeat collect is no-op), and DUE->WAIVED requires reason & posts nothing", async () => {
    // Verify 4210 seed account exists
    const seed = buildDefaultChartOfAccountsSeed({ madrasaId: "m-lib" });
    expect(seed.find((s) => s.ref_key === GL_REF_KEYS.INCOME_LIBRARY_FINE)).toMatchObject({
      code: "4210",
      account_type: "income",
      is_system: true,
    });

    stHolder.current.books = [
      { id: "b1", madrasa_id: "m-lib", title: "বুখারী শরীফ", barcode: "LIB-0001", total_copies: 2, available_copies: 0 },
    ];
    stHolder.current.book_issues = [
      {
        id: "issue-overdue-1",
        madrasa_id: "m-lib",
        book_id: "b1",
        student_id: "stu-1",
        issue_date: "2026-11-01",
        due_date: "2026-11-20",
        return_date: null,
        status: "Issued",
        fine_amount: 0,
        fine_status: "NONE",
      },
      {
        id: "issue-waive-1",
        madrasa_id: "m-lib",
        book_id: "b1",
        student_id: "stu-2",
        issue_date: "2026-11-01",
        due_date: "2026-11-25",
        return_date: "2026-12-01",
        status: "Returned",
        fine_amount: 30,
        fine_status: "DUE",
      },
    ];

    const { returnBook, collectLibraryFine, waiveLibraryFine } = await import(
      "@/app/actions/library"
    );

    // 4a. Return overdue book without immediate collection -> stores DUE fine, posts NOTHING
    const retRes = await returnBook("issue-overdue-1", { collectFineNow: false });
    expect(retRes.success).toBe(true);
    expect(retRes.fineStatus).toBe("DUE");
    expect(Number(retRes.fineAmount)).toBeGreaterThan(0);
    expect(stHolder.current.donationRpcs).toHaveLength(0);
    expect(stHolder.current.gl_journal_entries).toHaveLength(0);

    const expectedFine = Number(retRes.fineAmount);

    // 4b. Collect fine (DUE -> PAID) -> posts fund ONCE + GL 4210 ONCE
    const col1 = await collectLibraryFine("issue-overdue-1", "Cash");
    expect(col1).toMatchObject({ success: true, alreadyPaid: false, fineStatus: "PAID" });
    expect(stHolder.current.donationRpcs).toHaveLength(1);
    const postedReceipt = stHolder.current.donationRpcs[0].p_receipt;
    expect(postedReceipt.amount).toBe(expectedFine);
    expect(postedReceipt.fund_id).toBe("fund-general");
    expect(postedReceipt.fund_name).toBe("সাধারণ ফান্ড");
    // Regression pin (FOLLOWUP34): finance_guard_posting trigger rejects any donation_type
    // other than fund name/id/code; collectFineInternal must omit donation_type like addDonation.
    expect(postedReceipt).not.toHaveProperty("donation_type");
    expect(postedReceipt.receipt_no).toMatch(/^LF-/);
    expect(postedReceipt.notes).toContain("[লাইব্রেরি জরিমানা]");
    expect(
      stHolder.current.gl_journal_entries.filter(
        (e) => e.source_type === "LIBRARY_FINE" && e.source_id === "issue-overdue-1"
      )
    ).toHaveLength(1);

    // Trial balance: Dr Cash—General == Cr Library Fine Income (4210) == expectedFine
    const tb = await getGlTrialBalance("m-lib", fakeDb);
    expect(tb.report.isBalanced).toBe(true);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.cashForFund("fund-general"))
        ?.signedBalance
    ).toBe(expectedFine);
    expect(
      tb.report.rows.find((r) => r.account.ref_key === GL_REF_KEYS.INCOME_LIBRARY_FINE)
        ?.signedBalance
    ).toBe(expectedFine);

    // Repeat collect -> idempotent no-op (still 1 fund RPC and 1 GL entry)
    const col2 = await collectLibraryFine("issue-overdue-1", "Cash");
    expect(col2).toMatchObject({ success: true, alreadyPaid: true, fineStatus: "PAID" });
    expect(stHolder.current.donationRpcs).toHaveLength(1);
    expect(stHolder.current.gl_journal_entries).toHaveLength(1);

    // 4c. Waive fine without reason -> refused
    const waiveNoReason = await waiveLibraryFine("issue-waive-1", "   ");
    expect("error" in waiveNoReason && waiveNoReason.error).toContain("কারণ");
    expect(stHolder.current.book_issues[1].fine_status).toBe("DUE");

    // Waive with reason -> WAIVED, posts NOTHING to fund or GL
    const waiveOk = await waiveLibraryFine("issue-waive-1", "অসুস্থতার কারণে মওকুফ");
    expect(waiveOk).toMatchObject({ success: true, fineStatus: "WAIVED" });
    expect(stHolder.current.book_issues[1].fine_status).toBe("WAIVED");
    expect(stHolder.current.donationRpcs).toHaveLength(1); // unchanged!
    expect(stHolder.current.gl_journal_entries).toHaveLength(1); // unchanged!
    expect(stHolder.current.audits.map((a) => a.action)).toEqual([
      "LIBRARY_FINE_COLLECTED",
      "LIBRARY_FINE_WAIVED",
    ]);
  });

  it("5. collecting a fine succeeds on fund books even when Round 14 GL tables are absent", async () => {
    stHolder.current.simulateMissingGlTables = true;
    stHolder.current.books = [
      { id: "b1", madrasa_id: "m-lib", title: "মিশকাত", barcode: "LIB-0001", total_copies: 1, available_copies: 1 },
    ];
    stHolder.current.book_issues = [
      {
        id: "issue-nogl-1",
        madrasa_id: "m-lib",
        book_id: "b1",
        student_id: "stu-1",
        issue_date: "2026-11-01",
        due_date: "2026-11-20",
        return_date: "2026-11-25",
        status: "Returned",
        fine_amount: 25,
        fine_status: "DUE",
      },
    ];

    const { collectLibraryFine } = await import("@/app/actions/library");
    const res = await collectLibraryFine("issue-nogl-1", "Cash");
    expect(res).toMatchObject({ success: true, fineStatus: "PAID", fineAmount: 25 });
    expect(stHolder.current.donationRpcs).toHaveLength(1);
    expect(stHolder.current.book_issues[0].fine_status).toBe("PAID");
  });
});
