import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { pingDb } from "@/modules/core";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await pingDb();
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    logger.error("health check failed", { err });
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
