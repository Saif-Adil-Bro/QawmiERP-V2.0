/**
 * FOLLOWUP130 — Quick Setup Guide: server-side signal gathering.
 *
 * Every signal is read from the SAME storage the corresponding module uses,
 * so the guide can never disagree with the app itself:
 *  - profile:  address / phone from the `madrasas` row columns, logo from the
 *              metadata blob (`meta.logo_url`) — exactly the fields
 *              `getMadrasaDetails` (app/actions/tenant.ts) exposes; the logo
 *              is written ONLY into metadata by updateMadrasaDetails.
 *  - session:  madrasa metadata `sessions` array via `getMadrasaMetadata`
 *              (sessions live in the metadata blob, not a table).
 *  - classes / teachers / students / users: head counts on the real tables.
 *  - fees:     hybrid store (lib/fee-store.ts) — customized when stored fee
 *              types exist (metadata `fee_types`, `fee_type_overrides`, or
 *              `fee_types` table); generated when any bill exists (metadata
 *              `student_fees` or `student_fees` table); structured when any
 *              fee structure exists (metadata `fee_structures` or
 *              `fee_structures` table). For grandfathered tenants, none of
 *              the three → DEFAULT_FEE_TYPES soft state; for new empty-start
 *              tenants (`presets_state = "empty"`), fees step is simply not
 *              started (`feeSoft = false`).
 *  - website:  `getMadrasaWebsiteConfig` (madrasa_settings namespace
 *              "website") — done when slug is set AND the site is enabled.
 *
 * Dismissal is stored in `madrasa_settings` namespace "setup_guide",
 * key "state", value { dismissed: boolean }, via lib/structured-config.ts.
 */

import { createAdminClient } from "@/lib/supabase/admin";
import { getMadrasaMetadata } from "@/lib/sessions";
import { getMadrasaWebsiteConfig } from "@/lib/public-website-server";
import { getStructuredMadrasaSetting } from "@/lib/structured-config";
import { getEffectiveBlockedModulesForUser } from "@/lib/module-access-server";
import { isRouteBlocked } from "@/lib/module-access";
import { resolveTenantPresetsState } from "@/lib/fund-utils";
import {
  deriveSetupProgress,
  EMPTY_SETUP_SIGNALS,
  SETUP_GUIDE_NAMESPACE,
  SETUP_GUIDE_SETTING_KEY,
  SETUP_STEPS,
  type SetupProgress,
  type SetupSignals,
} from "@/lib/setup-guide";

export interface SetupGuideState extends SetupProgress {
  signals: SetupSignals;
  dismissed: boolean;
}

async function headCount(
  db: any,
  table: string,
  madrasaId: string
): Promise<number> {
  try {
    const { count, error } = await db
      .from(table)
      .select("id", { count: "exact", head: true })
      .eq("madrasa_id", madrasaId);
    if (error) return 0;
    return typeof count === "number" ? count : 0;
  } catch {
    return 0;
  }
}

