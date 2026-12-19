/**
 * Pure domain types, slug validation, preset colour palettes, custom pages,
 * gallery validation, and public-safe projection helpers for per-madrasa
 * public websites (/s/[slug]) — FOLLOWUP22 + FOLLOWUP50 + FOLLOWUP62.
 */

import { sortStudentsByRoll } from "@/lib/student-utils";
import {
  parseClassDescription,
  sortClassesBySequence,
} from "@/lib/class-description";
import { sanitizePublicPageHtml } from "@/lib/public-website-sanitizer";
import {
  banglaToEnglishDigits,
  formatStudentIdWithPrefix,
  parseStudentIdentifier,
} from "@/lib/madrasa-prefix";
import { stripHolidayRefTag } from "@/lib/holidays";

export type WebsiteThemeKey =
  | "emerald"
  | "teal"
  | "maroon"
  | "navy"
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
    labelBn: "সবুজ (এমারেল্ড)",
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
  maroon: {
    key: "maroon",
    labelBn: "মেরুন (ঐতিহ্যবাহী)",
    swatchClass: "bg-rose-900",
    heroBgClass: "from-rose-950 via-red-950 to-stone-900",
    primaryBtnClass: "bg-rose-800 hover:bg-rose-900 text-white",
    accentTextClass: "text-rose-800",
    accentBadgeClass: "bg-rose-50 text-rose-900 border-rose-200",
  },
  navy: {
    key: "navy",
    labelBn: "নেভি (গাঢ় নীল)",
    swatchClass: "bg-blue-900",
    heroBgClass: "from-slate-950 via-blue-950 to-indigo-950",
    primaryBtnClass: "bg-blue-800 hover:bg-blue-900 text-white",
    accentTextClass: "text-blue-800",
    accentBadgeClass: "bg-blue-50 text-blue-900 border-blue-200",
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

export const FEATURED_WEBSITE_THEME_KEYS: WebsiteThemeKey[] = [
  "emerald",
  "teal",
  "maroon",
  "navy",
];

export const WEBSITE_THEME_KEYS = Object.keys(
  WEBSITE_THEME_PRESETS
) as WebsiteThemeKey[];

/** Maximum published custom pages rendered in the public site's top navigation bar. */
export const MAX_NAV_CUSTOM_PAGES = 6;
export const MAX_CUSTOM_PAGES = 20;
export const MAX_GALLERY_ITEMS = 24;
export const MAX_HERO_SLIDES = 10;
export const MAX_LEADER_MESSAGES = 2;
export const MAX_IMPORTANT_LINKS = 20;
export const DEFAULT_HERO_CAROUSEL_EFFECT: HeroCarouselEffect = "fade";
export const DEFAULT_HERO_CAROUSEL_INTERVAL_SEC = 5;
export const DEFAULT_WEBSITE_LAYOUT_THEME: WebsiteLayoutTheme = "default";
export const PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE =
  "এই আইডিতে কোনো ফলাফল পাওয়া যায়নি / ফলাফল এখনো প্রকাশিত হয়নি";

export const RESERVED_WEBSITE_SLUGS = new Set([
  "api",
  "app",
  "admin",
  "admission",
  "admissions",
  "assets",
  "auth",
  "dashboard",
  "donate",
  "ftp",
  "login",
  "logout",
  "mail",
  "pay",
  "platform",
  "portal",
  "register",
  "s",
  "settings",
  "signup",
  "static",
  "teacher-portal",
  "verify",
  "www",
]);

export type PublicPageContentFormat = "text" | "html";

export interface PublicWebsitePageItem {
  slug: string; // unique per site, URL-safe [a-z0-9-]
  title: string;
  body: string; // plain text with paragraph breaks OR sanitized HTML (when content_format === "html")
  content_format?: PublicPageContentFormat; // default "text" for legacy pages
  is_published: boolean;
  sort_order: number;
}

export interface PublicWebsiteGalleryItem {
  image_url: string; // validated https:// URL
  caption?: string;
}

export type HeroCarouselEffect = "fade" | "slide";

/**
 * Homepage structural layout theme.
 * Deliberately separate from `theme` / `theme_color` (WebsiteThemeKey colour presets).
 */
export type WebsiteLayoutTheme = "default" | "classic";

export interface PublicWebsiteHeroSlide {
  image_url?: string; // optional validated https:// URL (omitted = text-only gradient slide)
  title: string;
  subtitle?: string;
  cta_label?: string;
  cta_href?: string; // validated https://, http://, /, or #
}

/**
 * Strictly whitelisted leader message (মুহতামিমের বাণী / নায়েবে মুহতামিমের বাণী).
 * Plain text ONLY — never raw HTML.
 */
export interface PublicWebsiteLeaderMessage {
  role_label: string;
  name: string;
  photo_url?: string;
  message: string;
}

export interface PublicWebsiteImportantLink {
  label: string;
  href: string; // validated via validateHeroCtaHref (https://, http://, /, # only)
}

export interface PublicClassStudentCount {
  className: string;
  count: number;
}

export interface PublicWebsiteStats {
  establishedYear: string | null;
  departmentsCount: number;
  teachersCount: number;
  /** Class-wise student counts (ordered by F102 sequence asc, 0-student classes excluded). */
  classCounts?: PublicClassStudentCount[];
}

export interface PublicPublishedExamItem {
  id: string;
  name: string;
  start_date: string | null;
  published_at: string | null;
}

export interface PublicExamResultSubjectSubPart {
  key: string;
  name: string;
  maxMarks: number;
  obtainedMarks: string;
}

export interface PublicExamResultSubjectRow {
  subjectName: string;
  hasEntered: boolean;
  marksObtained: number;
  totalMarks: number;
  percentage: number;
  gpa: number;
  gradeLabel: string;
  gradeColor: string;
  isFailed: boolean;
  subParts?: PublicExamResultSubjectSubPart[];
}

/**
 * Strictly whitelisted single-student exam result card for public `/s/[slug]/results`.
 * NEVER includes phone, address, guardian info, or any classmate / full merit list data.
 */
export interface PublicSingleStudentExamResult {
  examId: string;
  examName: string;
  studentDisplayId: string;
  studentName: string;
  className: string;
  rollNumber: string | null;
  totalObtained: number;
  totalMax: number;
  percentage: number;
  gpa: number;
  gradeLabel: string;
  gradeColor: string;
  isPassed: boolean;
  statusLabel: string;
  meritPosition: number | null;
  formattedMeritPosition: string;
  subjects: PublicExamResultSubjectRow[];
}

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
  theme?: WebsiteThemeKey; // FOLLOWUP50 alias synced with theme_color
  layout_theme?: WebsiteLayoutTheme; // FOLLOWUP107 homepage layout preset (default "default")
  show_departments: boolean; // Default ON
  show_notices: boolean; // Default OFF
  show_teachers: boolean; // Default OFF
  show_committee?: boolean; // Default OFF (opt-in whitelisted committee member list)
  show_stats?: boolean; // Default OFF
  show_student_count?: boolean; // Default OFF (opt-in exact count formatted as e.g. "১২+")
  show_student_list?: boolean; // Default OFF (opt-in whitelisted name + photo + class only)
  show_results?: boolean; // Default OFF (FOLLOWUP108 opt-in public published exam results)
  established_year?: string; // Optional year string (e.g. "১৯৯৫")
  pages?: PublicWebsitePageItem[];
  gallery?: PublicWebsiteGalleryItem[];
  hero_slides?: PublicWebsiteHeroSlide[];
  hero_carousel_effect?: HeroCarouselEffect;
  hero_carousel_autoplay?: boolean;
  hero_carousel_interval_sec?: number;
  leader_messages?: PublicWebsiteLeaderMessage[]; // FOLLOWUP107 (max 2)
  important_links?: PublicWebsiteImportantLink[]; // FOLLOWUP107
  updated_at?: string;
}

