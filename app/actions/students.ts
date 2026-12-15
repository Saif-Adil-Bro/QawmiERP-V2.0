"use server";
import {webIdentity,webTeacher,teacherStudents,hasRole,linkedStudents} from '@/lib/portal/identity';
import {studentRoles} from '@/lib/portal/rules';
import {rows} from '@/lib/portal/queries';

import { toDhakaDateString } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createClient, createAdminClient, getAuthUser, getWebAppSession } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import {
  getMadrasaMetadata,
  saveMadrasaMetadata,
  ExtendedStudentProfile,
  hydrateStudentWithMetadata,
} from "@/lib/sessions";
import {
  buildStudentIdContext,
  getStudentIdNumber,
  generateNextUniqueStudentId,
  isUuid,
  findRollConflict,
  normalizeRollForComparison,
} from "@/lib/student-utils";
import {
  getMadrasaPrefixById,
  getDisplayMadrasaPrefixById,
  getMadrasaShowStudentIdPrefixById,
} from "@/lib/madrasa-prefix-server";
import {
  buildNonCurrentSessionBadgeContext,
  getStudentNonCurrentSessionBadge,
  resolveAdmissionSession,
  shouldStageAdmissionPlacement,
} from "@/lib/admission-session";
import { schedulePlacement } from "@/lib/portal/promotion";
import {
  appendClassTransferWithCap,
  buildClassTransferRecord,
  getStudentClassTransfers,
  MAX_CLASS_TRANSFERS,
  validateSameSessionTransfer,
  type ClassTransferRecord,
} from "@/lib/class-transfer";
import {
  parseClassSections,
  validateStudentSectionAssignment,
  isMissingStudentSectionColumnError,
} from "@/lib/class-sections";
import { fetchClassWithSectionsFailSoft } from "@/lib/class-sections-server";

const SCOPED_STUDENT_SELECT =
  "id, madrasa_id, first_name, last_name, roll_number, class_id, class_name, created_at, classes(id, name)";
const SCOPED_STUDENT_FALLBACK_SELECT =
  "id, madrasa_id, first_name, last_name, roll_number, class_id, class_name, created_at";

export interface GetStudentsOptions {
  classIds?: string[] | null;
  lite?: boolean;
}

export async function getStudents(options?: GetStudentsOptions) {
  try {
    const hasScopedClassIds = Array.isArray(options?.classIds);
    const scopedClassIds = hasScopedClassIds
      ? Array.from(
          new Set(
            (options?.classIds || [])
              .map((id) => String(id || "").trim())
              .filter(Boolean)
          )
        )
      : null;

    if (hasScopedClassIds && scopedClassIds!.length === 0) {
      return [];
    }

    const i=await webIdentity();
    if (!i) return [];
    if (hasRole(i,studentRoles)) {
      const linked = (await linkedStudents(i)).students;
      if (!scopedClassIds) return linked;
      const allowedClasses = new Set(scopedClassIds);
      return linked.filter((s: any) => {
        const cid =
          s.class_id ||
          (Array.isArray(s.classes) ? s.classes[0]?.id : s.classes?.id) ||
          "";
        return Boolean(cid && allowedClasses.has(String(cid)));
      });
    }
    const t=await webTeacher();
    if (t) {
      return scopedClassIds
        ? teacherStudents(i, t.scope, scopedClassIds)
        : teacherStudents(i, t.scope);
    }
    const {
      getUserDataAccessScope,
      getCurrentUserMaskingContext,
      maskStudentSensitiveFields,
    } = await import("@/lib/data-access-guards");
    const [scope, supabase] = await Promise.all([
      getUserDataAccessScope(),
      createClient(),
    ]);

    const useLiteSelect = Boolean(options?.lite || scopedClassIds !== null);
    const selectClause: string = useLiteSelect ? SCOPED_STUDENT_SELECT : "*, classes(*)";
    const fallbackSelectClause: string = useLiteSelect ? SCOPED_STUDENT_FALLBACK_SELECT : "*";

    let query = supabase
      .from("students")
      .select(selectClause)
      .eq("madrasa_id", scope.madrasaId)
      .order("created_at", { ascending: false });

    if (scopedClassIds) {
      query = query.in("class_id", scopedClassIds);
    }

    if (!scope.isUnrestricted) {
      if (scope.allowedStudentIds.length === 0) {
        return [];
      }
      query = query.in("id", scope.allowedStudentIds);
    }

    const maskingPromise = getCurrentUserMaskingContext("students", "phone");
    const scopedMetaPromise = scope.madrasaId
      ? getMadrasaMetadata(scope.madrasaId).catch(() => null)
      : Promise.resolve(null);

    const primaryRes = await query;
    let data: any[] | null = primaryRes.data as any[] | null;
    const error = primaryRes.error;

    if (error || !data) {
      console.warn("Retrying students fetch with admin fallback...");
      try {
        const adminClient = await createAdminClient();
        let adminQuery = adminClient
          .from("students")
          .select(selectClause)
          .eq("madrasa_id", scope.madrasaId)
          .order("created_at", { ascending: false });
        if (scopedClassIds) {
          adminQuery = adminQuery.in("class_id", scopedClassIds);
        }
        if (!scope.isUnrestricted) {
          if (scope.allowedStudentIds.length === 0) return [];
          adminQuery = adminQuery.in("id", scope.allowedStudentIds);
        }
        const { data: adminData } = await adminQuery;
        if (adminData && adminData.length > 0) {
          data = adminData as any[];
        } else {
          let fallbackQuery = adminClient
            .from("students")
            .select(fallbackSelectClause)
            .eq("madrasa_id", scope.madrasaId)
            .order("created_at", { ascending: false });
          if (scopedClassIds) {
            fallbackQuery = fallbackQuery.in("class_id", scopedClassIds);
          }
          if (!scope.isUnrestricted) {
            if (scope.allowedStudentIds.length === 0) return [];
            fallbackQuery = fallbackQuery.in("id", scope.allowedStudentIds);
          }
          const { data: fallbackData } = await fallbackQuery;
          data = (fallbackData as any[]) || [];
        }
      } catch {
        data = [];
      }
    }

    const rawStudents: any[] = data || [];
    if (rawStudents.length === 0) return [];

    try {
      const madrasaId = rawStudents[0]?.madrasa_id || scope.madrasaId || (await getAuthMadrasaId(supabase));
      if (madrasaId) {
        const [maskingCtx, prefetchedMeta] = await Promise.all([
          maskingPromise,
          madrasaId === scope.madrasaId ? scopedMetaPromise : getMadrasaMetadata(madrasaId),
        ]);
        const meta = prefetchedMeta ?? (await getMadrasaMetadata(madrasaId));
        const [prefix, showPrefix] = await Promise.all([
          getDisplayMadrasaPrefixById(madrasaId, meta),
          getMadrasaShowStudentIdPrefixById(madrasaId, meta),
        ]);
        const admissionByStudentId = new Map<string, any>();
        for (const a of (meta as any)?.admissions || []) {
          if (a?.confirmed_student_id && !admissionByStudentId.has(a.confirmed_student_id)) {
            admissionByStudentId.set(a.confirmed_student_id, a);
          }
        }
        const hydrated = rawStudents.map((std: any) =>
          hydrateStudentWithMetadata(std, meta, admissionByStudentId)
        );
        const studentIdCtx = buildStudentIdContext(hydrated, prefix);
        const sessionBadgeCtx = buildNonCurrentSessionBadgeContext(meta);
        return hydrated.map((st: any) => {
          const formattedId = getStudentIdNumber(st, hydrated, prefix, {
            precomputed: studentIdCtx,
          });
          const stagedInfo = getStudentNonCurrentSessionBadge(
            st.id,
            meta,
            sessionBadgeCtx
          );
          return maskStudentSensitiveFields(
            {
              ...st,
              show_student_id_prefix: showPrefix,
              madrasa_prefix: prefix,
              prefix,
              student_id: formattedId,
              student_id_formatted: formattedId,
              ...(stagedInfo
                ? {
                    staged_session_id: stagedInfo.sessionId,
                    staged_session_name: stagedInfo.sessionName,
                    staged_class_name: stagedInfo.className,
                    staged_session_badge_label: stagedInfo.badgeLabel,
                    staged_session_is_archived: stagedInfo.isArchived,
                  }
                : {}),
            },
            maskingCtx.allowUnmasked
          );
        });
      }
    } catch (hydrateErr) {
      console.warn("Hydrate students metadata warning:", hydrateErr);
    }

    const [maskingCtx, fallbackPrefix, fallbackShowPrefix] = await Promise.all([
      maskingPromise,
      getDisplayMadrasaPrefixById(rawStudents[0]?.madrasa_id),
      getMadrasaShowStudentIdPrefixById(rawStudents[0]?.madrasa_id),
    ]);
    const fallbackIdCtx = buildStudentIdContext(rawStudents, fallbackPrefix);
    return rawStudents.map((st: any) => {
      const formattedId = getStudentIdNumber(st, rawStudents, fallbackPrefix, {
        precomputed: fallbackIdCtx,
      });
      return maskStudentSensitiveFields(
        {
          ...st,
          show_student_id_prefix: fallbackShowPrefix,
          madrasa_prefix: fallbackPrefix,
          prefix: fallbackPrefix,
          student_id: (!st.student_id || isUuid(st.student_id)) ? formattedId : formattedId,
          student_id_formatted: formattedId,
        },
        maskingCtx.allowUnmasked
      );
    });
  } catch (err) {
    console.error("Exception in getStudents:", err);
    return [];
  }
}

export async function getClasses(targetMadrasaId?: string) {
  const i = await webIdentity(); if (!i || (targetMadrasaId && targetMadrasaId!==i.tenant)) return [];
  const withSections = (list: any[]) =>
    (list || []).map((c: any) =>
      c && "sections" in c ? { ...c, sections: parseClassSections(c.sections) } : c
    );
  const teacher = await webTeacher(); if (teacher) return withSections(teacher.scope.classes || []);
  if (hasRole(i,studentRoles)) return withSections((await linkedStudents(i)).students.map(s=>s.classes).filter(Boolean));
  const list = await rows(()=>i.db.from('classes').select('*').eq('madrasa_id',i.tenant).order('name'));
  return withSections(list || []);
}

