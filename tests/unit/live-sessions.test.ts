import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  MAX_LIVE_SESSIONS,
  enforceLiveSessionCap,
  getLiveSessionWindow,
  validateAndClassifyLiveUrl,
  type LiveSessionRecord,
} from "@/lib/live-sessions";

type FakeLiveState = {
  mode: "admin" | "teacher";
  activeMadrasaId: string;
  activeUserId: string;
  activeTeacherId: string | null;
  teacherAllowedClasses: string[];
  metadataByTenant: Record<string, Record<string, any>>;
  audits: Array<Record<string, any>>;
};

const stHolder: { current: FakeLiveState } = {
  current: {
    mode: "admin",
    activeMadrasaId: "m-live-a",
    activeUserId: "user-admin-1",
    activeTeacherId: null,
    teacherAllowedClasses: [],
    metadataByTenant: {},
    audits: [],
  },
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => {
    if (stHolder.current.mode === "admin") {
      return {
        allowed: true,
        madrasaId: stHolder.current.activeMadrasaId,
        userId: stHolder.current.activeUserId,
        actorEmail: "admin@test.com",
        actorName: "Admin",
      };
    }
    return { allowed: false, fallback: { error: "Forbidden" } };
  }),
}));

vi.mock("@/lib/portal/identity", () => ({
  webIdentity: vi.fn(async () => ({
    tenant: stHolder.current.activeMadrasaId,
    user: { id: stHolder.current.activeUserId, email: "portal@test.com" },
    role: stHolder.current.mode === "admin" ? "admin" : "teacher",
    roles: [stHolder.current.mode === "admin" ? "admin" : "teacher"],
  })),
  hasRole: vi.fn((identity: any, allowed: string[]) =>
    allowed.includes(String(identity?.role || "").toLowerCase())
  ),
  linkedStudents: vi.fn(async () => ({
    students: [{ id: "stu-1", class_id: "jamaat-A" }],
  })),
  webTeacher: vi.fn(async () => {
    if (stHolder.current.mode !== "teacher") return null;
    return {
      i: {
        tenant: stHolder.current.activeMadrasaId,
        user: { id: stHolder.current.activeUserId, email: "teacher@test.com" },
      },
      scope: {
        display: { name: "মাওলানা উস্তাদ" },
        teacher: stHolder.current.activeTeacherId
          ? { id: stHolder.current.activeTeacherId }
          : null,
        classes: stHolder.current.teacherAllowedClasses.map((id) => ({ id, name: id })),
      },
    };
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: vi.fn(async () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (_col1: string, val1: string) => ({
          order: async () => ({ data: [], error: null }),
          eq: (_col2: string, val2: string) => ({
            maybeSingle: async () => {
              if (table === "classes" && val2 === stHolder.current.activeMadrasaId) {
                return { data: { id: val1 }, error: null };
              }
              if (table === "teachers" && val2 === stHolder.current.activeMadrasaId) {
                return { data: { id: val1 }, error: null };
              }
              return { data: null, error: null };
            },
          }),
        }),
      }),
    }),
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) => {
    const existing = stHolder.current.metadataByTenant[madrasaId] || {};
    return structuredClone(existing);
  }),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, meta: Record<string, any>) => {
    stHolder.current.metadataByTenant[madrasaId] = structuredClone(meta);
    return true;
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stHolder.current.audits.push(evt);
  }),
}));

