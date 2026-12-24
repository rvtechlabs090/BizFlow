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
