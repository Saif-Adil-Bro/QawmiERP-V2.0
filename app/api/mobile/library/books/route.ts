import { createMobileTableHandlers, mobileError } from "@/lib/mobile-api";
import { generateNextLibraryBarcode } from "@/lib/library/library-domain";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileTableHandlers({
  table: "books",
  module: "library",
  select: "*",
  searchColumns: ["title", "author", "barcode", "category"],
  filterColumns: ["category"],
  defaultSort: "created_at",
  requiredFields: ["title"],
  beforeWrite: async ({ db, tenant, payload, operation }) => {
    if (operation !== "create") return;

    const title = String(payload.title || "").trim();
    if (!title) {
      return mobileError("কিতাবের নাম আবশ্যক।", 400, "VALIDATION_ERROR");
    }
    payload.title = title;

    if (payload.barcode !== undefined) {
      return mobileError(
        "বারকোড সার্ভার থেকে স্বয়ংক্রিয়ভাবে তৈরি হয়; ক্লায়েন্ট থেকে পাঠানো যাবে না।",
        400,
        "VALIDATION_ERROR"
      );
    }

    const totalCopies =
      payload.total_copies !== undefined ? Number(payload.total_copies) : 1;
    if (!Number.isInteger(totalCopies) || totalCopies < 0) {
      return mobileError(
        "মোট কপি সংখ্যা ০ বা তার বেশি পূর্ণসংখ্যা হতে হবে।",
        400,
        "VALIDATION_ERROR"
      );
    }

    if (payload.available_copies !== undefined) {
      const avail = Number(payload.available_copies);
      if (!Number.isInteger(avail) || avail < 0 || avail > totalCopies) {
        return mobileError(
          "available_copies অবশ্যই ০ থেকে total_copies-এর মধ্যে পূর্ণসংখ্যা হতে হবে।",
          400,
          "VALIDATION_ERROR"
        );
      }
      payload.available_copies = avail;
    } else {
      payload.available_copies = totalCopies;
    }
    payload.total_copies = totalCopies;

    // Server-generated unique per-tenant barcode (5-digit zero-padded LIB-00001)
    try {
      const { data: existingRows, error } = await db
        .from("books")
        .select("barcode")
        .eq("madrasa_id", tenant);
      if (!error && Array.isArray(existingRows)) {
        payload.barcode = generateNextLibraryBarcode(
          existingRows.map((r: any) => r.barcode)
        );
      }
    } catch {
      delete payload.barcode;
    }
  },
});

export { GET, POST };
