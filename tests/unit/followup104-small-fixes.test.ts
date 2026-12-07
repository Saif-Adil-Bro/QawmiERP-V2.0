import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement("a", { href: typeof href === "string" ? href : "", ...rest }, children),
}));

vi.mock("motion/react", () => ({
  motion: new Proxy(
    {},
    {
      get: (_target, prop: string) =>
        ({ children, initial, animate, transition, ...rest }: any) =>
          React.createElement(prop, rest, children),
    }
  ),
}));

vi.mock("recharts", () => {
  const Stub = ({ children }: any) => React.createElement("div", null, children);
  return {
    BarChart: Stub,
    Bar: Stub,
    AreaChart: Stub,
    Area: Stub,
    XAxis: Stub,
    YAxis: Stub,
    CartesianGrid: Stub,
    Tooltip: Stub,
    Legend: Stub,
    ResponsiveContainer: Stub,
    PieChart: Stub,
    Pie: Stub,
    Cell: Stub,
  };
});

vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    set: vi.fn(async () => {}),
    get: vi.fn(async () => ({ value: null })),
    remove: vi.fn(async () => {}),
  },
}));

import {
  clampColorChannel,
  hexToRgb,
  hsvToRgb,
  rgbToHex,
  rgbToHsv,
} from "@/components/settings/WebsitePageEditor";
import { sanitizePublicPageHtml } from "@/lib/public-website-sanitizer";
import {
  computeEffectiveBlockedModules,
  getDashboardWidgetAccess,
} from "@/lib/module-access";
import { ModuleAccessProvider } from "@/components/permissions/ModuleAccessContext";
import PremiumDashboardClient from "@/app/dashboard/components/PremiumDashboardClient";
import ReportingCharts from "@/app/dashboard/components/ReportingCharts";
import { clearOfflineAuthSession } from "@/lib/offline-auth";

const REPO_ROOT = process.cwd();
function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

describe("FOLLOWUP104 Part A — CMS Visual Editor Colour Picker", () => {
  it("converts HSV <-> RGB <-> Hex accurately and clamps out-of-range channels", () => {
    expect(clampColorChannel(-10, 0, 255)).toBe(0);
    expect(clampColorChannel(999, 0, 255)).toBe(255);
    expect(clampColorChannel(Number.NaN, 0, 100)).toBe(0);

    // Primary red, emerald green, blue, white, black
    expect(hsvToRgb(0, 100, 100)).toEqual({ r: 255, g: 0, b: 0 });
    expect(hsvToRgb(120, 100, 100)).toEqual({ r: 0, g: 255, b: 0 });
    expect(hsvToRgb(240, 100, 100)).toEqual({ r: 0, g: 0, b: 255 });
    expect(hsvToRgb(0, 0, 100)).toEqual({ r: 255, g: 255, b: 255 });
    expect(hsvToRgb(0, 0, 0)).toEqual({ r: 0, g: 0, b: 0 });

    // Round-trip a custom emerald-teal shade
    const rgb = hexToRgb("#047857");
    expect(rgb).toEqual({ r: 4, g: 120, b: 87 });
    const hsv = rgbToHsv(rgb!.r, rgb!.g, rgb!.b);
    const back = hsvToRgb(hsv.h, hsv.s, hsv.v);
    expect(Math.abs(back.r - rgb!.r)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.g - rgb!.g)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.b - rgb!.b)).toBeLessThanOrEqual(1);

    // Shorthand hex & invalid input
    expect(hexToRgb("#f0a")).toEqual({ r: 255, g: 0, b: 170 });
    expect(hexToRgb("invalid")).toBeNull();
    expect(rgbToHex(225, 29, 72)).toBe("#e11d48");
  });

  it("preserves pointer-picked text and highlight colors through public page sanitizer", () => {
    const html =
      '<p><span style="color: #e11d48; background-color: rgb(254, 240, 138);">গুরুত্বপূর্ণ ঘোষণা</span></p>';
    const sanitized = sanitizePublicPageHtml(html);
    expect(sanitized.html).toContain("color: #e11d48");
    expect(sanitized.html).toContain("background-color: rgb(254, 240, 138)");
    expect(sanitized.html).toContain("গুরুত্বপূর্ণ ঘোষণা");
  });

  it("uses pointer-safe in-DOM colour popover instead of focus-stealing native color inputs", () => {
    const src = readRepoFile("components/settings/WebsitePageEditor.tsx");
    expect(src).not.toContain('type="color"');
    expect(src).toContain('data-testid="color-picker-sv"');
    expect(src).toContain('data-testid="color-picker-hue"');
    expect(src).toContain('data-testid="color-picker-r"');
    expect(src).toContain('data-testid="color-picker-g"');
    expect(src).toContain('data-testid="color-picker-b"');
    expect(src).toContain('data-testid="color-picker-hex"');
    expect(src).toContain("popoverRef.current?.contains(target)");
    expect(src).toContain("setPointerCapture");
    expect(src).toContain("restoreSavedEditorSelection");
    expect(src).not.toContain("rounded-xl border border-slate-300 bg-white overflow-hidden");
  });
});

