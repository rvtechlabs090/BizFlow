import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { ValidationError } from "@/lib/errors";
import { validateUpload } from "./validateUpload";

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF");
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([20, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(12)]);
const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(64)]);

describe("validateUpload", () => {
  it.each([
    ["pdf", pdf, "application/pdf"],
    ["png", png, "image/png"],
    ["jpeg", jpeg, "image/jpeg"],
    ["webp", webp, "image/webp"],
  ] as const)("accepts %s and returns sniffed mime, size, sha256", (_n, data, mime) => {
    const r = validateUpload({ data, kind: "document" });
    expect(r).toEqual({
      mime,
      size: data.length,
      sha256: createHash("sha256").update(data).digest("hex"),
    });
  });

  it("rejects an exe, an empty buffer, an oversize buffer", () => {
    expect(() => validateUpload({ data: exe, kind: "document" })).toThrow(ValidationError);
    expect(() => validateUpload({ data: Buffer.alloc(0), kind: "document" })).toThrow(ValidationError);
    expect(() => validateUpload({ data: png, kind: "document", maxBytes: 10 })).toThrow(ValidationError);
  });

  it("photos must be images, not PDFs; photos accept images", () => {
    expect(() => validateUpload({ data: pdf, kind: "photo" })).toThrow(ValidationError);
    expect(validateUpload({ data: jpeg, kind: "photo" }).mime).toBe("image/jpeg");
  });

  it("applies the 2 MiB photo cap by default", () => {
    const big = Buffer.concat([png, Buffer.alloc(2_097_152)]);
    expect(() => validateUpload({ data: big, kind: "photo" })).toThrow(ValidationError);
  });

  it("accepts a PNG header followed by trailing garbage (header-only check)", () => {
    const r = validateUpload({ data: Buffer.concat([png, Buffer.from("garbage")]), kind: "document" });
    expect(r.mime).toBe("image/png");
  });

  it("reports errors under the `file` key", () => {
    expect.assertions(2);
    try {
      validateUpload({ data: exe, kind: "document" });
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).fieldErrors.file?.length).toBeGreaterThan(0);
    }
  });
});
