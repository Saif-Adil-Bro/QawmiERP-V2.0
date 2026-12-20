import {
  createMobileTableItemHandlers,
  mobileError,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import { stripHolidayRefTag } from "@/lib/holidays";

export const dynamic = "force-dynamic";

const ALLOWED_NOTICE_AUDIENCES = new Set(["All", "Teachers", "Students"]);
const ALLOWED_NOTICE_UPDATE_FIELDS = new Set([
  "title",
  "content",
  "target_audience",
  "class_id",
  "is_active",
]);

const validateNoticeItemWrite: MobileWriteCheck = async ({ db, tenant, operation, payload }) => {
  if (operation === "delete") return undefined;

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_NOTICE_UPDATE_FIELDS.has(key)) {
      delete payload[key];
    }
  }

  if (payload.title !== undefined) {
    payload.title = String(payload.title || "").trim();
    if (!payload.title) {
      return mobileError("নোটিশের শিরোনাম খালি রাখা যাবে না।", 400, "VALIDATION_ERROR");
    }
  }
  if (payload.content !== undefined) {
    payload.content = String(payload.content || "").trim();
    if (!payload.content) {
      return mobileError("নোটিশের বিবরণ খালি রাখা যাবে না।", 400, "VALIDATION_ERROR");
    }
  }

  if (payload.target_audience !== undefined) {
    const audience = String(payload.target_audience || "").trim();
    if (!ALLOWED_NOTICE_AUDIENCES.has(audience)) {
      return mobileError("প্রাপক নির্বাচন করুন।", 400, "INVALID_AUDIENCE");
    }
    payload.target_audience = audience;
  }

  if (payload.class_id !== undefined) {
    const classId =
      payload.class_id === null || String(payload.class_id).trim() === ""
        ? null
        : String(payload.class_id).trim();
    if (classId) {
      const { data: cls } = await db
        .from("classes")
        .select("id")
        .eq("madrasa_id", tenant)
        .eq("id", classId)
        .maybeSingle();
      if (!cls) {
        return mobileError("অবৈধ জামাত।", 400, "INVALID_CLASS");
      }
    }
    payload.class_id = classId;
  }

  if (payload.is_active !== undefined) {
    payload.is_active = Boolean(payload.is_active);
  }

  return undefined;
};

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "notices",
  module: "communication",
  beforeWrite: validateNoticeItemWrite,
  presentRow: (row) =>
    row && typeof row === "object" && typeof row.content === "string"
      ? { ...row, content: stripHolidayRefTag(row.content) }
      : row,
});

export { GET, PATCH, PUT, DELETE };
