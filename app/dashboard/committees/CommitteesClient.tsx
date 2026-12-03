"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Users,
  Plus,
  Edit3,
  Power,
  UserPlus,
  Trash2,
  Calendar,
  Clock,
  FileText,
  Printer,
  Search,
  CheckCircle2,
  AlertCircle,
  X,
  ClipboardList,
  Camera,
} from "lucide-react";
import {
  COMMITTEE_TYPE_LABELS,
  MEMBER_ROLE_PRESETS,
  filterMeetingsByKeyword,
  getUpcomingMeetings,
  type CommitteeMeetingRecord,
  type CommitteeMember,
  type CommitteeRecord,
  type CommitteeType,
} from "@/lib/committees";
import {
  createCommittee,
  updateCommittee,
  addCommitteeMember,
  updateCommitteeMember,
  removeCommitteeMember,
  recordCommitteeMeeting,
  updateCommitteeMeeting,
  getCommitteesWorkspaceData,
  type CommitteeMadrasaInfo,
  type CommitteesWorkspaceData,
} from "@/app/actions/committees";
import { toBanglaNumber } from "@/lib/numberToBangla";
import SafeLogo from "@/components/print/SafeLogo";
import ImageUploader from "@/components/ImageUploader";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-changes-guard";

function getMemberInitials(name: string): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "স";
  if (parts.length === 1) return Array.from(parts[0])[0] || "স";
  return `${Array.from(parts[0])[0] || ""}${Array.from(parts[1])[0] || ""}` || "স";
}

function MemberAvatar({
  name,
  photoUrl,
  size = "sm",
}: {
  name: string;
  photoUrl?: string;
  size?: "sm" | "lg";
}) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [photoUrl]);

  const dimClass =
    size === "lg" ? "w-16 h-16 text-lg" : "w-9 h-9 text-xs";
  const cleanUrl = typeof photoUrl === "string" ? photoUrl.trim() : "";

  if (!cleanUrl || hasError) {
    return (
      <div
        className={`${dimClass} rounded-full bg-indigo-100 text-indigo-700 font-bold flex items-center justify-center shrink-0 select-none border border-indigo-200`}
        aria-label={name}
      >
        {getMemberInitials(name)}
      </div>
    );
  }

  return (
    <div
      className={`${dimClass} rounded-full overflow-hidden shrink-0 border border-slate-200 bg-slate-100`}
    >
      <img
        src={cleanUrl}
        alt={name}
        className="w-full h-full object-cover"
        referrerPolicy="no-referrer"
        onError={() => setHasError(true)}
      />
    </div>
  );
}

