/**
 * Pure L0 tabular export engine (CSV and zero-dependency ECMA-376 OOXML `.xlsx`)
 * with formula-injection protection, typed Excel cells (numbers, booleans, dates,
 * currency, percent, inline strings), deterministic file naming, and export ceiling messaging.
 *
 * Zero MemberJunction runtime, zero Node built-ins, zero external dependencies.
 */

import type { DisplayRecord, IDataFieldSchema } from '../types/dataset-schema.js';
import { EscapeCsvCell } from './tabular-export.util.js';

/** Browser export safety ceiling matching Angular QueryViewer / EntityViewer (`EXPORT_MAX_RECORDS`). */
export const EXPORT_MAX_RECORDS = 100_000; // Maximum rows exported in browser CSV/Excel downloads

/** Supported typed column hints for tabular CSV and Excel export. */
export type ExportColumnType = 'string' | 'number' | 'boolean' | 'date' | 'currency' | 'percent';

/** Ordered column specification for user-facing CSV and Excel exports. */
export interface ExportColumnSpec {
  /** Property key read from each row record. */
  readonly Name: string;
  /** Optional display header label (defaults to `Name`). */
  readonly Header?: string;
  /** Optional explicit cell type (inferred from value when omitted). */
  readonly Type?: ExportColumnType;
  /** Optional ISO 4217 currency code (e.g. `'EUR'`, `'GBP'`, `'USD'`) for `currency` columns. */
  readonly CurrencyCode?: string;
  /** Optional scale for `percent` columns (`'fraction'` for `0..1`, `'whole'` for `0..100`). */
  readonly PercentScale?: 'fraction' | 'whole';
}

/** Snapshot of visible columns in display order and active filtered/sorted rows for export. */
export interface TabularExportSnapshot {
  readonly Columns: readonly ExportColumnSpec[];
  readonly Rows: readonly DisplayRecord[];
}

/** Options controlling workbook generation in {@link ExportTabularToXlsx}. */
export interface ExportXlsxOptions {
  /** Worksheet tab name (sanitized and truncated to Excel's 31-character limit). */
  readonly SheetName?: string;
}

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/; // OWASP spreadsheet formula-injection leading characters
const INVALID_XML_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g; // Disallowed XML 1.0 control characters
const MAX_SHEET_NAME_LENGTH = 31; // Excel worksheet tab name length ceiling
const MAX_CELL_TEXT_LENGTH = 32_767; // Excel per-cell character limit
const MIN_COL_WIDTH = 10; // Minimum auto-fitted Excel column width in characters
const MAX_COL_WIDTH = 50; // Maximum auto-fitted Excel column width in characters
const COL_WIDTH_PADDING = 3; // Breathing room added to measured column content width
const MAX_WIDTH_SAMPLE_ROWS = 500; // Cap column width scan to keep 100k-row exports fast
const MS_PER_DAY = 86_400_000; // Milliseconds in one UTC calendar day
const EXCEL_EPOCH_DAY_OFFSET = 25_569; // Days between Excel 1899-12-30 epoch and Unix 1970-01-01 epoch

const STYLE_GENERAL = 0; // Default cell xf index
const STYLE_HEADER = 1; // Bold header cell xf index
const STYLE_DATE = 2; // yyyy-mm-dd date xf index
const STYLE_DATETIME = 3; // yyyy-mm-dd hh:mm:ss datetime xf index
const STYLE_CURRENCY = 4; // Default USD currency number format xf index
const STYLE_PERCENT = 5; // Percentage number format xf index
const BASE_STYLE_COUNT = 6; // Fixed base cellXfs entries before any dynamic currency styles
const BASE_NUMFMT_COUNT = 4; // Fixed custom numFmt entries (164..167) before dynamic currency numFmts
const DYNAMIC_NUMFMT_START_ID = 168; // Starting OOXML numFmtId for non-USD currency codes
const PERCENT_WHOLE_DIVISOR = 100; // Converts 0..100 whole-percent values into Excel 0..1 fraction

