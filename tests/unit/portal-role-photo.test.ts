import { describe, it, expect } from "vitest";
import { attendanceStats } from "@/lib/portal/rules";
import {
  projectStudentPortalSibling,
  sanitizeStudentPortalChild,
} from "@/lib/portal/identity";
import {
  examResultGrade,
  projectClassTeacher,
  projectExamSummary,
  resolveMadrasaAddress,
  routineSubjectSerials,
  routineTeacherName,
  sortBySubjectSerial,
  studentAdmissionDetail,
  subjectSerialFor,
} from "@/lib/portal/snapshot-contract";
import { routines } from "@/lib/portal/queries";

describe("attendance percentage excludes Leave from the denominator", () => {
  it("3 present / 9 absent / 70 leave = 25%", () => {
    const rows = [
      ...Array.from({ length: 3 }, () => ({ status: "Present" })),
      ...Array.from({ length: 9 }, () => ({ status: "Absent" })),
      ...Array.from({ length: 70 }, () => ({ status: "Leave" })),
    ];
    const stats = attendanceStats(rows);
    expect(stats).toMatchObject({ present: 3, absent: 9, leave: 70, total: 82 });
    expect(stats.percentage).toBe(25);
  });
  it("only Leave rows -> no percentage, never 0%", () => {
    expect(attendanceStats([{ status: "Leave" }]).percentage).toBeNull();
  });
});

describe("student portal projection aliases (mobile contract)", () => {
  it("sibling carries full_name, roll and student_id_code", () => {
    const sibling = projectStudentPortalSibling({
      id: "s1",
      madrasa_id: "m1",
      first_name: "আহমেদ",
      last_name: "আব্দুল্লাহ",
      roll_number: 7,
      class_id: "c1",
      classes: { id: "c1", name: "হিফজ" },
      student_id_formatted: "MM-480001",
      photo_url: "https://cdn.example/p.jpg",
    });
    expect(sibling.full_name).toBe("আহমেদ আব্দুল্লাহ");
    expect(sibling.student_id_code).toBe("MM-480001");
    expect(sibling.roll_number).toBe(7);
    expect(sibling.photo_url).toBe("https://cdn.example/p.jpg");
  });
  it("active child carries full_name + student_id_code, secrets stripped", () => {
    const child = sanitizeStudentPortalChild({
      id: "s1",
      first_name: "আহমেদ",
      last_name: "আব্দুল্লাহ",
      student_id_formatted: "MM-480001",
      portal_password: "should-not-leak",
    });
    expect((child as any).full_name).toBe("আহমেদ আব্দুল্লাহ");
    expect((child as any).student_id_code).toBe("MM-480001");
    expect((child as any).portal_password).toBeUndefined();
  });
});

describe("portal snapshot contract: madrasa address", () => {
  it("madrasas table address wins over metadata", () => {
    expect(
      resolveMadrasaAddress("টেবিলের ঠিকানা", { address: "মেটার ঠিকানা" }),
    ).toBe("টেবিলের ঠিকানা");
  });
  it("falls back to metadata address, then madrasa_info.address, else null", () => {
    expect(resolveMadrasaAddress("", { address: "মেটার ঠিকানা" })).toBe(
      "মেটার ঠিকানা",
    );
    expect(
      resolveMadrasaAddress(null, { madrasa_info: { address: "তথ্যের ঠিকানা" } }),
    ).toBe("তথ্যের ঠিকানা");
    expect(resolveMadrasaAddress(null, {})).toBeNull();
    expect(resolveMadrasaAddress("  ", null)).toBeNull();
  });
});

