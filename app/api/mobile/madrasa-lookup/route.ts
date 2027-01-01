import { NextRequest } from "next/server";
import { mobileError, mobileSuccess, verifyMobileApiKey } from "@/lib/mobile-api";
import {
  checkMadrasaLookupRateLimit,
  lookupMadrasaBySlug,
  MADRASA_LOOKUP_MAX_QUERY_LENGTH,
  MADRASA_LOOKUP_MIN_QUERY_LENGTH,
  MADRASA_LOOKUP_SEARCH_LIMIT,
  madrasaLookupClientKey,
  searchMadrasasByName,
  validateMadrasaLookupSlug,
} from "@/lib/madrasa-lookup";

export const dynamic = "force-dynamic";

/**
 * Pre-login madrasa lookup for the mobile app. x-api-key only (same guard
 * as /api/mobile/app-version): no JWT, because the user has not picked a
 * madrasa yet. Response data is only `{ name, slug, logo_url }` for active
 * madrasas — never tenant ids or internal fields.
 *
 * - Slug verify:  GET /api/mobile/madrasa-lookup?slug=<slug>
 *     200 data: { name, slug, logo_url }
 *     400 INVALID_SLUG (bad pattern / reserved), 404 MADRASA_NOT_FOUND
 *     (unknown slug or inactive madrasa — indistinguishable on purpose)
 * - Name search:  GET /api/mobile/madrasa-lookup?q=<name fragment>
 *     (`search` is accepted as an alias of `q`; `slug` wins if both given)
 *     200 data: [{ name, slug, logo_url }, …] (max 10), meta { count, limit }
 *     400 INVALID_QUERY when q is shorter than 2 characters
 * - Neither param: 400 MISSING_QUERY
 * - Rate limit: 30 requests / minute / IP → 429 RATE_LIMITED + Retry-After
 */
export async function GET(req: NextRequest) {
  if (!verifyMobileApiKey(req)) {
    return mobileError("অবৈধ বা অনুপস্থিত API Key (x-api-key)।", 401, "INVALID_API_KEY");
  }

  const rate = checkMadrasaLookupRateLimit(madrasaLookupClientKey(req));
  if (!rate.allowed) {
    const res = mobileError(
      "অনেক বেশি অনুরোধ পাঠানো হয়েছে। কিছুক্ষণ পরে আবার চেষ্টা করুন।",
      429,
      "RATE_LIMITED"
    );
    res.headers.set("Retry-After", String(rate.retryAfterSeconds));
    return res;
  }

  const { searchParams } = new URL(req.url);
  const rawSlug = (searchParams.get("slug") || "").trim();
  const rawQuery = (searchParams.get("q") || searchParams.get("search") || "").trim();

  try {
    if (rawSlug) {
      const check = validateMadrasaLookupSlug(rawSlug);
      if (!check.valid) {
        return mobileError("স্লাগটি বৈধ নয়।", 400, "INVALID_SLUG");
      }
      const madrasa = await lookupMadrasaBySlug(check.normalized);
      if (!madrasa) {
        return mobileError("এই স্লাগে কোনো সক্রিয় মাদ্রাসা পাওয়া যায়নি।", 404, "MADRASA_NOT_FOUND");
      }
      return mobileSuccess(madrasa, "Success", undefined, 200, req);
    }

    if (rawQuery) {
      if (
        rawQuery.length < MADRASA_LOOKUP_MIN_QUERY_LENGTH ||
        rawQuery.length > MADRASA_LOOKUP_MAX_QUERY_LENGTH
      ) {
        return mobileError(
          `খোঁজার জন্য কমপক্ষে ${MADRASA_LOOKUP_MIN_QUERY_LENGTH} অক্ষর লিখুন।`,
          400,
          "INVALID_QUERY"
        );
      }
      const results = await searchMadrasasByName(rawQuery);
      return mobileSuccess(
        results,
        "Success",
        { count: results.length, limit: MADRASA_LOOKUP_SEARCH_LIMIT },
        200,
        req
      );
    }

    return mobileError(
      "slug অথবা q (মাদ্রাসার নাম) — যেকোনো একটি দিতে হবে।",
      400,
      "MISSING_QUERY"
    );
  } catch (err: any) {
    console.error("Error in /api/mobile/madrasa-lookup:", err);
    return mobileError("মাদ্রাসা খোঁজা যায়নি। পরে আবার চেষ্টা করুন।", 500, "LOOKUP_FAILED");
  }
}
