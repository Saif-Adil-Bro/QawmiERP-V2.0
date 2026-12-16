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

/**
 * Strictly whitelisted gate-pass view for the guardian/student portal.
 * Contains NO internal IDs, NO pickup phone, NO verifier info, and NO other student's data.
 */
export interface PortalGatePassView {
  passCode: string;
  pickupPersonName: string;
  pickupPersonRelation: string;
  status: "WAITING" | "PICKED_UP" | "CANCELLED";
  pickedUpAt?: string;
  date: string;
  studentName: string;
  className: string;
}

/**
 * Projects today's gate pass for a single portal student (strictly isolated by studentId + date).
 * Prefers an active WAITING pass; falls back to the latest PICKED_UP pass for that day.
 * Returns null when no non-cancelled pass exists for this student on `date`.
 */
export function projectPortalGatePassForStudent(
  passes: StudentGatePassRecord[],
  studentId: string,
  date: string,
): PortalGatePassView | null {
  const sid = String(studentId || "").trim();
  const targetDate = String(date || "").trim();
  if (!sid || !targetDate) return null;

  const matching = (Array.isArray(passes) ? passes : []).filter(
    (p) =>
      String(p.studentId || "").trim() === sid &&
      String(p.date || "").trim() === targetDate &&
      p.status !== "CANCELLED",
  );
  if (matching.length === 0) return null;

  const chosen =
    matching.find((p) => p.status === "WAITING") || matching[0];

  const projected: PortalGatePassView = {
    passCode: String(chosen.passCode || ""),
    pickupPersonName: String(chosen.pickupPersonName || ""),
    pickupPersonRelation: String(chosen.pickupPersonRelation || ""),
    status: chosen.status,
    date: String(chosen.date || targetDate),
    studentName: String(chosen.studentName || ""),
    className: String(chosen.className || ""),
  };
  if (chosen.pickedUpAt) {
    projected.pickedUpAt = String(chosen.pickedUpAt);
  }
  return projected;
}

export const GATEPASS_PICKED_UP_EVENT = "gatepass.picked_up" as const;

export interface GatePassPickupNotificationPayload {
  event: typeof GATEPASS_PICKED_UP_EVENT;
  madrasaId: string;
  recipientStudentId: string;
  recipientPhone: string | null;
  subject: string;
  body: string;
  variables: {
    StudentName: string;
    ClassName: string;
    Time: string;
    PickupName: string;
    Relation: string;
    PassCode: string;
    Date: string;
  };
}

/**
 * Builds the guardian notification payload dispatched via the orchestrator when
 * a gate pass flips to PICKED_UP. Always addresses the student's guardian phone
 * (never the pickup person's phone).
 */
export function buildGatePassPickedUpNotificationPayload(input: {
  madrasaId: string;
  pass: StudentGatePassRecord;
  guardianPhone?: string | null;
  pickedUpAtDhaka: string;
}): GatePassPickupNotificationPayload {
  const studentName = String(input.pass.studentName || "শিক্ষার্থী").trim() || "শিক্ষার্থী";
  const className = String(input.pass.className || "সাধারণ জামাত").trim() || "সাধারণ জামাত";
  const pickupName = String(input.pass.pickupPersonName || "অভিভাবক").trim() || "অভিভাবক";
  const relation = String(input.pass.pickupPersonRelation || "অনুমোদিত ব্যক্তি").trim() || "অনুমোদিত ব্যক্তি";
  const time = String(input.pickedUpAtDhaka || "").trim();
  const cleanGuardianPhone =
    typeof input.guardianPhone === "string" && input.guardianPhone.trim()
      ? input.guardianPhone.trim()
      : null;

  return {
    event: GATEPASS_PICKED_UP_EVENT,
    madrasaId: String(input.madrasaId || ""),
    recipientStudentId: String(input.pass.studentId || ""),
    recipientPhone: cleanGuardianPhone,
    subject: "শিক্ষার্থী প্রস্থান বিজ্ঞপ্তি (গেট পাস)",
    body: `আসসালামু আলাইকুম, আপনার সন্তান ${studentName} (${className})-কে আজ ${time}-এ ${pickupName} (${relation}) মাদ্রাসা থেকে নিয়ে গেছেন।`,
    variables: {
      StudentName: studentName,
      ClassName: className,
      Time: time,
      PickupName: pickupName,
      Relation: relation,
      PassCode: String(input.pass.passCode || ""),
      Date: String(input.pass.date || ""),
    },
  };
}

