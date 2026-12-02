/**
 * Pure domain types, slug validation, preset colour palettes, and public-safe
 * projection helpers for per-madrasa public websites (/s/[slug]) — FOLLOWUP22.
 */

export type WebsiteThemeKey =
  | "emerald"
  | "teal"
  | "indigo"
  | "amber"
  | "rose"
  | "slate";

export interface WebsiteThemePreset {
  key: WebsiteThemeKey;
  labelBn: string;
  swatchClass: string;
  heroBgClass: string;
  primaryBtnClass: string;
  accentTextClass: string;
  accentBadgeClass: string;
}

export const WEBSITE_THEME_PRESETS: Record<WebsiteThemeKey, WebsiteThemePreset> = {
  emerald: {
    key: "emerald",
    labelBn: "সবুজ (ইসলামিক এমারেল্ড)",
    swatchClass: "bg-emerald-600",
    heroBgClass: "from-emerald-900 via-emerald-800 to-teal-900",
    primaryBtnClass: "bg-emerald-600 hover:bg-emerald-700 text-white",
    accentTextClass: "text-emerald-700",
    accentBadgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  teal: {
    key: "teal",
    labelBn: "টিল (নীলাভ সবুজ)",
    swatchClass: "bg-teal-600",
    heroBgClass: "from-teal-900 via-teal-800 to-cyan-900",
    primaryBtnClass: "bg-teal-600 hover:bg-teal-700 text-white",
    accentTextClass: "text-teal-700",
    accentBadgeClass: "bg-teal-50 text-teal-800 border-teal-200",
  },
  indigo: {
    key: "indigo",
    labelBn: "নীল (ইন্ডিগো)",
    swatchClass: "bg-indigo-600",
    heroBgClass: "from-indigo-950 via-indigo-900 to-slate-900",
    primaryBtnClass: "bg-indigo-600 hover:bg-indigo-700 text-white",
    accentTextClass: "text-indigo-700",
    accentBadgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
  },
  amber: {
    key: "amber",
    labelBn: "সোনালী (অ্যাম্বার)",
    swatchClass: "bg-amber-600",
    heroBgClass: "from-amber-900 via-amber-800 to-stone-900",
    primaryBtnClass: "bg-amber-600 hover:bg-amber-700 text-white",
    accentTextClass: "text-amber-700",
    accentBadgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  rose: {
    key: "rose",
    labelBn: "মেরুন (রোজ)",
    swatchClass: "bg-rose-700",
    heroBgClass: "from-rose-950 via-rose-900 to-slate-900",
    primaryBtnClass: "bg-rose-700 hover:bg-rose-800 text-white",
    accentTextClass: "text-rose-700",
    accentBadgeClass: "bg-rose-50 text-rose-800 border-rose-200",
  },
  slate: {
    key: "slate",
    labelBn: "গাঢ় স্লেট",
    swatchClass: "bg-slate-800",
    heroBgClass: "from-slate-950 via-slate-900 to-slate-800",
    primaryBtnClass: "bg-slate-900 hover:bg-slate-800 text-white",
    accentTextClass: "text-slate-800",
    accentBadgeClass: "bg-slate-100 text-slate-800 border-slate-300",
  },
};

export const WEBSITE_THEME_KEYS = Object.keys(
  WEBSITE_THEME_PRESETS
) as WebsiteThemeKey[];

export const RESERVED_WEBSITE_SLUGS = new Set([
  "api",
  "admin",
  "admission",
  "admissions",
  "auth",
  "dashboard",
  "donate",
  "login",
  "logout",
  "pay",
  "portal",
  "register",
  "s",
  "settings",
  "signup",
  "teacher-portal",
  "verify",
]);

export interface PublicWebsiteConfig {
  enabled: boolean; // Default OFF
  slug: string; // Separate from student-ID prefix; lowercase [a-z0-9-]
  logo_url: string;
  banner_url: string;
  about_text: string;
  tagline: string;
  contact_phone: string;
  contact_email: string;
  address: string;
  theme_color: WebsiteThemeKey;
  show_departments: boolean; // Default ON
  show_notices: boolean; // Default OFF
  show_teachers: boolean; // Default OFF
  updated_at?: string;
}

export interface PublicDepartmentItem {
  id: string;
  name: string;
  description: string | null;
}

export interface PublicNoticeItem {
  id: string;
  title: string;
  content: string;
  published_at: string;
}

export interface PublicTeacherItem {
  id: string;
  name: string;
  designation: string | null;
}

export interface ResolvedPublicWebsite {
  madrasaId: string;
  madrasaName: string;
  config: PublicWebsiteConfig;
  theme: WebsiteThemePreset;
  departments: PublicDepartmentItem[];
  notices: PublicNoticeItem[];
  teachers: PublicTeacherItem[];
}

export function normalizeWebsiteSlug(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function validateWebsiteSlug(slug: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = String(slug || "").trim().toLowerCase();
  if (!normalized) {
    return { valid: false, normalized, error: "ওয়েবসাইট স্লাগ (slug) খালি রাখা যাবে না।" };
  }
  if (normalized.length < 2 || normalized.length > 64) {
    return {
      valid: false,
      normalized,
      error: "স্লাগ ২ থেকে ৬৪ অক্ষরের মধ্যে হতে হবে।",
    };
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "স্লাগে শুধু ইংরেজি ছোট হাতের অক্ষর (a-z), সংখ্যা (0-9) ও হাইফেন (-) ব্যবহার করা যাবে।",
    };
  }
  if (RESERVED_WEBSITE_SLUGS.has(normalized)) {
    return {
      valid: false,
      normalized,
      error: "এই স্লাগটি সিস্টেমের জন্য সংরক্ষিত — অন্য একটি স্লাগ বেছে নিন।",
    };
  }
  return { valid: true, normalized };
}

/**
 * Auto-suggests a URL-safe lowercase slug from a madrasa's name.
 * Falls back to `madrasa-<shortId>` if the name contains only non-ASCII characters.
 * Never touches or overloads the student-ID prefix.
 */
export function suggestWebsiteSlug(madrasaName?: string | null, madrasaId?: string): string {
  const ascii = normalizeWebsiteSlug(String(madrasaName || ""));
  if (ascii.length >= 2 && !RESERVED_WEBSITE_SLUGS.has(ascii)) {
    return ascii;
  }
  const shortId = String(madrasaId || "site")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
  return `madrasa-${shortId || "site"}`;
}

export function resolveWebsiteTheme(key?: string | null): WebsiteThemePreset {
  if (key && key in WEBSITE_THEME_PRESETS) {
    return WEBSITE_THEME_PRESETS[key as WebsiteThemeKey];
  }
  return WEBSITE_THEME_PRESETS.emerald;
}

export function defaultPublicWebsiteConfig(profile?: {
  madrasaId?: string;
  name?: string | null;
  logo_url?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
}): PublicWebsiteConfig {
  return {
    enabled: false,
    slug: suggestWebsiteSlug(profile?.name, profile?.madrasaId),
    logo_url: String(profile?.logo_url || "").trim(),
    banner_url: "",
    about_text: "",
    tagline: "",
    contact_phone: String(profile?.phone || "").trim(),
    contact_email: String(profile?.email || "").trim(),
    address: String(profile?.address || "").trim(),
    theme_color: "emerald",
    show_departments: true,
    show_notices: false,
    show_teachers: false,
  };
}

/**
 * Pure whitelist projector: guarantees NO sensitive fields (student counts,
 * student names, fees/dues, teacher phones/emails/salaries, branch internals)
 * can ever leak into the public site payload.
 */
export function projectPublicWebsiteData(params: {
  madrasaId: string;
  madrasaName: string;
  config: PublicWebsiteConfig;
  rawClasses?: Array<Record<string, any>>;
  rawNotices?: Array<Record<string, any>>;
  rawTeachers?: Array<Record<string, any>>;
}): ResolvedPublicWebsite {
  const { madrasaId, madrasaName, config, rawClasses = [], rawNotices = [], rawTeachers = [] } =
    params;

  // Enforce tenant scoping defensively on every array
  const belongsToTenant = (row: Record<string, any>) =>
    !row?.madrasa_id || String(row.madrasa_id) === String(madrasaId);

  const departments: PublicDepartmentItem[] = config.show_departments
    ? rawClasses
        .filter(belongsToTenant)
        .filter((c) => Boolean(String(c?.name || "").trim()))
        .map((c) => ({
          id: String(c.id || c.name),
          name: String(c.name).trim(),
          description:
            typeof c.description === "string" && c.description.trim()
              ? c.description.trim().slice(0, 180)
              : null,
        }))
    : [];

  const notices: PublicNoticeItem[] = config.show_notices
    ? rawNotices
        .filter(belongsToTenant)
        .filter(
          (n) =>
            n?.target_audience === undefined ||
            n?.target_audience === null ||
            String(n.target_audience) === "All"
        )
        .filter((n) => Boolean(String(n?.title || "").trim()))
        .map((n) => ({
          id: String(n.id || ""),
          title: String(n.title).trim(),
          content: String(n.content || n.body || "").trim(),
          published_at: String(n.created_at || n.published_at || ""),
        }))
    : [];

  const teachers: PublicTeacherItem[] = config.show_teachers
    ? rawTeachers
        .filter(belongsToTenant)
        .map((t) => {
          const fullName = `${t.first_name || ""} ${t.last_name || ""}`.trim() || String(t.name || "").trim();
          const designation =
            String(t.designation || t.subject || t.specialization || "").trim() || null;
          return {
            id: String(t.id || fullName),
            name: fullName,
            designation,
          };
        })
        .filter((t) => Boolean(t.name))
    : [];

  return {
    madrasaId,
    madrasaName: String(madrasaName || "মাদরাসা").trim(),
    config,
    theme: resolveWebsiteTheme(config.theme_color),
    departments,
    notices,
    teachers,
  };
}
