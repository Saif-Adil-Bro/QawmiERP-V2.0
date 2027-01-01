import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// Shared hoisted mocks for Next.js / Supabase / Auth / Audit / Metadata
const h = vi.hoisted(() => ({
  identity: null as any,
  user: null as any,
  adminClient: null as any,
  client: null as any,
  statelessSignIn: vi.fn(),
  statelessSignOut: vi.fn(),
  meta: {} as Record<string, any>,
  saveMeta: vi.fn(async () => true),
  auditLog: vi.fn(async () => {}),
  writeGuardResult: { allowed: true, madrasaId: "mad_1", actorRole: "admin", actorName: "Admin" } as any,
  revalidatePath: vi.fn(),
  findStudentByIdentifier: vi.fn(),
  getMadrasaPrefix: vi.fn(async () => "QM"),
  getShowPrefix: vi.fn(async () => true),
  getExamSettingsBundle: vi.fn(async () => ({
    gradingConfig: { calculationMode: "standard", highestMarksScope: "class" },
    compulsorySubjects: [],
    evaluationRules: { fail_policy: "any_compulsory" },
    subjectSubParts: {},
    resultSubPartMarks: {},
  })),
  saveExamMarksMock: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: h.revalidatePath,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ getAll: () => [], get: () => undefined, delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => h.client),
  createAdminClient: vi.fn(async () => h.adminClient),
  getAuthUser: vi.fn(async () => h.user),
  getWebAppSession: vi.fn(async () =>
    h.identity
      ? {
          user: h.identity.user,
          session: { id: "sess_1", madrasa_id: h.identity.tenant },
        }
      : null,
  ),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(async () => h.adminClient),
}));

vi.mock("@/lib/supabase/stateless", () => ({
  createStatelessSupabaseClient: vi.fn(() => ({
    auth: {
      signInWithPassword: h.statelessSignIn,
      signOut: h.statelessSignOut,
    },
  })),
}));

vi.mock("@/lib/sessions", () => ({
  getMadrasaMetadata: vi.fn(async () => h.meta),
  saveMadrasaMetadata: h.saveMeta,
  hydrateStudentWithMetadata: vi.fn((s: any) => s),
}));

vi.mock("@/lib/audit-log", () => ({
  logAuditEvent: h.auditLog,
}));

vi.mock("@/lib/action-authorization", async () => {
  const actual = await vi.importActual<typeof import("@/lib/action-authorization")>(
    "@/lib/action-authorization",
  );
  return {
    ...actual,
    writeGuard: vi.fn(async () => h.writeGuardResult),
  };
});

vi.mock("@/lib/madrasa-prefix-server", () => ({
  getDisplayMadrasaPrefixById: h.getMadrasaPrefix,
  getMadrasaShowStudentIdPrefixById: h.getShowPrefix,
  getAllMadrasasWithPrefixes: vi.fn(async () => []),
}));

vi.mock("@/lib/structured-config", async () => {
  const actual = await vi.importActual<typeof import("@/lib/structured-config")>(
    "@/lib/structured-config",
  );
  return {
    ...actual,
    getExamSettingsBundle: h.getExamSettingsBundle,
    listStructuredStaffLeaves: vi.fn(async () => ({ leaves: [] })),
  };
});

vi.mock("@/lib/student-auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/student-auth")>(
    "@/lib/student-auth",
  );
  return {
    ...actual,
    findStudentByIdentifier: h.findStudentByIdentifier,
  };
});

vi.mock("@/app/actions/students", () => ({
  getAuthMadrasaId: vi.fn(async () => h.identity?.tenant || "mad_1"),
  getStudents: vi.fn(async () => []),
  getClasses: vi.fn(async () => []),
}));

vi.mock("@/app/actions/staff", () => ({
  getStaffRoster: vi.fn(async () => []),
}));

// Simple chainable Supabase query builder mock driven by a table resolver
function makeMockDb(
  tables: Record<string, any[] | { error: string; code?: string }>,
  options?: { getUserById?: (id: string) => any; updateUserById?: any },
) {
  const makeQuery = (table: string) => {
    let selectedCols = "*";
    const filters: Array<(row: any) => boolean> = [];
    let isSingle = false;
    let isMaybeSingle = false;
    let rangeBounds: [number, number] | null = null;
    let maxLimit: number | null = null;
    let insertPayload: any = null;
    let insertMode = false;

    const execute = async () => {
      const source = tables[table];
      if (source && !Array.isArray(source) && "error" in source) {
        return { data: null, error: { message: source.error, code: source.code } };
      }
      if (insertMode) {
        return {
          data: isSingle || isMaybeSingle ? { id: "new_row_1", ...insertPayload } : [{ id: "new_row_1", ...insertPayload }],
          error: null,
        };
      }
      let rows = Array.isArray(source) ? [...source] : [];
      rows = rows.filter((r) => filters.every((fn) => fn(r)));
      if (rangeBounds) {
        rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
      } else if (maxLimit !== null) {
        rows = rows.slice(0, maxLimit);
      }
      if (isSingle || isMaybeSingle) {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
    };

    const q: any = {
      select: (cols = "*") => {
        selectedCols = cols;
        q._selectedCols = selectedCols;
        return q;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r?.[col] === val);
        return q;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r?.[col]));
        return q;
      },
      like: () => q,
      gte: () => q,
      lte: () => q,
      or: () => q,
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r?.[col] == null : r?.[col] === val));
        return q;
      },
      order: () => q,
      range: (from: number, to: number) => {
        rangeBounds = [from, to];
        return q;
      },
      limit: (n: number) => {
        maxLimit = n;
        return q;
      },
      single: () => {
        isSingle = true;
        return q;
      },
      maybeSingle: () => {
        isMaybeSingle = true;
        return q;
      },
      insert: (payload: any) => {
        insertMode = true;
        insertPayload = payload;
        return q;
      },
      update: () => q,
      delete: () => q,
      then: (resolveFn: any, rejectFn: any) => execute().then(resolveFn, rejectFn),
    };
    return q;
  };

  return {
    from: (table: string) => makeQuery(table),
    auth: {
      admin: {
        getUserById: options?.getUserById || vi.fn(async () => ({ data: { user: null }, error: null })),
        updateUserById: options?.updateUserById || vi.fn(async () => ({ data: {}, error: null })),
      },
    },
  };
}

