import {
  INITIAL_NAV_BLOCKS,
  type SerializedNavBlock,
  type SerializedNavItem,
} from "@/components/mode/defaultNavData";

/**
 * ============================================================================
 * FOLLOWUP99 — Single Shared Module Registry & Effective Access Rules
 * ============================================================================
 *
 * Derived directly from `INITIAL_NAV_BLOCKS` (`components/mode/defaultNavData.ts`)
 * so Sidebar Nav, Platform Admin UI, Madrasa Users UI, Route Guard, and
 * `writeGuard` share ONE canonical source of truth.
 */

/** Platform-only namespace in `public.madrasa_settings` (never writable by tenant actions). */
export const PLATFORM_MODULE_ACCESS_NAMESPACE = "platform_module_access";
/** Per-user namespace in `public.madrasa_settings` (writable only by tenant user-management). */
export const USER_MODULE_ACCESS_NAMESPACE = "user_module_access";
/** Shared setting key under both namespaces. */
export const MODULE_ACCESS_SETTING_KEY = "blocked_modules";

/** Dedicated Bengali notice route when a user hits a blocked dashboard module. */
export const MODULE_BLOCKED_PATH = "/dashboard/module-blocked";
export const MODULE_BLOCKED_MESSAGE_BN = "এই মডিউলটি আপনার জন্য বন্ধ আছে";
export const MODULE_PLATFORM_BLOCKED_BADGE_BN = "প্ল্যাটফর্ম কর্তৃক বন্ধ";
export const MODULE_PLAN_BLOCKED_BADGE_BN = "প্যাকেজে নেই";

/** Internal request header forwarded from middleware.ts to Server Component layouts. */
export const REQUEST_PATHNAME_HEADER = "x-qawmi-pathname";

export interface ModuleDefinition {
  /** Exact `block.id` from `INITIAL_NAV_BLOCKS`. */
  id: string;
  kind: "item" | "group";
  /** Bengali label from `INITIAL_NAV_BLOCKS`. */
  label: string;
  /** Clean primary route (without query string). */
  primaryRoute: string;
  /** Segment prefixes covered by this module (matches prefix and prefix/*). */
  routePrefixes: string[];
  /** Exact routes covered by this module (matches exact path only). */
  exactRoutes: string[];
  /** All nav item IDs belonging to this block. */
  navItemIds: string[];
  /** All clean nav hrefs belonging to this block. */
  navHrefs: string[];
  /** True for the sidebar Portals links block (actual portals are outside /dashboard/*). */
  isPortalGroup?: boolean;
  /** `writeGuard` ModuleKey(s) enforced at server-action level for this module. */
  actionModuleKeys: string[];
}

/**
 * Supplemental dashboard routes that belong to a nav module even though they are
 * not listed directly as top-level `href` entries in `INITIAL_NAV_BLOCKS`.
 */
const EXTRA_MODULE_ROUTE_PREFIXES: Record<string, string[]> = {
  students: ["/dashboard/academic/promotion"],
  staff: ["/dashboard/teachers"],
  finance: ["/dashboard/finance"],
  fundraising: ["/dashboard/zakat/donors", "/dashboard/fundraising"],
};

/**
 * Mapping from `writeGuard(moduleKey)` keys (`lib/action-authorization.ts`) to
 * nav module ID(s).
 *
 * Shared/generic keys (`sessions`, `generic`) are intentionally excluded here so
 * blocking one module never causes unintended cross-module breakage; they remain
 * enforced at the nav + route level.
 */
export type ActionModuleMapping =
  | { kind: "single"; moduleId: string }
  | { kind: "allOf"; moduleIds: string[] };

