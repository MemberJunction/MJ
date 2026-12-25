/**
 * Pure L0 MJ Sheets workbook, worksheet, cell, A1 addressing, formatting, and grid projection models.
 * Structurally compatible with `@memberjunction/core-entities` `WorkbookSpec` / `WorksheetSpec`.
 */

import type { ArtifactEmbedSlotRequest } from '../embed/embed-slot-contract.js';

export type ArtifactSheetCellValue = string | number | boolean | null;

export interface ArtifactSheetCellStyle {
    Bold?: boolean;
    Italic?: boolean;
    Underline?: boolean;
    TextColor?: string;
    BackgroundColor?: string;
    Align?: 'left' | 'center' | 'right';
    NumberFormat?: string;
}

export interface ArtifactSheetCellSpec {
    Value?: ArtifactSheetCellValue;
    Formula?: string | null;
    ComputedValue?: ArtifactSheetCellValue;
    DisplayValue?: string;
    ErrorMessage?: string | null;
    Style?: ArtifactSheetCellStyle;
    Format?: string;
    Comment?: string;
}

export interface ArtifactSheetRowSpec {
    RowID: string;
    Index: number;
    HeightPx?: number;
    Hidden?: boolean;
}

export interface ArtifactSheetColumnSpec {
    ColumnID: string;
    Index: number;
    WidthPx?: number;
    Width?: number;
    Hidden?: boolean;
    Header?: string;
}

export interface ArtifactSheetChartSpec {
    ChartID: string;
    Title: string;
    ChartType: string;
    SourceRange: string;
}

export interface ArtifactSheetLiveTableSpec {
    LiveTableID: string;
    Title: string;
    AnchorCell: string;
    Kind: 'EntityView' | 'SavedQuery';
    EntityName?: string;
    ViewID?: string;
    ViewName?: string;
    QueryID?: string;
    QueryName?: string;
}

export interface ArtifactSheetEmbeddedArtifactSpec {
    EmbedID: string;
    Title: string;
    ArtifactID?: string;
    ArtifactTypeName?: string;
    AnchorCell?: string;
    WidthPx?: number;
    HeightPx?: number;
    SourceKind?: string;
    EntityName?: string;
    TargetID?: string;
    InlineContentJSON?: string | null;
}

export interface ArtifactWorksheetModel {
    SheetID: string;
    Name: string;
    Rows: ArtifactSheetRowSpec[];
    Columns: ArtifactSheetColumnSpec[];
    Cells: Record<string, ArtifactSheetCellSpec>;
    FrozenRows: number;
    FrozenColumns: number;
    MergeRanges?: string[];
    Charts?: ArtifactSheetChartSpec[];
    LiveTables?: ArtifactSheetLiveTableSpec[];
    EmbeddedArtifacts?: ArtifactSheetEmbeddedArtifactSpec[];
}

export interface ArtifactNamedRangeSpec {
    Name: string;
    SheetID: string;
    Range: string;
    Description?: string;
}

export interface ArtifactWorkbookModel {
    WorkbookID: string;
    Title: string;
    ActiveSheetID: string;
    Worksheets: ArtifactWorksheetModel[];
    NamedRanges: ArtifactNamedRangeSpec[];
    CreatedAt?: string;
    UpdatedAt?: string;
}

export interface ParsedCellAddress {
    ColIndex: number;
    RowNumber: number;
    ColLetter: string;
    Address: string;
}

export interface ProjectedGridCell {
    Address: string;
    RowNumber: number;
    ColIndex: number;
    RawInput: string;
    Formula: string | null;
    Value: ArtifactSheetCellValue;
    DisplayText: string;
    ErrorMessage: string | null;
    IsNumeric: boolean;
    IsFormula: boolean;
    Style?: ArtifactSheetCellStyle;
    ColSpan: number;
    RowSpan: number;
    IsCoveredByMerge: boolean;
}

