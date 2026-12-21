import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const root = process.cwd();
const fixture = (n: string) =>
  JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/mobile-contract", n), "utf8"));
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

const USER_ID = "user-1";
const updateUserById = vi.fn();
const getUserById = vi.fn();
const signIn = vi.fn();
let authResult: any;

vi.mock("@/lib/failed-login-audit", () => ({ recordFailedLogin: vi.fn(async () => {}) }));
vi.mock("@/lib/mobile-api", async (orig) => {
  const actual = await orig<typeof import("@/lib/mobile-api")>();
  return {
    ...actual,
    authenticateMobileRequest: vi.fn(async () => authResult),
    createStatelessSupabaseClient: () => ({ auth: { signInWithPassword: signIn } }),
  };
});

function makeAuth(role = "admin") {
  return {
    ok: true,
    adminClient: { auth: { admin: { updateUserById, getUserById } } },
    ctx: {
      userId: USER_ID,
      email: "u@test.edu",
      madrasaId: "m-1",
      role,
      roles: [role],
      permissions: [],
      isPortalUser: role !== "admin",
      user: { email: "u@test.edu", user_metadata: { full_name: "Demo" } },
      userRow: null,
      permCtx: null,
    },
  };
}

function call(body: unknown) {
  return import("@/app/api/mobile/auth/change-password/route").then((m) =>
    m.POST(
      new NextRequest("http://localhost/api/mobile/auth/change-password", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      })
    )
  );
}

describe("FOLLOWUP158 Part A — change-password", () => {
  beforeEach(() => {
    vi.resetModules();
    updateUserById.mockReset().mockResolvedValue({ error: null });
    getUserById.mockReset().mockResolvedValue({
      data: { user: { user_metadata: { full_name: "Demo", is_default_password: true, locale: "bn" } } },
    });
    signIn.mockReset().mockResolvedValue({ data: { user: { id: USER_ID, user_metadata: {} } }, error: null });
    authResult = makeAuth();
  });

  it("rejects unauthenticated requests", async () => {
    const { NextResponse } = await import("next/server");
    authResult = { ok: false, response: NextResponse.json({ success: false }, { status: 401 }) };
    const res = await call({ current_password: "oldpass12", new_password: "newpass123" });
    expect(res.status).toBe(401);
    expect(signIn).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("rejects wrong current password with 401", async () => {
    signIn.mockResolvedValue({ data: { user: null }, error: { message: "Invalid" } });
    const res = await call({ current_password: "wrong", new_password: "newpass123" });
    expect(res.status).toBe(401);
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("rejects weak and identical new passwords", async () => {
    expect((await call({ current_password: "oldpass12", new_password: "short" })).status).toBe(400);
    expect((await call({ current_password: "samepass12", new_password: "samepass12" })).status).toBe(400);
    expect((await call({ new_password: "newpass123" })).status).toBe(400);
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("success clears is_default_password and preserves other metadata", async () => {
    const res = await call({ current_password: "oldpass12", new_password: "newpass123" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toEqual({ changed: true });
    expect(updateUserById).toHaveBeenCalledWith(USER_ID, {
      password: "newpass123",
      user_metadata: { full_name: "Demo", is_default_password: false, locale: "bn" },
    });
  });

  it.each(["teacher", "guardian"])("allows %s portal role", async (role) => {
    authResult = makeAuth(role);
    const res = await call({ current_password: "oldpass12", new_password: "newpass123" });
    expect(res.status).toBe(200);
  });

  it("locks out after repeated wrong current passwords", async () => {
    signIn.mockResolvedValue({ data: { user: null }, error: { message: "Invalid" } });
    for (let i = 0; i < 5; i++) await call({ current_password: "wrong", new_password: "newpass123" });
    const res = await call({ current_password: "wrong", new_password: "newpass123" });
    expect(res.status).toBe(429);
  });

  it("never logs passwords", () => {
    expect(src("app/api/mobile/auth/change-password/route.ts")).not.toMatch(/console\./);
  });
});

describe("FOLLOWUP158 Part B — mobile contract fixtures", () => {
  it("attendance bulk shape", () => {
    const f = fixture("attendance-bulk.json");
    expect(Object.keys(f).sort()).toEqual(["date", "records", "savedCount"]);
    expect(f.savedCount).toBe(f.records.length);
    expect(src("app/api/mobile/attendance/bulk/route.ts")).toMatch(
      /\{\s*savedCount:\s*data\?\.length \|\| 0,\s*date,\s*records:\s*data \|\| \[\]\s*\}/
    );
  });

  it("teacher snapshot keys are produced by snapshot code", () => {
    const f = fixture("teacher-snapshot.json");
    const keys = [
      "students", "classes", "routines", "notices", "exams", "attendance", "kitab_logs",
      "holidays", "assignments", "assigned_subjects", "in_charge_classes", "exam_results", "exam_subjects",
    ];
    expect(Object.keys(f).sort()).toEqual([...keys].sort());
    const s = src("lib/portal/snapshot.ts");
    const teacherBlock = s.slice(s.indexOf('if (portal === "teacher")'), s.indexOf("linkedStudents(i, requested)"));
    for (const k of keys) expect(teacherBlock, k).toMatch(new RegExp(`\\b${k}\\b`));
  });

  it("guardian fee keys", () => {
    const f = fixture("guardian-fees.json");
    expect(Object.keys(f).sort()).toEqual(["fee_invoices", "total_due", "total_paid"]);
    expect(Array.isArray(f.fee_invoices)).toBe(true);
    expect(f.total_due).toBe(f.fee_invoices[0].due_amount);
    expect(src("lib/portal/snapshot.ts")).toMatch(/fee_invoices:\s*ledger\.fees/);
    expect(src("lib/portal/ledger.ts")).toMatch(/total_paid:[\s\S]*total_due:/);
  });

  it("notifications mark-read shape", () => {
    expect(fixture("notifications-mark-read.json")).toEqual({ updated: true });
    expect(src("app/api/mobile/notifications/route.ts")).toMatch(/mobileSuccess\(\{ updated: true \}/);
  });
});
