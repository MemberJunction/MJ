/**
 * @fileoverview Pure L0 parser for MJ Sheets (`WorkbookSpec` JSON), generic workbook/sheet JSON,
 * and RFC-4180 CSV artifacts into a normalized grid model for native mobile rendering.
 *
 * Zero React Native or desktop `@memberjunction/artifacts-core` runtime dependencies so the
 * Hermes bundle stays lean and all parsing rules are directly unit-testable.
 */

import { UUIDsEqual } from '@memberjunction/global';

/** Cell horizontal alignment. */
export type SheetCellAlign = 'left' | 'center' | 'right';

/** One normalized cell ready for native grid display and formula inspection. */
export interface ParsedSheetCell {
    readonly Address: string;
    readonly ColumnIndex: number;
    readonly RowNumber: number;
    readonly DisplayValue: string;
    readonly Formula?: string;
    readonly IsNumeric: boolean;
    readonly IsHeader: boolean;
    readonly Bold: boolean;
    readonly Italic: boolean;
    readonly Align: SheetCellAlign;
    readonly HasError: boolean;
    readonly ErrorMessage?: string;
    readonly AccessDenied?: boolean;
    readonly Note?: string;
}

/** One normalized worksheet column descriptor. */
export interface ParsedSheetColumn {
    readonly Index: number;
    readonly Letter: string;
    readonly Header: string;
}

/** One normalized worksheet row. */
export interface ParsedSheetRow {
    readonly RowNumber: number;
    readonly IsHeaderRow: boolean;
    readonly Cells: readonly ParsedSheetCell[];
    /** Optional sparse column-index lookup populated for large/sparse sheets to avoid dense empty allocations. */
    readonly CellsByColumn?: ReadonlyMap<number, ParsedSheetCell>;
}

/** Summary of a live table bound to a worksheet. */
export interface ParsedSheetLiveTable {
    readonly Title: string;
    readonly SourceType: string;
    readonly TargetName?: string;
}

/** One normalized worksheet tab. */
export interface ParsedWorksheet {
    readonly ID: string;
    readonly Name: string;
    readonly Columns: readonly ParsedSheetColumn[];
    readonly Rows: readonly ParsedSheetRow[];
    readonly FrozenRows: number;
    /** Exact maximum row number present in the worksheet (never truncated by UI page limits). */
    readonly TotalRowCount: number;
    /** Exact maximum column count present in the worksheet (never truncated by UI page limits). */
    readonly TotalColumnCount: number;
    /** True only when an extreme safety ceiling capped materialized rows/columns. */
    readonly IsTruncated?: boolean;
    readonly PopulatedCellCount: number;
    readonly FormulaCount: number;
    readonly LiveTables: readonly ParsedSheetLiveTable[];
}

/** Complete normalized spreadsheet workbook ready for {@link SpreadsheetArtifactView}. */
export interface ParsedWorkbook {
    readonly Title: string;
    readonly ActiveSheetIndex: number;
    readonly Sheets: readonly ParsedWorksheet[];
    readonly IsCsv: boolean;
}

const EXCEL_MAX_COLUMNS = 16_384; // Excel specification ceiling (XFD); preserves wide workbooks like IW1 (col 257)
const SPARSE_COLUMN_THRESHOLD = 512; // Above 512 columns, materialize populated columns sparsely to avoid allocating empty grids
const SPARSE_GRID_CELL_THRESHOLD = 20_000; // Above 20k grid slots, store only populated cells in row maps to avoid multi-megabyte empty allocations
const MAX_SAFE_MATRIX_ROWS = 50_000; // Memory guard for massive CSV/JSON arrays; sets IsTruncated=true when exceeded so UI discloses it

