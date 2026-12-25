import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import { newId } from "@/lib/ids";
import { auditLogs, outboxEvents } from "@/modules/core/db/schema";
import { seedCatalogs } from "@/modules/core/tenancy/seed";
import { departments, designations, employees, employmentHistory } from "@/modules/hrm/db/schema";
import { commitEmployeeImport, getEmployeeImportTemplate, previewEmployeeImport } from "@/modules/hrm/service/import";
import { provision } from "./helpers/membersFixture";
import { ctxWithHrm, mkDepartment, mkDesignation, mkEmployee } from "./helpers/hrmFixtures";
import { asTenant, createTestDatabase, rejection, type TestDatabase } from "./helpers/db";

const IMPORT = "hrm.employee.import";
const CREATE = "hrm.employee.create";
const FULL = [IMPORT, CREATE, "hrm.employee.sensitive.read", "hrm.department.manage", "hrm.designation.manage"];
const HEAD = "employee_no,first_name,last_name,nic,dob,gender,marital_status,email,phone,address,department,designation,branch,manager_employee_no,employment_type,joined_on,probation_ends_on";
const line = (o: Record<string, string>) =>
  HEAD.split(",").map((c) => {
    const v = o[c] ?? "";
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
const csv = (...rows: Record<string, string>[]) => [HEAD, ...rows.map(line)].join("\r\n") + "\r\n";
const p = (n: number, over: Record<string, string> = {}) => ({
  first_name: `First${n}`,
  last_name: `Last${n}`,
  joined_on: "2026-01-05",
  ...over,
});

describe("hrm employee import", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase({ appPoolMax: 8 });
    await seedCatalogs(t.migratorDb);
  });
  afterAll(async () => {
    await t?.drop();
  });

  const newTenant = async () => (await provision(t, `Biz ${newId()}`)).tenantId;
  const setup = async () => {
    const tenantId = await newTenant();
    return { tenantId, ctx: await ctxWithHrm(t, tenantId, FULL) };
  };
  const all = (tenantId: string) => asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(employees));
  const audits = (tenantId: string, action: string) =>
    asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs).where(eq(auditLogs.action, action)));
  const opts = { createMissing: false };

  it("requires module + permission, for preview, commit and the template", async () => {
    const { tenantId } = await setup();
    const ctx = await ctxWithHrm(t, tenantId, ["hrm.employee.create"]);
    const file = csv(p(1));
    expect(await rejection(previewEmployeeImport(ctx, file, opts, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(commitEmployeeImport(ctx, file, opts, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(() => getEmployeeImportTemplate(ctx)).toThrow(ForbiddenError);
    const importOnly = await ctxWithHrm(t, tenantId, [IMPORT]);
    expect(await rejection(previewEmployeeImport(importOnly, file, opts, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await rejection(commitEmployeeImport(importOnly, file, opts, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(() => getEmployeeImportTemplate(importOnly)).toThrow(ForbiddenError);
    const noModule = { ...(await ctxWithHrm(t, tenantId, FULL)), enabledModules: new Set(["core"]) };
    expect(await rejection(commitEmployeeImport(noModule, file, opts, t.appDb))).toBeInstanceOf(ForbiddenError);
    expect(await all(tenantId)).toHaveLength(0);
  });

  it("imports 5 rows incl. quoted commas, BOM and CRLF, with history, events and audit", async () => {
    const { tenantId, ctx } = await setup();
    const file =
      "\uFEFF" +
      csv(
        p(1, { address: "1 Main St, Colombo", nic: "199012345678", email: "A@X.TEST", gender: "Female" }),
        p(2, { employee_no: "HR/002" }),
        p(3, { last_name: 'O"Brien' }),
        p(4, { employment_type: "contract", probation_ends_on: "2026-07-05" }),
        p(5, { dob: "1990-05-17", phone: "+94 77 123 4567" }),
      );
    const r = await commitEmployeeImport(ctx, file, opts, t.appDb);
    expect(r).toEqual({ created: 5 });
    const rows = (await all(tenantId)).sort((a, b) => a.firstName.localeCompare(b.firstName));
    expect(rows.map((x) => x.employeeNo).sort()).toEqual(["EMP-0001", "EMP-0002", "EMP-0003", "EMP-0004", "HR/002"].sort());
    expect(rows[0]).toMatchObject({ address: "1 Main St, Colombo", email: "a@x.test", gender: "female", status: "active" });
    expect(rows[2]!.lastName).toBe('O"Brien');
    expect(rows[3]).toMatchObject({ employmentType: "contract", probationEndsOn: "2026-07-05" });

    const hist = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(employmentHistory));
    expect(hist).toHaveLength(5);
    expect(hist.every((h) => h.changeType === "join")).toBe(true);
    const ev = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "EmployeeJoined")));
    expect(ev).toHaveLength(5);

    const created = await audits(tenantId, "employee.created");
    expect(created).toHaveLength(5);
    expect(created.every((a) => (a.after as { via: string }).via === "import")).toBe(true);
    expect(JSON.stringify(created)).not.toContain("199012345678");
    const summary = await audits(tenantId, "employee.imported");
    expect(summary).toHaveLength(1);
    expect(summary[0]!.after).toMatchObject({ created: 5 });
  });

  it("a bad row at the end creates zero employees", async () => {
    const { tenantId, ctx } = await setup();
    const file = csv(p(1), p(2), p(3), p(4, { joined_on: "not-a-date" }));
    const err = await rejection(commitEmployeeImport(ctx, file, opts, t.appDb));
    expect(err).toBeInstanceOf(ValidationError);
    expect(Object.keys((err as ValidationError).fieldErrors).join()).toContain("row 5");
    expect(await all(tenantId)).toHaveLength(0);
    expect(await audits(tenantId, "employee.imported")).toHaveLength(0);
    expect(await audits(tenantId, "employee.created")).toHaveLength(0);
  });

  it("reports duplicate number / NIC / email inside the file and against existing rows with row numbers", async () => {
    const { tenantId, ctx } = await setup();
    await mkEmployee(t, tenantId, { employeeNo: "OLD-1", nic: "199111111111", email: "old@x.test" });
    const file = csv(
      p(1, { employee_no: "N1", nic: "199222222222", email: "n1@x.test" }),
      p(2, { employee_no: "n1" }), // row 3: dup in file (case-insensitive)
      p(3, { nic: "199222222222" }), // row 4: dup NIC in file
      p(4, { email: "N1@x.test" }), // row 5: dup email in file
      p(5, { employee_no: "OLD-1" }), // row 6: dup vs existing
      p(6, { nic: "199111111111" }), // row 7
      p(7, { email: "old@x.test" }), // row 8
    );
    const pre = await previewEmployeeImport(ctx, file, opts, t.appDb);
    const key = (e: { row: number; field: string }) => `${e.row}:${e.field}`;
    expect(pre.errors.map(key)).toEqual(["3:employee_no", "4:nic", "5:email", "6:employee_no", "7:nic", "8:email"]);
    expect(pre.rowCount).toBe(7);
    expect(pre.toCreate).toBe(1);
    expect(await rejection(commitEmployeeImport(ctx, file, opts, t.appDb))).toBeInstanceOf(ValidationError);
    expect(await all(tenantId)).toHaveLength(1);
  });

  it("unknown department/designation fail without createMissing and are created with it", async () => {
    const { tenantId, ctx } = await setup();
    const existingDept = await mkDepartment(t, tenantId, { name: "Finance" });
    const existingDesig = await mkDesignation(t, tenantId, { title: "Manager" });
    const file = csv(
      p(1, { department: "finance", designation: "manager" }),
      p(2, { department: "Sales", designation: "Rep" }),
      p(3, { department: "SALES", designation: "rep" }),
    );
    const pre = await previewEmployeeImport(ctx, file, opts, t.appDb);
    expect(pre.errors.map((e) => `${e.row}:${e.field}`)).toEqual(["3:department", "3:designation", "4:department", "4:designation"]);
    expect(await rejection(commitEmployeeImport(ctx, file, opts, t.appDb))).toBeInstanceOf(ValidationError);
    expect(await all(tenantId)).toHaveLength(0);

    const pre2 = await previewEmployeeImport(ctx, file, { createMissing: true }, t.appDb);
    expect(pre2.errors).toEqual([]);
    expect(pre2.newDepartments).toEqual(["Sales"]);
    expect(pre2.newDesignations).toEqual(["Rep"]);
    expect(await commitEmployeeImport(ctx, file, { createMissing: true }, t.appDb)).toEqual({ created: 3 });
    const depts = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(departments));
    const desigs = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(designations));
    expect(depts).toHaveLength(2);
    expect(desigs).toHaveLength(2);
    const rows = await all(tenantId);
    const f1 = rows.find((r) => r.firstName === "First1")!;
    expect(f1.departmentId).toBe(existingDept);
    expect(f1.designationId).toBe(existingDesig);
    const f2 = rows.find((r) => r.firstName === "First2")!;
    const f3 = rows.find((r) => r.firstName === "First3")!;
    expect(f2.departmentId).toBe(f3.departmentId);
    expect(f2.departmentId).not.toBeNull();
  });

  it("branches must exist even with createMissing", async () => {
    const { ctx } = await setup();
    const pre = await previewEmployeeImport(ctx, csv(p(1, { branch: "Nowhere" })), { createMissing: true }, t.appDb);
    expect(pre.errors).toEqual([expect.objectContaining({ row: 2, field: "branch" })]);
  });

  it("resolves a manager by employee_no within the file (earlier rows only) and in the database", async () => {
    const { tenantId, ctx } = await setup();
    const existing = await mkEmployee(t, tenantId, { employeeNo: "BOSS-1" });
    const ok = csv(
      p(1, { employee_no: "M1", manager_employee_no: "boss-1" }),
      p(2, { manager_employee_no: "M1" }),
    );
    expect(await commitEmployeeImport(ctx, ok, opts, t.appDb)).toEqual({ created: 2 });
    const rows = await all(tenantId);
    const m1 = rows.find((r) => r.employeeNo === "M1")!;
    expect(m1.managerEmployeeId).toBe(existing);
    expect(rows.find((r) => r.firstName === "First2")!.managerEmployeeId).toBe(m1.id);

    const later = csv(p(3, { manager_employee_no: "LATER" }), p(4, { employee_no: "LATER" }));
    const pre = await previewEmployeeImport(ctx, later, opts, t.appDb);
    expect(pre.errors).toEqual([expect.objectContaining({ row: 2, field: "manager_employee_no" })]);
    const unknown = await previewEmployeeImport(ctx, csv(p(5, { manager_employee_no: "NOPE" })), opts, t.appDb);
    expect(unknown.errors).toHaveLength(1);
  });

  it("rejects a manager who has exited", async () => {
    const { tenantId, ctx } = await setup();
    await mkEmployee(t, tenantId, { employeeNo: "GONE", status: "resigned", leftOn: "2026-02-01" });
    const pre = await previewEmployeeImport(ctx, csv(p(1, { manager_employee_no: "GONE" })), opts, t.appDb);
    expect(pre.errors).toEqual([expect.objectContaining({ field: "manager_employee_no" })]);
  });

  it("plan-limit overflow rejects the whole file (limit counts active|on_notice only)", async () => {
    const { tenantId, ctx } = await setup();
    for (let i = 0; i < 23; i++) await mkEmployee(t, tenantId, { employeeNo: `X${i}` });
    await mkEmployee(t, tenantId, { employeeNo: "GONE", status: "resigned", leftOn: "2026-02-01" });
    const three = csv(p(1), p(2), p(3));
    const pre = await previewEmployeeImport(ctx, three, opts, t.appDb);
    expect(pre.errors[0]).toMatchObject({ row: 0, field: "plan" });
    const err = await rejection(commitEmployeeImport(ctx, three, opts, t.appDb));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe("PLAN_LIMIT");
    expect(await all(tenantId)).toHaveLength(24);
    expect(await commitEmployeeImport(ctx, csv(p(1), p(2)), opts, t.appDb)).toEqual({ created: 2 });
  });

  it("rejects files over 1 MiB, over 1000 rows, with bank or unknown columns, or malformed", async () => {
    const { tenantId, ctx } = await setup();
    const many = csv(...Array.from({ length: 1001 }, (_, i) => p(i)));
    expect(await rejection(commitEmployeeImport(ctx, many, opts, t.appDb))).toBeInstanceOf(ValidationError);
    const big = csv(p(1, { address: "x".repeat(1_100_000) }));
    expect(await rejection(previewEmployeeImport(ctx, big, opts, t.appDb))).toBeInstanceOf(ValidationError);
    const bank = await rejection(commitEmployeeImport(ctx, `first_name,last_name,joined_on,bank_account_no\nA,B,2026-01-01,123`, opts, t.appDb));
    expect(bank).toBeInstanceOf(ValidationError);
    expect(JSON.stringify((bank as ValidationError).fieldErrors)).toContain("bank_account_no");
    expect(await rejection(commitEmployeeImport(ctx, `first_name,last_name\nA,B`, opts, t.appDb))).toBeInstanceOf(ValidationError);
    expect(await all(tenantId)).toHaveLength(0);
  });

  it("preview is read-only (no rows, no audit, no events)", async () => {
    const { tenantId, ctx } = await setup();
    const pre = await previewEmployeeImport(ctx, csv(p(1), p(2)), { createMissing: true }, t.appDb);
    expect(pre).toMatchObject({ rowCount: 2, toCreate: 2, errors: [] });
    expect(await all(tenantId)).toHaveLength(0);
    const aud = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(auditLogs));
    expect(aud.filter((a) => a.action.startsWith("employee.") || a.action.startsWith("department."))).toHaveLength(0);
    const ev = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "EmployeeJoined")));
    expect(ev).toHaveLength(0);
  });

  it("stores formula-looking cells as given", async () => {
    const { tenantId, ctx } = await setup();
    await commitEmployeeImport(ctx, csv(p(1, { first_name: "=SUM(1)", address: "@home" })), opts, t.appDb);
    const [row] = await all(tenantId);
    expect(row).toMatchObject({ firstName: "=SUM(1)", address: "@home" });
  });

  it("validates dates per row: dob in the future, probation before joining", async () => {
    const { tenantId, ctx } = await setup();
    const file = csv(
      p(1, { dob: "2999-01-01" }),
      p(2, { probation_ends_on: "2025-12-31" }),
      p(3, { dob: "1990-01-01", probation_ends_on: "2026-06-01" }),
    );
    const pre = await previewEmployeeImport(ctx, file, opts, t.appDb);
    expect(pre.errors.map((e) => `${e.row}:${e.field}`)).toEqual(["2:dob", "3:probation_ends_on"]);
    expect(await rejection(commitEmployeeImport(ctx, file, opts, t.appDb))).toBeInstanceOf(ValidationError);
    expect(await all(tenantId)).toHaveLength(0);
  });

  it("NIC and DOB need hrm.employee.sensitive.read, with no NIC existence probe", async () => {
    const { tenantId } = await setup();
    await mkEmployee(t, tenantId, { employeeNo: "OLD", nic: "199111111111" });
    const lim = await ctxWithHrm(t, tenantId, [IMPORT, CREATE]);
    const pre = await previewEmployeeImport(lim, csv(p(1, { nic: "199111111111" }), p(2, { nic: "199222222222", dob: "1990-01-01" }), p(3)), opts, t.appDb);
    expect(pre.errors.map((e) => `${e.row}:${e.field}:${e.message}`)).toEqual([
      "2:nic:You are not allowed to set this field",
      "3:dob:You are not allowed to set this field",
      "3:nic:You are not allowed to set this field",
    ]);
    expect(pre.toCreate).toBe(1);
    expect(await commitEmployeeImport(lim, csv(p(3)), opts, t.appDb)).toEqual({ created: 1 });
  });

  it("createMissing needs the department / designation manage permissions", async () => {
    const { tenantId } = await setup();
    const lim = await ctxWithHrm(t, tenantId, [IMPORT, CREATE]);
    const pre = await previewEmployeeImport(lim, csv(p(1, { department: "Sales", designation: "Rep" })), { createMissing: true }, t.appDb);
    expect(pre.errors.map((e) => `${e.field}:${e.message}`)).toEqual([
      "department:You may not create departments",
      "designation:You may not create designations",
    ]);
    const bad = await previewEmployeeImport((await setup()).ctx, csv(p(1, { department: "X" })), { createMissing: true }, t.appDb);
    expect(bad.errors).toEqual([expect.objectContaining({ field: "department" })]);
  });

  it("fails mid-insert and leaves nothing behind", async () => {
    const { tenantId, ctx } = await setup();
    await t.migratorDb.execute(sql`
      create or replace function bizos_test_boom() returns trigger language plpgsql as $$
      begin if new.first_name = 'Boom' then raise exception 'boom'; end if; return new; end $$`);
    await t.migratorDb.execute(sql`drop trigger if exists bizos_test_boom on employees`);
    await t.migratorDb.execute(sql`create trigger bizos_test_boom before insert on employees for each row execute function bizos_test_boom()`);
    try {
      const file = csv(p(1, { department: "D1", designation: "G1" }), p(2), p(3, { first_name: "Boom" }), p(4));
      await expect(commitEmployeeImport(ctx, file, { createMissing: true }, t.appDb)).rejects.toThrow();
    } finally {
      await t.migratorDb.execute(sql`drop trigger if exists bizos_test_boom on employees`);
    }
    expect(await all(tenantId)).toHaveLength(0);
    expect(await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(departments))).toHaveLength(0);
    expect(await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(designations))).toHaveLength(0);
    expect(await audits(tenantId, "employee.created")).toHaveLength(0);
    expect(await audits(tenantId, "department.created")).toHaveLength(0);
    expect(await audits(tenantId, "employee.imported")).toHaveLength(0);
    const ev = await asTenant(t.migratorDb, tenantId, (tx) => tx.select().from(outboxEvents).where(eq(outboxEvents.type, "EmployeeJoined")));
    expect(ev).toHaveLength(0);
  });

  it("caps the manager chain at 20 levels", async () => {
    const { tenantId, ctx } = await setup();
    const chain = (n: number) =>
      csv(...Array.from({ length: n }, (_, i) => p(i, { employee_no: `E${i}`, ...(i > 0 ? { manager_employee_no: `E${i - 1}` } : {}) })));
    const pre = await previewEmployeeImport(ctx, chain(22), opts, t.appDb);
    expect(pre.errors).toEqual([expect.objectContaining({ row: 23, field: "manager_employee_no" })]);
    expect(await commitEmployeeImport(ctx, chain(21), opts, t.appDb)).toEqual({ created: 21 });
    expect(await all(tenantId)).toHaveLength(21);
  });

  it("a manager on an invalid row gets a sensible message; invalid rows still reserve their keys", async () => {
    const { ctx } = await setup();
    const file = csv(
      p(1, { employee_no: "M1", email: "bad-email", nic: "199444444444" }),
      p(2, { manager_employee_no: "M1" }),
      p(3, { nic: "199444444444" }),
      p(4, { employee_no: "m1" }),
    );
    const pre = await previewEmployeeImport(ctx, file, opts, t.appDb);
    const msgs = pre.errors.map((e) => `${e.row}:${e.field}:${e.message}`);
    expect(msgs.some((m) => m.startsWith("3:manager_employee_no:") && m.includes("row 2") && !m.includes("No employee"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("4:nic:"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("5:employee_no:"))).toBe(true);
  });

  it("reports physical line numbers (blank lines and multi-line cells) and rejects non-UTF-8", async () => {
    const { ctx } = await setup();
    const file = `${HEAD}\r\n${line(p(1))}\r\n\r\n${line(p(2, { address: "a\nb" }))}\r\n${line(p(3, { joined_on: "x" }))}\r\n`;
    const pre = await previewEmployeeImport(ctx, file, opts, t.appDb);
    expect(pre.errors).toEqual([expect.objectContaining({ row: 6, field: "joined_on" })]);
    const err = await rejection(previewEmployeeImport(ctx, csv(p(1, { first_name: "Ni\uFFFDal" })), opts, t.appDb));
    expect(err).toBeInstanceOf(ValidationError);
    expect(JSON.stringify((err as ValidationError).fieldErrors)).toContain("UTF-8");
  });

  it("two concurrent commits of the same file: one succeeds, one reports duplicates", async () => {
    const { tenantId, ctx } = await setup();
    const file = csv(p(1, { employee_no: "C1", nic: "199333333333" }), p(2, { email: "c2@x.test" }));
    const res = await Promise.allSettled([
      commitEmployeeImport(ctx, file, opts, t.appDb),
      commitEmployeeImport(ctx, file, opts, t.appDb),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = res.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(ValidationError);
    expect(await all(tenantId)).toHaveLength(2);
    expect(await audits(tenantId, "employee.imported")).toHaveLength(1);
  });

  it("the template parses and imports", async () => {
    const { tenantId, ctx } = await setup();
    const tpl = getEmployeeImportTemplate(ctx);
    expect(await commitEmployeeImport(ctx, tpl, { createMissing: true }, t.appDb)).toEqual({ created: 1 });
    expect(await all(tenantId)).toHaveLength(1);
  });
});
