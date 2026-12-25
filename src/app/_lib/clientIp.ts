import { randomUUID } from "node:crypto";

const IP_CHARS = /^[0-9a-fA-F:.]+$/;

/** `1.2.3.4:5678` -> `1.2.3.4`, `[::1]:80` -> `::1`; bare IPv6 is left alone. */
function stripPort(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  const bracketed = /^\[([0-9a-fA-F:.]+)\](?::\d{1,5})?$/.exec(raw);
  if (bracketed) return bracketed[1];
  const v4 = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(raw);
  return v4 ? v4[1] : raw;
}

/**
 * Client ip from `X-Forwarded-For` given the number of trusted proxies in front of the app. Each
 * trusted proxy appends the address it saw, so the client is the Nth entry from the right; anything
 * to its left is client-controlled and ignored. Count 0 (no trusted proxy), a missing/short header
 * or a value that does not look like an ip yields "unknown".
 */
export function extractClientIp(xff: string | null | undefined, trustedProxyCount: number): string {
  if (!xff || !Number.isInteger(trustedProxyCount) || trustedProxyCount < 1) return "unknown";
  const hops = xff.split(",").map((s) => s.trim());
  const candidate = stripPort(hops[hops.length - trustedProxyCount]);
  if (!candidate || candidate.length > 45 || !IP_CHARS.test(candidate) || !/[.:]/.test(candidate)) {
    return "unknown";
  }
  return candidate;
}

/** Accepts only `[A-Za-z0-9_-]{8,64}` from the client; otherwise a fresh id. */
export function sanitizeRequestId(raw: string | null | undefined): string {
  return raw && /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : randomUUID();
}
