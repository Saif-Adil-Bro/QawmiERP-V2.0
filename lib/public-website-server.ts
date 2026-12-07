import { createAdminClient } from "@/lib/supabase/admin";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import {
  buildSlugSuggestionCandidates,
  defaultPublicWebsiteConfig,
  normalizeHeroCarouselEffect,
  normalizeHeroCarouselInterval,
  projectPublicWebsiteData,
  projectSinglePublicNotice,
  RESERVED_WEBSITE_SLUGS,
  resolveWebsiteTheme,
  sanitizeGalleryItems,
  sanitizeHeroSlides,
  validateAndNormalizeCustomPages,
  validateAndNormalizeHeroSlides,
  validateCustomPageSlug,
  validateGalleryImageUrl,
  validateWebsiteSlug,
  type PublicNoticeItem,
  type PublicWebsiteConfig,
  type PublicWebsitePageItem,
  type ResolvedPublicWebsite,
} from "@/lib/public-website";
import { normalizeCommitteeStore } from "@/lib/committees";

const WEBSITE_NAMESPACE = "website";
const WEBSITE_SETTING_KEY = "public_website_config";

function sanitizeUrl(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    if (s.startsWith("/")) return s;
  }
  return "";
}

async function fetchMadrasaBaseProfile(madrasaId: string, dbClient?: any) {
  const db = dbClient || (await createAdminClient());
  const { data } = await db
    .from("madrasas")
    .select("id, name, address, phone, email, logo_url, registration_no")
    .eq("id", madrasaId)
    .maybeSingle();

  let logoUrl = sanitizeUrl((data as any)?.logo_url);
  if (!logoUrl && typeof (data as any)?.registration_no === "string") {
    const raw = (data as any).registration_no.trimStart();
    if (raw.startsWith("{")) {
      try {
        const parsed = JSON.parse(raw);
        logoUrl = sanitizeUrl(parsed?.logo_url);
      } catch {
        // non-JSON registration_no
      }
    }
  }
  if (!logoUrl && data?.id && db?.storage?.from) {
    try {
      const fileName = `madrasa_logo_${data.id}.png`;
      const bucket = db.storage.from("logos");
      if (typeof bucket?.list === "function") {
        const { data: files, error: listErr } = await bucket.list("", {
          search: fileName,
          limit: 10,
        });
        const exists =
          !listErr &&
          Array.isArray(files) &&
          files.some((f: any) => String(f?.name || "") === fileName);
        if (exists && typeof bucket?.getPublicUrl === "function") {
          const { data: pub } = bucket.getPublicUrl(fileName);
          if (pub?.publicUrl) logoUrl = sanitizeUrl(pub.publicUrl);
        }
      }
    } catch {
      // non-fatal — leave logoUrl empty so UI renders graceful text fallback
    }
  }

  return {
    madrasaId,
    name: String((data as any)?.name || "মাদরাসা").trim(),
    address: String((data as any)?.address || "").trim(),
    phone: String((data as any)?.phone || "").trim(),
    email: String((data as any)?.email || "").trim(),
    logo_url: logoUrl,
  };
}

