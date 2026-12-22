import { NextRequest } from "next/server";
import { mobileError, mobileSuccess, verifyMobileApiKey } from "@/lib/mobile-api";
import { MOBILE_APP_VERSION_INFO } from "@/lib/mobile-app-version";

export const dynamic = "force-dynamic";

/** x-api-key only: no JWT, no tenant data. */
export async function GET(req: NextRequest) {
  if (!verifyMobileApiKey(req)) {
    return mobileError("অবৈধ বা অনুপস্থিত API Key (x-api-key)।", 401, "INVALID_API_KEY");
  }
  return mobileSuccess({ ...MOBILE_APP_VERSION_INFO }, "Success", undefined, 200, req);
}
