"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { createAdminClient } from "@/lib/supabase/server";
import { getStudents } from "./students";
import {
  getMadrasaMetadata,
  hydrateStudentWithMetadata,
  saveMadrasaMetadata,
} from "@/lib/sessions";
import { getFeeMetadata } from "@/lib/fee-store";
import { billPeriodKey } from "@/lib/finance/bill-period";
import { toDhakaMonthString } from "@/lib/date-utils";
import {
  TransportVehicle,
  StudentTransportAssignment,
  TransportFeeReportData,
  buildTransportFeeReport,
  composeStudentDisplayName,
  resolveStudentClassName,
  resolveStudentParentPhone,
  resolveStudentRoll,
} from "@/lib/transport-utils";

const VALID_VEHICLE_TYPES = new Set(["BUS", "VAN", "MICROBUS", "OTHER"]);

function syncProfileTotalMonthlyFee(profile: Record<string, any>) {
  if (
    profile.total_monthly_fee !== undefined &&
    profile.total_monthly_fee !== null &&
    profile.total_monthly_fee !== ""
  ) {
    profile.total_monthly_fee = Math.max(
      0,
      Number(profile.monthly_fee || 0) +
        Number(profile.khoraki_fee || 0) +
        Number(profile.accommodation_fee || 0) +
        Number(profile.transport_fee || 0) +
        Number(profile.other_fee || 0) -
        Number(profile.fee_discount || 0)
    );
  }
}

export async function getTransportOverview(): Promise<{
  vehicles: TransportVehicle[];
  assignments: StudentTransportAssignment[];
  allStudents: any[];
  error?: string;
}> {
  const guard = await writeGuard("transportRead");
  if (!guard.allowed) {
    return {
      vehicles: [],
      assignments: [],
      allStudents: [],
      error: guard.error || "অননুমোদিত অ্যাক্সেস",
    };
  }
  if (!guard.madrasaId) {
    return {
      vehicles: [],
      assignments: [],
      allStudents: [],
      error: "অননুমোদিত অ্যাক্সেস",
    };
  }

  try {
    const [meta, allStudents] = await Promise.all([
      getMadrasaMetadata(guard.madrasaId),
      getStudents(),
    ]);
    const vehicles: TransportVehicle[] = Array.isArray((meta as any).transport_vehicles)
      ? (meta as any).transport_vehicles
      : [];
    const assignments: StudentTransportAssignment[] = Array.isArray(
      (meta as any).transport_assignments
    )
      ? (meta as any).transport_assignments
      : [];

    return {
      vehicles,
      assignments,
      allStudents: allStudents || [],
    };
  } catch (err) {
    console.error("getTransportOverview error:", err);
    return { vehicles: [], assignments: [], allStudents: [] };
  }
}