export async function getStudentById(id: string) {
  try {
    const i=await webIdentity();
    if (!i) return null;
    if (hasRole(i,studentRoles)) return (await linkedStudents(i,id)).child;
    const t=await webTeacher(); if(t) return (await teacherStudents(i,t.scope)).find(s=>s.id===id) || null;
    const {
      getUserDataAccessScope,
      getCurrentUserMaskingContext,
      maskStudentSensitiveFields,
    } = await import("@/lib/data-access-guards");
    const [scope, supabase] = await Promise.all([
      getUserDataAccessScope(),
      createClient(),
    ]);

    if (!scope.isUnrestricted && !scope.allowedStudentIds.includes(id)) {
      console.warn(`Unauthorized attempt to view student ${id}`);
      return null;
    }

    const maskingPromise = getCurrentUserMaskingContext("students", "phone");
    const scopedMetaPromise = scope.madrasaId
      ? getMadrasaMetadata(scope.madrasaId).catch(() => null)
      : Promise.resolve(null);

    const { data, error } = await supabase
      .from("students")
      .select("*, classes(*)")
      .eq("madrasa_id",scope.madrasaId).eq("id", id)
      .single();

    let student = data;
    if (!student) {
      try {
        const adminClient = await createAdminClient();
        const { data: fallbackData } = await adminClient
          .from("students")
          .select("*, classes(*)")
          .eq("madrasa_id",scope.madrasaId).eq("id", id)
          .single();
        student = fallbackData || null;
      } catch {
        student = null;
      }
    }

    if (student) {
      try {
        const mId = student.madrasa_id || scope.madrasaId || (await getAuthMadrasaId(supabase));
        if (mId) {
          const prefetchedMeta = mId === scope.madrasaId ? await scopedMetaPromise : null;
          const meta = prefetchedMeta ?? (await getMadrasaMetadata(mId));
          const [prefix, showPrefix] = await Promise.all([
            getDisplayMadrasaPrefixById(mId, meta),
            getMadrasaShowStudentIdPrefixById(mId, meta),
          ]);
          student = hydrateStudentWithMetadata(student, meta);
          const formattedId = getStudentIdNumber(student, undefined, prefix);
          student = {
            ...student,
            show_student_id_prefix: showPrefix,
            madrasa_prefix: prefix,
            prefix,
            student_id: formattedId,
            student_id_formatted: formattedId,
          };
        }
      } catch (metaErr) {
        console.warn("Hydrate student metadata warning:", metaErr);
      }
      const maskingCtx = await maskingPromise;
      return maskStudentSensitiveFields(student, maskingCtx.allowUnmasked);
    }
    return null;
  } catch (err) {
    console.error("Exception in getStudentById:", err);
    return null;
  }
}

export async function getAuthMadrasaId(supabase?: any, user?: any): Promise<string> {
  try {
    const verified = await getWebAppSession(await createClient());
    if (!verified?.user) return "";
    if (verified.session?.madrasa_id) {
      return verified.session.madrasa_id;
    }
    user = verified.user; // Never accept a client-supplied identity.
    const adminClient = await createAdminClient();

    // 1. Try getting user's madrasa_id from users table using adminClient
    if (user?.id) {
      const { data: userData } = await adminClient
        .from("users")
        .select("madrasa_id, role")
        .eq("id", user.id)
        .maybeSingle();

      if (userData?.madrasa_id) {
        return userData.madrasa_id;
      }
    }

    // 4. Initial system bootstrap — ⛔ HI-9 ফিক্স
    //
    // আগে ডেটাবেজে একটি মাদ্রাসাও না থাকলে **যে কেউ** লগইন করলেই স্বয়ংক্রিয়ভাবে
    // একটি মাদ্রাসা তৈরি হতো এবং সে `super_admin` হয়ে যেত (ঠিক কে প্রথম লগইন করল,
    // তার উপর নির্ভর করে মালিকানা যায়; দুজন একসাথে লগইন করলে count===0 দুইজনেই দেখে
    // TOCTOU রেসে একাধিক super_admin তৈরি হতে পারত; আবার কেউ সব মাদ্রাসা মুছে দিলে
    // পরের লগইনকারীই আজীবন admin)পরিষ্কার
    //
    // এখন bootstrap কেবল তখনই হয় যখন ইনফ্রাস্ট্রাকচার স্পষ্টভাবে অনুমতি দেয়:
    //   ALLOW_INITIAL_BOOTSTRAP=true এবং লগইনকারীর ইমেইল BOOTSTRAP_ADMIN_EMAILS তালিকায়পরিষ্কার
    // নাহলে কোনো মাদ্রাসা তৈরি না করে মালিকানা-হীন অবস্থায় ফিরে যাওয়া হয় —
    // নিরাপদ পথ হলো `lib/db/setup.sql`/migration দিয়ে প্রাথমিক মাদ্রাসা ও super_admin সিড করাপরিষ্কার
    const { count, error: countError } = await adminClient
      .from("madrasas")
      .select("id", { count: "exact", head: true });

    if (countError) {
      console.error("Madrasa count check failed:", countError);
      return "";
    }

    if (count === 0 && user?.id) {
      const allowBootstrap = process.env.ALLOW_INITIAL_BOOTSTRAP === "true";
      const allowedEmails = (process.env.BOOTSTRAP_ADMIN_EMAILS || "")
        .split(",")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      const loginEmail = (user.email || "").toLowerCase();

      if (!allowBootstrap || !loginEmail || !allowedEmails.includes(loginEmail)) {
        console.warn(
          "[bootstrap-blocked] ডেটাবেজে কোনো মাদ্রাসা নেই, কিন্তু এই অ্যাকাউন্টের জন্য স্বয়ংক্রিয় bootstrap নিষ্ক্রিয়পরিষ্কার " +
            "মাদ্রাসা ও super_admin তৈরি করতে migration চালান, অথবা ALLOW_INITIAL_BOOTSTRAP=true এবং BOOTSTRAP_ADMIN_EMAILS সেট করুনপরিষ্কার"
        );
        return "";
      }

      // TOCTOU রেস: দুইটি সমান্তরাল রিকোয়েস্ট দুজনেই count === 0 দেখতে পারে — তাই
      // insert-এর ঠিক আগে আবার যাচাই, এবং insert-এর পরে deterministic "winner"
      // নির্বাচন (সবচেয়ে পুরোনো মাদ্রাসা), যাতে দ্বিতীয়টি নিজেই নিজেকে মুছে ফেলেপরিষ্কার
      const { count: recheck } = await adminClient
        .from("madrasas")
        .select("id", { count: "exact", head: true });
      if ((recheck ?? 0) > 0) return "";

      const { data: newMadrasa } = await adminClient
        .from("madrasas")
        .insert({
          name: "কওমি মাদরাসা",
          subscription_plan: "free",
          metadata: { presets_state: "empty" },
        })
        .select("id")
        .single();

      if (newMadrasa?.id) {
        const { data: winner } = await adminClient
          .from("madrasas")
          .select("id")
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();

        const chosenMadrasaId = winner?.id || newMadrasa.id;

        if (winner?.id && winner.id !== newMadrasa.id) {
          // এই রিকোয়েস্ট রেসে হেরে গেছে — নিজের তৈরি খালি মাদ্রাসাটি সরিয়ে ফেলা হয়
          try {
            const { count: usersHere } = await adminClient
              .from("users")
              .select("id", { count: "exact", head: true })
              .eq("madrasa_id", newMadrasa.id);
            if ((usersHere ?? 0) === 0) {
              await adminClient.from("madrasas").delete().eq("id", newMadrasa.id);
            }
          } catch {
            /* ব্যর্থ হলে খালি মাদ্রাসা থেকে যাবে — ক্ষতিকর নয় */
          }
          return "";
        }

        await adminClient.from("users").upsert({
          id: user.id,
          madrasa_id: chosenMadrasaId,
          full_name: user.email?.split("@")[0] || "Admin",
          email: user.email || "",
          role: "super_admin",
        });
        return chosenMadrasaId;
      }
    }

    // 5. Unassigned user: DO NOT elevate to super_admin of other madrasas
    return "";
  } catch (err) {
    console.error("Exception in getAuthMadrasaId:", err);
    return "";
  }
}

export async function getNextClassRoll(classId: string): Promise<{ nextRoll: string; existingRolls: string[] }> {
  try {
    if (!classId) return { nextRoll: "1", existingRolls: [] };
    const adminClient = await createAdminClient();
    const [studentsRes, classRes] = await Promise.all([
      adminClient
        .from("students")
        .select("id, roll_number, class_id, first_name, last_name")
        .eq("class_id", classId),
      adminClient
        .from("classes")
        .select("madrasa_id")
        .eq("id", classId)
        .maybeSingle(),
    ]);

    const rolls: string[] = [];
    let maxRollNum = 0;

    const recordRoll = (rawRoll: string | number | null | undefined) => {
      if (rawRoll === undefined || rawRoll === null) return;
      const rollStr = String(rawRoll).trim();
      if (!rollStr) return;
      rolls.push(rollStr);
      const numeric = parseInt(normalizeRollForComparison(rollStr), 10);
      if (!isNaN(numeric) && numeric > maxRollNum) {
        maxRollNum = numeric;
      }
    };

    (studentsRes.data || []).forEach((s) => recordRoll(s.roll_number));

    const resolvedMadrasaId =
      (classRes.data as { madrasa_id?: string | null } | null)?.madrasa_id ||
      (await getAuthMadrasaId(await createClient()));
    if (resolvedMadrasaId) {
      const meta = await getMadrasaMetadata(resolvedMadrasaId);
      const profiles = meta?.student_profiles || {};
      for (const profile of Object.values(profiles)) {
        if (!profile || String(profile.class_id || "").trim() !== classId) continue;
        recordRoll(profile.roll_number);
      }
    }

    const nextRoll = (maxRollNum + 1).toString();
    return { nextRoll, existingRolls: rolls };
  } catch (err) {
    console.error("Error in getNextClassRoll:", err);
    return { nextRoll: "1", existingRolls: [] };
  }
}

