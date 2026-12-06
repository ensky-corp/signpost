/**
 * CSV writer for the exports (rules in `src/contract/service.ts`): comma separated, `\r\n` line ends, fields quoted
 * with `"` (quotes doubled) when they contain a comma, quote, CR or LF, and a formula-injection guard.
 * The text is a JavaScript string; the HTTP layer encodes it as UTF-8.
 */

export type CsvCell = string | number | null | undefined;

/** First characters that spreadsheets read as the start of a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** Guards one cell. Numbers are never guarded; text starting with a formula character gets a leading `'`. */
export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "number") {
    text = Number.isFinite(value) ? String(value) : "";
  } else {
    text = FORMULA_START.test(value) ? `'${value}` : value;
  }
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Header row, then one line per row, each ending in `\r\n`. */
export function toCsv(columns: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [columns.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(","))];
  return `${lines.join("\r\n")}\r\n`;
}