export interface WorksheetGridProjection {
    SheetID: string;
    SheetName: string;
    RowCount: number;
    ColCount: number;
    ColumnLetters: string[];
    Rows: Array<{
        RowNumber: number;
        Cells: ProjectedGridCell[];
    }>;
    EmbedSlots: ArtifactEmbedSlotRequest[];
}

const DEFAULT_MIN_ROWS = 12; // Minimum visible rows for sparse or empty sheets
const DEFAULT_MIN_COLS = 8; // Minimum visible columns for sparse or empty sheets
const MAX_EXPANDED_RANGE_CELLS = 10_000; // Safety bound preventing huge A1:ZZ99999 allocations during expansion

/** Convert 0-based column index (`0 -> 'A'`, `25 -> 'Z'`, `26 -> 'AA'`). */
export function ColumnIndexToLetter(colIndex: number): string {
    let n = Math.max(0, Math.floor(colIndex));
    let out = '';
    do {
        out = String.fromCharCode(65 + (n % 26)) + out;
        n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return out;
}

/** Convert A1 column letters (`'A' -> 0`, `'AA' -> 26`). Returns `-1` if invalid. */
export function LetterToColumnIndex(letters: string): number {
    const upper = letters.trim().toUpperCase();
    if (!/^[A-Z]+$/.test(upper)) {
        return -1;
    }
    let result = 0;
    for (let i = 0; i < upper.length; i += 1) {
        result = result * 26 + (upper.charCodeAt(i) - 64);
    }
    return result - 1;
}

/** Format 0-based `colIndex` and 1-based `rowNumber` into canonical A1 address (`'B3'`). */
export function FormatCellAddress(colIndex: number, rowNumber: number): string {
    return `${ColumnIndexToLetter(colIndex)}${Math.max(1, Math.floor(rowNumber))}`;
}

/** Parse canonical or `$`-anchored A1 cell address (`'$B$12'` -> `{ ColIndex: 1, RowNumber: 12, ... }`). */
export function ParseCellAddress(address: string): ParsedCellAddress | null {
    const cleaned = (address ?? '').trim().replace(/\$/g, '').toUpperCase();
    const match = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(cleaned);
    if (!match) {
        return null;
    }
    const colIndex = LetterToColumnIndex(match[1]);
    const rowNumber = Number.parseInt(match[2], 10);
    if (colIndex < 0 || !Number.isFinite(rowNumber) || rowNumber < 1) {
        return null;
    }
    return {
        ColIndex: colIndex,
        RowNumber: rowNumber,
        ColLetter: match[1],
        Address: `${match[1]}${rowNumber}`,
    };
}

/** Expand an A1 range (`'A1:C3'`) into ordered canonical A1 addresses. */
export function ExpandRangeAddresses(rangeStr: string): string[] {
    const trimmed = (rangeStr ?? '').trim();
    const parts = trimmed.split(':');
    if (parts.length === 1) {
        const single = ParseCellAddress(parts[0]);
        return single ? [single.Address] : [];
    }
    if (parts.length !== 2) {
        return [];
    }
    const start = ParseCellAddress(parts[0]);
    const end = ParseCellAddress(parts[1]);
    if (!start || !end) {
        return [];
    }
    const minCol = Math.min(start.ColIndex, end.ColIndex);
    const maxCol = Math.max(start.ColIndex, end.ColIndex);
    const minRow = Math.min(start.RowNumber, end.RowNumber);
    const maxRow = Math.max(start.RowNumber, end.RowNumber);
    const count = (maxCol - minCol + 1) * (maxRow - minRow + 1);
    if (count > MAX_EXPANDED_RANGE_CELLS) {
        return [];
    }
    const out: string[] = [];
    for (let r = minRow; r <= maxRow; r += 1) {
        for (let c = minCol; c <= maxCol; c += 1) {
            out.push(FormatCellAddress(c, r));
        }
    }
    return out;
}

/** Parse a `WorkbookSpec` JSON string, pre-parsed workbook object, or CSV fallback into an {@link ArtifactWorkbookModel}. */
export function ParseWorkbookContent(
    input: string | Partial<ArtifactWorkbookModel> | null | undefined,
    fallbackTitle = 'Untitled Workbook',
): ArtifactWorkbookModel {
    if (input && typeof input === 'object') {
        return normalizeWorkbookObject(input as Record<string, unknown>, fallbackTitle);
    }
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw) {
        return createEmptyWorkbook(fallbackTitle);
    }
    if (raw.startsWith('{')) {
        try {
            const parsed: unknown = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return normalizeWorkbookObject(parsed as Record<string, unknown>, fallbackTitle);
            }
        } catch {
            // Fall through to CSV parser
        }
    }
    return parseCsvToWorkbook(raw, fallbackTitle);
}