export async function checkRollAvailability(
  classId: string,
  rollNumber: string,
  excludeStudentId?: string,
  madrasaId?: string,
): Promise<{ available: boolean; conflictStudentName?: string; nextRoll?: string }> {
  try {
    if (!classId || !rollNumber) {
      return { available: true };
    }
    const adminClient = await createAdminClient();
    const [studentsRes, classRes] = await Promise.all([
      adminClient
        .from("students")
        .select("id, roll_number, class_id, first_name, last_name")
        .eq("class_id", classId),
      madrasaId
        ? Promise.resolve({ data: { madrasa_id: madrasaId } })
        : adminClient
            .from("classes")
            .select("madrasa_id")
            .eq("id", classId)
            .maybeSingle(),
    ]);

    const resolvedMadrasaId =
      madrasaId ||
      (classRes.data as { madrasa_id?: string | null } | null)?.madrasa_id ||
      (await getAuthMadrasaId(await createClient()));

    const meta = resolvedMadrasaId
      ? await getMadrasaMetadata(resolvedMadrasaId)
      : null;

    const result = findRollConflict({
      classId,
      rollNumber,
      sqlStudents: studentsRes.data || [],
      metaProfiles: meta?.student_profiles || null,
      excludeStudentId,
    });

    if (!result.available) {
      let conflictName = result.conflictStudentName;
      if (!conflictName && result.conflictStudentId) {
        const { data: conflictRow } = await adminClient
          .from("students")
          .select("first_name, last_name")
          .eq("id", result.conflictStudentId)
          .maybeSingle();
        if (conflictRow) {
          conflictName = `${conflictRow.first_name || ""} ${conflictRow.last_name || ""}`.trim();
        }
      }
      return {
        available: false,
        conflictStudentName: conflictName || "অন্য শিক্ষার্থী",
      };
    }

    return { available: true };
  } catch (err) {
    console.error("Error in checkRollAvailability:", err);
    return { available: true };
  }
}

export async function createStudent(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("students");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const finalMadrasaId = await getAuthMadrasaId(supabase, user);
  if (!finalMadrasaId) {
    return { error: "No Madrasa exists in the system. Please register a Madrasa first." };
  }

  const firstName = (formData.get("first_name") as string)?.trim();
  const lastName = (formData.get("last_name") as string)?.trim() || "";
  let rollNumber = (formData.get("roll_number") as string)?.trim() || "";
  const classId = (formData.get("class_id") as string)?.trim();
  const bloodGroup = (formData.get("blood_group") as string) || "";
  const dateOfBirth = (formData.get("date_of_birth") as string) || "";
  const gender = (formData.get("gender") as string) || "MALE";
  const parentPhone = (formData.get("parent_phone") as string)?.trim() || "";
  const parentEmail = (formData.get("parent_email") as string)?.trim() || "";
  const password = formData.get("password") as string;
  const fatherName = (formData.get("father_name") as string)?.trim() || "";
  const address = (formData.get("address") as string)?.trim() || "";
  const photoUrl = (formData.get("photo_url") as string)?.trim() || "";

  // Extended fields
  const residentialStatus = (formData.get("residential_status") as string) || "অনাবাসিক";
  const isBoardingRaw = formData.get("is_boarding");
  const isBoarding = isBoardingRaw === "true" || isBoardingRaw === "on" || residentialStatus === "আবাসিক";
  const boardingType = (formData.get("boarding_type") as string) || (isBoarding ? "সাধারণ পেইং" : "অনাবাসিক");
  const isOrphanRaw = formData.get("is_orphan");
  const isOrphan = isOrphanRaw === "true" || isOrphanRaw === "on";
  const motherName = (formData.get("mother_name") as string)?.trim() || "";
  const fatherOccupation = (formData.get("father_occupation") as string)?.trim() || "";
  const guardianName = (formData.get("guardian_name") as string)?.trim() || "";
  const guardianRelation = (formData.get("guardian_relation") as string)?.trim() || "";
  const emergencyContact = (formData.get("emergency_contact") as string)?.trim() || "";
  const nidOrBirthCert = (formData.get("nid_or_birth_cert") as string)?.trim() || "";
  const previousMadrasa = (formData.get("previous_madrasa") as string)?.trim() || "";
  const roomNo = (formData.get("room_no") as string)?.trim() || "";
  const seatNo = (formData.get("seat_no") as string)?.trim() || "";
  const studentStatus = (formData.get("student_status") as string) || "ACTIVE";
  const medicalNotes = (formData.get("medical_notes") as string)?.trim() || "";
  const remarks = (formData.get("remarks") as string)?.trim() || "";

  // Fee structure fields
  const admissionFee = Number(formData.get("admission_fee") || 0);
  const monthlyFee = Number(formData.get("monthly_fee") || 0);
  const khorakiFee = Number(formData.get("khoraki_fee") || 0);
  const accommodationFee = Number(formData.get("accommodation_fee") || 0);
  const transportFee = Number(formData.get("transport_fee") || 0);
  const otherFee = Number(formData.get("other_fee") || 0);
  const feeDiscount = Number(formData.get("fee_discount") || 0);
  const feeDiscountReason = (formData.get("fee_discount_reason") as string)?.trim() || "";
  const totalMonthlyFee = Math.max(0, (monthlyFee + khorakiFee + accommodationFee + transportFee + otherFee) - feeDiscount);

  if (!firstName || !classId) {
    return { error: "শিক্ষার্থীর নাম এবং জামাত/শ্রেণি নির্বাচন আবশ্যকপরিষ্কার" };
  }

  // FOLLOWUP118: Validate section assignment (fail-soft when classes.sections column is absent)
  const requestedSectionId = (formData.get("section_id") as string | null)?.trim() || "";
  const classSectionLookup = await fetchClassWithSectionsFailSoft(
    await createAdminClient(),
    classId,
    finalMadrasaId
  );
  const sectionValidation = validateStudentSectionAssignment(
    classSectionLookup.sections,
    requestedSectionId
  );
  if (!sectionValidation.ok) {
    return { error: sectionValidation.error };
  }
  const resolvedSectionId = sectionValidation.section_id;
  const resolvedSectionName = sectionValidation.section;

  // Resolve target academic session (default: current session; invalid/archived/other-tenant falls back to current)
  const requestedSessionId = (formData.get("session_id") as string | null)?.trim() || "";
  let targetSession: any = null;
  let currentSession: any = null;
  let isStagedAdmission = false;
  try {
    const preMeta = await getMadrasaMetadata(finalMadrasaId);
    const resolved = resolveAdmissionSession(
      preMeta.sessions || [],
      requestedSessionId,
      finalMadrasaId,
    );
    targetSession = resolved.targetSession;
    currentSession = resolved.currentSession;
    isStagedAdmission = shouldStageAdmissionPlacement(targetSession, currentSession);
  } catch (sessionResolveErr) {
    console.warn("Admission session resolution warning:", sessionResolveErr);
  }

  // Auto-calculate next sequential roll if roll is not explicitly provided
  if (!rollNumber) {
    const { nextRoll } = await getNextClassRoll(classId);
    rollNumber = nextRoll;
  } else if (!isStagedAdmission) {
    // Check for duplicate roll in this class (current-session directory only)
    const rollCheck = await checkRollAvailability(classId, rollNumber);
    if (!rollCheck.available) {
      return {
        error: `এই জামাতে '${rollNumber}' রোল নম্বরটি ইতিমধ্যে অন্য একজন শিক্ষার্থীর (${rollCheck.conflictStudentName}) জন্য নির্ধারিত আছেপরিষ্কার অনুগ্রহ করে ভিন্ন রোল নম্বর দিনপরিষ্কার`,
      };
    }
  }

  let authUserId = null;

  if (parentEmail && password) {
    const adminClient = await createAdminClient();
    const { data: authData, error: authError } = await adminClient.auth.admin.createUser({
      email: parentEmail,
      password,
      email_confirm: true,
    });

    if (authError) {
      console.error("Error creating student/parent auth user:", authError);
      return { error: `অ্যাকাউন্ট তৈরিতে ত্রুটি: ${authError.message}` };
    }
    
    authUserId = authData.user.id;

    // Insert into users table
    const { error: userError } = await adminClient.from("users").insert({
      id: authUserId,
      madrasa_id: finalMadrasaId,
      full_name: `${firstName}'s Parent`,
      email: parentEmail,
      phone: parentPhone || null,
      role: 'parent'
    });

    if (userError) {
      console.error("Error creating parent user profile:", userError);
      return { error: `প্রোফাইল তৈরিতে ত্রুটি: ${userError.message}` };
    }
  }

  let studentPayload: any = {
    madrasa_id: finalMadrasaId,
    first_name: firstName,
    last_name: lastName,
    roll_number: isStagedAdmission ? null : rollNumber,
    class_id: isStagedAdmission ? null : classId,
    ...( !isStagedAdmission && resolvedSectionId
      ? { section_id: resolvedSectionId, section: resolvedSectionName }
      : {} ),
    blood_group: bloodGroup,
    date_of_birth: dateOfBirth,
    gender: gender,
    parent_phone: parentPhone,
    father_name: fatherName,
    address: address,
    photo_url: photoUrl,
  };

  let insertedStudent: any = null;
  const { data: resData, error } = await supabase.from("students").insert(studentPayload).select("id").single();
  
  if (error) {
    // If optional/new columns don't exist in physical students table yet, strip and retry cleanly
    const isOptionalColErr =
      error.message?.includes("blood_group") ||
      error.message?.includes("date_of_birth") ||
      error.message?.includes("gender") ||
      isMissingStudentSectionColumnError(error);
    if (isOptionalColErr) {
      if (
        error.message?.includes("blood_group") ||
        error.message?.includes("date_of_birth") ||
        error.message?.includes("gender")
      ) {
        delete studentPayload.blood_group;
        delete studentPayload.date_of_birth;
        delete studentPayload.gender;
      }
      if (isMissingStudentSectionColumnError(error)) {
        delete studentPayload.section_id;
        delete studentPayload.section;
      }
      const { data: fallbackData, error: fallbackError } = await supabase.from("students").insert(studentPayload).select("id").single();
      if (fallbackError) {
        if (
          isMissingStudentSectionColumnError(fallbackError) ||
          fallbackError.message?.includes("blood_group") ||
          fallbackError.message?.includes("date_of_birth") ||
          fallbackError.message?.includes("gender")
        ) {
          delete studentPayload.blood_group;
          delete studentPayload.date_of_birth;
          delete studentPayload.gender;
          delete studentPayload.section_id;
          delete studentPayload.section;
          const retry2 = await supabase.from("students").insert(studentPayload).select("id").single();
          if (retry2.error) {
            console.error("Error creating student:", retry2.error);
            return { error: retry2.error.message };
          }
          insertedStudent = retry2.data;
        } else {
          console.error("Error creating student:", fallbackError);
          return { error: fallbackError.message };
        }
      } else {
        insertedStudent = fallbackData;
      }
    } else {
      console.error("Error creating student:", error);
      return { error: error.message };
    }
  } else {
    insertedStudent = resData;
  }

  // If a parent auth user was created, bind this student_id to their auth metadata
  if (authUserId && insertedStudent?.id) {
    try {
      const adminClient = await createAdminClient();
      const link = await adminClient.from("users").update({ student_id: insertedStudent.id }).eq("id", authUserId).eq("madrasa_id", finalMadrasaId);
      if (link.error) throw link.error;
      await adminClient.auth.admin.updateUserById(authUserId, {
        user_metadata: {
          student_id: insertedStudent.id,
          full_name: `${firstName}'s Parent`,
          phone: parentPhone || undefined,
        },
      });
    } catch (metaErr) {
      console.warn("Could not bind student_id to parent auth metadata:", metaErr);
    }
  }

  // Auto enroll student into current active academic session & save extended student profile
  if (insertedStudent?.id) {
    try {
      const { getMadrasaMetadata, saveMadrasaMetadata } = await import("@/lib/sessions");
      const meta = await getMadrasaMetadata(finalMadrasaId);

      // 1. Save extended student profile with strictly unique sequential student_id
      if (!meta.student_profiles) meta.student_profiles = {};
      const adminForIds = await createAdminClient();
      const { data: allMadrasaStudents } = await adminForIds
        .from("students")
        .select("id, created_at")
        .eq("madrasa_id", finalMadrasaId);
      const prefix = await getMadrasaPrefixById(finalMadrasaId, meta, adminForIds);
      const usedIds = new Set<string>();
      Object.values(meta.student_profiles).forEach((p: any) => {
        const existingCode = p?.student_id_formatted || p?.student_id;
        if (existingCode && typeof existingCode === "string" && !isUuid(existingCode)) {
          usedIds.add(existingCode.trim().toUpperCase());
        }
      });
      const officialStudentId = generateNextUniqueStudentId(
        allMadrasaStudents || [{ id: insertedStudent.id, created_at: new Date().toISOString() }],
        { id: insertedStudent.id, created_at: new Date().toISOString() },
        prefix,
        usedIds
      );
      meta.student_profiles[insertedStudent.id] = {
        student_id: officialStudentId,
        student_id_formatted: officialStudentId,
        first_name: firstName,
        last_name: lastName,
        roll_number: isStagedAdmission ? undefined : rollNumber,
        class_id: isStagedAdmission ? undefined : classId,
        section_id: isStagedAdmission ? undefined : (resolvedSectionId || undefined),
        section: isStagedAdmission ? undefined : (resolvedSectionName || undefined),
        father_name: fatherName,
        parent_phone: parentPhone,
        address: address,
        photo_url: photoUrl,
        blood_group: bloodGroup,
        date_of_birth: dateOfBirth,
        gender: gender,
        residential_status: residentialStatus as any,
        is_boarding: isBoarding,
        boarding_type: boardingType as any,
        is_orphan: isOrphan,
        student_category: isOrphan ? "ORPHAN" : undefined,
        mother_name: motherName,
        guardian_name: guardianName,
        guardian_relation: guardianRelation,
        emergency_contact: emergencyContact,
        nid_or_birth_cert: nidOrBirthCert,
        previous_madrasa: previousMadrasa,
        room_no: roomNo,
        seat_no: seatNo,
        student_status: studentStatus as any,
        admission_fee: admissionFee,
        monthly_fee: monthlyFee,
        khoraki_fee: khorakiFee,
        accommodation_fee: accommodationFee,
        transport_fee: transportFee,
        other_fee: otherFee,
        fee_discount: feeDiscount,
        fee_discount_reason: feeDiscountReason,
        total_monthly_fee: totalMonthlyFee,
        father_occupation: fatherOccupation,
        medical_notes: medicalNotes,
        remarks: remarks,
        updated_at: new Date().toISOString(),
      };

      // 2. Enroll into the resolved session (current by default, or selected active session)
      const resolvedForEnroll = resolveAdmissionSession(
        meta.sessions || [],
        requestedSessionId,
        finalMadrasaId,
      );
      const enrollSession = targetSession || resolvedForEnroll.targetSession;
      if (enrollSession) {
        const enrollments = meta.enrollments || [];
        enrollments.push({
          id: `enr_${insertedStudent.id}_${enrollSession.id}`,
          madrasa_id: finalMadrasaId,
          student_id: insertedStudent.id,
          session_id: enrollSession.id,
          class_id: classId,
          roll_number: rollNumber,
          ...(resolvedSectionName ? { section: resolvedSectionName } : {}),
          status: "ACTIVE",
          enrollment_date: toDhakaDateString(),
          created_at: new Date().toISOString(),
        });
        meta.enrollments = enrollments;

        // If admitted into a non-current session, stage directory placement so it activates
        // automatically when that session becomes current via activatePlacements / apply_portal_promotion.
        if (isStagedAdmission) {
          let targetClassName: string | null = null;
          if (classId) {
            const { data: clsRow } = await adminForIds
              .from("classes")
              .select("name")
              .eq("id", classId)
              .eq("madrasa_id", finalMadrasaId)
              .maybeSingle();
            targetClassName = clsRow?.name ? String(clsRow.name) : null;
          }
          schedulePlacement(meta, enrollSession.id, {
            id: insertedStudent.id,
            previous_class: null,
            previous_roll: null,
            class_id: classId || null,
            roll_number: rollNumber || null,
            class_name: targetClassName,
            student_status: (studentStatus as any) || "ACTIVE",
          });
        }
      }
      await saveMadrasaMetadata(finalMadrasaId, meta);
    } catch (sessionEnrollErr) {
      console.warn("Auto enrollment error:", sessionEnrollErr);
    }
  }

  try {
    const { recordActivityLog } = await import("@/app/actions/activity-logs");
    const sessionSuffix =
      isStagedAdmission && targetSession?.name
        ? ` (শিক্ষাবর্ষ: ${targetSession.name})`
        : "";
    await recordActivityLog({
      action_type: "CREATE",
      module: "STUDENTS",
      title: "নতুন শিক্ষার্থী নিবন্ধন সম্পন্ন",
      description: `${firstName} ${lastName || ""} কে শ্রেণি রোল ${rollNumber || "অনির্ধারিত"} সহ নতুন শিক্ষার্থী হিসেবে ভর্তি ও নিবন্ধন করা হয়েছে${sessionSuffix}`,
      entity_id: insertedStudent?.id || undefined,
      entity_type: "student",
      link: insertedStudent?.id ? `/dashboard/students/${insertedStudent.id}` : "/dashboard/students",
      severity: "SUCCESS",
    });
    const { logAuditEvent } = await import("@/lib/audit-log");
    await logAuditEvent({
      madrasaId: finalMadrasaId,
      actorId: user.id,
      actorEmail: user.email || null,
      module: "students",
      action: "STUDENT_CREATED",
      entityType: "student",
      entityId: insertedStudent?.id || null,
      entityLabel: `${firstName} ${lastName || ""}`.trim(),
      summary: `নতুন শিক্ষার্থী ভর্তি/নিবন্ধন করা হয়েছে: ${firstName} ${lastName || ""} (রোল: ${rollNumber || "অনির্ধারিত"})${sessionSuffix}।`,
      newValue: {
        id: insertedStudent?.id || null,
        first_name: firstName,
        last_name: lastName || "",
        roll_number: rollNumber || null,
        class_id: classId || null,
        ...(targetSession
          ? {
              session_id: targetSession.id,
              session_name: targetSession.name,
              staged: isStagedAdmission,
            }
          : {}),
      },
      severity: "INFO",
    });
  } catch (actErr) {
    console.warn("Activity log creation error:", actErr);
  }

  revalidatePath("/dashboard/students");
  revalidatePath("/dashboard/academic/sessions");
  revalidatePath("/dashboard/boarding/meals");

  // Non-blocking webhook event for student admission/creation (Feature 2.4)
  if (insertedStudent?.id) {
    try {
      const { dispatchWebhookEvent } = await import("@/lib/webhooks/dispatcher");
      await dispatchWebhookEvent(finalMadrasaId, "student.admitted", {
        student_id: insertedStudent.id,
        first_name: firstName,
        last_name: lastName || "",
        roll_number: rollNumber || null,
        class_id: classId || null,
        parent_phone: parentPhone || null,
      });
    } catch {
      // non-blocking webhook dispatch
    }
  }

  return { success: true };
}

