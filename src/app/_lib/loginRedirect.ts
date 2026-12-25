import { safeRedirectTarget } from "./safeRedirect";

/** Pages that must never become a return target (they would loop or are pre-tenant flows). */
const AUTH_PATHS = /^\/(login|register|select-workspace|onboarding|suspended|forgot-password|reset-password|verify|accept-invite)(?:[/?#]|$)/;

/** A sanitised in-app return path, or null when there is nothing worth returning to. */
export function safeReturnPath(raw: string | null | undefined): string | null {
  const t = safeRedirectTarget(raw, "");
  if (t === "" || t === "/" || AUTH_PATHS.test(t)) return null;
  return t;
}

function withNext(base: string, raw: string | null | undefined): string {
  const next = safeReturnPath(raw);
  return next ? `${base}?next=${encodeURIComponent(next)}` : base;
}

/** `/login`, carrying the deep link the user was after when it is safe to do so. */
export const buildLoginUrl = (raw: string | null | undefined): string => withNext("/login", raw);

/** `/select-workspace`, carrying the deep link to apply after a workspace is chosen. */
export const buildSelectWorkspaceUrl = (raw: string | null | undefined): string =>
  withNext("/select-workspace", raw);

/** `x-pathname` is only meaningful when `proxy.ts` ran (it also sets `x-nonce`); otherwise it is client-supplied. */
export function trustedPathname(get: (name: string) => string | null): string | null {
  return get("x-nonce") ? get("x-pathname") : null;
}
