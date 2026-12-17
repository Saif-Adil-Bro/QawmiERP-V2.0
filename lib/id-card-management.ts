import { isUuid } from "./student-utils";

export type IDCardStatus =
  | "ACTIVE"
  | "EXPIRED"
  | "LOST"
  | "DAMAGED"
  | "BLOCKED"
  | "REVOKED"
  | "REISSUED";

export interface IDCardSnapshot {
  student_name: string;
  student_id_code: string;
  roll_number?: string;
  class_name?: string;
  session_name?: string;
  father_name?: string;
  parent_phone?: string;
  blood_group?: string;
  date_of_birth?: string;
  address?: string;
  photo_url?: string;
}

export interface StudentIDCard {
  id: string;
  madrasa_id: string;
  student_id: string;
  session_id: string;
  card_number: string; // e.g. QM-26-000125
  student_number: string;
  issue_date: string; // YYYY-MM-DD
  expiry_date: string; // YYYY-MM-DD
  status: IDCardStatus;
  photo_url?: string;
  verification_id: string; // unique unguessable token for QR
  template_id: string; // e.g. "classic" | "minimal" | "modern"
  issued_by: string;
  status_reason?: string;
  snapshot: IDCardSnapshot;

  // Verification security tracking
  verification_count?: number;
  last_verified_at?: string;
  verification_logs?: {
    verified_at: string;
    status: string;
    ip_or_device?: string;
  }[];

  created_at: string;
  updated_at: string;
}

export interface IDCardFieldVisibility {
  photo: boolean;
  student_id: boolean;
  class: boolean;
  roll: boolean;
  session: boolean;
  father_name: boolean;
  phone: boolean;
  blood_group: boolean;
  dob: boolean;
  address: boolean;
  qr_code: boolean;
}

export const DEFAULT_FIELD_VISIBILITY: IDCardFieldVisibility = {
  photo: true,
  student_id: true,
  class: true,
  roll: true,
  session: true,
  father_name: false,
  phone: false,
  blood_group: true,
  dob: false,
  address: false,
  qr_code: true,
};

export interface IDCardBuilderConfig {
  template: string;
  themeColor: string;
  madrasaNameSize: string;
  banglaFont?: string;
  cardSide?: "front" | "back" | "both";
  fieldVisibility: IDCardFieldVisibility;
  editableMadrasaInfo?: {
    name?: string;
    name_arabic?: string;
    address?: string;
    phone?: string;
    website?: string;
    logo_url?: string;
    principal_name?: string;
    signature_url?: string;
  };
  signatureTitle?: string;
  qrLabel?: string;
  customExpiryDate?: string;
  customInstructions?: string[];
  termsAndConditions?: string;
  updated_at?: string;
}

export const DEFAULT_BUILDER_CONFIG: IDCardBuilderConfig = {
  template: "classic_islamic",
  themeColor: "emerald",
  madrasaNameSize: "medium",
  banglaFont: "font-solaiman",
  cardSide: "both",
  fieldVisibility: DEFAULT_FIELD_VISIBILITY,
  signatureTitle: "মুহতামিম / অধ্যক্ষ",
  qrLabel: "যাচাই করুন",
  customExpiryDate: "31-08-2027",
  customInstructions: [
    "মাদরাসায় অবস্থানকালীন সময়ে কার্ডটি পরিধান করা বাধ্যতামূলক।",
    "এই কার্ডটি মাদরাসার সম্পত্তি এবং এটি হস্তান্তরযোগ্য নয়।",
    "কার্ড হারিয়ে গেলে কর্তৃপক্ষকে অবিলম্বে অবহিত করতে হবে।",
    "কার্ডটি পাওয়া গেলে নিচের ঠিকানায় ফেরত দিন।",
  ],
  termsAndConditions: "This identity card is issued by the authority. It is non-transferable and must be returned if found.",
};

export interface IDCardTemplateConfig {
  id: string;
  name: string;
  layout: "classic_islamic" | "modern_minimal" | "premium_madrasa" | "modern" | "classic" | "minimal" | "custom";
  theme_color: string;
  field_visibility: IDCardFieldVisibility;
  custom_instructions: string[];
  terms_and_conditions: string;
}

export interface IDCardAuditLog {
  id: string;
  madrasa_id: string;
  action: "CREATED" | "REISSUED" | "MARKED_LOST" | "BLOCKED" | "UNBLOCKED" | "BULK_CREATED";
  user_name: string;
  student_id: string;
  card_number: string;
  details: string;
  created_at: string;
}

export interface MadrasaIDCardMetadata {
  id_cards?: StudentIDCard[];
  id_card_templates?: IDCardTemplateConfig[];
  id_card_builder_config?: IDCardBuilderConfig;
  id_card_audit_logs?: IDCardAuditLog[];
  id_card_counter?: number;
}

