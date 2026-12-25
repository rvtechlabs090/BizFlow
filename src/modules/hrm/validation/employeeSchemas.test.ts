import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import {
  emergencyContactSchema,
  employeeCreateSchema,
  employeeQuerySchema,
  employeeUpdateSchema,
  parseOrThrow,
} from "./employeeSchemas";

const base = {
  firstName: "Ann",
  lastName: "Lee",
  employmentType: "permanent",
  joinedOn: "2026-01-05",
};

describe("employee schemas", () => {
  it("accepts a minimal create and normalises fields", () => {
    const v = employeeCreateSchema.parse({ ...base, email: "  Ann@Example.COM ", nic: "123456789v" });
    expect(v.email).toBe("ann@example.com");
    expect(v.nic).toBe("123456789V");
  });

  it("NIC: old and new formats only", () => {
    for (const ok of ["123456789V", "123456789x", "200012345678"]) {
      expect(employeeCreateSchema.safeParse({ ...base, nic: ok }).success).toBe(true);
    }
    for (const bad of ["12345678V", "1234567890123", "abcdefghijkl", "123456789Z"]) {
      expect(employeeCreateSchema.safeParse({ ...base, nic: bad }).success).toBe(false);
    }
  });

  it("names are 1-80 chars after trimming", () => {
    expect(employeeCreateSchema.safeParse({ ...base, firstName: "   " }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({ ...base, lastName: "x".repeat(81) }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({ ...base, lastName: "x".repeat(80) }).success).toBe(true);
  });

  it("validates email, phone and employee number", () => {
    expect(employeeCreateSchema.safeParse({ ...base, email: "nope" }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({ ...base, phone: "abc" }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({ ...base, phone: "+94 77 123 4567" }).success).toBe(true);
    expect(employeeCreateSchema.safeParse({ ...base, employeeNo: "A 1" }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({ ...base, employeeNo: "A/1-2.x" }).success).toBe(true);
    expect(employeeCreateSchema.safeParse({ ...base, employeeNo: "x".repeat(31) }).success).toBe(false);
  });

  it("dates must be real YYYY-MM-DD", () => {
    for (const bad of ["2026-13-01", "2026-02-30", "01/02/2026", "2026-1-5", "2026-01-05T00:00:00Z"]) {
      expect(employeeCreateSchema.safeParse({ ...base, joinedOn: bad }).success).toBe(false);
    }
    expect(employeeCreateSchema.safeParse({ ...base, dob: "1990-02-29" }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({ ...base, dob: "1992-02-29" }).success).toBe(true);
  });

  it("rejects unknown keys on create and update (status, leftOn, confirmedOn are not editable)", () => {
    expect(employeeCreateSchema.safeParse({ ...base, status: "active" }).success).toBe(false);
    for (const k of ["status", "leftOn", "confirmedOn", "id", "tenantId"]) {
      expect(employeeUpdateSchema.safeParse({ [k]: "2026-01-01" }).success).toBe(false);
    }
  });

  it("update is partial, allows clearing nullable fields, and must not be empty", () => {
    expect(employeeUpdateSchema.parse({ phone: null, departmentId: null }).phone).toBeNull();
    expect(employeeUpdateSchema.safeParse({}).success).toBe(false);
    expect(employeeUpdateSchema.safeParse({ departmentId: "not-a-uuid" }).success).toBe(false);
  });

  it("blank strings mean null; joinedOn is immutable; page numbers may be text", () => {
    const v = employeeCreateSchema.parse({ ...base, email: "", nic: "", departmentId: "", employeeNo: "" });
    expect(v).toMatchObject({ email: null, nic: null, departmentId: null });
    expect(v.employeeNo).toBeUndefined();
    expect(employeeUpdateSchema.parse({ phone: "" }).phone).toBeNull();
    expect(employeeUpdateSchema.safeParse({ joinedOn: "2026-01-01" }).success).toBe(false);
    expect(employeeQuerySchema.parse({ page: "2", pageSize: "50", search: "", departmentId: "" })).toEqual({ page: 2, pageSize: 50 });
    expect(employeeQuerySchema.safeParse({ page: "0" }).success).toBe(false);
    expect(employeeQuerySchema.safeParse({ pageSize: "abc" }).success).toBe(false);
  });

  it("emergency contact needs name, relationship and phone", () => {
    expect(emergencyContactSchema.safeParse({ name: "B", relationship: "Spouse", phone: "0771234567" }).success).toBe(true);
    expect(emergencyContactSchema.safeParse({ name: "B", relationship: "Spouse" }).success).toBe(false);
  });

  it("parseOrThrow maps issues to field errors", () => {
    try {
      parseOrThrow(employeeCreateSchema, { ...base, firstName: "", extra: 1 });
      throw new Error("should fail");
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      const fe = (e as ValidationError).fieldErrors;
      expect(fe.firstName).toBeDefined();
      expect(fe.extra).toBeDefined();
    }
  });
});
