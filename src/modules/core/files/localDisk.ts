import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileStorage } from "./storage";

/** Thrown by `get` when the key does not exist; any other failure is rethrown unchanged. */
export class FileNotFoundError extends Error {
  constructor(key: string) {
    super(`Stored file not found: ${key}`);
    this.name = "FileNotFoundError";
  }
}

/** Local-disk FileStorage; rejects any key that resolves outside `rootDir`. */
export function createLocalDiskStorage(rootDir: string): FileStorage {
  const root = path.resolve(rootDir);
  const resolveKey = (key: string): string => {
    if (!key || key.includes("\0") || path.isAbsolute(key) || /^[A-Za-z]:/.test(key)) {
      throw new Error("Invalid storage key");
    }
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage key");
    return full;
  };
  return {
    async put(key, data) {
      const full = resolveKey(key);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, data, { flag: "wx" });
    },
    async get(key) {
      try {
        return await readFile(resolveKey(key));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new FileNotFoundError(key);
        throw err;
      }
    },
    async delete(key) {
      await rm(resolveKey(key), { force: true });
    },
  };
}
