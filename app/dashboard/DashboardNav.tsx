"use client";

import { HEALTH_ROLES } from "@/lib/student-health/model";
import { normalizeBengaliSearchText } from "@/lib/search-normalize";
import { Fragment, useState, useEffect, useMemo } from "react";
import SmartNavLink from "@/components/common/SmartNavLink";
import { usePathname } from "next/navigation";
import {
  Calculator,
  Stethoscope,
  LayoutDashboard,
  Users,
  BookOpen,
  CheckSquare,
  Wallet,
  Utensils,
  Library,
  HeartHandshake,
  MessageSquare,
  Award,
  CalendarDays,
  IdCard,
  GraduationCap,
  Settings,
  ShieldCheck,
  Briefcase,
  Boxes,
  Store,
  Scale,
  UserCheck,
  Bell,
  FileText,
  Layers,
  ChevronDown,
  Search,
  X,
  ArrowUpRight,
  FolderOpen,
  FolderMinus,
  Sparkles,
  Database,
  Printer,
  Bus,
  SlidersHorizontal,
  UserPlus,
  FileSpreadsheet,
  Lock,
  FileSearch,
  ShieldAlert,
  Send,
  CheckCircle2,
  Clock,
  Webhook,
  Puzzle,
  BarChart3,
  TrendingUp,
  AlertTriangle,
  CreditCard,
  Globe,
} from "lucide-react";
import { usePermissions } from "@/components/permissions/PermissionContext";
import { useModuleAccess } from "@/components/permissions/ModuleAccessContext";
import { useAppMode } from "@/components/mode/ModeContext";
import { getIconComponent } from "@/components/mode/iconRegistry";

interface NavSubItem {
  id: string;
  name: string;
  subtitle?: string;
  href: string;
  icon: any;
  exact?: boolean;
  permission?: string;
  roles?: string[];
  badge?: string;
  badgeColor?: string;
  keywords?: string[];
}

interface NavItemBlock extends NavSubItem {
  kind: "item";
}

interface NavGroupBlock {
  kind: "group";
  id: string;
  title: string;
  icon: any;
  items: NavSubItem[];
}

type NavBlock = NavItemBlock | NavGroupBlock;

/**
 * Single ordered sidebar block model (31 blocks: 15 standalone items + 16 groups with 63 items = 78 entries).
 * Kept strictly in sync with components/mode/defaultNavData.ts (INITIAL_NAV_BLOCKS).
 */