export async function getMadrasaWebsiteConfig(
  madrasaId: string,
  dbClient?: any
): Promise<{ madrasaName: string; config: PublicWebsiteConfig }> {
  const [profile, stored] = await Promise.all([
    fetchMadrasaBaseProfile(madrasaId, dbClient),
    getStructuredMadrasaSetting<Partial<PublicWebsiteConfig>>(
      madrasaId,
      WEBSITE_NAMESPACE,
      WEBSITE_SETTING_KEY,
      true
    ),
  ]);

  const base = defaultPublicWebsiteConfig(profile);
  const val = stored?.value && typeof stored.value === "object" ? stored.value : {};

  const resolvedThemeKey = resolveWebsiteTheme(val.theme ?? val.theme_color).key;
  const parsedPages = validateAndNormalizeCustomPages(val.pages);

  const config: PublicWebsiteConfig = {
    enabled: Boolean(val.enabled ?? base.enabled),
    slug: String(val.slug || base.slug).trim().toLowerCase(),
    logo_url: String(val.logo_url !== undefined ? val.logo_url : base.logo_url).trim(),
    banner_url: String(val.banner_url || "").trim(),
    about_text: String(val.about_text || "").trim(),
    tagline: String(val.tagline || "").trim(),
    contact_phone: String(
      val.contact_phone !== undefined ? val.contact_phone : base.contact_phone
    ).trim(),
    contact_email: String(
      val.contact_email !== undefined ? val.contact_email : base.contact_email
    ).trim(),
    address: String(val.address !== undefined ? val.address : base.address).trim(),
    theme_color: resolvedThemeKey,
    theme: resolvedThemeKey,
    show_departments:
      val.show_departments !== undefined ? Boolean(val.show_departments) : true,
    show_notices:
      val.show_notices !== undefined ? Boolean(val.show_notices) : false,
    show_teachers:
      val.show_teachers !== undefined ? Boolean(val.show_teachers) : false,
    show_committee:
      val.show_committee !== undefined ? Boolean(val.show_committee) : false,
    show_stats: val.show_stats !== undefined ? Boolean(val.show_stats) : false,
    show_student_count:
      val.show_student_count !== undefined ? Boolean(val.show_student_count) : false,
    show_student_list:
      val.show_student_list !== undefined ? Boolean(val.show_student_list) : false,
    established_year: String(val.established_year || "").trim().slice(0, 20),
    pages: parsedPages.ok ? parsedPages.pages : [],
    gallery: sanitizeGalleryItems(val.gallery),
    hero_slides: sanitizeHeroSlides(val.hero_slides),
    hero_carousel_effect: normalizeHeroCarouselEffect(val.hero_carousel_effect),
    hero_carousel_autoplay:
      val.hero_carousel_autoplay !== undefined
        ? Boolean(val.hero_carousel_autoplay)
        : true,
    hero_carousel_interval_sec: normalizeHeroCarouselInterval(
      val.hero_carousel_interval_sec
    ),
    updated_at: val.updated_at,
  };

  return { madrasaName: profile.name, config };
}

/**
 * Checks whether a website slug is unique across all madrasas.
 * Reads all tenant website configs from `madrasa_settings` (`website / public_website_config`).
 * When taken, also returns up to 3 verified-free alternative slug suggestions.
 */
export async function isWebsiteSlugAvailable(
  rawSlug: string,
  excludeMadrasaId?: string,
  dbClient?: any
): Promise<{
  available: boolean;
  normalized: string;
  error?: string;
  reason?: "invalid" | "reserved" | "taken";
  suggestions?: string[];
}> {
  const check = validateWebsiteSlug(rawSlug);
  if (!check.valid) {
    const isReserved = RESERVED_WEBSITE_SLUGS.has(check.normalized);
    return {
      available: false,
      normalized: check.normalized,
      error: check.error,
      reason: isReserved ? "reserved" : "invalid",
    };
  }

  const db = dbClient || (await createAdminClient());
  const { data, error } = await db
    .from("madrasa_settings")
    .select("madrasa_id, setting_value")
    .eq("namespace", WEBSITE_NAMESPACE)
    .eq("setting_key", WEBSITE_SETTING_KEY);

  if (!error && Array.isArray(data)) {
    const takenSlugs = new Set<string>();
    let conflictFound = false;

    for (const row of data as any[]) {
      const existingSlug = String(row?.setting_value?.slug || "").trim().toLowerCase();
      if (!existingSlug) continue;
      if (excludeMadrasaId && String(row.madrasa_id) === String(excludeMadrasaId)) {
        continue;
      }
      takenSlugs.add(existingSlug);
      if (existingSlug === check.normalized) {
        conflictFound = true;
      }
    }

    if (conflictFound) {
      return {
        available: false,
        normalized: check.normalized,
        reason: "taken",
        error: "এই স্লাগটি অন্য একটি মাদরাসা ইতিমধ্যে ব্যবহার করছে।",
        suggestions: buildSlugSuggestionCandidates(check.normalized, takenSlugs, 3),
      };
    }
  }

  return { available: true, normalized: check.normalized };
}

