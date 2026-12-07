// Allocate the month's actual cost, not a rounded display rate. Distribute stray
// poisha by largest remainder with a stable student-ID tie break. Concessions
// reduce the pupil's due; they are not incoming cash or a transfer from Lillah.
export function boardingGross(
  costPoisha: number,
  meals: ReadonlyMap<string, number>,
) {
  const total = [...meals.values()].reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(costPoisha) || costPoisha < 0)
    throw Error("বাজার খরচের অঙ্ক যাচাই করুন।");
  const shares = [...meals]
    .map(([id, n]) => {
      const weight = costPoisha * n;
      if (!Number.isSafeInteger(weight) || !Number.isSafeInteger(n) || n <= 0)
        throw Error("মিলের হিসাব যাচাই করুন।");
      return { id, gross: Math.floor(weight / total), rem: weight % total };
    })
    .sort((a, b) => b.rem - a.rem || (a.id < b.id ? -1 : 1));
  const spare = costPoisha - shares.reduce((sum, s) => sum + s.gross, 0);
  return new Map(shares.map((s, i) => [s.id, s.gross + (i < spare ? 1 : 0)]));
}
export type BoardingCategory = "PAYING" | "LILLAH" | "HALF" | "NON_RESIDENTIAL";
export type BoardingReportCategoryFilter =
  | "ALL"
  | "BOARDING_ONLY"
  | "PAYING"
  | "LILLAH"
  | "HALF"
  | "NON_RESIDENTIAL";

/**
 * Canonical tolerant classifier for student boarding categories.
 * Recognizes all form, admission, seed, legacy, and Bengali/English variants
 * without mutating stored student profile values.
 */
export function classifyBoardingCategory(
  raw: string | null | undefined,
): BoardingCategory {
  const normalized = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!normalized) return "PAYING";
  if (normalized.includes("লিল্লাহ") || normalized.includes("lillah")) {
    return "LILLAH";
  }
  if (normalized.includes("হাফ") || normalized.includes("half")) {
    return "HALF";
  }
  if (
    normalized.includes("অনাবাসিক") ||
    normalized.includes("non-residential") ||
    normalized.includes("non_residential") ||
    normalized.includes("non residential") ||
    normalized.includes("ডে-কেয়ার") ||
    normalized.includes("ডে-কেয়ার") ||
    normalized.includes("day care") ||
    normalized.includes("day-care")
  ) {
    return "NON_RESIDENTIAL";
  }
  return "PAYING";
}

/**
 * Pure filter predicate for the monthly boarding meal report category selector.
 */
export function matchesBoardingReportFilter(
  student: {
    boarding_type?: string | null;
    boarding_category?: BoardingCategory | null;
    is_boarding?: boolean | null;
  },
  filter: BoardingReportCategoryFilter | string,
): boolean {
  if (!filter || filter === "ALL") return true;
  const category: BoardingCategory =
    student.boarding_category ||
    (student.is_boarding === false && !String(student.boarding_type ?? "").trim()
      ? "NON_RESIDENTIAL"
      : classifyBoardingCategory(student.boarding_type));

  if (filter === "LILLAH") return category === "LILLAH";
  if (filter === "HALF") return category === "HALF";
  if (filter === "PAYING") {
    return category === "PAYING" && student.is_boarding !== false;
  }
  if (filter === "NON_RESIDENTIAL") {
    return category === "NON_RESIDENTIAL" || student.is_boarding === false;
  }
  if (filter === "BOARDING_ONLY") {
    return student.is_boarding !== undefined && student.is_boarding !== null
      ? Boolean(student.is_boarding)
      : category !== "NON_RESIDENTIAL";
  }
  return true;
}

export function boardingCharge(grossPoisha: number, boardingType: string) {
  const category = classifyBoardingCategory(boardingType);
  const discount =
    category === "LILLAH"
      ? grossPoisha
      : category === "HALF"
        ? Math.round(grossPoisha / 2)
        : 0;
  return {
    gross_amount: grossPoisha / 100,
    discount_amount: discount / 100,
    bill_amount: (grossPoisha - discount) / 100,
  };
}
