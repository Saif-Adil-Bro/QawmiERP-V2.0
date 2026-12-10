import { describe, expect, it } from "vitest";
import {
  deriveSetupProgress,
  EMPTY_SETUP_SIGNALS,
  SETUP_STEPS,
  type SetupSignals,
} from "@/lib/setup-guide";

const ALL_DONE: SetupSignals = {
  profileComplete: true,
  sessionsCount: 1,
  classesCount: 3,
  teachersCount: 2,
  studentsCount: 25,
  feeCustomized: true,
  feeGenerated: false,
  feeStructured: false,
  websiteLive: true,
  usersCount: 1, // optional step NOT done on purpose
};

function stepState(progress: ReturnType<typeof deriveSetupProgress>, id: string) {
  const found = progress.steps.find((s) => s.def.id === id);
  if (!found) throw new Error(`step ${id} missing`);
  return found;
}

describe("FOLLOWUP130 setup guide — pure derivation", () => {
  it("empty tenant: nothing done, 0%, first step is current", () => {
    const p = deriveSetupProgress({ ...EMPTY_SETUP_SIGNALS });
    expect(p.doneCount).toBe(0);
    expect(p.totalCount).toBe(7);
    expect(p.percent).toBe(0);
    expect(p.isComplete).toBe(false);
    expect(p.nextStep?.id).toBe("profile");
    expect(stepState(p, "profile").isCurrent).toBe(true);
    expect(p.steps.every((s) => !s.done)).toBe(true);
  });

  it("each counted signal completes exactly its own step", () => {
    const cases: Array<[Partial<SetupSignals>, string]> = [
      [{ profileComplete: true }, "profile"],
      [{ sessionsCount: 1 }, "session"],
      [{ classesCount: 1 }, "classes"],
      [{ teachersCount: 1 }, "teachers"],
      [{ studentsCount: 1 }, "students"],
      [{ websiteLive: true }, "website"],
    ];
    for (const [patch, id] of cases) {
      const p = deriveSetupProgress({ ...EMPTY_SETUP_SIGNALS, ...patch });
      expect(stepState(p, id).done).toBe(true);
      expect(p.doneCount).toBe(1);
    }
  });

  it("current step advances to the first incomplete counted step", () => {
    const p = deriveSetupProgress({
      ...EMPTY_SETUP_SIGNALS,
      profileComplete: true,
      sessionsCount: 2,
    });
    expect(p.nextStep?.id).toBe("classes");
    expect(stepState(p, "classes").isCurrent).toBe(true);
    expect(stepState(p, "profile").isCurrent).toBe(false);
  });

  it("fees: default fallback is a soft not-done state", () => {
    const p = deriveSetupProgress({ ...EMPTY_SETUP_SIGNALS });
    const fees = stepState(p, "fees");
    expect(fees.done).toBe(false);
    expect(fees.feeSoft).toBe(true);
  });

  it("fees: customized fee types complete the step", () => {
    const p = deriveSetupProgress({
      ...EMPTY_SETUP_SIGNALS,
      feeCustomized: true,
    });
    expect(stepState(p, "fees").done).toBe(true);
    expect(stepState(p, "fees").feeSoft).toBe(false);
  });

  it("fees: a generated fee completes the step even without customization", () => {
    const p = deriveSetupProgress({
      ...EMPTY_SETUP_SIGNALS,
      feeGenerated: true,
    });
    expect(stepState(p, "fees").done).toBe(true);
  });

  it("fees (FOLLOWUP134): fee structures alone complete the step and clear feeSoft", () => {
    const p = deriveSetupProgress({
      ...EMPTY_SETUP_SIGNALS,
      feeStructured: true,
    });
    const fees = stepState(p, "fees");
    expect(fees.done).toBe(true);
    expect(fees.feeSoft).toBe(false);
    expect(p.doneCount).toBe(1);

    // Full 7/7 completion when structures are the only fees signal
    const allWithStructures = deriveSetupProgress({
      ...ALL_DONE,
      feeCustomized: false,
      feeGenerated: false,
      feeStructured: true,
    });
    expect(allWithStructures.doneCount).toBe(7);
    expect(allWithStructures.totalCount).toBe(7);
    expect(allWithStructures.isComplete).toBe(true);
  });

  it("optional users step is never counted in progress", () => {
    const withUsers = deriveSetupProgress({
      ...EMPTY_SETUP_SIGNALS,
      usersCount: 5,
    });
    expect(stepState(withUsers, "users").done).toBe(true);
    expect(withUsers.doneCount).toBe(0);
    expect(withUsers.totalCount).toBe(7);

    const withoutUsers = deriveSetupProgress({ ...EMPTY_SETUP_SIGNALS });
    expect(stepState(withoutUsers, "users").done).toBe(false);
    expect(withoutUsers.totalCount).toBe(7);
  });

  it("100%: all counted steps done completes even with the optional step open", () => {
    const p = deriveSetupProgress({ ...ALL_DONE });
    expect(p.doneCount).toBe(7);
    expect(p.totalCount).toBe(7);
    expect(p.percent).toBe(100);
    expect(p.isComplete).toBe(true);
    expect(p.nextStep).toBeNull();
    expect(stepState(p, "users").done).toBe(false);
    expect(p.steps.every((s) => !s.isCurrent)).toBe(true);
  });

  it("hidden steps are dropped and excluded from progress", () => {
    const p = deriveSetupProgress({ ...EMPTY_SETUP_SIGNALS }, ["website", "fees"]);
    expect(p.steps.some((s) => s.def.id === "website")).toBe(false);
    expect(p.steps.some((s) => s.def.id === "fees")).toBe(false);
    expect(p.totalCount).toBe(5);
  });

  it("hiding every counted step reads as complete (nothing to show)", () => {
    const countedIds = SETUP_STEPS.filter((s) => !s.optional).map((s) => s.id);
    const p = deriveSetupProgress({ ...EMPTY_SETUP_SIGNALS }, countedIds);
    expect(p.totalCount).toBe(0);
    expect(p.isComplete).toBe(true);
    expect(p.percent).toBe(100);
  });

  it("percent rounds from counted steps only", () => {
    const p = deriveSetupProgress({
      ...EMPTY_SETUP_SIGNALS,
      profileComplete: true,
      sessionsCount: 1,
      classesCount: 1,
    });
    expect(p.doneCount).toBe(3);
    expect(p.percent).toBe(43); // 3/7
  });
});
