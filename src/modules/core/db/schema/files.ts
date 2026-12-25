// Uploaded file metadata (bytes live in FileStorage) [Phase 2A Task 1]. Tenant-owned, RLS.
import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { idPk, tenantIdCol, timestamps } from "./columns";
import { users } from "./identity";
import { tenants } from "./platform";

export const files = pgTable(
  "files",
  {
    id: idPk(),
    tenantId: tenantIdCol().references(() => tenants.id),
    storageKey: text("storage_key").notNull().unique(),
    originalName: text("original_name").notNull(),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id),
    ...timestamps(),
  },
  (t) => [
    unique("files_tenant_id_id_key").on(t.tenantId, t.id),
    check("files_size_check", sql`size > 0`),
  ],
);
