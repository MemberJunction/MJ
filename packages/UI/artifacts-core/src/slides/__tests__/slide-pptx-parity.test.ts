import { describe, expect, it } from 'vitest';
import { SlideDeckEngine, type SlideDeckSpec, type SlideLayoutKind, type SlideRegionSpec } from '../slide-deck-engine.js';
import { BuildSafeZipArchive, ExtractSafeZipArchive } from '../../office/office-zip-util.js';
import { RenderSlideMarkdownHtml } from '../slide-markdown.js';
import { BuildSlideChartModel } from '../slide-chart-model.js';
import { RenderSlideChartHtml } from '../slide-scene-data.js';
import { ComputeSlideGeometry, type SlideRect } from '../slide-geometry.js';
import { ResolveSlideTokens } from '../slide-visual-tokens.js';
import { BuildFrozenSnapshotCacheKey, SerializeDocumentBlock, type DocumentBlockSpec } from '../../docs/document-blocks.js';
import {
    AugmentPptxWithRasterMedia, InspectPptxArchiveEntries, EncodePngBytesToDataUri
} from '../../export/slide-deck-export.util.js';

const engine = new SlideDeckEngine();
// A complete 32×1 PNG exercises the native logo aspect ratio.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAABCAYAAAC/iqxnAAAADElEQVR4nGNgGGAAAACBAAFuXGsbAAAAAElFTkSuQmCC', 'base64');
const pngUri = EncodePngBytesToDataUri(png);

function fixture(layout: SlideLayoutKind, regions: SlideRegionSpec[]): SlideDeckSpec {
    const deck = engine.CreateDefaultDeck('Executive review');
    deck.Slides = [{ ...deck.Slides[0], Layout: layout, Regions: regions }];
    return deck;
}

function xml(bytes: Uint8Array): string {
    return InspectPptxArchiveEntries(bytes).get('ppt/slides/slide1.xml')!;
}

function transform(rect: SlideRect): string {
    const emu = (px: number) => Math.round(px * 9525);
    return `<a:off x="${emu(rect.X)}" y="${emu(rect.Y)}"/><a:ext cx="${emu(rect.Width)}" cy="${emu(rect.Height)}"/>`;
}

function chartBlock(): DocumentBlockSpec {
    return {
        BlockID: 'balance', Kind: 'SavedQuery', Mode: 'Frozen', DisplayMode: 'chart', ChartType: 'line',
        FrozenSnapshot: {
            FrozenAt: '2026-10-11T12:30:00Z', FrozenByUserID: 'author', FrozenByUserName: 'Author',
            SecurityWarningAcknowledged: true, TotalRowCount: 4,
            Columns: [{ Name: 'Category', DisplayName: 'Category', Type: 'string' }, { Name: 'Net', DisplayName: 'Net', Type: 'number' }],
            Rows: [{ Category: 'A', Net: -3 }, { Category: 'B', Net: null }, { Category: 'C' }, { Category: 'D', Net: 5 }]
        }
    };
}

function blockRegion(block: DocumentBlockSpec): SlideRegionSpec {
    return { RegionID: 'graph', Label: 'Chart', MarkdownContent: '', Kind: 'mj-block', BlockSpec: block };
}

