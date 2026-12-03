/**
 * Pure domain logic for Committee & Meeting Management (কমিটি ও সভা).
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

export const MAX_COMMITTEE_MEETINGS = 500;
export const MAX_MEMBER_PHOTO_URL_LENGTH = 2048;

export type CommitteeType = "shura" | "executive" | "other";

export const COMMITTEE_TYPE_LABELS: Record<CommitteeType, string> = {
  shura: "মজলিসে শুরা",
  executive: "কার্যনির্বাহী কমিটি",
  other: "অন্যান্য",
};

export const MEMBER_ROLE_PRESETS = ["সভাপতি", "সম্পাদক", "সদস্য"] as const;

export interface CommitteeMember {
  id: string;
  name: string;
  role: string;
  staff_id?: string | null;
  phone?: string;
  photo_url?: string;
}

export interface CommitteeRecord {
  id: string;
  name: string;
  type: CommitteeType;
  formed_date: string; // YYYY-MM-DD
  is_active: boolean;
  created_by: string; // user ID string
  members: CommitteeMember[];
  created_at?: string;
  updated_at?: string;
}

export interface CommitteeMeetingRecord {
  id: string;
  committee_id: string;
  date: string; // YYYY-MM-DD
  time?: string;
  title: string;
  agenda: string;
  minutes: string;
  decisions: string[];
  attendee_member_ids: string[];
  recorded_by: string; // user ID string
  created_at: string;
  updated_at?: string;
}

export interface CommitteeStoreMetadata {
  committees: CommitteeRecord[];
  meetings: CommitteeMeetingRecord[];
}

export function normalizeCommitteeType(raw: unknown): CommitteeType {
  if (raw === "shura" || raw === "executive" || raw === "other") return raw;
  return "other";
}

export function normalizeDecisions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((d) => String(d ?? "").trim())
    .filter((d) => d.length > 0);
}

/**
 * Sorts meetings newest-first (`date` desc, then `created_at` desc) and enforces
 * the per-tenant retention cap (default 500), dropping oldest entries beyond the cap.
 */
export function enforceMeetingRetentionCap(
  meetings: CommitteeMeetingRecord[],
  cap: number = MAX_COMMITTEE_MEETINGS
): CommitteeMeetingRecord[] {
  const safeCap = Math.max(1, Math.floor(cap));
  const sorted = [...meetings].sort((a, b) => {
    const dateCmp = String(b.date || "").localeCompare(String(a.date || ""));
    if (dateCmp !== 0) return dateCmp;
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
  return sorted.slice(0, safeCap);
}

/**
 * Upcoming meetings derivation:
 * Meetings whose scheduled date is today or in the future (`date >= todayDate`)
 * and that do not yet have minutes recorded (`minutes.trim() === ""`),
 * ordered soonest-first (`date` asc, then `time` asc).
 */
export function getUpcomingMeetings(
  meetings: CommitteeMeetingRecord[],
  todayDate: string
): CommitteeMeetingRecord[] {
  return meetings
    .filter(
      (m) =>
        Boolean(m.date) &&
        m.date >= todayDate &&
        String(m.minutes || "").trim().length === 0
    )
    .sort((a, b) => {
      const dateCmp = a.date.localeCompare(b.date);
      if (dateCmp !== 0) return dateCmp;
      return String(a.time || "").localeCompare(String(b.time || ""));
    });
}

/**
 * Validates that every supplied attendee member ID belongs to the target committee.
 * Deduplicates valid IDs preserving insertion order.
 */
export function validateAttendeeMemberIds(
  committee: CommitteeRecord,
  attendeeIds: string[]
):
  | { ok: true; validIds: string[] }
  | { ok: false; invalidIds: string[]; error: string } {
  const allowed = new Set((committee.members || []).map((m) => m.id));
  const seen = new Set<string>();
  const validIds: string[] = [];
  const invalidIds: string[] = [];

  for (const rawId of attendeeIds || []) {
    const id = String(rawId || "").trim();
    if (!id) continue;
    if (!allowed.has(id)) {
      invalidIds.push(id);
    } else if (!seen.has(id)) {
      seen.add(id);
      validIds.push(id);
    }
  }

  if (invalidIds.length > 0) {
    return {
      ok: false,
      invalidIds,
      error: `উপস্থিত সদস্যের আইডি এই কমিটির সদস্য তালিকায় নেই (${invalidIds.join(", ")})।`,
    };
  }

  return { ok: true, validIds };
}

/**
 * Filters meetings by keyword across title, decisions, and agenda (case-insensitive).
 */
export function filterMeetingsByKeyword(
  meetings: CommitteeMeetingRecord[],
  query: string
): CommitteeMeetingRecord[] {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return meetings;
  return meetings.filter((m) => {
    if (m.title.toLowerCase().includes(q)) return true;
    if (m.agenda.toLowerCase().includes(q)) return true;
    return m.decisions.some((d) => d.toLowerCase().includes(q));
  });
}

/**
 * Validates an optional committee member photo URL.
 * Accepts empty/null/undefined (meaning no photo), or an `https://` URL within
 * `MAX_MEMBER_PHOTO_URL_LENGTH`. Rejects http, javascript, data, malformed, or over-length URLs.
 */
export function validateMemberPhotoUrl(
  raw: unknown
): { ok: true; url?: string } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, url: undefined };
  if (typeof raw !== "string") {
    return { ok: false, error: "ছবির লিংকটি সঠিক নয়।" };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, url: undefined };
  if (trimmed.length > MAX_MEMBER_PHOTO_URL_LENGTH) {
    return {
      ok: false,
      error: "ছবির লিংকটি অতিরিক্ত দীর্ঘ (সর্বোচ্চ ২০৪৮ অক্ষর অনুমোদিত)।",
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return {
        ok: false,
        error: "ছবির লিংকটি অবশ্যই নিরাপদ https:// URL হতে হবে।",
      };
    }
    return { ok: true, url: trimmed };
  } catch {
    return {
      ok: false,
      error: "ছবির লিংকটি অবশ্যই নিরাপদ https:// URL হতে হবে।",
    };
  }
}

