"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { writeGuard } from "@/lib/action-authorization";
import { toDhakaDateString } from "@/lib/date-utils";
import { getMadrasaMetadata, saveMadrasaMetadata } from "@/lib/sessions";
import { getMadrasaInfo } from "@/lib/getMadrasaInfo";
import { logAuditEvent } from "@/lib/audit-log";
import {
  COMMITTEE_TYPE_LABELS,
  MAX_COMMITTEE_MEETINGS,
  enforceMeetingRetentionCap,
  normalizeCommitteeStore,
  normalizeCommitteeType,
  normalizeDecisions,
  validateAttendeeMemberIds,
  validateMemberPhotoUrl,
  type CommitteeMeetingRecord,
  type CommitteeMember,
  type CommitteeRecord,
  type CommitteeType,
} from "@/lib/committees";

export interface CommitteeStaffOption {
  id: string;
  name: string;
  designation?: string;
  phone?: string;
}

export interface CommitteeMadrasaInfo {
  name: string;
  address: string;
  phone: string;
  logo_url: string;
  registration_no: string;
}

export interface CommitteesWorkspaceData {
  committees: CommitteeRecord[];
  meetings: CommitteeMeetingRecord[];
  staff: CommitteeStaffOption[];
  todayDate: string;
  madrasaName: string;
  madrasaInfo: CommitteeMadrasaInfo;
}

const COMMITTEES_PATH = "/dashboard/committees";

const EMPTY_MADRASA_INFO: CommitteeMadrasaInfo = {
  name: "মাদ্রাসা",
  address: "",
  phone: "",
  logo_url: "",
  registration_no: "",
};

/**
 * Loads committees, meetings, staff options, and Dhaka today date
 * scoped strictly to the authenticated caller's madrasa metadata (`meta.committees`).
 */
export async function getCommitteesWorkspaceData(): Promise<CommitteesWorkspaceData> {
  const guard = await writeGuard("approvalsRead");
  const todayDate = toDhakaDateString();
  if (!guard.allowed || !guard.madrasaId) {
    return {
      committees: [],
      meetings: [],
      staff: [],
      todayDate,
      madrasaName: EMPTY_MADRASA_INFO.name,
      madrasaInfo: { ...EMPTY_MADRASA_INFO },
    };
  }

  try {
    const [meta, profile] = await Promise.all([
      getMadrasaMetadata(guard.madrasaId),
      getMadrasaInfo(guard.madrasaId).catch(() => null),
    ]);
    const store = normalizeCommitteeStore(meta.committees);

    const profileName =
      profile && (profile.id || (profile.name && profile.name !== "মাদরাসা"))
        ? String(profile.name || "").trim()
        : "";
    const metaName = String(meta?.madrasa_name || meta?.name || "").trim();
    const resolvedName = profileName || metaName || "মাদ্রাসা";

    const madrasaInfo: CommitteeMadrasaInfo = {
      name: resolvedName,
      address: String(profile?.address || "").trim(),
      phone: String(profile?.phone || "").trim(),
      logo_url: String(profile?.logo_url || "").trim(),
      registration_no: String(profile?.registration_no || profile?.reg_no || "").trim(),
    };
    const madrasaName = madrasaInfo.name;

    let staff: CommitteeStaffOption[] = [];
    try {
      const { getStaffRoster } = await import("@/app/actions/staff");
      const roster = await getStaffRoster();
      staff = (roster || [])
        .map((m: any) => ({
          id: String(m.id),
          name: `${m.first_name || ""} ${m.last_name || ""}`.trim() || String(m.id),
          designation: m.designation ? String(m.designation) : undefined,
          phone: m.phone ? String(m.phone) : undefined,
        }))
        .filter((s) => s.id && s.name);
    } catch {
      staff = [];
    }

    return {
      committees: store.committees,
      meetings: store.meetings,
      staff,
      todayDate,
      madrasaName,
      madrasaInfo,
    };
  } catch (error) {
    console.error("Error fetching committees workspace data:", error);
    return {
      committees: [],
      meetings: [],
      staff: [],
      todayDate,
      madrasaName: EMPTY_MADRASA_INFO.name,
      madrasaInfo: { ...EMPTY_MADRASA_INFO },
    };
  }
}

