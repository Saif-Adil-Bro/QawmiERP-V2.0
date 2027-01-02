import { privateResponseHeaders } from './private-response';
import {studentRoles,teacherRoles} from './portal/rules';
import {authUnavailable, currentAppSession, SessionUnavailableError} from "./current-app-session";
import {createStatelessSupabaseClient} from "./supabase/stateless";
export { createStatelessSupabaseClient };
import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertActiveAccount, type ServerPermissionContext } from "@/lib/permissions-server";
import { canReadSchoolFinance, canReadZakatOrFundraising, MODULE_POLICIES, type ModuleKey } from "@/lib/action-authorization";
import { readJsonStore, writeJsonStore } from "@/lib/madrasa-store";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  applyActiveFilter,
  fromIncludingDeleted,
  isMissingDeletedAtError,
  isMissingUpdatedAtError,
  isSoftDeleteCoreTable,
  softDeleteRows,
  type SoftDeleteCoreTable,
} from "@/lib/soft-delete";

export interface MobileMeta {
  page?: number;
  limit?: number;
  total?: number;
  totalPages?: number;
  [key: string]: unknown;
}

export interface MobileAuthContext {
  userId: string;
  email: string;
  madrasaId: string;
  role: string;
  roles: string[];
  permissions: string[];
  deniedPermissions?: string[];
  isPortalUser: boolean;
  user: any;
  userRow: any;
  permCtx: ServerPermissionContext | null;
}

const PORTAL_ROLES = new Set([...studentRoles,...teacherRoles]);

const MEDIA_KEYS = new Set([
  "avatar",
  "avatar_url",
  "photo",
  "photo_url",
  "image",
  "image_url",
  "logo",
  "logo_url",
  "signature",
  "signature_url",
  "attachment",
  "attachment_url",
  "file_url",
  "thumbnail",
  "thumbnail_url",
  "cover_url",
  "qr_url",
  "url",
]);

/**
 * Resolves the public base URL for converting relative paths into full absolute URLs.
 */
export function getBaseUrl(req?: NextRequest | Request): string {
  const envUrl = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  if (envUrl && envUrl.startsWith("http")) {
    return envUrl;
  }
  if (req) {
    const proto =
      req.headers.get("x-forwarded-proto") ||
      (req.headers.get("host")?.includes("localhost") ? "http" : "https");
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
    if (host) {
      return `${proto}://${host}`;
    }
  }
  return "http://localhost:3000";
}

/**
 * Converts a relative URL (e.g., `/uploads/pic.jpg`) into an absolute URL.
 * Leaves already-absolute URLs (`http://`, `https://`, `data:`) untouched.
 */
export function resolveAbsoluteUrl(
  value: string | null | undefined,
  req?: NextRequest | Request
): string | null {
  if (!value || typeof value !== "string") return value ?? null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:")
  ) {
    return trimmed;
  }
  const base = getBaseUrl(req);
  if (trimmed.startsWith("/")) {
    return `${base}${trimmed}`;
  }
  return `${base}/${trimmed}`;
}

/**
 * Recursively resolves relative media URLs in objects and arrays.
 */
export function deepResolveMediaUrls<T>(input: T, req?: NextRequest | Request): T {
  if (!input || typeof input !== "object") return input;
  if (Array.isArray(input)) {
    return input.map((item) => deepResolveMediaUrls(item, req)) as unknown as T;
  }
  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(input as Record<string, any>)) {
    if (typeof val === "string" && MEDIA_KEYS.has(key.toLowerCase())) {
      out[key] = resolveAbsoluteUrl(val, req);
    } else if (val && typeof val === "object") {
      out[key] = deepResolveMediaUrls(val, req);
    } else {
      out[key] = val;
    }
  }
  return out as T;
}

/**
 * Standardized success JSON envelope for Android Retrofit clients.
 */
export function mobileSuccess<T>(
  data: T,
  message = "Success",
  meta?: MobileMeta,
  status = 200,
  req?: NextRequest | Request
): NextResponse {
  const resolvedData = req ? deepResolveMediaUrls(data, req) : data;
  const payload: Record<string, any> = {
    success: true,
    data: resolvedData,
    message,
  };
  if (meta) {
    payload.meta = meta;
  }
  return NextResponse.json(payload, { status, headers: privateResponseHeaders });
}

/**
 * Standardized error JSON envelope for Android Retrofit clients.
 */
export function mobileError(
  message: string,
  status = 400,
  code = "BAD_REQUEST",
  details?: unknown
): NextResponse {
  const payload: Record<string, any> = {
    success: false,
    data: null,
    message,
    code,
  };
  if (details !== undefined) {
    payload.details = details;
  }
  return NextResponse.json(payload, { status, headers: privateResponseHeaders });
}

/**
 * Validates `x-api-key` header against `process.env.MOBILE_API_KEY`.
 * Uses constant-time comparison. If `MOBILE_API_KEY` is not configured in env,
 * allows local development only; missing production configuration denies access.
 */
