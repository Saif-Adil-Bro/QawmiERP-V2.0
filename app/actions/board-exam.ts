"use server";

import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { logAuditEvent } from "@/lib/audit-log";
import { maskPhoneNumber } from "@/lib/data-access-guards";
import { getMadrasaInfo, toPublicMadrasaInfo, type PublicMadrasaInfo } from "@/lib/getMadrasaInfo";
import { getMadrasaPrefixById } from "@/lib/madrasa-prefix-server";
import { webIdentity, hasRole } from "@/lib/portal/identity";
import { getMadrasaMetadataUncached, hydrateStudentWithMetadata } from "@/lib/sessions";
import { getStudentIdNumber } from "@/lib/student-utils";
import { createAdminClient } from "@/lib/supabase/server";
import { patchTenantJson } from "@/lib/tenant-json-patch";
import {
  BoardDefinition,
  BoardExamCentre,
  BoardExamDefinition,
  BoardExamStore,
  BoardExamineeType,
  BoardFeePaymentRecord,
  BoardMarhala,
  BoardMarkazConfig,
  BoardPaymentStatus,
  BoardRegistrationStatus,
  BoardStudentRegistration,
  MadrasaBoardDetails,
  computeBoardFeeSummary,
  getNextBoardSerialNo,
  hydrateBoardExamStore,
  isBoardRegistrationLocked,
  isValidBoardStatusTransition,
  reorderRegistrationsByIds,
  validateBirthRegNo,
} from "@/lib/board-exam";

const BOARD_PATH = "/dashboard/exams/board";
const ADMIN_OVERRIDE_ROLES = ["super_admin", "admin", "muhtamim"];

function genId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function maskBoardIdentifier(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.length <= 4) return "*".repeat(s.length);
  return `${"*".repeat(Math.min(13, s.length - 4))}${s.slice(-4)}`;
}

function maskBoardDob(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m = s.match(/^(\d{4})[-/]\d{1,2}[-/]\d{1,2}/);
  if (m) return `${m[1]}-**-**`;
  return "****-**-**";
}

function maskBoardAddress(raw?: string | null): string {
  const s = String(raw || "").trim();
  return s ? "[সুরক্ষিত ঠিকানা]" : "";
}

function maskBoardStorePii(store: BoardExamStore): BoardExamStore {
  return {
    ...store,
    madrasaDetails: {
      ...store.madrasaDetails,
      muhtamim_phone: store.madrasaDetails.muhtamim_phone
        ? maskPhoneNumber(store.madrasaDetails.muhtamim_phone)
        : "",
      nazim_phone: store.madrasaDetails.nazim_phone
        ? maskPhoneNumber(store.madrasaDetails.nazim_phone)
        : "",
    },
    centres: (store.centres || []).map((c) => ({
      ...c,
      superintendent_phone: c.superintendent_phone
        ? maskPhoneNumber(c.superintendent_phone)
        : "",
    })),
    markazConfigs: (store.markazConfigs || []).map((m) => ({
      ...m,
      markaz_admin_phone: m.markaz_admin_phone ? maskPhoneNumber(m.markaz_admin_phone) : "",
    })),
    registrations: (store.registrations || []).map((r) => ({
      ...r,
      birth_reg_no: maskBoardIdentifier(r.birth_reg_no),
      nid_no: r.nid_no ? maskBoardIdentifier(r.nid_no) : "",
      guardian_phone: r.guardian_phone ? maskPhoneNumber(r.guardian_phone) : "",
      permanent_address: maskBoardAddress(r.permanent_address),
      date_of_birth: maskBoardDob(r.date_of_birth),
    })),
  };
}

async function requireBoardWriteGuard(): Promise<
  | { ok: true; madrasaId: string; userId: string }
  | { ok: false; error: string }
> {
  const guard = await writeGuard("examsAdmin");
  if (!guard.allowed) {
    return { ok: false, error: guard.error || "অননুমোদিত অ্যাক্সেস।" };
  }
  if (!guard.madrasaId) {
    return { ok: false, error: "প্রতিষ্ঠানের তথ্য (madrasa_id) পাওয়া যায়নি।" };
  }
  return { ok: true, madrasaId: guard.madrasaId, userId: guard.userId || "" };
}

async function getActorAdminStatus(userId: string, madrasaId: string): Promise<{
  isAdmin: boolean;
  actorName: string;
  actorEmail: string;
  actorRole: string;
}> {
  const identity = await webIdentity();
  if (identity && identity.tenant === madrasaId) {
    return {
      isAdmin: hasRole(identity, ADMIN_OVERRIDE_ROLES),
      actorName: identity.userRow?.full_name || identity.user?.email || "Admin",
      actorEmail: identity.userRow?.email || identity.user?.email || "",
      actorRole: identity.userRow?.role || identity.perms?.profile?.primaryRole || "",
    };
  }
  const db = await createAdminClient();
  const { data: u } = await db
    .from("users")
    .select("full_name, email, role")
    .eq("id", userId)
    .eq("madrasa_id", madrasaId)
    .maybeSingle();
  const role = String(u?.role || "").toLowerCase();
  return {
    isAdmin: ADMIN_OVERRIDE_ROLES.includes(role),
    actorName: u?.full_name || u?.email || "User",
    actorEmail: u?.email || "",
    actorRole: role,
  };
}

export interface BoardExamWorkspaceData {
  store: BoardExamStore;
  madrasaInfo: PublicMadrasaInfo | null;
  sessions: Array<{ id: string; name: string; academic_year?: string; is_current?: boolean }>;
  classes: Array<{ id: string; name: string }>;
  students: Array<{
    id: string;
    first_name: string;
    last_name: string;
    class_id: string;
    class_name: string;
    roll_number: string;
    student_code: string;
    father_name: string;
    mother_name: string;
    student_status: string;
  }>;
  ilhaqCounts: {
    totalStudents: number;
    activeStudents: number;
    totalTeachers: number;
    classBreakdown: Array<{ class_id: string; class_name: string; student_count: number }>;
  };
  canAdminOverride: boolean;
}

