import React, { Suspense } from "react";
import { AiAssistantPageClient } from "@/components/ai/AiAssistantPageClient";

export default function AiAssistantPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-6xl mx-auto px-4 py-6 space-y-4">
          <div className="h-10 w-64 rounded-xl skeleton-shimmer" />
          <div className="h-[520px] w-full rounded-3xl skeleton-shimmer" />
        </div>
      }
    >
      <AiAssistantPageClient />
    </Suspense>
  );
}
