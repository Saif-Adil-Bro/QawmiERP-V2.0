import { clearLocalAiHistory } from "./ai/chat-history";
import { studentRoles, teacherRoles } from "./portal/rules";
import { Preferences } from "@capacitor/preferences";

export type PortalRole =
  "student" | "guardian" | "parent" | "teacher" | "hifz_teacher" | string;

export interface OfflineAuthSession {
  accessToken: string;
  refreshToken?: string;
  role: PortalRole;
  roles?: string[];
  madrasaId: string;
  userId: string;
  fullName?: string;
  email?: string;
  redirectUrl: string;
  savedAt: number;
}

const AUTH_PREF_KEY = "qawmi_offline_auth_session";

export function ownerKey(
  s?: Pick<OfflineAuthSession, "madrasaId" | "userId" | "role"> | null,
) {
  return s?.userId && s.madrasaId
    ? `${s.madrasaId}:${s.userId}:${resolvePortalTypeFromRole(s.role)}`
    : "";
}
export function browserSession(): OfflineAuthSession | null {
  try {
    return JSON.parse(window.localStorage.getItem(AUTH_PREF_KEY) || "null");
  } catch {
    return null;
  }
}
function sessionOwnerKeys(
  s?: Pick<OfflineAuthSession, "madrasaId" | "userId" | "role" | "roles"> | null,
): string[] {
  if (!s?.madrasaId || !s?.userId) return [];
  const keys = new Set<string>();
  const primary = ownerKey(s);
  if (primary) keys.add(primary);
  for (const portal of resolvePortalTypesFromRoles(s.role, s.roles)) {
    keys.add(`${s.madrasaId}:${s.userId}:${portal}`);
  }
  return Array.from(keys);
}

export async function saveOfflineAuthSession(
  session: OfflineAuthSession,
): Promise<void> {
  if (typeof window === "undefined") return;
  const previous = browserSession();
  const sameAccount =
    previous &&
    previous.madrasaId === session.madrasaId &&
    previous.userId === session.userId;
  const tenantChanged = Boolean(
    previous?.madrasaId &&
      session.madrasaId &&
      previous.madrasaId !== session.madrasaId,
  );
  const accountChanged = Boolean(
    previous &&
      previous.madrasaId &&
      previous.userId &&
      !sameAccount,
  );

  // If tenant or signed-in user changed on this device, clear previous local Dexie cache & AI chat history immediately
  if (accountChanged) {
    clearLocalAiHistory();
    if (typeof indexedDB !== "undefined") {
      try {
        const { clearOfflineDataForOwners } = await import("./offlineDb");
        await clearOfflineDataForOwners(sessionOwnerKeys(previous), {
          includeQueues: tenantChanged,
        });
      } catch {
        // Non-fatal in environments without IndexedDB
      }
    }
    try {
      window.localStorage.removeItem("qawmi_last_full_pull_at");
    } catch {}
  }

  const mergedRoles = Array.from(
    new Set(
      [
        ...(Array.isArray(sameAccount ? previous.roles : undefined) ? previous!.roles! : []),
        ...(Array.isArray(session.roles) ? session.roles : []),
        session.role,
        sameAccount ? previous?.role : undefined,
      ]
        .map((r) => String(r || "").toLowerCase().trim())
        .filter(Boolean),
    ),
  );
  if (sameAccount && !session.accessToken) {
    session = {
      ...previous,
      ...session,
      roles: mergedRoles,
      accessToken: previous.accessToken,
    };
  } else {
    session = { ...session, roles: mergedRoles };
  }
  const serialized = JSON.stringify(session);
  try {
    window.localStorage.setItem(AUTH_PREF_KEY, serialized);
    if (session.accessToken)
      window.localStorage.setItem("qawmi_access_token", session.accessToken);
    else window.localStorage.removeItem("qawmi_access_token");
  } catch {}
  try {
    await Preferences.set({ key: AUTH_PREF_KEY, value: serialized });
  } catch {}
}

export async function getOfflineAuthSession(): Promise<OfflineAuthSession | null> {
  if (typeof window === "undefined") return null;

  const current = browserSession();
  if (current) return current;
  try {
    const { value } = await Preferences.get({ key: AUTH_PREF_KEY });
    if (value) {
      const parsed = JSON.parse(value) as OfflineAuthSession;
      if (parsed && parsed.userId && parsed.role) return parsed;
    }
  } catch {
    // Ignore Preferences error and fallback to localStorage
  }

  try {
    const raw = window.localStorage.getItem(AUTH_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as OfflineAuthSession;
      if (parsed && parsed.userId && parsed.role) return parsed;
    }
  } catch {
    // Ignore JSON parse error
  }

  return null;
}

