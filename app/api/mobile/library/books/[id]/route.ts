import { createMobileTableItemHandlers, mobileError } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const FORBIDDEN_BOOK_PATCH_FIELDS = ["available_copies", "total_copies", "barcode"];

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "books",
  module: "library",
  detailSelect: "*, book_issues(*, students(id, first_name, last_name, roll_number))",
  beforeWrite: async ({ db, tenant, id, payload, operation }) => {
    if (operation === "update") {
      for (const field of FORBIDDEN_BOOK_PATCH_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(payload, field)) {
          return mobileError(
            `${field} সরাসরি PATCH দিয়ে পরিবর্তন করা যাবে না।`,
            400,
            "FORBIDDEN_FIELD_MUTATION"
          );
        }
      }
      if (payload.title !== undefined && !String(payload.title || "").trim()) {
        return mobileError("কিতাবের নাম ফাঁকা রাখা যাবে না।", 400, "VALIDATION_ERROR");
      }
      return;
    }

    if (operation === "delete" && id) {
      const { data: relatedIssues, error } = await db
        .from("book_issues")
        .select("id, status, fine_status")
        .eq("book_id", id)
        .eq("madrasa_id", tenant);

      if (error) {
        return mobileError(`ইস্যু যাচাই ব্যর্থ: ${error.message}`, 500, "INTERNAL_ERROR");
      }
      const list = Array.isArray(relatedIssues) ? relatedIssues : [];
      if (list.some((r: any) => r.status === "Issued")) {
        return mobileError(
          "এই কিতাবের ইস্যুকৃত কপি ফেরত না আসা পর্যন্ত মুছে ফেলা যাবে না।",
          409,
          "ACTIVE_BOOK_ISSUE"
        );
      }
      if (list.some((r: any) => String(r.fine_status || "").toUpperCase() === "DUE")) {
        return mobileError(
          "এই কিতাবের বকেয়া জরিমানা নিষ্পত্তি না হওয়া পর্যন্ত মুছে ফেলা যাবে না।",
          409,
          "DUE_LIBRARY_FINE"
        );
      }
    }
  },
});

export { GET, PATCH, PUT, DELETE };
