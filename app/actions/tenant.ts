"use server";

import {webIdentity,hasRole} from '@/lib/portal/identity';
import {studentRoles,teacherRoles} from '@/lib/portal/rules';
import {getMadrasaInfo,toPublicMadrasaInfo} from '@/lib/getMadrasaInfo';
import { writeGuard } from "@/lib/action-authorization";
import { createAdminClient, createClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "./students";
import { revalidatePath } from "next/cache";
import {
  generateSuggestedPrefix,
  findUniquePrefix,
  resolveShowStudentIdPrefix,
} from "@/lib/madrasa-prefix";
import {
  getAllMadrasasWithPrefixes,
  invalidateMadrasaPrefixDirectoryCache,
} from "@/lib/madrasa-prefix-server";
import { invalidateMadrasaMetadataCache } from "@/lib/sessions";
import { logAuditEvent } from "@/lib/audit-log";

import { submitMadrasaSignupApplication } from "@/lib/signup-applications-server";
import { suggestWebsiteSlug } from "@/lib/public-website";
import { REGISTRATION_PENDING_NOTICE_BN } from "@/lib/platform-admin";
import { validateWebhookUrl } from "@/lib/webhooks/signer";

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/svg+xml",
]);
const MAX_UPLOAD_IMAGE_BYTES = 5 * 1024 * 1024;
const VALID_WEEKEND_DAYS = new Set([
  "Saturday",
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
]);
const VALID_ID_YEAR_FORMATS = new Set(["hijri", "gregorian", "auto"]);

function isSafeExternalHttpUrl(rawUrl: string): boolean {
  return validateWebhookUrl(rawUrl, { allowHttpInDev: false }).valid;
}

export async function registerMadrasa(formData: FormData) {
  const madrasaName = (formData.get("madrasaName") as string) || "";
  const contactEmail = (formData.get("contactEmail") as string) || "";
  const contactPhone = (formData.get("contactPhone") as string) || "";
  const address = (formData.get("address") as string) || "";
  const adminName = (formData.get("adminName") as string) || "";
  const adminEmail = (formData.get("adminEmail") as string) || "";
  const rawPrefix = (formData.get("prefix") as string)?.trim().toUpperCase() || "";
  const proposedSlug =
    ((formData.get("proposedSlug") as string) || "").trim() ||
    suggestWebsiteSlug(madrasaName);

  const res = await submitMadrasaSignupApplication({
    madrasaName,
    proposedSlug,
    prefix: rawPrefix,
    contactEmail,
    contactPhone,
    address,
    adminName,
    adminEmail,
  });

  if (!res.ok) {
    return { error: res.error || "আবেদন জমা দেওয়া যায়নি।" };
  }

  return {
    success: true,
    pending: true,
    message: res.message || REGISTRATION_PENDING_NOTICE_BN,
    prefix: rawPrefix,
  };
}

/**
 * Privacy-safe re-check used ONLY when a public registration submit hits a
 * network/proxy timeout. Checks whether a `super_admin` user for `adminEmail`
 * was created within the last 10 minutes and returns the corresponding notice
 * so the applicant never sees a false failure for a registration that landed.
 */
export async function checkRecentRegistrationOutcomeAction(adminEmail: string): Promise<{
  landed: boolean;
  pending?: boolean;
  message?: string;
}> {
  const cleanEmail = String(adminEmail || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    return { landed: false };
  }
  try {
    const supabase = await createAdminClient();
    const { data: userRow } = await supabase
      .from("users")
      .select("id, madrasa_id, role, created_at")
      .ilike("email", cleanEmail)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!userRow?.madrasa_id || userRow.role !== "super_admin") {
      return { landed: false };
    }

    const createdMs = userRow.created_at ? new Date(userRow.created_at).getTime() : 0;
    const TEN_MINUTES_MS = 10 * 60 * 1000;
    if (!createdMs || Date.now() - createdMs > TEN_MINUTES_MS) {
      return { landed: false };
    }

    const { checkMadrasaPlatformAccess } = await import("@/lib/platform-admin-server");
    const access = await checkMadrasaPlatformAccess(userRow.madrasa_id, supabase);
    if (access.status === "pending") {
      return {
        landed: true,
        pending: true,
        message: REGISTRATION_PENDING_NOTICE_BN,
      };
    }
    if (access.status === "active") {
      return {
        landed: true,
        pending: false,
        message: "মাদরাসা সফলভাবে রেজিস্টার হয়েছে! আপনি এখন লগইন করতে পারবেন।",
      };
    }
    return { landed: false };
  } catch {
    return { landed: false };
  }
}


