import { banglaToEnglishDigits } from "@/lib/madrasa-prefix";

export interface AlumniMember {
  id: string;
  madrasa_id: string;
  name_bn: string;
  name_en?: string;
  graduation_type: "HIFZ_COMPLETION" | "DAWRA_HADITH" | "FAZILAT" | "SANWIYA" | "MUTAWASSITA" | "OTHER";
  graduation_year_hijri?: string; // e.g. "১৪৪৫ হিজরি"
  graduation_year_ce: string; // e.g. "২০২৪"
  student_id?: string; // Link to original student if available
  photo_url?: string;
  phone: string;
  alternative_phone?: string;
  email?: string;
  blood_group?: string;

  // Address
  present_address: string;
  permanent_address: string;
  district?: string;

  // Current Profession / Khedmat
  current_occupation_type: "IMAM_KHATIB" | "MUHADDIS_TEACHER" | "HAFIZ_TEACHER" | "BUSINESS" | "HIGHER_ISLAMIC_STUDIES" | "ABROAD_KHEDMAT" | "OTHER";
  designation_title: string; // e.g. "ইমাম ও খতীব", "মুহাদ্দিস ও শাইখুল হাদিস", "প্রতিষ্ঠাতা পরিচালক"
  institution_or_org: string; // e.g. "বায়তুল আমান জামে মসজিদ, গুলশান", "দারুল উলুম মাদানিয়া মাদরাসা"
  workplace_address?: string;

  // Madrasa Engagement & Support
  is_active_donor: boolean;
  mahfil_invite_preferred: boolean; // বার্ষিক মাহফিলে আমন্ত্রণ তালিকাভুক্ত
  willing_to_mentor: boolean; // বর্তমান শিক্ষার্থীদের দিকনির্দেশনা ও তালিম প্রদানে আগ্রহী
  notes_or_achievements?: string;
  is_archived?: boolean; // আর্কাইভ স্ট্যাটাস

  // Timestamps
  created_at: string;
  updated_at: string;
}

export type AlumniSortOption = "NEWEST" | "YEAR_DESC" | "YEAR_ASC" | "NAME_ASC";

export const ALUMNI_GRADUATION_LABELS_BN: Record<AlumniMember["graduation_type"], string> = {
  DAWRA_HADITH: "দাওরায়ে হাদিস ফারিগ",
  HIFZ_COMPLETION: "হিফজ সমাপ্ত (হাফেজ)",
  FAZILAT: "ফযীলত জামাত",
  SANWIYA: "সানাবিয়া জামাত",
  MUTAWASSITA: "মুতাওয়াসসিতা জামাত",
  OTHER: "প্রাক্তন শিক্ষার্থী",
};

export const ALUMNI_OCCUPATION_LABELS_BN: Record<AlumniMember["current_occupation_type"], string> = {
  IMAM_KHATIB: "ইমাম ও খতীব",
  MUHADDIS_TEACHER: "মুহাদ্দিস / শিক্ষক",
  HAFIZ_TEACHER: "হিফজ শিক্ষক",
  BUSINESS: "ব্যবসা ও বাণিজ্য",
  HIGHER_ISLAMIC_STUDIES: "উচ্চতর গবেষণা (ইফতা/আদব)",
  ABROAD_KHEDMAT: "প্রবাসে দ্বীনি খেদমত",
  OTHER: "অন্যান্য খেদমত",
};

export function getAlumniGraduationLabelBn(type?: string | null): string {
  if (!type) return "";
  return (
    ALUMNI_GRADUATION_LABELS_BN[type as AlumniMember["graduation_type"]] ||
    "প্রাক্তন শিক্ষার্থী"
  );
}

export function getAlumniOccupationLabelBn(type?: string | null): string {
  if (!type) return "";
  return (
    ALUMNI_OCCUPATION_LABELS_BN[type as AlumniMember["current_occupation_type"]] ||
    "অন্যান্য খেদমত"
  );
}

/**
 * Parses a graduation year string that may contain Bangla or English digits
 * (e.g. "২০২২", "2024", "২০২২ ইংরেজি") into a positive integer year.
 * Returns null when empty, 0, or non-numeric.
 */
