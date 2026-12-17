"use server";

import { toDhakaDateString, getDhakaYear } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId, getStudents } from "@/app/actions/students";
import { getMadrasaMetadata, saveMadrasaMetadata, AcademicSession } from "@/lib/sessions";
import { getMadrasaInfo } from "@/lib/getMadrasaInfo";
import { submitWorkflowHookApproval } from "@/lib/approval-workflow";
import {
  StudentCertificate,
  CertificateStatus,
  CertificateSnapshot,
  CertificateTypeConfig,
  CertificateTemplateConfig,
  CertificateAuditLog,
  MadrasaCertificateMetadata,
  DEFAULT_CERTIFICATE_TYPES,
  DEFAULT_CERTIFICATE_TEMPLATES,
  generateCertificateToken,
  formatCertificateNumber,
  normalizeStudentIdCode,
  maskCertificateFatherName,
  checkCertificateVerifyRateLimit,
} from "@/lib/certificates";

function parseClaimedHifzParas(raw?: string | null): number {
  if (!raw) return 0;
  const bnToEn = String(raw).replace(/[০-৯]/g, (d) =>
    String("০১২৩৪৫৬৭৮৯".indexOf(d))
  );
  const match = bnToEn.match(/\d+/);
  if (!match) return 0;
  const n = parseInt(match[0], 10);
  return Number.isFinite(n) && n > 0 ? Math.min(30, n) : 0;
}

async function countVerifiedHifzParasForStudent(
  madrasaId: string,
  studentId: string,
  meta: any
): Promise<number> {
  const distinctParas = new Set<number>();
  let explicitMax = 0;

  const addPara = (v: unknown) => {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= 30) distinctParas.add(n);
  };

  for (const hr of Array.isArray(meta?.hifz_records) ? meta.hifz_records : []) {
    if (String(hr?.student_id || hr?.id || "") !== studentId) continue;
    if (Array.isArray(hr?.completed_paras)) {
      for (const p of hr.completed_paras) addPara(p);
    } else {
      const cnt = Number(hr?.memorized_paras ?? hr?.total_paras ?? hr?.completed_paras ?? 0);
      if (Number.isFinite(cnt) && cnt > explicitMax) explicitMax = Math.min(30, Math.floor(cnt));
    }
  }

  try {
    const admin = await createAdminClient();
    const [logsRes, profileRes] = await Promise.all([
      admin
        .from("hifz_logs")
        .select("sabak_para")
        .eq("madrasa_id", madrasaId)
        .eq("student_id", studentId),
      admin
        .from("hifz_student_profiles")
        .select(
          "previously_memorized_paras, current_khatam_paras_done, total_khatams_completed, hifz_category"
        )
        .eq("madrasa_id", madrasaId)
        .eq("student_id", studentId)
        .maybeSingle(),
    ]);

    if (!logsRes?.error && Array.isArray(logsRes?.data)) {
      for (const row of logsRes.data) addPara((row as any)?.sabak_para);
    }

    const prof = !profileRes?.error ? (profileRes?.data as any) : null;
    if (prof) {
      if (Array.isArray(prof.previously_memorized_paras)) {
        for (const p of prof.previously_memorized_paras) addPara(p);
      }
      if (Array.isArray(prof.current_khatam_paras_done)) {
        for (const p of prof.current_khatam_paras_done) addPara(p);
      }
      if (
        Number(prof.total_khatams_completed || 0) > 0 ||
        prof.hifz_category === "khatmi"
      ) {
        explicitMax = 30;
      }
    }
  } catch {
    // Fail-safe: keep whatever was verified from metadata/available tables
  }

  return Math.max(distinctParas.size, explicitMax);
}

/**
 * Get all certificates data, types, templates, audit logs, and stats
 */
