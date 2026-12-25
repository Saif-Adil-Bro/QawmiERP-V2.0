"use server";

import { hasRole, linkedStudents, webIdentity } from "@/lib/portal/identity";
import { studentRoles } from "@/lib/portal/rules";
import {
  generateTelegramLinkCode,
  getUserTelegramLinkStatus,
  unlinkTelegramForUser,
} from "@/lib/notifications/telegram";

export interface PortalTelegramStatus {
  configured: boolean;
  botUsername: string | null;
  linked: boolean;
  linkedAt: string | null;
  telegramUsername: string | null;
}

export async function getMyTelegramLinkStatusAction(): Promise<
  PortalTelegramStatus & { error?: string }
> {
  const i = await webIdentity();
  if (!i || !i.tenant || !i.user?.id) {
    return {
      configured: false,
      botUsername: null,
      linked: false,
      linkedAt: null,
      telegramUsername: null,
      error: "অননুমোদিত অ্যাক্সেস।",
    };
  }

  return getUserTelegramLinkStatus({
    madrasaId: i.tenant,
    userId: i.user.id,
  });
}

export async function generateMyTelegramLinkCodeAction(
  requestedStudentId?: string | null,
): Promise<
  | {
      success: true;
      code: string;
      expiresAt: string;
      botUsername: string | null;
      deepLink: string | null;
    }
  | { success: false; error: string }
> {
  const i = await webIdentity();
  if (!i || !i.tenant || !i.user?.id) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস।" };
  }

  let verifiedStudentId: string | null = null;
  const cleanRequested = requestedStudentId ? String(requestedStudentId).trim() : "";

  if (hasRole(i, studentRoles)) {
    const linked = await linkedStudents(i, cleanRequested || null);
    if (!linked.isAdminPreview) {
      const allowedIds = new Set(
        (linked.students || []).map((s: any) => String(s?.id || "").trim()).filter(Boolean),
      );
      if (cleanRequested) {
        if (!allowedIds.has(cleanRequested)) {
          return { success: false, error: "এই শিক্ষার্থীর সাথে আপনার সংযোগ নেই।" };
        }
        verifiedStudentId = cleanRequested;
      } else {
        verifiedStudentId = linked.child?.id ? String(linked.child.id) : null;
      }
    }
  }

  const res = await generateTelegramLinkCode({
    madrasaId: i.tenant,
    userId: i.user.id,
    studentId: verifiedStudentId,
  });

  if (!res.ok) {
    return { success: false, error: res.error };
  }

  return {
    success: true,
    code: res.code,
    expiresAt: res.expiresAt,
    botUsername: res.botUsername,
    deepLink: res.deepLink,
  };
}

export async function unlinkMyTelegramAction(): Promise<{
  success: boolean;
  error?: string;
}> {
  const i = await webIdentity();
  if (!i || !i.tenant || !i.user?.id) {
    return { success: false, error: "অননুমোদিত অ্যাক্সেস।" };
  }

  const ok = await unlinkTelegramForUser({
    madrasaId: i.tenant,
    userId: i.user.id,
  });
  if (!ok) {
    return { success: false, error: "টেলিগ্রাম সংযোগ বিচ্ছিন্ন করা যায়নি।" };
  }
  return { success: true };
}
