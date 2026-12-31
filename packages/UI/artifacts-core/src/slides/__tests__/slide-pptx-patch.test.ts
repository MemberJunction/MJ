import { describe, expect, it } from 'vitest';
import { BuildSafeZipArchive, DecodeOfficeXml, ExtractSafeZipArchive } from '../../office/office-zip-util.js';
import { SlideDeckEngine } from '../slide-deck-engine.js';
import { RenderSlideMarkdownHtml } from '../slide-markdown.js';

const engine = new SlideDeckEngine();
const table = '|A|B|\n|---|---|\n' + '|42|31|\n'.repeat(30);

function fixture() {
    const deck = engine.CreateDefaultDeck();
    deck.Slides = [engine.CreateSlide('TitleAndBody')];
    return deck;
}

function readXml(bytes: Uint8Array, path: string) {
    return new TextDecoder().decode(ExtractSafeZipArchive(bytes).get(path));
}

function editXml(bytes: Uint8Array, path: string, edit: (xml: string) => string) {
    const files = ExtractSafeZipArchive(bytes);
    files.set(path, new TextEncoder().encode(edit(new TextDecoder().decode(files.get(path)))));
    return BuildSafeZipArchive([...files].map(([Name, Data]) => ({ Name, Data })));
}

describe('C03 physical slide identity', () => {
    it('patches the authored slide after a continuation', () => {
        const d = fixture();
        const first = d.Slides[0];
        first.Title = 'Source';
        first.Regions[0].MarkdownContent = table;
        const second = engine.CreateSlide('TitleAndBody');
        second.Title = 'Second';
        second.Regions[0].MarkdownContent = 'Before';
        d.Slides.push(second);
        const original = engine.ExportDeckToPptxBytes(d);
        second.Title = 'Edited';
        second.Regions[0].MarkdownContent = 'After';
        const patched = engine.PatchDeckPptxBytes(original, d);
        const pages = engine.ImportDeckFromPptxBytes(patched.Bytes).Slides;
        expect(pages.at(-1)?.Title).toBe('Edited');
        expect(pages[1].Title).toContain('cont.');
        expect(pages.at(-1)?.Regions[0].MarkdownContent).toBe('After');
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        const metadata = DecodeOfficeXml(readXml(patched.Bytes, 'docProps/custom.xml'));
        expect(metadata).toContain('"SourceSlideID":"' + first.SlideID + '"');
        expect(metadata).toContain('"ContinuationCount":' + (pages.length - 1));
        expect(metadata).toContain('"ContinuationIndex":1');
    });

    it('regenerates with a warning when the page count changes', () => {
        const d = fixture();
        d.Slides[0].Regions[0].MarkdownContent = table;
        const original = engine.ExportDeckToPptxBytes(d);
        d.Slides[0].Regions[0].MarkdownContent = 'Short';
        const patched = engine.PatchDeckPptxBytes(original, d);
        expect(patched.Report.UsedLosslessPatch).toBe(false);
        expect(patched.Report.Warnings[0].Message).toMatch(/pagination/i);
        const pages = engine.ImportDeckFromPptxBytes(patched.Bytes).Slides;
        expect(pages).toHaveLength(1);
        expect(pages[0].Regions[0].MarkdownContent).toBe('Short');
    });

    it('does not redirect an omitted hidden slide onto the next visible part', () => {
        const d = fixture();
        d.Slides[0].Hidden = true;
        d.Slides[0].Title = 'Private';
        const visible = engine.CreateSlide('TitleAndBody');
        visible.Title = 'Before';
        d.Slides.push(visible);
        const original = engine.ExportDeckToPptxBytes(d);
        visible.Title = 'Edited';
        const patched = engine.PatchDeckPptxBytes(original, d);
        const pages = engine.ImportDeckFromPptxBytes(patched.Bytes).Slides;
        expect(pages.map(p => p.Title)).toEqual(['Edited']);
        d.Slides[0].Hidden = false;
        const restored = engine.PatchDeckPptxBytes(patched.Bytes, d);
        expect(restored.Report.UsedLosslessPatch).toBe(false);
        expect(engine.ImportDeckFromPptxBytes(restored.Bytes).Slides.map(p => p.Title)).toEqual(['Private', 'Edited']);
    });
});

