"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId, getStudents } from "./students";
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
}> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;
  const allStudents = await getStudents();

  if (!madrasaId) {
    return { vehicles: [], assignments: [], allStudents: allStudents || [] };
  }

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    let vehicles: TransportVehicle[] = (meta as any).transport_vehicles || [];
    const assignments: StudentTransportAssignment[] = (meta as any).transport_assignments || [];

    // Default Seed if none exist
    if (vehicles.length === 0) {
      vehicles = [
        {
          id: `veh-seed-1`,
          vehicleNo: "মাদ্রাসা ভ্যান ১",
          vehicleType: "VAN",
          routeName: "প্রধান গেট - বাজার - হাউজিং রুট",
          stops: ["হাউজিং মোড়", "সেন্ট্রাল মসজিদ", "শান্তিনগর", "মাদ্রাসা গেট"],
          driverName: "মোঃ রফিক মিয়া",
          driverPhone: "01711223344",
          capacity: 14,
          defaultMonthlyFee: 800,
          isActive: true,
          createdAt: new Date().toISOString(),
        },
      ];
      (meta as any).transport_vehicles = vehicles;
      await saveMadrasaMetadata(madrasaId, meta);
    }

    return {
      vehicles,
      assignments,
      allStudents: allStudents || [],
    };
  } catch (err) {
    console.error("getTransportOverview error:", err);
    return { vehicles: [], assignments: [], allStudents: allStudents || [] };
  }
}

export async function saveTransportVehicle(
  vehicle: Partial<TransportVehicle>
): Promise<{ success: boolean; data?: TransportVehicle; error?: string }> {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    const vehicles: TransportVehicle[] = (meta as any).transport_vehicles || [];

    let savedVehicle: TransportVehicle;

    if (vehicle.id) {
      const idx = vehicles.findIndex((v) => v.id === vehicle.id);
      if (idx === -1) return { success: false, error: "গাড়ি পাওয়া যায়নি" };
      savedVehicle = {
        ...vehicles[idx],
        ...vehicle,
        updatedAt: new Date().toISOString(),
      } as TransportVehicle;
      vehicles[idx] = savedVehicle;
    } else {
      savedVehicle = {
        id: `veh-${Date.now()}`,
        vehicleNo: vehicle.vehicleNo || "নতুন গাড়ি",
        vehicleType: vehicle.vehicleType || "VAN",
        routeName: vehicle.routeName || "সাধারণ রুট",
        stops: vehicle.stops || [],
        driverName: vehicle.driverName || "ড্রাইভার",
        driverPhone: vehicle.driverPhone || "",
        assistantName: vehicle.assistantName,
        assistantPhone: vehicle.assistantPhone,
        capacity: Number(vehicle.capacity) || 12,
        defaultMonthlyFee: Number(vehicle.defaultMonthlyFee) || 800,
        isActive: vehicle.isActive ?? true,
        notes: vehicle.notes,
        createdAt: new Date().toISOString(),
      };
      vehicles.unshift(savedVehicle);
    }

    (meta as any).transport_vehicles = vehicles;
    await saveMadrasaMetadata(madrasaId, meta);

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
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    let vehicles: TransportVehicle[] = (meta as any).transport_vehicles || [];
    vehicles = vehicles.filter((v) => v.id !== vehicleId);
    (meta as any).transport_vehicles = vehicles;

    // Clear assignments referencing this vehicle
    let assignments: StudentTransportAssignment[] = (meta as any).transport_assignments || [];
    assignments = assignments.filter((a) => a.vehicleId !== vehicleId);
    (meta as any).transport_assignments = assignments;

    await saveMadrasaMetadata(madrasaId, meta);
    revalidatePath("/dashboard/transport");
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
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const [meta, adminClient] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      createAdminClient(),
    ]);
    const vehicles: TransportVehicle[] = (meta as any).transport_vehicles || [];
    const targetVeh = vehicles.find((v) => v.id === data.vehicleId);
    if (!targetVeh) return { success: false, error: "গাড়ি পাওয়া যায়নি" };

    // Server-side hardening: resolve student's real name, roll, class, and phone from DB + metadata profile
    let resolvedStudent: any = null;
    try {
      const { data: studentRow } = await adminClient
        .from("students")
        .select("id, first_name, last_name, roll_number, parent_phone, class_id, class_name, classes(id, name)")
        .eq("madrasa_id", madrasaId)
        .eq("id", data.studentId)
        .maybeSingle();
      if (studentRow) {
        resolvedStudent = hydrateStudentWithMetadata(studentRow, meta);
      }
    } catch {
      // Fall back to metadata profile if SQL lookup is unavailable
    }
    if (!resolvedStudent && (meta as any).student_profiles?.[data.studentId]) {
      resolvedStudent = (meta as any).student_profiles[data.studentId];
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

    let assignments: StudentTransportAssignment[] = (meta as any).transport_assignments || [];

    // Remove old assignment if already assigned
    assignments = assignments.filter((a) => a.studentId !== data.studentId);

    const fee = data.monthlyFee !== undefined ? Number(data.monthlyFee) : targetVeh.defaultMonthlyFee;

    const newAssignment: StudentTransportAssignment = {
      studentId: data.studentId,
      studentName: resolvedName,
      studentRoll: resolvedRoll,
      className: resolvedClassName,
      vehicleId: targetVeh.id,
      vehicleNo: targetVeh.vehicleNo,
      routeName: targetVeh.routeName,
      pickupStop: data.pickupStop,
      monthlyFee: fee,
      parentPhone: resolvedParentPhone,
      assignedAt: new Date().toISOString(),
    };

    assignments.unshift(newAssignment);
    (meta as any).transport_assignments = assignments;

    // Automatically sync student transport_fee (and total_monthly_fee when present) in student metadata
    if (!(meta as any).student_profiles) (meta as any).student_profiles = {};
    if (!(meta as any).student_profiles[data.studentId]) {
      (meta as any).student_profiles[data.studentId] = {};
    }
    (meta as any).student_profiles[data.studentId].transport_fee = fee;
    syncProfileTotalMonthlyFee((meta as any).student_profiles[data.studentId]);

    await saveMadrasaMetadata(madrasaId, meta);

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
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { success: false, error: "অননুমোদিত অ্যাক্সেস" };

  const madrasaId = await getAuthMadrasaId(supabase, user);
  if (!madrasaId) return { success: false, error: "মাদ্রাসা পাওয়া যায়নি" };

  try {
    const meta = await getMadrasaMetadata(madrasaId);
    let assignments: StudentTransportAssignment[] = (meta as any).transport_assignments || [];
    assignments = assignments.filter((a) => a.studentId !== studentId);
    (meta as any).transport_assignments = assignments;

    if ((meta as any).student_profiles?.[studentId]) {
      (meta as any).student_profiles[studentId].transport_fee = 0;
      syncProfileTotalMonthlyFee((meta as any).student_profiles[studentId]);
    }

    await saveMadrasaMetadata(madrasaId, meta);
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

  try {
    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    const madrasaId = user ? await getAuthMadrasaId(supabase, user) : null;
    if (!madrasaId) return empty;

    const [meta, allStudents, feeData] = await Promise.all([
      getMadrasaMetadata(madrasaId),
      getStudents(),
      getFeeMetadata(madrasaId),
    ]);

    const assignments: StudentTransportAssignment[] =
      (meta as any).transport_assignments || [];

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
