"use client";

import { useMemo, useState } from "react";
import {
  Video,
  Plus,
  Edit3,
  Trash2,
  ExternalLink,
  X,
  CheckCircle2,
  AlertCircle,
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
} from "@/app/actions/live-sessions";
import { formatBanglaTime } from "@/lib/routine-helper";

interface TeacherClassOption {
  id: string;
  name: string;
}

export default function TeacherLiveSessionsPanel({
  initialSessions,
  teacherClasses,
  teacherUserId,
  teacherId,
  todayDate,
}: {
  initialSessions: LiveSessionRecord[];
  teacherClasses: TeacherClassOption[];
  teacherUserId: string;
  teacherId: string | null;
  todayDate: string;
}) {
  const [sessions, setSessions] = useState<LiveSessionRecord[]>(
    initialSessions || []
  );
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<LiveSessionRecord | null>(null);
  const [title, setTitle] = useState("");
  const [jamaatId, setJamaatId] = useState(teacherClasses[0]?.id || "");
  const [subject, setSubject] = useState("");
  const [date, setDate] = useState(todayDate);
  const [startTime, setStartTime] = useState("10:00");
  const [endTime, setEndTime] = useState("11:00");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const urlPreview = useMemo(() => {
    if (!url.trim()) return null;
    return validateAndClassifyLiveUrl(url);
  }, [url]);

  function isOwnedByMe(s: LiveSessionRecord): boolean {
    if (s.created_by && s.created_by === teacherUserId) return true;
    if (teacherId && s.teacher_id && s.teacher_id === teacherId) return true;
    return false;
  }

  function openCreate() {
    setEditing(null);
    setTitle("");
    setJamaatId(teacherClasses[0]?.id || "");
    setSubject("");
    setDate(todayDate);
    setStartTime("10:00");
    setEndTime("11:00");
    setUrl("");
    setShowModal(true);
  }

  function openEdit(s: LiveSessionRecord) {
    setEditing(s);
    setTitle(s.title);
    setJamaatId(s.jamaat_id);
    setSubject(s.subject || "");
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
      const chosen = teacherClasses.find((c) => c.id === jamaatId);
      if (editing) {
        const res = await updateLiveSession(editing.id, {
          title,
          jamaat_id: jamaatId,
          jamaat_name: chosen?.name || editing.jamaat_name,
          subject,
          date,
          start_time: startTime,
          end_time: endTime,
          url,
        });
        if (res.error || !res.session) {
          setToast({ type: "error", text: res.error || "আপডেট ব্যর্থ।" });
          return;
        }
        setSessions((prev) =>
          prev.map((s) => (s.id === res.session!.id ? res.session! : s))
        );
        setShowModal(false);
        setToast({ type: "success", text: "লাইভ ক্লাস আপডেট হয়েছে।" });
      } else {
        const res = await createLiveSession({
          title,
          jamaat_id: jamaatId,
          jamaat_name: chosen?.name || "নির্ধারিত জামাত",
          subject,
          date,
          start_time: startTime,
          end_time: endTime,
          url,
        });
        if (res.error || !res.session) {
          setToast({ type: "error", text: res.error || "সংরক্ষণ ব্যর্থ।" });
          return;
        }
        setSessions((prev) => [res.session!, ...prev]);
        setShowModal(false);
        setToast({ type: "success", text: "নতুন লাইভ ক্লাস যুক্ত হয়েছে।" });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(s: LiveSessionRecord) {
    setToast(null);
    const res = await deleteLiveSession(s.id);
    if (res.error) {
      setToast({ type: "error", text: res.error });
      return;
    }
    setSessions((prev) => prev.filter((item) => item.id !== s.id));
    setToast({ type: "success", text: "লাইভ সেশন মুছে ফেলা হয়েছে।" });
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-xs space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center">
            <Video className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-black text-slate-900">
              অনলাইন লাইভ ক্লাস লিংক
            </h2>
            <p className="text-[11px] text-slate-500">
              আপনার জামাতের জন্য YouTube / Zoom / Meet / Jitsi লিংক যোগ করুন
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={teacherClasses.length === 0}
          onClick={openCreate}
          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>+ আজকের জন্য লাইভ ক্লাস</span>
        </button>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-semibold border ${
            toast.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          <span className="flex items-center gap-1.5">
            {toast.type === "success" ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5" />
            )}
            {toast.text}
          </span>
          <button type="button" onClick={() => setToast(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {sessions.length === 0 ? (
        <p className="text-xs text-slate-400 text-center py-4">
          আপনার জামাতের জন্য এখনো কোনো অনলাইন লাইভ ক্লাস লিংক নেই।
        </p>
      ) : (
        <div className="space-y-2">
          {sessions.slice(0, 8).map((s) => {
            const win = getLiveSessionWindow(s);
            const mine = isOwnedByMe(s);
            return (
              <div
                key={s.id}
                className="p-3 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      {LIVE_PROVIDER_LABELS[s.provider]}
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                      {s.jamaat_name}
                    </span>
                    <span className="text-[10px] font-bold text-slate-500">
                      {win === "LIVE" ? "🔴 লাইভ" : win === "UPCOMING" ? "আসন্ন" : "সমাপ্ত"}
                    </span>
                  </div>
                  <p className="text-xs font-bold text-slate-900 truncate">
                    {s.title}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {s.date} • {formatBanglaTime(s.start_time)} – {formatBanglaTime(s.end_time)}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-bold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>খুলুন</span>
                  </a>
                  {mine && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEdit(s)}
                        className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
                        title="সম্পাদনা"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(s)}
                        className="p-1.5 rounded-lg border border-red-200 hover:bg-red-50 text-red-600 cursor-pointer"
                        title="মুছুন"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-3 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {editing ? "লাইভ ক্লাস সম্পাদনা" : "নতুন লাইভ ক্লাস লিংক"}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1 text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                শিরোনাম *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="ক্লাসের শিরোনাম"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  জামাত *
                </label>
                <select
                  required
                  value={jamaatId}
                  onChange={(e) => setJamaatId(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-xl bg-white"
                >
                  {teacherClasses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  বিষয় (ঐচ্ছিক)
                </label>
                <input
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-xl"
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
                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  শুরু *
                </label>
                <input
                  type="time"
                  required
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-xl"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  শেষ *
                </label>
                <input
                  type="time"
                  required
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-200 rounded-xl"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                লিংক (https://) *
              </label>
              <input
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://meet.google.com/..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
              {urlPreview && (
                <p
                  className={`text-[11px] mt-1 font-semibold ${
                    urlPreview.ok ? "text-emerald-700" : "text-red-600"
                  }`}
                >
                  {urlPreview.ok
                    ? `প্ল্যাটফর্ম: ${LIVE_PROVIDER_LABELS[urlPreview.provider]}`
                    : urlPreview.error}
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-3.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {saving ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
