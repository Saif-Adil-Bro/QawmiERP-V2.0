/**
 * Pure domain logic for Live Class Links v1 (লাইভ ক্লাস — external link sessions).
 * Zero DB / Next.js side effects — safe to import anywhere and unit-test directly.
 */

export const MAX_LIVE_SESSIONS = 300;
export const LIVE_WINDOW_PRE_MINUTES = 10;
export const LIVE_WINDOW_POST_MINUTES = 15;

export type LiveSessionProvider =
  | "youtube"
  | "facebook"
  | "zoom"
  | "meet"
  | "jitsi"
  | "other";

export type LiveSessionWindow = "LIVE" | "UPCOMING" | "PAST";

export const LIVE_PROVIDER_LABELS: Record<LiveSessionProvider, string> = {
  youtube: "YouTube Live",
  facebook: "Facebook Live",
  zoom: "Zoom",
  meet: "Google Meet",
  jitsi: "Jitsi Meet",
  other: "অনলাইন ক্লাস",
};

export interface LiveSessionRecord {
  id: string;
  title: string;
  jamaat_id: string;
  jamaat_name: string;
  subject?: string;
  teacher_name: string;
  teacher_id?: string | null;
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  start_time: string; // HH:MM (24h)
  end_time: string; // HH:MM (24h)
  url: string;
  provider: LiveSessionProvider;
  created_by: string; // user ID string
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

/**
 * Validates that a URL is a safe `https://` URL (rejects `http:`, `javascript:`, `data:`, etc.)
 * and derives the video provider from its hostname.
 */
export function validateAndClassifyLiveUrl(
  rawUrl: string
):
  | { ok: true; url: string; provider: LiveSessionProvider }
  | { ok: false; error: string } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { ok: false, error: "ক্লাসের লিংক (URL) আবশ্যক।" };
  }

  // Reject dangerous schemes outright before parsing
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { ok: false, error: "অনিরাপদ লিংক অনুমোদিত নয় — শুধুমাত্র https:// লিংক দিন।" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "সঠিক https:// লিংক (URL) প্রদান করুন।" };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "শুধুমাত্র নিরাপদ https:// লিংক অনুমোদিত (http বা অন্য লিংক গ্রহণযোগ্য নয়)।",
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes(".")) {
    return { ok: false, error: "সঠিক ডোমেইনসহ https:// লিংক প্রদান করুন।" };
  }

  let provider: LiveSessionProvider = "other";
  if (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be"
  ) {
    provider = "youtube";
  } else if (
    host === "facebook.com" ||
    host.endsWith(".facebook.com") ||
    host === "fb.watch" ||
    host.endsWith(".fb.watch")
  ) {
    provider = "facebook";
  } else if (host === "zoom.us" || host.endsWith(".zoom.us")) {
    provider = "zoom";
  } else if (host === "meet.google.com") {
    provider = "meet";
  } else if (
    host === "meet.jit.si" ||
    host.endsWith(".jit.si") ||
    host.includes("jitsi")
  ) {
    provider = "jitsi";
  }

  return {
    ok: true,
    url: parsed.toString(),
    provider,
  };
}

/**
 * Parses `HH:MM` (24-hour) into minutes since midnight (`0..1439`).
 */
export function parseTimeToMinutes(hhmm: string): number | null {
  const match = String(hhmm || "")
    .trim()
    .match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/**
 * Extracts `{ date: "YYYY-MM-DD", minutes: 0..1439 }` in Asia/Dhaka timezone.
 */
export function getDhakaNowParts(now: Date = new Date()): {
  date: string;
  minutes: number;
} {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + minute,
  };
}

/**
 * Computes the live window status for a session in Asia/Dhaka:
 *   - LIVE:     date === today AND (start - 10 min) <= now <= (end + 15 min)
 *   - UPCOMING: date > today OR (date === today AND now < start - 10 min)
 *   - PAST:     date < today OR (date === today AND now > end + 15 min)
 */
export function getLiveSessionWindow(
  session: Pick<LiveSessionRecord, "date" | "start_time" | "end_time">,
  nowInput: Date | { date: string; minutes: number } = new Date()
): LiveSessionWindow {
  const now = nowInput instanceof Date ? getDhakaNowParts(nowInput) : nowInput;

  if (!session.date || session.date < now.date) return "PAST";
  if (session.date > now.date) return "UPCOMING";

  const startMin = parseTimeToMinutes(session.start_time);
  const endMin = parseTimeToMinutes(session.end_time);
  if (startMin === null || endMin === null) return "UPCOMING";

  if (
    now.minutes >= startMin - LIVE_WINDOW_PRE_MINUTES &&
    now.minutes <= endMin + LIVE_WINDOW_POST_MINUTES
  ) {
    return "LIVE";
  }
  if (now.minutes < startMin - LIVE_WINDOW_PRE_MINUTES) {
    return "UPCOMING";
  }
  return "PAST";
}

/**
 * Sorts sessions newest-first (`date` desc, `start_time` desc, `created_at` desc)
 * and enforces the per-tenant retention cap (default 300), dropping oldest past sessions beyond cap.
 */
export function enforceLiveSessionCap(
  sessions: LiveSessionRecord[],
  cap: number = MAX_LIVE_SESSIONS
): LiveSessionRecord[] {
  const safeCap = Math.max(1, Math.floor(cap));
  const sorted = [...sessions].sort((a, b) => {
    const dCmp = String(b.date || "").localeCompare(String(a.date || ""));
    if (dCmp !== 0) return dCmp;
    const tCmp = String(b.start_time || "").localeCompare(String(a.start_time || ""));
    if (tCmp !== 0) return tCmp;
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
  return sorted.slice(0, safeCap);
}

/**
 * Strict server-side jamaat isolation filter for student portal payloads.
 * Sessions for any other jamaat NEVER pass this filter.
 */
export function filterLiveSessionsForJamaat(
  sessions: LiveSessionRecord[],
  jamaatId: string | null | undefined
): LiveSessionRecord[] {
  const target = String(jamaatId || "").trim();
  if (!target) return [];
  return sessions.filter((s) => s.is_active !== false && s.jamaat_id === target);
}

/**
 * Safe normalizer for `meta.live_sessions`.
 */
export function normalizeLiveSessions(raw: unknown): LiveSessionRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: LiveSessionRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = String(r.id || "").trim();
    const title = String(r.title || "").trim();
    const jamaat_id = String(r.jamaat_id || "").trim();
    const rawUrl = String(r.url || "").trim();
    if (!id || !title || !jamaat_id || !rawUrl) continue;

    const checked = validateAndClassifyLiveUrl(rawUrl);
    if (!checked.ok) continue;

    out.push({
      id,
      title,
      jamaat_id,
      jamaat_name: String(r.jamaat_name || "নির্ধারিত জামাত").trim() || "নির্ধারিত জামাত",
      subject: typeof r.subject === "string" ? r.subject.trim() : "",
      teacher_name: String(r.teacher_name || "উস্তাদ").trim() || "উস্তাদ",
      teacher_id:
        typeof r.teacher_id === "string" && r.teacher_id.trim()
          ? r.teacher_id.trim()
          : null,
      date: String(r.date || "").trim(),
      start_time: String(r.start_time || "").trim(),
      end_time: String(r.end_time || "").trim(),
      url: checked.url,
      provider: checked.provider,
      created_by: String(r.created_by || ""),
      is_active: r.is_active !== false,
      created_at: typeof r.created_at === "string" ? r.created_at : undefined,
      updated_at: typeof r.updated_at === "string" ? r.updated_at : undefined,
    });
  }
  return enforceLiveSessionCap(out);
}
