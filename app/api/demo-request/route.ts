import { NextResponse } from "next/server";
import { appendDemoRequestToGoogleSheet } from "@/lib/google-sheets";

/**
 * Public demo-request intake from the promo site (qawmierp.shop).
 * Appends to the "DemoRequests" tab of the signup spreadsheet via the
 * existing service account. No tenant data is read or returned.
 * Whitelisted as the only /api/* path on the signup host (lib/subdomain.ts).
 */

const ALLOWED_ORIGINS = new Set([
  "https://qawmierp.shop",
  "https://www.qawmierp.shop",
]);

const rateLimit = new Map<string, number[]>();
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;

function corsHeaders(origin: string | null): Record<string, string> {
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    };
  }
  return {};
}

export async function OPTIONS(request: Request) {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders(request.headers.get("origin")),
  });
}

function clean(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

export async function POST(request: Request) {
  const headers = corsHeaders(request.headers.get("origin"));
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false }, { status: 400, headers });
  }

  // Honeypot: bots fill the hidden field — pretend success, write nothing.
  if (clean(body.company_website, 200)) {
    return NextResponse.json({ ok: true }, { headers });
  }

  const madrasaName = clean(body.madrasa_name, 200);
  const contactPerson = clean(body.contact_person, 200);
  const phone = clean(body.phone, 20);
  const email = clean(body.email, 200);
  const studentCount = clean(body.student_count, 50);
  const message = clean(body.message, 1000);

  if (
    !madrasaName ||
    !contactPerson ||
    !/^01[3-9]\d{8}$/.test(phone) ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return NextResponse.json({ ok: false }, { status: 400, headers });
  }

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  const hits = (rateLimit.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_MAX) {
    return NextResponse.json({ ok: false }, { status: 429, headers });
  }
  hits.push(now);
  rateLimit.set(ip, hits);

  const result = await appendDemoRequestToGoogleSheet({
    madrasaName,
    contactPerson,
    phone,
    email,
    studentCount,
    message,
    source: "qawmierp.shop demo form",
  });

  // Sheet failure must not break the visitor's request (EmailJS/WhatsApp
  // still carry it) — report ok with sheet status for observability.
  return NextResponse.json(
    { ok: true, sheet: result.ok === true },
    { headers }
  );
}