/** Format a cell scalar value according to an optional Excel/MJ format hint (`currency`, `percent`, `$#,##0`, etc.). */
export function FormatSheetCellValue(
    value: ArtifactSheetCellValue,
    format?: string,
): string {
    if (value === null || value === undefined) {
        return '';
    }
    if (typeof value === 'boolean') {
        return value ? 'TRUE' : 'FALSE';
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            return '#NUM!';
        }
        const fmt = (format ?? '').trim().toLowerCase();
        if (fmt.includes('%') || fmt === 'percent') {
            return `${(value * 100).toFixed(1)}%`;
        }
        if (fmt.includes('$') || fmt === 'currency') {
            return new Intl.NumberFormat('en-US', {
                style: 'currency',
                currency: 'USD',
                maximumFractionDigits: fmt.includes('.00') ? 2 : 0,
            }).format(value);
        }
        if (fmt.includes('#,##0') || fmt === 'number' || fmt === 'integer') {
            const decimals = fmt.includes('.00') ? 2 : fmt.includes('.0') ? 1 : 0;
            return new Intl.NumberFormat('en-US', {
                minimumFractionDigits: decimals,
                maximumFractionDigits: decimals,
            }).format(value);
        }
        return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
    }
    return String(value);
}

/**
 * Project a worksheet into a deterministic 2D grid ready for L1 DOM, React, Angular, or Svelte rendering.
 */
