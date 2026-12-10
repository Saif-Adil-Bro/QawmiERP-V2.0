"use client";

import { toDhakaDateString, getDhakaYear } from "@/lib/date-utils";
import { useState } from "react";
import { AcademicSession } from "@/lib/sessions";
import {
  FeeType,
  FeeStructure,
  HIJRI_MONTHS,
  GREGORIAN_MONTHS,
  FeeCategory,
  FeeFrequency,
  removeFeeTypeFromStructures,
} from "@/lib/fee-management";
import {
  BOARDING_RESTRICTED_FUND_NOTE_BN,
  computeFeeStructureTotals,
  computeFeeTypeStructureImpact,
  getSelectableFundsForFeeCategory,
} from "@/lib/fee-type-ui";
import {
  isRestrictedFund,
  PRESET_EMPTY_ERROR_BN,
  type FundItem,
} from "@/lib/fund-utils";
import {
  saveFeeType,
  deleteFeeType,
  getFeeTypeDeleteImpact,
} from "@/app/actions/fee-management";
import { toBanglaNumber } from "@/lib/numberToBangla";
import {
  Calendar,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Clock,
  Layers,
  ArrowRight,
  ShieldCheck,
  Plus,
  Edit2,
  Trash2,
  X,
  RotateCcw,
  Sliders,
  DollarSign,
  Info,
  Check,
  Users,
  RefreshCw,
  Loader2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {billPeriodKey} from "@/lib/finance/bill-period";
import { apiUrl } from "@/lib/api-url";

interface GenerateClientProps {
  funds: Pick<FundItem, "id" | "name" | "code" | "category" | "is_active">[];
  sessions: AcademicSession[];
  classes: any[];
  feeTypes: FeeType[];
  feeStructures?: FeeStructure[];
  initialBatches?: any[];
}

export default function GenerateClient({
  funds, sessions = [],
  classes = [],
  feeTypes: initialFeeTypes = [],
  feeStructures: initialFeeStructures = [],
  initialBatches = [],
}: GenerateClientProps) {
  const router = useRouter();
  const currentYear = getDhakaYear();
  const currentMonthIdx = new Date().getMonth();

  const [feeTypesList, setFeeTypesList] = useState<FeeType[]>(initialFeeTypes);
  const [structuresList, setStructuresList] = useState<FeeStructure[]>(initialFeeStructures);
  const [pendingDeleteType, setPendingDeleteType] = useState<FeeType | null>(null);
  const [deleteTypeImpact, setDeleteTypeImpact] = useState<{
    loading: boolean;
    billCount: number;
    structureCount: number;
    structuresToDeleteCount: number;
  } | null>(null);
  const [deletingTypeId, setDeletingTypeId] = useState<string | null>(null);
  const [feeTypeFeedback, setFeeTypeFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [sessionId, setSessionId] = useState<string>(
    sessions?.find((s) => s.is_current)?.id || "default"
  );
  const [calendarType, setCalendarType] = useState<"HIJRI" | "GREGORIAN">("GREGORIAN");
  const [monthName, setMonthName] = useState<string>(
    GREGORIAN_MONTHS[currentMonthIdx]?.name || GREGORIAN_MONTHS[0]?.name || "জানুয়ারি (January)"
  );
  const [year, setYear] = useState<string>(currentYear.toString());
  const [classId, setClassId] = useState<string>("ALL");

  const [manualSelection,setManualSelection] = useState(false);
  // Selected Fee Types
  const [selectedFeeTypeIds, setSelectedFeeTypeIds] = useState<string[]>(
    (initialFeeTypes || [])
      .filter((f) => f.frequency === "MONTHLY" || f.code === "MONTHLY")
      .map((f) => f.id)
  );

  // Custom amounts map { [feeTypeId: string]: number }
  const [customAmounts, setCustomAmounts] = useState<Record<string, number>>({});

  const [forceUpdate, setForceUpdate] = useState(false);
  const [syncStudentProfiles, setSyncStudentProfiles] = useState(true);
  const [batchesList, setBatchesList] = useState<any[]>(initialBatches);
  const [deletingBatchPeriod, setDeletingBatchPeriod] = useState<string | null>(null);
  const [batchDeleteMsg, setBatchDeleteMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  const [dueDate, setDueDate] = useState<string>(
    toDhakaDateString(new Date(Date.now() + 10 * 24 * 60 * 60 * 1000))
  );

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{
    success?: boolean;
    generatedCount?: number;
    affectedStudentCount?: number;
    skippedCount?: number;
    updatedCount?: number;
    skippedNoStructureStudents?: Array<{ id: string; name: string; className: string }>;
    skippedClasses?: string[];
    message?: string;
    error?: string;
  } | null>(null);

  const fetchBatches = async () => {
    try {
      const res = await fetch(apiUrl("/api/fees/batches"));
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) setBatchesList(data);
      }
    } catch {}
  };

  const handleDeleteBatch = async (batch: any) => {
    const confirmMsg = `আপনি কি নিশ্চিত যে "${batch.billingPeriod}"-এর অপরিশোধিত ফি রেকর্ডগুলো সম্পূর্ণ মুছে ফেলতে চান?\n\n- শিক্ষার্থী সংখ্যা: ${batch.studentCount} জন\n- অপরিশোধিত ফি: ${batch.unpaidCount} টি (মোট ৳ ${batch.totalDue.toLocaleString("bn-BD")})\n\n(উল্লেখ্য: ইতিমধ্যে আদায়কৃত ফি সংরক্ষিত থাকবে)।`;
    if (!window.confirm(confirmMsg)) return;

    setDeletingBatchPeriod(batch.billingPeriod);
    setBatchDeleteMsg(null);

    try {
      const res = await fetch(apiUrl("/api/fees/delete"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "DELETE_BATCH",
          sessionId: batch.sessionId,
          billingPeriod: batch.billingPeriod,
        }),
      });

      const data = await res.json();
      if (data?.success) {
        setBatchDeleteMsg({
          type: "success",
          text: data.message || `সফলভাবে ${batch.billingPeriod}-এর ফি মুছে ফেলা হয়েছে।`,
        });
        setBatchesList((prev) => prev.filter((b) => b.billingPeriod !== batch.billingPeriod));
        router.refresh();
      } else {
        setBatchDeleteMsg({
          type: "error",
          text: data?.error || "ফি মুছে ফেলা সম্ভব হয়নি।",
        });
      }
    } catch (err: any) {
      console.error("handleDeleteBatch error:", err);
      setBatchDeleteMsg({
        type: "error",
        text: "ফি মুছে ফেলতে সমস্যা হয়েছে।",
      });
    } finally {
      setDeletingBatchPeriod(null);
    }
  };

  // Modal State for Add / Edit Fee Type
  const [showFeeTypeModal, setShowFeeTypeModal] = useState(false);
  const [modalMode, setModalMode] = useState<"ADD" | "EDIT">("ADD");
  const [editingFeeType, setEditingFeeType] = useState<Partial<FeeType>>({
    name: "",
    code: "",
    category: "ACADEMIC",
    frequency: "MONTHLY",
    default_amount: 500,
    is_active: true,
  });
  const [savingFeeType, setSavingFeeType] = useState(false);

  const handleToggleFeeType = (id: string) => {
    if (selectedFeeTypeIds.includes(id)) {
      setSelectedFeeTypeIds(selectedFeeTypeIds.filter((item) => item !== id));
    } else {
      setSelectedFeeTypeIds([...selectedFeeTypeIds, id]);
    }
  };

  const handleSelectAll = () => {
    setSelectedFeeTypeIds(feeTypesList.map((f) => f.id));
  };

  const handleSelectMonthlyOnly = () => {
    setSelectedFeeTypeIds(
      feeTypesList
        .filter((f) => f.frequency === "MONTHLY" || f.code === "MONTHLY")
        .map((f) => f.id)
    );
  };

  const handleDeselectAll = () => {
    setSelectedFeeTypeIds([]);
  };

  const handleAmountChange = (id: string, value: number) => {
    setCustomAmounts((prev) => ({
      ...prev,
      [id]: Math.max(0, value),
    }));
  };

  const handleAmountAdjust = (id: string, delta: number) => {
    const current = customAmounts[id] ?? feeTypesList.find((f) => f.id === id)?.default_amount ?? 0;
    handleAmountChange(id, current + delta);
  };

  const handleAmountReset = (id: string) => {
    setCustomAmounts(prev=>{const next={...prev};delete next[id];return next;});
  };

  // Calculate total projected per student
  const totalPerStudent = selectedFeeTypeIds.reduce((sum, id) => {
    const amt = customAmounts[id] ?? feeTypesList.find((f) => f.id === id)?.default_amount ?? 0;
    return sum + (Number(amt) || 0);
  }, 0);

  // Open Modal to Add
  const openAddModal = () => {
    setModalMode("ADD");
    setEditingFeeType({
      name: "",
      code: `FEE_${Date.now().toString().slice(-4)}`,
      category: "ACADEMIC",
      frequency: "MONTHLY",
      default_amount: 500,
      is_active: true,
    });
    setShowFeeTypeModal(true);
  };

  // Open Modal to Edit
  const openEditModal = (ft: FeeType, e: React.MouseEvent) => {
    e.stopPropagation();
    setModalMode("EDIT");
    setEditingFeeType({ ...ft });
    setShowFeeTypeModal(true);
  };

  // Open in-page Delete Fee Type confirmation modal with impact counts (FOLLOWUP136 A1/A3 — no native confirm)
  const handleRequestDeleteFeeType = async (ft: FeeType, e: React.MouseEvent) => {
    e.stopPropagation();
    const localImpact = computeFeeTypeStructureImpact(structuresList, ft.id);
    setPendingDeleteType(ft);
    setDeleteTypeImpact({
      loading: true,
      billCount: 0,
      structureCount: localImpact.structureCount,
      structuresToDeleteCount: localImpact.structuresToDeleteCount,
    });
    try {
      const impactRes = await getFeeTypeDeleteImpact(ft.id);
      if (impactRes?.success) {
        setDeleteTypeImpact({
          loading: false,
          billCount: Number(impactRes.billCount || 0),
          structureCount: Number(impactRes.structureCount ?? localImpact.structureCount),
          structuresToDeleteCount: Number(
            impactRes.structuresToDeleteCount ?? localImpact.structuresToDeleteCount,
          ),
        });
      } else {
        setDeleteTypeImpact((prev) => (prev ? { ...prev, loading: false } : null));
      }
    } catch {
      setDeleteTypeImpact((prev) => (prev ? { ...prev, loading: false } : null));
    }
  };

  // Confirm Delete Fee Type
  const handleConfirmDeleteFeeType = async () => {
    if (!pendingDeleteType) return;
    const target = pendingDeleteType;
    setDeletingTypeId(target.id);
    setFeeTypeFeedback(null);
    try {
      const res = await deleteFeeType(target.id);
      if (res?.success) {
        setFeeTypesList((prev) => prev.filter((f) => f.id !== target.id));
        setSelectedFeeTypeIds((prev) => prev.filter((item) => item !== target.id));
        if (Array.isArray((res as any)?.structures)) {
          setStructuresList((res as any).structures);
        } else {
          setStructuresList((prev) => removeFeeTypeFromStructures(prev, target.id).nextStructures);
        }
        setFeeTypeFeedback({
          type: "success",
          text: res.message || `"${target.name}" ফি খাতটি মুছে ফেলা হয়েছে।`,
        });
        router.refresh();
      } else {
        setFeeTypeFeedback({
          type: "error",
          text: res?.error || "মুছে ফেলা সম্ভব হয়নি।",
        });
      }
    } catch (err) {
      console.error("deleteFeeType failed:", err);
      setFeeTypeFeedback({
        type: "error",
        text: "একটি অপ্রত্যাশিত সমস্যা হয়েছে। সম্ভবত নতুন আপডেট ডিপ্লয় হয়েছে — অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setDeletingTypeId(null);
      setPendingDeleteType(null);
      setDeleteTypeImpact(null);
    }
  };

  // Save Fee Type (Add / Edit)
  const handleSaveFeeTypeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingFeeType.name?.trim()) {
      alert("ফি খাতের নাম লিখুন।");
      return;
    }

    setSavingFeeType(true);
    try {
      const res = await saveFeeType(editingFeeType);

      if (res?.success) {
        setShowFeeTypeModal(false);
        const saved=res.feeType;
        setFeeTypesList(prev=>[...prev.filter(f=>f.id!==saved.id), saved]);
        if(modalMode==='ADD') setSelectedFeeTypeIds(prev=>[...prev,saved.id]);
        router.refresh();
      } else {
        alert(res?.error || "সংরক্ষণ ব্যর্থ হয়েছে।");
      }
    } catch (err) {
      console.error("saveFeeType failed:", err);
      alert("একটি অপ্রত্যাশিত সমস্যা হয়েছে। সম্ভবত নতুন আপডেট ডিপ্লয় হয়েছে — অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।");
    } finally {
      setSavingFeeType(false);
    }
  };

  // Generate Fees Submit
  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionId) {
      alert("অনুগ্রহ করে একটি শিক্ষাবর্ষ নির্বাচন করুন।");
      return;
    }

    if (manualSelection && selectedFeeTypeIds.length === 0) {
      alert("অন্তত একটি ফি'র খাত নির্বাচন করুন।");
      return;
    }

    setLoading(true);
    setResult(null);

    const billingPeriod = billPeriodKey(`${monthName} ${year}`);

    try {
      const response=await fetch(apiUrl('/api/fees/generate'), {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId,billingPeriod,monthName,year,classId,
          ...(manualSelection?{feeTypeIds:selectedFeeTypeIds,customAmounts}:{}),forceUpdate,syncStudentProfiles,dueDate})
      });
      if(!response.ok) throw Error('ফি তৈরি নিশ্চিত হয়নি। আবার দাখিল না করে তৈরি হওয়া বিল যাচাই করুন।');
      const res=await response.json();
      setResult(res);

      if (res?.success) {
        router.refresh();
        await fetchBatches();
      }
    } catch (err: any) {
      console.error("generateMonthlyFees failed:", err);
      setResult({
        success: false,
        error: err?.message || "ফি জেনারেট সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Result Notification Card */}
      {result && (
        <div
          className={`p-5 rounded-2xl border shadow-xs animate-in fade-in duration-200 ${
            result.success
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-red-50 border-red-200 text-red-900"
          }`}
        >
          <div className="flex items-start gap-3">
            {result.success ? (
              <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1 flex-1">
              <h3 className="font-bold text-base">
                {result.success ? "ফি জেনারেট সফল হয়েছে!" : "ত্রুটি ঘটেছে"}
              </h3>
              <p className="text-xs sm:text-sm font-medium">{result.message || result.error}</p>

              {Array.isArray(result.skippedNoStructureStudents) &&
                result.skippedNoStructureStudents.length > 0 && (
                  <div className="mt-3 p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 space-y-2">
                    <div className="font-bold text-xs sm:text-sm flex items-center gap-1.5 text-amber-800">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>
                        ফি স্ট্রাকচার না থাকায় {result.skippedNoStructureStudents.length} জন শিক্ষার্থী বাদ পড়েছে (
                        {(result.skippedClasses || []).join(", ")})
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-800">
                      এই জামাতগুলোর জন্য প্রথমে &quot;ফি স্ট্রাকচার&quot; সেটআপ করে পুনরায় জেনারেট করুন:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {result.skippedNoStructureStudents.slice(0, 20).map((s: any) => (
                        <span
                          key={s.id}
                          className="px-2 py-0.5 rounded-md bg-white border border-amber-200 text-[11px] font-medium text-amber-900"
                        >
                          {s.name} ({s.className})
                        </span>
                      ))}
                      {result.skippedNoStructureStudents.length > 20 && (
                        <span className="text-[11px] text-amber-700 font-semibold">
                          + আরও {result.skippedNoStructureStudents.length - 20} জন
                        </span>
                      )}
                    </div>
                  </div>
                )}

              {result.success && (
                <div className="flex flex-wrap items-center gap-3 pt-3">
                  <Link
                    href="/dashboard/accounting/due"
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 transition shadow-xs"
                  >
                    <span>বকেয়া তালিকা দেখুন</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>

                  <Link
                    href="/dashboard/accounting/fees/new"
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-white text-slate-800 border border-slate-300 rounded-xl text-xs font-bold hover:bg-slate-50 transition shadow-xs"
                  >
                    <span>ফি আদায় করুন</span>
                  </Link>

                  <Link
                    href="/dashboard/accounting"
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-200 transition"
                  >
                    <span>হিসাব ড্যাশবোর্ড</span>
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Generator Card */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs p-5 sm:p-7 space-y-6">
        <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <div className="p-2 bg-emerald-50 text-emerald-700 rounded-xl">
                <Sparkles className="w-5 h-5" />
              </div>
              <h2 className="text-lg font-bold text-slate-900">মাসিক চার্জ ও ইনভয়েস কনফিগারেশন</h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              নির্ধারিত শিক্ষাবর্ষ ও জামাতের সকল শিক্ষার্থীর অ্যাকাউন্টে স্বয়ংক্রিয়ভাবে উক্ত মাসের ইনভয়েস যুক্ত হবে।
            </p>
          </div>

          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer shrink-0 self-start sm:self-auto"
          >
            <Plus className="w-4 h-4 text-emerald-400" />
            <span>+ নতুন ফি খাত যোগ করুন</span>
          </button>
        </div>

        {feeTypesList.length === 0 ? (
          <div
            data-testid="generate-empty-fee-types-notice"
            className="p-4 rounded-2xl border border-amber-200 bg-amber-50 text-amber-900 text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">কোনো ফি খাত পাওয়া যায়নি। {PRESET_EMPTY_ERROR_BN}।</p>
                <p className="text-xs text-amber-800 mt-0.5">
                  মাসিক বিল জেনারেট করতে হলে আগে ফি কাঠামো পেজ থেকে প্রিসেট ফি খাত লোড করুন অথবা নতুন কাস্টম খাত তৈরি করুন।
                </p>
              </div>
            </div>
            <Link
              href="/dashboard/accounting/structure"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-700 hover:bg-amber-800 text-white rounded-xl text-xs font-bold shrink-0 self-start sm:self-auto"
            >
              <span>ফি খাত সেটআপ করুন</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        ) : !feeTypesList.some((ft) => ft.is_active !== false && (ft.frequency === "MONTHLY" || ft.code === "MONTHLY")) ? (
          <div
            data-testid="generate-no-monthly-fee-type-notice"
            className="p-4 rounded-2xl border border-amber-200 bg-amber-50 text-amber-900 text-xs sm:text-sm flex items-start gap-2.5"
          >
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">কোনো সক্রিয় মাসিক (MONTHLY) ফি খাত পাওয়া যায়নি।</p>
              <p className="text-xs text-amber-800 mt-0.5">
                মাসিক বিল জেনারেট করতে হলে নতুন একটি মাসিক ফি খাত যোগ করুন অথবা নিচে &quot;নিজে খাত ও অঙ্ক নির্বাচন করব&quot; চালু করে নির্দিষ্ট খাত বাছাই করুন।
              </p>
            </div>
          </div>
        ) : null}

        <form onSubmit={handleGenerate} className="space-y-6 text-xs sm:text-sm">
          {/* Top Form Controls Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Session */}
            <div className="space-y-1.5">
              <label className="font-bold text-slate-700 flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-slate-400" />
                <span>শিক্ষাবর্ষ (Session)</span> <span className="text-red-500">*</span>
              </label>
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white font-medium text-xs sm:text-sm"
              >
                <option value="default">বর্তমান সচল শিক্ষাবর্ষ</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.academic_year}) {s.is_current ? "⭐ বর্তমান" : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* Target Class */}
            <div className="space-y-1.5">
              <label className="font-bold text-slate-700 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-slate-400" />
                <span>টার্গেট জামাত / শ্রেণি</span> <span className="text-red-500">*</span>
              </label>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white font-medium text-xs sm:text-sm"
              >
                <option value="ALL">সকল জামাত (All Classes)</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Due Date */}
            <div className="space-y-1.5">
              <label className="font-bold text-slate-700 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-slate-400" />
                <span>পরিশোধের শেষ তারিখ (Due Date)</span>
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white font-medium text-xs sm:text-sm"
              />
            </div>

            {/* Calendar Mode Toggle */}
            <div className="space-y-1.5">
              <label className="font-bold text-slate-700">ক্যালেন্ডার মোড</label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCalendarType("GREGORIAN");
                    setMonthName(GREGORIAN_MONTHS[currentMonthIdx]?.name || "জানুয়ারি (January)");
                  }}
                  className={`flex-1 py-2 rounded-xl font-bold text-xs transition cursor-pointer border ${
                    calendarType === "GREGORIAN"
                      ? "bg-slate-900 text-white border-slate-900 shadow-2xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  ইংরেজি
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCalendarType("HIJRI");
                    setMonthName(HIJRI_MONTHS[0]?.name || "মুহাররম (Muharram)");
                  }}
                  className={`flex-1 py-2 rounded-xl font-bold text-xs transition cursor-pointer border ${
                    calendarType === "HIJRI"
                      ? "bg-slate-900 text-white border-slate-900 shadow-2xs"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  হিজরি
                </button>
              </div>
            </div>

            {/* Month Name */}
            <div className="space-y-1.5">
              <label className="font-bold text-slate-700">
                মাসের নাম <span className="text-red-500">*</span>
              </label>
              <select
                value={monthName}
                onChange={(e) => setMonthName(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white font-medium text-xs sm:text-sm"
              >
                {calendarType === "GREGORIAN"
                  ? GREGORIAN_MONTHS.map((m) => (
                      <option key={m.id} value={m.name}>
                        {m.name}
                      </option>
                    ))
                  : HIJRI_MONTHS.map((m) => (
                      <option key={m.id} value={m.name}>
                        {m.name}
                      </option>
                    ))}
              </select>
            </div>

            {/* Year */}
            <div className="space-y-1.5">
              <label className="font-bold text-slate-700">সন / বছর</label>
              <input
                type="text"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="2026 বা 1447"
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white font-medium text-xs sm:text-sm"
              />
            </div>
          </div>

          {/* Fee Items Section with Active Structure Preview + Manual Override */}
          {feeTypeFeedback && (
            <div
              role={feeTypeFeedback.type === "error" ? "alert" : "status"}
              className={`p-3 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 ${
                feeTypeFeedback.type === "success"
                  ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                  : "bg-red-50 text-red-800 border border-red-200"
              }`}
            >
              <span>{feeTypeFeedback.text}</span>
              <button
                type="button"
                onClick={() => setFeeTypeFeedback(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="বন্ধ করুন"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!manualSelection && (() => {
            const matchingStructs = structuresList.filter((s) => {
              const sessionOk =
                !sessionId || sessionId === "default" || s.session_id === sessionId;
              const classOk =
                classId === "ALL" || s.class_id === classId || s.class_id === "ALL";
              return sessionOk && classOk;
            });
            if (matchingStructs.length === 0) return null;
            return (
              <div
                data-testid="generate-active-structure-preview"
                className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800 text-xs sm:text-sm">
                    প্রযোজ্য ফি কাঠামো ও অন্তর্ভুক্ত খাতসমূহ ({toBanglaNumber(matchingStructs.length)} টি কাঠামো):
                  </span>
                  <Link
                    href="/dashboard/accounting/structure"
                    className="text-[11px] font-bold text-emerald-700 hover:underline"
                  >
                    কাঠামো সম্পাদনা →
                  </Link>
                </div>
                <div className="space-y-2">
                  {matchingStructs.map((st) => {
                    const totals = computeFeeStructureTotals(st.items);
                    return (
                      <div
                        key={st.id}
                        className="p-3 rounded-xl bg-white border border-slate-200 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-xs text-slate-900">
                            {st.name} ({st.class_name || "সকল জামাত"})
                          </span>
                          <span className="text-[11px] font-mono font-bold text-emerald-700">
                            মাসিক মোট: ৳{totals.monthlyTotal} • এককালীন/অন্যান্য: ৳{totals.onetimeTotal}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {(st.items || []).map((item) => (
                            <span
                              key={item.fee_type_id}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold border ${
                                item.frequency === "MONTHLY"
                                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                                  : "bg-slate-100 text-slate-600 border-slate-200"
                              }`}
                            >
                              <span>{item.fee_type_name}</span>
                              <span className="font-mono">৳{item.amount}</span>
                              <span className="text-[10px] opacity-75">
                                ({item.frequency === "MONTHLY" ? "মাসিক" : item.frequency === "ONETIME" ? "এককালীন" : "মেয়াদী"})
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <label className="flex gap-2 items-center font-semibold"><input type="checkbox" checked={manualSelection} onChange={e=>setManualSelection(e.target.checked)} /> কাঠামোর পরিবর্তে নিজে খাত ও অঙ্ক নির্বাচন করব</label>
          {manualSelection && <div className="space-y-3 pt-2">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <div>
                <label className="font-bold text-slate-900 text-sm block">
                  ফি'র খাত নির্বাচন ও টাকার পরিমাণ নির্ধারণ:
                </label>
                <span className="text-slate-500 text-[11px]">
                  প্রয়োজনে নিচে সরাসরি টাকার পরিমাণ এডিট করতে পারবেন।
                </span>
              </div>

              {/* Quick Select Buttons */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleSelectMonthlyOnly}
                  className="px-2.5 py-1 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-lg text-[11px] font-bold hover:bg-emerald-100 transition cursor-pointer"
                >
                  মাসিক ফিসমূহ
                </button>
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="px-2.5 py-1 bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-bold hover:bg-slate-200 transition cursor-pointer"
                >
                  সব নির্বাচন
                </button>
                <button
                  type="button"
                  onClick={handleDeselectAll}
                  className="px-2.5 py-1 bg-slate-50 text-slate-500 border border-slate-200 rounded-lg text-[11px] font-medium hover:bg-slate-100 transition cursor-pointer"
                >
                  ক্লিয়ার
                </button>
              </div>
            </div>

            {/* Fee Items Cards Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {feeTypesList.map((ft) => {
                const isSelected = selectedFeeTypeIds.includes(ft.id);
                const currentAmount =
                  customAmounts[ft.id] !== undefined ? customAmounts[ft.id] : ft.default_amount || 0;
                const isModified = currentAmount !== ft.default_amount;

                return (
                  <div
                    key={ft.id}
                    className={`p-4 rounded-2xl border transition relative ${
                      isSelected
                        ? "bg-emerald-50/50 border-emerald-300 ring-1 ring-emerald-300 shadow-2xs"
                        : "bg-slate-50/40 border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      {/* Checkbox & Name */}
                      <label
                        className="flex items-start gap-3 cursor-pointer flex-1 select-none"
                        onClick={() => handleToggleFeeType(ft.id)}
                      >
                        <div
                          className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 mt-0.5 transition ${
                            isSelected
                              ? "bg-emerald-600 border-emerald-600 text-white"
                              : "border-slate-300 bg-white"
                          }`}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                        </div>
                        <div className="space-y-0.5 flex-1">
                          <span
                            className={`font-bold text-xs sm:text-sm block ${
                              isSelected ? "text-slate-900" : "text-slate-700"
                            }`}
                          >
                            {ft.name}
                          </span>
                          <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-500">
                            <span className="bg-slate-200/60 px-1.5 py-0.5 rounded text-[10px] font-mono">
                              {ft.frequency === "MONTHLY"
                                ? "মাসিক"
                                : ft.frequency === "ONETIME"
                                ? "এককালীন"
                                : ft.frequency === "TERM"
                                ? "সাময়িক"
                                : "বার্ষিক"}
                            </span>
                            <span>ডিফল্ট: ৳{ft.default_amount}</span>
                          </div>
                        </div>
                      </label>

                      {/* Edit / Delete Buttons (delete offered on EVERY fee type — FOLLOWUP136 A1) */}
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => openEditModal(ft, e)}
                          title="ফি খাত সম্পাদনা"
                          className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-white rounded-lg transition border border-transparent hover:border-slate-200 cursor-pointer"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={deletingTypeId === ft.id}
                          onClick={(e) => handleRequestDeleteFeeType(ft, e)}
                          data-testid={`generate-delete-fee-type-btn-${ft.id}`}
                          title="মুছে ফেলুন"
                          className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-white rounded-lg transition border border-transparent hover:border-red-100 cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Inline Amount Customizer (shown when selected) */}
                    {isSelected && (
                      <div className="mt-3 pt-2.5 border-t border-emerald-200/70 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs text-slate-700 font-bold">
                          <span>ধার্যকৃত পরিমাণ:</span>
                          {isModified && (
                            <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-normal">
                              কাস্টম
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleAmountAdjust(ft.id, -100)}
                            className="w-6 h-6 rounded-md bg-white border border-slate-300 text-slate-700 font-bold flex items-center justify-center hover:bg-slate-100 text-xs cursor-pointer shadow-2xs"
                          >
                            -
                          </button>

                          <div className="relative">
                            <span className="absolute left-2 top-1.5 text-slate-400 text-xs">৳</span>
                            <input
                              type="number"
                              min="0"
                              step="50"
                              value={currentAmount ?? ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                handleAmountChange(ft.id, (val === "" ? "" : Number(val)) as any);
                              }}
                              className="w-24 pl-5 pr-2 py-1 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600 font-mono text-right"
                            />
                          </div>

                          <button
                            type="button"
                            onClick={() => handleAmountAdjust(ft.id, 100)}
                            className="w-6 h-6 rounded-md bg-white border border-slate-300 text-slate-700 font-bold flex items-center justify-center hover:bg-slate-100 text-xs cursor-pointer shadow-2xs"
                          >
                            +
                          </button>

                          {isModified && (
                            <button
                              type="button"
                              onClick={() => handleAmountReset(ft.id)}
                              title="ডিফল্ট পরিমাণে রিসেট করুন"
                              className="p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>}

          {/* Realtime Summary & Force Update Option */}
          <div className="p-4 bg-slate-900 text-white rounded-2xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs sm:text-sm">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-emerald-500/20 text-emerald-400 rounded-xl">
                  <DollarSign className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-slate-400 text-[11px]">প্রোফাইল ও অনুমোদিত ছাড় প্রয়োগের আগে:</div>
                  <div className="text-xl font-black text-emerald-400 font-mono">
                    {manualSelection ? `৳${totalPerStudent.toLocaleString("bn-BD")}` : "শ্রেণি ও শিক্ষার্থীর কাঠামো অনুযায়ী"}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs font-medium text-slate-300">
                <div>
                  নির্বাচিত খাত: <strong className="text-white">{manualSelection ? selectedFeeTypeIds.length : "কাঠামো অনুযায়ী"}</strong>
                </div>
                <div>
                  টার্গেট: <strong className="text-white">{classId === "ALL" ? "সকল জামাত" : "নির্দিষ্ট জামাত"}</strong>
                </div>
              </div>
            </div>

            {/* Student Profile & Waiver Sync Option */}
            <div className="pt-2 border-t border-slate-800">
              <label className="flex items-start gap-2.5 cursor-pointer text-xs text-slate-200">
                <input
                  type="checkbox"
                  checked={syncStudentProfiles}
                  onChange={(e) => setSyncStudentProfiles(e.target.checked)}
                  className="rounded border-slate-700 text-emerald-500 focus:ring-emerald-400 mt-0.5"
                />
                <div>
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-emerald-400" />
                    শিক্ষার্থীদের প্রোফাইল চুক্তি ও ছাড়/মওকুফ সমন্বয় (Profile Sync)
                  </span>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    ভর্তি বা প্রোফাইলে নির্ধারিত খোরাকি, মাসিক বেতন, ফ্রি (১০০% মওকুফ) বা নির্ধারিত ছাড় অনুযায়ী স্বয়ংক্রিয়ভাবে হিসাব হবে। কোনো শিক্ষার্থীর অযাচিত অতিরিক্ত ফি যোগ হবে না।
                  </p>
                </div>
              </label>
            </div>

            {/* Force Overwrite Checkbox */}
            <div className="pt-2 border-t border-slate-800">
              <label className="flex items-start gap-2.5 cursor-pointer text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={forceUpdate}
                  onChange={(e) => setForceUpdate(e.target.checked)}
                  className="rounded border-slate-700 text-emerald-600 focus:ring-emerald-500 mt-0.5"
                />
                <span>
                  <strong>ফোর্স আপডেট (Force Update):</strong> ইতিপূর্বে ভুল ফি জেনারেট হয়ে থাকলে তা শিক্ষার্থীর বর্তমান প্রোফাইল ও মওকুফ অনুযায়ী সংশোধন করতে এটি সক্রিয় করুন।
                </span>
              </label>
            </div>
          </div>

          {/* Safety Guard Note */}
          <div className="p-4 bg-emerald-50/60 rounded-2xl border border-emerald-200/70 flex items-center gap-3 text-xs text-emerald-950">
            <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>
              <strong>স্মার্ট সিকিউরিটি গার্ড:</strong> ইতিপূর্বে ফি পরিশোধ করে থাকলে কোনো ক্ষতি হবে না। শুধুমাত্র অপরিশোধিত বা নতুন ইনভয়েস যুক্ত হবে।
            </span>
          </div>

          {/* Submit Action Button */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={loading || (manualSelection && selectedFeeTypeIds.length === 0)}
              className="w-full py-4 bg-slate-900 hover:bg-slate-800 text-white rounded-2xl font-bold shadow-md hover:shadow-lg transition flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50 text-sm active:scale-99"
            >
              {loading ? (
                <div className="flex items-center gap-2 text-emerald-400">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>ফি ইনভয়েস তৈরি হচ্ছে, অনুগ্রহ করে অপেক্ষা করুন...</span>
                </div>
              ) : (
                <>
                  <Sparkles className="w-5 h-5 text-emerald-400" />
                  <span>{monthName} {year} - ফি ইনভয়েস জেনারেট করুন</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* Generated Batches & Batch Delete Management Section */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Layers className="w-5 h-5 text-indigo-600" />
              <span>ইতিপূর্বে জেনারেটকৃত মাসিক ফি ব্যাচ ও ডিলিট ব্যবস্থাপনা</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              কোনো মাসে ভুল ফি জেনারেট হয়ে থাকলে তা এক ক্লিকে সম্পূর্ণ মুছে ফেলে পুনরায় জেনারেট করতে পারবেন।
            </p>
          </div>

          <button
            type="button"
            onClick={fetchBatches}
            className="self-start sm:self-auto text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-xl transition flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>তালিক রিফ্রেশ করুন</span>
          </button>
        </div>

        {/* Delete Feedback Message */}
        {batchDeleteMsg && (
          <div
            className={`p-4 rounded-2xl border text-xs sm:text-sm flex items-center justify-between gap-3 ${
              batchDeleteMsg.type === "success"
                ? "bg-emerald-50 text-emerald-900 border-emerald-200"
                : "bg-red-50 text-red-900 border-red-200"
            }`}
          >
            <div className="flex items-center gap-2">
              {batchDeleteMsg.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              )}
              <span>{batchDeleteMsg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBatchDeleteMsg(null)}
              className="p-1 hover:opacity-75"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Batches Cards */}
        {batchesList.length === 0 ? (
          <div className="p-8 text-center text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-2">
            <Clock className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-xs sm:text-sm font-medium text-slate-600">
              এখনো কোনো মাসিক ফি ব্যাচ জেনারেট করা হয়নি।
            </p>
            <p className="text-[11px] text-slate-400">
              উপরের ফর্ম পূরণ করে 'ফি ইনভয়েস জেনারেট করুন' বাটনে ক্লিক করলে এখানে তালিকা যুক্ত হবে।
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {batchesList.map((batch) => {
              const isDeleting = deletingBatchPeriod === batch.billingPeriod;
              return (
                <div
                  key={`${batch.sessionId}_${batch.billingPeriod}`}
                  className="p-5 rounded-2xl border border-slate-200 hover:border-slate-300 bg-slate-50/50 hover:bg-slate-50 transition space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="font-bold text-slate-900 text-base">
                          {batch.billingPeriod}
                        </h3>
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          মোট {batch.studentCount} জন শিক্ষার্থী
                          {typeof batch.dueStudentCount === "number" &&
                          batch.dueStudentCount !== batch.studentCount
                            ? ` (${batch.dueStudentCount} জন বকেয়া${
                                batch.waivedStudentCount > 0
                                  ? ` · ${batch.waivedStudentCount} জন মওকুফ`
                                  : ""
                              }${
                                batch.paidStudentCount > 0
                                  ? ` · ${batch.paidStudentCount} জন পরিশোধিত`
                                  : ""
                              })`
                            : ""}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap text-xs text-slate-500 mt-1">
                        <span>ফি খাত:</span>
                        {batch.feeTypeNames?.map((ftName: string, idx: number) => (
                          <span
                            key={idx}
                            className="bg-white px-2 py-0.5 rounded-md border border-slate-200 text-slate-700 font-medium text-[11px]"
                          >
                            {ftName}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Delete Batch Button */}
                    <div>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => handleDeleteBatch(batch)}
                        className="w-full sm:w-auto px-4 py-2 bg-red-50 hover:bg-red-100 text-red-700 hover:text-red-800 border border-red-200 rounded-xl text-xs font-bold transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                        title="এই ব্যাচের সকল অপরিশোধিত ফি মুছে ফেলুন"
                      >
                        {isDeleting ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            <span>মুছে ফেলা হচ্ছে...</span>
                          </>
                        ) : (
                          <>
                            <Trash2 className="w-3.5 h-3.5 text-red-600" />
                            <span>এই মাসের ফি ব্যাচ ডিলিট করুন</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Financial Stats Breakdown */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-200/80 text-xs">
                    <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                      <div className="text-slate-400 text-[10px]">মোট ধার্যকৃত:</div>
                      <div className="font-bold font-mono text-slate-800 text-sm">
                        ৳ {batch.totalPayable?.toLocaleString("bn-BD")}
                      </div>
                    </div>

                    <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                      <div className="text-amber-600 text-[10px] font-semibold">বকেয়া / অপরিশোধিত:</div>
                      <div className="font-bold font-mono text-amber-700 text-sm">
                        ৳ {batch.totalDue?.toLocaleString("bn-BD")}
                        <span className="text-[10px] text-slate-400 font-normal ml-1">({batch.unpaidCount} টি)</span>
                      </div>
                    </div>

                    <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                      <div className="text-emerald-600 text-[10px] font-semibold">আদায়কৃত:</div>
                      <div className="font-bold font-mono text-emerald-700 text-sm">
                        ৳ {batch.totalPaid?.toLocaleString("bn-BD")}
                        <span className="text-[10px] text-slate-400 font-normal ml-1">({batch.paidCount} টি)</span>
                      </div>
                    </div>

                    <div className="bg-white p-2.5 rounded-xl border border-slate-200 flex flex-col justify-center">
                      <Link
                        href={`/dashboard/accounting/due`}
                        className="text-indigo-600 hover:text-indigo-800 font-bold hover:underline flex items-center gap-1 text-[11px]"
                      >
                        <span>বকেয়া তালিকা দেখুন</span>
                        <ArrowRight className="w-3 h-3" />
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add / Edit Fee Type Modal */}
      {showFeeTypeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-5 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-bold text-base text-slate-900">
                {modalMode === "ADD" ? "+ নতুন ফি খাত যোগ করুন" : "ফি খাত সম্পাদনা করুন"}
              </h3>
              <button
                type="button"
                onClick={() => setShowFeeTypeModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveFeeTypeSubmit} className="space-y-4 text-xs sm:text-sm">
              {/* Fee Name */}
              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  ফি'র নাম <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="যেমন: পিকনিক ফি বা বিদ্যুৎ ফি"
                  value={editingFeeType.name || ""}
                  onChange={(e) => setEditingFeeType({ ...editingFeeType, name: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 font-medium"
                />
              </div>

              {funds.length === 0 && (
                <div className="p-2.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span>কোনো সক্রিয় ফান্ড নেই। {PRESET_EMPTY_ERROR_BN}।</span>
                  <Link
                    href="/dashboard/zakat/funds"
                    className="font-bold text-amber-800 underline hover:text-amber-950"
                  >
                    ফান্ড পেজে যান →
                  </Link>
                </div>
              )}

              <div className="space-y-1">
                <label className="block space-y-1 font-bold">জমার ফান্ড
                  <select
                    required
                    value={editingFeeType.fund_id || ""}
                    onChange={(e) => {
                      const selectableFunds = getSelectableFundsForFeeCategory(
                        funds,
                        editingFeeType.category
                      );
                      const fund = selectableFunds.find((f) => f.id === e.target.value);
                      setEditingFeeType({
                        ...editingFeeType,
                        fund_id: fund?.id,
                        fund_name: fund?.name,
                      });
                    }}
                    className="block w-full rounded-xl border p-2"
                  >
                    <option value="">সক্রিয় ফান্ড নির্বাচন করুন</option>
                    {getSelectableFundsForFeeCategory(funds, editingFeeType.category).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                {editingFeeType.category === "BOARDING" && (
                  <p
                    data-testid="generate-boarding-restricted-fund-note"
                    className="text-[11px] text-amber-700 font-medium"
                  >
                    {BOARDING_RESTRICTED_FUND_NOTE_BN}
                  </p>
                )}
              </div>
              {/* Default Amount */}
              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  ডিফল্ট টাকার পরিমাণ (৳) <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  required
                  min="0"
                  step="0.01" placeholder="যেমন: 500"
                  value={editingFeeType.default_amount ?? ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditingFeeType({
                      ...editingFeeType,
                      default_amount: (val === "" ? "" : Number(val)) as any,
                    });
                  }}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 font-medium"
                />
              </div>

              {/* Frequency */}
              <div className="space-y-1">
                <label className="font-bold text-slate-700">ধার্যের ধরন (Frequency)</label>
                <select
                  value={editingFeeType.frequency || "MONTHLY"}
                  onChange={(e) =>
                    setEditingFeeType({
                      ...editingFeeType,
                      frequency: e.target.value as FeeFrequency,
                    })
                  }
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 font-medium bg-white"
                >
                  <option value="MONTHLY">মাসিক (Monthly)</option>
                  <option value="ONETIME">এককালীন (One-time)</option>
                  <option value="TERM">সাময়িক / পরীক্ষা (Term)</option>
                  <option value="YEARLY">বার্ষিক (Yearly)</option>
                </select>
              </div>

              {/* Category */}
              <div className="space-y-1">
                <label className="font-bold text-slate-700">বিভাগ / ক্যাটাগরি</label>
                <select
                  value={editingFeeType.category || "ACADEMIC"}
                  onChange={(e) => {
                    const nextCategory = e.target.value as FeeCategory;
                    const currentFund = funds.find((f) => f.id === editingFeeType.fund_id);
                    const shouldClearFund =
                      nextCategory === "BOARDING" && isRestrictedFund(currentFund);
                    setEditingFeeType({
                      ...editingFeeType,
                      category: nextCategory,
                      ...(shouldClearFund ? { fund_id: "", fund_name: "" } : {}),
                    });
                  }}
                  className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 font-medium bg-white"
                >
                  <option value="ACADEMIC">একাডেমিক / শিক্ষা</option>
                  <option value="BOARDING">বোর্ডিং ও খাবার</option>
                  <option value="ADMINISTRATIVE">প্রশাসনিক</option>
                  <option value="OTHER">অন্যান্য / বিবিধ</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowFeeTypeModal(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-bold transition"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={savingFeeType}
                  className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold transition shadow-xs disabled:opacity-50"
                >
                  {savingFeeType ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* In-App Bengali Delete Fee Type Confirmation Modal (FOLLOWUP136 A1/A3 — no native confirm) */}
      {pendingDeleteType && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="generate-delete-fee-type-title"
          data-testid="generate-delete-fee-type-modal"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-slate-200">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0 space-y-2">
                <h3 id="generate-delete-fee-type-title" className="text-base font-bold text-slate-900">
                  ফি খাত মুছে ফেলার নিশ্চিতকরণ
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                  আপনি কি নিশ্চিতভাবে <strong className="text-slate-900">&ldquo;{pendingDeleteType.name}&rdquo;</strong>{" "}
                  ({pendingDeleteType.code}) ফি খাতটি আপনার তালিকা থেকে মুছে ফেলতে চান?
                </p>
                <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 text-xs text-amber-950 space-y-1.5">
                  {deleteTypeImpact?.loading ? (
                    <div className="flex items-center gap-2 text-amber-800">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>বর্তমান বিল ও কাঠামোর ব্যবহার যাচাই হচ্ছে...</span>
                    </div>
                  ) : (
                    <>
                      <p className="font-semibold">
                        বর্তমান ব্যবহার: শিক্ষার্থী বিল{" "}
                        <strong>{toBanglaNumber(deleteTypeImpact?.billCount ?? 0)} টি</strong> • ফি কাঠামো{" "}
                        <strong>{toBanglaNumber(deleteTypeImpact?.structureCount ?? 0)} টি</strong>
                      </p>
                      {(deleteTypeImpact?.structureCount ?? 0) > 0 && (
                        <p className="text-amber-900">
                          এই খাতটি সংশ্লিষ্ট {toBanglaNumber(deleteTypeImpact?.structureCount ?? 0)} টি ফি কাঠামো থেকে বাদ যাবে এবং কাঠামোর মোট অঙ্ক পুনর্গণনা হবে
                          {(deleteTypeImpact?.structuresToDeleteCount ?? 0) > 0
                            ? ` (এবং শুধুমাত্র এই খাত থাকা ${toBanglaNumber(deleteTypeImpact?.structuresToDeleteCount ?? 0)} টি কাঠামো মুছে যাবে)`
                            : ""}
                          ।
                        </p>
                      )}
                      <p className="text-slate-700">
                        ইতিমধ্যে তৈরি হওয়া শিক্ষার্থী বিল ও রসিদ অপরিবর্তিত থাকবে এবং সেগুলোতে পুরোনো খাতের নামই ছাপা থাকবে।
                      </p>
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                disabled={deletingTypeId !== null}
                onClick={() => {
                  setPendingDeleteType(null);
                  setDeleteTypeImpact(null);
                }}
                aria-label="বন্ধ করুন"
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={deletingTypeId !== null}
                onClick={() => {
                  setPendingDeleteType(null);
                  setDeleteTypeImpact(null);
                }}
                className="px-4 py-2 text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs sm:text-sm font-bold cursor-pointer disabled:opacity-50"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={deletingTypeId !== null || Boolean(deleteTypeImpact?.loading)}
                onClick={handleConfirmDeleteFeeType}
                data-testid="generate-confirm-delete-fee-type-btn"
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deletingTypeId !== null ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>মুছে ফেলা হচ্ছে...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>হ্যাঁ, মুছে ফেলুন</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
