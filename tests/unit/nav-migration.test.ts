import { describe, it, expect } from "vitest";
import {
  INITIAL_NAV_BLOCKS,
  INITIAL_NAV_GROUPS,
  SerializedNavGroupBlock,
  SerializedNavItemBlock,
  sanitizeNavGroups,
} from "@/components/mode/defaultNavData";

describe("Navigation Group Organization & Legacy Migration", () => {
  it("contains the 4 organized settings & portal groups in INITIAL_NAV_GROUPS", () => {
    const ids = INITIAL_NAV_GROUPS.map((g) => g.id);
    expect(ids).toContain("portals");
    expect(ids).toContain("settings_general");
    expect(ids).toContain("security_audit");
    expect(ids).toContain("automation_hub");
    expect(ids).not.toContain("system");
  });

  it("auto-migrates legacy 'system' group into the 4 new groups and standalone items while preserving hidden states", () => {
    const legacySaved = [
      {
        id: "students",
        title: "শিক্ষার্থী ব্যবস্থাপনা",
        iconName: "Users",
        items: [
          {
            id: "student_list",
            name: "শিক্ষার্থী তালিকা ও প্রোফাইল",
            href: "/dashboard/students",
            iconName: "Users",
          },
        ],
      },
      {
        id: "system",
        title: "সিস্টেম ও পোর্টাল",
        iconName: "Settings",
        items: [
          {
            id: "portal_teacher",
            name: "শিক্ষক পোর্টাল (Teacher)",
            href: "/teacher-portal",
            iconName: "GraduationCap",
            hidden: true,
          },
          {
            id: "system_settings",
            name: "মাদ্রাসা সেটিংস",
            href: "/dashboard/settings",
            iconName: "Settings",
            hidden: false,
          },
        ],
      },
    ];

    const migrated = sanitizeNavGroups(legacySaved);
    const blockIds = migrated.map((b) => b.id);

    expect(blockIds).not.toContain("system");
    expect(blockIds).toContain("portals");
    expect(blockIds).toContain("settings_general");
    expect(blockIds).toContain("security_audit");
    expect(blockIds).toContain("automation_hub");

    const portals = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "portals"
    );
    const teacherPortal = portals?.items.find((i) => i.id === "portal_teacher");
    expect(teacherPortal?.hidden).toBe(true);

    const general = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "settings_general"
    );
    expect(general?.items.some((i) => i.href === "/dashboard/settings/payment-gateway")).toBe(true);
    expect(general?.items.some((i) => i.href === "/dashboard/settings/widgets")).toBe(false);

    const widgetsStandalone = migrated.find(
      (b): b is SerializedNavItemBlock =>
        b.kind === "item" && b.href === "/dashboard/settings/widgets"
    );
    expect(widgetsStandalone).toBeDefined();
  });

  it("matches the director's exact 31-block sequence (15 standalone items + 16 groups with 62 items = 77 entries)", () => {
    expect(INITIAL_NAV_BLOCKS).toHaveLength(31);

    const expectedSequence: Array<
      | { kind: "item"; id: string; href: string }
      | { kind: "group"; id: string; count: number }
    > = [
      { kind: "item", id: "dashboard", href: "/dashboard" },
      { kind: "group", id: "students", count: 7 },
      { kind: "item", id: "student_health", href: "/dashboard/students/health" },
      { kind: "group", id: "staff", count: 2 },
      { kind: "group", id: "academic", count: 8 },
      { kind: "item", id: "darul_ifta", href: "/dashboard/ifta" },
      { kind: "item", id: "routine_live", href: "/dashboard/academic/routine/live" },
      { kind: "group", id: "hifz", count: 1 },
      { kind: "group", id: "attendance", count: 4 },
      { kind: "item", id: "attendance_gate", href: "/dashboard/attendance/gate" },
      { kind: "item", id: "amal_tracker", href: "/dashboard/academic/amal-tracker" },
      { kind: "group", id: "exams", count: 3 },
      { kind: "item", id: "certificates", href: "/dashboard/academic/certificates" },
      { kind: "item", id: "verification", href: "/dashboard/academic/verification" },
      { kind: "group", id: "finance", count: 9 },
      { kind: "group", id: "fundraising", count: 8 },
      { kind: "item", id: "boarding", href: "/dashboard/boarding" },
      { kind: "group", id: "admin_assets", count: 3 },
      { kind: "item", id: "inventory_shop", href: "/dashboard/inventory/shop" },
      { kind: "group", id: "communication", count: 5 },
      { kind: "group", id: "print_hub", count: 1 },
      { kind: "item", id: "system_committees", href: "/dashboard/committees" },
      { kind: "item", id: "system_users", href: "/dashboard/users" },
      { kind: "group", id: "portals", count: 2 },
      { kind: "group", id: "settings_general", count: 2 },
      { kind: "item", id: "system_widgets", href: "/dashboard/settings/widgets" },
      { kind: "group", id: "security_audit", count: 3 },
      { kind: "item", id: "system_approvals", href: "/dashboard/approvals" },
      { kind: "group", id: "automation_hub", count: 2 },
      { kind: "group", id: "analytics_bi", count: 2 },
      { kind: "item", id: "system_backup", href: "/dashboard/settings/backup" },
    ];

    let standaloneCount = 0;
    let groupCount = 0;
    let groupItemCount = 0;
    const allHrefs: string[] = [];

    INITIAL_NAV_BLOCKS.forEach((block, index) => {
      const expected = expectedSequence[index];
      expect(block.kind).toBe(expected.kind);
      expect(block.id.trim()).toBe(expected.id.trim());

      if (block.kind === "item" && expected.kind === "item") {
        expect(block.href).toBe(expected.href);
        standaloneCount += 1;
        allHrefs.push(block.href);
      } else if (block.kind === "group" && expected.kind === "group") {
        expect(block.items).toHaveLength(expected.count);
        groupCount += 1;
        groupItemCount += block.items.length;
        block.items.forEach((it) => allHrefs.push(it.href));
      }
    });

    expect(standaloneCount).toBe(15);
    expect(groupCount).toBe(16);
    expect(groupItemCount).toBe(62);
    expect(standaloneCount + groupItemCount).toBe(77);
    expect(allHrefs).not.toContain("/dashboard/ai-assistant");
  });

  it("promotes the 14 newly-standalone items out of legacy saved groups while preserving hidden states and idempotency", () => {
    const legacySavedWithMovedItemsInOldGroups = [
      {
        id: "students",
        title: "শিক্ষার্থী ব্যবস্থাপনা",
        iconName: "Users",
        items: [
          {
            id: "student_list",
            name: "শিক্ষার্থী তালিকা ও প্রোফাইল",
            href: "/dashboard/students",
            iconName: "Users",
          },
          {
            id: "student_health",
            name: "অসুস্থ শিক্ষার্থী ও স্বাস্থ্যসেবা",
            href: "/dashboard/students/health",
            iconName: "HeartHandshake",
            hidden: true,
          },
        ],
      },
      {
        id: "academic",
        title: "একাডেমিক ও পাঠদান",
        iconName: "BookOpen",
        items: [
          {
            id: "academic_sessions",
            name: "শিক্ষাবর্ষ ও সেশন",
            href: "/dashboard/academic/sessions",
            iconName: "CalendarDays",
          },
          {
            id: "darul_ifta",
            name: "দারুল ইফতা (ফতোয়া)",
            href: "/dashboard/ifta",
            iconName: "Scale",
            hidden: true,
          },
        ],
      },
    ];

    const migrated = sanitizeNavGroups(legacySavedWithMovedItemsInOldGroups);
    expect(migrated).toHaveLength(31);

    const studentsGroup = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "students"
    );
    expect(studentsGroup?.items.some((i) => i.href === "/dashboard/students/health")).toBe(false);

    const healthStandalone = migrated[2];
    expect(healthStandalone.kind).toBe("item");
    if (healthStandalone.kind === "item") {
      expect(healthStandalone.href).toBe("/dashboard/students/health");
      expect(healthStandalone.hidden).toBe(true);
      expect(healthStandalone.badge).toBe("স্বাস্থ্য");
    }

    const iftaStandalone = migrated[5];
    expect(iftaStandalone.kind).toBe("item");
    if (iftaStandalone.kind === "item") {
      expect(iftaStandalone.href).toBe("/dashboard/ifta");
      expect(iftaStandalone.hidden).toBe(true);
    }

    // Re-sanitizing an already-migrated 31-block array is idempotent
    const resanitized = sanitizeNavGroups(migrated);
    expect(resanitized.map((b) => `${b.kind}:${b.id}`)).toEqual(
      migrated.map((b) => `${b.kind}:${b.id}`)
    );
  });
});
