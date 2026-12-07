"use client";

import { toDhakaDateString } from "@/lib/date-utils";
import { useState, useTransition, useMemo } from "react";
import {
  UserCheck,
  Plus,
  Search,
  Filter,
  Download,
  Printer,
  Phone,
  Mail,
  MapPin,
  Briefcase,
  GraduationCap,
  Calendar,
  Sparkles,
  Edit,
  Trash2,
  Share2,
  HeartHandshake,
  CheckCircle2,
  XCircle,
  Building,
  AlertCircle,
  BookOpen,
  Eye,
  Archive,
  RotateCcw,
  ArrowUpDown,
  FileSpreadsheet,
  Copy,
  Check,
  CheckSquare,
  Square,
} from "lucide-react";
import {
  AlumniMember,
  AlumniSortOption,
  buildAlumniCsvRows,
  computeAlumniKpis,
  getAlumniInitials,
  getAlumniOccupationLabelBn,
  sortAlumniMembers,
} from "@/lib/alumni";
import {
  saveAlumniMember,
  deleteAlumniMember,
  toggleArchiveAlumniMember,
  bulkUpdateAlumni,
} from "@/app/actions/alumni";
import { toBanglaNumber } from "@/lib/numberToBangla";

const PAGE_SIZE = 12;

const EMPTY_ALUMNI_FORM: Partial<AlumniMember> = {
  name_bn: "",
  name_en: "",
  graduation_type: "DAWRA_HADITH",
  graduation_year_hijri: "",
  graduation_year_ce: "",
  phone: "",
  alternative_phone: "",
  email: "",
  blood_group: "",
  present_address: "",
  permanent_address: "",
  district: "",
  current_occupation_type: "IMAM_KHATIB",
  designation_title: "",
  institution_or_org: "",
  workplace_address: "",
  is_active_donor: false,
  mahfil_invite_preferred: false,
  willing_to_mentor: false,
  notes_or_achievements: "",
};

interface AlumniClientProps {
  initialAlumni: AlumniMember[];
}