/**
 * Creates a new committee under `meta.committees.committees`.
 */
export async function createCommittee(input: {
  name: string;
  type: CommitteeType;
  formed_date?: string;
}): Promise<{ success?: boolean; committee?: CommitteeRecord; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const name = String(input?.name || "").trim();
  const type = normalizeCommitteeType(input?.type);
  const formedDate =
    String(input?.formed_date || toDhakaDateString()).trim() || toDhakaDateString();

  if (!name) return { error: "কমিটির নাম আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const nowIso = new Date().toISOString();

    const committee: CommitteeRecord = {
      id: `cmt_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      name,
      type,
      formed_date: formedDate,
      is_active: true,
      created_by: String(guard.userId),
      members: [],
      created_at: nowIso,
      updated_at: nowIso,
    };

    meta.committees = {
      committees: [committee, ...store.committees],
      meetings: store.meetings,
    };
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "COMMITTEE_CREATED",
      entityType: "committee",
      entityId: committee.id,
      entityLabel: committee.name,
      summary: `নতুন কমিটি তৈরি: ${committee.name} (${COMMITTEE_TYPE_LABELS[type]}, গঠন: ${formedDate})`,
      newValue: {
        id: committee.id,
        name: committee.name,
        type: committee.type,
        formed_date: committee.formed_date,
      },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true, committee };
  } catch (error: any) {
    return { error: error?.message || "কমিটি সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Updates committee name, type, formed_date, or active status.
 */
export async function updateCommittee(
  committeeId: string,
  input: {
    name?: string;
    type?: CommitteeType;
    formed_date?: string;
    is_active?: boolean;
  }
): Promise<{ success?: boolean; committee?: CommitteeRecord; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(committeeId || "").trim();
  if (!id) return { error: "কমিটি আইডি আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const idx = store.committees.findIndex((c) => c.id === id);
    if (idx === -1) return { error: "কমিটি খুঁজে পাওয়া যায়নি।" };

    const prev = store.committees[idx];
    const nextName =
      input.name !== undefined ? String(input.name).trim() : prev.name;
    if (!nextName) return { error: "কমিটির নাম খালি রাখা যাবে না।" };

    const updated: CommitteeRecord = {
      ...prev,
      name: nextName,
      type: input.type !== undefined ? normalizeCommitteeType(input.type) : prev.type,
      formed_date:
        input.formed_date !== undefined
          ? String(input.formed_date).trim() || prev.formed_date
          : prev.formed_date,
      is_active:
        input.is_active !== undefined ? Boolean(input.is_active) : prev.is_active,
      updated_at: new Date().toISOString(),
    };

    store.committees[idx] = updated;
    meta.committees = store;
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "COMMITTEE_UPDATED",
      entityType: "committee",
      entityId: updated.id,
      entityLabel: updated.name,
      summary: `কমিটি আপডেট: ${updated.name} (স্ট্যাটাস: ${updated.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"})`,
      oldValue: { name: prev.name, type: prev.type, is_active: prev.is_active },
      newValue: { name: updated.name, type: updated.type, is_active: updated.is_active },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true, committee: updated };
  } catch (error: any) {
    return { error: error?.message || "কমিটি আপডেট ব্যর্থ হয়েছে।" };
  }
}

/**
 * Adds a member (staff-linked or community free-name) to a committee.
 */
export async function addCommitteeMember(
  committeeId: string,
  input: {
    name: string;
    role: string;
    staff_id?: string | null;
    phone?: string;
    photo_url?: string | null;
  }
): Promise<{ success?: boolean; member?: CommitteeMember; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(committeeId || "").trim();
  const name = String(input?.name || "").trim();
  const role = String(input?.role || "সদস্য").trim() || "সদস্য";
  const staffId = input?.staff_id ? String(input.staff_id).trim() : null;
  const phone = String(input?.phone || "").trim();

  if (!id) return { error: "কমিটি আইডি আবশ্যক।" };
  if (!name) return { error: "সদস্যের নাম আবশ্যক।" };

  const photoCheck = validateMemberPhotoUrl(input?.photo_url);
  if (!photoCheck.ok) return { error: photoCheck.error };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const idx = store.committees.findIndex((c) => c.id === id);
    if (idx === -1) return { error: "কমিটি খুঁজে পাওয়া যায়নি।" };

    const committee = store.committees[idx];
    const member: CommitteeMember = {
      id: `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      name,
      role,
      staff_id: staffId,
      phone,
      ...(photoCheck.url ? { photo_url: photoCheck.url } : {}),
    };

    committee.members = [...committee.members, member];
    committee.updated_at = new Date().toISOString();
    store.committees[idx] = committee;
    meta.committees = store;
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "COMMITTEE_UPDATED",
      entityType: "committee",
      entityId: committee.id,
      entityLabel: committee.name,
      summary: `${committee.name} কমিটিতে সদস্য যোগ: ${member.name} (${member.role})`,
      newValue: { added_member: member },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true, member };
  } catch (error: any) {
    return { error: error?.message || "সদস্য যোগ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Updates an existing committee member's details (including setting, changing, or clearing photo_url).
 */
export async function updateCommitteeMember(
  committeeId: string,
  memberId: string,
  input: {
    name?: string;
    role?: string;
    phone?: string;
    photo_url?: string | null;
  }
): Promise<{ success?: boolean; member?: CommitteeMember; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const cId = String(committeeId || "").trim();
  const mId = String(memberId || "").trim();
  if (!cId || !mId) return { error: "কমিটি ও সদস্য আইডি আবশ্যক।" };

  let nextPhotoUrl: string | undefined;
  const hasPhotoUpdate = input?.photo_url !== undefined;
  if (hasPhotoUpdate) {
    const photoCheck = validateMemberPhotoUrl(input.photo_url);
    if (!photoCheck.ok) return { error: photoCheck.error };
    nextPhotoUrl = photoCheck.url;
  }

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const idx = store.committees.findIndex((c) => c.id === cId);
    if (idx === -1) return { error: "কমিটি খুঁজে পাওয়া যায়নি।" };

    const committee = store.committees[idx];
    const mIdx = committee.members.findIndex((m) => m.id === mId);
    if (mIdx === -1) return { error: "সদস্য খুঁজে পাওয়া যায়নি।" };

    const prev = committee.members[mIdx];
    const nextName =
      input?.name !== undefined ? String(input.name).trim() : prev.name;
    if (!nextName) return { error: "সদস্যের নাম খালি রাখা যাবে না।" };

    const nextRole =
      input?.role !== undefined
        ? String(input.role).trim() || "সদস্য"
        : prev.role;
    const nextPhone =
      input?.phone !== undefined ? String(input.phone).trim() : prev.phone || "";
    const resolvedPhoto = hasPhotoUpdate ? nextPhotoUrl : prev.photo_url;

    const updated: CommitteeMember = {
      id: prev.id,
      name: nextName,
      role: nextRole,
      staff_id: prev.staff_id ?? null,
      phone: nextPhone,
      ...(resolvedPhoto ? { photo_url: resolvedPhoto } : {}),
    };

    committee.members = committee.members.map((m, i) => (i === mIdx ? updated : m));
    committee.updated_at = new Date().toISOString();
    store.committees[idx] = committee;
    meta.committees = store;
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "COMMITTEE_UPDATED",
      entityType: "committee",
      entityId: committee.id,
      entityLabel: committee.name,
      summary: `${committee.name} কমিটির সদস্য আপডেট: ${updated.name} (${updated.role})`,
      oldValue: { member: prev },
      newValue: { member: updated },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true, member: updated };
  } catch (error: any) {
    return { error: error?.message || "সদস্য আপডেট ব্যর্থ হয়েছে।" };
  }
}

/**
 * Removes a member from a committee.
 */
export async function removeCommitteeMember(
  committeeId: string,
  memberId: string
): Promise<{ success?: boolean; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const cId = String(committeeId || "").trim();
  const mId = String(memberId || "").trim();
  if (!cId || !mId) return { error: "কমিটি ও সদস্য আইডি আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const idx = store.committees.findIndex((c) => c.id === cId);
    if (idx === -1) return { error: "কমিটি খুঁজে পাওয়া যায়নি।" };

    const committee = store.committees[idx];
    const removed = committee.members.find((m) => m.id === mId);
    if (!removed) return { error: "সদস্য খুঁজে পাওয়া যায়নি।" };

    committee.members = committee.members.filter((m) => m.id !== mId);
    committee.updated_at = new Date().toISOString();
    store.committees[idx] = committee;
    meta.committees = store;
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "COMMITTEE_UPDATED",
      entityType: "committee",
      entityId: committee.id,
      entityLabel: committee.name,
      summary: `${committee.name} কমিটি থেকে সদস্য বাদ: ${removed.name} (${removed.role})`,
      oldValue: { removed_member: removed },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true };
  } catch (error: any) {
    return { error: error?.message || "সদস্য বাদ দেওয়া ব্যর্থ হয়েছে।" };
  }
}

/**
 * Schedules or records a committee meeting.
 * Enforces server-side attendee membership integrity and the 500-meeting retention cap.
 */
export async function recordCommitteeMeeting(input: {
  committee_id: string;
  date: string;
  time?: string;
  title: string;
  agenda?: string;
  minutes?: string;
  decisions?: string[];
  attendee_member_ids?: string[];
}): Promise<{ success?: boolean; meeting?: CommitteeMeetingRecord; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const committeeId = String(input?.committee_id || "").trim();
  const date = String(input?.date || "").trim();
  const time = String(input?.time || "").trim();
  const title = String(input?.title || "").trim();
  const agenda = String(input?.agenda || "").trim();
  const minutes = String(input?.minutes || "").trim();
  const decisions = normalizeDecisions(input?.decisions);

  if (!committeeId) return { error: "কমিটি নির্বাচন করুন।" };
  if (!date) return { error: "সভার তারিখ আবশ্যক।" };
  if (!title) return { error: "সভার শিরোনাম আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const committee = store.committees.find((c) => c.id === committeeId);
    if (!committee) return { error: "কমিটি খুঁজে পাওয়া যায়নি।" };

    // Server-side attendee integrity: every attendee ID must belong to this committee
    const attendeeCheck = validateAttendeeMemberIds(
      committee,
      input?.attendee_member_ids || []
    );
    if (!attendeeCheck.ok) {
      return { error: attendeeCheck.error };
    }

    const nowIso = new Date().toISOString();
    const meeting: CommitteeMeetingRecord = {
      id: `mtg_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
      committee_id: committee.id,
      date,
      time,
      title,
      agenda,
      minutes,
      decisions,
      attendee_member_ids: attendeeCheck.validIds,
      recorded_by: String(guard.userId),
      created_at: nowIso,
      updated_at: nowIso,
    };

    const cappedMeetings = enforceMeetingRetentionCap(
      [meeting, ...store.meetings],
      MAX_COMMITTEE_MEETINGS
    );

    meta.committees = {
      committees: store.committees,
      meetings: cappedMeetings,
    };
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "MEETING_RECORDED",
      entityType: "committee_meeting",
      entityId: meeting.id,
      entityLabel: `${committee.name} — ${meeting.title}`,
      summary: `সভা রেকর্ড: ${meeting.title} (${committee.name}, তারিখ: ${meeting.date}, সিদ্ধান্ত: ${decisions.length}টি)`,
      newValue: {
        id: meeting.id,
        committee_id: committee.id,
        date: meeting.date,
        title: meeting.title,
        decisions_count: decisions.length,
        attendees_count: attendeeCheck.validIds.length,
      },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true, meeting };
  } catch (error: any) {
    return { error: error?.message || "সভা সংরক্ষণ ব্যর্থ হয়েছে।" };
  }
}

