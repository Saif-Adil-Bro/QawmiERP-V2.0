import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/kitab",
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("@/components/kitab/kitab-actions", () => ({
  AddKitabLogModal: () => null,
  EditKitabLogModal: () => null,
  KitabDeleteButton: () => null,
}));

vi.mock("@/app/actions/module-scope", () => ({
  saveKitabIncludeHifzAction: vi.fn(async () => ({ ok: true, includeHifz: false })),
}));

vi.mock("@/components/common/ModuleIntro", () => ({
  default: () => null,
}));

import KitabDashboardClient, {
  resolveKitabStudentDisplayId,
} from "@/components/kitab/KitabDashboardClient";

describe("FOLLOWUP123 — Kitab student list displays real formatted student ID", () => {
  it("renders student_id_formatted in KitabDashboardClient instead of the UUID slice", () => {
    const html = renderToStaticMarkup(
      React.createElement(KitabDashboardClient, {
        students: [
          {
            id: "a1b2c3d4-9999-4888-8777-666655554444",
            first_name: "আব্দুল্লাহ",
            last_name: "হাসান",
            roll_number: "1",
            class_id: "cls-1",
            class_name: "মিশকাত",
            student_id: "MUSE-480012",
            student_id_formatted: "MUSE-480012",
            show_student_id_prefix: true,
            madrasa_prefix: "MUSE",
          },
          {
            id: "e5f60718-1111-4222-8333-444455556666",
            first_name: "মুহাম্মাদ",
            last_name: "ইউসুফ",
            roll_number: "2",
            class_id: "cls-1",
            class_name: "মিশকাত",
            student_id: "480013",
            student_id_formatted: "480013",
            show_student_id_prefix: false,
            madrasa_prefix: "",
          },
          {
            id: "deadbeef-0000-4000-8000-000000000000",
            first_name: "নতুন",
            last_name: "শিক্ষার্থী",
            roll_number: "3",
            class_id: "cls-1",
            class_name: "মিশকাত",
          },
        ],
        logs: [],
        classes: [{ id: "cls-1", name: "মিশকাত" }],
      })
    );

    expect(html).toContain("ID: MUSE-480012");
    expect(html).not.toContain("ID: a1b2c3d4");

    expect(html).toContain("ID: 480013");
    expect(html).not.toContain("ID: e5f60718");

    // Falls back to short UUID only when no code exists
    expect(html).toContain("ID: deadbeef");
  });

  it("respects per-tenant show_student_id_prefix toggle and ignores UUID stored in student_id", () => {
    expect(
      resolveKitabStudentDisplayId({
        id: "11223344-aaaa-4bbb-8ccc-ddddeeeeffff",
        student_id_formatted: "MUSE-480025",
        show_student_id_prefix: false,
      })
    ).toBe("480025");

    expect(
      resolveKitabStudentDisplayId({
        id: "11223344-aaaa-4bbb-8ccc-ddddeeeeffff",
        student_id: "480025",
        show_student_id_prefix: true,
        madrasa_prefix: "AHM",
      })
    ).toBe("AHM-480025");

    expect(
      resolveKitabStudentDisplayId({
        id: "11223344-aaaa-4bbb-8ccc-ddddeeeeffff",
        student_id: "11223344-aaaa-4bbb-8ccc-ddddeeeeffff",
      })
    ).toBe("11223344");
  });
});
