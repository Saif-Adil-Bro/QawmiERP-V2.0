import Link from "next/link";
import {
  ArrowRight,
  Award,
  Bell,
  BookOpen,
  Calendar,
  ExternalLink,
  GraduationCap,
  HeartHandshake,
  Image as ImageIcon,
  Link2,
  Mail,
  MapPin,
  Phone,
  Quote,
  ShieldCheck,
  Users,
} from "lucide-react";
import {
  PUBLIC_HOME_GALLERY_LIMIT,
  PUBLIC_HOME_NOTICES_LIMIT,
  PUBLIC_HOME_STUDENTS_LIMIT,
  PUBLIC_HOME_TEACHERS_LIMIT,
  makePublicExcerpt,
  slicePublicSectionPreview,
  toBanglaDigits,
  type ResolvedPublicWebsite,
} from "@/lib/public-website";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";
import { PublicHeroCarousel } from "@/components/public-website/PublicHeroCarousel";
import {
  ClassicExpandableText,
  ClassicLeaderAvatar,
} from "@/components/public-website/ClassicExpandableText";
import {
  SafePublicGalleryCard,
  SafePublicLogo,
  SafePublicStudentAvatar,
} from "@/components/public-website/SafePublicImage";

function formatNoticeDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("bn-BD", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Dhaka",
  });
}

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

/**
 * Institutional "Classic" homepage layout for `/s/[slug]` (FOLLOWUP107 + FOLLOWUP108).
 *
 * Exact section order (any section without data or with its toggle OFF is omitted):
 * 1. Update ticker (latest 1–3 notices, CSS animation respecting prefers-reduced-motion)
 * 2. Identity block (madrasa registration_no line, omitted if absent — no EIIN/School code)
 * 3. Hero (reuses PublicHeroCarousel with "স্বাগতম…" overlay, or static hero when no slides)
 * 4. সম্পর্কে (about_text + "বিস্তারিত পড়ুন")
 * 5. পরিচালকদের বাণী (leader_messages, max 2, plain text only, photo or initials avatar)
 * 6. নোটিশ বোর্ড (notices projection + "সকল নোটিশ")
 * 7. পরীক্ষার ফলাফল (FOLLOWUP108 B3: published exams + "ফলাফল দেখুন", when show_results ON & >=1 published exam)
 * 8. পরিসংখ্যান (core stats + জামাতভিত্তিক শিক্ষার্থী পরিসংখ্যান cards in Bengali numerals)
 * 9. গুরুত্বপূর্ণ লিঙ্ক সমূহ (important_links single list)
 * 10. Optional existing sections when toggled ON (বিভাগসমূহ, শিক্ষকবৃন্দ, কমিটি, শিক্ষার্থীরা, গ্যালারি)
 * 11. যোগাযোগ ফুটার (consolidated public contact information)
 */
