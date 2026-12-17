import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { DEFAULT_SYSTEM_ROLES } from "@/lib/permissions";
import { validateMobileCustomRoleCreate } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "roles",
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  const store = await readJsonStore(auth.ctx.madrasaId, "security");
  const customRoles = Array.isArray(store.custom_roles) ? store.custom_roles : [];

  return mobileSuccess(
    {
      system_roles: DEFAULT_SYSTEM_ROLES,
      custom_roles: customRoles,
      all_roles: [...DEFAULT_SYSTEM_ROLES, ...customRoles],
    },
    "Success",
    undefined,
    200,
    req
  );
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "roles",
    requireWrite: true,
    requiredPermissions: ["role.create"],
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    if (!body || typeof body !== "object") {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    const store = await readJsonStore(auth.ctx.madrasaId, "security");
    const customRoles = Array.isArray(store.custom_roles) ? store.custom_roles : [];
    const validated = validateMobileCustomRoleCreate(body, customRoles, auth.ctx);
    if (!validated.ok) return validated.response;

    store.custom_roles = [validated.role, ...customRoles];
    const saved = await writeJsonStore(auth.ctx.madrasaId, "security", store);
    if (!saved) {
      return mobileError("রোল সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    return mobileSuccess(validated.role, "রোল তৈরি হয়েছে।", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
