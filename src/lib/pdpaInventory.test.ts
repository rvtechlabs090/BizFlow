// Guard test for docs/compliance/pdpa-data-inventory.md (DRAFT for legal review, risk G3).
// It reads the Drizzle schema objects (no database) and the machine-readable JSON blocks in the doc:
//   ```json inventory          { "table": ["personal_column", ...] }
//   ```json not_personal       { "table": { "column": "reason" } }
//   ```json tables_no_personal_data  { "table": "reason" }
// Every table in the schema must appear in exactly one of: inventory/not_personal (every column
// classified) or tables_no_personal_data. A new column or table without a doc update fails.
import { readFileSync } from "node:fs";
import path from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { is, Table } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as coreSchema from "@/modules/core/db/schema";
import * as hrmSchema from "@/modules/hrm/db/schema";

const DOC = path.resolve(import.meta.dirname, "../../docs/compliance/pdpa-data-inventory.md");

function block<T>(name: string): T {
  const text = readFileSync(DOC, "utf8");
  const m = new RegExp("```json " + name + "\\r?\\n([\\s\\S]*?)```").exec(text);
  if (!m) throw new Error(`block \`json ${name}\` not found in ${DOC}`);
  return JSON.parse(m[1]!) as T;
}

function schemaTables(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const mod of [coreSchema, hrmSchema] as Record<string, unknown>[]) {
    for (const v of Object.values(mod)) {
      if (is(v, Table)) {
        const cfg = getTableConfig(v as PgTable);
        out.set(cfg.name, cfg.columns.map((c) => c.name));
      }
    }
  }
  return out;
}

describe("PDPA data inventory guard", () => {
  const tables = schemaTables();

  it("has a draft-for-legal-review header", () => {
    const text = readFileSync(DOC, "utf8");
    expect(text).toMatch(/DRAFT FOR LEGAL REVIEW/);
    expect(text).toMatch(/not legal advice/i);
  });

  it("lists no table or column that no longer exists (no stale entries)", () => {
    const inventory = block<Record<string, string[]>>("inventory");
    const notPersonal = block<Record<string, Record<string, string>>>("not_personal");
    const noPersonal = block<Record<string, string>>("tables_no_personal_data");
    const stale: string[] = [];
    for (const [t, cols] of Object.entries(inventory)) {
      const real = tables.get(t);
      if (!real) { stale.push(`table ${t}`); continue; }
      for (const c of cols) if (!real.includes(c)) stale.push(`${t}.${c}`);
    }
    for (const [t, cols] of Object.entries(notPersonal)) {
      const real = tables.get(t);
      if (!real) { stale.push(`table ${t} (not_personal)`); continue; }
      for (const c of Object.keys(cols)) if (!real.includes(c)) stale.push(`${t}.${c} (not_personal)`);
    }
    for (const t of Object.keys(noPersonal)) if (!tables.has(t)) stale.push(`table ${t} (tables_no_personal_data)`);
    expect(stale).toEqual([]);
  });

  it("classifies every column of every inventoried table and every schema table", () => {
    const inventory = block<Record<string, string[]>>("inventory");
    const notPersonal = block<Record<string, Record<string, string>>>("not_personal");
    const noPersonal = block<Record<string, string>>("tables_no_personal_data");
    const missing: string[] = [];
    const both: string[] = [];
    for (const [t, cols] of tables) {
      const inInv = t in inventory;
      const inNo = t in noPersonal;
      if (!inInv && !(t in notPersonal) && !inNo) { missing.push(`table ${t} is in no block`); continue; }
      if (inInv && inNo) both.push(`${t} is both inventoried and tables_no_personal_data`);
      if (inNo) continue;
      const listed = new Set(inventory[t] ?? []);
      const np = notPersonal[t] ?? {};
      for (const c of cols) {
        if (!listed.has(c) && !(c in np)) missing.push(`${t}.${c}`);
        if (listed.has(c) && c in np) both.push(`${t}.${c} is both personal and not_personal`);
      }
      for (const [c, reason] of Object.entries(np)) if (!reason.trim()) missing.push(`${t}.${c} has no reason`);
    }
    expect(missing).toEqual([]);
    expect(both).toEqual([]);
  });

  it("keeps the sensitive tables inventoried", () => {
    const inventory = block<Record<string, string[]>>("inventory");
    for (const t of [
      "users", "invitations", "employees", "employee_emergency_contacts", "leave_requests",
      "leave_balances", "approval_steps", "audit_logs", "sessions", "outbox_events", "employee_documents",
    ]) {
      expect(inventory[t]?.length, t).toBeGreaterThan(0);
    }
    expect(inventory.employees).toEqual(expect.arrayContaining(["nic", "dob", "bank_account_no", "address", "phone", "email"]));
    expect(inventory.leave_requests).toEqual(expect.arrayContaining(["reason", "decision_note"]));
  });
});
