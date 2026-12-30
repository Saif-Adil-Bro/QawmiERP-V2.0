import crypto from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { logAuditEvent, type AuditEventInput } from "@/lib/audit-log";
import {
  isWebsiteSlugAvailable,
  saveMadrasaWebsiteConfig,
} from "@/lib/public-website-server";
import { validateWebsiteSlug } from "@/lib/public-website";
import {
  createMadrasaFromPlatform,
  type CreatePlatformMadrasaResult,
} from "@/lib/platform-admin-server";
import type { PlatformAdminActor } from "@/lib/platform-admin";
import { getSubdomainBaseDomain, getTenantSubdomainUrl } from "@/lib/subdomain";
import {
  isDuplicateSignupApplication,
  isSignupApplicationsTableMissingError,
  SIGNUP_APPLICATION_DUPLICATE_BN,
  SIGNUP_APPLICATION_SCHEMA_MISSING_BN,
  SIGNUP_APPLICATION_SUBMITTED_BN,
  validateSignupApplicationInput,
  type SignupApplicationInput,
  type SignupApplicationRecord,
  type SignupApplicationStatus,
} from "@/lib/signup-applications";
import {
  appendSignupToGoogleSheet,
  syncSignupStatusToGoogleSheet,
} from "@/lib/google-sheets";

const TABLE = "madrasa_signup_applications";

/** Generates an unambiguous 12-character temporary password using CSPRNG. */
export function generateInitialAdminPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(12);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export interface SubmitSignupApplicationResult {
  ok: boolean;
  applicationId?: string;
  pending?: boolean;
  message?: string;
  schemaMissing?: boolean;
  error?: string;
}

/**
 * Stores a new PENDING madrasa signup application in `public.madrasa_signup_applications`.
 *
 * Security guarantees:
 * - Creates NO `madrasas` row, NO `users` row, and NO Supabase Auth user.
 * - Never stores any password.
 * - Rejects reserved slugs (`platform`, `signup`, etc.), invalid slugs, taken slugs,
 *   and duplicate submissions (`same admin_email + madrasa_name` pending or within 10 min).
 */
