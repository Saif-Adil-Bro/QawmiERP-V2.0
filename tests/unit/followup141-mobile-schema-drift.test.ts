import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const REPO_ROOT = process.cwd();

/**
 * Builds the authoritative `table -> Set<column>` map from all repo SQL schema
 * and migration files (`*.sql`).
 */
function loadSqlSchemaColumns(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  const addCol = (rawTable: string, rawCol: string) => {
    const tbl = rawTable.replace(/^public\./i, "").replace(/"/g, "").trim().toLowerCase();
    const col = rawCol.replace(/"/g, "").trim().toLowerCase();
    if (!tbl || !col) return;
    let set = tables.get(tbl);
    if (!set) {
      set = new Set<string>();
      tables.set(tbl, set);
    }
    set.add(col);
  };

  const sqlFiles = fs
    .readdirSync(REPO_ROOT)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of sqlFiles) {
    const sql = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");

    const createRe =
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z0-9_]+)"?\s*\(([\s\S]*?)\)\s*;/gi;
    let m: RegExpExecArray | null;
    while ((m = createRe.exec(sql)) !== null) {
      const tbl = m[1];
      for (const rawLine of m[2].split("\n")) {
        const line = rawLine.replace(/--.*$/, "").trim();
        if (!line) continue;
        if (/^(PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i.test(line)) {
          continue;
        }
        const colMatch = line.match(/^"?([a-zA-Z_][a-zA-Z0-9_]*)"?\s+[A-Za-z]/);
        if (colMatch) addCol(tbl, colMatch[1]);
      }
    }

    const alterRe =
      /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?"?([a-zA-Z0-9_]+)"?([\s\S]*?);/gi;
    while ((m = alterRe.exec(sql)) !== null) {
      const tbl = m[1];
      const addRe =
        /ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-zA-Z_][a-zA-Z0-9_]*)"?/gi;
      let am: RegExpExecArray | null;
      while ((am = addRe.exec(m[2])) !== null) {
        addCol(tbl, am[1]);
      }
    }
  }

  return tables;
}

function walkRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkRouteFiles(full));
    } else if (entry.name === "route.ts") {
      out.push(full);
    }
  }
  return out.sort();
}

/**
 * Parses a PostgREST `select` expression recursively and returns all
 * `{ table, column }` references (excluding `*`).
 */
function extractSelectColumns(
  baseTable: string,
  selectExpr: string,
): Array<{ table: string; column: string }> {
  const refs: Array<{ table: string; column: string }> = [];
  let i = 0;

  function parseList(currentTable: string) {
    let token = "";
    const flushToken = () => {
      const trimmed = token.trim();
      token = "";
      if (!trimmed || trimmed === "*") return;
      // Handle PostgREST alias syntax: `contact_phone:phone` -> real column is `phone`
      const realCol = trimmed.split(":").pop()!.trim();
      if (realCol && realCol !== "*") {
        refs.push({ table: currentTable.toLowerCase(), column: realCol.toLowerCase() });
      }
    };

    while (i < selectExpr.length) {
      const ch = selectExpr[i];
      if (ch === "(") {
        const rel = token.trim().split(":").pop()!.replace(/!.*$/, "").trim();
        token = "";
        i++;
        parseList(rel);
      } else if (ch === ")") {
        flushToken();
        i++;
        return;
      } else if (ch === ",") {
        flushToken();
        i++;
      } else {
        token += ch;
        i++;
      }
    }
    flushToken();
  }

  parseList(baseTable);
  return refs;
}

