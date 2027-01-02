import { describe, expect, it } from "vitest";
import {
  enrichMadrasaLogo,
  fetchMadrasaLogoUrl,
  metaLogoUrlFromStores,
  resolveMadrasaLogoUrl,
  sanitizeMadrasaLogoUrl,
  websiteLogoUrlFromSettingValue,
} from "@/lib/madrasa-logo";
import { lookupMadrasaBySlug, searchMadrasasByName } from "@/lib/madrasa-lookup";

const COLUMN_LOGO = "https://cdn.example.invalid/column-logo.png";
const META_LOGO = "https://i.ibb.co/example/meta-logo.png";
const WEBSITE_LOGO = "https://cdn.example.invalid/website-logo.png";

describe("resolveMadrasaLogoUrl precedence", () => {
  it("meta-only logo resolves (production case: column empty, meta holds the logo)", () => {
    expect(
      resolveMadrasaLogoUrl({ columnLogoUrl: null, metaLogoUrl: META_LOGO })
    ).toBe(META_LOGO);
    expect(resolveMadrasaLogoUrl({ columnLogoUrl: "", metaLogoUrl: META_LOGO })).toBe(
      META_LOGO
    );
  });

  it("column-only logo resolves", () => {
    expect(resolveMadrasaLogoUrl({ columnLogoUrl: COLUMN_LOGO })).toBe(COLUMN_LOGO);
  });

  it("website-config-only logo resolves", () => {
    expect(resolveMadrasaLogoUrl({ websiteLogoUrl: WEBSITE_LOGO })).toBe(WEBSITE_LOGO);
  });

  it("column wins over meta, meta wins over website config", () => {
    expect(
      resolveMadrasaLogoUrl({
        columnLogoUrl: COLUMN_LOGO,
        metaLogoUrl: META_LOGO,
        websiteLogoUrl: WEBSITE_LOGO,
      })
    ).toBe(COLUMN_LOGO);
    expect(
      resolveMadrasaLogoUrl({ metaLogoUrl: META_LOGO, websiteLogoUrl: WEBSITE_LOGO })
    ).toBe(META_LOGO);
  });

  it("all sources empty -> null (app fallback icon)", () => {
    expect(resolveMadrasaLogoUrl({})).toBeNull();
    expect(
      resolveMadrasaLogoUrl({ columnLogoUrl: null, metaLogoUrl: "", websiteLogoUrl: "  " })
    ).toBeNull();
  });

  it("broken values fall through to the next source instead of being sent", () => {
    expect(
      resolveMadrasaLogoUrl({
        columnLogoUrl: "not a url",
        metaLogoUrl: META_LOGO,
        websiteLogoUrl: WEBSITE_LOGO,
      })
    ).toBe(META_LOGO);
    expect(
      resolveMadrasaLogoUrl({
        columnLogoUrl: "javascript:alert(1)",
        metaLogoUrl: "://broken",
        websiteLogoUrl: WEBSITE_LOGO,
      })
    ).toBe(WEBSITE_LOGO);
    expect(
      resolveMadrasaLogoUrl({
        columnLogoUrl: "ftp://example.invalid/logo.png",
        metaLogoUrl: 42,
        websiteLogoUrl: { url: WEBSITE_LOGO },
      })
    ).toBeNull();
  });
});

describe("sanitizeMadrasaLogoUrl", () => {
  it("keeps http/https and root-relative paths (mobileSuccess absolutizes relative)", () => {
    expect(sanitizeMadrasaLogoUrl(" https://cdn.example.invalid/a.png ")).toBe(
      "https://cdn.example.invalid/a.png"
    );
    expect(sanitizeMadrasaLogoUrl("http://cdn.example.invalid/a.png")).toBe(
      "http://cdn.example.invalid/a.png"
    );
    expect(sanitizeMadrasaLogoUrl("/uploads/logo.png")).toBe("/uploads/logo.png");
  });

  it("drops data:, protocol-relative, bare-relative and unsafe values", () => {
    // data: is dropped on purpose: the Android image loader cannot be
    // relied on to render it and it would bloat every response.
    expect(sanitizeMadrasaLogoUrl("data:image/png;base64,iVBORw0KGgo=")).toBeNull();
    expect(sanitizeMadrasaLogoUrl("//evil.example.invalid/logo.png")).toBeNull();
    expect(sanitizeMadrasaLogoUrl("uploads/logo.png")).toBeNull();
    expect(sanitizeMadrasaLogoUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMadrasaLogoUrl("/uploads/my logo.png")).toBeNull();
    expect(sanitizeMadrasaLogoUrl(null)).toBeNull();
    expect(sanitizeMadrasaLogoUrl(undefined)).toBeNull();
    expect(sanitizeMadrasaLogoUrl("")).toBeNull();
  });
});