export interface PublicDepartmentItem {
  id: string;
  name: string;
  description: string | null;
  sequence?: number;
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

/**
 * Strictly whitelisted public committee member item.
 * NEVER includes id, phone, staff_id, address, or any internal data.
 */
export interface PublicCommitteeMemberItem {
  name: string;
  role: string;
  photo_url: string | null;
}

/**
 * Strictly whitelisted public committee section item.
 * NEVER includes meetings, decisions, created_by, formed_date, or internal fields.
 */
export interface PublicCommitteeItem {
  id: string;
  name: string;
  members: PublicCommitteeMemberItem[];
}

/**
 * Strictly whitelisted public student card item.
 * NEVER includes id, roll_number, phone, guardian, address, dob, fees, or admission data.
 */
export interface PublicStudentItem {
  name: string;
  photo_url: string | null;
  class_name: string | null;
}

export interface ResolvedPublicWebsite {
  madrasaId: string;
  madrasaName: string;
  config: PublicWebsiteConfig;
  theme: WebsiteThemePreset;
  departments: PublicDepartmentItem[];
  notices: PublicNoticeItem[];
  teachers: PublicTeacherItem[];
  /** Opt-in whitelisted committees (empty when show_committee is OFF or no active committees with members). */
  committees: PublicCommitteeItem[];
  /** Strictly published custom pages sorted by sort_order asc. */
  pages: PublicWebsitePageItem[];
  /** Validated https:// gallery items. */
  gallery: PublicWebsiteGalleryItem[];
  /** Optional public stats strip. */
  stats: PublicWebsiteStats | null;
  /** Opt-in total registered student count (null when show_student_count is OFF). */
  studentCount: number | null;
  /** Opt-in Bengali-numeral count with "+" e.g. "১২+" (null when show_student_count is OFF). */
  studentCountLabel: string | null;
  /** Opt-in whitelisted student list: name + photo + class only (empty when show_student_list is OFF). */
  students: PublicStudentItem[];
  /** Plain madrasa registration_no when present (never raw JSON metadata). */
  registrationNo: string | null;
  /** Published exams list (populated ONLY when show_results is ON and exam is_published === true). */
  publishedExams: PublicPublishedExamItem[];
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
 * Generates deterministic WordPress-style alternative website slug candidates
 * when a requested slug is already taken or reserved.
 */
export function buildSlugSuggestionCandidates(
  rawSlug: string,
  takenSlugs?: ReadonlySet<string>,
  maxCount = 3
): string[] {
  const base = normalizeWebsiteSlug(rawSlug) || "madrasa";
  const trimmedBase = base.slice(0, 54).replace(/-+$/g, "") || "madrasa";
  const suffixes = ["-bd", "-edu", "-2", "-3", "-madrasa", "-online", "-4", "-5"];
  const results: string[] = [];
  const seen = new Set<string>([base]);

  for (const suffix of suffixes) {
    if (results.length >= maxCount) break;
    const candidate = normalizeWebsiteSlug(`${trimmedBase}${suffix}`);
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    const check = validateWebsiteSlug(candidate);
    if (!check.valid) continue;
    if (takenSlugs && takenSlugs.has(check.normalized)) continue;
    results.push(check.normalized);
  }

  return results;
}

/**
 * Auto-derives a URL-safe lowercase `[a-z0-9-]` slug for a custom page from its title.
 * Falls back to `page-<n>` when the title is purely non-ASCII (e.g. Bengali only).
 */
export function deriveCustomPageSlug(title: string, fallbackIndex = 1): string {
  const ascii = normalizeWebsiteSlug(title);
  if (ascii.length >= 2) return ascii;
  return `page-${Math.max(1, Math.floor(fallbackIndex))}`;
}

export function validateCustomPageSlug(rawSlug: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = String(rawSlug || "").trim().toLowerCase();
  if (!normalized) {
    return { valid: false, normalized, error: "পেজ স্লাগ খালি রাখা যাবে না।" };
  }
  if (normalized.length < 2 || normalized.length > 64) {
    return {
      valid: false,
      normalized,
      error: "পেজ স্লাগ ২ থেকে ৬৪ অক্ষরের মধ্যে হতে হবে।",
    };
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: "পেজ স্লাগে শুধু ছোট হাতের ইংরেজি অক্ষর (a-z), সংখ্যা (0-9) ও হাইফেন (-) ব্যবহার করা যাবে।",
    };
  }
  return { valid: true, normalized };
}

/**
 * Validates and normalizes custom pages array, enforcing per-site slug uniqueness.
 * Legacy pages without `content_format` default to `"text"` (plain-text rendering).
 * HTML pages (`content_format === "html"`) are sanitized through `sanitizePublicPageHtml`.
 */
export function validateAndNormalizeCustomPages(
  raw: unknown
):
  | { ok: true; pages: PublicWebsitePageItem[] }
  | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: true, pages: [] };
  const seenSlugs = new Set<string>();
  const out: PublicWebsitePageItem[] = [];

  for (let i = 0; i < Math.min(raw.length, MAX_CUSTOM_PAGES); i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const title = String(r.title || "").trim().slice(0, 120);
    if (!title) {
      return { ok: false, error: `পেজ #${i + 1}-এর শিরোনাম আবশ্যক।` };
    }

    const rawSlug =
      typeof r.slug === "string" && r.slug.trim()
        ? r.slug.trim()
        : deriveCustomPageSlug(title, i + 1);
    const slugCheck = validateCustomPageSlug(rawSlug);
    if (!slugCheck.valid) {
      return { ok: false, error: `পেজ ‘${title}’: ${slugCheck.error}` };
    }
    if (seenSlugs.has(slugCheck.normalized)) {
      return {
        ok: false,
        error: `একই স্লাগ ‘${slugCheck.normalized}’ একাধিক পেজে ব্যবহার করা যাবে না।`,
      };
    }
    seenSlugs.add(slugCheck.normalized);

    const contentFormat: PublicPageContentFormat =
      r.content_format === "html" ? "html" : "text";
    const rawBody = String(r.body || "");
    const safeBody =
      contentFormat === "html"
        ? sanitizePublicPageHtml(rawBody).combined
        : rawBody.trim().slice(0, 12000);

    out.push({
      slug: slugCheck.normalized,
      title,
      body: safeBody,
      content_format: contentFormat,
      is_published: Boolean(r.is_published),
      sort_order: Number.isFinite(Number(r.sort_order))
        ? Math.floor(Number(r.sort_order))
        : i,
    });
  }

  out.sort((a, b) => a.sort_order - b.sort_order);
  return { ok: true, pages: out };
}