export const DEFAULT_IDCARD_TEMPLATES: IDCardTemplateConfig[] = [
  {
    id: "classic_islamic",
    name: "ক্লাসিক ইসলামিক (Classic Islamic)",
    layout: "classic_islamic",
    theme_color: "emerald",
    field_visibility: {
      photo: true,
      student_id: true,
      class: true,
      roll: true,
      session: true,
      father_name: true,
      phone: true,
      blood_group: true,
      dob: true,
      address: true,
      qr_code: true,
    },
    custom_instructions: [
      "মাদরাসায় অবস্থানকালীন সময়ে আইডি কার্ড ঝুলিয়ে রাখা বাধ্যতামূলক।",
      "আইডি কার্ডটি হারিয়ে গেলে বা নষ্ট হলে অবিলম্বে অফিসে জানান।",
      "এই কার্ডটি হস্তান্তরযোগ্য নয় এবং পাওয়া গেলে নিচের ঠিকানায় ফেরত দিন।",
    ],
    terms_and_conditions: "This card remains the property of the madrasa and must be returned if found.",
  },
  {
    id: "modern_minimal",
    name: "মডার্ন মিনিমাল (Modern Minimal)",
    layout: "modern_minimal",
    theme_color: "emerald",
    field_visibility: {
      photo: true,
      student_id: true,
      class: true,
      roll: true,
      session: true,
      father_name: true,
      phone: true,
      blood_group: true,
      dob: false,
      address: false,
      qr_code: true,
    },
    custom_instructions: [
      "মাদরাসার ভেতরে পরিচয়পত্র পরিধান বাধ্যতামূলক।",
      "কার্ডটি অন্য কাউকে হস্তান্তর করা দণ্ডনীয় অপরাধ।",
    ],
    terms_and_conditions: "Official Student Identity Card.",
  },
  {
    id: "premium_madrasa",
    name: "প্রিমিয়াম মাদরাসা (Premium Madrasa)",
    layout: "premium_madrasa",
    theme_color: "emerald",
    field_visibility: {
      photo: true,
      student_id: true,
      class: true,
      roll: true,
      session: true,
      father_name: true,
      phone: true,
      blood_group: true,
      dob: true,
      address: true,
      qr_code: true,
    },
    custom_instructions: [
      "কার্ডটি মাদরাসার সম্পত্তি এবং সর্বাবস্থায় সাথে রাখতে হবে।",
      "কার্ডটি হারিয়ে গেলে অবিলম্বে কর্তৃপক্ষকে অবহিত করুন।",
      "কার্ডটি পাওয়া গেলে দ্রুত নিচের নাম্বারে কল করে অফিসকে অবগত করুন।",
    ],
    terms_and_conditions: "Institutional Student Identity Card - Qawmi Madrasa System.",
  },
];

/**
 * Generate a cryptographically random verification token (128 bits entropy) for QR verification
 */
export function generateVerificationToken(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error("Cryptographic RNG unavailable for verification token generation");
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `v_${hex}`;
}

/**
 * Normalizes any student ID, roll number, or legacy card string into standard 6-digit student ID (e.g. 480001 or 260001)
 */
export function normalizeStudentIdCode(rawInput?: any, fallbackCounter = 1, defaultYearPrefix = "48"): string {
  const cleanPrefix = String(defaultYearPrefix || "48").replace(/\D/g, "").slice(-2) || "48";
  const baseNumber = parseInt(cleanPrefix, 10) * 10000;

  if (rawInput === undefined || rawInput === null || isUuid(rawInput)) {
    const cnt = typeof fallbackCounter === "number" && fallbackCounter > 0 ? fallbackCounter : 1;
    return String(baseNumber + cnt);
  }

  const str = String(rawInput).trim();
  if (!str) {
    const cnt = typeof fallbackCounter === "number" && fallbackCounter > 0 ? fallbackCounter : 1;
    return String(baseNumber + cnt);
  }

  // Strip single or chained prefixes like QM-, CERT-, STU-, ID-, AHM-MUSE-, etc.
  const clean = str.replace(/^(?:[A-Za-z][A-Za-z0-9]*-)+/i, "").trim();

  // If already a valid 6-digit number (e.g. 480001, 260001, etc.)
  if (/^\d{6}$/.test(clean)) {
    return clean;
  }

  // If format is like "26-000111" or "48-000011" or "2026-000011" (year-sequence format)
  const yearSeqMatch = clean.match(/^(?:(\d{2,4})-)?0*(\d+)$/);
  if (yearSeqMatch && yearSeqMatch[2]) {
    const matchedYear = yearSeqMatch[1] ? yearSeqMatch[1].slice(-2) : cleanPrefix;
    const num = parseInt(yearSeqMatch[2], 10);
    if (!isNaN(num)) {
      const yearBase = parseInt(matchedYear, 10) * 10000;
      if (num >= 100000) return String(num);
      if (num > 0) return String(yearBase + (num % 10000));
    }
  }

  // Extract all digits if any
  const digitsOnly = clean.replace(/\D/g, "");
  if (digitsOnly) {
    if (digitsOnly.length === 6) {
      return digitsOnly;
    }
    const num = parseInt(digitsOnly, 10);
    if (!isNaN(num)) {
      if (num >= 100000 && num <= 999999) return String(num);
      if (num > 0) return String(baseNumber + (num % 10000));
    }
  }

  const cnt = typeof fallbackCounter === "number" && fallbackCounter > 0 ? fallbackCounter : 1;
  return String(baseNumber + cnt);
}

/**
 * Generate formatted Card Number (e.g. QM-480001 or QM-260001)
 */
export function formatCardNumber(yearShort: string, counter: number, studentIdCode?: string, madrasaPrefix?: string): string {
  const prefix = (madrasaPrefix || "QM").trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "QM";
  const stdCode = normalizeStudentIdCode(studentIdCode, counter, yearShort);
  return `${prefix}-${stdCode}`;
}
