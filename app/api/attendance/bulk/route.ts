import { matchesSyncOwner, verifyRoster } from "@/lib/portal/teacher-entry";
import { NextResponse } from "next/server";
import { saveAttendance } from "@/app/actions/attendance";
import { webIdentity } from "@/lib/portal/identity";
import { writeGuard } from "@/lib/action-authorization";

export async function POST(req: Request) {
  if (!(await matchesSyncOwner(req)))
    return NextResponse.json(
      { error: "সিঙ্ক মুলতবি: অ্যাকাউন্ট বদলেছে।" },
      { status: 409 },
    );
  const guard = await writeGuard("attendance");
  if (!guard.allowed) {
    const status =
      guard.errorCode === "UNAUTHENTICATED"
        ? 401
        : guard.errorCode === "STEP_UP_REQUIRED"
          ? 428
          : 403;
    return NextResponse.json({ error: guard.error }, { status });
  }
  const i = await webIdentity();
  if (!i || !guard.madrasaId || i.tenant !== guard.madrasaId) {
    return new Response(null, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  const records = body?.records;
  if (
    !Array.isArray(records) ||
    !records.length ||
    records.length > 500 ||
    records.some((r) => !r || r.date !== records[0].date)
  )
    return NextResponse.json(
      { error: "এক দিনের হাজিরা নির্বাচন করুন।" },
      { status: 400 },
    );
  if (!(await verifyRoster(guard.madrasaId, records)))
    return NextResponse.json(
      { error: "শিক্ষার্থী বরাদ্দকৃত জামাতের নয়।" },
      { status: 403 },
    );
  const result = await saveAttendance(records[0].date, records);
  return NextResponse.json(
    { ...result, count: result.error ? 0 : records.length },
    { status: result.error ? 400 : 200 },
  );
}
