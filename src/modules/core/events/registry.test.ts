import { afterEach, describe, expect, it } from "vitest";
import { clearEventHandlers, listEventHandlers, registerEventHandler } from "./registry";

afterEach(() => clearEventHandlers());

describe("event handler registry", () => {
  it("registers handlers per type, idempotent by (type, name)", () => {
    const a = async () => {};
    const b = async () => {};
    registerEventHandler("T1", "h", a);
    registerEventHandler("T1", "h", b);
    registerEventHandler("T1", "other", a);
    registerEventHandler("T2", "h", a);
    expect(listEventHandlers("T1").map((e) => e.name)).toEqual(["h", "other"]);
    expect(listEventHandlers("T1")[0]?.handler).toBe(b);
    expect(listEventHandlers("T2")).toHaveLength(1);
    expect(listEventHandlers("none")).toEqual([]);
  });

  it("clearEventHandlers empties the registry", () => {
    registerEventHandler("T1", "h", async () => {});
    clearEventHandlers();
    expect(listEventHandlers("T1")).toEqual([]);
  });
});
