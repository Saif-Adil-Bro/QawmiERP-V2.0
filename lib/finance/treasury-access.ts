import { canManageFinance } from "./access";
import { writeGuard, type ModuleKey } from "@/lib/action-authorization";
import { createAdminClient } from "@/lib/supabase/admin";
// Internal only. No server action accepts a school or operator ID as authority.
export async function treasuryAccess(
  write: boolean | "manage" | "cashbookClose" = false,
) {
  const mod: ModuleKey =
    write === "manage"
      ? "financeManage"
      : write === "cashbookClose"
        ? "cashbookClose"
        : write === true
          ? "financeCreate"
          : "financeRead";
  const gate = await writeGuard(mod);
  if (!gate.allowed || !gate.madrasaId || !gate.userId)
    throw Error(
      write === "manage"
        ? "ফান্ড ও খাত পরিচালনার অনুমতি নেই।"
        : write === "cashbookClose"
          ? "ক্যাশবুক ক্লোজ বা বাতিল করার অনুমতি নেই।"
          : "এই হিসাব দেখার বা পরিবর্তনের অনুমতি নেই।",
    );
  if (
    write === "manage" &&
    !canManageFinance(
      gate.roles || [],
      gate.permissions || [],
      gate.deniedPermissions || [],
    )
  )
    throw Error("ফান্ড ও খাত পরিচালনার অনুমতি নেই।");
  return {
    tenant: gate.madrasaId,
    actor: gate.userId,
    gate,
    db: await createAdminClient(),
  };
}

