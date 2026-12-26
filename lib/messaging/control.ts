export const TEACHER_ACCESS_MODES = ["INHERIT", "CUSTOM", "BLOCKED"] as const;
export type TeacherMessagingAccessMode = (typeof TEACHER_ACCESS_MODES)[number];

export interface TeacherMessagingAccessRule {
  mode: TeacherMessagingAccessMode;
  classIds: string[];
}

export interface MessagingAccessControlConfig {
  allowGuardianToTeacher: boolean;
  allowGuardianToOffice: boolean;
  allowTeacherInitiate: boolean;
  teacherRules: Record<string, TeacherMessagingAccessRule>;
}

export const DEFAULT_MESSAGING_ACCESS_CONTROL: MessagingAccessControlConfig = {
  allowGuardianToTeacher: true,
  allowGuardianToOffice: true,
  allowTeacherInitiate: true,
  teacherRules: {},
};

export interface AdminTeacherAccessRow {
  user_id: string;
  name: string;
  defaultClassIds: string[];
  defaultClassNames: string[];
}

export interface AdminMessagingClassOption {
  id: string;
  name: string;
}

export interface AdminMessagingControlOverview {
  config: MessagingAccessControlConfig;
  teachers: AdminTeacherAccessRow[];
  classes: AdminMessagingClassOption[];
}

export const MESSAGING_ACCESS_CONTROL_NAMESPACE = "messaging";
export const MESSAGING_ACCESS_CONTROL_KEY = "access_control";

export const MESSAGING_UI_PREFS_NAMESPACE = "messaging_ui_prefs";

export function normalizeMessagingAccessControl(
  raw: unknown,
  validTenantClassIds?: Set<string>,
): MessagingAccessControlConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...DEFAULT_MESSAGING_ACCESS_CONTROL,
      teacherRules: {},
    };
  }
  const obj = raw as Record<string, any>;
  const teacherRules: Record<string, TeacherMessagingAccessRule> = {};
  const rawRules =
    obj.teacherRules && typeof obj.teacherRules === "object" && !Array.isArray(obj.teacherRules)
      ? (obj.teacherRules as Record<string, any>)
      : {};

  for (const [rawUserId, rawRule] of Object.entries(rawRules)) {
    const uid = String(rawUserId || "").trim();
    if (!uid || !rawRule || typeof rawRule !== "object") continue;

    const rawMode = String(rawRule.mode || "INHERIT").trim().toUpperCase();
    const mode: TeacherMessagingAccessMode =
      rawMode === "CUSTOM" || rawMode === "BLOCKED" ? rawMode : "INHERIT";

    if (mode === "INHERIT") continue;

    const cleanClassIds: string[] =
      mode === "CUSTOM" && Array.isArray(rawRule.classIds)
        ? Array.from(
            new Set<string>(
              rawRule.classIds
                .map((c: unknown) => String(c || "").trim())
                .filter((cid: string) => Boolean(cid) && (!validTenantClassIds || validTenantClassIds.has(cid))),
            ),
          )
        : [];

    teacherRules[uid] = {
      mode,
      classIds: cleanClassIds,
    };
  }

  return {
    allowGuardianToTeacher: obj.allowGuardianToTeacher !== false,
    allowGuardianToOffice: obj.allowGuardianToOffice !== false,
    allowTeacherInitiate: obj.allowTeacherInitiate !== false,
    teacherRules,
  };
}

/**
 * Resolves a teacher's effective allowed class IDs for guardian messaging
 * given their default assigned/in-charge classes and the admin's control config.
 */
