import { NextRequest, NextResponse } from "next/server";
import { saveMahfilBulkReceiptBooks } from "@/app/actions/fundraising";
import { financeActionErrorStatus } from "@/lib/finance/access";

export async function POST(req: NextRequest) {
  try {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "অবৈধ JSON রিকোয়েস্ট।" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "রিকোয়েস্ট বডি সঠিক নয়।" }, { status: 400 });
    }
    const { mahfilId, ...params } = body;
    if (!mahfilId) {
      return NextResponse.json({ error: "মাহফিল আইডি আবশ্যক" }, { status: 400 });
    }
    const result = await saveMahfilBulkReceiptBooks(mahfilId, params);
    if (result && "error" in result && result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: financeActionErrorStatus(result.error) },
      );
    }
    return NextResponse.json({ success: true, ...result });
  } catch (err: any) {
    console.error("API error saving bulk mahfil receipt books:", err);
    return NextResponse.json({ error: err?.message || "বাল্ক রসিদ বই তৈরিতে সমস্যা হয়েছে" }, { status: 500 });
  }
}
