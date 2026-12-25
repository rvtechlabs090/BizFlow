import { describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/errors";
import {
  departmentCreateSchema,
  departmentPatchSchema,
  designationCreateSchema,
  designationPatchSchema,
  parseOrThrow,
} from "./orgSchemas";

describe("department schemas", () => {
  it("trims the name and accepts optional fields", () => {
    expect(parseOrThrow(departmentCreateSchema, { name: "  Finance  ", code: "FIN_1" })).toEqual({
      name: "Finance",
      code: "FIN_1",
    });
  });
  it.each([
    [{ name: "A" }, "name"],
    [{ name: "x".repeat(101) }, "name"],
    [{ name: "Ok name", code: "" }, "code"],
    [{ name: "Ok name", code: "a b" }, "code"],
    [{ name: "Ok name", code: "lower" }, "code"],
    [{ name: "Ok name", code: "X".repeat(21) }, "code"],
    [{ name: "Ok name", parentId: "nope" }, "parentId"],
    [{ name: "Ok name", surprise: 1 }, "surprise"],
  ])("rejects %j on %s", (input, field) => {
    try {
      parseOrThrow(departmentCreateSchema, input);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors).toHaveProperty(field);
    }
  });
  it("patch needs at least one field and allows nulls", () => {
    expect(() => parseOrThrow(departmentPatchSchema, {})).toThrow(ValidationError);
    expect(parseOrThrow(departmentPatchSchema, { parentId: null, code: null })).toEqual({ parentId: null, code: null });
  });
});

describe("designation schemas", () => {
  it("accepts a title with level", () => {
    expect(parseOrThrow(designationCreateSchema, { title: " Manager ", level: 3 })).toEqual({ title: "Manager", level: 3 });
  });
  it("rejects short titles, fractional levels and unknown keys", () => {
    expect(() => parseOrThrow(designationCreateSchema, { title: "M" })).toThrow(ValidationError);
    expect(() => parseOrThrow(designationCreateSchema, { title: "Manager", level: 1.5 })).toThrow(ValidationError);
    expect(() => parseOrThrow(designationCreateSchema, { title: "Manager", x: 1 })).toThrow(ValidationError);
    expect(() => parseOrThrow(designationPatchSchema, {})).toThrow(ValidationError);
  });
});
