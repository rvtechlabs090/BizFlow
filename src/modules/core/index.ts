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
  hashPassword,
  verifyPassword,
  validatePasswordPolicy,
  needsRehash,
  dummyVerify,
  type PasswordPolicyResult,
} from "./auth/password";
export { generateToken, hashToken, timingSafeEqualHex } from "./auth/tokens";
export {
  createSmtpMailer,
  createMemoryMailer,
  getMailer,
  type Mailer,
  type MailMessage,
} from "./auth/mailer";
export {
  createSession,
  resolveSession,
  revokeSession,
  revokeAllForUser,
  setActiveTenant,
  sessionCookieOptions,
  type CreateSessionInput,
  type SessionCookieOptions,
  type SessionKind,
} from "./auth/session";
export { login, type LoginResult, type LoginDeps } from "./auth/login";
export { checkThrottle, ipThrottleKey, type ThrottleLimit } from "./auth/throttle";
export { normalizeEmail } from "./auth/normalizeEmail";
export { registerUser } from "./auth/registration";
export { verifyEmail, requestPasswordReset, resetPassword } from "./auth/emailFlows";
export {
  registerSchema,
  resetPasswordSchema,
  emailSchema,
  toFieldErrors,
  passwordPolicyMessage,
} from "./auth/validation";
export {
  provisionTenant,
  createBusiness,
  type ProvisionInput,
} from "./tenancy/provisioning";
export { seedCatalogs } from "./tenancy/seed";
export {
  corePermissions,
  hrmPermissions,
  allPermissions,
  type PermissionDef,
  type PermissionGrant,
} from "./authz/catalog";
export { roleTemplates, type RoleTemplate } from "./authz/roleTemplates";
export { loadRequestContext } from "./tenancy/loadContext";
export {
  getPlatformRole,
  getTenantStatus,
  createPlatformAdminUser,
  reissuePlatformAdminToken,
  changeTenantStatusAudited,
  listTenantMetadata,
  type PlatformRole,
  type TenantMetadata,
} from "./tenancy/platformSupport";
export { invalidateTenantCache, invalidateMembershipCache } from "./tenancy/contextCache";
export { assertPermission, assertModule } from "./authz/assert";
export { widestScope } from "./authz/scope";
export { scopeFilterFor, type ScopeColumns } from "./authz/repo/scopeFilter";

// --- settings (Task 11 Part B) ---
export {
  getTenantProfile,
  updateTenantProfile,
  listModules,
  setModuleEnabled,
  createBranch,
  updateBranch,
  listBranches,
  type TenantProfile,
  type ModuleInfo,
  type Branch,
} from "./settings";
// --- end settings ---

// --- Members, invitations and roles (Task 11A) ---
export { inviteUser, acceptInvitation } from "./users/service/invitations";
export { listMembers, setMemberRoles, disableMember, type Member } from "./users/service/members";
export { setMembershipEmployee } from "./users/service/employeeLink";
export { listRoles, createRole, updateRolePermissions, type RoleView } from "./users/service/roles";
// --- end Members, invitations and roles ---

// --- App shell / UI support (Task 12A) ---
export { buildNavigation, type NavItem } from "./tenancy/navigation";
export {
  getDashboardSummary,
  getShellInfo,
  listMyWorkspaces,
  type DashboardSummary,
  type ShellInfo,
  type Workspace,
} from "./tenancy/dashboardService";
export { getSessionInfo, type SessionInfo } from "./auth/sessionInfo";
// --- end App shell / UI support ---

// --- Audit log viewer (Task 12B) ---
export { listAuditLogs, type AuditLogEntry } from "./audit/auditService";
// --- end Audit log viewer ---

// --- Files (Phase 2A Task 1) ---
export type { FileStorage } from "./files/storage";
export { getFileStorage } from "./files/storage";
export { createLocalDiskStorage } from "./files/localDisk";
export { validateUpload, type UploadKind } from "./files/validateUpload";
export {
  withUploadedFile,
  readStoredFile,
  listStoredFileMeta,
  detachFile,
  discardStoredBytes,
  type StoredFile,
} from "./files/fileService";
// --- end Files ---

// --- Context enrichers (Phase 2A Task 2) ---
export {
  registerContextEnricher,
  clearContextEnrichers,
  type ContextEnricher,
  type ContextEnrichment,
} from "./tenancy/contextEnrichers";
// --- end Context enrichers ---

// --- Event consumer (Phase 2B Task 1) ---
export {
  registerEventHandler,
  clearEventHandlers,
  type EventHandler,
  type OutboxEvent,
} from "./events/registry";
export { processOutboxBatch, safeErr, MAX_ATTEMPTS, type OutboxBatchResult } from "./events/consumer";
// --- end Event consumer ---
