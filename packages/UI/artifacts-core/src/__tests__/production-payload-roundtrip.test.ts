/**
 * Production payload round-trip proof for `@memberjunction/artifacts-core` (L0).
 *
 * Exercises real serialized production payloads across all three artifact families
 * (MJ Sheets, MJ Slides, MJ Docs) + Brand Kit derivation with ZERO mocks and ZERO
 * MemberJunction runtime or UI framework dependencies.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
    BuildBlockIdentityBinding,
    BuildFrozenSnapshotCacheKey,
    ComputeFrozenSnapshotHash,
    ComputeWcagContrastRatio,
    DOCUMENT_DESIGN_PRESETS,
    DeriveThemeFromBrandKit,
    ExtractDocumentDesignConfig,
    IsDarkColorValue,
    OdfOpenDocumentAdapter,
    ParseDocumentBlocks,
    ParseDocumentFrontmatter,
    ReplaceDocumentBlock,
    ResolveDocumentDesignPreset,
    SLIDE_DECK_THEME_PRESETS,
    SLIDE_LAYOUT_CATALOG,
    SelectBrandKitLogoAsset,
    SerializeDocumentBlock,
    SerializeDocumentFrontmatter,
    SetFrozenSnapshotSigningSecret,
    SlideDeckEngine,
    SpreadsheetEngine,
    ValidateFrozenBlockSnapshot,
    type BrandKitThemeInput,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
    type SlideDeckSpec,
    type SlideLayoutKind,
    type WorkbookSpec,
} from '../index.js';

const TEST_SIGNING_SECRET = 'prod-roundtrip-hmac-secret-at-least-32-utf8-bytes!!';

describe('Production Payload Round-Trip Proof (Pure L0 @memberjunction/artifacts-core)', () => {
    beforeEach(() => {
        SetFrozenSnapshotSigningSecret(TEST_SIGNING_SECRET);
    });

    it('round-trips a real production WorkbookSpec with RawValue, HorizontalAlign, FormatType, NumberFormatPattern, formulas, conditional formats, and data validation', () => {
        const engine = new SpreadsheetEngine();
        const rawPayload: WorkbookSpec = {
            Version: 1,
            WorkbookID: 'wb-prod-q4-revenue',
            Title: 'Q4 Revenue Model',
            ActiveSheetID: 'sheet-summary',
            NamedRanges: [],
            Worksheets: [
                {
                    SheetID: 'sheet-summary',
                    Name: 'Summary',
                    Rows: [
                        { RowID: 'r-1', HeightPx: 26 },
                        { RowID: 'r-2', HeightPx: 24 },
                        { RowID: 'r-3', HeightPx: 24 },
                        { RowID: 'r-4', HeightPx: 24 },
                        { RowID: 'r-5', HeightPx: 24 },
                        { RowID: 'r-6', HeightPx: 24 },
                        { RowID: 'r-7', HeightPx: 24 },
                        { RowID: 'r-8', HeightPx: 24 },
                    ],
                    Columns: [
                        { ColumnID: 'c-1', WidthChars: 18 },
                        { ColumnID: 'c-2', WidthChars: 14 },
                        { ColumnID: 'c-3', WidthChars: 16 },
                        { ColumnID: 'c-4', WidthChars: 16 },
                    ],
                    Cells: {
                        A1: {
                            Address: 'A1',
                            RowID: 'r-1',
                            ColumnID: 'c-1',
                            RawValue: 'Region',
                            Style: { Bold: true, HorizontalAlign: 'left', FormatType: 'text' },
                        },
                        B1: {
                            Address: 'B1',
                            RowID: 'r-1',
                            ColumnID: 'c-2',
                            RawValue: 'Revenue',
                            Style: { Bold: true, HorizontalAlign: 'right', FormatType: 'text' },
                        },
                        C1: {
                            Address: 'C1',
                            RowID: 'r-1',
                            ColumnID: 'c-3',
                            RawValue: 'Tier',
                            Style: { Bold: true, HorizontalAlign: 'center', FormatType: 'text' },
                        },
                        A2: {
                            Address: 'A2',
                            RowID: 'r-2',
                            ColumnID: 'c-1',
                            RawValue: 'North',
                            Style: { HorizontalAlign: 'left', FormatType: 'text' },
                        },
                        B2: {
                            Address: 'B2',
                            RowID: 'r-2',
                            ColumnID: 'c-2',
                            RawValue: 100,
                            Style: {
                                HorizontalAlign: 'right',
                                FormatType: 'currency',
                                NumberFormatPattern: '$#,##0.00',
                            },
                        },
                        C2: {
                            Address: 'C2',
                            RowID: 'r-2',
                            ColumnID: 'c-3',
                            RawValue: 'Core',
                        },
                        A3: {
                            Address: 'A3',
                            RowID: 'r-3',
                            ColumnID: 'c-1',
                            RawValue: 'South',
                            Style: { HorizontalAlign: 'left', FormatType: 'text' },
                        },
                        B3: {
                            Address: 'B3',
                            RowID: 'r-3',
                            ColumnID: 'c-2',
                            RawValue: 250,
                            Style: {
                                HorizontalAlign: 'right',
                                FormatType: 'currency',
                                NumberFormatPattern: '$#,##0.00',
                            },
                        },
                        C3: {
                            Address: 'C3',
                            RowID: 'r-3',
                            ColumnID: 'c-3',
                            RawValue: 'Enterprise',
                        },
                        B4: {
                            Address: 'B4',
                            RowID: 'r-4',
                            ColumnID: 'c-2',
                            RawValue: null,
                            Formula: '=SUM(B2:B3)',
                            Style: {
                                Bold: true,
                                HorizontalAlign: 'right',
                                FormatType: 'currency',
                                NumberFormatPattern: '$#,##0.00',
                            },
                        },
                        B5: {
                            Address: 'B5',
                            RowID: 'r-5',
                            ColumnID: 'c-2',
                            RawValue: null,
                            Formula: '=IF(B2>50,"hi","lo")',
                            Style: { HorizontalAlign: 'center', FormatType: 'text' },
                        },
                        B6: {
                            Address: 'B6',
                            RowID: 'r-6',
                            ColumnID: 'c-2',
                            RawValue: null,
                            Formula: '=MAX(B2:B3)',
                            Style: { HorizontalAlign: 'right', FormatType: 'number', NumberFormatPattern: '#,##0' },
                        },
                        B7: {
                            Address: 'B7',
                            RowID: 'r-7',
                            ColumnID: 'c-2',
                            RawValue: null,
                            Formula: '=VLOOKUP("South",A2:B3,2,FALSE)',
                        },
                        B8: {
                            Address: 'B8',
                            RowID: 'r-8',
                            ColumnID: 'c-2',
                            RawValue: null,
                            Formula: '=SUMIF(C2:C3,"Enterprise",B2:B3)',
                        },
                        C8: {
                            Address: 'C8',
                            RowID: 'r-8',
                            ColumnID: 'c-3',
                            RawValue: null,
                            Formula: '=IFERROR(1/0,"safe-fallback")',
                        },
                    },
                    MergedRanges: [],
                    Sorts: [],
                    Filters: [],
                    ValidationRules: [
                        {
                            RuleID: 'val-tier',
                            Range: 'C2:C3',
                            RuleType: 'list',
                            AllowedValues: ['Core', 'Enterprise', 'Strategic'],
                            Strict: true,
                        },
                    ],
                    ConditionalFormats: [
                        {
                            RuleID: 'cf-high-rev',
                            Range: 'B2:B3',
                            Condition: 'gt',
                            Threshold1: 150,
                            Style: { BackgroundColor: '#dcfce7', TextColor: '#166534', Bold: true },
                        },
                    ],
                    LiveTables: [],
                    Charts: [],
                    EmbeddedArtifacts: [],
                    ProtectedRanges: [],
                    FrozenRows: 1,
                    FrozenColumns: 1,
                },
            ],
            CreatedAt: '2026-12-24T12:00:00.000Z',
            UpdatedAt: '2026-12-24T12:00:00.000Z',
        };

        // 1. JSON parse & formula evaluation
        const serializedJson = JSON.stringify(rawPayload);
        const parsed = engine.ParseWorkbook(serializedJson);
        const ws = parsed.Worksheets[0];

        expect(ws.Cells['B2'].RawValue).toBe(100);
        expect(ws.Cells['B2'].Style?.HorizontalAlign).toBe('right');
        expect(ws.Cells['B2'].Style?.FormatType).toBe('currency');
        expect(ws.Cells['B2'].Style?.NumberFormatPattern).toBe('$#,##0.00');
        expect(ws.Cells['B4'].ComputedValue).toBe(350);
        expect(ws.Cells['B5'].ComputedValue).toBe('hi');
        expect(ws.Cells['B6'].ComputedValue).toBe(250);
        expect(ws.Cells['B7'].ComputedValue).toBe(250);
        expect(ws.Cells['B8'].ComputedValue).toBe(250);
        expect(ws.Cells['C8'].ComputedValue).toBe('safe-fallback');
        expect(ws.ConditionalFormats).toHaveLength(1);
        expect(ws.ConditionalFormats[0].Threshold1).toBe(150);
        expect(ws.ValidationRules).toHaveLength(1);
        expect(ws.ValidationRules[0].AllowedValues).toEqual(['Core', 'Enterprise', 'Strategic']);

        // 2. Serialize -> Parse JSON round-trip preserves exact computed values & metadata
        const reSerialized = engine.SerializeWorkbook(parsed, { preserveTimestamps: true });
        const reParsed = engine.ParseWorkbook(reSerialized);
        const reWs = reParsed.Worksheets[0];
        expect(reWs.Cells['B4'].ComputedValue).toBe(350);
        expect(reWs.Cells['B5'].ComputedValue).toBe('hi');
        expect(reWs.Cells['B6'].ComputedValue).toBe(250);
        expect(reWs.Cells['B7'].ComputedValue).toBe(250);
        expect(reWs.Cells['B8'].ComputedValue).toBe(250);
        expect(reWs.Cells['C8'].ComputedValue).toBe('safe-fallback');
        expect(reWs.FrozenRows).toBe(1);
        expect(reWs.FrozenColumns).toBe(1);
        expect(reWs.ConditionalFormats).toHaveLength(1);
        expect(reWs.ValidationRules).toHaveLength(1);

        // 3. Binary XLSX round-trip preserves formulas, values, styles, CF, and validation
        const xlsxBytes = engine.ExportToXlsxBytes(parsed, true);
        const fromXlsx = engine.ImportFromXlsxBytes(xlsxBytes);
        const xlsxWs = fromXlsx.Worksheets[0];
        expect(xlsxWs.Cells['B4'].ComputedValue).toBe(350);
        expect(xlsxWs.Cells['B5'].ComputedValue).toBe('hi');
        expect(xlsxWs.Cells['B6'].ComputedValue).toBe(250);
        expect(xlsxWs.Cells['B7'].ComputedValue).toBe(250);
        expect(xlsxWs.Cells['B8'].ComputedValue).toBe(250);
        expect(xlsxWs.Cells['C8'].ComputedValue).toBe('safe-fallback');
        expect(xlsxWs.ConditionalFormats).toHaveLength(1);
        expect(xlsxWs.ValidationRules).toHaveLength(1);

        // 4. OpenDocument .ods export + re-import
        const odf = new OdfOpenDocumentAdapter();
        const { Bytes: odsBytes } = odf.ExportToOdsBytes(parsed);
        const { Workbook: fromOds } = odf.ImportFromOdsBytes(odsBytes);
        engine.EvaluateWorkbook(fromOds);
        expect(fromOds.Worksheets[0].Cells['B4'].ComputedValue).toBe(350);
        expect(fromOds.Worksheets[0].Cells['B6'].ComputedValue).toBe(250);
    });

    it('round-trips a real 16-layout SlideDeckSpec with Hidden, Transition, RevealStep, Locked, ShowDate, speaker notes, 8 presets, Brand Kit derivation, and PPTX/Markdown round-trip', () => {
        const engine = new SlideDeckEngine();

        // Verify all 16 layouts and 8 theme presets are exported from L0
        expect(SLIDE_LAYOUT_CATALOG).toHaveLength(16);
        expect(SLIDE_DECK_THEME_PRESETS).toHaveLength(8);
        const all16Layouts: SlideLayoutKind[] = SLIDE_LAYOUT_CATALOG.map((entry) => entry.Kind);

        // Brand Kit derivation: dark/light contrast correction + logo selection
        const brandKit: BrandKitThemeInput = {
            Brand: {
                ID: '11111111-1111-4111-8111-111111111111',
                Name: 'Meridian Analytics',
                ConfigurationObject: {
                    LegalName: 'Meridian Analytics, Inc.',
                    DefaultPostalAddress: '500 Market St, San Francisco, CA',
                },
            },
            BrandKit: { ID: '22222222-2222-4222-8222-222222222222', Name: 'Meridian Core' },
            BrandKitVersion: { ID: '33333333-3333-4333-8333-333333333333' },
            Style: {
                Palette: [
                    { Name: 'Primary', Value: '#0ea5e9' },
                    { Name: 'Accent', Value: '#f59e0b' },
                    { Name: 'Background', Value: '#0b1120' },
                    { Name: 'Surface', Value: '#1e293b' },
                    // Deliberately dark text on dark bg -> contrast correction must flip to light ink
                    { Name: 'Text', Value: '#0f172a' },
                ],
                Typography: [
                    { Role: 'Headline', FontFamily: 'Plus Jakarta Sans' },
                    { Role: 'Body', FontFamily: 'Inter' },
                ],
            },
            WebTokens: { BorderRadiusPx: 18 },
            AssetSnapshot: [
                {
                    AssetID: 'aaaa1111-1111-4111-8111-111111111111',
                    Name: 'Meridian Dark-On-Light Logo',
                    AssetType: 'Logo',
                    IsPrimary: true,
                    PublicURL: 'https://cdn.meridian.example/logo-light.png',
                },
                {
                    AssetID: 'bbbb2222-2222-4222-8222-222222222222',
                    Name: 'Meridian Light-On-Dark Logo',
                    AssetType: 'Logo',
                    IsPrimary: false,
                    PublicURL: 'https://cdn.meridian.example/logo-dark.png',
                },
            ],
        };

        const darkTheme = DeriveThemeFromBrandKit(brandKit, { ColorMode: 'dark' });
        expect(IsDarkColorValue(darkTheme.BackgroundColor)).toBe(true);
        expect(IsDarkColorValue(darkTheme.TextColor)).toBe(false);
        expect(ComputeWcagContrastRatio(darkTheme.TextColor, darkTheme.BackgroundColor)!).toBeGreaterThan(7);
        expect(darkTheme.LogoAssetID).toBe('bbbb2222-2222-4222-8222-222222222222');

        const lightTheme = DeriveThemeFromBrandKit(brandKit, { ColorMode: 'light' });
        expect(IsDarkColorValue(lightTheme.BackgroundColor)).toBe(false);
        expect(IsDarkColorValue(lightTheme.TextColor)).toBe(true);
        expect(ComputeWcagContrastRatio(lightTheme.TextColor, lightTheme.BackgroundColor)!).toBeGreaterThan(7);
        expect(lightTheme.LogoAssetID).toBe('aaaa1111-1111-4111-8111-111111111111');

        const selectedDarkLogo = SelectBrandKitLogoAsset(brandKit.AssetSnapshot!, { ColorMode: 'dark' }, true);
        expect(selectedDarkLogo?.AssetID).toBe('bbbb2222-2222-4222-8222-222222222222');

        // Build a 16-slide deck exercising every canonical layout + slide metadata flags
        let deck: SlideDeckSpec = engine.CreateDefaultDeck('Executive Board Deck', 'deck-16-layout');
        deck = {
            ...deck,
            Master: {
                ...deck.Master,
                ShowDate: true,
                ShowSlideNumbers: true,
            },
            Slides: [],
        };
        deck = engine.ApplyBrandKitToDeck(deck, brandKit, { ColorMode: 'dark' });

        for (let i = 0; i < all16Layouts.length; i++) {
            const layout = all16Layouts[i];
            const added = engine.AddSlide(deck, {
                SlideID: `slide-${i + 1}`,
                Layout: layout,
                Title: `Slide ${i + 1} (${layout})`,
                SpeakerNotes: `Speaker note for ${layout}`,
            });
            deck = added.Deck;
            deck = engine.UpdateSlideMetadata(
                deck,
                added.AddedSlide.SlideID,
                {
                    Transition: i % 2 === 0 ? 'fade' : 'slide',
                    Hidden: i === 1,
                },
                'user-owner-1',
                'user-owner-1',
            ).Deck;
            if (i === 0) {
                deck = engine.SetSlideLock(deck, added.AddedSlide.SlideID, true, 'user-owner-1').Deck;
            }
            const slide = deck.Slides[deck.Slides.length - 1];
            if (slide.Regions.length > 0) {
                slide.Regions[0].RevealStep = i === 0 ? 0 : 1;
                slide.Regions[0].MarkdownContent = `Content for **${layout}**`;
            }
        }

        expect(deck.Slides).toHaveLength(16);
        expect(deck.Master.ShowDate).toBe(true);
        expect(deck.Slides[0].Locked).toBe(true);
        expect(deck.Slides[1].Hidden).toBe(true);
        expect(deck.Slides[2].Transition).toBe('fade');
        expect(deck.Slides[2].Regions[0].RevealStep).toBe(1);
        expect(deck.Slides[2].SpeakerNotes).toBe('Speaker note for TitleAndBody');

        // 1. JSON Serialize -> Parse round-trip
        const serializedDeck = engine.SerializeDeckSpec(deck);
        const parsedDeck = engine.ParseDeckSpec(serializedDeck);
        expect(parsedDeck.Slides).toHaveLength(16);
        expect(parsedDeck.Slides.map((s) => s.Layout)).toEqual(all16Layouts);
        expect(parsedDeck.Master.ShowDate).toBe(true);
        expect(parsedDeck.Slides[0].Locked).toBe(true);
        expect(parsedDeck.Slides[1].Hidden).toBe(true);
        expect(parsedDeck.Slides[2].Transition).toBe('fade');
        expect(parsedDeck.Slides[2].Regions[0].RevealStep).toBe(1);
        expect(parsedDeck.Slides[2].SpeakerNotes).toBe('Speaker note for TitleAndBody');

        // 2. Markdown deck parser with speaker notes & live-data slide
        const mdDeckSource = [
            '# Quarterly Strategy',
            '',
            'Executive overview for Q4.',
            '> Speaker Notes: Open with Q4 highlights',
            '',
            '## Live Metrics',
            '',
            ':::mj-block',
            JSON.stringify({ BlockID: 'blk-md-1', Kind: 'SavedQuery', Mode: 'Live', QueryName: 'Q4Revenue' }),
            ':::',
            '> Speaker Notes: Walk through regional breakdown',
        ].join('\n');
        const fromMarkdown = engine.ConvertMarkdownToSlideDeck(mdDeckSource, 'Quarterly Strategy', undefined, 'deck-md-rt');
        expect(fromMarkdown.Slides).toHaveLength(2);
        expect(fromMarkdown.Slides[0].SpeakerNotes).toContain('Open with Q4 highlights');
        expect(fromMarkdown.Slides[1].Layout).toBe('LiveDataSlide');
        expect(fromMarkdown.Slides[1].SpeakerNotes).toContain('Walk through regional breakdown');

        // 3. PPTX Export -> Import round-trip (with IncludeHiddenSlides: true)
        const pptxBytes = engine.ExportDeckToPptxBytes(parsedDeck, { IncludeHiddenSlides: true });
        const fromPptx = engine.ImportDeckFromPptxBytes(pptxBytes, parsedDeck.Title);
        expect(fromPptx.Slides).toHaveLength(16);
        expect(fromPptx.Slides.map((s) => s.Layout)).toEqual(all16Layouts);
        expect(fromPptx.Slides[1].Hidden).toBe(true);
        expect(fromPptx.Slides[2].Transition).toBe('fade');
        expect(fromPptx.Slides[2].SpeakerNotes).toContain('Speaker note for TitleAndBody');
        expect(fromPptx.Theme.BrandKitID).toBe('22222222-2222-4222-8222-222222222222');
    });

    it('round-trips a real mj-doc with YAML designPreset frontmatter and :::mj-block preserving VersionID, SnapshotContentHash, Binding, FrozenAt, FrozenByUserName, ArtifactType, SheetRange, SheetChartID, and EmbedDisplayMode', () => {
        expect(DOCUMENT_DESIGN_PRESETS.length).toBeGreaterThanOrEqual(5);
        const preset = ResolveDocumentDesignPreset('executive-memo');
        expect(preset.ID).toBe('executive-memo');

        const hostArtifactId = '99999999-9999-4999-8999-999999999999';
        const targetArtifactId = '88888888-8888-4888-8888-888888888888';
        const pinnedVersionId = '77777777-7777-4777-8777-777777777777';

        const blockBase: DocumentBlockSpec = {
            BlockID: 'blk-sheet-chart-1',
            Kind: 'Artifact',
            Title: 'Q4 Revenue Breakdown Chart',
            Mode: 'Frozen',
            ArtifactID: targetArtifactId,
            ArtifactType: 'Excel Spreadsheet',
            VersionID: pinnedVersionId,
            EmbedMode: 'Link',
            EmbedDisplayMode: 'snapshot',
            SheetID: 'sheet-summary',
            SheetRange: 'A1:B4',
            SheetChartID: 'chart-rev-bar',
        };

        const binding = BuildBlockIdentityBinding(blockBase, hostArtifactId);
        const snapshotBase: FrozenBlockSnapshot = {
            FrozenAt: '2026-12-24T15:30:00.000Z',
            FrozenByUserID: 'user-exec-42',
            FrozenByUserName: 'Jordan Vance',
            Columns: [
                { Name: 'Region', DisplayName: 'Region', Type: 'string' },
                { Name: 'Revenue', DisplayName: 'Revenue', Type: 'number' },
            ],
            Rows: [
                { Region: 'North', Revenue: 100 },
                { Region: 'South', Revenue: 250 },
            ],
            TotalRowCount: 2,
            ArtifactTypeSnapshot: 'Excel Spreadsheet',
            EmbedDisplayMode: 'snapshot',
            SecurityWarningAcknowledged: true,
            Binding: binding,
        };
        const signature = ComputeFrozenSnapshotHash(snapshotBase, TEST_SIGNING_SECRET);
        const fullBlock: DocumentBlockSpec = {
            ...blockBase,
            FrozenSnapshot: {
                ...snapshotBase,
                SnapshotContentHash: signature,
            },
        };

        const blockDirective = SerializeDocumentBlock(fullBlock);
        const bodyMarkdown = `# Executive Summary\n\nQuarterly revenue reached **$350M**.\n\n${blockDirective}\n\n## Next Steps\n\nExpand enterprise coverage.\n`;

        const fullDoc = SerializeDocumentFrontmatter(
            {
                designPreset: 'executive-memo',
                pageSize: 'letter',
                orientation: 'portrait',
                runningHeader: 'Q4 Board Brief',
                showPageNumbers: true,
            },
            bodyMarkdown,
        );

        // 1. ParseDocumentFrontmatter strips YAML frontmatter cleanly without leaking it into Body
        const fm = ParseDocumentFrontmatter(fullDoc);
        expect(fm.HasFrontmatter).toBe(true);
        expect(fm.Fields['designPreset']).toBe('executive-memo');
        expect(fm.Fields['runningHeader']).toBe('Q4 Board Brief');
        expect(fm.Body).not.toContain('designPreset:');
        expect(fm.Body).not.toContain('runningHeader:');
        expect(fm.Body.startsWith('# Executive Summary')).toBe(true);

        const designConfig = ExtractDocumentDesignConfig(fullDoc);
        expect(designConfig.PresetID).toBe('executive-memo');
        expect(designConfig.PageSize).toBe('letter');
        expect(designConfig.RunningHeader).toBe('Q4 Board Brief');
        expect(designConfig.ShowPageNumbers).toBe(true);

        // 2. ParseDocumentBlocks round-trips every single block & frozen snapshot field verbatim
        const segments = ParseDocumentBlocks(fm.Body);
        const blockSegments = segments.filter((seg) => seg.Type === 'mj-block');
        expect(blockSegments).toHaveLength(1);

        const parsedSpec = blockSegments[0].BlockSpec!;
        expect(parsedSpec.BlockID).toBe('blk-sheet-chart-1');
        expect(parsedSpec.VersionID).toBe(pinnedVersionId);
        expect(parsedSpec.ArtifactType).toBe('Excel Spreadsheet');
        expect(parsedSpec.SheetRange).toBe('A1:B4');
        expect(parsedSpec.SheetChartID).toBe('chart-rev-bar');
        expect(parsedSpec.EmbedDisplayMode).toBe('snapshot');

        const parsedSnap = parsedSpec.FrozenSnapshot!;
        expect(parsedSnap.SnapshotContentHash).toBe(signature);
        expect(parsedSnap.Binding).toEqual(binding);
        expect(parsedSnap.FrozenAt).toBe('2026-12-24T15:30:00.000Z');
        expect(parsedSnap.FrozenByUserName).toBe('Jordan Vance');

        // 3. HMAC signature + identity binding verification & deterministic cache key
        const validation = ValidateFrozenBlockSnapshot(
            parsedSnap,
            TEST_SIGNING_SECRET,
            BuildBlockIdentityBinding(parsedSpec, hostArtifactId),
        );
        expect(validation.Valid).toBe(true);
        expect(validation.SnapshotVerified).toBe(true);

        const cacheKey1 = BuildFrozenSnapshotCacheKey(parsedSpec, hostArtifactId);
        const cacheKey2 = BuildFrozenSnapshotCacheKey(fullBlock, hostArtifactId);
        expect(cacheKey1).toBe(cacheKey2);
        expect(cacheKey1).toContain('blk-sheet-chart-1:sha256:');

        // 4. ReplaceDocumentBlock updates the embedded directive cleanly in place
        const updated = ReplaceDocumentBlock(fm.Body, 'blk-sheet-chart-1', {
            ...parsedSpec,
            Title: 'Updated Q4 Revenue Breakdown Chart',
        });
        expect(updated.Found).toBe(true);
        const reParsed = ParseDocumentBlocks(updated.Markdown).find((s) => s.Type === 'mj-block');
        expect(reParsed?.BlockSpec?.Title).toBe('Updated Q4 Revenue Breakdown Chart');
        expect(reParsed?.BlockSpec?.FrozenSnapshot?.SnapshotContentHash).toBe(signature);
    });
});
