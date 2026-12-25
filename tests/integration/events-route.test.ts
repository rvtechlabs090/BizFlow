import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ secret: undefined as string | undefined }));

vi.mock("@/lib/env", async (orig) => {
  const real = await orig<typeof import("@/lib/env")>();
  return {
    ...real,
    env: new Proxy(real.env, {
      get: (t, k: string) => (k === "EVENTS_CRON_SECRET" ? state.secret : t[k as keyof typeof t]),
    }),
  };
});
vi.mock("@/modules/core", async (orig) => ({
  ...(await orig<typeof import("@/modules/core")>()),
  processOutboxBatch: async () => ({ tenants: 2, processed: 3, failed: 1, poisoned: 0 }),
}));

import { POST } from "@/app/api/internal/events/route";

const call = (auth?: string) =>
  POST(
    new Request("http://localhost/api/internal/events", {
      method: "POST",
      headers: auth ? { authorization: auth } : {},
    }),
  );
const SECRET = "x".repeat(40);

describe("POST /api/internal/events", () => {
  beforeEach(() => {
    state.secret = undefined;
  });

  it("is 404 when EVENTS_CRON_SECRET is unset, whatever the header", async () => {
    expect((await call()).status).toBe(404);
    expect((await call(`Bearer ${SECRET}`)).status).toBe(404);
  });

  it("is 401 with a missing, wrong, differently sized or non-bearer credential", async () => {
    state.secret = SECRET;
    for (const h of [undefined, "Bearer wrong", `Bearer ${"y".repeat(40)}`, `Bearer ${SECRET}x`, SECRET, "Bearer "]) {
      const res = await call(h);
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("is 200 with the counts for the right bearer", async () => {
    state.secret = SECRET;
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, tenants: 2, processed: 3, failed: 1, poisoned: 0 });
  });
});
