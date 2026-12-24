import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { hash } from "@node-rs/argon2";
import { newId } from "@/lib/ids";
import { RateLimitedError } from "@/lib/errors";
import { memberships, tenants, users } from "@/modules/core/db/schema";
import { hashPassword } from "@/modules/core/auth/password";
import { login } from "@/modules/core/auth/login";
import { resolveSession } from "@/modules/core/auth/session";
import { normalizeEmail } from "@/modules/core/auth/normalizeEmail";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const PW = "correct horse battery";

describe("login", () => {
  let t: TestDatabase;
  let pwHash: string;
  let n = 0;
  const ip = () => `10.0.0.${++n}`;
  const attempt = (email: string, password = PW, d?: Parameters<typeof login>[2], addr = ip()) =>
    login(t.appDb, { email, password, ip: addr, userAgent: "ua" }, d);

  async function mkUser(email: string, over: Partial<typeof users.$inferInsert> = {}) {
    const id = newId();
    await t.migratorDb.insert(users).values({
      id, email, name: "U", passwordHash: pwHash, emailVerifiedAt: new Date(), ...over,
    });
    return id;
  }
  async function mkTenant(userId: string, name: string, status: "active" | "suspended") {
    const tenantId = newId();
    await t.migratorDb.insert(tenants).values({ id: tenantId, name, status });
    await asTenant(t.migratorDb, tenantId, (tx) =>
      tx.insert(memberships).values({ tenantId, userId, status: "active" }),
    );
    return tenantId;
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    pwHash = await hashPassword(PW);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("normalizeEmail trims, lowercases, NFKC", () => {
    expect(normalizeEmail("  Bob@X.COM ")).toBe("bob@x.com");
    expect(normalizeEmail("ＢＯＢ@x.com")).toBe("bob@x.com");
  });

  it("succeeds with normalized email; single usable membership becomes active tenant", async () => {
    const uid = await mkUser("one@x.test");
    const tid = await mkTenant(uid, "One", "active");
    await mkTenant(uid, "Gone", "suspended");
    const r = await attempt("  One@X.test ");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.memberships).toEqual([{ membershipId: expect.any(String), tenantId: tid, tenantName: "One" }]);
    const s = await resolveSession(t.appDb, r.token);
    expect(s).toMatchObject({ userId: uid, activeTenantId: tid });
  });

  it("0 or 2+ usable memberships leave active tenant null", async () => {
    const u0 = await mkUser("zero@x.test");
    const r0 = await attempt("zero@x.test");
    expect(r0.ok && r0.memberships).toEqual([]);
    const u2 = await mkUser("two@x.test");
    await mkTenant(u2, "A2", "active");
    await mkTenant(u2, "B2", "active");
    const r2 = await attempt("two@x.test");
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.memberships).toHaveLength(2);
    expect((await resolveSession(t.appDb, r2.token))!.activeTenantId).toBeNull();
    void u0;
  });

  it("all failure paths return the identical shape; dummyVerify runs for unknown email", async () => {
    await mkUser("wp@x.test");
    await mkUser("unv@x.test", { emailVerifiedAt: null });
    await mkUser("dis@x.test", { status: "disabled" });
    await mkUser("lock@x.test", { lockedUntil: new Date(Date.now() + 600_000) });
    const spy = vi.fn(async () => {});
    const results = [
      await attempt("nobody@x.test", PW, { dummyVerify: spy }),
      await attempt("wp@x.test", "wrong password!!"),
      await attempt("unv@x.test"),
      await attempt("dis@x.test"),
      await attempt("lock@x.test"),
    ];
    for (const r of results) expect(r).toEqual({ ok: false });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("11th attempt is locked even with the correct password; success resets counter", async () => {
    const uid = await mkUser("brute@x.test");
    for (let i = 0; i < 10; i++) expect(await attempt("brute@x.test", "bad bad bad bad")).toEqual({ ok: false });
    const [u] = await t.migratorDb.select().from(users).where(eq(users.id, uid));
    expect(u!.lockedUntil).not.toBeNull();
    expect(await attempt("brute@x.test")).toEqual({ ok: false });

    const uid2 = await mkUser("reset@x.test");
    for (let i = 0; i < 5; i++) await attempt("reset@x.test", "bad bad bad bad");
    expect((await attempt("reset@x.test")).ok).toBe(true);
    const [u2] = await t.migratorDb.select().from(users).where(eq(users.id, uid2));
    expect(u2!.failedLogins).toBe(0);
    expect(u2!.lastLoginAt).not.toBeNull();
  });

  it("lock expires", async () => {
    await mkUser("exp@x.test", { lockedUntil: new Date(Date.now() - 1000), failedLogins: 10 });
    expect((await attempt("exp@x.test")).ok).toBe(true);
  });

  it("IP throttle raises RateLimitedError", async () => {
    await mkUser("ipt@x.test");
    const same = "9.9.9.9";
    const limits = { ip: { max: 2, windowSec: 900 }, acct: { max: 100, windowSec: 900 } };
    await attempt("ipt@x.test", PW, { limits }, same);
    await attempt("ipt@x.test", PW, { limits }, same);
    expect(await rejection(attempt("ipt@x.test", PW, { limits }, same))).toBeInstanceOf(RateLimitedError);
  });

  it("account throttle applies even to unknown emails (no enumeration)", async () => {
    const limits = { ip: { max: 100, windowSec: 900 }, acct: { max: 1, windowSec: 900 } };
    await attempt("ghost@x.test", PW, { limits });
    expect(await rejection(attempt("ghost@x.test", PW, { limits }))).toBeInstanceOf(RateLimitedError);
  });

  it("rehashes a weak hash on success", async () => {
    const weak = await hash(PW, { memoryCost: 8192, timeCost: 1, parallelism: 1 });
    const uid = await mkUser("weak@x.test", { passwordHash: weak });
    expect((await attempt("weak@x.test")).ok).toBe(true);
    const [u] = await t.migratorDb.select().from(users).where(eq(users.id, uid));
    expect(u!.passwordHash).not.toBe(weak);
    expect(u!.passwordHash).toContain("m=19456");
    expect((await attempt("weak@x.test")).ok).toBe(true);
  });
});
