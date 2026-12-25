import { describe, it, expect, afterEach } from 'vitest';
import axe from 'axe-core';
import {
    BuildBrandKitCssVariables,
    BuildSlideDeckOutline,
    BuildWorksheetGridProjection,
    ComputeArtifactTextDiff,
    ComputeSlideDeckDiff,
    ComputeWordDiff,
    ComputeWorkbookDiff,
    EvaluateWorkbookFormulas,
    ExtractDocumentOutline,
    ParseArtifactDoc,
    ParseCellAddress,
    ParseSlideDeckContent,
    ParseWorkbookContent,
    ResolveSlideTheme,
    SanitizeCssColor,
    SanitizeMediaUrl,
    SetWorkbookCellInput,
} from '../index.js';
import {
    MJArtifactDiffController,
    MJDocViewerController,
    MJSheetViewerController,
    MJSlideDeckController,
    SanitizeHtmlForSandboxedFrame,
} from '../dom/index.js';

describe('@memberjunction/artifacts-core L0 engines', () => {
    it('parses MJ Docs directives, heading outline, and reading stats', () => {
        const md = [
            '# Executive Summary',
            '',
            'Growth accelerated in Q4 across every product tier.',
            '',
            ':::mj-block',
            JSON.stringify({
                BlockID: 'blk-kpi',
                Kind: 'EntityView',
                Title: 'Top Opportunities',
                EntityName: 'Opportunities',
                Mode: 'Frozen',
                FrozenSnapshot: {
                    Columns: [{ Name: 'Account', DisplayName: 'Account' }, { Name: 'ARR', DisplayName: 'ARR' }],
                    Rows: [{ Account: 'Acme Corp', ARR: 250000 }],
                },
            }),
            ':::',
            '',
            '## Regional Breakdown',
            'North America led with 62% share.',
        ].join('\n');

        const doc = ParseArtifactDoc(md);
        expect(doc.Title).toBe('Executive Summary');
        expect(doc.Outline.map((h) => h.Slug)).toEqual(['executive-summary', 'regional-breakdown']);
        expect(doc.Segments.map((s) => s.Kind)).toEqual(['markdown', 'mj-block', 'markdown']);
        expect(doc.Stats.LiveBlockCount).toBe(1);
        expect(doc.Stats.HeadingCount).toBe(2);
        expect(ExtractDocumentOutline(md)).toHaveLength(2);
    });

    it('evaluates MJ Sheets formulas, cell updates, ranges, and cycle detection', () => {
        const wb = ParseWorkbookContent({
            WorkbookID: 'wb-1',
            Title: 'Revenue Plan',
            ActiveSheetID: 'summary',
            Worksheets: [
                {
                    SheetID: 'summary',
                    Name: 'Summary',
                    Rows: [],
                    Columns: [],
                    FrozenRows: 1,
                    FrozenColumns: 0,
                    Cells: {
                        A1: { Value: 'Quarter', Style: { Bold: true } },
                        B1: { Value: 'Revenue', Style: { Bold: true } },
                        A2: { Value: 'Q1' },
                        B2: { Value: 120000, Style: { NumberFormat: '$#,##0' } },
                        A3: { Value: 'Q2' },
                        B3: { Value: 180000, Style: { NumberFormat: '$#,##0' } },
                        A4: { Value: 'Total', Style: { Bold: true } },
                        B4: { Formula: '=SUM(B2:B3)', Style: { Bold: true, NumberFormat: '$#,##0' } },
                        B5: { Formula: '=AVERAGE(B2:B3)' },
                        B6: { Formula: '=IF(B4>250000,"Beat","Miss")' },
                        C1: { Formula: '=C2' },
                        C2: { Formula: '=C1' },
                    },
                },
            ],
            NamedRanges: [],
        });

        const evaluated = EvaluateWorkbookFormulas(wb);
        const cells = evaluated.Worksheets[0].Cells;
        expect(cells['B4'].ComputedValue).toBe(300000);
        expect(cells['B4'].DisplayValue).toBe('$300,000');
        expect(cells['B5'].ComputedValue).toBe(150000);
        expect(cells['B6'].ComputedValue).toBe('Beat');
        expect(cells['C1'].ErrorMessage).toBe('#REF!');

        const updated = SetWorkbookCellInput(evaluated, 'summary', 'B2', '200000');
        expect(updated.Worksheets[0].Cells['B4'].ComputedValue).toBe(380000);

        const projection = BuildWorksheetGridProjection(updated.Worksheets[0]);
        expect(projection.ColumnLetters[0]).toBe('A');
        expect(ParseCellAddress('$B$12')?.RowNumber).toBe(12);
    });

    it('parses MJ Slides JSON & Markdown fallback and sanitizes Brand Kit tokens', () => {
        const deck = ParseSlideDeckContent(
            '# Slide One\nKey takeaway\n---\n# Slide Two\nSecond insight',
            'Fallback Deck',
            {
                BrandName: 'ICF Research',
                PrimaryColor: '#264faf',
                AccentColor: 'javascript:alert(1)',
                LogoUrl: 'https://example.com/logo.png',
            },
        );
        expect(deck.Slides).toHaveLength(2);
        expect(deck.Theme.PrimaryColor).toBe('#264faf');
        expect(deck.Theme.AccentColor).toBe('var(--mj-status-info)');
        expect(BuildSlideDeckOutline(deck)).toHaveLength(2);
        expect(SanitizeCssColor('url(https://evil.test)', 'var(--mj-brand-primary)')).toBe('var(--mj-brand-primary)');
        expect(SanitizeMediaUrl('javascript:alert(1)')).toBeNull();
        expect(BuildBrandKitCssVariables(ResolveSlideTheme(deck.Theme))['--mj-art-brand-primary']).toBe('#264faf');
    });

    it('computes line, word, slide, and workbook diffs accurately', () => {
        const textDiff = ComputeArtifactTextDiff('Line 1\nLine 2\n', 'Line 1\nLine 2 updated\nLine 3\n');
        expect(textDiff.IsIdentical).toBe(false);
        expect(textDiff.AddedLines).toBeGreaterThan(0);
        expect(ComputeWordDiff('hello world', 'hello MJ world').some((s) => s.Kind === 'added')).toBe(true);

        const slideDiff = ComputeSlideDeckDiff('# Intro\nOld body', '# Intro\nNew body\n---\n# Added');
        expect(slideDiff.some((d) => d.Status === 'added')).toBe(true);

        const sheetDiff = ComputeWorkbookDiff('Name,Score\nA,10', 'Name,Score\nA,25');
        expect(sheetDiff).toHaveLength(1);
        expect(sheetDiff[0].Address).toBe('B2');
    });
});

