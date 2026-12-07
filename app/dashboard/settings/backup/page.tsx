import { Metadata } from "next";
import { getBackupOverviewStats } from "@/app/actions/backup";
import { getScheduledBackupStateAction } from "@/app/actions/scheduled-backup";
import BackupClient from "./BackupClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "ডাটা ব্যাকআপ ও রিস্টোর | QawmiManager",
  description: "মাদরাসার সম্পূর্ণ ডাটাবেজ ব্যাকআপ ও রিস্টোর ব্যবস্থাপনা",
};

export default async function BackupPage() {
  const [statsRes, scheduledRes] = await Promise.all([
    getBackupOverviewStats(),
    getScheduledBackupStateAction().catch(() => ({ success: false as const, data: undefined })),
  ]);

  if (!statsRes.success || !statsRes.data)
    return <p role="alert">{statsRes.error || "ব্যাকআপের হিসাব পড়া যায়নি।"}</p>;
  return (
    <>
      <ModuleIntro />
      <BackupClient
      initialStats={statsRes.data}
      initialScheduledState={scheduledRes.success ? scheduledRes.data || null : null}
    />
    </>
  );
}