export const WRITE_GUARD_MODULE_MAP: Readonly<Record<string, ActionModuleMapping>> = {
  studentsRead: { kind: "single", moduleId: "students" },
  students: { kind: "single", moduleId: "students" },
  admissions: { kind: "single", moduleId: "students" },
  id_cardsRead: { kind: "single", moduleId: "students" },
  id_cards: { kind: "single", moduleId: "students" },
  student_health: { kind: "single", moduleId: "student_health" },
  staff: { kind: "single", moduleId: "staff" },
  staffRead: { kind: "single", moduleId: "staff" },
  teachersRead: { kind: "single", moduleId: "staff" },
  teachers: { kind: "single", moduleId: "staff" },
  classesRead: { kind: "single", moduleId: "academic" },
  classes: { kind: "single", moduleId: "academic" },
  classesAdmin: { kind: "single", moduleId: "academic" },
  subjectsRead: { kind: "single", moduleId: "academic" },
  subjects: { kind: "single", moduleId: "academic" },
  subjectsAdmin: { kind: "single", moduleId: "academic" },
  routineRead: { kind: "single", moduleId: "academic" },
  routine: { kind: "single", moduleId: "academic" },
  routineDelete: { kind: "single", moduleId: "academic" },
  kitabRead: { kind: "single", moduleId: "academic" },
  kitab: { kind: "single", moduleId: "academic" },
  kitabDelete: { kind: "single", moduleId: "academic" },
  syllabusRead: { kind: "single", moduleId: "academic" },
  syllabus: { kind: "single", moduleId: "academic" },
  syllabusAdmin: { kind: "single", moduleId: "academic" },
  sessionsRead: { kind: "allOf", moduleIds: ["academic", "students"] },
  sessions: { kind: "allOf", moduleIds: ["academic", "students"] },
  hifzRead: { kind: "single", moduleId: "hifz" },
  hifz: { kind: "single", moduleId: "hifz" },
  hifzDelete: { kind: "single", moduleId: "hifz" },
  attendanceRead: { kind: "single", moduleId: "attendance" },
  attendance: { kind: "single", moduleId: "attendance" },
  attendanceApprove: { kind: "single", moduleId: "attendance" },
  attendanceDelete: { kind: "single", moduleId: "attendance" },
  leavesRead: { kind: "single", moduleId: "attendance" },
  leaves: { kind: "single", moduleId: "attendance" },
  leavesApprove: { kind: "single", moduleId: "attendance" },
  leavesDelete: { kind: "single", moduleId: "attendance" },
  holidaysRead: { kind: "single", moduleId: "attendance" },
  holidays: { kind: "single", moduleId: "attendance" },
  biometricRead: { kind: "single", moduleId: "attendance" },
  biometric: { kind: "single", moduleId: "attendance" },
  exams: { kind: "single", moduleId: "exams" },
  examsAdmin: { kind: "single", moduleId: "exams" },
  questionsRead: { kind: "single", moduleId: "exams" },
  questions: { kind: "single", moduleId: "exams" },
  questionsAdmin: { kind: "single", moduleId: "exams" },
  certificates: { kind: "single", moduleId: "certificates" },
  finance: { kind: "single", moduleId: "finance" },
  financeRead: { kind: "single", moduleId: "finance" },
  financeCreate: { kind: "single", moduleId: "finance" },
  financeEdit: { kind: "single", moduleId: "finance" },
  financeDelete: { kind: "single", moduleId: "finance" },
  financeRestore: { kind: "single", moduleId: "finance" },
  financeManage: { kind: "single", moduleId: "finance" },
  cashbookClose: { kind: "single", moduleId: "finance" },
  feeCreate: { kind: "single", moduleId: "finance" },
  feeEdit: { kind: "single", moduleId: "finance" },
  feeDelete: { kind: "single", moduleId: "finance" },
  anomalyRead: { kind: "single", moduleId: "finance" },
  anomaly: { kind: "single", moduleId: "finance" },
  fundraisingRead: { kind: "single", moduleId: "fundraising" },
  fundraising: { kind: "single", moduleId: "fundraising" },
  fundraisingEdit: { kind: "single", moduleId: "fundraising" },
  fundraisingDelete: { kind: "single", moduleId: "fundraising" },
  fundraisingApprove: { kind: "single", moduleId: "fundraising" },
  fundraisingManage: { kind: "single", moduleId: "fundraising" },
  // `zakat` serves both Fund Management (`finance`) and Zakat Collection/Sponsors (`fundraising`),
  // so it is blocked at writeGuard level when both are blocked (while `finance` / `fundraising`
  // individually block their own dedicated keys + routes + nav).
  zakatRead: { kind: "allOf", moduleIds: ["finance", "fundraising"] },
  zakat: { kind: "allOf", moduleIds: ["finance", "fundraising"] },
  zakatEdit: { kind: "allOf", moduleIds: ["finance", "fundraising"] },
  zakatDelete: { kind: "allOf", moduleIds: ["finance", "fundraising"] },
  zakatApprove: { kind: "allOf", moduleIds: ["finance", "fundraising"] },
  zakatManage: { kind: "allOf", moduleIds: ["finance", "fundraising"] },
  boardingRead: { kind: "single", moduleId: "boarding" },
  boarding: { kind: "single", moduleId: "boarding" },
  boardingDelete: { kind: "single", moduleId: "boarding" },
  library: { kind: "single", moduleId: "admin_assets" },
  inventory: { kind: "single", moduleId: "admin_assets" },
  transportRead: { kind: "single", moduleId: "admin_assets" },
  transport: { kind: "single", moduleId: "admin_assets" },
  communication: { kind: "single", moduleId: "communication" },
  users: { kind: "single", moduleId: "system_users" },
  roles: { kind: "single", moduleId: "system_users" },
  approvalsRead: { kind: "single", moduleId: "security_audit" },
  approvals: { kind: "single", moduleId: "security_audit" },
  security: { kind: "single", moduleId: "security_audit" },
  automationRead: { kind: "single", moduleId: "automation_hub" },
  automation: { kind: "single", moduleId: "automation_hub" },
  webhooksRead: { kind: "single", moduleId: "automation_hub" },
  webhooks: { kind: "single", moduleId: "automation_hub" },
  analytics: { kind: "single", moduleId: "analytics_bi" },
  bi: { kind: "single", moduleId: "analytics_bi" },
  backup: { kind: "single", moduleId: "system_backup" },
};

