import { createAdminClient } from "@/lib/supabase/admin";
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { getMadrasaNotificationSettings } from "@/lib/notifications/settings";
import { isFcmConfigured } from "@/lib/notifications/fcm";
import { loadTokenOwners, type TokenOwner } from "@/lib/notifications/broadcast";
import { studentRoles } from "@/lib/portal/rules";
import { toDhakaDateString } from "@/lib/date-utils";

/**
 * Guardian push when a student's attendance is marked (Present / Absent /
 * Late). Wired into every attendance entry path: web saveAttendance
 * (dashboard + teacher portal bulk), mobile bulk, and mobile single
 * create/update.
 *
 * Fail-soft everywhere: no FCM env, push disabled in madrasa settings, no
 * registered devices, or any lookup error => quietly skip; the attendance
 * save itself is never blocked or failed by push.
 *
 * Dedup: only status CHANGES notify (previousStatus !== status), so
 * re-saving the same register never spams guardians. Leave never notifies
 * (approved leave / holiday auto-mark is already known), and entries older
 * than yesterday (backfill/corrections) never notify.
 *
 * Payload rule: student name + status + date only — no OTP, no notes, no
 * confidential fields. Recipients are only guardians linked to that exact
 * student (token row student_id, or guardian user row student_id).
 */

export const ATTENDANCE_MARKED_EVENT = "attendance.marked";

export interface AttendancePushEntry {
  studentId: string;
  status: string;
  /** Status before this save; null/undefined = first entry for the day. */
  previousStatus?: string | null;
}

export interface AttendancePushInput {
  madrasaId: string;
  date: string; // YYYY-MM-DD
  entries: AttendancePushEntry[];
  actorId?: string | null;
}

export interface AttendancePushSummary {
  attempted: number;
  delivered: number;
  skipped?: string;
}

const NOTIFY_STATUSES = new Set(["Present", "Absent", "Late"]);
const CONCURRENCY = 10;

const STATUS_BN: Record<string, string> = {
  Present: "উপস্থিত হয়েছেন",
  Absent: "অনুপস্থিত আছেন",
  Late: "দেরিতে উপস্থিত হয়েছেন",
};

export function toBanglaDigits(value: string): string {
  return value.replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[Number(d)]);
}

/** Only today/yesterday (Dhaka) entries notify; older backfill stays quiet. */
export function isAttendancePushDateEligible(
  date: string,
  today: string = toDhakaDateString(),
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !today) return false;
  const diffDays = Math.floor(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000,
  );
  return diffDays >= 0 && diffDays <= 1;
}

/**
 * Entries that should notify: Present/Absent/Late whose status actually
 * changed. Duplicate student rows collapse to the last one.
 */
export function selectChangedAttendanceEntries(
  entries: AttendancePushEntry[],
): AttendancePushEntry[] {
  const byStudent = new Map<string, AttendancePushEntry>();
  for (const e of entries || []) {
    const studentId = String(e?.studentId || "").trim();
    const status = String(e?.status || "").trim();
    if (!studentId || !status) continue;
    byStudent.set(studentId, { studentId, status, previousStatus: e.previousStatus ?? null });
  }
  return [...byStudent.values()].filter(
    (e) => NOTIFY_STATUSES.has(e.status) && e.previousStatus !== e.status,
  );
}

export function buildAttendancePushMessage(input: {
  studentName?: string | null;
  status: string;
  date: string;
}): { subject: string; body: string } {
  const name = String(input.studentName || "").trim() || "আপনার সন্তান";
  const [y, m, d] = input.date.split("-");
  const dateBn = toBanglaDigits(`${d}/${m}/${y}`);
  const statusBn = STATUS_BN[input.status] || input.status;
  return {
    subject: "হাজিরার খবর",
    body: `${name} ${dateBn} তারিখে ${statusBn}।`,
  };
}

export interface AttendancePushRecipient {
  studentId: string;
  status: string;
  userId: string | null;
}

/**
 * Linked guardians only: a token owner qualifies for a student when the
 * token row itself carries that student_id, or the owner's user row is a
 * guardian/student role linked to that student. One recipient per
 * (student, user) so a guardian with two children gets one push per child,
 * never two pushes for the same child.
 */