describe('H08 semantic DrawingML patches', () => {
    it('keeps literal delimiters out of native runs', () => {
        const d = fixture();
        d.Slides[0].Regions[0].MarkdownContent = '# Quarterly **revenue**';

        const bytes = engine.ExportDeckToPptxBytes(d);
        const imported = engine.ImportDeckFromPptxBytes(bytes);
        imported.Slides[0].Title = 'Edited';

        const patched = engine.PatchDeckPptxBytes(bytes, imported);

        expect(readXml(patched.Bytes, 'ppt/slides/slide1.xml')).not.toContain('**');
    });

    const path = 'ppt/slides/slide1.xml';
    function bodyFor(xml: string, word: string) {
        return xml.match(/<p:txBody>[\s\S]*?<\/p:txBody>/g)?.find(body => body.includes('<a:t>' + word + '</a:t>'));
    }

    it.each(['**Net***profit*', '~~Net**profit**~~', '**Net*profit***'])(
        'H08 keeps adjacent style transitions in %s', source => {
            const d = fixture();
            d.Slides[0].Title = 'Review';
            d.Slides[0].Regions[0].MarkdownContent = source;
            const bytes = engine.ExportDeckToPptxBytes(d);
            const imported = engine.ImportDeckFromPptxBytes(bytes);
            expect(RenderSlideMarkdownHtml(imported.Slides[0].Regions[0].MarkdownContent)).toBe(RenderSlideMarkdownHtml(source));
            imported.Slides[0].Title = 'Edited';
            const patched = engine.PatchDeckPptxBytes(bytes, imported);
            expect(readXml(patched.Bytes, path)).toContain(bodyFor(readXml(bytes, path), 'profit'));
        }
    );

    it('H08 merges compatible native runs and moves whitespace outside emphasis', () => {
        const d = fixture();
        d.Slides[0].Title = 'Review';
        d.Slides[0].Regions[0].MarkdownContent = '**Budget**';
        const native = editXml(engine.ExportDeckToPptxBytes(d), path, xml =>
            xml.replace(/<a:r>(<a:rPr [^>]*>(?:(?!<\/a:rPr>).)*<\/a:rPr>)<a:t>Budget<\/a:t><\/a:r>/,
                (_, props: string) => '<a:r>' + props + '<a:t>Quarterly </a:t></a:r><a:r>' +
                    props.replace('<a:rPr ', '<a:rPr u="dbl" ') + '<a:t>revenue</a:t></a:r>' +
                    '<a:r>' + props.replace(' b="1"', ' i="1"') + '<a:t> forecast</a:t></a:r>'));
        const imported = engine.ImportDeckFromPptxBytes(native);
        expect(imported.Slides[0].Regions[0].MarkdownContent).toBe('**Quarterly revenue** *forecast*');
        imported.Slides[0].Title = 'Edited';
        const patched = engine.PatchDeckPptxBytes(native, imported);
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        expect(readXml(patched.Bytes, path)).toContain(bodyFor(readXml(native, path), 'revenue'));
    });

    it('H08 preserves native punctuation that cannot take Markdown emphasis inside a word', () => {
        const d = fixture();
        d.Slides[0].Title = 'Review';
        d.Slides[0].Regions[0].MarkdownContent = 'Price **USD** 100';
        const bytes = editXml(engine.ExportDeckToPptxBytes(d), path, xml => xml
            .replace('Price </a:t>', 'Price</a:t>').replace('>USD</a:t>', '>$</a:t>').replace('> 100</a:t>', '>100</a:t>'));
        const imported = engine.ImportDeckFromPptxBytes(bytes);
        expect(imported.Slides[0].Regions[0].MarkdownContent).toBe('Price$100');
        imported.Slides[0].Title = 'Edited';
        const patched = engine.PatchDeckPptxBytes(bytes, imported);
        expect(readXml(patched.Bytes, path)).toContain(bodyFor(readXml(bytes, path), '$'));
    });

    it.each(['Quote', 'BigNumber', 'FullBleedImage'] as const)('M01 retains the native %s narrative on a title-only patch', layout => {
        const d = fixture();
        const s = engine.CreateSlide(layout);
        d.Slides = [s];
        s.Title = 'Review';
        s.Regions[0].MarkdownContent = 'Net **profit** and *loss*';
        const bytes = engine.ExportDeckToPptxBytes(d);
        const imported = engine.ImportDeckFromPptxBytes(bytes);
        imported.Slides[0].Title = 'Edited';
        const patched = engine.PatchDeckPptxBytes(bytes, imported);
        const body = bodyFor(readXml(bytes, path), 'profit');
        expect(body).toBeDefined();
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        expect(readXml(patched.Bytes, path)).toContain(body);
        const html = RenderSlideMarkdownHtml(imported.Slides[0].Regions[0].MarkdownContent);
        expect(html).toContain('<strong>profit</strong>');
        if (layout !== 'Quote') expect(html).toContain('<em>loss</em>');
    });

    it.each([['**Revenue**', '## Revenue'], ['## Revenue', '**Revenue**']])(
        'M10 updates heading size and spacing from %s to %s', (before, after) => {
            const d = fixture();
            d.Slides[0].Regions[0].MarkdownContent = before;
            const bytes = engine.ExportDeckToPptxBytes(d);
            const imported = engine.ImportDeckFromPptxBytes(bytes);
            for (const deck of [d, imported]) {
                deck.Slides[0].Regions[0].MarkdownContent = after;
                const patched = engine.PatchDeckPptxBytes(bytes, deck);
                expect(patched.Report.UsedLosslessPatch).toBe(true);
                expect(patched.Report.Warnings).toEqual([]);
                const clean = engine.ExportDeckToPptxBytes(deck);
                expect(bodyFor(readXml(patched.Bytes, path), 'Revenue')).toBe(bodyFor(readXml(clean, path), 'Revenue'));
            }
        }
    );

    it('removes an obsolete hyperlink when patching prose', () => {
        const d = fixture();
        const r = d.Slides[0].Regions[0];
        r.MarkdownContent = '[Report](https://example.org/old)';
        const original = engine.ExportDeckToPptxBytes(d);
        r.MarkdownContent = 'Updated plain';
        const patched = engine.PatchDeckPptxBytes(original, d);
        const imported = engine.ImportDeckFromPptxBytes(patched.Bytes);
        expect(imported.Slides[0].Regions[0].MarkdownContent).toBe('Updated plain');
        expect(readXml(patched.Bytes, 'ppt/slides/slide1.xml')).not.toContain('hlinkClick');
        expect(readXml(patched.Bytes, 'ppt/slides/_rels/slide1.xml.rels')).not.toContain('/old');
        expect(patched.Report.UsedLosslessPatch).toBe(true);
    });

    it('changes only the destination and retains adjacent links and unrelated relationships', () => {
        const d = fixture();
        const r = d.Slides[0].Regions[0];
        r.MarkdownContent = '[Report](https://example.org/old) and [Another](https://example.org/stable)';
        const path = 'ppt/slides/_rels/slide1.xml.rels';
        const original = editXml(engine.ExportDeckToPptxBytes(d), path, xml => xml.replace('</Relationships>',
            '<Relationship Id="rId90" Type="urn:test" Target="../test.xml"/></Relationships>'));
        r.MarkdownContent = r.MarkdownContent.replace('/old', '/NEW?a=2&b=3');
        const patched = engine.PatchDeckPptxBytes(original, d);
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Slides[0].Regions[0].MarkdownContent).toBe(r.MarkdownContent);
        expect(readXml(patched.Bytes, path)).not.toContain('/old');
        expect(readXml(patched.Bytes, path)).toContain('urn:test');
        expect(patched.Report.UsedLosslessPatch).toBe(true);
    });

    it('patches formatting when displayed text is unchanged', () => {
        const d = fixture();
        const r = d.Slides[0].Regions[0];
        r.MarkdownContent = 'Neutral';
        const original = engine.ExportDeckToPptxBytes(d);
        r.MarkdownContent = '**Neutral**';
        const patched = engine.PatchDeckPptxBytes(original, d);
        expect(readXml(patched.Bytes, 'ppt/slides/slide1.xml')).toMatch(/<a:rPr [^>]*b="1"[^>]*>(?:(?!<\/a:r>).)*<a:t>Neutral<\/a:t>/);
    });
});

