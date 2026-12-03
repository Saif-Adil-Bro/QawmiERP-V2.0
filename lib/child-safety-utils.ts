/**
 * Child Safety, Authorized Pick-up & Kids Health Profile Data Models
 * Designed specifically for Islamic Kids Institutions, Kindergartens & Noorani Maktabs
 */

export interface AuthorizedPickupPerson {
  id: string;
  name: string;
  relation: string; // "পিতা" | "মাতা" | "মামা" | "চাচা" | "ড্রাইভার" | "গৃহকর্মী" | "অন্যান্য"
  phone: string;
  nidOrId?: string;
  photoUrl?: string;
  isPrimaryEmergency?: boolean;
  notes?: string;
}

export interface KidsHealthProfile {
  bloodGroup?: string;
  foodAllergies: string[]; // e.g. "ডিম (Eggs)", "বাদাম (Peanuts)", "দুধ (Milk)", "চিংড়ি (Shrimp)"
  regularMedications?: string; // e.g. "অ্যাজমা ইনহেলার, অ্যান্টিহিস্টামিন ড্রপ"
  chronicConditions: string[]; // e.g. "শ্বাসকষ্ট / অ্যাজমা", "ধূলাবালির অ্যালার্জি", "ঠান্ডাজনিত সমস্যা"
  emergencyDoctorPhone?: string;
  dietaryRestrictions?: string; // e.g. "অতিরিক্ত মিষ্টি নিষেধ"
  lastUpdated?: string;
}

export interface StudentGatePassRecord {
  id: string;
  studentId: string;
  studentName: string;
  studentRoll?: string;
  className: string;
  date: string; // YYYY-MM-DD
  passCode: string; // e.g. "GP-7429"
  pickupPersonName: string;
  pickupPersonRelation: string;
  pickupPersonPhone: string;
  pickupPersonPhoto?: string;
  status: "WAITING" | "PICKED_UP" | "CANCELLED";
  pickedUpAt?: string;
  verifiedByTeacher?: string;
  notes?: string;
}

export const COMMON_FOOD_ALLERGIES = [
  "ডিম (Eggs)",
  "চিনাবাদাম ও বাদাম (Peanuts/Nuts)",
  "দুধ ও ডেইরি (Milk / Dairy)",
  "চিংড়ি ও সামুদ্রিক খাবার (Shrimp)",
  "গ্লুটেন বা আটা (Gluten)",
  "সয়া বা সয়াবিন (Soy)",
  "নির্দিষ্ট কৃত্রিম রং বা ফ্লেভার",
];

export const COMMON_CHILD_CONDITIONS = [
  "শ্বাসকষ্ট / অ্যাজমা (Asthma)",
  "ধূলাবালি বা ঋতুজনিত অ্যালার্জি (Dust Allergy)",
  "ফেব্রাইল সিজার / জ্বরে খিঁচুনি (Febrile Seizure)",
  "চর্ম অ্যালার্জি বা র‍্যাশ (Skin Rash / Eczema)",
  "ঠান্ডা লাগার দ্রুত প্রবণতা",
];

export type VisitorStatus = "IN" | "OUT";

export interface VisitorEntry {
  id: string;
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  name: string;
  phone: string;
  purpose: string; // উদ্দেশ্য
  meetWith: string; // কার সাথে দেখা
  studentId?: string;
  entryTime: string; // ISO
  exitTime: string | null; // ISO | null
  status: VisitorStatus;
  notes?: string;
  recordedBy: string; // acting user id string
}

export const VISITOR_RETENTION_LIMIT = 1000;

export const VISITOR_SUGGESTED_PURPOSES = [
  "অভিভাবক সাক্ষাৎ",
  "ভর্তি সংক্রান্ত",
  "দাতা / কাফিল",
  "ম্যানেজমেন্ট মিটিং",
  "সরবরাহকারী / কাজ",
  "অন্যান্য",
] as const;

/**
 * Prepends a new visitor entry and trims oldest entries beyond `limit`
 * (default 1000) to keep madrasa metadata bounded.
 */
export function appendVisitorWithRetention(
  existing: VisitorEntry[],
  entry: VisitorEntry,
  limit: number = VISITOR_RETENTION_LIMIT,
): VisitorEntry[] {
  const combined = [entry, ...(Array.isArray(existing) ? existing : [])];
  if (combined.length <= limit) return combined;
  return combined.slice(0, limit);
}

