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
    SanitizeHtmlForInlineHost,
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
                        B7: { Formula: '=CONCAT(COUNT(B2:B3)," Quarters")' },
                        B8: { Formula: '=CONCAT("Total: ",SUM(B2:B3),"!")' },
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
        expect(cells['B7'].ComputedValue).toBe('2 Quarters');
        expect(cells['B7'].ErrorMessage).toBeNull();
        expect(cells['B8'].ComputedValue).toBe('Total: 300000!');
        expect(cells['B8'].ErrorMessage).toBeNull();
        expect(cells['C1'].ErrorMessage).toBe('#CIRC!');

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

    it('blocks phishing forms, inline style overlays, DOM clobbering, and tracking beacons in inline docs/slides (H3)', () => {
        host = document.createElement('div');
        document.body.appendChild(host);

        const hostilePayload = [
            '# Safe Heading',
            '<div style="position:fixed;inset:0;z-index:99999" id="location" name="top">Overlay</div>',
            '<form action="https://evil.example/steal"><input type="password" name="pw"><button>Login</button></form>',
            '<img src="https://evil.example/beacon.gif" alt="beacon">',
        ].join('\n\n');

        const ctrl = new MJDocViewerController({ Markdown: hostilePayload });
        ctrl.Mount(host);
        cleanups.push(() => ctrl.Destroy());

        const prose = host.querySelector('.mj-art-doc-prose')!;
        expect(prose.querySelector('form')).toBeNull();
        expect(prose.querySelector('input')).toBeNull();
        expect(prose.querySelector('button')).toBeNull();
        expect(prose.querySelector('[style]')).toBeNull();
        expect(prose.querySelector('[id="location"]')).toBeNull();
        expect(prose.querySelector('[name="top"]')).toBeNull();
        const img = prose.querySelector('img');
        expect(img?.getAttribute('src')).toBeNull();

        expect(SanitizeHtmlForInlineHost('<a href="https://example.com">link</a>')).toContain('rel="noopener noreferrer"');
    });

    it('evaluates 40-cell reverse-ordered formula chains (H4), Excel precedence & quoted sheets (M12), and guards oversized grids (H5)', () => {
        // Reverse-ordered 40-cell running total (B40..B1)
        const cells: Record<string, { Value?: number; Formula?: string }> = {};
        for (let r = 40; r >= 2; r -= 1) {
            cells[`B${r}`] = { Formula: `=B${r - 1}+1` };
        }
        cells['B1'] = { Value: 1 };

        const wb = ParseWorkbookContent({
            Worksheets: [
                { SheetID: 's1', Name: 'Main', Rows: [], Columns: [], Cells: cells },
                {
                    SheetID: 's2',
                    Name: 'Q1-Data',
                    Rows: [],
                    Columns: [],
                    Cells: {
                        A1: { Value: 42 },
                        A2: { Formula: "='Q1-Data'!A1 + .5 + 1E-5" },
                        A3: { Formula: '="a"&1+2' },
                        A4: { Formula: '=-2^2' },
                        A5: { Formula: '=10-2^2' },
                        A6: { Formula: '=UNKNOWN_IDENT' },
                        A7: { Formula: '=A8' },
                        A8: { Formula: '=A7' },
                    },
                },
            ],
        });
        const evaluated = EvaluateWorkbookFormulas(wb);
        const main = evaluated.Worksheets[0];
        expect(main.Cells['B40'].ComputedValue).toBe(40);
        expect(main.Cells['B40'].ErrorMessage).toBeNull();

        const q1 = evaluated.Worksheets[1];
        expect(q1.Cells['A2'].ComputedValue).toBeCloseTo(42.50001, 5);
        expect(q1.Cells['A3'].ComputedValue).toBe('a3');
        expect(q1.Cells['A4'].ComputedValue).toBe(4);
        expect(q1.Cells['A5'].ComputedValue).toBe(6);
        expect(q1.Cells['A6'].ErrorMessage).toBe('#NAME?');
        expect(q1.Cells['A7'].ErrorMessage).toBe('#CIRC!');

        // H5: Untrusted extreme coordinates and massive merge ranges stay bounded & fast
        const hostileWb = ParseWorkbookContent(
            JSON.stringify({
                Worksheets: [
                    {
                        SheetID: 'hostile',
                        Name: 'Hostile',
                        Cells: { XFD1048576: { Value: 1 }, A1: { Formula: 123 } },
                        MergeRanges: ['A1:ZZZ999999'],
                    },
                ],
                NamedRanges: [{ Name: 'BadRange' }],
            }),
        );
        const proj = BuildWorksheetGridProjection(hostileWb.Worksheets[0]);
        expect(proj.RowCount).toBeLessThanOrEqual(500);
        expect(proj.ColCount).toBeLessThanOrEqual(100);
        expect(proj.Rows[0].Cells[0].ColSpan).toBe(1);
    });

    it('handles CommonMark fences (M4), unique slugs (M9), code-fence slides (M11), deleted sheets (M14), and Brand Kit reset (M17)', () => {
        // M4: 4-backtick fence containing 3-backtick + :::mj-block must stay literal markdown
        const docWithSample = [
            '````markdown',
            '```',
            ':::mj-block {"BlockID":"sample","Kind":"EntityView","EntityName":"Users"}',
            ':::',
            '````',
        ].join('\n');
        const parsedDoc = ParseArtifactDoc(docWithSample);
        expect(parsedDoc.Segments.every((s) => s.Kind === 'markdown')).toBe(true);

        // M9: Duplicate heading slugs never collide (# A, # A, # A-1)
        const outline = ExtractDocumentOutline('# A\n\n# A\n\n# A-1');
        expect(outline.map((h) => h.Slug)).toEqual(['a', 'a-1', 'a-1-1']);

        // M11: `---` inside a fenced YAML block must NOT split into a new slide
        const deck = ParseSlideDeckContent(
            '# Slide 1\n\n```yaml\n---\nkey: value\n```\n\n---\n\n# Slide 2\nBody',
        );
        expect(deck.Slides).toHaveLength(2);
        expect(deck.Slides[1].Title).toBe('Slide 2');

        // M14: Deleted sheets and case-insensitive cell addresses
        const wbDiff = ComputeWorkbookDiff(
            {
                WorkbookID: 'w',
                Title: 'T',
                ActiveSheetID: 's1',
                Worksheets: [
                    { SheetID: 's1', Name: 'Keep', Rows: [], Columns: [], Cells: { a1: { Value: 10 } } },
                    { SheetID: 's2', Name: 'Dropped', Rows: [], Columns: [], Cells: { B2: { Value: 99 } } },
                ],
                NamedRanges: [],
            },
            {
                WorkbookID: 'w',
                Title: 'T',
                ActiveSheetID: 's1',
                Worksheets: [
                    { SheetID: 's1', Name: 'Keep', Rows: [], Columns: [], Cells: { A1: { Value: 10 } } },
                ],
                NamedRanges: [],
            },
        );
        expect(wbDiff).toHaveLength(1);
        expect(wbDiff[0]).toMatchObject({ SheetName: 'Dropped', Address: 'B2', Status: 'removed', OldValue: '99' });

        // M17: Removing a Brand Kit clears stale CSS custom properties
        host = document.createElement('div');
        document.body.appendChild(host);
        const docCtrl = new MJDocViewerController({
            Markdown: '# Brand Test',
            BrandKit: { BrandName: 'ICF', PrimaryColor: '#264faf' },
        });
        docCtrl.Mount(host);
        cleanups.push(() => docCtrl.Destroy());
        expect(docCtrl.RootElement?.style.getPropertyValue('--mj-art-brand-primary')).toBe('#264faf');
        docCtrl.Update({ BrandKit: null });
        expect(docCtrl.RootElement?.style.getPropertyValue('--mj-art-brand-primary')).toBe('');
    });

    it('blocks protocol-relative & media beacons (H3), handles wide sums & named-range DoS (Reg#1-4), and supports merge-aware sheet arrow navigation (M15)', () => {
        // H3: protocol-relative //evil.com, video/audio/source/track, and table background stripped
        const beaconHtml = [
            '<img src="//evil.example/pixel.gif" alt="proto-rel">',
            '<video src="https://evil.example/v.mp4" poster="https://evil.example/p.jpg"><source src="https://evil.example/s.mp4"></video>',
            '<audio src="https://evil.example/a.mp3"></audio>',
            '<table><tr><td background="https://evil.example/bg.png">cell</td></tr></table>',
        ].join('');
        const sanitized = SanitizeHtmlForInlineHost(beaconHtml);
        expect(sanitized).not.toContain('evil.example');
        expect(sanitized).not.toContain('<video');
        expect(sanitized).not.toContain('<audio');

        // High Named-Range DoS + Reg#2 wide 80-term sum + Reg#3 cell Comment preservation + H5 multi-merge budget
        const cells: Record<string, { Value?: number; Formula?: string; Comment?: string }> = {};
        const terms: string[] = [];
        for (let r = 1; r <= 80; r += 1) {
            cells[`A${r}`] = { Value: 1, Comment: r === 1 ? 'First cell note' : undefined };
            terms.push(`A${r}`);
        }
        cells['B1'] = { Formula: `=${terms.join('+')}` };
        const manyMerges = Array.from({ length: 2000 }, (_, i) => `C${i + 1}:D${i + 1}`);
        const namedRanges = Array.from({ length: 20 }, (_, i) => ({
            Name: `s${i}`,
            SheetID: 's1',
            Range: 'A1:B100',
        }));
        const parsedWb = ParseWorkbookContent({
            Worksheets: [{ SheetID: 's1', Name: 'Sheet1', Rows: [], Columns: [], Cells: cells, MergeRanges: manyMerges }],
            NamedRanges: namedRanges,
        });
        expect(parsedWb.Worksheets[0].Cells['A1'].Comment).toBe('First cell note');
        const t0 = performance.now();
        const evaluated = EvaluateWorkbookFormulas(parsedWb);
        expect(evaluated.Worksheets[0].Cells['B1'].ComputedValue).toBe(80);
        expect(performance.now() - t0).toBeLessThan(500);
        const proj = BuildWorksheetGridProjection(evaluated.Worksheets[0]);
        expect(proj.RowCount).toBeLessThanOrEqual(500);

        // M15: Merge-aware arrow navigation: A3 -> Right into B2:C3 lands on B2; C2 -> Up into A1:H1 lands on A1
        host = document.createElement('div');
        document.body.appendChild(host);
        const sheetCtrl = new MJSheetViewerController({
            Content: {
                WorkbookID: 'merge-nav',
                Title: 'Merge Nav',
                ActiveSheetID: 's1',
                Worksheets: [
                    {
                        SheetID: 's1',
                        Name: 'Main',
                        Rows: [],
                        Columns: [],
                        Cells: { A1: { Value: 'Banner' }, B2: { Value: 'Box' }, A3: { Value: 'Left' }, D2: { Value: 'Right' } },
                        MergeRanges: ['A1:H1', 'B2:C3'],
                    },
                ],
                NamedRanges: [],
            },
        });
        sheetCtrl.Mount(host);
        cleanups.push(() => sheetCtrl.Destroy());

        host.querySelector<HTMLElement>('[data-cell-address="A3"]')?.click();
        expect(sheetCtrl.SelectedAddress).toBe('A3');
        host.querySelector<HTMLElement>('[data-cell-address="A3"]')?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
        expect(sheetCtrl.SelectedAddress).toBe('B2');

        host.querySelector<HTMLElement>('[data-cell-address="D2"]')?.click();
        expect(sheetCtrl.SelectedAddress).toBe('D2');
        host.querySelector<HTMLElement>('[data-cell-address="D2"]')?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
        );
        expect(sheetCtrl.SelectedAddress).toBe('A1');
    });
});
