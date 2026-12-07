import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  JV_SEQ_PAD_WIDTH,
  JV_VOUCHER_PREFIX,
  formatJournalVoucherNo,
  journalLegs,
  lookupPostedJournalSeq,
  nextJournalSeq,
  normalizeJournalSeq,
  parseJournalVoucherSeq,
  type Journal,
} from "@/lib/finance/journal";
import { daybook } from "@/lib/finance/daybook";
import { postFundOpeningJournal } from "@/lib/finance/treasury-opening";
import {
  getGlAccountLedger,
  postGlForFundTransfer,
  postGlForJournalAdjustment,
  postGlForJournalOpening,
} from "@/lib/finance/double-entry-server";
import { GL_REF_KEYS } from "@/lib/finance/double-entry";
import type { Books } from "@/lib/finance/entries";
import type { FundItem } from "@/lib/fund-utils";

const FUNDS: FundItem[] = [
  { id: "general", name: "সাধারণ ফান্ড", code: "GEN", category: "General", is_active: true },
  { id: "building", name: "নির্মাণ ফান্ড", code: "BLD", category: "Development", is_active: true },
];

type GlFakeState = {
  gl_accounts: Array<Record<string, any>>;
  gl_journal_entries: Array<Record<string, any>>;
  gl_journal_lines: Array<Record<string, any>>;
};

