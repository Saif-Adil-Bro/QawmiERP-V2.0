import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess, parsePagination } from "@/lib/mobile-api";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";

export const dynamic = "force-dynamic";

/**
 * Portal (teacher/guardian/student) allowlist. Doubt => excluded: PAYMENT,
 * FINANCE, INVENTORY, ADMISSION, SYSTEM, early-warning and anything unknown are
 * never shown to portal users. Admin/staff behaviour is unchanged.
 */
const PORTAL_NOTIFICATION_CATEGORIES: ReadonlySet<string> = new Set([
  "NOTICE",
  "ANNOUNCEMENT",
  "HOLIDAY",
]);
const PORTAL_PUBLIC_FIELDS = [
  "id",
  "category",
  "title",
  "description",
  "timestamp",
  "created_at",
  "severity",
] as const;
const RECIPIENT_KEYS = [
  "recipient",
  "recipient_id",
  "recipient_user_id",
  "recipient_ids",
  "recipients",
  "student_id",
  "user_id",
  "target_user_id",
];

function targetsOtherUser(n: any, userId: string) {
  for (const src of [n, n?.metadata]) {
    if (!src || typeof src !== "object") continue;
    for (const k of RECIPIENT_KEYS) {
      const v = src[k];
      if (v === undefined || v === null || v === "") continue;
      const list = Array.isArray(v) ? v.map(String) : [String(v)];
      if (!list.includes(userId)) return true;
    }
  }
  return false;
}

function portalVisible(n: any, userId: string) {
  if (!n || n.id === undefined || n.id === null) return false;
  if (!PORTAL_NOTIFICATION_CATEGORIES.has(String(n.category || "").toUpperCase())) return false;
  return !targetsOtherUser(n, userId);
}

function portalProject(n: any) {
  const out: Record<string, unknown> = {};
  for (const k of PORTAL_PUBLIC_FIELDS) if (n[k] !== undefined) out[k] = n[k];
  return out;
}

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  const { page, limit } = parsePagination(req);
  const store = await getMadrasaMetadata(auth.ctx.madrasaId);
  const rawNotifs: any[] = Array.isArray(store.system_notifications)
    ? store.system_notifications
    : [];
  const portal = auth.ctx.isPortalUser;
  const allNotifs = portal
    ? rawNotifs.filter((n) => portalVisible(n, auth.ctx.userId))
    : rawNotifs;
  const readIds = new Set<string>(
    Array.isArray(store.notification_read_ids?.[auth.ctx.userId])
      ? store.notification_read_ids[auth.ctx.userId]
      : []
  );

  const enriched = allNotifs.map((n) => ({
    ...(portal ? portalProject(n) : n),
    // n.is_read is a single global flag (admin web list); honouring it
    // for portal users marked everyone's notifications read. Portal
    // read state is per-user via notification_read_ids only.
    is_read: portal
      ? readIds.has(String(n.id))
      : readIds.has(String(n.id)) || Boolean(n.is_read),
  }));

  const total = enriched.length;
  const start = (page - 1) * limit;
  const paged = enriched.slice(start, start + limit);
  const unreadCount = enriched.filter((n) => !n.is_read).length;

  return mobileSuccess(
    paged,
    "Success",
    { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)), unread_count: unreadCount },
    200,
    req
  );
}

export async function PATCH(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
    allowPortalRoles: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const store = await getMadrasaMetadata(auth.ctx.madrasaId);
    if (!store.notification_read_ids) store.notification_read_ids = {};
    const current: string[] = Array.isArray(store.notification_read_ids[auth.ctx.userId])
      ? store.notification_read_ids[auth.ctx.userId]
      : [];

    if (body.mark_all) {
      const visible: any[] = (store.system_notifications || []).filter(
        (n: any) => !auth.ctx.isPortalUser || portalVisible(n, auth.ctx.userId)
      );
      const allIds = visible.map((n: any) => String(n.id));
      store.notification_read_ids[auth.ctx.userId] = Array.from(new Set([...current, ...allIds]));
    } else if (body.notification_id) {
      if (auth.ctx.isPortalUser) {
        const target = (store.system_notifications || []).find(
          (n: any) => String(n?.id) === String(body.notification_id)
        );
        if (!target || !portalVisible(target, auth.ctx.userId)) {
          return mobileError("নোটিফিকেশন পাওয়া যায়নি।", 404, "NOT_FOUND");
        }
      }
      store.notification_read_ids[auth.ctx.userId] = Array.from(
        new Set([...current, String(body.notification_id)])
      );
    } else {
      return mobileError("notification_id বা mark_all: true আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    await saveMadrasaMetadata(auth.ctx.madrasaId, store);
    return mobileSuccess({ updated: true }, "নোটিফিকেশন আপডেট হয়েছে।");
  } catch {
    return mobileError("সার্ভার ত্রুটি হয়েছে।", 500, "INTERNAL_ERROR");
  }
}