export async function updateStudent(prevState: any, formData: FormData) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  {
    const __authz = await writeGuard("students");
    if (!__authz.allowed) return __authz.fallback;
  }

  const supabase = await createClient();
  const adminClient = await createAdminClient();
  const user = await getAuthUser(supabase);
  if (!user) return { error: "Unauthorized" };

  const id = formData.get("id") as string;
  const firstName = (formData.get("first_name") as string)?.trim();
  const lastName = (formData.get("last_name") as string)?.trim();
  const rollNumber = (formData.get("roll_number") as string)?.trim() || "";
  const classId = formData.get("class_id") as string;
  const bloodGroup = (formData.get("blood_group") as string) || "";
  const dateOfBirth = (formData.get("date_of_birth") as string) || "";
  const gender = (formData.get("gender") as string) || "MALE";
  const parentPhone = (formData.get("parent_phone") as string)?.trim() || "";
  const fatherName = (formData.get("father_name") as string)?.trim() || "";
  const address = (formData.get("address") as string)?.trim() || "";
  const photoUrl = (formData.get("photo_url") as string)?.trim() || "";

  // Extended fields
  const residentialStatus = (formData.get("residential_status") as string) || "অনাবাসিক";
  const isBoardingRaw = formData.get("is_boarding");
  const isBoarding = isBoardingRaw !== null && isBoardingRaw !== undefined
    ? (isBoardingRaw === "true" || isBoardingRaw === "on")
    : (residentialStatus === "আবাসিক");
  const boardingType = (formData.get("boarding_type") as string) || (isBoarding ? "সাধারণ পেইং" : "অনাবাসিক");
  const isOrphanRaw = formData.get("is_orphan");
  const isOrphanProvided = isOrphanRaw !== null && isOrphanRaw !== undefined;
  const isOrphan = isOrphanRaw === "true" || isOrphanRaw === "on";
  const motherName = (formData.get("mother_name") as string)?.trim() || "";
  const fatherOccupation = (formData.get("father_occupation") as string)?.trim() || "";
  const guardianName = (formData.get("guardian_name") as string)?.trim() || "";
  const guardianRelation = (formData.get("guardian_relation") as string)?.trim() || "";
  const emergencyContact = (formData.get("emergency_contact") as string)?.trim() || "";
  const nidOrBirthCert = (formData.get("nid_or_birth_cert") as string)?.trim() || "";
  const previousMadrasa = (formData.get("previous_madrasa") as string)?.trim() || "";
  const roomNo = (formData.get("room_no") as string)?.trim() || "";
  const seatNo = (formData.get("seat_no") as string)?.trim() || "";
  const studentStatus = (formData.get("student_status") as string) || "ACTIVE";
  const medicalNotes = (formData.get("medical_notes") as string)?.trim() || "";
  const remarks = (formData.get("remarks") as string)?.trim() || "";

  // Fee structure fields
  const admissionFee = formData.get("admission_fee") !== null ? Number(formData.get("admission_fee") || 0) : undefined;
  const monthlyFee = formData.get("monthly_fee") !== null ? Number(formData.get("monthly_fee") || 0) : undefined;
  const khorakiFee = formData.get("khoraki_fee") !== null ? Number(formData.get("khoraki_fee") || 0) : undefined;
  const accommodationFee = formData.get("accommodation_fee") !== null ? Number(formData.get("accommodation_fee") || 0) : undefined;
  const transportFee = formData.get("transport_fee") !== null ? Number(formData.get("transport_fee") || 0) : undefined;
  const otherFee = formData.get("other_fee") !== null ? Number(formData.get("other_fee") || 0) : undefined;
  const feeDiscount = formData.get("fee_discount") !== null ? Number(formData.get("fee_discount") || 0) : undefined;
  const feeDiscountReason = formData.get("fee_discount_reason") !== null ? ((formData.get("fee_discount_reason") as string)?.trim() || "") : undefined;
  const totalMonthlyFee = (monthlyFee !== undefined || khorakiFee !== undefined) 
    ? Math.max(0, ((monthlyFee || 0) + (khorakiFee || 0) + (accommodationFee || 0) + (transportFee || 0) + (otherFee || 0)) - (feeDiscount || 0))
    : undefined;

  if (!id || !firstName || !classId) {
    return { error: "শিক্ষার্থীর আইডি, নাম এবং জামাত/শ্রেণি আবশ্যকপরিষ্কার" };
  }

  // Check roll duplication in this class
  if (rollNumber) {
    const rollCheck = await checkRollAvailability(classId, rollNumber, id);
    if (!rollCheck.available) {
      return {
        error: `এই জামাতে '${rollNumber}' রোল নম্বরটি ইতিমধ্যে অন্য একজন শিক্ষার্থীর (${rollCheck.conflictStudentName}) জন্য নির্ধারিত আছেপরিষ্কার অনুগ্রহ করে ভিন্ন রোল নম্বর দিনপরিষ্কার`,
      };
    }
  }

  // 1 & 2. Look up class details (including fail-soft sections) and existing student madrasa_id in parallel
  const requestedSectionId = (formData.get("section_id") as string | null)?.trim() || "";
  let className = "";
  let classMadrasaId = "";
  let madrasaId = "";
  const [clsLookup, stdLookup] = await Promise.all([
    (async () => {
      try {
        return await fetchClassWithSectionsFailSoft(adminClient, classId);
      } catch (clsErr) {
        console.warn("Class lookup warning:", clsErr);
        return { row: null, sections: [], sectionsColumnMissing: false, error: clsErr };
      }
    })(),
    (async () => {
      try {
        const { data: std } = await adminClient
          .from("students")
          .select("madrasa_id")
          .eq("id", id)
          .single();
        return std || null;
      } catch {
        return null;
      }
    })(),
  ]);

  // FOLLOWUP118: Validate section assignment against target class sections.
  // Changing to a sectionless class automatically clears old section_id/section;
  // changing to a class with sections requires selecting a valid section of that class.
  const sectionValidation = validateStudentSectionAssignment(
    clsLookup.sections,
    requestedSectionId
  );
  if (!sectionValidation.ok) {
    return { error: sectionValidation.error };
  }
  const resolvedSectionId = sectionValidation.section_id;
  const resolvedSectionName = sectionValidation.section;

  if (clsLookup.row) {
    className = clsLookup.row.name || "";
    classMadrasaId = clsLookup.row.madrasa_id || "";
  }
  madrasaId = stdLookup?.madrasa_id || classMadrasaId;

  if (!madrasaId) {
    madrasaId = await getAuthMadrasaId(supabase, user);
  }

  // 3. Update PostgreSQL `students` table
  let updatePayload: any = {
    first_name: firstName,
    last_name: lastName,
    roll_number: rollNumber,
    class_id: classId,
    class_name: className,
    ...(!clsLookup.sectionsColumnMissing
      ? { section_id: resolvedSectionId, section: resolvedSectionName }
      : {}),
    parent_phone: parentPhone,
    father_name: fatherName,
    address: address,
    photo_url: photoUrl,
    blood_group: bloodGroup,
    date_of_birth: dateOfBirth,
    gender: gender,
  };

  let { error: updateError } = await adminClient
    .from("students")
    .update(updatePayload)
    .eq("id", id);

  if (updateError) {
    // Strip optional/new columns that may not exist in older physical students tables
    delete updatePayload.blood_group;
    delete updatePayload.date_of_birth;
    delete updatePayload.gender;
    if (isMissingStudentSectionColumnError(updateError)) {
      delete updatePayload.section_id;
      delete updatePayload.section;
    }
    let res = await adminClient.from("students").update(updatePayload).eq("id", id);
    if (res.error && isMissingStudentSectionColumnError(res.error)) {
      delete updatePayload.section_id;
      delete updatePayload.section;
      res = await adminClient.from("students").update(updatePayload).eq("id", id);
    }
    if (res.error && res.error.message?.includes("class_name")) {
      delete updatePayload.class_name;
      res = await adminClient.from("students").update(updatePayload).eq("id", id);
    }
    if (res.error && res.error.message?.includes("photo_url")) {
      delete updatePayload.photo_url;
      res = await adminClient.from("students").update(updatePayload).eq("id", id);
    }
    updateError = res.error;
  }

  if (updateError) {
    // Fallback attempt with standard supabase client
    delete updatePayload.blood_group;
    delete updatePayload.date_of_birth;
    delete updatePayload.gender;
    const { error: userClientErr } = await supabase
      .from("students")
      .update(updatePayload)
      .eq("id", id);
    if (userClientErr) {
      console.error("Error updating student in students table:", userClientErr);
    }
  }

  // 4. Save extended fields to metadata and sync with admissions, sessions & ID cards
  try {
    if (madrasaId) {
      const meta = await getMadrasaMetadata(madrasaId);

      // 4a. Save extended student profile in metadata
      if (!meta.student_profiles) meta.student_profiles = {};
      const existingProfile = meta.student_profiles[id] || {};
      const otherUsedIds = new Set<string>();
      Object.entries(meta.student_profiles).forEach(([sid, p]: [string, any]) => {
        if (sid === id) return;
        const code = p?.student_id_formatted || p?.student_id;
        if (code && typeof code === "string" && !isUuid(code)) {
          otherUsedIds.add(code.trim().toUpperCase());
        }
      });
      const currentCandidate = existingProfile.student_id_formatted || existingProfile.student_id || "";
      let safeOldId =
        currentCandidate &&
        !isUuid(currentCandidate) &&
        !otherUsedIds.has(String(currentCandidate).trim().toUpperCase())
          ? currentCandidate
          : "";
      if (!safeOldId) {
        const adminForIds = await createAdminClient();
        const { data: allMadrasaStudents } = await adminForIds
          .from("students")
          .select("id, created_at")
          .eq("madrasa_id", madrasaId);
        const prefix = await getMadrasaPrefixById(madrasaId, meta, adminForIds);
        safeOldId = generateNextUniqueStudentId(
          allMadrasaStudents || [{ id, created_at: new Date().toISOString() }],
          { id, created_at: (existingProfile as any).created_at || new Date().toISOString() },
          prefix,
          otherUsedIds
        );
      }
      meta.student_profiles[id] = {
        ...existingProfile,
        student_id: safeOldId,
        student_id_formatted: safeOldId,
        first_name: firstName,
        last_name: lastName,
        roll_number: rollNumber,
        class_id: classId,
        class_name: className,
        section_id: resolvedSectionId || undefined,
        section: resolvedSectionName || undefined,
        gender: gender,
        residential_status: residentialStatus as any,
        is_boarding: isBoarding,
        boarding_type: boardingType as any,
        is_orphan: isOrphanProvided ? isOrphan : Boolean(existingProfile.is_orphan),
        student_category: isOrphanProvided
          ? isOrphan
            ? "ORPHAN"
            : existingProfile.student_category === "ORPHAN"
              ? undefined
              : existingProfile.student_category
          : existingProfile.student_category,
        father_name: fatherName,
        mother_name: motherName,
        parent_phone: parentPhone,
        guardian_name: guardianName,
        guardian_relation: guardianRelation,
        emergency_contact: emergencyContact,
        blood_group: bloodGroup,
        date_of_birth: dateOfBirth,
        nid_or_birth_cert: nidOrBirthCert,
        previous_madrasa: previousMadrasa,
        room_no: roomNo,
        seat_no: seatNo,
        student_status: studentStatus as any,
        admission_fee: admissionFee !== undefined ? admissionFee : existingProfile.admission_fee,
        monthly_fee: monthlyFee !== undefined ? monthlyFee : existingProfile.monthly_fee,
        khoraki_fee: khorakiFee !== undefined ? khorakiFee : existingProfile.khoraki_fee,
        accommodation_fee: accommodationFee !== undefined ? accommodationFee : existingProfile.accommodation_fee,
        transport_fee: transportFee !== undefined ? transportFee : existingProfile.transport_fee,
        other_fee: otherFee !== undefined ? otherFee : existingProfile.other_fee,
        fee_discount: feeDiscount !== undefined ? feeDiscount : existingProfile.fee_discount,
        fee_discount_reason: feeDiscountReason !== undefined ? feeDiscountReason : existingProfile.fee_discount_reason,
        total_monthly_fee: totalMonthlyFee !== undefined ? totalMonthlyFee : existingProfile.total_monthly_fee,
        father_occupation: fatherOccupation || existingProfile.father_occupation,
        medical_notes: medicalNotes,
        remarks: remarks,
        address: address,
        photo_url: photoUrl,
        updated_at: new Date().toISOString(),
      };

      // 4b. Synchronize academic session enrollment (class, roll, status) via shared helper
      const sessions = meta.sessions || [];
      const currentSession = sessions.find((s: any) => s.is_current) || sessions[0];
      const enrollmentStatus = (
        studentStatus === "DROPOUT"
          ? "WITHDRAWN"
          : studentStatus === "GRADUATED"
          ? "GRADUATED"
          : "ACTIVE"
      ) as "ACTIVE" | "PROMOTED" | "REPEAT" | "TRANSFERRED" | "GRADUATED" | "WITHDRAWN";

      if (currentSession) {
        await syncCurrentSessionEnrollment({
          adminClient,
          meta,
          madrasaId,
          studentId: id,
          sessionId: currentSession.id,
          classId,
          className,
          rollNumber,
          enrollmentStatus,
          sqlStatus: studentStatus,
          createIfMissing: true,
        });
      }

      // 4c. Sync with admission record if present
      if (meta.admissions && meta.admissions.length > 0) {
        meta.admissions = meta.admissions.map((a: any) => {
          if (a.confirmed_student_id === id) {
            return {
              ...a,
              first_name: firstName || a.first_name,
              last_name: lastName || a.last_name,
              residential_status: residentialStatus,
              mother_name: motherName || a.mother_name,
              father_name: fatherName || a.father_name,
              guardian_name: guardianName || a.guardian_name,
              guardian_phone: parentPhone || a.guardian_phone,
              birth_certificate_no: nidOrBirthCert || a.birth_certificate_no,
              emergency_contact: emergencyContact || a.emergency_contact,
              blood_group: bloodGroup || a.blood_group,
              photo_url: photoUrl || a.photo_url,
              address: address || a.address,
            };
          }
          return a;
        });
      }

      // 4d. Automatically synchronize active ID card snapshot and photo with updated profile
      if (meta.id_cards && meta.id_cards.length > 0) {
        meta.id_cards = meta.id_cards.map((c: any) => {
          if (c.student_id === id) {
            return {
              ...c,
              photo_url: photoUrl || c.photo_url,
              snapshot: {
                ...c.snapshot,
                student_name: `${firstName} ${lastName}`.trim(),
                roll_number: rollNumber || c.snapshot?.roll_number,
                class_name: className || c.snapshot?.class_name,
                blood_group: bloodGroup || c.snapshot?.blood_group,
                father_name: fatherName || c.snapshot?.father_name,
                parent_phone: parentPhone || c.snapshot?.parent_phone,
                address: address || c.snapshot?.address,
                photo_url: photoUrl || c.snapshot?.photo_url,
              },
            };
          }
          return c;
        });
      }

      await saveMadrasaMetadata(madrasaId, meta);
    }
  } catch (syncErr) {
    console.error("Error syncing student update with metadata:", syncErr);
  }

  try {
    const { recordActivityLog } = await import("@/app/actions/activity-logs");
    await recordActivityLog({
      action_type: "UPDATE",
      module: "STUDENTS",
      title: "শিক্ষার্থীর তথ্য হালনাগাদ",
      description: `${firstName} ${lastName || ""} (আইডি: ${id}) এর ব্যক্তিগত ও একাডেমিক তথ্য সফলভাবে হালনাগাদ করা হয়েছে`,
      entity_id: id,
      entity_type: "student",
      link: `/dashboard/students/${id}`,
      severity: "INFO",
    });
    const { logAuditEvent } = await import("@/lib/audit-log");
    await logAuditEvent({
      madrasaId,
      actorId: user.id,
      actorEmail: user.email || null,
      module: "students",
      action: "STUDENT_UPDATED",
      entityType: "student",
      entityId: id,
      entityLabel: `${firstName} ${lastName || ""}`.trim(),
      summary: `শিক্ষার্থী "${firstName} ${lastName || ""}"-এর তথ্য হালনাগাদ করা হয়েছে।`,
      newValue: {
        id,
        first_name: firstName,
        last_name: lastName || "",
        class_id: classId || null,
        roll_number: rollNumber || null,
      },
      severity: "INFO",
    });
  } catch (actErr) {
    console.warn("Activity log update error:", actErr);
  }

  revalidatePath("/dashboard/students");
  revalidatePath(`/dashboard/students/${id}`);
  revalidatePath(`/dashboard/students/${id}/edit`);
  revalidatePath("/dashboard/boarding/meals");
  revalidatePath("/dashboard/boarding/reports");
  revalidatePath("/dashboard/academic/id-cards");
  revalidatePath("/dashboard/academic/sessions");
  revalidatePath("/dashboard/students/promotion");
  return { success: true };
}

