"use client";

import { useState } from "react";
import { Eye, EyeOff, KeyRound, Mail, ShieldCheck, AlertCircle } from "lucide-react";
import { platformAdminLoginAction } from "@/app/actions/platform-auth";

export default function PlatformLoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim();
    const cleanPassword = password.trim();
    if (!cleanEmail || !cleanPassword) {
      setError("অ্যাডমিন ইমেইল এবং পাসওয়ার্ড আবশ্যক।");
      return;
    }

    setLoading(true);
    try {
      const res = await platformAdminLoginAction({
        email: cleanEmail,
        password: cleanPassword,
        remember,
      });

      if (!res.success) {
        setError(res.error || "লগইন ব্যর্থ হয়েছে।");
        setLoading(false);
        return;
      }

      window.location.href = res.redirectUrl || "/platform";
    } catch {
      setError("লগইন সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।");
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-xs sm:text-sm font-medium text-rose-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

      <div>
        <label className="mb-1.5 block text-sm font-semibold text-slate-800">
          প্ল্যাটফর্ম অ্যাডমিন ইমেইল
        </label>
        <div className="relative">
          <input
            name="email"
            type="email"
            required
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@gmail.com"
            className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
          />
          <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
        </div>
      </div>

      <div>
        <label className="mb-1.5 block text-sm font-semibold text-slate-800">
          পাসওয়ার্ড
        </label>
        <div className="relative">
          <input
            name="password"
            type={showPassword ? "text" : "password"}
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="আপনার পাসওয়ার্ড দিন"
            className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-700/20"
          />
          <KeyRound className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            className="absolute right-3 top-2.5 p-0.5 text-slate-500 hover:text-slate-800 cursor-pointer"
            aria-label={showPassword ? "পাসওয়ার্ড লুকান" : "পাসওয়ার্ড দেখুন"}
          >
            {showPassword ? (
              <EyeOff className="h-4 w-4" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      <label className="flex items-center gap-2 text-xs sm:text-sm text-slate-700 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={remember}
          onChange={(e) => setRemember(e.target.checked)}
          className="h-4 w-4 rounded border-slate-300 accent-emerald-700"
        />
        <span>আমাকে মনে রাখুন</span>
      </label>

      <button
        type="submit"
        disabled={loading}
        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-800 py-2.5 px-4 text-sm font-semibold text-white transition hover:bg-emerald-900 disabled:opacity-50 cursor-pointer"
      >
        <ShieldCheck className="h-4 w-4" />
        <span>{loading ? "যাচাই হচ্ছে..." : "প্ল্যাটফর্ম প্যানেলে লগইন করুন"}</span>
      </button>
    </form>
  );
}
