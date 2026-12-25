import { ValidationError } from "@/lib/errors";

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses `YYYY-MM-DD` as a UTC day number; rejects malformed and impossible dates. No time-zone involved. */
export function parseIsoDate(iso: string, field = "date"): number {
  const m = ISO.exec(iso);
  if (!m) throw new ValidationError({ [field]: ["Enter a valid date (YYYY-MM-DD)"] });
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new ValidationError({ [field]: ["Enter a valid date (YYYY-MM-DD)"] });
  }
  return ms;
}