/** Returns the cell at 1-based `colIndex` in `row`, synthesizing a lightweight blank cell on demand for sparse rows. */
export function GetSheetRowCell(row: ParsedSheetRow, colIndex: number, colLetter: string): ParsedSheetCell {
    if (row.CellsByColumn) {
        const hit = row.CellsByColumn.get(colIndex);
        if (hit) return hit;
    } else {
        const direct = row.Cells[colIndex - 1];
        if (direct && direct.ColumnIndex === colIndex) return direct;
        const found = row.Cells.find((c) => c.ColumnIndex === colIndex);
        if (found) return found;
    }
    return {
        Address: `${colLetter}${row.RowNumber}`,
        ColumnIndex: colIndex,
        RowNumber: row.RowNumber,
        DisplayValue: '',
        IsNumeric: false,
        IsHeader: row.IsHeaderRow,
        Bold: false,
        Italic: false,
        Align: 'left',
        HasError: false,
    };
}

function isRecord(val: unknown): val is Record<string, unknown> {
    return typeof val === 'object' && val !== null && !Array.isArray(val);
}

/** Converts a 1-based column index (`1 -> A`, `27 -> AA`) into an Excel column letter. */
export function ColumnIndexToLetter(index: number): string {
    let n = Math.max(1, Math.floor(index));
    let letters = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        letters = String.fromCharCode(65 + rem) + letters;
        n = Math.floor((n - 1) / 26);
    }
    return letters;
}

/** Parses an A1 coordinate (`'B12'`) into 1-based `{ Col, Row }`, or `null` if invalid. */
export function ParseA1Address(address: string): { Col: number; Row: number } | null {
    const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(address.trim());
    if (!m) return null;
    const letters = m[1].toUpperCase();
    let col = 0;
    for (let i = 0; i < letters.length; i++) {
        col = col * 26 + (letters.charCodeAt(i) - 64);
    }
    const row = Number(m[2]);
    if (!Number.isInteger(row) || row < 1 || col < 1) return null;
    return { Col: col, Row: row };
}

function formatScalarCellValue(
    raw: unknown,
    style?: Record<string, unknown>,
): { Text: string; IsNumeric: boolean } {
    if (raw === null || raw === undefined) {
        return { Text: '', IsNumeric: false };
    }
    if (typeof raw === 'boolean') {
        return { Text: raw ? 'TRUE' : 'FALSE', IsNumeric: false };
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        const formatType = typeof style?.FormatType === 'string' ? style.FormatType.toLowerCase() : '';
        if (formatType === 'currency') {
            return {
                Text: raw.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }),
                IsNumeric: true,
            };
        }
        if (formatType === 'percent') {
            return {
                Text: `${(raw * 100).toFixed(1).replace(/\.0$/, '')}%`,
                IsNumeric: true,
            };
        }
        if (formatType === 'integer') {
            return { Text: Math.round(raw).toLocaleString('en-US'), IsNumeric: true };
        }
        return {
            Text: Number.isInteger(raw)
                ? raw.toLocaleString('en-US')
                : raw.toLocaleString('en-US', { maximumFractionDigits: 4 }),
            IsNumeric: true,
        };
    }
    const str = String(raw);
    const trimmed = str.trim();
    const looksNumeric = /^[-+$€£¥(]?[\d,]+(?:\.\d+)?%?\)?$/.test(trimmed) && /\d/.test(trimmed);
    return { Text: str, IsNumeric: looksNumeric };
}

function isErrorText(text: string): boolean {
    const trimmed = text.trim();
    return trimmed.startsWith('#') && (trimmed.endsWith('!') || trimmed.endsWith('?') || trimmed === '#N/A');
}

