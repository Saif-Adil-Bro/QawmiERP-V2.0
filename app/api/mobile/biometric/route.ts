import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import { getMadrasaMetadata } from "@/lib/sessions";
import { storeDevice } from "@/lib/biometric-registry";
import { logAuditEvent } from "@/lib/audit-log";

export const dynamic = "force-dynamic";

function maskSecret(token?: string | null): string {
  const t = String(token || "").trim();
  if (!t) return "";
  if (t.length <= 6) return "••••••";
  return `${t.slice(0, 4)}••••••••${t.slice(-4)}`;
}

export async function GET(req: NextRequest) {
  const a = await authenticateMobileRequest(req, {
    module: "biometricRead",
    requireWrite: false,
    allowPortalRoles: false,
  });
  if (!a.ok) return a.response;
  const meta = await getMadrasaMetadata(a.ctx.madrasaId, true),
    { page, limit, search } = parsePagination(req);
  const items = (meta.biometric_devices || []).filter((d: any) =>
    [d.name, d.device_name, d.serial_number, d.location].some((s) =>
      String(s || "")
        .toLowerCase()
        .includes(search.toLowerCase()),
    ),
  );
  return mobileSuccess(
    items
      .slice((page - 1) * limit, page * limit)
      .map(({ secret_token, ...d }: any) => ({
        ...d,
        secret_token: "",
        has_secret: Boolean(String(secret_token || "").trim()),
        secret_masked: maskSecret(secret_token),
        device_name: d.name || d.device_name,
      })),
    "Success",
    {
      page,
      limit,
      total: items.length,
      totalPages: Math.max(1, Math.ceil(items.length / limit)),
    },
  );
}

export async function POST(req: NextRequest) {
  const a = await authenticateMobileRequest(req, {
    module: "biometric",
    requireWrite: true,
    allowPortalRoles: false,
  });
  if (!a.ok) return a.response;
  try {
    const b = await req.json();
    const d = await storeDevice(a.ctx.madrasaId, {
      name: b.device_name || b.name,
      serial_number: b.serial_number || crypto.randomUUID(),
      device_model: b.device_model,
      protocol: b.protocol,
      ip_address: b.ip_address,
      port: b.port,
      location: b.location,
      target_audience: b.target_audience,
      status: b.status,
      notes: b.notes,
      secret_token: b.secret_token,
    });
    const audit = await logAuditEvent({
      madrasaId: a.ctx.madrasaId,
      actorId: a.ctx.userId,
      module: "biometric",
      action: "BIOMETRIC_DEVICE_ADDED",
      entityType: "biometric_device",
      entityId: d.id,
      summary: `ডিভাইস নিবন্ধন: ${d.name}`,
    });
    const { secret_token, ...safeDevice } = d;
    return mobileSuccess(
      {
        ...safeDevice,
        secret_token: "",
        has_secret: Boolean(secret_token),
        secret_masked: maskSecret(secret_token),
        device_name: d.name,
      },
      audit.success ? "Created" : "Created; audit needs review",
      undefined,
      201,
    );
  } catch (err: any) {
    return mobileError(
      err?.message || "ডিভাইস নিবন্ধন করা যায়নি।",
      400,
      "INVALID_DEVICE",
    );
  }
}
