import { NextRequest, NextResponse } from "next/server";
import {
  authenticateMobileRequest,
  createMobileTableHandlers,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { privateResponseHeaders } from "@/lib/private-response";
import { getMadrasaMetadata } from "@/lib/sessions";
import {
  DEFAULT_SMS_GATEWAY_CONFIG,
  dispatchSMSGatewayRequest,
  isSMSGatewayConfigured,
} from "@/lib/sms-gateway";

export const dynamic = "force-dynamic";

const { GET } = createMobileTableHandlers({
  table: "sms_logs",
  module: "communication",
  select: "id, madrasa_id, recipient_name, recipient_phone, message, message_type, status, sent_at",
  searchColumns: ["recipient_phone", "recipient_name", "message", "status"],
  filterColumns: ["status"],
  defaultSort: "sent_at",
  requiredFields: ["recipient_phone", "message"],
});

export { GET };

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const recipientPhone = String(body.recipient_phone || "").trim();
    const message = String(body.message || "").trim();
    const recipientName = String(body.recipient_name || "").trim() || null;
    const messageType = String(body.message_type || "General").trim() || "General";

    if (!recipientPhone || !message) {
      return mobileError(
        "প্রয়োজনীয় ফিল্ড অনুপস্থিত: recipient_phone, message",
        400,
        "VALIDATION_ERROR"
      );
    }

    const meta = await getMadrasaMetadata(auth.ctx.madrasaId).catch(() => ({}));
    const gatewayConfig = {
      ...DEFAULT_SMS_GATEWAY_CONFIG,
      ...((meta as any)?.sms_gateway && typeof (meta as any).sms_gateway === "object"
        ? (meta as any).sms_gateway
        : {}),
    };

    const configured = isSMSGatewayConfigured(gatewayConfig);
    let status: "Sent" | "Failed" | "Simulated" = "Simulated";
    let gatewayError = "";

    if (configured) {
      const dispatchRes = await dispatchSMSGatewayRequest(
        gatewayConfig,
        recipientPhone,
        message
      );
      if (dispatchRes.success) {
        status = "Sent";
      } else {
        status = "Failed";
        gatewayError = dispatchRes.error || "এসএমএস গেটওয়ে ব্যর্থ হয়েছে।";
      }
    }

    const { data, error } = await auth.adminClient
      .from("sms_logs")
      .insert({
        madrasa_id: auth.ctx.madrasaId,
        recipient_name: recipientName,
        recipient_phone: recipientPhone,
        message,
        message_type: messageType,
        status,
        sent_at: new Date().toISOString(),
      })
      .select("id, madrasa_id, recipient_name, recipient_phone, message, message_type, status, sent_at")
      .single();

    if (error) {
      return mobileError(error.message, 400, "DB_INSERT_ERROR");
    }

    if (!configured) {
      return NextResponse.json(
        {
          success: false,
          simulated: true,
          data,
          message:
            "এসএমএস গেটওয়ে কনফিগার করা হয়নি বা নিষ্ক্রিয় আছে। কোনো লাইভ এসএমএস পাঠানো হয়নি (সিমুলেটেড হিসেবে রেকর্ড হয়েছে)।",
          code: "SMS_GATEWAY_NOT_CONFIGURED",
        },
        { status: 200, headers: privateResponseHeaders }
      );
    }

    if (status === "Failed") {
      return mobileError(
        gatewayError || "এসএমএস পাঠানো ব্যর্থ হয়েছে।",
        502,
        "SMS_GATEWAY_FAILED",
        { log: data }
      );
    }

    return mobileSuccess(data, "এসএমএস সফলভাবে পাঠানো হয়েছে।", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
