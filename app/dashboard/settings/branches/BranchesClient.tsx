"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  Plus,
  ArrowRightLeft,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  MapPin,
  Phone,
  Scale,
} from "lucide-react";
import type { BranchRecord, BranchReconciliationReport } from "@/lib/branches";
import {
  createBranchAction,
  transferStudentBranchAction,
} from "@/app/actions/branches";
import { useBranch } from "@/components/branches/BranchContext";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface BranchesClientProps {
  initialBranches: BranchRecord[];
  schemaReady: boolean;
  students: Array<{
    id: string;
    first_name?: string | null;
    last_name?: string | null;
    roll_number?: string | number | null;
    branch_id?: string | null;
  }>;
  initialReconciliation: BranchReconciliationReport | null;
}

export default function BranchesClient({
  initialBranches,
  schemaReady,
  students,
  initialReconciliation,
}: BranchesClientProps) {
  const router = useRouter();
  const { refreshBranches } = useBranch();

  const [branches, setBranches] = useState<BranchRecord[]>(initialBranches);
  const [nameBn, setNameBn] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [creating, setCreating] = useState(false);

  const [transferStudentId, setTransferStudentId] = useState(students[0]?.id || "");
  const [transferTargetBranchId, setTransferTargetBranchId] = useState(
    branches.find((b) => !b.is_main)?.id || branches[0]?.id || ""
  );
  const [transferNote, setTransferNote] = useState("");
  const [transferring, setTransferring] = useState(false);

  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const branchNameMap = new Map(branches.map((b) => [b.id, b.name_bn]));
  const mainBranch = branches.find((b) => b.is_main) || branches[0];

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setFeedback(null);
    try {
      const res = await createBranchAction({
        name_bn: nameBn,
        name_en: nameEn,
        address,
        phone,
      });
      if (!res.success || !res.branch) {
        setFeedback({ type: "error", text: res.error || "শাখা তৈরি করা যায়নি।" });
        return;
      }
      setBranches((prev) => [...prev, res.branch!]);
      setNameBn("");
      setNameEn("");
      setAddress("");
      setPhone("");
      setFeedback({
        type: "success",
        text: `নতুন শাখা "${res.branch.name_bn}" সফলভাবে যুক্ত হয়েছে।`,
      });
      await refreshBranches();
      router.refresh();
    } finally {
      setCreating(false);
    }
  };

  const handleTransferStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferring(true);
    setFeedback(null);
    try {
      const res = await transferStudentBranchAction({
        studentId: transferStudentId,
        targetBranchId: transferTargetBranchId,
        note: transferNote,
      });
      if (!res.success) {
        setFeedback({ type: "error", text: res.error || "স্থানান্তর সম্পন্ন হয়নি।" });
        return;
      }
      setTransferNote("");
      setFeedback({
        type: "success",
        text: "শিক্ষার্থীকে সফলভাবে নতুন শাখায় স্থানান্তর করা হয়েছে (আইডি ও ফি ইতিহাস অপরিবর্তিত, অডিট লগে সংরক্ষিত)।",
      });
      router.refresh();
    } finally {
      setTransferring(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs space-y-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="p-2.5 rounded-xl bg-indigo-600 text-white">
            <Building2 className="w-5 h-5" />
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
            শাখা ব্যবস্থাপনা (Multi-Branch)
          </h1>
          <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-800 border border-indigo-200">
            মোট {toBanglaNumber(branches.length)}টি শাখা
          </span>
        </div>
        <p className="text-xs sm:text-sm text-slate-600">
          একই মাদরাসার অধীনে একাধিক শাখা পরিচালনা করুন। শিক্ষার্থী শাখা পরিবর্তন করলেও তার মাদরাসা-ব্যাপী আইডি ও ফি ইতিহাস অপরিবর্তিত থাকে।
        </p>

        {!schemaReady && (
          <div
            role="alert"
            className="mt-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>ডাটাবেজ মাইগ্রেশন বাকি আছে:</strong> Supabase SQL Editor-এ{" "}
              <code>supabase_round11_multi_branch_migration.sql</code> রান করলে নতুন শাখা তৈরি ও শিক্ষার্থী স্থানান্তর সক্রিয় হবে। ততক্ষণ বর্তমান একক-শাখা কার্যক্রম সম্পূর্ণ স্বাভাবিক থাকবে।
            </div>
          </div>
        )}
      </div>

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`rounded-2xl px-4 py-3 text-xs font-bold border ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Existing Branches List + Add New Branch */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <h2 className="text-base font-extrabold text-slate-900">নিবন্ধিত শাখাসমূহ</h2>
          <div className="space-y-3">
            {branches.map((b) => (
              <div
                key={b.id}
                className="rounded-xl border border-slate-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50/60"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold text-slate-900 text-sm">{b.name_bn}</span>
                    {b.name_en && (
                      <span className="text-xs text-slate-500">({b.name_en})</span>
                    )}
                    {b.is_main && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                        মূল শাখা
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                    {b.address && (
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5" />
                        {b.address}
                      </span>
                    )}
                    {b.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="w-3.5 h-3.5" />
                        {b.phone}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-600" />
            <span>নতুন শাখা যোগ করুন</span>
          </h2>
          <form onSubmit={handleCreateBranch} className="space-y-3 text-xs">
            <div>
              <label className="font-bold text-slate-700 block mb-1">শাখার বাংলা নাম *</label>
              <input
                type="text"
                required
                value={nameBn}
                onChange={(e) => setNameBn(e.target.value)}
                placeholder="যেমন: উত্তর শাখা / বালিকা শাখা"
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>
            <div>
              <label className="font-bold text-slate-700 block mb-1">English Name</label>
              <input
                type="text"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                placeholder="e.g. North Branch"
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>
            <div>
              <label className="font-bold text-slate-700 block mb-1">ঠিকানা</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="শাখার ঠিকানা"
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>
            <div>
              <label className="font-bold text-slate-700 block mb-1">ফোন</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="01XXXXXXXXX"
                className="w-full px-3 py-2 rounded-xl border border-slate-300"
              />
            </div>
            <button
              type="submit"
              disabled={creating || !schemaReady}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 cursor-pointer"
            >
              {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>শাখা সংরক্ষণ করুন</span>
            </button>
          </form>
        </div>
      </div>

      {/* Student Branch Transfer */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
            <span>শিক্ষার্থী শাখা স্থানান্তর (Student Transfer)</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            স্থানান্তরের ফলে শিক্ষার্থীর আইডি ও ফি ইতিহাস অপরিবর্তিত থাকে এবং অডিট লগে (<code>STUDENT_BRANCH_TRANSFERRED</code>) রেকর্ড হয়।
          </p>
        </div>
        <form
          onSubmit={handleTransferStudent}
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs"
        >
          <div className="md:col-span-4">
            <label className="font-bold text-slate-700 block mb-1">শিক্ষার্থী</label>
            <select
              value={transferStudentId}
              onChange={(e) => setTransferStudentId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
            >
              {students.map((s) => {
                const curBranch =
                  (s.branch_id && branchNameMap.get(s.branch_id)) ||
                  mainBranch?.name_bn ||
                  "মূল শাখা";
                return (
                  <option key={s.id} value={s.id}>
                    {s.roll_number ? `${toBanglaNumber(s.roll_number)} · ` : ""}
                    {`${s.first_name || ""} ${s.last_name || ""}`.trim()} ({curBranch})
                  </option>
                );
              })}
            </select>
          </div>
          <div className="md:col-span-3">
            <label className="font-bold text-slate-700 block mb-1">গন্তব্য শাখা</label>
            <select
              value={transferTargetBranchId}
              onChange={(e) => setTransferTargetBranchId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name_bn} {b.is_main ? "(মূল)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label className="font-bold text-slate-700 block mb-1">মন্তব্য (ঐচ্ছিক)</label>
            <input
              type="text"
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value)}
              placeholder="স্থানান্তরের কারণ"
              className="w-full px-3 py-2 rounded-xl border border-slate-300"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={transferring || !schemaReady || branches.length < 2 || !transferStudentId}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold disabled:opacity-50 cursor-pointer"
            >
              {transferring ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ArrowRightLeft className="w-3.5 h-3.5" />
              )}
              <span>স্থানান্তর করুন</span>
            </button>
          </div>
        </form>
      </div>

      {/* Live Branch vs Madrasa-Wide Reconciliation */}
      {initialReconciliation && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
              <Scale className="w-4 h-4 text-emerald-600" />
              <span>শাখাভিত্তিক বনাম পূর্ণ মাদরাসা রিকনসিলিয়েশন</span>
            </h2>
            {initialReconciliation.reconciled.allMatch && (
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>সকল শাখার যোগফল = মাদরাসার মোট হিসাব (১০০% মিল)</span>
              </span>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-50 text-slate-700 font-bold">
                <tr>
                  <th className="px-3 py-2.5">শাখা</th>
                  <th className="px-3 py-2.5 text-right">শিক্ষার্থী</th>
                  <th className="px-3 py-2.5 text-right">আজ উপস্থিত</th>
                  <th className="px-3 py-2.5 text-right">আদায় (৳)</th>
                  <th className="px-3 py-2.5 text-right">বকেয়া (৳)</th>
                  <th className="px-3 py-2.5 text-right">খরচ (৳)</th>
                </tr>
              </thead>
              <tbody>
                {initialReconciliation.byBranch.map((row) => (
                  <tr key={row.branchId} className="border-t border-slate-100">
                    <td className="px-3 py-2 font-bold text-slate-800">
                      {row.branchName} {row.isMain ? "(মূল)" : ""}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {toBanglaNumber(row.studentsCount)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {toBanglaNumber(row.presentCount)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      ৳{toBanglaNumber(Math.round(row.collectedTotal))}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      ৳{toBanglaNumber(Math.round(row.duesTotal))}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      ৳{toBanglaNumber(Math.round(row.expensesTotal))}
                    </td>
                  </tr>
                ))}
                <tr className="border-t-2 border-slate-300 bg-slate-50 font-black text-slate-900">
                  <td className="px-3 py-2.5">মোট (সকল শাখা)</td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {toBanglaNumber(initialReconciliation.madrasaWide.studentsCount)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {toBanglaNumber(initialReconciliation.madrasaWide.presentCount)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    ৳{toBanglaNumber(Math.round(initialReconciliation.madrasaWide.collectedTotal))}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    ৳{toBanglaNumber(Math.round(initialReconciliation.madrasaWide.duesTotal))}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    ৳{toBanglaNumber(Math.round(initialReconciliation.madrasaWide.expensesTotal))}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
