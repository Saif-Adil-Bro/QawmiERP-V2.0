import { describe, it } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ATTENDANCE_NOT_TAKEN_NOTE_BN,
  buildTodayAttendanceSummary,
} from "@/lib/ai/erp-tools";
import { buildSystemPrompt } from "@/lib/ai/erp-knowledge-base";

const SAMPLE_STUDENTS = [
  { id: "s1", class_id: "c1" },
  { id: "s2", class_id: "c1" },
  { id: "s3", class_id: "c1" },
  { id: "s4", class_id: "c1" },
  { id: "s5", class_id: "c2" },
  { id: "s6", class_id: "c2" },
];

describe("FOLLOWUP72: Honest attendance summary & AI disclaimer", () => {
  it("reports unmarked == total and 'not taken yet' note when no attendance rows exist", () => {
    const summary = buildTodayAttendanceSummary(SAMPLE_STUDENTS, []);

    assert.equal(summary.totalStudents, 6);
    assert.equal(summary.presentCount, 0);
    assert.equal(summary.absentCount, 0);
    assert.equal(summary.lateCount, 0);
    assert.equal(summary.leaveCount, 0);
    assert.equal(summary.markedCount, 0);
    assert.equal(summary.unmarkedCount, 6);
    assert.equal(summary.note, ATTENDANCE_NOT_TAKEN_NOTE_BN);
    assert.equal(summary.note, "আজকের হাজিরা এখনো নেওয়া হয়নি।");
  });

  it("reports exact status counts, unmarkedCount, and partial note when partially marked", () => {
    const summary = buildTodayAttendanceSummary(SAMPLE_STUDENTS, [
      { student_id: "s1", status: "Present" },
      { student_id: "s2", status: "Absent" },
      { student_id: "s3", status: "Late" },
      { student_id: "s4", status: "Leave" },
    ]);

    assert.equal(summary.totalStudents, 6);
    assert.equal(summary.presentCount, 1);
    assert.equal(summary.absentCount, 1);
    assert.equal(summary.lateCount, 1);
    assert.equal(summary.leaveCount, 1);
    assert.equal(summary.markedCount, 4);
    assert.equal(summary.unmarkedCount, 2);
    assert.equal(summary.note, "২ জন শিক্ষার্থীর হাজিরা এখনো নেওয়া বাকি।");
  });

  it("reports unmarkedCount 0 and omits note when all students in scope are marked", () => {
    const summary = buildTodayAttendanceSummary(SAMPLE_STUDENTS, [
      { student_id: "s1", status: "Present" },
      { student_id: "s2", status: "Present" },
      { student_id: "s3", status: "Late" },
      { student_id: "s4", status: "Leave" },
      { student_id: "s5", status: "Absent" },
      { student_id: "s6", status: "Present" },
    ]);

    assert.equal(summary.totalStudents, 6);
    assert.equal(summary.presentCount, 3);
    assert.equal(summary.absentCount, 1);
    assert.equal(summary.lateCount, 1);
    assert.equal(summary.leaveCount, 1);
    assert.equal(summary.markedCount, 6);
    assert.equal(summary.unmarkedCount, 0);
    assert.equal(summary.note, undefined);
  });

  it("respects classId filter for both totalStudents and unmarkedCount", () => {
    // Only class c1 is fully marked; class c2 has no attendance rows at all
    const attRows = [
      { student_id: "s1", status: "Present" },
      { student_id: "s2", status: "Present" },
      { student_id: "s3", status: "Present" },
      { student_id: "s4", status: "Absent" },
    ];

    const c1 = buildTodayAttendanceSummary(SAMPLE_STUDENTS, attRows, "c1");
    assert.equal(c1.totalStudents, 4);
    assert.equal(c1.presentCount, 3);
    assert.equal(c1.absentCount, 1);
    assert.equal(c1.unmarkedCount, 0);
    assert.equal(c1.note, undefined);

    const c2 = buildTodayAttendanceSummary(SAMPLE_STUDENTS, attRows, "c2");
    assert.equal(c2.totalStudents, 2);
    assert.equal(c2.presentCount, 0);
    assert.equal(c2.absentCount, 0);
    assert.equal(c2.unmarkedCount, 2);
    assert.equal(c2.note, "আজকের হাজিরা এখনো নেওয়া হয়নি।");
  });

  it("includes the unmarkedCount attendance grounding rule in buildSystemPrompt", () => {
    const prompt = buildSystemPrompt({
      userName: "মুহতামিম",
      role: "muhtamim",
      madrasaName: "জামিয়া",
    });

    assert.ok(prompt.includes("অনুপস্থিত ০ হলেই 'সবাই উপস্থিত' বলা যাবে না"));
    assert.ok(prompt.includes("unmarkedCount"));
  });

  it("renders the shared Bengali disclaimer in ErpAiAssistant (used by both floating and full page)", () => {
    const assistantSource = fs.readFileSync(
      path.join(process.cwd(), "components/ai/ErpAiAssistant.tsx"),
      "utf8"
    );
    const pageSource = fs.readFileSync(
      path.join(process.cwd(), "components/ai/AiAssistantPageClient.tsx"),
      "utf8"
    );

    assert.ok(
      assistantSource.includes("AI ভুল করতে পারে — গুরুত্বপূর্ণ তথ্য যাচাই করে নিন।"),
      "ErpAiAssistant must contain the exact Bengali disclaimer text"
    );
    assert.ok(
      assistantSource.includes('data-ai-disclaimer="true"'),
      "Disclaimer footer must be rendered inside ErpAiAssistant's shared chat surface"
    );
    assert.ok(
      pageSource.includes("<ErpAiAssistant"),
      "Dedicated /dashboard/ai-assistant page must reuse ErpAiAssistant so disclaimer stays in sync"
    );
  });
});