describe("FOLLOWUP104 Part B — Dashboard Summary Widgets Respect Module Blocks", () => {
  it("keeps every dashboard summary widget enabled when no module is blocked", () => {
    const access = getDashboardWidgetAccess([]);
    expect(Object.values(access).every((v) => v === true)).toBe(true);
    expect(getDashboardWidgetAccess(null)).toEqual(access);
  });

  it("hides exactly the widgets belonging to blocked modules using lib/module-access effective rules", () => {
    const hifzBlocked = getDashboardWidgetAccess(["hifz"]);
    expect(hifzBlocked.hifzWidget).toBe(false);
    expect(hifzBlocked.studentsCard).toBe(true);
    expect(hifzBlocked.financeSummary).toBe(true);
    expect(hifzBlocked.sickStudentsWidget).toBe(true);

    const financeBlocked = getDashboardWidgetAccess(["finance"]);
    expect(financeBlocked.financeSummary).toBe(false);
    expect(financeBlocked.financeChart).toBe(false);
    expect(financeBlocked.anomaliesWidget).toBe(false);
    expect(financeBlocked.studentsCard).toBe(true);
    expect(financeBlocked.attendanceCard).toBe(true);
    expect(financeBlocked.hifzWidget).toBe(true);

    const healthBlocked = getDashboardWidgetAccess(["student_health"]);
    expect(healthBlocked.sickStudentsWidget).toBe(false);
    expect(healthBlocked.studentsCard).toBe(true);

    const analyticsBlocked = getDashboardWidgetAccess(["analytics_bi"]);
    expect(analyticsBlocked.earlyWarningWidget).toBe(false);
    expect(analyticsBlocked.executiveBiLink).toBe(false);
    expect(analyticsBlocked.approvalsLink).toBe(true);

    const studentsBlocked = getDashboardWidgetAccess(["students"]);
    expect(studentsBlocked.studentsCard).toBe(false);
    expect(studentsBlocked.earlyWarningWidget).toBe(false);
    expect(studentsBlocked.staffCard).toBe(true);
    expect(studentsBlocked.classesCard).toBe(true);

    // Parent /dashboard/settings cascade via settings_general
    const settingsBlocked = getDashboardWidgetAccess(["settings_general"]);
    expect(settingsBlocked.schedulerAlert).toBe(false);
    expect(settingsBlocked.backupAlert).toBe(false);
    expect(settingsBlocked.widgetsManagerLink).toBe(false);
    expect(settingsBlocked.financeSummary).toBe(true);

    // Platform + user union works seamlessly
    const union = computeEffectiveBlockedModules(["hifz"], ["finance", "security_audit"]);
    const unionAccess = getDashboardWidgetAccess(union);
    expect(unionAccess.hifzWidget).toBe(false);
    expect(unionAccess.financeSummary).toBe(false);
    expect(unionAccess.approvalsLink).toBe(false);
    expect(unionAccess.studentsCard).toBe(true);
  });

  it("renders baseline stats byte-identically for unblocked users and hides blocked widgets on render", () => {
    const baseProps = {
      profile: {
        full_name: "মুহতামিম সাহেব",
        role: "super_admin",
        madrasa_name: "টেস্ট মাদরাসা",
      },
      stats: {
        studentsCount: 12,
        teachersCount: 5,
        classesCount: 4,
        todayPresent: 10,
        todayAbsent: 2,
        todayIncome: 0,
        todayExpense: 0,
        totalIncome: 29305,
        fundBalance: 7305,
        totalExpense: 23500,
        expensesSum: 15000,
        bazarSum: 8500,
      },
      showFinance: true,
      hifzSummaryNode: React.createElement("div", { "data-testid": "hifz-widget" }, "হিফজ সারসংক্ষেপ"),
      sickStudentsNode: React.createElement("div", { "data-testid": "sick-widget" }, "অসুস্থ শিক্ষার্থী"),
      earlyWarningNode: React.createElement("div", { "data-testid": "ew-widget" }, "আর্লি ওয়ার্নিং"),
      anomalyBannerNode: React.createElement("div", { "data-testid": "anomaly-widget" }, "আর্থিক অসঙ্গতি"),
      chartsNode: React.createElement(ReportingCharts, {
        incomeExpenseData: [{ month: "2026-12", income: 29305, expense: 23500 }],
        attendanceData: [{ name: "উপস্থিত", value: 10 }],
        todayAttendanceData: [{ name: "উপস্থিত", value: 10 }],
        examPassRateData: [{ exam: "সাময়িক", passRate: 90 }],
      }),
    };

    // Unblocked user sees full baseline numbers & all widgets
    const unblockedHtml = renderToStaticMarkup(
      React.createElement(ModuleAccessProvider, {
        blockedModules: [],
        children: React.createElement(PremiumDashboardClient, baseProps),
      })
    );
    expect(unblockedHtml).toContain("১২");
    expect(unblockedHtml).toContain("২৯,৩০৫");
    expect(unblockedHtml).toContain("২৩,৫০০");
    expect(unblockedHtml).toContain("৭,৩০৫");
    expect(unblockedHtml).toContain("হিফজ সারসংক্ষেপ");
    expect(unblockedHtml).toContain("অসুস্থ শিক্ষার্থী");
    expect(unblockedHtml).toContain("আর্লি ওয়ার্নিং");
    expect(unblockedHtml).toContain("আর্থিক অসঙ্গতি");
    expect(unblockedHtml).toContain("এক্সিকিউটিভ BI ও ডাইজেস্ট রিপোর্ট");

    // Blocking finance + hifz hides finance cards/numbers, anomaly banner, and hifz widget
    const blockedHtml = renderToStaticMarkup(
      React.createElement(ModuleAccessProvider, {
        blockedModules: ["finance", "hifz"],
        children: React.createElement(PremiumDashboardClient, {
          ...baseProps,
          chartsNode: React.createElement(ReportingCharts, {
            incomeExpenseData: [{ month: "2026-12", income: 29305, expense: 23500 }],
            attendanceData: [{ name: "উপস্থিত", value: 10 }],
            todayAttendanceData: [{ name: "উপস্থিত", value: 10 }],
            examPassRateData: [{ exam: "সাময়িক", passRate: 90 }],
            showFinance: false,
            showAttendance: true,
            showExams: true,
          }),
        }),
      })
    );
    expect(blockedHtml).toContain("১২"); // Students card still intact
    expect(blockedHtml).toContain("অসুস্থ শিক্ষার্থী"); // Unblocked widget intact
    expect(blockedHtml).not.toContain("২৯,৩০৫");
    expect(blockedHtml).not.toContain("২৩,৫০০");
    expect(blockedHtml).not.toContain("৭,৩০৫");
    expect(blockedHtml).not.toContain("হিফজ সারসংক্ষেপ");
    expect(blockedHtml).not.toContain("আর্থিক অসঙ্গতি");
    expect(blockedHtml).not.toContain("মাসিক আয়-ব্যয় বিশ্লেষণ");
    expect(blockedHtml).not.toContain("ফি আদায়");
    expect(blockedHtml).not.toContain("ফি কালেকশন");
  });
});

