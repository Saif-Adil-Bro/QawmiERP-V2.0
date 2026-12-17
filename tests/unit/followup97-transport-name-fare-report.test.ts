import { describe, expect, it } from "vitest";
import {
  buildTransportFeeReport,
  composeStudentDisplayName,
  isTransportFeeRecord,
  resolveStudentClassName,
  resolveStudentParentPhone,
  resolveStudentRoll,
  type StudentTransportAssignment,
} from "@/lib/transport-utils";
import { monthlyCharges } from "@/lib/finance/monthly-charges";
import { billPeriodKey } from "@/lib/finance/bill-period";

describe("FOLLOWUP97 Part A — Student name, roll, class, and phone resolution", () => {
  it("composes first_name + last_name, first only, last only, and empty fallback cleanly", () => {
    expect(
      composeStudentDisplayName({ first_name: "আবদুল্লাহ", last_name: "মাহমুদ" })
    ).toBe("আবদুল্লাহ মাহমুদ");

    expect(
      composeStudentDisplayName({ first_name: "আবদুল্লাহ", last_name: "" })
    ).toBe("আবদুল্লাহ");

    expect(
      composeStudentDisplayName({ first_name: "", last_name: "হোসাইন" })
    ).toBe("হোসাইন");

    expect(composeStudentDisplayName({ first_name: "   ", last_name: "  " })).toBe(
      "শিক্ষার্থী"
    );
    expect(composeStudentDisplayName(null)).toBe("শিক্ষার্থী");
    expect(composeStudentDisplayName({}, "পুরোনো নাম")).toBe("পুরোনো নাম");
  });

  it("prioritizes roll_number and parent_phone over legacy aliases", () => {
    expect(resolveStudentRoll({ roll_number: "12", roll: "99" })).toBe("12");
    expect(resolveStudentRoll({ roll_number: "", roll: "7" })).toBe("7");
    expect(resolveStudentRoll({}, "5")).toBe("5");

    expect(
      resolveStudentParentPhone({
        parent_phone: "01711000001",
        guardian_phone: "01811000002",
        mobile: "01911000003",
      })
    ).toBe("01711000001");
    expect(
      resolveStudentParentPhone({ guardian_phone: "01811000002" })
    ).toBe("01811000002");

    expect(
      resolveStudentClassName({ classes: { name: "নূরানী ১ম" }, class_name: "অন্য" })
    ).toBe("নূরানী ১ম");
    expect(
      resolveStudentClassName({ classes: [{ name: "হিফজ" }] })
    ).toBe("হিফজ");
  });
});

describe("FOLLOWUP97 Part B — Transport fare sync chain in monthlyCharges", () => {
  const feeTypes: any[] = [
    {
      id: "ft_monthly",
      code: "MONTHLY",
      category: "TUITION",
      name: "মাসিক বেতন",
      frequency: "MONTHLY",
      default_amount: 1000,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড",
      is_active: true,
    },
    {
      id: "ft_transport",
      code: "TRANSPORT",
      category: "OTHER",
      name: "যাতায়াত / পরিবহন ফি",
      frequency: "MONTHLY",
      default_amount: 500,
      fund_id: "fund-general",
      fund_name: "সাধারণ ফান্ড",
      is_active: true,
    },
  ];

  const structures: any[] = [
    {
      id: "fs-1",
      session_id: "sess-1",
      class_id: "cls-1",
      student_category: "ALL",
      items: [
        { fee_type_id: "ft_monthly", frequency: "MONTHLY", amount: 1000 },
        { fee_type_id: "ft_transport", frequency: "MONTHLY", amount: 500 },
      ],
    },
  ];

  it("syncs student profile transport_fee onto the monthly bill without wiping tuition on transport-only stubs", () => {
    const book: any = {
      fee_types: feeTypes,
      fee_structures: structures,
      student_profiles: {
        "stu-legacy": { transport_fee: 850 },
        "stu-full": {
          first_name: "আবদুল্লাহ",
          monthly_fee: 1200,
          transport_fee: 900,
          total_monthly_fee: 2100,
        },
      },
      discounts: [],
    };

    const legacyCharges = monthlyCharges(
      book,
      { id: "stu-legacy", class_id: "cls-1" },
      { sessionId: "sess-1" }
    );
    expect(legacyCharges.find((c) => c.ft.id === "ft_monthly")?.payable).toBe(1000);
    expect(legacyCharges.find((c) => c.ft.id === "ft_transport")?.payable).toBe(850);

    const fullCharges = monthlyCharges(
      book,
      { id: "stu-full", class_id: "cls-1" },
      { sessionId: "sess-1" }
    );
    expect(fullCharges.find((c) => c.ft.id === "ft_monthly")?.payable).toBe(1200);
    expect(fullCharges.find((c) => c.ft.id === "ft_transport")?.payable).toBe(900);

    // Removal sets transport_fee = 0 -> reflected in generation as ৳0 payable
    book.student_profiles["stu-full"].transport_fee = 0;
    const afterRemove = monthlyCharges(
      book,
      { id: "stu-full", class_id: "cls-1" },
      { sessionId: "sess-1" }
    );
    expect(afterRemove.find((c) => c.ft.id === "ft_transport")?.payable).toBe(0);
    expect(afterRemove.find((c) => c.ft.id === "ft_monthly")?.payable).toBe(1200);
  });
});