/**
 * Validates a gallery image URL: strictly requires `https://` (rejects `http:`, `javascript:`, `data:`).
 */
export function validateGalleryImageUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { ok: false, error: "ছবির লিংক (URL) আবশ্যক।" };
  }
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { ok: false, error: "অনিরাপদ লিংক অনুমোদিত নয় — শুধুমাত্র https:// লিংক দিন।" };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || !parsed.hostname || !parsed.hostname.includes(".")) {
      return {
        ok: false,
        error: "গ্যালারির ছবি অবশ্যই নিরাপদ https:// লিংক হতে হবে।",
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "সঠিক https:// ইমেজ লিংক প্রদান করুন।" };
  }
}

export function sanitizeGalleryItems(raw: unknown): PublicWebsiteGalleryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: PublicWebsiteGalleryItem[] = [];
  for (const item of raw.slice(0, MAX_GALLERY_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const check = validateGalleryImageUrl(String(r.image_url || ""));
    if (!check.ok) continue;
    const caption =
      typeof r.caption === "string" && r.caption.trim()
        ? r.caption.trim().slice(0, 160)
        : undefined;
    out.push({ image_url: check.url, caption });
  }
  return out;
}

export function normalizeWebsiteLayoutTheme(raw: unknown): WebsiteLayoutTheme {
  return typeof raw === "string" && raw.trim().toLowerCase() === "classic"
    ? "classic"
    : "default";
}

/**
 * Converts ASCII digits 0-9 into Bengali numerals ০-৯.
 */
export function toBanglaDigits(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "";
  const banglaDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  return String(value).replace(/[0-9]/g, (d) => banglaDigits[Number(d)]);
}

/**
 * Extracts a clean plain-text `registration_no` for the Classic identity block.
 * Legacy tenants sometimes store a JSON metadata blob inside `madrasas.registration_no`;
 * never expose raw JSON.
 */
export function extractPublicRegistrationNo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.registration_no === "string"
      ) {
        const inner = parsed.registration_no.trim();
        if (inner && !inner.startsWith("{")) {
          return inner.slice(0, 80);
        }
      }
    } catch {
      return null;
    }
    return null;
  }
  return trimmed.slice(0, 80);
}

/**
 * Validates and normalizes `leader_messages` (max 2 entries, plain text only, optional https:// photo_url).
 */
export function validateAndNormalizeLeaderMessages(
  raw: unknown
):
  | { ok: true; messages: PublicWebsiteLeaderMessage[] }
  | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: true, messages: [] };
  if (raw.length > MAX_LEADER_MESSAGES) {
    return {
      ok: false,
      error: `সর্বোচ্চ ${toBanglaDigits(MAX_LEADER_MESSAGES)}টি পরিচালকের বাণী যোগ করা যাবে।`,
    };
  }

  const out: PublicWebsiteLeaderMessage[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const roleLabel = String(r.role_label || "").trim().slice(0, 80);
    const name = String(r.name || "").trim().slice(0, 120);
    const message = String(r.message || "").trim().slice(0, 2500);
    const rawPhoto = String(r.photo_url || "").trim();

    if (!roleLabel && !name && !message && !rawPhoto) continue;
    if (!roleLabel) {
      return { ok: false, error: `বাণী #${toBanglaDigits(i + 1)}-এর পদবি-লেবেল আবশ্যক।` };
    }
    if (!name) {
      return { ok: false, error: `বাণী #${toBanglaDigits(i + 1)}-এর নাম আবশ্যক।` };
    }
    if (!message) {
      return { ok: false, error: `বাণী #${toBanglaDigits(i + 1)}-এর মূল বক্তব্য আবশ্যক।` };
    }

    let photoUrl: string | undefined;
    if (rawPhoto) {
      const check = validateGalleryImageUrl(rawPhoto);
      if (!check.ok) {
        return {
          ok: false,
          error: `বাণী #${toBanglaDigits(i + 1)}-এর ছবি অবশ্যই নিরাপদ https:// লিংক হতে হবে।`,
        };
      }
      photoUrl = check.url;
    }

    out.push({
      role_label: roleLabel,
      name,
      ...(photoUrl ? { photo_url: photoUrl } : {}),
      message,
    });
  }

  return { ok: true, messages: out };
}

/**
 * Defensive read-time sanitizer & whitelist projector for leader_messages.
 * Strictly emits ONLY `{ role_label, name, photo_url?, message }`.
 */
export function sanitizeLeaderMessages(raw: unknown): PublicWebsiteLeaderMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: PublicWebsiteLeaderMessage[] = [];
  for (const item of raw.slice(0, MAX_LEADER_MESSAGES)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const roleLabel = String(r.role_label || "").trim().slice(0, 80);
    const name = String(r.name || "").trim().slice(0, 120);
    const message = String(r.message || "").trim().slice(0, 2500);
    if (!roleLabel || !name || !message) continue;

    let photoUrl: string | undefined;
    const rawPhoto = String(r.photo_url || "").trim();
    if (rawPhoto) {
      const check = validateGalleryImageUrl(rawPhoto);
      if (check.ok) photoUrl = check.url;
    }

    out.push({
      role_label: roleLabel,
      name,
      ...(photoUrl ? { photo_url: photoUrl } : {}),
      message,
    });
  }
  return out;
}

/**
 * Validates and normalizes `important_links` using the exact same href whitelist
 * as hero CTA links (`https://`, `http://`, `/`, `#` only). Rejects invalid/unsafe hrefs.
 */
export function validateAndNormalizeImportantLinks(
  raw: unknown
):
  | { ok: true; links: PublicWebsiteImportantLink[] }
  | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: true, links: [] };
  const out: PublicWebsiteImportantLink[] = [];

  for (let i = 0; i < Math.min(raw.length, MAX_IMPORTANT_LINKS); i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const label = String(r.label || "").trim().slice(0, 100);
    const rawHref = String(r.href || "").trim();

    if (!label && !rawHref) continue;
    if (!label) {
      return {
        ok: false,
        error: `গুরুত্বপূর্ণ লিঙ্ক #${toBanglaDigits(i + 1)}-এর শিরোনাম আবশ্যক।`,
      };
    }
    if (!rawHref) {
      return {
        ok: false,
        error: `গুরুত্বপূর্ণ লিঙ্ক #${toBanglaDigits(i + 1)}-এর ঠিকানা (URL) আবশ্যক।`,
      };
    }
    const hrefCheck = validateHeroCtaHref(rawHref);
    if (!hrefCheck.ok || !hrefCheck.href) {
      return {
        ok: false,
        error: `গুরুত্বপূর্ণ লিঙ্ক #${toBanglaDigits(i + 1)}: ${
          hrefCheck.ok ? "লিঙ্কটি সঠিক নয়।" : hrefCheck.error
        }`,
      };
    }

    out.push({ label, href: hrefCheck.href });
  }

  return { ok: true, links: out };
}

