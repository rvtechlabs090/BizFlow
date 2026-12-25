import { z } from "zod";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import {
  assertModule,
  assertPermission,
  detachFile,
  discardStoredBytes,
  getAppDb,
  listStoredFileMeta,
  readStoredFile,
  recordAudit,
  validateUpload,
  withTenant,
  withUploadedFile,
  type Db,
  type RequestContext,
  type StoredFile,
  type Tx,
} from "@/modules/core";
import {
  deleteDocumentRow,
  documentTypes,
  findDocumentRow,
  insertDocumentRow,
  listDocumentRows,
  setPhotoFileId,
  type DocumentRow,
} from "../repo/documentRepo";
import { findEmployeeInScope } from "../repo/employeeRepo";
import { lockTenantScope } from "../repo/lock";

const READ = "hrm.employee.read";
const UPDATE = "hrm.employee.update";
const DOC_READ = "hrm.document.read";
const DOC_MANAGE = "hrm.document.manage";
const EXITED = ["resigned", "terminated", "retired"];
const DOCUMENT_CEILING = 5_242_880;

export type EmployeeDocument = {
  id: string;
  employeeId: string;
  type: (typeof documentTypes)[number];
  title: string;
  fileId: string;
  fileName: string;
  mime: string;
  size: number;
  visibleToEmployee: boolean;
  createdAt: Date;
};
export type Upload = { data: Buffer; originalName: string };
export type OpenedFile = { data: Buffer; mime: string; fileName: string };

const documentInputSchema = z.object({
  type: z.enum(documentTypes),
  title: z.string().trim().min(1, "Enter a title").max(200, "Use at most 200 characters"),
  visibleToEmployee: z.boolean(),
});

const asId = (id: string, what: string): string => {
  if (!z.uuid().safeParse(id).success) throw new NotFoundError(`${what} not found`);
  return id;
};
const employeeNotFound = () => new NotFoundError("Employee not found");
const documentNotFound = () => new NotFoundError("Document not found");

/** Documents are capped at the smaller of FILE_MAX_BYTES and 5 MiB. */
const documentLimit = () => Math.min(env.FILE_MAX_BYTES, DOCUMENT_CEILING);

const toDocument = (row: DocumentRow, file: StoredFile): EmployeeDocument => ({
  id: row.id,
  employeeId: row.employeeId,
  type: row.type,
  title: row.title,
  fileId: row.fileId,
  fileName: file.originalName,
  mime: file.mime,
  size: file.size,
  visibleToEmployee: row.visibleToEmployee,
  createdAt: row.createdAt,
});

/**
 * Documents flagged hidden are unreachable at `own` scope, and for anyone below `all` scope looking
 * at their own record (a manager must not see a hidden letter about themself).
 */
const visibleOnly = (ctx: RequestContext, code: string, employeeId: string) => {
  const scope = ctx.permissions.get(code);
  return scope === "own" || (scope !== "all" && ctx.employeeId === employeeId);
};
const discard = (key: string) =>
  discardStoredBytes(key).catch((err: unknown) =>
    logger.warn("could not delete stored file bytes", { storageKey: key, error: err instanceof Error ? err.message : "unknown" }),
  );

// --- Photo -----------------------------------------------------------------------------------

/** Needs `hrm.employee.update` in scope. The old photo's bytes are deleted only after commit. */
export async function setEmployeePhoto(ctx: RequestContext, employeeId: string, upload: Upload, db: Db = getAppDb()): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  asId(employeeId, "Employee");
  const oldKey = await withUploadedFile(
    ctx,
    { data: upload.data, originalName: upload.originalName, kind: "photo" },
    async (tx, file) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      await lockTenantScope(tx, ctx.tenantId, `photo:${employeeId}`);
      const emp = await findEmployeeInScope(tx, ctx, UPDATE, employeeId);
      if (!emp) throw employeeNotFound();
      if (EXITED.includes(emp.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left; the record is read-only");
      await setPhotoFileId(tx, employeeId, file.id);
      const previousKey = emp.photoFileId ? await detachFile(tx, emp.photoFileId) : null;
      await recordAudit(tx, ctx, {
        action: "employee.photo_changed",
        entityType: "employee",
        entityId: employeeId,
        after: { fileId: file.id, size: file.size, mime: file.mime, previousFileId: emp.photoFileId },
      });
      return previousKey;
    },
    db,
  );
  if (oldKey) await discard(oldKey);
}

export async function removeEmployeePhoto(ctx: RequestContext, employeeId: string, db: Db = getAppDb()): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, UPDATE);
  asId(employeeId, "Employee");
  const key = await withTenant(
    ctx.tenantId,
    async (tx) => {
      await lockTenantScope(tx, ctx.tenantId, "employees");
      await lockTenantScope(tx, ctx.tenantId, `photo:${employeeId}`);
      const emp = await findEmployeeInScope(tx, ctx, UPDATE, employeeId);
      if (!emp) throw employeeNotFound();
      if (EXITED.includes(emp.status)) throw new ConflictError("EMPLOYEE_EXITED", "This employee has left; the record is read-only");
      if (!emp.photoFileId) return null;
      await setPhotoFileId(tx, employeeId, null);
      const storageKey = await detachFile(tx, emp.photoFileId);
      await recordAudit(tx, ctx, {
        action: "employee.photo_changed",
        entityType: "employee",
        entityId: employeeId,
        after: { fileId: null, previousFileId: emp.photoFileId },
      });
      return storageKey;
    },
    db,
  );
  if (key) await discard(key);
}