/** Normalize a URL/pathname by stripping query string, hash, and trailing slash. */
export function normalizePathname(raw: string | null | undefined): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const noHash = trimmed.split("#")[0] || "";
  const noQuery = noHash.split("?")[0] || "";
  if (!noQuery) return "";
  const withLeadingSlash = noQuery.startsWith("/") ? noQuery : `/${noQuery}`;
  if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")) {
    return withLeadingSlash.replace(/\/+$/, "");
  }
  return withLeadingSlash;
}

function actionKeysForModuleId(moduleId: string): string[] {
  const keys: string[] = [];
  for (const [key, mapping] of Object.entries(WRITE_GUARD_MODULE_MAP)) {
    if (mapping.kind === "single" && mapping.moduleId === moduleId) {
      keys.push(key);
    } else if (mapping.kind === "allOf" && mapping.moduleIds.includes(moduleId)) {
      keys.push(key);
    }
  }
  return keys;
}

function deriveModuleDefinition(block: SerializedNavBlock): ModuleDefinition {
  const rawHrefs =
    block.kind === "item" ? [block.href] : block.items.map((item) => item.href);
  const navItemIds =
    block.kind === "item" ? [block.id] : block.items.map((item) => item.id);

  const uniqueCleanHrefs: string[] = [];
  for (const raw of rawHrefs) {
    const clean = normalizePathname(raw);
    if (clean && !uniqueCleanHrefs.includes(clean)) {
      uniqueCleanHrefs.push(clean);
    }
  }

  const primaryRoute = uniqueCleanHrefs[0] || "/dashboard";
  const label = block.kind === "item" ? block.name : block.title;

  if (block.id === "dashboard") {
    return {
      id: block.id,
      kind: block.kind,
      label,
      primaryRoute: "/dashboard",
      routePrefixes: [],
      exactRoutes: ["/dashboard"],
      navItemIds,
      navHrefs: uniqueCleanHrefs,
      actionModuleKeys: [],
    };
  }

  if (block.id === "portals") {
    return {
      id: block.id,
      kind: block.kind,
      label,
      primaryRoute,
      routePrefixes: [],
      exactRoutes: [],
      navItemIds,
      navHrefs: uniqueCleanHrefs,
      isPortalGroup: true,
      actionModuleKeys: [],
    };
  }

  if (block.id === "fundraising") {
    // Keep `/dashboard/zakat` as exact-only on `fundraising` so blocking `fundraising`
    // does NOT accidentally block `finance`'s `/dashboard/zakat/funds` and `/dashboard/zakat/reports`.
    const prefixes: string[] = [];
    for (const h of [
      ...uniqueCleanHrefs.filter((h) => h !== "/dashboard/zakat"),
      ...(EXTRA_MODULE_ROUTE_PREFIXES.fundraising || []),
    ]) {
      const clean = normalizePathname(h);
      if (clean && !prefixes.includes(clean)) prefixes.push(clean);
    }
    return {
      id: block.id,
      kind: block.kind,
      label,
      primaryRoute: "/dashboard/zakat/collection",
      routePrefixes: prefixes,
      exactRoutes: ["/dashboard/zakat"],
      navItemIds,
      navHrefs: uniqueCleanHrefs,
      actionModuleKeys: actionKeysForModuleId(block.id),
    };
  }

  const routePrefixes: string[] = [];
  for (const h of [...uniqueCleanHrefs, ...(EXTRA_MODULE_ROUTE_PREFIXES[block.id] || [])]) {
    const clean = normalizePathname(h);
    if (clean && clean !== "/dashboard" && !routePrefixes.includes(clean)) {
      routePrefixes.push(clean);
    }
  }

  return {
    id: block.id,
    kind: block.kind,
    label,
    primaryRoute,
    routePrefixes,
    exactRoutes: [],
    navItemIds,
    navHrefs: uniqueCleanHrefs,
    actionModuleKeys: actionKeysForModuleId(block.id),
  };
}

