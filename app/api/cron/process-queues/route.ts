import { NextResponse } from "next/server";
import { authorizeCronRequest, resolveCronTenant, runTrackedCronJob } from "@/lib/automation/cron-auth";
import {
  hasPendingNotificationQueueItems,
  processNotificationQueue,
} from "@/lib/notifications/orchestrator";
import {
  hasPendingWebhookDeliveries,
  retryPendingWebhookDeliveries,
} from "@/lib/webhooks/dispatcher";

// Next.js যেন কোনো প্ল্যাটফর্মে (Vercel/Railway) cron রিকোয়েস্ট ক্যাশ না করে
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handle(req: Request) {
  const auth = await authorizeCronRequest(req);
  if (!auth.ok) return auth.response;

  let body: any = {};
  if (req.method === "POST") {
    body = await req.json().catch(() => ({}));
  }
  const { searchParams } = new URL(req.url);
  const madrasaId = resolveCronTenant(auth, body.madrasaId || searchParams.get("madrasaId") || null);
  const limit = Math.min(200, Math.max(1, Number(body.limit || searchParams.get("limit") || 50)));

  const [hasNotifs, hasWebhooks] = await Promise.all([
    hasPendingNotificationQueueItems(madrasaId || undefined),
    hasPendingWebhookDeliveries(madrasaId || undefined),
  ]);

  if (!hasNotifs && !hasWebhooks) {
    const emptyNotifications = { processed: 0, sent: 0, retrying: 0, failed: 0, source: "sql" as const };
    const emptyWebhooks = { processed: 0, delivered: 0, retrying: 0, failed: 0, source: "sql" as const };
    return NextResponse.json({
      ok: true,
      jobKey: "process_queues",
      status: "SUCCESS",
      durationMs: 0,
      processedCount: 0,
      successCount: 0,
      failedCount: 0,
      skippedEmpty: true,
      summary: {
        notifications: emptyNotifications,
        webhooks: emptyWebhooks,
      },
      notifications: emptyNotifications,
      webhooks: emptyWebhooks,
    });
  }

  const tracked = await runTrackedCronJob("process_queues", madrasaId, "cron", async () => {
    const [notifications, webhooks] = await Promise.all([
      hasNotifs
        ? processNotificationQueue(limit, madrasaId || undefined)
        : Promise.resolve({ processed: 0, sent: 0, retrying: 0, failed: 0, source: "sql" as const }),
      hasWebhooks
        ? retryPendingWebhookDeliveries(limit, madrasaId || undefined)
        : Promise.resolve({ processed: 0, delivered: 0, retrying: 0, failed: 0, source: "sql" as const }),
    ]);

    return {
      processedCount: notifications.processed + webhooks.processed,
      successCount: notifications.sent + webhooks.delivered,
      failedCount: notifications.failed + webhooks.failed,
      summary: {
        notifications,
        webhooks,
      },
    };
  });

  return NextResponse.json({
    ...tracked,
    notifications: (tracked.summary as any)?.notifications || null,
    webhooks: (tracked.summary as any)?.webhooks || null,
  });
}

export async function GET(req: Request) {
  return handle(req);
}

export async function POST(req: Request) {
  return handle(req);
}
