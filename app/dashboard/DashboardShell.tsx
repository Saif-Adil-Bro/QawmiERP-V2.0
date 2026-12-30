"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import SmartNavLink from "@/components/common/SmartNavLink";
import { usePathname, useRouter } from "next/navigation";
import {
  Menu,
  X,
  LogOut,
  LayoutDashboard,
  Users,
  CheckSquare,
  BookOpen,
  Wallet,
  Shield,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Scale,
  Plus,
  Sparkles,
  GraduationCap,
  LayoutGrid,
  ArrowLeft,
  AlertTriangle,
} from "lucide-react";
import DashboardNav from "./DashboardNav";
import {
  clearOfflineAuthSession,
  reconcileOfflineTenantSession,
} from "@/lib/offline-auth";
import { logout } from "@/app/actions/auth";
import { SessionProvider } from "@/components/sessions/SessionContext";
import SessionSelector from "@/components/sessions/SessionSelector";
import ArchivedSessionBanner from "@/components/sessions/ArchivedSessionBanner";
import SubscriptionBanner from "@/components/subscription/SubscriptionBanner";
import type { DashboardSubscriptionBannerData } from "@/lib/subscription";
import { BranchProvider } from "@/components/branches/BranchContext";
import BranchSelector from "@/components/branches/BranchSelector";
import { PermissionProvider, usePermissions } from "@/components/permissions/PermissionContext";
import type {
  EffectivePermissionSummary,
  RoleDefinition,
  UserSecurityProfile,
} from "@/lib/permissions";
import { ModuleAccessProvider, useModuleAccess } from "@/components/permissions/ModuleAccessContext";
import ModuleBlockedNotice from "@/components/permissions/ModuleBlockedNotice";
import { findFirstAllowedRoute, MODULE_BLOCKED_PATH, normalizePathname } from "@/lib/module-access";
import GlobalNotificationBell from "@/components/notifications/GlobalNotificationBell";
import dynamic from "next/dynamic";
import { ThemeProvider } from "@/components/common/ThemeContext";
import { ThemeSwitcher } from "@/components/common/ThemeSwitcher";
import { ModeProvider, useAppMode, AppMode } from "@/components/mode/ModeContext";
import { ModeToggleSwitch } from "@/components/mode/ModeToggleSwitch";
import { HeaderMoreMenuDropdown } from "@/components/common/HeaderMoreMenuDropdown";
import {
  installGlobalSaveGuardListeners,
  hasUnsavedChangeGuards,
  releaseAllUnsavedChangeGuards,
} from "@/lib/save-guard";

const UniversalCommandPalette = dynamic(
  () => import("@/components/common/UniversalCommandPalette").then((m) => m.UniversalCommandPalette),
  { ssr: false }
);
const MobileActionSheet = dynamic(
  () => import("@/components/common/MobileActionSheet").then((m) => m.MobileActionSheet),
  { ssr: false }
);
const ExecutiveSummaryModal = dynamic(
  () => import("@/components/dashboard/ExecutiveSummaryModal").then((m) => m.ExecutiveSummaryModal),
  { ssr: false }
);
const ErpAiAssistant = dynamic(
  () => import("@/components/ai/ErpAiAssistant").then((m) => m.ErpAiAssistant),
  { ssr: false }
);
const WindowsStartScreen = dynamic(
  () => import("@/components/mode/WindowsStartScreen").then((m) => m.WindowsStartScreen),
  { ssr: false }
);

