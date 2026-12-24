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

const UNSERIALIZABLE = "[unserializable]";

function setOwn(obj: object, key: string, value: unknown): void {
  // defineProperty keeps a `__proto__` key as an own property instead of changing the prototype.
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function walkEntries(
  entries: Iterable<[string, unknown]>,
  ancestors: Set<object>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    const r = SENSITIVE_KEYS.has(k.toLowerCase()) ? REDACTED : walk(v, ancestors);
    if (r !== undefined) setOwn(out, k, r);
  }
  return out;
}

function walk(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return CIRCULAR;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => walk(v, ancestors) ?? null);
    if (value instanceof Map) {
      return [...value.entries()].map(([k, v]) => [walk(k, ancestors) ?? null, walk(v, ancestors) ?? null]);
    }
    if (value instanceof Set) return [...value].map((v) => walk(v, ancestors) ?? null);
    if (value instanceof Error) {
      const own = Object.entries(value);
      return walkEntries(
        [["name", value.name], ["message", value.message], ["stack", value.stack], ...own],
        ancestors,
      );
    }
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") {
      try {
        return walk((toJSON as () => unknown).call(value), ancestors);
      } catch {
        return UNSERIALIZABLE;
      }
    }
    return walkEntries(Object.entries(value), ancestors);
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Deep-copies `value` for audit storage: values under sensitive keys (case-insensitive) become
 * "[redacted]", Dates become ISO strings (invalid -> null), bigints become strings, cycles become
 * "[circular]", Map/Set become arrays, Error becomes {name,message,stack,...props}, `toJSON` is honoured,
 * functions/symbols are dropped. The result always survives JSON.stringify.
 * Never mutates the input. Outbox payloads are NOT passed through this; they must never contain secrets.
 */
export function redactForAudit(value: unknown): unknown {
  return walk(value, new Set());
}
