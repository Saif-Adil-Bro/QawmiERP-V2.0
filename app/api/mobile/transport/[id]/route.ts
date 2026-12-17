import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { logAuditEvent } from "@/lib/audit-log";
import type {
  StudentTransportAssignment,
  TransportVehicle,
} from "@/lib/transport-utils";

export const dynamic = "force-dynamic";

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

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "transportRead",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const store = await readJsonStore(auth.ctx.madrasaId, "meta");
  const items: TransportVehicle[] = Array.isArray(store.transport_vehicles)
    ? store.transport_vehicles
    : [];
  const item = items.find((x) => x.id === id);
  if (!item) return mobileError("Record not found", 404, "NOT_FOUND");
  return mobileSuccess(item, "Success", undefined, 200, req);
}

async function handleUpdate(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "transport",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return mobileError("Invalid JSON body", 400, "INVALID_JSON");
    }

    if (body?.id !== undefined && body.id !== id) {
      return mobileError("id cannot be modified", 400, "VALIDATION_ERROR");
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "meta", true);
    const items: TransportVehicle[] = Array.isArray(store.transport_vehicles)
      ? [...store.transport_vehicles]
      : [];
    const idx = items.findIndex((x) => x.id === id);
    if (idx === -1) return mobileError("Record not found", 404, "NOT_FOUND");

    const existing = items[idx];
    const vehicleNo =
      body.vehicleNo !== undefined ? String(body.vehicleNo).trim() : existing.vehicleNo;
    if (!vehicleNo) {
      return mobileError("গাড়ির নম্বর/নাম আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const capacity =
      body.capacity !== undefined ? Number(body.capacity) : existing.capacity;
    if (!Number.isInteger(capacity) || capacity < 1) {
      return mobileError("আসন সংখ্যা কমপক্ষে ১ (পূর্ণসংখ্যা) হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const defaultMonthlyFee =
      body.defaultMonthlyFee !== undefined
        ? Number(body.defaultMonthlyFee)
        : existing.defaultMonthlyFee;
    if (!Number.isFinite(defaultMonthlyFee) || defaultMonthlyFee < 0) {
      return mobileError("মাসিক ভাড়া ০ বা তার বেশি বৈধ সংখ্যা হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const vehicleTypeRaw =
      body.vehicleType !== undefined
        ? String(body.vehicleType).toUpperCase()
        : existing.vehicleType;
    const vehicleType = (
      VALID_VEHICLE_TYPES.has(vehicleTypeRaw) ? vehicleTypeRaw : existing.vehicleType
    ) as TransportVehicle["vehicleType"];

    const updated: TransportVehicle = {
      ...existing,
      vehicleNo,
      vehicleType,
      routeName:
        body.routeName !== undefined ? String(body.routeName).trim() : existing.routeName,
      stops: Array.isArray(body.stops)
        ? body.stops.map((s: any) => String(s || "").trim()).filter(Boolean)
        : existing.stops,
      driverName:
        body.driverName !== undefined ? String(body.driverName).trim() : existing.driverName,
      driverPhone:
        body.driverPhone !== undefined ? String(body.driverPhone).trim() : existing.driverPhone,
      assistantName:
        body.assistantName !== undefined
          ? String(body.assistantName || "").trim() || undefined
          : existing.assistantName,
      assistantPhone:
        body.assistantPhone !== undefined
          ? String(body.assistantPhone || "").trim() || undefined
          : existing.assistantPhone,
      capacity,
      defaultMonthlyFee,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : existing.isActive,
      notes:
        body.notes !== undefined
          ? String(body.notes || "").trim() || undefined
          : existing.notes,
      updatedAt: new Date().toISOString(),
    };

    items[idx] = updated;
    store.transport_vehicles = items;
    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("গাড়ির তথ্য হালনাগাদ সংরক্ষণ করা যায়নি।", 500, "STORE_WRITE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.userRow?.full_name || auth.ctx.email,
      actorEmail: auth.ctx.email,
      actorRole: auth.ctx.role,
      module: "transport",
      action: "TRANSPORT_VEHICLE_UPDATED",
      entityType: "transport_vehicle",
      entityId: id,
      entityLabel: updated.vehicleNo,
      summary: `মোবাইল থেকে পরিবহন গাড়ি "${updated.vehicleNo}" হালনাগাদ করা হয়েছে।`,
      oldValue: existing,
      newValue: updated,
    });

    return mobileSuccess(updated, "Updated successfully", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return handleUpdate(req, context);
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return handleUpdate(req, context);
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "transport",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const store = await readJsonStore(auth.ctx.madrasaId, "meta", true);
    const items: TransportVehicle[] = Array.isArray(store.transport_vehicles)
      ? store.transport_vehicles
      : [];
    const target = items.find((x) => x.id === id);
    if (!target) return mobileError("Record not found", 404, "NOT_FOUND");

    store.transport_vehicles = items.filter((x) => x.id !== id);
    const assignments: StudentTransportAssignment[] = Array.isArray(store.transport_assignments)
      ? store.transport_assignments
      : [];
    const affected = assignments.filter((a) => a.vehicleId === id);
    store.transport_assignments = assignments.filter((a) => a.vehicleId !== id);

    if (affected.length > 0 && store.student_profiles) {
      for (const a of affected) {
        if (store.student_profiles[a.studentId]) {
          store.student_profiles[a.studentId].transport_fee = 0;
          syncProfileTotalMonthlyFee(store.student_profiles[a.studentId]);
        }
      }
    }

    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("গাড়ি মুছে ফেলা সংরক্ষণ করা যায়নি।", 500, "STORE_WRITE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.userRow?.full_name || auth.ctx.email,
      actorEmail: auth.ctx.email,
      actorRole: auth.ctx.role,
      module: "transport",
      action: "TRANSPORT_VEHICLE_DELETED",
      entityType: "transport_vehicle",
      entityId: id,
      entityLabel: target.vehicleNo,
      summary: `মোবাইল থেকে পরিবহন গাড়ি "${target.vehicleNo}" মুছে ফেলা হয়েছে।`,
      oldValue: target,
      severity: "WARNING",
    });

    return mobileSuccess({ id, deleted: true }, "Deleted successfully", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
