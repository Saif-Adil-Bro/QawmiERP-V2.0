import type { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import {
  fundraisingCreatePermissions,
  fundraisingDeletePermissions,
  fundraisingEditPermissions,
} from "@/lib/finance/access";
import { logAuditEvent } from "@/lib/audit-log";
import { getMadrasaMetadata } from "@/lib/sessions";
import { collectionSnapshot, replaceSources } from "./funds";

const VALID_MAHFIL_STATUSES = new Set(["UPCOMING", "ONGOING", "COMPLETED", "ARCHIVED"]);

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const dt = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === value;
}

// The generic metadata CRUD uses a different precedence for the two legacy stores and
// replaces entire documents. Only edit event headings here; accounting has its own RPC.
export async function mobileMahfil(req: NextRequest, id?: string) {
  const method = req.method;
  const requiredPermissions =
    method === "POST"
      ? fundraisingCreatePermissions
      : method === "PATCH" || method === "PUT"
        ? fundraisingEditPermissions
        : method === "DELETE"
          ? fundraisingDeletePermissions
          : undefined;
  const auth = await authenticateMobileRequest(req, {
    module:
      method === "DELETE"
        ? "fundraisingDelete"
        : method === "PATCH" || method === "PUT"
          ? "fundraisingEdit"
          : method === "POST"
            ? "fundraising"
            : "fundraisingRead",
    requireWrite: method !== "GET",
    allowPortalRoles: false,
    requiredPermissions,
  });
  if (!auth.ok) return auth.response;
  try {
    const tenant = auth.ctx.madrasaId,
      meta = await getMadrasaMetadata(tenant, true);
    const events: any[] = meta.mahfils || [];
    const target = id ? events.find((m) => m.id === id) : undefined;
    if (id && !target) return mobileError("Event not found", 404, "NOT_FOUND");
    if (method === "GET") {
      if (target) return mobileSuccess(target, "Success", undefined, 200, req);
      const { page, limit, from, to, search } = parsePagination(req);
      const list = events.filter((m) =>
        `${m.title} ${m.venue} ${m.status}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      );
      return mobileSuccess(
        list.slice(from, to + 1),
        "Success",
        {
          page,
          limit,
          total: list.length,
          totalPages: Math.ceil(list.length / limit),
        },
        200,
        req,
      );
    }
    const before = collectionSnapshot(meta, "mahfils");
    if (method === "DELETE") {
      if (
        target.settlement ||
        target.settlements?.length ||
        target.transactions?.length ||
        target.receipt_books?.length
      )
        return mobileError(
          "An event with books cannot be deleted here",
          409,
          "EVENT_HAS_BOOKS",
        );
      meta.mahfils = events.filter((m) => m !== target);
      await replaceSources(tenant, before, meta);
      await logAuditEvent({
        madrasaId: tenant,
        actorId: auth.ctx.userId,
        module: "fundraising",
        action: "MAHFIL_DELETED",
        entityType: "mahfil",
        entityId: target.id,
        entityLabel: target.title,
        summary: `মাহফিল মুছে ফেলা হয়েছে: ${target.title || target.id}`,
        metadata: { channel: "mobile" },
        severity: "WARNING",
      }).catch(() => {});
      return mobileSuccess(
        { id, deleted: true },
        "Deleted successfully",
        undefined,
        200,
        req,
      );
    }
    const body = await req.json();
    const allowed = [
      "title",
      "year",
      "hijri_year",
      "start_date",
      "end_date",
      "venue",
      "president",
      "host",
      "target_budget",
      "status",
      "notes",
    ];
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some((k) => !allowed.includes(k))
    )
      return mobileError(
        "Send event header fields only; use the settlement workflow for vouchers",
        400,
        "INVALID_EVENT_FIELDS",
      );
    if (!id && (typeof body.title !== "string" || !body.title.trim()))
      return mobileError("Title required", 400, "INVALID_TITLE");
    if (body.title !== undefined && (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200))
      return mobileError("মাহফিলের সঠিক শিরোনাম দিন।", 400, "INVALID_TITLE");
    if (body.status !== undefined) {
      const st = String(body.status).trim().toUpperCase();
      if (!VALID_MAHFIL_STATUSES.has(st)) {
        return mobileError(
          "অবৈধ মাহফিল স্ট্যাটাস (UPCOMING, ONGOING, COMPLETED বা ARCHIVED হতে হবে)।",
          400,
          "INVALID_STATUS",
        );
      }
      body.status = st;
    }
    if (body.target_budget !== undefined && body.target_budget !== null) {
      const budget = Number(body.target_budget);
      if (!Number.isFinite(budget) || budget < 0 || budget > 1_000_000_000) {
        return mobileError("লক্ষ্যমাত্রা বাজেট সঠিক নয়।", 400, "INVALID_BUDGET");
      }
      body.target_budget = budget;
    }
    const effectiveStart = body.start_date !== undefined ? body.start_date : target?.start_date;
    const effectiveEnd = body.end_date !== undefined ? body.end_date : target?.end_date;
    if (body.start_date !== undefined && body.start_date !== "" && !isValidIsoDate(body.start_date)) {
      return mobileError("শুরুর তারিখ (YYYY-MM-DD) সঠিক নয়।", 400, "INVALID_START_DATE");
    }
    if (body.end_date !== undefined && body.end_date !== "" && !isValidIsoDate(body.end_date)) {
      return mobileError("শেষের তারিখ (YYYY-MM-DD) সঠিক নয়।", 400, "INVALID_END_DATE");
    }
    if (
      effectiveStart &&
      effectiveEnd &&
      isValidIsoDate(effectiveStart) &&
      isValidIsoDate(effectiveEnd) &&
      effectiveEnd < effectiveStart
    ) {
      return mobileError("শেষের তারিখ শুরুর তারিখের আগে হতে পারে না।", 400, "INVALID_DATE_RANGE");
    }

    const now = new Date().toISOString();
    const event = {
      ...(target || {
        id: `mah_${crypto.randomUUID()}`,
        madrasa_id: tenant,
        created_at: now,
        receipt_books: [],
        transactions: [],
        speakers: [],
      }),
      ...body,
      updated_at: now,
    };
    meta.mahfils = target
      ? events.map((m) => (m === target ? event : m))
      : [event, ...events];
    await replaceSources(tenant, before, meta);
    await logAuditEvent({
      madrasaId: tenant,
      actorId: auth.ctx.userId,
      module: "fundraising",
      action: target ? "MAHFIL_UPDATED" : "MAHFIL_CREATED",
      entityType: "mahfil",
      entityId: event.id,
      entityLabel: event.title,
      summary: target
        ? `মাহফিল তথ্য হালনাগাদ: ${event.title}`
        : `নতুন মাহফিল তৈরি: ${event.title}`,
      metadata: { channel: "mobile" },
    }).catch(() => {});
    return mobileSuccess(event, "Saved", undefined, target ? 200 : 201, req);
  } catch (e: any) {
    return mobileError(e.message, 400, "EVENT_ERROR");
  }
}

