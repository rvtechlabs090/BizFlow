import { describe, expect, it } from "vitest";
import { newId } from "./ids";

describe("newId", () => {
  it("returns a UUIDv7 that sorts after the previous one", () => {
    const a = newId();
    const b = newId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
    expect(b > a).toBe(true);
  });
});