export function verifyMobileApiKey(req: NextRequest | Request): boolean {
  const expected = (process.env.MOBILE_API_KEY || "").trim();
  if (!expected) {
    return process.env.NODE_ENV !== "production";
  }
  const provided = (req.headers.get("x-api-key") || "").trim();
  if (!provided) return false;

  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Extracts `Authorization: Bearer <token>` from request headers.
 */
export function extractBearerToken(req: NextRequest | Request): string | null {
  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

export interface MobileAuthOptions {
  portalSyncOwner?: "teacher"; // Only the roster-checked teacher mutation endpoint opts in.
  module?: ModuleKey;
  requireWrite?: boolean;
  allowPortalRoles?: boolean;
  /**
   * The route itself scopes portal callers to linked students/own rows, so the
   * module role policy is not applied to portal users (it would deny guardians).
   * Only meaningful together with allowPortalRoles; never skips tenant/account checks.
   */
  portalScoped?: boolean;
  requiredPermissions?: string[];
}

/**
 * Authenticates a mobile API request via `x-api-key` + `Authorization: Bearer <jwt>`.
 * Resolves tenant `madrasaId`, role, permissions, and account status.
 */
export async function authenticateMobileRequest(
  req: NextRequest | Request,
  options: MobileAuthOptions = {}
): Promise<
  | { ok: true; ctx: MobileAuthContext; adminClient: any }
  | { ok: false; response: NextResponse }
> {
  if (!verifyMobileApiKey(req)) {
    return {
      ok: false,
      response: mobileError(
        "অবৈধ বা অনুপস্থিত API Key (x-api-key)।",
        401,
        "INVALID_API_KEY"
      ),
    };
  }

  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      response: mobileError(
        "অননুমোদিত অ্যাক্সেস। Authorization: Bearer <token> আবশ্যক।",
        401,
        "MISSING_BEARER_TOKEN"
      ),
    };
  }

  try {
    const supabase = createStatelessSupabaseClient(token);
    const { data: userData, error: userError } = await supabase.auth.getUser(token);

    if (authUnavailable(userError)) throw new SessionUnavailableError();
    if (userError || !userData?.user) {
      return {
        ok: false,
        response: mobileError(
          "টোকেনটি অবৈধ বা মেয়াদোত্তীর্ণ হয়েছে। পুনরায় লগইন করুন।",
          401,
          "INVALID_TOKEN"
        ),
      };
    }

    const user = userData.user;
    const session = await currentAppSession(supabase);
    if (!session || session.user_id !== user.id)
      return {ok:false,response:mobileError('সেশন বাতিল হয়েছে। আবার লগইন করুন।',401,'SESSION_REVOKED')};
    const adminClient = await createAdminClient();

    const { data: userRow, error: profileError } = await adminClient
      .from("users")
      .select("*, madrasas!madrasa_id(id, name, contact_email, logo_url)")
      .eq("id", user.id).eq("madrasa_id",session.madrasa_id)
      .maybeSingle();
    if (profileError) return {ok:false,response:mobileError("প্রোফাইল যাচাই করা যায়নি।",503,"PROFILE_UNAVAILABLE")};

    const madrasaId = String(
      (userRow as any)?.madrasa_id || ""
    );

    if (!madrasaId) {
      return {
        ok: false,
        response: mobileError(
          "আপনার অ্যাকাউন্টের সাথে কোনো মাদ্রাসা সংযুক্ত নেই।",
          403,
          "NO_MADRASA_LINKED"
        ),
      };
    }

    const activeCheck = await assertActiveAccount(user.id, madrasaId);
    if (!activeCheck.context) throw new SessionUnavailableError();
    if (!activeCheck.allowed) {
      return {
        ok: false,
        response: mobileError(
          activeCheck.error || "অ্যাকাউন্ট সক্রিয় নয়।",
          403,
          "ACCOUNT_INACTIVE"
        ),
      };
    }

    const isPlatformAdmin = (userRow as any)?.is_platform_admin === true;
    let subBundlePromise: Promise<any> | null = null;
    if (!isPlatformAdmin) {
      const [{ checkMadrasaPlatformAccess }, { getMadrasaSubscriptionBundle }] = await Promise.all([
        import("@/lib/platform-admin-server"),
        import("@/lib/subscription-server"),
      ]);
      // Run platform access + fail-open subscription bundle lookups in parallel (zero extra RTT).
      subBundlePromise = getMadrasaSubscriptionBundle(madrasaId, adminClient).catch((subErr) => {
        console.warn("[mobile-api] Subscription lookup failed (fail-open):", subErr);
        return null;
      });
      const access = await checkMadrasaPlatformAccess(madrasaId, adminClient);
      if (!access.allowed) {
        return {
          ok: false,
          response: mobileError(
            access.message || "এই প্রতিষ্ঠানের অ্যাকাউন্ট সক্রিয় নয়।",
            403,
            access.code || "MADRASA_SUSPENDED"
          ),
        };
      }
    }

    const permCtx = activeCheck.context || null;
    const primaryRole = String(
      permCtx?.role || (userRow as any)?.role || "staff"
    ).toLowerCase();
    const roles = (
      permCtx?.roles && permCtx.roles.length > 0 ? permCtx.roles : [primaryRole]
    ).map((r) => String(r).toLowerCase());

    const isPortalUser = [String(userRow?.role).toLowerCase(),primaryRole,...roles].some(r=>PORTAL_ROLES.has(r));
    if (isPortalUser && !options.allowPortalRoles) return {ok:false,response:mobileError('পোর্টালের নির্দিষ্ট API ব্যবহার করুন।',403,'PORTAL_SCOPE_REQUIRED')};

    // Batch 29B: Subscription enforcement on Mobile API (Spec §6.4).
    // INTENTIONAL FAIL-OPEN: subscription lookup failures never lock out an active madrasa.
    // - `blocked` / billing-suspended: denies all mobile requests for non-platform admins.
    // - `read_only`: allows reads; blocks `requireWrite: true` routes with 403 SUBSCRIPTION_READ_ONLY
    //   (soft non-billing message for portal teachers/guardians; spec §4.2 message for staff/admin).
    if (!isPlatformAdmin && subBundlePromise) {
      try {
        const [subBundle, subLib] = await Promise.all([
          subBundlePromise,
          import("@/lib/subscription"),
        ]);
        if (subBundle) {
          const { effective, settings } = subBundle;
          if (effective.access === "blocked") {
            const isSuspended = effective.phase === "suspended";
            return {
              ok: false,
              response: mobileError(
                isSuspended
                  ? subLib.formatSuspendedErrorMessageBn(settings.whatsappNumber)
                  : subLib.formatBlockedErrorMessageBn(settings.whatsappNumber),
                403,
                isSuspended ? subLib.SUBSCRIPTION_SUSPENDED_CODE : subLib.SUBSCRIPTION_BLOCKED_CODE
              ),
            };
          }
          if (
            effective.access === "read_only" &&
            options.requireWrite === true &&
            !subLib.isReadOnlyAllowedActionModule(options.module)
          ) {
            return {
              ok: false,
              response: mobileError(
                isPortalUser
                  ? subLib.formatPortalReadOnlyErrorMessageBn()
                  : subLib.formatReadOnlyErrorMessageBn(settings.whatsappNumber),
                403,
                subLib.SUBSCRIPTION_READ_ONLY_CODE
              ),
            };
          }
        }
      } catch (subErr) {
        console.warn("[mobile-api] Subscription lookup failed (fail-open):", subErr);
      }
    }

    const owner=req.headers.get('X-Qawmi-Sync-Owner');
    const expectedOwner =
      options.portalSyncOwner && isPortalUser
        ? `${madrasaId}:${user.id}:${options.portalSyncOwner}`
        : !isPortalUser
          ? `${madrasaId}:${user.id}:admin`
          : null;
    if (owner && owner !== expectedOwner)
      return {
        ok: false,
        response: mobileError("সিঙ্ক অ্যাকাউন্ট বদলেছে।", 409, "OWNER_CHANGED"),
      };
    const permissions = permCtx?.summary?.effectivePermissions || [];
    const deniedPermissions = permCtx?.summary?.deniedPermissions || [];
    const deniedPermSet = new Set(deniedPermissions);

    // Generic finance tables are school-wide. Guardians and teachers use the linked-portal
    // routes; an unrelated staff role cannot read the school's receipts or donor directory.
    const allUserRoles = Array.from(
      new Set([String(userRow?.role || "").toLowerCase(), primaryRole, ...roles].filter(Boolean))
    );
    const isSuperAdmin =
      primaryRole === "super_admin" || allUserRoles.includes("super_admin");
    const isZakatOrFundraisingModule = Boolean(
      options.module &&
        (options.module.startsWith("zakat") || options.module.startsWith("fundraising"))
    );
    const isFinanceModule = Boolean(
      options.module &&
        (options.module.startsWith("finance") ||
          options.module.startsWith("fee") ||
          options.module === "cashbookClose" ||
          isZakatOrFundraisingModule)
    );

    if (isZakatOrFundraisingModule) {
      if (isPortalUser || !canReadZakatOrFundraising(allUserRoles, permissions, deniedPermissions))
        return {ok:false,response:mobileError('যাকাত/ফান্ডরেইজিং দেখার অনুমতি নেই।',403,'PERMISSION_DENIED')};
    } else if (isFinanceModule) {
      if (isPortalUser || !canReadSchoolFinance(allUserRoles, permissions, deniedPermissions))
        return {ok:false,response:mobileError('হিসাব দেখার অনুমতি নেই।',403,'PERMISSION_DENIED')};
    }

    // Enforce module policy for BOTH reads and writes (keeping finance read exception above)
    if (options.requireWrite && isPortalUser && !options.allowPortalRoles) {
      return {
        ok: false,
        response: mobileError(
          "শিক্ষার্থী/অভিভাবক পোর্টাল থেকে এই পরিবর্তন করার অনুমতি নেই।",
          403,
          "PORTAL_WRITE_FORBIDDEN"
        ),
      };
    }

    if (options.module && !(options.portalScoped && options.allowPortalRoles && isPortalUser)) {
      const policy = MODULE_POLICIES[options.module];
      if (policy) {
        // Enforce denyRoles when not explicitly opted-in for portal read
        if (
          !options.allowPortalRoles &&
          policy.denyRoles?.some((r) => allUserRoles.includes(r.toLowerCase()))
        ) {
          return {
            ok: false,
            response: mobileError(
              policy.errorMessage || "এই মডিউলে আপনার প্রয়োজনীয় অনুমতি নেই।",
              403,
              "PERMISSION_DENIED"
            ),
          };
        }

        const opPerms =
          options.requiredPermissions && options.requiredPermissions.length > 0
            ? options.requiredPermissions
            : policy.permissions || [];

        const shouldCheckPolicyAccess =
          !(options.allowPortalRoles && isPortalUser && !options.requireWrite) &&
          !(isFinanceModule && !options.requireWrite) &&
          Boolean((policy.roles && policy.roles.length > 0) || opPerms.length > 0);

        if (shouldCheckPolicyAccess) {
          const hasRole =
            isSuperAdmin ||
            (policy.roles?.some((r) => allUserRoles.includes(r.toLowerCase())) ?? false);
          const hasWritePerm = opPerms.some((p) => permissions.includes(p) && !deniedPermSet.has(p));
          let hasReadPerm = false;
          let readPermsForDenyCheck: string[] = [];
          if (!options.requireWrite && opPerms.length > 0) {
            const readPerms = new Set<string>(opPerms);
            for (const p of opPerms) {
              const prefix = p.split(".")[0];
              if (prefix) readPerms.add(`${prefix}.view`);
            }
            readPermsForDenyCheck = Array.from(readPerms);
            hasReadPerm = permissions.some((p) => readPerms.has(p) && !deniedPermSet.has(p));
          }

          const checkedPerms = options.requireWrite
            ? opPerms
            : options.requiredPermissions && options.requiredPermissions.length > 0
              ? options.requiredPermissions
              : readPermsForDenyCheck;
          const anyMatchedPermAllowed = options.requireWrite
            ? hasWritePerm
            : options.requiredPermissions && options.requiredPermissions.length > 0
              ? opPerms.some((p) => permissions.includes(p) && !deniedPermSet.has(p))
              : hasWritePerm || hasReadPerm;
          const allExplicitlyDenied =
            checkedPerms.length > 0 &&
            (checkedPerms.every((p) => deniedPermSet.has(p)) ||
              (!anyMatchedPermAllowed && checkedPerms.some((p) => deniedPermSet.has(p))));

          const hasExplicitOpPerms = Boolean(
            options.requiredPermissions && options.requiredPermissions.length > 0
          );
          const authorized = isSuperAdmin
            ? true
            : hasExplicitOpPerms
              ? options.requireWrite
                ? hasWritePerm
                : hasWritePerm || hasReadPerm
              : hasRole || hasWritePerm || hasReadPerm;

          if (allExplicitlyDenied || !authorized) {
            return {
              ok: false,
              response: mobileError(
                policy.errorMessage || "এই মডিউলে আপনার প্রয়োজনীয় অনুমতি নেই।",
                403,
                "PERMISSION_DENIED"
              ),
            };
          }
        }
      }
    } else if (options.requiredPermissions && options.requiredPermissions.length > 0) {
      const hasAny = options.requiredPermissions.some(
        (p) => permissions.includes(p) && !deniedPermSet.has(p)
      );
      const allDenied =
        options.requiredPermissions.every((p) => deniedPermSet.has(p)) ||
        (!hasAny && options.requiredPermissions.some((p) => deniedPermSet.has(p)));
      if (allDenied || (!isSuperAdmin && !hasAny)) {
        return {
          ok: false,
          response: mobileError("এই কাজটি করার অনুমতি আপনার নেই।", 403, "PERMISSION_DENIED"),
        };
      }
    }

    return {
      ok: true,
      adminClient,
      ctx: {
        userId: user.id,
        email: user.email || (userRow as any)?.email || "",
        madrasaId,
        role: primaryRole,
        roles,
        permissions,
        deniedPermissions,
        isPortalUser,
        user,
        userRow,
        permCtx,
      },
    };
  } catch (err: any) {
    if (err instanceof SessionUnavailableError) return {ok:false,response:mobileError("সেশন যাচাই করা যায়নি।",503,"SESSION_UNAVAILABLE")};
    return {
      ok: false,
      response: mobileError(
        err?.message || "অথেনটিকেশন যাচাই করতে সার্ভার ত্রুটি হয়েছে।",
        500,
        "AUTH_ERROR"
      ),
    };
  }
}