export async function gatherSetupSignals(
  madrasaId: string
): Promise<SetupSignals> {
  if (!madrasaId) return { ...EMPTY_SETUP_SIGNALS };
  const db = await createAdminClient();

  const fetchProfile = async () => {
    try {
      const { data } = await db
        .from("madrasas")
        .select("address, phone, contact_phone, logo_url")
        .eq("id", madrasaId)
        .maybeSingle();
      return data || null;
    } catch {
      return null;
    }
  };

  const [
    profileRes,
    meta,
    classesCount,
    teachersCount,
    studentsCount,
    usersCount,
    feeTypesCount,
    studentFeesCount,
    feeStructuresCount,
    website,
  ] = await Promise.all([
    fetchProfile(),
    getMadrasaMetadata(madrasaId).catch(() => ({}) as any),
    headCount(db, "classes", madrasaId),
    headCount(db, "teachers", madrasaId),
    headCount(db, "students", madrasaId),
    headCount(db, "users", madrasaId),
    headCount(db, "fee_types", madrasaId),
    headCount(db, "student_fees", madrasaId),
    headCount(db, "fee_structures", madrasaId),
    getMadrasaWebsiteConfig(madrasaId, db).catch(() => null),
  ]);

  const profile: any = profileRes || {};
  // Logo lives in the metadata blob, NOT the madrasas.logo_url column —
  // updateMadrasaDetails writes it only into the metadata payload and
  // getMadrasaDetails reads `meta.logo_url` (verified in app/actions/tenant.ts).
  const metaLogo = String((meta as any)?.logo_url || "").trim();
  const profileComplete = Boolean(
    String(profile.address || "").trim() &&
      String(profile.phone || profile.contact_phone || "").trim() &&
      (metaLogo || String(profile.logo_url || "").trim())
  );

  const sessions = Array.isArray((meta as any)?.sessions)
    ? (meta as any).sessions
    : [];
  const metaFeeTypes = Array.isArray((meta as any)?.fee_types)
    ? (meta as any).fee_types
    : [];
  const metaFeeTypeOverrides =
    (meta as any)?.fee_type_overrides &&
    typeof (meta as any).fee_type_overrides === "object"
      ? Object.keys((meta as any).fee_type_overrides)
      : [];
  const metaStudentFees = Array.isArray((meta as any)?.student_fees)
    ? (meta as any).student_fees
    : [];
  const metaFeeStructures = Array.isArray((meta as any)?.fee_structures)
    ? (meta as any).fee_structures
    : [];
  const presetsEmpty = resolveTenantPresetsState(meta) === "empty";

  const websiteConfig: any = (website as any)?.config || null;
  const websiteLive = Boolean(
    websiteConfig &&
      String(websiteConfig.slug || "").trim() &&
      websiteConfig.enabled
  );

  return {
    profileComplete,
    sessionsCount: sessions.length,
    classesCount,
    teachersCount,
    studentsCount,
    feeCustomized:
      metaFeeTypes.length > 0 ||
      metaFeeTypeOverrides.length > 0 ||
      feeTypesCount >= 1,
    feeGenerated: metaStudentFees.length > 0 || studentFeesCount >= 1,
    feeStructured: metaFeeStructures.length > 0 || feeStructuresCount >= 1,
    presetsEmpty,
    websiteLive,
    usersCount,
  };
}

export async function isSetupGuideDismissed(
  madrasaId: string
): Promise<boolean> {
  if (!madrasaId) return false;
  try {
    const res = await getStructuredMadrasaSetting(
      madrasaId,
      SETUP_GUIDE_NAMESPACE,
      SETUP_GUIDE_SETTING_KEY
    );
    return Boolean(res?.found && (res.value as any)?.dismissed === true);
  } catch {
    return false;
  }
}

/**
 * Full guide state for a tenant + user: signals, F99-aware step visibility
 * (steps whose target route is blocked for this user are hidden and excluded
 * from progress), and the dismissal flag.
 */
export async function getSetupProgress(
  madrasaId: string,
  userId?: string | null
): Promise<SetupGuideState> {
  const [signals, dismissed] = await Promise.all([
    gatherSetupSignals(madrasaId).catch(() => ({ ...EMPTY_SETUP_SIGNALS })),
    isSetupGuideDismissed(madrasaId),
  ]);

  let hiddenStepIds: string[] = [];
  if (userId) {
    try {
      const access = await getEffectiveBlockedModulesForUser(madrasaId, userId);
      hiddenStepIds = SETUP_STEPS.filter((step) =>
        isRouteBlocked(step.href, access.effectiveBlocked)
      ).map((step) => step.id);
    } catch {
      hiddenStepIds = [];
    }
  }

  return {
    ...deriveSetupProgress(signals, hiddenStepIds),
    signals,
    dismissed,
  };
}
