import {
    ColumnLetterToIndex, FormatCellAddress, IsSpreadsheetChartType, ParseCellAddress, ParseRangeAddress,
    ParseSpreadsheetChartSelectors, SanitizeWorksheetName, type SpreadsheetCellStyleSpec, type SpreadsheetChartSpec,
    type SpreadsheetEngine, type WorkbookSpec, type WorksheetSpec,
} from './spreadsheet-engine.js';
import { NormalizeUuid } from '../common/uuid.js';

type ModelValue = string | number | boolean | object | null | undefined;
type ModelObject = Record<string, ModelValue>;

function isRecord(value: ModelValue): value is ModelObject {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function field(source: ModelObject, key: string): ModelValue {
    const actual = Object.keys(source).find(name => name.toLowerCase() === key.toLowerCase());
    return actual ? source[actual] : undefined;
}

function list(source: ModelObject, key: string): ModelValue[] {
    const value = field(source, key);
    return Array.isArray(value) ? value : [];
}

function text(value: ModelValue): string {
    return typeof value === 'string' ? value.trim() : '';
}

function validRange(range: ModelValue): range is string {
    return typeof range === 'string' && !!ParseRangeAddress(range);
}

function cellStyle(value: ModelValue, location: string, warnings: string[]): SpreadsheetCellStyleSpec | undefined {
    if (value == null) return;
    if (isRecord(value)) {
        const styles: SpreadsheetCellStyleSpec = {};
        for (const [key, entry] of Object.entries(value)) {
            if ((key === 'Bold' || key === 'Italic') && typeof entry === 'boolean') styles[key] = entry;
            else if ((key === 'TextColor' || key === 'BackgroundColor' || key === 'NumberFormatPattern') &&
                typeof entry === 'string') styles[key] = entry;
            else if (key === 'HorizontalAlign' && (entry === 'left' || entry === 'center' || entry === 'right')) {
                styles.HorizontalAlign = entry;
            } else if (key === 'FormatType' && (entry === 'general' || entry === 'number' || entry === 'currency' ||
                entry === 'percent' || entry === 'integer' || entry === 'date' || entry === 'datetime' || entry === 'text')) {
                styles.FormatType = entry;
            } else {
                warnings.push(`Ignored invalid style "${key}" at ${location}.`);
            }
        }
        return styles;
    }
    warnings.push(`Ignored invalid style at ${location}.`);
}

/** Do not trust model-supplied spill results, stable formulas, cached values or access flags. */
function readCell(value: ModelValue, location: string, warnings: string[]) {
    const spec = isRecord(value) ? value : null;
    const scalar = spec ? (spec.Value ?? spec.RawValue) : value;
    const formula = text(spec?.Formula);
    if ((scalar != null && typeof scalar === 'object') ||
        (spec && (spec.LiveTableID || spec.SpilledFrom || spec.AccessDenied ||
            (spec.Formula != null && !formula.startsWith('=')) ||
            (!formula && !('Value' in spec || 'RawValue' in spec))))) {
        warnings.push(`Ignored invalid or viewer-scoped cell ${location}.`);
        return;
    }
    const input = formula || text(scalar);
    // Quoted strings in formulas are data. Only block MJ.* calls outside those literals.
    if (/^[=+\-@]/.test(input) && /\bMJ\s*\./i.test(input.replace(/"(?:[^"]|"")*"/g, '""'))) {
        warnings.push(`Blocked disallowed MJ.* live formula in synthesized cell ${location}.`);
        return { Value: '[Blocked formula]', Formula: null, Literal: true };
    }
    const effective = formula || (!spec && input.startsWith('=') ? input : null);
    return {
        Value: effective ? null : scalar ?? null, Formula: effective, Literal: !effective,
        Style: cellStyle(spec?.Style, location, warnings),
        Note: typeof spec?.Note === 'string' ? spec.Note : undefined,
    };
}

function populateCells(engine: SpreadsheetEngine, book: WorkbookSpec, sheet: WorksheetSpec, source: ModelObject, warnings: string[]) {
    const put = (address: string, value: ModelValue) => {
        const location = sheet.Name + '!' + address;
        if (!ParseCellAddress(address)) {
            warnings.push(`Ignored invalid cell address ${location}.`);
            return;
        }
        const input = readCell(value, location, warnings);
        if (input) engine.SetCell(book, sheet.SheetID, address, input, false);
    };
    const headers = list(source, 'Headers');
    const cells = field(source, 'Cells');
    headers.forEach((value, index) => put(FormatCellAddress(1, index + 1), value));
    list(source, 'Rows').forEach((row, index) => {
        if (Array.isArray(row)) {
            const rowNumber = index + (headers.length ? 2 : 1);
            row.forEach((value: ModelValue, col: number) => put(FormatCellAddress(rowNumber, col + 1), value));
        } else if (!isRecord(cells) || !isRecord(row)) {
            warnings.push(`Ignored malformed row ${index + 1} in ${sheet.Name}.`);
        }
    });
    if (isRecord(cells)) {
        for (const [address, value] of Object.entries(cells)) put(address, value);
    } else if (cells != null) {
        warnings.push(`Expected an A1 cell map for ${sheet.Name}.`);
    }
}

function chartOptions(chart: ModelObject): Partial<SpreadsheetChartSpec> {
    const options: Partial<SpreadsheetChartSpec> = {};
    for (const key of ['OffsetX', 'OffsetY', 'WidthPx', 'HeightPx'] as const) {
        if (typeof chart[key] === 'number' && Number.isFinite(chart[key])) options[key] = chart[key];
    }
    const { Placement, ShowLegend, ShowDataLabels } = chart;
    const HasHeaderRow = field(chart, 'HasHeaderRow');
    const SeriesOrientation = field(chart, 'SeriesOrientation');
    if (Placement === 'dock' || Placement === 'sheet') options.Placement = Placement;
    if (typeof HasHeaderRow === 'boolean' || HasHeaderRow === 'auto') options.HasHeaderRow = HasHeaderRow;
    if (SeriesOrientation === 'rows' || SeriesOrientation === 'columns') options.SeriesOrientation = SeriesOrientation;
    if (typeof ShowLegend === 'boolean') options.ShowLegend = ShowLegend;
    if (typeof ShowDataLabels === 'boolean') options.ShowDataLabels = ShowDataLabels;
    return options;
}

/** Reserve explicit chart IDs across the workbook, including charts later in the model. */
function chartIdAllocator(sheets: ModelObject[]) {
    const reserved = new Set<string>();
    for (const source of sheets) {
        for (const chart of list(source, 'Charts')) {
            if (isRecord(chart)) reserved.add(NormalizeUuid(text(field(chart, 'ChartID'))));
        }
    }
    const used = new Set<string>();
    let sequence = 1;
    return (explicit: string): string | null => {
        if (!explicit) {
            while (reserved.has(`chart-${sequence}`)) sequence++;
            return `chart-${sequence++}`;
        }
        const key = NormalizeUuid(explicit);
        if (used.has(key)) return null;
        used.add(key);
        return explicit;
    };
}

function chartSpecs(
    engine: SpreadsheetEngine, book: WorkbookSpec, source: ModelObject, sheet: WorksheetSpec, warnings: string[],
    allocateId: ReturnType<typeof chartIdAllocator>
): SpreadsheetChartSpec[] {
    const charts: SpreadsheetChartSpec[] = [];
    for (const value of list(source, 'Charts')) {
        const chart = isRecord(value) ? value : {};
        const type = text(field(chart, 'ChartType')).toLowerCase();
        const range = text(field(chart, 'SourceRange'));
        if (!IsSpreadsheetChartType(type) || !range) {
            warnings.push(`Ignored unsupported chart type "${type}" or source range "${range}" in ${sheet.Name}.`);
            continue;
        }
        const selectors = ParseSpreadsheetChartSelectors(field(chart, 'CategoryColumnIndex'), field(chart, 'IncludedSeriesIndices'));
        if (typeof selectors === 'string') {
            warnings.push(`Ignored chart in ${sheet.Name}. ${selectors}`);
            continue;
        }
        const explicit = text(field(chart, 'ChartID'));
        const ChartID = allocateId(explicit);
        if (!ChartID) {
            warnings.push(`Ignored duplicate ChartID "${explicit}" in ${sheet.Name}.`);
            continue;
        }
        const spec: SpreadsheetChartSpec = {
            ...chartOptions(chart), ...selectors, SheetID: sheet.SheetID, ChartType: type, SourceRange: range, ChartID,
            Title: text(field(chart, 'Title')) || range, PositionCell: text(field(chart, 'PositionCell')) || 'E2',
        };
        const error = engine.ValidateChartSource(book, sheet, spec);
        if (error) warnings.push(`Ignored chart in ${sheet.Name}. ${error}`);
        else charts.push(spec);
    }
    return charts;
}

function applyDimensions(sheet: WorksheetSpec, source: ModelObject, warnings: string[]) {
    for (const key of ['ColumnWidths', 'RowHeights']) {
        const sizes = field(source, key);
        if (!sizes || typeof sizes !== 'object') continue;
        for (const [name, value] of Object.entries<ModelValue>(sizes as ModelObject)) {
            const isColumn = key === 'ColumnWidths';
            const size = isRecord(value) ? field(value, isColumn ? 'Width' : 'Height') : value;
            const axis = isRecord(value) ? field(value, isColumn ? 'Column' : 'RowNumber')
                : Array.isArray(sizes) ? Number(name) + 1 : name;
            const index = isColumn && /^[a-z]+$/i.test(text(axis)) ? ColumnLetterToIndex(text(axis)) : Number(axis);
            if (typeof size === 'number' && size > 0 && key === 'ColumnWidths' && sheet.Columns[index - 1]) {
                sheet.Columns[index - 1].Width = size;
            } else if (typeof size === 'number' && size > 0 && key === 'RowHeights' && sheet.Rows[index - 1]) {
                sheet.Rows[index - 1].Height = size;
            } else {
                warnings.push(`Ignored invalid ${key} entry "${name}" in ${sheet.Name}.`);
            }
        }
    }
}

function addNames(book: WorkbookSpec, source: ModelObject, engine: SpreadsheetEngine, warnings: string[], owner?: WorksheetSpec) {
    for (const value of list(source, 'NamedRanges')) {
        const named = isRecord(value) ? value : {};
        const selector = text(named.SheetID) || text(named.SheetName);
        const target = selector ? engine.GetWorksheet(book, selector) : owner ?? book.Worksheets[0];
        if (!target || !text(named.Name) || !validRange(named.Range)) {
            warnings.push(`Ignored invalid named range "${text(named.Name)}".`);
            continue;
        }
        try {
            engine.SetNamedRange(book, {
                Name: text(named.Name), SheetID: target.SheetID, Range: named.Range,
                Description: text(named.Description) || undefined, ScopeSheetID: text(field(named, 'ScopeSheetID')) || owner?.SheetID,
            }, false);
        } catch (error) {
            warnings.push(error instanceof Error ? error.message : 'Ignored invalid named range.');
        }
    }
}

function applyRules(sheet: WorksheetSpec, source: ModelObject, warnings: string[]) {
    for (const key of ['ValidationRules', 'ConditionalFormats', 'ProtectedRanges']) {
        for (const item of list(source, key)) {
            const rule = isRecord(item) ? item : {};
            const { Range, Operator, Value1, HighlightTone, RuleType, AllowedValues } = rule;
            const RuleID = text(rule.RuleID);
            if (validRange(Range) && key === 'ProtectedRanges' && text(rule.RangeID) && text(rule.LockedByUserID)) {
                sheet.ProtectedRanges?.push({
                    Range, RangeID: text(rule.RangeID), LockedByUserID: text(rule.LockedByUserID),
                    Description: text(rule.Description) || undefined, LockedAt: text(rule.LockedAt) || undefined,
                    AllowEditors: typeof rule.AllowEditors === 'boolean' ? rule.AllowEditors : undefined,
                });
            } else if (validRange(Range) && RuleID && key === 'ValidationRules' &&
                (RuleType === 'list' || RuleType === 'numberRange' || RuleType === 'notEmpty') &&
                (AllowedValues == null || (Array.isArray(AllowedValues) && AllowedValues.every(v => typeof v === 'string')))) {
                sheet.ValidationRules.push({
                    Range, RuleID, RuleType, AllowedValues: AllowedValues ?? undefined,
                    MinValue: typeof rule.MinValue === 'number' ? rule.MinValue : undefined,
                    MaxValue: typeof rule.MaxValue === 'number' ? rule.MaxValue : undefined,
                    ErrorMessage: text(rule.ErrorMessage) || undefined,
                });
            } else if (validRange(Range) && RuleID && key === 'ConditionalFormats' &&
                (Operator === 'gt' || Operator === 'lt' || Operator === 'eq' || Operator === 'between' || Operator === 'contains') &&
                (typeof Value1 === 'string' || typeof Value1 === 'number') &&
                (HighlightTone === 'success' || HighlightTone === 'warning' || HighlightTone === 'danger' || HighlightTone === 'info')) {
                sheet.ConditionalFormats.push({
                    Range, RuleID, Operator, Value1, HighlightTone,
                    Value2: typeof rule.Value2 === 'number' ? rule.Value2 : undefined,
                });
            } else {
                warnings.push(`Ignored invalid ${key} entry in ${sheet.Name}.`);
            }
        }
    }
}

function applyFeatures(sheet: WorksheetSpec, source: ModelObject, warnings: string[]) {
    for (const key of ['LiveTables', 'EmbeddedArtifacts']) {
        const bindings = field(source, key);
        if (bindings != null && (!Array.isArray(bindings) || bindings.length)) {
            warnings.push(`Blocked synthesized ${key} in ${sheet.Name}.`);
        }
    }
    for (const key of ['FrozenRows', 'FrozenColumns'] as const) {
        const count = field(source, key);
        if (typeof count === 'number' && Number.isInteger(count) && count >= 0) sheet[key] = count;
    }
    applyRules(sheet, source, warnings);
    const merges = list(source, 'MergeRanges');
    sheet.MergeRanges = merges.filter(validRange);
    if (merges.length !== sheet.MergeRanges.length) warnings.push(`Ignored invalid merge ranges in ${sheet.Name}.`);
    applyDimensions(sheet, source, warnings);
}

/** Recreate canonical axes before compiling cross-sheet references. Model cells always pass through SetCell. */
export function BuildSynthesizedWorkbook(
    engine: SpreadsheetEngine, title: string, model: ModelObject, warnings: string[],
): WorkbookSpec {
    const sheets = list(model, 'Worksheets').filter(isRecord);
    if (!sheets.length) {
        warnings.push('Model output contained no worksheets array. Initialized a blank workbook.');
        return engine.CreateEmptyWorkbook(title);
    }
    const names = new Set<string>();
    const ids = new Set<string>();
    const worksheets = sheets.map((source, i) => {
        const name = SanitizeWorksheetName(text(field(source, 'Name')) || `Sheet ${i + 1}`, names);
        names.add(name.toLowerCase());
        const rows = list(source, 'Rows');
        const sheetId = text(field(source, 'SheetID')) || `sheet-${i + 1}`;
        const normalized = NormalizeUuid(sheetId);
        if (ids.has(normalized)) throw new Error(`Duplicate SheetID "${sheetId}" in synthesized worksheets.`);
        ids.add(normalized);
        return engine.NormalizeWorksheet({
            Name: name, SheetID: sheetId,
            Rows: rows.every(isRecord) ? rows.map((row, index) => ({
                RowID: text(row.RowID), Index: index + 1, Hidden: row.Hidden === true,
                Height: typeof row.Height === 'number' ? row.Height : undefined,
            })) : [],
            Columns: list(source, 'Columns').filter(isRecord).map((column, index) => ({
                ColumnID: text(column.ColumnID), Index: index + 1, Letter: text(column.Letter),
                Header: text(column.Header) || undefined, Hidden: column.Hidden === true,
                Width: typeof column.Width === 'number' ? column.Width : undefined,
            })),
        });
    });
    const book = engine.NormalizeWorkbook({ Title: title, Worksheets: worksheets, ActiveSheetID: text(model.ActiveSheetID) });
    addNames(book, model, engine, warnings);
    book.Worksheets.forEach((sheet, index) => addNames(book, sheets[index], engine, warnings, sheet));
    book.Worksheets.forEach((sheet, index) => {
        populateCells(engine, book, sheet, sheets[index], warnings);
        applyFeatures(sheet, sheets[index], warnings);
    });
    engine.AssertWorkbookWithinLimits(book);
    warnings.push(...engine.ValidateNamedReferences(book));
    const allocateId = chartIdAllocator(sheets);
    book.Worksheets.forEach((sheet, index) => {
        sheet.Charts = chartSpecs(engine, book, sheets[index], sheet, warnings, allocateId);
    });
    return book;
}

/** Validate numeric series only after formula values are available, including isolated evaluation. */
export function FinalizeSynthesizedWorkbook(book: WorkbookSpec, engine: SpreadsheetEngine): string[] {
    const warnings = CollectSynthesizedFormulaWarnings(book);
    for (const sheet of book.Worksheets) {
        sheet.Charts = sheet.Charts.filter(chart => engine.ExtractChartDataset(book, sheet.SheetID, chart.ChartID, chart, {
            SkipEvaluate: true,
            OnError: reason => warnings.push(`Ignored chart "${chart.Title}" in ${sheet.Name}. ${reason}`),
        }) !== null);
    }
    return warnings;
}

/** Report every formula error after synchronous or isolated evaluation, including dependent cells. */
export function CollectSynthesizedFormulaWarnings(book: WorkbookSpec): string[] {
    const warnings: string[] = [];
    for (const sheet of book.Worksheets) {
        for (const cell of Object.values(sheet.Cells)) {
            const value = cell.ComputedValue;
            if (cell.Formula && typeof value === 'string' && /^#[A-Z0-9_/?!]+$/.test(value)) {
                warnings.push(`Formula at ${sheet.Name}!${cell.Address} evaluated to ${value}.`);
            }
        }
    }
    return warnings;
}