/**
 * Defensive read-time sanitizer for important_links.
 */
export function sanitizeImportantLinks(raw: unknown): PublicWebsiteImportantLink[] {
  if (!Array.isArray(raw)) return [];
  const out: PublicWebsiteImportantLink[] = [];
  for (const item of raw.slice(0, MAX_IMPORTANT_LINKS)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const label = String(r.label || "").trim().slice(0, 100);
    const rawHref = String(r.href || "").trim();
    if (!label || !rawHref) continue;
    const hrefCheck = validateHeroCtaHref(rawHref);
    if (!hrefCheck.ok || !hrefCheck.href) continue;
    out.push({ label, href: hrefCheck.href });
  }
  return out;
}

/**
 * Computes class-wise student counts for public stats (FOLLOWUP107 Part D).
 * - Counts students per class from existing student/class rows
 * - Excludes classes with 0 students
 * - Orders by F102 class sequence ascending, falling back to Bengali alphabetical order
 */
export function computePublicClassStudentCounts(
  tenantClasses: Array<Record<string, any>>,
  tenantStudents: Array<Record<string, any>>
): PublicClassStudentCount[] {
  if (!Array.isArray(tenantStudents) || tenantStudents.length === 0) {
    return [];
  }

  const classById = new Map<string, Record<string, any>>();
  const classByName = new Map<string, Record<string, any>>();
  for (const c of tenantClasses) {
    const cname = String(c?.name || "").trim();
    if (!cname) continue;
    if (c?.id) classById.set(String(c.id), c);
    classByName.set(cname, c);
  }

  const counts = new Map<
    string,
    { id?: string; name: string; description?: string | null; sequence?: number; count: number }
  >();

  for (const s of tenantStudents) {
    if (!s || typeof s !== "object") continue;
    const classId = s.class_id ? String(s.class_id) : "";
    const directClassName = String(s.class_name || s.classes?.name || "").trim();
    const matchedClass =
      (classId && classById.get(classId)) ||
      (directClassName && classByName.get(directClassName)) ||
      null;

    const resolvedName = String(matchedClass?.name || directClassName || "").trim();
    if (!resolvedName) continue;

    const bucketKey = matchedClass?.id ? `id:${matchedClass.id}` : `name:${resolvedName}`;
    const existing = counts.get(bucketKey);
    if (existing) {
      existing.count += 1;
    } else {
      const explicitSeq =
        typeof matchedClass?.sequence === "number" &&
        Number.isFinite(matchedClass.sequence) &&
        matchedClass.sequence > 0
          ? Math.floor(matchedClass.sequence)
          : undefined;
      counts.set(bucketKey, {
        id: matchedClass?.id ? String(matchedClass.id) : undefined,
        name: resolvedName,
        description:
          typeof matchedClass?.description === "string" ? matchedClass.description : null,
        ...(explicitSeq !== undefined ? { sequence: explicitSeq } : {}),
        count: 1,
      });
    }
  }

  const nonEmpty = Array.from(counts.values()).filter((entry) => entry.count > 0);
  const sorted = sortClassesBySequence(nonEmpty);
  return sorted.map((entry) => ({
    className: entry.name,
    count: entry.count,
  }));
}

/**
 * Resolves a student strictly within a single tenant by public Student ID input (FOLLOWUP108 Part B2).
 * Reuses F86 prefix/numeric-code parsing (`parseStudentIdentifier`, `banglaToEnglishDigits`):
 * - Accepts full prefixed ID (`MUSE-480001`, `MUSE480001`, `muse-৪৮০০০১`)
 * - Accepts bare numeric ID (`480001`, `৪৮০০০১`) scoped to this tenant
 * - Rejects foreign or mismatched prefixes immediately
 * - NEVER matches by phone number, email, or cross-tenant rows
 */
