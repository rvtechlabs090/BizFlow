import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_MIGRATOR_URL: z.string().min(1),
  APP_URL: z.url(),
  SESSION_PEPPER: z.string().min(32),
  DATA_ENCRYPTION_KEY: z.string().min(32),
  SMTP_URL: z.string().min(1),
  MAIL_FROM: z.string().min(1),
  NODE_ENV: z.enum(["development", "test", "production"]),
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
