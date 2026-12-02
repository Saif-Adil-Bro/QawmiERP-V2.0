/**
 * Befaq Board Exam Module (Phase 1 — Registration, Board Paperwork & Manual Board Fee Tracking)
 *
 * Pure domain types, default Befaq marhalas & board seed, exact-name preservation,
 * serial number sequencing/reordering, fee totals, and print range filtering.
 *
 * Strict multi-tenant rule:
 * - Every entity carries `madrasa_id` and is stored under `madrasas.registration_no -> board_exam`.
 * - No tenant's name, prefix, ilhaq number, or board detail is ever hardcoded.
 * - Names (Bangla, Arabic, English) are preserved VERBATIM (no auto-correction of spelling,
 *   spacing, "Md." / "মোঃ", or punctuation).
 */

export type BoardRegistrationStatus = "draft" | "submitted" | "confirmed";
export type BoardExamineeType = "REGULAR" | "IRREGULAR";
export type BoardPaymentStatus = "unpaid" | "partial" | "paid";

export interface MadrasaBoardDetails {
  madrasa_id: string;
  name_bn: string;
  name_ar: string;
  name_en: string;
  address_bn: string;
  address_ar: string;
  ilhaq_no: string;
  muhtamim_name: string;
  muhtamim_phone: string;
  nazim_name: string;
  nazim_phone: string;
  madrasa_type: "BOYS" | "GIRLS" | "BOTH";
  established_year?: string;
  updated_at?: string;
}

export interface BoardDefinition {
  id: string;
  madrasa_id: string;
  name: string;
  title: string;
  address: string;
  logo_url: string;
  website?: string;
  is_default?: boolean;
  created_at: string;
}

export interface BoardMarhala {
  id: string;
  madrasa_id: string;
  code: string;
  name_bn: string;
  name_en: string;
  name_ar: string;
  sort_order: number;
  is_active: boolean;
}

export interface BoardExamDefinition {
  id: string;
  madrasa_id: string;
  board_id: string;
  exam_name: string;
  session_id: string;
  session_label: string;
  year_hijri: string;
  year_gregorian: string;
  marhala_ids: string[];
  registration_note?: string;
  created_at: string;
}

export interface BoardExamCentre {
  id: string;
  madrasa_id: string;
  board_id: string;
  centre_name: string;
  centre_code: string;
  address: string;
  superintendent_name: string;
  superintendent_phone: string;
  created_at: string;
}

export interface BoardMarkazConfig {
  id: string;
  madrasa_id: string;
  exam_id: string;
  session_id: string;
  marhala_id: string;
  board_id: string;
  centre_id: string;
  fee_per_examinee: number;
  late_fee_per_examinee?: number;
  markaz_admin_name?: string;
  markaz_admin_designation?: string;
  markaz_admin_phone?: string;
  notes?: string;
  updated_at: string;
}

export interface BoardStudentRegistration {
  id: string;
  madrasa_id: string;
  exam_id: string;
  session_id: string;
  marhala_id: string;
  markaz_config_id: string;
  student_id: string;
  class_id: string;
  class_name: string;
  student_code: string;
  serial_no: number;
  examinee_type: BoardExamineeType;
  /** Exact-entry names — stored verbatim without auto-correction */
  student_name_bn: string;
  student_name_en: string;
  student_name_ar: string;
  father_name_bn: string;
  father_name_en: string;
  father_name_ar: string;
  mother_name_bn: string;
  mother_name_en: string;
  mother_name_ar: string;
  date_of_birth: string;
  /** 17-digit Birth Registration Number (BRN) */
  birth_reg_no: string;
  bdris_verified_manually: boolean;
  bdris_verified_at?: string;
  nid_no?: string;
  guardian_phone?: string;
  permanent_address?: string;
  photo_url?: string;
  previous_board_roll?: string;
  status: BoardRegistrationStatus;
  submitted_at?: string;
  submitted_by?: string;
  confirmed_at?: string;
  confirmed_by?: string;
  board_reg_no?: string;
  board_roll_no?: string;
  created_at: string;
  updated_at: string;
}

export interface BoardFeePaymentRecord {
  id: string;
  madrasa_id: string;
  exam_id: string;
  marhala_id: string;
  markaz_config_id: string;
  examinee_count: number;
  fee_per_examinee: number;
  total_payable: number;
  status: BoardPaymentStatus;
  paid_amount: number;
  payment_date: string;
  receipt_ref: string;
  payment_method: string;
  notes?: string;
  recorded_by?: string;
  updated_at: string;
}

