import { z } from "zod";
import { parseIsoDate } from "./dates";

/** Mirrors the `holidays.type` CHECK (schema/holidays.ts). */
export const holidayTypes = ["public", "mercantile", "poya", "company"] as const;

const isoDate = z
  .string()
  .trim()
  .refine((v) => {
    try {
      const y = new Date(parseIsoDate(v)).getUTCFullYear();
      return y >= 2000 && y <= 2100;
    } catch {
      return false;
    }
  }, "Enter a valid date between 2000 and 2100");

const fields = {
  date: isoDate,
  name: z.string().trim().min(1, "Name must be 1-100 characters").max(100, "Name must be 1-100 characters"),
  type: z.enum(holidayTypes, "Choose a holiday type"),
};

export const holidayCreateSchema = z.strictObject(fields);
export const holidayPatchSchema = z
  .strictObject(fields)
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update");

export const holidayYearSchema = z.number().int("Enter a valid year").min(2000, "Enter a valid year").max(2100, "Enter a valid year");

/** Fixed-date public holidays only. Poya, Vesak, Eid, Deepavali etc. move every year and are entered by hand. */
export const FIXED_HOLIDAY_TEMPLATE = [
  { month: 2, day: 4, name: "Independence Day" },
  { month: 5, day: 1, name: "May Day" },
  { month: 12, day: 25, name: "Christmas Day" },
] as const;