describe('Native PowerPoint scene parity', () => {
    it('plots signed values around zero without filling gaps or connecting missing points', () => {
        const block = chartBlock();
        const model = BuildSlideChartModel(block, 'Net')!;
        expect(model.Series[0].Values).toEqual([-3, null, null, 5]);
        expect(model.Y(-3)).toBeGreaterThan(model.Y(0));
        expect(model.Y(0)).toBeGreaterThan(model.Y(5));
        const colors = ['#13579b'];
        const line = RenderSlideChartHtml(model, colors);
        expect(line.match(/<circle /g)).toHaveLength(2);
        expect(line).not.toContain('stroke-width="3"');
        const bars = RenderSlideChartHtml({ ...model, ChartType: 'bar' }, colors);
        expect(bars.match(/data-value=/g)).toHaveLength(2);
        expect(bars).toContain('data-value="-3"');
        expect(bars).toContain('fill="#13579b"');
    });

    it.each(['16:9', '4:3'] as const)('places the hero, master and a contained wide logo in %s', aspect => {
        const deck = fixture('Title', []);
        deck.AspectRatio = aspect;
        deck.Theme.LogoVariants = { ForDarkSurface: pngUri };
        const geometry = ComputeSlideGeometry(deck.Slides[0], aspect);
        const slide = xml(engine.ExportDeckToPptxBytes(deck));
        const rect = geometry.Logo!;
        const height = rect.Width / 32;
        expect(slide).toContain(transform({ ...rect, Y: rect.Y + (rect.Height - height) / 2, Height: height }));
        expect(slide).toContain(transform(geometry.Headline!));
        expect(slide).toContain('sz="4200"');
        expect(slide).toContain('<p:bg><p:bgPr><a:gradFill');
    });

    it('uses a separate large section ordinal, accent rule and title', () => {
        const deck = fixture('SectionHeader', []);
        deck.Slides[0].Visual = { SectionOrdinal: '07' };
        const slide = xml(engine.ExportDeckToPptxBytes(deck));
        expect(slide).toContain('<a:t>07</a:t>');
        expect(slide).toContain('name="mj:decor:SectionOrdinal"');
        expect(slide).toContain('name="mj:decor:rule"');
        expect(slide).toContain('name="Title"');
    });

    it.each(['4:3', '16:9'] as const)('keeps all four independent metric components within each %s card', aspect => {
        const deck = fixture('KpiStrip', Array.from({ length: 4 }, (_, i) => ({
            RegionID: `kpi${i}`, Label: 'Metric', Kind: 'big-number', BigNumberLabel: 'Net',
            BigNumberValue: String(i), BigNumberDelta: '-2%', MarkdownContent: '**At** close.'
        })));
        deck.AspectRatio = aspect;
        const slide = xml(engine.ExportDeckToPptxBytes(deck));
        const geometry = ComputeSlideGeometry(deck.Slides[0], aspect);
        for (const region of geometry.Regions) {
            expect(slide).toContain(transform(region.Bounds));
            for (const name of ['mj:decor:Card', 'MetricLabel', 'MetricValue', 'MetricDelta', 'MetricNarrative']) {
                expect(slide).toContain(`name="${name}-${region.RegionID}"`);
            }
        }
        expect(slide).toContain('<a:t>At</a:t>');
        expect(slide).not.toContain('**At**');
    });

    it('emits native connected timeline nodes and formatted bullets with autofit', () => {
        const deck = fixture('Timeline', Array.from({ length: 3 }, (_, i) => ({
            RegionID: `phase${i}`, Label: 'Phase', Kind: 'rich-text', MarkdownContent: '- **First** step\n  - *Second* step'
        })));
        const slide = xml(engine.ExportDeckToPptxBytes(deck));
        expect(slide).toContain('name="mj:decor:TimelineTrack"');
        expect(slide.match(/prst="ellipse"/g)).toHaveLength(3);
        expect(slide).toContain('<a:buChar char="•"/>');
        expect(slide).toMatch(/<a:rPr [^>]*b="1"[^>]*>[^]*?<a:t>First<\/a:t>/);
        expect(slide).toContain('<a:pPr lvl="1"');
        expect(slide).toContain('<a:normAutofit/>');
    });

    it('keeps the focal metric, label and delta as separate shapes in the asymmetric layout', () => {
        const deck = fixture('BigNumber', [{
            RegionID: 'focal', Label: 'Focus', Kind: 'big-number', BigNumberLabel: 'Backlog', BigNumberValue: '13',
            BigNumberDelta: '-3', MarkdownContent: 'Since last close'
        }, { RegionID: 'text', Label: 'Synthesis', Kind: 'rich-text', MarkdownContent: 'Discussion' }]);
        const slide = xml(engine.ExportDeckToPptxBytes(deck));
        expect(slide).toContain(transform({ X: 64, Y: 242, Width: 676.8, Height: 160 }));
        expect(slide).toContain('sz="6600"');
        expect(slide).toContain('Since last close');
        expect(slide).toContain('Discussion');
    });

    it('keeps explanatory text around a governed inline block without exposing raw directives', () => {
        const deck = fixture('TitleAndBody', [{
            RegionID: 'body', Label: 'Findings', Kind: 'rich-text',
            MarkdownContent: ['Opening', SerializeDocumentBlock(chartBlock()), 'Closing'].join('\n\n')
        }]);
        const persisted = engine.ParseDeckSpec(engine.SerializeDeckSpec(deck));
        const printed = engine.RenderPrintHtml(persisted);
        expect(printed).toContain('Opening');
        expect(printed).toContain('Closing');
        expect(printed).not.toContain('FrozenByUserID');
        const slide = xml(engine.ExportDeckToPptxBytes(persisted));
        expect(slide).toContain('Opening');
        expect(slide).toContain('Closing');
        expect(slide).toContain('Frozen snapshot unverified');
        expect(slide).not.toContain('FrozenByUserID');
    });

    it('never truncates the 26th row or grows past the table rectangle', () => {
        const deck = fixture('TitleAndBody', [{
            RegionID: 'grid', Label: 'Budget', Kind: 'table', MarkdownContent:
                ['| Month | Net |', '| --- | --- |', ...Array.from({ length: 32 }, (_, i) => `| Month ${i} | ${i} |`)].join('\n')
        }]);
        const rect = ComputeSlideGeometry(deck.Slides[0], '16:9').Regions[0].ContentBounds;
        const entries = InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(deck));
        const pages = Array.from(entries).filter(([path]) => /^ppt\/slides\/slide\d+\.xml$/.test(path));
        expect(pages.length).toBeGreaterThan(1);
        let count = 0;
        for (const [, slide] of pages) {
            expect(slide).toContain(transform(rect));
            const heights = Array.from(slide.matchAll(/<a:tr h="(\d+)"/g), match => Number(match[1]));
            count += heights.length - 1;
            expect(heights.reduce((sum, value) => sum + value, 0)).toBe(Math.round(rect.Height * 9525));
            expect(slide).toContain('<a:t>Month</a:t>');
        }
        expect(count).toBe(32);
        expect(pages.at(-1)![1]).toContain('Month 31');
    });

    it('keeps signed values and gaps aligned through native chart export and safe static import', () => {
        const deck = fixture('ChartAndText', [blockRegion(chartBlock())]);
        const bytes = engine.ExportDeckToPptxBytes(deck, verifiedChart(deck));
        const chart = InspectPptxArchiveEntries(bytes).get('ppt/charts/chart1.xml')!;
        const series = chart.split('<c:numLit>')[1].split('</c:numLit>')[0];
        expect(series).toContain('<c:ptCount val="4"/>');
        expect(series).toContain('<c:pt idx="0"><c:v>-3</c:v>');
        expect(series).toContain('<c:pt idx="3"><c:v>5</c:v>');
        expect(series).not.toContain('<c:v>0</c:v>');
        const color = ResolveSlideTokens(deck.Slides[0], deck.Theme, deck.Master).ChartPalette[0];
        expect(chart).toContain(color.slice(1).toUpperCase());
        const imported = engine.ImportDeckFromPptxBytes(bytes).Slides[0].Regions[0];
        expect(imported.MarkdownContent).toContain('| B |  |');
        expect(imported.MarkdownContent).toContain('| D | 5 |');
        expect(imported.BlockSpec).toBeUndefined();
    });

    it('matches SVG and native pie slices without presenting losses as positive shares', () => {
        const block = chartBlock();
        block.ChartType = 'pie';
        const deck = fixture('ChartAndText', [blockRegion(block)]);
        const options = verifiedChart(deck);
        const chartXml = () => InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(deck, options)).get('ppt/charts/chart1.xml')!;
        expect(chartXml()).toContain('<c:barChart>');
        expect(engine.RenderPrintHtml(deck, options)).toContain('data-value="-3"');
        block.FrozenSnapshot!.Rows[0].Net = 3;
        const html = engine.RenderPrintHtml(deck, options);
        expect(html.match(/<path d="M320 150/g)).toHaveLength(2);
        expect(chartXml().match(/<c:dPt>/g)).toHaveLength(2);
        const last = ResolveSlideTokens(deck.Slides[0], deck.Theme, deck.Master).ChartPalette[3];
        expect(html).toContain(`fill="${last}"`);
        expect(chartXml()).toContain(last.slice(1).toUpperCase());
    });

    it('keeps area fills on adjacent measured points only', () => {
        const block = chartBlock();
        block.ChartType = 'area';
        block.FrozenSnapshot!.Rows[1].Net = 2;
        const deck = fixture('ChartAndText', [blockRegion(block)]);
        const html = engine.RenderPrintHtml(deck, verifiedChart(deck));
        expect(html.match(/<polygon points=/g)).toHaveLength(1);
    });

    it('does not add a second picture or source text over a direct PNG', () => {
        const deck = fixture('FullBleedImage', [{
            RegionID: 'photo', Kind: 'image', ImageUrl: pngUri, ImageAlt: 'Boardroom', Label: 'Photo', MarkdownContent: ''
        }]);
        const bytes = engine.ExportDeckToPptxBytes(deck);
        const slide = xml(AugmentPptxWithRasterMedia(bytes, deck.Slides, deck, new Map()));
        expect(slide.match(/<p:pic>/g)).toHaveLength(1);
        expect(slide).not.toContain('Source:');
        expect(slide).not.toContain('<a:t>Boardroom</a:t>');
        expect(slide).toContain(transform(ComputeSlideGeometry(deck.Slides[0], '16:9').Canvas));
    });

    it('places raster blocks at their exact content bounds and replaces the original fallback', () => {
        const deck = fixture('LiveDataSlide', [
            blockRegion({ BlockID: 'diagram', Kind: 'Artifact', ArtifactType: 'Whiteboard', Mode: 'Live' }),
            { RegionID: 'detail', Kind: 'rich-text', Label: 'Detail', MarkdownContent: 'Finding' }
        ]);
        const rect = ComputeSlideGeometry(deck.Slides[0], deck.AspectRatio).Regions[0].ContentBounds;
        const options = { RasterizedImagesByBlockId: new Map([['diagram', png]]) };
        const raw = engine.ExportDeckToPptxBytes(deck);
        const bytes = AugmentPptxWithRasterMedia(raw, deck.Slides, deck, new Map(), options);
        const slide = xml(bytes).replace(/>\s+</g, '><');
        expect(slide).toContain(transform(rect));
        expect(slide).not.toContain('Artifact • Live');
        expect(slide).toContain('Finding');
        expect(slide.match(/<p:pic>/g)).toHaveLength(1);
        expect(AugmentPptxWithRasterMedia(bytes, deck.Slides, deck, new Map(), options)).toBe(bytes);
    });

    it('rejects stale host-bound keys even with approved block IDs and a pre-rendered bitmap', () => {
        const block = chartBlock();
        const keys = new Set([BuildFrozenSnapshotCacheKey(block, 'host')]);
        block.FrozenSnapshot!.Rows[0].Net = 82942;
        const deck = fixture('ChartAndText', [blockRegion(block)]);
        const options = {
            HostArtifactID: 'host', VerifiedSnapshotKeys: keys, VerifiedBlockIds: new Set(['balance']),
            RasterizedImagesByBlockId: new Map([['balance', png]])
        };
        const raw = engine.ExportDeckToPptxBytes(deck, options);
        const written = AugmentPptxWithRasterMedia(raw, deck.Slides, deck, new Map(), options);
        expect(xml(written)).toContain('Frozen snapshot unverified');
        expect(xml(written)).not.toContain('<p:pic>');
        expect(InspectPptxArchiveEntries(written).has('ppt/charts/chart1.xml')).toBe(false);
    });
});