export function matchTenantStudentByPublicId(params: {
  rawIdentifier: string;
  students: Array<Record<string, any>>;
  tenantPrefix: string;
  showPrefix?: boolean;
}): {
  student: Record<string, any>;
  numericCode: string;
  displayId: string;
} | null {
  const raw = String(params.rawIdentifier || "").trim();
  if (!raw || raw.length > 40) return null;

  const enStr = banglaToEnglishDigits(raw).trim();
  // Reject email addresses and phone-like inputs (leading + or 10+ pure digits)
  if (enStr.includes("@") || enStr.startsWith("+")) return null;
  const pureDigitsOnly = enStr.replace(/[\s-]/g, "");
  if (/^\d{10,}$/.test(pureDigitsOnly)) return null;

  const parsed = parseStudentIdentifier(enStr);
  const cleanTenantPrefix = String(params.tenantPrefix || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

  // Reject any input that contains characters outside valid prefix + digits
  if (!parsed.numericCode || !/^\d{1,8}$/.test(parsed.numericCode)) {
    return null;
  }

  // If the user supplied an explicit prefix, it MUST match this tenant's prefix
  if (parsed.prefix) {
    if (!cleanTenantPrefix || parsed.prefix !== cleanTenantPrefix) {
      return null;
    }
  }

  const list = Array.isArray(params.students) ? params.students : [];
  if (list.length === 0) return null;

  const normDigits = (val: unknown) =>
    banglaToEnglishDigits(String(val ?? "")).replace(/\D/g, "");

  let found: Record<string, any> | null = null;
  let foundIndex = 0;

  // 1. Explicit student_id / admission_no / custom_id / registration_no match
  if (parsed.numericCode.length >= 4) {
    const idx = list.findIndex((s) => {
      const explicitCode = normDigits(
        s?.student_id || s?.admission_no || s?.custom_id || s?.registration_no || ""
      );
      return Boolean(explicitCode) && explicitCode === parsed.numericCode;
    });
    if (idx !== -1) {
      found = list[idx];
      foundIndex = idx + 1;
    }
  }

  // 2. Canonical F86 6-digit sequential code (e.g. 480001 -> index 1 in created_at asc order)
  if (!found && parsed.numericCode.startsWith("48") && parsed.numericCode.length >= 5) {
    const seqNum = parseInt(parsed.numericCode.slice(2), 10);
    if (Number.isFinite(seqNum) && seqNum >= 1 && seqNum <= list.length) {
      found = list[seqNum - 1];
      foundIndex = seqNum;
    }
  }

  // 3. Bare sequential index (e.g. "1" -> index 1 when tenant has students)
  if (!found && !parsed.prefix && /^\d{1,4}$/.test(parsed.numericCode)) {
    const directNum = parseInt(parsed.numericCode, 10);
    if (Number.isFinite(directNum) && directNum >= 1 && directNum <= list.length) {
      found = list[directNum - 1];
      foundIndex = directNum;
    }
  }

  if (!found) return null;

  // Compute canonical numeric code matching F86 resolveCanonicalStudentNumericCode
  const explicitRaw =
    found.student_id || found.admission_no || found.custom_id || found.registration_no;
  let numericCode = `480${String(foundIndex).padStart(3, "0")}`;
  if (
    typeof explicitRaw === "string" &&
    !explicitRaw.includes("-") &&
    explicitRaw.length < 15
  ) {
    const cleanExplicit = normDigits(explicitRaw);
    if (cleanExplicit.length >= 5 && cleanExplicit.startsWith("48")) {
      numericCode = cleanExplicit;
    }
  }

  const displayId =
    params.showPrefix === false
      ? numericCode
      : formatStudentIdWithPrefix(cleanTenantPrefix, numericCode);

  return {
    student: found,
    numericCode,
    displayId,
  };
}

/**
 * Builds the tenant-specific Student ID placeholder for the public exam results search input
 * (FOLLOWUP125). Uses the tenant's own prefix when enabled, otherwise falls back to bare numeric ID.
 */
export function buildPublicResultsStudentIdPlaceholder(
  prefix?: string | null,
  showPrefix = true
): string {
  const cleanPrefix = showPrefix
    ? String(prefix || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
    : "";
  return cleanPrefix ? `যেমন: ${cleanPrefix}-480001 বা 480001` : "যেমন: 480001";
}

/**
 * Pure whitelist projector for a single student's public exam result card (FOLLOWUP108 Part B2).
 * Takes ONLY the single student's summary + merit from `studentExam(...)` and emits a strict DTO
 * with ZERO classmate data, ZERO full merit list, and ZERO phone/address/guardian info.
 */
export function projectSingleStudentPublicExamResult(params: {
  exam: { id: string; name: string };
  student: {
    first_name?: string | null;
    last_name?: string | null;
    name?: string | null;
    roll_number?: string | number | null;
    class_name?: string | null;
    classes?: { name?: string | null } | Array<{ name?: string | null }> | null;
  };
  studentDisplayId: string;
  summary: {
    hasMarks: boolean;
    totalObtained: number;
    totalMax: number;
    percentage: number;
    gpa: number;
    gradeLabel: string;
    gradeColor: string;
    isPassed: boolean;
    statusLabel: string;
    subjects: Array<Record<string, any>>;
  };
  merit: {
    meritPosition: number | null;
    formattedPosition: string;
  };
}): PublicSingleStudentExamResult | null {
  if (!params.summary?.hasMarks) return null;

  const studentName =
    `${params.student.first_name || ""} ${params.student.last_name || ""}`.trim() ||
    String(params.student.name || "").trim();
  if (!studentName) return null;

  const nestedClassName = Array.isArray(params.student.classes)
    ? params.student.classes[0]?.name
    : params.student.classes?.name;
  const className = String(params.student.class_name || nestedClassName || "").trim();
  const rollRaw = params.student.roll_number;
  const rollNumber =
    rollRaw !== null && rollRaw !== undefined && String(rollRaw).trim()
      ? String(rollRaw).trim()
      : null;

  const subjects: PublicExamResultSubjectRow[] = (params.summary.subjects || []).map(
    (sub) => {
      const rawSubParts = Array.isArray(sub.subParts) ? sub.subParts : [];
      const subPartMarks =
        sub.subPartMarks && typeof sub.subPartMarks === "object"
          ? (sub.subPartMarks as Record<string, string | number>)
          : null;

      const subParts: PublicExamResultSubjectSubPart[] =
        rawSubParts.length > 0 && subPartMarks
          ? rawSubParts
              .filter((p: any) => p && p.key && p.name)
              .map((p: any) => ({
                key: String(p.key),
                name: String(p.name),
                maxMarks: Number(p.max_marks) || 0,
                obtainedMarks:
                  subPartMarks[p.key] !== undefined && subPartMarks[p.key] !== null
                    ? String(subPartMarks[p.key])
                    : "",
              }))
          : [];

      return {
        subjectName: String(sub.subjectName || "").trim(),
        hasEntered: Boolean(sub.hasEntered),
        marksObtained: Number(sub.marksObtained) || 0,
        totalMarks: Number(sub.totalMarks) || 0,
        percentage: Number(sub.percentage) || 0,
        gpa: Number(sub.gpa) || 0,
        gradeLabel: String(sub.gradeLabel || "—"),
        gradeColor: String(sub.gradeColor || "slate"),
        isFailed: Boolean(sub.isFailed),
        ...(subParts.length > 0 ? { subParts } : {}),
      };
    }
  );

  return {
    examId: String(params.exam.id),
    examName: String(params.exam.name || "").trim(),
    studentDisplayId: String(params.studentDisplayId || "").trim(),
    studentName,
    className,
    rollNumber,
    totalObtained: Number(params.summary.totalObtained) || 0,
    totalMax: Number(params.summary.totalMax) || 0,
    percentage: Number(params.summary.percentage) || 0,
    gpa: Number(params.summary.gpa) || 0,
    gradeLabel: String(params.summary.gradeLabel || "—"),
    gradeColor: String(params.summary.gradeColor || "slate"),
    isPassed: Boolean(params.summary.isPassed),
    statusLabel: String(params.summary.statusLabel || ""),
    meritPosition:
      typeof params.merit?.meritPosition === "number"
        ? params.merit.meritPosition
        : null,
    formattedMeritPosition: String(params.merit?.formattedPosition || "প্রযোজ্য নয়"),
    subjects,
  };
}

/**
 * Validates an optional hero carousel CTA link (`https://`, `http://`, `/...`, or `#...`).
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, and protocol-relative `//`.
 */
export function validateHeroCtaHref(
  rawHref: string
): { ok: true; href: string } | { ok: false; error: string } {
  const trimmed = String(rawHref || "").trim();
  if (!trimmed) return { ok: true, href: "" };
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { ok: false, error: "অনিরাপদ বাটন লিংক অনুমোদিত নয়।" };
  }
  if (trimmed.startsWith("#")) {
    if (/^#[a-zA-Z0-9_-]{1,80}$/.test(trimmed)) {
      return { ok: true, href: trimmed };
    }
    return { ok: false, error: "সঠিক সেকশন লিংক দিন (যেমন: #contact)।" };
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) {
      return { ok: false, error: "সঠিক অভ্যন্তরীণ পাথ বা https:// লিংক দিন।" };
    }
    return { ok: true, href: trimmed.slice(0, 512) };
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname) {
      return { ok: true, href: parsed.toString() };
    }
  } catch {
    // fall through
  }
  return {
    ok: false,
    error: "বাটন লিংক অবশ্যই https://, /পাথ অথবা #সেকশন হতে হবে।",
  };
}

