import { RateLimitedError } from "@/lib/errors";
import type { Db } from "../db/client";
import { hitRateLimit } from "./repo/authRepo";

export interface ThrottleLimit {
  max: number;
  windowSec: number;
}

/** Fixed-window throttle over the global `rate_limits` table; throws RateLimitedError when exceeded. */
export async function checkThrottle(
  db: Db,
  key: string,
  limit: ThrottleLimit,
  now: () => Date = () => new Date(),
): Promise<void> {
  const at = now();
  const { count, windowStart } = await hitRateLimit(db, key, at, limit.windowSec);
  if (count > limit.max) {
    const retry = Math.ceil((windowStart.getTime() + limit.windowSec * 1000 - at.getTime()) / 1000);
    throw new RateLimitedError(Math.max(1, retry));
  }
}

/**
 * Key for an IP-keyed throttle, or null when the client IP is unknown (no trusted proxy / no
 * usable X-Forwarded-For). Every unknown client would otherwise share ONE bucket and a single
 * abuser could lock out the whole site, so IP throttles are skipped then; per-account/per-email
 * throttles still apply.
 */
export function ipThrottleKey(prefix: string, ip: string): string | null {
  return ip === "unknown" || ip === "" ? null : `${prefix}:ip:${ip}`;
}

/** checkThrottle for an IP-keyed limit; a no-op when the client IP is unknown. */
export async function checkIpThrottle(
  db: Db,
  prefix: string,
  ip: string,
  limit: ThrottleLimit,
  now: () => Date = () => new Date(),
): Promise<void> {
  const key = ipThrottleKey(prefix, ip);
  if (key) await checkThrottle(db, key, limit, now);
}
