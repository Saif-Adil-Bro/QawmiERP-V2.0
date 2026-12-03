import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  MAX_COMMITTEE_MEETINGS,
  MAX_MEMBER_PHOTO_URL_LENGTH,
  enforceMeetingRetentionCap,
  filterMeetingsByKeyword,
  getUpcomingMeetings,
  normalizeCommitteeStore,
  type CommitteeMeetingRecord,
} from "@/lib/committees";

type FakeCommitteeState = {
  activeMadrasaId: string;
  activeUserId: string;
  metadataByTenant: Record<string, Record<string, any>>;
  profileByTenant: Record<string, Record<string, any>>;
  requestedTenantReads: string[];
  requestedProfileReads: string[];
  audits: Array<Record<string, any>>;
};

const stHolder: { current: FakeCommitteeState } = {
  current: {
    activeMadrasaId: "m-cmt-a",
    activeUserId: "user-admin-1",
    metadataByTenant: {},
    profileByTenant: {},
    requestedTenantReads: [],
    requestedProfileReads: [],
    audits: [],
  },
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stHolder.current.activeMadrasaId,
    userId: stHolder.current.activeUserId,
    actorEmail: "admin@test.com",
    actorName: "Muhtamim",
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async (madrasaId: string) => {
    stHolder.current.requestedTenantReads.push(madrasaId);
    const existing = stHolder.current.metadataByTenant[madrasaId] || {};
    return structuredClone(existing);
  }),
  saveMadrasaMetadata: vi.fn(async (madrasaId: string, meta: Record<string, any>) => {
    stHolder.current.metadataByTenant[madrasaId] = structuredClone(meta);
    return true;
  }),
}));

vi.mock("@/lib/getMadrasaInfo", () => ({
  getMadrasaInfo: vi.fn(async (madrasaId?: string) => {
    const id = madrasaId || stHolder.current.activeMadrasaId;
    stHolder.current.requestedProfileReads.push(id);
    const profile = stHolder.current.profileByTenant[id];
    if (profile) return structuredClone(profile);
    return {
      id: "",
      name: "মাদরাসা",
      address: "",
      phone: "",
      logo_url: "",
      registration_no: "",
      reg_no: "",
      metadata: {},
    };
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stHolder.current.audits.push(evt);
  }),
}));

vi.mock("@/app/actions/staff", () => ({
  getStaffRoster: vi.fn(async () => [
    { id: "st-1", first_name: "মাওলানা", last_name: "আহমদ", designation: "মুহতামিম", phone: "01711000000" },
  ]),
}));