const navBlocks: NavBlock[] = [
  // 1. [standalone] ড্যাশবোর্ড (Dashboard)
  {
    kind: "item",
    id: "dashboard",
    name: "ড্যাশবোর্ড (Dashboard)",
    href: "/dashboard",
    icon: LayoutDashboard,
    exact: true,
    permission: "dashboard.view",
    keywords: ["dashboard", "home", "ড্যাশবোর্ড", "হোম"],
  },
  // 2. [group] শিক্ষার্থী ব্যবস্থাপনা (6)
  {
    kind: "group",
    id: "students",
    title: "শিক্ষার্থী ব্যবস্থাপনা",
    icon: Users,
    items: [
      {
        id: "student_list",
        name: "শিক্ষার্থী তালিকা ও প্রোফাইল",
        href: "/dashboard/students",
        icon: Users,
        permission: "student.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "education_secretary"],
        keywords: ["student", "shikkharthi", "talika", "profile", "ছাত্র", "তালিকা"],
      },
      {
        id: "student_new",
        name: "নতুন শিক্ষার্থী যোগ (Add Student)",
        href: "/dashboard/students/new",
        icon: UserPlus,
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
        icon: FileSpreadsheet,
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
        icon: GraduationCap,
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
        icon: ArrowUpRight,
        permission: "student.edit",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
        keywords: ["promotion", "upgrade", "প্রমোশন", "জামাত পরিবর্তন"],
      },
      {
        id: "id_cards",
        name: "আইডি কার্ড জেনারেটর",
        href: "/dashboard/academic/id-cards",
        icon: IdCard,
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
    icon: Stethoscope,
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
    icon: UserCheck,
    permission: "student.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher", "education_secretary"],
    keywords: ["alumni", "farigin", "সমাবর্তন", "ফারিগীন", "প্রাক্তন"],
  },
  // 5. [group] শিক্ষক ও স্টাফ (HR) (2)
  {
    kind: "group",
    id: "staff",
    title: "শিক্ষক ও স্টাফ (HR)",
    icon: Users,
    items: [
      {
        id: "staff_list",
        name: "শিক্ষক ও স্টাফ তালিকা",
        href: "/dashboard/staff",
        icon: Users,
        permission: "staff.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "hr_manager", "education_secretary"],
        keywords: ["staff", "teacher", "hr", "উস্তাদ", "শিক্ষক", "স্টাফ"],
      },
      {
        id: "staff_new",
        name: "নতুন শিক্ষক ও স্টাফ যোগ",
        href: "/dashboard/staff?action=new",
        icon: UserCheck,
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
    icon: BookOpen,
    items: [
      {
        id: "sessions",
        name: "শিক্ষাবর্ষ ও সেশন (Sessions)",
        href: "/dashboard/academic/sessions",
        icon: CalendarDays,
        permission: "academic.manage",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
        keywords: ["session", "academic year", "শিক্ষাবর্ষ", "সেশন"],
      },
      {
        id: "classes",
        name: "জামাত ও শাখা (Classes)",
        href: "/dashboard/classes",
        icon: BookOpen,
        permission: "academic.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "office_staff"],
        keywords: ["class", "jamat", "shakha", "ক্লাস", "জামাত", "শাখা"],
      },
      {
        id: "subjects",
        name: "কিতাব ও বিষয়সমূহ (Subjects)",
        href: "/dashboard/subjects",
        icon: BookOpen,
        permission: "academic.manage",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary"],
        keywords: ["subject", "subjects", "kitab", "bishoy", "কিতাব", "বিষয়", "বিষয়", "বিষয়সমূহ", "বিষয়সমূহ"],
      },
      {
        id: "routine",
        name: "ক্লাস ও বিষয় রুটিন (Routine)",
        href: "/dashboard/academic/routine",
        icon: CalendarDays,
        permission: "routine.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "admin", "education_secretary"],
        keywords: ["routine", "schedule", "ক্লাস রুটিন", "সময়সূচি", "সময়সূচি", "বিষয়", "বিষয়"],
      },
      {
        id: "assignments",
        name: "দৈনিক পড়া ও অ্যাসাইনমেন্ট (Assignments)",
        subtitle: "কী পড়তে হবে — পরিকল্পনা ও কাজ দেওয়ার জায়গা।",
        href: "/dashboard/assignments",
        icon: FileText,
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
        icon: Library,
        permission: "library.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "librarian"],
        keywords: ["dars", "kitab tracking", "দরস", "দারস"],
      },
      {
        id: "syllabus",
        name: "সিলেবাস ও অগ্রগতি গোয়েন্দা ট্র্যাকার",
        href: "/dashboard/academic/syllabus",
        icon: Sparkles,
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
        icon: BookOpen,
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
    icon: BookOpen,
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
    icon: CalendarDays,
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
    icon: BookOpen,
    items: [
      {
        id: "hifz_dashboard",
        name: "হিফজ ড্যাশবোর্ড ও ট্র্যাকিং",
        href: "/dashboard/hifz",
        icon: BookOpen,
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
    icon: CheckSquare,
    items: [
      {
        id: "attendance_daily",
        name: "দৈনিক হাজিরা গ্রহণ",
        href: "/dashboard/attendance",
        icon: CheckSquare,
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "attendance_manager", "admin"],
        keywords: ["attendance", "hazira", "হাজিরা", "উপস্থিতি"],
      },
      {
        id: "attendance_reports",
        name: "হাজিরা রিপোর্ট ও শিট",
        href: "/dashboard/attendance/reports",
        icon: FileText,
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher", "attendance_manager"],
        keywords: ["attendance report", "sheet", "হাজিরা রিপোর্ট"],
      },
      {
        id: "attendance_leaves",
        name: "ছুটি অনুমোদন ও দরখাস্ত (Leaves)",
        href: "/dashboard/attendance/leaves",
        icon: CalendarDays,
        permission: "attendance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "education_secretary", "teacher", "office_staff"],
        keywords: ["leave", "chuti", "ছুটি", "দরখাস্ত"],
      },
      {
        id: "attendance_holidays",
        name: "বার্ষিক ছুটি ও ক্যালেন্ডার (Holidays)",
        href: "/dashboard/attendance/holidays",
        icon: CalendarDays,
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
    icon: ShieldCheck,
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
    icon: ShieldCheck,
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
    icon: Award,
    items: [
      {
        id: "exams_list",
        name: "পরীক্ষা ও ফলাফল তালিকা",
        href: "/dashboard/exams",
        icon: Award,
        permission: "exam.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "teacher", "exam_manager", "admin", "education_secretary"],
        keywords: ["exam", "porikkha", "result", "ফলাফল", "পরীক্ষা"],
      },
      {
        id: "board_exam_befaq",
        name: "বোর্ড পরীক্ষা (বেফাক)",
        href: "/dashboard/exams/board",
        icon: Award,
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
        icon: FileText,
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
    icon: Award,
    permission: "certificate.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "exam_manager", "admin", "office_staff"],
    keywords: ["certificate", "marksheet", "সনদ", "নম্বরপত্র", "মার্কশিট"],
  },
  // 15. [group] হিসাব ও তহবিল ব্যবস্থাপনা (9)
  {
    kind: "group",
    id: "finance",
    title: "হিসাব ও তহবিল ব্যবস্থাপনা",
    icon: Wallet,
    items: [
      {
        id: "finance_main",
        name: "অর্থ ও ফি কালেকশন (Finance)",
        href: "/dashboard/accounting",
        icon: Wallet,
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["finance", "fee", "collection", "হিসাব", "ফি"],
      },
      {
        id: "finance_due",
        name: "বকেয়া ফি ও তাগাদা",
        href: "/dashboard/accounting/due",
        icon: Wallet,
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["due", "bokeya", "বকেয়া", "তাগাদা"],
      },
      {
        id: "finance_expenses",
        name: "দৈনিক খরচ ও ভাউচার",
        href: "/dashboard/accounting/expenses",
        icon: Wallet,
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["expense", "voucher", "খরচ", "ভাউচার"],
      },
      {
        id: "finance_loans",
        name: "ঋণ ব্যবস্থাপনা",
        href: "/dashboard/accounting/loans",
        icon: HeartHandshake,
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["loan", "qarz", "advance", "ঋণ", "কর্জে হাসানা", "অগ্রিম"],
      },
      {
        id: "finance_reports",
        name: "আর্থিক রিপোর্ট ও লেজার",
        href: "/dashboard/accounting/reports",
        icon: Scale,
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["report", "ledger", "আর্থিক রিপোর্ট", "খতিয়ান"],
      },
      {
        id: "zakat_funds",
        name: "ফান্ড ক্যাটাগরি ও ব্যবস্থাপনা",
        href: "/dashboard/zakat/funds",
        icon: Layers,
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
        icon: FileText,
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
        icon: Scale,
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["audit", "shura", "অডিট", "শুরা"],
      },
      {
        id: "finance_anomalies",
        name: "আর্থিক ও বোর্ডিং অসঙ্গতি (Anomalies)",
        href: "/dashboard/accounting/anomalies",
        icon: ShieldAlert,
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
    icon: HeartHandshake,
    items: [
      {
        id: "zakat_collect",
        name: "যাকাত ও অনুদান সংগ্রহ",
        href: "/dashboard/zakat/collection",
        icon: HeartHandshake,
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
        icon: HeartHandshake,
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
        icon: Calculator,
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
        icon: Users,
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
        icon: HeartHandshake,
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
        icon: CalendarDays,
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
        icon: Boxes,
        permission: "finance.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant"],
        keywords: ["leather", "chamra", "box", "qurbani", "চামড়া", "কুরবানি", "কালেকশন বক্স", "দানবাক্স"],
      },
      {
        id: "online_donations",
        name: "অনলাইন ডোনেশন ও ভেরিফিকেশন",
        href: "/dashboard/fundraising/online-donations",
        icon: Wallet,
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
    icon: Utensils,
    permission: "staff.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "hostel_manager", "admin"],
    keywords: ["boarding", "meal", "hostel", "বোর্ডিং", "খাবার", "মিল"],
  },
  // 18. [group] হোস্টেল, পরিবহন ও সম্পত্তি (3)
  {
    kind: "group",
    id: "admin_assets",
    title: "হোস্টেল, পরিবহন ও সম্পত্তি",
    icon: Briefcase,
    items: [
      {
        id: "transport",
        name: "যানবাহন ও পরিবহন বহর (Transport)",
        href: "/dashboard/transport",
        icon: Bus,
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff"],
        badge: "পরিবহন",
        badgeColor: "bg-blue-500/20 text-blue-300 border-blue-500/30",
        keywords: ["transport", "van", "bus", "gari", "driver", "যানবাহন", "ভ্যান", "বাস", "পরিবহন", "ড্রাইভার"],
      },
      {
        id: "library",
        name: "কুতুবখানা (Library)",
        href: "/dashboard/library",
        icon: Library,
        permission: "library.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "librarian", "admin"],
        keywords: ["library", "kutubkhana", "বই", "লাইব্রেরি", "কুতুবখানা"],
      },
      {
        id: "inventory",
        name: "ইনভেন্টরি ও সম্পত্তি",
        href: "/dashboard/inventory",
        icon: Boxes,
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
    icon: Store,
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "accountant", "hostel_manager"],
    keywords: ["shop", "canteen", "pos", "দোকান", "ক্যান্টিন", "বিক্রয়"],
  },
  // 20. [group] যোগাযোগ ও এসএমএস (6)
  {
    kind: "group",
    id: "communication",
    title: "যোগাযোগ ও এসএমএস",
    icon: Bell,
    items: [
      {
        id: "notifications",
        name: "বিজ্ঞপ্তি ও অ্যাক্টিভিটি লগ",
        href: "/dashboard/notifications",
        icon: Bell,
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["notification", "notice", "নোটিশ", "বিজ্ঞপ্তি"],
      },
      {
        id: "parent_messages",
        name: "অভিভাবক বার্তা",
        href: "/dashboard/communication/messages",
        icon: MessageSquare,
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["messages", "chat", "guardian", "অভিভাবক বার্তা", "বার্তা", "মেসেজ"],
      },
      {
        id: "feedback",
        name: "অভিভাবক মতামত ও অভিযোগ",
        href: "/dashboard/communication/feedback",
        icon: MessageSquare,
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["feedback", "complaint", "অভিযোগ", "পরামর্শ"],
      },
      {
        id: "absence_alerts",
        name: "অনুপস্থিতির সতর্কতা এসএমএস",
        href: "/dashboard/communication/absence-alerts",
        icon: Bell,
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["sms", "alert", "absence", "অনুপস্থিতি এসএমএস"],
      },
      {
        id: "communication_center",
        name: "নোটিশ ও যোগাযোগ কেন্দ্র",
        href: "/dashboard/communication",
        icon: MessageSquare,
        permission: "notification.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin", "office_staff", "teacher"],
        keywords: ["communication", "sms", "বার্তা", "মেসেজ"],
      },
      {
        id: "communication_orchestrator",
        name: "মাল্টি-চ্যানেল নোটিফিকেশন অর্কেস্ট্রেটর",
        href: "/dashboard/communication/orchestrator",
        icon: Send,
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
    icon: Printer,
    items: [
      {
        id: "print_hub_main",
        name: "ভর্তি ফরম, মানি রিসিট ও শিট প্রিন্ট",
        href: "/dashboard/print-hub",
        icon: Printer,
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
        keywords: [
          "print",
          "hub",
          "form",
          "receipt",
          "sheet",
          "ভর্তি ফরম",
          "মানি রিসিট",
          "প্রিন্ট",
          "খালি শিট",
          "মূল্যায়ন শিট",
        ],
      },
    ],
  },
  // 22. [standalone] কমিটি ও সভা
  {
    kind: "item",
    id: "system_committees",
    name: "কমিটি ও সভা",
    href: "/dashboard/committees",
    icon: Users,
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
    icon: ShieldCheck,
    permission: "user.view",
    roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
    keywords: ["user", "role", "permission", "ইউজার", "পারমিশন"],
  },
  // 24. [group] পোর্টাল ও অনুমোদন (2)
  {
    kind: "group",
    id: "portals",
    title: "পোর্টাল ও অনুমোদন",
    icon: GraduationCap,
    items: [
      {
        id: "portal_teacher",
        name: "শিক্ষক পোর্টাল (Teacher)",
        href: "/teacher-portal",
        icon: GraduationCap,
        exact: true,
        roles: ["super_admin", "teacher", "hifz_teacher", "muhtamim", "naib_muhtamim"],
        keywords: ["teacher portal", "শিক্ষক পোর্টাল"],
      },
      {
        id: "portal_parent",
        name: "প্যারেন্ট পোর্টাল (Parent)",
        href: "/portal",
        icon: Users,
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
    icon: Settings,
    items: [
      {
        id: "system_settings",
        name: "মাদ্রাসা সেটিংস",
        href: "/dashboard/settings",
        icon: Settings,
        exact: true,
        permission: "settings.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
        keywords: ["settings", "setup", "মাদ্রাসা সেটিংস", "কনফিগ"],
      },
      {
        id: "system_payment_gateway",
        name: "পেমেন্ট গেটওয়ে সেটিংস",
        href: "/dashboard/settings/payment-gateway",
        icon: CreditCard,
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
    icon: Globe,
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
    icon: Puzzle,
    roles: ["super_admin", "muhtamim", "admin"],
    keywords: ["widget", "plugin", "zip", "উইজেট", "প্লাগইন"],
  },
  // 28. [group] নিরাপত্তা ও অডিট (5)
  {
    kind: "group",
    id: "security_audit",
    title: "নিরাপত্তা ও অডিট",
    icon: Lock,
    items: [
      {
        id: "verification",
        name: "অনলাইন যাচাইকরণ ও সিকিউরিটি লগ",
        href: "/dashboard/academic/verification",
        icon: ShieldCheck,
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
        icon: CheckCircle2,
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
        icon: Lock,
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
        icon: FileSearch,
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
        icon: ShieldAlert,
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
    icon: Webhook,
    items: [
      {
        id: "system_automation",
        name: "অটোমেশন ও শিডিউলড ক্রন",
        href: "/dashboard/settings/automation",
        icon: Clock,
        permission: "automation.view",
        roles: ["super_admin", "muhtamim", "naib_muhtamim", "admin"],
        keywords: ["automation", "cron", "schedule", "অটোমেশন", "ক্রন"],
      },
      {
        id: "system_webhooks",
        name: "ওয়েবহুক ও ইন্টিগ্রেশন হাব",
        href: "/dashboard/settings/webhooks",
        icon: Webhook,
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
    icon: BarChart3,
    items: [
      {
        id: "analytics_executive_bi",
        name: "এক্সিকিউটিভ BI ও ডাইজেস্ট রিপোর্ট",
        href: "/dashboard/analytics/executive-bi",
        icon: TrendingUp,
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
        icon: AlertTriangle,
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
    icon: Database,
    badge: "ক্লাউড ভল্ট",
    badgeColor: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30",
    permission: "settings.view",
    roles: ["super_admin", "muhtamim", "admin"],
    keywords: ["backup", "restore", "export", "import", "ডাটা ব্যাকআপ", "রিস্টোর", "ক্লাউড ব্যাকআপ"],
  },
];

interface DashboardNavProps {
  onItemClick?: () => void;
}

export default function DashboardNav({ onItemClick }: DashboardNavProps = {}) {
  const pathname = usePathname();
  const { hasPermission, summary, loading } = usePermissions();
  const { blockedModules, isNavItemBlocked } = useModuleAccess();
  const { customNavGroups } = useAppMode();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState("");

  // Compute active nav blocks (either user-customized block list or default block list)
  const activeNavBlocks = useMemo<NavBlock[]>(() => {
    if (customNavGroups && customNavGroups.length > 0) {
      return customNavGroups
        .filter((b: any) => b && !b.hidden)
        .map((b: any, idx: number): NavBlock => {
          if (b.kind === "item" || (b.kind !== "group" && typeof b.href === "string" && !Array.isArray(b.items))) {
            return {
              ...b,
              kind: "item",
              id: b.id || b.href || `item_${idx}`,
              icon: typeof b.iconName === "string" ? getIconComponent(b.iconName) : b.icon || FileText,
            };
          }
          return {
            kind: "group",
            id: b.id || `group_${idx}`,
            title: b.title || "",
            icon: typeof b.iconName === "string" ? getIconComponent(b.iconName) : b.icon || FolderOpen,
            items: (Array.isArray(b.items) ? b.items : [])
              .filter((it: any) => it && !it.hidden)
              .map((it: any) => ({
                ...it,
                icon: typeof it.iconName === "string" ? getIconComponent(it.iconName) : it.icon || FileText,
              })),
          };
        });
    }
    return navBlocks;
  }, [customNavGroups]);

  const activeGroupBlocks = useMemo(
    () => activeNavBlocks.filter((b): b is NavGroupBlock => b.kind === "group"),
    [activeNavBlocks]
  );

  // Longest matching href wins, so a parent item (e.g. /dashboard/accounting)
  // does not stay highlighted alongside its child (/dashboard/accounting/due).
  const longestActiveHref = useMemo(() => {
    if (!pathname) return null;
    let best: string | null = null;
    const consider = (item: { href?: string; exact?: boolean }) => {
      if (!item?.href) return;
      const matches = item.exact
        ? pathname === item.href
        : pathname === item.href || pathname.startsWith(item.href + "/");
      if (matches && (!best || item.href.length > best.length)) best = item.href;
    };
    for (const block of activeNavBlocks) {
      if (block.kind === "group") block.items.forEach(consider);
      else consider(block);
    }
    return best;
  }, [activeNavBlocks, pathname]);

  const isItemActive = (item: { href: string; exact?: boolean }) => {
    if (!pathname || !item?.href) return false;
    return item.href === longestActiveHref;
  };

  const isItemAllowed = (item: { roles?: string[]; permission?: string }) => {
    if (loading && !summary) return true;
    if (!summary) return true;
    if (summary.roles.includes("super_admin")) return true;

    // Parent and Student roles belong in Portal, not Admin Dashboard modules
    const isOnlyPortalUser =
      summary.roles.length === 1 &&
      (summary.roles.includes("parent") || summary.roles.includes("student"));
    if (
      isOnlyPortalUser &&
      !item.roles?.includes("parent") &&
      !item.roles?.includes("student")
    ) {
      return false;
    }

    // If roles list is explicitly defined for this nav item, user MUST match at least one role
    if (item.roles && item.roles.length > 0) {
      const hasRole = item.roles.some((r) => summary.roles.includes(r));
      if (!hasRole) return false;
    }

    // If permission is defined, user MUST have that permission
    if (item.permission) {
      return hasPermission(item.permission);
    }

    return true;
  };

  // Automatically expand group that contains currently active route
  useEffect(() => {
    activeGroupBlocks.forEach((group) => {
      const hasActiveChild = group.items.some((item) => isItemActive(item));
      if (hasActiveChild) {
        setOpenGroups((prev) => ({ ...prev, [group.id]: true }));
      }
    });
  }, [pathname, activeGroupBlocks]);

  const toggleGroup = (groupId: string) => {
    setOpenGroups((prev) => ({
      ...prev,
      [groupId]: !prev[groupId],
    }));
  };

  const toggleAllGroups = (expand: boolean) => {
    const next: Record<string, boolean> = {};
    activeGroupBlocks.forEach((g) => {
      next[g.id] = expand;
    });
    setOpenGroups(next);
  };

  // Filter ordered blocks based on module blocks, search query and permissions
  const visibleBlocks = useMemo(() => {
    const q = normalizeBengaliSearchText(searchQuery);

    const matchesItemSearch = (item: NavSubItem, groupTitle?: string) => {
      if (!q) return true;
      const matchName = normalizeBengaliSearchText(item.name).includes(q);
      const matchSubtitle = item.subtitle
        ? normalizeBengaliSearchText(item.subtitle).includes(q)
        : false;
      const matchGroup = groupTitle ? normalizeBengaliSearchText(groupTitle).includes(q) : false;
      const matchBadge = item.badge
        ? normalizeBengaliSearchText(item.badge).includes(q)
        : false;
      const matchKeywords = item.keywords?.some((k: string) =>
        normalizeBengaliSearchText(k).includes(q)
      );
      return matchName || matchSubtitle || matchGroup || matchBadge || !!matchKeywords;
    };

    const result: Array<
      | NavItemBlock
      | (NavGroupBlock & {
          allowedItems: NavSubItem[];
          matchedItems: NavSubItem[];
          hasActiveChild: boolean;
        })
    > = [];

    for (const block of activeNavBlocks) {
      if (block.kind === "item") {
        // Module blocks apply to ALL users (including super_admin), evaluated before role/permission checks.
        if (isNavItemBlocked({ blockId: block.id, itemId: block.id, href: block.href })) {
          continue;
        }
        if (isItemAllowed(block) && matchesItemSearch(block)) {
          result.push(block);
        }
      } else {
        if (isNavItemBlocked({ blockId: block.id })) {
          continue;
        }
        const unblockedItems = block.items.filter(
          (item) => !isNavItemBlocked({ blockId: block.id, itemId: item.id, href: item.href })
        );
        const allowedItems = unblockedItems.filter(isItemAllowed);
        const matchedItems = allowedItems.filter((item) => matchesItemSearch(item, block.title));
        if (matchedItems.length > 0) {
          result.push({
            ...block,
            allowedItems,
            matchedItems,
            hasActiveChild: allowedItems.some((item) => isItemActive(item)),
          });
        }
      }
    }

    return result;
  }, [searchQuery, summary, loading, pathname, activeNavBlocks, blockedModules, isNavItemBlocked]);

  const isAllExpanded =
    activeGroupBlocks.length > 0 &&
    Object.keys(openGroups).length > 0 &&
    activeGroupBlocks.every((g) => openGroups[g.id]);

  const isCustomizerActive = pathname === "/dashboard/settings/menu-customizer";
  const showMenuCustomizerLink = !isNavItemBlocked({
    href: "/dashboard/settings/menu-customizer",
  });

  return (
    <nav className="p-3 space-y-2.5">
      {/* Customize Menu Link (Opens full-page organizer route) */}
      {showMenuCustomizerLink && (
        <SmartNavLink
          href="/dashboard/settings/menu-customizer"
          onClick={() => {
            if (onItemClick) onItemClick();
          }}
          data-testid="sidebar-menu-customizer-link"
          className={`w-full flex items-center justify-between px-3 py-2 border rounded-xl transition-all text-xs font-bold group shadow-sm active:scale-98 ${
            isCustomizerActive
              ? "bg-emerald-900/90 border-emerald-400 text-emerald-100 ring-1 ring-emerald-400/50"
              : "bg-gradient-to-r from-emerald-950/80 via-slate-900 to-slate-900 border-emerald-500/40 hover:border-emerald-400 text-emerald-300 hover:text-emerald-100"
          }`}
          title="মেনু টেনে টেনে সাজান অথবা একটিকে অন্যটির অধীনে সাব-মেনু করুন"
        >
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400 group-hover:rotate-45 transition-transform" />
            <span>মেনু সাজান ও ড্র্যাগ-ড্রপ</span>
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 font-semibold border border-emerald-500/30">
            কাস্টমাইজ
          </span>
        </SmartNavLink>
      )}

      {/* Quick Menu Search */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="মেনু খুঁজুন (যেমন: অ্যাসাইনমেন্ট, হিফজ...)"
          className="w-full pl-8 pr-7 py-2 bg-slate-800/90 border border-slate-700 rounded-lg text-xs text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 transition"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery("")}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Collapse / Expand All toggle (when not searching) */}
      {!searchQuery && (
        <div className="flex items-center justify-between px-1 text-[11px] text-slate-400">
          <span className="font-medium text-slate-400 flex items-center gap-1">
            <span>মেনু তালিকা</span>
            <span className="text-[10px] text-slate-400 font-mono">(Menu ↓ Sub-menu)</span>
          </span>
          <button
            type="button"
            onClick={() => toggleAllGroups(!isAllExpanded)}
            className="hover:text-emerald-400 transition flex items-center gap-1 cursor-pointer py-0.5"
          >
            {isAllExpanded ? (
              <>
                <FolderMinus className="w-3 h-3 text-slate-400" />
                <span>সব বন্ধ করুন</span>
              </>
            ) : (
              <>
                <FolderOpen className="w-3 h-3 text-slate-400" />
                <span>সব খুলুন</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Interleaved Ordered Blocks: Standalone Items & Collapsible Groups */}
      <div className="flex flex-col">
        {visibleBlocks.map((block, index) => {
          const divider =
            index < visibleBlocks.length - 1 ? (
              <div
                data-nav-block-divider="true"
                aria-hidden="true"
                className="my-[2.5px] mx-2 h-px bg-slate-300/20 shadow-[0_1px_2px_rgba(226,232,240,0.12)]"
              />
            ) : null;

          if (block.kind === "item") {
            const active = isItemActive(block);
            const Icon = block.icon;
            return (
              <Fragment key={block.id || block.href}>
                <SmartNavLink
                  href={block.href}
                  onClick={() => {
                    if (onItemClick) onItemClick();
                    if (block.href.includes("action=new")) {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(new CustomEvent("open-add-staff-modal"));
                      }
                    }
                  }}
                  className={`flex items-center space-x-3 px-3 py-2.5 rounded-xl text-xs font-bold transition-all duration-150 group ${
                    active
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "text-slate-200 hover:bg-slate-800/80 hover:text-white"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      active ? "text-white" : "text-emerald-400 group-hover:text-emerald-300"
                    }`}
                  />
                  <span className="flex-1 truncate">{block.name}</span>

                  {block.badge && (
                    <span
                      className={`text-[9px] font-bold px-1.5 py-0.5 rounded border leading-none shrink-0 ${
                        active
                          ? "bg-white/20 text-white border-white/30"
                          : block.badgeColor || "bg-slate-700 text-slate-300 border-slate-600"
                      }`}
                    >
                      {block.badge}
                    </span>
                  )}

                  {active && (
                    <span className="w-2 h-2 rounded-full bg-emerald-200 shadow-[0_0_8px_#a7f3d0] shrink-0" />
                  )}
                </SmartNavLink>
                {divider}
              </Fragment>
            );
          }

          const group = block;
          const isSearching = searchQuery.trim().length > 0;
          const isOpen = isSearching || !!openGroups[group.id];
          const hasActiveChild = group.hasActiveChild;
          const GroupIcon = group.icon;
          const openGroupsCount = Object.values(openGroups).filter(Boolean).length;
          const allowExpandedGroupPrefetch = !isSearching && openGroupsCount <= 3;

          return (
            <Fragment key={group.id}>
              <div
                className={`rounded-xl transition-all duration-150 ${
                  hasActiveChild
                    ? "bg-slate-800/50 border border-emerald-900/40"
                    : "hover:bg-slate-800/30 border border-transparent"
                }`}
              >
                {/* Parent Category Header Toggle Button */}
                <button
                  type="button"
                  onClick={() => toggleGroup(group.id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-all cursor-pointer select-none ${
                    hasActiveChild
                      ? "text-emerald-400 font-bold"
                      : "text-slate-200 hover:text-white font-semibold"
                  }`}
                >
                  <div className="flex items-center space-x-2.5 min-w-0">
                    <div
                      className={`p-1 rounded-md shrink-0 ${
                        hasActiveChild ? "bg-emerald-500/20 text-emerald-400" : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      <GroupIcon className="w-3.5 h-3.5" />
                    </div>
                    <span className="truncate">{group.title}</span>
                  </div>

                  <div className="flex items-center space-x-1.5 shrink-0 ml-2">
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-slate-800/90 text-slate-400 border border-slate-700/60">
                      {group.matchedItems.length}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${
                        isOpen ? "rotate-180 text-emerald-400" : ""
                      }`}
                    />
                  </div>
                </button>

                {/* Sub-menu items indented cleanly */}
                {isOpen && (
                  <div className="pl-3.5 pr-1.5 pb-2 pt-0.5 ml-3 border-l-2 border-slate-700/60 space-y-0.5">
                    {group.matchedItems.map((item: NavSubItem) => {
                      const active = isItemActive(item);
                      const SubIcon = item.icon;

                      return (
                        <SmartNavLink
                          key={item.id || item.href}
                          href={item.href}
                          eagerPrefetch={allowExpandedGroupPrefetch}
                          title={item.subtitle || item.name}
                          onClick={() => {
                            if (onItemClick) onItemClick();
                            if (item.href.includes("action=new")) {
                              if (typeof window !== "undefined") {
                                window.dispatchEvent(new CustomEvent("open-add-staff-modal"));
                              }
                            }
                          }}
                          className={`flex items-center space-x-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-all duration-150 group ${
                            active
                              ? "bg-emerald-600 text-white font-bold shadow-xs"
                              : "text-slate-300 hover:bg-slate-800 hover:text-white font-medium"
                          }`}
                        >
                          <SubIcon
                            className={`w-3.5 h-3.5 shrink-0 transition-colors ${
                              active
                                ? "text-white"
                                : "text-slate-400 group-hover:text-slate-200"
                            }`}
                          />
                          <div className="flex-1 min-w-0">
                            <span className="block truncate">{item.name}</span>
                            {item.subtitle && (
                              <span
                                className={`block text-[10px] leading-snug line-clamp-2 font-normal mt-0.5 ${
                                  active ? "text-emerald-100/90" : "text-slate-400 group-hover:text-slate-300"
                                }`}
                              >
                                {item.subtitle}
                              </span>
                            )}
                          </div>

                          {item.badge && (
                            <span
                              className={`text-[9px] font-bold px-1.5 py-0.5 rounded border leading-none ${
                                active
                                  ? "bg-white/20 text-white border-white/30"
                                  : item.badgeColor || "bg-slate-700 text-slate-300 border-slate-600"
                              }`}
                            >
                              {item.badge}
                            </span>
                          )}

                          {active && (
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-200 shadow-[0_0_8px_#a7f3d0] shrink-0" />
                          )}
                        </SmartNavLink>
                      );
                    })}
                  </div>
                )}
              </div>
              {divider}
            </Fragment>
          );
        })}
      </div>
    </nav>
  );
}
