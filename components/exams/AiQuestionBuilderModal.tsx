"use client";

import React, { useState, useEffect } from "react";
import {
  Sparkles,
  X,
  Loader2,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Save,
  RotateCcw,
  ShieldCheck,
  CheckSquare,
  Square,
  BookOpen,
} from "lucide-react";
import {
  bulkSaveQuestions,
  generateAiQuestionDraftsAction,
} from "@/app/actions/questions";
import {
  AI_DEFAULT_MARKS_BY_TYPE,
  AI_DIFFICULTY_LABELS_BN,
  AI_LANGUAGE_LABELS_BN,
  AI_QUESTION_BUILDER_DIFFICULTIES,
  AI_QUESTION_BUILDER_LANGUAGES,
  AI_QUESTION_BUILDER_MAX_COUNT,
  AI_QUESTION_BUILDER_TYPES,
  AI_QUESTION_TYPE_LABELS_BN,
  draftsToBulkSavePayload,
  formatTrueFalseLabel,
  type AiQuestionBuilderDifficulty,
  type AiQuestionBuilderLanguage,
  type AiQuestionBuilderType,
  type AiQuestionDraftItem,
} from "@/lib/ai/question-builder";
import { toBengaliNumerals, isArabicText } from "@/lib/utils";

interface AiQuestionBuilderModalProps {
  isOpen: boolean;
  onClose: () => void;
  classes: Array<{ id: string; name: string }>;
  subjects: Array<{ id: string; name: string }>;
  onSuccess: (savedCount: number) => void;
  defaultClassId?: string;
  defaultSubjectId?: string;
}

const OPTION_LABELS_BN = ["ক", "খ", "গ", "ঘ"];
const OPTION_LABELS_AR = ["أ", "ب", "ج", "د"];
const OPTION_LABELS_EN = ["A", "B", "C", "D"];

function getOptionPrefix(idx: number, lang: AiQuestionBuilderLanguage): string {
  if (lang === "ar") return `(${OPTION_LABELS_AR[idx] || idx + 1})`;
  if (lang === "en") return `(${OPTION_LABELS_EN[idx] || idx + 1})`;
  return `(${OPTION_LABELS_BN[idx] || idx + 1})`;
}