function parseMjWorksheet(rawSheet: Record<string, unknown>, sheetIdx: number): ParsedWorksheet {
    const sheetId = typeof rawSheet.SheetID === 'string' ? rawSheet.SheetID : `sheet-${sheetIdx + 1}`;
    const name =
        typeof rawSheet.Name === 'string' && rawSheet.Name.trim()
            ? rawSheet.Name.trim()
            : typeof rawSheet.name === 'string' && rawSheet.name.trim()
              ? rawSheet.name.trim()
              : `Sheet ${sheetIdx + 1}`;
    const frozenRows = typeof rawSheet.FrozenRows === 'number' && rawSheet.FrozenRows > 0 ? rawSheet.FrozenRows : 0;

    const rawCells = isRecord(rawSheet.Cells) ? rawSheet.Cells : isRecord(rawSheet.cells) ? rawSheet.cells : {};
    let maxRow = 0;
    let maxCol = 0;
    let populatedCount = 0;
    let formulaCount = 0;

    const cellMap = new Map<string, ParsedSheetCell>();
    const populatedRowNums = new Set<number>();
    const populatedColNums = new Set<number>();
    let isTruncated = false;

    for (const [addrKey, rawCell] of Object.entries(rawCells)) {
        const coords = ParseA1Address(addrKey);
        if (!coords) continue;
        if (coords.Col > EXCEL_MAX_COLUMNS) {
            isTruncated = true;
            continue;
        }

        let displayValue = '';
        let isNumeric = false;
        let formula: string | undefined;
        let bold = false;
        let italic = false;
        let explicitAlign: SheetCellAlign | undefined;
        let accessDenied = false;
        let errorMessage: string | undefined;
        let note: string | undefined;

        if (isRecord(rawCell)) {
            const style = isRecord(rawCell.Style) ? rawCell.Style : isRecord(rawCell.style) ? rawCell.style : undefined;
            if (typeof rawCell.Formula === 'string' && rawCell.Formula.trim()) {
                formula = rawCell.Formula.trim();
                formulaCount += 1;
            } else if (typeof rawCell.formula === 'string' && rawCell.formula.trim()) {
                formula = rawCell.formula.trim();
                formulaCount += 1;
            }
            accessDenied = rawCell.AccessDenied === true;
            if (typeof rawCell.ErrorMessage === 'string' && rawCell.ErrorMessage.trim()) {
                errorMessage = rawCell.ErrorMessage.trim();
            }
            if (typeof rawCell.Note === 'string' && rawCell.Note.trim()) {
                note = rawCell.Note.trim();
            }

            if (typeof rawCell.DisplayValue === 'string' && rawCell.DisplayValue.length > 0) {
                displayValue = rawCell.DisplayValue;
                isNumeric =
                    typeof rawCell.ComputedValue === 'number' ||
                    typeof rawCell.RawValue === 'number' ||
                    formatScalarCellValue(displayValue).IsNumeric;
            } else if (rawCell.ComputedValue !== undefined && rawCell.ComputedValue !== null) {
                const formatted = formatScalarCellValue(rawCell.ComputedValue, style);
                displayValue = formatted.Text;
                isNumeric = formatted.IsNumeric;
            } else {
                const rawVal = rawCell.RawValue ?? rawCell.value ?? rawCell.v;
                const formatted = formatScalarCellValue(rawVal, style);
                displayValue = formatted.Text;
                isNumeric = formatted.IsNumeric;
            }

            bold = style?.Bold === true || style?.bold === true;
            italic = style?.Italic === true || style?.italic === true;
            const rawAlign = typeof style?.Align === 'string' ? style.Align.toLowerCase() : '';
            if (rawAlign === 'left' || rawAlign === 'center' || rawAlign === 'right') {
                explicitAlign = rawAlign;
            }
        } else {
            const formatted = formatScalarCellValue(rawCell);
            displayValue = formatted.Text;
            isNumeric = formatted.IsNumeric;
        }

        if (displayValue.length > 0 || formula || accessDenied) {
            populatedCount += 1;
            populatedRowNums.add(coords.Row);
            populatedColNums.add(coords.Col);
            if (coords.Row > maxRow) maxRow = coords.Row;
            if (coords.Col > maxCol) maxCol = coords.Col;
            cellMap.set(`${coords.Row}:${coords.Col}`, {
                Address: `${ColumnIndexToLetter(coords.Col)}${coords.Row}`,
                ColumnIndex: coords.Col,
                RowNumber: coords.Row,
                DisplayValue: accessDenied ? 'Restricted' : displayValue,
                Formula: formula,
                IsNumeric: isNumeric,
                IsHeader: coords.Row === 1 && (frozenRows > 0 || bold),
                Bold: bold,
                Italic: italic,
                Align: explicitAlign ?? (isNumeric ? 'right' : 'left'),
                HasError: accessDenied || Boolean(errorMessage) || isErrorText(displayValue),
                ErrorMessage: errorMessage,
                AccessDenied: accessDenied,
                Note: note,
            });
        }
    }

    // Also inspect declared Columns / Rows when sheet is sparse or newly created
    const rawCols = Array.isArray(rawSheet.Columns) ? rawSheet.Columns : [];
    const customHeaders = new Map<number, string>();
    for (const c of rawCols) {
        if (!isRecord(c)) continue;
        const idx = typeof c.Index === 'number' ? c.Index : 0;
        if (idx > 0 && idx <= EXCEL_MAX_COLUMNS) {
            if (typeof c.Header === 'string' && c.Header.trim()) {
                customHeaders.set(idx, c.Header.trim());
            }
            if (idx > maxCol && maxCol === 0) {
                maxCol = Math.min(rawCols.length, 6);
            }
        }
    }

    const effectiveCols = Math.max(maxCol, 1);
    const colIndices: number[] =
        effectiveCols <= SPARSE_COLUMN_THRESHOLD
            ? Array.from({ length: effectiveCols }, (_, i) => i + 1)
            : [...populatedColNums].sort((a, b) => a - b);
    if (colIndices.length === 0) {
        colIndices.push(1);
    }

    const columns: ParsedSheetColumn[] = colIndices.map((c) => {
        const letter = ColumnIndexToLetter(c);
        return {
            Index: c,
            Letter: letter,
            Header: customHeaders.get(c) ?? letter,
        };
    });

    for (let r = 1; r <= Math.min(frozenRows, maxRow); r++) {
        populatedRowNums.add(r);
    }
    const sortedRowNums = [...populatedRowNums].sort((a, b) => a - b);

    const useSparseRows = sortedRowNums.length * colIndices.length > SPARSE_GRID_CELL_THRESHOLD;
    const rows: ParsedSheetRow[] = [];
    for (const r of sortedRowNums) {
        const cells: ParsedSheetCell[] = [];
        const byCol = new Map<number, ParsedSheetCell>();
        for (const c of colIndices) {
            const existing = cellMap.get(`${r}:${c}`);
            if (existing) {
                cells.push(existing);
                byCol.set(c, existing);
            } else if (!useSparseRows) {
                const blank: ParsedSheetCell = {
                    Address: `${ColumnIndexToLetter(c)}${r}`,
                    ColumnIndex: c,
                    RowNumber: r,
                    DisplayValue: '',
                    IsNumeric: false,
                    IsHeader: r === 1 && frozenRows > 0,
                    Bold: false,
                    Italic: false,
                    Align: 'left',
                    HasError: false,
                };
                cells.push(blank);
                byCol.set(c, blank);
            }
        }
        const allTextRow1 =
            r === 1 &&
            cells.some((c) => c.DisplayValue.length > 0) &&
            cells.every((c) => !c.IsNumeric || c.DisplayValue.length === 0);
        rows.push({
            RowNumber: r,
            IsHeaderRow: r <= frozenRows || allTextRow1,
            Cells: cells,
            CellsByColumn: byCol,
        });
    }

    const liveTables: ParsedSheetLiveTable[] = [];
    if (Array.isArray(rawSheet.LiveTables)) {
        for (const lt of rawSheet.LiveTables) {
            if (!isRecord(lt)) continue;
            liveTables.push({
                Title: typeof lt.Title === 'string' ? lt.Title : 'Live Table',
                SourceType: typeof lt.SourceType === 'string' ? lt.SourceType : 'EntityView',
                TargetName:
                    typeof lt.EntityName === 'string'
                        ? lt.EntityName
                        : typeof lt.QueryName === 'string'
                          ? lt.QueryName
                          : undefined,
            });
        }
    }

    return {
        ID: sheetId,
        Name: name,
        Columns: columns,
        Rows: rows,
        FrozenRows: frozenRows,
        TotalRowCount: maxRow,
        TotalColumnCount: maxCol,
        ...(isTruncated ? { IsTruncated: true } : {}),
        PopulatedCellCount: populatedCount,
        FormulaCount: formulaCount,
        LiveTables: liveTables,
    };
}

