import { describe, it, expect } from "vitest";
import { attendanceStats } from "@/lib/portal/rules";
import {
  projectStudentPortalSibling,
  sanitizeStudentPortalChild,
} from "@/lib/portal/identity";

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
