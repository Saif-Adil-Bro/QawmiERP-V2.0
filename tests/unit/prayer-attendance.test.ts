import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  canTeacherMarkStudentBranch,
  computeClassPrayerSummary,
  computeMissingPrayerAlerts,
  computeStudentPrayerStats,
  groupChildPrayerByDate,
  type PrayerAttendanceRecord,
} from "@/lib/prayer-attendance";

type FakePrayerState = {
  madrasaId: string;
  students: Array<Record<string, any>>;
  prayer_attendance: Array<Record<string, any>>;
  audits: Array<Record<string, any>>;
  teacherContext: any;
  portalChildId: string | null;
  upsertError?: { code?: string; message: string } | null;
};

const holder: { current: FakePrayerState } = {
  current: {
    madrasaId: "m-prayer",
    students: [],
    prayer_attendance: [],
    audits: [],
    teacherContext: null,
    portalChildId: null,
    upsertError: null,
  },
};

function createFakeDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingUpsert: any = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = holder.current;
      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (pendingUpsert && table === "prayer_attendance") {
        if (st.upsertError) {
          return { data: null, error: st.upsertError };
        }
        const items = Array.isArray(pendingUpsert) ? pendingUpsert : [pendingUpsert];
        for (const item of items) {
          const existingIdx = rows.findIndex(
            (r) =>
              r.madrasa_id === item.madrasa_id &&
              r.student_id === item.student_id &&
              r.date === item.date &&
              r.waqt === item.waqt
          );
          if (existingIdx !== -1) {
            rows[existingIdx] = { ...rows[existingIdx], ...item };
          } else {
            rows.push({ id: `pa-${seq++}`, ...item });
          }
        }
        return { data: items, error: null };
      }

      const matched = rows.filter((r) => filters.every((fn) => fn(r)));
      return mode === "single" || mode === "maybeSingle"
        ? { data: matched[0] ?? null, error: null }
        : { data: matched, error: null };
    };

    const builder: any = {
      select: () => builder,
      upsert: (payload: any) => {
        pendingUpsert = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      gte: (col: string, val: any) => {
        filters.push((r) => String(r[col] || "") >= String(val));
        return builder;
      },
      lte: (col: string, val: any) => {
        filters.push((r) => String(r[col] || "") <= String(val));
        return builder;
      },
      order: () => builder,
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table);
    },
  };
}

const fakeDb = createFakeDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({ id: "teacher-1", email: "ustad@test.com" })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => holder.current.madrasaId),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: holder.current.madrasaId,
    userId: "admin-1",
    actorEmail: "admin@test.com",
    actorName: "Admin",
  })),
}));

vi.mock("@/lib/portal/identity", () => ({
  webTeacher: vi.fn(async () => holder.current.teacherContext),
}));

vi.mock("@/lib/portal-data", () => ({
  getPortalStudentData: vi.fn(async () => {
    if (!holder.current.portalChildId) return null;
    return {
      user: { id: "parent-1" },
      madrasaId: holder.current.madrasaId,
      students: [{ id: holder.current.portalChildId }],
      child: { id: holder.current.portalChildId },
      adminClient: fakeDb,
    };
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    holder.current.audits.push(evt);
  }),
}));