function verifiedChart(deck: SlideDeckSpec) {
    return { VerifiedBlockIds: new Set([`${deck.Slides[0].SlideID}:graph:balance`]) };
}

describe('Native PowerPoint editing and static re-import', () => {
    it('patches the actual title after decorative shapes', () => {
        const engine = new SlideDeckEngine();
        const deck = engine.CreateDefaultDeck();
        const slide = engine.CreateSlide('TitleAndBody');
        slide.Title = 'Review';
        slide.Regions[0].MarkdownContent = 'Narrative';
        deck.Slides = [slide];

        const original = engine.ExportDeckToPptxBytes(deck);
        slide.Title = 'Changed';
        const patched = engine.PatchDeckPptxBytes(original, deck).Bytes;

        expect(engine.ImportDeckFromPptxBytes(patched).Slides[0].Title).toBe('Changed');
    });

    it('patches the requested body and KPI without overwriting the master or footer', () => {
        const deck = fixture('BigNumber', [
            { RegionID: 'net', Kind: 'big-number', BigNumberLabel: 'Revenue', BigNumberValue: '100',
                BigNumberDelta: '+4%', MarkdownContent: 'At close', Label: 'KPI' },
            { RegionID: 'text', Kind: 'rich-text', Label: 'Analysis', MarkdownContent: 'Before' }
        ]);
        deck.Master.HeaderText = 'Master header';
        deck.Master.FooterText = 'Keep this footer';
        const original = engine.ExportDeckToPptxBytes(deck);
        deck.Slides[0].Regions[0].BigNumberValue = '101';
        deck.Slides[0].Regions[1].MarkdownContent = 'After';
        const patched = engine.PatchDeckPptxBytes(original, deck).Bytes;
        expect(xml(patched)).toContain('Master header');
        expect(xml(patched)).toContain('Keep this footer');
        expect(engine.ImportDeckFromPptxBytes(patched).Slides[0].Regions).toMatchObject(deck.Slides[0].Regions);
    });

    it('round-trips an untitled full-bleed picture, its caption, visual and logo variants', () => {
        const deck = fixture('FullBleedImage', [{
            RegionID: 'scene', Kind: 'image', ImageUrl: pngUri, ImageAlt: 'Backdrop',
            Label: 'Office', Visual: { Role: 'Opening' }, MarkdownContent: 'Downtown'
        }]);
        deck.Slides[0].Title = '';
        deck.Theme.LogoVariants = { ForLightSurface: pngUri, ForDarkSurface: pngUri };
        const imported = engine.ImportDeckFromPptxBytes(engine.ExportDeckToPptxBytes(deck));
        expect(imported.Slides[0].Regions[0]).toMatchObject({ Kind: 'image', ImageUrl: pngUri });
        expect(imported.Slides[0].Title).toBe('');
        expect(imported.Slides[0].Regions).toMatchObject(deck.Slides[0].Regions);
        expect(imported.Theme.LogoVariants).toEqual(deck.Theme.LogoVariants);
    });

    it('retains chart, picture and narrative order and stable region IDs as static content', () => {
        const deck = fixture('ChartAndText', [
            blockRegion(chartBlock()),
            { RegionID: 'photo', Kind: 'image', ImageUrl: pngUri, ImageAlt: 'Photo', Label: 'Picture', MarkdownContent: 'HQ' },
            { RegionID: 'notes', Kind: 'rich-text', Label: 'Readout', MarkdownContent: 'Closing' }
        ]);
        const bytes = engine.ExportDeckToPptxBytes(deck, verifiedChart(deck));
        const regions = engine.ImportDeckFromPptxBytes(bytes).Slides[0].Regions;
        expect(regions.map(r => r.RegionID)).toEqual(['graph', 'photo', 'notes']);
        expect(regions[0].MarkdownContent).toContain('| D | 5 |');
        expect(regions[0].BlockSpec).toBeUndefined();
        expect(regions.slice(1)).toMatchObject(deck.Slides[0].Regions.slice(1));
    });

    it('keeps a generated column label separate from its authored body after patching', () => {
        const deck = fixture('TwoColumn', [
            { RegionID: 'area', Kind: 'rich-text', Label: 'Market', MarkdownContent: 'Before' },
            { RegionID: 'cost', Kind: 'rich-text', Label: 'Cost', MarkdownContent: 'Review' }
        ]);
        const bytes = engine.ExportDeckToPptxBytes(deck);
        deck.Slides[0].Regions[1].MarkdownContent = 'After';
        const patched = engine.PatchDeckPptxBytes(bytes, deck).Bytes;
        expect(engine.ImportDeckFromPptxBytes(patched).Slides[0].Regions).toMatchObject(deck.Slides[0].Regions);
    });

    it('imports external picture relationships without trusting text-box directives', () => {
        const deck = fixture('TitleAndBody', [
            { RegionID: 'photo', Kind: 'image', ImageUrl: pngUri, ImageAlt: 'Photo', Label: 'Picture', MarkdownContent: '' },
            { RegionID: 'notes', Kind: 'rich-text', Label: 'Readout', MarkdownContent: 'ReplaceMe' }
        ]);
        const entries = ExtractSafeZipArchive(engine.ExportDeckToPptxBytes(deck));
        entries.delete('docProps/custom.xml');
        const path = 'ppt/slides/slide1.xml';
        const raw = new TextDecoder().decode(entries.get(path));
        entries.set(path, new TextEncoder().encode(raw.replace('ReplaceMe', SerializeDocumentBlock(chartBlock()))));
        const bytes = BuildSafeZipArchive(Array.from(entries, ([Name, Data]) => ({ Name, Data })));
        const regions = engine.ImportDeckFromPptxBytes(bytes).Slides[0].Regions;
        expect(regions[0]).toMatchObject({ Kind: 'image', ImageUrl: pngUri });
        expect(regions[1].BlockSpec).toBeUndefined();
        expect(regions[1].Kind).toBe('rich-text');
    });

    it('round-trips escaped pipes without shifting native table cells', () => {
        const deck = fixture('TitleAndBody', [{
            RegionID: 'budget', Kind: 'table', Label: 'Budget',
            MarkdownContent: '| Name | USD |\n| --- | --- |\n| A \\| B | 42 |'
        }]);
        const imported = engine.ImportDeckFromPptxBytes(engine.ExportDeckToPptxBytes(deck));
        const renderedTable = RenderSlideMarkdownHtml(imported.Slides[0].Regions[0].MarkdownContent);
        expect(renderedTable).toContain('A | B');
        expect(renderedTable).toContain('42');
    });

    it('imports sparse chart positions and unequal duplicate series without packing gaps', () => {
        const deck = fixture('ChartAndText', [blockRegion(chartBlock())]);
        const entries = ExtractSafeZipArchive(engine.ExportDeckToPptxBytes(deck, verifiedChart(deck)));
        const path = 'ppt/charts/chart1.xml';
        expect(entries.has(path)).toBe(true);
        const series = (index: number, value: number) => '<c:ser><c:tx><c:v>Net</c:v></c:tx>' +
            '<c:cat><c:ptCount val="3"/><c:pt idx="2"><c:v>Third</c:v></c:pt></c:cat>' +
            `<c:val><c:ptCount val="3"/><c:pt idx="${index}"><c:v>${value}</c:v></c:pt></c:val></c:ser>`;
        entries.set(path, new TextEncoder().encode(`<c:chart>${series(2, 42)}${series(4, 51)}</c:chart>`));
        const bytes = BuildSafeZipArchive(Array.from(entries, ([Name, Data]) => ({ Name, Data })));
        const text = engine.ImportDeckFromPptxBytes(bytes).Slides[0].Regions[0].MarkdownContent;
        const lines = text.split('\n').filter(line => line.startsWith('|'));
        expect(lines[0]).toBe('| Category | Net | Net |');
        expect(lines[4]).toBe('| Third | 42 |  |');
        expect(lines[6]).toBe('|  |  | 51 |');
    });

    it('emits safe external hyperlink relationships and reconstructs Markdown destinations', () => {
        const source = '[Board packet](https://example.org/board?x=1&y=2) [Mail](mailto:board@example.org)';
        const deck = fixture('TitleAndBody', [{
            RegionID: 'sources', Label: 'Sources', Kind: 'rich-text', MarkdownContent: source + ' [Bad](javascript:alert)'
        }]);
        const bytes = engine.ExportDeckToPptxBytes(deck);
        const relationshipsXml = InspectPptxArchiveEntries(bytes).get('ppt/slides/_rels/slide1.xml.rels')!;
        expect(xml(bytes)).toContain('<a:hlinkClick');
        expect(relationshipsXml).toContain('https://example.org/board?x=1&amp;y=2');
        expect(relationshipsXml.match(/TargetMode="External"/g)).toHaveLength(2);
        expect(relationshipsXml).not.toContain('javascript:');
        expect(engine.ImportDeckFromPptxBytes(bytes).Slides[0].Regions[0].MarkdownContent).toContain(source);
    });

    it('allocates extra height for wrapped table rows and retains linked cells', () => {
        const deck = fixture('TitleAndBody', [{
            RegionID: 'totals', Label: 'Figures', Kind: 'table',
            MarkdownContent: [
                '| Source | Total |', '| --- | --- |',
                `| ${'Report '.repeat(20)} | 456 |`,
                '| [Packet](https://example.org/packet) | 123 |'
            ].join('\n')
        }]);
        const bytes = engine.ExportDeckToPptxBytes(deck);
        const heights = Array.from(xml(bytes).matchAll(/<a:tr h="(\d+)"/g), match => Number(match[1]));
        expect(heights[1]).toBeGreaterThan(heights[2]);
        expect(xml(bytes)).toContain('<a:hlinkClick');
        const region = engine.ImportDeckFromPptxBytes(bytes).Slides[0].Regions[0];
        expect(region.MarkdownContent).toContain('[Packet](https://example.org/packet)');
    });

    it('emits authored quadrant axes as native text', () => {
        const deck = fixture('Quadrant', []);
        deck.Slides[0].Visual = { AxisLabels: { Vertical: 'Impact', Horizontal: 'Effort' } };
        const slide = xml(engine.ExportDeckToPptxBytes(deck));
        expect(slide).toContain('<a:t>Impact</a:t>');
        expect(slide).toContain('<a:t>Effort</a:t>');
    });

    it('renders supporting prose and a caption beside native data and media', () => {
        const deck = fixture('TwoColumn', [
            { ...blockRegion(chartBlock()), MarkdownContent: 'Totals exclude returns.' },
            { RegionID: 'photo', Kind: 'image', ImageUrl: pngUri, Label: 'Picture', MarkdownContent: 'Seattle office.' }
        ]);
        const bytes = engine.ExportDeckToPptxBytes(deck, verifiedChart(deck));
        expect(xml(bytes)).toContain('Totals exclude returns.');
        expect(xml(bytes)).toContain('Seattle office.');
        expect(xml(bytes)).toContain('<p:pic>');
        expect(xml(bytes)).toContain('<c:chart');
    });
});