function makeIdentity(overrides: {
  role?: string;
  roles?: string[];
  permissions?: string[];
  deniedPermissions?: string[];
  assignedClassIds?: string[];
  studentId?: string | null;
  linkedStudentIds?: string[];
  teacherId?: string | null;
  email?: string | null;
  emailConfirmed?: boolean;
  db?: any;
}) {
  const role = overrides.role ?? "admin";
  const roles = overrides.roles ?? [role];
  const db =
    overrides.db ||
    makeMockDb({
      students: [
        { id: "stu_1", madrasa_id: "mad_1", class_id: "cls_1", first_name: "আহমদ", roll_number: 1, student_status: "ACTIVE" },
        { id: "stu_2", madrasa_id: "mad_1", class_id: "cls_2", first_name: "করিম", roll_number: 2, student_status: "ACTIVE" },
      ],
      classes: [
        { id: "cls_1", madrasa_id: "mad_1", name: "হিফজ ক", class_teacher_id: "tch_1" },
        { id: "cls_2", madrasa_id: "mad_1", name: "কিতাব খ" },
      ],
      teachers: [
        { id: "tch_1", madrasa_id: "mad_1", auth_user_id: "usr_1", first_name: "মাওলানা যায়েদ" },
      ],
      teacher_subjects: [],
      routines: [],
    });

  return {
    db,
    tenant: "mad_1",
    user: {
      id: "usr_1",
      email: overrides.email === undefined ? "user@madrasa.org" : overrides.email,
      email_confirmed_at: overrides.emailConfirmed === false ? null : "2026-01-01T00:00:00Z",
      user_metadata: { madrasa_id: "mad_1" },
    },
    userRow: {
      id: "usr_1",
      madrasa_id: "mad_1",
      role,
      full_name: "পরীক্ষামূলক ব্যবহারকারী",
      email: overrides.email === undefined ? "user@madrasa.org" : overrides.email,
      phone: "01711000000",
      student_id: overrides.studentId ?? null,
      teacher_id: overrides.teacherId ?? null,
    },
    perms: {
      userId: "usr_1",
      madrasaId: "mad_1",
      role,
      roles,
      status: "ACTIVE",
      allRoles: [],
      summary: {
        effectivePermissions: overrides.permissions ?? [],
        deniedPermissions: overrides.deniedPermissions ?? [],
      },
      profile: {
        userId: "usr_1",
        madrasaId: "mad_1",
        primaryRole: role,
        roles,
        status: "ACTIVE",
        assignedClassIds: overrides.assignedClassIds ?? [],
        assignedSubjectIds: [],
        linkedStudentIds: overrides.linkedStudentIds ?? [],
      },
    },
  };
}