export async function saveMadrasaWebsiteConfig(
  madrasaId: string,
  input: Partial<PublicWebsiteConfig>
): Promise<PublicWebsiteConfig> {
  const { config: current } = await getMadrasaWebsiteConfig(madrasaId);
  const candidateSlug = String(input.slug ?? current.slug).trim().toLowerCase();

  const slugCheck = await isWebsiteSlugAvailable(candidateSlug, madrasaId);
  if (!slugCheck.available) {
    throw new Error(slugCheck.error || "অবৈধ বা ব্যবহৃত স্লাগ।");
  }

  // Validate custom pages (slug uniqueness, URL-safe format, and server-side HTML sanitization)
  let nextPages = current.pages || [];
  if (input.pages !== undefined) {
    const pagesCheck = validateAndNormalizeCustomPages(input.pages);
    if (!pagesCheck.ok) {
      throw new Error(pagesCheck.error);
    }
    nextPages = pagesCheck.pages;
  }

  // Validate gallery items (strict https://)
  let nextGallery = current.gallery || [];
  if (input.gallery !== undefined) {
    if (!Array.isArray(input.gallery)) {
      throw new Error("গ্যালারির তথ্য সঠিক নয়।");
    }
    for (const item of input.gallery) {
      const check = validateGalleryImageUrl(String(item?.image_url || ""));
      if (!check.ok) {
        throw new Error(check.error);
      }
    }
    nextGallery = sanitizeGalleryItems(input.gallery);
  }

  // Validate hero carousel slides (strict https:// for images, safe CTA hrefs, text-only allowed)
  let nextHeroSlides = current.hero_slides || [];
  if (input.hero_slides !== undefined) {
    if (!Array.isArray(input.hero_slides)) {
      throw new Error("হিরো স্লাইডের তথ্য সঠিক নয়।");
    }
    const slidesCheck = validateAndNormalizeHeroSlides(input.hero_slides);
    if (!slidesCheck.ok) {
      throw new Error(slidesCheck.error);
    }
    nextHeroSlides = slidesCheck.slides;
  }

  const nextThemeKey = resolveWebsiteTheme(
    input.theme ?? input.theme_color ?? current.theme ?? current.theme_color
  ).key;

  const next: PublicWebsiteConfig = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
    slug: slugCheck.normalized,
    logo_url:
      input.logo_url !== undefined ? sanitizeUrl(input.logo_url) : current.logo_url,
    banner_url:
      input.banner_url !== undefined
        ? sanitizeUrl(input.banner_url)
        : current.banner_url,
    about_text:
      input.about_text !== undefined
        ? String(input.about_text || "").trim().slice(0, 4000)
        : current.about_text,
    tagline:
      input.tagline !== undefined
        ? String(input.tagline || "").trim().slice(0, 200)
        : current.tagline,
    contact_phone:
      input.contact_phone !== undefined
        ? String(input.contact_phone || "").trim().slice(0, 40)
        : current.contact_phone,
    contact_email:
      input.contact_email !== undefined
        ? String(input.contact_email || "").trim().slice(0, 120)
        : current.contact_email,
    address:
      input.address !== undefined
        ? String(input.address || "").trim().slice(0, 400)
        : current.address,
    theme_color: nextThemeKey,
    theme: nextThemeKey,
    show_departments:
      input.show_departments !== undefined
        ? Boolean(input.show_departments)
        : current.show_departments,
    show_notices:
      input.show_notices !== undefined
        ? Boolean(input.show_notices)
        : current.show_notices,
    show_teachers:
      input.show_teachers !== undefined
        ? Boolean(input.show_teachers)
        : current.show_teachers,
    show_committee:
      input.show_committee !== undefined
        ? Boolean(input.show_committee)
        : Boolean(current.show_committee),
    show_stats:
      input.show_stats !== undefined
        ? Boolean(input.show_stats)
        : Boolean(current.show_stats),
    show_student_count:
      input.show_student_count !== undefined
        ? Boolean(input.show_student_count)
        : Boolean(current.show_student_count),
    show_student_list:
      input.show_student_list !== undefined
        ? Boolean(input.show_student_list)
        : Boolean(current.show_student_list),
    established_year:
      input.established_year !== undefined
        ? String(input.established_year || "").trim().slice(0, 20)
        : String(current.established_year || ""),
    pages: nextPages,
    gallery: nextGallery,
    hero_slides: nextHeroSlides,
    hero_carousel_effect:
      input.hero_carousel_effect !== undefined
        ? normalizeHeroCarouselEffect(input.hero_carousel_effect)
        : normalizeHeroCarouselEffect(current.hero_carousel_effect),
    hero_carousel_autoplay:
      input.hero_carousel_autoplay !== undefined
        ? Boolean(input.hero_carousel_autoplay)
        : current.hero_carousel_autoplay !== undefined
          ? Boolean(current.hero_carousel_autoplay)
          : true,
    hero_carousel_interval_sec:
      input.hero_carousel_interval_sec !== undefined
        ? normalizeHeroCarouselInterval(input.hero_carousel_interval_sec)
        : normalizeHeroCarouselInterval(current.hero_carousel_interval_sec),
    updated_at: new Date().toISOString(),
  };

  const saved = await saveStructuredMadrasaSetting(
    madrasaId,
    WEBSITE_NAMESPACE,
    WEBSITE_SETTING_KEY,
    next
  );
  if (!saved.ok) {
    throw new Error("ওয়েবসাইট সেটিংস সংরক্ষণ করা যায়নি।");
  }
  return next;
}