export function normalizeHeroCarouselEffect(raw: unknown): HeroCarouselEffect {
  return raw === "slide" ? "slide" : DEFAULT_HERO_CAROUSEL_EFFECT;
}

export function normalizeHeroCarouselInterval(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_HERO_CAROUSEL_INTERVAL_SEC;
  return Math.max(2, Math.min(15, Math.round(n)));
}

/**
 * Validates and normalizes hero carousel slides on save.
 * Supports image slides (`https://` only) AND text-only gradient slides (empty `image_url`).
 */
export function validateAndNormalizeHeroSlides(
  raw: unknown
):
  | { ok: true; slides: PublicWebsiteHeroSlide[] }
  | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: true, slides: [] };
  const out: PublicWebsiteHeroSlide[] = [];

  for (let i = 0; i < Math.min(raw.length, MAX_HERO_SLIDES); i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const title = String(r.title || "").trim().slice(0, 160);
    if (!title) {
      return { ok: false, error: `হিরো স্লাইড #${i + 1}-এর শিরোনাম আবশ্যক।` };
    }

    let imageUrl: string | undefined;
    const rawImg = String(r.image_url || "").trim();
    if (rawImg) {
      const imgCheck = validateGalleryImageUrl(rawImg);
      if (!imgCheck.ok) {
        return {
          ok: false,
          error: `হিরো স্লাইড #${i + 1}-এর ছবি অবশ্যই নিরাপদ https:// লিংক হতে হবে।`,
        };
      }
      imageUrl = imgCheck.url;
    }

    const subtitle =
      typeof r.subtitle === "string" && r.subtitle.trim()
        ? r.subtitle.trim().slice(0, 300)
        : undefined;

    const ctaLabelRaw =
      typeof r.cta_label === "string" ? r.cta_label.trim().slice(0, 60) : "";
    const ctaHrefRaw =
      typeof r.cta_href === "string" ? r.cta_href.trim() : "";

    let ctaLabel: string | undefined;
    let ctaHref: string | undefined;
    if (ctaHrefRaw) {
      const hrefCheck = validateHeroCtaHref(ctaHrefRaw);
      if (!hrefCheck.ok) {
        return {
          ok: false,
          error: `হিরো স্লাইড #${i + 1}: ${hrefCheck.error}`,
        };
      }
      if (ctaLabelRaw) {
        ctaLabel = ctaLabelRaw;
        ctaHref = hrefCheck.href;
      }
    }

    out.push({
      ...(imageUrl ? { image_url: imageUrl } : {}),
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(ctaLabel && ctaHref ? { cta_label: ctaLabel, cta_href: ctaHref } : {}),
    });
  }

  return { ok: true, slides: out };
}

/**
 * Defensive read-time sanitizer for hero slides (drops invalid URLs/items silently).
 */
export function sanitizeHeroSlides(raw: unknown): PublicWebsiteHeroSlide[] {
  if (!Array.isArray(raw)) return [];
  const out: PublicWebsiteHeroSlide[] = [];

  for (const item of raw.slice(0, MAX_HERO_SLIDES)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const title = String(r.title || "").trim().slice(0, 160);
    if (!title) continue;

    let imageUrl: string | undefined;
    const rawImg = String(r.image_url || "").trim();
    if (rawImg) {
      const imgCheck = validateGalleryImageUrl(rawImg);
      if (imgCheck.ok) {
        imageUrl = imgCheck.url;
      }
    }

    const subtitle =
      typeof r.subtitle === "string" && r.subtitle.trim()
        ? r.subtitle.trim().slice(0, 300)
        : undefined;

    const ctaLabelRaw =
      typeof r.cta_label === "string" ? r.cta_label.trim().slice(0, 60) : "";
    const ctaHrefRaw =
      typeof r.cta_href === "string" ? r.cta_href.trim() : "";
    let ctaLabel: string | undefined;
    let ctaHref: string | undefined;
    if (ctaLabelRaw && ctaHrefRaw) {
      const hrefCheck = validateHeroCtaHref(ctaHrefRaw);
      if (hrefCheck.ok && hrefCheck.href) {
        ctaLabel = ctaLabelRaw;
        ctaHref = hrefCheck.href;
      }
    }

    out.push({
      ...(imageUrl ? { image_url: imageUrl } : {}),
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(ctaLabel && ctaHref ? { cta_label: ctaLabel, cta_href: ctaHref } : {}),
    });
  }

  return out;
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
    theme: "emerald",
    layout_theme: DEFAULT_WEBSITE_LAYOUT_THEME,
    show_departments: true,
    show_notices: false,
    show_teachers: false,
    show_committee: false,
    show_stats: false,
    show_student_count: false,
    show_student_list: false,
    show_results: false,
    established_year: "",
    pages: [],
    gallery: [],
    hero_slides: [],
    hero_carousel_effect: DEFAULT_HERO_CAROUSEL_EFFECT,
    hero_carousel_autoplay: true,
    hero_carousel_interval_sec: DEFAULT_HERO_CAROUSEL_INTERVAL_SEC,
    leader_messages: [],
    important_links: [],
  };
}

/**
 * Formats an exact student count in Bengali numerals with a trailing "+"
 * (e.g., 10 -> "১০+", 12 -> "১২+"). No rounding.
 */
export function formatPublicStudentCount(count: number): string {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const banglaDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  const bn = String(safe).replace(/[0-9]/g, (d) => banglaDigits[Number(d)]);
  return `${bn}+`;
}

function sanitizePublicStudentPhotoUrl(raw: unknown): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.startsWith("/")) return s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizePublicCommitteePhotoUrl(raw: unknown): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const check = validateGalleryImageUrl(s);
  return check.ok ? check.url : null;
}

/**
 * Pure whitelist projector: guarantees NO sensitive fields (fees/dues, teacher
 * phones/emails/salaries, student phones/rolls/guardians/addresses/ids, committee
 * phones/staff_ids/meetings/decisions/created_by, branch internals, or UNPUBLISHED
 * custom page bodies) can ever leak into the public site payload.
 * Student count, student list, and committee section are strictly opt-in (default OFF).
 */
