import Link from "next/link";

export default function PublicSiteNotFound() {
  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 shadow-sm p-8 text-center space-y-4">
        <div className="text-5xl font-black text-slate-300">৪০৪</div>
        <h1 className="text-xl font-extrabold text-slate-900">পেজটি পাওয়া যায়নি</h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          আপনি যে ঠিকানাটি খুঁজছেন তা বর্তমানে উপলব্ধ নয়। অনুগ্রহ করে ঠিকানাটি পুনরায় যাচাই করুন।
        </p>
        <div className="pt-2">
          <Link
            href="/"
            className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition"
          >
            হোম পেজে ফিরুন
          </Link>
        </div>
      </div>
    </main>
  );
}