const CURRENCY_FORMAT_BY_CODE: Readonly<Record<string, string>> = {
  USD: '$#,##0.00',
  EUR: '€#,##0.00',
  GBP: '£#,##0.00',
  JPY: '¥#,##0',
  CAD: 'CA$#,##0.00',
  AUD: 'A$#,##0.00',
  CHF: '"CHF "#,##0.00',
  CNY: '¥#,##0.00',
  INR: '₹#,##0.00',
};

const CRC32_POLYNOMIAL = 0xedb88320; // Reflected IEEE 802.3 CRC-32 polynomial
const CRC32_TABLE_SIZE = 256; // Single-byte lookup table length for CRC-32
const CRC32_BITS_PER_BYTE = 8; // Bit iterations per byte when populating CRC-32 table
const ZIP_LOCAL_FILE_HEADER_SIG = 0x04034b50; // PK\x03\x04 ZIP local file header signature
const ZIP_CENTRAL_DIR_HEADER_SIG = 0x02014b50; // PK\x01\x02 ZIP central directory entry signature
const ZIP_EOCD_SIG = 0x06054b50; // PK\x05\x06 ZIP end-of-central-directory signature
const ZIP_VERSION_NEEDED = 20; // PKZIP 2.0 compatibility version
const ZIP_UTF8_FLAG = 0x0800; // General purpose bit 11 indicating UTF-8 filenames
const ZIP_LOCAL_HEADER_SIZE = 30; // Fixed byte length of ZIP local file header
const ZIP_CENTRAL_HEADER_SIZE = 46; // Fixed byte length of ZIP central directory entry
const ZIP_EOCD_SIZE = 22; // Fixed byte length of ZIP EOCD record

