"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  Globe,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Save,
  ExternalLink,
  Palette,
} from "lucide-react";
import {
  normalizeWebsiteSlug,
  WEBSITE_THEME_KEYS,
  WEBSITE_THEME_PRESETS,
  type PublicWebsiteConfig,
  type WebsiteThemeKey,
} from "@/lib/public-website";
import {
  checkWebsiteSlugAvailabilityAction,
  saveWebsiteSettingsAction,
} from "@/app/actions/public-website";

interface WebsiteSettingsPanelProps {
  madrasaName: string;
  initialConfig: PublicWebsiteConfig;
}

export default function WebsiteSettingsPanel({
  madrasaName,
  initialConfig,
}: WebsiteSettingsPanelProps) {
  const [enabled, setEnabled] = useState(initialConfig.enabled);
  const [slug, setSlug] = useState(initialConfig.slug);
  const [logoUrl, setLogoUrl] = useState(initialConfig.logo_url);
  const [bannerUrl, setBannerUrl] = useState(initialConfig.banner_url);
  const [aboutText, setAboutText] = useState(initialConfig.about_text);
  const [tagline, setTagline] = useState(initialConfig.tagline);
  const [contactPhone, setContactPhone] = useState(initialConfig.contact_phone);
  const [contactEmail, setContactEmail] = useState(initialConfig.contact_email);
  const [address, setAddress] = useState(initialConfig.address);
  const [themeColor, setThemeColor] = useState<WebsiteThemeKey>(initialConfig.theme_color);
  const [showDepartments, setShowDepartments] = useState(initialConfig.show_departments);
  const [showNotices, setShowNotices] = useState(initialConfig.show_notices);
  const [showTeachers, setShowTeachers] = useState(initialConfig.show_teachers);

  const [checkingSlug, setCheckingSlug] = useState(false);
  const [slugStatus, setSlugStatus] = useState<{
    checked: boolean;
    available: boolean;
    message: string;
  } | null>(null);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const handleCheckSlug = async (candidate: string) => {
    const clean = normalizeWebsiteSlug(candidate);
    setSlug(clean);
    if (!clean) {
      setSlugStatus({ checked: true, available: false, message: "স্লাগ খালি রাখা যাবে না।" });
      return;
    }
    setCheckingSlug(true);
    try {
      const res = await checkWebsiteSlugAvailabilityAction(clean);
      setSlugStatus({
        checked: true,
        available: res.available,
        message: res.available
          ? `/s/${res.normalized} ঠিকানাটি ব্যবহারযোগ্য।`
          : res.error || "এই স্লাগটি ব্যবহারযোগ্য নয়।",
      });
    } finally {
      setCheckingSlug(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    try {
      const cleanSlug = normalizeWebsiteSlug(slug);
      setSlug(cleanSlug);

      const res = await saveWebsiteSettingsAction({
        enabled,
        slug: cleanSlug,
        logo_url: logoUrl,
        banner_url: bannerUrl,
        about_text: aboutText,
        tagline,
        contact_phone: contactPhone,
        contact_email: contactEmail,
        address,
        theme_color: themeColor,
        show_departments: showDepartments,
        show_notices: showNotices,
        show_teachers: showTeachers,
      });

      if (!res.success || !res.config) {
        setFeedback({ type: "error", text: res.error || "সেটিংস সংরক্ষণ করা যায়নি।" });
        return;
      }

      setSlug(res.config.slug);
      setSlugStatus({
        checked: true,
        available: true,
        message: `/s/${res.config.slug} সংরক্ষিত হয়েছে।`,
      });
      setFeedback({
        type: "success",
        text: res.config.enabled
          ? `পাবলিক ওয়েবসাইট চালু ও সংরক্ষিত হয়েছে: /s/${res.config.slug}`
          : "ওয়েবসাইট সেটিংস সংরক্ষিত হয়েছে (বর্তমানে বন্ধ আছে)।",
      });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "সংরক্ষণে ত্রুটি হয়েছে।" });
    } finally {
      setSaving(false);
    }
  };

  const livePath = slug ? `/s/${normalizeWebsiteSlug(slug)}` : "";

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="p-2.5 rounded-xl bg-emerald-600 text-white">
              <Globe className="w-5 h-5" />
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
              মাদরাসার পাবলিক ওয়েবসাইট
            </h1>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                enabled
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : "bg-slate-100 text-slate-600 border-slate-200"
              }`}
            >
              {enabled ? "চালু (Live)" : "বন্ধ (OFF)"}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-600">
            <strong>{madrasaName}</strong>-এর জন্য স্বতন্ত্র পাবলিক ওয়েবসাইট। শিক্ষার্থী তালিকা, ফি/বকেয়া বা ব্যক্তিগত নম্বর কখনোই ওয়েবসাইটে প্রকাশিত হয় না।
          </p>
        </div>

        {enabled && livePath && (
          <Link
            href={livePath}
            target="_blank"
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shrink-0 transition"
          >
            <span>লাইভ ওয়েবসাইট দেখুন</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </Link>
        )}
      </div>

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`rounded-2xl px-4 py-3 text-xs font-bold border ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <form
        onSubmit={handleSave}
        className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs space-y-6 text-xs"
      >
        {/* Website On/Off & Slug */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="md:col-span-4 space-y-1.5">
            <span className="font-bold text-slate-700 block">ওয়েবসাইট স্ট্যাটাস</span>
            <label className="inline-flex items-center gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-emerald-600"
              />
              <span className={`font-extrabold ${enabled ? "text-emerald-700" : "text-slate-600"}`}>
                {enabled ? "পাবলিক ওয়েবসাইট চালু (ON)" : "পাবলিক ওয়েবসাইট বন্ধ (OFF)"}
              </span>
            </label>
            <p className="text-[11px] text-slate-500">
              বন্ধ থাকলে /s/{slug || "..."} ঠিকানায় নিরপেক্ষ ৪০৪ দেখাবে।
            </p>
          </div>

          <div className="md:col-span-8 space-y-1.5">
            <label className="font-bold text-slate-700 block">
              ওয়েবসাইট স্লাগ (ঠিকানা: /s/আপনার-স্লাগ) *
            </label>
            <div className="flex items-center gap-2">
              <span className="px-3 py-2 rounded-xl bg-slate-200/80 text-slate-700 font-mono font-bold">
                /s/
              </span>
              <input
                type="text"
                required
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value.toLowerCase());
                  setSlugStatus(null);
                }}
                onBlur={() => void handleCheckSlug(slug)}
                placeholder="যেমন: muse-test"
                className="flex-1 px-3 py-2 rounded-xl border border-slate-300 bg-white font-mono"
              />
              <button
                type="button"
                onClick={() => void handleCheckSlug(slug)}
                disabled={checkingSlug}
                className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
              >
                {checkingSlug ? "যাচাই..." : "যাচাই করুন"}
              </button>
            </div>
            {slugStatus && (
              <p
                className={`text-[11px] font-bold flex items-center gap-1 ${
                  slugStatus.available ? "text-emerald-700" : "text-rose-700"
                }`}
              >
                {slugStatus.available ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5" />
                )}
                <span>{slugStatus.message}</span>
              </p>
            )}
            <p className="text-[11px] text-slate-500">
              স্লাগ পরিবর্তন করলে শিক্ষার্থী আইডি প্রিফিক্স বা অন্যান্য ডাটায় কোনো প্রভাব পড়ে না।
            </p>
          </div>
        </div>

        {/* Theme Colour Preset */}
        <div className="space-y-2">
          <label className="font-bold text-slate-700 flex items-center gap-1.5">
            <Palette className="w-4 h-4 text-emerald-600" />
            <span>থিমের রঙ নির্বাচন করুন (নির্ধারিত প্যালেট)</span>
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
            {WEBSITE_THEME_KEYS.map((key) => {
              const preset = WEBSITE_THEME_PRESETS[key];
              const active = themeColor === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setThemeColor(key)}
                  className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-left transition cursor-pointer ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white font-bold"
                      : "border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold"
                  }`}
                >
                  <span className={`w-4 h-4 rounded-full shrink-0 ${preset.swatchClass}`} />
                  <span className="truncate text-[11px]">{preset.labelBn.split(" ")[0]}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Content Fields */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="font-bold text-slate-700 block">ট্যাগলাইন / মূলমন্ত্র (ঐচ্ছিক)</label>
            <input
              type="text"
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              placeholder="যেমন: দ্বীনি শিক্ষার আলোকবর্তিকা"
              className="w-full px-3 py-2 rounded-xl border border-slate-300"
            />
          </div>

          <div className="space-y-1">
            <label className="font-bold text-slate-700 block">লোগো ইমেজ URL</label>
            <input
              type="url"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="font-bold text-slate-700 block">
              হিরো ব্যানার ইমেজ URL (ঐচ্ছিক — না দিলে থিমের রঙ ব্যবহৃত হবে)
            </label>
            <input
              type="url"
              value={bannerUrl}
              onChange={(e) => setBannerUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="font-bold text-slate-700 block">পরিচিতি (About)</label>
            <textarea
              rows={4}
              value={aboutText}
              onChange={(e) => setAboutText(e.target.value)}
              placeholder="মাদরাসার ইতিহাস, লক্ষ্য ও শিক্ষাব্যবস্থা সম্পর্কে সংক্ষেপে লিখুন..."
              className="w-full px-3 py-2 rounded-xl border border-slate-300"
            />
          </div>

          <div className="space-y-1">
            <label className="font-bold text-slate-700 block">পাবলিক যোগাযোগের ফোন</label>
            <input
              type="text"
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="01XXXXXXXXX"
              className="w-full px-3 py-2 rounded-xl border border-slate-300"
            />
          </div>

          <div className="space-y-1">
            <label className="font-bold text-slate-700 block">পাবলিক ইমেইল (ঐচ্ছিক)</label>
            <input
              type="email"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              placeholder="info@madrasa.org"
              className="w-full px-3 py-2 rounded-xl border border-slate-300"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="font-bold text-slate-700 block">ঠিকানা (ওয়েবসাইটে প্রদর্শনের জন্য)</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="মাদরাসার পূর্ণ ঠিকানা"
              className="w-full px-3 py-2 rounded-xl border border-slate-300"
            />
          </div>
        </div>

        {/* Section Toggles */}
        <div className="space-y-2.5 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="font-bold text-slate-800">সেকশন প্রদর্শন নিয়ন্ত্রণ</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={showDepartments}
                onChange={(e) => setShowDepartments(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">বিভাগসমূহ / জামাত</strong>
                <span className="text-[11px] text-slate-500">শুধু নাম ও বিবরণ (ছাত্র সংখ্যা নয়)</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={showNotices}
                onChange={(e) => setShowNotices(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">নোটিশ বোর্ড</strong>
                <span className="text-[11px] text-slate-500">ডিফল্ট বন্ধ — শিরোনাম, তারিখ ও বিবরণ</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={showTeachers}
                onChange={(e) => setShowTeachers(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">শিক্ষকবৃন্দ</strong>
                <span className="text-[11px] text-slate-500">ডিফল্ট বন্ধ — শুধু নাম ও পদবি (ফোন নয়)</span>
              </span>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <Link
            href="/dashboard/settings"
            className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold hover:bg-slate-50"
          >
            সেটিংসে ফিরুন
          </Link>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 cursor-pointer"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>ওয়েবসাইট সেটিংস সংরক্ষণ করুন</span>
          </button>
        </div>
      </form>
    </div>
  );
}
