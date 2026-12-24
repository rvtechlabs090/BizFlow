const SENSITIVE = new Set(["password", "token", "authorization", "cookie"]);

export function redact(value: unknown, ancestors: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return "[circular]";
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((v) => redact(v, ancestors));
    const entries: Array<[string, unknown]> = Object.entries(value as Record<string, unknown>);
    if (value instanceof Error) {
      entries.unshift(["name", value.name], ["message", value.message], ["stack", value.stack]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = SENSITIVE.has(k.toLowerCase()) ? "[REDACTED]" : redact(v, ancestors);
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

type Fields = Record<string, unknown>;

function emit(level: "info" | "warn" | "error", msg: string, fields?: Fields) {
  const line = JSON.stringify({
    ...(fields ? (redact(fields) as Fields) : {}),
    level,
    msg,
    time: new Date().toISOString(),
  });
  console[level](line);
}

export const logger = {
  info: (msg: string, fields?: Fields) => emit("info", msg, fields),
  warn: (msg: string, fields?: Fields) => emit("warn", msg, fields),
  error: (msg: string, fields?: Fields) => emit("error", msg, fields),
};
