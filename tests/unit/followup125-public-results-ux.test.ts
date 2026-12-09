import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import {
  buildPublicResultsStudentIdPlaceholder,
  defaultPublicWebsiteConfig,
} from "@/lib/public-website";

const mockLookup = vi.fn();

vi.mock("@/lib/public-website-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/public-website-server")>();
  return {
    ...actual,
    lookupPublicStudentExamResult: (...args: any[]) => mockLookup(...args),
  };
});

import { searchPublicExamResultAction } from "@/app/actions/public-results";
import { PublicExamResultsClient } from "@/components/public-website/PublicExamResultsClient";

describe("FOLLOWUP125 — Public results inline search and own-prefix placeholder", () => {
  it("derives the Student ID placeholder from the tenant's own prefix and falls back cleanly when absent/disabled", () => {
    expect(buildPublicResultsStudentIdPlaceholder("DAR", true)).toBe(
      "যেমন: DAR-480001 বা 480001"
    );
    expect(buildPublicResultsStudentIdPlaceholder(" ahm ", true)).toBe(
      "যেমন: AHM-480001 বা 480001"
    );
    expect(buildPublicResultsStudentIdPlaceholder("", true)).toBe("যেমন: 480001");
    expect(buildPublicResultsStudentIdPlaceholder(null, true)).toBe("যেমন: 480001");
    expect(buildPublicResultsStudentIdPlaceholder("DAR", false)).toBe("যেমন: 480001");

    // Ensure hardcoded test-tenant prefix MUSE is completely removed from results UI
    const pageSrc = fs.readFileSync(
      path.join(process.cwd(), "app/s/[slug]/results/page.tsx"),
      "utf8"
    );
    const clientSrc = fs.readFileSync(
      path.join(process.cwd(), "components/public-website/PublicExamResultsClient.tsx"),
      "utf8"
    );
    expect(pageSrc).not.toContain("MUSE-480001");
    expect(pageSrc).not.toContain('method="GET"');
    expect(clientSrc).not.toContain("MUSE-480001");
    expect(clientSrc).not.toContain('method="GET"');
  });

  it("renders PublicExamResultsClient with tenant-derived placeholder and inline result card", () => {
    const html = renderToStaticMarkup(
      React.createElement(PublicExamResultsClient, {
        slug: "darul-ulum",
        exams: [
          {
            id: "ex-1",
            name: "বার্ষিক পরীক্ষা ২০২৬",
            start_date: "2026-11-20",
            published_at: null,
          },
        ],
        initialSelectedExamId: "ex-1",
        initialStudentIdQuery: "DAR-480001",
        initialResult: {
          examId: "ex-1",
          examName: "বার্ষিক পরীক্ষা ২০২৬",
          studentName: "আব্দুল্লাহ আল-মামুন",
          studentDisplayId: "DAR-480001",
          className: "দাওরায়ে হাদিস",
          rollNumber: "1",
          totalObtained: 92,
          totalMax: 100,
          percentage: 92,
          gpa: 5,
          gradeLabel: "মুমতাজ (A+)",
          gradeColor: "emerald",
          isPassed: true,
          statusLabel: "উত্তীর্ণ",
          meritPosition: 1,
          formattedMeritPosition: "১ম স্থান",
          subjects: [
            {
              subjectName: "বুখারী শরীফ",
              hasEntered: true,
              marksObtained: 92,
              totalMarks: 100,
              percentage: 92,
              gpa: 5,
              gradeLabel: "মুমতাজ (A+)",
              gradeColor: "emerald",
              isFailed: false,
              subParts: [],
            },
          ],
        },
        initialNotFoundMessage: null,
        studentIdPlaceholder: "যেমন: DAR-480001 বা 480001",
        theme: {
          swatchClass: "bg-emerald-600",
          primaryBtnClass: "bg-emerald-600 text-white",
          accentTextClass: "text-emerald-700",
        },
      })
    );

    expect(html).toContain('placeholder="যেমন: DAR-480001 বা 480001"');
    expect(html).not.toContain("MUSE-480001");
    expect(html).not.toContain('method="GET"');
    expect(html).toContain("আব্দুল্লাহ আল-মামুন");
    expect(html).toContain("DAR-480001");
    expect(html).toContain("বুখারী শরীফ");
  });

  it("searchPublicExamResultAction returns only the queried student's isolated result without leaking site internals or classmates", async () => {
    mockLookup.mockResolvedValueOnce({
      allowed: true,
      site: {
        madrasaId: "m-dar",
        madrasaName: "দারুল উলুম",
        config: defaultPublicWebsiteConfig({ name: "দারুল উলুম" }),
      },
      exams: [
        {
          id: "ex-1",
          name: "বার্ষিক পরীক্ষা ২০২৬",
          start_date: "2026-11-20",
          published_at: null,
        },
      ],
      selectedExamId: "ex-1",
      studentIdQuery: "DAR-480001",
      studentIdPlaceholder: "যেমন: DAR-480001 বা 480001",
      result: {
        examId: "ex-1",
        examName: "বার্ষিক পরীক্ষা ২০২৬",
        studentName: "আব্দুল্লাহ আল-মামুন",
        studentDisplayId: "DAR-480001",
        className: "দাওরায়ে হাদিস",
        rollNumber: "1",
        totalObtained: 92,
        totalMax: 100,
        percentage: 92,
        gpa: 5,
        gradeLabel: "মুমতাজ (A+)",
        gradeColor: "emerald",
        isPassed: true,
        statusLabel: "উত্তীর্ণ",
        meritPosition: 1,
        formattedMeritPosition: "১ম স্থান",
        subjects: [],
      },
      notFoundMessage: null,
    });

    const out = await searchPublicExamResultAction({
      slug: "darul-ulum",
      examId: "ex-1",
      studentIdentifier: "DAR-480001",
    });

    expect(mockLookup).toHaveBeenCalledWith({
      slug: "darul-ulum",
      examId: "ex-1",
      studentIdentifier: "DAR-480001",
    });
    expect(out.allowed).toBe(true);
    expect(out.studentIdPlaceholder).toBe("যেমন: DAR-480001 বা 480001");
    expect(out.result?.studentDisplayId).toBe("DAR-480001");
    expect(out.result?.studentName).toBe("আব্দুল্লাহ আল-মামুন");
    expect("site" in out).toBe(false);
  });
});
