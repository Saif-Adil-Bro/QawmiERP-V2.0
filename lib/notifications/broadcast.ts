import { createAdminClient } from "@/lib/supabase/admin";
import { getStructuredMadrasaSetting } from "@/lib/structured-config";
import { dispatchNotification } from "@/lib/notifications/orchestrator";
import { getMadrasaNotificationSettings } from "@/lib/notifications/settings";
import { isFcmConfigured } from "@/lib/notifications/fcm";
import { studentRoles, teacherRoles } from "@/lib/portal/rules";

/**
 * Guardian/teacher push broadcast for notice-publish and result-publish
 * (Batch B). Follows the existing orchestrator pattern: one
 * dispatchNotification per recipient, push channel only — a broadcast must
 * never fall through to paid SMS/WhatsApp for everyone when push is off.
 *
 * Fail-soft everywhere: no FCM env, push disabled in madrasa settings, no
 * registered devices, or any lookup error => quietly skip; the notice/result
 * publish itself is never blocked or failed by push.
 *
 * Payload rule: title/body/metadata carry no OTP, no marks, no money amounts
 * and no confidential fields — only the event, ids and a portal link so the
 * app can deep-link after login.
 */

export const NOTICE_PUBLISHED_EVENT = "notice.published";
export const RESULT_PUBLISHED_EVENT = "exam.result_published";

export type BroadcastAudience = "guardians" | "teachers" | "all";

export interface BroadcastPushInput {
  madrasaId: string;
  event: string;
  subject: string;
  body: string;
  audience: BroadcastAudience;
  /** Notice only: restrict guardians to students of this class (jamaat). */
  classId?: string | null;
  actorId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface BroadcastPushSummary {
  attempted: number;
  delivered: number;
  skipped?: string;
}

const MAX_RECIPIENTS = 1000;
const CONCURRENCY = 10;

export interface TokenOwner {
  userId: string | null;
  studentId: string | null;
}

export async function loadTokenOwners(madrasaId: string): Promise<TokenOwner[]> {
  try {
    const admin = await createAdminClient();
    const { data, error } = await admin
      .from("notification_device_tokens")
      .select("user_id, student_id")
      .eq("madrasa_id", madrasaId)
      .eq("is_active", true)
      .limit(MAX_RECIPIENTS);
    if (!error && Array.isArray(data) && data.length > 0) {
      return data.map((r: any) => ({
        userId: r.user_id ? String(r.user_id) : null,
        studentId: r.student_id ? String(r.student_id) : null,
      }));
    }
  } catch {
    // fall through to fallback store
  }
  try {
    const fb = await getStructuredMadrasaSetting<any[]>(
      madrasaId,
      "notifications",
      "notification_device_tokens",
    );
    const list = Array.isArray(fb.value) ? fb.value : [];
    return list
      .filter((t: any) => t && t.is_active !== false)
      .slice(0, MAX_RECIPIENTS)
      .map((t: any) => ({
        userId: t.user_id ? String(t.user_id) : null,
        studentId: t.student_id ? String(t.student_id) : null,
      }));
  } catch {
    return [];
  }
}

export async function broadcastPushNotification(
  input: BroadcastPushInput,
): Promise<BroadcastPushSummary> {
  try {
    if (!input.madrasaId) return { attempted: 0, delivered: 0, skipped: "no-madrasa" };
    // No Firebase service account yet -> skip before any DB/queue writes.
    if (!isFcmConfigured()) {
      return { attempted: 0, delivered: 0, skipped: "fcm-not-configured" };
    }
    const { settings } = await getMadrasaNotificationSettings(input.madrasaId);
    if (settings.enabledChannels.push === false) {
      return { attempted: 0, delivered: 0, skipped: "push-disabled" };
    }

    const owners = await loadTokenOwners(input.madrasaId);
    if (owners.length === 0) {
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
        .in("id", userIds.slice(0, MAX_RECIPIENTS));
      for (const u of users || []) {
        roleByUser.set(String(u.id), {
          role: String(u.role || ""),
          studentId: u.student_id ? String(u.student_id) : null,
        });
      }
    }

    let classStudentIds: Set<string> | null = null;
    if (input.classId) {
      const { data: classStudents } = await admin
        .from("students")
        .select("id")
        .eq("madrasa_id", input.madrasaId)
        .eq("class_id", input.classId)
        .limit(2000);
      classStudentIds = new Set((classStudents || []).map((s: any) => String(s.id)));
    }

    const wantedRoles =
      input.audience === "teachers"
        ? teacherRoles
        : input.audience === "guardians"
          ? studentRoles
          : [...studentRoles, ...teacherRoles];

    const recipients = new Map<string, TokenOwner>();
    for (const owner of owners) {
      const key = owner.userId || (owner.studentId ? `student:${owner.studentId}` : "");
      if (!key || recipients.has(key)) continue;
      if (owner.userId) {
        const info = roleByUser.get(owner.userId);
        // Unknown / other-tenant user rows never receive a broadcast.
        if (!info || !wantedRoles.includes(info.role)) continue;
        if (classStudentIds && studentRoles.includes(info.role)) {
          const linked = info.studentId || owner.studentId;
          if (!linked || !classStudentIds.has(linked)) continue;
        }
      } else if (input.audience === "teachers") {
        continue; // student-only token rows are guardians, never teachers
      } else if (classStudentIds && owner.studentId && !classStudentIds.has(owner.studentId)) {
        continue;
      }
      recipients.set(key, owner);
      if (recipients.size >= MAX_RECIPIENTS) break;
    }

    const list = [...recipients.values()];
    let delivered = 0;
    for (let i = 0; i < list.length; i += CONCURRENCY) {
      const chunk = list.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        chunk.map((owner) =>
          dispatchNotification(input.event, {
            madrasaId: input.madrasaId,
            recipientUserId: owner.userId,
            recipientStudentId: owner.studentId,
            subject: input.subject,
            body: input.body,
            channels: ["push"],
            maxAttempts: 1,
            actorId: input.actorId || null,
            metadata: input.metadata || {},
          }).catch(() => null),
        ),
      );
      delivered += results.filter((r) => r?.ok).length;
    }
    return { attempted: list.length, delivered };
  } catch {
    return { attempted: 0, delivered: 0, skipped: "error" };
  }
}