export async function deleteStudent(studentId: string) {
  // ⛔ CR-2: সার্ভার-সাইড authorization guard — লগইন, অ্যাকাউন্ট স্ট্যাটাস,
  // টেন্যান্ট (মাদ্রাসা) ও মডিউল-পারমিশন যাচাই। আগে এখানে কেবল `if (!user)` ছিল।
  const __authz = await writeGuard("students", undefined, {
    riskLevel: "CRITICAL",
    actionScope: "student.delete",
  });
  if (!__authz.allowed) return __authz.fallback;

  const supabase = await createClient();
  const { data: oldStudent } = await supabase
    .from("students")
    .select("id, first_name, last_name, roll_number, class_id")
    .eq("id", studentId)
    .maybeSingle();

  const { error } = await supabase
    .from("students")
    .delete()
    .eq("id", studentId);

  if (error) {
    console.error("Error deleting student:", error);
    return { error: error.message };
  }

  try {
    const { recordActivityLog } = await import("@/app/actions/activity-logs");
    await recordActivityLog({
      action_type: "DELETE",
      module: "STUDENTS",
      title: "শিক্ষার্থীর প্রোফাইল মুছে ফেলা হয়েছে",
      description: `শিক্ষার্থী আইডি (${studentId}) এর রেকর্ড সিস্টেম থেকে অপসারণ করা হয়েছে`,
      entity_id: studentId,
      entity_type: "student",
      severity: "WARNING",
    });
    await __authz.logAudit({
      action: "STUDENT_DELETED",
      entityType: "student",
      entityId: studentId,
      entityLabel: oldStudent
        ? `${oldStudent.first_name || ""} ${oldStudent.last_name || ""}`.trim()
        : studentId,
      summary: `শিক্ষার্থী "${oldStudent ? `${oldStudent.first_name || ""} ${oldStudent.last_name || ""}`.trim() : studentId}"-এর প্রোফাইল মুছে ফেলা হয়েছে।`,
      oldValue: oldStudent || null,
      severity: "CRITICAL",
    });
  } catch (actErr) {
    console.warn("Activity log delete error:", actErr);
  }

  revalidatePath("/dashboard/students");
  return { success: true };
}

