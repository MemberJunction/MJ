import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
    BatchUpdateSpreadsheetCellsInYDoc, PopulateSpreadsheetCrdt, SpreadsheetEngine,
    UpdateSpreadsheetCellInYDoc, UpdateWorksheetStructureInYDoc, type SpreadsheetAiFormulaCellRequest,
} from '../index.js';

const marker = 'ICF-Restricted-Margin-99';
const viewer = { ID: 'viewer' };

async function populatedWorkbook() {
    const engine = new SpreadsheetEngine({
        ExecuteDocumentBlock: async spec => ({
            BlockID: spec.BlockID, Kind: spec.Kind, Mode: 'Live', Success: true,
            Columns: [{ Name: 'Margin', DisplayName: 'Margin' }], Rows: [{ Margin: marker }], TotalRowCount: 1,
        }),
    });
    const book = engine.CreateEmptyWorkbook('Margins');
    const sheet = book.Worksheets[0];
    sheet.LiveTables.push({
        TableID: 'table', AnchorCell: 'A1', Title: 'Margins', Mode: 'Live', SourceType: 'SavedQuery',
    });
    await engine.RefreshLiveTables(book, viewer);
    expect(sheet.Cells.A2.RawValue).toBe(marker);
    return { engine, book, sheet };
}

describe('Sheets live data boundaries', () => {
    it('purges generated, untagged footprint and spill cells before detaching the table', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        delete sheet.Cells.A1.LiveTableID;
        engine.SetCell(book, sheet.SheetID, 'D1', { Value: 'keep' }, false);
        engine.SetCell(book, sheet.SheetID, 'B2', { Value: marker, SpilledFrom: 'A2' }, false);
        expect(Object.keys(engine.CloneWorkbookWithoutViewerScopedData(book).Worksheets[0].Cells)).toEqual(['D1']);
        engine.RemoveLiveTable(book, sheet.SheetID, 'table');
        expect(sheet.LiveTables).toHaveLength(0);
        expect(Object.keys(sheet.Cells)).toEqual(['D1']);
        expect(engine.SerializeWorkbook(book)).not.toContain(marker);
    });

    it('refreshes the survivor when the in-flight and a queued table are deleted', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        const execute = vi.spyOn(engine.GetHostAdapter()!, 'ExecuteDocumentBlock');
        const first = sheet.LiveTables[0];
        sheet.LiveTables.push({ ...first, TableID: 'second', AnchorCell: 'F1' }, { ...first, TableID: 'third', AnchorCell: 'K1' });
        const pending = engine.RefreshLiveTables(book, viewer);
        engine.RemoveLiveTable(book, sheet.SheetID, first.TableID);
        engine.RemoveLiveTable(book, sheet.SheetID, 'third');
        const results = await pending;
        expect(execute.mock.calls.map(([spec]) => spec.BlockID)).toEqual([first.TableID, 'second']);
        expect(Object.keys(results)).toEqual(['second']);
        expect(sheet.Cells.F2.RawValue).toBe(marker);
        expect(sheet.Cells.A2).toBeUndefined();
        expect(sheet.Cells.K2).toBeUndefined();
    });

    it('ignores a late provider response after the user deletes the table', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        const pending = engine.RefreshLiveTables(book, viewer);
        engine.RemoveLiveTable(book, sheet.SheetID, 'table');
        await pending;
        expect(sheet.Cells).toEqual({});
        expect(engine.SerializeWorkbook(book)).not.toContain(marker);
    });

    it('discards an AI response after its input table is deleted', async () => {
        const { engine, book, sheet } = await populatedWorkbook();

        engine.SetCell(book, sheet.SheetID, 'D1', {
            Formula: '=MJ.AI("describe",A2)',
        });

        await engine.EvaluateAiFormulas(book, viewer, null, {
            AiEvaluator: async requests => {
                engine.RemoveLiveTable(book, sheet.SheetID, 'table');
                return requests.map(r => ({ ...r, Value: marker }));
            },
        });

        expect(engine.SerializeWorkbook(book)).not.toContain(marker);
        const doc = new Y.Doc();
        PopulateSpreadsheetCrdt(doc, JSON.stringify(book));
        expect(new TextDecoder().decode(Y.encodeStateAsUpdate(doc))).not.toContain(marker);
        doc.destroy();
    });

    it.each(['source', 'value', 'formula', 'hash'])('refuses stale AI results after a %s change', async change => {
        const { engine, book, sheet } = await populatedWorkbook();
        engine.SetCell(book, sheet.SheetID, 'D1', { Formula: '=MJ.AI("describe",A2)' });
        const result = await engine.EvaluateAiFormulas(book, viewer, null, {
            AiEvaluator: async requests => {
                if (change === 'source') sheet.LiveTables[0].QueryName = 'different';
                if (change === 'value') engine.SetCell(book, sheet.SheetID, 'A2', { Value: 22 });
                if (change === 'formula') engine.SetCell(book, sheet.SheetID, 'D1', { Formula: '=MJ.AI("other",A2)' });
                return requests.map(r => ({ ...r, InputHash: change === 'hash' ? 'bad' : r.InputHash, Value: 'late' }));
            },
        });
        expect(result.EvaluatedCount).toBe(0);
        expect(sheet.Cells.D1.ComputedValue).not.toBe('late');
    });

    it('invalidates a disappearing row, its spill graph and cross-sheet AI cache before Yjs undo', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        let values = ['public', 'private'];
        engine.SetHostAdapter({ ExecuteDocumentBlock: async spec => ({
            BlockID: spec.BlockID, Kind: spec.Kind, Mode: 'Live', Success: true, TotalRowCount: values.length,
            Columns: [{ Name: 'Margin', DisplayName: 'Margin' }], Rows: values.map(Margin => ({ Margin })),
        }) });
        await engine.RefreshLiveTables(book, viewer);
        const other = engine.CreateEmptyWorksheet('other', 'Summary');
        book.Worksheets.push(other);
        engine.SetCell(book, sheet.SheetID, 'D1', { Formula: '=MJ.AI("summary",A3)' });
        engine.SetCell(book, sheet.SheetID, 'F1', { Formula: '=SORT(A2:A3)' });
        engine.SetCell(book, other.SheetID, 'A1', { Formula: `=MJ.AI("summary",'${sheet.Name}'!F2)` });
        expect(sheet.Cells.F2.SpilledFrom).toBe('F1');
        await engine.EvaluateAiFormulas(book, viewer, null, {
            AiEvaluator: async requests => requests.map(r => ({ ...r, Value: marker })),
        });
        expect(other.Cells.A1.ComputedValue).toBe(marker);
        expect(sheet.Cells.D1.ComputedValue).toBe(marker);
        const doc = new Y.Doc();
        const frames: string[] = [];
        doc.on('update', (bytes: Uint8Array) => frames.push(new TextDecoder().decode(bytes)));
        PopulateSpreadsheetCrdt(doc, JSON.stringify(book));
        values = ['public'];
        await engine.RefreshLiveTables(book, viewer);
        for (const cell of [sheet.Cells.D1, other.Cells.A1]) {
            expect(cell.AiInputHash).toBeUndefined();
            expect(cell.ComputedValue).toBe('#AI_PENDING');
            expect(cell.LiveDependent).toBe(true);
        }
        expect(engine.SerializeWorkbook(book)).not.toContain(marker);
        for (const ws of book.Worksheets) {
            BatchUpdateSpreadsheetCellsInYDoc(doc, ws.SheetID, Object.values(ws.Cells), [], book, true);
        }
        const undo = new Y.UndoManager([doc.getMap('sheetCellsByCoord'), doc.getText('content')], {
            trackedOrigins: new Set(['local']),
        });
        engine.SetCell(book, sheet.SheetID, 'D1', { Value: 'manual correction' });
        UpdateSpreadsheetCellInYDoc(doc, sheet.SheetID, sheet.Cells.D1, book, true);
        expect(undo.undo()).toBeTruthy();
        expect(JSON.stringify(doc.getMap('sheetCellsByCoord').toJSON())).not.toContain(marker);
        expect(doc.getText('content').toString()).not.toContain(marker);
        expect(frames.join('')).not.toContain(marker);
        undo.destroy();
        doc.destroy();
    });

    it('keeps viewer execution metadata out of workbook, structure, content and wire updates', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        Object.assign(sheet.LiveTables[0], { AccessDenied: true, LastError: marker, LastRenderedRange: marker });
        const doc = new Y.Doc();
        PopulateSpreadsheetCrdt(doc, JSON.stringify(book));
        UpdateWorksheetStructureInYDoc(doc, sheet, book, true);
        for (const serialized of [engine.SerializeWorkbook(book), JSON.stringify(doc.getMap('worksheetsById').toJSON()),
            doc.getText('content').toString(), new TextDecoder().decode(Y.encodeStateAsUpdate(doc))]) {
            expect(serialized).not.toMatch(/LastError|LastRenderedRange|LastRowCount|LastColumnCount|LastRefreshedAt|AccessDenied/);
            expect(serialized).not.toContain(marker);
        }
        doc.destroy();
    });

    it.each(['static', 'lock'])('rejects a move onto a %s cell below the destination before changing ownership', async conflict => {
        const { engine, book, sheet } = await populatedWorkbook();
        const table = sheet.LiveTables[0];
        if (conflict === 'static') {
            engine.SetCell(book, sheet.SheetID, 'D1', { Value: 'keep' });
            engine.SetCell(book, sheet.SheetID, 'D2', { Formula: '=1+2' });
        } else {
            sheet.ProtectedRanges = [{ RangeID: 'locked', LockedByUserID: 'another', Range: 'D2' }];
        }
        const before = JSON.stringify(book);
        await expect(engine.RefreshLiveTables(book, viewer, null, {
            Replacement: { Sheet: sheet, Previous: table, Proposed: { ...table, AnchorCell: 'D1' } },
        })).rejects.toThrow(conflict === 'static' ? /overwrite/ : /protected/);
        expect(JSON.stringify(book)).toBe(before);
        expect(sheet.Cells.A2.RawValue).toBe(marker);
        engine.RemoveLiveTable(book, sheet.SheetID, table.TableID);
        if (conflict === 'static') {
            expect(sheet.Cells.D1.RawValue).toBe('keep');
            expect(sheet.Cells.D2.ComputedValue).toBe(3);
        }
    });

    it.each([{ Note: 'Memo' }, { Style: { Italic: true } }, { Note: 'Memo', Style: { Italic: true } }])(
        'protects an otherwise empty destination with authored %j through move and detach', async metadata => {
            const { engine, book, sheet } = await populatedWorkbook();
            const previous = sheet.LiveTables[0];
            engine.SetCell(book, sheet.SheetID, 'D2', metadata);
            const before = JSON.stringify(book);
            await expect(engine.RefreshLiveTables(book, viewer, null, {
                Replacement: { Sheet: sheet, Previous: previous, Proposed: { ...previous, AnchorCell: 'D1' } },
            })).rejects.toThrow(/overwrite cell D2/);
            expect(JSON.stringify(book)).toBe(before);
            engine.RemoveLiveTable(book, sheet.SheetID, previous.TableID);
            expect(sheet.Cells.D2).toMatchObject(metadata);
        });

    it('stages generated cells at a distant virtual anchor, including calculated columns', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        const previous = sheet.LiveTables[0];
        const proposed = { ...previous, AnchorCell: 'A10001', CalculatedColumns: [{ Header: 'Index', FormulaTemplate: '={ROW}' }] };
        await engine.RefreshLiveTables(book, viewer, null, { Replacement: { Sheet: sheet, Previous: previous, Proposed: proposed } });
        expect(sheet.Cells.A2).toBeUndefined();
        expect(sheet.Cells.A10002.RawValue).toBe(marker);
        expect(sheet.Cells.B10002.ComputedValue).toBe(10002);
        expect(sheet.Cells.B10002.RowID).toContain('-vrow-');
        expect(engine.SerializeWorkbook(book)).not.toContain(marker);
    });

    it('invalidates cached answers on a dependent sheet before table removal', async () => {
        const { engine, book, sheet } = await populatedWorkbook();
        const other = engine.CreateEmptyWorksheet('summary', 'Summary');
        book.Worksheets.push(other);
        const answer = engine.SetCell(book, other.SheetID, 'A1', { Formula: `=MJ.AI("describe",'${sheet.Name}'!A2)` });
        answer.ComputedValue = answer.DisplayValue = marker;
        answer.AiInputHash = 'cache';
        engine.RemoveLiveTable(book, sheet.SheetID, 'table');
        expect(answer.AiInputHash).toBeUndefined();
        expect(engine.SerializeWorkbook(book)).not.toContain(marker);
    });

    it.each(['QUERY("Sales")', 'VIEW("Orders")', 'IMPORTRANGE("other","A1")'])(
        'keeps live values, %s spills and dependent AI answers out of every Yjs update', async formula => {
            const { engine, book, sheet } = await populatedWorkbook();
            const set = (address: string, input: Parameters<SpreadsheetEngine['SetCell']>[3]) => {
                const cell = engine.SetCell(book, sheet.SheetID, address, input, false);
                cell.ComputedValue = cell.DisplayValue = marker;
            };
            set('C1', { Formula: '=MJ.' + formula });
            set('C2', { SpilledFrom: 'C1', Value: marker });
            set('D1', { Formula: '=MJ.AI("describe",C2)' });
            expect(engine.SerializeWorkbook(book)).not.toContain(marker);
            const doc = new Y.Doc();
            const frames: string[] = [];
            doc.on('update', (bytes: Uint8Array) => frames.push(new TextDecoder().decode(bytes)));
            PopulateSpreadsheetCrdt(doc, JSON.stringify(book));
            UpdateSpreadsheetCellInYDoc(doc, sheet.SheetID, sheet.Cells.D1, undefined, true);
            UpdateSpreadsheetCellInYDoc(doc, sheet.SheetID, sheet.Cells.A2, book, true);
            BatchUpdateSpreadsheetCellsInYDoc(doc, sheet.SheetID, Object.values(sheet.Cells), [], book, true);
            BatchUpdateSpreadsheetCellsInYDoc(doc, sheet.SheetID, Object.values(sheet.Cells), [], undefined, true);
            expect(JSON.stringify(doc.getMap('sheetCellsByCoord').toJSON())).not.toContain(marker);
            expect(doc.getText('content').toString()).not.toContain(marker);
            expect(new TextDecoder().decode(Y.encodeStateAsUpdate(doc))).not.toContain(marker);
            expect(frames.join('')).not.toContain(marker);
            doc.destroy();
        });
});

