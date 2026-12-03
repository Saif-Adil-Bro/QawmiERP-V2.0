import { describe, it, expect } from "vitest";
import {
  appendClassTransferWithCap,
  buildClassTransferRecord,
  getStudentClassTransfers,
  MAX_CLASS_TRANSFERS,
  validateSameSessionTransfer,
  type ClassTransferRecord,
} from "@/lib/class-transfer";

describe("FOLLOWUP58 — Same-Session Class Transfer (জামাত পরিবর্তন)", () => {
  const currentSession = { id: "sess-1447", name: "১৪৪৭-৪৮ হিজরি" };
  const activeEnrollment = {
    session_id: "sess-1447",
    class_id: "cls-noorani-1",
    status: "ACTIVE",
  };
  const targetClass = { id: "cls-noorani-2", name: "নূরানী ২য়" };

  it("1. validateSameSessionTransfer: refuses same-class, roll-taken, no-active-enrollment, missing class, and missing session", () => {
    // Missing current session
    const noSession = validateSameSessionTransfer({
      currentSession: null,
      activeEnrollment,
      currentClassId: "cls-noorani-1",
      targetClass,
      targetRoll: "5",
      rollAvailability: { available: true },
    });
    expect(noSession.ok).toBe(false);

    // No ACTIVE enrollment in current session (null, different session, or PROMOTED)
    const noEnr = validateSameSessionTransfer({
      currentSession,
      activeEnrollment: null,
      currentClassId: "cls-noorani-1",
      targetClass,
      targetRoll: "5",
      rollAvailability: { available: true },
    });
    expect(noEnr.ok).toBe(false);
    if (!noEnr.ok) expect(noEnr.error).toContain("সক্রিয় ভর্তি");

    const promotedEnr = validateSameSessionTransfer({
      currentSession,
      activeEnrollment: { ...activeEnrollment, status: "PROMOTED" },
      currentClassId: "cls-noorani-1",
      targetClass,
      targetRoll: "5",
      rollAvailability: { available: true },
    });
    expect(promotedEnr.ok).toBe(false);

    // Target class does not belong to madrasa
    const missingClass = validateSameSessionTransfer({
      currentSession,
      activeEnrollment,
      currentClassId: "cls-noorani-1",
      targetClass: null,
      targetRoll: "5",
      rollAvailability: { available: true },
    });
    expect(missingClass.ok).toBe(false);

    // Same class refusal
    const sameClass = validateSameSessionTransfer({
      currentSession,
      activeEnrollment,
      currentClassId: "cls-noorani-1",
      targetClass: { id: "cls-noorani-1", name: "নূরানী ১ম" },
      targetRoll: "5",
      rollAvailability: { available: true },
    });
    expect(sameClass.ok).toBe(false);
    if (!sameClass.ok) expect(sameClass.error).toContain("ইতিমধ্যে এই জামাতেই");

    // Roll already taken refusal
    const rollTaken = validateSameSessionTransfer({
      currentSession,
      activeEnrollment,
      currentClassId: "cls-noorani-1",
      targetClass,
      targetRoll: "1",
      rollAvailability: { available: false, conflictStudentName: "তাহমিদ" },
    });
    expect(rollTaken.ok).toBe(false);
    if (!rollTaken.ok) {
      expect(rollTaken.error).toContain("তাহমিদ");
      expect(rollTaken.error).toContain("1");
    }

    // Valid transfer passes
    const valid = validateSameSessionTransfer({
      currentSession,
      activeEnrollment,
      currentClassId: "cls-noorani-1",
      targetClass,
      targetRoll: "8",
      rollAvailability: { available: true },
    });
    expect(valid).toEqual({ ok: true });
  });

  it("2. buildClassTransferRecord, retention cap (500), and per-student newest-first filtering", () => {
    const rec = buildClassTransferRecord({
      id: "trf-1",
      studentId: "stu-480004",
      sessionId: "sess-1447",
      sessionName: "১৪৪৭-৪৮ হিজরি",
      fromClassId: "cls-noorani-1",
      fromClassName: "নূরানী ১ম",
      toClassId: "cls-noorani-2",
      toClassName: "নূরানী ২য়",
      fromRoll: "1",
      toRoll: "5",
      effectiveDate: "2026-12-03",
      reason: "  মেধা উন্নতি  ",
      actorId: "u-admin",
      actorName: "মুহতামিম",
      createdAt: "2026-12-03T06:00:00.000Z",
    });

    expect(rec).toEqual({
      id: "trf-1",
      student_id: "stu-480004",
      session_id: "sess-1447",
      session_name: "১৪৪৭-৪৮ হিজরি",
      from_class_id: "cls-noorani-1",
      from_class_name: "নূরানী ১ম",
      to_class_id: "cls-noorani-2",
      to_class_name: "নূরানী ২য়",
      from_roll: "1",
      to_roll: "5",
      effective_date: "2026-12-03",
      reason: "মেধা উন্নতি",
      actor_id: "u-admin",
      actor_name: "মুহতামিম",
      created_at: "2026-12-03T06:00:00.000Z",
    });

    // Retention cap at MAX_CLASS_TRANSFERS (500)
    expect(MAX_CLASS_TRANSFERS).toBe(500);
    const bulk: ClassTransferRecord[] = Array.from({ length: 500 }, (_, i) =>
      buildClassTransferRecord({
        id: `trf-old-${i}`,
        studentId: "stu-other",
        sessionId: "sess-1447",
        fromClassId: "c1",
        fromClassName: "নূরানী ১ম",
        toClassId: "c2",
        toClassName: "নূরানী ২য়",
        fromRoll: String(i + 1),
        toRoll: String(i + 1),
        effectiveDate: "2026-11-01",
        actorId: "u-admin",
        createdAt: `2026-11-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
      }),
    );

    const capped = appendClassTransferWithCap(bulk, rec);
    expect(capped).toHaveLength(500);
    expect(capped[0].id).toBe("trf-1");
    expect(capped.some((r) => r.id === "trf-old-499")).toBe(false);

    // Per-student filtering returns newest first
    const rec2 = buildClassTransferRecord({
      id: "trf-2",
      studentId: "stu-480004",
      sessionId: "sess-1447",
      fromClassId: "cls-noorani-2",
      fromClassName: "নূরানী ২য়",
      toClassId: "cls-noorani-1",
      toClassName: "নূরানী ১ম",
      fromRoll: "5",
      toRoll: "1",
      effectiveDate: "2026-12-04",
      actorId: "u-admin",
      createdAt: "2026-12-04T06:00:00.000Z",
    });
    const combined = appendClassTransferWithCap(capped, rec2);
    const forAbdullah = getStudentClassTransfers(combined, "stu-480004");
    expect(forAbdullah.map((r) => r.id)).toEqual(["trf-2", "trf-1"]);
  });
});
