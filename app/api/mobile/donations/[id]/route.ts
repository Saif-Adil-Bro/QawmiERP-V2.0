import { logAuditEvent } from "@/lib/audit-log";
import { zakatDeletePermissions, zakatEditPermissions } from "@/lib/finance/access";
import { mobileDonation } from "@/lib/finance/mobile-donors";
import { syncMobilePostingGl, validateMobilePosting } from "@/lib/finance/mobile-posting";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const syncDonationUpdateGl = syncMobilePostingGl("deposit", "update");

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  allowPortalRead: false,
  table: "donations",
  presentRow: mobileDonation,
  beforeWrite: validateMobilePosting("deposit"),
  afterUpdate: async (row, ctx, db) => {
    const glOk = await syncDonationUpdateGl(row, ctx, db);
    const auditOk = (
      await logAuditEvent({
        madrasaId: ctx.madrasaId,
        actorId: ctx.userId,
        module: "zakat",
        action: "DONATION_RECEIPT_UPDATED",
        entityType: "donation",
        entityId: row.id,
        entityLabel: row.receipt_no,
        summary: `দান-রসিদ সংশোধন: ${row.receipt_no || row.id}`,
        metadata: { channel: "mobile", gl_synced: glOk, fund_id: row.fund_id, amount: row.amount },
      })
    ).success;
    return glOk && auditOk;
  },
  afterDelete: async (deleted, ctx) => {
    return (
      await logAuditEvent({
        madrasaId: ctx.madrasaId,
        actorId: ctx.userId,
        module: "zakat",
        action: "DONATION_RECEIPT_VOIDED",
        entityType: "donation",
        entityId: deleted.id,
        summary: `দান-রসিদ বাতিল: ${deleted.id}`,
        metadata: { channel: "mobile" },
        severity: "WARNING",
      })
    ).success;
  },
  module: "zakatRead",
  writeModule: "zakatEdit",
  deleteModule: "zakatDelete",
  updatePermissions: zakatEditPermissions,
  deletePermissions: zakatDeletePermissions,
  detailSelect:
    "id,madrasa_id,donor_id,member_id,receipt_no,amount,donation_type,donation_date,fund_id,fund_name,status,voided_at,created_at,notes,donors(id,name,madrasa_id)",
});

export { GET, PATCH, PUT, DELETE };

