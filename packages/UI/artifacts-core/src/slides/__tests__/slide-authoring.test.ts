import { describe, expect, it } from 'vitest';
import { SerializeDocumentBlock } from '../../docs/document-blocks.js';
import { SlideDeckEngine } from '../slide-deck-engine.js';

describe('Slide authoring integrity', () => {
    const engine = new SlideDeckEngine();

    it('preserves signed cover values', () => {
        const deck = engine.ConvertMarkdownToSlideDeck('# Report\n-42% YoY\nConclusion');
        expect(deck.Slides[0].Subtitle).toBe('-42% YoY');
        expect(deck.Slides[0].Regions[0].MarkdownContent).toBe('Conclusion');
    });

    it.each([
        ['- **-42% YoY.** Further details.', '-42% YoY.', 'Further details.'],
        ['1. **Growth** of 14.2%. Context.', 'Growth of 14.2%.', 'Context.'],
        ['*Profit* rose. **More.**', 'Profit rose.', '**More.**'],
        ['**Profit rose. Second sentence.**', 'Profit rose.', '**Second sentence.**'],
    ])('extracts a semantic cover sentence from %s', (input, subtitle, rest) => {
        const cover = engine.ConvertMarkdownToSlideDeck('# Report\n' + input).Slides[0];
        expect(cover.Subtitle).toBe(subtitle);
        expect(cover.Regions[0].MarkdownContent).toBe(rest);
    });

    it('removes repeated cover fields without dropping distinct prose', () => {
        const cover = engine.ConvertMarkdownToSlideDeck('# Report\nReport\nReport').Slides[0];
        expect(cover.Subtitle).toBeUndefined();
        expect(cover.Regions[0].MarkdownContent).toBe('');
        const second = engine.ConvertMarkdownToSlideDeck('# Report\n**Growth**\nGrowth\nReport\nConclusion').Slides[0];
        expect(second.Subtitle).toBe('Growth');
        expect(second.Regions[0].MarkdownContent).toBe('Conclusion');
    });

    it('keeps literal examples independent of cover deduplication', () => {
        const body = '~~~text\n\nReport\n\n~~~';
        const slide = engine.ConvertMarkdownToSlideDeck('# Report\nSummary\n' + body).Slides[0];
        expect(slide.Regions[0].MarkdownContent).toBe(body);
    });

    it('keeps structured block qualifications when duplicating slides', () => {
        const deck = engine.CreateDefaultDeck();
        const slide = deck.Slides[2];
        slide.Regions[0].MarkdownContent = 'Totals exclude returns.';
        const copy = engine.DuplicateSlide(deck, slide.SlideID).DuplicatedSlide;
        expect(copy?.Regions[0].MarkdownContent).toBe('Totals exclude returns.');
        expect(copy?.Regions[0].BlockSpec?.BlockID).not.toBe(slide.Regions[0].BlockSpec?.BlockID);
    });

    it.each(['owner', 'editor'])('preserves prose and skips locked slides and regions for %s', actor => {
        const options = { ActorUserID: actor, OwnerUserID: 'owner', IsEditor: true };
        const source = 'Before\n- Revenue: 10\nBetween\n- Cost: 2\n- Net: 8\nAfter';
        const slides = ['locked', 'protected', 'editable'].map(id => {
            const slide = engine.CreateSlide('TitleAndBody');
            slide.SlideID = id;
            slide.Regions[0].MarkdownContent = source;
            return slide;
        });
        Object.assign(slides[0], { Locked: true, LockedByUserID: 'owner' });
        Object.assign(slides[1].Regions[0], { Locked: true, LockedByUserID: 'owner' });
        const deck = { ...engine.CreateDefaultDeck(), Slides: slides };
        const original = structuredClone(slides);
        expect(engine.BeautifySlide(deck, 'protected', options).UpdatedSlide).toBeNull();
        const polished = engine.BeautifyDeck(deck, options).Deck;
        expect(polished.Slides.slice(0, 2)).toEqual(original.slice(0, 2));
        for (const slide of [polished.Slides[2], engine.BeautifySlide(deck, 'editable', options).UpdatedSlide!]) {
            expect(slide.Layout).toBe('KpiStrip');
            expect(slide.Regions.map(r => r.MarkdownContent.trim()).join('\n')).toBe('Before\nBetween\n\nAfter');
        }
        expect(slides).toEqual(original);
    });

    it('preserves complete financial ranges, units, signs and comparators', () => {
        for (const values of [
            ['12–18%', '12 bps', '21 million'],
            ['$1.2M–$1.5M', '14.2 mo', '3.4x'],
            ['+$459,938', '-4.2%', '>95%', '<2.0x'],
        ]) {
            const slide = engine.CreateSlide('TitleAndBody');
            slide.Regions[0].MarkdownContent = values.map((v, i) => '- ' + ['Cost', 'Rate', 'Size', 'Ratio'][i] + ': ' + v).join('\n');
            const deck = { ...engine.CreateDefaultDeck(), Slides: [slide] };
            const updated = engine.BeautifySlide(deck, slide.SlideID).Deck.Slides[0];
            expect(updated.Regions.map(region => region.BigNumberValue)).toEqual(values);
        }
    });

    it('declines incomplete financial claims instead of highlighting a prefix', () => {
        const slide = engine.CreateSlide('TitleAndBody');
        slide.Regions[0].MarkdownContent = '- Cost: 12 to 18 tokens per unit\n- Sales: 13\n- ARR: 10';
        const deck = { ...engine.CreateDefaultDeck(), Slides: [slide] };
        expect(engine.BeautifySlide(deck, slide.SlideID).Deck.Slides[0].Layout).toBe('TitleAndBody');
    });

    it('reserves existing right slots before allocating layout IDs', () => {
        for (const RegionID of ['right', 'RIGHT']) {
            const regions = engine.BuildRegionsForLayout('TwoColumn', [{
                RegionID, Label: '', Kind: 'rich-text', MarkdownContent: 'Existing',
            }]);
            expect(new Set(regions.map(r => r.RegionID.toLowerCase())).size).toBe(regions.length);
            expect(regions[1]).toMatchObject({ RegionID, MarkdownContent: 'Existing' });
        }
    });

    it('matches visual roles before positional fallback and rejects ambiguous anchors', () => {
        const region = { ...engine.CreateSlide('TitleAndBody').Regions[0], RegionID: 'notes', Visual: { Role: 'right' } };
        expect(engine.BuildRegionsForLayout('TwoColumn', [region])[1].RegionID).toBe('notes');
        expect(() => engine.BuildRegionsForLayout('TwoColumn', [region, { ...region, RegionID: 'NOTES' }])).toThrow(/duplicate/i);
    });

    it('C02 updates an inline block by ID without replacing the primary block or neighboring prose', () => {
        const deck = engine.CreateDefaultDeck();
        const slide = deck.Slides[2];
        const region = slide.Regions[0];
        const first = region.BlockSpec!;
        const other = { ...first, BlockID: 'second' };
        const updated = { ...other, Title: 'Changed' };
        const markdown = (block: typeof other) => [
            'Before.', SerializeDocumentBlock(first), 'Between.', SerializeDocumentBlock(block), 'After.',
        ].join('\n');
        region.MarkdownContent = markdown(other);
        const result = engine.UpsertSlideRegion(deck, slide.SlideID, { RegionID: region.RegionID, BlockSpec: updated });
        expect(result.UpdatedRegion?.MarkdownContent).toBe(markdown(updated));
        expect(result.UpdatedRegion?.BlockSpec).toEqual(first);
    });

    it('H01 replaces content explicitly without erasing slot metadata', () => {
        const deck = engine.CreateDefaultDeck();
        const slide = deck.Slides[2];
        const region = slide.Regions[0];
        region.RevealStep = 3;
        const result = engine.UpsertSlideRegion(deck, slide.SlideID, {
            RegionID: region.RegionID, Kind: 'rich-text', MarkdownContent: '',
        }, undefined, { ReplaceContent: true });
        expect(result.UpdatedRegion?.BlockSpec).toBeUndefined();
        expect(result.UpdatedRegion).toMatchObject({ Kind: 'rich-text', MarkdownContent: '', Label: region.Label, RevealStep: 3 });
    });

    it('retains unsupplied fields and prose when an upsert includes undefined values', () => {
        const slide = engine.CreateSlide('BigNumber');
        const region = {
            ...slide.Regions[0], BigNumberValue: '123', BigNumberLabel: 'Revenue', BigNumberDelta: '4%',
            MarkdownContent: 'Totals exclude returns.', Visual: { Role: 'metric' },
            BlockSpec: { Kind: 'EntityView' as const, Mode: 'Live' as const, BlockID: 'data', EntityName: 'MJ: Users' },
        };
        slide.Regions[0] = region;
        const result = engine.UpsertSlideRegion({ ...engine.CreateDefaultDeck(), Slides: [slide] }, slide.SlideID, {
            RegionID: region.RegionID, Label: 'Revised', BigNumberValue: undefined, BigNumberLabel: undefined,
            BigNumberDelta: undefined, Visual: undefined, BlockSpec: undefined,
        });
        expect(result.UpdatedRegion).toMatchObject({ ...region, Label: 'Revised' });
    });
});