/**
 * Filters visitor entries by Dhaka date (YYYY-MM-DD) and optional text query
 * over name, phone, purpose, and meetWith. Always returns newest first.
 */
export function filterVisitorEntries(
  entries: VisitorEntry[],
  options: { date?: string; query?: string },
): VisitorEntry[] {
  const date = options.date ? String(options.date).trim() : "";
  const q = options.query ? String(options.query).trim().toLowerCase() : "";

  return (Array.isArray(entries) ? entries : [])
    .filter((v) => {
      if (date && v.date !== date) return false;
      if (!q) return true;
      return (
        String(v.name || "").toLowerCase().includes(q) ||
        String(v.phone || "").toLowerCase().includes(q) ||
        String(v.purpose || "").toLowerCase().includes(q) ||
        String(v.meetWith || "").toLowerCase().includes(q)
      );
    })
    .sort((a, b) => String(b.entryTime || "").localeCompare(String(a.entryTime || "")));
}

/**
 * Marks a visitor entry as OUT idempotently.
 * Checking out an already-OUT entry is a clean no-op preserving its original exitTime.
 */
export function markVisitorCheckedOut(
  entries: VisitorEntry[],
  entryId: string,
  exitIso: string,
): {
  found: boolean;
  alreadyOut: boolean;
  entry: VisitorEntry | null;
  updatedEntries: VisitorEntry[];
} {
  const list = Array.isArray(entries) ? [...entries] : [];
  const idx = list.findIndex((e) => e.id === entryId);
  if (idx === -1) {
    return { found: false, alreadyOut: false, entry: null, updatedEntries: list };
  }
  const target = list[idx];
  if (target.status === "OUT") {
    return { found: true, alreadyOut: true, entry: target, updatedEntries: list };
  }
  const updated: VisitorEntry = {
    ...target,
    status: "OUT",
    exitTime: exitIso,
  };
  list[idx] = updated;
  return { found: true, alreadyOut: false, entry: updated, updatedEntries: list };
}

export function computeGateSummary(
  visitorsToday: VisitorEntry[],
  gatePassesToday: StudentGatePassRecord[],
): {
  totalVisitorsToday: number;
  currentlyInside: number;
  todayGatePasses: number;
} {
  const vList = Array.isArray(visitorsToday) ? visitorsToday : [];
  const gList = Array.isArray(gatePassesToday) ? gatePassesToday : [];
  return {
    totalVisitorsToday: vList.length,
    currentlyInside: vList.filter((v) => v.status === "IN").length,
    todayGatePasses: gList.length,
  };
}

/**
 * Finds an active (WAITING) gate pass matching the same student, Dhaka date,
 * and pickup person phone. Ignores PICKED_UP / CANCELLED passes and other
 * students, dates, or phones.
 */
export function findActiveGatePass(
  passes: StudentGatePassRecord[],
  criteria: { studentId: string; date: string; pickupPhone: string },
): StudentGatePassRecord | undefined {
  const targetStudentId = String(criteria.studentId || "").trim();
  const targetDate = String(criteria.date || "").trim();
  const targetPhone = String(criteria.pickupPhone || "").trim();
  if (!targetStudentId || !targetDate) return undefined;

  return (Array.isArray(passes) ? passes : []).find(
    (p) =>
      p.status === "WAITING" &&
      String(p.studentId || "").trim() === targetStudentId &&
      String(p.date || "").trim() === targetDate &&
      String(p.pickupPersonPhone || "").trim() === targetPhone,
  );
}

const BANGLA_DIGITS_MAP: Record<string, string> = {
  "০": "0",
  "১": "1",
  "২": "2",
  "৩": "3",
  "৪": "4",
  "৫": "5",
  "৬": "6",
  "৭": "7",
  "৮": "8",
  "৯": "9",
};

/**
 * Normalizes a gate pass code entered at the gate (e.g. "GP-9288", "gp-9288",
 * "9288", "৯২৮৮", "GP9288") to the canonical stored format "GP-9288".
 */
export function normalizeGatePassCodeInput(raw: string): string {
  const ascii = String(raw || "")
    .replace(/[০-৯]/g, (d) => BANGLA_DIGITS_MAP[d] ?? d)
    .trim()
    .toUpperCase();
  if (!ascii) return "";
  if (/^\d+$/.test(ascii)) return `GP-${ascii}`;
  if (/^GP\d+$/.test(ascii)) return `GP-${ascii.slice(2)}`;
  return ascii;
}

