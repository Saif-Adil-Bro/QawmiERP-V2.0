"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import {
  Bell,
  CheckCheck,
  Calendar,
  MessageSquare,
  UserPlus,
  AlertCircle,
  Clock,
  RotateCw,
  ExternalLink,
  ChevronRight,
  ShieldAlert,
  Info,
  Wallet,
  BookOpen,
  Package,
  Layers,
} from "lucide-react";
import {
  getGlobalNotifications,
  getUnreadNotificationCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  GlobalNotificationItem,
  NotificationStats,
  NotificationCategory,
} from "@/app/actions/notifications";
import { toBanglaNumber } from "@/lib/numberToBangla";
import { sendNativeStatusBarNotification } from "@/lib/nativeNotifications";

type PortalScopeKey = "teacher" | "student" | "admin";

export const NOTIFICATION_POLL_INTERVAL_MS = 600_000; // 600 seconds (10 minutes)

const sharedNotificationsPromises: Partial<Record<PortalScopeKey, ReturnType<typeof getGlobalNotifications> | null>> = {};
const sharedNotificationsCaches: Partial<Record<PortalScopeKey, {
  at: number;
  data: Awaited<ReturnType<typeof getGlobalNotifications>>;
} | null>> = {};

const sharedUnreadCountPromises: Partial<Record<PortalScopeKey, ReturnType<typeof getUnreadNotificationCount> | null>> = {};
const sharedUnreadCountCaches: Partial<Record<PortalScopeKey, {
  at: number;
  data: Awaited<ReturnType<typeof getUnreadNotificationCount>>;
} | null>> = {};

async function fetchGlobalNotificationsDeduped(scopeKey: PortalScopeKey, force = false) {
  const cached = sharedNotificationsCaches[scopeKey];
  if (!force && cached && Date.now() - cached.at < 25000) {
    return cached.data;
  }
  if (!sharedNotificationsPromises[scopeKey]) {
    sharedNotificationsPromises[scopeKey] = getGlobalNotifications(45)
      .then((res) => {
        sharedNotificationsCaches[scopeKey] = { at: Date.now(), data: res };
        return res;
      })
      .finally(() => {
        sharedNotificationsPromises[scopeKey] = null;
      });
  }
  return sharedNotificationsPromises[scopeKey]!;
}

async function fetchUnreadCountDeduped(scopeKey: PortalScopeKey, force = false) {
  const cached = sharedUnreadCountCaches[scopeKey];
  if (!force && cached && Date.now() - cached.at < 25000) {
    return cached.data;
  }
  if (!sharedUnreadCountPromises[scopeKey]) {
    sharedUnreadCountPromises[scopeKey] = getUnreadNotificationCount()
      .then((res) => {
        sharedUnreadCountCaches[scopeKey] = { at: Date.now(), data: res };
        return res;
      })
      .finally(() => {
        sharedUnreadCountPromises[scopeKey] = null;
      });
  }
  return sharedUnreadCountPromises[scopeKey]!;
}

function updateCachedNotificationsReadState(scopeKey: PortalScopeKey, readSet: Set<string>) {
  const cached = sharedNotificationsCaches[scopeKey];
  if (cached && cached.data) {
    const nextNotifications = (cached.data.notifications || []).map((n) =>
      readSet.has(n.id) ? { ...n, isRead: true, status: (n.status === "UNREAD" ? "READ" : n.status) as any } : n
    );
    const unread = nextNotifications.filter((n) => !readSet.has(n.id) && (n.status === "PENDING" || n.status === "UNREAD")).length;
    sharedNotificationsCaches[scopeKey] = {
      at: Date.now(),
      data: {
        ...cached.data,
        notifications: nextNotifications,
        readIds: Array.from(readSet),
        stats: {
          ...cached.data.stats,
          unread,
        },
      },
    };
  }
  const countCached = sharedUnreadCountCaches[scopeKey];
  if (countCached && countCached.data) {
    const remainingIds = (countCached.data.unreadIds || []).filter((id) => !readSet.has(id));
    sharedUnreadCountCaches[scopeKey] = {
      at: Date.now(),
      data: {
        unread: remainingIds.length,
        unreadIds: remainingIds,
        readIds: Array.from(readSet),
      },
    };
  }
}