export async function getBoardExamWorkspaceData(): Promise<BoardExamWorkspaceData | null> {
  const guard = await writeGuard("examsAdmin");
  if (!guard.allowed) return null;

  const identity = await webIdentity();
  if (!identity) return null;
  if (hasRole(identity, ["student", "parent", "guardian", "guardian_student"])) return null;

  const madrasaId = identity.tenant;
  const db = identity.db;

  const [meta, rawMadrasaInfo, classesRes, studentsRes, teachersRes] = await Promise.all([
    getMadrasaMetadataUncached(madrasaId),
    getMadrasaInfo(madrasaId),
    db.from("classes").select("id, name").eq("madrasa_id", madrasaId).order("name"),
    db
      .from("students")
      .select(
        "id, first_name, last_name, class_id, roll_number, father_name, mother_name, student_status, created_at, classes(id, name)"
      )
      .eq("madrasa_id", madrasaId)
      .order("created_at", { ascending: true }),
    db.from("teachers").select("id").eq("madrasa_id", madrasaId),
  ]);

  const publicMadrasa = toPublicMadrasaInfo(rawMadrasaInfo) || null;
  const prefix = await getMadrasaPrefixById(madrasaId, meta, db);
  const store = hydrateBoardExamStore(madrasaId, meta?.board_exam, publicMadrasa || undefined);

  const classes = (classesRes.data || []).map((c: any) => ({
    id: String(c.id),
    name: String(c.name || ""),
  }));
  const classNameMap = new Map<string, string>(classes.map((c: { id: string; name: string }) => [c.id, c.name]));

  const rawStudents = studentsRes.data || [];
  const hydratedStudents = rawStudents.map((s: any) => hydrateStudentWithMetadata(s, meta));
  const registeredStudentIds = new Set(
    (store.registrations || []).map((r) => String(r.student_id || "")).filter(Boolean)
  );

  // Compute Ilhaq auto-filled counts server-side without dumping non-registrant student rows
  const activeStudentsCountList = hydratedStudents.filter((s: any) =>
    ["ACTIVE", "IRREGULAR"].includes(String(s.student_status || "ACTIVE").toUpperCase())
  );
  const countByClass = new Map<string, { class_id: string; class_name: string; student_count: number }>();
  for (const s of activeStudentsCountList) {
    const cid = String(s.class_id || "unassigned");
    const cname =
      (Array.isArray(s.classes) ? s.classes[0]?.name : s.classes?.name) ||
      s.class_name ||
      classNameMap.get(cid) ||
      "শ্রেণি অনির্ধারিত";
    const entry = countByClass.get(cid) || { class_id: cid, class_name: cname, student_count: 0 };
    entry.student_count += 1;
    countByClass.set(cid, entry);
  }

  // Scope workspace student list strictly to board-registered examinees (minimal non-PII projection).
  // Non-registrants are fetched on demand via searchBoardEligibleStudentsAction.
  const students = hydratedStudents
    .filter((s: any) => registeredStudentIds.has(String(s.id)))
    .map((s: any) => {
      const classId = String(s.class_id || "");
      const className =
        (Array.isArray(s.classes) ? s.classes[0]?.name : s.classes?.name) ||
        s.class_name ||
        classNameMap.get(classId) ||
        "";
      return {
        id: String(s.id),
        first_name: String(s.first_name || ""),
        last_name: String(s.last_name || ""),
        class_id: classId,
        class_name: className,
        roll_number: String(s.roll_number || ""),
        student_code: getStudentIdNumber(s, hydratedStudents, prefix),
        father_name: "",
        mother_name: "",
        student_status: String(s.student_status || "ACTIVE"),
      };
    });

  const staffMembers = Array.isArray(meta?.staff_members)
    ? meta.staff_members.filter(
        (st: any) => (!st.madrasa_id || st.madrasa_id === madrasaId) && st.status !== "RESIGNED" && st.status !== "TERMINATED"
      )
    : [];
  const sqlTeachersCount = (teachersRes.data || []).length;
  const totalTeachers = Math.max(sqlTeachersCount, staffMembers.length);

  const sessions = Array.isArray(meta?.sessions)
    ? meta.sessions.map((s: any) => ({
        id: String(s.id),
        name: String(s.name || ""),
        academic_year: s.academic_year ? String(s.academic_year) : undefined,
        is_current: Boolean(s.is_current),
      }))
    : [];

  return {
    store: maskBoardStorePii(store),
    madrasaInfo: publicMadrasa,
    sessions,
    classes,
    students,
    ilhaqCounts: {
      totalStudents: hydratedStudents.length,
      activeStudents: activeStudentsCountList.length,
      totalTeachers,
      classBreakdown: Array.from(countByClass.values()).sort((a, b) =>
        a.class_name.localeCompare(b.class_name, "bn")
      ),
    },
    canAdminOverride: hasRole(identity, ADMIN_OVERRIDE_ROLES),
  };
}

/**
 * Audited per-record PII reveal for editing/printing a single board registration.
 */
export async function revealBoardRegistrationPiiAction(registrationId: string): Promise<{
  success?: boolean;
  pii?: {
    registration_id: string;
    birth_reg_no: string;
    nid_no: string;
    guardian_phone: string;
    permanent_address: string;
    date_of_birth: string;
  };
  error?: string;
}> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  const cleanId = String(registrationId || "").trim();
  if (!cleanId) return { error: "নিবন্ধন আইডি আবশ্যক।" };

  const [meta, rawMadrasaInfo] = await Promise.all([
    getMadrasaMetadataUncached(guard.madrasaId),
    getMadrasaInfo(guard.madrasaId),
  ]);
  const store = hydrateBoardExamStore(
    guard.madrasaId,
    meta?.board_exam,
    toPublicMadrasaInfo(rawMadrasaInfo) || undefined
  );
  const reg = (store.registrations || []).find((r) => r.id === cleanId);
  if (!reg) return { error: "বোর্ড নিবন্ধনটি পাওয়া যায়নি।" };

  await logAuditEvent({
    madrasaId: guard.madrasaId,
    actorId: guard.userId,
    module: "exams",
    action: "BOARD_PII_REVEALED",
    entityType: "board_registration",
    entityId: reg.id,
    entityLabel: reg.student_name_bn || reg.student_code || reg.id,
    summary: `বোর্ড পরীক্ষার্থীর ব্যক্তিগত তথ্য (BRN/NID/ফোন/ঠিকানা) দেখার অনুমোদিত অনুরোধ।`,
    severity: "WARNING",
  }).catch((err) => {
    console.error("[AUDIT_FAIL][board-exam]", err);
  });

  return {
    success: true,
    pii: {
      registration_id: reg.id,
      birth_reg_no: String(reg.birth_reg_no || ""),
      nid_no: String(reg.nid_no || ""),
      guardian_phone: String(reg.guardian_phone || ""),
      permanent_address: String(reg.permanent_address || ""),
      date_of_birth: String(reg.date_of_birth || ""),
    },
  };
}

/**
 * On-demand scoped student picker search for board examinee enrollment
 * (avoids dumping all non-registrant tenant students into initial workspace payload).
 */
export async function searchBoardEligibleStudentsAction(params?: {
  classId?: string;
  query?: string;
  limit?: number;
}): Promise<{
  students: BoardExamWorkspaceData["students"];
  error?: string;
}> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { students: [], error: guard.error };

  const db = await createAdminClient();
  const limit = Math.min(100, Math.max(1, Number(params?.limit || 50)));
  const classId = params?.classId && params.classId !== "ALL" ? String(params.classId).trim() : "";
  const queryText = String(params?.query || "").trim().toLowerCase();

  let q = db
    .from("students")
    .select("id, first_name, last_name, class_id, roll_number, student_status, created_at, classes(id, name)")
    .eq("madrasa_id", guard.madrasaId)
    .order("created_at", { ascending: true });
  if (classId) {
    q = q.eq("class_id", classId);
  }

  const [meta, { data: rawStudents, error }] = await Promise.all([
    getMadrasaMetadataUncached(guard.madrasaId),
    q,
  ]);
  if (error) return { students: [], error: "শিক্ষার্থী তালিকা লোড করতে সমস্যা হয়েছে।" };

  const prefix = await getMadrasaPrefixById(guard.madrasaId, meta, db);
  const hydrated = (rawStudents || []).map((s: any) => hydrateStudentWithMetadata(s, meta));
  const projected = hydrated
    .map((s: any) => ({
      id: String(s.id),
      first_name: String(s.first_name || ""),
      last_name: String(s.last_name || ""),
      class_id: String(s.class_id || ""),
      class_name:
        (Array.isArray(s.classes) ? s.classes[0]?.name : s.classes?.name) ||
        String(s.class_name || ""),
      roll_number: String(s.roll_number || ""),
      student_code: getStudentIdNumber(s, hydrated, prefix),
      father_name: "",
      mother_name: "",
      student_status: String(s.student_status || "ACTIVE"),
    }))
    .filter((s) => {
      if (!queryText) return true;
      const fullName = `${s.first_name} ${s.last_name}`.toLowerCase();
      return (
        fullName.includes(queryText) ||
        s.student_code.toLowerCase().includes(queryText) ||
        s.roll_number.toLowerCase().includes(queryText)
      );
    })
    .slice(0, limit);

  return { students: projected };
}

