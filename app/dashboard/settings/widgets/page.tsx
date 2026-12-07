import React from "react";
import { getWidgetsForManagerAction } from "@/app/actions/widgets";
import WidgetsManagerClient from "./WidgetsManagerClient";
import ModuleIntro from "@/components/common/ModuleIntro";

export const dynamic = "force-dynamic";

export default async function WidgetsSettingsPage() {
  const { widgets, canManage, error } = await getWidgetsForManagerAction();

  return (
    <>
      <ModuleIntro />
      <WidgetsManagerClient
      initialWidgets={widgets}
      canManage={canManage}
      initialError={error}
    />
    </>
  );
}