describe("metaLogoUrlFromStores (merged metadata precedence)", () => {
  it("legacy registration_no JSON logo wins over the dedicated column", () => {
    expect(
      metaLogoUrlFromStores(
        "https://cdn.example.invalid/dedicated.png",
        JSON.stringify({ logo_url: META_LOGO, reg_no: "123" })
      )
    ).toBe(META_LOGO);
  });

  it("a cleared legacy logo (empty string) does not resurrect the dedicated one", () => {
    expect(
      metaLogoUrlFromStores("https://cdn.example.invalid/dedicated.png", '{"logo_url":""}')
    ).toBe("");
  });

  it("dedicated value applies when legacy has no logo key or is a plain reg no", () => {
    expect(metaLogoUrlFromStores(META_LOGO, '{"reg_no":"123"}')).toBe(META_LOGO);
    expect(metaLogoUrlFromStores(META_LOGO, "REG-123")).toBe(META_LOGO);
    expect(metaLogoUrlFromStores(META_LOGO, "{corrupt json")).toBe(META_LOGO);
    expect(metaLogoUrlFromStores(null, null)).toBeNull();
  });
});

describe("websiteLogoUrlFromSettingValue", () => {
  it("reads object and JSON-string setting values", () => {
    expect(websiteLogoUrlFromSettingValue({ logo_url: WEBSITE_LOGO })).toBe(WEBSITE_LOGO);
    expect(
      websiteLogoUrlFromSettingValue(JSON.stringify({ logo_url: WEBSITE_LOGO }))
    ).toBe(WEBSITE_LOGO);
    expect(websiteLogoUrlFromSettingValue("not json")).toBeNull();
    expect(websiteLogoUrlFromSettingValue(null)).toBeNull();
  });
});

/** Minimal Supabase-shaped fake recording which tables were queried. */
function fakeDb(opts: {
  madrasaRow?: any;
  websiteRow?: any;
  madrasaErrorOnce?: any;
}) {
  const queries: string[] = [];
  let madrasaCalls = 0;
  const db = {
    queries,
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => {
          queries.push(table);
          if (table === "madrasas") {
            madrasaCalls += 1;
            if (opts.madrasaErrorOnce && madrasaCalls === 1) {
              return { data: null, error: opts.madrasaErrorOnce };
            }
            return { data: opts.madrasaRow ?? null, error: null };
          }
          return { data: opts.websiteRow ?? null, error: null };
        },
      };
      return builder;
    },
  };
  return db;
}

describe("fetchMadrasaLogoUrl", () => {
  it("usable column logo returns with no extra query", async () => {
    const db = fakeDb({});
    await expect(
      fetchMadrasaLogoUrl(db, "tenant-1", { columnLogoUrl: COLUMN_LOGO })
    ).resolves.toBe(COLUMN_LOGO);
    expect(db.queries).toEqual([]);
  });

  it("meta-only logo (legacy blob) resolves when the column is empty", async () => {
    const db = fakeDb({
      madrasaRow: {
        logo_url: null,
        meta_logo: null,
        registration_no: JSON.stringify({ logo_url: META_LOGO }),
      },
    });
    await expect(
      fetchMadrasaLogoUrl(db, "tenant-1", { columnLogoUrl: null })
    ).resolves.toBe(META_LOGO);
    expect(db.queries).toEqual(["madrasas"]);
  });

  it("dedicated metadata logo resolves when the column is empty", async () => {
    const db = fakeDb({
      madrasaRow: { logo_url: "", meta_logo: META_LOGO, registration_no: "REG-1" },
    });
    await expect(fetchMadrasaLogoUrl(db, "tenant-1", {})).resolves.toBe(META_LOGO);
  });

  it("website-config-only logo resolves after column and meta miss", async () => {
    const db = fakeDb({
      madrasaRow: { logo_url: null, meta_logo: null, registration_no: null },
      websiteRow: { website_logo: WEBSITE_LOGO },
    });
    await expect(fetchMadrasaLogoUrl(db, "tenant-1", {})).resolves.toBe(WEBSITE_LOGO);
    expect(db.queries).toEqual(["madrasas", "madrasa_settings"]);
  });

  it("known meta from the caller skips the madrasas query (portal snapshot)", async () => {
    const db = fakeDb({ websiteRow: { website_logo: WEBSITE_LOGO } });
    await expect(
      fetchMadrasaLogoUrl(db, "tenant-1", {
        columnLogoUrl: null,
        metaLogoUrl: META_LOGO,
        metaKnown: true,
      })
    ).resolves.toBe(META_LOGO);
    expect(db.queries).toEqual([]);
    // Known-empty meta goes straight to the website config.
    await expect(
      fetchMadrasaLogoUrl(db, "tenant-1", {
        columnLogoUrl: null,
        metaLogoUrl: "",
        metaKnown: true,
      })
    ).resolves.toBe(WEBSITE_LOGO);
    expect(db.queries).toEqual(["madrasa_settings"]);
  });

  it("broken column and meta values fall through to the website config", async () => {
    const db = fakeDb({
      madrasaRow: {
        logo_url: "not a url",
        meta_logo: "data:image/png;base64,AAAA",
        registration_no: null,
      },
      websiteRow: { website_logo: WEBSITE_LOGO },
    });
    await expect(
      fetchMadrasaLogoUrl(db, "tenant-1", { columnLogoUrl: "not a url" })
    ).resolves.toBe(WEBSITE_LOGO);
  });

  it("everything empty or broken -> null, and missing metadata column retries", async () => {
    const db = fakeDb({
      madrasaRow: { logo_url: null, registration_no: '{"logo_url":""}' },
      websiteRow: { website_logo: "://broken" },
      madrasaErrorOnce: { code: "42703", message: "column metadata does not exist" },
    });
    await expect(fetchMadrasaLogoUrl(db, "tenant-1", {})).resolves.toBeNull();
    expect(db.queries).toEqual(["madrasas", "madrasas", "madrasa_settings"]);
  });
});

