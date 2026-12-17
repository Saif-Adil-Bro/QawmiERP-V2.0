import { NextRequest, NextResponse } from "next/server";
import { authenticateMobileRequest, createMobileTableItemHandlers } from "@/lib/mobile-api";
import { loadServerPermissions } from "@/lib/permissions-server";
import { canViewUnmaskedField, maskStudentSensitiveFields } from "@/lib/data-access-guards";
import {
  cleanupMobileStudentAfterDelete,
  guardMobileStudentWrite,
  syncMobileStudentAfterUpdate,
} from "@/lib/mobile-student-guard";

export const dynamic = "force-dynamic";

const { GET: baseGET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "students",
  module: "studentsRead",
  writeModule: "students",
  detailSelect: "*, classes(id, name), student_enrollments(*, academic_sessions(id, name))",
  beforeWrite: guardMobileStudentWrite,
  afterUpdate: async (row, ctx) => {
    return await syncMobileStudentAfterUpdate(row, ctx.madrasaId);
  },
  afterDelete: async (deleted, ctx) => {
    return await cleanupMobileStudentAfterDelete(deleted.id, ctx.madrasaId);
  },
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const res = await baseGET(req, context);
  if (!res.ok) return res;

  try {
    let allowUnmasked = false;
    const auth = await authenticateMobileRequest(req, {
      module: "studentsRead",
      requireWrite: false,
    });
    if (auth.ok && auth.ctx.madrasaId) {
      const permCtx = await loadServerPermissions(auth.ctx.userId, auth.ctx.madrasaId);
      allowUnmasked = canViewUnmaskedField(permCtx?.summary, "students", "phone");
    }

    if (allowUnmasked) return res;

    const body = await res.json();
    if (body?.data && typeof body.data === "object") {
      body.data = maskStudentSensitiveFields(body.data, false);
    }

    return NextResponse.json(body, { status: res.status, headers: res.headers });
  } catch {
    return res;
  }
}

export { PATCH, PUT, DELETE };
