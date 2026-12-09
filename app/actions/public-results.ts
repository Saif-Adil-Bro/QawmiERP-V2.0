"use server";

import type {
  PublicPublishedExamItem,
  PublicSingleStudentExamResult,
} from "@/lib/public-website";
import { lookupPublicStudentExamResult } from "@/lib/public-website-server";

export interface PublicExamResultSearchActionResult {
  allowed: boolean;
  exams: PublicPublishedExamItem[];
  selectedExamId: string;
  studentIdQuery: string;
  studentIdPlaceholder: string;
  result: PublicSingleStudentExamResult | null;
  notFoundMessage: string | null;
}

/**
 * Public inline search action for `/s/[slug]/results` (FOLLOWUP125).
 * Delegates directly to `lookupPublicStudentExamResult` so privacy, published-exam-only,
 * tenant isolation, and `show_results` guards remain 100% identical to SSR.
 */
export async function searchPublicExamResultAction(input: {
  slug: string;
  examId: string;
  studentIdentifier: string;
}): Promise<PublicExamResultSearchActionResult> {
  const lookup = await lookupPublicStudentExamResult({
    slug: String(input?.slug || "").trim(),
    examId: String(input?.examId || "").trim(),
    studentIdentifier: String(input?.studentIdentifier || "").trim(),
  });

  return {
    allowed: lookup.allowed,
    exams: lookup.exams,
    selectedExamId: lookup.selectedExamId,
    studentIdQuery: lookup.studentIdQuery,
    studentIdPlaceholder: lookup.studentIdPlaceholder,
    result: lookup.result,
    notFoundMessage: lookup.notFoundMessage,
  };
}
