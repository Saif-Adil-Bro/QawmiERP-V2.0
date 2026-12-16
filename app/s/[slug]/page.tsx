import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  BookOpen,
  Bell,
  Users,
  Phone,
  Mail,
  MapPin,
  HeartHandshake,
  GraduationCap,
  Calendar,
  Image as ImageIcon,
  ArrowRight,
  Award,
  ShieldCheck,
} from "lucide-react";
import {
  PUBLIC_HOME_GALLERY_LIMIT,
  PUBLIC_HOME_NOTICES_LIMIT,
  PUBLIC_HOME_STUDENTS_LIMIT,
  PUBLIC_HOME_TEACHERS_LIMIT,
  makePublicExcerpt,
  slicePublicSectionPreview,
} from "@/lib/public-website";
import {
  computeStaggerDelayMs,
  parseNumericStatValue,
} from "@/lib/public-website-motion";
import { resolvePublicWebsiteBySlug } from "@/lib/public-website-server";
import { PublicSiteHeader } from "@/components/public-website/PublicSiteHeader";
import { PublicHeroCarousel } from "@/components/public-website/PublicHeroCarousel";
import { ClassicPublicHome } from "@/components/public-website/ClassicPublicHome";
import { PublicReveal } from "@/components/public-website/PublicReveal";
import { PublicCountUp } from "@/components/public-website/PublicCountUp";
import {
  SafePublicGalleryCard,
  SafePublicLogo,
  SafePublicStudentAvatar,
} from "@/components/public-website/SafePublicImage";

export const revalidate = 120;
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const site = await resolvePublicWebsiteBySlug(slug);
  if (!site) {
    return {
      title: "পেজটি পাওয়া যায়নি",
      description: "অনুরোধকৃত পেজটি পাওয়া যায়নি।",
      robots: { index: false, follow: false },
    };
  }

  const description =
    site.config.about_text?.slice(0, 160) ||
    site.config.tagline ||
    `${site.madrasaName} — অফিসিয়াল ওয়েবসাইট`;

  return {
    title: site.madrasaName,
    description,
  };
}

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

export default async function PublicMadrasaWebsitePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const site = await resolvePublicWebsiteBySlug(slug);
  if (!site) {
    notFound();
  }

  if (site.config.layout_theme === "classic") {
    return <ClassicPublicHome slug={slug} site={site} />;
  }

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
    studentCount,
    studentCountLabel,
    students,
    publishedExams,
  } = site;
  const baseHref = `/s/${encodeURIComponent(slug)}`;
  const admissionHref = `/admission?madrasa=${encodeURIComponent(madrasaId)}`;
  const donateHref = `/donate?madrasa=${encodeURIComponent(madrasaId)}`;

  const noticesPreview = slicePublicSectionPreview(notices, PUBLIC_HOME_NOTICES_LIMIT);
  const teachersPreview = slicePublicSectionPreview(teachers, PUBLIC_HOME_TEACHERS_LIMIT);
  const studentsPreview = slicePublicSectionPreview(students, PUBLIC_HOME_STUDENTS_LIMIT);
  const galleryPreview = slicePublicSectionPreview(gallery, PUBLIC_HOME_GALLERY_LIMIT);
  const establishedYearNumeric = parseNumericStatValue(stats?.establishedYear);
  const heroSlides = Array.isArray(config.hero_slides) ? config.hero_slides : [];

  return (
    <div
      data-public-site="true"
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
        isHome
        activeKey="home"
      />

      {/* Hero Section (Carousel when slides configured, otherwise exact static hero) */}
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
        />
      ) : (
        <section
          id="home"
          className={`relative overflow-hidden bg-gradient-to-br ${theme.heroBgClass} text-white`}
        >
          {config.banner_url && (
            <img
              src={config.banner_url}
              alt=""
              className="absolute inset-0 w-full h-full object-cover opacity-25"
            />
          )}
          <PublicReveal
            variant="hero"
            className="relative max-w-6xl mx-auto px-4 sm:px-6 py-16 sm:py-24 text-center space-y-5"
          >
            <SafePublicLogo
              imageUrl={config.logo_url}
              madrasaName={madrasaName}
              hideOnError
              className="w-20 h-20 rounded-2xl object-cover border-2 border-white/30 shadow-lg mx-auto bg-white"
            />
            <h1 className="text-3xl sm:text-5xl font-black tracking-tight leading-tight">
              {madrasaName}
            </h1>
            {config.tagline && (
              <p className="text-base sm:text-lg text-white/90 max-w-2xl mx-auto font-medium">
                {config.tagline}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Link
                href={admissionHref}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white text-slate-900 hover:bg-slate-100 font-extrabold text-sm shadow-md transition"
              >
                <GraduationCap className="w-4 h-4" />
                <span>অনলাইন ভর্তি</span>
              </Link>
              <Link
                href={donateHref}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-white/15 hover:bg-white/25 text-white border border-white/30 font-extrabold text-sm backdrop-blur transition"
              >
                <HeartHandshake className="w-4 h-4" />
                <span>দান করুন</span>
              </Link>
            </div>
          </PublicReveal>
        </section>
      )}

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-12 space-y-14">
        {/* Optional Stats Strip (stats and/or opt-in student count, animated count-up) */}
        {(stats || studentCountLabel) && (
          <PublicReveal>
            <section
              aria-label="প্রতিষ্ঠানের পরিসংখ্যান"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
            >
              {stats?.establishedYear && (
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs text-center">
                  <div className="text-xs font-bold text-slate-500">প্রতিষ্ঠার বছর</div>
                  <div className={`text-2xl sm:text-3xl font-black mt-1 ${theme.accentTextClass}`}>
                    {establishedYearNumeric !== null ? (
                      <PublicCountUp value={establishedYearNumeric} />
                    ) : (
                      stats.establishedYear
                    )}
                  </div>
                </div>
              )}
              {stats && (
                <>
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs text-center">
                    <div className="text-xs font-bold text-slate-500">মোট জামাত / বিভাগ</div>
                    <div className={`text-2xl sm:text-3xl font-black mt-1 ${theme.accentTextClass}`}>
                      <PublicCountUp value={stats.departmentsCount} /> টি
                    </div>
                  </div>
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs text-center">
                    <div className="text-xs font-bold text-slate-500">মোট শিক্ষক</div>
                    <div className={`text-2xl sm:text-3xl font-black mt-1 ${theme.accentTextClass}`}>
                      <PublicCountUp value={stats.teachersCount} /> জন
                    </div>
                  </div>
                </>
              )}
              {studentCountLabel && studentCount !== null && (
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs text-center">
                  <div className="text-xs font-bold text-slate-500">শিক্ষার্থী</div>
                  <div className={`text-2xl sm:text-3xl font-black mt-1 ${theme.accentTextClass}`}>
                    <PublicCountUp value={studentCount} suffix="+" />
                  </div>
                </div>
              )}
            </section>
          </PublicReveal>
        )}

        {/* পরিচিতি (About) */}
        <PublicReveal>
          <section id="about" className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-xs space-y-3">
            <h2 className={`text-xl sm:text-2xl font-extrabold ${theme.accentTextClass}`}>
              পরিচিতি
            </h2>
            <p className="text-sm sm:text-base text-slate-700 leading-relaxed whitespace-pre-line">
              {config.about_text ||
                `${madrasaName} একটি দ্বীনি শিক্ষাপ্রতিষ্ঠান। বিস্তারিত তথ্যের জন্য যোগাযোগ বিভাগে দেওয়া নম্বরে যোগাযোগ করুন।`}
            </p>
          </section>
        </PublicReveal>

        {/* বিভাগসমূহ (Departments / Jamaats — names + optional description only, NO student counts) */}
        {config.show_departments && (
          <PublicReveal>
            <section id="departments" className="space-y-4">
              <div className="flex items-center gap-2">
                <BookOpen className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  বিভাগসমূহ / জামাত
                </h2>
              </div>
              {departments.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">
                  বিভাগ ও জামাতের তালিকা শীঘ্রই হালনাগাদ করা হবে।
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {departments.map((dept, idx) => (
                    <PublicReveal
                      key={dept.id}
                      delayMs={computeStaggerDelayMs(idx)}
                      className="h-full"
                    >
                      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs hover:-translate-y-0.5 hover:shadow-md transition duration-200 space-y-1.5 h-full">
                        <h3 className="font-extrabold text-slate-900 text-base">{dept.name}</h3>
                        {dept.description && (
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {dept.description}
                          </p>
                        )}
                      </div>
                    </PublicReveal>
                  ))}
                </div>
              )}
            </section>
          </PublicReveal>
        )}

        {/* নোটিশ (Only when toggle is ON — title + date + body only) */}
        {config.show_notices && (
          <PublicReveal>
            <section id="notices" className="space-y-4">
              <div className="flex items-center gap-2">
                <Bell className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  নোটিশ বোর্ড
                </h2>
              </div>
              {notices.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">
                  বর্তমানে কোনো প্রকাশিত নোটিশ নেই।
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {noticesPreview.items.map((notice, idx) => {
                      const excerpt = makePublicExcerpt(notice.content, 140);
                      return (
                        <PublicReveal
                          key={notice.id}
                          delayMs={computeStaggerDelayMs(idx)}
                          className="h-full"
                        >
                          <Link
                            href={`${baseHref}/notice/${encodeURIComponent(notice.id)}`}
                            className="group block h-full bg-white rounded-2xl border border-slate-200 hover:border-slate-300 hover:-translate-y-0.5 hover:shadow-md transition duration-200 p-5 shadow-xs space-y-2.5 focus:outline-none focus:ring-2 focus:ring-slate-400"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <h3 className="font-extrabold text-slate-900 text-base leading-snug group-hover:underline break-words">
                                {notice.title}
                              </h3>
                              {notice.published_at && (
                                <span
                                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${theme.accentBadgeClass}`}
                                >
                                  <Calendar className="w-3 h-3" />
                                  {formatNoticeDate(notice.published_at)}
                                </span>
                              )}
                            </div>
                            {excerpt && (
                              <p className="text-sm text-slate-600 leading-relaxed break-words">
                                {excerpt}
                              </p>
                            )}
                            <div
                              className={`inline-flex items-center gap-1 text-xs font-bold pt-1 ${theme.accentTextClass}`}
                            >
                              <span>বিস্তারিত পড়ুন</span>
                              <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                            </div>
                          </Link>
                        </PublicReveal>
                      );
                    })}
                  </div>
                  {noticesPreview.hasMore && (
                    <div className="pt-2 flex justify-center">
                      <Link
                        href={`${baseHref}/notices`}
                        className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold shadow-xs transition ${theme.accentTextClass}`}
                      >
                        <span>সব নোটিশ দেখুন</span>
                        <ArrowRight className="w-4 h-4" />
                      </Link>
                    </div>
                  )}
                </>
              )}
            </section>
          </PublicReveal>
        )}

        {/* পরীক্ষার ফলাফল (FOLLOWUP108 Part B3: Only when show_results is ON and >= 1 published exam exists) */}
        {config.show_results && publishedExams.length > 0 && (
          <PublicReveal>
            <section id="results" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Award className={`w-5 h-5 ${theme.accentTextClass}`} />
                  <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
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
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {publishedExams.slice(0, 4).map((exam, idx) => (
                  <PublicReveal
                    key={exam.id}
                    delayMs={computeStaggerDelayMs(idx)}
                    className="h-full"
                  >
                    <Link
                      href={`${baseHref}/results?exam=${encodeURIComponent(exam.id)}`}
                      className="group block h-full bg-white rounded-2xl border border-slate-200 hover:border-slate-300 hover:-translate-y-0.5 hover:shadow-md transition duration-200 p-5 shadow-xs space-y-2.5 focus:outline-none focus:ring-2 focus:ring-slate-400"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h3 className="font-extrabold text-slate-900 text-base leading-snug group-hover:underline break-words">
                          {exam.name}
                        </h3>
                        {exam.published_at && (
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${theme.accentBadgeClass}`}
                          >
                            <Calendar className="w-3 h-3" />
                            {formatNoticeDate(exam.published_at)}
                          </span>
                        )}
                      </div>
                      <div
                        className={`inline-flex items-center gap-1 text-xs font-bold pt-1 ${theme.accentTextClass}`}
                      >
                        <span>ফলাফল দেখুন</span>
                        <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                      </div>
                    </Link>
                  </PublicReveal>
                ))}
              </div>
            </section>
          </PublicReveal>
        )}

        {/* শিক্ষকবৃন্দ (Only when toggle is ON — name + designation only, NO phones or personal data) */}
        {config.show_teachers && (
          <PublicReveal>
            <section id="teachers" className="space-y-4">
              <div className="flex items-center gap-2">
                <Users className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  শিক্ষকবৃন্দ
                </h2>
              </div>
              {teachers.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">
                  শিক্ষকবৃন্দের তালিকা শীঘ্রই হালনাগাদ করা হবে।
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {teachersPreview.items.map((teacher, idx) => (
                      <PublicReveal
                        key={teacher.id}
                        delayMs={computeStaggerDelayMs(idx)}
                      >
                        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs hover:-translate-y-0.5 hover:shadow-md transition duration-200 flex items-center gap-3.5">
                          <div
                            className={`w-11 h-11 rounded-xl flex items-center justify-center font-extrabold text-white shrink-0 ${theme.swatchClass}`}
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
                      </PublicReveal>
                    ))}
                  </div>
                  {teachersPreview.hasMore && (
                    <div className="pt-2 flex justify-center">
                      <Link
                        href={`${baseHref}/teachers`}
                        className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold shadow-xs transition ${theme.accentTextClass}`}
                      >
                        <span>সব শিক্ষক দেখুন</span>
                        <ArrowRight className="w-4 h-4" />
                      </Link>
                    </div>
                  )}
                </>
              )}
            </section>
          </PublicReveal>
        )}

        {/* কমিটি (Opt-in ONLY — committee name + member photo/initials, name, role; NEVER phone/staff_id/meetings) */}
        {config.show_committee && committees.length > 0 && (
          <PublicReveal>
            <section id="committee" className="space-y-6">
              <div className="flex items-center gap-2">
                <ShieldCheck className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  কমিটি
                </h2>
              </div>
              <div className="space-y-6">
                {committees.map((committee) => (
                  <div key={committee.id} className="space-y-3">
                    <h3 className={`text-base sm:text-lg font-extrabold ${theme.accentTextClass}`}>
                      {committee.name}
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {committee.members.map((member, mIdx) => (
                        <PublicReveal
                          key={`${committee.id}-${member.name}-${mIdx}`}
                          delayMs={computeStaggerDelayMs(mIdx)}
                        >
                          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs hover:-translate-y-0.5 hover:shadow-md transition duration-200 flex items-center gap-3.5">
                            <SafePublicStudentAvatar
                              imageUrl={member.photo_url}
                              name={member.name}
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
                        </PublicReveal>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </PublicReveal>
        )}

        {/* আমাদের শিক্ষার্থীরা (Opt-in ONLY — name + photo + class only, NO roll/phone/guardian/id) */}
        {config.show_student_list && (
          <PublicReveal>
            <section id="students" className="space-y-4">
              <div className="flex items-center gap-2">
                <GraduationCap className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  আমাদের শিক্ষার্থীরা
                </h2>
              </div>
              {students.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-6 text-sm text-slate-500">
                  শিক্ষার্থীদের তালিকা শীঘ্রই হালনাগাদ করা হবে।
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {studentsPreview.items.map((student, idx) => (
                      <PublicReveal
                        key={`${student.name}-${student.class_name || ""}-${idx}`}
                        delayMs={computeStaggerDelayMs(idx)}
                      >
                        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs hover:-translate-y-0.5 hover:shadow-md transition duration-200 flex items-center gap-3.5">
                          <SafePublicStudentAvatar
                            imageUrl={student.photo_url}
                            name={student.name}
                            swatchClass={theme.swatchClass}
                          />
                          <div className="min-w-0">
                            <h3 className="font-extrabold text-slate-900 text-sm truncate">
                              {student.name}
                            </h3>
                            {student.class_name && (
                              <p className="text-xs text-slate-500 truncate">
                                {student.class_name}
                              </p>
                            )}
                          </div>
                        </div>
                      </PublicReveal>
                    ))}
                  </div>
                  {studentsPreview.hasMore && (
                    <div className="pt-2 flex justify-center">
                      <Link
                        href={`${baseHref}/students`}
                        className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold shadow-xs transition ${theme.accentTextClass}`}
                      >
                        <span>সব শিক্ষার্থী দেখুন</span>
                        <ArrowRight className="w-4 h-4" />
                      </Link>
                    </div>
                  )}
                </>
              )}
            </section>
          </PublicReveal>
        )}

        {/* গ্যালারি (Only when at least one https image exists; broken images hide gracefully) */}
        {gallery.length > 0 && (
          <PublicReveal>
            <section id="gallery" className="space-y-4">
              <div className="flex items-center gap-2">
                <ImageIcon className={`w-5 h-5 ${theme.accentTextClass}`} />
                <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">
                  গ্যালারি
                </h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {galleryPreview.items.map((item, idx) => (
                  <PublicReveal
                    key={`${item.image_url}-${idx}`}
                    delayMs={computeStaggerDelayMs(idx)}
                  >
                    <SafePublicGalleryCard
                      imageUrl={item.image_url}
                      caption={item.caption}
                    />
                  </PublicReveal>
                ))}
              </div>
              {galleryPreview.hasMore && (
                <div className="pt-2 flex justify-center">
                  <Link
                    href={`${baseHref}/gallery`}
                    className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-bold shadow-xs transition ${theme.accentTextClass}`}
                  >
                    <span>সব ছবি দেখুন</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </div>
              )}
            </section>
          </PublicReveal>
        )}

        {/* যোগাযোগ (Public Contact Only) */}
        <PublicReveal>
          <section
            id="contact"
            className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-xs space-y-5"
          >
            <h2 className={`text-xl sm:text-2xl font-extrabold ${theme.accentTextClass}`}>
              যোগাযোগ
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
              {config.address && (
                <div className="flex items-start gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/70">
                  <MapPin className={`w-5 h-5 shrink-0 mt-0.5 ${theme.accentTextClass}`} />
                  <div>
                    <div className="text-xs font-bold text-slate-500">ঠিকানা</div>
                    <div className="font-semibold text-slate-900 mt-0.5">{config.address}</div>
                  </div>
                </div>
              )}
              {config.contact_phone && (
                <div className="flex items-start gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/70">
                  <Phone className={`w-5 h-5 shrink-0 mt-0.5 ${theme.accentTextClass}`} />
                  <div>
                    <div className="text-xs font-bold text-slate-500">ফোন</div>
                    <a
                      href={`tel:${config.contact_phone}`}
                      className="font-semibold text-slate-900 hover:underline mt-0.5 block"
                    >
                      {config.contact_phone}
                    </a>
                  </div>
                </div>
              )}
              {config.contact_email && (
                <div className="flex items-start gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/70">
                  <Mail className={`w-5 h-5 shrink-0 mt-0.5 ${theme.accentTextClass}`} />
                  <div>
                    <div className="text-xs font-bold text-slate-500">ইমেইল</div>
                    <a
                      href={`mailto:${config.contact_email}`}
                      className="font-semibold text-slate-900 hover:underline mt-0.5 block break-all"
                    >
                      {config.contact_email}
                    </a>
                  </div>
                </div>
              )}
            </div>
          </section>
        </PublicReveal>
      </main>

      {/* Footer */}
      <footer className="bg-slate-900 text-slate-300 py-8 mt-8">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs">
          <div className="font-bold text-white">{madrasaName}</div>
          <div className="flex flex-wrap items-center gap-4">
            <Link href={admissionHref} className="hover:text-white transition">
              অনলাইন ভর্তি
            </Link>
            <Link href={donateHref} className="hover:text-white transition">
              দান করুন
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
