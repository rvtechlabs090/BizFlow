import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { env } from "@/lib/env";
import { RateLimitedError, ValidationError } from "@/lib/errors";
import { emailTokens, users } from "@/modules/core/db/schema";
import { registerUser } from "@/modules/core/auth/registration";
import { verifyEmail } from "@/modules/core/auth/emailFlows";
import { createMemoryMailer } from "@/modules/core/auth/mailer";
import { hashToken } from "@/modules/core/auth/tokens";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const PW = "correct horse battery";
const tokenOf = (text: string) => /token=([^\s&"]+)/.exec(text)![1]!;

describe("registerUser", () => {
  let t: TestDatabase;
  let n = 0;
  const ip = () => `10.1.0.${++n}`;
  const reg = (m: ReturnType<typeof createMemoryMailer>, email: string, over: object = {}, addr = ip()) =>
    registerUser(t.appDb, m, { name: "Bob Perera", email, password: PW, ip: addr, ...over });
  const rows = (email: string) => t.migratorDb.select().from(users).where(eq(users.email, email));

  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("creates an unverified active user, a hashed verify token and mails a link", async () => {
    const m = createMemoryMailer();
    expect(await reg(m, "new1@x.test")).toEqual({ ok: true });
    const [u] = await rows("new1@x.test");
    expect(u).toMatchObject({ status: "active", emailVerifiedAt: null });
    expect(u!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(m.outbox).toHaveLength(1);
    const msg = m.outbox[0]!;
    expect(msg.to).toBe("new1@x.test");
    expect(msg.text).toContain(`${env.APP_URL}/verify?token=`);
    expect(msg.text + (msg.html ?? "")).not.toContain(PW);
    const token = tokenOf(msg.text);
    const toks = await t.migratorDb.select().from(emailTokens).where(eq(emailTokens.userId, u!.id));
    expect(toks).toHaveLength(1);
    expect(toks[0]).toMatchObject({ purpose: "verify", tokenHash: hashToken(token), usedAt: null });
    expect(toks.some((r) => r.tokenHash === token)).toBe(false);
    expect(toks[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
  });

  it("Bob@X.com and bob@x.com are one account; second mails already-registered, creates no row", async () => {
    const m = createMemoryMailer();
    const a = await reg(m, "  Bob@X.com ");
    const b = await reg(m, "bob@x.com");
    expect(b).toEqual(a);
    expect(await rows("bob@x.com")).toHaveLength(1);
    expect(m.outbox).toHaveLength(2);
    expect(m.outbox[0]!.text).toContain("/verify?token=");
    expect(m.outbox[1]!.subject).toMatch(/already have/i);
    expect(m.outbox[1]!.text).not.toContain("token=");
    const toks = await t.migratorDb.select().from(emailTokens);
    const bobId = (await rows("bob@x.com"))[0]!.id;
    expect(toks.filter((r) => r.userId === bobId)).toHaveLength(1);
  });

  it("existing email returns the same value and goes through the throttle", async () => {
    const m = createMemoryMailer();
    await reg(m, "thr@x.test");
    const a = "10.9.9.9";
    const r = [];
    for (let i = 0; i < 10; i++) r.push(await reg(m, "thr@x.test", {}, a).catch((e) => e));
    // email limit is 5/hour: attempts beyond it (new + existing alike) are rate limited
    expect(r.filter((x) => x instanceof RateLimitedError).length).toBeGreaterThan(0);
    expect(r[0]).toEqual({ ok: true });
  });

  it("throttles by ip", async () => {
    const m = createMemoryMailer();
    const a = "10.8.8.8";
    let err: unknown;
    for (let i = 0; i < 11; i++) {
      err = await reg(m, `ipthr${i}@x.test`, {}, a).catch((e) => e);
    }
    expect(err).toBeInstanceOf(RateLimitedError);
  });

  it("weak password -> ValidationError with a field error, no user, no mail", async () => {
    const m = createMemoryMailer();
    for (const password of ["short", "password123456"]) {
      const e = await rejection(reg(m, "weak@x.test", { password }));
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors.password?.[0]).toBeTruthy();
    }
    const e2 = await rejection(reg(m, "not-an-email"));
    expect((e2 as ValidationError).fieldErrors.email).toBeDefined();
    const e3 = await rejection(reg(m, "n@x.test", { name: "A" }));
    expect((e3 as ValidationError).fieldErrors.name).toBeDefined();
    expect(await rows("weak@x.test")).toHaveLength(0);
    expect(m.outbox).toHaveLength(0);
  });

  it("5 concurrent registrations of one email: exactly one row, no throw", async () => {
    const m = createMemoryMailer();
    const res = await Promise.allSettled(
      Array.from({ length: 5 }, () => reg(m, "race@x.test")),
    );
    expect(res.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await rows("race@x.test")).toHaveLength(1);
    expect(m.outbox.filter((x) => x.text.includes("/verify?token="))).toHaveLength(1);
    expect(m.outbox).toHaveLength(5);
  });

  it("verify token works once, fails after 24h, fails when reused, same shape", async () => {
    const m = createMemoryMailer();
    await reg(m, "v1@x.test");
    const token = tokenOf(m.outbox[0]!.text);
    expect(await verifyEmail(t.appDb, token)).toEqual({ ok: true });
    expect((await rows("v1@x.test"))[0]!.emailVerifiedAt).not.toBeNull();
    const reused = await verifyEmail(t.appDb, token);
    expect(reused).toEqual({ ok: false });

    await reg(m, "v2@x.test");
    const t2 = tokenOf(m.outbox[1]!.text);
    const late = () => new Date(Date.now() + 24 * 3_600_000 + 1000);
    const expired = await verifyEmail(t.appDb, t2, late);
    expect(expired).toEqual(reused);
    expect((await rows("v2@x.test"))[0]!.emailVerifiedAt).toBeNull();
    expect(await verifyEmail(t.appDb, "nonsense")).toEqual(reused);
    // still valid inside the window
    expect(await verifyEmail(t.appDb, t2, () => new Date(Date.now() + 23 * 3_600_000))).toEqual({ ok: true });
  });

  it("concurrent double-submit of a verify token: exactly one ok", async () => {
    const m = createMemoryMailer();
    await reg(m, "v3@x.test");
    const token = tokenOf(m.outbox[0]!.text);
    const r = await Promise.all([verifyEmail(t.appDb, token), verifyEmail(t.appDb, token)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
  });
});