export interface BoardExamStore {
  madrasaDetails: MadrasaBoardDetails;
  boards: BoardDefinition[];
  marhalas: BoardMarhala[];
  exams: BoardExamDefinition[];
  centres: BoardExamCentre[];
  markazConfigs: BoardMarkazConfig[];
  registrations: BoardStudentRegistration[];
  boardPayments: BoardFeePaymentRecord[];
}

/**
 * The 8 central examination marhalas of Befaqul Madarisil Arabia Bangladesh (wifaqbd.org).
 * Seeded as the default editable list for each tenant.
 */
export const DEFAULT_BEFAQ_MARHALAS: ReadonlyArray<{
  code: string;
  name_bn: string;
  name_en: string;
  name_ar: string;
  sort_order: number;
}> = [
  {
    code: "takmil",
    name_bn: "তাকমিল (দাওরায়ে হাদিস)",
    name_en: "Takmil (Dawra-e-Hadith)",
    name_ar: "التكميل (دورة الحديث)",
    sort_order: 1,
  },
  {
    code: "fazilat",
    name_bn: "ফযিলত",
    name_en: "Fazilat",
    name_ar: "الفضيلة",
    sort_order: 2,
  },
  {
    code: "sanabia_ulia",
    name_bn: "সানাবিয়া উলইয়া",
    name_en: "Sanabia Ulia",
    name_ar: "الثانوية العليا",
    sort_order: 3,
  },
  {
    code: "sanabia",
    name_bn: "সানাবিয়া",
    name_en: "Sanabia",
    name_ar: "الثانوية",
    sort_order: 4,
  },
  {
    code: "mutawassita",
    name_bn: "মুতাওয়াসসিতা",
    name_en: "Mutawassita",
    name_ar: "المتوسطة",
    sort_order: 5,
  },
  {
    code: "ibtidaiyyah",
    name_bn: "ইবতিদাইয়্যাহ",
    name_en: "Ibtidaiyyah",
    name_ar: "الابتدائية",
    sort_order: 6,
  },
  {
    code: "tahfizul_quran",
    name_bn: "তাহফিজুল কুরআন (হিফজ)",
    name_en: "Tahfizul Quran (Hifz)",
    name_ar: "تحفيظ القرآن",
    sort_order: 7,
  },
  {
    code: "ilmut_tajwid",
    name_bn: "ইলমুত তাজবীদ ওয়াল ক্বিরাআত",
    name_en: "Ilmut Tajwid wal Qirat",
    name_ar: "علم التجويد والقراءات",
    sort_order: 8,
  },
];

export const BDRIS_VERIFY_URL = "https://everify.bdris.gov.bd/";

export function createDefaultBoardExamStore(
  madrasaId: string,
  madrasaInfo?: {
    name?: string;
    address?: string;
    registration_no?: string;
    reg_no?: string;
    principal_name?: string;
    phone?: string;
    established_year?: string;
  }
): BoardExamStore {
  const now = new Date().toISOString();
  const defaultBoardId = `board_befaq_${madrasaId.slice(0, 8) || "tenant"}`;

  return {
    madrasaDetails: {
      madrasa_id: madrasaId,
      name_bn: madrasaInfo?.name || "",
      name_ar: "",
      name_en: "",
      address_bn: madrasaInfo?.address || "",
      address_ar: "",
      ilhaq_no: madrasaInfo?.registration_no || madrasaInfo?.reg_no || "",
      muhtamim_name: madrasaInfo?.principal_name || "",
      muhtamim_phone: madrasaInfo?.phone || "",
      nazim_name: "",
      nazim_phone: "",
      madrasa_type: "BOYS",
      established_year: madrasaInfo?.established_year || "",
    },
    boards: [
      {
        id: defaultBoardId,
        madrasa_id: madrasaId,
        name: "বেফাকুল মাদারিসিল আরাবিয়া বাংলাদেশ",
        title: "বাংলাদেশ কওমী মাদরাসা শিক্ষা বোর্ড (বেফাক)",
        address: "২০৫, কাজলাপাড়া (ভাঙ্গাপ্রেস), যাত্রাবাড়ী, ঢাকা-১২০৪",
        logo_url: "",
        website: "https://wifaqbd.org",
        is_default: true,
        created_at: now,
      },
    ],
    marhalas: DEFAULT_BEFAQ_MARHALAS.map((m) => ({
      id: `marhala_${m.code}`,
      madrasa_id: madrasaId,
      code: m.code,
      name_bn: m.name_bn,
      name_en: m.name_en,
      name_ar: m.name_ar,
      sort_order: m.sort_order,
      is_active: true,
    })),
    exams: [],
    centres: [],
    markazConfigs: [],
    registrations: [],
    boardPayments: [],
  };
}

