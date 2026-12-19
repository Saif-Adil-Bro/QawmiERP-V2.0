import { createAdminClient } from "@/lib/supabase/server";
import { getMadrasaMetadata } from "@/lib/sessions";
import {
  parseStudentIdentifier,
  formatStudentIdWithPrefix,
  extractMadrasaPrefix,
} from "@/lib/madrasa-prefix";
import { getAllMadrasasWithPrefixes } from "@/lib/madrasa-prefix-server";

/**
 * Converts Bengali digits (০-৯) to English ASCII digits (0-9).
 */
export function banglaToEnglishDigits(str: string | number | null | undefined): string {
  if (str === null || str === undefined) return "";
  const bnToEn: Record<string, string> = {
    "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4",
    "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9",
  };
  return String(str).replace(/[০-৯]/g, (d) => bnToEn[d] || d);
}

/**
 * Resolves the numeric 6-digit portion of student ID (e.g., 480001).
 * Uses deterministic sequence index (480001..489999) to avoid cross-class roll collisions.
 */
export function resolveCanonicalStudentNumericCode(student: any, fallbackIndex = 1): string {
  if (!student) return `480${String(fallbackIndex).padStart(3, "0")}`;

  // 1. Explicit numeric student_id or admission_no or registration_no
  const explicit = student.student_id || student.admission_no || student.custom_id || student.registration_no;
  if (explicit && typeof explicit === "string" && !explicit.includes("-") && explicit.length < 15) {
    const cleanExplicit = banglaToEnglishDigits(explicit).replace(/\D/g, "");
    if (cleanExplicit.length >= 5 && cleanExplicit.startsWith("48")) {
      return cleanExplicit;
    }
  }

  // 2. Deterministic 6-digit sequence: 480001 to 489999
  const idx = typeof fallbackIndex === "number" && fallbackIndex > 0 ? fallbackIndex : 1;
  return `480${String(idx).padStart(3, "0")}`;
}

/**
 * Resolves a full canonical student ID with Madrasa Prefix (e.g., AHM480001 or AHH480001).
 */
export function resolveCanonicalStudentCode(
  student: any,
  fallbackIndex = 1,
  madrasaPrefix?: string
): string {
  const numCode = resolveCanonicalStudentNumericCode(student, fallbackIndex);
  const prefix = (madrasaPrefix || (student?.madrasas ? extractMadrasaPrefix(student.madrasas) : "") || "QM")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "") || "QM";
  return `${prefix}${numCode}`;
}

export interface ResolvedStudentTarget {
  student: any;
  canonicalStudentId: string; // e.g. "AHM480001"
  numericStudentId: string;   // e.g. "480001"
  portalEmail: string;        // e.g. "student_ahm480001@qawmi.app"
  legacyPortalEmail: string;  // e.g. "student_480001@qawmi.app"
  candidateEmails?: string[]; // all possible auth emails including muse-480004@qawmi.app
  madrasaId: string;
  madrasaPrefix: string;
  madrasaName: string;
}

export interface FindStudentByIdentifierOptions {
  subdomainMadrasaId?: string | null;
  isTenantSubdomain?: boolean;
  requireUniqueMatch?: boolean;
}

export function extractStudentPortalEmailCode(identifier: string): string | null {
  const enStr = banglaToEnglishDigits((identifier || "").trim());
  const portalEmailMatch =
    enStr.match(/^student_([0-9a-zA-Z_-]+)@qawmi\.app$/i) ||
    enStr.match(/^([a-zA-Z]{2,6}[-_]?48\d{3,6})@qawmi\.app$/i) ||
    enStr.match(/^(48\d{3,6})@qawmi\.app$/i);
  return portalEmailMatch ? portalEmailMatch[1] : null;
}

export function isStudentPortalEmailFormat(identifier: string): boolean {
  return Boolean(extractStudentPortalEmailCode(identifier));
}

