import { describe, expect, it } from "vitest";
import {
  dayNameForDate,
  parseFaceScanStudentId,
  parseIdCardQrToken,
  teacherExamRoutines,
  teacherHomeKpi,
  teacherMarksSummary,
  teacherTodayRoutine,
} from "@/lib/portal/teacher-home";

describe("teacher today routine", () => {
  it("matches English and Bengali day names, sorts by start, cleans room", () => {
    // 2027-01-02 is a Saturday.
    expect(dayNameForDate("2027-01-02")).toBe("Saturday");
    const slots = teacherTodayRoutine(
      [
        { id: "2", class_id: "c1", class_name: "হিফজ", subject_name: "কুরআন", day_of_week: "শনিবার", start_time: "09:00", end_time: "10:00", clean_room: "১০১", item_type: "SUBJECT" },
        { id: "1", class_id: "c1", class_name: "হিফজ", subject_name: "বিরতি", day_of_week: "Saturday", start_time: "08:00", end_time: "08:30", clean_room: "", item_type: "BREAK" },
        { id: "3", class_id: "c1", day_of_week: "Sunday", start_time: "07:00" },
      ],
      "2027-01-02",
    );
    expect(slots.map((s) => s.id)).toEqual(["1", "2"]);
    expect(slots[1]).toMatchObject({ room: "১০১", subject_name: "কুরআন", day_of_week: "Saturday" });
    expect(slots[0].room).toBeNull();
  });
});

describe("teacher home KPI", () => {
  it("counts today only, own roster only, duplicates once", () => {
    const kpi = teacherHomeKpi({
      students: [{ id: "s1" }, { id: "s2" }, { id: "s3" }, { id: "s4" }],
      attendance: [
        { student_id: "s1", date: "2027-01-02", status: "Present" },
        { student_id: "s1", date: "2027-01-02", status: "Absent" },
        { student_id: "s2", date: "2027-01-02", status: "Absent" },
        { student_id: "s3", date: "2027-01-01", status: "Present" },
        { student_id: "other", date: "2027-01-02", status: "Present" },
      ],
      todayYmd: "2027-01-02",
    });
    expect(kpi).toMatchObject({
      total_students: 4, present: 1, absent: 1, marked: 2, unmarked: 2,
      attendance_percentage: 50,
    });
  });
});

describe("teacher marks summary", () => {
  it("summarizes own subject grants with pending and pass counts", () => {
    const rows = teacherMarksSummary({
      exams: [{ id: "e1", title: "বার্ষিক", status: "Published", is_locked: false }],
      subjects: [
        { exam_id: "e1", class_id: "c1", subject_name: "ফিকহ", total_marks: 100, pass_marks: 33 },
      ],
      marks: [
        { exam_id: "e1", subject_name: "ফিকহ", student_id: "s1", marks_obtained: 80 },
        { exam_id: "e1", subject_name: "ফিকহ", student_id: "s2", marks_obtained: 20 },
        { exam_id: "e1", subject_name: "ফিকহ", student_id: "outsider", marks_obtained: 99 },
        { exam_id: "e1", subject_name: "অন্য", student_id: "s3", marks_obtained: 50 },
      ],
      students: [
        { id: "s1", class_id: "c1" }, { id: "s2", class_id: "c1" }, { id: "s3", class_id: "c1" },
      ],
      classes: [{ id: "c1", name: "জামাত ১" }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      exam_name: "বার্ষিক", class_name: "জামাত ১", is_published: true,
      total_students: 3, entered_count: 2, pending_count: 1,
      average_marks: 50, highest_marks: 80, lowest_marks: 20, pass_count: 1,
    });
  });
});

describe("teacher exam routines", () => {
  it("keeps upcoming own-class rows only, sorted", () => {
    const rows = teacherExamRoutines({
      rows: [
        { id: "b", exam_id: "e1", class_id: "c1", exam_date: "2027-01-05", start_time: "09:00", subject: { name: "ফিকহ" }, class: { name: "জামাত ১" }, exam: { title: "বার্ষিক" }, room_number: "২" },
        { id: "a", exam_id: "e1", class_id: "c1", exam_date: "2027-01-03", start_time: "09:00" },
        { id: "past", exam_id: "e1", class_id: "c1", exam_date: "2027-01-01" },
        { id: "other-class", exam_id: "e1", class_id: "c9", exam_date: "2027-01-04" },
      ],
      classIds: ["c1"],
      todayYmd: "2027-01-02",
    });
    expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(rows[1]).toMatchObject({ subject_name: "ফিকহ", exam_name: "বার্ষিক", room_number: "২" });
  });
});

describe("ID card QR token parsing", () => {
  const token = "v_0123456789abcdef0123456789abcdef";
  it("accepts the web verify URL and bare token", () => {
    expect(parseIdCardQrToken(`https://demo.qawmierp.shop/verify/${token}`)).toBe(token);
    expect(parseIdCardQrToken(`https://x.example/verify/${token}?src=qr`)).toBe(token);
    expect(parseIdCardQrToken(token)).toBe(token);
  });
  it("rejects certificate QR, card numbers and junk", () => {
    expect(parseIdCardQrToken(`https://x.example/verify/certificate/${token}`)).toBeNull();
    expect(parseIdCardQrToken("QM-26-000125")).toBeNull();
    expect(parseIdCardQrToken("https://evil.example/phish")).toBeNull();
    expect(parseIdCardQrToken("")).toBeNull();
    expect(parseIdCardQrToken(null)).toBeNull();
  });
});

describe("face scan student id parsing", () => {
  it("accepts UUIDs and rejects everything else", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    expect(parseFaceScanStudentId(id)).toBe(id);
    expect(parseFaceScanStudentId(`  ${id.toUpperCase()} `)).toBe(id);
    expect(parseFaceScanStudentId("s1")).toBeNull();
    expect(parseFaceScanStudentId("")).toBeNull();
    expect(parseFaceScanStudentId(null)).toBeNull();
    expect(parseFaceScanStudentId(42)).toBeNull();
    expect(parseFaceScanStudentId(`${id}; drop table`)).toBeNull();
  });
});