describe("portal snapshot contract: routines teacher_name", () => {
  const slot = (over: Record<string, any> = {}) => ({
    id: "r1",
    madrasa_id: "m1",
    class_id: "c1",
    teacher_id: "t1",
    day_of_week: "Saturday",
    start_time: "08:00",
    end_time: "09:00",
    room_number: "101",
    routine_type: "Class",
    classes: { id: "c1", name: "হিফজ" },
    subjects: { id: "sub1", name: "কুরআন" },
    teachers: { id: "t1", first_name: "মাওলানা", last_name: "করিম", madrasa_id: "m1" },
    ...over,
  });
  const fakeDb = (data: any[]) => {
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      in: () => builder,
      order: () => builder,
      range: async () => ({ data, error: null }),
    };
    return { from: () => builder };
  };

  it("routines() carries teacher_name for the slot's teacher", async () => {
    const [row] = await routines(fakeDb([slot()]), "m1", ["c1"]);
    expect(row.teacher_name).toBe("মাওলানা করিম");
    expect(row.display_subtitle).toBe("মাওলানা করিম");
  });
  it("slot without a teacher -> teacher_name null", async () => {
    const [row] = await routines(
      fakeDb([slot({ teacher_id: null, teachers: null })]),
      "m1",
      ["c1"],
    );
    expect(row.teacher_name).toBeNull();
  });
  it("another tenant's teacher name never surfaces", async () => {
    const cross = slot({
      teachers: { id: "t1", first_name: "অন্য", last_name: "মাদরাসা", madrasa_id: "m2" },
    });
    expect(routineTeacherName(cross, "m1")).toBeNull();
    const [row] = await routines(fakeDb([cross]), "m1", ["c1"]);
    expect(row.teacher_name).toBeNull();
    expect(row.display_subtitle).toBe("");
  });
});

describe("portal snapshot contract: class_teacher", () => {
  const teacherRow = {
    id: "t1",
    first_name: "মাওলানা",
    last_name: "করিম",
    designation: "নিগরান",
    madrasa_id: "m1",
  };
  it("resolves classes.class_teacher_id via tenant teachers, name+designation only", () => {
    const ct = projectClassTeacher({
      tenant: "m1",
      classRow: { id: "c1", madrasa_id: "m1", class_teacher_id: "t1" },
      metaEntry: undefined,
      teacherRows: [{ ...teacherRow, phone: "01xxxxxxxxx" }],
    });
    expect(ct).toEqual({ name: "মাওলানা করিম", designation: "নিগরান" });
    expect(ct).not.toHaveProperty("phone");
  });
  it("falls through in_charge_teacher_id, then metadata assignment", () => {
    expect(
      projectClassTeacher({
        tenant: "m1",
        classRow: { id: "c1", madrasa_id: "m1", in_charge_teacher_id: "t1" },
        metaEntry: undefined,
        teacherRows: [teacherRow],
      })?.name,
    ).toBe("মাওলানা করিম");
    expect(
      projectClassTeacher({
        tenant: "m1",
        classRow: { id: "c1", madrasa_id: "m1" },
        metaEntry: {
          teacher_id: "t9",
          teacher_name: "হাফেজ রহিম",
          teacher_designation: "মুদাররিস",
        },
        teacherRows: [],
      }),
    ).toEqual({ name: "হাফেজ রহিম", designation: "মুদাররিস" });
  });
  it("another tenant's teacher row is rejected, no invented name", () => {
    expect(
      projectClassTeacher({
        tenant: "m1",
        classRow: { id: "c1", madrasa_id: "m1", class_teacher_id: "t1" },
        metaEntry: undefined,
        teacherRows: [{ ...teacherRow, madrasa_id: "m2" }],
      }),
    ).toBeNull();
    expect(
      projectClassTeacher({
        tenant: "m1",
        classRow: { id: "c1", madrasa_id: "m2", class_teacher_id: "t1" },
        metaEntry: undefined,
        teacherRows: [teacherRow],
      }),
    ).toBeNull();
  });
  it("nothing assigned -> null", () => {
    expect(
      projectClassTeacher({
        tenant: "m1",
        classRow: { id: "c1", madrasa_id: "m1" },
        metaEntry: undefined,
        teacherRows: [],
      }),
    ).toBeNull();
  });
});

