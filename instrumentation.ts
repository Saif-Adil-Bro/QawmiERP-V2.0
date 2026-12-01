export async function register() {
  const blockedBy: string[] = [];
  if (process.env.NEXT_RUNTIME !== "nodejs") blockedBy.push(`NEXT_RUNTIME=${process.env.NEXT_RUNTIME || "unset"}`);
  if (process.env.DISABLE_IN_APP_SCHEDULER === "true") blockedBy.push("DISABLE_IN_APP_SCHEDULER=true");
  if (process.env.NODE_ENV !== "production") blockedBy.push(`NODE_ENV=${process.env.NODE_ENV || "unset"}`);
  if (process.env.NEXT_PHASE === "phase-production-build") blockedBy.push("NEXT_PHASE=phase-production-build");
  if (process.env.VERCEL) blockedBy.push("VERCEL=set");
  if (process.env.NETLIFY) blockedBy.push("NETLIFY=set");
  if (
    process.env.RAILWAY_ENVIRONMENT_NAME &&
    process.env.RAILWAY_ENVIRONMENT_NAME.toLowerCase() !== "production"
  ) {
    blockedBy.push(`RAILWAY_ENVIRONMENT_NAME=${process.env.RAILWAY_ENVIRONMENT_NAME}`);
  }
  if (process.env.RAILWAY_PR_NUMBER) blockedBy.push(`RAILWAY_PR_NUMBER=${process.env.RAILWAY_PR_NUMBER}`);
  if (process.env.CAPACITOR_STATIC_BUILD === "true") blockedBy.push("CAPACITOR_STATIC_BUILD=true");

  if (blockedBy.length === 0) {
    const { startInAppAutomationScheduler } = await import(
      "@/lib/automation/scheduler-runtime"
    );
    const status = startInAppAutomationScheduler();
    console.info(
      `[automation/boot] In-app scheduler STARTED (env=${process.env.RAILWAY_ENVIRONMENT_NAME || process.env.NODE_ENV}, port=${process.env.PORT || "3000"}, intervalMs=${status.intervalMs})`
    );
  } else if (process.env.NEXT_PHASE !== "phase-production-build") {
    console.info(
      `[automation/boot] In-app scheduler NOT started — blocked by: ${blockedBy.join(", ")}`
    );
  }
}