function HeaderUserProfile() {
  const { profile, summary, loading } = usePermissions();
  const roleNameMap: Record<string, string> = {
    super_admin: "সুপার অ্যাডমিন",
    admin: "অ্যাডমিন",
    muhtamim: "মুহতামিম",
    naib_muhtamim: "নায়েবে মুহতামিম",
    education_secretary: "শিক্ষা সচিব",
    exam_manager: "পরীক্ষা নিয়ন্ত্রক",
    teacher: "শিক্ষক",
    accountant: "হিসাবরক্ষক",
    hifz_teacher: "হিফজ উস্তাদ",
    hifz_supervisor: "হিফজ সুপারভাইজার",
    hostel_manager: "বোর্ডিং সুপার",
    library_manager: "গ্রন্থাগারিক",
    attendance_manager: "হাজিরা ইনচার্জ",
    hr_manager: "মানবসম্পদ ইনচার্জ",
    parent: "অভিভাবক",
    student: "শিক্ষার্থী",
    staff: "স্টাফ",
  };

  if (loading && !profile) {
    return (
      <div
        data-testid="header-user-chip-loading"
        aria-busy="true"
        className="flex items-center space-x-1.5 sm:space-x-2 bg-slate-50 border border-slate-200/80 rounded-xl p-1 sm:px-2.5 sm:py-1 dark:bg-slate-800 dark:border-slate-700 sepia-mode:bg-[#F5EFE6] sepia-mode:border-[#E8DFD1]"
      >
        <div className="w-7 h-7 sm:w-8 sm:h-8 bg-slate-200 dark:bg-slate-700 rounded-lg animate-pulse shrink-0" />
        <div className="hidden lg:flex flex-col gap-1 min-w-[72px]">
          <span className="h-3 w-20 rounded bg-slate-200 dark:bg-slate-700 animate-pulse" />
          <span className="h-2.5 w-14 rounded bg-slate-200/80 dark:bg-slate-700/80 animate-pulse" />
        </div>
      </div>
    );
  }

  const roleId = summary?.primaryRole || profile?.primaryRole || "";
  const displayName = profile?.fullName || "ব্যবহারকারী";
  const initialChar = displayName ? displayName.charAt(0) : "U";
  const roleLabel = roleId ? roleNameMap[roleId] || roleId : "";

  return (
    <div
      data-testid="header-user-chip"
      className="flex items-center space-x-1.5 sm:space-x-2 bg-slate-50 border border-slate-200/80 rounded-xl p-1 sm:px-2.5 sm:py-1 dark:bg-slate-800 dark:border-slate-700 sepia-mode:bg-[#F5EFE6] sepia-mode:border-[#E8DFD1]"
    >
      <div className="w-7 h-7 sm:w-8 sm:h-8 bg-emerald-600 text-white rounded-lg flex items-center justify-center font-bold text-xs shadow-xs shrink-0">
        {initialChar}
      </div>
      <div className="hidden lg:flex flex-col text-left text-xs min-w-0">
        <span className="font-bold text-slate-800 dark:text-slate-100 truncate max-w-[110px] leading-tight sepia-mode:text-[#2C1A0C]">
          {displayName}
        </span>
        {roleLabel && (
          <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold truncate leading-tight flex items-center gap-1">
            <Shield className="w-2.5 h-2.5 shrink-0" />
            {roleLabel}
          </span>
        )}
      </div>
    </div>
  );
}

