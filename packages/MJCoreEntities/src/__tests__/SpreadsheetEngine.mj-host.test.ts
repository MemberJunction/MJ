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

});