export async function clearOfflineAuthSession(): Promise<void> {
  if (typeof window === "undefined") return;

  const current = browserSession();
  const owners = sessionOwnerKeys(current);
  clearLocalAiHistory();
  try {
    window.localStorage.removeItem(AUTH_PREF_KEY);
    window.localStorage.removeItem("qawmi_access_token");
    window.localStorage.removeItem("qawmi_perm_summary");
    window.localStorage.removeItem("qawmi_perm_profile");
    window.localStorage.removeItem("qawmi_last_full_pull_at");
  } catch {}
  try {
    await Preferences.remove({ key: AUTH_PREF_KEY });
  } catch {}
  // A fresh login in the same tab is a new family-alert session.
  try {
    for (const key of Object.keys(window.sessionStorage))
      if (key.startsWith("health-seen:")) window.sessionStorage.removeItem(key);
  } catch { /* storage can be unavailable in private browsing */ }
  // Clear all cached Dexie entity tables, syncMeta revisions/cursors, and private portal data.
  // Pending writes stay quarantined in the owner's database for their next verified login.
  if (owners.length > 0 && typeof indexedDB !== "undefined") {
    const { clearOfflineDataForOwners } = await import("./offlineDb");
    await clearOfflineDataForOwners(owners, { includeQueues: false });
  }
}

/**
 * Ensures any stale local Dexie cache from a previous tenant or user is wiped
 * immediately when the server-authenticated session belongs to a different
 * `madrasaId` or `userId` (even without an explicit logout click).
 */
export async function reconcileOfflineTenantSession(active: {
  madrasaId?: string | null;
  userId?: string | null;
}): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const activeMadrasaId = String(active?.madrasaId || "").trim();
  const activeUserId = String(active?.userId || "").trim();
  if (!activeMadrasaId || !activeUserId) return false;

  const previous = browserSession();
  if (!previous?.madrasaId || !previous?.userId) return false;

  const tenantChanged = previous.madrasaId !== activeMadrasaId;
  const userChanged = previous.userId !== activeUserId;
  if (!tenantChanged && !userChanged) return false;

  const prevOwners = sessionOwnerKeys(previous);
  clearLocalAiHistory();
  try {
    window.localStorage.removeItem(AUTH_PREF_KEY);
    window.localStorage.removeItem("qawmi_access_token");
    window.localStorage.removeItem("qawmi_last_full_pull_at");
  } catch {}
  try {
    await Preferences.remove({ key: AUTH_PREF_KEY });
  } catch {}
  if (prevOwners.length > 0 && typeof indexedDB !== "undefined") {
    const { clearOfflineDataForOwners } = await import("./offlineDb");
    await clearOfflineDataForOwners(prevOwners, { includeQueues: tenantChanged });
  }
  return true;
}

export function resolvePortalTypeFromRole(
  role?: string | null,
): "teacher" | "student" | "admin" {
  const normalized = String(role || "").toLowerCase();
  if (teacherRoles.includes(normalized)) {
    return "teacher";
  }
  if (studentRoles.includes(normalized)) {
    return "student";
  }
  return "admin";
}

export function resolvePortalTypesFromRoles(
  role?: string | null,
  roles?: string[] | null,
): Array<"teacher" | "student" | "admin"> {
  const all = Array.from(
    new Set(
      [role, ...(Array.isArray(roles) ? roles : [])]
        .map((r) => String(r || "").toLowerCase().trim())
        .filter(Boolean),
    ),
  );
  const portals = new Set<"teacher" | "student" | "admin">();
  for (const r of all) {
    if (teacherRoles.includes(r)) portals.add("teacher");
    else if (studentRoles.includes(r)) portals.add("student");
    else portals.add("admin");
  }
  if (!portals.size) portals.add("admin");
  return Array.from(portals);
}

export function sessionSupportsPortal(
  session: Pick<OfflineAuthSession, "role" | "roles"> | null | undefined,
  portal: "teacher" | "student" | "admin",
): boolean {
  if (!session) return false;
  return resolvePortalTypesFromRoles(session.role, session.roles).includes(portal);
}

export function portalOwnerKey(
  session: Pick<OfflineAuthSession, "madrasaId" | "userId" | "role" | "roles"> | null | undefined,
  portal: "teacher" | "student" | "admin",
): string {
  if (!session?.madrasaId || !session?.userId) return "";
  if (!sessionSupportsPortal(session, portal)) return ownerKey(session);
  return `${session.madrasaId}:${session.userId}:${portal}`;
}

export function sessionMatchesExpectedOwner(
  session: Pick<OfflineAuthSession, "madrasaId" | "userId" | "role" | "roles"> | null | undefined,
  expectedOwner: string,
): boolean {
  if (!session || !expectedOwner) return false;
  if (ownerKey(session) === expectedOwner) return true;
  const parts = expectedOwner.split(":");
  if (parts.length !== 3) return false;
  const [madrasaId, userId, portal] = parts;
  if (portal !== "teacher" && portal !== "student" && portal !== "admin") return false;
  return (
    session.madrasaId === madrasaId &&
    session.userId === userId &&
    sessionSupportsPortal(session, portal)
  );
}