/**
 * Canonical single module registry derived directly from `INITIAL_NAV_BLOCKS` (31 modules).
 */
export const MODULE_REGISTRY: readonly ModuleDefinition[] = INITIAL_NAV_BLOCKS.map(
  deriveModuleDefinition
);

export const MODULE_REGISTRY_BY_ID: ReadonlyMap<string, ModuleDefinition> = new Map(
  MODULE_REGISTRY.map((m) => [m.id, m])
);

export const VALID_MODULE_IDS: ReadonlySet<string> = new Set(
  MODULE_REGISTRY.map((m) => m.id)
);

/**
 * Filters an arbitrary array/iterable down to deduplicated, valid registry module IDs
 * in canonical registry order.
 */
export function sanitizeModuleIdList(raw: unknown): string[] {
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : typeof (raw as any)?.[Symbol.iterator] === "function" && typeof raw !== "string"
      ? Array.from(raw as Iterable<unknown>)
      : [];
  const set = new Set<string>();
  for (const item of list) {
    if (typeof item === "string") {
      const id = item.trim();
      if (VALID_MODULE_IDS.has(id)) {
        set.add(id);
      }
    }
  }
  return MODULE_REGISTRY.map((m) => m.id).filter((id) => set.has(id));
}

/**
 * Computes modules blocked by a subscription plan's `allowed_modules` allowlist (Spec §4.5).
 * When `allowedModules` is `null` or `undefined`, all modules are included (returns `[]`).
 */
