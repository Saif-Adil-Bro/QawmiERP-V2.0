"use client";

import { toDhakaDateString } from "@/lib/date-utils";
import { useState, useEffect, useTransition } from "react";
import {
  StudentCertificate,
  CertificateTypeConfig,
  CertificateTemplateConfig,
  CertificateAuditLog,
  normalizeStudentIdCode,
} from "@/lib/certificates";
import {
  issueStudentCertificate,
  bulkGenerateCertificates,
  approveCertificate,
  revokeCertificate,
  reissueCertificate,
  deleteCertificate,
  getCertificatesData,
} from "@/app/actions/certificates";
import CertificateDocumentView from "@/app/components/CertificateDocumentView";
import { usePermissions } from "@/components/permissions/PermissionContext";
import PendingApprovalBanner from "@/components/permissions/PendingApprovalBanner";
import { useStepUpAction } from "@/components/security/useStepUpAction";
import {
  Award,
  Plus,
  Search,
  Filter,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Printer,
  Eye,
  X,
  FileText,
  Users,
  ShieldCheck,
  History,
  Check,
  Send,
  Sparkles,
  Trash2,
  Clock,
  ExternalLink,
} from "lucide-react";
import Link from "next/link";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { getStudentIdNumber, isUuid, setActiveMadrasaPrefix, setActiveShowStudentIdPrefix } from "@/lib/student-utils";
import { resolveShowStudentIdPrefix } from "@/lib/madrasa-prefix";

interface CertificateClientProps {
  selectedStudent: any;
  certificateType: string;
  madrasaInfo: any;
  students: any[];
  classes: any[];
  exams: any[];
  initialStudentId?: string;
  initialCertData: {
    certificates: StudentCertificate[];
    types: CertificateTypeConfig[];
    templates: CertificateTemplateConfig[];
    auditLogs: CertificateAuditLog[];
    stats: { total: number; issued: number; pending: number; revoked: number; reissued: number };
  };
}

