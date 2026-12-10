import { createAdminClient } from "@/lib/supabase/admin";
import {
  findUniquePrefix,
  generateSuggestedPrefix,
} from "@/lib/madrasa-prefix";
import {
  getAllMadrasasWithPrefixes,
  invalidateMadrasaPrefixDirectoryCache,
} from "@/lib/madrasa-prefix-server";
import {
  isPlatformCheckConstraintError,
  isPlatformSchemaMissingError,
  type PlatformMadrasaStatus,
} from "@/lib/platform-admin";

export interface ProvisionMadrasaInput {
  madrasaName: string;
  contactEmail: string;
  adminName: string;
  adminEmail: string;
  adminPassword: string;
  rawPrefix?: string;
  initialStatus: "pending" | "active";
}

export interface ProvisionMadrasaResult {
  ok: boolean;
  madrasaId?: string;
  madrasaName?: string;
  prefix?: string;
  adminUserId?: string;
  adminName?: string;
  adminEmail?: string;
  platformStatus?: PlatformMadrasaStatus;
  fellBackToActive?: boolean;
  error?: string;
}

const MIN_PASSWORD_LENGTH = 6;

function isDuplicateEmailAuthError(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const text = `${error.code || ""} ${error.message || ""}`.toLowerCase();
  return (
    text.includes("already") ||
    text.includes("registered") ||
    text.includes("exists") ||
    text.includes("duplicate") ||
    text.includes("email_exists")
  );
}

/**
 * Shared madrasa tenant provisioning sequence used by BOTH:
 *   1. Self-registration (`registerMadrasa` in `app/actions/tenant.ts`, `initialStatus: 'pending'`)
 *   2. Platform-admin creation (`createMadrasaFromPlatformAction` in `app/actions/platform.ts`, `initialStatus: 'active'`)
 *
 * Sequence:
 *   prefix resolution -> madrasas insert (with Round 12/13 & metadata fallbacks)
 *   -> supabase.auth.admin.createUser (password passed ONLY here, never logged/stored)
 *   -> public.users insert (role: super_admin)
 *   -> default main branch seed (non-fatal if Round 11 table absent)
 *   -> rollback on any auth/user failure so no orphan madrasa row remains.
 */
