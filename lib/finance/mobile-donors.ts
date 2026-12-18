import {
  mobileError,
  type MobileAuthContext,
  type MobileWriteCheck,
} from "@/lib/mobile-api";
import {
  canViewUnmaskedField,
  maskDonorSensitiveFields,
} from "@/lib/pii-masking";

const ALLOWED_DONOR_WRITE_KEYS = new Set([
  "madrasa_id",
  "name",
  "phone",
  "email",
  "address",
  "donor_type",
  "notes",
  "preferred_fund",
  "pledge_amount",
]);

export function mobileDonor(row: Record<string, any>, ctx: MobileAuthContext) {
  return maskDonorSensitiveFields(
    row,
    canViewUnmaskedField(ctx.permCtx?.summary, "zakat", "phone"),
  );
}

// Older walk-in receipts put a phone number in a free-text [Donor: ...]
// tag. A masked directory is of little use if the raw note is still returned.
export function mobileDonation(
  row: Record<string, any>,
  ctx: MobileAuthContext,
) {
  const { donors, notes, ...receipt } = row;
  return {
    ...receipt,
    donors:
      donors?.madrasa_id === ctx.madrasaId
        ? { id: donors.id, name: donors.name }
        : null,
    ...(canViewUnmaskedField(ctx.permCtx?.summary, "zakat", "phone")
      ? { notes }
      : {}),
  };
}

export const validateMobileDonorWrite: MobileWriteCheck = async ({
  db,
  tenant,
  id,
  operation,
  payload,
}) => {
  if (operation === "delete" && id) {
    // Prevent hard-deleting a donor who has donation receipts or sponsorship records
    const [donCheck, spCheck] = await Promise.all([
      db
        .from("donations")
        .select("id")
        .eq("madrasa_id", tenant)
        .eq("donor_id", id)
        .limit(1),
      db
        .from("sponsorships")
        .select("id")
        .eq("madrasa_id", tenant)
        .eq("donor_id", id)
        .limit(1)
        .then(
          (r: any) => r,
          () => ({ data: null, error: null }),
        ),
    ]);

    if (donCheck.error) {
      return mobileError("দাতার রসিদ যাচাই করা যায়নি।", 500, "DONOR_DELETE_CHECK_FAILED");
    }
    if ((donCheck.data && donCheck.data.length > 0) || (spCheck?.data && spCheck.data.length > 0)) {
      return mobileError(
        "এই দাতার নামে অনুদান রসিদ বা স্পনসরশিপ রেকর্ড আছে, তাই সরাসরি মুছে ফেলা যাবে না।",
        409,
        "DONOR_HAS_RECEIPTS",
      );
    }
    return undefined;
  }

  for (const key of Object.keys(payload)) {
    if (!ALLOWED_DONOR_WRITE_KEYS.has(key) || (id && key === "madrasa_id")) {
      return mobileError(
        `দাতার তথ্যে অগ্রহণযোগ্য বা সুরক্ষিত ফিল্ড: ${key}`,
        400,
        "INVALID_DONOR_FIELD",
      );
    }
  }

  if (payload.name !== undefined) {
    const name = String(payload.name || "").trim();
    if (!name || name.length > 200) {
      return mobileError("দাতার সঠিক নাম (সর্বোচ্চ ২০০ অক্ষর) আবশ্যক।", 400, "INVALID_DONOR_NAME");
    }
    payload.name = name;
  }
  if (payload.phone !== undefined && String(payload.phone).length > 30) {
    return mobileError("মোবাইল নম্বর সঠিক নয়।", 400, "INVALID_DONOR_PHONE");
  }
  if (payload.address !== undefined && String(payload.address).length > 500) {
    return mobileError("ঠিকানা সর্বাধিক ৫০০ অক্ষরের মধ্যে হতে হবে।", 400, "INVALID_DONOR_ADDRESS");
  }
  if (payload.pledge_amount !== undefined && payload.pledge_amount !== null) {
    const amt = Number(payload.pledge_amount);
    if (!Number.isFinite(amt) || amt < 0 || amt > 100_000_000) {
      return mobileError("অঙ্গীকারকৃত টাকার পরিমাণ বৈধ নয়।", 400, "INVALID_PLEDGE_AMOUNT");
    }
    payload.pledge_amount = amt;
  }
  return undefined;
};

