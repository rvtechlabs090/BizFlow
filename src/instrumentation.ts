/**
 * Next.js instrumentation hook: runs once when the server starts (not during `next build`).
 * Validating the environment here makes a bad or placeholder production config fail at boot
 * instead of on the first request that touches it. In production the process EXITS NON-ZERO
 * after logging the problem (names and reasons only, never values) so orchestrators see a failed
 * start instead of a half-alive server; elsewhere the error is rethrown as before.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { getEnv } = await import("@/lib/env");
  try {
    getEnv();
  } catch (err) {
    if (process.env.NODE_ENV === "production") {
      const message = err instanceof Error ? err.message : "Invalid environment";
      console.error(`BizOS cannot start: ${message}`);
      process.exit(1);
      return; // unreachable in practice; keeps a mocked exit from falling through to the throw
    }
    throw err;
  }
}