export function parseAlumniGraduationYear(year?: string | null): number | null {
  const converted = banglaToEnglishDigits(year ?? "").trim();
  if (!converted) return null;
  const match = converted.match(/\d+/);
  if (!match) return null;
  const parsed = Number.parseInt(match[0], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Sorts alumni members cleanly, converting Bangla digits for YEAR_ASC / YEAR_DESC.
 * Records with missing or 0 graduation year are always placed at the END in both
 * YEAR_ASC and YEAR_DESC modes.
 */
export function sortAlumniMembers(
  members: AlumniMember[],
  sortBy: AlumniSortOption,
): AlumniMember[] {
  return [...members].sort((a, b) => {
    if (sortBy === "NEWEST") {
      return (
        new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
      );
    }
    if (sortBy === "YEAR_DESC" || sortBy === "YEAR_ASC") {
      const ya = parseAlumniGraduationYear(a.graduation_year_ce);
      const yb = parseAlumniGraduationYear(b.graduation_year_ce);
      if (ya === null && yb === null) return 0;
      if (ya === null) return 1;
      if (yb === null) return -1;
      return sortBy === "YEAR_DESC" ? yb - ya : ya - yb;
    }
    if (sortBy === "NAME_ASC") {
      return (a.name_bn || "").localeCompare(b.name_bn || "", "bn");
    }
    return 0;
  });
}

export interface AlumniKpis {
  activeCount: number;
  archivedCount: number;
  totalWithArchived: number;
  dawraCount: number;
  hifzCount: number;
  mahfilInviteCount: number;
  donorsCount: number;
}

/**
 * Computes Alumni KPI metrics strictly over active (non-archived) members,
 * while also exposing `archivedCount` and `totalWithArchived` for filter labels
 * and archived subtitle display.
 */
export function computeAlumniKpis(list: AlumniMember[]): AlumniKpis {
  const activeMembers = list.filter((m) => !m.is_archived);
  const activeCount = activeMembers.length;
  const totalWithArchived = list.length;
  const archivedCount = totalWithArchived - activeCount;

  return {
    activeCount,
    archivedCount,
    totalWithArchived,
    dawraCount: activeMembers.filter((m) => m.graduation_type === "DAWRA_HADITH").length,
    hifzCount: activeMembers.filter((m) => m.graduation_type === "HIFZ_COMPLETION").length,
    mahfilInviteCount: activeMembers.filter((m) => Boolean(m.mahfil_invite_preferred)).length,
    donorsCount: activeMembers.filter((m) => Boolean(m.is_active_donor)).length,
  };
}

/**
 * Produces 1–2 initials from an alumnus name for safe avatar fallback when
 * `photo_url` is absent or fails to load.
 */
export function getAlumniInitials(name?: string | null): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "ফ";
  if (parts.length === 1) return Array.from(parts[0])[0] || "ফ";
  const first = Array.from(parts[0])[0] || "";
  const last = Array.from(parts[parts.length - 1])[0] || "";
  return `${first}${last}` || "ফ";
}

export function buildAlumniCsvRows(records: AlumniMember[]): {
  headers: string[];
  rows: string[][];
} {
  const headers = [
    "নাম (বাংলা)",
    "নাম (ইংরেজি)",
    "ফারেগীন বিভাগ",
    "হিজরি সন",
    "ইংরেজি সন",
    "মোবাইল নম্বর",
    "বিকল্প মোবাইল",
    "ইমেইল",
    "রক্তের গ্রুপ",
    "পেশা / খেদমত",
    "পদবি",
    "প্রতিষ্ঠান / কর্মস্থল",
    "জেলা",
    "বর্তমান ঠিকানা",
    "স্থায়ী ঠিকানা",
    "বার্ষিক মাহফিলে আমন্ত্রণ",
    "মাদরাসার নিয়মিত দাতা",
    "পরামর্শ প্রদানে আগ্রহী",
    "মন্তব্য ও অর্জন",
    "স্ট্যাটাস",
  ];

  const rows = records.map((m) => [
    m.name_bn || "",
    m.name_en || "",
    getAlumniGraduationLabelBn(m.graduation_type),
    m.graduation_year_hijri || "",
    m.graduation_year_ce || "",
    m.phone || "",
    m.alternative_phone || "",
    m.email || "",
    m.blood_group || "",
    getAlumniOccupationLabelBn(m.current_occupation_type),
    (m.designation_title || "").trim(),
    m.institution_or_org || "",
    m.district || "",
    m.present_address || m.workplace_address || "",
    m.permanent_address || "",
    m.mahfil_invite_preferred ? "হ্যাঁ" : "না",
    m.is_active_donor ? "হ্যাঁ" : "না",
    m.willing_to_mentor ? "হ্যাঁ" : "না",
    m.notes_or_achievements || "",
    m.is_archived ? "আর্কাইভকৃত" : "সক্রিয়",
  ]);

  return { headers, rows };
}
