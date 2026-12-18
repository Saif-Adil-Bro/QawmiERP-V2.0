import { logAuditEvent } from "@/lib/audit-log";
import { zakatCreatePermissions } from "@/lib/finance/access";
import { mobileDonation } from "@/lib/finance/mobile-donors";
import { syncMobilePostingGl, validateMobilePosting } from "@/lib/finance/mobile-posting";
import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const syncDonationCreateGl = syncMobilePostingGl("deposit", "create");

const { GET, POST } = createMobileTableHandlers({
  allowPortalRead: false,
  table: "donations",
  afterCreate: async (row, ctx, db) => {
    const glOk = await syncDonationCreateGl(row, ctx, db);
    const auditOk = (
      await logAuditEvent({
        madrasaId: ctx.madrasaId,
        actorId: ctx.userId,
        module: "zakat",
        action: "DONATION_RECEIPT_CREATED",
        entityType: "donation",
        entityId: row.id,
        entityLabel: row.receipt_no,
        summary: `দান-রসিদ তৈরি: ${row.receipt_no || row.id}`,
        metadata: { channel: "mobile", gl_synced: glOk },
      })
    ).success;
    return glOk && auditOk;
  },
  presentRow: mobileDonation,
  beforeWrite: validateMobilePosting("deposit"),
  module: "zakatRead",
  writeModule: "zakat",
  createPermissions: zakatCreatePermissions,
  select:
    "id,madrasa_id,donor_id,member_id,receipt_no,amount,donation_type,donation_date,fund_id,fund_name,status,voided_at,created_at,notes,donors(id,name,madrasa_id)",
  searchColumns: ["receipt_no"],
  filterColumns: ["donor_id", "member_id", "fund_id", "donation_date"],
  defaultSort: "donation_date",
  requiredFields: ["fund_id", "amount"],
});

export { GET, POST };

