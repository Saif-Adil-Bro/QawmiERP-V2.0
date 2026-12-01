"use client";

import React, { useState } from "react";
import {
  Cloud,
  CloudOff,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Play,
  ShieldCheck,
  FolderOpen,
  ExternalLink,
  RotateCcw,
  Save,
  Clock,
  HardDrive,
} from "lucide-react";
import type { DriveFileMeta } from "@/lib/backup/google-drive-client";
import type {
  BackupVerificationReport,
  ScheduledBackupStatus,
} from "@/lib/backup/scheduled-backup-service";
import {
  listScheduledDriveBackupsAction,
  loadScheduledBackupForRestoreAction,
  runScheduledBackupNowAction,
  saveScheduledBackupConfigAction,
  verifyLastScheduledBackupAction,
  type ScheduledBackupState,
} from "@/app/actions/scheduled-backup";
import type { analyzeBackupFile } from "@/app/actions/backup";
import ScheduledBackupAlert from "./ScheduledBackupAlert";

interface ScheduledBackupPanelProps {
  initialState: ScheduledBackupState | null;
  onLoadForRestore: (
    fileName: string,
    analysis: Awaited<ReturnType<typeof analyzeBackupFile>>
  ) => void;
}

function formatBdt(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("bn-BD", {
    timeZone: "Asia/Dhaka",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ScheduledBackupPanel({
  initialState,
  onLoadForRestore,
}: ScheduledBackupPanelProps) {
  const [driveConfigured] = useState<boolean>(Boolean(initialState?.driveConfigured));
  const [authMode] = useState<"oauth" | "service_account" | "none">(
    initialState?.authMode ||
      (initialState?.driveConfigured ? "service_account" : "none")
  );
  const [connectedEmail] = useState<string | null>(
    initialState?.connectedEmail ?? initialState?.serviceAccountEmail ?? null
  );

  const [enabled, setEnabled] = useState<boolean>(Boolean(initialState?.config?.enabled));
  const [folderId, setFolderId] = useState<string>(
    initialState?.config?.drive_folder_id || ""
  );
  const [timeValue, setTimeValue] = useState<string>(() => {
    const h = String(initialState?.config?.schedule_hour_bdt ?? 2).padStart(2, "0");
    const m = String(initialState?.config?.schedule_minute_bdt ?? 0).padStart(2, "0");
    return `${h}:${m}`;
  });
  const [retentionDays, setRetentionDays] = useState<number>(
    initialState?.config?.retention_days ?? 30
  );

  const [status, setStatus] = useState<ScheduledBackupStatus | null>(
    initialState?.status || null
  );
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingRestoreId, setLoadingRestoreId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [verificationReport, setVerificationReport] =
    useState<BackupVerificationReport | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFileMeta[] | null>(null);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    try {
      const [hStr, mStr] = timeValue.split(":");
      const hour = Number.parseInt(hStr || "2", 10);
      const minute = Number.parseInt(mStr || "0", 10);

      const res = await saveScheduledBackupConfigAction({
        enabled,
        drive_folder_id: folderId.trim(),
        schedule_hour_bdt: Number.isFinite(hour) ? hour : 2,
        schedule_minute_bdt: Number.isFinite(minute) ? minute : 0,
        retention_days: Math.min(365, Math.max(1, Number(retentionDays) || 30)),
      });

      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error || "সেটিংস সংরক্ষণ ব্যর্থ হয়েছে।",
        });
        return;
      }

      setFeedback({
        type: "success",
        text: `অটোমেটিক Google Drive ব্যাকআপ সেটিংস সংরক্ষিত হয়েছে (${enabled ? "চালু" : "বন্ধ"}, প্রতিদিন ${timeValue} BDT)।`,
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "সেটিংস সংরক্ষণে ত্রুটি হয়েছে।",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRunNow = async () => {
    setRunningNow(true);
    setFeedback(null);
    try {
      const res = await runScheduledBackupNowAction();
      if (res.status !== undefined) setStatus(res.status);
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error || "অটোমেটিক ব্যাকআপ রান ব্যর্থ হয়েছে।",
        });
      } else {
        setFeedback({
          type: "success",
          text: "Google Drive-এ নতুন ব্যাকআপ সফলভাবে আপলোড সম্পন্ন হয়েছে।",
        });
        if (driveFiles !== null) {
          const listRes = await listScheduledDriveBackupsAction();
          if (listRes.success) setDriveFiles(listRes.files);
        }
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "ব্যাকআপ চালাতে ত্রুটি ঘটেছে।",
      });
    } finally {
      setRunningNow(false);
    }
  };

  const handleVerifyLast = async () => {
    setVerifying(true);
    setFeedback(null);
    setVerificationReport(null);
    try {
      const res = await verifyLastScheduledBackupAction();
      if (res.report) {
        setVerificationReport(res.report);
      } else if (res.error) {
        setFeedback({ type: "error", text: res.error });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "সর্বশেষ ব্যাকআপ যাচাই করা যায়নি।",
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleLoadDriveFiles = async () => {
    setLoadingFiles(true);
    setFeedback(null);
    try {
      const res = await listScheduledDriveBackupsAction();
      if (!res.success) {
        setFeedback({
          type: "error",
          text: res.error || "Google Drive ফাইল তালিকা পড়া যায়নি।",
        });
      } else {
        setDriveFiles(res.files);
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Google Drive তালিকা লোডে ত্রুটি।",
      });
    } finally {
      setLoadingFiles(false);
    }
  };

  const handleLoadIntoRestore = async (file: DriveFileMeta) => {
    setLoadingRestoreId(file.id);
    setFeedback(null);
    try {
      const res = await loadScheduledBackupForRestoreAction(file.id);
      if (!res.success || !res.analysis) {
        setFeedback({
          type: "error",
          text: res.error || "রিস্টোরের জন্য ফাইল লোড করা যায়নি।",
        });
        return;
      }
      onLoadForRestore(res.fileName || file.name, res.analysis);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "রিস্টোরের জন্য ফাইল লোডে ত্রুটি হয়েছে।",
      });
    } finally {
      setLoadingRestoreId(null);
    }
  };

  return (
    <div className="space-y-4">
      <ScheduledBackupAlert status={status} showLink={false} />

      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-6 sm:p-7 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="p-2 rounded-xl bg-sky-600 text-white shadow-sm">
                <Cloud className="w-5 h-5" />
              </div>
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
                স্বয়ংক্রিয় অফ-সাইট ব্যাকআপ (Google Drive)
              </h2>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                  driveConfigured
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-amber-50 text-amber-800 border-amber-200"
                }`}
              >
                {driveConfigured ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      Drive কানেক্টেড —{" "}
                      {authMode === "oauth"
                        ? "OAuth (ব্যবহারকারীর অ্যাকাউন্ট)"
                        : "Service Account"}
                    </span>
                  </>
                ) : (
                  <>
                    <CloudOff className="w-3.5 h-3.5" />
                    <span>Drive এনভায়রনমেন্ট কনফিগার করা নেই</span>
                  </>
                )}
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed max-w-3xl">
              প্রতিদিন নির্ধারিত সময়ে এই মাদরাসার সম্পূর্ণ ব্যাকআপ (একই <code>qawmi_cloud_backup_v2</code> ফরম্যাট)
              স্বয়ংক্রিয়ভাবে আপনার নির্ধারিত Google Drive ফোল্ডারে সংরক্ষিত হবে। নতুন আপলোড নিশ্চিত হওয়ার আগে
              কোনো পুরোনো কপি মুছে ফেলা হয় না।
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleVerifyLast}
              disabled={verifying || !driveConfigured || !folderId.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold border border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 transition cursor-pointer"
            >
              {verifying ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              <span>সর্বশেষ ব্যাকআপ যাচাই করুন</span>
            </button>

            <button
              type="button"
              onClick={handleRunNow}
              disabled={runningNow || !driveConfigured || !folderId.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white disabled:opacity-50 transition shadow-sm cursor-pointer"
            >
              {runningNow ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              <span>এখনই Drive ব্যাকআপ নিন</span>
            </button>
          </div>
        </div>

        {/* Auth Mode / Env readiness info */}
        {!driveConfigured ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950 space-y-1.5">
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>Google Drive এনভায়রনমেন্ট এখনো Railway-তে সেট করা নেই (নিরাপদভাবে নিষ্ক্রিয়)</span>
            </div>
            <p className="leading-relaxed">
              ব্যক্তিগত Gmail Drive-এর জন্য Railway Variables-এ{" "}
              <code>GOOGLE_OAUTH_CLIENT_ID</code>, <code>GOOGLE_OAUTH_CLIENT_SECRET</code> এবং{" "}
              <code>GOOGLE_DRIVE_REFRESH_TOKEN</code> যোগ করুন (অথবা Shared Drive-এর জন্য{" "}
              <code>GOOGLE_DRIVE_SERVICE_ACCOUNT_EMAIL</code> ও <code>GOOGLE_DRIVE_PRIVATE_KEY</code>)।
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <span>
              {authMode === "oauth" ? (
                <>
                  <strong>অথেনটিকেশন মোড:</strong> OAuth (ব্যবহারকারীর অ্যাকাউন্ট)
                  {connectedEmail ? (
                    <>
                      {" "}—{" "}
                      <code className="bg-white px-2 py-0.5 rounded border border-emerald-200">
                        {connectedEmail}
                      </code>
                    </>
                  ) : null}
                  {" "}— ফাইল সরাসরি এই Google অ্যাকাউন্টের Drive কোটায় সংরক্ষিত হবে।
                </>
              ) : (
                <>
                  <strong>অথেনটিকেশন মোড:</strong> Service Account
                  {connectedEmail ? (
                    <>
                      {" "}—{" "}
                      <code className="bg-white px-2 py-0.5 rounded border border-emerald-200">
                        {connectedEmail}
                      </code>
                    </>
                  ) : null}
                  {" "}— আপনার Google Drive ফোল্ডারটি এই ইমেইলের সাথে <strong>Editor</strong> হিসেবে শেয়ার করুন।
                </>
              )}
            </span>
            {status?.lastSuccessAt && (
              <span className="inline-flex items-center gap-1 text-emerald-800 font-bold">
                <Clock className="w-3.5 h-3.5" />
                শেষ সফল ব্যাকআপ: {formatBdt(status.lastSuccessAt)} ({formatBytes(status.lastFileSizeBytes)})
              </span>
            )}
          </div>
        )}

        {/* Per-Madrasa Settings Form */}
        <form
          onSubmit={handleSaveConfig}
          className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end bg-slate-50/80 p-4 rounded-2xl border border-slate-200/70"
        >
          <div className="md:col-span-2 flex items-center justify-between md:flex-col md:items-start gap-2">
            <span className="text-xs font-bold text-slate-700">স্বয়ংক্রিয় ব্যাকআপ</span>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="w-4 h-4 accent-emerald-600 rounded"
              />
              <span className={`text-xs font-extrabold ${enabled ? "text-emerald-700" : "text-slate-500"}`}>
                {enabled ? "চালু (ON)" : "বন্ধ (OFF)"}
              </span>
            </label>
          </div>

          <div className="md:col-span-4 space-y-1">
            <label className="text-xs font-bold text-slate-700 block">
              Google Drive Folder ID (শুধু এই মাদরাসার)
            </label>
            <input
              type="text"
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
              placeholder="যেমন: 1AbCdEfGhIjKlMnOpQrStUvWxYz"
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500 font-mono"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="text-xs font-bold text-slate-700 block">
              দৈনিক সময় (BDT)
            </label>
            <input
              type="time"
              value={timeValue}
              onChange={(e) => setTimeValue(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="text-xs font-bold text-slate-700 block">
              রিটেনশন (কপি)
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value) || 30)}
              className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 transition cursor-pointer"
            >
              {saving ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>সংরক্ষণ করুন</span>
            </button>
          </div>
        </form>

        {feedback && (
          <div
            role={feedback.type === "error" ? "alert" : "status"}
            className={`rounded-xl px-4 py-3 text-xs font-semibold border ${
              feedback.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                : "bg-rose-50 border-rose-200 text-rose-900"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Verification Report (Verify Last Backup — read-only, no restore) */}
        {verificationReport && (
          <div
            className={`rounded-2xl border p-4 space-y-3 ${
              verificationReport.ok
                ? "border-emerald-300 bg-emerald-50/60"
                : "border-rose-300 bg-rose-50/70"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-extrabold">
                {verificationReport.ok ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-rose-600" />
                )}
                <span>
                  {verificationReport.ok
                    ? "সর্বশেষ ব্যাকআপ যাচাই সফল (রিস্টোর না করেই পরীক্ষিত)"
                    : "সর্বশেষ ব্যাকআপ যাচাই ব্যর্থ"}
                </span>
              </div>
              {verificationReport.file && (
                <span className="text-xs font-mono text-slate-600">
                  {verificationReport.file.name} ({formatBytes(verificationReport.file.size)})
                </span>
              )}
            </div>

            {verificationReport.error && (
              <p className="text-xs font-bold text-rose-800">{verificationReport.error}</p>
            )}

            <div className="flex flex-wrap gap-2 text-[11px] font-bold">
              <span className={`px-2.5 py-1 rounded-lg ${verificationReport.checks.jsonValid ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                JSON: {verificationReport.checks.jsonValid ? "বৈধ" : "অবৈধ"}
              </span>
              <span className={`px-2.5 py-1 rounded-lg ${verificationReport.checks.formatValid ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                ফরম্যাট (v2): {verificationReport.checks.formatValid ? "সঠিক" : "অসঙ্গতি"}
              </span>
              <span className={`px-2.5 py-1 rounded-lg ${verificationReport.checks.checksumValid ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                SHA-256 চেকসাম: {verificationReport.checks.checksumValid ? "সঠিক" : "মেলেনি"}
              </span>
              <span className={`px-2.5 py-1 rounded-lg ${verificationReport.checks.tenantMatches ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                মাদরাসা আইডি: {verificationReport.checks.tenantMatches ? "সঠিক (আইসোলেটেড)" : "মেলেনি!"}
              </span>
            </div>

            {verificationReport.tableComparison.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left border-collapse bg-white rounded-xl overflow-hidden border border-slate-200">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 font-bold">
                      <th className="px-3 py-2">টেবিল</th>
                      <th className="px-3 py-2 text-right">ব্যাকআপে সারি</th>
                      <th className="px-3 py-2 text-right">লাইভ ডাটাবেজে সারি</th>
                      <th className="px-3 py-2 text-right">পার্থক্য</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verificationReport.tableComparison.map((row) => (
                      <tr key={row.table} className="border-t border-slate-100">
                        <td className="px-3 py-1.5 font-semibold text-slate-800">
                          {row.labelBn} <span className="text-[10px] text-slate-400">({row.table})</span>
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono">{row.backupCount}</td>
                        <td className="px-3 py-1.5 text-right font-mono">{row.liveCount}</td>
                        <td className="px-3 py-1.5 text-right font-mono">
                          {row.diff === 0 ? "0" : row.diff > 0 ? `+${row.diff}` : row.diff}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Scheduled Drive Backups List (Restore Source) */}
        <div className="pt-2 border-t border-slate-100 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800">
              <HardDrive className="w-4 h-4 text-sky-600" />
              <span>Google Drive-এ সংরক্ষিত অটোমেটিক ব্যাকআপ ফাইলসমূহ (রিস্টোর সোর্স)</span>
            </div>
            <button
              type="button"
              onClick={handleLoadDriveFiles}
              disabled={loadingFiles || !driveConfigured || !folderId.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 disabled:opacity-50 transition cursor-pointer"
            >
              {loadingFiles ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FolderOpen className="w-3.5 h-3.5" />
              )}
              <span>{driveFiles === null ? "Drive তালিকা লোড করুন" : "রিফ্রেশ করুন"}</span>
            </button>
          </div>

          {driveFiles !== null && (
            driveFiles.length === 0 ? (
              <p className="text-xs text-slate-500 bg-slate-50 rounded-xl p-3 border border-slate-200/70">
                নির্ধারিত Google Drive ফোল্ডারে এখনো কোনো শিডিউলড ব্যাকআপ ফাইল পাওয়া যায়নি।
              </p>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-slate-200">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 font-bold">
                    <tr>
                      <th className="px-3 py-2">ফাইলের নাম</th>
                      <th className="px-3 py-2">তারিখ ও সময় (BDT)</th>
                      <th className="px-3 py-2 text-right">সাইজ</th>
                      <th className="px-3 py-2 text-right">অ্যাকশন</th>
                    </tr>
                  </thead>
                  <tbody>
                    {driveFiles.map((file) => (
                      <tr key={file.id} className="border-t border-slate-100 hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono text-slate-800">{file.name}</td>
                        <td className="px-3 py-2 text-slate-600">{formatBdt(file.createdTime)}</td>
                        <td className="px-3 py-2 text-right font-mono text-slate-700">
                          {formatBytes(file.size)}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-2">
                            {file.webViewLink && (
                              <a
                                href={file.webViewLink}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-white font-semibold"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>Drive</span>
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleLoadIntoRestore(file)}
                              disabled={loadingRestoreId === file.id}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 cursor-pointer"
                            >
                              {loadingRestoreId === file.id ? (
                                <RefreshCw className="w-3 h-3 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3 h-3" />
                              )}
                              <span>রিস্টোরের জন্য লোড করুন</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
