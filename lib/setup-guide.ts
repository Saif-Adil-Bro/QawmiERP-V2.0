/**
 * FOLLOWUP130 — Quick Setup Guide: step definitions + pure progress derivation.
 *
 * CLIENT-SAFE: no server imports in this module. Server-side signal gathering
 * lives in `lib/setup-guide-server.ts`; this file only turns a plain signals
 * object into step states, so it can be imported from client components and
 * unit-tested without a database.
 *
 * Completion is always derived from real tenant data (see the server module
 * for where each signal is read). There are no stored checkboxes.
 */

export const SETUP_GUIDE_NAMESPACE = "setup_guide";
export const SETUP_GUIDE_SETTING_KEY = "state";

export type SetupStepId =
  | "profile"
  | "session"
  | "classes"
  | "teachers"
  | "students"
  | "fees"
  | "website"
  | "users";

export interface SetupStepDef {
  id: SetupStepId;
  titleBn: string;
  whyBn: string;
  /** Existing page where the actual work is done — the guide adds no forms. */
  href: string;
  /** Optional steps are shown but never counted in the progress total. */
  optional?: boolean;
  /** Label for the step's action button on the setup page. */
  actionBn: string;
}

export const SETUP_STEPS: SetupStepDef[] = [
  {
    id: "profile",
    titleBn: "প্রতিষ্ঠানের তথ্য ও লোগো",
    whyBn: "নাম-ঠিকানা, মোবাইল ও লোগো রশিদ, আইডি কার্ড আর ওয়েবসাইটে দেখাবে",
    href: "/dashboard/settings",
    actionBn: "তথ্য দিন",
  },
  {
    id: "session",
    titleBn: "শিক্ষাবর্ষ (সেশন) তৈরি",
    whyBn: "ভর্তি, হাজিরা আর ফি — সবকিছুই কোনো না কোনো সেশনের আওতায় থাকে",
    href: "/dashboard/academic/sessions",
    actionBn: "সেশন তৈরি করুন",
  },
  {
    id: "classes",
    titleBn: "জামাত / শ্রেণি তৈরি",
    whyBn: "শিক্ষার্থী ভর্তির আগে জামাত থাকতে হবে",
    href: "/dashboard/classes",
    actionBn: "জামাত যোগ করুন",
  },
  {
    id: "teachers",
    titleBn: "শিক্ষক যোগ করুন",
    whyBn: "হাজিরা, রুটিন ও নম্বর দিতে শিক্ষক তালিকা লাগবে",
    href: "/dashboard/teachers",
    actionBn: "যোগ করুন",
  },
  {
    id: "students",
    titleBn: "শিক্ষার্থী ভর্তি করুন",
    whyBn: "ভর্তি ফর্ম থেকে বা তালিকায় সরাসরি যোগ করে",
    href: "/dashboard/admissions",
    actionBn: "ভর্তি করুন",
  },
  {
    id: "fees",
    titleBn: "ফি কাঠামো সাজান",
    whyBn: "মাসিক বেতন ও অন্যান্য ফি-র হার নিজের মতো ঠিক করে নিন",
    href: "/dashboard/accounting/structure",
    actionBn: "সাজান",
  },
  {
    id: "website",
    titleBn: "ওয়েবসাইট চালু করুন",
    whyBn: "নিজের ঠিকানা (স্লাগ) বেছে নিলেই পাবলিক সাইট লাইভ হবে",
    href: "/dashboard/settings/website",
    actionBn: "চালু করুন",
  },
  {
    id: "users",
    titleBn: "আরও ব্যবহারকারী যোগ করুন",
    whyBn: "হিসাবরক্ষক বা অফিস সহকারীর জন্য আলাদা লগইন দিন",
    href: "/dashboard/users",
    optional: true,
    actionBn: "যোগ করুন",
  },
];

/** Plain signals gathered server-side from real tenant data. */
export interface SetupSignals {
  /** madrasas row: address, phone and logo_url all present. */
  profileComplete: boolean;
  sessionsCount: number;
  classesCount: number;
  teachersCount: number;
  studentsCount: number;
  /** Stored fee types exist (metadata fee_types or fee_types table). */
  feeCustomized: boolean;
  /** At least one fee bill exists (metadata student_fees or student_fees table). */
  feeGenerated: boolean;
  /** Stored fee structures exist (metadata fee_structures or fee_structures table). */
  feeStructured: boolean;
  /** True for new post-FOLLOWUP135 tenants with presets_state="empty" (no virtual default fees running). */
  presetsEmpty?: boolean;
  /** Website slug set AND website enabled. */
  websiteLive: boolean;
  usersCount: number;
}

export const EMPTY_SETUP_SIGNALS: SetupSignals = {
  profileComplete: false,
  sessionsCount: 0,
  classesCount: 0,
  teachersCount: 0,
  studentsCount: 0,
  feeCustomized: false,
  feeGenerated: false,
  feeStructured: false,
  presetsEmpty: false,
  websiteLive: false,
  usersCount: 0,
};

export interface SetupStepState {
  def: SetupStepDef;
  done: boolean;
  /** First incomplete counted step — the one the UI highlights. */
  isCurrent: boolean;
  /** Fees step only: true for grandfathered tenants running built-in default fees; always false for empty-start tenants. */
  feeSoft?: boolean;
}

export interface SetupProgress {
  steps: SetupStepState[];
  /** Completed counted (non-optional, visible) steps. */
  doneCount: number;
  /** Total counted (non-optional, visible) steps. */
  totalCount: number;
  percent: number;
  /** True when every counted visible step is done (or none are visible). */
  isComplete: boolean;
  /** First incomplete counted step, if any. */
  nextStep: SetupStepDef | null;
}

function isStepDone(id: SetupStepId, s: SetupSignals): boolean {
  switch (id) {
    case "profile":
      return s.profileComplete;
    case "session":
      return s.sessionsCount >= 1;
    case "classes":
      return s.classesCount >= 1;
    case "teachers":
      return s.teachersCount >= 1;
    case "students":
      return s.studentsCount >= 1;
    case "fees":
      return s.feeCustomized || s.feeGenerated || s.feeStructured;
    case "website":
      return s.websiteLive;
    case "users":
      return s.usersCount >= 2;
    default:
      return false;
  }
}

/**
 * Derives step states + progress from signals. Steps listed in
 * `hiddenStepIds` (e.g. their target module is blocked for this user) are
 * dropped entirely and never counted.
 */
export function deriveSetupProgress(
  signals: SetupSignals,
  hiddenStepIds?: Iterable<string> | null
): SetupProgress {
  const hidden = new Set<string>(hiddenStepIds ? [...hiddenStepIds] : []);
  const visible = SETUP_STEPS.filter((step) => !hidden.has(step.id));

  const counted = visible.filter((step) => !step.optional);
  const doneCounted = counted.filter((step) => isStepDone(step.id, signals));
  const totalCount = counted.length;
  const doneCount = doneCounted.length;
  const isComplete = totalCount === 0 || doneCount === totalCount;
  const nextStepDef =
    counted.find((step) => !isStepDone(step.id, signals)) || null;

  const steps: SetupStepState[] = visible.map((def) => {
    const done = isStepDone(def.id, signals);
    return {
      def,
      done,
      isCurrent: !done && nextStepDef?.id === def.id,
      feeSoft: def.id === "fees" ? !done && !signals.presetsEmpty : undefined,
    };
  });

  return {
    steps,
    doneCount,
    totalCount,
    percent: totalCount === 0 ? 100 : Math.round((doneCount / totalCount) * 100),
    isComplete,
    nextStep: nextStepDef,
  };
}