function parseMatrixSheet(
    name: string,
    sheetId: string,
    matrix: readonly (readonly unknown[])[],
    explicitHeaders?: readonly string[],
): ParsedWorksheet {
    const validMatrix = matrix.filter(Array.isArray);
    const totalRowCount = validMatrix.length;
    // Compute maximum column count incrementally (never spread huge row arrays into Math.max).
    let totalColCount = explicitHeaders?.length ?? 0;
    for (let i = 0; i < validMatrix.length; i++) {
        const len = validMatrix[i].length;
        if (len > totalColCount) totalColCount = len;
    }
    const isTruncated = totalRowCount > MAX_SAFE_MATRIX_ROWS || totalColCount > EXCEL_MAX_COLUMNS;
    const cappedRows = validMatrix.slice(0, MAX_SAFE_MATRIX_ROWS);
    const maxCol = Math.min(EXCEL_MAX_COLUMNS, Math.max(totalColCount, 1));
    const columns: ParsedSheetColumn[] = Array.from({ length: maxCol }, (_, i) => ({
        Index: i + 1,
        Letter: ColumnIndexToLetter(i + 1),
        Header: explicitHeaders?.[i] || ColumnIndexToLetter(i + 1),
    }));

    const useSparseRows = cappedRows.length * maxCol > SPARSE_GRID_CELL_THRESHOLD;
    let populatedCount = 0;
    const rows: ParsedSheetRow[] = cappedRows.map((rawRow, rIdx) => {
        const rowNum = rIdx + 1;
        const isHeader = rowNum === 1 && !explicitHeaders;
        const cells: ParsedSheetCell[] = [];
        const byCol = new Map<number, ParsedSheetCell>();
        const colLimit = useSparseRows ? Math.min(rawRow.length, maxCol) : maxCol;
        for (let cIdx = 0; cIdx < colLimit; cIdx++) {
            const val = rawRow[cIdx];
            const formatted = formatScalarCellValue(val);
            if (formatted.Text.length > 0) {
                populatedCount += 1;
            } else if (useSparseRows) {
                continue;
            }
            const colNum = cIdx + 1;
            const cell: ParsedSheetCell = {
                Address: `${ColumnIndexToLetter(colNum)}${rowNum}`,
                ColumnIndex: colNum,
                RowNumber: rowNum,
                DisplayValue: formatted.Text,
                IsNumeric: formatted.IsNumeric,
                IsHeader: isHeader,
                Bold: isHeader,
                Italic: false,
                Align: formatted.IsNumeric && !isHeader ? 'right' : 'left',
                HasError: isErrorText(formatted.Text),
            };
            cells.push(cell);
            byCol.set(colNum, cell);
        }
        return {
            RowNumber: rowNum,
            IsHeaderRow: isHeader,
            Cells: cells,
            CellsByColumn: byCol,
        };
    });

    return {
        ID: sheetId,
        Name: name,
        Columns: columns,
        Rows: rows,
        FrozenRows: rows.length > 0 ? 1 : 0,
        TotalRowCount: totalRowCount,
        TotalColumnCount: totalColCount,
        ...(isTruncated ? { IsTruncated: true } : {}),
        PopulatedCellCount: populatedCount,
        FormulaCount: 0,
        LiveTables: [],
    };
}