/**
 * Searches for a student by allowed identifiers with strict multi-tenant prefix support:
 * - Prefixed student ID (e.g., "MM-480001", "AHM480001", "MUSE-480004", "MM-৪৮০০০১")
 * - Portal email (e.g., "student_mm480001@qawmi.app", "muse-480004@qawmi.app")
 * - Parent phone number (e.g., "01600989555", "01711-220011", "+8801600989555") — ONLY if uniquely matching 1 student
 *
 * Bare roll numbers and prefixless short numbers (<=6 digits, non-phone) are strictly rejected.
 * When `options.subdomainMadrasaId` is provided (tenant subdomain login or portal verified-email lookup),
 * lookup is strictly scoped to that madrasa with NO cross-tenant fallback,
 * and explicit prefixes owned by another madrasa (or unknown prefixes) are rejected immediately.
 */
export async function findStudentByIdentifier(
  identifier: string,
  options?: FindStudentByIdentifierOptions
): Promise<ResolvedStudentTarget | null> {
  if (!identifier) return null;

  const scopedMadrasaId = options?.subdomainMadrasaId
    ? String(options.subdomainMadrasaId).trim()
    : null;
  if (options?.isTenantSubdomain && !scopedMadrasaId) {
    return null;
  }

  const raw = String(identifier).trim();
  const enStr = banglaToEnglishDigits(raw);
  if (!enStr) return null;

  const requireUniqueMatch = options?.requireUniqueMatch !== false;

  // 1. Portal email check (reject arbitrary non-portal @ emails immediately)
  const isEmailInput = enStr.includes("@");
  const targetCodeFromEmail = isEmailInput ? extractStudentPortalEmailCode(enStr) : null;
  if (isEmailInput && !targetCodeFromEmail) {
    return null;
  }

  // 2. Parent phone check (10-15 digits with optional leading + / spaces / hyphens; no letters)
  const digitsOnly = enStr.replace(/\D/g, "");
  const isParentPhone =
    !isEmailInput &&
    /^\+?[\d\s\-()]+$/.test(enStr) &&
    digitsOnly.length >= 10 &&
    digitsOnly.length <= 15;

  // 3. Parse identifier; non-email, non-phone inputs MUST carry a valid prefix and >= 4 digit student code
  const parsed = parseStudentIdentifier(
    targetCodeFromEmail || (isParentPhone ? digitsOnly : enStr)
  );

  let kind: "portal_email" | "prefixed_id" | "parent_phone";
  if (targetCodeFromEmail) {
    kind = "portal_email";
  } else if (isParentPhone) {
    kind = "parent_phone";
  } else if (parsed.prefix && /^\d{4,}$/.test(parsed.numericCode)) {
    kind = "prefixed_id";
  } else {
    // Reject bare roll numbers, bare short numbers (<=6 digits), and malformed inputs
    return null;
  }

  const explicitPrefix = kind === "parent_phone" ? null : parsed.prefix;
  const adminClient = await createAdminClient();

  // Load all madrasas with their prefixes
  const madrasasWithPrefixes = await getAllMadrasasWithPrefixes();
  const madrasaMap = new Map<string, { id: string; name: string; prefix: string }>();
  const prefixToMadrasaMap = new Map<string, { id: string; name: string; prefix: string }>();

  madrasasWithPrefixes.forEach((m) => {
    madrasaMap.set(m.id, m);
    if (m.prefix) {
      prefixToMadrasaMap.set(m.prefix.toUpperCase(), m);
    }
  });

  // Determine tenant scope:
  // - Subdomain / caller scope locks strictly to `scopedMadrasaId`.
  // - Any explicit prefix MUST resolve to an existing madrasa (and match `scopedMadrasaId` when scoped).
  let targetMadrasaId: string | null = null;
  let targetMadrasaInfo: { id: string; name: string; prefix: string } | null = null;

  if (scopedMadrasaId) {
    if (explicitPrefix) {
      const prefixOwner = prefixToMadrasaMap.get(explicitPrefix);
      if (!prefixOwner || prefixOwner.id !== scopedMadrasaId) {
        return null;
      }
      targetMadrasaInfo = prefixOwner;
    } else {
      targetMadrasaInfo = madrasaMap.get(scopedMadrasaId) || null;
    }
    targetMadrasaId = scopedMadrasaId;
  } else if (explicitPrefix) {
    const prefixOwner = prefixToMadrasaMap.get(explicitPrefix);
    if (!prefixOwner) {
      return null;
    }
    targetMadrasaInfo = prefixOwner;
    targetMadrasaId = prefixOwner.id;
  } else if (kind === "portal_email") {
    // Prefixless legacy portal email on unscoped host (e.g. student_480001@qawmi.app):
    // Only allow when uniquely attributed to a single madrasa via public.users or single-tenant DB.
    const cleanEmail = enStr.toLowerCase();
    try {
      const { data: emailUsers } = await adminClient
        .from("users")
        .select("id, email, madrasa_id, student_id")
        .eq("email", cleanEmail);
      const uniqueMadrasas = Array.from(
        new Set((emailUsers || []).map((u: any) => u?.madrasa_id).filter(Boolean).map(String))
      );
      if (uniqueMadrasas.length === 1) {
        targetMadrasaId = uniqueMadrasas[0];
        targetMadrasaInfo = madrasaMap.get(targetMadrasaId) || null;
      } else if (uniqueMadrasas.length > 1) {
        return null;
      }
    } catch {
      // fall through to tenant count check
    }
    if (!targetMadrasaId) {
      if (madrasaMap.size > 1) {
        return null;
      }
      if (madrasaMap.size === 1) {
        const only = Array.from(madrasaMap.values())[0];
        targetMadrasaId = only.id;
        targetMadrasaInfo = only;
      }
    }
  }

  // Query students deterministically sorted; NEVER fall back across tenants when targetMadrasaId is resolved.
  let studentQuery = adminClient
    .from("students")
    .select("*, classes(id, name)")
    .order("created_at", { ascending: true });

  if (targetMadrasaId) {
    studentQuery = studentQuery.eq("madrasa_id", targetMadrasaId);
  }

  const { data: matchedStudents, error } = await studentQuery;

  if (error || !matchedStudents || matchedStudents.length === 0) {
    return null;
  }

  const result = searchStudentsList(
    matchedStudents,
    parsed,
    raw,
    enStr,
    targetCodeFromEmail,
    madrasaMap,
    kind,
    requireUniqueMatch,
  );
  if (!result) return null;

  // Build comprehensive candidate emails list & check public.users for linked accounts
  const pLower = (explicitPrefix || result.madrasaPrefix || "qm").toLowerCase();
  const mPrefixLower = (result.madrasaPrefix || "qm").toLowerCase();
  const num = result.numericStudentId;

  const emailSet = new Set<string>();
  if (enStr.includes("@")) {
    emailSet.add(enStr.toLowerCase());
  } else if (kind === "prefixed_id") {
    const cleanInput = enStr.toLowerCase().replace(/[^a-z0-9._-]/g, "");
    if (cleanInput) {
      emailSet.add(`${cleanInput}@qawmi.app`);
      emailSet.add(`student_${cleanInput}@qawmi.app`);
    }
  }
  emailSet.add(`${pLower}-${num}@qawmi.app`);
  emailSet.add(`${pLower}${num}@qawmi.app`);
  emailSet.add(`student_${pLower}${num}@qawmi.app`);
  emailSet.add(`student_${pLower}-${num}@qawmi.app`);
  emailSet.add(`${mPrefixLower}-${num}@qawmi.app`);
  emailSet.add(`${mPrefixLower}${num}@qawmi.app`);
  emailSet.add(result.portalEmail.toLowerCase());
  emailSet.add(result.legacyPortalEmail.toLowerCase());

  try {
    const candidateArr = Array.from(emailSet);
    const { data: userRows } = await adminClient
      .from("users")
      .select("id, email, student_id, role, madrasa_id")
      .eq("madrasa_id", result.madrasaId)
      .or(`student_id.eq.${result.student.id},email.in.(${candidateArr.join(",")})`);

    if (userRows && userRows.length > 0) {
      // Put actual existing DB user emails at the front of candidateEmails
      const dbEmails = userRows
        .map((u: any) => String(u.email || "").toLowerCase())
        .filter(Boolean);
      const merged = new Set<string>();
      if (enStr.includes("@")) merged.add(enStr.toLowerCase());
      dbEmails.forEach((e) => merged.add(e));
      candidateArr.forEach((e) => merged.add(e));
      result.candidateEmails = Array.from(merged);
    } else {
      result.candidateEmails = candidateArr;
    }
  } catch {
    result.candidateEmails = Array.from(emailSet);
  }

  return result;
}

