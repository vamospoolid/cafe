export const MAX_CSV_IMPORT_ROWS = 500;

const FORMULA_INJECTION_REGEX = /^[=+\-@\t\r]/;

/**
 * Escapes a single CSV cell per RFC-4180 AND defends against CSV/Excel Formula Injection
 * (DDE attacks where cells starting with =, +, -, @, tab, or CR execute formulas).
 */
export function escapeCsvCell(val: any): string {
  let s = String(val ?? '');
  if (FORMULA_INJECTION_REGEX.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * RFC-4180 compliant CSV parser supporting quoted fields containing commas,
 * escaped double quotes (""), and embedded newlines.
 */
export function parseCsvRfc4180(rawText: string): string[][] {
  // Strip optional UTF-8 BOM
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          currentField += '"';
          i++; // skip escaped quote
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else {
      if (ch === '"' && currentField.length === 0) {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && i + 1 < text.length && text[i + 1] === '\n') {
          i++; // handle CRLF
        }
        currentRow.push(currentField.trim());
        if (currentRow.some(cell => cell.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += ch;
      }
    }
  }

  // Push trailing field/row
  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some(cell => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/**
 * Parses CSV text into an array of keyed row objects (lowercased headers),
 * enforcing a maximum row cap to prevent OOM / DoS during bulk imports.
 */
export function parseCsvToObjects(csvText: string, maxRows: number = MAX_CSV_IMPORT_ROWS): Record<string, string>[] {
  const matrix = parseCsvRfc4180(csvText);
  if (matrix.length < 2) {
    const err: any = new Error('File CSV kosong atau tidak memiliki baris data.');
    err.statusCode = 400;
    err.code = 'EMPTY_CSV';
    throw err;
  }

  const dataRowsCount = matrix.length - 1;
  if (dataRowsCount > maxRows) {
    const err: any = new Error(`Jumlah baris CSV (${dataRowsCount}) melebihi batas maksimal ${maxRows} baris per impor.`);
    err.statusCode = 400;
    err.code = 'CSV_ROW_LIMIT_EXCEEDED';
    throw err;
  }

  const headers = matrix[0].map(h => h.trim().toLowerCase());
  const objects: Record<string, string>[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const cols = matrix[i];
    const rowObj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) rowObj[h] = cols[idx] ?? '';
    });
    objects.push(rowObj);
  }

  return objects;
}
