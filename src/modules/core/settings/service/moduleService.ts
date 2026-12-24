import { ConflictError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "../../audit/audit";
import { getAppDb, type Db } from "../../db/client";
import { assertPermission } from "../../authz/assert";
import type { RequestContext } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/contextCache";
import { withTenant } from "../../tenancy/withTenant";
import {
  findCurrentPlan,
  listCatalogModules,
  listTenantModuleRows,
  lockTenantScope,
  upsertTenantModule,
} from "../repo/settingsRepo";
import type { Tx } from "../../db/client";

export type ModuleInfo = {
  code: string;
  name: string;
  enabled: boolean;
  availableInPlan: boolean;
  dependsOn: string[];
  canEnable: boolean;
  reason?: string;
};

async function snapshot(tx: Tx) {
  // Sequential: one transaction client cannot run concurrent queries.
  const catalog = await listCatalogModules(tx);
  const rows = await listTenantModuleRows(tx);
  const plan = await findCurrentPlan(tx);
  const enabled = new Set(rows.filter((r) => r.enabled).map((r) => r.code));
  enabled.add("core"); // core is always on
  return { catalog, enabled, planModules: new Set(plan?.moduleCodes ?? []) };
}

/** Needs `core.module.manage`. Every catalog module with its state for this tenant. */
export async function listModules(
  ctx: RequestContext,
  db: Db = getAppDb(),
): Promise<ModuleInfo[]> {
  assertPermission(ctx, "core.module.manage");
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const { catalog, enabled, planModules } = await snapshot(tx);
      return catalog.map((m): ModuleInfo => {
        const on = enabled.has(m.code);
        const inPlan = planModules.has(m.code) || m.code === "core";
        const missing = m.dependsOn.filter((d) => !enabled.has(d));
        let reason: string | undefined;
        if (!on) {
          if (!inPlan) reason = "Not included in your plan";
          else if (missing.length) reason = `Requires ${missing.join(", ")}`;
        }
        return {
          code: m.code,
          name: m.name,
          enabled: on,
          availableInPlan: inPlan,
          dependsOn: [...m.dependsOn],
          canEnable: !on && !reason,
          ...(reason ? { reason } : {}),
        };
      });
    },
    db,
  );
}

/**
 * Needs `core.module.manage`. Rules: unknown -> NotFoundError; `core` cannot be disabled
 * (MODULE_CORE_REQUIRED); enabling needs plan inclusion (MODULE_NOT_IN_PLAN) and all dependencies
 * enabled (MODULE_DEPENDENCY_DISABLED); disabling is refused while another enabled module depends on
 * it (MODULE_REQUIRED_BY_OTHER). Idempotent (no write, no audit when already in the target state).
 * Concurrent toggles for one tenant are serialized with a transaction-scoped advisory lock, and the
 * rules are evaluated after the lock is held. The context cache is invalidated after commit.
 */
export async function setModuleEnabled(
  ctx: RequestContext,
  code: string,
  enabled: boolean,
  db: Db = getAppDb(),
): Promise<void> {
  assertPermission(ctx, "core.module.manage");
  const changed = await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, "modules", ctx.tenantId);
      const { catalog, enabled: on, planModules } = await snapshot(tx);
      const mod = catalog.find((m) => m.code === code);
      if (!mod) throw new NotFoundError("Module not found");
      if (code === "core" && !enabled) {
        throw new ConflictError(
          "MODULE_CORE_REQUIRED",
          "The core module cannot be disabled",
        );
      }
      if (on.has(code) === enabled) return false;
      if (enabled) {
        if (!planModules.has(code)) {
          throw new ConflictError(
            "MODULE_NOT_IN_PLAN",
            "Module is not included in your plan",
          );
        }
        const missing = mod.dependsOn.filter((d) => !on.has(d));
        if (missing.length) {
          throw new ConflictError(
            "MODULE_DEPENDENCY_DISABLED",
            `Enable ${missing.join(", ")} first`,
          );
        }
      } else {
        const users = catalog
          .filter((m) => on.has(m.code) && m.dependsOn.includes(code))
          .map((m) => m.code);
        if (users.length) {
          throw new ConflictError(
            "MODULE_REQUIRED_BY_OTHER",
            `Required by ${users.join(", ")}`,
          );
        }
      }
      await upsertTenantModule(tx, ctx.tenantId, code, enabled);
      await recordAudit(tx, ctx, {
        action: enabled ? "module.enabled" : "module.disabled",
        entityType: "module",
        entityId: code,
        before: { enabled: !enabled },
        after: { enabled },
      });
      return true;
    },
    db,
  );
  if (changed) invalidateTenantCache(ctx.tenantId);
}