/**
 * Parses standard pagination, search, and sorting query parameters.
 */
export function parsePagination(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, parseInt(searchParams.get("limit") || "20", 10) || 20)
  );
  const search = (searchParams.get("search") || searchParams.get("q") || "").trim();
  const sortBy = (searchParams.get("sortBy") || "").trim();
  const sortOrder =
    (searchParams.get("sortOrder") || "desc").toLowerCase() === "asc"
      ? true
      : false;
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  return { page, limit, search, sortBy, ascending: sortOrder, from, to, searchParams };
}

export type MobileWriteCheck = (input: {
  db: Awaited<ReturnType<typeof createAdminClient>>;
  tenant: string;
  actor: string;
  ctx?: MobileAuthContext;
  id?: string;
  operation?: "create" | "update" | "delete";
  payload: Record<string, unknown>;
}) => Promise<NextResponse | undefined>;

export interface TableCrudConfig {
  afterCreate?: (row:any,ctx:MobileAuthContext,db?:Awaited<ReturnType<typeof createAdminClient>>)=>Promise<boolean | void>;
  afterUpdate?: (row:any,ctx:MobileAuthContext,db?:Awaited<ReturnType<typeof createAdminClient>>,previousRow?:any)=>Promise<boolean | void>;
  /** Opt-in: fetch the row before update and pass it to afterUpdate as previousRow. */
  capturePreviousRow?: boolean;
  afterDelete?: (deleted:{id:string},ctx:MobileAuthContext,db?:Awaited<ReturnType<typeof createAdminClient>>)=>Promise<boolean | void>;
  beforeRead?: (input:{req:NextRequest; db:Awaited<ReturnType<typeof createAdminClient>>;tenant:string;id?:string;config:TableCrudConfig})=>Promise<NextResponse|undefined>;
  beforeWrite?: MobileWriteCheck;
  presentRow?: (row:any,ctx:MobileAuthContext)=>any;
  table: string;
  module: ModuleKey;
  writeModule?: ModuleKey;
  deleteModule?: ModuleKey;
  createPermissions?: string[];
  updatePermissions?: string[];
  deletePermissions?: string[];
  select?: string;
  detailSelect?: string;
  searchColumns?: string[];
  readSearchColumns?: (ctx: MobileAuthContext) => string[];
  sortColumns?: string[];
  filterColumns?: string[];
  defaultSort?: string;
  tenantColumn?: string;
  requiredFields?: string[];
  allowPortalRead?: boolean;
  /** Query-param name -> column aliases for equality filters (e.g. date -> log_date). */
  filterAliases?: Record<string, string>;
  /**
   * Opt-in portal-teacher access scoped to student ids. Must return null for any
   * caller that is not an active teacher (guardian/student), which yields 403.
   */
  portalTeacher?: {
    resolveStudentIds: (input: {
      db: Awaited<ReturnType<typeof createAdminClient>>;
      tenant: string;
      ctx: MobileAuthContext;
    }) => Promise<string[] | null>;
    column: string;
  };
}

