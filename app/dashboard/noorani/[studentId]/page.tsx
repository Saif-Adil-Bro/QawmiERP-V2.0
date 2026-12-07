import Link from "next/link";
import { ArrowLeft, AlertCircle } from "lucide-react";
import { createClient, createAdminClient, getAuthUser } from "@/lib/supabase/server";
import { getAuthMadrasaId } from "@/app/actions/students";
import { getStudentNooraniProgress } from "@/app/actions/noorani";
import {
  getModuleClassScope,
  isClassInModuleScope,
  NOORANI_OUT_OF_SCOPE_ERROR_BN,
} from "@/lib/module-scope";
import NooraniMakhrajTracker from "@/components/hifz/NooraniMakhrajTracker";

export const dynamic = "force-dynamic";

export default async function StudentNooraniPage({
  params,
}: {
  params: Promise<{ studentId: string }>;
}) {
  const { studentId } = await params;
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return null;

  let student: any = null;
  try {
    const admin = await createAdminClient();
    const { data } = await admin
      .from("students")
      .select("id, first_name, last_name, roll_number, class_id, madrasa_id")
      .eq("id", studentId)
      .maybeSingle();
    student = data;
  } catch {
    const { data } = await supabase
      .from("students")
      .select("id, first_name, last_name, roll_number, class_id, madrasa_id")
      .eq("id", studentId)
      .maybeSingle();
    student = data;
  }

  if (!student) {
    return (
      <div className="p-8 bg-white rounded-2xl border border-slate-200 text-center text-slate-500">
        শিক্ষার্থী পাওয়া যায়নি।
      </div>
    );
  }

  const madrasaId = student.madrasa_id || (await getAuthMadrasaId(supabase, user));
  if (madrasaId) {
    const nooraniScope = await getModuleClassScope(madrasaId, "noorani");
    if (!isClassInModuleScope(student.class_id, nooraniScope)) {
      return (
        <div className="space-y-6">
          <div className="flex items-center space-x-4">
            <Link
              href="/dashboard/noorani"
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <h1 className="text-2xl font-bold text-slate-800">
                নূরানী ও তাজবীদ ট্র্যাকার
              </h1>
            </div>
          </div>

          <div className="p-8 bg-amber-50/70 rounded-2xl border border-amber-200 text-center space-y-3">
            <AlertCircle className="w-10 h-10 mx-auto text-amber-600" />
            <p className="font-bold text-amber-900 text-base">
              {NOORANI_OUT_OF_SCOPE_ERROR_BN}
            </p>
            <p className="text-xs text-amber-700">
              প্রয়োজনে নূরানী ট্র্যাকারের জামাত-স্কোপ সেটিংস থেকে এই জামাতটি যুক্ত করুন।
            </p>
            <Link
              href="/dashboard/noorani"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-white hover:bg-emerald-50 border border-emerald-200 px-4 py-2 rounded-xl transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>নূরানী তালিকায় ফিরে যান</span>
            </Link>
          </div>
        </div>
      );
    }
  }

  const nooraniProgress = await getStudentNooraniProgress(studentId);

  return (
    <div className="space-y-6">
      <div className="flex items-center space-x-4">
        <Link
          href="/dashboard/noorani"
          className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition"
        >
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-slate-800">
            {student.first_name} {student.last_name} — নূরানী ও তাজবীদ ট্র্যাকার
          </h1>
          <p className="text-slate-500 text-sm">
            রোল নম্বর: {student.roll_number || "N/A"}
          </p>
        </div>
      </div>

      <NooraniMakhrajTracker
        studentId={student.id}
        studentName={`${student.first_name} ${student.last_name}`}
        initialProgress={nooraniProgress}
      />
    </div>
  );
}
