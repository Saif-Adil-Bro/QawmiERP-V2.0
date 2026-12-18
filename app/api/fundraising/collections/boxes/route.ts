import { NextRequest, NextResponse } from "next/server";
import { saveDonationBox, deleteDonationBox, recordDonationBoxCollection } from "@/app/actions/fundraising";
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
    if (body.action === "record_collection") {
      if (!body.log || typeof body.log !== "object" || Array.isArray(body.log)) {
        return NextResponse.json({ error: "সংগ্রহের তথ্য আবশ্যক।" }, { status: 400 });
      }
      const result = await recordDonationBoxCollection(body.log);
      if (result && "error" in result && result.error) {
        return NextResponse.json(
          { error: result.error },
          { status: financeActionErrorStatus(result.error) },
        );
      }
      return NextResponse.json({ success: true, ...result });
    }

    const boxPayload = body.box && typeof body.box === "object" && !Array.isArray(body.box) ? body.box : body;
    const result = await saveDonationBox(boxPayload);
    if (result && "error" in result && result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: financeActionErrorStatus(result.error) },
      );
    }
    return NextResponse.json({ success: true, ...result });
  } catch (err: any) {
    console.error("API error saving donation box:", err);
    return NextResponse.json({ error: err?.message || "দানবাক্স সংরক্ষণে সমস্যা হয়েছে" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "আইডি আবশ্যক" }, { status: 400 });
    }
    const result = await deleteDonationBox(id);
    if (result && "error" in result && result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: financeActionErrorStatus(result.error) },
      );
    }
    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error("API error deleting donation box:", err);
    return NextResponse.json({ error: err?.message || "মুছতে সমস্যা হয়েছে" }, { status: 500 });
  }
}