const CRC32_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(CRC32_TABLE_SIZE);
  for (let i = 0; i < CRC32_TABLE_SIZE; i++) {
    let c = i;
    for (let bit = 0; bit < CRC32_BITS_PER_BYTE; bit++) {
      c = (c & 1) !== 0 ? CRC32_POLYNOMIAL ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** Formats the standard user-facing notice when an export hits {@link EXPORT_MAX_RECORDS}. */
export function FormatExportLimitNotice(
  totalRowCount: number,
  maxRecords: number = EXPORT_MAX_RECORDS,
  source: 'query' | 'view' | 'dataset' = 'query',
): string {
  const cappedText = maxRecords.toLocaleString();
  const totalText = totalRowCount.toLocaleString();
  if (source === 'view') {
    return `This export is limited to the first ${cappedText} of ${totalText} rows. Narrow the view with a filter to include the rest.`;
  }
  if (source === 'query') {
    return `This export is limited to the first ${cappedText} of ${totalText} rows. Refine the query to include the rest.`;
  }
  return `This export is limited to the first ${cappedText} of ${totalText} rows.`;
}

/** Maps a dataset schema `DataType` into an {@link ExportColumnType}. */
export function MapFieldDataTypeToExportType(dataType?: string | null): ExportColumnType {
  if (!dataType) return 'string';
  const normalized = dataType.trim().toLowerCase();
  if (normalized === 'currency' || normalized === 'money' || normalized === 'smallmoney') return 'currency';
  if (normalized === 'percent' || normalized === 'percentage') return 'percent';
  if (
    normalized === 'number' ||
    normalized === 'integer' ||
    normalized === 'int' ||
    normalized === 'bigint' ||
    normalized === 'float' ||
    normalized === 'decimal' ||
    normalized === 'numeric' ||
    normalized === 'double'
  ) {
    return 'number';
  }
  if (normalized === 'boolean' || normalized === 'bool' || normalized === 'bit') return 'boolean';
  if (normalized === 'date' || normalized === 'datetime' || normalized === 'datetime2' || normalized === 'timestamp') {
    return 'date';
  }
  return 'string';
}

/** Converts visible schema fields into ordered {@link ExportColumnSpec} descriptors. */
export function SchemaFieldsToExportColumns(fields: readonly IDataFieldSchema[]): ExportColumnSpec[] {
  return fields.map((field) => {
    const formatKind = field.Format?.Kind;
    let exportType: ExportColumnType;
    if (formatKind === 'currency' || field.SemanticRole === 'currency') {
      exportType = 'currency';
    } else if (formatKind === 'percent') {
      exportType = 'percent';
    } else if (formatKind === 'date' || formatKind === 'datetime') {
      exportType = 'date';
    } else if (formatKind === 'integer' || formatKind === 'decimal') {
      exportType = 'number';
    } else {
      exportType = MapFieldDataTypeToExportType(field.DataType);
    }

    return {
      Name: field.Name,
      Header: field.DisplayName && field.DisplayName.trim().length > 0 ? field.DisplayName : field.Name,
      Type: exportType,
      ...(exportType === 'currency' && field.Format?.CurrencyCode
        ? { CurrencyCode: field.Format.CurrencyCode }
        : {}),
      ...(exportType === 'percent' && field.Format?.Scale
        ? { PercentScale: field.Format.Scale }
        : {}),
    };
  });
}

/** Infers ordered {@link ExportColumnSpec} entries from row keys when explicit columns are omitted. */
export function InferExportColumnsFromRows(rows: readonly DisplayRecord[]): ExportColumnSpec[] {
  const seen = new Map<string, ExportColumnType | undefined>();
  const sampleCount = Math.min(rows.length, MAX_WIDTH_SAMPLE_ROWS);
  for (let i = 0; i < sampleCount; i++) {
    const row = rows[i];
    if (!row) continue;
    for (const [key, value] of Object.entries(row)) {
      if (!seen.has(key)) {
        seen.set(key, inferValueType(value));
      } else if (seen.get(key) === undefined && value !== null && value !== undefined) {
        seen.set(key, inferValueType(value));
      }
    }
  }
  return Array.from(seen.entries()).map(([Name, Type]) => ({
    Name,
    Header: Name,
    ...(Type ? { Type } : {}),
  }));
}

function inferValueType(value: unknown): ExportColumnType | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return 'date';
  return 'string';
}

/** Neutralizes spreadsheet formula-injection triggers on string cells by prefixing a single quote. */
export function NeutralizeSpreadsheetFormula(text: string): string {
  return FORMULA_TRIGGER_RE.test(text) ? `'${text}` : text;
}

/**
 * Formats a clean, filesystem-safe download filename from a widget/viewer title and date:
 * `<Sanitized-Title>-YYYY-MM-DD.<extension>`.
 */
export function BuildExportFileName(
  title: string | null | undefined,
  extension: 'csv' | 'xlsx' | 'png' | 'svg' | 'json' | 'tsv',
  date: Date = new Date(),
): string {
  const raw = (title ?? '').trim();
  const slug = raw
    .replace(/[/\\:*?"<>|]+/g, ' ')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  const safeBase = slug.length > 0 ? slug : 'export';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${safeBase}-${year}-${month}-${day}.${extension}`;
}

/**
 * Exports rows and ordered {@link ExportColumnSpec} headers as RFC-4180 CSV with
 * spreadsheet formula-injection neutralization on string cells.
 */
export function ExportTabularToCsv(
  rows: readonly DisplayRecord[],
  columns: readonly ExportColumnSpec[],
): string {
  const effectiveCols = columns.length > 0 ? columns : InferExportColumnsFromRows(rows);
  const lines: string[] = [
    effectiveCols.map((col) => EscapeCsvCell(col.Header ?? col.Name)).join(','),
  ];
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i]!;
    lines.push(effectiveCols.map((col) => EscapeCsvCell(rec[col.Name])).join(','));
  }
  return lines.join('\n');
}

function escapeXmlForXlsx(text: string): string {
  return text
    .replace(INVALID_XML_CHARS_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function trimOuterApostrophes(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && (text[start] === "'" || text[start] === ' ')) start++;
  while (end > start && (text[end - 1] === "'" || text[end - 1] === ' ')) end--;
  return text.slice(start, end);
}

function sanitizeSheetName(raw: string | undefined): string {
  const collapsed = (raw ?? 'Export')
    .replace(/[\\/*?:[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stripped = trimOuterApostrophes(collapsed);
  if (stripped.length === 0) return 'Export';
  const truncated =
    stripped.length > MAX_SHEET_NAME_LENGTH
      ? trimOuterApostrophes(stripped.slice(0, MAX_SHEET_NAME_LENGTH)) || 'Export'
      : stripped;
  // Excel reserves the sheet name "History" (case-insensitive) for internal tracking.
  if (truncated.toLowerCase() === 'history') {
    return 'History Data';
  }
  return truncated;
}

/** Converts a 0-based column index into an Excel A1 column reference (`0 -> A`, `25 -> Z`, `26 -> AA`). */
function columnIndexToRef(index: number): string {
  let n = index + 1;
  let ref = '';
  const alphabetLen = 26; // English letters A-Z
  const charCodeA = 65; // ASCII code point for 'A'
  while (n > 0) {
    const rem = (n - 1) % alphabetLen;
    ref = String.fromCharCode(charCodeA + rem) + ref;
    n = Math.floor((n - 1) / alphabetLen);
  }
  return ref;
}

function parseDateValue(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const ms = Date.parse(trimmed);
    if (!Number.isNaN(ms)) {
      return new Date(ms);
    }
  }
  return null;
}

function toExcelSerialDate(date: Date): { Serial: number; HasTime: boolean } {
  const ms = date.getTime();
  const serial = ms / MS_PER_DAY + EXCEL_EPOCH_DAY_OFFSET;
  const hasTime =
    date.getUTCHours() !== 0 ||
    date.getUTCMinutes() !== 0 ||
    date.getUTCSeconds() !== 0 ||
    date.getUTCMilliseconds() !== 0;
  return { Serial: serial, HasTime: hasTime };
}

function parseNumericValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseBooleanValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return null;
}

function truncateXlsxText(text: string): string {
  return text.length > MAX_CELL_TEXT_LENGTH ? text.slice(0, MAX_CELL_TEXT_LENGTH) : text;
}

function formatTextForXlsxCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'object') {
    try {
      return truncateXlsxText(NeutralizeSpreadsheetFormula(JSON.stringify(value)));
    } catch {
      return '[Object]';
    }
  }
  return truncateXlsxText(NeutralizeSpreadsheetFormula(String(value)));
}

interface DynamicCurrencyStyle {
  readonly Code: string;
  readonly NumFmtId: number;
  readonly StyleIdx: number;
  readonly FormatCode: string;
}

function resolveCurrencyFormatCode(code: string): string {
  const upper = code.trim().toUpperCase();
  if (CURRENCY_FORMAT_BY_CODE[upper]) {
    return CURRENCY_FORMAT_BY_CODE[upper]!;
  }
  const safeIso = upper.replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return safeIso.length > 0 ? `"${safeIso} "#,##0.00` : CURRENCY_FORMAT_BY_CODE.USD!;
}

function buildCurrencyStyles(columns: readonly ExportColumnSpec[]): {
  readonly StyleIdxByCode: ReadonlyMap<string, number>;
  readonly CustomStyles: readonly DynamicCurrencyStyle[];
} {
  const styleIdxByCode = new Map<string, number>();
  const customStyles: DynamicCurrencyStyle[] = [];
  for (const col of columns) {
    if (col.Type !== 'currency' || !col.CurrencyCode) continue;
    const upper = col.CurrencyCode.trim().toUpperCase();
    if (!upper || upper === 'USD' || styleIdxByCode.has(upper)) continue;
    const idx = customStyles.length;
    const styleIdx = BASE_STYLE_COUNT + idx;
    const numFmtId = DYNAMIC_NUMFMT_START_ID + idx;
    styleIdxByCode.set(upper, styleIdx);
    customStyles.push({
      Code: upper,
      NumFmtId: numFmtId,
      StyleIdx: styleIdx,
      FormatCode: resolveCurrencyFormatCode(upper),
    });
  }
  return { StyleIdxByCode: styleIdxByCode, CustomStyles: customStyles };
}

function serializeXlsxCellXml(
  colRef: string,
  rowNum: number,
  value: unknown,
  col: ExportColumnSpec,
  currencyStyleByCode: ReadonlyMap<string, number>,
): string {
  if (value === null || value === undefined) return '';
  const cellRef = `${colRef}${rowNum}`;
  const colType = col.Type;

  if (colType === 'boolean' || (colType === undefined && typeof value === 'boolean')) {
    const boolVal = parseBooleanValue(value);
    if (boolVal !== null) {
      return `<c r="${cellRef}" t="b"><v>${boolVal ? 1 : 0}</v></c>`;
    }
  }

  if (colType === 'date' || (colType === undefined && value instanceof Date)) {
    const dateVal = parseDateValue(value);
    if (dateVal !== null) {
      const { Serial, HasTime } = toExcelSerialDate(dateVal);
      const styleIdx = HasTime ? STYLE_DATETIME : STYLE_DATE;
      return `<c r="${cellRef}" s="${styleIdx}"><v>${Serial}</v></c>`;
    }
  }

  if (
    colType === 'number' ||
    colType === 'currency' ||
    colType === 'percent' ||
    (colType === undefined && typeof value === 'number')
  ) {
    const numVal = parseNumericValue(value);
    if (numVal !== null) {
      if (colType === 'currency') {
        const upperCode = col.CurrencyCode?.trim().toUpperCase();
        const styleIdx = (upperCode ? currencyStyleByCode.get(upperCode) : undefined) ?? STYLE_CURRENCY;
        return `<c r="${cellRef}" t="n" s="${styleIdx}"><v>${numVal}</v></c>`;
      }
      if (colType === 'percent') {
        const scaled = col.PercentScale === 'whole' ? numVal / PERCENT_WHOLE_DIVISOR : numVal;
        return `<c r="${cellRef}" t="n" s="${STYLE_PERCENT}"><v>${scaled}</v></c>`;
      }
      return `<c r="${cellRef}" t="n"><v>${numVal}</v></c>`;
    }
  }

  const safeText = escapeXmlForXlsx(formatTextForXlsxCell(value));
  return `<c r="${cellRef}" t="inlineStr"><is><t xml:space="preserve">${safeText}</t></is></c>`;
}

function computeColumnWidths(rows: readonly DisplayRecord[], columns: readonly ExportColumnSpec[]): number[] {
  const widths = columns.map((c) => Math.max(MIN_COL_WIDTH, (c.Header ?? c.Name).length + COL_WIDTH_PADDING));
  const sampleCount = Math.min(rows.length, MAX_WIDTH_SAMPLE_ROWS);
  for (let r = 0; r < sampleCount; r++) {
    const rec = rows[r]!;
    for (let c = 0; c < columns.length; c++) {
      const val = rec[columns[c]!.Name];
      if (val === null || val === undefined) continue;
      const len = val instanceof Date ? 20 : String(val).length;
      if (len + COL_WIDTH_PADDING > widths[c]!) {
        widths[c] = Math.min(MAX_COL_WIDTH, len + COL_WIDTH_PADDING);
      }
    }
  }
  return widths;
}

function buildWorksheetXml(
  rows: readonly DisplayRecord[],
  columns: readonly ExportColumnSpec[],
  currencyStyleByCode: ReadonlyMap<string, number>,
): string {
  const colRefs = columns.map((_, idx) => columnIndexToRef(idx));
  const widths = computeColumnWidths(rows, columns);

  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<sheetViews><sheetView tabSelected="1" workbookViewId="0">',
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    '</sheetView></sheetViews>',
  ];

  if (columns.length > 0) {
    parts.push('<cols>');
    for (let i = 0; i < columns.length; i++) {
      parts.push(`<col min="${i + 1}" max="${i + 1}" width="${widths[i]}" customWidth="1"/>`);
    }
    parts.push('</cols>');
  }

  parts.push('<sheetData>');

  // Header row (Row 1)
  parts.push('<row r="1">');
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c]!;
    const safeHeader = escapeXmlForXlsx(truncateXlsxText(NeutralizeSpreadsheetFormula(col.Header ?? col.Name)));
    parts.push(
      `<c r="${colRefs[c]}1" s="${STYLE_HEADER}" t="inlineStr"><is><t xml:space="preserve">${safeHeader}</t></is></c>`,
    );
  }
  parts.push('</row>');

  // Data rows (Rows 2..N+1)
  for (let r = 0; r < rows.length; r++) {
    const rec = rows[r]!;
    const rowNum = r + 2;
    parts.push(`<row r="${rowNum}">`);
    for (let c = 0; c < columns.length; c++) {
      const col = columns[c]!;
      const cellXml = serializeXlsxCellXml(colRefs[c]!, rowNum, rec[col.Name], col, currencyStyleByCode);
      if (cellXml.length > 0) {
        parts.push(cellXml);
      }
    }
    parts.push('</row>');
  }

  parts.push('</sheetData></worksheet>');
  return parts.join('');
}