export async function provisionMadrasaTenant(
  input: ProvisionMadrasaInput,
  deps?: {
    dbClient?: any;
    existingPrefixes?: string[];
  }
): Promise<ProvisionMadrasaResult> {
  const madrasaName = String(input.madrasaName || "").trim();
  const contactEmail = String(input.contactEmail || "").trim().toLowerCase();
  const adminName = String(input.adminName || "").trim();
  const adminEmail = String(input.adminEmail || "").trim().toLowerCase();
  const adminPassword = String(input.adminPassword || "");
  const rawPrefix = String(input.rawPrefix || "").trim().toUpperCase();

  if (!madrasaName || !contactEmail || !adminName || !adminEmail || !adminPassword) {
    return { ok: false, error: "সকল প্রয়োজনীয় তথ্য পূরণ করুন।" };
  }
  if (!contactEmail.includes("@") || !adminEmail.includes("@")) {
    return { ok: false, error: "সঠিক ইমেইল ঠিকানা দিন।" };
  }
  if (adminPassword.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `পাসওয়ার্ড কমপক্ষে ${MIN_PASSWORD_LENGTH} অক্ষরের হতে হবে।`,
    };
  }

  const supabase = deps?.dbClient || (await createAdminClient());

  // 1. Determine & validate unique prefix
  let existingPrefixes: string[] = [];
  if (deps?.existingPrefixes) {
    existingPrefixes = deps.existingPrefixes.map((p) => p.toUpperCase());
  } else {
    const allMadrasas = await getAllMadrasasWithPrefixes(supabase);
    existingPrefixes = allMadrasas.map((m) => m.prefix.toUpperCase());
  }

  let finalPrefix = rawPrefix.replace(/[^A-Z0-9]/g, "").slice(0, 4);
  if (!finalPrefix) {
    finalPrefix = generateSuggestedPrefix(madrasaName, existingPrefixes);
  } else if (existingPrefixes.includes(finalPrefix)) {
    finalPrefix = findUniquePrefix(finalPrefix, existingPrefixes);
  }

  const initialMetadata = {
    prefix: finalPrefix,
    short_code: finalPrefix,
    presets_state: "empty" as const,
  };

  // 2. Insert into public.madrasas (with pre-migration CHECK & column fallbacks)
  let actualStatus: PlatformMadrasaStatus = input.initialStatus;
  let fellBackToActive = false;

  const tryInsert = async (payload: Record<string, any>) =>
    supabase.from("madrasas").insert(payload).select("id").single();

  let { data: madrasaData, error: madrasaError } = await tryInsert({
    name: madrasaName,
    contact_email: contactEmail,
    subscription_plan: "free",
    metadata: initialMetadata,
    platform_status: input.initialStatus,
  });

  // Pre-migration Round 13 fallback: old CHECK constraint rejects 'pending'
  if (
    madrasaError &&
    input.initialStatus === "pending" &&
    isPlatformCheckConstraintError(madrasaError)
  ) {
    actualStatus = "active";
    fellBackToActive = true;
    const retry = await tryInsert({
      name: madrasaName,
      contact_email: contactEmail,
      subscription_plan: "free",
      metadata: initialMetadata,
      platform_status: "active",
    });
    madrasaData = retry.data;
    madrasaError = retry.error;
  }

  // Pre-migration Round 12 fallback: platform_status column does not exist yet
  if (madrasaError && isPlatformSchemaMissingError(madrasaError)) {
    actualStatus = "active";
    if (input.initialStatus === "pending") fellBackToActive = true;
    const retry = await tryInsert({
      name: madrasaName,
      contact_email: contactEmail,
      subscription_plan: "free",
      metadata: initialMetadata,
    });
    madrasaData = retry.data;
    madrasaError = retry.error;
  }

  // Legacy schema fallback: metadata column missing -> store in registration_no
  if (
    madrasaError &&
    /column|schema cache|does not exist/i.test(madrasaError.message || "")
  ) {
    const retry = await tryInsert({
      name: madrasaName,
      contact_email: contactEmail,
      subscription_plan: "free",
      registration_no: JSON.stringify(initialMetadata),
    });
    madrasaData = retry.data;
    madrasaError = retry.error;
  }

  if (madrasaError || !madrasaData?.id) {
    return {
      ok: false,
      error: madrasaError?.message || "মাদরাসা তৈরিতে সমস্যা হয়েছে।",
    };
  }

  const madrasaId = String(madrasaData.id);

  // 3. Create the Admin User in Supabase Auth (password goes ONLY here)
  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email: adminEmail,
    password: adminPassword,
    email_confirm: true,
  });

  if (authError || !authData?.user?.id) {
    await supabase.from("madrasas").delete().eq("id", madrasaId);
    if (isDuplicateEmailAuthError(authError)) {
      return {
        ok: false,
        error:
          "এই অ্যাডমিন ইমেইল দিয়ে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে। অন্য ইমেইল ব্যবহার করুন।",
      };
    }
    return {
      ok: false,
      error: authError?.message || "ব্যবহারকারী তৈরিতে সমস্যা হয়েছে।",
    };
  }

  const authUserId = String(authData.user.id);

  // 4. Insert public.users row (role: super_admin) and seed default main branch in parallel
  const [userInsertRes] = await Promise.all([
    supabase.from("users").insert({
      id: authUserId,
      madrasa_id: madrasaId,
      role: "super_admin",
      full_name: adminName,
      email: adminEmail,
    }),
    Promise.resolve()
      .then(() =>
        supabase.from("branches").insert({
          madrasa_id: madrasaId,
          name_bn: madrasaName,
          is_main: true,
          is_active: true,
        })
      )
      .catch(() => null),
  ]);

  const userError = userInsertRes?.error;
  if (userError) {
    await Promise.all([
      supabase.auth.admin.deleteUser(authUserId),
      supabase.from("madrasas").delete().eq("id", madrasaId),
    ]);
    return {
      ok: false,
      error: userError.message || "প্রোফাইল তৈরিতে সমস্যা হয়েছে।",
    };
  }

  invalidateMadrasaPrefixDirectoryCache(madrasaId);

  return {
    ok: true,
    madrasaId,
    madrasaName,
    prefix: finalPrefix,
    adminUserId: authUserId,
    adminName,
    adminEmail,
    platformStatus: actualStatus,
    fellBackToActive,
  };
}
