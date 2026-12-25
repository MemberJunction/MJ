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
    /** Maps every merge-covered cell address to its top-left merge owner address for accurate arrow navigation. */
    MergeOwnerByAddress: ReadonlyMap<string, string>;
}

const DEFAULT_MIN_ROWS = 12; // Minimum visible rows for sparse or empty sheets
const DEFAULT_MIN_COLS = 8; // Minimum visible columns for sparse or empty sheets
const MAX_EXPANDED_RANGE_CELLS = 10_000; // Safety bound preventing huge A1:ZZ99999 allocations during expansion
const MAX_PROJECTION_ROWS = 500; // Viewport window cap preventing untrusted cell addresses (e.g. XFD1048576) from freezing the tab
const MAX_PROJECTION_COLS = 100; // Viewport window column cap preventing pathological wide grid DOM allocations
const MAX_MERGE_AREA_CELLS = 10_000; // Safety cap rejecting malformed merge ranges (e.g. A1:ZZZ999999) from exhausting memory
const MAX_TOTAL_MERGED_CELLS = 10_000; // Total merge budget across all MergeRanges on a worksheet preventing multi-merge DoS (H5)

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
    // Clamp grid projection window so untrusted extreme coordinates cannot hang the browser tab (H5)
    maxRow = Math.min(maxRow, MAX_PROJECTION_ROWS);
    maxCol = Math.min(maxCol, MAX_PROJECTION_COLS);

    const mergeStarts = new Map<string, { ColSpan: number; RowSpan: number }>();
    const coveredByMerge = new Set<string>();
    const mergeOwnerByAddress = new Map<string, string>();
    let totalMergedCells = 0;
    for (const range of sheet.MergeRanges ?? []) {
        if (totalMergedCells >= MAX_TOTAL_MERGED_CELLS) break;
        if (typeof range !== 'string') continue;
        const parts = range.split(':');
        if (parts.length !== 2) continue;
        const start = ParseCellAddress(parts[0]);
        const end = ParseCellAddress(parts[1]);
        if (!start || !end) continue;
        const minC = Math.min(start.ColIndex, end.ColIndex);
        const maxC = Math.min(Math.max(start.ColIndex, end.ColIndex), maxCol - 1);
        const minR = Math.min(start.RowNumber, end.RowNumber);
        const maxR = Math.min(Math.max(start.RowNumber, end.RowNumber), maxRow);
        if (minC > maxC || minR > maxR) continue;
        const mergeArea = (maxC - minC + 1) * (maxR - minR + 1);
        if (mergeArea > MAX_MERGE_AREA_CELLS || totalMergedCells + mergeArea > MAX_TOTAL_MERGED_CELLS) continue;
        totalMergedCells += mergeArea;
        const ownerAddr = FormatCellAddress(minC, minR);
        mergeStarts.set(ownerAddr, {
            ColSpan: maxC - minC + 1,
            RowSpan: maxR - minR + 1,
        });
        for (let r = minR; r <= maxR; r += 1) {
            for (let c = minC; c <= maxC; c += 1) {
                if (r === minR && c === minC) continue;
                const coveredAddr = FormatCellAddress(c, r);
                coveredByMerge.add(coveredAddr);
                mergeOwnerByAddress.set(coveredAddr, ownerAddr);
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
            const formula = typeof spec?.Formula === 'string' && spec.Formula.trim() ? spec.Formula.trim() : null;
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
        if (!lt || typeof lt !== 'object') continue;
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
        if (!emb || typeof emb !== 'object') continue;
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
        MergeOwnerByAddress: mergeOwnerByAddress,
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

function normalizeCellValue(raw: unknown): ArtifactSheetCellValue {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
        return raw;
    }
    return String(raw);
}

function normalizeCellsRecord(raw: unknown): Record<string, ArtifactSheetCellSpec> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {};
    }
    const result: Record<string, ArtifactSheetCellSpec> = {};
    for (const [addr, val] of Object.entries(raw as Record<string, unknown>)) {
        const upperAddr = addr.trim().toUpperCase();
        if (!upperAddr || !val || typeof val !== 'object' || Array.isArray(val)) {
            continue;
        }
        const cellObj = val as Record<string, unknown>;
        const rawStyle = cellObj['Style'];
        const style: ArtifactSheetCellStyle | undefined =
            rawStyle && typeof rawStyle === 'object' && !Array.isArray(rawStyle)
                ? {
                    Bold: typeof (rawStyle as Record<string, unknown>)['Bold'] === 'boolean' ? ((rawStyle as Record<string, unknown>)['Bold'] as boolean) : undefined,
                    Italic: typeof (rawStyle as Record<string, unknown>)['Italic'] === 'boolean' ? ((rawStyle as Record<string, unknown>)['Italic'] as boolean) : undefined,
                    Align:
                        (rawStyle as Record<string, unknown>)['Align'] === 'left' ||
                        (rawStyle as Record<string, unknown>)['Align'] === 'center' ||
                        (rawStyle as Record<string, unknown>)['Align'] === 'right'
                            ? ((rawStyle as Record<string, unknown>)['Align'] as 'left' | 'center' | 'right')
                            : undefined,
                    NumberFormat: typeof (rawStyle as Record<string, unknown>)['NumberFormat'] === 'string'
                        ? ((rawStyle as Record<string, unknown>)['NumberFormat'] as string)
                        : undefined,
                    Underline: typeof (rawStyle as Record<string, unknown>)['Underline'] === 'boolean'
                        ? ((rawStyle as Record<string, unknown>)['Underline'] as boolean)
                        : undefined,
                    BackgroundColor: typeof (rawStyle as Record<string, unknown>)['BackgroundColor'] === 'string'
                        ? ((rawStyle as Record<string, unknown>)['BackgroundColor'] as string)
                        : undefined,
                    TextColor: typeof (rawStyle as Record<string, unknown>)['TextColor'] === 'string'
                        ? ((rawStyle as Record<string, unknown>)['TextColor'] as string)
                        : undefined,
                }
                : undefined;

        // Preserve Comment and any additional core-entities fields (e.g. RawValue, Note) on round-trip
        result[upperAddr] = {
            ...cellObj,
            Value: 'Value' in cellObj ? normalizeCellValue(cellObj['Value']) : undefined,
            Formula: typeof cellObj['Formula'] === 'string' ? cellObj['Formula'] : undefined,
            ComputedValue: 'ComputedValue' in cellObj ? normalizeCellValue(cellObj['ComputedValue']) : undefined,
            DisplayValue: typeof cellObj['DisplayValue'] === 'string' ? cellObj['DisplayValue'] : undefined,
            ErrorMessage: typeof cellObj['ErrorMessage'] === 'string' ? cellObj['ErrorMessage'] : undefined,
            Format: typeof cellObj['Format'] === 'string' ? cellObj['Format'] : undefined,
            Comment: typeof cellObj['Comment'] === 'string' ? cellObj['Comment'] : undefined,
            Style: style,
        };
    }
    return result;
}

