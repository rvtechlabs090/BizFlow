import { parse } from "csv-parse/sync";
import { ValidationError } from "@/lib/errors";
import { employeeCreateSchema } from "./employeeSchemas";

/** The CSV contract (Phase 2A plan, Task 11). Order is the template's column order. */
export const IMPORT_COLUMNS = [
  "employee_no",
  "first_name",
  "last_name",
  "nic",
  "dob",
  "gender",
  "marital_status",
  "email",
  "phone",
  "address",
  "department",
  "designation",
  "branch",
  "manager_employee_no",
  "employment_type",
  "joined_on",
  "probation_ends_on",
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export const IMPORT_REQUIRED: readonly ImportColumn[] = ["first_name", "last_name", "joined_on"];
export const IMPORT_MAX_BYTES = 1_048_576;
export const IMPORT_MAX_ROWS = 1000;

export type ImportRawRow = {
  /** Physical line number in the file (the header is line 1). */
  row: number;
  cells: Record<ImportColumn, string>;
};

const fail = (key: string, message: string): never => {
  throw new ValidationError({ [key]: [message] });
};

/**
 * Parses and structurally validates the file: size, header (case-insensitive, unknown/bank/duplicate/
 * missing columns), row count and column count per row. Cell values are NOT validated here.
 */
export function parseImportCsv(text: string): { rows: ImportRawRow[] } {
  if (Buffer.byteLength(text, "utf8") > IMPORT_MAX_BYTES) fail("file", "The file is larger than 1 MiB");
  if (text.includes("\uFFFD")) fail("file", "File is not valid UTF-8 (save it as CSV UTF-8 and try again)");
  let records: { record: string[]; info: { lines: number } }[];
  try {
    records = parse(text, {
      bom: true,
      relax_column_count: true, // checked per row below, after the header, so header errors win
      skip_empty_lines: true,
      delimiter: ",",
      trim: false,
      info: true,
    }) as unknown as typeof records;
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Invalid CSV";
    return fail("file", `The CSV could not be read: ${msg}`);
  }
  if (records.length === 0) fail("file", "The file is empty");
  const header = records[0]!.record.map((h) => h.trim().toLowerCase());
  const known = new Set<string>(IMPORT_COLUMNS);
  const seen = new Set<string>();
  for (const h of header) {
    if (!known.has(h)) {
      fail("header", /^bank/.test(h) ? `Column "${h}" cannot be imported (bank details are entered on the employee)` : `Unknown column "${h}"`);
    }
    if (seen.has(h)) fail("header", `Column "${h}" appears more than once`);
    seen.add(h);
  }
  for (const c of IMPORT_REQUIRED) if (!seen.has(c)) fail("header", `Missing required column "${c}"`);
  const data = records.slice(1);
  if (data.length === 0) fail("file", "The file has no data rows");
  if (data.length > IMPORT_MAX_ROWS) fail("file", `The file has more than ${IMPORT_MAX_ROWS} rows (1,000 is the limit)`);
  const rows = data.map(({ record: r, info }): ImportRawRow => {
    // Physical line of the record (for a quoted multi-line cell: the line it ends on).
    const line = info.lines;
    if (r.length !== header.length) {
      fail("file", `Line ${line} has ${r.length} columns but the header has ${header.length}`);
    }
    const cells = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, ""])) as Record<ImportColumn, string>;
    header.forEach((h, idx) => {
      cells[h as ImportColumn] = r[idx] ?? "";
    });
    return { row: line, cells };
  });
  return { rows };
}

export type ImportRowError = { row: number; field: string; message: string };
export type ImportRowValue = {
  employeeNo?: string;
  firstName: string;
  lastName: string;
  nic?: string;
  dob?: string;
  gender?: "male" | "female" | "other";
  maritalStatus?: "single" | "married" | "divorced" | "widowed";
  email?: string;
  phone?: string;
  address?: string;
  employmentType: "permanent" | "contract" | "probation" | "intern" | "casual";
  joinedOn: string;
  probationEndsOn?: string;
};

// camelCase key of the employee schema -> CSV column
const FIELD_TO_COLUMN: Record<string, ImportColumn> = {
  employeeNo: "employee_no",
  firstName: "first_name",
  lastName: "last_name",
  nic: "nic",
  dob: "dob",
  gender: "gender",
  maritalStatus: "marital_status",
  email: "email",
  phone: "phone",
  address: "address",
  employmentType: "employment_type",
  joinedOn: "joined_on",
  probationEndsOn: "probation_ends_on",
};

/** Validates the scalar cells of one row with the same rules as `createEmployee` (refs are resolved by the service). */
export function validateImportRow(cells: Record<string, string>): { value?: ImportRowValue; errors: { field: string; message: string }[] } {
  const c = (k: ImportColumn) => (cells[k] ?? "").trim();
  const lower = (k: ImportColumn) => (c(k) === "" ? undefined : c(k).toLowerCase());
  const opt = (k: ImportColumn) => (c(k) === "" ? undefined : c(k));
  const candidate = {
    employeeNo: opt("employee_no"),
    firstName: c("first_name"),
    lastName: c("last_name"),
    nic: opt("nic"),
    dob: opt("dob"),
    gender: lower("gender"),
    maritalStatus: lower("marital_status"),
    email: opt("email"),
    phone: opt("phone"),
    address: opt("address"),
    employmentType: lower("employment_type") ?? "permanent",
    joinedOn: c("joined_on"),
    probationEndsOn: opt("probation_ends_on"),
  };
  const r = employeeCreateSchema.safeParse(candidate);
  if (r.success) {
    const v = r.data;
    const value: ImportRowValue = {
      employeeNo: v.employeeNo,
      firstName: v.firstName,
      lastName: v.lastName,
      nic: v.nic ?? undefined,
      dob: v.dob ?? undefined,
      gender: v.gender ?? undefined,
      maritalStatus: v.maritalStatus ?? undefined,
      email: v.email ?? undefined,
      phone: v.phone ?? undefined,
      address: v.address ?? undefined,
      employmentType: v.employmentType,
      joinedOn: v.joinedOn,
      probationEndsOn: v.probationEndsOn ?? undefined,
    };
    return { value, errors: [] };
  }
  const seen = new Set<string>();
  const errors: { field: string; message: string }[] = [];
  for (const issue of r.error.issues) {
    const key = String(issue.path[0] ?? "");
    const field = FIELD_TO_COLUMN[key] ?? "row";
    if (seen.has(field)) continue;
    seen.add(field);
    errors.push({ field, message: issue.message });
  }
  return { errors };
}

const EXAMPLE: Record<ImportColumn, string> = {
  employee_no: "",
  first_name: "Nimal",
  last_name: "Perera",
  nic: "199012345678",
  dob: "1990-05-17",
  gender: "male",
  marital_status: "single",
  email: "nimal@example.com",
  phone: "+94 77 123 4567",
  address: '"12 Galle Road, Colombo 03"',
  department: "Operations",
  designation: "Executive",
  branch: "",
  manager_employee_no: "",
  employment_type: "permanent",
  joined_on: "2026-01-05",
  probation_ends_on: "2026-07-05",
};

/** Header plus one example row (CRLF line ends, as spreadsheets expect). */
export function importTemplateCsv(): string {
  return `${IMPORT_COLUMNS.join(",")}\r\n${IMPORT_COLUMNS.map((c) => EXAMPLE[c]).join(",")}\r\n`;
}
