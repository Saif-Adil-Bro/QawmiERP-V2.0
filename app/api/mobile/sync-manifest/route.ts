import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

export const SYNC_MANIFEST_CORE_TABLES = [
  "students",
  "teachers",
  "classes",
  "subjects",
  "attendance",
  "student_fees",
  "expenses",
  "hifz_logs",
  "kitab_logs",
  "notices",
  "exams",
  "exam_results",
  "routines",
] as const;

export interface TableSyncRevisionEntry {
  revision: number;
  last_changed_at: string;
}

function isMissingTableOrColumnError(err: any): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    code === "42703" ||
    code === "PGRST204" ||
    /does not exist|Could not find the table/i.test(msg)
  );
}

/**
 * GET /api/mobile/sync-manifest
 * Returns per-table monotonic revision & last_changed_at for the authenticated
 * caller's madrasa only (portal roles denied, cross-tenant impossible).
 * Fail-soft before FOLLOWUP171B SQL migration runs.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  const madrasaId = auth.ctx.madrasaId;
  const serverTime = new Date().toISOString();

  try {
    const [revRes, madrasaRes] = await Promise.all([
      auth.adminClient
        .from("table_sync_revisions")
        .select("table_name, revision, last_changed_at")
        .eq("madrasa_id", madrasaId),
      auth.adminClient
        .from("madrasas")
        .select("id, meta_revision, created_at")
        .eq("id", madrasaId)
        .maybeSingle(),
    ]);

    let migrationPending = false;
    const manifest: Record<string, TableSyncRevisionEntry> = {};

    if (revRes.error) {
      if (isMissingTableOrColumnError(revRes.error)) {
        migrationPending = true;
      } else {
        return mobileError(
          revRes.error.message || "সিঙ্ক ম্যানিফেস্ট লোড করা যায়নি।",
          500,
          "SYNC_MANIFEST_ERROR",
        );
      }
    } else if (Array.isArray(revRes.data)) {
      for (const row of revRes.data) {
        const tableName = String(row?.table_name || "").trim();
        if (!tableName) continue;
        const revNum = Number(row?.revision);
        manifest[tableName] = {
          revision: Number.isFinite(revNum) ? revNum : 1,
          last_changed_at:
            typeof row?.last_changed_at === "string" && row.last_changed_at
              ? row.last_changed_at
              : serverTime,
        };
      }

      // Ensure every tracked core table appears for newly created madrasas
      // before their first row insert (revision 0 -> bumps to 1 on first write).
      const fallbackTs =
        typeof (madrasaRes.data as any)?.created_at === "string" &&
        (madrasaRes.data as any).created_at
          ? (madrasaRes.data as any).created_at
          : serverTime;
      for (const tableName of SYNC_MANIFEST_CORE_TABLES) {
        if (!manifest[tableName]) {
          manifest[tableName] = {
            revision: 0,
            last_changed_at: fallbackTs,
          };
        }
      }
    }

    // Always include FOLLOWUP84 madrasas.meta_revision as `madrasas_meta`
    const rawMetaRev =
      !madrasaRes.error && madrasaRes.data
        ? Number((madrasaRes.data as any).meta_revision)
        : NaN;
    const existingMeta = manifest.madrasas_meta;
    if (Number.isFinite(rawMetaRev) || existingMeta) {
      const mergedRev = Math.max(
        Number.isFinite(rawMetaRev) ? rawMetaRev : 0,
        existingMeta?.revision ?? 0,
      );
      manifest.madrasas_meta = {
        revision: mergedRev,
        last_changed_at:
          existingMeta?.last_changed_at ||
          (typeof (madrasaRes.data as any)?.created_at === "string" &&
          (madrasaRes.data as any).created_at
            ? (madrasaRes.data as any).created_at
            : serverTime),
      };
    }

    const res = mobileSuccess(
      manifest,
      "Success",
      {
        server_time: serverTime,
        ...(migrationPending ? { migration_pending: true } : {}),
      },
      200,
      req,
    );
    res.headers.set("X-Server-Time", serverTime);
    return res;
  } catch (err: any) {
    return mobileError(
      err?.message || "সিঙ্ক ম্যানিফেস্ট লোড করা যায়নি।",
      500,
      "INTERNAL_ERROR",
    );
  }
}