export const GATE_PASS_RETENTION_DAYS = 30;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function subtractDaysFromIsoDate(isoDate: string, days: number): string | null {
  const m = ISO_DATE_RE.exec(String(isoDate || "").trim());
  if (!m) return null;
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - days * 86_400_000;
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

/**
 * Drops gate pass records whose date is strictly more than `maxAgeDays` (default 30)
 * days before `todayDhaka` (YYYY-MM-DD), keeping recent and boundary-day records.
 */
export function pruneExpiredGatePasses(
  passes: StudentGatePassRecord[],
  todayDhaka: string,
  maxAgeDays: number = GATE_PASS_RETENTION_DAYS,
): StudentGatePassRecord[] {
  const list = Array.isArray(passes) ? passes : [];
  const cutoffDate = subtractDaysFromIsoDate(todayDhaka, maxAgeDays);
  if (!cutoffDate) return list;

  return list.filter((p) => {
    const d = String(p?.date || "").trim();
    if (!ISO_DATE_RE.test(d)) return false;
    return d >= cutoffDate;
  });
}

export type GatePassCheckoutResolution =
  | { status: "matched"; index: number; pass: StudentGatePassRecord }
  | { status: "ambiguous"; error: string }
  | { status: "expired"; error: string }
  | { status: "already_used"; error: string }
  | { status: "not_found"; error: string };

/**
 * Resolves a gate pass code for checkout strictly against TODAY's (Asia/Dhaka)
 * WAITING passes:
 * - 1 match among today's WAITING passes -> matched
 * - >1 matches among today's WAITING passes -> ambiguous (refuse, check nobody out)
 * - 0 matches among today's WAITING passes:
 *   - today's PICKED_UP pass exists -> already_used
 *   - previous day's WAITING pass exists -> expired
 *   - any PICKED_UP pass exists -> already_used
 *   - otherwise -> not_found
 */
export function resolveGatePassForCheckout(
  passes: StudentGatePassRecord[],
  passCode: string,
  todayDhaka: string,
): GatePassCheckoutResolution {
  const list = Array.isArray(passes) ? passes : [];
  const normalizedCode = String(passCode || "").trim().toUpperCase();
  const today = String(todayDhaka || "").trim();

  if (!normalizedCode) {
    return { status: "not_found", error: "কোনো বৈধ গেট পাস পাওয়া যায়নি।" };
  }

  const codeMatches: Array<{ index: number; pass: StudentGatePassRecord }> = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (String(p?.passCode || "").trim().toUpperCase() === normalizedCode) {
      codeMatches.push({ index: i, pass: p });
    }
  }

  if (codeMatches.length === 0) {
    return { status: "not_found", error: "কোনো বৈধ গেট পাস পাওয়া যায়নি।" };
  }

  const todayWaiting = codeMatches.filter(
    (m) => String(m.pass.date || "").trim() === today && m.pass.status === "WAITING",
  );

  if (todayWaiting.length === 1) {
    return {
      status: "matched",
      index: todayWaiting[0].index,
      pass: todayWaiting[0].pass,
    };
  }

  if (todayWaiting.length > 1) {
    return {
      status: "ambiguous",
      error:
        "এই কোডটি আজকের একাধিক শিক্ষার্থীর গেট পাসের সাথে মিলে গেছে। অনুগ্রহ করে আজকের তালিকা থেকে সঠিক শিক্ষার্থী নির্বাচন করুন।",
    };
  }

  const todayPickedUp = codeMatches.find(
    (m) => String(m.pass.date || "").trim() === today && m.pass.status === "PICKED_UP",
  );
  if (todayPickedUp) {
    return {
      status: "already_used",
      error: `এই পাসটি ইতোমধ্যে ব্যবহার করা হয়েছে (${todayPickedUp.pass.pickedUpAt}-এ)।`,
    };
  }

  const pastWaiting = codeMatches.find(
    (m) => String(m.pass.date || "").trim() !== today && m.pass.status === "WAITING",
  );
  if (pastWaiting) {
    return {
      status: "expired",
      error: "এই গেট পাসটি আজকের নয় — এর মেয়াদ শেষ হয়ে গেছে।",
    };
  }

  const anyPickedUp = codeMatches.find((m) => m.pass.status === "PICKED_UP");
  if (anyPickedUp) {
    return {
      status: "already_used",
      error: `এই পাসটি ইতোমধ্যে ব্যবহার করা হয়েছে (${anyPickedUp.pass.pickedUpAt}-এ)।`,
    };
  }

  return { status: "not_found", error: "কোনো বৈধ গেট পাস পাওয়া যায়নি।" };
}

