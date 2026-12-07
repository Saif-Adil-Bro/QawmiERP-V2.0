/**
 * Madrasa Transport, Van & Route Fleet Management Data Models
 * Links seamlessly with student.transport_fee without altering DB tables
 */

export interface TransportVehicle {
  id: string;
  vehicleNo: string; // e.g. "ঢাকা মেট্রো-চ ১১-২২৩৩" বা "মাদ্রাসা ভ্যান ১"
  vehicleType: "VAN" | "MICROBUS" | "BUS" | "AUTO";
  routeName: string; // e.g. "উত্তরা - এয়ারপোর্ট - খিলক্ষেত রুট"
  stops: string[]; // e.g. ["উত্তরা ৭", "এয়ারপোর্ট", "কাওলা", "খিলক্ষেত"]
  driverName: string;
  driverPhone: string;
  assistantName?: string;
  assistantPhone?: string;
  capacity: number; // e.g. 15
  defaultMonthlyFee: number; // e.g. 1000
  isActive: boolean;
  notes?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface StudentTransportAssignment {
  studentId: string;
  studentName: string;
  studentRoll?: string;
  className: string;
  vehicleId: string;
  vehicleNo: string;
  routeName: string;
  pickupStop: string;
  monthlyFee: number;
  parentPhone?: string;
  assignedAt: string;
}

export const DEFAULT_VEHICLE_TYPES: Record<string, string> = {
  VAN: "মাদ্রাসা ভ্যান",
  MICROBUS: "মাইক্রোবাস / হায়েস",
  BUS: "মিনিবাস",
  AUTO: "ইজিবাইক / অটোরিকশা",
};

const DEFAULT_STUDENT_FALLBACK_NAME = "শিক্ষার্থী";

/**
 * Composes a student's display name from `first_name` + `last_name`
 * (the canonical fields on hydrated student records), falling back cleanly
 * when only one part is present or when legacy fallback fields exist.
 */
export function composeStudentDisplayName(
  student: any,
  fallback: string = DEFAULT_STUDENT_FALLBACK_NAME
): string {
  if (student && typeof student === "object") {
    const first = String(student.first_name ?? "").trim();
    const last = String(student.last_name ?? "").trim();
    const composed = `${first} ${last}`.trim();
    if (composed) return composed;

    const alt = String(student.student_name ?? student.name ?? "").trim();
    if (alt && alt !== DEFAULT_STUDENT_FALLBACK_NAME) return alt;
  }

  const cleanFallback = String(fallback ?? "").trim();
  return cleanFallback || DEFAULT_STUDENT_FALLBACK_NAME;
}

/**
 * Resolves a student's roll number, prioritizing `roll_number` (the real DB field).
 */
export function resolveStudentRoll(student: any, fallback = ""): string {
  if (student && typeof student === "object") {
    for (const candidate of [
      student.roll_number,
      student.student_roll,
      student.roll,
    ]) {
      if (candidate !== undefined && candidate !== null) {
        const str = String(candidate).trim();
        if (str) return str;
      }
    }
  }
  return String(fallback ?? "").trim();
}

/**
 * Resolves a student's class (jamaat) name from hydrated `classes` relation or `class_name`.
 */
export function resolveStudentClassName(
  student: any,
  fallback = "সাধারণ"
): string {
  if (student && typeof student === "object") {
    const clsObj = Array.isArray(student.classes)
      ? student.classes[0]
      : student.classes;
    const resolved = String(
      clsObj?.name ?? student.class_name ?? ""
    ).trim();
    if (resolved) return resolved;
  }
  const cleanFallback = String(fallback ?? "").trim();
  return cleanFallback || "সাধারণ";
}

/**
 * Resolves a student's guardian/parent phone, prioritizing `parent_phone` first.
 */
export function resolveStudentParentPhone(student: any, fallback = ""): string {
  if (student && typeof student === "object") {
    for (const candidate of [
      student.parent_phone,
      student.guardian_phone,
      student.father_phone,
      student.mobile,
      student.phone,
    ]) {
      if (candidate !== undefined && candidate !== null) {
        const str = String(candidate).trim();
        if (str) return str;
      }
    }
  }
  return String(fallback ?? "").trim();
}

/**
 * Identifies whether a fee type / student fee bill line represents a transport fare.
 * Matches the same criteria used in `lib/finance/monthly-charges.ts`.
 */
export function isTransportFeeRecord(
  fee: { fee_type_id?: string | null; fee_type_name?: string | null },
  feeTypes: Array<{
    id?: string;
    code?: string;
    category?: string;
    name?: string;
  }> = []
): boolean {
  const ftId = String(fee?.fee_type_id || "").trim();
  const matchedType = ftId ? feeTypes.find((ft) => ft.id === ftId) : undefined;
  const code = String(matchedType?.code || "").toUpperCase();
  const category = String(matchedType?.category || "").toUpperCase();
  const name = `${matchedType?.name || ""} ${fee?.fee_type_name || ""}`;

  return (
    ftId === "ft_transport" ||
    category === "TRANSPORT" ||
    code === "TRANSPORT" ||
    name.includes("পরিবহন") ||
    name.includes("গাড়ি") ||
    name.includes("গাড়ি") ||
    name.includes("যাতায়াত") ||
    name.includes("যাতায়াত")
  );
}

export type TransportPaymentStatus = "PAID" | "PARTIAL" | "UNPAID" | "NOT_BILLED";

export interface TransportFeeReportRow {
  studentId: string;
  studentName: string;
  studentRoll: string;
  className: string;
  vehicleId: string;
  vehicleNo: string;
  routeName: string;
  pickupStop: string;
  assignedFare: number;
  hasBillForMonth: boolean;
  hasTransportLine: boolean;
  billedAmount: number;
  paidAmount: number;
  dueAmount: number;
  paymentStatus: TransportPaymentStatus;
  paymentStatusLabel: string;
}

export interface TransportFeeReportSummary {
  totalAssignedStudents: number;
  billedStudentsCount: number;
  paidStudentsCount: number;
  partialStudentsCount: number;
  unpaidStudentsCount: number;
  notBilledStudentsCount: number;
  totalAssignedFare: number;
  totalBilledAmount: number;
  totalCollected: number;
  totalDue: number;
  collectionRate: number;
}

export interface TransportFeeReportData {
  period: string;
  availablePeriods: string[];
  rows: TransportFeeReportRow[];
  summary: TransportFeeReportSummary;
}

function roundMoney(n: number): number {
  const val = Number(n);
  if (!Number.isFinite(val)) return 0;
  return Math.round(val * 100) / 100;
}

export const TRANSPORT_PAYMENT_STATUS_LABELS: Record<
  TransportPaymentStatus,
  string
> = {
  PAID: "পরিশোধিত",
  PARTIAL: "আংশিক",
  UNPAID: "বাকি",
  NOT_BILLED: "বিল হয়নি",
};

/**
 * Pure aggregator for the Transport Fare Collection Report (ভাড়া আদায় রিপোর্ট).
 * Uses canonical `student_fees` + `fee_types` bills and resolves live student names/rolls/classes.
 */
export function buildTransportFeeReport(params: {
  assignments: StudentTransportAssignment[];
  students: any[];
  studentFees: Array<{
    student_id: string;
    fee_type_id?: string;
    fee_type_name?: string;
    billing_period?: string;
    payable_amount?: number;
    paid_amount?: number;
    due_amount?: number;
    status?: string;
  }>;
  feeTypes: Array<{
    id?: string;
    code?: string;
    category?: string;
    name?: string;
  }>;
  period?: string | null;
  defaultCurrentPeriod: string;
  normalizePeriod: (raw: string) => string;
}): TransportFeeReportData {
  const {
    assignments,
    students,
    studentFees,
    feeTypes,
    defaultCurrentPeriod,
    normalizePeriod,
  } = params;

  const studentById = new Map<string, any>();
  for (const s of students || []) {
    if (s?.id) studentById.set(String(s.id), s);
  }

  // Collect all billed periods (sorted descending, newest first)
  const periodSet = new Set<string>();
  const transportPeriodSet = new Set<string>();
  for (const fee of studentFees || []) {
    const pk = normalizePeriod(String(fee?.billing_period || ""));
    if (!pk) continue;
    periodSet.add(pk);
    if (isTransportFeeRecord(fee, feeTypes)) {
      transportPeriodSet.add(pk);
    }
  }

  const requestedPeriod = params.period
    ? normalizePeriod(String(params.period))
    : "";
  const sortedPeriodsDesc = Array.from(periodSet).sort((a, b) =>
    b.localeCompare(a)
  );
  const sortedTransportPeriodsDesc = Array.from(transportPeriodSet).sort(
    (a, b) => b.localeCompare(a)
  );

  const selectedPeriod =
    requestedPeriod ||
    sortedTransportPeriodsDesc[0] ||
    sortedPeriodsDesc[0] ||
    normalizePeriod(defaultCurrentPeriod) ||
    defaultCurrentPeriod;

  if (selectedPeriod) {
    periodSet.add(selectedPeriod);
  }
  const normalizedDefault = normalizePeriod(defaultCurrentPeriod);
  if (normalizedDefault) {
    periodSet.add(normalizedDefault);
  }
  const availablePeriods = Array.from(periodSet).sort((a, b) =>
    b.localeCompare(a)
  );

  // Index selected-period bills by studentId
  const monthBillsByStudent = new Map<string, typeof studentFees>();
  for (const fee of studentFees || []) {
    if (normalizePeriod(String(fee?.billing_period || "")) !== selectedPeriod) {
      continue;
    }
    const sid = String(fee.student_id || "");
    if (!sid) continue;
    const list = monthBillsByStudent.get(sid) || [];
    list.push(fee);
    monthBillsByStudent.set(sid, list);
  }

  const rows: TransportFeeReportRow[] = (assignments || []).map((a) => {
    const liveStudent = studentById.get(String(a.studentId));
    const studentName = liveStudent
      ? composeStudentDisplayName(liveStudent, a.studentName)
      : composeStudentDisplayName(null, a.studentName);
    const studentRoll = liveStudent
      ? resolveStudentRoll(liveStudent, a.studentRoll || "")
      : resolveStudentRoll(null, a.studentRoll || "");
    const className = liveStudent
      ? resolveStudentClassName(liveStudent, a.className || "সাধারণ")
      : resolveStudentClassName(null, a.className || "সাধারণ");

    const assignedFare = roundMoney(Math.max(0, Number(a.monthlyFee || 0)));
    const studentMonthBills = monthBillsByStudent.get(String(a.studentId)) || [];
    const hasBillForMonth = studentMonthBills.length > 0;
    const transportBills = studentMonthBills.filter((f) =>
      isTransportFeeRecord(f, feeTypes)
    );
    const hasTransportLine = transportBills.length > 0;

    if (!hasTransportLine) {
      return {
        studentId: a.studentId,
        studentName,
        studentRoll,
        className,
        vehicleId: a.vehicleId,
        vehicleNo: a.vehicleNo,
        routeName: a.routeName,
        pickupStop: a.pickupStop,
        assignedFare,
        hasBillForMonth,
        hasTransportLine: false,
        billedAmount: 0,
        paidAmount: 0,
        dueAmount: assignedFare,
        paymentStatus: "NOT_BILLED",
        paymentStatusLabel: TRANSPORT_PAYMENT_STATUS_LABELS.NOT_BILLED,
      };
    }

    const billedAmount = roundMoney(
      transportBills.reduce(
        (sum, f) => sum + Math.max(0, Number(f.payable_amount ?? 0)),
        0
      )
    );
    const paidAmount = roundMoney(
      transportBills.reduce(
        (sum, f) => sum + Math.max(0, Number(f.paid_amount ?? 0)),
        0
      )
    );
    const dueAmount = roundMoney(
      transportBills.reduce((sum, f) => {
        const rawDue =
          f.due_amount !== undefined && f.due_amount !== null
            ? Number(f.due_amount)
            : Math.max(
                0,
                Number(f.payable_amount ?? 0) - Number(f.paid_amount ?? 0)
              );
        return sum + Math.max(0, rawDue);
      }, 0)
    );

    let paymentStatus: TransportPaymentStatus;
    if (
      dueAmount <= 0 &&
      (paidAmount > 0 ||
        billedAmount === 0 ||
        transportBills.every(
          (f) => f.status === "PAID" || f.status === "WAIVED"
        ))
    ) {
      paymentStatus = "PAID";
    } else if (paidAmount > 0 && dueAmount > 0) {
      paymentStatus = "PARTIAL";
    } else {
      paymentStatus = "UNPAID";
    }

    return {
      studentId: a.studentId,
      studentName,
      studentRoll,
      className,
      vehicleId: a.vehicleId,
      vehicleNo: a.vehicleNo,
      routeName: a.routeName,
      pickupStop: a.pickupStop,
      assignedFare,
      hasBillForMonth,
      hasTransportLine: true,
      billedAmount,
      paidAmount,
      dueAmount,
      paymentStatus,
      paymentStatusLabel: TRANSPORT_PAYMENT_STATUS_LABELS[paymentStatus],
    };
  });

  const totalAssignedFare = roundMoney(
    rows.reduce((sum, r) => sum + r.assignedFare, 0)
  );
  const totalBilledAmount = roundMoney(
    rows.reduce((sum, r) => sum + r.billedAmount, 0)
  );
  const totalCollected = roundMoney(
    rows.reduce((sum, r) => sum + r.paidAmount, 0)
  );
  const totalDue = roundMoney(rows.reduce((sum, r) => sum + r.dueAmount, 0));
  const collectionRate =
    totalAssignedFare > 0
      ? Math.min(100, Math.round((totalCollected / totalAssignedFare) * 100))
      : 0;

  return {
    period: selectedPeriod,
    availablePeriods,
    rows,
    summary: {
      totalAssignedStudents: rows.length,
      billedStudentsCount: rows.filter((r) => r.hasTransportLine).length,
      paidStudentsCount: rows.filter((r) => r.paymentStatus === "PAID").length,
      partialStudentsCount: rows.filter((r) => r.paymentStatus === "PARTIAL")
        .length,
      unpaidStudentsCount: rows.filter((r) => r.paymentStatus === "UNPAID")
        .length,
      notBilledStudentsCount: rows.filter(
        (r) => r.paymentStatus === "NOT_BILLED"
      ).length,
      totalAssignedFare,
      totalBilledAmount,
      totalCollected,
      totalDue,
      collectionRate,
    },
  };
}
