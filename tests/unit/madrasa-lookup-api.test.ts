import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  settingRows: [] as any[],
  madrasaRows: [] as any[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => ({
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        limit: async () => ({
          data: table === "madrasa_settings" ? m.settingRows : [],
          error: null,
        }),
        in: async () => ({
          data: table === "madrasas" ? m.madrasaRows : [],
          error: null,
        }),
      };
      return builder;
    },
  }),
}));

import { GET } from "@/app/api/mobile/madrasa-lookup/route";
import {
  checkMadrasaLookupRateLimit,
  MADRASA_LOOKUP_RATE_LIMIT,
  resetMadrasaLookupRateLimitForTests,
  validateMadrasaLookupSlug,
} from "@/lib/madrasa-lookup";

const API_KEY = "test-mobile-key";

function seedMadrasa(
  id: string,
  name: string,
  slug: string,
  platformStatus: string | null = "active",
  logoUrl: string | null = null
) {
  m.settingRows.push({
    madrasa_id: id,
    setting_value: { slug, enabled: false, logo_url: logoUrl },
  });
  m.madrasaRows.push({
    id,
    name,
    logo_url: logoUrl,
    platform_status: platformStatus,
    // Internal fields that must never appear in the response:
    contact_email: "internal@example.invalid",
    metadata: { secret: "must-not-leak" },
  });
}

function lookupRequest(query: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://app.example.invalid/api/mobile/madrasa-lookup${query}`, {
    headers: { "x-api-key": API_KEY, "x-forwarded-for": "203.0.113.10", ...headers },
  });
}

beforeEach(() => {
  process.env.MOBILE_API_KEY = API_KEY;
  m.settingRows = [];
  m.madrasaRows = [];
  resetMadrasaLookupRateLimitForTests();
});

afterEach(() => {
  delete process.env.MOBILE_API_KEY;
});

describe("madrasa lookup slug validation", () => {
  it("accepts lowercase letters, digits and hyphens", () => {
    expect(validateMadrasaLookupSlug("Jamia-Islamia-2")).toEqual({
      valid: true,
      normalized: "jamia-islamia-2",
    });
  });

  it("rejects reserved and malformed slugs", () => {
    for (const slug of ["api", "platform", "signup", "www", "admin", "-bad", "bad--slug", "bad_slug", "a", ""]) {
      expect(validateMadrasaLookupSlug(slug).valid, slug).toBe(false);
    }
  });
});

