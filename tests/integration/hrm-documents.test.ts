import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const auditFailure = vi.hoisted(() => ({ on: false }));

// Must run before `@/lib/env` is evaluated (imports are hoisted).
const storageDir = vi.hoisted(() => {
  const d = `${process.env.TEMP ?? process.env.TMPDIR ?? "/tmp"}/bizos-hrm-docs-${process.pid}-${Date.now()}`;
  process.env.FILE_STORAGE_DIR = d;
  return d;
});

vi.mock("@/modules/core", async (orig) => {
  const actual = await orig<typeof import("@/modules/core")>();
  return {
    ...actual,
    recordAudit: (...a: Parameters<typeof actual.recordAudit>) => {
      if (auditFailure.on) throw new Error("audit down");
      return actual.recordAudit(...a);
    },
  };
});

import { eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, NotFoundError, UnauthenticatedError, ValidationError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { auditLogs, files } from "@/modules/core/db/schema";
import { getFileStorage } from "@/modules/core";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { employees } from "@/modules/hrm/db/schema";
import {
  deleteDocument,
  listDocuments,
  openDocument,
  openEmployeePhoto,
  removeEmployeePhoto,
  setEmployeePhoto,
  uploadDocument,
} from "@/modules/hrm/service/documents";
import { respondWithFile, cookieValue } from "@/app/api/hrm/_lib/fileResponse";
import { provision } from "./helpers/membersFixture";
import { ctxWithHrm, mkDepartment, mkEmployee } from "./helpers/hrmFixtures";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
const png2 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 9)]);
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(100, 1)]);
const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100, 1)]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 3)]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x20, 0, 0, 0]), Buffer.from("WEBP"), Buffer.alloc(40, 3)]);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const html = Buffer.from("<!doctype html><script>alert(1)</script>");
const meta = { type: "contract", title: "Contract", visibleToEmployee: false };

const DM = "hrm.document.manage";
const DR = "hrm.document.read";
const U = "hrm.employee.update";
const R = "hrm.employee.read";

