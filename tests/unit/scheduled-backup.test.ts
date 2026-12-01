import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import {
  buildScheduledBackupCronExpression,
  defaultScheduledBackupConfig,
  downloadScheduledBackupForRestore,
  runScheduledBackupForMadrasa,
  selectRetentionDeletions,
  verifyLastScheduledBackup,
  type ScheduledBackupConfig,
  type ScheduledBackupStatus,
} from "@/lib/backup/scheduled-backup-service";
import {
  clearGoogleDriveTokenCache,
  fetchOAuthAccessToken,
  getGoogleDriveAuthMode,
  getGoogleDriveConnectedIdentity,
  isGoogleDriveConfigured,
  uploadJsonToGoogleDrive,
  type DriveClientAdapter,
  type DriveFileMeta,
} from "@/lib/backup/google-drive-client";
import { DEFAULT_AUTOMATION_RULES } from "@/lib/automation/master-dispatcher";

function makeValidBackupJson(madrasaId: string, overrides?: { tamperChecksum?: boolean; students?: any[] }) {
  const data = {
    students: overrides?.students ?? [{ id: "st-1", name: "Ahmed" }, { id: "st-2", name: "Bilal" }],
    classes: [{ id: "cl-1", name: "Hifz" }],
    teachers: [{ id: "tc-1", name: "Ustad" }],
    student_fees: [{ id: "sf-1", amount: 1500 }],
    expenses: [{ id: "ex-1", amount: 500 }],
    attendance: [{ id: "at-1", status: "Present" }],
  };
  const checksum = overrides?.tamperChecksum
    ? "sha256:0000000000000000000000000000000000000000000000000000000000000000"
    : "sha256:" + createHash("sha256").update(JSON.stringify(data)).digest("hex");

  const payload = {
    manifest: {
      app_name: "QawmiManager",
      version: "2.0.0",
      format: "qawmi_cloud_backup_v2" as const,
      generated_at: "2026-12-01T02:00:00.000Z",
      generated_by: "scheduled_backup",
      madrasa_id: madrasaId,
      madrasa_name: "Test Madrasah",
      modules: ["students", "academic"] as any,
      total_records: 7,
      stats: { students: data.students.length },
      checksum,
    },
    data,
  };

  return {
    payload,
    jsonContent: JSON.stringify(payload),
    filename: `qawmi_scheduled_backup_${madrasaId.slice(0, 8)}_2026-12-01.json`,
    totalRecords: 7,
  };
}

function makeDriveFiles(count: number, prefix = "file"): DriveFileMeta[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}-${idx + 1}`,
    name: `qawmi_scheduled_backup_m1_2026-11-${String(30 - idx).padStart(2, "0")}.json`,
    size: 2048,
    createdTime: new Date(Date.UTC(2026, 11, 1, 2, 0, 0) - idx * 86_400_000).toISOString(),
    webViewLink: `https://drive.google.com/file/d/${prefix}-${idx + 1}/view`,
  }));
}

