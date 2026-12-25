import nextEnv from "@next/env";
import { defineConfig, devices } from "@playwright/test";
import { E2E_BASE_URL, E2E_PORT, serverEnv } from "./tests/e2e/env";

// Dev credentials (DB host/roles, admin URL) come from .env / the environment; the database NAME is
// always replaced by a throwaway `bizos_e2e_*` one, so the dev database is never touched.
nextEnv.loadEnvConfig(process.cwd());

const env = serverEnv();
// Runner and workers must never see the dev database URLs.
process.env.DATABASE_URL = env.DATABASE_URL;
process.env.DATABASE_MIGRATOR_URL = env.DATABASE_MIGRATOR_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  globalTeardown: "./tests/e2e/global-teardown.ts",
  use: {
    baseURL: E2E_BASE_URL,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // prepare: throwaway DB + migrations + seed + platform admin + production build; then serve it.
    command: `npx tsx tests/e2e/prepare.ts && node node_modules/next/dist/bin/next start -p ${E2E_PORT}`,
    url: `${E2E_BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 600_000,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...(process.env as Record<string, string>), ...env },
  },
});
