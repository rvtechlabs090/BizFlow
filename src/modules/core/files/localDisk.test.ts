import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalDiskStorage, FileNotFoundError } from "./localDisk";

describe("createLocalDiskStorage", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "bizos-fs-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("put/get/delete round-trip", async () => {
    const s = createLocalDiskStorage(dir);
    await s.put("t1/2026/abc", Buffer.from("hello"));
    expect((await s.get("t1/2026/abc")).toString()).toBe("hello");
    await s.delete("t1/2026/abc");
    await expect(s.get("t1/2026/abc")).rejects.toThrow();
  });

  it("delete of a missing key is a no-op", async () => {
    await expect(createLocalDiskStorage(dir).delete("nope/x")).resolves.toBeUndefined();
  });

  it("rejects traversal and absolute keys", async () => {
    const s = createLocalDiskStorage(dir);
    await expect(s.put("../x", Buffer.from("a"))).rejects.toThrow();
    await expect(s.get("../x")).rejects.toThrow();
    await expect(s.delete("a/../../x")).rejects.toThrow();
    await expect(s.put(path.resolve(dir, "..", "abs"), Buffer.from("a"))).rejects.toThrow();
    await expect(s.put("/etc/x", Buffer.from("a"))).rejects.toThrow();
  });

  it("get of a missing key throws FileNotFoundError", async () => {
    await expect(createLocalDiskStorage(dir).get("missing/key")).rejects.toBeInstanceOf(FileNotFoundError);
  });

  it("get rethrows non-ENOENT failures (a directory is not a missing file)", async () => {
    const s = createLocalDiskStorage(dir);
    await s.put("t1/2026/abc", Buffer.from("x"));
    const err = await s.get("t1/2026").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(FileNotFoundError);
  });
});
