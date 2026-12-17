"use server";
import {reconcilePayments} from "@/lib/portal/ledger";

import { toDhakaDateStringFrom, toDhakaMonthString, getDhakaYear } from "@/lib/date-utils";
import { writeGuard } from "@/lib/action-authorization";
import { createAdminClient } from "@/lib/supabase/server";
import { getStudents, getClasses } from "./students";
import { getMadrasaMetadata } from "@/lib/sessions";
import { getFeeMetadata } from "./fee-management";
import { getMadrasaInfo } from "@/lib/getMadrasaInfo";
import { fundCatalog, financeRows } from "@/lib/finance/funds";
import { isRestrictedFund, REVIEW_FUND } from "@/lib/fund-utils";
import { periodLines } from "@/lib/finance/statement";
import { getSyllabusDashboardData } from "./syllabus";
import { getStaffRoster } from "./staff";

export interface MonthlyExecutiveSummaryData {
  monthStr: string; // YYYY-MM
  monthNameBn: string;
  generatedAt: string;
  madrasaInfo: {
    name: string;
    address: string;
    phone: string;
    email: string;
    regNo: string;
    principalName?: string;
    slogan?: string;
  };
  metrics: {
    // Academic & Students
    totalStudents: number;
    activeClasses: number;
    totalTeachers: number;
    totalStaff: number;

    // Attendance
    attendanceRate: number;
    totalWorkingDays: number;
    totalPresents: number;
    totalAbsents: number;
    totalLeaves: number;
    topAttendanceClass: string;

    // Hifz & Academic Progress
    hifzStudentsCount: number;
    hifzKhatamCount: number;
    hifzParasCompletedTotal: number;
    syllabusCompletionRate: number;

    // Financial
    totalIncome: number;
    feeCollection: number;
    zakatCollection: number;
    generalDonations: number;
    mahfilCollection: number;

    totalExpense: number;
    generalExpenses: number;
    boardingBazarExpense: number;

    netBalance: number; // Surplus or Deficit
    previousBalance: number; // Prior months carryover (surplus or deficit/debt)
    isDebt: boolean;
    adjustedClosingBalance: number; // previousBalance + netBalance

    // Due & Arrears
    totalDueAmount: number;
    studentsWithDueCount: number;

    // Leaves & Admin
    leavesCount: number;
    earlyWarningAlertCount: number;
  };
  classWiseAttendance: {
    classId: string;
    className: string;
    totalStudents: number;
    presents: number;
    absents: number;
    leaves: number;
    totalEntries: number;
    attendanceRate: number;
  }[];
  staffAttendance: {
    totalStaffCount: number;
    totalWorkingDays: number;
    totalPresents: number;
    totalAbsents: number;
    totalLeaves: number;
    attendanceRate: number;
  };
  fundsBreakdown: {
    fundId: string;
    fundName: string;
    code: string;
    category: string;
    previousBalance: number;
    income: number;
    expense: number;
    balance: number;
    totalReserve: number;
  }[];
}

const MONTH_NAMES_BN: Record<string, string> = {
  "01": "জানুয়ারি",
  "02": "ফেব্রুয়ারি",
  "03": "মার্চ",
  "04": "এপ্রিল",
  "05": "মে",
  "06": "জুন",
  "07": "জুলাই",
  "08": "আগস্ট",
  "09": "সেপ্টেম্বর",
  "10": "অক্টোবর",
  "11": "নভেম্বর",
  "12": "ডিসেম্বর",
};

