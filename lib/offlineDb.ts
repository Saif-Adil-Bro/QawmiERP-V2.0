import {ownerKey,browserSession} from './offline-auth';
import type {PortalSnapshotData} from './portal/offline-snapshot';
import Dexie, { type Table } from "dexie";

export type OfflineEntity =
  | "students"
  | "teachers"
  | "classes"
  | "subjects"
  | "attendance"
  | "fees"
  | "feePayments"
  | "expenses"
  | "hifzProfiles"
  | "hifzWeeklySabina"
  | "hifzSpecialSabina"
  | "hifzLogs"
  | "kitabLogs"
  | "notices"
  | "exams"
  | "examResults"
  | "examSummaries"
  | "portalProfiles"
  | "routines"
  | "academicCalendar"
  | "homework";

export type SyncAction = "CREATE" | "UPDATE" | "DELETE";
export type SyncStatus = "pending" | "syncing" | "failed";

export interface SyncQueueItem {
  seq?: number;
  id: string;
  entity: OfflineEntity;
  action: SyncAction;
  payload: Record<string, unknown>;
  recordId?: string;
  endpoint?: string;
  timestamp: number;
  status: SyncStatus;
  retryCount: number;
  lastError?: string;
  leaseUntil?: number;
}

export interface OfflineOutboxItem {
  id: string;
  portal: "teacher" | "student" | "guardian";
  actionType:
    | "attendance"
    | "hifz"
    | "kitab"
    | "exam_marks"
    | "leave_request"
    | "feedback";
  endpoint: string;
  method: "POST" | "PATCH" | "PUT";
  payload: Record<string, unknown>;
  createdAt: number;
  status: SyncStatus;
  retryCount: number;
  lastError?: string;
  rejected?: "EXAM_LOCKED" | "HIFZ_REVIEW"; // Retain for the teacher to review; never automatically replay after an unlock.
  leaseUntil?: number;
}

export interface SyncMetaRecord {
  entity: OfflineEntity | string;
  lastSyncedAt: number;
  revision?: number;
  /** Server-issued ISO timestamp cursor (never client clock) for next delta pull. */
  serverCursor?: string;
  lastError?: string;
}

export interface OfflineRecord {
  id: string;
  _offlinePending?: boolean;
  _deleted?: boolean;
  updated_at?: string;
  [key: string]: unknown;
}

export class QawmiERPOfflineDB extends Dexie {
  students!: Table<OfflineRecord, string>;
  teachers!: Table<OfflineRecord, string>;
  classes!: Table<OfflineRecord, string>;
  subjects!: Table<OfflineRecord, string>;
  attendance!: Table<OfflineRecord, string>;
  fees!: Table<OfflineRecord, string>;
  feePayments!: Table<OfflineRecord, string>;
  expenses!: Table<OfflineRecord, string>;
  hifzProfiles!: Table<import("./hifz-utils").HifzProfile, string>;
  hifzWeeklySabina!: Table<import("./hifz-utils").WeeklySabina, string>;
  hifzSpecialSabina!: Table<import("./hifz-utils").SpecialSabina, string>;
  hifzLogs!: Table<OfflineRecord, string>;
  kitabLogs!: Table<OfflineRecord, string>;
  notices!: Table<OfflineRecord, string>;
  exams!: Table<OfflineRecord, string>;
  examResults!: Table<OfflineRecord, string>;
  examSummaries!: Table<OfflineRecord, string>;
  portalProfiles!: Table<OfflineRecord, string>;
  routines!: Table<OfflineRecord, string>;
  academicCalendar!: Table<OfflineRecord, string>;
  homework!: Table<OfflineRecord, string>;
  syncQueue!: Table<SyncQueueItem, string>;
  offlineOutbox!: Table<OfflineOutboxItem, string>;
  syncMeta!: Table<SyncMetaRecord, string>;

