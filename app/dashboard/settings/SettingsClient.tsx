"use client";

import { useState, useRef, DragEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { 
  updateMadrasaDetails, 
  getSuggestedMadrasaPrefixAction, 
  checkPrefixAvailabilityAction 
} from "@/app/actions/tenant";
import { uploadImageAuto } from "@/lib/uploadHelper";
import { resolveMadrasaPrefix, resolveShowStudentIdPrefix } from "@/lib/madrasa-prefix";
import { setActiveMadrasaPrefix, setActiveShowStudentIdPrefix } from "@/lib/student-utils";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";
import { 
  Building2, MapPin, Phone, Mail, Upload, Loader2, CheckCircle, 
  AlertTriangle, Globe, FileImage, PenTool, Hash, Calendar, 
  Sparkles, HelpCircle, ExternalLink, X, ShieldCheck,
  Copy, Check, Info, Database, Fingerprint, SlidersHorizontal
} from "lucide-react";

interface Madrasa {
  id: string;
  name: string;
  prefix?: string;
  short_code?: string;
  show_student_id_prefix?: boolean;
  address?: string;
  contact_phone?: string;
  contact_email?: string;
  registration_no?: string;
  reg_no?: string;
  established_year?: string;
  principal_name?: string;
  principal_signature_url?: string;
  signature_url?: string;
  eiin_code?: string;
  slogan?: string;
  website?: string;
  logo_url?: string;
  weekend_days?: string[];
  default_monthly_fee?: number;
  default_khoraki_fee?: number;
  boarding_default_fund_id?: string;
  boarding_default_fund_name?: string;
  metadata?: any;
}

export default function SettingsClient({
  madrasa,
  initialLogoUrl,
  initialSignatureUrl,
  funds = [],
}: {
  madrasa: Madrasa;
  initialLogoUrl: string;
  initialSignatureUrl?: string;
  funds?: Array<{ id: string; name: string; code?: string }>;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [showApiGuide, setShowApiGuide] = useState(false);

  useUnsavedChangesGuard(isDirty, "madrasa-settings");

  // Form Fields
  const [name, setName] = useState(madrasa.name || "");
  const initialPrefix = resolveMadrasaPrefix(madrasa);
  const [prefix, setPrefix] = useState(initialPrefix);
  const [showStudentIdPrefix, setShowStudentIdPrefix] = useState<boolean>(
    resolveShowStudentIdPrefix(madrasa)
  );
  const [prefixStatus, setPrefixStatus] = useState<{ available?: boolean; message?: string; suggested?: string } | null>(null);
  const [isSuggestingPrefix, setIsSuggestingPrefix] = useState(false);
  const [establishedYear, setEstablishedYear] = useState(madrasa.established_year || "");
  const [principalName, setPrincipalName] = useState(madrasa.principal_name || "");
  const [registrationNo, setRegistrationNo] = useState(madrasa.registration_no || madrasa.reg_no || "");
  const [eiinCode, setEiinCode] = useState(madrasa.eiin_code || "");
  const [slogan, setSlogan] = useState(madrasa.slogan || "");
  const [address, setAddress] = useState(madrasa.address || "");
  const [phone, setPhone] = useState(madrasa.contact_phone || "");
  const [email, setEmail] = useState(madrasa.contact_email || "");
  const [website, setWebsite] = useState(madrasa.website || "");

  // B05 & B19: Admin-configurable Fee Defaults & Boarding Default Fund
  const [defaultMonthlyFee, setDefaultMonthlyFee] = useState<string>(
    String(madrasa.default_monthly_fee ?? madrasa.metadata?.default_monthly_fee ?? 1000),
  );
  const [defaultKhorakiFee, setDefaultKhorakiFee] = useState<string>(
    String(madrasa.default_khoraki_fee ?? madrasa.metadata?.default_khoraki_fee ?? 2000),
  );
  const [boardingDefaultFundId, setBoardingDefaultFundId] = useState<string>(
    madrasa.boarding_default_fund_id ||
      madrasa.metadata?.boarding_default_fund_id ||
      "fund-general",
  );

  // Student ID Year Format State
  const initialIdYearFormat =
    madrasa.metadata?.id_year_format ||
    (madrasa as any).id_year_format ||
    "hijri";
  const [idYearFormat, setIdYearFormat] = useState<"hijri" | "gregorian" | "auto">(initialIdYearFormat);

  // Weekly Holidays State
  const initialWeekend = Array.isArray(madrasa.weekend_days) && madrasa.weekend_days.length > 0
    ? madrasa.weekend_days
    : (Array.isArray(madrasa.metadata?.weekend_days) && madrasa.metadata?.weekend_days.length > 0
      ? madrasa.metadata.weekend_days
      : ["Friday"]);
  const [weekendDays, setWeekendDays] = useState<string[]>(initialWeekend);

  // Logo States
  const [logoMethod, setLogoMethod] = useState<"file" | "url">("file");
  const [logoPreview, setLogoPreview] = useState<string | null>(initialLogoUrl || null);
  const [selectedLogoFile, setSelectedLogoFile] = useState<File | null>(null);
  const [logoUrl, setLogoUrl] = useState(initialLogoUrl && initialLogoUrl.startsWith("http") ? initialLogoUrl : "");
  const [logoDragActive, setLogoDragActive] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [logoProvider, setLogoProvider] = useState<string>("");
  const logoInputRef = useRef<HTMLInputElement>(null);

  // Signature States
  const [sigMethod, setSigMethod] = useState<"file" | "url">("file");
  const [signaturePreview, setSignaturePreview] = useState<string | null>(initialSignatureUrl || null);
  const [selectedSigFile, setSelectedSigFile] = useState<File | null>(null);
  const [signatureUrl, setSignatureUrl] = useState(initialSignatureUrl && initialSignatureUrl.startsWith("http") ? initialSignatureUrl : "");
  const [sigDragActive, setSigDragActive] = useState(false);
  const [uploadingSig, setUploadingSig] = useState(false);
  const [sigProvider, setSigProvider] = useState<string>("");
  const sigInputRef = useRef<HTMLInputElement>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyToClipboard = (text: string, key: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    }
  };

  const handlePrefixChange = async (val: string) => {
    const clean = val.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
    setPrefix(clean);
    if (clean.length >= 2) {
      try {
        const res = await checkPrefixAvailabilityAction(clean, madrasa.id);
        setPrefixStatus(res);
      } catch {
        setPrefixStatus(null);
      }
    } else {
      setPrefixStatus(null);
    }
  };

  const handleAutoSuggestPrefix = async () => {
    setIsSuggestingPrefix(true);
    try {
      const res = await getSuggestedMadrasaPrefixAction(name, madrasa.id);
      if (res?.prefix) {
        setPrefix(res.prefix);
        const avail = await checkPrefixAvailabilityAction(res.prefix, madrasa.id);
        setPrefixStatus(avail);
      }
    } catch (e) {
      console.warn("Suggest prefix err:", e);
    } finally {
      setIsSuggestingPrefix(false);
    }
  };

  // Helper for Google Drive and direct links
  const normalizeImageUrl = (url: string): string => {
    const trimmed = url.trim();
    if (!trimmed) return "";
    
    // Google Drive direct link converter
    if (trimmed.includes("drive.google.com")) {
      const fileDMatch = trimmed.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const idMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
      const dMatch = trimmed.match(/\/d\/([a-zA-Z0-9_-]+)/);
      const fileId = (fileDMatch && fileDMatch[1]) || (idMatch && idMatch[1]) || (dMatch && dMatch[1]);
      if (fileId) {
        return `https://drive.google.com/uc?export=download&id=${fileId}`;
      }
    }
    return trimmed;
  };

  // Logo handlers
  const handleLogoUrlChange = (val: string) => {
    setLogoUrl(val);
    if (val.trim()) {
      setLogoPreview(normalizeImageUrl(val));
    } else {
      setLogoPreview(initialLogoUrl || null);
    }
  };

  const handleLogoDrag = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setLogoDragActive(true);
    } else if (e.type === "dragleave") {
      setLogoDragActive(false);
    }
  };

  const processLogoFile = async (file: File) => {
    if (!file) return;
    if (file.type.includes("svg") || file.name.toLowerCase().endsWith(".svg")) {
      setError("SVG দেওয়া যাবে না, PNG/WebP দিন।");
      return;
    }
    if (file.type.startsWith("image/")) {
      const prevPreview = logoPreview;
      setSelectedLogoFile(file);
      const reader = new FileReader();
      reader.onload = () => {
        setLogoPreview(reader.result as string);
      };
      reader.readAsDataURL(file);

      setUploadingLogo(true);
      setError("");
      try {
        const res = await uploadImageAuto(file, "logo");
        if (res.success && res.url) {
          setLogoUrl(res.url);
          setLogoPreview(res.url);
          setLogoProvider(res.provider || "r2");
          const providerLabel =
            res.provider === "r2"
              ? "Cloudflare R2"
              : res.provider === "Catbox" || res.provider === "catbox.moe"
                ? "Catbox"
                : res.provider === "iili.io"
                  ? "iili.io"
                  : "ক্লাউড সিডিএন";
          setMessage(`লোগোটি সফলভাবে ক্লাউডে (${providerLabel}) আপলোড হয়েছে এবং লিংক যোগ হয়েছে!`);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("madrasa-logo-updated", { detail: { logoUrl: res.url } }));
          }
        } else {
          setLogoProvider("");
          setLogoPreview(prevPreview);
          setSelectedLogoFile(null);
          setError(res.error || "লোগো আপলোড করা যায়নি। অনুগ্রহ করে বৈধ PNG/WebP ছবি দিন।");
        }
      } catch (err: any) {
        console.warn("Auto logo upload err:", err);
        setLogoPreview(prevPreview);
        setSelectedLogoFile(null);
        setError(err?.message || "লোগো আপলোড করতে সমস্যা হয়েছে।");
      } finally {
        setUploadingLogo(false);
      }
    } else {
      setError("অনুগ্রহ করে একটি বৈধ ছবি ফাইল (.png, .jpg, .jpeg, .webp) নির্বাচন করুন।");
    }
  };

  const handleLogoDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setLogoDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processLogoFile(e.dataTransfer.files[0]);
    }
  };

  // Signature handlers
  const handleSignatureUrlChange = (val: string) => {
    setSignatureUrl(val);
    if (val.trim()) {
      setSignaturePreview(normalizeImageUrl(val));
    } else {
      setSignaturePreview(initialSignatureUrl || null);
    }
  };

  const handleSigDrag = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setSigDragActive(true);
    } else if (e.type === "dragleave") {
      setSigDragActive(false);
    }
  };

  const processSigFile = async (file: File) => {
    if (!file) return;
    if (file.type.includes("svg") || file.name.toLowerCase().endsWith(".svg")) {
      setError("SVG দেওয়া যাবে না, PNG/WebP দিন।");
      return;
    }
    if (file.type.startsWith("image/")) {
      const prevPreview = signaturePreview;
      setSelectedSigFile(file);
      const reader = new FileReader();
      reader.onload = () => {
        setSignaturePreview(reader.result as string);
      };
      reader.readAsDataURL(file);

      setUploadingSig(true);
      setError("");
      try {
        const res = await uploadImageAuto(file, "signature");
        if (res.success && res.url) {
          setSignatureUrl(res.url);
          setSignaturePreview(res.url);
          setSigProvider(res.provider || "r2");
          const providerLabel =
            res.provider === "r2"
              ? "Cloudflare R2"
              : res.provider === "Catbox" || res.provider === "catbox.moe"
                ? "Catbox"
                : res.provider === "iili.io"
                  ? "iili.io"
                  : "ক্লাউড সিডিএন";
          setMessage(`স্বাক্ষরটি সফলভাবে ক্লাউডে (${providerLabel}) আপলোড হয়েছে এবং লিংক যোগ হয়েছে!`);
        } else {
          setSigProvider("");
          setSignaturePreview(prevPreview);
          setSelectedSigFile(null);
          setError(res.error || "স্বাক্ষর আপলোড করা যায়নি। অনুগ্রহ করে বৈধ PNG/WebP ছবি দিন।");
        }
      } catch (err: any) {
        console.warn("Auto sig upload err:", err);
        setSignaturePreview(prevPreview);
        setSelectedSigFile(null);
        setError(err?.message || "স্বাক্ষর আপলোড করতে সমস্যা হয়েছে।");
      } finally {
        setUploadingSig(false);
      }
    } else {
      setError("স্বাক্ষরের জন্য অনুগ্রহ করে একটি বৈধ PNG, JPG বা WebP ছবি নির্বাচন করুন।");
    }
  };

  const handleSigDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setSigDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      processSigFile(e.dataTransfer.files[0]);
    }
  };

  const clearSignature = () => {
    setSelectedSigFile(null);
    setSignatureUrl("");
    setSignaturePreview(null);
    setSigProvider("");
  };

  const clearLogo = () => {
    setSelectedLogoFile(null);
    setLogoUrl("");
    setLogoPreview(null);
    setLogoProvider("");
  };

  // Submit Handler
  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setMessage("");
    setError("");

    try {
      // 1. Ensure logo image is uploaded to cloud CDN first if a file was selected
      let currentLogoUrl = logoUrl.trim();
      if (selectedLogoFile && !currentLogoUrl) {
        setUploadingLogo(true);
        try {
          const res = await uploadImageAuto(selectedLogoFile, "logo");
          if (res.success && res.url) {
            currentLogoUrl = res.url;
            setLogoUrl(res.url);
          }
        } catch {
          // ignore error and proceed
        } finally {
          setUploadingLogo(false);
        }
      }

      // 2. Ensure signature image is uploaded to cloud CDN first if a file was selected
      let currentSigUrl = signatureUrl.trim();
      if (selectedSigFile && !currentSigUrl) {
        setUploadingSig(true);
        try {
          const res = await uploadImageAuto(selectedSigFile, "signature");
          if (res.success && res.url) {
            currentSigUrl = res.url;
            setSignatureUrl(res.url);
          }
        } catch {
          // ignore error and proceed
        } finally {
          setUploadingSig(false);
        }
      }

      const formData = new FormData();
      formData.append("name", name);
      formData.append("prefix", prefix);
      formData.append("showStudentIdPrefix", showStudentIdPrefix ? "true" : "false");
      formData.append("establishedYear", establishedYear);
      formData.append("principalName", principalName);
      formData.append("registrationNo", registrationNo);
      formData.append("eiinCode", eiinCode);
      formData.append("slogan", slogan);
      formData.append("address", address);
      formData.append("phone", phone);
      formData.append("email", email);
      formData.append("website", website);
      formData.append("idYearFormat", idYearFormat);
      formData.append("weekendDays", JSON.stringify(weekendDays));
      formData.append("defaultMonthlyFee", defaultMonthlyFee);
      formData.append("defaultKhorakiFee", defaultKhorakiFee);
      formData.append("boardingDefaultFundId", boardingDefaultFundId);
      const selectedBoardingFund = funds.find((f) => f.id === boardingDefaultFundId);
      formData.append(
        "boardingDefaultFundName",
        selectedBoardingFund?.name ||
          (boardingDefaultFundId === "fund-lillah"
            ? "লিল্লাহ বোর্ডিং ফান্ড (Lillah Fund)"
            : "সাধারণ ফান্ড (General Fund)"),
      );

      // Logo handling: prefer lightweight URL to avoid server action body overflow
      if (currentLogoUrl) {
        formData.append("logoUrl", normalizeImageUrl(currentLogoUrl));
      } else if (logoMethod === "file" && selectedLogoFile) {
        formData.append("logo", selectedLogoFile);
      } else if (logoUrl.trim()) {
        formData.append("logoUrl", normalizeImageUrl(logoUrl));
      }

      // Signature handling: prefer lightweight URL
      if (currentSigUrl) {
        formData.append("signatureUrl", normalizeImageUrl(currentSigUrl));
      } else if (sigMethod === "file" && selectedSigFile) {
        formData.append("signature", selectedSigFile);
      } else if (signatureUrl.trim()) {
        formData.append("signatureUrl", normalizeImageUrl(signatureUrl));
      }

      const response = await updateMadrasaDetails(formData);

      if (response?.error) {
        setError(response.error);
      } else if (response?.success) {
        setIsDirty(false);
        setActiveShowStudentIdPrefix(showStudentIdPrefix);
        setActiveMadrasaPrefix(showStudentIdPrefix ? (response.prefix || prefix) : "");
        setMessage(response.message || "মাদরাসার তথ্য ও স্বাক্ষর সফলভাবে আপডেট করা হয়েছে।");
        setSelectedLogoFile(null);
        setSelectedSigFile(null);
        if (typeof window !== "undefined" && (currentLogoUrl || logoUrl)) {
          window.dispatchEvent(
            new CustomEvent("madrasa-logo-updated", {
              detail: { logoUrl: currentLogoUrl || logoUrl },
            })
          );
        }
        router.refresh();
      }
    } catch (err: any) {
      console.error("Settings save error:", err);
      const errTxt = err?.message || "";
      if (errTxt.includes("fetch") || errTxt.includes("Failed to fetch")) {
        setError("নেটওয়ার্ক ড্রপ বা ব্রাউজার বিচ্ছিন্নতার কারণে ডাটা পাঠানো যায়নি। অনুগ্রহ করে সংযোগ চেক করে আবার চেষ্টা করুন। (প্রয়োজনে ছবি তুলে বা Catbox/iili.io লিংক দিয়ে চেষ্টা করুন)");
      } else {
        setError(errTxt || "একটি আকস্মিক সমস্যা দেখা দিয়েছে। আবার চেষ্টা করুন।");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-800">মাদরাসা সেটিংস ও প্রাতিষ্ঠানিক তথ্য</h1>
            <span className="bg-emerald-50 text-emerald-700 text-xs px-2.5 py-0.5 rounded-full font-medium border border-emerald-200">
              অফিসিয়াল প্রোফাইল
            </span>
          </div>
          <p className="text-slate-500 text-sm mt-1">
            মাদরাসার নাম, স্থাপিত সাল, মুহতামিম, স্বাক্ষর, রেজিস্ট্রেশন নম্বর এবং প্রাতিষ্ঠানিক বিবরণ পরিবর্তন ও আপডেট করুন
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            href="/dashboard/settings/website"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-xl border border-sky-200/80 transition shadow-xs"
          >
            <Globe className="w-4 h-4 text-sky-600" />
            <span>ওয়েবসাইট</span>
          </Link>

          <Link
            href="/dashboard/settings/backup"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-xl border border-emerald-200/80 transition shadow-xs"
          >
            <Database className="w-4 h-4 text-emerald-600" />
            <span>ডাটা ব্যাকআপ ও রিস্টোর</span>
          </Link>

          <Link
            href="/dashboard/settings/menu-customizer"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-xl border border-teal-200/80 transition shadow-xs"
          >
            <SlidersHorizontal className="w-4 h-4 text-teal-600" />
            <span>মেনু কাস্টমাইজ</span>
          </Link>

          <Link
            href="/dashboard/settings/ai"
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-violet-700 bg-violet-50 hover:bg-violet-100 rounded-xl border border-violet-200/80 transition shadow-xs"
          >
            <Sparkles className="w-4 h-4 text-violet-600" />
            <span>AI সেটিংস</span>
          </Link>

          <button
            type="button"
            onClick={() => setShowApiGuide(!showApiGuide)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-xl border border-indigo-200/70 transition shrink-0"
          >
            <HelpCircle className="w-4 h-4" />
            {showApiGuide ? "গাইড বন্ধ করুন" : "ইমেজ হোস্ট গাইড"}
          </button>
        </div>
      </div>

      {/* External Image Host / API Helper Banner */}
      {showApiGuide && (
        <div className="bg-gradient-to-r from-indigo-900 to-slate-900 text-white p-6 rounded-2xl shadow-lg border border-indigo-800 relative animate-fadeIn">
          <button
            onClick={() => setShowApiGuide(false)}
            className="absolute top-4 right-4 text-slate-400 hover:text-white p-1 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
          
          <div className="flex items-start gap-4">
            <div className="p-3 bg-indigo-500/20 rounded-xl border border-indigo-400/30 text-indigo-300 shrink-0 mt-0.5">
              <Globe className="w-6 h-6" />
            </div>
            <div className="space-y-3">
              <h3 className="text-base font-bold text-indigo-100 flex items-center gap-2">
                ছবি ও স্বাক্ষরের জন্য Catbox.moe / iili.io / ImgBB ব্যবহারের নিয়ম
              </h3>
              <p className="text-sm text-indigo-200 leading-relaxed max-w-3xl">
                আপনি সরাসরি আপনার ডিভাইস থেকে ছবি/স্বাক্ষর আপলোড করতে পারেন (যা স্বয়ংক্রিয়ভাবে সুপারবেজ ক্লাউডে নিরাপদ থাকবে)। অথবা আপনি চাইলে যেকোনো ফ্রি ইমেজ হোস্টিং সার্ভিস যেমন <strong>Catbox.moe</strong>, <strong>iili.io</strong> বা <strong>ImgBB</strong> থেকে পাওয়া ডিরেক্ট পার্মানেন্ট লিংক কপি করে নিচে <em>&quot;CDN/ড্রাইভ লিংক&quot;</em> অপশনে পেস্ট করতে পারেন:
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
                <a
                  href="https://catbox.moe"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between p-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 transition text-xs text-white"
                >
                  <span className="font-semibold">Catbox.moe</span>
                  <span className="text-slate-300 flex items-center gap-1">ভিজিট করুন <ExternalLink className="w-3 h-3" /></span>
                </a>
                <a
                  href="https://iili.io"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between p-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 transition text-xs text-white"
                >
                  <span className="font-semibold">iili.io (Freeimage)</span>
                  <span className="text-slate-300 flex items-center gap-1">ভিজিট করুন <ExternalLink className="w-3 h-3" /></span>
                </a>
                <a
                  href="https://imgbb.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between p-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 transition text-xs text-white"
                >
                  <span className="font-semibold">ImgBB.com</span>
                  <span className="text-slate-300 flex items-center gap-1">ভিজিট করুন <ExternalLink className="w-3 h-3" /></span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* Left Column (5 Cols) - Live Official Card & Stamp Preview */}
        <div className="lg:col-span-4 space-y-5 lg:sticky lg:top-6">
          
          {/* Institutional Identity Card */}
          <div className="bg-white p-6 rounded-2xl border border-slate-200/80 shadow-sm relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-2 bg-gradient-to-r from-emerald-600 via-teal-500 to-indigo-600"></div>
            
            <div className="text-center pt-2">
              <div className="relative w-24 h-24 mx-auto bg-slate-50 rounded-full border-2 border-emerald-500/80 flex items-center justify-center overflow-hidden mb-3 shadow-md group">
                {logoPreview ? (
                  <img
                    src={logoPreview}
                    alt="Madrasa Logo"
                    onError={() => setLogoPreview(null)}
                    ref={(el) => {
                      if (el && el.complete && el.naturalWidth === 0) {
                        setLogoPreview(null);
                      }
                    }}
                    className="w-full h-full object-cover rounded-full"
                  />
                ) : (
                  <Building2 className="w-10 h-10 text-slate-300" />
                )}
              </div>

              <h2 className="text-lg font-bold text-slate-800 line-clamp-2 px-1">
                {name || "মাদরাসার নাম"}
              </h2>

              {slogan && (
                <p className="text-xs text-emerald-700 font-medium italic mt-1 bg-emerald-50/70 px-3 py-1 rounded-full inline-block border border-emerald-100/60">
                  &ldquo;{slogan}&rdquo;
                </p>
              )}

              {/* Badges: Est & Reg */}
              <div className="flex flex-wrap items-center justify-center gap-2 mt-3 text-xs">
                {establishedYear && (
                  <span className="bg-slate-100 text-slate-700 font-medium px-2.5 py-1 rounded-lg border border-slate-200/60 flex items-center gap-1">
                    <Calendar className="w-3 h-3 text-slate-500" />
                    স্থাপিতঃ {establishedYear}
                  </span>
                )}
                {registrationNo && (
                  <span className="bg-indigo-50 text-indigo-700 font-medium px-2.5 py-1 rounded-lg border border-indigo-100 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3 text-indigo-500" />
                    রেজিস্ট্রেশনঃ {registrationNo}
                  </span>
                )}
              </div>
            </div>

            <div className="w-full border-t border-slate-100 my-4"></div>

            {/* Principal & Signature Stamp Preview Box */}
            <div className="bg-slate-50/80 p-3.5 rounded-xl border border-slate-200/70 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span className="flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5 text-indigo-600" />
                  মুহতামিম ও স্বাক্ষর প্রিভিউ
                </span>
                <span className="text-[10px] text-slate-400 uppercase tracking-wider font-mono">Official</span>
              </div>

              <div className="bg-white p-3 rounded-lg border border-slate-200 text-center relative flex flex-col items-center justify-center min-h-[90px] shadow-sm">
                {signaturePreview ? (
                  <div className="relative w-full h-16 flex items-center justify-center">
                    <img
                      src={signaturePreview}
                      alt="Principal Signature"
                      onError={() => setSignaturePreview(null)}
                      ref={(el) => {
                        if (el && el.complete && el.naturalWidth === 0) {
                          setSignaturePreview(null);
                        }
                      }}
                      className="max-h-full max-w-[200px] object-contain drop-shadow-sm"
                    />
                  </div>
                ) : (
                  <div className="py-2 text-slate-300 flex flex-col items-center justify-center text-xs">
                    <PenTool className="w-5 h-5 mb-1 opacity-40" />
                    <span>স্বাক্ষর যুক্ত করা হয়নি</span>
                  </div>
                )}
                
                <div className="w-36 border-t border-dashed border-slate-400 mt-1 pt-1">
                  <p className="text-xs font-bold text-slate-800">
                    {principalName || "মুহতামিম / প্রিন্সিপাল"}
                  </p>
                  <p className="text-[10px] text-slate-500 font-medium">মুহতামিম / প্রধান শিক্ষক</p>
                </div>
              </div>
            </div>

            {/* Details list */}
            <div className="mt-4 space-y-2.5 text-xs text-slate-600">
              {eiinCode && (
                <div className="flex items-center gap-2">
                  <Hash className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>EIIN / মাদরাসা কোড: <strong>{eiinCode}</strong></span>
                </div>
              )}
              <div className="flex items-start gap-2">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                <span className="line-clamp-2">{address || "ঠিকানা যুক্ত করা হয়নি"}</span>
              </div>
              <div className="flex items-center gap-2">
                <Phone className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span>{phone || "ফোন যুক্ত করা হয়নি"}</span>
              </div>
              {email && (
                <div className="flex items-center gap-2">
                  <Mail className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{email}</span>
                </div>
              )}
              {website && (
                <div className="flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate text-indigo-600">{website}</span>
                </div>
              )}
            </div>
          </div>

          {/* Quick Notice card */}
          <div className="bg-amber-50/70 border border-amber-200/80 p-4 rounded-2xl text-xs text-amber-900 space-y-1.5">
            <p className="font-semibold flex items-center gap-1.5 text-amber-800">
              <Sparkles className="w-4 h-4 text-amber-600" />
              স্বয়ংক্রিয় সংযুক্তি:
            </p>
            <p className="text-amber-800/90 leading-relaxed">
              এখানে দেওয়া মুহতামিমের নাম, স্বাক্ষর, রেজিস্ট্রেশন নম্বর ও স্থাপিত সাল স্বয়ংক্রিয়ভাবে প্রশংসা পত্র (Certificate), প্রবেশপত্র (Admit Card), পরীক্ষার রেজাল্ট কার্ড এবং রসিদে প্রিন্ট হবে।
            </p>
          </div>

        </div>

        {/* Right Column (8 Cols) - Main Form */}
        <div className="lg:col-span-8">
          <div className="bg-white p-6 sm:p-8 rounded-2xl border border-slate-200/80 shadow-sm">
            
            {message && (
              <div className="mb-6 p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl flex items-center gap-3 animate-fadeIn">
                <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                <p className="text-sm font-medium">{message}</p>
              </div>
            )}
            
            {error && (
              <div className="mb-6 p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-center gap-3 animate-fadeIn">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                <p className="text-sm font-medium">{error}</p>
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              onChange={() => setIsDirty(true)}
              onInput={() => setIsDirty(true)}
              className="space-y-7"
            >
              
              {/* Section 1: Basic Information */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                  <Building2 className="w-4 h-4 text-emerald-600" />
                  <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                    ১. মাদরাসার প্রাথমিক বিবরণ
                  </h2>
                </div>

                {/* Madrasa Name */}
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                    মাদরাসার পূর্ণ নাম <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                      <Building2 className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                      placeholder="উদা: জামিয়া ইসলামিয়া দারুল উলুম"
                    />
                  </div>
                </div>

                {/* Madrasa Prefix Configuration Card */}
                <div className="bg-gradient-to-r from-emerald-50/70 via-teal-50/50 to-slate-50 dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900 p-4 rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Fingerprint className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                      <label className="text-xs font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wider">
                        মাদ্রাসা প্রিফিক্স কোড (Unique Prefix) <span className="text-red-500">*</span>
                      </label>
                    </div>
                    <button
                      type="button"
                      disabled={isSuggestingPrefix || !name}
                      onClick={handleAutoSuggestPrefix}
                      className="text-xs font-medium text-emerald-800 dark:text-emerald-300 hover:text-emerald-900 dark:hover:text-emerald-200 bg-white dark:bg-slate-800 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-700 px-2.5 py-1 rounded-lg flex items-center gap-1.5 shadow-sm transition disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      {isSuggestingPrefix ? "সাজেস্ট হচ্ছে..." : "স্বয়ংক্রিয় সাজেস্ট"}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="relative w-36">
                      <input
                        type="text"
                        required
                        maxLength={4}
                        value={prefix}
                        onChange={(e) => handlePrefixChange(e.target.value)}
                        className="w-full text-center font-mono text-base font-bold tracking-wider uppercase px-3 py-2 bg-white dark:bg-slate-950 border-2 border-emerald-300 dark:border-emerald-700 rounded-xl text-emerald-900 dark:text-emerald-300 focus:ring-2 focus:ring-emerald-500 focus:outline-none shadow-sm"
                        placeholder="QM"
                      />
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 bg-white/80 dark:bg-slate-900/90 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
                      <span className="text-slate-500 dark:text-slate-400">আইডি ফরম্যাট প্রিভিউ:</span>
                      <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-900/60 px-2 py-0.5 rounded">
                        {showStudentIdPrefix ? `${prefix || "QM"}-480001` : "480001"}
                      </span>
                    </div>
                  </div>

                  {/* Display toggle: ছাত্র আইডিতে মাদ্রাসার prefix দেখাবে */}
                  <div className="bg-white/90 dark:bg-slate-900/90 border border-emerald-200/80 dark:border-emerald-800/60 rounded-xl p-3 space-y-1.5">
                    <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                      <div className="space-y-0.5">
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block">
                          ছাত্র আইডিতে মাদ্রাসার prefix দেখাবে
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 block leading-snug">
                          চালু থাকলে <strong className="font-mono text-emerald-700 dark:text-emerald-300">{prefix || "QM"}-480001</strong> এবং বন্ধ থাকলে শুধু নম্বর <strong className="font-mono text-slate-700 dark:text-slate-200">480001</strong> দেখাবে।
                        </span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={showStudentIdPrefix}
                        aria-label="ছাত্র আইডিতে মাদ্রাসার prefix দেখাবে"
                        onClick={() => {
                          setShowStudentIdPrefix((prev) => !prev);
                          setIsDirty(true);
                        }}
                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                          showStudentIdPrefix ? "bg-emerald-600" : "bg-slate-300 dark:bg-slate-700"
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                            showStudentIdPrefix ? "translate-x-5" : "translate-x-0.5"
                          }`}
                        />
                      </button>
                    </label>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed pt-1 border-t border-slate-100 dark:border-slate-800">
                      নোট: এটি বন্ধ করলে শুধুমাত্র প্রদর্শনে শুধু নম্বর দেখানো হবে — সংরক্ষিত prefix কোড কখনো মোছা বা বদলানো হবে না এবং পুরনো আইডি কার্ড, সার্টিফিকেট, রসিদ বা পোর্টাল লগইন আগের মতোই কার্যকর থাকবে।
                    </p>
                  </div>

                  {prefixStatus && (
                    <div className={`text-xs font-medium flex items-center gap-1.5 ${prefixStatus.available ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
                      {prefixStatus.available ? (
                        <CheckCircle className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      )}
                      <span>{prefixStatus.message}</span>
                      {prefixStatus.suggested && (
                        <button
                          type="button"
                          onClick={() => handlePrefixChange(prefixStatus.suggested!)}
                          className="ml-2 underline font-bold"
                        >
                          ব্যবহার করুন ({prefixStatus.suggested})
                        </button>
                      )}
                    </div>
                  )}

                  <div className="text-xs text-slate-600 dark:text-slate-300 bg-emerald-50/50 dark:bg-emerald-950/40 border border-emerald-100 dark:border-emerald-800/50 rounded-xl p-3 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-emerald-950 dark:text-emerald-200 text-xs">
                      <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>স্বতন্ত্র প্রাতিষ্ঠানিক প্রিফিক্স কোড</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      এটি আপনার মাদরাসার প্রতিটি শিক্ষার্থীর স্বয়ংক্রিয় পরিচিতি কোড (ID) তৈরিতে ব্যবহৃত হয়। শিক্ষার্থী ও অভিভাবকগণ সরাসরি আইডি নম্বর (যেমন: <strong className="font-mono text-emerald-800 dark:text-emerald-300">{showStudentIdPrefix ? `${prefix || "QM"}-${idYearFormat === "gregorian" ? "26" : "48"}0001` : `${idYearFormat === "gregorian" ? "26" : "48"}0001`}</strong>) কিংবা হাইফেন ব্যতীতও পোর্টালে অনায়াসে লগইন করতে পারবেন।
                    </p>
                  </div>
                </div>

                {/* Student ID Year Format Card */}
                <div className="bg-slate-50 dark:bg-slate-900/80 p-4 rounded-xl border border-slate-200/90 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      <label className="text-xs font-bold text-slate-800 dark:text-slate-100 uppercase tracking-wider">
                        স্টুডেন্ট আইডি বর্ষ নির্ধারণ পদ্ধতি (Student ID Year Format)
                      </label>
                    </div>
                    <div className="text-[11px] font-mono font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-100/80 dark:bg-emerald-950/70 px-2.5 py-0.5 rounded-lg border border-emerald-200 dark:border-emerald-800 shrink-0">
                      লাইভ প্রিভিউ: {showStudentIdPrefix ? `${prefix || "QM"}-${idYearFormat === "gregorian" ? "26" : "48"}0001` : `${idYearFormat === "gregorian" ? "26" : "48"}0001`}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    {/* Option 1: Hijri */}
                    <label
                      className={`relative flex flex-col p-3 rounded-xl border cursor-pointer transition ${
                        idYearFormat === "hijri"
                          ? "bg-emerald-50/80 dark:bg-emerald-950/50 border-emerald-500 ring-1 ring-emerald-500 text-emerald-950 dark:text-emerald-100"
                          : "bg-white dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      <input
                        type="radio"
                        name="idYearFormat"
                        value="hijri"
                        checked={idYearFormat === "hijri"}
                        onChange={() => setIdYearFormat("hijri")}
                        className="sr-only"
                      />
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold flex items-center gap-1.5">
                          <span>🌙 হিজরি সন (ডিফল্ট)</span>
                        </span>
                        {idYearFormat === "hijri" && (
                          <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                        যেমন: ১৪৪৮ হিজরির জন্য <strong className="text-slate-700 dark:text-slate-200">{prefix || "QM"}-480001</strong> (কওমি শাওয়াল-টু-শাবান সেশনের জন্য আদর্শ)।
                      </p>
                    </label>

                    {/* Option 2: Gregorian / English */}
                    <label
                      className={`relative flex flex-col p-3 rounded-xl border cursor-pointer transition ${
                        idYearFormat === "gregorian"
                          ? "bg-emerald-50/80 dark:bg-emerald-950/50 border-emerald-500 ring-1 ring-emerald-500 text-emerald-950 dark:text-emerald-100"
                          : "bg-white dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      <input
                        type="radio"
                        name="idYearFormat"
                        value="gregorian"
                        checked={idYearFormat === "gregorian"}
                        onChange={() => setIdYearFormat("gregorian")}
                        className="sr-only"
                      />
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold flex items-center gap-1.5">
                          <span>📅 ইংরেজি / খ্রিষ্টাব্দ</span>
                        </span>
                        {idYearFormat === "gregorian" && (
                          <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                        যেমন: ২০২৬ সনের জন্য <strong className="text-slate-700 dark:text-slate-200">{prefix || "QM"}-260001</strong> (জানুয়ারি-ডিসেম্বর সেশনের জন্য আদর্শ)।
                      </p>
                    </label>

                    {/* Option 3: Auto */}
                    <label
                      className={`relative flex flex-col p-3 rounded-xl border cursor-pointer transition ${
                        idYearFormat === "auto"
                          ? "bg-emerald-50/80 dark:bg-emerald-950/50 border-emerald-500 ring-1 ring-emerald-500 text-emerald-950 dark:text-emerald-100"
                          : "bg-white dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 text-slate-700 dark:text-slate-200"
                      }`}
                    >
                      <input
                        type="radio"
                        name="idYearFormat"
                        value="auto"
                        checked={idYearFormat === "auto"}
                        onChange={() => setIdYearFormat("auto")}
                        className="sr-only"
                      />
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-bold flex items-center gap-1.5">
                          <span>⚙️ সেশন অনুযায়ী স্বয়ংক্রিয়</span>
                        </span>
                        {idYearFormat === "auto" && (
                          <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                        সক্রিয় শিক্ষাবর্ষের নাম অনুযায়ী স্বয়ংক্রিয়ভাবে হিজরি বা ইংরেজি সন নির্ধারণ করবে।
                      </p>
                    </label>
                  </div>
                </div>

                {/* Grid: Established Year & Registration No */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                      স্থাপিতঃ (Est. Year)
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Calendar className="w-4 h-4" />
                      </div>
                      <input
                        type="text"
                        value={establishedYear}
                        onChange={(e) => setEstablishedYear(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                        placeholder="উদা: ১৯৯৫ অথবা 1995"
                      />
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">মাদরাসা প্রতিষ্ঠার সাল</p>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                      রেজিস্ট্রেশন নম্বর (Reg No.)
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <ShieldCheck className="w-4 h-4" />
                      </div>
                      <input
                        type="text"
                        value={registrationNo}
                        onChange={(e) => setRegistrationNo(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                        placeholder="উদা: BEFAQ-2024-889 বা সরকারি কোড"
                      />
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">বেফাক / হাইআতুল উলয়া / বোর্ড নিবন্ধন নং</p>
                  </div>
                </div>

                {/* Slogan and EIIN Code */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                      মাদরাসা কোড / EIIN
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Hash className="w-4 h-4" />
                      </div>
                      <input
                        type="text"
                        value={eiinCode}
                        onChange={(e) => setEiinCode(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                        placeholder="উদা: 139042 বা কোড"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                      স্লোগান / মূলবাণী (Tagline)
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Sparkles className="w-4 h-4" />
                      </div>
                      <input
                        type="text"
                        value={slogan}
                        onChange={(e) => setSlogan(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                        placeholder="উদা: কুরআন ও সুন্নাহর আলোকে আলোকিত জীবন"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Section 2: Principal & Signature Details */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <PenTool className="w-4 h-4 text-indigo-600" />
                    <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                      ২. মুহতামিম (Principal) ও অফিসিয়াল স্বাক্ষর
                    </h2>
                  </div>
                  <span className="text-xs text-indigo-600 font-medium bg-indigo-50 px-2.5 py-0.5 rounded-full">
                    স্বাক্ষর ও অনুমোদন
                  </span>
                </div>

                {/* Principal Name */}
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                    মুহতামিমের নাম (Principal / Head Name)
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                      <PenTool className="w-4 h-4" />
                    </div>
                    <input
                      type="text"
                      value={principalName}
                      onChange={(e) => setPrincipalName(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 text-slate-800 text-sm transition"
                      placeholder="উদা: মাওলানা মুফতি আবদুল্লাহ"
                    />
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">সার্টিফিকেট ও অফিসিয়াল নথিতে মুহতামিম হিসেবে প্রদর্শিত হবে</p>
                </div>

                {/* Principal Signature Upload Box */}
                <div className="space-y-3 p-4 bg-slate-50/70 rounded-2xl border border-slate-200">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <label className="block text-sm font-semibold text-slate-800">
                        মুহতামিমের স্বাক্ষর (Principal Signature PNG)
                      </label>
                      <p className="text-xs text-slate-500 mt-0.5">
                        অনুমোদিত সাইজ রেশিও: <strong>3:1 বা 4:1</strong> (উদা: 300x100px বা 400x120px, স্বচ্ছ Transparent PNG / সাদা ব্যাকগ্রাউন্ড)
                      </p>
                    </div>

                    {/* Signature Method selector tabs */}
                    <div className="flex gap-1 p-1 bg-white border border-slate-200 rounded-lg shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setSigMethod("file");
                          if (selectedSigFile) {
                            const reader = new FileReader();
                            reader.onload = () => setSignaturePreview(reader.result as string);
                            reader.readAsDataURL(selectedSigFile);
                          } else {
                            setSignaturePreview(initialSignatureUrl || null);
                          }
                        }}
                        className={`flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md transition ${
                          sigMethod === "file"
                            ? "bg-indigo-600 text-white shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        <FileImage className="w-3.5 h-3.5" />
                        ফাইল আপলোড
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSigMethod("url");
                          handleSignatureUrlChange(signatureUrl);
                        }}
                        className={`flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md transition ${
                          sigMethod === "url"
                            ? "bg-indigo-600 text-white shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        <Globe className="w-3.5 h-3.5" />
                        CDN/লিংক
                      </button>
                    </div>
                  </div>

                  {sigMethod === "file" ? (
                    /* Signature Drag & Drop File Upload Box */
                    <div className="space-y-2">
                      <div
                        onDragEnter={handleSigDrag}
                        onDragOver={handleSigDrag}
                        onDragLeave={handleSigDrag}
                        onDrop={handleSigDrop}
                        onClick={() => !uploadingSig && sigInputRef.current?.click()}
                        className={`border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition relative group bg-white ${
                          sigDragActive
                            ? "border-indigo-500 bg-indigo-50/50"
                            : "border-slate-300 hover:border-indigo-500 hover:bg-slate-50/80"
                        }`}
                      >
                        <input
                          ref={sigInputRef}
                          type="file"
                          accept="image/png, image/jpeg, image/jpg, image/webp"
                          disabled={uploadingSig}
                          onChange={(e) => {
                            if (e.target.files && e.target.files[0]) {
                              processSigFile(e.target.files[0]);
                            }
                          }}
                          className="hidden"
                        />
                        
                        <div className="flex flex-col items-center justify-center">
                          {uploadingSig ? (
                            <div className="flex flex-col items-center justify-center py-2">
                              <Loader2 className="w-8 h-8 text-indigo-600 animate-spin mb-2" />
                              <p className="text-xs font-bold text-indigo-700 animate-pulse">
                                স্বয়ংক্রিয়ভাবে ক্লাউড স্টোরেজে আপলোড হচ্ছে...
                              </p>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                আপলোড সম্পন্ন হলে সরাসরি ইমেজ লিংক যুক্ত ও সংরক্ষিত হবে
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="p-2.5 bg-slate-100 rounded-full border border-slate-200 mb-2 group-hover:bg-indigo-50 group-hover:text-indigo-600 transition">
                                <PenTool className="w-5 h-5 text-slate-500 group-hover:text-indigo-600" />
                              </div>
                              <p className="text-xs font-semibold text-slate-700">
                                স্বাক্ষরের PNG ফাইল আপলোড করতে এখানে ক্লিক করুন অথবা ড্র্যাগ করুন
                              </p>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                ফাইল নির্বাচন করলে স্বয়ংক্রিয়ভাবে ক্লাউড স্টোরেজে আপলোড হবে
                              </p>
                            </>
                          )}
                        </div>

                        {selectedSigFile && !uploadingSig && (
                          <div className="mt-2 inline-flex items-center gap-1.5 bg-indigo-50 text-indigo-700 text-xs px-3 py-1 rounded-full font-medium border border-indigo-200">
                            <span>সিলেক্টেড: {selectedSigFile.name}</span>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                clearSignature();
                              }}
                              className="hover:text-red-500 ml-1"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Cloud Uploaded URL Live Notice for Signature */}
                      {signatureUrl && (
                        <div className="flex items-center justify-between p-2.5 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs">
                          <div className="flex items-center gap-2 overflow-hidden mr-2">
                            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                            <div className="truncate">
                              <span className="font-semibold text-emerald-900">
                                {sigProvider ? `${sigProvider} ক্লাউড লিংক:` : "সংরক্ষিত স্বাক্ষর লিংক:"}
                              </span>{" "}
                              <span className="text-emerald-700 text-[11px] font-mono select-all">
                                {signatureUrl}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(signatureUrl, "sig")}
                            className="flex items-center gap-1 px-2 py-1 bg-white border border-emerald-300 text-emerald-800 rounded-lg hover:bg-emerald-100 shrink-0 transition text-[11px] font-medium"
                          >
                            {copiedKey === "sig" ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" /> কপি হয়েছে
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3 text-slate-600" /> লিংক কপি
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Signature URL input */
                    <div className="space-y-2">
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <Globe className="w-4 h-4" />
                        </div>
                        <input
                          type="url"
                          value={signatureUrl}
                          onChange={(e) => handleSignatureUrlChange(e.target.value)}
                          className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 text-slate-800 text-sm transition bg-white"
                          placeholder="উদা: https://files.catbox.moe/abc123.png অথবা https://iili.io/xyz.png"
                        />
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Catbox.moe, iili.io (Freeimage), ImgBB বা যেকোনো সরাসরি পাবলিক ইমেজ লিংক পেস্ট করুন
                      </p>
                    </div>
                  )}

                  {/* Signature Preview Mini Box */}
                  {signaturePreview && (
                    <div className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-slate-200">
                      <div className="flex items-center gap-3">
                        <div className="w-28 h-12 bg-slate-100 rounded-lg border border-slate-200 flex items-center justify-center p-1 overflow-hidden">
                          <img
                            src={signaturePreview}
                            alt="Signature Preview"
                            onError={() => setSignaturePreview(null)}
                            className="max-h-full max-w-full object-contain"
                          />
                        </div>
                        <div className="text-xs">
                          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
                            <span>মুহতামিমের স্বাক্ষর দৃশ্যমান</span>
                            <span className="bg-emerald-100 text-emerald-800 text-[10px] px-1.5 py-0.2 rounded font-mono">লাইভ প্রিভিউ</span>
                          </div>
                          <p className="text-slate-400 text-[11px]">সার্টিফিকেট, প্রত্যয়নপত্র ও রসিদে এই স্বাক্ষরটি স্বয়ংক্রিয়ভাবে প্রদর্শিত হবে</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={clearSignature}
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition"
                        title="স্বাক্ষর মুছুন"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Section 3: Logo & Identity */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <FileImage className="w-4 h-4 text-emerald-600" />
                    <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                      ৩. মাদরাসার লোগো (Logo)
                    </h2>
                  </div>
                  <span className="text-xs text-slate-500">অনুপাত ১:১ (বর্গাকার / বৃত্তাকার)</span>
                </div>

                <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-3 flex items-start gap-2.5 text-xs text-emerald-800">
                  <Sparkles className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    <span className="font-semibold text-emerald-900">ব্রাউজার ফেভিকন (Favicon) ও ডিজিটাল ব্র্যান্ডিং:</span> এখানে যুক্ত করা মাদরাসার লোগোটি স্বয়ংক্রিয়ভাবে ব্রাউজার ট্যাবের আইকন (Favicon), ডিজিটাল আইডি কার্ড, প্রবেশপত্র, রশিদ ও সার্টিফিকেটসমূহে ব্যবহৃত হবে।
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="block text-sm font-semibold text-slate-700">
                      লোগো ফাইল বা লিংক
                    </label>

                    {/* Logo Method Tabs */}
                    <div className="flex gap-1 p-1 bg-slate-100 rounded-lg">
                      <button
                        type="button"
                        onClick={() => {
                          setLogoMethod("file");
                          if (selectedLogoFile) {
                            const reader = new FileReader();
                            reader.onload = () => setLogoPreview(reader.result as string);
                            reader.readAsDataURL(selectedLogoFile);
                          } else {
                            setLogoPreview(initialLogoUrl || null);
                          }
                        }}
                        className={`flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md transition ${
                          logoMethod === "file"
                            ? "bg-white text-emerald-700 shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        <FileImage className="w-3.5 h-3.5" />
                        ফাইল আপলোড
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLogoMethod("url");
                          handleLogoUrlChange(logoUrl);
                        }}
                        className={`flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md transition ${
                          logoMethod === "url"
                            ? "bg-white text-emerald-700 shadow-sm"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        <Globe className="w-3.5 h-3.5" />
                        CDN/লিংক
                      </button>
                    </div>
                  </div>

                  {logoMethod === "file" ? (
                    <div className="space-y-2">
                      <div
                        onDragEnter={handleLogoDrag}
                        onDragOver={handleLogoDrag}
                        onDragLeave={handleLogoDrag}
                        onDrop={handleLogoDrop}
                        onClick={() => !uploadingLogo && logoInputRef.current?.click()}
                        className={`border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition relative group bg-white ${
                          logoDragActive
                            ? "border-emerald-500 bg-emerald-50/50"
                            : "border-slate-300 hover:border-emerald-500 hover:bg-slate-50/80"
                        }`}
                      >
                        <input
                          ref={logoInputRef}
                          type="file"
                          accept="image/png, image/jpeg, image/jpg, image/svg+xml"
                          disabled={uploadingLogo}
                          onChange={(e) => {
                            if (e.target.files && e.target.files[0]) {
                              processLogoFile(e.target.files[0]);
                            }
                          }}
                          className="hidden"
                        />
                        
                        <div className="flex flex-col items-center justify-center">
                          {uploadingLogo ? (
                            <div className="flex flex-col items-center justify-center py-2">
                              <Loader2 className="w-8 h-8 text-emerald-600 animate-spin mb-2" />
                              <p className="text-xs font-bold text-emerald-700 animate-pulse">
                                স্বয়ংক্রিয়ভাবে ক্লাউড স্টোরেজে আপলোড হচ্ছে...
                              </p>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                আপলোড সম্পন্ন হলে সরাসরি ইমেজ লিংক যুক্ত ও সংরক্ষিত হবে
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="p-2.5 bg-slate-100 rounded-full border border-slate-200 mb-2 group-hover:bg-emerald-50 group-hover:text-emerald-600 transition">
                                <Upload className="w-5 h-5 text-slate-500 group-hover:text-emerald-600" />
                              </div>
                              <p className="text-xs font-semibold text-slate-700">
                                লোগো আপলোড করতে এখানে ক্লিক করুন অথবা ড্র্যাগ করুন
                              </p>
                              <p className="text-[11px] text-slate-400 mt-0.5">
                                ফাইল নির্বাচন করলে স্বয়ংক্রিয়ভাবে ক্লাউড স্টোরেজে আপলোড হবে
                              </p>
                            </>
                          )}
                        </div>

                        {selectedLogoFile && !uploadingLogo && (
                          <div className="mt-2 inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 text-xs px-3 py-1 rounded-full font-medium border border-emerald-200">
                            <span>সিলেক্টেড: {selectedLogoFile.name}</span>
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                clearLogo();
                              }}
                              className="hover:text-red-500 ml-1"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Cloud Uploaded URL Live Notice for Logo */}
                      {logoUrl && (
                        <div className="flex items-center justify-between p-2.5 bg-emerald-50/70 border border-emerald-200 rounded-xl text-xs">
                          <div className="flex items-center gap-2 overflow-hidden mr-2">
                            <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                            <div className="truncate">
                              <span className="font-semibold text-emerald-900">
                                {logoProvider ? `${logoProvider} ক্লাউড লিংক:` : "সংরক্ষিত লোগো লিংক:"}
                              </span>{" "}
                              <span className="text-emerald-700 text-[11px] font-mono select-all">
                                {logoUrl}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(logoUrl, "logo")}
                            className="flex items-center gap-1 px-2 py-1 bg-white border border-emerald-300 text-emerald-800 rounded-lg hover:bg-emerald-100 shrink-0 transition text-[11px] font-medium"
                          >
                            {copiedKey === "logo" ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" /> কপি হয়েছে
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3 text-slate-600" /> লিংক কপি
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="relative">
                        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                          <Globe className="w-4 h-4" />
                        </div>
                        <input
                          type="url"
                          value={logoUrl}
                          onChange={(e) => handleLogoUrlChange(e.target.value)}
                          className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                          placeholder="উদা: https://files.catbox.moe/abc123.png অথবা https://iili.io/xyz.png"
                        />
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Catbox.moe, iili.io (Freeimage), ImgBB বা যেকোনো সরাসরি পাবলিক ইমেজ লিংক পেস্ট করুন
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Section 4: Weekly Holiday Selection */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-emerald-600" />
                    <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                      ৪. সাপ্তাহিক ছুটি নির্ধারণ (Weekly Holidays)
                    </h2>
                  </div>
                  <span className="text-xs text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full font-medium border border-emerald-200">
                    রুটিন ও হাজিরা সমন্বয়
                  </span>
                </div>

                <p className="text-xs text-slate-500">
                  মাদরাসার সাপ্তাহিক ছুটির দিন নির্ধারণ করুন। নির্বাচিত ছুটির দিনগুলো স্বয়ংক্রিয়ভাবে ক্লাস রুটিন, শিক্ষক-শিক্ষার্থী হাজিরা এবং অভিভাবক পোর্টালে ছুটির দিন হিসেবে প্রদর্শিত হবে।
                </p>

                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-xs font-semibold text-slate-600">দ্রুত নির্বাচন:</span>
                  <button
                    type="button"
                    onClick={() => setWeekendDays(["Friday"])}
                    className={`px-3 py-1 text-xs rounded-lg font-medium border transition ${
                      weekendDays.length === 1 && weekendDays.includes("Friday")
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    শুধু জুমাবার (Friday)
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeekendDays(["Thursday", "Friday"])}
                    className={`px-3 py-1 text-xs rounded-lg font-medium border transition ${
                      weekendDays.length === 2 && weekendDays.includes("Thursday") && weekendDays.includes("Friday")
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    বৃহস্পতি ও জুমাবার (Thu & Fri)
                  </button>
                  <button
                    type="button"
                    onClick={() => setWeekendDays(["Friday", "Saturday"])}
                    className={`px-3 py-1 text-xs rounded-lg font-medium border transition ${
                      weekendDays.length === 2 && weekendDays.includes("Friday") && weekendDays.includes("Saturday")
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    শুক্র ও শনিবার (Fri & Sat)
                  </button>
                </div>

                {/* Day Selection Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 pt-2">
                  {[
                    { id: "Friday", bn: "শুক্রবার", ar: "الجمعة", sub: "প্রধান ছুটি" },
                    { id: "Thursday", bn: "বৃহস্পতিবার", ar: "الخميس", sub: "অর্ধদিবস/ছুটি" },
                    { id: "Saturday", bn: "শনিবার", ar: "السبت", sub: "সাপ্তাহিক" },
                    { id: "Sunday", bn: "রবিবার", ar: "الأحد", sub: "সাপ্তাহিক" },
                    { id: "Monday", bn: "সোমবার", ar: "الاثنين", sub: "সাপ্তাহিক" },
                    { id: "Tuesday", bn: "মঙ্গলবার", ar: "الثلاثاء", sub: "সাপ্তাহিক" },
                    { id: "Wednesday", bn: "বুধবার", ar: "الأربعاء", sub: "সাপ্তাহিক" },
                  ].map((day) => {
                    const isSelected = weekendDays.includes(day.id);
                    return (
                      <button
                        key={day.id}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            if (weekendDays.length > 1) {
                              setWeekendDays(weekendDays.filter((d) => d !== day.id));
                            }
                          } else {
                            setWeekendDays([...weekendDays, day.id]);
                          }
                        }}
                        className={`p-3 rounded-xl border text-left flex flex-col justify-between transition relative overflow-hidden ${
                          isSelected
                            ? "bg-emerald-50/80 border-emerald-500 ring-2 ring-emerald-500/20 shadow-sm"
                            : "bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/50"
                        }`}
                      >
                        <div>
                          <div className="flex items-center justify-between">
                            <span className={`text-xs font-bold ${isSelected ? "text-emerald-900" : "text-slate-800"}`}>
                              {day.bn}
                            </span>
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 w-3.5 h-3.5"
                            />
                          </div>
                          <span className={`text-[11px] block mt-0.5 ${isSelected ? "text-emerald-700" : "text-slate-400"}`}>
                            {day.id}
                          </span>
                        </div>
                        <span className={`text-[10px] mt-2 px-1.5 py-0.5 rounded font-medium inline-block w-fit ${
                          isSelected ? "bg-emerald-200/60 text-emerald-800" : "bg-slate-100 text-slate-500"
                        }`}>
                          {isSelected ? "ছুটি নির্বাচিত" : "কর্মদিবস"}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Selected Holidays summary pill */}
                <div className="flex items-center gap-2 p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs text-slate-700">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    বর্তমান সাপ্তাহিক ছুটির দিন:{" "}
                    <strong>
                      {weekendDays
                        .map((d) => {
                          const map: Record<string, string> = {
                            Friday: "শুক্রবার",
                            Thursday: "বৃহস্পতিবার",
                            Saturday: "শনিবার",
                            Sunday: "রবিবার",
                            Monday: "সোমবার",
                            Tuesday: "মঙ্গলবার",
                            Wednesday: "বুধবার",
                          };
                          return map[d] || d;
                        })
                        .join(", ")}
                    </strong>
                  </span>
                </div>
              </div>

              {/* Section 4.5: Fee Defaults & Boarding Fund Routing (B05 / B19) */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                      ফি ডিফল্ট ও বোর্ডিং ফান্ড রাউটিং (কাস্টম সেটিংস)
                    </h2>
                  </div>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    সব ফর্মে স্বয়ংক্রিয় সিঙ্ক
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">
                      ডিফল্ট মাসিক বেতন (৳)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="50"
                      value={defaultMonthlyFee}
                      onChange={(e) => setDefaultMonthlyFee(e.target.value)}
                      placeholder="1000"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 font-mono font-bold"
                    />
                    <p className="text-[11px] text-slate-500">
                      নতুন ভর্তি, অনলাইন ভর্তি কনফার্ম ও ফি টাইপে এই অঙ্ক ডিফল্ট হিসেবে বসবে।
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">
                      ডিফল্ট বোর্ডিং / খাবার ফি (৳)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="50"
                      value={defaultKhorakiFee}
                      onChange={(e) => setDefaultKhorakiFee(e.target.value)}
                      placeholder="2000"
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 font-mono font-bold"
                    />
                    <p className="text-[11px] text-slate-500">
                      আবাসিক শিক্ষার্থীদের জন্য ডিফল্ট মাসিক খোরাকি/বোর্ডিং অঙ্ক।
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-700 block">
                      বোর্ডিং / খাবারের ফি ডিফল্ট ফান্ড
                    </label>
                    <select
                      value={boardingDefaultFundId}
                      onChange={(e) => setBoardingDefaultFundId(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 bg-white font-semibold text-slate-800"
                    >
                      {funds.length > 0 ? (
                        funds.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name} {f.code ? `(${f.code})` : ""}
                          </option>
                        ))
                      ) : (
                        <option value="">আগে প্রিসেট লোড করুন বা কাস্টম ফান্ড তৈরি করুন</option>
                      )}
                    </select>
                    <p className="text-[11px] text-slate-500">
                      বোর্ডিং/খাবারের ফি আদায় হলে কোন ফান্ডে জমা হবে তা এখান থেকে নির্ধারণ করুন।
                    </p>
                  </div>
                </div>
              </div>

              {/* Section 5: Address & Contact */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
                  <MapPin className="w-4 h-4 text-emerald-600" />
                  <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                    ৫. যোগাযোগ ও ঠিকানা
                  </h2>
                </div>

                {/* Address */}
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1.5">ঠিকানা</label>
                  <div className="relative">
                    <div className="absolute top-3 left-3.5 text-slate-400">
                      <MapPin className="w-4 h-4" />
                    </div>
                    <textarea
                      rows={2}
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition resize-none"
                      placeholder="উদা: কাতিয়ারচর, কিশোরগঞ্জ সদর, কিশোরগঞ্জ"
                    />
                  </div>
                </div>

                {/* Phone & Email */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">মোবাইল নম্বর</label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Phone className="w-4 h-4" />
                      </div>
                      <input
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                        placeholder="উদা: 017XXXXXXXX"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">ইমেইল ঠিকানা</label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                        <Mail className="w-4 h-4" />
                      </div>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                        placeholder="উদা: madrasa@example.com"
                      />
                    </div>
                  </div>
                </div>

                {/* Website */}
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1.5">ওয়েবসাইট / ফেসবুক পেইজ লিংক</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                      <Globe className="w-4 h-4" />
                    </div>
                    <input
                      type="url"
                      value={website}
                      onChange={(e) => setWebsite(e.target.value)}
                      className="w-full pl-10 pr-4 py-2.5 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-800 text-sm transition"
                      placeholder="উদা: https://facebook.com/madrasapage"
                    />
                  </div>
                </div>
              </div>

              {/* Section 6: Automated WhatsApp & Absence Alert Thresholds */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-emerald-600" />
                    <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
                      ৬. স্বয়ংক্রিয় হোয়াটসঅ্যাপ ও অনুপস্থিতি নোটিফিকেশন ইঞ্জিন
                    </h2>
                  </div>
                  <span className="text-xs text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full font-medium border border-emerald-200">
                    গ্র্যানুলার কন্ট্রোল সক্রিয়
                  </span>
                </div>

                <div className="p-4 bg-gradient-to-r from-emerald-50 via-teal-50 to-slate-50 rounded-2xl border border-emerald-200/80 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                      <span>টানা অনুপস্থিতি বা নির্দিষ্ট সংখ্যক দিন অনুপস্থিতির WhatsApp অ্যালার্ট রুলস</span>
                      <span className="text-[11px] px-2 py-0.5 bg-emerald-600 text-white rounded-full font-bold">১-ক্লিক নোটিফিকেশন</span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed max-w-2xl">
                      শিক্ষার্থীরা কত দিন বা কতবার অনুপস্থিত হলে অভিভাবকদের স্বয়ংক্রিয় ১-ক্লিক হোয়াটসঅ্যাপ সতর্কবার্তা যাবে তা নির্ধারণ করুন। টানা অনুপস্থিতির দিন (যেমন টানা ২ বা ৩ দিন), চলতি মাসে মোট অনুপস্থিতির সংখ্যা, কিংবা প্রতিদিনের সকালের তালিমে ইনস্ট্যান্ট নোটিফিকেশন রুলস কাস্টমাইজ করুন।
                    </p>
                  </div>

                  <Link
                    href="/dashboard/communication/absence-alerts"
                    className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-sm transition whitespace-nowrap self-start md:self-center"
                  >
                    <span>অ্যালার্ট সেটিংস ও কনসোল খুলুন</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>

              {/* Submit Buttons */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-5 border-t border-slate-200">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <Info className="w-4 h-4 text-slate-400" />
                  সকল তথ্য এনক্রিপ্ট হয়ে নিরাপদে সংরক্ষিত হবে।
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full sm:w-auto px-8 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 transition shadow-md shadow-emerald-600/20 disabled:opacity-50 flex items-center justify-center gap-2 text-sm"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      সংরক্ষণ হচ্ছে...
                    </>
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      সেটিংস সংরক্ষণ করুন
                    </>
                  )}
                </button>
              </div>

            </form>
          </div>
        </div>

      </div>
    </div>
  );
}