function createGlFakeDb(state: GlFakeState) {
  let seq = 1;

  function queryTable(table: keyof GlFakeState) {
    const filters: Array<(row: any) => boolean> = [];
    let pendingInsert: any = null;
    let limitCount: number | null = null;
    const orderBy: Array<{ col: string; ascending: boolean }> = [];

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const rows = state[table];
      if (pendingInsert) {
        const items = Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert];
        const inserted: Array<Record<string, any>> = [];
        for (const item of items) {
          const row = {
            id: item.id || `${String(table)}-${seq++}`,
            created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString(),
            ...item,
          };
          rows.push(row);
          inserted.push(row);
        }
        if (mode === "single" || mode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      let matched = rows.filter((r) => filters.every((fn) => fn(r)));
      if (orderBy.length > 0) {
        matched = [...matched].sort((a, b) => {
          for (const o of orderBy) {
            const av = String(a[o.col] ?? "");
            const bv = String(b[o.col] ?? "");
            const cmp = av.localeCompare(bv);
            if (cmp !== 0) return o.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }
      const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
      if (mode === "single" || mode === "maybeSingle") {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderBy.push({ col, ascending: opts?.ascending !== false });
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
    from(table: string) {
      return queryTable(table as keyof GlFakeState);
    },
  };
}

describe("FOLLOWUP105 — JV sequential numbering (JV-00001)", () => {
  describe("formatting, parsing & legacy fallback", () => {
    it("formats positive sequential counters with JV- prefix and 5-digit zero padding", () => {
      expect(JV_VOUCHER_PREFIX).toBe("JV-");
      expect(JV_SEQ_PAD_WIDTH).toBe(5);

      expect(formatJournalVoucherNo("uuid-1", 1)).toBe("JV-00001");
      expect(formatJournalVoucherNo("uuid-2", 123)).toBe("JV-00123");
      expect(formatJournalVoucherNo("uuid-3", 99999)).toBe("JV-99999");
      expect(formatJournalVoucherNo("uuid-4", 100000)).toBe("JV-100000");
      // Postgres bigint often arrives as a decimal string over PostgREST
      expect(formatJournalVoucherNo("uuid-5", "7")).toBe("JV-00007");
      expect(formatJournalVoucherNo("uuid-6", " 42 ")).toBe("JV-00042");
    });

    it("falls back to legacy JV-<uuid> when jv_seq is absent, null, or invalid (never renumbered)", () => {
      const legacyId = "550e8400-e29b-41d4-a716-446655440000";
      expect(formatJournalVoucherNo(legacyId)).toBe(`JV-${legacyId}`);
      expect(formatJournalVoucherNo(legacyId, null)).toBe(`JV-${legacyId}`);
      expect(formatJournalVoucherNo(legacyId, undefined)).toBe(`JV-${legacyId}`);
      expect(formatJournalVoucherNo(legacyId, 0)).toBe(`JV-${legacyId}`);
      expect(formatJournalVoucherNo(legacyId, -5)).toBe(`JV-${legacyId}`);
      expect(formatJournalVoucherNo(legacyId, "abc")).toBe(`JV-${legacyId}`);
      expect(normalizeJournalSeq(1.5)).toBeNull();
    });

    it("parses sequential JV numbers and rejects legacy UUID or non-JV strings", () => {
      expect(parseJournalVoucherSeq("JV-00001")).toBe(1);
      expect(parseJournalVoucherSeq("jv-00123")).toBe(123);
      expect(parseJournalVoucherSeq("JV-100000")).toBe(100000);
      expect(parseJournalVoucherSeq("JV-00000")).toBeNull();
      expect(parseJournalVoucherSeq("JV-550e8400-e29b-41d4-a716-446655440000")).toBeNull();
      expect(parseJournalVoucherSeq("REC-00001")).toBeNull();
      expect(parseJournalVoucherSeq(null)).toBeNull();
    });
  });

  describe("counter allocation semantics (next = max + 1, starts at 1)", () => {
    it("starts at 1 with no artificial floor and ignores legacy NULL rows", () => {
      expect(nextJournalSeq([])).toBe(1);
      expect(nextJournalSeq([{ jv_seq: null }, { jv_seq: undefined }])).toBe(1);
    });

    it("computes next = current max + 1 across numeric and bigint-string rows", () => {
      expect(nextJournalSeq([{ jv_seq: 1 }, { jv_seq: 2 }, { jv_seq: 5 }])).toBe(6);
      expect(
        nextJournalSeq([
          { jv_seq: null },
          { jv_seq: "9" },
          { jv_seq: 3 },
          { jv_seq: undefined },
        ]),
      ).toBe(10);
      expect(nextJournalSeq([1, 4, 2])).toBe(5);
    });
  });

  describe("journalLegs display + Daybook & Fund Ledger search", () => {
    const sampleJournals: Journal[] = [
      {
        id: "uuid-seq-1",
        jv_seq: 1,
        posting_date: "2026-12-07",
        kind: "TRANSFER",
        from_fund: "general",
        to_fund: "building",
        amount: 5000,
        reason: "ভবন নির্মাণে স্থানান্তর",
      },
      {
        id: "uuid-seq-2",
        jv_seq: "2",
        posting_date: "2026-12-07",
        kind: "OPENING",
        from_fund: null,
        to_fund: "general",
        amount: 25000,
        reason: "প্রারম্ভিক স্থিতি",
      },
      {
        id: "legacy-uuid-999",
        jv_seq: null,
        posting_date: "2026-12-07",
        kind: "ADJUST_IN",
        from_fund: null,
        to_fund: "general",
        amount: 1200,
        reason: "পুরাতন সমন্বয়",
      },
    ];

    it("formats both legs of a sequential transfer as JV-00001 while preserving legacy JV-<uuid>", () => {
      const legs = journalLegs(sampleJournals, FUNDS);
      const transferLegs = legs.filter((l) => l.id.startsWith("journal:uuid-seq-1:"));
      expect(transferLegs).toHaveLength(2);
      expect(transferLegs.map((l) => l.voucher_no)).toEqual(["JV-00001", "JV-00001"]);

      const openingLeg = legs.find((l) => l.id.startsWith("journal:uuid-seq-2:"));
      expect(openingLeg?.voucher_no).toBe("JV-00002");

      const legacyLeg = legs.find((l) => l.id.startsWith("journal:legacy-uuid-999:"));
      expect(legacyLeg?.voucher_no).toBe("JV-legacy-uuid-999");
    });

    it("daybook search for JV-00001 (case-insensitive) finds its journal legs and excludes others", () => {
      const books: Books = {
        funds: FUNDS,
        donations: [],
        expenses: [],
        bazar: [],
        payments: [],
        meta: {},
        journals: sampleJournals,
      };

      const upper = daybook(
        books,
        {
          start: "2026-12-01",
          end: "2026-12-31",
          q: "JV-00001",
        },
        true,
      );
      expect(upper).toHaveLength(2);
      expect(upper.every((r) => r.voucher === "JV-00001")).toBe(true);

      const lower = daybook(
        books,
        {
          start: "2026-12-01",
          end: "2026-12-31",
          q: "  jv-00001  ",
        },
        true,
      );
      expect(lower).toHaveLength(2);
      expect(lower.every((r) => r.voucher === "JV-00001")).toBe(true);

      const legacy = daybook(
        books,
        {
          start: "2026-12-01",
          end: "2026-12-31",
          q: "JV-legacy-uuid-999",
        },
        true,
      );
      expect(legacy).toHaveLength(1);
      expect(legacy[0].voucher).toBe("JV-legacy-uuid-999");
    });

    it("Fund Ledger voucher search matches sequential JV-00001", () => {
      const buildingLegs = journalLegs(sampleJournals, FUNDS).filter(
        (l) => l.fund_id === "building",
      );
      const search = "jv-00001";
      const matched = buildingLegs.filter((t) =>
        (t.voucher_no || "").toLowerCase().includes(search.toLowerCase()),
      );
      expect(matched).toHaveLength(1);
      expect(matched[0].voucher_no).toBe("JV-00001");
      expect(matched[0].amount).toBe(5000);
    });
  });

  describe("GL narrations & General Ledger search for JV-00001", () => {
    it("embeds JV-00001..JV-00004 in GL narrations while preserving UUID source_id idempotency", async () => {
      const state: GlFakeState = {
        gl_accounts: [],
        gl_journal_entries: [],
        gl_journal_lines: [],
      };
      const db = createGlFakeDb(state);
      const madrasaId = "madrasa-f105";

      const openRes = await postGlForJournalOpening(
        {
          madrasaId,
          date: "2026-12-01",
          journalId: "j-open-1",
          jvSeq: 1,
          fundId: "general",
          amount: 10000,
          reason: "প্রারম্ভিক ক্যাশ",
        },
        db,
      );
      expect(openRes.ok).toBe(true);

      const transferRes = await postGlForFundTransfer(
        {
          madrasaId,
          date: "2026-12-02",
          journalId: "j-tr-2",
          jvSeq: 2,
          fromFundId: "general",
          toFundId: "building",
          amount: 4000,
          reason: "নির্মাণে স্থানান্তর",
        },
        db,
      );
      expect(transferRes.ok).toBe(true);

      const adjInRes = await postGlForJournalAdjustment(
        {
          madrasaId,
          date: "2026-12-03",
          journalId: "j-in-3",
          jvSeq: 3,
          direction: "ADJUST_IN",
          fundId: "general",
          amount: 500,
          reason: "সমন্বয় জমা",
        },
        db,
      );
      expect(adjInRes.ok).toBe(true);

      const adjOutRes = await postGlForJournalAdjustment(
        {
          madrasaId,
          date: "2026-12-04",
          journalId: "j-out-4",
          jvSeq: 4,
          direction: "ADJUST_OUT",
          fundId: "general",
          amount: 300,
          reason: "সমন্বয় কর্তন",
        },
        db,
      );
      expect(adjOutRes.ok).toBe(true);

      // Legacy fallback when jvSeq is omitted
      const legacyRes = await postGlForFundTransfer(
        {
          madrasaId,
          date: "2026-12-05",
          journalId: "j-legacy-uuid",
          fromFundId: "general",
          toFundId: "building",
          amount: 200,
          reason: "পুরাতন স্থানান্তর",
        },
        db,
      );
      expect(legacyRes.ok).toBe(true);

      const bySourceId = new Map(state.gl_journal_entries.map((e) => [e.source_id, e]));
      expect(bySourceId.get("jv:j-open-1")?.narration).toContain("(JV-00001)");
      expect(bySourceId.get("j-tr-2")?.narration).toContain("(JV-00002)");
      expect(bySourceId.get("j-in-3")?.narration).toContain("(JV-00003)");
      expect(bySourceId.get("j-out-4")?.narration).toContain("(JV-00004)");
      expect(bySourceId.get("j-legacy-uuid")?.narration).toContain("(JV-j-legacy-uuid)");

      // Idempotency replay with same UUID source_id does not duplicate
      const replay = await postGlForFundTransfer(
        {
          madrasaId,
          date: "2026-12-02",
          journalId: "j-tr-2",
          jvSeq: 2,
          fromFundId: "general",
          toFundId: "building",
          amount: 4000,
          reason: "নির্মাণে স্থানান্তর",
        },
        db,
      );
      expect(replay.ok).toBe(true);
      expect(replay.alreadyPosted).toBe(true);
      expect(state.gl_journal_entries).toHaveLength(5);
    });

    it("getGlAccountLedger searches JV-00001 across >30 entries while preserving truthful running balance", async () => {
      const state: GlFakeState = {
        gl_accounts: [],
        gl_journal_entries: [],
        gl_journal_lines: [],
      };
      const db = createGlFakeDb(state);
      const madrasaId = "madrasa-gl-search";

      // Entry #1: JV-00001 opening (+10,000)
      await postGlForJournalOpening(
        {
          madrasaId,
          date: "2026-12-01",
          journalId: "j-first",
          jvSeq: 1,
          fundId: "general",
          amount: 10000,
          reason: "প্রারম্ভিক",
        },
        db,
      );

      // Entry #2: JV-00002 adjustment (+1,500 -> running balance becomes 11,500)
      await postGlForJournalAdjustment(
        {
          madrasaId,
          date: "2026-12-02",
          journalId: "j-second",
          jvSeq: 2,
          direction: "ADJUST_IN",
          fundId: "general",
          amount: 1500,
          reason: "দ্বিতীয় সমন্বয়",
        },
        db,
      );

      // Push 32 more entries so JV-00001 / JV-00002 are older than the default 30-entry slice
      for (let i = 3; i <= 34; i++) {
        await postGlForJournalAdjustment(
          {
            madrasaId,
            date: "2026-12-06",
            journalId: `j-bulk-${i}`,
            jvSeq: i,
            direction: "ADJUST_IN",
            fundId: "general",
            amount: 100,
            reason: `বাল্ক ${i}`,
          },
          db,
        );
      }

      const cashAcc = state.gl_accounts.find(
        (a) => a.ref_key === GL_REF_KEYS.cashForFund("general"),
      );
      expect(cashAcc).toBeDefined();

      const searchOne = await getGlAccountLedger(
        madrasaId,
        cashAcc!.id,
        db,
        "JV-00001",
      );
      expect(searchOne.schemaReady).toBe(true);
      expect(searchOne.recentEntries).toHaveLength(1);
      expect(searchOne.recentEntries[0].narration).toContain("JV-00001");
      expect(searchOne.rows).toHaveLength(1);
      expect(searchOne.rows[0].runningBalance).toBe(10000);

      // Verify JV-00002 keeps its cumulative pre-filter running balance (10,000 + 1,500 = 11,500)
      const searchTwo = await getGlAccountLedger(
        madrasaId,
        cashAcc!.id,
        db,
        "jv-00002",
      );
      expect(searchTwo.rows).toHaveLength(1);
      expect(searchTwo.rows[0].runningBalance).toBe(11500);
      expect(searchTwo.recentEntries).toHaveLength(1);
      expect(searchTwo.recentEntries[0].narration).toContain("JV-00002");
    });
  });

  describe("postFundOpeningJournal & lookupPostedJournalSeq wiring", () => {
    it("reads DB-allocated jv_seq, returns JV-00001, and forwards jvSeq to GL", async () => {
      const postGl = vi.fn().mockResolvedValue({ ok: true, entryId: "gl-1" });
      const mockDb = {
        rpc: vi.fn().mockResolvedValue({ data: "posted-uuid-1", error: null }),
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { jv_seq: "1" },
                  error: null,
                }),
              }),
            }),
          }),
        }),
      };

      const res = await postFundOpeningJournal(
        {
          tenant: "tenant-1",
          actor: "actor-1",
          fundId: "general",
          amount: "5000",
          effectiveDate: "2026-12-01",
          memo: "প্রারম্ভিক স্থিতি",
        },
        { db: mockDb, postGl },
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.voucherKey).toBe("posted-uuid-1");
        expect(res.jvSeq).toBe(1);
        expect(res.voucherNo).toBe("JV-00001");
      }
      expect(postGl).toHaveBeenCalledWith(
        expect.objectContaining({
          journalId: "posted-uuid-1",
          jvSeq: 1,
        }),
        mockDb,
      );
    });

    it("falls back cleanly to JV-<uuid> when jv_seq column is not yet migrated (42703)", async () => {
      const postGl = vi.fn().mockResolvedValue({ ok: true, entryId: "gl-2" });
      const mockDb = {
        rpc: vi.fn().mockResolvedValue({ data: "posted-uuid-legacy", error: null }),
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: null,
                  error: { code: "42703", message: 'column treasury_journals.jv_seq does not exist' },
                }),
              }),
            }),
          }),
        }),
      };

      const seq = await lookupPostedJournalSeq(mockDb, "tenant-1", "posted-uuid-legacy");
      expect(seq).toBeNull();

      const res = await postFundOpeningJournal(
        {
          tenant: "tenant-1",
          actor: "actor-1",
          fundId: "general",
          amount: "5000",
          effectiveDate: "2026-12-01",
          memo: "প্রারম্ভিক স্থিতি",
        },
        { db: mockDb, postGl },
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.jvSeq).toBeNull();
        expect(res.voucherNo).toBe("JV-posted-uuid-legacy");
      }
      expect(postGl).toHaveBeenCalledWith(
        expect.not.objectContaining({ jvSeq: expect.anything() }),
        mockDb,
      );
    });
  });

  describe("SQL migration & live-DB drift-safety contract", () => {
    const repoRoot = process.cwd();
    const sqlPath = path.join(
      repoRoot,
      "supabase_followup105_jv_sequential_numbering_migration.sql",
    );

    it("delivers standalone drift-safe migration adding jv_seq + atomic BEFORE INSERT trigger without overwriting treasury_post_journal or renumbering legacy rows", () => {
      expect(fs.existsSync(sqlPath)).toBe(true);
      const sql = fs.readFileSync(sqlPath, "utf8");

      // Column + check + per-tenant partial unique index
      expect(sql).toMatch(/ALTER TABLE public\.treasury_journals[\s\S]*ADD COLUMN IF NOT EXISTS jv_seq bigint/i);
      expect(sql).toMatch(/CHECK\s*\(jv_seq IS NULL OR jv_seq >= 1\)/i);
      expect(sql).toMatch(
        /CREATE UNIQUE INDEX IF NOT EXISTS treasury_journals_madrasa_jv_seq_uidx[\s\S]*ON public\.treasury_journals\s*\(madrasa_id,\s*jv_seq\)[\s\S]*WHERE jv_seq IS NOT NULL/i,
      );

      // Atomic trigger under per-tenant row lock, strict max + 1 starting from 1
      expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.treasury_assign_jv_seq\(\)/i);
      expect(sql).toMatch(/SECURITY DEFINER[\s\S]*SET search_path = ''/i);
      expect(sql).toMatch(/FROM public\.madrasas[\s\S]*WHERE id = NEW\.madrasa_id[\s\S]*FOR UPDATE/i);
      expect(sql).toMatch(/COALESCE\(MAX\(jv_seq\),\s*0\)\s*\+\s*1/i);
      expect(sql).toMatch(/BEFORE INSERT ON public\.treasury_journals/i);
      expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.treasury_assign_jv_seq\(\) FROM PUBLIC, anon, authenticated/i);

      // Drift protection: MUST NOT redefine treasury_post_journal
      expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION\s+public\.treasury_post_journal/i);

      // Legacy preservation: MUST NOT backfill/renumber existing treasury_journals rows
      expect(sql).not.toMatch(/UPDATE\s+public\.treasury_journals/i);
    });

    it("has zero remaining hardcoded `JV-${...}` strings outside lib/finance/journal.ts", () => {
      const roots = ["app", "components", "lib"];
      const offenders: string[] = [];

      function walk(dir: string) {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
            const rel = path.relative(repoRoot, full);
            if (rel === path.join("lib", "finance", "journal.ts")) continue;
            const content = fs.readFileSync(full, "utf8");
            if (/`[^`]*JV-\$\{/.test(content)) {
              offenders.push(rel);
            }
          }
        }
      }

      for (const r of roots) walk(path.join(repoRoot, r));
      expect(offenders).toEqual([]);
    });
  });
});