describe('@memberjunction/artifacts-core L1 DOM controllers + a11y', () => {
    let host: HTMLDivElement | null = null;
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) {
            cleanups.pop()?.();
        }
        host?.remove();
        host = null;
        document.documentElement.removeAttribute('data-theme');
    });

    it('renders MJDocViewerController with outline navigation, sanitized HTML, and embed slots', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        const navigated: string[] = [];

        const ctrl = new MJDocViewerController({
            Markdown: [
                '# Strategy Report',
                '<script>window.__xss=1</script>Safe paragraph.',
                ':::mj-block {"BlockID":"b1","Kind":"EntityView","Title":"Live Accounts","EntityName":"Accounts","Mode":"Frozen","FrozenSnapshot":{"Columns":[{"Name":"Name","DisplayName":"Account"}],"Rows":[{"Name":"Blue Cypress"}]}}',
                ':::',
                '## Next Steps',
                'Ship L0/L1 everywhere.',
            ].join('\n'),
            BrandKit: { BrandName: 'ICF', PrimaryColor: '#264faf' },
            OnAfterHeadingNavigate: (ev) => navigated.push(ev.HeadingSlug),
        });
        ctrl.Mount(host);
        cleanups.push(() => ctrl.Destroy());

        expect(host.querySelector('script')).toBeNull();
        expect(host.textContent).toContain('Blue Cypress');
        expect(ctrl.NavigateToHeading('next-steps')).toBe(true);
        expect(navigated).toEqual(['next-steps']);
        expect(SanitizeHtmlForSandboxedFrame('<img src=x onerror=alert(1)>')).not.toContain('onerror');

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const res = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
            expect(res.violations).toEqual([]);
        }
    });

    it('renders MJSheetViewerController with live inline formula editing and zero axe violations', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const ctrl = new MJSheetViewerController({
            Title: 'Budget',
            Content: 'Item,Amount\nCloud,100\nAI,250\nTotal,=SUM(B2:B3)',
        });
        ctrl.Mount(host);
        cleanups.push(() => ctrl.Destroy());

        expect(host.querySelector('[data-cell-address="B4"]')?.textContent).toBe('350');
        expect(ctrl.CommitCellEdit('B2', '300')).toBe(true);
        expect(host.querySelector('[data-cell-address="B4"]')?.textContent).toBe('550');

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const res = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
            expect(res.violations).toEqual([]);
        }
    });

    it('renders MJSlideDeckController with filmstrip, navigation, Present mode, and zero axe violations', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const ctrl = new MJSlideDeckController({
            Content: {
                SchemaVersion: '1.0',
                DeckID: 'icf-deck',
                Title: 'ICF Research Deck',
                AspectRatio: '16:9',
                Theme: {
                    ThemeID: 'icf',
                    Name: 'ICF Brand',
                    PrimaryColor: '#264faf',
                    AccentColor: '#0ea5e9',
                    BackgroundColor: 'var(--mj-bg-surface)',
                    SurfaceColor: 'var(--mj-bg-surface-card)',
                    TextColor: 'var(--mj-text-primary)',
                    MutedTextColor: 'var(--mj-text-secondary)',
                    HeadingFont: 'var(--mj-font-family)',
                    BodyFont: 'var(--mj-font-family)',
                },
                Master: { ShowSlideNumbers: true, ShowDate: false, OrganizationName: 'ICF' },
                Slides: [
                    {
                        SlideID: 's1',
                        SlideNumber: 1,
                        Layout: 'KpiStrip',
                        Title: 'Q4 Highlights',
                        Regions: [
                            { RegionID: 'r1', Label: 'ARR', Kind: 'big-number', MarkdownContent: '', BigNumberValue: '$14.8M', BigNumberLabel: 'ARR', BigNumberDelta: '+24%' },
                        ],
                        SpeakerNotes: 'Highlight strong enterprise retention.',
                    },
                    {
                        SlideID: 's2',
                        SlideNumber: 2,
                        Layout: 'Quote',
                        Title: 'Customer Voice',
                        Regions: [
                            { RegionID: 'r2', Label: 'Quote', Kind: 'quote', MarkdownContent: 'Zero-Angular rendering unlocks React and Mobile.', QuoteAttribution: 'Engineering' },
                        ],
                        SpeakerNotes: '',
                    },
                ],
            },
        });
        ctrl.Mount(host);
        cleanups.push(() => ctrl.Destroy());

        expect(host.textContent).toContain('$14.8M');
        expect(ctrl.NextSlide()).toBe(true);
        expect(ctrl.ActiveIndex).toBe(1);
        expect(host.textContent).toContain('Zero-Angular rendering');
        ctrl.SetPresentMode(true);
        expect(ctrl.IsPresentMode).toBe(true);

        for (const theme of ['light', 'dark']) {
            document.documentElement.setAttribute('data-theme', theme);
            const res = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
            expect(res.violations).toEqual([]);
        }
    });

    it('renders MJArtifactDiffController in unified and split modes with zero axe violations', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const ctrl = new MJArtifactDiffController({
            BaseContent: '# Draft\nOriginal sentence.',
            TargetContent: '# Final\nUpdated sentence.\nExtra line.',
            BaseLabel: 'v1',
            TargetLabel: 'v2',
            DomainKind: 'doc',
        });
        ctrl.Mount(host);
        cleanups.push(() => ctrl.Destroy());

        expect(ctrl.Summary?.AddedLines).toBeGreaterThan(0);
        ctrl.SetViewMode('split');
        expect(host.querySelector('.mj-art-diff-table--split')).not.toBeNull();

        const res = await axe.run(host, { rules: { 'color-contrast': { enabled: false } } });
        expect(res.violations).toEqual([]);
    });
});
