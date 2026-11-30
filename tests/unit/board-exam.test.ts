import { describe, it, expect } from "vitest";
import {
  DEFAULT_BEFAQ_MARHALAS,
  createDefaultBoardExamStore,
  hydrateBoardExamStore,
  validateBirthRegNo,
  getNextBoardSerialNo,
  reorderRegistrationsByIds,
  computeBoardFeeSummary,
  filterRegistrationsForPrint,
  isBoardRegistrationLocked,
  isValidBoardStatusTransition,
  type BoardStudentRegistration,
  type BoardMarkazConfig,
} from "@/lib/board-exam";
import { INITIAL_NAV_GROUPS } from "@/components/mode/defaultNavData";

function makeReg(overrides: Partial<BoardStudentRegistration>): BoardStudentRegistration {
  return {
    id: overrides.id || "reg_1",
    madrasa_id: overrides.madrasa_id || "tenant_a",
    exam_id: overrides.exam_id || "exam_1",
    session_id: overrides.session_id || "sess_1",
    marhala_id: overrides.marhala_id || "marhala_sanabia",
    markaz_config_id: overrides.markaz_config_id || "mk_1",
    student_id: overrides.student_id || "stu_1",
    class_id: overrides.class_id || "cls_1",
    class_name: overrides.class_name || "শরহে বেকায়া",
    student_code: overrides.student_code || "QM-480001",
    serial_no: overrides.serial_no ?? 1,
    examinee_type: overrides.examinee_type || "REGULAR",
    student_name_bn: overrides.student_name_bn || "মোঃ আব্দুল্লাহ",
    student_name_en: overrides.student_name_en || "Md.  Abdullah",
    student_name_ar: overrides.student_name_ar || "محمد عبد الله",
    father_name_bn: overrides.father_name_bn || "মোঃ আব্দুর রহমান",
    father_name_en: overrides.father_name_en || "Md. Abdur Rahman",
    father_name_ar: overrides.father_name_ar || "عبد الرحمن",
    mother_name_bn: overrides.mother_name_bn || "মোছাঃ ফাতেমা খাতুন",
    mother_name_en: overrides.mother_name_en || "Mst. Fatema Khatun",
    mother_name_ar: overrides.mother_name_ar || "فاطمة خاتون",
    date_of_birth: overrides.date_of_birth || "2010-05-14",
    birth_reg_no: overrides.birth_reg_no || "20101234567890123",
    bdris_verified_manually: overrides.bdris_verified_manually ?? false,
    status: overrides.status || "draft",
    created_at: "2026-11-30T00:00:00Z",
    updated_at: "2026-11-30T00:00:00Z",
  };
}

