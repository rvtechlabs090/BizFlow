import type { Db } from "../db/client";
import { allPermissions } from "../authz/catalog";
import { upsertCatalogs } from "./repo/catalogRepo";

/**
 * Idempotently seeds the global catalogs: modules, permissions, plans and plan_modules.
 * Safe to run repeatedly (upsert semantics); run it as part of deploy after migrations.
 */
export async function seedCatalogs(db: Db): Promise<void> {
  await upsertCatalogs(db, allPermissions);
}