function normalizeNamedRanges(raw: unknown): ArtifactNamedRangeSpec[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const ranges: ArtifactNamedRangeSpec[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const obj = item as Record<string, unknown>;
        if (
            typeof obj['Name'] === 'string' &&
            obj['Name'].trim().length > 0 &&
            typeof obj['SheetID'] === 'string' &&
            obj['SheetID'].trim().length > 0 &&
            typeof obj['Range'] === 'string' &&
            obj['Range'].trim().length > 0
        ) {
            ranges.push({
                Name: obj['Name'].trim(),
                SheetID: obj['SheetID'].trim(),
                Range: obj['Range'].trim(),
            });
        }
    }
    return ranges;
}

function normalizeWorkbookObject(raw: Record<string, unknown>, fallbackTitle: string): ArtifactWorkbookModel {
    const rawSheets = Array.isArray(raw['Worksheets'])
        ? raw['Worksheets'].filter(
            (s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && !Array.isArray(s)),
        )
        : [];
    const worksheets: ArtifactWorksheetModel[] = rawSheets.map((s, idx) => {
        const sheetId = typeof s['SheetID'] === 'string' && s['SheetID'].trim() ? s['SheetID'] : `sheet-${idx + 1}`;
        const name = typeof s['Name'] === 'string' && s['Name'].trim() ? s['Name'] : `Sheet ${idx + 1}`;
        const cells = normalizeCellsRecord(s['Cells']);
        return {
            SheetID: sheetId,
            Name: name,
            Rows: Array.isArray(s['Rows']) ? (s['Rows'] as ArtifactSheetRowSpec[]) : [],
            Columns: Array.isArray(s['Columns']) ? (s['Columns'] as ArtifactSheetColumnSpec[]) : [],
            Cells: cells,
            FrozenRows: typeof s['FrozenRows'] === 'number' && Number.isFinite(s['FrozenRows']) ? s['FrozenRows'] : 0,
            FrozenColumns: typeof s['FrozenColumns'] === 'number' && Number.isFinite(s['FrozenColumns']) ? s['FrozenColumns'] : 0,
            MergeRanges: Array.isArray(s['MergeRanges'])
                ? s['MergeRanges'].filter((m): m is string => typeof m === 'string')
                : undefined,
            Charts: Array.isArray(s['Charts']) ? (s['Charts'] as ArtifactSheetChartSpec[]) : undefined,
            LiveTables: Array.isArray(s['LiveTables'])
                ? (s['LiveTables'].filter((x): x is ArtifactSheetLiveTableSpec => Boolean(x && typeof x === 'object' && !Array.isArray(x))))
                : undefined,
            EmbeddedArtifacts: Array.isArray(s['EmbeddedArtifacts'])
                ? (s['EmbeddedArtifacts'].filter((x): x is ArtifactSheetEmbeddedArtifactSpec => Boolean(x && typeof x === 'object' && !Array.isArray(x))))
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
        NamedRanges: normalizeNamedRanges(raw['NamedRanges']),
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
