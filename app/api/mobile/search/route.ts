import { canReadSchoolFinance } from "@/lib/finance/access";
import { NextRequest } from "next/server";
import { authenticateMobileRequest, mobileError, mobileSuccess } from "@/lib/mobile-api";
import { canMobileReadModule, postgrestIlikePattern } from "@/lib/mobile-hr-guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateMobileRequest(req, {
    requireWrite: false,
  });
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || searchParams.get("search") || "").trim();
    if (!q) {
      return mobileSuccess({ students: [], teachers: [], classes: [], books: [], donors: [] });
    }

    const madrasaId = auth.ctx.madrasaId;
    const pat = postgrestIlikePattern(q);

    const canStudents = canMobileReadModule(auth.ctx, "studentsRead");
    const canTeachers = canMobileReadModule(auth.ctx, "teachersRead");
    const canClasses = canMobileReadModule(auth.ctx, "classes");
    const canBooks = canMobileReadModule(auth.ctx, "library");
    const canDonors =
      !auth.ctx.isPortalUser &&
      canReadSchoolFinance([auth.ctx.role, ...auth.ctx.roles], auth.ctx.permissions);

    const [studentsRes, teachersRes, classesRes, booksRes, donorsRes] = await Promise.all([
      canStudents
        ? auth.adminClient
            .from("students")
            .select("id, first_name, last_name, roll_number, photo_url, classes(id, name)")
            .eq("madrasa_id", madrasaId)
            .or(
              `first_name.ilike.${pat},last_name.ilike.${pat},roll_number.ilike.${pat},parent_phone.ilike.${pat}`
            )
            .limit(10)
        : Promise.resolve({ data: [] }),
      canTeachers
        ? auth.adminClient
            .from("teachers")
            .select("id, first_name, last_name, phone, designation")
            .eq("madrasa_id", madrasaId)
            .or(`first_name.ilike.${pat},last_name.ilike.${pat},phone.ilike.${pat}`)
            .limit(10)
        : Promise.resolve({ data: [] }),
      canClasses
        ? auth.adminClient
            .from("classes")
            .select("id, name, description")
            .eq("madrasa_id", madrasaId)
            .ilike("name", `%${q}%`)
            .limit(10)
        : Promise.resolve({ data: [] }),
      canBooks
        ? auth.adminClient
            .from("books")
            .select("id, title, author, barcode, category")
            .eq("madrasa_id", madrasaId)
            .or(`title.ilike.${pat},author.ilike.${pat}`)
            .limit(10)
        : Promise.resolve({ data: [] }),
      canDonors
        ? auth.adminClient
            .from("donors")
            .select("id, name")
            .eq("madrasa_id", madrasaId)
            .ilike("name", `%${q}%`)
            .limit(10)
        : Promise.resolve({ data: [] }),
    ]);

    if ("error" in donorsRes && donorsRes.error) {
      return mobileError("দাতা তালিকা পড়া যায়নি।", 503, "DONORS_UNAVAILABLE");
    }
    return mobileSuccess(
      {
        students: (studentsRes.data || []).map((s: any) => ({
          ...s,
          full_name: [s.first_name, s.last_name].filter(Boolean).join(" ").trim(),
        })),
        teachers: (teachersRes.data || []).map((t: any) => ({
          ...t,
          full_name: [t.first_name, t.last_name].filter(Boolean).join(" ").trim(),
        })),
        classes: classesRes.data || [],
        books: booksRes.data || [],
        donors: donorsRes.data || [],
      },
      "Success",
      undefined,
      200,
      req
    );
  } catch (err: any) {
    return mobileError(err?.message || "Server error", 500, "INTERNAL_ERROR");
  }
}
