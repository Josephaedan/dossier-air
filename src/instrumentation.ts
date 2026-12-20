// Next.js calls register() once when a server starts, before it handles any
// request. It doesn't run during `next build`, so the build needs no secrets.
//
// Start-up does environment validation and nothing else (A5). Periodic work
// runs from schedule endpoints, not from a process that may never restart
// (ADR-0003), and one-off data moves for old exports are in
// scripts/backfill-old-export.ts (see DEVELOPMENT.md).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { checkEnvOnStartup } = await import("@/lib/env");
    checkEnvOnStartup();
  }
}