describe("hrm photos and documents", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
    rmSync(storageDir, { recursive: true, force: true });
  });

  const newTenant = async () => (await provision(t, `Biz ${newId()}`)).tenantId;
  const exists = (key: string) =>
    getFileStorage().get(key).then(
      () => true,
      () => false,
    );
  const fileRow = (tenantId: string, id: string) =>
    asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(files).where(eq(files.id, id)))[0]);
  const audits = (tenantId: string, action: string) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, action)));

  it("uploads, lists, opens and deletes a document with audit and byte cleanup", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [DM, DR, R]);
    const emp = await mkEmployee(t, tenantId);
    const doc = await uploadDocument(ctx, emp, { ...meta, title: "  Signed contract " }, { data: pdf, originalName: "../../x.pdf" }, t.appDb);
    expect(doc).toMatchObject({ title: "Signed contract", type: "contract", fileName: "x.pdf", mime: "application/pdf", size: pdf.length });
    const listed = await listDocuments(ctx, emp, t.appDb);
    expect(listed.map((d) => d.id)).toEqual([doc.id]);
    const opened = await openDocument(ctx, doc.id, t.appDb);
    expect(opened).toMatchObject({ mime: "application/pdf", fileName: "x.pdf" });
    expect(opened.data.equals(pdf)).toBe(true);

    const up = await audits(tenantId, "employee_document.uploaded");
    expect(up).toHaveLength(1);
    expect(JSON.stringify(up[0]!.after)).toContain(doc.fileId);
    expect(JSON.stringify(up[0]!.after)).not.toContain("%PDF");

    const key = (await fileRow(tenantId, doc.fileId))!.storageKey;
    expect(await exists(key)).toBe(true);
    await deleteDocument(ctx, doc.id, t.appDb);
    expect(await listDocuments(ctx, emp, t.appDb)).toEqual([]);
    expect(await fileRow(tenantId, doc.fileId)).toBeUndefined();
    expect(await exists(key)).toBe(false);
    expect(await audits(tenantId, "employee_document.deleted")).toHaveLength(1);
  });

  it("a failing byte discard after commit is logged as a warning and does not fail the delete", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [DM, DR]);
    const emp = await mkEmployee(t, tenantId);
    const doc = await uploadDocument(ctx, emp, meta, { data: pdf, originalName: "x.pdf" }, t.appDb);
    const del = vi.spyOn(getFileStorage(), "delete").mockRejectedValueOnce(new Error("disk gone"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await deleteDocument(ctx, doc.id, t.appDb);
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
      const line = String(warn.mock.calls[0]![0]);
      expect(line).toContain("could not delete stored file bytes");
      expect(line).toContain("disk gone");
    } finally {
      warn.mockRestore();
      del.mockRestore();
    }
    expect(await listDocuments(ctx, emp, t.appDb)).toEqual([]);
  });

  it("rejects hostile uploads: renamed exe, empty, oversize, bad metadata", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [DM, DR]);
    const emp = await mkEmployee(t, tenantId);
    const up = (data: Buffer, m = meta) => uploadDocument(ctx, emp, m, { data, originalName: "a.pdf" }, t.appDb);
    expect(await rejection(up(exe))).toBeInstanceOf(ValidationError);
    expect(await rejection(up(Buffer.alloc(0)))).toBeInstanceOf(ValidationError);
    expect(await rejection(up(Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(5_242_880)])))).toBeInstanceOf(ValidationError);
    expect(await rejection(up(pdf, { ...meta, type: "selfie" }))).toBeInstanceOf(ValidationError);
    expect(await rejection(up(pdf, { ...meta, title: "  " }))).toBeInstanceOf(ValidationError);
    expect(await listDocuments(ctx, emp, t.appDb)).toEqual([]);
  });

  it("photo accepts only images up to 2 MiB", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [U, R]);
    const emp = await mkEmployee(t, tenantId);
    expect(await rejection(setEmployeePhoto(ctx, emp, { data: pdf, originalName: "p.png" }, t.appDb))).toBeInstanceOf(ValidationError);
    expect(await rejection(setEmployeePhoto(ctx, emp, { data: exe, originalName: "p.png" }, t.appDb))).toBeInstanceOf(ValidationError);
    const big = Buffer.concat([png, Buffer.alloc(2_097_152)]);
    expect(await rejection(setEmployeePhoto(ctx, emp, { data: big, originalName: "p.png" }, t.appDb))).toBeInstanceOf(ValidationError);
    await setEmployeePhoto(ctx, emp, { data: png, originalName: "p.png" }, t.appDb);
    expect((await openEmployeePhoto(ctx, emp, t.appDb)).mime).toBe("image/png");
  });

  it("replacing a photo drops the old bytes only after commit; a failed replace keeps the old one", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [U, R]);
    const emp = await mkEmployee(t, tenantId);
    const photoId = async () =>
      (await asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(employees).where(eq(employees.id, emp)))[0]!)).photoFileId;
    await setEmployeePhoto(ctx, emp, { data: png, originalName: "a.png" }, t.appDb);
    const first = (await photoId())!;
    const firstKey = (await fileRow(tenantId, first))!.storageKey;

    // failed replace: invalid bytes -> nothing changes
    await rejection(setEmployeePhoto(ctx, emp, { data: exe, originalName: "b.png" }, t.appDb));
    expect(await photoId()).toBe(first);
    expect(await exists(firstKey)).toBe(true);
    // failed replace inside the transaction (employee does not exist) leaves no stray file either
    expect(await rejection(setEmployeePhoto(ctx, newId(), { data: png2, originalName: "b.png" }, t.appDb))).toBeInstanceOf(NotFoundError);

    await setEmployeePhoto(ctx, emp, { data: png2, originalName: "b.png" }, t.appDb);
    const second = (await photoId())!;
    expect(second).not.toBe(first);
    expect(await fileRow(tenantId, first)).toBeUndefined();
    expect(await exists(firstKey)).toBe(false);
    expect((await openEmployeePhoto(ctx, emp, t.appDb)).data.equals(png2)).toBe(true);
    expect(await audits(tenantId, "employee.photo_changed")).toHaveLength(2);

    await removeEmployeePhoto(ctx, emp, t.appDb);
    expect(await photoId()).toBeNull();
    expect(await rejection(openEmployeePhoto(ctx, emp, t.appDb))).toBeInstanceOf(NotFoundError);
  });

  it("an exited employee's photo is read-only but documents still work", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [U, R, DM, DR]);
    const emp = await mkEmployee(t, tenantId, { status: "resigned", leftOn: "2026-02-01" });
    expect(await rejection(setEmployeePhoto(ctx, emp, { data: png, originalName: "a.png" }, t.appDb))).toBeInstanceOf(ConflictError);
    await uploadDocument(ctx, emp, meta, { data: pdf, originalName: "a.pdf" }, t.appDb);
  });

  it("requires module and permissions", async () => {
    const tenantId = await newTenant();
    const emp = await mkEmployee(t, tenantId);
    const reader = await ctxWithHrm(t, tenantId, [DR]);
    expect(await rejection(uploadDocument(reader, emp, meta, { data: pdf, originalName: "a.pdf" }, t.appDb))).toBeInstanceOf(ForbiddenError);
    const noDocs = await ctxWithHrm(t, tenantId, [R]);
    expect(await rejection(listDocuments(noDocs, emp, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(setEmployeePhoto(noDocs, emp, { data: png, originalName: "a.png" }, t.appDb))).toBeInstanceOf(ForbiddenError);
  });

  it("another tenant's document and employee are 404", async () => {
    const a = await newTenant();
    const b = await newTenant();
    const empA = await mkEmployee(t, a);
    const ctxA = await ctxWithHrm(t, a, [DM, DR, R, U]);
    const ctxB = await ctxWithHrm(t, b, [DM, DR, R, U]);
    const doc = await uploadDocument(ctxA, empA, meta, { data: pdf, originalName: "a.pdf" }, t.appDb);
    expect(await rejection(openDocument(ctxB, doc.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(deleteDocument(ctxB, doc.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(listDocuments(ctxB, empA, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(uploadDocument(ctxB, empA, meta, { data: pdf, originalName: "a.pdf" }, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(setEmployeePhoto(ctxB, empA, { data: png, originalName: "a.png" }, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(openDocument(ctxA, "not-a-uuid", t.appDb))).toBeInstanceOf(NotFoundError);
    expect((await openDocument(ctxA, doc.id, t.appDb)).fileName).toBe("a.pdf");
  });

  it("out-of-scope employees' documents are 404 at department scope", async () => {
    const tenantId = await newTenant();
    const dIn = await mkDepartment(t, tenantId);
    const dOut = await mkDepartment(t, tenantId);
    const inEmp = await mkEmployee(t, tenantId, { departmentId: dIn });
    const outEmp = await mkEmployee(t, tenantId, { departmentId: dOut });
    const admin = await ctxWithHrm(t, tenantId, [DM, DR, R]);
    const inDoc = await uploadDocument(admin, inEmp, meta, { data: pdf, originalName: "i.pdf" }, t.appDb);
    const outDoc = await uploadDocument(admin, outEmp, meta, { data: pdf, originalName: "o.pdf" }, t.appDb);
    const head = await ctxWithHrm(t, tenantId, { [DM]: "department", [DR]: "department", [R]: "department" }, { departmentIds: [dIn] });
    expect((await listDocuments(head, inEmp, t.appDb)).map((d) => d.id)).toEqual([inDoc.id]);
    expect(await rejection(listDocuments(head, outEmp, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(openDocument(head, outDoc.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(deleteDocument(head, outDoc.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(uploadDocument(head, outEmp, meta, { data: pdf, originalName: "x.pdf" }, t.appDb))).toBeInstanceOf(NotFoundError);
    await deleteDocument(head, inDoc.id, t.appDb);
  });

  it("at own scope the employee sees only documents visible to them", async () => {
    const tenantId = await newTenant();
    const me = await mkEmployee(t, tenantId);
    const other = await mkEmployee(t, tenantId);
    const admin = await ctxWithHrm(t, tenantId, [DM, DR, R]);
    const shown = await uploadDocument(admin, me, { ...meta, title: "Shown", visibleToEmployee: true }, { data: pdf, originalName: "s.pdf" }, t.appDb);
    const hidden = await uploadDocument(admin, me, { ...meta, title: "Hidden" }, { data: pdf, originalName: "h.pdf" }, t.appDb);
    const otherDoc = await uploadDocument(admin, other, { ...meta, visibleToEmployee: true }, { data: pdf, originalName: "o.pdf" }, t.appDb);
    const self = await ctxWithHrm(t, tenantId, { [DR]: "own", [R]: "own" }, { employeeId: me });
    expect((await listDocuments(self, me, t.appDb)).map((d) => d.title)).toEqual(["Shown"]);
    expect((await openDocument(self, shown.id, t.appDb)).fileName).toBe("s.pdf");
    expect(await rejection(openDocument(self, hidden.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(openDocument(self, otherDoc.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(listDocuments(self, other, t.appDb))).toBeInstanceOf(NotFoundError);
  });

  it("rejects SVG and HTML as photo and document; accepts JPEG and WebP", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [DM, DR, R, U]);
    const emp = await mkEmployee(t, tenantId);
    for (const bad of [svg, html]) {
      expect(await rejection(setEmployeePhoto(ctx, emp, { data: bad, originalName: "a.png" }, t.appDb))).toBeInstanceOf(ValidationError);
      expect(await rejection(uploadDocument(ctx, emp, meta, { data: bad, originalName: "a.pdf" }, t.appDb))).toBeInstanceOf(ValidationError);
    }
    const empty = (await rejection(uploadDocument(ctx, emp, meta, { data: Buffer.alloc(0), originalName: "a.pdf" }, t.appDb))) as ValidationError;
    expect(JSON.stringify(empty.fieldErrors)).toContain("The file is empty.");
    await setEmployeePhoto(ctx, emp, { data: jpeg, originalName: "a.jpg" }, t.appDb);
    expect((await openEmployeePhoto(ctx, emp, t.appDb)).mime).toBe("image/jpeg");
    await setEmployeePhoto(ctx, emp, { data: webp, originalName: "a.webp" }, t.appDb);
    expect((await openEmployeePhoto(ctx, emp, t.appDb)).mime).toBe("image/webp");
    expect((await uploadDocument(ctx, emp, meta, { data: jpeg, originalName: "a.jpg" }, t.appDb)).mime).toBe("image/jpeg");
    expect((await uploadDocument(ctx, emp, meta, { data: webp, originalName: "a.webp" }, t.appDb)).mime).toBe("image/webp");
  });

  it("a failure after detachFile rolls back: the old photo and its bytes survive, no stray new file", async () => {
    const tenantId = await newTenant();
    const ctx = await ctxWithHrm(t, tenantId, [U, R]);
    const emp = await mkEmployee(t, tenantId);
    await setEmployeePhoto(ctx, emp, { data: png, originalName: "a.png" }, t.appDb);
    const count = () => asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(files)).length);
    const before = await count();
    const oldId = (await asTenant(t.migratorDb, tenantId, async (tx) => (await tx.select().from(employees).where(eq(employees.id, emp)))[0]!)).photoFileId!;
    const oldKey = (await fileRow(tenantId, oldId))!.storageKey;
    auditFailure.on = true;
    try {
      expect(((await rejection(setEmployeePhoto(ctx, emp, { data: png2, originalName: "b.png" }, t.appDb))) as Error).message).toBe("audit down");
    } finally {
      auditFailure.on = false;
    }
    expect(await count()).toBe(before);
    expect(await fileRow(tenantId, oldId)).toBeDefined();
    expect(await exists(oldKey)).toBe(true);
    expect((await openEmployeePhoto(ctx, emp, t.appDb)).data.equals(png)).toBe(true);
  });

  it("below all scope, hidden documents about yourself are unreachable; colleagues' are visible", async () => {
    const tenantId = await newTenant();
    const dept = await mkDepartment(t, tenantId);
    const mgr = await mkEmployee(t, tenantId, { departmentId: dept });
    const colleague = await mkEmployee(t, tenantId, { departmentId: dept });
    const admin = await ctxWithHrm(t, tenantId, [DM, DR, R]);
    const mine = await uploadDocument(admin, mgr, meta, { data: pdf, originalName: "m.pdf" }, t.appDb);
    const theirs = await uploadDocument(admin, colleague, meta, { data: pdf, originalName: "c.pdf" }, t.appDb);
    const grants = { [DM]: "department", [DR]: "department", [R]: "department" } as const;
    const head = await ctxWithHrm(t, tenantId, grants, { employeeId: mgr, departmentIds: [dept] });
    expect(await listDocuments(head, mgr, t.appDb)).toEqual([]);
    expect(await rejection(openDocument(head, mine.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect(await rejection(deleteDocument(head, mine.id, t.appDb))).toBeInstanceOf(NotFoundError);
    expect((await listDocuments(head, colleague, t.appDb)).map((d) => d.id)).toEqual([theirs.id]);
    expect((await openDocument(head, theirs.id, t.appDb)).fileName).toBe("c.pdf");
    const all = await ctxWithHrm(t, tenantId, [DM, DR, R], { employeeId: mgr });
    expect((await listDocuments(all, mgr, t.appDb)).map((d) => d.id)).toEqual([mine.id]);
    expect((await openDocument(all, mine.id, t.appDb)).fileName).toBe("m.pdf");
  });

  describe("route responses", () => {
    const open = (ctx: Awaited<ReturnType<typeof ctxWithHrm>>, id: string) => (c: typeof ctx) => openDocument(c, id, t.appDb).then((r) => r);
    it("sets attachment/inline, nosniff and no-store headers", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, [DM, DR, R, U]);
      const emp = await mkEmployee(t, tenantId);
      const doc = await uploadDocument(ctx, emp, meta, { data: pdf, originalName: "R\u00e9sum\u00e9 (final).pdf" }, t.appDb);
      await setEmployeePhoto(ctx, emp, { data: png, originalName: "me.png" }, t.appDb);

      const r = await respondWithFile(async () => ctx, open(ctx, doc.id), "attachment");
      expect(r.status).toBe(200);
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      expect(r.headers.get("content-type")).toBe("application/pdf");
      expect(r.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''R%C3%A9sum%C3%A9%20%28final%29.pdf");
      expect(Buffer.from(await r.arrayBuffer()).equals(pdf)).toBe(true);

      const p = await respondWithFile(async () => ctx, (c) => openEmployeePhoto(c, emp, t.appDb), "inline");
      expect(p.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''me.png");
      expect(p.headers.get("x-content-type-options")).toBe("nosniff");
    });

    it("no session is 401 JSON; unreadable files are 404 with the same headers", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, [DR]);
      const none = await respondWithFile(async () => { throw new UnauthenticatedError(); }, open(ctx, newId()), "attachment");
      expect(none.status).toBe(401);
      expect(none.headers.get("content-type")).toContain("application/json");
      expect(none.headers.get("x-content-type-options")).toBe("nosniff");
      const missing = await respondWithFile(async () => ctx, open(ctx, newId()), "attachment");
      expect(missing.status).toBe(404);
      expect(missing.headers.get("cache-control")).toBe("private, no-store");
      const noPerm = await ctxWithHrm(t, tenantId, [R]);
      expect((await respondWithFile(async () => noPerm, open(noPerm, newId()), "attachment")).status).toBe(404);
    });

    it("keeps a hostile file name inert in Content-Disposition and turns crashes into a headed 500", async () => {
      const tenantId = await newTenant();
      const ctx = await ctxWithHrm(t, tenantId, [DR]);
      const r = await respondWithFile(async () => ctx, async () => ({ data: pdf, mime: "application/pdf", fileName: 'a"\r\nX-Evil: 1;b.pdf' }), "attachment");
      const cd = r.headers.get("content-disposition")!;
      expect(cd.slice(cd.indexOf("''") + 2)).toBe("a%22%0D%0AX-Evil%3A%201%3Bb.pdf");
      expect(r.headers.get("x-evil")).toBeNull();
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const boom = await respondWithFile(async () => ctx, async () => { throw new Error("secret /path"); }, "attachment");
      expect(boom.status).toBe(500);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0]![0])).toContain("file download failed");
      errSpy.mockRestore();
      expect(await boom.text()).toBe('{"error":"Server error"}');
      expect(boom.headers.get("x-content-type-options")).toBe("nosniff");
      expect(boom.headers.get("cache-control")).toBe("private, no-store");
    });

    it("reads the session cookie from the Cookie header", () => {
      expect(cookieValue("a=1; sid=abc%20d; b=2", "sid")).toBe("abc d");
      expect(cookieValue("a=1", "sid")).toBeUndefined();
      expect(cookieValue(null, "sid")).toBeUndefined();
    });
  });
});