describe('M06 absent semantic targets', () => {
    it.each(['Title', 'Subtitle'] as const)('regenerates when adding a missing %s shape', field => {
        const d = fixture();
        const s = d.Slides[0];
        s.Title = '';
        s.Subtitle = '';
        const original = engine.ExportDeckToPptxBytes(d);
        s[field] = 'Edited';
        const patched = engine.PatchDeckPptxBytes(original, d);
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Slides[0][field]).toBe('Edited');
        expect(patched.Report.UsedLosslessPatch).toBe(false);
        expect(patched.Report.Warnings[0].Message.toLowerCase()).toContain(field.toLowerCase());
    });
});

describe('C03 incompatible structural patches', () => {
    it('regenerates for authored reorders so edited slide order is not ignored', () => {
        const d = fixture();
        d.Slides.push(engine.CreateSlide('TitleAndBody'));
        const original = engine.ExportDeckToPptxBytes(d);
        d.Slides.reverse();
        const patched = engine.PatchDeckPptxBytes(original, d);
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Slides.map(s => s.SlideID)).toEqual(d.Slides.map(s => s.SlideID));
        expect(patched.Report.UsedLosslessPatch).toBe(false);
    });

    it('regenerates when a multiline edit moves a native title frame', () => {
        const d = fixture();
        d.Slides[0].Title = 'Short';
        d.Slides[0].Regions[0].MarkdownContent = 'Body';
        const original = engine.ExportDeckToPptxBytes(d);
        d.Slides[0].Title = 'First line\nSecond line';
        const patched = engine.PatchDeckPptxBytes(original, d);
        const path = 'ppt/slides/slide1.xml';
        expect(readXml(patched.Bytes, path)).toBe(readXml(engine.ExportDeckToPptxBytes(d), path));
    });
});

