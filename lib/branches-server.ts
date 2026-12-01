import { cookies } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isMissingBranchSchemaError,
  resolveEffectiveBranchScope,
  SELECTED_BRANCH_COOKIE,
  type BranchRecord,
  type BranchScope,
} from "@/lib/branches";

/**
 * Loads all active branches for a madrasa.
 * Pre-migration safe: if the `branches` table has not been applied yet,
 * synthesizes a single virtual main branch from `madrasas.name` so the app
 * never crashes and single-branch behavior remains 100% unchanged.
 */
export async function loadMadrasaBranches(
  madrasaId: string,
  dbClient?: any
): Promise<{ branches: BranchRecord[]; schemaReady: boolean }> {
  const db = dbClient || (await createAdminClient());
  const { data, error } = await db
    .from("branches")
    .select("*")
    .eq("madrasa_id", madrasaId)
    .eq("is_active", true)
    .order("is_main", { ascending: false })
    .order("created_at", { ascending: true });

  if (!error && Array.isArray(data) && data.length > 0) {
    return { branches: data as BranchRecord[], schemaReady: true };
  }

  if (error && !isMissingBranchSchemaError(error)) {
    throw new Error(error.message);
  }

  // Fallback: either table not migrated yet, or madrasa has no branch rows yet
  const schemaReady = !error;
  const { data: madrasa } = await db
    .from("madrasas")
    .select("id, name, address, phone")
    .eq("id", madrasaId)
    .maybeSingle();

  const syntheticMain: BranchRecord = {
    id: `main-${madrasaId}`,
    madrasa_id: madrasaId,
    name_bn: String(madrasa?.name || "মূল শাখা"),
    name_en: String(madrasa?.name || "Main Branch"),
    address: madrasa?.address || null,
    phone: madrasa?.phone || null,
    is_main: true,
    is_active: true,
  };

  return { branches: [syntheticMain], schemaReady };
}

/**
 * Reads the server-side branch scope for an authenticated user (respecting
 * role-based branch locks and the selected branch cookie).
 */
export async function resolveServerBranchScope(params: {
  madrasaId: string;
  roles: Array<string | null | undefined>;
  userRow?: { branch_id?: string | null; multi_branch_access?: boolean | null } | null;
  requestedBranchId?: string | null;
  dbClient?: any;
}): Promise<BranchScope> {
  const { branches, schemaReady } = await loadMadrasaBranches(
    params.madrasaId,
    params.dbClient
  );

  let requested = params.requestedBranchId ?? null;
  if (!requested) {
    try {
      const store = await cookies();
      requested = store.get(SELECTED_BRANCH_COOKIE)?.value || null;
    } catch {
      requested = null;
    }
  }

  return resolveEffectiveBranchScope({
    madrasaId: params.madrasaId,
    branches,
    roles: params.roles,
    assignedBranchId: params.userRow?.branch_id || null,
    multiBranchAccess: Boolean(params.userRow?.multi_branch_access),
    requestedBranchId: requested,
    schemaReady,
  });
}