export function buildAttendancePushRecipients(
  changed: AttendancePushEntry[],
  owners: TokenOwner[],
  roleByUser: Map<string, { role: string; studentId: string | null }>,
): AttendancePushRecipient[] {
  const recipients: AttendancePushRecipient[] = [];
  const seen = new Set<string>();
  for (const entry of changed) {
    for (const owner of owners) {
      let linked = false;
      if (owner.studentId && owner.studentId === entry.studentId) {
        // Token registered for this student; if it also has a user row, that
        // user must be a guardian/student of this madrasa (roleByUser is
        // madrasa-scoped) — a teacher device never gets guardian push.
        if (!owner.userId) linked = true;
        else {
          const info = roleByUser.get(owner.userId);
          linked = Boolean(info && studentRoles.includes(info.role));
        }
      } else if (owner.userId) {
        const info = roleByUser.get(owner.userId);
        linked = Boolean(
          info && studentRoles.includes(info.role) && info.studentId === entry.studentId,
        );
      }
      if (!linked) continue;
      const key = `${entry.studentId}:${owner.userId || "student-token"}`;
      if (seen.has(key)) continue;
      seen.add(key);
      recipients.push({ studentId: entry.studentId, status: entry.status, userId: owner.userId });
    }
  }
  return recipients;
}

export async function notifyAttendanceGuardians(
  input: AttendancePushInput,
): Promise<AttendancePushSummary> {
  try {
    if (!input.madrasaId) return { attempted: 0, delivered: 0, skipped: "no-madrasa" };
    if (!isAttendancePushDateEligible(input.date)) {
      return { attempted: 0, delivered: 0, skipped: "date-not-eligible" };
    }
    const changed = selectChangedAttendanceEntries(input.entries);
    if (changed.length === 0) {
      return { attempted: 0, delivered: 0, skipped: "no-status-change" };
    }
    // No Firebase service account yet -> skip before any DB/queue writes.
    if (!isFcmConfigured()) {
      console.warn(
        "[attendance-push] skipped: FCM_SERVICE_ACCOUNT_JSON not configured in this environment",
      );
      return { attempted: 0, delivered: 0, skipped: "fcm-not-configured" };
    }
    const { settings } = await getMadrasaNotificationSettings(input.madrasaId);
    if (settings.enabledChannels.push === false) {
      return { attempted: 0, delivered: 0, skipped: "push-disabled" };
    }

    const owners = await loadTokenOwners(input.madrasaId);
    if (owners.length === 0) {
      console.warn("[attendance-push] skipped: no registered device tokens for madrasa");
      return { attempted: 0, delivered: 0, skipped: "no-device-tokens" };
    }

    const admin = await createAdminClient();
    const userIds = [...new Set(owners.map((o) => o.userId).filter(Boolean))] as string[];
    const roleByUser = new Map<string, { role: string; studentId: string | null }>();
    if (userIds.length > 0) {
      const { data: users } = await admin
        .from("users")
        .select("id, role, student_id")
        .eq("madrasa_id", input.madrasaId)
        .in("id", userIds.slice(0, 1000));
      for (const u of users || []) {
        roleByUser.set(String(u.id), {
          role: String(u.role || ""),
          studentId: u.student_id ? String(u.student_id) : null,
        });
      }
    }

    const recipients = buildAttendancePushRecipients(changed, owners, roleByUser);
    if (recipients.length === 0) {
      return { attempted: 0, delivered: 0, skipped: "no-linked-guardian" };
    }

    const studentIds = [...new Set(recipients.map((r) => r.studentId))];
    const nameByStudent = new Map<string, string>();
    const { data: students } = await admin
      .from("students")
      .select("id, first_name, last_name")
      .eq("madrasa_id", input.madrasaId)
      .in("id", studentIds);
    for (const s of students || []) {
      const name = [s.first_name, s.last_name].filter(Boolean).join(" ").trim();
      if (name) nameByStudent.set(String(s.id), name);
    }

    let delivered = 0;
    for (let i = 0; i < recipients.length; i += CONCURRENCY) {
      const chunk = recipients.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        chunk.map((r) => {
          const msg = buildAttendancePushMessage({
            studentName: nameByStudent.get(r.studentId),
            status: r.status,
            date: input.date,
          });
          return dispatchNotification(ATTENDANCE_MARKED_EVENT, {
            madrasaId: input.madrasaId,
            recipientUserId: r.userId,
            recipientStudentId: r.studentId,
            subject: msg.subject,
            body: msg.body,
            channels: ["push"],
            maxAttempts: 1,
            actorId: input.actorId || null,
            metadata: {
              studentId: r.studentId,
              date: input.date,
              status: r.status,
              link: "/portal/attendance",
            },
          }).catch(() => null);
        }),
      );
      delivered += results.filter((r) => r?.ok).length;
    }
    console.info(
      `[attendance-push] date=${input.date} changed=${changed.length} attempted=${recipients.length} delivered=${delivered}`,
    );
    return { attempted: recipients.length, delivered };
  } catch (err) {
    console.warn("[attendance-push] failed (attendance save unaffected):", err);
    return { attempted: 0, delivered: 0, skipped: "error" };
  }
}
