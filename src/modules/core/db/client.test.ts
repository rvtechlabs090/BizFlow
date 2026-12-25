import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECTION_TIMEOUT_MS, createDb } from "./client";

describe("createDb", () => {
  afterEach(() => vi.restoreAllMocks());

  it("applies a connection timeout", async () => {
    const db = createDb("postgres://u:p@127.0.0.1:1/x");
    expect((db.$client as unknown as { options: { connectionTimeoutMillis: number } }).options.connectionTimeoutMillis).toBe(CONNECTION_TIMEOUT_MS);
    await db.$client.end();
  });

  it("logs pool errors instead of throwing", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = createDb("postgres://u:p@127.0.0.1:1/x");
    expect(() => db.$client.emit("error", new Error("idle client died"))).not.toThrow();
    expect(spy).toHaveBeenCalledOnce();
    expect(String(spy.mock.calls[0]?.[0])).toContain("idle client died");
    await db.$client.end();
  });

  it("logs only pool, code and message (never the client object)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = createDb("postgres://u:secret@127.0.0.1:1/x", 10, "migrator");
    const err = Object.assign(new Error("boom"), { code: "57P01", client: { connectionParameters: { password: "secret" } } });
    db.$client.emit("error", err);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(line).toContain("57P01");
    expect(line).toContain("migrator");
    expect(line).not.toContain("secret");
    expect(line).not.toContain("connectionParameters");
    await db.$client.end();
  });
});