export default function AlumniClient({ initialAlumni }: AlumniClientProps) {
  const [alumniList, setAlumniList] = useState<AlumniMember[]>(initialAlumni);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterGraduation, setFilterGraduation] = useState("ALL");
  const [filterOccupation, setFilterOccupation] = useState("ALL");
  const [filterArchiveStatus, setFilterArchiveStatus] = useState<"ACTIVE" | "ARCHIVED" | "ALL">("ACTIVE");
  const [filterMahfilOnly, setFilterMahfilOnly] = useState(false);
  const [sortBy, setSortBy] = useState<AlumniSortOption>("NEWEST");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [showAll, setShowAll] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Selected for bulk actions
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);
  const [failedPhotoIds, setFailedPhotoIds] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);

  // Modals
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [viewingMember, setViewingMember] = useState<AlumniMember | null>(null);
  const [selectedMember, setSelectedMember] = useState<AlumniMember | null>(null);
  const [memberToDelete, setMemberToDelete] = useState<AlumniMember | null>(null);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");

  // Form Data
  const [formData, setFormData] = useState<Partial<AlumniMember>>({ ...EMPTY_ALUMNI_FORM });

  const showToast = (type: "success" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  // Filtered & Sorted list
  const filteredAlumni = useMemo(() => {
    const filtered = alumniList.filter((member) => {
      // Archive filter
      if (filterArchiveStatus === "ACTIVE" && member.is_archived) return false;
      if (filterArchiveStatus === "ARCHIVED" && !member.is_archived) return false;

      // Graduation filter
      if (filterGraduation !== "ALL" && member.graduation_type !== filterGraduation) {
        return false;
      }

      // Occupation filter
      if (filterOccupation !== "ALL" && member.current_occupation_type !== filterOccupation) {
        return false;
      }

      // Mahfil invitation filter
      if (filterMahfilOnly && !member.mahfil_invite_preferred) {
        return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const match =
          (member.name_bn || "").toLowerCase().includes(q) ||
          (member.name_en && member.name_en.toLowerCase().includes(q)) ||
          (member.phone || "").includes(q) ||
          (member.email && member.email.toLowerCase().includes(q)) ||
          (member.designation_title || "").toLowerCase().includes(q) ||
          (member.institution_or_org || "").toLowerCase().includes(q) ||
          (member.district && member.district.toLowerCase().includes(q));
        if (!match) return false;
      }

      return true;
    });

    return sortAlumniMembers(filtered, sortBy);
  }, [alumniList, filterArchiveStatus, filterGraduation, filterOccupation, filterMahfilOnly, searchQuery, sortBy]);

  const visibleAlumni = useMemo(
    () => (showAll ? filteredAlumni : filteredAlumni.slice(0, visibleCount)),
    [filteredAlumni, showAll, visibleCount],
  );

  // Active-only KPI statistics (archived members excluded from headline KPIs)
  const kpis = useMemo(() => computeAlumniKpis(alumniList), [alumniList]);

  // Toggle selection for bulk actions
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAll = () => {
    if (selectedIds.length === filteredAlumni.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredAlumni.map((m) => m.id));
    }
  };

  // Bulk Mahfil Toggle
  const handleBulkMahfil = (enable: boolean) => {
    if (selectedIds.length === 0) return;
    const targetIds = [...selectedIds];
    startTransition(async () => {
      const res = await bulkUpdateAlumni(targetIds, { mahfil_invite_preferred: enable });
      if (res.success) {
        const succeeded = res.count ?? targetIds.length;
        const failed = res.failedCount ?? Math.max(0, targetIds.length - succeeded);
        setAlumniList((prev) =>
          prev.map((m) =>
            targetIds.includes(m.id) ? { ...m, mahfil_invite_preferred: enable } : m
          )
        );
        setSelectedIds([]);
        const actionLabel = enable ? "মাহফিল তালিকায় যুক্ত" : "মাহফিল তালিকা থেকে বাদ";
        if (failed > 0) {
          showToast(
            "success",
            `${toBanglaNumber(succeeded)} জন ${actionLabel} হয়েছে, ${toBanglaNumber(failed)} জন ব্যর্থ হয়েছে।`
          );
        } else {
          showToast("success", `${toBanglaNumber(succeeded)} জন সদস্য ${actionLabel} হয়েছে।`);
        }
      } else {
        showToast(
          "error",
          `${res.error || "বাল্ক আপডেট ব্যর্থ হয়েছে।"} (${toBanglaNumber(targetIds.length)} জন ব্যর্থ)`
        );
      }
    });
  };

  // Bulk Archive / Restore
  const handleBulkArchive = (archive: boolean) => {
    if (selectedIds.length === 0) return;
    const targetIds = [...selectedIds];
    startTransition(async () => {
      const res = await bulkUpdateAlumni(targetIds, { is_archived: archive });
      if (res.success) {
        const succeeded = res.count ?? targetIds.length;
        const failed = res.failedCount ?? Math.max(0, targetIds.length - succeeded);
        setAlumniList((prev) =>
          prev.map((m) =>
            targetIds.includes(m.id) ? { ...m, is_archived: archive } : m
          )
        );
        setSelectedIds([]);
        const actionLabel = archive ? "আর্কাইভ করা" : "পুনরুদ্ধার করা";
        if (failed > 0) {
          showToast(
            "success",
            `${toBanglaNumber(succeeded)} জন ${actionLabel} হয়েছে, ${toBanglaNumber(failed)} জন ব্যর্থ হয়েছে।`
          );
        } else {
          showToast("success", `${toBanglaNumber(succeeded)} জন সদস্য ${actionLabel} হয়েছে।`);
        }
      } else {
        showToast(
          "error",
          `${res.error || (archive ? "একসাথে আর্কাইভ ব্যর্থ হয়েছে।" : "একসাথে পুনরুদ্ধার ব্যর্থ হয়েছে।")} (${toBanglaNumber(targetIds.length)} জন ব্যর্থ)`
        );
      }
    });
  };

  // Single Archive / Restore
  const handleToggleArchive = (member: AlumniMember) => {
    const nextState = !member.is_archived;
    startTransition(async () => {
      const res = await toggleArchiveAlumniMember(member.id, nextState);
      if (res.success) {
        setAlumniList((prev) =>
          prev.map((m) => (m.id === member.id ? { ...m, is_archived: nextState } : m))
        );
        showToast(
          "success",
          nextState
            ? `"${member.name_bn}" আর্কাইভ করা হয়েছে।`
            : `"${member.name_bn}" পুনরুদ্ধার করা হয়েছে।`
        );
      } else {
        showToast("error", res.error || "আর্কাইভ স্ট্যাটাস পরিবর্তন ব্যর্থ হয়েছে।");
      }
    });
  };

  // Copy phone helper
  const handleCopyPhone = (phone: string) => {
    navigator.clipboard.writeText(phone);
    setCopiedPhone(phone);
    setTimeout(() => setCopiedPhone(null), 2000);
  };

  // CSV Export with Watermark + Audit Logging
  const handleExportCSV = async (recordsToExport: AlumniMember[] = filteredAlumni) => {
    const { headers, rows } = buildAlumniCsvRows(recordsToExport);

    const { triggerWatermarkedExport } = await import("@/lib/export-client");
    const res = await triggerWatermarkedExport({
      dataset: "alumni",
      format: "csv",
      filename: `qawmi_alumni_directory_${toDhakaDateString()}`,
      sheetName: "Alumni",
      headers,
      rows,
    });
    if (!res.ok && res.error) {
      showToast("error", res.error);
    }
  };

  // Open Create Modal
  const handleOpenCreate = () => {
    setSelectedMember(null);
    setFormData({ ...EMPTY_ALUMNI_FORM });
    setFormError("");
    setFormSuccess("");
    setIsModalOpen(true);
  };

  // Open Edit Modal
  const handleOpenEdit = (member: AlumniMember) => {
    setSelectedMember(member);
    setFormData({
      ...EMPTY_ALUMNI_FORM,
      ...member,
      blood_group: member.blood_group || "",
      email: member.email || "",
      present_address: member.present_address || "",
      permanent_address: member.permanent_address || "",
    });
    setFormError("");
    setFormSuccess("");
    setIsModalOpen(true);
  };

  // Submit Save Form
  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name_bn?.trim() || !formData.phone?.trim()) {
      setFormError("শিক্ষার্থীর পূর্ণ নাম (বাংলা) এবং মোবাইল নম্বর আবশ্যক।");
      return;
    }

    const payload = {
      ...formData,
      id: selectedMember?.id,
      name_bn: formData.name_bn.trim(),
      name_en: (formData.name_en || "").trim(),
      graduation_type: formData.graduation_type || "DAWRA_HADITH",
      graduation_year_hijri: (formData.graduation_year_hijri || "").trim(),
      graduation_year_ce: (formData.graduation_year_ce || "").trim(),
      phone: formData.phone.trim(),
      alternative_phone: (formData.alternative_phone || "").trim(),
      email: (formData.email || "").trim(),
      blood_group: (formData.blood_group || "").trim(),
      present_address: (formData.present_address || "").trim(),
      permanent_address: (formData.permanent_address || "").trim(),
      district: (formData.district || "").trim(),
      current_occupation_type: formData.current_occupation_type || "OTHER",
      designation_title: (formData.designation_title || "").trim(),
      institution_or_org: (formData.institution_or_org || "").trim(),
      workplace_address: (formData.workplace_address || "").trim(),
      is_active_donor: Boolean(formData.is_active_donor),
      mahfil_invite_preferred: Boolean(formData.mahfil_invite_preferred),
      willing_to_mentor: Boolean(formData.willing_to_mentor),
      notes_or_achievements: (formData.notes_or_achievements || "").trim(),
    };

    startTransition(async () => {
      const res = await saveAlumniMember(payload);

      if (res.error || !res.success) {
        setFormError(res.error || "তথ্য সংরক্ষণ করা যায়নি।");
      } else {
        setFormSuccess("ফারিগীন সদস্যের তথ্য সফলভাবে সংরক্ষিত হয়েছে!");
        if (selectedMember) {
          const updated: AlumniMember = res.member || ({
            ...selectedMember,
            ...payload,
            id: selectedMember.id,
            updated_at: new Date().toISOString(),
          } as AlumniMember);
          setAlumniList((prev) =>
            prev.map((m) => (m.id === selectedMember.id ? updated : m))
          );
        } else if (res.id) {
          const newObj: AlumniMember = res.member || {
            id: res.id,
            madrasa_id: "",
            name_bn: payload.name_bn,
            name_en: payload.name_en,
            graduation_type: payload.graduation_type,
            graduation_year_hijri: payload.graduation_year_hijri,
            graduation_year_ce: payload.graduation_year_ce,
            phone: payload.phone,
            alternative_phone: payload.alternative_phone,
            email: payload.email,
            blood_group: payload.blood_group,
            present_address: payload.present_address,
            permanent_address: payload.permanent_address,
            district: payload.district,
            current_occupation_type: payload.current_occupation_type,
            designation_title: payload.designation_title,
            institution_or_org: payload.institution_or_org,
            workplace_address: payload.workplace_address,
            is_active_donor: payload.is_active_donor,
            mahfil_invite_preferred: payload.mahfil_invite_preferred,
            willing_to_mentor: payload.willing_to_mentor,
            notes_or_achievements: payload.notes_or_achievements,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          setAlumniList((prev) => [newObj, ...prev]);
        }
        setTimeout(() => setIsModalOpen(false), 800);
      }
    });
  };

  // Confirm Delete
  const handleConfirmDelete = async () => {
    if (!memberToDelete) return;
    const target = memberToDelete;
    startTransition(async () => {
      const res = await deleteAlumniMember(target.id);
      if (res.success) {
        setAlumniList((prev) => prev.filter((m) => m.id !== target.id));
        setSelectedIds((prev) => prev.filter((id) => id !== target.id));
        setIsDeleteModalOpen(false);
        setMemberToDelete(null);
        showToast("success", `"${target.name_bn}"-এর রেকর্ড মুছে ফেলা হয়েছে।`);
      } else {
        setIsDeleteModalOpen(false);
        setMemberToDelete(null);
        showToast("error", res.error || "মুছে ফেলা সম্ভব হয়নি।");
      }
    });
  };

  const getGraduationBadge = (type: AlumniMember["graduation_type"]) => {
    switch (type) {
      case "DAWRA_HADITH":
        return <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">দাওরায়ে হাদিস ফারিগ</span>;
      case "HIFZ_COMPLETION":
        return <span className="px-2.5 py-1 rounded-full bg-teal-100 text-teal-800 text-xs font-bold">হিফজ সমাপ্ত (হাফেজ)</span>;
      case "FAZILAT":
        return <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-800 text-xs font-bold">ফযীলত জামাত</span>;
      default:
        return <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-bold">প্রাক্তন শিক্ষার্থী</span>;
    }
  };

  const getOccupationBadge = (type: AlumniMember["current_occupation_type"]) =>
    getAlumniOccupationLabelBn(type);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-emerald-900 via-slate-900 to-teal-950 text-white rounded-3xl p-6 sm:p-8 shadow-xl border border-emerald-800/40 flex flex-col md:flex-row md:items-center justify-between gap-5 relative overflow-hidden print:hidden">
        <div className="relative z-10">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-xs font-bold mb-2">
            <Sparkles className="w-3.5 h-3.5" />
            <span>ফারিগীন ও অ্যালামনাই নেটওয়ার্ক (Alumni Management)</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
            মাদরাসার ফারিগীন ও প্রাক্তন শিক্ষার্থী রেজিস্টার
          </h1>
          <p className="text-xs sm:text-sm text-emerald-100/80 mt-1 max-w-2xl">
            হিফজুল কুরআন সমাপ্তকারী হাফেজ ও দাওরায়ে হাদিস পাসকৃত উলামায়ে কেরামের বর্তমান কর্মস্থল, খেদমত ও যোগাযোগের পূর্ণাঙ্গ ডিরেক্টরি — যা বার্ষিক মাহফিল, দাতা সমন্বয় ও সার্বিক পরামর্শে অপরিহার্য।
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2.5 relative z-10 shrink-0">
          <button
            type="button"
            onClick={() => handleExportCSV()}
            className="px-3.5 py-2.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs sm:text-sm font-bold border border-white/20 transition flex items-center gap-2"
            title="CSV / Excel ফাইল ডাউনলোড করুন"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-300" />
            <span className="hidden sm:inline">এক্সেল / CSV</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="px-3.5 py-2.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs sm:text-sm font-bold border border-white/20 transition flex items-center gap-2"
            title="প্রিন্ট প্রিভিউ"
          >
            <Printer className="w-4 h-4" />
            <span className="hidden sm:inline">প্রিন্ট / PDF</span>
          </button>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs sm:text-sm font-bold shadow-lg shadow-emerald-950/40 transition flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>+ নতুন তৈরি করুন</span>
          </button>
        </div>
      </div>

      {/* Action Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 max-w-md rounded-2xl border px-4 py-3 text-xs sm:text-sm font-bold shadow-xl flex items-center gap-2.5 print:hidden ${
            toast.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          {toast.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          )}
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-2 text-slate-400 hover:text-slate-700"
            aria-label="বন্ধ করুন"
          >
            ✕
          </button>
        </div>
      )}

      {/* KPI Stats (Active / non-archived members only) */}
      <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4 print:hidden">
        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-emerald-50 text-emerald-700 rounded-xl">
              <GraduationCap className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 uppercase">মোট ফারিগীন</p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900">{toBanglaNumber(kpis.activeCount)} জন</p>
              {kpis.archivedCount > 0 && (
                <p className="text-[10px] font-medium text-slate-400 mt-0.5">
                  আর্কাইভ: {toBanglaNumber(kpis.archivedCount)} জন
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-teal-50 text-teal-700 rounded-xl">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 uppercase">হিফজ সম্পন্নকারী</p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900">{toBanglaNumber(kpis.hifzCount)} জন</p>
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-50 text-indigo-700 rounded-xl">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 uppercase">দাওরায়ে হাদিস</p>
              <p className="text-xl sm:text-2xl font-bold text-slate-900">{toBanglaNumber(kpis.dawraCount)} জন</p>
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-purple-50 text-purple-700 rounded-xl">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 uppercase">মাহফিল আমন্ত্রণ তালিকা</p>
              <p className="text-xl sm:text-2xl font-bold text-purple-700">{toBanglaNumber(kpis.mahfilInviteCount)} জন</p>
            </div>
          </div>
        </div>

        <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-amber-50 text-amber-700 rounded-xl">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] font-semibold text-slate-500 uppercase">নিয়মিত দাতা / শুভাকাঙ্ক্ষী</p>
              <p className="text-xl sm:text-2xl font-bold text-amber-700">{toBanglaNumber(kpis.donorsCount)} জন</p>
            </div>
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-3 print:hidden">
        <div className="flex flex-col md:flex-row gap-3 items-center justify-between">
          <div className="relative w-full md:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="নাম, ফোন, ইমেইল, পদবি, প্রতিষ্ঠান বা জেলা দিয়ে খুঁজুন..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleCount(PAGE_SIZE);
                setShowAll(false);
              }}
              className="w-full pl-10 pr-4 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-500 focus:bg-white transition"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
            {/* Status: Active / Archived / All */}
            <select
              value={filterArchiveStatus}
              onChange={(e) => {
                setFilterArchiveStatus(e.target.value as "ACTIVE" | "ARCHIVED" | "ALL");
                setSelectedIds([]);
                setVisibleCount(PAGE_SIZE);
                setShowAll(false);
              }}
              className="px-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-500 font-medium"
            >
              <option value="ACTIVE">সক্রিয় সদস্য ({toBanglaNumber(kpis.activeCount)})</option>
              <option value="ARCHIVED">আর্কাইভকৃত সদস্য ({toBanglaNumber(kpis.archivedCount)})</option>
              <option value="ALL">সকল সদস্য ({toBanglaNumber(kpis.totalWithArchived)})</option>
            </select>

            {/* Graduation Type */}
            <select
              value={filterGraduation}
              onChange={(e) => {
                setFilterGraduation(e.target.value);
                setVisibleCount(PAGE_SIZE);
                setShowAll(false);
              }}
              className="px-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
            >
              <option value="ALL">সকল ফারিগীন বিভাগ</option>
              <option value="DAWRA_HADITH">দাওরায়ে হাদিস</option>
              <option value="HIFZ_COMPLETION">হিফজুল কুরআন</option>
              <option value="FAZILAT">ফযীলত</option>
              <option value="OTHER">অন্যান্য</option>
            </select>

            {/* Occupation Filter */}
            <select
              value={filterOccupation}
              onChange={(e) => {
                setFilterOccupation(e.target.value);
                setVisibleCount(PAGE_SIZE);
                setShowAll(false);
              }}
              className="px-3 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
            >
              <option value="ALL">সকল কর্মস্থল / খেদমত</option>
              <option value="IMAM_KHATIB">ইমাম ও খতীব</option>
              <option value="MUHADDIS_TEACHER">মুহাদ্দিস / শিক্ষক</option>
              <option value="HAFIZ_TEACHER">হিফজ শিক্ষক</option>
              <option value="BUSINESS">ব্যবসা ও বাণিজ্য</option>
              <option value="HIGHER_ISLAMIC_STUDIES">উচ্চতর গবেষণা</option>
              <option value="ABROAD_KHEDMAT">প্রবাসে খেদমত</option>
            </select>

            {/* Sorting */}
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as AlumniSortOption)}
                className="bg-transparent text-xs font-bold text-slate-700 focus:outline-hidden"
              >
                <option value="NEWEST">নতুন সংযোজন (সর্বশেষ)</option>
                <option value="YEAR_DESC">পাসের সন (সর্বশেষ)</option>
                <option value="YEAR_ASC">পাসের সন (প্রাচীনতম)</option>
                <option value="NAME_ASC">নামের ক্রমানুসারে (ক-হ)</option>
              </select>
            </div>

            {/* Mahfil Toggle */}
            <button
              type="button"
              onClick={() => {
                setFilterMahfilOnly(!filterMahfilOnly);
                setVisibleCount(PAGE_SIZE);
                setShowAll(false);
              }}
              className={`px-3 py-2 rounded-xl text-xs sm:text-sm font-bold border transition flex items-center gap-1.5 ${
                filterMahfilOnly
                  ? "bg-purple-600 text-white border-purple-600 shadow-xs"
                  : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>মাহফিল তালিকা</span>
            </button>
          </div>
        </div>

        {/* Bulk Actions Bar */}
        <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSelectAll}
              className="inline-flex items-center gap-1.5 text-slate-600 hover:text-emerald-700 font-bold"
            >
              {selectedIds.length === filteredAlumni.length && filteredAlumni.length > 0 ? (
                <CheckSquare className="w-4 h-4 text-emerald-600" />
              ) : (
                <Square className="w-4 h-4 text-slate-400" />
              )}
              <span>সব নির্বাচন ({toBanglaNumber(filteredAlumni.length)})</span>
            </button>
            {selectedIds.length > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[11px]">
                {toBanglaNumber(selectedIds.length)} জন নির্বাচিত
              </span>
            )}
          </div>

          {selectedIds.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => handleBulkMahfil(true)}
                disabled={isPending}
                className="px-2.5 py-1 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 rounded-lg font-bold transition disabled:opacity-50"
              >
                + মাহফিল তালিকায় যুক্ত
              </button>
              <button
                type="button"
                onClick={() => handleBulkMahfil(false)}
                disabled={isPending}
                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-bold transition disabled:opacity-50"
              >
                মাহফিল তালিকা থেকে বাদ
              </button>
              {filterArchiveStatus === "ACTIVE" && (
                <button
                  type="button"
                  onClick={() => handleBulkArchive(true)}
                  disabled={isPending}
                  className="px-2.5 py-1 bg-slate-100 hover:bg-amber-50 hover:text-amber-800 text-slate-700 rounded-lg font-bold transition disabled:opacity-50"
                >
                  একসাথে আর্কাইভ
                </button>
              )}
              {filterArchiveStatus === "ARCHIVED" && (
                <button
                  type="button"
                  onClick={() => handleBulkArchive(false)}
                  disabled={isPending}
                  className="px-2.5 py-1 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-800 text-slate-700 rounded-lg font-bold transition disabled:opacity-50"
                >
                  পুনরুদ্ধার করুন
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const toExport = alumniList.filter((m) => selectedIds.includes(m.id));
                  handleExportCSV(toExport);
                }}
                className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg font-bold transition"
              >
                নির্বাচিতদের CSV ডাউনলোড
              </button>
            </div>
          )}
        </div>
      </div>

      {/* PRINT-ONLY HEADER */}
      <div className="hidden print:block mb-6 border-b pb-4 text-center">
        <h2 className="text-xl font-bold">মাদরাসা ফারিগীন ও অ্যালামনাই রেজিস্টার</h2>
        <p className="text-xs text-slate-600 mt-1">
          তারিখ: {new Date().toLocaleDateString("bn-BD")} | মোট তালিকাভুক্ত: {toBanglaNumber(filteredAlumni.length)} জন
        </p>
      </div>

      {/* Alumni Members Cards Grid */}
      {filteredAlumni.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center print:hidden">
          <UserCheck className="w-12 h-12 text-slate-300 mx-auto mb-3" />
          <h3 className="font-bold text-slate-800 text-base">
            {alumniList.length === 0
              ? "এখনো কোনো ফারিগীন সদস্য যুক্ত করা হয়নি"
              : "কোনো ফারিগীন সদস্য পাওয়া যায়নি"}
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
            {alumniList.length === 0
              ? "নতুন ফারিগীন সদস্য যুক্ত করে আপনার মাদরাসার প্রাক্তন শিক্ষার্থী ডিরেক্টরি শুরু করুন।"
              : "আপনার অনুসন্ধান বা ফিল্টারের সাথে মিল রেখে কোনো রেকর্ড নেই। ফিল্টার পরিবর্তন করুন অথবা নতুন ফারিগীন সদস্য যুক্ত করুন।"}
          </p>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="mt-4 px-4 py-2 bg-emerald-600 text-white rounded-xl text-xs font-bold inline-flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            <span>+ নতুন তৈরি করুন</span>
          </button>
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredAlumni.map((member, index) => {
            const isSelected = selectedIds.includes(member.id);
            const isHiddenByPagination = !showAll && index >= visibleCount;
            const yearLabel = member.graduation_year_hijri?.trim()
              ? member.graduation_year_hijri.trim()
              : member.graduation_year_ce?.trim()
                ? `${toBanglaNumber(member.graduation_year_ce.trim())} ইংরেজি`
                : "";
            return (
              <div
                key={member.id}
                className={`bg-white rounded-2xl border transition shadow-xs hover:shadow-md p-5 flex-col justify-between group relative ${
                  isHiddenByPagination ? "hidden print:flex" : "flex"
                } ${
                  isSelected ? "border-emerald-600 ring-2 ring-emerald-500/20 bg-emerald-50/10" : "border-slate-200 hover:border-emerald-500/60"
                } ${member.is_archived ? "opacity-75 bg-slate-50/80" : ""}`}
              >
                <div>
                  {/* Card Top: Checkbox, Badges & Year */}
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => toggleSelect(member.id)}
                        className="text-slate-400 hover:text-emerald-600 transition print:hidden"
                        title="নির্বাচন করুন"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-300 hover:text-slate-500" />
                        )}
                      </button>
                      {getGraduationBadge(member.graduation_type)}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {member.is_archived && (
                        <span className="text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-md">
                          আর্কাইভ
                        </span>
                      )}
                      {yearLabel && (
                        <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2.5 py-0.5 rounded-full">
                          {yearLabel}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Name and Designation */}
                  <h3
                    onClick={() => setViewingMember(member)}
                    className="text-base font-black text-slate-900 group-hover:text-emerald-700 transition cursor-pointer flex items-center justify-between"
                  >
                    <span>{member.name_bn}</span>
                  </h3>
                  {member.name_en && (
                    <p className="text-xs text-slate-400 font-medium">{member.name_en}</p>
                  )}

                  {/* Current Occupation / Khedmat Box */}
                  <div className="mt-3 p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-1.5">
                    <div className="flex items-start gap-2 text-xs">
                      <Briefcase className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        {member.designation_title?.trim() && (
                          <span className="font-bold text-slate-800 block">{member.designation_title.trim()}</span>
                        )}
                        <span className="text-slate-500 block text-[11px]">
                          {getOccupationBadge(member.current_occupation_type)}
                        </span>
                      </div>
                    </div>

                    {member.institution_or_org && (
                      <div className="flex items-start gap-2 text-xs text-slate-600">
                        <Building className="w-3.5 h-3.5 text-teal-600 shrink-0 mt-0.5" />
                        <span>{member.institution_or_org}</span>
                      </div>
                    )}

                    {(member.district || member.present_address) && (
                      <div className="flex items-start gap-2 text-[11px] text-slate-500">
                        <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                        <span>{member.district ? `জেলা: ${member.district}` : member.present_address}</span>
                      </div>
                    )}
                  </div>

                  {/* Contact Pills */}
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    <div className="inline-flex items-center rounded-lg bg-emerald-50 text-emerald-800 font-bold">
                      <a
                        href={`tel:${member.phone}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 hover:bg-emerald-100 rounded-l-lg transition"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>{member.phone}</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopyPhone(member.phone)}
                        className="p-1.5 hover:bg-emerald-200/60 rounded-r-lg border-l border-emerald-200 transition"
                        title="ফোন নম্বর কপি করুন"
                      >
                        {copiedPhone === member.phone ? (
                          <Check className="w-3 h-3 text-emerald-700" />
                        ) : (
                          <Copy className="w-3 h-3 text-emerald-600" />
                        )}
                      </button>
                    </div>

                    {member.blood_group && (
                      <span className="px-2 py-1 rounded-lg bg-rose-50 text-rose-700 font-bold text-[11px]">
                        গ্রুপ: {member.blood_group}
                      </span>
                    )}
                  </div>

                  {/* Engagement Tags */}
                  <div className="mt-3 flex flex-wrap gap-1.5 text-[10px] font-bold">
                    {member.mahfil_invite_preferred && (
                      <span className="px-2 py-0.5 rounded-md bg-purple-50 text-purple-700 border border-purple-200">
                        ✓ মাহফিলে আমন্ত্রণ
                      </span>
                    )}
                    {member.is_active_donor && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                        ★ মাদরাসার দাতা
                      </span>
                    )}
                    {member.willing_to_mentor && (
                      <span className="px-2 py-0.5 rounded-md bg-teal-50 text-teal-800 border border-teal-200">
                        ✓ তাদরীব ও পরামর্শ
                      </span>
                    )}
                  </div>

                  {member.notes_or_achievements && (
                    <p className="mt-2 text-[11px] text-slate-500 line-clamp-2 italic">
                      "{member.notes_or_achievements}"
                    </p>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between print:hidden">
                  <div className="flex items-center gap-1.5">
                    {/* View Details */}
                    <button
                      type="button"
                      onClick={() => setViewingMember(member)}
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                      title="বিস্তারিত দেখুন"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">বিস্তারিত</span>
                    </button>

                    {/* Edit */}
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(member)}
                      className="px-2.5 py-1.5 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-700 rounded-lg text-xs font-bold transition flex items-center gap-1"
                      title="সম্পাদনা করুন"
                    >
                      <Edit className="w-3.5 h-3.5" />
                      <span>সম্পাদনা</span>
                    </button>

                    {/* Archive / Restore */}
                    <button
                      type="button"
                      onClick={() => handleToggleArchive(member)}
                      className="p-1.5 text-slate-400 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition"
                      title={member.is_archived ? "পুনরুদ্ধার করুন" : "আর্কাইভ করুন"}
                    >
                      {member.is_archived ? (
                        <RotateCcw className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <Archive className="w-3.5 h-3.5" />
                      )}
                    </button>

                    {/* Delete */}
                    <button
                      type="button"
                      onClick={() => {
                        setMemberToDelete(member);
                        setIsDeleteModalOpen(true);
                      }}
                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                      title="মুছে ফেলুন"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <a
                    href={`https://wa.me/88${member.phone.replace(/[^0-9]/g, "")}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg transition text-xs font-bold"
                    title="WhatsApp বার্তা পাঠান"
                  >
                    <Share2 className="w-4 h-4" />
                  </a>
                </div>
              </div>
            );
          })}
        </div>

        {/* Pagination / Show All Bar */}
        {filteredAlumni.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white px-4 py-3 rounded-2xl border border-slate-200 text-xs print:hidden">
            <span className="text-slate-600 font-medium">
              দেখানো হচ্ছে {toBanglaNumber(visibleAlumni.length)} / {toBanglaNumber(filteredAlumni.length)} জন ফারিগীন
            </span>
            <div className="flex items-center gap-2">
              {!showAll && visibleAlumni.length < filteredAlumni.length ? (
                <>
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
                    className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition"
                  >
                    আরও দেখুন
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAll(true)}
                    className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition"
                  >
                    সব দেখুন ({toBanglaNumber(filteredAlumni.length)})
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setShowAll(false);
                    setVisibleCount(PAGE_SIZE);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition"
                >
                  সংকুচিত করুন
                </button>
              )}
            </div>
          </div>
        )}
        </>
      )}

      {/* VIEW FULL PROFILE MODAL */}
      {viewingMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl border border-slate-200 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                {viewingMember.photo_url?.trim() && !failedPhotoIds[viewingMember.id] ? (
                  <img
                    src={viewingMember.photo_url.trim()}
                    alt={viewingMember.name_bn}
                    onError={() =>
                      setFailedPhotoIds((prev) => ({ ...prev, [viewingMember.id]: true }))
                    }
                    className="w-12 h-12 rounded-2xl object-cover border border-emerald-200 shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-lg shrink-0">
                    {getAlumniInitials(viewingMember.name_bn)}
                  </div>
                )}
                <div>
                  <h3 className="text-xl font-black text-slate-900">{viewingMember.name_bn}</h3>
                  {viewingMember.name_en && (
                    <p className="text-xs text-slate-400">{viewingMember.name_en}</p>
                  )}
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    {getGraduationBadge(viewingMember.graduation_type)}
                    {(viewingMember.graduation_year_hijri?.trim() || viewingMember.graduation_year_ce?.trim()) && (
                      <span className="text-xs font-bold text-slate-500">
                        পাসের সন:{" "}
                        {viewingMember.graduation_year_hijri?.trim() ||
                          toBanglaNumber(viewingMember.graduation_year_ce.trim())}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewingMember(null)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                ✕
              </button>
            </div>

            <div className="mt-6 space-y-4 text-xs sm:text-sm">
              {/* Profession and Organization */}
              <div className="p-4 bg-emerald-50/50 rounded-2xl border border-emerald-100">
                <h4 className="font-bold text-emerald-950 mb-2 flex items-center gap-2">
                  <Briefcase className="w-4 h-4 text-emerald-700" />
                  <span>বর্তমান খেদমত ও কর্মস্থল</span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-700">
                  {viewingMember.designation_title?.trim() && (
                    <div>
                      <span className="text-slate-400 block text-[11px]">পদবি</span>
                      <span className="font-bold text-slate-900">{viewingMember.designation_title.trim()}</span>
                    </div>
                  )}
                  <div>
                    <span className="text-slate-400 block text-[11px]">খেদমতের ধরণ</span>
                    <span className="font-semibold">{getOccupationBadge(viewingMember.current_occupation_type)}</span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-slate-400 block text-[11px]">প্রতিষ্ঠান / মসজিদ</span>
                    <span className="font-semibold text-slate-900">{viewingMember.institution_or_org || "—"}</span>
                  </div>
                  {viewingMember.workplace_address && (
                    <div className="sm:col-span-2">
                      <span className="text-slate-400 block text-[11px]">কর্মস্থলের পূর্ণ ঠিকানা</span>
                      <span>{viewingMember.workplace_address}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Contact Information */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
                <h4 className="font-bold text-slate-900 mb-2 flex items-center gap-2">
                  <Phone className="w-4 h-4 text-teal-600" />
                  <span>যোগাযোগের বিবরণ</span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-700">
                  <div>
                    <span className="text-slate-400 block text-[11px]">প্রধান মোবাইল নম্বর</span>
                    <div className="flex items-center gap-2 mt-0.5">
                      <a href={`tel:${viewingMember.phone}`} className="font-bold text-emerald-700 hover:underline">
                        {viewingMember.phone}
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopyPhone(viewingMember.phone)}
                        className="text-slate-400 hover:text-emerald-600"
                        title="কপি করুন"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {viewingMember.alternative_phone && (
                    <div>
                      <span className="text-slate-400 block text-[11px]">বিকল্প মোবাইল</span>
                      <span className="font-semibold">{viewingMember.alternative_phone}</span>
                    </div>
                  )}
                  {viewingMember.email && (
                    <div>
                      <span className="text-slate-400 block text-[11px]">ইমেইল</span>
                      <span>{viewingMember.email}</span>
                    </div>
                  )}
                  {viewingMember.blood_group && (
                    <div>
                      <span className="text-slate-400 block text-[11px]">রক্তের গ্রুপ</span>
                      <span className="font-bold text-rose-600">{viewingMember.blood_group}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Addresses */}
              <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100">
                <h4 className="font-bold text-slate-900 mb-2 flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-rose-500" />
                  <span>ঠিকানা সংক্রান্ত তথ্য</span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-700">
                  <div>
                    <span className="text-slate-400 block text-[11px]">নিজ জেলা</span>
                    <span className="font-bold">{viewingMember.district || "—"}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[11px]">বর্তমান ঠিকানা</span>
                    <span>{viewingMember.present_address || "—"}</span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-slate-400 block text-[11px]">স্থায়ী ঠিকানা</span>
                    <span>{viewingMember.permanent_address || "—"}</span>
                  </div>
                </div>
              </div>

              {/* Notes and Madrasa Engagement */}
              <div className="p-4 bg-purple-50/50 rounded-2xl border border-purple-100">
                <h4 className="font-bold text-purple-950 mb-2">মাদরাসার সাথে সংশ্লিষ্টতা ও মূল্যায়ন</h4>
                <div className="flex flex-wrap gap-2 mb-2">
                  <span className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                    viewingMember.mahfil_invite_preferred ? "bg-purple-100 text-purple-800" : "bg-slate-100 text-slate-500"
                  }`}>
                    {viewingMember.mahfil_invite_preferred ? "✓ মাহফিলে আমন্ত্রণ তালিকাভুক্ত" : "✗ মাহফিল তালিকার বাইরে"}
                  </span>
                  <span className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                    viewingMember.is_active_donor ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-500"
                  }`}>
                    {viewingMember.is_active_donor ? "★ নিয়মিত দাতা ও শুভাকাঙ্ক্ষী" : "সাধারণ সদস্য"}
                  </span>
                  <span className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                    viewingMember.willing_to_mentor ? "bg-teal-100 text-teal-800" : "bg-slate-100 text-slate-500"
                  }`}>
                    {viewingMember.willing_to_mentor ? "✓ দিকনির্দেশনা ও তালিম প্রদানে আগ্রহী" : "পরামর্শে অনীহা"}
                  </span>
                </div>
                {viewingMember.notes_or_achievements && (
                  <p className="text-xs text-slate-600 italic mt-2 bg-white/80 p-3 rounded-xl border border-purple-100">
                    "{viewingMember.notes_or_achievements}"
                  </p>
                )}
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  const m = viewingMember;
                  setViewingMember(null);
                  handleOpenEdit(m);
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 text-slate-700 rounded-xl text-xs font-bold transition flex items-center gap-1.5"
              >
                <Edit className="w-3.5 h-3.5" />
                <span>সম্পাদনা করুন</span>
              </button>
              <button
                type="button"
                onClick={() => setViewingMember(null)}
                className="px-5 py-2 bg-slate-800 text-white rounded-xl text-xs font-bold hover:bg-slate-900 transition"
              >
                বন্ধ করুন
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CREATE / EDIT MODAL */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl border border-slate-200 my-8">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center">
                  <GraduationCap className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-900">
                    {selectedMember ? "ফারিগীন সদস্যের তথ্য সম্পাদনা" : "+ নতুন ফারিগীন সদস্য তৈরি করুন"}
                  </h3>
                  <p className="text-xs text-slate-500">প্রাক্তন শিক্ষার্থীর কর্মস্থল, খেদমত ও যোগাযোগ তথ্য সংরক্ষণ করুন</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1"
              >
                ✕
              </button>
            </div>

            {formError && (
              <div className="mt-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            {formSuccess && (
              <div className="mt-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{formSuccess}</span>
              </div>
            )}

            <form onSubmit={handleFormSubmit} className="mt-5 space-y-4">
              {/* Row 1: Names */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    শিক্ষার্থীর পূর্ণ নাম (বাংলায়) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="উদাঃ মাওলানা আব্দুল্লাহ আল মামুন"
                    value={formData.name_bn || ""}
                    onChange={(e) => setFormData({ ...formData, name_bn: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    ইংরেজিতে নাম (ঐচ্ছিক)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Maulana Abdullah Al Mamun"
                    value={formData.name_en || ""}
                    onChange={(e) => setFormData({ ...formData, name_en: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
              </div>

              {/* Row 2: Graduation Type & Years */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    ফারেগীন বিভাগ <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={formData.graduation_type || "DAWRA_HADITH"}
                    onChange={(e) => setFormData({ ...formData, graduation_type: e.target.value as any })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="DAWRA_HADITH">দাওরায়ে হাদিস (মাস্টার্স সমমান)</option>
                    <option value="HIFZ_COMPLETION">হিফজুল কুরআন সমাপ্ত</option>
                    <option value="FAZILAT">ফযীলত জামাত</option>
                    <option value="SANWIYA">সানাবিয়া জামাত</option>
                    <option value="OTHER">অন্যান্য বিভাগ</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    হিজরি শিক্ষাবর্ষ
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ ১৪৪৬ হিজরি"
                    value={formData.graduation_year_hijri || ""}
                    onChange={(e) => setFormData({ ...formData, graduation_year_hijri: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    ইংরেজি সন
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ ২০২৪"
                    value={formData.graduation_year_ce || ""}
                    onChange={(e) => setFormData({ ...formData, graduation_year_ce: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
              </div>

              {/* Row 3: Contacts (Phone, Alt Phone, Email, Blood Group) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    মোবাইল নম্বর <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="017XXXXXXXX"
                    value={formData.phone || ""}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    বিকল্প মোবাইল (ঐচ্ছিক)
                  </label>
                  <input
                    type="tel"
                    placeholder="018XXXXXXXX"
                    value={formData.alternative_phone || ""}
                    onChange={(e) => setFormData({ ...formData, alternative_phone: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    ইমেইল (ঐচ্ছিক)
                  </label>
                  <input
                    type="email"
                    placeholder="example@email.com"
                    value={formData.email || ""}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    রক্তের গ্রুপ
                  </label>
                  <select
                    value={formData.blood_group || ""}
                    onChange={(e) => setFormData({ ...formData, blood_group: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="">সিলেক্ট করুন</option>
                    <option value="A+">A+</option>
                    <option value="A-">A-</option>
                    <option value="B+">B+</option>
                    <option value="B-">B-</option>
                    <option value="O+">O+</option>
                    <option value="O-">O-</option>
                    <option value="AB+">AB+</option>
                    <option value="AB-">AB-</option>
                  </select>
                </div>
              </div>

              {/* Row 4: Current Khedmat & Work */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    বর্তমান খেদমত / পেশার ধরণ
                  </label>
                  <select
                    value={formData.current_occupation_type || "IMAM_KHATIB"}
                    onChange={(e) => setFormData({ ...formData, current_occupation_type: e.target.value as any })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="IMAM_KHATIB">ইমাম ও খতীব</option>
                    <option value="MUHADDIS_TEACHER">মুহাদ্দিস / কিতাব শিক্ষক</option>
                    <option value="HAFIZ_TEACHER">হিফজ শিক্ষক / তারাবীহ ইমাম</option>
                    <option value="BUSINESS">ব্যবসা ও বাণিজ্য</option>
                    <option value="HIGHER_ISLAMIC_STUDIES">উচ্চতর ইসলামিক গবেষণা (ইফতা)</option>
                    <option value="ABROAD_KHEDMAT">প্রবাসে দ্বীনি খেদমত</option>
                    <option value="OTHER">অন্যান্য পেশা / খেদমত</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    বর্তমান পদবি
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ ইমাম ও খতীব / মুহাদ্দিস"
                    value={formData.designation_title || ""}
                    onChange={(e) => setFormData({ ...formData, designation_title: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    বর্তমান কর্মস্থল / মসজিদ / প্রতিষ্ঠান
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ বায়তুল আমান জামে মসজিদ"
                    value={formData.institution_or_org || ""}
                    onChange={(e) => setFormData({ ...formData, institution_or_org: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
              </div>

              {/* Row 5: District, Workplace, Present & Permanent Addresses */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    নিজ জেলা
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ ফেনী, কুমিল্লা, ময়মনসিংহ"
                    value={formData.district || ""}
                    onChange={(e) => setFormData({ ...formData, district: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    বর্তমান কর্মস্থলের পূর্ণ ঠিকানা
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ মিরপুর-১, ঢাকা"
                    value={formData.workplace_address || ""}
                    onChange={(e) => setFormData({ ...formData, workplace_address: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    বর্তমান ঠিকানা
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ বাসা/রোড, থানা, জেলা"
                    value={formData.present_address || ""}
                    onChange={(e) => setFormData({ ...formData, present_address: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    স্থায়ী ঠিকানা
                  </label>
                  <input
                    type="text"
                    placeholder="উদাঃ গ্রাম, ডাকঘর, উপজেলা, জেলা"
                    value={formData.permanent_address || ""}
                    onChange={(e) => setFormData({ ...formData, permanent_address: e.target.value })}
                    className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                  />
                </div>
              </div>

              {/* Row 6: Madrasa Support Toggles */}
              <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 space-y-2">
                <p className="text-xs font-bold text-slate-800">মাদরাসার সাথে সংশ্লিষ্টতা ও অংশগ্রহণ:</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.mahfil_invite_preferred)}
                      onChange={(e) => setFormData({ ...formData, mahfil_invite_preferred: e.target.checked })}
                      className="w-4 h-4 text-emerald-600 rounded-sm focus:ring-emerald-500"
                    />
                    <span className="text-xs text-slate-700 font-semibold">বার্ষিক মাহফিলে আমন্ত্রণ</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.is_active_donor)}
                      onChange={(e) => setFormData({ ...formData, is_active_donor: e.target.checked })}
                      className="w-4 h-4 text-emerald-600 rounded-sm focus:ring-emerald-500"
                    />
                    <span className="text-xs text-slate-700 font-semibold">মাদরাসার নিয়মিত দাতা</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.willing_to_mentor)}
                      onChange={(e) => setFormData({ ...formData, willing_to_mentor: e.target.checked })}
                      className="w-4 h-4 text-emerald-600 rounded-sm focus:ring-emerald-500"
                    />
                    <span className="text-xs text-slate-700 font-semibold">দিকনির্দেশনা ও তালিম প্রদান</span>
                  </label>
                </div>
              </div>

              {/* Row 7: Notes */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  বিশেষ খেদমত, সাফল্য ও মূল্যায়ন নোট
                </label>
                <textarea
                  rows={2}
                  placeholder="উদাঃ কেন্দ্রীয় পরীক্ষায় মেধা তালিকায় ১ম বিভাগ, চমৎকার ওয়াজ ও কিরাত পরিবেশন করেন..."
                  value={formData.notes_or_achievements || ""}
                  onChange={(e) => setFormData({ ...formData, notes_or_achievements: e.target.value })}
                  className="w-full px-3.5 py-2 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white"
                />
              </div>

              {/* Modal Buttons */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 text-xs sm:text-sm font-bold transition"
                >
                  বাতিল করুন
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-bold shadow-lg shadow-emerald-950/30 transition disabled:opacity-50 flex items-center gap-2"
                >
                  {isPending ? "সংরক্ষণ হচ্ছে..." : selectedMember ? "হালনাগাদ সম্পন্ন করুন" : "+ সংরক্ষণ করুন"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {isDeleteModalOpen && memberToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 text-center">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-3">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900">ফারিগীন সদস্য মুছে ফেলতে চান?</h3>
            <p className="text-xs text-slate-500 mt-1">
              <strong>{memberToDelete.name_bn}</strong>-এর যাবতীয় রেকর্ড ডিরেক্টরি থেকে স্থায়ীভাবে মুছে যাবে।
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 text-xs font-bold"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={isPending}
                onClick={handleConfirmDelete}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs disabled:opacity-50"
              >
                {isPending ? "মুছে ফেলা হচ্ছে..." : "হ্যাঁ, মুছে ফেলুন"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