// ============================================================
// 1. MADRASA BOARD DETAILS
// ============================================================
export async function saveMadrasaBoardDetailsAction(
  payload: Omit<MadrasaBoardDetails, "madrasa_id" | "updated_at">
): Promise<{ success?: boolean; details?: MadrasaBoardDetails; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const updated = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const nextDetails: MadrasaBoardDetails = {
        ...store.madrasaDetails,
        ...payload,
        madrasa_id: guard.madrasaId,
        updated_at: new Date().toISOString(),
      };
      return {
        patch: { board_exam: { ...store, madrasaDetails: nextDetails } },
        result: nextDetails,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "exams",
      action: "BOARD_MADRASA_DETAILS_UPDATED",
      entityType: "board_madrasa_details",
      entityId: guard.madrasaId,
      entityLabel: updated.name_bn || updated.ilhaq_no || "মাদরাসার বোর্ড তথ্য",
      summary: `বোর্ড পরীক্ষার মাদরাসা তথ্য আপডেট করা হয়েছে (ইলহাক: ${updated.ilhaq_no || "—"})`,
      newValue: updated,
    });

    revalidatePath(BOARD_PATH);
    return { success: true, details: updated };
  } catch (err: any) {
    return { error: err?.message || "মাদরাসার বোর্ড তথ্য সংরক্ষণ করা যায়নি।" };
  }
}

// ============================================================
// 2. BOARDS CRUD
// ============================================================
export async function upsertBoardAction(
  payload: Partial<BoardDefinition> & { name: string }
): Promise<{ success?: boolean; board?: BoardDefinition; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.name?.trim()) return { error: "বোর্ডের নাম আবশ্যক।" };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const saved = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const now = new Date().toISOString();
      const idx = payload.id ? store.boards.findIndex((b) => b.id === payload.id) : -1;
      if (payload.id && idx === -1) {
        throw new Error("নির্বাচিত বোর্ডটি পাওয়া যায়নি।");
      }
      const item: BoardDefinition = {
        id: idx >= 0 ? store.boards[idx].id : genId("board"),
        madrasa_id: guard.madrasaId,
        name: payload.name.trim(),
        title: (payload.title || "").trim(),
        address: (payload.address || "").trim(),
        logo_url: (payload.logo_url || "").trim(),
        website: (payload.website || "").trim(),
        is_default: Boolean(payload.is_default),
        created_at: idx >= 0 ? store.boards[idx].created_at : now,
      };
      const boards = [...store.boards];
      if (idx >= 0) boards[idx] = item;
      else boards.push(item);

      return {
        patch: { board_exam: { ...store, boards } },
        result: item,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "exams",
      action: payload.id ? "BOARD_UPDATED" : "BOARD_CREATED",
      entityType: "board",
      entityId: saved.id,
      entityLabel: saved.name,
      summary: `বোর্ড সংরক্ষণ: ${saved.name}`,
    });

    revalidatePath(BOARD_PATH);
    return { success: true, board: saved };
  } catch (err: any) {
    return { error: err?.message || "বোর্ড সংরক্ষণ করা যায়নি।" };
  }
}

export async function deleteBoardAction(boardId: string): Promise<{ success?: boolean; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const deleted = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const usedInExam = store.exams.some((e) => e.board_id === boardId);
      if (usedInExam) {
        throw new Error("এই বোর্ডটি একটি বোর্ড পরীক্ষায় ব্যবহৃত হয়েছে; আগে পরীক্ষাটি সরান বা পরিবর্তন করুন।");
      }
      const target = store.boards.find((b) => b.id === boardId);
      if (!target) throw new Error("বোর্ডটি পাওয়া যায়নি।");
      const boards = store.boards.filter((b) => b.id !== boardId);
      return {
        patch: { board_exam: { ...store, boards } },
        result: target,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "exams",
      action: "BOARD_DELETED",
      entityType: "board",
      entityId: boardId,
      entityLabel: deleted.name,
      summary: `বোর্ড মুছে ফেলা হয়েছে: ${deleted.name}`,
      severity: "WARNING",
    });

    revalidatePath(BOARD_PATH);
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "বোর্ড মুছে ফেলা যায়নি।" };
  }
}

// ============================================================
// 3. MARHALAS CRUD (Editable list; seeded with 8 Befaq marhalas)
// ============================================================
export async function upsertMarhalaAction(
  payload: Partial<BoardMarhala> & { name_bn: string }
): Promise<{ success?: boolean; marhala?: BoardMarhala; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.name_bn?.trim()) return { error: "মারহালার বাংলা নাম আবশ্যক।" };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const saved = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const idx = payload.id ? store.marhalas.findIndex((m) => m.id === payload.id) : -1;
      if (payload.id && idx === -1) {
        throw new Error("নির্বাচিত মারহালাটি পাওয়া যায়নি।");
      }
      const item: BoardMarhala = {
        id: idx >= 0 ? store.marhalas[idx].id : genId("marhala"),
        madrasa_id: guard.madrasaId,
        code: (payload.code || payload.name_en || payload.name_bn)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_|_$/g, "") || `m_${Date.now()}`,
        name_bn: payload.name_bn.trim(),
        name_en: (payload.name_en || "").trim(),
        name_ar: (payload.name_ar || "").trim(),
        sort_order: Number(payload.sort_order ?? (idx >= 0 ? store.marhalas[idx].sort_order : store.marhalas.length + 1)),
        is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : true,
      };
      const marhalas = [...store.marhalas];
      if (idx >= 0) marhalas[idx] = item;
      else marhalas.push(item);
      marhalas.sort((a, b) => a.sort_order - b.sort_order);

      return {
        patch: { board_exam: { ...store, marhalas } },
        result: item,
      };
    });

    revalidatePath(BOARD_PATH);
    return { success: true, marhala: saved };
  } catch (err: any) {
    return { error: err?.message || "মারহালা সংরক্ষণ করা যায়নি।" };
  }
}

// ============================================================
// 4. BOARD EXAMS CRUD
// ============================================================
export async function upsertBoardExamAction(
  payload: Partial<BoardExamDefinition> & {
    board_id: string;
    exam_name: string;
    session_id: string;
    session_label: string;
  }
): Promise<{ success?: boolean; exam?: BoardExamDefinition; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.exam_name?.trim()) return { error: "বোর্ড পরীক্ষার নাম আবশ্যক।" };
  if (!payload.board_id) return { error: "বোর্ড নির্বাচন করুন।" };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const saved = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      if (!store.boards.some((b) => b.id === payload.board_id)) {
        throw new Error("নির্বাচিত বোর্ডটি পাওয়া যায়নি।");
      }
      if (Array.isArray(payload.marhala_ids) && payload.marhala_ids.length > 0) {
        const validMarhalaIds = new Set(store.marhalas.map((m) => m.id));
        const invalidMarhala = payload.marhala_ids.find((id) => !validMarhalaIds.has(id));
        if (invalidMarhala) {
          throw new Error("নির্বাচিত মারহালা সঠিক নয়।");
        }
      }
      const now = new Date().toISOString();
      const idx = payload.id ? store.exams.findIndex((e) => e.id === payload.id) : -1;
      if (payload.id && idx === -1) {
        throw new Error("বোর্ড পরীক্ষাটি পাওয়া যায়নি।");
      }
      const item: BoardExamDefinition = {
        id: idx >= 0 ? store.exams[idx].id : genId("bexam"),
        madrasa_id: guard.madrasaId,
        board_id: payload.board_id,
        exam_name: payload.exam_name.trim(),
        session_id: payload.session_id || "",
        session_label: (payload.session_label || "").trim(),
        year_hijri: (payload.year_hijri || "").trim(),
        year_gregorian: (payload.year_gregorian || "").trim(),
        marhala_ids:
          Array.isArray(payload.marhala_ids) && payload.marhala_ids.length > 0
            ? Array.from(new Set(payload.marhala_ids))
            : store.marhalas.filter((m) => m.is_active).map((m) => m.id),
        registration_note: (payload.registration_note || "").trim(),
        created_at: idx >= 0 ? store.exams[idx].created_at : now,
      };
      const exams = [...store.exams];
      if (idx >= 0) exams[idx] = item;
      else exams.unshift(item);

      return {
        patch: { board_exam: { ...store, exams } },
        result: item,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "exams",
      action: payload.id ? "BOARD_EXAM_UPDATED" : "BOARD_EXAM_CREATED",
      entityType: "board_exam",
      entityId: saved.id,
      entityLabel: saved.exam_name,
      summary: `বোর্ড পরীক্ষা সংরক্ষণ: ${saved.exam_name} (${saved.year_hijri || saved.year_gregorian || saved.session_label})`,
    });

    revalidatePath(BOARD_PATH);
    return { success: true, exam: saved };
  } catch (err: any) {
    return { error: err?.message || "বোর্ড পরীক্ষা সংরক্ষণ করা যায়নি।" };
  }
}