/**
 * Helper to match student in a candidate list (no bare roll or plain sequence matching)
 */
function searchStudentsList(
  matchedStudents: any[],
  parsed: { prefix: string | null; numericCode: string; originalInput: string },
  raw: string,
  enStr: string,
  targetCodeFromEmail: string | null,
  madrasaMap: Map<string, { id: string; name: string; prefix: string }>,
  kind: "portal_email" | "prefixed_id" | "parent_phone",
  requireUniqueMatch = true,
): ResolvedStudentTarget | null {
  const normDigits = (val: any) => banglaToEnglishDigits(val).replace(/\D/g, "");

  let found: any = null;
  let foundIndex = 1;

  if (kind === "parent_phone") {
    // Match by Parent Phone number — strictly require exactly 1 match across candidate scope
    const cleanPhone = enStr.replace(/\D/g, "").slice(-10);
    if (cleanPhone.length !== 10) return null;

    const matches: Array<{ s: any; idx: number }> = [];
    matchedStudents.forEach((s, idx) => {
      const rawPhone = normDigits(s.parent_phone || s.phone || "");
      if (rawPhone.length >= 10 && rawPhone.slice(-10) === cleanPhone) {
        matches.push({ s, idx });
      }
    });
    if (matches.length !== 1) {
      return null;
    }
    found = matches[0].s;
    foundIndex = matches[0].idx + 1;
  } else {
    // Check 0: Explicit student_id column match (e.g. "MUSE-480004")
    if (parsed.numericCode && parsed.numericCode.length >= 4) {
      const matches: Array<{ s: any; idx: number }> = [];
      matchedStudents.forEach((s, idx) => {
        const explicitCode = normDigits(s.student_id || s.admission_no || s.registration_no || "");
        if (explicitCode && explicitCode === parsed.numericCode) {
          matches.push({ s, idx });
        }
      });
      if (matches.length === 1 || (!requireUniqueMatch && matches.length > 0)) {
        found = matches[0].s;
        foundIndex = matches[0].idx + 1;
      } else if (matches.length > 1) {
        return null;
      }
    }

    // Check 1: Direct match by sequential 6-digit code (e.g., 480001 -> index 1)
    if (!found && parsed.numericCode && parsed.numericCode.startsWith("48") && parsed.numericCode.length >= 5) {
      const seqNum = parseInt(parsed.numericCode.slice(2), 10);
      if (!isNaN(seqNum) && seqNum >= 1 && seqNum <= matchedStudents.length) {
        found = matchedStudents[seqNum - 1];
        foundIndex = seqNum;
      }
    }

    // Check 2b: Match by target code in portal email (e.g., "student_ahm480005@qawmi.app" or "muse-480004@qawmi.app")
    if (!found && kind === "portal_email" && targetCodeFromEmail) {
      const cleanEmailCode = targetCodeFromEmail.toLowerCase().replace(/[^a-z0-9]/g, "");
      const matches: Array<{ s: any; idx: number }> = [];
      matchedStudents.forEach((s, idx) => {
        const num = `480${String(idx + 1).padStart(3, "0")}`;
        const pre = ((s.madrasa_id && madrasaMap.get(s.madrasa_id)?.prefix) || "qm").toLowerCase();
        if (
          cleanEmailCode === `${pre}${num}` ||
          (!parsed.prefix && cleanEmailCode === num)
        ) {
          matches.push({ s, idx });
        }
      });
      if (matches.length === 1 || (!requireUniqueMatch && matches.length > 0)) {
        found = matches[0].s;
        foundIndex = matches[0].idx + 1;
      } else if (matches.length > 1) {
        return null;
      }
    }
  }

  if (!found) return null;

  const madrasaInfo =
    (found.madrasa_id && madrasaMap.get(found.madrasa_id)) || {
      id: found.madrasa_id || "",
      name: "মাদরাসা",
      prefix: parsed.prefix || "QM",
    };

  const canonicalStudentId = resolveCanonicalStudentCode(found, foundIndex, madrasaInfo.prefix);
  const numCode = resolveCanonicalStudentNumericCode(found, foundIndex);
  const canonicalEmail = `student_${canonicalStudentId.toLowerCase()}@qawmi.app`;
  const legacyEmail = `student_${numCode}@qawmi.app`.toLowerCase();

  return {
    student: found,
    canonicalStudentId,
    numericStudentId: numCode,
    portalEmail: canonicalEmail,
    legacyPortalEmail: legacyEmail,
    madrasaId: found.madrasa_id || madrasaInfo.id || "",
    madrasaPrefix: madrasaInfo.prefix,
    madrasaName: madrasaInfo.name,
  };
}

