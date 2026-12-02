"use client";

import React, { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Award,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Info,
  Languages,
  Lock,
  MapPin,
  Plus,
  Printer,
  Save,
  Search,
  Settings2,
  ShieldAlert,
  Trash2,
  Unlock,
  UserPlus,
  Users,
  Wallet,
} from "lucide-react";
import { toBanglaNumber } from "@/lib/numberToBangla";
import {
  BDRIS_VERIFY_URL,
  BOARD_ALL_MARHALAS,
  BoardExamStore,
  BoardExamineeType,
  BoardPaymentStatus,
  BoardRegistrationStatus,
  computeBoardFeeSummary,
  filterBoardRegistrations,
  isBoardRegistrationLocked,
} from "@/lib/board-exam";
import {
  BoardExamWorkspaceData,
  deleteBoardAction,
  deleteBoardCentreAction,
  deleteBoardExamAction,
  deleteMarkazConfigAction,
  registerStudentsForBoardExamAction,
  removeBoardRegistrationAction,
  reorderBoardRegistrationsAction,
  saveBoardFeePaymentAction,
  saveBoardRegistrationNamesAction,
  saveMadrasaBoardDetailsAction,
  updateBoardRegistrationStatusAction,
  upsertBoardAction,
  upsertBoardCentreAction,
  upsertBoardExamAction,
  upsertMarhalaAction,
  upsertMarkazConfigAction,
} from "@/app/actions/board-exam";
import BoardPrintViews from "./BoardPrintViews";

type TabId = "setup" | "registration" | "names" | "prints";
type SetupSubTab = "madrasa" | "boards" | "exams" | "centres" | "markaz" | "marhalas";

