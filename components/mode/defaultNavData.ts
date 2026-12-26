import { HEALTH_ROLES } from "@/lib/student-health/model";

export interface SerializedNavItem {
  id: string;
  name: string;
  subtitle?: string;
  href: string;
  iconName: string;
  exact?: boolean;
  permission?: string;
  roles?: string[];
  badge?: string;
  badgeColor?: string;
  keywords?: string[];
  hidden?: boolean;
}

export interface SerializedNavGroup {
  id: string;
  title: string;
  iconName: string;
  hidden?: boolean;
  items: SerializedNavItem[];
}

export interface SerializedNavItemBlock extends SerializedNavItem {
  kind: "item";
}

export interface SerializedNavGroupBlock extends SerializedNavGroup {
  kind: "group";
}

export type SerializedNavBlock = SerializedNavItemBlock | SerializedNavGroupBlock;

/**
 * Single ordered sidebar block model (31 blocks: 15 standalone items + 16 groups with 63 items = 78 entries).
 * Kept strictly in sync with app/dashboard/DashboardNav.tsx.
 */
export const INITIAL_NAV_BLOCKS: SerializedNavBlock[] = [
  // 1. [standalone] ড্যাশবোর্ড (Dashboard)
  {
    kind: "item",
    id: "dashboard",
    name: "ড্যাশবোর্ড (Dashboard)",
    href: "/dashboard",
    iconName: "LayoutDashboard",
    exact: true,
    permission: "dashboard.view",
    keywords: ["dashboard", "home", "ড্যাশবোর্ড", "হোম"],
  },
  // 2. [group] শিক্ষার্থী ব্যবস্থাপনা (6)
  {
    kind: "group",
    id: "students",
    title: "শিক্ষার্থী ব্যবস্থাপনা",
    iconName: "Users",
    items: [
      {
        id: "student_list",
        name: "শিক্ষার্থী তালিকা ও প্রোফাইল",
        href: "/dashboard/students",
        iconName: "Users",
        permission: "student.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "education_secretary"],
        keywords: ["student", "shikkharthi", "talika", "profile", "ছাত্র", "তালিকা"],
      },
      {
        id: "student_new",
        name: "নতুন শিক্ষার্থী যোগ (Add Student)",
        href: "/dashboard/students/new",
        iconName: "UserPlus",
        permission: "student.edit",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "education_secretary"],
        badge: "অ্যাডমিন এন্ট্রি",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["add student", "new student", "notun shatro", "ছাত্র যোগ", "নতুন ছাত্র", "ভর্তি"],
      },
      {
        id: "student_bulk",
        name: "বাল্ক শিক্ষার্থী যোগ (Excel/JSON)",
        href: "/dashboard/students/new?tab=bulk",
        iconName: "FileSpreadsheet",
        permission: "student.edit",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "education_secretary"],
        badge: "অটো-রোল",
        badgeColor: "bg-teal-500/20 text-teal-300 border-teal-500/30",
        keywords: ["bulk student", "excel import", "json", "বাল্ক ভর্তি", "এক্সেল", "আমদানি", "অটো রোল"],
      },
      {
        id: "admissions",
        name: "অনলাইন ভর্তি আবেদন ও যাচাই",
        href: "/dashboard/admissions",
        iconName: "GraduationCap",
        permission: "student.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "education_secretary"],
        badge: "অনলাইন পোর্টাল",
        badgeColor: "bg-blue-500/20 text-blue-300 border-blue-500/30",
        keywords: ["admission", "vorti", "abedon", "ভর্তি", "আবেদন", "অনলাইন ভর্তি"],
      },
      {
        id: "promotion",
        name: "শিক্ষার্থী প্রমোশন ও জামাত পরিবর্তন",
        href: "/dashboard/students/promotion",
        iconName: "ArrowUpRight",
        permission: "student.edit",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
        keywords: ["promotion", "upgrade", "প্রমোশন", "জামাত পরিবর্তন"],
      },
      {
        id: "id_cards",
        name: "আইডি কার্ড জেনারেটর",
        href: "/dashboard/academic/id-cards",
        iconName: "IdCard",
        permission: "id.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "office_staff", "admin"],
        keywords: ["id card", "card", "পরিচয়পত্র", "আইডি কার্ড"],
      },
    ],
  },
  // 3. [standalone] অসুস্থ শিক্ষার্থী ও স্বাস্থ্যসেবা
  {
    kind: "item",
    id: "student_health",
    iconName: "Stethoscope",
    name: "অসুস্থ শিক্ষার্থী ও স্বাস্থ্যসেবা",
    href: "/dashboard/students/health",
    roles: HEALTH_ROLES,
    badge: "স্বাস্থ্য",
    badgeColor: "bg-teal-500/20 text-teal-300 border-teal-500/30",
    keywords: ["health", "sick", "medical", "অসুস্থ", "স্বাস্থ্য", "চিকিৎসা"],
  },
  // 4. [standalone] ফারিগীন ও অ্যালামনাই
  {
    kind: "item",
    id: "alumni",
    name: "ফারিগীন ও অ্যালামনাই",
    href: "/dashboard/alumni",
    iconName: "UserCheck",
    permission: "student.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "education_secretary"],
    keywords: ["alumni", "farigin", "সমাবর্তন", "ফারিগীন", "প্রাক্তন"],
  },
  // 5. [group] শিক্ষক ও স্টাফ (HR) (2)
  {
    kind: "group",
    id: "staff",
    title: "শিক্ষক ও স্টাফ (HR)",
    iconName: "Users",
    items: [
      {
        id: "staff_list",
        name: "শিক্ষক ও স্টাফ তালিকা",
        href: "/dashboard/staff",
        iconName: "Users",
        permission: "staff.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "hr_manager", "education_secretary"],
        keywords: ["staff", "teacher", "hr", "উস্তাদ", "শিক্ষক", "স্টাফ"],
      },
      {
        id: "staff_new",
        name: "নতুন শিক্ষক ও স্টাফ যোগ",
        href: "/dashboard/staff?action=new",
        iconName: "UserCheck",
        permission: "staff.edit",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "hr_manager"],
        keywords: ["teacher add", "new staff", "নতুন শিক্ষক", "নিয়োগ"],
      },
    ],
  },
  // 5. [group] একাডেমিক ও পাঠদান (8)
  {
    kind: "group",
    id: "academic",
    title: "একাডেমিক ও পাঠদান",
    iconName: "BookOpen",
    items: [
      {
        id: "sessions",
        name: "শিক্ষাবর্ষ ও সেশন (Sessions)",
        href: "/dashboard/academic/sessions",
        iconName: "CalendarDays",
        permission: "academic.manage",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
        keywords: ["session", "academic year", "শিক্ষাবর্ষ", "সেশন"],
      },
      {
        id: "classes",
        name: "জামাত ও শাখা (Classes)",
        href: "/dashboard/classes",
        iconName: "BookOpen",
        permission: "academic.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "office_staff"],
        keywords: ["class", "jamat", "shakha", "ক্লাস", "জামাত", "শাখা"],
      },
      {
        id: "subjects",
        name: "কিতাব ও বিষয়সমূহ (Subjects)",
        href: "/dashboard/subjects",
        iconName: "BookOpen",
        permission: "academic.manage",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
        keywords: ["subject", "subjects", "kitab", "bishoy", "কিতাব", "বিষয়", "বিষয়", "বিষয়সমূহ", "বিষয়সমূহ"],
      },
      {
        id: "routine",
        name: "ক্লাস ও বিষয় রুটিন (Routine)",
        href: "/dashboard/academic/routine",
        iconName: "CalendarDays",
        permission: "routine.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "admin", "education_secretary"],
        keywords: ["routine", "schedule", "ক্লাস রুটিন", "সময়সূচি", "সময়সূচি", "বিষয়", "বিষয়"],
      },
      {
        id: "assignments",
        name: "দৈনিক পড়া ও অ্যাসাইনমেন্ট (Assignments)",
        subtitle: "কী পড়তে হবে — পরিকল্পনা ও কাজ দেওয়ার জায়গা।",
        href: "/dashboard/assignments",
        iconName: "FileText",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "education_secretary"],
        badge: "অ্যাসাইনমেন্ট",
        badgeColor: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
        keywords: ["assignment", "assignments", "homework", "হোমওয়ার্ক", "অ্যাসাইনমেন্ট", "পড়া", "দৈনিক পড়া", "work", "task"],
      },
      {
        id: "kitab",
        name: "কিতাব ও দারস ট্র্যাকিং",
        subtitle: "কে কতটুকু পড়ল — দৈনিক পাঠের খাতা। এখানে entry দিলে সিলেবাসের অগ্রগতিও আপডেট হয়।",
        href: "/dashboard/kitab",
        iconName: "Library",
        permission: "library.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "librarian"],
        keywords: ["dars", "kitab tracking", "দরস", "দারস"],
      },
      {
        id: "syllabus",
        name: "সিলেবাস ও অগ্রগতি গোয়েন্দা ট্র্যাকার",
        href: "/dashboard/academic/syllabus",
        iconName: "Sparkles",
        permission: "academic.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher"],
        badge: "ইন্টেলিজেন্স",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["syllabus", "progress", "revision", "forecast", "সিলেবাস", "অগ্রগতি", "রিভিশন", "কর্মদিবস", "পড়া"],
      },
      {
        id: "noorani_tracker",
        name: "নূরানী ও তাজবীদ ট্র্যাকার",
        href: "/dashboard/noorani",
        iconName: "BookOpen",
        permission: "hifz.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "teacher", "hifz_teacher", "hifz_supervisor"],
        badge: "নূরানী",
        badgeColor: "bg-teal-500/20 text-teal-300 border-teal-500/30",
        keywords: ["noorani", "tajweed", "takhti", "makhraj", "নূরানী", "তাজবীদ", "তখতি", "মাখরাজ"],
      },
    ],
  },
  // 6. [standalone] দারুল ইফতা (ফতোয়া)
  {
    kind: "item",
    id: "darul_ifta",
    name: "দারুল ইফতা (ফতোয়া)",
    href: "/dashboard/ifta",
    iconName: "BookOpen",
    permission: "academic.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher", "office_staff"],
    badge: "ফতোয়া",
    badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    keywords: ["ifta", "darul ifta", "fatwa", "mufti", "মাসআলা", "ফতোয়া", "দারুল ইফতা", "মুফতি", "দলিল"],
  },
  // 7. [standalone] লাইভ ক্লাস (Live Links)
  {
    kind: "item",
    id: "routine_live",
    name: "লাইভ ক্লাস (Live Links)",
    href: "/dashboard/academic/routine/live",
    iconName: "CalendarDays",
    permission: "routine.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "admin", "education_secretary"],
    badge: "লাইভ",
    badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    keywords: ["live", "online class", "zoom", "meet", "youtube", "লাইভ ক্লাস", "অনলাইন ক্লাস"],
  },
  // 8. [group] হিফজুল কুরআন বিভাগ (1)
  {
    kind: "group",
    id: "hifz",
    title: "হিফজুল কুরআন বিভাগ",
    iconName: "BookOpen",
    items: [
      {
        id: "hifz_dashboard",
        name: "হিফজ ড্যাশবোর্ড ও ট্র্যাকিং",
        href: "/dashboard/hifz",
        iconName: "BookOpen",
        permission: "hifz.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "hifz_supervisor", "hifz_teacher", "teacher", "admin"],
        badge: "হিফজ",
        badgeColor: "bg-amber-500/20 text-amber-300 border-amber-500/30",
        keywords: ["hifz", "quran", "হিফজ", "কুরআন", "পারা", "হাফেজ", "সবক", "আমুক্তা", "নাযেরা"],
      },
    ],
  },
  // 9. [group] হাজিরা ও ছুটি (4)
  {
    kind: "group",
    id: "attendance",
    title: "হাজিরা ও ছুটি",
    iconName: "CheckSquare",
    items: [
      {
        id: "attendance_daily",
        name: "দৈনিক হাজিরা গ্রহণ",
        href: "/dashboard/attendance",
        iconName: "CheckSquare",
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "attendance_manager", "admin"],
        keywords: ["attendance", "hazira", "হাজিরা", "উপস্থিতি"],
      },
      {
        id: "attendance_reports",
        name: "হাজিরা রিপোর্ট ও শিট",
        href: "/dashboard/attendance/reports",
        iconName: "FileText",
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher", "attendance_manager"],
        keywords: ["attendance report", "sheet", "হাজিরা রিপোর্ট"],
      },
      {
        id: "attendance_leaves",
        name: "ছুটি অনুমোদন ও দরখাস্ত (Leaves)",
        href: "/dashboard/attendance/leaves",
        iconName: "CalendarDays",
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher", "office_staff"],
        keywords: ["leave", "chuti", "ছুটি", "দরখাস্ত"],
      },
      {
        id: "attendance_holidays",
        name: "বার্ষিক ছুটি ও ক্যালেন্ডার (Holidays)",
        href: "/dashboard/attendance/holidays",
        iconName: "CalendarDays",
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher", "office_staff"],
        keywords: ["holiday", "calendar", "অবকাশ", "ছুটির তালিকা"],
      },
    ],
  },
  // 10. [standalone] গেট পাস ও ভিজিটর
  {
    kind: "item",
    id: "attendance_gate",
    name: "গেট পাস ও ভিজিটর",
    href: "/dashboard/attendance/gate",
    iconName: "ShieldCheck",
    permission: "attendance.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "attendance_manager"],
    badge: "গেট রেজিস্টার",
    badgeColor: "bg-teal-500/20 text-teal-300 border-teal-500/30",
    keywords: ["gate pass", "visitor", "guest", "গেট পাস", "ভিজিটর", "অতিথি", "রেজিস্টার", "প্রবেশ", "প্রস্থান"],
  },
  // 11. [standalone] বাড়ির কর্মসূচি ও আমল ট্র্যাকার
  {
    kind: "item",
    id: "amal_tracker",
    name: "বাড়ির কর্মসূচি ও আমল ট্র্যাকার",
    href: "/dashboard/academic/amal-tracker",
    iconName: "ShieldCheck",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "education_secretary"],
    badge: "আমলনামা A4",
    badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    keywords: ["amal", "amal tracker", "home routine", "ছুটির আমল", "আমলনামা", "আমল ট্র্যাকার", "নামাজ ট্র্যাকার", "কর্মসূচি", "রোজা"],
  },
  // 12. [group] পরীক্ষা ও মূল্যায়ন (3)
  {
    kind: "group",
    id: "exams",
    title: "পরীক্ষা ও মূল্যায়ন",
    iconName: "Award",
    items: [
      {
        id: "exams_list",
        name: "পরীক্ষা ও ফলাফল তালিকা",
        href: "/dashboard/exams",
        iconName: "Award",
        permission: "exam.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "exam_manager", "admin", "education_secretary"],
        keywords: ["exam", "porikkha", "result", "ফলাফল", "পরীক্ষা"],
      },
      {
        id: "board_exam_befaq",
        name: "বোর্ড পরীক্ষা (বেফাক)",
        href: "/dashboard/exams/board",
        iconName: "Award",
        permission: "exam.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "exam_manager", "admin", "education_secretary", "office_staff"],
        badge: "বেফাক",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["befaq", "wifaq", "board", "board exam", "ilhaq", "marhala", "markaz", "বেফাক", "বোর্ড পরীক্ষা", "ইলহাক", "মারহালা", "মারকায"],
      },
      {
        id: "question_bank",
        name: "প্রশ্নব্যাংক ও প্রশ্নপত্র জেনারেটর",
        href: "/dashboard/exams/question-bank",
        iconName: "FileText",
        permission: "exam.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "exam_manager", "admin"],
        badge: "স্পেশালাইজড",
        badgeColor: "bg-purple-500/20 text-purple-300 border-purple-500/30",
        keywords: ["question", "question bank", "builder", "proshno", "প্রশ্নব্যাংক", "প্রশ্নপত্র", "ইবারত", "তাহকীক"],
      },
    ],
  },
  // 14. [standalone] সনদ ও মার্কশিট প্রিন্ট
  {
    kind: "item",
    id: "certificates",
    name: "সনদ ও মার্কশিট প্রিন্ট",
    href: "/dashboard/academic/certificates",
    iconName: "Award",
    permission: "certificate.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "exam_manager", "admin", "office_staff"],
    keywords: ["certificate", "marksheet", "সনদ", "নম্বরপত্র", "মার্কশিট"],
  },
  // 15. [group] হিসাব ও তহবিল ব্যবস্থাপনা (9)
  {
    kind: "group",
    id: "finance",
    title: "হিসাব ও তহবিল ব্যবস্থাপনা",
    iconName: "Wallet",
    items: [
      {
        id: "finance_main",
        name: "অর্থ ও ফি কালেকশন (Finance)",
        href: "/dashboard/accounting",
        iconName: "Wallet",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["finance", "fee", "collection", "হিসাব", "ফি"],
      },
      {
        id: "finance_due",
        name: "বকেয়া ফি ও তাগাদা",
        href: "/dashboard/accounting/due",
        iconName: "Wallet",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["due", "bokeya", "বকেয়া", "তাগাদা"],
      },
      {
        id: "finance_expenses",
        name: "দৈনিক খরচ ও ভাউচার",
        href: "/dashboard/accounting/expenses",
        iconName: "Wallet",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["expense", "voucher", "খরচ", "ভাউচার"],
      },
      {
        id: "finance_loans",
        name: "ঋণ ব্যবস্থাপনা",
        href: "/dashboard/accounting/loans",
        iconName: "HeartHandshake",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["loan", "qarz", "advance", "ঋণ", "কর্জে হাসানা", "অগ্রিম"],
      },
      {
        id: "finance_reports",
        name: "আর্থিক রিপোর্ট ও লেজার",
        href: "/dashboard/accounting/reports",
        iconName: "Scale",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["report", "ledger", "আর্থিক রিপোর্ট", "খতিয়ান"],
      },
      {
        id: "zakat_funds",
        name: "ফান্ড ক্যাটাগরি ও ব্যবস্থাপনা",
        href: "/dashboard/zakat/funds",
        iconName: "Layers",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "accountant"],
        badge: "ফান্ড খাত",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["fund", "funds", "management", "ফান্ড", "তহবিল", "খাত ব্যবস্থাপনা", "জমা খরচ খাত"],
      },
      {
        id: "zakat_reports",
        name: "তহবিল অডিট ও ব্যালেন্স রিপোর্ট",
        href: "/dashboard/zakat/reports",
        iconName: "FileText",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "accountant"],
        badge: "অডিট রিপোর্ট",
        badgeColor: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
        keywords: ["fund report", "audit", "balance", "তহবিল অডিট", "ফান্ড রিপোর্ট", "ব্যালেন্স"],
      },
      {
        id: "finance_audit",
        name: "বার্ষিক শুরা অডিট",
        href: "/dashboard/accounting/audit",
        iconName: "Scale",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["audit", "shura", "অডিট", "শুরা"],
      },
      {
        id: "finance_anomalies",
        name: "আর্থিক ও বোর্ডিং অসঙ্গতি (Anomalies)",
        href: "/dashboard/accounting/anomalies",
        iconName: "ShieldAlert",
        permission: "anomaly.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "AI স্ক্যান",
        badgeColor: "bg-rose-500/20 text-rose-300 border-rose-500/30",
        keywords: ["anomaly", "anomalies", "fraud", "duplicate", "অসঙ্গতি", "অ্যানোমালি"],
      },
    ],
  },
  // 16. [group] কালেকশন, দাতা ও মাহফিল (8)
  {
    kind: "group",
    id: "fundraising",
    title: "কালেকশন, দাতা ও মাহফিল",
    iconName: "HeartHandshake",
    items: [
      {
        id: "zakat_collect",
        name: "যাকাত ও অনুদান সংগ্রহ",
        href: "/dashboard/zakat/collection",
        iconName: "HeartHandshake",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "accountant"],
        badge: "তাৎক্ষণিক রসিদ",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["zakat collection", "donation", "দান", "যাকাত কালেকশন", "অনুদান সংগ্রহ", "রসিদ"],
      },
      {
        id: "zakat_register",
        name: "যাকাত ও অনুদান রেজিস্টার",
        href: "/dashboard/zakat",
        iconName: "HeartHandshake",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "accountant"],
        badge: "হিস্ট্রি",
        badgeColor: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30",
        keywords: ["zakat register", "history", "যাকাত রেজিস্টার", "কালেকশন হিস্ট্রি"],
      },
      {
        id: "zakat_calculator",
        name: "যাকাত ক্যালকুলেটর",
        href: "/dashboard/zakat/calculator",
        iconName: "Calculator",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "নিসাব",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["zakat calculator", "nisab", "gold", "silver", "যাকাত ক্যালকুলেটর", "নিসাব", "হিসাব"],
      },
      {
        id: "donors_register",
        name: "কেন্দ্রীয় সম্মানিত দাতা রেজিস্টার",
        href: "/dashboard/fundraising/donors",
        iconName: "Users",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "সকল দাতা",
        badgeColor: "bg-amber-500/20 text-amber-300 border-amber-500/30",
        keywords: ["donor", "master donor", "shuvosongkhi", "monthly donor", "life member", "দাতা", "আজীবন সদস্য", "মাসিক চাঁদা", "শুভাকাঙ্ক্ষী", "দাতা তালিকা"],
      },
      {
        id: "orphan_sponsors",
        name: "এতিম স্পনসর (কাফিল)",
        href: "/dashboard/fundraising/sponsors",
        iconName: "HeartHandshake",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "কাফিল",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["orphan", "sponsor", "kafil", "sponsorship", "এতিম", "স্পনসর", "কাফিল", "লিল্লাহ"],
      },
      {
        id: "mahfil",
        name: "বার্ষিক মাহফিল ও মহাসম্মেলন",
        href: "/dashboard/fundraising/mahfil",
        iconName: "CalendarDays",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "মহাসম্মেলন",
        badgeColor: "bg-amber-500/20 text-amber-300 border-amber-500/30",
        keywords: ["mahfil", "sommelon", "biddut", "roshid", "মাহফিল", "সম্মেলন", "রসিদ বই", "বক্তা", "বক্তা শিডিউল"],
      },
      {
        id: "collections_qurbani",
        name: "কুরবানির চামড়া ও কালেকশন বক্স",
        href: "/dashboard/fundraising/collections",
        iconName: "Boxes",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["leather", "chamra", "box", "qurbani", "চামড়া", "কুরবানি", "কালেকশন বক্স", "দানবাক্স"],
      },
      {
        id: "online_donations",
        name: "অনলাইন ডোনেশন ও ভেরিফিকেশন",
        href: "/dashboard/fundraising/online-donations",
        iconName: "Wallet",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "ডিজিটাল রসিদ",
        badgeColor: "bg-blue-500/20 text-blue-300 border-blue-500/30",
        keywords: ["online donation", "digital receipt", "অনলাইন দান", "রসিদ", "টাকা প্রদান"],
      },
    ],
  },
  // 17. [standalone] বোর্ডিং ও মিল ব্যবস্থাপনা
  {
    kind: "item",
    id: "boarding",
    name: "বোর্ডিং ও মিল ব্যবস্থাপনা",
    href: "/dashboard/boarding",
    iconName: "Utensils",
    permission: "staff.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "hostel_manager", "admin"],
    keywords: ["boarding", "meal", "hostel", "বোর্ডিং", "খাবার", "মিল"],
  },
  // 18. [group] হোস্টেল, পরিবহন ও সম্পত্তি (3)
  {
    kind: "group",
    id: "admin_assets",
    title: "হোস্টেল, পরিবহন ও সম্পত্তি",
    iconName: "Briefcase",
    items: [
      {
        id: "transport",
        name: "যানবাহন ও পরিবহন বহর (Transport)",
        href: "/dashboard/transport",
        iconName: "Bus",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff"],
        badge: "পরিবহন",
        badgeColor: "bg-blue-500/20 text-blue-300 border-blue-500/30",
        keywords: ["transport", "van", "bus", "gari", "driver", "যানবাহন", "ভ্যান", "বাস", "পরিবহন", "ড্রাইভার"],
      },
      {
        id: "library",
        name: "কুতুবখানা (Library)",
        href: "/dashboard/library",
        iconName: "Library",
        permission: "library.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "librarian", "admin"],
        keywords: ["library", "kutubkhana", "বই", "লাইব্রেরি", "কুতুবখানা"],
      },
      {
        id: "inventory",
        name: "ইনভেন্টরি ও সম্পত্তি",
        href: "/dashboard/inventory",
        iconName: "Boxes",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant", "hostel_manager"],
        keywords: ["inventory", "asset", "সম্পত্তি", "মালামাল"],
      },
    ],
  },
  // 19. [standalone] দোকান / ক্যান্টিন (POS)
  {
    kind: "item",
    id: "inventory_shop",
    name: "দোকান / ক্যান্টিন (POS)",
    href: "/dashboard/inventory/shop",
    iconName: "Store",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant", "hostel_manager"],
    keywords: ["shop", "canteen", "pos", "দোকান", "ক্যান্টিন", "বিক্রয়"],
  },
  // 20. [group] যোগাযোগ ও এসএমএস (6)
  {
    kind: "group",
    id: "communication",
    title: "যোগাযোগ ও এসএমএস",
    iconName: "Bell",
    items: [
      {
        id: "notifications",
        name: "বিজ্ঞপ্তি ও অ্যাক্টিভিটি লগ",
        href: "/dashboard/notifications",
        iconName: "Bell",
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["notification", "notice", "নোটিশ", "বিজ্ঞপ্তি"],
      },
      {
        id: "parent_messages",
        name: "অভিভাবক বার্তা",
        href: "/dashboard/communication/messages",
        iconName: "MessageSquare",
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["messages", "chat", "guardian", "অভিভাবক বার্তা", "বার্তা", "মেসেজ"],
      },
      {
        id: "feedback",
        name: "অভিভাবক মতামত ও অভিযোগ",
        href: "/dashboard/communication/feedback",
        iconName: "MessageSquare",
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["feedback", "complaint", "অভিযোগ", "পরামর্শ"],
      },
      {
        id: "absence_alerts",
        name: "অনুপস্থিতির সতর্কতা এসএমএস",
        href: "/dashboard/communication/absence-alerts",
        iconName: "Bell",
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["sms", "alert", "absence", "অনুপস্থিতি এসএমএস"],
      },
      {
        id: "communication_center",
        name: "নোটিশ ও যোগাযোগ কেন্দ্র",
        href: "/dashboard/communication",
        iconName: "MessageSquare",
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["communication", "sms", "বার্তা", "মেসেজ"],
      },
      {
        id: "communication_orchestrator",
        name: "মাল্টি-চ্যানেল নোটিফিকেশন অর্কেস্ট্রেটর",
        href: "/dashboard/communication/orchestrator",
        iconName: "Send",
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff"],
        badge: "WhatsApp/SMS",
        badgeColor: "bg-teal-500/20 text-teal-300 border-teal-500/30",
        keywords: ["orchestrator", "whatsapp", "push", "sms", "অর্কেস্ট্রেটর", "নোটিফিকেশন"],
      },
    ],
  },
  // 21. [group] প্রিন্ট ও ফরম হাব (1)
  {
    kind: "group",
    id: "print_hub",
    title: "প্রিন্ট ও ফরম হাব",
    iconName: "Printer",
    items: [
      {
        id: "print_hub_main",
        name: "ভর্তি ফরম, মানি রিসিট ও শিট প্রিন্ট",
        href: "/dashboard/print-hub",
        iconName: "Printer",
        badge: "প্রিন্ট হাব",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        roles: [
          "super_admin",
          "muhtamim",
          "naib_muhtamim",
          "admin",
          "office_staff",
          "teacher",
          "education_secretary",
          "accountant",
          "exam_manager",
        ],
        keywords: ["print", "hub", "form", "receipt", "sheet", "ভর্তি ফরম", "মানি রিসিট", "প্রিন্ট", "খালি শিট", "মূল্যায়ন শিট"],
      },
    ],
  },
  // 22. [standalone] কমিটি ও সভা
  {
    kind: "item",
    id: "system_committees",
    name: "কমিটি ও সভা",
    href: "/dashboard/committees",
    iconName: "Users",
    permission: "approval.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
    badge: "শুরা",
    badgeColor: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
    keywords: ["committee", "shura", "meeting", "minutes", "কমিটি", "শুরা", "সভা", "কার্যবিবরণী"],
  },
  // 23. [standalone] ইউজার আইডি ও একাউন্ট
  {
    kind: "item",
    id: "system_users",
    name: "ইউজার আইডি ও একাউন্ট",
    href: "/dashboard/users",
    iconName: "ShieldCheck",
    permission: "user.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
    keywords: ["user", "role", "permission", "ইউজার", "পারমিশন"],
  },
  // 24. [group] পোর্টাল ও অনুমোদন (2)
  {
    kind: "group",
    id: "portals",
    title: "পোর্টাল ও অনুমোদন",
    iconName: "GraduationCap",
    items: [
      {
        id: "portal_teacher",
        name: "শিক্ষক পোর্টাল (Teacher)",
        href: "/teacher-portal",
        iconName: "GraduationCap",
        exact: true,
        roles: ["super_admin", "teacher", "hifz_teacher", "muhtamim", "naib_muhtamim"],
        keywords: ["teacher portal", "শিক্ষক পোর্টাল"],
      },
      {
        id: "portal_parent",
        name: "প্যারেন্ট পোর্টাল (Parent)",
        href: "/portal",
        iconName: "Users",
        exact: true,
        roles: ["super_admin", "parent", "muhtamim", "naib_muhtamim"],
        keywords: ["parent portal", "অভিভাবক পোর্টাল"],
      },
    ],
  },
  // 25. [group] সাধারণ সেটিংস (2)
  {
    kind: "group",
    id: "settings_general",
    title: "সাধারণ সেটিংস",
    iconName: "Settings",
    items: [
      {
        id: "system_settings",
        name: "মাদ্রাসা সেটিংস",
        href: "/dashboard/settings",
        iconName: "Settings",
        exact: true,
        permission: "settings.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
        keywords: ["settings", "setup", "মাদ্রাসা সেটিংস", "কনফিগ"],
      },
      {
        id: "system_payment_gateway",
        name: "পেমেন্ট গেটওয়ে সেটিংস",
        href: "/dashboard/settings/payment-gateway",
        iconName: "CreditCard",
        permission: "settings.view",
        roles: ["super_admin", "muhtamim", "admin", "accountant"],
        keywords: ["payment gateway", "sslcommerz", "bkash", "nagad", "পেমেন্ট গেটওয়ে"],
      },
    ],
  },
  // 26. [standalone] ওয়েবসাইট
  {
    kind: "item",
    id: "system_website",
    name: "ওয়েবসাইট",
    href: "/dashboard/settings/website",
    iconName: "Globe",
    permission: "settings.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
    keywords: ["website", "ওয়েবসাইট", "public site", "slug", "সাবডোমেইন"],
  },
  // 27. [standalone] উইজেট ও প্লাগইন ম্যানেজার
  {
    kind: "item",
    id: "system_widgets",
    name: "উইজেট ও প্লাগইন ম্যানেজার",
    href: "/dashboard/settings/widgets",
    iconName: "Puzzle",
    roles: ["super_admin", "muhtamim", "admin"],
    keywords: ["widget", "plugin", "zip", "উইজেট", "প্লাগইন"],
  },
  // 28. [group] নিরাপত্তা ও অডিট (5)
  {
    kind: "group",
    id: "security_audit",
    title: "নিরাপত্তা ও অডিট",
    iconName: "Lock",
    items: [
      {
        id: "verification",
        name: "অনলাইন যাচাইকরণ ও সিকিউরিটি লগ",
        href: "/dashboard/academic/verification",
        iconName: "ShieldCheck",
        permission: "certificate.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "exam_manager", "admin", "office_staff"],
        badge: "সিকিউরিটি",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["verification", "verify", "audit", "log", "security", "যাচাইকরণ", "সনদ যাচাই", "আইডি যাচাই", "লগ", "নিরাপত্তা"],
      },
      {
        id: "system_approvals",
        name: "অনুমোদন ওয়ার্কফ্লো সেন্টার",
        href: "/dashboard/approvals",
        iconName: "CheckCircle2",
        permission: "approval.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant", "education_secretary"],
        badge: "ওয়ার্কফ্লো",
        badgeColor: "bg-amber-500/20 text-amber-300 border-amber-500/30",
        keywords: ["approval", "workflow", "অনুমোদন", "ওয়ার্কফ্লো"],
      },
      {
        id: "system_security",
        name: "সিকিউরিটি, সেশন ও 2FA",
        href: "/dashboard/settings/security",
        iconName: "Lock",
        permission: "security.sessions.manage",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
        badge: "2FA",
        badgeColor: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
        keywords: ["security", "session", "2fa", "mfa", "otp", "সিকিউরিটি", "সেশন"],
      },
      {
        id: "system_audit_logs",
        name: "সিস্টেম অডিট লগ",
        href: "/dashboard/settings/audit-logs",
        iconName: "FileSearch",
        badge: "Immutable",
        badgeColor: "bg-indigo-500/20 text-indigo-300 border-indigo-500/30",
        permission: "settings.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["audit", "log", "activity", "history", "অডিট লগ", "অ্যাক্টিভিটি", "ইতিহাস", "নিরাপত্তা"],
      },
      {
        id: "system_data_governance",
        name: "ডাটা লক ও গভর্ন্যান্স",
        href: "/dashboard/settings/data-governance",
        iconName: "ShieldAlert",
        badge: "লক ও SQL",
        badgeColor: "bg-rose-500/20 text-rose-300 border-rose-500/30",
        permission: "settings.view",
        roles: ["super_admin", "muhtamim", "admin"],
        keywords: ["lock", "freeze", "session lock", "period lock", "migration", "sql", "লক", "ফ্রিজ", "মাইগ্রেশন"],
      },
    ],
  },
  // 29. [group] অটোমেশন ও ইন্টিগ্রেশন (2)
  {
    kind: "group",
    id: "automation_hub",
    title: "অটোমেশন ও ইন্টিগ্রেশন",
    iconName: "Webhook",
    items: [
      {
        id: "system_automation",
        name: "অটোমেশন ও শিডিউলড ক্রন",
        href: "/dashboard/settings/automation",
        iconName: "Clock",
        permission: "automation.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
        keywords: ["automation", "cron", "schedule", "অটোমেশন", "ক্রন"],
      },
      {
        id: "system_webhooks",
        name: "ওয়েবহুক ও ইন্টিগ্রেশন হাব",
        href: "/dashboard/settings/webhooks",
        iconName: "Webhook",
        permission: "webhook.view",
        roles: ["super_admin", "muhtamim", "admin"],
        keywords: ["webhook", "api", "integration", "ওয়েবহুক", "ইন্টিগ্রেশন"],
      },
    ],
  },
  // 30. [group] বিশ্লেষণ ও AI ইন্টেলিজেন্স (2)
  {
    kind: "group",
    id: "analytics_bi",
    title: "বিশ্লেষণ ও AI ইন্টেলিজেন্স",
    iconName: "BarChart3",
    items: [
      {
        id: "analytics_executive_bi",
        name: "এক্সিকিউটিভ BI ও ডাইজেস্ট রিপোর্ট",
        href: "/dashboard/analytics/executive-bi",
        iconName: "TrendingUp",
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        badge: "BI",
        badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
        keywords: ["executive bi", "bi", "digest", "analytics", "বিশ্লেষণ", "ডাইজেস্ট"],
      },
      {
        id: "analytics_early_warning",
        name: "AI আর্লি ওয়ার্নিং ও ড্রপআউট ঝুঁকি",
        href: "/dashboard/analytics/early-warning",
        iconName: "AlertTriangle",
        permission: "analytics.early_warning",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher"],
        badge: "AI ঝুঁকি",
        badgeColor: "bg-amber-500/20 text-amber-300 border-amber-500/30",
        keywords: ["early warning", "dropout", "risk", "আর্লি ওয়ার্নিং", "ড্রপআউট", "ঝুঁকি"],
      },
    ],
  },
  // 31. [standalone] ডাটা ব্যাকআপ ও রিস্টোর
  {
    kind: "item",
    id: "system_backup",
    name: "ডাটা ব্যাকআপ ও রিস্টোর",
    href: "/dashboard/settings/backup",
    iconName: "Database",
    badge: "ক্লাউড ভল্ট",
    badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    permission: "settings.view",
    roles: ["super_admin", "muhtamim", "admin"],
    keywords: ["backup", "restore", "export", "import", "ডাটা ব্যাকআপ", "রিস্টোর", "ক্লাউড ব্যাকআপ"],
  },
];

