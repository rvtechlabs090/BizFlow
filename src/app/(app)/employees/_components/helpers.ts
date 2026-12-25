/** Pure helpers for the employee pages (client- and server-safe). */
import { formatDate } from "@/lib/format";

export const EMPLOYEE_STATUSES = ["active", "on_notice", "resigned", "terminated", "retired"] as const;
export const EMPLOYMENT_TYPES = ["permanent", "contract", "probation", "intern", "casual"] as const;
export const GENDERS = ["male", "female", "other"] as const;
export const MARITAL_STATUSES = ["single", "married", "divorced", "widowed"] as const;

const MAX_PAGE = 10000;
const PAGE_SIZE = 25;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `****1234`; values of four characters or fewer are fully masked. */
export function maskAccount(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "Not set";
  return v.length <= 4 ? "****" : `****${v.slice(-4)}`;
}

/** `5 Jan 2026` for a `YYYY-MM-DD` string (no timezone shift); "Not set" otherwise. */
export function formatIsoDate(s: string | null | undefined): string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return "Not set";
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "Not set";
  return formatDate(d);
}

export function humanize(s: string): string {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type EmployeeListQuery = {
  page: number;
  pageSize: number;
  search?: string;
  departmentId?: string;
  designationId?: string;
  branchId?: string;
  status?: (typeof EMPLOYEE_STATUSES)[number];
};

/** Parses list-page search params into service filters, with bounds and defaults. */
export function parseEmployeeQuery(sp: Record<string, string | string[] | undefined>): EmployeeListQuery {
  const pageNum = Number.parseInt(first(sp.page) ?? "", 10);
  const page = Number.isFinite(pageNum) ? Math.min(Math.max(pageNum, 1), MAX_PAGE) : 1;
  const out: EmployeeListQuery = { page, pageSize: PAGE_SIZE };
  const search = (first(sp.q) ?? "").trim().slice(0, 100);
  if (search) out.search = search;
  const id = (k: string) => {
    const v = first(sp[k]);
    return v && UUID.test(v) ? v : undefined;
  };
  const d = id("department");
  if (d) out.departmentId = d;
  const g = id("designation");
  if (g) out.designationId = g;
  const b = id("branch");
  if (b) out.branchId = b;
  const s = first(sp.status);
  if (s && (EMPLOYEE_STATUSES as readonly string[]).includes(s)) out.status = s as EmployeeListQuery["status"];
  return out;
}

export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID.test(v);
}

export const SENSITIVE_KEYS = ["nic", "dob", "bankName", "bankBranch", "bankAccountNo"] as const;
export const ORG_KEYS = ["departmentId", "designationId", "branchId", "managerEmployeeId"] as const;
const REQUIRED = new Set(["firstName", "lastName", "employmentType", "joinedOn"]);

/** Builds the service patch from submitted values; org keys are sent only when changed from `original`. */
export function buildUpdateInput(
  values: Record<string, string>,
  original: Record<string, string>,
  canSensitive: boolean,
  keys: readonly string[],
): Record<string, string | null> {
  const input: Record<string, string | null> = {};
  for (const k of keys) {
    if (!canSensitive && (SENSITIVE_KEYS as readonly string[]).includes(k)) continue;
    const v = values[k] ?? "";
    if ((ORG_KEYS as readonly string[]).includes(k) && v === (original[k] ?? "")) continue;
    input[k] = v === "" && !REQUIRED.has(k) ? null : v;
  }
  return input;
}

/** Neutral text for a history from/to value (ids are never shown). */
export function describeHistoryValue(v: unknown): string {
  if (v === null || v === undefined || typeof v !== "object") return "None";
  const o = v as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof o.employmentType === "string") parts.push(humanize(o.employmentType));
  const labels: [string, string][] = [
    ["departmentId", "Department"],
    ["designationId", "Designation"],
    ["branchId", "Branch"],
    ["managerEmployeeId", "Manager"],
  ];
  for (const [k, l] of labels) if (k in o) parts.push(o[k] ? `${l} set` : `${l} none`);
  return parts.join(", ") || "None";
}
