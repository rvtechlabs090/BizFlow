/** Safe CSV output for report exports (CSV/formula injection hardening, RFC 4180 quoting). */

export type CsvColumn = { key: string; label: string };
export type CsvCell = string | number | null | undefined;

const BOM = "\uFEFF";

/**
 * Text that a spreadsheet could read as a formula gets a leading `'` so it is shown as text:
 * anything whose first character is `=`, `+`, `-`, `@`, tab, CR or LF, or whose first non-blank
 * character (blank = whitespace or NUL) is one of `=+-@` or the fullwidth forms U+FF1D, U+FF0B, U+FF0D, U+FF20. Apply BEFORE quoting.
 */
export function sanitizeCsvCell(value: string): string {
  return /^[\t\r\n]|^[\s\0]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/.test(value) ? `'${value}` : value;
}

const quote = (s: string): string => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Only real finite numbers skip sanitising (a numeric string such as "-1" is text and is prefixed). */
function cell(v: CsvCell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  return quote(sanitizeCsvCell(v));
}

/** UTF-8 text with a BOM (Excel), CRLF line ends and a trailing CRLF. Header labels are sanitised too. */
export function toCsv(rows: readonly Record<string, CsvCell>[], columns: readonly CsvColumn[]): string {
  const lines = [columns.map((c) => cell(c.label)).join(",")];
  for (const r of rows) lines.push(columns.map((c) => cell(r[c.key])).join(","));
  return `${BOM}${lines.join("\r\n")}\r\n`;
}
