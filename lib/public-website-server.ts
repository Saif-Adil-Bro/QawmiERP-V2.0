import { createAdminClient } from "@/lib/supabase/admin";
import {
  getStructuredMadrasaSetting,
  saveStructuredMadrasaSetting,
} from "@/lib/structured-config";
import {
  defaultPublicWebsiteConfig,
  projectPublicWebsiteData,
  resolveWebsiteTheme,
  validateWebsiteSlug,
  type PublicWebsiteConfig,
  type ResolvedPublicWebsite,
} from "@/lib/public-website";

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
    theme_color: resolveWebsiteTheme(val.theme_color).key,
    show_departments:
      val.show_departments !== undefined ? Boolean(val.show_departments) : true,
    show_notices:
      val.show_notices !== undefined ? Boolean(val.show_notices) : false,
    show_teachers:
      val.show_teachers !== undefined ? Boolean(val.show_teachers) : false,
    updated_at: val.updated_at,
  };

  return { madrasaName: profile.name, config };
}

/**
 * Checks whether a website slug is unique across all madrasas.
 * Reads all tenant website configs from `madrasa_settings` (`website / public_website_config`).
 */
export async function isWebsiteSlugAvailable(
  rawSlug: string,
  excludeMadrasaId?: string,
  dbClient?: any
): Promise<{ available: boolean; normalized: string; error?: string }> {
  const check = validateWebsiteSlug(rawSlug);
  if (!check.valid) {
    return { available: false, normalized: check.normalized, error: check.error };
  }

  const db = dbClient || (await createAdminClient());
  const { data, error } = await db
    .from("madrasa_settings")
    .select("madrasa_id, setting_value")
    .eq("namespace", WEBSITE_NAMESPACE)
    .eq("setting_key", WEBSITE_SETTING_KEY);

  if (!error && Array.isArray(data)) {
    const conflict = data.find((row: any) => {
      if (excludeMadrasaId && String(row.madrasa_id) === String(excludeMadrasaId)) {
        return false;
      }
      const existingSlug = String(row?.setting_value?.slug || "").trim().toLowerCase();
      return existingSlug === check.normalized;
    });
    if (conflict) {
      return {
        available: false,
        normalized: check.normalized,
        error: "এই স্লাগটি অন্য একটি মাদরাসা ইতিমধ্যে ব্যবহার করছে।",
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
    theme_color: resolveWebsiteTheme(input.theme_color ?? current.theme_color).key,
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

/**
 * Resolves a public madrasa website by its unique slug.
 * - Returns `null` if slug is invalid, unknown, OR if the madrasa's website is OFF.
 * - Strictly tenant-scoped: only queries classes, notices, and teachers with `.eq("madrasa_id", madrasaId)`.
 * - Projects through `projectPublicWebsiteData` so NO private/student/finance/staff-phone data can leak.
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

  // Fetch ONLY whitelisted public-safe columns, strictly scoped to this madrasa_id
  const [classesRes, noticesRes, teachersRes] = await Promise.all([
    config.show_departments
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
    config.show_teachers
      ? db
          .from("teachers")
          .select("id, madrasa_id, first_name, last_name, designation")
          .eq("madrasa_id", madrasaId)
          .order("first_name", { ascending: true })
      : Promise.resolve({ data: [] }),
  ]);

  return projectPublicWebsiteData({
    madrasaId,
    madrasaName,
    config,
    rawClasses: Array.isArray(classesRes?.data) ? classesRes.data : [],
    rawNotices: Array.isArray(noticesRes?.data) ? noticesRes.data : [],
    rawTeachers: Array.isArray(teachersRes?.data) ? teachersRes.data : [],
  });
}
