import { describe, it, expect } from "vitest";
import {
  findRollConflict,
  normalizeRollForComparison,
  type MetaRollProfileRow,
  type SqlRollStudentRow,
} from "@/lib/student-utils";

describe("FOLLOWUP60 — Merged Roll Availability (SQL + Metadata Profiles)", () => {
  const CLASS_NURANI_1 = "cls-nurani-1";
  const CLASS_HIFZ = "cls-hifz";

  const sqlStudents: SqlRollStudentRow[] = [
    {
      id: "stu-abdullah",
      class_id: CLASS_NURANI_1,
      roll_number: "1",
      first_name: "আবদুল্লাহ",
      last_name: "আল আমিন",
    },
    {
      id: "stu-other-class",
      class_id: CLASS_HIFZ,
      roll_number: "5",
      first_name: "ইউসুফ",
      last_name: "আহমদ",
    },
  ];

  const metaProfiles: Record<string, MetaRollProfileRow> = {
    // Live regression: student admitted with SQL class_id=null, activated into metadata only
    "stu-future-verified": {
      class_id: CLASS_NURANI_1,
      roll_number: "2",
      first_name: "ভবিষ্যৎ",
      last_name: "যাচাই",
    },
    // Metadata profile with Bengali digit roll and no name fields (e.g. activatePlacements)
    "stu-bn-roll": {
      class_id: CLASS_NURANI_1,
      roll_number: "৩",
    },
    // Metadata profile in a different class
    "stu-hifz-meta": {
      class_id: CLASS_HIFZ,
      roll_number: "2",
      full_name: "মাহমুদ হাসান",
    },
  };

  it("1. SQL-only occupant blocks and names the student", () => {
    const res = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "1",
      sqlStudents,
      metaProfiles,
    });
    expect(res.available).toBe(false);
    expect(res.conflictSource).toBe("sql");
    expect(res.conflictStudentId).toBe("stu-abdullah");
    expect(res.conflictStudentName).toBe("আবদুল্লাহ আল আমিন");
  });

  it("2. metadata-only occupant blocks (live regression: transfer into Nurani-1 roll 2)", () => {
    const res = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "2",
      sqlStudents,
      metaProfiles,
      excludeStudentId: "stu-abdullah",
    });
    expect(res.available).toBe(false);
    expect(res.conflictSource).toBe("metadata");
    expect(res.conflictStudentId).toBe("stu-future-verified");
    expect(res.conflictStudentName).toBe("ভবিষ্যৎ যাচাই");
  });

  it("3. excludeStudentId prevents a student from blocking themselves in both SQL and metadata", () => {
    // Self in SQL
    const selfSql = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "1",
      sqlStudents,
      metaProfiles,
      excludeStudentId: "stu-abdullah",
    });
    expect(selfSql.available).toBe(true);

    // Self in metadata
    const selfMeta = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "2",
      sqlStudents,
      metaProfiles,
      excludeStudentId: "stu-future-verified",
    });
    expect(selfMeta.available).toBe(true);
  });

  it("4. different class or genuinely free roll does not block", () => {
    // Roll 5 is taken in CLASS_HIFZ, free in CLASS_NURANI_1
    const freeInNurani = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "5",
      sqlStudents,
      metaProfiles,
    });
    expect(freeInNurani.available).toBe(true);

    // Roll 1 is taken in CLASS_NURANI_1, free in CLASS_HIFZ
    const freeInHifz = findRollConflict({
      classId: CLASS_HIFZ,
      rollNumber: "1",
      sqlStudents,
      metaProfiles,
    });
    expect(freeInHifz.available).toBe(true);

    // Roll 99 is free everywhere
    const freeRoll = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "99",
      sqlStudents,
      metaProfiles,
    });
    expect(freeRoll.available).toBe(true);
  });

  it("5. Bengali-digit roll in metadata or SQL blocks ASCII equivalent (and vice versa)", () => {
    expect(normalizeRollForComparison("২")).toBe("2");
    expect(normalizeRollForComparison("১২")).toBe("12");
    expect(normalizeRollForComparison(" 03 ")).toBe("03");

    // Profile holds Bengali "৩", request asks for ASCII "3"
    const bnBlocksAscii = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "3",
      sqlStudents,
      metaProfiles,
    });
    expect(bnBlocksAscii.available).toBe(false);
    expect(bnBlocksAscii.conflictSource).toBe("metadata");
    expect(bnBlocksAscii.conflictStudentId).toBe("stu-bn-roll");
    // Profile had no name fields -> undefined so server action can look up SQL name
    expect(bnBlocksAscii.conflictStudentName).toBeUndefined();

    // Profile holds ASCII "2", request asks for Bengali "২"
    const asciiBlocksBn = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "২",
      sqlStudents,
      metaProfiles,
      excludeStudentId: "stu-abdullah",
    });
    expect(asciiBlocksBn.available).toBe(false);
    expect(asciiBlocksBn.conflictStudentId).toBe("stu-future-verified");
    expect(asciiBlocksBn.conflictStudentName).toBe("ভবিষ্যৎ যাচাই");

    // SQL holds ASCII "1", request asks for Bengali "১"
    const sqlAsciiBlocksBn = findRollConflict({
      classId: CLASS_NURANI_1,
      rollNumber: "১",
      sqlStudents,
      metaProfiles,
    });
    expect(sqlAsciiBlocksBn.available).toBe(false);
    expect(sqlAsciiBlocksBn.conflictSource).toBe("sql");
    expect(sqlAsciiBlocksBn.conflictStudentId).toBe("stu-abdullah");
  });
});