describe("Befaq Board Exam Module (Phase 1 — Registration & Paperwork)", () => {
  it("seeds the 8 standard Befaq marhalas and default Befaq board scoped to tenant", () => {
    expect(DEFAULT_BEFAQ_MARHALAS).toHaveLength(8);
    const store = createDefaultBoardExamStore("tenant_a", {
      name: "জামিয়া ইসলামিয়া",
      address: "ঢাকা",
      registration_no: "3/1452",
    });
    expect(store.marhalas).toHaveLength(8);
    expect(store.marhalas.every((m) => m.madrasa_id === "tenant_a")).toBe(true);
    expect(store.boards).toHaveLength(1);
    expect(store.boards[0].madrasa_id).toBe("tenant_a");
    expect(store.madrasaDetails.ilhaq_no).toBe("3/1452");
  });

  it("enforces strict tenant isolation when hydrating board_exam store", () => {
    const pollutedRaw = {
      madrasaDetails: { madrasa_id: "tenant_b", name_bn: "Other Tenant", ilhaq_no: "9999" },
      boards: [
        { id: "b1", madrasa_id: "tenant_a", name: "Own Board", title: "", address: "", logo_url: "", created_at: "" },
        { id: "b2", madrasa_id: "tenant_b", name: "Foreign Board", title: "", address: "", logo_url: "", created_at: "" },
      ],
      registrations: [
        makeReg({ id: "r1", madrasa_id: "tenant_a" }),
        makeReg({ id: "r2", madrasa_id: "tenant_b" }),
      ],
    };

    const hydrated = hydrateBoardExamStore("tenant_a", pollutedRaw, { name: "Tenant A" });
    expect(hydrated.madrasaDetails.madrasa_id).toBe("tenant_a");
    expect(hydrated.madrasaDetails.ilhaq_no).toBe("");
    expect(hydrated.boards.map((b) => b.id)).toEqual(["b1"]);
    expect(hydrated.registrations.map((r) => r.id)).toEqual(["r1"]);
  });

  it("validates 17-digit Birth Registration Numbers without mutating input", () => {
    expect(validateBirthRegNo("").valid).toBe(true);
    expect(validateBirthRegNo("20101234567890123").valid).toBe(true);
    expect(validateBirthRegNo("2010123456789012").valid).toBe(false); // 16 digits
    expect(validateBirthRegNo("201012345678901234").valid).toBe(false); // 18 digits
    expect(validateBirthRegNo("2010-1234567890123").valid).toBe(false); // hyphen
  });

  it("assigns sequential serial numbers and reorders without disturbing other marhalas", () => {
    const regs = [
      makeReg({ id: "r1", marhala_id: "m1", serial_no: 1 }),
      makeReg({ id: "r2", marhala_id: "m1", serial_no: 2 }),
      makeReg({ id: "r3", marhala_id: "m1", serial_no: 3 }),
      makeReg({ id: "other", marhala_id: "m2", serial_no: 1 }),
    ];

    expect(getNextBoardSerialNo(regs, "exam_1", "m1")).toBe(4);
    expect(getNextBoardSerialNo(regs, "exam_1", "m3")).toBe(1);

    const reordered = reorderRegistrationsByIds(regs, "exam_1", "m1", ["r3", "r1", "r2"]);
    expect(reordered.find((r) => r.id === "r3")?.serial_no).toBe(1);
    expect(reordered.find((r) => r.id === "r1")?.serial_no).toBe(2);
    expect(reordered.find((r) => r.id === "r2")?.serial_no).toBe(3);
    expect(reordered.find((r) => r.id === "other")?.serial_no).toBe(1);
  });

  it("computes total fee payable to the board accurately (per-marhala fee x registered count)", () => {
    const regs = [
      makeReg({ id: "r1", serial_no: 1 }),
      makeReg({ id: "r2", serial_no: 2 }),
      makeReg({ id: "r3", serial_no: 3 }),
    ];
    const markaz: BoardMarkazConfig = {
      id: "mk_1",
      madrasa_id: "tenant_a",
      exam_id: "exam_1",
      session_id: "sess_1",
      marhala_id: "marhala_sanabia",
      board_id: "b1",
      centre_id: "c1",
      fee_per_examinee: 850,
      updated_at: "2026-11-30T00:00:00Z",
    };

    const unpaid = computeBoardFeeSummary(regs, markaz);
    expect(unpaid).toMatchObject({
      examineeCount: 3,
      feePerExaminee: 850,
      totalPayable: 2550,
      paidAmount: 0,
      dueToBoard: 2550,
      paymentStatus: "unpaid",
    });

    const paid = computeBoardFeeSummary(regs, markaz, {
      id: "p1",
      madrasa_id: "tenant_a",
      exam_id: "exam_1",
      marhala_id: "marhala_sanabia",
      markaz_config_id: "mk_1",
      examinee_count: 3,
      fee_per_examinee: 850,
      total_payable: 2550,
      status: "paid",
      paid_amount: 2550,
      payment_date: "2026-11-30",
      receipt_ref: "CHALLAN-9901",
      payment_method: "ব্যাংক",
      updated_at: "2026-11-30T00:00:00Z",
    });
    expect(paid.dueToBoard).toBe(0);
    expect(paid.paymentStatus).toBe("paid");
  });

  it("filters examinees for registration form print by all, selected, or serial range", () => {
    const regs = [
      makeReg({ id: "r3", serial_no: 3 }),
      makeReg({ id: "r1", serial_no: 1 }),
      makeReg({ id: "r4", serial_no: 4 }),
      makeReg({ id: "r2", serial_no: 2 }),
    ];

    expect(filterRegistrationsForPrint(regs, { mode: "all" }).map((r) => r.serial_no)).toEqual([1, 2, 3, 4]);
    expect(
      filterRegistrationsForPrint(regs, { mode: "selected", selectedIds: ["r4", "r2"] }).map((r) => r.serial_no)
    ).toEqual([2, 4]);
    expect(
      filterRegistrationsForPrint(regs, { mode: "range", fromSerial: 2, toSerial: 3 }).map((r) => r.serial_no)
    ).toEqual([2, 3]);
  });

  it("locks names after submission and enforces status transitions", () => {
    expect(isBoardRegistrationLocked("draft")).toBe(false);
    expect(isBoardRegistrationLocked("submitted")).toBe(true);
    expect(isBoardRegistrationLocked("confirmed")).toBe(true);

    expect(isValidBoardStatusTransition("draft", "submitted", false)).toBe(true);
    expect(isValidBoardStatusTransition("submitted", "confirmed", false)).toBe(true);
    expect(isValidBoardStatusTransition("submitted", "draft", false)).toBe(false);
    expect(isValidBoardStatusTransition("submitted", "draft", true)).toBe(true);
  });

  it("places Befaq Board Exam under the Exams sidebar group without disturbing internal exams", () => {
    const examsGroup = INITIAL_NAV_GROUPS.find((g) => g.id === "exams");
    expect(examsGroup).toBeDefined();
    expect(examsGroup?.items.some((i) => i.href === "/dashboard/exams")).toBe(true);
    const boardItem = examsGroup?.items.find((i) => i.href === "/dashboard/exams/board");
    expect(boardItem).toBeDefined();
    expect(boardItem?.name).toContain("বেফাক");
  });
});
