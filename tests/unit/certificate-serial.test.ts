import { describe, it, expect } from "vitest";
import {
  formatCertificateNumber,
  nextCertificateSerial,
  parseCertificateSerial,
} from "@/lib/certificates";

describe("certificate serial (per-certificate sequential, never student-derived)", () => {
  it("fresh tenant starts at CERT-00001 regardless of student code", () => {
    const serial = nextCertificateSerial([], 0, "CERT");
    expect(serial).toBe(1);
    expect(formatCertificateNumber("CERT", "48", serial, "480001")).toBe("CERT-00001");
  });

  it("same student, two certificates: different sequential numbers", () => {
    const issued: Array<{ certificate_number: string }> = [];
    let counter = 0;
    for (let i = 0; i < 2; i++) {
      counter = nextCertificateSerial(issued, counter, "CERT");
      issued.push({
        certificate_number: formatCertificateNumber("CERT", "48", counter, "480001"),
      });
    }
    expect(issued.map((c) => c.certificate_number)).toEqual(["CERT-00001", "CERT-00002"]);
  });

  it("legacy duplicate CERT-480001 rows raise the floor; next is max+1, legacy untouched", () => {
    const legacy = [
      { certificate_number: "CERT-480001" },
      { certificate_number: "CERT-480001" },
    ];
    const serial = nextCertificateSerial(legacy, 2, "CERT");
    expect(serial).toBe(480002);
    expect(formatCertificateNumber("CERT", "", serial)).toBe("CERT-480002");
    expect(legacy.map((c) => c.certificate_number)).toEqual(["CERT-480001", "CERT-480001"]);
  });

  it("stored counter ahead of existing rows prevents reuse of deleted/voided numbers", () => {
    expect(nextCertificateSerial([{ certificate_number: "CERT-00003" }], 9, "CERT")).toBe(10);
  });

  it("parses trailing serial for same prefix only", () => {
    expect(parseCertificateSerial("CERT-2026-000125", "CERT")).toBe(125);
    expect(parseCertificateSerial("cert-00007", "CERT")).toBe(7);
    expect(parseCertificateSerial("SONOD-00007", "CERT")).toBeNull();
    expect(parseCertificateSerial("", "CERT")).toBeNull();
    expect(parseCertificateSerial(undefined, "CERT")).toBeNull();
  });
});