export function computePlanBlockedModules(
  allowedModules: Iterable<string> | null | undefined
): string[] {
  if (allowedModules === null || allowedModules === undefined) {
    return [];
  }
  const allowedSet = new Set(sanitizeModuleIdList(allowedModules));
  return MODULE_REGISTRY.map((m) => m.id).filter((id) => !allowedSet.has(id));
}

/**
 * Effective blocked modules = `tenantBlocks ∪ userBlocks ∪ planBlocks`.
 * User-level settings can NEVER unblock a module blocked at the platform/tenant or plan level.
 */
export function computeEffectiveBlockedModules(
  tenantBlocked: Iterable<string> | null | undefined,
  userBlocked: Iterable<string> | null | undefined,
  planBlocked?: Iterable<string> | null | undefined
): string[] {
  const combined = new Set<string>();
  const addAll = (items: Iterable<string> | null | undefined) => {
    if (!items) return;
    for (const id of items) {
      if (typeof id === "string" && VALID_MODULE_IDS.has(id.trim())) {
        combined.add(id.trim());
      }
    }
  };
  addAll(tenantBlocked);
  addAll(userBlocked);
  addAll(planBlocked);
  return MODULE_REGISTRY.map((m) => m.id).filter((id) => combined.has(id));
}

/**
 * Segment-safe route prefix matcher.
 * - `/dashboard` (or `exactOnly: true`) matches `/dashboard` ONLY (never `/dashboard/*`).
 * - Any other prefix (e.g. `/dashboard/settings`) matches itself AND its children
 *   (`/dashboard/settings/website`), but NEVER sibling prefixes (`/dashboard/students` or `/dashboard/settings-v2`).
 */
export function matchesRoutePrefix(
  pathname: string,
  prefix: string,
  exactOnly?: boolean
): boolean {
  const normPath = normalizePathname(pathname);
  const normPrefix = normalizePathname(prefix);
  if (!normPath || !normPrefix) return false;
  if (exactOnly || normPrefix === "/dashboard") {
    return normPath === normPrefix;
  }
  return normPath === normPrefix || normPath.startsWith(`${normPrefix}/`);
}

/**
 * Checks whether a dashboard pathname is blocked by the effective blocked module list.
 * Accepts canonical module IDs (e.g. `"hifz"`, `"settings_general"`, `"dashboard"`)
 * as well as direct route prefixes (e.g. `"/dashboard/settings"`, `"/dashboard"`).
 */
