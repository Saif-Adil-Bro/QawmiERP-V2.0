import {
  createMobileTableHandlers,
  mobileError,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import { stripHolidayRefTag } from "@/lib/holidays";

export const dynamic = "force-dynamic";

const ALLOWED_NOTICE_AUDIENCES = new Set(["All", "Teachers", "Students"]);
const ALLOWED_NOTICE_FIELDS = new Set([
  "madrasa_id",
  "title",
  "content",
  "target_audience",
  "class_id",
  "is_active",
]);

const validateNoticeWrite: MobileWriteCheck = async ({ db, tenant, payload }) => {
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_NOTICE_FIELDS.has(key)) {
      delete payload[key];
    }
  }

  payload.title = String(payload.title || "").trim();
  payload.content = String(payload.content || "").trim();
  if (!payload.title || !payload.content) {
    return mobileError("নোটিশের শিরোনাম এবং বিবরণ আবশ্যক।", 400, "VALIDATION_ERROR");
  }

  const audience =
    payload.target_audience === undefined || payload.target_audience === null || String(payload.target_audience).trim() === ""
      ? "All"
      : String(payload.target_audience).trim();
  if (!ALLOWED_NOTICE_AUDIENCES.has(audience)) {
    return mobileError("প্রাপক নির্বাচন করুন।", 400, "INVALID_AUDIENCE");
  }
  payload.target_audience = audience;

  const rawClassId = payload.class_id;
  const classId =
    rawClassId === undefined || rawClassId === null || String(rawClassId).trim() === ""
      ? null
      : String(rawClassId).trim();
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

  if (payload.is_active !== undefined) {
    payload.is_active = Boolean(payload.is_active);
  }
  return undefined;
};

const { GET, POST } = createMobileTableHandlers({
  table: "notices",
  module: "communication",
  select: "*",
  searchColumns: ["title", "content", "target_audience"],
  filterColumns: ["target_audience", "is_active"],
  defaultSort: "created_at",
  requiredFields: ["title", "content"],
  beforeWrite: validateNoticeWrite,
  presentRow: (row) =>
    row && typeof row === "object" && typeof row.content === "string"
      ? { ...row, content: stripHolidayRefTag(row.content) }
      : row,
});

export { GET, POST };
