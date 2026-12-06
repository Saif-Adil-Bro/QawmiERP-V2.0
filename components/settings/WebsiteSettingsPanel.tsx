"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Globe,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Save,
  ExternalLink,
  Palette,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  FileText,
  Image as ImageIcon,
  Edit3,
  Loader2,
} from "lucide-react";
import {
  FEATURED_WEBSITE_THEME_KEYS,
  deriveCustomPageSlug,
  normalizeWebsiteSlug,
  validateGalleryImageUrl,
  validateWebsiteSlug,
  WEBSITE_THEME_PRESETS,
  type PublicWebsiteConfig,
  type PublicWebsiteGalleryItem,
  type PublicWebsitePageItem,
  type WebsiteThemeKey,
} from "@/lib/public-website";
import {
  checkWebsiteSlugAvailabilityAction,
  saveWebsiteSettingsAction,
} from "@/app/actions/public-website";

interface WebsiteSettingsPanelProps {
  madrasaName: string;
  initialConfig: PublicWebsiteConfig;
  baseDomain?: string | null;
}

type SlugLiveStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "available"; normalized: string; message: string }
  | {
      state: "taken";
      normalized: string;
      message: string;
      suggestions: string[];
    }
  | { state: "invalid"; message: string };

export default function WebsiteSettingsPanel({
  madrasaName,
  initialConfig,
  baseDomain = null,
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
  const [themeColor, setThemeColor] = useState<WebsiteThemeKey>(
    initialConfig.theme ?? initialConfig.theme_color ?? "emerald"
  );
  const [showDepartments, setShowDepartments] = useState(initialConfig.show_departments);
  const [showNotices, setShowNotices] = useState(initialConfig.show_notices);
  const [showTeachers, setShowTeachers] = useState(initialConfig.show_teachers);
  const [showStats, setShowStats] = useState(Boolean(initialConfig.show_stats));
  const [showStudentCount, setShowStudentCount] = useState(
    Boolean(initialConfig.show_student_count)
  );
  const [showStudentList, setShowStudentList] = useState(
    Boolean(initialConfig.show_student_list)
  );
  const [establishedYear, setEstablishedYear] = useState(
    initialConfig.established_year || ""
  );

  // Custom pages state
  const [pages, setPages] = useState<PublicWebsitePageItem[]>(
    initialConfig.pages || []
  );
  const [editingPageIdx, setEditingPageIdx] = useState<number | null>(null);
  const [pageTitle, setPageTitle] = useState("");
  const [pageSlug, setPageSlug] = useState("");
  const [pageSlugManual, setPageSlugManual] = useState(false);
  const [pageBody, setPageBody] = useState("");
  const [pagePublished, setPagePublished] = useState(true);
  const [pageFormOpen, setPageFormOpen] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  // Gallery state (URL-only with strict https:// check)
  const [gallery, setGallery] = useState<PublicWebsiteGalleryItem[]>(
    initialConfig.gallery || []
  );
  const [newImgUrl, setNewImgUrl] = useState("");
  const [newImgCaption, setNewImgCaption] = useState("");
  const [galleryError, setGalleryError] = useState<string | null>(null);

  const [checkingSlug, setCheckingSlug] = useState(false);
  const [slugStatus, setSlugStatus] = useState<SlugLiveStatus>({ state: "idle" });
  const slugRequestSeqRef = useRef(0);
  const slugMountedRef = useRef(false);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );

  const openNewPageForm = () => {
    setEditingPageIdx(null);
    setPageTitle("");
    setPageSlug("");
    setPageSlugManual(false);
    setPageBody("");
    setPagePublished(true);
    setPageError(null);
    setPageFormOpen(true);
  };

  const openEditPageForm = (idx: number) => {
    const p = pages[idx];
    if (!p) return;
    setEditingPageIdx(idx);
    setPageTitle(p.title);
    setPageSlug(p.slug);
    setPageSlugManual(true);
    setPageBody(p.body);
    setPagePublished(p.is_published);
    setPageError(null);
    setPageFormOpen(true);
  };

  const handleApplyPageForm = () => {
    setPageError(null);
    const cleanTitle = pageTitle.trim();
    if (!cleanTitle) {
      setPageError("পেজের শিরোনাম আবশ্যক।");
      return;
    }
    const candidateSlug = normalizeWebsiteSlug(
      pageSlug.trim() || deriveCustomPageSlug(cleanTitle, pages.length + 1)
    );
    if (!candidateSlug || candidateSlug.length < 2) {
      setPageError("কমপক্ষে ২ অক্ষরের ইংরেজি স্লাগ (a-z, 0-9, -) দিন।");
      return;
    }
    const duplicate = pages.some(
      (p, i) => p.slug === candidateSlug && i !== editingPageIdx
    );
    if (duplicate) {
      setPageError(`‘${candidateSlug}’ স্লাগটি ইতিমধ্যেই ব্যবহৃত হয়েছে।`);
      return;
    }

    const nextList = [...pages];
    if (editingPageIdx !== null) {
      nextList[editingPageIdx] = {
        ...nextList[editingPageIdx],
        title: cleanTitle,
        slug: candidateSlug,
        body: pageBody.trim(),
        is_published: pagePublished,
      };
    } else {
      nextList.push({
        title: cleanTitle,
        slug: candidateSlug,
        body: pageBody.trim(),
        is_published: pagePublished,
        sort_order: nextList.length,
      });
    }
    setPages(nextList.map((p, i) => ({ ...p, sort_order: i })));
    setPageFormOpen(false);
  };

  const handleMovePage = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= pages.length) return;
    const next = [...pages];
    [next[idx], next[target]] = [next[target], next[idx]];
    setPages(next.map((p, i) => ({ ...p, sort_order: i })));
  };

  const handleTogglePagePublish = (idx: number) => {
    setPages((prev) =>
      prev.map((p, i) => (i === idx ? { ...p, is_published: !p.is_published } : p))
    );
  };

  const handleDeletePage = (idx: number) => {
    setPages((prev) =>
      prev.filter((_, i) => i !== idx).map((p, i) => ({ ...p, sort_order: i }))
    );
  };

  const handleAddGalleryItem = () => {
    setGalleryError(null);
    const check = validateGalleryImageUrl(newImgUrl);
    if (!check.ok) {
      setGalleryError(check.error);
      return;
    }
    setGallery((prev) => [
      ...prev,
      {
        image_url: check.url,
        caption: newImgCaption.trim() || undefined,
      },
    ]);
    setNewImgUrl("");
    setNewImgCaption("");
  };

  const formatPrimaryUrl = useCallback(
    (cleanSlug: string) =>
      baseDomain ? `https://${cleanSlug}.${baseDomain}` : `/s/${cleanSlug}`,
    [baseDomain]
  );

  const formatPrimaryHostLabel = useCallback(
    (cleanSlug: string) =>
      baseDomain ? `${cleanSlug}.${baseDomain}` : `/s/${cleanSlug}`,
    [baseDomain]
  );

  const runSlugCheck = useCallback(
    async (candidate: string, options?: { syncInput?: boolean }) => {
      const trimmed = String(candidate || "").trim().toLowerCase();
      const clean = normalizeWebsiteSlug(trimmed);
      if (options?.syncInput) {
        setSlug(clean);
      }

      const seq = ++slugRequestSeqRef.current;

      if (!trimmed) {
        setCheckingSlug(false);
        setSlugStatus({ state: "invalid", message: "স্লাগ খালি রাখা যাবে না।" });
        return;
      }

      const localCheck = validateWebsiteSlug(trimmed);
      if (!localCheck.valid) {
        setCheckingSlug(false);
        setSlugStatus({
          state: "invalid",
          message:
            localCheck.error ||
            "স্লাগে শুধু ইংরেজি ছোট হাতের অক্ষর, সংখ্যা ও হাইফেন (-) ব্যবহার করা যাবে।",
        });
        return;
      }

      setCheckingSlug(true);
      setSlugStatus({ state: "checking" });
      try {
        const res = await checkWebsiteSlugAvailabilityAction(localCheck.normalized);
        if (seq !== slugRequestSeqRef.current) return;

        if (res.available) {
          setSlugStatus({
            state: "available",
            normalized: res.normalized,
            message: `${formatPrimaryHostLabel(res.normalized)} ঠিকানাটি ব্যবহারযোগ্য।`,
          });
        } else if (res.reason === "taken") {
          setSlugStatus({
            state: "taken",
            normalized: res.normalized,
            message: res.error || "এই স্লাগটি ইতিমধ্যে অন্য একটি মাদরাসা ব্যবহার করছে।",
            suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
          });
        } else {
          setSlugStatus({
            state: "invalid",
            message: res.error || "এই স্লাগটি ব্যবহারযোগ্য নয়।",
          });
        }
      } catch {
        if (seq !== slugRequestSeqRef.current) return;
        setSlugStatus({ state: "idle" });
      } finally {
        if (seq === slugRequestSeqRef.current) {
          setCheckingSlug(false);
        }
      }
    },
    [formatPrimaryHostLabel]
  );

  // Live debounced availability check (~500ms) while typing
  useEffect(() => {
    if (!slugMountedRef.current) {
      slugMountedRef.current = true;
      return;
    }
    const trimmed = slug.trim();
    if (!trimmed) {
      setSlugStatus({ state: "invalid", message: "স্লাগ খালি রাখা যাবে না।" });
      setCheckingSlug(false);
      return;
    }
    const localCheck = validateWebsiteSlug(trimmed);
    if (!localCheck.valid) {
      setSlugStatus({
        state: "invalid",
        message:
          localCheck.error ||
          "স্লাগে শুধু ইংরেজি ছোট হাতের অক্ষর, সংখ্যা ও হাইফেন (-) ব্যবহার করা যাবে।",
      });
      setCheckingSlug(false);
      return;
    }

    setSlugStatus({ state: "checking" });
    const timer = setTimeout(() => {
      void runSlugCheck(trimmed, { syncInput: false });
    }, 500);

    return () => clearTimeout(timer);
  }, [slug, runSlugCheck]);

  const handleCheckSlug = async (candidate: string) => {
    await runSlugCheck(candidate, { syncInput: true });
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
        theme: themeColor,
        show_departments: showDepartments,
        show_notices: showNotices,
        show_teachers: showTeachers,
        show_stats: showStats,
        show_student_count: showStudentCount,
        show_student_list: showStudentList,
        established_year: establishedYear,
        pages: pages.map((p, i) => ({ ...p, sort_order: i })),
        gallery,
      });

      if (!res.success || !res.config) {
        setFeedback({ type: "error", text: res.error || "সেটিংস সংরক্ষণ করা যায়নি।" });
        return;
      }

      setSlug(res.config.slug);
      setPages(res.config.pages || []);
      setGallery(res.config.gallery || []);
      const savedAddress = formatPrimaryHostLabel(res.config.slug);
      setSlugStatus({
        state: "available",
        normalized: res.config.slug,
        message: `${savedAddress} সংরক্ষিত হয়েছে।`,
      });
      setFeedback({
        type: "success",
        text: res.config.enabled
          ? `পাবলিক ওয়েবসাইট চালু ও সংরক্ষিত হয়েছে: ${formatPrimaryUrl(res.config.slug)}`
          : "ওয়েবসাইট সেটিংস সংরক্ষিত হয়েছে (বর্তমানে বন্ধ আছে)।",
      });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "সংরক্ষণে ত্রুটি হয়েছে।" });
    } finally {
      setSaving(false);
    }
  };

  const normalizedSlug = slug ? normalizeWebsiteSlug(slug) : "";
  const liveHref = normalizedSlug ? formatPrimaryUrl(normalizedSlug) : "";
  const isExternalLiveHref = Boolean(baseDomain && normalizedSlug);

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

        {enabled && liveHref && (
          isExternalLiveHref ? (
            <a
              href={liveHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shrink-0 transition"
            >
              <span>লাইভ ওয়েবসাইট দেখুন</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          ) : (
            <Link
              href={liveHref}
              target="_blank"
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold shrink-0 transition"
            >
              <span>লাইভ ওয়েবসাইট দেখুন</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          )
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
              বন্ধ থাকলে{" "}
              <span className="font-mono">
                {baseDomain
                  ? `${normalizedSlug || "your-slug"}.${baseDomain}`
                  : `/s/${normalizedSlug || "..."}`}
              </span>{" "}
              ঠিকানায় নিরপেক্ষ ৪০৪ দেখাবে।
            </p>
          </div>

          <div className="md:col-span-8 space-y-2">
            <label className="font-bold text-slate-700 block">
              {baseDomain
                ? `ওয়েবসাইট ঠিকানা (সাবডোমেইন: আপনার-স্লাগ.${baseDomain}) *`
                : "ওয়েবসাইট স্লাগ (ঠিকানা: /s/আপনার-স্লাগ) *"}
            </label>
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              {baseDomain ? (
                <div className="flex flex-1 min-w-0 items-center rounded-xl border border-slate-300 bg-white focus-within:border-emerald-600 focus-within:ring-2 focus-within:ring-emerald-600/20 overflow-hidden">
                  <span className="hidden sm:inline-block px-2.5 py-2 bg-slate-100 text-slate-500 font-mono text-[11px] border-r border-slate-200 select-none">
                    https://
                  </span>
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => setSlug(e.target.value.toLowerCase())}
                    onBlur={() => void handleCheckSlug(slug)}
                    placeholder="যেমন: jamia-dhaka"
                    className="flex-1 min-w-0 px-3 py-2 bg-transparent font-mono text-slate-900 focus:outline-none"
                  />
                  <span className="px-2.5 py-2 bg-slate-100 text-slate-700 font-mono font-bold border-l border-slate-200 shrink-0 select-none">
                    .{baseDomain}
                  </span>
                </div>
              ) : (
                <div className="flex flex-1 min-w-0 items-center gap-2">
                  <span className="px-3 py-2 rounded-xl bg-slate-200/80 text-slate-700 font-mono font-bold">
                    /s/
                  </span>
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => setSlug(e.target.value.toLowerCase())}
                    onBlur={() => void handleCheckSlug(slug)}
                    placeholder="যেমন: muse-test"
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 bg-white font-mono"
                  />
                </div>
              )}
              <button
                type="button"
                onClick={() => void handleCheckSlug(slug)}
                disabled={checkingSlug}
                className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 font-bold text-slate-700 shrink-0 cursor-pointer disabled:opacity-60"
              >
                {checkingSlug ? "যাচাই..." : "যাচাই করুন"}
              </button>
            </div>

            {/* 4-state live availability indicator */}
            {slugStatus.state === "checking" && (
              <p className="text-[11px] font-semibold text-slate-600 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-500" />
                <span>স্লাগ যাচাই করা হচ্ছে...</span>
              </p>
            )}

            {slugStatus.state === "available" && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 space-y-1">
                <p className="text-[11px] font-bold text-emerald-800 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                  <span>{slugStatus.message}</span>
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-emerald-700">
                  <span>লাইভ প্রিভিউ:</span>
                  {baseDomain ? (
                    <a
                      href={`https://${slugStatus.normalized}.${baseDomain}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono font-bold underline hover:text-emerald-900"
                    >
                      https://{slugStatus.normalized}.{baseDomain}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    <Link
                      href={`/s/${slugStatus.normalized}`}
                      target="_blank"
                      className="inline-flex items-center gap-1 font-mono font-bold underline hover:text-emerald-900"
                    >
                      /s/{slugStatus.normalized}
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  )}
                </div>
              </div>
            )}

            {slugStatus.state === "taken" && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 space-y-2">
                <p className="text-[11px] font-bold text-rose-800 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                  <span>{slugStatus.message}</span>
                </p>
                {slugStatus.suggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-700">
                      ফাঁকা বিকল্প বেছে নিন:
                    </span>
                    {slugStatus.suggestions.map((alt) => (
                      <button
                        key={alt}
                        type="button"
                        onClick={() => {
                          setSlug(alt);
                          void runSlugCheck(alt, { syncInput: true });
                        }}
                        className="px-2 py-0.5 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 font-mono text-[11px] font-bold text-emerald-800 transition cursor-pointer"
                      >
                        {baseDomain ? `${alt}.${baseDomain}` : alt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {slugStatus.state === "invalid" && (
              <p className="text-[11px] font-bold text-rose-700 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{slugStatus.message}</span>
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>
                স্লাগ পরিবর্তন করলে শিক্ষার্থী আইডি প্রিফিক্স বা অন্যান্য ডাটায় কোনো প্রভাব পড়ে না।
              </span>
              {baseDomain && (
                <span className="font-mono text-[10px] text-slate-400">
                  বিকল্প পাথ: /s/{normalizedSlug || "slug"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Theme Colour Preset (থিম ও প্রদর্শন) */}
        <div className="space-y-2">
          <label className="font-bold text-slate-700 flex items-center gap-1.5">
            <Palette className="w-4 h-4 text-emerald-600" />
            <span>থিমের রঙ নির্বাচন করুন (নির্ধারিত প্যালেট)</span>
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {FEATURED_WEBSITE_THEME_KEYS.map((key) => {
              const preset = WEBSITE_THEME_PRESETS[key];
              const active = themeColor === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setThemeColor(key)}
                  className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border text-left transition cursor-pointer ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white font-bold"
                      : "border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-semibold"
                  }`}
                >
                  <span className={`w-4 h-4 rounded-full shrink-0 ${preset.swatchClass}`} />
                  <span className="truncate text-xs">{preset.labelBn}</span>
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

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer sm:col-span-2">
              <input
                type="checkbox"
                checked={showStats}
                onChange={(e) => setShowStats(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">পরিসংখ্যান স্ট্রিপ (Stats Strip)</strong>
                <span className="text-[11px] text-slate-500">
                  প্রতিষ্ঠার বছর, মোট জামাত ও মোট শিক্ষক সংখ্যা
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={showStudentCount}
                onChange={(e) => setShowStudentCount(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">ছাত্র সংখ্যা প্রকাশ করুন</strong>
                <span className="text-[11px] text-slate-500">
                  ডিফল্ট বন্ধ — পরিসংখ্যান অংশে বাংলা সংখ্যায় দেখাবে (যেমন: ১২+ শিক্ষার্থী)
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={showStudentList}
                onChange={(e) => setShowStudentList(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">
                  ছাত্র তালিকা প্রকাশ করুন (নাম, ছবি ও জামাত)
                </strong>
                <span className="text-[11px] text-slate-500">
                  ডিফল্ট বন্ধ — শুধু নাম, ছবি (থাকলে) ও জামাত (রোল/ফোন/অভিভাবক নয়)
                </span>
              </span>
            </label>

            <div className="bg-white p-3 rounded-xl border border-slate-200">
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                প্রতিষ্ঠার বছর (ঐচ্ছিক)
              </label>
              <input
                type="text"
                value={establishedYear}
                onChange={(e) => setEstablishedYear(e.target.value)}
                placeholder="যেমন: ১৯৯৫"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
              />
            </div>
          </div>
        </div>

        {/* পেজসমূহ (Custom Pages) */}
        <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="flex items-center justify-between gap-2">
            <div className="font-bold text-slate-800 flex items-center gap-1.5">
              <FileText className="w-4 h-4 text-emerald-600" />
              <span>
                পেজসমূহ (কাস্টম পেজ —{" "}
                {baseDomain
                  ? `${normalizedSlug || "slug"}.${baseDomain}/p/...`
                  : `/s/${normalizedSlug || "slug"}/p/...`}
                )
              </span>
            </div>
            <button
              type="button"
              onClick={openNewPageForm}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>নতুন পেজ</span>
            </button>
          </div>

          {pageFormOpen && (
            <div className="bg-white rounded-xl border border-emerald-200 p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    পেজের শিরোনাম *
                  </label>
                  <input
                    type="text"
                    value={pageTitle}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPageTitle(val);
                      if (!pageSlugManual) {
                        setPageSlug(deriveCustomPageSlug(val, pages.length + 1));
                      }
                    }}
                    placeholder="যেমন: আমাদের ইতিহাস / ভর্তি নিয়মাবলি"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    পেজ স্লাগ (a-z, 0-9, -) *
                  </label>
                  <input
                    type="text"
                    value={pageSlug}
                    onChange={(e) => {
                      setPageSlugManual(true);
                      setPageSlug(normalizeWebsiteSlug(e.target.value));
                    }}
                    placeholder="history"
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  বিবরণ (প্যারাগ্রাফ আলাদা করতে ফাঁকা লাইন দিন)
                </label>
                <textarea
                  rows={4}
                  value={pageBody}
                  onChange={(e) => setPageBody(e.target.value)}
                  placeholder="পেজের বিষয়বস্তু লিখুন..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pagePublished}
                  onChange={(e) => setPagePublished(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600"
                />
                <span>পাবলিক ওয়েবসাইটে প্রকাশ করুন</span>
              </label>
              {pageError && (
                <p className="text-xs font-semibold text-red-600">{pageError}</p>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPageFormOpen(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="button"
                  onClick={handleApplyPageForm}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                >
                  {editingPageIdx !== null ? "পেজ হালনাগাদ" : "তালিকায় যোগ করুন"}
                </button>
              </div>
            </div>
          )}

          {pages.length === 0 ? (
            <p className="text-xs text-slate-500">
              কোনো কাস্টম পেজ যোগ করা হয়নি। সর্বাধিক ৬টি প্রকাশিত পেজ শীর্ষ নেভিগেশনে দেখাবে।
            </p>
          ) : (
            <div className="space-y-2">
              {pages.map((p, idx) => (
                <div
                  key={`${p.slug}-${idx}`}
                  className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 text-xs">{p.title}</span>
                      <span className="font-mono text-[11px] text-slate-500">/p/{p.slug}</span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          p.is_published
                            ? "bg-emerald-100 text-emerald-700"
                            : "bg-slate-100 text-slate-500"
                        }`}
                      >
                        {p.is_published ? "প্রকাশিত" : "খসড়া"}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMovePage(idx, -1)}
                      className="p-1 rounded border border-slate-200 text-slate-600 disabled:opacity-40 cursor-pointer"
                      title="উপরে তুলুন"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === pages.length - 1}
                      onClick={() => handleMovePage(idx, 1)}
                      className="p-1 rounded border border-slate-200 text-slate-600 disabled:opacity-40 cursor-pointer"
                      title="নিচে নামান"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTogglePagePublish(idx)}
                      className="px-2 py-1 rounded border border-slate-200 text-[11px] font-semibold text-slate-700 cursor-pointer"
                    >
                      {p.is_published ? "খসড়া করুন" : "প্রকাশ করুন"}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditPageForm(idx)}
                      className="p-1 rounded border border-slate-200 text-slate-600 cursor-pointer"
                      title="সম্পাদনা"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeletePage(idx)}
                      className="p-1 rounded border border-red-200 text-red-600 cursor-pointer"
                      title="মুছুন"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* গ্যালারি (Gallery — HTTPS URL-based) */}
        <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="font-bold text-slate-800 flex items-center gap-1.5">
            <ImageIcon className="w-4 h-4 text-emerald-600" />
            <span>গ্যালারি (HTTPS ছবির লিংক)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <input
              type="url"
              value={newImgUrl}
              onChange={(e) => setNewImgUrl(e.target.value)}
              placeholder="https://example.com/photo.jpg"
              className="sm:col-span-6 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono"
            />
            <input
              type="text"
              value={newImgCaption}
              onChange={(e) => setNewImgCaption(e.target.value)}
              placeholder="ক্যাপশন (ঐচ্ছিক)"
              className="sm:col-span-4 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs"
            />
            <button
              type="button"
              onClick={handleAddGalleryItem}
              className="sm:col-span-2 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
            >
              + যোগ করুন
            </button>
          </div>
          {galleryError && (
            <p className="text-xs font-semibold text-red-600">{galleryError}</p>
          )}

          {gallery.length > 0 && (
            <div className="space-y-2">
              {gallery.map((item, idx) => (
                <div
                  key={`${item.image_url}-${idx}`}
                  className="bg-white rounded-xl border border-slate-200 px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-800 truncate">
                      {item.caption || "ক্যাপশন নেই"}
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 truncate">
                      {item.image_url}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setGallery((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer shrink-0"
                    title="সরান"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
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