describe("enrichMadrasaLogo tenant guard", () => {
  it("resolves the own tenant logo and drops another tenant's logo", async () => {
    const db = fakeDb({
      madrasaRow: {
        logo_url: null,
        meta_logo: META_LOGO,
        registration_no: null,
      },
    });
    await expect(
      enrichMadrasaLogo(db, "tenant-1", { id: "tenant-1", name: "A", logo_url: null })
    ).resolves.toEqual({ id: "tenant-1", name: "A", logo_url: META_LOGO });
    await expect(
      enrichMadrasaLogo(db, "tenant-1", { id: "tenant-2", name: "B", logo_url: COLUMN_LOGO })
    ).resolves.toEqual({ id: "tenant-2", name: "B", logo_url: null });
    await expect(enrichMadrasaLogo(db, "tenant-1", null)).resolves.toBeNull();
  });
});

describe("madrasa lookup logo sources", () => {
  function lookupDb(opts: {
    settingValue: any;
    columnLogo: string | null;
    metaLogo?: string | null;
    registrationNo?: string | null;
  }) {
    return {
      from(table: string) {
        const builder: any = {
          _cols: "",
          select(cols: string) {
            builder._cols = cols;
            return builder;
          },
          eq: () => builder,
          limit: async () => ({
            data:
              table === "madrasa_settings"
                ? [{ madrasa_id: "m1", setting_value: opts.settingValue }]
                : [],
            error: null,
          }),
          in: async () => {
            if (table !== "madrasas") return { data: [], error: null };
            // Enrichment query selects the metadata logo fields.
            if (builder._cols.includes("meta_logo")) {
              return {
                data: [
                  {
                    id: "m1",
                    meta_logo: opts.metaLogo ?? null,
                    registration_no: opts.registrationNo ?? null,
                  },
                ],
                error: null,
              };
            }
            return {
              data: [
                {
                  id: "m1",
                  name: "আলহাজ্ব আবুল হোসেন হাফিজিয়া মাদ্রাসা",
                  logo_url: opts.columnLogo,
                  platform_status: "active",
                },
              ],
              error: null,
            };
          },
        };
        return builder;
      },
    };
  }

  it("slug lookup returns the meta logo when column and website config are empty", async () => {
    const db = lookupDb({
      settingValue: { slug: "abul-hossain", enabled: false, logo_url: null },
      columnLogo: null,
      registrationNo: JSON.stringify({ logo_url: META_LOGO }),
    });
    await expect(lookupMadrasaBySlug("abul-hossain", db)).resolves.toEqual({
      name: "আলহাজ্ব আবুল হোসেন হাফিজিয়া মাদ্রাসা",
      slug: "abul-hossain",
      logo_url: META_LOGO,
    });
  });

  it("search returns the website-config logo without needing meta", async () => {
    const db = lookupDb({
      settingValue: { slug: "abul-hossain", logo_url: WEBSITE_LOGO },
      columnLogo: null,
    });
    const results = await searchMadrasasByName("আলহাজ্ব", db);
    expect(results).toHaveLength(1);
    expect(results[0].logo_url).toBe(WEBSITE_LOGO);
  });

  it("column logo wins over the website-config logo in lookup", async () => {
    const db = lookupDb({
      settingValue: { slug: "abul-hossain", logo_url: WEBSITE_LOGO },
      columnLogo: COLUMN_LOGO,
    });
    const result = await lookupMadrasaBySlug("abul-hossain", db);
    expect(result?.logo_url).toBe(COLUMN_LOGO);
  });
});
