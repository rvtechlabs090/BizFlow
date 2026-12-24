/** Public API of the core module. */
export { getAppDb, pingDb, closeDbPools, type Db, type Tx } from "./db/client";
export { withTenant, setTenantContext } from "./tenancy/withTenant";
export type { RequestContext, Scope } from "./tenancy/context";
export {
  recordAudit,
  recordPlatformAudit,
  type AuditContext,
  type AuditEvent,
  type PlatformAuditEvent,
} from "./audit/audit";
export { publishEvent } from "./audit/outbox";
export {
  provisionTenant,
  createBusiness,
  type ProvisionInput,
} from "./tenancy/provisioning";
export { seedCatalogs } from "./tenancy/seed";
export {
  corePermissions,
  allPermissions,
  type PermissionDef,
  type PermissionGrant,
} from "./authz/catalog";
export { roleTemplates, type RoleTemplate } from "./authz/roleTemplates";
