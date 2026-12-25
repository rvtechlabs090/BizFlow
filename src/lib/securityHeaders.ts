export type SecurityHeaderOptions = {
  /** Per-request CSP nonce (base64). Next.js stamps it on its own inline/bootstrap scripts. */
  nonce: string;
  /** Production hardening (HSTS, upgrade-insecure-requests, no eval, no websocket sources). */
  isProd: boolean;
};

/**
 * Security response headers (no auth logic). Pure so it can be unit-tested.
 *
 * - Scripts: nonce + 'strict-dynamic', never 'unsafe-inline'. Dev additionally needs 'unsafe-eval'
 *   (React debugging) and websocket connections (HMR).
 * - Styles keep 'unsafe-inline': Tailwind/Next/base-ui emit inline style attributes that a nonce
 *   cannot cover; script execution is the XSS-critical directive and stays strict.
 */
export function buildSecurityHeaders({ nonce, isProd }: SecurityHeaderOptions): Record<string, string> {
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProd ? "" : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${isProd ? "" : " ws: wss:"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isProd ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const headers: Record<string, string> = {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "X-Frame-Options": "DENY",
  };
  if (isProd) headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains";
  return headers;
}

/** 128-bit random nonce, base64 (Web Crypto: works in the proxy runtime). */
export function generateNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
