import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  computeFatwaSummary,
  projectPublicFatwaArchive,
  ROUND19_MIGRATION_FILENAME,
  validateFatwaSubmission,
} from "@/lib/fatwa";

const MADRASA_A = "11111111-1111-4111-8111-111111111111";
const MADRASA_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const MUFTI_A = "44444444-4444-4444-8444-444444444444";
const MUFTI_B = "55555555-5555-4555-8555-555555555555";

type FakeState = {
  madrasaId: string;
  missingFatwaTable: boolean;
  publicWebsiteEnabled: boolean;
  users: Array<Record<string, any>>;
  fatwa_questions: Array<Record<string, any>>;
  audits: Array<Record<string, any>>;
  lastPublicSelect: string;
};

const stateHolder: { current: FakeState } = {
  current: {
    madrasaId: MADRASA_A,
    missingFatwaTable: false,
    publicWebsiteEnabled: true,
    users: [],
    fatwa_questions: [],
    audits: [],
    lastPublicSelect: "",
  },
};

function createFakeAdminDb() {
  let seq = 1;

  function queryTable(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pendingInsert: any = null;
    let pendingUpdate: any = null;

    const run = async (mode: "many" | "single" | "maybeSingle") => {
      const st = stateHolder.current;

      if (st.missingFatwaTable && table === "fatwa_questions") {
        return {
          data: null,
          error: {
            code: "42P01",
            message: 'relation "public.fatwa_questions" does not exist',
          },
        };
      }

      const rows: Array<Record<string, any>> = (st as any)[table] || [];

      if (pendingInsert) {
        const id = `99999999-9999-4999-8999-${String(seq++).padStart(12, "0")}`;
        const now = new Date().toISOString();
        const row = { id, created_at: now, updated_at: now, ...pendingInsert };
        rows.push(row);
        return { data: mode === "many" ? [row] : row, error: null };
      }

      if (pendingUpdate) {
        const matched = rows.filter((r) => filters.every((fn) => fn(r)));
        for (const m of matched) {
          Object.assign(m, pendingUpdate);
        }
        return mode === "single" || mode === "maybeSingle"
          ? { data: matched[0] ?? null, error: null }
          : { data: matched, error: null };
      }

      const matched = rows.filter((r) => filters.every((fn) => fn(r)));
      return mode === "single" || mode === "maybeSingle"
        ? { data: matched[0] ? { ...matched[0] } : null, error: null }
        : { data: matched.map((r) => ({ ...r })), error: null };
    };

    const builder: any = {
      select: (cols?: string) => {
        if (table === "fatwa_questions" && cols) {
          stateHolder.current.lastPublicSelect = cols;
        }
        return builder;
      },
      insert: (payload: any) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      order: () => builder,
      single: () => run("single"),
      maybeSingle: () => run("maybeSingle"),
      then: (resolve: any, reject: any) => run("many").then(resolve, reject),
    };
    return builder;
  }

  return {
    from(table: string) {
      return queryTable(table);
    },
  };
}

const fakeDb = createFakeAdminDb();

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => fakeDb),
  createAdminClient: vi.fn(async () => fakeDb),
  getAuthUser: vi.fn(async () => ({ id: USER_A, email: "mufti@test.com" })),
}));

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => stateHolder.current.madrasaId),
}));

vi.mock("@/lib/action-authorization", () => ({
  writeGuard: vi.fn(async () => ({
    allowed: true,
    madrasaId: stateHolder.current.madrasaId,
    userId: USER_A,
    actorEmail: "mufti@test.com",
    actorName: "মুফতি সাহেব",
  })),
}));