describe("portal snapshot contract: admission detail (active child only)", () => {
  const child = {
    id: "s1",
    madrasa_id: "m1",
    created_at: "2026-01-05T00:00:00.000Z",
    father_name: "পিতার নাম",
    mother_name: "",
    guardian_relation: "পিতা",
    address: "",
    residential_status: "আবাসিক",
    previous_madrasa: "",
  };
  const meta = {
    student_profiles: { s1: { admission_date: "2026-01-10" } },
    admissions: [
      {
        confirmed_student_id: "s1",
        madrasa_id: "m1",
        session_name: "১৪৪৭-৪৮ হিজরি",
        mother_name: "মাতার নাম",
        present_address: "গ্রাম, জেলা",
        previous_institution: "আগের মাদরাসা",
      },
    ],
  };
  it("projects explicit admission fields from profile + admission record", () => {
    expect(studentAdmissionDetail(child, meta, "m1")).toEqual({
      admission_date: "2026-01-10",
      session_name: "১৪৪৭-৪৮ হিজরি",
      father_name: "পিতার নাম",
      mother_name: "মাতার নাম",
      guardian_relation: "পিতা",
      address: "গ্রাম, জেলা",
      residential_status: "আবাসিক",
      previous_madrasa: "আগের মাদরাসা",
    });
  });
  it("created_at is never presented as admission_date", () => {
    const detail = studentAdmissionDetail(child, { admissions: [] }, "m1");
    expect(detail.admission_date).toBeNull();
    expect(detail.session_name).toBeNull();
    expect(detail.mother_name).toBeNull();
  });
  it("another tenant's admission record is ignored", () => {
    const detail = studentAdmissionDetail(
      child,
      { admissions: [{ ...meta.admissions[0], madrasa_id: "m2" }] },
      "m1",
    );
    expect(detail.session_name).toBeNull();
    expect(detail.address).toBeNull();
  });
  it("sibling projection carries no admission detail", () => {
    const sibling: Record<string, any> = projectStudentPortalSibling({
      ...child,
      first_name: "আহমেদ",
      last_name: "আব্দুল্লাহ",
      class_id: "c1",
      classes: { id: "c1", name: "হিফজ" },
      admission_date: "2026-01-10",
      session_name: "১৪৪৭-৪৮ হিজরি",
    });
    for (const key of [
      "admission_date",
      "session_name",
      "father_name",
      "mother_name",
      "guardian_relation",
      "address",
      "residential_status",
      "previous_madrasa",
    ]) {
      expect(sibling).not.toHaveProperty(key);
    }
  });
});

describe("portal snapshot contract: exam result grade", () => {
  // Summary subjects only cover exam_subjects definitions; the first
  // subject (প্রাক্টিকাল, 95/100) is a raw row outside them.
  const summarySubjects = [
    { subjectName: "কুরআন", hasEntered: true, gradeLabel: "মুমতাজ (A+)", totalMarks: 100 },
    { subjectName: "হাদীস", hasEntered: true, gradeLabel: "জায়্যিদ জিদ্দান (A)", totalMarks: 100 },
  ];
  it("first subject outside summary definitions still gets a computed grade", () => {
    expect(
      examResultGrade(
        { subject_name: "প্রাক্টিকাল", marks_obtained: 95, total_marks: 100 },
        summarySubjects,
        null,
      ),
    ).toBe("মুমতাজ (A+)");
  });
  it("summary grade wins for defined subjects, whitespace-tolerant", () => {
    expect(
      examResultGrade(
        { subject_name: " হাদীস ", marks_obtained: 72, total_marks: 100 },
        summarySubjects,
        null,
      ),
    ).toBe("জায়্যিদ জিদ্দান (A)");
  });
  it("no entered marks -> grade null; failed marks -> fail label", () => {
    expect(
      examResultGrade(
        { subject_name: "প্রাক্টিকাল", marks_obtained: null, total_marks: 100 },
        summarySubjects,
        null,
      ),
    ).toBeNull();
    expect(
      examResultGrade(
        { subject_name: "প্রাক্টিকাল", marks_obtained: 20, total_marks: 100 },
        summarySubjects,
        null,
      ),
    ).toBe("রাসিব (Fail)");
  });
});

