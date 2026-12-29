// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SlideDeckEngine, SLIDE_LAYOUT_CATALOG, type SlideSpec } from '../slide-deck-engine.js';
import { ExtractSlideMarkdownParagraphsForPptx, ParseSlideMarkdown, RenderSlideMarkdownHtml } from '../slide-markdown.js';
import {
    AnalyzeDeckComposition, AnalyzeSlideDensity, ClassifyDensity, GetSlideDensityBudget, PlanSlideRepairs
} from '../slide-density.js';

const directive = ':::mj-block\n{"BlockID":"sales","Kind":"EntityView","Title":"private data"}\n:::';
const table = '| Item | Net | Change |\n|---|---:|---:|\n|**Subtotal**| ($3,214.25) | -3.5% |\n|Total| $42 | 10% |';

function slide(content: string, number = 1): SlideSpec {
    return {
        SlideID: `s${number}`, SlideNumber: number, Layout: 'TitleAndBody', Title: 'Progress',
        Regions: [{ RegionID: 'body', Kind: 'rich-text', Label: 'Content', MarkdownContent: content }],
        SpeakerNotes: 'Private notes'
    };
}

describe('Slide Markdown semantics', () => {
    it('serializes nested lists, inline marks, blockquotes and links from the same presentation tree', () => {
        const ast = ParseSlideMarkdown('## Title\n\n- **Lead:** first\n  1. *Follow*\n  2. `code`\n\n> [More](https://example.org)');
        expect(ast.map(node => node.Type)).toEqual(['heading', 'list', 'blockquote']);
        const html = RenderSlideMarkdownHtml(ast);
        expect(html).toContain('<h2>Title</h2>');
        expect(html).toContain('<ul><li><p><strong>Lead:</strong> first</p><ol><li><p><em>Follow</em>');
        expect(html).toContain('<code>code</code>');
        expect(html).toContain('<blockquote><p><a href="https://example.org" rel="noopener noreferrer" target="_blank">More</a>');
        expect(RenderSlideMarkdownHtml(ast, { StrictOffline: true })).not.toContain('href=');
        const paragraphs = ExtractSlideMarkdownParagraphsForPptx(ast);
        expect(paragraphs[1]).toMatchObject({ Level: 0, Bullet: 'unordered', Runs: [{ Text: 'Lead:', Bold: true }, { Text: ' first' }] });
        expect(paragraphs[2]).toMatchObject({ Level: 1, Bullet: 'ordered', Ordinal: 1, Runs: [{ Text: 'Follow', Italic: true }] });
        expect(paragraphs[3]).toMatchObject({ Level: 1, Ordinal: 2, Runs: [{ Text: 'code', Code: true }] });
        expect(paragraphs[4]).toMatchObject({ Quote: true });
    });

    it('detects accounting values, percentages, subtotal and total rows while retaining signs and native cell boundaries', () => {
        const html = RenderSlideMarkdownHtml(table);
        expect(html).toContain('<table class="mj-financial-table">');
        expect(html).toContain('<th>Item</th><th data-numeric="true">Net</th><th data-numeric="true">Change</th>');
        expect(html.match(/data-total="true"/g)).toHaveLength(2);
        expect(html).toContain('<td data-numeric="true">($3,214.25)</td>');
        expect(ExtractSlideMarkdownParagraphsForPptx(table)[1].TableRow).toEqual(['Subtotal', '($3,214.25)', '-3.5%']);
        expect(RenderSlideMarkdownHtml(table, { NumericColumns: ['Item'] })).toContain('<th data-numeric="true">Item</th>');
    });

    it('drops HTML, unsafe links, images and executable extensions while escaping literal code', () => {
        const payload = '<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n[unsafe](javascript:alert(1)) ![alt](https://example.org/i)\n\n`<b>`';
        const html = RenderSlideMarkdownHtml(payload);
        expect(html).not.toMatch(/<script|onerror|javascript:|href=|<img|alert/);
        expect(html).toContain('<code>&lt;b&gt;</code>');
        expect(html).toContain('unsafe alt');
        expect(RenderSlideMarkdownHtml('```svg\n<svg>test</svg>\n```')).toContain('&lt;svg&gt;');
    });

    it('keeps governed blocks separate and never emits an unprojected payload', () => {
        const ast = ParseSlideMarkdown(`Before\n${directive}\nAfter`);
        expect(ast[1]).toMatchObject({ Type: 'mj-block', BlockSpec: { BlockID: 'sales' } });
        expect(RenderSlideMarkdownHtml(ast)).not.toContain('private data');
        expect(RenderSlideMarkdownHtml(ast, { RenderBlock: block => block.BlockID })).toBe('<p>Before</p>sales<p>After</p>');
        expect(JSON.stringify(ExtractSlideMarkdownParagraphsForPptx(ast))).not.toContain('private data');
        expect(RenderSlideMarkdownHtml(':::mj-block\nmalformed private data\n:::')).not.toContain('private data');
        const unclosed = RenderSlideMarkdownHtml('Before\n:::mj-block\nmalformed private data');
        expect(unclosed).toContain('Before');
        expect(unclosed).not.toContain('private data');
        expect(RenderSlideMarkdownHtml('```\n:::mj-block\n{}\n:::\n```')).toContain(':::mj-block');
    });
});