function normalizePickupPhoneDigits(phone?: string | null): string {
  const digits = String(phone || "")
    .replace(/[০-৯]/g, (d) => BANGLA_DIGITS_MAP[d] ?? d)
    .replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/**
 * Checks whether a requested pickup person matches an entry in the student's
 * stored `authorized_pickups` list (by normalized phone or exact name + relation).
 */
export function isAuthorizedPickupPerson(
  authorizedList: AuthorizedPickupPerson[],
  candidate: { name?: string; relation?: string; phone?: string },
): boolean {
  if (!Array.isArray(authorizedList) || authorizedList.length === 0) return false;
  const candPhone = normalizePickupPhoneDigits(candidate.phone);
  const candName = String(candidate.name || "").trim().toLowerCase();
  const candRelation = String(candidate.relation || "").trim().toLowerCase();

  return authorizedList.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    const entryPhone = normalizePickupPhoneDigits(entry.phone);
    if (candPhone.length >= 7 && entryPhone.length >= 7 && candPhone === entryPhone) {
      return true;
    }
    const entryName = String(entry.name || "").trim().toLowerCase();
    const entryRelation = String(entry.relation || "").trim().toLowerCase();
    return Boolean(candName && entryName === candName && (!candRelation || !entryRelation || entryRelation === candRelation));
  });
}

/**
 * Allocates a `GP-XXXX` gate pass code guaranteed to be unique among all
 * gate passes issued on `today` (retrying on collision, then deterministic scan).
 * Returns null only if all 9,000 4-digit codes are already exhausted today.
 */
export function allocateUniqueDailyGatePassCode(
  existingPasses: StudentGatePassRecord[],
  today: string,
  rng: () => number = Math.random,
): string | null {
  const targetDate = String(today || "").trim();
  const usedToday = new Set<string>();
  for (const pass of Array.isArray(existingPasses) ? existingPasses : []) {
    if (String(pass?.date || "").trim() === targetDate) {
      const normalized = normalizeGatePassCodeInput(pass?.passCode || "");
      if (normalized) usedToday.add(normalized);
    }
  }

  for (let attempt = 0; attempt < 40; attempt++) {
    const raw = Math.floor(1000 + Math.min(0.999999, Math.max(0, rng())) * 9000);
    const code = `GP-${raw}`;
    if (!usedToday.has(code)) {
      return code;
    }
  }

  // Deterministic scan fallback if random attempts collided
  const startOffset = Math.floor(Math.min(0.999999, Math.max(0, rng())) * 9000);
  for (let i = 0; i < 9000; i++) {
    const num = 1000 + ((startOffset + i) % 9000);
    const code = `GP-${num}`;
    if (!usedToday.has(code)) {
      return code;
    }
  }

  return null;
}

