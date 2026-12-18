"use client";

import { useState, useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { Eye, EyeOff, KeyRound, User, Sparkles, Check } from "lucide-react";
import Link from "next/link";
import { apiUrl } from "@/lib/api-url";
import {
  getOfflineAuthSession,
  resolvePortalTypeFromRole,
  saveOfflineAuthSession,
} from "@/lib/offline-auth";
import { initialFullSync } from "@/lib/portal-sync";
import { checkIsOnline } from "@/lib/syncManager";

export default function LoginForm({ signupUrl = "/signup" }: { signupUrl?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [syncProgress, setSyncProgress] = useState<number>(0);
  const [syncLabel, setSyncLabel] = useState<string>("");

  // The server already checked the registered session. A local provider token
  // alone must not bounce a revoked user back to a protected page.
  useEffect(() => {
    (async () => {
      // Offline bypass: if offline and valid portal session is saved in @capacitor/preferences, load portal immediately
      try {
        const online = await checkIsOnline();
        if (!online) {
          const saved = await getOfflineAuthSession();
          if (saved && saved.redirectUrl) {
            window.location.href = saved.redirectUrl;
            return;
          }
        }
      } catch {}
    })();

    try {
      const savedRemember = localStorage.getItem("qawmi_remember_login");
      if (savedRemember !== null) {
        const isRemember = savedRemember === "true";
        setRememberMe(isRemember);
        if (isRemember) {
          const savedId = localStorage.getItem("qawmi_saved_identifier");
          if (savedId) {
            setIdentifier(savedId);
          }
        }
      } else {
        setRememberMe(true);
      }
    } catch {}
  }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const cleanIdentifier = identifier.trim();
    const cleanPassword = password.trim();

    if (!cleanIdentifier || !cleanPassword) {
      setError("শিক্ষার্থী আইডি / ইমেইল এবং পাসওয়ার্ড আবশ্যক");
      setLoading(false);
      return;
    }

    try {
      // 1. Server authentication & student ID resolver
      const res = await fetch(apiUrl("/api/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: cleanIdentifier,
          password: cleanPassword,
          remember: rememberMe,
        }),
      });

      const loginData = await res.json();

      if (!res.ok || loginData.error) {
        setError(loginData.error || "লগইন ব্যর্থ হয়েছে। তথ্য যাচাই করে আবার চেষ্টা করুন।");
        setLoading(false);
        return;
      }

      // Persist / clear remember credentials in browser storage
      try {
        if (rememberMe) {
          localStorage.setItem("qawmi_remember_login", "true");
          localStorage.setItem("qawmi_saved_identifier", cleanIdentifier);
        } else {
          localStorage.setItem("qawmi_remember_login", "false");
          localStorage.removeItem("qawmi_saved_identifier");
        }
      } catch {}

      // 2. Sync client Supabase session for seamless client-side auth cookies
      if (loginData.session) {
        try {
          const supabase = createClient();
          await supabase.auth.setSession({
            access_token: loginData.session.access_token,
            refresh_token: loginData.session.refresh_token,
          });
        } catch (sessionErr) {
          console.warn("Client session sync warning:", sessionErr);
        }
      }

      // 2.5 Persist auth session in @capacitor/preferences for offline app launch & trigger initialFullSync
      const targetUrl = loginData.redirectUrl || "/dashboard";
      const userRole = loginData.role || "";
      const madrasaId =
        loginData.madrasaId || "";
      const userId = loginData.user?.id || loginData.session?.user?.id || "";

      if (loginData.session?.access_token && userId) {
        await saveOfflineAuthSession({
          accessToken: loginData.session.access_token,
          refreshToken: loginData.session.refresh_token,
          role: userRole,
          roles: Array.isArray(loginData.roles) ? loginData.roles : [userRole].filter(Boolean),
          madrasaId: String(madrasaId),
          userId: String(userId),
          fullName: loginData.user?.full_name || "",
          email: loginData.user?.email || cleanIdentifier,
          redirectUrl: targetUrl,
          savedAt: Date.now(),
        });
      }

      // Clear any previous user's cached header profile/permissions before loading the new session
      try {
        localStorage.removeItem("qawmi_perm_summary");
        localStorage.removeItem("qawmi_perm_profile");
      } catch {}

      // 3. Navigate directly to designated destination without blocking on full portal snapshot sync
      window.location.href = targetUrl;
    } catch (err: any) {
      console.error("Login submission error:", err);
      setError(err?.message || "লগইন করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।");
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 sm:space-y-4 text-slate-900 dark:text-slate-100">
      {syncProgress > 0 && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 space-y-1.5">
          <div className="flex items-center justify-between text-xs font-bold text-emerald-800 dark:text-emerald-200">
            <span>{syncLabel || "অফলাইন ডেটা সিঙ্ক হচ্ছে..."}</span>
            <span>{syncProgress}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-emerald-200/70 dark:bg-emerald-900 overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${syncProgress}%` }}
            />
          </div>
        </div>
      )}
      {error && (
        <div className="p-2.5 sm:p-3.5 text-xs sm:text-sm font-medium text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/60 rounded-xl border border-rose-300 dark:border-rose-800 leading-relaxed animate-in fade-in duration-200">
          {error}
        </div>
      )}

      {/* Guardian Quick Helper Notice (Desktop only for compact mobile fit) */}
      <div className="hidden sm:flex notice-banner p-3.5 rounded-xl border text-xs leading-relaxed items-start gap-2.5">
        <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700 dark:text-emerald-400" />
        <div className="text-emerald-950 dark:text-emerald-100">
          <span className="font-bold text-emerald-950 dark:text-white">শিক্ষার্থী ও অভিভাবক লগইন:</span> প্রাতিষ্ঠানিক পরিচিতি আইডি (Student ID) এবং মাদরাসা থেকে নির্ধারিত পাসওয়ার্ড ব্যবহার করে লগইন সম্পন্ন করুন।
        </div>
      </div>

      <div>
        <label className="block text-sm font-bold text-slate-800 dark:text-slate-200 mb-1.5">
          শিক্ষার্থী আইডি অথবা ইমেইল
        </label>
        <div className="relative">
          <input
            name="identifier"
            type="text"
            required
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            autoComplete="username"
            className="w-full pl-9 pr-3 py-2.5 bg-slate-50 dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm font-medium transition-all"
            placeholder="শিক্ষার্থী আইডি অথবা ইমেইল ঠিকানা"
          />
          <User className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-3 pointer-events-none" />
        </div>
      </div>

      <div>
        <label className="block text-sm font-bold text-slate-800 dark:text-slate-200 mb-1.5">
          পাসওয়ার্ড
        </label>
        <div className="relative">
          <input
            name="password"
            type={showPassword ? "text" : "password"}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            className="w-full pl-9 pr-10 py-2.5 bg-slate-50 dark:bg-slate-800/90 border border-slate-300 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 text-sm font-medium transition-all"
            placeholder="আপনার গোপন পাসওয়ার্ড দিন"
          />
          <KeyRound className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-3 pointer-events-none" />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-3 top-2.5 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 focus:outline-none p-0.5 cursor-pointer"
            tabIndex={-1}
            title={showPassword ? "পাসওয়ার্ড লুকান" : "পাসওয়ার্ড দেখুন"}
          >
            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Remember Session Option */}
      <div className="flex items-center justify-between text-xs sm:text-sm py-0.5">
        <label className="flex items-center gap-2 cursor-pointer select-none text-slate-700 dark:text-slate-300 group">
          <input
            type="checkbox"
            name="remember"
            checked={rememberMe}
            onChange={(e) => setRememberMe(e.target.checked)}
            className="w-4 h-4 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500 accent-emerald-600 cursor-pointer transition"
          />
          <span className="font-semibold text-xs sm:text-sm group-hover:text-emerald-700 dark:group-hover:text-emerald-400 transition-colors">
            আমাকে মনে রাখুন (সেশন সংরক্ষণ করুন)
          </span>
        </label>
        <span className="text-[11px] text-slate-400 dark:text-slate-500 font-medium">
          {rememberMe ? "দীর্ঘমেয়াদী সেশন" : "এককালীন"}
        </span>
      </div>

      <button
        type="submit"
        disabled={loading}
        className="w-full bg-emerald-600 hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white font-bold py-2.5 rounded-xl transition duration-200 disabled:opacity-50 text-sm cursor-pointer shadow-md active:scale-[0.99] flex items-center justify-center gap-2"
      >
        {loading ? (
          <>
            <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
            <span>যাচাই হচ্ছে...</span>
          </>
        ) : (
          "লগইন করুন"
        )}
      </button>

      {/* Link to Registration / Application */}
      <div className="text-center pt-1 text-xs text-slate-500 dark:text-slate-400">
        নতুন মাদ্রাসার অ্যাকাউন্ট প্রয়োজন?{" "}
        {signupUrl.startsWith("http://") || signupUrl.startsWith("https://") ? (
          <a
            href={signupUrl}
            className="font-bold text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 underline decoration-emerald-500/30 hover:decoration-emerald-500 transition-colors"
          >
            মাদ্রাসা নিবন্ধন আবেদন করুন
          </a>
        ) : (
          <Link
            href={signupUrl}
            className="font-bold text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 underline decoration-emerald-500/30 hover:decoration-emerald-500 transition-colors"
          >
            মাদ্রাসা নিবন্ধন আবেদন করুন
          </Link>
        )}
      </div>
    </form>
  );
}