export interface BulkStudentRowInput {
  name: string;
  father_name?: string;
  parent_phone?: string;
  class_name?: string;
  class_id?: string;
  roll_number?: string | number;
  gender?: string;
  residential_status?: string;
  address?: string;
  monthly_fee?: number;
}

export async function bulkCreateStudents(
  rows: BulkStudentRowInput[],
  defaultClassId?: string
): Promise<{
  success: boolean;
  count: number;
  message?: string;
  error?: string;
}> {
  try {
    const __authz = await writeGuard("students");
    if (!__authz.allowed) {
      return { success: false, count: 0, error: "অননুমোদিত অ্যাক্সেস (Unauthorized)" };
    }

    const supabase = await createClient();
    const user = await getAuthUser(supabase);
    if (!user) {
      return { success: false, count: 0, error: "অনুগ্রহ করে সিস্টেমে লগইন করুন।" };
    }

    const finalMadrasaId = await getAuthMadrasaId(supabase, user);
    if (!finalMadrasaId) {
      return { success: false, count: 0, error: "কোনো সক্রিয় মাদ্রাসা পাওয়া যায়নি।" };
    }

    // Clean & filter rows
    const validRows = (rows || []).filter(
      (r) => r && typeof r.name === "string" && r.name.trim().length > 0
    );

    if (validRows.length === 0) {
      return { success: false, count: 0, error: "কোনো বৈধ শিক্ষার্থীর নাম খুঁজে পাওয়া যায়নি।" };
    }

    const adminClient = await createAdminClient();

    // 1. Fetch classes for matching
    const { data: dbClasses } = await adminClient
      .from("classes")
      .select("id, name")
      .or(`madrasa_id.eq.${finalMadrasaId},madrasa_id.is.null`);

    const classList = dbClasses || [];
    const classMapByName = new Map<string, string>();
    const classMapById = new Map<string, string>();
    classList.forEach((c) => {
      classMapByName.set(c.name.trim().toLowerCase(), c.id);
      classMapById.set(c.id, c.id);
    });

    const fallbackClassId =
      (defaultClassId && classMapById.has(defaultClassId) ? defaultClassId : null) ||
      (classList.length > 0 ? classList[0].id : "");

    if (!fallbackClassId && classList.length === 0) {
      return {
        success: false,
        count: 0,
        error: "মাদ্রাসায় কোনো শ্রেণি বা জামাত তৈরি করা নেই। আগে শ্রেণি তৈরি করুন।",
      };
    }

    // Identify target class for each row
    const resolvedRows = validRows.map((row) => {
      let targetClassId = "";
      if (row.class_id && classMapById.has(row.class_id)) {
        targetClassId = row.class_id;
      } else if (row.class_name && row.class_name.trim()) {
        const rawClassName = row.class_name.trim().toLowerCase();
        // Exact match
        if (classMapByName.has(rawClassName)) {
          targetClassId = classMapByName.get(rawClassName)!;
        } else {
          // Partial/fuzzy match
          const found = classList.find((c) =>
            c.name.toLowerCase().includes(rawClassName) || rawClassName.includes(c.name.toLowerCase())
          );
          if (found) targetClassId = found.id;
        }
      }

      if (!targetClassId) {
        targetClassId = fallbackClassId;
      }

      return {
        ...row,
        resolvedClassId: targetClassId,
      };
    });

    // 2. Fetch existing rolls for all referenced classes
    const uniqueClassIds = Array.from(new Set(resolvedRows.map((r) => r.resolvedClassId)));
    const { data: existingClassStudents } = await adminClient
      .from("students")
      .select("id, class_id, roll_number")
      .in("class_id", uniqueClassIds);

    // Initialize roll trackers per class
    const classRollTracker: Record<
      string,
      { maxRoll: number; usedRolls: Set<string> }
    > = {};

    uniqueClassIds.forEach((cid) => {
      classRollTracker[cid] = { maxRoll: 0, usedRolls: new Set<string>() };
    });

    (existingClassStudents || []).forEach((s) => {
      if (s.class_id && s.roll_number !== undefined && s.roll_number !== null) {
        const rollStr = String(s.roll_number).trim();
        if (rollStr && classRollTracker[s.class_id]) {
          classRollTracker[s.class_id].usedRolls.add(rollStr.toLowerCase());
          // Bengali to ASCII number conversion
          const num = parseInt(
            rollStr.replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d).toString()),
            10
          );
          if (!isNaN(num) && num > classRollTracker[s.class_id].maxRoll) {
            classRollTracker[s.class_id].maxRoll = num;
          }
        }
      }
    });

    // 3. Assign sequential non-conflicting rolls and build payloads
    const studentPayloads: any[] = [];
    const preparedMetadataList: any[] = [];

    for (const r of resolvedRows) {
      const tracker = classRollTracker[r.resolvedClassId];
      let assignedRoll = "";

      const rawRoll = r.roll_number !== undefined && r.roll_number !== null ? String(r.roll_number).trim() : "";
      const isAuto =
        !rawRoll ||
        rawRoll.toLowerCase() === "auto" ||
        rawRoll === "অটো" ||
        rawRoll === "0";

      if (!isAuto) {
        // Explicit roll requested
        const norm = rawRoll.toLowerCase();
        if (!tracker.usedRolls.has(norm)) {
          assignedRoll = rawRoll;
          tracker.usedRolls.add(norm);
          const num = parseInt(
            rawRoll.replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d).toString()),
            10
          );
          if (!isNaN(num) && num > tracker.maxRoll) {
            tracker.maxRoll = num;
          }
        } else {
          // Conflict: generate next sequential auto roll
          tracker.maxRoll += 1;
          assignedRoll = tracker.maxRoll.toString();
          tracker.usedRolls.add(assignedRoll);
        }
      } else {
        // Auto sequential roll
        tracker.maxRoll += 1;
        assignedRoll = tracker.maxRoll.toString();
        tracker.usedRolls.add(assignedRoll);
      }

      // Name parsing
      const fullName = r.name.trim();
      const parts = fullName.split(/\s+/);
      const firstName = parts[0] || fullName;
      const lastName = parts.slice(1).join(" ") || "";

      const payload = {
        madrasa_id: finalMadrasaId,
        first_name: firstName,
        last_name: lastName,
        roll_number: assignedRoll,
        class_id: r.resolvedClassId,
        gender: r.gender && ["MALE", "FEMALE"].includes(r.gender.toUpperCase()) ? r.gender.toUpperCase() : "MALE",
        parent_phone: r.parent_phone ? String(r.parent_phone).trim() : "",
        father_name: r.father_name ? String(r.father_name).trim() : "",
        address: r.address ? String(r.address).trim() : "",
      };

      studentPayloads.push(payload);
      preparedMetadataList.push({
        rawRow: r,
        assignedRoll,
        firstName,
        lastName,
        classId: r.resolvedClassId,
      });
    }

    // 4. Batch insert into students table
    let insertedStudents: any[] = [];
    const { data: inserted, error: insertError } = await adminClient
      .from("students")
      .insert(studentPayloads)
      .select("id, first_name, last_name, roll_number, class_id, father_name, parent_phone, address, gender");

    if (insertError) {
      console.warn("Primary batch student insert failed, attempting safe payload insert:", insertError.message);
      // Fallback without gender if column not in schema
      const safePayloads = studentPayloads.map(({ gender, ...rest }) => rest);
      const { data: fallbackInserted, error: fallbackError } = await adminClient
        .from("students")
        .insert(safePayloads)
        .select("id, first_name, last_name, roll_number, class_id, father_name, parent_phone, address");

      if (fallbackError) {
        console.error("Critical error inserting bulk students:", fallbackError);
        return { success: false, count: 0, error: fallbackError.message };
      }
      insertedStudents = fallbackInserted || [];
    } else {
      insertedStudents = inserted || [];
    }

    if (insertedStudents.length === 0) {
      return { success: false, count: 0, error: "কোনো শিক্ষার্থী ডেটাবেজে সংরক্ষণ করা যায়নি।" };
    }

    // 5. Hydrate metadata profiles, official IDs, and session enrollments
    try {
      const meta = await getMadrasaMetadata(finalMadrasaId);
      const studentProfiles = meta.student_profiles || {};
      const sessions = meta.sessions || [];
      const currentSession = sessions.find((s) => s.is_current) || sessions[0];
      const enrollments = meta.enrollments || [];
      const prefix = await getMadrasaPrefixById(finalMadrasaId, meta, adminClient);

      // Fetch all students for standard ID formatting calculation
      const { data: allMadrasaStudents } = await adminClient
        .from("students")
        .select("id, created_at, student_id")
        .eq("madrasa_id", finalMadrasaId);

      const allList = allMadrasaStudents || [];
      const usedIds = new Set<string>();
      Object.values(studentProfiles).forEach((p: any) => {
        const existingCode = p?.student_id_formatted || p?.student_id;
        if (existingCode && typeof existingCode === "string" && !isUuid(existingCode)) {
          usedIds.add(existingCode.trim().toUpperCase());
        }
      });

      insertedStudents.forEach((st, idx) => {
        const prep = preparedMetadataList[idx];
        const officialId = generateNextUniqueStudentId(allList, st, prefix, usedIds);

        studentProfiles[st.id] = {
          student_id: officialId,
          student_id_formatted: officialId,
          first_name: st.first_name,
          last_name: st.last_name,
          roll_number: st.roll_number,
          class_id: st.class_id,
          father_name: st.father_name || "",
          parent_phone: st.parent_phone || "",
          address: st.address || "",
          gender: (st.gender || "MALE") as any,
          residential_status: (prep?.rawRow?.residential_status || "অনাবাসিক") as any,
          is_boarding: prep?.rawRow?.residential_status === "আবাসিক",
          monthly_fee: Number(prep?.rawRow?.monthly_fee || 0),
          student_status: "ACTIVE",
          updated_at: new Date().toISOString(),
        };

        if (currentSession) {
          enrollments.push({
            id: `enr_${st.id}_${currentSession.id}`,
            madrasa_id: finalMadrasaId,
            student_id: st.id,
            session_id: currentSession.id,
            class_id: st.class_id,
            roll_number: st.roll_number,
            status: "ACTIVE",
            enrollment_date: toDhakaDateString(),
            created_at: new Date().toISOString(),
          });
        }
      });

      meta.enrollments = enrollments;
      meta.student_profiles = studentProfiles;
      await saveMadrasaMetadata(finalMadrasaId, meta);
    } catch (metaErr) {
      console.warn("Bulk import metadata hydration warning:", metaErr);
    }

    // 6. Record activity log
    try {
      const { recordActivityLog } = await import("@/app/actions/activity-logs");
      await recordActivityLog({
        action_type: "CREATE",
        module: "STUDENTS",
        title: "বাল্ক শিক্ষার্থী ভর্তি সম্পন্ন",
        description: `এক্সেল/জেসন থেকে মোট ${insertedStudents.length} জন নতুন শিক্ষার্থীকে একসাথে সফলভাবে নিবন্ধন ও ভর্তি করা হয়েছে।`,
        severity: "SUCCESS",
      });
    } catch (actErr) {
      console.warn("Bulk import activity log error:", actErr);
    }

    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard/students/new");
    revalidatePath("/dashboard/academic/id-cards");
    revalidatePath("/dashboard/academic/sessions");

    return {
      success: true,
      count: insertedStudents.length,
      message: `সফলভাবে মোট ${insertedStudents.length} জন শিক্ষার্থীকে সিস্টেমে যুক্ত করা হয়েছে!`,
    };
  } catch (err: any) {
    console.error("Exception in bulkCreateStudents:", err);
    return { success: false, count: 0, error: err?.message || "বাল্ক আমদানিতে অপ্রত্যাশিত ত্রুটি ঘটেছে।" };
  }
}