describe('Slide density and authoring repair', () => {
    it('scales all 16 word and title budgets while keeping exact classification boundaries', () => {
        expect(SLIDE_LAYOUT_CATALOG).toHaveLength(16);
        for (const layout of SLIDE_LAYOUT_CATALOG) {
            const wide = GetSlideDensityBudget(layout.Kind);
            const standard = GetSlideDensityBudget(layout.Kind, '4:3');
            expect(standard.TitleChars).toBe(Math.floor(wide.TitleChars * 0.75));
            expect(standard.BodyWords).toBe(Math.floor(wide.BodyWords * 0.75));
        }
        expect(ClassifyDensity([0.12, 0.85])).toBe('optimal');
        expect(ClassifyDensity([1])).toBe('tight');
        expect(ClassifyDensity([1.001, 0])).toBe('overflow-risk');
    });

    it('counts graphemes and warns about narrower pages, excess bullets and words', () => {
        const current = { ...slide('status '.repeat(50)), Title: '👨‍👩‍👧‍👦'.repeat(55) };
        expect(AnalyzeSlideDensity(current).Status).toBe('optimal');
        const report = AnalyzeSlideDensity(current, { AspectRatio: '4:3' });
        expect(report.Status).toBe('overflow-risk');
        expect(report.Issues).toEqual(expect.arrayContaining([
            expect.objectContaining({ Rule: 'title length', Actual: 55, Budget: 54 }),
            expect.objectContaining({ Rule: 'body words', Actual: 50, Budget: 48 })
        ]));
        expect(AnalyzeSlideDensity(slide('- Finding\n'.repeat(6))).Status).toBe('overflow-risk');
    });

    it('flags consecutive text slides, duplicated titles and unsupported quotes without changing the deck', () => {
        const deck = new SlideDeckEngine().CreateDefaultDeck('Status', 'deck');
        deck.Slides = [1, 2, 3, 4].map(i => slide('- Finding', i));
        deck.Slides[3].Regions[0].Kind = 'quote';
        const before = JSON.stringify(deck);
        const report = AnalyzeDeckComposition(deck);
        expect(report.Slides).toHaveLength(4);
        expect(report.RepeatedLayoutRuns).toEqual(['s3']);
        expect(report.DuplicateHeadlines).toHaveLength(3);
        expect(report.MissingAttributions).toEqual(['s4']);
        expect(JSON.stringify(deck)).toBe(before);
    });

    it.each([
        'Claim. Supporting detail. '.repeat(24),
        ('Claim'.padEnd(10) + '\r\n\r\nDetail\r\n\r\n').repeat(10),
        '- First\n  - Child\n- Second\n'.repeat(3),
        '- Point\n'.repeat(12)
    ])(
        'splits complete semantic segments and appends exact supporting detail to existing notes', content => {
            const original = slide(content);
            const repairs = PlanSlideRepairs(original, AnalyzeSlideDensity(original));
            const pages = repairs.find(plan => plan.Kind === 'split')!.Slides;
            const moved = repairs.find(plan => plan.Kind === 'spill-to-notes')!.Slides[0];
            expect(pages.map(page => page.Regions[0].MarkdownContent).join('')).toBe(content);
            expect(pages[0].SlideID).toBe(original.SlideID);
            expect(pages[1].SlideID).not.toBe(original.SlideID);
            expect(pages[1].SpeakerNotes).toBe('');
            expect(moved.SpeakerNotes).toBe('Private notes\n\n' + pages[1].Regions[0].MarkdownContent);
            expect(moved.Regions[0].RegionID).toBe('body');
            expect(original).toEqual(slide(content));
        }
    );

    it('paginates a financial table with repeated headings, retaining every detail and total', () => {
        const heading = '| Month | Revenue |\n|---|---:|\n';
        const rows = Array.from({ length: 17 }, (_, i) => `| ${i} | ${i * 10} |\n`).join('');
        const original = slide(heading + rows);
        original.Regions[0].Kind = 'table';
        const plans = PlanSlideRepairs(original, AnalyzeSlideDensity(original));
        const pages = plans.find(plan => plan.Kind === 'paginate-table')!.Slides;
        expect(pages).toHaveLength(3);
        expect(pages.every(page => page.Regions[0].MarkdownContent.startsWith(heading))).toBe(true);
        expect(pages.map(page => page.Regions[0].MarkdownContent.slice(heading.length)).join('')).toBe(rows);
    });

    it('migrates compatible slots with their original IDs and refuses locks and governed blocks', () => {
        const original = slide('First\n\nDetail');
        original.Regions.push({ ...original.Regions[0], RegionID: 'right' });
        const plans = () => PlanSlideRepairs(original, AnalyzeSlideDensity(original));
        const changed = plans().find(plan => plan.Kind === 'change-layout')!.Slides[0];
        expect(changed.Layout).toBe('TwoColumn');
        expect(changed.Regions.map(r => r.RegionID)).toEqual(['body', 'right']);
        original.Regions[1].Locked = true;
        expect(plans()).toHaveLength(0);
        original.Regions[1].Locked = false;
        original.Locked = true;
        expect(plans()).toHaveLength(0);
        original.Locked = false;
        original.Regions = [{ ...original.Regions[0], MarkdownContent: directive }];
        expect(plans()).toHaveLength(0);
    });
});

