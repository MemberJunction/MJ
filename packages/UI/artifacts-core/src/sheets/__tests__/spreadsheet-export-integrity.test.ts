import { describe, expect, it } from 'vitest';
import { SpreadsheetEngine, type SpreadsheetChartSpec, type WorkbookSpec } from '../spreadsheet-engine.js';
import { ExtractSlideChartDataFromSnapshot } from '../../slides/slide-chart-model.js';

const engine = new SpreadsheetEngine();

function chartWorkbook(overrides: Partial<SpreadsheetChartSpec> = {}) {
    const workbook = engine.CreateEmptyWorkbook('Forecast', ['Data']);
    const sheet = workbook.Worksheets[0];
    const chart: SpreadsheetChartSpec = {
        ChartID: 'net', SheetID: sheet.SheetID, SourceRange: 'A1:C3', PositionCell: 'D2',
        Title: 'Net', ChartType: 'bar', IncludedSeriesIndices: [2], HasHeaderRow: true, ...overrides
    };
    sheet.Charts.push(chart);
    const cells = { A1: 'Region', A2: 'East', A3: 'West', B1: 'Gross', B2: 10, B3: 25, C1: 'Net', C2: 7, C3: 16 };
    for (const [address, Value] of Object.entries(cells)) {
        engine.SetCell(workbook, sheet.SheetID, address, { Value }, false);
    }
    return { workbook, sheet, chart };
}

function part(workbook: WorkbookSpec, path = 'xl/charts/chart1.xml'): string {
    const entries = engine['extractZipArchive'](engine.ExportToXlsxBytes(workbook, false));
    return new TextDecoder().decode(entries.get(path));
}

describe('Native Excel chart and formula bindings', () => {
    it.each(['bar', 'line', 'pie', 'area'] as const)('references the selected source column for %s', ChartType => {
        const { workbook } = chartWorkbook({ ChartType });
        const xml = part(workbook);
        expect(xml).toContain("'Data'!$C$2:$C$3");
        expect(xml).not.toContain('$B$2:$B$3');
        expect(xml).toContain('<c:v>7</c:v>');
        expect(xml).toContain('<c:v>16</c:v>');
    });

    it('tracks row orientation, category override, no header, off-origin and union ranges', () => {
        const { workbook, chart } = chartWorkbook({
            SeriesOrientation: 'rows', HasHeaderRow: false, SourceRange: 'B1:C3', CategoryColumnIndex: 1
        });
        const xml = part(workbook);
        expect(xml).toContain("'Data'!$B$2:$C$2");
        expect(xml).toContain("'Data'!$B$3:$C$3");
        Object.assign(chart, { SourceRange: 'A1:A3,C1:C3', SeriesOrientation: 'columns', CategoryColumnIndex: 0,
            IncludedSeriesIndices: [1], HasHeaderRow: true });
        expect(part(workbook)).toContain("'Data'!$C$2:$C$3");
    });

    it('preserves sheet-local scoping, shadowing and unresolved names after native reopen', () => {
        const wb = engine.CreateEmptyWorkbook('Scope', ['Data', 'Report']);
        const [data, report] = wb.Worksheets;
        engine.SetCell(wb, data.SheetID, 'A1', { Value: 12 }, false);
        engine.SetCell(wb, data.SheetID, 'A2', { Value: 66 }, false);
        engine.SetNamedRange(wb, { Name: 'Revenue', Range: 'A1', SheetID: data.SheetID });
        engine.SetNamedRange(wb, { Name: 'Revenue', Range: 'A2', SheetID: data.SheetID, ScopeSheetID: report.SheetID });
        for (const sheet of wb.Worksheets) engine.SetCell(wb, sheet.SheetID, 'B1', { Formula: '=SUM(Revenue)' });
        expect(part(wb, 'xl/workbook.xml')).toContain(`<definedName name="Revenue" localSheetId="1">'Data'!$A$2</definedName>`);
        const reopened = engine.ImportFromXlsxBytes(engine.ExportToXlsxBytes(wb, false));
        expect(reopened.Worksheets.map(sheet => sheet.Cells.B1.ComputedValue)).toEqual([12, 66]);
        reopened.NamedRanges[0].SheetID = 'missing';
        engine.EvaluateWorkbook(reopened);
        expect(reopened.Worksheets.map(sheet => sheet.Cells.B1.ComputedValue)).toEqual(['#NAME?', 66]);
    });

    it('reopens native names without the MJ metadata sheet and flags unresolved references', () => {
        const { workbook, sheet } = chartWorkbook();
        sheet.Name = "Sales '26";
        engine.SetNamedRange(workbook, { Name: 'SalesRange', Range: 'C2:C3', SheetID: sheet.SheetID });
        engine.SetCell(workbook, sheet.SheetID, 'D1', { Formula: '=SUM(SalesRange)' });
        const xml = part(workbook, 'xl/workbook.xml');
        expect(xml).toContain(`<definedNames><definedName name="SalesRange">'Sales ''26'!$C$2:$C$3</definedName></definedNames>`);
        const reopened = engine.ImportFromXlsxBytes(engine.ExportToXlsxBytes(workbook, false));
        expect(reopened.NamedRanges).toMatchObject([{ Name: 'SalesRange', Range: 'C2:C3' }]);
        expect(reopened.Worksheets[0].Cells.D1.ComputedValue).toBe(23);
        engine.RemoveNamedRange(reopened, 'SalesRange');
        expect(reopened.Worksheets[0].Cells.D1.ComputedValue).toBe('#NAME?');
    });
});