export async function deleteBoardExamAction(examId: string): Promise<{ success?: boolean; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const deleted = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      if (store.registrations.some((r) => r.exam_id === examId)) {
        throw new Error("এই পরীক্ষায় নিবন্ধিত পরীক্ষার্থী রয়েছে; আগে নিবন্ধনগুলো সরান।");
      }
      const target = store.exams.find((e) => e.id === examId);
      if (!target) throw new Error("বোর্ড পরীক্ষাটি পাওয়া যায়নি।");
      return {
        patch: {
          board_exam: {
            ...store,
            exams: store.exams.filter((e) => e.id !== examId),
            markazConfigs: store.markazConfigs.filter((m) => m.exam_id !== examId),
          },
        },
        result: target,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "exams",
      action: "BOARD_EXAM_DELETED",
      entityType: "board_exam",
      entityId: examId,
      entityLabel: deleted.exam_name,
      summary: `বোর্ড পরীক্ষা মুছে ফেলা হয়েছে: ${deleted.exam_name}`,
      severity: "WARNING",
    });

    revalidatePath(BOARD_PATH);
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "বোর্ড পরীক্ষা মুছে ফেলা যায়নি।" };
  }
}

// ============================================================
// 5. EXAM CENTRES CRUD
// ============================================================
export async function upsertBoardCentreAction(
  payload: Partial<BoardExamCentre> & { board_id: string; centre_name: string }
): Promise<{ success?: boolean; centre?: BoardExamCentre; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.centre_name?.trim()) return { error: "পরীক্ষা কেন্দ্রের নাম আবশ্যক।" };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const saved = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const resolvedBoardId = payload.board_id || store.boards[0]?.id || "";
      if (!resolvedBoardId || !store.boards.some((b) => b.id === resolvedBoardId)) {
        throw new Error("নির্বাচিত বোর্ডটি পাওয়া যায়নি।");
      }
      const now = new Date().toISOString();
      const idx = payload.id ? store.centres.findIndex((c) => c.id === payload.id) : -1;
      if (payload.id && idx === -1) {
        throw new Error("পরীক্ষা কেন্দ্রটি পাওয়া যায়নি।");
      }
      const item: BoardExamCentre = {
        id: idx >= 0 ? store.centres[idx].id : genId("centre"),
        madrasa_id: guard.madrasaId,
        board_id: resolvedBoardId,
        centre_name: payload.centre_name.trim(),
        centre_code: (payload.centre_code || "").trim(),
        address: (payload.address || "").trim(),
        superintendent_name: (payload.superintendent_name || "").trim(),
        superintendent_phone: (payload.superintendent_phone || "").trim(),
        created_at: idx >= 0 ? store.centres[idx].created_at : now,
      };
      const centres = [...store.centres];
      if (idx >= 0) centres[idx] = item;
      else centres.push(item);

      return {
        patch: { board_exam: { ...store, centres } },
        result: item,
      };
    });

    revalidatePath(BOARD_PATH);
    return { success: true, centre: saved };
  } catch (err: any) {
    return { error: err?.message || "কেন্দ্র সংরক্ষণ করা যায়নি।" };
  }
}

export async function deleteBoardCentreAction(centreId: string): Promise<{ success?: boolean; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const target = store.centres.find((c) => c.id === centreId);
      if (!target) {
        throw new Error("পরীক্ষা কেন্দ্রটি পাওয়া যায়নি।");
      }
      if (store.markazConfigs.some((m) => m.centre_id === centreId)) {
        throw new Error("এই কেন্দ্রটি মারকায সেটআপে ব্যবহৃত হয়েছে।");
      }
      return {
        patch: {
          board_exam: {
            ...store,
            centres: store.centres.filter((c) => c.id !== centreId),
          },
        },
        result: true,
      };
    });

    revalidatePath(BOARD_PATH);
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "কেন্দ্র মুছে ফেলা যায়নি।" };
  }
}

// ============================================================
// 6. MARKAZ + FEE SETUP (per Exam/Session + Marhala)
// ============================================================
export async function upsertMarkazConfigAction(
  payload: Partial<BoardMarkazConfig> & {
    exam_id: string;
    marhala_id: string;
    board_id: string;
    centre_id: string;
    fee_per_examinee: number;
  }
): Promise<{ success?: boolean; config?: BoardMarkazConfig; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.exam_id || !payload.marhala_id) {
    return { error: "বোর্ড পরীক্ষা এবং মারহালা নির্বাচন করুন।" };
  }
  const fee = Number(payload.fee_per_examinee);
  if (!Number.isFinite(fee) || fee < 0) {
    return { error: "পরীক্ষার্থীপ্রতি বোর্ড ফি সঠিকভাবে লিখুন।" };
  }
  const lateFee =
    payload.late_fee_per_examinee !== undefined && payload.late_fee_per_examinee !== null
      ? Number(payload.late_fee_per_examinee)
      : 0;
  if (!Number.isFinite(lateFee) || lateFee < 0) {
    return { error: "বিলম্ব ফি সঠিকভাবে লিখুন (০ বা তার বেশি)।" };
  }

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const saved = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const exam = store.exams.find((e) => e.id === payload.exam_id);
      if (!exam) throw new Error("নির্বাচিত বোর্ড পরীক্ষা পাওয়া যায়নি।");
      if (!store.marhalas.some((m) => m.id === payload.marhala_id)) {
        throw new Error("নির্বাচিত মারহালাটি পাওয়া যায়নি।");
      }
      const resolvedBoardId = payload.board_id || exam.board_id;
      if (!resolvedBoardId || !store.boards.some((b) => b.id === resolvedBoardId)) {
        throw new Error("নির্বাচিত বোর্ডটি পাওয়া যায়নি।");
      }
      if (payload.centre_id && !store.centres.some((c) => c.id === payload.centre_id)) {
        throw new Error("নির্বাচিত পরীক্ষা কেন্দ্রটি পাওয়া যায়নি।");
      }

      const existingIdx = store.markazConfigs.findIndex(
        (m) =>
          (payload.id && m.id === payload.id) ||
          (m.exam_id === payload.exam_id && m.marhala_id === payload.marhala_id)
      );

      const item: BoardMarkazConfig = {
        id: existingIdx >= 0 ? store.markazConfigs[existingIdx].id : genId("markaz"),
        madrasa_id: guard.madrasaId,
        exam_id: payload.exam_id,
        session_id: payload.session_id || exam.session_id || "",
        marhala_id: payload.marhala_id,
        board_id: resolvedBoardId,
        centre_id: payload.centre_id || "",
        fee_per_examinee: fee,
        late_fee_per_examinee: lateFee,
        markaz_admin_name: (payload.markaz_admin_name || "").trim(),
        markaz_admin_designation: (payload.markaz_admin_designation || "").trim(),
        markaz_admin_phone: (payload.markaz_admin_phone || "").trim(),
        notes: (payload.notes || "").trim(),
        updated_at: new Date().toISOString(),
      };

      const markazConfigs = [...store.markazConfigs];
      if (existingIdx >= 0) markazConfigs[existingIdx] = item;
      else markazConfigs.push(item);

      return {
        patch: { board_exam: { ...store, markazConfigs } },
        result: item,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      module: "exams",
      action: "BOARD_MARKAZ_CONFIG_SAVED",
      entityType: "board_markaz_config",
      entityId: saved.id,
      summary: `মারকায ও বোর্ড ফি সেটআপ সংরক্ষণ (পরীক্ষার্থীপ্রতি ৳${saved.fee_per_examinee})`,
      newValue: saved,
    });

    revalidatePath(BOARD_PATH);
    return { success: true, config: saved };
  } catch (err: any) {
    return { error: err?.message || "মারকায ও ফি সেটআপ সংরক্ষণ করা যায়নি।" };
  }
}

