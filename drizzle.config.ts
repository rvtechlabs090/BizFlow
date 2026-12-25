import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: [
    "./src/modules/core/db/schema/index.ts",
    "./src/modules/hrm/db/schema/index.ts",
  ],
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_MIGRATOR_URL ?? "" },
});
