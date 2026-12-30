import { createAdminClient } from "@/lib/supabase/admin";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import {
  buildPublicResultsStudentIdPlaceholder,
  buildSlugSuggestionCandidates,
  canAccessPublicArchiveSection,
  defaultPublicWebsiteConfig,
  extractPublicRegistrationNo,
  matchTenantStudentByPublicId,
  normalizeHeroCarouselEffect,
  normalizeHeroCarouselInterval,
  normalizeWebsiteLayoutTheme,
  projectPublicWebsiteData,
  projectSinglePublicNotice,
  projectSingleStudentPublicExamResult,
  PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE,
  RESERVED_WEBSITE_SLUGS,
  resolveWebsiteTheme,
  sanitizeGalleryItems,
  sanitizeHeroSlides,
  sanitizeImportantLinks,
  sanitizeLeaderMessages,
  validateAndNormalizeCustomPages,
  validateAndNormalizeHeroSlides,
  validateAndNormalizeImportantLinks,
  validateAndNormalizeLeaderMessages,
  validateCustomPageSlug,
  validateGalleryImageUrl,
  validateWebsiteSlug,
  type PublicNoticeItem,
  type PublicPublishedExamItem,
  type PublicSingleStudentExamResult,
  type PublicWebsiteConfig,
  type PublicWebsitePageItem,
  type ResolvedPublicWebsite,
} from "@/lib/public-website";
import { normalizeCommitteeStore } from "@/lib/committees";
import {
  resolveMadrasaPrefix,
  resolveShowStudentIdPrefix,
} from "@/lib/madrasa-prefix";
import { portalExams, studentExam } from "@/lib/portal/exams";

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
  let data: any = null;
  let cachedMeta: Record<string, any> | null = null;

  if (dbClient) {
    const res = await db
      .from("madrasas")
      .select("id, name, address, phone, email, logo_url, registration_no")
      .eq("id", madrasaId)
      .maybeSingle();
    data = res.data;
  } else {
    const { readMergedMetaStore } = await import("@/lib/madrasa-store");
    const [scalarRes, metaRes] = await Promise.all([
      db
        .from("madrasas")
        .select("id, name, address, phone, email, logo_url, reg_no")
        .eq("id", madrasaId)
        .maybeSingle(),
      readMergedMetaStore(madrasaId, false).catch(() => ({} as Record<string, any>)),
    ]);
    if (
      scalarRes.error &&
      /column|schema cache|does not exist/i.test(String(scalarRes.error.message || ""))
    ) {
      const fallbackRes = await db
        .from("madrasas")
        .select("id, name, address, phone, email, logo_url")
        .eq("id", madrasaId)
        .maybeSingle();
      data = fallbackRes.data;
    } else {
      data = scalarRes.data;
    }
    cachedMeta = metaRes && typeof metaRes === "object" ? metaRes : {};
  }

  let logoUrl = sanitizeUrl((data as any)?.logo_url);
  if (!logoUrl && cachedMeta) {
    logoUrl = sanitizeUrl(cachedMeta?.logo_url);
  }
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

  const registrationNo =
    extractPublicRegistrationNo(cachedMeta?.reg_no) ||
    extractPublicRegistrationNo(cachedMeta?.registration_no) ||
    extractPublicRegistrationNo((data as any)?.reg_no) ||
    extractPublicRegistrationNo((data as any)?.registration_no);
  const rawRow = (data || { name: "মাদরাসা" }) as Record<string, any>;
  const rowWithNormalizedPrefix = {
    ...rawRow,
    ...(cachedMeta ? { metadata: cachedMeta } : {}),
    id_prefix:
      rawRow.id_prefix || rawRow.prefix || rawRow.madrasa_prefix || undefined,
  };
  const madrasaPrefix = resolveMadrasaPrefix(rowWithNormalizedPrefix);
  const showStudentIdPrefix = resolveShowStudentIdPrefix(rowWithNormalizedPrefix);

  return {
    madrasaId,
    name: String((data as any)?.name || "মাদরাসা").trim(),
    address: String((data as any)?.address || "").trim(),
    phone: String((data as any)?.phone || "").trim(),
    email: String((data as any)?.email || "").trim(),
    logo_url: logoUrl,
    registration_no: registrationNo,
    id_prefix: rowWithNormalizedPrefix.id_prefix,
    show_student_id_prefix: rawRow.show_student_id_prefix,
    madrasaPrefix,
    showStudentIdPrefix,
  };
}

