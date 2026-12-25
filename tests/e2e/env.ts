import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Shared e2e environment. The first process to load this (the Playwright runner) generates the
 * values and stores them in `process.env`, so webServer, workers and teardown all see the same ones.
 */
export const E2E_PORT = Number(process.env.E2E_PORT ?? 3210);
export const E2E_BASE_URL = `http://localhost:${E2E_PORT}`;
export const MAILPIT_API = process.env.MAILPIT_API ?? "http://localhost:8025";

export const PLATFORM_ADMIN_EMAIL = "platform-admin@e2e.test";
export const PLATFORM_ADMIN_PASSWORD = "Quartz-Lantern-Zk8-3019";

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export function e2eDbName(): string {
  process.env.E2E_DB_NAME ??= `bizos_e2e_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  return process.env.E2E_DB_NAME;
}

/** Environment for the production server (and the prepare script). Never points at the dev DB. */
export function serverEnv(): Record<string, string> {
  const db = e2eDbName();
  const appUrl = process.env.DATABASE_URL;
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL;
  if (!appUrl || !migratorUrl) throw new Error("DATABASE_URL and DATABASE_MIGRATOR_URL must be set (see .env.example)");
  process.env.E2E_SESSION_PEPPER ??= randomBytes(32).toString("hex");
  process.env.E2E_DATA_KEY ??= randomBytes(32).toString("base64");
  // Uploads from the e2e run go to a per-run temp dir (removed in global teardown), never ./storage.
  process.env.E2E_STORAGE_DIR ??= mkdtempSync(path.join(tmpdir(), "bizos-e2e-storage-"));
  return {
    NODE_ENV: "production",
    FILE_STORAGE_DIR: process.env.E2E_STORAGE_DIR,
    DATABASE_URL: withDatabase(appUrl, db),
    DATABASE_MIGRATOR_URL: withDatabase(migratorUrl, db),
    APP_URL: E2E_BASE_URL,
    SESSION_PEPPER: process.env.E2E_SESSION_PEPPER,
    DATA_ENCRYPTION_KEY: process.env.E2E_DATA_KEY,
    SMTP_URL: process.env.E2E_SMTP_URL ?? "smtp://localhost:1025",
    MAIL_FROM: "BizOS <no-reply@e2e.test>",
    NEXT_DIST_DIR: ".next-e2e",
    NEXT_TELEMETRY_DISABLED: "1",
    PLATFORM_ADMIN_EMAIL,
    PLATFORM_ADMIN_PASSWORD,
  };
}