  // Includes child-scoped clinical notes/timeline. Never copy these into shared entity stores.
  portalSnapshots!: Table<
    {
      id: string;
      owner: string;
      studentId: string | null;
      syncedAt: number;
      etag?: string;
      data: PortalSnapshotData;
    },
    string
  >;
  constructor(name = "QawmiERPOfflineDB") {
    super(name);

    this.version(1).stores({
      students: "id, madrasa_id, class_id, student_id_code, status, updated_at",
      teachers: "id, madrasa_id, status, updated_at",
      classes: "id, madrasa_id, department, updated_at",
      subjects: "id, madrasa_id, class_id, updated_at",
      attendance: "id, student_id, date, status, class_id, updated_at",
      fees: "id, student_id, status, due_date, updated_at",
      feePayments: "id, student_id, payment_date, updated_at",
      expenses: "id, madrasa_id, category, date, updated_at",
      hifzLogs: "id, student_id, date, status, updated_at",
      kitabLogs: "id, student_id, date, updated_at",
      notices: "id, madrasa_id, created_at, updated_at",
      exams: "id, madrasa_id, session_id, updated_at",
      examResults: "id, exam_id, student_id, subject_id, updated_at",
      syncQueue: "id, entity, action, timestamp, status, retryCount, recordId",
      syncMeta: "entity, lastSyncedAt",
    });

    this.version(2).stores({
      students: "id, madrasa_id, class_id, student_id_code, status, updated_at",
      teachers: "id, madrasa_id, status, updated_at",
      classes: "id, madrasa_id, department, updated_at",
      subjects: "id, madrasa_id, class_id, updated_at",
      attendance: "id, student_id, date, status, class_id, updated_at",
      fees: "id, student_id, status, due_date, updated_at",
      feePayments: "id, student_id, payment_date, updated_at",
      expenses: "id, madrasa_id, category, date, updated_at",
      hifzLogs: "id, student_id, date, status, updated_at",
      kitabLogs: "id, student_id, date, updated_at",
      notices: "id, madrasa_id, created_at, updated_at",
      exams: "id, madrasa_id, session_id, updated_at",
      examResults: "id, exam_id, student_id, subject_id, updated_at",
      portalProfiles: "id, role, madrasa_id, updated_at",
      routines: "id, class_id, teacher_id, day_of_week, updated_at",
      academicCalendar: "id, madrasa_id, start_date, updated_at",
      homework: "id, class_id, subject_id, due_date, updated_at",
      syncQueue: "id, entity, action, timestamp, status, retryCount, recordId",
      offlineOutbox: "id, portal, actionType, createdAt, status, retryCount",
      syncMeta: "entity, lastSyncedAt",
    });

    this.version(3).stores({
      students: "id, madrasa_id, class_id, student_id_code, status, updated_at",
      teachers: "id, madrasa_id, status, updated_at",
      classes: "id, madrasa_id, department, updated_at",
      subjects: "id, madrasa_id, class_id, updated_at",
      attendance: "id, student_id, date, status, class_id, updated_at",
      fees: "id, student_id, status, due_date, updated_at",
      feePayments: "id, student_id, payment_date, updated_at",
      expenses: "id, madrasa_id, category, date, updated_at",
      hifzLogs: "id, student_id, date, status, updated_at",
      kitabLogs: "id, student_id, date, updated_at",
      notices: "id, madrasa_id, created_at, updated_at",
      exams: "id, madrasa_id, session_id, updated_at",
      examResults: "id, exam_id, student_id, subject_id, updated_at",
      examSummaries: "id, exam_id, student_id, updated_at",
      portalProfiles: "id, role, madrasa_id, updated_at",
      routines: "id, class_id, teacher_id, day_of_week, updated_at",
      academicCalendar: "id, madrasa_id, start_date, updated_at",
      homework: "id, class_id, subject_id, due_date, updated_at",
      syncQueue: "id, entity, action, timestamp, status, retryCount, recordId",
      offlineOutbox: "id, portal, actionType, createdAt, status, retryCount",
      syncMeta: "entity, lastSyncedAt",
    });
    this.version(4).stores({ portalSnapshots: "id, owner, studentId" });
    // Preserve every deployed v2–v4 database, including pending teachers' writes.
    this.version(5).stores({
      hifzProfiles: "student_id, madrasa_id, hifz_category, updated_at",
      hifzWeeklySabina: "id, madrasa_id, student_id, sabina_date",
      hifzSpecialSabina: "id, madrasa_id, status, start_date",
    });
  }

