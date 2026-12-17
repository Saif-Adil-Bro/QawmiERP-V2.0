import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { logAuditEvent } from "@/lib/audit-log";
import type { TransportVehicle } from "@/lib/transport-utils";

export const dynamic = "force-dynamic";

const VALID_VEHICLE_TYPES = new Set(["BUS", "VAN", "MICROBUS", "OTHER"]);

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "transportRead",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { page, limit, from, to, search } = parsePagination(req);
    const store = await readJsonStore(auth.ctx.madrasaId, "meta");
    let items: TransportVehicle[] = Array.isArray(store.transport_vehicles)
      ? store.transport_vehicles
      : [];

    if (search) {
      const q = search.toLowerCase();
      items = items.filter((item) =>
        [item.vehicleNo, item.routeName, item.driverName, item.driverPhone]
          .map((v) => String(v || "").toLowerCase())
          .some((v) => v.includes(q))
      );
    }

    const total = items.length;
    const paged = items.slice(from, to + 1);

    return mobileSuccess(
      paged,
      "Success",
      {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      200,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "transport",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return mobileError("Invalid JSON body", 400, "INVALID_JSON");
    }

    if (body && typeof body === "object" && body.id !== undefined) {
      return mobileError("Client-supplied id is not allowed", 400, "VALIDATION_ERROR");
    }

    const vehicleNo = String(body?.vehicleNo || "").trim();
    if (!vehicleNo) {
      return mobileError("প্রয়োজনীয় ফিল্ড অনুপস্থিত: vehicleNo", 400, "VALIDATION_ERROR");
    }

    const capacity = body?.capacity !== undefined ? Number(body.capacity) : 12;
    if (!Number.isInteger(capacity) || capacity < 1) {
      return mobileError("আসন সংখ্যা কমপক্ষে ১ (পূর্ণসংখ্যা) হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const defaultMonthlyFee =
      body?.defaultMonthlyFee !== undefined ? Number(body.defaultMonthlyFee) : 0;
    if (!Number.isFinite(defaultMonthlyFee) || defaultMonthlyFee < 0) {
      return mobileError("মাসিক ভাড়া ০ বা তার বেশি বৈধ সংখ্যা হতে হবে।", 400, "VALIDATION_ERROR");
    }

    const vehicleTypeRaw = String(body?.vehicleType || "VAN").toUpperCase();
    const vehicleType = (
      VALID_VEHICLE_TYPES.has(vehicleTypeRaw) ? vehicleTypeRaw : "VAN"
    ) as TransportVehicle["vehicleType"];

    const stops = Array.isArray(body?.stops)
      ? body.stops.map((s: any) => String(s || "").trim()).filter(Boolean)
      : [];

    const now = new Date().toISOString();
    const newItem: TransportVehicle = {
      id: `veh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      vehicleNo,
      vehicleType,
      routeName: String(body?.routeName || "সাধারণ রুট").trim(),
      stops,
      driverName: String(body?.driverName || "").trim(),
      driverPhone: String(body?.driverPhone || "").trim(),
      assistantName: body?.assistantName ? String(body.assistantName).trim() : undefined,
      assistantPhone: body?.assistantPhone ? String(body.assistantPhone).trim() : undefined,
      capacity,
      defaultMonthlyFee,
      isActive: body?.isActive !== undefined ? Boolean(body.isActive) : true,
      notes: body?.notes ? String(body.notes).trim() : undefined,
      createdAt: now,
    };

    const store = await readJsonStore(auth.ctx.madrasaId, "meta", true);
    const items: TransportVehicle[] = Array.isArray(store.transport_vehicles)
      ? store.transport_vehicles
      : [];
    store.transport_vehicles = [newItem, ...items];
    const saved = await writeJsonStore(auth.ctx.madrasaId, "meta", store);
    if (!saved) {
      return mobileError("গাড়ির তথ্য সংরক্ষণ করা যায়নি।", 500, "STORE_WRITE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.userRow?.full_name || auth.ctx.email,
      actorEmail: auth.ctx.email,
      actorRole: auth.ctx.role,
      module: "transport",
      action: "TRANSPORT_VEHICLE_CREATED",
      entityType: "transport_vehicle",
      entityId: newItem.id,
      entityLabel: newItem.vehicleNo,
      summary: `মোবাইল থেকে পরিবহন গাড়ি "${newItem.vehicleNo}" যুক্ত করা হয়েছে।`,
      newValue: newItem,
    });

    return mobileSuccess(newItem, "Created successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
