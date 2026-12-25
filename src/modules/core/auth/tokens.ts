import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Hash stored/looked up for a token: SHA-256 hex. Tokens are 256-bit random, so no salt/pepper is needed. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 256-bit random token (base64url, 43 chars) and the hash to store. Never store `token`. */
export function generateToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

/** Constant-time comparison of two strings (e.g. hex hashes); different lengths return false. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}
