import { describe, expect, it, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FUNDS, REVIEW_FUND, type FundItem } from "@/lib/fund-utils";
import { dashboardFinance } from "@/lib/finance/dashboard";
import { mergeSqlAndResidualDashboardFinance } from "@/lib/finance/dashboard-summary";
import type { Books } from "@/lib/finance/entries";
import {
  CONVERSATION_SELECT_COLUMNS,
  MESSAGE_SELECT_COLUMNS,
  computeUnreadCountForThread,
  getUnreadSummary,
  listConversations,
  listMessages,
  markConversationRead,
} from "@/lib/messaging/service";
import type { MessagingActor } from "@/lib/messaging/types";
import { attendanceStats } from "@/lib/portal/rules";

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ---------------------------------------------------------------------------
// PostgREST-faithful mock helper for testing DB-side order, limit, cursor, RPC
// ---------------------------------------------------------------------------
interface QueryLogEntry {
  table: string;
  selectCols?: string;
  selectOpts?: any;
  orders: Array<{ col: string; ascending: boolean }>;
  limitVal: number | null;
  rangeVal: [number, number] | null;
  orClauses: string[];
  filters: Array<{ op: string; col: string; val: any }>;
  updated?: boolean;
}

function createPostgrestMock(opts: {
  tables: Record<string, any[]>;
  rpcHandlers?: Record<string, (args: any) => { data: any; error: any }>;
}) {
  const queryLogs: QueryLogEntry[] = [];
  const rpcLogs: Array<{ fn: string; args: any }> = [];

  const db: any = {
    queryLogs,
    rpcLogs,
    async rpc(fn: string, args: any) {
      rpcLogs.push({ fn, args });
      if (opts.rpcHandlers && fn in opts.rpcHandlers) {
        return opts.rpcHandlers[fn](args);
      }
      return {
        data: null,
        error: { code: "PGRST202", message: `Could not find the function public.${fn}` },
      };
    },
    from(table: string) {
      const log: QueryLogEntry = {
        table,
        orders: [],
        limitVal: null,
        rangeVal: null,
        orClauses: [],
        filters: [],
      };
      queryLogs.push(log);

      const preds: Array<(r: any) => boolean> = [];
      let singleMode: "none" | "single" | "maybeSingle" = "none";
      let pendingUpdate: Record<string, any> | null = null;

      const applyOrClause = (clause: string) => {
        // Supports cursor clauses like `created_at.lt.<ts>,and(created_at.eq.<ts>,id.lt.<id>)`
        // and `created_at.gt.<ts>,and(created_at.eq.<ts>,id.gt.<id>)`
        // and `sender_id.neq.<uid>,id.in.(a,b)`
        const cursorMatch = clause.match(
          /^(\w+)\.(lt|gt)\.([^,]+),and\(\1\.eq\.([^,]+),id\.(lt|gt)\.([^)]+)\)$/,
        );
        if (cursorMatch) {
          const [, col, dir, ts, , , cid] = cursorMatch;
          preds.push((r) => {
            const rVal = String(r?.[col] || "");
            const rId = String(r?.id || "");
            if (dir === "lt") {
              return rVal < ts || (rVal === ts && rId < cid);
            }
            return rVal > ts || (rVal === ts && rId > cid);
          });
          return;
        }
        const neqOrIn = clause.match(/^(\w+)\.neq\.([^,]+),id\.in\.\(([^)]*)\)$/);
        if (neqOrIn) {
          const [, col, neqVal, idList] = neqOrIn;
          const allowedIds = new Set(idList.split(",").filter(Boolean));
          preds.push((r) => String(r?.[col] || "") !== neqVal || allowedIds.has(String(r?.id || "")));
        }
      };

      const exec = () => {
        const source = opts.tables[table] || [];
        if (pendingUpdate) {
          log.updated = true;
          const matched: any[] = [];
          for (const row of source) {
            if (preds.every((p) => p(row))) {
              Object.assign(row, pendingUpdate);
              matched.push({ ...row });
            }
          }
          return { data: singleMode !== "none" ? matched[0] ?? null : matched, error: null };
        }

        let rows = source.filter((r) => preds.every((p) => p(r))).map((r) => ({ ...r }));
        const totalMatched = rows.length;

        if (log.orders.length > 0) {
          rows.sort((a, b) => {
            for (const o of log.orders) {
              const av = String(a?.[o.col] ?? "");
              const bv = String(b?.[o.col] ?? "");
              if (av !== bv) return o.ascending ? (av < bv ? -1 : 1) : av > bv ? -1 : 1;
            }
            return 0;
          });
        }

        if (log.rangeVal) {
          rows = rows.slice(log.rangeVal[0], log.rangeVal[1] + 1);
        }
        if (log.limitVal !== null) {
          rows = rows.slice(0, log.limitVal);
        }

        if (log.selectOpts?.head) {
          return { data: null, count: totalMatched, error: null };
        }
        const data = singleMode !== "none" ? rows[0] ?? null : rows;
        return {
          data,
          ...(log.selectOpts?.count === "exact" ? { count: totalMatched } : {}),
          error: null,
        };
      };

      const chain: any = {
        select(cols: string, selectOpts?: any) {
          log.selectCols = cols;
          log.selectOpts = selectOpts;
          return chain;
        },
        update(val: Record<string, any>) {
          pendingUpdate = val;
          return chain;
        },
        eq(col: string, val: any) {
          log.filters.push({ op: "eq", col, val });
          preds.push((r) => String(r?.[col] ?? "") === String(val ?? ""));
          return chain;
        },
        neq(col: string, val: any) {
          log.filters.push({ op: "neq", col, val });
          preds.push((r) => String(r?.[col] ?? "") !== String(val ?? ""));
          return chain;
        },
        gt(col: string, val: any) {
          log.filters.push({ op: "gt", col, val });
          preds.push((r) => (typeof val === "number" ? Number(r?.[col] || 0) > val : String(r?.[col] ?? "") > String(val ?? "")));
          return chain;
        },
        gte(col: string, val: any) {
          log.filters.push({ op: "gte", col, val });
          preds.push((r) => String(r?.[col] ?? "") >= String(val ?? ""));
          return chain;
        },
        lt(col: string, val: any) {
          log.filters.push({ op: "lt", col, val });
          preds.push((r) => String(r?.[col] ?? "") < String(val ?? ""));
          return chain;
        },
        lte(col: string, val: any) {
          log.filters.push({ op: "lte", col, val });
          preds.push((r) => String(r?.[col] ?? "") <= String(val ?? ""));
          return chain;
        },
        in(col: string, vals: any[]) {
          log.filters.push({ op: "in", col, val: vals });
          const set = new Set((vals || []).map(String));
          preds.push((r) => set.has(String(r?.[col] ?? "")));
          return chain;
        },
        is(col: string, val: any) {
          log.filters.push({ op: "is", col, val });
          preds.push((r) => (val === null ? r?.[col] == null : r?.[col] === val));
          return chain;
        },
        not(col: string, op: string, val: any) {
          log.filters.push({ op: `not.${op}`, col, val });
          if (op === "in") {
            const raw = String(val).replace(/^\(|\)$/g, "").split(",").map((s) => s.replace(/^"|"$/g, ""));
            const blocked = new Set(raw);
            preds.push((r) => !blocked.has(String(r?.[col] ?? "")));
          }
          return chain;
        },
        or(clause: string) {
          log.orClauses.push(clause);
          applyOrClause(clause);
          return chain;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          log.orders.push({ col, ascending: opts?.ascending !== false });
          return chain;
        },
        limit(n: number) {
          log.limitVal = n;
          return chain;
        },
        range(from: number, to: number) {
          log.rangeVal = [from, to];
          return chain;
        },
        single() {
          singleMode = "single";
          return Promise.resolve(exec());
        },
        maybeSingle() {
          singleMode = "maybeSingle";
          return Promise.resolve(exec());
        },
        then(resolve: any, reject: any) {
          return Promise.resolve(exec()).then(resolve, reject);
        },
      };
      return chain;
    },
  };

  return db;
}

