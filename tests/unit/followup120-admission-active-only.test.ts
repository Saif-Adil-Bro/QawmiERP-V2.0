import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ACTIVE_A_ID = "11111111-1111-4111-8111-111111111111";
const ACTIVE_B_ID = "22222222-2222-4222-8222-222222222222";
const SUSPENDED_ID = "33333333-3333-4333-8333-333333333333";
const PENDING_ID = "44444444-4444-4444-8444-444444444444";
const REJECTED_ID = "55555555-5555-4555-8555-555555555555";

let mockDbRows: any[] = [];
let mockLoggedInUser: { id: string; email: string } | null = null;
let mockAuthMadrasaId: string | null = null;
let mockDefaultMadrasaId: string | null = ACTIVE_A_ID;
let mockSubdomainTenant: {
  madrasaId: string;
  madrasaName: string;
  slug: string;
  enabled: boolean;
} | null = null;

function createMockAdminDb() {
  return {
    from(table: string) {
      expect(table).toBe("madrasas");
      return {
        select: () => ({
          order: async () => ({
            data: mockDbRows,
            error: null,
          }),
        }),
      };
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: async () => createMockAdminDb(),
  createClient: async () => ({
    storage: {
      from: () => ({
        getPublicUrl: (key: string) => ({
          data: { publicUrl: `https://storage.local/logos/${key}` },
        }),
      }),
    },
  }),
  getAuthUser: async () => mockLoggedInUser,
}));

vi.mock("@/lib/madrasa-default", () => ({
  getDefaultMadrasaId: async () => mockDefaultMadrasaId,
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: async () => mockAuthMadrasaId,
  getClasses: async () => [],
  getNextClassRoll: async () => ({ nextRoll: "1", existingRolls: [] }),
}));

