import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPendingMail, safeMailError, sendDetached } from "./mailDispatch";

describe("sendDetached failure logging", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs label, code and responseCode only (no recipient, no raw error)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = Object.assign(new Error("Invalid recipient victim@example.com"), {
      code: "EENVELOPE",
      responseCode: 550,
      command: "RCPT TO",
      envelope: { to: ["victim@example.com"] },
    });
    sendDetached(
      { send: () => Promise.reject(err) },
      { to: "victim@example.com", subject: "s", text: "t", html: "h" },
      "invitation",
    );
    await flushPendingMail();
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0]![0]);
    expect(JSON.parse(line)).toMatchObject({ label: "invitation", code: "EENVELOPE", responseCode: 550 });
    expect(line).not.toContain("victim@example.com");
    expect(line).not.toContain("RCPT");
  });

  it("safeMailError tolerates non-object errors", () => {
    expect(safeMailError("boom")).toEqual({ code: undefined, responseCode: undefined });
    expect(safeMailError(null)).toEqual({ code: undefined, responseCode: undefined });
  });
});
