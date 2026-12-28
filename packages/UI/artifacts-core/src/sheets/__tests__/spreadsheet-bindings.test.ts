import { describe, expect, it, vi } from 'vitest';
import { SpreadsheetEngine, type SpreadsheetChartSpec } from '../spreadsheet-engine.js';
import { BuildSynthesizedWorkbook, FinalizeSynthesizedWorkbook } from '../spreadsheet-synthesis.js';

const engine = new SpreadsheetEngine();

function sample() {
    const book = engine.CreateEmptyWorkbook('Sales', ['Data', 'Report']);
    const [data, report] = book.Worksheets;
    for (const [address, Value] of Object.entries({
        A1: 'Region', A2: 'East', A3: 'West', B1: 'Gross', B2: 12, B3: 66, C1: 'Net', C2: 7, C3: 4,
    })) engine.SetCell(book, data.SheetID, address, { Value }, false);
    const chart: SpreadsheetChartSpec = {
        Title: 'Sales', ChartType: 'bar', ChartID: 'sales', PositionCell: 'F2',
        SheetID: data.SheetID, SourceRange: 'A1:C3', IncludedSeriesIndices: [1],
    };
    data.Charts.push(chart);
    return { book, data, report, chart };
}

describe('Excel archive bindings', () => {
    it.each(['A1:B2,A3:B3', 'A1:B3'])('refreshes literal or cached chart values when patching %s', range => {
        const { book, data, chart } = sample();
        chart.SourceRange = range;
        const original = engine.ExportToXlsxBytes(book);
        engine.SetCell(book, data.SheetID, 'B3', { Value: 77 });
        const patched = engine.PatchXlsxBytes(original, book);
        const xml = new TextDecoder().decode(engine.ExtractZipArchive(patched).get('xl/charts/chart1.xml'));
        expect(xml).toContain('<c:v>77</c:v>');
        expect(xml).not.toContain('<c:v>66</c:v>');
        expect(xml).toContain(range.includes(',') ? '<c:numLit>' : '<c:numCache>');
    });

    it('compares volatile chart values with the archived cache across midnight', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date(2026, 0, 1, 12));
            const { book, data, chart } = sample();
            chart.SourceRange = 'A1:B2,A3:B3';
            engine.SetCell(book, data.SheetID, 'B3', { Formula: '=TODAY()-DATE(2025,12,31)' });
            const original = engine.ExportToXlsxBytes(book);
            const chartXml = (bytes: Uint8Array) => new TextDecoder().decode(engine.ExtractZipArchive(bytes).get('xl/charts/chart1.xml'));
            expect(chartXml(original)).toContain('<c:v>1</c:v>');
            vi.setSystemTime(new Date(2026, 0, 2, 12));
            const reopened = engine.ImportFromXlsxBytes(original);
            engine.SetCell(reopened, data.SheetID, 'D1', { Value: 'unrelated' });
            expect(reopened.Worksheets[0].Cells.B3.ComputedValue).toBe(2);
            const patched = engine.PatchXlsxBytes(original, reopened);
            expect(chartXml(patched)).toContain('<c:v>2</c:v>');
            expect(engine.ImportFromXlsxBytes(patched, undefined, { SkipEvaluate: true }).Worksheets[0].Cells.B3.ComputedValue).toBe(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('retains unclaimed worksheet metadata after a native tab rename', () => {
        const { book, data } = sample();
        data.SheetID = 'retained-id';
        data.Charts[0].SheetID = data.SheetID;
        const parts = engine.ExtractZipArchive(engine.ExportToXlsxBytes(book));
        const xml = new TextDecoder().decode(parts.get('xl/workbook.xml')).replace('name="Data"', 'name="Renamed"');
        parts.set('xl/workbook.xml', new TextEncoder().encode(xml));
        const reopened = engine.ImportFromXlsxBytes(engine.BuildZipArchive([...parts].map(([Name, Data]) => ({ Name, Data }))));
        expect(reopened.Worksheets[0]).toMatchObject({ Name: 'Renamed', SheetID: data.SheetID });
        expect(reopened.Worksheets[0].Charts[0].ChartID).toBe('sales');
    });

    it('reserves sheet identities before allocating an inserted native tab ahead of scoped names', () => {
        const { book, data, report } = sample();
        const global = { Name: 'Profit', SheetID: data.SheetID, Range: 'B2' };
        const local = { ...global, Range: 'B3', ScopeSheetID: report.SheetID };
        engine.SetNamedRange(book, global);
        engine.SetNamedRange(book, local);
        engine.SetCell(book, report.SheetID, 'A1', { Formula: '=SUM(Profit)' });
        const parts = engine.ExtractZipArchive(engine.ExportToXlsxBytes(book));
        const encoder = new TextEncoder();
        const read = (path: string) => new TextDecoder().decode(parts.get(path));
        const xml = read('xl/workbook.xml')
            .replace('<sheets>', '<sheets><sheet name="New" sheetId="4" r:id="rNew"/>')
            .replace(/(<sheet name="Report"[^>]*>)(<sheet name="_mj_sheets_meta"[^>]*>)/, '$2$1')
            .replace('localSheetId="1"', 'localSheetId="3"');
        parts.set('xl/workbook.xml', encoder.encode(xml));
        const rels = 'xl/_rels/workbook.xml.rels';
        parts.set(rels, encoder.encode(read(rels).replace('</Relationships>',
            '<Relationship Id="rNew" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/></Relationships>')));
        parts.set('xl/worksheets/sheet4.xml', encoder.encode('<worksheet><sheetData><row r="3"><c r="B3"><v>99</v></c></row></sheetData></worksheet>'));
        const reopened = engine.ImportFromXlsxBytes(engine.BuildZipArchive([...parts].map(([Name, Data]) => ({ Name, Data }))));
        const [inserted, source, summary] = reopened.Worksheets;
        expect(inserted.Cells.B3.RawValue).toBe(99);
        expect(summary.Cells.A1.ComputedValue).toBe(66);
        expect(new Set(reopened.Worksheets.map(ws => ws.SheetID)).size).toBe(3);
        expect([source.SheetID, summary.SheetID]).toEqual([data.SheetID, report.SheetID]);
        expect(inserted.Charts).toEqual([]);
        expect(reopened.NamedRanges).toContainEqual(local);
    });

    it('tracks chart labels, calculated values and the rendered chart type independently of unrelated edits', () => {
        const { book, data, chart } = sample();
        chart.ChartType = 'pie';
        chart.SourceRange = 'A1:B3';
        engine.SetCell(book, data.SheetID, 'B3', { Formula: '=C3' });
        const original = engine.ExportToXlsxBytes(book);
        const regenerated = vi.fn();
        engine.SetCell(book, data.SheetID, 'D1', { Value: 77 });
        engine.PatchXlsxBytes(original, book, { OnRegenerated: regenerated });
        expect(regenerated).not.toHaveBeenCalled();
        engine.SetCell(book, data.SheetID, 'A3', { Value: 'North' });
        const renamed = engine.PatchXlsxBytes(original, book, { OnRegenerated: regenerated });
        expect(regenerated).toHaveBeenCalledOnce();
        expect(new TextDecoder().decode(engine.ExtractZipArchive(renamed).get('xl/charts/chart1.xml'))).toContain('<c:v>North</c:v>');
        engine.SetCell(book, data.SheetID, 'C3', { Value: -9 }, false);
        const changed = engine.PatchXlsxBytes(renamed, book, { OnRegenerated: regenerated });
        const xml = new TextDecoder().decode(engine.ExtractZipArchive(changed).get('xl/charts/chart1.xml'));
        expect(xml).toContain('<c:v>-9</c:v>');
        expect(xml).toContain('<c:barChart>');
    });

    it('resolves localSheetId through Excel sheet order including the metadata sheet', () => {
        const { book, data, report } = sample();
        const global = { Name: 'Profit', SheetID: data.SheetID, Range: 'B2' };
        const local = { ...global, Range: 'B3', ScopeSheetID: report.SheetID };
        engine.SetNamedRange(book, global);
        engine.SetNamedRange(book, local);
        engine.SetCell(book, report.SheetID, 'A1', { Formula: '=SUM(Profit)' });
        const parts = engine.ExtractZipArchive(engine.ExportToXlsxBytes(book));
        const xml = new TextDecoder().decode(parts.get('xl/workbook.xml'))
            .replace(/(<sheet name="Report"[^>]*>)(<sheet name="_mj_sheets_meta"[^>]*>)/, '$2$1')
            .replace('localSheetId="1"', 'localSheetId="2"');
        expect(xml.indexOf('name="_mj_sheets_meta"')).toBeLessThan(xml.indexOf('name="Report"'));
        parts.set('xl/workbook.xml', new TextEncoder().encode(xml));
        const reopened = engine.ImportFromXlsxBytes(engine.BuildZipArchive([...parts].map(([Name, Data]) => ({ Name, Data }))));
        expect(reopened.Worksheets[1].Cells.A1.ComputedValue).toBe(66);
        expect(reopened.NamedRanges).toContainEqual(local);
    });

    it('uses the actual spec of each legacy chart even when IDs collide', () => {
        const { book, chart, data } = sample();
        data.Charts.push({ ...chart, Title: 'Net', IncludedSeriesIndices: [2] });
        const parts = engine.ExtractZipArchive(engine.ExportToXlsxBytes(book));
        const xml = new TextDecoder().decode(parts.get('xl/charts/chart2.xml'));
        expect(xml).toContain('$C$2:$C$3');
        expect(xml).toContain('<c:v>4</c:v>');
        expect(xml).not.toContain('<c:v>66</c:v>');
    });

    it.each(['chart', 'name', 'both'])('regenerates the archive after a %s change and preserves every binding', change => {
        const { book, data, chart } = sample();
        const original = engine.ExportToXlsxBytes(book);
        const regenerated = vi.fn();
        engine.PatchXlsxBytes(original, book, { OnRegenerated: regenerated });
        expect(regenerated).not.toHaveBeenCalled();
        if (change !== 'name') chart.IncludedSeriesIndices = [2];
        if (change !== 'chart') {
            engine.SetNamedRange(book, { Name: 'NetTotal', SheetID: data.SheetID, Range: 'C2:C3' });
            engine.SetCell(book, data.SheetID, 'D2', { Formula: '=SUM(NetTotal)' });
        }
        const patched = engine.PatchXlsxBytes(original, book, { OnRegenerated: regenerated });
        expect(regenerated).toHaveBeenCalledOnce();
        const parts = engine.ExtractZipArchive(patched);
        const imported = engine.ImportFromXlsxBytes(patched).Worksheets[0];
        if (change !== 'name') {
            const xml = new TextDecoder().decode(parts.get('xl/charts/chart1.xml'));
            expect(xml).toContain('$C$2:$C$3');
            expect(xml).not.toContain('$B$2:$B$3');
            expect(imported.Charts[0].IncludedSeriesIndices).toEqual([2]);
        }
        if (change !== 'chart') {
            expect(new TextDecoder().decode(parts.get('xl/workbook.xml'))).toContain('name="NetTotal"');
            expect(imported.Cells.D2.ComputedValue).toBe(11);
        }
    });

    it('honors Excel edits and deletions over metadata, retaining only matching descriptions', () => {
        const { book, data, report } = sample();
        const spec = { Name: 'Revenue', SheetID: data.SheetID, Range: 'B2', Description: 'Annual' };
        engine.SetNamedRange(book, spec);
        engine.SetNamedRange(book, { ...spec, ScopeSheetID: report.SheetID });
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SUM(Revenue)' });
        const parts = engine.ExtractZipArchive(engine.ExportToXlsxBytes(book));
        const xml = new TextDecoder().decode(parts.get('xl/workbook.xml'))
            .replace('$B$2', '$B$3').replace(/<definedName name="Revenue" localSheetId="1">[^<]+<\/definedName>/, '');
        parts.set('xl/workbook.xml', new TextEncoder().encode(xml));
        const reopened = engine.ImportFromXlsxBytes(engine.BuildZipArchive([...parts].map(([Name, Data]) => ({ Name, Data }))));
        expect(reopened.NamedRanges).toEqual([{ ...spec, Range: 'B3' }]);
        expect(reopened.Worksheets[0].Cells.D1.ComputedValue).toBe(66);
    });
});

describe('Synthesis and export validation', () => {
    it('reserves normalized explicit chart IDs before assigning defaults and diagnoses duplicates', () => {
        const warnings: string[] = [];
        const chart = { ChartType: 'bar', SourceRange: 'A1:C3' };
        const book = BuildSynthesizedWorkbook(engine, 'Sales', { Worksheets: [{
            Name: 'Data', Headers: ['City', 'Gross', 'Net'], Rows: [['East', 12, 7], ['West', 66, 4]],
            Charts: [
                { ...chart, ChartID: 'chart-2', IncludedSeriesIndices: [1] },
                { ...chart, IncludedSeriesIndices: [2] },
                { ...chart, ChartID: ' CHART-1 ' }, { ...chart, ChartID: ' CHART-2 ' },
            ],
        }] }, warnings);
        expect(book.Worksheets[0].Charts.map(c => c.ChartID)).toEqual(['chart-2', 'chart-3', 'CHART-1']);
        expect(warnings.join(' ')).toMatch(/duplicate ChartID.*chart-2/i);
        const parts = engine.ExtractZipArchive(engine.ExportToXlsxBytes(book));
        expect(new TextDecoder().decode(parts.get('xl/charts/chart2.xml'))).toContain('$C$2:$C$3');
    });

    it('reads distant and whole-column chart segments from fixed dimensions without growing axes', () => {
        const { book, data } = sample();
        const [rows, cols] = [data.Rows.length, data.Columns.length];
        const read = engine.ReadRange.bind(engine);
        const spy = vi.spyOn(engine, 'ReadRange').mockImplementation((wb, id, address) => {
            if (data.Rows.length > rows) throw new Error('Expanded chart read would exceed the planned budget.');
            return read(wb, id, address);
        });
        try {
            const dataset = engine.ExtractChartDataset(book, 'Data', 'A10000,A:Y', { HasHeaderRow: true, IncludedSeriesIndices: [2] });
            expect(dataset?.Series[0].Values).toHaveLength(rows - 1);
            expect(dataset?.Series[0].Values.slice(0, 2)).toEqual([12, 66]);
            expect([data.Rows.length, data.Columns.length]).toEqual([rows, cols]);
        } finally { spy.mockRestore(); }
    });

    it.each(['SUM', 'COUNT', 'COUNTA'])('diagnoses a missing %s argument independently of its value', fn => {
        const warnings: string[] = [];
        const book = BuildSynthesizedWorkbook(engine, 'Names', {
            Worksheets: [{ Name: 'Data', Cells: { A1: '=' + fn + '(MissingTotal)' } }],
        }, warnings);
        engine.EvaluateWorkbook(book);
        warnings.push(...FinalizeSynthesizedWorkbook(book, engine));
        expect(warnings.join(' ')).toMatch(/Data!A1.*MissingTotal/);
        expect(() => engine.ExportToXlsxBytes(book)).toThrow(/Data!A1.*MissingTotal/);
    });

    it('respects sequential LET and LAMBDA bindings, qualified names and local worksheet scope', () => {
        const warnings: string[] = [];
        const book = BuildSynthesizedWorkbook(engine, 'Names', { Worksheets: [
            { Name: 'Data', Cells: { A1: 31, B1: '=LET(rate,Revenue,inc,LAMBDA(amount,amount+rate),inc(1))' },
                NamedRanges: [{ Name: 'Revenue', Range: 'A1' }] },
            { Name: 'Report', Cells: { B1: "=SUM('Data'!Revenue)" } },
        ] }, warnings);
        expect(book.NamedRanges[0].ScopeSheetID).toBe(book.Worksheets[0].SheetID);
        expect(() => engine.ExportToXlsxBytes(book)).not.toThrow();
        expect(book.Worksheets.map(s => s.Cells.B1.ComputedValue)).toEqual([32, 31]);
        engine.SetCell(book, 'Report', 'B1', { Formula: '=COUNT(Revenue)' });
        expect(() => engine.ExportToXlsxBytes(book)).toThrow(/Report!B1.*Revenue/);
        engine.SetCell(book, 'Report', 'B1', { Formula: '=LET(foo,bar,bar,1,foo)' });
        expect(() => engine.ExportToXlsxBytes(book)).toThrow(/Report!B1.*bar/);
    });

    it.each([['dup', ' DUP '], ['Sheet-2', undefined]])('rejects colliding worksheet IDs before writing a cell', (first, second) => {
        const set = vi.spyOn(engine, 'SetCell');
        try {
            expect(() => BuildSynthesizedWorkbook(engine, 'Duplicate', { Worksheets: [
                { Name: 'One', SheetID: first, Cells: { A1: 1 } },
                { Name: 'Two', SheetID: second, Cells: { A1: 42 } },
            ] }, [])).toThrow(/duplicate SheetID/i);
            expect(set).not.toHaveBeenCalled();
        } finally { set.mockRestore(); }
    });

    it.each(['A1:Z1048576', 'A1:A110000,A110001:A220000', 'A1:A10000,B1:Z2'])(
        'rejects oversized or padded chart grids before reading any segment of %s', range => {
            const { book } = sample();
            const read = vi.spyOn(engine, 'ReadRange').mockReturnValue([]);
            const diagnostic = vi.fn();
            try {
                expect(engine.ExtractChartDataset(book, 'Data', range, undefined, { OnError: diagnostic })).toBeNull();
                expect(diagnostic).toHaveBeenCalledWith(expect.stringMatching(/budget/i));
                expect(read).not.toHaveBeenCalled();
            } finally { read.mockRestore(); }
        }
    );

    it.each([
        { CategoryColumnIndex: 15 }, { IncludedSeriesIndices: [1, 9] }, { IncludedSeriesIndices: [] },
        { IncludedSeriesIndices: [0] }, { SeriesOrientation: 'rows' as const, IncludedSeriesIndices: [2] },
    ])('rejects invalid and non-numeric series selectors %j in the oriented grid', selectors => {
        const { book } = sample();
        const diagnostic = vi.fn();
        expect(engine.ExtractChartDataset(book, 'Data', 'A1:C2', selectors, { OnError: diagnostic })).toBeNull();
        expect(diagnostic).toHaveBeenCalledOnce();
    });

    it('discards invalid chart bindings during synthesis and records each reason', () => {
        const warnings: string[] = [];
        const chart = { ChartType: 'bar', SourceRange: 'A1:B2' };
        const book = BuildSynthesizedWorkbook(engine, 'Charts', { Worksheets: [{
            Name: 'Data', Headers: ['City', 'Sales'], Rows: [['East', 23]],
            Charts: [
                { ...chart, SourceRange: 'A1:Z1048576' }, { ...chart, CategoryColumnIndex: 15 },
                { ...chart, IncludedSeriesIndices: [9] }, { ...chart, IncludedSeriesIndices: [1, -1] },
                { ...chart, IncludedSeriesIndices: [0] }, { ...chart, SourceRange: 'C1:D2' }, chart,
            ],
        }] }, warnings);
        engine.EvaluateWorkbook(book);
        warnings.push(...FinalizeSynthesizedWorkbook(book, engine));
        expect(warnings).toHaveLength(6);
        expect(book.Worksheets[0].Charts).toHaveLength(1);
        expect(warnings.join(' ')).toMatch(/budget/i);
    });
});