describe("FOLLOWUP49 — Live Class Links v1 (লাইভ ক্লাস)", () => {
  beforeEach(() => {
    stHolder.current = {
      mode: "admin",
      activeMadrasaId: "m-live-a",
      activeUserId: "user-admin-1",
      activeTeacherId: null,
      teacherAllowedClasses: [],
      metadataByTenant: {},
      audits: [],
    };
  });

  it("1. provider derivation per host & strict https URL validation (rejects non-https, javascript:, data:)", () => {
    expect(validateAndClassifyLiveUrl("https://www.youtube.com/watch?v=abc123")).toMatchObject({
      ok: true,
      provider: "youtube",
    });
    expect(validateAndClassifyLiveUrl("https://youtu.be/abc123")).toMatchObject({
      ok: true,
      provider: "youtube",
    });
    expect(validateAndClassifyLiveUrl("https://www.facebook.com/madrasa/live")).toMatchObject({
      ok: true,
      provider: "facebook",
    });
    expect(validateAndClassifyLiveUrl("https://fb.watch/xyz987")).toMatchObject({
      ok: true,
      provider: "facebook",
    });
    expect(validateAndClassifyLiveUrl("https://us02web.zoom.us/j/123456789")).toMatchObject({
      ok: true,
      provider: "zoom",
    });
    expect(validateAndClassifyLiveUrl("https://meet.google.com/abc-defg-hij")).toMatchObject({
      ok: true,
      provider: "meet",
    });
    expect(validateAndClassifyLiveUrl("https://meet.jit.si/QawmiDarsRoom")).toMatchObject({
      ok: true,
      provider: "jitsi",
    });
    expect(validateAndClassifyLiveUrl("https://live.example.org/room/1")).toMatchObject({
      ok: true,
      provider: "other",
    });

    // Rejections
    expect(validateAndClassifyLiveUrl("http://zoom.us/j/123").ok).toBe(false);
    expect(validateAndClassifyLiveUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateAndClassifyLiveUrl("data:text/html,<script>alert(1)</script>").ok).toBe(false);
    expect(validateAndClassifyLiveUrl("not-a-url").ok).toBe(false);
  });

  it("2. window derivation in Asia/Dhaka: UPCOMING before -10m, LIVE from start-10m through end+15m grace, PAST afterwards", () => {
    const session = {
      date: "2026-04-01",
      start_time: "10:00", // 600 min
      end_time: "11:00", // 660 min
    };

    // Before start - 10 min (09:49 = 589) -> UPCOMING
    expect(getLiveSessionWindow(session, { date: "2026-04-01", minutes: 589 })).toBe("UPCOMING");
    // Exactly start - 10 min (09:50 = 590) -> LIVE
    expect(getLiveSessionWindow(session, { date: "2026-04-01", minutes: 590 })).toBe("LIVE");
    // Mid-class (10:30 = 630) -> LIVE
    expect(getLiveSessionWindow(session, { date: "2026-04-01", minutes: 630 })).toBe("LIVE");
    // End + 15 min grace (11:15 = 675) -> LIVE
    expect(getLiveSessionWindow(session, { date: "2026-04-01", minutes: 675 })).toBe("LIVE");
    // End + 16 min (11:16 = 676) -> PAST
    expect(getLiveSessionWindow(session, { date: "2026-04-01", minutes: 676 })).toBe("PAST");

    // Different dates
    expect(getLiveSessionWindow(session, { date: "2026-03-31", minutes: 600 })).toBe("UPCOMING");
    expect(getLiveSessionWindow(session, { date: "2026-04-02", minutes: 600 })).toBe("PAST");
  });

  it("3. jamaat isolation in portal loader: session for jamaat B is completely absent from jamaat A's payload", async () => {
    const { createLiveSession, getPortalLiveSessionsForJamaat } = await import(
      "@/app/actions/live-sessions"
    );

    const sA = await createLiveSession({
      title: "মিশকাত দারস",
      jamaat_id: "jamaat-A",
      jamaat_name: "মিশকাত",
      date: "2026-04-01",
      start_time: "09:00",
      end_time: "10:00",
      url: "https://meet.google.com/aaa-bbbb-ccc",
    });
    const sB = await createLiveSession({
      title: "জালালাইন দারস",
      jamaat_id: "jamaat-B",
      jamaat_name: "জালালাইন",
      date: "2026-04-01",
      start_time: "09:00",
      end_time: "10:00",
      url: "https://zoom.us/j/999888777",
    });
    expect(sA.success && sB.success).toBe(true);

    const forA = await getPortalLiveSessionsForJamaat("m-live-a", "jamaat-A");
    expect(forA).toHaveLength(1);
    expect(forA[0].jamaat_id).toBe("jamaat-A");
    expect(forA.some((s) => s.jamaat_id === "jamaat-B")).toBe(false);

    const forNone = await getPortalLiveSessionsForJamaat("m-live-a", null);
    expect(forNone).toHaveLength(0);
  });

  it("4. retention cap enforcement: keeps latest 300 sessions and drops oldest past sessions beyond cap", () => {
    expect(MAX_LIVE_SESSIONS).toBe(300);
    const bulk: LiveSessionRecord[] = Array.from({ length: 315 }, (_, idx) => {
      const year = 2022 + Math.floor(idx / 300);
      const dayOfYear = (idx % 300) + 1;
      const month = Math.min(12, Math.floor((dayOfYear - 1) / 25) + 1);
      const day = Math.min(28, ((dayOfYear - 1) % 25) + 1);
      return {
        id: `live-${idx}`,
        title: `সেশন ${idx}`,
        jamaat_id: "jamaat-A",
        jamaat_name: "মিশকাত",
        teacher_name: "উস্তাদ",
        date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
        start_time: "10:00",
        end_time: "11:00",
        url: "https://meet.google.com/abc-defg-hij",
        provider: "meet",
        created_by: "u1",
        is_active: true,
        created_at: new Date(1700000000000 + idx * 1000).toISOString(),
      };
    });

    const capped = enforceLiveSessionCap(bulk);
    expect(capped).toHaveLength(300);
    expect(capped.some((s) => s.id === "live-314")).toBe(true);
    expect(capped.some((s) => s.id === "live-0")).toBe(false);
  });

  it("5. CRUD round-trip, audit logs, and teacher ownership enforcement (teacher cannot edit/delete another teacher's session)", async () => {
    const { createLiveSession, updateLiveSession, deleteLiveSession } = await import(
      "@/app/actions/live-sessions"
    );

    // Teacher 1 creates a session for their assigned class (jamaat-A)
    stHolder.current.mode = "teacher";
    stHolder.current.activeUserId = "teacher-user-1";
    stHolder.current.activeTeacherId = "teacher-rec-1";
    stHolder.current.teacherAllowedClasses = ["jamaat-A"];

    // Refused for unassigned class jamaat-B
    const wrongClass = await createLiveSession({
      title: "অন্য জামাতের ক্লাস",
      jamaat_id: "jamaat-B",
      jamaat_name: "জালালাইন",
      date: "2026-04-01",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.jit.si/test1",
    });
    expect(wrongClass.error).toContain("নির্ধারিত জামাত");

    // Allowed for assigned class jamaat-A
    const created = await createLiveSession({
      title: "নাহু লাইভ",
      jamaat_id: "jamaat-A",
      jamaat_name: "মিশকাত",
      date: "2026-04-01",
      start_time: "10:00",
      end_time: "11:00",
      url: "https://meet.jit.si/nahu1",
    });
    expect(created.success).toBe(true);
    expect(created.session?.created_by).toBe("teacher-user-1");

    // Teacher 2 tries to edit & delete Teacher 1's session -> REFUSED
    stHolder.current.activeUserId = "teacher-user-2";
    stHolder.current.activeTeacherId = "teacher-rec-2";
    stHolder.current.teacherAllowedClasses = ["jamaat-A"];

    const badEdit = await updateLiveSession(created.session!.id, { title: "হাইজ্যাক" });
    expect(badEdit.error).toContain("নিজের তৈরি");
    const badDel = await deleteLiveSession(created.session!.id);
    expect(badDel.error).toContain("নিজের তৈরি");

    // Teacher 1 edits & deletes their own session -> ALLOWED
    stHolder.current.activeUserId = "teacher-user-1";
    stHolder.current.activeTeacherId = "teacher-rec-1";

    const okEdit = await updateLiveSession(created.session!.id, {
      title: "নাহু লাইভ (আপডেট)",
      url: "https://youtu.be/updated123",
    });
    expect(okEdit.success).toBe(true);
    expect(okEdit.session?.provider).toBe("youtube");

    const okDel = await deleteLiveSession(created.session!.id);
    expect(okDel.success).toBe(true);

    const actions = stHolder.current.audits.map((a) => a.action);
    expect(actions).toEqual([
      "LIVE_SESSION_CREATED",
      "LIVE_SESSION_UPDATED",
      "LIVE_SESSION_DELETED",
    ]);
  });
});
