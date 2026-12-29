import {
    CreateAudioMediaProjectSpec,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    DOCUMENT_DESIGN_PRESETS,
    ExtractDocumentDesignConfig,
    GetSlideDensityBudget,
    MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
    SLIDE_LAYOUT_CATALOG,
    ValidateMediaProjectSpec,
    type MediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider } from '@memberjunction/core';
import {
    ARTIFACT_SYNTHESIS_PROMPT_CATEGORY,
    ARTIFACT_SYNTHESIS_PROMPT_NAME,
    ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
    ArtifactSynthesisEngine,
    SYNTHESIS_TARGET_TYPE_NAME_MAP,
    SlideDeckEngine,
    SpreadsheetEngine,
    SynthesizeArtifactFromSourcesOperation,
    DocumentLiveBlockEngine,
} from '../index';

describe('ArtifactSynthesisEngine', () => {
    const engine = ArtifactSynthesisEngine.Instance;

    it('normalizes target kind aliases cleanly and throws explicitly on unknown targets', () => {
        expect(engine.NormalizeTargetKind('presentation')).toBe('presentation');
        expect(engine.NormalizeTargetKind('Slides')).toBe('presentation');
        expect(engine.NormalizeTargetKind('deck')).toBe('presentation');
        expect(engine.NormalizeTargetKind('document')).toBe('document');
        expect(engine.NormalizeTargetKind('markdown document')).toBe('document');
        expect(engine.NormalizeTargetKind('spreadsheet')).toBe('spreadsheet');
        expect(engine.NormalizeTargetKind('excel spreadsheet')).toBe('spreadsheet');
        expect(engine.NormalizeTargetKind('image')).toBe('image');
        expect(engine.NormalizeTargetKind('Image Production')).toBe('image');
        expect(engine.NormalizeTargetKind('hero image')).toBe('image');
        expect(engine.NormalizeTargetKind('video')).toBe('video');
        expect(engine.NormalizeTargetKind('Video Production')).toBe('video');
        expect(engine.NormalizeTargetKind('audio')).toBe('audio');
        expect(engine.NormalizeTargetKind('Audio Production')).toBe('audio');
        expect(engine.NormalizeTargetKind('audio briefing')).toBe('audio');
        expect(() => engine.NormalizeTargetKind('unknown-thing')).toThrow(/Unsupported artifact synthesis target kind/);
        expect(() => engine.NormalizeTargetKind('')).toThrow(/Unsupported artifact synthesis target kind/);
        expect(() => engine.NormalizeTargetKind(null)).toThrow(/Unsupported artifact synthesis target kind/);
        expect(SYNTHESIS_TARGET_TYPE_NAME_MAP.presentation).toBe('Presentation');
        expect(SYNTHESIS_TARGET_TYPE_NAME_MAP.document).toBe('Markdown Document');
        expect(SYNTHESIS_TARGET_TYPE_NAME_MAP.spreadsheet).toBe('Excel Spreadsheet');
        expect(SYNTHESIS_TARGET_TYPE_NAME_MAP.image).toBe('Image Production');
        expect(SYNTHESIS_TARGET_TYPE_NAME_MAP.video).toBe('Video Production');
        expect(SYNTHESIS_TARGET_TYPE_NAME_MAP.audio).toBe('Audio Production');
    });

    it('extracts digests from Markdown Document, Spreadsheet with ChartSpec, Presentation, and Whiteboard', () => {
        const mdBlock = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
            BlockID: 'blk-1',
            Kind: 'EntityView',
            Mode: 'Live',
            EntityName: 'MJ: Users',
            Title: 'Active Users',
        });

        const docDigest = engine.ExtractSourceDigest({
            ArtifactID: '11111111-1111-1111-1111-111111111111',
            Name: 'FY27 Strategy Brief',
            ArtifactType: 'Markdown Document',
            VersionNumber: 3,
            Content: `# Executive Summary\n\nCloud ARR grew 42% YoY.\n\n## Operating Plan\n\n${mdBlock}\n`,
        });
        expect(docDigest.Sections).toEqual(['Executive Summary', 'Operating Plan']);
        expect(docDigest.SummaryText).toContain('Cloud ARR grew 42% YoY.');
        expect(docDigest.SummaryText).toContain('Active Users');

        const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Revenue Workbook');
        const sheet = wb.Worksheets[0];
        SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A1', { Value: 'Quarter' });
        SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'B1', { Value: 'ARR' });
        SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'A2', { Value: 'Q1' });
        SpreadsheetEngine.Instance.SetCell(wb, sheet.SheetID, 'B2', { Value: 1250000 });
        sheet.Charts = [
            {
                ChartID: 'chart-arr-1',
                Title: 'ARR Growth by Quarter',
                ChartType: 'bar',
                SheetID: sheet.SheetID,
                SourceRange: 'A1:B2',
                PositionCell: 'D2',
            },
        ];

        const sheetDigest = engine.ExtractSourceDigest({
            ArtifactID: '22222222-2222-2222-2222-222222222222',
            Name: 'FY27 ARR Model',
            ArtifactType: 'Excel Spreadsheet',
            VersionNumber: 2,
            Content: SpreadsheetEngine.Instance.SerializeWorkbook(wb),
        });
        expect(sheetDigest.EmbeddedCharts).toHaveLength(1);
        expect(sheetDigest.EmbeddedCharts[0]).toMatchObject({
            ArtifactID: '22222222-2222-2222-2222-222222222222',
            ChartID: 'chart-arr-1',
            ChartTitle: 'ARR Growth by Quarter',
            RangeAddress: 'A1:B2',
        });
        expect(sheetDigest.SummaryText).toContain('1250000');

        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Product Roadmap');
        deck.Slides[0].Regions = [
            {
                RegionID: 'r1',
                Label: 'Key Bets',
                Kind: 'rich-text',
                MarkdownContent: 'Ship Multi-Artifact Synthesis in Q2.',
            },
        ];
        const deckDigest = engine.ExtractSourceDigest({
            ArtifactID: '33333333-3333-3333-3333-333333333333',
            Name: 'Product Roadmap Deck',
            ArtifactType: 'Presentation',
            Content: SlideDeckEngine.Instance.SerializeDeckSpec(deck),
        });
        expect(deckDigest.SummaryText).toContain('Ship Multi-Artifact Synthesis in Q2.');

        const whiteboardDigest = engine.ExtractSourceDigest({
            ArtifactID: '44444444-4444-4444-4444-444444444444',
            Name: 'System Topology',
            ArtifactType: 'Whiteboard',
            Content: JSON.stringify({
                elements: [
                    { type: 'text', text: 'API Gateway' },
                    { type: 'rectangle', text: 'Synthesis Engine' },
                ],
            }),
        });
        expect(whiteboardDigest.SummaryText).toContain('API Gateway');
        expect(whiteboardDigest.SummaryText).toContain('Synthesis Engine');
    });

    it('builds prompts referencing verified digests and chart link hints', () => {
        const sheetDigest = engine.ExtractSourceDigest({
            ArtifactID: '22222222-2222-2222-2222-222222222222',
            Name: 'ARR Model',
            ArtifactType: 'Excel Spreadsheet',
            Content: JSON.stringify({
                WorkbookID: 'wb-1',
                Title: 'ARR Model',
                Worksheets: [
                    {
                        SheetID: 's1',
                        Name: 'Summary',
                        Cells: { A1: { Value: 'Total' }, B1: { Value: 500 } },
                        Charts: [
                            {
                                ChartID: 'c1',
                                Title: 'ARR Chart',
                                ChartType: 'line',
                                SheetID: 's1',
                                SourceRange: 'A1:B4',
                                PositionCell: 'D2',
                            },
                        ],
                    },
                ],
            }),
        });

        const prompts = engine.BuildSynthesisPrompts({
            Digests: [sheetDigest],
            TargetKind: 'presentation',
            Goal: 'Create a board update deck',
            Title: 'Q1 Board Update',
            LinkChartsAndRanges: true,
        });

        expect(prompts.SystemPrompt).toBe('');
        expect(prompts.UserPrompt).toContain('Create a board update deck');
        expect(prompts.UserPrompt).toContain('ChartID="c1"');
        expect(prompts.UserPrompt).toContain('22222222-2222-2222-2222-222222222222');

        const withOverride = engine.BuildSynthesisPrompts({
            Digests: [sheetDigest],
            TargetKind: 'presentation',
            Goal: 'Create a board update deck',
            SystemPrompt: '  Governed system prompt  ',
        });
        expect(withOverride.SystemPrompt).toBe('Governed system prompt');

        const metaPath = resolve(__dirname, '../../../../metadata/prompts/.artifact-synthesis-prompt.json');
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Array<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
            sync?: unknown;
        }>;
        expect(meta[0].fields['Name']).toBe(ARTIFACT_SYNTHESIS_PROMPT_NAME);
        expect(meta[0].fields['CategoryID']).toBe(`@lookup:MJ: AI Prompt Categories.Name=${ARTIFACT_SYNTHESIS_PROMPT_CATEGORY}`);
        expect(meta[0].primaryKey.ID).toBeTruthy();
        if (meta[0].sync !== undefined) {
            const sync = meta[0].sync as Record<string, unknown>;
            expect(typeof sync['lastModified']).toBe('string');
            expect(typeof sync['checksum']).toBe('string');
        }
    });

    it('strips unverified Artifact references during presentation and document normalization', () => {
        const allowedId = '22222222-2222-2222-2222-222222222222';
        const spoofedId = '99999999-9999-9999-9999-999999999999';

        const rawDeckJson = JSON.stringify({
            Title: 'Board Synthesis',
            Description: 'Combined findings',
            Slides: [
                {
                    Layout: 'TitleAndBody',
                    Title: 'Verified & Spoofed Charts',
                    Regions: [
                        {
                            RegionID: 'r-ok',
                            Label: 'Authorized Chart',
                            Kind: 'mj-block',
                            BlockSpec: {
                                BlockID: 'b1',
                                Kind: 'Artifact',
                                Mode: 'Frozen',
                                ArtifactID: allowedId,
                                SheetID: 'ARR',
                                SheetRange: 'A1:B4',
                                SheetChartID: 'chart-arr-1',
                                Title: 'ARR Chart',
                            },
                        },
                        {
                            RegionID: 'r-bad',
                            Label: 'Unauthorized Chart',
                            Kind: 'mj-block',
                            BlockSpec: {
                                BlockID: 'b2',
                                Kind: 'Artifact',
                                Mode: 'Live',
                                ArtifactID: spoofedId,
                                Title: 'Secret Salary Sheet',
                            },
                        },
                    ],
                },
            ],
        });

        const normalizedDeck = engine.NormalizeSynthesizedOutput({
            TargetKind: 'presentation',
            RawOutput: rawDeckJson,
            AvailableChartRefs: [{
                ArtifactID: allowedId, ArtifactName: 'Revenue', WorksheetName: 'ARR', ChartID: 'chart-arr-1',
                ChartTitle: 'ARR Chart', RangeAddress: 'A1:B4',
            }],
            AllowedSourceArtifactIds: [allowedId],
        });

        expect(normalizedDeck.TargetKind).toBe('presentation');
        expect(normalizedDeck.LinkedChartCount).toBe(1);
        expect(normalizedDeck.Warnings.some((w) => w.includes(spoofedId))).toBe(true);
        const parsed = SlideDeckEngine.Instance.ParseDeckSpec(normalizedDeck.Content);
        expect(parsed.Slides[0].Regions).toHaveLength(1);
        expect(parsed.Slides[0].Regions[0].BlockSpec?.ArtifactID).toBe(allowedId);
        // Permissions invariant: synthesized artifact embeds are normalized to Live mode so viewer RLS applies.
        expect(parsed.Slides[0].Regions[0].BlockSpec?.Mode).toBe('Live');

        const verifiedDirective = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
            BlockID: 'blk-ok',
            Kind: 'Artifact',
            Mode: 'Live',
            ArtifactID: allowedId,
            SheetID: 'ARR', SheetChartID: 'chart-arr-1', SheetRange: 'A1:B4',
            Title: 'ARR Chart',
        });
        const spoofedDirective = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
            BlockID: 'blk-bad',
            Kind: 'Artifact',
            Mode: 'Live',
            ArtifactID: spoofedId,
            Title: 'Forbidden',
        });

        const normalizedDoc = engine.NormalizeSynthesizedOutput({
            AvailableChartRefs: [{
                ArtifactID: allowedId, ArtifactName: 'Revenue', WorksheetName: 'ARR', ChartID: 'chart-arr-1',
                ChartTitle: 'ARR Chart', RangeAddress: 'A1:B4',
            }],
            TargetKind: 'document',
            RawOutput: JSON.stringify({
                Title: 'Board Memo',
                Markdown: `# Summary\n\n${verifiedDirective}\n\n${spoofedDirective}\n`,
            }),
            AllowedSourceArtifactIds: [allowedId],
        });

        expect(normalizedDoc.LinkedChartCount).toBe(1);
        expect(normalizedDoc.Content).toContain(allowedId);
        expect(normalizedDoc.Content).not.toContain(spoofedId);
    });

    it('normalizes spreadsheet synthesis with formulas and builds deterministic fallbacks across all 3 formats', () => {
        const sheetJson = JSON.stringify({
            Title: 'Consolidated Rollup',
            Description: 'KPI summary',
            Worksheets: [
                {
                    Name: 'Rollup',
                    Headers: ['Metric', 'Q1', 'Q2', 'H1 Total'],
                    Rows: [
                        ['ARR', 100, 140, '=SUM(B2:C2)'],
                    ],
                },
            ],
        });

        const normalizedSheet = engine.NormalizeSynthesizedOutput({
            TargetKind: 'spreadsheet',
            RawOutput: sheetJson,
            AllowedSourceArtifactIds: [],
        });
        expect(normalizedSheet.TargetKind).toBe('spreadsheet');
        const wb = SpreadsheetEngine.Instance.ParseWorkbook(normalizedSheet.Content);
        expect(wb.Worksheets[0].Name).toBe('Rollup');
        expect(wb.Worksheets[0].Cells['D2'].Formula).toBe('=SUM(B2:C2)');
        expect(wb.Worksheets[0].Cells['D2'].ComputedValue).toBe(240);

        const digests = [
            engine.ExtractSourceDigest({
                ArtifactID: '22222222-2222-2222-2222-222222222222',
                Name: 'Q1 Metrics',
                ArtifactType: 'Excel Spreadsheet',
                Content: JSON.stringify({
                    WorkbookID: 'w1',
                    Title: 'Q1 Metrics',
                    Worksheets: [
                        {
                            SheetID: 's1',
                            Name: 'Revenue',
                            Cells: { A1: { Value: 'Quarter' }, B1: { Value: 'Revenue' } },
                            Charts: [
                                {
                                    ChartID: 'c1',
                                    Title: 'Revenue Chart',
                                    ChartType: 'bar',
                                    SheetID: 's1',
                                    SourceRange: 'A1:B4',
                                    PositionCell: 'D2',
                                },
                            ],
                        },
                    ],
                }),
            }),
        ];

        const fallbackDeck = engine.BuildDeterministicFallbackSynthesis(
            digests,
            'presentation',
            'Executive Rollup',
            'Summarize Q1 performance',
            true,
        );
        const cover = SlideDeckEngine.Instance.ParseDeckSpec(fallbackDeck.Content).Slides[0];
        expect(cover.Title).toBe('Executive Rollup');
        expect(cover.Subtitle).not.toContain('Summarize Q1 performance');
        expect(cover.Regions[0].MarkdownContent).toBe('1 source artifact');
        expect(cover.SpeakerNotes).toContain('Q1 Metrics');
        expect(cover.SpeakerNotes).toContain('Summarize Q1 performance');
        expect(fallbackDeck.LinkedChartCount).toBe(1);
        expect(fallbackDeck.ArtifactTypeName).toBe('Presentation');

        const fallbackDoc = engine.BuildDeterministicFallbackSynthesis(
            digests,
            'document',
            'Executive Memo',
            'Summarize Q1 performance',
            true,
        );
        expect(fallbackDoc.LinkedChartCount).toBe(1);
        expect(fallbackDoc.Content).toContain('# Executive Memo');

        const fallbackSheet = engine.BuildDeterministicFallbackSynthesis(
            digests,
            'spreadsheet',
            'Index Sheet',
            'Index Q1 assets',
            false,
        );
        expect(fallbackSheet.ArtifactTypeName).toBe('Excel Spreadsheet');
        expect(fallbackSheet.Content).toContain('Q1 Metrics');
    });

    it('SynthesizeArtifactFromSourcesOperation exposes typed contract and delegates Execute() to provider.RouteOperation', async () => {
        const op = new SynthesizeArtifactFromSourcesOperation();
        expect(op.OperationKey).toBe(ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY);
        expect(op.ExecutionMode).toBe('LongRunning');
        expect(op.RequiredScope).toBe('artifact:edit');
        expect(op.RequiresSystemUser).toBe(false);

        const routeSpy = vi.fn(async () => ({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
                ArtifactID: 'art-out',
                VersionID: 'ver-out',
                VersionNumber: 1,
                Title: 'Combined Brief',
                ArtifactTypeName: 'Presentation',
                LinkedChartCount: 1,
                SourceCount: 2,
                Warnings: [],
                UsedFallback: false,
            },
        }));
        const fakeProvider = {
            RouteOperation: routeSpy,
        } as unknown as IMetadataProvider & IRemoteOperationProvider;

        const res = await op.Execute(
            { TargetKind: 'presentation', Goal: 'Summarize metrics', SourceArtifactIds: ['a1', 'a2'] },
            { provider: fakeProvider, mode: 'attached' },
        );

        expect(routeSpy).toHaveBeenCalledWith(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            { TargetKind: 'presentation', Goal: 'Summarize metrics', SourceArtifactIds: ['a1', 'a2'] },
            expect.objectContaining({ provider: fakeProvider, mode: 'attached' }),
        );
        expect(res.Success).toBe(true);
        expect(res.Output?.ArtifactID).toBe('art-out');
    });
});