export interface ResolvedWebsiteSlugTenant {
  madrasaId: string;
  madrasaName: string;
  slug: string;
  enabled: boolean;
}

/**
 * Lightweight slug -> tenant lookup for subdomain login branding and tenant-match guard.
 * Uses the same `madrasa_settings` (`website / public_website_config`) store as `resolvePublicWebsiteBySlug`
 * and `isWebsiteSlugAvailable`.
 */
export async function resolveTenantByWebsiteSlug(
  rawSlug: string,
  dbClient?: any
): Promise<ResolvedWebsiteSlugTenant | null> {
  const check = validateWebsiteSlug(rawSlug);
  if (!check.valid) return null;

  const db = dbClient || (await createAdminClient());
  const { data: rows, error } = await db
    .from("madrasa_settings")
    .select("madrasa_id, setting_value")
    .eq("namespace", WEBSITE_NAMESPACE)
    .eq("setting_key", WEBSITE_SETTING_KEY);

  if (error || !Array.isArray(rows)) return null;

  const matches = rows.filter((row: any) => {
    const val = row?.setting_value;
    if (!val || typeof val !== "object") return false;
    return String(val.slug || "").trim().toLowerCase() === check.normalized;
  });

  const match =
    matches.find((row: any) => Boolean(row?.setting_value?.enabled) === true) ||
    matches[0];

  if (!match?.madrasa_id) return null;

  const madrasaId = String(match.madrasa_id);
  const { checkMadrasaPlatformAccess } = await import("@/lib/platform-admin-server");
  const access = await checkMadrasaPlatformAccess(madrasaId, db);
  if (!access.allowed) return null;

  const profile = await fetchMadrasaBaseProfile(madrasaId, db);
  return {
    madrasaId,
    madrasaName: profile.name,
    slug: check.normalized,
    enabled: Boolean(match?.setting_value?.enabled),
  };
}

/**
 * Resolves a public madrasa website by its unique slug.
 * - Returns `null` if slug is invalid, unknown, OR if the madrasa's website is OFF.
 * - Strictly tenant-scoped: only queries classes, notices, and teachers with `.eq("madrasa_id", madrasaId)`.
 * - Projects through `projectPublicWebsiteData` so NO private/student/finance/staff-phone/committee-private/unpublished-page data can leak.
 */
