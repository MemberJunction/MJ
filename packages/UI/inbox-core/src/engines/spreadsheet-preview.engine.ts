/**
 * Pure L0 Inline Spreadsheet Preview Engine (zero DOM, zero framework deps).
 * Parses `.csv`, `.tsv`, `.xlsx`, and `.xls` attachments safely into bounded multi-sheet
 * tabular preview models with formatted display cell values and column alignment hints.
 */

import { ExtractFileExtension, NormalizeAttachmentContentType } from './attachment-preview.engine.js';

/** Maximum data rows rendered per worksheet in inline preview (Download always provides the full file). */
export const MAX_SPREADSHEET_PREVIEW_ROWS = 500; // bounds DOM table row count for huge workbooks while keeping full Download 1-click away

/** Maximum columns rendered per worksheet in inline preview. */
export const MAX_SPREADSHEET_PREVIEW_COLS = 50; // prevents 16,384-column Excel sheets from freezing browser layout

/** Maximum worksheet tabs parsed from a single workbook. */
export const MAX_SPREADSHEET_PREVIEW_SHEETS = 20; // caps sheet tab bar density for massive workbooks

/** Maximum CSV/TSV bytes decoded for inline tabular parsing (10 MiB). */
const MAX_DELIMITED_BYTES = 10 * 1024 * 1024; // protects main thread against multi-hundred-MB CSV attachments

/** Single parsed worksheet ready for grid rendering. */
export interface InboxSpreadsheetSheetModel {
  Name: string;
  Headers: string[];
  Rows: string[][];
  ColumnAlignments: ReadonlyArray<'left' | 'right'>;
  TotalRows: number;
  TotalCols: number;
  TruncatedRows: boolean;
  TruncatedCols: boolean;
}

/** Complete parsed workbook preview model. */
export interface InboxSpreadsheetPreviewModel {
  Sheets: InboxSpreadsheetSheetModel[];
  TotalSheets: number;
  TruncatedSheets: boolean;
}

interface SheetJsWorkbookShim {
  SheetNames: string[];
  Sheets: Record<string, object | undefined>;
}

interface SheetJsModuleShim {
  read(
    data: Uint8Array,
    opts: { type: 'array'; dense?: boolean; cellDates?: boolean },
  ): SheetJsWorkbookShim;
  utils: {
    sheet_to_json<T>(
      sheet: object,
      opts: { header: 1; raw: false; defval: string; blankrows: boolean },
    ): T[];
  };
}

let xlsxModulePromise: Promise<SheetJsModuleShim> | null = null;

function loadXlsxModule(): Promise<SheetJsModuleShim> {
  if (!xlsxModulePromise) {
    // Genuine bundle-size deferral (AGENTS.md §8 #3): xlsx is heavy and only needed when
    // a user actually opens an `.xlsx` or `.xls` attachment in the inline preview pane.
    xlsxModulePromise = import('xlsx').then((mod) => {
      const candidate = (mod as unknown as { default?: SheetJsModuleShim }).default ?? (mod as unknown as SheetJsModuleShim);
      return candidate;
    });
  }
  return xlsxModulePromise;
}