export function ClassicPublicHome({
  slug,
  site,
}: {
  slug: string;
  site: ResolvedPublicWebsite;
}) {
  const {
    madrasaId,
    madrasaName,
    config,
    theme,
    departments,
    notices,
    teachers,
    committees,
    pages,
    gallery,
    stats,
    studentCountLabel,
    students,
    registrationNo,
    publishedExams,
  } = site;

  const baseHref = `/s/${encodeURIComponent(slug)}`;
  const admissionHref = `/admission?madrasa=${encodeURIComponent(madrasaId)}`;
  const donateHref = `/donate?madrasa=${encodeURIComponent(madrasaId)}`;

  const heroSlides = Array.isArray(config.hero_slides) ? config.hero_slides : [];
  const tickerNotices = config.show_notices ? notices.slice(0, 3) : [];
  const leaderMessages = Array.isArray(config.leader_messages)
    ? config.leader_messages
    : [];
  const importantLinks = Array.isArray(config.important_links)
    ? config.important_links
    : [];
  const classCounts = stats?.classCounts || [];

  const noticesPreview = slicePublicSectionPreview(notices, PUBLIC_HOME_NOTICES_LIMIT);
  const teachersPreview = slicePublicSectionPreview(teachers, PUBLIC_HOME_TEACHERS_LIMIT);
  const studentsPreview = slicePublicSectionPreview(students, PUBLIC_HOME_STUDENTS_LIMIT);
  const galleryPreview = slicePublicSectionPreview(gallery, PUBLIC_HOME_GALLERY_LIMIT);

  const hasContactInfo = Boolean(
    config.address || config.contact_phone || config.contact_email
  );
  const showResultsSection = Boolean(
    config.show_results && publishedExams.length > 0
  );
  const showStatsSection = Boolean(stats || studentCountLabel);

  return (
    <div
      data-public-site="true"
      data-layout-theme="classic"
      className="min-h-screen bg-[#f8f9fa] text-slate-900 flex flex-col"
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
        isHome
        activeKey="home"
      />

      {/* 1. Update Ticker (CSS animation, no <marquee>, respects prefers-reduced-motion) */}
      {tickerNotices.length > 0 && (
        <div
          data-classic-ticker="true"
          role="region"
          aria-label="সর্বশেষ আপডেট"
          className="bg-white border-b border-slate-200"
        >
          <div className="max-w-6xl mx-auto px-4 sm:px-6 flex items-stretch">
            <div
              className={`shrink-0 px-3 sm:px-4 py-2 text-xs font-extrabold text-white flex items-center gap-1.5 ${theme.swatchClass}`}
            >
              <Bell className="w-3.5 h-3.5" />
              <span>আপডেট</span>
            </div>
            <div className="public-notice-ticker-viewport flex-1 overflow-hidden py-2 px-3 flex items-center">
              <div className="public-notice-ticker-track gap-8 text-xs sm:text-sm font-semibold text-slate-800">
                {[0, 1].map((dupIdx) => (
                  <div
                    key={dupIdx}
                    aria-hidden={dupIdx === 1}
                    className="inline-flex items-center gap-8 shrink-0 pr-8"
                  >
                    {tickerNotices.map((item) => (
                      <Link
                        key={`${dupIdx}-${item.id}`}
                        href={`${baseHref}/notice/${encodeURIComponent(item.id)}`}
                        tabIndex={dupIdx === 1 ? -1 : undefined}
                        className="inline-flex items-center gap-2 hover:underline focus:underline"
                      >
                        <span className="text-slate-400">•</span>
                        <span>{item.title}</span>
                      </Link>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. Identity Block (madrasa registration_no line — omitted if absent; never EIIN/School code) */}
      {registrationNo && (
        <div
          data-classic-identity-block="true"
          className="bg-slate-100/90 border-b border-slate-200"
        >
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
            <span className="font-semibold">{madrasaName}</span>
            <span className="font-bold tabular-nums text-slate-800">
              রেজি. নং: {registrationNo}
            </span>
          </div>
        </div>
      )}

      {/* 3. Hero (Reuses PublicHeroCarousel with "স্বাগতম…" overlay, or clean static hero) */}
      {heroSlides.length > 0 ? (
        <PublicHeroCarousel
          slides={heroSlides}
          effect={config.hero_carousel_effect}
          autoplay={config.hero_carousel_autoplay}
          intervalSec={config.hero_carousel_interval_sec}
          madrasaName={madrasaName}
          logoUrl={config.logo_url}
          theme={theme}
          admissionHref={admissionHref}
          donateHref={donateHref}
          welcomeEyebrow={`স্বাগতম — ${madrasaName}`}
        />
      ) : (
        <section
          id="home"
          className={`relative overflow-hidden bg-gradient-to-br ${theme.heroBgClass} text-white`}
        >
          {config.banner_url && (
            <img
              src={config.banner_url}
              alt={`${madrasaName} ব্যানার`}
              className="absolute inset-0 w-full h-full object-cover opacity-25"
            />
          )}
          <div className="relative max-w-6xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
            <div className="max-w-3xl space-y-4">
              <p className="text-xs sm:text-sm font-bold tracking-wide text-white/85">
                স্বাগতম
              </p>
              <div className="flex items-center gap-4">
                <SafePublicLogo
                  imageUrl={config.logo_url}
                  madrasaName={madrasaName}
                  hideOnError
                  className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl object-cover border border-white/30 bg-white shrink-0"
                />
                <h1 className="text-2xl sm:text-4xl font-black tracking-tight leading-tight">
                  {madrasaName}
                </h1>
              </div>
              {config.tagline && (
                <p className="text-sm sm:text-base text-white/90 font-medium leading-relaxed">
                  {config.tagline}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <Link
                  href={admissionHref}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-white text-slate-900 hover:bg-slate-100 font-bold text-sm transition"
                >
                  <GraduationCap className="w-4 h-4" />
                  <span>অনলাইন ভর্তি</span>
                </Link>
                <Link
                  href={donateHref}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/30 font-bold text-sm transition"
                >
                  <HeartHandshake className="w-4 h-4" />
                  <span>দান করুন</span>
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-10 space-y-12">
        {/* 4. সম্পর্কে (About section with "বিস্তারিত পড়ুন") */}
        {config.about_text && (
          <section
            id="about"
            data-classic-section="about"
            className="bg-white rounded-xl border border-slate-200 p-6 sm:p-8 space-y-3"
          >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <BookOpen className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                  প্রতিষ্ঠান সম্পর্কে
                </h2>
              </div>
            </div>
            <ClassicExpandableText
              text={config.about_text}
              maxChars={320}
              expandLabel="বিস্তারিত পড়ুন"
              collapseLabel="সংক্ষিপ্ত করুন"
              accentTextClass={theme.accentTextClass}
            />
          </section>
        )}

        {/* 5. পরিচালকদের বাণী (Leader Messages — omitted when empty) */}
        {leaderMessages.length > 0 && (
          <section
            id="leader-messages"
            data-classic-section="leader-messages"
            className="space-y-4"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
              <Quote className={`w-5 h-5 ${theme.accentTextClass}`} />
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                পরিচালকদের বাণী
              </h2>
            </div>
            <div
              className={`grid grid-cols-1 ${
                leaderMessages.length > 1 ? "md:grid-cols-2" : ""
              } gap-5`}
            >
              {leaderMessages.map((entry, idx) => (
                <article
                  key={`${entry.role_label}-${entry.name}-${idx}`}
                  data-leader-card="true"
                  className="bg-white rounded-xl border border-slate-200 p-5 sm:p-6 space-y-4"
                >
                  <div className="flex items-center gap-4">
                    <ClassicLeaderAvatar
                      name={entry.name}
                      photoUrl={entry.photo_url}
                      swatchClass={theme.swatchClass}
                    />
                    <div className="min-w-0 space-y-0.5">
                      <p
                        className={`text-xs font-extrabold uppercase tracking-wide ${theme.accentTextClass}`}
                      >
                        {entry.role_label}
                      </p>
                      <h3 className="text-base sm:text-lg font-extrabold text-slate-900 break-words">
                        {entry.name}
                      </h3>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-slate-100">
                    <ClassicExpandableText
                      text={entry.message}
                      maxChars={240}
                      expandLabel="আরো পড়ুন"
                      collapseLabel="সংক্ষিপ্ত করুন"
                      accentTextClass={theme.accentTextClass}
                    />
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* 6. নোটিশ বোর্ড */}
        {config.show_notices && (
          <section
            id="notices"
            data-classic-section="notices"
            className="space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Bell className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                  নোটিশ বোর্ড
                </h2>
              </div>
              <Link
                href={`${baseHref}/notices`}
                className={`inline-flex items-center gap-1 text-xs sm:text-sm font-bold hover:underline ${theme.accentTextClass}`}
              >
                <span>সকল নোটিশ</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
            {notices.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-6 text-sm text-slate-500">
                বর্তমানে কোনো প্রকাশিত নোটিশ নেই।
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {noticesPreview.items.map((notice) => {
                  const excerpt = makePublicExcerpt(notice.content, 130);
                  return (
                    <Link
                      key={notice.id}
                      href={`${baseHref}/notice/${encodeURIComponent(notice.id)}`}
                      className="group block bg-white rounded-xl border border-slate-200 hover:border-slate-300 transition p-5 space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h3 className="font-extrabold text-slate-900 text-sm sm:text-base leading-snug group-hover:underline break-words">
                          {notice.title}
                        </h3>
                        {notice.published_at && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 shrink-0 tabular-nums">
                            <Calendar className="w-3 h-3" />
                            {formatNoticeDate(notice.published_at)}
                          </span>
                        )}
                      </div>
                      {excerpt && (
                        <p className="text-xs sm:text-sm text-slate-600 leading-relaxed break-words">
                          {excerpt}
                        </p>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-bold pt-1 ${theme.accentTextClass}`}
                      >
                        <span>বিস্তারিত পড়ুন</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                    </Link>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* 7. পরীক্ষার ফলাফল (FOLLOWUP108 Part B3 — right after নোটিশ বোর্ড) */}
        {showResultsSection && (
          <section
            id="results"
            data-classic-section="results"
            className="space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Award className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                  পরীক্ষার ফলাফল
                </h2>
              </div>
              <Link
                href={`${baseHref}/results`}
                className={`inline-flex items-center gap-1 text-xs sm:text-sm font-bold hover:underline ${theme.accentTextClass}`}
              >
                <span>ফলাফল দেখুন</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {publishedExams.slice(0, 6).map((exam) => (
                <div
                  key={exam.id}
                  className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1">
                    <h3 className="font-extrabold text-slate-900 text-sm sm:text-base break-words">
                      {exam.name}
                    </h3>
                    {exam.published_at && (
                      <p className="text-xs text-slate-500 tabular-nums">
                        প্রকাশিত: {formatNoticeDate(exam.published_at)}
                      </p>
                    )}
                  </div>
                  <Link
                    href={`${baseHref}/results?exam=${encodeURIComponent(exam.id)}`}
                    className={`inline-flex items-center gap-1.5 text-xs font-bold hover:underline ${theme.accentTextClass}`}
                  >
                    <span>ফলাফল দেখুন</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 8. পরিসংখ্যান (Stats + জামাতভিত্তিক শিক্ষার্থী পরিসংখ্যান) */}
        {showStatsSection && (
          <section
            id="stats"
            data-classic-section="stats"
            className="space-y-5"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
              <GraduationCap className={`w-5 h-5 ${theme.accentTextClass}`} />
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                {classCounts.length > 0
                  ? "জামাতভিত্তিক শিক্ষার্থী পরিসংখ্যান"
                  : "প্রতিষ্ঠান পরিসংখ্যান"}
              </h2>
            </div>

            {stats && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {stats.establishedYear && (
                  <div className="bg-white rounded-xl border border-slate-200 p-4 text-center">
                    <div className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums">
                      {toBanglaDigits(stats.establishedYear)}
                    </div>
                    <div className="text-xs font-semibold text-slate-500 mt-1">
                      প্রতিষ্ঠাকাল
                    </div>
                  </div>
                )}
                <div className="bg-white rounded-xl border border-slate-200 p-4 text-center">
                  <div className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums">
                    {toBanglaDigits(stats.departmentsCount)}
                  </div>
                  <div className="text-xs font-semibold text-slate-500 mt-1">
                    বিভাগ ও জামাত
                  </div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 p-4 text-center">
                  <div className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums">
                    {toBanglaDigits(stats.teachersCount)}
                  </div>
                  <div className="text-xs font-semibold text-slate-500 mt-1">
                    শিক্ষকবৃন্দ
                  </div>
                </div>
                {studentCountLabel && (
                  <div className="bg-white rounded-xl border border-slate-200 p-4 text-center">
                    <div className="text-xl sm:text-2xl font-black text-slate-900 tabular-nums">
                      {studentCountLabel}
                    </div>
                    <div className="text-xs font-semibold text-slate-500 mt-1">
                      মোট শিক্ষার্থী
                    </div>
                  </div>
                )}
              </div>
            )}

            {classCounts.length > 0 && (
              <div
                data-classic-class-counts="true"
                className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5"
              >
                {classCounts.map((item) => (
                  <div
                    key={item.className}
                    className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col justify-between gap-2"
                  >
                    <p className="text-xs sm:text-sm font-bold text-slate-700 break-words">
                      {item.className}
                    </p>
                    <p
                      className={`text-xl sm:text-2xl font-black tabular-nums ${theme.accentTextClass}`}
                    >
                      {toBanglaDigits(item.count)}{" "}
                      <span className="text-xs font-semibold text-slate-500">
                        জন
                      </span>
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 9. গুরুত্বপূর্ণ লিঙ্ক সমূহ (single list, omitted if empty) */}
        {importantLinks.length > 0 && (
          <section
            id="important-links"
            data-classic-section="important-links"
            className="space-y-4"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
              <Link2 className={`w-5 h-5 ${theme.accentTextClass}`} />
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                গুরুত্বপূর্ণ লিঙ্ক সমূহ
              </h2>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
              {importantLinks.map((item, idx) => {
                const external = isExternalHref(item.href);
                if (external) {
                  return (
                    <a
                      key={`${item.href}-${idx}`}
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50 transition text-sm font-bold text-slate-800"
                    >
                      <span className="break-words">{item.label}</span>
                      <ExternalLink
                        className={`w-4 h-4 shrink-0 ${theme.accentTextClass}`}
                      />
                    </a>
                  );
                }
                return (
                  <Link
                    key={`${item.href}-${idx}`}
                    href={item.href}
                    className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50 transition text-sm font-bold text-slate-800"
                  >
                    <span className="break-words">{item.label}</span>
                    <ArrowRight
                      className={`w-4 h-4 shrink-0 ${theme.accentTextClass}`}
                    />
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {/* Optional existing sections (toggle behavior preserved identically) */}
        {config.show_departments && departments.length > 0 && (
          <section id="departments" className="space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
              <BookOpen className={`w-5 h-5 ${theme.accentTextClass}`} />
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                বিভাগ ও জামাতসমূহ
              </h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {departments.map((dept) => (
                <div
                  key={dept.id}
                  className="bg-white rounded-xl border border-slate-200 p-5 space-y-1.5"
                >
                  <h3 className="font-extrabold text-slate-900 text-sm sm:text-base">
                    {dept.name}
                  </h3>
                  {dept.description && (
                    <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                      {dept.description}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {config.show_teachers && teachers.length > 0 && (
          <section id="teachers" className="space-y-4">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <Users className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                  শিক্ষকবৃন্দ
                </h2>
              </div>
              {teachersPreview.hasMore && (
                <Link
                  href={`${baseHref}/teachers`}
                  className={`inline-flex items-center gap-1 text-xs sm:text-sm font-bold hover:underline ${theme.accentTextClass}`}
                >
                  <span>সকল শিক্ষক</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {teachersPreview.items.map((teacher) => (
                <div
                  key={teacher.id}
                  className="bg-white rounded-xl border border-slate-200 p-4 flex items-center gap-3.5"
                >
                  <div
                    className={`w-10 h-10 rounded-lg flex items-center justify-center font-extrabold text-white shrink-0 ${theme.swatchClass}`}
                  >
                    {teacher.name.charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-extrabold text-slate-900 text-sm truncate">
                      {teacher.name}
                    </h3>
                    {teacher.designation && (
                      <p className="text-xs text-slate-500 truncate">
                        {teacher.designation}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {config.show_committee && committees.length > 0 && (
          <section id="committee" className="space-y-5">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
              <ShieldCheck className={`w-5 h-5 ${theme.accentTextClass}`} />
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                পরিচালনা কমিটি
              </h2>
            </div>
            <div className="space-y-5">
              {committees.map((committee) => (
                <div key={committee.id} className="space-y-3">
                  <h3 className="text-sm sm:text-base font-extrabold text-slate-800">
                    {committee.name}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {committee.members.map((member, mIdx) => (
                      <div
                        key={`${committee.id}-${member.name}-${mIdx}`}
                        className="bg-white rounded-xl border border-slate-200 p-4 flex items-center gap-3"
                      >
                        <SafePublicStudentAvatar
                          name={member.name}
                          imageUrl={member.photo_url}
                          swatchClass={theme.swatchClass}
                        />
                        <div className="min-w-0">
                          <h4 className="font-extrabold text-slate-900 text-sm truncate">
                            {member.name}
                          </h4>
                          {member.role && (
                            <p className="text-xs text-slate-500 truncate">
                              {member.role}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {config.show_student_list && students.length > 0 && (
          <section id="students" className="space-y-4">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <GraduationCap className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                  আমাদের শিক্ষার্থীরা
                </h2>
              </div>
              {studentsPreview.hasMore && (
                <Link
                  href={`${baseHref}/students`}
                  className={`inline-flex items-center gap-1 text-xs sm:text-sm font-bold hover:underline ${theme.accentTextClass}`}
                >
                  <span>সকল শিক্ষার্থী</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
              {studentsPreview.items.map((student, idx) => (
                <div
                  key={`${student.name}-${student.class_name || ""}-${idx}`}
                  className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col items-center text-center gap-2.5"
                >
                  <SafePublicStudentAvatar
                    name={student.name}
                    imageUrl={student.photo_url}
                    swatchClass={theme.swatchClass}
                  />
                  <div className="min-w-0 w-full">
                    <h3 className="font-extrabold text-slate-900 text-sm truncate">
                      {student.name}
                    </h3>
                    {student.class_name && (
                      <p className="text-xs text-slate-500 truncate mt-0.5">
                        {student.class_name}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {gallery.length > 0 && (
          <section id="gallery" className="space-y-4">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div className="flex items-center gap-2">
                <ImageIcon className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                  ফটো গ্যালারি
                </h2>
              </div>
              {galleryPreview.hasMore && (
                <Link
                  href={`${baseHref}/gallery`}
                  className={`inline-flex items-center gap-1 text-xs sm:text-sm font-bold hover:underline ${theme.accentTextClass}`}
                >
                  <span>সকল ছবি</span>
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {galleryPreview.items.map((item, idx) => (
                <SafePublicGalleryCard
                  key={`${item.image_url}-${idx}`}
                  imageUrl={item.image_url}
                  caption={item.caption}
                />
              ))}
            </div>
          </section>
        )}
      </main>

      {/* 10. যোগাযোগ ফুটার */}
      <footer
        id="contact"
        data-classic-section="contact"
        className="bg-slate-900 text-slate-200 border-t border-slate-800 mt-10"
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 grid grid-cols-1 md:grid-cols-3 gap-8">
          <div className="space-y-2.5">
            <h2 className="text-base sm:text-lg font-extrabold text-white">
              {madrasaName}
            </h2>
            {registrationNo && (
              <p className="text-xs text-slate-400 tabular-nums">
                রেজি. নং: {registrationNo}
              </p>
            )}
            {config.tagline && (
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                {config.tagline}
              </p>
            )}
          </div>

          <div className="space-y-2.5">
            <h3 className="text-sm font-extrabold text-white">যোগাযোগ</h3>
            {hasContactInfo ? (
              <ul className="space-y-2 text-xs sm:text-sm text-slate-300">
                {config.address && (
                  <li className="flex items-start gap-2">
                    <MapPin className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" />
                    <span>{config.address}</span>
                  </li>
                )}
                {config.contact_phone && (
                  <li className="flex items-center gap-2">
                    <Phone className="w-4 h-4 shrink-0 text-slate-400" />
                    <span className="tabular-nums">{config.contact_phone}</span>
                  </li>
                )}
                {config.contact_email && (
                  <li className="flex items-center gap-2">
                    <Mail className="w-4 h-4 shrink-0 text-slate-400" />
                    <span className="break-all">{config.contact_email}</span>
                  </li>
                )}
              </ul>
            ) : (
              <p className="text-xs text-slate-400">
                যোগাযোগের তথ্য শীঘ্রই হালনাগাদ করা হবে।
              </p>
            )}
          </div>

          <div className="space-y-2.5">
            <h3 className="text-sm font-extrabold text-white">দ্রুত সেবা</h3>
            <div className="flex flex-col gap-2 text-xs sm:text-sm">
              <Link
                href={admissionHref}
                className="text-slate-300 hover:text-white hover:underline"
              >
                অনলাইন ভর্তি আবেদন
              </Link>
              <Link
                href={donateHref}
                className="text-slate-300 hover:text-white hover:underline"
              >
                অনলাইন দান ও সদকা
              </Link>
              {config.show_notices && (
                <Link
                  href={`${baseHref}/notices`}
                  className="text-slate-300 hover:text-white hover:underline"
                >
                  সকল নোটিশ
                </Link>
              )}
              {config.show_results && (
                <Link
                  href={`${baseHref}/results`}
                  className="text-slate-300 hover:text-white hover:underline"
                >
                  পরীক্ষার ফলাফল
                </Link>
              )}
              <Link
                href={`${baseHref}/ifta`}
                className="text-slate-300 hover:text-white hover:underline"
              >
                দারুল ইফতা
              </Link>
            </div>
          </div>
        </div>
        <div className="border-t border-slate-800">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-400">
            <p className="font-semibold text-slate-300">{madrasaName}</p>
            <p>সর্বস্বত্ব সংরক্ষিত</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
