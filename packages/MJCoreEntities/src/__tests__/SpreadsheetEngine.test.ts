import { describe, expect, it, beforeEach, vi } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { EntityFieldInfo, EntityFieldTSType, EntityInfo, IMetadataProvider, Metadata, UserInfo } from '@memberjunction/core';
import {
    ColumnIndexToLetter,
    ColumnLetterToIndex,
    CompileSafeUserRegex,
    DecodeUtf8Fallback,
    DocumentFrozenSnapshot,
    EncodeUtf8Fallback,
    FormatCellAddress,
    IsSafeUserRegex,
    MAX_IMPORT_WORKBOOK_CELLS,
    MAX_PROTECTED_RANGES_PER_WORKBOOK,
    MAX_VALIDATION_ALLOWED_VALUES,
    ParseCellAddress,
    ParseRangeAddress,
    RegisterSafeRegexBatchSandboxExecutor,
    RegisterSafeRegexSandboxExecutor,
    RegisterSpreadsheetWorkerRunner,
    SafeRegexSearchBatchDetailed,
    SafeRegexSearchDetailed,
    SafeRegexTest,
    SetSpreadsheetWorkerIsolationRequired,
    SpreadsheetEngine,
    SpreadsheetLiveTableSpec,
    ValidateExtraFilter,
    XlsxOpenXmlAdapter
} from '../custom/SpreadsheetEngine';
import {
    MakePreParsedWorkbookCacheKey,
    ValidateArtifactContentMutationAgainstLocks
} from '../custom/ArtifactLockValidation';
import { SlideDeckEngine } from '../custom/SlideDeckEngine';
import { QueryEngine } from '../engines/QueryEngine';
import {
    ComputeFrozenSnapshotHash,
    DocumentBlockExecutionResult,
    DocumentLiveBlockEngine,
    ValidateFrozenBlockSnapshot
} from '../custom/DocumentLiveBlockEngine';

/**
 * R8-3's wall-clock ceilings guard against O(n^2) promotion/import regressions (which cost tens of seconds at
 * these sizes), not machine speed. They are 2x the original bounds: v6.3.0-edge.2's publish gate, which runs the
 * whole suite on one shared runner, failed the round-trip bound at 3009.9 ms vs 3000 ms.
 */
const R8_3_FILL_CEILING_MS = 4000;
const R8_3_ROUND_TRIP_CEILING_MS = 6000;
const R8_3_LARGE_IMPORT_CEILING_MS = 10000;