function buildStylesXml(customCurrencyStyles: readonly DynamicCurrencyStyle[]): string {
  const numFmtCount = BASE_NUMFMT_COUNT + customCurrencyStyles.length;
  const cellXfCount = BASE_STYLE_COUNT + customCurrencyStyles.length;
  const extraNumFmts = customCurrencyStyles.map(
    (s) => `<numFmt numFmtId="${s.NumFmtId}" formatCode="${escapeXmlForXlsx(s.FormatCode)}"/>`,
  );
  const extraXfs = customCurrencyStyles.map(
    (s) => `<xf numFmtId="${s.NumFmtId}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<numFmts count="${numFmtCount}">`,
    '<numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>',
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/>',
    '<numFmt numFmtId="166" formatCode="$#,##0.00"/>',
    '<numFmt numFmtId="167" formatCode="0.0%"/>',
    ...extraNumFmts,
    '</numFmts>',
    '<fonts count="2">',
    '<font><sz val="11"/><name val="Calibri"/></font>',
    '<font><b/><sz val="11"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="2">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '</fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    `<cellXfs count="${cellXfCount}">`,
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`, // 0: STYLE_GENERAL
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>`, // 1: STYLE_HEADER
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`, // 2: STYLE_DATE
    `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`, // 3: STYLE_DATETIME
    `<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`, // 4: STYLE_CURRENCY
    `<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`, // 5: STYLE_PERCENT
    ...extraXfs,
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('');
}

function buildContentTypesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '</Types>',
  ].join('');
}

function buildRootRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');
}

function buildWorkbookXml(sheetName: string): string {
  const safeName = escapeXmlForXlsx(sanitizeSheetName(sheetName));
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets><sheet name="${safeName}" sheetId="1" r:id="rId1"/></sheets>`,
    '</workbook>',
  ].join('');
}

function buildWorkbookRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '</Relationships>',
  ].join('');
}

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Packs UTF-8 file entries into an uncompressed (STORE) PKZIP archive readable as `.xlsx`. */
function buildZipArchive(entries: ReadonlyArray<{ readonly Path: string; readonly Data: Uint8Array }>): Uint8Array {
  const encoder = new TextEncoder();
  const encodedNames = entries.map((e) => encoder.encode(e.Path));
  const crcs = entries.map((e) => computeCrc32(e.Data));

  let localTotalBytes = 0;
  let centralTotalBytes = 0;
  const localOffsets: number[] = [];

  for (let i = 0; i < entries.length; i++) {
    localOffsets.push(localTotalBytes);
    localTotalBytes += ZIP_LOCAL_HEADER_SIZE + encodedNames[i]!.length + entries[i]!.Data.length;
    centralTotalBytes += ZIP_CENTRAL_HEADER_SIZE + encodedNames[i]!.length;
  }

  const out = new Uint8Array(localTotalBytes + centralTotalBytes + ZIP_EOCD_SIZE);
  const view = new DataView(out.buffer);
  let cursor = 0;

  // Local file headers + payloads
  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encodedNames[i]!;
    const dataBytes = entries[i]!.Data;
    const crc = crcs[i]!;

    view.setUint32(cursor, ZIP_LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(cursor + 4, ZIP_VERSION_NEEDED, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true); // Compression method 0 = STORE
    view.setUint16(cursor + 10, 0, true); // Mod time
    view.setUint16(cursor + 12, 0, true); // Mod date
    view.setUint32(cursor + 14, crc, true);
    view.setUint32(cursor + 18, dataBytes.length, true);
    view.setUint32(cursor + 22, dataBytes.length, true);
    view.setUint16(cursor + 26, nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true); // Extra field length
    cursor += ZIP_LOCAL_HEADER_SIZE;

    out.set(nameBytes, cursor);
    cursor += nameBytes.length;
    out.set(dataBytes, cursor);
    cursor += dataBytes.length;
  }

  // Central directory entries
  const centralDirStart = cursor;
  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encodedNames[i]!;
    const dataBytes = entries[i]!.Data;
    const crc = crcs[i]!;

    view.setUint32(cursor, ZIP_CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(cursor + 4, ZIP_VERSION_NEEDED, true);
    view.setUint16(cursor + 6, ZIP_VERSION_NEEDED, true);
    view.setUint16(cursor + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true); // Compression method 0 = STORE
    view.setUint16(cursor + 12, 0, true);
    view.setUint16(cursor + 14, 0, true);
    view.setUint32(cursor + 16, crc, true);
    view.setUint32(cursor + 20, dataBytes.length, true);
    view.setUint32(cursor + 24, dataBytes.length, true);
    view.setUint16(cursor + 28, nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true); // Extra length
    view.setUint16(cursor + 32, 0, true); // Comment length
    view.setUint16(cursor + 34, 0, true); // Disk number start
    view.setUint16(cursor + 36, 0, true); // Internal attrs
    view.setUint32(cursor + 38, 0, true); // External attrs
    view.setUint32(cursor + 42, localOffsets[i]!, true);
    cursor += ZIP_CENTRAL_HEADER_SIZE;

    out.set(nameBytes, cursor);
    cursor += nameBytes.length;
  }

  // End of central directory record
  view.setUint32(cursor, ZIP_EOCD_SIG, true);
  view.setUint16(cursor + 4, 0, true); // Disk number
  view.setUint16(cursor + 6, 0, true); // Start disk
  view.setUint16(cursor + 8, entries.length, true);
  view.setUint16(cursor + 10, entries.length, true);
  view.setUint32(cursor + 12, centralTotalBytes, true);
  view.setUint32(cursor + 16, centralDirStart, true);
  view.setUint16(cursor + 20, 0, true); // Comment length

  return out;
}

