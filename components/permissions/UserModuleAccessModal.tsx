"use client";

import { useMemo, useState, useTransition } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Layers,
  Lock,
  Save,
  Search,
  X,
} from "lucide-react";
import {
  MODULE_PLAN_BLOCKED_BADGE_BN,
  MODULE_PLATFORM_BLOCKED_BADGE_BN,
  MODULE_REGISTRY,
} from "@/lib/module-access";
import { updateUserBlockedModulesAction, type MadrasaUser } from "@/app/actions/users";
import { toBanglaNumber } from "@/lib/numberToBangla";

interface Props {
  user: MadrasaUser;
  platformBlockedModules: string[];
  planBlockedModules?: string[];
  initialUserBlockedModules: string[];
  onClose: () => void;
  onSaved: (userId: string, nextUserBlocked: string[]) => void;
}

export default function UserModuleAccessModal({
  user,
  platformBlockedModules,
  planBlockedModules = [],
  initialUserBlockedModules,
  onClose,
  onSaved,
}: Props) {
  const platformBlockedSet = useMemo(
    () => new Set(platformBlockedModules || []),
    [platformBlockedModules]
  );
  const planBlockedSet = useMemo(
    () => new Set(planBlockedModules || []),
    [planBlockedModules]
  );
  const [userBlockedSet, setUserBlockedSet] = useState<Set<string>>(
    () =>
      new Set(
        (initialUserBlockedModules || []).filter(
          (id) => !platformBlockedSet.has(id) && !planBlockedSet.has(id)
        )
      )
  );
  const [search, setSearch] = useState("");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const isPortalRole = user.role === "parent" || user.role === "student";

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

  const effectiveBlockedCount = useMemo(() => {
    const union = new Set<string>([...platformBlockedSet, ...planBlockedSet, ...userBlockedSet]);
    return union.size;
  }, [platformBlockedSet, planBlockedSet, userBlockedSet]);

  const toggleUserBlock = (moduleId: string) => {
    if (platformBlockedSet.has(moduleId) || planBlockedSet.has(moduleId)) return;
    setError(null);
    setSuccessMsg(null);
    setUserBlockedSet((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) {
        next.delete(moduleId);
      } else {
        next.add(moduleId);
      }
      return next;
    });
  };

  const handleSave = () => {
    setError(null);
    setSuccessMsg(null);
    const nextList = Array.from(userBlockedSet);
    startTransition(async () => {
      const res = await updateUserBlockedModulesAction(user.id, nextList);
      if (res.error) {
        setError(res.error);
        return;
      }
      const savedList = res.userBlocked || [];
      setUserBlockedSet(new Set(savedList));
      setSuccessMsg("ইউজারের মডিউল অ্যাক্সেস সফলভাবে সংরক্ষণ করা হয়েছে।");
      onSaved(user.id, savedList);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs sm:p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between bg-slate-900 px-5 py-4 text-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600/20 text-emerald-400">
              <Layers className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h3 className="truncate text-base font-bold">
                মডিউল অ্যাক্সেস — {user.full_name}
              </h3>
              <p className="truncate text-xs text-slate-300">
                {user.email} · টিক দেওয়া মডিউলগুলো এই ইউজারের জন্য বন্ধ থাকবে
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white cursor-pointer"
            aria-label="বন্ধ করুন"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Summary + Search */}
        <div className="space-y-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 font-semibold text-rose-800">
                মোট বন্ধ: {toBanglaNumber(effectiveBlockedCount)}টি
              </span>
              {platformBlockedSet.size > 0 && (
                <span className="rounded-full border border-slate-300 bg-slate-200/80 px-2.5 py-0.5 font-semibold text-slate-700">
                  প্ল্যাটফর্ম বন্ধ: {toBanglaNumber(platformBlockedSet.size)}টি
                </span>
              )}
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-semibold text-amber-800">
                ইউজার-ভিত্তিক বন্ধ: {toBanglaNumber(userBlockedSet.size)}টি
              </span>
            </div>

            {userBlockedSet.size > 0 && (
              <button
                type="button"
                disabled={isPending}
                onClick={() => {
                  setError(null);
                  setSuccessMsg(null);
                  setUserBlockedSet(new Set());
                }}
                className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
              >
                ইউজার-ব্লক রিসেট করুন
              </button>
            )}
          </div>

          {isPortalRole && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              বিঃদ্রঃ মডিউল ব্লকিং কেবল অ্যাডমিন ড্যাশবোর্ডে (<code>/dashboard/*</code>) প্রযোজ্য; অভিভাবক বা শিক্ষার্থী পোর্টালে নয়।
            </p>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="মডিউল খুঁজুন (যেমন: ড্যাশবোর্ড, হিফজ, হিসাব, সেটিংস)..."
              className="w-full rounded-xl border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Module Checkbox List */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {filteredModules.map((mod) => {
              const isPlatformBlocked = platformBlockedSet.has(mod.id);
              const isPlanBlocked = !isPlatformBlocked && planBlockedSet.has(mod.id);
              const isLockedByHigherTier = isPlatformBlocked || isPlanBlocked;
              const isUserBlocked = userBlockedSet.has(mod.id);
              const checked = isLockedByHigherTier || isUserBlocked;

              return (
                <label
                  key={mod.id}
                  className={`flex items-start gap-3 rounded-xl border p-3 transition ${
                    isLockedByHigherTier
                      ? "cursor-not-allowed border-slate-200 bg-slate-100/90 opacity-85"
                      : checked
                        ? "cursor-pointer border-rose-200 bg-rose-50/70"
                        : "cursor-pointer border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={isLockedByHigherTier || isPending}
                    onChange={() => toggleUserBlock(mod.id)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 disabled:cursor-not-allowed"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-bold text-slate-900">
                        {mod.label}
                      </span>
                      {isPlatformBlocked ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-white">
                          <Lock className="h-2.5 w-2.5" />
                          {MODULE_PLATFORM_BLOCKED_BADGE_BN}
                        </span>
                      ) : isPlanBlocked ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                          <Lock className="h-2.5 w-2.5" />
                          {MODULE_PLAN_BLOCKED_BADGE_BN}
                        </span>
                      ) : isUserBlocked ? (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                          বন্ধ
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                          চালু
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                      {mod.primaryRoute}
                      {mod.id === "settings_general" ? "/*" : ""}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="space-y-2.5 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {successMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              বন্ধ করুন
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {isPending ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