describe("FOLLOWUP170 (Batch 28) — Supabase Egress Reduction Regression Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // 1. Messaging: DB-side ORDER + LIMIT, lightweight unread, no duplicate poll
  // =========================================================================
  describe("1. Messaging DB-side pagination, lightweight unread & poll dedupe", () => {
    const MADRASA = "11111111-1111-4111-8111-111111111111";
    const ADMIN_ACTOR: MessagingActor = {
      userId: "u-admin",
      madrasaId: MADRASA,
      kind: "admin",
      participantRole: "admin",
      name: "অ্যাডমিন",
      email: null,
      roles: ["admin"],
      linkedStudentIds: new Set<string>(),
      allowedClassIds: null,
      permissions: ["notification.view"],
      deniedPermissions: [],
    };

    const seedMessagingTables = () => {
      const students = [
        { id: "s-1", madrasa_id: MADRASA, first_name: "আব্দুল্লাহ", last_name: "", roll_number: "1", class_id: "cls-1", classes: { id: "cls-1", name: "হিফজ" } },
        { id: "s-2", madrasa_id: MADRASA, first_name: "উমর", last_name: "", roll_number: "2", class_id: "cls-1", classes: { id: "cls-1", name: "হিফজ" } },
        { id: "s-3", madrasa_id: MADRASA, first_name: "উসমান", last_name: "", roll_number: "3", class_id: "cls-1", classes: { id: "cls-1", name: "হিফজ" } },
      ];
      const conversations = [
        { id: "c-1", madrasa_id: MADRASA, student_id: "s-1", type: "GUARDIAN_OFFICE", thread_key: "k1", teacher_user_id: null, subject: null, last_message_id: "m-1b", last_message_at: "2026-12-28T05:00:00.000Z", last_message_preview: "দ্বিতীয়", created_by: "u-g1", created_at: "2026-12-28T01:00:00.000Z", updated_at: "2026-12-28T05:00:00.000Z" },
        { id: "c-2", madrasa_id: MADRASA, student_id: "s-2", type: "GUARDIAN_OFFICE", thread_key: "k2", teacher_user_id: null, subject: null, last_message_id: "m-2a", last_message_at: "2026-12-28T06:00:00.000Z", last_message_preview: "নতুন", created_by: "u-g2", created_at: "2026-12-28T02:00:00.000Z", updated_at: "2026-12-28T06:00:00.000Z" },
        { id: "c-3", madrasa_id: MADRASA, student_id: "s-3", type: "GUARDIAN_OFFICE", thread_key: "k3", teacher_user_id: null, subject: null, last_message_id: "m-3a", last_message_at: "2026-12-28T04:00:00.000Z", last_message_preview: "পুরনো", created_by: "u-g3", created_at: "2026-12-28T00:30:00.000Z", updated_at: "2026-12-28T04:00:00.000Z" },
      ];
      const conversation_participants = [
        { id: "p-1", conversation_id: "c-1", madrasa_id: MADRASA, user_id: "u-admin", role: "admin", last_read_message_id: "m-1a", last_read_at: "2026-12-28T03:00:00.000Z", muted_at: null, joined_at: "2026-12-28T01:00:00.000Z", updated_at: "2026-12-28T03:00:00.000Z" },
        { id: "p-2", conversation_id: "c-2", madrasa_id: MADRASA, user_id: "u-admin", role: "admin", last_read_message_id: null, last_read_at: null, muted_at: null, joined_at: "2026-12-28T02:00:00.000Z", updated_at: "2026-12-28T02:00:00.000Z" },
      ];
      const messages = [
        { id: "m-1a", conversation_id: "c-1", madrasa_id: MADRASA, sender_id: "u-g1", client_message_id: null, body: "প্রথম", attachment_url: null, edited_at: null, deleted_at: null, created_at: "2026-12-28T03:00:00.000Z" },
        { id: "m-1b", conversation_id: "c-1", madrasa_id: MADRASA, sender_id: "u-g1", client_message_id: null, body: "দ্বিতীয়", attachment_url: null, edited_at: null, deleted_at: null, created_at: "2026-12-28T05:00:00.000Z" },
        { id: "m-1c", conversation_id: "c-1", madrasa_id: MADRASA, sender_id: "u-g1", client_message_id: null, body: "মুছে ফেলা", attachment_url: null, edited_at: null, deleted_at: "2026-12-28T05:01:00.000Z", created_at: "2026-12-28T05:00:30.000Z" },
        { id: "m-1d", conversation_id: "c-1", madrasa_id: MADRASA, sender_id: "u-admin", client_message_id: null, body: "নিজের উত্তর", attachment_url: null, edited_at: null, deleted_at: null, created_at: "2026-12-28T05:02:00.000Z" },
        { id: "m-2a", conversation_id: "c-2", madrasa_id: MADRASA, sender_id: "u-g2", client_message_id: null, body: "নতুন", attachment_url: null, edited_at: null, deleted_at: null, created_at: "2026-12-28T06:00:00.000Z" },
        { id: "m-3a", conversation_id: "c-3", madrasa_id: MADRASA, sender_id: "u-g3", client_message_id: null, body: "পুরনো", attachment_url: null, edited_at: null, deleted_at: null, created_at: "2026-12-28T04:00:00.000Z" },
      ];
      const users = [
        { id: "u-admin", madrasa_id: MADRASA, full_name: "অ্যাডমিন", email: "a@t.edu", phone: "01700000000", role: "admin" },
        { id: "u-g1", madrasa_id: MADRASA, full_name: "অভিভাবক ১", email: "g1@t.edu", phone: "01711111111", role: "guardian_student" },
      ];
      return { students, conversations, conversation_participants, messages, users };
    };

    it("pushes ORDER BY + LIMIT + cursor predicate into DB for listMessages and uses explicit column projection", async () => {
      const db = createPostgrestMock({ tables: seedMessagingTables() });

      const page1 = await listMessages(db, ADMIN_ACTOR, "c-1", { limit: 2 });
      expect(page1.ok).toBe(true);
      if (!page1.ok) return;
      expect(page1.data.items.map((m) => m.id)).toEqual(["m-1d", "m-1c"]);
      expect(page1.data.hasMore).toBe(true);
      expect(page1.data.nextCursor).toBeTruthy();

      const msgQuery1 = db.queryLogs.find((q: QueryLogEntry) => q.table === "messages");
      expect(msgQuery1).toBeTruthy();
      expect(msgQuery1.selectCols).toBe(MESSAGE_SELECT_COLUMNS);
      expect(msgQuery1.selectCols).not.toContain("*");
      expect(msgQuery1.orders).toEqual([
        { col: "created_at", ascending: false },
        { col: "id", ascending: false },
      ]);
      expect(msgQuery1.limitVal).toBe(3); // limit + 1

      // Second page pushes cursor predicate via `.or(...)` in DB
      db.queryLogs.length = 0;
      const page2 = await listMessages(db, ADMIN_ACTOR, "c-1", {
        limit: 2,
        cursor: page1.data.nextCursor,
      });
      expect(page2.ok).toBe(true);
      if (!page2.ok) return;
      expect(page2.data.items.map((m) => m.id)).toEqual(["m-1b", "m-1a"]);
      expect(page2.data.hasMore).toBe(false);

      const msgQuery2 = db.queryLogs.find((q: QueryLogEntry) => q.table === "messages");
      expect(msgQuery2.orClauses.length).toBe(1);
      expect(msgQuery2.orClauses[0]).toContain("created_at.lt.");
      expect(msgQuery2.limitVal).toBe(3);
    });

    it("uses DB RPC for listConversations + getUnreadSummary (0 raw messages scanned) and matches fail-soft PostgREST fallback identically", async () => {
      const tablesRpc = seedMessagingTables();
      const dbWithRpc = createPostgrestMock({
        tables: tablesRpc,
        rpcHandlers: {
          messaging_list_conversations_page: (args) => {
            const sorted = [...tablesRpc.conversations].sort((a, b) =>
              String(b.last_message_at || b.created_at).localeCompare(
                String(a.last_message_at || a.created_at),
              ),
            );
            return { data: sorted.slice(0, args.p_limit + 1), error: null };
          },
          messaging_unread_summary: () => ({
            data: [
              { conversation_id: "c-1", unread_count: 1 },
              { conversation_id: "c-2", unread_count: 1 },
              { conversation_id: "c-3", unread_count: 1 },
            ],
            error: null,
          }),
        },
      });

      const rpcRes = await listConversations(dbWithRpc, ADMIN_ACTOR, { limit: 2 });
      expect(rpcRes.ok).toBe(true);
      if (!rpcRes.ok) return;
      expect(rpcRes.data.items.map((c) => c.id)).toEqual(["c-2", "c-1"]);
      expect(rpcRes.data.hasMore).toBe(true);
      expect(rpcRes.data.totalUnread).toBe(3);
      // Zero direct queries to `messages` table when RPC is available!
      expect(dbWithRpc.queryLogs.some((q: QueryLogEntry) => q.table === "messages")).toBe(false);
      // Only hydrates page students (s-2, s-1), NOT s-3!
      const studentQ = dbWithRpc.queryLogs.find((q: QueryLogEntry) => q.table === "students");
      expect(studentQ?.filters.find((f: any) => f.op === "in")?.val).toEqual(["s-2", "s-1"]);

      // Fail-soft fallback (RPC missing -> PGRST202): must return IDENTICAL items, cursor, and totalUnread
      const dbNoRpc = createPostgrestMock({ tables: seedMessagingTables() });
      const fallbackRes = await listConversations(dbNoRpc, ADMIN_ACTOR, { limit: 2 });
      expect(fallbackRes.ok).toBe(true);
      if (!fallbackRes.ok) return;
      expect(fallbackRes.data.items.map((c) => c.id)).toEqual(rpcRes.data.items.map((c) => c.id));
      expect(fallbackRes.data.hasMore).toBe(rpcRes.data.hasMore);
      expect(fallbackRes.data.totalUnread).toBe(rpcRes.data.totalUnread);

      // Fail-soft fallback still applies DB ORDER + LIMIT (limit + 1 = 3) on conversations
      const convPageQuery = dbNoRpc.queryLogs.find(
        (q: QueryLogEntry) => q.table === "conversations" && q.selectCols === CONVERSATION_SELECT_COLUMNS,
      );
      expect(convPageQuery).toBeTruthy();
      expect(convPageQuery.limitVal).toBe(3);
      expect(convPageQuery.orders.length).toBeGreaterThanOrEqual(1);

      // Standalone getUnreadSummary matches exact computeUnreadCountForThread without touching `users`
      dbNoRpc.queryLogs.length = 0;
      const unreadRes = await getUnreadSummary(dbNoRpc, ADMIN_ACTOR);
      expect(unreadRes.ok).toBe(true);
      if (!unreadRes.ok) return;
      expect(unreadRes.data.totalUnread).toBe(3);
      expect(unreadRes.data.byConversation).toEqual({ "c-1": 1, "c-2": 1, "c-3": 1 });
      expect(dbNoRpc.queryLogs.some((q: QueryLogEntry) => q.table === "users")).toBe(false);

      // Cross-check against pure computeUnreadCountForThread
      const pureC1 = computeUnreadCountForThread(
        tablesRpc.messages.filter((m) => m.conversation_id === "c-1"),
        ADMIN_ACTOR.userId,
        tablesRpc.conversation_participants[0],
      );
      expect(unreadRes.data.byConversation["c-1"]).toBe(pureC1);
    });

    it("avoids full-thread scan and redundant UPDATE in markConversationRead on PostgREST", async () => {
      const db = createPostgrestMock({ tables: seedMessagingTables() });
      const res1 = await markConversationRead(db, ADMIN_ACTOR, { conversationId: "c-1" });
      expect(res1.ok).toBe(true);
      if (!res1.ok) return;
      expect(res1.data.last_read_message_id).toBe("m-1d");
      expect(res1.data.unread_count).toBe(0);

      // Must query latest message with limit(1), NOT unbounded thread scan
      const latestMsgQ = db.queryLogs.find(
        (q: QueryLogEntry) => q.table === "messages" && q.limitVal === 1,
      );
      expect(latestMsgQ).toBeTruthy();

      // Second call at same pointer skips DB UPDATE completely
      db.queryLogs.length = 0;
      const res2 = await markConversationRead(db, ADMIN_ACTOR, {
        conversationId: "c-1",
        lastReadMessageId: "m-1d",
      });
      expect(res2.ok).toBe(true);
      expect(
        db.queryLogs.some(
          (q: QueryLogEntry) => q.table === "conversation_participants" && q.updated,
        ),
      ).toBe(false);
    });

    it("eliminates duplicate unread scans in MessagingHubClient polling and all 3 SSR message pages", () => {
      const hubSrc = readSrc("components/messaging/MessagingHubClient.tsx");
      expect(hubSrc).toContain("pollInFlightRef");
      expect(hubSrc).toContain("lastMarkedReadRef");
      expect(hubSrc).toContain("activeThreadChanged");
      // refreshConversations no longer calls Promise.all([listMessagingConversationsAction, getMessagingUnreadSummaryAction])
      expect(hubSrc).not.toContain("const [convRes, unreadRes] = await Promise.all");

      for (const pagePath of [
        "app/dashboard/communication/messages/page.tsx",
        "app/portal/messages/page.tsx",
        "app/teacher-portal/messages/page.tsx",
      ]) {
        const src = readSrc(pagePath);
        expect(src, `${pagePath} must not duplicate getMessagingUnreadSummaryAction`).not.toContain(
          "getMessagingUnreadSummaryAction",
        );
      }
    });
  });

  // =========================================================================
  // 2. Dashboard & Accounting Aggregates: DB RPC parity with legacy JS
  // =========================================================================
  describe("2. Dashboard & Accounting DB aggregate parity + fail-soft fallback", () => {
    it("matches full dashboardFinance() to the exact poisha across clean rows, review rows, void rows, future rows, bazar, fees & journals", () => {
      const today = "2026-12-28";
      const funds: FundItem[] = [
        ...DEFAULT_FUNDS,
        { id: "fund-custom-dev", name: "উন্নয়ন ফান্ড", code: "CDEV", category: "Other", is_active: true },
      ];

      // Full dataset combining clean confirmed rows, review-flagged rows, voids, future dates, and journals
      const cleanDonations = [
        { id: "d-1", madrasa_id: "m-1", amount: 5000, donation_date: "2026-11-15", fund_id: "fund-general", fund_name: "সাধারণ ফান্ড", status: "COMPLETED" },
        { id: "d-2", madrasa_id: "m-1", amount: 2500.5, donation_date: today, fund_id: "fund-zakat", fund_name: "যাকাত ফান্ড", status: "COMPLETED" },
      ];
      const reviewDonations = [
        // Bare fund-general with NO fund_name -> REVIEW_FUND
        { id: "d-rev", madrasa_id: "m-1", amount: 1200, donation_date: "2026-12-10", fund_id: "fund-general", fund_name: null, status: "COMPLETED" },
      ];
      const ignoredDonations = [
        { id: "d-void", madrasa_id: "m-1", amount: 9999, donation_date: today, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড", status: "VOID" },
        { id: "d-future", madrasa_id: "m-1", amount: 8888, donation_date: "2027-01-05", fund_id: "fund-general", fund_name: "সাধারণ ফান্ড", status: "COMPLETED" },
      ];

      const cleanExpenses = [
        { id: "e-1", madrasa_id: "m-1", amount: 1500, expense_date: "2026-11-20", fund_id: "fund-general", fund_name: "সাধারণ ফান্ড", status: "COMPLETED" },
        { id: "e-2", madrasa_id: "m-1", amount: 450.25, expense_date: today, fund_id: "fund-custom-dev", fund_name: "উন্নয়ন ফান্ড", status: "COMPLETED" },
      ];
      const reviewExpenses = [
        { id: "e-rev", madrasa_id: "m-1", amount: 300, expense_date: "2026-12-12", fund_id: "unknown-fund", fund_name: "অজানা", status: "COMPLETED" },
      ];

      const cleanBazar = [
        // Untagged bazar defaults to fund-lillah
        { id: "b-1", madrasa_id: "m-1", amount: 800, expense_date: "2026-12-05", items_details: "চাল ও ডাল", status: "COMPLETED" },
        { id: "b-2", madrasa_id: "m-1", amount: 225, expense_date: today, fund_id: "fund-lillah", fund_name: "লিল্লাহ ফান্ড", status: "COMPLETED" },
      ];

      const cleanPayments = [
        {
          id: "fp-1",
          madrasa_id: "m-1",
          receipt_no: "MR-001",
          total_amount_received: 3000,
          payment_date: "2026-12-01",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          status: "COMPLETED",
          allocations: [{ allocated_amount: 3000, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড" }],
        },
        {
          id: "fp-2",
          madrasa_id: "m-1",
          receipt_no: "MR-002",
          total_amount_received: 1810,
          payment_date: today,
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          status: "COMPLETED",
          allocations: [{ allocated_amount: 1810, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড" }],
        },
      ];
      const reviewPayments = [
        // Over-allocated receipt -> REVIEW_FUND
        {
          id: "fp-rev",
          madrasa_id: "m-1",
          receipt_no: "MR-003",
          total_amount_received: 500,
          payment_date: "2026-12-18",
          fund_id: "fund-general",
          fund_name: "সাধারণ ফান্ড",
          status: "COMPLETED",
          allocations: [{ allocated_amount: 900, fund_id: "fund-general", fund_name: "সাধারণ ফান্ড" }],
        },
      ];

      const journals: NonNullable<Books["journals"]> = [
        { id: "j-1", posting_date: "2026-11-01", kind: "OPENING", from_fund: null, to_fund: "fund-general", amount: 10000, reason: "opening" },
        { id: "j-2", posting_date: "2026-12-02", kind: "TRANSFER", from_fund: "fund-general", to_fund: "fund-custom-dev", amount: 2000, reason: "transfer" },
        { id: "j-3", posting_date: "2026-12-03", kind: "ADJUST_OUT", from_fund: "fund-custom-dev", to_fund: null, amount: 100, reason: "adjust out" },
        { id: "j-rev", posting_date: "2026-12-04", kind: "ADJUST_IN", from_fund: null, to_fund: "ghost-fund", amount: 75, reason: "ghost review" },
        { id: "j-future", posting_date: "2027-01-01", kind: "ADJUST_IN", from_fund: null, to_fund: "fund-general", amount: 5000, reason: "future" },
      ];

      const fullBooks: Books = {
        funds,
        journals,
        donations: [...cleanDonations, ...reviewDonations, ...ignoredDonations],
        expenses: [...cleanExpenses, ...reviewExpenses],
        bazar: cleanBazar,
        meta: {},
        payments: [...cleanPayments, ...reviewPayments],
        bills: [],
        feeTypes: [],
      };

      // Legacy full JS calculation (ground truth)
      const expected = dashboardFinance(fullBooks, today);

      // SQL RPC aggregates ALL clean rows + journals, while JS only evaluates the 3 residual review rows
      const residualBooks: Books = {
        funds,
        journals: [],
        donations: reviewDonations,
        expenses: reviewExpenses,
        bazar: [],
        meta: {},
        payments: reviewPayments,
        bills: [],
        feeTypes: [],
      };
      const residual = dashboardFinance(residualBooks, today);

      const rpcCombined = mergeSqlAndResidualDashboardFinance(
        {
          donations: {
            income: 7500.5,
            today: 2500.5,
            monthly: { "2026-11": 5000, "2026-12": 2500.5 },
          },
          expenses: {
            total: 1950.25,
            today: 450.25,
            monthly: { "2026-11": 1500, "2026-12": 450.25 },
          },
          bazar: {
            total: 1025,
            today: 225,
            monthly: { "2026-12": 1025 },
          },
          fees: {
            income: 4810,
            today: 1810,
            monthly: { "2026-12": 4810 },
          },
          journals: {
            totalDelta: 10000 - 100 + 75, // TRANSFER cancels out; future excluded
            reviewDelta: 75, // ghost-fund
          },
        },
        residual,
      );

      expect(rpcCombined).toEqual(expected);
      expect(rpcCombined.balance + rpcCombined.reviewBalance).toBe(rpcCombined.ledgerNetBalance);
      expect(rpcCombined.reviewCount).toBe(3);
      expect(rpcCombined.reviewIncome).toBe(1700);
      expect(rpcCombined.reviewExpense).toBe(300);
      expect(rpcCombined.reviewBalance).toBe(1475);
      expect(REVIEW_FUND.id).toBe("__review__");
    });

    it("wires DB RPCs with fail-soft fallback in dashboard-summary, dashboard pages, and accounting overview", () => {
      const dashSummarySrc = readSrc("lib/finance/dashboard-summary.ts");
      expect(dashSummarySrc).toContain('rpc("finance_dashboard_summary"');
      expect(dashSummarySrc).toContain("readBooks(tenant, fallbackReader, false, { through: today })");

      expect(readSrc("app/dashboard/page.tsx")).toContain("getDashboardFinanceSummary");
      expect(readSrc("app/api/mobile/dashboard/route.ts")).toContain("getDashboardFinanceSummary");
      expect(readSrc("app/dashboard/accounting/page.tsx")).toContain(
        "getFeeDashboardOverview({ summaryOnly: true })",
      );

      const feeMgmtSrc = readSrc("app/actions/fee-management.ts");
      expect(feeMgmtSrc).toContain('"finance_fee_dashboard_summary"');
      expect(feeMgmtSrc).toContain('select("id", { count: "exact", head: true })');
      expect(feeMgmtSrc).toContain("STUDENT_FEE_KPI_COLUMNS");
    });
  });

  // =========================================================================
  // 3 & 4. Fee Store Splitting, Column Projections, Date Bounds & Fees Page
  // =========================================================================
  describe("3 & 4. Split fee store slices, date bounds & server-side Fees page pagination", () => {
    it("exports explicit fee store column projections (zero select('*')) and supports selective slices + date bounds", () => {
      const feeStoreSrc = readSrc("lib/fee-store.ts");
      for (const constName of [
        "FEE_TYPE_COLUMNS",
        "FEE_STRUCTURE_COLUMNS",
        "STUDENT_FEE_COLUMNS",
        "STUDENT_FEE_FUND_REF_COLUMNS",
        "STUDENT_FEE_KPI_COLUMNS",
        "FEE_PAYMENT_COLUMNS",
        "FEE_PAYMENT_ALLOCATION_COLUMNS",
        "FEE_AUDIT_LOG_COLUMNS",
        "FEE_WAIVER_COLUMNS",
        "LEGACY_FEE_COLUMNS",
      ]) {
        expect(feeStoreSrc, `Missing projection constant ${constName}`).toContain(`export const ${constName}`);
      }
      expect(feeStoreSrc).toContain("includeReferencedBillFunds");
      expect(feeStoreSrc).toContain('q.gte("payment_date", options.since)');
      expect(feeStoreSrc).toContain('q.lte("payment_date", options.through)');
      expect(feeStoreSrc).toContain('q.gt("due_amount", 0)');
      expect(feeStoreSrc).toContain("export async function readStudentFeeExistenceCheck");
    });

    it("wires server-side getFeesPage + FeesFilterBar + pagination into fees & receipts pages", () => {
      const accountingSrc = readSrc("app/actions/accounting.ts");
      expect(accountingSrc).toContain("export async function getFeesPage");
      expect(accountingSrc).toContain(".range(from, to)");
      expect(accountingSrc).toContain('{ count: "exact" }');
      expect(accountingSrc).toContain('writeGuard("financeRead")');

      const feesPageSrc = readSrc("app/dashboard/accounting/fees/page.tsx");
      expect(feesPageSrc).toContain("getFeesPage");
      expect(feesPageSrc).toContain("FeesFilterBar");
      expect(feesPageSrc).toContain("পূর্ববর্তী");
      expect(feesPageSrc).toContain("পরবর্তী");

      const receiptsPageSrc = readSrc("app/dashboard/accounting/receipts/page.tsx");
      expect(receiptsPageSrc).toContain("getFeesPage");
      expect(receiptsPageSrc).toContain("FeesFilterBar");
    });
  });

  // =========================================================================
  // 5. Students List: Lite Select + Pagination
  // =========================================================================
  describe("5. Students list lite select & pagination", () => {
    it("uses narrow STUDENT_LIST_SELECT (no *, classes(*)) on /dashboard/students and paginates Table & Card views", () => {
      const studentsActionSrc = readSrc("app/actions/students.ts");
      expect(studentsActionSrc).toContain("const STUDENT_LIST_SELECT =");
      expect(studentsActionSrc).toContain("listProjection?: boolean");
      expect(studentsActionSrc).toContain("export async function getStudentsPage");
      expect(studentsActionSrc).toContain("trimStudentListRecord");

      const studentsPageSrc = readSrc("app/dashboard/students/page.tsx");
      expect(studentsPageSrc).toContain("getStudents({ listProjection: true })");
      expect(studentsPageSrc).not.toContain("getStudents()");

      const clientSrc = readSrc("app/dashboard/students/StudentsListClient.tsx");
      expect(clientSrc).toContain("paginatedStudents.map");
      expect(clientSrc).toContain("setCurrentPage");
      expect(clientSrc).toContain("setPageSize");
      expect(clientSrc).toContain("প্রতি পৃষ্ঠায়:");
    });
  });

  // =========================================================================
  // 6. Attendance Report Aggregate & Early Warning Date Windows
  // =========================================================================
  describe("6. Attendance report DB aggregate & early warning date windows", () => {
    it("matches SQL attendance_monthly_summary percentage & counts to JS attendanceStats exactly", () => {
      const dailyRows = [
        { status: "Present" },
        { status: "Present" },
        { status: "Present" },
        { status: "Absent" },
        { status: "Late" },
        { status: "Leave" },
        { status: "UnknownJunk" }, // ignored by both SQL FILTER and JS attendanceStats
      ];
      const jsStats = attendanceStats(dailyRows);

      // SQL formula: COUNT(*) FILTER (WHERE status = '...') and total = IN ('Present','Absent','Late','Leave')
      const present = dailyRows.filter((r) => r.status === "Present").length;
      const absent = dailyRows.filter((r) => r.status === "Absent").length;
      const late = dailyRows.filter((r) => r.status === "Late").length;
      const leave = dailyRows.filter((r) => r.status === "Leave").length;
      const total = present + absent + late + leave;
      const sqlMapped = {
        present,
        absent,
        late,
        leave,
        total,
        percentage: present + absent + late ? Math.round((present * 100) / (present + absent + late)) : null,
      };

      expect(sqlMapped).toEqual(jsStats);
      expect(sqlMapped).toEqual({
        present: 3,
        absent: 1,
        late: 1,
        leave: 1,
        total: 6,
        percentage: 60,
      });

      const attSrc = readSrc("app/actions/attendance.ts");
      expect(attSrc).toContain('rpc("attendance_monthly_summary"');
      expect(attSrc).toContain("select(`status,${personIdColumn}`)");
    });

    it("applies explicit date windows on attendance (60d), kitab_logs (30d), hifz_logs (30d), and recent exams in early warning", () => {
      const ewActionSrc = readSrc("app/actions/early-warning.ts");
      expect(ewActionSrc).toContain('.gte("date", attendanceCutoff60d)');
      expect(ewActionSrc).toContain(".limit(10)");
      expect(ewActionSrc).toContain('{ slices: ["student_fees", "discounts"] }');
      expect(ewActionSrc).not.toContain('"*, classes(id, name)"');

      const ewServiceSrc = readSrc("lib/early-warning-service.ts");
      expect(ewServiceSrc).toContain('.gte("date", attendanceCutoff60d)');
      expect(ewServiceSrc).toContain('.gte("log_date", kitabCutoff30d)');
      expect(ewServiceSrc).toContain('.gte("log_date", hifzCutoff30d)');
      expect(ewServiceSrc).toContain('{ slices: ["student_fees", "discounts"] }');
    });
  });

  // =========================================================================
  // 7. sms_logs, Notifications limits & Additive Fail-Soft SQL Migration
  // =========================================================================
  describe("7. sms_logs/notification query limits & additive SQL migration security contract", () => {
    it("enforces explicit limits and column projections on sms_logs and notification queries", () => {
      const logsPageSrc = readSrc("app/dashboard/communication/logs/page.tsx");
      expect(logsPageSrc).toContain("SMS_LOGS_PAGE_SIZE = 100");
      expect(logsPageSrc).toContain(".limit(SMS_LOGS_PAGE_SIZE)");
      expect(logsPageSrc).not.toContain('.select("*")');

      const smsPageSrc = readSrc("app/dashboard/communication/sms/page.tsx");
      expect(smsPageSrc).toContain(".limit(50)");
      expect(smsPageSrc).not.toContain('.select("*")');

      const mobileSmsSrc = readSrc("app/api/mobile/sms-logs/route.ts");
      expect(mobileSmsSrc).not.toContain('select: "*"');

      const notifSrc = readSrc("app/actions/notifications.ts");
      expect(notifSrc).toContain('.like("action", "PARENT_FEEDBACK%")');
      expect(notifSrc).toContain(".limit(300)");

      const orchSrc = readSrc("app/actions/notification-orchestrator.ts");
      expect(orchSrc).toContain("NOTIFICATION_TEMPLATE_LIST_COLUMNS");
      expect(orchSrc).toContain("NOTIFICATION_QUEUE_LIST_COLUMNS");
      expect(orchSrc).toContain(".limit(200)");
      expect(orchSrc).not.toContain("provider_response");

      const channelsSrc = readSrc("lib/notifications/channels.ts");
      expect(channelsSrc).toContain('.select("token")');
      expect(channelsSrc).toContain(".limit(50)");
    });

    it("ships an additive, idempotent, service_role-only SQL migration file with all 5 RPCs and indexes", () => {
      const sql = readSrc("supabase_followup170_egress_rpc_migration.sql");
      const rpcs = [
        "public.messaging_list_conversations_page",
        "public.messaging_unread_summary",
        "public.attendance_monthly_summary",
        "public.finance_fee_dashboard_summary",
        "public.finance_dashboard_summary",
      ];
      for (const fn of rpcs) {
        expect(sql, `Missing RPC ${fn}`).toContain(`CREATE OR REPLACE FUNCTION ${fn}`);
        expect(sql, `Missing REVOKE for ${fn}`).toContain(`REVOKE ALL ON FUNCTION ${fn}`);
        expect(sql, `Missing GRANT service_role for ${fn}`).toContain(`GRANT EXECUTE ON FUNCTION ${fn}`);
      }
      expect(sql).toContain("SET search_path = ''");
      expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_messages_conv_unread");
      expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_student_fees_madrasa_due_pos");
      expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_fees_madrasa_payment_date");
      expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_sms_logs_madrasa_sent_at");
    });
  });
});