/**
 * Hydrates a tenant's board_exam store safely, ensuring strict tenant scoping
 * and seeding the default Befaq board + 8 marhalas if not yet initialized.
 */
export function hydrateBoardExamStore(
  madrasaId: string,
  raw: any,
  madrasaInfo?: {
    name?: string;
    address?: string;
    registration_no?: string;
    reg_no?: string;
    principal_name?: string;
    phone?: string;
    established_year?: string;
  }
): BoardExamStore {
  const defaults = createDefaultBoardExamStore(madrasaId, madrasaInfo);
  if (!raw || typeof raw !== "object") {
    return defaults;
  }

  const ownTenant = <T extends { madrasa_id?: string }>(items: any): T[] =>
    Array.isArray(items)
      ? items.filter((item) => item && (!item.madrasa_id || item.madrasa_id === madrasaId))
      : [];

  const boards = ownTenant<BoardDefinition>(raw.boards);
  const marhalas = ownTenant<BoardMarhala>(raw.marhalas);

  return {
    madrasaDetails: {
      ...defaults.madrasaDetails,
      ...(raw.madrasaDetails && (!raw.madrasaDetails.madrasa_id || raw.madrasaDetails.madrasa_id === madrasaId)
        ? raw.madrasaDetails
        : {}),
      madrasa_id: madrasaId,
    },
    boards: boards.length > 0 ? boards : defaults.boards,
    marhalas: marhalas.length > 0 ? marhalas : defaults.marhalas,
    exams: ownTenant<BoardExamDefinition>(raw.exams),
    centres: ownTenant<BoardExamCentre>(raw.centres),
    markazConfigs: ownTenant<BoardMarkazConfig>(raw.markazConfigs),
    registrations: ownTenant<BoardStudentRegistration>(raw.registrations),
    boardPayments: ownTenant<BoardFeePaymentRecord>(raw.boardPayments),
  };
}

/**
 * Validates a 17-digit Bangladesh Birth Registration Number (BRN).
 * Accepts empty string as optional during draft entry; rejects non-17-digit values.
 */
export function validateBirthRegNo(brn: string): { valid: boolean; error?: string } {
  if (!brn) return { valid: true };
  // Allow only ASCII digits (17 digits exact). Do NOT silently mutate user input.
  if (!/^\d{17}$/.test(brn)) {
    return {
      valid: false,
      error: "জন্ম নিবন্ধন নম্বরটি অবশ্যই ঠিক ১৭ সংখ্যার ইংরেজি অঙ্ক হতে হবে (যেমন: 20101234567890123)।",
    };
  }
  return { valid: true };
}

/**
 * Computes the next sequential serial number for an exam + marhala registration list.
 */
export function getNextBoardSerialNo(
  registrations: BoardStudentRegistration[],
  examId: string,
  marhalaId: string
): number {
  const matching = registrations.filter(
    (r) => r.exam_id === examId && r.marhala_id === marhalaId
  );
  if (matching.length === 0) return 1;
  const maxSerial = matching.reduce((max, r) => Math.max(max, Number(r.serial_no) || 0), 0);
  return maxSerial + 1;
}

/**
 * Re-sequences serial numbers 1..N for a specific exam + marhala according to the
 * provided ordered list of registration IDs, leaving other exams/marhalas untouched.
 */
export function reorderRegistrationsByIds(
  registrations: BoardStudentRegistration[],
  examId: string,
  marhalaId: string,
  orderedIds: string[]
): BoardStudentRegistration[] {
  const rankMap = new Map<string, number>();
  orderedIds.forEach((id, idx) => rankMap.set(id, idx + 1));

  const targetRegs = registrations
    .filter((r) => r.exam_id === examId && r.marhala_id === marhalaId)
    .sort((a, b) => {
      const ra = rankMap.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rankMap.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return a.serial_no - b.serial_no;
    });

  const newSerialById = new Map<string, number>();
  targetRegs.forEach((r, idx) => newSerialById.set(r.id, idx + 1));

  return registrations.map((r) => {
    const nextSerial = newSerialById.get(r.id);
    if (nextSerial === undefined) return r;
    return { ...r, serial_no: nextSerial };
  });
}

