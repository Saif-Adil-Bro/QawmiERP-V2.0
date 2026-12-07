"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  Search,
  ChevronRight,
  Printer,
  Settings2,
  CheckCircle2,
  AlertTriangle,
  Save,
} from "lucide-react";
import HifzSummaryWidget from "@/components/widgets/HifzSummaryWidget";
import HifzForm, { type HifzSeed } from "@/app/teacher-portal/hifz/HifzForm";
import HifzReportPrintModal from "@/components/hifz/HifzReportPrintModal";
import { saveAdminHifzWorkspaceAction } from "@/app/actions/hifz";
import { saveModuleClassScopeAction } from "@/app/actions/module-scope";
import type { HifzSummary } from "@/lib/hifz-utils";
import { toBanglaNumber } from "@/lib/numberToBangla";

export default function AdminHifzWorkspaceClient({
  seed,
  summary,
  currentClassId,
  currentDate,
  allClasses,
  initialScopeClassIds = null,
  canEditScope = false,
}: {
  seed: HifzSeed;
  summary: HifzSummary;
  currentClassId: string;
  currentDate: string;
  allClasses?: Array<{ id: string; name: string }>;
  initialScopeClassIds?: string[] | null;
  canEditScope?: boolean;
}) {
  const router = useRouter();
  const [directoryClass, setDirectoryClass] = useState<string>("All");
  const [directorySearch, setDirectorySearch] = useState<string>("");
  const [printModalOpen, setPrintModalOpen] = useState(false);

  const tenantClasses = allClasses && allClasses.length > 0 ? allClasses : seed.classes;
  const [scopeClassIds, setScopeClassIds] = useState<string[] | null>(
    initialScopeClassIds
  );
  const [scopeOpen, setScopeOpen] = useState(false);
  const [draftSelectedIds, setDraftSelectedIds] = useState<string[]>(() =>
    initialScopeClassIds === null
      ? tenantClasses.map((c: any) => String(c.id))
      : [...initialScopeClassIds]
  );
  const [confirmEmptyWarning, setConfirmEmptyWarning] = useState(false);
  const [savingScope, setSavingScope] = useState(false);
  const [scopeMsg, setScopeMsg] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const toggleDraftClass = (id: string) => {
    setConfirmEmptyWarning(false);
    setScopeMsg(null);
    setDraftSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSaveScope = async (resetToAll = false) => {
    setScopeMsg(null);
    if (!resetToAll && draftSelectedIds.length === 0 && !confirmEmptyWarning) {
      setConfirmEmptyWarning(true);
      return;
    }

    setSavingScope(true);
    try {
      const payload = resetToAll ? null : draftSelectedIds;
      const res = await saveModuleClassScopeAction("hifz", payload);
      if (res?.error) {
        setScopeMsg({ type: "error", text: res.error });
        return;
      }
      const nextScope = res?.classIds ?? null;
      setScopeClassIds(nextScope);
      setConfirmEmptyWarning(false);
      setDraftSelectedIds(
        nextScope === null
          ? tenantClasses.map((c: any) => String(c.id))
          : [...nextScope]
      );
      setScopeMsg({
        type: "success",
        text:
          nextScope === null
            ? "সকল জামাতের জন্য হিফজ মডিউল চালু করা হয়েছে।"
            : `হিফজ মডিউলের জামাত-স্কোপ সংরক্ষিত হয়েছে (${toBanglaNumber(
                nextScope.length
              )}টি জামাত)।`,
      });
      router.refresh();
    } catch {
      setScopeMsg({
        type: "error",
        text: "সেটিংস সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setSavingScope(false);
    }
  };

  const profileByStudent = useMemo(
    () =>
      new Map(
        (seed.bundle.hifz_profiles || []).map((p) => [p.student_id, p]),
      ),
    [seed.bundle.hifz_profiles],
  );

  const classNameById = useMemo(
    () => new Map((tenantClasses || []).map((c: any) => [c.id, c.name])),
    [tenantClasses],
  );

  const filteredStudents = useMemo(() => {
    const q = directorySearch.trim().toLowerCase();
    return (seed.students || []).filter((s: any) => {
      if (directoryClass !== "All" && s.class_id !== directoryClass) return false;
      if (!q) return true;
      const name = `${s.first_name || ""} ${s.last_name || ""}`.toLowerCase();
      const roll = String(s.roll_number || "").toLowerCase();
      return name.includes(q) || roll.includes(q);
    });
  }, [seed.students, directoryClass, directorySearch]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            হিফজুল কুরআন ও সবিনা ট্র্যাকিং
          </h1>
          <p className="text-slate-500 text-sm">
            সবকী ও খতমী দৈনিক পাঠ, বৃহস্পতিবারের সাপ্তাহিক সবিনা, বিশেষ সবিনা এবং ৩০-পারা প্রোফাইল ব্যবস্থাপনা
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEditScope && (
            <button
              type="button"
              onClick={() => {
                setScopeOpen((o) => !o);
                setScopeMsg(null);
                setConfirmEmptyWarning(false);
              }}
              className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 px-3.5 py-2.5 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <Settings2 className="w-4 h-4 text-emerald-600" />
              <span>
                জামাত-স্কোপ{" "}
                {scopeClassIds === null
                  ? "(সকল জামাত)"
                  : `(${toBanglaNumber(scopeClassIds.length)}টি)`}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPrintModalOpen(true)}
            className="inline-flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>খাতা প্রিন্ট (A5 / A4)</span>
          </button>
          <Link
            href="/dashboard/hifz/report"
            className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-xs transition"
          >
            <BookOpen className="w-4 h-4" />
            <span>মাসিক প্রোগ্রেস ও কওমি সামারি রিপোর্ট</span>
          </Link>
        </div>
      </div>

      {/* In-page Hifz Class Scope Settings Card */}
      {canEditScope && scopeOpen && (
        <div className="bg-white p-5 rounded-2xl border border-emerald-200/80 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                কোন কোন জামাতে হিফজ মডিউল চালু থাকবে
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                কেবল নির্বাচিত জামাতের শিক্ষার্থীরাই হিফজ ওয়ার্কস্পেস, রিপোর্ট ও শিক্ষক পোর্টালে দেখা যাবে। পুরোনো সবক/লগ মুছে যাবে না।
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmEmptyWarning(false);
                  setDraftSelectedIds(tenantClasses.map((c: any) => String(c.id)));
                }}
                className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
              >
                সব টিক দিন
              </button>
              <span className="text-slate-300">|</span>
              <button
                type="button"
                onClick={() => {
                  setConfirmEmptyWarning(false);
                  setDraftSelectedIds([]);
                }}
                className="text-xs font-semibold text-slate-500 hover:underline cursor-pointer"
              >
                সব বাদ দিন
              </button>
            </div>
          </div>

          {tenantClasses.length === 0 ? (
            <p className="text-xs text-slate-500">কোনো জামাত পাওয়া যায়নি।</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
              {tenantClasses.map((c: any) => {
                const cid = String(c.id);
                const checked = draftSelectedIds.includes(cid);
                return (
                  <label
                    key={cid}
                    className={`flex items-center gap-2.5 px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer transition ${
                      checked
                        ? "bg-emerald-50/70 border-emerald-300 text-emerald-900"
                        : "bg-slate-50/60 border-slate-200 text-slate-700 hover:bg-slate-100/70"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDraftClass(cid)}
                      className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span className="truncate">{c.name}</span>
                  </label>
                );
              })}
            </div>
          )}

          {confirmEmptyWarning && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                সতর্কতা: কোনো জামাত নির্বাচন না করে সংরক্ষণ করলে হিফজ মডিউলে কোনো শিক্ষার্থী দেখাবে না। নিশ্চিত হলে আবার &ldquo;সংরক্ষণ করুন&rdquo; বাটনে ক্লিক করুন।
              </span>
            </div>
          )}

          {scopeMsg && (
            <div
              className={`flex items-center gap-2 p-3 rounded-xl text-xs font-semibold ${
                scopeMsg.type === "success"
                  ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                  : "bg-rose-50 text-rose-800 border border-rose-200"
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{scopeMsg.text}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={savingScope}
              onClick={() => handleSaveScope(true)}
              className="text-xs font-semibold text-slate-600 hover:text-slate-900 underline cursor-pointer disabled:opacity-50"
            >
              ডিফল্ট (সকল জামাত চালু রাখুন)
            </button>

            <button
              type="button"
              disabled={savingScope}
              onClick={() => handleSaveScope(false)}
              className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>
                {savingScope
                  ? "সংরক্ষণ হচ্ছে..."
                  : confirmEmptyWarning
                    ? "নিশ্চিত করে সংরক্ষণ করুন"
                    : "সংরক্ষণ করুন"}
              </span>
            </button>
          </div>
        </div>
      )}

      <HifzReportPrintModal
        open={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        students={filteredStudents.length ? filteredStudents : seed.students}
        bundle={seed.bundle}
        classes={seed.classes}
      />

      {/* Unified Hifz Overview */}
      <HifzSummaryWidget summary={summary} />

      {/* Full 4-Tab Hifz Workspace (Daily Sabqi/Khatmi, Thursday Sabina, Special Sabina, 30-Para Profile) */}
      <HifzForm
        seed={seed}
        currentClassId={currentClassId}
        currentDate={currentDate}
        onSave={saveAdminHifzWorkspaceAction}
      />

      {/* Pure Hifz Student Directory (No Noorani/Unrelated Columns) */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-800">
            হিফজ শিক্ষার্থী তালিকা ও বিস্তারিত রিপোর্ট ({toBanglaNumber(filteredStudents.length)} জন)
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:w-56">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={directorySearch}
                onChange={(e) => setDirectorySearch(e.target.value)}
                placeholder="নাম বা রোল..."
                className="w-full pl-9 pr-3 py-1.5 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <select
              value={directoryClass}
              onChange={(e) => setDirectoryClass(e.target.value)}
              className="px-3 py-1.5 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 bg-slate-50"
            >
              <option value="All">সকল জামাত</option>
              {seed.classes.map((c: any) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredStudents.length === 0 ? (
          <div className="p-10 text-center text-slate-500 text-sm">
            কোনো শিক্ষার্থী পাওয়া যায়নি।
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-slate-600">
              <thead className="bg-slate-50/80 text-slate-700 border-b border-slate-200/80">
                <tr>
                  <th className="px-5 py-3 font-bold text-xs">রোল</th>
                  <th className="px-5 py-3 font-bold text-xs">শিক্ষার্থীর নাম</th>
                  <th className="px-5 py-3 font-bold text-xs">জামাত</th>
                  <th className="px-5 py-3 font-bold text-xs">হিফজ স্তর</th>
                  <th className="px-5 py-3 font-bold text-xs">পূর্বের পারা / খতম</th>
                  <th className="px-5 py-3 font-bold text-xs text-right">বিস্তারিত</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredStudents.map((s: any) => {
                  const prof = profileByStudent.get(s.id);
                  const preCount = prof?.previously_memorized_paras?.length || 0;
                  const khatamCount = prof?.total_khatams_completed || 0;
                  const doneInCycle = prof?.current_khatam_paras_done?.length || 0;

                  return (
                    <tr key={s.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-5 py-3.5 font-bold font-mono text-slate-900">
                        {s.roll_number || "-"}
                      </td>
                      <td className="px-5 py-3.5 font-bold text-slate-900">
                        {s.first_name} {s.last_name}
                      </td>
                      <td className="px-5 py-3.5">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">
                          {classNameById.get(s.class_id) || s.class_name || "N/A"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${
                            prof?.hifz_category === "khatmi"
                              ? "bg-indigo-100 text-indigo-800"
                              : "bg-emerald-100 text-emerald-800"
                          }`}
                        >
                          {prof?.hifz_category === "khatmi" ? "খতমী (Khatmi)" : "সবকী (Sabqi)"}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-600">
                        {prof?.hifz_category === "khatmi" ? (
                          <span>
                            মোট খতম: <strong>{toBanglaNumber(khatamCount)}</strong> • চলমান:{" "}
                            <strong>{toBanglaNumber(doneInCycle)}/৩০</strong> পারা
                          </span>
                        ) : (
                          <span>
                            পূর্বের মুখস্থ: <strong>{toBanglaNumber(preCount)}</strong> পারা
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <Link
                          href={`/dashboard/hifz/${s.id}`}
                          className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-900 font-bold text-xs bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 rounded-lg border border-emerald-200/70 transition"
                        >
                          <span>৩০-পারা রিপোর্ট</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
