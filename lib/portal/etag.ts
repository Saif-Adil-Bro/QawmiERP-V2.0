import { createHash } from "node:crypto";

export interface PortalSnapshotEtagInput {
  tenantId: string;
  userId?: string | null;
  portal: "student" | "teacher";
  roles?: Array<string | null | undefined>;
  studentId?: string | null;
  classId?: string | null;
  /** Optional tenant/store revision mixed into the scope key when available. */
  revision?: string | number | null;
  payload: unknown;
}

function stableJsonStringify(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableJsonStringify(obj[k])}`)
    .join(",")}}`;
}

/**
 * Computes a scoped weak ETag for a portal snapshot response.
 * Mixes tenant, user, portal type, normalized role set, query params (student_id, class_id),
 * optional revision, AND canonical payload content so a scope, permission, or data change
 * can NEVER collide and produce a false 304 Not Modified.
 */
export function computePortalSnapshotEtag(input: PortalSnapshotEtagInput): string {
  const normalizedRoles = Array.from(
    new Set(
      (input.roles || [])
        .map((r) => String(r || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ).sort();

  const scopeKey = [
    `t=${String(input.tenantId || "").trim()}`,
    `u=${String(input.userId || "").trim()}`,
    `p=${input.portal}`,
    `r=${normalizedRoles.join(",")}`,
    `s=${String(input.studentId || "").trim()}`,
    `c=${String(input.classId || "").trim()}`,
    `v=${input.revision ?? ""}`,
  ].join("|");

  const hash = createHash("sha256")
    .update(scopeKey)
    .update("\n")
    .update(stableJsonStringify(input.payload))
    .digest("hex")
    .slice(0, 32);

  return `W/"ps-${hash}"`;
}

function stripWeakPrefix(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") || trimmed.startsWith("w/")
    ? trimmed.slice(2).trim()
    : trimmed;
}

/**
 * RFC 9110 weak ETag comparison for `If-None-Match`.
 * Deliberately refuses wildcard `*` on private portal endpoints so callers must
 * present a previously issued scoped ETag.
 */
export function matchesIfNoneMatch(
  ifNoneMatchHeader: string | null | undefined,
  currentEtag: string,
): boolean {
  if (!ifNoneMatchHeader || !currentEtag) return false;
  const target = stripWeakPrefix(currentEtag);
  if (!target || target === "*") return false;

  const candidates = ifNoneMatchHeader.split(",");
  for (const raw of candidates) {
    const candidate = stripWeakPrefix(raw);
    if (!candidate || candidate === "*") continue;
    if (candidate === target) return true;
  }
  return false;
}