export async function resolvePublicWebsiteBySlug(
  rawSlug: string,
  dbClient?: any
): Promise<ResolvedPublicWebsite | null> {
  const check = validateWebsiteSlug(rawSlug);
  if (!check.valid) return null;

  const db = dbClient || (await createAdminClient());
  const { data: rows, error } = await db
    .from("madrasa_settings")
    .select("madrasa_id, setting_value")
    .eq("namespace", WEBSITE_NAMESPACE)
    .eq("setting_key", WEBSITE_SETTING_KEY);

  if (error || !Array.isArray(rows)) return null;

  const match = rows.find((row: any) => {
    const val = row?.setting_value;
    if (!val || typeof val !== "object") return false;
    return (
      Boolean(val.enabled) === true &&
      String(val.slug || "").trim().toLowerCase() === check.normalized
    );
  });

  if (!match?.madrasa_id) return null;

  const madrasaId = String(match.madrasa_id);
  const { checkMadrasaPlatformAccess } = await import("@/lib/platform-admin-server");
  const access = await checkMadrasaPlatformAccess(madrasaId, db);
  if (!access.allowed) return null;

  const { madrasaName, config } = await getMadrasaWebsiteConfig(madrasaId, db);
  if (!config.enabled || config.slug !== check.normalized) return null;

  const needStudentList = Boolean(config.show_student_list);
  const needStudentCount = Boolean(config.show_student_count);
  const needCommittee = Boolean(config.show_committee);

  // Share a single metadata read when either student profiles or committees are enabled
  const loadSharedMetadata = async (): Promise<Record<string, any> | null> => {
    if (!needStudentList && !needCommittee) return null;
    try {
      const { getMadrasaMetadata } = await import("@/lib/sessions");
      const meta = await getMadrasaMetadata(madrasaId);
      return meta && typeof meta === "object" ? meta : null;
    } catch {
      return null;
    }
  };

  const fetchPublicStudents = async (
    metaPromise: Promise<Record<string, any> | null>
  ): Promise<{
    rows: Array<Record<string, any>>;
    count: number | null;
  }> => {
    if (!needStudentList && !needStudentCount) {
      return { rows: [], count: null };
    }
    if (!needStudentList && needStudentCount) {
      const { data } = await db
        .from("students")
        .select("id, madrasa_id")
        .eq("madrasa_id", madrasaId);
      const list = Array.isArray(data) ? data : [];
      return { rows: [], count: list.length };
    }

    // List is ON: fetch whitelisted columns only (NEVER phone/guardian/address/dob/fees)
    let studentRows: Array<Record<string, any>> = [];
    const primary = await db
      .from("students")
      .select("id, madrasa_id, first_name, last_name, class_id, roll_number, photo_url")
      .eq("madrasa_id", madrasaId);
    if (!primary.error && Array.isArray(primary.data)) {
      studentRows = primary.data;
    } else {
      const fallback = await db
        .from("students")
        .select("id, madrasa_id, first_name, last_name, class_id, roll_number")
        .eq("madrasa_id", madrasaId);
      studentRows = Array.isArray(fallback.data) ? fallback.data : [];
    }

    // Merge photo_url / class_id / class_name / roll_number from madrasa metadata profiles
    // (whitelisted fields ONLY — never guardian/phone/address/dob)
    try {
      const meta = await metaPromise;
      const profiles = meta?.student_profiles || {};
      studentRows = studentRows.map((s) => {
        const profile = s?.id ? profiles[String(s.id)] : undefined;
        if (!profile) return s;
        return {
          id: s.id,
          madrasa_id: s.madrasa_id,
          first_name: s.first_name || profile.first_name || "",
          last_name: s.last_name || profile.last_name || "",
          class_id: profile.class_id || s.class_id || null,
          class_name: profile.class_name || s.class_name || null,
          roll_number: profile.roll_number ?? s.roll_number ?? "",
          photo_url: profile.photo_url || s.photo_url || null,
        };
      });
    } catch {
      // Metadata hydration is best-effort (e.g., when running with mock DB in unit tests)
    }

    return { rows: studentRows, count: studentRows.length };
  };

  const metaPromise = loadSharedMetadata();

  // Fetch ONLY whitelisted public-safe columns, strictly scoped to this madrasa_id
  const [classesRes, noticesRes, teachersRes, studentsRes, sharedMeta] = await Promise.all([
    config.show_departments || config.show_stats || needStudentList
      ? db
          .from("classes")
          .select("id, madrasa_id, name, description")
          .eq("madrasa_id", madrasaId)
          .order("name", { ascending: true })
      : Promise.resolve({ data: [] }),
    config.show_notices
      ? db
          .from("notices")
          .select("id, madrasa_id, title, content, target_audience, created_at")
          .eq("madrasa_id", madrasaId)
          .eq("target_audience", "All")
          .order("created_at", { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [] }),
    config.show_teachers || config.show_stats
      ? db
          .from("teachers")
          .select("id, madrasa_id, first_name, last_name, designation")
          .eq("madrasa_id", madrasaId)
          .order("first_name", { ascending: true })
      : Promise.resolve({ data: [] }),
    fetchPublicStudents(metaPromise),
    metaPromise,
  ]);

  const rawCommittees = needCommittee
    ? normalizeCommitteeStore(sharedMeta?.committees).committees
    : [];

  return projectPublicWebsiteData({
    madrasaId,
    madrasaName,
    config,
    rawClasses: Array.isArray(classesRes?.data) ? classesRes.data : [],
    rawNotices: Array.isArray(noticesRes?.data) ? noticesRes.data : [],
    rawTeachers: Array.isArray(teachersRes?.data) ? teachersRes.data : [],
    rawCommittees,
    rawStudents: studentsRes.rows,
    rawStudentCount: studentsRes.count,
  });
}

