import { parseRoutineItem } from "../routine-helper";
import { extractHolidayRefId, stripHolidayRefTag } from "../holidays";
import { routineTeacherName } from "./snapshot-contract";

export const PORTAL_NOTICES_LIMIT = 50;
export const PORTAL_LOGS_LIMIT = 200;
export const PORTAL_ROUTINES_LIMIT = 150;

const NOTICE_ALLOWLIST_COLUMNS =
  "id,madrasa_id,title,content,target_audience,class_id,is_active,created_at";

// A complete snapshot must not silently stop at PostgREST's max_rows, or turn an error into [].
export async function rows(
  query: () => any,
  optionalTable = false,
  orderKey = "id",
  maxRows?: number,
): Promise<any[]> {
  const out: any[] = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await query()
      .order(orderKey)
      .range(start, start + 499);
    if (optionalTable && ["42P01", "PGRST205"].includes(error?.code) && !start)
      return [];
    if (error) throw new Error(error.message);
    out.push(...data);
    if (maxRows && maxRows > 0 && out.length >= maxRows) {
      return out.slice(0, maxRows);
    }
    if (data.length < 500) return out;
  }
}
export async function notices(
  db: any,
  tenant: string,
  audience: "Students" | "Teachers",
  classIds: string[],
  holidays: { id: string }[],
  limit = PORTAL_NOTICES_LIMIT,
) {
  const visible = new Set(holidays.map((h) => h.id));
  const cap = limit > 0 ? limit : PORTAL_NOTICES_LIMIT;
  const list = await rows(
    () => {
      const q = db
        .from("notices")
        .select(NOTICE_ALLOWLIST_COLUMNS)
        .eq("madrasa_id", tenant)
        .eq("is_active", true)
        .in("target_audience", ["All", audience])
        .order("created_at", { ascending: false });
      return classIds.length
        ? q.or(`class_id.is.null,class_id.in.(${classIds.join(",")})`)
        : q.is("class_id", null);
    },
    false,
    "id",
    cap,
  );
  return list
    .filter((n) => {
      const ref = extractHolidayRefId(n.content);
      return !ref || visible.has(ref);
    })
    .map((n) => {
      const content =
        typeof n.content === "string"
          ? stripHolidayRefTag(n.content)
          : n.content;
      return {
        id: n.id,
        madrasa_id: n.madrasa_id,
        title: n.title,
        content,
        target_audience: n.target_audience,
        class_id: n.class_id ?? null,
        is_active: n.is_active,
        created_at: n.created_at,
      };
    });
}
export async function routines(
  db: any,
  tenant: string,
  classIds: string[],
  teacherId?: string | string[],
  limit = PORTAL_ROUTINES_LIMIT,
) {
  if (!classIds.length) return [];
  const teacherIds = Array.isArray(teacherId)
    ? teacherId.filter(Boolean)
    : teacherId
      ? [teacherId]
      : [];
  const data = await rows(
    () => {
      const q = db
        .from("routines")
        .select(
          "*, classes(id,name), subjects(id,name), teachers(id,first_name,last_name,madrasa_id)",
        )
        .eq("madrasa_id", tenant)
        .in("class_id", classIds)
        .order("start_time");
      if (teacherIds.length === 1) return q.eq("teacher_id", teacherIds[0]);
      if (teacherIds.length > 1) return q.in("teacher_id", teacherIds);
      return q;
    },
    false,
    "id",
    limit > 0 ? limit : undefined,
  );
  return data.map((r) => {
    const item = parseRoutineItem(r);
    // Mobile contract: every slot carries its teacher's name (or null).
    // routineTeacherName also guards display_subtitle, which
    // parseRoutineItem fills from the same join without a tenant check.
    const teacherName = routineTeacherName(r, tenant);
    return {
      ...item,
      teacher_name: teacherName,
      display_subtitle: teacherName ?? "",
      class_name: r.classes?.name,
      subject_name: r.subjects?.name || item.display_title,
    };
  });
}
export async function childLogs(
  db: any,
  tenant: string,
  table: "attendance" | "hifz_logs" | "kitab_logs",
  ids: string[],
  date?: string,
  limit = PORTAL_LOGS_LIMIT,
) {
  if (!ids.length) return Promise.resolve([] as any[]);
  const key = table === "attendance" ? "date" : "log_date";
  const cap = date ? undefined : limit > 0 ? limit : PORTAL_LOGS_LIMIT;
  const logs: any[] = [];
  for (let pos = 0; pos < ids.length; pos += 80)
    logs.push(
      ...(await rows(
        () => {
          const q = db
            .from(table)
            .select(
              table === "attendance" ? "*" : "*, teachers(first_name,last_name)",
            )
            .eq("madrasa_id", tenant)
            .in("student_id", ids.slice(pos, pos + 80))
            .order(key, { ascending: false });
          return date ? q.eq(key, date) : q;
        },
        false,
        "id",
        cap,
      )),
    );
  const sorted = logs.sort(
    (a, b) =>
      String(b[key]).localeCompare(String(a[key])) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return cap ? sorted.slice(0, cap) : sorted;
}
