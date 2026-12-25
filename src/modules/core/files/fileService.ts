import path from "node:path";
import { env } from "@/lib/env";
import { NotFoundError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { getAppDb, type Db, type Tx } from "../db/client";
import type { RequestContext } from "../tenancy/context";
import { withTenant } from "../tenancy/withTenant";
import { deleteFile, findFile, findFiles, insertFile, type FileRow } from "./repo/fileRepo";
import { FileNotFoundError } from "./localDisk";
import { getFileStorage, type FileStorage } from "./storage";
import { validateUpload, type UploadKind } from "./validateUpload";

export type StoredFile = {
  id: string;
  originalName: string;
  mime: string;
  size: number;
  sha256: string;
  storageKey: string;
};

/** Basename only, control characters stripped, max 200 chars. */
function sanitizeName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "");
  const base = path.win32.basename(path.posix.basename(cleaned.replace(/\\/g, "/"))).trim();
  if (!base || base === "." || base === "..") return "file";
  return base.slice(0, 200);
}

const toStored = (r: FileRow): StoredFile => ({
  id: r.id,
  originalName: r.originalName,
  mime: r.mime,
  size: r.size,
  sha256: r.sha256,
  storageKey: r.storageKey,
});

/**
 * Validates the upload (magic bytes), writes the bytes, then in one tenant transaction inserts the
 * `files` row and runs `fn`. On any error the bytes are deleted again.
 */
export async function withUploadedFile<T>(
  ctx: RequestContext,
  input: { data: Buffer; originalName: string; kind: UploadKind },
  fn: (tx: Tx, file: StoredFile) => Promise<T>,
  db: Db = getAppDb(),
  storage: FileStorage = getFileStorage(),
): Promise<T> {
  const v = validateUpload({
    data: input.data,
    kind: input.kind,
    maxBytes: input.kind === "document" ? env.FILE_MAX_BYTES : undefined,
  });
  const id = newId();
  const storageKey = `${ctx.tenantId}/${new Date().getUTCFullYear()}/${newId()}`;
  try {
    await storage.put(storageKey, input.data);
    return await withTenant(
      ctx.tenantId,
      async (tx) => {
        const row = await insertFile(tx, {
          id,
          tenantId: ctx.tenantId,
          storageKey,
          originalName: sanitizeName(input.originalName),
          mime: v.mime,
          size: v.size,
          sha256: v.sha256,
          uploadedBy: ctx.userId,
        });
        return fn(tx, toStored(row));
      },
      db,
    );
  } catch (err) {
    await storage.delete(storageKey).catch(() => undefined);
    throw err;
  }
}

/** Reads a file row (RLS-filtered) and its bytes. `NotFoundError` when not visible. */
export async function readStoredFile(
  tx: Tx,
  fileId: string,
  storage: FileStorage = getFileStorage(),
): Promise<{ file: StoredFile; data: Buffer }> {
  const row = await findFile(tx, fileId);
  if (!row) throw new NotFoundError();
  let data: Buffer;
  try {
    data = await storage.get(row.storageKey);
  } catch (err) {
    if (err instanceof FileNotFoundError) throw new NotFoundError();
    throw err;
  }
  return { file: toStored(row), data };
}

/** Metadata (no bytes) of the visible files among `ids`. */
export async function listStoredFileMeta(tx: Tx, ids: string[]): Promise<StoredFile[]> {
  return (await findFiles(tx, ids)).map(toStored);
}

/** Deletes the row and returns its storage key; run `discardStoredBytes` after commit. */
export async function detachFile(tx: Tx, fileId: string): Promise<string> {
  const row = await deleteFile(tx, fileId);
  if (!row) throw new NotFoundError();
  return row.storageKey;
}

export async function discardStoredBytes(
  storageKey: string,
  storage: FileStorage = getFileStorage(),
): Promise<void> {
  await storage.delete(storageKey);
}
