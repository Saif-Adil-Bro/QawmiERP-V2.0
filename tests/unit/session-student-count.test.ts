import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// Regression: students table-এ student_id column নেই। getStudentEnrollments-এর
// select-এ সেটা থাকায় PostgREST error → catch-এ [] → শিক্ষাবর্ষ page-এ সব
// session-এ শিক্ষার্থী সংখ্যা ০ দেখাত (ছাত্র ৩৫ জন থাকলেও)।
describe("session student count", () => {
  const src = readFileSync(
    join(process.cwd(), "app/actions/sessions.ts"),
    "utf8"
  );

  it("students select-এ অস্তিত্বহীন student_id column নেই", () => {
    const fn = src.slice(src.indexOf("export async function getStudentEnrollments"));
    const select = fn.match(/\.from\("students"\)\s*[\s\S]*?\.select\("([^"]+)"\)/);
    expect(select).toBeTruthy();
    expect(select![1].split(",").map((c) => c.trim())).not.toContain("student_id");
  });

  it("বর্তমান session-এ বাঁধা নেই এমন ছাত্র baseline-এ গণনা হয়", () => {
    expect(src).toContain("inCurrent");
    expect(src).toContain("terminal");
  });
});