describe("Scheduled Off-Site Backup to Google Drive (FOLLOWUP15)", () => {
  it("defaults to OFF, 02:00 BDT, 30-day retention, and registers disabled in master-dispatcher", () => {
    const cfg = defaultScheduledBackupConfig("madrasa-1");
    expect(cfg.enabled).toBe(false);
    expect(cfg.schedule_hour_bdt).toBe(2);
    expect(cfg.schedule_minute_bdt).toBe(0);
    expect(cfg.retention_days).toBe(30);
    expect(buildScheduledBackupCronExpression(2, 0)).toBe("0 2 * * *");
    expect(buildScheduledBackupCronExpression(3, 30)).toBe("30 3 * * *");

    const rule = DEFAULT_AUTOMATION_RULES.find((r) => r.rule_key === "scheduled_backup");
    expect(rule).toBeDefined();
    expect(rule?.is_enabled).toBe(false);
    expect(rule?.cron_expression).toBe("0 2 * * *");
  });

  it("stays safely inert on cron trigger when disabled for a madrasa", async () => {
    const uploadMock = vi.fn();
    const deleteMock = vi.fn();
    const driveClient: DriveClientAdapter = {
      isConfigured: () => false,
      getServiceAccountEmail: () => null,
      uploadJsonFile: uploadMock,
      listBackupFiles: vi.fn().mockResolvedValue([]),
      downloadFileContent: vi.fn(),
      deleteFile: deleteMock,
    };

    const res = await runScheduledBackupForMadrasa("madrasa-1", "cron", {
      driveClient,
      getConfig: async () => defaultScheduledBackupConfig("madrasa-1"),
      getStatus: async () => null,
      saveStatus: vi.fn(),
      auditLogger: vi.fn(),
    });

    expect(res.processedCount).toBe(0);
    expect(res.failedCount).toBe(0);
    expect((res.summary as any).skipped).toBe(true);
    expect(uploadMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("uploads new copy FIRST, confirms it, then prunes older copies beyond retention (never deleting newly uploaded file)", async () => {
    const existingFiles = makeDriveFiles(31, "old");
    const newFile: DriveFileMeta = {
      id: "new-upload-id",
      name: "qawmi_scheduled_backup_m1_2026-12-01.json",
      size: 4096,
      createdTime: "2026-12-01T02:00:05.000Z",
      webViewLink: "https://drive.google.com/file/d/new-upload-id/view",
    };

    const callOrder: string[] = [];
    const deletedIds: string[] = [];
    const statusBox: { value: ScheduledBackupStatus | null } = { value: null };
    const auditEvents: any[] = [];

    const driveClient: DriveClientAdapter = {
      isConfigured: () => true,
      getServiceAccountEmail: () => "backup@project.iam.gserviceaccount.com",
      uploadJsonFile: async () => {
        callOrder.push("upload");
        return newFile;
      },
      listBackupFiles: async () => {
        callOrder.push("list");
        return [newFile, ...existingFiles];
      },
      downloadFileContent: vi.fn(),
      deleteFile: async (id) => {
        callOrder.push(`delete:${id}`);
        deletedIds.push(id);
      },
    };

    const config: ScheduledBackupConfig = {
      madrasa_id: "madrasa-1",
      enabled: true,
      drive_folder_id: "folder-m1",
      schedule_hour_bdt: 2,
      schedule_minute_bdt: 0,
      retention_days: 30,
    };

    const res = await runScheduledBackupForMadrasa("madrasa-1", "cron", {
      driveClient,
      getConfig: async () => config,
      getStatus: async () => null,
      saveStatus: async (_m, s) => {
        statusBox.value = s;
      },
      exportBuilder: async (m) => makeValidBackupJson(m),
      auditLogger: async (e) => {
        auditEvents.push(e);
        return { success: true, storage: "fallback" as const };
      },
    });

    expect(res.successCount).toBe(1);
    expect(res.failedCount).toBe(0);
    // Upload strictly precedes list and delete
    expect(callOrder[0]).toBe("upload");
    expect(callOrder[1]).toBe("list");
    // 32 total files, keep 30 -> delete 2 oldest
    expect(deletedIds).toEqual(["old-30", "old-31"]);
    expect(deletedIds).not.toContain("new-upload-id");
    expect(statusBox.value?.lastStatus).toBe("SUCCESS");
    expect(statusBox.value?.lastFileId).toBe("new-upload-id");
    expect(statusBox.value?.lastKeptCount).toBe(30);
    expect(statusBox.value?.lastDeletedCount).toBe(2);
    expect(auditEvents[0]?.action).toBe("SCHEDULED_BACKUP_COMPLETED");
  });

  it("never deletes previous copies on upload failure, preserves last good backup, and records FAILED alert state", async () => {
    const deleteMock = vi.fn();
    const statusBox: { value: ScheduledBackupStatus | null } = { value: null };
    const auditEvents: any[] = [];

    const previousGoodStatus: ScheduledBackupStatus = {
      madrasa_id: "madrasa-1",
      lastRunAt: "2026-11-30T02:00:00.000Z",
      lastStatus: "SUCCESS",
      lastError: null,
      lastSuccessAt: "2026-11-30T02:00:00.000Z",
      lastFileId: "good-yesterday-id",
      lastFileName: "qawmi_scheduled_backup_m1_2026-11-30.json",
      lastFileSizeBytes: 3000,
      lastDriveLink: "https://drive.google.com/file/d/good-yesterday-id/view",
      lastKeptCount: 15,
      lastDeletedCount: 0,
      recentRuns: [],
      updatedAt: "2026-11-30T02:00:00.000Z",
    };

    const driveClient: DriveClientAdapter = {
      isConfigured: () => true,
      getServiceAccountEmail: () => "backup@project.iam.gserviceaccount.com",
      uploadJsonFile: async () => {
        throw new Error("Drive API 503 Service Unavailable");
      },
      listBackupFiles: vi.fn(),
      downloadFileContent: vi.fn(),
      deleteFile: deleteMock,
    };

    const res = await runScheduledBackupForMadrasa("madrasa-1", "cron", {
      driveClient,
      getConfig: async () => ({
        madrasa_id: "madrasa-1",
        enabled: true,
        drive_folder_id: "folder-m1",
        schedule_hour_bdt: 2,
        schedule_minute_bdt: 0,
        retention_days: 30,
      }),
      getStatus: async () => previousGoodStatus,
      saveStatus: async (_m, s) => {
        statusBox.value = s;
      },
      exportBuilder: async (m) => makeValidBackupJson(m),
      auditLogger: async (e) => {
        auditEvents.push(e);
        return { success: true, storage: "fallback" as const };
      },
    });

    expect(res.successCount).toBe(0);
    expect(res.failedCount).toBe(1);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(statusBox.value?.lastStatus).toBe("FAILED");
    expect(statusBox.value?.lastError).toContain("503");
    // Last good backup metadata preserved intact
    expect(statusBox.value?.lastFileId).toBe("good-yesterday-id");
    expect(statusBox.value?.lastSuccessAt).toBe("2026-11-30T02:00:00.000Z");
    expect(auditEvents[0]?.action).toBe("SCHEDULED_BACKUP_FAILED");
  });

  it("selectRetentionDeletions never marks the protected newly-uploaded file for deletion", () => {
    const files = makeDriveFiles(5, "f");
    // Suppose protected file is the oldest by timestamp (edge case)
    const { kept, toDelete } = selectRetentionDeletions(files, 2, "f-5");
    expect(kept.some((f) => f.id === "f-5")).toBe(true);
    expect(toDelete.some((f) => f.id === "f-5")).toBe(false);
    expect(kept.length).toBe(2);
  });

  it("verifyLastScheduledBackup validates JSON, v2 format, sha256 checksum, tenant match, and live table counts without restoring", async () => {
    const valid = makeValidBackupJson("madrasa-1");
    const latestFile: DriveFileMeta = {
      id: "file-latest",
      name: valid.filename,
      size: valid.jsonContent.length,
      createdTime: "2026-12-01T02:00:00.000Z",
      webViewLink: "https://drive.google.com/file/d/file-latest/view",
    };

    const driveClient: DriveClientAdapter = {
      isConfigured: () => true,
      getServiceAccountEmail: () => "backup@project.iam.gserviceaccount.com",
      uploadJsonFile: vi.fn(),
      listBackupFiles: async () => [latestFile],
      downloadFileContent: async () => valid.jsonContent,
      deleteFile: vi.fn(),
    };

    const report = await verifyLastScheduledBackup("madrasa-1", {
      driveClient,
      getConfig: async () => ({
        madrasa_id: "madrasa-1",
        enabled: true,
        drive_folder_id: "folder-m1",
        schedule_hour_bdt: 2,
        schedule_minute_bdt: 0,
        retention_days: 30,
      }),
      getLiveCounts: async () => ({
        students: 2,
        classes: 1,
        teachers: 1,
        student_fees: 1,
        expenses: 1,
        attendance: 1,
      }),
    });

    expect(report.ok).toBe(true);
    expect(report.checks).toEqual({
      jsonValid: true,
      formatValid: true,
      checksumValid: true,
      tenantMatches: true,
    });
    expect(report.tableComparison.find((r) => r.table === "students")).toMatchObject({
      backupCount: 2,
      liveCount: 2,
      diff: 0,
    });
  });

  it("verifyLastScheduledBackup rejects tampered checksum and cross-tenant files", async () => {
    const tampered = makeValidBackupJson("madrasa-1", { tamperChecksum: true });
    const foreign = makeValidBackupJson("madrasa-OTHER");
    const fileMeta: DriveFileMeta = {
      id: "file-x",
      name: "backup.json",
      size: 1000,
      createdTime: "2026-12-01T02:00:00.000Z",
      webViewLink: "",
    };

    const cfg: ScheduledBackupConfig = {
      madrasa_id: "madrasa-1",
      enabled: true,
      drive_folder_id: "folder-m1",
      schedule_hour_bdt: 2,
      schedule_minute_bdt: 0,
      retention_days: 30,
    };

    const tamperedReport = await verifyLastScheduledBackup("madrasa-1", {
      driveClient: {
        isConfigured: () => true,
        getServiceAccountEmail: () => "svc@test",
        uploadJsonFile: vi.fn(),
        listBackupFiles: async () => [fileMeta],
        downloadFileContent: async () => tampered.jsonContent,
        deleteFile: vi.fn(),
      },
      getConfig: async () => cfg,
      getLiveCounts: async () => ({}),
    });
    expect(tamperedReport.ok).toBe(false);
    expect(tamperedReport.checks.checksumValid).toBe(false);

    const foreignReport = await verifyLastScheduledBackup("madrasa-1", {
      driveClient: {
        isConfigured: () => true,
        getServiceAccountEmail: () => "svc@test",
        uploadJsonFile: vi.fn(),
        listBackupFiles: async () => [fileMeta],
        downloadFileContent: async () => foreign.jsonContent,
        deleteFile: vi.fn(),
      },
      getConfig: async () => cfg,
      getLiveCounts: async () => ({}),
    });
    expect(foreignReport.ok).toBe(false);
    expect(foreignReport.checks.tenantMatches).toBe(false);
  });

  it("downloadScheduledBackupForRestore enforces folder membership and strict madrasa_id isolation", async () => {
    const ownBackup = makeValidBackupJson("madrasa-1");
    const foreignBackup = makeValidBackupJson("madrasa-OTHER");

    const folderFiles: DriveFileMeta[] = [
      { id: "own-file", name: "own.json", size: 500, createdTime: "2026-12-01T02:00:00.000Z", webViewLink: "" },
      { id: "foreign-in-folder", name: "foreign.json", size: 500, createdTime: "2026-12-01T02:00:00.000Z", webViewLink: "" },
    ];

    const driveClient: DriveClientAdapter = {
      isConfigured: () => true,
      getServiceAccountEmail: () => "svc@test",
      uploadJsonFile: vi.fn(),
      listBackupFiles: async () => folderFiles,
      downloadFileContent: async (id) =>
        id === "own-file" ? ownBackup.jsonContent : foreignBackup.jsonContent,
      deleteFile: vi.fn(),
    };

    const getConfig = async (): Promise<ScheduledBackupConfig> => ({
      madrasa_id: "madrasa-1",
      enabled: true,
      drive_folder_id: "folder-m1",
      schedule_hour_bdt: 2,
      schedule_minute_bdt: 0,
      retention_days: 30,
    });

    // 1. File outside this madrasa's folder is refused
    const outsideRes = await downloadScheduledBackupForRestore("madrasa-1", "other-folder-file", {
      driveClient,
      getConfig,
    });
    expect(outsideRes.ok).toBe(false);

    // 2. File belonging to another madrasa is refused even if placed in the folder
    const foreignRes = await downloadScheduledBackupForRestore("madrasa-1", "foreign-in-folder", {
      driveClient,
      getConfig,
    });
    expect(foreignRes.ok).toBe(false);

    // 3. Valid own file succeeds
    const ownRes = await downloadScheduledBackupForRestore("madrasa-1", "own-file", {
      driveClient,
      getConfig,
    });
    expect(ownRes.ok).toBe(true);
    expect(ownRes.fileName).toBe("own.json");
  });
});

describe("Google Drive Auth Modes & User OAuth2 Refresh-Token Flow (FOLLOWUP20)", () => {
  const ENV_KEYS = [
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "GOOGLE_DRIVE_REFRESH_TOKEN",
    "GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL",
    "GOOGLE_DRIVE_PRIVATE_KEY",
    "GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON",
  ] as const;

  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
    clearGoogleDriveTokenCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearGoogleDriveTokenCache();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it("selects auth mode with strict priority: OAuth (all 3 vars) > Service Account > none", () => {
    // 1. Neither configured -> inert ("none")
    expect(getGoogleDriveAuthMode()).toBe("none");
    expect(isGoogleDriveConfigured()).toBe(false);

    // 2. Service account only -> "service_account"
    process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL = "svc@project.iam.gserviceaccount.com";
    process.env.GOOGLE_DRIVE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\\nFAKE\\n-----END PRIVATE KEY-----";
    expect(getGoogleDriveAuthMode()).toBe("service_account");
    expect(isGoogleDriveConfigured()).toBe(true);

    // 3. Partial OAuth vars (missing refresh token) -> still falls back to "service_account"
    process.env.GOOGLE_OAUTH_CLIENT_ID = "client-id-123";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "client-secret-456";
    expect(getGoogleDriveAuthMode()).toBe("service_account");

    // 4. All 3 OAuth vars set -> OAuth takes priority over Service Account
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh-token-789";
    expect(getGoogleDriveAuthMode()).toBe("oauth");
    expect(isGoogleDriveConfigured()).toBe(true);

    // 5. OAuth only (without Service Account) -> "oauth"
    delete process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_DRIVE_PRIVATE_KEY;
    expect(getGoogleDriveAuthMode()).toBe("oauth");
    expect(isGoogleDriveConfigured()).toBe(true);
  });

  it("exchanges refresh_token at oauth2.googleapis.com/token and caches access_token until expiry", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "ya29.mock-access-token-1",
        expires_in: 3600,
        token_type: "Bearer",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const creds = {
      clientId: "cid-1",
      clientSecret: "csec-1",
      refreshToken: "rtok-1",
    };

    const token1 = await fetchOAuthAccessToken(creds);
    const token2 = await fetchOAuthAccessToken(creds);

    expect(token1).toBe("ya29.mock-access-token-1");
    expect(token2).toBe("ya29.mock-access-token-1");
    // Second call hit the in-memory cache
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init.method).toBe("POST");
    const params = new URLSearchParams(init.body);
    expect(params.get("client_id")).toBe("cid-1");
    expect(params.get("client_secret")).toBe("csec-1");
    expect(params.get("refresh_token")).toBe("rtok-1");
    expect(params.get("grant_type")).toBe("refresh_token");
  });

  it("throws a clear error when OAuth refresh-token exchange fails", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        error: "invalid_grant",
        error_description: "Token has been expired or revoked.",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      fetchOAuthAccessToken({
        clientId: "cid-1",
        clientSecret: "csec-1",
        refreshToken: "revoked-token",
      })
    ).rejects.toThrow(/invalid_grant|expired or revoked/i);
  });

  it("uses OAuth Bearer token for uploadJsonToGoogleDrive and resolves user email via /drive/v3/about?fields=user", async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = "cid-live";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "csec-live";
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "rtok-live";

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "https://oauth2.googleapis.com/token") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: "ya29.user-token", expires_in: 3600 }),
        };
      }
      if (url.startsWith("https://www.googleapis.com/drive/v3/about?fields=user")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            user: { emailAddress: "director@gmail.com", displayName: "Director" },
          }),
        };
      }
      if (url.startsWith("https://www.googleapis.com/upload/drive/v3/files")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "drive-file-99",
            name: "Qawmi_Test_2026-12-01.json",
            size: "128",
            webViewLink: "https://drive.google.com/file/d/drive-file-99/view",
            createdTime: "2026-12-01T06:30:00.000Z",
          }),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const identity = await getGoogleDriveConnectedIdentity();
    expect(identity).toEqual({ mode: "oauth", email: "director@gmail.com" });

    const uploaded = await uploadJsonToGoogleDrive({
      folderId: "folder-personal-1",
      filename: "Qawmi_Test_2026-12-01.json",
      content: '{"ok":true}',
    });
    expect(uploaded.id).toBe("drive-file-99");
    expect(uploaded.size).toBe(128);

    // Token was exchanged once and reused for both /about and upload
    const tokenCalls = fetchMock.mock.calls.filter(
      ([u]) => u === "https://oauth2.googleapis.com/token"
    );
    expect(tokenCalls.length).toBe(1);

    const uploadCall = fetchMock.mock.calls.find(([u]) =>
      String(u).startsWith("https://www.googleapis.com/upload/drive/v3/files")
    );
    expect(uploadCall?.[1]?.headers?.Authorization).toBe("Bearer ya29.user-token");
  });
});
