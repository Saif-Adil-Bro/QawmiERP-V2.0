"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Copy,
  Check,
  Upload,
  SlidersHorizontal,
  X,
  LayoutTemplate,
  Quote,
  Link2,
} from "lucide-react";
import {
  DEFAULT_HERO_CAROUSEL_EFFECT,
  DEFAULT_HERO_CAROUSEL_INTERVAL_SEC,
  FEATURED_WEBSITE_THEME_KEYS,
  MAX_HERO_SLIDES,
  MAX_IMPORTANT_LINKS,
  MAX_LEADER_MESSAGES,
  deriveCustomPageSlug,
  normalizeHeroCarouselEffect,
  normalizeHeroCarouselInterval,
  normalizeWebsiteLayoutTheme,
  normalizeWebsiteSlug,
  validateAndNormalizeImportantLinks,
  validateAndNormalizeLeaderMessages,
  validateGalleryImageUrl,
  validateHeroCtaHref,
  validateWebsiteSlug,
  WEBSITE_THEME_PRESETS,
  type HeroCarouselEffect,
  type PublicPageContentFormat,
  type PublicWebsiteConfig,
  type PublicWebsiteGalleryItem,
  type PublicWebsiteHeroSlide,
  type PublicWebsiteImportantLink,
  type PublicWebsiteLeaderMessage,
  type PublicWebsitePageItem,
  type WebsiteLayoutTheme,
  type WebsiteThemeKey,
} from "@/lib/public-website";
import {
  checkWebsiteSlugAvailabilityAction,
  saveWebsiteSettingsAction,
} from "@/app/actions/public-website";
import { uploadImageAuto } from "@/lib/uploadHelper";
import {
  CLIENT_MAX_RAW_INPUT_BYTES,
  isSvgFilenameOrMime,
  SVG_REJECT_MESSAGE_BN,
} from "@/lib/upload-limits";
import WebsitePageEditor from "./WebsitePageEditor";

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
  const [layoutTheme, setLayoutTheme] = useState<WebsiteLayoutTheme>(
    normalizeWebsiteLayoutTheme(initialConfig.layout_theme)
  );
  const [showDepartments, setShowDepartments] = useState(initialConfig.show_departments);
  const [showNotices, setShowNotices] = useState(initialConfig.show_notices);
  const [showTeachers, setShowTeachers] = useState(initialConfig.show_teachers);
  const [showCommittee, setShowCommittee] = useState(Boolean(initialConfig.show_committee));
  const [showStats, setShowStats] = useState(Boolean(initialConfig.show_stats));
  const [showStudentCount, setShowStudentCount] = useState(
    Boolean(initialConfig.show_student_count)
  );
  const [showStudentList, setShowStudentList] = useState(
    Boolean(initialConfig.show_student_list)
  );
  const [showResults, setShowResults] = useState(
    Boolean(initialConfig.show_results)
  );
  const [establishedYear, setEstablishedYear] = useState(
    initialConfig.established_year || ""
  );
  const [leaderMessages, setLeaderMessages] = useState<PublicWebsiteLeaderMessage[]>(
    initialConfig.leader_messages || []
  );
  const [uploadingLeaderIdx, setUploadingLeaderIdx] = useState<number | null>(null);
  const [leaderMessageError, setLeaderMessageError] = useState<string | null>(null);

  const [importantLinks, setImportantLinks] = useState<PublicWebsiteImportantLink[]>(
    initialConfig.important_links || []
  );
  const [importantLinksError, setImportantLinksError] = useState<string | null>(null);

  // Hero Carousel state (Part D)
  const [heroSlides, setHeroSlides] = useState<PublicWebsiteHeroSlide[]>(
    initialConfig.hero_slides || []
  );
  const [heroEffect, setHeroEffect] = useState<HeroCarouselEffect>(
    normalizeHeroCarouselEffect(initialConfig.hero_carousel_effect ?? DEFAULT_HERO_CAROUSEL_EFFECT)
  );
  const [heroAutoplay, setHeroAutoplay] = useState<boolean>(
    initialConfig.hero_carousel_autoplay !== undefined
      ? Boolean(initialConfig.hero_carousel_autoplay)
      : true
  );
  const [heroIntervalSec, setHeroIntervalSec] = useState<number>(
    normalizeHeroCarouselInterval(
      initialConfig.hero_carousel_interval_sec ?? DEFAULT_HERO_CAROUSEL_INTERVAL_SEC
    )
  );
  const [uploadingSlideIdx, setUploadingSlideIdx] = useState<number | null>(null);
  const [heroSlideError, setHeroSlideError] = useState<string | null>(null);

  // Custom pages state (Part C & Part E)
  const [pages, setPages] = useState<PublicWebsitePageItem[]>(
    initialConfig.pages || []
  );
  const [savedPagesSnapshot, setSavedPagesSnapshot] = useState<string>(() =>
    JSON.stringify(initialConfig.pages || [])
  );
  const [editingPageIdx, setEditingPageIdx] = useState<number | null>(null);
  const [pageTitle, setPageTitle] = useState("");
  const [pageSlug, setPageSlug] = useState("");
  const [pageSlugManual, setPageSlugManual] = useState(false);
  const [pageBody, setPageBody] = useState("");
  const [pageContentFormat, setPageContentFormat] =
    useState<PublicPageContentFormat>("html");
  const [pagePublished, setPagePublished] = useState(true);
  const [pageFormOpen, setPageFormOpen] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [copiedPageSlug, setCopiedPageSlug] = useState<string | null>(null);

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
  const [toastVisible, setToastVisible] = useState(false);

  const pagesDirty = useMemo(
    () => JSON.stringify(pages) !== savedPagesSnapshot,
    [pages, savedPagesSnapshot]
  );

  useEffect(() => {
    if (!feedback) {
      setToastVisible(false);
      return;
    }
    setToastVisible(true);
    const timer = window.setTimeout(() => setToastVisible(false), 7000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const openNewPageForm = () => {
    setEditingPageIdx(null);
    setPageTitle("");
    setPageSlug("");
    setPageSlugManual(false);
    setPageBody("");
    setPageContentFormat("html");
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
    setPageContentFormat(p.content_format === "html" ? "html" : "text");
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
        content_format: pageContentFormat,
        is_published: pagePublished,
      };
    } else {
      nextList.push({
        title: cleanTitle,
        slug: candidateSlug,
        body: pageBody.trim(),
        content_format: pageContentFormat,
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

  // Hero Carousel slide handlers
  const handleAddHeroSlide = () => {
    setHeroSlideError(null);
    if (heroSlides.length >= MAX_HERO_SLIDES) {
      setHeroSlideError(`সর্বাধিক ${MAX_HERO_SLIDES}টি হিরো স্লাইড যোগ করা যাবে।`);
      return;
    }
    setHeroSlides((prev) => [
      ...prev,
      {
        title: prev.length === 0 ? madrasaName : "",
        subtitle: prev.length === 0 ? tagline : "",
        image_url: "",
        cta_label: "",
        cta_href: "",
      },
    ]);
  };

  const handleUpdateHeroSlide = (
    idx: number,
    patch: Partial<PublicWebsiteHeroSlide>
  ) => {
    setHeroSlideError(null);
    setHeroSlides((prev) =>
      prev.map((slide, i) => (i === idx ? { ...slide, ...patch } : slide))
    );
  };

  const handleMoveHeroSlide = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= heroSlides.length) return;
    const next = [...heroSlides];
    [next[idx], next[target]] = [next[target], next[idx]];
    setHeroSlides(next);
  };

  const handleDeleteHeroSlide = (idx: number) => {
    setHeroSlides((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUploadSlideImage = async (idx: number, file: File) => {
    setHeroSlideError(null);
    if (isSvgFilenameOrMime(file.name, file.type)) {
      setHeroSlideError(SVG_REJECT_MESSAGE_BN);
      return;
    }
    if (!file.type.startsWith("image/")) {
      setHeroSlideError("অনুগ্রহ করে একটি বৈধ ইমেজ ফাইল (JPG/PNG/WebP) নির্বাচন করুন।");
      return;
    }
    if (file.size > CLIENT_MAX_RAW_INPUT_BYTES) {
      setHeroSlideError("মূল ছবির সাইজ ২৫ MB-এর কম হতে হবে।");
      return;
    }
    setUploadingSlideIdx(idx);
    try {
      const res = await uploadImageAuto(file, "general");
      if (res.success && res.url) {
        const check = validateGalleryImageUrl(res.url);
        if (!check.ok) {
          setHeroSlideError(
            "ক্লাউড আপলোড থেকে নিরাপদ https:// লিংক পাওয়া যায়নি। অনুগ্রহ করে সরাসরি https:// ছবির লিংক বসান।"
          );
        } else {
          handleUpdateHeroSlide(idx, { image_url: check.url });
        }
      } else {
        setHeroSlideError(res.error || "ছবি আপলোড করা যায়নি।");
      }
    } catch (err: any) {
      setHeroSlideError(err?.message || "ছবি আপলোডে ত্রুটি হয়েছে।");
    } finally {
      setUploadingSlideIdx(null);
    }
  };

  // Leader Messages handlers (FOLLOWUP107 Part C — max 2)
  const handleAddLeaderMessage = () => {
    setLeaderMessageError(null);
    if (leaderMessages.length >= MAX_LEADER_MESSAGES) {
      setLeaderMessageError(
        `সর্বোচ্চ ${MAX_LEADER_MESSAGES}টি পরিচালকের বাণী যোগ করা যাবে।`
      );
      return;
    }
    const defaultRoleLabel =
      leaderMessages.length === 0 ? "মুহতামিমের বাণী" : "নায়েবে মুহতামিমের বাণী";
    setLeaderMessages((prev) => [
      ...prev,
      {
        role_label: defaultRoleLabel,
        name: "",
        photo_url: "",
        message: "",
      },
    ]);
  };

  const handleUpdateLeaderMessage = (
    idx: number,
    patch: Partial<PublicWebsiteLeaderMessage>
  ) => {
    setLeaderMessageError(null);
    setLeaderMessages((prev) =>
      prev.map((entry, i) => (i === idx ? { ...entry, ...patch } : entry))
    );
  };

  const handleDeleteLeaderMessage = (idx: number) => {
    setLeaderMessageError(null);
    setLeaderMessages((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUploadLeaderPhoto = async (idx: number, file: File) => {
    setLeaderMessageError(null);
    if (isSvgFilenameOrMime(file.name, file.type)) {
      setLeaderMessageError(SVG_REJECT_MESSAGE_BN);
      return;
    }
    if (!file.type.startsWith("image/")) {
      setLeaderMessageError(
        "অনুগ্রহ করে একটি বৈধ ইমেজ ফাইল (JPG/PNG/WebP) নির্বাচন করুন।"
      );
      return;
    }
    if (file.size > CLIENT_MAX_RAW_INPUT_BYTES) {
      setLeaderMessageError("মূল ছবির সাইজ ২৫ MB-এর কম হতে হবে।");
      return;
    }
    setUploadingLeaderIdx(idx);
    try {
      const res = await uploadImageAuto(file, "general");
      if (res.success && res.url) {
        const check = validateGalleryImageUrl(res.url);
        if (!check.ok) {
          setLeaderMessageError(
            "ক্লাউড আপলোড থেকে নিরাপদ https:// লিংক পাওয়া যায়নি। অনুগ্রহ করে সরাসরি https:// ছবির লিংক বসান।"
          );
        } else {
          handleUpdateLeaderMessage(idx, { photo_url: check.url });
        }
      } else {
        setLeaderMessageError(res.error || "ছবি আপলোড করা যায়নি।");
      }
    } catch (err: any) {
      setLeaderMessageError(err?.message || "ছবি আপলোডে ত্রুটি হয়েছে।");
    } finally {
      setUploadingLeaderIdx(null);
    }
  };

  // Important Links handlers (FOLLOWUP107 Part E)
  const handleAddImportantLink = () => {
    setImportantLinksError(null);
    if (importantLinks.length >= MAX_IMPORTANT_LINKS) {
      setImportantLinksError(
        `সর্বোচ্চ ${MAX_IMPORTANT_LINKS}টি গুরুত্বপূর্ণ লিঙ্ক যোগ করা যাবে।`
      );
      return;
    }
    setImportantLinks((prev) => [...prev, { label: "", href: "" }]);
  };

  const handleUpdateImportantLink = (
    idx: number,
    patch: Partial<PublicWebsiteImportantLink>
  ) => {
    setImportantLinksError(null);
    setImportantLinks((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item))
    );
  };

  const handleMoveImportantLink = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= importantLinks.length) return;
    const next = [...importantLinks];
    [next[idx], next[target]] = [next[target], next[idx]];
    setImportantLinks(next);
  };

  const handleDeleteImportantLink = (idx: number) => {
    setImportantLinksError(null);
    setImportantLinks((prev) => prev.filter((_, i) => i !== idx));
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

  const formatCustomPageUrl = useCallback(
    (cleanSlug: string, targetPageSlug: string) => {
      const safePage = encodeURIComponent(targetPageSlug);
      return baseDomain
        ? `https://${cleanSlug}.${baseDomain}/p/${safePage}`
        : `/s/${encodeURIComponent(cleanSlug)}/p/${safePage}`;
    },
    [baseDomain]
  );

  const handleCopyPageUrl = async (targetPageSlug: string) => {
    const cleanSlug = slug ? normalizeWebsiteSlug(slug) : "";
    if (!cleanSlug) return;
    const rawHref = formatCustomPageUrl(cleanSlug, targetPageSlug);
    const fullUrl =
      rawHref.startsWith("http://") || rawHref.startsWith("https://")
        ? rawHref
        : typeof window !== "undefined"
          ? `${window.location.origin}${rawHref}`
          : rawHref;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedPageSlug(targetPageSlug);
      window.setTimeout(() => {
        setCopiedPageSlug((curr) => (curr === targetPageSlug ? null : curr));
      }, 2200);
    } catch {
      setFeedback({
        type: "error",
        text: `লিংক কপি করা যায়নি। ম্যানুয়ালি কপি করুন: ${fullUrl}`,
      });
    }
  };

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
    setHeroSlideError(null);
    setLeaderMessageError(null);
    setImportantLinksError(null);

    // Quick client-side check for hero slides before submitting
    for (let i = 0; i < heroSlides.length; i++) {
      const s = heroSlides[i];
      if (!String(s.title || "").trim()) {
        const msg = `হিরো স্লাইড #${i + 1}-এর শিরোনাম আবশ্যক।`;
        setHeroSlideError(msg);
        setFeedback({ type: "error", text: msg });
        setSaving(false);
        return;
      }
      if (s.image_url && s.image_url.trim()) {
        const imgCheck = validateGalleryImageUrl(s.image_url);
        if (!imgCheck.ok) {
          const msg = `হিরো স্লাইড #${i + 1}-এর ছবি অবশ্যই নিরাপদ https:// লিংক হতে হবে।`;
          setHeroSlideError(msg);
          setFeedback({ type: "error", text: msg });
          setSaving(false);
          return;
        }
      }
      if (s.cta_href && s.cta_href.trim()) {
        const ctaCheck = validateHeroCtaHref(s.cta_href);
        if (!ctaCheck.ok) {
          const msg = `হিরো স্লাইড #${i + 1}: ${ctaCheck.error}`;
          setHeroSlideError(msg);
          setFeedback({ type: "error", text: msg });
          setSaving(false);
          return;
        }
      }
    }

    // Validate leader_messages (max 2, plain text, https photo)
    const leaderCheck = validateAndNormalizeLeaderMessages(leaderMessages);
    if (!leaderCheck.ok) {
      setLeaderMessageError(leaderCheck.error);
      setFeedback({ type: "error", text: leaderCheck.error });
      setSaving(false);
      return;
    }

    // Validate important_links (strict validateHeroCtaHref rule)
    const linksCheck = validateAndNormalizeImportantLinks(importantLinks);
    if (!linksCheck.ok) {
      setImportantLinksError(linksCheck.error);
      setFeedback({ type: "error", text: linksCheck.error });
      setSaving(false);
      return;
    }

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
        layout_theme: layoutTheme,
        show_departments: showDepartments,
        show_notices: showNotices,
        show_teachers: showTeachers,
        show_committee: showCommittee,
        show_stats: showStats,
        show_student_count: showStudentCount,
        show_student_list: showStudentList,
        show_results: showResults,
        established_year: establishedYear,
        pages: pages.map((p, i) => ({ ...p, sort_order: i })),
        gallery,
        hero_slides: heroSlides,
        hero_carousel_effect: heroEffect,
        hero_carousel_autoplay: heroAutoplay,
        hero_carousel_interval_sec: heroIntervalSec,
        leader_messages: leaderCheck.messages,
        important_links: linksCheck.links,
      });

      if (!res.success || !res.config) {
        setFeedback({ type: "error", text: res.error || "সেটিংস সংরক্ষণ করা যায়নি।" });
        return;
      }

      setSlug(res.config.slug);
      setLayoutTheme(normalizeWebsiteLayoutTheme(res.config.layout_theme));
      const savedPages = res.config.pages || [];
      setPages(savedPages);
      setSavedPagesSnapshot(JSON.stringify(savedPages));
      setGallery(res.config.gallery || []);
      setHeroSlides(res.config.hero_slides || []);
      setHeroEffect(normalizeHeroCarouselEffect(res.config.hero_carousel_effect));
      setHeroAutoplay(res.config.hero_carousel_autoplay !== false);
      setHeroIntervalSec(
        normalizeHeroCarouselInterval(res.config.hero_carousel_interval_sec)
      );
      setShowCommittee(Boolean(res.config.show_committee));
      setShowResults(Boolean(res.config.show_results));
      setLeaderMessages(res.config.leader_messages || []);
      setImportantLinks(res.config.important_links || []);
      const savedAddress = formatPrimaryHostLabel(res.config.slug);
      setSlugStatus({
        state: "available",
        normalized: res.config.slug,
        message: `${savedAddress} সংরক্ষিত হয়েছে।`,
      });
      setFeedback({
        type: "success",
        text: res.config.enabled
          ? `সফলভাবে সংরক্ষিত হয়েছে! পাবলিক ওয়েবসাইট চালু আছে: ${formatPrimaryUrl(res.config.slug)}`
          : "ওয়েবসাইট সেটিংস সফলভাবে সংরক্ষিত হয়েছে (বর্তমানে পাবলিক ওয়েবসাইট বন্ধ আছে)।",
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
          className={`rounded-2xl px-4 py-3 text-xs font-bold border flex items-center gap-2 ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{feedback.text}</span>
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

        {/* Layout Theme Picker (FOLLOWUP107 Part A — layout_theme separate from theme_color) */}
        <div className="space-y-2">
          <label className="font-bold text-slate-700 flex items-center gap-1.5">
            <LayoutTemplate className="w-4 h-4 text-emerald-600" />
            <span>হোমপেজ লেআউট থিম নির্বাচন করুন</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                key: "default" as WebsiteLayoutTheme,
                label: "বর্তমান ডিজাইন",
                desc: "ডিফল্ট আধুনিক মাদরাসা ওয়েবসাইট লেআউট",
              },
              {
                key: "classic" as WebsiteLayoutTheme,
                label: "ক্লাসিক (স্কুল টেমপ্লেট ধাঁচ)",
                desc: "আপডেট টিকার, পরিচালকদের বাণী, জামাতভিত্তিক পরিসংখ্যান ও গুরুত্বপূর্ণ লিঙ্কসহ ক্লাসিক কাঠামো",
              },
            ].map((opt) => {
              const active = layoutTheme === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setLayoutTheme(opt.key)}
                  className={`flex flex-col items-start gap-1 px-4 py-3 rounded-xl border text-left transition cursor-pointer ${
                    active
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800"
                  }`}
                >
                  <span className="text-xs font-extrabold">{opt.label}</span>
                  <span
                    className={`text-[11px] leading-snug ${
                      active ? "text-slate-300" : "text-slate-500"
                    }`}
                  >
                    {opt.desc}
                  </span>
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

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={showCommittee}
                onChange={(e) => setShowCommittee(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">কমিটি সেকশন দেখান</strong>
                <span className="text-[11px] text-slate-500">
                  ডিফল্ট বন্ধ — কমিটির নাম ও সদস্যদের নাম, পদবি ও ছবি (ফোন বা সভার বিবরণ নয়)
                </span>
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

            <label className="flex items-start gap-2.5 bg-white p-3 rounded-xl border border-slate-200 cursor-pointer sm:col-span-2">
              <input
                type="checkbox"
                checked={showResults}
                onChange={(e) => setShowResults(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 mt-0.5"
              />
              <span>
                <strong className="block text-slate-900">পরীক্ষার ফলাফল সেকশন</strong>
                <span className="text-[11px] text-slate-500">
                  ON থাকলে ওয়েবসাইটে প্রকাশিত পরীক্ষার ফলাফল শিক্ষার্থীর আইডি দিয়ে খুঁজে দেখা যাবে।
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

        {/* হিরো ক্যারোসেল / স্লাইডার (Hero Carousel — Part D) */}
        <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-800 flex items-center gap-1.5">
                <SlidersHorizontal className="w-4 h-4 text-emerald-600" />
                <span>হিরো ক্যারোসেল / স্লাইডার (ঐচ্ছিক)</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                এক বা একাধিক স্লাইড যোগ করলে হোম পেজের উপরের হিরো ব্যানার ক্যারোসেল হিসেবে চলবে। কোনো স্লাইড না থাকলে সাধারণ স্ট্যাটিক হিরো দেখাবে।
              </p>
            </div>
            <button
              type="button"
              onClick={handleAddHeroSlide}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>নতুন স্লাইড</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white p-3 rounded-xl border border-slate-200">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                স্লাইড ইফেক্ট (Preset)
              </label>
              <select
                value={heroEffect}
                onChange={(e) =>
                  setHeroEffect(normalizeHeroCarouselEffect(e.target.value))
                }
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold"
              >
                <option value="fade">Fade (মসৃণ ফেড)</option>
                <option value="slide">Slide (ডান-বাম স্লাইড)</option>
              </select>
            </div>

            <label className="flex items-center gap-2 cursor-pointer self-end pb-1.5">
              <input
                type="checkbox"
                checked={heroAutoplay}
                onChange={(e) => setHeroAutoplay(e.target.checked)}
                className="w-4 h-4 accent-emerald-600"
              />
              <span className="font-bold text-slate-700">
                অটোপ্লে চালু (Autoplay)
              </span>
            </label>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                স্লাইড ব্যবধান (২–১৫ সেকেন্ড)
              </label>
              <input
                type="number"
                min={2}
                max={15}
                value={heroIntervalSec}
                onChange={(e) =>
                  setHeroIntervalSec(normalizeHeroCarouselInterval(e.target.value))
                }
                disabled={!heroAutoplay}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs disabled:opacity-50"
              />
            </div>
          </div>

          {heroSlideError && (
            <p className="text-xs font-semibold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{heroSlideError}</span>
            </p>
          )}

          {heroSlides.length === 0 ? (
            <p className="text-xs text-slate-500">
              এখনো কোনো হিরো স্লাইড যোগ করা হয়নি।
            </p>
          ) : (
            <div className="space-y-3">
              {heroSlides.map((slide, idx) => (
                <div
                  key={`hero-slide-${idx}`}
                  className="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-800">
                      স্লাইড #{idx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveHeroSlide(idx, -1)}
                        className="p-1 rounded border border-slate-200 text-slate-600 disabled:opacity-40 cursor-pointer"
                        title="উপরে তুলুন"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === heroSlides.length - 1}
                        onClick={() => handleMoveHeroSlide(idx, 1)}
                        className="p-1 rounded border border-slate-200 text-slate-600 disabled:opacity-40 cursor-pointer"
                        title="নিচে নামান"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteHeroSlide(idx)}
                        className="p-1 rounded border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                        title="স্লাইড মুছুন"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        শিরোনাম *
                      </label>
                      <input
                        type="text"
                        value={slide.title}
                        onChange={(e) =>
                          handleUpdateHeroSlide(idx, { title: e.target.value })
                        }
                        placeholder="যেমন: ২০২৬ শিক্ষাবর্ষে ভর্তি চলছে"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        উপ-শিরোনাম (ঐচ্ছিক)
                      </label>
                      <input
                        type="text"
                        value={slide.subtitle || ""}
                        onChange={(e) =>
                          handleUpdateHeroSlide(idx, { subtitle: e.target.value })
                        }
                        placeholder="সংক্ষিপ্ত বিবরণ বা মূলমন্ত্র"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-bold text-slate-700">
                      ব্যাকগ্রাউন্ড ছবি (ঐচ্ছিক — না দিলে থিমের গ্রেডিয়েন্ট ব্যাকগ্রাউন্ড ব্যবহৃত হবে)
                    </label>
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                      <input
                        type="url"
                        value={slide.image_url || ""}
                        onChange={(e) =>
                          handleUpdateHeroSlide(idx, { image_url: e.target.value })
                        }
                        placeholder="https://... (খালি রাখলে টেক্সট-অনলি স্লাইড)"
                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                      />
                      <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer shrink-0">
                        {uploadingSlideIdx === idx ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {uploadingSlideIdx === idx ? "আপলোড হচ্ছে..." : "ছবি আপলোড"}
                        </span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/jpg,image/webp"
                          disabled={uploadingSlideIdx === idx}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadSlideImage(idx, f);
                            e.target.value = "";
                          }}
                          className="hidden"
                        />
                      </label>
                      {slide.image_url && (
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateHeroSlide(idx, { image_url: "" })
                          }
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 cursor-pointer shrink-0"
                          title="ছবি সরান"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {slide.image_url && slide.image_url.startsWith("https://") && (
                      <div className="pt-1">
                        <img
                          src={slide.image_url}
                          alt={slide.title || `Slide ${idx + 1}`}
                          className="h-20 w-36 object-cover rounded-lg border border-slate-200"
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        বাটন টেক্সট — CTA (ঐচ্ছিক)
                      </label>
                      <input
                        type="text"
                        value={slide.cta_label || ""}
                        onChange={(e) =>
                          handleUpdateHeroSlide(idx, { cta_label: e.target.value })
                        }
                        placeholder="যেমন: ভর্তি আবেদন করুন"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        বাটন লিংক (ঐচ্ছিক — /পাথ, #সেকশন বা https://...)
                      </label>
                      <input
                        type="text"
                        value={slide.cta_href || ""}
                        onChange={(e) =>
                          handleUpdateHeroSlide(idx, { cta_href: e.target.value })
                        }
                        placeholder="/admission অথবা #contact"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* পরিচালকদের বাণী (Leader Messages — FOLLOWUP107 Part C, max 2) */}
        <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-800 flex items-center gap-1.5">
                <Quote className="w-4 h-4 text-emerald-600" />
                <span>পরিচালকদের বাণী (মুহতামিম / নায়েবে মুহতামিম — সর্বোচ্চ ২টি)</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                ক্লাসিক লেআউটে হোমপেজে ছবি (বা নামের আদ্যক্ষর), পদবি ও বাণী প্রদর্শিত হবে। বাণী সাধারণ টেক্সট হিসেবে দেখানো হয়।
              </p>
            </div>
            {leaderMessages.length < MAX_LEADER_MESSAGES && (
              <button
                type="button"
                onClick={handleAddLeaderMessage}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>বাণী যোগ করুন</span>
              </button>
            )}
          </div>

          {leaderMessageError && (
            <p className="text-xs font-semibold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{leaderMessageError}</span>
            </p>
          )}

          {leaderMessages.length === 0 ? (
            <p className="text-xs text-slate-500">
              এখনো কোনো পরিচালকের বাণী যোগ করা হয়নি।
            </p>
          ) : (
            <div className="space-y-3">
              {leaderMessages.map((entry, idx) => (
                <div
                  key={`leader-msg-${idx}`}
                  className="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-800">
                      বাণী #{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleDeleteLeaderMessage(idx)}
                      className="p-1 rounded border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                      title="বাণী মুছুন"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        পদবি-লেবেল (আবশ্যক)
                      </label>
                      <input
                        type="text"
                        value={entry.role_label}
                        onChange={(e) =>
                          handleUpdateLeaderMessage(idx, { role_label: e.target.value })
                        }
                        placeholder="যেমন: মুহতামিমের বাণী"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">
                        নাম (আবশ্যক)
                      </label>
                      <input
                        type="text"
                        value={entry.name}
                        onChange={(e) =>
                          handleUpdateLeaderMessage(idx, { name: e.target.value })
                        }
                        placeholder="যেমন: মাওলানা আব্দুল্লাহ"
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      ছবি (ঐচ্ছিক — HTTPS লিংক দিন অথবা আপলোড করুন; না দিলে নামের আদ্যক্ষর দেখাবে)
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="url"
                        value={entry.photo_url || ""}
                        onChange={(e) =>
                          handleUpdateLeaderMessage(idx, { photo_url: e.target.value })
                        }
                        placeholder="https://example.com/leader.jpg"
                        className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                      />
                      <label className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs cursor-pointer shrink-0">
                        {uploadingLeaderIdx === idx ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>আপলোড হচ্ছে...</span>
                          </>
                        ) : (
                          <>
                            <Upload className="w-3.5 h-3.5" />
                            <span>ছবি আপলোড</span>
                          </>
                        )}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          disabled={uploadingLeaderIdx === idx}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadLeaderPhoto(idx, f);
                            e.currentTarget.value = "";
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      বাণী / বক্তব্য (সাধারণ টেক্সট — HTML নয়)
                    </label>
                    <textarea
                      rows={3}
                      value={entry.message}
                      onChange={(e) =>
                        handleUpdateLeaderMessage(idx, { message: e.target.value })
                      }
                      placeholder="পরিচালকের সংক্ষিপ্ত বাণী লিখুন..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* গুরুত্বপূর্ণ লিঙ্ক সমূহ (Important Links — FOLLOWUP107 Part E) */}
        <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-800 flex items-center gap-1.5">
                <Link2 className="w-4 h-4 text-emerald-600" />
                <span>গুরুত্বপূর্ণ লিঙ্ক সমূহ (ঐচ্ছিক)</span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                ক্লাসিক লেআউটে গুরুত্বপূর্ণ লিঙ্ক সেকশনে দেখাবে। শুধু নিরাপদ লিঙ্ক (https://, http://, /পাথ বা #সেকশন) গ্রহণযোগ্য।
              </p>
            </div>
            <button
              type="button"
              onClick={handleAddImportantLink}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>নতুন লিঙ্ক</span>
            </button>
          </div>

          {importantLinksError && (
            <p className="text-xs font-semibold text-rose-600 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{importantLinksError}</span>
            </p>
          )}

          {importantLinks.length === 0 ? (
            <p className="text-xs text-slate-500">
              এখনো কোনো গুরুত্বপূর্ণ লিঙ্ক যোগ করা হয়নি।
            </p>
          ) : (
            <div className="space-y-2">
              {importantLinks.map((item, idx) => (
                <div
                  key={`important-link-${idx}`}
                  className="bg-white rounded-xl border border-slate-200 p-3 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                >
                  <input
                    type="text"
                    value={item.label}
                    onChange={(e) =>
                      handleUpdateImportantLink(idx, { label: e.target.value })
                    }
                    placeholder="লিঙ্কের শিরোনাম (যেমন: বেফাকুল মাদারিসিল আরাবিয়া)"
                    className="sm:flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                  />
                  <input
                    type="text"
                    value={item.href}
                    onChange={(e) =>
                      handleUpdateImportantLink(idx, { href: e.target.value })
                    }
                    placeholder="https://... বা /admission"
                    className="sm:flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
                  />
                  <div className="flex items-center justify-end gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveImportantLink(idx, -1)}
                      className="p-1.5 rounded border border-slate-200 text-slate-600 disabled:opacity-40 cursor-pointer"
                      title="উপরে তুলুন"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === importantLinks.length - 1}
                      onClick={() => handleMoveImportantLink(idx, 1)}
                      className="p-1.5 rounded border border-slate-200 text-slate-600 disabled:opacity-40 cursor-pointer"
                      title="নিচে নামান"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteImportantLink(idx)}
                      className="p-1.5 rounded border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                      title="লিঙ্ক মুছুন"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* পেজসমূহ (Custom Pages — Part C & Part E) */}
        <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/80">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-slate-800 flex flex-wrap items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                পেজসমূহ (কাস্টম পেজ —{" "}
                {baseDomain
                  ? `${normalizedSlug || "slug"}.${baseDomain}/p/...`
                  : `/s/${normalizedSlug || "slug"}/p/...`}
                )
              </span>
              {pagesDirty && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                  অসংরক্ষিত পরিবর্তন — নিচে সংরক্ষণ করুন
                </span>
              )}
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

          <p className="text-[11px] font-medium text-amber-900 bg-amber-50 border border-amber-200/80 rounded-xl px-3 py-2">
            নির্দেশনা: নতুন পেজ যোগ বা সম্পাদনা করলে তা শুধু নিচের তালিকায় যুক্ত হয় — স্থায়ীভাবে ওয়েবসাইটে প্রকাশ করতে নিচের <strong>‘ওয়েবসাইট সেটিংস সংরক্ষণ করুন’</strong> বাটনে ক্লিক করুন।
          </p>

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

              <WebsitePageEditor
                value={pageBody}
                format={pageContentFormat}
                onChange={setPageBody}
                onFormatChange={setPageContentFormat}
              />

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
              {pages.map((p, idx) => {
                const pageLiveUrl = normalizedSlug
                  ? formatCustomPageUrl(normalizedSlug, p.slug)
                  : "";
                const isCopied = copiedPageSlug === p.slug;
                return (
                  <div
                    key={`${p.slug}-${idx}`}
                    className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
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
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {p.content_format === "html" ? "HTML" : "টেক্সট"}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {p.is_published && pageLiveUrl && (
                        <>
                          <a
                            href={pageLiveUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-bold text-emerald-800 transition"
                            title="পাবলিক পেজ খুলুন"
                          >
                            <span>খুলুন</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleCopyPageUrl(p.slug)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer transition"
                            title="পেজ লিংক কপি করুন"
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                <span className="text-emerald-700">কপি হয়েছে</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>কপি</span>
                              </>
                            )}
                          </button>
                        </>
                      )}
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
                );
              })}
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

        {/* Prominent inline feedback near Save button so users never miss confirmation */}
        {feedback && (
          <div
            role={feedback.type === "error" ? "alert" : "status"}
            className={`rounded-2xl px-4 py-3 text-xs font-bold border flex items-center gap-2 ${
              feedback.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-rose-50 border-rose-200 text-rose-900"
            }`}
          >
            {feedback.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div>
            {pagesDirty && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                <span>কাস্টম পেজে অসংরক্ষিত পরিবর্তন আছে — সেভ করুন</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Link
              href="/dashboard/settings"
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 font-bold hover:bg-slate-50"
            >
              সেটিংসে ফিরুন
            </Link>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 cursor-pointer shadow-xs"
            >
              {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{saving ? "সংরক্ষণ হচ্ছে..." : "ওয়েবসাইট সেটিংস সংরক্ষণ করুন"}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Dismissible floating toast notification visible at any scroll position */}
      {toastVisible && feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`fixed bottom-5 right-5 z-50 max-w-md rounded-2xl px-4 py-3 text-xs font-bold border shadow-xl flex items-start gap-2.5 ${
            feedback.type === "success"
              ? "bg-emerald-900 border-emerald-700 text-white"
              : "bg-rose-900 border-rose-700 text-white"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          )}
          <span className="flex-1 leading-relaxed">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setToastVisible(false)}
            aria-label="বন্ধ করুন"
            className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
