import { ValidateSlideDeckJsonInput } from '../slide-json-input.js';
import { describe, expect, it } from 'vitest';
import { SerializeDocumentBlock, type DocumentBlockSpec, type DocumentBlockExecutionResult } from '../../docs/document-blocks.js';
import { SlideDeckEngine, VerifyAndProjectFrozenBlockForExport, type SlideDeckSpec } from '../slide-deck-engine.js';
import { ParseSlideRegionMarkdown, RenderSlideMarkdownHtml } from '../slide-markdown.js';
import { BuildSlideRenderPlan, RenderSlideSceneHtml } from '../slide-scene-renderer.js';
import { BuildPrintableSlideDeckParts, InspectPptxArchiveEntries, ResolveDeckWithInlinePngLogo, ResolveDeckAssetsForPptx } from '../../export/slide-deck-export.util.js';

const engine = new SlideDeckEngine();
function fixture() {
    const deck = engine.CreateDefaultDeck();
    deck.Slides = [engine.CreateSlide('TitleAndBody')];
    return deck;
}
function pptxSlides(deck: SlideDeckSpec, keys?: Set<string>) {
    const entries = InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(deck, { VerifiedBlockIds: keys }));
    return [...entries].filter(([path]) => /^ppt\/slides\/slide\d+\.xml$/.test(path)).map(([, content]) => content);
}
function frozen(id: string, value: string): DocumentBlockSpec {
    return { BlockID: id, Kind: 'SavedQuery', QueryName: id, Mode: 'Frozen', FrozenSnapshot: {
        FrozenAt: '2026-01-01T00:00:00Z', FrozenByUserID: 'u', FrozenByUserName: 'User',
        Columns: [{ Name: 'Val', DisplayName: 'Value', Type: 'string' }],
        Rows: [{ Val: value }], TotalRowCount: 1, SecurityWarningAcknowledged: true
    } };
}
describe('output integrity', () => {
    it('C02 isolates repeated IDs and checks every inline directive', () => {
        const deck = fixture();
        const first = deck.Slides[0];
        const region = first.Regions[0];
        const block = frozen('shared', 'VISIBLE_ROW');
        region.MarkdownContent = [block, frozen('second', 'PRIVATE_INLINE')].map(SerializeDocumentBlock).join('\n');
        deck.Slides.push({ ...first, SlideID: 'other', Regions: [{ ...region, MarkdownContent: SerializeDocumentBlock(frozen('shared', 'PRIVATE_COPY')) }] });
        const keys = new Set([`${first.SlideID}:${region.RegionID}:shared`]);
        const options = { VerifiedBlockIds: keys };
        for (const output of [engine.RenderPrintHtml(deck, options), engine.BuildStandaloneHtmlDeck(deck, options).Html, pptxSlides(deck, keys).join('')]) {
            expect(output).toContain('VISIBLE_ROW');
            expect(output).not.toContain('PRIVATE_');
        }
        keys.add('shared');
        expect(VerifyAndProjectFrozenBlockForExport(first, region, block, { ...options, HostArtifactID: 'host' }).Verified).toBe(false);
        expect(VerifyAndProjectFrozenBlockForExport(deck.Slides[1], region, block, options).Verified).toBe(false);
    });

    it('C02 executes and freezes two independent inline sources with the correct scope', async () => {
        const deck = fixture();
        const slide = deck.Slides[0];
        const region = slide.Regions[0];
        const specs: DocumentBlockSpec[] = ['first','second'].map(id => ({
            BlockID: id, Mode: 'Live', Kind: 'SavedQuery', QueryName: id
        }));
        region.MarkdownContent = specs.map(SerializeDocumentBlock).join('\nExplanation.\n');
        const executor = new SlideDeckEngine({ ExecuteDocumentBlock: async spec => ({
            ...spec, Success: true, Columns: [{ Name: 'Val', DisplayName: 'Value', Type: 'string' }],
            Rows: [{ Val: 'SENTINEL-' + spec.BlockID }], TotalRowCount: 1
        }) });
        const results = await executor.ExecuteDeckLiveBlocks(deck, {}, { ID: 'viewer' });
        const saved = executor.FreezeDeckLiveBlocksForPresentation(deck, new Map(Object.entries(results)));
        const options = { VerifiedBlockIds: new Set([`${slide.SlideID}:${region.RegionID}:second`]) };
        const html = executor.RenderPrintHtml(saved, options);
        expect(html).toContain('SENTINEL-second');
        expect(html).toContain('Explanation.');
        expect(html).not.toContain('SENTINEL-first');
        expect(pptxSlides(saved, options.VerifiedBlockIds).join('')).toContain('SENTINEL-second');
    });

    it('C07 keeps qualifications and freezes only matching directives', () => {
        const deck = fixture();
        const region = deck.Slides[0].Regions[0];
        const block: DocumentBlockSpec = { BlockID: 'q', Mode: 'Live', Kind: 'SavedQuery', QueryName: 'sales' };
        region.BlockSpec = block;
        region.MarkdownContent = 'Totals exclude returns.';
        const results = new Map<string, DocumentBlockExecutionResult>([['q', {
            ...block, Success: true, Rows: [{ Val: 42 }], Columns: [{ Name: 'Val', DisplayName: 'Sales', Type: 'number' }], TotalRowCount: 1
        }]]);
        expect(RenderSlideMarkdownHtml(ParseSlideRegionMarkdown(region))).toContain('Totals exclude returns.');
        const saved = engine.FreezeDeckLiveBlocksForPresentation(deck, results);
        expect(saved.Slides[0].Regions[0].MarkdownContent).toContain('Totals exclude returns.');
        region.MarkdownContent = 'Before.\n' + SerializeDocumentBlock(block) + '\nAfter.';
        const savedInline = engine.FreezeDeckLiveBlocksForPresentation(deck, results);
        for (const current of [saved, savedInline]) {
            const keys = new Set([`${current.Slides[0].SlideID}:${region.RegionID}:q`]);
            const options = { VerifiedBlockIds: keys };
            for (const output of [engine.RenderPrintHtml(current, options), engine.BuildStandaloneHtmlDeck(current, options).Html, pptxSlides(current, keys).join('')]) {
                expect(output).toContain('Sales');
                if (current === saved) expect(output).toContain('Totals exclude returns.');
                else { expect(output).toContain('Before.'); expect(output).toContain('After.'); }
            }
        }
    });

    it('C07 allocates separate image and caption space', () => {
        const deck = fixture();
        Object.assign(deck.Slides[0].Regions[0], { Kind: 'image', ImageUrl: 'data:image/png;base64,iVBORw0KGgo=', MarkdownContent: 'Image credit.' });
        expect(engine.BuildStandaloneHtmlDeck(deck).Html).toContain('Image credit.');
        expect(engine.RenderPrintHtml(deck)).toContain('Image credit.');
        expect(pptxSlides(deck)[0]).toContain('Image credit.');
    });

    it('C09 paginates locked tables and narrative without losing the last row or bullet', () => {
        const deck = fixture();
        const slide = deck.Slides[0];
        slide.Locked = true;
        const rows = Array.from({ length: 100 }, (_, i) => `| Entry-${i+1} | ${i+1} |`);
        slide.Regions[0].MarkdownContent = ['| Entry | USD |','| --- | --- |', ...rows].join('\n');
        const original = JSON.stringify(deck);
        const print = BuildPrintableSlideDeckParts(deck);
        expect(print.BodyHtml.match(/class="print-slide-page"/g)!.length).toBeGreaterThan(1);
        for (const content of [print.BodyHtml, engine.RenderPrintHtml(deck), engine.BuildStandaloneHtmlDeck(deck).Html, pptxSlides(deck).join('')]) {
            expect(content).toContain('Entry-100');
            expect(content).toContain('(cont. 2/');
            expect(content.match(/Entry-\d+/g)).toHaveLength(100);
        }
        expect(JSON.stringify(deck)).toBe(original);
        slide.Regions[0].MarkdownContent = rows.map((_, i) => '- Point-' + i).join('\n');
        expect(engine.BuildStandaloneHtmlDeck(deck).SlideCount).toBeGreaterThan(1);
        expect(engine.RenderPrintHtml(deck).match(/Point-\d+/g)).toHaveLength(100);
        slide.Regions[0].MarkdownContent = 'Long complete sentence. '.repeat(300) + 'Final sentence.';
        expect(pptxSlides(deck).length).toBeGreaterThan(1);
        expect(engine.RenderPrintHtml(deck)).toContain('Final sentence.');
    });

    it('C09 paginates only projected rows and reports an indivisible oversized table row', () => {
        const deck = fixture();
        const slide = deck.Slides[0];
        const region = slide.Regions[0];
        const block = frozen('grid', 'unused');
        block.FrozenSnapshot!.Columns.push({ Name: 'Private', DisplayName: 'Private', Type: 'string' });
        block.FrozenSnapshot!.Rows = Array.from({ length: 100 }, (_, i) => ({ Val: 'ID-' + i, Private: 'WITHHELD' }));
        region.BlockSpec = block;
        const options = {
            VerifiedBlockIds: new Set([`${slide.SlideID}:${region.RegionID}:grid`]),
            ProjectFrozenSnapshotForViewer: (source: DocumentBlockSpec) => ({
                Allowed: true, Snapshot: source.FrozenSnapshot!, Columns: source.FrozenSnapshot!.Columns.slice(0,1),
                Rows: source.FrozenSnapshot!.Rows.map(({ Val }) => ({ Val }))
            })
        };
        const printed = engine.RenderPrintHtml(deck, options);
        expect(printed).not.toContain('WITHHELD');
        expect(printed.match(/ID-\d+/g)).toHaveLength(100);
        expect(engine.BuildStandaloneHtmlDeck(deck, options).Html).toContain('ID-99');
        const xml = [...InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(deck, options)).values()].join('');
        expect(xml).toContain('ID-99');
        expect(xml).not.toContain('WITHHELD');
        region.BlockSpec = undefined;
        region.MarkdownContent = '| A | B |\n| --- | --- |\n| ' + 'word '.repeat(1000) + ' | 12 |';
        expect(() => engine.RenderPrintHtml(deck)).toThrow(/table row and header cannot fit/);
    });

    it('H09 repeats table headers and keeps every native cell at ten points or above', () => {
        const deck = fixture();
        deck.Slides[0].Regions[0].MarkdownContent = ['| Code | Amount |','|---|---|',
            ...Array.from({ length: 100 }, (_, i) => `| Row-${i+1} | ${i} |`)].join('\n');
        const pages = pptxSlides(deck);
        expect(pages.length).toBeGreaterThan(1);
        for (const page of pages) {
            const table = page.match(/<a:tbl>[\s\S]*?<\/a:tbl>/)![0];
            expect(table).toContain('Amount');
            expect(table).toContain('algn="r"');
            const sizes = [...table.matchAll(/ sz="(\d+)"/g)].map(m => Number(m[1]));
            expect(sizes.length).toBeGreaterThan(0);
            expect(Math.min(...sizes)).toBeGreaterThanOrEqual(1000);
        }
        expect(pages.join('').match(/Row-\d+/g)).toHaveLength(100);
    });

    it('C14 normalizes numeric titles and KPI scalars before scene planning', () => {
        const deck = engine.ParseDeckSpec(JSON.stringify({ Slides: [
            { Title: 42, Layout: 'TitleAndBody' },
            { Title: 'Metrics', Layout: 'BigNumber', Subtitle: 123, SpeakerNotes: 123, Visual: [], Regions: [
                { Kind: 'big-number', BigNumberValue: 42, MarkdownContent: 77, Visual: 'bad' }
            ] }
        ] }));
        for (const slide of deck.Slides) expect(() => RenderSlideSceneHtml(BuildSlideRenderPlan(slide, deck))).not.toThrow();
        expect(deck.Slides[0].Title).toBe('42');
        expect(deck.Slides[1].Regions[0].BigNumberValue).toBe('42');
        expect(deck.Slides[1].Visual).toBeUndefined();
    });

    it('C14 reports precise input paths for source editing', () => {
        const result = ValidateSlideDeckJsonInput({ Master: { HeaderText: 42 }, Slides: [
            { Title: 42, Layout: 'Blank', Visual: { AxisLabels: { Vertical: 0 } }, Regions: [{ MarkdownContent: 3 }] }
        ] });
        expect(result.Valid).toBe(false);
        for (const field of ['Master.HeaderText','Slides[0].Title','Slides[0].Visual.AxisLabels.Vertical','Slides[0].Regions[0].MarkdownContent']) {
            expect(result.Errors.join(' ')).toContain(field);
        }
        expect(ValidateSlideDeckJsonInput(engine.SerializeDeckSpec(fixture())).Errors).toEqual([]);
    });

    it('H11 warns on missing media and does not fetch unapproved images', async () => {
        const deck = fixture();
        const requests: string[] = [];
        deck.Theme.LogoVariants = { ForLightSurface: 'https://cdn.example/fail' };
        deck.Slides[0].Regions[0] = { RegionID: 'picture', Label: '', Kind: 'image', MarkdownContent: '', ImageUrl: 'https://other.example/private' };
        const result = await ResolveDeckAssetsForPptx(deck, {
            ApproveAssetUrl: url => url.startsWith('https://cdn.example/'),
            AssetFetchImpl: async url => { requests.push(String(url)); return new Response(null, { status: 404 }); }
        });
        expect(requests).toEqual(['https://cdn.example/fail']);
        expect(result.Warnings).toHaveLength(2);
        expect(result.Warnings.join(' ')).toContain('picture');
    });

    it('H11 embeds both surface logos and a remote full-bleed image', async () => {
        const deck = fixture();
        const photo = engine.CreateSlide('FullBleedImage');
        deck.Slides.push(photo);
        deck.Theme.LogoVariants = { ForLightSurface: 'https://cdn.example/1', ForDarkSurface: 'https://cdn.example/2' };
        photo.Regions[0].ImageUrl = 'https://cdn.example/3';
        const resolved = await ResolveDeckWithInlinePngLogo(deck, {
            AssetFetchImpl: async input => new Response(new Uint8Array([137,80,78,71,13,10,26,10, Number(String(input).at(-1))]))
        });
        const entries = InspectPptxArchiveEntries(engine.ExportDeckToPptxBytes(resolved));
        expect([...entries.keys()].filter(name => name.startsWith('ppt/media/'))).toHaveLength(3);
        const rels = [1,2].map(id => entries.get(`ppt/slides/_rels/slide${id}.xml.rels`)!);
        expect(rels[0].match(/relationships\/image/g)).toHaveLength(1);
        expect(rels[1].match(/relationships\/image/g)).toHaveLength(2);
        expect(photo.Regions[0].ImageUrl).toBe('https://cdn.example/3');
    });
});