function MobileBottomNav({
  pathname,
  setSidebarOpen,
  onOpenActionSheet,
}: {
  pathname: string;
  setSidebarOpen: (open: boolean) => void;
  onOpenActionSheet: () => void;
}) {
  const { summary, hasPermission } = usePermissions();
  const { isRouteBlocked } = useModuleAccess();
  const { mode, openStartMenu } = useAppMode();
  const roles = summary?.roles || [];
  const isParentOrStudent = roles.includes("parent") || roles.includes("student");
  const isTeacherOnly = roles.includes("teacher") && !roles.some((r) => ["super_admin", "muhtamim", "admin"].includes(r));

  let items = [
    { href: "/dashboard", label: "হোম", icon: LayoutDashboard, exact: true, show: true },
    { href: "/dashboard/students", label: "ছাত্র", icon: Users, show: !summary || hasPermission("student.view") },
    { href: "/dashboard/exams", label: "পরীক্ষা", icon: GraduationCap, show: !summary || hasPermission("exam.view") },
    { href: "/dashboard/attendance", label: "হাজিরা", icon: CheckSquare, show: !summary || hasPermission("attendance.view") },
    { href: "/dashboard/accounting", label: "হিসাব", icon: Wallet, show: (!summary || hasPermission("finance.view") || hasPermission("fee.view")) && !isParentOrStudent },
  ];

  if (isParentOrStudent) {
    items = [
      { href: "/portal", label: "পোর্টাল", icon: LayoutDashboard, exact: true, show: true },
      { href: "/portal/attendance", label: "হাজিরা", icon: CheckSquare, show: true },
      { href: "/portal/exams", label: "পরীক্ষা", icon: GraduationCap, show: true },
      { href: "/portal/fees", label: "ফি সমূহ", icon: Wallet, show: true },
      { href: "/portal/certificates", label: "সনদপত্র", icon: BookOpen, show: true },
    ];
  } else if (isTeacherOnly) {
    items = [
      { href: "/teacher-portal", label: "পোর্টাল", icon: LayoutDashboard, exact: true, show: true },
      { href: "/dashboard/students", label: "ছাত্র", icon: Users, show: hasPermission("student.view") },
      { href: "/dashboard/exams", label: "পরীক্ষা", icon: GraduationCap, show: hasPermission("exam.view") },
      { href: "/dashboard/attendance", label: "হাজিরা", icon: CheckSquare, show: hasPermission("attendance.view") },
      { href: "/dashboard/hifz", label: "হিফজ", icon: BookOpen, show: hasPermission("hifz.view") },
    ];
  }

  const visibleItems = items.filter((i) => i.show && !isRouteBlocked(i.href));

  return (
    <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 px-1.5 py-1 flex items-center justify-between shadow-lg print:hidden dark:bg-slate-900/95 dark:border-slate-800 sepia-mode:bg-[#FCF8F2]/95 sepia-mode:border-[#E8DFD1]">
      {/* Left 3 items */}
      <div className="flex items-center justify-around flex-1">
        {visibleItems.slice(0, 3).map((item) => {
          const active = item.exact
            ? pathname === item.href
            : pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;

          return (
            <SmartNavLink
              key={item.href}
              href={item.href}
              className={`flex flex-col items-center justify-center py-1 px-1.5 sm:px-2.5 rounded-xl transition-all ${
                active
                  ? "text-emerald-700 dark:text-emerald-400 font-bold scale-105"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 font-medium"
              }`}
            >
              <div
                className={`p-1 rounded-lg ${
                  active ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400" : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <span className="text-[9px] sm:text-[10px] leading-tight mt-0.5">{item.label}</span>
            </SmartNavLink>
          );
        })}
      </div>

      {/* Center Floating Action Center Button */}
      <div className="flex flex-col items-center justify-center px-1">
        <button
          type="button"
          onClick={onOpenActionSheet}
          className="flex flex-col items-center justify-center -mt-5 group"
          title="কুইক অ্যাকশন সেন্টার"
          aria-label="Quick Action Center"
        >
          <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-lg hover:bg-emerald-700 active:scale-95 transition-all border-2 border-white dark:border-slate-900 group-hover:scale-105 shadow-emerald-600/30">
            <Plus className="w-5 h-5 sm:w-6 sm:h-6" />
          </div>
          <span className="text-[9px] sm:text-[10px] font-bold text-emerald-700 dark:text-emerald-400 leading-tight mt-0.5">
            অ্যাকশন
          </span>
        </button>
      </div>

      {/* Right 3 items (2 data items + 1 All Menus drawer) */}
      <div className="flex items-center justify-around flex-1">
        {visibleItems.slice(3).map((item) => {
          const active = item.exact
            ? pathname === item.href
            : pathname === item.href || pathname.startsWith(item.href + "/");
          const Icon = item.icon;

          return (
            <SmartNavLink
              key={item.href}
              href={item.href}
              className={`flex flex-col items-center justify-center py-1 px-1.5 sm:px-2.5 rounded-xl transition-all ${
                active
                  ? "text-emerald-700 dark:text-emerald-400 font-bold scale-105"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 font-medium"
              }`}
            >
              <div
                className={`p-1 rounded-lg ${
                  active ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400" : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <Icon className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <span className="text-[9px] sm:text-[10px] leading-tight mt-0.5">{item.label}</span>
            </SmartNavLink>
          );
        })}

        {/* All Menus */}
        <button
          type="button"
          onClick={() => {
            if (mode === "basic") {
              openStartMenu();
            } else {
              setSidebarOpen(true);
            }
          }}
          className="flex flex-col items-center justify-center py-1 px-1.5 sm:px-2.5 rounded-xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 font-medium cursor-pointer"
        >
          <div className="p-1 rounded-lg text-slate-500 dark:text-slate-400">
            {mode === "basic" ? (
              <LayoutGrid className="w-4 h-4 sm:w-5 sm:h-5 text-amber-500" />
            ) : (
              <Menu className="w-4 h-4 sm:w-5 sm:h-5" />
            )}
          </div>
          <span className="text-[9px] sm:text-[10px] leading-tight mt-0.5">
            {mode === "basic" ? "স্টার্ট" : "মেনু"}
          </span>
        </button>
      </div>
    </nav>
  );
}

function DashboardShellContent({
  children,
  subscriptionBanner,
}: {
  children: React.ReactNode;
  subscriptionBanner?: DashboardSubscriptionBannerData | null;
}) {
  const { mode, isStartMenuOpen, toggleStartMenu, openStartMenu } = useAppMode();
  const { summary, profile } = usePermissions();
  const { blockedModules, isRouteBlocked } = useModuleAccess();
  const isBasic = mode === "basic";

  useEffect(() => {
    if (profile?.madrasaId && profile?.userId) {
      void reconcileOfflineTenantSession({
        madrasaId: profile.madrasaId,
        userId: profile.userId,
      });
    }
  }, [profile?.madrasaId, profile?.userId]);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [loggingOut, setLoggingOut] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [mobileActionSheetOpen, setMobileActionSheetOpen] = useState(false);
  const [executiveSummaryOpen, setExecutiveSummaryOpen] = useState(false);
  const [pendingNavHref, setPendingNavHref] = useState<string | null>(null);
  const stayButtonRef = useRef<HTMLButtonElement | null>(null);
  const pathname = usePathname();
  const router = useRouter();

  const normalizedPathname = normalizePathname(pathname);
  const isCurrentRouteBlocked =
    blockedModules.length > 0 &&
    normalizedPathname !== MODULE_BLOCKED_PATH &&
    isRouteBlocked(normalizedPathname);
  const firstAllowedHref =
    blockedModules.length > 0
      ? findFirstAllowedRoute(
          blockedModules,
          summary
            ? { roles: summary.roles, permissions: summary.effectivePermissions }
            : undefined
        )
      : "/dashboard";

  useEffect(() => {
    if (isCurrentRouteBlocked && normalizedPathname === "/dashboard" && firstAllowedHref) {
      router.replace(firstAllowedHref);
    }
  }, [isCurrentRouteBlocked, normalizedPathname, firstAllowedHref, router]);

  const handleLogout = async () => {
    try {
      setLoggingOut(true);
      try { await clearOfflineAuthSession(); } finally { await logout(); }
    } catch (e) {
      console.error(e);
      setLoggingOut(false);
    }
  };

  // Global beforeunload save guard listener mounted at layout shell level
  useEffect(() => {
    return installGlobalSaveGuardListeners();
  }, []);

  // Central in-app navigation guard for unsaved form changes (FOLLOWUP54).
  // Attached on `document` in capture phase so window-level specialized handlers
  // (e.g. subject assignment pages) run first and never double-prompt.
  useEffect(() => {
    const handleInternalLinkClick = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!hasUnsavedChangeGuards()) return;

      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;

      const rawHref = (anchor.getAttribute("href") || "").trim();
      if (
        !rawHref ||
        rawHref.startsWith("#") ||
        rawHref.startsWith("javascript:") ||
        rawHref.startsWith("mailto:") ||
        rawHref.startsWith("tel:")
      ) {
        return;
      }
      if (anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;

      try {
        const resolved = new URL(anchor.href, window.location.href);
        if (resolved.origin !== window.location.origin) return;
        if (
          resolved.pathname === window.location.pathname &&
          resolved.search === window.location.search
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setPendingNavHref(`${resolved.pathname}${resolved.search}${resolved.hash}`);
      } catch {
        // Ignore malformed URLs
      }
    };

    document.addEventListener("click", handleInternalLinkClick, { capture: true });
    return () => {
      document.removeEventListener("click", handleInternalLinkClick, { capture: true });
    };
  }, []);

  // Default focus on "থাকুন" (Stay) when the unsaved-changes modal opens
  useEffect(() => {
    if (pendingNavHref) {
      stayButtonRef.current?.focus();
    }
  }, [pendingNavHref]);

  const handleConfirmLeavePage = () => {
    const targetHref = pendingNavHref;
    setPendingNavHref(null);
    releaseAllUnsavedChangeGuards();
    if (targetHref) {
      router.push(targetHref);
    }
  };

  // Global Keyboard listener for Ctrl+K / Cmd+K
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  // Load saved preference for desktop sidebar
  useEffect(() => {
    try {
      const saved = localStorage.getItem("qawmi_desktop_sidebar");
      if (saved !== null) {
        setDesktopSidebarOpen(saved === "true");
      }
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  const toggleDesktopSidebar = () => {
    setDesktopSidebarOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("qawmi_desktop_sidebar", String(next));
      } catch {
        // Ignore localStorage errors
      }
      return next;
    });
  };

  // Automatically close mobile sidebar on route change
  useEffect(() => {
    setSidebarOpen(false);
    setPendingNavHref(null);
  }, [pathname]);

  return (
    <>
      {/* Unsaved-changes in-app navigation confirm modal */}
      {pendingNavHref && (
        <div
          className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-nav-modal-title"
        >
          <div className="bg-white dark:bg-slate-900 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-2xl border border-slate-200 dark:border-slate-700">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3
                  id="unsaved-nav-modal-title"
                  className="text-base font-bold text-slate-900 dark:text-white"
                >
                  অসংরক্ষিত পরিবর্তন
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  অসংরক্ষিত পরিবর্তন রয়েছে — সেভ না করে পেজ ছাড়লে লেখা হারিয়ে যাবে।
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                ref={stayButtonRef}
                type="button"
                onClick={() => setPendingNavHref(null)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-700 text-white text-sm font-bold cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                থাকুন
              </button>
              <button
                type="button"
                onClick={handleConfirmLeavePage}
                className="px-4 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300 text-sm font-bold cursor-pointer"
              >
                পেজ ছাড়ুন
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Universal Modals */}
      <UniversalCommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onOpenExecutiveSummary={() => setExecutiveSummaryOpen(true)}
      />
      <MobileActionSheet
        isOpen={mobileActionSheetOpen}
        onClose={() => setMobileActionSheetOpen(false)}
        onOpenSearch={() => setCommandPaletteOpen(true)}
        onOpenExecutiveSummary={() => setExecutiveSummaryOpen(true)}
      />
      <ExecutiveSummaryModal
        isOpen={executiveSummaryOpen}
        onClose={() => setExecutiveSummaryOpen(false)}
      />
      {/* Windows 10 Start Menu Full Floating Screen Overlay */}
      <WindowsStartScreen />

      {/* Fixed screen wrapper: h-screen overflow-hidden ensures fixed viewport on big screens */}
      <div className="flex h-screen w-full bg-slate-50 print:bg-white print:h-auto overflow-hidden dark:bg-slate-950 sepia-mode:bg-[#F6F0E4]">
        {/* Mobile Backdrop Overlay (only in advanced mode when sidebar is open) */}
        {!isBasic && sidebarOpen && (
          <div
            className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-xs lg:hidden transition-opacity"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Sidebar Drawer: Entirely hidden in Basic Mode */}
        {!isBasic && (
          <aside
            className={`fixed inset-y-0 left-0 z-50 w-72 sm:w-80 bg-slate-900 text-slate-300 flex flex-col transition-all duration-200 ease-in-out print:hidden shrink-0 select-none dark:bg-slate-950 dark:border-r dark:border-slate-800 ${
              sidebarOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
            } ${
              desktopSidebarOpen
                ? "lg:static lg:translate-x-0 lg:w-80"
                : "lg:hidden"
            }`}
          >
            {/* Sidebar Brand Header */}
            <div className="p-4 sm:p-5 border-b border-slate-800 shrink-0 flex items-center justify-between">
              <div>
                <h2 className="text-xl font-black text-white tracking-tight flex items-center gap-2">
                  <span className="bg-emerald-600 text-white p-1 rounded-lg text-sm font-black">Q</span>
                  <span>QawmiERP</span>
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5 font-medium">মাদরাসা ম্যানেজমেন্ট সিস্টেম</p>
              </div>

              <div className="flex items-center gap-1">
                {/* Desktop Collapse Toggle */}
                <button
                  type="button"
                  onClick={toggleDesktopSidebar}
                  className="hidden lg:flex p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
                  title="সাইডবার লুকান (Hide Sidebar)"
                  aria-label="Collapse sidebar"
                >
                  <PanelLeftClose className="w-5 h-5" />
                </button>

                {/* Mobile Close Button */}
                <button
                  type="button"
                  onClick={() => setSidebarOpen(false)}
                  className="lg:hidden p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition"
                  aria-label="Close menu"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Dynamic Nav Menu with Independent Scroll */}
            <div className="flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden [&::-webkit-scrollbar]:w-0">
              <DashboardNav />
            </div>

            {/* Logout Button */}
            <div className="p-3.5 sm:p-4 border-t border-slate-800 shrink-0">
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="w-full flex items-center space-x-3 px-4 py-2.5 rounded-xl hover:bg-slate-800 text-rose-400 hover:text-rose-300 transition text-xs sm:text-sm font-semibold cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-4 h-4 sm:w-5 sm:h-5" />
                <span>{loggingOut ? "লগআউট হচ্ছে..." : "লগআউট"}</span>
              </button>
            </div>
          </aside>
        )}

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden print:overflow-visible">
          {/* Top Fixed Responsive Header */}
          <header className="h-16 bg-white/95 backdrop-blur-xs border-b border-slate-200/80 flex items-center justify-between px-2.5 sm:px-4 lg:px-6 print:hidden shrink-0 gap-1.5 sm:gap-3 z-20 dark:bg-slate-900/95 dark:border-slate-800 sepia-mode:bg-[#FCF8F2]/95 sepia-mode:border-[#E8DFD1]">
            {/* Left Header Controls */}
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
              {isBasic ? (
                /* In Basic Mode (সহজ মোড), show brand link, Windows 10 Start Menu floating trigger, and Back to Dashboard button */
                <div className="flex items-center gap-1 sm:gap-2 min-w-0">
                  <Link
                    href="/dashboard"
                    className="flex items-center gap-2 shrink-0 group"
                    title="মূল ড্যাশবোর্ড"
                  >
                    <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black text-xs sm:text-sm shadow-xs shrink-0 group-hover:scale-105 transition-transform">
                      Q
                    </div>
                    <span className="font-black text-slate-900 dark:text-white text-base hidden md:inline tracking-tight group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                      QawmiERP
                    </span>
                  </Link>

                  {/* Windows 10 Start Menu Launcher Button */}
                  <button
                    type="button"
                    onClick={toggleStartMenu}
                    className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1.5 rounded-xl text-[11px] sm:text-xs font-black transition-all duration-150 shadow-xs cursor-pointer border shrink-0 ${
                      isStartMenuOpen
                        ? "bg-rose-600 hover:bg-rose-700 text-white border-rose-500 shadow-rose-600/25"
                        : "bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white border-amber-400/80 shadow-amber-500/20 active:scale-95"
                    }`}
                    title="সহজ মোড স্টার্ট মেনু ফুল স্ক্রিন অন/অফ করুন"
                  >
                    {isStartMenuOpen ? (
                      <>
                        <X className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">মেনু বন্ধ</span>
                        <span className="sm:hidden">বন্ধ</span>
                      </>
                    ) : (
                      <>
                        <LayoutGrid className="w-3.5 h-3.5 animate-pulse" />
                        <span className="hidden sm:inline">স্টার্ট মেনু</span>
                        <span className="sm:hidden">স্টার্ট</span>
                      </>
                    )}
                  </button>

                  {/* Back to Dashboard Button in Basic Mode (Always available when on any inner page) */}
                  {pathname !== "/dashboard" ? (
                    <Link
                      href="/dashboard"
                      className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-all duration-150 shrink-0 cursor-pointer active:scale-95 border border-emerald-500/30"
                      title="মূল ড্যাশবোর্ডে ফিরে যান"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">ড্যাশবোর্ডে ফিরুন</span>
                    </Link>
                  ) : (
                    <Link
                      href="/dashboard"
                      className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors shrink-0"
                      title="ড্যাশবোর্ড হোম"
                    >
                      <LayoutDashboard className="w-3.5 h-3.5" />
                      <span>হোম</span>
                    </Link>
                  )}
                </div>
              ) : (
                /* Advanced Mode: Sidebar toggle and search */
                <>
                  {/* Mobile Hamburger Toggle */}
                  <button
                    type="button"
                    onClick={() => setSidebarOpen(true)}
                    className="lg:hidden p-2 text-slate-700 hover:bg-slate-100 rounded-xl transition border border-slate-200 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                    aria-label="Open menu"
                  >
                    <Menu className="w-5 h-5" />
                  </button>

                  {/* Desktop Expand Button when sidebar is collapsed */}
                  {!desktopSidebarOpen && (
                    <button
                      type="button"
                      onClick={toggleDesktopSidebar}
                      className="hidden lg:flex items-center gap-1.5 p-2 text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition border border-slate-200 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                      title="সাইডবার খুলুন (Open Sidebar)"
                      aria-label="Expand sidebar"
                    >
                      <PanelLeftOpen className="w-5 h-5 text-emerald-600" />
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">মেনু</span>
                    </button>
                  )}
                </>
              )}

            </div>

            {/* Center Flexible Search Bar (Never overlaps, adjusts smoothly to available space) */}
            <div className="flex-1 max-w-xs lg:max-w-sm xl:max-w-md min-w-0 mx-2 hidden md:block">
              <button
                type="button"
                onClick={() => setCommandPaletteOpen(true)}
                className="w-full flex items-center justify-between px-3 py-1.5 bg-slate-100/90 hover:bg-slate-200/80 text-slate-600 rounded-xl text-xs font-medium transition border border-slate-200/80 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700 sepia-mode:bg-[#F5EFE6] sepia-mode:border-[#E8DFD1] sepia-mode:text-[#5A3825] cursor-pointer shadow-2xs group"
                title="কমান্ড প্যালেট ও অনুসন্ধান (Ctrl + K)"
              >
                <div className="flex items-center gap-2 min-w-0 truncate">
                  <Search className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="truncate">খুঁজুন বা কমান্ড দিন...</span>
                </div>
                <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-bold text-slate-500 bg-white dark:bg-slate-900 rounded border border-slate-300 dark:border-slate-700 shrink-0 ml-2">
                  Ctrl + K
                </kbd>
              </button>
            </div>

            {/* Right Header Controls */}
            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 ml-auto">
              {/* Basic / Advanced Mode Switcher */}
              <ModeToggleSwitch />

              {/* Desktop Full Controls (Visible on 2XL+ screens) */}
              <div className="hidden 2xl:flex items-center gap-2 shrink-0">
                {/* Executive Summary Button */}
                <button
                  type="button"
                  onClick={() => setExecutiveSummaryOpen(true)}
                  className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl text-xs font-bold transition shadow-2xs dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 sepia-mode:bg-[#EFE6D8] sepia-mode:border-[#D5C9B3] sepia-mode:text-[#451A03] shrink-0 cursor-pointer"
                  title="এক ক্লিকে মাদরাসার সার্বিক মাসিক নির্বাহী সামারি"
                >
                  <Scale className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-amber-700 dark:text-amber-400" />
                  <span>নির্বাহী সামারি</span>
                </button>

                {/* Islamic Theme Switcher */}
                <ThemeSwitcher />

                {/* Global Academic Session Selector */}
                <SessionSelector />
              </div>

              {/* 3-Dot More Dropdown (Visible on screens below 2XL to keep header uncluttered) */}
              <div className="2xl:hidden">
                <HeaderMoreMenuDropdown
                  onOpenExecutiveSummary={() => setExecutiveSummaryOpen(true)}
                  onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                />
              </div>

              {/* Branch Switcher (Visible on all desktop/tablet widths) */}
              <BranchSelector />

              {/* Notification Bell (Positioned on the side right before User Profile) */}
              <GlobalNotificationBell />

              {/* User Profile (Always on the far right on desktop) */}
              <div className="hidden sm:block">
                <HeaderUserProfile />
              </div>
            </div>
          </header>

          {/* Archived Session Notice Banner */}
          <ArchivedSessionBanner />

          {/* Subscription / Trial Notice Banner (Admin Roles Only — Spec §4.1) */}
          <SubscriptionBanner banner={subscriptionBanner} />

          {/* Page Content: Dedicated smooth scrolling main viewport (full-bleed for Messenger page) */}
          <main
            className={
              normalizedPathname === "/dashboard/communication/messages"
                ? "flex-1 flex flex-col w-full overflow-hidden p-0 print:p-0 print:overflow-visible"
                : "flex-1 w-full overflow-y-auto p-4 sm:p-6 lg:p-8 pb-24 lg:pb-8 print:p-0 print:overflow-visible"
            }
          >
            {isCurrentRouteBlocked ? (
              normalizedPathname === "/dashboard" && firstAllowedHref ? (
                <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-500">
                  অনুমোদিত মডিউলে নিয়ে যাওয়া হচ্ছে...
                </div>
              ) : (
                <ModuleBlockedNotice firstAllowedHref={firstAllowedHref} />
              )
            ) : (
              children
            )}
          </main>

          {/* Mobile Bottom Navigation Bar */}
          <MobileBottomNav
            pathname={pathname}
            setSidebarOpen={setSidebarOpen}
            onOpenActionSheet={() => setMobileActionSheetOpen(true)}
          />
        </div>
      </div>
      <ErpAiAssistant />
    </>
  );
}

export default function DashboardShell({
  children,
  initialMode = "advanced",
  blockedModules = [],
  initialSummary = null,
  initialProfile = null,
  initialRoles,
  subscriptionBanner = null,
}: {
  children: React.ReactNode;
  initialMode?: AppMode;
  blockedModules?: string[];
  initialSummary?: EffectivePermissionSummary | null;
  initialProfile?: UserSecurityProfile | null;
  initialRoles?: RoleDefinition[];
  subscriptionBanner?: DashboardSubscriptionBannerData | null;
}) {
  return (
    <ModeProvider initialMode={initialMode}>
      <PermissionProvider
        initialSummary={initialSummary}
        initialProfile={initialProfile}
        initialRoles={initialRoles}
      >
        <ModuleAccessProvider blockedModules={blockedModules}>
          <SessionProvider>
            <BranchProvider>
              <DashboardShellContent subscriptionBanner={subscriptionBanner}>
                {children}
              </DashboardShellContent>
            </BranchProvider>
          </SessionProvider>
        </ModuleAccessProvider>
      </PermissionProvider>
    </ModeProvider>
  );
}