export async function deleteMarkazConfigAction(configId: string): Promise<{ success?: boolean; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  try {
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const target = store.markazConfigs.find((m) => m.id === configId);
      if (!target) throw new Error("মারকায সেটআপ পাওয়া যায়নি।");
      if (
        store.registrations.some(
          (r) => r.exam_id === target.exam_id && r.marhala_id === target.marhala_id
        )
      ) {
        throw new Error("এই মারহালায় পরীক্ষার্থী নিবন্ধিত আছে; আগে নিবন্ধনগুলো সরান।");
      }
      return {
        patch: {
          board_exam: {
            ...store,
            markazConfigs: store.markazConfigs.filter((m) => m.id !== configId),
          },
        },
        result: true,
      };
    });

    revalidatePath(BOARD_PATH);
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "মারকায সেটআপ মুছে ফেলা যায়নি।" };
  }
}

// ============================================================
// 7. STUDENT REGISTRATION (FROM EXISTING STUDENT RECORDS)
// ============================================================
export async function registerStudentsForBoardExamAction(payload: {
  exam_id: string;
  marhala_id: string;
  student_ids: string[];
  examinee_type?: BoardExamineeType;
}): Promise<{ success?: boolean; addedCount?: number; skippedCount?: number; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.exam_id || !payload.marhala_id) {
    return { error: "বোর্ড পরীক্ষা ও মারহালা নির্বাচন করুন।" };
  }
  if (!Array.isArray(payload.student_ids) || payload.student_ids.length === 0) {
    return { error: "কমপক্ষে একজন শিক্ষার্থী নির্বাচন করুন।" };
  }
  const uniqueStudentIds = Array.from(
    new Set(payload.student_ids.map((id) => String(id || "").trim()).filter(Boolean))
  );
  if (uniqueStudentIds.length === 0) {
    return { error: "কমপক্ষে একজন শিক্ষার্থী নির্বাচন করুন।" };
  }

  try {
    const db = await createAdminClient();
    const { data: studentRows, error: stErr } = await db
      .from("students")
      .select("*, classes(id, name)")
      .eq("madrasa_id", guard.madrasaId)
      .in("id", uniqueStudentIds);

    if (stErr || !studentRows || studentRows.length === 0) {
      return { error: "নির্বাচিত শিক্ষার্থীদের তথ্য পাওয়া যায়নি।" };
    }

    const { data: allStudentsForId } = await db
      .from("students")
      .select("id, created_at")
      .eq("madrasa_id", guard.madrasaId)
      .order("created_at", { ascending: true });

    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const currentMeta = await getMadrasaMetadataUncached(guard.madrasaId);
    const prefix = await getMadrasaPrefixById(guard.madrasaId, currentMeta, db);

    const hydratedMap = new Map<string, any>();
    for (const s of studentRows) {
      const h = hydrateStudentWithMetadata(s, currentMeta);
      hydratedMap.set(String(s.id), {
        ...h,
        _computedCode: getStudentIdNumber(h, allStudentsForId || [h], prefix),
      });
    }

    if (hydratedMap.size !== uniqueStudentIds.length) {
      return { error: "নির্বাচিত শিক্ষার্থীদের এক বা একাধিক এই মাদরাসায় পাওয়া যায়নি।" };
    }

    const outcome = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const exam = store.exams.find((e) => e.id === payload.exam_id);
      if (!exam) throw new Error("বোর্ড পরীক্ষা পাওয়া যায়নি।");
      if (!store.marhalas.some((m) => m.id === payload.marhala_id)) {
        throw new Error("নির্বাচিত মারহালাটি পাওয়া যায়নি।");
      }
      if (
        Array.isArray(exam.marhala_ids) &&
        exam.marhala_ids.length > 0 &&
        !exam.marhala_ids.includes(payload.marhala_id)
      ) {
        throw new Error("নির্বাচিত মারহালাটি এই বোর্ড পরীক্ষার অন্তর্ভুক্ত নয়।");
      }
      const markaz = store.markazConfigs.find(
        (m) => m.exam_id === payload.exam_id && m.marhala_id === payload.marhala_id
      );

      const existingStudentIds = new Set(
        store.registrations
          .filter((r) => r.exam_id === payload.exam_id && r.marhala_id === payload.marhala_id)
          .map((r) => r.student_id)
      );

      let nextSerial = getNextBoardSerialNo(store.registrations, payload.exam_id, payload.marhala_id);
      const now = new Date().toISOString();
      const newRegs: BoardStudentRegistration[] = [];
      let skippedCount = 0;

      for (const sid of uniqueStudentIds) {
        if (existingStudentIds.has(sid)) {
          skippedCount++;
          continue;
        }
        existingStudentIds.add(sid);
        const st = hydratedMap.get(sid);
        if (!st) continue;

        const fullNameBn = `${st.first_name || ""}${st.last_name ? ` ${st.last_name}` : ""}`;
        const className =
          (Array.isArray(st.classes) ? st.classes[0]?.name : st.classes?.name) || st.class_name || "";
        const rawBrn = String(st.nid_or_birth_cert || "");
        const brn17 = /^\d{17}$/.test(rawBrn) ? rawBrn : "";

        newRegs.push({
          id: genId("breg"),
          madrasa_id: guard.madrasaId,
          exam_id: payload.exam_id,
          session_id: exam.session_id || "",
          marhala_id: payload.marhala_id,
          markaz_config_id: markaz?.id || "",
          student_id: sid,
          class_id: String(st.class_id || ""),
          class_name: className,
          student_code: st._computedCode || "",
          serial_no: nextSerial++,
          examinee_type: payload.examinee_type || "REGULAR",
          student_name_bn: fullNameBn,
          student_name_en: "",
          student_name_ar: "",
          father_name_bn: String(st.father_name || ""),
          father_name_en: "",
          father_name_ar: "",
          mother_name_bn: String(st.mother_name || ""),
          mother_name_en: "",
          mother_name_ar: "",
          date_of_birth: String(st.date_of_birth || ""),
          birth_reg_no: brn17,
          bdris_verified_manually: false,
          nid_no: brn17 ? "" : rawBrn,
          guardian_phone: String(st.parent_phone || ""),
          permanent_address: String(st.address || ""),
          photo_url: String(st.photo_url || ""),
          previous_board_roll: "",
          status: "draft",
          created_at: now,
          updated_at: now,
        });
      }

      if (newRegs.length === 0) {
        return { result: { addedCount: 0, skippedCount } };
      }

      return {
        patch: {
          board_exam: {
            ...store,
            registrations: [...store.registrations, ...newRegs],
          },
        },
        result: { addedCount: newRegs.length, skippedCount },
      };
    });

    if (outcome.addedCount > 0) {
      await logAuditEvent({
        madrasaId: guard.madrasaId,
        actorId: guard.userId,
        module: "exams",
        action: "BOARD_STUDENTS_REGISTERED",
        entityType: "board_registration",
        entityId: payload.exam_id,
        summary: `বোর্ড পরীক্ষায় ${outcome.addedCount} জন পরীক্ষার্থী নিবন্ধন করা হয়েছে`,
        metadata: { exam_id: payload.exam_id, marhala_id: payload.marhala_id, addedCount: outcome.addedCount },
      });
    }

    revalidatePath(BOARD_PATH);
    return { success: true, ...outcome };
  } catch (err: any) {
    return { error: err?.message || "পরীক্ষার্থী নিবন্ধন করা যায়নি।" };
  }
}

