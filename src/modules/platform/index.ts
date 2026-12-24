/** Public API of the platform module (platform staff: tenant management). Imports core only via its index. */
export {
  resolvePlatformActor,
  platformLogin,
  PLATFORM_FORBIDDEN,
  type PlatformActor,
  type PlatformLoginResult,
} from "./service/auth";
export { listTenants, setTenantStatus, MAX_PAGE_SIZE, type TenantSummary } from "./service/tenants";
export { createPlatformAdmin, reissuePlatformAdminLink } from "./service/admins";