/**
 * Calculates total fee payable to the board for a given exam + marhala:
 * per-marhala fee from markaz setup × number of registered students.
 */
export function computeBoardFeeSummary(
  registrations: BoardStudentRegistration[],
  markazConfig: BoardMarkazConfig | null | undefined,
  paymentRecord?: BoardFeePaymentRecord | null
): {
  examineeCount: number;
  feePerExaminee: number;
  totalPayable: number;
  paidAmount: number;
  dueToBoard: number;
  paymentStatus: BoardPaymentStatus;
} {
  const examineeCount = registrations.length;
  const feePerExaminee = Math.max(0, Number(markazConfig?.fee_per_examinee || 0));
  const totalPayable = examineeCount * feePerExaminee;
  const paidAmount = Math.max(0, Number(paymentRecord?.paid_amount || 0));
  const dueToBoard = Math.max(0, totalPayable - paidAmount);
  const paymentStatus: BoardPaymentStatus =
    paymentRecord?.status || (paidAmount >= totalPayable && totalPayable > 0 ? "paid" : paidAmount > 0 ? "partial" : "unpaid");

  return {
    examineeCount,
    feePerExaminee,
    totalPayable,
    paidAmount,
    dueToBoard,
    paymentStatus,
  };
}

/**
 * Filters registrations for printing:
 * - mode === "all": all registrations sorted by serial_no
 * - mode === "selected": only registrations whose ID is in selectedIds
 * - mode === "range": registrations with serial_no between fromSerial and toSerial (inclusive)
 */
export function filterRegistrationsForPrint(
  registrations: BoardStudentRegistration[],
  options: {
    mode: "all" | "selected" | "range";
    selectedIds?: string[];
    fromSerial?: number;
    toSerial?: number;
  }
): BoardStudentRegistration[] {
  const sorted = [...registrations].sort((a, b) => a.serial_no - b.serial_no);
  if (options.mode === "selected") {
    const idSet = new Set(options.selectedIds || []);
    return sorted.filter((r) => idSet.has(r.id));
  }
  if (options.mode === "range") {
    const from = Math.max(1, Number(options.fromSerial || 1));
    const to = Math.max(from, Number(options.toSerial || from));
    return sorted.filter((r) => r.serial_no >= from && r.serial_no <= to);
  }
  return sorted;
}

/**
 * Checks whether a registration's identity/name fields are locked (i.e., once submitted or confirmed).
 */
export function isBoardRegistrationLocked(status: BoardRegistrationStatus): boolean {
  return status === "submitted" || status === "confirmed";
}

/**
 * Allowed status transitions: draft -> submitted -> confirmed (and admin can move back if needed).
 */
export function isValidBoardStatusTransition(
  current: BoardRegistrationStatus,
  next: BoardRegistrationStatus,
  isAdmin = false
): boolean {
  if (current === next) return true;
  if (current === "draft" && next === "submitted") return true;
  if (current === "submitted" && next === "confirmed") return true;
  if (isAdmin && (next === "draft" || next === "submitted" || next === "confirmed")) return true;
  return false;
}

export const BOARD_ALL_MARHALAS = "ALL" as const;

/**
 * Filters registrations for the active board exam and marhala filter.
 * When `marhalaId` is empty or `BOARD_ALL_MARHALAS` ("ALL"), returns
 * registrations across every marhala for that exam.
 */
export function filterBoardRegistrations(
  registrations: BoardStudentRegistration[],
  examId: string | null | undefined,
  marhalaId: string | null | undefined
): BoardStudentRegistration[] {
  if (!examId) return [];
  const showAll = !marhalaId || marhalaId === BOARD_ALL_MARHALAS;
  return registrations
    .filter((r) => r.exam_id === examId && (showAll || r.marhala_id === marhalaId))
    .sort((a, b) => {
      if (showAll && a.marhala_id !== b.marhala_id) {
        return a.marhala_id.localeCompare(b.marhala_id);
      }
      return a.serial_no - b.serial_no;
    });
}
