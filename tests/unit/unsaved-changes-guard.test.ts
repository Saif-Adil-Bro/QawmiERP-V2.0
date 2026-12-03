import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  acquireSaveGuard,
  hasActiveSaveGuards,
  hasUnsavedChangeGuards,
  releaseAllUnsavedChangeGuards,
} from "@/lib/save-guard";

// Capture useEffect callbacks so we can directly verify useUnsavedChangesGuard's
// acquire/release lifecycle in Vitest's Node environment without jsdom.
let capturedEffectCleanup: (() => void) | void;
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useEffect: (cb: () => void | (() => void)) => {
      if (typeof capturedEffectCleanup === "function") {
        capturedEffectCleanup();
        capturedEffectCleanup = undefined;
      }
      capturedEffectCleanup = cb();
    },
  };
});

import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";

const ROOT = process.cwd();

function setupMockWindow() {
  const listeners = new Map<string, Set<Function>>();
  (globalThis as any).window = {
    onbeforeunload: null,
    __qawmiActiveSaveTokens: new Set<string>(),
    addEventListener(type: string, fn: Function) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: Function) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt: any) {
      for (const fn of listeners.get(evt.type) || []) {
        fn(evt);
      }
    },
  };
}

describe("FOLLOWUP54 — Global Unsaved-Changes Guard", () => {
  beforeEach(() => {
    capturedEffectCleanup = undefined;
    setupMockWindow();
  });

  it("1. arms and disarms unsaved: tokens via hasUnsavedChangeGuards and beforeunload", () => {
    expect(hasActiveSaveGuards()).toBe(false);
    expect(hasUnsavedChangeGuards()).toBe(false);

    const releaseUnsaved = acquireSaveGuard("unsaved:student-edit");
    expect(hasActiveSaveGuards()).toBe(true);
    expect(hasUnsavedChangeGuards()).toBe(true);
    expect(typeof window.onbeforeunload).toBe("function");

    let prevented = false;
    const fakeEvent: any = {
      type: "beforeunload",
      returnValue: undefined,
      preventDefault() {
        prevented = true;
      },
    };
    const ret = window.onbeforeunload!(fakeEvent);
    expect(prevented).toBe(true);
    expect(ret).toBeTruthy();

    releaseUnsaved();
    expect(hasUnsavedChangeGuards()).toBe(false);
    expect(hasActiveSaveGuards()).toBe(false);
    expect(window.onbeforeunload).toBeNull();
  });

  it("2. releaseAllUnsavedChangeGuards clears only unsaved: tokens and leaves in-flight save tokens intact", () => {
    const releaseInFlightSave = acquireSaveGuard("assign-hifz-nah");
    const releaseSubjectPage = acquireSaveGuard("class-subjects-unsaved-selection");
    expect(hasActiveSaveGuards()).toBe(true);
    // Neither non-unsaved: token should trip hasUnsavedChangeGuards
    expect(hasUnsavedChangeGuards()).toBe(false);

    acquireSaveGuard("unsaved:exam-marks");
    acquireSaveGuard("unsaved:student-attendance");
    expect(hasUnsavedChangeGuards()).toBe(true);

    // Releasing all unsaved guards clears only the unsaved:* tokens
    releaseAllUnsavedChangeGuards();
    expect(hasUnsavedChangeGuards()).toBe(false);
    // In-flight save guards MUST remain active
    expect(hasActiveSaveGuards()).toBe(true);
    expect(typeof window.onbeforeunload).toBe("function");

    // Releasing remaining save guards disarms beforeunload cleanly
    releaseInFlightSave();
    releaseSubjectPage();
    expect(hasActiveSaveGuards()).toBe(false);
    expect(window.onbeforeunload).toBeNull();
  });

  it("3. useUnsavedChangesGuard acquires when isDirty=true and releases when isDirty=false or on unmount", () => {
    // Initially clean -> no guard held
    useUnsavedChangesGuard(false, "student-edit");
    expect(hasUnsavedChangeGuards()).toBe(false);
    expect(hasActiveSaveGuards()).toBe(false);

    // Becomes dirty -> holds unsaved:student-edit token
    useUnsavedChangesGuard(true, "student-edit");
    expect(hasUnsavedChangeGuards()).toBe(true);
    expect(hasActiveSaveGuards()).toBe(true);
    const tokens = Array.from(window.__qawmiActiveSaveTokens || []);
    expect(tokens.some((t) => t.startsWith("unsaved:student-edit:"))).toBe(true);

    // Turns clean after save -> releases token
    useUnsavedChangesGuard(false, "student-edit");
    expect(hasUnsavedChangeGuards()).toBe(false);
    expect(hasActiveSaveGuards()).toBe(false);

    // Dirty again, then unmount cleanup -> releases token
    useUnsavedChangesGuard(true, "exam-marks");
    expect(hasUnsavedChangeGuards()).toBe(true);
    if (typeof capturedEffectCleanup === "function") {
      capturedEffectCleanup();
      capturedEffectCleanup = undefined;
    }
    expect(hasUnsavedChangeGuards()).toBe(false);
    expect(hasActiveSaveGuards()).toBe(false);
  });

  it("4. DashboardShell installs central capture-phase internal link guard and Bengali confirm modal", () => {
    const shellSource = fs.readFileSync(
      path.join(ROOT, "app/dashboard/DashboardShell.tsx"),
      "utf8",
    );
    expect(shellSource).toContain("hasUnsavedChangeGuards");
    expect(shellSource).toContain("releaseAllUnsavedChangeGuards");
    expect(shellSource).toContain('document.addEventListener("click"');
    expect(shellSource).toContain("capture: true");
    expect(shellSource).toContain(
      "অসংরক্ষিত পরিবর্তন রয়েছে — সেভ না করে পেজ ছাড়লে লেখা হারিয়ে যাবে।",
    );
    expect(shellSource).toContain("থাকুন");
    expect(shellSource).toContain("পেজ ছাড়ুন");
  });

  it("5. source-wiring regression: all major forms wire useUnsavedChangesGuard", () => {
    const wiredFormFiles = [
      "app/dashboard/students/new/page.tsx",
      "app/dashboard/students/[id]/edit/EditStudentForm.tsx",
      "components/staff/StaffFormModal.tsx",
      "app/dashboard/exams/[id]/marks/MarksEntryClient.tsx",
      "app/dashboard/attendance/students/page.tsx",
      "app/dashboard/accounting/expenses/new/AddExpenseForm.tsx",
      "app/dashboard/zakat/collection/CollectionClient.tsx",
      "app/dashboard/accounting/fees/new/CollectPaymentClient.tsx",
      "app/dashboard/hifz/[studentId]/AddLogForm.tsx",
      "app/dashboard/committees/CommitteesClient.tsx",
      "app/dashboard/settings/SettingsClient.tsx",
    ];

    for (const relPath of wiredFormFiles) {
      const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
      expect(src, `${relPath} must import useUnsavedChangesGuard`).toContain(
        "useUnsavedChangesGuard",
      );
      expect(src, `${relPath} must call useUnsavedChangesGuard(...)`).toMatch(
        /useUnsavedChangesGuard\s*\(/,
      );
    }
  });
});