export async function saveTransportVehicle(
  vehicle: Partial<TransportVehicle>
): Promise<{ success: boolean; data?: TransportVehicle; error?: string }> {
  const guard = await writeGuard("transport");
  if (!guard.allowed) {
    return { success: false, error: guard.error || "অননুমোদিত অ্যাক্সেস" };
  }
  if (!guard.madrasaId) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = guard.madrasaId;

  try {
    const meta = await getMadrasaMetadata(madrasaId, true);
    const vehicles: TransportVehicle[] = Array.isArray((meta as any).transport_vehicles)
      ? [...(meta as any).transport_vehicles]
      : [];

    const existingIdx = vehicle.id ? vehicles.findIndex((v) => v.id === vehicle.id) : -1;
    if (vehicle.id && existingIdx === -1) {
      return { success: false, error: "গাড়ি পাওয়া যায়নি" };
    }
    const existing = existingIdx >= 0 ? vehicles[existingIdx] : undefined;

    const vehicleNo = String(
      vehicle.vehicleNo !== undefined ? vehicle.vehicleNo : existing?.vehicleNo ?? ""
    ).trim();
    if (!vehicleNo) {
      return { success: false, error: "গাড়ির নম্বর/নাম আবশ্যক।" };
    }

    const rawCapacity =
      vehicle.capacity !== undefined ? Number(vehicle.capacity) : existing?.capacity ?? 12;
    if (!Number.isInteger(rawCapacity) || rawCapacity < 1) {
      return { success: false, error: "আসন সংখ্যা কমপক্ষে ১ (পূর্ণসংখ্যা) হতে হবে।" };
    }

    const rawFee =
      vehicle.defaultMonthlyFee !== undefined
        ? Number(vehicle.defaultMonthlyFee)
        : existing?.defaultMonthlyFee ?? 0;
    if (!Number.isFinite(rawFee) || rawFee < 0) {
      return { success: false, error: "মাসিক ভাড়া ০ বা তার বেশি বৈধ সংখ্যা হতে হবে।" };
    }

    const vehicleTypeRaw = String(
      vehicle.vehicleType !== undefined ? vehicle.vehicleType : existing?.vehicleType ?? "VAN"
    ).toUpperCase();
    const vehicleType = (
      VALID_VEHICLE_TYPES.has(vehicleTypeRaw) ? vehicleTypeRaw : "VAN"
    ) as TransportVehicle["vehicleType"];

    const stops = Array.isArray(vehicle.stops)
      ? vehicle.stops.map((s) => String(s || "").trim()).filter(Boolean)
      : existing?.stops || [];

    const routeName = String(
      vehicle.routeName !== undefined ? vehicle.routeName : existing?.routeName ?? "সাধারণ রুট"
    ).trim();
    const driverName = String(
      vehicle.driverName !== undefined ? vehicle.driverName : existing?.driverName ?? ""
    ).trim();
    const driverPhone = String(
      vehicle.driverPhone !== undefined ? vehicle.driverPhone : existing?.driverPhone ?? ""
    ).trim();
    const assistantName =
      vehicle.assistantName !== undefined
        ? String(vehicle.assistantName || "").trim() || undefined
        : existing?.assistantName;
    const assistantPhone =
      vehicle.assistantPhone !== undefined
        ? String(vehicle.assistantPhone || "").trim() || undefined
        : existing?.assistantPhone;
    const notes =
      vehicle.notes !== undefined
        ? String(vehicle.notes || "").trim() || undefined
        : existing?.notes;
    const isActive =
      vehicle.isActive !== undefined ? Boolean(vehicle.isActive) : existing?.isActive ?? true;

    const now = new Date().toISOString();
    let savedVehicle: TransportVehicle;

    if (existing && existingIdx >= 0) {
      savedVehicle = {
        ...existing,
        vehicleNo,
        vehicleType,
        routeName,
        stops,
        driverName,
        driverPhone,
        assistantName,
        assistantPhone,
        capacity: rawCapacity,
        defaultMonthlyFee: rawFee,
        isActive,
        notes,
        updatedAt: now,
      };
      vehicles[existingIdx] = savedVehicle;
    } else {
      savedVehicle = {
        id: `veh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        vehicleNo,
        vehicleType,
        routeName,
        stops,
        driverName,
        driverPhone,
        assistantName,
        assistantPhone,
        capacity: rawCapacity,
        defaultMonthlyFee: rawFee,
        isActive,
        notes,
        createdAt: now,
      };
      vehicles.unshift(savedVehicle);
    }

    (meta as any).transport_vehicles = vehicles;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "গাড়ির তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await guard.logAudit({
      action: existing ? "TRANSPORT_VEHICLE_UPDATED" : "TRANSPORT_VEHICLE_CREATED",
      entityType: "transport_vehicle",
      entityId: savedVehicle.id,
      entityLabel: savedVehicle.vehicleNo,
      summary: existing
        ? `পরিবহন গাড়ি "${savedVehicle.vehicleNo}" হালনাগাদ করা হয়েছে।`
        : `নতুন পরিবহন গাড়ি "${savedVehicle.vehicleNo}" যুক্ত করা হয়েছে।`,
      oldValue: existing || null,
      newValue: savedVehicle,
      severity: "INFO",
    });

    revalidatePath("/dashboard/transport");
    return { success: true, data: savedVehicle };
  } catch (err: any) {
    console.error("saveTransportVehicle error:", err);
    return { success: false, error: err?.message || "সংরক্ষণ করা যায়নি" };
  }
}

export async function deleteTransportVehicle(
  vehicleId: string
): Promise<{ success: boolean; error?: string }> {
  const guard = await writeGuard("transport");
  if (!guard.allowed) {
    return { success: false, error: guard.error || "অননুমোদিত অ্যাক্সেস" };
  }
  if (!guard.madrasaId) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = guard.madrasaId;
  if (!vehicleId || !vehicleId.trim()) {
    return { success: false, error: "গাড়ির আইডি আবশ্যক।" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId, true);
    const vehicles: TransportVehicle[] = Array.isArray((meta as any).transport_vehicles)
      ? (meta as any).transport_vehicles
      : [];
    const targetVehicle = vehicles.find((v) => v.id === vehicleId);
    if (!targetVehicle) {
      return { success: false, error: "গাড়িটি পাওয়া যায়নি।" };
    }

    (meta as any).transport_vehicles = vehicles.filter((v) => v.id !== vehicleId);

    const assignments: StudentTransportAssignment[] = Array.isArray(
      (meta as any).transport_assignments
    )
      ? (meta as any).transport_assignments
      : [];
    const affectedAssignments = assignments.filter((a) => a.vehicleId === vehicleId);
    (meta as any).transport_assignments = assignments.filter((a) => a.vehicleId !== vehicleId);

    // Zero transport_fee & sync total_monthly_fee for every student previously assigned to this vehicle
    if (affectedAssignments.length > 0) {
      if (!(meta as any).student_profiles) (meta as any).student_profiles = {};
      for (const a of affectedAssignments) {
        if ((meta as any).student_profiles[a.studentId]) {
          (meta as any).student_profiles[a.studentId].transport_fee = 0;
          syncProfileTotalMonthlyFee((meta as any).student_profiles[a.studentId]);
        }
      }
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "গাড়ি মুছে ফেলা সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await guard.logAudit({
      action: "TRANSPORT_VEHICLE_DELETED",
      entityType: "transport_vehicle",
      entityId: vehicleId,
      entityLabel: targetVehicle.vehicleNo,
      summary: `পরিবহন গাড়ি "${targetVehicle.vehicleNo}" মুছে ফেলা হয়েছে (${affectedAssignments.length} জন শিক্ষার্থীর বরাদ্দ ও পরিবহন ফি রিসেট করা হয়েছে)।`,
      oldValue: targetVehicle,
      metadata: { affectedStudentIds: affectedAssignments.map((a) => a.studentId) },
      severity: "WARNING",
    });

    revalidatePath("/dashboard/transport");
    for (const a of affectedAssignments) {
      revalidatePath(`/dashboard/students/${a.studentId}`);
    }
    return { success: true };
  } catch (err: any) {
    console.error("deleteTransportVehicle error:", err);
    return { success: false, error: err?.message || "মুছে ফেলা যায়নি" };
  }
}

export async function assignStudentToVehicle(data: {
  studentId: string;
  studentName: string;
  studentRoll?: string;
  className: string;
  vehicleId: string;
  pickupStop: string;
  monthlyFee?: number;
  parentPhone?: string;
}): Promise<{ success: boolean; data?: StudentTransportAssignment; error?: string }> {
  const guard = await writeGuard("transport");
  if (!guard.allowed) {
    return { success: false, error: guard.error || "অননুমোদিত অ্যাক্সেস" };
  }
  if (!guard.madrasaId) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = guard.madrasaId;

  if (!data?.studentId?.trim() || !data?.vehicleId?.trim()) {
    return { success: false, error: "শিক্ষার্থী এবং গাড়ি নির্বাচন আবশ্যক।" };
  }

  try {
    const [meta, adminClient] = await Promise.all([
      getMadrasaMetadata(madrasaId, true),
      createAdminClient(),
    ]);
    const vehicles: TransportVehicle[] = Array.isArray((meta as any).transport_vehicles)
      ? (meta as any).transport_vehicles
      : [];
    const targetVeh = vehicles.find((v) => v.id === data.vehicleId);
    if (!targetVeh) return { success: false, error: "গাড়ি পাওয়া যায়নি" };
    if (targetVeh.isActive === false) {
      return { success: false, error: "নিষ্ক্রিয় গাড়িতে শিক্ষার্থী বরাদ্দ করা যাবে না।" };
    }

    const pickupStop = String(data.pickupStop || "").trim();
    if (!pickupStop) {
      return { success: false, error: "পিকআপ স্টপেজ নির্বাচন আবশ্যক।" };
    }
    const configuredStops = Array.isArray(targetVeh.stops)
      ? targetVeh.stops.map((s) => String(s || "").trim()).filter(Boolean)
      : [];
    if (configuredStops.length === 0) {
      return {
        success: false,
        error: "এই গাড়িতে কোনো স্টপেজ নির্ধারিত নেই। আগে গাড়ির রুটে স্টপেজ যুক্ত করুন।",
      };
    }
    if (!configuredStops.includes(pickupStop)) {
      return { success: false, error: "নির্বাচিত স্টপেজটি এই গাড়ির রুটে নেই।" };
    }

    const fee =
      data.monthlyFee !== undefined ? Number(data.monthlyFee) : Number(targetVeh.defaultMonthlyFee);
    if (!Number.isFinite(fee) || fee < 0) {
      return { success: false, error: "মাসিক ভাড়া ০ বা তার বেশি বৈধ সংখ্যা হতে হবে।" };
    }

    // Verify student belongs to this tenant in DB
    const { data: studentRow, error: studentErr } = await adminClient
      .from("students")
      .select("id, first_name, last_name, roll_number, parent_phone, class_id, class_name, classes(id, name)")
      .eq("madrasa_id", madrasaId)
      .eq("id", data.studentId)
      .maybeSingle();

    if (studentErr || !studentRow) {
      return { success: false, error: "শিক্ষার্থী এই মাদরাসায় পাওয়া যায়নি।" };
    }

    const resolvedStudent = hydrateStudentWithMetadata(studentRow, meta);

    const assignments: StudentTransportAssignment[] = Array.isArray(
      (meta as any).transport_assignments
    )
      ? (meta as any).transport_assignments
      : [];

    // Capacity check (excluding the same student if updating their existing assignment on this vehicle)
    const occupiedSeats = assignments.filter(
      (a) => a.vehicleId === targetVeh.id && a.studentId !== data.studentId
    ).length;
    const capacity = Number(targetVeh.capacity);
    if (!Number.isFinite(capacity) || capacity < 1 || occupiedSeats >= capacity) {
      return { success: false, error: "এই গাড়ির সকল আসন পূর্ণ হয়ে গেছে।" };
    }

    const resolvedName = composeStudentDisplayName(
      resolvedStudent,
      data.studentName || "শিক্ষার্থী"
    );
    const resolvedRoll = resolveStudentRoll(
      resolvedStudent,
      data.studentRoll || ""
    );
    const resolvedClassName = resolveStudentClassName(
      resolvedStudent,
      data.className || "সাধারণ"
    );
    const resolvedParentPhone = resolveStudentParentPhone(
      resolvedStudent,
      data.parentPhone || ""
    );

    const remainingAssignments = assignments.filter((a) => a.studentId !== data.studentId);

    const newAssignment: StudentTransportAssignment = {
      studentId: data.studentId,
      studentName: resolvedName,
      studentRoll: resolvedRoll,
      className: resolvedClassName,
      vehicleId: targetVeh.id,
      vehicleNo: targetVeh.vehicleNo,
      routeName: targetVeh.routeName,
      pickupStop,
      monthlyFee: fee,
      parentPhone: resolvedParentPhone,
      assignedAt: new Date().toISOString(),
    };

    remainingAssignments.unshift(newAssignment);
    (meta as any).transport_assignments = remainingAssignments;

    if (!(meta as any).student_profiles) (meta as any).student_profiles = {};
    if (!(meta as any).student_profiles[data.studentId]) {
      (meta as any).student_profiles[data.studentId] = {};
    }
    (meta as any).student_profiles[data.studentId].transport_fee = fee;
    syncProfileTotalMonthlyFee((meta as any).student_profiles[data.studentId]);

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "পরিবহন বরাদ্দ সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await guard.logAudit({
      action: "TRANSPORT_STUDENT_ASSIGNED",
      entityType: "transport_assignment",
      entityId: data.studentId,
      entityLabel: `${resolvedName} -> ${targetVeh.vehicleNo}`,
      summary: `"${resolvedName}"-কে "${targetVeh.vehicleNo}" গাড়িতে বরাদ্দ করা হয়েছে (স্টপেজ: ${pickupStop}, ভাড়া: ৳${fee})।`,
      newValue: newAssignment,
      severity: "INFO",
    });

    revalidatePath("/dashboard/transport");
    revalidatePath(`/dashboard/students/${data.studentId}`);
    return { success: true, data: newAssignment };
  } catch (err: any) {
    console.error("assignStudentToVehicle error:", err);
    return { success: false, error: err?.message || "বরাদ্দ করা যায়নি" };
  }
}

export async function removeStudentFromVehicle(
  studentId: string
): Promise<{ success: boolean; error?: string }> {
  const guard = await writeGuard("transport");
  if (!guard.allowed) {
    return { success: false, error: guard.error || "অননুমোদিত অ্যাক্সেস" };
  }
  if (!guard.madrasaId) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস" };
  }
  const madrasaId = guard.madrasaId;
  if (!studentId || !studentId.trim()) {
    return { success: false, error: "শিক্ষার্থীর আইডি আবশ্যক।" };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId, true);
    const assignments: StudentTransportAssignment[] = Array.isArray(
      (meta as any).transport_assignments
    )
      ? (meta as any).transport_assignments
      : [];
    const existing = assignments.find((a) => a.studentId === studentId);
    if (!existing) {
      return { success: false, error: "এই শিক্ষার্থীর জন্য কোনো পরিবহন বরাদ্দ পাওয়া যায়নি।" };
    }

    (meta as any).transport_assignments = assignments.filter((a) => a.studentId !== studentId);

    if ((meta as any).student_profiles?.[studentId]) {
      (meta as any).student_profiles[studentId].transport_fee = 0;
      syncProfileTotalMonthlyFee((meta as any).student_profiles[studentId]);
    }

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { success: false, error: "বরাদ্দ বাতিল সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await guard.logAudit({
      action: "TRANSPORT_STUDENT_REMOVED",
      entityType: "transport_assignment",
      entityId: studentId,
      entityLabel: existing.studentName || studentId,
      summary: `"${existing.studentName || studentId}"-এর পরিবহন বরাদ্দ বাতিল করা হয়েছে।`,
      oldValue: existing,
      severity: "INFO",
    });

    revalidatePath("/dashboard/transport");
    revalidatePath(`/dashboard/students/${studentId}`);
    return { success: true };
  } catch (err: any) {
    console.error("removeStudentFromVehicle error:", err);
    return { success: false, error: err?.message || "বাদ দেওয়া যায়নি" };
  }
}

/**
 * Generates the monthly Transport Fare Collection Report (ভাড়া আদায় রিপোর্ট)
 * using the canonical hybrid fee read path (`getFeeMetadata` from `lib/fee-store.ts`).
 */
export async function getTransportFeeReport(
  period?: string
): Promise<TransportFeeReportData> {
  const defaultPeriod = toDhakaMonthString();
  const empty: TransportFeeReportData = {
    period: period ? billPeriodKey(period) || defaultPeriod : defaultPeriod,
    availablePeriods: [defaultPeriod],
    rows: [],
    summary: {
      totalAssignedStudents: 0,
      billedStudentsCount: 0,
      paidStudentsCount: 0,
      partialStudentsCount: 0,
      unpaidStudentsCount: 0,
      notBilledStudentsCount: 0,
      totalAssignedFare: 0,
      totalBilledAmount: 0,
      totalCollected: 0,
      totalDue: 0,
      collectionRate: 0,
    },
  };

  const guard = await writeGuard("transportRead");
  if (!guard.allowed || !guard.madrasaId) {
    return empty;
  }

  try {
    const madrasaId = guard.madrasaId;
    const [meta, allStudents, feeData] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      getStudents(),
      getFeeMetadata(madrasaId, { slices: ["fee_types", "student_fees"] }),
    ]);

    const assignments: StudentTransportAssignment[] = Array.isArray(
      (meta as any).transport_assignments
    )
      ? (meta as any).transport_assignments
      : [];

    return buildTransportFeeReport({
      assignments,
      students: allStudents || [],
      studentFees: feeData.student_fees || [],
      feeTypes: feeData.fee_types || [],
      period,
      defaultCurrentPeriod: defaultPeriod,
      normalizePeriod: billPeriodKey,
    });
  } catch (err) {
    console.error("getTransportFeeReport error:", err);
    return empty;
  }
}
