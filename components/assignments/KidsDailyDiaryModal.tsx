"use client";

import { useEffect, useState, useTransition } from "react";
import { saveAssignment } from "@/app/actions/assignments";
import { getStudents } from "@/app/actions/students";
import { getStudentIdNumber } from "@/lib/student-utils";
import type { AssignmentItem, AssignmentTargetType } from "@/lib/assignmentTypes";
import { X, Heart, Smile, Moon, Utensils, Users, User, Loader2 } from "lucide-react";
import { toDhakaDateString } from "@/lib/date-utils";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  classes: { id: string; name: string }[];
  teachers: any[];
  defaultTeacherName?: string;
  initialData?: AssignmentItem | null;
  onSuccess?: () => void;
}

function extractHomeworkFromDescription(description?: string): string {
  if (!description) return "";
  const match = description.match(/^পড়া\/কাজ:\s*(.+?)(?:\.\s*কায়দা\/কুরআন:|$)/);
  if (!match) return "";
  const val = match[1].trim();
  return val === "স্বাভাবিক পাঠ" ? "" : val;
}

export default function KidsDailyDiaryModal({
  isOpen,
  onClose,
  classes,
  teachers,
  defaultTeacherName = "উস্তাদ",
  initialData,
  onSuccess,
}: Props) {
  const [selectedClassId, setSelectedClassId] = useState(
    initialData?.class_id || classes[0]?.id || ""
  );
  const [targetType, setTargetType] = useState<AssignmentTargetType>(
    initialData?.target_type || "CLASS"
  );
  const [selectedStudentId, setSelectedStudentId] = useState(
    initialData?.student_id || ""
  );
  const [classStudents, setClassStudents] = useState<any[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);

  const [date, setDate] = useState(initialData?.assigned_date || toDhakaDateString());
  const [mealStatus, setMealStatus] = useState<"FULL" | "PARTIAL" | "MINIMAL" | "SKIPPED">(
    initialData?.kids_care?.meal_status || "FULL"
  );
  const [napStatus, setNapStatus] = useState<"SLEPT_WELL" | "RESTLESS" | "NO_NAP">(
    initialData?.kids_care?.nap_status || "SLEPT_WELL"
  );
  const [moodStatus, setMoodStatus] = useState<"HAPPY" | "CALM" | "CRYING" | "PLAYFUL">(
    initialData?.kids_care?.mood_status || "HAPPY"
  );
  const [handwriting, setHandwriting] = useState<"EXCELLENT" | "GOOD" | "NEEDS_PRACTICE">(
    initialData?.kids_care?.handwriting_rating || "EXCELLENT"
  );
  const [qaidaPage, setQaidaPage] = useState(
    initialData?.kids_care?.quran_qaida_page || ""
  );
  const [homeworkText, setHomeworkText] = useState(
    extractHomeworkFromDescription(initialData?.description)
  );
  const [remarks, setRemarks] = useState(
    initialData?.kids_care?.teacher_remarks || ""
  );
  const [isPending, startTransition] = useTransition();
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    if (initialData) {
      setSelectedClassId(initialData.class_id || classes[0]?.id || "");
      setTargetType(initialData.target_type || "CLASS");
      setSelectedStudentId(initialData.student_id || "");
      setDate(initialData.assigned_date || toDhakaDateString());
      setMealStatus(initialData.kids_care?.meal_status || "FULL");
      setNapStatus(initialData.kids_care?.nap_status || "SLEPT_WELL");
      setMoodStatus(initialData.kids_care?.mood_status || "HAPPY");
      setHandwriting(initialData.kids_care?.handwriting_rating || "EXCELLENT");
      setQaidaPage(initialData.kids_care?.quran_qaida_page || "");
      setHomeworkText(extractHomeworkFromDescription(initialData.description));
      setRemarks(initialData.kids_care?.teacher_remarks || "");
    } else {
      setSelectedClassId(classes[0]?.id || "");
      setTargetType("CLASS");
      setSelectedStudentId("");
      setDate(toDhakaDateString());
      setMealStatus("FULL");
      setNapStatus("SLEPT_WELL");
      setMoodStatus("HAPPY");
      setHandwriting("EXCELLENT");
      setQaidaPage("");
      setHomeworkText("");
      setRemarks("");
    }
    setErrorMsg("");
  }, [isOpen, initialData, classes]);

  useEffect(() => {
    if (!isOpen || !selectedClassId || targetType !== "STUDENT") return;

    let isMounted = true;
    async function fetchStudents() {
      try {
        setLoadingStudents(true);
        const allStudents = await getStudents();
        if (isMounted && allStudents) {
          setClassStudents(allStudents.filter((s: any) => s.class_id === selectedClassId));
        }
      } catch (err) {
        console.warn("Could not load class students:", err);
      } finally {
        if (isMounted) setLoadingStudents(false);
      }
    }

    fetchStudents();
    return () => {
      isMounted = false;
    };
  }, [isOpen, selectedClassId, targetType]);

  if (!isOpen) return null;

  const selectedClass = classes.find((c) => c.id === selectedClassId) || classes[0];
  const selectedStudent = classStudents.find((s) => s.id === selectedStudentId);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    if (!selectedClassId) {
      setErrorMsg("অনুগ্রহ করে শ্রেণি / জামাত নির্বাচন করুন।");
      return;
    }

    if (targetType === "STUDENT" && !selectedStudentId) {
      setErrorMsg("অনুগ্রহ করে একজন শিশু নির্বাচন করুন।");
      return;
    }

    const studentFullName =
      targetType === "STUDENT"
        ? `${selectedStudent?.first_name || ""} ${selectedStudent?.last_name || ""}`.trim() ||
          initialData?.student_name ||
          "শিক্ষার্থী"
        : "";

    const title =
      targetType === "STUDENT" && studentFullName
        ? `${selectedClass?.name || "শিশু বিভাগ"} (${studentFullName}) - দৈনিক শিশু কেয়ার ও ডায়েরি`
        : `${selectedClass?.name || "শিশু বিভাগ"} - দৈনিক শিশু কেয়ার ও ডায়েরি`;
    const description = `পড়া/কাজ: ${homeworkText || "স্বাভাবিক পাঠ"}. কায়দা/কুরআন: ${qaidaPage || "নিয়মিত মশক"}. শিক্ষক মন্তব্য: ${remarks || "আজকের দিনটি চমৎকার কেটেছে।"}`;

    startTransition(async () => {
      const res = await saveAssignment({
        id: initialData?.id,
        title,
        type: "KIDS_DIARY",
        target_type: targetType,
        class_id: selectedClassId,
        class_name: selectedClass?.name || "শিশু শ্রেণি",
        student_id: targetType === "STUDENT" ? selectedStudentId : null,
        student_name: targetType === "STUDENT" ? studentFullName : null,
        student_roll:
          targetType === "STUDENT"
            ? selectedStudent?.roll_number ?? initialData?.student_roll ?? null
            : null,
        subject_name: "নূরানী দ্বীনিয়াত ও শিশু কেয়ার",
        description,
        assigned_date: date,
        teacher_name: initialData?.teacher_name || defaultTeacherName,
        kids_care: {
          meal_status: mealStatus,
          nap_status: napStatus,
          mood_status: moodStatus,
          handwriting_rating: handwriting,
          quran_qaida_page: qaidaPage,
          teacher_remarks: remarks,
        },
      });

      if ((res as any)?.error) {
        setErrorMsg((res as any).error);
      } else {
        if (onSuccess) onSuccess();
        onClose();
      }
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-xl w-full border border-slate-200 shadow-2xl overflow-hidden my-6 animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="bg-gradient-to-r from-pink-500 via-rose-500 to-amber-500 text-white p-5 flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-white/20 rounded-2xl backdrop-blur-md">
              <Heart className="w-6 h-6 text-white" />
            </div>
            <div>
              <h2 className="text-lg font-bold">
                {initialData
                  ? "ছোটদের দৈনিক কেয়ার ও ডায়েরি সম্পাদনা"
                  : "ছোটদের দৈনিক কেয়ার ও ডায়েরি এন্ট্রি"}
              </h2>
              <p className="text-xs text-rose-100 mt-0.5">খাবার, ঘুম, পড়া ও আচরণগত আপডেট সরাসরি অভিভাবকদের পোর্টালে যাবে</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-white/20 transition text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5">
          {errorMsg && (
            <div className="p-3 bg-red-50 text-red-700 text-xs rounded-xl font-bold border border-red-200">
              {errorMsg}
            </div>
          )}

          {/* Class & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 mb-1 block">শ্রেণি / জামাত</label>
              <select
                value={selectedClassId}
                onChange={(e) => {
                  setSelectedClassId(e.target.value);
                  setSelectedStudentId("");
                }}
                className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
              >
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 mb-1 block">তারিখ</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full text-xs font-bold p-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
              />
            </div>
          </div>

          {/* Target Type Toggle: পুরো জামাত vs একজন শিশু */}
          <div>
            <label className="text-xs font-bold text-slate-700 mb-1.5 block">প্রাপক</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setTargetType("CLASS")}
                className={`p-2 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  targetType === "CLASS"
                    ? "bg-rose-50 text-rose-800 border-rose-300 ring-2 ring-rose-500/20"
                    : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                }`}
              >
                <Users className="w-4 h-4" />
                <span>পুরো জামাত</span>
              </button>

              <button
                type="button"
                onClick={() => setTargetType("STUDENT")}
                className={`p-2 rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  targetType === "STUDENT"
                    ? "bg-rose-50 text-rose-800 border-rose-300 ring-2 ring-rose-500/20"
                    : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
                }`}
              >
                <User className="w-4 h-4" />
                <span>একজন শিশু</span>
              </button>
            </div>
          </div>

          {/* Specific child picker when targetType === 'STUDENT' */}
          {targetType === "STUDENT" && (
            <div className="p-3 bg-amber-50/60 border border-amber-200 rounded-2xl space-y-2 animate-in fade-in">
              <label className="block text-xs font-bold text-amber-900">
                শিশু নির্বাচন করুন <span className="text-rose-600">*</span>
              </label>
              {loadingStudents ? (
                <div className="text-xs text-amber-700 flex items-center gap-2 py-1">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>জামাতের ছাত্রদের তালিকা লোড হচ্ছে...</span>
                </div>
              ) : classStudents.length > 0 ? (
                <select
                  value={selectedStudentId}
                  onChange={(e) => setSelectedStudentId(e.target.value)}
                  required
                  className="w-full p-2.5 bg-white border border-amber-300 rounded-xl text-xs sm:text-sm font-semibold focus:ring-2 focus:ring-rose-400 focus:outline-none"
                >
                  <option value="">-- শিশু নির্বাচন করুন --</option>
                  {classStudents.map((s) => (
                    <option key={s.id} value={s.id}>
                      [আইডি: {getStudentIdNumber(s, classStudents)}] রোল: {s.roll_number || "নাই"} - {s.first_name} {s.last_name}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-amber-800">
                  এই জামাতে কোনো নিবন্ধিত শিশু পাওয়া যায়নি। অনুগ্রহ করে অন্য জামাত নির্বাচন করুন।
                </p>
              )}
            </div>
          )}

          {/* Meal Status */}
          <div>
            <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
              <Utensils className="w-4 h-4 text-amber-600" />
              <span>দুপুরের খাবার / টিফিন অবস্থা</span>
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {[
                { id: "FULL", label: "সম্পূর্ণ খেয়েছে 🍛", bg: "hover:bg-emerald-50 border-emerald-300" },
                { id: "PARTIAL", label: "অর্ধেক খেয়েছে 🍲", bg: "hover:bg-amber-50 border-amber-300" },
                { id: "MINIMAL", label: "খুব সামান্য 🥣", bg: "hover:bg-orange-50 border-orange-300" },
                { id: "SKIPPED", label: "খেতে চায়নি ❌", bg: "hover:bg-rose-50 border-rose-300" },
              ].map((item) => (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => setMealStatus(item.id as any)}
                  className={`p-2 rounded-xl text-xs font-bold border transition text-center select-none ${
                    mealStatus === item.id
                      ? "bg-amber-100/90 text-amber-900 border-amber-500 shadow-xs ring-1 ring-amber-400"
                      : `bg-white text-slate-700 ${item.bg}`
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Mood & Nap Status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Smile className="w-4 h-4 text-pink-600" />
                <span>আজকের মেজাজ / মুড</span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: "HAPPY", label: "হাসিখুশি 😊" },
                  { id: "PLAYFUL", label: "চঞ্চল ও খেলা 🤸" },
                  { id: "CALM", label: "শান্ত 😌" },
                  { id: "CRYING", label: "কান্নাকাটি 😢" },
                ].map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => setMoodStatus(item.id as any)}
                    className={`p-2 rounded-xl text-xs font-bold border transition text-center select-none ${
                      moodStatus === item.id
                        ? "bg-pink-100 text-pink-900 border-pink-500 shadow-xs ring-1 ring-pink-400"
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Moon className="w-4 h-4 text-indigo-600" />
                <span>দুপুরের বিশ্রাম / ঘুম</span>
              </label>
              <div className="grid grid-cols-1 gap-2">
                {[
                  { id: "SLEPT_WELL", label: "শান্তিমতো ঘুমিয়েছে 😴" },
                  { id: "RESTLESS", label: "সামান্য বিশ্রাম নিয়েছে 🥱" },
                  { id: "NO_NAP", label: "ঘুমায়নি, খেলাধুলা করেছে ⚡" },
                ].map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => setNapStatus(item.id as any)}
                    className={`p-2 rounded-xl text-xs font-bold border transition text-center select-none ${
                      napStatus === item.id
                        ? "bg-indigo-100 text-indigo-900 border-indigo-500 shadow-xs ring-1 ring-indigo-400"
                        : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Lessons & Homework */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 mb-1 block">
                নূরানী কায়দা / কুরআন সবক
              </label>
              <input
                type="text"
                value={qaidaPage}
                onChange={(e) => setQaidaPage(e.target.value)}
                placeholder="যেমন: তখতি ৩ হরকত বা পৃষ্ঠা ৭"
                className="w-full text-xs p-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 mb-1 block">
                হাতের লেখা ও হোমওয়ার্ক
              </label>
              <input
                type="text"
                value={homeworkText}
                onChange={(e) => setHomeworkText(e.target.value)}
                placeholder="যেমন: ১ পৃষ্ঠা আলিফ-বা লেখা"
                className="w-full text-xs p-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
              />
            </div>
          </div>

          {/* Remarks */}
          <div>
            <label className="text-xs font-bold text-slate-700 mb-1 block">
              অভিভাবকের উদ্দেশ্যে শিক্ষকের বার্তা / দোয়া
            </label>
            <textarea
              rows={2}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="যেমন: মাশাআল্লাহ বাচ্চা আজ খুব সুন্দর সালাম দিয়েছে এবং ক্লাসে মনোযোগ ছিল..."
              className="w-full text-xs p-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-400"
            />
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end space-x-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={isPending}
              className="px-5 py-2.5 bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-700 hover:to-amber-700 text-white rounded-xl text-xs font-bold transition disabled:opacity-50 shadow-md cursor-pointer flex items-center gap-2"
            >
              {isPending ? "পোস্ট হচ্ছে..." : "ডায়েরি পোস্ট করুন"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
