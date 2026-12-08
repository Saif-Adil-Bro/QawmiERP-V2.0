import { getDefaultMadrasaId } from "@/lib/madrasa-default";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAllMadrasasWithPrefixes } from "@/lib/madrasa-prefix-server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { resolveSubdomainTenantPrecedence } from "@/lib/subdomain";
import { getRequestSubdomainContext } from "@/lib/subdomain-server";
import { normalizePlatformStatus } from "@/lib/platform-admin";

export interface MadrasaAdmissionInfo {
  id: string;
  name: string;
  prefix: string;
  short_code: string;
  address?: string;
  phone?: string;
  email?: string;
  logo_url?: string;
  isSpecificMatch: boolean;
}

export interface AvailableAdmissionMadrasa {
  id: string;
  name: string;
  prefix: string;
  short_code: string;
  address?: string;
  phone?: string;
  email?: string;
}

export interface ResolveAdmissionResult {
  selectedMadrasa: MadrasaAdmissionInfo;
  availableMadrasas: AvailableAdmissionMadrasa[];
  isSubdomainLocked?: boolean;
  notFound?: boolean;
}

export interface ResolvePublicAdmissionResult {
  selectedMadrasa: MadrasaAdmissionInfo | null;
  availableMadrasas: AvailableAdmissionMadrasa[];
  isSubdomainLocked?: boolean;
  notFound?: boolean;
}

export interface ResolveMadrasaForAdmissionOptions {
  /**
   * When `false` (public admission / explicit-selection path), no tenant is
   * preselected when neither a valid active identifier nor an active subdomain
   * lock is present (`selectedMadrasa: null` — skips logged-in user and default
   * tenant fallthrough).
   * Defaults to `true` for legacy callers that expect a guaranteed fallback.
   */
  allowFallback?: boolean;
}

function isMadrasaRowActive(entry: { raw?: any }): boolean {
  return normalizePlatformStatus(entry?.raw?.platform_status) === "active";
}

function safeParseMadrasaMeta(raw: any): Record<string, any> {
  if (typeof raw?.registration_no === "string" && raw.registration_no.startsWith("{")) {
    try {
      return JSON.parse(raw.registration_no) || {};
    } catch {
      return raw?.metadata || {};
    }
  }
  return raw?.metadata || {};
}

/**
 * Resolves which madrasa should receive the admission application.
 *
 * - Filters strictly to `platform_status === 'active'` tenants (suspended, pending,
 *   and rejected tenants never appear in `availableMadrasas` and never match).
 * - On a tenant subdomain (`<slug>.qawmierp.shop`), the subdomain host wins over a
 *   missing or conflicting query parameter and locks the picker to that active tenant.
 *   If the subdomain's tenant is non-active (e.g. suspended), returns neutral not-found.
 * - With `{ allowFallback: false }` (public `/admission` path): when no identifier is
 *   provided (or identifier does not match an active tenant) and not subdomain-locked,
 *   returns `selectedMadrasa: null` without falling through to a logged-in user or
 *   default tenant.
 */
