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

const MAX_DEPTH = 32;
const MAX_DEPTH_MARK = "[max-depth]";

function isSensitive(k: string): boolean {
  return SENSITIVE_KEYS.has(k.toLowerCase());
}

function walkEntries(
  entries: Iterable<[string, unknown]>,
  ancestors: Set<object>,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    const r = isSensitive(k) ? REDACTED : walk(v, ancestors, depth + 1);
    if (r !== undefined) setOwn(out, k, r);
  }
  return out;
}

/** Own enumerable entries; a property whose getter throws yields "[unserializable]" instead of aborting. */
function safeEntries(value: object): [string, unknown][] {
  return Object.keys(value).map((k): [string, unknown] => {
    try {
      return [k, (value as Record<string, unknown>)[k]];
    } catch {
      return [k, UNSERIALIZABLE];
    }
  });
}

function walk(value: unknown, ancestors: Set<object>, depth: number): unknown {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (value === null || typeof value !== "object") return value;
  if (depth > MAX_DEPTH) return MAX_DEPTH_MARK;
  if (ancestors.has(value)) return CIRCULAR;
  ancestors.add(value);
  try {
    return walkObject(value, ancestors, depth);
  } catch {
    // Hostile input (throwing Proxy trap, etc.): an audit write must never abort the transaction.
    return UNSERIALIZABLE;
  } finally {
    ancestors.delete(value);
  }
}

function walkObject(value: object, ancestors: Set<object>, depth: number): unknown {
  const next = depth + 1;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (Array.isArray(value)) return value.map((v) => walk(v, ancestors, next) ?? null);
  if (value instanceof Map) {
    const entries = [...value.entries()];
    if (entries.every(([k]) => typeof k === "string")) {
      return walkEntries(entries as [string, unknown][], ancestors, depth);
    }
    return entries.map(([k, v]) => [
      typeof k === "string" && isSensitive(k) ? k : (walk(k, ancestors, next) ?? null),
      typeof k === "string" && isSensitive(k) ? REDACTED : (walk(v, ancestors, next) ?? null),
    ]);
  }
  if (value instanceof Set) return [...value].map((v) => walk(v, ancestors, next) ?? null);
  if (value instanceof Error) {
    return walkEntries(
      [["name", value.name], ["message", value.message], ["stack", value.stack], ...safeEntries(value)],
      ancestors,
      depth,
    );
  }
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === "function") {
    return walk((toJSON as () => unknown).call(value), ancestors, next);
  }
  return walkEntries(safeEntries(value), ancestors, depth);
}

/**
 * Deep-copies `value` for audit storage: values under sensitive keys (case-insensitive) become
 * "[redacted]", Dates become ISO strings (invalid -> null), bigints become strings, cycles become
 * "[circular]", Map/Set become arrays, Error becomes {name,message,stack,...props}, `toJSON` is honoured,
 * functions/symbols are dropped. The result always survives JSON.stringify.
 * Never mutates the input. Outbox payloads are NOT passed through this; they must never contain secrets.
 */
export function redactForAudit(value: unknown): unknown {
  return walk(value, new Set(), 0);
}