export async function getMadrasaDetails() {
  const i=await webIdentity(); if (!i) return null;
  const adminClient=i.db, madrasaId=i.tenant;
  if(!hasRole(i,['admin','super_admin','muhtamim']) || hasRole(i,[...studentRoles,...teacherRoles])) {
    const header=toPublicMadrasaInfo(await getMadrasaInfo(madrasaId));
    return {...header,contact_phone:header.phone,contact_email:header.email};
  }
  const { data, error } = await adminClient
    .from("madrasas")
    .select("*")
    .eq("id", madrasaId)
    .single();
    
  if (error || !data) return null;

  let meta: Record<string, any> = {};
  if (data.metadata && typeof data.metadata === "object") {
    meta = { ...(data.metadata as Record<string, any>) };
  }
  if (data.registration_no) {
    try {
      if (data.registration_no.startsWith("{")) {
        meta = { ...meta, ...JSON.parse(data.registration_no) };
      } else {
        meta = { ...meta, reg_no: data.registration_no };
      }
    } catch {
      // keep existing meta
    }
  }

  const prefix = meta.prefix || meta.short_code || generateSuggestedPrefix(data.name || "");
  const showStudentIdPrefix = resolveShowStudentIdPrefix({ ...data, metadata: meta });

  // Even a settings administrator only needs display fields here. The whole
  // metadata/security documents may contain ledger entries or gateway secrets.
  return {
    id:data.id, name:data.name, address:data.address, contact_email:data.contact_email,
    phone:data.phone || data.contact_phone, contact_phone:data.phone || data.contact_phone,
    prefix,
    short_code: prefix,
    show_student_id_prefix: showStudentIdPrefix,
    registration_no: meta.reg_no || (typeof data.registration_no === "string" && !data.registration_no.startsWith("{") ? data.registration_no : ""),
    reg_no: meta.reg_no || "",
    established_year: meta.established_year || "",
    principal_name: meta.principal_name || meta.muhtamim_name || meta.mohtamim_name || "",
    principal_signature_url: meta.signature_url || "",
    signature_url: meta.signature_url || "",
    eiin_code: meta.eiin_code || "",
    slogan: meta.slogan || "",
    website: meta.website || "",
    logo_url: meta.logo_url || "",
    weekend_days: data.weekend_days || meta.weekend_days || ["Friday"],
    id_year_format: meta.id_year_format || "hijri",
    default_monthly_fee:
      meta.default_monthly_fee !== undefined && meta.default_monthly_fee !== null
        ? Number(meta.default_monthly_fee)
        : 1000,
    default_khoraki_fee:
      meta.default_khoraki_fee !== undefined && meta.default_khoraki_fee !== null
        ? Number(meta.default_khoraki_fee)
        : 2000,
    boarding_default_fund_id: meta.boarding_default_fund_id || "fund-general",
    boarding_default_fund_name:
      meta.boarding_default_fund_name || "সাধারণ ফান্ড (General Fund)",
  };
}

export async function getMadrasaProfileWithLogo() {
  const madrasa = await getMadrasaDetails();
  if (!madrasa) return null;

  return {
    madrasa: {
      id: madrasa.id,
      name: madrasa.name,
      address: madrasa.address,
      phone: madrasa.contact_phone || madrasa.phone,
      email: madrasa.contact_email,
      registration_no: madrasa.registration_no || madrasa.reg_no,
      established_year: madrasa.established_year,
      principal_name: madrasa.principal_name,
      principal_signature_url: madrasa.principal_signature_url || "",
      eiin_code: madrasa.eiin_code,
      slogan: madrasa.slogan,
      website: madrasa.website,
    },
    logoUrl: madrasa.logo_url || "",
    signatureUrl: madrasa.principal_signature_url || "",
  };
}