/**
 * Formats a worksheet into clean tab-separated text for clipboard copy / share.
 * - For normal sheets (`<= 512` columns), preserves exact column positions across rows.
 * - For ultra-wide sparse sheets (`> 512` columns, e.g. `A1` + `XFD1`), outputs explicit
 *   `Cell\tValue` pairs so far-right cells never silently shift into column `B`.
 */
export function FormatWorksheetAsTsv(sheet: ParsedWorksheet): string {
    if (sheet.Rows.length === 0) return '';
    const maxCol = sheet.TotalColumnCount || sheet.Columns.length;
    // Switch to explicit coordinate pairs ONLY when columns have sparse gaps (e.g., A1 + XFD1 where
    // Columns.length === 2 << TotalColumnCount === 16384), keeping dense wide rows as standard TSV.
    const hasSparseColumnGaps = sheet.Columns.length > 0 && sheet.Columns.length < maxCol;
    if (hasSparseColumnGaps) {
        const lines: string[] = ['Cell\tValue'];
        for (const row of sheet.Rows) {
            for (const cell of row.Cells) {
                if (cell.DisplayValue.length > 0 || cell.Formula) {
                    lines.push(`${cell.Address}\t${cell.DisplayValue}`);
                }
            }
        }
        return lines.length > 1 ? lines.join('\n') : '';
    }

    return sheet.Rows.map((row) => {
        // Emit only up to this row's rightmost populated column so uneven wide sheets never emit thousands of trailing tabs.
        let rightmostCol = 0;
        for (const c of row.Cells) {
            if ((c.DisplayValue.length > 0 || c.Formula) && c.ColumnIndex > rightmostCol) {
                rightmostCol = c.ColumnIndex;
            }
        }
        if (rightmostCol === 0) return '';
        const values: string[] = [];
        for (let c = 1; c <= rightmostCol; c++) {
            const cell = row.CellsByColumn ? row.CellsByColumn.get(c) : row.Cells[c - 1];
            values.push(cell?.DisplayValue ?? '');
        }
        return values.join('\t');
    }).join('\n');
}

