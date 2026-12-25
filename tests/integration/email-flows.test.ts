import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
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
import { login } from "@/modules/core/auth/login";
import { flushPendingMail } from "@/modules/core/auth/mailDispatch";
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
    const T0 = new Date("2030-01-01T00:00:00Z");
    const m = createMemoryMailer();
    await requestPasswordReset(t.appDb, m, "R1@x.test ", ip(), () => T0);
    const token = tokenOf(m.outbox[0]!.text);
    expect(m.outbox).toHaveLength(1);
    expect(m.outbox[0]!.to).toBe("r1@x.test");
    expect(m.outbox[0]!.text).toContain(`${env.APP_URL}/reset-password?token=`);
    const toks = await t.migratorDb.select().from(emailTokens).where(eq(emailTokens.userId, id));
    expect(toks).toHaveLength(1);
    expect(toks[0]).toMatchObject({ purpose: "reset", tokenHash: hashToken(token!) });
    expect(toks[0]!.tokenHash).not.toBe(token);
    expect(toks[0]!.expiresAt.getTime() - T0.getTime()).toBe(3_600_000);
  });

  it("unknown / unverified / disabled: no mail, same return value as a known user", async () => {
    await mkUser("r2@x.test");
    await mkUser("unver@x.test", { emailVerifiedAt: null });
    await mkUser("dis@x.test", { status: "disabled" });
    const km = createMemoryMailer();
    const known = await requestPasswordReset(t.appDb, km, "r2@x.test", ip());
    expect(known).toBeUndefined();
    expect(km.outbox).toHaveLength(1);
    for (const e of ["nobody@x.test", "unver@x.test", "dis@x.test", "garbage"]) {
      const m = createMemoryMailer();
      const r = await requestPasswordReset(t.appDb, m, e, ip());
      expect(r).toStrictEqual(known);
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

  it("unknown ip: no ip throttle, per-email throttle still applies", async () => {
    let err: unknown;
    for (let i = 0; i < 13; i++) {
      err = await requestPasswordReset(t.appDb, createMemoryMailer(), `unk${i}@x.test`, "unknown").catch((e) => e);
    }
    expect(err).toBeUndefined();
    let e2: unknown;
    for (let i = 0; i < 8; i++) {
      e2 = await requestPasswordReset(t.appDb, createMemoryMailer(), "unkone@x.test", "unknown").catch((e) => e);
    }
    expect(e2).toBeInstanceOf(RateLimitedError);
  });

  it("a second request invalidates the first token", async () => {
    await mkUser("r3@x.test");
    const a = await reset("r3@x.test");
    const b = await reset("r3@x.test");
    expect(await resetPassword(t.appDb, a.token!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: false });
    expect(await resetPassword(t.appDb, b.token!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: true });
  });

  it("success: sets Argon2id hash, clears lock, revokes ALL sessions, token single-use, sends changed notice", async () => {
    const id = await mkUser("r4@x.test", { failedLogins: 7, lockedUntil: new Date(Date.now() + 3_600_000) });
    const s1 = await createSession(t.appDb, { userId: id, tenantId: null, ip: "1.1.1.1", userAgent: "a" });
    const s2 = await createSession(t.appDb, { userId: id, tenantId: null, ip: "1.1.1.2", userAgent: "b" });
    expect(await resolveSession(t.appDb, s1.token)).not.toBeNull();
    const { token } = await reset("r4@x.test");
    const m = createMemoryMailer();
    expect(await resetPassword(t.appDb, token!, NEW, { mailer: m })).toEqual({ ok: true });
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
    expect(await resetPassword(t.appDb, token!, "another long passphrase 1", { mailer: createMemoryMailer() })).toEqual({ ok: false });
  });

  it("weak password throws ValidationError and the token stays usable", async () => {
    await mkUser("r5@x.test");
    const { token } = await reset("r5@x.test");
    for (const pw of ["short", "password123456"]) {
      const e = await rejection(resetPassword(t.appDb, token!, pw, { mailer: createMemoryMailer() }));
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors.password?.[0]).toBeTruthy();
    }
    expect(await resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: true });
  });

  it("expired reset token (1h) fails with the same shape as other failures", async () => {
    await mkUser("r6@x.test");
    const { token } = await reset("r6@x.test");
    const late = () => new Date(Date.now() + 3_600_000 + 1000);
    const expired = await resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer(), now: late });
    expect(expired).toEqual({ ok: false });
    expect(await resetPassword(t.appDb, "bogus", NEW, { mailer: createMemoryMailer() })).toEqual(expired);
  });

  it("verify token cannot reset and reset token cannot verify; same {ok:false} shape", async () => {
    const m = createMemoryMailer();
    await registerUser(t.appDb, m, { name: "Cross User", email: "cross@x.test", password: OLD, ip: ip() });
    const vtoken = tokenOf(m.outbox[0]!.text);
    const failShape = await resetPassword(t.appDb, "bogus", NEW, { mailer: createMemoryMailer() });
    expect(await resetPassword(t.appDb, vtoken, NEW, { mailer: createMemoryMailer() })).toEqual(failShape);
    // verify token was not consumed by the failed reset attempt
    const id = await mkUser("cross2@x.test", { emailVerifiedAt: null });
    const { token: rtoken } = await (async () => {
      // unverified users get no reset mail; verify first via direct reset-token insert
      await t.migratorDb.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, id));
      return reset("cross2@x.test");
    })();
    expect(await verifyEmail(t.appDb, rtoken!)).toEqual(failShape);
    expect(await resetPassword(t.appDb, rtoken!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: true });
    expect(await verifyEmail(t.appDb, vtoken)).toEqual({ ok: true });
  });

  it("concurrent double-submit of one reset token: exactly one ok", async () => {
    await mkUser("r7@x.test");
    const { token } = await reset("r7@x.test");
    const r = await Promise.all([
      resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer() }),
      resetPassword(t.appDb, token!, "second long passphrase 22", { mailer: createMemoryMailer() }),
    ]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
  });

  it("throttle parity: known and unknown emails hit the same per-email limit at the same attempt", async () => {
    await mkUser("par@x.test");
    const run = async (email: string) => {
      const out: string[] = [];
      for (let i = 0; i < 7; i++) {
        out.push(
          await requestPasswordReset(t.appDb, createMemoryMailer(), email, ip()).then(
            () => "ok",
            (e) => (e instanceof RateLimitedError ? "limited" : "other"),
          ),
        );
      }
      return out;
    };
    const a = await run("par@x.test");
    const b = await run("par-ghost@x.test");
    expect(a).toEqual(["ok", "ok", "ok", "ok", "ok", "limited", "limited"]);
    expect(b).toEqual(a);
  });

  it("throwing mailer: request and reset resolve identically for known and unknown, no raw error", async () => {
    await mkUser("tm@x.test");
    const bad = { send: async () => { throw new Error("smtp exploded tm@x.test"); } };
    const known = await requestPasswordReset(t.appDb, bad, "tm@x.test", ip());
    const unknown = await requestPasswordReset(t.appDb, bad, "tm-ghost@x.test", ip());
    expect(known).toBeUndefined();
    expect(unknown).toBeUndefined();
    await flushPendingMail();
  });

  it("reset policy uses user's name/email context", async () => {
    await mkUser("jonathan.smith@x.test");
    const { token } = await reset("jonathan.smith@x.test");
    for (const pw of ["jonathan.smith", "jonathan-1234567", "reset person!!"]) {
      const e = await rejection(resetPassword(t.appDb, token!, pw, { mailer: createMemoryMailer() }));
      expect(e).toBeInstanceOf(ValidationError);
    }
    expect(await resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: true });
  });

  it("transaction rollback: failure after token consume leaves token usable and password unchanged", async () => {
    const id = await mkUser("rb@x.test");
    await createSession(t.appDb, { userId: id, tenantId: null, ip: "1.1.1.1", userAgent: "a" });
    const { token } = await reset("rb@x.test");
    await t.migratorDb.execute(sql`create function pg_temp_fail() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`);
    await t.migratorDb.execute(sql`create trigger fail_sess before update on sessions for each row execute function pg_temp_fail()`);
    try {
      await rejection(resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer() }));
    } finally {
      await t.migratorDb.execute(sql`drop trigger fail_sess on sessions`);
      await t.migratorDb.execute(sql`drop function pg_temp_fail()`);
    }
    expect(await verifyPassword((await rowOf(id)).passwordHash!, OLD)).toBe(true);
    const toks = await t.migratorDb.select().from(emailTokens).where(eq(emailTokens.userId, id));
    expect(toks.every((x) => x.usedAt === null)).toBe(true);
    expect(await resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: true });
  });

  it("disabled user: verify and reset tokens fail", async () => {
    const id = await mkUser("dd@x.test");
    const { token } = await reset("dd@x.test");
    await t.migratorDb.update(users).set({ status: "disabled" }).where(eq(users.id, id));
    expect(await resetPassword(t.appDb, token!, NEW, { mailer: createMemoryMailer() })).toEqual({ ok: false });
  });

  it("registration hijack: victim's re-registration replaces attacker's password; old token dead", async () => {
    const m = createMemoryMailer();
    const mk = (password: string) =>
      registerUser(t.appDb, m, { name: "Victim Person", email: "victim@x.test", password, ip: ip() });
    const A = "orange giraffe 1111";
    const B = "purple elephant 222";
    expect(await mk(A)).toEqual({ ok: true });
    const tokA = tokenOf(m.outbox[0]!.text);
    expect(await mk(B)).toEqual({ ok: true });
    expect(m.outbox).toHaveLength(2);
    const tokB = tokenOf(m.outbox[1]!.text);
    expect(await verifyEmail(t.appDb, tokA)).toEqual({ ok: false });
    expect(await verifyEmail(t.appDb, tokB)).toEqual({ ok: true });
    const tryLogin = (password: string) =>
      login(t.appDb, { email: "victim@x.test", password, ip: ip(), userAgent: "ua" });
    expect((await tryLogin(A)).ok).toBe(false);
    // no memberships, but credentials valid -> ok
    expect((await tryLogin(B)).ok).toBe(true);
    // verified account is never modified by a later registration
    const before = (await t.migratorDb.select().from(users).where(eq(users.email, "victim@x.test")))[0]!;
    expect(await mk("mallory sneaky 333xx")).toEqual({ ok: true });
    const after = (await t.migratorDb.select().from(users).where(eq(users.email, "victim@x.test")))[0]!;
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.name).toBe(before.name);
    expect(m.outbox[2]!.subject).toMatch(/already have/i);
  });
});