/**
 * Normalizes a stored member photo URL, returning the trimmed https URL or undefined if invalid.
 */
export function normalizeMemberPhotoUrl(raw: unknown): string | undefined {
  const res = validateMemberPhotoUrl(raw);
  return res.ok ? res.url : undefined;
}

/**
 * Safe normalizer for `meta.committees`.
 */
export function normalizeCommitteeStore(raw: unknown): CommitteeStoreMetadata {
  if (!raw || typeof raw !== "object") {
    return { committees: [], meetings: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawCommittees = Array.isArray(obj.committees) ? obj.committees : [];
  const rawMeetings = Array.isArray(obj.meetings) ? obj.meetings : [];

  const committees: CommitteeRecord[] = [];
  for (const item of rawCommittees) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const name = String(r.name || "").trim();
    if (!id || !name) continue;

    const rawMembers = Array.isArray(r.members) ? r.members : [];
    const members: CommitteeMember[] = rawMembers
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
      .map((m) => {
        const photoUrl = normalizeMemberPhotoUrl(m.photo_url);
        const member: CommitteeMember = {
          id: String(m.id || "").trim(),
          name: String(m.name || "").trim(),
          role: String(m.role || "সদস্য").trim() || "সদস্য",
          staff_id: typeof m.staff_id === "string" && m.staff_id.trim() ? m.staff_id.trim() : null,
          phone: typeof m.phone === "string" ? m.phone.trim() : "",
        };
        if (photoUrl) {
          member.photo_url = photoUrl;
        }
        return member;
      })
      .filter((m) => Boolean(m.id && m.name));

    committees.push({
      id,
      name,
      type: normalizeCommitteeType(r.type),
      formed_date: String(r.formed_date || "").trim(),
      is_active: r.is_active !== false,
      created_by: String(r.created_by || ""),
      members,
      created_at: typeof r.created_at === "string" ? r.created_at : undefined,
      updated_at: typeof r.updated_at === "string" ? r.updated_at : undefined,
    });
  }

  const meetings: CommitteeMeetingRecord[] = [];
  for (const item of rawMeetings) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const committee_id = String(r.committee_id || "").trim();
    const title = String(r.title || "").trim();
    if (!id || !committee_id || !title) continue;

    meetings.push({
      id,
      committee_id,
      date: String(r.date || "").trim(),
      time: typeof r.time === "string" ? r.time.trim() : "",
      title,
      agenda: String(r.agenda || ""),
      minutes: String(r.minutes || ""),
      decisions: normalizeDecisions(r.decisions),
      attendee_member_ids: Array.isArray(r.attendee_member_ids)
        ? r.attendee_member_ids.map((x) => String(x || "").trim()).filter(Boolean)
        : [],
      recorded_by: String(r.recorded_by || ""),
      created_at: typeof r.created_at === "string" ? r.created_at : "",
      updated_at: typeof r.updated_at === "string" ? r.updated_at : undefined,
    });
  }

  return {
    committees,
    meetings: enforceMeetingRetentionCap(meetings),
  };
}