/**
 * Ensures a Supabase Auth user and users record exists for the given student.
 * Note: public.users schema only has: id, madrasa_id, role, full_name, phone, email, created_at.
 * Default password is "123456".
 */
export async function ensureStudentGuardianAuthUser(
  student: any,
  canonicalStudentId: string,
  defaultPassword = "123456",
  explicitMadrasaId?: string
): Promise<{ authUserId: string; email: string; canonicalEmail: string; isNew: boolean }> {
  const adminClient = await createAdminClient();
  const cleanIdNoHyphen = canonicalStudentId.replace(/[^A-Za-z0-9]/g, "");
  const canonicalEmail = `student_${cleanIdNoHyphen.toLowerCase()}@qawmi.app`;
  const altHyphenEmail = `student_${canonicalStudentId.toLowerCase()}@qawmi.app`;
  
  const studentFullName = `${student.first_name || ""} ${student.last_name || ""}`.trim();
  const guardianFullName = studentFullName ? `${studentFullName} (অভিভাবক)` : `শিক্ষার্থী ${cleanIdNoHyphen} (অভিভাবক)`;
  const madrasaId = student.madrasa_id || explicitMadrasaId || "";

  // 1. Check if public.users already has an account with this canonical or hyphenated email
  const { data: existingUserRow } = await adminClient
    .from("users")
    .select("id, email, full_name, role, madrasa_id, student_id")
    .or(`email.eq.${canonicalEmail},email.eq.${altHyphenEmail}`)
    .maybeSingle();

  // If existing record found in public.users: sync & update
  if (existingUserRow?.id) {
    if (existingUserRow.madrasa_id!==madrasaId || existingUserRow.student_id && existingUserRow.student_id!==student.id || !['parent','guardian','student'].includes(existingUserRow.role)) throw new Error('লগইন আইডিটি অন্য অ্যাকাউন্টের।');
    const {error} = await adminClient.from('users').update({student_id:student.id}).eq('id',existingUserRow.id).eq('madrasa_id',madrasaId);
    if (error) throw error;
    return {
      authUserId: existingUserRow.id,
      email: existingUserRow.email,
      canonicalEmail,
      isNew: false,
    };
  }

  // 2. Otherwise, create or find Supabase Auth User
  let authUserId = "";
  try {
    const { data: newAuthData, error: createAuthError } = await adminClient.auth.admin.createUser({
      email: canonicalEmail,
      password: defaultPassword,
      email_confirm: true,
      user_metadata: {
        role: "parent",
        full_name: guardianFullName,
        phone: student.parent_phone || "",
        student_id: student.id,
        student_id_code: cleanIdNoHyphen,
        student_name: studentFullName,
        roll_number: student.roll_number || "",
        class_name: student.class_name || student.classes?.name || "",
        madrasa_id: madrasaId,
        is_default_password: true,
        default_password_hint: "123456",
      },
    });

    if (createAuthError) {
      // A colliding auth-only identity requires an explicit administrator link, not a password reset.
      throw createAuthError;
    } else if (newAuthData?.user) {
      authUserId = newAuthData.user.id;
    }
  } catch (err: any) {
    console.error("Auth user create/update failed for student", student.id, err);
  }

  if (authUserId) {
    // 3. Upsert into public.users table (ONLY valid columns)
    const { error: upsertError } = await adminClient.from("users").upsert({
      id: authUserId,
      madrasa_id: madrasaId || null,
      student_id: student.id,
      full_name: guardianFullName,
      email: canonicalEmail,
      phone: student.parent_phone || null,
      role: "parent",
    });

    if (upsertError) {
      throw upsertError;
    }

    return {
      authUserId,
      email: canonicalEmail,
      canonicalEmail,
      isNew: true,
    };
  }

  throw new Error(`শিক্ষার্থী ${studentFullName} এর জন্য লগইন তৈরি করা যায়নি`);
}