/** Needs `hrm.employee.read` in scope. */
export async function openEmployeePhoto(ctx: RequestContext, employeeId: string, db: Db = getAppDb()): Promise<OpenedFile> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, READ);
  asId(employeeId, "Employee");
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const emp = await findEmployeeInScope(tx, ctx, READ, employeeId);
      if (!emp?.photoFileId) throw new NotFoundError("Photo not found");
      const { file, data } = await readStoredFile(tx, emp.photoFileId);
      return { data, mime: file.mime, fileName: file.originalName };
    },
    db,
  );
}

// --- Documents -------------------------------------------------------------------------------

/** Needs `hrm.document.manage` in scope. Exited employees can still receive documents. */
export async function uploadDocument(
  ctx: RequestContext,
  employeeId: string,
  input: { type: string; title: string; visibleToEmployee: boolean },
  upload: Upload,
  db: Db = getAppDb(),
): Promise<EmployeeDocument> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, DOC_MANAGE);
  asId(employeeId, "Employee");
  const parsed = documentInputSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(z.flattenError(parsed.error).fieldErrors);
  const data = parsed.data;
  validateUpload({ data: upload.data, kind: "document", maxBytes: documentLimit() });
  return withUploadedFile(
    ctx,
    { data: upload.data, originalName: upload.originalName, kind: "document" },
    async (tx: Tx, file) => {
      const emp = await findEmployeeInScope(tx, ctx, DOC_MANAGE, employeeId);
      if (!emp) throw employeeNotFound();
      const row = await insertDocumentRow(tx, {
        tenantId: ctx.tenantId,
        employeeId,
        type: data.type,
        title: data.title,
        fileId: file.id,
        visibleToEmployee: data.visibleToEmployee,
      });
      await recordAudit(tx, ctx, {
        action: "employee_document.uploaded",
        entityType: "employee_document",
        entityId: row.id,
        after: { employeeId, type: row.type, title: row.title, fileId: file.id, size: file.size },
      });
      return toDocument(row, file);
    },
    db,
  );
}

/** Needs `hrm.document.read` in scope; at `own` scope only documents visible to the employee. */
export async function listDocuments(ctx: RequestContext, employeeId: string, db: Db = getAppDb()): Promise<EmployeeDocument[]> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, DOC_READ);
  asId(employeeId, "Employee");
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const emp = await findEmployeeInScope(tx, ctx, DOC_READ, employeeId);
      if (!emp) throw employeeNotFound();
      const rows = await listDocumentRows(tx, employeeId, visibleOnly(ctx, DOC_READ, employeeId));
      const metas = new Map((await listStoredFileMeta(tx, rows.map((r) => r.fileId))).map((f) => [f.id, f]));
      return rows.flatMap((r) => {
        const f = metas.get(r.fileId);
        return f ? [toDocument(r, f)] : [];
      });
    },
    db,
  );
}

/** Row + employee scope check shared by open/delete. */
async function documentInScope(tx: Tx, ctx: RequestContext, code: string, documentId: string): Promise<DocumentRow> {
  const row = await findDocumentRow(tx, documentId);
  if (!row) throw documentNotFound();
  const emp = await findEmployeeInScope(tx, ctx, code, row.employeeId);
  if (!emp) throw documentNotFound();
  if (visibleOnly(ctx, code, row.employeeId) && !row.visibleToEmployee) throw documentNotFound();
  return row;
}

export async function openDocument(ctx: RequestContext, documentId: string, db: Db = getAppDb()): Promise<OpenedFile> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, DOC_READ);
  asId(documentId, "Document");
  return withTenant(
    ctx.tenantId,
    async (tx) => {
      const row = await documentInScope(tx, ctx, DOC_READ, documentId);
      const { file, data } = await readStoredFile(tx, row.fileId);
      return { data, mime: file.mime, fileName: file.originalName };
    },
    db,
  );
}

export async function deleteDocument(ctx: RequestContext, documentId: string, db: Db = getAppDb()): Promise<void> {
  assertModule(ctx, "hrm");
  assertPermission(ctx, DOC_MANAGE);
  asId(documentId, "Document");
  const key = await withTenant(
    ctx.tenantId,
    async (tx) => {
      const row = await documentInScope(tx, ctx, DOC_MANAGE, documentId);
      const meta = (await listStoredFileMeta(tx, [row.fileId]))[0];
      await deleteDocumentRow(tx, row.id);
      const storageKey = await detachFile(tx, row.fileId);
      await recordAudit(tx, ctx, {
        action: "employee_document.deleted",
        entityType: "employee_document",
        entityId: row.id,
        before: { employeeId: row.employeeId, type: row.type, title: row.title, fileId: row.fileId, size: meta?.size ?? null },
      });
      return storageKey;
    },
    db,
  );
  await discard(key);
}
