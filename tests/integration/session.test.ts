import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { ForbiddenError, RateLimitedError } from "@/lib/errors";
import { memberships, sessions, tenants, users } from "@/modules/core/db/schema";
import { hashToken } from "@/modules/core/auth/tokens";
import {
  createSession,
  resolveSession,
  revokeAllForUser,
  revokeSession,
  setActiveTenant,
  sessionCookieOptions,
} from "@/modules/core/auth/session";
import { checkThrottle } from "@/modules/core/auth/throttle";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const H = 3_600_000;
const D = 24 * H;

describe("sessions", () => {
  let t: TestDatabase;
  const userId = newId();
  const tenantOk = newId();
  const tenantSusp = newId();
  const stranger = newId();
  const t0 = new Date("2030-01-01T00:00:00Z");
  const at = (ms: number) => () => new Date(t0.getTime() + ms);
  const base = { userId, tenantId: null, ip: "1.1.1.1", userAgent: "ua" };

  beforeAll(async () => {
    t = await createTestDatabase();
    const db = t.migratorDb;
    await db.insert(tenants).values([
      { id: tenantOk, name: "Ok", status: "active" },
      { id: tenantSusp, name: "Susp", status: "suspended" },
    ]);
    await db.insert(users).values([
      { id: userId, email: "s@x.test", name: "S" },
      { id: stranger, email: "str@x.test", name: "Str" },
    ]);
    await asTenant(db, tenantOk, (tx) =>
      tx.insert(memberships).values({ tenantId: tenantOk, userId, status: "active" }),
    );
    await asTenant(db, tenantSusp, (tx) =>
      tx.insert(memberships).values({ tenantId: tenantSusp, userId, status: "active" }),
    );
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("stores only the SHA-256 hash of the token", async () => {
    const { token } = await createSession(t.appDb, base, at(0));
    const rows = await t.migratorDb.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token)));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(token);
  });

  it("resolves a fresh session, never exposing the token hash", async () => {
    const { token } = await createSession(t.appDb, base, at(0));
    const r = await resolveSession(t.appDb, token, { now: at(1000) });
    expect(r).toEqual({ sessionId: expect.any(String), userId, activeTenantId: null });
  });

  it("unknown token resolves to null", async () => {
    expect(await resolveSession(t.appDb, "nope", { now: at(0) })).toBeNull();
  });

  it("idle expiry at 8h, kept alive by activity", async () => {
    const { token } = await createSession(t.appDb, base, at(0));
    expect(await resolveSession(t.appDb, token, { now: at(7 * H) })).not.toBeNull();
    expect(await resolveSession(t.appDb, token, { now: at(14.9 * H) })).not.toBeNull();
    expect(await resolveSession(t.appDb, token, { now: at(14.9 * H + 8 * H + 1000) })).toBeNull();
  });

  it("absolute expiry at 14d even when active", async () => {
    const { token, expiresAt } = await createSession(t.appDb, base, at(0));
    expect(expiresAt.getTime()).toBe(t0.getTime() + 14 * D);
    for (let h = 6; h < 14 * 24; h += 6) {
      expect(await resolveSession(t.appDb, token, { now: at(h * H) })).not.toBeNull();
    }
    expect(await resolveSession(t.appDb, token, { now: at(14 * D + 1000) })).toBeNull();
  });

  it("touches last_seen_at only when older than 60s", async () => {
    const { token } = await createSession(t.appDb, base, at(0));
    const seen = async () =>
      (await t.migratorDb.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token))))[0]!
        .lastSeenAt.getTime();
    await resolveSession(t.appDb, token, { now: at(30_000) });
    expect(await seen()).toBe(t0.getTime());
    await resolveSession(t.appDb, token, { now: at(61_000) });
    expect(await seen()).toBe(t0.getTime() + 61_000);
  });

  it("revokeSession invalidates one session; revokeAllForUser invalidates all", async () => {
    const a = await createSession(t.appDb, base, at(0));
    const b = await createSession(t.appDb, base, at(0));
    const c = await createSession(t.appDb, base, at(0));
    const ra = await resolveSession(t.appDb, a.token, { now: at(1) });
    await revokeSession(t.appDb, ra!.sessionId);
    expect(await resolveSession(t.appDb, a.token, { now: at(2) })).toBeNull();
    expect(await resolveSession(t.appDb, b.token, { now: at(2) })).not.toBeNull();
    await revokeAllForUser(t.appDb, userId);
    expect(await resolveSession(t.appDb, b.token, { now: at(3) })).toBeNull();
    expect(await resolveSession(t.appDb, c.token, { now: at(3) })).toBeNull();
  });

  it("kind mismatch resolves to null", async () => {
    const tenantS = await createSession(t.appDb, base, at(0));
    const platS = await createSession(t.appDb, { ...base, kind: "platform" }, at(0));
    expect(await resolveSession(t.appDb, tenantS.token, { kind: "platform", now: at(1) })).toBeNull();
    expect(await resolveSession(t.appDb, platS.token, { now: at(1) })).toBeNull();
    expect(await resolveSession(t.appDb, platS.token, { kind: "platform", now: at(1) })).not.toBeNull();
  });

  it("setActiveTenant requires an active membership in an active tenant", async () => {
    const { token } = await createSession(t.appDb, base, at(0));
    const r = (await resolveSession(t.appDb, token, { now: at(1) }))!;
    expect(await rejection(setActiveTenant(t.appDb, r.sessionId, newId()))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(setActiveTenant(t.appDb, r.sessionId, tenantSusp))).toBeInstanceOf(ForbiddenError);
    await setActiveTenant(t.appDb, r.sessionId, tenantOk);
    expect((await resolveSession(t.appDb, token, { now: at(2) }))!.activeTenantId).toBe(tenantOk);
    const s2 = await createSession(t.appDb, { ...base, userId: stranger }, at(0));
    const r2 = (await resolveSession(t.appDb, s2.token, { now: at(1) }))!;
    expect(await rejection(setActiveTenant(t.appDb, r2.sessionId, tenantOk))).toBeInstanceOf(ForbiddenError);
  });

  it("cookie options", () => {
    expect(sessionCookieOptions("tenant", true)).toMatchObject({
      name: "__Host-bizos_session", httpOnly: true, secure: true, sameSite: "lax", path: "/",
    });
    expect(sessionCookieOptions("platform", true).name).toBe("__Host-bizos_platform");
    expect(sessionCookieOptions("tenant", false)).toMatchObject({ name: "bizos_session", secure: false });
  });
});

describe("checkThrottle", () => {
  let t: TestDatabase;
  const t0 = new Date("2030-01-01T00:00:00Z");
  const lim = { max: 3, windowSec: 60 };
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 10 });
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("throws RateLimitedError past max and resets after the window", async () => {
    for (let i = 0; i < 3; i++) await checkThrottle(t.appDb, "k1", lim, () => t0);
    const err = await rejection(checkThrottle(t.appDb, "k1", lim, () => new Date(t0.getTime() + 10_000)));
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).retryAfterSec).toBe(50);
    await checkThrottle(t.appDb, "k1", lim, () => new Date(t0.getTime() + 61_000));
  });

  it("is atomic under concurrency", async () => {
    const res = await Promise.allSettled(
      Array.from({ length: 20 }, () => checkThrottle(t.appDb, "k2", { max: 7, windowSec: 60 }, () => t0)),
    );
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(7);
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(13);
  });
});