describe("GET /api/mobile/madrasa-lookup", () => {
  it("rejects requests without a valid x-api-key", async () => {
    seedMadrasa("m1", "জামিয়া ইসলামিয়া", "jamia-islamia");
    const noKey = await GET(
      new NextRequest("https://app.example.invalid/api/mobile/madrasa-lookup?slug=jamia-islamia")
    );
    expect(noKey.status).toBe(401);
    expect((await noKey.json()).code).toBe("INVALID_API_KEY");

    const wrongKey = await GET(lookupRequest("?slug=jamia-islamia", { "x-api-key": "wrong" }));
    expect(wrongKey.status).toBe(401);
  });

  it("verifies an active madrasa by slug, returning only name/slug/logo_url", async () => {
    seedMadrasa("m1", "জামিয়া ইসলামিয়া", "jamia-islamia", "active", "https://cdn.example.invalid/logo.png");
    const res = await GET(lookupRequest("?slug=JAMIA-ISLAMIA"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      name: "জামিয়া ইসলামিয়া",
      slug: "jamia-islamia",
      logo_url: "https://cdn.example.invalid/logo.png",
    });
    expect(JSON.stringify(body)).not.toContain("must-not-leak");
    expect(JSON.stringify(body)).not.toContain("internal@example.invalid");
  });

  it("finds a madrasa even when its public website is disabled", async () => {
    // seedMadrasa sets enabled:false — app lookup must not depend on it.
    seedMadrasa("m1", "দারুল উলুম", "darul-ulum");
    const res = await GET(lookupRequest("?slug=darul-ulum"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.slug).toBe("darul-ulum");
  });

  it("returns 404 for an unknown slug", async () => {
    seedMadrasa("m1", "জামিয়া ইসলামিয়া", "jamia-islamia");
    const res = await GET(lookupRequest("?slug=unknown-madrasa"));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("MADRASA_NOT_FOUND");
  });

  it("returns the same 404 for inactive madrasas (suspended/pending/rejected)", async () => {
    seedMadrasa("m1", "স্থগিত মাদ্রাসা", "suspended-one", "suspended");
    seedMadrasa("m2", "অপেক্ষমাণ মাদ্রাসা", "pending-one", "pending");
    seedMadrasa("m3", "প্রত্যাখ্যাত মাদ্রাসা", "rejected-one", "rejected");
    for (const slug of ["suspended-one", "pending-one", "rejected-one"]) {
      const res = await GET(lookupRequest(`?slug=${slug}`));
      expect(res.status, slug).toBe(404);
      expect((await res.json()).code).toBe("MADRASA_NOT_FOUND");
    }
  });

  it("rejects reserved/malformed slugs with 400 before any lookup", async () => {
    for (const slug of ["api", "platform", "signup", "www", "bad_slug"]) {
      const res = await GET(lookupRequest(`?slug=${slug}`));
      expect(res.status, slug).toBe(400);
      expect((await res.json()).code).toBe("INVALID_SLUG");
    }
  });

  it("searches by name, excludes inactive, and caps results at 10", async () => {
    for (let i = 1; i <= 14; i++) {
      seedMadrasa(`m${i}`, `জামিয়া মাদ্রাসা ${i}`, `jamia-${i}`);
    }
    seedMadrasa("mx", "জামিয়া বন্ধ মাদ্রাসা", "jamia-closed", "suspended");
    seedMadrasa("my", "অন্য প্রতিষ্ঠান", "other-one");

    const res = await GET(lookupRequest(`?q=${encodeURIComponent("জামিয়া")}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(10);
    expect(body.meta).toEqual({ count: 10, limit: 10 });
    for (const item of body.data) {
      expect(Object.keys(item).sort()).toEqual(["logo_url", "name", "slug"]);
      expect(item.slug).not.toBe("jamia-closed");
      expect(item.slug).not.toBe("other-one");
    }
  });

  it("search also matches slug fragments and ranks exact slug first", async () => {
    seedMadrasa("m1", "আল-আমিন মাদ্রাসা", "al-amin");
    seedMadrasa("m2", "আল-আমিনিয়া মাদ্রাসা", "al-aminia");
    const res = await GET(lookupRequest("?q=al-amin"));
    const body = await res.json();
    expect(body.data.map((d: any) => d.slug)).toEqual(["al-amin", "al-aminia"]);
  });

  it("rejects too-short search queries and missing params", async () => {
    const short = await GET(lookupRequest("?q=a"));
    expect(short.status).toBe(400);
    expect((await short.json()).code).toBe("INVALID_QUERY");

    const missing = await GET(lookupRequest(""));
    expect(missing.status).toBe(400);
    expect((await missing.json()).code).toBe("MISSING_QUERY");
  });

  it("rate limits repeated lookups from the same IP with 429", async () => {
    seedMadrasa("m1", "জামিয়া ইসলামিয়া", "jamia-islamia");
    let lastStatus = 0;
    for (let i = 0; i <= MADRASA_LOOKUP_RATE_LIMIT; i++) {
      const res = await GET(lookupRequest("?slug=jamia-islamia"));
      lastStatus = res.status;
      if (i === MADRASA_LOOKUP_RATE_LIMIT) {
        expect(res.headers.get("Retry-After")).toBeTruthy();
        expect((await res.json()).code).toBe("RATE_LIMITED");
      }
    }
    expect(lastStatus).toBe(429);

    // A different IP is not throttled by the first one's hits.
    const otherIp = await GET(
      lookupRequest("?slug=jamia-islamia", { "x-forwarded-for": "203.0.113.99" })
    );
    expect(otherIp.status).toBe(200);
  });

  it("rate limiter window slides (unit)", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < MADRASA_LOOKUP_RATE_LIMIT; i++) {
      expect(checkMadrasaLookupRateLimit("198.51.100.1", t0 + i).allowed).toBe(true);
    }
    expect(checkMadrasaLookupRateLimit("198.51.100.1", t0 + 1000).allowed).toBe(false);
    expect(checkMadrasaLookupRateLimit("198.51.100.1", t0 + 61_000).allowed).toBe(true);
  });
});