export type SyncStudentLoginsResult =
  | {
      success: true;
      total: number;
      created: number;
      existing: number;
      students: Array<{ id: string; name: string; studentId: string; email: string; isNew: boolean }>;
    }
  | {
      success: false;
      error: string;
    };

/**
 * Bulk syncs all students' default guardian logins in the madrasa.
 * Ensures every single student (1 to 34) has a unique student ID (e.g. AHM480001 to AHM480034)
 * and active parent account in both Supabase Auth and public.users table.
 */
export async function syncAllStudentsDefaultLogins(madrasaId?: string): Promise<SyncStudentLoginsResult> {
  const adminClient = await createAdminClient();

  // Load madrasa prefixes
  const madrasasWithPrefixes = await getAllMadrasasWithPrefixes();
  const madrasaPrefixMap = new Map<string, string>();
  madrasasWithPrefixes.forEach((m) => {
    madrasaPrefixMap.set(m.id, m.prefix);
  });

  let query = adminClient
    .from("students")
    .select("*, classes(id, name)")
    .order("created_at", { ascending: true });

  if (madrasaId) {
    query = query.eq("madrasa_id", madrasaId);
  }

  const { data: students, error } = await query;
  if (error || !students) {
    return { success: false, error: error?.message || "শিক্ষার্থী ডাটা পাওয়া যায়নি।" };
  }

  let createdCount = 0;
  let existingCount = 0;
  const results: Array<{ id: string; name: string; studentId: string; email: string; isNew: boolean }> = [];

  for (let idx = 0; idx < students.length; idx++) {
    const s = students[idx];
    const prefix = (
      (s.madrasa_id && madrasaPrefixMap.get(s.madrasa_id)) ||
      (madrasaId && madrasaPrefixMap.get(madrasaId)) ||
      "QM"
    )
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "") || "QM";

    // Deterministic 1-to-N sequential code: AHM480001 to AHM480034
    const seqNum = idx + 1;
    const numCode = `480${String(seqNum).padStart(3, "0")}`;
    const code = `${prefix}${numCode}`;

    try {
      const res = await ensureStudentGuardianAuthUser(s, code, "123456", madrasaId || s.madrasa_id);
      if (res.isNew) createdCount++;
      else existingCount++;

      results.push({
        id: s.id,
        name: `${s.first_name} ${s.last_name || ""}`.trim(),
        studentId: code,
        email: res.email,
        isNew: res.isNew,
      });
    } catch (e: any) {
      console.warn(`Sync failed for student ${s.id} (${code}):`, e);
    }
  }

  return {
    success: true,
    total: results.length,
    created: createdCount,
    existing: existingCount,
    students: results,
  };
}