export async function getCertificatesData(options?: {
  class_id?: string;
  type_id?: string;
  status?: string;
  search?: string;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const { getUserDataAccessScope } = await import("@/lib/data-access-guards");
    const scope = await getUserDataAccessScope();

    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) {
      return {
        certificates: [],
        types: DEFAULT_CERTIFICATE_TYPES,
        templates: DEFAULT_CERTIFICATE_TEMPLATES,
        auditLogs: [],
        stats: { total: 0, issued: 0, pending: 0, revoked: 0, reissued: 0 },
      };
    }

    const meta = await getMadrasaMetadata(madrasaId);
    let certificates: StudentCertificate[] = meta.certificates || [];
    let types: CertificateTypeConfig[] = meta.certificate_types || DEFAULT_CERTIFICATE_TYPES;
    let templates: CertificateTemplateConfig[] = meta.certificate_templates || DEFAULT_CERTIFICATE_TEMPLATES;
    let auditLogs: CertificateAuditLog[] = meta.certificate_audit_logs || [];

    // Normalize IDs to standard format (e.g. CERT-480001 / 480001)
    let isModified = false;
    certificates = certificates.map((cert, idx) => {
      const stdCode = normalizeStudentIdCode(
        cert.snapshot?.student_id_code || cert.certificate_number || cert.snapshot?.roll_number,
        idx + 1
      );
      const prefix = meta.certificate_prefix || "CERT";
      const stdCertNum = `${prefix}-${stdCode}`;
      if (cert.certificate_number !== stdCertNum || cert.snapshot?.student_id_code !== stdCode) {
        isModified = true;
      }
      return {
        ...cert,
        certificate_number: stdCertNum,
        snapshot: {
          ...cert.snapshot,
          student_id_code: stdCode,
        },
      };
    });

    if (isModified) {
      meta.certificates = certificates;
      const saved = await saveMadrasaMetadata(madrasaId, meta);
      if (!saved) {
        console.warn("Failed to persist normalized certificate numbers for madrasa:", madrasaId);
      }
    }

    // Security Filter: If user is restricted (parent or teacher without global view perm), filter certificates & audit logs by allowed student IDs
    const allCerts: StudentCertificate[] = scope.isUnrestricted
      ? (meta.certificates || [])
      : (meta.certificates || []).filter((c: StudentCertificate) =>
          scope.allowedStudentIds.includes(c.student_id)
        );

    if (!scope.isUnrestricted) {
      if (scope.allowedStudentIds.length === 0) {
        certificates = [];
        auditLogs = [];
      } else {
        certificates = certificates.filter((c) => scope.allowedStudentIds.includes(c.student_id));
        const allowedCertIds = new Set(allCerts.map((c) => c.id));
        auditLogs = auditLogs.filter((log) => allowedCertIds.has(log.certificate_id));
      }
    }

    // Filter by options
    if (options?.status && options.status !== "ALL") {
      certificates = certificates.filter((c) => c.status === options.status);
    }
    if (options?.type_id && options.type_id !== "ALL") {
      certificates = certificates.filter((c) => c.certificate_type_id === options.type_id);
    }
    if (options?.search) {
      const q = options.search.toLowerCase().trim();
      certificates = certificates.filter(
        (c) =>
          c.certificate_number.toLowerCase().includes(q) ||
          c.snapshot.student_name.toLowerCase().includes(q) ||
          c.snapshot.student_id_code.toLowerCase().includes(q) ||
          c.snapshot.roll_number?.toLowerCase().includes(q)
      );
    }

    const stats = {
      total: allCerts.length,
      issued: allCerts.filter((c) => c.status === "ISSUED").length,
      pending: allCerts.filter((c) => c.status === "PENDING_APPROVAL" || c.status === "DRAFT").length,
      revoked: allCerts.filter((c) => c.status === "REVOKED" || c.status === "VOIDED").length,
      reissued: allCerts.filter((c) => c.status === "REISSUED").length,
    };

    return {
      certificates,
      types,
      templates,
      auditLogs,
      stats,
    };
  } catch (err) {
    console.error("Error fetching certificates data:", err);
    return {
      certificates: [],
      types: DEFAULT_CERTIFICATE_TYPES,
      templates: DEFAULT_CERTIFICATE_TEMPLATES,
      auditLogs: [],
      stats: { total: 0, issued: 0, pending: 0, revoked: 0, reissued: 0 },
    };
  }
}

/**
 * Issue a certificate for a student
 */