export function projectPublicWebsiteData(params: {
  madrasaId: string;
  madrasaName: string;
  config: PublicWebsiteConfig;
  rawClasses?: Array<Record<string, any>>;
  rawNotices?: Array<Record<string, any>>;
  rawTeachers?: Array<Record<string, any>>;
  rawCommittees?: Array<Record<string, any>>;
  rawStudents?: Array<Record<string, any>>;
  rawStudentCount?: number | null;
  rawRegistrationNo?: string | null;
  rawPublishedExams?: Array<Record<string, any>>;
}): ResolvedPublicWebsite {
  const {
    madrasaId,
    madrasaName,
    config,
    rawClasses = [],
    rawNotices = [],
    rawTeachers = [],
    rawCommittees = [],
    rawStudents = [],
    rawStudentCount = null,
    rawRegistrationNo = null,
    rawPublishedExams = [],
  } = params;

  // Enforce tenant scoping defensively on every array
  const belongsToTenant = (row: Record<string, any>) =>
    !row?.madrasa_id || String(row.madrasa_id) === String(madrasaId);

  const tenantClasses = rawClasses
    .filter(belongsToTenant)
    .filter((c) => Boolean(String(c?.name || "").trim()));

  const classNameById = new Map<string, string>();
  for (const c of tenantClasses) {
    if (c?.id && c?.name) {
      classNameById.set(String(c.id), String(c.name).trim());
    }
  }

  const tenantTeachers = rawTeachers
    .filter(belongsToTenant)
    .map((t) => {
      const fullName =
        `${t.first_name || ""} ${t.last_name || ""}`.trim() || String(t.name || "").trim();
      const designation =
        String(t.designation || t.subject || t.specialization || "").trim() || null;
      return {
        id: String(t.id || fullName),
        name: fullName,
        designation,
      };
    })
    .filter((t) => Boolean(t.name));

  // Strip internal `[seq:N]` prefix from class descriptions and sort by sequence ascending
  const departments: PublicDepartmentItem[] = config.show_departments
    ? sortClassesBySequence(
        tenantClasses.map((c) => {
          const parsed = parseClassDescription(
            typeof c.description === "string" ? c.description : null
          );
          const cleanDesc = parsed.actualDescription.trim();
          const explicitSeq =
            typeof c.sequence === "number" && Number.isFinite(c.sequence) && c.sequence > 0
              ? Math.floor(c.sequence)
              : parsed.sequence;
          return {
            id: String(c.id || c.name),
            name: String(c.name).trim(),
            description: cleanDesc ? cleanDesc.slice(0, 180) : null,
            ...(explicitSeq > 0 ? { sequence: explicitSeq } : {}),
          };
        })
      )
    : [];

  const notices: PublicNoticeItem[] = config.show_notices
    ? rawNotices
        .filter(belongsToTenant)
        .filter((n) => n?.is_published !== false && n?.is_active !== false)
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
          content: stripHolidayRefTag(String(n.content || n.body || "")),
          published_at: String(n.created_at || n.published_at || ""),
        }))
    : [];

  const teachers: PublicTeacherItem[] = config.show_teachers ? tenantTeachers : [];

  // Opt-in Committee section: strictly whitelist committee id, name, and member { name, role, photo_url } ONLY.
  // Preserves saved order, excludes inactive or member-less committees, and strips phone/staff_id/meetings/decisions/created_by.
  const showCommittee = Boolean(config.show_committee);
  const committees: PublicCommitteeItem[] = showCommittee
    ? rawCommittees
        .filter(belongsToTenant)
        .filter((c) => c && typeof c === "object" && c.is_active !== false)
        .map((c, idx) => {
          const name = String(c.name || "").trim();
          const rawMembers = Array.isArray(c.members) ? c.members : [];
          const members: PublicCommitteeMemberItem[] = rawMembers
            .filter((m: any) => m && typeof m === "object")
            .map((m: any) => {
              const memberName = String(m.name || "").trim();
              const memberRole = String(m.role || m.designation || "").trim();
              return {
                name: memberName,
                role: memberRole,
                photo_url: sanitizePublicCommitteePhotoUrl(m.photo_url),
              };
            })
            .filter((m: PublicCommitteeMemberItem) => Boolean(m.name));

          return {
            id: String(c.id || `committee-${idx + 1}`),
            name,
            members,
          };
        })
        .filter((c) => Boolean(c.name) && c.members.length > 0)
    : [];

  // Opt-in student count & whitelisted student list (default OFF)
  const tenantStudents = rawStudents.filter(belongsToTenant);
  const showStudentCount = Boolean(config.show_student_count);
  const showStudentList = Boolean(config.show_student_list);

  const studentCount: number | null = showStudentCount
    ? typeof rawStudentCount === "number" && Number.isFinite(rawStudentCount)
      ? Math.max(0, Math.floor(rawStudentCount))
      : tenantStudents.length
    : null;
  const studentCountLabel: string | null =
    studentCount !== null ? formatPublicStudentCount(studentCount) : null;

  let students: PublicStudentItem[] = [];
  if (showStudentList) {
    const normalized = tenantStudents
      .map((s) => {
        const fullName =
          `${s.first_name || ""} ${s.last_name || ""}`.trim() ||
          String(s.name || "").trim();
        const resolvedClassName =
          String(
            s.class_name ||
              s.classes?.name ||
              (s.class_id ? classNameById.get(String(s.class_id)) : "") ||
              ""
          ).trim() || null;
        return {
          name: fullName,
          photo_url: sanitizePublicStudentPhotoUrl(s.photo_url),
          class_name: resolvedClassName,
          roll_number: s.roll_number ?? "",
        };
      })
      .filter((s) => Boolean(s.name));

    // Order by class (bn), then roll (reusing sortStudentsByRoll), then name (bn)
    const buckets = new Map<string, typeof normalized>();
    for (const item of normalized) {
      const key = item.class_name || "\uffff";
      const list = buckets.get(key) || [];
      list.push(item);
      buckets.set(key, list);
    }

    const sortedClassKeys = Array.from(buckets.keys()).sort((a, b) => {
      if (a === "\uffff" && b !== "\uffff") return 1;
      if (b === "\uffff" && a !== "\uffff") return -1;
      return a.localeCompare(b, "bn");
    });

    const ordered: PublicStudentItem[] = [];
    for (const key of sortedClassKeys) {
      const group = (buckets.get(key) || []).sort((a, b) =>
        a.name.localeCompare(b.name, "bn")
      );
      const byRoll = sortStudentsByRoll(group);
      for (const item of byRoll) {
        // Strictly emit ONLY name, photo_url, class_name — never roll_number or any id
        ordered.push({
          name: item.name,
          photo_url: item.photo_url,
          class_name: item.class_name,
        });
      }
    }
    students = ordered;
  }

  // Project ONLY published custom pages — unpublished page bodies must NEVER enter public payload
  const validatedPages = validateAndNormalizeCustomPages(config.pages);
  const publishedPages: PublicWebsitePageItem[] = validatedPages.ok
    ? validatedPages.pages.filter((p) => p.is_published)
    : [];

  const gallery = sanitizeGalleryItems(config.gallery);
  const heroSlides = sanitizeHeroSlides(config.hero_slides);
  const heroCarouselEffect = normalizeHeroCarouselEffect(config.hero_carousel_effect);
  const heroCarouselAutoplay =
    config.hero_carousel_autoplay !== undefined
      ? Boolean(config.hero_carousel_autoplay)
      : true;
  const heroCarouselIntervalSec = normalizeHeroCarouselInterval(
    config.hero_carousel_interval_sec
  );
  const resolvedTheme = resolveWebsiteTheme(config.theme ?? config.theme_color);
  const layoutTheme = normalizeWebsiteLayoutTheme(config.layout_theme);
  const leaderMessages = sanitizeLeaderMessages(config.leader_messages);
  const importantLinks = sanitizeImportantLinks(config.important_links);
  const showResults = Boolean(config.show_results);

  const classCounts = config.show_stats
    ? computePublicClassStudentCounts(tenantClasses, tenantStudents)
    : [];

  const stats: PublicWebsiteStats | null = config.show_stats
    ? {
        establishedYear:
          String(config.established_year || "").trim() || null,
        departmentsCount: tenantClasses.length,
        teachersCount: tenantTeachers.length,
        ...(classCounts.length > 0 ? { classCounts } : {}),
      }
    : null;

  const publishedExams: PublicPublishedExamItem[] = showResults
    ? rawPublishedExams
        .filter(belongsToTenant)
        .filter((e) => {
          const label = String(e?.name || e?.title || "").trim();
          return Boolean(e) && e.is_published === true && Boolean(label);
        })
        .map((e) => ({
          id: String(e.id || "").trim(),
          name: String(e.name || e.title || "").trim(),
          start_date: e.start_date ? String(e.start_date) : null,
          published_at: e.published_at ? String(e.published_at) : null,
        }))
        .filter((e) => Boolean(e.id) && Boolean(e.name))
    : [];

  const registrationNo = extractPublicRegistrationNo(rawRegistrationNo);

  // Strip unpublished pages (and default-OFF opt-in student flags) from the projected config copy
  const {
    show_student_count: _ignoredStudentCountFlag,
    show_student_list: _ignoredStudentListFlag,
    ...restConfig
  } = config;
  const safeConfig: PublicWebsiteConfig = {
    ...restConfig,
    theme_color: resolvedTheme.key,
    theme: resolvedTheme.key,
    layout_theme: layoutTheme,
    show_committee: showCommittee,
    show_results: showResults,
    ...(showStudentCount ? { show_student_count: true } : {}),
    ...(showStudentList ? { show_student_list: true } : {}),
    pages: publishedPages,
    gallery,
    hero_slides: heroSlides,
    hero_carousel_effect: heroCarouselEffect,
    hero_carousel_autoplay: heroCarouselAutoplay,
    hero_carousel_interval_sec: heroCarouselIntervalSec,
    leader_messages: leaderMessages,
    important_links: importantLinks,
  };

  return {
    madrasaId,
    madrasaName: String(madrasaName || "মাদরাসা").trim(),
    config: safeConfig,
    theme: resolvedTheme,
    departments,
    notices,
    teachers,
    committees,
    pages: publishedPages,
    gallery,
    stats,
    studentCount,
    studentCountLabel,
    students,
    registrationNo,
    publishedExams,
  };
}

