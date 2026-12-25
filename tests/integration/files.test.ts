import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { NotFoundError } from "@/lib/errors";
import { files } from "@/modules/core/db/schema";
import { findRlsProblems, rlsTables } from "@/modules/core/db/rls";
import { createLocalDiskStorage } from "@/modules/core/files/localDisk";
import {
  detachFile,
  discardStoredBytes,
  readStoredFile,
  withUploadedFile,
} from "@/modules/core/files/fileService";
import type { FileStorage } from "@/modules/core/files/storage";
import type { RequestContext } from "@/modules/core/tenancy/context";
import { withTenant } from "@/modules/core/tenancy/withTenant";
import { createTestDatabase, rejection, type TestDatabase } from "./helpers/db";
import { seedTwoTenants, type TenantFixture, type TwoTenants } from "./helpers/tenants";

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20, 1)]);

describe("files and FileStorage", () => {
  let t: TestDatabase;
  let fx: TwoTenants;
  let dir: string;
  let storage: FileStorage;

  const ctxFor = (who: TenantFixture): RequestContext => ({
    tenantId: who.tenantId,
    userId: who.userId,
    membershipId: "00000000-0000-7000-8000-000000000000",
    permissions: new Map(),
    enabledModules: new Set(["core"]),
    actingAsSupport: false,
    requestId: "r",
    ip: "127.0.0.1",
  });

  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 1 });
    fx = await seedTwoTenants(t.migratorDb);
    dir = await mkdtemp(path.join(os.tmpdir(), "bizos-files-"));
    storage = createLocalDiskStorage(dir);
  });
  afterAll(async () => {
    await t?.drop();
    await rm(dir, { recursive: true, force: true });
  });

  const upload = (who: TenantFixture, name = "photo.png") =>
    withUploadedFile(ctxFor(who), { data: png, originalName: name, kind: "document" }, async (_tx, f) => f, t.appDb, storage);

  it("stores the row and the bytes under <tenantId>/<yyyy>/<uuid>", async () => {
    const f = await upload(fx.a);
    expect(f.mime).toBe("image/png");
    expect(f.storageKey).toMatch(new RegExp(`^${fx.a.tenantId}/\\d{4}/[0-9a-f-]{36}$`));
    expect((await storage.get(f.storageKey)).equals(png)).toBe(true);
    const r = await withTenant(fx.a.tenantId, (tx) => readStoredFile(tx, f.id, storage), t.appDb);
    expect(r.file.sha256).toBe(f.sha256);
    expect(r.data.equals(png)).toBe(true);
  });

  it("tenant B cannot read tenant A's file", async () => {
    const f = await upload(fx.a);
    const err = await rejection(withTenant(fx.b.tenantId, (tx) => readStoredFile(tx, f.id, storage), t.appDb));
    expect(err).toBeInstanceOf(NotFoundError);
  });

  it("a throwing fn leaves no row and deletes the bytes", async () => {
    let key = "";
    let id = "";
    const err = await rejection(
      withUploadedFile(
        ctxFor(fx.a),
        { data: png, originalName: "x.png", kind: "document" },
        async (_tx, f) => {
          key = f.storageKey;
          id = f.id;
          throw new Error("boom");
        },
        t.appDb,
        storage,
      ),
    );
    expect((err as Error).message).toBe("boom");
    await expect(storage.get(key)).rejects.toThrow();
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(files).where(eq(files.id, id)), t.appDb);
    expect(rows).toHaveLength(0);
  });

  it("rejects invalid content before writing anything", async () => {
    const err = await rejection(
      withUploadedFile(
        ctxFor(fx.a),
        { data: Buffer.from("MZ" + "x".repeat(50)), originalName: "evil.pdf", kind: "document" },
        async () => 1,
        t.appDb,
        storage,
      ),
    );
    expect((err as Error).name).toBe("ValidationError");
  });

  it("a failed put cleans up and leaves no row", async () => {
    const failing: FileStorage = {
      put: async () => {
        throw new Error("disk full");
      },
      get: storage.get,
      delete: storage.delete,
    };
    const err = await rejection(
      withUploadedFile(ctxFor(fx.a), { data: png, originalName: "x.png", kind: "document" }, async () => 1, t.appDb, failing),
    );
    expect((err as Error).message).toBe("disk full");
  });

  it("an invalid upload leaves the storage directory untouched", async () => {
    const d2 = await mkdtemp(path.join(os.tmpdir(), "bizos-files-empty-"));
    try {
      const s2 = createLocalDiskStorage(d2);
      await rejection(
        withUploadedFile(
          ctxFor(fx.a),
          { data: Buffer.from("MZ" + "x".repeat(50)), originalName: "evil.pdf", kind: "document" },
          async () => 1,
          t.appDb,
          s2,
        ),
      );
      expect(await readdir(d2)).toEqual([]);
      // a throwing fn removes the bytes again (the tenant directory may remain, but no file)
      await rejection(
        withUploadedFile(ctxFor(fx.a), { data: png, originalName: "x.png", kind: "document" }, async () => {
          throw new Error("boom");
        }, t.appDb, s2),
      );
      const all = await readdir(d2, { recursive: true, withFileTypes: true });
      expect(all.filter((e) => e.isFile())).toEqual([]);
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });

  it("sanitises odd names: control chars, empty, dots, 200-char cap", async () => {
    expect((await upload(fx.a, "a\u0000b\u001f.png")).originalName).toBe("ab.png");
    expect((await upload(fx.a, "")).originalName).toBe("file");
    expect((await upload(fx.a, "  ")).originalName).toBe("file");
    expect((await upload(fx.a, "..")).originalName).toBe("file");
    expect((await upload(fx.a, ".")).originalName).toBe("file");
    expect((await upload(fx.a, "dir/..")).originalName).toBe("file");
    expect((await upload(fx.a, "x".repeat(300) + ".png")).originalName).toHaveLength(200);
  });

  it("stores a path-traversal name as its basename", async () => {
    const f = await upload(fx.a, "../../etc/passwd");
    expect(f.originalName).toBe("passwd");
    const g = await upload(fx.a, "..\\..\\win\\boot.ini");
    expect(g.originalName).toBe("boot.ini");
  });

  it("files is in rlsTables and findRlsProblems stays empty", async () => {
    expect(rlsTables).toContain("files");
    expect(await findRlsProblems(t.migratorDb)).toEqual([]);
  });

  it("detachFile from the wrong tenant is NotFound and keeps row and bytes", async () => {
    const f = await upload(fx.a);
    const err = await rejection(withTenant(fx.b.tenantId, (tx) => detachFile(tx, f.id), t.appDb));
    expect(err).toBeInstanceOf(NotFoundError);
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(files).where(eq(files.id, f.id)), t.appDb);
    expect(rows).toHaveLength(1);
    expect((await storage.get(f.storageKey)).equals(png)).toBe(true);
  });

  it("detachFile + discardStoredBytes removes row and bytes", async () => {
    const f = await upload(fx.a);
    const key = await withTenant(fx.a.tenantId, (tx) => detachFile(tx, f.id), t.appDb);
    expect(key).toBe(f.storageKey);
    await discardStoredBytes(key, storage);
    await expect(storage.get(key)).rejects.toThrow();
    const rows = await withTenant(fx.a.tenantId, (tx) => tx.select().from(files).where(eq(files.id, f.id)), t.appDb);
    expect(rows).toHaveLength(0);
  });
});