describe('M06 unresolved document properties', () => {
    it('patches an edited deck title in the native core properties', () => {
        const d = fixture();
        const original = engine.ExportDeckToPptxBytes(d);
        d.Title = 'Reviewed & updated';
        const patched = engine.PatchDeckPptxBytes(original, d);
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Title).toBe(d.Title);
        expect(patched.Report.UsedLosslessPatch).toBe(true);
    });
});

describe('Round 3 native PowerPoint edits', () => {
    function reverseSlides(bytes: Uint8Array) {
        return editXml(bytes, 'ppt/presentation.xml', xml =>
            xml.replace(/(<p:sldId [^>]+\/>)(<p:sldId [^>]+\/>)/, '$2$1'));
    }

    it('H02 reserves existing identities during native insertion', () => {
        const d = fixture();
        d.Slides[0].SlideID = 'slide-1';
        const original = engine.ExportDeckToPptxBytes(d);
        d.Slides.push(engine.CreateSlide('TitleAndBody'));
        const two = engine.ExportDeckToPptxBytes(d);
        const native = editXml(two, 'docProps/custom.xml', () => readXml(original, 'docProps/custom.xml'));
        const slides = engine.ImportDeckFromPptxBytes(reverseSlides(native)).Slides;
        expect(new Set(slides.map(s => s.SlideID)).size).toBe(2);
        expect(slides[1].SlideID).toBe('slide-1');
    });

    it('H02 rejects ambiguous region metadata after import', () => {
        const d = fixture();
        d.Slides[0] = engine.CreateSlide('TwoColumn');
        const [left, right] = d.Slides[0].Regions;
        const native = editXml(engine.ExportDeckToPptxBytes(d), 'docProps/custom.xml',
            xml => xml.replace(right.RegionID, ' ' + left.RegionID.toUpperCase() + ' '));
        expect(() => engine.ImportDeckFromPptxBytes(native)).toThrow(/Duplicate RegionID/);
    });

    it('M01 preserves the untouched native body and warns on replacing double underlining', () => {
        const d = fixture();
        d.Slides[0].Title = 'One';
        d.Slides[0].Regions[0].MarkdownContent = 'Budget';
        const path = 'ppt/slides/slide1.xml';
        const native = editXml(engine.ExportDeckToPptxBytes(d), path, xml =>
            xml.replace(/<a:rPr (?=(?:(?!<\/a:r>).)*<a:t>Budget<\/a:t>)/, '<a:rPr u="dbl" '));
        const body = readXml(native, path).match(/<p:txBody>(?:(?!<\/p:txBody>).)*u="dbl".*?<\/p:txBody>/)![0];
        const imported = engine.ImportDeckFromPptxBytes(native);
        imported.Slides[0].Title = 'New title';
        const patch = engine.PatchDeckPptxBytes(native, imported);
        expect(patch.Report.UsedLosslessPatch).toBe(true);
        expect(patch.Report.Warnings).toEqual([]);
        expect(readXml(patch.Bytes, path)).toContain(body);
        imported.Slides[0].Regions[0].MarkdownContent = 'Forecast';
        const changed = engine.PatchDeckPptxBytes(patch.Bytes, imported);
        expect(readXml(changed.Bytes, path)).toContain('Forecast');
        expect(changed.Report.Warnings).toContainEqual(expect.objectContaining({ Code: 'PPTX_NATIVE_FORMATTING_REPLACED' }));
    });

    it('M01 round-trips supported run styles before comparing a title-only patch', () => {
        const d = fixture();
        d.Slides[0].Title = 'One';
        d.Slides[0].Regions[0].MarkdownContent = '**Budget** and *actuals* from `Sales` [report](https://example.org)';
        const path = 'ppt/slides/slide1.xml';
        const native = editXml(engine.ExportDeckToPptxBytes(d), path, xml =>
            xml.replace(/<a:rPr (?=(?:(?!<\/a:r>).)*<a:t>Budget<\/a:t>)/, '<a:rPr u="dbl" '));
        const imported = engine.ImportDeckFromPptxBytes(native);
        imported.Slides[0].Title = 'New title';
        const patched = engine.PatchDeckPptxBytes(native, imported);
        expect(patched.Report.Warnings).toEqual([]);
        expect(readXml(patched.Bytes, path)).toContain('u="dbl"');
        imported.Slides[0].Regions[0].MarkdownContent = 'Budget and actuals from Sales [report](https://example.org)';
        const edited = engine.PatchDeckPptxBytes(native, imported);
        expect(readXml(edited.Bytes, path)).not.toContain('u="dbl"');
        expect(edited.Report.Warnings).toContainEqual(expect.objectContaining({ Code: 'PPTX_NATIVE_FORMATTING_REPLACED' }));
    });

    it('M02 numbers pages and automatic sections in physical presentation order', () => {
        const d = fixture();
        d.Slides = [engine.CreateSlide('SectionHeader'), engine.CreateSlide('SectionHeader')];
        d.Master.ShowSlideNumbers = true;
        d.Slides[0].Title = 'One';
        d.Slides[1].Title = 'Two';
        const native = reverseSlides(engine.ExportDeckToPptxBytes(d));
        d.Slides[0].Title = 'Edited';
        const patched = engine.PatchDeckPptxBytes(native, d);
        expect(patched.Report.UsedLosslessPatch).toBe(true);
        expect(engine.ImportDeckFromPptxBytes(patched.Bytes).Slides.map(s => s.Title)).toEqual(['Two', 'Edited']);
        const first = readXml(patched.Bytes, 'ppt/slides/slide2.xml');
        const second = readXml(patched.Bytes, 'ppt/slides/slide1.xml');
        expect(first).toContain('01 / 02');
        expect(second).toContain('02 / 02');
        expect(first).toContain('<a:t>01</a:t>');
        expect(second).toContain('<a:t>02</a:t>');
    });
});