export function resolveEffectiveTeacherMessagingScope(
  teacherUserId: string,
  defaultClassIds: Set<string>,
  config: MessagingAccessControlConfig,
  validTenantClassIds?: Set<string>,
): { allowedClassIds: Set<string>; blocked: boolean; mode: TeacherMessagingAccessMode } {
  const rule = config.teacherRules?.[teacherUserId];
  if (!rule || rule.mode === "INHERIT") {
    return {
      allowedClassIds: new Set(defaultClassIds),
      blocked: false,
      mode: "INHERIT",
    };
  }
  if (rule.mode === "BLOCKED") {
    return {
      allowedClassIds: new Set(),
      blocked: true,
      mode: "BLOCKED",
    };
  }
  // CUSTOM mode: strictly enforce tenant class IDs
  const customIds = new Set<string>();
  for (const cid of rule.classIds || []) {
    const clean = String(cid || "").trim();
    if (!clean) continue;
    if (validTenantClassIds && !validTenantClassIds.has(clean)) continue;
    customIds.add(clean);
  }
  return {
    allowedClassIds: customIds,
    blocked: false,
    mode: "CUSTOM",
  };
}

// ============================================================================
// Per-User Portal UI Customization Preferences (Client-Safe)
// ============================================================================

export const MESSAGING_ACCENT_THEMES = [
  "emerald",
  "teal",
  "indigo",
  "amber",
  "slate",
] as const;
export type MessagingAccentTheme = (typeof MESSAGING_ACCENT_THEMES)[number];

export const MESSAGING_FONT_SIZES = ["sm", "md", "lg"] as const;
export type MessagingFontSize = (typeof MESSAGING_FONT_SIZES)[number];

export const MESSAGING_DENSITIES = ["comfortable", "compact"] as const;
export type MessagingDensity = (typeof MESSAGING_DENSITIES)[number];

export const MESSAGING_BUBBLE_STYLES = ["rounded", "minimal"] as const;
export type MessagingBubbleStyle = (typeof MESSAGING_BUBBLE_STYLES)[number];

export interface MessagingUiPreferences {
  accentTheme: MessagingAccentTheme;
  fontSize: MessagingFontSize;
  density: MessagingDensity;
  bubbleStyle: MessagingBubbleStyle;
  enterToSend: boolean;
  showPreview: boolean;
  showTimestamps: boolean;
  soundEnabled: boolean;
}

export const DEFAULT_MESSAGING_UI_PREFS: MessagingUiPreferences = {
  accentTheme: "emerald",
  fontSize: "md",
  density: "comfortable",
  bubbleStyle: "rounded",
  enterToSend: true,
  showPreview: true,
  showTimestamps: true,
  soundEnabled: false,
};

const VALID_THEMES = new Set<string>(MESSAGING_ACCENT_THEMES);
const VALID_FONTS = new Set<string>(MESSAGING_FONT_SIZES);
const VALID_DENSITIES = new Set<string>(MESSAGING_DENSITIES);
const VALID_BUBBLES = new Set<string>(MESSAGING_BUBBLE_STYLES);

export function normalizeMessagingUiPrefs(raw: unknown): MessagingUiPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_MESSAGING_UI_PREFS };
  }
  const obj = raw as Record<string, any>;
  const accentTheme = VALID_THEMES.has(String(obj.accentTheme || ""))
    ? (String(obj.accentTheme) as MessagingAccentTheme)
    : DEFAULT_MESSAGING_UI_PREFS.accentTheme;
  const fontSize = VALID_FONTS.has(String(obj.fontSize || ""))
    ? (String(obj.fontSize) as MessagingFontSize)
    : DEFAULT_MESSAGING_UI_PREFS.fontSize;
  const density = VALID_DENSITIES.has(String(obj.density || ""))
    ? (String(obj.density) as MessagingDensity)
    : DEFAULT_MESSAGING_UI_PREFS.density;
  const bubbleStyle = VALID_BUBBLES.has(String(obj.bubbleStyle || ""))
    ? (String(obj.bubbleStyle) as MessagingBubbleStyle)
    : DEFAULT_MESSAGING_UI_PREFS.bubbleStyle;

  return {
    accentTheme,
    fontSize,
    density,
    bubbleStyle,
    enterToSend: obj.enterToSend !== false,
    showPreview: obj.showPreview !== false,
    showTimestamps: obj.showTimestamps !== false,
    soundEnabled: obj.soundEnabled === true,
  };
}

