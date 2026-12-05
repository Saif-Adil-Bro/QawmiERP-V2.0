/**
 * Shared sequential document numbering utilities.
 *
 * Director's rule:
 *   Every user-visible document number is a sequential serial:
 *   prefix + zero-padded counter starting at 1 (e.g. 00001),
 *   next = highest existing number in that series + 1.
 *   No random numbers, no UUID/timestamp fragments, and no artificial starting floor.
 *   Existing documents are never renumbered.
 */

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Formats a positive integer sequence with a minimum zero-padding width.
 * Numbers larger than `10^minDigits - 1` grow naturally without truncation.
 */
export function formatSequentialNo(
  prefix: string,
  seq: number,
  minDigits = 5,
): string {
  const safeSeq = Math.max(1, Math.floor(Number(seq) || 1));
  return `${prefix}${String(safeSeq).padStart(minDigits, "0")}`;
}

/**
 * Extracts the highest positive numeric suffix matching `^<prefix>(\d+)$` (case-insensitive)
 * across an existing list of document numbers.
 */
export function maxSerialForPrefix(
  prefix: string,
  existingValues: Array<string | null | undefined>,
): number {
  const pattern = new RegExp(`^${escapeRegex(prefix)}(\\d+)$`, "i");
  let max = 0;
  for (const raw of existingValues) {
    if (!raw) continue;
    const match = String(raw).trim().match(pattern);
    if (!match) continue;
    const digits = match[1];
    // Legacy 8-char UUID slices (`id.slice(0, 8)`) that happened to be all decimal digits
    // without a leading zero (e.g. `POS-99887766`) are not sequential serials.
    if (digits.length >= 8 && !digits.startsWith("0")) continue;
    const n = Number.parseInt(digits, 10);
    if (Number.isSafeInteger(n) && n > max) {
      max = n;
    }
  }
  return max;
}

/**
 * Computes the next sequential document number from stored counters, existing
 * matching serials, and an optional existing-record count (so legacy records
 * numbered with hex fragments before sequential cutover still advance the offset).
 */
export function computeNextSerial(
  prefix: string,
  existingValues: Array<string | null | undefined>,
  options?: {
    storedCounter?: number | null;
    minExistingCount?: number | null;
    minDigits?: number;
  },
): { number: string; nextCounter: number; floor: number } {
  const minDigits = options?.minDigits ?? 5;
  const parsedMax = maxSerialForPrefix(prefix, existingValues);
  const stored = Math.max(0, Math.floor(Number(options?.storedCounter ?? 0) || 0));
  const count = Math.max(0, Math.floor(Number(options?.minExistingCount ?? 0) || 0));
  const floor = Math.max(parsedMax, stored, count);
  const nextCounter = floor + 1;
  return {
    number: formatSequentialNo(prefix, nextCounter, minDigits),
    nextCounter,
    floor,
  };
}

// Per-tenant/series in-process async mutex to serialize concurrent document creates
// within a Node server instance so two parallel requests cannot observe the same floor.
const tenantLocks = new Map<string, Promise<unknown>>();

export async function withTenantSerialLock<T>(
  lockKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = tenantLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate);
  tenantLocks.set(lockKey, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (tenantLocks.get(lockKey) === chained) {
      tenantLocks.delete(lockKey);
    }
  }
}

/**
 * Allocates the next sequential counter for a tenant/series using the Postgres
 * row-locked RPC `allocate_tenant_document_serial` (`madrasas ... FOR UPDATE`)
 * when available, falling back cleanly to `localFloor + 1` in environments where
 * the optional RPC has not been applied yet (e.g. unit tests).
 */
export async function allocateLockedTenantSerial(params: {
  adminClient?: { rpc?: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data?: any; error?: any }> } | null;
  madrasaId: string;
  series: string;
  prefix: string;
  localFloor: number;
  minDigits?: number;
}): Promise<{ number: string; nextCounter: number }> {
  const minDigits = params.minDigits ?? 5;
  const safeFloor = Math.max(0, Math.floor(Number(params.localFloor) || 0));
  let nextCounter = safeFloor + 1;

  if (params.adminClient && typeof params.adminClient.rpc === "function") {
    try {
      const { data, error } = await params.adminClient.rpc(
        "allocate_tenant_document_serial",
        {
          p_tenant: params.madrasaId,
          p_series: params.series,
          p_min_floor: safeFloor,
        },
      );
      if (!error && data !== null && data !== undefined) {
        const numeric = Number(data);
        if (Number.isSafeInteger(numeric) && numeric >= nextCounter) {
          nextCounter = numeric;
        }
      }
    } catch {
      // Fallback to local floor + 1 when RPC is absent in pre-migration or unit-test mocks
    }
  }

  return {
    number: formatSequentialNo(params.prefix, nextCounter, minDigits),
    nextCounter,
  };
}
