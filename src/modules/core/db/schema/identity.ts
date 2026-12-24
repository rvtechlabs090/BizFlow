// Identity tables [03 §5.2, 05 §2.1]. All global (no RLS): users, platform_admins, sessions,
// email_tokens, rate_limits. Access to these is controlled in the service layer.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { citext, idPk, inList, timestamps, tstz } from "./columns";
import { tenants } from "./platform";

export const userStatuses = ["active", "disabled"] as const;
export const platformRoles = ["super_admin", "admin", "support"] as const;
export const sessionKinds = ["tenant", "platform"] as const;
export const emailTokenPurposes = ["verify", "reset"] as const;

export const users = pgTable(
  "users",
  {
    id: idPk(),
    email: citext("email").notNull().unique(),
    /** Argon2id; null until the user sets a password (e.g. platform admin set-password link). */
    passwordHash: text("password_hash"),
    emailVerifiedAt: tstz("email_verified_at"),
    name: text("name").notNull(),
    status: text("status", { enum: userStatuses }).notNull().default("active"),
    failedLogins: integer("failed_logins").notNull().default(0),
    lockedUntil: tstz("locked_until"),
    lastLoginAt: tstz("last_login_at"),
    /** Reserved for TOTP (Phase 7). */
    mfaSecret: text("mfa_secret"),
    ...timestamps(),
  },
  () => [
    check("users_status_check", sql.raw(`status in (${inList(userStatuses)})`)),
  ],
);

export const platformAdmins = pgTable(
  "platform_admins",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    platformRole: text("platform_role", { enum: platformRoles }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps(),
  },
  () => [
    check(
      "platform_admins_platform_role_check",
      sql.raw(`platform_role in (${inList(platformRoles)})`),
    ),
  ],
);

/** Opaque DB sessions: only the SHA-256 of the 256-bit token is stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: idPk(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: sessionKinds }).notNull().default("tenant"),
    activeTenantId: uuid("active_tenant_id").references(() => tenants.id),
    /** Absolute expiry (created_at + 14 d); idle expiry is derived from last_seen_at. */
    expiresAt: tstz("expires_at").notNull(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    revokedAt: tstz("revoked_at"),
    ...timestamps(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    check("sessions_kind_check", sql.raw(`kind in (${inList(sessionKinds)})`)),
  ],
);

/** Single-use hashed tokens for email verification (24 h) and password reset (1 h). */
export const emailTokens = pgTable(
  "email_tokens",
  {
    id: idPk(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose", { enum: emailTokenPurposes }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: tstz("expires_at").notNull(),
    usedAt: tstz("used_at"),
    ...timestamps(),
  },
  (t) => [
    index("email_tokens_user_id_idx").on(t.userId),
    check(
      "email_tokens_purpose_check",
      sql.raw(`purpose in (${inList(emailTokenPurposes)})`),
    ),
  ],
);

/** Fixed-window counters keyed by string (e.g. `login:ip:<ip>`). Global, no RLS. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: tstz("window_start").notNull(),
  count: integer("count").notNull().default(0),
  ...timestamps(),
});
