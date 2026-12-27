"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { TableSkeleton } from "@/components/common/PageSkeletons";
import {
  BookOpen,
  Search,
  Filter,
  ChevronRight,
  Settings2,
  CheckCircle2,
  AlertTriangle,
  Save,
} from "lucide-react";
import { getStudents } from "@/app/actions/students";
import { getNooraniPageData } from "@/app/actions/noorani";
import { saveModuleClassScopeAction } from "@/app/actions/module-scope";
import { NOORANI_TAKHTIS } from "@/lib/noorani-utils";
import { toBanglaNumber } from "@/lib/numberToBangla";
import ModuleIntro from "@/components/common/ModuleIntro";

export default function NooraniTrackerPage() {
  const [classId, setClassId] = useState<string>("All");
  const [classes, setClasses] = useState<any[]>([]);
  const [allStudents, setAllStudents] = useState<any[]>([]);
  const [nooraniMap, setNooraniMap] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  // Persistent class-scope state (`null` = unset = all classes)
  const [scopeClassIds, setScopeClassIds] = useState<string[] | null>(null);
  const [canEditScope, setCanEditScope] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [draftSelectedIds, setDraftSelectedIds] = useState<string[]>([]);
  const [confirmEmptyWarning, setConfirmEmptyWarning] = useState(false);
  const [savingScope, setSavingScope] = useState(false);
  const [scopeMsg, setScopeMsg] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getNooraniPageData()
      .then((pageData) => {
        if (!active) return;
        const clsList = Array.isArray(pageData?.classes) ? pageData.classes : [];
        const savedScope = pageData?.scope?.classIds ?? null;
        setClasses(clsList);
        setAllStudents(Array.isArray(pageData?.students) ? pageData.students : []);
        setNooraniMap(pageData?.nooraniMap || {});
        setScopeClassIds(savedScope);
        setCanEditScope(Boolean(pageData?.scope?.canEdit));
        setDraftSelectedIds(
          savedScope === null
            ? clsList.map((c: any) => String(c.id))
            : [...savedScope]
        );
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const visibleClasses = useMemo(() => {
    if (scopeClassIds === null) return classes;
    const allowed = new Set(scopeClassIds);
    return classes.filter((c) => allowed.has(String(c.id)));
  }, [classes, scopeClassIds]);

  const inScopeStudents = useMemo(() => {
    if (scopeClassIds === null) return allStudents;
    if (scopeClassIds.length === 0) return [];
    const allowed = new Set(scopeClassIds);
    return allStudents.filter((s: any) => {
      const cid =
        s.class_id ||
        (Array.isArray(s.classes) ? s.classes[0]?.id : s.classes?.id) ||
        "";
      return Boolean(cid && allowed.has(String(cid)));
    });
  }, [allStudents, scopeClassIds]);

  const filteredStudents = useMemo(() => {
    const byClass =
      classId === "All"
        ? inScopeStudents
        : inScopeStudents.filter((s: any) => s.class_id === classId);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return byClass;
    return byClass.filter((s) => {
      const name = `${s.first_name || ""} ${s.last_name || ""}`.toLowerCase();
      const roll = String(s.roll_number || "").toLowerCase();
      return name.includes(q) || roll.includes(q);
    });
  }, [inScopeStudents, classId, searchQuery]);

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
      const res = await saveModuleClassScopeAction("noorani", payload);
      if (res?.error) {
        setScopeMsg({ type: "error", text: res.error });
        return;
      }
      const nextScope = res?.classIds ?? null;
      const refreshedStudents =
        nextScope === null
          ? await getStudents({ lite: true })
          : nextScope.length === 0
            ? []
            : await getStudents({ classIds: nextScope, lite: true });
      setAllStudents(Array.isArray(refreshedStudents) ? refreshedStudents : []);
      setScopeClassIds(nextScope);
      setConfirmEmptyWarning(false);
      if (nextScope === null) {
        setDraftSelectedIds(classes.map((c: any) => String(c.id)));
      } else {
        setDraftSelectedIds([...nextScope]);
        if (classId !== "All" && !nextScope.includes(classId)) {
          setClassId("All");
        }
      }
      setScopeMsg({
        type: "success",
        text:
          nextScope === null
            ? "সকল জামাতের জন্য নূরানী ট্র্যাকার চালু করা হয়েছে।"
            : `নূরানী ট্র্যাকারের জামাত-স্কোপ সংরক্ষিত হয়েছে (${toBanglaNumber(
                nextScope.length
              )}টি জামাত)।`,
      });
    } catch {
      setScopeMsg({
        type: "error",
        text: "সেটিংস সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setSavingScope(false);
    }
  };

  const getClassName = (student: any) => {
    if (!student.classes) return "N/A";
    if (Array.isArray(student.classes)) return student.classes[0]?.name || "N/A";
    return student.classes.name || "N/A";
  };

  return (
    <div className="space-y-6">
      <ModuleIntro />
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">নূরানী ও তাজবীদ ট্র্যাকার</h1>
          <p className="text-slate-500 text-sm">
            নূরানী কায়দার ২৭ তখতি ও ১৭ মাখরাজের অগ্রগতি আলাদাভাবে ট্র্যাকিং ও মূল্যায়ন
          </p>
        </div>

        {canEditScope && (
          <button
            type="button"
            onClick={() => {
              setScopeOpen((o) => !o);
              setScopeMsg(null);
              setConfirmEmptyWarning(false);
            }}
            className="inline-flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 px-3.5 py-2 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
          >
            <Settings2 className="w-4 h-4 text-emerald-600" />
            <span>
              জামাত-স্কোপ সেটিংস{" "}
              {scopeClassIds === null
                ? "(সকল জামাত)"
                : `(${toBanglaNumber(scopeClassIds.length)}টি)`}
            </span>
          </button>
        )}
      </div>

      {/* In-page Class Scope Settings Card */}
      {canEditScope && scopeOpen && (
        <div className="bg-white p-5 rounded-2xl border border-emerald-200/80 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                কোন কোন জামাতে নূরানী ও তাজবীদ ট্র্যাকার চালু থাকবে
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                কেবল নির্বাচিত জামাতের শিক্ষার্থীরাই এই মডিউলে দেখা যাবে। পুরোনো কোনো অগ্রগতির ডেটা মুছে যাবে না।
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirmEmptyWarning(false);
                  setDraftSelectedIds(classes.map((c: any) => String(c.id)));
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

          {classes.length === 0 ? (
            <p className="text-xs text-slate-500">কোনো জামাত পাওয়া যায়নি।</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
              {classes.map((c: any) => {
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
                সতর্কতা: কোনো জামাত নির্বাচন না করে সংরক্ষণ করলে নূরানী ট্র্যাকারে কোনো শিক্ষার্থী দেখাবে না। নিশ্চিত হলে আবার &ldquo;সংরক্ষণ করুন&rdquo; বাটনে ক্লিক করুন।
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

      {/* Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="শিক্ষার্থীর নাম বা রোল দিয়ে খুঁজুন..."
            className="w-full pl-9 pr-4 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
        </div>

        <div className="flex items-center space-x-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
          <Filter className="w-4 h-4 text-slate-500 shrink-0" />
          <select
            value={classId}
            onChange={(e) => setClassId(e.target.value)}
            className="border-none focus:outline-none text-xs font-semibold text-slate-800 bg-transparent"
          >
            <option value="All">সকল জামাত</option>
            {visibleClasses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Directory */}
      <div className="bg-white rounded-2xl shadow-xs border border-slate-200/80 overflow-hidden">
        {loading ? (
          <div className="p-4">
            <TableSkeleton rows={7} columns={5} showAvatar />
          </div>
        ) : filteredStudents.length === 0 ? (
          <div className="p-12 text-center text-slate-500 space-y-1">
            <BookOpen className="w-10 h-10 mx-auto text-slate-300 mb-3" />
            <p className="font-semibold text-slate-700">কোনো শিক্ষার্থী পাওয়া যায়নি।</p>
            {scopeClassIds !== null && scopeClassIds.length === 0 && (
              <p className="text-xs text-slate-500">
                নূরানী ট্র্যাকারের জন্য বর্তমানে কোনো জামাত নির্বাচিত নেই।
              </p>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-slate-600">
              <thead className="bg-slate-50/80 text-slate-700 border-b border-slate-200/80">
                <tr>
                  <th className="px-6 py-3.5 font-bold text-xs">রোল নম্বর</th>
                  <th className="px-6 py-3.5 font-bold text-xs">শিক্ষার্থীর নাম</th>
                  <th className="px-6 py-3.5 font-bold text-xs">জামাত</th>
                  <th className="px-6 py-3.5 font-bold text-xs">বর্তমান তখতি ও মাখরাজ</th>
                  <th className="px-6 py-3.5 font-bold text-xs text-right">পদক্ষেপ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredStudents.map((student) => {
                  const nProg = nooraniMap[student.id];
                  const currentTakhti = nProg?.currentTakhtiId
                    ? NOORANI_TAKHTIS.find((t) => t.id === nProg.currentTakhtiId)
                    : null;

                  return (
                    <tr key={student.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-6 py-4 text-slate-900 font-bold font-mono">
                        {student.roll_number || "-"}
                      </td>
                      <td className="px-6 py-4 text-slate-900 font-bold">
                        {student.first_name} {student.last_name}
                      </td>
                      <td className="px-6 py-4">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-100">
                          {getClassName(student)}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {currentTakhti ? (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-emerald-800 bg-emerald-100/80 px-2.5 py-0.5 rounded-md border border-emerald-200">
                              তখতি {toBanglaNumber(currentTakhti.id)}: {currentTakhti.title}
                            </span>
                            {nProg?.makhrajWeaknesses?.length > 0 && (
                              <span className="text-[10px] font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                                {toBanglaNumber(nProg.makhrajWeaknesses.length)} মাখরাজ
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400 italic">প্রারম্ভিক / নির্ধারিত নয়</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <Link
                          href={`/dashboard/noorani/${student.id}`}
                          className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-900 font-bold text-xs bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 rounded-lg border border-emerald-200/70 transition"
                        >
                          <span>তখতি আপডেট</span>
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
