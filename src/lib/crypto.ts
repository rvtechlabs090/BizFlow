import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getEnv } from "./env";

/**
 * Field-level encryption (AES-256-GCM) for sensitive values (NIC, bank numbers).
 * Payload: `v1:<keyId>:<iv>:<tag>:<data>` with base64url parts and a fresh 12-byte IV per call.
 * `aad` binds a ciphertext to its context (e.g. `${tenantId}:${employeeId}`) so it cannot be
 * replayed on another row. Rotation: new writes use the current key; old keys stay available
 * through DATA_ENCRYPTION_KEYS_OLD so existing payloads still decrypt.
 */
const PART_RE = /^[A-Za-z0-9_-]*$/;

export interface FieldCipherConfig {
  currentKeyId: string;
  /** keyId -> base64 key (32 bytes); must include currentKeyId. */
  keys: Record<string, string>;
}

export interface FieldCipher {
  encryptField(plain: string, opts?: { aad?: string }): string;
  decryptField(payload: string, opts?: { aad?: string }): string;
}

export function createFieldCipher(config: FieldCipherConfig): FieldCipher {
  const keys = new Map<string, Buffer>();
  for (const [id, b64] of Object.entries(config.keys)) {
    if (id.includes(":")) throw new Error("Invalid encryption key id");
    const key = Buffer.from(b64, "base64");
    if (key.length !== 32 || key.toString("base64") !== b64) throw new Error(`Encryption key "${id}" must be 32 bytes`);
    keys.set(id, key);
  }
  if (!keys.has(config.currentKeyId)) throw new Error("Current encryption key is not configured");

  return {
    encryptField(plain, opts) {
      const key = keys.get(config.currentKeyId)!;
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      if (opts?.aad !== undefined) c.setAAD(Buffer.from(opts.aad, "utf8"));
      const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
      const tag = c.getAuthTag();
      return [
        "v1",
        config.currentKeyId,
        iv.toString("base64url"),
        tag.toString("base64url"),
        data.toString("base64url"),
      ].join(":");
    },

    decryptField(payload, opts) {
      const parts = payload.split(":");
      if (parts.length !== 5 || parts[0] !== "v1") {
        throw new Error("Invalid encrypted field format");
      }
      const [, keyId, ivS, tagS, dataS] = parts as [string, string, string, string, string, string];
      if (![keyId, ivS, tagS, dataS].every((p) => PART_RE.test(p))) {
        throw new Error("Invalid encrypted field format");
      }
      const key = keys.get(keyId);
      if (!key) throw new Error("Unknown key id for encrypted field");
      try {
        const iv = Buffer.from(ivS, "base64url");
        const tag = Buffer.from(tagS, "base64url");
        if (iv.length !== 12 || tag.length !== 16) throw new Error("bad lengths");
        const d = createDecipheriv("aes-256-gcm", key, iv);
        if (opts?.aad !== undefined) d.setAAD(Buffer.from(opts.aad, "utf8"));
        d.setAuthTag(tag);
        return Buffer.concat([d.update(Buffer.from(dataS, "base64url")), d.final()]).toString("utf8");
      } catch {
        throw new Error("Failed to decrypt field (wrong key/context or data was tampered with)");
      }
    },
  };
}

let defaultCipher: FieldCipher | undefined;

/** Test hook: drop the cached env-backed cipher. */
export function resetDefaultCipher(): void {
  defaultCipher = undefined;
}

function getDefaultCipher(): FieldCipher {
  if (!defaultCipher) {
    const e = getEnv();
    defaultCipher = createFieldCipher({
      currentKeyId: e.DATA_ENCRYPTION_KEY_ID,
      keys: { ...e.DATA_ENCRYPTION_KEYS_OLD, [e.DATA_ENCRYPTION_KEY_ID]: e.DATA_ENCRYPTION_KEY },
    });
  }
  return defaultCipher;
}

export function encryptField(plain: string, opts?: { aad?: string }): string {
  return getDefaultCipher().encryptField(plain, opts);
}

export function decryptField(payload: string, opts?: { aad?: string }): string {
  return getDefaultCipher().decryptField(payload, opts);
}