export async function issueStudentCertificate(payload: {
  student_id: string;
  certificate_type_id: string;
  template_id?: string;
  purpose?: string;
  additional_statement?: string;
  issue_date?: string;
  expiry_date?: string;
  status?: CertificateStatus;
  
  // Custom fields
  dues_status?: "CLEARED" | "HAS_DUES";
  dues_amount?: number;
  library_status?: "CLEARED" | "PENDING";
  hostel_status?: "CLEARED" | "PENDING";
  conduct_grade?: string;
  reason_for_leaving?: string;
  last_attendance_date?: string;
  hifz_para_completed?: string;
  exam_result?: {
    exam_title?: string;
    gpa?: string;
    grade?: string;
    total_marks?: string;
    position?: string;
  };

  mohtamim_signature?: boolean;
  principal_signature?: boolean;
  teacher_signature?: boolean;
  show_seal?: boolean;
  _approvalBypass?: boolean;
}) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) {
      return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };
    }

    const authUser = await getAuthUser();
    const operatorName = authUser?.email?.split("@")[0] || "Admin Staff";

    if (!payload._approvalBypass && authUser) {
      const hook = await submitWorkflowHookApproval({
        madrasaId,
        actorId: authUser.id,
        actorName: authUser.user_metadata?.full_name || operatorName,
        actorRole: authUser.user_metadata?.role || "staff",
        requestType: "CERTIFICATE_ISSUE",
        amount: 0,
        title: `সনদপত্র ইস্যু অনুমোদন (${payload.certificate_type_id})`,
        description: payload.purpose || "শিক্ষার্থীকে সনদপত্র প্রদান",
        entityType: "certificate",
        targetId: payload.student_id,
        payload: { action: "issue_certificate", certificatePayload: payload },
      });
      if (hook.matched) {
        return {
          success: true,
          pendingApproval: true,
          approvalRequestId: hook.approvalRequestId,
          message: "সনদপত্র ইস্যুর জন্য অনুমোদনের আবেদন পাঠানো হয়েছে।",
        };
      }
    }

    const supabase = await createClient();
    const madrasaInfo = await getMadrasaInfo(madrasaId);

    // Fetch Student Record (strict tenant scope)
    const { data: student, error: stErr } = await supabase
      .from("students")
      .select("*, classes(name)")
      .eq("madrasa_id", madrasaId)
      .eq("id", payload.student_id)
      .single();

    if (stErr || !student) {
      return { error: "শিক্ষার্থীর ডাটাবেজ তথ্য পাওয়া যায়নি।" };
    }

    // Metadata
    const meta = await getMadrasaMetadata(madrasaId);
    const certs: StudentCertificate[] = meta.certificates || [];
    const types: CertificateTypeConfig[] = meta.certificate_types || DEFAULT_CERTIFICATE_TYPES;
    const auditLogs: CertificateAuditLog[] = meta.certificate_audit_logs || [];
    let counter = (meta.certificate_counter || 0) + 1;
    const prefix = meta.certificate_prefix || "CERT";

    // Target Certificate Type
    const certType = types.find((t) => t.id === payload.certificate_type_id) || types[0];

    // Current Session
    const sessions: AcademicSession[] = meta.sessions || [];
    const currentSession = sessions.find((s) => s.is_current) || sessions[0];

    const yearShort = String(getDhakaYear());
    const rawStudentIdCode = normalizeStudentIdCode(
      student.student_id || student.id_number || (student.roll_number ? `480${String(student.roll_number).padStart(3, "0")}` : `${480000 + counter}`),
      counter
    );
    const certNumber = formatCertificateNumber(prefix, yearShort, counter, rawStudentIdCode);
    const verificationToken = generateCertificateToken();

    // Snapshot
    const snapshot: CertificateSnapshot = {
      student_name: `${student.first_name} ${student.last_name || ""}`.trim(),
      student_id_code: rawStudentIdCode,
      father_name: student.father_name || "—",
      mother_name: student.mother_name || "—",
      guardian_name: student.guardian_name || student.father_name || "—",
      class_name: student.classes?.name || "জামাতভুক্ত নয়",
      roll_number: student.roll_number ? String(student.roll_number) : "—",
      session_name: currentSession ? currentSession.name : "১৪৪৭-৪৮ হিজরি",
      hijri_year: currentSession ? currentSession.hijri_year : "১৪৪৭-৪৮",
      academic_year: currentSession ? currentSession.academic_year : "২০২৬-২৭",
      admission_date: student.created_at ? toDhakaDateString(new Date(student.created_at)) : "—",
      leaving_date: payload.last_attendance_date || toDhakaDateString(),
      date_of_birth: student.date_of_birth || "—",
      address: student.address || "—",
      madrasa_name: madrasaInfo?.name || "মাদরাসা",
      madrasa_address: madrasaInfo?.address || "",
      madrasa_phone: madrasaInfo?.phone || "—",
      principal_name: madrasaInfo?.principal_name || "",
      photo_url: student.photo_url || undefined,
    };

    // Prevent bypassing requires_approval via client-supplied status: "ISSUED"
    const initialStatus: CertificateStatus = certType.requires_approval
      ? payload.status === "DRAFT"
        ? "DRAFT"
        : "PENDING_APPROVAL"
      : payload.status === "DRAFT" || payload.status === "PENDING_APPROVAL"
        ? payload.status
        : "ISSUED";

    let hifzParaUnverified: boolean | undefined;
    const claimedParas =
      parseClaimedHifzParas(payload.hifz_para_completed) ||
      (certType.category === "HIFZ" ? 30 : 0);
    if (claimedParas > 0) {
      const verifiedParas = await countVerifiedHifzParasForStudent(
        madrasaId,
        String(student.id),
        meta
      );
      hifzParaUnverified = verifiedParas < claimedParas;
    }

    const now = new Date().toISOString();
    const issueDateStr = payload.issue_date || toDhakaDateString();

    const newCert: StudentCertificate = {
      id: `cert_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      madrasa_id: madrasaId,
      student_id: student.id,
      session_id: currentSession ? currentSession.id : "default_session",
      certificate_type_id: certType.id,
      certificate_type_title: certType.title_bn,
      template_id: payload.template_id || certType.default_template_id || "classic",
      certificate_number: certNumber,
      verification_token: verificationToken,
      issue_date: issueDateStr,
      expiry_date: payload.expiry_date || undefined,
      status: initialStatus,
      purpose: payload.purpose || "দাপ্তরিক প্রয়োজন",
      additional_statement: payload.additional_statement || "",
      
      dues_status: payload.dues_status || "CLEARED",
      dues_amount: payload.dues_amount || 0,
      library_status: payload.library_status || "CLEARED",
      hostel_status: payload.hostel_status || "CLEARED",
      conduct_grade: payload.conduct_grade || "উত্তম",
      reason_for_leaving: payload.reason_for_leaving || "",
      last_attendance_date: payload.last_attendance_date || "",
      hifz_para_completed: payload.hifz_para_completed || "",
      ...(hifzParaUnverified !== undefined
        ? { hifz_para_unverified: hifzParaUnverified }
        : {}),
      exam_result: payload.exam_result,

      mohtamim_signature: payload.mohtamim_signature ?? false,
      principal_signature: payload.principal_signature ?? false,
      teacher_signature: payload.teacher_signature ?? false,
      show_seal: payload.show_seal ?? false,

      issued_by: operatorName,
      snapshot: snapshot,
      created_at: now,
      updated_at: now,
    };

    // Audit Log
    const newLog: CertificateAuditLog = {
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "CREATED",
      user_name: operatorName,
      certificate_id: newCert.id,
      certificate_number: certNumber,
      student_name: snapshot.student_name,
      details: `সনদপত্র '${certType.title_bn}' (${certNumber}) জেনারেট করা হয়েছে।`,
      created_at: now,
    };

    // Save
    meta.certificates = [newCert, ...certs];
    meta.certificate_counter = counter;
    meta.certificate_audit_logs = [newLog, ...auditLogs];

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "সনদ ডাটা সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    return { success: true, certificate: newCert };
  } catch (err: any) {
    console.error("Error issuing certificate:", err);
    return { error: err.message || "সনদ তৈরির সময়ে অভ্যন্তরীণ সমস্যা হয়েছে।" };
  }
}

/**
 * Bulk generate certificates for a class or selection
 */
export async function bulkGenerateCertificates(payload: {
  class_id?: string;
  certificate_type_id: string;
  template_id?: string;
  issue_date?: string;
}) {
  const __authz = await writeGuard("certificates");
  if (!__authz.allowed) return __authz.fallback;

  try {
    const madrasaId = __authz.madrasaId || (await getAuthMadrasaId());
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    const supabase = await createClient();
    let query = supabase
      .from("students")
      .select("*, classes(name)")
      .eq("madrasa_id", madrasaId);
    if (payload.class_id && payload.class_id !== "ALL") {
      query = query.eq("class_id", payload.class_id);
    }
    const { data: studentList, error } = await query;
    if (error || !studentList || studentList.length === 0) {
      return { error: "কোনো শিক্ষার্থী পাওয়া যায়নি।" };
    }

    let createdCount = 0;
    const generatedCerts: StudentCertificate[] = [];

    for (const student of studentList) {
      const res = await issueStudentCertificate({
        student_id: student.id,
        certificate_type_id: payload.certificate_type_id,
        template_id: payload.template_id,
        issue_date: payload.issue_date,
      });
      if (res.success && res.certificate) {
        createdCount++;
        generatedCerts.push(res.certificate);
      }
    }

    return { success: true, count: createdCount, certificates: generatedCerts };
  } catch (err: any) {
    console.error("Error bulk generating certificates:", err);
    return { error: err.message || "বাল্ক সনদ তৈরি ব্যর্থ হয়েছে।" };
  }
}

/**
 * Approve pending certificate
 */
export async function approveCertificate(certificateId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    const authUser = await getAuthUser();
    const operatorName = authUser?.email?.split("@")[0] || "Mohtamim";

    const meta = await getMadrasaMetadata(madrasaId);
    const certs: StudentCertificate[] = meta.certificates || [];
    const target = certs.find((c) => c.id === certificateId);

    if (!target) return { error: "সনদপত্র রেকর্ড পাওয়া যায়নি।" };

    target.status = "ISSUED";
    target.approved_by = operatorName;
    target.updated_at = new Date().toISOString();

    const auditLogs: CertificateAuditLog[] = meta.certificate_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "APPROVED",
      user_name: operatorName,
      certificate_id: target.id,
      certificate_number: target.certificate_number,
      student_name: target.snapshot.student_name,
      details: `সনদপত্র ${target.certificate_number} কর্তৃপক্ষের দ্বারা অনুমোদিত ও অফিশিয়ালি ইস্যু হয়েছে।`,
      created_at: new Date().toISOString(),
    });

    meta.certificates = certs;
    meta.certificate_audit_logs = auditLogs;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "সনদ অনুমোদন সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    return { success: true, certificate: target };
  } catch (err: any) {
    return { error: err.message || "সনদ অনুমোদন ব্যর্থ হয়েছে।" };
  }
}

/**
 * Revoke certificate
 */
export async function revokeCertificate(certificateId: string, reason: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    const authUser = await getAuthUser();
    const operatorName = authUser?.email?.split("@")[0] || "Admin";

    const meta = await getMadrasaMetadata(madrasaId);
    const certs: StudentCertificate[] = meta.certificates || [];
    const target = certs.find((c) => c.id === certificateId);

    if (!target) return { error: "সনদপত্র রেকর্ড পাওয়া যায়নি।" };

    const now = new Date().toISOString();
    target.status = "REVOKED";
    target.revoked_reason = reason || "ভুল তথ্যের কারণে অথবা বাতিল অনুরোধের প্রেক্ষিতে।";
    target.revoked_at = now;
    target.revoked_by = operatorName;
    target.updated_at = now;

    const auditLogs: CertificateAuditLog[] = meta.certificate_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "REVOKED",
      user_name: operatorName,
      certificate_id: target.id,
      certificate_number: target.certificate_number,
      student_name: target.snapshot.student_name,
      details: `সনদপত্র ${target.certificate_number} বাতিল (Revoked) করা হয়েছে। কারণ: ${target.revoked_reason}`,
      created_at: now,
    });

    meta.certificates = certs;
    meta.certificate_audit_logs = auditLogs;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "সনদ বাতিলের তথ্য সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সনদ বাতিল করা সম্ভব হয়নি।" };
  }
}

/**
 * Delete a certificate permanently
 */
export async function deleteCertificate(certificateId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    const authUser = await getAuthUser();
    const operatorName = authUser?.email?.split("@")[0] || "Admin";

    const meta = await getMadrasaMetadata(madrasaId);
    let certs: StudentCertificate[] = meta.certificates || [];
    const target = certs.find((c) => c.id === certificateId);

    if (!target) return { error: "সনদপত্র রেকর্ড পাওয়া যায়নি।" };

    meta.certificates = certs.filter((c) => c.id !== certificateId);

    const auditLogs: CertificateAuditLog[] = meta.certificate_audit_logs || [];
    auditLogs.unshift({
      id: `log_${Date.now()}`,
      madrasa_id: madrasaId,
      action: "DELETED",
      user_name: operatorName,
      certificate_id: certificateId,
      certificate_number: target.certificate_number,
      student_name: target.snapshot.student_name,
      details: `সনদপত্র ${target.certificate_number} রেকর্ডটি মুছে ফেলা হয়েছে।`,
      created_at: new Date().toISOString(),
    });

    meta.certificate_audit_logs = auditLogs;
    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) {
      return { error: "সনদপত্র মুছে ফেলার তথ্য সংরক্ষণ করা সম্ভব হয়নি।" };
    }

    return { success: true };
  } catch (err: any) {
    return { error: err.message || "সনদপত্র মুছে ফেলা সম্ভব হয়নি।" };
  }
}

/**
 * Reissue certificate
 */
export async function reissueCertificate(certificateId: string, reason: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    const certs: StudentCertificate[] = meta.certificates || [];
    const target = certs.find((c) => c.id === certificateId);

    if (!target) return { error: "সনদপত্র রেকর্ড পাওয়া যায়নি।" };

    // 1. Revoke existing card
    const revokeRes = await revokeCertificate(certificateId, `রি-ইস্যুর কারণে পুরানো সনদ বাতিল (${reason || "পুনরায় প্রদান"})`);
    if (revokeRes.error) return { error: revokeRes.error };

    // 2. Issue new certificate for student
    const issueRes = await issueStudentCertificate({
      student_id: target.student_id,
      certificate_type_id: target.certificate_type_id,
      template_id: target.template_id,
      purpose: target.purpose,
      additional_statement: target.additional_statement,
      dues_status: target.dues_status,
      dues_amount: target.dues_amount,
      library_status: target.library_status,
      hostel_status: target.hostel_status,
      conduct_grade: target.conduct_grade,
      reason_for_leaving: target.reason_for_leaving,
      last_attendance_date: target.last_attendance_date,
      hifz_para_completed: target.hifz_para_completed,
      exam_result: target.exam_result,
      status: "ISSUED",
    });

    if ((issueRes as any)?.pendingApproval) {
      return issueRes;
    }

    if (issueRes.error || !issueRes.certificate) {
      return { error: issueRes.error || "নতুন সনদ জেনারেট ব্যর্থ হয়েছে।" };
    }

    // Link records
    const updatedMeta = await getMadrasaMetadata(madrasaId);
    const updatedCerts: StudentCertificate[] = updatedMeta.certificates || [];

    const oldCert = updatedCerts.find((c) => c.id === certificateId);
    const newCert = updatedCerts.find((c) => c.id === issueRes.certificate?.id);

    if (oldCert && newCert) {
      oldCert.status = "REISSUED";
      oldCert.reissued_to_id = newCert.id;
      newCert.reissued_from_id = oldCert.id;

      const saved = await saveMadrasaMetadata(madrasaId, updatedMeta);
      if (!saved) {
        return { error: "রি-ইস্যু সংযোগ সংরক্ষণ করা সম্ভব হয়নি।" };
      }
    }

    return { success: true, newCertificate: newCert };
  } catch (err: any) {
    return { error: err.message || "রি-ইস্যু প্রক্রিয়া ব্যর্থ হয়েছে।" };
  }
}

/**
 * Update certificate template configurations
 */
export async function saveCertificateTemplates(templates: CertificateTemplateConfig[]) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("certificates");
    if (!__authz.allowed) return __authz.fallback;
  }

  try {
    const madrasaId = await getAuthMadrasaId();
    if (!madrasaId) return { error: "মাদরাসা আইডি পাওয়া যায়নি।" };

    const meta = await getMadrasaMetadata(madrasaId);
    meta.certificate_templates = templates;

    const saved = await saveMadrasaMetadata(madrasaId, meta);
    if (!saved) return { error: "টেমপ্লেট সেটিং সংরক্ষণ হয়নি।" };

    return { success: true };
  } catch (err: any) {
    return { error: err.message || "টেমপ্লেট আপডেট ব্যর্থ হয়েছে।" };
  }
}

/**
 * Public Verification API for QR Code scanner
 */
export async function verifyCertificateByToken(token: string) {
  try {
    let clientKey = "public";
    try {
      const { headers } = await import("next/headers");
      const h = await headers();
      const fwd = h.get("x-forwarded-for") || h.get("x-real-ip") || "";
      const ip = fwd.split(",")[0]?.trim();
      if (ip) clientKey = ip;
    } catch {
      // outside Next.js request context (e.g., unit tests)
    }

    const limit = checkCertificateVerifyRateLimit(clientKey);
    if (!limit.allowed) {
      return {
        isValid: false,
        reason: "অতিরিক্ত যাচাই অনুরোধ করা হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
      };
    }

    const q = String(token || "").trim();
    if (!q || q.length < 16) {
      return { isValid: false, reason: "বৈধ যাচাইকরণ টোকেন প্রদান করা হয়নি।" };
    }

    const supabase = await createAdminClient();
    const { data: madrasas } = await supabase.from("madrasas").select("id, name, registration_no");

    if (!madrasas || madrasas.length === 0) {
      return { isValid: false, reason: "মাদরাসা তথ্যভান্ডার পাওয়া যায়নি।" };
    }

    for (const m of madrasas) {
      if (!m.registration_no || !m.registration_no.startsWith("{")) continue;
      try {
        const meta: MadrasaCertificateMetadata = JSON.parse(m.registration_no);
        const certs: StudentCertificate[] = meta.certificates || [];
        // Strictly match verification_token only — never allow enumeration by certificate_number
        const found = certs.find((c) => Boolean(c.verification_token) && c.verification_token === q);

        if (found) {
          // Track verification count & timestamp for security auditing
          const nowIso = new Date().toISOString();
          found.verification_count = (found.verification_count || 0) + 1;
          found.last_verified_at = nowIso;
          const currentLogs = found.verification_logs || [];
          found.verification_logs = [
            { verified_at: nowIso, status: found.status },
            ...currentLogs.slice(0, 49),
          ];

          // Record in central verification audit logs in madrasa metadata
          const centralLogs: any[] = (meta as any).verification_logs || [];
          const newCentralLog = {
            id: `vlog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            madrasa_id: m.id,
            doc_type: "CERTIFICATE",
            doc_number: found.certificate_number,
            doc_title: found.certificate_type_title || "অফিশিয়াল সনদপত্র",
            student_name: found.snapshot.student_name,
            student_id_code: found.snapshot.student_id_code,
            class_name: found.snapshot.class_name,
            roll_number: found.snapshot.roll_number,
            verified_at: nowIso,
            status: found.status,
            verification_count: found.verification_count,
          };
          (meta as any).verification_logs = [newCentralLog, ...centralLogs.slice(0, 199)];

          // Asynchronously persist updated metadata
          saveMadrasaMetadata(m.id, meta as any).catch((e) =>
            console.error("Failed to save verification log to metadata:", e)
          );

          const isRevoked = found.status === "REVOKED" || found.status === "VOIDED";
          const isReissued = found.status === "REISSUED";
          const isPending = found.status === "PENDING_APPROVAL" || found.status === "DRAFT";

          if (isRevoked) {
            return {
              isValid: false,
              status: found.status,
              reason: `এই সনদপত্রটি কর্তৃপক্ষ দ্বারা বাতিল (REVOKED) করা হয়েছে। কারণ: ${found.revoked_reason || "অনির্দিষ্ট"}`,
              certificateNumber: found.certificate_number,
              studentName: found.snapshot.student_name,
              madrasaName: found.snapshot.madrasa_name,
              verificationCount: found.verification_count,
              lastVerifiedAt: found.last_verified_at,
            };
          }

          if (isReissued) {
            return {
              isValid: false,
              status: found.status,
              reason: `এই সনদটির পরিবর্তে নতুন একটি সনদ রি-ইস্যু করা হয়েছে। আগের এই সনদটি অকার্যকর।`,
              certificateNumber: found.certificate_number,
              studentName: found.snapshot.student_name,
              madrasaName: found.snapshot.madrasa_name,
              verificationCount: found.verification_count,
              lastVerifiedAt: found.last_verified_at,
            };
          }

          if (isPending) {
            return {
              isValid: false,
              status: found.status,
              reason: `সনদটি এখনো কর্তৃপক্ষের চূড়ান্ত অনুমোদনের অপেক্ষায় রয়েছে।`,
              certificateNumber: found.certificate_number,
              studentName: found.snapshot.student_name,
              madrasaName: found.snapshot.madrasa_name,
              verificationCount: found.verification_count,
              lastVerifiedAt: found.last_verified_at,
            };
          }

          // Check Expiry if exists
          if (found.expiry_date) {
            const expDate = new Date(found.expiry_date);
            if (expDate < new Date()) {
              return {
                isValid: false,
                status: "EXPIRED",
                reason: `সনদটির মেয়াদ ${found.expiry_date} তারিখে উত্তীর্ণ হয়ে গেছে।`,
                certificateNumber: found.certificate_number,
                studentName: found.snapshot.student_name,
                madrasaName: found.snapshot.madrasa_name,
                verificationCount: found.verification_count,
                lastVerifiedAt: found.last_verified_at,
              };
            }
          }

          // Minimal public projection (no student photo, masked father name)
          return {
            isValid: true,
            status: found.status,
            certificate: {
              certificateNumber: found.certificate_number,
              typeTitle: found.certificate_type_title,
              issueDate: found.issue_date,
              studentName: found.snapshot.student_name,
              studentIdCode: found.snapshot.student_id_code,
              fatherName: maskCertificateFatherName(found.snapshot.father_name),
              className: found.snapshot.class_name,
              rollNumber: found.snapshot.roll_number,
              sessionName: found.snapshot.session_name,
              madrasaName: found.snapshot.madrasa_name,
            },
            verificationCount: found.verification_count,
            lastVerifiedAt: found.last_verified_at,
            verifiedAt: nowIso,
          };
        }
      } catch (err) {
        // continue
      }
    }

    return { isValid: false, reason: "প্রদত্ত টোকেনের কোনো সনদপত্র পাওয়া যায়নি।" };
  } catch (err: any) {
    console.error("Error verifying certificate:", err);
    return { isValid: false, reason: "যাচাইকরণের সময় সার্ভার ত্রুটি ঘটেছে।" };
  }
}

/**
 * Get all certificates for a single student (for profile detail & student portal)
 */
export async function getStudentCertificates(studentId: string) {
  try {
    const { getUserDataAccessScope } = await import("@/lib/data-access-guards");
    const scope = await getUserDataAccessScope();

    if (!scope.isUnrestricted && !scope.allowedStudentIds.includes(studentId)) {
      console.warn(`Unauthorized access attempt to certificates of student ${studentId}`);
      return [];
    }

    const madrasaId = scope.madrasaId;
    if (!madrasaId) return [];

    const meta = await getMadrasaMetadata(madrasaId);
    const certs: StudentCertificate[] = meta.certificates || [];
    return certs.filter((c) => c.student_id === studentId && (scope.isUnrestricted || ["ISSUED","REISSUED"].includes(c.status)));
  } catch (err) {
    console.error("Error getting student certificates:", err);
    return [];
  }
}
