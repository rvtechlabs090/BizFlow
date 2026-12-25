import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { processOutboxBatch, safeErr } from "@/modules/core";
import { registerEventHandlers } from "@/app/_lib/eventBootstrap";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function bearerMatches(header: string | null, secret: string): boolean {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  const given = Buffer.from(m?.[1] ?? "", "utf8");
  const want = Buffer.from(secret, "utf8");
  // timingSafeEqual needs equal lengths; compare against a same-length zero buffer when they differ.
  const equalLength = given.length === want.length;
  const ok = timingSafeEqual(equalLength ? given : Buffer.alloc(want.length), want);
  return ok && equalLength && m !== null;
}

/** Scheduler entry point: processes pending outbox events. Secret-protected; invisible when unconfigured. */
export async function POST(req: Request) {
  const secret = env.EVENTS_CRON_SECRET;
  if (!secret) return new NextResponse(null, { status: 404, headers: NO_STORE });
  if (!bearerMatches(req.headers.get("authorization"), secret)) {
    return NextResponse.json({ ok: false }, { status: 401, headers: NO_STORE });
  }
  try {
    registerEventHandlers();
    const result = await processOutboxBatch({ limitPerTenant: 50 });
    return NextResponse.json({ ok: true, ...result }, { status: 200, headers: NO_STORE });
  } catch (err) {
    logger.error("outbox batch failed", safeErr(err));
    return NextResponse.json({ ok: false }, { status: 500, headers: NO_STORE });
  }
}
