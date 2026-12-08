"use server";

import { revalidatePath } from "next/cache";
import { createClient, getWebAppSession } from "@/lib/supabase/server";
import { requirePermission } from "@/lib/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import {
  getKitabIncludeHifz,
  getModuleClassScope,
  normalizeModuleScopeIds,
  saveKitabIncludeHifz,
  saveModuleClassScope,
  type ScopedModuleKey,
} from "@/lib/module-scope";

const PORTAL_ROLES = ["parent", "student", "guardian"];

const MODULE_SCOPE_LABELS: Record<ScopedModuleKey, string> = {
  noorani: "নূরানী ও তাজবীদ ট্র্যাকার",
  hifz: "হিফজ মডিউল",
};

/**
 * Returns the current tenant's class scope for a module (`null` = all classes)
 * along with whether the signed-in user has permission to edit settings.
 */
export async function getModuleClassScopeAction(
  module: ScopedModuleKey
): Promise<{
  classIds: string[] | null;
  canEdit: boolean;
}> {
  try {
    const supabase = await createClient();
    const verified = await getWebAppSession(supabase);
    const madrasaId = verified?.session?.madrasa_id as string | undefined;
    if (!verified?.user || !madrasaId) {
      return { classIds: null, canEdit: false };
    }

    const [classIds, perm] = await Promise.all([
      getModuleClassScope(madrasaId, module),
      requirePermission({
        userId: verified.user.id,
        madrasaId,
        permissions: ["settings.edit", "settings.manage", "academic.manage"],
        roles: ["super_admin", "admin", "muhtamim"],
        denyRoles: PORTAL_ROLES,
      }),
    ]);

    return {
      classIds,
      canEdit: Boolean(perm.allowed),
    };
  } catch (err) {
    console.error("getModuleClassScopeAction error:", err);
    return { classIds: null, canEdit: false };
  }
}

/**
 * Persists the class (jamaat) scope for Noorani or Hifz in `madrasa_settings`.
 * Requires settings permission (super_admin / admin / muhtamim or settings.edit/manage).
 */
export async function saveModuleClassScopeAction(
  module: ScopedModuleKey,
  classIds: string[] | null
): Promise<{
  success?: boolean;
  classIds?: string[] | null;
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const verified = await getWebAppSession(supabase);
    const madrasaId = verified?.session?.madrasa_id as string | undefined;
    if (!verified?.user || !madrasaId) {
      return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };
    }

    const perm = await requirePermission({
      userId: verified.user.id,
      madrasaId,
      permissions: ["settings.edit", "settings.manage", "academic.manage"],
      roles: ["super_admin", "admin", "muhtamim"],
      denyRoles: PORTAL_ROLES,
      errorMessage: "মডিউল জামাত-স্কোপ পরিবর্তন করার অনুমতি আপনার নেই।",
    });

    if (!perm.allowed) {
      return {
        error: perm.error || "মডিউল জামাত-স্কোপ পরিবর্তন করার অনুমতি আপনার নেই।",
      };
    }

    const normalized = normalizeModuleScopeIds(classIds);
    const saved = await saveModuleClassScope(
      madrasaId,
      module,
      normalized,
      verified.user.id
    );

    if (!saved.ok) {
      return { error: "সেটিংস সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    const label = MODULE_SCOPE_LABELS[module];
    await logAuditEvent({
      madrasaId,
      actorId: verified.user.id,
      actorName:
        perm.context?.profile?.fullName || verified.user.email || "অ্যাডমিন",
      actorEmail: verified.user.email || null,
      actorRole: perm.context?.role || null,
      module: "academic",
      action: "MODULE_CLASS_SCOPE_UPDATED",
      entityType: "module_scope",
      entityId: module,
      entityLabel: label,
      summary: `${label}-এর জামাত-স্কোপ হালনাগাদ করা হয়েছে (${
        normalized === null
          ? "সকল জামাত (ডিফল্ট)"
          : `${normalized.length}টি জামাত নির্বাচিত`
      })।`,
      newValue: { module, class_ids: normalized },
      severity: "INFO",
    }).catch(() => {});

    revalidatePath("/dashboard/noorani");
    revalidatePath("/dashboard/hifz");
    revalidatePath("/dashboard/hifz/report");
    revalidatePath("/teacher-portal/hifz");

    return { success: true, classIds: normalized };
  } catch (err: any) {
    console.error("saveModuleClassScopeAction error:", err);
    return {
      error: err?.message || "সেটিংস সংরক্ষণ করতে সমস্যা হয়েছে।",
    };
  }
}