export default function GlobalNotificationBell() {
  const router = useRouter();
  const pathname = usePathname();
  const isTeacherPortal = pathname?.startsWith("/teacher-portal") ?? false;
  const isStudentPortal = pathname?.startsWith("/portal") ?? false;
  const portalScope: PortalScopeKey = isTeacherPortal ? "teacher" : isStudentPortal ? "student" : "admin";

  const resolveSafeLink = (link?: string) => {
    if (isTeacherPortal) return "/teacher-portal/notices";
    if (isStudentPortal) return "/portal/notices";
    return link || "/dashboard/notifications";
  };
  const [isOpen, setIsOpen] = useState(false);
  const isOpenRef = useRef(false);
  isOpenRef.current = isOpen;
  const [loading, setLoading] = useState(false);
  const [hasLoadedFullList, setHasLoadedFullList] = useState(false);
  const [lightweightUnreadIds, setLightweightUnreadIds] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<"ALL" | NotificationCategory>("ALL");
  const [notifications, setNotifications] = useState<GlobalNotificationItem[]>([]);
  const [stats, setStats] = useState<NotificationStats>({
    total: 0,
    unread: 0,
    pendingLeaves: 0,
    pendingComplaints: 0,
    pendingAdmissions: 0,
    pendingPayments: 0,
    pendingDonations: 0,
    pendingAlerts: 0,
  });
  const [readIds, setReadIds] = useState<Set<string>>(new Set());
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Load read notification IDs from localStorage as initial fallback & sync across instances
  useEffect(() => {
    try {
      const stored = localStorage.getItem("qawmi_read_notification_ids");
      if (stored) {
        setReadIds(new Set(JSON.parse(stored)));
      }
    } catch {
      // ignore
    }

    const onSyncRead = (e: Event) => {
      const detail = (e as CustomEvent<{ readIds?: string[] }>).detail;
      if (detail?.readIds && Array.isArray(detail.readIds)) {
        setReadIds(new Set(detail.readIds));
      }
    };
    window.addEventListener("qawmi-notifications-read", onSyncRead);
    return () => window.removeEventListener("qawmi-notifications-read", onSyncRead);
  }, []);

  const hasInitializedPollRef = useRef(false);
  const pushedStatusBarIdsRef = useRef<Set<string>>(new Set());

  // Lightweight unread count poll used while dropdown is closed
  const loadUnreadCount = async (force = false) => {
    try {
      const res = await fetchUnreadCountDeduped(portalScope, force);
      if (!res) return;
      let localStoredIds: string[] = [];
      try {
        const raw = localStorage.getItem("qawmi_read_notification_ids");
        if (raw) localStoredIds = JSON.parse(raw);
      } catch {}
      const mergedReadSet = new Set<string>([
        ...(Array.isArray(res.readIds) ? res.readIds : []),
        ...Array.from(readIds),
        ...localStoredIds,
      ]);
      const nextUnreadIds = Array.isArray(res.unreadIds) ? res.unreadIds : [];
      setLightweightUnreadIds(nextUnreadIds);
      setReadIds(mergedReadSet);
      try {
        localStorage.setItem("qawmi_read_notification_ids", JSON.stringify(Array.from(mergedReadSet)));
      } catch {}
    } catch (err) {
      console.warn("Failed to load unread notification count:", err);
    }
  };

  // Full aggregation fetch — triggered when dropdown is opened or refreshed
  const loadNotifications = async (force = false) => {
    try {
      setLoading(true);
      const res = await fetchGlobalNotificationsDeduped(portalScope, force);
      if (res && res.notifications) {
        let localStoredIds: string[] = [];
        try {
          const raw = localStorage.getItem("qawmi_read_notification_ids");
          if (raw) localStoredIds = JSON.parse(raw);
        } catch {}
        const mergedReadSet = new Set<string>([
          ...(Array.isArray(res.readIds) ? res.readIds : []),
          ...Array.from(readIds),
          ...localStoredIds,
        ]);

        if (!hasInitializedPollRef.current) {
          res.notifications.forEach((n) => pushedStatusBarIdsRef.current.add(n.id));
          hasInitializedPollRef.current = true;
        } else {
          const newlyArrived = res.notifications.filter(
            (n) =>
              !pushedStatusBarIdsRef.current.has(n.id) &&
              !mergedReadSet.has(n.id) &&
              n.status !== "READ" &&
              !n.isRead
          );
          for (const item of newlyArrived.slice(0, 3)) {
            pushedStatusBarIdsRef.current.add(item.id);
            sendNativeStatusBarNotification({
              title: item.title,
              body: item.description,
              route: resolveSafeLink(item.link),
            }).catch(() => {});
          }
        }

        const unreadListIds = res.notifications
          .filter(
            (n) =>
              !mergedReadSet.has(n.id) &&
              !n.isRead &&
              (n.status === "PENDING" || n.status === "UNREAD")
          )
          .map((n) => n.id);

        setNotifications(res.notifications);
        setLightweightUnreadIds(unreadListIds);
        setHasLoadedFullList(true);
        setStats(res.stats);
        setReadIds(mergedReadSet);
        sharedUnreadCountCaches[portalScope] = {
          at: Date.now(),
          data: {
            unread: unreadListIds.length,
            unreadIds: unreadListIds,
            readIds: Array.from(mergedReadSet),
          },
        };
        try {
          localStorage.setItem("qawmi_read_notification_ids", JSON.stringify(Array.from(mergedReadSet)));
        } catch {}
      }
    } catch (err) {
      console.warn("Failed to load notifications:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const initialTimer = setTimeout(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        if (isOpenRef.current) {
          loadNotifications(false);
        } else {
          loadUnreadCount(false);
        }
      }
    }, 4000);

    // Poll every 600 seconds only when tab/app is visible; lightweight unread-count path while closed
    const interval = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        if (isOpenRef.current) {
          loadNotifications(false);
        } else {
          loadUnreadCount(false);
        }
      }
    }, NOTIFICATION_POLL_INTERVAL_MS);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [portalScope]);

  // Close dropdown on outside click or escape
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  // Compute unread count considering persistent readIds
  const effectiveUnreadCount = hasLoadedFullList
    ? notifications.filter((n) => {
        if (readIds.has(n.id) || n.isRead || n.status === "READ" || n.status === "RESOLVED") return false;
        return n.status === "PENDING" || n.status === "UNREAD";
      }).length
    : lightweightUnreadIds.filter((id) => !readIds.has(id)).length;

  const broadcastReadIds = (nextSet: Set<string>) => {
    const arr = Array.from(nextSet);
    setReadIds(nextSet);
    updateCachedNotificationsReadState(portalScope, nextSet);
    try {
      localStorage.setItem("qawmi_read_notification_ids", JSON.stringify(arr));
      window.dispatchEvent(new CustomEvent("qawmi-notifications-read", { detail: { readIds: arr } }));
    } catch {}
  };

  const handleMarkAllAsRead = async () => {
    const prevReadIds = new Set(readIds);
    const targetIds = (activeTab === "ALL" ? notifications : filteredItems).map((n) => n.id);
    if (targetIds.length === 0) return;

    const nextIds = new Set([...Array.from(readIds), ...targetIds]);
    broadcastReadIds(nextIds);

    // Persist to database
    try {
      const res = await markAllNotificationsAsRead(
        activeTab === "ALL" ? undefined : activeTab,
        targetIds
      );
      if (res.success && res.readIds) {
        const merged = new Set([...Array.from(nextIds), ...res.readIds]);
        broadcastReadIds(merged);
      } else if (!res.success) {
        console.error("Failed to persist mark all as read:", res.error);
      }
    } catch (err) {
      console.error("Error persisting mark all as read:", err);
      void prevReadIds;
    }
  };

  const handleNotificationClick = async (item: GlobalNotificationItem) => {
    const nextReadIds = new Set(readIds);
    nextReadIds.add(item.id);
    broadcastReadIds(nextReadIds);

    // Persist to server before navigating
    try {
      await markNotificationAsRead(item.id);
    } catch {}

    setIsOpen(false);
    router.push(resolveSafeLink(item.link));
  };

  // Filter items based on active tab
  const filteredItems = notifications.filter((item) => {
    if (activeTab === "ALL") return true;
    if (activeTab === "PAYMENT") return item.category === "PAYMENT" || item.category === "FINANCE";
    return item.category === activeTab;
  });

  // Relative time helper
  const formatTime = (isoString: string) => {
    try {
      const d = new Date(isoString);
      const now = new Date();
      const diffMin = Math.floor((now.getTime() - d.getTime()) / 60000);
      if (diffMin < 1) return "এইমাত্র";
      if (diffMin < 60) return `${toBanglaNumber(diffMin)} মিনিট আগে`;
      const diffHours = Math.floor(diffMin / 60);
      if (diffHours < 24) return `${toBanglaNumber(diffHours)} ঘণ্টা আগে`;
      const diffDays = Math.floor(diffHours / 24);
      if (diffDays === 1) return "গতকাল";
      if (diffDays < 7) return `${toBanglaNumber(diffDays)} দিন আগে`;
      return `${toBanglaNumber(d.getDate())}/${toBanglaNumber(d.getMonth() + 1)}`;
    } catch {
      return "";
    }
  };

  const getCategoryIcon = (category: NotificationCategory, severity: string) => {
    switch (category) {
      case "PAYMENT":
      case "FINANCE":
        return (
          <div className="p-2 bg-emerald-100 text-emerald-800 rounded-xl shrink-0">
            <Wallet className="w-4 h-4" />
          </div>
        );
      case "LEAVE":
        return (
          <div className="p-2 bg-amber-100 text-amber-800 rounded-xl shrink-0">
            <Clock className="w-4 h-4" />
          </div>
        );
      case "COMPLAINT":
        return (
          <div className={`p-2 rounded-xl shrink-0 ${severity === "CRITICAL" ? "bg-rose-100 text-rose-800" : "bg-purple-100 text-purple-800"}`}>
            <MessageSquare className="w-4 h-4" />
          </div>
        );
      case "ADMISSION":
        return (
          <div className="p-2 bg-indigo-100 text-indigo-800 rounded-xl shrink-0">
            <UserPlus className="w-4 h-4" />
          </div>
        );
      case "LIBRARY":
        return (
          <div className="p-2 bg-blue-100 text-blue-800 rounded-xl shrink-0">
            <BookOpen className="w-4 h-4" />
          </div>
        );
      case "INVENTORY":
        return (
          <div className="p-2 bg-orange-100 text-orange-800 rounded-xl shrink-0">
            <Package className="w-4 h-4" />
          </div>
        );
      case "ACADEMIC":
      case "ATTENDANCE":
        return (
          <div className="p-2 bg-cyan-100 text-cyan-800 rounded-xl shrink-0">
            <Calendar className="w-4 h-4" />
          </div>
        );
      default:
        return (
          <div className="p-2 bg-slate-100 text-slate-700 rounded-xl shrink-0">
            <Info className="w-4 h-4" />
          </div>
        );
    }
  };

  return (
    <div className="relative" ref={dropdownRef}>
      {/* Bell Trigger Button */}
      <button
        type="button"
        onClick={() => {
          setIsOpen(!isOpen);
          if (!isOpen) {
            loadNotifications();
          }
        }}
        className={`relative p-2 rounded-xl border transition flex items-center justify-center cursor-pointer shrink-0 ${
          isOpen
            ? "bg-emerald-50 text-emerald-700 border-emerald-300 ring-2 ring-emerald-500/20 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700"
            : "bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-100 border-slate-200/80 shadow-xs dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-700 sepia-mode:bg-[#F5EFE6] sepia-mode:text-[#5A3825] sepia-mode:border-[#E8DFD1]"
        }`}
        aria-label="বিজ্ঞপ্তি ও আপডেট"
        title="বিজ্ঞপ্তি ও আপডেট"
      >
        <Bell className="w-4 h-4 sm:w-5 sm:h-5" />

        {/* Unread Badge with Ping */}
        {effectiveUnreadCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 px-1 items-center justify-center rounded-full bg-rose-600 text-white text-[10px] font-extrabold shadow-xs">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
            <span className="relative z-10">
              {effectiveUnreadCount > 9 ? "৯+" : toBanglaNumber(effectiveUnreadCount)}
            </span>
          </span>
        )}
      </button>

      {/* Dropdown Popover */}
      {isOpen && (
        <div
          className="absolute right-0 mt-2.5 w-80 sm:w-96 max-w-[calc(100vw-1.5rem)] bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150"
          style={{ maxHeight: "calc(88vh - 4rem)" }}
        >
          {/* Header */}
          <div className="p-3.5 sm:p-4 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-900 text-sm">বিজ্ঞপ্তি ও আপডেট</span>
              {effectiveUnreadCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                  {toBanglaNumber(effectiveUnreadCount)} টি নতুন
                </span>
              )}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => loadNotifications(true)}
                disabled={loading}
                className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 rounded-lg transition"
                title="রিফ্রেশ করুন"
              >
                <RotateCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-emerald-600" : ""}`} />
              </button>

              {effectiveUnreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllAsRead}
                  className="p-1.5 text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg transition flex items-center gap-1 text-xs font-semibold"
                  title="সব পড়া হয়েছে হিসেবে মার্ক করুন"
                >
                  <CheckCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="hidden sm:inline text-[11px]">পড়া হয়েছে</span>
                </button>
              )}
            </div>
          </div>

          {/* Category Filter Tabs */}
          <div className="p-2 border-b border-slate-100 bg-white flex items-center gap-1 overflow-x-auto no-scrollbar shrink-0 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab("ALL")}
              className={`px-2.5 py-1 rounded-lg font-bold text-xs whitespace-nowrap transition ${
                activeTab === "ALL"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              সব ({toBanglaNumber(notifications.length)})
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("PAYMENT")}
              className={`px-2.5 py-1 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center gap-1 ${
                activeTab === "PAYMENT"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : "bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200/60"
              }`}
            >
              <span>পেমেন্ট ও ফি</span>
              {stats.pendingPayments > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-emerald-200 text-emerald-950 font-black">
                  {toBanglaNumber(stats.pendingPayments)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("LEAVE")}
              className={`px-2.5 py-1 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center gap-1 ${
                activeTab === "LEAVE"
                  ? "bg-amber-600 text-white shadow-xs"
                  : "bg-amber-50 text-amber-800 hover:bg-amber-100 border border-amber-200/60"
              }`}
            >
              <span>ছুটি</span>
              {stats.pendingLeaves > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-amber-200 text-amber-950 font-black">
                  {toBanglaNumber(stats.pendingLeaves)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("COMPLAINT")}
              className={`px-2.5 py-1 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center gap-1 ${
                activeTab === "COMPLAINT"
                  ? "bg-rose-600 text-white shadow-xs"
                  : "bg-rose-50 text-rose-800 hover:bg-rose-100 border border-rose-200/60"
              }`}
            >
              <span>অভিযোগ</span>
              {stats.pendingComplaints > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-rose-200 text-rose-950 font-black">
                  {toBanglaNumber(stats.pendingComplaints)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab("ADMISSION")}
              className={`px-2.5 py-1 rounded-lg font-bold text-xs whitespace-nowrap transition flex items-center gap-1 ${
                activeTab === "ADMISSION"
                  ? "bg-emerald-700 text-white shadow-xs"
                  : "bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200/60"
              }`}
            >
              <span>ভর্তি</span>
              {stats.pendingAdmissions > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-emerald-200 text-emerald-950 font-black">
                  {toBanglaNumber(stats.pendingAdmissions)}
                </span>
              )}
            </button>
          </div>

          {/* Notifications List */}
          <div className="overflow-y-auto flex-1 divide-y divide-slate-100 max-h-[380px]">
            {loading && notifications.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-xs">
                <RotateCw className="w-5 h-5 animate-spin mx-auto mb-2 text-emerald-600" />
                <span>লোড হচ্ছে...</span>
              </div>
            ) : filteredItems.length > 0 ? (
              filteredItems.map((item) => {
                const isItemUnread = !readIds.has(item.id) && (item.status === "PENDING" || item.status === "UNREAD");

                return (
                  <div
                    key={item.id}
                    onClick={() => handleNotificationClick(item)}
                    className={`p-3 sm:p-3.5 hover:bg-slate-50 transition cursor-pointer flex items-start gap-3 text-left relative ${
                      isItemUnread ? "bg-emerald-50/40" : ""
                    }`}
                  >
                    {/* Unread indicator dot */}
                    {isItemUnread && (
                      <span className="absolute left-1.5 top-5 w-1.5 h-1.5 bg-emerald-600 rounded-full" />
                    )}

                    {getCategoryIcon(item.category, item.severity)}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 mb-0.5">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {item.title}
                        </span>
                        <span className="text-[10px] text-slate-400 shrink-0 font-medium">
                          {formatTime(item.timestamp)}
                        </span>
                      </div>

                      <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed mb-1.5">
                        {item.description}
                      </p>

                      <div className="flex items-center justify-between text-[10px]">
                        <span className="px-2 py-0.5 rounded-md font-semibold bg-slate-100 text-slate-600">
                          {item.sourceModule}
                        </span>

                        {item.status === "PENDING" ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                            অমীমাংসিত
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">
                            নিষ্পন্ন
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="p-8 text-center text-slate-400 space-y-1">
                <CheckCheck className="w-8 h-8 mx-auto text-emerald-500 mb-1" />
                <p className="text-xs font-bold text-slate-700">কোনো নোটিফিকেশন নেই</p>
                <p className="text-[11px] text-slate-400">এই ক্যাটাগরিতে কোনো অমীমাংসিত আপডেট নেই।</p>
              </div>
            )}
          </div>

          {/* Footer view all link */}
          <div className="p-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between shrink-0 px-4">
            <Link
              href={resolveSafeLink("/dashboard/notifications")}
              onClick={() => setIsOpen(false)}
              className="text-xs font-bold text-emerald-700 hover:text-emerald-800 transition flex items-center gap-1 py-1"
            >
              <span>সকল বিজ্ঞপ্তি</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </Link>

            {!isTeacherPortal && !isStudentPortal && (
              <Link
                href="/dashboard/notifications?tab=activity"
                onClick={() => setIsOpen(false)}
                className="text-xs font-bold text-indigo-700 hover:text-indigo-800 transition flex items-center gap-1 py-1"
              >
                <span>অ্যাক্টিভিটি লগ</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
