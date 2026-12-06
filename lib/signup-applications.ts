/**
 * Pure domain types, validation, duplicate detection, and Bengali notices
 * for the signup.qawmierp.shop pending application queue (FOLLOWUP85 Part A).
 */

import {
  normalizeWebsiteSlug,
  validateWebsiteSlug,
} from "@/lib/public-website";

export type SignupApplicationStatus = "pending" | "approved" | "rejected";

export const SIGNUP_APPLICATION_SUBMITTED_BN =
  "আবেদন জমা হয়েছে — অনুমোদনের পর জানানো হবে।";

export const SIGNUP_APPLICATION_DUPLICATE_BN =
  "এই ইমেইল ও মাদরাসার নামে ইতিমধ্যেই একটি আবেদন জমা দেওয়া হয়েছে। অনুগ্রহ করে অনুমোদনের জন্য অপেক্ষা করুন।";

export const SIGNUP_APPLICATION_SCHEMA_MISSING_BN =
  "আবেদন তালিকা এখনো প্রস্তুত হয়নি। প্রথমে Supabase SQL Editor-এ supabase_followup85_signup_applications_migration.sql রান করুন।";

export const SIGNUP_APPLICATION_STATUS_LABEL_BN: Record<
  SignupApplicationStatus,
  string
> = {
  pending: "অপেক্ষমাণ",
  approved: "অনুমোদিত",
  rejected: "প্রত্যাখ্যাত",
};

/** Duplicate submission guard window (10 minutes) for recently submitted identical requests. */
export const SIGNUP_DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

export interface SignupApplicationInput {
  madrasaName: string;
  proposedSlug: string;
  prefix?: string;
  contactEmail: string;
  contactPhone?: string;
  address?: string;
  adminName: string;
  adminEmail: string;
}

export interface NormalizedSignupApplicationInput {
  madrasaName: string;
  proposedSlug: string;
  prefix: string;
  contactEmail: string;
  contactPhone: string;
  address: string;
  adminName: string;
  adminEmail: string;
}

export interface SignupApplicationRecord {
  id: string;
  madrasa_name: string;
  proposed_slug: string;
  prefix: string;
  contact_email: string;
  contact_phone: string;
  address: string;
  admin_name: string;
  admin_email: string;
  status: SignupApplicationStatus;
  rejection_reason: string | null;
  approved_madrasa_id: string | null;
  approved_slug: string | null;
  reviewed_by: string | null;
  reviewed_by_email: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  slug_available?: boolean;
  slug_conflict_reason?: string | null;
}

function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

/**
 * Validates and normalizes a public signup application payload.
 * Never accepts or stores a password.
 */
export function validateSignupApplicationInput(
  input: SignupApplicationInput
):
  | { ok: true; data: NormalizedSignupApplicationInput }
  | { ok: false; error: string } {
  const madrasaName = String(input.madrasaName || "").trim().slice(0, 160);
  const contactEmail = String(input.contactEmail || "").trim().toLowerCase().slice(0, 160);
  const contactPhone = String(input.contactPhone || "").trim().slice(0, 32);
  const address = String(input.address || "").trim().slice(0, 300);
  const adminName = String(input.adminName || "").trim().slice(0, 120);
  const adminEmail = String(input.adminEmail || "").trim().toLowerCase().slice(0, 160);
  const prefix = String(input.prefix || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4);

  if (!madrasaName || madrasaName.length < 2) {
    return { ok: false, error: "অনুগ্রহ করে মাদরাসার পূর্ণ নাম লিখুন।" };
  }
  if (!contactEmail || !isPlausibleEmail(contactEmail)) {
    return { ok: false, error: "অনুগ্রহ করে সঠিক মাদরাসা ইমেইল ঠিকানা দিন।" };
  }
  if (!adminName || adminName.length < 2) {
    return { ok: false, error: "অনুগ্রহ করে যোগাযোগকারী / অ্যাডমিনের নাম লিখুন।" };
  }
  if (!adminEmail || !isPlausibleEmail(adminEmail)) {
    return { ok: false, error: "অনুগ্রহ করে সঠিক অ্যাডমিন ইমেইল ঠিকানা দিন।" };
  }
  if (prefix && prefix.length < 2) {
    return { ok: false, error: "মাদরাসা প্রিফিক্স কোড কমপক্ষে ২ অক্ষরের হতে হবে।" };
  }

  const rawSlug = String(input.proposedSlug || "").trim();
  if (!rawSlug) {
    return { ok: false, error: "অনুগ্রহ করে আপনার মাদরাসার জন্য একটি ওয়েবসাইট স্লাগ নির্বাচন করুন।" };
  }
  const slugCheck = validateWebsiteSlug(rawSlug);
  if (!slugCheck.valid) {
    return {
      ok: false,
      error: slugCheck.error || "ওয়েবসাইট স্লাগটি সঠিক নয়।",
    };
  }

  return {
    ok: true,
    data: {
      madrasaName,
      proposedSlug: normalizeWebsiteSlug(slugCheck.normalized),
      prefix,
      contactEmail,
      contactPhone,
      address,
      adminName,
      adminEmail,
    },
  };
}

/**
 * Checks whether an existing application row should block a duplicate submission:
 * - Same `admin_email` + same `madrasa_name` already in `pending` status, OR
 * - Same `admin_email` + same `madrasa_name` submitted within `windowMs` (default 10 min).
 */
export function isDuplicateSignupApplication(
  existingRows: Array<{
    admin_email?: string | null;
    madrasa_name?: string | null;
    status?: string | null;
    created_at?: string | null;
  }>,
  candidate: { adminEmail: string; madrasaName: string },
  nowMs: number = Date.now(),
  windowMs: number = SIGNUP_DUPLICATE_WINDOW_MS
): boolean {
  const emailNorm = candidate.adminEmail.trim().toLowerCase();
  const nameNorm = candidate.madrasaName.trim().toLowerCase();

  for (const row of existingRows) {
    const rowEmail = String(row?.admin_email || "").trim().toLowerCase();
    const rowName = String(row?.madrasa_name || "").trim().toLowerCase();
    if (rowEmail !== emailNorm || rowName !== nameNorm) continue;

    const status = String(row?.status || "").trim().toLowerCase();
    if (status === "pending") return true;

    const createdMs = row?.created_at ? new Date(row.created_at).getTime() : 0;
    if (createdMs && nowMs - createdMs <= windowMs) {
      return true;
    }
  }

  return false;
}

export function isSignupApplicationsTableMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string; details?: string; hint?: string };
  const code = String(err.code || "");
  const text = `${err.message || ""} ${err.details || ""} ${err.hint || ""}`.toLowerCase();
  if (code === "42P01" || code === "PGRST205") return true;
  return (
    text.includes("madrasa_signup_applications") &&
    (text.includes("does not exist") ||
      text.includes("schema cache") ||
      text.includes("could not find"))
  );
}