describe('H03 targeted repairs', () => {
    it('leaves a short body alone when only the headline overflows', () => {
        const original = { ...slide('Point. Detail.'), Title: 'A'.repeat(150) };
        const report = AnalyzeSlideDensity(original);
        expect(report.Issues.map(issue => issue.Rule)).toEqual(['title length']);
        const repairs = PlanSlideRepairs(original, report);
        expect(repairs.some(plan => plan.Kind === 'spill-to-notes')).toBe(false);
        expect(repairs.some(plan => plan.Kind === 'split')).toBe(false);
    });

    it('previews only improving repairs of the failing region', () => {
        const original = slide('Point. Detail.');
        original.Layout = 'TwoColumn';
        original.Regions.push({ ...original.Regions[0], RegionID: 'second', MarkdownContent: '- Long bullet\n'.repeat(9) });
        const plans = PlanSlideRepairs(original, AnalyzeSlideDensity(original));
        expect(plans.map(plan => plan.Kind).sort()).toEqual(['spill-to-notes', 'split']);
        for (const plan of plans) {
            expect(plan.RegionID).toBe('second');
            expect(plan.PreviewSummary).toContain('bullets');
            expect(plan.MovedTextPreview).toContain('Long bullet');
            expect(plan.Slides[0].Regions[0]).toEqual(original.Regions[0]);
        }
    });
});