/**
 * Updates an existing meeting (e.g. writing minutes, adding decisions, marking attendees afterwards).
 * Enforces server-side attendee membership integrity.
 */
export async function updateCommitteeMeeting(
  meetingId: string,
  input: {
    date?: string;
    time?: string;
    title?: string;
    agenda?: string;
    minutes?: string;
    decisions?: string[];
    attendee_member_ids?: string[];
  }
): Promise<{ success?: boolean; meeting?: CommitteeMeetingRecord; error?: string }> {
  const guard = await writeGuard("approvals");
  if (!guard.allowed) return guard.fallback as { error: string };
  if (!guard.madrasaId || !guard.userId) return { error: "অননুমোদিত অ্যাক্সেস।" };

  const id = String(meetingId || "").trim();
  if (!id) return { error: "সভা আইডি আবশ্যক।" };

  try {
    const meta = await getMadrasaMetadata(guard.madrasaId);
    const store = normalizeCommitteeStore(meta.committees);
    const idx = store.meetings.findIndex((m) => m.id === id);
    if (idx === -1) return { error: "সভা রেকর্ড খুঁজে পাওয়া যায়নি।" };

    const prev = store.meetings[idx];
    const committee = store.committees.find((c) => c.id === prev.committee_id);
    if (!committee) return { error: "সংশ্লিষ্ট কমিটি খুঁজে পাওয়া যায়নি।" };

    let nextAttendees = prev.attendee_member_ids;
    if (input.attendee_member_ids !== undefined) {
      const attendeeCheck = validateAttendeeMemberIds(
        committee,
        input.attendee_member_ids
      );
      if (!attendeeCheck.ok) {
        return { error: attendeeCheck.error };
      }
      nextAttendees = attendeeCheck.validIds;
    }

    const nextTitle =
      input.title !== undefined ? String(input.title).trim() : prev.title;
    const nextDate =
      input.date !== undefined ? String(input.date).trim() : prev.date;
    if (!nextTitle) return { error: "সভার শিরোনাম খালি রাখা যাবে না।" };
    if (!nextDate) return { error: "সভার তারিখ আবশ্যক।" };

    const updated: CommitteeMeetingRecord = {
      ...prev,
      date: nextDate,
      time: input.time !== undefined ? String(input.time).trim() : prev.time,
      title: nextTitle,
      agenda: input.agenda !== undefined ? String(input.agenda).trim() : prev.agenda,
      minutes: input.minutes !== undefined ? String(input.minutes).trim() : prev.minutes,
      decisions:
        input.decisions !== undefined
          ? normalizeDecisions(input.decisions)
          : prev.decisions,
      attendee_member_ids: nextAttendees,
      updated_at: new Date().toISOString(),
    };

    store.meetings[idx] = updated;
    meta.committees = {
      committees: store.committees,
      meetings: enforceMeetingRetentionCap(store.meetings, MAX_COMMITTEE_MEETINGS),
    };
    const saved = await saveMadrasaMetadata(guard.madrasaId, meta);
    if (!saved) {
      return { error: "তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।" };
    }

    await logAuditEvent({
      madrasaId: guard.madrasaId,
      actorId: String(guard.userId),
      actorEmail: guard.actorEmail || null,
      module: "approvals",
      action: "MEETING_UPDATED",
      entityType: "committee_meeting",
      entityId: updated.id,
      entityLabel: `${committee.name} — ${updated.title}`,
      summary: `সভার কার্যবিবরণী আপডেট: ${updated.title} (${committee.name}, তারিখ: ${updated.date}, সিদ্ধান্ত: ${updated.decisions.length}টি)`,
      oldValue: {
        title: prev.title,
        has_minutes: Boolean(prev.minutes.trim()),
        decisions_count: prev.decisions.length,
      },
      newValue: {
        title: updated.title,
        has_minutes: Boolean(updated.minutes.trim()),
        decisions_count: updated.decisions.length,
        attendees_count: updated.attendee_member_ids.length,
      },
    });

    revalidatePath(COMMITTEES_PATH);
    return { success: true, meeting: updated };
  } catch (error: any) {
    return { error: error?.message || "সভা আপডেট ব্যর্থ হয়েছে।" };
  }
}