export function BuildWorksheetGridProjection(sheet: ArtifactWorksheetModel): WorksheetGridProjection {
    let maxRow = Math.max(DEFAULT_MIN_ROWS, sheet.Rows?.length ?? 0);
    let maxCol = Math.max(DEFAULT_MIN_COLS, sheet.Columns?.length ?? 0);

    for (const addr of Object.keys(sheet.Cells ?? {})) {
        const parsed = ParseCellAddress(addr);
        if (parsed) {
            if (parsed.RowNumber > maxRow) maxRow = parsed.RowNumber;
            if (parsed.ColIndex + 1 > maxCol) maxCol = parsed.ColIndex + 1;
        }
    }

    const mergeStarts = new Map<string, { ColSpan: number; RowSpan: number }>();
    const coveredByMerge = new Set<string>();
    for (const range of sheet.MergeRanges ?? []) {
        const parts = range.split(':');
        if (parts.length !== 2) continue;
        const start = ParseCellAddress(parts[0]);
        const end = ParseCellAddress(parts[1]);
        if (!start || !end) continue;
        const minC = Math.min(start.ColIndex, end.ColIndex);
        const maxC = Math.max(start.ColIndex, end.ColIndex);
        const minR = Math.min(start.RowNumber, end.RowNumber);
        const maxR = Math.max(start.RowNumber, end.RowNumber);
        mergeStarts.set(FormatCellAddress(minC, minR), {
            ColSpan: maxC - minC + 1,
            RowSpan: maxR - minR + 1,
        });
        for (let r = minR; r <= maxR; r += 1) {
            for (let c = minC; c <= maxC; c += 1) {
                if (r === minR && c === minC) continue;
                coveredByMerge.add(FormatCellAddress(c, r));
            }
        }
    }

    const columnLetters: string[] = [];
    for (let c = 0; c < maxCol; c += 1) {
        columnLetters.push(ColumnIndexToLetter(c));
    }

    const rows: WorksheetGridProjection['Rows'] = [];
    for (let r = 1; r <= maxRow; r += 1) {
        const cells: ProjectedGridCell[] = [];
        for (let c = 0; c < maxCol; c += 1) {
            const addr = FormatCellAddress(c, r);
            const spec = sheet.Cells?.[addr];
            const formula = spec?.Formula?.trim() || null;
            const effectiveValue =
                spec?.ComputedValue !== undefined ? spec.ComputedValue : spec?.Value ?? null;
            const errorMessage = spec?.ErrorMessage ?? null;
            const format = spec?.Style?.NumberFormat ?? spec?.Format;
            const displayText = errorMessage
                ? errorMessage
                : spec?.DisplayValue !== undefined && spec.DisplayValue !== ''
                  ? spec.DisplayValue
                  : FormatSheetCellValue(effectiveValue, format);
            const rawInput = formula ?? (spec?.Value !== undefined && spec.Value !== null ? String(spec.Value) : '');
            const span = mergeStarts.get(addr);

            cells.push({
                Address: addr,
                RowNumber: r,
                ColIndex: c,
                RawInput: rawInput,
                Formula: formula,
                Value: effectiveValue,
                DisplayText: displayText,
                ErrorMessage: errorMessage,
                IsNumeric: typeof effectiveValue === 'number',
                IsFormula: formula !== null,
                Style: spec?.Style,
                ColSpan: span?.ColSpan ?? 1,
                RowSpan: span?.RowSpan ?? 1,
                IsCoveredByMerge: coveredByMerge.has(addr),
            });
        }
        rows.push({ RowNumber: r, Cells: cells });
    }

    const embedSlots: ArtifactEmbedSlotRequest[] = [];
    for (const lt of sheet.LiveTables ?? []) {
        embedSlots.push({
            BlockID: lt.LiveTableID,
            Kind: lt.Kind,
            Title: lt.Title,
            Mode: 'Live',
            DisplayMode: 'live',
            EntityName: lt.EntityName,
            ViewID: lt.ViewID,
            ViewName: lt.ViewName,
            QueryID: lt.QueryID,
            QueryName: lt.QueryName,
        });
    }
    for (const emb of sheet.EmbeddedArtifacts ?? []) {
        embedSlots.push({
            BlockID: emb.EmbedID,
            Kind: emb.SourceKind === 'saved_query' ? 'SavedQuery' : emb.SourceKind === 'user_view' ? 'EntityView' : 'Artifact',
            Title: emb.Title,
            Mode: 'Live',
            DisplayMode: 'live',
            ArtifactID: emb.ArtifactID,
            ArtifactTypeName: emb.ArtifactTypeName,
            EntityName: emb.EntityName,
            InlineContentJSON: emb.InlineContentJSON ?? null,
        });
    }

    return {
        SheetID: sheet.SheetID,
        SheetName: sheet.Name,
        RowCount: maxRow,
        ColCount: maxCol,
        ColumnLetters: columnLetters,
        Rows: rows,
        EmbedSlots: embedSlots,
    };
}

function createEmptyWorkbook(title: string): ArtifactWorkbookModel {
    const sheetId = 'sheet-1';
    return {
        WorkbookID: 'workbook-default',
        Title: title,
        ActiveSheetID: sheetId,
        Worksheets: [
            {
                SheetID: sheetId,
                Name: 'Sheet 1',
                Rows: [],
                Columns: [],
                Cells: {},
                FrozenRows: 1,
                FrozenColumns: 0,
            },
        ],
        NamedRanges: [],
    };
}