export function isRouteBlocked(
  pathname: string,
  blockedModuleIds: Iterable<string> | null | undefined
): boolean {
  if (!blockedModuleIds) return false;
  const normPath = normalizePathname(pathname);
  if (!normPath || normPath === MODULE_BLOCKED_PATH) return false;

  for (const entry of blockedModuleIds) {
    if (typeof entry !== "string") continue;
    const key = entry.trim();
    if (!key) continue;

    const mod = MODULE_REGISTRY_BY_ID.get(key);
    if (mod) {
      if (mod.exactRoutes.some((exact) => matchesRoutePrefix(normPath, exact, true))) {
        return true;
      }
      if (mod.routePrefixes.some((prefix) => matchesRoutePrefix(normPath, prefix, false))) {
        return true;
      }
      continue;
    }

    // Also accept raw route prefix strings directly (e.g. "/dashboard" or "/dashboard/settings")
    if (key.startsWith("/")) {
      if (matchesRoutePrefix(normPath, key)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Checks whether a sidebar nav block or sub-item should be hidden due to module blocking.
 */
export function isNavItemBlocked(
  params: { blockId?: string; itemId?: string; href?: string },
  blockedModuleIds: Iterable<string> | null | undefined
): boolean {
  if (!blockedModuleIds) return false;
  const blockedSet =
    blockedModuleIds instanceof Set ? blockedModuleIds : new Set(blockedModuleIds);
  if (blockedSet.size === 0) return false;

  if (params.blockId && blockedSet.has(params.blockId)) {
    return true;
  }
  if (params.itemId && blockedSet.has(params.itemId)) {
    return true;
  }
  if (params.href && isRouteBlocked(params.href, blockedSet)) {
    return true;
  }
  return false;
}

/**
 * Checks whether a `writeGuard(moduleKey)` call should be denied due to module blocking.
 */
export function isActionModuleKeyBlocked(
  actionModuleKey: string,
  blockedModuleIds: Iterable<string> | null | undefined
): boolean {
  if (!blockedModuleIds) return false;
  const blockedSet =
    blockedModuleIds instanceof Set ? blockedModuleIds : new Set(blockedModuleIds);
  if (blockedSet.size === 0) return false;

  const mapping = WRITE_GUARD_MODULE_MAP[actionModuleKey];
  if (!mapping) return false;

  const isSingleModuleEffectivelyBlocked = (moduleId: string): boolean => {
    if (blockedSet.has(moduleId)) return true;
    const def = MODULE_REGISTRY_BY_ID.get(moduleId);
    if (!def) return false;
    // If all routes of this module are covered by another blocked parent prefix
    // (e.g. blocking `settings_general` covers `/dashboard/settings/backup`),
    // enforce at the action level too.
    const routes = [...def.exactRoutes, ...def.routePrefixes];
    return routes.length > 0 && routes.every((r) => isRouteBlocked(r, blockedSet));
  };

  if (mapping.kind === "single") {
    return isSingleModuleEffectivelyBlocked(mapping.moduleId);
  }
  return mapping.moduleIds.every((id) => isSingleModuleEffectivelyBlocked(id));
}

function isNavItemAllowedByRoleAndPermission(
  item: Pick<SerializedNavItem, "roles" | "permission">,
  access?: { roles?: string[]; permissions?: string[] }
): boolean {
  if (!access) return true;
  const roles = (access.roles || []).map((r) => String(r || "").toLowerCase());
  const permissions = access.permissions || [];
  if (roles.includes("super_admin")) return true;

  if (item.roles && item.roles.length > 0) {
    const hasRole = item.roles.some((r) => roles.includes(r.toLowerCase()));
    if (!hasRole) return false;
  }
  if (item.permission) {
    if (!permissions.includes(item.permission)) return false;
  }
  return true;
}

/**
 * Finds the first allowed `/dashboard...` route for a user given their effective
 * blocked module list (and optional role/permission context).
 * Returns `null` if every dashboard module is blocked or inaccessible.
 */
export function findFirstAllowedRoute(
  blockedModuleIds: Iterable<string> | null | undefined,
  access?: { roles?: string[]; permissions?: string[] }
): string | null {
  const blockedSet = new Set<string>(blockedModuleIds || []);

  for (const block of INITIAL_NAV_BLOCKS) {
    if (block.id === "portals") continue;
    if (blockedSet.has(block.id)) continue;

    if (block.kind === "item") {
      const cleanHref = normalizePathname(block.href);
      if (!cleanHref.startsWith("/dashboard")) continue;
      if (isRouteBlocked(cleanHref, blockedSet)) continue;
      if (!isNavItemAllowedByRoleAndPermission(block, access)) continue;
      return cleanHref;
    }

    for (const item of block.items) {
      const cleanHref = normalizePathname(item.href);
      if (!cleanHref.startsWith("/dashboard")) continue;
      if (isNavItemBlocked({ blockId: block.id, itemId: item.id, href: cleanHref }, blockedSet)) {
        continue;
      }
      if (!isNavItemAllowedByRoleAndPermission(item, access)) continue;
      return cleanHref;
    }
  }

  return null;
}

/** Parses `madrasa_settings` JSON value for `platform_module_access / blocked_modules`. */
export function parsePlatformBlockedModulesValue(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return sanitizeModuleIdList(raw);
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    return sanitizeModuleIdList(obj.blocked_modules ?? obj.blockedModules);
  }
  return [];
}

/** Parses `madrasa_settings` JSON value for `user_module_access / blocked_modules`. */
export function parseUserBlockedModulesMapValue(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const source =
    obj.users && typeof obj.users === "object" && !Array.isArray(obj.users)
      ? (obj.users as Record<string, unknown>)
      : obj;

  const out: Record<string, string[]> = {};
  for (const [userId, val] of Object.entries(source)) {
    if (userId === "updated_at" || userId === "updated_by") continue;
    const cleanId = userId.trim();
    if (!cleanId) continue;
    const cleanList = sanitizeModuleIdList(val);
    if (cleanList.length > 0) {
      out[cleanId] = cleanList;
    }
  }
  return out;
}

export interface DashboardWidgetAccess {
  studentsCard: boolean;
  staffCard: boolean;
  classesCard: boolean;
  attendanceCard: boolean;
  financeSummary: boolean;
  anomaliesWidget: boolean;
  hifzWidget: boolean;
  sickStudentsWidget: boolean;
  earlyWarningWidget: boolean;
  financeChart: boolean;
  attendanceChart: boolean;
  examsChart: boolean;
  schedulerAlert: boolean;
  backupAlert: boolean;
  executiveBiLink: boolean;
  approvalsLink: boolean;
  assignmentsLink: boolean;
  widgetsManagerLink: boolean;
}

/**
 * Resolves which dashboard summary widgets/cards/charts are visible for a user
 * strictly via the canonical `isRouteBlocked` logic in `lib/module-access.ts`.
 * When `blockedModuleIds` is empty/null, every flag is `true` (byte-identical for unblocked users).
 */
export function getDashboardWidgetAccess(
  blockedModuleIds: Iterable<string> | null | undefined
): DashboardWidgetAccess {
  const blocked = blockedModuleIds
    ? blockedModuleIds instanceof Set
      ? blockedModuleIds
      : new Set(blockedModuleIds)
    : null;

  if (!blocked || blocked.size === 0) {
    return {
      studentsCard: true,
      staffCard: true,
      classesCard: true,
      attendanceCard: true,
      financeSummary: true,
      anomaliesWidget: true,
      hifzWidget: true,
      sickStudentsWidget: true,
      earlyWarningWidget: true,
      financeChart: true,
      attendanceChart: true,
      examsChart: true,
      schedulerAlert: true,
      backupAlert: true,
      executiveBiLink: true,
      approvalsLink: true,
      assignmentsLink: true,
      widgetsManagerLink: true,
    };
  }

  const allowed = (route: string) => !isRouteBlocked(route, blocked);
  const studentsCard = allowed("/dashboard/students");
  const attendanceCard = allowed("/dashboard/attendance/students");
  const attendanceChart = allowed("/dashboard/attendance");
  const examsChart = allowed("/dashboard/exams");
  const earlyWarningRouteAllowed = allowed("/dashboard/analytics/early-warning");

  return {
    studentsCard,
    staffCard: allowed("/dashboard/staff"),
    classesCard: allowed("/dashboard/classes"),
    attendanceCard,
    financeSummary: allowed("/dashboard/accounting"),
    anomaliesWidget: allowed("/dashboard/accounting/anomalies"),
    hifzWidget: allowed("/dashboard/hifz"),
    sickStudentsWidget: allowed("/dashboard/students/health"),
    earlyWarningWidget:
      earlyWarningRouteAllowed && studentsCard && (attendanceChart || examsChart),
    financeChart: allowed("/dashboard/accounting"),
    attendanceChart,
    examsChart,
    schedulerAlert: allowed("/dashboard/settings/automation"),
    backupAlert: allowed("/dashboard/settings/backup"),
    executiveBiLink: allowed("/dashboard/analytics/executive-bi"),
    approvalsLink: allowed("/dashboard/approvals"),
    assignmentsLink: allowed("/dashboard/assignments"),
    widgetsManagerLink: allowed("/dashboard/settings/widgets"),
  };
}

