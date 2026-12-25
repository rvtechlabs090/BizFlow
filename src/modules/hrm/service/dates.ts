import { ValidationError } from "@/lib/errors";

/** `YYYY-MM-DD` for "now" in the tenant's timezone. */
export function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** Probation must not precede joining; a date of birth must be in the past (tenant-local today). Throws ValidationError keyed by camelCase field. */
export function validateDates(d: { joinedOn: string; probationEndsOn?: string | null; dob?: string | null }, today: string): void {
  if (d.probationEndsOn && d.probationEndsOn < d.joinedOn) {
    throw new ValidationError({ probationEndsOn: ["Probation cannot end before the joining date"] });
  }
  if (d.dob && d.dob >= today) throw new ValidationError({ dob: ["Date of birth must be in the past"] });
}
