import { randomUUID } from "node:crypto";

const IP_CHARS = /^[0-9a-fA-F:.]+$/;

/**
 * Client ip from `X-Forwarded-For` given the number of trusted proxies in front of the app. Each
 * trusted proxy appends the address it saw, so the client is the Nth entry from the right; anything
 * to its left is client-controlled and ignored. Count 0 (no trusted proxy), a missing/short header
 * or a value that does not look like an ip yields "unknown".
 */
export function extractClientIp(xff: string | null | undefined, trustedProxyCount: number): string {
  if (!xff || !Number.isInteger(trustedProxyCount) || trustedProxyCount < 1) return "unknown";
  const hops = xff.split(",").map((s) => s.trim());
  const candidate = hops[hops.length - trustedProxyCount];
  if (!candidate || candidate.length > 45 || !IP_CHARS.test(candidate) || !/[.:]/.test(candidate)) {
    return "unknown";
  }
  return candidate;
}

/** Accepts only `[A-Za-z0-9_-]{8,64}` from the client; otherwise a fresh id. */
export function sanitizeRequestId(raw: string | null | undefined): string {
  return raw && /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : randomUUID();
}
