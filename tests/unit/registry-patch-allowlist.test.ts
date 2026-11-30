import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const REPO_ROOT = process.cwd();
const MIGRATION_FILES = [
  "supabase_round10_board_registry_migration.sql",
  "supabase_round7_migration.sql",
];

/**
 * Extracts allowed keys + expected jsonb_typeof from `public.round7_patch_registry`
 * in a SQL migration file. Supports both:
 *   (k IN ('a','b') AND jsonb_typeof(patch->k)='array')
 *   (k = 'board_exam' AND jsonb_typeof(patch->k)='object')
 */
function extractAllowedPatchKeysFromSql(sql: string): Map<string, string> {
  const fnMatch = sql.match(
    /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.round7_patch_registry[\s\S]*?\$\$[\s\S]*?\$\$/i
  );
  if (!fnMatch) {
    throw new Error("Could not locate public.round7_patch_registry in SQL file");
  }
  const body = fnMatch[0];
  const allowed = new Map<string, string>();

  // Pattern 1: k IN ('key1','key2',...) AND jsonb_typeof(patch->k)='array'|'object'
  const inPattern =
    /k\s+IN\s*\(([^)]+)\)\s+AND\s+jsonb_typeof\(patch->k\)\s*=\s*'(\w+)'/gi;
  for (const m of body.matchAll(inPattern)) {
    const jsonType = m[2].toLowerCase();
    for (const kMatch of m[1].matchAll(/'([^']+)'/g)) {
      allowed.set(kMatch[1], jsonType);
    }
  }

  // Pattern 2: k = 'key' AND jsonb_typeof(patch->k)='array'|'object'
  const eqPattern =
    /k\s*=\s*'([^']+)'\s+AND\s+jsonb_typeof\(patch->k\)\s*=\s*'(\w+)'/gi;
  for (const m of body.matchAll(eqPattern)) {
    allowed.set(m[1], m[2].toLowerCase());
  }

  return allowed;
}

/**
 * Extracts the protected keys array from `public.round7_guard_registry()`.
 */
function extractGuardProtectedKeysFromSql(sql: string): string[] {
  const fnMatch = sql.match(
    /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.round7_guard_registry[\s\S]*?\$\$[\s\S]*?\$\$/i
  );
  if (!fnMatch) {
    throw new Error("Could not locate public.round7_guard_registry in SQL file");
  }
  const arrMatch = fnMatch[0].match(/FOREACH\s+k\s+IN\s+ARRAY\s+ARRAY\[([^\]]+)\]/i);
  if (!arrMatch) {
    throw new Error("Could not locate FOREACH ARRAY[...] in round7_guard_registry");
  }
  return Array.from(arrMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Uses the TypeScript AST to find every top-level key patched inside a
 * `patchTenantJson(..., (...) => ({ patch: { <key>: ... } }))` call across app/ and lib/.
 */
function findAllPatchedKeysInCodebase(): Array<{ file: string; key: string }> {
  const files = [
    ...collectTsFiles(path.join(REPO_ROOT, "app")),
    ...collectTsFiles(path.join(REPO_ROOT, "lib")),
  ];
  const found: Array<{ file: string; key: string }> = [];

  const extractObjectKeys = (expr: ts.Expression, relFile: string) => {
    if (ts.isParenthesizedExpression(expr)) {
      extractObjectKeys(expr.expression, relFile);
      return;
    }
    if (ts.isConditionalExpression(expr)) {
      extractObjectKeys(expr.whenTrue, relFile);
      extractObjectKeys(expr.whenFalse, relFile);
      return;
    }
    if (ts.isObjectLiteralExpression(expr)) {
      for (const prop of expr.properties) {
        if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
          const nameNode = prop.name;
          if (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode)) {
            found.push({ file: relFile, key: nameNode.text });
          }
        }
      }
    }
  };

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    if (!content.includes("patchTenantJson")) continue;
    const relFile = path.relative(REPO_ROOT, file);
    if (relFile === "lib/tenant-json-patch.ts") continue;

    const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "patchTenantJson" &&
        node.arguments.length >= 2
      ) {
        const callback = node.arguments[1];
        const visitCallback = (cbNode: ts.Node) => {
          if (
            ts.isPropertyAssignment(cbNode) &&
            ts.isIdentifier(cbNode.name) &&
            cbNode.name.text === "patch"
          ) {
            extractObjectKeys(cbNode.initializer, relFile);
          }
          ts.forEachChild(cbNode, visitCallback);
        };
        visitCallback(callback);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  return found;
}

