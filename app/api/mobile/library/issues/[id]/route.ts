import { createMobileTableItemHandlers, mobileError } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const FORBIDDEN_ISSUE_PATCH_FIELDS = [
  "status",
  "return_date",
  "fine_amount",
  "fine_status",
  "fine_paid_at",
  "fine_waived_reason",
  "book_id",
  "student_id",
];

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "book_issues",
  module: "library",
  detailSelect: "*, books(id, title, author), students(id, first_name, last_name, roll_number)",
  beforeWrite: async ({ db, tenant, id, payload, operation }) => {
    if (operation === "update") {
      for (const field of FORBIDDEN_ISSUE_PATCH_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(payload, field)) {
          return mobileError(
            `${field} সরাসরি PATCH দিয়ে পরিবর্তন করা যাবে না। নির্ধারিত রিটার্ন বা জরিমানা অ্যাকশন ব্যবহার করুন।`,
            400,
            "FORBIDDEN_FIELD_MUTATION"
          );
        }
      }
      return;
    }

    if (operation === "delete" && id) {
      const { data: issue, error } = await db
        .from("book_issues")
        .select("id, status, fine_status")
        .eq("id", id)
        .eq("madrasa_id", tenant)
        .maybeSingle();

      if (error) {
        return mobileError(`ইস্যু যাচাই ব্যর্থ: ${error.message}`, 500, "INTERNAL_ERROR");
      }
      if (!issue) {
        return mobileError("Record not found", 404, "NOT_FOUND");
      }
      if (issue.status === "Issued") {
        return mobileError(
          "ইস্যুকৃত কিতাব ফেরত না নিয়ে ইস্যু রেকর্ড মুছে ফেলা যাবে না।",
          409,
          "ACTIVE_BOOK_ISSUE"
        );
      }
      if (String(issue.fine_status || "").toUpperCase() === "DUE") {
        return mobileError(
          "বকেয়া জরিমানা নিষ্পত্তি না করে ইস্যু রেকর্ড মুছে ফেলা যাবে না।",
          409,
          "DUE_LIBRARY_FINE"
        );
      }
    }
  },
});

export { GET, PATCH, PUT, DELETE };
