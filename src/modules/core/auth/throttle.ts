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
