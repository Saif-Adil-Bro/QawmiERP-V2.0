import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ALL_BRANCHES_ID,
  computeBranchReconciliation,
  matchesBranchScope,
  resolveEffectiveBranchScope,
  type BranchRecord,
} from "@/lib/branches";

const MADRASA_A = "11111111-1111-1111-1111-111111111111";
const MADRASA_B = "22222222-2222-2222-2222-222222222222";

const BRANCH_MAIN: BranchRecord = {
  id: "b-main-a",
  madrasa_id: MADRASA_A,
  name_bn: "মূল শাখা (মিউজ টেস্ট)",
  name_en: "Main Branch",
  is_main: true,
  is_active: true,
};

const BRANCH_NORTH: BranchRecord = {
  id: "b-north-a",
  madrasa_id: MADRASA_A,
  name_bn: "উত্তর শাখা",
  name_en: "North Branch",
  is_main: false,
  is_active: true,
};

const BRANCH_FOREIGN: BranchRecord = {
  id: "b-other-tenant",
  madrasa_id: MADRASA_B,
  name_bn: "অন্য মাদরাসার শাখা",
  name_en: "Other Tenant Branch",
  is_main: true,
  is_active: true,
};

describe("Multi-Branch Support Under One Institution (FOLLOWUP 14)", () => {
  it("enforces server-side role scoping: admin sees all by default, teacher without multi_branch_access is locked to assigned branch", () => {
    const allBranches = [BRANCH_MAIN, BRANCH_NORTH, BRANCH_FOREIGN];

    // 1. Director / admin defaults to "all" when >= 2 branches exist
    const adminDefault = resolveEffectiveBranchScope({
      madrasaId: MADRASA_A,
      branches: allBranches,
      roles: ["muhtamim"],
    });
    expect(adminDefault.activeBranchId).toBe(ALL_BRANCHES_ID);
    expect(adminDefault.activeBranchLabel).toBe("সকল শাখা");
    expect(adminDefault.canViewAllBranches).toBe(true);
    expect(adminDefault.branches.map((b) => b.id)).toEqual(["b-main-a", "b-north-a"]);
    // Cross-tenant branch never leaks
    expect(adminDefault.branches.some((b) => b.id === "b-other-tenant")).toBe(false);

    // 2. Teacher assigned to North Branch without multi_branch_access is server-locked
    //    even if they tamper with cookie/query to request "all" or Main Branch
    const teacherTryingAll = resolveEffectiveBranchScope({
      madrasaId: MADRASA_A,
      branches: allBranches,
      roles: ["teacher"],
      assignedBranchId: "b-north-a",
      multiBranchAccess: false,
      requestedBranchId: ALL_BRANCHES_ID,
    });
    expect(teacherTryingAll.activeBranchId).toBe("b-north-a");
    expect(teacherTryingAll.lockedBranchId).toBe("b-north-a");
    expect(teacherTryingAll.canViewAllBranches).toBe(false);

    const teacherTryingMain = resolveEffectiveBranchScope({
      madrasaId: MADRASA_A,
      branches: allBranches,
      roles: ["teacher"],
      assignedBranchId: "b-north-a",
      multiBranchAccess: false,
      requestedBranchId: "b-main-a",
    });
    expect(teacherTryingMain.activeBranchId).toBe("b-north-a");

    // 3. Teacher explicitly granted multi_branch_access CAN switch or view all
    const multiBranchTeacher = resolveEffectiveBranchScope({
      madrasaId: MADRASA_A,
      branches: allBranches,
      roles: ["teacher"],
      assignedBranchId: "b-north-a",
      multiBranchAccess: true,
      requestedBranchId: ALL_BRANCHES_ID,
    });
    expect(multiBranchTeacher.activeBranchId).toBe(ALL_BRANCHES_ID);
    expect(multiBranchTeacher.lockedBranchId).toBeNull();
    expect(multiBranchTeacher.canViewAllBranches).toBe(true);

    // 4. Requesting a foreign tenant's branch ID is rejected and falls back safely
    const crossTenantAttempt = resolveEffectiveBranchScope({
      madrasaId: MADRASA_A,
      branches: allBranches,
      roles: ["super_admin"],
      requestedBranchId: "b-other-tenant",
    });
    expect(crossTenantAttempt.activeBranchId).toBe(ALL_BRANCHES_ID);
  });

  it("includes legacy unassigned (null branch_id) records under All Branches and Main Branch, never under secondary branches", () => {
    expect(matchesBranchScope(null, ALL_BRANCHES_ID, "b-main-a")).toBe(true);
    expect(matchesBranchScope(null, "b-main-a", "b-main-a")).toBe(true);
    expect(matchesBranchScope(null, "b-north-a", "b-main-a")).toBe(false);

    expect(matchesBranchScope("b-north-a", ALL_BRANCHES_ID, "b-main-a")).toBe(true);
    expect(matchesBranchScope("b-north-a", "b-main-a", "b-main-a")).toBe(false);
    expect(matchesBranchScope("b-north-a", "b-north-a", "b-main-a")).toBe(true);
  });

  it("preserves exact single-branch regression baselines (11 students, dues ৳19,400) when only 1 branch exists", () => {
    const students = Array.from({ length: 11 }, (_, i) => ({
      id: `st-${i + 1}`,
      branch_id: i < 5 ? "b-main-a" : null, // mix of assigned & legacy unassigned
    }));
    const invoices = [
      { student_id: "st-1", branch_id: null, due_amount: 4800, paid_amount: 0 }, // Nov
      { student_id: "st-2", branch_id: "b-main-a", due_amount: 11600, paid_amount: 2000 }, // Dec
      { student_id: "st-3", branch_id: null, due_amount: 3000, paid_amount: 0 }, // Jan
    ];
    const expenses = [{ branch_id: null, amount: 23500 }];
    const attendanceDay = students.slice(0, 9).map((s) => ({
      student_id: s.id,
      branch_id: s.branch_id,
      status: "Present",
    }));

    const report = computeBranchReconciliation({
      branches: [BRANCH_MAIN],
      students,
      invoices,
      expenses,
      attendanceDay,
    });

    expect(report.madrasaWide.studentsCount).toBe(11);
    expect(report.madrasaWide.duesTotal).toBe(19400);
    expect(report.madrasaWide.expensesTotal).toBe(23500);
    expect(report.madrasaWide.presentCount).toBe(9);
    expect(report.byBranch).toHaveLength(1);
    expect(report.byBranch[0].studentsCount).toBe(11);
    expect(report.byBranch[0].duesTotal).toBe(19400);
    expect(report.reconciled.allMatch).toBe(true);
  });

  it("reconciles madrasa-wide totals exactly to the sum of branch totals across 2 branches (students, dues, collections, expenses, attendance)", () => {
    // 11 students: 7 in Main (including 2 legacy null), 4 in North
    const students = [
      { id: "s1", branch_id: "b-main-a" },
      { id: "s2", branch_id: "b-main-a" },
      { id: "s3", branch_id: "b-main-a" },
      { id: "s4", branch_id: "b-main-a" },
      { id: "s5", branch_id: "b-main-a" },
      { id: "s6", branch_id: null }, // legacy unassigned -> Main
      { id: "s7", branch_id: null }, // legacy unassigned -> Main
      { id: "s8", branch_id: "b-north-a" },
      { id: "s9", branch_id: "b-north-a" },
      { id: "s10", branch_id: "b-north-a" },
      { id: "s11", branch_id: "b-north-a" },
    ];

    // Total dues = ৳19,400 (Main ৳12,400 + North ৳7,000)
    const invoices = [
      { student_id: "s1", branch_id: "b-main-a", due_amount: 4800, paid_amount: 1200 },
      { student_id: "s6", branch_id: null, due_amount: 7600, paid_amount: 2400 },
      { student_id: "s8", branch_id: "b-north-a", due_amount: 4000, paid_amount: 1000 },
      { student_id: "s9", branch_id: null, due_amount: 3000, paid_amount: 500 }, // inherits s9's North branch
    ];

    const expenses = [
      { branch_id: "b-main-a", amount: 15000 },
      { branch_id: null, amount: 3500 }, // unassigned -> Main
      { branch_id: "b-north-a", amount: 5000 },
    ];

    // 1 attendance day: 6 present in Main, 3 present in North, 2 absent
    const attendanceDay = [
      { student_id: "s1", branch_id: "b-main-a", status: "Present" },
      { student_id: "s2", branch_id: "b-main-a", status: "Present" },
      { student_id: "s3", branch_id: "b-main-a", status: "Present" },
      { student_id: "s4", branch_id: "b-main-a", status: "Present" },
      { student_id: "s5", branch_id: "b-main-a", status: "Absent" },
      { student_id: "s6", branch_id: null, status: "Present" },
      { student_id: "s7", branch_id: null, status: "Present" },
      { student_id: "s8", branch_id: "b-north-a", status: "Present" },
      { student_id: "s9", branch_id: "b-north-a", status: "Present" },
      { student_id: "s10", branch_id: "b-north-a", status: "Present" },
      { student_id: "s11", branch_id: "b-north-a", status: "Absent" },
    ];

    const report = computeBranchReconciliation({
      branches: [BRANCH_MAIN, BRANCH_NORTH],
      students,
      invoices,
      expenses,
      attendanceDay,
    });

    const main = report.byBranch.find((b) => b.branchId === "b-main-a")!;
    const north = report.byBranch.find((b) => b.branchId === "b-north-a")!;

    expect(main.studentsCount).toBe(7);
    expect(north.studentsCount).toBe(4);
    expect(main.studentsCount + north.studentsCount).toBe(report.madrasaWide.studentsCount);

    expect(main.duesTotal).toBe(12400);
    expect(north.duesTotal).toBe(7000);
    expect(main.duesTotal + north.duesTotal).toBe(19400);
    expect(report.madrasaWide.duesTotal).toBe(19400);

    expect(main.expensesTotal).toBe(18500);
    expect(north.expensesTotal).toBe(5000);
    expect(report.madrasaWide.expensesTotal).toBe(23500);

    expect(main.presentCount).toBe(6);
    expect(north.presentCount).toBe(3);
    expect(report.madrasaWide.presentCount).toBe(9);

    expect(report.reconciled.allMatch).toBe(true);
  });

  it("ships an editor-safe, idempotent Round 11 SQL migration with one-main-branch constraint and RLS", () => {
    const sqlPath = path.resolve(
      process.cwd(),
      "supabase_round11_multi_branch_migration.sql"
    );
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.branches");
    expect(sql).toContain("idx_branches_one_main_per_madrasa");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS branch_id uuid");
    // Standing rule: never put SET qawmi.registry_write='on' in executable SQL function headers
    const executableSql = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(executableSql).not.toMatch(/SET\s+qawmi\.registry_write\s*=/i);
  });
});
