import { describe, expect, it } from "vitest";
import { redactForAudit } from "./redact";

describe("redactForAudit", () => {
  it("redacts sensitive keys case-insensitively, including nested and in arrays", () => {
    const input = {
      Password: "p",
      password_hash: "h",
      passwordHash: "h",
      TOKEN: "t",
      token_hash: "x",
      tokenHash: "x",
      secret: "s",
      mfa_secret: "m",
      Authorization: "Bearer x",
      cookie: "c",
      bankAccountNo: "123",
      bank_account_no: "123",
      NIC: "991234567V",
      keep: "ok",
      nested: { user: { token: "t", name: "n" } },
      list: [{ secret: "s", id: 1 }, "plain"],
    };
    const out = redactForAudit(input) as Record<string, unknown>;
    for (const k of [
      "Password", "password_hash", "passwordHash", "TOKEN", "token_hash", "tokenHash",
      "secret", "mfa_secret", "Authorization", "cookie", "bankAccountNo", "bank_account_no", "NIC",
    ]) {
      expect(out[k]).toBe("[redacted]");
    }
    expect(out.keep).toBe("ok");
    expect(out.nested).toEqual({ user: { token: "[redacted]", name: "n" } });
    expect(out.list).toEqual([{ secret: "[redacted]", id: 1 }, "plain"]);
  });

  it("does not mutate the input", () => {
    const input = { password: "p", a: { token: "t" }, l: [{ secret: "s" }] };
    const snapshot = JSON.parse(JSON.stringify(input));
    redactForAudit(input);
    expect(input).toEqual(snapshot);
  });

  it("converts Date to ISO string and bigint to string", () => {
    const out = redactForAudit({ d: new Date("2026-01-02T03:04:05.000Z"), n: BigInt(12) });
    expect(out).toEqual({ d: "2026-01-02T03:04:05.000Z", n: "12" });
  });

  it("handles cycles without throwing", () => {
    const a: Record<string, unknown> = { name: "a" };
    a.self = a;
    const out = redactForAudit(a) as Record<string, unknown>;
    expect(out.name).toBe("a");
    expect(out.self).toBe("[circular]");
  });

  it("passes primitives and null through; undefined stays undefined", () => {
    expect(redactForAudit(null)).toBeNull();
    expect(redactForAudit(5)).toBe(5);
    expect(redactForAudit("x")).toBe("x");
    expect(redactForAudit(undefined)).toBeUndefined();
  });

  it("does not treat a shared (non-cyclic) reference as circular", () => {
    const shared = { v: 1 };
    expect(redactForAudit({ a: shared, b: shared })).toEqual({ a: { v: 1 }, b: { v: 1 } });
  });

  it("redacts the whole value under a sensitive key, even objects", () => {
    expect(redactForAudit({ password: { a: 1 }, list: [{ token: [1, 2] }] })).toEqual({
      password: "[redacted]",
      list: [{ token: "[redacted]" }],
    });
  });

  it("marks a cycle through an array", () => {
    const o: { arr: unknown[] } = { arr: [] };
    o.arr.push(o);
    expect(redactForAudit(o)).toEqual({ arr: ["[circular]"] });
  });

  it("keeps a __proto__ key as own data and redacts sensitive keys beneath it", () => {
    const input = JSON.parse('{"__proto__": {"x": 1, "password": "p"}, "ok": 2}');
    const out = redactForAudit(input) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(out, "__proto__")).toBe(true);
    expect(JSON.parse(JSON.stringify(out))).toEqual(
      JSON.parse('{"__proto__": {"x": 1, "password": "[redacted]"}, "ok": 2}'),
    );
  });

  it("handles invalid Date, Map, Set, Error and toJSON values", () => {
    expect(redactForAudit(new Date(NaN))).toBeNull();
    expect(redactForAudit(new Map([["a", { token: "t" }]]))).toEqual({ a: { token: "[redacted]" } });
    expect(redactForAudit(new Set([1, 2]))).toEqual([1, 2]);
    const e = Object.assign(new Error("bad"), { secret: "s", code: 7 }) as Error;
    const out = redactForAudit(e) as Record<string, unknown>;
    expect(out).toMatchObject({ name: "Error", message: "bad", secret: "[redacted]", code: 7 });
    expect(redactForAudit({ u: new URL("https://x.test/a") })).toEqual({ u: "https://x.test/a" });
    expect(redactForAudit({ d: { toJSON: () => ({ v: "1.5", password: "p" }) } })).toEqual({
      d: { v: "1.5", password: "[redacted]" },
    });
    expect(redactForAudit({ d: { toJSON: () => { throw new Error("x"); } } })).toEqual({
      d: "[unserializable]",
    });
  });

  it("drops functions/symbols in objects, nulls them in arrays, and top-level gives undefined", () => {
    expect(redactForAudit({ f: () => 1, s: Symbol("x"), u: undefined, k: 1 })).toEqual({ k: 1 });
    expect(redactForAudit([() => 1, Symbol("x")])).toEqual([null, null]);
    expect(redactForAudit(() => 1)).toBeUndefined();
    expect(redactForAudit(Symbol("x"))).toBeUndefined();
  });

  it("always yields a JSON.stringify-safe result for odd inputs", () => {
    const cyc: Record<string, unknown> = { a: 1 };
    cyc.self = cyc;
    const inputs: unknown[] = [
      new Date(NaN),
      () => 1,
      Symbol("s"),
      new Map([[{ k: 1 }, new Set([BigInt(3)])]]),
      new Set([new Date(NaN)]),
      new Error("e"),
      { toJSON: () => ({ n: BigInt(1) }) },
      BigInt(5),
      cyc,
      { a: [new Map(), { b: new Date(NaN), c: [BigInt(1), cyc, () => 0] }], password: { x: 1 } },
    ];
    for (const x of inputs) {
      expect(() => JSON.stringify(redactForAudit(x))).not.toThrow();
    }
  });

  it("redacts sensitive Map keys (string-key maps behave like objects)", () => {
    const out1 = JSON.stringify(redactForAudit(new Map([["password", "x-secret"]])));
    expect(out1).not.toContain("x-secret");
    expect(redactForAudit(new Map([["Token", "x"]]))).toEqual({ Token: "[redacted]" });
    expect(redactForAudit({ m: new Map<string, unknown>([["a", 1], ["secret", "s"]]) })).toEqual({
      m: { a: 1, secret: "[redacted]" },
    });
  });

  it("handles Maps with non-string keys, redacting sensitive string keys", () => {
    const objKey = { id: 1 };
    const out = redactForAudit(new Map<unknown, unknown>([[objKey, "v"], ["password", "x-secret"]]));
    expect(out).toEqual([[{ id: 1 }, "v"], ["password", "[redacted]"]]);
    expect(JSON.stringify(out)).not.toContain("x-secret");
  });

  it("leaves arrays of pairs and Sets as plain data (not key/value)", () => {
    expect(redactForAudit([["password", "x"]])).toEqual([["password", "x"]]);
    expect(redactForAudit(new Set<unknown>([["password", "x"]]))).toEqual([["password", "x"]]);
  });

  it("survives a throwing getter, a throwing Proxy, deep nesting and toJSON chains", () => {
    const g = { ok: 1, get bad(): number { throw new Error("nope"); } };
    expect(redactForAudit(g)).toEqual({ ok: 1, bad: "[unserializable]" });
    const proxy = new Proxy({}, { ownKeys() { throw new Error("trap"); } });
    expect(redactForAudit({ p: proxy })).toEqual({ p: "[unserializable]" });
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 100; i++) deep = { n: deep };
    const out = redactForAudit(deep);
    expect(() => JSON.stringify(out)).not.toThrow();
    expect(JSON.stringify(out)).toContain("[max-depth]");
    const chain = (): unknown => ({ toJSON: chain });
    expect(JSON.stringify(redactForAudit(chain()))).toContain("[max-depth]");
  });
});
