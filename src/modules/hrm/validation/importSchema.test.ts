import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import { IMPORT_COLUMNS, IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, importTemplateCsv, parseImportCsv, validateImportRow } from "./importSchema";

const HEADER = "first_name,last_name,joined_on";
const messages = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ValidationError) return Object.values(e.fieldErrors).flat();
    throw e;
  }
  return [];
};

describe("parseImportCsv", () => {
  it("parses BOM, CRLF, quotes with commas and case-insensitive headers", () => {
    const csv = `\uFEFFFirst_Name,LAST_NAME,Joined_On,address\r\nAnn,Lee,2026-01-05,"1 Main St, Colombo"\r\n"Bob ""B""",Ray,2026-02-01,\r\n`;
    const { rows } = parseImportCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ row: 2, cells: { first_name: "Ann", address: "1 Main St, Colombo" } });
    expect(rows[1]!.cells.first_name).toBe('Bob "B"');
    expect(rows[1]!.cells.address).toBe("");
  });

  it("rejects unknown and bank columns by name", () => {
    expect(messages(() => parseImportCsv(`${HEADER},bank_name\nA,B,2026-01-01`)).join()).toContain("bank_name");
    expect(messages(() => parseImportCsv(`${HEADER},salary\nA,B,2026-01-01`)).join()).toContain("salary");
  });

  it("requires first_name, last_name, joined_on and no duplicate headers", () => {
    expect(messages(() => parseImportCsv("first_name,last_name\nA,B")).join()).toContain("joined_on");
    expect(messages(() => parseImportCsv(`${HEADER},first_name\nA,B,2026-01-01,C`)).join()).toContain("first_name");
  });

  it("rejects an inconsistent column count, empty file and header-only file", () => {
    expect(messages(() => parseImportCsv(`${HEADER}\nA,B`)).length).toBeGreaterThan(0);
    expect(messages(() => parseImportCsv("")).length).toBeGreaterThan(0);
    expect(messages(() => parseImportCsv(HEADER)).length).toBeGreaterThan(0);
  });

  it("enforces the size and row limits", () => {
    expect(messages(() => parseImportCsv(`${HEADER}\n` + "A,B,2026-01-01\n".repeat(IMPORT_MAX_ROWS + 1)))[0]).toMatch(/1000|1,000/);
    expect(parseImportCsv(`${HEADER}\n` + "A,B,2026-01-01\n".repeat(IMPORT_MAX_ROWS)).rows).toHaveLength(IMPORT_MAX_ROWS);
    expect(messages(() => parseImportCsv(`${HEADER}\nA,B,2026-01-01,${"x".repeat(IMPORT_MAX_BYTES)}`))[0]).toMatch(/1 MiB/);
  });

  it("keeps formula-looking cells as given", () => {
    const { rows } = parseImportCsv(`${HEADER}\n=SUM(A1),+x,2026-01-01`);
    expect(rows[0]!.cells.first_name).toBe("=SUM(A1)");
  });
});

describe("validateImportRow", () => {
  const base = { first_name: "Ann", last_name: "Lee", joined_on: "2026-01-05" };
  const cells = (over: Record<string, string> = {}) => ({
    ...Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, ""])),
    ...base,
    ...over,
  });

  it("normalises values and defaults employment type", () => {
    const r = validateImportRow(cells({ email: " Ann@X.TEST ", nic: "123456789v", gender: "Female", marital_status: "SINGLE" }));
    expect(r.errors).toEqual([]);
    expect(r.value).toMatchObject({
      firstName: "Ann",
      email: "ann@x.test",
      nic: "123456789V",
      gender: "female",
      maritalStatus: "single",
      employmentType: "permanent",
    });
  });

  it("reports field errors under the CSV column name", () => {
    const r = validateImportRow(cells({ joined_on: "05/01/2026", dob: "2026-02-30", nic: "12", employment_type: "boss", first_name: "" }));
    expect(r.errors.map((e) => e.field).sort()).toEqual(["dob", "employment_type", "first_name", "joined_on", "nic"]);
  });
});

describe("importTemplateCsv", () => {
  it("has the header and one example row", () => {
    const lines = importTemplateCsv().trim().split(/\r?\n/);
    expect(lines[0]).toBe(IMPORT_COLUMNS.join(","));
    expect(lines).toHaveLength(2);
    expect(parseImportCsv(importTemplateCsv()).rows).toHaveLength(1);
  });
});
