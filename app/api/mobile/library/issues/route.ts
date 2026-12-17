import { NextRequest } from "next/server";
import {
  authenticateMobileRequest,
  createMobileTableHandlers,
  mobileError,
  mobileSuccess,
} from "@/lib/mobile-api";
import { issueLibraryBookAtomic } from "@/app/actions/library";
import { logAuditEvent } from "@/lib/audit-log";

export const dynamic = "force-dynamic";

const { GET } = createMobileTableHandlers({
  table: "book_issues",
  module: "library",
  select: "*, books(id, title, author), students(id, first_name, last_name, roll_number)",
  filterColumns: ["book_id", "student_id", "status"],
  defaultSort: "issue_date",
  requiredFields: ["book_id", "student_id"],
});

export async function POST(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    module: "library",
    requireWrite: true,
  });
  if (!auth.ok) return auth.response;

  try {
    let body: Record<string, any>;
    try {
      body = await req.json();
    } catch {
      return mobileError("Invalid JSON body", 400, "INVALID_JSON");
    }

    // Reject client-controlled status or fine_* mutations on creation
    const forbiddenFields = [
      "status",
      "fine_amount",
      "fine_status",
      "fine_paid_at",
      "fine_waived_reason",
      "return_date",
    ];
    for (const field of forbiddenFields) {
      if (Object.prototype.hasOwnProperty.call(body, field)) {
        return mobileError(
          `${field} ক্লায়েন্ট থেকে নির্ধারণ করা যাবে না।`,
          400,
          "FORBIDDEN_FIELD_MUTATION"
        );
      }
    }

    const bookId = String(body?.book_id || "").trim();
    const studentId = String(body?.student_id || "").trim();
    if (!bookId || !studentId) {
      return mobileError("book_id এবং student_id আবশ্যক।", 400, "VALIDATION_ERROR");
    }

    const res = await issueLibraryBookAtomic({
      db: auth.adminClient,
      madrasaId: auth.ctx.madrasaId,
      bookId,
      studentId,
      issueDate: body?.issue_date ? String(body.issue_date).trim() : undefined,
      dueDate: body?.due_date ? String(body.due_date).trim() : undefined,
      actorId: auth.ctx.userId,
      actorEmail: auth.ctx.email,
    });

    if (res.error) {
      return mobileError(res.error, res.status || 400, "LIBRARY_ISSUE_FAILED");
    }

    await logAuditEvent({
      madrasaId: auth.ctx.madrasaId,
      actorId: auth.ctx.userId,
      actorName: auth.ctx.userRow?.full_name || auth.ctx.email,
      actorEmail: auth.ctx.email,
      actorRole: auth.ctx.role,
      module: "library",
      action: "LIBRARY_BOOK_ISSUED",
      entityType: "book_issue",
      entityId: res.issue?.id || bookId,
      summary: `মোবাইল থেকে কিতাব ইস্যু করা হয়েছে (book=${bookId}, student=${studentId})।`,
      newValue: res.issue,
    });

    return mobileSuccess(res.issue, "Book issued successfully", undefined, 201, req);
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}

export { GET };