/**
 * Exports rows and ordered {@link ExportColumnSpec} headers as a standards-compliant
 * ECMA-376 `.xlsx` workbook with typed numeric, boolean, date, currency, percent, and
 * formula-injection-guarded string cells.
 */
export function ExportTabularToXlsx(
  rows: readonly DisplayRecord[],
  columns: readonly ExportColumnSpec[],
  options: ExportXlsxOptions = {},
): Uint8Array {
  const effectiveCols = columns.length > 0 ? columns : InferExportColumnsFromRows(rows);
  const { StyleIdxByCode, CustomStyles } = buildCurrencyStyles(effectiveCols);
  const encoder = new TextEncoder();
  return buildZipArchive([
    { Path: '[Content_Types].xml', Data: encoder.encode(buildContentTypesXml()) },
    { Path: '_rels/.rels', Data: encoder.encode(buildRootRelsXml()) },
    { Path: 'xl/workbook.xml', Data: encoder.encode(buildWorkbookXml(options.SheetName ?? 'Export')) },
    { Path: 'xl/_rels/workbook.xml.rels', Data: encoder.encode(buildWorkbookRelsXml()) },
    { Path: 'xl/styles.xml', Data: encoder.encode(buildStylesXml(CustomStyles)) },
    { Path: 'xl/worksheets/sheet1.xml', Data: encoder.encode(buildWorksheetXml(rows, effectiveCols, StyleIdxByCode)) },
  ]);
}
