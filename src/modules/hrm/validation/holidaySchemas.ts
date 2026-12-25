import { z } from "zod";
import { parseIsoDate } from "../service/workingDays";

/** Mirrors the `holidays.type` CHECK (schema/holidays.ts). */
const holidayTypes = ["public", "mercantile", "poya", "company"] as const;

const isoDate = z
  .string()
  .trim()
  .refine((v) => {
    try {
      parseIsoDate(v);
      return true;
    } catch {
      return false;
    }
  }, "Enter a valid date");

const fields = {
  date: isoDate,
  name: z.string().trim().min(1, "Name must be 1-100 characters").max(100, "Name must be 1-100 characters"),
  type: z.enum(holidayTypes, "Choose a holiday type"),
};

export const holidayCreateSchema = z.strictObject(fields);
export const holidayPatchSchema = z
  .strictObject(fields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const holidayYearSchema = z.number().int("Enter a valid year").min(2000, "Enter a valid year").max(2100, "Enter a valid year");

/** Fixed-date public holidays only. Poya, Vesak, Eid, Deepavali etc. move every year and are entered by hand. */
export const FIXED_HOLIDAY_TEMPLATE = [
  { month: 2, day: 4, name: "Independence Day" },
  { month: 5, day: 1, name: "May Day" },
  { month: 12, day: 25, name: "Christmas Day" },
] as const;