const DELTA_CURSOR_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

export function encodeDeltaCursor(ts: string, id: string): string | null {
  const parsed = Date.parse(ts);
  const cleanId = String(id || "").trim();
  if (!Number.isFinite(parsed) || !DELTA_CURSOR_ID_RE.test(cleanId)) return null;
  const iso = new Date(parsed).toISOString();
  return Buffer.from(JSON.stringify({ ts: iso, id: cleanId }), "utf8").toString("base64url");
}

export function decodeDeltaCursor(raw: string): { ts: string; id: string } | null {
  if (!raw || raw.length > 512) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    const rawTs = typeof parsed.ts === "string" ? parsed.ts.trim() : "";
    const rawId = typeof parsed.id === "string" ? parsed.id.trim() : "";
    const ms = Date.parse(rawTs);
    if (!Number.isFinite(ms) || !DELTA_CURSOR_ID_RE.test(rawId)) return null;
    return { ts: new Date(ms).toISOString(), id: rawId };
  } catch {
    return null;
  }
}

function stripNestedParens(selectExpr: string): string {
  let out = "";
  let depth = 0;
  for (const ch of selectExpr) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}

function ensureSelectIncludesColumn(
  selectExpr: string | undefined,
  column: string,
): string {
  const base = (selectExpr || "*").trim();
  if (!base || base === "*") return base || "*";
  const topLevel = stripNestedParens(base);
  const re = new RegExp(`(^|[,\\s])${column}(\\b|$)`);
  if (re.test(topLevel)) return base;
  return `${base}, ${column}`;
}

/**
 * Generates standardized GET (list) and POST (create) handlers for any Supabase table.
 */
