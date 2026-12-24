const REDACTED = "[redacted]";
const CIRCULAR = "[circular]";

/** Lower-cased key names whose values are never stored in the audit log. */
const SENSITIVE_KEYS: ReadonlySet<string> = new Set(
  [
    "password",
    "password_hash",
    "passwordHash",
    "token",
    "token_hash",
    "tokenHash",
    "secret",
    "mfa_secret",
    "authorization",
    "cookie",
    "bank_account_no",
    "bankAccountNo",
    "nic",
  ].map((k) => k.toLowerCase()),
);

function walk(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return CIRCULAR;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => walk(v, ancestors));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? REDACTED : walk(v, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Deep-copies `value` for audit storage: values under sensitive keys (case-insensitive) become
 * "[redacted]", Dates become ISO strings, bigints become strings, cycles become "[circular]".
 * Never mutates the input. Outbox payloads are NOT passed through this; they must never contain secrets.
 */
export function redactForAudit(value: unknown): unknown {
  return walk(value, new Set());
}
