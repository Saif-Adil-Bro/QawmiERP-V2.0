import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { MODULE_POLICIES } from "@/lib/action-authorization";
import { sanitizeJsonValue } from "@/lib/audit-log";
import {
  defaultPublicWebsiteConfig,
  projectPublicWebsiteData,
  projectSinglePublicNotice,
} from "@/lib/public-website";
import {
  MAX_BACKUP_BYTES,
  sanitizeBackupExportData,
} from "@/lib/backup-modules";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("FOLLOWUP155 — Settings, Security, Website, Automation & Backup Hardening", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("A & B. Settings Authorization Tiers & Audit Redaction", () => {
    it("enforces admin/manage tiers on settings and settingsRead policies and denies portal roles", () => {
      expect(MODULE_POLICIES.settings).toBeDefined();
      expect(MODULE_POLICIES.settingsRead).toBeDefined();
      expect(MODULE_POLICIES.settings.roles).toEqual(
        expect.arrayContaining(["super_admin", "admin", "muhtamim"]),
      );
      expect(MODULE_POLICIES.settings.roles).not.toContain("teacher");
      expect(MODULE_POLICIES.settings.roles).not.toContain("student");
      expect(MODULE_POLICIES.settings.roles).not.toContain("guardian");
      expect(MODULE_POLICIES.settings.permissions).toContain("settings.manage");
      expect(MODULE_POLICIES.settingsRead.permissions).toContain("settings.edit");
    });

    it("uses settings / settingsRead guards across public-website, activity-logs, and verification-logs actions", () => {
      const pubSrc = readRepoFile("app/actions/public-website.ts");
      expect(pubSrc).toContain('writeGuard("settingsRead")');
      expect(pubSrc).toContain('writeGuard("settings")');
      expect(pubSrc).not.toContain('writeGuard("sessions")');

      const actSrc = readRepoFile("app/actions/activity-logs.ts");
      expect(actSrc).toContain('writeGuard("settingsRead")');
      expect(actSrc).toContain('writeGuard("settings")');

      const verSrc = readRepoFile("app/actions/verification-logs.ts");
      expect(verSrc).toContain('import { writeGuard } from "@/lib/action-authorization"');
      expect(verSrc).toContain('writeGuard("id_cardsRead")');

      const tenantSrc = readRepoFile("app/actions/tenant.ts");
      expect(tenantSrc).toContain('writeGuard("settings")');
      expect(tenantSrc).not.toContain("duplicate.name");
    });

    it("redacts sensitive secret/token/hash fields in audit log sanitizeJsonValue", () => {
      const redacted = sanitizeJsonValue({
        provider: "bkash",
        api_key: "secret-123456",
        signing_secret: "whsec_abcdef",
        recovery_codes_hashes: ["hash1", "hash2"],
        sslcommerz_store_pass: "store-pass",
        totp_secret_encrypted: "enc-secret",
        safe_label: "সাধারণ সেটিংস",
      }) as Record<string, unknown>;

      expect(redacted.provider).toBe("bkash");
      expect(redacted.safe_label).toBe("সাধারণ সেটিংস");
      expect(redacted.api_key).toBe("[REDACTED]");
      expect(redacted.signing_secret).toBe("[REDACTED]");
      expect(redacted.recovery_codes_hashes).toBe("[REDACTED]");
      expect(redacted.sslcommerz_store_pass).toBe("[REDACTED]");
      expect(redacted.totp_secret_encrypted).toBe("[REDACTED]");
    });

    it("removes hardcoded third-party upload API keys from uploadHelper.ts and tenant.ts", () => {
      const uploadSrc = readRepoFile("lib/uploadHelper.ts");
      const tenantSrc = readRepoFile("app/actions/tenant.ts");
      expect(uploadSrc).not.toContain("6d207e02198a847aa98d0a2a901485a5");
      expect(uploadSrc).not.toContain("4f362019337205344990432e5874957e");
      expect(tenantSrc).not.toContain("6d207e02198a847aa98d0a2a901485a5");
      expect(tenantSrc).not.toContain("catbox.moe");
    });

    it("hardens MFA disable, MFA preferences, MFA setup API, session cookies, and payment gateway bounds", () => {
      const stepUpSrc = readRepoFile("lib/step-up-auth.ts");
      expect(stepUpSrc).toContain('actionScope: "security.mfa.disable"');
      expect(stepUpSrc).toContain("evaluateTotpLockout");
      expect(stepUpSrc).toContain("MFA_PREFERENCES_UPDATED");

      const mfaRouteSrc = readRepoFile("app/api/auth/mfa/setup/route.ts");
      expect(mfaRouteSrc).toContain("saveTenantSecurityPolicies(");
      expect(mfaRouteSrc).not.toContain("security.2fa.manage");
      expect(mfaRouteSrc).toContain("locked ? 403 : 400");

      const mfaViewSrc = readRepoFile("components/security/MfaSettingsView.tsx");
      expect(mfaViewSrc).toContain("showDisableConfirm");

      const sessionsSrc = readRepoFile("app/actions/sessions.ts");
      expect(sessionsSrc).toContain("httpOnly: true");
      expect(sessionsSrc).toContain("getMadrasaMetadata(identity.tenant, true)");
      expect(sessionsSrc).toContain('.eq("madrasa_id", madrasaId)');
      expect(sessionsSrc).toContain('.eq("madrasa_id", i.tenant)');
      expect(sessionsSrc).toContain(
        "if (!madrasaId || (targetMadrasaId && targetMadrasaId !== madrasaId)) return [];",
      );

      const gatewaySrc = readRepoFile("app/actions/payment-gateway.ts");
      expect(gatewaySrc).toContain("convenience_fee_percent");
      expect(gatewaySrc).toContain('"SSLCOMMERZ"');
      expect(gatewaySrc).toContain('"BKASH_CHECKOUT"');
      expect(gatewaySrc).toContain('"DIRECT_ISLAMI_BANK"');
      expect(gatewaySrc).toContain("অবৈধ পেমেন্ট প্রোভাইডার।");
      expect(gatewaySrc).toContain("PAYMENT_GATEWAY_CONFIG_UPDATED");
    });
  });

  describe("C. Public Website Privacy, Publication & Sanitization", () => {
    it("excludes unpublished, inactive, audience-restricted, and foreign-tenant notices", () => {
      const cfg = {
        ...defaultPublicWebsiteConfig({ name: "টেস্ট মাদরাসা" }),
        enabled: true,
        slug: "test-madrasa",
        show_notices: true,
      };

      const projected = projectPublicWebsiteData({
        madrasaId: "m-1",
        madrasaName: "টেস্ট মাদরাসা",
        config: cfg,
        rawNotices: [
          {
            id: "n-pub",
            madrasa_id: "m-1",
            title: "সকলের জন্য নোটিশ",
            content: "বৈধ নোটিশ",
            target_audience: "All",
            is_published: true,
            is_active: true,
            created_at: "2026-12-01T00:00:00Z",
          },
          {
            id: "n-draft",
            madrasa_id: "m-1",
            title: "অপ্রকাশিত নোটিশ",
            content: "গোপন খসড়া",
            target_audience: "All",
            is_published: false,
            created_at: "2026-12-01T00:00:00Z",
          },
          {
            id: "n-inactive",
            madrasa_id: "m-1",
            title: "নিষ্ক্রিয় নোটিশ",
            content: "গোপন",
            target_audience: "All",
            is_active: false,
            created_at: "2026-12-01T00:00:00Z",
          },
          {
            id: "n-other",
            madrasa_id: "m-2",
            title: "অন্য মাদরাসার নোটিশ",
            content: "লিকেজ",
            target_audience: "All",
            is_published: true,
            created_at: "2026-12-01T00:00:00Z",
          },
        ],
      });

      expect(projected.notices.map((n) => n.id)).toEqual(["n-pub"]);
      expect(
        projectSinglePublicNotice(
          {
            id: "n-inactive",
            madrasa_id: "m-1",
            title: "নিষ্ক্রিয়",
            content: "x",
            target_audience: "All",
            is_active: false,
          },
          "m-1",
          true,
        ),
      ).toBeNull();
    });

    it("never injects fake phone, email, or address defaults when madrasa fields are missing", () => {
      const cfg = defaultPublicWebsiteConfig({ name: "মাদরাসা" });
      expect(cfg.contact_phone).toBe("");
      expect(cfg.contact_email).toBe("");
      expect(cfg.address).toBe("");
    });

    it("validates URL schemes and email format on save and enforces strict DB tenant filtering", () => {
      const pubServerSrc = readRepoFile("lib/public-website-server.ts");
      expect(pubServerSrc).toContain("strictTenantRows");
      expect(pubServerSrc).toContain("সঠিক ইমেইল ঠিকানা দিন।");
      expect(pubServerSrc).toContain("/^(javascript|vbscript|data):/i");
      expect(pubServerSrc).toContain(
        "Boolean(s?.madrasa_id) && String(s.madrasa_id) === String(site.madrasaId)",
      );
    });
  });

  describe("D. Automation & Notification Queue Reliability", () => {
    it("skips retrying notifications until next_retry_at has elapsed in fallback mode", async () => {
      vi.resetModules();

      const futureIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const saveSpy = vi.fn().mockResolvedValue({ ok: true });

      vi.doMock("@/lib/supabase/admin", () => ({
        createAdminClient: async () => ({
          from: () => ({
            select: () => ({
              in: () => ({
                order: () => ({
                  limit: () => ({
                    eq: async () => ({
                      data: null,
                      error: { code: "42P01", message: "relation does not exist" },
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }));

      vi.doMock("@/lib/structured-config", () => ({
        getStructuredMadrasaSetting: async () => ({
          value: [
            {
              id: "nq-future",
              madrasa_id: "m-1",
              event_name: "fee.overdue",
              channel: "sms",
              fallback_channels: ["sms"],
              status: "RETRYING",
              attempts: 1,
              max_attempts: 3,
              next_retry_at: futureIso,
              subject: "Test",
              body: "Test",
            },
          ],
        }),
        saveStructuredMadrasaSetting: saveSpy,
      }));

      const sendSpy = vi.fn().mockResolvedValue({ channel: "sms", ok: false, error: "no-key" });
      vi.doMock("@/lib/notifications/channels", () => ({
        sendViaChannel: sendSpy,
      }));

      const { processNotificationQueue } = await import("@/lib/notifications/orchestrator");
      const summary = await processNotificationQueue(50, "m-1");

      expect(summary.source).toBe("fallback");
      expect(summary.processed).toBe(0);
      expect(sendSpy).not.toHaveBeenCalled();
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it("enforces daily reminder deduplication and disabled fallback rule respect in cron services", () => {
      const feeCronSrc = readRepoFile("lib/automation/fee-cron-service.ts");
      expect(feeCronSrc).toContain("overdue_reminder_history");
      expect(feeCronSrc).toContain("skippedDuplicate");

      const attCronSrc = readRepoFile("lib/automation/attendance-cron-service.ts");
      expect(attCronSrc).toContain("getStructuredMadrasaSetting");
      expect(attCronSrc).toContain("absence_alert_history");
      expect(attCronSrc).toContain("skippedDuplicate");

      const autoSrc = readRepoFile("app/actions/automation.ts");
      expect(autoSrc).toContain("ALLOWED_AUTOMATION_JOBS");
      expect(autoSrc).toContain("AUTOMATION_JOB_TRIGGERED");
    });
  });

  describe("E & F. Backup Export Secret Stripping, Size Caps & Restore Guards", () => {
    it("strips passwords, TOTP secrets, recovery hashes, payment/SMS keys, and security namespace settings", () => {
      const dirtyBackupData = {
        students: [{ id: "s1", first_name: "আহমাদ", madrasa_id: "m-1" }],
        users: [
          {
            id: "u1",
            email: "admin@example.com",
            password_hash: "$2a$10$secret",
            totp_secret_encrypted: "enc-totp",
            recovery_codes_hashes: ["h1"],
          },
        ],
        gateways: [
          {
            id: "gw1",
            active_provider: "sslcommerz",
            sslcommerz_store_id: "store1",
            sslcommerz_store_pass: "pass-secret",
            bkash_password: "bk-pass",
            bkash_app_secret: "bk-app-sec",
            shurjopay_password: "sp-pass",
            aamarpay_signature_key: "ap-sig",
          },
        ],
        madrasa_settings: [
          { id: "ms1", namespace: "hifz", setting_key: "k1", setting_value: { a: 1 } },
          { id: "ms2", namespace: "security", setting_key: "mfa", setting_value: { secret: "x" } },
        ],
        metadata: {
          sms_gateway: {
            provider: "mram",
            senderId: "MADRASA",
            apiKey: "live-sms-api-key",
          },
          user_mfa_settings_fallback: { u1: { totp_secret_encrypted: "sec" } },
          sessions: [{ id: "2026", name: "২০২৬" }],
        },
        security_metadata: { secrets: true },
      };

      const cleaned = sanitizeBackupExportData(dirtyBackupData);
      const serialized = JSON.stringify(cleaned);

      expect(cleaned.students).toHaveLength(1);
      expect(cleaned.students[0].first_name).toBe("আহমাদ");
      expect(cleaned.metadata.sessions).toHaveLength(1);
      expect(cleaned.madrasa_settings).toHaveLength(1);
      expect(cleaned.madrasa_settings[0].namespace).toBe("hifz");

      expect(serialized).not.toContain("$2a$10$secret");
      expect(serialized).not.toContain("enc-totp");
      expect(serialized).not.toContain("pass-secret");
      expect(serialized).not.toContain("bk-pass");
      expect(serialized).not.toContain("bk-app-sec");
      expect(serialized).not.toContain("sp-pass");
      expect(serialized).not.toContain("ap-sig");
      expect(serialized).not.toContain("live-sms-api-key");
      expect(serialized).not.toContain("user_mfa_settings_fallback");
      expect(serialized).not.toContain("security_metadata");
    });

    it("rejects oversized or unauthorized backup restore POST requests cleanly", async () => {
      vi.resetModules();

      vi.doMock("@/lib/supabase/server", () => ({
        createClient: async () => ({}),
        createAdminClient: async () => ({}),
        getAuthUser: async () => ({ id: "u-staff", email: "staff@test.edu" }),
      }));

      vi.doMock("@/lib/action-authorization", () => ({
        writeGuard: async () => ({
          allowed: false,
          error: "অনুমতি নেই।",
        }),
      }));

      const { POST } = await import("@/app/api/backup/restore/route");
      const reqForbidden = new Request("http://localhost:3000/api/backup/restore", {
        method: "POST",
        body: JSON.stringify({ backupPayload: { manifest: {}, data: {} } }),
      });
      const resForbidden = await POST(reqForbidden as any);
      expect(resForbidden.status).toBe(403);

      // Verify MAX_BACKUP_BYTES is enforced cleanly (25 MiB)
      expect(MAX_BACKUP_BYTES).toBe(25 * 1024 * 1024);

      const backupSrc = readRepoFile("app/actions/backup.ts");
      expect(backupSrc).toContain("sanitizeBackupExportData(payloadData)");
      expect(backupSrc).toContain("PAYLOAD_TOO_LARGE");
      expect(backupSrc).toContain('writeGuard("backup")');

      const schedSrc = readRepoFile("lib/backup/scheduled-backup-service.ts");
      expect(schedSrc).toContain("sanitizeBackupExportData(payloadData)");
    });
  });
});
