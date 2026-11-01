/**
 * CSV export helpers for table data (Wave-3). Pure string building is kept
 * separate from the DOM/Blob side effect so escaping is unit-testable.
 *
 * Excel / WPS compatibility: files are UTF-8 with a leading BOM and use
 * CRLF record separators (RFC 4180), so CJK content opens correctly.
 */

const CSV_BOM = "\uFEFF";
const CSV_NEEDS_QUOTES = /[",\n\r]/;

/** RFC 4180 field escaping: null/undefined → empty cell, quotes doubled. */
export function csvEscape(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    // Never stringify NaN/Infinity into a data file — leave the cell empty.
    if (!Number.isFinite(value)) return "";
    return String(value);
  }
  return CSV_NEEDS_QUOTES.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Build the full CSV text (BOM + header row + data rows, CRLF-separated). */
export function buildCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [headers, ...rows.map((row) => row.map((cell) => csvEscape(cell)))];
  return CSV_BOM + lines.map((line) => line.join(",")).join("\r\n");
}

/**
 * Trigger a client-side CSV download. Blob/object URLs only exist in the
 * browser; callers in non-DOM test environments must stub URL.createObjectURL.
 */
export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]): void {
  const blob = new Blob([buildCsv(headers, rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
