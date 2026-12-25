import { createHash } from "node:crypto";
import { ValidationError } from "@/lib/errors";

export type UploadKind = "photo" | "document";
export type UploadMime = "application/pdf" | "image/png" | "image/jpeg" | "image/webp";

export const PHOTO_MAX_BYTES = 2_097_152;
const DOCUMENT_DEFAULT_MAX_BYTES = 5_242_880;

function sniff(d: Buffer): UploadMime | null {
  if (d.length >= 5 && d.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (
    d.length >= 8 &&
    d.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return "image/png";
  if (d.length >= 3 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff) return "image/jpeg";
  if (
    d.length >= 12 &&
    d.subarray(0, 4).toString("latin1") === "RIFF" &&
    d.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return null;
}

/**
 * Validates an upload by magic bytes only (declared MIME and extension are ignored).
 * `maxBytes` defaults to 5 MiB for documents and is capped at 2 MiB for photos.
 */
export function validateUpload(input: { data: Buffer; kind: UploadKind; maxBytes?: number }): {
  mime: UploadMime;
  size: number;
  sha256: string;
} {
  const { data, kind } = input;
  const limit =
    kind === "photo"
      ? Math.min(input.maxBytes ?? PHOTO_MAX_BYTES, PHOTO_MAX_BYTES)
      : (input.maxBytes ?? DOCUMENT_DEFAULT_MAX_BYTES);
  const fail = (m: string): never => {
    throw new ValidationError({ file: [m] });
  };
  if (data.length === 0) fail("The file is empty.");
  if (data.length > limit) fail(`The file is too large (maximum ${limit} bytes).`);
  const mime = sniff(data);
  if (!mime) return fail("Only PDF, PNG, JPEG and WebP files are allowed.");
  if (kind === "photo" && mime === "application/pdf") fail("A photo must be a PNG, JPEG or WebP image.");
  return { mime: mime!, size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
}
