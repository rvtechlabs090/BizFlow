import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getEnv = vi.fn();
vi.mock("@/lib/env", () => ({ getEnv }));

describe("instrumentation register()", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    getEnv.mockReset();
    delete process.env.NEXT_PHASE;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it("validates the environment on the nodejs runtime", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const { register } = await import("./instrumentation");
    await register();
    expect(getEnv).toHaveBeenCalledTimes(1);
  });

  it("propagates a validation failure so boot fails", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    getEnv.mockImplementation(() => {
      throw new Error("Invalid environment variables");
    });
    const { register } = await import("./instrumentation");
    await expect(register()).rejects.toThrow(/Invalid environment/);
  });

  it("does nothing on the edge runtime or during the production build", async () => {
    const { register } = await import("./instrumentation");
    process.env.NEXT_RUNTIME = "edge";
    await register();
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.NEXT_PHASE = "phase-production-build";
    await register();
    expect(getEnv).not.toHaveBeenCalled();
  });
});
