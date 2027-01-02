import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  tokenRows: [] as any[],
  userRows: [] as any[],
  studentRows: [] as any[],
  dispatch: vi.fn(),
  settings: { enabledChannels: { push: true } } as any,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: async () => ({
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        limit: async () => ({
          data: table === "notification_device_tokens" ? m.tokenRows : [],
          error: null,
        }),
        then: (resolve: any) =>
          resolve({
            data:
              table === "users"
                ? m.userRows
                : table === "students"
                  ? m.studentRows
                  : [],
            error: null,
          }),
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/structured-config", () => ({
  getStructuredMadrasaSetting: async () => ({
    found: false,
    value: null,
    source: "fallback",
  }),
  saveStructuredMadrasaSetting: async () => ({ ok: true, storage: "fallback" }),
}));
vi.mock("@/lib/notifications/orchestrator", () => ({
  dispatchNotification: m.dispatch,
}));
vi.mock("@/lib/notifications/settings", () => ({
  getMadrasaNotificationSettings: async () => ({
    settings: m.settings,
    found: true,
    source: "sql",
  }),
}));

import {
  ATTENDANCE_MARKED_EVENT,
  buildAttendancePushMessage,
  buildAttendancePushRecipients,
  isAttendancePushDateEligible,
  notifyAttendanceGuardians,
  selectChangedAttendanceEntries,
} from "@/lib/notifications/attendance-push";
import { toDhakaDateString } from "@/lib/date-utils";

const TODAY = toDhakaDateString();

beforeEach(() => {
  vi.resetAllMocks();
  m.tokenRows = [];
  m.userRows = [];
  m.studentRows = [];
  m.settings = { enabledChannels: { push: true } };
  m.dispatch.mockResolvedValue({ ok: true });
  process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({
    type: "service_account",
    project_id: "qawmierp-test",
    client_email: "fcm@qawmierp-test.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
  });
});

describe("attendance guardian push selection", () => {
  it("notifies only on status change, never Leave or unchanged re-save", () => {
    const changed = selectChangedAttendanceEntries([
      { studentId: "s1", status: "Present", previousStatus: null },
      { studentId: "s2", status: "Absent", previousStatus: "Absent" },
      { studentId: "s3", status: "Late", previousStatus: "Present" },
      { studentId: "s4", status: "Leave", previousStatus: null },
      { studentId: "s5", status: "Present", previousStatus: "Leave" },
    ]);
    expect(changed.map((e) => e.studentId)).toEqual(["s1", "s3", "s5"]);
  });

  it("only today/yesterday entries are eligible", () => {
    expect(isAttendancePushDateEligible("2027-01-02", "2027-01-02")).toBe(true);
    expect(isAttendancePushDateEligible("2027-01-01", "2027-01-02")).toBe(true);
    expect(isAttendancePushDateEligible("2026-12-31", "2027-01-02")).toBe(false);
    expect(isAttendancePushDateEligible("2027-01-03", "2027-01-02")).toBe(false);
  });

  it("builds a Bengali message with name, date and status", () => {
    const msg = buildAttendancePushMessage({
      studentName: "আহমাদ আব্দুল্লাহ",
      status: "Absent",
      date: "2027-01-02",
    });
    expect(msg.subject).toBe("হাজিরার খবর");
    expect(msg.body).toContain("আহমাদ আব্দুল্লাহ");
    expect(msg.body).toContain("০২/০১/২০২৭");
    expect(msg.body).toContain("অনুপস্থিত");
    expect(
      buildAttendancePushMessage({ studentName: "x", status: "Late", date: "2027-01-02" }).body,
    ).toContain("দেরিতে উপস্থিত");
  });

  it("recipients are linked guardians only, one per child", () => {
    const roleByUser = new Map([
      ["g1", { role: "guardian", studentId: "s1" }],
      ["g2", { role: "parent", studentId: "s2" }],
      ["t1", { role: "teacher", studentId: null }],
    ]);
    const recipients = buildAttendancePushRecipients(
      [
        { studentId: "s1", status: "Present", previousStatus: null },
        { studentId: "s2", status: "Absent", previousStatus: null },
      ],
      [
        { userId: "g1", studentId: null },
        { userId: "g1", studentId: "s1" },
        { userId: "g2", studentId: null },
        { userId: "t1", studentId: "s1" },
        { userId: null, studentId: "s2" },
        { userId: "unknown", studentId: "s1" },
      ],
      roleByUser,
    );
    expect(recipients).toEqual([
      { studentId: "s1", status: "Present", userId: "g1" },
      { studentId: "s2", status: "Absent", userId: "g2" },
      { studentId: "s2", status: "Absent", userId: null },
    ]);
  });
});

