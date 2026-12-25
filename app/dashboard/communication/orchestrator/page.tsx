import { redirect } from "next/navigation";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import {
  getNotificationChannelSettingsAction,
  getNotificationQueueAction,
  getNotificationTemplatesAction,
} from "@/app/actions/notification-orchestrator";
import NotificationOrchestratorClient from "./NotificationOrchestratorClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function NotificationOrchestratorPage() {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) {
    redirect("/login");
  }

  const [tplRes, queueRes, settingsRes] = await Promise.all([
    getNotificationTemplatesAction(),
    getNotificationQueueAction(50),
    getNotificationChannelSettingsAction(),
  ]);

  return (
    <>
      <ModuleIntro />
      <NotificationOrchestratorClient
        initialTemplates={tplRes.templates || []}
        initialQueue={queueRes.items || []}
        initialSettings={settingsRes.settings}
        initialGatewayStatus={settingsRes.gatewayStatus}
      />
    </>
  );
}
