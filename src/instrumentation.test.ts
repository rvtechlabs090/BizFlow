import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getEnv = vi.fn();
vi.mock("@/lib/env", () => ({ getEnv: () => getEnv() }));

describe("instrumentation register()", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    getEnv.mockReset();
    process.env.NEXT_RUNTIME = "nodejs";
    delete process.env.NEXT_PHASE;
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function run() {
    const { register } = await import("./instrumentation");
    return register();
  }

  it("exits 1 with a clear message when env is invalid in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    getEnv.mockImplementation(() => {
      throw new Error("Invalid environment variables:\n  - DATA_ENCRYPTION_KEY: placeholder");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await run();
    expect(exit).toHaveBeenCalledWith(1);
    expect(String(log.mock.calls[0]![0])).toContain("DATA_ENCRYPTION_KEY");
  });

  it("rethrows (no exit) outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    getEnv.mockImplementation(() => {
      throw new Error("bad env");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await expect(run()).rejects.toThrow("bad env");
    expect(exit).not.toHaveBeenCalled();
  });

  it("does nothing during the production build or in other runtimes", async () => {
    vi.stubEnv("NODE_ENV", "production");
    getEnv.mockImplementation(() => {
      throw new Error("bad env");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    process.env.NEXT_PHASE = "phase-production-build";
    await run();
    delete process.env.NEXT_PHASE;
    process.env.NEXT_RUNTIME = "edge";
    await run();
    expect(exit).not.toHaveBeenCalled();
    expect(getEnv).not.toHaveBeenCalled();
  });

  it("is silent when env is valid", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await run();
    expect(exit).not.toHaveBeenCalled();
    expect(getEnv).toHaveBeenCalledOnce();
  });
});