function parseGenericSheetObject(raw: Record<string, unknown>, idx: number): ParsedWorksheet | null {
    const name =
        typeof raw.name === 'string' && raw.name.trim()
            ? raw.name.trim()
            : typeof raw.Name === 'string' && raw.Name.trim()
              ? raw.Name.trim()
              : `Sheet ${idx + 1}`;
    const id = typeof raw.id === 'string' ? raw.id : typeof raw.SheetID === 'string' ? raw.SheetID : `sheet-${idx + 1}`;

    if (isRecord(raw.Cells) || isRecord(raw.cells)) {
        return parseMjWorksheet(raw, idx);
    }

    const rawRows = Array.isArray(raw.rows) ? raw.rows : Array.isArray(raw.data) ? raw.data : null;
    if (!rawRows) return null;

    if (rawRows.some(Array.isArray)) {
        const arrayRows = rawRows.filter(Array.isArray);
        const headers = Array.isArray(raw.columns)
            ? raw.columns.map((c) => (typeof c === 'string' ? c : isRecord(c) ? String(c.label ?? c.name ?? '') : ''))
            : Array.isArray(raw.headers)
              ? raw.headers.map(String)
              : undefined;
        return parseMatrixSheet(name, id, arrayRows as unknown[][], headers);
    }

    if (rawRows.some(isRecord)) {
        const objRows = rawRows.filter(isRecord);
        const colNames = Array.isArray(raw.columns)
            ? raw.columns.map((c) => (typeof c === 'string' ? c : isRecord(c) ? String(c.field ?? c.name ?? '') : '')).filter(Boolean)
            : Object.keys(objRows[0]);
        const matrix: unknown[][] = [colNames, ...objRows.map((row) => colNames.map((k) => row[k]))];
        return parseMatrixSheet(name, id, matrix);
    }

    return parseMatrixSheet(name, id, []);
}

/**
 * Attempts to parse an already-parsed JSON object as an MJ Sheets `WorkbookSpec`
 * or generic multi-sheet workbook payload. Returns `null` when not a spreadsheet.
 */
