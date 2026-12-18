import { logAuditEvent } from "@/lib/audit-log";
import { zakatCreatePermissions } from "@/lib/finance/access";
import { createMobileTableHandlers } from "@/lib/mobile-api";
import { mobileDonor, validateMobileDonorWrite } from "@/lib/finance/mobile-donors";

export const dynamic = "force-dynamic";

export const { GET, POST } = createMobileTableHandlers({
  table: "donors",
  module: "zakatRead",
  writeModule: "zakat",
  createPermissions: zakatCreatePermissions,
  beforeWrite: validateMobileDonorWrite,
  afterCreate: async (row, ctx) => {
    return (
      await logAuditEvent({
        madrasaId: ctx.madrasaId,
        actorId: ctx.userId,
        module: "zakat",
        action: "DONOR_CREATED",
        entityType: "donor",
        entityId: row.id,
        entityLabel: row.name,
        summary: `দাতা নিবন্ধন: ${row.name || row.id}`,
        metadata: { channel: "mobile" },
      })
    ).success;
  },
  presentRow: mobileDonor,
  select: "id,name,phone,address,donor_type,created_at",
  allowPortalRead: false,
  searchColumns: ["name"],
  filterColumns: ["donor_type"],
  defaultSort: "created_at",
  requiredFields: ["name"],
});