export async function getMadrasaWebsiteConfig(
  madrasaId: string,
  dbClient?: any
): Promise<{
  madrasaName: string;
  config: PublicWebsiteConfig;
  registrationNo: string | null;
  madrasaPrefix: string;
  showStudentIdPrefix: boolean;
}> {
  const [profile, stored] = await Promise.all([
    fetchMadrasaBaseProfile(madrasaId, dbClient),
    dbClient
      ? dbClient
          .from("madrasa_settings")
          .select("setting_value")
          .eq("madrasa_id", madrasaId)
          .eq("namespace", WEBSITE_NAMESPACE)
          .eq("setting_key", WEBSITE_SETTING_KEY)
          .maybeSingle()
          .then(({ data }: { data?: { setting_value?: unknown } | null }) => {
            if (!data) return { value: null };
            const rawVal = data.setting_value;
            if (typeof rawVal === "string") {
              try {
                return { value: JSON.parse(rawVal) };
              } catch {
                return { value: null };
              }
            }
            return { value: rawVal ?? null };
          })
      : getStructuredMadrasaSetting<Partial<PublicWebsiteConfig>>(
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
    logo_url: sanitizeUrl(val.logo_url) || sanitizeUrl(base.logo_url),
    banner_url: sanitizeUrl(val.banner_url),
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
    layout_theme: normalizeWebsiteLayoutTheme(val.layout_theme),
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
    show_results:
      val.show_results !== undefined ? Boolean(val.show_results) : false,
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
    leader_messages: sanitizeLeaderMessages(val.leader_messages),
    important_links: sanitizeImportantLinks(val.important_links),
    updated_at: val.updated_at,
  };

  return {
    madrasaName: profile.name,
    config,
    registrationNo: profile.registration_no,
    madrasaPrefix: profile.madrasaPrefix,
    showStudentIdPrefix: profile.showStudentIdPrefix,
  };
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

  // Validate leader messages (max 2, plain text only, optional https:// photo)
  let nextLeaderMessages = current.leader_messages || [];
  if (input.leader_messages !== undefined) {
    if (!Array.isArray(input.leader_messages)) {
      throw new Error("পরিচালকদের বাণীর তথ্য সঠিক নয়।");
    }
    const leaderCheck = validateAndNormalizeLeaderMessages(input.leader_messages);
    if (!leaderCheck.ok) {
      throw new Error(leaderCheck.error);
    }
    nextLeaderMessages = leaderCheck.messages;
  }

  // Validate important links (strict href whitelist: https://, http://, /, # only)
  let nextImportantLinks = current.important_links || [];
  if (input.important_links !== undefined) {
    if (!Array.isArray(input.important_links)) {
      throw new Error("গুরুত্বপূর্ণ লিঙ্কের তথ্য সঠিক নয়।");
    }
    const linksCheck = validateAndNormalizeImportantLinks(input.important_links);
    if (!linksCheck.ok) {
      throw new Error(linksCheck.error);
    }
    nextImportantLinks = linksCheck.links;
  }

  const nextThemeKey = resolveWebsiteTheme(
    input.theme ?? input.theme_color ?? current.theme ?? current.theme_color
  ).key;
  const nextLayoutTheme =
    input.layout_theme !== undefined
      ? normalizeWebsiteLayoutTheme(input.layout_theme)
      : normalizeWebsiteLayoutTheme(current.layout_theme);

  if (input.contact_email !== undefined) {
    const emailCandidate = String(input.contact_email || "").trim().slice(0, 120);
    if (emailCandidate && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailCandidate)) {
      throw new Error("সঠিক ইমেইল ঠিকানা দিন।");
    }
  }
  for (const [label, rawUrl] of [
    ["লোগো URL", input.logo_url],
    ["ব্যানার URL", input.banner_url],
  ] as const) {
    if (rawUrl !== undefined) {
      const s = String(rawUrl || "").trim();
      if (s && /^(javascript|vbscript|data):/i.test(s)) {
        throw new Error(`${label} নিরাপদ নয়।`);
      }
    }
  }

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
    layout_theme: nextLayoutTheme,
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
    show_results:
      input.show_results !== undefined
        ? Boolean(input.show_results)
        : Boolean(current.show_results),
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
    leader_messages: nextLeaderMessages,
    important_links: nextImportantLinks,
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

  // Batch 29B (Spec §4.3): Public site stays UP during read_only/unpaid;
  // ONLY billing-suspended (`phase === 'suspended' && access === 'blocked'`) closes it (like platform-suspended).
  try {
    const { getEffectiveSubscriptionForMadrasa } = await import("@/lib/subscription-server");
    const subEff = await getEffectiveSubscriptionForMadrasa(madrasaId, db);
    if (subEff.phase === "suspended" && subEff.access === "blocked") {
      return null;
    }
  } catch {
    // Fail-open: never take down a public website on transient subscription lookup failure
  }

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

  // Batch 29B (Spec §4.3): Public site stays UP during read_only/unpaid;
  // ONLY billing-suspended (`phase === 'suspended' && access === 'blocked'`) closes it.
  try {
    const { getEffectiveSubscriptionForMadrasa } = await import("@/lib/subscription-server");
    const subEff = await getEffectiveSubscriptionForMadrasa(madrasaId, db);
    if (subEff.phase === "suspended" && subEff.access === "blocked") {
      return null;
    }
  } catch {
    // Fail-open
  }

  const { madrasaName, config, registrationNo } = await getMadrasaWebsiteConfig(madrasaId, db);
  if (!config.enabled || config.slug !== check.normalized) return null;

  const needStudentList = Boolean(config.show_student_list);
  const needStudentCount = Boolean(config.show_student_count);
  const needStats = Boolean(config.show_stats);
  const needCommittee = Boolean(config.show_committee);
  const needResults = Boolean(config.show_results);

  // Share a single metadata read when student profiles, stats, committees, or published exams are enabled
  const loadSharedMetadata = async (): Promise<Record<string, any> | null> => {
    if (!needStudentList && !needStats && !needCommittee && !needResults) return null;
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
    if (!needStudentList && !needStudentCount && !needStats) {
      return { rows: [], count: null };
    }
    if (!needStudentList && (needStudentCount || needStats)) {
      // Minimal class_id-only projection for counts/classCounts (NEVER name/phone/guardian/address)
      const { data } = await db
        .from("students")
        .select("id, madrasa_id, class_id")
        .eq("madrasa_id", madrasaId);
      let list: Array<Record<string, any>> = Array.isArray(data) ? data : [];
      if (needStats && list.length > 0) {
        try {
          const meta = await metaPromise;
          const profiles = meta?.student_profiles || {};
          list = list.map((s) => {
            const profile = s?.id ? profiles[String(s.id)] : undefined;
            if (!profile) return { id: s.id, madrasa_id: s.madrasa_id, class_id: s.class_id || null };
            return {
              id: s.id,
              madrasa_id: s.madrasa_id,
              class_id: profile.class_id || s.class_id || null,
              class_name: profile.class_name || null,
            };
          });
        } catch {
          // Best-effort metadata hydration
        }
      }
      return { rows: needStats ? list : [], count: list.length };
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

  const fetchPublishedExams = async (
    metaPromise: Promise<Record<string, any> | null>
  ): Promise<Array<Record<string, any>>> => {
    if (!needResults) return [];
    try {
      const meta = (await metaPromise) || {};
      const allExams = await portalExams(db, madrasaId, meta);
      return Array.isArray(allExams)
        ? allExams.filter((e: any) => e && e.is_published === true)
        : [];
    } catch {
      return [];
    }
  };

  const metaPromise = loadSharedMetadata();

  // Fetch ONLY whitelisted public-safe columns, strictly scoped to this madrasa_id
  const [classesRes, noticesRes, teachersRes, studentsRes, sharedMeta, publishedExamsRes] =
    await Promise.all([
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
      fetchPublishedExams(metaPromise),
    ]);

  const rawCommittees = needCommittee
    ? normalizeCommitteeStore(sharedMeta?.committees).committees
    : [];

  const strictTenantRows = (list: unknown) =>
    Array.isArray(list)
      ? list.filter((r: any) => Boolean(r?.madrasa_id) && String(r.madrasa_id) === madrasaId)
      : [];

  return projectPublicWebsiteData({
    madrasaId,
    madrasaName,
    config,
    rawClasses: strictTenantRows(classesRes?.data),
    rawNotices: strictTenantRows(noticesRes?.data),
    rawTeachers: strictTenantRows(teachersRes?.data),
    rawCommittees,
    rawStudents: strictTenantRows(studentsRes.rows),
    rawStudentCount: studentsRes.count,
    rawRegistrationNo: registrationNo,
    rawPublishedExams: publishedExamsRes,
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

export interface PublicExamResultLookupResponse {
  allowed: boolean;
  site: ResolvedPublicWebsite | null;
  exams: PublicPublishedExamItem[];
  selectedExamId: string;
  studentIdQuery: string;
  studentIdPlaceholder: string;
  result: PublicSingleStudentExamResult | null;
  notFoundMessage: string | null;
}

/**
 * Resolves a single student's published exam result for `/s/[slug]/results` (FOLLOWUP108 Part B2).
 *
 * Security & privacy invariants:
 * - Returns `{ allowed: false }` (caller renders neutral 404) when site is disabled or `show_results` is OFF.
 * - Lists & queries ONLY exams where `is_published === true` (via `portalExams` + `published()`).
 * - Resolves student strictly within `site.madrasaId` by Student ID (full prefixed ID or bare number),
 *   reusing F86 prefix/sequence parsing; rejects foreign prefixes & phone-number lookups.
 * - Calls `studentExam(...)` (which runs `examReport` + `computeStudentExamSummary` + `rankSummaries` server-side)
 *   and projects ONLY the single queried student's DTO — ZERO classmate data, full merit list, phone, address, or guardian info ever returned.
 * - Returns generic Bengali message on any miss so student existence or unpublished state is never leaked.
 */
export async function lookupPublicStudentExamResult(params: {
  slug: string;
  examId?: string | null;
  studentIdentifier?: string | null;
  dbClient?: any;
  metaOverride?: Record<string, any> | null;
}): Promise<PublicExamResultLookupResponse> {
  const db = params.dbClient || (await createAdminClient());
  const site = await resolvePublicWebsiteBySlug(params.slug, db);

  if (!site || !canAccessPublicArchiveSection(site, "results")) {
    return {
      allowed: false,
      site: null,
      exams: [],
      selectedExamId: "",
      studentIdQuery: "",
      studentIdPlaceholder: buildPublicResultsStudentIdPlaceholder(null, false),
      result: null,
      notFoundMessage: null,
    };
  }

  let meta: Record<string, any> = params.metaOverride || {};
  if (!params.metaOverride) {
    try {
      const { getMadrasaMetadata } = await import("@/lib/sessions");
      const loaded = await getMadrasaMetadata(site.madrasaId);
      if (loaded && typeof loaded === "object") {
        meta = loaded;
      }
    } catch {
      meta = {};
    }
  }

  const [allTenantExams, profile] = await Promise.all([
    portalExams(db, site.madrasaId, meta).catch(() => []),
    fetchMadrasaBaseProfile(site.madrasaId, db),
  ]);

  const effectivePrefix = resolveMadrasaPrefix(
    { ...profile, metadata: meta },
    profile.name
  );
  const effectiveShowPrefix = resolveShowStudentIdPrefix({
    ...profile,
    metadata: meta,
  });
  const studentIdPlaceholder = buildPublicResultsStudentIdPlaceholder(
    effectivePrefix,
    effectiveShowPrefix
  );

  const publishedRawExams = (Array.isArray(allTenantExams) ? allTenantExams : []).filter(
    (e: any) => e && e.is_published === true && Boolean(String(e.id || "").trim())
  );

  const exams: PublicPublishedExamItem[] = publishedRawExams.map((e: any) => ({
    id: String(e.id).trim(),
    name: String(e.name || e.title || "").trim(),
    start_date: e.start_date ? String(e.start_date) : null,
    published_at: e.published_at ? String(e.published_at) : null,
  }));

  const selectedExamId = String(params.examId || "").trim();
  const studentIdQuery = String(params.studentIdentifier || "").trim();

  // Initial page load without a submitted search
  if (!selectedExamId && !studentIdQuery) {
    return {
      allowed: true,
      site,
      exams,
      selectedExamId: exams[0]?.id || "",
      studentIdQuery: "",
      studentIdPlaceholder,
      result: null,
      notFoundMessage: null,
    };
  }

  // Partial search missing exam or student ID
  if (!selectedExamId || !studentIdQuery) {
    return {
      allowed: true,
      site,
      exams,
      selectedExamId: selectedExamId || exams[0]?.id || "",
      studentIdQuery,
      studentIdPlaceholder,
      result: null,
      notFoundMessage: PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE,
    };
  }

  // Strictly require the selected exam to be in this tenant's published exams
  const targetExam = publishedRawExams.find(
    (e: any) => String(e.id) === selectedExamId && e.is_published === true
  );
  if (!targetExam) {
    return {
      allowed: true,
      site,
      exams,
      selectedExamId,
      studentIdQuery,
      studentIdPlaceholder,
      result: null,
      notFoundMessage: PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE,
    };
  }

  // Fetch tenant students strictly scoped to this madrasa in canonical created_at asc order (F86 parity)
  let studentRows: Array<Record<string, any>> = [];
  const primaryStudents = await db
    .from("students")
    .select(
      "id, madrasa_id, first_name, last_name, roll_number, class_id, student_id, admission_no, registration_no, created_at, classes(id, name)"
    )
    .eq("madrasa_id", site.madrasaId)
    .order("created_at", { ascending: true });

  if (!primaryStudents.error && Array.isArray(primaryStudents.data)) {
    studentRows = primaryStudents.data;
  } else {
    const fallbackStudents = await db
      .from("students")
      .select("id, madrasa_id, first_name, last_name, roll_number, class_id, created_at, classes(id, name)")
      .eq("madrasa_id", site.madrasaId)
      .order("created_at", { ascending: true });
    studentRows = Array.isArray(fallbackStudents.data) ? fallbackStudents.data : [];
  }

  // Hydrate optional student_profiles fields (whitelisted identity fields ONLY — never phone/guardian/address)
  const profilesMap =
    meta?.student_profiles && typeof meta.student_profiles === "object"
      ? (meta.student_profiles as Record<string, any>)
      : {};
  const hydratedStudents = studentRows
    .filter((s) => Boolean(s?.madrasa_id) && String(s.madrasa_id) === String(site.madrasaId))
    .map((s) => {
      const p = s?.id ? profilesMap[String(s.id)] : undefined;
      if (!p) return s;
      return {
        id: s.id,
        madrasa_id: s.madrasa_id,
        first_name: s.first_name || p.first_name || "",
        last_name: s.last_name || p.last_name || "",
        roll_number: p.roll_number ?? s.roll_number ?? null,
        class_id: p.class_id || s.class_id || null,
        class_name: p.class_name || s.class_name || null,
        classes: s.classes || null,
        student_id: s.student_id || p.student_id || null,
        admission_no: s.admission_no || p.admission_no || null,
        registration_no: s.registration_no || p.registration_no || null,
      };
    });

  const matched = matchTenantStudentByPublicId({
    rawIdentifier: studentIdQuery,
    students: hydratedStudents,
    tenantPrefix: effectivePrefix,
    showPrefix: effectiveShowPrefix,
  });

  if (!matched?.student?.id) {
    return {
      allowed: true,
      site,
      exams,
      selectedExamId,
      studentIdQuery,
      studentIdPlaceholder,
      result: null,
      notFoundMessage: PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE,
    };
  }

  // Reuse existing portal/exam server computation: returns ONLY this single student's summary & merit
  const { summary, merit } = await studentExam(
    db,
    site.madrasaId,
    targetExam,
    String(matched.student.id),
    meta
  );

  // Resolve class name for the single student if not directly populated on student row
  let resolvedClassName = String(
    matched.student.class_name ||
      (Array.isArray(matched.student.classes)
        ? matched.student.classes[0]?.name
        : matched.student.classes?.name) ||
      ""
  ).trim();
  if (!resolvedClassName && matched.student.class_id) {
    const classMatch = site.departments.find(
      (d) => String(d.id) === String(matched.student.class_id)
    );
    if (classMatch?.name) {
      resolvedClassName = classMatch.name;
    } else {
      const { data: clsRow } = await db
        .from("classes")
        .select("id, name")
        .eq("madrasa_id", site.madrasaId)
        .eq("id", matched.student.class_id)
        .maybeSingle();
      if (clsRow?.name) resolvedClassName = String(clsRow.name).trim();
    }
  }

  const card = projectSingleStudentPublicExamResult({
    exam: {
      id: String(targetExam.id),
      name: String(targetExam.name || targetExam.title || "").trim(),
    },
    student: {
      first_name: matched.student.first_name,
      last_name: matched.student.last_name,
      roll_number: matched.student.roll_number,
      class_name: resolvedClassName,
    },
    studentDisplayId: matched.displayId,
    summary,
    merit,
  });

  if (!card) {
    return {
      allowed: true,
      site,
      exams,
      selectedExamId,
      studentIdQuery,
      studentIdPlaceholder,
      result: null,
      notFoundMessage: PUBLIC_EXAM_RESULT_NOT_FOUND_MESSAGE,
    };
  }

  return {
    allowed: true,
    site,
    exams,
    selectedExamId,
    studentIdQuery,
    studentIdPlaceholder,
    result: card,
    notFoundMessage: null,
  };
}