export async function submitMadrasaSignupApplication(
  input: SignupApplicationInput,
  deps?: {
    dbClient?: any;
    nowMs?: number;
    appendToSheetFn?: typeof appendSignupToGoogleSheet;
  }
): Promise<SubmitSignupApplicationResult> {
  const validated = validateSignupApplicationInput(input);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const data = validated.data;
  const db = deps?.dbClient || (await createAdminClient());

  // 1. Verify proposed slug is available across existing madrasas
  const slugAvailability = await isWebsiteSlugAvailable(
    data.proposedSlug,
    undefined,
    db
  );
  if (!slugAvailability.available) {
    return {
      ok: false,
      error:
        slugAvailability.error ||
        "এই ওয়েবসাইট স্লাগটি ইতিমধ্যে ব্যবহৃত হয়েছে — অন্য একটি স্লাগ বেছে নিন।",
    };
  }

  // 2. Check for duplicate submission or slug already pending
  const existingRes = await db
    .from(TABLE)
    .select("id, admin_email, madrasa_name, proposed_slug, status, created_at")
    .order("created_at", { ascending: false })
    .limit(200);

  if (existingRes.error) {
    if (isSignupApplicationsTableMissingError(existingRes.error)) {
      return {
        ok: false,
        schemaMissing: true,
        error: SIGNUP_APPLICATION_SCHEMA_MISSING_BN,
      };
    }
    return {
      ok: false,
      error: "আবেদন যাচাই করতে সমস্যা হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  }

  const existingRows = Array.isArray(existingRes.data) ? existingRes.data : [];
  if (
    isDuplicateSignupApplication(
      existingRows,
      { adminEmail: data.adminEmail, madrasaName: data.madrasaName },
      deps?.nowMs
    )
  ) {
    return { ok: false, error: SIGNUP_APPLICATION_DUPLICATE_BN };
  }

  // 3. Insert pending application ONLY — zero tenant or auth creation
  const { data: inserted, error: insertError } = await db
    .from(TABLE)
    .insert({
      madrasa_name: data.madrasaName,
      proposed_slug: slugAvailability.normalized,
      prefix: data.prefix,
      contact_email: data.contactEmail,
      contact_phone: data.contactPhone,
      address: data.address,
      admin_name: data.adminName,
      admin_email: data.adminEmail,
      status: "pending",
    })
    .select("id")
    .single();

  if (insertError || !inserted?.id) {
    if (isSignupApplicationsTableMissingError(insertError)) {
      return {
        ok: false,
        schemaMissing: true,
        error: SIGNUP_APPLICATION_SCHEMA_MISSING_BN,
      };
    }
    return {
      ok: false,
      error: "আবেদন জমা দেওয়া যায়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    };
  }

  // 4. Best-effort mirror to Google Sheets (never blocks signup)
  const appendSheet = deps?.appendToSheetFn || appendSignupToGoogleSheet;
  try {
    await appendSheet({
      applicationId: String(inserted.id),
      submittedAt: deps?.nowMs ? new Date(deps.nowMs) : new Date(),
      madrasaName: data.madrasaName,
      status: "pending",
      proposedSlug: slugAvailability.normalized,
      adminName: data.adminName,
      adminEmail: data.adminEmail,
      contactPhone: data.contactPhone,
      address: data.address,
    });
  } catch (sheetErr: any) {
    console.error("[google-sheets] Unexpected error appending signup row", {
      applicationId: String(inserted.id),
      error: sheetErr?.message || "Unknown error",
    });
  }

  return {
    ok: true,
    applicationId: String(inserted.id),
    pending: true,
    message: SIGNUP_APPLICATION_SUBMITTED_BN,
  };
}

/**
 * Lists signup applications for the platform admin panel, enriched with live
 * slug-availability state for every pending application (using a single query).
 */
export async function listSignupApplications(
  options?: { status?: SignupApplicationStatus | "all" },
  dbClient?: any
): Promise<{
  schemaReady: boolean;
  applications: SignupApplicationRecord[];
  counts: { all: number; pending: number; approved: number; rejected: number };
}> {
  const db = dbClient || (await createAdminClient());

  const [appsRes, websiteRowsRes] = await Promise.all([
    db
      .from(TABLE)
      .select(
        "id, madrasa_name, proposed_slug, prefix, contact_email, contact_phone, address, admin_name, admin_email, status, rejection_reason, approved_madrasa_id, approved_slug, reviewed_by, reviewed_by_email, reviewed_at, created_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(300),
    db
      .from("madrasa_settings")
      .select("madrasa_id, setting_value")
      .eq("namespace", "website")
      .eq("setting_key", "public_website_config"),
  ]);

  if (appsRes.error) {
    if (isSignupApplicationsTableMissingError(appsRes.error)) {
      return {
        schemaReady: false,
        applications: [],
        counts: { all: 0, pending: 0, approved: 0, rejected: 0 },
      };
    }
    return {
      schemaReady: true,
      applications: [],
      counts: { all: 0, pending: 0, approved: 0, rejected: 0 },
    };
  }

  const takenSlugs = new Set<string>();
  if (!websiteRowsRes.error && Array.isArray(websiteRowsRes.data)) {
    for (const row of websiteRowsRes.data as any[]) {
      const s = String(row?.setting_value?.slug || "").trim().toLowerCase();
      if (s) takenSlugs.add(s);
    }
  }

  const allApps: SignupApplicationRecord[] = (
    Array.isArray(appsRes.data) ? appsRes.data : []
  ).map((row: any) => {
    const status = (
      row.status === "approved" || row.status === "rejected"
        ? row.status
        : "pending"
    ) as SignupApplicationStatus;
    const proposedSlug = String(row.proposed_slug || "").trim().toLowerCase();
    let slugAvailable = true;
    let slugConflictReason: string | null = null;
    if (status === "pending") {
      const check = validateWebsiteSlug(proposedSlug);
      if (!check.valid) {
        slugAvailable = false;
        slugConflictReason = check.error || "অবৈধ স্লাগ";
      } else if (takenSlugs.has(check.normalized)) {
        slugAvailable = false;
        slugConflictReason = "এই স্লাগটি ইতিমধ্যে অন্য মাদরাসা ব্যবহার করছে";
      }
    }

    return {
      id: String(row.id),
      madrasa_name: String(row.madrasa_name || "").trim(),
      proposed_slug: proposedSlug,
      prefix: String(row.prefix || "").trim(),
      contact_email: String(row.contact_email || "").trim(),
      contact_phone: String(row.contact_phone || "").trim(),
      address: String(row.address || "").trim(),
      admin_name: String(row.admin_name || "").trim(),
      admin_email: String(row.admin_email || "").trim(),
      status,
      rejection_reason: row.rejection_reason ? String(row.rejection_reason) : null,
      approved_madrasa_id: row.approved_madrasa_id
        ? String(row.approved_madrasa_id)
        : null,
      approved_slug: row.approved_slug ? String(row.approved_slug) : null,
      reviewed_by: row.reviewed_by ? String(row.reviewed_by) : null,
      reviewed_by_email: row.reviewed_by_email ? String(row.reviewed_by_email) : null,
      reviewed_at: row.reviewed_at || null,
      created_at: String(row.created_at || ""),
      updated_at: String(row.updated_at || row.created_at || ""),
      slug_available: slugAvailable,
      slug_conflict_reason: slugConflictReason,
    };
  });

  // Sort pending first, then newest first
  allApps.sort((a, b) => {
    const pa = a.status === "pending" ? 0 : 1;
    const pb = b.status === "pending" ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
    return tb - ta;
  });

  const counts = {
    all: allApps.length,
    pending: allApps.filter((a) => a.status === "pending").length,
    approved: allApps.filter((a) => a.status === "approved").length,
    rejected: allApps.filter((a) => a.status === "rejected").length,
  };

  const statusFilter =
    options?.status && options.status !== "all" ? options.status : null;
  const applications = statusFilter
    ? allApps.filter((a) => a.status === statusFilter)
    : allApps;

  return { schemaReady: true, applications, counts };
}

export interface ApproveSignupApplicationResult {
  ok: boolean;
  madrasaId?: string;
  madrasaName?: string;
  prefix?: string;
  slug?: string;
  subdomainUrl?: string | null;
  adminName?: string;
  adminEmail?: string;
  initialPassword?: string;
  slugConflict?: boolean;
  error?: string;
}

/**
 * Approves a pending signup application (ONLY callable after verifying `is_platform_admin`).
 *
 * Flow:
 * 1. Loads pending application.
 * 2. Re-checks slug validity + uniqueness at approval time (refuses if taken meanwhile).
 * 3. Runs existing `createMadrasaFromPlatform` (which reuses `provisionMadrasaTenant` with `active` status).
 * 4. Persists the public website config with the approved slug enabled.
 * 5. Marks application `approved` with audit columns + writes `PLATFORM_APPLICATION_APPROVED` audit log (NEVER logs password).
 */
export async function approveSignupApplication(
  params: {
    actor: PlatformAdminActor;
    applicationId: string;
    slugOverride?: string;
    prefixOverride?: string;
    initialPassword?: string;
    subscriptionPlanId?: string | null;
    subscriptionStatus?: "trial" | "paid" | "unpaid" | "suspended" | "free" | "lifetime";
    trialDays?: number | null;
  },
  deps?: {
    dbClient?: any;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
    createMadrasaFn?: typeof createMadrasaFromPlatform;
    saveWebsiteFn?: typeof saveMadrasaWebsiteConfig;
    baseDomain?: string | null;
    syncSheetStatusFn?: typeof syncSignupStatusToGoogleSheet;
    initSubscriptionFn?: (input: {
      actor: PlatformAdminActor;
      madrasaId: string;
      madrasaName?: string;
      planId?: string | null;
      status?: "trial" | "paid" | "unpaid" | "suspended" | "free" | "lifetime";
      trialDays?: number | null;
    }) => Promise<unknown>;
  }
): Promise<ApproveSignupApplicationResult> {
  const { actor, applicationId } = params;
  if (!applicationId) {
    return { ok: false, error: "আবেদন আইডি সঠিক নয়।" };
  }

  const db = deps?.dbClient || (await createAdminClient());
  const { data: appRow, error: readErr } = await db
    .from(TABLE)
    .select("*")
    .eq("id", applicationId)
    .maybeSingle();

  if (readErr) {
    if (isSignupApplicationsTableMissingError(readErr)) {
      return { ok: false, error: SIGNUP_APPLICATION_SCHEMA_MISSING_BN };
    }
    return { ok: false, error: "আবেদনের তথ্য পড়া যায়নি।" };
  }

  if (!appRow?.id) {
    return { ok: false, error: "আবেদন খুঁজে পাওয়া যায়নি।" };
  }
  if (appRow.status !== "pending") {
    return {
      ok: false,
      error: "এই আবেদনটি ইতিমধ্যেই পর্যালোচনা করা হয়েছে।",
    };
  }

  // Re-check slug validity & uniqueness at approval time
  const candidateSlug = String(
    params.slugOverride?.trim() || appRow.proposed_slug || ""
  )
    .trim()
    .toLowerCase();
  const slugCheck = await isWebsiteSlugAvailable(candidateSlug, undefined, db);
  if (!slugCheck.available) {
    return {
      ok: false,
      slugConflict: true,
      error:
        slugCheck.reason === "taken"
          ? `স্লাগ "${slugCheck.normalized}" ইতিমধ্যে অন্য একটি মাদরাসা নিয়ে নিয়েছে — অনুগ্রহ করে অন্য একটি স্লাগ নির্বাচন করে আবার অনুমোদন করুন।`
          : slugCheck.error || "ওয়েবসাইট স্লাগটি বৈধ নয় — অন্য একটি স্লাগ দিন।",
    };
  }

  const finalPassword = params.initialPassword?.trim()
    ? params.initialPassword.trim()
    : generateInitialAdminPassword();

  if (finalPassword.length < 6) {
    return { ok: false, error: "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।" };
  }

  // Reuse the EXISTING platform creation path (createMadrasaFromPlatform -> provisionMadrasaTenant)
  const createFn = deps?.createMadrasaFn || createMadrasaFromPlatform;
  const requestedSubStatus = params.subscriptionStatus || "trial";
  const created: CreatePlatformMadrasaResult = await createFn(
    {
      actor,
      madrasaName: String(appRow.madrasa_name || "").trim(),
      contactEmail: String(appRow.contact_email || "").trim(),
      adminName: String(appRow.admin_name || "").trim(),
      adminEmail: String(appRow.admin_email || "").trim(),
      adminPassword: finalPassword,
      rawPrefix:
        params.prefixOverride?.trim() ||
        String(appRow.prefix || "").trim() ||
        undefined,
      subscriptionPlanId: params.subscriptionPlanId ?? null,
      subscriptionStatus: requestedSubStatus,
      trialDays: params.trialDays ?? null,
    },
    {
      dbClient: deps?.dbClient,
      auditWriter: deps?.auditWriter,
    }
  );

  if (!created.ok || !created.madrasaId) {
    return {
      ok: false,
      error: created.error || "আবেদন থেকে মাদরাসা তৈরি করা যায়নি।",
    };
  }

  // If custom createMadrasaFn was injected without subscription init, allow optional fail-soft hook
  if (!created.subscriptionCreated && deps?.initSubscriptionFn) {
    try {
      await deps.initSubscriptionFn({
        actor,
        madrasaId: created.madrasaId,
        madrasaName: created.madrasaName,
        planId: params.subscriptionPlanId ?? null,
        status: requestedSubStatus,
        trialDays: params.trialDays ?? null,
      });
    } catch (subErr: any) {
      console.warn("[signup-applications] Subscription init warning (fail-soft):", subErr?.message);
    }
  }

  // Persist optional phone/address onto madrasas row (best-effort)
  const patch: Record<string, any> = {};
  if (appRow.address) patch.address = String(appRow.address).trim();
  if (appRow.contact_phone) patch.phone = String(appRow.contact_phone).trim();
  if (Object.keys(patch).length > 0) {
    try {
      await db.from("madrasas").update(patch).eq("id", created.madrasaId);
    } catch {
      // non-fatal if column differs on legacy schema
    }
  }

  // Configure the approved subdomain slug in website settings
  const saveWebsite = deps?.saveWebsiteFn || saveMadrasaWebsiteConfig;
  try {
    await saveWebsite(created.madrasaId, {
      slug: slugCheck.normalized,
      enabled: true,
      contact_email: String(appRow.contact_email || "").trim(),
      contact_phone: String(appRow.contact_phone || "").trim(),
      address: String(appRow.address || "").trim(),
    });
  } catch (wsErr: any) {
    console.warn("[signup-applications] Website slug config warning:", wsErr?.message);
  }

  const nowIso = new Date().toISOString();
  await db
    .from(TABLE)
    .update({
      status: "approved",
      approved_madrasa_id: created.madrasaId,
      approved_slug: slugCheck.normalized,
      reviewed_by: actor.userId,
      reviewed_by_email: actor.email,
      reviewed_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", applicationId);

  const auditWriter = deps?.auditWriter || logAuditEvent;
  await auditWriter({
    madrasaId: created.madrasaId,
    actorId: actor.userId,
    actorName: actor.fullName,
    actorEmail: actor.email,
    actorRole: "platform_admin",
    module: "platform",
    action: "PLATFORM_APPLICATION_APPROVED",
    entityType: "signup_application",
    entityId: applicationId,
    entityLabel: created.madrasaName || String(appRow.madrasa_name),
    summary: `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${created.madrasaName}"-এর নিবন্ধন আবেদন অনুমোদন করেছেন (স্লাগ: ${slugCheck.normalized})।`,
    newValue: {
      application_id: applicationId,
      madrasa_id: created.madrasaId,
      approved_slug: slugCheck.normalized,
      prefix: created.prefix,
      admin_email: created.adminEmail,
    },
    metadata: {
      platform_admin_id: actor.userId,
      platform_admin_email: actor.email,
      approved_at: nowIso,
    },
    severity: "INFO",
  });

  // Best-effort status + final slug sync to Google Sheets (never blocks approval)
  const syncSheet = deps?.syncSheetStatusFn || syncSignupStatusToGoogleSheet;
  try {
    await syncSheet({
      applicationId,
      adminEmail: String(appRow.admin_email || "").trim(),
      proposedSlug: String(appRow.proposed_slug || "").trim(),
      status: "approved",
      approvedSlug: slugCheck.normalized,
    });
  } catch (sheetErr: any) {
    console.error("[google-sheets] Unexpected error syncing approved status", {
      applicationId,
      error: sheetErr?.message || "Unknown error",
    });
  }

  const baseDomain =
    deps?.baseDomain !== undefined ? deps.baseDomain : getSubdomainBaseDomain();
  const subdomainUrl = getTenantSubdomainUrl(slugCheck.normalized, baseDomain);

  return {
    ok: true,
    madrasaId: created.madrasaId,
    madrasaName: created.madrasaName,
    prefix: created.prefix,
    slug: slugCheck.normalized,
    subdomainUrl,
    adminName: created.adminName,
    adminEmail: created.adminEmail,
    initialPassword: finalPassword,
  };
}

export interface RejectSignupApplicationResult {
  ok: boolean;
  error?: string;
}

/**
 * Rejects a pending signup application with a mandatory Bengali reason.
 * Creates NO tenant and NO user account.
 */
export async function rejectSignupApplication(
  params: {
    actor: PlatformAdminActor;
    applicationId: string;
    reason: string;
  },
  deps?: {
    dbClient?: any;
    auditWriter?: (input: AuditEventInput) => Promise<unknown>;
    syncSheetStatusFn?: typeof syncSignupStatusToGoogleSheet;
  }
): Promise<RejectSignupApplicationResult> {
  const { actor, applicationId } = params;
  const cleanReason = String(params.reason || "").trim().slice(0, 500);
  if (!applicationId) {
    return { ok: false, error: "আবেদন আইডি সঠিক নয়।" };
  }
  if (!cleanReason || cleanReason.length < 3) {
    return { ok: false, error: "প্রত্যাখ্যানের কারণ উল্লেখ করা আবশ্যক।" };
  }

  const db = deps?.dbClient || (await createAdminClient());
  const { data: appRow, error: readErr } = await db
    .from(TABLE)
    .select("id, madrasa_name, admin_email, proposed_slug, status")
    .eq("id", applicationId)
    .maybeSingle();

  if (readErr) {
    if (isSignupApplicationsTableMissingError(readErr)) {
      return { ok: false, error: SIGNUP_APPLICATION_SCHEMA_MISSING_BN };
    }
    return { ok: false, error: "আবেদনের তথ্য পড়া যায়নি।" };
  }
  if (!appRow?.id) {
    return { ok: false, error: "আবেদন খুঁজে পাওয়া যায়নি।" };
  }
  if (appRow.status !== "pending") {
    return {
      ok: false,
      error: "শুধুমাত্র অপেক্ষমাণ আবেদন প্রত্যাখ্যান করা যাবে।",
    };
  }

  const nowIso = new Date().toISOString();
  const { error: updErr } = await db
    .from(TABLE)
    .update({
      status: "rejected",
      rejection_reason: cleanReason,
      reviewed_by: actor.userId,
      reviewed_by_email: actor.email,
      reviewed_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", applicationId);

  if (updErr) {
    return { ok: false, error: "আবেদন প্রত্যাখ্যান সংরক্ষণ করা যায়নি।" };
  }

  const auditWriter = deps?.auditWriter || logAuditEvent;
  if (actor.madrasaId) {
    await auditWriter({
      madrasaId: actor.madrasaId,
      actorId: actor.userId,
      actorName: actor.fullName,
      actorEmail: actor.email,
      actorRole: "platform_admin",
      module: "platform",
      action: "PLATFORM_APPLICATION_REJECTED",
      entityType: "signup_application",
      entityId: applicationId,
      entityLabel: String(appRow.madrasa_name || applicationId),
      summary: `প্ল্যাটফর্ম অ্যাডমিন (${actor.email}) "${appRow.madrasa_name}"-এর নিবন্ধন আবেদন প্রত্যাখ্যান করেছেন। কারণ: ${cleanReason}`,
      newValue: {
        application_id: applicationId,
        status: "rejected",
        rejection_reason: cleanReason,
        applicant_email: appRow.admin_email,
        proposed_slug: appRow.proposed_slug,
      },
      metadata: {
        platform_admin_id: actor.userId,
        platform_admin_email: actor.email,
        rejected_at: nowIso,
      },
      severity: "WARNING",
    });
  }

  // Best-effort status sync to Google Sheets (never blocks rejection)
  const syncSheet = deps?.syncSheetStatusFn || syncSignupStatusToGoogleSheet;
  try {
    await syncSheet({
      applicationId,
      adminEmail: String(appRow.admin_email || "").trim(),
      proposedSlug: String(appRow.proposed_slug || "").trim(),
      status: "rejected",
    });
  } catch (sheetErr: any) {
    console.error("[google-sheets] Unexpected error syncing rejected status", {
      applicationId,
      error: sheetErr?.message || "Unknown error",
    });
  }

  return { ok: true };
}
