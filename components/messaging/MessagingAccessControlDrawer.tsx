"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Loader2,
  RotateCcw,
  Search,
  Shield,
  ShieldBan,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import {
  DEFAULT_MESSAGING_ACCESS_CONTROL,
  type AdminMessagingClassOption,
  type AdminTeacherAccessRow,
  type MessagingAccessControlConfig,
  type TeacherMessagingAccessMode,
} from "@/lib/messaging/control";
import {
  getMessagingAccessControlAction,
  saveMessagingAccessControlAction,
} from "@/app/actions/parent-communication";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface MessagingAccessControlDrawerProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (config: MessagingAccessControlConfig) => void;
}

export default function MessagingAccessControlDrawer({
  open,
  onClose,
  onSaved,
}: MessagingAccessControlDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [config, setConfig] = useState<MessagingAccessControlConfig>(
    DEFAULT_MESSAGING_ACCESS_CONTROL,
  );
  const [teachers, setTeachers] = useState<AdminTeacherAccessRow[]>([]);
  const [classes, setClasses] = useState<AdminMessagingClassOption[]>([]);

  const [teacherSearch, setTeacherSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<"ALL" | "CUSTOM" | "BLOCKED">("ALL");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSuccessMsg(null);

    getMessagingAccessControlAction()
      .then((res) => {
        if (cancelled) return;
        if (!res.success) {
          setError(res.error || "অ্যাক্সেস কন্ট্রোল তথ্য লোড করা যায়নি।");
          return;
        }
        setConfig(res.config);
        setTeachers(res.teachers);
        setClasses(res.classes);
      })
      .catch(() => {
        if (!cancelled) setError("অ্যাক্সেস কন্ট্রোল লোড করতে নেটওয়ার্ক সমস্যা হয়েছে।");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const getTeacherMode = (userId: string): TeacherMessagingAccessMode => {
    return config.teacherRules?.[userId]?.mode || "INHERIT";
  };

  const getTeacherCustomClassIds = (userId: string): string[] => {
    return config.teacherRules?.[userId]?.classIds || [];
  };

  const setTeacherMode = (teacher: AdminTeacherAccessRow, nextMode: TeacherMessagingAccessMode) => {
    setSuccessMsg(null);
    setConfig((prev) => {
      const nextRules = { ...prev.teacherRules };
      if (nextMode === "INHERIT") {
        delete nextRules[teacher.user_id];
      } else if (nextMode === "BLOCKED") {
        nextRules[teacher.user_id] = { mode: "BLOCKED", classIds: [] };
      } else {
        // Pre-populate CUSTOM with the teacher's existing default classes for smoother UX
        const existingCustom = prev.teacherRules?.[teacher.user_id]?.classIds;
        nextRules[teacher.user_id] = {
          mode: "CUSTOM",
          classIds:
            existingCustom && existingCustom.length > 0
              ? existingCustom
              : [...teacher.defaultClassIds],
        };
      }
      return { ...prev, teacherRules: nextRules };
    });
  };

  const toggleTeacherClass = (userId: string, classId: string) => {
    setSuccessMsg(null);
    setConfig((prev) => {
      const cur = prev.teacherRules?.[userId]?.classIds || [];
      const exists = cur.includes(classId);
      const nextIds = exists ? cur.filter((id) => id !== classId) : [...cur, classId];
      return {
        ...prev,
        teacherRules: {
          ...prev.teacherRules,
          [userId]: { mode: "CUSTOM", classIds: nextIds },
        },
      };
    });
  };

  const setAllClassesForTeacher = (userId: string, selectAll: boolean) => {
    setSuccessMsg(null);
    setConfig((prev) => ({
      ...prev,
      teacherRules: {
        ...prev.teacherRules,
        [userId]: {
          mode: "CUSTOM",
          classIds: selectAll ? classes.map((c) => c.id) : [],
        },
      },
    }));
  };

  const filteredTeachers = useMemo(() => {
    const q = teacherSearch.trim().toLowerCase();
    return teachers.filter((t) => {
      const mode = config.teacherRules?.[t.user_id]?.mode || "INHERIT";
      if (modeFilter === "CUSTOM" && mode !== "CUSTOM") return false;
      if (modeFilter === "BLOCKED" && mode !== "BLOCKED") return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.defaultClassNames.some((cn) => cn.toLowerCase().includes(q))
      );
    });
  }, [teachers, teacherSearch, modeFilter, config.teacherRules]);

  const customCount = useMemo(
    () =>
      Object.values(config.teacherRules || {}).filter((r) => r.mode === "CUSTOM").length,
    [config.teacherRules],
  );
  const blockedCount = useMemo(
    () =>
      Object.values(config.teacherRules || {}).filter((r) => r.mode === "BLOCKED").length,
    [config.teacherRules],
  );

  if (!open) return null;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await saveMessagingAccessControlAction(config);
      if (!res.success || !res.config) {
        setError(res.error || "অ্যাক্সেস কন্ট্রোল সংরক্ষণ করা যায়নি।");
        return;
      }
      setConfig(res.config);
      setSuccessMsg("শিক্ষক-জামাত গার্ডিয়ান অ্যাক্সেস কন্ট্রোল সংরক্ষিত হয়েছে।");
      onSaved?.(res.config);
    } catch {
      setError("সংরক্ষণ করার সময় নেটওয়ার্ক সমস্যা হয়েছে।");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-slate-100">
              <Shield className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              মেসেজিং অ্যাক্সেস কন্ট্রোল (অ্যাডমিন)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              কোন শিক্ষক কোন কোন জামাতের অভিভাবকের সাথে বার্তা আদান-প্রদান করতে পারবেন তা নিয়ন্ত্রণ করুন
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="বন্ধ করুন"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}
          {successMsg && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
              {successMsg}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-slate-500">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-600" />
              <span>অ্যাক্সেস কন্ট্রোল তালিকা লোড হচ্ছে...</span>
            </div>
          ) : (
            <>
              {/* Section 1: Global Messaging Policy */}
              <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-emerald-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-800 dark:text-slate-200">
                    ১. মাদরাসা-ব্যাপী মেসেজিং নীতিমালা
                  </h3>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-3">
                  {[
                    {
                      key: "allowGuardianToTeacher" as const,
                      title: "অভিভাবক → শিক্ষক",
                      desc: "অভিভাবকেরা শিক্ষকদের সরাসরি বার্তা পাঠাতে পারবেন",
                    },
                    {
                      key: "allowGuardianToOffice" as const,
                      title: "অভিভাবক → অফিস",
                      desc: "অভিভাবকেরা মাদরাসা অফিসে বার্তা পাঠাতে পারবেন",
                    },
                    {
                      key: "allowTeacherInitiate" as const,
                      title: "শিক্ষক নতুন থ্রেড",
                      desc: "শিক্ষকেরা অভিভাবকের সাথে নতুন কথোপকথন শুরু করতে পারবেন",
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-start justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 hover:border-emerald-300 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          {item.title}
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {item.desc}
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={config[item.key]}
                        onChange={(e) => {
                          setSuccessMsg(null);
                          setConfig((p) => ({ ...p, [item.key]: e.target.checked }));
                        }}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Section 2: Teacher x Jamaat Access Matrix */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-emerald-600" />
                    <h3 className="text-xs font-bold uppercase tracking-wide text-slate-800 dark:text-slate-200">
                      ২. শিক্ষক × জামাত গার্ডিয়ান অ্যাক্সেস ({toBanglaNumber(teachers.length)} জন)
                    </h3>
                  </div>

                  <div className="flex items-center gap-1.5 text-[11px]">
                    {[
                      { id: "ALL" as const, label: `সবাই (${toBanglaNumber(teachers.length)})` },
                      { id: "CUSTOM" as const, label: `কাস্টম (${toBanglaNumber(customCount)})` },
                      { id: "BLOCKED" as const, label: `বন্ধ (${toBanglaNumber(blockedCount)})` },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setModeFilter(tab.id)}
                        className={`rounded-full px-2.5 py-1 font-medium transition ${
                          modeFilter === tab.id
                            ? "bg-emerald-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={teacherSearch}
                    onChange={(e) => setTeacherSearch(e.target.value)}
                    placeholder="শিক্ষকের নাম বা জামাত দিয়ে খুঁজুন..."
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-800 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>

                {filteredTeachers.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    কোনো ইউজার-অ্যাকাউন্টধারী শিক্ষক পাওয়া যায়নি।
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredTeachers.map((teacher) => {
                      const mode = getTeacherMode(teacher.user_id);
                      const customIds = getTeacherCustomClassIds(teacher.user_id);

                      return (
                        <div
                          key={teacher.user_id}
                          className={`rounded-xl border p-3.5 transition ${
                            mode === "BLOCKED"
                              ? "border-rose-200 bg-rose-50/40 dark:border-rose-900/60 dark:bg-rose-950/20"
                              : mode === "CUSTOM"
                                ? "border-emerald-300 bg-emerald-50/30 dark:border-emerald-800/70 dark:bg-emerald-950/20"
                                : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                          }`}
                        >
                          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
                                {teacher.name}
                              </p>
                              <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                                নির্ধারিত জামাত:{" "}
                                {teacher.defaultClassNames.length > 0
                                  ? teacher.defaultClassNames.join(", ")
                                  : "কোনো জামাত নির্ধারিত নেই"}
                              </p>
                            </div>

                            {/* 3-Mode Segmented Control */}
                            <div className="inline-flex shrink-0 rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold dark:border-slate-700 dark:bg-slate-800">
                              {(
                                [
                                  { id: "INHERIT", label: "ডিফল্ট" },
                                  { id: "CUSTOM", label: "নির্দিষ্ট জামাত" },
                                  { id: "BLOCKED", label: "বন্ধ" },
                                ] as const
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() => setTeacherMode(teacher, opt.id)}
                                  className={`rounded-md px-2.5 py-1 transition ${
                                    mode === opt.id
                                      ? opt.id === "BLOCKED"
                                        ? "bg-rose-600 text-white shadow-xs"
                                        : opt.id === "CUSTOM"
                                          ? "bg-emerald-600 text-white shadow-xs"
                                          : "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                                      : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Custom Class Chips */}
                          {mode === "CUSTOM" && (
                            <div className="mt-3 border-t border-slate-200/80 pt-3 dark:border-slate-700/80">
                              <div className="mb-2 flex items-center justify-between text-[11px]">
                                <span className="font-medium text-slate-600 dark:text-slate-300">
                                  অনুমোদিত জামাত নির্বাচন করুন ({toBanglaNumber(customIds.length)} /{" "}
                                  {toBanglaNumber(classes.length)}):
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setAllClassesForTeacher(teacher.user_id, true)}
                                    className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                                  >
                                    সব জামাত
                                  </button>
                                  <span className="text-slate-300">|</span>
                                  <button
                                    type="button"
                                    onClick={() => setAllClassesForTeacher(teacher.user_id, false)}
                                    className="font-semibold text-slate-500 hover:underline dark:text-slate-400"
                                  >
                                    সব মুছুন
                                  </button>
                                </div>
                              </div>

                              {classes.length === 0 ? (
                                <p className="text-xs text-slate-400">কোনো জামাত পাওয়া যায়নি।</p>
                              ) : (
                                <div className="flex flex-wrap gap-1.5">
                                  {classes.map((cls) => {
                                    const checked = customIds.includes(cls.id);
                                    return (
                                      <button
                                        key={cls.id}
                                        type="button"
                                        onClick={() => toggleTeacherClass(teacher.user_id, cls.id)}
                                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                                          checked
                                            ? "border-emerald-600 bg-emerald-600 text-white"
                                            : "border-slate-200 bg-white text-slate-700 hover:border-emerald-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                        }`}
                                      >
                                        {checked && <Check className="h-3 w-3" />}
                                        {cls.name}
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}

                          {mode === "BLOCKED" && (
                            <p className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                              <ShieldBan className="h-3.5 w-3.5 shrink-0" />
                              এই শিক্ষকের অভিভাবক মেসেজিং অ্যাক্সেস বন্ধ রয়েছে (পিকারে দেখানো হবে না)।
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => {
              setSuccessMsg(null);
              setConfig({ ...DEFAULT_MESSAGING_ACCESS_CONTROL, teacherRules: {} });
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            সব ডিফল্ট করুন
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
            >
              বন্ধ করুন
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              অ্যাক্সেস কন্ট্রোল সংরক্ষণ করুন
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
