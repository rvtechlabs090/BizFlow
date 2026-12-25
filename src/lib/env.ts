import { z } from "zod";

/** Standard base64 that decodes to exactly 32 bytes (an AES-256 key). */
const base64Key32 = z
  .string()
  .refine(
    (v) =>
      /^[A-Za-z0-9+/]{43}=$/.test(v) &&
      Buffer.from(v, "base64").toString("base64") === v,
    {
      message:
        "must be base64 of exactly 32 bytes (generate with: openssl rand -base64 32)",
    },
  );

const KEY_ID_RE = /^[A-Za-z0-9_-]+$/;

/** JSON map keyId -> base64 key. Error messages never quote the input (it holds secrets). */
const oldKeys = z
  .string()
  .optional()
  .transform((raw, ctx): Record<string, string> | undefined => {
    if (raw === undefined || raw === "") return undefined;
    const fail = () => {
      ctx.addIssue({
        code: "custom",
        message:
          "must be a JSON object mapping key ids to base64 keys of 32 bytes",
      });
      return z.NEVER;
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return fail();
    }
    const r = z
      .record(z.string().regex(KEY_ID_RE), base64Key32)
      .safeParse(parsed);
    return r.success ? r.data : fail();
  });

const schema = z
  .object({
    DATABASE_URL: z.string().min(1),
    DATABASE_MIGRATOR_URL: z.string().min(1),
    APP_URL: z.url(),
    SESSION_PEPPER: z.string().min(32),
    DATA_ENCRYPTION_KEY: base64Key32,
    /** Id labelling DATA_ENCRYPTION_KEY in payloads; change it when rotating. */
    DATA_ENCRYPTION_KEY_ID: z.string().regex(KEY_ID_RE).default("k1"),
    /** Optional JSON map keyId -> base64 key, for decrypting data written under rotated-out keys. */
    DATA_ENCRYPTION_KEYS_OLD: oldKeys,
    SMTP_URL: z.string().min(1),
    MAIL_FROM: z.string().min(1),
    /** Directory for uploaded files (local-disk FileStorage); git-ignored. */
    FILE_STORAGE_DIR: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().min(1).default("./storage"),
    ),
    /** Maximum size of an uploaded document in bytes (photos are capped at 2 MiB). */
    FILE_MAX_BYTES: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.coerce.number().int().min(1).max(26214400).default(5242880),
    ),
    /** Bearer secret for POST /api/internal/events; the route is 404 while unset. */
    EVENTS_CRON_SECRET: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().min(32).optional(),
    ),
    NODE_ENV: z.enum(["development", "test", "production"]),
    /**
     * Number of trusted reverse proxies in front of the app; the client ip is the Nth
     * `X-Forwarded-For` entry from the right. 0 = trust none (ip "unknown").
     */
    TRUSTED_PROXY_COUNT: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.coerce.number().int().min(0).max(10).default(1),
    ),
  })
  .superRefine((e, ctx) => {
    if (
      e.DATA_ENCRYPTION_KEYS_OLD &&
      Object.hasOwn(e.DATA_ENCRYPTION_KEYS_OLD, e.DATA_ENCRYPTION_KEY_ID)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["DATA_ENCRYPTION_KEYS_OLD"],
        message: "must not contain the current DATA_ENCRYPTION_KEY_ID",
      });
    }
    if (e.NODE_ENV === "production" && !/^([/\\]|[A-Za-z]:[/\\])/.test(e.FILE_STORAGE_DIR)) {
      ctx.addIssue({
        code: "custom",
        path: ["FILE_STORAGE_DIR"],
        message: "must be an absolute path in production",
      });
    }
    if (e.NODE_ENV === "production") {
      const b = Buffer.from(e.DATA_ENCRYPTION_KEY, "base64");
      if (b.every((x) => x === b[0])) {
        ctx.addIssue({
          code: "custom",
          path: ["DATA_ENCRYPTION_KEY"],
          message:
            "placeholder key (all bytes equal) is not allowed in production",
        });
      }
    }
  });

export type Env = z.infer<typeof schema>;

/** Validates raw environment variables; throws listing every missing/invalid one. */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map(
      (i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`,
    );
    throw new Error(`Invalid environment variables:\n${lines.join("\n")}`);
  }
  return result.data;
}

let cached: Env | undefined;

/** Lazily parsed process env (so importing this module never throws at build time). */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

export const env: Env = new Proxy({} as Env, {
  get: (_t, key: string) => getEnv()[key as keyof Env],
});
