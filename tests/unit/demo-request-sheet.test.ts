import { describe, expect, it } from "vitest";
import {
  buildDemoRequestSheetRow,
  DEMO_REQUESTS_SHEET_HEADERS,
  DEMO_REQUESTS_SHEET_TITLE,
} from "@/lib/google-sheets";
import { evaluateSpecialHostRequest } from "@/lib/subdomain";

describe("demo request sheet", () => {
  it("uses its own tab with 8 headers", () => {
    expect(DEMO_REQUESTS_SHEET_TITLE).toBe("DemoRequests");
    expect(DEMO_REQUESTS_SHEET_HEADERS).toHaveLength(8);
  });
  it("maps a request into the row order", () => {
    const row = buildDemoRequestSheetRow({
      submittedAt: new Date("2027-01-01T00:00:00Z"),
      madrasaName: "টেস্ট মাদ্রাসা",
      contactPerson: "টেস্ট ব্যক্তি",
      phone: "01600989555",
      email: "a@example.com",
      studentCount: "১০০–৩০০",
      message: "ডেমো দেখতে চাই",
    });
    expect(row[1]).toBe("টেস্ট মাদ্রাসা");
    expect(row[3]).toBe("01600989555");
    expect(row[7]).toBe("qawmierp.shop demo form");
  });
  it("allows only /api/demo-request on the signup host", () => {
    expect(
      evaluateSpecialHostRequest({
        host: "signup.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/api/demo-request",
      }).action
    ).toBe("pass");
    expect(
      evaluateSpecialHostRequest({
        host: "signup.qawmierp.shop",
        baseDomain: "qawmierp.shop",
        pathname: "/api/mobile/students",
      }).action
    ).toBe("not-found-api");
  });
});