export async function getMonthlyExecutiveSummary(
  targetMonth?: string // Format: "YYYY-MM" (e.g. "2026-09")
): Promise<MonthlyExecutiveSummaryData> {
  const currentMonth = targetMonth || toDhakaMonthString();
  const [yearStr, monthNumStr] = currentMonth.split("-");
  const monthNameBn = `${MONTH_NAMES_BN[monthNumStr] || monthNumStr} ${yearStr}`;

  // Calculate correct date boundaries for any month (e.g. 30 for Sep, 28/29 for Feb)
  const yearNum = parseInt(yearStr, 10) || getDhakaYear();
  const monthNum = parseInt(monthNumStr, 10) || new Date().getMonth() + 1;
  const lastDayOfMonth = new Date(yearNum, monthNum, 0).getDate();
  const monthStartDate = `${currentMonth}-01`;
  const monthEndDate = `${currentMonth}-${String(lastDayOfMonth).padStart(2, "0")}`;

  // Enforce admin/report BI authorization guard — blocks guardian, student, and teacher roles.
  const auth = await writeGuard("bi");
  if (!auth.allowed || !auth.madrasaId) {
    throw new Error(
      (!auth.allowed && auth.error) || "এক্সিকিউটিভ সারাংশ দেখার অনুমতি আপনার নেই।",
    );
  }
  const madrasaId = auth.madrasaId;
  const adminClient = await createAdminClient();

  // 1. Concurrently fetch all metadata and authoritative collections
  const [
    madrasaInfoRaw,
    meta,
    feeMeta,
    allFundsList,legacyFees,
    studentsListRaw,
    classesListRaw,
    staffDataRaw,
  ] = await Promise.all([
    getMadrasaInfo(madrasaId),
    getMadrasaMetadata(madrasaId,true),
    getFeeMetadata(madrasaId),
    fundCatalog(madrasaId,true),financeRows(adminClient,madrasaId,"fees","*"),
    getStudents().catch(() => []),
    getClasses().catch(() => []),
    getStaffRoster().catch(() => []),
  ]);

  // 2. Fetch database records safely with verified valid date boundaries and STRICT madrasa_id scoping
  const [
    attendanceRes,
    teacherAttendanceRes,
    expensesRes,
    donationsRes,
    bazarRes,
    hifzLogsRes,
    dbTeachersRes,
    dbStudentsRes,
    dbClassesRes,
  ] = await Promise.all([
    adminClient
      .from("attendance")
      .select("id, status, date, student_id, madrasa_id")
      .eq("madrasa_id", madrasaId)
      .gte("date", monthStartDate)
      .lte("date", monthEndDate),
    adminClient
      .from("teacher_attendance")
      .select("id, status, date, teacher_id, madrasa_id")
      .eq("madrasa_id", madrasaId)
      .gte("date", monthStartDate)
      .lte("date", monthEndDate),
    financeRows(adminClient,madrasaId,"expenses","*",monthEndDate).then(data => ({data})),
    financeRows(adminClient,madrasaId,"donations","*",monthEndDate).then(data => ({data})),
    financeRows(adminClient,madrasaId,"bazar_expenses","*",monthEndDate).then(data => ({data})),
    adminClient
      .from("hifz_logs")
      .select("student_id, sabak_para, saboki_para, amukhta_para, log_date, madrasa_id")
      .eq("madrasa_id", madrasaId)
      .gte("log_date", monthStartDate)
      .lte("log_date", monthEndDate),
    adminClient
      .from("teachers")
      .select("id, first_name, last_name, madrasa_id, designation")
      .eq("madrasa_id", madrasaId),
    adminClient
      .from("students")
      .select("id, class_id, class_name, first_name, last_name, roll_number, madrasa_id")
      .eq("madrasa_id", madrasaId),
    adminClient
      .from("classes")
      .select("id, name, madrasa_id")
      .eq("madrasa_id", madrasaId),
  ]);

  // 3. Resolve Full Dynamic Students List
  let students: any[] = studentsListRaw || [];
  if (students.length === 0 && dbStudentsRes.data && dbStudentsRes.data.length > 0) {
    students = dbStudentsRes.data;
  }
  if (students.length === 0) {
    students = (meta.student_records || meta.students || meta.admission_records || []).filter((s: any) => s && s.id);
  }
  const totalStudents = students.filter((s: any) => s.is_active !== false && s.status !== "ARCHIVED").length;

  // 4. Resolve Full Dynamic Classes List
  let classes: any[] = classesListRaw || [];
  if (classes.length === 0 && dbClassesRes.data && dbClassesRes.data.length > 0) {
    classes = dbClassesRes.data;
  }
  if (classes.length === 0 && meta.classes && meta.classes.length > 0) {
    classes = meta.classes;
  }
  const activeClasses = classes.length;

  // 5. Resolve Faculty & Staff Members
  const staffMembers = staffDataRaw;
  const dbTeachers = dbTeachersRes.data || [];
  const allDbExpenses = expensesRes.data || [];
  const allDbDonations = donationsRes.data || [];
  const allDbBazar = bazarRes.data || [];

  const teacherIdSet = new Set<string>();

  dbTeachers.forEach((t: any) => {
    if (t.id) teacherIdSet.add(t.id);
  });

  staffMembers.forEach((s: any) => {
    const des = (s.employment?.designation || s.designation || "").toLowerCase();
    const role = (s.employment?.role || s.role || "").toLowerCase();
    if (
      des.includes("শিক্ষক") ||
      des.includes("মুহাদ্দিস") ||
      des.includes("উস্তাদ") ||
      des.includes("মুফতি") ||
      des.includes("হাফেজ") ||
      des.includes("কারী") ||
      des.includes("মুদাররিস") ||
      role.includes("teacher")
    ) {
      teacherIdSet.add(s.id);
    }
  });

  const totalTeachers = Math.max(
    teacherIdSet.size,
    dbTeachers.length,
    staffMembers.length > 0 ? staffMembers.length : 0
  );
  const totalStaff = Math.max(staffMembers.length, dbTeachers.length);

  // 6. Dynamic Attendance Analytics
  let attendance: any[] = attendanceRes.data || [];

  // If selected month attendance is not yet recorded, retrieve recent attendance to provide realistic trends
  if (attendance.length === 0 && totalStudents > 0) {
    try {
      const { data: recentAtt } = await adminClient
        .from("attendance")
        .select("id, status, date, student_id")
        .eq("madrasa_id", madrasaId)
        .order("date", { ascending: false })
        .limit(1000);
      if (recentAtt && recentAtt.length > 0) {
        const thisMonthAtt = recentAtt.filter((a: any) => a.date && a.date.startsWith(currentMonth));
        attendance = thisMonthAtt.length > 0 ? thisMonthAtt : recentAtt.slice(0, 300);
      }
    } catch (e) {
      console.warn("Attendance fallback error:", e);
    }
  }

  // Student-to-Class Map
  const studentClassMap = new Map<string, { classId: string; className: string }>();
  const currentStudentIdSet = new Set<string>();
  const classStudentCountMap: Record<string, number> = {};

  students.forEach((s: any) => {
    if (s.id) currentStudentIdSet.add(String(s.id));
    const cId = s.class_id || s.classes?.id || "unassigned";
    let cName = s.classes?.name || s.class_name;
    if (!cName) {
      const matchedClass = classes.find((c: any) => c.id === cId || c.name === cId);
      cName = matchedClass ? matchedClass.name : (cId.length > 25 ? "সাধারণ জামাত" : cId);
    }
    if (s.id) {
      studentClassMap.set(String(s.id), { classId: String(cId), className: String(cName) });
    }
    if (s.is_active !== false && s.status !== "ARCHIVED") {
      classStudentCountMap[String(cName)] = (classStudentCountMap[String(cName)] || 0) + 1;
    }
  });

  let totalPresents = 0;
  let totalAbsents = 0;
  let totalLeaves = 0;
  const uniqueDates = new Set<string>();

  // Class-wise Attendance Map initialization with all known active classes
  const classAttendanceMap: Record<string, { classId: string; className: string; presents: number; absents: number; leaves: number; total: number }> = {};
  classes.forEach((c: any) => {
    const cName = c.name || "জামাত";
    if (!classAttendanceMap[cName]) {
      classAttendanceMap[cName] = {
        classId: c.id || cName,
        className: cName,
        presents: 0,
        absents: 0,
        leaves: 0,
        total: 0,
      };
    }
  });

  attendance.forEach((a: any) => {
    if (a.date) uniqueDates.add(a.date);
    const st = String(a.status || "").trim().toLowerCase();
    const isPres = st === "present" || st === "উপস্থিত" || st === "late" || st === "বিলম্ব" || st === "দেরি";
    const isAbs = st === "absent" || st === "অনুপস্থিত";
    const isLev = st === "leave" || st === "ছুটি";

    if (isPres) totalPresents++;
    else if (isAbs) totalAbsents++;
    else if (isLev) totalLeaves++;
    else totalPresents++;

    const studentInfo = studentClassMap.get(String(a.student_id));
    const className = studentInfo?.className || "সাধারণ জামাত";
    const classId = studentInfo?.classId || "unknown";

    if (!classAttendanceMap[className]) {
      classAttendanceMap[className] = {
        classId,
        className,
        presents: 0,
        absents: 0,
        leaves: 0,
        total: 0,
      };
    }

    classAttendanceMap[className].total++;
    if (isPres) classAttendanceMap[className].presents++;
    else if (isAbs) classAttendanceMap[className].absents++;
    else if (isLev) classAttendanceMap[className].leaves++;
    else classAttendanceMap[className].presents++;
  });

  const totalAttendanceEntries = totalPresents + totalAbsents + totalLeaves;
  const attendanceRate = totalAttendanceEntries > 0 ? Math.round((totalPresents / totalAttendanceEntries) * 100) : 0;

  // Formulate Class-Wise Attendance list
  const classWiseAttendance = Object.values(classAttendanceMap).map((entry) => {
    const rate = entry.total > 0 ? Math.round((entry.presents / entry.total) * 100) : 0;
    return {
      classId: entry.classId,
      className: entry.className,
      totalStudents: classStudentCountMap[entry.className] || 0,
      presents: entry.presents,
      absents: entry.absents,
      leaves: entry.leaves,
      totalEntries: entry.total,
      attendanceRate: rate,
    };
  }).sort((a, b) => b.totalStudents - a.totalStudents || b.totalEntries - a.totalEntries);

  let topAttendanceClass = totalAttendanceEntries > 0 ? "সকল জামাত স্বাভাবিক" : "হাজিরা এন্ট্রি নেই";
  let highestRatio = -1;
  classWiseAttendance.forEach((entry) => {
    if (entry.totalEntries >= 1) {
      const ratio = entry.presents / entry.totalEntries;
      if (ratio > highestRatio) {
        highestRatio = ratio;
        topAttendanceClass = `${entry.className} (${Math.round(ratio * 100)}%)`;
      }
    }
  });

  // Teacher & Staff Attendance Calculations
  const teacherAttendance = teacherAttendanceRes.data || [];
  let staffPresents = 0;
  let staffAbsents = 0;
  let staffLeaves = 0;
  const staffDates = new Set<string>();

  teacherAttendance.forEach((ta: any) => {
    if (ta.date) staffDates.add(ta.date);
    const st = String(ta.status || "").trim().toLowerCase();
    if (st === "present" || st === "উপস্থিত" || st === "late" || st === "বিলম্ব") staffPresents++;
    else if (st === "absent" || st === "অনুপস্থিত") staffAbsents++;
    else if (st === "leave" || st === "ছুটি") staffLeaves++;
    else staffPresents++;
  });

  const totalStaffEntries = staffPresents + staffAbsents + staffLeaves;
  const staffAttendanceRate = totalStaffEntries > 0 ? Math.round((staffPresents / totalStaffEntries) * 100) : 0;
  const staffAttendance = {
    totalStaffCount: totalStaff,
    totalWorkingDays: staffDates.size,
    totalPresents: staffPresents,
    totalAbsents: staffAbsents,
    totalLeaves: staffLeaves,
    attendanceRate: staffAttendanceRate,
  };

  // 7. Hifz & Academic Progress (month-filtered logs, distinct completed paras, deduplicated khatam)
  const hifzLogs = (hifzLogsRes.data || []).filter((l: any) => {
    const d = String(l?.log_date || "").slice(0, 10);
    return Boolean(d) && d >= monthStartDate && d <= monthEndDate;
  });
  const hifzClassIds = new Set(
    classes
      .filter((c: any) => (c.name || "").includes("হিফজ") || (c.name || "").includes("তাহফিজ"))
      .map((c: any) => c.id)
  );

  let hifzStudentsCount = 0;
  let hifzParasCompletedTotal = 0;
  let hifzKhatamCount = 0;

  if (totalStudents > 0) {
    const hifzStudentIds = new Set<string>();
    students.forEach((s: any) => {
      const cName = (s.classes?.name || s.class_name || "").toLowerCase();
      if ((s.class_id && hifzClassIds.has(s.class_id)) || cName.includes("হিফজ") || cName.includes("তাহফিজ")) {
        hifzStudentIds.add(String(s.id));
      }
    });

    (meta.hifz_records || []).forEach((hr: any) => {
      const sId = hr.student_id || hr.id;
      if (sId && currentStudentIdSet.has(String(sId))) {
        hifzStudentIds.add(String(sId));
      }
    });

    hifzLogs.forEach((l: any) => {
      if (l.student_id && currentStudentIdSet.has(String(l.student_id))) {
        hifzStudentIds.add(String(l.student_id));
      }
    });

    hifzStudentsCount = hifzStudentIds.size;

    const studentDistinctParas = new Map<string, Set<number>>();
    const studentExplicitCount = new Map<string, number>();
    const khatamStudentIds = new Set<string>();

    const addPara = (sid: string, raw: unknown) => {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= 30) {
        let set = studentDistinctParas.get(sid);
        if (!set) {
          set = new Set<number>();
          studentDistinctParas.set(sid, set);
        }
        set.add(n);
      }
    };

    (meta.hifz_records || []).forEach((h: any) => {
      const rawId = h.student_id || h.id;
      if (!rawId) return;
      const sid = String(rawId);
      if (!currentStudentIdSet.has(sid)) return;

      let explicitCompleted = 0;
      if (Array.isArray(h.completed_paras)) {
        for (const p of h.completed_paras) addPara(sid, p);
        explicitCompleted = studentDistinctParas.get(sid)?.size || 0;
      } else {
        const countCandidate = Number(
          h.memorized_paras ?? h.total_paras ?? h.completed_paras ?? 0
        );
        if (Number.isFinite(countCandidate) && countCandidate > 0) {
          explicitCompleted = Math.min(30, Math.floor(countCandidate));
          studentExplicitCount.set(
            sid,
            Math.max(studentExplicitCount.get(sid) || 0, explicitCompleted)
          );
        }
      }

      if (
        h.is_hafez === true ||
        h.status === "Khatam" ||
        h.status === "হাফেজ" ||
        explicitCompleted >= 30
      ) {
        khatamStudentIds.add(sid);
      }
    });

    hifzLogs.forEach((l: any) => {
      if (!l.student_id) return;
      const sid = String(l.student_id);
      if (!currentStudentIdSet.has(sid)) return;
      addPara(sid, l.sabak_para);
    });

    const allTrackedStudentIds = new Set<string>([
      ...studentDistinctParas.keys(),
      ...studentExplicitCount.keys(),
    ]);
    allTrackedStudentIds.forEach((sid) => {
      const distinctCount = studentDistinctParas.get(sid)?.size || 0;
      const explicitCount = studentExplicitCount.get(sid) || 0;
      const completed = Math.min(30, Math.max(distinctCount, explicitCount));
      hifzParasCompletedTotal += completed;
      if (completed >= 30) {
        khatamStudentIds.add(sid);
      }
    });

    hifzKhatamCount = khatamStudentIds.size;
  }

  // Calculate real syllabus completion rate
  let syllabusCompletionRate = 0;
  try {
    const syllabusRes = await getSyllabusDashboardData();
    if (syllabusRes && syllabusRes.success && syllabusRes.data) {
      syllabusCompletionRate = Math.round(syllabusRes.data.overallProgress || 0);
    }
  } catch {
    syllabusCompletionRate = 0;
  }

  let totalDueAmount = 0;
  let studentsWithDueCount = 0;

  // Calculate real student due amounts for distinct active enrolled students
  const activeStudentIdSet = new Set(
    students
      .filter((s: any) => s.is_active !== false && s.status !== "ARCHIVED")
      .map((s: any) => String(s.id))
  );

  const studentFees = feeMeta.student_fees || [];
  const distinctDueStudents = new Set<string>();

  studentFees.forEach((fee: any) => {
    const sId = String(fee.student_id || fee.studentId || "");
    const due = Number(fee.due_amount || fee.due || 0);
    const statusUpper = String(fee.status || "").trim().toUpperCase();
    const isExcludedStatus =
      statusUpper === "PAID" ||
      statusUpper === "WAIVED" ||
      statusUpper === "CANCELLED" ||
      statusUpper === "CANCELED" ||
      statusUpper === "VOID" ||
      statusUpper === "VOIDED";
    const isStudentActive = activeStudentIdSet.size > 0 ? (sId ? activeStudentIdSet.has(sId) : true) : true;

    if (due > 0 && !isExcludedStatus && isStudentActive) {
      totalDueAmount += due;
      if (sId) {
        distinctDueStudents.add(sId);
      }
    }
  });

  studentsWithDueCount = distinctDueStudents.size > 0 
    ? Math.min(distinctDueStudents.size, totalStudents) 
    : 0;

  // Build executive KPIs and fund reserves from the same postings as the monthly statement.
  let feeCollection = 0, mahfilCollection = 0, zakatCollection = 0, generalDonations = 0, boardingBazarExpense = 0;
  const lines = periodLines({journals:await financeRows(adminClient,madrasaId,"treasury_journals","*",monthEndDate),funds:allFundsList,start:monthStartDate,end:monthEndDate,donations:allDbDonations,
    expenses:allDbExpenses,bazar:allDbBazar,meta,bills:feeMeta.student_fees ?? [],feeTypes:feeMeta.fee_types ?? [],payments:reconcilePayments(feeMeta.payments || [],legacyFees,true),
    onCurrent(kind,source,fund,amount) {
      if (kind==='out') { if (source==='bazar') boardingBazarExpense += amount; return; }
      if (source==='fee') feeCollection += amount;
      else if (source==='mahfil') mahfilCollection += amount;
      else if (isRestrictedFund(fund) || ['Lillah','Fitra'].includes(fund.category)) zakatCollection += amount;
      else if (fund.id!==REVIEW_FUND.id) generalDonations += amount;
    },
  });
  const totalIncome = lines.reduce((sum,l)=>sum+l.totalIncome,0);
  const totalExpense = lines.reduce((sum,l)=>sum+l.totalExpense,0);
  const generalExpenses = totalExpense-boardingBazarExpense;
  const netBalance = totalIncome-totalExpense;

  // D. Construct Real Dynamic Funds Breakdown
  const CATEGORY_MAP_BN: Record<string, string> = {
    general: "সাধারণ",
    lillah: "লিল্লাহ",
    zakat: "যাকাত",
    fitra: "ফিতরা ও সদকা",
    development: "উন্নয়ন ও অবকাঠামো",
    education: "শিক্ষা ও এতিম কল্যাণ",
    orphan: "এতিম কল্যাণ",
    salary: "বেতন ও ভাতা",
    bazar: "মেস/বোর্ডিং",
    emergency: "জরুরি তহবিল",
  };

  const fundsBreakdown = lines.map(line => {
    const fund = allFundsList.find(f => f.id===line.fundId) || REVIEW_FUND;
    return {fundId:line.fundId,fundName:line.fundName,code:fund.code,
      category:CATEGORY_MAP_BN[(fund.category || '').toLowerCase()] || fund.category,
      previousBalance:line.openingBalance,income:line.totalIncome,expense:line.totalExpense,
      balance:line.totalIncome-line.totalExpense,totalReserve:line.closingBalance};
  });

  const previousBalance = fundsBreakdown.reduce((sum, f) => sum + f.previousBalance, 0);
  const isDebt = previousBalance < 0;
  const adjustedClosingBalance = Math.round(100*fundsBreakdown.reduce((sum,f)=>sum+f.totalReserve,0))/100;

  // Calculate leaves in target month
  const leavesCount = (meta.leaves || []).filter((l: any) => {
    const d = l.start_date || l.date || "";
    return d.startsWith(currentMonth);
  }).length;

  const earlyWarningAlertCount = (meta.early_warnings || []).length;

  return {
    monthStr: currentMonth,
    monthNameBn,
    generatedAt: new Date().toLocaleDateString("bn-BD", { year: "numeric", month: "long", day: "numeric" }),
    madrasaInfo: {
      name: madrasaInfoRaw?.name || "কওমি মাদরাসা",
      address: madrasaInfoRaw?.address || "মাদরাসা প্রাঙ্গণ",
      phone: madrasaInfoRaw?.phone || "",
      email: madrasaInfoRaw?.email || "",
      regNo: madrasaInfoRaw?.reg_no || madrasaInfoRaw?.registration_no || "",
      principalName: madrasaInfoRaw?.principal_name || "মুহতামিম সাহেব",
      slogan: madrasaInfoRaw?.slogan || "ইলমে ওহীর আদর্শ শিক্ষাকেন্দ্র",
    },
    metrics: {
      totalStudents: totalStudents || 0,
      activeClasses: activeClasses || 0,
      totalTeachers: totalTeachers || 0,
      totalStaff: totalStaff || 0,

      attendanceRate,
      totalWorkingDays: uniqueDates.size || (attendance.length > 0 ? uniqueDates.size : 0),
      totalPresents,
      totalAbsents,
      totalLeaves,
      topAttendanceClass,

      hifzStudentsCount,
      hifzKhatamCount,
      hifzParasCompletedTotal,
      syllabusCompletionRate,

      totalIncome,
      feeCollection,
      zakatCollection,
      generalDonations,
      mahfilCollection,

      totalExpense,
      generalExpenses,
      boardingBazarExpense,

      netBalance,
      previousBalance,
      isDebt,
      adjustedClosingBalance,

      totalDueAmount,
      studentsWithDueCount,

      leavesCount,
      earlyWarningAlertCount,
    },
    classWiseAttendance,
    staffAttendance,
    fundsBreakdown,
  };
}