export default function AiQuestionBuilderModal({
  isOpen,
  onClose,
  classes,
  subjects,
  onSuccess,
  defaultClassId = "",
  defaultSubjectId = "",
}: AiQuestionBuilderModalProps) {
  const [classId, setClassId] = useState(defaultClassId);
  const [subjectId, setSubjectId] = useState(defaultSubjectId);
  const [chapterOrTopic, setChapterOrTopic] = useState("");
  const [questionType, setQuestionType] =
    useState<AiQuestionBuilderType>("MCQ");
  const [count, setCount] = useState<number>(5);
  const [difficulty, setDifficulty] =
    useState<AiQuestionBuilderDifficulty>("medium");
  const [language, setLanguage] = useState<AiQuestionBuilderLanguage>("bn");
  const [marksPerQuestion, setMarksPerQuestion] = useState<number>(
    AI_DEFAULT_MARKS_BY_TYPE.MCQ
  );

  const [isGenerating, setIsGenerating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [drafts, setDrafts] = useState<AiQuestionDraftItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [draftMeta, setDraftMeta] = useState<{
    classId: string;
    className: string;
    subjectId: string;
    subjectName: string;
    providerLabel: string;
    model: string;
    usesOwnKey: boolean;
    showProviderBadge: boolean;
    remainingBuilderQuota: number | null;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (!classId && defaultClassId) setClassId(defaultClassId);
    if (!subjectId && defaultSubjectId) setSubjectId(defaultSubjectId);
  }, [isOpen, defaultClassId, defaultSubjectId, classId, subjectId]);

  if (!isOpen) return null;

  const handleTypeChange = (nextType: AiQuestionBuilderType) => {
    setQuestionType(nextType);
    setMarksPerQuestion(AI_DEFAULT_MARKS_BY_TYPE[nextType]);
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!classId || !subjectId) {
      setErrorMessage("অনুগ্রহ করে জামাত ও বিষয় নির্বাচন করুন।");
      return;
    }
    if (chapterOrTopic.trim().length < 2) {
      setErrorMessage("অধ্যায় বা বিষয়বস্তু লিখুন (কমপক্ষে ২ অক্ষর)।");
      return;
    }
    const safeCount = Math.trunc(Number(count));
    if (
      !Number.isFinite(safeCount) ||
      safeCount < 1 ||
      safeCount > AI_QUESTION_BUILDER_MAX_COUNT
    ) {
      setErrorMessage(
        `প্রশ্নের সংখ্যা ১ থেকে ${toBengaliNumerals(AI_QUESTION_BUILDER_MAX_COUNT)}-এর মধ্যে হতে হবে।`
      );
      return;
    }

    setIsGenerating(true);
    try {
      const res = await generateAiQuestionDraftsAction({
        classId,
        subjectId,
        chapterOrTopic: chapterOrTopic.trim(),
        questionType,
        count: safeCount,
        difficulty,
        language,
        marksPerQuestion: Number(marksPerQuestion) || AI_DEFAULT_MARKS_BY_TYPE[questionType],
      });

      if (!res?.ok || !Array.isArray(res.drafts) || res.drafts.length === 0) {
        setErrorMessage(
          res?.error ||
            "AI প্রশ্ন খসড়া তৈরি করতে পারেনি। অনুগ্রহ করে আবার চেষ্টা করুন।"
        );
        return;
      }

      setDrafts(res.drafts);
      setSelectedIds(new Set(res.drafts.map((d) => d.draftId)));
      setDraftMeta(res.meta || null);
    } catch {
      setErrorMessage(
        "প্রশ্ন খসড়া তৈরিতে নেটওয়ার্ক বা সার্ভার ত্রুটি হয়েছে। আবার চেষ্টা করুন।"
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const toggleSelect = (draftId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(draftId)) next.delete(draftId);
      else next.add(draftId);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === drafts.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(drafts.map((d) => d.draftId)));
    }
  };

  const updateDraft = (
    draftId: string,
    patch: Partial<AiQuestionDraftItem>
  ) => {
    setDrafts((prev) =>
      prev.map((d) => (d.draftId === draftId ? { ...d, ...patch } : d))
    );
  };

  const updateMcqOption = (
    draftId: string,
    optIdx: 0 | 1 | 2 | 3,
    value: string
  ) => {
    setDrafts((prev) =>
      prev.map((d) => {
        if (d.draftId !== draftId || !d.mcq_options) return d;
        const nextOpts = [...d.mcq_options] as [string, string, string, string];
        nextOpts[optIdx] = value;
        const nextCorrectAnswer =
          d.correct_option_index !== undefined
            ? nextOpts[d.correct_option_index]
            : d.correct_answer;
        return {
          ...d,
          mcq_options: nextOpts,
          correct_answer: nextCorrectAnswer,
        };
      })
    );
  };

  const removeDraft = (draftId: string) => {
    setDrafts((prev) => prev.filter((d) => d.draftId !== draftId));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(draftId);
      return next;
    });
  };

  const handleSaveSelectedToBank = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);

    const chosenDrafts = drafts.filter((d) => selectedIds.has(d.draftId));
    const targetClassId = draftMeta?.classId || classId;
    const targetSubjectId = draftMeta?.subjectId || subjectId;

    const prepared = draftsToBulkSavePayload({
      classId: targetClassId,
      subjectId: targetSubjectId,
      drafts: chosenDrafts,
    });

    if (!prepared.ok) {
      setErrorMessage(prepared.error);
      return;
    }

    setIsSaving(true);
    try {
      const result = await bulkSaveQuestions(prepared.rows);
      if (result && "error" in result && result.error) {
        setErrorMessage(String(result.error));
        return;
      }

      const savedCount =
        (result && "count" in result && Number(result.count)) ||
        prepared.rows.length;
      setSuccessMessage(
        `${toBengaliNumerals(savedCount)}টি যাচাইকৃত প্রশ্ন প্রশ্নব্যাংকে সংরক্ষিত হয়েছে।`
      );
      setDrafts([]);
      setSelectedIds(new Set());
      onSuccess(savedCount);
    } catch {
      setErrorMessage(
        "প্রশ্ন সংরক্ষণে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।"
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetToForm = () => {
    setDrafts([]);
    setSelectedIds(new Set());
    setDraftMeta(null);
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  const selectedCount = drafts.filter((d) => selectedIds.has(d.draftId)).length;
  const hasDrafts = drafts.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 print:hidden"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-question-builder-title"
    >
      <div className="w-full max-w-4xl max-h-[92dvh] bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-emerald-800 via-teal-800 to-slate-900 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5 text-amber-300" />
            </div>
            <div className="min-w-0">
              <h2
                id="ai-question-builder-title"
                className="text-base sm:text-lg font-extrabold truncate"
              >
                AI প্রশ্ন বিল্ডার (খসড়া যাচাই ও সংরক্ষণ)
              </h2>
              <p className="text-xs text-emerald-100/85 truncate">
                অধ্যায় ও বিষয়বস্তু থেকে খসড়া প্রশ্ন তৈরি করুন — যাচাই ও সম্পাদনা শেষে প্রশ্নব্যাংকে সেভ করুন
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isGenerating || isSaving}
            className="p-2 rounded-xl hover:bg-white/15 text-white transition cursor-pointer shrink-0 disabled:opacity-50"
            aria-label="বন্ধ করুন"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* Error / Success Alerts */}
          {errorMessage && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs sm:text-sm flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}
          {successMessage && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs sm:text-sm flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Step 1: Generator Form */}
          {!hasDrafts && (
            <form onSubmit={handleGenerate} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    জামাত / শ্রেণি *
                  </label>
                  <select
                    required
                    value={classId}
                    onChange={(e) => setClassId(e.target.value)}
                    disabled={isGenerating}
                    className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="">জামাত নির্বাচন করুন</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    বিষয় / কিতাব *
                  </label>
                  <select
                    required
                    value={subjectId}
                    onChange={(e) => setSubjectId(e.target.value)}
                    disabled={isGenerating}
                    className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="">বিষয় নির্বাচন করুন</option>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  অধ্যায় / বিষয়বস্তু (শিক্ষকের লেখা) *
                </label>
                <textarea
                  required
                  rows={4}
                  value={chapterOrTopic}
                  onChange={(e) => setChapterOrTopic(e.target.value)}
                  disabled={isGenerating}
                  placeholder="যেমন: কিতাবুছ সালাত — নামাজের ফরজ ও ওয়াজিবসমূহ, সাহু সিজদার নিয়ম... অথবা নির্দিষ্ট অনুচ্ছেদ/পাঠ্যবস্তু লিখুন"
                  className="w-full p-3 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  শুধু পাঠ্য অধ্যায়/বিষয়বস্তু লিখুন — কোনো শিক্ষার্থীর ব্যক্তিগত তথ্য লিখবেন না।
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    প্রশ্নের ধরন *
                  </label>
                  <select
                    value={questionType}
                    onChange={(e) =>
                      handleTypeChange(e.target.value as AiQuestionBuilderType)
                    }
                    disabled={isGenerating}
                    className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {AI_QUESTION_BUILDER_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {AI_QUESTION_TYPE_LABELS_BN[t]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    কঠিনতার স্তর
                  </label>
                  <select
                    value={difficulty}
                    onChange={(e) =>
                      setDifficulty(
                        e.target.value as AiQuestionBuilderDifficulty
                      )
                    }
                    disabled={isGenerating}
                    className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {AI_QUESTION_BUILDER_DIFFICULTIES.map((d) => (
                      <option key={d} value={d}>
                        {AI_DIFFICULTY_LABELS_BN[d]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    ভাষা
                  </label>
                  <select
                    value={language}
                    onChange={(e) =>
                      setLanguage(e.target.value as AiQuestionBuilderLanguage)
                    }
                    disabled={isGenerating}
                    className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {AI_QUESTION_BUILDER_LANGUAGES.map((l) => (
                      <option key={l} value={l}>
                        {AI_LANGUAGE_LABELS_BN[l]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    প্রতি প্রশ্নের নম্বর
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={marksPerQuestion}
                    onChange={(e) =>
                      setMarksPerQuestion(Math.max(1, Number(e.target.value) || 1))
                    }
                    disabled={isGenerating}
                    className="w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1.5">
                  প্রশ্নের সংখ্যা (সর্বোচ্চ {toBengaliNumerals(AI_QUESTION_BUILDER_MAX_COUNT)}টি / বার)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={AI_QUESTION_BUILDER_MAX_COUNT}
                    value={count}
                    onChange={(e) => setCount(Number(e.target.value))}
                    disabled={isGenerating}
                    className="w-24 p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm font-bold text-center outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  {[5, 10, 15, 20].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={isGenerating}
                      onClick={() => setCount(preset)}
                      className={`px-3 py-2 rounded-xl text-xs font-bold border transition cursor-pointer ${
                        count === preset
                          ? "bg-emerald-600 text-white border-emerald-600"
                          : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400"
                      }`}
                    >
                      {toBengaliNumerals(preset)}টি
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-700 dark:text-amber-300" />
                <span>
                  <strong>খসড়া যাচাই বাধ্যতামূলক:</strong> AI তৈরি প্রশ্নগুলো প্রথমে খসড়া তালিকায় দেখাবে। আপনি প্রতিটি প্রশ্ন পড়ে, সম্পাদনা বা বাদ দিয়ে তবেই প্রশ্নব্যাংকে সেভ করবেন — সরাসরি সেভ বা প্রকাশ হয় না।
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isGenerating}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-bold transition cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={isGenerating}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-sm transition cursor-pointer"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>খসড়া তৈরি হচ্ছে...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      <span>খসড়া প্রশ্ন তৈরি করুন</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}

          {/* Step 2: Draft Review, Inline Edit, Delete & Explicit Save */}
          {hasDrafts && (
            <div className="space-y-4">
              {/* Summary Bar */}
              <div className="p-3.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2 font-bold text-emerald-950 dark:text-emerald-200">
                    <BookOpen className="w-4 h-4 text-emerald-600" />
                    <span>
                      {draftMeta?.className} · {draftMeta?.subjectName} ·{" "}
                      {AI_QUESTION_TYPE_LABELS_BN[drafts[0].question_type]}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 text-[11px] font-extrabold">
                      খসড়া (এখনো সেভ হয়নি)
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-2">
                    <span>
                      মোট {toBengaliNumerals(drafts.length)}টি খসড়া · নির্বাচিত{" "}
                      <strong>{toBengaliNumerals(selectedCount)}টি</strong>
                    </span>
                    {draftMeta?.showProviderBadge && (
                      <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">
                        {draftMeta.providerLabel} · {draftMeta.model}
                      </span>
                    )}
                    {draftMeta && draftMeta.remainingBuilderQuota !== null && (
                      <span>
                        আজকের বাকি বিল্ডার কোটা:{" "}
                        <strong>
                          {toBengaliNumerals(draftMeta.remainingBuilderQuota)}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
                  >
                    {selectedIds.size === drafts.length ? (
                      <>
                        <Square className="w-3.5 h-3.5" />
                        <span>সব আনসিলেক্ট</span>
                      </>
                    ) : (
                      <>
                        <CheckSquare className="w-3.5 h-3.5 text-emerald-600" />
                        <span>সব বাছাই</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleResetToForm}
                    disabled={isSaving}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>নতুন করে তৈরি</span>
                  </button>
                </div>
              </div>

              {/* Editable Draft Cards */}
              <div className="space-y-3">
                {drafts.map((draft, idx) => {
                  const isChecked = selectedIds.has(draft.draftId);
                  const isRtl =
                    draft.language === "ar" || isArabicText(draft.question_text);

                  return (
                    <div
                      key={draft.draftId}
                      className={`p-4 rounded-xl border transition space-y-3 ${
                        isChecked
                          ? "bg-white dark:bg-slate-900 border-emerald-300 dark:border-emerald-700 shadow-2xs"
                          : "bg-slate-50/70 dark:bg-slate-900/40 border-slate-200 dark:border-slate-800 opacity-75"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelect(draft.draftId)}
                            className="w-4 h-4 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
                          />
                          <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                            প্রশ্ন {toBengaliNumerals(idx + 1)}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-bold">
                            {AI_QUESTION_TYPE_LABELS_BN[draft.question_type]}
                          </span>
                        </label>

                        <div className="flex items-center gap-2">
                          <div className="flex items-center gap-1 text-xs">
                            <span className="text-slate-500 font-semibold">নম্বর:</span>
                            <input
                              type="number"
                              min={1}
                              max={500}
                              value={draft.marks}
                              onChange={(e) =>
                                updateDraft(draft.draftId, {
                                  marks: Math.max(1, Number(e.target.value) || 1),
                                })
                              }
                              className="w-16 px-2 py-1 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-xs font-bold text-center"
                            />
                          </div>
                          <select
                            value={draft.difficulty}
                            onChange={(e) =>
                              updateDraft(draft.draftId, {
                                difficulty: e.target
                                  .value as AiQuestionBuilderDifficulty,
                              })
                            }
                            className="px-2 py-1 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold"
                          >
                            {AI_QUESTION_BUILDER_DIFFICULTIES.map((d) => (
                              <option key={d} value={d}>
                                {AI_DIFFICULTY_LABELS_BN[d]}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => removeDraft(draft.draftId)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                            title="খসড়া বাদ দিন"
                            aria-label="খসড়া বাদ দিন"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Question Text */}
                      <textarea
                        rows={draft.question_type === "Broad" ? 3 : 2}
                        value={draft.question_text}
                        dir={isRtl ? "rtl" : "auto"}
                        onChange={(e) =>
                          updateDraft(draft.draftId, {
                            question_text: e.target.value,
                          })
                        }
                        className={`w-full p-2.5 border border-slate-300 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-emerald-500 ${
                          isRtl ? "text-right font-amiri text-base" : ""
                        }`}
                      />

                      {/* MCQ 4 Options + Correct Answer Selector */}
                      {draft.question_type === "MCQ" && draft.mcq_options && (
                        <div className="space-y-2 pt-1">
                          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                            ৪টি অপশন ও সঠিক উত্তর চিহ্নিত করুন:
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {([0, 1, 2, 3] as const).map((optIdx) => {
                              const isCorrect =
                                draft.correct_option_index === optIdx;
                              return (
                                <div
                                  key={optIdx}
                                  className={`flex items-center gap-2 p-2 rounded-xl border ${
                                    isCorrect
                                      ? "bg-emerald-50/90 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700"
                                      : "bg-slate-50/70 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700"
                                  }`}
                                >
                                  <input
                                    type="radio"
                                    name={`correct-${draft.draftId}`}
                                    checked={isCorrect}
                                    onChange={() =>
                                      updateDraft(draft.draftId, {
                                        correct_option_index: optIdx,
                                        correct_answer:
                                          draft.mcq_options?.[optIdx] || "",
                                      })
                                    }
                                    title="সঠিক উত্তর হিসেবে চিহ্নিত করুন"
                                    className="w-4 h-4 text-emerald-600 cursor-pointer shrink-0"
                                  />
                                  <span className="text-xs font-extrabold text-slate-600 dark:text-slate-300 shrink-0">
                                    {getOptionPrefix(optIdx, draft.language)}
                                  </span>
                                  <input
                                    type="text"
                                    value={draft.mcq_options?.[optIdx] || ""}
                                    dir={isRtl ? "rtl" : "auto"}
                                    onChange={(e) =>
                                      updateMcqOption(
                                        draft.draftId,
                                        optIdx,
                                        e.target.value
                                      )
                                    }
                                    className={`flex-1 bg-transparent text-xs sm:text-sm text-slate-900 dark:text-white outline-none ${
                                      isRtl ? "text-right" : ""
                                    }`}
                                  />
                                  {isCorrect && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold shrink-0">
                                      সঠিক
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* True/False Correct Answer Selector */}
                      {draft.question_type === "TrueFalse" && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                            সঠিক উত্তর:
                          </span>
                          {([true, false] as const).map((val) => {
                            const active = draft.correct_boolean === val;
                            return (
                              <button
                                key={String(val)}
                                type="button"
                                onClick={() =>
                                  updateDraft(draft.draftId, {
                                    correct_boolean: val,
                                    correct_answer: formatTrueFalseLabel(
                                      val,
                                      draft.language
                                    ),
                                  })
                                }
                                className={`px-3 py-1 rounded-lg text-xs font-bold border transition cursor-pointer ${
                                  active
                                    ? "bg-emerald-600 text-white border-emerald-600"
                                    : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700"
                                }`}
                              >
                                {formatTrueFalseLabel(val, draft.language)}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Chapter & Teacher Note */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <input
                          type="text"
                          value={draft.chapter}
                          onChange={(e) =>
                            updateDraft(draft.draftId, {
                              chapter: e.target.value,
                            })
                          }
                          placeholder="অধ্যায় / বাব"
                          className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded-lg bg-slate-50/70 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 outline-none focus:border-emerald-500"
                        />
                        <input
                          type="text"
                          value={draft.answer_note || ""}
                          onChange={(e) =>
                            updateDraft(draft.draftId, {
                              answer_note: e.target.value,
                            })
                          }
                          placeholder="শিক্ষকের উত্তর-সংকেত / নোট (ঐচ্ছিক)"
                          className="px-2.5 py-1.5 border border-slate-200 dark:border-slate-700 rounded-lg bg-slate-50/70 dark:bg-slate-800/60 text-xs text-slate-700 dark:text-slate-200 outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer for Step 2 */}
        {hasDrafts && (
          <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-900/95 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              সেভ না করে বন্ধ করলে ডাটাবেসে কিছুই সংরক্ষিত হবে না।
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isSaving}
                className="px-4 py-2 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs sm:text-sm font-bold hover:bg-slate-100 cursor-pointer"
              >
                বাতিল করুন
              </button>
              <button
                type="button"
                onClick={handleSaveSelectedToBank}
                disabled={isSaving || selectedCount === 0}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-bold shadow-sm transition cursor-pointer"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>সংরক্ষণ হচ্ছে...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>
                      প্রশ্নব্যাংকে সেভ করুন ({toBengaliNumerals(selectedCount)}টি)
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