/**
 * Returns the current tenant's `kitab_include_hifz` setting (`false` by default)
 * along with whether the signed-in user has permission to edit settings.
 */
export async function getKitabIncludeHifzAction(): Promise<{
  includeHifz: boolean;
  canEdit: boolean;
}> {
  try {
    const supabase = await createClient();
    const verified = await getWebAppSession(supabase);
    const madrasaId = verified?.session?.madrasa_id as string | undefined;
    if (!verified?.user || !madrasaId) {
      return { includeHifz: false, canEdit: false };
    }

    const [includeHifz, perm] = await Promise.all([
      getKitabIncludeHifz(madrasaId),
      requirePermission({
        userId: verified.user.id,
        madrasaId,
        permissions: ["settings.edit", "settings.manage", "academic.manage"],
        roles: ["super_admin", "admin", "muhtamim"],
        denyRoles: PORTAL_ROLES,
      }),
    ]);

    return {
      includeHifz,
      canEdit: Boolean(perm.allowed),
    };
  } catch (err) {
    console.error("getKitabIncludeHifzAction error:", err);
    return { includeHifz: false, canEdit: false };
  }
}

/**
 * Persists the per-tenant `kitab_include_hifz` toggle inside `madrasa_settings`
 * (`namespace = "module_scope"`, `setting_key = "module_scope"`).
 * Requires settings/academic admin permission (same guard as module class scope).
 */
export async function saveKitabIncludeHifzAction(
  includeHifz: boolean
): Promise<{
  success?: boolean;
  includeHifz?: boolean;
  error?: string;
}> {
  try {
    const supabase = await createClient();
    const verified = await getWebAppSession(supabase);
    const madrasaId = verified?.session?.madrasa_id as string | undefined;
    if (!verified?.user || !madrasaId) {
      return { error: "অননুমোদিত অ্যাক্সেস। অনুগ্রহ করে লগইন করুন।" };
    }

    const perm = await requirePermission({
      userId: verified.user.id,
      madrasaId,
      permissions: ["settings.edit", "settings.manage", "academic.manage"],
      roles: ["super_admin", "admin", "muhtamim"],
      denyRoles: PORTAL_ROLES,
      errorMessage: "কিতাব মডিউলের সেটিংস পরিবর্তন করার অনুমতি আপনার নেই।",
    });

    if (!perm.allowed) {
      return {
        error: perm.error || "কিতাব মডিউলের সেটিংস পরিবর্তন করার অনুমতি আপনার নেই।",
      };
    }

    const normalized = Boolean(includeHifz);
    const saved = await saveKitabIncludeHifz(
      madrasaId,
      normalized,
      verified.user.id
    );

    if (!saved.ok) {
      return { error: "সেটিংস সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId,
      actorId: verified.user.id,
      actorName:
        perm.context?.profile?.fullName || verified.user.email || "অ্যাডমিন",
      actorEmail: verified.user.email || null,
      actorRole: perm.context?.role || null,
      module: "academic",
      action: "KITAB_INCLUDE_HIFZ_UPDATED",
      entityType: "module_scope",
      entityId: "kitab_include_hifz",
      entityLabel: "কিতাব মডিউল",
      summary: normalized
        ? "কিতাব তালিকায় হিফজ শিক্ষার্থীদের অন্তর্ভুক্তি চালু করা হয়েছে।"
        : "কিতাব তালিকায় হিফজ শিক্ষার্থীদের অন্তর্ভুক্তি বন্ধ করা হয়েছে।",
      newValue: { kitab_include_hifz: normalized },
      severity: "INFO",
    }).catch(() => {});

    revalidatePath("/dashboard/kitab");
    revalidatePath("/teacher-portal/kitab");

    return { success: true, includeHifz: saved.kitab_include_hifz };
  } catch (err: any) {
    console.error("saveKitabIncludeHifzAction error:", err);
    return {
      error: err?.message || "সেটিংস সংরক্ষণ করতে সমস্যা হয়েছে।",
    };
  }
}