vi.mock("@/lib/subdomain-server", () => ({
  getRequestSubdomainContext: async () => ({
    slug: mockSubdomainTenant?.slug ?? null,
    tenant: mockSubdomainTenant,
  }),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  computeMadrasasWithPrefixes,
  getAllMadrasasWithPrefixes,
  invalidateMadrasaPrefixDirectoryCache,
} from "@/lib/madrasa-prefix-server";
import { resolveMadrasaForAdmission } from "@/lib/madrasa-resolver";
import { getMadrasaAdmissionProfile } from "@/app/actions/admissions";

describe("FOLLOWUP120 Part 2 — Public Admission Active-Only & No Default Preselection", () => {
  beforeEach(() => {
    invalidateMadrasaPrefixDirectoryCache();
    mockLoggedInUser = null;
    mockAuthMadrasaId = null;
    mockDefaultMadrasaId = ACTIVE_A_ID;
    mockSubdomainTenant = null;

    mockDbRows = [
      {
        id: SUSPENDED_ID,
        name: "টেস্ট সাসপেন্ডেড মাদরাসা",
        registration_no: JSON.stringify({ prefix: "DU", short_code: "test-susp" }),
        metadata: { short_code: "test-susp", id_prefix: "DU" },
        created_at: "2025-12-01T00:00:00.000Z",
        platform_status: "suspended",
      },
      {
        id: ACTIVE_A_ID,
        name: "দারুল উলুম মাদরাসা",
        registration_no: null,
        metadata: {},
        created_at: "2026-01-01T00:00:00.000Z",
        platform_status: "active",
      },
      {
        id: ACTIVE_B_ID,
        name: "মাদরাসাতুল মুসলিমীন",
        registration_no: JSON.stringify({ prefix: "MUSE", short_code: "muse" }),
        metadata: { short_code: "muse", id_prefix: "MUSE" },
        created_at: "2026-01-02T00:00:00.000Z",
        platform_status: "active",
      },
      {
        id: PENDING_ID,
        name: "পেন্ডিং মাদরাসা",
        registration_no: JSON.stringify({ prefix: "PND", short_code: "pending-m" }),
        metadata: { short_code: "pending-m", id_prefix: "PND" },
        created_at: "2026-01-03T00:00:00.000Z",
        platform_status: "pending",
      },
      {
        id: REJECTED_ID,
        name: "রিজেক্টেড মাদরাসা",
        registration_no: JSON.stringify({ prefix: "REJ", short_code: "rejected-m" }),
        metadata: { short_code: "rejected-m", id_prefix: "REJ" },
        created_at: "2026-01-04T00:00:00.000Z",
        platform_status: "rejected",
      },
    ];
  });

  it("1. keeps prefix directory uniqueness across ALL tenants (including suspended) and preserves platform_status on raw", async () => {
    const dir = await getAllMadrasasWithPrefixes();
    expect(dir).toHaveLength(5);

    const suspendedEntry = dir.find((e) => e.id === SUSPENDED_ID);
    const activeAEntry = dir.find((e) => e.id === ACTIVE_A_ID);

    // Suspended tenant keeps prefix "DU" claimed, so Active A ("দারুল উলুম মাদরাসা") is disambiguated to "DUA"
    expect(suspendedEntry?.prefix).toBe("DU");
    expect(suspendedEntry?.raw?.platform_status).toBe("suspended");
    expect(activeAEntry?.prefix).toBe("DUA");
    expect(activeAEntry?.raw?.platform_status).toBe("active");

    // Direct pure computeMadrasasWithPrefixes behavior is unchanged
    const pure = computeMadrasasWithPrefixes(mockDbRows);
    expect(pure.map((p) => p.prefix)).toEqual(["DU", "DUA", "MUSE", "PND", "REJ"]);
  });

  it("2. excludes suspended/pending/rejected tenants from switcher and rejects direct param match (neutral notFound)", async () => {
    // Match by suspended prefix -> null + notFound
    const bySuspPrefix = await getMadrasaAdmissionProfile("DU");
    expect(bySuspPrefix.selectedMadrasa).toBeNull();
    expect(bySuspPrefix.notFound).toBe(true);
    expect(bySuspPrefix.availableMadrasas.map((m) => m.id)).toEqual([ACTIVE_A_ID, ACTIVE_B_ID]);

    // Match by suspended UUID -> null + notFound
    const bySuspId = await getMadrasaAdmissionProfile(SUSPENDED_ID);
    expect(bySuspId.selectedMadrasa).toBeNull();
    expect(bySuspId.notFound).toBe(true);

    // Match by pending short_code -> null + notFound
    const byPending = await getMadrasaAdmissionProfile("pending-m");
    expect(byPending.selectedMadrasa).toBeNull();
    expect(byPending.notFound).toBe(true);

    // Match by rejected name -> null + notFound
    const byRejected = await getMadrasaAdmissionProfile("রিজেক্টেড মাদরাসা");
    expect(byRejected.selectedMadrasa).toBeNull();
    expect(byRejected.notFound).toBe(true);
  });

  it("3. matches active tenants normally by UUID, prefix, short_code, and name", async () => {
    const byPrefix = await getMadrasaAdmissionProfile("MUSE");
    expect(byPrefix.selectedMadrasa?.id).toBe(ACTIVE_B_ID);
    expect(byPrefix.selectedMadrasa?.isSpecificMatch).toBe(true);
    expect(byPrefix.notFound).toBe(false);
    expect(byPrefix.availableMadrasas.map((m) => m.id)).toEqual([ACTIVE_A_ID, ACTIVE_B_ID]);

    const byDisambiguatedPrefix = await getMadrasaAdmissionProfile("DUA");
    expect(byDisambiguatedPrefix.selectedMadrasa?.id).toBe(ACTIVE_A_ID);
    expect(byDisambiguatedPrefix.selectedMadrasa?.isSpecificMatch).toBe(true);

    const byUuid = await getMadrasaAdmissionProfile(ACTIVE_B_ID);
    expect(byUuid.selectedMadrasa?.id).toBe(ACTIVE_B_ID);
  });

  it("4. returns selectedMadrasa=null on generic host with no param even when user is logged in and default madrasa exists", async () => {
    // Simulate a logged-in admin + configured default madrasa
    mockLoggedInUser = { id: "user-1", email: "admin@test.local" };
    mockAuthMadrasaId = ACTIVE_B_ID;
    mockDefaultMadrasaId = ACTIVE_A_ID;

    const barePublic = await getMadrasaAdmissionProfile(null);
    expect(barePublic.selectedMadrasa).toBeNull();
    expect(barePublic.notFound).toBe(false);
    expect(barePublic.isSubdomainLocked).toBe(false);
    expect(barePublic.availableMadrasas.map((m) => m.id)).toEqual([ACTIVE_A_ID, ACTIVE_B_ID]);

    // Same via direct resolver with { allowFallback: false }
    const directPublic = await resolveMadrasaForAdmission("", { allowFallback: false });
    expect(directPublic.selectedMadrasa).toBeNull();
    expect(directPublic.notFound).toBe(false);
  });

  it("5. preserves subdomain lock for active tenant and returns neutral notFound for suspended subdomain tenant", async () => {
    // Active subdomain tenant wins over missing or conflicting param
    mockSubdomainTenant = {
      madrasaId: ACTIVE_B_ID,
      madrasaName: "মাদরাসাতুল মুসলিমীন",
      slug: "muse",
      enabled: true,
    };

    const bareSub = await getMadrasaAdmissionProfile(null);
    expect(bareSub.selectedMadrasa?.id).toBe(ACTIVE_B_ID);
    expect(bareSub.selectedMadrasa?.isSpecificMatch).toBe(true);
    expect(bareSub.isSubdomainLocked).toBe(true);
    expect(bareSub.availableMadrasas.map((m) => m.id)).toEqual([ACTIVE_B_ID]);

    const conflictSub = await getMadrasaAdmissionProfile(ACTIVE_A_ID);
    expect(conflictSub.selectedMadrasa?.id).toBe(ACTIVE_B_ID);
    expect(conflictSub.isSubdomainLocked).toBe(true);

    // Suspended subdomain tenant -> neutral notFound, never leaks or falls back
    mockSubdomainTenant = {
      madrasaId: SUSPENDED_ID,
      madrasaName: "টেস্ট সাসপেন্ডেড মাদরাসা",
      slug: "test-susp",
      enabled: true,
    };

    const suspendedSub = await getMadrasaAdmissionProfile(null);
    expect(suspendedSub.selectedMadrasa).toBeNull();
    expect(suspendedSub.availableMadrasas).toEqual([]);
    expect(suspendedSub.isSubdomainLocked).toBe(true);
    expect(suspendedSub.notFound).toBe(true);
  });

  it("6. verifies app/admission/page.tsx renders primary 'মাদরাসা বাছুন' picker and gates form behind currentMadrasa", () => {
    const pageSrc = fs.readFileSync(
      path.join(process.cwd(), "app/admission/page.tsx"),
      "utf8"
    );
    expect(pageSrc).toContain('data-testid="admission-madrasa-picker"');
    expect(pageSrc).toContain("মাদরাসা বাছুন");
    expect(pageSrc).toContain('data-testid="admission-not-found-notice"');
    expect(pageSrc).toContain('data-testid="admission-not-found-card"');
    expect(pageSrc).toContain("!currentMadrasa ?");
  });
});
