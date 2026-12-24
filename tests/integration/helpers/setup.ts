// Loads .env into process.env for integration tests (vitest does not do this for non-VITE_ vars).
import { loadEnv } from "vite";

for (const [k, v] of Object.entries(loadEnv("test", process.cwd(), ""))) {
  process.env[k] ??= v;
}