export async function reorderBoardRegistrationsAction(payload: {
  exam_id: string;
  marhala_id: string;
  ordered_ids: string[];
  adminOverride?: boolean;
  overrideReason?: string;
}): Promise<{ success?: boolean; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  if (!Array.isArray(payload.ordered_ids) || payload.ordered_ids.length === 0) {
    return { error: "পুনর্বিন্যাসের জন্য বৈধ নিবন্ধন তালিকা আবশ্যক।" };
  }

  try {
    const actor = await getActorAdminStatus(guard.userId, guard.madrasaId);
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const { shiftsLocked } = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const beforeMap = new Map(
        store.registrations
          .filter((r) => r.exam_id === payload.exam_id && r.marhala_id === payload.marhala_id)
          .map((r) => [r.id, r])
      );
      if (beforeMap.size === 0) {
        throw new Error("এই পরীক্ষা ও মারহালায় কোনো নিবন্ধন পাওয়া যায়নি।");
      }
      const uniqueOrdered = Array.from(new Set(payload.ordered_ids.map((id) => String(id || "").trim()).filter(Boolean)));
      if (uniqueOrdered.length !== payload.ordered_ids.length || uniqueOrdered.some((id) => !beforeMap.has(id))) {
        throw new Error("পুনর্বিন্যাসের তালিকায় অজানা বা ডুপ্লিকেট নিবন্ধন আইডি রয়েছে।");
      }
      const reordered = reorderRegistrationsByIds(
        store.registrations,
        payload.exam_id,
        payload.marhala_id,
        uniqueOrdered
      );
      const lockedShifted = reordered.some((r) => {
        const prior = beforeMap.get(r.id);
        return prior && isBoardRegistrationLocked(prior.status) && prior.serial_no !== r.serial_no;
      });
      if (lockedShifted && (!actor.isAdmin || !payload.adminOverride || !payload.overrideReason?.trim())) {
        throw new Error(
          "জমা বা নিশ্চিত হওয়া নিবন্ধনের ক্রমিক নম্বর বদলাতে অ্যাডমিন ওভাররাইড ও কারণ আবশ্যক।"
        );
      }
      return {
        patch: { board_exam: { ...store, registrations: reordered } },
        result: { shiftsLocked: lockedShifted },
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      actorName: actor.actorName,
      actorEmail: actor.actorEmail,
      actorRole: actor.actorRole,
      module: "exams",
      action: shiftsLocked ? "BOARD_REGISTRATIONS_REORDERED_OVERRIDE" : "BOARD_REGISTRATIONS_REORDERED",
      entityType: "board_registration",
      entityId: `${payload.exam_id}:${payload.marhala_id}`,
      summary: shiftsLocked
        ? `লককৃত বোর্ড নিবন্ধনের ক্রমিক নম্বর অ্যাডমিন ওভাররাইডে পুনর্বিন্যাস করা হয়েছে (কারণ: ${payload.overrideReason})`
        : `বোর্ড নিবন্ধনের ক্রমিক নম্বর পুনর্বিন্যাস করা হয়েছে (${payload.ordered_ids.length} জন)`,
      metadata: {
        exam_id: payload.exam_id,
        marhala_id: payload.marhala_id,
        ordered_ids: payload.ordered_ids,
        adminOverride: Boolean(payload.adminOverride),
        overrideReason: payload.overrideReason?.trim() || null,
        shiftsLocked,
      },
      severity: shiftsLocked ? "WARNING" : "INFO",
    });

    revalidatePath(BOARD_PATH);
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "ক্রমিক নম্বর পুনর্বিন্যাস করা যায়নি।" };
  }
}

export async function removeBoardRegistrationAction(payload: {
  registration_id: string;
  adminOverride?: boolean;
  overrideReason?: string;
}): Promise<{ success?: boolean; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  try {
    const actor = await getActorAdminStatus(guard.userId, guard.madrasaId);
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));

    const removed = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const target = store.registrations.find((r) => r.id === payload.registration_id);
      if (!target) throw new Error("নিবন্ধন রেকর্ডটি পাওয়া যায়নি।");

      const remaining = store.registrations.filter((r) => r.id !== payload.registration_id);
      const siblingBefore = new Map(
        remaining
          .filter((r) => r.exam_id === target.exam_id && r.marhala_id === target.marhala_id)
          .map((r) => [r.id, r])
      );
      // Keep serial numbers contiguous 1..N
      const siblingIds = remaining
        .filter((r) => r.exam_id === target.exam_id && r.marhala_id === target.marhala_id)
        .sort((a, b) => a.serial_no - b.serial_no)
        .map((r) => r.id);
      const resequenced = reorderRegistrationsByIds(remaining, target.exam_id, target.marhala_id, siblingIds);

      const shiftsLockedSibling = resequenced.some((r) => {
        const prior = siblingBefore.get(r.id);
        return prior && isBoardRegistrationLocked(prior.status) && prior.serial_no !== r.serial_no;
      });

      if (isBoardRegistrationLocked(target.status) || shiftsLockedSibling) {
        if (!actor.isAdmin || !payload.adminOverride || !payload.overrideReason?.trim()) {
          throw new Error(
            isBoardRegistrationLocked(target.status)
              ? "বোর্ডে জমা হওয়া নিবন্ধন মুছতে অ্যাডমিন ওভাররাইড ও কারণ আবশ্যক।"
              : "এই নিবন্ধন মুছলে জমা বা নিশ্চিত হওয়া পরীক্ষার্থীর ক্রমিক নম্বর বদলে যাবে — অ্যাডমিন ওভাররাইড ও কারণ আবশ্যক।"
          );
        }
      }

      return {
        patch: { board_exam: { ...store, registrations: resequenced } },
        result: target,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      actorName: actor.actorName,
      actorEmail: actor.actorEmail,
      actorRole: actor.actorRole,
      module: "exams",
      action: isBoardRegistrationLocked(removed.status)
        ? "BOARD_REGISTRATION_REMOVED_OVERRIDE"
        : "BOARD_REGISTRATION_REMOVED",
      entityType: "board_registration",
      entityId: removed.id,
      entityLabel: removed.student_name_bn || removed.student_code,
      summary: `বোর্ড নিবন্ধন তালিকা থেকে সরানো হয়েছে: ${removed.student_name_bn || removed.student_code}`,
      oldValue: removed,
      metadata: payload.overrideReason ? { overrideReason: payload.overrideReason } : undefined,
      severity: isBoardRegistrationLocked(removed.status) ? "WARNING" : "INFO",
    });

    revalidatePath(BOARD_PATH);
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || "নিবন্ধন মুছে ফেলা যায়নি।" };
  }
}

