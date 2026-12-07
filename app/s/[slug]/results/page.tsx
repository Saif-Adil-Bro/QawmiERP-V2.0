import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  Award,
  CheckCircle2,
  Search,
  User,
} from "lucide-react";
import { getGradeBadgeClass } from "@/lib/exam-grading";
import { toBanglaDigits } from "@/lib/public-website";
import {
  lookupPublicStudentExamResult,
  resolvePublicWebsiteBySlug,
} from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const site = await resolvePublicWebsiteBySlug(slug);
  if (!site || !site.config.show_results) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  return {
    title: `পরীক্ষার ফলাফল — ${site.madrasaName}`,
    description: `${site.madrasaName}-এর প্রকাশিত পরীক্ষার ফলাফল অনুসন্ধান`,
  };
}

export default async function PublicExamResultsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ exam?: string; studentId?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const requestedExamId = typeof sp?.exam === "string" ? sp.exam.trim() : "";
  const requestedStudentId =
    typeof sp?.studentId === "string" ? sp.studentId.trim() : "";

  const lookup = await lookupPublicStudentExamResult({
    slug,
    examId: requestedExamId,
    studentIdentifier: requestedStudentId,
  });

  if (!lookup.allowed || !lookup.site) {
    notFound();
  }

  const { site, exams, selectedExamId, studentIdQuery, result, notFoundMessage } =
    lookup;
  const { madrasaId, madrasaName, config, theme, gallery, committees, pages } =
    site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;

  return (
    <div
      data-public-site="true"
      data-public-results-page="true"
      className="min-h-screen bg-slate-50 text-slate-900 flex flex-col"
    >
      <PublicSiteHeader
        slug={slug}
        madrasaId={madrasaId}
        madrasaName={madrasaName}
        logoUrl={config.logo_url}
        theme={theme}
        config={config}
        hasGallery={gallery.length > 0}
        hasCommittees={committees.length > 0}
        navPages={pages}
        activeKey="results"
        subtitle="পরীক্ষার ফলাফল"
      />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Link
            href={baseHref}
            className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-slate-600 hover:text-slate-900 transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>হোমপেজে ফিরে যান</span>
          </Link>
        </div>

        {/* Search Panel */}
        <section className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-xs space-y-5">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center text-white shrink-0 ${theme.swatchClass}`}
            >
              <Award className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                পরীক্ষার ফলাফল অনুসন্ধান
              </h1>
              <p className="text-xs sm:text-sm text-slate-500">
                প্রকাশিত পরীক্ষা নির্বাচন করে শিক্ষার্থীর আইডি দিয়ে ফলাফল খুঁজুন
              </p>
            </div>
          </div>

          {exams.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-sm text-slate-600">
              বর্তমানে কোনো প্রকাশিত পরীক্ষার ফলাফল নেই।
            </div>
          ) : (
            <form
              method="GET"
              action={`${baseHref}/results`}
              className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end"
            >
              <div className="sm:col-span-5 space-y-1.5">
                <label
                  htmlFor="public-exam-select"
                  className="block text-xs font-extrabold text-slate-700"
                >
                  পরীক্ষা নির্বাচন করুন
                </label>
                <select
                  id="public-exam-select"
                  name="exam"
                  defaultValue={selectedExamId}
                  required
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-400"
                >
                  {exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-5 space-y-1.5">
                <label
                  htmlFor="public-student-id-input"
                  className="block text-xs font-extrabold text-slate-700"
                >
                  শিক্ষার্থীর আইডি
                </label>
                <input
                  id="public-student-id-input"
                  type="text"
                  name="studentId"
                  defaultValue={studentIdQuery}
                  required
                  placeholder="যেমন: MUSE-480001 বা 480001"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-400"
                />
              </div>

              <div className="sm:col-span-2">
                <button
                  type="submit"
                  className={`w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl font-extrabold text-sm shadow-xs transition ${theme.primaryBtnClass}`}
                >
                  <Search className="w-4 h-4" />
                  <span>খুঁজুন</span>
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Generic Not Found / Unpublished Notice */}
        {notFoundMessage && (
          <div
            data-public-result-not-found="true"
            role="status"
            className="bg-white rounded-2xl border border-amber-200 p-6 flex items-start gap-3.5 text-slate-800 shadow-xs"
          >
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm sm:text-base font-extrabold text-slate-900">
                {notFoundMessage}
              </p>
              <p className="text-xs text-slate-500">
                অনুগ্রহ করে সঠিক পরীক্ষা এবং শিক্ষার্থীর পূর্ণ আইডি অথবা আইডি নম্বর যাচাই করে আবার চেষ্টা করুন।
              </p>
            </div>
          </div>
        )}

        {/* Single-Student Result Card (Strictly isolated — zero classmate data) */}
        {result && (
          <section
            data-public-result-card="true"
            className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs space-y-6 p-6 sm:p-8"
          >
            {/* Header & Student Identity */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
              <div className="flex items-start gap-3.5">
                <div
                  className={`w-12 h-12 rounded-xl flex items-center justify-center text-white font-extrabold shrink-0 ${theme.swatchClass}`}
                >
                  <User className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-extrabold uppercase tracking-wide text-slate-500">
                    {result.examName}
                  </p>
                  <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                    {result.studentName}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm font-semibold text-slate-600">
                    <span>
                      আইডি:{" "}
                      <strong className="font-extrabold text-slate-900 tabular-nums">
                        {result.studentDisplayId}
                      </strong>
                    </span>
                    {result.className && (
                      <span>
                        জামাত:{" "}
                        <strong className="font-extrabold text-slate-900">
                          {result.className}
                        </strong>
                      </span>
                    )}
                    {result.rollNumber && (
                      <span>
                        রোল:{" "}
                        <strong className="font-extrabold text-slate-900 tabular-nums">
                          {toBanglaDigits(result.rollNumber)}
                        </strong>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-center">
                <span
                  className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-extrabold border ${getGradeBadgeClass(
                    result.gradeColor
                  )}`}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{result.gradeLabel}</span>
                </span>
              </div>
            </div>

            {/* Summary KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs font-bold text-slate-500">মোট নম্বর</p>
                <p className="text-lg sm:text-xl font-black text-slate-900 tabular-nums mt-1">
                  {toBanglaDigits(result.totalObtained)} /{" "}
                  {toBanglaDigits(result.totalMax)}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs font-bold text-slate-500">জিপিএ (GPA)</p>
                <p className="text-lg sm:text-xl font-black text-slate-900 tabular-nums mt-1">
                  {toBanglaDigits(result.gpa.toFixed(2))}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs font-bold text-slate-500">ফলাফল / বিভাগ</p>
                <p className="text-base sm:text-lg font-extrabold text-slate-900 mt-1">
                  {result.statusLabel} ({result.gradeLabel})
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs font-bold text-slate-500">মেধাস্থান</p>
                <p
                  className={`text-lg sm:text-xl font-black tabular-nums mt-1 ${theme.accentTextClass}`}
                >
                  {result.formattedMeritPosition}
                </p>
              </div>
            </div>

            {/* Subject-wise Marks Table */}
            <div className="space-y-3">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
                বিষয়ভিত্তিক নম্বর ও গ্রেড
              </h3>
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-extrabold text-slate-600">
                      <th className="py-3 px-4">বিষয়</th>
                      <th className="py-3 px-4 text-right">পূর্ণমান</th>
                      <th className="py-3 px-4 text-right">প্রাপ্ত নম্বর</th>
                      <th className="py-3 px-4 text-center">গ্রেড / বিভাগ</th>
                      <th className="py-3 px-4 text-right">জিপিএ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs sm:text-sm">
                    {result.subjects.map((sub, idx) => (
                      <tr key={`${sub.subjectName}-${idx}`} className="hover:bg-slate-50/60">
                        <td className="py-3 px-4 font-bold text-slate-900">
                          <div>{sub.subjectName}</div>
                          {sub.subParts && sub.subParts.length > 0 && (
                            <div className="text-[11px] font-medium text-slate-500 mt-0.5 tabular-nums">
                              {sub.subParts
                                .filter((p) => p.obtainedMarks !== "")
                                .map(
                                  (p) =>
                                    `${p.name}: ${toBanglaDigits(p.obtainedMarks)}/${toBanglaDigits(
                                      p.maxMarks
                                    )}`
                                )
                                .join(" • ")}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-semibold text-slate-600 tabular-nums">
                          {toBanglaDigits(sub.totalMarks)}
                        </td>
                        <td className="py-3 px-4 text-right font-extrabold text-slate-900 tabular-nums">
                          {sub.hasEntered ? toBanglaDigits(sub.marksObtained) : "—"}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-lg text-xs font-bold border ${getGradeBadgeClass(
                              sub.gradeColor
                            )}`}
                          >
                            {sub.gradeLabel}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-bold text-slate-700 tabular-nums">
                          {sub.hasEntered ? toBanglaDigits(sub.gpa.toFixed(2)) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
