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

  it("matches the director's exact F95 (amended) + F168 31-block sequence (15 standalone items + 16 groups with 64 items = 79 entries)", () => {
    expect(INITIAL_NAV_BLOCKS).toHaveLength(31);

    const expectedSequence: Array<
      | { kind: "item"; id: string; href: string }
      | { kind: "group"; id: string; count: number }
    > = [
      { kind: "item", id: "dashboard", href: "/dashboard" },
      { kind: "group", id: "students", count: 6 },
      { kind: "item", id: "student_health", href: "/dashboard/students/health" },
      { kind: "item", id: "alumni", href: "/dashboard/alumni" },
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
      { kind: "group", id: "finance", count: 9 },
      { kind: "group", id: "fundraising", count: 8 },
      { kind: "item", id: "boarding", href: "/dashboard/boarding" },
      { kind: "group", id: "admin_assets", count: 3 },
      { kind: "item", id: "inventory_shop", href: "/dashboard/inventory/shop" },
      { kind: "group", id: "communication", count: 6 },
      { kind: "group", id: "print_hub", count: 1 },
      { kind: "item", id: "system_committees", href: "/dashboard/committees" },
      { kind: "item", id: "system_users", href: "/dashboard/users" },
      { kind: "group", id: "portals", count: 2 },
      { kind: "group", id: "settings_general", count: 2 },
      { kind: "item", id: "system_website", href: "/dashboard/settings/website" },
      { kind: "item", id: "system_widgets", href: "/dashboard/settings/widgets" },
      { kind: "group", id: "security_audit", count: 5 },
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
    expect(groupItemCount).toBe(64);
    expect(standaloneCount + groupItemCount).toBe(79);
    expect(new Set(allHrefs).size).toBe(79);
    expect(allHrefs).toContain("/dashboard/communication/messages");
    expect(allHrefs).not.toContain("/dashboard/ai-assistant");

    const websiteBlock = INITIAL_NAV_BLOCKS[25];
    expect(websiteBlock.kind).toBe("item");
    if (websiteBlock.kind === "item") {
      expect(websiteBlock.id).toBe("system_website");
      expect(websiteBlock.name).toBe("ওয়েবসাইট");
      expect(websiteBlock.href).toBe("/dashboard/settings/website");
      expect(websiteBlock.iconName).toBe("Globe");
      expect(websiteBlock.permission).toBe("settings.view");
      expect(websiteBlock.roles).toEqual(["super_admin", "muhtamim", "naib_muhtamim", "admin"]);
      expect(websiteBlock.keywords).toEqual([
        "website",
        "ওয়েবসাইট",
        "public site",
        "slug",
        "সাবডোমেইন",
      ]);
    }

    const securityGroup = INITIAL_NAV_BLOCKS[27];
    expect(securityGroup.kind).toBe("group");
    if (securityGroup.kind === "group") {
      expect(securityGroup.items.map((it) => it.id)).toEqual([
        "verification",
        "system_approvals",
        "system_security",
        "system_audit_logs",
        "system_data_governance",
      ]);
    }
  });

  it("migrates pre-F92 group-only navs by promoting standalone items (including alumni) and moving verification + approvals into security_audit", () => {
    const legacySavedGroupOnly = [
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
            iconName: "Stethoscope",
            hidden: true,
          },
          {
            id: "alumni",
            name: "ফারিগীন ও অ্যালামনাই",
            href: "/dashboard/alumni",
            iconName: "UserCheck",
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
            id: "sessions",
            name: "শিক্ষাবর্ষ ও সেশন (Sessions)",
            href: "/dashboard/academic/sessions",
            iconName: "CalendarDays",
          },
          {
            id: "darul_ifta",
            name: "দারুল ইফতা (ফতোয়া)",
            href: "/dashboard/ifta",
            iconName: "BookOpen",
            hidden: true,
          },
        ],
      },
      {
        id: "exams",
        title: "পরীক্ষা ও মূল্যায়ন",
        iconName: "Award",
        items: [
          {
            id: "exams_list",
            name: "পরীক্ষা ও ফলাফল তালিকা",
            href: "/dashboard/exams",
            iconName: "Award",
          },
          {
            id: "verification",
            name: "অনলাইন যাচাইকরণ ও সিকিউরিটি লগ",
            href: "/dashboard/academic/verification",
            iconName: "ShieldCheck",
            hidden: true,
          },
        ],
      },
      {
        id: "portals",
        title: "পোর্টাল ও অনুমোদন",
        iconName: "GraduationCap",
        items: [
          {
            id: "portal_teacher",
            name: "শিক্ষক পোর্টাল (Teacher)",
            href: "/teacher-portal",
            iconName: "GraduationCap",
          },
          {
            id: "system_approvals",
            name: "অনুমোদন ওয়ার্কফ্লো সেন্টার",
            href: "/dashboard/approvals",
            iconName: "CheckCircle2",
            hidden: true,
          },
        ],
      },
      {
        id: "security_audit",
        title: "নিরাপত্তা ও অডিট",
        iconName: "Lock",
        items: [
          {
            id: "system_security",
            name: "সিকিউরিটি, সেশন ও 2FA",
            href: "/dashboard/settings/security",
            iconName: "Lock",
          },
          {
            id: "system_audit_logs",
            name: "সিস্টেম অডিট লগ",
            href: "/dashboard/settings/audit-logs",
            iconName: "FileSearch",
          },
          {
            id: "system_data_governance",
            name: "ডাটা লক ও গভর্ন্যান্স",
            href: "/dashboard/settings/data-governance",
            iconName: "ShieldAlert",
          },
        ],
      },
    ];

    const migrated = sanitizeNavGroups(legacySavedGroupOnly);
    expect(migrated).toHaveLength(31);

    const studentsGroup = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "students"
    );
    expect(studentsGroup?.items.some((i) => i.href === "/dashboard/students/health")).toBe(false);
    expect(studentsGroup?.items.some((i) => i.href === "/dashboard/alumni")).toBe(false);
    expect(studentsGroup?.items).toHaveLength(6);

    const healthStandalone = migrated[2];
    expect(healthStandalone.kind).toBe("item");
    if (healthStandalone.kind === "item") {
      expect(healthStandalone.href).toBe("/dashboard/students/health");
      expect(healthStandalone.hidden).toBe(true);
      expect(healthStandalone.badge).toBe("স্বাস্থ্য");
    }

    const alumniStandalone = migrated[3];
    expect(alumniStandalone.kind).toBe("item");
    if (alumniStandalone.kind === "item") {
      expect(alumniStandalone.href).toBe("/dashboard/alumni");
      expect(alumniStandalone.hidden).toBe(true);
    }

    const iftaStandalone = migrated[6];
    expect(iftaStandalone.kind).toBe("item");
    if (iftaStandalone.kind === "item") {
      expect(iftaStandalone.href).toBe("/dashboard/ifta");
      expect(iftaStandalone.hidden).toBe(true);
    }

    const examsGroup = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "exams"
    );
    expect(examsGroup?.items.some((i) => i.href === "/dashboard/academic/verification")).toBe(false);

    const portalsGroup = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "portals"
    );
    expect(portalsGroup?.items.some((i) => i.href === "/dashboard/approvals")).toBe(false);

    const securityGroup = migrated.find(
      (b): b is SerializedNavGroupBlock => b.kind === "group" && b.id === "security_audit"
    );
    expect(securityGroup?.items.map((i) => i.id)).toEqual([
      "verification",
      "system_approvals",
      "system_security",
      "system_audit_logs",
      "system_data_governance",
    ]);
    expect(securityGroup?.items[0].hidden).toBe(true);
    expect(securityGroup?.items[1].hidden).toBe(true);

    // Standalone website item is auto-inserted right after settings_general and before system_widgets
    const settingsIdx = migrated.findIndex(
      (b) => b.kind === "group" && b.id === "settings_general"
    );
    expect(settingsIdx).toBeGreaterThanOrEqual(0);
    const websiteBlock = migrated[settingsIdx + 1];
    expect(websiteBlock?.kind).toBe("item");
    if (websiteBlock?.kind === "item") {
      expect(websiteBlock.id).toBe("system_website");
      expect(websiteBlock.href).toBe("/dashboard/settings/website");
    }

    // Re-sanitizing an already-migrated 31-block array is idempotent
    const resanitized = sanitizeNavGroups(migrated);
    expect(resanitized.map((b) => `${b.kind}:${b.id}`)).toEqual(
      migrated.map((b) => `${b.kind}:${b.id}`)
    );
  });

  it("migrates F92 31-block saved navs by promoting alumni out of students and demoting verification + approvals into security_audit at positions 1 and 2", () => {
    // Reconstruct a realistic F92 31-block saved nav (with custom group rename + hidden flags)
    const f92Saved: any[] = [];
    for (const block of INITIAL_NAV_BLOCKS) {
      if (block.kind === "item" && (block.id === "alumni" || block.id === "system_website")) {
        // In F92, alumni lived inside students group and system_website did not exist yet
        continue;
      }
      if (block.kind === "group" && block.id === "students") {
        f92Saved.push({
          ...block,
          title: "আমার শিক্ষার্থী গ্রুপ",
          items: [
            ...block.items,
            {
              id: "alumni",
              name: "ফারিগীন ও অ্যালামনাই",
              href: "/dashboard/alumni",
              iconName: "UserCheck",
              hidden: true,
            },
          ],
        });
        continue;
      }
      if (block.kind === "item" && block.id === "certificates") {
        f92Saved.push({ ...block });
        // In F92, verification was standalone block #14 right after certificates
        f92Saved.push({
          kind: "item",
          id: "verification",
          name: "অনলাইন যাচাইকরণ ও সিকিউরিটি লগ",
          href: "/dashboard/academic/verification",
          iconName: "ShieldCheck",
          hidden: true,
        });
        continue;
      }
      if (block.kind === "group" && block.id === "security_audit") {
        // In F92, security_audit had only 3 items; approvals was standalone right after it
        f92Saved.push({
          ...block,
          items: block.items.filter(
            (it) => it.id !== "verification" && it.id !== "system_approvals"
          ),
        });
        f92Saved.push({
          kind: "item",
          id: "system_approvals",
          name: "অনুমোদন ওয়ার্কফ্লো সেন্টার",
          href: "/dashboard/approvals",
          iconName: "CheckCircle2",
          hidden: true,
        });
        continue;
      }
      f92Saved.push(JSON.parse(JSON.stringify(block)));
    }

    expect(f92Saved).toHaveLength(31);

    const migrated = sanitizeNavGroups(f92Saved);
    expect(migrated).toHaveLength(31);

    // Custom group rename preserved; alumni removed from students (7 -> 6)
    const studentsGroup = migrated[1];
    expect(studentsGroup.kind).toBe("group");
    if (studentsGroup.kind === "group") {
      expect(studentsGroup.title).toBe("আমার শিক্ষার্থী গ্রুপ");
      expect(studentsGroup.items).toHaveLength(6);
      expect(studentsGroup.items.some((i) => i.id === "alumni")).toBe(false);
    }

    // Alumni promoted to standalone block #4 (index 3) with hidden: true preserved
    const alumniStandalone = migrated[3];
    expect(alumniStandalone.kind).toBe("item");
    if (alumniStandalone.kind === "item") {
      expect(alumniStandalone.id).toBe("alumni");
      expect(alumniStandalone.href).toBe("/dashboard/alumni");
      expect(alumniStandalone.hidden).toBe(true);
    }

    // Neither verification nor system_approvals remain as standalone blocks
    expect(
      migrated.some(
        (b) => b.kind === "item" && (b.id === "verification" || b.id === "system_approvals")
      )
    ).toBe(false);

    // Standalone website item inserted right after settings_general (index 25) and before system_widgets (index 26)
    expect(migrated[24].kind).toBe("group");
    expect(migrated[24].id).toBe("settings_general");
    const websiteBlock = migrated[25];
    expect(websiteBlock.kind).toBe("item");
    if (websiteBlock.kind === "item") {
      expect(websiteBlock.id).toBe("system_website");
      expect(websiteBlock.name).toBe("ওয়েবসাইট");
      expect(websiteBlock.href).toBe("/dashboard/settings/website");
      expect(websiteBlock.iconName).toBe("Globe");
    }
    expect(migrated[26].kind).toBe("item");
    expect(migrated[26].id).toBe("system_widgets");

    // Security group now has 5 items with verification at #1 and system_approvals at #2, hidden states preserved
    const securityGroup = migrated[27];
    expect(securityGroup.kind).toBe("group");
    if (securityGroup.kind === "group") {
      expect(securityGroup.id).toBe("security_audit");
      expect(securityGroup.items.map((i) => i.id)).toEqual([
        "verification",
        "system_approvals",
        "system_security",
        "system_audit_logs",
        "system_data_governance",
      ]);
      expect(securityGroup.items[0].hidden).toBe(true);
      expect(securityGroup.items[0].badge).toBe("সিকিউরিটি");
      expect(securityGroup.items[1].hidden).toBe(true);
      expect(securityGroup.items[1].badge).toBe("ওয়ার্কফ্লো");
    }

    // Zero duplicate hrefs across all 79 entries
    const allHrefs = migrated.flatMap((b) =>
      b.kind === "item" ? [b.href] : b.items.map((it) => it.href)
    );
    expect(allHrefs).toHaveLength(79);
    expect(new Set(allHrefs).size).toBe(79);

    // Idempotent on second sanitize (e.g., customizer save-without-changes + reload)
    const secondPass = sanitizeNavGroups(migrated);
    expect(secondPass).toEqual(migrated);
  });
});