describe('C04 non-body text preflight', () => {
    it('refuses a locked headline that cannot fit', () => {
        const d = fixture();
        Object.assign(d.Slides[0], { Locked: true, Title: 'A\nB\nC\nD' });
        d.Slides[0].Regions[0].MarkdownContent = 'Body';
        expect(() => engine.BuildStandaloneHtmlDeck(d)).toThrow(/headline/i);
        expect(() => engine.RenderPrintHtml(d)).toThrow(/headline/i);
        expect(() => engine.ExportDeckToPptxBytes(d)).toThrow(/headline/i);
    });

    it('borrows available space for an unlocked headline and subtitle before paginating', () => {
        const d = fixture();
        const slide = d.Slides[0];
        slide.Title = 'A\nB\nC\nD';
        slide.Subtitle = 'First\nSecond';
        slide.Regions[0].MarkdownContent = 'Body';
        const geometry = BuildSlideRenderPlan(slide, d).Geometry;
        expect(geometry.Headline!.Height).toBeGreaterThanOrEqual(4 * 34 * 1.14);
        expect(geometry.Subtitle!.Height).toBeGreaterThanOrEqual(2 * 17 * 1.4);
        expect(geometry.Subtitle!.Y).toBeGreaterThanOrEqual(geometry.Headline!.Y + geometry.Headline!.Height);
        expect(geometry.Regions[0].Bounds.Y).toBeGreaterThanOrEqual(geometry.Subtitle!.Y + geometry.Subtitle!.Height);
        expect(engine.BuildStandaloneHtmlDeck(d).SlideCount).toBe(1);
    });

    it.each(['subtitle', 'metric value', 'metric label', 'metric delta', 'attribution', 'master header', 'master footer', 'master wordmark'])(
        'identifies an indivisible overflowing %s', slot => {
            const d = fixture();
            const slide = engine.CreateSlide(slot === 'attribution' ? 'Quote' : 'BigNumber');
            d.Slides = [slide];
            const region = slide.Regions[0];
            const long = 'Long '.repeat(400);
            switch (slot) {
                case 'subtitle': slide.Subtitle = long; break;
                case 'metric value': region.BigNumberValue = long; break;
                case 'metric label': region.BigNumberLabel = long; break;
                case 'metric delta': region.BigNumberDelta = long; break;
                case 'attribution': region.QuoteAttribution = long; break;
                case 'master header': d.Master.HeaderText = long; break;
                case 'master footer': d.Master.LegalFooterText = long; break;
                case 'master wordmark': d.Master.OrganizationName = long; break;
            }
            expect(() => engine.BuildStandaloneHtmlDeck(d)).toThrow(new RegExp(slot, 'i'));
        }
    );
});