export default function BoardExamClient({ initialData }: { initialData: BoardExamWorkspaceData }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [store, setStore] = useState<BoardExamStore>(initialData.store);
  const [activeTab, setActiveTab] = useState<TabId>("setup");
  const [setupSubTab, setSetupSubTab] = useState<SetupSubTab>("madrasa");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Active exam & marhala filter shared across Registration, Names, Prints
  // Defaults to "ALL" (সব মারহালা) so a fresh page load shows every marhala's registrations.
  const [selectedExamId, setSelectedExamId] = useState<string>(initialData.store.exams[0]?.id || "");
  const [selectedMarhalaId, setSelectedMarhalaId] = useState<string>(BOARD_ALL_MARHALAS);

  // 1. Madrasa Board Details form state
  const [madrasaForm, setMadrasaForm] = useState({ ...initialData.store.madrasaDetails });

  // 2. Board form state
  const [boardForm, setBoardForm] = useState({
    id: "",
    name: "",
    title: "",
    address: "",
    logo_url: "",
    website: "",
  });

  // 3. Marhala form state
  const [marhalaForm, setMarhalaForm] = useState({
    id: "",
    name_bn: "",
    name_en: "",
    name_ar: "",
    sort_order: initialData.store.marhalas.length + 1,
  });

  // 4. Board Exam form state
  const defaultSession =
    initialData.sessions.find((s) => s.is_current) || initialData.sessions[0] || null;
  const [examForm, setExamForm] = useState({
    id: "",
    board_id: initialData.store.boards[0]?.id || "",
    exam_name: "",
    session_id: defaultSession?.id || "",
    session_label: defaultSession?.name || "",
    year_hijri: "",
    year_gregorian: "",
    registration_note: "",
  });

  // 5. Centre form state
  const [centreForm, setCentreForm] = useState({
    id: "",
    board_id: initialData.store.boards[0]?.id || "",
    centre_name: "",
    centre_code: "",
    address: "",
    superintendent_name: "",
    superintendent_phone: "",
  });

  // 6. Markaz + Fee form state
  const [markazForm, setMarkazForm] = useState({
    id: "",
    exam_id: initialData.store.exams[0]?.id || "",
    marhala_id: initialData.store.marhalas[0]?.id || "",
    board_id: initialData.store.boards[0]?.id || "",
    centre_id: initialData.store.centres[0]?.id || "",
    fee_per_examinee: 0,
    late_fee_per_examinee: 0,
    markaz_admin_name: "",
    markaz_admin_designation: "মারকায দায়িত্বশীল / নেগরান",
    markaz_admin_phone: "",
    notes: "",
  });

  // 7. Student registration picker state
  const [pickerClassId, setPickerClassId] = useState<string>(initialData.classes[0]?.id || "ALL");
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerSelectedStudentIds, setPickerSelectedStudentIds] = useState<string[]>([]);
  const [pickerExamineeType, setPickerExamineeType] = useState<BoardExamineeType>("REGULAR");

  // 8. Name entry editor state
  const [activeRegId, setActiveRegId] = useState<string>("");
  const [nameForm, setNameForm] = useState({
    student_name_bn: "",
    student_name_en: "",
    student_name_ar: "",
    father_name_bn: "",
    father_name_en: "",
    father_name_ar: "",
    mother_name_bn: "",
    mother_name_en: "",
    mother_name_ar: "",
    date_of_birth: "",
    birth_reg_no: "",
    bdris_verified_manually: false,
    examinee_type: "REGULAR" as BoardExamineeType,
    previous_board_roll: "",
    board_reg_no: "",
    board_roll_no: "",
  });
  const [adminOverrideUnlocked, setAdminOverrideUnlocked] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");

  // 9. Manual paid-to-board form state
  const [paymentForm, setPaymentForm] = useState<{
    status: BoardPaymentStatus;
    paid_amount: number;
    payment_date: string;
    receipt_ref: string;
    payment_method: string;
    notes: string;
  }>({
    status: "unpaid",
    paid_amount: 0,
    payment_date: "",
    receipt_ref: "",
    payment_method: "ব্যাংক / চালান",
    notes: "",
  });

  const notify = (type: "success" | "error", text: string) => {
    setFeedback({ type, text });
  };

  const refreshServer = () => {
    startTransition(() => {
      router.refresh();
    });
  };

  // Derived active records
  const activeExam = useMemo(
    () => store.exams.find((e) => e.id === selectedExamId) || store.exams[0] || null,
    [store.exams, selectedExamId]
  );
  const activeMarhala = useMemo(
    () =>
      selectedMarhalaId === BOARD_ALL_MARHALAS
        ? null
        : store.marhalas.find((m) => m.id === selectedMarhalaId) || null,
    [store.marhalas, selectedMarhalaId]
  );
  const activeMarkaz = useMemo(
    () =>
      activeExam && activeMarhala
        ? store.markazConfigs.find(
            (m) => m.exam_id === activeExam.id && m.marhala_id === activeMarhala.id
          ) || null
        : null,
    [store.markazConfigs, activeExam, activeMarhala]
  );
  const activeBoard = useMemo(
    () =>
      store.boards.find((b) => b.id === (activeMarkaz?.board_id || activeExam?.board_id)) ||
      store.boards[0] ||
      null,
    [store.boards, activeMarkaz, activeExam]
  );
  const activeCentre = useMemo(
    () => (activeMarkaz ? store.centres.find((c) => c.id === activeMarkaz.centre_id) || null : null),
    [store.centres, activeMarkaz]
  );

  const activeRegistrations = useMemo(
    () => filterBoardRegistrations(store.registrations, activeExam?.id, selectedMarhalaId),
    [store.registrations, activeExam, selectedMarhalaId]
  );

  const activePaymentRecord = useMemo(() => {
    if (!activeExam || !activeMarhala) return null;
    return (
      store.boardPayments.find(
        (p) => p.exam_id === activeExam.id && p.marhala_id === activeMarhala.id
      ) || null
    );
  }, [store.boardPayments, activeExam, activeMarhala]);

  const feeSummary = useMemo(
    () => computeBoardFeeSummary(activeRegistrations, activeMarkaz, activePaymentRecord),
    [activeRegistrations, activeMarkaz, activePaymentRecord]
  );

  const registeredStudentIdSet = useMemo(
    () => new Set(activeRegistrations.map((r) => r.student_id)),
    [activeRegistrations]
  );

  const filteredPickerStudents = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    return initialData.students.filter((s) => {
      if (pickerClassId !== "ALL" && s.class_id !== pickerClassId) return false;
      if (!q) return true;
      const fullName = `${s.first_name} ${s.last_name}`.toLowerCase();
      return (
        fullName.includes(q) ||
        s.student_code.toLowerCase().includes(q) ||
        s.roll_number.toLowerCase().includes(q) ||
        s.father_name.toLowerCase().includes(q)
      );
    });
  }, [initialData.students, pickerClassId, pickerSearch]);

  const activeReg = useMemo(
    () => activeRegistrations.find((r) => r.id === activeRegId) || activeRegistrations[0] || null,
    [activeRegistrations, activeRegId]
  );

  const loadRegIntoNameForm = (reg: typeof activeReg) => {
    if (!reg) return;
    setActiveRegId(reg.id);
    setAdminOverrideUnlocked(false);
    setOverrideReason("");
    setNameForm({
      student_name_bn: reg.student_name_bn || "",
      student_name_en: reg.student_name_en || "",
      student_name_ar: reg.student_name_ar || "",
      father_name_bn: reg.father_name_bn || "",
      father_name_en: reg.father_name_en || "",
      father_name_ar: reg.father_name_ar || "",
      mother_name_bn: reg.mother_name_bn || "",
      mother_name_en: reg.mother_name_en || "",
      mother_name_ar: reg.mother_name_ar || "",
      date_of_birth: reg.date_of_birth || "",
      birth_reg_no: reg.birth_reg_no || "",
      bdris_verified_manually: Boolean(reg.bdris_verified_manually),
      examinee_type: reg.examinee_type || "REGULAR",
      previous_board_roll: reg.previous_board_roll || "",
      board_reg_no: reg.board_reg_no || "",
      board_roll_no: reg.board_roll_no || "",
    });
  };

  // ============================================================
  // HANDLERS
  // ============================================================
  const handleSaveMadrasaDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await saveMadrasaBoardDetailsAction(madrasaForm);
    if (res.error) return notify("error", res.error);
    if (res.details) {
      setStore((prev) => ({ ...prev, madrasaDetails: res.details! }));
      notify("success", "মাদরাসার বোর্ড তথ্য সংরক্ষণ করা হয়েছে।");
      refreshServer();
    }
  };

  const handleSaveBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await upsertBoardAction(boardForm);
    if (res.error) return notify("error", res.error);
    if (res.board) {
      setStore((prev) => {
        const exists = prev.boards.some((b) => b.id === res.board!.id);
        return {
          ...prev,
          boards: exists
            ? prev.boards.map((b) => (b.id === res.board!.id ? res.board! : b))
            : [...prev.boards, res.board!],
        };
      });
      setBoardForm({ id: "", name: "", title: "", address: "", logo_url: "", website: "" });
      notify("success", `বোর্ড '${res.board.name}' সংরক্ষণ করা হয়েছে।`);
      refreshServer();
    }
  };

  const handleDeleteBoard = async (id: string) => {
    const res = await deleteBoardAction(id);
    if (res.error) return notify("error", res.error);
    setStore((prev) => ({ ...prev, boards: prev.boards.filter((b) => b.id !== id) }));
    notify("success", "বোর্ডটি তালিকা থেকে সরানো হয়েছে।");
    refreshServer();
  };

  const handleSaveMarhala = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await upsertMarhalaAction(marhalaForm);
    if (res.error) return notify("error", res.error);
    if (res.marhala) {
      setStore((prev) => {
        const exists = prev.marhalas.some((m) => m.id === res.marhala!.id);
        const next = exists
          ? prev.marhalas.map((m) => (m.id === res.marhala!.id ? res.marhala! : m))
          : [...prev.marhalas, res.marhala!];
        next.sort((a, b) => a.sort_order - b.sort_order);
        return { ...prev, marhalas: next };
      });
      setMarhalaForm({ id: "", name_bn: "", name_en: "", name_ar: "", sort_order: store.marhalas.length + 2 });
      notify("success", `মারহালা '${res.marhala.name_bn}' সংরক্ষণ করা হয়েছে।`);
      refreshServer();
    }
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosenSession = initialData.sessions.find((s) => s.id === examForm.session_id);
    const res = await upsertBoardExamAction({
      ...examForm,
      session_label: examForm.session_label || chosenSession?.name || "",
    });
    if (res.error) return notify("error", res.error);
    if (res.exam) {
      setStore((prev) => {
        const exists = prev.exams.some((x) => x.id === res.exam!.id);
        return {
          ...prev,
          exams: exists
            ? prev.exams.map((x) => (x.id === res.exam!.id ? res.exam! : x))
            : [res.exam!, ...prev.exams],
        };
      });
      if (!selectedExamId) setSelectedExamId(res.exam.id);
      if (!markazForm.exam_id) setMarkazForm((prev) => ({ ...prev, exam_id: res.exam!.id }));
      setExamForm({
        id: "",
        board_id: store.boards[0]?.id || "",
        exam_name: "",
        session_id: defaultSession?.id || "",
        session_label: defaultSession?.name || "",
        year_hijri: "",
        year_gregorian: "",
        registration_note: "",
      });
      notify("success", `বোর্ড পরীক্ষা '${res.exam.exam_name}' সংরক্ষণ করা হয়েছে।`);
      refreshServer();
    }
  };

  const handleDeleteExam = async (id: string) => {
    const res = await deleteBoardExamAction(id);
    if (res.error) return notify("error", res.error);
    setStore((prev) => ({
      ...prev,
      exams: prev.exams.filter((e) => e.id !== id),
      markazConfigs: prev.markazConfigs.filter((m) => m.exam_id !== id),
    }));
    notify("success", "বোর্ড পরীক্ষাটি মুছে ফেলা হয়েছে।");
    refreshServer();
  };

  const handleSaveCentre = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await upsertBoardCentreAction(centreForm);
    if (res.error) return notify("error", res.error);
    if (res.centre) {
      setStore((prev) => {
        const exists = prev.centres.some((c) => c.id === res.centre!.id);
        return {
          ...prev,
          centres: exists
            ? prev.centres.map((c) => (c.id === res.centre!.id ? res.centre! : c))
            : [...prev.centres, res.centre!],
        };
      });
      if (!markazForm.centre_id) setMarkazForm((prev) => ({ ...prev, centre_id: res.centre!.id }));
      setCentreForm({
        id: "",
        board_id: store.boards[0]?.id || "",
        centre_name: "",
        centre_code: "",
        address: "",
        superintendent_name: "",
        superintendent_phone: "",
      });
      notify("success", `পরীক্ষা কেন্দ্র '${res.centre.centre_name}' সংরক্ষণ করা হয়েছে।`);
      refreshServer();
    }
  };

  const handleDeleteCentre = async (id: string) => {
    const res = await deleteBoardCentreAction(id);
    if (res.error) return notify("error", res.error);
    setStore((prev) => ({ ...prev, centres: prev.centres.filter((c) => c.id !== id) }));
    notify("success", "কেন্দ্রটি মুছে ফেলা হয়েছে।");
    refreshServer();
  };

  const handleSaveMarkaz = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await upsertMarkazConfigAction({
      ...markazForm,
      fee_per_examinee: Number(markazForm.fee_per_examinee || 0),
      late_fee_per_examinee: Number(markazForm.late_fee_per_examinee || 0),
    });
    if (res.error) return notify("error", res.error);
    if (res.config) {
      setStore((prev) => {
        const exists = prev.markazConfigs.some((m) => m.id === res.config!.id);
        return {
          ...prev,
          markazConfigs: exists
            ? prev.markazConfigs.map((m) => (m.id === res.config!.id ? res.config! : m))
            : [...prev.markazConfigs, res.config!],
        };
      });
      notify("success", `মারকায ও বোর্ড ফি সেটআপ (৳${toBanglaNumber(res.config.fee_per_examinee)}) সংরক্ষণ হয়েছে।`);
      refreshServer();
    }
  };

  const handleDeleteMarkaz = async (id: string) => {
    const res = await deleteMarkazConfigAction(id);
    if (res.error) return notify("error", res.error);
    setStore((prev) => ({ ...prev, markazConfigs: prev.markazConfigs.filter((m) => m.id !== id) }));
    notify("success", "মারকায সেটআপ মুছে ফেলা হয়েছে।");
    refreshServer();
  };

  const handleRegisterStudents = async () => {
    if (!activeExam || !activeMarhala) {
      return notify("error", "আগে বোর্ড সেটআপ থেকে একটি বোর্ড পরীক্ষা তৈরি করুন এবং পরীক্ষা ও মারহালা নির্বাচন করুন।");
    }
    if (pickerSelectedStudentIds.length === 0) {
      return notify("error", "কমপক্ষে একজন শিক্ষার্থী নির্বাচন করুন।");
    }
    const res = await registerStudentsForBoardExamAction({
      exam_id: activeExam.id,
      marhala_id: activeMarhala.id,
      student_ids: pickerSelectedStudentIds,
      examinee_type: pickerExamineeType,
    });
    if (res.error) return notify("error", res.error);
    setPickerSelectedStudentIds([]);
    notify(
      "success",
      `${toBanglaNumber(res.addedCount || 0)} জন পরীক্ষার্থী নিবন্ধিত হয়েছে${
        res.skippedCount ? ` (${toBanglaNumber(res.skippedCount)} জন আগেই নিবন্ধিত ছিল)` : ""
      }।`
    );
    // Reload full workspace via router.refresh so client state reflects new serials cleanly
    window.location.reload();
  };

  const handleMoveSerial = async (regId: string, direction: "up" | "down") => {
    if (!activeExam || !activeMarhala) return;
    const ids = activeRegistrations.map((r) => r.id);
    const idx = ids.indexOf(regId);
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return;
    [ids[idx], ids[targetIdx]] = [ids[targetIdx], ids[idx]];

    const res = await reorderBoardRegistrationsAction({
      exam_id: activeExam.id,
      marhala_id: activeMarhala.id,
      ordered_ids: ids,
    });
    if (res.error) return notify("error", res.error);
    const rankMap = new Map(ids.map((id, i) => [id, i + 1]));
    setStore((prev) => ({
      ...prev,
      registrations: prev.registrations.map((r) =>
        rankMap.has(r.id) ? { ...r, serial_no: rankMap.get(r.id)! } : r
      ),
    }));
  };

  const handleStatusChange = async (ids: string[], status: BoardRegistrationStatus) => {
    const res = await updateBoardRegistrationStatusAction({ registration_ids: ids, status });
    if (res.error) return notify("error", res.error);
    const idSet = new Set(ids);
    setStore((prev) => ({
      ...prev,
      registrations: prev.registrations.map((r) => (idSet.has(r.id) ? { ...r, status } : r)),
    }));
    notify("success", `${toBanglaNumber(res.updatedCount || 0)} জন পরীক্ষার্থীর স্ট্যাটাস আপডেট হয়েছে।`);
    refreshServer();
  };

  const handleRemoveReg = async (regId: string) => {
    const target = activeRegistrations.find((r) => r.id === regId);
    if (!target) return;
    const locked = isBoardRegistrationLocked(target.status);
    let reason = "";
    if (locked) {
      if (!initialData.canAdminOverride) {
        return notify("error", "বোর্ডে জমা হওয়া নিবন্ধন মুছতে অ্যাডমিন অনুমতি প্রয়োজন।");
      }
      reason = window.prompt("এই নিবন্ধনটি লক অবস্থায় আছে। মুছে ফেলার কারণ লিখুন (অডিট লগে সংরক্ষিত হবে):") || "";
      if (!reason.trim()) return;
    }
    const res = await removeBoardRegistrationAction({
      registration_id: regId,
      adminOverride: locked,
      overrideReason: reason,
    });
    if (res.error) return notify("error", res.error);
    setStore((prev) => ({
      ...prev,
      registrations: prev.registrations.filter((r) => r.id !== regId),
    }));
    notify("success", "নিবন্ধন তালিকা থেকে সরানো হয়েছে।");
    refreshServer();
  };

  const handleSaveNames = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReg) return;
    const locked = isBoardRegistrationLocked(activeReg.status);
    const res = await saveBoardRegistrationNamesAction({
      registration_id: activeReg.id,
      ...nameForm,
      adminOverride: locked ? adminOverrideUnlocked : false,
      overrideReason: locked ? overrideReason : undefined,
    });
    if (res.error) return notify("error", res.error);
    if (res.registration) {
      setStore((prev) => ({
        ...prev,
        registrations: prev.registrations.map((r) =>
          r.id === res.registration!.id ? res.registration! : r
        ),
      }));
      setAdminOverrideUnlocked(false);
      setOverrideReason("");
      notify(
        "success",
        locked
          ? "অ্যাডমিন ওভাররাইড সংশোধন সংরক্ষিত ও অডিট লগে লিপিবদ্ধ হয়েছে।"
          : "আরবি, ইংরেজি ও বাংলা নাম এবং জন্ম নিবন্ধন তথ্য সংরক্ষণ হয়েছে।"
      );
      refreshServer();
    }
  };

  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeExam || !activeMarhala) return;
    const res = await saveBoardFeePaymentAction({
      exam_id: activeExam.id,
      marhala_id: activeMarhala.id,
      ...paymentForm,
    });
    if (res.error) return notify("error", res.error);
    if (res.payment) {
      setStore((prev) => {
        const exists = prev.boardPayments.some((p) => p.id === res.payment!.id);
        return {
          ...prev,
          boardPayments: exists
            ? prev.boardPayments.map((p) => (p.id === res.payment!.id ? res.payment! : p))
            : [...prev.boardPayments, res.payment!],
        };
      });
      notify("success", "বোর্ডে ফি পরিশোধের ম্যানুয়াল রেকর্ড সংরক্ষিত হয়েছে।");
      refreshServer();
    }
  };

  const statusBadge = (status: BoardRegistrationStatus) => {
    if (status === "confirmed") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
          <Lock className="w-3 h-3" /> নিশ্চিত (Confirmed)
        </span>
      );
    }
    if (status === "submitted") {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
          <Lock className="w-3 h-3" /> বোর্ডে জমা (Submitted)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
        খসড়া (Draft)
      </span>
    );
  };

  const activeRegLocked = activeReg ? isBoardRegistrationLocked(activeReg.status) : false;
  const nameFieldsDisabled = activeRegLocked && !adminOverrideUnlocked;

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Page Header (hidden on print) */}
      <div className="print:hidden bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-800 rounded-2xl p-6 text-white shadow-lg">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full bg-white/15 border border-white/25 text-xs font-semibold">
              <Award className="w-3.5 h-3.5" />
              <span>বোর্ড পরীক্ষা (বেফাক) — কেন্দ্রীয় পরীক্ষা নিবন্ধন ও দাপ্তরিক ফরম</span>
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight">
              বেফাক ও বোর্ড পরীক্ষা ব্যবস্থাপনা
            </h1>
            <p className="text-emerald-100 text-sm max-w-2xl">
              মাদরাসার বোর্ড তথ্য, মারকায ও বোর্ড ফি সেটআপ, বিদ্যমান শিক্ষার্থী তালিকা থেকে ক্রমিকসহ নিবন্ধন,
              আরবি ও ইংরেজি হুবহু নাম এন্ট্রি এবং বেফাক নমুনা অনুযায়ী নিবন্ধন ফরম, তালিকা ও ইলহাক আবেদন প্রিন্ট।
            </p>
          </div>
          <div className="bg-white/10 border border-white/20 rounded-xl px-4 py-3 text-xs space-y-1 max-w-xs">
            <div className="font-bold text-emerald-100 flex items-center gap-1.5">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>পরবর্তী কেন্দ্রীয় পরীক্ষার জন্য প্রস্তুত</span>
            </div>
            <p className="text-emerald-50/90 leading-relaxed">
              এটি মাদরাসার অভ্যন্তরীণ পরীক্ষা নয় — শুধুমাত্র বোর্ড (বেফাক ও অন্যান্য বোর্ড) নিবন্ধন ও
              দাপ্তরিক কাগজপত্রের জন্য।
            </p>
          </div>
        </div>

        {/* Main 4 Tabs */}
        <div className="mt-5 flex flex-wrap gap-2">
          {(
            [
              { id: "setup", label: "১. বোর্ড ও মারকায সেটআপ", icon: Settings2 },
              { id: "registration", label: "২. পরীক্ষার্থী নিবন্ধন ও ফি", icon: UserPlus },
              { id: "names", label: "৩. আরবি ও ইংরেজি নাম", icon: Languages },
              { id: "prints", label: "৪. ফরম ও চিঠিপত্র প্রিন্ট", icon: Printer },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveTab(t.id);
                  if (t.id === "names" && activeRegistrations.length > 0) {
                    loadRegIntoNameForm(activeReg || activeRegistrations[0]);
                  }
                  if (t.id === "registration" && activePaymentRecord) {
                    setPaymentForm({
                      status: activePaymentRecord.status,
                      paid_amount: activePaymentRecord.paid_amount,
                      payment_date: activePaymentRecord.payment_date || "",
                      receipt_ref: activePaymentRecord.receipt_ref || "",
                      payment_method: activePaymentRecord.payment_method || "ব্যাংক / চালান",
                      notes: activePaymentRecord.notes || "",
                    });
                  }
                }}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                  active
                    ? "bg-white text-emerald-900 shadow-sm"
                    : "bg-white/10 text-emerald-50 hover:bg-white/20"
                }`}
              >
                <Icon className="w-4 h-4" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`print:hidden px-4 py-3 rounded-xl border text-sm font-medium flex items-center justify-between ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline ml-4 cursor-pointer"
          >
            বন্ধ করুন
          </button>
        </div>
      )}

      {/* Shared Exam + Marhala Context Selector for Tabs 2, 3, 4 */}
      {activeTab !== "setup" && (
        <div className="print:hidden bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-3 flex-1">
            <div className="min-w-[220px]">
              <label className="block text-xs font-bold text-slate-600 mb-1">বোর্ড পরীক্ষা নির্বাচন</label>
              <select
                value={activeExam?.id || ""}
                onChange={(e) => setSelectedExamId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
              >
                {store.exams.length === 0 ? (
                  <option value="">কোনো বোর্ড পরীক্ষা তৈরি হয়নি</option>
                ) : (
                  store.exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.exam_name} {ex.year_hijri ? `(${ex.year_hijri} হি.)` : ""}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div className="min-w-[220px]">
              <label className="block text-xs font-bold text-slate-600 mb-1">মারহালা নির্বাচন</label>
              <select
                value={selectedMarhalaId}
                onChange={(e) => setSelectedMarhalaId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
              >
                <option value={BOARD_ALL_MARHALAS}>সব মারহালা</option>
                {store.marhalas.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name_bn} ({m.name_en})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
              <div className="text-slate-500">মারকায</div>
              <div className="font-bold text-slate-900">{activeCentre?.centre_name || "সেটআপ হয়নি"}</div>
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
              <div className="text-emerald-700">মোট প্রদেয় বোর্ড ফি</div>
              <div className="font-extrabold text-emerald-900 text-sm">
                {toBanglaNumber(feeSummary.examineeCount)} জন × ৳{toBanglaNumber(feeSummary.feePerExaminee)} = ৳
                {toBanglaNumber(feeSummary.totalPayable)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 1: BOARD SETUP (STEPS 1–5)                               */}
      {/* ============================================================ */}
      {activeTab === "setup" && (
        <div className="print:hidden space-y-5">
          <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
            {(
              [
                { id: "madrasa", label: "১. মাদরাসার বোর্ড তথ্য" },
                { id: "boards", label: `২. বোর্ড তালিকা (${toBanglaNumber(store.boards.length)})` },
                { id: "exams", label: `৩. বোর্ড পরীক্ষা (${toBanglaNumber(store.exams.length)})` },
                { id: "centres", label: `৪. পরীক্ষা কেন্দ্র (${toBanglaNumber(store.centres.length)})` },
                { id: "markaz", label: `৫. মারকায ও ফি সেটআপ (${toBanglaNumber(store.markazConfigs.length)})` },
                { id: "marhalas", label: `মারহালা তালিকা (${toBanglaNumber(store.marhalas.length)})` },
              ] as const
            ).map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setSetupSubTab(sub.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  setupSubTab === sub.id
                    ? "bg-emerald-600 text-white border-emerald-600"
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                {sub.label}
              </button>
            ))}
          </div>

          {/* 1A: Madrasa Board Details */}
          {setupSubTab === "madrasa" && (
            <form
              onSubmit={handleSaveMadrasaDetails}
              className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">মাদরাসার বোর্ড তথ্য (বাংলা ও আরবি)</h2>
                  <p className="text-xs text-slate-500">
                    ইলহাক নম্বর, বাংলা ও আরবি নাম-ঠিকানা সব বোর্ড ফরম, তালিকা ও ইলহাক আবেদনপত্রে ব্যবহৃত হবে।
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={isPending}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Save className="w-4 h-4" /> সংরক্ষণ করুন
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মাদরাসার নাম (বাংলায়)</label>
                  <input
                    type="text"
                    value={madrasaForm.name_bn}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, name_bn: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মাদরাসার নাম (আরবিতে)</label>
                  <input
                    type="text"
                    dir="rtl"
                    value={madrasaForm.name_ar}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, name_ar: e.target.value })}
                    placeholder="الجامعة الإسلامية..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-right"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মাদরাসার ঠিকানা (বাংলায়)</label>
                  <input
                    type="text"
                    value={madrasaForm.address_bn}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, address_bn: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মাদরাসার ঠিকানা (আরবিতে)</label>
                  <input
                    type="text"
                    dir="rtl"
                    value={madrasaForm.address_ar}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, address_ar: e.target.value })}
                    placeholder="العنوان بالعربية..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-right"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">বেফাক ইলহাক নম্বর (Ilhaq No.)</label>
                  <input
                    type="text"
                    value={madrasaForm.ilhaq_no}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, ilhaq_no: e.target.value })}
                    placeholder="যেমন: ৩/১৪৫২ বা নিজস্ব ইলহাক নং"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মাদরাসার ধরন</label>
                  <select
                    value={madrasaForm.madrasa_type}
                    onChange={(e) =>
                      setMadrasaForm({
                        ...madrasaForm,
                        madrasa_type: e.target.value as "BOYS" | "GIRLS" | "BOTH",
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    <option value="BOYS">বালক মাদরাসা</option>
                    <option value="GIRLS">বালিকা মাদরাসা</option>
                    <option value="BOTH">বালক ও বালিকা শাখা</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মুহতামিমের নাম</label>
                  <input
                    type="text"
                    value={madrasaForm.muhtamim_name}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, muhtamim_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">মুহতামিমের মোবাইল</label>
                  <input
                    type="text"
                    value={madrasaForm.muhtamim_phone}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, muhtamim_phone: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">নাযিমে তা&apos;লীমাতের নাম</label>
                  <input
                    type="text"
                    value={madrasaForm.nazim_name}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, nazim_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">নাযিমে তা&apos;লীমাতের মোবাইল</label>
                  <input
                    type="text"
                    value={madrasaForm.nazim_phone}
                    onChange={(e) => setMadrasaForm({ ...madrasaForm, nazim_phone: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>
            </form>
          )}

          {/* 1B: Boards List */}
          {setupSubTab === "boards" && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <form
                onSubmit={handleSaveBoard}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 shadow-xs"
              >
                <h3 className="font-bold text-slate-900 text-sm">নতুন বোর্ড যোগ / সম্পাদনা</h3>
                <input
                  type="text"
                  placeholder="বোর্ডের নাম (যেমন: বেফাক / আল-হাইআতুল উলয়া)"
                  value={boardForm.name}
                  onChange={(e) => setBoardForm({ ...boardForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                  required
                />
                <input
                  type="text"
                  placeholder="বোর্ডের শিরোনাম / উপাধি"
                  value={boardForm.title}
                  onChange={(e) => setBoardForm({ ...boardForm, title: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <input
                  type="text"
                  placeholder="বোর্ডের ঠিকানা"
                  value={boardForm.address}
                  onChange={(e) => setBoardForm({ ...boardForm, address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <input
                  type="url"
                  placeholder="লোগো URL (ঐচ্ছিক)"
                  value={boardForm.logo_url}
                  onChange={(e) => setBoardForm({ ...boardForm, logo_url: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> বোর্ড সংরক্ষণ করুন
                </button>
              </form>

              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
                <h3 className="font-bold text-slate-900 text-sm">সংরক্ষিত বোর্ডসমূহ</h3>
                <div className="space-y-2.5">
                  {store.boards.map((b) => (
                    <div
                      key={b.id}
                      className="p-3.5 rounded-xl border border-slate-200 flex items-start justify-between gap-3"
                    >
                      <div>
                        <div className="font-bold text-slate-900 text-sm">{b.name}</div>
                        {b.title && <div className="text-xs text-slate-600">{b.title}</div>}
                        {b.address && <div className="text-xs text-slate-500 mt-0.5">{b.address}</div>}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setBoardForm({
                              id: b.id,
                              name: b.name,
                              title: b.title || "",
                              address: b.address || "",
                              logo_url: b.logo_url || "",
                              website: b.website || "",
                            })
                          }
                          className="px-2.5 py-1 text-xs font-semibold rounded-lg border border-slate-300 hover:bg-slate-50 cursor-pointer"
                        >
                          সম্পাদনা
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBoard(b.id)}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          title="মুছুন"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* 1C: Board Exams List */}
          {setupSubTab === "exams" && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <form
                onSubmit={handleSaveExam}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 shadow-xs"
              >
                <h3 className="font-bold text-slate-900 text-sm">নতুন বোর্ড পরীক্ষা যোগ</h3>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">বোর্ড</label>
                  <select
                    value={examForm.board_id}
                    onChange={(e) => setExamForm({ ...examForm, board_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                    required
                  >
                    {store.boards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">পরীক্ষার নাম</label>
                  <input
                    type="text"
                    placeholder="যেমন: ৫১তম কেন্দ্রীয় পরীক্ষা"
                    value={examForm.exam_name}
                    onChange={(e) => setExamForm({ ...examForm, exam_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">শিক্ষাবর্ষ (Session)</label>
                  <select
                    value={examForm.session_id}
                    onChange={(e) => {
                      const s = initialData.sessions.find((x) => x.id === e.target.value);
                      setExamForm({
                        ...examForm,
                        session_id: e.target.value,
                        session_label: s?.name || "",
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                  >
                    <option value="">সেশন নির্বাচন করুন (ঐচ্ছিক)</option>
                    {initialData.sessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">হিজরি সন</label>
                    <input
                      type="text"
                      placeholder="১৪৪৮"
                      value={examForm.year_hijri}
                      onChange={(e) => setExamForm({ ...examForm, year_hijri: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">খ্রিষ্টাব্দ সন</label>
                    <input
                      type="text"
                      placeholder="২০২৭"
                      value={examForm.year_gregorian}
                      onChange={(e) => setExamForm({ ...examForm, year_gregorian: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> বোর্ড পরীক্ষা সংরক্ষণ করুন
                </button>
              </form>

              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
                <h3 className="font-bold text-slate-900 text-sm">বোর্ড পরীক্ষার তালিকা</h3>
                {store.exams.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    এখনো কোনো বোর্ড পরীক্ষা যোগ করা হয়নি। বাম দিকের ফরম থেকে পরবর্তী চক্রের পরীক্ষা যোগ করুন।
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {store.exams.map((ex) => {
                      const b = store.boards.find((x) => x.id === ex.board_id);
                      const count = store.registrations.filter((r) => r.exam_id === ex.id).length;
                      return (
                        <div
                          key={ex.id}
                          className="p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-3"
                        >
                          <div>
                            <div className="font-bold text-slate-900 text-sm">{ex.exam_name}</div>
                            <div className="text-xs text-slate-600">
                              {b?.name || "—"} | সেশন: {ex.session_label || "—"} | হিজরি:{" "}
                              {ex.year_hijri || "—"} / খ্রি.: {ex.year_gregorian || "—"} | নিবন্ধিত:{" "}
                              <strong>{toBanglaNumber(count)} জন</strong>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteExam(ex.id)}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 1D: Centres List */}
          {setupSubTab === "centres" && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <form
                onSubmit={handleSaveCentre}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 shadow-xs"
              >
                <h3 className="font-bold text-slate-900 text-sm">পরীক্ষা কেন্দ্র (মারকায) যোগ</h3>
                <select
                  value={centreForm.board_id}
                  onChange={(e) => setCentreForm({ ...centreForm, board_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                >
                  {store.boards.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="কেন্দ্রের নাম"
                  value={centreForm.centre_name}
                  onChange={(e) => setCentreForm({ ...centreForm, centre_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                  required
                />
                <input
                  type="text"
                  placeholder="কেন্দ্র কোড (ঐচ্ছিক)"
                  value={centreForm.centre_code}
                  onChange={(e) => setCentreForm({ ...centreForm, centre_code: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-mono"
                />
                <input
                  type="text"
                  placeholder="ঠিকানা"
                  value={centreForm.address}
                  onChange={(e) => setCentreForm({ ...centreForm, address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <input
                  type="text"
                  placeholder="কেন্দ্র সুপার / নেগরানের নাম"
                  value={centreForm.superintendent_name}
                  onChange={(e) => setCentreForm({ ...centreForm, superintendent_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <input
                  type="text"
                  placeholder="মোবাইল নম্বর"
                  value={centreForm.superintendent_phone}
                  onChange={(e) => setCentreForm({ ...centreForm, superintendent_phone: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> কেন্দ্র সংরক্ষণ করুন
                </button>
              </form>

              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
                <h3 className="font-bold text-slate-900 text-sm">পরীক্ষা কেন্দ্রের তালিকা</h3>
                {store.centres.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">কোনো পরীক্ষা কেন্দ্র যোগ করা হয়নি।</p>
                ) : (
                  <div className="space-y-2.5">
                    {store.centres.map((c) => (
                      <div
                        key={c.id}
                        className="p-3.5 rounded-xl border border-slate-200 flex items-start justify-between gap-3"
                      >
                        <div>
                          <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                            <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                            {c.centre_name} {c.centre_code && <span className="font-mono text-xs text-slate-500">[{c.centre_code}]</span>}
                          </div>
                          {c.address && <div className="text-xs text-slate-600 mt-0.5">{c.address}</div>}
                          {c.superintendent_name && (
                            <div className="text-xs text-slate-500 mt-0.5">
                              দায়িত্বশীল: {c.superintendent_name} {c.superintendent_phone && `(${c.superintendent_phone})`}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteCentre(c.id)}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 1E: Markaz + Fee Setup */}
          {setupSubTab === "markaz" && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <form
                onSubmit={handleSaveMarkaz}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 shadow-xs"
              >
                <h3 className="font-bold text-slate-900 text-sm">মারকায ও বোর্ড ফি সেটআপ</h3>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">বোর্ড পরীক্ষা</label>
                  <select
                    value={markazForm.exam_id}
                    onChange={(e) => setMarkazForm({ ...markazForm, exam_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                    required
                  >
                    <option value="">পরীক্ষা নির্বাচন করুন</option>
                    {store.exams.map((ex) => (
                      <option key={ex.id} value={ex.id}>
                        {ex.exam_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">মারহালা</label>
                  <select
                    value={markazForm.marhala_id}
                    onChange={(e) => setMarkazForm({ ...markazForm, marhala_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                    required
                  >
                    {store.marhalas.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name_bn}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">পরীক্ষা কেন্দ্র (মারকায)</label>
                  <select
                    value={markazForm.centre_id}
                    onChange={(e) => setMarkazForm({ ...markazForm, centre_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                  >
                    <option value="">কেন্দ্র নির্বাচন করুন</option>
                    {store.centres.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.centre_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">
                    পরীক্ষার্থীপ্রতি বোর্ড ফি (৳)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={markazForm.fee_per_examinee}
                    onChange={(e) =>
                      setMarkazForm({ ...markazForm, fee_per_examinee: Number(e.target.value) || 0 })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">মারকায প্রশাসক / নেগরানের নাম</label>
                  <input
                    type="text"
                    value={markazForm.markaz_admin_name}
                    onChange={(e) => setMarkazForm({ ...markazForm, markaz_admin_name: e.target.value })}
                    placeholder="নিয়োগপত্রের জন্য"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">নেগরানের মোবাইল</label>
                  <input
                    type="text"
                    value={markazForm.markaz_admin_phone}
                    onChange={(e) => setMarkazForm({ ...markazForm, markaz_admin_phone: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Save className="w-4 h-4" /> মারকায ও ফি সেটআপ সংরক্ষণ করুন
                </button>
              </form>

              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3">
                <h3 className="font-bold text-slate-900 text-sm">সংরক্ষিত মারকায ও ফি তালিকা</h3>
                {store.markazConfigs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    প্রতিটি পরীক্ষা ও মারহালার জন্য মারকায ও পরীক্ষার্থীপ্রতি বোর্ড ফি সেটআপ করুন।
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {store.markazConfigs.map((mc) => {
                      const ex = store.exams.find((e) => e.id === mc.exam_id);
                      const mh = store.marhalas.find((m) => m.id === mc.marhala_id);
                      const ct = store.centres.find((c) => c.id === mc.centre_id);
                      return (
                        <div
                          key={mc.id}
                          className="p-3.5 rounded-xl border border-slate-200 flex items-center justify-between gap-3"
                        >
                          <div>
                            <div className="font-bold text-slate-900 text-sm">
                              {ex?.exam_name || "—"} — {mh?.name_bn || "—"}
                            </div>
                            <div className="text-xs text-slate-600">
                              মারকায: <strong>{ct?.centre_name || "—"}</strong> | ফি:{" "}
                              <strong className="text-emerald-700">
                                ৳{toBanglaNumber(mc.fee_per_examinee)} / পরীক্ষার্থী
                              </strong>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteMarkaz(mc.id)}
                            className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 1F: Marhalas List (Editable; 8 Befaq defaults) */}
          {setupSubTab === "marhalas" && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <form
                onSubmit={handleSaveMarhala}
                className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 shadow-xs"
              >
                <h3 className="font-bold text-slate-900 text-sm">মারহালা যোগ / সম্পাদনা</h3>
                <input
                  type="text"
                  placeholder="বাংলা নাম"
                  value={marhalaForm.name_bn}
                  onChange={(e) => setMarhalaForm({ ...marhalaForm, name_bn: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                  required
                />
                <input
                  type="text"
                  placeholder="English Name"
                  value={marhalaForm.name_en}
                  onChange={(e) => setMarhalaForm({ ...marhalaForm, name_en: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
                <input
                  type="text"
                  dir="rtl"
                  placeholder="الاسم بالعربية"
                  value={marhalaForm.name_ar}
                  onChange={(e) => setMarhalaForm({ ...marhalaForm, name_ar: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm text-right"
                />
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> মারহালা সংরক্ষণ করুন
                </button>
              </form>

              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-2">
                <h3 className="font-bold text-slate-900 text-sm">বেফাক মারহালা তালিকা (৮টি ডিফল্ট + সম্পাদনযোগ্য)</h3>
                <div className="divide-y divide-slate-100">
                  {store.marhalas.map((m) => (
                    <div key={m.id} className="py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-bold text-slate-900">{m.name_bn}</span>{" "}
                        <span className="text-slate-500">({m.name_en})</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-slate-700 font-semibold" dir="rtl">
                          {m.name_ar}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setMarhalaForm({
                              id: m.id,
                              name_bn: m.name_bn,
                              name_en: m.name_en,
                              name_ar: m.name_ar,
                              sort_order: m.sort_order,
                            })
                          }
                          className="text-emerald-700 underline font-semibold cursor-pointer"
                        >
                          সম্পাদনা
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 2: STUDENT REGISTRATION, LIST & MANUAL BOARD FEE PAYMENT */}
      {/* ============================================================ */}
      {activeTab === "registration" && (
        <div className="print:hidden space-y-6">
          {/* Student Picker from existing QawmiERP student records */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Users className="w-4 h-4 text-emerald-600" />
                  বিদ্যমান শিক্ষার্থী তালিকা থেকে পরীক্ষার্থী যোগ করুন (নতুন করে টাইপ করতে হবে না)
                </h2>
                <p className="text-xs text-slate-500">
                  জামাত/শ্রেণি নির্বাচন করে শিক্ষার্থীদের চেকবক্সে টিক দিন — ক্রমিক নম্বর স্বয়ংক্রিয়ভাবে যুক্ত হবে।
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={pickerExamineeType}
                  onChange={(e) => setPickerExamineeType(e.target.value as BoardExamineeType)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-xl text-xs bg-white"
                >
                  <option value="REGULAR">নিয়মিত (Regular)</option>
                  <option value="IRREGULAR">অনিয়মিত (Irregular)</option>
                </select>
                <button
                  type="button"
                  onClick={handleRegisterStudents}
                  disabled={pickerSelectedStudentIds.length === 0 || !activeExam}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  নিবন্ধন করুন ({toBanglaNumber(pickerSelectedStudentIds.length)} জন)
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <select
                value={pickerClassId}
                onChange={(e) => setPickerClassId(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white min-w-[200px]"
              >
                <option value="ALL">সকল জামাত / শ্রেণি</option>
                {initialData.classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="নাম, আইডি, রোল বা পিতার নাম দিয়ে খুঁজুন..."
                  className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-xl text-xs"
                />
              </div>
            </div>

            <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
              {filteredPickerStudents.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">কোনো শিক্ষার্থী পাওয়া যায়নি।</div>
              ) : (
                filteredPickerStudents.map((s) => {
                  const already = registeredStudentIdSet.has(s.id);
                  const checked = pickerSelectedStudentIds.includes(s.id);
                  return (
                    <label
                      key={s.id}
                      className={`px-3 py-2 flex items-center justify-between text-xs ${
                        already ? "bg-slate-50 text-slate-400" : "hover:bg-emerald-50/40 cursor-pointer"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          disabled={already}
                          checked={checked}
                          onChange={() =>
                            setPickerSelectedStudentIds((prev) =>
                              prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]
                            )
                          }
                        />
                        <span className="font-mono font-bold text-emerald-700">{s.student_code}</span>
                        <span className="font-semibold text-slate-900">
                          {s.first_name} {s.last_name}
                        </span>
                        <span className="text-slate-500">({s.class_name || "—"}, রোল: {s.roll_number || "—"})</span>
                      </div>
                      {already ? (
                        <span className="text-[11px] font-bold text-emerald-700">নিবন্ধিত</span>
                      ) : (
                        <span className="text-[11px] text-slate-500">পিতা: {s.father_name || "—"}</span>
                      )}
                    </label>
                  );
                })
              )}
            </div>
          </div>

          {/* Registered List with Serial Reordering & Status Progression */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-slate-900">
                নিবন্ধিত পরীক্ষার্থীর তালিকা ({toBanglaNumber(activeRegistrations.length)} জন)
              </h2>
              {activeRegistrations.some((r) => r.status === "draft") && (
                <button
                  type="button"
                  onClick={() =>
                    handleStatusChange(
                      activeRegistrations.filter((r) => r.status === "draft").map((r) => r.id),
                      "submitted"
                    )
                  }
                  className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                >
                  সব খসড়া বোর্ডে জমা দিন (Submit All Drafts)
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-y border-slate-200 text-slate-600">
                    <th className="py-2 px-2 text-center">ক্রমিক</th>
                    <th className="py-2 px-2 text-left">পরীক্ষার্থী (বাংলা / ইংরেজি / আরবি)</th>
                    <th className="py-2 px-2 text-left">জন্ম নিবন্ধন (১৭ অঙ্ক)</th>
                    <th className="py-2 px-2 text-center">স্ট্যাটাস</th>
                    <th className="py-2 px-2 text-right">পদক্ষেপ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeRegistrations.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        এই পরীক্ষা ও মারহালায় এখনো কোনো পরীক্ষার্থী নিবন্ধন করা হয়নি।
                      </td>
                    </tr>
                  ) : (
                    activeRegistrations.map((r, idx) => (
                      <tr key={r.id} className="hover:bg-slate-50/60">
                        <td className="py-2.5 px-2 text-center">
                          <div className="inline-flex items-center gap-1">
                            <span className="font-mono font-bold text-sm text-emerald-800 w-6">
                              {toBanglaNumber(r.serial_no)}
                            </span>
                            <div className="flex flex-col">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => handleMoveSerial(r.id, "up")}
                                className="p-0.5 text-slate-400 hover:text-slate-800 disabled:opacity-30 cursor-pointer"
                                title="উপরে নিন"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === activeRegistrations.length - 1}
                                onClick={() => handleMoveSerial(r.id, "down")}
                                className="p-0.5 text-slate-400 hover:text-slate-800 disabled:opacity-30 cursor-pointer"
                                title="নিচে নিন"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="py-2.5 px-2">
                          <div className="font-bold text-slate-900">{r.student_name_bn || "—"}</div>
                          <div className="text-[11px] text-slate-600 flex flex-wrap gap-2">
                            <span className="font-mono">{r.student_name_en || "ইংরেজি নাম বাকি"}</span>
                            {r.student_name_ar && <span dir="rtl">{r.student_name_ar}</span>}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 font-mono">
                          <div>{r.birth_reg_no || <span className="text-amber-600">দেওয়া হয়নি</span>}</div>
                          {r.bdris_verified_manually && (
                            <span className="text-[10px] text-emerald-700 font-sans font-semibold">
                              ✓ ম্যানুয়ালি যাচাইকৃত
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-center">{statusBadge(r.status)}</td>
                        <td className="py-2.5 px-2 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              loadRegIntoNameForm(r);
                              setActiveTab("names");
                            }}
                            className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold hover:bg-emerald-100 cursor-pointer"
                          >
                            নাম ও জন্মনিবন্ধন
                          </button>
                          {r.status === "draft" && (
                            <button
                              type="button"
                              onClick={() => handleStatusChange([r.id], "submitted")}
                              className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 font-semibold hover:bg-blue-100 cursor-pointer"
                            >
                              বোর্ডে জমা
                            </button>
                          )}
                          {r.status === "submitted" && (
                            <button
                              type="button"
                              onClick={() => handleStatusChange([r.id], "confirmed")}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700 cursor-pointer"
                            >
                              নিশ্চিত করুন
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleRemoveReg(r.id)}
                            className="p-1 text-rose-600 hover:bg-rose-50 rounded cursor-pointer align-middle"
                            title="তালিকা থেকে সরান"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Manual "Paid to Board" Record (NO auto-invoicing, NO auto-expense) */}
          <form
            onSubmit={handleSavePayment}
            className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-emerald-600" />
                  বোর্ডে ফি পরিশোধের ম্যানুয়াল রেকর্ড (Paid to Board)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  মোট প্রদেয়: <strong>৳{toBanglaNumber(feeSummary.totalPayable)}</strong> ({toBanglaNumber(feeSummary.examineeCount)} জন × ৳{toBanglaNumber(feeSummary.feePerExaminee)})।
                  এটি শুধুমাত্র বোর্ডে প্রদেয় ফি-এর ম্যানুয়াল রেকর্ড — শিক্ষার্থীদের নামে স্বয়ংক্রিয় ইনভয়েস বা হিসাব খাতে স্বয়ংক্রিয় খরচ পোস্ট করা হয় না।
                </p>
              </div>
              <button
                type="submit"
                disabled={!activeExam || !activeMarhala}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                <Save className="w-4 h-4" /> পরিশোধ তথ্য সংরক্ষণ করুন
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-600 mb-1">পরিশোধের অবস্থা</label>
                <select
                  value={paymentForm.status}
                  onChange={(e) =>
                    setPaymentForm({ ...paymentForm, status: e.target.value as BoardPaymentStatus })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="unpaid">অপরিশোধিত (Unpaid)</option>
                  <option value="partial">আংশিক পরিশোধিত (Partial)</option>
                  <option value="paid">পরিশোধিত (Paid to Board)</option>
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">পরিশোধিত পরিমাণ (৳)</label>
                <input
                  type="number"
                  min={0}
                  value={paymentForm.paid_amount}
                  onChange={(e) =>
                    setPaymentForm({ ...paymentForm, paid_amount: Number(e.target.value) || 0 })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">পরিশোধের তারিখ</label>
                <input
                  type="date"
                  value={paymentForm.payment_date}
                  onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">ব্যাংক চালান / রসিদ রেফারেন্স</label>
                <input
                  type="text"
                  placeholder="রসিদ বা ট্রানজেকশন নং"
                  value={paymentForm.receipt_ref}
                  onChange={(e) => setPaymentForm({ ...paymentForm, receipt_ref: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">মাধ্যম</label>
                <input
                  type="text"
                  value={paymentForm.payment_method}
                  onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value })}
                  placeholder="ব্যাংক / নগদ / বিকাশ"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 3: ARABIC + ENGLISH + BANGLA EXACT NAME ENTRY            */}
      {/* ============================================================ */}
      {activeTab === "names" && (
        <div className="print:hidden grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Examinee Selector Sidebar */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-2 max-h-[680px] overflow-y-auto">
            <h3 className="font-bold text-slate-900 text-sm pb-2 border-b border-slate-100">
              পরীক্ষার্থী নির্বাচন ({toBanglaNumber(activeRegistrations.length)} জন)
            </h3>
            {activeRegistrations.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">কোনো নিবন্ধিত পরীক্ষার্থী নেই।</p>
            ) : (
              activeRegistrations.map((r) => {
                const isSelected = activeReg?.id === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => loadRegIntoNameForm(r)}
                    className={`w-full text-left p-2.5 rounded-xl border text-xs transition cursor-pointer ${
                      isSelected
                        ? "bg-emerald-50 border-emerald-500 text-emerald-950"
                        : "bg-white border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">
                        #{toBanglaNumber(r.serial_no)} {r.student_name_bn || "—"}
                      </span>
                      {isBoardRegistrationLocked(r.status) && <Lock className="w-3 h-3 text-blue-600 shrink-0" />}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                      {r.student_name_en || "ইংরেজি নাম দেওয়া হয়নি"} | {r.birth_reg_no || "জন্ম নিবন্ধন বাকি"}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Exact Name & Birth Registration Form */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
            {!activeReg ? (
              <p className="text-sm text-slate-500 text-center py-10">
                বাম তালিকা থেকে একজন পরীক্ষার্থী নির্বাচন করুন।
              </p>
            ) : (
              <form onSubmit={handleSaveNames} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      ক্রমিক #{toBanglaNumber(activeReg.serial_no)} — আরবি, ইংরেজি ও বাংলা নাম এন্ট্রি
                    </h2>
                    <div className="mt-1">{statusBadge(activeReg.status)}</div>
                  </div>
                  <button
                    type="submit"
                    disabled={nameFieldsDisabled || isPending}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                  >
                    <Save className="w-4 h-4" /> নাম ও তথ্য সংরক্ষণ করুন
                  </button>
                </div>

                {/* Exact Entry Warning */}
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-950 space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>জন্ম নিবন্ধন / এনআইডি অনুযায়ী হুবহু লিখুন</span>
                  </div>
                  <p>
                    বানান, স্পেস, &quot;Md.&quot; / &quot;মোঃ&quot; বা যতিচিহ্ন সিস্টেম নিজে পরিবর্তন করবে না — আপনি ঠিক যেভাবে
                    লিখবেন, সেভাবেই বোর্ড ফরম ও তালিকায় সংরক্ষিত থাকবে।
                  </p>
                </div>

                {/* Manual BDRIS Verification Hint */}
                <div className="bg-sky-50 border border-sky-200 rounded-xl p-3 text-xs text-sky-950 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="font-bold">জন্ম নিবন্ধন ম্যানুয়াল যাচাইকরণ (bdris.gov.bd)</div>
                    <p className="text-sky-800">
                      ১৭ সংখ্যার জন্ম নিবন্ধন নম্বর ও জন্ম তারিখ দিয়ে সরকারি পোর্টালে ম্যানুয়ালি যাচাই করে নিন (কোনো স্বয়ংক্রিয়
                      ইন্টিগ্রেশন বা স্ক্র্যাপিং নেই)।
                    </p>
                  </div>
                  <a
                    href={BDRIS_VERIFY_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-bold shrink-0"
                  >
                    everify.bdris.gov.bd <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>

                {/* Locked Post-Submission Override Banner */}
                {activeRegLocked && (
                  <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 text-xs text-rose-950 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold flex items-center gap-1.5">
                        <Lock className="w-4 h-4 text-rose-600" />
                        <span>বোর্ডে জমা হওয়ার পর নামের ঘরগুলো লক রয়েছে</span>
                      </div>
                      {initialData.canAdminOverride && !adminOverrideUnlocked && (
                        <button
                          type="button"
                          onClick={() => setAdminOverrideUnlocked(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer"
                        >
                          <Unlock className="w-3.5 h-3.5" /> অ্যাডমিন ওভাররাইড আনলক করুন
                        </button>
                      )}
                    </div>
                    {adminOverrideUnlocked && (
                      <div>
                        <label className="block font-bold text-rose-900 mb-1">
                          সংশোধনের কারণ (আবশ্যক — অডিট লগে লিপিবদ্ধ হবে):
                        </label>
                        <input
                          type="text"
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          placeholder="যেমন: জন্ম নিবন্ধন সনদে বানান সংশোধন করা হয়েছে"
                          className="w-full px-3 py-2 border border-rose-300 rounded-xl bg-white"
                          required
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Student, Father, Mother Names in Bangla, English, Arabic */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">পরীক্ষার্থীর নাম (বাংলা)</label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      value={nameForm.student_name_bn}
                      onChange={(e) => setNameForm({ ...nameForm, student_name_bn: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Student Name (English — Exact)</label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      value={nameForm.student_name_en}
                      onChange={(e) => setNameForm({ ...nameForm, student_name_en: e.target.value })}
                      placeholder="e.g. Md. Abdullah"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 text-right" dir="rtl">
                      اسم الطالب (بالعربية)
                    </label>
                    <input
                      type="text"
                      dir="rtl"
                      disabled={nameFieldsDisabled}
                      value={nameForm.student_name_ar}
                      onChange={(e) => setNameForm({ ...nameForm, student_name_ar: e.target.value })}
                      placeholder="محمد عبد الله"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl text-right disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">পিতার নাম (বাংলা)</label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      value={nameForm.father_name_bn}
                      onChange={(e) => setNameForm({ ...nameForm, father_name_bn: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Father&apos;s Name (English — Exact)</label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      value={nameForm.father_name_en}
                      onChange={(e) => setNameForm({ ...nameForm, father_name_en: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 text-right" dir="rtl">
                      اسم الأب (بالعربية)
                    </label>
                    <input
                      type="text"
                      dir="rtl"
                      disabled={nameFieldsDisabled}
                      value={nameForm.father_name_ar}
                      onChange={(e) => setNameForm({ ...nameForm, father_name_ar: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl text-right disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">মাতার নাম (বাংলা)</label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      value={nameForm.mother_name_bn}
                      onChange={(e) => setNameForm({ ...nameForm, mother_name_bn: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Mother&apos;s Name (English — Exact)</label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      value={nameForm.mother_name_en}
                      onChange={(e) => setNameForm({ ...nameForm, mother_name_en: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 text-right" dir="rtl">
                      اسم الأم (بالعربية)
                    </label>
                    <input
                      type="text"
                      dir="rtl"
                      disabled={nameFieldsDisabled}
                      value={nameForm.mother_name_ar}
                      onChange={(e) => setNameForm({ ...nameForm, mother_name_ar: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl text-right disabled:bg-slate-100"
                    />
                  </div>
                </div>

                {/* DOB & 17-digit Birth Registration Number */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-100">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">জন্ম তারিখ (Date of Birth)</label>
                    <input
                      type="date"
                      disabled={nameFieldsDisabled}
                      value={nameForm.date_of_birth}
                      onChange={(e) => setNameForm({ ...nameForm, date_of_birth: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      ১৭ সংখ্যার জন্ম নিবন্ধন নম্বর (17-digit BRN)
                    </label>
                    <input
                      type="text"
                      disabled={nameFieldsDisabled}
                      maxLength={17}
                      value={nameForm.birth_reg_no}
                      onChange={(e) => setNameForm({ ...nameForm, birth_reg_no: e.target.value })}
                      placeholder="১৭ সংখ্যার ইংরেজি অঙ্ক"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono disabled:bg-slate-100"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    disabled={nameFieldsDisabled}
                    checked={nameForm.bdris_verified_manually}
                    onChange={(e) =>
                      setNameForm({ ...nameForm, bdris_verified_manually: e.target.checked })
                    }
                  />
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>everify.bdris.gov.bd পোর্টালে জন্ম নিবন্ধন ও জন্ম তারিখ ম্যানুয়ালি যাচাই করা হয়েছে</span>
                </label>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* TAB 4: PRINTABLE BEFAQ FORMS & LETTERS (STEP 9)              */}
      {/* ============================================================ */}
      {activeTab === "prints" && (
        <BoardPrintViews
          madrasaDetails={store.madrasaDetails}
          madrasaInfo={initialData.madrasaInfo}
          board={activeBoard}
          exam={activeExam}
          marhala={activeMarhala}
          centre={activeCentre}
          markazConfig={activeMarkaz}
          registrations={activeRegistrations}
          paymentRecord={activePaymentRecord}
          ilhaqCounts={initialData.ilhaqCounts}
        />
      )}
    </div>
  );
}
