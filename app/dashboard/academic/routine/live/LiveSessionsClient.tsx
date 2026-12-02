"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  Video,
  Plus,
  Edit3,
  Trash2,
  ExternalLink,
  ArrowLeft,
  Calendar,
  Clock,
  CheckCircle2,
  AlertCircle,
  X,
  Radio,
} from "lucide-react";
import {
  LIVE_PROVIDER_LABELS,
  getLiveSessionWindow,
  validateAndClassifyLiveUrl,
  type LiveSessionRecord,
} from "@/lib/live-sessions";
import {
  createLiveSession,
  updateLiveSession,
  deleteLiveSession,
  getAdminLiveSessionsData,
  type AdminLiveSessionsWorkspaceData,
} from "@/app/actions/live-sessions";
import { formatBanglaTime } from "@/lib/routine-helper";
import { toBanglaNumber } from "@/lib/numberToBangla";

export default function LiveSessionsClient({
  initialData,
}: {
  initialData: AdminLiveSessionsWorkspaceData;
}) {
  const [sessions, setSessions] = useState<LiveSessionRecord[]>(
    initialData.sessions || []
  );
  const [classes] = useState(initialData.classes || []);
  const [teachers] = useState(initialData.teachers || []);
  const [todayDate] = useState(initialData.todayDate);

  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Create / Edit Modal
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<LiveSessionRecord | null>(null);
  const [title, setTitle] = useState("");
  const [jamaatId, setJamaatId] = useState(classes[0]?.id || "");
  const [subject, setSubject] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [teacherName, setTeacherName] = useState("");
  const [date, setDate] = useState(todayDate);
  const [startTime, setStartTime] = useState("10:00");
  const [endTime, setEndTime] = useState("11:00");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);

  // Delete Confirm Modal (in-app)
  const [deleteTarget, setDeleteTarget] = useState<LiveSessionRecord | null>(
    null
  );
  const [deleting, setDeleting] = useState(false);

  const urlPreview = useMemo(() => {
    if (!url.trim()) return null;
    return validateAndClassifyLiveUrl(url);
  }, [url]);

  const groupedByDate = useMemo(() => {
    const groups = new Map<string, LiveSessionRecord[]>();
    for (const s of sessions) {
      const key = s.date || "অনির্ধারিত";
      const arr = groups.get(key) || [];
      arr.push(s);
      groups.set(key, arr);
    }
    return [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [sessions]);

  async function refreshData() {
    const fresh = await getAdminLiveSessionsData();
    setSessions(fresh.sessions || []);
  }

  function openCreateModal(forToday = true) {
    setEditing(null);
    setTitle("");
    setJamaatId(classes[0]?.id || "");
    setSubject("");
    setTeacherId(teachers[0]?.id || "");
    setTeacherName(teachers[0]?.name || "");
    setDate(forToday ? todayDate : todayDate);
    setStartTime("10:00");
    setEndTime("11:00");
    setUrl("");
    setShowModal(true);
  }

  function openEditModal(s: LiveSessionRecord) {
    setEditing(s);
    setTitle(s.title);
    setJamaatId(s.jamaat_id);
    setSubject(s.subject || "");
    setTeacherId(s.teacher_id || "");
    setTeacherName(s.teacher_name);
    setDate(s.date);
    setStartTime(s.start_time);
    setEndTime(s.end_time);
    setUrl(s.url);
    setShowModal(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setToast(null);
    try {
      const chosenClass = classes.find((c) => c.id === jamaatId);
      const chosenTeacher = teachers.find((t) => t.id === teacherId);
      const finalTeacherName =
        teacherName.trim() || chosenTeacher?.name || "উস্তাদ";

      if (editing) {
        const res = await updateLiveSession(editing.id, {
          title,
          jamaat_id: jamaatId,
          jamaat_name: chosenClass?.name || editing.jamaat_name,
          subject,
          teacher_id: teacherId || null,
          teacher_name: finalTeacherName,
          date,
          start_time: startTime,
          end_time: endTime,
          url,
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setShowModal(false);
        setToast({ type: "success", text: `লাইভ সেশন আপডেট হয়েছে (${title.trim()})।` });
        await refreshData();
      } else {
        const res = await createLiveSession({
          title,
          jamaat_id: jamaatId,
          jamaat_name: chosenClass?.name || "নির্ধারিত জামাত",
          subject,
          teacher_id: teacherId || null,
          teacher_name: finalTeacherName,
          date,
          start_time: startTime,
          end_time: endTime,
          url,
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setShowModal(false);
        setToast({
          type: "success",
          text: `নতুন লাইভ ক্লাস যুক্ত হয়েছে (${title.trim()})।`,
        });
        await refreshData();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setToast(null);
    try {
      const res = await deleteLiveSession(deleteTarget.id);
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setDeleteTarget(null);
      setToast({
        type: "success",
        text: `লাইভ সেশন মুছে ফেলা হয়েছে (${deleteTarget.title})।`,
      });
      await refreshData();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto pb-16">
      {/* Header */}
      <div className="bg-white p-5 sm:p-6 rounded-3xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <Link
            href="/dashboard/academic/routine"
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>ক্লাস ও বিষয় রুটিন</span>
          </Link>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 flex items-center gap-2">
            <Video className="w-6 h-6 text-emerald-600" />
            <span>অনলাইন লাইভ ক্লাস লিংক</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            YouTube Live, Facebook Live, Zoom, Google Meet বা Jitsi লিংক নির্ধারিত জামাতের শিক্ষার্থীদের পোর্টালে পৌঁছে দিন
          </p>
        </div>

        <button
          type="button"
          onClick={() => openCreateModal(true)}
          className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition flex items-center gap-2 shadow-xs cursor-pointer self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          <span>+ আজকের জন্য লাইভ ক্লাস</span>
        </button>
      </div>

      {/* Toast */}
      {toast && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm font-medium ${
            toast.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="p-1 hover:bg-black/5 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sessions Grouped by Date */}
      {groupedByDate.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <Video className="w-10 h-10 mx-auto text-slate-300" />
          <p className="text-sm font-bold text-slate-600">
            এখনো কোনো লাইভ ক্লাস সেশন যুক্ত করা হয়নি
          </p>
          <button
            type="button"
            onClick={() => openCreateModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold hover:bg-emerald-700 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>প্রথম লাইভ ক্লাস যোগ করুন</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {groupedByDate.map(([groupDate, items]) => {
            const isToday = groupDate === todayDate;
            return (
              <div
                key={groupDate}
                className={`rounded-2xl border p-4 space-y-3 ${
                  isToday
                    ? "bg-emerald-50/40 border-emerald-300"
                    : "bg-white border-slate-200"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-emerald-600" />
                    <h2 className="text-sm font-black text-slate-900">
                      {isToday ? `আজকের সেশন (${groupDate})` : groupDate}
                    </h2>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                      {toBanglaNumber(items.length)}টি
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {items.map((s) => {
                    const win = getLiveSessionWindow(s);
                    return (
                      <div
                        key={s.id}
                        className="bg-white rounded-xl border border-slate-200 p-3.5 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {win === "LIVE" && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">
                                <Radio className="w-3 h-3" />
                                <span>লাইভ চলছে</span>
                              </span>
                            )}
                            {win === "UPCOMING" && (
                              <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold">
                                আসন্ন
                              </span>
                            )}
                            {win === "PAST" && (
                              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">
                                সমাপ্ত
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                              {LIVE_PROVIDER_LABELS[s.provider]}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-semibold">
                              {s.jamaat_name}
                            </span>
                          </div>
                          <h3 className="text-sm font-bold text-slate-900">
                            {s.title}
                          </h3>
                          <p className="text-xs text-slate-500 flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5" />
                            <span>
                              {formatBanglaTime(s.start_time)} – {formatBanglaTime(s.end_time)}
                            </span>
                            <span>• উস্তাদ: {s.teacher_name}</span>
                            {s.subject ? <span>• {s.subject}</span> : null}
                          </p>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                          <a
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 hover:underline"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>ক্লাসে যোগ দিন</span>
                          </a>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditModal(s)}
                              className="px-2 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>সম্পাদনা</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(s)}
                              className="px-2 py-1 rounded-lg border border-red-200 hover:bg-red-50 text-xs text-red-600 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>মুছুন</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal 1: Create / Edit */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editing ? "লাইভ ক্লাস সম্পাদনা" : "নতুন লাইভ ক্লাস যুক্ত করুন"}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ক্লাসের শিরোনাম *
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="যেমন: হিদায়াতুন্নাহু — অনলাইন দারস"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    জামাত *
                  </label>
                  <select
                    required
                    value={jamaatId}
                    onChange={(e) => setJamaatId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                  >
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    বিষয় / কিতাব (ঐচ্ছিক)
                  </label>
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="যেমন: নাহু / ফিকহ"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    উস্তাদ নির্বাচন
                  </label>
                  <select
                    value={teacherId}
                    onChange={(e) => {
                      setTeacherId(e.target.value);
                      const found = teachers.find((t) => t.id === e.target.value);
                      if (found) setTeacherName(found.name);
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                  >
                    <option value="">অন্যান্য / নিজে লিখুন</option>
                    {teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    উস্তাদের নাম *
                  </label>
                  <input
                    type="text"
                    required
                    value={teacherName}
                    onChange={(e) => setTeacherName(e.target.value)}
                    placeholder="উস্তাদের নাম"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    তারিখ *
                  </label>
                  <input
                    type="date"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full px-2 py-2 text-xs border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    শুরু (HH:MM) *
                  </label>
                  <input
                    type="time"
                    required
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full px-2 py-2 text-xs border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    শেষ (HH:MM) *
                  </label>
                  <input
                    type="time"
                    required
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full px-2 py-2 text-xs border border-slate-200 rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  লাইভ ক্লাস লিংক (শুধুমাত্র https://) *
                </label>
                <input
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://meet.google.com/... বা https://youtube.com/..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
                {urlPreview && (
                  <p
                    className={`text-[11px] mt-1 font-semibold ${
                      urlPreview.ok ? "text-emerald-700" : "text-red-600"
                    }`}
                  >
                    {urlPreview.ok
                      ? `শনাক্তকৃত প্ল্যাটফর্ম: ${LIVE_PROVIDER_LABELS[urlPreview.provider]}`
                      : urlPreview.error}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {saving ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Delete Confirm */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-red-700">
              লাইভ সেশন মুছে ফেলবেন?
            </h3>
            <p className="text-xs text-slate-600">
              “{deleteTarget.title}” ({deleteTarget.jamaat_name}, {deleteTarget.date}) স্থায়ীভাবে মুছে যাবে।
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {deleting ? "মুছে ফেলা হচ্ছে..." : "হ্যাঁ, মুছুন"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