describe("portal snapshot contract: subject serial from routine", () => {
  const timetable = [
    { subject_id: "sub2", subject_name: "কুরআন", day_of_week: "Saturday", start_time: "09:00", item_type: "SUBJECT" },
    { subject_id: "sub1", subject_name: "প্রাক্টিকাল", day_of_week: "Saturday", start_time: "08:00", item_type: "SUBJECT" },
    { subject_id: null, subject_name: "নামাজের বিরতি", day_of_week: "Saturday", start_time: "10:00", item_type: "BREAK" },
    { subject_id: "sub3", subject_name: "হাদীস", day_of_week: "Sunday", start_time: "08:00", item_type: "SUBJECT" },
    { subject_id: "sub2", subject_name: "কুরআন", day_of_week: "Sunday", start_time: "09:00", item_type: "SUBJECT" },
  ];
  it("serial follows routine order (first period first), breaks skipped", () => {
    const serials = routineSubjectSerials(timetable);
    expect(subjectSerialFor(serials, { subject_name: "প্রাক্টিকাল" })).toBe(1);
    expect(subjectSerialFor(serials, { subject_id: "sub2" })).toBe(2);
    expect(subjectSerialFor(serials, { subject_name: "হাদীস" })).toBe(3);
    expect(subjectSerialFor(serials, { subject_name: "অজানা" })).toBeNull();
  });
  it("explicit serial field on a routine row wins", () => {
    const serials = routineSubjectSerials([
      { subject_name: "কুরআন", day_of_week: "Saturday", start_time: "08:00", sort_order: 5 },
      { subject_name: "প্রাক্টিকাল", day_of_week: "Saturday", start_time: "09:00" },
    ]);
    expect(subjectSerialFor(serials, { subject_name: "কুরআন" })).toBe(5);
    expect(subjectSerialFor(serials, { subject_name: "প্রাক্টিকাল" })).toBe(6);
  });
  it("results sort by serial, unknown last, existing order stable", () => {
    const serials = routineSubjectSerials(timetable);
    const rows = [
      { subject_name: "হাদীস" },
      { subject_name: "অজানা" },
      { subject_name: "প্রাক্টিকাল" },
      { subject_name: "কুরআন" },
    ].map((r) => ({ ...r, subject_serial: subjectSerialFor(serials, r) }));
    expect(sortBySubjectSerial(rows).map((r) => r.subject_name)).toEqual([
      "প্রাক্টিকাল",
      "কুরআন",
      "হাদীস",
      "অজানা",
    ]);
  });
});

describe("portal snapshot contract: exam summary position fields", () => {
  const summary = {
    hasMarks: true,
    totalObtained: 270,
    totalMax: 300,
    percentage: 90,
    gpa: 5,
    gradeLabel: "মুমতাজ (A+)",
    gradeColor: "emerald",
    isPassed: true,
    statusLabel: "উত্তীর্ণ",
    failedSubjectCount: 0,
    subjects: [],
  };
  it("position mirrors merit_position with totals/percentage/grade_label", () => {
    const entry = projectExamSummary({
      childId: "s1",
      exam: { id: "e1", title: "বার্ষিক পরীক্ষা", year: "১৪৪৭" },
      summary,
      merit: { meritPosition: 2, totalCandidates: 30, formattedPosition: "২য়" },
      subjects: [],
    });
    expect(entry.position).toBe(2);
    expect(entry.merit_position).toBe(2);
    expect(entry.total_candidates).toBe(30);
    expect(entry.percentage).toBe(90);
    expect(entry.grade_label).toBe("মুমতাজ (A+)");
    expect(entry.total_obtained).toBe(270);
    expect(entry.total_max).toBe(300);
    expect(entry.exam_title).toBe("বার্ষিক পরীক্ষা");
  });
  it("position is explicit null when it cannot be computed", () => {
    const entry = projectExamSummary({
      childId: "s1",
      exam: { id: "e1", title: "বার্ষিক পরীক্ষা", year: null },
      summary: { ...summary, hasMarks: false },
      merit: { meritPosition: null, totalCandidates: 0, formattedPosition: "অপেক্ষমাণ" },
      subjects: [],
    });
    expect(entry.position).toBeNull();
    expect(entry.merit_position).toBeNull();
    expect(entry.has_marks).toBe(false);
  });
});