describe("FOLLOWUP141 — Mobile API schema drift regression guard", () => {
  const schema = loadSqlSchemaColumns();
  const mobileRoot = path.join(REPO_ROOT, "app/api/mobile");
  const routeFiles = walkRouteFiles(mobileRoot);

  it("validates every /api/mobile table handler select, detailSelect, searchColumns, filterColumns, defaultSort, and requiredFields against SQL schema", () => {
    const drifts: string[] = [];

    const checkCol = (relPath: string, label: string, table: string, col: string) => {
      const cols = schema.get(table.toLowerCase());
      if (!cols) {
        drifts.push(`${relPath} (${label}): unknown table "${table}"`);
        return;
      }
      if (!cols.has(col.toLowerCase())) {
        drifts.push(`${relPath} (${label}): ${table}.${col} does not exist in SQL schema`);
      }
    };

    for (const absPath of routeFiles) {
      const relPath = path.relative(REPO_ROOT, absPath);
      const src = fs.readFileSync(absPath, "utf8");

      const tableMatch = src.match(/\btable:\s*"([^"]+)"/);
      if (tableMatch) {
        const table = tableMatch[1];

        const selectMatch = src.match(/\bselect:\s*"([^"]+)"/);
        if (selectMatch) {
          for (const ref of extractSelectColumns(table, selectMatch[1])) {
            checkCol(relPath, "select", ref.table, ref.column);
          }
        }

        const detailMatch = src.match(/\bdetailSelect:\s*"([^"]+)"/);
        if (detailMatch) {
          for (const ref of extractSelectColumns(table, detailMatch[1])) {
            checkCol(relPath, "detailSelect", ref.table, ref.column);
          }
        }

        for (const listKey of ["searchColumns", "filterColumns", "requiredFields"] as const) {
          const listMatch = src.match(new RegExp(`\\b${listKey}:\\s*\\[([^\\]]*)\\]`));
          if (listMatch) {
            const cols = (listMatch[1].match(/"([^"]+)"/g) || []).map((s) => s.slice(1, -1));
            for (const c of cols) {
              checkCol(relPath, listKey, table, c);
            }
          }
        }

        const sortMatch = src.match(/\bdefaultSort:\s*"([^"]+)"/);
        if (sortMatch) {
          checkCol(relPath, "defaultSort", table, sortMatch[1]);
        }
      }

      // Also check direct `.from("table").select("...")` calls in custom mobile routes
      const customQueryRe = /\.from\(\s*"([a-zA-Z0-9_]+)"\s*\)\s*\.select\(\s*"([^"]+)"/g;
      let qm: RegExpExecArray | null;
      while ((qm = customQueryRe.exec(src)) !== null) {
        const tbl = qm[1];
        const sel = qm[2];
        for (const ref of extractSelectColumns(tbl, sel)) {
          checkCol(relPath, `custom .from("${tbl}").select`, ref.table, ref.column);
        }
      }
    }

    expect(drifts).toEqual([]);
  });

  it("ensures /api/mobile/attendance and /api/mobile/attendance/[id] select students(id, first_name, last_name, roll_number, class_id) without full_name or student_id_code", () => {
    const listSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/mobile/attendance/route.ts"),
      "utf8",
    );
    const detailSrc = fs.readFileSync(
      path.join(REPO_ROOT, "app/api/mobile/attendance/[id]/route.ts"),
      "utf8",
    );

    expect(listSrc).toContain("students(id, first_name, last_name, roll_number, class_id)");
    expect(listSrc).not.toContain("full_name");
    expect(listSrc).not.toContain("student_id_code");

    expect(detailSrc).toContain("students(id, first_name, last_name, roll_number, class_id)");
    expect(detailSrc).not.toContain("full_name");
    expect(detailSrc).not.toContain("student_id_code");
  });

  it("executes GET /api/mobile/attendance with a strict schema-checking Supabase mock and returns 200", async () => {
    vi.resetModules();

    const capturedSelects: string[] = [];
    const strictStudentsCols = schema.get("students")!;

    const mockAdminClient = {
      from: (table: string) => {
        if (table === "users") {
          const userChain: any = {
            select() {
              return userChain;
            },
            eq() {
              return userChain;
            },
            maybeSingle() {
              return Promise.resolve({
                data: {
                  id: "admin-user-1",
                  email: "admin@test.edu",
                  madrasa_id: "11111111-1111-4111-8111-111111111111",
                  role: "admin",
                  full_name: "এডমিন",
                },
                error: null,
              });
            },
          };
          return userChain;
        }
        let selected = "*";
        const chain: any = {
          select(sel: string) {
            selected = sel;
            capturedSelects.push(sel);
            return chain;
          },
          eq() {
            return chain;
          },
          order() {
            return chain;
          },
          range() {
            return chain;
          },
          then(resolve: any, reject: any) {
            const refs = extractSelectColumns(table, selected);
            for (const ref of refs) {
              if (ref.table === "students" && !strictStudentsCols.has(ref.column)) {
                return Promise.resolve({
                  data: null,
                  count: null,
                  error: {
                    code: "42703",
                    message: `column students_1.${ref.column} does not exist`,
                  },
                }).then(resolve, reject);
              }
            }
            return Promise.resolve({
              data: [
                {
                  id: "att-1",
                  student_id: "stu-1",
                  date: "2026-12-16",
                  status: "Present",
                  students: {
                    id: "stu-1",
                    first_name: "আহমদ",
                    last_name: "আলী",
                    roll_number: "1",
                    class_id: "cls-1",
                  },
                },
              ],
              count: 1,
              error: null,
            }).then(resolve, reject);
          },
        };
        return chain;
      },
    };

    vi.doMock("@/lib/supabase/stateless", () => ({
      createStatelessSupabaseClient: vi.fn(() => ({
        auth: {
          getUser: vi.fn(async () => ({
            data: {
              user: {
                id: "admin-user-1",
                email: "admin@test.edu",
                user_metadata: {
                  madrasa_id: "11111111-1111-4111-8111-111111111111",
                  role: "admin",
                },
              },
            },
            error: null,
          })),
        },
      })),
    }));

    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: vi.fn(async () => mockAdminClient),
    }));

    vi.doMock("@/lib/permissions-server", () => ({
      assertActiveAccount: vi.fn(async () => ({
        allowed: true,
        context: {
          role: "admin",
          roles: ["admin"],
          profile: { primaryRole: "admin", fullName: "এডমিন" },
          summary: { effectivePermissions: ["attendance.view"] },
        },
      })),
    }));

    vi.doMock("@/lib/current-app-session", () => ({
      authUnavailable: vi.fn(() => false),
      currentAppSession: vi.fn(async () => ({
        user_id: "admin-user-1",
        madrasa_id: "11111111-1111-4111-8111-111111111111",
      })),
      SessionUnavailableError: class SessionUnavailableError extends Error {},
    }));

    vi.doMock("@/lib/platform-admin-server", () => ({
      checkMadrasaPlatformAccess: vi.fn(async () => ({ allowed: true })),
    }));

    vi.doMock("@/lib/subscription-server", () => ({
      getMadrasaSubscriptionBundle: vi.fn(async () => ({
        schemaReady: true,
        subscription: null,
        plan: null,
        settings: { whatsappNumber: "01600989555" },
        effective: { access: "full", phase: "lifetime" },
      })),
    }));

    const { GET } = await import("@/app/api/mobile/attendance/route");
    const req = new NextRequest("https://staging.qawmierp.shop/api/mobile/attendance?date=2026-12-16", {
      headers: { authorization: "Bearer test-admin-token" },
    });
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].students.first_name).toBe("আহমদ");
    expect(capturedSelects[0]).toBe(
      "*, students(id, first_name, last_name, roll_number, class_id)",
    );

    vi.doUnmock("@/lib/supabase/stateless");
    vi.doUnmock("@/lib/supabase/admin");
    vi.doUnmock("@/lib/permissions-server");
    vi.doUnmock("@/lib/current-app-session");
    vi.doUnmock("@/lib/platform-admin-server");
    vi.doUnmock("@/lib/subscription-server");
  });
});