describe('H09 native slide order and visibility', () => {
    it('preserves slide identity after PowerPoint reorder', () => {
        const d = engine.CreateDefaultDeck();
        d.Slides = [engine.CreateSlide('TitleAndBody'), engine.CreateSlide('BigNumber')];
        d.Slides[0].Title = 'Source';
        d.Slides[1].Title = 'Profit';
        const files = ExtractSafeZipArchive(engine.ExportDeckToPptxBytes(d));
        const k = 'ppt/presentation.xml';
        const xml = new TextDecoder().decode(files.get(k));
        files.set(k, new TextEncoder().encode(xml.replace(
            /(<p:sldId [^>]+\/>)(<p:sldId [^>]+\/>)/, '$2$1'
        )));
        const bytes = BuildSafeZipArchive([...files].map(([Name, Data]) => ({ Name, Data })));
        const imported = engine.ImportDeckFromPptxBytes(bytes);
        expect(imported.Slides[0].SlideID).toBe(d.Slides[1].SlideID);
        expect(imported.Slides[0].Layout).toBe('BigNumber');
        d.Slides[0].Title = 'Source edit';
        const patched = engine.PatchDeckPptxBytes(bytes, d);
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Slides.map(s => s.Title)).toEqual(['Profit', 'Source edit']);
    });

    it('reads native show="0" and synchronizes visibility metadata in both directions', () => {
        const d = engine.CreateDefaultDeck();
        d.Slides = [engine.CreateSlide('TitleAndBody')];
        const original = engine.ExportDeckToPptxBytes(d);
        d.Slides[0].Hidden = true;
        const patched = engine.PatchDeckPptxBytes(original, d, { IncludeHiddenSlides: true });
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Slides[0].Hidden).toBe(true);
        const files = ExtractSafeZipArchive(patched.Bytes);
        expect(new TextDecoder().decode(files.get('docProps/custom.xml'))).toMatch(/Hidden(?:&quot;|"):true/);
        const k = 'ppt/slides/slide1.xml';
        files.set(k, new TextEncoder().encode(new TextDecoder().decode(files.get(k)).replace(' show="0"', '')));
        const shown = BuildSafeZipArchive([...files].map(([Name, Data]) => ({ Name, Data })));
        expect(engine.ImportDeckFromPptxBytes(shown).Slides[0].Hidden).toBe(false);
    });
});