vi.mock("@/lib/public-website-server", () => ({
  getMadrasaWebsiteConfig: vi.fn(async () => ({
    madrasaName: "জামিয়া টেস্ট",
    config: { slug: "jamia-test", enabled: stateHolder.current.publicWebsiteEnabled },
  })),
  resolvePublicWebsiteBySlug: vi.fn(async (slug: string) => {
    if (!stateHolder.current.publicWebsiteEnabled || slug !== "jamia-test") return null;
    return {
      madrasaId: MADRASA_A,
      madrasaName: "জামিয়া টেস্ট",
      config: { slug: "jamia-test", enabled: true, logo_url: "" },
      theme: { key: "emerald", swatchClass: "bg-emerald-600" },
      departments: [],
      notices: [],
      teachers: [],
    };
  }),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: vi.fn(async (evt: Record<string, any>) => {
    stateHolder.current.audits.push(evt);
    return { success: true };
  }),
}));

describe("FOLLOWUP41 — দারুল ইফতা (Darul Ifta / ফতোয়া)", () => {
  beforeEach(() => {
    stateHolder.current = {
      madrasaId: MADRASA_A,
      missingFatwaTable: false,
      publicWebsiteEnabled: true,
      users: [
        { id: USER_A, madrasa_id: MADRASA_A, full_name: "মুফতি আব্দুল্লাহ", role: "admin" },
        { id: MUFTI_A, madrasa_id: MADRASA_A, full_name: "মুফতি করিম", role: "teacher" },
        { id: MUFTI_B, madrasa_id: MADRASA_B, full_name: "অন্য মাদরাসার মুফতি", role: "teacher" },
      ],
      fatwa_questions: [],
      audits: [],
      lastPublicSelect: "",
    };
  });

  it("1. public projection NEVER includes asker_name or asker_contact (assert exact whitelist key set)", async () => {
    const rawRows = [
      {
        id: "f-1",
        madrasa_id: MADRASA_A,
        asker_name: "গোপন নাম",
        asker_contact: "01712345678",
        question: "রমজানে ইনহেলার ব্যবহার করলে কি রোজা ভেঙে যাবে?",
        category: "ইবাদত",
        status: "answered",
        assigned_to: MUFTI_A,
        answer: "জ্বী, ওষুধযুক্ত ইনহেলার ব্যবহারে রোজা ভেঙে যাবে এবং কাজা ওয়াজিব হবে।",
        references_text: "ফাতাওয়া শামী ২/৩৯৫",
        answered_by: USER_A,
        answered_at: "2026-12-02T10:00:00.000Z",
        is_public: true,
        source: "public",
      },
    ];

    const projected = projectPublicFatwaArchive(rawRows);
    expect(projected).toHaveLength(1);
    expect(Object.keys(projected[0]).sort()).toEqual([
      "answer",
      "answered_at",
      "category",
      "id",
      "question",
      "references_text",
    ]);
    expect("asker_name" in projected[0]).toBe(false);
    expect("asker_contact" in projected[0]).toBe(false);

    // End-to-end via getPublicFatwaArchiveBySlug
    stateHolder.current.fatwa_questions.push(rawRows[0]);
    const { getPublicFatwaArchiveBySlug } = await import("@/app/actions/fatwa");
    const pub = await getPublicFatwaArchiveBySlug("jamia-test");
    expect(pub).not.toBeNull();
    expect(pub!.archive).toHaveLength(1);
    expect(Object.keys(pub!.archive[0]).sort()).toEqual([
      "answer",
      "answered_at",
      "category",
      "id",
      "question",
      "references_text",
    ]);
    expect(stateHolder.current.lastPublicSelect).not.toContain("asker_name");
    expect(stateHolder.current.lastPublicSelect).not.toContain("asker_contact");
  });

  it("2. public archive filters strictly to status='answered' AND is_public=true, and returns null (404) when website is OFF", async () => {
    stateHolder.current.fatwa_questions.push(
      {
        id: "f-pub",
        madrasa_id: MADRASA_A,
        asker_name: "একজন",
        asker_contact: "01700000001",
        question: "প্রকাশিত ফতোয়ার প্রশ্ন এটি বিস্তারিত",
        category: "ইবাদত",
        status: "answered",
        answer: "প্রকাশিত ফতোয়ার উত্তর।",
        references_text: "হিদায়া",
        answered_at: "2026-12-02T10:00:00.000Z",
        is_public: true,
        source: "public",
      },
      {
        id: "f-priv",
        madrasa_id: MADRASA_A,
        asker_name: "দুইজন",
        asker_contact: "01700000002",
        question: "ব্যক্তিগত উত্তর দেওয়া প্রশ্ন এটি",
        category: "পরিবার",
        status: "answered",
        answer: "ব্যক্তিগত উত্তর।",
        is_public: false,
        source: "internal",
      },
      {
        id: "f-pend",
        madrasa_id: MADRASA_A,
        asker_name: "তিনজন",
        question: "অপেক্ষমাণ প্রশ্ন এটি এখনো উত্তর হয়নি",
        category: "মুআমালাত",
        status: "pending",
        answer: null,
        is_public: true,
        source: "public",
      },
    );

    const { getPublicFatwaArchiveBySlug, submitPublicFatwaQuestion } = await import(
      "@/app/actions/fatwa"
    );
    const pub = await getPublicFatwaArchiveBySlug("jamia-test");
    expect(pub?.archive.map((a) => a.id)).toEqual(["f-pub"]);

    // Website OFF -> neutral null (triggers 404) and public submission refused
    stateHolder.current.publicWebsiteEnabled = false;
    expect(await getPublicFatwaArchiveBySlug("jamia-test")).toBeNull();
    const subOff = await submitPublicFatwaQuestion({
      slug: "jamia-test",
      askerName: "আব্দুল্লাহ",
      question: "একটি বৈধ মাসআলা প্রশ্ন লিখছি এখানে।",
    });
    expect(subOff.error).toBeTruthy();
  });

  it("3. enforces two-state lifecycle (pending -> answered), publish/unpublish audit trail, and unaudited public submission", async () => {
    const {
      submitPublicFatwaQuestion,
      answerFatwaQuestion,
      toggleFatwaPublish,
    } = await import("@/app/actions/fatwa");

    // Validation rejects too-short question
    expect(validateFatwaSubmission({ askerName: "ক", question: "ছোট" }).valid).toBe(false);

    // Public submission creates pending question with source='public' and writes NO audit
    const subRes = await submitPublicFatwaQuestion({
      slug: "jamia-test",
      askerName: "মুহাম্মদ রাশেদ",
      askerContact: "01799999999",
      category: "মুআমালাত",
      question: "ব্যাংক থেকে প্রাপ্ত সুদের টাকা গরিবকে সদকা করা যাবে কি?",
    });
    expect(subRes.success).toBe(true);
    expect(stateHolder.current.fatwa_questions).toHaveLength(1);
    expect(stateHolder.current.fatwa_questions[0]).toMatchObject({
      madrasa_id: MADRASA_A,
      status: "pending",
      source: "public",
      is_public: false,
    });
    expect(stateHolder.current.audits).toHaveLength(0);

    const qId = stateHolder.current.fatwa_questions[0].id;

    // Cannot publish a pending (unanswered) question
    const pubPending = await toggleFatwaPublish({ questionId: qId, isPublic: true });
    expect(pubPending.error).toContain("উত্তর দেওয়ার আগে");

    // Answer & publish -> transitions to answered + writes FATWA_QUESTION_ANSWERED and FATWA_PUBLISHED
    const ansRes = await answerFatwaQuestion({
      questionId: qId,
      answer: "সওয়াবের নিয়ত ছাড়া দরিদ্রকে দিয়ে দিতে হবে।",
      referencesText: "ইমদাদুল ফাতাওয়া ৩/১৫০",
      isPublic: true,
    });
    expect(ansRes.success).toBe(true);
    expect(ansRes.question?.status).toBe("answered");
    expect(ansRes.question?.is_public).toBe(true);
    expect(stateHolder.current.audits.map((a) => a.action)).toEqual([
      "FATWA_QUESTION_ANSWERED",
      "FATWA_PUBLISHED",
    ]);

    // Unpublish -> writes FATWA_UNPUBLISHED
    const unpubRes = await toggleFatwaPublish({ questionId: qId, isPublic: false });
    expect(unpubRes.success).toBe(true);
    expect(stateHolder.current.audits.map((a) => a.action)).toContain("FATWA_UNPUBLISHED");

    // Summary counts
    expect(computeFatwaSummary(stateHolder.current.fatwa_questions as any)).toEqual({
      total: 1,
      pending: 0,
      answered: 1,
      published: 0,
    });
  });

  it("4. enforces strict tenant scoping on assign, answer, and publish", async () => {
    const foreignQId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const ownQId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    stateHolder.current.fatwa_questions.push(
      {
        id: foreignQId,
        madrasa_id: MADRASA_B,
        asker_name: "অন্য প্রতিষ্ঠানের প্রশ্নকারী",
        question: "অন্য মাদরাসার একটি প্রশ্ন এটি।",
        status: "pending",
        is_public: false,
        source: "internal",
      },
      {
        id: ownQId,
        madrasa_id: MADRASA_A,
        asker_name: "নিজ প্রতিষ্ঠানের প্রশ্নকারী",
        question: "নিজ মাদরাসার একটি প্রশ্ন এটি।",
        status: "pending",
        is_public: false,
        source: "internal",
      },
    );

    const { assignFatwaQuestion, answerFatwaQuestion, toggleFatwaPublish } = await import(
      "@/app/actions/fatwa"
    );

    // Assigning a mufti from MADRASA_B to MADRASA_A's question is rejected
    const badMufti = await assignFatwaQuestion({ questionId: ownQId, assignedTo: MUFTI_B });
    expect(badMufti.error).toContain("এই প্রতিষ্ঠানের নয়");

    // Assigning, answering, or publishing MADRASA_B's question from MADRASA_A is rejected
    const assignForeign = await assignFatwaQuestion({ questionId: foreignQId, assignedTo: MUFTI_A });
    expect(assignForeign.error).toContain("পাওয়া যায়নি");

    const answerForeign = await answerFatwaQuestion({
      questionId: foreignQId,
      answer: "অননুমোদিত উত্তর দেওয়ার চেষ্টা",
    });
    expect(answerForeign.error).toContain("পাওয়া যায়নি");

    const pubForeign = await toggleFatwaPublish({ questionId: foreignQId, isPublic: true });
    expect(pubForeign.error).toContain("পাওয়া যায়নি");
  });

  it("5. handles pre-migration state cleanly without crashing when Round 19 table is absent", async () => {
    stateHolder.current.missingFatwaTable = true;
    const {
      getFatwaWorkspaceData,
      getPublicFatwaArchiveBySlug,
      submitPublicFatwaQuestion,
      createInternalFatwaQuestion,
    } = await import("@/app/actions/fatwa");

    const ws = await getFatwaWorkspaceData();
    expect(ws.migrationMissing).toBe(true);
    expect(ws.questions).toEqual([]);
    expect(ws.summary).toEqual({ total: 0, pending: 0, answered: 0, published: 0 });

    const pub = await getPublicFatwaArchiveBySlug("jamia-test");
    expect(pub?.migrationMissing).toBe(true);
    expect(pub?.archive).toEqual([]);

    const pubSub = await submitPublicFatwaQuestion({
      slug: "jamia-test",
      askerName: "আব্দুল্লাহ",
      question: "মাইগ্রেশন না থাকলে পরিষ্কার বার্তা দেখাবে।",
    });
    expect(pubSub.error).toContain(ROUND19_MIGRATION_FILENAME);

    const intSub = await createInternalFatwaQuestion({
      askerName: "আব্দুল্লাহ",
      question: "অভ্যন্তরীণ প্রশ্নও মাইগ্রেশন বার্তা দেখাবে।",
    });
    expect(intSub.error).toContain(ROUND19_MIGRATION_FILENAME);
  });

  it("6. FOLLOWUP51: excludes student/parent/guardian portal accounts from mufti options & refuses assignment, while preserving all-user name resolution", async () => {
    const STUDENT_USER_ID = "55555555-5555-4555-8555-555555555555";
    const PARENT_USER_ID = "66666666-6666-4666-8666-666666666666";
    const Q_ID = "77777777-7777-4777-8777-777777777777";

    stateHolder.current.users.push(
      {
        id: STUDENT_USER_ID,
        madrasa_id: MADRASA_A,
        full_name: "আবদুল্লাহ আল আমিন",
        role: "student",
      },
      {
        id: PARENT_USER_ID,
        madrasa_id: MADRASA_A,
        full_name: "অভিভাবক অ্যাকাউন্ট",
        role: "guardian",
      },
    );

    // Historical row referencing the student user id to prove name map stays intact
    stateHolder.current.fatwa_questions.push({
      id: Q_ID,
      madrasa_id: MADRASA_A,
      asker_name: "প্রশ্নকারী",
      asker_contact: null,
      question: "ঐতিহাসিক প্রশ্ন যার অ্যাসাইনমেন্ট নাম ঠিক থাকতে হবে।",
      category: "ইবাদত",
      status: "pending",
      assigned_to: STUDENT_USER_ID,
      answer: null,
      references_text: null,
      answered_by: null,
      answered_at: null,
      is_public: false,
      source: "internal",
      created_at: "2026-12-01T10:00:00.000Z",
      updated_at: "2026-12-01T10:00:00.000Z",
    });

    const {
      getFatwaWorkspaceData,
      assignFatwaQuestion,
      createInternalFatwaQuestion,
    } = await import("@/app/actions/fatwa");

    const ws = await getFatwaWorkspaceData();

    // 1. Options list excludes student & guardian portal users, keeps admin & teacher
    const optionIds = ws.staffUsers.map((u) => u.id);
    expect(optionIds).toContain(USER_A);
    expect(optionIds).toContain(MUFTI_A);
    expect(optionIds).not.toContain(STUDENT_USER_ID);
    expect(optionIds).not.toContain(PARENT_USER_ID);

    // 2. All-user name map still resolves historical assigned_to_name
    const histRow = ws.questions.find((q) => q.id === Q_ID);
    expect(histRow?.assigned_to_name).toBe("আবদুল্লাহ আল আমিন");

    // 3. Server-side enforcement: assignFatwaQuestion & createInternalFatwaQuestion refuse portal accounts
    const assignStudent = await assignFatwaQuestion({
      questionId: Q_ID,
      assignedTo: STUDENT_USER_ID,
    });
    expect(assignStudent.error).toContain("পোর্টাল অ্যাকাউন্টে");

    const assignParent = await assignFatwaQuestion({
      questionId: Q_ID,
      assignedTo: PARENT_USER_ID,
    });
    expect(assignParent.error).toContain("পোর্টাল অ্যাকাউন্টে");

    const createWithStudent = await createInternalFatwaQuestion({
      askerName: "প্রশ্নকারী",
      question: "শিক্ষার্থীকে অ্যাসাইন করে প্রশ্ন তৈরির চেষ্টা।",
      assignedTo: STUDENT_USER_ID,
    });
    expect(createWithStudent.error).toContain("পোর্টাল অ্যাকাউন্টে");

    // 4. Teacher/admin remains assignable
    const assignTeacher = await assignFatwaQuestion({
      questionId: Q_ID,
      assignedTo: MUFTI_A,
    });
    expect(assignTeacher.success).toBe(true);
    expect(assignTeacher.question?.assigned_to).toBe(MUFTI_A);
  });
});
