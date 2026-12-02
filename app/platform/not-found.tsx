import Link from "next/link";

export default function PlatformNotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 text-center">
      <p className="text-sm font-semibold uppercase tracking-widest text-slate-400">
        404
      </p>
      <h1 className="mt-2 text-2xl font-bold text-slate-900">
        পেজটি পাওয়া যায়নি
      </h1>
      <p className="mt-2 max-w-md text-sm text-slate-600">
        আপনি যে ঠিকানাটি খুঁজছেন তা পাওয়া যায়নি বা সরানো হয়েছে।
      </p>
      <Link
        href="/"
        className="mt-6 inline-flex items-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
      >
        হোম পেজে ফিরুন
      </Link>
    </div>
  );
}
