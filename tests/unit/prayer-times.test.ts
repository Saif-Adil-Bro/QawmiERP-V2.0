import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import {
  BANGLADESH_DISTRICTS,
  calculatePrayerTimesForDate,
  DEFAULT_PRAYER_TIMES_CONFIG,
  getNextPrayerInfo,
  PRAYER_TIMES_CONFIG_KEY,
  PRAYER_TIMES_SETTINGS_NAMESPACE,
  type PrayerSlotKey,
} from "@/lib/prayer-times";

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

describe("FOLLOWUP44 — Prayer-Times Widget (নামাজের সময়)", () => {
  /**
   * Reference source: Islamic Foundation Bangladesh (IFB) permanent Dhaka timetable
   * (University of Islamic Sciences, Karachi — Fajr 18°, Isha 18°, Hanafi Asr shadow=2, UTC+6)
   * for Dhaka (23.8103°N, 90.4125°E) across Winter, Spring Equinox, and Summer Solstice.
   */
  const DHAKA_REFERENCE_CASES: Array<{
    label: string;
    date: string;
    expected: Record<PrayerSlotKey, string>;
  }> = [
    {
      label: "Dhaka — Winter (2026-01-15)",
      date: "2026-01-15",
      expected: {
        fajr: "05:25",
        sunrise: "06:43",
        dhuhr: "12:08",
        asr: "15:57",
        maghrib: "17:33",
        isha: "18:51",
      },
    },
    {
      label: "Dhaka — Spring Equinox (2026-03-21)",
      date: "2026-03-21",
      expected: {
        fajr: "04:46",
        sunrise: "06:03",
        dhuhr: "12:06",
        asr: "16:28",
        maghrib: "18:10",
        isha: "19:26",
      },
    },
    {
      label: "Dhaka — Summer Solstice (2026-06-21)",
      date: "2026-06-21",
      expected: {
        fajr: "03:45",
        sunrise: "05:12",
        dhuhr: "12:00",
        asr: "16:42",
        maghrib: "18:49",
        isha: "20:16",
      },
    },
  ];

  it("1. matches published Dhaka Karachi/Hanafi reference times within ±3 minutes across 3 seasons", () => {
    const slots: PrayerSlotKey[] = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];
    let maxDeviation = 0;

    for (const tc of DHAKA_REFERENCE_CASES) {
      const calc = calculatePrayerTimesForDate({
        date: tc.date,
        config: DEFAULT_PRAYER_TIMES_CONFIG,
      });

      for (const slot of slots) {
        const diff = Math.abs(calc.minutes[slot] - toMinutes(tc.expected[slot]));
        if (diff > maxDeviation) maxDeviation = diff;
        expect(
          diff,
          `${tc.label} ${slot}: got ${calc.times24[slot]}, expected ${tc.expected[slot]} (diff ${diff}m)`,
        ).toBeLessThanOrEqual(3);
      }
    }

    expect(maxDeviation).toBeLessThanOrEqual(3);
  });

  it("2. switching calculation method and Asr school changes Fajr/Asr/Isha as expected", () => {
    const karachiHanafi = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "dhaka", method: "Karachi", asrSchool: "Hanafi" },
    });
    const karachiShafi = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "dhaka", method: "Karachi", asrSchool: "Shafi" },
    });
    const mwlHanafi = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "dhaka", method: "MWL", asrSchool: "Hanafi" },
    });
    const egyptHanafi = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "dhaka", method: "Egypt", asrSchool: "Hanafi" },
    });

    // Shafi'i Asr (factor 1) is significantly earlier than Hanafi Asr (factor 2)
    expect(karachiShafi.minutes.asr).toBeLessThan(karachiHanafi.minutes.asr - 30);

    // MWL Isha (17°) is earlier than Karachi Isha (18°)
    expect(mwlHanafi.minutes.isha).toBeLessThan(karachiHanafi.minutes.isha);

    // Egypt Fajr (19.5°) is earlier than Karachi Fajr (18°)
    expect(egyptHanafi.minutes.fajr).toBeLessThan(karachiHanafi.minutes.fajr);
  });

  it("3. ships all 64 Bangladesh districts and adjusts times accurately by longitude", () => {
    expect(BANGLADESH_DISTRICTS).toHaveLength(64);
    const ids = new Set(BANGLADESH_DISTRICTS.map((d) => d.id));
    expect(ids.size).toBe(64);
    expect(PRAYER_TIMES_SETTINGS_NAMESPACE).toBe("prayer_times");
    expect(PRAYER_TIMES_CONFIG_KEY).toBe("config");

    const dhaka = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "dhaka", method: "Karachi", asrSchool: "Hanafi" },
    });
    const chattogram = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "chattogram", method: "Karachi", asrSchool: "Hanafi" },
    });
    const rajshahi = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: { districtId: "rajshahi", method: "Karachi", asrSchool: "Hanafi" },
    });

    // Chattogram (east) has earlier Dhuhr than Dhaka; Rajshahi (west) has later Dhuhr
    expect(chattogram.minutes.dhuhr).toBeLessThan(dhaka.minutes.dhuhr);
    expect(rajshahi.minutes.dhuhr).toBeGreaterThan(dhaka.minutes.dhuhr);
  });

  it("4. selects the right next waqt & countdown before Fajr, between waqts, and after Isha (tomorrow's Fajr)", () => {
    const today = calculatePrayerTimesForDate({
      date: "2026-03-21",
      config: DEFAULT_PRAYER_TIMES_CONFIG,
    });
    const tomorrow = calculatePrayerTimesForDate({
      date: "2026-03-22",
      config: DEFAULT_PRAYER_TIMES_CONFIG,
    });

    // Before Fajr (04:00 = 240 min)
    const beforeFajr = getNextPrayerInfo(today, tomorrow.minutes.fajr, 240);
    expect(beforeFajr.key).toBe("fajr");
    expect(beforeFajr.isTomorrow).toBe(false);
    expect(beforeFajr.remainingMinutes).toBe(today.minutes.fajr - 240);

    // Between Dhuhr and Asr (13:00 = 780 min)
    const beforeAsr = getNextPrayerInfo(today, tomorrow.minutes.fajr, 780);
    expect(beforeAsr.key).toBe("asr");
    expect(beforeAsr.isTomorrow).toBe(false);
    expect(beforeAsr.remainingMinutes).toBe(today.minutes.asr - 780);

    // After Isha (22:00 = 1320 min) -> wraps to tomorrow's Fajr
    const afterIsha = getNextPrayerInfo(today, tomorrow.minutes.fajr, 1320);
    expect(afterIsha.key).toBe("fajr");
    expect(afterIsha.isTomorrow).toBe(true);
    expect(afterIsha.remainingMinutes).toBe(1440 - 1320 + tomorrow.minutes.fajr);
  });

  it("5. FOLLOWUP45 guard: BuiltinExtraWidgets.tsx uses calculated prayer times and has no hardcoded time literals", () => {
    const widgetPath = resolve(process.cwd(), "components/widgets/BuiltinExtraWidgets.tsx");
    const src = readFileSync(widgetPath, "utf8");

    // Must wire into the real solar-position calculator
    expect(src).toContain("@/lib/prayer-times");
    expect(src).toContain("calculatePrayerTimesForDate");

    // Must not contain hardcoded Bengali or ASCII AM/PM prayer-time literals
    expect(src).not.toMatch(/[০-৯0-9]{1,2}:[০-৯0-9]{2}\s*(AM|PM)/i);
    for (const staleLiteral of ["০৪:৫৫", "১২:০০", "০৩:৪৫", "০৫:১৫", "০৬:৪৫"]) {
      expect(src).not.toContain(staleLiteral);
    }
  });
});
