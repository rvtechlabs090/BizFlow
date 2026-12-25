import path from "node:path";
import { env } from "@/lib/env";
import { createLocalDiskStorage } from "./localDisk";

/** Byte storage for uploaded files. Keys are `<tenantId>/<yyyy>/<uuid>`. */
export interface FileStorage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

let cached: FileStorage | undefined;

/** Storage rooted at `FILE_STORAGE_DIR` (default `./storage`). */
export function getFileStorage(): FileStorage {
  cached ??= createLocalDiskStorage(path.resolve(env.FILE_STORAGE_DIR));
  return cached;
}