describe("FOLLOWUP35 — Congregational Prayer Attendance (জামাতে নামাজের হাজিরা)", () => {
  beforeEach(() => {
    holder.current = {
      madrasaId: "m-prayer",
      students: [
        {
          id: "stu-1",
          madrasa_id: "m-prayer",
          class_id: "cls-1",
          branch_id: "branch-A",
          first_name: "আব্দুল্লাহ",
          last_name: "আলম",
        },
        {
          id: "stu-2",
          madrasa_id: "m-prayer",
          class_id: "cls-1",
          branch_id: "branch-A",
          first_name: "যায়িদ",
          last_name: "হাসান",
        },
        {
          id: "stu-other-branch",
          madrasa_id: "m-prayer",
          class_id: "cls-1",
          branch_id: "branch-B",
          first_name: "উমর",
          last_name: "ফারুক",
        },
      ],
      prayer_attendance: [],
      audits: [],
      teacherContext: {
        i: {
          tenant: "m-prayer",
          user: {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            email: "ustad@test.com",
          },
          db: fakeDb,
          userRow: {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            role: "teacher",
            email: "ustad@test.com",
            full_name: "উস্তাদ করিম",
            branch_id: "branch-A",
            multi_branch_access: false,
          },
          perms: { profile: { primaryRole: "teacher" }, roles: ["teacher"] },
        },
        scope: {
          classes: [{ id: "cls-1", name: "হিফজ বিভাগ" }],
        },
      },
      portalChildId: "stu-1",
      upsertError: null,
    };
  });

  it("1. saves attendance per waqt cleanly and overwrites corrections with PRAYER_ATTENDANCE_CORRECTED audit", async () => {
    const { savePrayerAttendance } = await import("@/app/actions/prayer-attendance");

    // Mark Fajr
    const res1 = await savePrayerAttendance({
      date: "2026-12-02",
      waqt: "fajr",
      classId: "cls-1",
      entries: [
        { studentId: "stu-1", status: "Absent" },
        { studentId: "stu-2", status: "Present" },
      ],
    });
    expect(res1).toMatchObject({ success: true, savedCount: 2, correctedCount: 0 });
    expect(holder.current.prayer_attendance).toHaveLength(2);
    expect(holder.current.audits).toHaveLength(0); // Initial mark is not a correction

    // Mark Maghrib (different waqt -> adds 2 rows, does not overwrite Fajr)
    const res2 = await savePrayerAttendance({
      date: "2026-12-02",
      waqt: "maghrib",
      classId: "cls-1",
      entries: [
        { studentId: "stu-1", status: "Present" },
        { studentId: "stu-2", status: "Leave" },
      ],
    });
    expect(res2).toMatchObject({ success: true, savedCount: 2, correctedCount: 0 });
    expect(holder.current.prayer_attendance).toHaveLength(4);

    // Correct Fajr for stu-1: Absent -> Present (overwrites cleanly, writes audit)
    const res3 = await savePrayerAttendance({
      date: "2026-12-02",
      waqt: "fajr",
      classId: "cls-1",
      entries: [
        { studentId: "stu-1", status: "Present" },
        { studentId: "stu-2", status: "Present" },
      ],
    });
    expect(res3).toMatchObject({ success: true, savedCount: 2, correctedCount: 1 });
    expect(holder.current.prayer_attendance).toHaveLength(4); // No duplicates!
    const fajrStu1 = holder.current.prayer_attendance.find(
      (r) => r.student_id === "stu-1" && r.waqt === "fajr"
    );
    expect(fajrStu1?.status).toBe("Present");

    expect(holder.current.audits).toHaveLength(1);
    expect(holder.current.audits[0]).toMatchObject({
      action: "PRAYER_ATTENDANCE_CORRECTED",
      actorEmail: "ustad@test.com",
      oldValue: [{ student_id: "stu-1", student_name: "আব্দুল্লাহ আলম", status: "Absent" }],
      newValue: [{ student_id: "stu-1", student_name: "আব্দুল্লাহ আলম", status: "Present" }],
    });
  });

  it("2. teacher locked to branch-A CANNOT mark a student belonging to branch-B", async () => {
    expect(
      canTeacherMarkStudentBranch({
        isAdmin: false,
        multiBranchAccess: false,
        teacherBranchId: "branch-A",
        studentBranchId: "branch-B",
      })
    ).toBe(false);

    const { savePrayerAttendance } = await import("@/app/actions/prayer-attendance");
    const res = await savePrayerAttendance({
      date: "2026-12-02",
      waqt: "zuhr",
      classId: "cls-1",
      entries: [{ studentId: "stu-other-branch", status: "Present" }],
    });

    expect("error" in res && res.error).toContain("অন্য শাখার শিক্ষার্থীর");
    expect(holder.current.prayer_attendance).toHaveLength(0);
  });

  it("3. parent portal sees ONLY their own linked child's prayer attendance", async () => {
    holder.current.prayer_attendance = [
      { id: "p1", madrasa_id: "m-prayer", student_id: "stu-1", date: "2026-12-02", waqt: "fajr", status: "Present" },
      { id: "p2", madrasa_id: "m-prayer", student_id: "stu-2", date: "2026-12-02", waqt: "fajr", status: "Absent" },
    ];
    holder.current.portalChildId = "stu-1";

    const { getPortalChildPrayerAttendance } = await import("@/app/actions/prayer-attendance");
    // Even if caller passes stu-2 as requestedStudentId, getPortalStudentData resolves the parent's own child (stu-1)
    const res = await getPortalChildPrayerAttendance("stu-2");

    expect(res.childId).toBe("stu-1");
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].student_id).toBe("stu-1");
  });

  it("4. per-student counts, per-class jamaat rate reconcile exactly, and unmarked day shows as missing (never as present)", () => {
    const classes = [{ id: "cls-1", name: "হিফজ বিভাগ" }];
    const students = [
      { id: "stu-1", first_name: "আব্দুল্লাহ", class_id: "cls-1", class_name: "হিফজ বিভাগ" },
      { id: "stu-2", first_name: "যায়িদ", class_id: "cls-1", class_name: "হিফজ বিভাগ" },
    ];

    // No-marking day -> all 5 waqts reported as UNMARKED missing alerts, 0 present
    const emptyAlerts = computeMissingPrayerAlerts(classes, students, []);
    expect(emptyAlerts).toHaveLength(5);
    expect(emptyAlerts.every((a) => a.status === "UNMARKED" && a.markedCount === 0)).toBe(true);

    const emptyStats = computeStudentPrayerStats(students, []);
    expect(emptyStats[0]).toMatchObject({ present: 0, absent: 0, leave: 0, markedWaqt: 0, jamaatRate: 0 });

    // Marked rows reconcile exactly
    const marked: PrayerAttendanceRecord[] = [
      { student_id: "stu-1", class_id: "cls-1", date: "2026-12-02", waqt: "fajr", status: "Present" },
      { student_id: "stu-1", class_id: "cls-1", date: "2026-12-02", waqt: "zuhr", status: "Present" },
      { student_id: "stu-1", class_id: "cls-1", date: "2026-12-02", waqt: "asr", status: "Absent" },
      { student_id: "stu-2", class_id: "cls-1", date: "2026-12-02", waqt: "fajr", status: "Leave" },
    ];

    const stuStats = computeStudentPrayerStats(students, marked);
    expect(stuStats[0]).toMatchObject({
      studentId: "stu-1",
      present: 2,
      absent: 1,
      leave: 0,
      markedWaqt: 3,
      jamaatRate: 67,
    });
    expect(stuStats[1]).toMatchObject({
      studentId: "stu-2",
      present: 0,
      absent: 0,
      leave: 1,
      markedWaqt: 1,
      jamaatRate: 0,
    });

    const clsSummary = computeClassPrayerSummary(classes, students, marked);
    expect(clsSummary[0]).toMatchObject({
      present: 2,
      absent: 1,
      leave: 1,
      markedWaqt: 4,
      jamaatRate: 50,
    });

    // Missing alerts: fajr is fully marked (2/2), zuhr/asr are PARTIAL (1/2), maghrib/isha are UNMARKED (0/2)
    const alerts = computeMissingPrayerAlerts(classes, students, marked);
    expect(alerts.map((a) => `${a.waqt}:${a.status}`)).toEqual([
      "zuhr:PARTIAL",
      "asr:PARTIAL",
      "maghrib:UNMARKED",
      "isha:UNMARKED",
    ]);

    // Parent summary shows unmarked waqts as null (never Present)
    const childGrouped = groupChildPrayerByDate(marked.filter((m) => m.student_id === "stu-1"));
    expect(childGrouped.days[0].waqts).toEqual({
      fajr: "Present",
      zuhr: "Present",
      asr: "Absent",
      maghrib: null,
      isha: null,
    });
  });

  it("5. writes marked_by as the string UUID from teacherCtx.i.user.id (never the user object)", async () => {
    const expectedUuid = "11111111-2222-4333-8444-555555555555";
    holder.current.teacherContext.i.user = {
      id: expectedUuid,
      email: "ustad@test.com",
      app_metadata: { provider: "email" },
    };

    const { savePrayerAttendance } = await import("@/app/actions/prayer-attendance");
    const res = await savePrayerAttendance({
      date: "2026-12-02",
      waqt: "fajr",
      classId: "cls-1",
      entries: [{ studentId: "stu-1", status: "Present" }],
    });

    expect(res).toMatchObject({ success: true, savedCount: 1 });
    expect(holder.current.prayer_attendance).toHaveLength(1);
    const row = holder.current.prayer_attendance[0];
    expect(typeof row.marked_by).toBe("string");
    expect(row.marked_by).toBe(expectedUuid);
  });

  it("6. returns plain Bengali error without leaking raw Postgres error text on DB failure", async () => {
    holder.current.upsertError = {
      code: "22P02",
      message: 'invalid input syntax for type uuid: {"id":"leak","email":"secret@test.com"}',
    };
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const { savePrayerAttendance } = await import("@/app/actions/prayer-attendance");
      const res = await savePrayerAttendance({
        date: "2026-12-02",
        waqt: "isha",
        classId: "cls-1",
        entries: [{ studentId: "stu-1", status: "Present" }],
      });

      expect("error" in res).toBe(true);
      if ("error" in res) {
        expect(res.error).toBe("নামাজের হাজিরা সংরক্ষণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।");
        expect(res.error).not.toContain("invalid input syntax");
        expect(res.error).not.toContain("secret@test.com");
      }
      expect(errSpy).toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });
});