describe('H07 semantic continuation pages', () => {
    it('preserves reference-linked continuation tables', () => {
        const d = fixture();
        d.Slides[0].Regions[0].MarkdownContent =
            '|Q|URL|\n|---|---|\n' + '|[X][url]|42|\n'.repeat(42) + '\n[url]: https://example.org';
        const pages = pptxSlides(d);
        expect(pages.length).toBeGreaterThan(1);
        expect(pages.every(p => p.includes('<a:tbl>'))).toBe(true);
        expect(pages.every(p => p.includes('hlinkClick'))).toBe(true);
        expect(engine.RenderPrintHtml(d).match(/href="https:\/\/example.org"/g)).toHaveLength(42);
    });

    it('keeps fences closed on each page and preserves literal code and indentation', () => {
        const d = fixture();
        const lines = Array.from({ length: 45 }, (_, i) => '    **line ' + i + '**');
        d.Slides[0].Regions[0].MarkdownContent = ['~~~ts', ...lines, '~~~'].join('\n');
        const html = engine.RenderPrintHtml(d);
        const fences = [...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)];
        expect(fences.length).toBeGreaterThan(1);
        expect(fences.flatMap(match => match[1].split('<br>'))).toEqual(lines);
    });
});

it('C04 uses empty cover space to fit a four-line title above a subtitle', () => {
    const d = fixture();
    const slide = engine.CreateSlide('Title');
    d.Slides = [slide];
    slide.Title = 'A\nB\nC\nD';
    slide.Subtitle = 'Report';
    const g = BuildSlideRenderPlan(slide, d).Geometry;
    expect(g.Headline!.Height).toBeGreaterThanOrEqual(4 * 56 * 1.08);
    expect(g.Headline!.Y).toBeGreaterThan(g.Master!.Y + g.Master!.Height);
    expect(g.Headline!.Y + g.Headline!.Height).toBeLessThan(g.Subtitle!.Y);
    expect(engine.BuildStandaloneHtmlDeck(d).SlideCount).toBe(1);
});

it('H07 keeps adjacent tables with identical headers distinct and preserves surrounding references', () => {
    const d = fixture();
    const table = '|Q|URL|\n|---|---|\n';
    d.Slides[0].Regions[0].MarkdownContent = [
        '- [Source][url]', table + '|X|42|', table + '|[Y][url]|43|\n'.repeat(30), '[url]: https://example.org/a(b)'
    ].join('\n\n');
    const html = engine.RenderPrintHtml(d);
    expect(html.match(/href="https:\/\/example.org\/a\(b\)"/g)).toHaveLength(31);
    expect(html.match(/<table class="mj-financial-table">/g)?.length).toBeGreaterThan(pptxSlides(d).length);
});