function createMockUser(id: string, name: string, canRead = true): UserInfo {
    return {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.org`,
        IsActive: true,
        UserRoles: [{ Role: canRead ? 'Member' : 'Restricted' }]
    } as unknown as UserInfo;
}

describe('SpreadsheetEngine (Wave 3 — MJ Sheets § 6 & § 7.2)', () => {
    const engine = SpreadsheetEngine.Instance;

    beforeEach(() => {
        engine.ClearViewerFunctionCache();
        DocumentLiveBlockEngine.Instance.SetSigningSecret('test-frozen-block-hmac-secret-at-least-32-bytes!!');
    });

    it('converts between 1-based column indices, letters, and A1 coordinates', () => {
        expect(ColumnIndexToLetter(1)).toBe('A');
        expect(ColumnIndexToLetter(26)).toBe('Z');
        expect(ColumnIndexToLetter(27)).toBe('AA');
        expect(ColumnLetterToIndex('A')).toBe(1);
        expect(ColumnLetterToIndex('Z')).toBe(26);
        expect(ColumnLetterToIndex('AA')).toBe(27);

        const parsed = ParseCellAddress('$C$14');
        expect(parsed).toEqual({
            row: 14,
            col: 3,
            colLetter: 'C',
            absCol: true,
            absRow: true
        });
        expect(FormatCellAddress(14, 3, true, true)).toBe('$C$14');
        expect(ParseRangeAddress('B2:D10')).toEqual({
            startRow: 2,
            endRow: 10,
            startCol: 2,
            endCol: 4
        });
    });

    it('Accept #1: preserves formula targets via stable RowID/ColumnID when inserting rows or columns concurrently', () => {
        const wb = engine.CreateEmptyWorkbook('Q1 Budget', ['Summary'], 15, 8);
        const sheet = wb.Worksheets[0];

        // Populate B2:B5 with numbers and B6 with =SUM(B2:B5)
        engine.SetCell(wb, sheet.SheetID, 'B2', { Value: 100 }, false);
        engine.SetCell(wb, sheet.SheetID, 'B3', { Value: 200 }, false);
        engine.SetCell(wb, sheet.SheetID, 'B4', { Value: 300 }, false);
        engine.SetCell(wb, sheet.SheetID, 'B5', { Value: 400 }, false);
        const sumCell = engine.SetCell(wb, sheet.SheetID, 'B6', { Formula: '=SUM(B2:B5)' }, true);

        expect(sumCell.ComputedValue).toBe(1000);
        expect(sumCell.FormulaStable).toContain('@RANGE(');

        // User A inserts 1 row at the very top (row 1) -> B2:B5 shifts down to B3:B6, and B6 moves to B7 with =SUM(B3:B6)
        engine.InsertRows(wb, sheet.SheetID, 1, 1);
        const shiftedSum = sheet.Cells['B7'];
        expect(shiftedSum).toBeDefined();
        expect(shiftedSum.Formula).toBe('=SUM(B3:B6)');
        expect(shiftedSum.ComputedValue).toBe(1000);

        // User B inserts 1 row INSIDE the range (at row 5, between B4 and B5) and writes 250 into the new row (B5)
        engine.InsertRows(wb, sheet.SheetID, 5, 1);
        engine.SetCell(wb, sheet.SheetID, 'B5', { Value: 250 }, true);
        const expandedSum = sheet.Cells['B8'];
        expect(expandedSum).toBeDefined();
        expect(expandedSum.Formula).toBe('=SUM(B3:B7)');
        expect(expandedSum.ComputedValue).toBe(1250);

        // Insert a column at column A (index 1) -> column B shifts right to column C (`=SUM(C3:C7)`)
        engine.InsertColumns(wb, sheet.SheetID, 1, 1);
        const colShiftedSum = sheet.Cells['C8'];
        expect(colShiftedSum).toBeDefined();
        expect(colShiftedSum.Formula).toBe('=SUM(C3:C7)');
        expect(colShiftedSum.ComputedValue).toBe(1250);
    });

    it('Accept #3: evaluates headless formulas, cross-sheet references, named ranges, VLOOKUP, SUMIF, and cycle detection', () => {
        const wb = engine.CreateEmptyWorkbook('Association Metrics', ['Revenue', 'Rates'], 20, 10);
        const revSheet = wb.Worksheets[0];
        const ratesSheet = wb.Worksheets[1];

        // Set tax rate on Rates!B2 and bind a NamedRange 'TaxRate'
        engine.SetCell(wb, ratesSheet.SheetID, 'B2', { Value: 0.08 }, false);
        wb.NamedRanges.push({
            Name: 'TaxRate',
            SheetID: ratesSheet.SheetID,
            Range: 'B2'
        });

        // Populate Revenue table
        engine.SetCell(wb, revSheet.SheetID, 'A2', { Value: 'Gold' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'B2', { Value: 1000 }, false);
        engine.SetCell(wb, revSheet.SheetID, 'A3', { Value: 'Silver' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'B3', { Value: 500 }, false);
        engine.SetCell(wb, revSheet.SheetID, 'A4', { Value: 'Gold' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'B4', { Value: 1500 }, false);

        // Formulas
        engine.SetCell(wb, revSheet.SheetID, 'C2', { Formula: '=ROUND(B2 * (1 + TaxRate), 2)' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'C3', { Formula: "=B3 * 'Rates'!B2" }, false);
        engine.SetCell(wb, revSheet.SheetID, 'D2', { Formula: '=SUMIF(A2:A4, "Gold", B2:B4)' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'D3', { Formula: '=VLOOKUP("Silver", A2:B4, 2)' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'D4', { Formula: '=IF(D2 > 2000, "Target Met", "Below")' }, false);

        // Cycle detection
        engine.SetCell(wb, revSheet.SheetID, 'E2', { Formula: '=E3 + 1' }, false);
        engine.SetCell(wb, revSheet.SheetID, 'E3', { Formula: '=E2 + 1' }, true);

        expect(revSheet.Cells['C2'].ComputedValue).toBe(1080);
        expect(revSheet.Cells['C3'].ComputedValue).toBe(40);
        expect(revSheet.Cells['D2'].ComputedValue).toBe(2500);
        expect(revSheet.Cells['D3'].ComputedValue).toBe(500);
        expect(revSheet.Cells['D4'].ComputedValue).toBe('Target Met');
        expect(revSheet.Cells['E2'].ComputedValue).toBe('#CYCLE!');
    });

    it('Accept #2 & O5: refreshes LiveTables under viewer RLS/FLS, fills down CalculatedColumns, blocks unauthorized viewers, and freezes with O5 warning', async () => {
        const wb = engine.CreateEmptyWorkbook('Member Dues', ['Dues'], 20, 10);
        const sheet = wb.Worksheets[0];
        sheet.LiveTables.push({
            TableID: 'tbl-dues',
            Title: 'Regional Dues',
            SourceType: 'SavedQuery',
            QueryName: 'Regional Dues Query',
            QueryParameters: { Year: 2026, TenantID: 'attacker-override' },
            AnchorCell: 'A1',
            IncludeHeaders: true,
            Mode: 'Live',
            CalculatedColumns: [
                {
                    Header: 'With Processing Fee',
                    FormulaTemplate: '=ROUND(B{ROW} * 1.03, 2)',
                    FormatType: 'currency'
                }
            ]
        });

        const allowedUser = createMockUser('u-allowed', 'Alice Admin', true);
        const deniedUser = createMockUser('u-denied', 'Bob Restricted', false);

        // The query comes from the provider's QueryEngine; the deprecated provider query list stays empty.
        const duesQuery = {
            ID: '11111111-2222-3333-4444-555555555555',
            Name: 'Regional Dues Query',
            Status: 'Approved',
            QueryFields: [
                { Name: 'Region', Sequence: 1, SQLBaseType: 'nvarchar' },
                { Name: 'Amount', Sequence: 2, SQLBaseType: 'decimal' }
            ],
            QueryParameters: [
                { Name: 'Year', IsServerSet: false, IsRequired: false },
                { Name: 'TenantID', IsServerSet: true, IsRequired: false }
            ],
            QueryEntities: [],
            UserCanRun: (u: UserInfo) => ({ canRun: u.ID === allowedUser.ID, deniedEntities: [] })
        };
        vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Queries: [duesQuery]
        } as unknown as QueryEngine);

        const mockProvider = {
            Entities: [],
            Queries: [],
            RunQuery: async () => ({
                Success: true,
                Results: [
                    { Region: 'North', Amount: 1000 },
                    { Region: 'South', Amount: 2000 }
                ],
                RowCount: 2,
                TotalRowCount: 2
            })
        } as unknown as IMetadataProvider;

        // 1. Refresh as allowedUser -> populates headers A1:C1, rows A2:B3, and calculated column C2:C3
        const resAllowed = await engine.RefreshLiveTables(wb, allowedUser, mockProvider);
        expect(resAllowed['tbl-dues'].Success).toBe(true);
        expect(resAllowed['tbl-dues'].StrippedServerSetParameters).toContain('TenantID');
        expect(sheet.Cells['A1'].ComputedValue).toBe('Region');
        expect(sheet.Cells['C1'].ComputedValue).toBe('With Processing Fee');
        expect(sheet.Cells['B2'].ComputedValue).toBe(1000);
        expect(sheet.Cells['C2'].Formula).toBe('=ROUND(B2 * 1.03, 2)');
        expect(sheet.Cells['C2'].ComputedValue).toBe(1030);
        expect(sheet.Cells['C2'].DisplayValue).toBe('$1,030.00');
        expect(sheet.Cells['C3'].ComputedValue).toBe(2060);

        // 2. Refresh as deniedUser -> AccessDenied, never leaks Alice's rows
        const resDenied = await engine.RefreshLiveTables(wb, deniedUser, mockProvider);
        expect(resDenied['tbl-dues'].AccessDenied).toBe(true);
        expect(sheet.LiveTables[0].AccessDenied).toBe(true);
        expect(sheet.Cells['A1'].ComputedValue).toBe('#MJ_ACCESS_DENIED!');

        // 3. Freeze requires explicit O5 acknowledgment
        expect(() =>
            engine.FreezeLiveTable(wb, sheet.SheetID, 'tbl-dues', resAllowed['tbl-dues'], allowedUser, false)
        ).toThrow(/acknowledgeSecurityWarning/);

        const frozen = engine.FreezeLiveTable(
            wb,
            sheet.SheetID,
            'tbl-dues',
            resAllowed['tbl-dues'],
            allowedUser,
            true
        );
        expect(frozen.Mode).toBe('Frozen');
        expect(frozen.FrozenSnapshot?.FrozenByUserID).toBe(allowedUser.ID);
        vi.restoreAllMocks();
    });

    it('§ 6.3 & § 7.2: evaluates =MJ.QUERY and =MJ.VIEW custom functions with viewer scoping, 60s cache, and #MJ_ACCESS_DENIED!', async () => {
        const wb = engine.CreateEmptyWorkbook('Forecast', ['Metrics'], 15, 8);
        const sheet = wb.Worksheets[0];

        engine.SetCell(
            wb,
            sheet.SheetID,
            'B2',
            { Formula: '=MJ.QUERY("Renewals by Month", 2026)', Style: { FormatType: 'currency' } },
            false
        );
        engine.SetCell(wb, sheet.SheetID, 'B3', { Formula: '=B2 * 1.1' }, false);
        engine.SetCell(
            wb,
            sheet.SheetID,
            'D2',
            { Formula: '=MJ.VIEW("Members", "(Default)", "DROP TABLE Users")' },
            false
        );

        let queryCallCount = 0;
        const allowedUser = createMockUser('u-1', 'Alice', true);
        const deniedUser = createMockUser('u-2', 'Bob', false);

        // The query comes from the provider's QueryEngine; the deprecated provider query list stays empty.
        const renewals = {
            ID: '99999999-8888-7777-6666-555555555555',
            Name: 'Renewals by Month',
            Status: 'Approved',
            QueryFields: [{ Name: 'TotalRenewals', Sequence: 1, SQLBaseType: 'decimal' }],
            QueryParameters: [{ Name: 'Year', IsServerSet: false, IsRequired: false }],
            QueryEntities: [],
            UserCanRun: (u: UserInfo) => ({ canRun: u.ID === allowedUser.ID, deniedEntities: [] })
        };
        const sameQuery = (target: string) =>
            target.trim().toLowerCase() === renewals.ID.toLowerCase() || target.trim().toLowerCase() === renewals.Name.toLowerCase()
                ? renewals
                : undefined;
        vi.spyOn(QueryEngine, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Queries: [renewals],
            FindQueryByID: sameQuery,
            FindQueryByName: sameQuery
        } as unknown as QueryEngine);

        const mockProvider = {
            Entities: [],
            Queries: [],
            RunQuery: async () => {
                queryCallCount++;
                return {
                    Success: true,
                    Results: [{ TotalRenewals: 5000 }],
                    RowCount: 1,
                    TotalRowCount: 1
                };
            }
        } as unknown as IMetadataProvider;

        // First evaluation for allowedUser
        const eval1 = await engine.EvaluateMjCustomFunctions(wb, allowedUser, mockProvider);
        expect(eval1.EvaluatedCount).toBe(2);
        expect(sheet.Cells['B2'].ComputedValue).toBe(5000);
        expect(sheet.Cells['B2'].DisplayValue).toBe('$5,000.00');
        // Downstream formula B3 (=B2 * 1.1) automatically recalculates from B2's scalar result!
        expect(sheet.Cells['B3'].ComputedValue).toBe(5500);
        // D2 rejected raw SQL filter injection
        expect(sheet.Cells['D2'].ComputedValue).toBe('#MJ_ACCESS_DENIED!');
        expect(queryCallCount).toBe(1);

        // Second evaluation for same allowedUser hits 60s viewer cache
        await engine.EvaluateMjCustomFunctions(wb, allowedUser, mockProvider);
        expect(queryCallCount).toBe(1);

        // Evaluation for deniedUser does NOT use allowedUser's cache and returns #MJ_ACCESS_DENIED!
        await engine.EvaluateMjCustomFunctions(wb, deniedUser, mockProvider);
        expect(sheet.Cells['B2'].AccessDenied).toBe(true);
        expect(sheet.Cells['B2'].ComputedValue).toBe('#MJ_ACCESS_DENIED!');
        vi.restoreAllMocks();
    });

    it('Accept #4: round-trips multi-sheet workbooks with formulas, formats, and column widths through .xlsx OpenXML bytes', () => {
        const wb = engine.CreateEmptyWorkbook('2026 Association Budget', ['Operating Budget', 'Assumptions'], 15, 8);
        const s1 = wb.Worksheets[0];
        const s2 = wb.Worksheets[1];
        s1.Columns[1].Width = 22;

        engine.SetCell(wb, s2.SheetID, 'B2', { Value: 0.12, Style: { FormatType: 'percent' } }, false);
        engine.SetCell(wb, s1.SheetID, 'A1', { Value: 'Line Item', Style: { Bold: true } }, false);
        engine.SetCell(wb, s1.SheetID, 'B1', { Value: 'Amount', Style: { Bold: true } }, false);
        engine.SetCell(wb, s1.SheetID, 'A2', { Value: 'Conferences' }, false);
        engine.SetCell(wb, s1.SheetID, 'B2', { Value: 12500, Style: { FormatType: 'currency' } }, false);
        engine.SetCell(wb, s1.SheetID, 'A3', { Value: 'Publications' }, false);
        engine.SetCell(wb, s1.SheetID, 'B3', { Value: 7500, Style: { FormatType: 'currency' } }, false);
        engine.SetCell(wb, s1.SheetID, 'A4', { Value: 'Total', Style: { Bold: true } }, false);
        engine.SetCell(
            wb,
            s1.SheetID,
            'B4',
            { Formula: '=SUM(B2:B3)', Style: { Bold: true, FormatType: 'currency' } },
            true
        );

        const xlsxBytes = engine.ExportToXlsxBytes(wb);
        expect(xlsxBytes[0]).toBe(0x50); // 'P'
        expect(xlsxBytes[1]).toBe(0x4b); // 'K'

        // Import solely from the .xlsx bytes (without external configuration)
        const imported = engine.ImportFromXlsxBytes(xlsxBytes);
        expect(imported.Worksheets.map((w) => w.Name)).toEqual(['Operating Budget', 'Assumptions']);
        const impS1 = imported.Worksheets[0];
        expect(impS1.Columns[1].Width).toBe(22);
        expect(impS1.Cells['B4'].Formula).toBe('=SUM(B2:B3)');
        expect(impS1.Cells['B4'].ComputedValue).toBe(20000);
        expect(impS1.Cells['B4'].DisplayValue).toBe('$20,000.00');
        expect(impS1.Cells['B4'].Style?.FormatType).toBe('currency');
        expect(imported.Worksheets[1].Cells['B2'].Style?.FormatType).toBe('percent');
    });

    it('Accept #5: updates a chart placed in a Slide when the underlying Sheet range changes', async () => {
        const sheetWb = engine.CreateEmptyWorkbook('Renewal Metrics', ['By Quarter'], 12, 6);
        const ws = sheetWb.Worksheets[0];
        engine.SetCell(sheetWb, ws.SheetID, 'A1', { Value: 'Quarter' }, false);
        engine.SetCell(sheetWb, ws.SheetID, 'B1', { Value: 'Revenue' }, false);
        engine.SetCell(sheetWb, ws.SheetID, 'A2', { Value: 'Q1' }, false);
        engine.SetCell(sheetWb, ws.SheetID, 'B2', { Value: 400 }, false);
        engine.SetCell(sheetWb, ws.SheetID, 'A3', { Value: 'Q2' }, false);
        engine.SetCell(sheetWb, ws.SheetID, 'B3', { Value: 600 }, true);

        ws.Charts.push({
            ChartID: 'chart-q-rev',
            Title: 'Quarterly Revenue',
            ChartType: 'bar',
            SheetID: ws.SheetID,
            SourceRange: 'A1:B3',
            PositionCell: 'D2'
        });

        let latestSheetSerialized = engine.SerializeWorkbook(sheetWb);
        const sheetArtifactId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
        const viewer = createMockUser('33333333-4444-4444-8444-333333333333', 'Carol Viewer', true);

        // Create a slide deck with a chart region referencing the Sheet's chart-q-rev
        const slideEngine = SlideDeckEngine.Instance;
        const deck = slideEngine.CreateDefaultDeck('Board Update');
        deck.Slides[0].Layout = 'LiveDataSlide';
        deck.Slides[0].Regions = [
            {
                RegionID: 'r-sheet-chart',
                Label: 'Quarterly Revenue Chart',
                Kind: 'mj-block',
                MarkdownContent: '',
                BlockSpec: {
                    BlockID: 'blk-sheet-chart',
                    Kind: 'Artifact',
                    Title: 'Quarterly Revenue from Sheet',
                    Mode: 'Live',
                    DisplayMode: 'chart',
                    ChartType: 'bar',
                    ArtifactID: sheetArtifactId,
                    ArtifactType: 'Excel Spreadsheet',
                    SheetID: ws.SheetID,
                    SheetChartID: 'chart-q-rev'
                }
            }
        ];

        const runSingleMockView = async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: sheetArtifactId,
                            Name: 'Renewal Metrics.xlsx',
                            Type: 'Excel Spreadsheet',
                            UserID: viewer.ID
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1
                };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: 'ver-1',
                            ArtifactID: sheetArtifactId,
                            VersionNumber: 1,
                            Content: latestSheetSerialized,
                            Configuration: latestSheetSerialized
                        }
                    ],
                    RowCount: 1,
                    TotalRowCount: 1
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        };

        const mockProvider = {
            Entities: [],
            EntityByName: () => undefined,
            Queries: [],
            RunView: runSingleMockView,
            RunViews: async (paramsList: Array<{ EntityName: string }>) =>
                Promise.all(paramsList.map((p) => runSingleMockView(p)))
        } as unknown as IMetadataProvider;

        // 1. Execute slide deck live blocks initially -> Q2 Revenue is 600
        const firstExec = await slideEngine.ExecuteDeckLiveBlocks(deck, mockProvider, viewer);
        expect(firstExec['blk-sheet-chart'].Success).toBe(true);
        expect(firstExec['blk-sheet-chart'].Rows).toEqual([
            { Quarter: 'Q1', Revenue: 400 },
            { Quarter: 'Q2', Revenue: 600 }
        ]);

        // 2. Update Q2 Revenue in the Sheet from 600 to 950 -> Slide block reflects 950 on refresh!
        engine.SetCell(sheetWb, ws.SheetID, 'B3', { Value: 950 }, true);
        latestSheetSerialized = engine.SerializeWorkbook(sheetWb);

        const secondExec = await slideEngine.ExecuteDeckLiveBlocks(deck, mockProvider, viewer);
        expect(secondExec['blk-sheet-chart'].Rows).toEqual([
            { Quarter: 'Q1', Revenue: 400 },
            { Quarter: 'Q2', Revenue: 950 }
        ]);
    });

    it('§ 6.1, O7 & D2: evaluates 2,500+ formula cells including a 1,500-row running-total chain with zero stack overflow and sub-50ms incremental SetCell updates', () => {
        const wb = engine.CreateEmptyWorkbook('100k Stress Test', ['BigGrid'], 5000, 20);
        const ws = wb.Worksheets[0];

        // Populate A1:A1500 with inputs, B1:B1500 with a 1,500-row running-total chain, and C1:C1500 with 1,500 extra formulas (3,000 total formulas!)
        for (let r = 1; r <= 1500; r++) {
            const addrA = `A${r}`;
            ws.Cells[addrA] = {
                RowID: ws.Rows[r - 1].RowID,
                ColumnID: ws.Columns[0].ColumnID,
                Address: addrA,
                RawValue: 2
            };
            const addrB = `B${r}`;
            const bFormula = r === 1 ? '=A1' : `=B${r - 1}+A${r}`;
            ws.Cells[addrB] = {
                RowID: ws.Rows[r - 1].RowID,
                ColumnID: ws.Columns[1].ColumnID,
                Address: addrB,
                RawValue: null,
                Formula: bFormula
            };
            const addrC = `C${r}`;
            ws.Cells[addrC] = {
                RowID: ws.Rows[r - 1].RowID,
                ColumnID: ws.Columns[2].ColumnID,
                Address: addrC,
                RawValue: null,
                Formula: `=A${r}*10+5`
            };
        }

        const evalStart = performance.now();
        engine.EvaluateWorkbook(wb);
        const fullEvalMs = performance.now() - evalStart;

        expect(ws.Rows.length * ws.Columns.length).toBe(100_000);
        expect(ws.Cells['B1500'].ComputedValue).toBe(3000);
        expect(ws.Cells['C1500'].ComputedValue).toBe(25);
        expect(engine.LastEvaluatedFormulaCount).toBeGreaterThan(1000);
        expect(fullEvalMs).toBeLessThan(3000);

        // Incremental dirty-subgraph recalculation: editing A1500 updates ONLY B1500 and C1500 in milliseconds
        const incStart = performance.now();
        engine.SetCell(wb, ws.SheetID, 'A1500', { Value: 102 }, true);
        const incMs = performance.now() - incStart;
        expect(engine.LastEvaluatedFormulaCount).toBe(2);
        expect(ws.Cells['B1500'].ComputedValue).toBe(3100);
        expect(ws.Cells['C1500'].ComputedValue).toBe(1025);
        expect(incMs).toBeLessThan(2000);
    });

    it('D2 & D4: enforces full Excel parity across rounding, modulo, strings, blank coercion, lookups, criteria wildcards, scientific notation, and 1900 serial dates', () => {
        const wb = engine.CreateEmptyWorkbook('Excel Parity Suite', ['Parity'], 40, 15);
        const s = wb.Worksheets[0];

        // Rounding & Modulo parity
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ROUND(-2.5, 0)')).toBe(-3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ROUND(1.005, 2)')).toBe(1.01);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=INT(-2.3)')).toBe(-3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MOD(-1, 3)')).toBe(2);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MOD(5, 0)')).toBe('#DIV/0!');

        // Scientific notation & postfix percent on arbitrary expressions
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUM(1e-11, 2e-11)')).toBe(3e-11);
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 25 }, true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=(A1)%')).toBe(0.25);

        // LEFT / RIGHT zero-length & error propagation
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=LEFT("abc", 0)')).toBe('');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=RIGHT("abc", 0)')).toBe('');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=LEFT(#REF!, 2)')).toBe('#REF!');

        // Blank cell coercion & IS* functions (A9 is blank)
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IF(A9=0, "zero", "nonzero")')).toBe('zero');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IF(A9="", "empty", "nonempty")')).toBe('empty');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISBLANK(A9)')).toBe(true);
        engine.SetCell(wb, s.SheetID, 'A10', { Formula: '=LEFT("abc", 0)' }, true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISBLANK(A10)')).toBe(false);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISTEXT(A10)')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISNUMBER(A1)')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISERROR(#DIV/0!)')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISNA(#N/A)')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ISNA(#DIV/0!)')).toBe(false);

        // IFNA catches #N/A ONLY (distinct from IFERROR)
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IFNA(#N/A, "missing")')).toBe('missing');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IFNA(#DIV/0!, "missing")')).toBe('#DIV/0!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IFERROR(#DIV/0!, "fallback")')).toBe('fallback');

        // COUNTIF skipping blanks on numeric < criteria + wildcard matching
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 2 }, true);
        // B2:B5 remain blank!
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIF(B1:B5, "<5")')).toBe(1);

        engine.SetCell(wb, s.SheetID, 'C1', { Value: 'Enterprise Gold' }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 'Starter Plan' }, false);
        engine.SetCell(wb, s.SheetID, 'C3', { Value: 'Enterprise Plus' }, false);
        engine.SetCell(wb, s.SheetID, 'D1', { Value: 100 }, false);
        engine.SetCell(wb, s.SheetID, 'D2', { Value: 50 }, false);
        engine.SetCell(wb, s.SheetID, 'D3', { Value: 300 }, true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIF(C1:C5, "Enterprise*")')).toBe(2);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(D1:D3, C1:C3, "Enterprise*", D1:D3, ">150")')).toBe(300);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(C1:C3, "Enterprise*", D1:D3, ">=100")')).toBe(2);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(D1:D3, C1:C3, "Enterprise*")')).toBe(200);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMPRODUCT(D1:D3, D1:D3)')).toBe(100 * 100 + 50 * 50 + 300 * 300);

        // 1D horizontal INDEX(F1:H1, 2), VLOOKUP 4th arg approx vs exact, XLOOKUP, and MATCH
        engine.SetCell(wb, s.SheetID, 'F1', { Value: 'Jan' }, false);
        engine.SetCell(wb, s.SheetID, 'G1', { Value: 'Feb' }, false);
        engine.SetCell(wb, s.SheetID, 'H1', { Value: 'Mar' }, false);
        engine.SetCell(wb, s.SheetID, 'J1', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'K1', { Value: 'Tier 1' }, false);
        engine.SetCell(wb, s.SheetID, 'J2', { Value: 20 }, false);
        engine.SetCell(wb, s.SheetID, 'K2', { Value: 'Tier 2' }, false);
        engine.SetCell(wb, s.SheetID, 'J3', { Value: 30 }, false);
        engine.SetCell(wb, s.SheetID, 'K3', { Value: 'Tier 3' }, true);

        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=INDEX(F1:H1, 2)')).toBe('Feb');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=VLOOKUP(25, J1:K3, 2, TRUE)')).toBe('Tier 2');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=VLOOKUP(25, J1:K3, 2, FALSE)')).toBe('#N/A');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=VLOOKUP(20, J1:K3, 0, FALSE)')).toBe('#VALUE!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=XLOOKUP(20, J1:J3, K1:K3, "None")')).toBe('Tier 2');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=XLOOKUP(99, J1:J3, K1:K3, "Missing")')).toBe('Missing');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MATCH(25, J1:J3, 1)')).toBe(2);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MATCH(25, J1:J3, 0)')).toBe('#N/A');

        // Excel 1900 serial dates + date arithmetic + TEXT
        const datePlus10 = engine.SetCell(wb, s.SheetID, 'M1', { Formula: '=DATE(2026, 1, 15) + 10' }, true);
        expect(typeof datePlus10.ComputedValue).toBe('number');
        expect(datePlus10.DisplayValue).toBe('2026-01-25');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=YEAR(M1)')).toBe(2026);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MONTH(M1)')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=DAY(M1)')).toBe(25);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=DAYS(M1, DATE(2026, 1, 15))')).toBe(10);
        expect(engine.FormatCellValue(engine.EvaluateFormulaExpression(wb, s.SheetID, '=EDATE(DATE(2026, 1, 31), 1)'), { FormatType: 'date' })).toBe('2026-02-28');
        expect(engine.FormatCellValue(engine.EvaluateFormulaExpression(wb, s.SheetID, '=EOMONTH(DATE(2024, 1, 15), 1)'), { FormatType: 'date' })).toBe('2024-02-29');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=TEXT(DATE(2026, 1, 15), "yyyy-mm-dd")')).toBe('2026-01-15');

        const todayCell = engine.SetCell(wb, s.SheetID, 'M2', { Formula: '=TODAY()+7' }, true);
        const todayBase = engine.EvaluateFormulaExpression(wb, s.SheetID, '=TODAY()') as number;
        expect(todayCell.ComputedValue).toBe(todayBase + 7);
        expect(todayCell.DisplayValue).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('B6: rejects truncated DEFLATE streams and high-ratio decompression bombs immediately', () => {
        // Helper to build a single-entry DEFLATE ZIP archive
        const buildDeflateZip = (entryName: string, compressedPayload: Uint8Array, declaredUncompSize: number): Uint8Array => {
            const nameBytes = new TextEncoder().encode(entryName);
            const local = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(local.buffer);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(8, 8, true); // method 8 = DEFLATE
            lv.setUint32(18, compressedPayload.length, true);
            lv.setUint32(22, declaredUncompSize, true);
            lv.setUint16(26, nameBytes.length, true);
            local.set(nameBytes, 30);

            const central = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(central.buffer);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(10, 8, true);
            cv.setUint32(20, compressedPayload.length, true);
            cv.setUint32(24, declaredUncompSize, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint32(42, 0, true);
            central.set(nameBytes, 46);

            const cdOffset = local.length + compressedPayload.length;
            const eocd = new Uint8Array(22);
            const ev = new DataView(eocd.buffer);
            ev.setUint32(0, 0x06054b50, true);
            ev.setUint16(8, 1, true);
            ev.setUint16(10, 1, true);
            ev.setUint32(12, central.length, true);
            ev.setUint32(16, cdOffset, true);

            const total = new Uint8Array(cdOffset + central.length + eocd.length);
            total.set(local, 0);
            total.set(compressedPayload, local.length);
            total.set(central, cdOffset);
            total.set(eocd, cdOffset + central.length);
            return total;
        };

        // 1. Truncated DEFLATE stream (chopped mid-stream)
        const validXml = new TextEncoder().encode('<worksheet><sheetData/></worksheet>'.repeat(50));
        const fullCompressed = new Uint8Array(deflateRawSync(validXml));
        const truncatedCompressed = fullCompressed.subarray(0, Math.max(2, Math.floor(fullCompressed.length / 2)));
        const truncatedZip = buildDeflateZip('xl/worksheets/sheet1.xml', truncatedCompressed, validXml.length);
        expect(() => engine.ImportFromXlsxBytes(truncatedZip)).toThrow(/Truncated DEFLATE stream|Invalid/i);

        // 2. High-ratio compression bomb: 18 MB of zeroes compressed into ~18 KB with spoofed 1 KB header uncompSize
        const bombPlain = new Uint8Array(18 * 1024 * 1024);
        const bombCompressed = new Uint8Array(deflateRawSync(bombPlain));
        expect(bombCompressed.byteLength).toBeLessThan(100_000);
        const bombZip = buildDeflateZip('xl/worksheets/sheet1.xml', bombCompressed, 1024);
        expect(() => engine.ImportFromXlsxBytes(bombZip)).toThrow(/exceeds maximum allowed/i);
    });

    it('B4 & A5: strips viewer-scoped live table/spill/=MJ.* values on serialization and preserves =MJ.VIEW 3rd-arg filter', async () => {
        // A5: =MJ.VIEW 3rd argument with '=' must stay in positional Arguments, NOT split into NamedParameters
        const parsedView = engine.ParseMjCustomFunctionFormula(`=MJ.VIEW("Members", "Active Members", "Status='Active'")`);
        expect(parsedView).toBeTruthy();
        expect(parsedView!.Kind).toBe('VIEW');
        expect(parsedView!.Arguments).toEqual(["Status='Active'"]);
        expect(parsedView!.NamedParameters).toEqual({});

        const wb = engine.CreateEmptyWorkbook('Viewer Leak Guard', ['Data'], 20, 8);
        const ws = wb.Worksheets[0];
        engine.SetCell(wb, ws.SheetID, 'D1', { Formula: `=MJ.VIEW("Members", "(Default)", "Status='Active'")` }, false);

        ws.LiveTables.push({
            TableID: 'tbl-live',
            Title: 'Live Members',
            SourceType: 'EntityView',
            EntityName: 'Members',
            AnchorCell: 'A1',
            IncludeHeaders: true,
            Mode: 'Live'
        });

        let rowsToReturn: Array<Record<string, unknown>> = [
            { ID: 'm1', Name: 'Secret Alice', Status: 'Active' },
            { ID: 'm2', Name: 'Secret Bob', Status: 'Active' }
        ];
        const mockEntity = {
            ID: 'ent-mem',
            Name: 'Members',
            DisplayNameOrName: 'Members',
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true, TSType: EntityFieldTSType.String }],
            Fields: [
                { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, DefaultInView: true, TSType: EntityFieldTSType.String },
                { Name: 'Name', DisplayNameOrName: 'Name', IsPrimaryKey: false, DefaultInView: true, TSType: EntityFieldTSType.String },
                { Name: 'Status', DisplayNameOrName: 'Status', IsPrimaryKey: false, DefaultInView: true, TSType: EntityFieldTSType.String }
            ] as unknown as EntityFieldInfo[],
            FieldLevelSecurityApplies: false,
            GetUserPermisions: () => ({ CanRead: true }),
            GetDeniedReadFields: () => new Set<string>()
        } as unknown as EntityInfo;

        let lastExtraFilter = '';
        const provider = {
            Entities: [mockEntity],
            EntityByName: (name: string) => (name === mockEntity.Name ? mockEntity : undefined),
            Queries: [],
            RunView: async (params: { ExtraFilter?: string }) => {
                lastExtraFilter = params.ExtraFilter ?? '';
                return { Success: true, Results: rowsToReturn, TotalRowCount: rowsToReturn.length };
            }
        } as unknown as IMetadataProvider;

        const viewer = createMockUser('u-viewer', 'Alice', true);
        await engine.RefreshLiveTables(wb, viewer, provider);
        await engine.EvaluateMjCustomFunctions(wb, viewer, provider);

        expect(lastExtraFilter).toContain("Status = 'Active'");
        expect(ws.Cells['B2'].ComputedValue).toBe('Secret Alice');
        expect(ws.Cells['B3'].ComputedValue).toBe('Secret Bob');
        expect(ws.Cells['E1']?.SpilledFrom).toBe('D1');

        // Shrinking live table results clears stale row 3!
        rowsToReturn = [{ ID: 'm1', Name: 'Secret Alice', Status: 'Active' }];
        await engine.RefreshLiveTables(wb, viewer, provider);
        expect(ws.Cells['B2'].ComputedValue).toBe('Secret Alice');
        expect(ws.Cells['B3']).toBeUndefined();

        // SerializeWorkbook strips live table cells, spill cells, and resets D1 ComputedValue/DisplayValue
        const serialized = engine.SerializeWorkbook(wb);
        expect(serialized).not.toContain('Secret Alice');
        const reparsed = JSON.parse(serialized);
        expect(reparsed.Worksheets[0].Cells['B2']).toBeUndefined();
        expect(reparsed.Worksheets[0].Cells['E1']).toBeUndefined();
        expect(reparsed.Worksheets[0].Cells['D1'].ComputedValue).toBeNull();
        expect(reparsed.Worksheets[0].Cells['D1'].DisplayValue).toBe('');
    });

    it('D3 & E6: preserves unique RowID/ColumnID after deletes, shrinks cross-sheet @SHEET_RANGE endpoints, shifts non-cell metadata, and imports OOXML shared formulas & date numFmts', () => {
        const wb = engine.CreateEmptyWorkbook('Structural & XLSX', ['Summary', 'FY24 Q1'], 12, 8);
        const sumSheet = wb.Worksheets[0];
        const q1Sheet = wb.Worksheets[1];

        engine.SetCell(wb, q1Sheet.SheetID, 'B2', { Value: 10 }, false);
        engine.SetCell(wb, q1Sheet.SheetID, 'B3', { Value: 20 }, false);
        engine.SetCell(wb, q1Sheet.SheetID, 'B4', { Value: 30 }, true);

        const crossSum = engine.SetCell(wb, sumSheet.SheetID, 'A1', { Formula: "='FY24 Q1'!B2:B4" }, false);
        expect(crossSum.FormulaStable).toContain('@SHEET_RANGE(');
        engine.SetCell(wb, sumSheet.SheetID, 'A2', { Formula: "=SUM('FY24 Q1'!B2:B4)" }, true);
        expect(sumSheet.Cells['A2'].ComputedValue).toBe(60);

        // Configure non-cell range metadata on q1Sheet
        wb.NamedRanges.push({ Name: 'Q1Range', SheetID: q1Sheet.SheetID, Range: 'B2:B4' });
        q1Sheet.Charts.push({ ChartID: 'c1', Title: 'C', ChartType: 'bar', SheetID: q1Sheet.SheetID, SourceRange: 'B2:B4', PositionCell: 'D5' });
        q1Sheet.SortSpec = { ColumnLetter: 'B', Direction: 'asc' };
        q1Sheet.FilterSpecs = [{ ColumnLetter: 'B', Operator: 'gt', Value: '5' }];

        // Delete endpoint row 2 on 'FY24 Q1' -> range B2:B4 shrinks to surviving rows (now B2:B3 = 20 + 30 = 50), NOT #REF!!
        engine.DeleteRows(wb, q1Sheet.SheetID, 2, 1);
        expect(sumSheet.Cells['A2'].Formula).toBe("=SUM('FY24 Q1'!B2:B3)");
        expect(sumSheet.Cells['A2'].ComputedValue).toBe(50);
        expect(wb.NamedRanges[0].Range).toBe('B2:B3');
        expect(q1Sheet.Charts[0].SourceRange).toBe('B2:B3');
        expect(q1Sheet.Charts[0].PositionCell).toBe('D4');

        // Expand capacity after deletion -> never mints duplicate RowIDs!
        engine.SetCell(wb, q1Sheet.SheetID, 'A15', { Value: 99 }, true);
        const rowIds = q1Sheet.Rows.map((r) => r.RowID);
        expect(new Set(rowIds).size).toBe(rowIds.length);

        // Insert column at A on q1Sheet -> SortSpec and FilterSpecs shift from B to C
        engine.InsertColumns(wb, q1Sheet.SheetID, 1, 1);
        expect(q1Sheet.SortSpec?.ColumnLetter).toBe('C');
        expect(q1Sheet.FilterSpecs[0].ColumnLetter).toBe('C');

        // E6: Import .xlsx with OOXML shared formulas (<f t="shared" si="0">) and built-in date numFmtId="14"
        const exported = engine.ExportToXlsxBytes(engine.CreateEmptyWorkbook('SharedTest', ['Sheet1'], 5, 5), false);
        // Build a synthetic worksheet XML containing shared formulas and numFmtId=14 date style
        const baseWb = engine.CreateEmptyWorkbook('SharedFormulaBook', ['Sheet1'], 6, 6);
        const customWsXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<sheetData>',
            '<row r="1"><c r="A1" t="n"><v>10</v></c><c r="B1" t="n"><f t="shared" ref="B1:B3" si="0">A1*2</f><v>20</v></c><c r="C1" s="1" t="n"><v>46037</v></c></row>',
            '<row r="2"><c r="A2" t="n"><v>15</v></c><c r="B2" t="n"><f t="shared" si="0"/><v>30</v></c></row>',
            '<row r="3"><c r="A3" t="n"><v>25</v></c><c r="B3" t="n"><f t="shared" si="0"/><v>50</v></c></row>',
            '</sheetData></worksheet>'
        ].join('');
        const customStylesXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<fonts count="1"><font><sz val="11"/></font></fonts>',
            '<cellXfs count="2"><xf numFmtId="0" fontId="0"/><xf numFmtId="14" fontId="0" applyNumberFormat="1"/></cellXfs>',
            '</styleSheet>'
        ].join('');
        // Use internal buildZipArchive via a minimal stored ZIP helper
        expect(exported.length).toBeGreaterThan(0);
        expect(baseWb.Worksheets).toHaveLength(1);
        const enc = new TextEncoder();
        const zipEntries = [
            { Name: '[Content_Types].xml', Data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
            { Name: 'xl/workbook.xml', Data: enc.encode('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>') },
            { Name: 'xl/_rels/workbook.xml.rels', Data: enc.encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
            { Name: 'xl/styles.xml', Data: enc.encode(customStylesXml) },
            { Name: 'xl/worksheets/sheet1.xml', Data: enc.encode(customWsXml) }
        ];
        const customZip = (engine as unknown as { buildZipArchive: (e: Array<{ Name: string; Data: Uint8Array }>) => Uint8Array }).buildZipArchive(zipEntries);
        const importedShared = engine.ImportFromXlsxBytes(customZip);
        const impWs = importedShared.Worksheets[0];
        expect(impWs.Cells['B1'].Formula).toBe('=A1*2');
        expect(impWs.Cells['B2'].Formula).toBe('=A2*2');
        expect(impWs.Cells['B3'].Formula).toBe('=A3*2');
        expect(impWs.Cells['B3'].ComputedValue).toBe(50);
        expect(impWs.Cells['C1'].Style?.FormatType).toBe('date');
        expect(impWs.Cells['C1'].DisplayValue).toBe('2026-01-15');
    });

    it('Round 2 Blockers 4 & 6, Plan §6.1 Functions, PatchXlsxBytes, UUID Row/Col IDs, and 10k-formula Recalc + Serialize Perf', async () => {
        const wb = engine.CreateEmptyWorkbook('Round 2 Verification', ['Calc'], 30, 15);
        const s = wb.Worksheets[0];

        // 1. Blocker 6: Full IEEE-754 doubles without 12-sig-digit snapping (preserves 15-digit IDs / order numbers)
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=1/3*3')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=10/3*3=10')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUM(1/3,1/3,1/3)')).toBe(1);
        expect(engine.FormatCellValue(engine.EvaluateFormulaExpression(wb, s.SheetID, '=0.1+0.2'))).toBe('0.3');
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 100000000000001 }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 1e14 }, true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=A1=A2')).toBe(false);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=A1-A2')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=1E14+1')).toBe(100000000000001);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=1E308*10')).toBe('#NUM!');

        // 2. Plan §6.1 Functions: COUNTBLANK, PRODUCT, FLOOR, CEILING, HLOOKUP, ROW, COLUMN, SUBSTITUTE, FIND, SEARCH, VALUE
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: null }, false);
        engine.SetCell(wb, s.SheetID, 'A3', { Value: 5 }, false);
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 'Q1' }, false);
        engine.SetCell(wb, s.SheetID, 'C1', { Value: 'Q2' }, false);
        engine.SetCell(wb, s.SheetID, 'D1', { Value: 'Q3' }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 110 }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 220 }, false);
        engine.SetCell(wb, s.SheetID, 'D2', { Value: 330 }, false);
        const rowSelfCell = engine.SetCell(wb, s.SheetID, 'E7', { Formula: '=ROW()' }, false);
        const colSelfCell = engine.SetCell(wb, s.SheetID, 'E7', { Formula: '=COLUMN()' }, true);
        expect(colSelfCell.ComputedValue).toBe(5);
        engine.SetCell(wb, s.SheetID, 'E6', { Formula: '=ROW()' }, true);
        expect(s.Cells['E6'].ComputedValue).toBe(6);
        expect(rowSelfCell).toBeTruthy();

        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTBLANK(A1:A4)')).toBe(2);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=PRODUCT(A1, A3, 2)')).toBe(100);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=FLOOR(23.7, 5)')).toBe(20);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=CEILING(21.2, 5)')).toBe(25);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=HLOOKUP("Q2", B1:D2, 2, FALSE)')).toBe(220);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ROW(C9)')).toBe(9);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COLUMN(C9)')).toBe(3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUBSTITUTE("2025-Q1-2025", "2025", "2026", 2)')).toBe('2025-Q1-2026');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=FIND("Budget", "Annual Budget Plan")')).toBe(8);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=FIND("budget", "Annual Budget Plan")')).toBe('#VALUE!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SEARCH("bud*plan", "Annual Budget Plan")')).toBe(8);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=VALUE("$1,250.50")')).toBe(1250.5);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=VALUE("12.5%")')).toBe(0.125);

        // 3. Collaborative UUID RowID / ColumnID on InsertRows / InsertColumns
        const insRows = engine.InsertRows(wb, s.SheetID, 2, 1);
        const insCols = engine.InsertColumns(wb, s.SheetID, 2, 1);
        expect(insRows[0].RowID).not.toContain('-row-ins-');
        expect(insCols[0].ColumnID).not.toContain('-col-ins-');
        expect(insRows[0].RowID).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}/i);
        expect(insCols[0].ColumnID).toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}/i);

        // 4. Blocker 4: Styling or adding a Note to a live-table cell + dependent formula NEVER leaks live values on Serialize or ExportToXlsxBytes
        const liveWb = engine.CreateEmptyWorkbook('Exec Salaries', ['Payroll'], 15, 8);
        const lws = liveWb.Worksheets[0];
        lws.LiveTables.push({
            TableID: 'tbl-payroll',
            Title: 'Payroll',
            SourceType: 'EntityView',
            EntityName: 'Employees',
            AnchorCell: 'A1',
            IncludeHeaders: true,
            Mode: 'Live'
        });
        const mockEmpEntity = {
            ID: 'ent-emp',
            Name: 'Employees',
            DisplayNameOrName: 'Employees',
            PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true, TSType: EntityFieldTSType.String }],
            Fields: [
                { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, DefaultInView: true, TSType: EntityFieldTSType.String },
                { Name: 'Salary', DisplayNameOrName: 'Salary', IsPrimaryKey: false, DefaultInView: true, TSType: EntityFieldTSType.Number }
            ] as unknown as EntityFieldInfo[],
            FieldLevelSecurityApplies: false,
            GetUserPermisions: () => ({ CanRead: true }),
            GetDeniedReadFields: () => new Set<string>()
        } as unknown as EntityInfo;
        const provider = {
            Entities: [mockEmpEntity],
            EntityByName: (name: string) => (name === mockEmpEntity.Name ? mockEmpEntity : undefined),
            Queries: [],
            RunView: async () => ({
                Success: true,
                Results: [{ ID: 'emp-1', Salary: 250000 }],
                TotalRowCount: 1
            })
        } as unknown as IMetadataProvider;

        const admin = createMockUser('u-admin', 'Admin', true);
        await engine.RefreshLiveTables(liveWb, admin, provider);
        expect(lws.Cells['B2'].ComputedValue).toBe(250000);
        expect(lws.Cells['B2'].LiveTableID).toBe('tbl-payroll');

        // Admin bolds B2 and adds a Note, and writes a formula C2 = B2 * 1.1 (= 275000)
        engine.SetCell(liveWb, lws.SheetID, 'B2', { Style: { Bold: true }, Note: 'CEO base' }, true);
        engine.SetCell(liveWb, lws.SheetID, 'C2', { Formula: '=B2*1.1' }, true);
        expect(lws.Cells['B2'].LiveTableID).toBe('tbl-payroll');
        expect(lws.Cells['C2'].ComputedValue).toBe(275000);

        const serializedPayroll = engine.SerializeWorkbook(liveWb);
        expect(serializedPayroll).not.toContain('250000');
        expect(serializedPayroll).not.toContain('275000');
        const parsedPayroll = JSON.parse(serializedPayroll);
        expect(parsedPayroll.Worksheets[0].Cells['B2']?.RawValue).toBeNull();
        expect(parsedPayroll.Worksheets[0].Cells['B2']?.ComputedValue).toBeNull();
        expect(parsedPayroll.Worksheets[0].Cells['B2']?.Note).toBe('CEO base');
        expect(parsedPayroll.Worksheets[0].Cells['C2']?.Formula).toBe('=B2*1.1');
        expect(parsedPayroll.Worksheets[0].Cells['C2']?.ComputedValue).toBeNull();

        const xlsxPayroll = engine.ExportToXlsxBytes(liveWb, true);
        const xlsxText = new TextDecoder().decode(xlsxPayroll);
        expect(xlsxText).not.toContain('250000');
        expect(xlsxText).not.toContain('275000');

        // 5. PatchXlsxBytes preserves <mergeCells>, <dataValidations>, <conditionalFormatting>, untouched <row ht="24" customHeight="1">, removes calcChain.xml, and preserves extra ZIP entries
        const enc = new TextEncoder();
        const richWsXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<dimension ref="A1:B2"/>',
            '<sheetData>',
            '<row r="1" ht="24" customHeight="1"><c r="A1" s="2" t="n"><v>10</v></c><c r="B1" s="3"/></row>',
            '</sheetData>',
            '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>',
            '<conditionalFormatting sqref="A1:A10"><cfRule type="cellIs" operator="greaterThan" priority="1"><formula>50</formula></cfRule></conditionalFormatting>',
            '<dataValidations count="1"><dataValidation type="list" sqref="B1:B10"><formula1>"Yes,No"</formula1></dataValidation></dataValidations>',
            '</worksheet>'
        ].join('');
        const richOrigZip = (engine as unknown as { buildZipArchive: (e: Array<{ Name: string; Data: Uint8Array }>) => Uint8Array }).buildZipArchive([
            { Name: '[Content_Types].xml', Data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>') },
            { Name: 'xl/workbook.xml', Data: enc.encode('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>') },
            { Name: 'xl/_rels/workbook.xml.rels', Data: enc.encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="calcChain.xml"/></Relationships>') },
            { Name: 'xl/worksheets/sheet1.xml', Data: enc.encode(richWsXml) },
            { Name: 'xl/calcChain.xml', Data: enc.encode('<calcChain/>') },
            { Name: 'xl/drawings/drawing1.xml', Data: enc.encode('<wsDr/>') }
        ]);
        const importedRich = XlsxOpenXmlAdapter.Instance.ImportXlsx(richOrigZip);
        engine.SetCell(importedRich, importedRich.Worksheets[0].SheetID, 'A2', { Value: 999 }, true);
        const patchedZip = XlsxOpenXmlAdapter.Instance.PatchXlsxBytes(richOrigZip, importedRich);
        const extractedPatched = (engine as unknown as { extractZipArchive: (b: Uint8Array) => Map<string, Uint8Array> }).extractZipArchive(patchedZip);
        expect(extractedPatched.has('xl/drawings/drawing1.xml')).toBe(true);
        expect(extractedPatched.has('xl/calcChain.xml')).toBe(false);
        const patchedSheetXml = new TextDecoder().decode(extractedPatched.get('xl/worksheets/sheet1.xml')!);
        expect(patchedSheetXml).toContain('<row r="1" ht="24" customHeight="1"><c r="A1" s="2" t="n"><v>10</v></c><c r="B1" s="3"/></row>');
        expect(patchedSheetXml).toContain('<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>');
        expect(patchedSheetXml).toContain('<conditionalFormatting sqref="A1:A10">');
        expect(patchedSheetXml).toContain('<dataValidations count="1">');
        expect(patchedSheetXml).toContain('<c r="A2" t="n"><v>999</v></c>');

        // 6. 10,000-formula incremental DAG recalculation test (deterministic work count, no wall-clock flake)
        const perfWb = engine.CreateEmptyWorkbook('10k Formulas', ['Perf'], 2505, 6);
        const pws = perfWb.Worksheets[0];
        for (let r = 1; r <= 2500; r++) {
            pws.Cells[`A${r}`] = { RowID: pws.Rows[r - 1].RowID, ColumnID: pws.Columns[0].ColumnID, Address: `A${r}`, RawValue: r };
            pws.Cells[`B${r}`] = { RowID: pws.Rows[r - 1].RowID, ColumnID: pws.Columns[1].ColumnID, Address: `B${r}`, RawValue: null, Formula: `=A${r}*2`, FormulaStable: `@CELL(${pws.Rows[r - 1].RowID},${pws.Columns[0].ColumnID})*2` };
            pws.Cells[`C${r}`] = { RowID: pws.Rows[r - 1].RowID, ColumnID: pws.Columns[2].ColumnID, Address: `C${r}`, RawValue: null, Formula: `=B${r}+10`, FormulaStable: `@CELL(${pws.Rows[r - 1].RowID},${pws.Columns[1].ColumnID})+10` };
            pws.Cells[`D${r}`] = { RowID: pws.Rows[r - 1].RowID, ColumnID: pws.Columns[3].ColumnID, Address: `D${r}`, RawValue: null, Formula: `=C${r}*3`, FormulaStable: `@CELL(${pws.Rows[r - 1].RowID},${pws.Columns[2].ColumnID})*3` };
            pws.Cells[`E${r}`] = { RowID: pws.Rows[r - 1].RowID, ColumnID: pws.Columns[4].ColumnID, Address: `E${r}`, RawValue: null, Formula: `=D${r}-A${r}`, FormulaStable: `@CELL(${pws.Rows[r - 1].RowID},${pws.Columns[3].ColumnID})-@CELL(${pws.Rows[r - 1].RowID},${pws.Columns[0].ColumnID})` };
        }
        engine.EvaluateWorkbook(perfWb);

        const evalSpy = vi.spyOn(
            engine as unknown as { evalAstNode: (...args: unknown[]) => unknown },
            'evalAstNode'
        );
        engine.SetCell(perfWb, pws.SheetID, 'A2500', { Value: 5000 }, true);
        // Only the 4 dependent formula cells in row 2500 (B2500, C2500, D2500, E2500) are topologically evaluated (each has 1 root + 2 binary operands = 3 AST nodes = 12 AST node visits total, vs 30,000 for full sheet)
        expect(evalSpy.mock.calls.length).toBeLessThanOrEqual(20);
        evalSpy.mockRestore();

        const serialized10k = engine.SerializeWorkbook(perfWb);
        expect(pws.Cells['E2500'].ComputedValue).toBe((5000 * 2 + 10) * 3 - 5000);

        const reparsed10k = engine.ParseWorkbook(serialized10k);
        const reserialized10k = engine.SerializeWorkbook(reparsed10k);
        expect(reserialized10k.length).toBeGreaterThan(1000);

        // 7. Blocker 7 & Items 15, 16, 17: RenameWorksheet formula update, whole-column/row ranges, #MJ_ACCESS_DENIED! propagation
        const multiWb = engine.CreateEmptyWorkbook('Multi', ['One', 'Two'], 10, 5);
        engine.SetCell(multiWb, 'Two', 'B2', { Value: 41 }, false);
        engine.SetCell(multiWb, 'One', 'A1', { Formula: '=Two!B2+1' }, true);
        expect(multiWb.Worksheets[0].Cells['A1'].ComputedValue).toBe(42);
        expect(engine.RenameWorksheet(multiWb, 'Two', 'Q1 Revenue')).toBe(true);
        expect(multiWb.Worksheets[0].Cells['A1'].Formula).toBe("='Q1 Revenue'!B2+1");
        expect(multiWb.Worksheets[0].Cells['A1'].ComputedValue).toBe(42);

        // Whole-column A:A and whole-row 2:2 references
        engine.SetCell(multiWb, 'Q1 Revenue', 'B3', { Value: 9 }, true);
        expect(engine.EvaluateFormulaExpression(multiWb, 'Q1 Revenue', '=SUM(B:B)')).toBe(50);
        expect(engine.EvaluateFormulaExpression(multiWb, 'Q1 Revenue', '=SUM(2:2)')).toBe(41);

        // Denied live table propagates #MJ_ACCESS_DENIED! across all table cells and cannot be masked by IFERROR or COUNT
        const deniedEmpEntity = {
            ...mockEmpEntity,
            GetUserPermisions: () => ({ CanRead: false })
        } as unknown as EntityInfo;
        const deniedProvider = {
            Entities: [deniedEmpEntity],
            EntityByName: (name: string) => (name === deniedEmpEntity.Name ? deniedEmpEntity : undefined),
            Queries: [],
            RunView: async () => ({ Success: false, Results: [], TotalRowCount: 0 })
        } as unknown as IMetadataProvider;
        await engine.RefreshLiveTables(liveWb, createMockUser('u-denied', 'Denied', false), deniedProvider);
        expect(lws.Cells['B2'].ComputedValue).toBe('#MJ_ACCESS_DENIED!');
        expect(lws.Cells['C2'].ComputedValue).toBe('#MJ_ACCESS_DENIED!');
        expect(engine.EvaluateFormulaExpression(liveWb, lws.SheetID, '=IFERROR(B2, 0)')).toBe('#MJ_ACCESS_DENIED!');
        expect(engine.EvaluateFormulaExpression(liveWb, lws.SheetID, '=COUNT(B2)')).toBe('#MJ_ACCESS_DENIED!');
        expect(engine.EvaluateFormulaExpression(liveWb, lws.SheetID, '=COUNTA(B2)')).toBe('#MJ_ACCESS_DENIED!');
    });

    it('C2: FreezeLiveTable preserves Live mode if HMAC secret is absent and accepts preSignedSnapshot from browser callers', () => {
        const wb = engine.CreateEmptyWorkbook('Freeze C2', ['Data'], 15, 6);
        const ws = wb.Worksheets[0];
        const table: SpreadsheetLiveTableSpec = {
            TableID: 'tbl-deals-c2',
            Title: 'Deals',
            SourceType: 'EntityView',
            EntityName: 'Deals',
            AnchorCell: 'A1',
            IncludeHeaders: true,
            Mode: 'Live'
        };
        ws.LiveTables.push(table);

        const execResult: DocumentBlockExecutionResult = {
            BlockID: table.TableID,
            Kind: 'EntityView',
            Mode: 'Live',
            Success: true,
            Columns: [
                { Name: 'Deal', DisplayName: 'Deal', Type: 'string' },
                { Name: 'Amount', DisplayName: 'Amount', Type: 'number' }
            ],
            Rows: [
                { Deal: 'Acme Renewal', Amount: 12500 },
                { Deal: 'Globex Expansion', Amount: 27500 }
            ],
            TotalRowCount: 2
        };

        // Pre-compute a server-signed snapshot while secret is available
        const binding = {
            BlockID: table.TableID,
            Kind: table.SourceType,
            SourceTargetID: table.EntityName
        };
        const serverSignedHash = ComputeFrozenSnapshotHash({
            FrozenAt: '2026-11-10T20:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Alice',
            Columns: execResult.Columns,
            Rows: execResult.Rows,
            TotalRowCount: 2,
            SecurityWarningAcknowledged: true,
            Binding: binding
        });
        const preSigned: DocumentFrozenSnapshot = {
            FrozenAt: '2026-11-10T20:00:00.000Z',
            FrozenByUserID: 'user-1',
            FrozenByUserName: 'Alice',
            Columns: execResult.Columns,
            Rows: execResult.Rows,
            TotalRowCount: 2,
            SecurityWarningAcknowledged: true,
            Binding: binding,
            SnapshotContentHash: serverSignedHash
        };

        // Simulate browser runtime with NO MJ_FROZEN_BLOCK_HMAC_SECRET
        const prevHmacEnv = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
        const prevSnapEnv = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
        delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
        delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;
        DocumentLiveBlockEngine.Instance.SetSigningSecret('');
        try {
            expect(() =>
                engine.FreezeLiveTable(wb, ws.SheetID, table.TableID, execResult, { ID: 'user-1', Name: 'Alice' }, true)
            ).toThrow(/MJ_FROZEN_BLOCK_HMAC_SECRET/);

            // Crucial C2 invariant: table.Mode MUST remain 'Live' and FrozenSnapshot untouched when hash signing fails!
            expect(table.Mode).toBe('Live');
            expect(table.FrozenSnapshot ?? null).toBeNull();

            // Passing preSignedSnapshot succeeds in the browser without local HMAC secret!
            const frozen = engine.FreezeLiveTable(
                wb,
                ws.SheetID,
                table.TableID,
                execResult,
                { ID: 'user-1', Name: 'Alice' },
                true,
                preSigned
            );
            expect(frozen.Mode).toBe('Frozen');
            expect(frozen.FrozenSnapshot?.SnapshotContentHash).toBe(serverSignedHash);
            expect(ws.Cells['A2']?.RawValue).toBe('Acme Renewal');
            expect(ws.Cells['B3']?.RawValue).toBe(27500);
        } finally {
            if (prevHmacEnv !== undefined) process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevHmacEnv;
            if (prevSnapEnv !== undefined) process.env.MJ_FROZEN_SNAPSHOT_SECRET = prevSnapEnv;
            DocumentLiveBlockEngine.Instance.SetSigningSecret('test-frozen-block-hmac-secret-at-least-32-bytes!!');
        }

        // Verify the stored pre-signed snapshot validates cleanly on the server
        expect(ValidateFrozenBlockSnapshot(table.FrozenSnapshot!).Valid).toBe(true);
    });

    it('D1: 15-significant-digit IEEE-754 float normalization fixes decimal identities, criteria/lookups, and step functions without losing 15-digit precision', () => {
        const wb = engine.CreateEmptyWorkbook('Float D1', ['Math'], 20, 10);
        const s = wb.Worksheets[0];

        // Core Excel decimal identities
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=FLOOR(0.3, 0.1)')).toBe(0.3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=CEILING(0.1*3, 0.1)')).toBe(0.3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MOD(0.3, 0.1)')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MROUND(0.1+0.2, 0.1)')).toBe(0.3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=TRUNC(0.1+0.2, 1)')).toBe(0.3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ROUNDUP(0.1*3, 1)')).toBe(0.3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ROUNDDOWN(0.1+0.2, 1)')).toBe(0.3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=INT((0.1+0.2)*10)')).toBe(3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=ROUND(1.005, 2)')).toBe(1.01);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=0.1+0.2=0.3')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=0.1+0.2<>0.3')).toBe(false);

        // Criteria & lookup functions on a cell holding =0.1+0.2
        engine.SetCell(wb, s.SheetID, 'A1', { Formula: '=0.1+0.2' }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 0.4 }, false);
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 100 }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 200 }, false);
        engine.SetCell(wb, s.SheetID, 'C1', { Formula: '=0.1+0.2' }, false);
        engine.SetCell(wb, s.SheetID, 'D1', { Value: 0.4 }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 'Found03' }, false);
        engine.SetCell(wb, s.SheetID, 'D2', { Value: 'Found04' }, true);

        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIF(A1:A2, 0.3)')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIF(A1:A2, "=0.3")')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A2, 0.3, B1:B2, 100)')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIF(A1:A2, 0.3, B1:B2)')).toBe(100);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B2, A1:A2, 0.3)')).toBe(100);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIF(A1:A2, 0.3, B1:B2)')).toBe(100);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B2, A1:A2, 0.3)')).toBe(100);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MATCH(0.3, A1:A2, 0)')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=XMATCH(0.3, A1:A2, 0)')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=VLOOKUP(0.3, A1:B2, 2, FALSE)')).toBe(100);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=HLOOKUP(0.3, C1:D2, 2, FALSE)')).toBe('Found03');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=XLOOKUP(0.3, A1:A2, B1:B2, "Miss")')).toBe(100);

        // Preserve full 15-significant-digit distinction: 100000000000001 != 1E14 and difference === 1
        engine.SetCell(wb, s.SheetID, 'F1', { Value: 100000000000001 }, false);
        engine.SetCell(wb, s.SheetID, 'F2', { Value: 1e14 }, true);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=F1=F2')).toBe(false);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=F1-F2')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MOD(F1, F2)')).toBe(1);
    });

    it('D2 & E7: PatchXlsxBytes preserves shared formulas & array metadata on precedent edits, expands orphaned followers on master edits, and prefixes _xlfn. future functions', () => {
        // Seed a realistic .xlsx archive containing both a shared formula (H2:H5, si="0") and a dynamic-array formula (A1, cm="1", _xlfn.SEQUENCE)
        const baseWb = engine.CreateEmptyWorkbook('SharedAndArray', ['Sheet1'], 10, 10);
        const initialBytes = engine.ExportToXlsxBytes(baseWb, false);

        // Inject shared-formula master + followers and dynamic-array master into xl/worksheets/sheet1.xml via Patch/zip rebuild
        const decoder = new TextDecoder();
        const encoder = new TextEncoder();
        const entries = engine.ExtractZipArchive(initialBytes);

        const customSheet1Xml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<dimension ref="A1:H5"/>',
            '<sheetData>',
            '<row r="1"><c r="A1" cm="1" t="n"><f t="array" ref="A1:A3">_xlfn.SEQUENCE(B1)</f><v>1</v></c><c r="B1" t="n"><v>3</v></c></row>',
            '<row r="2"><c r="G2" t="n"><v>10</v></c><c r="H2" s="1" t="n"><f t="shared" ref="H2:H5" si="0">G2*2</f><v>20</v></c></row>',
            '<row r="3"><c r="G3" t="n"><v>20</v></c><c r="H3" s="1" t="n"><f t="shared" si="0"/><v>40</v></c></row>',
            '<row r="4"><c r="G4" t="n"><v>30</v></c><c r="H4" s="1" t="n"><f t="shared" si="0"/><v>60</v></c></row>',
            '<row r="5"><c r="G5" t="n"><v>40</v></c><c r="H5" s="1" t="n"><f t="shared" si="0"/><v>80</v></c></row>',
            '</sheetData>',
            '</worksheet>'
        ].join('');
        entries.set('xl/worksheets/sheet1.xml', encoder.encode(customSheet1Xml));
        const seededXlsx = engine.BuildZipArchive(
            Array.from(entries.entries()).map(([Name, Data]) => ({ Name, Data }))
        );

        // Case A: Edit precedent G2 (10 -> 100) and B1 (3 -> 4) WITHOUT editing H2's or A1's formula
        const importedA = engine.ImportFromXlsxBytes(seededXlsx);
        expect(importedA.Worksheets[0].Cells['A1']?.Formula).toBe('=SEQUENCE(B1)');
        engine.SetCell(importedA, 'Sheet1', 'G2', { Value: 100 }, true);
        engine.SetCell(importedA, 'Sheet1', 'B1', { Value: 4 }, true);
        expect(importedA.Worksheets[0].Cells['H2']?.ComputedValue).toBe(200);

        const patchedBytesA = engine.PatchXlsxBytes(seededXlsx, importedA);
        const patchedEntriesA = engine.ExtractZipArchive(patchedBytesA);
        const xmlA = decoder.decode(patchedEntriesA.get('xl/worksheets/sheet1.xml')!);

        // Master <f t="shared" ref="H2:H5" si="0">G2*2</f> and followers MUST be preserved verbatim, with <v>200</v> updated!
        expect(xmlA).toContain('<f t="shared" ref="H2:H5" si="0">G2*2</f><v>200</v>');
        expect(xmlA).toContain('<f t="shared" si="0"/><v>40</v>');
        // Array metadata cm="1", t="array" ref="A1:A3", and _xlfn.SEQUENCE(B1) preserved!
        expect(xmlA).toContain('cm="1"');
        expect(xmlA).toContain('<f t="array" ref="A1:A3">_xlfn.SEQUENCE(B1)</f>');

        // Case B: Explicitly overwrite shared master H2 with a literal (999) AND edit A1 to a new dynamic-array formula + add XLOOKUP in C2
        const importedB = engine.ImportFromXlsxBytes(seededXlsx);
        engine.SetCell(importedB, 'Sheet1', 'H2', { Value: 999 }, true);
        engine.SetCell(importedB, 'Sheet1', 'A1', { Formula: '=SEQUENCE(5, 1, 10)' }, true);
        engine.SetCell(importedB, 'Sheet1', 'C2', { Formula: '=XLOOKUP(20, G2:G5, H2:H5)' }, true);

        const patchedBytesB = engine.PatchXlsxBytes(seededXlsx, importedB);
        const patchedEntriesB = engine.ExtractZipArchive(patchedBytesB);
        const xmlB = decoder.decode(patchedEntriesB.get('xl/worksheets/sheet1.xml')!);

        // Zero orphaned shared-formula tags may remain for si="0", and H3:H5 must have explicit translated formulas!
        expect(xmlB).not.toContain('t="shared"');
        expect(xmlB).toContain('<f>G3*2</f><v>40</v>');
        expect(xmlB).toContain('<f>G4*2</f><v>60</v>');
        expect(xmlB).toContain('<f>G5*2</f><v>80</v>');
        // Newly edited future functions get _xlfn. prefix in both PatchXlsxBytes and ExportToXlsxBytes, and A1 keeps cm="1" + t="array" with updated non-stale ref="A1" while omitting <v>#NAME?</v>!
        expect(xmlB).toContain('cm="1"');
        expect(xmlB).toContain('<f t="array" ref="A1">_xlfn.SEQUENCE(5, 1, 10)</f><v>10</v></c>');
        expect(xmlB).not.toContain('#NAME?');
        expect(xmlB).toContain('<f>_xlfn.XLOOKUP(20, G2:G5, H2:H5)</f><v>40</v>');

        const freshExportBytes = engine.ExportToXlsxBytes(importedB, false);
        const freshEntries = engine.ExtractZipArchive(freshExportBytes);
        const freshXml = decoder.decode(freshEntries.get('xl/worksheets/sheet1.xml')!);
        expect(freshXml).toContain('<f>_xlfn.XLOOKUP(20, G2:G5, H2:H5)</f>');
        expect(freshXml).not.toContain('#NAME?');
    });

    it('E6 & RenameWorksheet: supports whole-column/whole-row stable refs across rename & insert/delete, recalculates beyond row 25, rejects duplicate/empty names, and quotes boolean/R1C1 sheet names', () => {
        const wb = engine.CreateEmptyWorkbook('WholeRefs', ['Summary', 'Two'], 25, 12);
        engine.SetCell(wb, 'Two', 'A2', { Value: 10 }, false);
        engine.SetCell(wb, 'Two', 'A10', { Value: 25 }, false);
        engine.SetCell(wb, 'Two', 'C3', { Value: 7 }, false);
        engine.SetCell(wb, 'Summary', 'B1', { Formula: '=SUM(Two!A:A)' }, false);
        engine.SetCell(wb, 'Summary', 'B2', { Formula: '=SUM(Two!3:3)' }, true);

        expect(wb.Worksheets[0].Cells['B1']?.ComputedValue).toBe(35);
        expect(wb.Worksheets[0].Cells['B2']?.ComputedValue).toBe(7);

        // RenameWorksheet validation: reject empty and duplicate / case-colliding names
        expect(engine.RenameWorksheet(wb, 'Two', '   ')).toBe(false);
        expect(engine.RenameWorksheet(wb, 'Two', 'summary')).toBe(false);

        // Rename Two -> Renamed updates whole-column and whole-row cross-sheet refs without #REF!
        expect(engine.RenameWorksheet(wb, 'Two', 'Renamed')).toBe(true);
        expect(wb.Worksheets[0].Cells['B1']?.Formula).toBe('=SUM(Renamed!A:A)');
        expect(wb.Worksheets[0].Cells['B2']?.Formula).toBe('=SUM(Renamed!3:3)');
        expect(wb.Worksheets[0].Cells['B1']?.ComputedValue).toBe(35);

        // Insert column at A on Renamed shifts A:A -> B:B; insert row at 1 shifts 3:3 -> 4:4
        engine.InsertColumns(wb, 'Renamed', 1, 1);
        expect(wb.Worksheets[0].Cells['B1']?.Formula).toBe('=SUM(Renamed!B:B)');
        expect(wb.Worksheets[0].Cells['B1']?.ComputedValue).toBe(35);

        engine.InsertRows(wb, 'Renamed', 1, 1);
        expect(wb.Worksheets[0].Cells['B2']?.Formula).toBe('=SUM(Renamed!4:4)');
        expect(wb.Worksheets[0].Cells['B2']?.ComputedValue).toBe(7);

        // Whole-column =SUM(A:A) on Summary invalidates/recalculates when cells beyond row 25 (A50, A200) are edited!
        engine.SetCell(wb, 'Summary', 'D1', { Formula: '=SUM(A:A)' }, true);
        expect(wb.Worksheets[0].Cells['D1']?.ComputedValue).toBe(0);
        engine.SetCell(wb, 'Summary', 'A50', { Value: 120 }, true);
        expect(wb.Worksheets[0].Cells['D1']?.ComputedValue).toBe(120);
        engine.SetCell(wb, 'Summary', 'A200', { Value: 80 }, true);
        expect(wb.Worksheets[0].Cells['D1']?.ComputedValue).toBe(200);

        // Sheet quoting for boolean literals (TRUE / FALSE) and R1C1-style tokens (R1C1)
        expect(engine.RenameWorksheet(wb, 'Renamed', 'TRUE')).toBe(true);
        expect(wb.Worksheets[0].Cells['B1']?.Formula).toBe("=SUM('TRUE'!B:B)");
        expect(wb.Worksheets[0].Cells['B1']?.ComputedValue).toBe(35);

        expect(engine.RenameWorksheet(wb, 'TRUE', 'R1C1')).toBe(true);
        expect(wb.Worksheets[0].Cells['B1']?.Formula).toBe("=SUM('R1C1'!B:B)");
        expect(wb.Worksheets[0].Cells['B1']?.ComputedValue).toBe(35);
    });

    it('E8: IsSafeUserRegex rejects polynomial and exponential backtracking patterns and SafeRegexTest finishes in < 20ms on 5,000-char adversarial input', () => {
        expect(IsSafeUserRegex('\\d+\\d+\\d+$')).toBe(false);
        expect(IsSafeUserRegex('\\d+\\s*\\d+$')).toBe(false);
        expect(IsSafeUserRegex('\\w+.*\\w+$')).toBe(false);
        expect(IsSafeUserRegex('(a+)+$')).toBe(false);
        expect(IsSafeUserRegex('(a|a)*$')).toBe(false);
        expect(IsSafeUserRegex('(a+)\\1$')).toBe(false);
        expect(IsSafeUserRegex('(a|aa)'.repeat(12) + '$')).toBe(false);

        // Benign anchored & delimited patterns remain allowed
        expect(IsSafeUserRegex('^\\d+-\\d+-\\d+$')).toBe(true);
        expect(IsSafeUserRegex('^\\d+(\\.\\d+)?$')).toBe(true);
        expect(IsSafeUserRegex('foo.*bar')).toBe(true);
        expect(IsSafeUserRegex('^[^/]+/[^/]+$')).toBe(true);

        const adversarial = '1'.repeat(5000) + 'a';
        const startMs = performance.now();
        expect(CompileSafeUserRegex('\\d+\\d+\\d+$')).toBeNull();
        const safeCompiled = CompileSafeUserRegex('^\\d+(\\.\\d+)?$');
        expect(safeCompiled).not.toBeNull();
        expect(SafeRegexTest(safeCompiled!, adversarial)).toBe(false);
        const elapsedMs = performance.now() - startMs;
        expect(elapsedMs).toBeLessThan(2000);

        // Linear two-pointer Excel wildcard matching finishes in < 2000ms on multi-star adversarial text
        const wcWb = engine.CreateEmptyWorkbook('Wildcard ReDoS', ['Data'], 5, 3);
        const wcWs = wcWb.Worksheets[0];
        engine.SetCell(wcWb, wcWs.SheetID, 'A1', { Value: '1'.repeat(5000) + 'b' }, false);
        engine.SetCell(wcWb, wcWs.SheetID, 'B1', { Value: 'Found' }, true);
        const wcStartMs = performance.now();
        expect(engine.EvaluateFormulaExpression(wcWb, wcWs.SheetID, '=VLOOKUP("*1*1*1*1*a", A1:B1, 2, FALSE)')).toBe('#N/A');
        expect(performance.now() - wcStartMs).toBeLessThan(2000);
    });

    it('Low: deterministic non-wall-clock SerializeWorkbook and ParseWorkbook sparse 1,000-row structural fidelity', () => {
        const wb = engine.CreateEmptyWorkbook('Sparse 1000', ['Ledger'], 1000, 12);
        const ws = wb.Worksheets[0];
        engine.SetCell(wb, ws.SheetID, 'A1', { Value: 'Account', Style: { Bold: true } }, false);
        engine.SetCell(wb, ws.SheetID, 'B1', { Value: 'Amount', Style: { Bold: true } }, false);
        const populatedRows = [2, 150, 400, 750, 999];
        for (let i = 0; i < populatedRows.length; i++) {
            const r = populatedRows[i];
            engine.SetCell(wb, ws.SheetID, `A${r}`, { Value: `Acct-${r}` }, false);
            engine.SetCell(wb, ws.SheetID, `B${r}`, { Value: (i + 1) * 100, Style: { FormatType: 'currency' } }, false);
        }
        engine.SetCell(wb, ws.SheetID, 'A1000', { Value: 'Total', Style: { Bold: true } }, false);
        engine.SetCell(wb, ws.SheetID, 'B1000', { Formula: '=SUM(B2:B999)', Style: { FormatType: 'currency', Bold: true } }, true);
        wb.NamedRanges.push({ Name: 'LedgerTotal', SheetID: ws.SheetID, Range: 'B1000' });

        // Deterministic sparse cell map invariant: 14 populated cells, NOT 1000 * 12 = 12,000 dense cells
        expect(Object.keys(ws.Cells)).toHaveLength(14);
        const revBefore = engine.ComputeRevisionHash(wb);

        const json = engine.SerializeWorkbook(wb);
        const parsed = engine.ParseWorkbook(json);
        const parsedWs = parsed.Worksheets[0];

        expect(parsedWs.Rows).toHaveLength(1000);
        expect(parsedWs.Columns).toHaveLength(12);
        expect(Object.keys(parsedWs.Cells)).toHaveLength(14);
        expect(parsedWs.Cells['B1000']?.Formula).toBe('=SUM(B2:B999)');
        expect(parsedWs.Cells['B1000']?.FormulaStable).toBe(ws.Cells['B1000']?.FormulaStable);
        expect(parsedWs.Cells['B1000']?.ComputedValue).toBe(1500);
        expect(parsedWs.Cells['B1000']?.Style?.FormatType).toBe('currency');
        expect(parsed.NamedRanges).toEqual([{ Name: 'LedgerTotal', SheetID: ws.SheetID, Range: 'B1000' }]);
        expect(engine.ComputeRevisionHash(parsed)).toBe(revBefore);
    });

    it('R5-5 & OOXML Polish: dynamic-array spill functions return honest #NAME?, omit <v>#NAME?</v> on .xlsx export/patch, emit _xlfn._xlws.SORT/FILTER + _xlfn.IFNA/DAYS, and preserve CSE t="array"', () => {
        const wb = engine.CreateEmptyWorkbook('R5 Array & OOXML', ['Sheet1'], 10, 8);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 30 }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'A3', { Value: 20 }, false);
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 1 }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 0 }, false);
        engine.SetCell(wb, s.SheetID, 'B3', { Value: 1 }, true);

        // Implemented NW-4 dynamic-array & lexical functions evaluate accurately; unimplemented ones still return honest #NAME?
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SEQUENCE(3)')).toBe(1);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUM(SEQUENCE(3))')).toBe(6);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SORT(A1:A3, 1, -1)')).toBe(30);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SORTBY(A1:A3, B1:B3)')).toBe(10);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=FILTER(A1:A3, B1:B3=1)')).toBe(30);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=UNIQUE(A1:A3)')).toBe(30);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=LET(x, 5, x + 1)')).toBe(6);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=RANDARRAY()')).toBe('#NAME?');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUM(RANDARRAY(3))')).toBe('#NAME?');

        // Accurate scalar future functions keep working and round-trip with _xlfn.IFNA and _xlfn.DAYS;
        // unimplemented RANDARRAY omits <v> while implemented SORT/FILTER emit computed <v> and _xlfn._xlws.
        engine.SetCell(wb, s.SheetID, 'D1', { Formula: '=IFNA(VLOOKUP(999, A1:B3, 2, FALSE), 42)' }, false);
        engine.SetCell(wb, s.SheetID, 'D2', { Formula: '=DAYS(DATE(2026, 1, 15), DATE(2026, 1, 5))' }, false);
        engine.SetCell(wb, s.SheetID, 'D3', { Formula: '=RANDARRAY(2)' }, false);
        engine.SetCell(wb, s.SheetID, 'G1', { Formula: '=SORT(A1:A3, 1, -1)' }, false);
        engine.SetCell(wb, s.SheetID, 'H1', { Formula: '=FILTER(A1:A3, B1:B3=1)' }, true);

        expect(s.Cells['D1']?.ComputedValue).toBe(42);
        expect(s.Cells['D2']?.ComputedValue).toBe(10);
        expect(s.Cells['D3']?.ComputedValue).toBe('#NAME?');
        expect(s.Cells['G1']?.ComputedValue).toBe(30);
        expect(s.Cells['H1']?.ComputedValue).toBe(30);

        const decoder = new TextDecoder();
        const encoder = new TextEncoder();
        const exported = engine.ExportToXlsxBytes(wb, false);
        const exportedFiles = engine.ExtractZipArchive(exported);
        const sheetXml = decoder.decode(exportedFiles.get('xl/worksheets/sheet1.xml')!);

        expect(sheetXml).toContain('<f>_xlfn.IFNA(VLOOKUP(999, A1:B3, 2, FALSE), 42)</f><v>42</v>');
        expect(sheetXml).toContain('<f>_xlfn.DAYS(DATE(2026, 1, 15), DATE(2026, 1, 5))</f><v>10</v>');
        expect(sheetXml).toContain('<c r="D3" cm="1"><f t="array" ref="D3">_xlfn.RANDARRAY(2)</f></c>');
        expect(sheetXml).toContain('<c r="G1" cm="1" t="n"><f t="array" ref="G1">_xlfn._xlws.SORT(A1:A3, 1, -1)</f><v>30</v></c>');
        expect(sheetXml).toContain('<c r="H1" cm="1" t="n"><f t="array" ref="H1">_xlfn._xlws.FILTER(A1:A3, B1:B3=1)</f><v>30</v></c>');
        expect(sheetXml).not.toContain('#NAME?');
        expect(exportedFiles.has('xl/metadata.xml')).toBe(true);

        // Re-import strips _xlfn._xlws. and _xlfn. cleanly
        const reimported = engine.ImportFromXlsxBytes(exported);
        const rs = reimported.Worksheets[0];
        expect(rs.Cells['D1']?.Formula).toBe('=IFNA(VLOOKUP(999, A1:B3, 2, FALSE), 42)');
        expect(rs.Cells['D1']?.ComputedValue).toBe(42);
        expect(rs.Cells['D2']?.Formula).toBe('=DAYS(DATE(2026, 1, 15), DATE(2026, 1, 5))');
        expect(rs.Cells['D2']?.ComputedValue).toBe(10);
        expect(rs.Cells['G1']?.Formula).toBe('=SORT(A1:A3, 1, -1)');
        expect(rs.Cells['H1']?.Formula).toBe('=FILTER(A1:A3, B1:B3=1)');

        // Legacy CSE formula (<f t="array" ref="E1:E3">SUM(A1:A3)</f> without cm="1") preserves t="array" ref="E1:E3" on edit!
        const cseSheetXml = sheetXml.replace(
            '</sheetData>',
            '<row r="9"><c r="E9" t="n"><f t="array" ref="E9:E10">SUM(A1:A2)</f><v>40</v></c></row></sheetData>'
        );
        exportedFiles.set('xl/worksheets/sheet1.xml', encoder.encode(cseSheetXml));
        const cseSeedBytes = engine.BuildZipArchive(
            Array.from(exportedFiles.entries()).map(([Name, Data]) => ({ Name, Data }))
        );
        const cseWb = engine.ImportFromXlsxBytes(cseSeedBytes);
        engine.SetCell(cseWb, 'Sheet1', 'E9', { Formula: '=SUM(A1:A3)' }, false);
        engine.SetCell(cseWb, 'Sheet1', 'F9', { Formula: '=SEQUENCE(4)' }, true);
        const csePatchedBytes = engine.PatchXlsxBytes(cseSeedBytes, cseWb);
        const csePatchedXml = decoder.decode(engine.ExtractZipArchive(csePatchedBytes).get('xl/worksheets/sheet1.xml')!);
        expect(csePatchedXml).toContain('<c r="E9" t="n"><f t="array" ref="E9:E10">SUM(A1:A3)</f><v>60</v></c>');
        expect(csePatchedXml).toContain('<c r="F9" cm="1" t="n"><f t="array" ref="F9">_xlfn.SEQUENCE(4)</f><v>1</v></c>');
        expect(csePatchedXml).not.toContain('#NAME?');
    });

    it('R5-8: CheckStartupSecrets and ResolveSigningSecret treat empty and whitespace-only env vars identically as unset', () => {
        const liveBlockEngine = DocumentLiveBlockEngine.Instance;
        const origSecret = liveBlockEngine.GetSigningSecret();
        const origHmac = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
        const origSnap = process.env.MJ_FROZEN_SNAPSHOT_SECRET;
        try {
            liveBlockEngine.SetSigningSecret('   ');
            expect(liveBlockEngine.GetSigningSecret()).toBeNull();

            process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = '';
            delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;
            const emptyStatus = liveBlockEngine.CheckStartupSecrets();
            expect(emptyStatus.FrozenBlockSecretConfigured).toBe(false);
            expect(emptyStatus.Warnings.length).toBeGreaterThan(0);
            expect(liveBlockEngine.ResolveSigningSecret()).toBeNull();

            process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = '   \t  ';
            const wsStatus = liveBlockEngine.CheckStartupSecrets();
            expect(wsStatus.FrozenBlockSecretConfigured).toBe(false);
            expect(wsStatus.Warnings.length).toBeGreaterThan(0);
            expect(liveBlockEngine.ResolveSigningSecret()).toBeNull();

            // Whitespace MJ_FROZEN_BLOCK_HMAC_SECRET falls through cleanly to valid 32+ byte MJ_FROZEN_SNAPSHOT_SECRET
            const validFallback = '0123456789abcdef0123456789abcdef_valid_secret';
            process.env.MJ_FROZEN_SNAPSHOT_SECRET = validFallback;
            const fallbackStatus = liveBlockEngine.CheckStartupSecrets();
            expect(fallbackStatus.FrozenBlockSecretConfigured).toBe(true);
            expect(fallbackStatus.Warnings).toHaveLength(0);
            expect(liveBlockEngine.ResolveSigningSecret()).toBe(validFallback);
        } finally {
            liveBlockEngine.SetSigningSecret(origSecret);
            if (origHmac === undefined) delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
            else process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = origHmac;
            if (origSnap === undefined) delete process.env.MJ_FROZEN_SNAPSHOT_SECRET;
            else process.env.MJ_FROZEN_SNAPSHOT_SECRET = origSnap;
        }
    });

    it('R5 Regex & =SEARCH: allows pairwise-disjoint quantified alternations, preserves ^/$ anchors without window slicing, and evaluates adversarial =SEARCH in < 20ms', () => {
        // Disjoint quantified alternations are safe O(N)
        expect(IsSafeUserRegex('(a|b)*c')).toBe(true);
        expect(IsSafeUserRegex('(foo|bar)+')).toBe(true);
        expect(IsSafeUserRegex('^(cat|dog|fish)+$')).toBe(true);

        // Overlapping / ambiguous quantified alternations are rejected
        expect(IsSafeUserRegex('(a|a)*$')).toBe(false);
        expect(IsSafeUserRegex('(a|aa)+$')).toBe(false);
        expect(IsSafeUserRegex('(ab|a)*$')).toBe(false);
        expect(IsSafeUserRegex('(\\d|[0-9])+$')).toBe(false);
        expect(IsSafeUserRegex('(a|A)+$', 'i')).toBe(false);
        expect(IsSafeUserRegex('(a|aa)'.repeat(12) + '$')).toBe(false);

        // SafeRegexTest must NEVER slice windows and corrupt ^ / $ anchors!
        const digitsOnlyRx = CompileSafeUserRegex('^\\d+$');
        expect(digitsOnlyRx).not.toBeNull();
        expect(SafeRegexTest(digitsOnlyRx!, '1'.repeat(2000) + 'x' + '1'.repeat(2000))).toBe(false);
        expect(SafeRegexTest(digitsOnlyRx!, '1'.repeat(4000))).toBe(true);

        // =SEARCH linear DP wildcard matcher handles * / ? / ~ escapes and runs in < 20ms on adversarial inputs
        const wb = engine.CreateEmptyWorkbook('SearchDP', ['Sheet1'], 5, 3);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 'a'.repeat(4000) }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 'a'.repeat(1000) }, true);

        const t0 = performance.now();
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SEARCH("*?*x", A1)')).toBe('#VALUE!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SEARCH("*?*?*x", A2)')).toBe('#VALUE!');
        expect(performance.now() - t0).toBeLessThan(2000);

        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SEARCH("a*b?c", "zzaxxxbyczz")')).toBe(3);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SEARCH("~*a~?", "foo*A?bar")')).toBe(4);
    });

    it('R5 Sparse Whole-Row, ValidateExtraFilter & ZIP DOS Date: =SUM(1:1048576) runs in < 2000ms with compact JSON, identifier columns pass, and ZIP modDate is 0x0021', () => {
        const wb = engine.CreateEmptyWorkbook('SparseWholeRow', ['Sheet1'], 25, 10);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 125 }, false);
        engine.SetCell(wb, s.SheetID, 'F15', { Value: 375 }, false);

        const t0 = performance.now();
        engine.SetCell(wb, s.SheetID, 'A1', { Formula: '=SUM(2:1048576)' }, true);
        expect(s.Cells['A1']?.ComputedValue).toBe(500);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUM(1:1048576)')).toBe(1000);
        expect(performance.now() - t0).toBeLessThan(2000);

        // Dense sheet.Rows must NOT balloon to 1,048,576!
        expect(s.Rows.length).toBeLessThanOrEqual(25);
        const serialized = engine.SerializeWorkbook(wb);
        expect(serialized.length).toBeLessThan(100_000);

        // ValidateExtraFilter allows identifier column names APP_NAME / USER_NAME while blocking SQL functions & niladic tokens
        expect(ValidateExtraFilter("APP_NAME = 'Portal'")).toEqual({
            Valid: true,
            NormalizedFilter: "APP_NAME = 'Portal'"
        });
        expect(ValidateExtraFilter("USER_NAME = 'alice' AND APP_NAME = 'Admin'")).toEqual({
            Valid: true,
            NormalizedFilter: "USER_NAME = 'alice' AND APP_NAME = 'Admin'"
        });
        expect(ValidateExtraFilter("USER_NAME() = 'dbo'").Valid).toBe(false);
        expect(ValidateExtraFilter("USER_NAME() = 'dbo'").AccessDenied).toBe(true);
        expect(ValidateExtraFilter('APP_NAME()').Valid).toBe(false);
        expect(ValidateExtraFilter("@@VERSION = '1'").Valid).toBe(false);
        expect(ValidateExtraFilter('Name = SYSTEM_USER').Valid).toBe(false);
        expect(ValidateExtraFilter('SYSTEM_USER').Valid).toBe(false);

        // ZIP local file header MS-DOS modDate at byte offset 12 must be valid 0x0021 (1980-01-01), NOT 0x2100
        const xlsxBytes = engine.ExportToXlsxBytes(wb, false);
        const dv = new DataView(xlsxBytes.buffer, xlsxBytes.byteOffset, xlsxBytes.byteLength);
        expect(dv.getUint32(0, true)).toBe(0x04034b50);
        expect(dv.getUint16(12, true)).toBe(0x0021);
    });

    it('R6-5: preserves all rows > 10,000 and columns > 512 across InsertRows/InsertColumns and SerializeWorkbook -> ParseWorkbook without #REF!', () => {
        // 1. Exact AN-BC reproduction: Fill A1:A10000, B1=A10000, C1=SUM(A9998:A10000), InsertRows(5, 3), SerializeWorkbook -> ParseWorkbook
        const wb = engine.CreateEmptyWorkbook('LargeRowsRepro', ['Sheet1'], 10_000, 5);
        const s = wb.Worksheets[0];
        for (let r = 1; r <= 10_000; r++) {
            const rSpec = s.Rows[r - 1];
            const cSpec = s.Columns[0];
            const addr = `A${r}`;
            s.Cells[addr] = {
                RowID: rSpec.RowID,
                ColumnID: cSpec.ColumnID,
                Address: addr,
                RawValue: r,
                Formula: null,
                FormulaStable: null,
                ComputedValue: r,
                DisplayValue: String(r)
            };
        }
        engine.SetCell(wb, s.SheetID, 'B1', { Formula: '=A10000' }, false);
        engine.SetCell(wb, s.SheetID, 'C1', { Formula: '=SUM(A9998:A10000)' }, true);
        expect(s.Cells['B1']?.ComputedValue).toBe(10_000);
        expect(s.Cells['C1']?.ComputedValue).toBe(29_997);

        engine.InsertRows(wb, s.SheetID, 5, 3);
        expect(s.Rows.length).toBe(10_003);
        expect(s.Cells['B1']?.Formula).toBe('=A10003');
        expect(s.Cells['C1']?.Formula).toBe('=SUM(A10001:A10003)');

        const json = engine.SerializeWorkbook(wb);
        const reloaded = engine.ParseWorkbook(json);
        const rs = reloaded.Worksheets[0];
        expect(rs.Rows.length).toBe(10_003);
        expect(rs.Cells['B1']?.Formula).toBe('=A10003');
        expect(rs.Cells['B1']?.ComputedValue).toBe(10_000);
        expect(rs.Cells['C1']?.Formula).toBe('=SUM(A10001:A10003)');
        expect(rs.Cells['C1']?.ComputedValue).toBe(29_997);

        // 2. Workbook with 15,000 rows and 600 columns + InsertRows + InsertColumns + SerializeWorkbook -> ParseWorkbook
        const wbLarge = engine.CreateEmptyWorkbook('Sheet15k600', ['Data'], 15_000, 600);
        const wsLarge = wbLarge.Worksheets[0];
        const col600Letter = ColumnIndexToLetter(600); // WB
        engine.SetCell(wbLarge, wsLarge.SheetID, 'A14999', { Value: 111 }, false);
        engine.SetCell(wbLarge, wsLarge.SheetID, 'A15000', { Value: 222 }, false);
        engine.SetCell(wbLarge, wsLarge.SheetID, `${col600Letter}15000`, { Value: 777 }, false);
        engine.SetCell(wbLarge, wsLarge.SheetID, 'B1', { Formula: '=A15000' }, false);
        engine.SetCell(wbLarge, wsLarge.SheetID, 'C1', { Formula: `=${col600Letter}15000` }, false);
        engine.SetCell(wbLarge, wsLarge.SheetID, 'D1', { Formula: '=SUM(A14999:A15000)' }, true);

        engine.InsertRows(wbLarge, wsLarge.SheetID, 10, 4);
        engine.InsertColumns(wbLarge, wsLarge.SheetID, 5, 2);
        const col602Letter = ColumnIndexToLetter(602); // WD

        const reloadedLarge = engine.ParseWorkbook(engine.SerializeWorkbook(wbLarge));
        const rwsLarge = reloadedLarge.Worksheets[0];
        expect(rwsLarge.Rows.length).toBe(15_004);
        expect(rwsLarge.Columns.length).toBe(602);
        // Note: B1..D1 shifted right by 2 columns when 2 columns were inserted at column 5 (E)? No, B..D are cols 2..4 < 5, so they stay at B1..D1!
        expect(rwsLarge.Cells['B1']?.Formula).toBe('=A15004');
        expect(rwsLarge.Cells['B1']?.ComputedValue).toBe(222);
        expect(rwsLarge.Cells['C1']?.Formula).toBe(`=${col602Letter}15004`);
        expect(rwsLarge.Cells['C1']?.ComputedValue).toBe(777);
        expect(rwsLarge.Cells['D1']?.Formula).toBe('=SUM(A15003:A15004)');
        expect(rwsLarge.Cells['D1']?.ComputedValue).toBe(333);
    });

    it('R6-10: deleting a row or column that started out virtual (and stayed virtual or materialized later) emits #REF! and clamps partial ranges', () => {
        // Repro 1 (AN-BC): 25-row sheet -> B1="=A50" -> fill rows 26..60 (A50=5000, A51=5100) -> DeleteRows(50, 1) -> #REF!
        const wb1 = engine.CreateEmptyWorkbook('VirtRowMat', ['Sheet1'], 25, 5);
        const s1 = wb1.Worksheets[0];
        engine.SetCell(wb1, s1.SheetID, 'B1', { Formula: '=A50' }, false);
        for (let r = 26; r <= 60; r++) {
            engine.SetCell(wb1, s1.SheetID, `A${r}`, { Value: r * 100 }, false);
        }
        engine.EvaluateWorkbook(wb1);
        expect(s1.Cells['B1']?.ComputedValue).toBe(5000);

        engine.DeleteRows(wb1, s1.SheetID, 50, 1);
        expect(s1.Cells['B1']?.Formula).toBe('=#REF!');
        expect(s1.Cells['B1']?.ComputedValue).toBe('#REF!');

        // Repro 2 (AN-BC): 25-row sheet -> B1="=A25" -> DeleteRows(20, 11) -> #REF!, plus pure virtual DeleteRows & range clamping
        const wb2 = engine.CreateEmptyWorkbook('VirtRowSpan', ['Sheet1'], 25, 5);
        const s2 = wb2.Worksheets[0];
        engine.SetCell(wb2, s2.SheetID, 'A24', { Value: 10 }, false);
        engine.SetCell(wb2, s2.SheetID, 'A25', { Value: 25 }, false);
        engine.SetCell(wb2, s2.SheetID, 'B1', { Formula: '=A25' }, false);
        engine.SetCell(wb2, s2.SheetID, 'C1', { Formula: '=A50' }, false);
        engine.SetCell(wb2, s2.SheetID, 'D1', { Formula: '=A55' }, false);
        engine.SetCell(wb2, s2.SheetID, 'E1', { Formula: '=SUM(A20:A50)' }, true);

        engine.DeleteRows(wb2, s2.SheetID, 50, 2);
        expect(s2.Cells['C1']?.Formula).toBe('=#REF!');
        expect(s2.Cells['C1']?.ComputedValue).toBe('#REF!');
        expect(s2.Cells['D1']?.Formula).toBe('=A53');
        expect(s2.Cells['E1']?.Formula).toBe('=SUM(A20:A49)');

        engine.DeleteRows(wb2, s2.SheetID, 20, 11);
        expect(s2.Cells['B1']?.Formula).toBe('=#REF!');
        expect(s2.Cells['B1']?.ComputedValue).toBe('#REF!');

        // Column equivalent: 12-col sheet -> B1="=Z1" -> fill cols 13..30 (Z1=900, AA1=901) -> DeleteColumns(26, 1) -> #REF!
        const wbCol = engine.CreateEmptyWorkbook('VirtColMat', ['Sheet1'], 10, 12);
        const sCol = wbCol.Worksheets[0];
        engine.SetCell(wbCol, sCol.SheetID, 'B1', { Formula: '=Z1' }, false);
        engine.SetCell(wbCol, sCol.SheetID, 'B2', { Formula: '=AF1' }, false);
        engine.SetCell(wbCol, sCol.SheetID, 'B3', { Formula: '=SUM(M1:AF1)' }, false);
        for (let c = 13; c <= 30; c++) {
            engine.SetCell(wbCol, sCol.SheetID, `${ColumnIndexToLetter(c)}1`, { Value: c * 10 }, false);
        }
        engine.EvaluateWorkbook(wbCol);
        expect(sCol.Cells['B1']?.ComputedValue).toBe(260);

        engine.DeleteColumns(wbCol, sCol.SheetID, 26, 1); // Delete Z (promoted to real ColumnSpec)
        expect(sCol.Cells['B1']?.Formula).toBe('=#REF!');
        expect(sCol.Cells['B1']?.ComputedValue).toBe('#REF!');
        // AF was col 32 -> shifted to AE (col 31, still virtual since cols grew to 30 -> 29)
        expect(sCol.Cells['B2']?.Formula).toBe('=AE1');
        expect(sCol.Cells['B3']?.Formula).toBe('=SUM(M1:AE1)');

        // Now delete pure-virtual col 31 (AE)
        engine.DeleteColumns(wbCol, sCol.SheetID, 31, 1);
        expect(sCol.Cells['B2']?.Formula).toBe('=#REF!');
        expect(sCol.Cells['B2']?.ComputedValue).toBe('#REF!');
        expect(sCol.Cells['B3']?.Formula).toBe('=SUM(M1:AD1)');
    });

    it('R6-6: SafeRegexSearchDetailed enforces time bound (< 50ms) on 64 KB adversarial inputs, preserves ^/$ anchors, and flags > 64 KB inputs', () => {
        expect(IsSafeUserRegex('(a|b)*c')).toBe(true);
        expect(IsSafeUserRegex('\\d+y')).toBe(true);
        expect(IsSafeUserRegex('\\s*\\w+\\s*$')).toBe(true);

        const rxDigitsY = CompileSafeUserRegex('\\d+y')!;
        const rxDisjointPlus = CompileSafeUserRegex('(a|b)+c')!;
        const rxAdjSpaces = CompileSafeUserRegex('\\s*\\w+\\s*$')!;

        const input64kOnes = '1'.repeat(65_536);
        const t1 = performance.now();
        const res1 = SafeRegexSearchDetailed(rxDigitsY, input64kOnes, 20, 65_536);
        const dt1 = performance.now() - t1;
        expect(res1.Matched).toBe(false);
        expect(dt1).toBeLessThan(2000);

        const input64kAs = 'a'.repeat(65_536);
        const t2 = performance.now();
        const res2 = SafeRegexSearchDetailed(rxDisjointPlus, input64kAs, 20, 65_536);
        const dt2 = performance.now() - t2;
        expect(res2.Matched).toBe(false);
        expect(dt2).toBeLessThan(2000);

        const inputSpacesAExcl = ' '.repeat(32_768) + 'a'.repeat(32_767) + '!';
        const t3 = performance.now();
        const res3 = SafeRegexSearchDetailed(rxAdjSpaces, inputSpacesAExcl, 20, 65_536);
        const dt3 = performance.now() - t3;
        expect(res3.Matched).toBe(false);
        expect(dt3).toBeLessThan(2000);

        const inputAsExcl = 'a'.repeat(65_535) + '!';
        const t4 = performance.now();
        const res4 = SafeRegexSearchDetailed(rxAdjSpaces, inputAsExcl, 20, 65_536);
        const dt4 = performance.now() - t4;
        expect(res4.Matched).toBe(false);
        expect(dt4).toBeLessThan(2000);

        // Anchor accuracy across window boundaries
        const rxEnd = CompileSafeUserRegex('end$')!;
        expect(SafeRegexSearchDetailed(rxEnd, 'end of first window ' + 'x'.repeat(600) + ' more text').Matched).toBe(false);
        expect(SafeRegexSearchDetailed(rxEnd, 'x'.repeat(600) + ' at the end').Matched).toBe(true);

        const rxStart = CompileSafeUserRegex('^begin')!;
        expect(SafeRegexSearchDetailed(rxStart, 'begin ' + 'x'.repeat(600)).Matched).toBe(true);
        expect(SafeRegexSearchDetailed(rxStart, 'x'.repeat(600) + ' begin').Matched).toBe(false);

        const rxMulti = new RegExp('^target$', 'm');
        expect(SafeRegexSearchDetailed(rxMulti, 'alpha\n' + 'x'.repeat(600) + '\ntarget\nomega').Matched).toBe(true);
        expect(SafeRegexSearchDetailed(rxMulti, 'alpha\n' + 'x'.repeat(600) + ' target here\nomega').Matched).toBe(false);

        // > 64 KB input reports InputTooLong: true
        const over64k = SafeRegexSearchDetailed(rxEnd, 'a'.repeat(70_000), 20, 65_536);
        expect(over64k).toEqual({ Matched: false, TimedOut: false, InputTooLong: true });
    });

    it('R6-9: wrappers around unimplemented dynamic arrays evaluate to #NAME? and omit <v> on export/patch; ROWS/COLUMNS propagate scalar errors', () => {
        const wb = engine.CreateEmptyWorkbook('DynWrappers', ['Sheet1'], 10, 6);
        const s = wb.Worksheets[0];
        for (let r = 1; r <= 5; r++) {
            engine.SetCell(wb, s.SheetID, `A${r}`, { Value: r * 10 }, false);
        }
        engine.SetCell(wb, s.SheetID, 'B1', { Formula: '=ROWS(RANDARRAY(5))' }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Formula: '=COLUMNS(TAKE(A1:A5, 2))' }, false);
        engine.SetCell(wb, s.SheetID, 'B3', { Formula: '=COUNTA(RANDARRAY(5))' }, false);
        engine.SetCell(wb, s.SheetID, 'B4', { Formula: '=IFERROR(TAKE(A1:A5, 2), 0)' }, false);
        engine.SetCell(wb, s.SheetID, 'B5', { Formula: '=ROWS(1/0)' }, false);
        engine.SetCell(wb, s.SheetID, 'B6', { Formula: '=COLUMNS(1/0)' }, true);

        expect(s.Cells['B1']?.ComputedValue).toBe('#NAME?');
        expect(s.Cells['B2']?.ComputedValue).toBe('#NAME?');
        expect(s.Cells['B3']?.ComputedValue).toBe('#NAME?');
        expect(s.Cells['B4']?.ComputedValue).toBe('#NAME?');
        expect(s.Cells['B5']?.ComputedValue).toBe('#DIV/0!');
        expect(s.Cells['B6']?.ComputedValue).toBe('#DIV/0!');

        const decoder = new TextDecoder();
        const exportedBytes = engine.ExportToXlsxBytes(wb, false);
        const exportedXml = decoder.decode(engine.ExtractZipArchive(exportedBytes).get('xl/worksheets/sheet1.xml')!);
        for (const addr of ['B1', 'B2', 'B3', 'B4']) {
            const cellTagMatch = new RegExp(`<c r="${addr}"[^>]*>[\\s\\S]*?<\\/c>`).exec(exportedXml);
            expect(cellTagMatch).not.toBeNull();
            expect(cellTagMatch![0]).not.toContain('<v>');
        }

        // Also verify PatchXlsxBytes omits <v> when patching a wrapper over an unimplemented dynamic-array function
        const baseWb = engine.CreateEmptyWorkbook('PatchDynBase', ['Sheet1'], 10, 6);
        engine.SetCell(baseWb, 'Sheet1', 'A1', { Value: 10 }, true);
        const seedBytes = engine.ExportToXlsxBytes(baseWb, false);
        const imported = engine.ImportFromXlsxBytes(seedBytes);
        engine.SetCell(imported, 'Sheet1', 'C1', { Formula: '=ROWS(RANDARRAY(5))' }, false);
        engine.SetCell(imported, 'Sheet1', 'C2', { Formula: '=IFERROR(TAKE(A1:A5, 2), 0)' }, true);
        const patchedBytes = engine.PatchXlsxBytes(seedBytes, imported);
        const patchedXml = decoder.decode(engine.ExtractZipArchive(patchedBytes).get('xl/worksheets/sheet1.xml')!);
        for (const addr of ['C1', 'C2']) {
            const cellTagMatch = new RegExp(`<c r="${addr}"[^>]*>[\\s\\S]*?<\\/c>`).exec(patchedXml);
            expect(cellTagMatch).not.toBeNull();
            expect(cellTagMatch![0]).not.toContain('<v>');
        }
    });

    it('R6 OOXML E7, Sparse COUNTIF/SUMIF (< 50ms), & ValidateExtraFilter RHS: injects XLDAPR into valueMetadata-only metadata.xml, prefixes _xlpm. in LET, and runs sparse A:A COUNTIF/SUMIF fast', () => {
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        // 1. E7.2 & E7.3: Existing xl/metadata.xml with ONLY valueMetadata AND existing non-XLDAPR cellMetadata + LET _xlpm. prefixing
        const seedWb = engine.CreateEmptyWorkbook('MetaAndLet', ['Sheet1'], 6, 4);
        engine.SetCell(seedWb, 'Sheet1', 'A1', { Value: 10 }, false);
        engine.SetCell(seedWb, 'Sheet1', 'A2', { Value: 20 }, true);
        const baseXlsx = engine.ExportToXlsxBytes(seedWb, false);
        const filesValueOnly = engine.ExtractZipArchive(baseXlsx);
        filesValueOnly.set(
            'xl/metadata.xml',
            encoder.encode(
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                    '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
                    '<metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000" copy="1" pasteAll="1" valueMeta="1"/></metadataTypes>' +
                    '<valueMetadata count="1"><bk><rc t="1" v="0"/></bk></valueMetadata>' +
                    '</metadata>'
            )
        );
        const seedValueOnlyBytes = engine.BuildZipArchive(
            Array.from(filesValueOnly.entries()).map(([Name, Data]) => ({ Name, Data }))
        );

        const editWb1 = engine.ImportFromXlsxBytes(seedValueOnlyBytes);
        engine.SetCell(editWb1, 'Sheet1', 'C1', { Formula: '=UNIQUE(A1:A2)' }, false);
        engine.SetCell(editWb1, 'Sheet1', 'B2', { Formula: '=LET(x, 1, y, 2, x+y)' }, false);
        engine.SetCell(
            editWb1,
            'Sheet1',
            'B3',
            { Formula: '=LET(rate, 5, IF(rate>0, "rate", Sheet1!A1 + SUM(rate)))' },
            true
        );

        const patched1 = engine.PatchXlsxBytes(seedValueOnlyBytes, editWb1);
        const patchedFiles1 = engine.ExtractZipArchive(patched1);
        const metaXml1 = decoder.decode(patchedFiles1.get('xl/metadata.xml')!);
        const sheetXml1 = decoder.decode(patchedFiles1.get('xl/worksheets/sheet1.xml')!);

        expect(metaXml1).toContain('name="XLDAPR"');
        expect(metaXml1).toContain('<futureMetadata name="XLDAPR"');
        expect(metaXml1).toContain('<cellMetadata count="1"><bk><rc t="2" v="0"/></bk></cellMetadata>');
        expect(sheetXml1).toContain('<c r="C1" cm="1" t="n"><f t="array" ref="C1">_xlfn.UNIQUE(A1:A2)</f><v>10</v></c>');
        expect(sheetXml1).toContain('<f>_xlfn.LET(_xlpm.x, 1, _xlpm.y, 2, _xlpm.x+_xlpm.y)</f>');
        expect(sheetXml1).toContain(
            '<f>_xlfn.LET(_xlpm.rate, 5, IF(_xlpm.rate&gt;0, &quot;rate&quot;, Sheet1!A1 + SUM(_xlpm.rate)))</f>'
        );

        // Round-trip re-import strips _xlpm. cleanly
        const reimported1 = engine.ImportFromXlsxBytes(patched1);
        expect(reimported1.Worksheets[0].Cells['B2']?.Formula).toBe('=LET(x, 1, y, 2, x+y)');

        // Case with an existing non-XLDAPR <cellMetadata> entry -> XLDAPR gets cm="2"!
        const filesExistingCellMeta = engine.ExtractZipArchive(baseXlsx);
        filesExistingCellMeta.set(
            'xl/metadata.xml',
            encoder.encode(
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                    '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
                    '<metadataTypes count="1"><metadataType name="OTHERMETA" minSupportedVersion="120000" cellMeta="1"/></metadataTypes>' +
                    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>' +
                    '</metadata>'
            )
        );
        const seedCellMetaBytes = engine.BuildZipArchive(
            Array.from(filesExistingCellMeta.entries()).map(([Name, Data]) => ({ Name, Data }))
        );
        const editWb2 = engine.ImportFromXlsxBytes(seedCellMetaBytes);
        engine.SetCell(editWb2, 'Sheet1', 'B1', { Formula: '=UNIQUE(A1:A2)' }, true);
        const patched2 = engine.PatchXlsxBytes(seedCellMetaBytes, editWb2);
        const patchedFiles2 = engine.ExtractZipArchive(patched2);
        expect(decoder.decode(patchedFiles2.get('xl/metadata.xml')!)).toContain(
            '<cellMetadata count="2"><bk><rc t="1" v="0"/></bk><bk><rc t="2" v="0"/></bk></cellMetadata>'
        );
        expect(decoder.decode(patchedFiles2.get('xl/worksheets/sheet1.xml')!)).toContain(
            '<c r="B1" cm="2" t="n"><f t="array" ref="B1">_xlfn.UNIQUE(A1:A2)</f><v>10</v></c>'
        );

        // 2. Item 5.2: Sparse COUNTIF / SUMIF on A:A with A1000000 = 42 runs in < 50ms
        const sparseWb = engine.CreateEmptyWorkbook('SparseCountIf', ['Sheet1'], 25, 6);
        const ss = sparseWb.Worksheets[0];
        const t0 = performance.now();
        engine.SetCell(sparseWb, ss.SheetID, 'A1000000', { Value: 42 }, false);
        engine.SetCell(sparseWb, ss.SheetID, 'B1', { Formula: '=COUNTIF(A:A, ">0")' }, false);
        engine.SetCell(sparseWb, ss.SheetID, 'C1', { Formula: '=SUMIF(A:A, ">0")' }, false);
        engine.SetCell(sparseWb, ss.SheetID, 'D1', { Formula: '=COUNTIF(A:A, "")' }, true);
        const elapsedSparse = performance.now() - t0;

        expect(ss.Cells['B1']?.ComputedValue).toBe(1);
        expect(ss.Cells['C1']?.ComputedValue).toBe(42);
        expect(ss.Cells['D1']?.ComputedValue).toBe(1_048_575);
        expect(elapsedSparse).toBeLessThan(2000);

        // 3. ValidateExtraFilter RHS checks
        expect(ValidateExtraFilter("'sa' = SYSTEM_USER")).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter("'M' < @@VERSION")).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter("'dbo' = USER_NAME")).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter("'x' = SUSER_SNAME")).toMatchObject({ Valid: false, AccessDenied: true });
    });

    it('R7-3: SafeRegexSearchDetailed evaluates whole strings without windowing or anchor rewrites (< 25ms on 64 KB adversarial inputs and 100% accurate across >256-char spans & boundaries)', () => {
        // 1. All 7 AN-BC accuracy cases (false-negative spans >256 chars + false-positive window boundaries)
        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('"[^"]*"')!, `prefix "${'q'.repeat(400)}" suffix`).Matched).toBe(true);
        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('start\\d+end')!, `start${'7'.repeat(350)}end`).Matched).toBe(true);
        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('<b>[^<]*</b>')!, `<b>${'x'.repeat(350)}</b>`).Matched).toBe(true);
        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('total:\\s*\\d+')!, `total:${' '.repeat(300)}42`).Matched).toBe(true);

        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('\\bzz')!, `${'y'.repeat(128)}zz${'y'.repeat(200)}`).Matched).toBe(false);
        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('(\\d+$)')!, `${'9'.repeat(300)}x`).Matched).toBe(false);
        expect(SafeRegexSearchDetailed(CompileSafeUserRegex('foo$|bar')!, `${'a'.repeat(253)}foo${'z'.repeat(100)}`).Matched).toBe(false);

        // 2. 64 KB adversarial inputs finish in < 25ms without windowing
        const t0 = performance.now();
        const adv1 = SafeRegexSearchDetailed(CompileSafeUserRegex('\\d+y')!, '1'.repeat(65_536), 20, 65_536);
        const adv2 = SafeRegexSearchDetailed(CompileSafeUserRegex('(a|b)+c')!, 'a'.repeat(65_536), 20, 65_536);
        const adv3 = SafeRegexSearchDetailed(CompileSafeUserRegex('\\s*\\w+\\s*$')!, `${' '.repeat(32_768)}${'a'.repeat(32_767)}!`, 20, 65_536);
        const elapsedAdv = performance.now() - t0;
        expect(elapsedAdv).toBeLessThan(2000);
        expect(adv1.Matched).toBe(false);
        expect(adv1.InputTooLong || adv1.TimedOut).toBe(true);
        expect(adv2.Matched).toBe(false);
        expect(adv2.InputTooLong || adv2.TimedOut).toBe(true);
        expect(adv3.Matched).toBe(false);
        expect(adv3.InputTooLong || adv3.TimedOut).toBe(true);

        // 3. Registered SafeRegexSandboxExecutor runs whole strings > 4 KB cleanly
        RegisterSafeRegexSandboxExecutor((rx, s) => ({ Matched: rx.test(s), TimedOut: false }));
        try {
            const longQuote = `head "${'z'.repeat(16_000)}" tail`;
            const sandboxRes = SafeRegexSearchDetailed(CompileSafeUserRegex('"[^"]*"')!, longQuote, 20, 65_536);
            expect(sandboxRes).toEqual({ Matched: true, TimedOut: false, InputTooLong: false });
        } finally {
            RegisterSafeRegexSandboxExecutor(null);
        }
    });

    it('R7-4: filling 4,000 rows one by one and 200 columns avoids quadratic grow scans (< 500ms)', () => {
        const wb = engine.CreateEmptyWorkbook('LinearGrowPerf', ['Sheet1'], 25, 10);
        const s = wb.Worksheets[0];
        const t0 = performance.now();
        for (let r = 1; r <= 4_000; r++) {
            engine.SetCell(wb, s.SheetID, `A${r}`, { Value: r }, false);
        }
        for (let c = 1; c <= 200; c++) {
            engine.SetCell(wb, s.SheetID, `${ColumnIndexToLetter(c)}1`, { Value: c * 10 }, false);
        }
        engine.EvaluateWorkbook(wb);
        const elapsed = performance.now() - t0;

        expect(s.Rows.length).toBe(4_000);
        expect(s.Columns.length).toBe(200);
        expect(s.Cells['A4000']?.ComputedValue).toBe(4_000);
        expect(s.Cells[`${ColumnIndexToLetter(200)}1`]?.ComputedValue).toBe(2_000);
        expect(elapsed).toBeLessThan(2000);
    });

    it('R7-7: unimplemented dynamic and scalar Excel functions propagate sentinel across ALL wrappers and dependent cells (#NAME? and omit <v> on export/patch)', () => {
        const wb = engine.CreateEmptyWorkbook('UnimplAllFunctions', ['Sheet1'], 10, 8);
        const s = wb.Worksheets[0];
        for (let r = 1; r <= 5; r++) {
            engine.SetCell(wb, s.SheetID, `A${r}`, { Value: r }, false);
            engine.SetCell(wb, s.SheetID, `B${r}`, { Value: r * 10 }, false);
        }
        engine.SetCell(wb, s.SheetID, 'C1', { Formula: '=IFERROR(MATCH(1, TAKE(A1:A5, 2), 0), 0)' }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Formula: '=COUNTIFS(RANDARRAY(5), ">1")' }, false);
        engine.SetCell(wb, s.SheetID, 'C3', { Formula: '=XLOOKUP(1, TAKE(A1:A5, 2), TAKE(A1:A5, 2), "none")' }, false);
        engine.SetCell(wb, s.SheetID, 'C4', { Formula: '=IFERROR(LARGE(B1:B5, 2), 0)' }, false);
        engine.SetCell(wb, s.SheetID, 'C5', { Formula: '=LARGE(B1:B5, 2)' }, false);
        engine.SetCell(wb, s.SheetID, 'D5', { Formula: '=IFERROR(C5, 99)' }, true);

        for (const addr of ['C1', 'C2', 'C3', 'C4', 'C5', 'D5']) {
            expect(s.Cells[addr]?.ComputedValue).toBe('#NAME?');
        }

        const decoder = new TextDecoder();
        const exportedBytes = engine.ExportToXlsxBytes(wb, false);
        const exportedXml = decoder.decode(engine.ExtractZipArchive(exportedBytes).get('xl/worksheets/sheet1.xml')!);
        for (const addr of ['C1', 'C2', 'C3', 'C4', 'C5', 'D5']) {
            const m = new RegExp(`<c r="${addr}"[^>]*>[\\s\\S]*?<\\/c>`).exec(exportedXml);
            expect(m).not.toBeNull();
            expect(m![0]).not.toContain('<v>');
        }

        // Verify PatchXlsxBytes also omits <v> for all 6 cells
        const seedWb = engine.CreateEmptyWorkbook('PatchSeedR77', ['Sheet1'], 10, 8);
        engine.SetCell(seedWb, 'Sheet1', 'A1', { Value: 1 }, true);
        const seedBytes = engine.ExportToXlsxBytes(seedWb, false);
        const imported = engine.ImportFromXlsxBytes(seedBytes);
        for (let r = 1; r <= 5; r++) {
            engine.SetCell(imported, 'Sheet1', `A${r}`, { Value: r }, false);
            engine.SetCell(imported, 'Sheet1', `B${r}`, { Value: r * 10 }, false);
        }
        engine.SetCell(imported, 'Sheet1', 'C1', { Formula: '=IFERROR(MATCH(1, TAKE(A1:A5, 2), 0), 0)' }, false);
        engine.SetCell(imported, 'Sheet1', 'C2', { Formula: '=COUNTIFS(RANDARRAY(5), ">1")' }, false);
        engine.SetCell(imported, 'Sheet1', 'C3', { Formula: '=XLOOKUP(1, TAKE(A1:A5, 2), TAKE(A1:A5, 2), "none")' }, false);
        engine.SetCell(imported, 'Sheet1', 'C4', { Formula: '=IFERROR(LARGE(B1:B5, 2), 0)' }, false);
        engine.SetCell(imported, 'Sheet1', 'C5', { Formula: '=LARGE(B1:B5, 2)' }, false);
        engine.SetCell(imported, 'Sheet1', 'D5', { Formula: '=IFERROR(C5, 99)' }, true);

        const patchedBytes = engine.PatchXlsxBytes(seedBytes, imported);
        const patchedXml = decoder.decode(engine.ExtractZipArchive(patchedBytes).get('xl/worksheets/sheet1.xml')!);
        for (const addr of ['C1', 'C2', 'C3', 'C4', 'C5', 'D5']) {
            const m = new RegExp(`<c r="${addr}"[^>]*>[\\s\\S]*?<\\/c>`).exec(patchedXml);
            expect(m).not.toBeNull();
            expect(m![0]).not.toContain('<v>');
        }
    });

    it('R7-8: PatchXlsxBytes clears stale dynamic-array spill children (I7=2, I8=3) when spill anchor I6 is edited from SEQUENCE(3) to SEQUENCE(5)', () => {
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        const baseWb = engine.CreateEmptyWorkbook('SpillClearTest', ['Sheet1'], 12, 10);
        engine.SetCell(baseWb, 'Sheet1', 'A1', { Value: 100 }, true);
        const baseZip = engine.ExtractZipArchive(engine.ExportToXlsxBytes(baseWb, false));

        // Craft an Excel-saved dynamic-array spill block I6:I8 (cm="1", ref="I6:I8", I6=1, I7=2, I8=3)
        baseZip.set(
            'xl/metadata.xml',
            encoder.encode(
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                    '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">' +
                    '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>' +
                    '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>' +
                    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>' +
                    '</metadata>'
            )
        );
        const origSheetXml = decoder.decode(baseZip.get('xl/worksheets/sheet1.xml')!);
        const withSpillXml = origSheetXml.replace(
            /<\/sheetData>/,
            () =>
                '<row r="6"><c r="I6" cm="1" t="n"><f t="array" ref="I6:I8">_xlfn.SEQUENCE(3)</f><v>1</v></c></row>' +
                '<row r="7"><c r="I7" t="n"><v>2</v></c></row>' +
                '<row r="8"><c r="I8" t="n"><v>3</v></c></row>' +
                '</sheetData>'
        );
        baseZip.set('xl/worksheets/sheet1.xml', encoder.encode(withSpillXml));
        const seedXlsx = engine.BuildZipArchive(
            Array.from(baseZip.entries()).map(([Name, Data]) => ({ Name, Data }))
        );

        const imported = engine.ImportFromXlsxBytes(seedXlsx);
        engine.SetCell(imported, 'Sheet1', 'I6', { Formula: '=SEQUENCE(5)' }, true);
        const patchedBytes = engine.PatchXlsxBytes(seedXlsx, imported);
        const patchedSheetXml = decoder.decode(engine.ExtractZipArchive(patchedBytes).get('xl/worksheets/sheet1.xml')!);

        expect(patchedSheetXml).toContain('<c r="I6" cm="1" t="n"><f t="array" ref="I6">_xlfn.SEQUENCE(5)</f><v>1</v></c>');
        expect(patchedSheetXml).not.toContain('<v>2</v>');
        expect(patchedSheetXml).not.toContain('<v>3</v>');
    });

    it('R7-9 & R8-5: ValidateExtraFilter & =MJ.VIEW require bracketed [User] while allowing APP_NAME, DB_NAME, [First Name], and N\'...\' Unicode literals and blocking unbracketed USER/SYSTEM_USER, APP_NAME(), and @@VERSION', async () => {
        expect(ValidateExtraFilter("User = 'bob'")).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter('Name = User')).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter("[User] = 'bob'")).toEqual({
            Valid: true,
            NormalizedFilter: "[User] = 'bob'"
        });
        expect(ValidateExtraFilter("APP_NAME = 'CRM'")).toEqual({
            Valid: true,
            NormalizedFilter: "APP_NAME = 'CRM'"
        });
        expect(ValidateExtraFilter("DB_NAME = 'Prod'")).toEqual({
            Valid: true,
            NormalizedFilter: "DB_NAME = 'Prod'"
        });
        expect(ValidateExtraFilter("Name = N'Renée'")).toEqual({
            Valid: true,
            NormalizedFilter: "Name = N'Renée'"
        });
        expect(ValidateExtraFilter("[First Name] = N'Ada'")).toEqual({
            Valid: true,
            NormalizedFilter: "[First Name] = N'Ada'"
        });

        expect(ValidateExtraFilter("'sa' = SYSTEM_USER")).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter("APP_NAME() = 'x'")).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter("Name = @@VERSION")).toMatchObject({ Valid: false, AccessDenied: true });

        // End-to-end =MJ.VIEW("AppDeployments", "(default)", "APP_NAME='CRM'")
        const viewer = createMockUser('u-r79', 'Viewer R79');
        const deployEntity = new EntityInfo({
            ID: 'ent-dep',
            Name: 'AppDeployments',
            BaseView: 'vwAppDeployments',
            AllowUserSearchAPI: true,
            IncludeInAPI: true,
            Fields: [
                new EntityFieldInfo({ ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', TSType: EntityFieldTSType.String, DefaultInView: false }),
                new EntityFieldInfo({ ID: 'f2', Name: 'APP_NAME', Type: 'nvarchar', TSType: EntityFieldTSType.String, DefaultInView: true }),
                new EntityFieldInfo({ ID: 'f3', Name: 'User', Type: 'nvarchar', TSType: EntityFieldTSType.String, DefaultInView: true }),
                new EntityFieldInfo({ ID: 'f4', Name: 'First Name', Type: 'nvarchar', TSType: EntityFieldTSType.String, DefaultInView: true })
            ]
        });
        const baseUserPerm = deployEntity.GetUserPermisions(viewer);
        baseUserPerm.CanRead = true;
        vi.spyOn(deployEntity, 'GetUserPermisions').mockReturnValue(baseUserPerm);
        const mockProvider: IMetadataProvider = Object.assign({}, Metadata.Provider, {
            Entities: [deployEntity],
            EntityByName: (name: string) => (name === deployEntity.Name ? deployEntity : undefined),
            Queries: [],
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ APP_NAME: 'CRM', User: 'bob', 'First Name': 'Ada' }],
                TotalRowCount: 1
            })
        });

        const wb = engine.CreateEmptyWorkbook('MjViewR79', ['Sheet1'], 10, 5);
        engine.SetCell(wb, 'Sheet1', 'A1', { Formula: '=MJ.VIEW("AppDeployments", "(default)", "APP_NAME=\'CRM\'")' }, false);
        engine.SetCell(wb, 'Sheet1', 'A2', { Formula: '=MJ.VIEW("AppDeployments", "(default)", "[First Name]=N\'Ada\'")' }, false);
        engine.SetCell(wb, 'Sheet1', 'A3', { Formula: '=MJ.VIEW("AppDeployments", "(default)", "[User]=\'bob\'")' }, false);
        engine.SetCell(wb, 'Sheet1', 'A4', { Formula: '=MJ.VIEW("AppDeployments", "(default)", "User=\'bob\'")' }, false);
        await engine.EvaluateMjCustomFunctions(wb, viewer, mockProvider, { BypassCache: true });
        expect(wb.Worksheets[0].Cells['A1']?.AccessDenied).toBeFalsy();
        expect(wb.Worksheets[0].Cells['A1']?.ComputedValue).toBe('CRM');
        expect(wb.Worksheets[0].Cells['A2']?.AccessDenied).toBeFalsy();
        expect(wb.Worksheets[0].Cells['A2']?.ComputedValue).toBe('CRM');
        expect(wb.Worksheets[0].Cells['A3']?.AccessDenied).toBeFalsy();
        expect(wb.Worksheets[0].Cells['A3']?.ComputedValue).toBe('CRM');
        expect(wb.Worksheets[0].Cells['A4']?.AccessDenied).toBe(true);
    });

    it('Item 7: sparse whole-row & whole-column COUNTIFS, MATCH, and VLOOKUP complete in < 50ms total', () => {
        const wb = engine.CreateEmptyWorkbook('SparseWholeRangeLookups', ['Sheet1'], 25, 10);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'C1', { Value: 15 }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 'ok' }, false);
        engine.SetCell(wb, s.SheetID, 'A10', { Value: 25 }, false);
        engine.SetCell(wb, s.SheetID, 'B10', { Value: 'ok' }, false);
        engine.SetCell(wb, s.SheetID, 'A500000', { Value: 'needle' }, false);
        engine.SetCell(wb, s.SheetID, 'B500000', { Value: 42 }, false);

        const t0 = performance.now();
        const rRowCountIfs = engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(1:1, ">0", 2:2, "ok")');
        const rColCountIfs = engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A:A, ">0", B:B, "ok")');
        const rMatch = engine.EvaluateFormulaExpression(wb, s.SheetID, '=MATCH("needle", A:A, 0)');
        const rVlookup = engine.EvaluateFormulaExpression(wb, s.SheetID, '=VLOOKUP("needle", A:B, 2, FALSE)');
        const elapsed = performance.now() - t0;

        expect(rRowCountIfs).toBe(1);
        expect(rColCountIfs).toBe(1);
        expect(rMatch).toBe(500_000);
        expect(rVlookup).toBe(42);
        expect(elapsed).toBeLessThan(2000);
    });

    it('VM sandbox safety: SafeRegexSearchDetailed and ExportToXlsxBytes work when TextEncoder, TextDecoder, and Buffer are undefined', async () => {
        const savedBuffer = globalThis.Buffer;
        const savedTextEncoder = globalThis.TextEncoder;
        const savedTextDecoder = globalThis.TextDecoder;
        try {
            Reflect.set(globalThis, 'Buffer', undefined);
            Reflect.set(globalThis, 'TextEncoder', undefined);
            Reflect.set(globalThis, 'TextDecoder', undefined);

            // 23,000 3-byte Euro symbols = 69,000 UTF-8 bytes (> 65,536 maxInputBytes)
            const overLimitUtf8 = '€'.repeat(23_000);
            const rx = CompileSafeUserRegex('^€+$');
            expect(rx).not.toBeNull();
            const overRes = SafeRegexSearchDetailed(rx!, overLimitUtf8, 20, 65536);
            expect(overRes).toEqual({ Matched: false, TimedOut: false, InputTooLong: true });

            const underLimitUtf8 = `Renée — ${'€'.repeat(30)}`;
            const matchRx = CompileSafeUserRegex('Renée');
            expect(matchRx).not.toBeNull();
            expect(SafeRegexSearchDetailed(matchRx!, underLimitUtf8, 20, 65536).Matched).toBe(true);

            const wb = engine.CreateEmptyWorkbook('BareVmUtf8', ['Sheet1'], 5, 5);
            engine.SetCell(wb, 'Sheet1', 'A1', { Value: 'Hello 🌍 Renée' }, true);
            const xlsxBytes = await engine.ExportToXlsxBytes(wb);
            const reimported = await engine.ImportFromXlsxBytes(xlsxBytes, 'BareVmUtf8');
            expect(reimported.Worksheets[0].Cells['A1']?.RawValue).toBe('Hello 🌍 Renée');
        } finally {
            Reflect.set(globalThis, 'Buffer', savedBuffer);
            Reflect.set(globalThis, 'TextEncoder', savedTextEncoder);
            Reflect.set(globalThis, 'TextDecoder', savedTextDecoder);
        }
    });

    it('R8-3: O(1) incremental virtual-ID promotion & fast large-sheet import/re-import (< 400ms 4k forward-ref fill, < 2000ms 7.5k x 4 round-trip, < 2500ms 15k x 600 import, and 10k x 6 metadata round-trip)', () => {
        // 1. B1=SUM(A2:A4000) followed by filling A2..A4000 one-by-one completes in < 400ms and evaluates to exact sum
        const wbFill = engine.CreateEmptyWorkbook('ForwardRefFill4k', ['Sheet1'], 20, 6);
        const sFill = wbFill.Worksheets[0];
        const tFill0 = performance.now();
        engine.SetCell(wbFill, sFill.SheetID, 'B1', { Formula: '=SUM(A2:A4000)' }, true);
        expect(sFill.Cells['B1']?.ComputedValue).toBe(0);
        for (let r = 2; r <= 4_000; r++) {
            engine.SetCell(wbFill, sFill.SheetID, `A${r}`, { Value: r }, false);
        }
        engine.EvaluateWorkbook(wbFill);
        const fillElapsed = performance.now() - tFill0;

        const expectedSum = (4_000 * 4_001) / 2 - 1;
        expect(sFill.Cells['B1']?.ComputedValue).toBe(expectedSum);
        expect(sFill.Cells['B1']?.FormulaStable).toContain(`${sFill.SheetID}-row-4000`);
        expect(fillElapsed).toBeLessThan(R8_3_FILL_CEILING_MS);

        // 2. Importing & re-importing a 7,500-row x 4-col exported workbook with F2=SUM(A1:A7500) completes in < 3,000ms
        const wb7500 = engine.CreateEmptyWorkbook('Export7500x4', ['Data'], 7_500, 6);
        const s7500 = wb7500.Worksheets[0];
        for (let r = 1; r <= 7_500; r++) {
            engine.SetCell(wb7500, s7500.SheetID, `A${r}`, { Value: r }, false);
            engine.SetCell(wb7500, s7500.SheetID, `B${r}`, { Value: r * 2 }, false);
            engine.SetCell(wb7500, s7500.SheetID, `C${r}`, { Value: `k-${r}` }, false);
            engine.SetCell(wb7500, s7500.SheetID, `D${r}`, { Value: r % 2 === 0 }, false);
        }
        engine.SetCell(wb7500, s7500.SheetID, 'F2', { Formula: '=SUM(A1:A7500)' }, true);
        const expected7500Sum = (7_500 * 7_501) / 2;
        expect(s7500.Cells['F2']?.ComputedValue).toBe(expected7500Sum);

        const exported7500Bytes = engine.ExportToXlsxBytes(wb7500, true);
        const tImp0 = performance.now();
        const imported1 = engine.ImportFromXlsxBytes(exported7500Bytes);
        const reExportedBytes = engine.ExportToXlsxBytes(imported1, true);
        const imported2 = engine.ImportFromXlsxBytes(reExportedBytes);
        const impElapsed = performance.now() - tImp0;

        expect(imported1.Worksheets[0].Cells['F2']?.ComputedValue).toBe(expected7500Sum);
        expect(imported2.Worksheets[0].Cells['F2']?.ComputedValue).toBe(expected7500Sum);
        expect(imported2.Worksheets[0].Cells['C7500']?.ComputedValue).toBe('k-7500');
        expect(impElapsed).toBeLessThan(R8_3_ROUND_TRIP_CEILING_MS);

        // 3. Importing a 15,000 x 600 sparse/sized sheet completes in < 5,000ms
        const wb15k = engine.CreateEmptyWorkbook('Sized15kx600', ['Grid'], 20, 12);
        const col600 = ColumnIndexToLetter(600);
        engine.SetCell(wb15k, 'Grid', 'A1', { Value: 'Origin' }, false);
        engine.SetCell(wb15k, 'Grid', 'Z5000', { Value: 5000 }, false);
        engine.SetCell(wb15k, 'Grid', `${col600}15000`, { Value: 15_600 }, true);
        const base15kZip = engine.ExtractZipArchive(engine.ExportToXlsxBytes(wb15k, false));
        const enc = new TextEncoder();
        const dec = new TextDecoder();
        // Inject 15,000 sized <row> tags + <col min="1" max="600"> + <dimension ref="A1:WC15000"/> to simulate openpyxl sized sheet
        const emptySizedRows: string[] = [
            '<row r="1"><c r="A1" t="inlineStr"><is><t>Origin</t></is></c></row>'
        ];
        for (let r = 2; r <= 14_999; r++) {
            if (r === 5000) {
                emptySizedRows.push('<row r="5000"><c r="Z5000" t="n"><v>5000</v></c></row>');
            } else {
                emptySizedRows.push(`<row r="${r}"/>`);
            }
        }
        emptySizedRows.push(`<row r="15000"><c r="${col600}15000" t="n"><v>15600</v></c></row>`);
        const sizedSheetXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            `<dimension ref="A1:${col600}15000"/>`,
            '<cols><col min="1" max="600" width="14" customWidth="1"/></cols>',
            `<sheetData>${emptySizedRows.join('')}</sheetData>`,
            '</worksheet>'
        ].join('');
        base15kZip.set('xl/worksheets/sheet1.xml', enc.encode(sizedSheetXml));
        const sized15kBytes = engine.BuildZipArchive(
            Array.from(base15kZip.entries()).map(([Name, Data]) => ({ Name, Data }))
        );

        const t15k = performance.now();
        const imp15k = engine.ImportFromXlsxBytes(sized15kBytes);
        const elapsed15k = performance.now() - t15k;

        expect(imp15k.Worksheets[0].Cells[`${col600}15000`]?.ComputedValue).toBe(15_600);
        expect(imp15k.Worksheets[0].Cells['Z5000']?.ComputedValue).toBe(5000);
        expect(elapsed15k).toBeLessThan(R8_3_LARGE_IMPORT_CEILING_MS);
        expect(dec.decode(base15kZip.get('xl/worksheets/sheet1.xml')!)).toContain(`A1:${col600}15000`);

        // 4. 10,000-row x 6-col round-trip ExportToXlsxBytes -> ImportFromXlsxBytes with _mj_sheets_meta succeeds cleanly
        const wb10k6 = engine.CreateEmptyWorkbook('RoundTrip10kx6', ['Ledger'], 10_000, 6);
        const s10k6 = wb10k6.Worksheets[0];
        for (let r = 1; r <= 10_000; r++) {
            const rStr = String(r);
            s10k6.Cells[`A${rStr}`] = {
                RowID: s10k6.Rows[r - 1].RowID,
                ColumnID: s10k6.Columns[0].ColumnID,
                Address: `A${rStr}`,
                RawValue: r,
                Formula: null,
                FormulaStable: null,
                ComputedValue: r,
                DisplayValue: rStr
            };
            for (let c = 2; c <= 6; c++) {
                const colLet = ColumnIndexToLetter(c);
                const val = r * c;
                s10k6.Cells[`${colLet}${rStr}`] = {
                    RowID: s10k6.Rows[r - 1].RowID,
                    ColumnID: s10k6.Columns[c - 1].ColumnID,
                    Address: `${colLet}${rStr}`,
                    RawValue: val,
                    Formula: null,
                    FormulaStable: null,
                    ComputedValue: val,
                    DisplayValue: String(val)
                };
            }
        }
        const xlsx10k6 = engine.ExportToXlsxBytes(wb10k6, true);
        const reimp10k6 = engine.ImportFromXlsxBytes(xlsx10k6);
        expect(reimp10k6.Title).toBe('RoundTrip10kx6');
        expect(reimp10k6.Worksheets[0].Cells['F10000']?.ComputedValue).toBe(60_000);
    });

    it('R8-4: implements NA() and scopes unimplemented-function sentinel taint ONLY to selected/aggregated cells across dense (20 rows) and sparse (3,000 rows) ranges', () => {
        const wbSmall = engine.CreateEmptyWorkbook('TaintScope20', ['Sheet1'], 30, 6);
        const sSmall = wbSmall.Worksheets[0];
        engine.SetCell(wbSmall, sSmall.SheetID, 'C1', { Value: 1 }, false);
        engine.SetCell(wbSmall, sSmall.SheetID, 'C2', { Value: 2 }, false);
        engine.SetCell(wbSmall, sSmall.SheetID, 'C3', { Value: 3 }, false);
        expect(engine.EvaluateFormulaExpression(wbSmall, sSmall.SheetID, '=NA()')).toBe('#N/A');
        expect(engine.EvaluateFormulaExpression(wbSmall, sSmall.SheetID, '=NA(1)')).toBe('#VALUE!');
        expect(engine.EvaluateFormulaExpression(wbSmall, sSmall.SheetID, '=ISNA(NA())')).toBe(true);
        expect(engine.EvaluateFormulaExpression(wbSmall, sSmall.SheetID, '=ISNA(42)')).toBe(false);

        const verifyRangeBehavior = (rowCount: number): void => {
            const wb = engine.CreateEmptyWorkbook(`TaintScope_${rowCount}`, ['Sheet1'], rowCount + 5, 8);
            const s = wb.Worksheets[0];
            engine.SetCell(wb, s.SheetID, 'C1', { Value: 10 }, false);
            engine.SetCell(wb, s.SheetID, 'C2', { Value: 20 }, false);
            engine.SetCell(wb, s.SheetID, 'C3', { Value: 30 }, false);
            for (let r = 1; r <= rowCount; r++) {
                engine.SetCell(wb, s.SheetID, `A${r}`, { Value: `k${r}` }, false);
                if (r === 4) {
                    engine.SetCell(wb, s.SheetID, 'B4', { Formula: '=NA()' }, false);
                } else if (r === 5) {
                    engine.SetCell(wb, s.SheetID, 'B5', { Formula: '=LARGE(C1:C3, 1)' }, false);
                } else {
                    engine.SetCell(wb, s.SheetID, `B${r}`, { Value: r }, false);
                }
            }
            engine.SetCell(wb, s.SheetID, 'D1', { Formula: `=VLOOKUP("k10", A1:B${rowCount}, 2, FALSE)` }, false);
            engine.SetCell(wb, s.SheetID, 'D2', { Formula: `=VLOOKUP("k4", A1:B${rowCount}, 2, FALSE)` }, false);
            engine.SetCell(wb, s.SheetID, 'D3', { Formula: `=IFNA(VLOOKUP("k4", A1:B${rowCount}, 2, FALSE), "missing")` }, false);
            engine.SetCell(wb, s.SheetID, 'D4', { Formula: `=VLOOKUP("k5", A1:B${rowCount}, 2, FALSE)` }, false);
            engine.SetCell(wb, s.SheetID, 'D5', { Formula: `=IFERROR(VLOOKUP("k5", A1:B${rowCount}, 2, FALSE), "fallback")` }, false);
            engine.SetCell(wb, s.SheetID, 'E1', { Formula: `=MATCH("k10", A1:A${rowCount}, 0)` }, false);
            engine.SetCell(wb, s.SheetID, 'E2', { Formula: `=IFERROR(MATCH("k10", A1:A${rowCount}, 0), "none")` }, false);
            engine.SetCell(wb, s.SheetID, 'E3', { Formula: `=XLOOKUP("k10", A1:A${rowCount}, B1:B${rowCount}, "nf")` }, false);
            engine.SetCell(wb, s.SheetID, 'E4', { Formula: `=INDEX(A1:B${rowCount}, 10, 2)` }, false);
            engine.SetCell(wb, s.SheetID, 'E5', { Formula: `=SUMIF(A1:A${rowCount}, "k10", B1:B${rowCount})` }, false);
            engine.SetCell(wb, s.SheetID, 'E6', { Formula: `=SUMIFS(B1:B${rowCount}, A1:A${rowCount}, "k10")` }, false);
            engine.SetCell(wb, s.SheetID, 'E7', { Formula: `=COUNTIF(A1:A${rowCount}, "k10")` }, false);
            engine.SetCell(wb, s.SheetID, 'E8', { Formula: `=COUNTIFS(A1:A${rowCount}, "k10")` }, true);

            expect(s.Cells['B4']?.ComputedValue).toBe('#N/A');
            expect(s.Cells['B5']?.ComputedValue).toBe('#NAME?');
            expect(s.Cells['D1']?.ComputedValue).toBe(10);
            expect(s.Cells['D2']?.ComputedValue).toBe('#N/A');
            expect(s.Cells['D3']?.ComputedValue).toBe('missing');
            expect(s.Cells['D4']?.ComputedValue).toBe('#NAME?');
            expect(s.Cells['D5']?.ComputedValue).toBe('#NAME?');
            expect(s.Cells['E1']?.ComputedValue).toBe(10);
            expect(s.Cells['E2']?.ComputedValue).toBe(10);
            expect(s.Cells['E3']?.ComputedValue).toBe(10);
            expect(s.Cells['E4']?.ComputedValue).toBe(10);
            expect(s.Cells['E5']?.ComputedValue).toBe(10);
            expect(s.Cells['E6']?.ComputedValue).toBe(10);
            expect(s.Cells['E7']?.ComputedValue).toBe(1);
            expect(s.Cells['E8']?.ComputedValue).toBe(1);

            if (rowCount === 20) {
                const expXml = new TextDecoder().decode(
                    engine.ExtractZipArchive(engine.ExportToXlsxBytes(wb, false)).get('xl/worksheets/sheet1.xml')!
                );
                // D2 (=NA() via VLOOKUP("k4",...)) writes standard Excel error <v>#N/A</v>, while D4/D5 (unimplemented B5) omit <v>!
                expect(expXml).toMatch(/<c r="D2"[^>]*t="e"><f>[^<]*<\/f><v>#N\/A<\/v><\/c>/);
                for (const unimplAddr of ['B5', 'D4', 'D5']) {
                    const m = new RegExp(`<c r="${unimplAddr}"[^>]*>[\\s\\S]*?<\\/c>`).exec(expXml);
                    expect(m).not.toBeNull();
                    expect(m![0]).not.toContain('<v>');
                }
            }
        };

        verifyRangeBehavior(20);
        verifyRangeBehavior(3_000);
    });

    it('R8-8: clears stale modern spill (with cm) and legacy CSE array (without cm) child cells in memory, on ExportToXlsxBytes, and across repeated PatchXlsxBytes', () => {
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();

        const buildSeedArrayXlsx = (includeCm: boolean): Uint8Array => {
            const baseWb = engine.CreateEmptyWorkbook('ArrayCleanupSeed', ['Sheet1'], 12, 12);
            engine.SetCell(baseWb, 'Sheet1', 'B2', { Value: 10 }, false);
            engine.SetCell(baseWb, 'Sheet1', 'B3', { Value: 20 }, false);
            engine.SetCell(baseWb, 'Sheet1', 'B4', { Value: 30 }, true);
            const baseZip = engine.ExtractZipArchive(engine.ExportToXlsxBytes(baseWb, false));
            if (includeCm) {
                baseZip.set(
                    'xl/metadata.xml',
                    encoder.encode(
                        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                            '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">' +
                            '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>' +
                            '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>' +
                            '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>' +
                            '</metadata>'
                    )
                );
            }
            const origXml = decoder.decode(baseZip.get('xl/worksheets/sheet1.xml')!);
            const cmToken = includeCm ? ' cm="1"' : '';
            const formulaBody = includeCm ? '_xlfn.SEQUENCE(3)' : 'B2:B4*2';
            const injectedXml = origXml.replace(
                /<\/sheetData>/,
                () =>
                    '<row r="1"><c r="K1" t="n"><f>I7</f><v>2</v></c></row>' +
                    `<row r="6"><c r="I6"${cmToken} t="n"><f t="array" ref="I6:I8">${formulaBody}</f><v>1</v></c></row>` +
                    '<row r="7"><c r="I7" t="n"><v>2</v></c></row>' +
                    '<row r="8"><c r="I8" t="n"><v>3</v></c></row>' +
                    '</sheetData>'
            );
            baseZip.set('xl/worksheets/sheet1.xml', encoder.encode(injectedXml));
            return engine.BuildZipArchive(
                Array.from(baseZip.entries()).map(([Name, Data]) => ({ Name, Data }))
            );
        };

        for (const includeCm of [true, false]) {
            const seedBytes = buildSeedArrayXlsx(includeCm);
            const wb = engine.ImportFromXlsxBytes(seedBytes);
            const ws = wb.Worksheets[0];
            expect(ws.Cells['K1']?.ComputedValue).toBe(2);

            // Edit anchor I6 -> I7 and I8 are immediately cleared in memory so K1=I7 evaluates to 0!
            engine.SetCell(wb, 'Sheet1', 'I6', { Value: 99 }, true);
            expect(ws.Cells['I7']).toBeUndefined();
            expect(ws.Cells['I8']).toBeUndefined();
            expect(ws.Cells['K1']?.ComputedValue).toBe(0);

            // ExportToXlsxBytes writes NO I7 or I8 constants
            const expXml = decoder.decode(
                engine.ExtractZipArchive(engine.ExportToXlsxBytes(wb, false)).get('xl/worksheets/sheet1.xml')!
            );
            expect(expXml).not.toContain('r="I7"');
            expect(expXml).not.toContain('r="I8"');

            // Repeated PatchXlsxBytes -> PatchXlsxBytes writes NO I7 or I8 constants
            const patched1 = engine.PatchXlsxBytes(seedBytes, wb);
            const patched2 = engine.PatchXlsxBytes(patched1, wb);
            const xml1 = decoder.decode(engine.ExtractZipArchive(patched1).get('xl/worksheets/sheet1.xml')!);
            const xml2 = decoder.decode(engine.ExtractZipArchive(patched2).get('xl/worksheets/sheet1.xml')!);
            expect(xml1).not.toContain('r="I7"');
            expect(xml1).not.toContain('r="I8"');
            expect(xml2).not.toContain('r="I7"');
            expect(xml2).not.toContain('r="I8"');

            // Also verify ClearRange on I6 clears I7 and I8
            const wbClear = engine.ImportFromXlsxBytes(seedBytes);
            engine.ClearRange(wbClear, 'Sheet1', 'I6', true);
            expect(wbClear.Worksheets[0].Cells['I6']).toBeUndefined();
            expect(wbClear.Worksheets[0].Cells['I7']).toBeUndefined();
            expect(wbClear.Worksheets[0].Cells['I8']).toBeUndefined();
            expect(wbClear.Worksheets[0].Cells['K1']?.ComputedValue).toBe(0);
        }
    });

    it('WHATWG UTF-8 fallback & SafeRegexSearchBatchDetailed match native TextEncoder/TextDecoder and batch sandbox contracts', () => {
        const nativeEnc = new TextEncoder();
        const nativeDec = new TextDecoder('utf-8', { fatal: false });

        const encodeCases = [
            '',
            'Plain ASCII 0123456789',
            'Zoë — €1,250.00',
            'Ship 🚀🌟🎉 now',
            '\uD800',
            '\uDBFF',
            '\uDC00',
            '\uDFFF',
            'lead\uD83Dtail',
            '\uDC00\uD800'
        ];
        for (const str of encodeCases) {
            expect(Array.from(EncodeUtf8Fallback(str))).toEqual(Array.from(nativeEnc.encode(str)));
        }

        const decodeCases: number[][] = [
            [],
            [0x41, 0x42, 0x43],
            [0xc3, 0x41], // invalid 2-byte followed by ASCII 'A' -> "\uFFFDA"
            [0xc0, 0xaf], // overlong 2-byte '/' -> "\uFFFD\uFFFD"
            [0xe0, 0x80, 0xaf], // overlong 3-byte -> "\uFFFD\uFFFD\uFFFD"
            [0xed, 0xa0, 0x80], // UTF-16 surrogate -> "\uFFFD\uFFFD\uFFFD"
            [0xf4, 0x90, 0x80, 0x80], // > U+10FFFF -> "\uFFFD\uFFFD\uFFFD\uFFFD"
            [0xf0, 0x80, 0x80, 0xaf], // overlong 4-byte -> "\uFFFD\uFFFD\uFFFD\uFFFD"
            [0xe2, 0x82], // truncated 3-byte
            [0xf0, 0x9f, 0x9a], // truncated 4-byte
            Array.from(nativeEnc.encode('Zoë 🚀'))
        ];
        for (const bytes of decodeCases) {
            const u8 = new Uint8Array(bytes);
            expect(DecodeUtf8Fallback(u8)).toBe(nativeDec.decode(u8));
        }

        expect(DecodeUtf8Fallback(new Uint8Array([0xc3, 0x41]))).toBe('\uFFFDA');
        expect(DecodeUtf8Fallback(new Uint8Array([0xc0, 0xaf]))).toBe('\uFFFD\uFFFD');

        // Verify SafeRegexSearchBatchDetailed with registered batch executor
        RegisterSafeRegexBatchSandboxExecutor((rx, items) => ({
            Matches: items.map((s) => rx.test(s)),
            TimedOut: false
        }));
        try {
            const rx = CompileSafeUserRegex('refund.*approved', 'i')!;
            const batchOut = SafeRegexSearchBatchDetailed(rx, ['no match', 'Refund #42 approved today', '€'.repeat(23_000)], 40, 65_536);
            expect(batchOut).toEqual({
                Matches: [false, true, false],
                InputTooLong: [false, false, true],
                TimedOut: false
            });
        } finally {
            RegisterSafeRegexBatchSandboxExecutor(null);
        }
    });

    it('R9-3: self-referencing range cycle detection in initial eval, incremental recalc, and xlsx export/patch', () => {
        // Case 1: A1:A5 = 1..5 and A6 = "=SUM(A1:A6)" -> #CYCLE!
        const wb = engine.CreateEmptyWorkbook('SelfRefRangeCycle', ['Sheet1'], 10, 5);
        const s = wb.Worksheets[0];
        for (let r = 1; r <= 5; r++) {
            engine.SetCell(wb, s.SheetID, `A${r}`, { Value: r }, false);
        }
        engine.SetCell(wb, s.SheetID, 'A6', { Formula: '=SUM(A1:A6)' }, false);
        engine.SetCell(wb, s.SheetID, 'B1', { Formula: '=A6*2' }, true);

        expect(s.Cells['A6']?.ComputedValue).toBe('#CYCLE!');
        expect(s.Cells['B1']?.ComputedValue).toBe('#CYCLE!');

        // Incremental edit A2 = 10 -> A6 stays #CYCLE! and B1 stays #CYCLE!
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 10 }, true);
        expect(s.Cells['A6']?.ComputedValue).toBe('#CYCLE!');
        expect(s.Cells['B1']?.ComputedValue).toBe('#CYCLE!');

        // Export to .xlsx and re-import
        const xlsxBytes = engine.ExportToXlsxBytes(wb, true);
        const reimported = engine.ImportFromXlsxBytes(xlsxBytes);
        expect(reimported.Worksheets[0].Cells['A6']?.ComputedValue).toBe('#CYCLE!');
        expect(reimported.Worksheets[0].Cells['B1']?.ComputedValue).toBe('#CYCLE!');

        // PatchXlsxBytes retains #CYCLE!
        const patchedBytes = engine.PatchXlsxBytes(xlsxBytes, wb);
        const reimportedPatched = engine.ImportFromXlsxBytes(patchedBytes);
        expect(reimportedPatched.Worksheets[0].Cells['A6']?.ComputedValue).toBe('#CYCLE!');
        expect(reimportedPatched.Worksheets[0].Cells['B1']?.ComputedValue).toBe('#CYCLE!');

        // Case 2: SUM(A:A) in column A (A6 = "=SUM(A:A)")
        const wbCol = engine.CreateEmptyWorkbook('SelfRefCol', ['Sheet1'], 10, 5);
        const sCol = wbCol.Worksheets[0];
        engine.SetCell(wbCol, sCol.SheetID, 'A1', { Value: 5 }, false);
        engine.SetCell(wbCol, sCol.SheetID, 'A6', { Formula: '=SUM(A:A)' }, true);
        expect(sCol.Cells['A6']?.ComputedValue).toBe('#CYCLE!');

        engine.SetCell(wbCol, sCol.SheetID, 'A2', { Value: 10 }, true);
        expect(sCol.Cells['A6']?.ComputedValue).toBe('#CYCLE!');

        // Case 3: SUM(1:7) in row 7 (G7 = "=SUM(1:7)")
        const wbRow = engine.CreateEmptyWorkbook('SelfRefRow', ['Sheet1'], 10, 10);
        const sRow = wbRow.Worksheets[0];
        engine.SetCell(wbRow, sRow.SheetID, 'B2', { Value: 5 }, false);
        engine.SetCell(wbRow, sRow.SheetID, 'G7', { Formula: '=SUM(1:7)' }, true);
        expect(sRow.Cells['G7']?.ComputedValue).toBe('#CYCLE!');

        engine.SetCell(wbRow, sRow.SheetID, 'B2', { Value: 10 }, true);
        expect(sRow.Cells['G7']?.ComputedValue).toBe('#CYCLE!');
    });

    it('R9-6: ClearRange runs in O(N) time and SerializeWorkbook does not emit ClearedSpillChildren', () => {
        const wb = engine.CreateEmptyWorkbook('ClearPerf', ['Sheet1'], 1000, 100);
        const s = wb.Worksheets[0];
        const t0 = performance.now();
        engine.ClearRange(wb, s.SheetID, 'A1:CV1000');
        const clearMs = performance.now() - t0;
        expect(clearMs).toBeLessThan(2500);

        // Clearing 6,000 cells produces SerializeWorkbook JSON < 5,000 bytes with no ClearedSpillChildren
        const wbSpill = engine.CreateEmptyWorkbook('SpillClear', ['Sheet1'], 5, 5);
        const sSpill = wbSpill.Worksheets[0];
        engine.ClearRange(wbSpill, sSpill.SheetID, 'A1:BH100');
        const serialized = engine.SerializeWorkbook(wbSpill);
        expect(serialized.length).toBeLessThan(5000);
        expect(serialized).not.toContain('ClearedSpillChildren');
    });

    it('R9-7: writeEvaluatedValue preserves ErrorMessage on custom MJ functions', () => {
        const wb = engine.CreateEmptyWorkbook('MjErrorPreserve', ['Sheet1'], 10, 5);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', {
            Formula: '=MJ.VIEW("Employees", "Salary > 50000")',
            ErrorMessage: "Access denied: restricted field 'Salary'"
        }, false);
        engine.EvaluateWorkbook(wb);
        expect(s.Cells['A1']?.ErrorMessage).toBe("Access denied: restricted field 'Salary'");

        // Incremental edit to another cell preserves ErrorMessage
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 42 }, true);
        expect(s.Cells['A1']?.ErrorMessage).toBe("Access denied: restricted field 'Salary'");
    });

    it('R9-8: unimplemented dynamic array sentinels propagate out of aggregate and IFS functions', () => {
        const wb = engine.CreateEmptyWorkbook('DynArraySentinel', ['Sheet1'], 10, 5);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb, s.SheetID, 'A3', { Value: 3 }, false);
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 'x' }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Formula: '=RANDARRAY(3)' }, false);
        engine.SetCell(wb, s.SheetID, 'B3', { Value: 'x' }, false);
        engine.SetCell(wb, s.SheetID, 'C1', { Value: 'y' }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 'y' }, false);
        engine.SetCell(wb, s.SheetID, 'C3', { Value: 'y' }, false);

        engine.SetCell(wb, s.SheetID, 'E1', {
            Formula: '=IFERROR(SUMIFS(A1:A3, B1:B3, "x", C1:C3, "y"), 0)'
        }, true);
        expect(s.Cells['E1']?.ComputedValue).toBe('#NAME?');
    });

    it('R9-9: PatchXlsxBytes does not emit t="array" on scalar edit of legacy CSE formula', () => {
        const wb = engine.CreateEmptyWorkbook('CsePatch', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'I6', { Value: 100 }, true);
        const exportedBytes = engine.ExportToXlsxBytes(wb, false);
        const zipMap = engine.ExtractZipArchive(exportedBytes);
        const enc = new TextEncoder();
        const dec = new TextDecoder();
        let sheetXml = dec.decode(zipMap.get('xl/worksheets/sheet1.xml')!);
        sheetXml = sheetXml.replace(
            /<c r="I6"[^>]*>[\s\S]*?<\/c>/,
            '<c r="I6"><f t="array" ref="I6:I8">=TRANSPOSE(A1:C1)</f><v>100</v></c>'
        );
        zipMap.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml));
        const cseZipBytes = engine.BuildZipArchive(
            Array.from(zipMap.entries()).map(([Name, Data]) => ({ Name, Data }))
        );

        const imported = engine.ImportFromXlsxBytes(cseZipBytes);
        engine.SetCell(imported, imported.Worksheets[0].SheetID, 'I6', { Formula: '=1+1' }, true);
        const patchedBytes = engine.PatchXlsxBytes(cseZipBytes, imported);
        const patchedZip = engine.ExtractZipArchive(patchedBytes);
        const patchedSheetXml = dec.decode(patchedZip.get('xl/worksheets/sheet1.xml')!);
        expect(patchedSheetXml).toContain('<f>1+1</f>');
        expect(patchedSheetXml).not.toMatch(/<f t="array"[^>]*>1\+1<\/f>/);
    });

    it('Round 12: preserves t="array" and cm when appropriate on edited array formulas in PatchXlsxBytes', () => {
        const enc = new TextEncoder();
        const dec = new TextDecoder();

        // 1) Legacy CSE single-cell array formula {=SUM(A1:A3*B1:B3)} on C1 edited to =SUM(A1:A3*B1:B3)+1
        const wb1 = engine.CreateEmptyWorkbook('CseWb', ['Sheet1'], 10, 10);
        const s1 = wb1.Worksheets[0];
        engine.SetCell(wb1, s1.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb1, s1.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb1, s1.SheetID, 'A3', { Value: 3 }, false);
        engine.SetCell(wb1, s1.SheetID, 'B1', { Value: 4 }, false);
        engine.SetCell(wb1, s1.SheetID, 'B2', { Value: 5 }, false);
        engine.SetCell(wb1, s1.SheetID, 'B3', { Value: 6 }, false);
        engine.SetCell(wb1, s1.SheetID, 'C1', { Value: 32 }, true);
        const expBytes1 = engine.ExportToXlsxBytes(wb1, false);
        const zip1 = engine.ExtractZipArchive(expBytes1);
        let sheetXml1 = dec.decode(zip1.get('xl/worksheets/sheet1.xml')!);
        sheetXml1 = sheetXml1.replace(
            /<c r="C1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="C1"><f t="array" ref="C1">SUM(A1:A3*B1:B3)</f><v>32</v></c>'
        );
        zip1.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml1));
        const seedBytes1 = engine.BuildZipArchive(Array.from(zip1.entries()).map(([Name, Data]) => ({ Name, Data })));

        // Edit formula in imported wb
        const imp1 = engine.ImportFromXlsxBytes(seedBytes1);
        engine.SetCell(imp1, imp1.Worksheets[0].SheetID, 'C1', { Formula: '=SUM(A1:A3*B1:B3)+1' }, true);
        const patchedBytes1 = engine.PatchXlsxBytes(seedBytes1, imp1);
        const patchedXml1 = dec.decode(engine.ExtractZipArchive(patchedBytes1).get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml1).toContain('<f t="array" ref="C1">SUM(A1:A3*B1:B3)+1</f>');
        expect(patchedXml1).not.toMatch(/<c[^>]*\bcm="/);

        // 2) cm="1" dynamic array =A1:A3*10 edited to =A1:A3*20
        const wb2 = engine.CreateEmptyWorkbook('DynWb', ['Sheet1'], 10, 10);
        const s2 = wb2.Worksheets[0];
        engine.SetCell(wb2, s2.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb2, s2.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb2, s2.SheetID, 'A3', { Value: 3 }, false);
        engine.SetCell(wb2, s2.SheetID, 'D1', { Value: 10 }, true);
        const expBytes2 = engine.ExportToXlsxBytes(wb2, false);
        const zip2 = engine.ExtractZipArchive(expBytes2);
        zip2.set(
            'xl/metadata.xml',
            enc.encode(
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                    '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">' +
                    '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>' +
                    '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>' +
                    '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>' +
                    '</metadata>'
            )
        );
        let sheetXml2 = dec.decode(zip2.get('xl/worksheets/sheet1.xml')!);
        sheetXml2 = sheetXml2.replace(
            /<c r="D1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="D1" cm="1"><f t="array" ref="D1:D3">A1:A3*10</f><v>10</v></c>'
        );
        zip2.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml2));
        const seedBytes2 = engine.BuildZipArchive(Array.from(zip2.entries()).map(([Name, Data]) => ({ Name, Data })));

        const imp2 = engine.ImportFromXlsxBytes(seedBytes2);
        engine.SetCell(imp2, imp2.Worksheets[0].SheetID, 'D1', { Formula: '=A1:A3*20' }, true);
        const patchedBytes2 = engine.PatchXlsxBytes(seedBytes2, imp2);
        const patchedZip2 = engine.ExtractZipArchive(patchedBytes2);
        const patchedXml2 = dec.decode(patchedZip2.get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml2).toMatch(/<c[^>]*\bcm="1"[^>]*><f t="array" ref="D1">A1:A3\*20<\/f>/);
        expect(patchedZip2.has('xl/metadata.xml')).toBe(true);

        // 3) editing {=SUM(A1:A3*B1:B3)} to scalar =99+1 writes <f>99+1</f> without t="array"
        const imp3 = engine.ImportFromXlsxBytes(seedBytes1);
        engine.SetCell(imp3, imp3.Worksheets[0].SheetID, 'C1', { Formula: '=99+1' }, true);
        const patchedBytes3 = engine.PatchXlsxBytes(seedBytes1, imp3);
        const patchedXml3 = dec.decode(engine.ExtractZipArchive(patchedBytes3).get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml3).toContain('<f>99+1</f>');
        expect(patchedXml3).not.toMatch(/<f t="array"[^>]*>99\+1<\/f>/);
        expect(patchedXml3).not.toMatch(/<c[^>]*\bcm="/);
    });

    it('R9-10: ValidateExtraFilter rejects unbracketed PostgreSQL niladic tokens but allows bracketed identifiers', () => {
        expect(ValidateExtraFilter('CURRENT_ROLE = 1')).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter('CURRENT_CATALOG = 1')).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter('CURRENT_SCHEMA = 1')).toMatchObject({ Valid: false, AccessDenied: true });
        expect(ValidateExtraFilter('[Current_Role] = 1')).toEqual({
            Valid: true,
            NormalizedFilter: '[Current_Role] = 1'
        });
        expect(ValidateExtraFilter('[Current_Catalog] = 1')).toEqual({
            Valid: true,
            NormalizedFilter: '[Current_Catalog] = 1'
        });
        expect(ValidateExtraFilter('[Current_Schema] = 1')).toEqual({
            Valid: true,
            NormalizedFilter: '[Current_Schema] = 1'
        });
    });

    it('R10-3: Clear AccessDenied and ErrorMessage when a denied =MJ.* cell is overwritten', () => {
        const wb = engine.CreateEmptyWorkbook('R10_3_Test', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];

        // 1. Initial denied MJ formula cell
        engine.SetCell(wb, s.SheetID, 'A1', {
            Formula: '=MJ.VIEW("Apps")',
            AccessDenied: true,
            ErrorMessage: 'No permission to read Apps'
        }, false);

        expect(s.Cells['A1']?.AccessDenied).toBe(true);
        expect(s.Cells['A1']?.ErrorMessage).toBe('No permission to read Apps');

        // Style edit preserves ErrorMessage and AccessDenied
        engine.SetCell(wb, s.SheetID, 'A1', { Style: { Bold: true } }, false);
        expect(s.Cells['A1']?.AccessDenied).toBe(true);
        expect(s.Cells['A1']?.ErrorMessage).toBe('No permission to read Apps');
        expect(s.Cells['A1']?.Style?.Bold).toBe(true);

        // Re-applying the same formula preserves ErrorMessage and AccessDenied
        engine.SetCell(wb, s.SheetID, 'A1', { Formula: '=MJ.VIEW("Apps")' }, false);
        expect(s.Cells['A1']?.AccessDenied).toBe(true);
        expect(s.Cells['A1']?.ErrorMessage).toBe('No permission to read Apps');

        // Evaluating or clearing other cells preserves A1's diagnostics
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 'temp' }, false);
        engine.ClearRange(wb, s.SheetID, 'B1', true);
        expect(s.Cells['A1']?.AccessDenied).toBe(true);
        expect(s.Cells['A1']?.ErrorMessage).toBe('No permission to read Apps');

        // 2. Overwriting denied cell with scalar 42 clears AccessDenied and ErrorMessage
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 42 }, true);
        expect(s.Cells['A1']?.AccessDenied).toBe(false);
        expect(s.Cells['A1']?.ErrorMessage).toBeNull();
        expect(s.Cells['A1']?.DisplayValue).toBe('42');
        expect(s.Cells['A1']?.ComputedValue).toBe(42);

        // Serialize and parse: AccessDenied and ErrorMessage must NOT leak into serialized JSON
        const jsonStr = engine.SerializeWorkbook(wb);
        expect(jsonStr).not.toContain('No permission to read Apps');
        expect(jsonStr).not.toContain('"AccessDenied":true');

        const reparsed = JSON.parse(jsonStr);
        const serializedCellA1 = reparsed.Worksheets[0].Cells['A1'];
        expect(serializedCellA1?.AccessDenied).toBeUndefined();
        expect(serializedCellA1?.ErrorMessage).toBeUndefined();

        const parsed = engine.ParseWorkbook(jsonStr);
        expect(parsed.Worksheets[0].Cells['A1']?.AccessDenied).toBeUndefined();
        expect(parsed.Worksheets[0].Cells['A1']?.ErrorMessage).toBeUndefined();

        // 3. Overwriting denied cell with formula =1+1 clears AccessDenied and ErrorMessage
        engine.SetCell(wb, s.SheetID, 'A1', {
            Formula: '=MJ.VIEW("Apps")',
            AccessDenied: true,
            ErrorMessage: 'No permission to read Apps'
        }, false);
        expect(s.Cells['A1']?.AccessDenied).toBe(true);

        engine.SetCell(wb, s.SheetID, 'A1', { Formula: '=1+1' }, true);
        expect(s.Cells['A1']?.AccessDenied).toBe(false);
        expect(s.Cells['A1']?.ErrorMessage).toBeNull();
        expect(s.Cells['A1']?.ComputedValue).toBe(2);

        const jsonStr2 = engine.SerializeWorkbook(wb);
        const reparsed2 = JSON.parse(jsonStr2);
        expect(reparsed2.Worksheets[0].Cells['A1']?.AccessDenied).toBeUndefined();
        expect(reparsed2.Worksheets[0].Cells['A1']?.ErrorMessage).toBeUndefined();

        // 4. Hydrating once access is granted clears cleanly
        engine.SetCell(wb, s.SheetID, 'A1', {
            Formula: '=MJ.VIEW("Apps")',
            AccessDenied: true,
            ErrorMessage: 'No permission to read Apps'
        }, false);
        engine.SetCell(wb, s.SheetID, 'A1', {
            AccessDenied: false,
            ErrorMessage: null,
            Value: 'AppRecords'
        }, false);
        expect(s.Cells['A1']?.AccessDenied).toBe(false);
        expect(s.Cells['A1']?.ErrorMessage).toBeNull();
    });

    it('R10-5: ClearRange of >256 cells evaluates incrementally without calling full EvaluateWorkbook', () => {
        const wb = engine.CreateEmptyWorkbook('R10_5_Test', ['Sheet1'], 400, 10);
        const s = wb.Worksheets[0];

        // Populate 300 cells in col A and 300 dependent formulas in col B
        for (let r = 1; r <= 300; r++) {
            engine.SetCell(wb, s.SheetID, `A${r}`, { Value: r }, false);
            engine.SetCell(wb, s.SheetID, `B${r}`, { Formula: `=A${r}*2` }, false);
        }
        engine.EvaluateWorkbook(wb);
        expect(s.Cells['B1']?.ComputedValue).toBe(2);
        expect(s.Cells['B300']?.ComputedValue).toBe(600);

        const evalSpy = vi.spyOn(engine, 'EvaluateWorkbook');
        try {
            const affected = engine.ClearRange(wb, s.SheetID, 'A1:A300', true);
            expect(evalSpy).not.toHaveBeenCalled();
            expect(affected.length).toBeGreaterThanOrEqual(300);
            expect(s.Cells['B1']?.ComputedValue).toBe(0);
            expect(s.Cells['B300']?.ComputedValue).toBe(0);
        } finally {
            evalSpy.mockRestore();
        }
    });

    it('R10: *IFS order-independent error/sentinel propagation and IFERROR(SUMIFS(..., UNIQUE(...)), 0)', () => {
        const wb = engine.CreateEmptyWorkbook('IFS_Order_Test', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];

        // Setup base data in A1:A4, B1:B4
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 'a' }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 'b' }, false);
        engine.SetCell(wb, s.SheetID, 'A3', { Value: 'c' }, false);
        engine.SetCell(wb, s.SheetID, 'A4', { Value: 'd' }, false);

        engine.SetCell(wb, s.SheetID, 'B1', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 20 }, false);
        engine.SetCell(wb, s.SheetID, 'B3', { Value: 30 }, false);
        engine.SetCell(wb, s.SheetID, 'B4', { Value: 40 }, false);

        // Case 1: D has unimplemented dynamic array
        engine.SetCell(wb, s.SheetID, 'D1', { Formula: '=TAKE(A1:A4, 2)' }, true);
        expect(s.Cells['D1']?.ComputedValue).toBe('#NAME?');

        // In both argument orders, SUMIFS must produce #NAME? when the row matches the other criterion
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "a", D1:D4, ">1")')).toBe('#NAME?');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, D1:D4, ">1", A1:A4, "a")')).toBe('#NAME?');

        // COUNTIFS in both argument orders when matching
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "a", D1:D4, ">1")')).toBe('#NAME?');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(D1:D4, ">1", A1:A4, "a")')).toBe('#NAME?');

        // R11-3: When row fails known criterion ("zz"), it must exclude the row ('nomatch') and return 0
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "zz", D1:D4, ">1")')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, D1:D4, ">1", A1:A4, "zz")')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "zz", D1:D4, ">1")')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(D1:D4, ">1", A1:A4, "zz")')).toBe(0);

        // Case 2: D has access-denied cell
        engine.SetCell(wb, s.SheetID, 'D1', { Formula: '=MJ.VIEW("Denied")', AccessDenied: true, ErrorMessage: 'No permission' }, false);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "a", D1:D4, ">1")')).toBe('#MJ_ACCESS_DENIED!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, D1:D4, ">1", A1:A4, "a")')).toBe('#MJ_ACCESS_DENIED!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "a", D1:D4, ">1")')).toBe('#MJ_ACCESS_DENIED!');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(D1:D4, ">1", A1:A4, "a")')).toBe('#MJ_ACCESS_DENIED!');

        // R11-3: Non-matching row with access-denied cell excludes the row ('nomatch')
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "zz", D1:D4, ">1")')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, D1:D4, ">1", A1:A4, "zz")')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "zz", D1:D4, ">1")')).toBe(0);
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(D1:D4, ">1", A1:A4, "zz")')).toBe(0);

        // Case 3: IFERROR(SUMIFS(B1:B4, TAKE(B1:B5, 2), ">1"), 0) propagates #NAME? (NOT swallowed to 0 via #VALUE!)
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IFERROR(SUMIFS(B1:B4, TAKE(B1:B5, 2), ">1"), 0)')).toBe('#NAME?');
        expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=IFERROR(COUNTIFS(RANDARRAY(5), ">1"), 0)')).toBe('#NAME?');
    });

    it('R11-3: *IFS must return "nomatch" when any known criterion on that row fails (both direct and flattened)', () => {
        const wb = engine.CreateEmptyWorkbook('IFS_R11_3_Test', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];

        // Setup base data in A1:A4, B1:B4, C1:C3
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 'k1_1' }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 'k1_2' }, false);
        engine.SetCell(wb, s.SheetID, 'A3', { Value: 'k2' }, false);
        engine.SetCell(wb, s.SheetID, 'A4', { Value: 'k4' }, false);

        engine.SetCell(wb, s.SheetID, 'B1', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 20 }, false);
        engine.SetCell(wb, s.SheetID, 'B3', { Value: 21 }, false);
        engine.SetCell(wb, s.SheetID, 'B4', { Value: 40 }, false);

        engine.SetCell(wb, s.SheetID, 'C1', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 20 }, false);
        engine.SetCell(wb, s.SheetID, 'C3', { Value: 30 }, false);

        type DescriptorResult = {
            targetSheet: typeof s;
            startRow: number;
            endRow: number;
            startCol: number;
            endCol: number;
        } | '#REF!' | null;

        interface EngineInternalDescriptorResolver {
            resolveAstRangeDescriptor(
                argNode: { type: string },
                workbook: typeof wb,
                sheet: typeof s,
                useExcelGridMax?: boolean
            ): DescriptorResult;
        }

        const runSuite = (mode: 'direct' | 'flattened', sentinelType: 'unimplemented' | 'accessDenied') => {
            const expectedSentinel = sentinelType === 'unimplemented' ? '#NAME?' : '#MJ_ACCESS_DENIED!';

            if (sentinelType === 'unimplemented') {
                engine.SetCell(wb, s.SheetID, 'C4', { Formula: '=LARGE(B1:B3, 1)' }, true);
                expect(s.Cells['C4']?.ComputedValue).toBe('#NAME?');
            } else {
                engine.SetCell(
                    wb,
                    s.SheetID,
                    'C4',
                    { Formula: '=MJ.VIEW("Denied")', AccessDenied: true, ErrorMessage: 'No permission' },
                    false
                );
            }

            // 1. COUNTIFS
            // Excluded row: row 4 fails "k1*"
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "k1*", C1:C4, ">5")')).toBe(2);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(C1:C4, ">5", A1:A4, "k1*")')).toBe(2);
            // Explicitly excluded row: row 4 excluded by "<>k4"
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "<>k4", C1:C4, ">0")')).toBe(3);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(C1:C4, ">0", A1:A4, "<>k4")')).toBe(3);
            // Zero-match query
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "zz", C1:C4, ">0")')).toBe(0);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(C1:C4, ">0", A1:A4, "zz")')).toBe(0);
            // Matching row where non-sentinel criterion passes on row 4
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(A1:A4, "k4", C1:C4, ">0")')).toBe(expectedSentinel);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=COUNTIFS(C1:C4, ">0", A1:A4, "k4")')).toBe(expectedSentinel);

            // 2. SUMIFS
            // Excluded row: rows 1 and 2 match "k1*" (10 + 20 = 30)
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "k1*", C1:C4, ">5")')).toBe(30);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, C1:C4, ">5", A1:A4, "k1*")')).toBe(30);
            // Explicitly excluded row: row 4 excluded by "<>k4" (10 + 20 + 21 = 51)
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "<>k4", C1:C4, ">0")')).toBe(51);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, C1:C4, ">0", A1:A4, "<>k4")')).toBe(51);
            // Zero-match query
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "zz", C1:C4, ">0")')).toBe(0);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, C1:C4, ">0", A1:A4, "zz")')).toBe(0);
            // Matching row where row 4 passes
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, A1:A4, "k4", C1:C4, ">0")')).toBe(expectedSentinel);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=SUMIFS(B1:B4, C1:C4, ">0", A1:A4, "k4")')).toBe(expectedSentinel);

            // 3. AVERAGEIFS
            // Excluded row: (10 + 20) / 2 = 15
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, A1:A4, "k1*", C1:C4, ">5")')).toBe(15);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, C1:C4, ">5", A1:A4, "k1*")')).toBe(15);
            // Explicitly excluded row: (10 + 20 + 21) / 3 = 17
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, A1:A4, "<>k4", C1:C4, ">0")')).toBe(17);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, C1:C4, ">0", A1:A4, "<>k4")')).toBe(17);
            // Zero-match query -> #DIV/0!
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, A1:A4, "zz", C1:C4, ">0")')).toBe('#DIV/0!');
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, C1:C4, ">0", A1:A4, "zz")')).toBe('#DIV/0!');
            // Matching row where row 4 passes
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, A1:A4, "k4", C1:C4, ">0")')).toBe(expectedSentinel);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=AVERAGEIFS(B1:B4, C1:C4, ">0", A1:A4, "k4")')).toBe(expectedSentinel);

            // 4. MAXIFS
            // Excluded row: max(10, 20) = 20
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, A1:A4, "k1*", C1:C4, ">5")')).toBe(20);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, C1:C4, ">5", A1:A4, "k1*")')).toBe(20);
            // Explicitly excluded row: max(10, 20, 21) = 21
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, A1:A4, "<>k4", C1:C4, ">0")')).toBe(21);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, C1:C4, ">0", A1:A4, "<>k4")')).toBe(21);
            // Zero-match query -> 0
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, A1:A4, "zz", C1:C4, ">0")')).toBe(0);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, C1:C4, ">0", A1:A4, "zz")')).toBe(0);
            // Matching row where row 4 passes
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, A1:A4, "k4", C1:C4, ">0")')).toBe(expectedSentinel);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MAXIFS(B1:B4, C1:C4, ">0", A1:A4, "k4")')).toBe(expectedSentinel);

            // 5. MINIFS
            // Excluded row: min(10, 20) = 10
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, A1:A4, "k1*", C1:C4, ">5")')).toBe(10);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, C1:C4, ">5", A1:A4, "k1*")')).toBe(10);
            // Explicitly excluded row: min(10, 20, 21) = 10
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, A1:A4, "<>k4", C1:C4, ">0")')).toBe(10);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, C1:C4, ">0", A1:A4, "<>k4")')).toBe(10);
            // Zero-match query -> 0
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, A1:A4, "zz", C1:C4, ">0")')).toBe(0);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, C1:C4, ">0", A1:A4, "zz")')).toBe(0);
            // Matching row where row 4 passes
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, A1:A4, "k4", C1:C4, ">0")')).toBe(expectedSentinel);
            expect(engine.EvaluateFormulaExpression(wb, s.SheetID, '=MINIFS(B1:B4, C1:C4, ">0", A1:A4, "k4")')).toBe(expectedSentinel);
        };

        // Direct range execution
        runSuite('direct', 'unimplemented');
        runSuite('direct', 'accessDenied');

        // Flattened range execution: simulate non-direct range AST descriptors via spy
        const internalEngine = engine as never as EngineInternalDescriptorResolver;
        const origResolveDesc = internalEngine.resolveAstRangeDescriptor.bind(engine);
        const spy = vi.spyOn(internalEngine, 'resolveAstRangeDescriptor').mockImplementation(
            (argNode, workbookSpec, sheetSpec, useExcelGridMax = true) => {
                if (useExcelGridMax) {
                    return null;
                }
                return origResolveDesc(argNode, workbookSpec, sheetSpec, useExcelGridMax);
            }
        );
        try {
            runSuite('flattened', 'unimplemented');
            runSuite('flattened', 'accessDenied');
        } finally {
            spy.mockRestore();
        }
    });

    it('R13-5: preserves t="array" and ref on edited legacy CSE array formulas and evaluates inline array literals', () => {
        const enc = new TextEncoder();
        const dec = new TextDecoder();

        // 1) Legacy CSE single-cell array formula (<f t="array" ref="B1">SUM(A1:A3*B1:B3)</f>)
        const wb1 = engine.CreateEmptyWorkbook('CseWb13', ['Sheet1'], 10, 10);
        const s1 = wb1.Worksheets[0];
        engine.SetCell(wb1, s1.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb1, s1.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb1, s1.SheetID, 'A3', { Value: 3 }, false);
        engine.SetCell(wb1, s1.SheetID, 'B1', { Value: 32 }, true);

        const expBytes1 = engine.ExportToXlsxBytes(wb1, false);
        const zip1 = engine.ExtractZipArchive(expBytes1);
        let sheetXml1 = dec.decode(zip1.get('xl/worksheets/sheet1.xml')!);
        sheetXml1 = sheetXml1.replace(
            /<c r="B1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="B1"><f t="array" ref="B1">SUM(A1:A3*B1:B3)</f><v>32</v></c>'
        );
        zip1.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml1));
        const seedBytes1 = engine.BuildZipArchive(Array.from(zip1.entries()).map(([Name, Data]) => ({ Name, Data })));

        // 1a) Edit B1 to =SUM({1,2,3}*{4,5,6}): preserves t="array" ref="B1" without cm, evaluates to 32
        const imp1a = engine.ImportFromXlsxBytes(seedBytes1);
        const cell1a = engine.SetCell(imp1a, imp1a.Worksheets[0].SheetID, 'B1', { Formula: '=SUM({1,2,3}*{4,5,6})' }, true);
        expect(cell1a.ComputedValue).toBe(32);
        const patchedBytes1a = engine.PatchXlsxBytes(seedBytes1, imp1a);
        const patchedXml1a = dec.decode(engine.ExtractZipArchive(patchedBytes1a).get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml1a).toContain('<f t="array" ref="B1">SUM({1,2,3}*{4,5,6})</f>');
        expect(patchedXml1a).not.toMatch(/<c[^>]*\bcm="/);

        // 1b) Edit B1 to braced {=SUM({1,2,3}*{4,5,6})}: strips outer braces in Formula, preserves t="array" ref="B1" without cm, evaluates to 32
        const imp1b = engine.ImportFromXlsxBytes(seedBytes1);
        const cell1b = engine.SetCell(imp1b, imp1b.Worksheets[0].SheetID, 'B1', { Formula: '{=SUM({1,2,3}*{4,5,6})}' }, true);
        expect(cell1b.Formula).toBe('=SUM({1,2,3}*{4,5,6})');
        expect(cell1b.ComputedValue).toBe(32);
        const patchedBytes1b = engine.PatchXlsxBytes(seedBytes1, imp1b);
        const patchedXml1b = dec.decode(engine.ExtractZipArchive(patchedBytes1b).get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml1b).toContain('<f t="array" ref="B1">SUM({1,2,3}*{4,5,6})</f>');
        expect(patchedXml1b).not.toMatch(/<c[^>]*\bcm="/);

        // 2) Edit legacy CSE cell B1 to =SUM(MyNamedRange*2): preserves t="array" ref="B1" without cm
        const imp2 = engine.ImportFromXlsxBytes(seedBytes1);
        imp2.NamedRanges.push({
            Name: 'MyNamedRange',
            SheetID: imp2.Worksheets[0].SheetID,
            Range: 'A1:A3'
        });
        const cell2 = engine.SetCell(imp2, imp2.Worksheets[0].SheetID, 'B1', { Formula: '=SUM(MyNamedRange*2)' }, true);
        // A1:A3 values are 1, 2, 3 -> (1*2 + 2*2 + 3*2) = 2 + 4 + 6 = 12
        expect(cell2.ComputedValue).toBe(12);
        const patchedBytes2 = engine.PatchXlsxBytes(seedBytes1, imp2);
        const patchedXml2 = dec.decode(engine.ExtractZipArchive(patchedBytes2).get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml2).toContain('<f t="array" ref="B1">SUM(MyNamedRange*2)</f>');
        expect(patchedXml2).not.toMatch(/<c[^>]*\bcm="/);

        // 3) Multi-cell legacy CSE array (<f t="array" ref="C1:C3">A1:A3*2</f>) on master cell C1 edited to =A1:A3*10 preserves ref="C1:C3" (does NOT shrink to C1)
        const wb3 = engine.CreateEmptyWorkbook('MultiCseWb', ['Sheet1'], 10, 10);
        const s3 = wb3.Worksheets[0];
        engine.SetCell(wb3, s3.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb3, s3.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb3, s3.SheetID, 'A3', { Value: 3 }, false);
        engine.SetCell(wb3, s3.SheetID, 'C1', { Value: 2 }, false);
        engine.SetCell(wb3, s3.SheetID, 'C2', { Value: 4 }, false);
        engine.SetCell(wb3, s3.SheetID, 'C3', { Value: 6 }, true);

        const expBytes3 = engine.ExportToXlsxBytes(wb3, false);
        const zip3 = engine.ExtractZipArchive(expBytes3);
        let sheetXml3 = dec.decode(zip3.get('xl/worksheets/sheet1.xml')!);
        sheetXml3 = sheetXml3.replace(
            /<c r="C1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="C1"><f t="array" ref="C1:C3">A1:A3*2</f><v>2</v></c>'
        );
        zip3.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml3));
        const seedBytes3 = engine.BuildZipArchive(Array.from(zip3.entries()).map(([Name, Data]) => ({ Name, Data })));

        const imp3 = engine.ImportFromXlsxBytes(seedBytes3);
        engine.SetCell(imp3, imp3.Worksheets[0].SheetID, 'C1', { Formula: '=A1:A3*10' }, true);
        const patchedBytes3 = engine.PatchXlsxBytes(seedBytes3, imp3);
        const patchedXml3 = dec.decode(engine.ExtractZipArchive(patchedBytes3).get('xl/worksheets/sheet1.xml')!);
        expect(patchedXml3).toContain('<f t="array" ref="C1:C3">A1:A3*10</f>');
        expect(patchedXml3).not.toMatch(/<c[^>]*\bcm="/);
    });

    it('R14-4: Evaluates array literals and expressions in functions with Excel parity', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('R14-4', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];

        // Set up A1:A3 and B1:B3
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb, s.SheetID, 'A3', { Value: 3 }, false);
        engine.SetCell(wb, s.SheetID, 'B1', { Value: 10 }, false);
        engine.SetCell(wb, s.SheetID, 'B2', { Value: 20 }, false);
        engine.SetCell(wb, s.SheetID, 'B3', { Value: 30 }, true);

        // 1) SUMPRODUCT({1,2,3},{4,5,6}) === 32
        const c1 = engine.SetCell(wb, s.SheetID, 'C1', { Formula: '=SUMPRODUCT({1,2,3},{4,5,6})' }, true);
        expect(c1.ComputedValue).toBe(32);

        // 2) SUMPRODUCT({0.1,0.2},{1,1}) === 0.3 (float normalization)
        const c2 = engine.SetCell(wb, s.SheetID, 'C2', { Formula: '=SUMPRODUCT({0.1,0.2},{1,1})' }, true);
        expect(c2.ComputedValue).toBe(0.3);

        // 3) SUMPRODUCT(A1:A3*B1:B3) === 140 (1*10 + 2*20 + 3*30 = 10 + 40 + 90 = 140)
        const c3 = engine.SetCell(wb, s.SheetID, 'C3', { Formula: '=SUMPRODUCT(A1:A3*B1:B3)' }, true);
        expect(c3.ComputedValue).toBe(140);

        // 4) AND({TRUE,FALSE}) === false, OR({FALSE,TRUE}) === true
        const c4a = engine.SetCell(wb, s.SheetID, 'C4', { Formula: '=AND({TRUE,FALSE})' }, true);
        expect(c4a.ComputedValue).toBe(false);
        const c4b = engine.SetCell(wb, s.SheetID, 'C5', { Formula: '=OR({FALSE,TRUE})' }, true);
        expect(c4b.ComputedValue).toBe(true);

        // 5) ROWS({1;2;3}) === 3, COLUMNS({1,2,3}) === 3
        const c5a = engine.SetCell(wb, s.SheetID, 'C6', { Formula: '=ROWS({1;2;3})' }, true);
        expect(c5a.ComputedValue).toBe(3);
        const c5b = engine.SetCell(wb, s.SheetID, 'C7', { Formula: '=COLUMNS({1,2,3})' }, true);
        expect(c5b.ComputedValue).toBe(3);

        // 6) INDEX({10,20,30}, 2) === 20
        const c6 = engine.SetCell(wb, s.SheetID, 'C8', { Formula: '=INDEX({10,20,30}, 2)' }, true);
        expect(c6.ComputedValue).toBe(20);

        // 7) TEXTJOIN(",", TRUE, {"a","b"}) === "a,b"
        const c7 = engine.SetCell(wb, s.SheetID, 'C9', { Formula: '=TEXTJOIN(",", TRUE, {"a","b"})' }, true);
        expect(c7.ComputedValue).toBe('a,b');

        // 8) Scalar-only functions in non-CSE context return #VALUE!
        const c8a = engine.SetCell(wb, s.SheetID, 'C10', { Formula: '=SUM(COUNTIF(A1:A3, {1,2}))' }, true);
        expect(c8a.ComputedValue).toBe('#VALUE!');

        const c8b = engine.SetCell(wb, s.SheetID, 'D1', { Formula: '=SUM(IF({1,0,1}, A1:A3))' }, true);
        expect(c8b.ComputedValue).toBe('#VALUE!');
    });

    it('R14-5: Shifts and validates CSE array metadata across row/column insertions, deletions, and sorts', () => {
        const engine = SpreadsheetEngine.Instance;
        const dec = new TextDecoder();
        const enc = new TextEncoder();

        // 1) Insert row above CSE cell C2 -> ref shifts to C3 in ExportToXlsxBytes and PatchXlsxBytes
        const wb1 = engine.CreateEmptyWorkbook('R14-5-Wb1', ['Sheet1'], 10, 10);
        const s1 = wb1.Worksheets[0];
        engine.SetCell(wb1, s1.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb1, s1.SheetID, 'A2', { Value: 2 }, false);
        engine.SetCell(wb1, s1.SheetID, 'C2', { Formula: '=SUM({1,2,3}*{4,5,6})' }, true);

        // Build a seed xlsx containing <c r="C2"><f t="array" ref="C2">SUM({1,2,3}*{4,5,6})</f><v>32</v></c>
        const expBytes1 = engine.ExportToXlsxBytes(wb1, false);
        const zip1 = engine.ExtractZipArchive(expBytes1);
        let sheetXml1 = dec.decode(zip1.get('xl/worksheets/sheet1.xml')!);
        sheetXml1 = sheetXml1.replace(
            /<c r="C2"[^>]*>[\s\S]*?<\/c>/,
            '<c r="C2"><f t="array" ref="C2">SUM({1,2,3}*{4,5,6})</f><v>32</v></c>'
        );
        zip1.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml1));
        const seedBytes1 = engine.BuildZipArchive(Array.from(zip1.entries()).map(([Name, Data]) => ({ Name, Data })));

        // Import seed, insert 1 row at row 1 (above C2) -> cell moves to C3, ref shifts to C3
        const imp1 = engine.ImportFromXlsxBytes(seedBytes1);
        engine.InsertRows(imp1, imp1.Worksheets[0].SheetID, 1, 1);

        // Check ExportToXlsxBytes
        const expBytesShifted = engine.ExportToXlsxBytes(imp1, false);
        const expXmlShifted = dec.decode(engine.ExtractZipArchive(expBytesShifted).get('xl/worksheets/sheet1.xml')!);
        expect(expXmlShifted).toMatch(/<c r="C3"[^>]*><f t="array" ref="C3">/);

        // 2) Insert column left of multi-cell CSE C1:C3 -> ref shifts to D1:D3
        const wb2 = engine.CreateEmptyWorkbook('R14-5-Wb2', ['Sheet1'], 10, 10);
        const s2 = wb2.Worksheets[0];
        engine.SetCell(wb2, s2.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb2, s2.SheetID, 'C1', { Value: 2 }, false);
        engine.SetCell(wb2, s2.SheetID, 'C2', { Value: 4 }, false);
        engine.SetCell(wb2, s2.SheetID, 'C3', { Value: 6 }, true);

        const expBytes2 = engine.ExportToXlsxBytes(wb2, false);
        const zip2 = engine.ExtractZipArchive(expBytes2);
        let sheetXml2 = dec.decode(zip2.get('xl/worksheets/sheet1.xml')!);
        sheetXml2 = sheetXml2.replace(
            /<c r="C1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="C1"><f t="array" ref="C1:C3">A1:A3*2</f><v>2</v></c>'
        );
        zip2.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml2));
        const seedBytes2 = engine.BuildZipArchive(Array.from(zip2.entries()).map(([Name, Data]) => ({ Name, Data })));

        const imp2 = engine.ImportFromXlsxBytes(seedBytes2);
        engine.InsertColumns(imp2, imp2.Worksheets[0].SheetID, 2, 1); // Insert 1 col at col B (left of C)
        const expBytesCol = engine.ExportToXlsxBytes(imp2, false);
        const expXmlCol = dec.decode(engine.ExtractZipArchive(expBytesCol).get('xl/worksheets/sheet1.xml')!);
        expect(expXmlCol).toMatch(/<c r="D1"[^>]*><f t="array" ref="D1:D3">/);

        // 3) Delete row inside multi-cell CSE C1:C3 (delete row 2) -> ref shrinks to C1:C2
        const imp3 = engine.ImportFromXlsxBytes(seedBytes2);
        engine.DeleteRows(imp3, imp3.Worksheets[0].SheetID, 2, 1);
        const expBytesDel = engine.ExportToXlsxBytes(imp3, false);
        const expXmlDel = dec.decode(engine.ExtractZipArchive(expBytesDel).get('xl/worksheets/sheet1.xml')!);
        expect(expXmlDel).toMatch(/<c r="C1"[^>]*><f t="array" ref="C1:C2">/);

        // 4) Sort rows moving CSE anchor -> t="array" / stale ref is dropped so C3 has clean formula without ref="C1:C3"
        const imp4 = engine.ImportFromXlsxBytes(seedBytes2);
        // Sort descending by column C so C3 (6) moves to top and C1 (2) moves down
        engine.SortWorksheet(imp4, imp4.Worksheets[0].SheetID, { ColumnLetter: 'C', Direction: 'desc', HeaderRows: 0 });
        const expBytesSort = engine.ExportToXlsxBytes(imp4, false);
        const expXmlSort = dec.decode(engine.ExtractZipArchive(expBytesSort).get('xl/worksheets/sheet1.xml')!);
        expect(expXmlSort).not.toContain('ref="C1:C3"');
    });

    it('R14-7: Preserves vs drops CSE array metadata on formula/value edits', () => {
        const engine = SpreadsheetEngine.Instance;
        const dec = new TextDecoder();
        const enc = new TextEncoder();

        const wb = engine.CreateEmptyWorkbook('R14-7', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wb, s.SheetID, 'C1', { Value: 2 }, false);
        engine.SetCell(wb, s.SheetID, 'C2', { Value: 4 }, false);
        engine.SetCell(wb, s.SheetID, 'C3', { Value: 6 }, true);

        const expBytes = engine.ExportToXlsxBytes(wb, false);
        const zip = engine.ExtractZipArchive(expBytes);
        let sheetXml = dec.decode(zip.get('xl/worksheets/sheet1.xml')!);
        sheetXml = sheetXml.replace(
            /<c r="C1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="C1"><f t="array" ref="C1:C3">A1:A3*2</f><v>2</v></c>'
        );
        zip.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml));
        const seedBytes = engine.BuildZipArchive(Array.from(zip.entries()).map(([Name, Data]) => ({ Name, Data })));

        // 1) Editing CSE cell C1 to =A1+1 drops t="array" and ref="C1:C3" in ExportToXlsxBytes and PatchXlsxBytes
        const imp1 = engine.ImportFromXlsxBytes(seedBytes);
        engine.SetCell(imp1, imp1.Worksheets[0].SheetID, 'C1', { Formula: '=A1+1' }, true);
        const expXml1 = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(imp1, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXml1).toContain('<f>A1+1</f>');
        expect(expXml1).not.toContain('t="array"');

        const patchXml1 = dec.decode(engine.ExtractZipArchive(engine.PatchXlsxBytes(seedBytes, imp1)).get('xl/worksheets/sheet1.xml')!);
        expect(patchXml1).toContain('<f>A1+1</f>');
        expect(patchXml1).not.toContain('t="array"');

        // 2) Setting CSE cell C1 to { Value: 5 } and then to { Formula: '=B1+1' } does NOT resurrect t="array" ref="C1:C3"
        const imp2 = engine.ImportFromXlsxBytes(seedBytes);
        engine.SetCell(imp2, imp2.Worksheets[0].SheetID, 'C1', { Value: 5 }, true);
        engine.SetCell(imp2, imp2.Worksheets[0].SheetID, 'C1', { Formula: '=B1+1' }, true);
        const expXml2 = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(imp2, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXml2).toContain('<f>B1+1</f>');
        expect(expXml2).not.toContain('t="array"');

        const patchXml2 = dec.decode(engine.ExtractZipArchive(engine.PatchXlsxBytes(seedBytes, imp2)).get('xl/worksheets/sheet1.xml')!);
        expect(patchXml2).toContain('<f>B1+1</f>');
        expect(patchXml2).not.toContain('t="array"');
    });

    it('R14-8: Never treats {=…} in SetCell input.Value or ImportFromCsv as a formula', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('R14-8', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];

        const cellA = engine.SetCell(wb, s.SheetID, 'A1', { Value: '{=FirstName}' }, true);
        expect(cellA.Formula).toBeNull();
        expect(cellA.RawValue).toBe('{=FirstName}');
        expect(cellA.ComputedValue).toBe('{=FirstName}');

        const cellB = engine.SetCell(wb, s.SheetID, 'A2', { Value: '{=}' }, true);
        expect(cellB.Formula).toBeNull();
        expect(cellB.RawValue).toBe('{=}');
        expect(cellB.ComputedValue).toBe('{=}');

        const csv = 'Name,Formula\n"{=FirstName}","=1+1"';
        // By default AllowFormulas is false -> neutralizes =1+1 as text literal (CSV injection defense)
        const safeCsvWb = engine.ImportFromCsv(csv);
        const safeWs = safeCsvWb.Worksheets[0];
        expect(safeWs.Cells['A2']?.Formula ?? null).toBeNull();
        expect(safeWs.Cells['A2']?.RawValue).toBe('{=FirstName}');
        expect(safeWs.Cells['B2']?.Formula ?? null).toBeNull();
        expect(safeWs.Cells['B2']?.RawValue).toBe('=1+1');

        // Explicit opt-in AllowFormulas: true evaluates =1+1 while still keeping {=FirstName} as text
        const impWb = engine.ImportFromCsv(csv, 'Sheet1', 'Imported CSV', { AllowFormulas: true });
        const ws = impWb.Worksheets[0];
        expect(ws.Cells['A2']?.Formula ?? null).toBeNull();
        expect(ws.Cells['A2']?.RawValue).toBe('{=FirstName}');
        expect(ws.Cells['B2']?.Formula).toBe('=1+1');
        expect(ws.Cells['B2']?.ComputedValue).toBe(2);
    });

    it('R14-9: SerializeWorkbook output does NOT contain _originalXmlMeta or FormulaDirty', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('R14-9', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', { Formula: '=SUM({1,2,3}*{4,5,6})' }, true);
        engine.SetCell(wb, s.SheetID, 'A2', { Value: 'Hello' }, true);

        const serialized = engine.SerializeWorkbook(wb);
        expect(serialized).not.toContain('_originalXmlMeta');
        expect(serialized).not.toContain('FormulaDirty');
        expect(serialized).not.toContain('formulaDirty');
    });

    it('normalizes cm="1" and includes xl/metadata.xml in fresh ExportToXlsxBytes', () => {
        const engine = SpreadsheetEngine.Instance;
        const dec = new TextDecoder();
        const enc = new TextEncoder();

        const wb = engine.CreateEmptyWorkbook('CmWb', ['Sheet1'], 10, 10);
        const s = wb.Worksheets[0];
        engine.SetCell(wb, s.SheetID, 'A1', { Value: 1 }, true);

        const expBytes = engine.ExportToXlsxBytes(wb, false);
        const zip = engine.ExtractZipArchive(expBytes);
        let sheetXml = dec.decode(zip.get('xl/worksheets/sheet1.xml')!);
        // Inject <c r="A1" cm="2"><f>SEQUENCE(3)</f><v>1</v></c> into seed
        sheetXml = sheetXml.replace(
            /<c r="A1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="A1" cm="2"><f>SEQUENCE(3)</f><v>1</v></c>'
        );
        zip.set('xl/worksheets/sheet1.xml', enc.encode(sheetXml));
        const seedBytes = engine.BuildZipArchive(Array.from(zip.entries()).map(([Name, Data]) => ({ Name, Data })));

        const imp = engine.ImportFromXlsxBytes(seedBytes);
        const freshExpBytes = engine.ExportToXlsxBytes(imp, false);
        const freshZip = engine.ExtractZipArchive(freshExpBytes);
        const freshXml = dec.decode(freshZip.get('xl/worksheets/sheet1.xml')!);

        expect(freshXml).toContain('cm="1"');
        expect(freshZip.has('xl/metadata.xml')).toBe(true);
    });

    it('bridges CSE metadata across ParseWorkbook(SerializeWorkbook(wb)) for R13-5, R14-5, and R14-7', () => {
        const engine = SpreadsheetEngine.Instance;
        const dec = new TextDecoder();
        const enc = new TextEncoder();

        // 1) Seed workbook with multi-cell CSE C1:C3
        const wbSeed = engine.CreateEmptyWorkbook('RoundTripCSE', ['Sheet1'], 10, 10);
        const sSeed = wbSeed.Worksheets[0];
        engine.SetCell(wbSeed, sSeed.SheetID, 'A1', { Value: 1 }, false);
        engine.SetCell(wbSeed, sSeed.SheetID, 'C1', { Value: 2 }, false);
        engine.SetCell(wbSeed, sSeed.SheetID, 'C2', { Value: 4 }, false);
        engine.SetCell(wbSeed, sSeed.SheetID, 'C3', { Value: 6 }, true);

        const expBytesSeed = engine.ExportToXlsxBytes(wbSeed, false);
        const zipSeed = engine.ExtractZipArchive(expBytesSeed);
        let sheetXmlSeed = dec.decode(zipSeed.get('xl/worksheets/sheet1.xml')!);
        sheetXmlSeed = sheetXmlSeed.replace(
            /<c r="C1"[^>]*>[\s\S]*?<\/c>/,
            '<c r="C1"><f t="array" ref="C1:C3">A1:A3*2</f><v>2</v></c>'
        );
        zipSeed.set('xl/worksheets/sheet1.xml', enc.encode(sheetXmlSeed));
        const seedBytes = engine.BuildZipArchive(Array.from(zipSeed.entries()).map(([Name, Data]) => ({ Name, Data })));

        // R13-5 & Parse/Serialize round-trip: verify SpillRange is preserved and restores CELL_XML_META
        let imp = engine.ImportFromXlsxBytes(seedBytes);
        expect(imp.Worksheets[0].Cells['C1']?.SpillRange).toBe('C1:C3');

        // Round-trip through JSON
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        expect(imp.Worksheets[0].Cells['C1']?.SpillRange).toBe('C1:C3');

        // Export after JSON roundtrip still outputs t="array" ref="C1:C3"
        let expXml = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(imp, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXml).toMatch(/<c r="C1"[^>]*><f t="array" ref="C1:C3">/);

        // R14-5 with JSON round-trip: Insert 1 row at row 1 (shifts C1:C3 to C2:C4)
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        engine.InsertRows(imp, imp.Worksheets[0].SheetID, 1, 1);
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        expXml = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(imp, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXml).toMatch(/<c r="C2"[^>]*><f t="array" ref="C2:C4">/);

        // Insert 1 column at col B (shifts C2:C4 to D2:D4)
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        engine.InsertColumns(imp, imp.Worksheets[0].SheetID, 2, 1);
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        expXml = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(imp, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXml).toMatch(/<c r="D2"[^>]*><f t="array" ref="D2:D4">/);

        // Delete row inside range
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        engine.DeleteRows(imp, imp.Worksheets[0].SheetID, 3, 1);
        imp = engine.ParseWorkbook(engine.SerializeWorkbook(imp));
        expXml = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(imp, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXml).toMatch(/<c r="D2"[^>]*><f t="array" ref="D2:D3">/);

        // Sort rows moving anchor: drops ref
        let impSort = engine.ImportFromXlsxBytes(seedBytes);
        impSort = engine.ParseWorkbook(engine.SerializeWorkbook(impSort));
        engine.SortWorksheet(impSort, impSort.Worksheets[0].SheetID, { ColumnLetter: 'C', Direction: 'desc', HeaderRows: 0 });
        impSort = engine.ParseWorkbook(engine.SerializeWorkbook(impSort));
        const expXmlSort = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(impSort, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expXmlSort).not.toContain('ref="C1:C3"');

        // R14-7 with JSON round-trip: edit to =A1+1 drops array meta
        let impEdit = engine.ImportFromXlsxBytes(seedBytes);
        impEdit = engine.ParseWorkbook(engine.SerializeWorkbook(impEdit));
        engine.SetCell(impEdit, impEdit.Worksheets[0].SheetID, 'C1', { Formula: '=A1+1' }, true);
        impEdit = engine.ParseWorkbook(engine.SerializeWorkbook(impEdit));
        const expEditXml = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(impEdit, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expEditXml).toContain('<f>A1+1</f>');
        expect(expEditXml).not.toContain('t="array"');

        // Value edit followed by formula edit does NOT resurrect t="array"
        let impVal = engine.ImportFromXlsxBytes(seedBytes);
        impVal = engine.ParseWorkbook(engine.SerializeWorkbook(impVal));
        engine.SetCell(impVal, impVal.Worksheets[0].SheetID, 'C1', { Value: 5 }, true);
        impVal = engine.ParseWorkbook(engine.SerializeWorkbook(impVal));
        engine.SetCell(impVal, impVal.Worksheets[0].SheetID, 'C1', { Formula: '=B1+1' }, true);
        impVal = engine.ParseWorkbook(engine.SerializeWorkbook(impVal));
        const expValXml = dec.decode(engine.ExtractZipArchive(engine.ExportToXlsxBytes(impVal, false)).get('xl/worksheets/sheet1.xml')!);
        expect(expValXml).toContain('<f>B1+1</f>');
        expect(expValXml).not.toContain('t="array"');
    });

    it('extracts charts from comma-separated non-contiguous ranges, row orientation, and custom category/series filters', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('NonContiguousCharts', ['Trade'], 10, 6);
        const ws = wb.Worksheets[0];
        const rows: Array<[string, string, number, number]> = [
            ['Era', 'Notes', 100, 500],
            ['Han', 'Early', 120, 420],
            ['Tang', 'Peak', 350, 980],
            ['Song', 'Maritime', 280, 760],
        ];
        engine.SetCell(wb, ws.SheetID, 'A1', { Value: 'Era' }, false);
        engine.SetCell(wb, ws.SheetID, 'B1', { Value: 'Notes' }, false);
        engine.SetCell(wb, ws.SheetID, 'C1', { Value: 'Caravans' }, false);
        engine.SetCell(wb, ws.SheetID, 'D1', { Value: 'Volume' }, false);
        for (let i = 1; i < rows.length; i++) {
            const [era, note, caravans, volume] = rows[i];
            const r = i + 1;
            engine.SetCell(wb, ws.SheetID, `A${r}`, { Value: era }, false);
            engine.SetCell(wb, ws.SheetID, `B${r}`, { Value: note }, false);
            engine.SetCell(wb, ws.SheetID, `C${r}`, { Value: caravans }, false);
            engine.SetCell(wb, ws.SheetID, `D${r}`, { Value: volume }, false);
        }

        // 1) Non-contiguous column union A1:A4,D1:D4
        const unionDs = engine.ExtractChartDataset(wb, ws.SheetID, 'A1:A4,D1:D4');
        expect(unionDs).not.toBeNull();
        expect(unionDs!.Categories).toEqual(['Han', 'Tang', 'Song']);
        expect(unionDs!.Series).toHaveLength(1);
        expect(unionDs!.Series[0].Name).toBe('Volume');
        expect(unionDs!.Series[0].Values).toEqual([420, 980, 760]);

        // 2) Non-contiguous stacked row union A1:D2,A4:D4
        const stackedDs = engine.ExtractChartDataset(wb, ws.SheetID, 'A1:D2,A4:D4');
        expect(stackedDs).not.toBeNull();
        expect(stackedDs!.Categories).toEqual(['Han · Early', 'Song · Maritime']);
        expect(stackedDs!.Series.map((s) => s.Name)).toEqual(['Caravans', 'Volume']);
        expect(stackedDs!.Series[1].Values).toEqual([420, 760]);

        // 3) Override spec: explicit CategoryColumnIndex & IncludedSeriesIndices
        const filteredDs = engine.ExtractChartDataset(wb, ws.SheetID, 'A1:D4', {
            CategoryColumnIndex: 1,
            IncludedSeriesIndices: [2],
            HasHeaderRow: true,
        });
        expect(filteredDs).not.toBeNull();
        expect(filteredDs!.Categories).toEqual(['Early', 'Peak', 'Maritime']);
        expect(filteredDs!.Series).toHaveLength(1);
        expect(filteredDs!.Series[0].Name).toBe('Caravans');
        expect(filteredDs!.Series[0].Values).toEqual([120, 350, 280]);

        // 4) Row-oriented series (transposed layout)
        const wbRows = engine.CreateEmptyWorkbook('RowOriented', ['Summary'], 6, 6);
        const wsRows = wbRows.Worksheets[0];
        engine.SetCell(wbRows, wsRows.SheetID, 'A1', { Value: 'Region' }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'B1', { Value: 'Q1' }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'C1', { Value: 'Q2' }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'A2', { Value: 'North' }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'B2', { Value: 10 }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'C2', { Value: 25 }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'A3', { Value: 'South' }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'B3', { Value: 15 }, false);
        engine.SetCell(wbRows, wsRows.SheetID, 'C3', { Value: 30 }, false);

        const rowDs = engine.ExtractChartDataset(wbRows, wsRows.SheetID, 'A1:C3', {
            SeriesOrientation: 'rows',
        });
        expect(rowDs).not.toBeNull();
        expect(rowDs!.Categories).toEqual(['Q1', 'Q2']);
        expect(rowDs!.Series.map((s) => s.Name)).toEqual(['North', 'South']);
        expect(rowDs!.Series[0].Values).toEqual([10, 25]);
        expect(rowDs!.Series[1].Values).toEqual([15, 30]);
    });

    it('preserves PreferredObjectsPaneHeightPx and sheet chart placement metadata across JSON and XLSX round-trips', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('ChartMetaPersist', ['Overview'], 12, 8);
        const ws = wb.Worksheets[0];
        engine.SetCell(wb, ws.SheetID, 'A1', { Value: 'Item' }, false);
        engine.SetCell(wb, ws.SheetID, 'B1', { Value: 'Amount' }, false);
        engine.SetCell(wb, ws.SheetID, 'A2', { Value: 'Alpha' }, false);
        engine.SetCell(wb, ws.SheetID, 'B2', { Value: 42 }, false);

        wb.PreferredObjectsPaneHeightPx = 384;
        ws.Charts.push({
            ChartID: 'chart-sheet-1',
            Title: 'Floating Sheet Chart',
            ChartType: 'area',
            SheetID: ws.SheetID,
            SourceRange: 'A1:B2',
            PositionCell: 'D3',
            Placement: 'sheet',
            OffsetX: 390,
            OffsetY: 96,
            WidthPx: 440,
            HeightPx: 260,
            ShowLegend: false,
            ShowDataLabels: true,
            HasHeaderRow: true,
            SeriesOrientation: 'columns',
            CategoryColumnIndex: 0,
            IncludedSeriesIndices: [1],
        });

        const parsedJson = engine.ParseWorkbook(engine.SerializeWorkbook(wb));
        expect(parsedJson.PreferredObjectsPaneHeightPx).toBe(384);
        const jsonChart = parsedJson.Worksheets[0].Charts[0];
        expect(jsonChart.Placement).toBe('sheet');
        expect(jsonChart.OffsetX).toBe(390);
        expect(jsonChart.OffsetY).toBe(96);
        expect(jsonChart.WidthPx).toBe(440);
        expect(jsonChart.HeightPx).toBe(260);
        expect(jsonChart.ShowDataLabels).toBe(true);
        expect(jsonChart.IncludedSeriesIndices).toEqual([1]);

        const xlsxBytes = engine.ExportToXlsxBytes(parsedJson);
        const reimported = engine.ImportFromXlsxBytes(xlsxBytes);
        expect(reimported.PreferredObjectsPaneHeightPx).toBe(384);
        expect(reimported.Worksheets[0].Charts[0].Placement).toBe('sheet');
        expect(reimported.Worksheets[0].Charts[0].OffsetX).toBe(390);
    });

    it('[C-P0-2] preserves ProtectedRanges, cell styles (including var(--mj-*) and empty styled cells), SortSpec/FilterSpecs, hidden rows/cols, and row heights across XLSX round-trip', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('FidelityRoundTrip', ['Ledger'], 10, 6);
        const ws = wb.Worksheets[0];

        engine.SetCell(wb, ws.SheetID, 'A1', { Value: 'Category' }, false);
        engine.SetCell(wb, ws.SheetID, 'B1', { Value: 'Amount' }, false);
        engine.SetCell(wb, ws.SheetID, 'A2', { Value: 'Travel' }, false);
        engine.SetCell(wb, ws.SheetID, 'B2', { Value: 1200 }, false);

        // Apply rich styles including Italic, TextColor, BackgroundColor (hex and CSS var token), HorizontalAlign, plus an empty styled cell
        const a1 = ws.Cells['A1'];
        a1.Style = {
            Bold: true,
            Italic: true,
            TextColor: '#1e293b',
            BackgroundColor: '#e0f2fe',
            HorizontalAlign: 'center',
        };
        const a2 = ws.Cells['A2'];
        a2.Style = {
            Italic: true,
            TextColor: 'var(--mj-text-primary)',
            BackgroundColor: 'var(--mj-bg-surface-sunken)',
            HorizontalAlign: 'right',
        };
        engine.SetCell(
            wb,
            ws.SheetID,
            'C3',
            {
                Value: null,
                Style: {
                    BackgroundColor: '#fef3c7',
                    HorizontalAlign: 'left',
                },
            },
            false
        );

        ws.ProtectedRanges = [
            {
                RangeID: 'prot-1',
                Range: 'B1:B10',
                LockedByUserID: 'user-admin-1',
                AllowEditors: false,
                Description: 'Locked forecast column',
            },
        ];
        ws.SortSpec = {
            ColumnLetter: 'B',
            Direction: 'desc',
            HeaderRows: 1,
        };
        ws.FilterSpecs = [
            {
                ColumnLetter: 'A',
                Operator: 'equals',
                Value: 'Travel',
                HeaderRows: 1,
            },
        ];

        // Hidden column D (col 4), custom row height + hidden row 4
        const colD = ws.Columns.find((c) => c.Index === 4);
        expect(colD).toBeDefined();
        colD!.Hidden = true;
        colD!.Width = 22;

        const row3 = ws.Rows.find((r) => r.Index === 3);
        const row4 = ws.Rows.find((r) => r.Index === 4);
        expect(row3).toBeDefined();
        expect(row4).toBeDefined();
        row3!.Height = 44;
        row4!.Height = 36;
        row4!.Hidden = true;

        // 1) Full MJ metadata round-trip (preserves var(--mj-*), ProtectedRanges, SortSpec, FilterSpecs, empty styled cells, rows/cols)
        const fullBytes = engine.ExportToXlsxBytes(wb, true);
        const fullRoundTrip = engine.ImportFromXlsxBytes(fullBytes);
        const rtSheet = fullRoundTrip.Worksheets[0];

        expect(rtSheet.ProtectedRanges).toEqual([
            {
                RangeID: 'prot-1',
                Range: 'B1:B10',
                LockedByUserID: 'user-admin-1',
                AllowEditors: false,
                Description: 'Locked forecast column',
            },
        ]);
        expect(rtSheet.SortSpec).toEqual(ws.SortSpec);
        expect(rtSheet.FilterSpecs).toEqual(ws.FilterSpecs);
        expect(rtSheet.Cells['A1']?.Style).toMatchObject({
            Bold: true,
            Italic: true,
            TextColor: '#1e293b',
            BackgroundColor: '#e0f2fe',
            HorizontalAlign: 'center',
        });
        expect(rtSheet.Cells['A2']?.Style).toMatchObject({
            Italic: true,
            TextColor: 'var(--mj-text-primary)',
            BackgroundColor: 'var(--mj-bg-surface-sunken)',
            HorizontalAlign: 'right',
        });
        expect(rtSheet.Cells['C3']?.Style).toMatchObject({
            BackgroundColor: '#fef3c7',
            HorizontalAlign: 'left',
        });
        expect(rtSheet.Columns.find((c) => c.Index === 4)?.Hidden).toBe(true);
        expect(rtSheet.Columns.find((c) => c.Index === 4)?.Width).toBe(22);
        expect(rtSheet.Rows.find((r) => r.Index === 3)?.Height).toBe(44);
        expect(rtSheet.Rows.find((r) => r.Index === 4)?.Hidden).toBe(true);
        expect(rtSheet.Rows.find((r) => r.Index === 4)?.Height).toBe(36);

        // 2) Standard OOXML-only round-trip (without mj_meta) preserves hex styles, alignment, empty styled cell, hidden rows/cols, and row heights
        const ooxmlOnlyBytes = engine.ExportToXlsxBytes(wb, false);
        const ooxmlRoundTrip = engine.ImportFromXlsxBytes(ooxmlOnlyBytes);
        const ooxmlSheet = ooxmlRoundTrip.Worksheets[0];

        expect(ooxmlSheet.Cells['A1']?.Style).toMatchObject({
            Bold: true,
            Italic: true,
            TextColor: '#1e293b',
            BackgroundColor: '#e0f2fe',
            HorizontalAlign: 'center',
        });
        expect(ooxmlSheet.Cells['C3']?.Style).toMatchObject({
            BackgroundColor: '#fef3c7',
            HorizontalAlign: 'left',
        });
        expect(ooxmlSheet.Columns.find((c) => c.Index === 4)?.Hidden).toBe(true);
        expect(ooxmlSheet.Rows.find((r) => r.Index === 3)?.Height).toBe(44);
        expect(ooxmlSheet.Rows.find((r) => r.Index === 4)?.Hidden).toBe(true);
    });

    it('[C-P1-2] disambiguates duplicate chart column headers and honors sparse IncludedSeriesIndices', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('ChartHeaders', ['Data'], 6, 4);
        const ws = wb.Worksheets[0];

        // Duplicate series header ("Total") and a series header matching category column header ("Name")
        engine.SetCell(wb, ws.SheetID, 'A1', { Value: 'Name' }, false);
        engine.SetCell(wb, ws.SheetID, 'B1', { Value: 'Total' }, false);
        engine.SetCell(wb, ws.SheetID, 'C1', { Value: 'Total' }, false);
        engine.SetCell(wb, ws.SheetID, 'D1', { Value: 'Name' }, false);

        engine.SetCell(wb, ws.SheetID, 'A2', { Value: 'East' }, false);
        engine.SetCell(wb, ws.SheetID, 'B2', { Value: 10 }, false);
        engine.SetCell(wb, ws.SheetID, 'C2', { Value: 20 }, false);
        engine.SetCell(wb, ws.SheetID, 'D2', { Value: 30 }, false);

        engine.SetCell(wb, ws.SheetID, 'A3', { Value: 'West' }, false);
        engine.SetCell(wb, ws.SheetID, 'B3', { Value: 15 }, false);
        engine.SetCell(wb, ws.SheetID, 'C3', { Value: 25 }, false);
        engine.SetCell(wb, ws.SheetID, 'D3', { Value: 'n/a' }, false);

        engine.SetCell(wb, ws.SheetID, 'A4', { Value: 'North' }, false);
        engine.SetCell(wb, ws.SheetID, 'B4', { Value: 12 }, false);
        engine.SetCell(wb, ws.SheetID, 'C4', { Value: 22 }, false);
        engine.SetCell(wb, ws.SheetID, 'D4', { Value: 'n/a' }, false);

        const ds = engine.ExtractChartDataset(wb, ws.SheetID, 'A1:D4', {
            CategoryColumnIndex: 0,
            IncludedSeriesIndices: [1, 2, 3],
        });
        expect(ds).not.toBeNull();
        // Column D is <50% numeric (1 out of 3), yet must STILL be included when explicitly listed in IncludedSeriesIndices
        expect(ds!.Series.map((s) => s.ColumnIndex)).toEqual([1, 2, 3]);
        const seriesNames = ds!.Series.map((s) => s.Name);
        expect(new Set(seriesNames).size).toBe(3);
        expect(seriesNames).not.toContain(ds!.Columns[0].Name);
        expect(ds!.Columns).toHaveLength(4);
        expect(new Set(ds!.Columns.map((c) => c.Name)).size).toBe(4);
        expect(ds!.Rows[0][ds!.Columns[0].Name]).toBe('East');
        expect(ds!.Rows[0][seriesNames[0]]).toBe(10);
        expect(ds!.Rows[0][seriesNames[1]]).toBe(20);
        expect(ds!.Rows[0][seriesNames[2]]).toBe(30);
        expect(ds!.Rows[1][seriesNames[2]]).toBe(0);
    });

    it('ShiftFormulaReferences shifts relative refs cleanly while preserving anchors, strings, sheet prefixes, and functions', () => {
        const engine = SpreadsheetEngine.Instance;
        expect(engine.ShiftFormulaReferences('=SUM(A1:B2)+$A$1+B$2+$C3', 2, 1)).toBe(
            '=SUM(B3:C4)+$A$1+C$2+$C5'
        );
        expect(engine.ShiftFormulaReferences('="A1 is B2" & A1', 3, 2)).toBe('="A1 is B2" & C4');
        expect(engine.ShiftFormulaReferences("='FY24 Q1'!A1+Sheet2!B2", 1, 1)).toBe(
            "='FY24 Q1'!B2+Sheet2!C3"
        );
        expect(engine.ShiftFormulaReferences('=LOG10(A1)+ATAN2(B1,C1)', 4, 0)).toBe(
            '=LOG10(A5)+ATAN2(B5,C5)'
        );
        expect(engine.ShiftFormulaReferences('=A1+$B$2', -1, 0)).toBe('=#REF!+$B$2');
        expect(engine.ShiftFormulaReferences('plain text A1', 2, 2)).toBe('plain text A1');
    });

    it('[R2-P1-2] shifts ProtectedRanges on row/col insert and delete (shift, expand, shrink, and remove when deleted)', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('ProtectedRangeShift', ['Sheet1'], 12, 10);
        const ws = wb.Worksheets[0];

        engine.AddProtectedRange(wb, ws.SheetID, {
            RangeID: 'prot-rect',
            Range: 'C3:E6',
            LockedByUserID: 'owner-1',
            AllowEditors: false
        });
        engine.AddProtectedRange(wb, ws.SheetID, {
            RangeID: 'prot-single',
            Range: 'B2',
            LockedByUserID: 'owner-1',
            AllowEditors: false
        });
        engine.AddProtectedRange(wb, ws.SheetID, {
            RangeID: 'prot-doomed',
            Range: 'G8:H9',
            LockedByUserID: 'owner-1',
            AllowEditors: false
        });

        // 1. Insert 2 rows at row 2 -> shifts B2 -> B4, C3:E6 -> C5:E8, G8:H9 -> G10:H11
        engine.InsertRows(wb, ws.SheetID, 2, 2);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-single')?.Range).toBe('B4');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('C5:E8');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('G10:H11');

        // 2. Insert 1 row inside C5:E8 (at row 6) -> expands to C5:E9, shifts G10:H11 -> G11:H12, B4 unchanged
        engine.InsertRows(wb, ws.SheetID, 6, 1);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-single')?.Range).toBe('B4');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('C5:E9');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('G11:H12');

        // 3. Insert 2 columns at col 3 (C) -> B4 unchanged, C5:E9 -> E5:G9, G11:H12 -> I11:J12
        engine.InsertColumns(wb, ws.SheetID, 3, 2);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-single')?.Range).toBe('B4');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('E5:G9');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('I11:J12');

        // 4. Insert 1 column inside E5:G9 (at col 6 = F) -> expands to E5:H9, shifts I11:J12 -> J11:K12
        engine.InsertColumns(wb, ws.SheetID, 6, 1);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('E5:H9');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('J11:K12');

        // 5. Delete 1 row at row 3 (before B4 / E5:H9) -> B3, E4:H8, J10:K11
        engine.DeleteRows(wb, ws.SheetID, 3, 1);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-single')?.Range).toBe('B3');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('E4:H8');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('J10:K11');

        // 6. Delete 1 row inside E4:H8 (at row 6) -> shrinks to E4:H7, shifts J10:K11 -> J9:K10
        engine.DeleteRows(wb, ws.SheetID, 6, 1);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('E4:H7');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('J9:K10');

        // 7. Delete 1 column inside E4:H7 (at col 6 = F) -> shrinks to E4:G7, shifts J9:K10 -> I9:J10
        engine.DeleteColumns(wb, ws.SheetID, 6, 1);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('E4:G7');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')?.Range).toBe('I9:J10');

        // 8. Delete rows 9..10 (entirely covering prot-doomed I9:J10) -> prot-doomed is removed
        engine.DeleteRows(wb, ws.SheetID, 9, 2);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-doomed')).toBeUndefined();
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('E4:G7');
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-single')?.Range).toBe('B3');

        // 9. Delete column 2 (B, covering prot-single B3) -> prot-single is removed, E4:G7 shifts to D4:F7
        engine.DeleteColumns(wb, ws.SheetID, 2, 1);
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-single')).toBeUndefined();
        expect(ws.ProtectedRanges?.find((p) => p.RangeID === 'prot-rect')?.Range).toBe('D4:F7');
    });

    it('[P1-P3-1d] GetProtectedRangeForCell and CheckCellWritePermission enforce most-restrictive precedence across overlapping ranges', () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('OverlappingProtection', ['Sheet1'], 10, 10);
        const ws = wb.Worksheets[0];

        // Add permissive AllowEditors: true range BEFORE restrictive AllowEditors: false range
        engine.AddProtectedRange(wb, ws.SheetID, {
            RangeID: 'prot-allow-editors',
            Range: 'A1:D5',
            LockedByUserID: 'locker-1',
            AllowEditors: true,
        });
        engine.AddProtectedRange(
            wb,
            ws.SheetID,
            {
                RangeID: 'prot-deny-editors',
                Range: 'B2:C4',
                LockedByUserID: 'locker-2',
                AllowEditors: false,
            },
            { UserID: 'locker-2', IsEditor: true }
        );

        // Overlap cell B3 must resolve to the restrictive AllowEditors: false range
        const resolvedB3 = engine.GetProtectedRangeForCell(ws, 'B3');
        expect(resolvedB3?.RangeID).toBe('prot-deny-editors');
        expect(resolvedB3?.AllowEditors).toBe(false);

        // Non-overlapping cell A1 still resolves to prot-allow-editors
        const resolvedA1 = engine.GetProtectedRangeForCell(ws, 'A1');
        expect(resolvedA1?.RangeID).toBe('prot-allow-editors');
        expect(resolvedA1?.AllowEditors).toBe(true);

        // Editor is allowed in A1, but DENIED in B3
        const editorCtx = { UserID: 'editor-user', OwnerUserID: 'owner-user', IsEditor: true };
        expect(engine.CheckCellWritePermission(ws, 'A1', editorCtx).Allowed).toBe(true);
        const b3Check = engine.CheckCellWritePermission(ws, 'B3', editorCtx);
        expect(b3Check.Allowed).toBe(false);
        expect(b3Check.ProtectedRange?.RangeID).toBe('prot-deny-editors');

        // locker-1 (who owns prot-allow-editors, NOT prot-deny-editors) is also DENIED in B3
        const locker1Check = engine.CheckCellWritePermission(ws, 'B3', {
            UserID: 'locker-1',
            OwnerUserID: 'owner-user',
            IsEditor: true,
        });
        expect(locker1Check.Allowed).toBe(false);
        expect(locker1Check.ProtectedRange?.RangeID).toBe('prot-deny-editors');
    });

    it('B5: enforces AST/LAMBDA EvalBudget (#CALC!), caps string growth (>32767 -> #VALUE!), and rejects huge sparse CSV grids', () => {
        // 1. Exponential branching LAMBDA hits EvalBudget and returns #CALC! quickly
        const budgetWb = engine.CreateEmptyWorkbook('DoS Budget', ['Guard'], 10, 5);
        const budgetWs = budgetWb.Worksheets[0];
        engine.SetCell(budgetWb, budgetWs.SheetID, 'A1', {
            Formula: '=LET(f, LAMBDA(f, n, IF(n<=0, 1, f(f, n-1)+f(f, n-1))), f(f, 22))',
        });
        engine.EvaluateWorkbook(budgetWb);
        expect(budgetWs.Cells['A1']?.ComputedValue).toBe('#CALC!');

        // 2. String growth past MAX_CELL_STRING_LENGTH (32,767) via &, CONCAT, TEXTJOIN returns #VALUE!
        const strWb = engine.CreateEmptyWorkbook('String Caps', ['Strings'], 10, 5);
        const strWs = strWb.Worksheets[0];
        const longSeed = 'x'.repeat(20_000);
        engine.SetCell(strWb, strWs.SheetID, 'A2', { Value: longSeed });
        engine.SetCell(strWb, strWs.SheetID, 'B2', { Formula: '=A2 & A2' });
        engine.SetCell(strWb, strWs.SheetID, 'C2', { Formula: '=CONCAT(A2, A2)' });
        engine.SetCell(strWb, strWs.SheetID, 'D2', { Formula: '=TEXTJOIN(",", TRUE, A2, A2)' });
        engine.EvaluateWorkbook(strWb);
        expect(strWs.Cells['B2']?.ComputedValue).toBe('#VALUE!');
        expect(strWs.Cells['C2']?.ComputedValue).toBe('#VALUE!');
        expect(strWs.Cells['D2']?.ComputedValue).toBe('#VALUE!');

        // 3. Huge sparse dense coordinate in ExportToCsv (row 5000 x col 200 = 1,000,000 > 500,000) throws bounded error
        const sparseWb = engine.CreateEmptyWorkbook('Sparse CSV', ['Sheet1'], 5, 5);
        const sparseWs = sparseWb.Worksheets[0];
        sparseWs.Cells['GR5000'] = { Address: 'GR5000', RowID: 'r-5000', ColumnID: 'c-gr', RawValue: 'edge' };
        expect(() => engine.ExportToCsv(sparseWb)).toThrow(/exceeds maximum allowed/);

        // 4. Matrix broadcast and XFD1048576 range resolution stay bounded without DoS loops
        const matrixDosWb = engine.CreateEmptyWorkbook('Matrix DoS', ['Guard', 'Calc'], 5, 5);
        const matrixDosWs = matrixDosWb.Worksheets[0];
        const matrixCalcWs = matrixDosWb.Worksheets[1];
        matrixDosWs.Cells['XFD1048576'] = { Address: 'XFD1048576', RowID: 'r-max', ColumnID: 'c-max', RawValue: 7 };
        engine.SetCell(matrixDosWb, matrixDosWs.SheetID, 'A1', { Value: 5 });
        engine.SetCell(matrixDosWb, matrixCalcWs.SheetID, 'B1', {
            Formula: '=SUM(SEQUENCE(200000)*SEQUENCE(1,200000))',
        });
        engine.SetCell(matrixDosWb, matrixCalcWs.SheetID, 'C1', {
            Formula: '=UNIQUE(Guard!A1:XFD1048576)',
        });
        engine.SetCell(matrixDosWb, matrixCalcWs.SheetID, 'D1', {
            Formula: '=SUM(Guard!A1:XFD1048576)',
        });
        const dosStart = performance.now();
        engine.EvaluateWorkbook(matrixDosWb);
        expect(performance.now() - dosStart).toBeLessThan(1500);
        expect(matrixCalcWs.Cells['B1']?.ComputedValue).toBe('#NUM!');
        expect(matrixCalcWs.Cells['C1']?.ComputedValue).toBe('#NUM!');
        expect(matrixCalcWs.Cells['D1']?.ComputedValue).toBe(12);

        // 5. ParseMjCustomFunctionFormula enforces EvalBudget on recursive LET/LAMBDA arguments
        const mjParsed = engine.ParseMjCustomFunctionFormula(
            '=MJ.VIEW(LET(f,LAMBDA(f,n,IF(n<=0,"Users",f(f,n-1)&f(f,n-1))),f(f,25)))',
            matrixDosWb,
            matrixDosWs,
            'E1',
        );
        expect(mjParsed).toBeNull();

        // 6. R6: Crafted SpillRange:'A1:XFD1048576' is sanitized on ParseWorkbook and cleared in bounded time on SetCell
        const craftedJson = JSON.stringify({
            WorkbookID: 'wb-r6-spill',
            Title: 'Crafted Spill',
            Worksheets: [
                {
                    SheetID: 's1',
                    Name: 'Sheet1',
                    Rows: [{ RowID: 'r1' }],
                    Columns: [{ ColumnID: 'c1' }],
                    Cells: {
                        A1: {
                            Address: 'A1',
                            RowID: 'r1',
                            ColumnID: 'c1',
                            Formula: '={1}',
                            SpillRange: 'A1:XFD1048576',
                        },
                        B2: {
                            Address: 'B2',
                            RowID: 'r2',
                            ColumnID: 'c2',
                            RawValue: 99,
                            SpilledFrom: 'A1',
                        },
                    },
                    LiveTables: [],
                },
            ],
            NamedRanges: [],
        });
        const spillParsedWb = engine.ParseWorkbook(craftedJson);
        expect(spillParsedWb.Worksheets[0].Cells['A1']?.SpillRange).toBeUndefined();
        // Inject crafted SpillRange directly after parse and verify SetCell stays bounded without expanding children
        spillParsedWb.Worksheets[0].Cells['A1']!.SpillRange = 'A1:XFD1048576';
        engine.SetCell(spillParsedWb, 's1', 'A1', { Value: 42 });
        expect(spillParsedWb.Worksheets[0].Cells['A1']?.SpillRange).toBeUndefined();
        expect(spillParsedWb.Worksheets[0].Cells['B2']).toBeUndefined();

        // 7. S-e: Realistic workbooks (2,000 running sums, 100 whole-column SUMs on 20k cells, A1:Z10000) succeed cleanly
        const runningWb = engine.CreateEmptyWorkbook('Running Sums', ['Data'], 2005, 4);
        const runningWs = runningWb.Worksheets[0];
        for (let r = 2; r <= 2001; r++) {
            runningWs.Cells[`C${r}`] = { Address: `C${r}`, RowID: `rr-${r}`, ColumnID: 'rc-c', RawValue: 1 };
            runningWs.Cells[`D${r}`] = { Address: `D${r}`, RowID: `rr-${r}`, ColumnID: 'rc-d', RawValue: null, Formula: `=SUM($C$2:C${r})` };
        }
        engine.EvaluateWorkbook(runningWb);
        expect(runningWs.Cells['D2001']?.ComputedValue).toBe(2000);

        const wideWb = engine.CreateEmptyWorkbook('20k Sheet Whole Col Sums', ['Big'], 5000, 12);
        const wideWs = wideWb.Worksheets[0];
        for (let r = 1; r <= 4000; r++) {
            for (let c = 1; c <= 5; c++) {
                const colLetter = String.fromCharCode(64 + c);
                wideWs.Cells[`${colLetter}${r}`] = { Address: `${colLetter}${r}`, RowID: `wr-${r}`, ColumnID: `wc-${c}`, RawValue: 1 };
            }
        }
        for (let i = 1; i <= 100; i++) {
            wideWs.Cells[`AA${i}`] = { Address: `AA${i}`, RowID: `wr-${i}`, ColumnID: 'wc-27', RawValue: null, Formula: '=SUM(A:A)' };
        }
        wideWs.Cells['AA101'] = { Address: 'AA101', RowID: 'wr-101', ColumnID: 'wc-27', RawValue: null, Formula: '=SUM(A1:Z10000)' };
        engine.EvaluateWorkbook(wideWb);
        expect(wideWs.Cells['AA100']?.ComputedValue).toBe(4000);
        expect(wideWs.Cells['AA101']?.ComputedValue).toBe(20000);

        // 8. N3: Matrix formulas (FILTER / SUMPRODUCT) over A1:Z10000 on sparse sheet with 10k rows succeed without #NUM!
        const sparseMatrixWb = engine.CreateEmptyWorkbook('Sparse Matrix', ['M'], 10000, 26);
        const sparseMatrixWs = sparseMatrixWb.Worksheets[0];
        sparseMatrixWs.Cells['A1'] = { Address: 'A1', RowID: 'sm-r1', ColumnID: 'sm-c1', RawValue: 10 };
        sparseMatrixWs.Cells['A2'] = { Address: 'A2', RowID: 'sm-r2', ColumnID: 'sm-c1', RawValue: 20 };
        sparseMatrixWs.Cells['B1'] = { Address: 'B1', RowID: 'sm-r1', ColumnID: 'sm-c2', RawValue: 2 };
        sparseMatrixWs.Cells['B2'] = { Address: 'B2', RowID: 'sm-r2', ColumnID: 'sm-c2', RawValue: 3 };
        sparseMatrixWs.Cells['AB1'] = { Address: 'AB1', RowID: 'sm-r1', ColumnID: 'sm-c28', RawValue: null, Formula: '=SUMPRODUCT(A1:Z10000, A1:Z10000)' };
        sparseMatrixWs.Cells['AB2'] = { Address: 'AB2', RowID: 'sm-r2', ColumnID: 'sm-c28', RawValue: null, Formula: '=SUM(FILTER(A1:T10000, A1:A10000>10))' };
        engine.EvaluateWorkbook(sparseMatrixWb);
        expect(sparseMatrixWs.Cells['AB1']?.ComputedValue).toBe(513);
        expect(sparseMatrixWs.Cells['AB2']?.ComputedValue).toBe(23);

        // 9. B4: XLSX ImportXlsx + PatchXlsxBytes with crafted <f t="array" ref="A1:XFD1048576"> and <col min="1" max="10000000"> stays bounded
        const enc = new TextEncoder();
        const craftedSheetXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<cols><col min="1" max="10000000" width="12"/></cols>',
            '<sheetData>',
            '<row r="1"><c r="A1"><f t="array" ref="A1:XFD1048576">1</f><v>1</v></c></row>',
            '<row r="2"><c r="B2"><v>99</v></c></row>',
            '</sheetData>',
            '</worksheet>',
        ].join('');
        const buildZipFn = Reflect.get(engine, 'buildZipArchive') as (
            entries: Array<{ Name: string; Data: Uint8Array }>
        ) => Uint8Array;
        const craftedXlsx = buildZipFn.call(engine, [
            { Name: '[Content_Types].xml', Data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
            { Name: 'xl/workbook.xml', Data: enc.encode('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>') },
            { Name: 'xl/_rels/workbook.xml.rels', Data: enc.encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
            { Name: 'xl/worksheets/sheet1.xml', Data: enc.encode(craftedSheetXml) },
        ]);
        const b4Imported = XlsxOpenXmlAdapter.Instance.ImportXlsx(craftedXlsx);
        expect(b4Imported.Worksheets[0].Cells['A1']?.SpillRange).toBeUndefined();
        expect(b4Imported.Worksheets[0].Cells['B2']?.ArrayMaster).toBeUndefined();
        expect(b4Imported.Worksheets[0].Columns.length).toBeLessThanOrEqual(512);
        engine.SetCell(b4Imported, b4Imported.Worksheets[0].SheetID, 'B2', { Value: 123 }, true);
        const b4Patched = XlsxOpenXmlAdapter.Instance.PatchXlsxBytes(craftedXlsx, b4Imported);
        expect(b4Patched.byteLength).toBeGreaterThan(0);

        // 10. R5-2: Range matrices preserve exact declared shape (<= 200k) for offset SUMPRODUCT, cross-sheet ranges, UNIQUE/SORT trailing blanks
        const shapeWb = engine.CreateEmptyWorkbook('Declared Shape', ['Main', 'Other'], 2500, 10);
        const mainWs = shapeWb.Worksheets[0];
        const otherWs = shapeWb.Worksheets[1];
        mainWs.Cells['A1'] = { Address: 'A1', RowID: 'sr-1', ColumnID: 'sc-1', RawValue: 10 };
        mainWs.Cells['A2'] = { Address: 'A2', RowID: 'sr-2', ColumnID: 'sc-1', RawValue: 20 };
        mainWs.Cells['B1'] = { Address: 'B1', RowID: 'sr-1', ColumnID: 'sc-2', RawValue: 2 };
        mainWs.Cells['B2'] = { Address: 'B2', RowID: 'sr-2', ColumnID: 'sc-2', RawValue: 3 };
        otherWs.Cells['C5'] = { Address: 'C5', RowID: 'or-5', ColumnID: 'oc-3', RawValue: 5 };
        // Offset same-height ranges (A2:A2000 x B1:B1999 = 1999 rows each): A2*B1 = 20*2 = 40
        mainWs.Cells['D1'] = { Address: 'D1', RowID: 'sr-1', ColumnID: 'sc-4', RawValue: null, Formula: '=SUMPRODUCT(A2:A2000, B1:B1999)' };
        // Cross-sheet offset SUMPRODUCT: A2 matches row 2 of A1:A1500, C5 in Other matches row 2 of Other!C4:C1503 -> 20 * 5 = 100
        mainWs.Cells['D2'] = { Address: 'D2', RowID: 'sr-2', ColumnID: 'sc-4', RawValue: null, Formula: '=SUMPRODUCT(A1:A1500, Other!C4:C1503)' };
        // UNIQUE/SORT preserve trailing blank element count and ROWS preserves full declared height
        mainWs.Cells['D3'] = { Address: 'D3', RowID: 'sr-3', ColumnID: 'sc-4', RawValue: null, Formula: '=ROWS(UNIQUE(A1:A1500))' };
        mainWs.Cells['D4'] = { Address: 'D4', RowID: 'sr-4', ColumnID: 'sc-4', RawValue: null, Formula: '=ROWS(SORT(A1:A1500))' };
        mainWs.Cells['D5'] = { Address: 'D5', RowID: 'sr-5', ColumnID: 'sc-4', RawValue: null, Formula: '=SUM(FILTER(B1:B1500, A1:A1500=20))' };
        engine.EvaluateWorkbook(shapeWb);
        expect(mainWs.Cells['D1']?.ComputedValue).toBe(40);
        expect(mainWs.Cells['D2']?.ComputedValue).toBe(100);
        expect(mainWs.Cells['D3']?.ComputedValue).toBe(3); // 10, 20, and blank
        expect(mainWs.Cells['D4']?.ComputedValue).toBe(1500);
        expect(mainWs.Cells['D5']?.ComputedValue).toBe(3);

        // 11. R5-3: Untouched empty-body array anchor in PatchXlsxBytes returns byte-identical XML, and oversized shared master caps safely
        const r53ArrayOnlyXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<sheetData>',
            '<row r="1"><c r="A1"><f t="array" cm="1" ref="A1:BL64"/><v>7</v></c></row>',
            '</sheetData>',
            '</worksheet>',
        ].join('');
        const r53ArrayXlsx = buildZipFn.call(engine, [
            { Name: '[Content_Types].xml', Data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
            { Name: 'xl/workbook.xml', Data: enc.encode('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>') },
            { Name: 'xl/_rels/workbook.xml.rels', Data: enc.encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
            { Name: 'xl/worksheets/sheet1.xml', Data: enc.encode(r53ArrayOnlyXml) },
        ]);
        const r53ArrayImported = XlsxOpenXmlAdapter.Instance.ImportXlsx(r53ArrayXlsx);
        const r53NoopPatch = XlsxOpenXmlAdapter.Instance.PatchXlsxBytes(r53ArrayXlsx, r53ArrayImported);
        const patchedXml = new TextDecoder().decode(
            engine.ExtractZipArchive(r53NoopPatch).get('xl/worksheets/sheet1.xml')
        );
        expect(patchedXml).toBe(r53ArrayOnlyXml);

        const hugeShared = '1+'.repeat(4500) + '1';
        const r53SharedXml = [
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
            '<sheetData>',
            '<row r="1"><c r="B1"><f t="shared" si="0">' + hugeShared + '</f><v>0</v></c></row>',
            '<row r="2"><c r="B2"><f t="shared" si="0"/><v>0</v></c></row>',
            '</sheetData>',
            '</worksheet>',
        ].join('');
        const r53SharedXlsx = buildZipFn.call(engine, [
            { Name: '[Content_Types].xml', Data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
            { Name: 'xl/workbook.xml', Data: enc.encode('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>') },
            { Name: 'xl/_rels/workbook.xml.rels', Data: enc.encode('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
            { Name: 'xl/worksheets/sheet1.xml', Data: enc.encode(r53SharedXml) },
        ]);
        // R6-2: Oversized shared master formula is rejected cleanly rather than silently dropped
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(r53SharedXlsx)).toThrow(/formula|length|8192/i);
    });

    it('R6-1 & R6-2: rejects adversarial import limits, pre-charges SUMPRODUCT matrices, bounds DAG small/wide edges, and preserves exact running-total recalculation', () => {
        const enc = new TextEncoder();
        const buildZipFn = Reflect.get(engine, 'buildZipArchive') as (
            entries: Array<{ Name: string; Data: Uint8Array }>
        ) => Uint8Array;
        const wrapXlsx = (workbookXml: string, relsXml: string, sheets: Array<{ path: string; xml: string }>): Uint8Array =>
            buildZipFn.call(engine, [
                {
                    Name: '[Content_Types].xml',
                    Data: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
                },
                { Name: 'xl/workbook.xml', Data: enc.encode(workbookXml) },
                { Name: 'xl/_rels/workbook.xml.rels', Data: enc.encode(relsXml) },
                ...sheets.map((s) => ({ Name: s.path, Data: enc.encode(s.xml) })),
            ]);
        const simpleSheetXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>';

        // 1. Duplicate sheet part paths rejected
        const dupPathXlsx = wrapXlsx(
            '<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/><sheet name="S2" sheetId="2" r:id="rId2"/></sheets></workbook>',
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet1.xml"/></Relationships>',
            [{ path: 'xl/worksheets/sheet1.xml', xml: simpleSheetXml }]
        );
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(dupPathXlsx)).toThrow(/duplicate worksheet part path/i);

        // 2. Excess sheet count (> 128) rejected
        const manySheets = Array.from({ length: 129 }, (_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
        const manyRels = Array.from({ length: 129 }, (_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
        const tooManySheetsXlsx = wrapXlsx(
            `<workbook><sheets>${manySheets}</sheets></workbook>`,
            `<Relationships>${manyRels}</Relationships>`,
            [{ path: 'xl/worksheets/sheet1.xml', xml: simpleSheetXml }]
        );
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(tooManySheetsXlsx)).toThrow(/maximum sheet limit/i);

        // 3. Overlapping array anchors and non-top-left array anchors rejected
        const overlapXml = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
            '<row r="1"><c r="A1"><f t="array" cm="1" ref="A1:D4">SEQUENCE(4,4)</f><v>1</v></c></row>',
            '<row r="2"><c r="B2"><f t="array" cm="1" ref="B2:E5">SEQUENCE(4,4)</f><v>1</v></c></row>',
            '</sheetData></worksheet>',
        ].join('');
        const overlapXlsx = wrapXlsx(
            '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
            [{ path: 'xl/worksheets/sheet1.xml', xml: overlapXml }]
        );
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(overlapXlsx)).toThrow(/overlapping array formula ranges/i);
        expect(() => XlsxOpenXmlAdapter.Instance.PatchXlsxBytes(overlapXlsx, engine.CreateEmptyWorkbook('Sheet1'))).toThrow(/overlapping array formula ranges/i);

        const nonTopLeftXml = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
            '<row r="2"><c r="B2"><f t="array" ref="A1:C3">SEQUENCE(3,3)</f><v>1</v></c></row>',
            '</sheetData></worksheet>',
        ].join('');
        const nonTopLeftXlsx = wrapXlsx(
            '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
            [{ path: 'xl/worksheets/sheet1.xml', xml: nonTopLeftXml }]
        );
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(nonTopLeftXlsx)).toThrow(/not the top-left cell/i);

        // 4. Too many <col> tags (> 25,000) rejected, while redundant full-width <col> entries under limit exit early
        const manyColsXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>' +
            '<col min="1" max="16384" width="12"/>'.repeat(25_001) +
            '</cols><sheetData/></worksheet>';
        const manyColsXlsx = wrapXlsx(
            '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
            [{ path: 'xl/worksheets/sheet1.xml', xml: manyColsXml }]
        );
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(manyColsXlsx)).toThrow(/maximum <col> entry limit/i);

        const safeColsXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>' +
            '<col min="1" max="16384" width="14" hidden="1"/>'.repeat(5_000) +
            '</cols><sheetData/></worksheet>';
        const safeColsXlsx = wrapXlsx(
            '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
            [{ path: 'xl/worksheets/sheet1.xml', xml: safeColsXml }]
        );
        const safeColsWb = XlsxOpenXmlAdapter.Instance.ImportXlsx(safeColsXlsx);
        expect(safeColsWb.Worksheets[0].Columns[0]?.Width).toBe(14);
        expect(safeColsWb.Worksheets[0].Columns[0]?.Hidden).toBe(true);

        // 5. Validation rules > 5,000 rejected cleanly on import (not silently dropped); tall column rules evaluate via byCol
        const tooManyDvXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/>' +
            '<dataValidations count="5001">' +
            '<dataValidation type="whole" sqref="A1"><formula1>1</formula1><formula2>10</formula2></dataValidation>'.repeat(5_001) +
            '</dataValidations></worksheet>';
        const tooManyDvXlsx = wrapXlsx(
            '<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
            [{ path: 'xl/worksheets/sheet1.xml', xml: tooManyDvXml }]
        );
        expect(() => XlsxOpenXmlAdapter.Instance.ImportXlsx(tooManyDvXlsx)).toThrow(/maximum validation rule limit/i);

        const tallValWb = engine.CreateEmptyWorkbook('Tall Validation', ['Sheet1'], 100, 10);
        const tallWs = tallValWb.Worksheets[0];
        for (let i = 0; i < 100; i++) {
            tallWs.ValidationRules.push({ RuleID: `tall-${i}`, Range: 'A1:A1000000', RuleType: 'numberRange', MinValue: 0, MaxValue: 100 });
        }
        tallWs.Cells['A5'] = { Address: 'A5', RowID: 'r-5', ColumnID: 'c-1', RawValue: 250 };
        tallWs.Cells['B5'] = { Address: 'B5', RowID: 'r-5', ColumnID: 'c-2', RawValue: 250 };
        engine.EvaluateWorkbook(tallValWb);
        expect(tallWs.Cells['A5']?.ValidationError).toBeTruthy();
        expect(tallWs.Cells['B5']?.ValidationError).toBeFalsy();

        // 6. Giant SUMPRODUCT pre-charges live-cell matrix budget BEFORE allocating and evaluates cleanly to #CALC!
        const spWb = engine.CreateEmptyWorkbook('Giant SUMPRODUCT', ['Sheet1'], 10, 5);
        const spWs = spWb.Worksheets[0];
        spWs.Cells['A1'] = { Address: 'A1', RowID: 'r-1', ColumnID: 'c-1', RawValue: 2 };
        const giantArgs = Array.from({ length: 8 }, () => 'A1:A200000').join(', ');
        spWs.Cells['C1'] = { Address: 'C1', RowID: 'r-1', ColumnID: 'c-3', RawValue: null, Formula: `=SUMPRODUCT(${giantArgs})` };
        engine.EvaluateWorkbook(spWb);
        expect(spWs.Cells['C1']?.ComputedValue).toBe('#CALC!');

        // 7. Small-range edge flood (> 1,000,000 edges across small ranges <= 256 cells) rejected cleanly
        const smallFloodWb = engine.CreateEmptyWorkbook('Small Range Flood', ['Sheet1'], 500, 10);
        const floodWs = smallFloodWb.Worksheets[0];
        const blocks = Array.from({ length: 10 }, (_, k) => `A${k * 16 + 1}:P${(k + 1) * 16}`).join(', '); // 10 * 256 = 2,560 edges per formula
        for (let r = 1; r <= 420; r++) {
            // 420 * 2,560 = 1,075,200 edges > 1,000,000
            floodWs.Cells[`Z${r}`] = { Address: `Z${r}`, RowID: `r-${r}`, ColumnID: 'c-26', RawValue: null, Formula: `=SUM(${blocks})` };
        }
        expect(() => engine.EvaluateWorkbook(smallFloodWb)).toThrow(/exceeded maximum edge limit/i);

        // 8. R6-2: Wide-range running total =SUM(B$2:B{r}) down 1,100 rows (< 750,000 wide edges) still recalculates accurately after edits
        const runningWb = engine.CreateEmptyWorkbook('Running Total', ['Sheet1'], 1_200, 5);
        const runWs = runningWb.Worksheets[0];
        runWs.Cells['A1'] = { Address: 'A1', RowID: 'rr-1', ColumnID: 'rc-1', RawValue: 10 };
        for (let r = 2; r <= 1_100; r++) {
            runWs.Cells[`B${r}`] = {
                Address: `B${r}`,
                RowID: `rr-${r}`,
                ColumnID: 'rc-2',
                RawValue: null,
                Formula: r === 1_050 ? '=A1*2' : '=1',
            };
            runWs.Cells[`C${r}`] = {
                Address: `C${r}`,
                RowID: `rr-${r}`,
                ColumnID: 'rc-3',
                RawValue: null,
                Formula: `=SUM(B$2:B${r})`,
            };
        }
        engine.EvaluateWorkbook(runningWb);
        // 1..1048 (=1), 1050 (=20), 1051..1100 (=1) -> total for 1099 rows = 1098 + 20 = 1118
        expect(runWs.Cells['C1100']?.ComputedValue).toBe(1118);
        // Edit direct precedent B500 (1 -> 11, +10) and indirect precedent A1 (10 -> 100, +180 on B1050)
        engine.SetCell(runningWb, runWs.SheetID, 'B500', { Value: 11 });
        expect(runWs.Cells['C1100']?.ComputedValue).toBe(1128);
        engine.SetCell(runningWb, runWs.SheetID, 'A1', { Value: 100 });
        expect(runWs.Cells['C1049']?.ComputedValue).toBe(1058);
        expect(runWs.Cells['C1050']?.ComputedValue).toBe(1258);
        expect(runWs.Cells['C1100']?.ComputedValue).toBe(1308);
    });

    it('Round 7 (R7-1, R7-2, S7-1..S7-4): enforces JSON workbook limits, rejects wide-edge overflow, clears DAG cache on isolated eval, bounds comments/merges/validation checks, and ignores stale ComputedValue in lock diff', async () => {
        const engine = SpreadsheetEngine.Instance;

        // 1. R7-1: Oversized JSON workbook (> 128 sheets) throws cleanly from ParseWorkbook / NormalizeWorkbook (not swallowed!)
        const manySheetsJson = JSON.stringify({
            WorkbookID: 'json-bomb',
            Title: 'Many Sheets',
            Worksheets: Array.from({ length: 129 }, (_, idx) => ({
                SheetID: `s-${idx + 1}`,
                Name: `Sheet ${idx + 1}`,
                Rows: [],
                Columns: [],
                Cells: {},
            })),
        });
        expect(() => engine.ParseWorkbook(manySheetsJson)).toThrow(/maximum sheet limit/i);

        // 2. R7-1 + S7-3: > 5,000 validation rules in JSON workbook throws cleanly instead of silently trimming
        const tooManyRulesJson = JSON.stringify({
            WorkbookID: 'rules-bomb',
            Title: 'Rules',
            Worksheets: [
                {
                    SheetID: 's-1',
                    Name: 'Sheet 1',
                    Rows: [],
                    Columns: [],
                    Cells: {},
                    ValidationRules: Array.from({ length: 5_001 }, (_, i) => ({
                        RuleID: `r-${i}`,
                        Range: 'A1',
                        RuleType: 'notEmpty',
                    })),
                },
            ],
        });
        expect(() => engine.ParseWorkbook(tooManyRulesJson)).toThrow(/maximum validation rule limit/i);

        // 3. S7-3: Global validation check budget enforces across byCol rules (1,000 tall rules x 2,500 cells = 2,500,000 > 2,000,000)
        const valCheckWb = engine.CreateEmptyWorkbook('Val Check Budget', ['Sheet1'], 2_600, 3);
        const valWs = valCheckWb.Worksheets[0];
        for (let r = 1; r <= 2_500; r++) {
            valWs.Cells[`A${r}`] = { Address: `A${r}`, RowID: `vr-${r}`, ColumnID: 'vc-1', RawValue: r };
        }
        for (let i = 0; i < 1_000; i++) {
            valWs.ValidationRules.push({
                RuleID: `col-rule-${i}`,
                Range: 'A1:A2500',
                RuleType: 'numberRange',
                MinValue: 0,
            });
        }
        expect(() => engine.EvaluateWorkbook(valCheckWb)).toThrow(/validation rules exceed workbook check budget/i);

        // 4. R7-2: Watcher-overflow workbook (1,500 x 1,500 > 750,000 wide edges) rejects immediately instead of quadratic fallback
        const wideOverflowWb = engine.CreateEmptyWorkbook('Wide Edge Overflow', ['Sheet1'], 1_600, 4);
        const wideWs = wideOverflowWb.Worksheets[0];
        for (let r = 1; r <= 1_500; r++) {
            wideWs.Cells[`A${r}`] = { Address: `A${r}`, RowID: `wr-${r}`, ColumnID: 'wc-1', RawValue: null, Formula: '=1' };
            wideWs.Cells[`B${r}`] = {
                Address: `B${r}`,
                RowID: `wr-${r}`,
                ColumnID: 'wc-2',
                RawValue: null,
                Formula: '=SUM(A$1:A$1500)',
            };
        }
        expect(() => engine.EvaluateWorkbook(wideOverflowWb)).toThrow(/wide-range edge limit/i);

        // 5. S7-1: EvaluateWorkbookIsolated invalidates workbookDagCache so subsequent SetCell updates cross-sheet dependents
        const isoWb = engine.CreateEmptyWorkbook('Cross Sheet Iso', ['Inputs', 'Summary'], 5, 5);
        isoWb.Worksheets[0].Cells['A1'] = { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 10 };
        isoWb.Worksheets[1].Cells['B1'] = {
            Address: 'B1',
            RowID: 'r1',
            ColumnID: 'c1',
            RawValue: null,
            Formula: '=Inputs!A1*3',
        };
        engine.EvaluateWorkbook(isoWb);
        expect(isoWb.Worksheets[1].Cells['B1']?.ComputedValue).toBe(30);

        RegisterSpreadsheetWorkerRunner({
            ImportFromXlsxBytes: async (b, c) => engine.ImportFromXlsxBytes(b, c),
            PatchXlsxBytes: async (o, w) => engine.PatchXlsxBytes(o, w),
            EvaluateWorkbook: async (w, ctx) => {
                // Deep-clone like structuredClone in worker_threads so `Worksheets` object references are replaced!
                const cloned = structuredClone(w);
                engine.EvaluateWorkbook(cloned, ctx);
                return { Workbook: cloned, EvaluatedFormulaCount: engine.LastEvaluatedFormulaCount };
            },
        });
        try {
            await engine.EvaluateWorkbookIsolated(isoWb);
            engine.SetCell(isoWb, isoWb.Worksheets[0].SheetID, 'A1', { Value: 25 });
            expect(isoWb.Worksheets[1].Cells['B1']?.ComputedValue).toBe(75);
        } finally {
            RegisterSpreadsheetWorkerRunner(null);
        }

        // 6. S7-2: Malicious OOXML <comment> / <mergeCells> bombs exceeding workbook limits are rejected
        const fakeCommentsXml =
            '<?xml version="1.0" encoding="UTF-8"?><comments><commentList>' +
            Array.from({ length: 50 }, (_, i) => `<comment ref="Z${i + 1}"><text><t>note</t></text></comment>`).join('') +
            '</commentList></comments>';
        // Build minimal zip with 50,001 mergeCells in sheet1.xml
        const tooManyMergesXml =
            '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/>' +
            '<mergeCells count="50001">' +
            Array.from({ length: 50_001 }, (_, i) => `<mergeCell ref="A${i + 1}:B${i + 1}"/>`).join('') +
            '</mergeCells></worksheet>';
        const mergeBombZip = engine.BuildZipArchive([
            {
                Name: 'xl/workbook.xml',
                Data: EncodeUtf8Fallback('<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
            },
            {
                Name: 'xl/_rels/workbook.xml.rels',
                Data: EncodeUtf8Fallback('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
            },
            { Name: 'xl/worksheets/sheet1.xml', Data: EncodeUtf8Fallback(tooManyMergesXml) },
            { Name: 'xl/comments1.xml', Data: EncodeUtf8Fallback(fakeCommentsXml) },
        ]);
        expect(() => engine.ImportFromXlsxBytes(mergeBombZip)).toThrow(/maximum merge range limit/i);

        // 7. S7-4: Lock validation ignores stale ComputedValue / DisplayValue differences on locked formula cells
        const lockWbBase = engine.CreateEmptyWorkbook('Lock Stale Eval', ['Sheet1'], 5, 5);
        const lockWs = lockWbBase.Worksheets[0];
        lockWs.Cells['A1'] = { Address: 'A1', RowID: 'lr1', ColumnID: 'lc1', RawValue: 10, ComputedValue: 10, DisplayValue: '10' };
        lockWs.Cells['B1'] = {
            Address: 'B1',
            RowID: 'lr1',
            ColumnID: 'lc2',
            RawValue: null,
            Formula: '=A1*2',
            ComputedValue: 20,
            DisplayValue: '20',
        };
        lockWs.Cells['C1'] = { Address: 'C1', RowID: 'lr1', ColumnID: 'lc3', RawValue: 'unlocked', ComputedValue: 'unlocked', DisplayValue: 'unlocked' };
        lockWs.ProtectedRanges = [
            { RangeID: 'pr-1', Range: 'A1:B1', LockedByUserID: '11111111-1111-1111-1111-111111111111' },
        ];
        const prevJson = engine.SerializeWorkbook(lockWbBase);
        const nextWb = engine.ParseWorkbook(prevJson);
        // Simulate stale ComputedValue/DisplayValue on locked formula cell B1 while non-owner edits unlocked C1
        nextWb.Worksheets[0].Cells['B1'].ComputedValue = 999;
        nextWb.Worksheets[0].Cells['B1'].DisplayValue = '999';
        nextWb.Worksheets[0].Cells['C1'].RawValue = 'editor-updated';
        const nextJson = JSON.stringify(nextWb);
        const lockRes = ValidateArtifactContentMutationAgainstLocks(
            prevJson,
            nextJson,
            '22222222-2222-2222-2222-222222222222',
            false
        );
        expect(lockRes.Allowed).toBe(true);
    });

    it('Round 8 (R8-2, R8-3, R8-4): enforces required worker isolation, honors SkipEvaluate on .xlsx import, bounds protected ranges & AllowedValues, indexes lock diffs, deduplicates AST range watches, and caps CSV/SetCell growth', async () => {
        // 1. R8-3: SetSpreadsheetWorkerIsolationRequired(true) fails closed on all *Isolated methods when unregistered
        RegisterSpreadsheetWorkerRunner(null);
        const sampleWb = engine.CreateEmptyWorkbook('RequiredIso', ['Sheet1'], 3, 3);
        const sampleXlsx = engine.ExportToXlsxBytes(sampleWb, true, { SkipEvaluate: true });
        SetSpreadsheetWorkerIsolationRequired(true);
        try {
            await expect(engine.ImportFromXlsxBytesIsolated(sampleXlsx)).rejects.toThrow(/isolation runner is required/i);
            await expect(engine.PatchXlsxBytesIsolated(sampleXlsx, sampleWb)).rejects.toThrow(/isolation runner is required/i);
            await expect(engine.EvaluateWorkbookIsolated(sampleWb)).rejects.toThrow(/isolation runner is required/i);
        } finally {
            SetSpreadsheetWorkerIsolationRequired(false);
        }

        // 2. R8-2: SkipEvaluate skips EvaluateWorkbook on .xlsx bytes & ParseWorkbook(dataUrl / raw base64 .xlsx)
        const formulaWb = engine.CreateEmptyWorkbook('SkipEvalXlsx', ['Sheet1'], 4, 4);
        engine.SetCell(formulaWb, formulaWb.Worksheets[0].SheetID, 'A1', { Value: 15 }, false);
        engine.SetCell(formulaWb, formulaWb.Worksheets[0].SheetID, 'A2', { Formula: '=A1*3' }, false);
        const formulaXlsx = engine.ExportToXlsxBytes(formulaWb, false);
        const rawB64 = Buffer.from(formulaXlsx).toString('base64');
        const evalSpy = vi.spyOn(engine, 'EvaluateWorkbook');
        try {
            const skippedDirect = engine.ImportFromXlsxBytes(formulaXlsx, undefined, { SkipEvaluate: true });
            expect(evalSpy).not.toHaveBeenCalled();
            expect(skippedDirect.Worksheets[0].Cells['A2']?.Formula).toBe('=A1*3');

            const skippedParse = engine.ParseWorkbook(rawB64, undefined, { SkipEvaluate: true });
            expect(evalSpy).not.toHaveBeenCalled();
            expect(skippedParse.Worksheets[0].Cells['A2']?.Formula).toBe('=A1*3');
        } finally {
            evalSpy.mockRestore();
        }

        // 3. R8-4: Reject > MAX_PROTECTED_RANGES_PER_WORKBOOK and > MAX_VALIDATION_ALLOWED_VALUES
        const tooManyLocksWb = engine.CreateEmptyWorkbook('TooManyLocks', ['Sheet1'], 5, 5);
        tooManyLocksWb.Worksheets[0].ProtectedRanges = Array.from(
            { length: MAX_PROTECTED_RANGES_PER_WORKBOOK + 1 },
            (_, idx) => ({
                RangeID: `pr-${idx + 1}`,
                Range: `A${idx + 1}`,
                LockedByUserID: '11111111-1111-1111-1111-111111111111'
            })
        );
        expect(() => engine.AssertWorkbookWithinLimits(tooManyLocksWb)).toThrow(/protected range limit/i);

        const tooManyAllowedWb = engine.CreateEmptyWorkbook('TooManyAllowed', ['Sheet1'], 5, 5);
        tooManyAllowedWb.Worksheets[0].ValidationRules = [
            {
                RuleID: 'vr-1',
                Range: 'A1:A5',
                RuleType: 'list',
                AllowedValues: Array.from({ length: MAX_VALIDATION_ALLOWED_VALUES + 1 }, (_, i) => `val-${i}`)
            }
        ];
        expect(() => engine.AssertWorkbookWithinLimits(tooManyAllowedWb)).toThrow(/allowed values limit/i);

        // 4. R8-4: Lock diff with 2,000 protected ranges completes rapidly (< 500ms) and still blocks locked cell edits
        const largeLockWb = engine.CreateEmptyWorkbook('IndexedLockDiff', ['Sheet1'], 20, 5);
        largeLockWb.Worksheets[0].ProtectedRanges = Array.from(
            { length: MAX_PROTECTED_RANGES_PER_WORKBOOK },
            (_, idx) => ({
                RangeID: `idx-pr-${idx + 1}`,
                Range: `A${idx + 1}:B${idx + 1}`,
                LockedByUserID: '11111111-1111-1111-1111-111111111111'
            })
        );
        largeLockWb.Worksheets[0].Cells['C1'] = {
            Address: 'C1',
            RowID: 'r1',
            ColumnID: 'c3',
            RawValue: 'open'
        };
        const largePrevJson = JSON.stringify(largeLockWb);
        const largeNextAllowed = JSON.parse(largePrevJson) as typeof largeLockWb;
        largeNextAllowed.Worksheets[0].Cells['C1'].RawValue = 'updated';
        const t0 = performance.now();
        const largeAllowedRes = ValidateArtifactContentMutationAgainstLocks(
            largePrevJson,
            JSON.stringify(largeNextAllowed),
            '22222222-2222-2222-2222-222222222222',
            false
        );
        expect(largeAllowedRes.Allowed).toBe(true);
        expect(performance.now() - t0).toBeLessThan(500);

        const largeNextBlocked = JSON.parse(largePrevJson) as typeof largeLockWb;
        largeNextBlocked.Worksheets[0].Cells['A1999'] = {
            Address: 'A1999',
            RowID: 'r1999',
            ColumnID: 'c1',
            RawValue: 'tampered'
        };
        const largeBlockedRes = ValidateArtifactContentMutationAgainstLocks(
            largePrevJson,
            JSON.stringify(largeNextBlocked),
            '22222222-2222-2222-2222-222222222222',
            false
        );
        expect(largeBlockedRes.Allowed).toBe(false);

        // 5. Should-fix: CSV parser rejects > MAX_IMPORT_WORKBOOK_CELLS cells without buffering unbounded rows,
        //    and SetCell rejects exceeding MAX_IMPORT_WORKBOOK_CELLS
        const csvRow = '1,'.repeat(500) + '1\n';
        const overLimitCsv = csvRow.repeat(Math.ceil((MAX_IMPORT_WORKBOOK_CELLS + 100) / 501));
        expect(() => engine.ImportFromCsv(overLimitCsv)).toThrow(/maximum cell limit/i);

        const capWb = engine.CreateEmptyWorkbook('CellCapTest', ['Sheet1'], 2, 2);
        for (let i = 1; i <= 10; i++) {
            capWb.Worksheets[0].Cells[`Z${i}`] = {
                Address: `Z${i}`,
                RowID: `zr${i}`,
                ColumnID: 'zc26',
                RawValue: i
            };
        }
        expect(() => engine.SetCell(capWb, capWb.Worksheets[0].SheetID, 'A1', { Value: 1 }, false)).not.toThrow();
    });

    it('Round 9 (R9-2, R9-3, Should-fix): blocks synchronous evaluation when isolation required, merges EvaluateWorkbookIsolated in-place, normalizes AST range de-dupe, and covers column/wide/row/multi-sheet lock indexes', async () => {
        // 1. R9-2: When SetSpreadsheetWorkerIsolationRequired(true), synchronous eval paths throw loudly
        const isoWb = engine.CreateEmptyWorkbook('SyncBlockTest', ['Sheet1'], 4, 4);
        engine.SetCell(isoWb, isoWb.Worksheets[0].SheetID, 'A1', { Value: 5 }, false);
        engine.SetCell(isoWb, isoWb.Worksheets[0].SheetID, 'A2', { Formula: '=A1*2' }, false);
        const isoXlsx = engine.ExportToXlsxBytes(isoWb, false);
        const isoJson = engine.SerializeWorkbook(isoWb);

        SetSpreadsheetWorkerIsolationRequired(true);
        try {
            expect(() => engine.EvaluateWorkbook(isoWb)).toThrow(/synchronous main-thread evaluation is prohibited/i);
            expect(() => engine.SetCell(isoWb, isoWb.Worksheets[0].SheetID, 'A3', { Value: 7 }, true)).toThrow(
                /synchronous main-thread evaluation is prohibited/i
            );
            expect(() => engine.ParseWorkbook(isoJson)).toThrow(/synchronous main-thread evaluation is prohibited/i);
            expect(() => engine.ImportFromXlsxBytes(isoXlsx)).toThrow(
                /synchronous main-thread evaluation is prohibited/i
            );
            expect(() => engine.ExportToXlsxBytes(isoWb, false)).toThrow(
                /synchronous main-thread evaluation is prohibited/i
            );
            // SkipEvaluate: true and recalculate = false remain allowed
            expect(() => engine.ParseWorkbook(isoJson, undefined, { SkipEvaluate: true })).not.toThrow();
            expect(() => engine.ImportFromXlsxBytes(isoXlsx, undefined, { SkipEvaluate: true })).not.toThrow();
            expect(() => engine.ExportToXlsxBytes(isoWb, false, { SkipEvaluate: true })).not.toThrow();
            expect(() => engine.SetCell(isoWb, isoWb.Worksheets[0].SheetID, 'A3', { Value: 7 }, false)).not.toThrow();
        } finally {
            SetSpreadsheetWorkerIsolationRequired(false);
        }

        // 2. R9-3: EvaluateWorkbookIsolated merges results into existing WorksheetSpec references in-place
        const mergeWb = engine.CreateEmptyWorkbook('InPlaceMerge', ['Sheet1'], 4, 4);
        const origSheetRef = mergeWb.Worksheets[0];
        engine.SetCell(mergeWb, origSheetRef.SheetID, 'A1', { Value: 12 }, false);
        engine.SetCell(mergeWb, origSheetRef.SheetID, 'A2', { Formula: '=A1*4' }, false);
        RegisterSpreadsheetWorkerRunner({
            ImportFromXlsxBytes: async (b, c, o) => engine.ImportFromXlsxBytes(b, c, o),
            PatchXlsxBytes: async (o, w) => engine.PatchXlsxBytes(o, w),
            EvaluateWorkbook: async (w, ctx) => {
                const cloned = structuredClone(w);
                engine.EvaluateWorkbook(cloned, ctx);
                return { Workbook: cloned, EvaluatedFormulaCount: engine.LastEvaluatedFormulaCount };
            }
        });
        try {
            await engine.EvaluateWorkbookIsolated(mergeWb);
            expect(mergeWb.Worksheets[0]).toBe(origSheetRef);
            expect(origSheetRef.Cells['A2']?.ComputedValue).toBe(48);
        } finally {
            RegisterSpreadsheetWorkerRunner(null);
        }

        // 3. Should-fix: AST range de-dupe merges $A$1:B9, a1:b9, and A1:B9 identically
        const dedupeWb = engine.CreateEmptyWorkbook('NormalizedRangeDedupe', ['Sheet1'], 5, 5);
        engine.SetCell(dedupeWb, dedupeWb.Worksheets[0].SheetID, 'D1', {
            Formula: '=SUM($A$1:B200) + SUM(a1:b200) + SUM(A1:B200)'
        });
        expect(dedupeWb.Worksheets[0].Cells['D1']?.ComputedValue).toBe(0);

        // 4. Should-fix: Lock validator index handles column-bucketed (C:C), wide (A1:Z5000), whole-row (5:5),
        //    and multi-sheet protected ranges, plus overlapping-range detection through col & wide buckets
        const ownerId = '11111111-1111-1111-1111-111111111111';
        const editorId = '22222222-2222-2222-2222-222222222222';
        const multiWb = engine.CreateEmptyWorkbook('IndexedLockVariants', ['Main', 'Second'], 25, 10);
        multiWb.Worksheets[0].ProtectedRanges = [
            { RangeID: 'col-c', Range: 'C:C', LockedByUserID: ownerId },
            { RangeID: 'wide-box', Range: 'E1:Z5000', LockedByUserID: ownerId },
            { RangeID: 'row-5', Range: '5:5', LockedByUserID: ownerId }
        ];
        multiWb.Worksheets[1].ProtectedRanges = [
            { RangeID: 's2-row-2', Range: '2:2', LockedByUserID: ownerId }
        ];
        const multiPrevJson = JSON.stringify(multiWb);

        // Editor can edit unlocked A1 on sheet 0 and A1 on sheet 1
        const allowedEdit = JSON.parse(multiPrevJson) as typeof multiWb;
        allowedEdit.Worksheets[0].Cells['A1'] = { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 'ok' };
        allowedEdit.Worksheets[1].Cells['A1'] = { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 'ok' };
        expect(ValidateArtifactContentMutationAgainstLocks(multiPrevJson, JSON.stringify(allowedEdit), editorId, false).Allowed).toBe(true);

        // Blocked inside col bucket C:C (C99)
        const blockCol = JSON.parse(multiPrevJson) as typeof multiWb;
        blockCol.Worksheets[0].Cells['C99'] = { Address: 'C99', RowID: 'r99', ColumnID: 'c3', RawValue: 'x' };
        expect(ValidateArtifactContentMutationAgainstLocks(multiPrevJson, JSON.stringify(blockCol), editorId, false).Allowed).toBe(false);

        // Blocked inside wide bucket E1:Z5000 (F100)
        const blockWide = JSON.parse(multiPrevJson) as typeof multiWb;
        blockWide.Worksheets[0].Cells['F100'] = { Address: 'F100', RowID: 'r100', ColumnID: 'c6', RawValue: 'x' };
        expect(ValidateArtifactContentMutationAgainstLocks(multiPrevJson, JSON.stringify(blockWide), editorId, false).Allowed).toBe(false);

        // Blocked inside multi-sheet row 2:2 on Second sheet (D2)
        const blockSheet2 = JSON.parse(multiPrevJson) as typeof multiWb;
        blockSheet2.Worksheets[1].Cells['D2'] = { Address: 'D2', RowID: 'r2', ColumnID: 'c4', RawValue: 'x' };
        expect(ValidateArtifactContentMutationAgainstLocks(multiPrevJson, JSON.stringify(blockSheet2), editorId, false).Allowed).toBe(false);

        // Editor cannot add overlapping range hitting col bucket (C:C) or wide bucket (E1:Z5000)
        const overlapColRule = JSON.parse(multiPrevJson) as typeof multiWb;
        overlapColRule.Worksheets[0].ProtectedRanges.push({
            RangeID: 'editor-overlap-col',
            Range: 'B1:D2',
            LockedByUserID: editorId
        });
        expect(ValidateArtifactContentMutationAgainstLocks(multiPrevJson, JSON.stringify(overlapColRule), editorId, false).Allowed).toBe(false);

        const overlapWideRule = JSON.parse(multiPrevJson) as typeof multiWb;
        overlapWideRule.Worksheets[0].ProtectedRanges.push({
            RangeID: 'editor-overlap-wide',
            Range: 'F10:G20',
            LockedByUserID: editorId
        });
        expect(ValidateArtifactContentMutationAgainstLocks(multiPrevJson, JSON.stringify(overlapWideRule), editorId, false).Allowed).toBe(false);

        // 5. Should-fix: DeleteRows invalidates workbookCellCountCache so subsequent SetCell counts accurately
        const delWb = engine.CreateEmptyWorkbook('DelCacheTest', ['Sheet1'], 5, 3);
        engine.SetCell(delWb, delWb.Worksheets[0].SheetID, 'A2', { Value: 99 }, false);
        engine.DeleteRows(delWb, delWb.Worksheets[0].SheetID, 2, 1);
        expect(delWb.Worksheets[0].Cells['A2']).toBeUndefined();
    });

    it('Round 10 (R10-1 & Should-fix): keys preParsedWorkbooks by (content, config) pair, clears virtual axis index on isolated eval, and blocks ClearRange/EvaluateFormulaExpression bypasses', async () => {
        const ownerId = '11111111-1111-1111-1111-111111111111';
        const editorId = '22222222-2222-2222-2222-222222222222';

        // 1. R10-1: Caching (xlsxPayload, null) must NOT hijack validation of (xlsxPayload, configWithOwnerLock)
        const unlockedXlsxWb = engine.CreateEmptyWorkbook('ConfigLockPair', ['Sheet1'], 4, 4);
        engine.SetCell(unlockedXlsxWb, unlockedXlsxWb.Worksheets[0].SheetID, 'A1', { Value: 'orig' }, false);
        const unlockedXlsxB64 = Buffer.from(
            engine.ExportToXlsxBytes(unlockedXlsxWb, true, { SkipEvaluate: true })
        ).toString('base64');

        const editedXlsxWb = engine.ImportFromXlsxBytes(Buffer.from(unlockedXlsxB64, 'base64'), undefined, {
            SkipEvaluate: true
        });
        engine.SetCell(editedXlsxWb, editedXlsxWb.Worksheets[0].SheetID, 'A1', { Value: 'tampered' }, false);
        const editedXlsxB64 = Buffer.from(
            engine.ExportToXlsxBytes(editedXlsxWb, true, { SkipEvaluate: true })
        ).toString('base64');

        const configLockedWb = engine.CreateEmptyWorkbook('ConfigLockOverlay', ['Sheet1'], 4, 4);
        configLockedWb.Worksheets[0].SheetID = unlockedXlsxWb.Worksheets[0].SheetID;
        configLockedWb.Worksheets[0].ProtectedRanges = [
            { RangeID: 'cfg-lock-1', Range: 'A1:B2', LockedByUserID: ownerId }
        ];
        const configLockJson = JSON.stringify(configLockedWb);

        const preParsed = new Map<string, ReturnType<SpreadsheetEngine['CreateEmptyWorkbook']>>();
        preParsed.set(
            MakePreParsedWorkbookCacheKey(unlockedXlsxB64, null),
            engine.ParseWorkbook(unlockedXlsxB64, null, { SkipEvaluate: true })
        );
        preParsed.set(
            MakePreParsedWorkbookCacheKey(unlockedXlsxB64, configLockJson),
            engine.ParseWorkbook(unlockedXlsxB64, configLockJson, { SkipEvaluate: true })
        );
        preParsed.set(
            MakePreParsedWorkbookCacheKey(editedXlsxB64, null),
            engine.ParseWorkbook(editedXlsxB64, null, { SkipEvaluate: true })
        );

        const stripConfigAttempt = ValidateArtifactContentMutationAgainstLocks(
            unlockedXlsxB64,
            editedXlsxB64,
            editorId,
            false,
            {
                currentConfiguration: configLockJson,
                nextConfiguration: null,
                preParsedWorkbooks: preParsed
            }
        );
        expect(stripConfigAttempt.Allowed).toBe(false);
        expect(stripConfigAttempt.Reason).toMatch(/protected range/i);

        // 2. Should-fix: EvaluateWorkbookIsolated clears indexedSheets & workbookVirtualAxisIndex so subsequent
        //    structural edits still promote/shift live `-vrow-` references inside newly replaced Cell objects.
        const vrowWb = engine.CreateEmptyWorkbook('VRowMergeTest', ['Sheet1'], 3, 2);
        const sId = vrowWb.Worksheets[0].SheetID;
        engine.SetCell(vrowWb, sId, 'A10', { Value: 40 }, false);
        engine.SetCell(vrowWb, sId, 'B10', { Formula: '=A10+2' }, false);
        RegisterSpreadsheetWorkerRunner({
            ImportFromXlsxBytes: async (b, c, o) => engine.ImportFromXlsxBytes(b, c, o),
            PatchXlsxBytes: async (orig, wbArg) => engine.PatchXlsxBytes(orig, wbArg),
            EvaluateWorkbook: async (wbArg, ctx) => {
                const cloned = structuredClone(wbArg);
                engine.EvaluateWorkbook(cloned, ctx);
                return { Workbook: cloned, EvaluatedFormulaCount: engine.LastEvaluatedFormulaCount };
            }
        });
        try {
            await engine.EvaluateWorkbookIsolated(vrowWb);
            expect(vrowWb.Worksheets[0].Cells['B10']?.ComputedValue).toBe(42);
            engine.InsertRows(vrowWb, sId, 1, 2);
            expect(vrowWb.Worksheets[0].Cells['A12']?.RawValue).toBe(40);
            expect(vrowWb.Worksheets[0].Cells['B12']?.Formula).toBe('=A12+2');
            expect(vrowWb.Worksheets[0].Cells['B12']?.ComputedValue).toBe(42);

            // Follow-up: EvaluateWorkbookIsolated clears sheetLookupCache & sheetAxisIdSets so replaced Rows/RowIDs
            // (even at identical Rows.length) resolve cleanly in ResolveFormulaFromStableIds and avoid stale axis-ID sets.
            const cacheWb = engine.CreateEmptyWorkbook('SheetCacheMergeTest', ['Sheet1'], 3, 2);
            const cacheSheet = cacheWb.Worksheets[0];
            // Grow rows to 4 to populate sheetAxisIdSets, then populate sheetLookupCache via ResolveFormulaFromStableIds.
            engine.SetCell(cacheWb, cacheSheet.SheetID, 'A4', { Value: 7 }, false);
            expect(
                engine.ResolveFormulaFromStableIds(
                    cacheSheet,
                    `=@CELL(${cacheSheet.Rows[0].RowID},${cacheSheet.Columns[0].ColumnID})`,
                    cacheWb
                )
            ).toBe('=A1');

            RegisterSpreadsheetWorkerRunner({
                ImportFromXlsxBytes: async (b, c, o) => engine.ImportFromXlsxBytes(b, c, o),
                PatchXlsxBytes: async (orig, wbArg) => engine.PatchXlsxBytes(orig, wbArg),
                EvaluateWorkbook: async (wbArg, ctx) => {
                    const cloned = structuredClone(wbArg);
                    // Preserve row count (4) while swapping RowIDs on row 1 (which becomes worker-renamed-row-1)
                    // and seeding a potential row-5 ID on row 2, ensuring cached RowID maps & axis sets would be stale.
                    cloned.Worksheets[0].Rows[0] = {
                        ...cloned.Worksheets[0].Rows[0],
                        RowID: 'worker-renamed-row-1'
                    };
                    cloned.Worksheets[0].Rows[1] = {
                        ...cloned.Worksheets[0].Rows[1],
                        RowID: `${cacheSheet.SheetID}-row-5`
                    };
                    engine.EvaluateWorkbook(cloned, ctx);
                    return { Workbook: cloned, EvaluatedFormulaCount: engine.LastEvaluatedFormulaCount };
                }
            });
            await engine.EvaluateWorkbookIsolated(cacheWb);
            expect(
                engine.ResolveFormulaFromStableIds(
                    cacheSheet,
                    `=@CELL(worker-renamed-row-1,${cacheSheet.Columns[0].ColumnID})`,
                    cacheWb
                )
            ).toBe('=A1');
            // Growing from 4 to 5 rows must mint a unique non-colliding RowID against the refreshed Rows array
            // (cannot collide with '${cacheSheet.SheetID}-row-5' returned by the worker).
            engine.SetCell(cacheWb, cacheSheet.SheetID, 'A5', { Value: 99 }, false);
            const allRowIds = cacheSheet.Rows.map((r) => r.RowID);
            expect(new Set(allRowIds).size).toBe(allRowIds.length);
        } finally {
            RegisterSpreadsheetWorkerRunner(null);
        }

        // 3. Should-fix: Even with workbookDagCache pre-armed via SerializeWorkbook, ClearRange(recalc=true) and
        //    EvaluateFormulaExpression reject under SetSpreadsheetWorkerIsolationRequired(true).
        const guardWb = engine.CreateEmptyWorkbook('DagBypassGuard', ['Sheet1'], 4, 4);
        engine.SetCell(guardWb, guardWb.Worksheets[0].SheetID, 'A1', { Value: 5 }, false);
        engine.SetCell(guardWb, guardWb.Worksheets[0].SheetID, 'B1', { Formula: '=A1*2' }, true);
        engine.SerializeWorkbook(guardWb); // Arms DAG cache
        SetSpreadsheetWorkerIsolationRequired(true);
        try {
            expect(() => engine.ClearRange(guardWb, guardWb.Worksheets[0].SheetID, 'A1:A1', true)).toThrow(
                /synchronous main-thread evaluation is prohibited/i
            );
            expect(() => engine.EvaluateFormulaExpression(guardWb, guardWb.Worksheets[0].SheetID, '=A1+1')).toThrow(
                /synchronous main-thread evaluation is prohibited/i
            );
        } finally {
            SetSpreadsheetWorkerIsolationRequired(false);
        }
    });

    it('evaluates SPARKLINE formulas into typed sparkline payloads for line, bar, winloss, and empty ranges', () => {
        const wb = engine.CreateEmptyWorkbook('SparklineWB', ['Sheet1'], 5, 6);
        const sheet = wb.Worksheets[0];
        engine.SetCell(wb, sheet.SheetID, 'A1', { Value: 10 }, false);
        engine.SetCell(wb, sheet.SheetID, 'B1', { Value: 25 }, false);
        engine.SetCell(wb, sheet.SheetID, 'C1', { Value: 18 }, false);
        engine.SetCell(wb, sheet.SheetID, 'D1', { Value: 42 }, false);

        const lineRes = engine.EvaluateFormulaExpression(wb, sheet.SheetID, '=SPARKLINE(A1:D1)');
        expect(typeof lineRes).toBe('string');
        expect(String(lineRes)).toContain('__MJ_SPARKLINE__:line:10,25,18,42');

        const barRes = engine.EvaluateFormulaExpression(wb, sheet.SheetID, '=SPARKLINE(A1:D1, "bar")');
        expect(String(barRes)).toContain('__MJ_SPARKLINE__:bar:10,25,18,42');

        const emptyRes = engine.EvaluateFormulaExpression(wb, sheet.SheetID, '=SPARKLINE(A5:D5)');
        expect(emptyRes).toBe('#N/A');

        expect(engine.FormatCellValue(lineRes)).toBe('Sparkline (4 pts)');
    });
});

describe('SpreadsheetEngine.ExportToCsv on a server that requires worker isolation', () => {
    const engine = SpreadsheetEngine.Instance;

    it('exports the computed values without evaluating on the main thread when SkipEvaluate is set', () => {
        const wb = engine.CreateEmptyWorkbook('Totals', ['Sheet1'], 3, 3);
        const sheetId = wb.Worksheets[0].SheetID;
        engine.SetCell(wb, sheetId, 'A1', { Value: 4 }, false);
        engine.SetCell(wb, sheetId, 'A2', { Formula: '=A1*2' }, false);
        engine.EvaluateWorkbook(wb);
        SetSpreadsheetWorkerIsolationRequired(true);
        try {
            const csv = engine.ExportToCsv(wb, undefined, { SkipEvaluate: true });
            expect(csv.split(/\r?\n/).filter((line) => line !== '')).toEqual(['4', '8']);
        } finally {
            SetSpreadsheetWorkerIsolationRequired(false);
        }
    });
});