describe("FOLLOWUP104 Part C — Platform Module-Access Save Button UI State", () => {
  it("uses explicit isSaving state with try/catch/finally instead of useTransition+router.refresh and shows F102 banners", () => {
    const src = readRepoFile("app/platform/madrasas/[id]/PlatformModuleAccessPanel.tsx");
    expect(src).not.toContain("useTransition");
    expect(src).not.toContain("router.refresh()");
    expect(src).toContain("const [isSaving, setIsSaving] = useState(false)");
    expect(src).toContain("finally {");
    expect(src).toContain("setIsSaving(false)");
    expect(src).toContain('role={feedback.type === "error" ? "alert" : "status"}');
    expect(src).toContain('renderFeedbackBanner("top")');
    expect(src).toContain('renderFeedbackBanner("bottom")');
    expect(src).toContain("module-access-feedback-${position}");
    expect(src).toContain("সফলভাবে সংরক্ষিত হয়েছে");
  });
});

describe("FOLLOWUP104 Part D — Header User Chip Does Not Flash Previous User on Switch", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const storageMock = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
    (globalThis as any).window = {
      localStorage: storageMock,
      sessionStorage: {},
    };
  });

  it("clears qawmi_perm_summary and qawmi_perm_profile inside clearOfflineAuthSession on logout", async () => {
    window.localStorage.setItem("qawmi_perm_summary", JSON.stringify({ userId: "user-a" }));
    window.localStorage.setItem("qawmi_perm_profile", JSON.stringify({ fullName: "User A" }));
    window.localStorage.setItem("qawmi_access_token", "tok");

    await clearOfflineAuthSession();

    expect(window.localStorage.getItem("qawmi_perm_summary")).toBeNull();
    expect(window.localStorage.getItem("qawmi_perm_profile")).toBeNull();
    expect(window.localStorage.getItem("qawmi_access_token")).toBeNull();
  });

  it("wires server-seeded initial identity from DashboardLayout and prevents stale localStorage flash", () => {
    const layoutSrc = readRepoFile("app/dashboard/layout.tsx");
    expect(layoutSrc).toContain("initialSummary={i.perms.summary}");
    expect(layoutSrc).toContain("initialProfile={i.perms.profile}");
    expect(layoutSrc).toContain("initialRoles={i.perms.allRoles}");

    const shellSrc = readRepoFile("app/dashboard/DashboardShell.tsx");
    expect(shellSrc).toContain("header-user-chip-loading");
    expect(shellSrc).toContain("initialProfile={initialProfile}");
    expect(shellSrc).toContain("initialSummary={initialSummary}");
    expect(shellSrc).not.toContain('profile?.primaryRole || "super_admin"');

    const ctxSrc = readRepoFile("components/permissions/PermissionContext.tsx");
    expect(ctxSrc).toContain("navigator.onLine === false");
    expect(ctxSrc).toContain('localStorage.removeItem("qawmi_perm_profile")');

    const loginSrc = readRepoFile("app/login/LoginForm.tsx");
    expect(loginSrc).toContain('localStorage.removeItem("qawmi_perm_profile")');
    expect(loginSrc).toContain('localStorage.removeItem("qawmi_perm_summary")');
  });
});