function normalizeWorkbookObject(raw: Record<string, unknown>, fallbackTitle: string): ArtifactWorkbookModel {
    const rawSheets = Array.isArray(raw['Worksheets']) ? (raw['Worksheets'] as Record<string, unknown>[]) : [];
    const worksheets: ArtifactWorksheetModel[] = rawSheets.map((s, idx) => {
        const sheetId = typeof s['SheetID'] === 'string' && s['SheetID'].trim() ? s['SheetID'] : `sheet-${idx + 1}`;
        const name = typeof s['Name'] === 'string' && s['Name'].trim() ? s['Name'] : `Sheet ${idx + 1}`;
        const cells =
            s['Cells'] && typeof s['Cells'] === 'object' && !Array.isArray(s['Cells'])
                ? (s['Cells'] as Record<string, ArtifactSheetCellSpec>)
                : {};
        return {
            SheetID: sheetId,
            Name: name,
            Rows: Array.isArray(s['Rows']) ? (s['Rows'] as ArtifactSheetRowSpec[]) : [],
            Columns: Array.isArray(s['Columns']) ? (s['Columns'] as ArtifactSheetColumnSpec[]) : [],
            Cells: cells,
            FrozenRows: typeof s['FrozenRows'] === 'number' ? s['FrozenRows'] : 0,
            FrozenColumns: typeof s['FrozenColumns'] === 'number' ? s['FrozenColumns'] : 0,
            MergeRanges: Array.isArray(s['MergeRanges']) ? (s['MergeRanges'] as string[]) : undefined,
            Charts: Array.isArray(s['Charts']) ? (s['Charts'] as ArtifactSheetChartSpec[]) : undefined,
            LiveTables: Array.isArray(s['LiveTables']) ? (s['LiveTables'] as ArtifactSheetLiveTableSpec[]) : undefined,
            EmbeddedArtifacts: Array.isArray(s['EmbeddedArtifacts'])
                ? (s['EmbeddedArtifacts'] as ArtifactSheetEmbeddedArtifactSpec[])
                : undefined,
        };
    });

    if (worksheets.length === 0) {
        return createEmptyWorkbook(typeof raw['Title'] === 'string' ? raw['Title'] : fallbackTitle);
    }

    const activeId =
        typeof raw['ActiveSheetID'] === 'string' && worksheets.some((w) => w.SheetID === raw['ActiveSheetID'])
            ? raw['ActiveSheetID']
            : worksheets[0].SheetID;

    return {
        WorkbookID: typeof raw['WorkbookID'] === 'string' ? raw['WorkbookID'] : 'workbook-1',
        Title: typeof raw['Title'] === 'string' && raw['Title'].trim() ? raw['Title'] : fallbackTitle,
        ActiveSheetID: activeId,
        Worksheets: worksheets,
        NamedRanges: Array.isArray(raw['NamedRanges']) ? (raw['NamedRanges'] as ArtifactNamedRangeSpec[]) : [],
        CreatedAt: typeof raw['CreatedAt'] === 'string' ? raw['CreatedAt'] : undefined,
        UpdatedAt: typeof raw['UpdatedAt'] === 'string' ? raw['UpdatedAt'] : undefined,
    };
}

function parseCsvToWorkbook(csv: string, title: string): ArtifactWorkbookModel {
    const lines = csv.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
    const cells: Record<string, ArtifactSheetCellSpec> = {};
    lines.forEach((line, rowIdx) => {
        const values = splitCsvRow(line);
        values.forEach((cellRaw, colIdx) => {
            const addr = FormatCellAddress(colIdx, rowIdx + 1);
            const trimmed = cellRaw.trim();
            if (trimmed.startsWith('=')) {
                cells[addr] = { Formula: trimmed, Value: null };
            } else if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
                cells[addr] = { Value: Number(trimmed), Style: rowIdx === 0 ? { Bold: true } : undefined };
            } else {
                cells[addr] = { Value: trimmed, Style: rowIdx === 0 ? { Bold: true } : undefined };
            }
        });
    });

    return {
        WorkbookID: 'workbook-csv',
        Title: title,
        ActiveSheetID: 'sheet-1',
        Worksheets: [
            {
                SheetID: 'sheet-1',
                Name: 'Data',
                Rows: [],
                Columns: [],
                Cells: cells,
                FrozenRows: 1,
                FrozenColumns: 0,
            },
        ],
        NamedRanges: [],
    };
}

function splitCsvRow(line: string): string[] {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                current += '"';
                i += 1;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === ',' && !inQuotes) {
            out.push(current);
            current = '';
        } else {
            current += ch;
        }
    }
    out.push(current);
    return out;
}