  get privateTables() {
    return [
      this.portalSnapshots,
      this.hifzProfiles,
      this.hifzWeeklySabina,
      this.hifzSpecialSabina,
    ];
  }
  get cachedTables() {
    return [
      this.students,
      this.teachers,
      this.classes,
      this.subjects,
      this.attendance,
      this.fees,
      this.feePayments,
      this.expenses,
      this.hifzLogs,
      this.kitabLogs,
      this.notices,
      this.exams,
      this.examResults,
      this.examSummaries,
      this.portalProfiles,
      this.routines,
      this.academicCalendar,
      this.homework,
      this.syncMeta,
      ...this.privateTables,
    ];
  }
  clearPrivatePortalData() {
    return this.transaction("rw", this.privateTables, () =>
      Promise.all(this.privateTables.map((t) => t.clear())),
    );
  }
  /** Clears all locally cached entity tables, syncMeta revisions/cursors, and private portal data. */
  clearCachedData() {
    return this.transaction("rw", this.cachedTables, () =>
      Promise.all(this.cachedTables.map((t) => t.clear())),
    );
  }
  /** Full wipe including pending queues (used when switching tenants on a shared device). */
  clearAllOfflineData() {
    const allTables = [...this.cachedTables, this.syncQueue, this.offlineOutbox];
    return this.transaction("rw", allTables, () =>
      Promise.all(allTables.map((t) => t.clear())),
    );
  }
  getEntityTable(entity: OfflineEntity): Table<OfflineRecord, string> {
    return this[entity] as Table<OfflineRecord, string>;
  }
}

// Never import the legacy, unowned database into a signed-in account. Record IDs (e.g.
// metadata IDs) need not be globally unique. Admin caches and portal outboxes are isolated too.
const databases = new Map<string,QawmiERPOfflineDB>();
export function getOfflineDb(owner = ownerKey(browserSession())):QawmiERPOfflineDB {
  if (typeof window === 'undefined') throw new Error('IndexedDB requires a browser');
  const name = `QawmiERP-scope-${owner || 'guest'}`;
  if (!databases.has(name)) databases.set(name,new QawmiERPOfflineDB(name));
  return databases.get(name)!;
}

export async function clearOfflineDataForOwners(
  owners: Iterable<string>,
  options?: { includeQueues?: boolean },
): Promise<void> {
  if (typeof window === "undefined" || typeof indexedDB === "undefined") return;
  const uniqueOwners = Array.from(
    new Set(
      Array.from(owners)
        .map((o) => String(o || "").trim())
        .filter(Boolean),
    ),
  );
  for (const owner of uniqueOwners) {
    try {
      const db = getOfflineDb(owner);
      if (options?.includeQueues) {
        await db.clearAllOfflineData();
      } else {
        await db.clearCachedData();
      }
    } catch {
      // Ignore unavailable IndexedDB in restricted contexts
    }
  }
}

export function generateOfflineId(prefix = "offline"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SNAPSHOT_STALE_WARNING_MS = 24 * 60 * 60 * 1000;

export function isOutboxItemExpired(
  item: Pick<OfflineOutboxItem, "createdAt"> | null | undefined,
  now = Date.now(),
): boolean {
  if (!item || !Number.isFinite(item.createdAt)) return false;
  return now - item.createdAt > OUTBOX_TTL_MS;
}

export async function pruneExpiredOutboxItems(
  db: Pick<QawmiERPOfflineDB, "offlineOutbox">,
  now = Date.now(),
): Promise<{ removedIds: string[]; removedCount: number }> {
  const all = await db.offlineOutbox.toArray();
  const expiredIds = all
    .filter((item) => isOutboxItemExpired(item, now))
    .map((item) => item.id);
  for (const id of expiredIds) {
    await db.offlineOutbox.delete(id);
  }
  return { removedIds: expiredIds, removedCount: expiredIds.length };
}

export async function deleteOutboxItem(
  db: Pick<QawmiERPOfflineDB, "offlineOutbox">,
  id: string,
): Promise<boolean> {
  if (!id) return false;
  await db.offlineOutbox.delete(id);
  return true;
}

export async function clearRejectedOutboxItems(
  db: Pick<QawmiERPOfflineDB, "offlineOutbox">,
): Promise<number> {
  const all = await db.offlineOutbox.toArray();
  const rejectedIds = all
    .filter((item) => Boolean(item.rejected) || item.status === "failed")
    .map((item) => item.id);
  for (const id of rejectedIds) {
    await db.offlineOutbox.delete(id);
  }
  return rejectedIds.length;
}

export function getSnapshotFreshness(
  syncedAt: number | null | undefined,
  now = Date.now(),
): { syncedAt: number | null; ageMs: number | null; isStale: boolean } {
  if (typeof syncedAt !== "number" || !Number.isFinite(syncedAt) || syncedAt <= 0) {
    return { syncedAt: null, ageMs: null, isStale: false };
  }
  const ageMs = Math.max(0, now - syncedAt);
  return {
    syncedAt,
    ageMs,
    isStale: ageMs > SNAPSHOT_STALE_WARNING_MS,
  };
}