export async function resolveMadrasaForAdmission(
  identifier: string | null | undefined,
  options: { allowFallback: false }
): Promise<ResolvePublicAdmissionResult>;
export async function resolveMadrasaForAdmission(
  identifier?: string | null,
  options?: { allowFallback?: true }
): Promise<ResolveAdmissionResult>;
export async function resolveMadrasaForAdmission(
  identifier?: string | null,
  options?: ResolveMadrasaForAdmissionOptions
): Promise<ResolveAdmissionResult | ResolvePublicAdmissionResult>;
export async function resolveMadrasaForAdmission(
  identifier?: string | null,
  options: ResolveMadrasaForAdmissionOptions = {}
): Promise<ResolveAdmissionResult | ResolvePublicAdmissionResult> {
  const allowFallback = options.allowFallback !== false;

  try {
    const [, allMadrasas, subdomainCtx] = await Promise.all([
      createAdminClient(),
      getAllMadrasasWithPrefixes(),
      getRequestSubdomainContext(),
    ]);

    // Filter at admission resolver level ONLY (directory prefix uniqueness stays across all rows)
    const activeMadrasas = allMadrasas.filter(isMadrasaRowActive);

    const precedence = resolveSubdomainTenantPrecedence(
      subdomainCtx.tenant?.madrasaId ?? null,
      identifier
    );

    const availableMadrasas: AvailableAdmissionMadrasa[] = activeMadrasas.map((m) => {
      const meta = safeParseMadrasaMeta(m.raw);
      return {
        id: m.id,
        name: m.name,
        prefix: m.prefix,
        short_code: meta.short_code || m.prefix.toLowerCase(),
        address: m.raw?.address || "",
        phone: m.raw?.contact_phone || m.raw?.phone || "",
        email: m.raw?.contact_email || m.raw?.email || "",
      };
    });

    // If subdomain host resolved to a tenant that exists in directory as non-active (suspended/pending/rejected),
    // treat as neutral not-found and never expose or fall through to another tenant.
    if (precedence.isSubdomainLocked && subdomainCtx.tenant?.madrasaId) {
      const rawSubdomainEntry = allMadrasas.find(
        (m) => m.id === subdomainCtx.tenant!.madrasaId
      );
      if (rawSubdomainEntry && !isMadrasaRowActive(rawSubdomainEntry)) {
        return {
          selectedMadrasa: null,
          availableMadrasas: [],
          isSubdomainLocked: true,
          notFound: true,
        };
      }
    }

    let cleanInput = (precedence.effectiveIdentifier || "").trim();
    try {
      cleanInput = decodeURIComponent(cleanInput).trim();
    } catch {}
    const lowerInput = cleanInput.toLowerCase();

    // 1. Try matching with effective identifier against ACTIVE madrasas only
    if (lowerInput) {
      // a. Match full ID (exact 36-char UUID)
      let match = activeMadrasas.find((m) => m.id.toLowerCase() === lowerInput);

      // b. Match Prefix (e.g. AHM, MSM, MT, ABH) - High priority to prevent short UUID collisions
      if (!match) {
        match = activeMadrasas.find((m) => m.prefix.toLowerCase() === lowerInput);
      }

      // c. Match short_code, slug, or metadata code
      if (!match) {
        match = activeMadrasas.find((m) => {
          const meta = safeParseMadrasaMeta(m.raw);
          const sc = (meta.short_code || meta.slug || meta.code || "").toLowerCase();
          return sc === lowerInput;
        });
      }

      // d. Match short UUID (ONLY if input is at least 8 characters and valid hex)
      if (!match && lowerInput.length >= 8 && /^[0-9a-f-]+$/i.test(lowerInput)) {
        match = activeMadrasas.find((m) => m.id.toLowerCase().startsWith(lowerInput));
      }

      // e. Match by exact name first, then name keyword (only if at least 3 chars)
      if (!match) {
        match = activeMadrasas.find((m) => m.name.toLowerCase() === lowerInput);
      }
      if (!match && lowerInput.length >= 3) {
        match = activeMadrasas.find((m) => m.name.toLowerCase().includes(lowerInput));
      }

      if (match) {
        let logo_url = "";
        try {
          const supabase = await createClient();
          const { data: logoData } = supabase.storage
            .from("logos")
            .getPublicUrl(`madrasa_logo_${match.id}.png`);
          logo_url = logoData?.publicUrl || "";
        } catch {}

        return {
          selectedMadrasa: {
            id: match.id,
            name: match.name,
            prefix: match.prefix,
            short_code: match.prefix.toLowerCase(),
            address: match.raw?.address || "",
            phone: match.raw?.contact_phone || match.raw?.phone || "",
            email: match.raw?.contact_email || match.raw?.email || "",
            logo_url,
            isSpecificMatch: true,
          },
          availableMadrasas: precedence.isSubdomainLocked
            ? availableMadrasas.filter((m) => m.id === match.id)
            : availableMadrasas,
          isSubdomainLocked: precedence.isSubdomainLocked,
          notFound: false,
        };
      }
    }

    // If locked to an active tenant subdomain, never fall through to another signed-in user or default madrasa
    if (precedence.isSubdomainLocked && subdomainCtx.tenant) {
      const fallbackPrefix = subdomainCtx.tenant.slug.slice(0, 4).toUpperCase();
      return {
        selectedMadrasa: {
          id: subdomainCtx.tenant.madrasaId,
          name: subdomainCtx.tenant.madrasaName,
          prefix: fallbackPrefix,
          short_code: subdomainCtx.tenant.slug,
          isSpecificMatch: true,
        },
        availableMadrasas: [
          {
            id: subdomainCtx.tenant.madrasaId,
            name: subdomainCtx.tenant.madrasaName,
            prefix: fallbackPrefix,
            short_code: subdomainCtx.tenant.slug,
          },
        ],
        isSubdomainLocked: true,
        notFound: false,
      };
    }

    // FOLLOWUP120: Public admission path — never preselect logged-in user or default tenant.
    // When an explicit identifier did not match any active tenant, flag `notFound: true` neutrally.
    if (!allowFallback) {
      return {
        selectedMadrasa: null,
        availableMadrasas,
        isSubdomainLocked: false,
        notFound: Boolean(lowerInput),
      };
    }

    // 2. Legacy fallback: check logged-in user's madrasa (active only)
    try {
      const supabase = await createClient();
      const user = await getAuthUser(supabase);
      if (user?.id) {
        const userMadrasaId = await getAuthMadrasaId(supabase, user);
        if (userMadrasaId) {
          const match = activeMadrasas.find((m) => m.id === userMadrasaId);
          if (match) {
            return {
              selectedMadrasa: {
                id: match.id,
                name: match.name,
                prefix: match.prefix,
                short_code: match.prefix.toLowerCase(),
                address: match.raw?.address || "",
                phone: match.raw?.contact_phone || match.raw?.phone || "",
                email: match.raw?.contact_email || match.raw?.email || "",
                isSpecificMatch: false,
              },
              availableMadrasas,
            };
          }
        }
      }
    } catch {}

    // 3. Legacy fallback: DEFAULT_MADRASA_ID env → oldest active madrasa
    const defaultId = await getDefaultMadrasaId();
    let defaultMatch = defaultId ? activeMadrasas.find((m) => m.id === defaultId) : undefined;

    if (!defaultMatch && activeMadrasas.length > 0) {
      defaultMatch = activeMadrasas[0];
    }

    if (defaultMatch) {
      return {
        selectedMadrasa: {
          id: defaultMatch.id,
          name: defaultMatch.name,
          prefix: defaultMatch.prefix,
          short_code: defaultMatch.prefix.toLowerCase(),
          address: defaultMatch.raw?.address || "",
          phone: defaultMatch.raw?.contact_phone || defaultMatch.raw?.phone || "",
          email: defaultMatch.raw?.contact_email || defaultMatch.raw?.email || "",
          isSpecificMatch: false,
        },
        availableMadrasas,
      };
    }

    return {
      selectedMadrasa: {
        id: "default_madrasa_id",
        name: "কওমি মাদরাসা",
        prefix: "QM",
        short_code: "qm",
        isSpecificMatch: false,
      },
      availableMadrasas: [],
    };
  } catch (err) {
    console.error("Error in resolveMadrasaForAdmission:", err);
    if (!allowFallback) {
      return {
        selectedMadrasa: null,
        availableMadrasas: [],
        isSubdomainLocked: false,
        notFound: false,
      };
    }
    return {
      selectedMadrasa: {
        id: "default_madrasa_id",
        name: "কওমি মাদরাসা",
        prefix: "QM",
        short_code: "qm",
        isSpecificMatch: false,
      },
      availableMadrasas: [],
    };
  }
}