describe('presentation synthesis contracts', () => {
    const engine = ArtifactSynthesisEngine.Instance;
    const source = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const chart = {
        ArtifactID: source, ArtifactName: 'Financial statements', WorksheetName: 'Overview',
        ChartID: 'arr', ChartTitle: 'ARR', RangeAddress: 'A1:B3',
    };

    it('preserves an intentional blank title and qualifications on a verified block', () => {
        const block = { BlockID: 'data', Kind: 'Artifact', Mode: 'Live', ArtifactID: source };
        const directive = ':::mj-block\n' + JSON.stringify(block) + '\n:::';
        const output = engine.NormalizeSynthesizedOutput({
            TargetKind: 'presentation', AllowedSourceArtifactIds: [source],
            RawOutput: JSON.stringify([{ Layout: 'Blank', Title: '', Regions: [
                { Kind: 'mj-block', BlockSpec: block, MarkdownContent: 'Totals exclude returns.' },
                { Kind: 'mj-block', BlockSpec: { ...block, BlockID: 'trend' },
                    MarkdownContent: 'Before\n' + directive.replace('data', 'trend') + '\nAfter' },
            ] }]),
        });
        const slide = SlideDeckEngine.Instance.ParseDeckSpec(output.Content).Slides[0];
        expect(slide.Title).toBe('');
        expect(slide.Regions[0].MarkdownContent).toContain('Totals exclude returns.');
        expect(slide.Regions[1].MarkdownContent).toMatch(/Before[\s\S]*:::mj-block[\s\S]*After/);
        expect(output.LinkedChartCount).toBe(0);
    });

    it('retains all layouts and uses the same budgets for model instructions and density analysis', () => {
        const slides = SLIDE_LAYOUT_CATALOG.map(({ Kind }) => ({ Title: Kind, Layout: Kind }));
        const output = engine.NormalizeSynthesizedOutput({
            TargetKind: 'presentation', AllowedSourceArtifactIds: [], RawOutput: JSON.stringify({ slides }),
        });
        const deck = SlideDeckEngine.Instance.ParseDeckSpec(output.Content);
        expect(deck.Slides.map((slide) => slide.Layout)).toEqual(slides.map((slide) => slide.Layout));
        expect(deck.Slides).toHaveLength(16);
        expect(output.Content).not.toMatch(/\$14\.8M|98\.4%|3\.4x/);
        expect(output.Warnings.join(' ')).not.toContain('unknown layout');
        const prompt = engine.BuildSynthesisPrompts({ TargetKind: 'presentation', Goal: 'Review', Digests: [] });
        for (const { Kind } of SLIDE_LAYOUT_CATALOG) {
            expect(prompt.UserPrompt).toContain(Kind);
            expect(prompt.UserPrompt).toContain(JSON.stringify(GetSlideDensityBudget(Kind)));
        }
    });

    it('reports unknown layouts and pacing problems without losing slides', () => {
        const slides = ['Unlisted', 'TitleAndBody', 'TitleAndBody'].map((Layout) => ({ Layout, Title: 'Headline' }));
        const result = engine.NormalizeSynthesizedOutput({
            TargetKind: 'presentation', RawOutput: JSON.stringify(slides), AllowedSourceArtifactIds: [],
        });
        const deck = SlideDeckEngine.Instance.ParseDeckSpec(result.Content);
        expect(deck.Slides).toHaveLength(3);
        expect(deck.Slides[0].Layout).toBe('TitleAndBody');
        expect(result.Warnings.join(' ')).toMatch(/Unlisted.*TitleAndBody/);
        expect(result.Warnings.join(' ')).toMatch(/consecutive/i);
    });

    it('preserves valid presentation and region styling, safe images and reveal order', () => {
        const image = { Kind: 'image', ImageUrl: 'https://example.org/plan.png', ImageAlt: 'Floor plan', RevealStep: 2,
            Visual: { Role: 'evidence', Alignment: 'center', Emphasis: 'primary' } };
        const slide = { Layout: 'TwoColumn', Visual: { Surface: 'dark', Motif: 'minimal' },
            Regions: [image, { Kind: 'callout', CalloutTone: 'TIP', ImageUrl: 'javascript:alert(1)' }] };
        const result = engine.NormalizeSynthesizedOutput({
            TargetKind: 'presentation', RawOutput: JSON.stringify([slide]), AllowedSourceArtifactIds: [],
        });
        const stored = SlideDeckEngine.Instance.ParseDeckSpec(result.Content).Slides[0];
        expect(stored.Visual).toMatchObject(slide.Visual);
        expect(stored.Regions[0]).toMatchObject(image);
        expect(stored.Regions[1].CalloutTone).toBe('TIP');
        expect(stored.Regions[1].ImageUrl).toBeUndefined();
    });

    it.each([
        { SheetID: 'Elsewhere' }, { SheetChartID: 'expenses' }, { SheetRange: 'A2:B3' }, { SheetRange: undefined },
        { ArtifactID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    ])('rejects mismatched chart tuples in structured and Markdown output (%o)', async (patch) => {
        const valid = { Kind: 'Artifact', Mode: 'Frozen', BlockID: 'chart', ArtifactID: source.toUpperCase(),
            SheetID: 'Overview', SheetChartID: 'arr', SheetRange: 'A1:B3', FrozenSnapshot: { Rows: [{ secret: true }] } };
        const invalid = { ...valid, ...patch };
        const options = {
            TargetKind: 'presentation' as const, AllowedSourceArtifactIds: [source, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
            AvailableChartRefs: [chart], RawOutput: JSON.stringify([{ Layout: 'ChartAndText', Regions: [
                { Kind: 'mj-block', BlockSpec: valid }, { Kind: 'mj-block', BlockSpec: invalid },
                { Kind: 'rich-text', MarkdownContent: `:::mj-block\n${JSON.stringify(invalid)}\n:::` },
            ] }]),
        };
        for (const result of [engine.NormalizeSynthesizedOutput(options), await engine.NormalizeSynthesizedOutputIsolated(options)]) {
            expect(result.LinkedChartCount).toBe(1);
            expect(result.Content).not.toContain('FrozenSnapshot');
            expect(result.Warnings.filter((warning) => warning.includes('unverified chart'))).toHaveLength(2);
            const block = SlideDeckEngine.Instance.ParseDeckSpec(result.Content).Slides[0].Regions[0].BlockSpec;
            expect(block).toMatchObject({ ArtifactID: source, Mode: 'Live', SheetChartID: 'arr', SheetRange: 'A1:B3' });
        }
        expect(engine.NormalizeSynthesizedOutput({ ...options, AvailableChartRefs: [] }).LinkedChartCount).toBe(0);
    });

    it('returns a neutral cover even if the model provides no usable slide objects', () => {
        for (const RawOutput of ['{}', '[]', '[null, 2]']) {
            const result = engine.NormalizeSynthesizedOutput({ TargetKind: 'presentation', RawOutput, AllowedSourceArtifactIds: [] });
            expect(SlideDeckEngine.Instance.ParseDeckSpec(result.Content).Slides).toHaveLength(1);
            expect(result.Warnings.join(' ')).toContain('neutral title');
        }
    });
});

describe('governed document and spreadsheet synthesis', () => {
    const engine = ArtifactSynthesisEngine.Instance;
    const source = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const chart = {
        ArtifactID: source, ArtifactName: 'Report', WorksheetName: 'Summary',
        ChartID: 'net', ChartTitle: 'Net', RangeAddress: 'A1:B2',
    };

    it.each([
        ['document', ['docs', 'mj docs', 'docx', 'word', 'md']],
        ['spreadsheet', ['xlsx', 'csv', 'workbook', 'mj sheets']],
        ['presentation', ['presentation', 'slides', 'mj slides', 'deck', 'pptx']],
    ] as const)('recognizes %s aliases', (kind, aliases) => {
        for (const alias of aliases) expect(engine.NormalizeTargetKind(alias)).toBe(kind);
    });

    it.each(['~~~', String.fromCharCode(96).repeat(3)])('finds the authored H1 after introductory prose, excluding %s examples and directives', fence => {
        const normalize = (markdown: string) => engine.NormalizeSynthesizedOutput({
            TargetKind: 'document', AllowedSourceArtifactIds: [],
            RawOutput: JSON.stringify({ title: 'Generated', markdown }),
        }).Content;
        const lead = ['---', 'title: Test', '---', 'Intro', fence + 'md', '# Example', fence,
            ':::mj-block', '# Not a heading', ':::'].join('\n');
        expect(normalize(lead)).toContain('---\n# Generated');
        const authored = normalize(lead + '\n\n# Authored');
        expect(authored).toContain('# Authored');
        expect(authored).not.toContain('# Generated');
    });

    it.each(DOCUMENT_DESIGN_PRESETS)('preserves $ID when adding the heading', ({ ID }) => {
        const result = engine.NormalizeSynthesizedOutput({
            TargetKind: 'document', AllowedSourceArtifactIds: [],
            RawOutput: JSON.stringify({ title: 'Report', markdown: '---\ndesignPreset: ' + ID + '\n---\nBody' }),
        });
        expect(ExtractDocumentDesignConfig(result.Content).PresetID).toBe(ID);
        expect(result.Content).toContain('---\n# Report\n\nBody');
    });

    it('rejects fake tuples and malformed IDs, counting only verified chart links', async () => {
        const valid = { SheetID: 'Summary', SheetRange: 'A1:B2', SheetChartID: 'net' };
        const embeds = [valid, {}, { ArtifactID: 42 }, { ...valid, SheetID: 'fake-sheet' },
            { ...valid, SheetChartID: 'fake-chart' }, { ...valid, SheetRange: 'Z3:Z5' }];
        const markdown = embeds.map((patch, i) => ':::mj-block\n' + JSON.stringify({
            Kind: 'Artifact', ArtifactID: source, Mode: 'Live', BlockID: 'block-' + i, ...patch,
        }) + '\n:::').join('\n');
        const options = { TargetKind: 'document' as const, AllowedSourceArtifactIds: [source],
            AvailableChartRefs: [chart], RawOutput: JSON.stringify({ markdown }) };
        for (const result of [engine.NormalizeSynthesizedOutput(options), await engine.NormalizeSynthesizedOutputIsolated(options)]) {
            expect(result.LinkedChartCount).toBe(1);
            expect(result.Content).toContain('block-1');
            expect(result.Content).not.toMatch(/block-[2345]|fake|Z3:Z5/);
            expect(result.Warnings).toHaveLength(4);
        }
        expect(engine.NormalizeSynthesizedOutput({ ...options, AvailableChartRefs: [] }).LinkedChartCount).toBe(0);
        expect(engine.NormalizeSynthesizedOutput({ ...options, RawOutput: '{"broken"' }).Warnings.join(' ')).toMatch(/JSON/);
    });

    it('round-trips canonical workbook cells, axes, merges and metadata', () => {
        const spreadsheet = SpreadsheetEngine.Instance;
        const workbook = spreadsheet.CreateEmptyWorkbook('Report', ['Data']);
        const sheet = workbook.Worksheets[0];
        spreadsheet.SetCell(workbook, 'Data', 'B2', { Value: 25, Style: { Bold: true } }, false);
        spreadsheet.SetCell(workbook, 'Data', 'B3', { Formula: '=SUM(SalesRange)' }, false);
        sheet.Columns[1].Width = 35;
        sheet.Rows[1].Height = 30;
        sheet.MergeRanges = ['A1:B1'];
        sheet.FrozenRows = 2;
        sheet.FrozenColumns = 1;
        sheet.ConditionalFormats = [{ RuleID: 'cf', Range: 'B2', Operator: 'gt', Value1: 0, HighlightTone: 'success' }];
        sheet.ValidationRules = [{ RuleID: 'v', Range: 'B2', RuleType: 'notEmpty' }];
        sheet.ProtectedRanges = [{ RangeID: 'lock', Range: 'B2', LockedByUserID: source }];
        workbook.NamedRanges = [{ Name: 'SalesRange', Range: 'B2', SheetID: sheet.SheetID }];
        sheet.Charts = (['bar', 'line', 'pie', 'area'] as const).map(ChartType => ({
            ChartType, SheetID: sheet.SheetID, ChartID: ChartType, Title: 'Sales', SourceRange: 'A1:B2', PositionCell: 'D2',
        }));
        const result = engine.NormalizeSynthesizedOutput({
            TargetKind: 'spreadsheet', AllowedSourceArtifactIds: [], RawOutput: spreadsheet.SerializeWorkbook(workbook),
        });
        expect(result.Warnings).toEqual([]);
        const parsed = spreadsheet.ParseWorkbook(result.Content);
        expect(parsed.NamedRanges).toEqual(workbook.NamedRanges);
        const rebuilt = parsed.Worksheets[0];
        expect(rebuilt).toMatchObject({
            Name: 'Data', FrozenRows: 2, FrozenColumns: 1, MergeRanges: sheet.MergeRanges, Charts: sheet.Charts,
            ConditionalFormats: sheet.ConditionalFormats, ValidationRules: sheet.ValidationRules, ProtectedRanges: sheet.ProtectedRanges,
        });
        expect(rebuilt.Cells.B2).toMatchObject({ RawValue: 25, Style: { Bold: true } });
        expect(rebuilt.Cells.B3.ComputedValue).toBe(25);
        expect(rebuilt.Columns[1].Width).toBe(35);
        expect(rebuilt.Rows[1].Height).toBe(30);
    });

    it('validates scoped names and oriented chart selections in synchronous and isolated synthesis', async () => {
        const chart = { ChartType: 'bar', SourceRange: 'A1:C2' };
        const options = {
            TargetKind: 'spreadsheet' as const, AllowedSourceArtifactIds: [],
            RawOutput: JSON.stringify({ Worksheets: [{
                Name: 'Sales', Headers: ['Region', 'Gross', 'Net'], Rows: [['East', 28, '=SUM(GrossAmount)']],
                NamedRanges: [{ Name: 'GrossAmount', Range: 'B2' }],
                Charts: [
                    { ...chart, IncludedSeriesIndices: [2] }, { ...chart, SourceRange: 'A1:Z1048576' },
                    { ...chart, SeriesOrientation: 'rows', IncludedSeriesIndices: [2] },
                    { ...chart, IncludedSeriesIndices: [0] },
                ],
            }, {
                Name: 'Report', Cells: { A1: '=COUNT(GrossAmount)', A2: '=COUNTA(MissingTotal)' },
            }] }),
        };
        for (const result of [engine.NormalizeSynthesizedOutput(options), await engine.NormalizeSynthesizedOutputIsolated(options)]) {
            const parsed = SpreadsheetEngine.Instance.ParseWorkbook(result.Content);
            const sales = parsed.Worksheets[0];
            expect(sales.Cells.C2.ComputedValue).toBe(28);
            expect(parsed.NamedRanges[0].ScopeSheetID).toBe(sales.SheetID);
            expect(sales.Charts).toMatchObject([{ IncludedSeriesIndices: [2] }]);
            for (const error of [/Report!A1.*GrossAmount/, /Report!A2.*MissingTotal/, /budget/, /oriented/, /numeric/]) {
                expect(result.Warnings.some(message => error.test(message)), result.Warnings.join(' ')).toBe(true);
            }
        }
    });

    it('normalizes lower-case and rich rows and reports each rejection and formula failure', async () => {
        const options = {
            TargetKind: 'spreadsheet' as const, AllowedSourceArtifactIds: [],
            RawOutput: JSON.stringify({ worksheets: [{
                name: 'Report', headers: ['Sales', 'Total'],
                rows: [[{ Value: 10, Style: { Bold: true } }, { Formula: '=A2*2', Style: { FormatType: 'currency' } }],
                    ['=Missing!A1', '=RANDARRAY(2,2)', '=1/0', { Oops: 3 }, { Formula: '=MJ.AI("bad")' }]],
                LiveTables: [{ TableID: 'bad' }], Charts: [{ ChartType: 'scatter', SourceRange: 'A1:B2' }],
                ColumnWidths: { A: 42 }, RowHeights: [27],
            }] }),
        };
        for (const result of [engine.NormalizeSynthesizedOutput(options), await engine.NormalizeSynthesizedOutputIsolated(options)]) {
            const sheet = SpreadsheetEngine.Instance.ParseWorkbook(result.Content).Worksheets[0];
            expect(sheet.Name).toBe('Report');
            expect(sheet.Cells.A1.RawValue).toBe('Sales');
            expect(sheet.Cells.A2.Style?.Bold).toBe(true);
            expect(sheet.Cells.B2).toMatchObject({ ComputedValue: 20, Style: { FormatType: 'currency' } });
            expect(sheet.Columns[0].Width).toBe(42);
            expect(sheet.Rows[0].Height).toBe(27);
            expect(sheet.Charts).toEqual([]);
            expect(sheet.LiveTables).toEqual([]);
            expect(sheet.Cells.E3.Formula).toBeNull();
            expect(result.Content).not.toContain('[object Object]');
            for (const warning of [/A3.*#REF!/, /B3.*#NAME\?/, /C3.*#DIV\/0!/, /D3/, /E3/, /scatter/, /LiveTables/]) {
                expect(result.Warnings.some(message => warning.test(message)), result.Warnings.join('\n')).toBe(true);
            }
        }
    });
});

describe('media artifact synthesis (image, video, audio)', () => {
    const engine = ArtifactSynthesisEngine.Instance;
    const allowedSourceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const spoofedSourceId = '99999999-9999-4999-8999-999999999999';

    it('digests Image, Video, and Audio Production artifacts cleanly without leaking raw JSON noise', () => {
        const imgSpec = CreateImageMediaProjectSpec('img-1', 'Hero Banner', {
            Objective: 'Launch campaign',
            Audience: 'Buyers',
            Subject: 'Analytics platform overview',
            StylePreset: 'product-hero',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const imgDigest = engine.ExtractSourceDigest({
            ArtifactID: allowedSourceId,
            Name: 'Hero Banner',
            ArtifactType: 'Image Production',
            Content: JSON.stringify(imgSpec),
        });
        expect(imgDigest.SummaryText).toContain('Image Production "Hero Banner"');
        expect(imgDigest.SummaryText).toContain('Analytics platform overview');

        const vidSpec = CreateVideoMediaProjectSpec('vid-1', 'Q3 Recap', {
            OneSentence: 'Highlights from Q3 growth',
            Audience: 'Leadership',
            Purpose: 'Inform',
            TargetDurationTicks: 10000,
            Formats: ['16:9'],
        });
        vidSpec.Video.BeatsById['b1'] = {
            BeatID: 'b1',
            OrderKey: 'a0',
            Label: 'Opening KPI',
            DurationTicks: 5000,
            Purpose: 'Show ARR surge',
            OnScreenText: ['ARR +42%'],
        };
        const vidDigest = engine.ExtractSourceDigest({
            ArtifactID: allowedSourceId,
            Name: 'Q3 Recap',
            ArtifactType: 'Video Production',
            Content: JSON.stringify(vidSpec),
        });
        expect(vidDigest.Sections).toContain('Opening KPI');
        expect(vidDigest.SummaryText).toContain('ARR +42%');

        const audSpec = CreateAudioMediaProjectSpec('aud-1', 'Daily Briefing', {
            Title: 'Daily Briefing',
            Objective: 'Morning revenue pulse',
            Audience: 'Execs',
            FormatStyle: 'briefing',
        });
        audSpec.Audio.BeatsById['c1'] = {
            BeatID: 'c1',
            OrderKey: 'a0',
            Label: 'Top Deals',
            DurationTicks: 15000,
        };
        audSpec.Audio.NarrationLinesById['l1'] = 'Enterprise pipeline grew 30 percent.';
        audSpec.Audio.LineMetaById['l1'] = { LineID: 'l1', OrderKey: 'a0', BeatID: 'c1' };
        const audDigest = engine.ExtractSourceDigest({
            ArtifactID: allowedSourceId,
            Name: 'Daily Briefing',
            ArtifactType: 'Audio Production',
            Content: JSON.stringify(audSpec),
        });
        expect(audDigest.Sections).toContain('Top Deals');
        expect(audDigest.SummaryText).toContain('Enterprise pipeline grew 30 percent.');
    });

    it('normalizes image, video, and audio synthesis outputs into valid MediaProjectSpecs and strips unverified source IDs', () => {
        const imgResult = engine.NormalizeSynthesizedOutput({
            TargetKind: 'image',
            AllowedSourceArtifactIds: [allowedSourceId],
            RawOutput: JSON.stringify({
                title: 'FY27 Hero Visual',
                description: 'Executive visual',
                brief: {
                    objective: 'Show Q3 ARR momentum',
                    audience: 'Board members',
                    subject: 'Clean editorial chart motif',
                    stylePreset: 'editorial',
                    aspectRatio: '16:9',
                    outputFormat: 'png',
                },
                initialPrompt: 'Editorial geometric growth graphic for Q3 ARR',
                sourceArtifactIds: [allowedSourceId, spoofedSourceId],
            }),
        });
        expect(imgResult.ArtifactTypeName).toBe('Image Production');
        expect(imgResult.Warnings.some((w) => w.includes(spoofedSourceId))).toBe(true);
        const imgSpec = JSON.parse(imgResult.Content) as MediaProjectSpec;
        expect(ValidateMediaProjectSpec(imgSpec).Valid).toBe(true);
        expect(imgSpec.MediaKind).toBe('image');
        expect(Object.keys(imgSpec.SourcesById)).toEqual([allowedSourceId]);

        const audResult = engine.NormalizeSynthesizedOutput({
            TargetKind: 'audio',
            AllowedSourceArtifactIds: [allowedSourceId],
            RawOutput: JSON.stringify({
                title: 'Long Audio Briefing',
                brief: { objective: 'Summarize Q3', audience: 'Execs', formatStyle: 'briefing' },
                beats: [
                    { beatId: 'b1', label: 'Chapter 1', durationSeconds: 600 },
                    { beatId: 'b2', label: 'Chapter 2', durationSeconds: 600 },
                ],
                narrationLines: [{ lineId: 'l1', beatId: 'b1', text: 'Welcome to the Q3 briefing.' }],
                sourceArtifactIds: [allowedSourceId],
            }),
        });
        expect(audResult.ArtifactTypeName).toBe('Audio Production');
        const audSpec = JSON.parse(audResult.Content) as Extract<MediaProjectSpec, { MediaKind: 'audio' }>;
        expect(ValidateMediaProjectSpec(audSpec).Valid).toBe(true);
        const totalSeconds =
            Object.values(audSpec.Audio.BeatsById).reduce((acc, b) => acc + b.DurationTicks, 0) / 1000;
        expect(totalSeconds).toBeLessThanOrEqual(MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS);
        expect(audResult.Warnings.some((w) => w.includes('900s'))).toBe(true);

        const vidFallback = engine.BuildDeterministicFallbackSynthesis(
            [
                {
                    ArtifactID: allowedSourceId,
                    Name: 'Q3 Memo',
                    ArtifactType: 'Markdown Document',
                    SummaryText: 'ARR grew 42% YoY across enterprise.',
                    Sections: ['Summary'],
                    EmbeddedCharts: [],
                    CharCount: 36,
                },
            ],
            'video',
            'Q3 Video Recap',
            'Summarize Q3 results',
        );
        expect(vidFallback.ArtifactTypeName).toBe('Video Production');
        const vidSpec = JSON.parse(vidFallback.Content) as MediaProjectSpec;
        expect(ValidateMediaProjectSpec(vidSpec).Valid).toBe(true);
        expect(vidSpec.MediaKind).toBe('video');
    });
});
