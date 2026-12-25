const dateTime = new Intl.DateTimeFormat("en-LK", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Colombo",
});
const dateOnly = new Intl.DateTimeFormat("en-LK", { dateStyle: "medium", timeZone: "Asia/Colombo" });

/** Display formats in the default business time zone (Asia/Colombo). */
export const formatDateTime = (d: Date): string => dateTime.format(d);
export const formatDate = (d: Date): string => dateOnly.format(d);
