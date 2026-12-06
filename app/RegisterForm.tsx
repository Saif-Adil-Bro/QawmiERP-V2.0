"use client";

import { useEffect, useRef, useState } from "react";
import {
  getSuggestedMadrasaPrefixAction,
  checkPrefixAvailabilityAction,
} from "./actions/tenant";
import {
  checkPublicWebsiteSlugAction,
  submitSignupApplicationAction,
} from "./actions/platform-applications";
import { generateSuggestedPrefix } from "@/lib/madrasa-prefix";
import {
  normalizeWebsiteSlug,
  suggestWebsiteSlug,
  validateWebsiteSlug,
} from "@/lib/public-website";
import Link from "next/link";
import {
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
  ArrowLeft,
  BookOpen,
  Globe,
  Loader2,
  Clock,
  MessageCircle,
  Send,
  Mail,
} from "lucide-react";

interface RegisterFormProps {
  baseDomain?: string | null;
  isSignupHost?: boolean;
}

type SlugCheckState =
  | { status: "idle" }
  | { status: "checking"; normalized: string }
  | { status: "available"; normalized: string }
  | {
      status: "taken";
      normalized: string;
      message: string;
      suggestions: string[];
    }
  | { status: "invalid"; normalized: string; message: string };

export default function RegisterForm({
  baseDomain = null,
  isSignupHost = false,
}: RegisterFormProps) {
  const [loading, setLoading] = useState(false);
  const [submittedMessage, setSubmittedMessage] = useState("");
  const [error, setError] = useState("");
  const [mobileStep, setMobileStep] = useState<1 | 2>(1);

  const [madrasaName, setMadrasaName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [proposedSlug, setProposedSlug] = useState("");
  const [isManualSlug, setIsManualSlug] = useState(false);
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [address, setAddress] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");

  const [isManualPrefix, setIsManualPrefix] = useState(false);
  const [prefixStatus, setPrefixStatus] = useState<{
    available?: boolean;
    message?: string;
  } | null>(null);
  const prefixCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCheckedPrefixRef = useRef<string>("");

  const [slugState, setSlugState] = useState<SlugCheckState>({ status: "idle" });
  const slugCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const slugReqSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      if (prefixCheckTimerRef.current) clearTimeout(prefixCheckTimerRef.current);
      if (slugCheckTimerRef.current) clearTimeout(slugCheckTimerRef.current);
    };
  }, []);

  const scheduleAvailabilityCheck = (code: string) => {
    if (prefixCheckTimerRef.current) {
      clearTimeout(prefixCheckTimerRef.current);
      prefixCheckTimerRef.current = null;
    }
    if (code.length < 2) {
      lastCheckedPrefixRef.current = "";
      setPrefixStatus(null);
      return;
    }
    if (code === lastCheckedPrefixRef.current) return;

    prefixCheckTimerRef.current = setTimeout(async () => {
      lastCheckedPrefixRef.current = code;
      try {
        const res = await checkPrefixAvailabilityAction(code);
        setPrefixStatus(res);
      } catch {
        setPrefixStatus(null);
      }
    }, 400);
  };

  const runSlugCheckNow = async (rawCandidate: string) => {
    const clean = normalizeWebsiteSlug(rawCandidate);
    if (!clean) {
      setSlugState({ status: "idle" });
      return;
    }
    const localCheck = validateWebsiteSlug(clean);
    if (!localCheck.valid) {
      setSlugState({
        status: "invalid",
        normalized: localCheck.normalized,
        message: localCheck.error || "অবৈধ স্লাগ ফরম্যাট।",
      });
      return;
    }

    const reqId = ++slugReqSeqRef.current;
    setSlugState({ status: "checking", normalized: localCheck.normalized });
    try {
      const res = await checkPublicWebsiteSlugAction(localCheck.normalized);
      if (reqId !== slugReqSeqRef.current) return;
      if (res.available) {
        setSlugState({ status: "available", normalized: res.normalized });
      } else if (res.reason === "taken") {
        setSlugState({
          status: "taken",
          normalized: res.normalized,
          message: res.error || "এই স্লাগটি ইতিমধ্যে ব্যবহৃত হচ্ছে।",
          suggestions: res.suggestions || [],
        });
      } else {
        setSlugState({
          status: "invalid",
          normalized: res.normalized,
          message: res.error || "এই স্লাগটি ব্যবহারযোগ্য নয়।",
        });
      }
    } catch {
      if (reqId !== slugReqSeqRef.current) return;
      setSlugState({ status: "idle" });
    }
  };

  const scheduleSlugCheck = (rawVal: string) => {
    if (slugCheckTimerRef.current) {
      clearTimeout(slugCheckTimerRef.current);
      slugCheckTimerRef.current = null;
    }
    const trimmed = rawVal.trim().toLowerCase();
    if (!trimmed) {
      setSlugState({ status: "idle" });
      return;
    }
    const localCheck = validateWebsiteSlug(trimmed);
    if (!localCheck.valid) {
      setSlugState({
        status: "invalid",
        normalized: localCheck.normalized,
        message: localCheck.error || "অবৈধ স্লাগ ফরম্যাট।",
      });
      return;
    }
    setSlugState({ status: "checking", normalized: localCheck.normalized });
    slugCheckTimerRef.current = setTimeout(() => {
      void runSlugCheckNow(localCheck.normalized);
    }, 500);
  };

  const handleMadrasaNameChange = (val: string) => {
    setMadrasaName(val);
    if (!isManualPrefix) {
      const suggested = generateSuggestedPrefix(val);
      setPrefix(suggested);
      scheduleAvailabilityCheck(suggested);
    }
    if (!isManualSlug) {
      const asciiSlug = normalizeWebsiteSlug(val);
      if (asciiSlug.length >= 2) {
        setProposedSlug(asciiSlug);
        scheduleSlugCheck(asciiSlug);
      }
    }
  };

  const handlePrefixChange = (val: string) => {
    setIsManualPrefix(true);
    const cleaned = val.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
    setPrefix(cleaned);
    scheduleAvailabilityCheck(cleaned);
  };

  const handleSlugChange = (val: string) => {
    setIsManualSlug(true);
    const lower = val.toLowerCase().replace(/\s+/g, "-");
    setProposedSlug(lower);
    scheduleSlugCheck(lower);
  };

  const handleAutoSuggestClick = async () => {
    if (!madrasaName) return;
    const res = await getSuggestedMadrasaPrefixAction(madrasaName);
    if (res?.prefix) {
      setPrefix(res.prefix);
      setIsManualPrefix(false);
      scheduleAvailabilityCheck(res.prefix);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (prefixCheckTimerRef.current) {
      clearTimeout(prefixCheckTimerRef.current);
      prefixCheckTimerRef.current = null;
    }
    if (slugCheckTimerRef.current) {
      clearTimeout(slugCheckTimerRef.current);
      slugCheckTimerRef.current = null;
    }

    setError("");
    const cleanSlug =
      normalizeWebsiteSlug(proposedSlug) || suggestWebsiteSlug(madrasaName);
    const slugValidation = validateWebsiteSlug(cleanSlug);
    if (!slugValidation.valid) {
      setError(slugValidation.error || "সঠিক ওয়েবসাইট স্লাগ নির্বাচন করুন।");
      return;
    }

    setLoading(true);
    setSubmittedMessage("");

    try {
      const result = await submitSignupApplicationAction({
        madrasaName: madrasaName.trim(),
        proposedSlug: slugValidation.normalized,
        prefix: prefix.trim(),
        contactEmail: contactEmail.trim(),
        contactPhone: contactPhone.trim(),
        address: address.trim(),
        adminName: adminName.trim(),
        adminEmail: adminEmail.trim(),
      });

      if (result.error) {
        setError(result.error);
      } else if (result.success) {
        setSubmittedMessage(
          result.message || "আবেদন জমা হয়েছে — অনুমোদনের পর জানানো হবে।"
        );
      }
    } catch {
      setError(
        "আবেদন জমা দিতে সমস্যা হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।"
      );
    } finally {
      setLoading(false);
    }
  };

  const handleNextStep = () => {
    setError("");
    if (!madrasaName.trim()) {
      setError("অনুগ্রহ করে মাদরাসার নাম লিখুন।");
      return;
    }
    if (!prefix.trim() || prefix.trim().length < 2) {
      setError("মাদরাসা প্রিফিক্স কোড কমপক্ষে ২ অক্ষরের হতে হবে।");
      return;
    }
    const slugCheck = validateWebsiteSlug(proposedSlug);
    if (!slugCheck.valid) {
      setError(slugCheck.error || "সঠিক ওয়েবসাইট স্লাগ নির্বাচন করুন।");
      return;
    }
    if (!contactEmail.trim() || !contactEmail.includes("@")) {
      setError("সঠিক মাদরাসা ইমেইল ঠিকানা দিন।");
      return;
    }
    setMobileStep(2);
  };

  if (submittedMessage) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 px-4 py-10">
        <div className="w-full max-w-md rounded-2xl border border-emerald-200 bg-white p-6 sm:p-8 shadow-sm text-center space-y-5">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="h-6 w-6" />
          </div>

          <div className="space-y-2">
            <h1 className="text-xl font-bold text-slate-900">
              আবেদন সফলভাবে গৃহীত হয়েছে
            </h1>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs font-bold text-amber-800">
              <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span>অ্যাডমিন অনুমোদনের জন্য অপেক্ষমাণ</span>
            </div>
          </div>

          <div
            role="status"
            className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3.5 text-left space-y-1.5"
          >
            <p className="text-sm font-bold text-slate-900 leading-relaxed">
              আপনার আবেদন জমা হয়েছে — অ্যাডমিন অনুমোদনের জন্য অপেক্ষমাণ। অনুমোদনের পর আপনার মাদ্রাসার সাবডোমেইন ও লগইন জানিয়ে দেওয়া হবে।
            </p>
            <p className="text-xs font-medium text-emerald-800">
              {submittedMessage}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-left space-y-3">
            <div className="text-center space-y-0.5">
              <h2 className="text-sm font-bold text-slate-900">
                দ্রুত সেবা পেতে যোগাযোগ করুন
              </h2>
              <p className="text-xs text-slate-600">
                দ্রুত অনুমোদন বা ডেমো সেটআপের জন্য নিচের যেকোনো মাধ্যমে যোগাযোগ করতে পারেন:
              </p>
            </div>

            <div className="space-y-2">
              <a
                href="https://wa.me/8801600989555"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 w-full rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2.5 text-xs sm:text-sm font-semibold transition shadow-xs"
              >
                <MessageCircle className="h-4 w-4 shrink-0" />
                <span>WhatsApp-এ মেসেজ করুন — 01600-989555</span>
              </a>

              <a
                href="https://m.me/MuslimsLibrary"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 w-full rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 text-xs sm:text-sm font-semibold transition shadow-xs"
              >
                <Send className="h-4 w-4 shrink-0" />
                <span>Messenger-এ মেসেজ করুন</span>
              </a>

              <a
                href="mailto:MuslimsLibrary@proton.me"
                className="flex items-center justify-center gap-2 w-full rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 px-4 py-2.5 text-xs sm:text-sm font-semibold transition break-all"
              >
                <Mail className="h-4 w-4 shrink-0 text-slate-600" />
                <span>ইমেইল করুন — MuslimsLibrary@proton.me</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col sm:items-center sm:justify-center bg-white sm:bg-slate-50 sm:py-10 sm:px-4">
      {/* Mobile Header */}
      <div className="sm:hidden bg-gradient-to-br from-emerald-950 via-slate-900 to-slate-950 px-5 pt-5 pb-4 text-center shrink-0">
        <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 mb-2">
          <BookOpen className="w-5 h-5" />
        </div>
        <h1 className="text-lg font-extrabold text-white tracking-tight">
          QawmiERP নিবন্ধন আবেদন
        </h1>
        <p className="text-xs text-emerald-200/75 mt-0.5">
          {mobileStep === 1
            ? "ধাপ ১/২: মাদরাসার তথ্য ও সাবডোমেইন"
            : "ধাপ ২/২: যোগাযোগকারী / অ্যাডমিন তথ্য"}
        </p>
        <div className="flex gap-1.5 mt-3 max-w-[160px] mx-auto">
          <div
            className={`h-1 flex-1 rounded-full transition-colors ${
              mobileStep >= 1 ? "bg-emerald-400" : "bg-white/20"
            }`}
          />
          <div
            className={`h-1 flex-1 rounded-full transition-colors ${
              mobileStep === 2 ? "bg-emerald-400" : "bg-white/20"
            }`}
          />
        </div>
      </div>

      <div className="w-full flex-1 flex flex-col justify-between px-5 py-5 sm:flex-none sm:max-w-lg sm:p-8 bg-white sm:rounded-2xl sm:shadow-sm sm:border sm:border-slate-200">
        <div className="hidden sm:block mb-6 text-center">
          <div className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-emerald-700 text-white mb-3">
            <BookOpen className="w-5 h-5" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">
            নতুন মাদরাসা নিবন্ধন আবেদন
          </h1>
          <p className="text-slate-600 mt-1 text-sm">
            তথ্য জমা দিন — প্ল্যাটফর্ম অ্যাডমিন যাচাই ও অনুমোদনের পর আপনার
            মাদরাসার সাবডোমেইন ও অ্যাকাউন্ট চালু করা হবে।
          </p>
        </div>

        <div className="flex-1 flex flex-col justify-center sm:block">
          {error && (
            <div
              role="alert"
              className="mb-4 p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs sm:text-sm flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
              <div>{error}</div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Step 1: Madrasa Info & Subdomain */}
            <div
              className={`space-y-4 ${
                mobileStep === 1 ? "block" : "hidden sm:block"
              }`}
            >
              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">
                  মাদরাসার নাম <span className="text-rose-600">*</span>
                </label>
                <input
                  name="madrasaName"
                  required
                  value={madrasaName}
                  onChange={(e) => handleMadrasaNameChange(e.target.value)}
                  className="w-full p-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none transition"
                  placeholder="উদা: জামিয়া ইসলামিয়া দারুল উলুম"
                />
              </div>

              {/* Proposed Subdomain Slug */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-emerald-700" />
                  কাঙ্ক্ষিত ওয়েবসাইট স্লাগ / সাবডোমেইন{" "}
                  <span className="text-rose-600">*</span>
                </label>
                <div className="flex items-stretch">
                  {!baseDomain && (
                    <span className="inline-flex items-center px-2.5 rounded-l-lg border border-r-0 border-slate-300 bg-slate-100 text-slate-600 font-mono text-xs font-semibold">
                      /s/
                    </span>
                  )}
                  <input
                    name="proposedSlug"
                    type="text"
                    required
                    value={proposedSlug}
                    onChange={(e) => handleSlugChange(e.target.value)}
                    onBlur={() => void runSlugCheckNow(proposedSlug)}
                    className={`flex-1 min-w-0 px-3 py-2 border border-slate-300 bg-white font-mono text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none ${
                      baseDomain ? "rounded-l-lg" : "rounded-r-lg"
                    }`}
                    placeholder="jamia-darul-uloom"
                  />
                  {baseDomain && (
                    <span className="inline-flex items-center px-2.5 rounded-r-lg border border-l-0 border-slate-300 bg-slate-100 text-slate-700 font-mono text-xs font-semibold whitespace-nowrap">
                      .{baseDomain}
                    </span>
                  )}
                </div>

                {slugState.status === "checking" && (
                  <p className="text-xs text-slate-600 flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-500" />
                    <span>স্লাগ যাচাই করা হচ্ছে...</span>
                  </p>
                )}
                {slugState.status === "available" && (
                  <p className="text-xs font-semibold text-emerald-700 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      ব্যবহারযোগ্য:{" "}
                      <span className="font-mono">
                        {baseDomain
                          ? `${slugState.normalized}.${baseDomain}`
                          : `/s/${slugState.normalized}`}
                      </span>
                    </span>
                  </p>
                )}
                {slugState.status === "invalid" && (
                  <p className="text-xs font-semibold text-rose-700 flex items-center gap-1.5">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>{slugState.message}</span>
                  </p>
                )}
                {slugState.status === "taken" && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-rose-700 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{slugState.message}</span>
                    </p>
                    {slugState.suggestions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-600">বিকল্প প্রস্তাব:</span>
                        {slugState.suggestions.map((alt) => (
                          <button
                            key={alt}
                            type="button"
                            onClick={() => {
                              setIsManualSlug(true);
                              setProposedSlug(alt);
                              void runSlugCheckNow(alt);
                            }}
                            className="rounded-md border border-emerald-200 bg-white px-2 py-0.5 font-mono font-semibold text-emerald-800 hover:bg-emerald-50 cursor-pointer"
                          >
                            {alt}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Madrasa Prefix Field */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                    মাদরাসা প্রিফিক্স কোড (Prefix)
                  </label>
                  <button
                    type="button"
                    onClick={handleAutoSuggestClick}
                    className="text-[11px] font-medium text-emerald-700 hover:text-emerald-800 flex items-center gap-1 bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 rounded-md transition cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3 text-emerald-600" />
                    সাজেস্ট করুন
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    name="prefix"
                    type="text"
                    required
                    maxLength={4}
                    value={prefix}
                    onChange={(e) => handlePrefixChange(e.target.value)}
                    className="w-28 p-2 border border-slate-300 rounded-lg text-sm font-mono font-bold uppercase tracking-wider text-center bg-white focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none"
                    placeholder="JMD"
                  />
                  <div className="text-xs text-slate-600">
                    আইডি ফরম্যাট:{" "}
                    <span className="font-mono font-bold text-emerald-800 bg-emerald-100/70 px-1.5 py-0.5 rounded">
                      {prefix || "JMD"}-480001
                    </span>
                  </div>
                </div>

                {prefixStatus && (
                  <p
                    className={`text-[11px] font-medium ${
                      prefixStatus.available ? "text-emerald-700" : "text-amber-700"
                    }`}
                  >
                    {prefixStatus.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1">
                    মাদরাসা ইমেইল <span className="text-rose-600">*</span>
                  </label>
                  <input
                    name="contactEmail"
                    type="email"
                    required
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none transition"
                    placeholder="info@jamia.edu"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1">
                    যোগাযোগের ফোন
                  </label>
                  <input
                    name="contactPhone"
                    type="tel"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none transition"
                    placeholder="01XXXXXXXXX"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">
                  মাদরাসার ঠিকানা
                </label>
                <input
                  name="address"
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full p-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none transition"
                  placeholder="গ্রাম/সড়ক, উপজেলা, জেলা"
                />
              </div>

              <button
                type="button"
                onClick={handleNextStep}
                className="sm:hidden w-full bg-emerald-700 hover:bg-emerald-800 text-white p-3 rounded-xl font-semibold text-sm transition shadow-sm flex items-center justify-center gap-2"
              >
                <span>পরবর্তী ধাপ</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            <div className="hidden sm:block border-t border-slate-200 my-2" />

            {/* Step 2: Contact Person / Initial Admin Info */}
            <div
              className={`space-y-3.5 ${
                mobileStep === 2 ? "block" : "hidden sm:block"
              }`}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1">
                    যোগাযোগকারী / অ্যাডমিনের নাম{" "}
                    <span className="text-rose-600">*</span>
                  </label>
                  <input
                    name="adminName"
                    required
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none transition"
                    placeholder="উদা: মাওলানা আব্দুল্লাহ"
                  />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1">
                    অ্যাডমিন ইমেইল <span className="text-rose-600">*</span>
                  </label>
                  <input
                    name="adminEmail"
                    type="email"
                    required
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 focus:outline-none transition"
                    placeholder="admin@jamia.edu"
                  />
                </div>
              </div>

              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 leading-relaxed">
                আবেদন জমা দেওয়ার পর তাৎক্ষণিক কোনো অ্যাকাউন্ট তৈরি হয় না।
                প্ল্যাটফর্ম অ্যাডমিন আবেদন অনুমোদন করলে আপনার মাদরাসার সাবডোমেইন ও
                লগইন তথ্য জানিয়ে দেওয়া হবে।
              </p>

              <div className="flex sm:hidden gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    setMobileStep(1);
                  }}
                  className="px-4 py-3 rounded-xl border border-slate-300 text-slate-700 font-semibold text-sm flex items-center justify-center gap-1.5 hover:bg-slate-50 transition"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>পূর্ববর্তী</span>
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 bg-emerald-700 text-white p-3 rounded-xl hover:bg-emerald-800 disabled:opacity-50 font-semibold text-sm transition shadow-sm"
                >
                  {loading ? "আবেদন জমা হচ্ছে..." : "আবেদন জমা দিন"}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="hidden sm:block w-full bg-emerald-700 text-white p-3 rounded-xl hover:bg-emerald-800 disabled:opacity-50 font-semibold text-sm transition shadow-sm cursor-pointer"
            >
              {loading ? "আবেদন জমা হচ্ছে..." : "নিবন্ধন আবেদন জমা দিন"}
            </button>
          </form>
        </div>

        <div className="pt-4 mt-4 border-t border-slate-100 text-center text-xs text-slate-600 shrink-0">
          {isSignupHost ? (
            <p>
              ইতিমধ্যেই অনুমোদিত মাদরাসা? আপনার মাদরাসার নিজস্ব সাবডোমেইনে গিয়ে
              লগইন করুন।
            </p>
          ) : (
            <p>
              পূর্বেই অ্যাকাউন্ট আছে?{" "}
              <Link
                href="/login"
                className="text-emerald-700 font-bold hover:underline"
              >
                লগইন করুন
              </Link>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
