const dateTime = new Intl.DateTimeFormat("en-LK", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Colombo",
});
const dateOnly = new Intl.DateTimeFormat("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" });

/** Display formats in the default business time zone (Asia/Colombo). */
export const formatDateTime = (d: Date): string => dateTime.format(d);
export const formatDate = (d: Date): string => dateOnly.format(d);

const lkr = new Intl.NumberFormat("en-LK", { style: "currency", currency: "LKR" });

/** Formats an amount as LKR; "—" when it is not a finite number. */
export function formatLkr(amount: number | string): string {
  const n = typeof amount === "string" ? (amount.trim() === "" ? NaN : Number(amount)) : amount;
  return Number.isFinite(n) ? lkr.format(n) : "—";
}