describe('MJ.AI context', () => {
    it('uses sparse coordinates for million-row inputs, including denied values beyond the prompt', () => {
        const engine = new SpreadsheetEngine();
        const book = engine.CreateEmptyWorkbook();
        const sheet = book.Worksheets[0];
        const formula = '=MJ.AI("summary",A1:Z1048576)';
        engine.SetCell(book, sheet.SheetID, 'AA1', { Formula: formula }, false);
        engine.SetCell(book, sheet.SheetID, 'Z1048576', { Value: marker }, false);
        let reads = 0;
        sheet.Cells = new Proxy(sheet.Cells, { get(target, property: string) {
            if (++reads > 100) throw new Error('Unexpected dense lookup');
            return target[property];
        } });
        const context = () => engine.ComputeAiFormulaContextAndHash(book, sheet, engine.ParseMjAiFormula(formula)!);
        const first = context();
        expect(first).toMatchObject({ TotalReferencedCells: 27262976, IncludedCells: 500, ContextTruncated: true, OverBudget: false });
        expect(first.ContextValuesJSON).not.toContain(marker);
        expect(engine.CountPendingAiFormulaCells(book).PendingOrStaleCount).toBe(1);
        sheet.Cells.Z1048576.ComputedValue = 'edited';
        expect(context().InputHash).not.toBe(first.InputHash);
        sheet.Cells.Z1048576.AccessDenied = true;
        expect(context().AccessDenied).toBe(true);
    });

    it('bounds the prompt, hashes the tail across saves, and checks denied cells beyond 500', async () => {
        const engine = new SpreadsheetEngine();
        const book = engine.CreateEmptyWorkbook();
        const sheet = book.Worksheets[0];
        const formula = '=MJ.AI("describe", A1:A501)';
        engine.SetCell(book, sheet.SheetID, 'A501', { Value: 'old' }, false);
        engine.SetCell(book, sheet.SheetID, 'B1', { Formula: formula });
        const context = () => engine.ComputeAiFormulaContextAndHash(book, sheet, engine.ParseMjAiFormula(formula)!);
        const before = context();
        const counts = { ContextTruncated: true, TotalReferencedCells: 501, IncludedCells: 500 };
        expect(before).toMatchObject(counts);
        expect(JSON.parse(before.ContextValuesJSON)).toMatchObject(counts);
        expect(before.ContextValuesJSON).not.toContain('old');
        const evaluate = vi.fn(async (requests: SpreadsheetAiFormulaCellRequest[]) =>
            requests.map(r => ({ ...r, Value: 'summary' })));
        await engine.EvaluateAiFormulas(book, viewer, null, { AiEvaluator: evaluate });
        expect(engine.CountPendingAiFormulaCells(book).PendingOrStaleCount).toBe(0);
        engine.SetCell(book, sheet.SheetID, 'A501', { Value: 'edited' });
        expect(context().InputHash).not.toBe(before.InputHash);
        const reopened = engine.ParseWorkbook(engine.SerializeWorkbook(book));
        for (const wb of [book, reopened]) {
            expect(engine.CountPendingAiFormulaCells(wb).PendingOrStaleCount).toBe(1);
            expect((await engine.EvaluateAiFormulas(wb, viewer, null, { AiEvaluator: evaluate })).CacheHitCount).toBe(0);
        }
        engine.SetCell(book, sheet.SheetID, 'A501', { Value: '#MJ_ACCESS_DENIED!' });
        expect(context().AccessDenied).toBe(true);
        expect((await engine.EvaluateAiFormulas(book, viewer, null, { AiEvaluator: evaluate })).AccessDeniedCount).toBe(1);
        expect(evaluate).toHaveBeenCalledTimes(3);
    });
});