describe('Financial series parity', () => {
    it('preserves genuine zero, signed values, gaps and errors in Sheets, Slides and OOXML', () => {
        const values = [-12, null, '', 0, '#DIV/0!', '12%', '($25)', 0.12, 6, '(12%)', '-4.5%', '(25.50)'];
        const expected = [-12, null, null, 0, null, 0.12, -25, 0.12, 6, -0.12, -0.045, -25.5];
        const { workbook, sheet, chart } = chartWorkbook({ SourceRange: 'A1:C13', CategoryColumnIndex: 0 });
        values.forEach((Value, i) => engine.SetCell(workbook, sheet.SheetID, `C${i + 2}`, { Value }, false));
        const result = engine.ExtractChartDataset(workbook, sheet.SheetID, chart.ChartID)!;
        expect(result.Series[0]).toMatchObject({ Values: expected, MissingCount: 2, ErrorIndices: [4] });
        expect(result.Rows.map(r => r.Net)).toEqual(expected);
        const slides = ExtractSlideChartDataFromSnapshot({
            BlockID: 'financial', Kind: 'SavedQuery', Mode: 'Frozen', ChartType: 'pie', XColumn: 'Item', YColumns: ['Value'],
            FrozenSnapshot: {
                FrozenAt: '2026-01-01', FrozenByUserID: 'owner', FrozenByUserName: 'owner', SecurityWarningAcknowledged: true,
                Columns: [{ Name: 'Item', DisplayName: 'Item' }, { Name: 'Value', DisplayName: 'Value', Type: 'number' }], TotalRowCount: values.length,
                Rows: values.map((Value, i) => ({ Item: String(i), Value }))
            }
        }, 'Net');
        expect(slides?.Series[0].Values).toEqual(expected);
        expect(slides?.ChartType).toBe('bar');
        const xml = part(workbook);
        const cache = xml.split('<c:numCache>')[1].split('</c:numCache>')[0];
        expect(cache).not.toMatch(/<c:pt idx="[124]"/);
        expect(cache).toContain('<c:pt idx="3"><c:v>0</c:v>');
        expect(xml).toContain('<c:dispBlanksAs val="gap"/>');
    });
});

describe('Sparse CSV', () => {
    it('exports both distant dimensions independently and rejects oversized rectangles', () => {
        const wb = engine.CreateEmptyWorkbook('Sparse');
        const cells = wb.Worksheets[0].Cells;
        cells.A1 = { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 'head' };
        cells.A10001 = { Address: 'A10001', RowID: 'r10001', ColumnID: 'c1', RawValue: 'tail' };
        const rows = engine.ExportToCsv(wb).split('\n');
        expect(rows).toHaveLength(10001);
        expect(rows[10000]).toBe('tail');
        cells.SS1 = { Address: 'SS1', RowID: 'r1', ColumnID: 'c513', RawValue: 'far' };
        expect(() => engine.ExportToCsv(wb)).toThrow(/CSV export grid .* exceeds maximum allowed .* cells/);
        delete cells.A10001;
        const columns = engine.ExportToCsv(wb).split(',');
        expect(columns).toHaveLength(513);
        expect(columns[512]).toBe('far');
    });
});