// Intercept@/lib/portal/identity webIdentity & webTeacher calls inside verifyRoster/actions using the real implementation when possible,
// or control `h.identity` via getWebAppSession & db users lookup for modules using webIdentity().
describe("FOLLOWUP154b Portal Hardening Regression Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.meta = { student_profiles: {}, academic_holidays: [], assignments: [] };
    h.identity = null;
    h.user = null;
    h.adminClient = makeMockDb({});
    h.client = makeMockDb({});
    h.writeGuardResult = {
      allowed: true,
      madrasaId: "mad_1",
      actorRole: "admin",
      actorName: "Admin",
    };
  });

  // ---------------------------------------------------------------------------
  // A. verifyRoster Scope & Tier Hardening
  // ---------------------------------------------------------------------------
  describe("A. verifyRoster scope & staff-tier enforcement", () => {
    it("blocks office_staff and exam_manager without classId unless holding attendance.approve / academic.manage", async () => {
      const portalIdentity = await import("@/lib/portal/identity");
      const { verifyRoster } = await import("@/lib/portal/teacher-entry");

      const officeId = makeIdentity({ role: "office_staff", permissions: ["attendance.create"] });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValueOnce(officeId as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }])).toBe(false);

      const examMgrId = makeIdentity({ role: "exam_manager", permissions: ["exam.marks.enter"] });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValueOnce(examMgrId as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }])).toBe(false);
    });

    it("rejects non-staff / non-teacher accounts even when classId is provided", async () => {
      const portalIdentity = await import("@/lib/portal/identity");
      const { verifyRoster } = await import("@/lib/portal/teacher-entry");

      const accountantOnly = makeIdentity({ role: "accountant", permissions: ["finance.read"] });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValueOnce(accountantOnly as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }], "cls_1")).toBe(false);

      const pureParent = makeIdentity({ role: "parent", permissions: [] });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValueOnce(pureParent as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }], "cls_1")).toBe(false);
    });

    it("allows tenant-wide verifyRoster for super_admin/admin/muhtamim or attendance.approve / academic.manage", async () => {
      const portalIdentity = await import("@/lib/portal/identity");
      const { verifyRoster } = await import("@/lib/portal/teacher-entry");

      const adminId = makeIdentity({ role: "admin" });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValueOnce(adminId as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }, { student_id: "stu_2" }])).toBe(true);

      const approverStaff = makeIdentity({
        role: "office_staff",
        permissions: ["attendance.approve"],
      });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValueOnce(approverStaff as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }, { student_id: "stu_2" }])).toBe(true);
    });

    it("enforces assignedClassIds on scoped staff when classId is supplied", async () => {
      const portalIdentity = await import("@/lib/portal/identity");
      const { verifyRoster } = await import("@/lib/portal/teacher-entry");

      const scopedStaff = makeIdentity({
        role: "office_staff",
        permissions: ["attendance.create"],
        assignedClassIds: ["cls_1"],
      });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValue(scopedStaff as any);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_2" }], "cls_2")).toBe(false);
      expect(await verifyRoster("mad_1", [{ student_id: "stu_1" }], "cls_1")).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // B. Cross-Tenant Isolation & Linked Student Fallback
  // ---------------------------------------------------------------------------
  describe("B. Cross-tenant isolation, verified-email fallback & admin preview", () => {
    it("removes madrasa_id IS NULL tenant fallbacks from classes/teacher_subjects/class_subjects/subjects", () => {
      const files = [
        "lib/portal/identity.ts",
        "app/actions/teacher_subjects.ts",
        "app/actions/class_subjects.ts",
        "app/actions/subjects.ts",
      ];
      for (const rel of files) {
        const src = readFileSync(resolve(process.cwd(), rel), "utf8");
        expect(src).not.toMatch(/madrasa_id\.is\.null/i);
      }
    });

    it("allows linked fallback only on verified email with single unique match + audit, and sets isAdminPreview explicitly", async () => {
      const { linkedStudents } = await import("@/lib/portal/identity");

      // Unverified email -> must not use fallback lookup
      const unverified = makeIdentity({
        role: "parent",
        email: "parent@madrasa.org",
        emailConfirmed: false,
      });
      h.findStudentByIdentifier.mockResolvedValue({
        madrasaId: "mad_1",
        student: { id: "stu_1" },
      });
      const unverifiedRes = await linkedStudents(unverified as any);
      expect(unverifiedRes.students).toEqual([]);
      expect(h.findStudentByIdentifier).not.toHaveBeenCalled();

      // Verified email + single match -> links read-only and emits audit log
      const verified = makeIdentity({
        role: "parent",
        email: "parent@madrasa.org",
        emailConfirmed: true,
      });
      h.findStudentByIdentifier.mockResolvedValueOnce({
        madrasaId: "mad_1",
        student: { id: "stu_1" },
      });
      const verifiedRes = await linkedStudents(verified as any);
      expect(h.findStudentByIdentifier).toHaveBeenCalledWith(
        "parent@madrasa.org",
        expect.objectContaining({
          subdomainMadrasaId: "mad_1",
          isTenantSubdomain: true,
          requireUniqueMatch: true,
        }),
      );
      expect(verifiedRes.child?.id).toBe("stu_1");
      expect(verifiedRes.isAdminPreview).toBe(false);
      expect(h.auditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: "PORTAL_EMAIL_FALLBACK_LINK_USED" }),
      );

      // Admin without linked students gets explicit isAdminPreview: true
      const adminPreviewId = makeIdentity({ role: "admin", linkedStudentIds: [] });
      const adminRes = await linkedStudents(adminPreviewId as any);
      expect(adminRes.isAdminPreview).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // C. Projection Allowlists & Bounded History
  // ---------------------------------------------------------------------------
  describe("C. Projection allowlists, unpublished exam guard & history bounds", () => {
    it("strips sensitive PII, medical, internal remarks, discount reasons, and password fields from student portal children", async () => {
      const { sanitizeStudentPortalChild, projectStudentPortalSibling } = await import(
        "@/lib/portal/identity"
      );

      const dirty = {
        id: "stu_1",
        madrasa_id: "mad_1",
        first_name: "আহমদ",
        last_name: "আলী",
        class_id: "cls_1",
        classes: { id: "cls_1", name: "হিফজ ক" },
        photo_url: "https://cdn.example.com/a.jpg",
        nid_or_birth_cert: "19991234567890",
        birth_certificate_no: "BC-999",
        nid_number: "NID-888",
        national_id: "NAT-777",
        medical_notes: "Severe asthma",
        emergency_medical_notes: "Inhaler required",
        remarks: "Confidential committee remark",
        staff_remarks: "Private note",
        admin_notes: "Internal admin memo",
        internal_notes: "Internal",
        fee_discount_reason: "Orphan financial aid approval",
        discount_approval_note: "Approved by Muhtamim",
        audit_log: [{ action: "EDIT" }],
        portal_password: "secret",
        raw_password: "secret",
        default_password: "123456",
        password_hash: "$2a$10$...",
      };

      const clean = sanitizeStudentPortalChild(dirty);
      expect(clean.first_name).toBe("আহমদ");
      expect(clean.nid_or_birth_cert).toBeUndefined();
      expect(clean.birth_certificate_no).toBeUndefined();
      expect(clean.nid_number).toBeUndefined();
      expect(clean.national_id).toBeUndefined();
      expect(clean.medical_notes).toBeUndefined();
      expect(clean.emergency_medical_notes).toBeUndefined();
      expect(clean.remarks).toBeUndefined();
      expect(clean.staff_remarks).toBeUndefined();
      expect(clean.admin_notes).toBeUndefined();
      expect(clean.internal_notes).toBeUndefined();
      expect(clean.fee_discount_reason).toBeUndefined();
      expect(clean.discount_approval_note).toBeUndefined();
      expect(clean.audit_log).toBeUndefined();
      expect(clean.portal_password).toBeUndefined();
      expect(clean.raw_password).toBeUndefined();
      expect(clean.default_password).toBeUndefined();
      expect(clean.password_hash).toBeUndefined();

      // Sibling switcher projects only id, madrasa_id, name, class, photo
      const sibling = projectStudentPortalSibling({
        ...dirty,
        parent_phone: "01711111111",
        father_name: "আব্দুল্লাহ",
      } as any);
      expect(Object.keys(sibling).sort()).toEqual(
        ["class_id", "class_name", "classes", "first_name", "full_name", "id", "last_name", "madrasa_id", "photo_url", "roll_number", "student_id_code", "student_id_formatted"].sort(),
      );
      expect((sibling as any).parent_phone).toBeUndefined();
      expect((sibling as any).father_name).toBeUndefined();
      expect((sibling as any).medical_notes).toBeUndefined();
    });

    it("omits student address/financial/medical fields from teacherStudents roster", async () => {
      const { teacherStudents, teacherScope } = await import("@/lib/portal/identity");
      const db = makeMockDb({
        teachers: [{ id: "tch_1", madrasa_id: "mad_1", auth_user_id: "usr_1", first_name: "যায়েদ" }],
        classes: [{ id: "cls_1", madrasa_id: "mad_1", name: "হিফজ", class_teacher_id: "tch_1" }],
        teacher_subjects: [],
        routines: [],
        students: [
          {
            id: "stu_1",
            madrasa_id: "mad_1",
            first_name: "তারেক",
            class_id: "cls_1",
            classes: { id: "cls_1", name: "হিফজ" },
            student_status: "ACTIVE",
            address: "বাড়ি ১২, মিরপুর, ঢাকা",
            nid_or_birth_cert: "BC-123",
            medical_notes: "Secret health",
            fee_discount_reason: "Special waiver",
            parent_phone: "01712345678",
          },
        ],
      });
      const id = makeIdentity({ role: "teacher", teacherId: "tch_1", db });
      const scope = await teacherScope(id as any);
      const roster = await teacherStudents(id as any, scope);
      expect(roster).toHaveLength(1);
      expect((roster[0] as any).address).toBeUndefined();
      expect((roster[0] as any).nid_or_birth_cert).toBeUndefined();
      expect((roster[0] as any).medical_notes).toBeUndefined();
      expect((roster[0] as any).fee_discount_reason).toBeUndefined();
    });

    it("enforces notices allowlist + 50 limit, unpublished exam filter, and bounded childLogs", async () => {
      const { notices, childLogs, PORTAL_NOTICES_LIMIT, PORTAL_LOGS_LIMIT } = await import(
        "@/lib/portal/queries"
      );
      const { portalExams } = await import("@/lib/portal/exams");

      const noticeRows = Array.from({ length: 70 }, (_, idx) => ({
        id: `n_${idx}`,
        madrasa_id: "mad_1",
        title: `Notice ${idx}`,
        content: `Body ${idx}`,
        target_audience: "Students",
        class_id: null,
        is_active: true,
        created_at: "2026-06-01T00:00:00Z",
        internal_author_ip: "10.0.0.9",
      }));
      const attRows = Array.from({ length: 240 }, (_, idx) => ({
        id: `att_${idx}`,
        madrasa_id: "mad_1",
        student_id: "stu_1",
        date: `2026-01-${String((idx % 28) + 1).padStart(2, "0")}`,
        status: "Present",
      }));
      const db = makeMockDb({
        notices: noticeRows,
        attendance: attRows,
        exams: [
          { id: "ex_pub", madrasa_id: "mad_1", title: "প্রথম সাময়িক", start_date: "2026-04-01" },
          { id: "ex_unpub", madrasa_id: "mad_1", title: "অপ্রকাশিত", start_date: "2026-06-01" },
        ],
        exam_settings: [{ id: "es_1", madrasa_id: "mad_1", setting_key: "publish_info", scope_key: "ex_pub", setting_value: { is_published: true } }],
      });

      const nList = await notices(db, "mad_1", "Students", [], []);
      expect(nList).toHaveLength(PORTAL_NOTICES_LIMIT);
      expect((nList[0] as any).internal_author_ip).toBeUndefined();

      const cLogs = await childLogs(db, "mad_1", "attendance", ["stu_1"]);
      expect(cLogs).toHaveLength(PORTAL_LOGS_LIMIT);

      const pubExams = await portalExams(db, "mad_1", {}, { publishedOnly: true });
      expect(pubExams.map((e: any) => e.id)).toEqual(["ex_pub"]);
    });
  });

  // ---------------------------------------------------------------------------
  // D. Feedback Category Enum Hardening
  // ---------------------------------------------------------------------------
  describe("D. Feedback category enum blocks fake leave spoofing", () => {
    it("rejects 'ছুটির আবেদন' category in createParentFeedback and accepts valid feedback categories", async () => {
      const { createParentFeedback } = await import("@/app/actions/parent-communication");
      const portalIdentity = await import("@/lib/portal/identity");

      const parentId = makeIdentity({ role: "parent", studentId: "stu_1" });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValue(parentId as any);
      vi.spyOn(portalIdentity, "linkedStudents").mockResolvedValue({
        students: [{ id: "stu_1", first_name: "আহমদ", roll_number: 1, class_name: "হিফজ" }],
        child: { id: "stu_1", first_name: "আহমদ", roll_number: 1, class_name: "হিফজ" },
        meta: {},
        madrasaPrefix: "QM",
        showStudentIdPrefix: true,
        isAdminPreview: false,
      });
      h.adminClient = makeMockDb({ fee_audit_logs: [] });

      const spoofRes = await createParentFeedback({
        action_type: "GENERAL",
        category: "ছুটির আবেদন",
        subject: "নকল ছুটি",
        description: "ছুটির আবেদন স্পুফিং",
        guardian_name: "অভিভাবক",
        guardian_phone: "01711111111",
      });
      expect(spoofRes.error).toContain("ক্যাটাগরি");

      const validRes = await createParentFeedback({
        action_type: "SUGGESTION",
        category: "পড়াশোনা ও হিফজ",
        subject: "মতামত",
        description: "সবক রিভিশন বাড়ানো হোক",
        guardian_name: "অভিভাবক",
        guardian_phone: "01711111111",
      });
      expect(validRes.success).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // E. Password Change, Kitab, Leaves & Payment Validation
  // ---------------------------------------------------------------------------
  describe("E. Password change, kitab validation, leave server guardian & payment throttling", () => {
    it("enforces min 8, no trimming, verified current password even if user.email missing, and rate-limits changeGuardianPassword", async () => {
      const { resetPasswordChangeRateLimitStore, checkPasswordChangeRateLimit } = await import(
        "@/lib/app-login"
      );
      const { changeGuardianPassword } = await import("@/app/actions/auth");

      resetPasswordChangeRateLimitStore();
      h.user = { id: "usr_pw_1", email: null, user_metadata: { madrasa_id: "mad_1" } };
      h.adminClient = makeMockDb({ users: [{ id: "usr_pw_1", madrasa_id: "mad_1", email: null }] });

      // Short (< 8 chars)
      const shortRes = await changeGuardianPassword("oldPass!", "short7", "short7");
      expect(shortRes.success).toBe(false);
      expect(shortRes.error).toContain("৮");

      // Missing email on both user & auth.admin -> fail closed
      const noEmailRes = await changeGuardianPassword("oldPass!", "NewPass!99", "NewPass!99");
      expect(noEmailRes.success).toBe(false);
      expect(h.statelessSignIn).not.toHaveBeenCalled();

      // Resolves email from users table & preserves whitespace in password (no .trim())
      resetPasswordChangeRateLimitStore();
      h.adminClient = makeMockDb({
        users: [{ id: "usr_pw_1", madrasa_id: "mad_1", email: "resolved@madrasa.org" }],
      });
      h.statelessSignIn.mockResolvedValueOnce({ error: { message: "Invalid login" } });
      const wrongCur = await changeGuardianPassword(" bad cur ", " ValidPass 1 ", " ValidPass 1 ");
      expect(wrongCur.success).toBe(false);
      expect(h.statelessSignIn).toHaveBeenCalledWith({
        email: "resolved@madrasa.org",
        password: " bad cur ",
      });
      expect(h.auditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: "PASSWORD_CHANGE_FAILED" }),
      );

      // Rate limit kicks in after 5 attempts
      resetPasswordChangeRateLimitStore();
      for (let k = 0; k < 5; k++) {
        expect(checkPasswordChangeRateLimit("usr_rl", 1000).allowed).toBe(true);
      }
      expect(checkPasswordChangeRateLimit("usr_rl", 1000).allowed).toBe(false);
    });

    it("validates kitab fields (length, negative/inverted pages, future date) and rethrows getKitabLogs DB errors", async () => {
      const { createKitabLog, getKitabLogs } = await import("@/app/actions/kitab");
      const portalIdentity = await import("@/lib/portal/identity");

      h.user = { id: "usr_1", email: "t@madrasa.org" };
      h.writeGuardResult = { allowed: true, madrasaId: "mad_1", actorRole: "admin" };
      vi.spyOn(portalIdentity, "webTeacher").mockResolvedValue(null);
      h.adminClient = makeMockDb({
        students: [{ id: "stu_1", madrasa_id: "mad_1", class_id: "cls_1" }],
      });

      const mkFd = (entries: Record<string, string>) => {
        const fd = new FormData();
        Object.entries(entries).forEach(([k, v]) => fd.set(k, v));
        return fd;
      };

      const negPage = await createKitabLog(
        null,
        mkFd({ student_id: "stu_1", log_date: "2026-01-10", kitab_name: "নূরানি কায়েদা", page_from: "-2", page_to: "5" }),
      );
      expect(negPage.error).toContain("ঋণাত্মক");

      const invPage = await createKitabLog(
        null,
        mkFd({ student_id: "stu_1", log_date: "2026-01-10", kitab_name: "নূরানি কায়েদা", page_from: "20", page_to: "10" }),
      );
      expect(invPage.error).toContain("বড়");

      const futureDate = await createKitabLog(
        null,
        mkFd({ student_id: "stu_1", log_date: "2099-01-01", kitab_name: "নূরানি কায়েদা", page_from: "1", page_to: "5" }),
      );
      expect(futureDate.error).toContain("ভবিষ্যতের");

      // DB error in getKitabLogs must throw rather than fake-empty []
      h.client = makeMockDb({
        students: [{ id: "stu_1", madrasa_id: "mad_1", class_id: "cls_1" }],
        kitab_logs: { error: "permission denied for relation kitab_logs" },
      });
      await expect(getKitabLogs("stu_1")).rejects.toThrow("permission denied");
    });

    it("derives guardian identity server-side for portal student leave and emits overlapWarning", async () => {
      const { submitStudentLeaveRequest } = await import("@/app/actions/leaves");
      const portalIdentity = await import("@/lib/portal/identity");

      const parentId = makeIdentity({ role: "parent", studentId: "stu_1" });
      vi.spyOn(portalIdentity, "webIdentity").mockResolvedValue(parentId as any);
      vi.spyOn(portalIdentity, "webTeacher").mockResolvedValue(null);
      vi.spyOn(portalIdentity, "linkedStudents").mockResolvedValue({
        students: [
          {
            id: "stu_1",
            first_name: "আহমদ",
            guardian_name: "আসল অভিভাবক",
            parent_phone: "01799999999",
            class_name: "হিফজ",
          },
        ],
        child: {
          id: "stu_1",
          first_name: "আহমদ",
          guardian_name: "আসল অভিভাবক",
          parent_phone: "01799999999",
          class_name: "হিফজ",
        },
        meta: {},
        madrasaPrefix: "QM",
        showStudentIdPrefix: true,
        isAdminPreview: false,
      });

      h.meta = {
        student_leave_applications: [
          {
            id: "lv_old",
            student_id: "stu_1",
            status: "APPROVED",
            start_date: "2026-08-10",
            end_date: "2026-08-12",
          },
        ],
      };
      h.adminClient = makeMockDb({ fee_audit_logs: [] });

      const res = await submitStudentLeaveRequest({
        studentId: "stu_1",
        leaveType: "অসুস্থতা",
        startDate: "2026-08-11",
        endDate: "2026-08-13",
        reason: "জ্বর",
        guardianName: "Spoofed Name",
        guardianPhone: "01800000000",
        source: "PORTAL",
      });

      expect(res.success).toBe(true);
      expect(res.application?.guardian_name).toBe("আসল অভিভাবক");
      expect(res.application?.guardian_phone).toBe("01799999999");
      expect(res.overlapWarning).toContain("সতর্কতা");
    });

    it("enforces online payment initiate rate limit and 24h PENDING intent expiry", async () => {
      const {
        ONLINE_PAYMENT_INTENT_TTL_MS,
        isOnlinePaymentIntentExpired,
        checkPaymentInitiateRateLimit,
        resetPaymentInitiateRateLimitStore,
      } = await import("@/lib/payment-gateway");

      resetPaymentInitiateRateLimitStore();
      const now = 1_700_000_000_000;
      for (let i = 0; i < 10; i++) {
        expect(checkPaymentInitiateRateLimit("usr_pay", now).allowed).toBe(true);
      }
      const blocked = checkPaymentInitiateRateLimit("usr_pay", now);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterMs).toBeGreaterThan(0);

      expect(
        isOnlinePaymentIntentExpired(
          { status: "PENDING", created_at: new Date(now - ONLINE_PAYMENT_INTENT_TTL_MS - 1000).toISOString() },
          now,
        ),
      ).toBe(true);
      expect(
        isOnlinePaymentIntentExpired(
          { status: "SUCCESS", created_at: new Date(now - ONLINE_PAYMENT_INTENT_TTL_MS - 1000).toISOString() },
          now,
        ),
      ).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // F. Offline Outbox Expiry, Rejected Cleanup, Snapshot Staleness & Key Removal
  // ---------------------------------------------------------------------------
  describe("F. Offline outbox TTL, rejected cleanup, snapshot staleness & no public mobile key", () => {
    it("expires 7-day outbox drafts, cleans rejected drafts, and warns on 24h+ stale snapshots", async () => {
      const {
        OUTBOX_TTL_MS,
        SNAPSHOT_STALE_WARNING_MS,
        isOutboxItemExpired,
        pruneExpiredOutboxItems,
        clearRejectedOutboxItems,
        getSnapshotFreshness,
      } = await import("@/lib/offlineDb");

      const now = 1_700_000_000_000;
      expect(isOutboxItemExpired({ createdAt: now - OUTBOX_TTL_MS - 1 }, now)).toBe(true);
      expect(isOutboxItemExpired({ createdAt: now - 1000 }, now)).toBe(false);

      const stored = [
        { id: "old_1", createdAt: now - OUTBOX_TTL_MS - 5000, status: "pending" },
        { id: "rej_1", createdAt: now - 1000, status: "failed", rejected: "EXAM_LOCKED" },
        { id: "fresh_1", createdAt: now - 1000, status: "pending" },
      ] as any[];

      const fakeDb = {
        offlineOutbox: {
          toArray: async () => [...stored],
          delete: async (id: string) => {
            const idx = stored.findIndex((i) => i.id === id);
            if (idx >= 0) stored.splice(idx, 1);
          },
        },
      } as any;

      const pruned = await pruneExpiredOutboxItems(fakeDb, now);
      expect(pruned).toEqual({ removedIds: ["old_1"], removedCount: 1 });
      const cleared = await clearRejectedOutboxItems(fakeDb);
      expect(cleared).toBe(1);
      expect(stored.map((x) => x.id)).toEqual(["fresh_1"]);

      expect(getSnapshotFreshness(now - SNAPSHOT_STALE_WARNING_MS - 1000, now).isStale).toBe(true);
      expect(getSnapshotFreshness(now - 60_000, now).isStale).toBe(false);
    });

    it("removes all NEXT_PUBLIC_MOBILE_API_KEY references from client/server runtime modules", () => {
      const walk = (dir: string): string[] => {
        const out: string[] = [];
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          const st = statSync(full);
          if (st.isDirectory()) out.push(...walk(full));
          else if (/\.(ts|tsx|js|mjs)$/.test(entry)) out.push(full);
        }
        return out;
      };
      const codeFiles = [
        ...walk(resolve(process.cwd(), "app")),
        ...walk(resolve(process.cwd(), "lib")),
        ...walk(resolve(process.cwd(), "hooks")),
        ...walk(resolve(process.cwd(), "components")),
      ];
      for (const f of codeFiles) {
        expect(readFileSync(f, "utf8")).not.toContain("NEXT_PUBLIC_MOBILE_API_KEY");
      }
    });
  });

  // ---------------------------------------------------------------------------
  // G. Dual-Role, Teacher Self-Leave, HEALTH_ROLES, save-marks HTTP Status
  // ---------------------------------------------------------------------------
  describe("G. Dual-role authorization, self teacher leave, HEALTH_ROLES & save-marks status codes", () => {
    it("supports simultaneous teacher + guardian roles across portals and RBAC without relaxing pure guardian isolation", async () => {
      const {
        sessionSupportsPortal,
        portalOwnerKey,
        sessionMatchesExpectedOwner,
      } = await import("@/lib/offline-auth");
      const { evaluatePermissionAndStepUp } = await import("@/lib/permissions-server");
      const { HEALTH_ROLES } = await import("@/lib/student-health/model");

      const dualSession = {
        madrasaId: "mad_1",
        userId: "usr_dual",
        role: "teacher",
        roles: ["teacher", "parent"],
      };
      expect(sessionSupportsPortal(dualSession, "teacher")).toBe(true);
      expect(sessionSupportsPortal(dualSession, "student")).toBe(true);
      expect(portalOwnerKey(dualSession, "teacher")).toBe("mad_1:usr_dual:teacher");
      expect(portalOwnerKey(dualSession, "student")).toBe("mad_1:usr_dual:student");
      expect(sessionMatchesExpectedOwner(dualSession, "mad_1:usr_dual:student")).toBe(true);
      expect(sessionMatchesExpectedOwner(dualSession, "mad_1:usr_dual:teacher")).toBe(true);

      const dualPermCtx = makeIdentity({
        role: "teacher",
        roles: ["teacher", "parent"],
        permissions: ["hifz.edit"],
      }).perms as any;

      const dualAllowed = await evaluatePermissionAndStepUp(
        dualPermCtx,
        {
          userId: "usr_dual",
          madrasaId: "mad_1",
          permissions: ["hifz.edit"],
          roles: ["teacher", "hifz_teacher"],
          denyRoles: ["student", "parent", "guardian", "guardian_student"],
        },
        false,
      );
      expect(dualAllowed.allowed).toBe(true);

      const pureParentCtx = makeIdentity({
        role: "parent",
        roles: ["parent"],
        permissions: ["hifz.edit"],
      }).perms as any;
      const pureParentBlocked = await evaluatePermissionAndStepUp(
        pureParentCtx,
        {
          userId: "usr_parent",
          madrasaId: "mad_1",
          permissions: ["hifz.edit"],
          roles: ["teacher", "hifz_teacher"],
          denyRoles: ["student", "parent", "guardian", "guardian_student"],
        },
        false,
      );
      expect(pureParentBlocked.allowed).toBe(false);

      expect(HEALTH_ROLES).toContain("ustad");
      expect(HEALTH_ROLES).toContain("hifz_teacher");
    });

    it("lets teachers submit own leave from teacher portal and detects overlaps", async () => {
      const { submitSelfTeacherLeave } = await import("@/app/actions/leaves");
      const portalIdentity = await import("@/lib/portal/identity");

      const teacherId = makeIdentity({
        role: "teacher",
        roles: ["teacher", "parent"],
        teacherId: "tch_1",
      });
      vi.spyOn(portalIdentity, "webTeacher").mockResolvedValue({
        i: teacherId as any,
        scope: {
          teacher: { id: "tch_1", phone: "01711000000" },
          staff: null,
          display: { name: "মাওলানা যায়েদ", designation: "উস্তাদ" },
          keys: ["tch_1"],
        } as any,
      });

      const first = await submitSelfTeacherLeave({
        leaveType: "CASUAL",
        startDate: "2026-09-01",
        endDate: "2026-09-02",
        reason: "পারিবারিক জরুরি কাজ",
      });
      expect(first.success).toBe(true);
      expect(first.application?.source).toBe("SELF");

      h.meta = { teacher_leave_applications: [first.application] };
      const overlap = await submitSelfTeacherLeave({
        leaveType: "SICK",
        startDate: "2026-09-02",
        endDate: "2026-09-03",
        reason: "দ্বিতীয় আবেদন",
      });
      expect(overlap.error).toContain("ইতিমধ্যে");
    });

    it("returns accurate HTTP statuses from /api/teacher/save-marks for bad JSON, validation, lock & auth errors", async () => {
      vi.doMock("@/app/actions/exams", () => ({
        saveExamMarks: h.saveExamMarksMock,
      }));
      const portalIdentity = await import("@/lib/portal/identity");
      const teacherId = makeIdentity({ role: "teacher", teacherId: "tch_1" });
      vi.spyOn(portalIdentity, "webTeacher").mockResolvedValue({
        i: teacherId as any,
        scope: {} as any,
      });

      const { POST } = await import("@/app/api/teacher/save-marks/route");

      // Invalid JSON -> 400
      const badJsonReq = new Request("http://localhost/api/teacher/save-marks", {
        method: "POST",
        body: "{bad-json",
      });
      const res400Json = await POST(badJsonReq as any);
      expect(res400Json.status).toBe(400);

      // VALIDATION_ERROR -> 400
      h.saveExamMarksMock.mockResolvedValueOnce({ error: "Invalid marks", code: "VALIDATION_ERROR" });
      const res400Val = await POST(
        new Request("http://localhost/api/teacher/save-marks", {
          method: "POST",
          body: JSON.stringify({ exam_id: "e1", class_id: "c1", subject_name: "কোরআন", records: [] }),
        }) as any,
      );
      expect(res400Val.status).toBe(400);

      // EXAM_LOCKED -> 409
      h.saveExamMarksMock.mockResolvedValueOnce({ error: "Locked", code: "EXAM_LOCKED" });
      const res409 = await POST(
        new Request("http://localhost/api/teacher/save-marks", {
          method: "POST",
          body: JSON.stringify({ exam_id: "e1", class_id: "c1", subject_name: "কোরআন", records: [] }),
        }) as any,
      );
      expect(res409.status).toBe(409);

      // EXAM_LOCK_UNAVAILABLE -> 503
      h.saveExamMarksMock.mockResolvedValueOnce({ error: "Unavailable", code: "EXAM_LOCK_UNAVAILABLE" });
      const res503 = await POST(
        new Request("http://localhost/api/teacher/save-marks", {
          method: "POST",
          body: JSON.stringify({ exam_id: "e1", class_id: "c1", subject_name: "কোরআন", records: [] }),
        }) as any,
      );
      expect(res503.status).toBe(503);

      // UNAUTHENTICATED -> 401
      h.saveExamMarksMock.mockResolvedValueOnce({ error: "Unauth", code: "UNAUTHENTICATED" });
      const res401 = await POST(
        new Request("http://localhost/api/teacher/save-marks", {
          method: "POST",
          body: JSON.stringify({ exam_id: "e1", class_id: "c1", subject_name: "কোরআন", records: [] }),
        }) as any,
      );
      expect(res401.status).toBe(401);
    });
  });

  // ---------------------------------------------------------------------------
  // H. FOLLOWUP154b SQL Migration Integrity
  // ---------------------------------------------------------------------------
  describe("H. supabase_followup154b_portal_hardening_migration.sql safety & parity", () => {
    it("is additive, idempotent, fail-soft, search_path-hardened, and removes madrasa_id IS NULL + expires >24h intents", () => {
      const sql = readFileSync(
        resolve(process.cwd(), "supabase_followup154b_portal_hardening_migration.sql"),
        "utf8",
      );
      expect(sql).toMatch(/^--[\s\S]*?\nBEGIN;/);
      expect(sql.trimEnd()).toMatch(/COMMIT;$/);
      expect(sql).not.toMatch(/\b(DROP\s+TABLE|DROP\s+FUNCTION|TRUNCATE)\b/i);
      expect(sql).not.toContain("qawmi.registry_write");
      expect(sql).toContain("ADD COLUMN IF NOT EXISTS madrasa_id uuid");
      expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_class_subjects_madrasa_id");
      expect(sql).toContain("EXCEPTION\n  WHEN others THEN");
      expect(sql).toContain("CREATE OR REPLACE FUNCTION public.round7_set_subject_teacher");
      expect(sql).not.toMatch(/round7_set_subject_teacher[\s\S]*?madrasa_id IS NULL/i);
      expect(sql).toContain("CREATE OR REPLACE FUNCTION public.write_portal_fee_intent");
      expect(sql).toContain("'status','EXPIRED'");
      expect(sql).toContain("SET search_path=''");
      expect(sql).toContain("TO service_role;");
      expect(sql).toContain("NOTIFY pgrst,'reload schema';");
    });
  });
});
