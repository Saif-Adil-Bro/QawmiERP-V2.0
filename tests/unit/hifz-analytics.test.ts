import { describe, it, expect } from "vitest";
import { buildHifzLogNotes, emptyProfile, type HifzBundle } from "@/lib/hifz-utils";
import {
  computeClassHifzOverview,
  computeStudentHifzAnalytics,
  STALLED_THRESHOLD_DAYS,
} from "@/lib/hifz-analytics";

function makeSabqiLog(params: {
  studentId: string;
  date: string;
  sabakPara?: number | null;
  pageFrom?: number | null;
  pageTo?: number | null;
  sabokiPara?: number | null;
  amukhtaPara?: number | null;
  sabakMistakes?: number;
  satMistakes?: number;
  amukhtaMistakes?: number;
}) {
  return {
    id: `log-${params.studentId}-${params.date}-${params.sabakPara ?? 0}`,
    student_id: params.studentId,
    log_date: params.date,
    sabak_para: params.sabakPara ?? null,
    sabak_page: params.pageTo ?? null,
    saboki_para: params.sabokiPara ?? null,
    amukhta_para: params.amukhtaPara ?? null,
    notes: buildHifzLogNotes({
      meta: {
        hifz_version: 1,
        student_category: "sabqi",
        sabak_page_from: params.pageFrom ?? null,
        sabak_page_to: params.pageTo ?? null,
        sabak_mistakes: params.sabakMistakes ?? 0,
        sat_sabak_mistakes: params.satMistakes ?? 0,
        amukhta_mistakes: params.amukhtaMistakes ?? 0,
      },
    }),
  };
}

