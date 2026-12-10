"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  FeeStructure,
  FeeType,
  FeeFrequency,
  FeeCategory,
  FeeStructureItem,
  isSystemFeeType,
} from "@/lib/fee-management";
import { AcademicSession } from "@/lib/sessions";
import {
  saveFeeStructure,
  deleteFeeStructure,
  saveFeeType,
  deleteFeeType,
  loadFeeTypePresets,
} from "@/app/actions/fee-management";
import {
  BOARDING_RESTRICTED_FUND_NOTE_BN,
  isFeeTypeActive,
  countFeeTypesByStatus,
  buildToggleFeeTypeActivePayload,
  applyFeeTypeUpsert,
  applyFeeTypeRemoval,
  resolveDeleteFeeTypeOutcome,
  resolveToggleFeeTypeOutcome,
  computeFeeStructureTotals,
  getSelectableFundsForFeeCategory,
} from "@/lib/fee-type-ui";
import { toBanglaNumber, formatBanglaCurrency } from "@/lib/numberToBangla";
import { useStepUpAction } from "@/components/security/useStepUpAction";
import {
  Plus,
  Edit2,
  Trash2,
  Settings2,
  CheckCircle2,
  BookOpen,
  Calendar,
  Layers,
  Sparkles,
  X,
  AlertTriangle,
  Power,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { isRestrictedFund, PRESET_EMPTY_ERROR_BN } from "@/lib/fund-utils";

interface StructureClientProps {
  initialStructures: FeeStructure[];
  initialFeeTypes: FeeType[];
  sessions: AcademicSession[];
  classes: any[];
  funds?: any[];
}

export default function StructureClient({
  initialStructures,
  initialFeeTypes,
  sessions,
  classes,
  funds = [],
}: StructureClientProps) {
  const router = useRouter();
  const [structures, setStructures] = useState<FeeStructure[]>(initialStructures);
  const [feeTypes, setFeeTypes] = useState<FeeType[]>(initialFeeTypes);
  const [fundsList, setFundsList] = useState<any[]>(funds || []);
  const { runWithStepUp, stepUpModal } = useStepUpAction();
  const [selectedSessionId, setSelectedSessionId] = useState<string>("ALL");
  const [activeTab, setActiveTab] = useState<"structures" | "types">(
    initialFeeTypes.length === 0 ? "types" : "structures",
  );

  // Only use actual active funds defined in the system
  const allFunds = (fundsList || []).filter((f) => f.is_active !== false);

  // Helper to get fund display name
  const getFundDisplay = (ft: FeeType) => {
    if (ft.fund_name) return ft.fund_name;
    if (ft.fund_id) {
      const match = allFunds.find((f) => f.id === ft.fund_id);
      if (match) return match.name;
    }
    return 'ফান্ড নির্বাচন প্রয়োজন';
  };

  // Structure Modal State
  const [isStructModalOpen, setIsStructModalOpen] = useState(false);
  const [editingStruct, setEditingStruct] = useState<FeeStructure | null>(null);
  const [structForm, setStructForm] = useState<{
    id?: string;
    session_id: string;
    class_id: string;
    class_name: string;
    student_category: "ALL" | "RESIDENTIAL" | "NON_RESIDENTIAL" | "ORPHAN" | "DAY_CARE";
    name: string;
    items: FeeStructureItem[];
  }>({
    session_id: sessions.find((s) => s.is_current)?.id || sessions[0]?.id || "default",
    class_id: "ALL",
    class_name: "সকল জামাত",
    student_category: "ALL",
    name: "",
    items: [],
  });

  // Type Modal State
  const [isTypeModalOpen, setIsTypeModalOpen] = useState(false);
  const [editingType, setEditingType] = useState<FeeType | null>(null);
  const [typeForm, setTypeForm] = useState<Partial<FeeType>>({
    name: "",
    code: "CUSTOM",
    category: "ACADEMIC",
    frequency: "MONTHLY",
    default_amount: 1000,
    fund_id: "",
    fund_name: "",
    is_active: true,
  });

  const [loading, setLoading] = useState(false);
  const [loadingPresets, setLoadingPresets] = useState(false);
  const [togglingTypeId, setTogglingTypeId] = useState<string | null>(null);
  const [deletingTypeId, setDeletingTypeId] = useState<string | null>(null);
  const [pendingDeleteType, setPendingDeleteType] = useState<FeeType | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const feeTypeStatusCounts = countFeeTypesByStatus(feeTypes);
  const selectableFundsForType = getSelectableFundsForFeeCategory(
    allFunds,
    typeForm.category,
  );

  const handleLoadFeePresets = async () => {
    setLoadingPresets(true);
    setFeedback(null);
    try {
      const res = await loadFeeTypePresets();
      if (res?.success) {
        if (Array.isArray(res.feeTypes)) {
          setFeeTypes(res.feeTypes);
        }
        if (res.generalFund && !fundsList.some((f) => f.id === res.generalFund!.id)) {
          setFundsList((prev) => [
            {
              id: res.generalFund!.id,
              name: res.generalFund!.name,
              code: "GEN",
              category: "General",
              is_active: true,
              is_default: false,
            },
            ...prev,
          ]);
        }
        setFeedback({
          type: "success",
          text: res.message || "প্রিসেট ফি খাত সফলভাবে লোড করা হয়েছে।",
        });
        router.refresh();
      } else {
        setFeedback({
          type: "error",
          text: res?.error || "প্রিসেট ফি খাত লোড করা সম্ভব হয়নি।",
        });
      }
    } catch (err) {
      console.error("loadFeeTypePresets failed:", err);
      setFeedback({
        type: "error",
        text: "প্রিসেট ফি খাত লোড করতে অপ্রত্যাশিত সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setLoadingPresets(false);
    }
  };

  const filteredStructures =
    selectedSessionId === "ALL"
      ? structures
      : structures.filter((s) => s.session_id === selectedSessionId);

  // Open Create Structure
  const handleOpenCreateStruct = () => {
    const activeTypes = feeTypes.filter((ft) => isFeeTypeActive(ft));
    if (activeTypes.length === 0) {
      setFeedback({
        type: "error",
        text: `কোনো সক্রিয় ফি খাত নেই। ${PRESET_EMPTY_ERROR_BN}।`,
      });
      setActiveTab("types");
      return;
    }
    setEditingStruct(null);
    setStructForm({
      session_id: sessions.find((s) => s.is_current)?.id || sessions[0]?.id || "default",
      class_id: "ALL",
      class_name: "সকল জামাত",
      student_category: "ALL",
      name: "",
      items: activeTypes.map((ft) => ({
        fee_type_id: ft.id,
        fee_type_name: ft.name,
        amount: ft.default_amount || 0,
        frequency: ft.frequency,
      })),
    });
    setIsStructModalOpen(true);
  };

  // Open Edit Structure
  const handleOpenEditStruct = (struct: FeeStructure) => {
    setEditingStruct(struct);
    setStructForm({
      id: struct.id,
      session_id: struct.session_id,
      class_id: struct.class_id,
      class_name: struct.class_name,
      student_category: struct.student_category,
      name: struct.name,
      items: struct.items || [],
    });
    setIsStructModalOpen(true);
  };

  // Save Structure Submit
  const handleSaveStruct = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setFeedback(null);

    try {
      const targetClass = classes.find((c) => c.id === structForm.class_id);
      const resolvedClassName = structForm.class_id === "ALL" ? "সকল জামাত" : (targetClass?.name || "সাধারণ");

      const payload = {
        ...structForm,
        class_name: resolvedClassName,
        name:
          structForm.name.trim() ||
          `${resolvedClassName} - ফি কাঠামো`,
      };

      const res: any = await runWithStepUp(() => saveFeeStructure(payload), {
        actionLabel: "ফি কাঠামো সংরক্ষণ",
        actionScope: "fee_structure.edit",
      });
      if (res?.success) {
        setFeedback({ type: "success", text: res.message || "ফি কাঠামো সংরক্ষিত হয়েছে।" });
        setIsStructModalOpen(false);
        window.location.reload();
      } else {
        setFeedback({ type: "error", text: res?.error || "সংরক্ষণ ব্যর্থ হয়েছে।" });
      }
    } catch (err) {
      console.error("saveFeeStructure failed:", err);
      setFeedback({
        type: "error",
        text: "একটি অপ্রত্যাশিত সমস্যা হয়েছে। সম্ভবত নতুন আপডেট ডিপ্লয় হয়েছে — অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setLoading(false);
    }
  };

  // Delete Structure
  const handleDeleteStruct = async (id: string) => {
    if (!confirm("আপনি কি নিশ্চিতভাবে এই ফি কাঠামো মুছে ফেলতে চান?")) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res: any = await runWithStepUp(() => deleteFeeStructure(id), {
        actionLabel: "ফি কাঠামো মুছে ফেলা",
        actionScope: "fee_structure.delete",
      });
      if (res?.success) {
        setStructures((prev) => prev.filter((s) => s.id !== id));
        setFeedback({ type: "success", text: "ফি কাঠামো মুছে ফেলা হয়েছে।" });
      } else {
        setFeedback({ type: "error", text: res?.error || "মুছে ফেলা ব্যর্থ হয়েছে।" });
      }
    } catch (err) {
      console.error("deleteFeeStructure failed:", err);
      setFeedback({
        type: "error",
        text: "একটি অপ্রত্যাশিত সমস্যা হয়েছে। সম্ভবত নতুন আপডেট ডিপ্লয় হয়েছে — অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setLoading(false);
    }
  };

  // Open Create Fee Type Modal
  const handleOpenCreateType = () => {
    setEditingType(null);
    setTypeForm({
      name: "",
      code: "CUSTOM",
      category: "ACADEMIC",
      frequency: "MONTHLY",
      default_amount: 500,
      fund_id: "",
      fund_name: "",
      is_active: true,
    });
    setIsTypeModalOpen(true);
  };

  // Open Edit Fee Type Modal
  const handleOpenEditType = (ft: FeeType) => {
    setEditingType(ft);
    const assignedFundName = getFundDisplay(ft);
    const matchedFund = allFunds.find((f) => f.name === assignedFundName || f.id === ft.fund_id);
    setTypeForm({
      id: ft.id,
      name: ft.name,
      code: ft.code,
      category: ft.category,
      frequency: ft.frequency,
      default_amount: ft.default_amount,
      fund_id: matchedFund?.id || "",
      fund_name: ft.fund_name || assignedFundName,
      is_active: ft.is_active !== false,
    });
    setIsTypeModalOpen(true);
  };

  // Save Fee Type
  const handleSaveType = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setFeedback(null);
    try {
      const res = await saveFeeType(typeForm);
      if (res?.success) {
        if (res.feeType) {
          setFeeTypes((prev) => applyFeeTypeUpsert(prev, res.feeType));
        }
        setFeedback({ type: "success", text: res.message || "ফি টাইপ ও ফান্ড ম্যাপিং সংরক্ষিত হয়েছে।" });
        setIsTypeModalOpen(false);
      } else {
        setFeedback({ type: "error", text: res?.error || "ফি টাইপ সংরক্ষণ ব্যর্থ হয়েছে।" });
      }
    } catch (err) {
      console.error("saveFeeType failed:", err);
      setFeedback({
        type: "error",
        text: "একটি অপ্রত্যাশিত সমস্যা হয়েছে। সম্ভবত নতুন আপডেট ডিপ্লয় হয়েছে — অনুগ্রহ করে পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setLoading(false);
    }
  };

  // Toggle Fee Type Active / Inactive using existing saveFeeType path
  const handleToggleTypeActive = async (ft: FeeType) => {
    const nextIsActive = !isFeeTypeActive(ft);
    setTogglingTypeId(ft.id);
    setFeedback(null);
    try {
      const payload = buildToggleFeeTypeActivePayload(ft, allFunds, nextIsActive);
      const res = await saveFeeType(payload);
      const outcome = resolveToggleFeeTypeOutcome(res, ft, nextIsActive);
      if (outcome.ok && outcome.updatedFeeType) {
        setFeeTypes((prev) => applyFeeTypeUpsert(prev, outcome.updatedFeeType!));
      }
      setFeedback({ type: outcome.feedbackType, text: outcome.feedbackText });
    } catch (err) {
      console.error("toggleFeeTypeActive failed:", err);
      setFeedback({
        type: "error",
        text: "ফি খাতের অবস্থা পরিবর্তন করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setTogglingTypeId(null);
    }
  };

  // Confirm Delete Fee Type (wired to existing deleteFeeType server action; shows returned Bengali error verbatim)
  const handleConfirmDeleteType = async () => {
    if (!pendingDeleteType) return;
    const target = pendingDeleteType;
    setDeletingTypeId(target.id);
    setFeedback(null);
    try {
      const res = await deleteFeeType(target.id);
      const outcome = resolveDeleteFeeTypeOutcome(res, target);
      if (outcome.ok) {
        setFeeTypes((prev) => applyFeeTypeRemoval(prev, target.id));
      }
      setFeedback({ type: outcome.feedbackType, text: outcome.feedbackText });
      setPendingDeleteType(null);
    } catch (err) {
      console.error("deleteFeeType failed:", err);
      setFeedback({
        type: "error",
        text: "ফি টাইপ মুছে ফেলতে অপ্রত্যাশিত সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
      setPendingDeleteType(null);
    } finally {
      setDeletingTypeId(null);
    }
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          data-testid="fee-structure-feedback"
          className={`p-4 rounded-xl text-sm font-semibold flex items-center justify-between gap-3 shadow-2xs ${
            feedback.type === "success"
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : "bg-red-50 text-red-800 border border-red-200"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="বার্তা বন্ধ করুন"
            className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Tabs & Controls Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("structures")}
            className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer ${
              activeTab === "structures"
                ? "bg-slate-900 text-white shadow-2xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            <Layers className="w-4 h-4" />
            <span>ফি কাঠামো (Fee Structures)</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("types")}
            className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition flex items-center gap-2 cursor-pointer ${
              activeTab === "types"
                ? "bg-slate-900 text-white shadow-2xs"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
            }`}
          >
            <Settings2 className="w-4 h-4" />
            <span>ফি'র খাতসমূহ (Fee Types)</span>
          </button>
        </div>

        {activeTab === "structures" ? (
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={selectedSessionId}
              onChange={(e) => setSelectedSessionId(e.target.value)}
              className="px-3 py-2 text-xs sm:text-sm font-medium border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-slate-900"
            >
              <option value="ALL">সকল শিক্ষাবর্ষ (All Sessions)</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.academic_year}) {s.is_current ? "⭐" : ""}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleOpenCreateStruct}
              className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>+ নতুন ফি কাঠামো তৈরি</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleOpenCreateType}
            className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold rounded-xl shadow-xs transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>+ নতুন ফি টাইপ ও ফান্ড ম্যাপিং</span>
          </button>
        )}
      </div>

      {/* TAB 1: Fee Structures List */}
      {activeTab === "structures" && (
        <div className="space-y-6">
          {filteredStructures.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-4 shadow-xs">
              <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center">
                <Layers className="w-8 h-8" />
              </div>
              <h3 className="text-lg font-bold text-slate-800">কোনো ফি কাঠামো পাওয়া যায়নি</h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                জামাত অনুযায়ী শিক্ষার্থীদের মাসিক বেতন, ভর্তি ফি এবং অন্যান্য খরচের তালিকা তৈরি করে সহজে পরিচালনা করুন।
              </p>
              <button
                type="button"
                onClick={handleOpenCreateStruct}
                className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold rounded-xl shadow-xs transition cursor-pointer"
              >
                + প্রথম ফি কাঠামো তৈরি করুন
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {filteredStructures.map((struct) => {
                const sessionObj = sessions.find((s) => s.id === struct.session_id);

                return (
                  <div
                    key={struct.id}
                    className="bg-white rounded-2xl border border-slate-200 shadow-xs hover:shadow-md transition p-5 flex flex-col justify-between"
                  >
                    <div className="space-y-4">
                      {/* Structure Header */}
                      <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                        <div>
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                            {struct.class_name || "সকল জামাত"}
                          </span>
                          <h3 className="text-base sm:text-lg font-bold text-slate-900 mt-1">
                            {struct.name}
                          </h3>
                          <p className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5">
                            <Calendar className="w-3.5 h-3.5 text-slate-400" />
                            <span>সেশন: {sessionObj?.name || "সার্বজনীন"}</span>
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenEditStruct(struct)}
                            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition cursor-pointer"
                            title="সম্পাদনা করুন"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteStruct(struct.id)}
                            className="p-2 text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition cursor-pointer"
                            title="মুছে ফেলুন"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Items Table */}
                      <div className="border border-slate-100 rounded-xl overflow-hidden text-xs">
                        <table className="w-full text-left">
                          <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-100">
                            <tr>
                              <th className="py-2 px-3">ফি'র খাত</th>
                              <th className="py-2 px-3">ধরণ</th>
                              <th className="py-2 px-3 text-right">পরিমাণ (৳)</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {(struct.items || []).map((item, idx) => (
                              <tr key={idx} className="hover:bg-slate-50/50">
                                <td className="py-2 px-3 font-semibold text-slate-800">
                                  {item.fee_type_name}
                                </td>
                                <td className="py-2 px-3 text-slate-500">
                                  {item.frequency === "MONTHLY" ? "মাসিক" : item.frequency === "ONETIME" ? "এককালীন" : "মেয়াদী"}
                                </td>
                                <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">
                                  ৳ {formatBanglaCurrency(item.amount)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Summary Totals (aligned with DB total_monthly_amount / total_onetime_amount semantics) */}
                    {(() => {
                      const items = struct.items || [];
                      const { monthlyTotal: monthlySum, onetimeTotal: onetimeSum } =
                        computeFeeStructureTotals(items);
                      const periodicSum = items
                        .filter((i) => i.frequency === "TERM" || i.frequency === "YEARLY")
                        .reduce((s, i) => s + Number(i.amount || 0), 0);
                      return (
                        <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-3 gap-2 bg-slate-50 p-3 rounded-xl">
                          <div>
                            <span className="text-[11px] text-slate-500 block">মাসিক ফি যোগফল:</span>
                            <span className="text-sm font-bold text-emerald-800 font-mono">
                              ৳ {formatBanglaCurrency(monthlySum || struct.total_monthly_amount || 0)} / মাস
                            </span>
                          </div>
                          <div className="text-center">
                            <span className="text-[11px] text-slate-500 block">এককালীন ফি:</span>
                            <span className="text-sm font-bold text-slate-800 font-mono">
                              ৳ {formatBanglaCurrency(onetimeSum || struct.total_onetime_amount || 0)}
                            </span>
                          </div>
                          <div className="text-right">
                            <span className="text-[11px] text-slate-500 block">মেয়াদী ফি:</span>
                            <span className="text-sm font-bold text-indigo-800 font-mono">
                              ৳ {formatBanglaCurrency(periodicSum)}
                            </span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Standard Fee Types & Assigned Funds */}
      {activeTab === "types" && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                ফি টাইপ ও ফান্ড ম্যাপিং তালিকা ({toBanglaNumber(feeTypeStatusCounts.total)} টি — সক্রিয়{" "}
                {toBanglaNumber(feeTypeStatusCounts.active)} টি
                {feeTypeStatusCounts.inactive > 0
                  ? `, নিষ্ক্রিয় ${toBanglaNumber(feeTypeStatusCounts.inactive)} টি`
                  : ""}
                )
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                কোন ফি'র টাকা কোন ফান্ডে জমা হবে তা কাস্টমাইজ করুন, খাত সক্রিয়/নিষ্ক্রিয় করুন বা অব্যবহৃত কাস্টম খাত মুছে ফেলুন।
              </p>
            </div>
            <button
              type="button"
              onClick={handleOpenCreateType}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>নতুন ফি খাত যোগ করুন</span>
            </button>
          </div>

          {feeTypes.length === 0 ? (
            <div
              data-testid="fee-types-empty-presets-state"
              className="p-10 text-center space-y-4"
            >
              <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center">
                <Settings2 className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <h4 className="text-base font-bold text-slate-900">
                  এখনো কোনো ফি খাত তৈরি করা হয়নি
                </h4>
                <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
                  কওমি মাদরাসার স্ট্যান্ডার্ড ১১টি প্রিসেট ফি খাত (ভর্তি, মাসিক বেতন, পরীক্ষা, বোর্ডিং ইত্যাদি) এক ক্লিকে লোড করুন অথবা নিজের মতো কাস্টম খাত তৈরি করুন।
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={loadingPresets}
                  onClick={handleLoadFeePresets}
                  data-testid="load-fee-presets-btn"
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {loadingPresets ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>প্রিসেট ফি খাত লোড করুন</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenCreateType}
                  data-testid="create-custom-fee-type-btn"
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
                >
                  <Plus className="w-4 h-4 text-emerald-400" />
                  <span>কাস্টম খাত তৈরি করুন</span>
                </button>
              </div>
            </div>
          ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm">
              <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4">ফি'র নাম</th>
                  <th className="py-3 px-4">জমা হওয়ার ফান্ড</th>
                  <th className="py-3 px-4">ক্যাটাগরি</th>
                  <th className="py-3 px-4">চার্জের ধরন</th>
                  <th className="py-3 px-4">অবস্থা</th>
                  <th className="py-3 px-4 text-right">ডিফল্ট পরিমাণ (৳)</th>
                  <th className="py-3 px-4 text-center">অ্যাকশন</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {feeTypes.map((ft) => {
                  const assignedFund = getFundDisplay(ft);
                  const isLillah = assignedFund.includes("লিল্লাহ");
                  const isGeneral = assignedFund.includes("সাধারণ");
                  const active = isFeeTypeActive(ft);
                  const isSystem = isSystemFeeType(ft);
                  const isRowBusy = togglingTypeId === ft.id || deletingTypeId === ft.id;

                  return (
                    <tr
                      key={ft.id}
                      data-fee-type-id={ft.id}
                      data-fee-type-status={active ? "active" : "inactive"}
                      className={`transition ${
                        active ? "hover:bg-slate-50/60" : "bg-slate-50/80 text-slate-500"
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`font-bold ${
                              active ? "text-slate-900" : "text-slate-500 line-through"
                            }`}
                          >
                            {ft.name}
                          </span>
                          {isSystem && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                              <ShieldCheck className="w-3 h-3 text-emerald-600" />
                              সিস্টেম ডিফল্ট
                            </span>
                          )}
                          {!active && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                              নিষ্ক্রিয়
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">{ft.code}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold border ${
                            !active
                              ? "bg-slate-100 text-slate-500 border-slate-200"
                              : isLillah
                              ? "bg-amber-50 text-amber-800 border-amber-200"
                              : isGeneral
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : "bg-indigo-50 text-indigo-800 border-indigo-200"
                          }`}
                        >
                          <BookOpen className="w-3 h-3" />
                          <span>{assignedFund}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {ft.category === "ACADEMIC"
                            ? "একাডেমিক"
                            : ft.category === "BOARDING"
                            ? "বোর্ডিং/আবাসিক"
                            : ft.category === "ADMINISTRATIVE"
                            ? "প্রশাসনিক"
                            : "অন্যান্য"}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        {ft.frequency === "MONTHLY"
                          ? "মাসিক"
                          : ft.frequency === "ONETIME"
                          ? "এককালীন"
                          : ft.frequency === "YEARLY"
                          ? "বাৎসরিক"
                          : "মেয়াদী"}
                      </td>
                      <td className="py-3 px-4">
                        {active ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>সক্রিয়</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-200/80 text-slate-600 border border-slate-300">
                            <Power className="w-3 h-3" />
                            <span>নিষ্ক্রিয়</span>
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-bold ${
                          active ? "text-slate-900" : "text-slate-500"
                        }`}
                      >
                        ৳ {formatBanglaCurrency(ft.default_amount)}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            disabled={isRowBusy}
                            onClick={() => handleOpenEditType(ft)}
                            className="px-2.5 py-1 text-slate-700 hover:text-emerald-700 hover:bg-emerald-50 border border-slate-200 rounded-lg text-xs font-bold transition inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            title="ফান্ড বা ফি তথ্য পরিবর্তন করুন"
                          >
                            <Edit2 className="w-3 h-3" />
                            <span>ফান্ড পরিবর্তন</span>
                          </button>
                          <button
                            type="button"
                            disabled={isRowBusy}
                            onClick={() => handleToggleTypeActive(ft)}
                            className={`px-2.5 py-1 border rounded-lg text-xs font-bold transition inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                              active
                                ? "text-amber-700 hover:bg-amber-50 border-amber-200"
                                : "text-emerald-700 hover:bg-emerald-50 border-emerald-200"
                            }`}
                            title={active ? "খাতটি নিষ্ক্রিয় করুন" : "খাতটি পুনরায় সক্রিয় করুন"}
                          >
                            {togglingTypeId === ft.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Power className="w-3 h-3" />
                            )}
                            <span>{active ? "নিষ্ক্রিয় করুন" : "সক্রিয় করুন"}</span>
                          </button>
                          {!isSystem && (
                            <button
                              type="button"
                              disabled={isRowBusy}
                              onClick={() => setPendingDeleteType(ft)}
                              data-testid={`delete-fee-type-btn-${ft.id}`}
                              className="px-2.5 py-1 text-red-600 hover:text-red-700 hover:bg-red-50 border border-red-200 rounded-lg text-xs font-bold transition inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              title="ফি খাতটি মুছে ফেলুন"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>মুছে ফেলুন</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          )}
        </div>
      )}

      {/* Structure Modal */}
      {isStructModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 sm:p-8 space-y-6 max-h-[90vh] overflow-y-auto shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-bold text-slate-900">
                {editingStruct ? "ফি কাঠামো সম্পাদনা করুন" : "নতুন ফি কাঠামো তৈরি"}
              </h3>
              <button
                type="button"
                onClick={() => setIsStructModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStruct} className="space-y-4 text-xs sm:text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="font-semibold text-slate-700">শিক্ষাবর্ষ (Academic Session)</label>
                  <select
                    value={structForm.session_id}
                    onChange={(e) => setStructForm({ ...structForm, session_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white"
                  >
                    {sessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.academic_year})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-slate-700">জামাত / শ্রেণি (Class)</label>
                  <select
                    value={structForm.class_id}
                    onChange={(e) => setStructForm({ ...structForm, class_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white"
                  >
                    <option value="ALL">সকল জামাত (Universal Structure)</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1 sm:col-span-2">
                  <label className="font-semibold text-slate-700">কাঠামোর শিরোনাম / নাম</label>
                  <input
                    type="text"
                    value={structForm.name}
                    onChange={(e) => setStructForm({ ...structForm, name: e.target.value })}
                    placeholder="যেমন: হেদায়াতুন নাহু - সাধারণ ফি কাঠামো"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
              </div>

              {/* Items in structure */}
              <div className="space-y-3 pt-2">
                <h4 className="font-bold text-slate-900 text-sm">ফি এর খাতসমূহ ও টাকার পরিমাণ:</h4>
                <div className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50/50">
                  {structForm.items.map((item, idx) => (
                    <div key={idx} className="flex items-center gap-3 bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="flex-1 font-semibold text-slate-800 text-xs">
                        {item.fee_type_name}
                      </span>
                      <span className="text-[11px] text-slate-400 bg-slate-100 px-2 py-0.5 rounded">
                        {item.frequency === "MONTHLY" ? "মাসিক" : item.frequency === "ONETIME" ? "এককালীন" : "মেয়াদী"}
                      </span>
                      <div className="flex items-center gap-1">
                        <span className="text-slate-500 font-mono">৳</span>
                        <input
                          type="number"
                          min="0"
                          value={item.amount ?? ""}
                          onChange={(e) => {
                            const newItems = [...structForm.items];
                            const val = e.target.value;
                            newItems[idx].amount = (val === "" ? "" : Number(val)) as any;
                            setStructForm({ ...structForm, items: newItems });
                          }}
                          className="w-24 px-2 py-1 border border-slate-300 rounded-md font-mono font-bold text-right text-xs"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsStructModalOpen(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-bold cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold shadow-xs cursor-pointer transition disabled:opacity-50"
                >
                  {loading ? "সংরক্ষণ হচ্ছে..." : "ফি কাঠামো সংরক্ষণ করুন"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Type Modal (Create / Edit with Fund Assignment) */}
      {isTypeModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {editingType ? "ফি টাইপ ও ফান্ড ম্যাপিং সম্পাদনা" : "নতুন ফি টাইপ যোগ করুন"}
                </h3>
                <p className="text-[11px] text-slate-500">
                  টাকা স্বয়ংক্রিয়ভাবে কোন ফান্ডে জমা হবে তা নির্বাচন করুন
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsTypeModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveType} className="space-y-4 text-xs sm:text-sm">
              <div className="space-y-1">
                <label className="font-semibold text-slate-700">ফি'র নাম <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  required
                  value={typeForm.name}
                  onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })}
                  placeholder="যেমন: কম্পিউটার ল্যাব ফি, খোরাকি ফি, ইত্যাদি"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 font-medium"
                />
              </div>

              {/* Fund Assignment Dropdown */}
              <div className="space-y-1">
                <label className="font-bold text-slate-900 block flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-emerald-600" />
                  <span>জমা হওয়ার নির্দিষ্ট ফান্ড (Assigned Fund) <span className="text-red-500">*</span></span>
                </label>
                {allFunds.length === 0 ? (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1.5">
                    <p className="font-semibold">
                      কোনো সক্রিয় ফান্ড পাওয়া যায়নি। {PRESET_EMPTY_ERROR_BN}।
                    </p>
                    <Link
                      href="/dashboard/zakat/funds"
                      className="inline-flex items-center gap-1 font-bold text-emerald-700 underline"
                    >
                      ফান্ড ব্যবস্থাপনায় যান →
                    </Link>
                  </div>
                ) : (
                  <select
                    required
                    value={typeForm.fund_id || ""}
                    onChange={(e) => {
                      const selId = e.target.value;
                      const match = selectableFundsForType.find((f) => f.id === selId);
                      setTypeForm({
                        ...typeForm,
                        fund_id: selId,
                        fund_name: match?.name || "",
                      });
                    }}
                    className="w-full px-3.5 py-2.5 border-2 border-emerald-300 bg-emerald-50/50 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-600 font-bold text-slate-900"
                  >
                    <option value="">ফান্ড নির্বাচন করুন</option>
                    {selectableFundsForType.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                )}
                {typeForm.category === "BOARDING" ? (
                  <p
                    data-testid="boarding-restricted-fund-note"
                    className="text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5"
                  >
                    {BOARDING_RESTRICTED_FUND_NOTE_BN}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    এই ফি'র টাকা আদায় করার সাথে সাথে স্বয়ংক্রিয়ভাবে নির্বাচিত ফান্ডে জমা হবে।
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-semibold text-slate-700">চার্জের ধরন</label>
                  <select
                    value={typeForm.frequency}
                    onChange={(e) => setTypeForm({ ...typeForm, frequency: e.target.value as FeeFrequency })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white"
                  >
                    <option value="MONTHLY">মাসিক (Monthly)</option>
                    <option value="ONETIME">এককালীন (One-Time)</option>
                    <option value="TERM">মেয়াদী / সেমিস্টার</option>
                    <option value="YEARLY">বাৎসরিক (Yearly)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-slate-700">ডিফল্ট পরিমাণ (৳)</label>
                  <input
                    type="number"
                    min="0"
                    value={typeForm.default_amount ?? ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTypeForm({ ...typeForm, default_amount: (val === "" ? "" : Number(val)) as any });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono font-bold text-right"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-slate-700">ক্যাটাগরি</label>
                <select
                  value={typeForm.category || "ACADEMIC"}
                  onChange={(e) => {
                    const nextCategory = e.target.value as FeeCategory;
                    const currentFund = allFunds.find((f) => f.id === typeForm.fund_id);
                    const mustClearFund =
                      nextCategory === "BOARDING" && isRestrictedFund(currentFund);
                    setTypeForm({
                      ...typeForm,
                      category: nextCategory,
                      ...(mustClearFund ? { fund_id: "", fund_name: "" } : {}),
                    });
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 bg-white"
                >
                  <option value="ACADEMIC">একাডেমিক (Academic)</option>
                  <option value="BOARDING">বোর্ডিং ও খাবার (Boarding/Food)</option>
                  <option value="ADMINISTRATIVE">প্রশাসনিক (Administrative)</option>
                  <option value="OTHER">অন্যান্য (Other)</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsTypeModalOpen(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl font-bold cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={loading || allFunds.length === 0}
                  className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {loading ? "সেভ হচ্ছে..." : "ফি টাইপ ও ফান্ড সংরক্ষণ"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* In-App Bengali Delete Fee Type Confirmation Modal (no native confirm) */}
      {pendingDeleteType && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-fee-type-title"
          data-testid="delete-fee-type-modal"
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-slate-200">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 id="delete-fee-type-title" className="text-base font-bold text-slate-900">
                  ফি খাত মুছে ফেলার নিশ্চিতকরণ
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 mt-1 leading-relaxed">
                  আপনি কি নিশ্চিতভাবে <strong className="text-slate-900">&ldquo;{pendingDeleteType.name}&rdquo;</strong>{" "}
                  ({pendingDeleteType.code}) ফি খাতটি মুছে ফেলতে চান?
                </p>
                <p className="text-xs text-slate-500 mt-2">
                  সিস্টেম নির্ধারিত বা বিলে ব্যবহৃত খাত মুছে ফেলা যাবে না; প্রয়োজনে তালিকা থেকে খাতটি নিষ্ক্রিয় করে রাখতে পারেন।
                </p>
              </div>
              <button
                type="button"
                disabled={deletingTypeId !== null}
                onClick={() => setPendingDeleteType(null)}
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
                onClick={() => setPendingDeleteType(null)}
                className="px-4 py-2 text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs sm:text-sm font-bold cursor-pointer disabled:opacity-50"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={deletingTypeId !== null}
                onClick={handleConfirmDeleteType}
                data-testid="confirm-delete-fee-type-btn"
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
      {stepUpModal}
    </div>
  );
}
