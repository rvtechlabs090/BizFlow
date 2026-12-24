import { hash, verify } from "@node-rs/argon2";
import { COMMON_PASSWORDS } from "./commonPasswords";

/**
 * Argon2id cost parameters, in ONE place. These are the OWASP minimum
 * (m=19 MiB, t=2, p=1); raise them here and `needsRehash` will flag old hashes,
 * to be upgraded transparently at next successful login.
 *
 * No pepper is mixed into password hashes (decision): a peppered hash makes every
 * stored password depend on an env secret that cannot be rotated without forcing
 * a reset of all users. Argon2id with a per-hash random salt already resists
 * offline attacks; SESSION_PEPPER is reserved for other HMAC uses.
 */
export const ARGON2_PARAMS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const MIN_PASSWORD_LENGTH = 10;
/** Counted in code points; bounds CPU/memory spent on unauthenticated input. */
export const MAX_PASSWORD_LENGTH = 1024;

/** Cheap pre-check that avoids copying/iterating megabyte strings (UTF-16 units >= code points). */
function exceedsMax(plain: string): boolean {
  return plain.length > MAX_PASSWORD_LENGTH * 2 || [...plain].length > MAX_PASSWORD_LENGTH;
}

export function hashPassword(plain: string): Promise<string> {
  if (exceedsMax(plain)) {
    return Promise.reject(new Error(`Password exceeds ${MAX_PASSWORD_LENGTH} characters`));
  }
  return hash(plain, ARGON2_PARAMS);
}

/** Never throws: malformed/unsupported hashes simply fail verification. */
export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  if (exceedsMax(plain)) return false;
  try {
    return await verify(hashed, plain);
  } catch {
    return false;
  }
}

const HASH_RE = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/;

/** True when the stored hash is not Argon2id or uses weaker parameters than ARGON2_PARAMS. */
export function needsRehash(hashed: string): boolean {
  const m = HASH_RE.exec(hashed);
  if (!m) return true;
  return (
    Number(m[1]) < ARGON2_PARAMS.memoryCost ||
    Number(m[2]) < ARGON2_PARAMS.timeCost ||
    Number(m[3]) < ARGON2_PARAMS.parallelism
  );
}

// Precomputed with ARGON2_PARAMS for the password "dummy-password-for-timing".
const DUMMY_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$qjGMMXS3DsB6y1EYUJle7w$2kNq36CKWtV+hFHu+RX0KIG5g//lI44VuqQ8UpOpRqA";

/** Burns the same time as a real verification; used when the login email is unknown. */
export async function dummyVerify(): Promise<void> {
  await verifyPassword(DUMMY_HASH, "not-the-dummy-password");
}

export type PasswordPolicyResult = { ok: true } | { ok: false; reason: "too_short" | "too_common" | "too_long" };

const LEET: Record<string, string> = {
  "0": "o",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  "!": "i",
};

function deleet(s: string, one: "i" | "l"): string {
  let out = "";
  for (const ch of s) out += ch === "1" ? one : (LEET[ch] ?? ch);
  return out;
}

const stripTrailing = (s: string) => s.replace(/[^a-z]+$/, "");

const KEYBOARD = "qwertyuiopasdfghjklzxcvbnm";
const KEYBOARD_RUNS = [KEYBOARD, [...KEYBOARD].reverse().join(""), "1234567890", "0987654321"];

function isSequence(s: string): boolean {
  if (s.length < 2) return false;
  const step = s.charCodeAt(1) - s.charCodeAt(0);
  if (step !== 1 && step !== -1) return false;
  for (let i = 1; i < s.length; i++) {
    if (s.charCodeAt(i) - s.charCodeAt(i - 1) !== step) return false;
  }
  return true;
}

function isTrivialPattern(lower: string): boolean {
  if (/^(.)\1*$/u.test(lower)) return true;
  if (isSequence(lower)) return true;
  return KEYBOARD_RUNS.some((run) => run.includes(lower));
}

function isCommon(lower: string): boolean {
  const variants = new Set<string>([lower]);
  for (const one of ["i", "l"] as const) variants.add(deleet(lower, one));
  for (const v of [...variants]) variants.add(stripTrailing(v));
  for (const v of variants) {
    if (v.length > 0 && COMMON_PASSWORDS.has(v)) return true;
  }
  return false;
}

function containsContext(lower: string, ctx?: { email?: string; name?: string }): boolean {
  if (!ctx) return false;
  const tokens: string[] = [];
  const local = ctx.email?.split("@")[0]?.trim().toLowerCase();
  if (local) tokens.push(local);
  if (local) tokens.push(...local.split(/[._+-]+/));
  if (ctx.name) tokens.push(...ctx.name.toLowerCase().split(/[\s.,_-]+/));
  return tokens.some((t) => t.length >= 4 && lower.includes(t));
}

export function validatePasswordPolicy(
  plain: string,
  context?: { email?: string; name?: string },
): PasswordPolicyResult {
  if (exceedsMax(plain)) return { ok: false, reason: "too_long" };
  if ([...plain].length < MIN_PASSWORD_LENGTH) return { ok: false, reason: "too_short" };
  const lower = plain.toLowerCase();
  if (isTrivialPattern(lower) || isCommon(lower) || containsContext(lower, context)) {
    return { ok: false, reason: "too_common" };
  }
  return { ok: true };
}