export function ParseWorkbookArtifact(parsed: unknown): ParsedWorkbook | null {
    if (!isRecord(parsed)) return null;

    // 1. Canonical MJ Sheets `WorkbookSpec`: { WorkbookID?, Title, ActiveSheetID?, Worksheets: [...] }
    const rawWorksheets = Array.isArray(parsed.Worksheets)
        ? parsed.Worksheets
        : Array.isArray(parsed.worksheets)
          ? parsed.worksheets
          : null;
    if (rawWorksheets && rawWorksheets.length > 0 && rawWorksheets.every(isRecord)) {
        const sheets = rawWorksheets.map((ws, idx) => parseMjWorksheet(ws, idx));
        const activeId = typeof parsed.ActiveSheetID === 'string' ? parsed.ActiveSheetID : '';
        const activeIdx = Math.max(
            0,
            sheets.findIndex((s) => UUIDsEqual(s.ID, activeId)),
        );
        return {
            Title: typeof parsed.Title === 'string' && parsed.Title.trim() ? parsed.Title.trim() : 'Spreadsheet',
            ActiveSheetIndex: activeIdx,
            Sheets: sheets,
            IsCsv: false,
        };
    }

    // 2. Generic `{ sheets: [...] }` array
    if (Array.isArray(parsed.sheets) && parsed.sheets.length > 0) {
        const sheets = parsed.sheets
            .map((s, idx) => (isRecord(s) ? parseGenericSheetObject(s, idx) : null))
            .filter((s): s is ParsedWorksheet => s !== null);
        if (sheets.length > 0) {
            return {
                Title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'Spreadsheet',
                ActiveSheetIndex: 0,
                Sheets: sheets,
                IsCsv: false,
            };
        }
    }

    // 3. Generic `{ sheets: { Sheet1: [[...]] } }` map
    if (isRecord(parsed.sheets)) {
        const sheets: ParsedWorksheet[] = [];
        let idx = 0;
        for (const [sheetName, sheetVal] of Object.entries(parsed.sheets)) {
            if (Array.isArray(sheetVal) && (sheetVal.length === 0 || sheetVal.some(Array.isArray))) {
                sheets.push(parseMatrixSheet(sheetName, `sheet-${idx + 1}`, sheetVal.filter(Array.isArray) as unknown[][]));
            } else if (Array.isArray(sheetVal) && sheetVal.some(isRecord)) {
                const parsedSheet = parseGenericSheetObject({ name: sheetName, rows: sheetVal }, idx);
                if (parsedSheet) sheets.push(parsedSheet);
            } else if (isRecord(sheetVal)) {
                const parsedSheet = parseGenericSheetObject({ ...sheetVal, name: sheetName }, idx);
                if (parsedSheet) sheets.push(parsedSheet);
            }
            idx += 1;
        }
        if (sheets.length > 0) {
            return {
                Title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : 'Spreadsheet',
                ActiveSheetIndex: 0,
                Sheets: sheets,
                IsCsv: false,
            };
        }
    }

    return null;
}

/**
 * Parses RFC-4180 CSV text into a single-sheet {@link ParsedWorkbook} for native grid display.
 */
export function ParseCsvToWorkbook(csv: string, title: string = 'CSV Data'): ParsedWorkbook | null {
    const trimmed = (csv ?? '').trim();
    if (!trimmed) return null;

    const matrix: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        const next = trimmed[i + 1];
        if (inQuotes) {
            if (ch === '"' && next === '"') {
                cell += '"';
                i += 1;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                cell += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(cell.trim());
            cell = '';
        } else if (ch === '\r' && next === '\n') {
            row.push(cell.trim());
            matrix.push(row);
            row = [];
            cell = '';
            i += 1;
        } else if (ch === '\n' || ch === '\r') {
            row.push(cell.trim());
            matrix.push(row);
            row = [];
            cell = '';
        } else {
            cell += ch;
        }
    }
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) {
        matrix.push(row);
    }

    if (matrix.length === 0) return null;
    const sheet = parseMatrixSheet(title || 'Data', 'csv-sheet-1', matrix);
    return {
        Title: title || 'CSV Data',
        ActiveSheetIndex: 0,
        Sheets: [sheet],
        IsCsv: true,
    };
}