/**
 * Resolves a single PUBLISHED custom page at `/s/[slug]/p/[pageSlug]`.
 * Returns `null` (neutral 404) if the site is unknown/disabled OR the page is unpublished/unknown.
 */
export async function resolvePublicWebsitePageBySlug(
  rawSiteSlug: string,
  rawPageSlug: string,
  dbClient?: any
): Promise<{ site: ResolvedPublicWebsite; page: PublicWebsitePageItem } | null> {
  const pageCheck = validateCustomPageSlug(rawPageSlug);
  if (!pageCheck.valid) return null;

  const site = await resolvePublicWebsiteBySlug(rawSiteSlug, dbClient);
  if (!site) return null;

  const page = site.pages.find(
    (p) => p.is_published && p.slug === pageCheck.normalized
  );
  if (!page) return null;

  return { site, page };
}

/**
 * Resolves a single PUBLISHED public notice at `/s/[slug]/notice/[noticeId]`.
 * Enforces the exact same publication & tenant rules as the home-page list:
 * - Site must be enabled and slug valid
 * - `show_notices` toggle must be ON
 * - Notice must belong to `site.madrasaId` AND have `target_audience === "All"`
 * Returns `null` on any mismatch or invalid ID (caller renders neutral 404).
 */
export async function resolvePublicNoticeById(
  rawSiteSlug: string,
  rawNoticeId: string,
  dbClient?: any
): Promise<{ site: ResolvedPublicWebsite; notice: PublicNoticeItem } | null> {
  const noticeId = String(rawNoticeId || "").trim();
  if (!noticeId || noticeId.length > 120) return null;

  const db = dbClient || (await createAdminClient());
  const site = await resolvePublicWebsiteBySlug(rawSiteSlug, db);
  if (!site || !site.config.show_notices) return null;

  // Fast path: if it's already in the projected recent notices list, use it directly
  const fromList = site.notices.find((n) => n.id === noticeId);
  if (fromList) {
    return { site, notice: fromList };
  }

  // Fallback for older published notices beyond the home-page limit(20)
  const { data, error } = await db
    .from("notices")
    .select("id, madrasa_id, title, content, target_audience, created_at")
    .eq("id", noticeId)
    .eq("madrasa_id", site.madrasaId)
    .eq("target_audience", "All")
    .maybeSingle();

  if (error || !data) return null;

  const projected = projectSinglePublicNotice(
    data,
    site.madrasaId,
    site.config.show_notices
  );
  if (!projected) return null;

  return { site, notice: projected };
}

/**
 * Resolves the full published notices archive at `/s/[slug]/notices`.
 * Enforces the exact same publication & tenant rules as the home-page list:
 * - Site must be enabled and slug valid
 * - `show_notices` toggle must be ON
 * - Strict tenant match + `target_audience === "All"`
 * Returns `null` when hidden or unknown (caller renders neutral 404).
 */
export async function resolvePublicNoticesArchiveBySlug(
  rawSiteSlug: string,
  dbClient?: any
): Promise<{ site: ResolvedPublicWebsite; notices: PublicNoticeItem[] } | null> {
  const db = dbClient || (await createAdminClient());
  const site = await resolvePublicWebsiteBySlug(rawSiteSlug, db);
  if (!site || !site.config.show_notices) return null;

  const { data, error } = await db
    .from("notices")
    .select("id, madrasa_id, title, content, target_audience, created_at")
    .eq("madrasa_id", site.madrasaId)
    .eq("target_audience", "All")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error || !Array.isArray(data)) {
    return { site, notices: site.notices };
  }

  const notices = data
    .map((row: any) =>
      projectSinglePublicNotice(row, site.madrasaId, site.config.show_notices)
    )
    .filter((n): n is PublicNoticeItem => n !== null);

  return { site, notices };
}