export default function CommitteesClient({
  initialData,
}: {
  initialData: CommitteesWorkspaceData;
}) {
  const [committees, setCommittees] = useState<CommitteeRecord[]>(
    initialData.committees || []
  );
  const [meetings, setMeetings] = useState<CommitteeMeetingRecord[]>(
    initialData.meetings || []
  );
  const [staff] = useState(initialData.staff || []);
  const [todayDate] = useState(initialData.todayDate);
  const [madrasaName, setMadrasaName] = useState(initialData.madrasaName);
  const [madrasaInfo, setMadrasaInfo] = useState<CommitteeMadrasaInfo>(
    initialData.madrasaInfo || {
      name: initialData.madrasaName || "মাদ্রাসা",
      address: "",
      phone: "",
      logo_url: "",
      registration_no: "",
    }
  );

  const [selectedCommitteeId, setSelectedCommitteeId] = useState<string>(
    initialData.committees?.[0]?.id || ""
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [printableMeetingId, setPrintableMeetingId] = useState<string | null>(
    null
  );

  const [toast, setToast] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Committee Create / Edit Modal
  const [showCommitteeModal, setShowCommitteeModal] = useState(false);
  const [editingCommittee, setEditingCommittee] =
    useState<CommitteeRecord | null>(null);
  const [cmtName, setCmtName] = useState("");
  const [cmtType, setCmtType] = useState<CommitteeType>("shura");
  const [cmtFormedDate, setCmtFormedDate] = useState(initialData.todayDate);
  const [savingCommittee, setSavingCommittee] = useState(false);

  // Member Add Modal
  const [showMemberModal, setShowMemberModal] = useState(false);
  const [memberSource, setMemberSource] = useState<"community" | "staff">(
    "community"
  );
  const [memberStaffId, setMemberStaffId] = useState("");
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState("সদস্য");
  const [memberPhone, setMemberPhone] = useState("");
  const [memberPhotoUrl, setMemberPhotoUrl] = useState("");
  const [savingMember, setSavingMember] = useState(false);

  // Member Profile / Edit Modal
  const [editingMember, setEditingMember] = useState<CommitteeMember | null>(
    null
  );
  const [editMemberName, setEditMemberName] = useState("");
  const [editMemberRole, setEditMemberRole] = useState("সদস্য");
  const [editMemberPhone, setEditMemberPhone] = useState("");
  const [editMemberPhotoUrl, setEditMemberPhotoUrl] = useState("");
  const [savingEditMember, setSavingEditMember] = useState(false);

  // Meeting Create / Edit Modal
  const [showMeetingModal, setShowMeetingModal] = useState(false);
  const [editingMeeting, setEditingMeeting] =
    useState<CommitteeMeetingRecord | null>(null);
  const [mtgCommitteeId, setMtgCommitteeId] = useState("");
  const [mtgDate, setMtgDate] = useState(initialData.todayDate);
  const [mtgTime, setMtgTime] = useState("");
  const [mtgTitle, setMtgTitle] = useState("");
  const [mtgAgenda, setMtgAgenda] = useState("");
  const [mtgMinutes, setMtgMinutes] = useState("");
  const [mtgDecisionsText, setMtgDecisionsText] = useState("");
  const [mtgAttendees, setMtgAttendees] = useState<string[]>([]);
  const [savingMeeting, setSavingMeeting] = useState(false);

  const isAddMemberDirty =
    showMemberModal &&
    Boolean(
      memberName.trim() ||
        memberPhone.trim() ||
        memberPhotoUrl.trim() ||
        memberRole !== "সদস্য",
    );
  const isEditMemberDirty = Boolean(
    editingMember &&
      (editMemberName !== editingMember.name ||
        editMemberRole !== (editingMember.role || "সদস্য") ||
        editMemberPhone !== (editingMember.phone || "") ||
        editMemberPhotoUrl !== (editingMember.photo_url || "")),
  );
  const isMeetingDirty =
    showMeetingModal &&
    (editingMeeting
      ? mtgDate !== editingMeeting.date ||
        mtgTime !== (editingMeeting.time || "") ||
        mtgTitle !== editingMeeting.title ||
        mtgAgenda !== (editingMeeting.agenda || "") ||
        mtgMinutes !== (editingMeeting.minutes || "") ||
        mtgDecisionsText !== (editingMeeting.decisions || []).join("\n") ||
        JSON.stringify(mtgAttendees) !==
          JSON.stringify(editingMeeting.attendee_member_ids || [])
      : Boolean(
          mtgTitle.trim() ||
            mtgAgenda.trim() ||
            mtgMinutes.trim() ||
            mtgDecisionsText.trim() ||
            mtgTime.trim() ||
            mtgAttendees.length > 0,
        ));

  useUnsavedChangesGuard(
    isAddMemberDirty || isEditMemberDirty || isMeetingDirty,
    "committees-modal",
  );

  const committeeById = useMemo(
    () => new Map(committees.map((c) => [c.id, c])),
    [committees]
  );

  const selectedCommittee = useMemo(
    () =>
      committeeById.get(selectedCommitteeId) || committees[0] || null,
    [committeeById, selectedCommitteeId, committees]
  );

  const upcomingMeetings = useMemo(
    () => getUpcomingMeetings(meetings, todayDate),
    [meetings, todayDate]
  );

  const visibleMeetings = useMemo(() => {
    const base = selectedCommittee
      ? meetings.filter((m) => m.committee_id === selectedCommittee.id)
      : meetings;
    return filterMeetingsByKeyword(base, searchQuery);
  }, [meetings, selectedCommittee, searchQuery]);

  const printableMeeting = useMemo(
    () => meetings.find((m) => m.id === printableMeetingId) || null,
    [meetings, printableMeetingId]
  );
  const printableCommittee = useMemo(
    () =>
      printableMeeting
        ? committeeById.get(printableMeeting.committee_id) || null
        : null,
    [printableMeeting, committeeById]
  );

  async function refreshData(selectId?: string) {
    const fresh = await getCommitteesWorkspaceData();
    setCommittees(fresh.committees || []);
    setMeetings(fresh.meetings || []);
    if (fresh.madrasaName) setMadrasaName(fresh.madrasaName);
    if (fresh.madrasaInfo) setMadrasaInfo(fresh.madrasaInfo);
    if (selectId) {
      setSelectedCommitteeId(selectId);
    } else if (
      !fresh.committees.some((c) => c.id === selectedCommitteeId) &&
      fresh.committees[0]
    ) {
      setSelectedCommitteeId(fresh.committees[0].id);
    }
  }

  function openCreateCommittee() {
    setEditingCommittee(null);
    setCmtName("");
    setCmtType("shura");
    setCmtFormedDate(todayDate);
    setShowCommitteeModal(true);
  }

  function openEditCommittee(c: CommitteeRecord) {
    setEditingCommittee(c);
    setCmtName(c.name);
    setCmtType(c.type);
    setCmtFormedDate(c.formed_date || todayDate);
    setShowCommitteeModal(true);
  }

  async function handleSaveCommittee(e: React.FormEvent) {
    e.preventDefault();
    setSavingCommittee(true);
    setToast(null);
    try {
      if (editingCommittee) {
        const res = await updateCommittee(editingCommittee.id, {
          name: cmtName,
          type: cmtType,
          formed_date: cmtFormedDate,
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setShowCommitteeModal(false);
        setToast({ type: "success", text: `‘${cmtName.trim()}’ আপডেট করা হয়েছে।` });
        await refreshData(editingCommittee.id);
      } else {
        const res = await createCommittee({
          name: cmtName,
          type: cmtType,
          formed_date: cmtFormedDate,
        });
        if (res.error || !res.committee) {
          setToast({ type: "error", text: res.error || "কমিটি তৈরি ব্যর্থ।" });
          return;
        }
        setShowCommitteeModal(false);
        setToast({
          type: "success",
          text: `নতুন কমিটি ‘${res.committee.name}’ তৈরি হয়েছে।`,
        });
        await refreshData(res.committee.id);
      }
    } finally {
      setSavingCommittee(false);
    }
  }

  async function handleToggleCommitteeActive(c: CommitteeRecord) {
    setToast(null);
    const res = await updateCommittee(c.id, { is_active: !c.is_active });
    if (res.error) {
      setToast({ type: "error", text: res.error });
      return;
    }
    setToast({
      type: "success",
      text: `‘${c.name}’ এখন ${!c.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"} করা হয়েছে।`,
    });
    await refreshData(c.id);
  }

  function openAddMemberModal() {
    if (!selectedCommittee) return;
    setMemberSource("community");
    setMemberStaffId(staff[0]?.id || "");
    setMemberName("");
    setMemberRole("সদস্য");
    setMemberPhone("");
    setMemberPhotoUrl("");
    setShowMemberModal(true);
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCommittee) return;
    setSavingMember(true);
    setToast(null);
    try {
      const chosenStaff =
        memberSource === "staff"
          ? staff.find((s) => s.id === memberStaffId)
          : null;
      const finalName = chosenStaff ? chosenStaff.name : memberName.trim();
      const finalPhone =
        memberPhone.trim() || chosenStaff?.phone || "";

      const res = await addCommitteeMember(selectedCommittee.id, {
        name: finalName,
        role: memberRole.trim() || "সদস্য",
        staff_id: chosenStaff ? chosenStaff.id : null,
        phone: finalPhone,
        photo_url: memberPhotoUrl.trim() || undefined,
      });
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setShowMemberModal(false);
      setToast({
        type: "success",
        text: `${finalName} কে সদস্য হিসেবে যোগ করা হয়েছে।`,
      });
      await refreshData(selectedCommittee.id);
    } finally {
      setSavingMember(false);
    }
  }

  function openEditMemberModal(m: CommitteeMember) {
    setEditingMember(m);
    setEditMemberName(m.name);
    setEditMemberRole(m.role || "সদস্য");
    setEditMemberPhone(m.phone || "");
    setEditMemberPhotoUrl(m.photo_url || "");
  }

  async function handleUpdateMember(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCommittee || !editingMember) return;
    setSavingEditMember(true);
    setToast(null);
    try {
      const res = await updateCommitteeMember(
        selectedCommittee.id,
        editingMember.id,
        {
          name: editMemberName.trim(),
          role: editMemberRole.trim() || "সদস্য",
          phone: editMemberPhone.trim(),
          photo_url: editMemberPhotoUrl.trim() || null,
        }
      );
      if (res.error) {
        setToast({ type: "error", text: res.error });
        return;
      }
      setEditingMember(null);
      setToast({
        type: "success",
        text: `${editMemberName.trim()} এর তথ্য আপডেট করা হয়েছে।`,
      });
      await refreshData(selectedCommittee.id);
    } finally {
      setSavingEditMember(false);
    }
  }

  async function handleRemoveMember(memberId: string, name: string) {
    if (!selectedCommittee) return;
    setToast(null);
    const res = await removeCommitteeMember(selectedCommittee.id, memberId);
    if (res.error) {
      setToast({ type: "error", text: res.error });
      return;
    }
    setToast({
      type: "success",
      text: `${name} কে কমিটি থেকে বাদ দেওয়া হয়েছে।`,
    });
    await refreshData(selectedCommittee.id);
  }

  function openCreateMeeting(committeeId?: string) {
    const targetId = committeeId || selectedCommittee?.id || committees[0]?.id || "";
    if (!targetId) {
      setToast({ type: "error", text: "প্রথমে একটি কমিটি তৈরি করুন।" });
      return;
    }
    setEditingMeeting(null);
    setMtgCommitteeId(targetId);
    setMtgDate(todayDate);
    setMtgTime("");
    setMtgTitle("");
    setMtgAgenda("");
    setMtgMinutes("");
    setMtgDecisionsText("");
    setMtgAttendees([]);
    setShowMeetingModal(true);
  }

  function openEditMeeting(m: CommitteeMeetingRecord) {
    setEditingMeeting(m);
    setMtgCommitteeId(m.committee_id);
    setMtgDate(m.date);
    setMtgTime(m.time || "");
    setMtgTitle(m.title);
    setMtgAgenda(m.agenda || "");
    setMtgMinutes(m.minutes || "");
    setMtgDecisionsText((m.decisions || []).join("\n"));
    setMtgAttendees(m.attendee_member_ids || []);
    setShowMeetingModal(true);
  }

  function toggleAttendee(memberId: string) {
    setMtgAttendees((prev) =>
      prev.includes(memberId)
        ? prev.filter((id) => id !== memberId)
        : [...prev, memberId]
    );
  }

  async function handleSaveMeeting(e: React.FormEvent) {
    e.preventDefault();
    setSavingMeeting(true);
    setToast(null);
    try {
      const decisions = mtgDecisionsText
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

      if (editingMeeting) {
        const res = await updateCommitteeMeeting(editingMeeting.id, {
          date: mtgDate,
          time: mtgTime,
          title: mtgTitle,
          agenda: mtgAgenda,
          minutes: mtgMinutes,
          decisions,
          attendee_member_ids: mtgAttendees,
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setShowMeetingModal(false);
        setToast({
          type: "success",
          text: `সভার কার্যবিবরণী আপডেট করা হয়েছে (${mtgTitle.trim()})।`,
        });
        await refreshData(editingMeeting.committee_id);
      } else {
        const res = await recordCommitteeMeeting({
          committee_id: mtgCommitteeId,
          date: mtgDate,
          time: mtgTime,
          title: mtgTitle,
          agenda: mtgAgenda,
          minutes: mtgMinutes,
          decisions,
          attendee_member_ids: mtgAttendees,
        });
        if (res.error) {
          setToast({ type: "error", text: res.error });
          return;
        }
        setShowMeetingModal(false);
        setToast({
          type: "success",
          text: `নতুন সভা সংরক্ষিত হয়েছে (${mtgTitle.trim()})।`,
        });
        await refreshData(mtgCommitteeId);
      }
    } finally {
      setSavingMeeting(false);
    }
  }

  const modalCommittee = committeeById.get(mtgCommitteeId) || selectedCommittee;

  return (
    <div className="space-y-6 pb-12">
      {/* Print-only সভার কার্যবিবরণী (Minutes) */}
      {printableMeeting && printableCommittee && (
        <div className="hidden print:block p-8 max-w-2xl mx-auto text-black bg-white space-y-5">
          <div className="border-b-2 border-slate-800 pb-3 space-y-2">
            <div className="flex items-center justify-center gap-3">
              {madrasaInfo.logo_url && (
                <div className="w-14 h-14 rounded-full border border-slate-300 bg-white overflow-hidden shrink-0">
                  <SafeLogo
                    src={madrasaInfo.logo_url}
                    alt={madrasaInfo.name || madrasaName}
                    madrasaName={madrasaInfo.name || madrasaName}
                    className="w-full h-full object-cover rounded-full"
                    fallbackClassName="w-full h-full rounded-full bg-slate-100 text-slate-700 flex items-center justify-center text-base font-black"
                  />
                </div>
              )}
              <div className="text-center">
                <h2 className="text-2xl font-extrabold tracking-wide text-slate-950">
                  {madrasaInfo.name || madrasaName}
                </h2>
                {madrasaInfo.address && (
                  <p className="text-xs text-slate-700 mt-0.5">
                    {madrasaInfo.address}
                  </p>
                )}
                {madrasaInfo.phone && (
                  <p className="text-xs text-slate-700 mt-0.5">
                    মোবাইল: {toBanglaNumber(madrasaInfo.phone)}
                  </p>
                )}
                {madrasaInfo.registration_no && (
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    রেজিঃ নং: {toBanglaNumber(madrasaInfo.registration_no)}
                  </p>
                )}
              </div>
            </div>

            <div className="text-center pt-1.5 border-t border-slate-200">
              <p className="text-base font-bold">সভার কার্যবিবরণী</p>
              <p className="text-xs text-slate-700 mt-1">
                {printableCommittee.name} ({COMMITTEE_TYPE_LABELS[printableCommittee.type]})
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs border border-slate-300 p-3 rounded">
            <div>
              <span className="font-bold">সভার শিরোনাম:</span> {printableMeeting.title}
            </div>
            <div>
              <span className="font-bold">তারিখ ও সময়:</span> {printableMeeting.date}
              {printableMeeting.time ? ` (${printableMeeting.time})` : ""}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-bold border-b border-slate-300 pb-1 mb-2">
              উপস্থিত সদস্যবৃন্দ ({toBanglaNumber(printableMeeting.attendee_member_ids.length)} জন)
            </h3>
            {printableMeeting.attendee_member_ids.length === 0 ? (
              <p className="text-xs text-slate-500">উপস্থিতি চিহ্নিত করা হয়নি।</p>
            ) : (
              <div className="grid grid-cols-2 gap-1 text-xs">
                {printableMeeting.attendee_member_ids.map((id, i) => {
                  const m = printableCommittee.members.find((mem) => mem.id === id);
                  return (
                    <div key={id}>
                      {toBanglaNumber(i + 1)}. {m ? `${m.name} (${m.role})` : id}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {printableMeeting.agenda && (
            <div>
              <h3 className="text-sm font-bold border-b border-slate-300 pb-1 mb-1">
                আলোচ্য সূচি (এজেন্ডা)
              </h3>
              <p className="text-xs whitespace-pre-wrap leading-relaxed">
                {printableMeeting.agenda}
              </p>
            </div>
          )}

          <div>
            <h3 className="text-sm font-bold border-b border-slate-300 pb-1 mb-1">
              সভার আলোচনা ও কার্যবিবরণী
            </h3>
            <p className="text-xs whitespace-pre-wrap leading-relaxed">
              {printableMeeting.minutes || "কার্যবিবরণী এখনো লিপিবদ্ধ হয়নি।"}
            </p>
          </div>

          <div>
            <h3 className="text-sm font-bold border-b border-slate-300 pb-1 mb-2">
              গৃহীত সিদ্ধান্তসমূহ
            </h3>
            {printableMeeting.decisions.length === 0 ? (
              <p className="text-xs text-slate-500">কোনো সিদ্ধান্ত লিপিবদ্ধ নেই।</p>
            ) : (
              <ol className="space-y-1 text-xs list-none">
                {printableMeeting.decisions.map((d, idx) => (
                  <li key={idx}>
                    <span className="font-bold">{toBanglaNumber(idx + 1)}.</span> {d}
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="pt-12 flex justify-between text-xs">
            <span className="border-t border-slate-500 pt-1 px-6">সম্পাদকের স্বাক্ষর</span>
            <span className="border-t border-slate-500 pt-1 px-6">সভাপতির স্বাক্ষর</span>
          </div>
        </div>
      )}

      {/* Main Screen UI */}
      <div className="print:hidden space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-7 h-7 text-indigo-600" />
              <span>কমিটি ও সভা (মজলিসে শুরা)</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-500">
              মজলিসে শুরা, কার্যনির্বাহী কমিটি, সদস্য তালিকা ও সভার কার্যবিবরণী রেজিস্টার
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openCreateCommittee}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>+ নতুন কমিটি</span>
            </button>
            <button
              type="button"
              onClick={() => openCreateMeeting()}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs sm:text-sm font-bold shadow-xs transition cursor-pointer"
            >
              <Calendar className="w-4 h-4" />
              <span>+ নতুন সভা</span>
            </button>
          </div>
        </div>

        {/* Upcoming Meetings Strip */}
        {upcomingMeetings.length > 0 && (
          <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-amber-900 font-bold text-sm">
              <Clock className="w-4 h-4 text-amber-600" />
              <span>
                আসন্ন সভাসমূহ ({toBanglaNumber(upcomingMeetings.length)}টি — কার্যবিবরণী বাকি)
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {upcomingMeetings.slice(0, 6).map((m) => {
                const c = committeeById.get(m.committee_id);
                return (
                  <div
                    key={m.id}
                    className="bg-white rounded-xl border border-amber-200 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        {m.title}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {c?.name || "কমিটি"} • {m.date}
                        {m.time ? ` (${m.time})` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openEditMeeting(m)}
                      className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold shrink-0 cursor-pointer"
                    >
                      কার্যবিবরণী
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Toast */}
        {toast && (
          <div
            className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm font-medium ${
              toast.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            <div className="flex items-center gap-2">
              {toast.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{toast.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="p-1 hover:bg-black/5 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Main 2-Column Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left Column: Committees + Members */}
          <div className="space-y-4">
            {/* Committee List */}
            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
              <h2 className="text-base font-bold text-slate-900">
                কমিটি তালিকা ({toBanglaNumber(committees.length)})
              </h2>
              {committees.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">
                  এখনো কোনো কমিটি তৈরি করা হয়নি।
                </p>
              ) : (
                <div className="space-y-2">
                  {committees.map((c) => {
                    const isSelected = selectedCommittee?.id === c.id;
                    return (
                      <div
                        key={c.id}
                        onClick={() => setSelectedCommitteeId(c.id)}
                        className={`p-3 rounded-xl border transition cursor-pointer ${
                          isSelected
                            ? "border-indigo-500 bg-indigo-50/50"
                            : "border-slate-200 hover:border-indigo-300"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-bold text-slate-900">
                              {c.name}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {COMMITTEE_TYPE_LABELS[c.type]} • সদস্য:{" "}
                              {toBanglaNumber(c.members.length)} জন
                            </p>
                          </div>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                              c.is_active
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {c.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-2 pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditCommittee(c);
                            }}
                            className="text-[11px] text-slate-600 hover:text-indigo-600 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>সম্পাদনা</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleCommitteeActive(c);
                            }}
                            className="text-[11px] text-slate-600 hover:text-amber-600 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Power className="w-3 h-3" />
                            <span>{c.is_active ? "নিষ্ক্রিয়" : "সক্রিয়"}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Selected Committee Members */}
            {selectedCommittee && (
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900">
                    সদস্যবৃন্দ — {selectedCommittee.name}
                  </h2>
                  <button
                    type="button"
                    onClick={openAddMemberModal}
                    className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>সদস্য যোগ</span>
                  </button>
                </div>

                {selectedCommittee.members.length === 0 ? (
                  <p className="text-xs text-slate-400 py-4 text-center">
                    কোনো সদস্য যোগ করা হয়নি।
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {selectedCommittee.members.map((m) => (
                      <div
                        key={m.id}
                        className="py-2.5 flex items-center justify-between gap-2.5"
                      >
                        <button
                          type="button"
                          onClick={() => openEditMemberModal(m)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 text-left group cursor-pointer"
                          title="সদস্যের প্রোফাইল ও ছবি দেখুন / পরিবর্তন করুন"
                        >
                          <MemberAvatar
                            name={m.name}
                            photoUrl={m.photo_url}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-800 group-hover:text-indigo-700 truncate transition">
                              {m.name}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {m.role}
                              {m.staff_id ? " • স্টাফ" : ""}
                              {m.phone ? ` • ${m.phone}` : ""}
                            </p>
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditMemberModal(m)}
                            className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg cursor-pointer"
                            title="প্রোফাইল ও ছবি পরিবর্তন"
                          >
                            <Camera className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveMember(m.id, m.name)}
                            className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg cursor-pointer"
                            title="সদস্য বাদ দিন"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right Column (2 cols): Meetings History & Search */}
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-indigo-600" />
                  <span>
                    সভার ইতিহাস
                    {selectedCommittee ? ` — ${selectedCommittee.name}` : ""}
                  </span>
                </h2>
                <p className="text-xs text-slate-500">
                  মোট {toBanglaNumber(visibleMeetings.length)}টি সভা (সর্বশেষ আগে)
                </p>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="শিরোনাম বা সিদ্ধান্ত খুঁজুন..."
                  className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {visibleMeetings.length === 0 ? (
              <div className="text-center py-12 text-slate-400 space-y-2">
                <FileText className="w-10 h-10 mx-auto text-slate-300" />
                <p className="text-sm font-medium text-slate-600">
                  কোনো সভা রেকর্ড পাওয়া যায়নি
                </p>
                {selectedCommittee && (
                  <button
                    type="button"
                    onClick={() => openCreateMeeting(selectedCommittee.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-bold hover:bg-indigo-700 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>নতুন সভা যোগ করুন</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {visibleMeetings.map((m) => {
                  const hasMinutes = Boolean(m.minutes.trim());
                  return (
                    <div
                      key={m.id}
                      className="rounded-xl border border-slate-200 p-4 space-y-2.5 hover:border-indigo-200 transition"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-slate-900">
                              {m.title}
                            </h3>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                hasMinutes
                                  ? "bg-emerald-100 text-emerald-700"
                                  : "bg-amber-100 text-amber-800"
                              }`}
                            >
                              {hasMinutes ? "কার্যবিবরণী সম্পন্ন" : "কার্যবিবরণী বাকি"}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">
                            তারিখ: {m.date}
                            {m.time ? ` • সময়: ${m.time}` : ""} • উপস্থিত:{" "}
                            {toBanglaNumber(m.attendee_member_ids.length)} জন • সিদ্ধান্ত:{" "}
                            {toBanglaNumber(m.decisions.length)}টি
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditMeeting(m)}
                            className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>সম্পাদনা / কার্যবিবরণী</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPrintableMeetingId(m.id);
                              setTimeout(() => window.print(), 60);
                            }}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>প্রিন্ট</span>
                          </button>
                        </div>
                      </div>

                      {m.agenda && (
                        <p className="text-xs text-slate-600 bg-slate-50 rounded-lg p-2">
                          <span className="font-semibold">এজেন্ডা:</span> {m.agenda}
                        </p>
                      )}

                      {m.decisions.length > 0 && (
                        <div className="space-y-1">
                          <p className="text-xs font-bold text-slate-700">
                            গৃহীত সিদ্ধান্তসমূহ:
                          </p>
                          <ol className="space-y-0.5 text-xs text-slate-700 pl-1">
                            {m.decisions.map((d, idx) => (
                              <li key={idx}>
                                <span className="font-bold text-indigo-700">
                                  {toBanglaNumber(idx + 1)}.
                                </span>{" "}
                                {d}
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Modal 1: Create / Edit Committee */}
      {showCommitteeModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleSaveCommittee}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingCommittee ? "কমিটি সম্পাদনা" : "নতুন কমিটি তৈরি"}
              </h3>
              <button
                type="button"
                onClick={() => setShowCommitteeModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  কমিটির নাম *
                </label>
                <input
                  type="text"
                  required
                  value={cmtName}
                  onChange={(e) => setCmtName(e.target.value)}
                  placeholder="যেমন: মজলিসে শুরা ২০২৬"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    কমিটির ধরন
                  </label>
                  <select
                    value={cmtType}
                    onChange={(e) => setCmtType(e.target.value as CommitteeType)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                  >
                    <option value="shura">মজলিসে শুরা</option>
                    <option value="executive">কার্যনির্বাহী কমিটি</option>
                    <option value="other">অন্যান্য</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    গঠনের তারিখ
                  </label>
                  <input
                    type="date"
                    value={cmtFormedDate}
                    onChange={(e) => setCmtFormedDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                  />
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCommitteeModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingCommittee}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {savingCommittee ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Add Member */}
      {showMemberModal && selectedCommittee && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleAddMember}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                সদস্য যোগ — {selectedCommittee.name}
              </h3>
              <button
                type="button"
                onClick={() => setShowMemberModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMemberSource("community")}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                  memberSource === "community"
                    ? "bg-indigo-50 border-indigo-400 text-indigo-700"
                    : "border-slate-200 text-slate-600"
                }`}
              >
                সাধারণ / কমিউনিটি সদস্য
              </button>
              <button
                type="button"
                disabled={staff.length === 0}
                onClick={() => setMemberSource("staff")}
                className={`flex-1 py-1.5 rounded-lg text-xs font-bold border cursor-pointer disabled:opacity-50 ${
                  memberSource === "staff"
                    ? "bg-indigo-50 border-indigo-400 text-indigo-700"
                    : "border-slate-200 text-slate-600"
                }`}
              >
                মাদ্রাসার স্টাফ থেকে
              </button>
            </div>

            {memberSource === "staff" && staff.length > 0 ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  স্টাফ নির্বাচন করুন *
                </label>
                <select
                  value={memberStaffId}
                  onChange={(e) => setMemberStaffId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                >
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.designation ? ` (${s.designation})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  সদস্যের নাম *
                </label>
                <input
                  type="text"
                  required
                  value={memberName}
                  onChange={(e) => setMemberName(e.target.value)}
                  placeholder="যেমন: আলহাজ্ব মাওলানা আব্দুর রহমান"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                পদবি *
              </label>
              <div className="flex flex-wrap gap-1.5 mb-1.5">
                {MEMBER_ROLE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setMemberRole(preset)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                      memberRole === preset
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                required
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value)}
                placeholder="পদবি লিখুন"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                ফোন নম্বর (ঐচ্ছিক)
              </label>
              <input
                type="text"
                value={memberPhone}
                onChange={(e) => setMemberPhone(e.target.value)}
                placeholder="017XXXXXXXX"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <ImageUploader
              name="member_photo_url"
              label="সদস্যের ছবি (ঐচ্ছিক)"
              subLabel="PNG, JPG বা WebP ছবি আপলোড করুন"
              value={memberPhotoUrl}
              onChange={setMemberPhotoUrl}
              aspectRatio="square"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMemberModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingMember}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {savingMember ? "যোগ হচ্ছে..." : "সদস্য যোগ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2B: Member Profile & Photo Edit */}
      {editingMember && selectedCommittee && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleUpdateMember}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                সদস্য প্রোফাইল ও ছবি
              </h3>
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
              <MemberAvatar
                name={editMemberName || editingMember.name}
                photoUrl={editMemberPhotoUrl || undefined}
                size="lg"
              />
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate">
                  {editMemberName || editingMember.name}
                </p>
                <p className="text-xs text-slate-600 truncate">
                  {editMemberRole || editingMember.role}
                  {editingMember.staff_id ? " • স্টাফ সদস্য" : ""}
                </p>
                {editMemberPhone && (
                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                    {editMemberPhone}
                  </p>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                সদস্যের নাম *
              </label>
              <input
                type="text"
                required
                value={editMemberName}
                onChange={(e) => setEditMemberName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                পদবি *
              </label>
              <div className="flex flex-wrap gap-1.5 mb-1.5">
                {MEMBER_ROLE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setEditMemberRole(preset)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                      editMemberRole === preset
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                required
                value={editMemberRole}
                onChange={(e) => setEditMemberRole(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                ফোন নম্বর (ঐচ্ছিক)
              </label>
              <input
                type="text"
                value={editMemberPhone}
                onChange={(e) => setEditMemberPhone(e.target.value)}
                placeholder="017XXXXXXXX"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <ImageUploader
              name="edit_member_photo_url"
              label="সদস্যের ছবি"
              subLabel="PNG, JPG বা WebP ছবি আপলোড করুন বা পরিবর্তন করুন"
              value={editMemberPhotoUrl}
              onChange={setEditMemberPhotoUrl}
              aspectRatio="square"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingEditMember}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {savingEditMember ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 3: Create / Edit Meeting */}
      {showMeetingModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 print:hidden">
          <form
            onSubmit={handleSaveMeeting}
            className="bg-white rounded-2xl max-w-2xl w-full p-5 space-y-4 shadow-xl max-h-[92vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingMeeting ? "সভার কার্যবিবরণী সম্পাদনা" : "নতুন সভা নির্ধারণ / রেকর্ড"}
              </h3>
              <button
                type="button"
                onClick={() => setShowMeetingModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!editingMeeting && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  কমিটি *
                </label>
                <select
                  required
                  value={mtgCommitteeId}
                  onChange={(e) => {
                    setMtgCommitteeId(e.target.value);
                    setMtgAttendees([]);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl bg-white"
                >
                  {committees.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({COMMITTEE_TYPE_LABELS[c.type]})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  সভার শিরোনাম *
                </label>
                <input
                  type="text"
                  required
                  value={mtgTitle}
                  onChange={(e) => setMtgTitle(e.target.value)}
                  placeholder="যেমন: বার্ষিক বাজেট ও ভর্তি পর্যালোচনা সভা"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    তারিখ *
                  </label>
                  <input
                    type="date"
                    required
                    value={mtgDate}
                    onChange={(e) => setMtgDate(e.target.value)}
                    className="w-full px-2 py-2 text-xs border border-slate-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    সময়
                  </label>
                  <input
                    type="text"
                    value={mtgTime}
                    onChange={(e) => setMtgTime(e.target.value)}
                    placeholder="সকাল ১০টা"
                    className="w-full px-2 py-2 text-xs border border-slate-200 rounded-xl"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                আলোচ্য সূচি (এজেন্ডা)
              </label>
              <textarea
                rows={2}
                value={mtgAgenda}
                onChange={(e) => setMtgAgenda(e.target.value)}
                placeholder="সভার আলোচ্য বিষয়সমূহ..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            {/* Attendees Picker */}
            {modalCommittee && modalCommittee.members.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  উপস্থিত সদস্যবৃন্দ ({toBanglaNumber(mtgAttendees.length)} /{" "}
                  {toBanglaNumber(modalCommittee.members.length)})
                </label>
                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto p-2 bg-slate-50 rounded-xl border border-slate-200">
                  {modalCommittee.members.map((m) => {
                    const checked = mtgAttendees.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => toggleAttendee(m.id)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                          checked
                            ? "bg-indigo-600 text-white border-indigo-600"
                            : "bg-white text-slate-700 border-slate-200 hover:border-indigo-300"
                        }`}
                      >
                        {m.name} ({m.role})
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                সভার কার্যবিবরণী (Minutes — পরেও লেখা যাবে)
              </label>
              <textarea
                rows={4}
                value={mtgMinutes}
                onChange={(e) => setMtgMinutes(e.target.value)}
                placeholder="সভার বিস্তারিত আলোচনা..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                গৃহীত সিদ্ধান্তসমূহ (প্রতি লাইনে একটি সিদ্ধান্ত)
              </label>
              <textarea
                rows={3}
                value={mtgDecisionsText}
                onChange={(e) => setMtgDecisionsText(e.target.value)}
                placeholder={"১ম সিদ্ধান্ত...\n২য় সিদ্ধান্ত..."}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-xl"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowMeetingModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="submit"
                disabled={savingMeeting}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
              >
                {savingMeeting ? "সংরক্ষণ হচ্ছে..." : "সংরক্ষণ করুন"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
