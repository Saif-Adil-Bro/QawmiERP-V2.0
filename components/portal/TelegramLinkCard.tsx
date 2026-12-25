"use client";

import { useState, useTransition } from "react";
import { Send, CheckCircle2, Link2, Copy, Check, Unlink, ExternalLink, AlertCircle } from "lucide-react";
import {
  generateMyTelegramLinkCodeAction,
  unlinkMyTelegramAction,
  type PortalTelegramStatus,
} from "@/app/actions/telegram-link";

interface TelegramLinkCardProps {
  initialStatus: PortalTelegramStatus;
  studentId?: string | null;
}

export default function TelegramLinkCard({
  initialStatus,
  studentId,
}: TelegramLinkCardProps) {
  const [status, setStatus] = useState<PortalTelegramStatus>(initialStatus);
  const [linkData, setLinkData] = useState<{
    code: string;
    expiresAt: string;
    deepLink: string | null;
    botUsername: string | null;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const handleGenerate = () => {
    setMessage(null);
    startTransition(async () => {
      const res = await generateMyTelegramLinkCodeAction(studentId || null);
      if (!res.success) {
        setMessage({ type: "err", text: res.error });
        return;
      }
      setLinkData({
        code: res.code,
        expiresAt: res.expiresAt,
        deepLink: res.deepLink,
        botUsername: res.botUsername,
      });
      setMessage({
        type: "ok",
        text: "একবার ব্যবহারযোগ্য সংযোগ কোড তৈরি হয়েছে (১৫ মিনিট মেয়াদ)।",
      });
    });
  };

  const handleUnlink = () => {
    setMessage(null);
    startTransition(async () => {
      const res = await unlinkMyTelegramAction();
      if (!res.success) {
        setMessage({ type: "err", text: res.error || "সংযোগ বিচ্ছিন্ন করা যায়নি।" });
        return;
      }
      setStatus((prev) => ({
        ...prev,
        linked: false,
        linkedAt: null,
        telegramUsername: null,
      }));
      setLinkData(null);
      setMessage({ type: "ok", text: "টেলিগ্রাম সংযোগ বিচ্ছিন্ন করা হয়েছে।" });
    });
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center shrink-0">
            <Send className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              টেলিগ্রাম ফ্রি নোটিফিকেশন
            </h3>
            <p className="text-xs text-slate-500">
              হাজিরা, ফি ও নোটিশ বিনামূল্যে টেলিগ্রামে পেতে অ্যাকাউন্ট যুক্ত করুন
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold ${
            status.linked
              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
              : "bg-slate-100 text-slate-600 border border-slate-200"
          }`}
        >
          {status.linked ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5" />
              সংযুক্ত{status.telegramUsername ? ` (@${status.telegramUsername})` : ""}
            </>
          ) : (
            "সংযুক্ত নয়"
          )}
        </span>
      </div>

      {!status.configured && (
        <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            টেলিগ্রাম বট এখনো প্ল্যাটফর্মে চালু করা হয়নি। চালু হলে এখান থেকে সংযোগ করতে পারবেন।
          </span>
        </div>
      )}

      {message && (
        <div
          className={`rounded-xl px-3 py-2 text-xs font-medium border ${
            message.type === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleGenerate}
          disabled={isPending || !status.configured}
          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 px-3.5 py-2 text-xs font-bold text-white transition cursor-pointer"
        >
          <Link2 className="w-3.5 h-3.5" />
          {isPending
            ? "তৈরি হচ্ছে..."
            : status.linked
              ? "নতুন লিংক কোড তৈরি করুন"
              : "টেলিগ্রাম লিংক কোড তৈরি করুন"}
        </button>

        {status.linked && (
          <button
            type="button"
            onClick={handleUnlink}
            disabled={isPending}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 px-3 py-2 text-xs font-bold text-rose-700 transition cursor-pointer"
          >
            <Unlink className="w-3.5 h-3.5" />
            সংযোগ বিচ্ছিন্ন করুন
          </button>
        )}
      </div>

      {linkData && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-sky-900">এককালীন সংযোগ কোড (১৫ মিনিট মেয়াদ):</span>
            <button
              type="button"
              onClick={() => handleCopy(linkData.deepLink || `/start ${linkData.code}`)}
              className="inline-flex items-center gap-1 rounded-lg bg-white border border-sky-200 px-2 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-100 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copied ? "কপি হয়েছে" : "কপি করুন"}
            </button>
          </div>
          <code className="block rounded-lg bg-white border border-sky-100 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 break-all">
            {linkData.deepLink || `/start ${linkData.code}`}
          </code>
          {linkData.deepLink && (
            <a
              href={linkData.deepLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 px-3 py-1.5 text-xs font-bold text-white"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              টেলিগ্রামে খুলুন ও যুক্ত করুন
            </a>
          )}
          <p className="text-[11px] text-slate-600">
            নিরাপত্তার স্বার্থে কোডটি মাত্র একবার ব্যবহারযোগ্য এবং গোপনীয় OTP বার্তা কখনো টেলিগ্রামে পাঠানো হয় না।
          </p>
        </div>
      )}
    </div>
  );
}