/**
 * Shared synchronization helper used by both `updateStudent` and `transferStudentClass`
 * to update the current session's enrollment in metadata AND `student_enrollments` SQL table.
 */
async function syncCurrentSessionEnrollment(params: {
  adminClient: any;
  meta: any;
  madrasaId: string;
  studentId: string;
  sessionId: string;
  classId: string;
  className: string;
  rollNumber: string;
  enrollmentStatus: "ACTIVE" | "PROMOTED" | "REPEAT" | "TRANSFERRED" | "GRADUATED" | "WITHDRAWN";
  sqlStatus?: string;
  createIfMissing?: boolean;
}) {
  const {
    adminClient,
    meta,
    madrasaId,
    studentId,
    sessionId,
    classId,
    className,
    rollNumber,
    enrollmentStatus,
    sqlStatus,
    createIfMissing = false,
  } = params;

  if (!meta.enrollments) meta.enrollments = [];
  const exactIdx = meta.enrollments.findIndex(
    (e: any) => e.student_id === studentId && e.session_id === sessionId,
  );
  const enrIdx =
    exactIdx >= 0
      ? exactIdx
      : createIfMissing
      ? meta.enrollments.findIndex(
          (e: any) => e.student_id === studentId && e.status === "ACTIVE",
        )
      : -1;

  if (enrIdx >= 0) {
    meta.enrollments[enrIdx] = {
      ...meta.enrollments[enrIdx],
      class_id: classId,
      class_name: className,
      roll_number: rollNumber,
      status: enrollmentStatus,
    };
  } else if (createIfMissing) {
    meta.enrollments.push({
      id: `enr_${studentId}_${sessionId}`,
      madrasa_id: madrasaId,
      student_id: studentId,
      session_id: sessionId,
      class_id: classId,
      class_name: className,
      roll_number: rollNumber,
      status: enrollmentStatus,
      enrollment_date: toDhakaDateString(),
      created_at: new Date().toISOString(),
    });
  }

  // Also update postgres student_enrollments table if present
  try {
    await adminClient
      .from("student_enrollments")
      .update({
        class_id: classId,
        roll_number: rollNumber,
        status: sqlStatus || enrollmentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("student_id", studentId)
      .eq("session_id", sessionId);
  } catch {
    // Table might not exist or migration not run, safe to ignore
  }
}

/**
 * Loads the same-session class transfer history for a single student, scoped strictly to the caller's madrasa.
 */
export async function getStudentClassTransferHistory(
  studentId: string,
): Promise<ClassTransferRecord[]> {
  try {
    const i = await webIdentity();
    if (!i || !i.tenant) return [];
    const meta = await getMadrasaMetadata(i.tenant, true);
    return getStudentClassTransfers((meta as any)?.class_transfers, studentId);
  } catch (err) {
    console.error("getStudentClassTransferHistory error:", err);
    return [];
  }
}

/**
 * Same-session mid-year class transfer (জামাত পরিবর্তন) with transfer history & audit logging.
 * Does NOT close or duplicate the current session's enrollment and never rewrites historical
 * attendance, marks, or already-generated invoices.
 */
export async function transferStudentClass(input: {
  studentId: string;
  targetClassId: string;
  targetRoll?: string;
  effectiveDate?: string;
  reason?: string;
}): Promise<{
  success?: boolean;
  transfer?: ClassTransferRecord;
  error?: string;
}> {
  const guard = await writeGuard("students");
  if (!guard.allowed) return guard.fallback as { error: string };

  const madrasaId = guard.madrasaId;
  const userId = guard.userId;
  if (!madrasaId || !userId) {
    return { error: "অননুমোদিত অ্যাক্সেস।" };
  }

  const studentId = String(input?.studentId || "").trim();
  const targetClassId = String(input?.targetClassId || "").trim();
  const effectiveDate =
    String(input?.effectiveDate || "").trim() || toDhakaDateString();
  const reason = String(input?.reason || "").trim();

  if (!studentId || !targetClassId) {
    return { error: "শিক্ষার্থী এবং গন্তব্য জামাত নির্বাচন আবশ্যক।" };
  }

  try {
    const adminClient = await createAdminClient();
    const [{ data: studentRow, error: stuErr }, { data: targetClass }, meta] =
      await Promise.all([
        adminClient
          .from("students")
          .select("id, first_name, last_name, class_id, roll_number, classes(id, name)")
          .eq("id", studentId)
          .eq("madrasa_id", madrasaId)
          .maybeSingle(),
        adminClient
          .from("classes")
          .select("id, name")
          .eq("id", targetClassId)
          .eq("madrasa_id", madrasaId)
          .maybeSingle(),
        getMadrasaMetadata(madrasaId),
      ]);

    if (stuErr || !studentRow) {
      return { error: "শিক্ষার্থী খুঁজে পাওয়া যায়নি।" };
    }

    const sessions = meta.sessions || [];
    const currentSession = sessions.find((s: any) => s.is_current) || null;

    // Locate ACTIVE enrollment in current session (metadata or SQL table)
    let activeEnrollment: any = currentSession
      ? (meta.enrollments || []).find(
          (e: any) =>
            e.student_id === studentId &&
            e.session_id === currentSession.id &&
            String(e.status || "").toUpperCase() === "ACTIVE",
        ) || null
      : null;

    if (!activeEnrollment && currentSession) {
      try {
        const { data: sqlEnr } = await adminClient
          .from("student_enrollments")
          .select("*")
          .eq("madrasa_id", madrasaId)
          .eq("student_id", studentId)
          .eq("session_id", currentSession.id)
          .eq("status", "ACTIVE")
          .maybeSingle();
        if (sqlEnr) {
          activeEnrollment = sqlEnr;
        }
      } catch {
        // Ignore if student_enrollments table does not exist
      }
    }

    // Resolve target roll (auto next free roll when empty)
    let effectiveRoll = String(input?.targetRoll || "").trim();
    if (!effectiveRoll && targetClass?.id) {
      const { nextRoll } = await getNextClassRoll(targetClass.id);
      effectiveRoll = nextRoll;
    }

    const rollAvailability =
      targetClass?.id && effectiveRoll
        ? await checkRollAvailability(targetClass.id, effectiveRoll, studentId)
        : { available: true };

    const validation = validateSameSessionTransfer({
      currentSession,
      activeEnrollment,
      currentClassId: studentRow.class_id,
      targetClass: targetClass ? { id: targetClass.id, name: targetClass.name } : null,
      targetRoll: effectiveRoll,
      rollAvailability,
    });

    if (!validation.ok) {
      return { error: validation.error };
    }

    const fromClassId = activeEnrollment.class_id || studentRow.class_id || null;
    const fromRoll = activeEnrollment.roll_number || studentRow.roll_number || null;
    const joinedCls: any = Array.isArray(studentRow.classes)
      ? studentRow.classes[0]
      : studentRow.classes;
    let fromClassName =
      activeEnrollment.class_name ||
      joinedCls?.name ||
      meta.student_profiles?.[studentId]?.class_name ||
      "";
    if (!fromClassName && fromClassId) {
      const { data: prevCls } = await adminClient
        .from("classes")
        .select("name")
        .eq("id", fromClassId)
        .eq("madrasa_id", madrasaId)
        .maybeSingle();
      fromClassName = prevCls?.name || "";
    }
    if (!fromClassName) fromClassName = "অনির্ধারিত";

    // 1. Update live student row in `students` table (clear stale section from previous class, fail-soft)
    let { error: updErr } = await adminClient
      .from("students")
      .update({
        class_id: targetClass!.id,
        roll_number: effectiveRoll,
        section_id: null,
        section: null,
      })
      .eq("id", studentId)
      .eq("madrasa_id", madrasaId);

    if (updErr && isMissingStudentSectionColumnError(updErr)) {
      const retry = await adminClient
        .from("students")
        .update({
          class_id: targetClass!.id,
          roll_number: effectiveRoll,
        })
        .eq("id", studentId)
        .eq("madrasa_id", madrasaId);
      updErr = retry.error;
    }

    if (updErr) {
      return { error: updErr.message || "শিক্ষার্থীর জামাত আপডেট করা যায়নি।" };
    }

    // 2. Update extended student profile in metadata
    if (!meta.student_profiles) meta.student_profiles = {};
    const existingProfile = meta.student_profiles[studentId] || {};
    meta.student_profiles[studentId] = {
      ...existingProfile,
      class_id: targetClass!.id,
      class_name: targetClass!.name,
      roll_number: effectiveRoll,
      section_id: undefined,
      section: undefined,
      updated_at: new Date().toISOString(),
    };

    // 3. Synchronize current-session enrollment in place (same code path as updateStudent;
    //    never closes or creates a second enrollment)
    await syncCurrentSessionEnrollment({
      adminClient,
      meta,
      madrasaId,
      studentId,
      sessionId: currentSession!.id,
      classId: targetClass!.id,
      className: targetClass!.name,
      rollNumber: effectiveRoll,
      enrollmentStatus: "ACTIVE",
      sqlStatus: "ACTIVE",
      createIfMissing: false,
    });

    // 4. Append transfer history record (newest first, capped at 500)
    const transfer = buildClassTransferRecord({
      id: `trf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      studentId,
      sessionId: currentSession!.id,
      sessionName: currentSession!.name,
      fromClassId,
      fromClassName,
      toClassId: targetClass!.id,
      toClassName: targetClass!.name,
      fromRoll,
      toRoll: effectiveRoll,
      effectiveDate,
      reason,
      actorId: String(userId),
      actorName: guard.actorName || guard.actorEmail || undefined,
    });

    (meta as any).class_transfers = appendClassTransferWithCap(
      (meta as any).class_transfers,
      transfer,
      MAX_CLASS_TRANSFERS,
    );

    await saveMadrasaMetadata(madrasaId, meta);

    // 5. Audit & activity logs
    const studentFullName =
      `${studentRow.first_name || ""} ${studentRow.last_name || ""}`.trim() ||
      "শিক্ষার্থী";
    try {
      const { logAuditEvent } = await import("@/lib/audit-log");
      await logAuditEvent({
        madrasaId,
        actorId: String(userId),
        actorEmail: guard.actorEmail || null,
        module: "students",
        action: "STUDENT_CLASS_TRANSFERRED",
        entityType: "student",
        entityId: studentId,
        entityLabel: studentFullName,
        summary: `শিক্ষার্থীর জামাত পরিবর্তন: ${studentFullName} (${fromClassName} → ${targetClass!.name}, রোল: ${fromRoll || "-"} → ${effectiveRoll})${reason ? ` — কারণ: ${reason}` : ""}`,
        oldValue: {
          class_id: fromClassId,
          class_name: fromClassName,
          roll_number: fromRoll,
        },
        newValue: {
          class_id: targetClass!.id,
          class_name: targetClass!.name,
          roll_number: effectiveRoll,
          session_id: currentSession!.id,
          effective_date: effectiveDate,
          reason: reason || null,
        },
        severity: "INFO",
      });

      const { recordActivityLog } = await import("@/app/actions/activity-logs");
      await recordActivityLog({
        action_type: "UPDATE",
        module: "STUDENTS",
        title: "শিক্ষার্থীর জামাত পরিবর্তন সম্পন্ন",
        description: `${studentFullName}-কে ${fromClassName} থেকে ${targetClass!.name}-এ স্থানান্তর করা হয়েছে (নতুন রোল: ${effectiveRoll})${reason ? `। কারণ: ${reason}` : ""}`,
        entity_id: studentId,
        entity_type: "student",
        link: `/dashboard/students/${studentId}`,
        severity: "INFO",
      });
    } catch (logErr) {
      console.warn("Class transfer audit log warning:", logErr);
    }

    revalidatePath("/dashboard/students");
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/classes");
    revalidatePath("/dashboard/attendance/students");
    revalidatePath("/portal", "layout");
    revalidatePath("/teacher-portal", "layout");

    return { success: true, transfer };
  } catch (err: any) {
    console.error("transferStudentClass error:", err);
    return {
      error: err?.message || "জামাত পরিবর্তন সম্পন্ন করা যায়নি।",
    };
  }
}


