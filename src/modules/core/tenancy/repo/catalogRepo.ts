import { eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { modules, permissions, planModules, plans } from "../../db/schema";
import type { PermissionDef } from "../../authz/catalog";
import { moduleSeeds, planSeeds } from "../catalogData";

/**
 * NOTE: re-seeding resets plan structural fields (name, prices, limits, is_active) and plan_modules
 * to the seed values. Those are placeholders for now; operator-managed values would need a
 * different strategy (e.g. insert-only for plans).
 */
/** Upserts modules, permissions, plans and plan_modules in one transaction (global tables). */
export async function upsertCatalogs(
  db: Db,
  perms: readonly PermissionDef[],
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const m of moduleSeeds) {
      await tx
        .insert(modules)
        .values({ code: m.code, name: m.name, dependsOn: [...m.dependsOn] })
        .onConflictDoUpdate({
          target: modules.code,
          set: { name: m.name, dependsOn: [...m.dependsOn], updatedAt: sql`now()` },
        });
    }
    for (const p of perms) {
      await tx
        .insert(permissions)
        .values(p)
        .onConflictDoUpdate({
          target: permissions.code,
          set: {
            moduleCode: p.moduleCode,
            supportsScope: p.supportsScope,
            description: p.description,
            updatedAt: sql`now()`,
          },
        });
    }
    for (const { modules: planMods, ...plan } of planSeeds) {
      const [row] = await tx
        .insert(plans)
        .values(plan)
        .onConflictDoUpdate({
          target: plans.code,
          set: { ...plan, updatedAt: sql`now()` },
        })
        .returning({ id: plans.id });
      const planId = row!.id;
      await tx.delete(planModules).where(eq(planModules.planId, planId));
      await tx
        .insert(planModules)
        .values(planMods.map((moduleCode) => ({ planId, moduleCode })));
    }
  });
}
