import { NextResponse } from "next/server";
import {
  consumeTelegramLinkCodeAndBind,
  sendTelegramMessage,
  unlinkTelegramByChatId,
  verifyTelegramWebhookSecret,
} from "@/lib/notifications/telegram";

export const dynamic = "force-dynamic";

const MSG_LINK_SUCCESS =
  "আসসালামু আলাইকুম! আপনার টেলিগ্রাম অ্যাকাউন্ট সফলভাবে কওমি ইআরপি নোটিফিকেশনের সাথে যুক্ত হয়েছে। নোটিফিকেশন বন্ধ করতে /stop লিখুন।";

const MSG_LINK_REJECTED =
  "দুঃখিত, এই সংযোগ কোডটি সঠিক নয় বা এর মেয়াদ শেষ হয়ে গেছে। অনুগ্রহ করে পোর্টাল থেকে নতুন কোড তৈরি করুন।";

const MSG_START_HELP =
  "আসসালামু আলাইকুম! কওমি ইআরপি নোটিফিকেশন চালু করতে আপনার পোর্টাল থেকে তৈরি করা লিংকে ক্লিক করুন অথবা /start <কোড> পাঠান।";

const MSG_UNLINKED =
  "আপনার টেলিগ্রাম নোটিফিকেশন সংযোগ বিচ্ছিন্ন করা হয়েছে। পুনরায় যুক্ত করতে পোর্টাল থেকে নতুন লিংক তৈরি করুন।";

export async function POST(req: Request) {
  if (!verifyTelegramWebhookSecret(req)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  let update: any;
  try {
    update = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const message = update?.message;
  const chatId = message?.chat?.id;
  const text = typeof message?.text === "string" ? message.text.trim() : "";

  if (chatId === undefined || chatId === null || !text) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const telegramUsername =
    typeof message?.from?.username === "string" ? message.from.username : null;

  // Match /start or /start@BotName with optional start payload
  const startMatch = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?$/i.exec(text);
  if (startMatch) {
    const code = (startMatch[1] || "").trim();
    if (!code) {
      await sendTelegramMessage(chatId, MSG_START_HELP).catch(() => {});
      return NextResponse.json({ ok: true, action: "start_help" });
    }

    const bound = await consumeTelegramLinkCodeAndBind({
      code,
      chatId,
      telegramUsername,
    });

    if (!bound.ok) {
      await sendTelegramMessage(chatId, MSG_LINK_REJECTED).catch(() => {});
      return NextResponse.json({ ok: true, action: "rejected", linked: false });
    }

    await sendTelegramMessage(chatId, MSG_LINK_SUCCESS).catch(() => {});
    return NextResponse.json({ ok: true, action: "linked", linked: true });
  }

  // Match /stop or /stop@BotName
  if (/^\/stop(?:@[A-Za-z0-9_]+)?$/i.test(text)) {
    await unlinkTelegramByChatId(chatId);
    await sendTelegramMessage(chatId, MSG_UNLINKED).catch(() => {});
    return NextResponse.json({ ok: true, action: "unlinked" });
  }

  return NextResponse.json({ ok: true, ignored: true });
}