describe('M05 native list import', () => {
    it.each(['1. one\n2. two\n   - child\n3. three', '7. seven\n8. eight\n   - child\n9. nine',
        '\\*literal\\* and \\[no link\\]'])('retains Markdown hierarchy and literal text in %s', source => {
        const d = engine.CreateDefaultDeck();
        d.Slides = [engine.CreateSlide('TitleAndBody')];
        d.Slides[0].Regions[0].MarkdownContent = source;
        const imported = engine.ImportDeckFromPptxBytes(engine.ExportDeckToPptxBytes(d));
        expect(imported.Slides[0].Regions[0].MarkdownContent).toBe(source);
    });
});

describe('M05 native automatic numbering', () => {
    it('continues missing startAt after nested bullets and escapes a heading-like native run', () => {
        const d = engine.CreateDefaultDeck();
        d.Slides = [engine.CreateSlide('TitleAndBody')];
        const source = '10. ten\n    - child\n11. eleven\n\n\\## literal';
        d.Slides[0].Regions[0].MarkdownContent = source;
        const files = ExtractSafeZipArchive(engine.ExportDeckToPptxBytes(d));
        const k = 'ppt/slides/slide1.xml';
        const xml = new TextDecoder().decode(files.get(k)).replace(' startAt="11"', '');
        files.set(k, new TextEncoder().encode(xml));
        const bytes = BuildSafeZipArchive([...files].map(([Name, Data]) => ({ Name, Data })));
        const imported = engine.ImportDeckFromPptxBytes(bytes);
        expect(imported.Slides[0].Regions[0].MarkdownContent).toBe(source);
    });
});

it.each(['1. one\n2. two', '- one\n- two'])('M06 separates prose after native list %s', list => {
    const d = engine.CreateDefaultDeck();
    d.Slides = [engine.CreateSlide('TitleAndBody')];
    const source = list + '\n\nAfter';
    d.Slides[0].Regions[0].MarkdownContent = source;
    const imported = engine.ImportDeckFromPptxBytes(engine.ExportDeckToPptxBytes(d));
    const markdown = imported.Slides[0].Regions[0].MarkdownContent;
    expect(markdown).toBe(source);
    expect(RenderSlideMarkdownHtml(markdown)).toMatch(/<\/[ou]l>\s*<p>After<\/p>/);
});
