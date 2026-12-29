import { describe, expect, it, vi } from 'vitest';
import type { SpreadsheetAiFormulaCellRequest } from '../spreadsheet-host-adapter.js';
import { SpreadsheetEngine } from '../spreadsheet-engine.js';

function fixture() {
    const engine = new SpreadsheetEngine();
    const book = engine.CreateEmptyWorkbook('Totals', ['Data', 'Report']);
    const [data, report] = book.Worksheets;
    return { engine, book, data, report };
}

describe('Excel reference validation', () => {
    it.each(['=SUM(MissingTotal,D1#)', '=SUM(@MissingTotal,@D1#)'])('visits every name in %s', Formula => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SEQUENCE(3)' });
        engine.SetCell(book, data.SheetID, 'B2', { Formula });
        expect(() => engine.ExportToXlsxBytes(book)).toThrow(/Data!B2.*MissingTotal/);
    });

    it.each(['D1#', 'D1:D3'])('moves the intersected reference @%s with inserted rows', reference => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SEQUENCE(3)' });
        engine.SetCell(book, data.SheetID, 'B2', { Formula: '=@' + reference });
        expect(data.Cells.B2.ComputedValue).toBe(2);
        engine.InsertRows(book, data.SheetID, 1);
        expect(data.Cells.B3.Formula).toBe(reference.endsWith('#') ? '=@D2#' : '=@D2:D4');
        expect(data.Cells.B3.ComputedValue).toBe(2);
    });

    it.each([['^2', 36], ['%', 0.06]] as const)('intersects a range before applying %s', (suffix, expected) => {
        const { engine, book, data } = fixture();
        for (const row of [1, 2, 3]) engine.SetCell(book, data.SheetID, 'D' + row, { Value: row + 4 });
        engine.SetCell(book, data.SheetID, 'B2', { Formula: '=@D1:D3' + suffix });
        expect(data.Cells.B2.ComputedValue).toBe(expected);
    });

    it.each([true, false])('round-trips chained spills with owned cached children (metadata %s)', metadata => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SEQUENCE(3)' });
        engine.SetCell(book, data.SheetID, 'G1', { Formula: '=D1#' });
        engine.SetCell(book, data.SheetID, 'B2', { Formula: '=SUM(G1#)' });
        const bytes = engine.ExportToXlsxBytes(book, metadata);
        const xml = new TextDecoder().decode(engine.ExtractZipArchive(bytes).get('xl/worksheets/sheet1.xml'));
        expect(xml).toContain('<f t="array" ref="D1:D3">');
        expect(xml).toContain('<f t="array" ref="G1:G3">D1#</f>');
        expect(xml).toContain('<f>SUM(G1#)</f>');
        const cached = engine.ImportFromXlsxBytes(bytes, undefined, { SkipEvaluate: true }).Worksheets[0].Cells;
        expect([cached.D2.ArrayMaster, cached.G3.ArrayMaster]).toEqual(['D1', 'G1']);
        const cells = engine.ImportFromXlsxBytes(bytes).Worksheets[0].Cells;
        expect([cells.D1.ComputedValue, cells.G1.ComputedValue, cells.B2.ComputedValue]).toEqual([1, 1, 6]);
    });

    it('writes a two-dimensional array literal with its evaluated footprint', () => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '={1,2;3,4}' });
        expect(data.Cells.E2.ComputedValue).toBe(4);
        const bytes = engine.ExportToXlsxBytes(book, false);
        const xml = new TextDecoder().decode(engine.ExtractZipArchive(bytes).get('xl/worksheets/sheet1.xml'));
        expect(xml).toContain('<f t="array" ref="D1:E2">');
        const cells = engine.ImportFromXlsxBytes(bytes).Worksheets[0].Cells;
        expect([cells.D1.ComputedValue, cells.E2.ComputedValue]).toEqual([1, 4]);
    });

    it('patches a resized spill when the formula and first result stay unchanged', () => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'A1', { Value: 2 });
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SEQUENCE(A1)' });
        const bytes = engine.ExportToXlsxBytes(book);
        engine.SetCell(book, data.SheetID, 'A1', { Value: 4 });
        const patched = engine.PatchXlsxBytes(bytes, book);
        const xml = new TextDecoder().decode(engine.ExtractZipArchive(patched).get('xl/worksheets/sheet1.xml'));
        expect(xml).toContain('<f t="array" ref="D1:D4">');
        expect(engine.ImportFromXlsxBytes(patched).Worksheets[0].Cells.D4.ComputedValue).toBe(4);
    });

    it('keeps chained spill references valid when a patch shrinks the array to one cell', () => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'A1', { Value: 3 });
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SEQUENCE(A1)' });
        engine.SetCell(book, data.SheetID, 'G1', { Formula: '=D1#' });
        engine.SetCell(book, data.SheetID, 'B2', { Formula: '=SUM(G1#)' });
        const bytes = engine.ExportToXlsxBytes(book);
        engine.SetCell(book, data.SheetID, 'A1', { Value: 1 });
        const patched = engine.PatchXlsxBytes(bytes, book);
        const cells = engine.ImportFromXlsxBytes(patched).Worksheets[0].Cells;
        expect([cells.D1.ComputedValue, cells.G1.ComputedValue, cells.B2.ComputedValue]).toEqual([1, 1, 1]);
        expect([cells.D2, cells.G2]).toEqual([undefined, undefined]);
    });

    it('tracks spilled ranges and takes the intersection on the formula row', () => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'D1', { Formula: '=SEQUENCE(3)' });
        engine.SetCell(book, data.SheetID, 'B2', { Formula: '=SUM(D1#)' });
        engine.SetCell(book, data.SheetID, 'C2', { Formula: '=@D1#' });
        expect(data.Cells.B2.ComputedValue).toBe(6);
        expect(data.Cells.C2.ComputedValue).toBe(2);
        expect(engine.ValidateNamedReferences(book)).toEqual([]);
    });

    it.each(['=SUM(MissingTotal,Table[Amount])', '=SUM(1,2', '=1+', '=A1:'])(
        'reports unparseable syntax in %s with its location', Formula => {
            const { engine, book, data } = fixture();
            engine.SetCell(book, data.SheetID, 'C1', { Formula });
            expect(() => engine.ExportToXlsxBytes(book)).toThrow(/Data!C1.*parse/i);
        }
    );

    it('does not report genuine Excel errors as parser failures', () => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'A1', { Formula: '=IFERROR(#REF!,IFERROR(#DIV/0!,#N/A))' });
        expect(engine.ValidateNamedReferences(book)).toEqual([]);
    });
});

