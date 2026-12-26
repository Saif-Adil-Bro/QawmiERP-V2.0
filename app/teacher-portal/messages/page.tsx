import { redirect } from "next/navigation";
import { createClient, getAuthUser } from "@/lib/supabase/server";
import {
  getMessagingUnreadSummaryAction,
  listMessagingConversationsAction,
  listMessagingStudentsAction,
} from "@/app/actions/parent-communication";
import {
  getMessagingAccessControl,
  getUserMessagingUiPrefs,
  resolveWebMessagingActor,
} from "@/lib/messaging";
import MessagingHubClient from "@/components/messaging/MessagingHubClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "অভিভাবক বার্তা | শিক্ষক পোর্টাল",
};

export default async function TeacherPortalMessagesPage() {
  const supabase = await createClient();
  const user = await getAuthUser(supabase);
  if (!user) {
    redirect("/login");
  }

  const [actorAuth, convRes, unreadRes, studentsRes] = await Promise.all([
    resolveWebMessagingActor("read"),
    listMessagingConversationsAction({ limit: 30 }),
    getMessagingUnreadSummaryAction(),
    listMessagingStudentsAction(),
  ]);

  const [accessControlRes, uiPrefsRes] = actorAuth.ok
    ? await Promise.all([
        getMessagingAccessControl(actorAuth.actor.madrasaId),
        getUserMessagingUiPrefs(actorAuth.actor.madrasaId, actorAuth.actor.userId),
      ])
    : [null, null];

  return (
    <MessagingHubClient
      currentUserId={actorAuth.ok ? actorAuth.actor.userId : user.id}
      actorKind={actorAuth.ok ? actorAuth.actor.kind : "teacher"}
      portalVariant="teacher"
      canManageAccessControl={false}
      messagingBlocked={actorAuth.ok ? Boolean(actorAuth.actor.messagingBlocked) : false}
      initialAccessControl={accessControlRes?.config}
      initialUiPrefs={uiPrefsRes?.prefs}
      initialConversations={convRes.items}
      initialNextCursor={convRes.nextCursor}
      initialHasMore={convRes.hasMore}
      initialTotalUnread={unreadRes.success ? unreadRes.totalUnread : convRes.totalUnread}
      initialMigrationPending={Boolean(
        convRes.migrationPending || convRes.code === "MIGRATION_PENDING",
      )}
      initialError={!convRes.success ? convRes.error || null : null}
      initialStudents={studentsRes.success ? studentsRes.students : []}
    />
  );
}
