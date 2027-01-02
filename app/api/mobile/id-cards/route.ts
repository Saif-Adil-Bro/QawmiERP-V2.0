import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
  parsePagination,
} from "@/lib/mobile-api";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import {
  formatCardNumber,
  generateVerificationToken,
  normalizeStudentIdCode,
  type StudentIDCard,
} from "@/lib/id-card-management";
import { toDhakaDateString } from "@/lib/date-utils";
import { getMadrasaPrefixById } from "@/lib/madrasa-prefix-server";
import { resolvePortalLinkedStudentIds } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

const ALLOWED_ID_CARD_CREATE_KEYS = new Set([
  "student_id",
  "session_id",
  "template_id",
  "expiry_date",
]);

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "id_cardsRead",
    requireWrite: false,
    allowPortalRoles: true,
    portalScoped: true,
  });
  if (!auth.ok) return auth.response;

  // Portal callers: READ only, limited to linked children (guardian) / own roster (teacher).
  let portalIds: Set<string> | null = null;
  if (auth.ctx.isPortalUser) {
    portalIds = await resolvePortalLinkedStudentIds(auth).catch(() => null);
    if (!portalIds) {
      return mobileError("পোর্টালের নির্দিষ্ট API ব্যবহার করুন।", 403, "PORTAL_SCOPE_REQUIRED");
    }
  }

  try {
    const { page, limit, search, searchParams } = parsePagination(req);
    // Web ID cards live in merged madrasa metadata (legacy registration_no
    // blob wins over the dedicated column); read the same source as web.
    // readJsonStore("meta") alone sees only the dedicated column and can
    // miss issued cards when the two stores diverge.
    const store = await getMadrasaMetadata(auth.ctx.madrasaId);
    let items: StudentIDCard[] = Array.isArray(store.id_cards) ? store.id_cards : [];

    if (portalIds) {
      items = items.filter((c) => portalIds!.has(String(c?.student_id || "")));
    }

    const studentFilter = (searchParams.get("student_id") || "").trim();
    if (studentFilter) {
      items = items.filter((c) => String(c?.student_id || "") === studentFilter);
    }

    const statusFilter = (searchParams.get("status") || "").trim().toUpperCase();
    if (statusFilter) {
      items = items.filter((c) => String(c?.status || "").toUpperCase() === statusFilter);
    }

    if (search) {
      const lower = search.toLowerCase();
      items = items.filter((c) =>
        [
          c?.card_number,
          c?.student_number,
          c?.student_id,
          c?.snapshot?.student_name,
          c?.snapshot?.roll_number,
          c?.snapshot?.class_name,
        ].some((val) => String(val || "").toLowerCase().includes(lower))
      );
    }

    const total = items.length;
    const start = (page - 1) * limit;
    const paged = items.slice(start, start + limit);

    return mobileSuccess(
      paged,
      "Success",
      {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      200,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "id_cards",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return mobileError("Invalid JSON request body", 400, "INVALID_BODY");
    }

    for (const key of Object.keys(body)) {
      if (!ALLOWED_ID_CARD_CREATE_KEYS.has(key)) {
        return mobileError(
          `অননুমোদিত আইডি কার্ড ফিল্ড: ${key}`,
          400,
          "FORBIDDEN_FIELD"
        );
      }
    }

    const studentId = String(body.student_id || "").trim();
    if (!studentId) {
      return mobileError("প্রয়োজনীয় ফিল্ড অনুপস্থিত: student_id", 400, "VALIDATION_ERROR");
    }

    const tenant = auth.ctx.madrasaId;
    const { data: student, error: stuErr } = await auth.adminClient
      .from("students")
      .select("id, madrasa_id, first_name, last_name, roll_number, class_id, father_name, parent_phone, address, photo_url")
      .eq("id", studentId)
      .eq("madrasa_id", tenant)
      .maybeSingle();

    if (stuErr) {
      return mobileError("শিক্ষার্থী যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
    }
    if (!student) {
      return mobileError("শিক্ষার্থী এই প্রতিষ্ঠানে পাওয়া যায়নি।", 404, "NOT_FOUND");
    }

    let className = "";
    if (student.class_id) {
      const { data: clsRow, error: clsErr } = await auth.adminClient
        .from("classes")
        .select("id, name")
        .eq("id", student.class_id)
        .eq("madrasa_id", tenant)
        .maybeSingle();
      if (clsErr) {
        return mobileError("জামাত যাচাই করা যায়নি।", 500, "DB_QUERY_ERROR");
      }
      if (!clsRow) {
        return mobileError("শিক্ষার্থীর জামাত এই প্রতিষ্ঠানের অন্তর্গত নয়।", 400, "INVALID_CLASS");
      }
      className = clsRow.name || "";
    }

    const store = await getMadrasaMetadata(tenant, true);
    const cards: StudentIDCard[] = Array.isArray(store.id_cards) ? [...store.id_cards] : [];
    const currentSession = Array.isArray(store.sessions)
      ? store.sessions.find((s: any) => s?.is_current)
      : null;

    const sessionId = String(body.session_id || currentSession?.id || "default").trim();
    const sessionName =
      (Array.isArray(store.sessions)
        ? store.sessions.find((s: any) => String(s?.id || "") === sessionId)?.name
        : undefined) ||
      currentSession?.name ||
      "";

    const counter = Number(store.id_card_counter || cards.length || 0) + 1;
    const todayStr = toDhakaDateString();
    const yearShort = todayStr.slice(2, 4) || "26";
    const prefix = (await getMadrasaPrefixById(tenant).catch(() => "")) || "QM";

    const profile: any = (store.student_profiles || {})[student.id] || {};
    const studentCode = normalizeStudentIdCode(
      profile.student_id || profile.student_id_code || student.roll_number,
      counter,
      yearShort
    );
    const cardNumber = formatCardNumber(yearShort, counter, studentCode, prefix);

    const expiryDate =
      body.expiry_date && /^\d{4}-\d{2}-\d{2}$/.test(String(body.expiry_date))
        ? String(body.expiry_date)
        : `${Number(todayStr.slice(0, 4)) + 1}-${todayStr.slice(5)}`;

    const nowIso = new Date().toISOString();

    // Mark any prior ACTIVE card for same student+session as REISSUED
    for (let i = 0; i < cards.length; i++) {
      if (
        String(cards[i]?.student_id || "") === student.id &&
        String(cards[i]?.session_id || "") === sessionId &&
        String(cards[i]?.status || "").toUpperCase() === "ACTIVE"
      ) {
        cards[i] = {
          ...cards[i],
          status: "REISSUED",
          status_reason: "নতুন কার্ড ইস্যু করা হয়েছে",
          updated_at: nowIso,
        };
      }
    }

    const newCard: StudentIDCard = {
      id: `idc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      madrasa_id: tenant,
      student_id: student.id,
      session_id: sessionId,
      card_number: cardNumber,
      student_number: studentCode,
      issue_date: todayStr,
      expiry_date: expiryDate,
      status: "ACTIVE",
      photo_url: student.photo_url || undefined,
      verification_id: generateVerificationToken(),
      template_id: String(body.template_id || "classic_islamic").trim(),
      issued_by: auth.ctx.email || auth.ctx.userId,
      snapshot: {
        student_name: `${student.first_name || ""} ${student.last_name || ""}`.trim(),
        student_id_code: studentCode,
        roll_number: student.roll_number ? String(student.roll_number) : undefined,
        class_name: className || undefined,
        session_name: sessionName || undefined,
        father_name: student.father_name || undefined,
        parent_phone: student.parent_phone || undefined,
        blood_group: profile.blood_group || undefined,
        date_of_birth: profile.date_of_birth || undefined,
        address: student.address || undefined,
        photo_url: student.photo_url || undefined,
      },
      created_at: nowIso,
      updated_at: nowIso,
    };

    store.id_cards = [newCard, ...cards];
    store.id_card_counter = counter;

    const saved = await saveMadrasaMetadata(tenant, store);
    if (!saved) {
      return mobileError("আইডি কার্ড সংরক্ষণ করতে ব্যর্থ হয়েছে।", 500, "STORE_WRITE_FAILED");
    }

    return mobileSuccess(newCard, "Created successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