export default function CertificateClient({
  selectedStudent,
  certificateType,
  madrasaInfo,
  students,
  classes,
  exams,
  initialStudentId,
  initialCertData,
}: CertificateClientProps) {
  const { hasPermission, summary } = usePermissions();
  const roles = summary?.roles || [];
  const isSuperAdminOrMuhtamim = roles.includes("super_admin") || roles.includes("muhtamim");

  const canCreate = hasPermission("certificate.create") || hasPermission("certificate.issue") || isSuperAdminOrMuhtamim || roles.includes("admin") || roles.includes("exam_manager") || roles.includes("office_staff");
  const canApprove = hasPermission("certificate.issue") || isSuperAdminOrMuhtamim || roles.includes("exam_manager");
  const canRevoke = hasPermission("certificate.revoke") || isSuperAdminOrMuhtamim;

  const showStudentIdPrefix = resolveShowStudentIdPrefix(madrasaInfo);
  const madrasaPrefix = showStudentIdPrefix
    ? (
        madrasaInfo?.prefix ||
        madrasaInfo?.short_code ||
        madrasaInfo?.metadata?.prefix ||
        ""
      ).trim().toUpperCase()
    : "";

  useEffect(() => {
    setActiveShowStudentIdPrefix(showStudentIdPrefix);
    setActiveMadrasaPrefix(madrasaPrefix);
  }, [showStudentIdPrefix, madrasaPrefix]);

  const [activeTab, setActiveTab] = useState<"list" | "create" | "bulk" | "audit" | "verification_logs">("list");
  const [selectedCertHistory, setSelectedCertHistory] = useState<StudentCertificate | null>(null);
  const [isPending, startTransition] = useTransition();
  const [pendingApproval, setPendingApproval] = useState<{ message?: string; requestId?: string } | null>(null);
  const { runWithStepUp, stepUpModal } = useStepUpAction();

  // Master State
  const [certData, setCertData] = useState(initialCertData);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTypeFilter, setSelectedTypeFilter] = useState("ALL");
  const [selectedStatusFilter, setSelectedStatusFilter] = useState("ALL");

  // Selected for View / Print Modal
  const [viewingCert, setViewingCert] = useState<StudentCertificate | null>(null);

  // Revoke / Reject Modal State
  const [revokingCert, setRevokingCert] = useState<StudentCertificate | null>(null);
  const [revokeReason, setRevokeReason] = useState("");

  // Delete Modal State
  const [deletingCert, setDeletingCert] = useState<StudentCertificate | null>(null);

  // Reissue Modal State
  const [reissuingCert, setReissuingCert] = useState<StudentCertificate | null>(null);
  const [reissueReason, setReissueReason] = useState("");

  // Single Issue Form State
  const [formStudentId, setFormStudentId] = useState(initialStudentId || selectedStudent?.id || (students[0]?.id || ""));
  const [studentSearchText, setStudentSearchText] = useState("");

  // Sync initial student if students array loaded after mount
  useEffect(() => {
    if (!formStudentId && students && students.length > 0) {
      setFormStudentId(students[0].id);
    }
  }, [students, formStudentId]);
  const [formTypeId, setFormTypeId] = useState(certificateType || certData.types[0]?.id || "char_cert");
  const [formTemplateId, setFormTemplateId] = useState(certData.templates[0]?.id || "classic");
  const [formPurpose, setFormPurpose] = useState("উচ্চশিক্ষা / চাকরি / অফিশিয়াল প্রয়োজন");
  const [formStatement, setFormStatement] = useState("");
  const [formIssueDate, setFormIssueDate] = useState(toDhakaDateString());
  const [formExpiryDate, setFormExpiryDate] = useState("");

  // Custom Category Fields
  const [formDuesStatus, setFormDuesStatus] = useState<"CLEARED" | "HAS_DUES">("CLEARED");
  const [formDuesAmount, setFormDuesAmount] = useState<number>(0);
  const [formConductGrade, setFormConductGrade] = useState("উত্তম");
  const [formReasonForLeaving, setFormReasonForLeaving] = useState("পড়াশোনা সমাপ্তি");
  const [formLastAttendance, setFormLastAttendance] = useState(toDhakaDateString());

  // Exam Result
  const [formExamTitle, setFormExamTitle] = useState("");
  const [formGpa, setFormGpa] = useState("5.00");
  const [formGrade, setFormGrade] = useState("A+");
  const [formPosition, setFormPosition] = useState("১ম");

  // Signatures
  const [formMohtamim, setFormMohtamim] = useState(true);
  const [formPrincipal, setFormPrincipal] = useState(true);
  const [formTeacher, setFormTeacher] = useState(true);
  const [formSeal, setFormSeal] = useState(true);

  // Bulk Generator Form State
  const [bulkClassId, setBulkClassId] = useState(classes[0]?.id || "ALL");
  const [bulkTypeId, setBulkTypeId] = useState(certData.types[0]?.id || "char_cert");
  const [bulkTemplateId, setBulkTemplateId] = useState("classic");
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);

  // Refresh certificates list from server
  const refreshData = async () => {
    const fresh = await getCertificatesData();
    setCertData(fresh);
  };

  // Selected Student Details for Form
  const currentStudentObj = students.find((s) => s.id === formStudentId) || selectedStudent;
  const currentTypeObj = certData.types.find((t) => t.id === formTypeId) || certData.types[0];

  // Handle Single Issue Form Submit
  const handleIssueSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formStudentId) {
      alert("অনুগ্রহ করে একজন শিক্ষার্থী নির্বাচন করুন।");
      return;
    }

    setPendingApproval(null);
    startTransition(async () => {
      const res = await runWithStepUp(
        () =>
          issueStudentCertificate({
            student_id: formStudentId,
            certificate_type_id: formTypeId,
            template_id: formTemplateId,
            purpose: formPurpose,
            additional_statement: formStatement,
            issue_date: formIssueDate,
            expiry_date: formExpiryDate || undefined,
            dues_status: formDuesStatus,
            dues_amount: formDuesAmount,
            conduct_grade: formConductGrade,
            reason_for_leaving: formReasonForLeaving,
            last_attendance_date: formLastAttendance,
            exam_result: formExamTitle
              ? {
                  exam_title: formExamTitle,
                  gpa: formGpa,
                  grade: formGrade,
                  position: formPosition,
                }
              : undefined,
            mohtamim_signature: formMohtamim,
            principal_signature: formPrincipal,
            teacher_signature: formTeacher,
            show_seal: formSeal,
          }),
        { actionLabel: "সনদপত্র ইস্যু" }
      );

      if ((res as any)?.pendingApproval) {
        setPendingApproval({
          message: (res as any).message,
          requestId: (res as any).approvalRequestId,
        });
        setActiveTab("list");
      } else if (res.error) {
        alert(res.error);
      } else if (res.certificate) {
        await refreshData();
        setViewingCert(res.certificate);
        setActiveTab("list");
      }
    });
  };

  // Handle Bulk Generate Submit
  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const res = await runWithStepUp(
        () =>
          bulkGenerateCertificates({
            class_id: bulkClassId,
            certificate_type_id: bulkTypeId,
            template_id: bulkTemplateId,
            issue_date: formIssueDate,
          }),
        { actionLabel: "বাল্ক সনদপত্র জেনারেট" }
      );

      if ((res as any)?.pendingApproval) {
        setPendingApproval({
          message: (res as any).message,
          requestId: (res as any).approvalRequestId,
        });
        setActiveTab("list");
      } else if (res.error) {
        alert(res.error);
      } else {
        setBulkMessage(`সফলভাবে ${res.count} টি নতুন সনদপত্র তৈরি করা হয়েছে!`);
        await refreshData();
      }
    });
  };

  // Handle Approve Action
  const handleApprove = async (certId: string) => {
    startTransition(async () => {
      const res = await runWithStepUp(() => approveCertificate(certId), {
        actionLabel: "সনদপত্র অনুমোদন",
      });
      if (res.error) {
        alert(res.error);
      } else {
        if (viewingCert?.id === certId) {
          setViewingCert({ ...viewingCert, status: "ISSUED" });
        }
        await refreshData();
      }
    });
  };

  // Handle Revoke / Reject Submit
  const handleRevokeSubmit = async () => {
    if (!revokingCert) return;
    startTransition(async () => {
      const res = await runWithStepUp(() => revokeCertificate(revokingCert.id, revokeReason), {
        actionLabel: "সনদপত্র বাতিল",
      });
      if (res.error) {
        alert(res.error);
      } else {
        if (viewingCert?.id === revokingCert.id) {
          setViewingCert({ ...viewingCert, status: "REVOKED", revoked_reason: revokeReason });
        }
        setRevokingCert(null);
        setRevokeReason("");
        await refreshData();
      }
    });
  };

  // Handle Delete Submit
  const handleDeleteSubmit = async () => {
    if (!deletingCert) return;
    startTransition(async () => {
      const res = await runWithStepUp(() => deleteCertificate(deletingCert.id), {
        actionLabel: "সনদপত্র মুছে ফেলা",
      });
      if (res.error) {
        alert(res.error);
      } else {
        if (viewingCert?.id === deletingCert.id) {
          setViewingCert(null);
        }
        setDeletingCert(null);
        await refreshData();
      }
    });
  };

  // Handle Reissue Submit
  const handleReissueSubmit = async () => {
    if (!reissuingCert) return;
    setPendingApproval(null);
    startTransition(async () => {
      const res: any = await runWithStepUp(() => reissueCertificate(reissuingCert.id, reissueReason), {
        actionLabel: "সনদপত্র রি-ইস্যু",
      });
      if (res?.pendingApproval) {
        setPendingApproval({
          message: res.message,
          requestId: res.approvalRequestId,
        });
        setReissuingCert(null);
        setReissueReason("");
        await refreshData();
      } else if (res?.error) {
        alert(res.error);
      } else if (res?.newCertificate) {
        setReissuingCert(null);
        setReissueReason("");
        await refreshData();
        setViewingCert(res.newCertificate);
      }
    });
  };

  // Filtered Certificates
  const filteredCerts = certData.certificates.filter((c) => {
    if (selectedTypeFilter !== "ALL" && c.certificate_type_id !== selectedTypeFilter) return false;
    if (selectedStatusFilter !== "ALL" && c.status !== selectedStatusFilter) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
        c.certificate_number.toLowerCase().includes(q) ||
        c.snapshot.student_name.toLowerCase().includes(q) ||
        c.snapshot.student_id_code.toLowerCase().includes(q) ||
        c.snapshot.roll_number?.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {pendingApproval && (
        <PendingApprovalBanner
          message={pendingApproval.message}
          approvalRequestId={pendingApproval.requestId}
          onReset={() => setPendingApproval(null)}
          resetLabel="মেসেজ সরান"
        />
      )}

      {/* Top Overview KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white p-4 rounded-3xl border border-slate-200/90 shadow-2xs space-y-1">
          <span className="text-[11px] font-bold text-slate-400 block uppercase tracking-wider">সর্বমোট সনদ</span>
          <span className="text-xl sm:text-2xl font-black text-slate-900">{certData.stats.total}</span>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-emerald-200/80 shadow-2xs space-y-1">
          <span className="text-[11px] font-bold text-emerald-600 block uppercase tracking-wider">সচল ও ইস্যুকৃত</span>
          <span className="text-xl sm:text-2xl font-black text-emerald-700">{certData.stats.issued}</span>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-amber-200/80 shadow-2xs space-y-1">
          <span className="text-[11px] font-bold text-amber-600 block uppercase tracking-wider">অপেক্ষমাণ (Pending)</span>
          <span className="text-xl sm:text-2xl font-black text-amber-700">{certData.stats.pending}</span>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-rose-200/80 shadow-2xs space-y-1">
          <span className="text-[11px] font-bold text-rose-600 block uppercase tracking-wider">বাতিলকৃত (Revoked)</span>
          <span className="text-xl sm:text-2xl font-black text-rose-700">{certData.stats.revoked}</span>
        </div>

        <div className="bg-white p-4 rounded-3xl border border-blue-200/80 shadow-2xs space-y-1 col-span-2 sm:col-span-1">
          <span className="text-[11px] font-bold text-blue-600 block uppercase tracking-wider">রি-ইস্যুকৃত</span>
          <span className="text-xl sm:text-2xl font-black text-blue-700">{certData.stats.reissued}</span>
        </div>
      </div>

      {/* Primary Navigation Tabs */}
      <div className="flex items-center justify-between border-b border-slate-200 pb-2 overflow-x-auto gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("list")}
            className={`px-4 py-2 rounded-2xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap ${
              activeTab === "list"
                ? "bg-slate-900 text-white shadow-2xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <FileText className="w-4 h-4" />
            <span>ইস্যুকৃত সনদের তালিকা ({filteredCerts.length})</span>
          </button>

          {canCreate && (
            <button
              type="button"
              onClick={() => setActiveTab("create")}
              className={`px-4 py-2 rounded-2xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                activeTab === "create"
                  ? "bg-emerald-600 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Plus className="w-4 h-4" />
              <span>+ নতুন সনদ জেনারেট</span>
            </button>
          )}

          {canCreate && (
            <button
              type="button"
              onClick={() => setActiveTab("bulk")}
              className={`px-4 py-2 rounded-2xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap ${
                activeTab === "bulk"
                  ? "bg-slate-900 text-white shadow-2xs"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <Users className="w-4 h-4" />
              <span>বাল্ক একযোগে জেনারেট</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setActiveTab("audit")}
            className={`px-4 py-2 rounded-2xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap ${
              activeTab === "audit"
                ? "bg-slate-900 text-white shadow-2xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <History className="w-4 h-4" />
            <span>অডিট লগ ({certData.auditLogs.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("verification_logs")}
            className={`px-4 py-2 rounded-2xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer whitespace-nowrap ${
              activeTab === "verification_logs"
                ? "bg-emerald-700 text-white shadow-2xs"
                : "text-slate-600 hover:bg-slate-100"
            }`}
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>
              অনলাইন যাচাইকরণ লগ (
              {toBanglaNumber(certData.certificates.filter((c) => (c.verification_count || 0) > 0).length)})
            </span>
          </button>
        </div>
      </div>

      {/* TAB 1: ISSUED CERTIFICATES LIST */}
      {activeTab === "list" && (
        <div className="space-y-4">
          {/* Filters Bar */}
          <div className="bg-white p-4 rounded-3xl border border-slate-200/90 shadow-2xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="text"
                placeholder="সনদ নম্বর, শিক্ষার্থীর নাম বা রোল দিয়ে খুঁজুন..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedTypeFilter}
                onChange={(e) => setSelectedTypeFilter(e.target.value)}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-700"
              >
                <option value="ALL">সকল সনদের ধরন</option>
                {certData.types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title_bn}
                  </option>
                ))}
              </select>

              <select
                value={selectedStatusFilter}
                onChange={(e) => setSelectedStatusFilter(e.target.value)}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-bold text-slate-700"
              >
                <option value="ALL">সকল স্ট্যাটাস</option>
                <option value="ISSUED">ISSUED (সচল)</option>
                <option value="PENDING_APPROVAL">PENDING_APPROVAL (অপেক্ষমাণ)</option>
                <option value="REVOKED">REVOKED (বাতিল)</option>
                <option value="REISSUED">REISSUED (রি-ইস্যুকৃত)</option>
              </select>
            </div>
          </div>

          {/* Table of Certificates */}
          {filteredCerts.length === 0 ? (
            <div className="bg-white rounded-3xl p-12 text-center border border-slate-200/90 shadow-2xs space-y-3">
              <div className="w-16 h-16 bg-slate-100 text-slate-400 rounded-3xl flex items-center justify-center mx-auto">
                <FileText className="w-8 h-8" />
              </div>
              <h3 className="text-base font-bold text-slate-800">কোনো সনদপত্র রেকর্ড পাওয়া যায়নি</h3>
              <p className="text-xs text-slate-500">
                নতুন একটি সনদপত্র জেনারেট করতে উপরের "+ নতুন সনদ জেনারেট" বাটনে ক্লিক করুন।
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-3xl border border-slate-200/90 shadow-2xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                    <tr>
                      <th className="p-4">সনদ নম্বর</th>
                      <th className="p-4">শিক্ষার্থীর নাম ও আইডি</th>
                      <th className="p-4">সনদের ধরন</th>
                      <th className="p-4">জামাত ও রোল</th>
                      <th className="p-4">ইস্যুর তারিখ</th>
                      <th className="p-4">স্ট্যাটাস</th>
                      <th className="p-4 text-right">অ্যাকশন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-800 font-medium">
                    {filteredCerts.map((cert) => {
                      const isIssued = cert.status === "ISSUED";
                      const isPendingApp = cert.status === "PENDING_APPROVAL" || cert.status === "DRAFT";
                      const isRev = cert.status === "REVOKED" || cert.status === "VOIDED";

                      return (
                        <tr key={cert.id} className="hover:bg-slate-50/80 transition">
                          <td className="p-4 font-mono font-bold text-slate-900">{cert.certificate_number}</td>
                          <td className="p-4">
                            <p className="font-bold text-slate-900">{cert.snapshot.student_name}</p>
                            <p className="text-[11px] text-slate-400 font-mono">
                              ID: {normalizeStudentIdCode(cert.snapshot.student_id_code, 1)}
                            </p>
                          </td>
                          <td className="p-4 font-semibold text-emerald-800">{cert.certificate_type_title}</td>
                          <td className="p-4 text-xs">
                            {cert.snapshot.class_name} (রোল: {cert.snapshot.roll_number || "—"})
                          </td>
                          <td className="p-4 text-xs font-mono">{cert.issue_date}</td>
                          <td className="p-4">
                            <span
                              className={`inline-block px-2.5 py-1 rounded-full text-[10px] font-bold ${
                                isIssued
                                  ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                                  : isPendingApp
                                  ? "bg-amber-100 text-amber-800 border border-amber-300"
                                  : "bg-rose-100 text-rose-800 border border-rose-300"
                              }`}
                            >
                              {cert.status}
                            </span>
                          </td>
                          <td className="p-4 text-right">
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              {/* View / Print */}
                              <button
                                type="button"
                                onClick={() => setViewingCert(cert)}
                                className="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                                title="সনদপত্র দেখুন"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>দেখুন</span>
                              </button>

                              {/* Approve if pending and allowed */}
                              {canApprove && (isPendingApp || isRev) && (
                                <button
                                  type="button"
                                  onClick={() => handleApprove(cert.id)}
                                  className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                                  title="সনদপত্র অনুমোদন করুন"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>অনুমোদন</span>
                                </button>
                              )}

                              {/* Cancel / Reject / Revoke - Available if allowed */}
                              {canRevoke && (isPendingApp || isIssued) && (
                                <button
                                  type="button"
                                  onClick={() => setRevokingCert(cert)}
                                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                                  title={isPendingApp ? "আবেদন বাতিল / প্রত্যাখ্যান করুন" : "ইস্যুকৃত সনদ বাতিল করুন"}
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  <span>{isPendingApp ? "বাতিল" : "বাতিল"}</span>
                                </button>
                              )}

                              {/* Reissue */}
                              {isIssued && (
                                <button
                                  type="button"
                                  onClick={() => setReissuingCert(cert)}
                                  className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                                  title="পুনরায় সনদ ইস্যু করুন"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  <span>রি-ইস্যু</span>
                                </button>
                              )}

                              {/* Delete Option */}
                              <button
                                type="button"
                                onClick={() => setDeletingCert(cert)}
                                className="px-2 py-1.5 bg-slate-100 hover:bg-rose-100 text-slate-500 hover:text-rose-700 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                                title="সনদ রেকর্ড স্থায়ীভাবে মুছে ফেলুন"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span className="sr-only sm:not-sr-only">ডিলিট</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SINGLE CERTIFICATE GENERATOR FORM */}
      {activeTab === "create" && (
        <form
          onSubmit={handleIssueSubmit}
          className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200/90 shadow-2xs space-y-6"
        >
          <div className="border-b border-slate-200 pb-4 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-600" />
                <span>নতুন অফিশিয়াল সনদপত্র জেনারেট করুন</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                শিক্ষার্থী ডাটাবেজ থেকে সরাসরি তথ্য নিয়ে অটো-পপুলেটেড অফিস সনদ তৈরি
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Step 1: Select Student */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-700 block">
                  ১. শিক্ষার্থী নির্বাচন করুন * ({students.length} জন ডাটাবেজে রয়েছে)
                </label>
              </div>

              {/* Search Filter Box */}
              <input
                type="text"
                placeholder="শিক্ষার্থীর নাম, পিতা, রোল বা আইডি দিয়ে ফিল্টার..."
                value={studentSearchText}
                onChange={(e) => setStudentSearchText(e.target.value)}
                className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />

              <select
                value={formStudentId}
                onChange={(e) => setFormStudentId(e.target.value)}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                required
              >
                <option value="">-- শিক্ষার্থী সিলেক্ট করুন --</option>
                {students
                  .filter((s) => {
                    if (!studentSearchText.trim()) return true;
                    const q = studentSearchText.toLowerCase();
                    const name = `${s.first_name || ""} ${s.last_name || ""}`.toLowerCase();
                    const roll = (s.roll_number || "").toString().toLowerCase();
                    const father = (s.father_name || "").toLowerCase();
                    const className = (s.classes?.name || "").toLowerCase();
                    const officialId = getStudentIdNumber(s, students, madrasaPrefix, { showPrefix: showStudentIdPrefix }).toLowerCase();
                    return name.includes(q) || roll.includes(q) || father.includes(q) || className.includes(q) || officialId.includes(q);
                  })
                  .map((s) => {
                    const stuId = getStudentIdNumber(s, students, madrasaPrefix, { showPrefix: showStudentIdPrefix });
                    return (
                      <option key={s.id} value={s.id}>
                        [আইডি: {stuId}] {s.first_name} {s.last_name || ""} {s.classes?.name ? `(${s.classes.name})` : ""} - রোল: {s.roll_number || "—"} - পিতা: {s.father_name || "—"}
                      </option>
                    );
                  })}
              </select>

              {currentStudentObj && (
                <div className="p-3 bg-emerald-50/60 rounded-2xl border border-emerald-200/80 text-xs space-y-1 text-emerald-900">
                  <p>
                    <strong>নির্বাচিত শিক্ষার্থী:</strong> {currentStudentObj.first_name} {currentStudentObj.last_name || ""}{" "}
                    <span className="font-mono bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded text-[11px] font-bold ml-1">
                      আইডি: {getStudentIdNumber(currentStudentObj, students, madrasaPrefix, { showPrefix: showStudentIdPrefix })}
                    </span>
                  </p>
                  <p>
                    <strong>পিতার নাম:</strong> {currentStudentObj.father_name || "—"} | <strong>রোল:</strong>{" "}
                    {currentStudentObj.roll_number || "—"} | <strong>শ্রেণি/জামাত:</strong> {currentStudentObj.classes?.name || "—"}
                  </p>
                </div>
              )}
            </div>

            {/* Step 2: Select Document Type */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">২. সনদের ধরন ও ক্যাটাগরি *</label>
              <select
                value={formTypeId}
                onChange={(e) => setFormTypeId(e.target.value)}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-bold text-emerald-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                required
              >
                {certData.types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title_bn} ({t.title_en || t.category})
                  </option>
                ))}
              </select>

              {currentTypeObj && (
                <p className="text-[11px] text-slate-500 font-medium">{currentTypeObj.body_template}</p>
              )}
            </div>

            {/* Step 3: Template Layout */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">৩. ডিজাইন ও টেমপ্লেট *</label>
              <select
                value={formTemplateId}
                onChange={(e) => setFormTemplateId(e.target.value)}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-semibold text-slate-800"
              >
                {certData.templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name} ({tpl.orientation === "landscape" ? "ল্যান্ডস্কেপ" : "পোর্ট্রেট"})
                  </option>
                ))}
              </select>
            </div>

            {/* Step 4: Issue Date */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">৪. অফিশিয়াল ইস্যুর তারিখ *</label>
              <input
                type="date"
                value={formIssueDate}
                onChange={(e) => setFormIssueDate(e.target.value)}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-semibold text-slate-800"
                required
              />
            </div>
          </div>

          {/* Conditional Category Specific Fields (TC / Conduct / Result) */}
          {(currentTypeObj?.category === "TRANSFER" || currentTypeObj?.category === "LEAVING") && (
            <div className="p-4 bg-amber-50/70 rounded-2xl border border-amber-200/80 space-y-4">
              <h3 className="font-bold text-amber-900 text-xs sm:text-sm flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700" />
                <span>ছাড়পত্র / টিসি (Transfer Certificate) স্পেশাল ফিল্ডস</span>
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <label className="font-bold text-amber-900 block mb-1">বকেয়া অবস্থা (Dues Status)</label>
                  <select
                    value={formDuesStatus}
                    onChange={(e: any) => setFormDuesStatus(e.target.value)}
                    className="w-full p-2 bg-white border border-amber-200 rounded-xl font-bold text-slate-800"
                  >
                    <option value="CLEARED">পরিশোধিত (Cleared)</option>
                    <option value="HAS_DUES">বকেয়া রয়েছে (Has Dues)</option>
                  </select>
                </div>

                <div>
                  <label className="font-bold text-amber-900 block mb-1">আচরণ মান (Conduct Grade)</label>
                  <input
                    type="text"
                    value={formConductGrade}
                    onChange={(e) => setFormConductGrade(e.target.value)}
                    className="w-full p-2 bg-white border border-amber-200 rounded-xl font-medium text-slate-800"
                    placeholder="উত্তম / সন্তোষজনক"
                  />
                </div>

                <div>
                  <label className="font-bold text-amber-900 block mb-1">মাদরাসা ত্যাগের কারণ</label>
                  <input
                    type="text"
                    value={formReasonForLeaving}
                    onChange={(e) => setFormReasonForLeaving(e.target.value)}
                    className="w-full p-2 bg-white border border-amber-200 rounded-xl font-medium text-slate-800"
                    placeholder="পড়াশোনা সমাপ্তি / স্বইচ্ছায়"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Statement Override text */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-700 block">
              সনদের মূল বক্তব্য কাস্টমাইজেশন (Dynamic Placeholder Supported)
            </label>
            <textarea
              rows={3}
              value={formStatement}
              onChange={(e) => setFormStatement(e.target.value)}
              placeholder="ডিফল্ট বক্তব্যে অতিরিক্ত কিছু যোগ করতে চাইলে এখানে লিখুন..."
              className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            />
            <p className="text-[10px] text-slate-400">
              সাপোর্টেড প্লেসহোল্ডার: &#123;&#123;student_name&#125;&#125;, &#123;&#123;father_name&#125;&#125;, &#123;&#123;class_name&#125;&#125;, &#123;&#123;roll&#125;&#125;, &#123;&#123;session_name&#125;&#125;
            </p>
          </div>

          {/* Signature & Seal Toggles */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-3">
            <p className="font-bold text-xs text-slate-800">স্বাক্ষর ও অফিসিয়াল সিল সিলেকশন:</p>
            <div className="flex flex-wrap items-center gap-6 text-xs font-bold text-slate-700">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formMohtamim}
                  onChange={(e) => setFormMohtamim(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500"
                />
                <span>মুহতামিম / অধ্যক্ষের স্বাক্ষর</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formTeacher}
                  onChange={(e) => setFormTeacher(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500"
                />
                <span>শ্রেণি শিক্ষকের স্বাক্ষর</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formSeal}
                  onChange={(e) => setFormSeal(e.target.checked)}
                  className="rounded text-emerald-600 focus:ring-emerald-500"
                />
                <span>অফিসিয়াল সিল ও কিউআর প্রদর্শন</span>
              </label>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={isPending}
              className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs sm:text-sm rounded-2xl shadow-md transition flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Award className="w-4 h-4" />
              <span>{isPending ? "জেনারেট হচ্ছে..." : "সনদপত্র তৈরি ও ইস্যু করুন"}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 3: BULK GENERATOR */}
      {activeTab === "bulk" && (
        <form
          onSubmit={handleBulkSubmit}
          className="bg-white p-6 sm:p-8 rounded-3xl border border-slate-200/90 shadow-2xs space-y-6"
        >
          <div className="border-b border-slate-200 pb-4">
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-emerald-600" />
              <span>এক ক্লিকে পুরো ক্লাসের সকল শিক্ষার্থীর সনদ জেনারেট</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              নির্দিষ্ট ক্লাসের সকল শিক্ষার্থীর জন্য চারিত্রিক বা প্রশংসাপত্র একসাথে তৈরি করুন
            </p>
          </div>

          {bulkMessage && (
            <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-2xl text-xs font-bold text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <span>{bulkMessage}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">ক্লাস / জামাত ফিল্টার</label>
              <select
                value={bulkClassId}
                onChange={(e) => setBulkClassId(e.target.value)}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-semibold text-slate-800"
              >
                <option value="ALL">সকল ক্লাসের শিক্ষার্থী</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">সনদের ধরন</label>
              <select
                value={bulkTypeId}
                onChange={(e) => setBulkTypeId(e.target.value)}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-bold text-emerald-900"
              >
                {certData.types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title_bn}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 block">লেআউট টেমপ্লেট</label>
              <select
                value={bulkTemplateId}
                onChange={(e) => setBulkTemplateId(e.target.value)}
                className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs sm:text-sm font-semibold text-slate-800"
              >
                {certData.templates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={isPending}
              className="px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs sm:text-sm rounded-2xl shadow-md transition flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Users className="w-4 h-4 text-emerald-400" />
              <span>{isPending ? "প্রসেসিং হচ্ছে..." : "একযোগে তৈরি করুন"}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 4: AUDIT LOGS */}
      {activeTab === "audit" && (
        <div className="bg-white rounded-3xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2 border-b border-slate-200 pb-3">
            <History className="w-5 h-5 text-emerald-600" />
            <span>সনদপত্র ইস্যু ও পরিবর্তনের অডিট ইতিহাস</span>
          </h2>

          <div className="divide-y divide-slate-100 text-xs">
            {certData.auditLogs.length === 0 ? (
              <p className="py-8 text-center text-slate-400">এখনো কোনো অডিট লগ রেকর্ড নেই।</p>
            ) : (
              certData.auditLogs.map((log) => (
                <div key={log.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <div>
                    <span className="font-bold text-slate-900">{log.user_name}</span>
                    <span className="text-slate-500 font-normal"> — {log.details}</span>
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono">
                    {new Date(log.created_at).toLocaleString("bn-BD")}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 5: ONLINE VERIFICATION LOGS */}
      {activeTab === "verification_logs" && (
        <div className="space-y-4">
          <div className="bg-white rounded-3xl border border-slate-200/90 shadow-2xs p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-600" />
                  <span>সনদপত্র অনলাইন যাচাইকরণ ও সিকিউরিটি লগ</span>
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  কোন সনদপত্র কতবার এবং কখন অনলাইনে কিউআর স্ক্যান বা লিংকের মাধ্যমে যাচাই করা হয়েছে তার পূর্ণাঙ্গ নিরাপত্তা ট্র্যাকিং।
                </p>
              </div>

              <Link
                href="/dashboard/academic/verification"
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-2xl text-xs font-bold transition self-start sm:self-auto cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>সার্বিক সিকিউরিটি হাব খুলুন</span>
              </Link>
            </div>

            {/* Quick summary metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200/80 space-y-1">
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                  মোট সনদ যাচাই সংখ্যা
                </span>
                <span className="text-xl sm:text-2xl font-black text-slate-900 font-mono">
                  {toBanglaNumber(
                    certData.certificates.reduce((acc, c) => acc + (c.verification_count || 0), 0)
                  )}{" "}
                  বার
                </span>
              </div>

              <div className="bg-emerald-50/60 p-4 rounded-2xl border border-emerald-200/80 space-y-1">
                <span className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider block">
                  যাচাইকৃত সনদ সংখ্যা
                </span>
                <span className="text-xl sm:text-2xl font-black text-emerald-800 font-mono">
                  {toBanglaNumber(certData.certificates.filter((c) => (c.verification_count || 0) > 0).length)} টি
                </span>
              </div>

              <div className="bg-blue-50/60 p-4 rounded-2xl border border-blue-200/80 space-y-1">
                <span className="text-[11px] font-bold text-blue-700 uppercase tracking-wider block">
                  মোট রেজিস্টার্ড সনদ
                </span>
                <span className="text-xl sm:text-2xl font-black text-blue-800 font-mono">
                  {toBanglaNumber(certData.certificates.length)} টি
                </span>
              </div>
            </div>

            {/* Table */}
            <div className="overflow-x-auto pt-2">
              <table className="w-full text-left text-xs sm:text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500 font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4">সনদ নম্বর ও ধরন</th>
                    <th className="py-3 px-4">শিক্ষার্থীর নাম</th>
                    <th className="py-3 px-4 text-center">যাচাইয়ের সংখ্যা</th>
                    <th className="py-3 px-4">সর্বশেষ যাচাইয়ের সময়</th>
                    <th className="py-3 px-4">স্ট্যাটাস</th>
                    <th className="py-3 px-4 text-right">লগ ও লিংক</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium">
                  {certData.certificates.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        এখনো কোনো সনদপত্র ইস্যু করা হয়নি।
                      </td>
                    </tr>
                  ) : (
                    certData.certificates.map((c) => {
                      const count = c.verification_count || 0;
                      const hasHistory = count > 0;

                      return (
                        <tr key={c.id} className="hover:bg-slate-50/80 transition">
                          <td className="py-3 px-4">
                            <span className="font-mono font-bold text-slate-900 block">
                              {c.certificate_number}
                            </span>
                            <span className="text-[11px] text-slate-500">{c.certificate_type_title}</span>
                          </td>

                          <td className="py-3 px-4">
                            <p className="font-bold text-slate-900">{c.snapshot.student_name}</p>
                            <p className="text-[11px] text-slate-500">
                              {c.snapshot.class_name} • রোল: {c.snapshot.roll_number || "—"}
                            </p>
                          </td>

                          <td className="py-3 px-4 text-center">
                            <span
                              className={`font-mono font-black text-xs px-2.5 py-1 rounded-full border ${
                                count >= 5
                                  ? "bg-rose-50 text-rose-700 border-rose-300 ring-2 ring-rose-100"
                                  : count > 0
                                  ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                                  : "bg-slate-100 text-slate-500 border-slate-200"
                              }`}
                            >
                              {toBanglaNumber(count)} বার
                            </span>
                          </td>

                          <td className="py-3 px-4">
                            {c.last_verified_at ? (
                              <div className="space-y-0.5">
                                <p className="font-semibold text-slate-800 text-xs flex items-center gap-1">
                                  <Clock className="w-3.5 h-3.5 text-emerald-600" />
                                  <span>{new Date(c.last_verified_at).toLocaleTimeString("bn-BD")}</span>
                                </p>
                                <p className="text-[11px] text-slate-500 font-mono">
                                  {new Date(c.last_verified_at).toLocaleDateString("bn-BD")}
                                </p>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400 italic">এখনো যাচাই হয়নি</span>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            <span
                              className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                                c.status === "ISSUED"
                                  ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                                  : c.status === "REVOKED"
                                  ? "bg-rose-50 text-rose-800 border-rose-300"
                                  : "bg-amber-50 text-amber-800 border-amber-300"
                              }`}
                            >
                              {c.status === "ISSUED"
                                ? "সচল"
                                : c.status === "REVOKED"
                                ? "বাতিল"
                                : c.status}
                            </span>
                          </td>

                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {hasHistory && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedCertHistory(c)}
                                  className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 cursor-pointer"
                                >
                                  <History className="w-3.5 h-3.5 text-emerald-400" />
                                  <span>লগ দেখুন</span>
                                </button>
                              )}

                              <Link
                                href={`/verify/certificate/${c.verification_token}`}
                                target="_blank"
                                title="যাচাই পেজ খুলুন"
                                className="p-1.5 text-slate-500 hover:text-emerald-700 bg-slate-100 hover:bg-emerald-50 rounded-xl transition"
                              >
                                <ExternalLink className="w-4 h-4" />
                              </Link>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Certificate Verification Timestamps Detail */}
      {selectedCertHistory && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-6 h-6 text-emerald-600" />
                <div>
                  <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                    সনদ যাচাইকরণ বিস্তারিত লগ
                  </h3>
                  <p className="text-xs text-slate-500 font-mono">
                    {selectedCertHistory.certificate_number} • {selectedCertHistory.snapshot.student_name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCertHistory(null)}
                className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-full transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-2 text-xs">
              <div className="flex justify-between items-center">
                <span className="text-slate-500">মোট যাচাইয়ের সংখ্যা:</span>
                <span className="font-mono font-black text-emerald-700 text-sm">
                  {toBanglaNumber(selectedCertHistory.verification_count || 1)} বার
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-500">সর্বশেষ যাচাইয়ের সময়:</span>
                <span className="font-semibold text-slate-800">
                  {selectedCertHistory.last_verified_at
                    ? new Date(selectedCertHistory.last_verified_at).toLocaleString("bn-BD")
                    : "—"}
                </span>
              </div>
            </div>

            {/* List of timestamps */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-emerald-600" />
                <span>যাচাই করার প্রতিটি সময়সূচি:</span>
              </h4>

              <div className="max-h-52 overflow-y-auto space-y-2 pr-1">
                {(!selectedCertHistory.verification_logs || selectedCertHistory.verification_logs.length === 0) ? (
                  <div className="p-3 bg-slate-50 rounded-xl text-center text-xs text-slate-500">
                    পূর্ববর্তী আলাদা টাইমস্ট্যাম্প রেকর্ড নেই। মোট যাচাই সংখ্যা:{" "}
                    <strong>{toBanglaNumber(selectedCertHistory.verification_count || 1)}</strong> বার।
                  </div>
                ) : (
                  selectedCertHistory.verification_logs.map((vLog, i) => (
                    <div
                      key={i}
                      className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-slate-200 text-slate-700 font-mono font-bold text-[10px] flex items-center justify-center">
                          {toBanglaNumber(selectedCertHistory.verification_logs!.length - i)}
                        </span>
                        <div>
                          <p className="font-bold text-slate-900">
                            {new Date(vLog.verified_at).toLocaleTimeString("bn-BD")}
                          </p>
                          <p className="text-[10px] text-slate-500">
                            {new Date(vLog.verified_at).toLocaleDateString("bn-BD")}
                          </p>
                        </div>
                      </div>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                        সফলভাবে যাচাইকৃত
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <Link
                href={`/verify/certificate/${selectedCertHistory.verification_token}`}
                target="_blank"
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>যাচাই পেজ খুলুন</span>
              </Link>
              <button
                type="button"
                onClick={() => setSelectedCertHistory(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition cursor-pointer"
              >
                বন্ধ করুন
              </button>
            </div>
          </div>
        </div>
      )}

      {/* View & Print Certificate Modal */}
      {viewingCert && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-100 rounded-3xl max-w-4xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-6 space-y-4 shadow-2xl relative">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Award className="w-5 h-5 text-emerald-600" />
                <h2 className="font-bold text-slate-900 text-sm sm:text-base">
                  {viewingCert.certificate_type_title} ({viewingCert.certificate_number})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setViewingCert(null)}
                className="p-2 bg-white hover:bg-slate-200 text-slate-700 rounded-full transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Quick Actions Toolbar */}
            <div className="bg-white p-3 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-500">স্ট্যাটাস:</span>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-bold ${
                    viewingCert.status === "ISSUED"
                      ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                      : viewingCert.status === "PENDING_APPROVAL" || viewingCert.status === "DRAFT"
                      ? "bg-amber-100 text-amber-800 border border-amber-300"
                      : "bg-rose-100 text-rose-800 border border-rose-300"
                  }`}
                >
                  {viewingCert.status}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {(viewingCert.status === "PENDING_APPROVAL" || viewingCert.status === "DRAFT") && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleApprove(viewingCert.id)}
                      disabled={isPending}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>অনুমোদন করুন</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setRevokingCert(viewingCert)}
                      className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>বাতিল / প্রত্যাখ্যান</span>
                    </button>
                  </>
                )}

                {viewingCert.status === "ISSUED" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setReissuingCert(viewingCert)}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>রি-ইস্যু</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setRevokingCert(viewingCert)}
                      className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>বাতিল (Revoke)</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setDeletingCert(viewingCert)}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-rose-100 text-slate-600 hover:text-rose-700 text-xs font-bold rounded-xl transition inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>ডিলিট</span>
                </button>
              </div>
            </div>

            <CertificateDocumentView certificate={viewingCert} madrasaInfo={madrasaInfo} />
          </div>
        </div>
      )}

      {/* Revoke / Reject Modal */}
      {revokingCert && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="font-bold text-rose-900 text-base flex items-center gap-2">
              <XCircle className="w-5 h-5 text-rose-600" />
              <span>
                {revokingCert.status === "PENDING_APPROVAL" || revokingCert.status === "DRAFT"
                  ? "সনদপত্র আবেদন বাতিল / প্রত্যাখ্যান"
                  : "সনদপত্র বাতিল (Revoke) নিশ্চিতকরণ"}
              </span>
            </h3>
            <p className="text-xs text-slate-600">
              সনদ নম্বর <strong>{revokingCert.certificate_number}</strong> ({revokingCert.snapshot.student_name}) বাতিল করা হলে অনলাইন কিউআর কোড বা যাচাইকরণে এটি বাতিল হিসেবে দেখাবে।
            </p>

            <div className="space-y-1">
              <label className="text-[11px] font-bold text-slate-500 block">দ্রুত কারণ নির্বাচন করুন:</label>
              <div className="flex flex-wrap gap-1.5">
                {["আবেদনে তথ্যের অসঙ্গতি", "বকেয়া পাওনা অপরিশোধিত", "কর্তৃপক্ষের সিদ্ধান্ত অনুযায়ী", "ভুল সনদ প্রদান করা হয়েছিল"].map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setRevokeReason(tag)}
                    className="px-2.5 py-1 bg-slate-100 hover:bg-rose-50 hover:text-rose-700 rounded-lg text-[11px] font-medium transition cursor-pointer"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              rows={3}
              placeholder="বাতিল/প্রত্যাখ্যান করার কারণ লিখুন..."
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
              className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-medium focus:outline-none"
            />

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRevokingCert(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                onClick={handleRevokeSubmit}
                disabled={isPending}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl cursor-pointer"
              >
                {isPending ? "বাতিল হচ্ছে..." : "কনফার্ম বাতিল"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingCert && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="font-bold text-rose-900 text-base flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-rose-600" />
              <span>সনদপত্র রেকর্ড মুছে ফেলা নিশ্চিতকরণ</span>
            </h3>
            <p className="text-xs text-slate-600">
              আপনি কি নিশ্চিত যে সনদ নম্বর <strong>{deletingCert.certificate_number}</strong> ({deletingCert.snapshot.student_name}) স্থায়ীভাবে ডাটাবেজ থেকে মুছে ফেলতে চান? এই অ্যাকশনটি অপরিবর্তনযোগ্য।
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingCert(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl cursor-pointer"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                onClick={handleDeleteSubmit}
                disabled={isPending}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs rounded-xl cursor-pointer"
              >
                {isPending ? "মুছে ফেলা হচ্ছে..." : "কনফার্ম মুছে ফেলুন"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reissue Modal */}
      {reissuingCert && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
              <RefreshCw className="w-5 h-5 text-emerald-600" />
              <span>সনদপত্র রি-ইস্যু (Re-issue) নিশ্চিতকরণ</span>
            </h3>
            <p className="text-xs text-slate-600">
              পুরানো সনদটি (<strong>{reissuingCert.certificate_number}</strong>) স্বয়ংক্রিয়ভাবে বাতিল হয়ে একটি নতুন সনদ নম্বর দিয়ে প্রতিস্থাপিত হবে।
            </p>

            <textarea
              rows={3}
              placeholder="রি-ইস্যু করার কারণ (যেমন: ভুল সংশোধন / হারিয়ে যাওয়া)..."
              value={reissueReason}
              onChange={(e) => setReissueReason(e.target.value)}
              className="w-full p-3 bg-slate-50 border border-slate-200 rounded-2xl text-xs font-medium focus:outline-none"
            />

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReissuingCert(null)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl"
              >
                ফিরে যান
              </button>
              <button
                type="button"
                onClick={handleReissueSubmit}
                disabled={isPending}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl"
              >
                {isPending ? "রি-ইস্যু হচ্ছে..." : "নতুন রি-ইস্যু করুন"}
              </button>
            </div>
          </div>
        </div>
      )}
      {stepUpModal}
    </div>
  );
}
