/**
 * Restricts post-login redirect targets to same-origin relative paths (open-redirect defence).
 * Accepts only strings that start with a single "/" followed by a non-"/" , "\" character and contain
 * no scheme, control characters or backslashes; everything else falls back.
 */
export function safeRedirectTarget(raw: unknown, fallback = "/dashboard"): string {
  if (typeof raw !== "string") return fallback;
  const v = raw.trim();
  if (v.length === 0 || v.length > 2048) return fallback;
  if (!v.startsWith("/")) return fallback;
  if (v.startsWith("//") || v.includes("\\")) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(v)) return fallback;
  // Percent-encoded slashes/backslashes after the leading "/" can be decoded into "//" or "/\" by
  // some intermediaries; reject those too.
  if (/^\/(%2f|%5c)/i.test(v)) return fallback;
  try {
    const u = new URL(v, "http://localhost");
    if (u.origin !== "http://localhost") return fallback;
  } catch {
    return fallback;
  }
  return v;
}