/** Convert a 0-based column index into Excel column letters (`0 -> A`, `25 -> Z`, `26 -> AA`). */
export function SpreadsheetColumnIndexToLabel(index: number): string {
  let n = Math.max(0, Math.floor(index)) + 1;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

const NUMERIC_CELL_RE = /^[+-]?(?:\$|€|£|¥)?\s*\d{1,3}(?:,\d{3})*(?:\.\d+)?%?$|^[-+]?\d+(?:\.\d+)?%?$/;

function inferColumnAlignments(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  colCount: number,
): ReadonlyArray<'left' | 'right'> {
  const sampleLimit = Math.min(rows.length, 40);
  const out: Array<'left' | 'right'> = [];
  for (let c = 0; c < colCount; c++) {
    let nonEmpty = 0;
    let numeric = 0;
    for (let r = 0; r < sampleLimit; r++) {
      const val = (rows[r]?.[c] ?? '').trim();
      if (!val) continue;
      nonEmpty++;
      if (NUMERIC_CELL_RE.test(val)) numeric++;
    }
    out.push(nonEmpty > 0 && numeric / nonEmpty >= 0.7 ? 'right' : 'left');
  }
  return out;
}

function buildSheetModelFromMatrix(
  sheetName: string,
  rawMatrix: ReadonlyArray<ReadonlyArray<unknown>>,
  maxRows: number,
  maxCols: number,
): InboxSpreadsheetSheetModel {
  // Trim trailing completely empty rows so blank formatted Excel tails don't bloat row counts.
  let effectiveRowCount = rawMatrix.length;
  while (effectiveRowCount > 0) {
    const row = rawMatrix[effectiveRowCount - 1];
    const hasContent =
      Array.isArray(row) && row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== '');
    if (hasContent) break;
    effectiveRowCount--;
  }

  let totalCols = 0;
  for (let r = 0; r < effectiveRowCount; r++) {
    const row = rawMatrix[r];
    if (!Array.isArray(row)) continue;
    for (let c = row.length - 1; c >= 0; c--) {
      const cell = row[c];
      if (cell !== null && cell !== undefined && String(cell).trim() !== '') {
        if (c + 1 > totalCols) totalCols = c + 1;
        break;
      }
    }
  }

  if (effectiveRowCount === 0 || totalCols === 0) {
    return {
      Name: sheetName,
      Headers: [],
      Rows: [],
      ColumnAlignments: [],
      TotalRows: 0,
      TotalCols: 0,
      TruncatedRows: false,
      TruncatedCols: false,
    };
  }

  const cappedCols = Math.min(totalCols, maxCols);
  const truncatedCols = totalCols > maxCols;
  const firstRow = rawMatrix[0] ?? [];
  const headers: string[] = [];
  for (let c = 0; c < cappedCols; c++) {
    const rawHeader = firstRow[c];
    const cleaned = rawHeader === null || rawHeader === undefined ? '' : String(rawHeader).trim();
    headers.push(cleaned || SpreadsheetColumnIndexToLabel(c));
  }

  const dataRowCount = Math.max(0, effectiveRowCount - 1);
  const cappedDataRows = Math.min(dataRowCount, maxRows);
  const truncatedRows = dataRowCount > maxRows;
  const rows: string[][] = [];

  for (let r = 1; r <= cappedDataRows; r++) {
    const srcRow = rawMatrix[r] ?? [];
    const normalizedRow: string[] = [];
    for (let c = 0; c < cappedCols; c++) {
      const rawCell = srcRow[c];
      normalizedRow.push(rawCell === null || rawCell === undefined ? '' : String(rawCell));
    }
    rows.push(normalizedRow);
  }

  return {
    Name: sheetName,
    Headers: headers,
    Rows: rows,
    ColumnAlignments: inferColumnAlignments(rows, cappedCols),
    TotalRows: dataRowCount,
    TotalCols: totalCols,
    TruncatedRows: truncatedRows,
    TruncatedCols: truncatedCols,
  };
}

/**
 * Pure RFC 4180 delimiter-separated text parser supporting quoted fields, embedded newlines,
 * and escaped double-quotes (`""`). Stops parsing once `maxRows + 2` rows are read while
 * still counting remaining lines for accurate truncation badges.
 */
export function ParseDelimitedTextMatrix(
  text: string,
  delimiter: ',' | '\t',
  maxRowsToCapture: number = MAX_SPREADSHEET_PREVIEW_ROWS + 2,
): { Matrix: string[][]; TotalLines: number } {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let totalRows = 0;

  const commitRow = (): void => {
    row.push(field);
    field = '';
    totalRows++;
    if (matrix.length < maxRowsToCapture) {
      matrix.push(row);
    }
    row = [];
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      commitRow();
    } else if (ch === '\n') {
      commitRow();
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    commitRow();
  }

  return { Matrix: matrix, TotalLines: totalRows };
}