describe('AI context range resolution', () => {
    const viewer = { ID: 'viewer' };
    const evaluate = (requests: SpreadsheetAiFormulaCellRequest[]) => Promise.resolve(requests.map(r => ({ ...r, Value: 'summary' })));

    it('only enumerates the cell map once when counting small AI inputs', () => {
        const { engine, book, data } = fixture();
        for (let i = 1; i <= 100; i++) {
            engine.SetCell(book, data.SheetID, 'A' + i, { Value: i }, false);
            engine.SetCell(book, data.SheetID, 'B' + i, { Formula: '=MJ.AI("Review",A' + i + ',A1:A5)' }, false);
        }
        const ownKeys = vi.fn(Reflect.ownKeys);
        data.Cells = new Proxy<typeof data.Cells>(data.Cells, { ownKeys });
        expect(engine.CountPendingAiFormulaCells(book).PendingOrStaleCount).toBe(100);
        expect(ownKeys).toHaveBeenCalledOnce();
    });

    it('hashes the sparse tail of a million-row named reference on its target sheet', async () => {
        const { engine, book, data, report } = fixture();
        engine.SetCell(book, data.SheetID, 'A1', { Value: 12 }, false);
        engine.SetCell(book, data.SheetID, 'A1000000', { Value: 66 }, false);
        engine.SetNamedRange(book, { Name: 'Revenue', Range: 'A1:A1000000', SheetID: data.SheetID });
        const Formula = '=MJ.AI("Review",Revenue)';
        engine.SetCell(book, report.SheetID, 'B1', { Formula });
        const run = () => engine.EvaluateAiFormulas(book, viewer, null, { AiEvaluator: evaluate });
        expect(await run()).toMatchObject({ EvaluatedCount: 1, TruncatedContextCount: 1 });
        const hash = report.Cells.B1.AiInputHash;
        expect((await run()).CacheHitCount).toBe(1);
        engine.SetCell(book, data.SheetID, 'A1000000', { Value: 77 });
        expect(engine.CountPendingAiFormulaCells(book).PendingOrStaleCount).toBe(1);
        expect(await run()).toMatchObject({ EvaluatedCount: 1, CacheHitCount: 0 });
        expect(report.Cells.B1.AiInputHash).not.toBe(hash);
        data.Cells.A1000000.AccessDenied = true;
        expect((await run()).AccessDeniedCount).toBe(1);
    });

    it.each(['#NUM!', '#CALC!', '1/0', 'MissingTotal', 'A2:A3'])('does not send or cache failed expression %s', async expression => {
        const { engine, book, data } = fixture();
        engine.SetCell(book, data.SheetID, 'A3', { Formula: '=1/0' });
        engine.SetCell(book, data.SheetID, 'A1', { Formula: '=MJ.AI("Review",' + expression + ')' });
        const AiEvaluator = vi.fn(evaluate);
        const result = await engine.EvaluateAiFormulas(book, viewer, null, { AiEvaluator });
        expect(result).toMatchObject({ ErrorCount: 1, EvaluatedCount: 0, CacheHitCount: 0 });
        expect(AiEvaluator).not.toHaveBeenCalled();
        expect(data.Cells.A1.AiInputHash).toBeUndefined();
        expect(engine.CountPendingAiFormulaCells(book).PendingOrStaleCount).toBe(1);
    });
});
