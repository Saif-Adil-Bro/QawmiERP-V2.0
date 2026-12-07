"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Layers,
  Loader2,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { MODULE_REGISTRY } from "@/lib/module-access";
import { updateMadrasaModuleAccessAction } from "@/app/actions/platform";

export default function PlatformModuleAccessPanel({
  madrasaId,
  initialBlockedModules,
}: {
  madrasaId: string;
  initialBlockedModules: string[];
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [blockedSet, setBlockedSet] = useState<Set<string>>(
    () => new Set(initialBlockedModules || [])
  );
  const [savedSnapshot, setSavedSnapshot] = useState<string[]>(
    () => [...(initialBlockedModules || [])]
  );
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const filteredModules = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return MODULE_REGISTRY;
    return MODULE_REGISTRY.filter(
      (m) =>
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.primaryRoute.toLowerCase().includes(q)
    );
  }, [search]);

  const blockedModulesList = useMemo(
    () => MODULE_REGISTRY.filter((m) => blockedSet.has(m.id)),
    [blockedSet]
  );

  const isDirty = useMemo(() => {
    const prev = new Set(savedSnapshot);
    if (prev.size !== blockedSet.size) return true;
    for (const id of blockedSet) {
      if (!prev.has(id)) return true;
    }
    return false;
  }, [blockedSet, savedSnapshot]);

  const toggleModule = (moduleId: string) => {
    setFeedback(null);
    setBlockedSet((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) {
        next.delete(moduleId);
      } else {
        next.add(moduleId);
      }
      return next;
    });
  };

  const handleEnableAll = () => {
    setFeedback(null);
    setBlockedSet(new Set());
  };

  const handleSave = async () => {
    if (isSaving) return;
    setFeedback(null);
    setIsSaving(true);
    const nextBlocked = Array.from(blockedSet);
    try {
      const res = await updateMadrasaModuleAccessAction({
        madrasaId,
        blockedModules: nextBlocked,
      });
      if (!res?.success) {
        setFeedback({
          type: "error",
          text: res?.error || "মডিউল অ্যাক্সেস সংরক্ষণ করা যায়নি।",
        });
        return;
      }
      const persisted = res.blockedModules || [];
      setBlockedSet(new Set(persisted));
      setSavedSnapshot(persisted);
      setFeedback({
        type: "success",
        text:
          persisted.length === 0
            ? "সফলভাবে সংরক্ষিত হয়েছে — এই মাদরাসার সকল মডিউল চালু আছে।"
            : `সফলভাবে সংরক্ষিত হয়েছে — ${persisted.length.toLocaleString("bn-BD")}টি মডিউল বন্ধ করা হয়েছে।`,
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text:
          err?.message ||
          "মডিউল অ্যাক্সেস সংরক্ষণে ত্রুটি হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const renderFeedbackBanner = (position: "top" | "bottom") => {
    if (!feedback) return null;
    return (
      <div
        role={feedback.type === "error" ? "alert" : "status"}
        data-testid={`module-access-feedback-${position}`}
        className={`rounded-2xl px-4 py-3 text-xs font-bold border flex items-center justify-between gap-2 ${
          feedback.type === "success"
            ? "bg-emerald-50 border-emerald-200 text-emerald-900"
            : "bg-rose-50 border-rose-200 text-rose-900"
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          {feedback.type === "success" ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </span>
        <button
          type="button"
          onClick={() => setFeedback(null)}
          aria-label="বার্তা বন্ধ করুন"
          className="p-0.5 rounded-md opacity-70 hover:opacity-100 transition cursor-pointer shrink-0"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">
              মডিউল অ্যাক্সেস
            </h2>
            {blockedModulesList.length > 0 ? (
              <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
                {blockedModulesList.length.toLocaleString("bn-BD")}টি বন্ধ
              </span>
            ) : (
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                সব চালু
              </span>
            )}
          </div>
          <p className="text-xs text-slate-600">
            যেকোনো মডিউল বন্ধ করলে এই মাদরাসার সকল ইউজারের (সুপার অ্যাডমিনসহ) ড্যাশবোর্ড মেনু ও সরাসরি প্রবেশ বন্ধ হয়ে যাবে। মাদরাসা অ্যাডমিন এটি খুলতে পারবেন না।
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {blockedSet.size > 0 && (
            <button
              type="button"
              disabled={isSaving}
              onClick={handleEnableAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              সব চালু করুন
            </button>
          )}
          <button
            type="button"
            data-testid="platform-module-access-save"
            disabled={isSaving || !isDirty}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {isSaving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            {isSaving ? "সংরক্ষণ হচ্ছে..." : "পরিবর্তন সংরক্ষণ করুন"}
          </button>
        </div>
      </div>

      {/* Prominent F102-style feedback banner right next to the Save button */}
      {feedback && (
        <div className="border-b border-slate-100 px-5 py-3">
          {renderFeedbackBanner("top")}
        </div>
      )}

      {/* At-a-glance blocked summary */}
      {blockedModulesList.length > 0 && (
        <div className="border-b border-rose-100 bg-rose-50/70 px-5 py-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="inline-flex items-center gap-1 font-semibold text-rose-800">
              <ShieldAlert className="h-3.5 w-3.5" />
              বর্তমানে বন্ধ মডিউল:
            </span>
            {blockedModulesList.map((m) => (
              <span
                key={m.id}
                className="rounded-md border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-medium text-rose-800"
              >
                {m.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Search filter */}
      <div className="border-b border-slate-100 px-5 py-3">
        <div className="relative max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="মডিউল বা রুট খুঁজুন (যেমন: হিফজ, /accounting)..."
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
          />
        </div>
      </div>

      {/* Module toggles grid */}
      <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-y-0 sm:gap-2.5 sm:p-4 lg:grid-cols-3">
        {filteredModules.map((mod) => {
          const isBlocked = blockedSet.has(mod.id);
          return (
            <div
              key={mod.id}
              className={`flex items-center justify-between gap-3 px-4 py-3 sm:rounded-xl sm:border transition ${
                isBlocked
                  ? "border-rose-200 bg-rose-50/60"
                  : "border-slate-200 bg-slate-50/40 hover:border-slate-300"
              }`}
            >
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-900">
                  {mod.label}
                </p>
                <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                  {mod.primaryRoute}
                  {mod.id === "settings_general" ? "/*" : ""}
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={!isBlocked}
                aria-label={`${mod.label} ${isBlocked ? "বন্ধ" : "চালু"}`}
                disabled={isSaving}
                onClick={() => toggleModule(mod.id)}
                className={`shrink-0 inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-bold transition cursor-pointer border ${
                  isBlocked
                    ? "border-rose-300 bg-rose-600 text-white hover:bg-rose-700"
                    : "border-emerald-300 bg-emerald-600 text-white hover:bg-emerald-700"
                }`}
              >
                {isBlocked ? "বন্ধ" : "চালু"}
              </button>
            </div>
          );
        })}
      </div>

      {feedback && (
        <div className="border-t border-slate-100 px-5 py-3">
          {renderFeedbackBanner("bottom")}
        </div>
      )}

      {!feedback && isDirty && (
        <div className="flex items-center justify-between border-t border-amber-100 bg-amber-50/60 px-5 py-2.5 text-xs text-amber-900">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <ShieldCheck className="h-3.5 w-3.5 text-amber-600" />
            অসংরক্ষিত পরিবর্তন রয়েছে — কার্যকর করতে &ldquo;পরিবর্তন সংরক্ষণ করুন&rdquo; বাটনে ক্লিক করুন।
          </span>
        </div>
      )}
    </section>
  );
}
