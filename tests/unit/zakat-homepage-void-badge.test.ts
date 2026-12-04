import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DonationItem } from "@/lib/fund-utils";

const mockDonations: DonationItem[] = [
  {
    id: "don-void-status",
    amount: 5000,
    donation_type: "Zakat",
    fund_name: "যাকাত ফান্ড",
    donation_date: "2026-04-10",
    receipt_no: "ZR-2026-0005",
    status: "VOID",
    cancellation_reason: "ডুপ্লিকেট এন্ট্রি",
    donors: { name: "হাজী করিম" },
  },
  {
    id: "don-void-notes",
    amount: 1200,
    donation_type: "Lillah",
    fund_name: "লিল্লাহ ফান্ড",
    donation_date: "2026-04-09",
    receipt_no: "ZR-2026-0006",
    notes: "নগদ [VOID: ভুল অংক]",
    donors: { name: "আব্দুর রহমান" },
  },
  {
    id: "don-valid",
    amount: 26305,
    donation_type: "General",
    fund_name: "সাধারণ ফান্ড",
    donation_date: "2026-04-08",
    receipt_no: "ZR-2026-0007",
    status: "COMPLETED",
    donors: { name: "মুহাম্মদ সালমান" },
  },
];

vi.mock("@/app/actions/zakat", () => ({
  getFunds: vi.fn(async () => [
    { id: "fund-general", name: "সাধারণ ফান্ড", code: "GEN", category: "General" },
  ]),
  getDonors: vi.fn(async () => []),
  getDonations: vi.fn(async () => mockDonations),
  getZakatReportStats: vi.fn(async () => ({
    grandTotal: 26305,
    totalDonationsCount: 1,
    totalDonorsCount: 1,
    thisMonthTotal: 26305,
    fundBreakdown: [],
  })),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement("a", { href, ...rest }, children),
}));

vi.mock("@/components/zakat/ZakatNav", () => ({
  default: () => React.createElement("nav", { "data-testid": "zakat-nav" }),
}));

import ZakatDashboardPage from "@/app/dashboard/zakat/page";

describe("FOLLOWUP75 — Zakat homepage recent-receipts void badge", () => {
  it("renders বাতিল badge, muted/struck amount, and cancellation reason for VOID rows (by status and [VOID: notes) while keeping valid rows unchanged", async () => {
    const element = await ZakatDashboardPage();
    const html = renderToStaticMarkup(element);

    // Extract the three rendered donation row chunks using their receipt links as anchors
    const statusVoidIdx = html.indexOf("ZR-2026-0005");
    const notesVoidIdx = html.indexOf("ZR-2026-0006");
    const validIdx = html.indexOf("ZR-2026-0007");
    expect(statusVoidIdx).toBeGreaterThan(-1);
    expect(notesVoidIdx).toBeGreaterThan(statusVoidIdx);
    expect(validIdx).toBeGreaterThan(notesVoidIdx);

    const statusVoidRow = html.slice(statusVoidIdx - 700, notesVoidIdx);
    const notesVoidRow = html.slice(notesVoidIdx - 700, validIdx);
    const validRow = html.slice(validIdx - 700);

    // 1. VOID by status === "VOID"
    expect(statusVoidRow).toContain("বাতিল");
    expect(statusVoidRow).toContain("bg-rose-50 text-rose-700 border border-rose-200");
    expect(statusVoidRow).toContain("line-through text-slate-400 opacity-60 font-semibold");
    expect(statusVoidRow).toContain("বাতিলের কারণ: ডুপ্লিকেট এন্ট্রি");
    expect(statusVoidRow).toContain("/dashboard/zakat/collection/don-void-status/receipt");

    // 2. VOID by notes containing "[VOID:"
    expect(notesVoidRow).toContain("বাতিল");
    expect(notesVoidRow).toContain("bg-rose-50 text-rose-700 border border-rose-200");
    expect(notesVoidRow).toContain("line-through text-slate-400 opacity-60 font-semibold");
    expect(notesVoidRow).toContain("/dashboard/zakat/collection/don-void-notes/receipt");

    // 3. Valid donation renders unchanged (bold emerald amount, no বাতিল badge)
    expect(validRow).not.toContain("বাতিল");
    expect(validRow).toContain("font-black text-emerald-800");
    expect(validRow).toContain("/dashboard/zakat/collection/don-valid/receipt");
  });
});