describe("notifyAttendanceGuardians", () => {
  it("dispatches push-only to the linked guardian with Bengali body", async () => {
    m.tokenRows = [{ user_id: "g1", student_id: null }];
    m.userRows = [{ id: "g1", role: "guardian", student_id: "s1" }];
    m.studentRows = [{ id: "s1", first_name: "আহমাদ", last_name: "আব্দুল্লাহ" }];

    const summary = await notifyAttendanceGuardians({
      madrasaId: "mad-1",
      date: TODAY,
      entries: [{ studentId: "s1", status: "Present", previousStatus: null }],
    });

    expect(summary).toEqual({ attempted: 1, delivered: 1 });
    expect(m.dispatch).toHaveBeenCalledTimes(1);
    const [event, payload] = m.dispatch.mock.calls[0];
    expect(event).toBe(ATTENDANCE_MARKED_EVENT);
    expect(payload.channels).toEqual(["push"]);
    expect(payload.recipientUserId).toBe("g1");
    expect(payload.recipientStudentId).toBe("s1");
    expect(payload.body).toContain("আহমাদ আব্দুল্লাহ");
    expect(payload.body).toContain("উপস্থিত হয়েছেন");
  });

  it("re-saving the same status sends nothing", async () => {
    m.tokenRows = [{ user_id: "g1", student_id: "s1" }];
    m.userRows = [{ id: "g1", role: "guardian", student_id: "s1" }];
    const summary = await notifyAttendanceGuardians({
      madrasaId: "mad-1",
      date: TODAY,
      entries: [{ studentId: "s1", status: "Present", previousStatus: "Present" }],
    });
    expect(summary.skipped).toBe("no-status-change");
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it("fail-soft when FCM env is missing: skips, never throws", async () => {
    delete process.env.FCM_SERVICE_ACCOUNT_JSON;
    const summary = await notifyAttendanceGuardians({
      madrasaId: "mad-1",
      date: TODAY,
      entries: [{ studentId: "s1", status: "Absent", previousStatus: null }],
    });
    expect(summary.skipped).toBe("fcm-not-configured");
    expect(m.dispatch).not.toHaveBeenCalled();
  });

  it("fail-soft when no device tokens are registered", async () => {
    const summary = await notifyAttendanceGuardians({
      madrasaId: "mad-1",
      date: TODAY,
      entries: [{ studentId: "s1", status: "Absent", previousStatus: null }],
    });
    expect(summary.skipped).toBe("no-device-tokens");
    expect(m.dispatch).not.toHaveBeenCalled();
  });
});

describe("attendance entry paths are wired", () => {
  const root = process.cwd();
  const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

  it("web action, mobile bulk and mobile single all notify guardians", () => {
    expect(read("app/actions/attendance.ts")).toContain("notifyAttendanceGuardians");
    expect(read("app/api/mobile/attendance/bulk/route.ts")).toContain(
      "notifyAttendanceGuardians",
    );
    expect(read("app/api/mobile/attendance/route.ts")).toContain(
      "notifyAttendanceGuardians",
    );
    expect(read("app/api/mobile/attendance/[id]/route.ts")).toContain(
      "notifyAttendanceGuardians",
    );
  });
});
