import { NextRequest, NextResponse } from "next/server";
import { authenticateMobileRequest, createMobileTableHandlers } from "@/lib/mobile-api";
import { loadServerPermissions } from "@/lib/permissions-server";
import { canViewUnmaskedField, maskStudentSensitiveFields } from "@/lib/data-access-guards";
import {
  guardMobileStudentWrite,
  hydrateMobileStudentAfterCreate,
} from "@/lib/mobile-student-guard";

export const dynamic = "force-dynamic";

const { GET: baseGET, POST } = createMobileTableHandlers({
  table: "students",
  module: "studentsRead",
  writeModule: "students",
  select: "*, classes(id, name)",
  detailSelect: "*, classes(id, name)",
  searchColumns: ["first_name", "last_name", "roll_number", "father_name", "parent_phone"],
  filterColumns: ["class_id", "section_id"],
  defaultSort: "created_at",
  requiredFields: ["first_name", "class_id"],
  beforeWrite: guardMobileStudentWrite,
  afterCreate: async (row, ctx, db) => {
    await hydrateMobileStudentAfterCreate(row, ctx.madrasaId, db);
  },
});

export async function GET(req: NextRequest) {
  const res = await baseGET(req);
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
    if (Array.isArray(body?.data)) {
      body.data = body.data.map((row: any) => maskStudentSensitiveFields(row, false));
    } else if (body?.data && typeof body.data === "object") {
      body.data = maskStudentSensitiveFields(body.data, false);
    }

    return NextResponse.json(body, { status: res.status, headers: res.headers });
  } catch {
    return res;
  }
}

export { POST };
