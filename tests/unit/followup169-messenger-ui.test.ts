import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  formatConversationListTimeBn,
  formatDateSeparatorBn,
  getAvatarInitial,
  getConversationCounterpartyLabel,
  groupMessagesForThread,
  mergeServerAndOptimisticMessages,
  type DisplayMessage,
} from "@/components/messaging/messaging-ui-helpers";
import type { ConversationSummary, MessageView } from "@/lib/messaging/types";

function makeMsg(overrides: Partial<DisplayMessage> = {}): DisplayMessage {
  return {
    id: overrides.id || "m-1",
    conversation_id: "c-1",
    madrasa_id: "mad-1",
    sender_id: overrides.sender_id || "u-1",
    sender_name: overrides.sender_name || "মাওলানা করিম",
    sender_role: "teacher",
    client_message_id: overrides.client_message_id ?? null,
    body: overrides.body || "আসসালামু আলাইকুম",
    attachment_url: null,
    edited_at: null,
    deleted_at: null,
    created_at: overrides.created_at || "2026-12-26T04:00:00.000Z",
    optimisticStatus: overrides.optimisticStatus,
    optimisticError: overrides.optimisticError,
  };
}

describe("FOLLOWUP169 (Batch 25C) — Messenger UI helpers & full-page wiring", () => {
  it("extracts Bengali and Latin avatar initials safely", () => {
    expect(getAvatarInitial("আব্দুল্লাহ")).toBe("আ");
    expect(getAvatarInitial("  Saif ")).toBe("S");
    expect(getAvatarInitial("")).toBe("?");
    expect(getAvatarInitial(null)).toBe("?");
  });

  it("formats date separators as আজ, গতকাল, or Bengali full date in Asia/Dhaka", () => {
    const now = new Date("2026-12-26T08:00:00.000Z"); // 14:00 Dhaka on Dec 26
    expect(formatDateSeparatorBn("2026-12-26T02:00:00.000Z", now)).toBe("আজ");
    expect(formatDateSeparatorBn("2026-12-25T10:00:00.000Z", now)).toBe("গতকাল");
    const older = formatDateSeparatorBn("2026-12-20T10:00:00.000Z", now);
    expect(older).not.toBe("আজ");
    expect(older).not.toBe("গতকাল");
    expect(older.length).toBeGreaterThan(4);
  });

  it("formats today's conversation time as hour:minute and earlier days as date", () => {
    const now = new Date("2026-12-26T08:00:00.000Z");
    const todayStr = formatConversationListTimeBn("2026-12-26T05:30:00.000Z", now);
    const earlierStr = formatConversationListTimeBn("2026-12-24T05:30:00.000Z", now);
    expect(todayStr).toMatch(/[:ঃ]/);
    expect(earlierStr).not.toMatch(/[:ঃ]/);
  });

  it("groups consecutive messages from the same sender within 5 minutes and splits on sender/day change", () => {
    const now = new Date("2026-12-26T10:00:00.000Z");
    const msgs: DisplayMessage[] = [
      makeMsg({ id: "1", sender_id: "u-a", created_at: "2026-12-25T10:00:00.000Z" }),
      makeMsg({ id: "2", sender_id: "u-a", created_at: "2026-12-26T04:00:00.000Z" }),
      makeMsg({ id: "3", sender_id: "u-a", created_at: "2026-12-26T04:02:00.000Z" }),
      makeMsg({ id: "4", sender_id: "u-a", created_at: "2026-12-26T04:04:00.000Z" }),
      makeMsg({ id: "5", sender_id: "u-b", created_at: "2026-12-26T04:04:30.000Z" }),
    ];

    const grouped = groupMessagesForThread(msgs, now);
    expect(grouped).toHaveLength(5);

    // Day 1 (গতকাল)
    expect(grouped[0].showDateSeparator).toBe(true);
    expect(grouped[0].dateSeparatorLabel).toBe("গতকাল");
    expect(grouped[0].isFirstInGroup).toBe(true);
    expect(grouped[0].isLastInGroup).toBe(true);

    // Day 2 (আজ) - 3 consecutive messages from u-a
    expect(grouped[1].showDateSeparator).toBe(true);
    expect(grouped[1].dateSeparatorLabel).toBe("আজ");
    expect(grouped[1].isFirstInGroup).toBe(true);
    expect(grouped[1].isLastInGroup).toBe(false);

    expect(grouped[2].showDateSeparator).toBe(false);
    expect(grouped[2].isFirstInGroup).toBe(false);
    expect(grouped[2].isLastInGroup).toBe(false);

    expect(grouped[3].showDateSeparator).toBe(false);
    expect(grouped[3].isFirstInGroup).toBe(false);
    expect(grouped[3].isLastInGroup).toBe(true);

    // Different sender u-b starts a fresh group on same day
    expect(grouped[4].showDateSeparator).toBe(false);
    expect(grouped[4].isFirstInGroup).toBe(true);
    expect(grouped[4].isLastInGroup).toBe(true);
  });

  it("merges server and optimistic messages, deduplicating confirmed client_message_id while keeping failed messages", () => {
    const server: MessageView[] = [
      makeMsg({ id: "srv-1", client_message_id: "cid-1", body: "Confirmed" }),
    ];
    const optimistic: DisplayMessage[] = [
      makeMsg({
        id: "optimistic:cid-1",
        client_message_id: "cid-1",
        body: "Confirmed",
        optimisticStatus: "sending",
      }),
      makeMsg({
        id: "optimistic:cid-2",
        client_message_id: "cid-2",
        body: "Failed msg",
        optimisticStatus: "failed",
        optimisticError: "নেটওয়ার্ক সমস্যা",
      }),
    ];

    const merged = mergeServerAndOptimisticMessages(server, optimistic);
    expect(merged).toHaveLength(2);
    expect(merged[0].id).toBe("srv-1");
    expect(merged[1].id).toBe("optimistic:cid-2");
    expect(merged[1].optimisticStatus).toBe("failed");
  });

  it("derives counterparty display label from participants with Bengali role fallback", () => {
    const conv: ConversationSummary = {
      id: "c-1",
      madrasa_id: "m-1",
      student_id: "s-1",
      student_name: "আব্দুল্লাহ",
      student_roll: "12",
      class_id: "cl-1",
      class_name: "হিফজ",
      type: "GUARDIAN_TEACHER",
      teacher_user_id: "u-t",
      subject: null,
      last_message_id: null,
      last_message_at: null,
      last_message_preview: null,
      unread_count: 0,
      participants: [
        {
          user_id: "u-g",
          role: "guardian",
          name: "মোঃ করিম",
          last_read_message_id: null,
          last_read_at: null,
          muted_at: null,
        },
        {
          user_id: "u-t",
          role: "teacher",
          name: "মাওলানা রহিম",
          last_read_message_id: null,
          last_read_at: null,
          muted_at: null,
        },
      ],
      created_at: "2026-12-26T00:00:00.000Z",
      updated_at: "2026-12-26T00:00:00.000Z",
    };

    expect(getConversationCounterpartyLabel(conv, "u-g")).toBe("মাওলানা রহিম (উস্তাদ)");
    expect(getConversationCounterpartyLabel(conv, "u-t")).toBe("মোঃ করিম (অভিভাবক)");
  });

  it("keeps full-page 100dvh container and ModuleIntro on /dashboard/communication/messages", () => {
    const pageSrc = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/communication/messages/page.tsx"),
      "utf8",
    );
    expect(pageSrc).toContain("100dvh");
    expect(pageSrc).toContain("<ModuleIntro");
    expect(pageSrc).toContain("<MessagingHubClient");
  });

  it("reserves fixed bottom-nav space on mobile so the composer is not covered", () => {
    const pageSrc = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/communication/messages/page.tsx"),
      "utf8",
    );
    const hubSrc = fs.readFileSync(
      path.join(process.cwd(), "components/messaging/MessagingHubClient.tsx"),
      "utf8",
    );
    // Dashboard page height subtracts header + bottom nav on mobile only.
    expect(pageSrc).toContain(
      "h-[calc(100dvh-4rem-3.75rem-env(safe-area-inset-bottom,0px))]",
    );
    expect(pageSrc).toContain("lg:h-[calc(100dvh-4rem)]");
    // Portal root height subtracts bottom nav below md only.
    expect(hubSrc).toContain(
      "h-[calc(100dvh-4.5rem-3.75rem-env(safe-area-inset-bottom,0px))]",
    );
    expect(hubSrc).toContain("md:h-[calc(100dvh-4.5rem)]");
    // Mobile thread overlay stops above the bottom menu.
    expect(hubSrc).toContain(
      "bottom-[calc(3.75rem+env(safe-area-inset-bottom,0px))]",
    );
    expect(hubSrc).not.toContain("fixed inset-0 z-40 flex h-dvh");
  });
});