/**
 * Produces a plain-text excerpt trimmed by Unicode code points (safe for Bengali
 * and multi-byte text) at a word boundary when longer than `maxChars`.
 */
export function makePublicExcerpt(
  raw: string | null | undefined,
  maxChars = 140
): string {
  const cleaned = String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  const limit = Math.max(10, Math.floor(maxChars));
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= limit) {
    return cleaned;
  }

  const sliced = codePoints.slice(0, limit).join("");
  const lastSpace = sliced.lastIndexOf(" ");
  const minBoundary = Math.floor(sliced.length * 0.5);
  const trimmed =
    lastSpace >= minBoundary ? sliced.slice(0, lastSpace) : sliced;

  return `${trimmed.replace(/[\s,;:।\-–—]+$/u, "").trim()}…`;
}

/**
 * Publication guard for a single public notice detail route (`/s/[slug]/notice/[noticeId]`).
 * Enforces:
 * - `showNotices` toggle is ON
 * - Strict tenant match (`madrasa_id === expectedMadrasaId`)
 * - Public audience (`target_audience === "All"`)
 * - Published state (`is_published !== false`)
 * - Whitelisted projection only (`id`, `title`, `content`, `published_at`)
 */
export function projectSinglePublicNotice(
  rawNotice: any,
  expectedMadrasaId: string,
  showNotices: boolean
): PublicNoticeItem | null {
  if (!showNotices || !rawNotice || typeof rawNotice !== "object") return null;
  const tenantId = String(expectedMadrasaId || "").trim();
  if (!tenantId) return null;

  const rowMadrasaId = String(rawNotice.madrasa_id || "").trim();
  if (!rowMadrasaId || rowMadrasaId !== tenantId) return null;

  if (String(rawNotice.target_audience || "") !== "All") return null;
  if (rawNotice.is_published === false || rawNotice.is_active === false) return null;

  const id = String(rawNotice.id || "").trim();
  const title = String(rawNotice.title || "").trim();
  if (!id || !title) return null;

  return {
    id,
    title,
    content: stripHolidayRefTag(String(rawNotice.content || rawNotice.body || "")),
    published_at: String(rawNotice.created_at || rawNotice.published_at || ""),
  };
}

/**
 * Homepage section preview limits (FOLLOWUP63).
 * Sections with more items than their limit show a "More" archive button.
 */
export const PUBLIC_HOME_NOTICES_LIMIT = 4;
export const PUBLIC_HOME_GALLERY_LIMIT = 8;
export const PUBLIC_HOME_TEACHERS_LIMIT = 8;
export const PUBLIC_HOME_STUDENTS_LIMIT = 12;

export interface PublicSectionPreview<T> {
  items: T[];
  total: number;
  hasMore: boolean;
}

/**
 * Pure helper that slices a public section list to its homepage preview limit
 * and reports whether an archive "More" link should be rendered.
 */
export function slicePublicSectionPreview<T>(
  list: readonly T[] | null | undefined,
  limit: number
): PublicSectionPreview<T> {
  const arr = Array.isArray(list) ? list : [];
  const safeLimit = Math.max(0, Math.floor(limit));
  return {
    items: arr.slice(0, safeLimit),
    total: arr.length,
    hasMore: arr.length > safeLimit,
  };
}

export type PublicArchiveSectionKey =
  | "notices"
  | "gallery"
  | "teachers"
  | "students"
  | "results";

/**
 * Pure guard for public archive routes (`/notices`, `/gallery`, `/teachers`, `/students`, `/results`).
 * Ensures hidden/disabled sections (especially `students` when `show_student_list` is OFF,
 * or `results` when `show_results` is OFF) return false so the route renders a neutral 404.
 */
export function canAccessPublicArchiveSection(
  site: ResolvedPublicWebsite | null | undefined,
  section: PublicArchiveSectionKey
): boolean {
  if (!site) return false;
  switch (section) {
    case "notices":
      return Boolean(site.config.show_notices);
    case "teachers":
      return Boolean(site.config.show_teachers);
    case "students":
      return Boolean(site.config.show_student_list);
    case "results":
      return Boolean(site.config.show_results);
    case "gallery":
      return true;
    default:
      return false;
  }
}