/**
 * Convenience view of the 16 group blocks in INITIAL_NAV_BLOCKS (preserves backwards compatibility for group-only readers).
 */
export const INITIAL_NAV_GROUPS: SerializedNavGroup[] = INITIAL_NAV_BLOCKS.filter(
  (block): block is SerializedNavGroupBlock => block.kind === "group"
);

function buildDefaultItemsMap(): Map<string, SerializedNavItem> {
  const map = new Map<string, SerializedNavItem>();
  for (const block of INITIAL_NAV_BLOCKS) {
    if (block.kind === "item") {
      if (block.id) map.set(block.id, block);
      if (block.href) map.set(block.href, block);
    } else {
      for (const item of block.items) {
        if (item.id) map.set(item.id, item);
        if (item.href) map.set(item.href, item);
      }
    }
  }
  return map;
}

function sanitizeSingleItem(
  rawItem: any,
  fallbackIdPrefix: string,
  idx: number,
  defaultItemsMap: Map<string, SerializedNavItem>
): SerializedNavItem {
  const href = typeof rawItem.href === "string" && rawItem.href.trim() ? rawItem.href.trim() : "";
  const id =
    typeof rawItem.id === "string" && rawItem.id.trim()
      ? rawItem.id.trim()
      : href
      ? href.replace(/\//g, "_").replace(/[^a-zA-Z0-9_]/g, "")
      : `item_${fallbackIdPrefix}_${idx}`;

  const fallbackDefaults = (id ? defaultItemsMap.get(id) : null) || (href ? defaultItemsMap.get(href) : null);

  const name =
    typeof rawItem.name === "string" && rawItem.name.trim()
      ? rawItem.name.trim()
      : fallbackDefaults?.name || `মেনু ${idx + 1}`;

  const iconName =
    typeof rawItem.iconName === "string" && rawItem.iconName.trim()
      ? rawItem.iconName.trim()
      : fallbackDefaults?.iconName || "FileText";

  return {
    id,
    name,
    href: href || fallbackDefaults?.href || "/dashboard",
    iconName,
    hidden: Boolean(rawItem.hidden),
    permission: typeof rawItem.permission === "string" ? rawItem.permission : fallbackDefaults?.permission,
    roles: Array.isArray(rawItem.roles) ? rawItem.roles : fallbackDefaults?.roles,
    badge: typeof rawItem.badge === "string" ? rawItem.badge : fallbackDefaults?.badge,
    badgeColor: typeof rawItem.badgeColor === "string" ? rawItem.badgeColor : fallbackDefaults?.badgeColor,
    keywords: Array.isArray(rawItem.keywords)
      ? rawItem.keywords.filter((k: any): k is string => typeof k === "string")
      : fallbackDefaults?.keywords || [],
    exact: Boolean(rawItem.exact ?? fallbackDefaults?.exact),
  };
}

function findBlockIndexInSanitized(
  sanitized: SerializedNavBlock[],
  defBlock: SerializedNavBlock
): number {
  if (defBlock.kind === "group") {
    return sanitized.findIndex((b) => b.kind === "group" && b.id === defBlock.id);
  }
  return sanitized.findIndex(
    (b) => b.kind === "item" && (b.id === defBlock.id || b.href === defBlock.href)
  );
}

function insertBlockAtDefaultPosition(
  sanitized: SerializedNavBlock[],
  blockToInsert: SerializedNavBlock,
  defIdx: number
) {
  // 1. Prefer inserting right after the nearest preceding default block that exists
  for (let i = defIdx - 1; i >= 0; i--) {
    const prevIdx = findBlockIndexInSanitized(sanitized, INITIAL_NAV_BLOCKS[i]);
    if (prevIdx !== -1) {
      sanitized.splice(prevIdx + 1, 0, blockToInsert);
      return;
    }
  }
  // 2. Otherwise insert right before the nearest following default block that exists
  for (let i = defIdx + 1; i < INITIAL_NAV_BLOCKS.length; i++) {
    const nextIdx = findBlockIndexInSanitized(sanitized, INITIAL_NAV_BLOCKS[i]);
    if (nextIdx !== -1) {
      sanitized.splice(nextIdx, 0, blockToInsert);
      return;
    }
  }
  // 3. Fallback
  if (defIdx === 0) {
    sanitized.unshift(blockToInsert);
  } else {
    sanitized.push(blockToInsert);
  }
}

function insertItemAtDefaultPosition(
  items: SerializedNavItem[],
  itemToInsert: SerializedNavItem,
  defItems: SerializedNavItem[],
  defItemIdx: number
) {
  // 1. Prefer inserting right after the nearest preceding default item that exists
  for (let i = defItemIdx - 1; i >= 0; i--) {
    const prevDef = defItems[i];
    const prevIdx = items.findIndex(
      (it) => it.id === prevDef.id || it.href === prevDef.href
    );
    if (prevIdx !== -1) {
      items.splice(prevIdx + 1, 0, itemToInsert);
      return;
    }
  }
  // 2. If this is the first default item (defItemIdx === 0), insert at the start of the group
  if (defItemIdx === 0) {
    items.unshift(itemToInsert);
    return;
  }
  // 3. Otherwise insert right before the nearest following default item that exists
  for (let i = defItemIdx + 1; i < defItems.length; i++) {
    const nextDef = defItems[i];
    const nextIdx = items.findIndex(
      (it) => it.id === nextDef.id || it.href === nextDef.href
    );
    if (nextIdx !== -1) {
      items.splice(nextIdx, 0, itemToInsert);
      return;
    }
  }
  // 4. Fallback
  items.push(itemToInsert);
}

const F95_PROMOTED_FROM_STUDENTS_KEYS = new Set<string>([
  "alumni",
  "/dashboard/alumni",
]);

const F95_DEMOTED_TO_SECURITY_KEYS = new Set<string>([
  "verification",
  "/dashboard/academic/verification",
  "system_approvals",
  "/dashboard/approvals",
]);

/**
 * Robust sanitizer that heals any missing, corrupt, pre-F92 (group-only / legacy 'system'),
 * F92 (31-block), or pre-amendment F95 (30-block) navigation data into the F95 31-block ordered model (SerializedNavBlock[]).
 * - Promotes `alumni` out of `students` into standalone position 4 (preserving hidden state & custom name).
 * - Demotes `verification` and `system_approvals` from standalone (or legacy non-security groups) into
 *   `security_audit` at positions 1 and 2 (preserving hidden states & custom names).
 * - Inserts any absent default block/item (including standalone `system_website` right after `settings_general`)
 *   at its specified default position, deduplicates by href/id, and preserves saved order, renames, custom groups,
 *   and hidden flags everywhere else.
 */
export function sanitizeNavBlocks(raw: any): SerializedNavBlock[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return JSON.parse(JSON.stringify(INITIAL_NAV_BLOCKS));
  }

  const defaultItemsMap = buildDefaultItemsMap();
  const isLegacyGroupOnly = !raw.some(
    (entry: any) =>
      entry &&
      typeof entry === "object" &&
      (entry.kind === "item" || entry.kind === "group")
  );
  const defaultStandaloneKeys = new Set<string>();
  for (const block of INITIAL_NAV_BLOCKS) {
    if (block.kind === "item") {
      if (block.id) defaultStandaloneKeys.add(block.id);
      if (block.href) defaultStandaloneKeys.add(block.href);
    }
  }

  const migratedOverridesByKey = new Map<
    string,
    { hidden?: boolean; name?: string }
  >();
  const recordMigratedOverride = (item: SerializedNavItem) => {
    const def = defaultItemsMap.get(item.id) || defaultItemsMap.get(item.href);
    const customName =
      item.name && def?.name && item.name !== def.name ? item.name : undefined;
    const prev =
      migratedOverridesByKey.get(item.id) ||
      migratedOverridesByKey.get(item.href);
    const merged = {
      hidden: Boolean(prev?.hidden || item.hidden),
      name: customName ?? prev?.name,
    };
    if (item.id) migratedOverridesByKey.set(item.id, merged);
    if (item.href) migratedOverridesByKey.set(item.href, merged);
  };

  const seenGlobalIds = new Set<string>();
  const seenGlobalHrefs = new Set<string>();
  const sanitized: SerializedNavBlock[] = [];

  for (let bIdx = 0; bIdx < raw.length; bIdx++) {
    const rawEntry = raw[bIdx];
    if (!rawEntry || typeof rawEntry !== "object") continue;

    const isItemBlock =
      rawEntry.kind === "item" ||
      (rawEntry.kind !== "group" &&
        typeof rawEntry.href === "string" &&
        !Array.isArray(rawEntry.items));

    if (isItemBlock) {
      const item = sanitizeSingleItem(rawEntry, "standalone", bIdx, defaultItemsMap);

      // F95 demotion: move verification & system_approvals from standalone into security_audit (positions 1 & 2)
      if (
        F95_DEMOTED_TO_SECURITY_KEYS.has(item.id) ||
        F95_DEMOTED_TO_SECURITY_KEYS.has(item.href)
      ) {
        recordMigratedOverride(item);
        continue;
      }

      if (
        (item.id && seenGlobalIds.has(item.id)) ||
        (item.href && seenGlobalHrefs.has(item.href))
      ) {
        continue;
      }
      if (item.id) seenGlobalIds.add(item.id);
      if (item.href) seenGlobalHrefs.add(item.href);

      sanitized.push({
        kind: "item",
        ...item,
      });
      continue;
    }

    const groupId =
      typeof rawEntry.id === "string" && rawEntry.id.trim()
        ? rawEntry.id.trim()
        : `group_${bIdx}`;
    const groupTitle =
      typeof rawEntry.title === "string" && rawEntry.title.trim()
        ? rawEntry.title.trim()
        : `গ্রুপ ${bIdx + 1}`;
    const groupIconName =
      typeof rawEntry.iconName === "string" && rawEntry.iconName.trim()
        ? rawEntry.iconName.trim()
        : "FolderOpen";
    const groupHidden = Boolean(rawEntry.hidden);

    const rawItems = Array.isArray(rawEntry.items) ? rawEntry.items : [];
    const sanitizedItems: SerializedNavItem[] = [];

    for (let itIdx = 0; itIdx < rawItems.length; itIdx++) {
      const rawItem = rawItems[itIdx];
      if (!rawItem || typeof rawItem !== "object") continue;
      const sanitizedItem = sanitizeSingleItem(rawItem, groupId, itIdx, defaultItemsMap);

      // Promote default standalone items out of pre-F92 group-only navs
      if (
        isLegacyGroupOnly &&
        (defaultStandaloneKeys.has(sanitizedItem.id) ||
          defaultStandaloneKeys.has(sanitizedItem.href))
      ) {
        recordMigratedOverride(sanitizedItem);
        continue;
      }

      // F95 promotion: promote alumni out of students group (both pre-F92 and F92 31-block navs)
      if (
        groupId === "students" &&
        (F95_PROMOTED_FROM_STUDENTS_KEYS.has(sanitizedItem.id) ||
          F95_PROMOTED_FROM_STUDENTS_KEYS.has(sanitizedItem.href))
      ) {
        recordMigratedOverride(sanitizedItem);
        continue;
      }

      // In pre-F92 group-only navs, move verification / system_approvals out of their old non-security groups into security_audit
      if (
        isLegacyGroupOnly &&
        groupId !== "security_audit" &&
        (F95_DEMOTED_TO_SECURITY_KEYS.has(sanitizedItem.id) ||
          F95_DEMOTED_TO_SECURITY_KEYS.has(sanitizedItem.href))
      ) {
        recordMigratedOverride(sanitizedItem);
        continue;
      }

      if (groupId !== "system") {
        if (
          (sanitizedItem.id && seenGlobalIds.has(sanitizedItem.id)) ||
          (sanitizedItem.href && seenGlobalHrefs.has(sanitizedItem.href))
        ) {
          continue;
        }
        if (sanitizedItem.id) seenGlobalIds.add(sanitizedItem.id);
        if (sanitizedItem.href) seenGlobalHrefs.add(sanitizedItem.href);
      }

      sanitizedItems.push(sanitizedItem);
    }

    sanitized.push({
      kind: "group",
      id: groupId,
      title: groupTitle,
      iconName: groupIconName,
      hidden: groupHidden,
      items: sanitizedItems,
    });
  }

  if (sanitized.length === 0) {
    return JSON.parse(JSON.stringify(INITIAL_NAV_BLOCKS));
  }

  // Auto-migrate legacy "system" group into the organized groups & standalone items while preserving hidden flags
  const legacySystemIndex = sanitized.findIndex(
    (b) => b.kind === "group" && b.id === "system"
  );
  if (legacySystemIndex !== -1) {
    const legacySystem = sanitized[legacySystemIndex];
    if (legacySystem.kind === "group") {
      for (const it of legacySystem.items) {
        recordMigratedOverride(it);
      }
    }
    sanitized.splice(legacySystemIndex, 1);
  }

  // Track all existing items (standalone or grouped) and groups to prevent duplication
  const existingHrefs = new Set<string>();
  const existingIds = new Set<string>();
  const groupById = new Map<string, SerializedNavGroupBlock>();

  for (const block of sanitized) {
    if (block.kind === "item") {
      if (block.href) existingHrefs.add(block.href);
      if (block.id) existingIds.add(block.id);
    } else {
      groupById.set(block.id, block);
      for (const it of block.items) {
        if (it.href) existingHrefs.add(it.href);
        if (it.id) existingIds.add(it.id);
      }
    }
  }

  const getOverride = (id: string, href: string) =>
    migratedOverridesByKey.get(id) || migratedOverridesByKey.get(href);

  const buildMergedItem = (
    defItem: SerializedNavItem
  ): SerializedNavItem => {
    const override = getOverride(defItem.id, defItem.href);
    return {
      id: defItem.id,
      name: override?.name || defItem.name,
      href: defItem.href,
      iconName: defItem.iconName,
      hidden: Boolean(override?.hidden || defItem.hidden),
      permission: defItem.permission,
      roles: defItem.roles ? [...defItem.roles] : undefined,
      badge: defItem.badge,
      badgeColor: defItem.badgeColor,
      keywords: defItem.keywords ? [...defItem.keywords] : [],
      exact: Boolean(defItem.exact),
    };
  };

  // Auto-merge absent default standalone items and groups/group items at their specified default positions
  for (let defIdx = 0; defIdx < INITIAL_NAV_BLOCKS.length; defIdx++) {
    const defBlock = INITIAL_NAV_BLOCKS[defIdx];

    if (defBlock.kind === "item") {
      if (!existingHrefs.has(defBlock.href) && !existingIds.has(defBlock.id)) {
        const clonedItem: SerializedNavItemBlock = {
          kind: "item",
          ...buildMergedItem(defBlock),
        };
        insertBlockAtDefaultPosition(sanitized, clonedItem, defIdx);
        existingHrefs.add(clonedItem.href);
        existingIds.add(clonedItem.id);
      }
      continue;
    }

    const targetGroup = groupById.get(defBlock.id);
    if (!targetGroup) {
      const missingItems = defBlock.items
        .filter((it) => !existingHrefs.has(it.href) && !existingIds.has(it.id))
        .map((it) => buildMergedItem(it));
      if (missingItems.length > 0) {
        const clonedGroup: SerializedNavGroupBlock = {
          ...defBlock,
          items: missingItems,
        };
        insertBlockAtDefaultPosition(sanitized, clonedGroup, defIdx);
        groupById.set(clonedGroup.id, clonedGroup);
        for (const it of missingItems) {
          existingHrefs.add(it.href);
          existingIds.add(it.id);
        }
      }
      continue;
    }

    for (let defItemIdx = 0; defItemIdx < defBlock.items.length; defItemIdx++) {
      const defItem = defBlock.items[defItemIdx];
      if (!existingHrefs.has(defItem.href) && !existingIds.has(defItem.id)) {
        const clonedSubItem = buildMergedItem(defItem);
        insertItemAtDefaultPosition(
          targetGroup.items,
          clonedSubItem,
          defBlock.items,
          defItemIdx
        );
        existingHrefs.add(defItem.href);
        existingIds.add(defItem.id);
      }
    }
  }

  return sanitized;
}

/**
 * Alias for sanitizeNavBlocks so existing callers (ModeContext, tests) adopt the unified block model.
 */
export function sanitizeNavGroups(raw: any): SerializedNavBlock[] {
  return sanitizeNavBlocks(raw);
}