/**
 * Parse a spreadsheet attachment (`.xlsx`, `.xls`, `.csv`, `.tsv`) into a safe, bounded
 * {@link InboxSpreadsheetPreviewModel}. Uses native zero-dep parsing for CSV/TSV and
 * lazy-loaded SheetJS (`xlsx` 0.20.3) with `header: 1` (array-of-arrays, prototype-safe)
 * and `raw: false` (formatted cell display values) for Excel workbooks.
 */
export async function ParseSpreadsheetAttachment(
  bytes: Uint8Array,
  fileName: string,
  contentType?: string | null,
  options?: { MaxRows?: number; MaxCols?: number; MaxSheets?: number },
): Promise<InboxSpreadsheetPreviewModel | null> {
  if (!bytes || bytes.byteLength === 0) {
    return null;
  }
  const maxRows = options?.MaxRows ?? MAX_SPREADSHEET_PREVIEW_ROWS;
  const maxCols = options?.MaxCols ?? MAX_SPREADSHEET_PREVIEW_COLS;
  const maxSheets = options?.MaxSheets ?? MAX_SPREADSHEET_PREVIEW_SHEETS;

  const ext = ExtractFileExtension(fileName);
  const mime = NormalizeAttachmentContentType(contentType);

  if (ext === 'csv' || ext === 'tsv' || mime === 'text/csv' || mime === 'text/tab-separated-values') {
    const slice = bytes.byteLength > MAX_DELIMITED_BYTES ? bytes.subarray(0, MAX_DELIMITED_BYTES) : bytes;
    const text = new TextDecoder('utf-8', { fatal: false }).decode(slice);
    const delimiter: ',' | '\t' =
      ext === 'tsv' || mime === 'text/tab-separated-values' ? '\t' : ',';
    const { Matrix, TotalLines } = ParseDelimitedTextMatrix(text, delimiter, maxRows + 1);
    const baseName = fileName.trim().replace(/\.[^.]+$/, '') || (delimiter === '\t' ? 'TSV' : 'CSV');
    const sheet = buildSheetModelFromMatrix(baseName, Matrix, maxRows, maxCols);
    const effectiveTotalRows = Math.max(sheet.TotalRows, Math.max(0, TotalLines - 1));
    return {
      Sheets: [
        {
          ...sheet,
          TotalRows: effectiveTotalRows,
          TruncatedRows: sheet.TruncatedRows || effectiveTotalRows > maxRows || bytes.byteLength > MAX_DELIMITED_BYTES,
        },
      ],
      TotalSheets: 1,
      TruncatedSheets: false,
    };
  }

  try {
    const xlsx = await loadXlsxModule();
    const workbook = xlsx.read(bytes, { type: 'array', cellDates: true });
    const sheetNames = Array.isArray(workbook.SheetNames) ? workbook.SheetNames : [];
    if (sheetNames.length === 0) {
      return null;
    }
    const cappedNames = sheetNames.slice(0, maxSheets);
    const sheets: InboxSpreadsheetSheetModel[] = [];
    for (const name of cappedNames) {
      const ws = Object.prototype.hasOwnProperty.call(workbook.Sheets, name)
        ? workbook.Sheets[name]
        : undefined;
      if (!ws) continue;
      const matrix = xlsx.utils.sheet_to_json<string[]>(ws, {
        header: 1,
        raw: false,
        defval: '',
        blankrows: false,
      });
      sheets.push(buildSheetModelFromMatrix(name, matrix, maxRows, maxCols));
    }
    if (sheets.length === 0) {
      return null;
    }
    return {
      Sheets: sheets,
      TotalSheets: sheetNames.length,
      TruncatedSheets: sheetNames.length > maxSheets,
    };
  } catch {
    return null;
  }
}