describe("Hifz Analytics — 30-Juz Heatmap, Projected Khatm & Pacing (FOLLOWUP16)", () => {
  it("classifies all 5 Juz states strictly from khata logs and weekly sabinas", () => {
    const today = "2026-12-01";
    const profile = {
      ...emptyProfile("st-1", "m-1"),
      previously_memorized_paras: [1], // Para 1 pre-memorised -> memorised
    };

    const logs = [
      // Para 2 finished 20 days ago, revised 5 days ago -> in_revision
      makeSabqiLog({
        studentId: "st-1",
        date: "2026-11-11",
        sabakPara: 2,
        pageFrom: 1,
        pageTo: 20,
      }),
      makeSabqiLog({
        studentId: "st-1",
        date: "2026-11-26",
        sabokiPara: 2,
        satMistakes: 1,
      }),
      // Para 3 finished 45 days ago, never revised since -> weak (overdue > 30 days)
      makeSabqiLog({
        studentId: "st-1",
        date: "2026-10-15",
        sabakPara: 3,
        pageFrom: 1,
        pageTo: 20,
      }),
      // Para 4 currently in progress (page 10 of 20), 0 mistakes -> in_progress
      makeSabqiLog({
        studentId: "st-1",
        date: "2026-11-30",
        sabakPara: 4,
        pageFrom: 8,
        pageTo: 10,
      }),
      // Para 5 in progress with >= 3 recent errors -> weak
      makeSabqiLog({
        studentId: "st-1",
        date: "2026-11-29",
        sabakPara: 5,
        pageFrom: 1,
        pageTo: 3,
        sabakMistakes: 4,
      }),
      // Another student's log must be completely ignored (isolation)
      makeSabqiLog({
        studentId: "st-OTHER",
        date: "2026-12-01",
        sabakPara: 10,
        pageFrom: 1,
        pageTo: 20,
      }),
    ];

    const res = computeStudentHifzAnalytics({
      studentId: "st-1",
      profile,
      logs,
      today,
    });

    expect(res.juzCells).toHaveLength(30);
    expect(res.juzCells[0].state).toBe("memorised"); // Para 1
    expect(res.juzCells[1].state).toBe("in_revision"); // Para 2
    expect(res.juzCells[1].lastRevisionDate).toBe("2026-11-26");
    expect(res.juzCells[1].errorCount).toBe(1);

    expect(res.juzCells[2].state).toBe("weak"); // Para 3 (overdue revision)
    expect(res.juzCells[2].weakReason).toBeTruthy();

    expect(res.juzCells[3].state).toBe("in_progress"); // Para 4
    expect(res.juzCells[3].pagesDone).toBe(10);
    expect(res.juzCells[3].lastSabaqDate).toBe("2026-11-30");

    expect(res.juzCells[4].state).toBe("weak"); // Para 5 (4 errors)
    expect(res.juzCells[4].errorCount).toBe(4);

    // Para 10 was only on st-OTHER -> must remain not_started for st-1
    expect(res.juzCells[9].state).toBe("not_started");
    expect(res.juzCells[9].pagesDone).toBe(0);
    expect(res.isStalled).toBe(false);
  });

  it("never invents a projected date from no data or a single good day", () => {
    const today = "2026-12-01";
    const profile = emptyProfile("st-empty", "m-1");

    // 0 logs
    const emptyRes = computeStudentHifzAnalytics({
      studentId: "st-empty",
      profile,
      logs: [],
      today,
    });
    expect(emptyRes.projection.hasEnoughData).toBe(false);
    expect(emptyRes.projection.projectedDate).toBeNull();
    expect(emptyRes.isStalled).toBe(true);

    // Single good day (5 pages on 1 day) — must NOT project a date
    const singleDayRes = computeStudentHifzAnalytics({
      studentId: "st-empty",
      profile,
      logs: [
        makeSabqiLog({
          studentId: "st-empty",
          date: "2026-12-01",
          sabakPara: 1,
          pageFrom: 1,
          pageTo: 5,
        }),
      ],
      today,
    });
    expect(singleDayRes.projection.hasEnoughData).toBe(false);
    expect(singleDayRes.projection.projectedDate).toBeNull();
    expect(singleDayRes.isStalled).toBe(false);
  });

  it("computes hand-verifiable projected khatm date from trailing pace", () => {
    const today = "2026-12-01";
    const profile = emptyProfile("st-pace", "m-1");

    // History started 10 days ago (2026-11-22..2026-12-01 = 10 days inclusive).
    // Logged 20 pages across 5 days -> pace = 20 / 10 = 2.0 pages/day.
    // Para 1 has 21 pages; student reached page 20 -> 20 pages done, 590 remaining.
    // Projected days remaining = ceil(590 / 2.0) = 295 days from 2026-12-01 = 2027-09-22.
    const logs = [
      makeSabqiLog({ studentId: "st-pace", date: "2026-11-22", sabakPara: 1, pageFrom: 1, pageTo: 4 }),
      makeSabqiLog({ studentId: "st-pace", date: "2026-11-24", sabakPara: 1, pageFrom: 5, pageTo: 8 }),
      makeSabqiLog({ studentId: "st-pace", date: "2026-11-26", sabakPara: 1, pageFrom: 9, pageTo: 12 }),
      makeSabqiLog({ studentId: "st-pace", date: "2026-11-28", sabakPara: 1, pageFrom: 13, pageTo: 16 }),
      makeSabqiLog({ studentId: "st-pace", date: "2026-12-01", sabakPara: 1, pageFrom: 17, pageTo: 20 }),
    ];

    const res = computeStudentHifzAnalytics({
      studentId: "st-pace",
      profile,
      logs,
      today,
    });

    expect(res.projection.hasEnoughData).toBe(true);
    expect(res.projection.pagesDone).toBe(20);
    expect(res.projection.pagesRemaining).toBe(590);
    expect(res.projection.spanDays).toBe(10);
    expect(res.projection.trailingPages).toBe(20);
    expect(res.projection.pacePagesPerDay).toBe(2);
    expect(res.projection.projectedDaysRemaining).toBe(295);
    expect(res.projection.projectedDate).toBe("2027-09-22");
  });

  it("computes monthly pacing trend (up / down / steady) from this month vs last month logs", () => {
    const today = "2026-12-10"; // 10 days elapsed in Dec; Nov has 30 days
    const profile = emptyProfile("st-trend", "m-1");

    // Last month (Nov): 30 pages / 30 days = 1.0 pages/day
    // This month (Dec 1..10): 20 pages / 10 days = 2.0 pages/day -> +100% ("up")
    const logsUp = [
      makeSabqiLog({ studentId: "st-trend", date: "2026-11-05", sabakPara: 1, pageFrom: 1, pageTo: 15 }),
      makeSabqiLog({ studentId: "st-trend", date: "2026-11-15", sabakPara: 2, pageFrom: 1, pageTo: 15 }),
      makeSabqiLog({ studentId: "st-trend", date: "2026-12-02", sabakPara: 3, pageFrom: 1, pageTo: 10 }),
      makeSabqiLog({ studentId: "st-trend", date: "2026-12-06", sabakPara: 3, pageFrom: 11, pageTo: 20 }),
    ];
    const resUp = computeStudentHifzAnalytics({
      studentId: "st-trend",
      profile,
      logs: logsUp,
      today,
    });
    expect(resUp.projection.trend).toBe("up");
    expect(resUp.projection.trendDeltaPct).toBe(100);

    // Down case: Nov 30 pages (1.0/day), Dec 3 pages (0.3/day) -> -70% ("down")
    const logsDown = [
      makeSabqiLog({ studentId: "st-trend", date: "2026-11-05", sabakPara: 1, pageFrom: 1, pageTo: 15 }),
      makeSabqiLog({ studentId: "st-trend", date: "2026-11-15", sabakPara: 2, pageFrom: 1, pageTo: 15 }),
      makeSabqiLog({ studentId: "st-trend", date: "2026-12-02", sabakPara: 3, pageFrom: 1, pageTo: 3 }),
    ];
    const resDown = computeStudentHifzAnalytics({
      studentId: "st-trend",
      profile,
      logs: logsDown,
      today,
    });
    expect(resDown.projection.trend).toBe("down");
  });

  it("detects stalled students (> 7 days without sabaq) in class overview", () => {
    const today = "2026-12-10";
    const bundle: HifzBundle = {
      hifz_profiles: [emptyProfile("s-active", "m-1"), emptyProfile("s-stalled", "m-1")],
      hifz_logs: [
        makeSabqiLog({ studentId: "s-active", date: "2026-12-08", sabakPara: 1, pageFrom: 1, pageTo: 2 }),
        makeSabqiLog({ studentId: "s-stalled", date: "2026-12-01", sabakPara: 1, pageFrom: 1, pageTo: 2 }),
      ],
      hifz_weekly_sabina: [],
      hifz_special_sabina: [],
    };

    const rows = computeClassHifzOverview({
      students: [
        { id: "s-active", first_name: "Abdullah", roll_number: "1" },
        { id: "s-stalled", first_name: "Abdur", last_name: "Rahman", roll_number: "2" },
      ],
      bundle,
      today,
    });

    const active = rows.find((r) => r.studentId === "s-active");
    const stalled = rows.find((r) => r.studentId === "s-stalled");
    expect(active?.isStalled).toBe(false);
    expect(active?.daysSinceLastSabaq).toBe(2);
    expect(stalled?.isStalled).toBe(true);
    expect(stalled?.daysSinceLastSabaq).toBeGreaterThanOrEqual(STALLED_THRESHOLD_DAYS);
  });
});
