import { logger } from "@/lib/logger";
import { ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import type { RequestContext } from "@/modules/core";

export type OpenedFile = { data: Buffer; mime: string; fileName: string };

const BASE_HEADERS = { "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" } as const;

const json = (status: number, body: Record<string, string>): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, "Content-Type": "application/json" } });

/** RFC 5987 value: also escapes the characters `encodeURIComponent` leaves alone. */
export const encodeFileName = (name: string): string =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function contentDisposition(kind: "attachment" | "inline", fileName: string): string {
  return `${kind}; filename*=UTF-8''${encodeFileName(fileName)}`;
}

/** Value of cookie `name` in a `Cookie` header. */
export function cookieValue(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Server-side log only; the client always gets the generic body. */
const logFailure = (msg: string, err: unknown) =>
  logger.error(msg, { error: err instanceof Error ? err.message : "unknown" });

/**
 * Permission-checked file download. No session -> 401 JSON; every unreadable file (out of scope,
 * other tenant, hidden from the employee, missing permission, bad id) -> 404.
 */
export async function respondWithFile(
  loadCtx: () => Promise<RequestContext>,
  open: (ctx: RequestContext) => Promise<OpenedFile>,
  disposition: "attachment" | "inline",
): Promise<Response> {
  let ctx: RequestContext;
  try {
    ctx = await loadCtx();
  } catch (err) {
    if (err instanceof UnauthenticatedError) return json(401, { error: "Unauthenticated" });
    if (err instanceof ForbiddenError) return json(403, { error: "Forbidden" });
    logFailure("file request context failed", err);
    return json(500, { error: "Server error" });
  }
  try {
    const f = await open(ctx);
    return new Response(new Uint8Array(f.data), {
      status: 200,
      headers: {
        ...BASE_HEADERS,
        "Content-Type": f.mime,
        "Content-Length": String(f.data.length),
        "Content-Disposition": contentDisposition(disposition, f.fileName),
      },
    });
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof ForbiddenError || err instanceof ValidationError) {
      return json(404, { error: "Not found" });
    }
    logFailure("file download failed", err);
    return json(500, { error: "Server error" });
  }
}
