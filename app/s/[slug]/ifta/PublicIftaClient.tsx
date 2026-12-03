"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Loader2,
  Search,
  Send,
} from "lucide-react";
import { submitPublicFatwaQuestion } from "@/app/actions/fatwa";
import {
  FATWA_SUGGESTED_CATEGORIES,
  type PublicFatwaArchiveItem,
} from "@/lib/fatwa";
import {
  makePublicExcerpt,
  resolveWebsiteTheme,
  type WebsiteThemePreset,
} from "@/lib/public-website";

function formatDateBn(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("bn-BD", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Dhaka",
  });
}

export default function PublicIftaClient({
  slug,
  madrasaName,
  archive,
  migrationMissing,
  theme,
}: {
  slug: string;
  madrasaName: string;
  archive: PublicFatwaArchiveItem[];
  migrationMissing: boolean;
  theme?: WebsiteThemePreset;
}) {
  const activeTheme = theme || resolveWebsiteTheme("emerald");
  const [askerName, setAskerName] = useState("");
  const [askerContact, setAskerContact] = useState("");
  const [category, setCategory] = useState<string>(FATWA_SUGGESTED_CATEGORIES[0]);
  const [question, setQuestion] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");

  const categoriesInArchive = useMemo(() => {
    const set = new Set<string>();
    for (const item of archive) {
      if (item.category) set.add(item.category);
    }
    return Array.from(set);
  }, [archive]);

  const filteredArchive = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return archive.filter((item) => {
      if (selectedCategory !== "ALL" && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        String(item.category || "").toLowerCase().includes(q) ||
        String(item.references_text || "").toLowerCase().includes(q)
      );
    });
  }, [archive, searchQuery, selectedCategory]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitResult(null);
    try {
      const res = await submitPublicFatwaQuestion({
        slug,
        askerName,
        askerContact,
        category,
        question,
      });
      if (res.success) {
        setAskerName("");
        setAskerContact("");
        setCategory(FATWA_SUGGESTED_CATEGORIES[0]);
        setQuestion("");
        setSubmitResult({
          type: "success",
          text: "আপনার প্রশ্নটি দারুল ইফতা বিভাগে সফলভাবে গৃহীত হয়েছে। যাচাই ও উত্তরের পর প্রয়োজনে প্রকাশ করা হবে।",
        });
      } else {
        setSubmitResult({
          type: "error",
          text: res.error || "প্রশ্ন জমা দেওয়া যায়নি। আবার চেষ্টা করুন।",
        });
      }
    } catch (err: any) {
      setSubmitResult({
        type: "error",
        text: err?.message || "প্রশ্ন জমা দেওয়া যায়নি। আবার চেষ্টা করুন।",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-10">
      {/* Ask Form */}
      <section className="bg-white rounded-3xl border border-slate-200/80 shadow-xs p-6 sm:p-8 space-y-5">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
            দারুল ইফতা — মাসআলা জিজ্ঞাসা করুন
          </h1>
          <p className="text-xs sm:text-sm text-slate-600">
            {madrasaName}-এর দারুল ইফতা বিভাগে আপনার শরঈ প্রশ্ন পাঠান। আপনার নাম ও যোগাযোগের তথ্য সম্পূর্ণ গোপন রাখা হবে।
          </p>
        </div>

        {submitResult && (
          <div
            role="status"
            className={`p-3.5 rounded-2xl text-xs sm:text-sm font-medium flex items-start gap-2.5 border ${
              submitResult.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-rose-50 border-rose-200 text-rose-800"
            }`}
          >
            {submitResult.type === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{submitResult.text}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs sm:text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="font-bold text-slate-700 block mb-1">আপনার নাম *</label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={120}
                value={askerName}
                onChange={(e) => setAskerName(e.target.value)}
                placeholder="আপনার নাম লিখুন"
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-white"
              />
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">
                ফোন বা ইমেইল (ঐচ্ছিক — গোপন থাকবে)
              </label>
              <input
                type="text"
                maxLength={120}
                value={askerContact}
                onChange={(e) => setAskerContact(e.target.value)}
                placeholder="01XXXXXXXXX"
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-white"
              />
            </div>

            <div>
              <label className="font-bold text-slate-700 block mb-1">বিষয় / ক্যাটাগরি</label>
              <input
                type="text"
                list="public-fatwa-categories"
                maxLength={80}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="ইবাদত, মুআমালাত, পরিবার..."
                className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-white"
              />
              <datalist id="public-fatwa-categories">
                {FATWA_SUGGESTED_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat} />
                ))}
              </datalist>
            </div>
          </div>

          <div>
            <label className="font-bold text-slate-700 block mb-1">আপনার প্রশ্ন *</label>
            <textarea
              rows={4}
              required
              minLength={10}
              maxLength={4000}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="মাসআলা বা প্রশ্নটি স্পষ্ট ও বিস্তারিতভাবে লিখুন (কমপক্ষে ১০ অক্ষর)..."
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-white"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-xs cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              <span>প্রশ্ন পাঠান</span>
            </button>
          </div>
        </form>
      </section>

      {/* Public Archive */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className={`w-5 h-5 ${activeTheme.accentTextClass}`} />
            <h2 className="text-lg font-extrabold text-slate-900">প্রকাশিত ফতোয়া আর্কাইভ</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {categoriesInArchive.length > 0 && (
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl font-semibold text-slate-700"
              >
                <option value="ALL">সকল বিষয়</option>
                {categoriesInArchive.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            )}
            <div className="relative min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="আর্কাইভে খুঁজুন..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-xl"
              />
            </div>
          </div>
        </div>

        {migrationMissing || filteredArchive.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-10 text-center text-xs sm:text-sm text-slate-500">
            এখনো কোনো প্রকাশিত ফতোয়া নেই।
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredArchive.map((item) => {
              const questionTitle = makePublicExcerpt(item.question, 140);
              const answerExcerpt = makePublicExcerpt(item.answer, 140);
              return (
                <Link
                  key={item.id}
                  href={`/s/${encodeURIComponent(slug)}/ifta/${encodeURIComponent(item.id)}`}
                  className="group flex flex-col justify-between bg-white rounded-2xl border border-slate-200/80 hover:border-slate-300 hover:shadow-md transition shadow-xs p-5 space-y-3 focus:outline-none focus:ring-2 focus:ring-slate-400"
                >
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      {item.category ? (
                        <span
                          className={`px-2.5 py-0.5 rounded-full border font-bold ${activeTheme.accentBadgeClass}`}
                        >
                          {item.category}
                        </span>
                      ) : (
                        <span />
                      )}
                      {item.answered_at && (
                        <span className="text-[11px] text-slate-500">
                          {formatDateBn(item.answered_at)}
                        </span>
                      )}
                    </div>

                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 leading-snug line-clamp-2 group-hover:underline break-words">
                      {questionTitle}
                    </h3>

                    {answerExcerpt && (
                      <p className="text-xs sm:text-sm text-slate-600 leading-relaxed break-words">
                        {answerExcerpt}
                      </p>
                    )}
                  </div>

                  <div
                    className={`inline-flex items-center gap-1 text-xs font-bold pt-2 border-t border-slate-100 ${activeTheme.accentTextClass}`}
                  >
                    <span>বিস্তারিত ফতোয়া পড়ুন</span>
                    <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
