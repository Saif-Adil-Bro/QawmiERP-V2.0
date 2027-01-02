import { createMobileMetadataHandlers } from "@/lib/mobile-api";
import { resolvePortalLinkedStudentIds } from "@/lib/mobile-hr-guard";
import {
  formatCertificateNumber,
  nextCertificateSerial,
} from "@/lib/certificates";

export const dynamic = "force-dynamic";

const { GET, POST } = createMobileMetadataHandlers({
  // Web certificates live under meta.certificates in merged madrasa metadata
  // (app/actions/certificates.ts). The old "issued_certificates" key was
  // mobile-only, so web-issued certificates never reached the app.
  storeKey: "certificates",
  module: "certificates",
  idPrefix: "cert",
  // Portal READ only, limited to linked children / own roster. Writes stay portal-closed.
  portalRead: { resolveStudentIds: resolvePortalLinkedStudentIds, studentField: "student_id" },
  searchFields: ["certificate_number", "certificate_type_title", "type"],
  requiredFields: ["student_id", "type"],
  // Portal readers (guardian/teacher) only see issued certificates,
  // matching web getStudentCertificates; admin sees every status.
  filterRow: (row: any, ctx: any) =>
    !ctx.isPortalUser || !row?.status || ["ISSUED", "REISSUED"].includes(row.status),
  presentRow: (row: any) => ({
    ...row,
    // Flat aliases the app also understands; web shape stays intact.
    student_name: row?.student_name || row?.snapshot?.student_name || undefined,
    certificate_no: row?.certificate_no || row?.certificate_number || undefined,
    type: row?.type || row?.certificate_type_title || undefined,
  }),
  beforeCreate: async ({ body, items, store }) => {
    // Mobile-created certificates join the same per-certificate serial
    // series as web: next = max(existing, stored counter) + 1, never
    // derived from the student ID and never reusing an issued number.
    const prefix = store.certificate_prefix || "CERT";
    const serial = nextCertificateSerial(items, store.certificate_counter, prefix);
    store.certificate_counter = serial;
    return {
      item: {
        ...body,
        certificate_number: formatCertificateNumber(prefix, "", serial),
        certificate_type_title: body.certificate_type_title || body.type,
        status: body.status || "ISSUED",
        issue_date: body.issue_date || new Date().toISOString().slice(0, 10),
      },
    };
  },
});

export { GET, POST };
