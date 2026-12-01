import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  ALL_BRANCHES_ID,
  computeBranchReconciliation,
  matchesBranchScope,
  normalizeStudentFeesForReconciliation,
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

  it("reconciles metadata-book StudentFee records (empty SQL student_fees) with exact dues, collections, and waived/cancelled rules (FOLLOWUP21)", () => {
    // Simulates the test madrasa's live metadata-book shape: NO branch_id on invoices,
    // mix of PAID, PARTIAL, UNPAID, WAIVED, CANCELLED (Nov ৳10,600 billed -> ৳5,800 paid + ৳4,800 due;
    // Dec ৳11,600 due + 1 waived; Jan ৳3,000 due; total due = ৳19,400)
    const metadataStudentFees = [
      // Nov paid
      { id: "f1", student_id: "s1", status: "PAID", payable_amount: 5800, paid_amount: 5800, due_amount: 0 },
      // Nov unpaid
      { id: "f2", student_id: "s2", status: "UNPAID", payable_amount: 4800, paid_amount: 0, due_amount: 4800 },
      // Dec unpaid (student s8 is in North branch)
      { id: "f3", student_id: "s8", status: "UNPAID", payable_amount: 5000, paid_amount: 0, due_amount: 5000 },
      // Dec partial (student s1 in Main branch: ৳6,600 remaining due, ৳1,000 paid)
      { id: "f4", student_id: "s1", status: "PARTIAL", payable_amount: 7600, paid_amount: 1000, due_amount: 6600 },
      // Dec waived (must contribute 0 due!)
      { id: "f5", student_id: "s3", status: "WAIVED", payable_amount: 1500, paid_amount: 0, due_amount: 1500 },
      // Cancelled invoice (must contribute 0 due and 0 paid!)
      { id: "f6", student_id: "s3", status: "CANCELLED", payable_amount: 2000, paid_amount: 500, due_amount: 1500 },
      // Jan unpaid (student s8 in North branch)
      { id: "f7", student_id: "s8", status: "UNPAID", payable_amount: 3000, paid_amount: 0, due_amount: 3000 },
    ];

    const normalized = normalizeStudentFeesForReconciliation(metadataStudentFees);

    const studentsBeforeTransfer = [
      { id: "s1", branch_id: "b-main-a" },
      { id: "s2", branch_id: "b-main-a" },
      { id: "s3", branch_id: "b-main-a" },
      { id: "s8", branch_id: "b-north-a" },
    ];

    const before = computeBranchReconciliation({
      branches: [BRANCH_MAIN, BRANCH_NORTH],
      students: studentsBeforeTransfer,
      invoices: normalized,
      expenses: [{ branch_id: null, amount: 23500 }],
      attendanceDay: [],
    });

    const mainBefore = before.byBranch.find((b) => b.branchId === "b-main-a")!;
    const northBefore = before.byBranch.find((b) => b.branchId === "b-north-a")!;

    // Total dues = 4800 + 5000 + 6600 + 3000 = 19,400 (waived & cancelled excluded!)
    expect(before.madrasaWide.duesTotal).toBe(19400);
    // Total collected = 5800 + 1000 = 6,800 (cancelled 500 excluded!)
    expect(before.madrasaWide.collectedTotal).toBe(6800);
    expect(mainBefore.duesTotal).toBe(11400); // s2 4800 + s1 6600
    expect(northBefore.duesTotal).toBe(8000); // s8 5000 + 3000
    expect(mainBefore.collectedTotal).toBe(6800);
    expect(northBefore.collectedTotal).toBe(0);
    expect(before.reconciled.allMatch).toBe(true);

    // After transferring s2 (who has ৳4,800 due) from Main -> North, dues follow s2 automatically
    const studentsAfterTransfer = [
      { id: "s1", branch_id: "b-main-a" },
      { id: "s2", branch_id: "b-north-a" }, // transferred!
      { id: "s3", branch_id: "b-main-a" },
      { id: "s8", branch_id: "b-north-a" },
    ];

    const after = computeBranchReconciliation({
      branches: [BRANCH_MAIN, BRANCH_NORTH],
      students: studentsAfterTransfer,
      invoices: normalized,
      expenses: [{ branch_id: null, amount: 23500 }],
      attendanceDay: [],
    });

    const mainAfter = after.byBranch.find((b) => b.branchId === "b-main-a")!;
    const northAfter = after.byBranch.find((b) => b.branchId === "b-north-a")!;

    expect(mainAfter.duesTotal).toBe(6600);
    expect(northAfter.duesTotal).toBe(12800); // 8000 + 4800
    expect(after.madrasaWide.duesTotal).toBe(19400);
    expect(after.reconciled.allMatch).toBe(true);
  });

  it("reads merged getFeeMetadata in getBranchReconciliationAction (not raw SQL student_fees)", () => {
    const actionSource = fs.readFileSync(
      path.resolve(process.cwd(), "app/actions/branches.ts"),
      "utf8"
    );
    expect(actionSource).toContain('import("@/lib/fee-store")');
    expect(actionSource).toContain("getFeeMetadata(identity.tenant)");
    expect(actionSource).toContain("normalizeStudentFeesForReconciliation");
    expect(actionSource).not.toMatch(/\.from\(["']student_fees["']\)/);
  });
});