describe("FOLLOWUP97 Part C — Transport Fare Collection Report aggregation", () => {
  const feeTypes = [
    { id: "ft_monthly", code: "MONTHLY", category: "TUITION", name: "মাসিক বেতন" },
    { id: "ft_transport", code: "TRANSPORT", category: "OTHER", name: "যাতায়াত / পরিবহন ফি" },
  ];

  const assignments: StudentTransportAssignment[] = [
    {
      studentId: "s-paid",
      studentName: "শিক্ষার্থী", // legacy corrupted fallback -> must be healed from live students
      studentRoll: "",
      className: "সাধারণ",
      vehicleId: "veh-1",
      vehicleNo: "মাদ্রাসা ভ্যান ১",
      routeName: "উত্তরা রুট",
      pickupStop: "হাউজিং মোড়",
      monthlyFee: 800,
      assignedAt: "2026-11-01T00:00:00.000Z",
    },
    {
      studentId: "s-partial",
      studentName: "শিক্ষার্থী",
      studentRoll: "",
      className: "সাধারণ",
      vehicleId: "veh-1",
      vehicleNo: "মাদ্রাসা ভ্যান ১",
      routeName: "উত্তরা রুট",
      pickupStop: "সেন্ট্রাল মসজিদ",
      monthlyFee: 1000,
      assignedAt: "2026-11-01T00:00:00.000Z",
    },
    {
      studentId: "s-unpaid",
      studentName: "সালমান",
      studentRoll: "3",
      className: "নূরানী ২য়",
      vehicleId: "veh-2",
      vehicleNo: "মাদ্রাসা ভ্যান ২",
      routeName: "মিরপুর রুট",
      pickupStop: "স্টেশন মোড়",
      monthlyFee: 700,
      assignedAt: "2026-11-01T00:00:00.000Z",
    },
    {
      studentId: "s-nobill",
      studentName: "শিক্ষার্থী",
      studentRoll: "",
      className: "সাধারণ",
      vehicleId: "veh-2",
      vehicleNo: "মাদ্রাসা ভ্যান ২",
      routeName: "মিরপুর রুট",
      pickupStop: "মাদ্রাসা গেট",
      monthlyFee: 500,
      assignedAt: "2026-11-01T00:00:00.000Z",
    },
  ];

  const liveStudents = [
    {
      id: "s-paid",
      first_name: "আবদুল্লাহ",
      last_name: "আহমদ",
      roll_number: "1",
      classes: { name: "নূরানী ১ম" },
    },
    {
      id: "s-partial",
      first_name: "উসমান",
      last_name: "",
      roll_number: "2",
      classes: { name: "নূরানী ১ম" },
    },
    {
      id: "s-nobill",
      first_name: "ইব্রাহিম",
      last_name: "খলিল",
      roll_number: "4",
      classes: { name: "হিফজ" },
    },
  ];

  const studentFees = [
    // Paid transport bill + tuition bill (tuition must not be mixed into transport report)
    {
      student_id: "s-paid",
      fee_type_id: "ft_monthly",
      fee_type_name: "মাসিক বেতন",
      billing_period: "2026-12",
      payable_amount: 1000,
      paid_amount: 0,
      due_amount: 1000,
      status: "UNPAID",
    },
    {
      student_id: "s-paid",
      fee_type_id: "ft_transport",
      fee_type_name: "যাতায়াত / পরিবহন ফি",
      billing_period: "2026-12",
      payable_amount: 800,
      paid_amount: 800,
      due_amount: 0,
      status: "PAID",
    },
    // Partial transport bill
    {
      student_id: "s-partial",
      fee_type_id: "ft_transport",
      fee_type_name: "যাতায়াত / পরিবহন ফি",
      billing_period: "ডিসেম্বর (December) 2026",
      payable_amount: 1000,
      paid_amount: 400,
      due_amount: 600,
      status: "PARTIAL",
    },
    // Unpaid transport bill
    {
      student_id: "s-unpaid",
      fee_type_id: "ft_transport",
      fee_type_name: "যাতায়াত / পরিবহন ফি",
      billing_period: "2026-12",
      payable_amount: 700,
      paid_amount: 0,
      due_amount: 700,
      status: "UNPAID",
    },
    // s-nobill has NO bill in 2026-12 (only an older month)
    {
      student_id: "s-nobill",
      fee_type_id: "ft_transport",
      fee_type_name: "যাতায়াত / পরিবহন ফি",
      billing_period: "2026-11",
      payable_amount: 500,
      paid_amount: 500,
      due_amount: 0,
      status: "PAID",
    },
  ];

  it("identifies transport fee lines accurately", () => {
    expect(isTransportFeeRecord({ fee_type_id: "ft_transport" }, feeTypes)).toBe(true);
    expect(isTransportFeeRecord({ fee_type_name: "মাদ্রাসার গাড়ি ভাড়া" }, [])).toBe(true);
    expect(isTransportFeeRecord({ fee_type_id: "ft_monthly", fee_type_name: "মাসিক বেতন" }, feeTypes)).toBe(false);
  });

  it("aggregates paid, partial, unpaid, and not-billed students with healed names and exact totals", () => {
    const report = buildTransportFeeReport({
      assignments,
      students: liveStudents,
      studentFees,
      feeTypes,
      defaultCurrentPeriod: "2026-12",
      normalizePeriod: billPeriodKey,
    });

    expect(report.period).toBe("2026-12");
    expect(report.availablePeriods).toEqual(["2026-12", "2026-11"]);
    expect(report.rows).toHaveLength(4);

    const paidRow = report.rows.find((r) => r.studentId === "s-paid")!;
    expect(paidRow).toMatchObject({
      studentName: "আবদুল্লাহ আহমদ",
      studentRoll: "1",
      className: "নূরানী ১ম",
      assignedFare: 800,
      hasTransportLine: true,
      billedAmount: 800,
      paidAmount: 800,
      dueAmount: 0,
      paymentStatus: "PAID",
      paymentStatusLabel: "পরিশোধিত",
    });

    const partialRow = report.rows.find((r) => r.studentId === "s-partial")!;
    expect(partialRow).toMatchObject({
      studentName: "উসমান",
      assignedFare: 1000,
      billedAmount: 1000,
      paidAmount: 400,
      dueAmount: 600,
      paymentStatus: "PARTIAL",
      paymentStatusLabel: "আংশিক",
    });

    const unpaidRow = report.rows.find((r) => r.studentId === "s-unpaid")!;
    expect(unpaidRow).toMatchObject({
      studentName: "সালমান",
      assignedFare: 700,
      billedAmount: 700,
      paidAmount: 0,
      dueAmount: 700,
      paymentStatus: "UNPAID",
      paymentStatusLabel: "বাকি",
    });

    const noBillRow = report.rows.find((r) => r.studentId === "s-nobill")!;
    expect(noBillRow).toMatchObject({
      studentName: "ইব্রাহিম খলিল",
      className: "হিফজ",
      assignedFare: 500,
      hasBillForMonth: false,
      hasTransportLine: false,
      billedAmount: 0,
      paidAmount: 0,
      dueAmount: 0,
      paymentStatus: "NOT_BILLED",
      paymentStatusLabel: "বিল হয়নি",
    });

    // Totals: assigned = 800+1000+700+500 = 3000; collected = 800+400 = 1200; billed due = 0+600+700 = 1300; rate = 40%
    expect(report.summary).toMatchObject({
      totalAssignedStudents: 4,
      billedStudentsCount: 3,
      paidStudentsCount: 1,
      partialStudentsCount: 1,
      unpaidStudentsCount: 1,
      notBilledStudentsCount: 1,
      totalAssignedFare: 3000,
      totalBilledAmount: 2500,
      totalCollected: 1200,
      totalDue: 1300,
      collectionRate: 40,
    });
  });
});