describe("FOLLOWUP48 — Committee & Meeting Management (কমিটি ও সভা)", () => {
  beforeEach(() => {
    stHolder.current = {
      activeMadrasaId: "m-cmt-a",
      activeUserId: "user-admin-1",
      metadataByTenant: {},
      profileByTenant: {},
      requestedTenantReads: [],
      requestedProfileReads: [],
      audits: [],
    };
  });

  it("1. register CRUD: committee create/edit/deactivate, member add/remove, meeting create & later edit with audit logs", async () => {
    const {
      createCommittee,
      updateCommittee,
      addCommitteeMember,
      removeCommitteeMember,
      recordCommitteeMeeting,
      updateCommitteeMeeting,
      getCommitteesWorkspaceData,
    } = await import("@/app/actions/committees");

    const created = await createCommittee({
      name: "মজলিসে শুরা ২০২৬",
      type: "shura",
      formed_date: "2026-01-01",
    });
    expect(created.success).toBe(true);
    expect(created.committee?.created_by).toBe("user-admin-1");
    const cId = created.committee!.id;

    // Add 2 members (1 staff, 1 community)
    const m1 = await addCommitteeMember(cId, {
      name: "মাওলানা আহমদ",
      role: "সভাপতি",
      staff_id: "st-1",
    });
    const m2 = await addCommitteeMember(cId, {
      name: "আলহাজ্ব করিম",
      role: "সদস্য",
      phone: "01812345678",
    });
    expect(m1.success && m2.success).toBe(true);

    // Schedule a meeting without minutes first
    const mtg = await recordCommitteeMeeting({
      committee_id: cId,
      date: "2026-04-10",
      time: "সকাল ১০টা",
      title: "বার্ষিক বাজেট সভা",
      agenda: "বাজেট ও শিক্ষক নিয়োগ",
      attendee_member_ids: [m1.member!.id],
    });
    expect(mtg.success).toBe(true);

    // Edit meeting afterwards to add minutes, decisions, and both attendees
    const edited = await updateCommitteeMeeting(mtg.meeting!.id, {
      minutes: "বিস্তারিত আলোচনা শেষে সর্বসম্মতিক্রমে বাজেট অনুমোদিত হয়।",
      decisions: ["  বাজেট অনুমোদন  ", "", "নতুন ২ জন শিক্ষক নিয়োগ"],
      attendee_member_ids: [m1.member!.id, m2.member!.id],
    });
    expect(edited.success).toBe(true);
    expect(edited.meeting?.decisions).toEqual([
      "বাজেট অনুমোদন",
      "নতুন ২ জন শিক্ষক নিয়োগ",
    ]);
    expect(edited.meeting?.attendee_member_ids).toEqual([
      m1.member!.id,
      m2.member!.id,
    ]);

    // Remove m2 and deactivate committee
    const rem = await removeCommitteeMember(cId, m2.member!.id);
    expect(rem.success).toBe(true);
    const deact = await updateCommittee(cId, { is_active: false });
    expect(deact.success).toBe(true);
    expect(deact.committee?.is_active).toBe(false);

    const data = await getCommitteesWorkspaceData();
    expect(data.committees).toHaveLength(1);
    expect(data.committees[0].members).toHaveLength(1);
    expect(data.meetings).toHaveLength(1);

    const actions = stHolder.current.audits.map((a) => a.action);
    expect(actions).toContain("COMMITTEE_CREATED");
    expect(actions).toContain("COMMITTEE_UPDATED");
    expect(actions).toContain("MEETING_RECORDED");
    expect(actions).toContain("MEETING_UPDATED");
  });

  it("2. upcoming-meeting derivation & keyword search: selects date >= today with no minutes, ordered soonest-first", () => {
    const sample: CommitteeMeetingRecord[] = [
      {
        id: "m-past",
        committee_id: "c1",
        date: "2026-03-01",
        title: "পুরনো সভা",
        agenda: "",
        minutes: "",
        decisions: [],
        attendee_member_ids: [],
        recorded_by: "u1",
        created_at: "2026-02-20T00:00:00Z",
      },
      {
        id: "m-future-later",
        committee_id: "c1",
        date: "2026-04-20",
        time: "১০:০০",
        title: "পরবর্তী শুরা সভা",
        agenda: "বোর্ডিং",
        minutes: "",
        decisions: [],
        attendee_member_ids: [],
        recorded_by: "u1",
        created_at: "2026-03-10T00:00:00Z",
      },
      {
        id: "m-future-soon",
        committee_id: "c1",
        date: "2026-04-05",
        time: "০৯:৩০",
        title: "ভর্তি কমিটি সভা",
        agenda: "ভর্তি নীতিমালা",
        minutes: "   ",
        decisions: ["নতুন ফরম ছাপানো"],
        attendee_member_ids: [],
        recorded_by: "u1",
        created_at: "2026-03-10T00:00:00Z",
      },
      {
        id: "m-future-done",
        committee_id: "c1",
        date: "2026-04-12",
        title: "আগাম কার্যবিবরণী সম্পন্ন",
        agenda: "",
        minutes: "কার্যবিবরণী লেখা হয়ে গেছে",
        decisions: ["বেতন বৃদ্ধি অনুমোদন"],
        attendee_member_ids: [],
        recorded_by: "u1",
        created_at: "2026-03-10T00:00:00Z",
      },
    ];

    const upcoming = getUpcomingMeetings(sample, "2026-04-01");
    expect(upcoming.map((m) => m.id)).toEqual(["m-future-soon", "m-future-later"]);

    // Keyword search matches title and decisions
    expect(filterMeetingsByKeyword(sample, "বেতন বৃদ্ধি").map((m) => m.id)).toEqual([
      "m-future-done",
    ]);
    expect(filterMeetingsByKeyword(sample, "ভর্তি").map((m) => m.id)).toEqual([
      "m-future-soon",
    ]);
  });

  it("3. retention cap enforcement: keeps at most 500 newest meetings and drops oldest beyond cap", () => {
    expect(MAX_COMMITTEE_MEETINGS).toBe(500);
    const bulk: CommitteeMeetingRecord[] = Array.from({ length: 515 }, (_, idx) => {
      const dayOffset = idx;
      const year = 2020 + Math.floor(dayOffset / 365);
      const dayOfYear = (dayOffset % 365) + 1;
      const month = Math.min(12, Math.floor((dayOfYear - 1) / 30) + 1);
      const day = Math.min(28, ((dayOfYear - 1) % 30) + 1);
      const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      return {
        id: `mtg-${idx}`,
        committee_id: "c1",
        date,
        title: `সভা ${idx}`,
        agenda: "",
        minutes: "",
        decisions: [],
        attendee_member_ids: [],
        recorded_by: "u1",
        created_at: new Date(1700000000000 + idx * 1000).toISOString(),
      };
    });

    const capped = enforceMeetingRetentionCap(bulk);
    expect(capped).toHaveLength(500);
    // Newest entry (mtg-514) is kept; oldest entry (mtg-0) is dropped
    expect(capped.some((m) => m.id === "mtg-514")).toBe(true);
    expect(capped.some((m) => m.id === "mtg-0")).toBe(false);
  });

  it("4. server-side attendee integrity: refuses attendee member IDs that do not belong to the target committee", async () => {
    const {
      createCommittee,
      addCommitteeMember,
      recordCommitteeMeeting,
      updateCommitteeMeeting,
    } = await import("@/app/actions/committees");

    const c1 = await createCommittee({ name: "শুরা", type: "shura" });
    const c2 = await createCommittee({ name: "নির্বাহী", type: "executive" });
    const m1 = await addCommitteeMember(c1.committee!.id, { name: "সদস্য ১", role: "সভাপতি" });
    const m2 = await addCommitteeMember(c2.committee!.id, { name: "সদস্য ২", role: "সদস্য" });

    // Passing c2's member ID into a c1 meeting -> refused
    const badCreate = await recordCommitteeMeeting({
      committee_id: c1.committee!.id,
      date: "2026-04-10",
      title: "অবৈধ উপস্থিতি পরীক্ষা",
      attendee_member_ids: [m1.member!.id, m2.member!.id],
    });
    expect(badCreate.error).toContain("সদস্য তালিকায় নেই");

    // Valid create, then bad update with bogus member ID -> refused
    const okCreate = await recordCommitteeMeeting({
      committee_id: c1.committee!.id,
      date: "2026-04-10",
      title: "সঠিক সভা",
      attendee_member_ids: [m1.member!.id],
    });
    expect(okCreate.success).toBe(true);

    const badUpdate = await updateCommitteeMeeting(okCreate.meeting!.id, {
      attendee_member_ids: ["mem_does_not_exist"],
    });
    expect(badUpdate.error).toContain("সদস্য তালিকায় নেই");
  });

  it("5. tenant isolation: loader reads strictly the caller's madrasa metadata and never leaks another tenant's committees or meetings", async () => {
    const {
      createCommittee,
      recordCommitteeMeeting,
      getCommitteesWorkspaceData,
    } = await import("@/app/actions/committees");

    stHolder.current.activeMadrasaId = "m-tenant-A";
    const cA = await createCommittee({ name: "মাদ্রাসা এ শুরা", type: "shura" });
    expect(cA.success).toBe(true);
    await recordCommitteeMeeting({
      committee_id: cA.committee!.id,
      date: "2026-04-15",
      title: "এ-এর গোপন সভা",
    });

    // Switch to tenant B
    stHolder.current.activeMadrasaId = "m-tenant-B";
    stHolder.current.requestedTenantReads = [];
    const dataB = await getCommitteesWorkspaceData();
    expect(stHolder.current.requestedTenantReads).toEqual(["m-tenant-B"]);
    expect(dataB.committees).toHaveLength(0);
    expect(dataB.meetings).toHaveLength(0);

    // Tenant B cannot record a meeting under Tenant A's committee
    const crossMtg = await recordCommitteeMeeting({
      committee_id: cA.committee!.id,
      date: "2026-04-16",
      title: "ক্রস-টেন্যান্ট চেষ্টা",
    });
    expect(crossMtg.error).toBeDefined();
  });

  it("6. FOLLOWUP53 member photo_url: normalizer preserves valid https URL and drops invalid/over-length ones; server actions validate and update", async () => {
    const validUrl = "https://cdn.example.com/uploads/member-1.jpg";
    const overLengthUrl = `https://cdn.example.com/${"a".repeat(MAX_MEMBER_PHOTO_URL_LENGTH)}.jpg`;

    const normalized = normalizeCommitteeStore({
      committees: [
        {
          id: "c-photo",
          name: "শুরা",
          type: "shura",
          formed_date: "2026-01-01",
          is_active: true,
          created_by: "u1",
          members: [
            { id: "m-ok", name: "বৈধ ছবি", role: "সভাপতি", photo_url: `  ${validUrl}  ` },
            { id: "m-http", name: "http ছবি", role: "সদস্য", photo_url: "http://insecure.example.com/a.jpg" },
            { id: "m-js", name: "xss ছবি", role: "সদস্য", photo_url: "javascript:alert(1)" },
            { id: "m-data", name: "data ছবি", role: "সদস্য", photo_url: "data:image/png;base64,AAAA" },
            { id: "m-long", name: "দীর্ঘ ছবি", role: "সদস্য", photo_url: overLengthUrl },
          ],
        },
      ],
      meetings: [],
    });

    const members = normalized.committees[0].members;
    expect(members.find((m) => m.id === "m-ok")?.photo_url).toBe(validUrl);
    expect(members.find((m) => m.id === "m-http")?.photo_url).toBeUndefined();
    expect(members.find((m) => m.id === "m-js")?.photo_url).toBeUndefined();
    expect(members.find((m) => m.id === "m-data")?.photo_url).toBeUndefined();
    expect(members.find((m) => m.id === "m-long")?.photo_url).toBeUndefined();

    // Server actions: addCommitteeMember & updateCommitteeMember
    const {
      createCommittee,
      addCommitteeMember,
      updateCommitteeMember,
    } = await import("@/app/actions/committees");

    const cRes = await createCommittee({ name: "ছবি পরীক্ষা কমিটি", type: "shura" });
    const cId = cRes.committee!.id;

    // Reject non-https on add
    const badAdd = await addCommitteeMember(cId, {
      name: "অবৈধ সদস্য",
      role: "সদস্য",
      photo_url: "http://example.com/photo.jpg",
    });
    expect(badAdd.error).toContain("https://");

    // Reject over-length on add
    const longAdd = await addCommitteeMember(cId, {
      name: "দীর্ঘ লিংক সদস্য",
      role: "সদস্য",
      photo_url: overLengthUrl,
    });
    expect(longAdd.error).toContain("দীর্ঘ");

    // Valid add with staff_id + photo_url
    const okAdd = await addCommitteeMember(cId, {
      name: "মাওলানা আহমদ",
      role: "সভাপতি",
      staff_id: "st-1",
      photo_url: validUrl,
    });
    expect(okAdd.success).toBe(true);
    expect(okAdd.member?.photo_url).toBe(validUrl);
    expect(okAdd.member?.staff_id).toBe("st-1");

    // Reject invalid URL on update
    const badUpd = await updateCommitteeMember(cId, okAdd.member!.id, {
      photo_url: "javascript:void(0)",
    });
    expect(badUpd.error).toContain("https://");

    // Update photo_url to a new valid https URL
    const nextUrl = "https://cdn.example.com/uploads/member-1-new.webp";
    const okUpd = await updateCommitteeMember(cId, okAdd.member!.id, {
      photo_url: nextUrl,
    });
    expect(okUpd.success).toBe(true);
    expect(okUpd.member?.photo_url).toBe(nextUrl);
    expect(okUpd.member?.staff_id).toBe("st-1");

    // Clear photo_url with null
    const cleared = await updateCommitteeMember(cId, okAdd.member!.id, {
      photo_url: null,
    });
    expect(cleared.success).toBe(true);
    expect(cleared.member?.photo_url).toBeUndefined();
  });

  it("7. FOLLOWUP53 letterpad madrasaInfo: workspace data loads tenant-scoped profile with whitelisted keys only and falls back to metadata name", async () => {
    const { getCommitteesWorkspaceData } = await import("@/app/actions/committees");

    stHolder.current.activeMadrasaId = "m-profile-1";
    stHolder.current.profileByTenant["m-profile-1"] = {
      id: "m-profile-1",
      name: "জামিয়া ইসলামিয়া দারুল উলূম",
      address: "মিরপুর-১০, ঢাকা-১২১৬",
      phone: "01711223344",
      logo_url: "https://cdn.example.com/logo.png",
      registration_no: "REG-2026-99",
      metadata: { store_passwd: "TOP_SECRET", secret_token: "LEAK_ME_NOT" },
      email: "internal@madrasa.test",
    };

    const data = await getCommitteesWorkspaceData();
    expect(stHolder.current.requestedProfileReads).toEqual(["m-profile-1"]);
    expect(data.madrasaName).toBe("জামিয়া ইসলামিয়া দারুল উলূম");
    expect(data.madrasaInfo).toEqual({
      name: "জামিয়া ইসলামিয়া দারুল উলূম",
      address: "মিরপুর-১০, ঢাকা-১২১৬",
      phone: "01711223344",
      logo_url: "https://cdn.example.com/logo.png",
      registration_no: "REG-2026-99",
    });
    // Strictly whitelisted — no metadata or extra fields
    expect(Object.keys(data.madrasaInfo).sort()).toEqual([
      "address",
      "logo_url",
      "name",
      "phone",
      "registration_no",
    ]);

    // When institution profile has no id/name, falls back to metadata madrasa_name
    stHolder.current.activeMadrasaId = "m-meta-fallback";
    stHolder.current.metadataByTenant["m-meta-fallback"] = {
      madrasa_name: "মেটাডাটা মাদ্রাসা নাম",
    };
    const fallbackData = await getCommitteesWorkspaceData();
    expect(fallbackData.madrasaName).toBe("মেটাডাটা মাদ্রাসা নাম");
    expect(fallbackData.madrasaInfo).toEqual({
      name: "মেটাডাটা মাদ্রাসা নাম",
      address: "",
      phone: "",
      logo_url: "",
      registration_no: "",
    });
  });
});
