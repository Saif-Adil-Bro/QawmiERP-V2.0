import { logAuditEvent } from "@/lib/audit-log";
import { zakatDeletePermissions, zakatEditPermissions } from "@/lib/finance/access";
import { createMobileTableItemHandlers } from "@/lib/mobile-api";
import { mobileDonor, validateMobileDonorWrite } from "@/lib/finance/mobile-donors";

export const dynamic = "force-dynamic";

const { GET, PATCH, PUT, DELETE } = createMobileTableItemHandlers({
  table: "donors",
  module: "zakatRead",
  writeModule: "zakatEdit",
  deleteModule: "zakatDelete",
  updatePermissions: zakatEditPermissions,
  deletePermissions: zakatDeletePermissions,
  beforeWrite: validateMobileDonorWrite,
  afterUpdate: async (row, ctx) => {
    return (
      await logAuditEvent({
        madrasaId: ctx.madrasaId,
        actorId: ctx.userId,
        module: "zakat",
        action: "DONOR_UPDATED",
        entityType: "donor",
        entityId: row.id,
        entityLabel: row.name,
        summary: `দাতার তথ্য হালনাগাদ: ${row.name || row.id}`,
        metadata: { channel: "mobile" },
      })
    ).success;
  },
  afterDelete: async (deleted, ctx) => {
    return (
      await logAuditEvent({
        madrasaId: ctx.madrasaId,
        actorId: ctx.userId,
        module: "zakat",
        action: "DONOR_DELETED",
        entityType: "donor",
        entityId: deleted.id,
        summary: `দাতা মুছে ফেলা হয়েছে: ${deleted.id}`,
        metadata: { channel: "mobile" },
        severity: "WARNING",
      })
    ).success;
  },
  allowPortalRead: false,
  presentRow: mobileDonor,
  detailSelect: "id,name,phone,address,donor_type,created_at",
});

export { GET, PATCH, PUT, DELETE };