export async function updateMadrasaDetails(formData: FormData) {
  const __authz = await writeGuard("settings");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const adminClient = await createAdminClient();
    let madrasaId: string | null = __authz.madrasaId || null;
    let authUser: { id?: string; email?: string | null } | null = __authz.userId
      ? { id: __authz.userId, email: __authz.actorEmail || null }
      : null;

    if (!madrasaId) {
      try {
        const supabase = await createClient();
        const user = await getAuthUser(supabase);
        if (user) {
          authUser = user;
          madrasaId = await getAuthMadrasaId(supabase, user);
        }
      } catch {
        // Auth check failed
      }
    }

    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি" };

    const name = (formData.get("name") as string)?.trim() || "";
    const prefixRaw = (formData.get("prefix") as string)?.trim().toUpperCase() || "";
    const address = (formData.get("address") as string)?.trim() || "";
    const phone = (formData.get("phone") as string)?.trim() || "";
    const email = (formData.get("email") as string)?.trim() || "";
    const establishedYear = (formData.get("establishedYear") as string)?.trim() || "";
    const principalName = (formData.get("principalName") as string)?.trim() || "";
    const registrationNo = (formData.get("registrationNo") as string)?.trim() || "";
    const eiinCode = (formData.get("eiinCode") as string)?.trim() || "";
    const slogan = (formData.get("slogan") as string)?.trim() || "";
    const website = (formData.get("website") as string)?.trim() || "";
    const rawIdYearFormat = (formData.get("idYearFormat") as string)?.trim().toLowerCase() || "hijri";
    const idYearFormat = VALID_ID_YEAR_FORMATS.has(rawIdYearFormat) ? rawIdYearFormat : "hijri";
    const weekendDaysRaw = formData.get("weekendDays") as string;
    let weekendDays: string[] = ["Friday"];
    if (weekendDaysRaw) {
      try {
        const parsed = JSON.parse(weekendDaysRaw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const validDays = parsed
            .map((d) => String(d || "").trim())
            .filter((d) => VALID_WEEKEND_DAYS.has(d));
          if (validDays.length > 0) {
            weekendDays = Array.from(new Set(validDays));
          }
        }
      } catch {
        // Fallback
      }
    }

    const logoFile = formData.get("logo") as File | null;
    const logoUrl = (formData.get("logoUrl") as string)?.trim() || "";
    const signatureFile = formData.get("signature") as File | null;
    const signatureUrl = (formData.get("signatureUrl") as string)?.trim() || "";

    if (!name) {
      return { error: "মাদরাসার নাম অবশ্যই দিতে হবে" };
    }
    if (name.length > 200) {
      return { error: "মাদরাসার নাম সর্বোচ্চ ২০০ অক্ষরের মধ্যে হতে হবে।" };
    }
    if (address.length > 500 || principalName.length > 150 || slogan.length > 250 || website.length > 250) {
      return { error: "প্রতিষ্ঠানের বিবরণের কোনো ফিল্ড নির্ধারিত দৈর্ঘ্যসীমা অতিক্রম করেছে।" };
    }
    if (phone.length > 30 || registrationNo.length > 80 || eiinCode.length > 40 || establishedYear.length > 20) {
      return { error: "যোগাযোগ বা নিবন্ধন তথ্যের দৈর্ঘ্য সঠিক নয়।" };
    }
    if (email && (email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      return { error: "ইমেইল ঠিকানা সঠিক নয়।" };
    }
    if (/^(javascript|vbscript|data):/i.test(website)) {
      return { error: "ওয়েবসাইট লিংক নিরাপদ নয়।" };
    }
    if (/^(javascript|vbscript):/i.test(logoUrl) || /^(javascript|vbscript):/i.test(signatureUrl)) {
      return { error: "ছবির লিংক নিরাপদ নয়।" };
    }
    if (logoFile && logoFile.size > 0) {
      if (logoFile.size > MAX_UPLOAD_IMAGE_BYTES) {
        return { error: "লোগো ছবির আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।" };
      }
      if (logoFile.type && !ALLOWED_IMAGE_MIME_TYPES.has(logoFile.type.toLowerCase())) {
        return { error: "লোগো হিসেবে কেবল PNG, JPG, WEBP বা SVG ছবি আপলোড করা যাবে।" };
      }
    }
    if (signatureFile && signatureFile.size > 0) {
      if (signatureFile.size > MAX_UPLOAD_IMAGE_BYTES) {
        return { error: "স্বাক্ষর ছবির আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।" };
      }
      if (signatureFile.type && !ALLOWED_IMAGE_MIME_TYPES.has(signatureFile.type.toLowerCase())) {
        return { error: "স্বাক্ষর হিসেবে কেবল PNG, JPG, WEBP বা SVG ছবি আপলোড করা যাবে।" };
      }
    }

    // Ensure buckets exist safely
    try {
      await adminClient.storage.createBucket("logos", {
        public: true,
        fileSizeLimit: 5242880,
        allowedMimeTypes: ["image/png", "image/jpeg", "image/jpg", "image/svg+xml", "image/webp"]
      });
    } catch {
      // Bucket already exists
    }
    try {
      await adminClient.storage.createBucket("signatures", {
        public: true,
        fileSizeLimit: 5242880,
        allowedMimeTypes: ["image/png", "image/jpeg", "image/jpg", "image/svg+xml", "image/webp"]
      });
    } catch {
      // Bucket already exists
    }

    let finalLogoUrl = logoUrl;
    let finalSignatureUrl = signatureUrl;

    const freeimageApiKey = process.env.FREEIMAGE_API_KEY?.trim() || "";

    // 1. Handle Logo Upload if File provided
    if (logoFile && logoFile.size > 0) {
      const filePath = `madrasa_logo_${madrasaId}.png`;
      const arrayBuffer = await logoFile.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const base64 = buffer.toString("base64");

      let cloudUrl: string | null = null;
      if (freeimageApiKey) {
        try {
          const iiliFormData = new FormData();
          iiliFormData.append("key", freeimageApiKey);
          iiliFormData.append("action", "upload");
          iiliFormData.append("source", base64);
          iiliFormData.append("format", "json");

          const iiliRes = await fetch("https://freeimage.host/api/1/upload", {
            method: "POST",
            headers: { "User-Agent": "Mozilla/5.0" },
            body: iiliFormData,
            redirect: "error",
            signal: AbortSignal.timeout(4000),
          });
          if (iiliRes.ok) {
            const data = await iiliRes.json();
            if (data?.image?.url || data?.image?.display_url) {
              cloudUrl = data.image.url || data.image.display_url;
            }
          }
        } catch {
          // Fall through to Supabase Storage
        }
      }

      // Persist to Supabase Storage
      let storageUploadOk = false;
      try {
        const { error: uploadErr } = await adminClient.storage
          .from("logos")
          .upload(filePath, buffer, {
            contentType: logoFile.type || "image/png",
            upsert: true,
          });
        storageUploadOk = !uploadErr;
      } catch {
        // Ignore storage error if cloudUrl is present
      }

      const { data: pubLogo } = adminClient.storage.from("logos").getPublicUrl(filePath);
      finalLogoUrl = cloudUrl || (storageUploadOk ? pubLogo.publicUrl : "") || finalLogoUrl;
    } else if (logoUrl && logoUrl.startsWith("http")) {
      let fetchUrl = logoUrl;
      if (fetchUrl.includes("drive.google.com")) {
        const fileDMatch = fetchUrl.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
        const idMatch = fetchUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/);
        const dMatch = fetchUrl.match(/\/d\/([a-zA-Z0-9_-]+)/);
        const fileId = (fileDMatch && fileDMatch[1]) || (idMatch && idMatch[1]) || (dMatch && dMatch[1]);
        if (fileId) {
          fetchUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
          finalLogoUrl = fetchUrl;
        }
      }

      if (isSafeExternalHttpUrl(fetchUrl)) {
        try {
          const fetchRes = await fetch(fetchUrl, {
            redirect: "error",
            signal: AbortSignal.timeout(3000),
          });
          if (fetchRes.ok) {
            const contentType = (fetchRes.headers.get("content-type") || "image/png").split(";")[0].trim().toLowerCase();
            if (ALLOWED_IMAGE_MIME_TYPES.has(contentType)) {
              const arrayBuffer = await fetchRes.arrayBuffer();
              if (arrayBuffer.byteLength <= MAX_UPLOAD_IMAGE_BYTES) {
                const buffer = Buffer.from(arrayBuffer);
                const filePath = `madrasa_logo_${madrasaId}.png`;
                await adminClient.storage.from("logos").upload(filePath, buffer, {
                  contentType,
                  upsert: true,
                });
              }
            }
          }
        } catch {
          // Fall back to direct external URL
        }
      }
    }

    // 2. Handle Signature Upload if File provided
    if (signatureFile && signatureFile.size > 0) {
      const filePath = `madrasa_signature_${madrasaId}.png`;
      const arrayBuffer = await signatureFile.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const base64 = buffer.toString("base64");

      let cloudSigUrl: string | null = null;
      if (freeimageApiKey) {
        try {
          const iiliFormData = new FormData();
          iiliFormData.append("key", freeimageApiKey);
          iiliFormData.append("action", "upload");
          iiliFormData.append("source", base64);
          iiliFormData.append("format", "json");

          const iiliRes = await fetch("https://freeimage.host/api/1/upload", {
            method: "POST",
            headers: { "User-Agent": "Mozilla/5.0" },
            body: iiliFormData,
            redirect: "error",
            signal: AbortSignal.timeout(4000),
          });
          if (iiliRes.ok) {
            const data = await iiliRes.json();
            if (data?.image?.url || data?.image?.display_url) {
              cloudSigUrl = data.image.url || data.image.display_url;
            }
          }
        } catch {
          // Fall through to Supabase Storage
        }
      }

      let sigUploadOk = false;
      try {
        const { error: sigErr } = await adminClient.storage
          .from("signatures")
          .upload(filePath, buffer, {
            contentType: signatureFile.type || "image/png",
            upsert: true,
          });
        sigUploadOk = !sigErr;
      } catch {
        // ignore storage error if cloud link available
      }

      const { data: pubSig } = adminClient.storage.from("signatures").getPublicUrl(filePath);
      finalSignatureUrl = cloudSigUrl || (sigUploadOk ? pubSig.publicUrl : "") || finalSignatureUrl;
    } else if (signatureUrl && signatureUrl.startsWith("http")) {
      let fetchUrl = signatureUrl;
      if (fetchUrl.includes("drive.google.com")) {
        const fileDMatch = fetchUrl.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
        const idMatch = fetchUrl.match(/[?&]id=([a-zA-Z0-9_-]+)/);
        const dMatch = fetchUrl.match(/\/d\/([a-zA-Z0-9_-]+)/);
        const fileId = (fileDMatch && fileDMatch[1]) || (idMatch && idMatch[1]) || (dMatch && dMatch[1]);
        if (fileId) {
          fetchUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
          finalSignatureUrl = fetchUrl;
        }
      }

      if (isSafeExternalHttpUrl(fetchUrl)) {
        try {
          const fetchRes = await fetch(fetchUrl, {
            redirect: "error",
            signal: AbortSignal.timeout(3000),
          });
          if (fetchRes.ok) {
            const contentType = (fetchRes.headers.get("content-type") || "image/png").split(";")[0].trim().toLowerCase();
            if (ALLOWED_IMAGE_MIME_TYPES.has(contentType)) {
              const arrayBuffer = await fetchRes.arrayBuffer();
              if (arrayBuffer.byteLength <= MAX_UPLOAD_IMAGE_BYTES) {
                const buffer = Buffer.from(arrayBuffer);
                const filePath = `madrasa_signature_${madrasaId}.png`;
                await adminClient.storage.from("signatures").upload(filePath, buffer, {
                  contentType,
                  upsert: true,
                });
              }
            }
          }
        } catch {
          // Fall back to direct external URL
        }
      }
    }

    // 3. Serialize metadata to registration_no
    let existingMeta: Record<string, any> = {};
    const { data: existingRow } = await adminClient
      .from("madrasas")
      .select("name, contact_phone, contact_email, registration_no")
      .eq("id", madrasaId)
      .single();

    if (existingRow?.registration_no && existingRow.registration_no.startsWith("{")) {
      try {
        existingMeta = JSON.parse(existingRow.registration_no);
      } catch {
        // Corrupt/legacy value — proceed with empty base rather than crash
      }
    }

    // Validate and clean prefix
    let cleanPrefix = prefixRaw.replace(/[^A-Z0-9]/g, "").slice(0, 4);
    if (!cleanPrefix) {
      cleanPrefix = existingMeta.prefix || existingMeta.short_code || generateSuggestedPrefix(name);
    }

    // Check if prefix is already in use by another madrasa
    const allMadrasas = await getAllMadrasasWithPrefixes();
    const duplicate = allMadrasas.find(
      (m) => m.id !== madrasaId && m.prefix.toUpperCase() === cleanPrefix.toUpperCase()
    );

    if (duplicate) {
      return {
        error: `এই প্রিফিক্স কোডটি (${cleanPrefix}) ইতোমধ্যে অন্য একটি মাদরাসায় ব্যবহৃত হয়েছে। অনুগ্রহ করে অন্য প্রিফিক্স বেছে নিন বা স্বয়ংক্রিয় সাজেস্ট বাটনে ক্লিক করুন।`,
      };
    }

    const rawDefaultMonthly = formData.get("defaultMonthlyFee");
    const parsedDefaultMonthly =
      rawDefaultMonthly !== null && String(rawDefaultMonthly).trim() !== "" && !isNaN(Number(rawDefaultMonthly))
        ? Math.max(0, Number(rawDefaultMonthly))
        : existingMeta.default_monthly_fee ?? 1000;
    const rawDefaultKhoraki = formData.get("defaultKhorakiFee");
    const parsedDefaultKhoraki =
      rawDefaultKhoraki !== null && String(rawDefaultKhoraki).trim() !== "" && !isNaN(Number(rawDefaultKhoraki))
        ? Math.max(0, Number(rawDefaultKhoraki))
        : existingMeta.default_khoraki_fee ?? 2000;
    const boardingDefaultFundId =
      String(formData.get("boardingDefaultFundId") || "").trim() ||
      existingMeta.boarding_default_fund_id ||
      "fund-general";
    const boardingDefaultFundName =
      String(formData.get("boardingDefaultFundName") || "").trim() ||
      existingMeta.boarding_default_fund_name ||
      "সাধারণ ফান্ড (General Fund)";
    const rawShowStudentIdPrefix = formData.get("showStudentIdPrefix");
    const showStudentIdPrefix =
      rawShowStudentIdPrefix !== null
        ? String(rawShowStudentIdPrefix).trim().toLowerCase() !== "false" &&
          String(rawShowStudentIdPrefix).trim() !== "0"
        : resolveShowStudentIdPrefix(existingMeta);

    const metadataPayload = {
      ...existingMeta,
      prefix: cleanPrefix,
      short_code: cleanPrefix,
      show_student_id_prefix: showStudentIdPrefix,
      reg_no: registrationNo,
      established_year: establishedYear,
      principal_name: principalName,
      signature_url: finalSignatureUrl,
      eiin_code: eiinCode,
      slogan: slogan,
      website: website,
      logo_url: finalLogoUrl,
      weekend_days: weekendDays,
      id_year_format: idYearFormat,
      default_monthly_fee: parsedDefaultMonthly,
      default_khoraki_fee: parsedDefaultKhoraki,
      boarding_default_fund_id: boardingDefaultFundId,
      boarding_default_fund_name: boardingDefaultFundName,
    };

    // 4. Update madrasas table
    const updatePayload: Record<string, any> = {
      name,
      address,
      contact_phone: phone,
      weekend_days: weekendDays,
      registration_no: JSON.stringify(metadataPayload),
      // Keep the logo_url column in sync with meta.logo_url: mobile
      // surfaces resolve column -> meta -> website config, and a stale
      // column would otherwise shadow a logo changed here (or resurrect
      // a cleared one). Empty string clears both stores together.
      logo_url: finalLogoUrl || null,
    };
    if (email) {
      updatePayload.contact_email = email;
    }

    // Perform update with adminClient to bypass RLS and guarantee persistence
    let { data: updatedRows, error: updateErr } = await adminClient
      .from("madrasas")
      .update(updatePayload)
      .eq("id", madrasaId)
      .select();
    if (
      updateErr &&
      /column|schema cache|does not exist/i.test(String(updateErr.message || ""))
    ) {
      // Older schema without the logo_url column: metadata remains the
      // logo store and the resolver reads it from there.
      const { logo_url: _droppedLogoUrl, ...withoutLogoColumn } = updatePayload;
      ({ data: updatedRows, error: updateErr } = await adminClient
        .from("madrasas")
        .update(withoutLogoColumn)
        .eq("id", madrasaId)
        .select());
    }

    // Sync default monthly fee & boarding default fund to fee_types (B05 / B19)
    try {
      await Promise.all([
        adminClient
          .from("fee_types")
          .update({ default_amount: parsedDefaultMonthly })
          .eq("madrasa_id", madrasaId)
          .or("id.eq.ft_monthly,code.eq.MONTHLY"),
        adminClient
          .from("fee_types")
          .update({
            default_amount: parsedDefaultKhoraki,
            fund_id: boardingDefaultFundId,
            fund_name: boardingDefaultFundName,
          })
          .eq("madrasa_id", madrasaId)
          .or("id.eq.ft_hostel,category.eq.BOARDING"),
      ]);
    } catch {
      // non-fatal sync if fee_types rows don't exist yet
    }

    if (updateErr) {
      return { error: "ডেটাবেজে তথ্য সেভ করা সম্ভব হয়নি: " + updateErr.message };
    }

    if (!updatedRows || updatedRows.length === 0) {
      return { error: "মাদরাসা আইডি ডাটাবেজে পাওয়া যায়নি। অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।" };
    }

    invalidateMadrasaPrefixDirectoryCache(madrasaId);
    invalidateMadrasaMetadataCache(madrasaId);

    await logAuditEvent({
      madrasaId,
      actorId: authUser?.id || null,
      actorEmail: authUser?.email || null,
      actorRole: __authz.actorRole || null,
      module: "settings",
      action: "MADRASA_SETTINGS_UPDATED",
      entityType: "madrasa",
      entityId: madrasaId,
      entityLabel: name,
      summary: `মাদ্রাসার প্রাতিষ্ঠানিক সেটিংস আপডেট করা হয়েছে (${name})`,
      oldValue: {
        name: existingRow?.name || null,
        prefix: existingMeta.prefix || existingMeta.short_code || null,
        phone: existingRow?.contact_phone || null,
        email: existingRow?.contact_email || null,
        default_monthly_fee: existingMeta.default_monthly_fee ?? null,
      },
      newValue: { name, prefix: cleanPrefix, phone, email, default_monthly_fee: parsedDefaultMonthly },
    });
    
    // Clear cache to show the updated settings immediately across all routes
    revalidatePath("/", "layout");
    revalidatePath("/dashboard", "layout");
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/academic/certificates");
    revalidatePath("/dashboard/academic/id-cards");
    revalidatePath("/dashboard/academic/routine");
    
    return { 
      success: true, 
      message: "মাদরাসার তথ্য, মুহতামিমের বিবরণ ও স্বাক্ষর সফলভাবে সংরক্ষিত হয়েছে।",
      prefix: cleanPrefix,
    };
  } catch (error: any) {
    return { error: error?.message || "একটি অজানা সমস্যা হয়েছে" };
  }
}

