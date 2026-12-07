import React from "react";
import type { Metadata } from "next";
import ModuleIntro from "@/components/common/ModuleIntro";
import { SidebarMenuCustomizer } from "@/components/mode/SidebarMenuCustomizer";

export const metadata: Metadata = {
  title: "সাইডবার মেনু কাস্টমাইজেশন | QawmiERP",
};

export default function MenuCustomizerPage() {
  return (
    <div className="space-y-4">
      <ModuleIntro route="/dashboard/settings/menu-customizer" />
      <SidebarMenuCustomizer />
    </div>
  );
}
