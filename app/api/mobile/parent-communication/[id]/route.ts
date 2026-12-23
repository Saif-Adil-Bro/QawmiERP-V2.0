import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { getMadrasaMetadata, patchMadrasaMetadata } from "@/lib/sessions";
import { resolvePortalGuardianStudentIds } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const STATUS_MAP: Record<string, string> = {
  PENDING: "অপেক্ষমান",
  IN_REVIEW: "পর্যালোচনাধীন",
  RESOLVED: "সমাধানকৃত",
  CLOSED: "সম্পন্ন / সমাপ্ত",
};

function parseFeedbackRow(r: any) {
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(r.details || "{}");
  } catch {
    parsed = {};
  }
  const description = String(parsed.description ?? parsed.message ?? "");
  const guardianName = String(
    r.user_name || parsed.guardian_name || parsed.parent_name || "সম্মানিত অভিভাবক"
  );
  return {
    id: r.id,
    madrasa_id: r.madrasa_id,
    action_type: parsed.action_type || "GENERAL",
    type_bangla: parsed.type_bangla || "সাধারণ আবেদন",
    category: parsed.category || "সাধারণ",
    subject: parsed.subject || "সাধারণ বিষয়",
    description,
    message: description,
    student_id: parsed.student_id || "",
    student_name: parsed.student_name || "",
    student_roll: parsed.student_roll || "",
    class_name: parsed.class_name || "",
    guardian_name: guardianName,
    parent_name: guardianName,
    guardian_phone: parsed.guardian_phone || parsed.phone || "",
    urgency: parsed.urgency || "Normal",
    urgency_bangla: parsed.urgency_bangla || "সাধারণ",
    preferred_date: parsed.preferred_date || "",
    preferred_time: parsed.preferred_time || "",
    target_person: parsed.target_person || "মুহতামিম সাহেব",
    status: parsed.status || "PENDING",
    status_bangla: parsed.status_bangla || "অপেক্ষমান",
    official_response: parsed.official_response,
    responded_by: parsed.responded_by,
    responded_at: parsed.responded_at,
    created_at: r.created_at || parsed.created_at || "",
    updated_at: parsed.updated_at || r.created_at || "",
  };
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: false,
    allowPortalRoles: true,
    portalScoped: true,
  });
  if (!auth.ok) return auth.response;

  let guardianIds: Set<string> | null = null;
  if (auth.ctx.isPortalUser) {
    guardianIds = await resolvePortalGuardianStudentIds(auth).catch(() => null);
    if (!guardianIds) {
      return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
    }
  }

  try {
    const { id } = await context.params;
    const { data: sqlRow, error } = await auth.adminClient
      .from("fee_audit_logs")
      .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
      .eq("id", id)
      .eq("madrasa_id", auth.ctx.madrasaId)
      .like("action", "PARENT_FEEDBACK%")
      .maybeSingle();

    if (error) return mobileError(error.message, 400, "DB_QUERY_ERROR");
    if (sqlRow) {
      if (guardianIds) {
        const own = (() => {
          try {
            return String(JSON.parse(sqlRow.details || "{}")?.created_by_user_id || "") === auth.ctx.userId;
          } catch {
            return false;
          }
        })();
        const row = parseFeedbackRow(sqlRow);
        if (!own || !guardianIds.has(String(row.student_id))) {
          return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
        }
      }
      return mobileSuccess(parseFeedbackRow(sqlRow), "Success", undefined, 200, req);
    }
    if (guardianIds) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

    // Fallback read from legacy metadata store without data loss
    const meta = await getMadrasaMetadata(auth.ctx.madrasaId).catch(() => ({}));
    const legacyList = Array.isArray((meta as any)?.parent_feedbacks)
      ? (meta as any).parent_feedbacks
      : [];
    const legacy = legacyList.find((item: any) => String(item?.id) === String(id));
    if (!legacy) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    return mobileSuccess(legacy, "Success", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

async function updateHandler(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const { data: sqlRow, error: fetchErr } = await auth.adminClient
      .from("fee_audit_logs")
      .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
      .eq("id", id)
      .eq("madrasa_id", auth.ctx.madrasaId)
      .like("action", "PARENT_FEEDBACK%")
      .maybeSingle();

    if (fetchErr) return mobileError(fetchErr.message, 400, "DB_QUERY_ERROR");

    const now = new Date().toISOString();
    const nextStatus =
      body.status && Object.prototype.hasOwnProperty.call(STATUS_MAP, String(body.status))
        ? String(body.status)
        : undefined;

    if (sqlRow) {
      let currentDetails: Record<string, any> = {};
      try {
        currentDetails = JSON.parse(sqlRow.details || "{}");
      } catch {
        currentDetails = {};
      }
      const status = nextStatus || currentDetails.status || "PENDING";
      const updatedDetails = {
        ...currentDetails,
        status,
        status_bangla: STATUS_MAP[status] || currentDetails.status_bangla || "অপেক্ষমান",
        official_response:
          body.official_response !== undefined
            ? String(body.official_response)
            : currentDetails.official_response,
        responded_by:
          body.responded_by ||
          auth.ctx.userRow?.full_name ||
          currentDetails.responded_by ||
          "মাদরাসা কর্তৃপক্ষ",
        responded_at:
          body.official_response !== undefined || nextStatus
            ? now
            : currentDetails.responded_at,
        updated_at: now,
      };

      const { data: updated, error: updateErr } = await auth.adminClient
        .from("fee_audit_logs")
        .update({ details: JSON.stringify(updatedDetails) })
        .eq("id", id)
        .eq("madrasa_id", auth.ctx.madrasaId)
        .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
        .maybeSingle();

      if (updateErr || !updated) {
        return mobileError(updateErr?.message || "আপডেট ব্যর্থ হয়েছে", 400, "DB_UPDATE_ERROR");
      }

      return mobileSuccess(parseFeedbackRow(updated), "Updated successfully", undefined, 200, req);
    }

    // Migrate legacy metadata item into canonical fee_audit_logs on update
    const meta = await getMadrasaMetadata(auth.ctx.madrasaId).catch(() => ({}));
    const legacyList = Array.isArray((meta as any)?.parent_feedbacks)
      ? [...(meta as any).parent_feedbacks]
      : [];
    const legacyIdx = legacyList.findIndex((item: any) => String(item?.id) === String(id));
    if (legacyIdx === -1) {
      return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    }

    const legacyItem = legacyList[legacyIdx];
    const status = nextStatus || legacyItem.status || "PENDING";
    const migratedDetails = {
      ...legacyItem,
      description: String(legacyItem.description ?? legacyItem.message ?? ""),
      guardian_name: String(legacyItem.guardian_name ?? legacyItem.parent_name ?? "সম্মানিত অভিভাবক"),
      status,
      status_bangla: STATUS_MAP[status] || "অপেক্ষমান",
      official_response:
        body.official_response !== undefined
          ? String(body.official_response)
          : legacyItem.official_response,
      responded_by: body.responded_by || auth.ctx.userRow?.full_name || "মাদরাসা কর্তৃপক্ষ",
      responded_at: now,
      updated_at: now,
    };

    const { data: inserted, error: insertErr } = await auth.adminClient
      .from("fee_audit_logs")
      .insert({
        madrasa_id: auth.ctx.madrasaId,
        action: `PARENT_FEEDBACK_${String(legacyItem.action_type || "GENERAL").toUpperCase()}`,
        user_name: migratedDetails.guardian_name,
        user_role: "Parent",
        record_id: String(legacyItem.id),
        details: JSON.stringify(migratedDetails),
      })
      .select("id, madrasa_id, action, user_name, user_role, record_id, details, created_at")
      .single();

    if (insertErr || !inserted) {
      return mobileError(insertErr?.message || "আপডেট ব্যর্থ হয়েছে", 400, "DB_UPDATE_ERROR");
    }

    legacyList.splice(legacyIdx, 1);
    await patchMadrasaMetadata(auth.ctx.madrasaId, { parent_feedbacks: legacyList });

    return mobileSuccess(parseFeedbackRow(inserted), "Updated successfully", undefined, 200, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateMobileRequest(req, {
    module: "communication",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    const { data: deleted, error } = await auth.adminClient
      .from("fee_audit_logs")
      .delete()
      .eq("id", id)
      .eq("madrasa_id", auth.ctx.madrasaId)
      .like("action", "PARENT_FEEDBACK%")
      .select("id")
      .maybeSingle();

    if (error) return mobileError(error.message, 400, "DB_DELETE_ERROR");
    if (deleted) {
      return mobileSuccess({ id: deleted.id, deleted: true }, "Deleted successfully");
    }

    // Also allow deleting legacy metadata item if present
    const meta = await getMadrasaMetadata(auth.ctx.madrasaId).catch(() => ({}));
    const legacyList = Array.isArray((meta as any)?.parent_feedbacks)
      ? [...(meta as any).parent_feedbacks]
      : [];
    const legacyIdx = legacyList.findIndex((item: any) => String(item?.id) === String(id));
    if (legacyIdx === -1) {
      return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
    }
    legacyList.splice(legacyIdx, 1);
    const saved = await patchMadrasaMetadata(auth.ctx.madrasaId, {
      parent_feedbacks: legacyList,
    });
    if (!saved) {
      return mobileError("মুছে ফেলা সম্ভব হয়নি।", 500, "DELETE_FAILED");
    }
    return mobileSuccess({ id, deleted: true }, "Deleted successfully");
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export { updateHandler as PATCH, updateHandler as PUT };
