import "server-only";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";

export type RequestMeta = { ip: string; requestId: string; userAgent: string };

/** Client ip (first `x-forwarded-for` hop, else "unknown"), request id and user agent. */
export async function getRequestMeta(): Promise<RequestMeta> {
  const h = await headers();
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const requestId = h.get("x-request-id")?.slice(0, 128) || randomUUID();
  const userAgent = (h.get("user-agent") ?? "").slice(0, 255);
  return { ip, requestId, userAgent };
}
