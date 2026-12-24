import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { env } from "@/lib/env";
import { newId } from "@/lib/ids";
import { RateLimitedError, ValidationError } from "@/lib/errors";
import { emailTokens, sessions, users } from "@/modules/core/db/schema";
import { hashPassword, verifyPassword } from "@/modules/core/auth/password";
import { createSession, resolveSession } from "@/modules/core/auth/session";
import { createMemoryMailer } from "@/modules/core/auth/mailer";
import { hashToken } from "@/modules/core/auth/tokens";
import { registerUser } from "@/modules/core/auth/registration";
import { requestPasswordReset, resetPassword, verifyEmail } from "@/modules/core/auth/emailFlows";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const OLD = "correct horse battery";
const NEW = "purple monkey dishwasher";
const tokenOf = (text: string) => /token=([^\s&"]+)/.exec(text)![1]!;

describe("password reset", () => {
  let t: TestDatabase;
  let pwHash: string;
  let n = 0;
  const ip = () => `10.2.0.${++n}`;
  const rowOf = async (id: string) =>
    (await t.migratorDb.select().from(users).where(eq(users.id, id)))[0]!;

  async function mkUser(email: string, over: Partial<typeof users.$inferInsert> = {}) {
    const id = newId();
    await t.migratorDb.insert(users).values({
      id, email, name: "Reset Person", passwordHash: pwHash, emailVerifiedAt: new Date(), ...over,
    });
    return id;
  }
  async function reset(email: string, m = createMemoryMailer()) {
    await requestPasswordReset(t.appDb, m, email, ip());
    return { m, token: m.outbox.length ? tokenOf(m.outbox[m.outbox.length - 1]!.text) : null };
  }

  beforeAll(async () => {
    t = await createTestDatabase();
    pwHash = await hashPassword(OLD);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("known user: mails a reset link whose token hash matches the DB row; raw token not stored", async () => {
    const id = await mkUser("r1@x.test");
    const { m, token } = await reset("R1@x.test ");
    expect(m.outbox).toHaveLength(1);
    expect(m.outbox[0]!.to).toBe("r1@x.test");
    expect(m.outbox[0]!.text).toContain(`${env.APP_URL}/reset-password?token=`);
    const toks = await t.migratorDb.select().from(emailTokens).where(eq(emailTokens.userId, id));
    expect(toks).toHaveLength(1);
    expect(toks[0]).toMatchObject({ purpose: "reset", tokenHash: hashToken(token!) });
    expect(toks[0]!.tokenHash).not.toBe(token);
    const ttl = toks[0]!.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(59 * 60_000);
    expect(ttl).toBeLessThanOrEqual(3_600_000);
  });

  it("unknown / unverified / disabled: no mail, same return value as a known user", async () => {
    await mkUser("r2@x.test");
    await mkUser("unver@x.test", { emailVerifiedAt: null });
    await mkUser("dis@x.test", { status: "disabled" });
    const known = await requestPasswordReset(t.appDb, createMemoryMailer(), "r2@x.test", ip());
    for (const e of ["nobody@x.test", "unver@x.test", "dis@x.test", "garbage"]) {
      const m = createMemoryMailer();
      const r = await requestPasswordReset(t.appDb, m, e, ip());
      expect(r).toBe(known);
      expect(r).toBeUndefined();
      expect(m.outbox).toHaveLength(0);
    }
  });

  it("throttles per ip and per email identically for known and unknown emails", async () => {
    await mkUser("thr@x.test");
    const attempt = async (email: string, addr: string) => {
      let c = 0;
      for (let i = 0; i < 8; i++) {
        const e = await requestPasswordReset(t.appDb, createMemoryMailer(), email, addr).then(
          () => null,
          (x) => x,
        );
        if (e) {
          expect(e).toBeInstanceOf(RateLimitedError);
          c++;
        }
      }
      return c;
    };
    expect(await attempt("thr@x.test", "10.7.0.1")).toBe(3);
    expect(await attempt("ghost@x.test", "10.7.0.2")).toBe(3);
    let err: unknown;
    for (let i = 0; i < 11; i++) {
      err = await requestPasswordReset(t.appDb, createMemoryMailer(), `ipx${i}@x.test`, "10.7.0.3").catch((e) => e);
    }
    expect(err).toBeInstanceOf(RateLimitedError);
  });

  it("a second request invalidates the first token", async () => {
    await mkUser("r3@x.test");
    const a = await reset("r3@x.test");
    const b = await reset("r3@x.test");
    expect(await resetPassword(t.appDb, a.token!, NEW)).toEqual({ ok: false });
    expect(await resetPassword(t.appDb, b.token!, NEW)).toEqual({ ok: true });
  });

  it("success: sets Argon2id hash, clears lock, revokes ALL sessions, token single-use, sends changed notice", async () => {
    const id = await mkUser("r4@x.test", { failedLogins: 7, lockedUntil: new Date(Date.now() + 3_600_000) });
    const s1 = await createSession(t.appDb, { userId: id, tenantId: null, ip: "1.1.1.1", userAgent: "a" });
    const s2 = await createSession(t.appDb, { userId: id, tenantId: null, ip: "1.1.1.2", userAgent: "b" });
    expect(await resolveSession(t.appDb, s1.token)).not.toBeNull();
    const { token } = await reset("r4@x.test");
    const m = createMemoryMailer();
    expect(await resetPassword(t.appDb, token!, NEW, undefined, m)).toEqual({ ok: true });
    const u = await rowOf(id);
    expect(await verifyPassword(u.passwordHash!, NEW)).toBe(true);
    expect(await verifyPassword(u.passwordHash!, OLD)).toBe(false);
    expect(u).toMatchObject({ failedLogins: 0, lockedUntil: null });
    expect(await resolveSession(t.appDb, s1.token)).toBeNull();
    expect(await resolveSession(t.appDb, s2.token)).toBeNull();
    const live = (await t.migratorDb.select().from(sessions).where(eq(sessions.userId, id))).filter(
      (s) => !s.revokedAt,
    );
    expect(live).toHaveLength(0);
    expect(m.outbox).toHaveLength(1);
    expect(m.outbox[0]!.to).toBe("r4@x.test");
    expect(m.outbox[0]!.text + (m.outbox[0]!.html ?? "")).not.toContain(NEW);
    expect(await resetPassword(t.appDb, token!, "another long passphrase 1")).toEqual({ ok: false });
  });

  it("weak password throws ValidationError and the token stays usable", async () => {
    await mkUser("r5@x.test");
    const { token } = await reset("r5@x.test");
    for (const pw of ["short", "password123456"]) {
      const e = await rejection(resetPassword(t.appDb, token!, pw));
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors.password?.[0]).toBeTruthy();
    }
    expect(await resetPassword(t.appDb, token!, NEW)).toEqual({ ok: true });
  });

  it("expired reset token (1h) fails with the same shape as other failures", async () => {
    await mkUser("r6@x.test");
    const { token } = await reset("r6@x.test");
    const late = () => new Date(Date.now() + 3_600_000 + 1000);
    const expired = await resetPassword(t.appDb, token!, NEW, late);
    expect(expired).toEqual({ ok: false });
    expect(await resetPassword(t.appDb, "bogus", NEW)).toEqual(expired);
  });

  it("verify token cannot reset and reset token cannot verify; same {ok:false} shape", async () => {
    const m = createMemoryMailer();
    await registerUser(t.appDb, m, { name: "Cross User", email: "cross@x.test", password: OLD, ip: ip() });
    const vtoken = tokenOf(m.outbox[0]!.text);
    const failShape = await resetPassword(t.appDb, "bogus", NEW);
    expect(await resetPassword(t.appDb, vtoken, NEW)).toEqual(failShape);
    // verify token was not consumed by the failed reset attempt
    const id = await mkUser("cross2@x.test", { emailVerifiedAt: null });
    const { token: rtoken } = await (async () => {
      // unverified users get no reset mail; verify first via direct reset-token insert
      await t.migratorDb.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, id));
      return reset("cross2@x.test");
    })();
    expect(await verifyEmail(t.appDb, rtoken!)).toEqual(failShape);
    expect(await resetPassword(t.appDb, rtoken!, NEW)).toEqual({ ok: true });
    expect(await verifyEmail(t.appDb, vtoken)).toEqual({ ok: true });
  });

  it("concurrent double-submit of one reset token: exactly one ok", async () => {
    await mkUser("r7@x.test");
    const { token } = await reset("r7@x.test");
    const r = await Promise.all([
      resetPassword(t.appDb, token!, NEW),
      resetPassword(t.appDb, token!, "second long passphrase 22"),
    ]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
  });
});