/**
 * Server action to calculate a suggested unique 3-letter prefix for a madrasa name.
 */
export async function getSuggestedMadrasaPrefixAction(
  madrasaName: string,
  currentMadrasaId?: string
): Promise<{ prefix: string }> {
  const allMadrasas = await getAllMadrasasWithPrefixes();
  const otherPrefixes = allMadrasas
    .filter((m) => !currentMadrasaId || m.id !== currentMadrasaId)
    .map((m) => m.prefix.toUpperCase());

  const prefix = generateSuggestedPrefix(madrasaName, otherPrefixes);
  return { prefix };
}

/**
 * Server action to check if a prefix is available or taken.
 */
export async function checkPrefixAvailabilityAction(
  prefix: string,
  currentMadrasaId?: string
): Promise<{ available: boolean; message?: string; suggested?: string }> {
  const cleanPrefix = (prefix || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
  if (!cleanPrefix || cleanPrefix.length < 2) {
    return { available: false, message: "প্রিফিক্স ন্যূনতম ২ বা ৩ অক্ষরের হতে হবে।" };
  }

  const allMadrasas = await getAllMadrasasWithPrefixes();
  const duplicate = allMadrasas.find(
    (m) => (!currentMadrasaId || m.id !== currentMadrasaId) && m.prefix.toUpperCase() === cleanPrefix
  );

  if (duplicate) {
    const existingPrefixes = allMadrasas.map((m) => m.prefix.toUpperCase());
    const suggested = findUniquePrefix(cleanPrefix, existingPrefixes);
    return {
      available: false,
      message: `এই প্রিফিক্সটি (${cleanPrefix}) ইতোমধ্যে ব্যবহৃত হয়েছে।`,
      suggested,
    };
  }

  return { available: true, message: `প্রিফিক্স "${cleanPrefix}" ব্যবহারযোগ্য!` };
}