export function createMobileTableHandlers(config: TableCrudConfig) {
  const tenantCol = config.tenantColumn ?? "madrasa_id";
  const softDeleteEnabled = isSoftDeleteCoreTable(config.table);

  async function GET(req: NextRequest) {
    const auth = await authenticateMobileRequest(req, {
      module: config.module,
      requireWrite: false,
      allowPortalRoles: Boolean(config.allowPortalRead || config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    let portalStudentIds: string[] | null = null;
    if (auth.ctx.isPortalUser && !config.allowPortalRead) {
      portalStudentIds = config.portalTeacher
        ? await config.portalTeacher
            .resolveStudentIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!portalStudentIds) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const alternate=await config.beforeRead?.({req,db:auth.adminClient,tenant:auth.ctx.madrasaId,config});if(alternate) return alternate;
      const { page, limit, search, sortBy, ascending, from, to, searchParams } =
        parsePagination(req);

      const rawUpdatedSince = (searchParams.get("updated_since") || "").trim();
      const rawCursor = (searchParams.get("cursor") || "").trim();
      let updatedSinceIso: string | null = null;
      if (rawUpdatedSince) {
        const ms = Date.parse(rawUpdatedSince);
        if (!/^\d{4}-\d{2}-\d{2}/.test(rawUpdatedSince) || !Number.isFinite(ms)) {
          return mobileError("অবৈধ updated_since তারিখ।", 400, "INVALID_UPDATED_SINCE");
        }
        updatedSinceIso = new Date(ms).toISOString();
      }
      let decodedCursor: { ts: string; id: string } | null = null;
      if (rawCursor) {
        decodedCursor = decodeDeltaCursor(rawCursor);
        if (!decodedCursor) {
          return mobileError("অবৈধ delta cursor।", 400, "INVALID_CURSOR");
        }
      }

      const isDeltaMode = Boolean(updatedSinceIso || decodedCursor);
      const serverTime = new Date().toISOString();

      if (portalStudentIds && config.portalTeacher && portalStudentIds.length === 0) {
        const emptyMeta: MobileMeta = isDeltaMode
          ? {
              page,
              limit,
              total: 0,
              totalPages: 1,
              server_time: serverTime,
              has_more: false,
              next_cursor: null,
              deleted_ids: [],
            }
          : { page, limit, total: 0, totalPages: 1 };
        const emptyRes = mobileSuccess([], "Success", emptyMeta, 200, req);
        emptyRes.headers.set("X-Server-Time", serverTime);
        return emptyRes;
      }

      const searchColumns = config.readSearchColumns?.(auth.ctx) ?? config.searchColumns;
      const buildSearchOrExpr = () => {
        if (!search || !searchColumns?.length) return null;
        // Keep search text a single PostgREST literal, including commas, quotes and parentheses.
        const pattern = JSON.stringify(`%${search}%`);
        return searchColumns.map((col) => `${col}.ilike.${pattern}`).join(",");
      };

      const applySharedFilters = (query: any, extraOrExpr?: string | null) => {
        if (tenantCol) {
          query = query.eq(tenantCol, auth.ctx.madrasaId);
        }
        if (portalStudentIds && config.portalTeacher) {
          query = query.in(config.portalTeacher.column, portalStudentIds);
        }
        const searchOr = buildSearchOrExpr();
        if (searchOr && extraOrExpr) {
          query = query.or(`and(or(${searchOr}),or(${extraOrExpr}))`);
        } else if (searchOr) {
          query = query.or(searchOr);
        } else if (extraOrExpr) {
          query = query.or(extraOrExpr);
        }
        if (config.filterColumns) {
          for (const col of config.filterColumns) {
            const val = searchParams.get(col);
            if (val !== null && val !== "") {
              query = query.eq(col, val);
            }
          }
        }
        for (const [param, col] of Object.entries(config.filterAliases || {})) {
          const val = searchParams.get(param);
          if (val !== null && val !== "" && searchParams.get(col) === null) {
            query = query.eq(col, val);
          }
        }
        return query;
      };

      if (isDeltaMode) {
        const isEpochInitialSync = updatedSinceIso === "1970-01-01T00:00:00.000Z";
        const cursorOrExpr = decodedCursor
          ? `updated_at.gt.${decodedCursor.ts},and(updated_at.eq.${decodedCursor.ts},id.gt.${decodedCursor.id})`
          : null;

        const runDeltaQuery = async (includeDeletedCol: boolean) => {
          let deltaSelect = ensureSelectIncludesColumn(config.select, "updated_at");
          if (includeDeletedCol) {
            deltaSelect = ensureSelectIncludesColumn(deltaSelect, "deleted_at");
          }
          const tableBuilder =
            softDeleteEnabled && includeDeletedCol
              ? fromIncludingDeleted(auth.adminClient, config.table)
              : auth.adminClient.from(config.table);

          let deltaQuery = tableBuilder.select(deltaSelect, { count: "exact" });
          deltaQuery = applySharedFilters(deltaQuery, cursorOrExpr);
          if (softDeleteEnabled && includeDeletedCol && isEpochInitialSync) {
            // Cold initial pull from epoch only ships active rows (no historical tombstone egress)
            deltaQuery = applyActiveFilter(deltaQuery);
          }
          if (updatedSinceIso && typeof deltaQuery.gte === "function") {
            deltaQuery = deltaQuery.gte("updated_at", updatedSinceIso);
          }
          deltaQuery = deltaQuery
            .order("updated_at", { ascending: true })
            .order("id", { ascending: true })
            .range(0, limit);
          return await deltaQuery;
        };

        let usedDeletedAtCol = softDeleteEnabled;
        let deltaRes = await runDeltaQuery(usedDeletedAtCol);
        if (deltaRes.error && usedDeletedAtCol && isMissingDeletedAtError(deltaRes.error)) {
          // Fail-soft before FOLLOWUP171C SQL migration adds `deleted_at` (delta sync stays active)
          usedDeletedAtCol = false;
          deltaRes = await runDeltaQuery(false);
        }

        const { data: deltaData, count: deltaCount, error: deltaError } = deltaRes;
        if (!deltaError) {
          const rawRows = Array.isArray(deltaData) ? deltaData : [];
          const hasMore = rawRows.length > limit;
          const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
          // Compute next_cursor BEFORE splitting active vs deleted_ids so 100%-tombstone pages still advance
          const lastRow = pageRows[pageRows.length - 1];
          const nextCursor =
            hasMore && lastRow?.id
              ? encodeDeltaCursor(
                  String(lastRow.updated_at || lastRow.created_at || serverTime),
                  String(lastRow.id),
                )
              : null;

          const activeRows: any[] = [];
          const deletedIds: string[] = [];
          for (const row of pageRows) {
            if (usedDeletedAtCol && row && row.deleted_at != null) {
              if (row.id) deletedIds.push(String(row.id));
            } else {
              activeRows.push(row);
            }
          }

          const total = typeof deltaCount === "number" ? deltaCount : activeRows.length;
          const res = mobileSuccess(
            config.presentRow
              ? activeRows.map((r: any) => config.presentRow!(r, auth.ctx))
              : activeRows,
            "Success",
            {
              page,
              limit,
              total,
              totalPages: Math.max(1, Math.ceil(total / limit)),
              server_time: serverTime,
              has_more: hasMore,
              next_cursor: nextCursor,
              deleted_ids: deletedIds,
            },
            200,
            req,
          );
          res.headers.set("X-Server-Time", serverTime);
          return res;
        }
        if (!isMissingUpdatedAtError(deltaError)) {
          return mobileError(deltaError.message, 400, "DB_QUERY_ERROR");
        }
        // Fail-soft fallback before FOLLOWUP171B SQL migration adds `updated_at`
      }

      const runStandardList = async (filterActive: boolean) => {
        let query = auth.adminClient
          .from(config.table)
          .select(config.select || "*", { count: "exact" });
        query = applySharedFilters(query);
        if (filterActive) {
          query = applyActiveFilter(query);
        }
        const orderCol =
          (sortBy && (!config.sortColumns || config.sortColumns.includes(sortBy))
            ? sortBy
            : config.defaultSort) || "created_at";
        query = query.order(orderCol, { ascending });
        if (orderCol !== "id") query = query.order("id", { ascending });
        query = query.range(from, to);
        return await query;
      };

      let listRes = await runStandardList(softDeleteEnabled);
      if (listRes.error && softDeleteEnabled && isMissingDeletedAtError(listRes.error)) {
        listRes = await runStandardList(false);
      }
      const { data, count, error } = listRes;
      if (error) {
        return mobileError(error.message, 400, "DB_QUERY_ERROR");
      }

      const total = count ?? (data?.length || 0);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const meta: MobileMeta = isDeltaMode
        ? {
            page,
            limit,
            total,
            totalPages,
            server_time: serverTime,
            has_more: page < totalPages,
            next_cursor: null,
            deleted_ids: [],
            delta_fallback: true,
          }
        : {
            page,
            limit,
            total,
            totalPages,
          };
      const res = mobileSuccess(
        config.presentRow?(data||[]).map((r:any)=>config.presentRow!(r,auth.ctx)):data||[],
        "Success",
        meta,
        200,
        req
      );
      res.headers.set("X-Server-Time", serverTime);
      return res;
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  async function POST(req: NextRequest) {
    const auth = await authenticateMobileRequest(req, {
      module: config.writeModule ?? config.module,
      requireWrite: true,
      requiredPermissions: config.createPermissions,
      allowPortalRoles: Boolean(config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    if (auth.ctx.isPortalUser) {
      const ids = config.portalTeacher
        ? await config.portalTeacher
            .resolveStudentIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!ids) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const body = await req.json();
      if (!body || typeof body !== "object") {
        return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
      }

      if (config.requiredFields) {
        for (const field of config.requiredFields) {
          if (
            body[field] === undefined ||
            body[field] === null ||
            String(body[field]).trim() === ""
          ) {
            return mobileError(
              `প্রয়োজনীয় ফিল্ড অনুপস্থিত: ${field}`,
              400,
              "VALIDATION_ERROR"
            );
          }
        }
      }

      const insertPayload: Record<string, any> = { ...body };
      delete insertPayload.id;
      if (softDeleteEnabled) delete insertPayload.deleted_at;
      if (tenantCol) {
        insertPayload[tenantCol] = auth.ctx.madrasaId;
      }

      const blocked = await config.beforeWrite?.({
        db: auth.adminClient,
        tenant: auth.ctx.madrasaId,
        actor: auth.ctx.userId,
        ctx: auth.ctx,
        operation: "create",
        payload: insertPayload,
      });
      if (blocked) return blocked;
      const { data, error } = await auth.adminClient
        .from(config.table)
        .insert(insertPayload)
        .select(config.detailSelect || config.select || "*")
        .single();

      if (error) {
        return mobileError(error.message, 400, "DB_INSERT_ERROR");
      }

      const audited=await config.afterCreate?.(data,auth.ctx,auth.adminClient);
      return mobileSuccess(config.presentRow?config.presentRow(data,auth.ctx):data, audited===false?"Created; audit needs review (do not resubmit)":"Created successfully", undefined, 201, req);
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  return { GET, POST };
}

/**
 * Generates standardized GET, PATCH, PUT, DELETE handlers for `/api/mobile/<entity>/[id]`.
 */
export function createMobileTableItemHandlers(config: TableCrudConfig) {
  const tenantCol = config.tenantColumn ?? "madrasa_id";
  const softDeleteEnabled = isSoftDeleteCoreTable(config.table);

  async function GET(
    req: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) {
    const auth = await authenticateMobileRequest(req, {
      module: config.module,
      requireWrite: false,
      allowPortalRoles: Boolean(config.allowPortalRead || config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    let portalStudentIds: string[] | null = null;
    if (auth.ctx.isPortalUser && !config.allowPortalRead) {
      portalStudentIds = config.portalTeacher
        ? await config.portalTeacher
            .resolveStudentIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!portalStudentIds) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
      if (portalStudentIds.length === 0) {
        return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
      }
    }

    try {
      const { id } = await context.params;
      const alternate=await config.beforeRead?.({req,db:auth.adminClient,tenant:auth.ctx.madrasaId,config,id});if(alternate) return alternate;
      const runGet = async (filterActive: boolean) => {
        let query = auth.adminClient
          .from(config.table)
          .select(config.detailSelect || config.select || "*")
          .eq("id", id);

        if (tenantCol) {
          query = query.eq(tenantCol, auth.ctx.madrasaId);
        }
        if (portalStudentIds && config.portalTeacher) {
          query = query.in(config.portalTeacher.column, portalStudentIds);
        }
        if (filterActive) {
          query = applyActiveFilter(query);
        }
        return await query.maybeSingle();
      };

      let getRes = await runGet(softDeleteEnabled);
      if (getRes.error && softDeleteEnabled && isMissingDeletedAtError(getRes.error)) {
        getRes = await runGet(false);
      }
      const { data, error } = getRes;
      if (error) return mobileError(error.message, 400, "DB_QUERY_ERROR");
      if (!data) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

      return mobileSuccess(config.presentRow?config.presentRow(data,auth.ctx):data, "Success", undefined, 200, req);
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  async function updateHandler(
    req: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) {
    const auth = await authenticateMobileRequest(req, {
      module: config.writeModule ?? config.module,
      requireWrite: true,
      requiredPermissions: config.updatePermissions,
      allowPortalRoles: Boolean(config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    if (auth.ctx.isPortalUser) {
      const ids = config.portalTeacher
        ? await config.portalTeacher
            .resolveStudentIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!ids) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const { id } = await context.params;
      const body = await req.json();
      if (!body || typeof body !== "object") {
        return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
      }

      const updatePayload: Record<string, any> = { ...body };
      delete updatePayload.id;
      if (softDeleteEnabled) delete updatePayload.deleted_at;
      if (tenantCol) delete updatePayload[tenantCol];

      const blocked = await config.beforeWrite?.({
        db: auth.adminClient,
        tenant: auth.ctx.madrasaId,
        actor: auth.ctx.userId,
        ctx: auth.ctx,
        id,
        operation: "update",
        payload: updatePayload,
      });
      if (blocked) return blocked;

      let previousRow: any = null;
      if (config.capturePreviousRow) {
        let prevQuery = auth.adminClient
          .from(config.table)
          .select(config.detailSelect || config.select || "*")
          .eq("id", id);
        if (tenantCol) prevQuery = prevQuery.eq(tenantCol, auth.ctx.madrasaId);
        const prevRes = await prevQuery.maybeSingle();
        previousRow = prevRes.data || null;
      }

      const runUpdate = async (filterActive: boolean) => {
        let query = auth.adminClient
          .from(config.table)
          .update(updatePayload)
          .eq("id", id);

        if (tenantCol) {
          query = query.eq(tenantCol, auth.ctx.madrasaId);
        }
        if (filterActive) {
          query = applyActiveFilter(query);
        }
        return await query
          .select(config.detailSelect || config.select || "*")
          .maybeSingle();
      };

      let updRes = await runUpdate(softDeleteEnabled);
      if (updRes.error && softDeleteEnabled && isMissingDeletedAtError(updRes.error)) {
        updRes = await runUpdate(false);
      }
      const { data, error } = updRes;

      if (error) return mobileError(error.message, 400, "DB_UPDATE_ERROR");
      if (!data) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

      const synced = await config.afterUpdate?.(data, auth.ctx, auth.adminClient, previousRow);
      return mobileSuccess(config.presentRow?config.presentRow(data,auth.ctx):data, synced===false?"Updated; ledger sync needs review":"Updated successfully", undefined, 200, req);
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  async function DELETE(
    req: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) {
    const auth = await authenticateMobileRequest(req, {
      module: config.deleteModule ?? config.writeModule ?? config.module,
      requireWrite: true,
      requiredPermissions: config.deletePermissions,
      allowPortalRoles: Boolean(config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    if (auth.ctx.isPortalUser) {
      const ids = config.portalTeacher
        ? await config.portalTeacher
            .resolveStudentIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!ids) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const { id } = await context.params;
      const reason=config.beforeWrite ? (await req.json().catch(()=>({})))?.reason : undefined;
      const blocked = await config.beforeWrite?.({
        db: auth.adminClient,
        tenant: auth.ctx.madrasaId,
        actor: auth.ctx.userId,
        ctx: auth.ctx,
        id,
        operation: "delete",
        payload: { reason },
      });
      if (blocked) return blocked;

      let data: any = null;
      let error: any = null;
      if (softDeleteEnabled) {
        const res = await softDeleteRows(
          auth.adminClient,
          config.table as SoftDeleteCoreTable,
          (q) => (tenantCol ? q.eq("id", id).eq(tenantCol, auth.ctx.madrasaId) : q.eq("id", id)),
          { select: "id", maybeSingle: true },
        );
        data = res.data;
        error = res.error;
      } else {
        let query = auth.adminClient.from(config.table).delete().eq("id", id);
        if (tenantCol) {
          query = query.eq(tenantCol, auth.ctx.madrasaId);
        }
        const res = await query.select("id").maybeSingle();
        data = res.data;
        error = res.error;
      }

      if (error) return mobileError(error.message, 400, "DB_DELETE_ERROR");
      if (!data) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

      await config.afterDelete?.({ id: data.id }, auth.ctx, auth.adminClient);
      return mobileSuccess({ id: data.id, deleted: true }, "Deleted successfully");
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  return { GET, PATCH: updateHandler, PUT: updateHandler, DELETE };
}

/**
 * Metadata-backed mobile modules must read/write the SAME merged madrasa
 * metadata as web (`getMadrasaMetadata`: dedicated column merged under the
 * legacy registration_no blob, legacy wins). Reading only the dedicated
 * column (`readJsonStore(..., "meta")`) misses web-issued records whenever
 * the two stores diverge (ID cards, certificates). Security store is
 * unchanged.
 */
async function readMobileMetadataStore(
  madrasaId: string,
  kind: "meta" | "security"
): Promise<Record<string, any>> {
  return kind === "meta"
    ? getMadrasaMetadata(madrasaId)
    : readJsonStore(madrasaId, kind);
}

async function writeMobileMetadataStore(
  madrasaId: string,
  kind: "meta" | "security",
  store: Record<string, any>
): Promise<boolean> {
  return kind === "meta"
    ? saveMadrasaMetadata(madrasaId, store)
    : writeJsonStore(madrasaId, kind, store);
}

export interface MetadataListConfig {
  storeKey: string;
  storeKind?: "meta" | "security";
  module: ModuleKey;
  writeModule?: ModuleKey;
  deleteModule?: ModuleKey;
  createPermissions?: string[];
  updatePermissions?: string[];
  deletePermissions?: string[];
  idPrefix?: string;
  searchFields?: string[];
  requiredFields?: string[];
  /** Each group needs at least one non-empty field (e.g. [["from_date","start_date"]]). */
  requiredAnyOf?: string[][];
  allowPortalRead?: boolean;
  /**
   * Opt-in portal READ limited to linked students (guardian child / teacher roster).
   * Resolver returns null for callers that may not read (=> 403). Writes stay closed.
   */
  portalRead?: {
    resolveStudentIds: (auth: { adminClient: any; ctx: MobileAuthContext }) => Promise<Set<string> | null>;
    studentField: string;
  };
  /**
   * Opt-in portal-teacher access scoped to a field (e.g. class_id).
   * Resolver must return null for non-teacher portal callers (guardian/student -> 403).
   */
  portalTeacher?: {
    resolveAllowedIds: (input: {
      db: Awaited<ReturnType<typeof createAdminClient>>;
      tenant: string;
      ctx: MobileAuthContext;
    }) => Promise<Set<string> | null>;
    field: string;
  };
  presentRow?: (row: any, ctx: MobileAuthContext) => any;
  /** Extra row visibility filter applied after tenant/portal scoping. */
  filterRow?: (row: any, ctx: MobileAuthContext) => boolean;
  beforeCreate?: (input: {
    db?: Awaited<ReturnType<typeof createAdminClient>>;
    body: Record<string, any>;
    ctx: MobileAuthContext;
    items: any[];
    store: Record<string, any>;
  }) => Promise<{ error?: NextResponse; item?: Record<string, any> } | void>;
  beforeUpdate?: (input: {
    db?: Awaited<ReturnType<typeof createAdminClient>>;
    id: string;
    body: Record<string, any>;
    existing: any;
    ctx: MobileAuthContext;
    items: any[];
    store: Record<string, any>;
  }) => Promise<{ error?: NextResponse; patch?: Record<string, any> } | void>;
  beforeDelete?: (input: {
    db?: Awaited<ReturnType<typeof createAdminClient>>;
    id: string;
    existing: any;
    ctx: MobileAuthContext;
    items: any[];
    store: Record<string, any>;
  }) => Promise<NextResponse | undefined>;
}

/**
 * Generates GET (paginated) and POST handlers for array-based modules stored in madrasas.metadata.
 */
export function createMobileMetadataHandlers(config: MetadataListConfig) {
  const kind = config.storeKind || "meta";

  async function GET(req: NextRequest) {
    const auth = await authenticateMobileRequest(req, {
      module: config.module,
      requireWrite: false,
      allowPortalRoles: Boolean(config.allowPortalRead || config.portalRead || config.portalTeacher),
      portalScoped: Boolean(config.portalRead),
    });
    if (!auth.ok) return auth.response;

    let portalIds: Set<string> | null = null;
    let portalFilterField: string | null = null;
    if (auth.ctx.isPortalUser && !config.allowPortalRead) {
      if (config.portalRead) {
        portalIds = await config.portalRead.resolveStudentIds(auth).catch(() => null);
        portalFilterField = config.portalRead.studentField;
      } else if (config.portalTeacher) {
        portalIds = await config.portalTeacher
          .resolveAllowedIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
          .catch(() => null);
        portalFilterField = config.portalTeacher.field;
      }
      if (!portalIds) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const { page, limit, search } = parsePagination(req);
      const store = await readMobileMetadataStore(auth.ctx.madrasaId, kind);
      let items: any[] = (
        Array.isArray(store[config.storeKey]) ? store[config.storeKey] : []
      ).filter((item: any) => !item?.madrasa_id || item.madrasa_id === auth.ctx.madrasaId);
      if (portalIds && portalFilterField) {
        items = items.filter((item: any) => portalIds!.has(String(item?.[portalFilterField!] ?? "")));
      }
      if (config.filterRow) {
        items = items.filter((item: any) => config.filterRow!(item, auth.ctx));
      }

      if (search && config.searchFields && config.searchFields.length > 0) {
        const lower = search.toLowerCase();
        items = items.filter((item) =>
          config.searchFields!.some((field) =>
            String(item?.[field] || "").toLowerCase().includes(lower)
          )
        );
      }

      const total = items.length;
      const start = (page - 1) * limit;
      const paged = items
        .slice(start, start + limit)
        .map((row) => (config.presentRow ? config.presentRow(row, auth.ctx) : row));

      return mobileSuccess(
        paged,
        "Success",
        {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        200,
        req
      );
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  async function POST(req: NextRequest) {
    const auth = await authenticateMobileRequest(req, {
      module: config.writeModule ?? config.module,
      requireWrite: true,
      requiredPermissions: config.createPermissions,
      allowPortalRoles: Boolean(config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    if (auth.ctx.isPortalUser) {
      const ids = config.portalTeacher
        ? await config.portalTeacher
            .resolveAllowedIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!ids) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const body = await req.json();
      if (!body || typeof body !== "object") {
        return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
      }

      if (config.requiredFields) {
        for (const field of config.requiredFields) {
          if (!body[field] || String(body[field]).trim() === "") {
            return mobileError(
              `প্রয়োজনীয় ফিল্ড অনুপস্থিত: ${field}`,
              400,
              "VALIDATION_ERROR"
            );
          }
        }
      }

      for (const group of config.requiredAnyOf || []) {
        if (!group.some((f) => body[f] && String(body[f]).trim() !== "")) {
          return mobileError(
            `প্রয়োজনীয় ফিল্ড অনুপস্থিত: ${group.join(" / ")}`,
            400,
            "VALIDATION_ERROR"
          );
        }
      }

      const store = await readMobileMetadataStore(auth.ctx.madrasaId, kind);
      const items: any[] = Array.isArray(store[config.storeKey])
        ? store[config.storeKey]
        : [];

      let sanitizedBody = body;
      if (config.beforeCreate) {
        const check = await config.beforeCreate({
          db: auth.adminClient,
          body,
          ctx: auth.ctx,
          // Tenant-scoped view only; stray other-tenant rows never influence
          // validation or serial allocation.
          items: items.filter(
            (item: any) => !item?.madrasa_id || item.madrasa_id === auth.ctx.madrasaId
          ),
          store,
        });
        if (check?.error) return check.error;
        if (check?.item) sanitizedBody = check.item;
      }

      const { id: _ignoredId, madrasa_id: _ignoredMadrasaId, ...safeBody } = sanitizedBody;
      const newItem = {
        ...safeBody,
        id: `${config.idPrefix || config.storeKey}_${Date.now()}_${Math.random()
          .toString(36)
          .slice(2, 7)}`,
        madrasa_id: auth.ctx.madrasaId,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      store[config.storeKey] = [newItem, ...items];
      const saved = await writeMobileMetadataStore(auth.ctx.madrasaId, kind, store);
      if (!saved) {
        return mobileError("তথ্য সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
      }

      return mobileSuccess(
        config.presentRow ? config.presentRow(newItem, auth.ctx) : newItem,
        "Created successfully",
        undefined,
        201,
        req
      );
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  return { GET, POST };
}

/**
 * Generates GET, PATCH, PUT, DELETE handlers for a single item in a madrasas.metadata array.
 */
export function createMobileMetadataItemHandlers(config: MetadataListConfig) {
  const kind = config.storeKind || "meta";

  async function GET(
    req: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) {
    const auth = await authenticateMobileRequest(req, {
      module: config.module,
      requireWrite: false,
      allowPortalRoles: Boolean(config.allowPortalRead || config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    let portalIds: Set<string> | null = null;
    if (auth.ctx.isPortalUser && !config.allowPortalRead) {
      portalIds = config.portalTeacher
        ? await config.portalTeacher
            .resolveAllowedIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!portalIds) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const { id } = await context.params;
      const store = await readMobileMetadataStore(auth.ctx.madrasaId, kind);
      const items: any[] = Array.isArray(store[config.storeKey])
        ? store[config.storeKey]
        : [];
      const found = items.find(
        (i) =>
          String(i?.id) === String(id) &&
          (!i?.madrasa_id || i.madrasa_id === auth.ctx.madrasaId)
      );
      if (!found) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
      if (portalIds && config.portalTeacher && !portalIds.has(String(found?.[config.portalTeacher.field] ?? ""))) {
        return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");
      }
      return mobileSuccess(
        config.presentRow ? config.presentRow(found, auth.ctx) : found,
        "Success",
        undefined,
        200,
        req
      );
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  async function updateHandler(
    req: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) {
    const auth = await authenticateMobileRequest(req, {
      module: config.writeModule ?? config.module,
      requireWrite: true,
      requiredPermissions: config.updatePermissions,
      allowPortalRoles: Boolean(config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    if (auth.ctx.isPortalUser) {
      const ids = config.portalTeacher
        ? await config.portalTeacher
            .resolveAllowedIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!ids) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const { id } = await context.params;
      const body = await req.json();
      if (!body || typeof body !== "object") {
        return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
      }
      const store = await readMobileMetadataStore(auth.ctx.madrasaId, kind);
      const items: any[] = Array.isArray(store[config.storeKey])
        ? store[config.storeKey]
        : [];
      const idx = items.findIndex(
        (i) =>
          String(i?.id) === String(id) &&
          (!i?.madrasa_id || i.madrasa_id === auth.ctx.madrasaId)
      );
      if (idx === -1) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

      let safePatch = body;
      if (config.beforeUpdate) {
        const check = await config.beforeUpdate({
          db: auth.adminClient,
          id,
          body,
          existing: items[idx],
          ctx: auth.ctx,
          items,
          store,
        });
        if (check?.error) return check.error;
        if (check?.patch) safePatch = check.patch;
      }

      const { id: _ignoredId, madrasa_id: _ignoredMadrasaId, ...cleanPatch } = safePatch;
      const updated = {
        ...items[idx],
        ...cleanPatch,
        id: items[idx].id,
        madrasa_id: auth.ctx.madrasaId,
        updated_at: new Date().toISOString(),
      };
      items[idx] = updated;
      store[config.storeKey] = items;
      const saved = await writeMobileMetadataStore(auth.ctx.madrasaId, kind, store);
      if (!saved) {
        return mobileError("তথ্য হালনাগাদ সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
      }

      return mobileSuccess(
        config.presentRow ? config.presentRow(updated, auth.ctx) : updated,
        "Updated successfully",
        undefined,
        200,
        req
      );
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  async function DELETE(
    req: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) {
    const auth = await authenticateMobileRequest(req, {
      module: config.deleteModule ?? config.writeModule ?? config.module,
      requireWrite: true,
      requiredPermissions: config.deletePermissions,
      allowPortalRoles: Boolean(config.portalTeacher),
    });
    if (!auth.ok) return auth.response;

    if (auth.ctx.isPortalUser) {
      const ids = config.portalTeacher
        ? await config.portalTeacher
            .resolveAllowedIds({ db: auth.adminClient, tenant: auth.ctx.madrasaId, ctx: auth.ctx })
            .catch(() => null)
        : null;
      if (!ids) {
        return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
      }
    }

    try {
      const { id } = await context.params;
      const store = await readMobileMetadataStore(auth.ctx.madrasaId, kind);
      const items: any[] = Array.isArray(store[config.storeKey])
        ? store[config.storeKey]
        : [];
      const idx = items.findIndex(
        (i) =>
          String(i?.id) === String(id) &&
          (!i?.madrasa_id || i.madrasa_id === auth.ctx.madrasaId)
      );
      if (idx === -1) return mobileError("রেকর্ড খুঁজে পাওয়া যায়নি।", 404, "NOT_FOUND");

      if (config.beforeDelete) {
        const blocked = await config.beforeDelete({
          db: auth.adminClient,
          id,
          existing: items[idx],
          ctx: auth.ctx,
          items,
          store,
        });
        if (blocked) return blocked;
      }

      items.splice(idx, 1);
      store[config.storeKey] = items;
      const saved = await writeMobileMetadataStore(auth.ctx.madrasaId, kind, store);
      if (!saved) {
        return mobileError("মুছে ফেলার পরিবর্তন সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
      }

      return mobileSuccess({ id, deleted: true }, "Deleted successfully");
    } catch (err: any) {
      return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
    }
  }

  return { GET, PATCH: updateHandler, PUT: updateHandler, DELETE };
}