export interface MessagingThemePreset {
  id: MessagingAccentTheme;
  labelBn: string;
  swatchClass: string;
  mineBubbleClass: string;
  mineTimeClass: string;
  mineLinkClass: string;
  activeListClass: string;
  primaryButtonClass: string;
  unreadBadgeClass: string;
  iconAccentClass: string;
  senderNameClass: string;
}

export const MESSAGING_THEME_PRESETS: Record<MessagingAccentTheme, MessagingThemePreset> = {
  emerald: {
    id: "emerald",
    labelBn: "সবুজ (এমারেল্ড)",
    swatchClass: "bg-emerald-600",
    mineBubbleClass: "bg-emerald-600 text-white",
    mineTimeClass: "text-emerald-100/90",
    mineLinkClass: "text-emerald-100",
    activeListClass: "bg-emerald-50/90 dark:bg-emerald-950/40 border-l-2 border-l-emerald-600",
    primaryButtonClass: "bg-emerald-600 hover:bg-emerald-700 text-white",
    unreadBadgeClass: "bg-emerald-600 text-white",
    iconAccentClass: "text-emerald-600 dark:text-emerald-400",
    senderNameClass: "text-emerald-700 dark:text-emerald-400",
  },
  teal: {
    id: "teal",
    labelBn: "নীল-সবুজ (টিল)",
    swatchClass: "bg-teal-600",
    mineBubbleClass: "bg-teal-600 text-white",
    mineTimeClass: "text-teal-100/90",
    mineLinkClass: "text-teal-100",
    activeListClass: "bg-teal-50/90 dark:bg-teal-950/40 border-l-2 border-l-teal-600",
    primaryButtonClass: "bg-teal-600 hover:bg-teal-700 text-white",
    unreadBadgeClass: "bg-teal-600 text-white",
    iconAccentClass: "text-teal-600 dark:text-teal-400",
    senderNameClass: "text-teal-700 dark:text-teal-400",
  },
  indigo: {
    id: "indigo",
    labelBn: "গাঢ় নীল (ইন্ডিগো)",
    swatchClass: "bg-indigo-600",
    mineBubbleClass: "bg-indigo-600 text-white",
    mineTimeClass: "text-indigo-100/90",
    mineLinkClass: "text-indigo-100",
    activeListClass: "bg-indigo-50/90 dark:bg-indigo-950/40 border-l-2 border-l-indigo-600",
    primaryButtonClass: "bg-indigo-600 hover:bg-indigo-700 text-white",
    unreadBadgeClass: "bg-indigo-600 text-white",
    iconAccentClass: "text-indigo-600 dark:text-indigo-400",
    senderNameClass: "text-indigo-700 dark:text-indigo-400",
  },
  amber: {
    id: "amber",
    labelBn: "সোনালি (অ্যাম্বার)",
    swatchClass: "bg-amber-600",
    mineBubbleClass: "bg-amber-600 text-white",
    mineTimeClass: "text-amber-100/90",
    mineLinkClass: "text-amber-100",
    activeListClass: "bg-amber-50/90 dark:bg-amber-950/40 border-l-2 border-l-amber-600",
    primaryButtonClass: "bg-amber-600 hover:bg-amber-700 text-white",
    unreadBadgeClass: "bg-amber-600 text-white",
    iconAccentClass: "text-amber-600 dark:text-amber-400",
    senderNameClass: "text-amber-700 dark:text-amber-400",
  },
  slate: {
    id: "slate",
    labelBn: "ক্লাসিক (স্লেট)",
    swatchClass: "bg-slate-700",
    mineBubbleClass: "bg-slate-800 text-white dark:bg-slate-700",
    mineTimeClass: "text-slate-300",
    mineLinkClass: "text-slate-200",
    activeListClass: "bg-slate-100 dark:bg-slate-800/80 border-l-2 border-l-slate-700",
    primaryButtonClass: "bg-slate-800 hover:bg-slate-900 text-white dark:bg-slate-700 dark:hover:bg-slate-600",
    unreadBadgeClass: "bg-slate-800 text-white dark:bg-slate-600",
    iconAccentClass: "text-slate-700 dark:text-slate-300",
    senderNameClass: "text-slate-700 dark:text-slate-300",
  },
};
