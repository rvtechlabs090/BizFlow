/**
 * Next.js instrumentation hook: runs once when the server starts (not during `next build`).
 * Validating the environment here makes a bad or placeholder production config fail at boot
 * instead of on the first request that touches it.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { getEnv } = await import("@/lib/env");
  getEnv();
}
