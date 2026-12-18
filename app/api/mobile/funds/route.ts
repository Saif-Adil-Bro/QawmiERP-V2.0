import type { NextRequest } from "next/server";
import { readMobileFunds, validateFundChange } from "@/lib/finance/mobile-catalog";
import { createMobileTableHandlers } from "@/lib/mobile-api";

export const dynamic = "force-dynamic";

const { POST } = createMobileTableHandlers({
  table: "zakat_funds",
  module: "zakat",
  writeModule: "financeManage",
  createPermissions: ["finance.manage"],
  select: "*",
  beforeWrite:validateFundChange,
  searchColumns: ["name", "category", "description"],
  filterColumns: ["category"],
  defaultSort: "created_at",
  requiredFields: ["name","code"],
});

export const GET = (req:NextRequest) => readMobileFunds(req);
export { POST };
