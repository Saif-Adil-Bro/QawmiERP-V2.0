export interface AcademicHoliday {
  id: string;
  title: string;
  category: "exam_vacation" | "eid_vacation" | "ramadan" | "religious" | "national" | "general" | "emergency";
  start_date: string;
  end_date: string;
  total_days: number;
  reopen_date?: string;
  reopen_time?: string; // e.g. "সকাল ৮:০০ ঘটিকা", "বাদ ফজর", "বাদ মাগরিব", "সকাল ৯:০০ ঘটিকা"
  applicable_to?: string; // "all" | "hifz" | "kitab" | "nurani" | "najera"
  applicable_classes?: string[];
  description?: string;
  notice_number?: string;
  publish_to_portal?: boolean;
  created_at: string;
  updated_at?: string;
  created_by?: string;
  is_archived?: boolean;
}

export const HOLIDAY_CATEGORIES = {
  exam_vacation: { label: "পরীক্ষার ছুটি", color: "bg-purple-100 text-purple-800 border-purple-200" },
  eid_vacation: { label: "ঈদের ছুটি", color: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  ramadan: { label: "রমজানের অবকাশ", color: "bg-amber-100 text-amber-800 border-amber-200" },
  religious: { label: "ধর্মীয় ও বিশেষ ছুটি", color: "bg-teal-100 text-teal-800 border-teal-200" },
  national: { label: "জাতীয় দিবস", color: "bg-rose-100 text-rose-800 border-rose-200" },
  general: { label: "সাধারণ ছুটি", color: "bg-blue-100 text-blue-800 border-blue-200" },
  emergency: { label: "জরুরি / দুর্যোগকালীন বন্ধ", color: "bg-red-100 text-red-800 border-red-200" },
} as const;

export const HOLIDAY_REF_TAG_RE = /\[HOLIDAY_REF:([^\]]+)\]/g;

/**
 * Extracts the referenced holiday ID from an auto-synced holiday notice's
 * internal `[HOLIDAY_REF:<id>]` tag, or returns `null` if absent.
 */
export function extractHolidayRefId(content?: string | null): string | null {
  if (!content) return null;
  const match = String(content).match(/\[HOLIDAY_REF:([^\]]+)\]/);
  return match?.[1]?.trim() || null;
}

/**
 * Removes any internal `[HOLIDAY_REF:...]` tracking tags from notice body text
 * before rendering to admins, portals, or public website visitors.
 */
export function stripHolidayRefTag(content?: string | null): string {
  if (!content) return "";
  return String(content)
    .replace(/\s*\[HOLIDAY_REF:[^\]]+\]\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Resolves a notice's display content (without raw `[HOLIDAY_REF:...]` tags) and
 * its linked holiday title when present in the tenant's holiday catalog.
 */
export function resolveNoticeHolidayDisplay(
  content?: string | null,
  holidays?: ReadonlyArray<Pick<AcademicHoliday, "id" | "title">> | null,
): {
  cleanContent: string;
  holidayRefId: string | null;
  holidayTitle: string | null;
} {
  const holidayRefId = extractHolidayRefId(content);
  const cleanContent = stripHolidayRefTag(content);
  if (!holidayRefId) {
    return { cleanContent, holidayRefId: null, holidayTitle: null };
  }
  const matched = (holidays || []).find((h) => h && h.id === holidayRefId);
  return {
    cleanContent,
    holidayRefId,
    holidayTitle: matched?.title?.trim() || null,
  };
}