// ============================================================
// 8. ARABIC + ENGLISH + BANGLA EXACT NAME ENTRY (LOCKED AFTER SUBMIT)
// ============================================================
export async function saveBoardRegistrationNamesAction(payload: {
  registration_id: string;
  student_name_bn: string;
  student_name_en: string;
  student_name_ar: string;
  father_name_bn: string;
  father_name_en: string;
  father_name_ar: string;
  mother_name_bn: string;
  mother_name_en: string;
  mother_name_ar: string;
  date_of_birth: string;
  birth_reg_no: string;
  bdris_verified_manually: boolean;
  examinee_type?: BoardExamineeType;
  previous_board_roll?: string;
  board_reg_no?: string;
  board_roll_no?: string;
  adminOverride?: boolean;
  overrideReason?: string;
}): Promise<{ success?: boolean; registration?: BoardStudentRegistration; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };

  // Validate 17-digit BRN without mutating user input
  const brnCheck = validateBirthRegNo(payload.birth_reg_no);
  if (!brnCheck.valid) {
    return { error: brnCheck.error };
  }
  const hasAnyStudentName = Boolean(
    String(payload.student_name_bn || "").trim() ||
    String(payload.student_name_en || "").trim() ||
    String(payload.student_name_ar || "").trim()
  );
  if (!hasAnyStudentName) {
    return { error: "পরীক্ষার্থীর অন্তত একটি নাম (বাংলা, ইংরেজি বা আরবি) আবশ্যক।" };
  }

  try {
    const actor = await getActorAdminStatus(guard.userId, guard.madrasaId);
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));

    const { before, after, wasLocked } = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const idx = store.registrations.findIndex((r) => r.id === payload.registration_id);
      if (idx === -1) throw new Error("নিবন্ধন রেকর্ডটি পাওয়া যায়নি।");

      const current = store.registrations[idx];
      const locked = isBoardRegistrationLocked(current.status);

      if (locked) {
        if (!actor.isAdmin) {
          throw new Error(
            "বোর্ডে জমা হওয়ার পর নামের ঘরগুলো লক থাকে। সংশোধনের জন্য অ্যাডমিন/মুহতামিম ওভাররাইড প্রয়োজন।"
          );
        }
        if (!payload.adminOverride || !payload.overrideReason?.trim()) {
          throw new Error(
            "লক থাকা নিবন্ধন সংশোধনের জন্য অ্যাডমিন ওভাররাইড চালু করুন এবং স্পষ্ট কারণ লিখুন।"
          );
        }
      }

      const nextBoardRegNo = (payload.board_reg_no ?? current.board_reg_no ?? "").trim();
      const nextBoardRollNo = (payload.board_roll_no ?? current.board_roll_no ?? "").trim();

      if (nextBoardRollNo) {
        const dupRoll = store.registrations.some(
          (r) =>
            r.id !== current.id &&
            r.exam_id === current.exam_id &&
            r.marhala_id === current.marhala_id &&
            String(r.board_roll_no || "").trim() === nextBoardRollNo
        );
        if (dupRoll) {
          throw new Error(`এই মারহালায় বোর্ড রোল নম্বর "${nextBoardRollNo}" ইতিমধ্যে ব্যবহৃত হয়েছে।`);
        }
      }
      if (nextBoardRegNo) {
        const dupReg = store.registrations.some(
          (r) =>
            r.id !== current.id &&
            r.exam_id === current.exam_id &&
            String(r.board_reg_no || "").trim() === nextBoardRegNo
        );
        if (dupReg) {
          throw new Error(`এই বোর্ড পরীক্ষায় রেজিস্ট্রেশন নম্বর "${nextBoardRegNo}" ইতিমধ্যে ব্যবহৃত হয়েছে।`);
        }
      }

      const now = new Date().toISOString();
      // IMPORTANT: Preserve names VERBATIM — do NOT auto-correct spelling, spacing,
      // "Md." / "মোঃ", or punctuation.
      const updated: BoardStudentRegistration = {
        ...current,
        student_name_bn: payload.student_name_bn,
        student_name_en: payload.student_name_en,
        student_name_ar: payload.student_name_ar,
        father_name_bn: payload.father_name_bn,
        father_name_en: payload.father_name_en,
        father_name_ar: payload.father_name_ar,
        mother_name_bn: payload.mother_name_bn,
        mother_name_en: payload.mother_name_en,
        mother_name_ar: payload.mother_name_ar,
        date_of_birth: payload.date_of_birth,
        birth_reg_no: payload.birth_reg_no,
        bdris_verified_manually: Boolean(payload.bdris_verified_manually),
        bdris_verified_at: payload.bdris_verified_manually
          ? current.bdris_verified_at || now
          : undefined,
        examinee_type: payload.examinee_type || current.examinee_type,
        previous_board_roll: payload.previous_board_roll ?? current.previous_board_roll,
        board_reg_no: payload.board_reg_no ?? current.board_reg_no,
        board_roll_no: payload.board_roll_no ?? current.board_roll_no,
        updated_at: now,
      };

      const registrations = [...store.registrations];
      registrations[idx] = updated;

      return {
        patch: { board_exam: { ...store, registrations } },
        result: { before: current, after: updated, wasLocked: locked },
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      actorName: actor.actorName,
      actorEmail: actor.actorEmail,
      actorRole: actor.actorRole,
      module: "exams",
      action: wasLocked ? "BOARD_EXAM_NAME_OVERRIDE" : "BOARD_EXAM_NAME_UPDATED",
      entityType: "board_registration",
      entityId: after.id,
      entityLabel: after.student_name_bn || after.student_name_en || after.student_code,
      summary: wasLocked
        ? `লককৃত বোর্ড নিবন্ধনে অ্যাডমিন ওভাররাইড সংশোধন (কারণ: ${payload.overrideReason})`
        : `বোর্ড পরীক্ষার্থীর নাম ও জন্মনিবন্ধন তথ্য আপডেট করা হয়েছে`,
      oldValue: {
        student_name_bn: before.student_name_bn,
        student_name_en: before.student_name_en,
        student_name_ar: before.student_name_ar,
        father_name_bn: before.father_name_bn,
        father_name_en: before.father_name_en,
        father_name_ar: before.father_name_ar,
        mother_name_bn: before.mother_name_bn,
        mother_name_en: before.mother_name_en,
        mother_name_ar: before.mother_name_ar,
        date_of_birth: before.date_of_birth,
        birth_reg_no: before.birth_reg_no,
      },
      newValue: {
        student_name_bn: after.student_name_bn,
        student_name_en: after.student_name_en,
        student_name_ar: after.student_name_ar,
        father_name_bn: after.father_name_bn,
        father_name_en: after.father_name_en,
        father_name_ar: after.father_name_ar,
        mother_name_bn: after.mother_name_bn,
        mother_name_en: after.mother_name_en,
        mother_name_ar: after.mother_name_ar,
        date_of_birth: after.date_of_birth,
        birth_reg_no: after.birth_reg_no,
      },
      metadata: wasLocked ? { overrideReason: payload.overrideReason, status: after.status } : undefined,
      severity: wasLocked ? "WARNING" : "INFO",
    });

    revalidatePath(BOARD_PATH);
    return { success: true, registration: after };
  } catch (err: any) {
    return { error: err?.message || "নাম ও পরিচয় তথ্য সংরক্ষণ করা যায়নি।" };
  }
}

// ============================================================
// 9. REGISTRATION STATUS PROGRESSION (draft -> submitted -> confirmed)
// ============================================================
export async function updateBoardRegistrationStatusAction(payload: {
  registration_ids: string[];
  status: BoardRegistrationStatus;
}): Promise<{ success?: boolean; updatedCount?: number; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!Array.isArray(payload.registration_ids) || payload.registration_ids.length === 0) {
    return { error: "কমপক্ষে একজন পরীক্ষার্থী নির্বাচন করুন।" };
  }
  const VALID_REG_STATUSES = new Set<BoardRegistrationStatus>(["draft", "submitted", "confirmed"]);
  if (!VALID_REG_STATUSES.has(payload.status)) {
    return { error: "অবৈধ নিবন্ধন স্ট্যাটাস।" };
  }

  try {
    const actor = await getActorAdminStatus(guard.userId, guard.madrasaId);
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));
    const targetIds = new Set(payload.registration_ids.map((id) => String(id || "").trim()).filter(Boolean));
    if (targetIds.size === 0) {
      return { error: "কমপক্ষে একজন পরীক্ষার্থী নির্বাচন করুন।" };
    }

    const updatedCount = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const existingIds = new Set(store.registrations.map((r) => r.id));
      for (const id of targetIds) {
        if (!existingIds.has(id)) {
          throw new Error("নির্বাচিত নিবন্ধন রেকর্ডগুলোর একটি বা একাধিক পাওয়া যায়নি।");
        }
      }
      const now = new Date().toISOString();
      let count = 0;

      const registrations = store.registrations.map((r) => {
        if (!targetIds.has(r.id)) return r;
        if (!isValidBoardStatusTransition(r.status, payload.status, actor.isAdmin)) {
          throw new Error(
            `স্ট্যাটাস '${r.status}' থেকে '${payload.status}'-এ পরিবর্তন করতে অ্যাডমিন অনুমতি প্রয়োজন।`
          );
        }
        count++;
        return {
          ...r,
          status: payload.status,
          submitted_at: payload.status === "submitted" ? now : r.submitted_at,
          submitted_by: payload.status === "submitted" ? actor.actorName : r.submitted_by,
          confirmed_at: payload.status === "confirmed" ? now : r.confirmed_at,
          confirmed_by: payload.status === "confirmed" ? actor.actorName : r.confirmed_by,
          updated_at: now,
        };
      });

      if (count === 0) {
        throw new Error("কোনো নিবন্ধন রেকর্ড হালনাগাদ করা যায়নি।");
      }

      return {
        patch: { board_exam: { ...store, registrations } },
        result: count,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      actorName: actor.actorName,
      actorEmail: actor.actorEmail,
      actorRole: actor.actorRole,
      module: "exams",
      action: "BOARD_REGISTRATION_STATUS_CHANGED",
      entityType: "board_registration",
      summary: `${updatedCount} জন বোর্ড পরীক্ষার্থীর স্ট্যাটাস '${payload.status}' করা হয়েছে`,
      metadata: { registration_ids: payload.registration_ids, status: payload.status },
    });

    revalidatePath(BOARD_PATH);
    return { success: true, updatedCount };
  } catch (err: any) {
    return { error: err?.message || "স্ট্যাটাস আপডেট করা যায়নি।" };
  }
}