describe("Registry patch SQL allowlist & guard parity", () => {
  for (const migrationFile of MIGRATION_FILES) {
    describe(migrationFile, () => {
      const sql = fs.readFileSync(path.join(REPO_ROOT, migrationFile), "utf8");

      it("uses editor-safe local set_config inside round7_patch_registry (no SET qawmi.registry_write header)", () => {
        const sqlNoComments = sql.replace(/--.*$/gm, "");
        expect(sqlNoComments).not.toMatch(/SET\s+qawmi\.registry_write\s*=\s*'on'/i);
        expect(sqlNoComments).toMatch(
          /PERFORM\s+set_config\(\s*'qawmi\.registry_write'\s*,\s*'on'\s*,\s*true\s*\)\s*;/i
        );
      });

      it("allows legacy keys as arrays and 'board_exam' as an object in round7_patch_registry", () => {
        const allowed = extractAllowedPatchKeysFromSql(sql);
        expect(allowed.get("biometric_devices")).toBe("array");
        expect(allowed.get("biometric_mappings")).toBe("array");
        expect(allowed.get("system_audit_logs_fallback")).toBe("array");
        expect(allowed.get("board_exam")).toBe("object");
      });

      it("protects 'board_exam' alongside legacy keys in round7_guard_registry", () => {
        const protectedKeys = extractGuardProtectedKeysFromSql(sql);
        expect(protectedKeys).toContain("biometric_devices");
        expect(protectedKeys).toContain("biometric_mappings");
        expect(protectedKeys).toContain("biometric_logs");
        expect(protectedKeys).toContain("system_audit_logs_fallback");
        expect(protectedKeys).toContain("board_exam");
      });
    });
  }

  it("permits every top-level key patched via patchTenantJson across app/ and lib/ in both SQL migrations", () => {
    // `biometric_logs` in lib/biometric-ingest.ts is a pre-Round7 fallback path only
    // reached when `biometric_apply_events` (and therefore `round7_patch_registry`) is absent.
    const PRE_ROUND7_FALLBACK_ONLY = new Set(["lib/biometric-ingest.ts:biometric_logs"]);

    const patchedEntries = findAllPatchedKeysInCodebase().filter(
      ({ file, key }) => !PRE_ROUND7_FALLBACK_ONLY.has(`${file}:${key}`)
    );
    const uniquePatchedKeys = Array.from(new Set(patchedEntries.map((e) => e.key))).sort();

    // Sanity check: we found all 4 active RPC registry keys
    expect(uniquePatchedKeys).toContain("board_exam");
    expect(uniquePatchedKeys).toContain("biometric_devices");
    expect(uniquePatchedKeys).toContain("biometric_mappings");
    expect(uniquePatchedKeys).toContain("system_audit_logs_fallback");

    for (const migrationFile of MIGRATION_FILES) {
      const sql = fs.readFileSync(path.join(REPO_ROOT, migrationFile), "utf8");
      const allowed = extractAllowedPatchKeysFromSql(sql);
      for (const { file, key } of patchedEntries) {
        expect(
          allowed.has(key),
          `${file} patches key "${key}" via patchTenantJson, which is missing from ${migrationFile}`
        ).toBe(true);
      }
    }
  });
});
