"use client";
import {postTeacherEntry} from '@/lib/portal-sync';
import {usePortalOwner} from '@/hooks/useOfflinePortalData';

import { useState, useMemo, useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  Save,
  CheckCircle2,
  AlertCircle,
  FileText,
  Search,
  BookOpen,
  Calendar,
  Phone,
  Loader2,
} from "lucide-react";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { resolveStudentIdBn } from "@/lib/student-utils";
import { apiUrl } from "@/lib/api-url";
import {
  findActiveSyllabusForKitab,
  KITAB_ROLE_SUBTITLE_BN,
  type Syllabus,
} from "@/lib/syllabus";

interface Props {
  classes: any[];
  students: any[];
  existingLogs: any[];
  currentClassId: string;
  currentDate: string;
  teacherId?: string;
  madrasaId?: string;
  activeSyllabuses?: Syllabus[];
}

export default function KitabEntryClient({
  classes,
  students,
  existingLogs,
  currentClassId,
  currentDate,
  teacherId,
  madrasaId,
  activeSyllabuses = [],
}: Props) {
  const router = useRouter();
  const syncOwner = usePortalOwner();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [syllabusNotice, setSyllabusNotice] = useState<string | null>(null);
  const [isChangingClass, startClassTransition] = useTransition();
  const [selectedClassId, setSelectedClassId] = useState(currentClassId);

  useEffect(() => {
    setSelectedClassId(currentClassId);
  }, [currentClassId]);
  const [searchQuery, setSearchQuery] = useState("");

  // Default subject/kitab for whole class entry or per student
  const [subjectName, setSubjectName] = useState("");
  const [chapterName, setChapterName] = useState("");
  const [pageNumber, setPageNumber] = useState("");

  const [kitabState, setKitabState] = useState<Record<string, any>>(() => {
    const initialState: Record<string, any> = {};
    students.forEach((s) => {
      const existing = existingLogs.find((l) => l.student_id === s.id);
      let pageStr = "";
      if (existing?.page_from && existing?.page_to) {
        pageStr = `${existing.page_from} - ${existing.page_to}`;
      } else if (existing?.page_from) {
        pageStr = existing.page_from;
      } else if (existing?.page_number) {
        pageStr = existing.page_number;
      }

      initialState[s.id] = {
        subject_name: existing?.kitab_name || existing?.subject_name || "",
        chapter_name: existing?.notes || existing?.chapter_name || existing?.bab || "",
        page_number: pageStr,
        teacher_remarks: existing?.performance_rating || existing?.teacher_remarks || existing?.remarks || "",
        attendance_status: existing?.status || "Present",
      };
    });
    return initialState;
  });

  useEffect(() => {
    const initialState: Record<string, any> = {};
    students.forEach((s) => {
      const existing = existingLogs.find((l) => l.student_id === s.id);
      let pageStr = "";
      if (existing?.page_from && existing?.page_to) {
        pageStr = `${existing.page_from} - ${existing.page_to}`;
      } else if (existing?.page_from) {
        pageStr = existing.page_from;
      } else if (existing?.page_number) {
        pageStr = existing.page_number;
      }

      initialState[s.id] = {
        subject_name: existing?.kitab_name || existing?.subject_name || "",
        chapter_name: existing?.notes || existing?.chapter_name || existing?.bab || "",
        page_number: pageStr,
        teacher_remarks: existing?.performance_rating || existing?.teacher_remarks || existing?.remarks || "",
        attendance_status: existing?.status || "Present",
      };
    });
    setKitabState(initialState);
  }, [students, existingLogs]);

  const activeBookName = useMemo(() => {
    if (subjectName.trim()) return subjectName.trim();
    const firstEntered = Object.values(kitabState).find(
      (st: any) => st?.subject_name && String(st.subject_name).trim()
    );
    if (firstEntered?.subject_name) return String(firstEntered.subject_name).trim();
    const firstExisting = existingLogs.find((l) => l?.kitab_name);
    return firstExisting?.kitab_name ? String(firstExisting.kitab_name).trim() : "";
  }, [subjectName, kitabState, existingLogs]);

  const matchedSyllabus = useMemo(
    () =>
      findActiveSyllabusForKitab(
        activeSyllabuses,
        selectedClassId || currentClassId,
        activeBookName
      ),
    [activeSyllabuses, selectedClassId, currentClassId, activeBookName]
  );

  const syllabusHref = matchedSyllabus
    ? `/teacher-portal/syllabus?syllabus_id=${encodeURIComponent(matchedSyllabus.id)}`
    : "/teacher-portal/syllabus";

  const handleClassChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newClassId = e.target.value;
    setSelectedClassId(newClassId);
    startClassTransition(() => {
      router.push(`/teacher-portal/kitab?class_id=${newClassId}&date=${currentDate}`);
    });
  };

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newDate = e.target.value;
    startClassTransition(() => {
      router.push(`/teacher-portal/kitab?class_id=${selectedClassId || currentClassId}&date=${newDate}`);
    });
  };

  const handleChange = (studentId: string, field: string, value: string) => {
    setKitabState((prev) => ({
      ...prev,
      [studentId]: { ...prev[studentId], [field]: value },
    }));
  };

  // Quick batch apply lesson to all students in this class
  const applyLessonToAll = () => {
    setKitabState((prev) => {
      const next = { ...prev };
      students.forEach((s) => {
        next[s.id] = {
          ...next[s.id],
          subject_name: subjectName,
          chapter_name: chapterName,
          page_number: pageNumber,
        };
      });
      return next;
    });
    setMessage("সকল শিক্ষার্থীর জন্য কিতাব পাঠ আপডেট করা হয়েছে! সংরক্ষণে ক্লিক করুন।");
    setTimeout(() => setMessage(""), 4000);
  };

  const filteredStudents = useMemo(() => {
    if (!searchQuery.trim()) return students;
    const q = searchQuery.toLowerCase();
    return students.filter(
      (s) =>
        s.first_name?.toLowerCase().includes(q) ||
        s.last_name?.toLowerCase().includes(q) ||
        String(s.roll_number || "").includes(q)
    );
  }, [students, searchQuery]);

  const saveKitabLogs = async () => {
    setLoading(true);
    setMessage("");
    setSyllabusNotice(null);

    try {
      const recordsToSave = students.map((s) => {
        const state = kitabState[s.id] || {};
        const existing = existingLogs.find((l) => l.student_id === s.id && l.kitab_name===(state.subject_name || subjectName));

        const rawPage = (state.page_number || pageNumber || "").trim();
        const parts = rawPage.includes("-") ? rawPage.split("-") : [rawPage];
        const pageFrom = parts[0]?.trim() || null;
        const pageTo = parts[1]?.trim() || null;

        return {
          student_id: s.id,
          teacher_id: teacherId || null,
          existing_id: existing?.id || null,
          kitab_name: state.subject_name || subjectName || "",
          page_from: pageFrom,
          page_to: pageTo,
          performance_rating: state.teacher_remarks || null,
          notes: state.chapter_name || chapterName || null,
        };
      }).filter(r=>r.kitab_name.trim());
      if (!recordsToSave.length) throw new Error("কিতাবের নাম আবশ্যক।");

      const result = await postTeacherEntry('kitab',{
          madrasa_id: madrasaId,
          current_class_id: currentClassId,
          current_date: currentDate,
          records: recordsToSave,
        },syncOwner);


      if (!result.success) {
        throw new Error(result.error || "সংরক্ষণ ব্যর্থ হয়েছে");
      }

      const notice =
        !result.offlineQueued && typeof result.data?.syllabusNotice === "string"
          ? result.data.syllabusNotice
          : null;
      setSyllabusNotice(notice);

      setMessage(
        result.offlineQueued
          ? "অফলাইনে কিতাব পাঠ সংরক্ষিত হয়েছে! ইন্টারনেট এলে স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।"
          : "আজকের কিতাব পাঠ ও দরস ডায়েরি সফলভাবে সংরক্ষিত হয়েছে!"
      );
      setTimeout(() => setMessage(""), 4000);
      if (!result.offlineQueued) {
        router.refresh();
      }
    } catch (err: any) {
      console.error(err);
      setMessage("কিতাব রেকর্ড সংরক্ষণে সমস্যা হয়েছে।");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-2 bg-indigo-50 text-indigo-700 rounded-xl">
              <FileText className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">কিতাবাত ও দরস পাঠ ডায়েরি</h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {KITAB_ROLE_SUBTITLE_BN}
          </p>
        </div>

        <a
          href={syllabusHref}
          className="px-4 py-2 bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors self-start sm:self-auto shrink-0 shadow-2xs"
        >
          <BookOpen className="w-4 h-4 text-emerald-600" />
          <span>
            {matchedSyllabus
              ? `সিলেবাস দেখুন: ${matchedSyllabus.book_name || matchedSyllabus.subject_name}`
              : "সিলেবাস ও অগ্রগতি ট্র্যাকার"}
          </span>
        </a>
      </div>

      {/* Class & Quick Fill Bar */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold text-slate-700">
                জামাত / কিতাব বিভাগ <span className="text-indigo-600">*</span>
              </label>
              {isChangingClass && (
                <span className="flex items-center gap-1 text-[11px] text-indigo-600 font-medium">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>লোড হচ্ছে...</span>
                </span>
              )}
            </div>
            <select
              value={selectedClassId || currentClassId}
              onChange={handleClassChange}
              disabled={isChangingClass}
              className="w-full p-2.5 sm:p-3 border border-slate-300 rounded-xl text-xs sm:text-sm font-semibold bg-white focus:ring-2 focus:ring-indigo-600 focus:outline-none disabled:opacity-60"
            >
              {classes.map((c: any) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              পাঠদানের তারিখ <span className="text-indigo-600">*</span>
            </label>
            <input
              type="date"
              value={currentDate}
              onChange={handleDateChange}
              className="w-full p-2.5 sm:p-3 border border-slate-300 rounded-xl text-xs sm:text-sm font-semibold focus:ring-2 focus:ring-indigo-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Quick Batch Lesson Set */}
        <div className="p-3.5 bg-indigo-50/70 border border-indigo-100 rounded-xl space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-indigo-900">একত্রে পুরো জামাতের পাঠ নির্ধারণ (Quick Batch Apply):</span>
            <div className="flex items-center gap-2">
              {matchedSyllabus && (
                <a
                  href={syllabusHref}
                  className="px-2.5 py-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border border-emerald-300 rounded-lg text-[11px] font-bold transition"
                >
                  সংশ্লিষ্ট সিলেবাস দেখুন →
                </a>
              )}
              <button
                type="button"
                onClick={applyLessonToAll}
                className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shadow-xs transition"
              >
                সবাইকে প্রযোজ্য করুন
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              placeholder="কিতাবের নাম (যেমন: হেদায়া)"
              value={subjectName}
              onChange={(e) => setSubjectName(e.target.value)}
              className="text-xs p-2 border border-indigo-200 rounded-lg bg-white focus:ring-2 focus:ring-indigo-600 focus:outline-none"
            />
            <input
              type="text"
              placeholder="অধ্যায় / বাব (যেমন: কিতাবুস সালাত)"
              value={chapterName}
              onChange={(e) => setChapterName(e.target.value)}
              className="text-xs p-2 border border-indigo-200 rounded-lg bg-white focus:ring-2 focus:ring-indigo-600 focus:outline-none"
            />
            <input
              type="text"
              placeholder="পৃষ্ঠা / হাদিস নং (যেমন: পৃ. ১২৫)"
              value={pageNumber}
              onChange={(e) => setPageNumber(e.target.value)}
              className="text-xs p-2 border border-indigo-200 rounded-lg bg-white focus:ring-2 focus:ring-indigo-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Search */}
        <div className="relative pt-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            placeholder="শিক্ষার্থীর নাম বা রোল লিখে খুঁজুন..."
            className="w-full pl-10 pr-4 py-2 border border-slate-200 rounded-xl text-xs sm:text-sm bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-600 focus:outline-none"
          />
        </div>
      </div>

      {/* Message Notification */}
      {message && (
        <div
          className={`p-4 rounded-2xl text-xs sm:text-sm font-semibold flex items-center gap-2 shadow-xs ${
            message.includes("সফল") || message.includes("আপডেট")
              ? "bg-emerald-50 text-emerald-900 border border-emerald-300"
              : "bg-red-50 text-red-900 border border-red-300"
          }`}
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span>{message}</span>
        </div>
      )}

      {syllabusNotice && (
        <div className="p-3.5 rounded-2xl text-xs sm:text-sm font-medium bg-amber-50 text-amber-900 border border-amber-300 flex items-center gap-2 shadow-xs">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{syllabusNotice}</span>
        </div>
      )}

      {/* Students List Table / Cards */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                <th className="px-4 py-3.5">শিক্ষার্থী</th>
                <th className="px-4 py-3.5">কিতাবের নাম</th>
                <th className="px-4 py-3.5">অধ্যায় / বাব</th>
                <th className="px-4 py-3.5">পৃষ্ঠা নম্বর</th>
                <th className="px-4 py-3.5">শিক্ষক মন্তব্য</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredStudents.length > 0 ? (
                filteredStudents.map((s) => {
                  const state = kitabState[s.id] || {};
                  return (
                    <tr key={s.id} className="hover:bg-slate-50/60 transition">
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-xs shrink-0 overflow-hidden border border-indigo-200 shadow-2xs">
                            {s.photo_url ? (
                              <img src={s.photo_url} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <span>{s.first_name?.[0] || "শ"}</span>
                            )}
                          </div>
                          <div>
                            <div className="font-bold text-slate-900">{s.first_name} {s.last_name}</div>
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-0.5">
                              <span>রোল: <strong className="text-slate-700">{toBanglaNumber(s.roll_number || "-")}</strong></span>
                              <span>•</span>
                              <span className="font-mono">আইডি: {toBanglaNumber(s.student_id_formatted || s.student_id || "—")}</span>
                              {s.phone && (
                                <>
                                  <span>•</span>
                                  <a href={`tel:${s.phone}`} className="text-blue-600 hover:underline inline-flex items-center gap-0.5">
                                    <Phone className="w-2.5 h-2.5" />
                                    <span className="font-mono">{s.phone}</span>
                                  </a>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <input
                          type="text"
                          value={state.subject_name || ""}
                          onChange={(e) => handleChange(s.id, "subject_name", e.target.value)}
                          className="w-full text-xs p-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-600 focus:outline-none"
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <input
                          type="text"
                          value={state.chapter_name || ""}
                          onChange={(e) => handleChange(s.id, "chapter_name", e.target.value)}
                          className="w-full text-xs p-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-600 focus:outline-none"
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <input
                          type="text"
                          value={state.page_number || ""}
                          onChange={(e) => handleChange(s.id, "page_number", e.target.value)}
                          className="w-full text-xs p-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-600 focus:outline-none"
                        />
                      </td>
                      <td className="px-4 py-3.5">
                        <input
                          type="text"
                          placeholder="মন্তব্য লিখুন..."
                          value={state.teacher_remarks || ""}
                          onChange={(e) => handleChange(s.id, "teacher_remarks", e.target.value)}
                          className="w-full text-xs p-2 border border-slate-200 rounded-xl focus:ring-2 focus:ring-indigo-600 focus:outline-none"
                        />
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={5} className="text-center py-10 text-slate-400 text-sm">
                    কোন শিক্ষার্থী পাওয়া যায়নি।
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile View */}
        <div className="lg:hidden divide-y divide-slate-100">
          {filteredStudents.length > 0 ? (
            filteredStudents.map((s) => {
              const state = kitabState[s.id] || {};
              return (
                <div key={s.id} className="p-4 space-y-2.5 bg-white">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-xs shrink-0 overflow-hidden border border-indigo-200">
                        {s.photo_url ? (
                          <img src={s.photo_url} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <span>{s.first_name?.[0] || "শ"}</span>
                        )}
                      </div>
                      <div>
                        <strong className="text-sm text-slate-900 leading-tight block">{s.first_name} {s.last_name}</strong>
                        <div className="flex items-center gap-1.5 text-[10px] text-slate-500 font-mono mt-0.5">
                          <span>আইডি: {toBanglaNumber(s.student_id_formatted || s.student_id || "—")}</span>
                          {s.phone && (
                            <>
                              <span>•</span>
                              <a href={`tel:${s.phone}`} className="text-blue-600 hover:underline inline-flex items-center gap-0.5">
                                <Phone className="w-2.5 h-2.5" />
                                <span>{s.phone}</span>
                              </a>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-indigo-800 bg-indigo-50 px-2.5 py-0.5 rounded-lg shrink-0">
                      রোল: {toBanglaNumber(s.roll_number || "-")}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">কিতাবের নাম</label>
                      <input
                        type="text"
                        value={state.subject_name || ""}
                        onChange={(e) => handleChange(s.id, "subject_name", e.target.value)}
                        className="w-full text-xs p-2 border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">অধ্যায় / বাব</label>
                      <input
                        type="text"
                        value={state.chapter_name || ""}
                        onChange={(e) => handleChange(s.id, "chapter_name", e.target.value)}
                        className="w-full text-xs p-2 border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">পৃষ্ঠা নম্বর</label>
                      <input
                        type="text"
                        value={state.page_number || ""}
                        onChange={(e) => handleChange(s.id, "page_number", e.target.value)}
                        className="w-full text-xs p-2 border border-slate-200 rounded-xl"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">মন্তব্য</label>
                      <input
                        type="text"
                        placeholder="মন্তব্য..."
                        value={state.teacher_remarks || ""}
                        onChange={(e) => handleChange(s.id, "teacher_remarks", e.target.value)}
                        className="w-full text-xs p-2 border border-slate-200 rounded-xl"
                      />
                    </div>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="p-8 text-center text-slate-400 text-xs">কোন শিক্ষার্থী পাওয়া যায়নি।</div>
          )}
        </div>

        {/* Save Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
          <div className="text-xs text-slate-500 font-medium">
            মোট শিক্ষার্থী: <strong>{toBanglaNumber(students.length)}</strong> জন
          </div>

          <button
            type="button"
            onClick={saveKitabLogs}
            disabled={loading || students.length === 0}
            className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-bold rounded-xl shadow-md transition flex items-center gap-2 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{loading ? "সংরক্ষণ হচ্ছে..." : "কিতাবাত ডায়েরি সংরক্ষণ করুন"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