// ============================================================
// 10. MANUAL "PAID TO BOARD" FEE RECORD (NO AUTO-INVOICING / NO AUTO-EXPENSE)
// ============================================================
export async function saveBoardFeePaymentAction(payload: {
  exam_id: string;
  marhala_id: string;
  status: BoardPaymentStatus;
  paid_amount: number;
  payment_date: string;
  receipt_ref: string;
  payment_method: string;
  notes?: string;
}): Promise<{ success?: boolean; payment?: BoardFeePaymentRecord; error?: string }> {
  const guard = await requireBoardWriteGuard();
  if (!guard.ok) return { error: guard.error };
  if (!payload.exam_id || !payload.marhala_id) {
    return { error: "বোর্ড পরীক্ষা ও মারহালা নির্বাচন করুন।" };
  }
  const VALID_PAY_STATUSES = new Set<BoardPaymentStatus>(["unpaid", "partial", "paid"]);
  if (!VALID_PAY_STATUSES.has(payload.status)) {
    return { error: "বোর্ড ফি পরিশোধের স্ট্যাটাস সঠিক নয়।" };
  }
  const paidAmount = Number(payload.paid_amount ?? 0);
  if (!Number.isFinite(paidAmount) || paidAmount < 0) {
    return { error: "পরিশোধিত টাকার পরিমাণ সঠিক নয়।" };
  }
  const cleanPaymentDate = (payload.payment_date || "").trim();
  if (cleanPaymentDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanPaymentDate)) {
      return { error: "পরিশোধের তারিখ সঠিক নয় (YYYY-MM-DD)।" };
    }
    const parsed = new Date(`${cleanPaymentDate}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || !parsed.toISOString().startsWith(cleanPaymentDate)) {
      return { error: "পরিশোধের তারিখ সঠিক নয়।" };
    }
  } else if (payload.status !== "unpaid") {
    return { error: "পরিশোধের তারিখ আবশ্যক।" };
  }

  try {
    const actor = await getActorAdminStatus(guard.userId, guard.madrasaId);
    const madrasaInfo = toPublicMadrasaInfo(await getMadrasaInfo(guard.madrasaId));

    const saved = await patchTenantJson(guard.madrasaId, (meta) => {
      const store = hydrateBoardExamStore(guard.madrasaId, meta.board_exam, madrasaInfo);
      const exam = store.exams.find((e) => e.id === payload.exam_id);
      if (!exam) {
        throw new Error("নির্বাচিত বোর্ড পরীক্ষা পাওয়া যায়নি।");
      }
      if (!store.marhalas.some((m) => m.id === payload.marhala_id)) {
        throw new Error("নির্বাচিত মারহালাটি পাওয়া যায়নি।");
      }
      if (
        Array.isArray(exam.marhala_ids) &&
        exam.marhala_ids.length > 0 &&
        !exam.marhala_ids.includes(payload.marhala_id)
      ) {
        throw new Error("নির্বাচিত মারহালাটি এই বোর্ড পরীক্ষার অন্তর্ভুক্ত নয়।");
      }
      const regs = store.registrations.filter(
        (r) => r.exam_id === payload.exam_id && r.marhala_id === payload.marhala_id
      );
      const markaz = store.markazConfigs.find(
        (m) => m.exam_id === payload.exam_id && m.marhala_id === payload.marhala_id
      );
      const summary = computeBoardFeeSummary(regs, markaz);

      if (paidAmount > summary.totalPayable) {
        throw new Error(
          `পরিশোধিত টাকা (৳${paidAmount}) মোট প্রদেয় বোর্ড ফি (৳${summary.totalPayable})-এর চেয়ে বেশি হতে পারবে না।`
        );
      }
      if (payload.status === "unpaid" && paidAmount !== 0) {
        throw new Error("অপরিশোধিত (unpaid) স্ট্যাটাসে পরিশোধিত টাকার পরিমাণ ০ হতে হবে।");
      }
      if (payload.status === "partial" && !(summary.totalPayable > 0 && paidAmount > 0 && paidAmount < summary.totalPayable)) {
        throw new Error("আংশিক (partial) স্ট্যাটাসে পরিশোধিত টাকা ০-এর বেশি এবং মোট প্রদেয় ফি-এর কম হতে হবে।");
      }
      if (payload.status === "paid" && paidAmount !== summary.totalPayable) {
        throw new Error(`সম্পূর্ণ পরিশোধ (paid) স্ট্যাটাসে পরিশোধিত টাকা মোট প্রদেয় ফি (৳${summary.totalPayable})-এর সমান হতে হবে।`);
      }

      const idx = store.boardPayments.findIndex(
        (p) => p.exam_id === payload.exam_id && p.marhala_id === payload.marhala_id
      );

      const record: BoardFeePaymentRecord = {
        id: idx >= 0 ? store.boardPayments[idx].id : genId("bpay"),
        madrasa_id: guard.madrasaId,
        exam_id: payload.exam_id,
        marhala_id: payload.marhala_id,
        markaz_config_id: markaz?.id || "",
        examinee_count: summary.examineeCount,
        fee_per_examinee: summary.feePerExaminee,
        total_payable: summary.totalPayable,
        status: payload.status,
        paid_amount: paidAmount,
        payment_date: cleanPaymentDate,
        receipt_ref: (payload.receipt_ref || "").trim(),
        payment_method: (payload.payment_method || "").trim(),
        notes: (payload.notes || "").trim(),
        recorded_by: actor.actorName,
        updated_at: new Date().toISOString(),
      };

      const boardPayments = [...store.boardPayments];
      if (idx >= 0) boardPayments[idx] = record;
      else boardPayments.push(record);

      return {
        patch: { board_exam: { ...store, boardPayments } },
        result: record,
      };
    });

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: guard.userId,
      actorName: actor.actorName,
      actorEmail: actor.actorEmail,
      actorRole: actor.actorRole,
      module: "exams",
      action: "BOARD_FEE_PAYMENT_RECORDED",
      entityType: "board_fee_payment",
      entityId: saved.id,
      summary: `বোর্ড ফি পরিশোধের ম্যানুয়াল রেকর্ড: স্ট্যাটাস=${saved.status}, পরিশোধ=৳${saved.paid_amount}, রসিদ=${saved.receipt_ref || "—"}`,
      newValue: saved,
    });

    revalidatePath(BOARD_PATH);
    return { success: true, payment: saved };
  } catch (err: any) {
    return { error: err?.message || "বোর্ড ফি পরিশোধের তথ্য সংরক্ষণ করা যায়নি।" };
  }
}
