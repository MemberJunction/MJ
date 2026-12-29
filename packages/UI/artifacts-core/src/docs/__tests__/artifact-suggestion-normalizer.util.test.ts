import { describe, expect, it } from 'vitest';
import {
  BuildCanonicalMediaSuggestionRecord,
  BuildCanonicalSlideSuggestionRecord,
  NormalizeDocumentSuggestion,
  NormalizeMediaSuggestion,
  NormalizeSlideSuggestion,
  NormalizeSpreadsheetSuggestion,
  ParseSuggestionsFromConfiguration,
} from '../artifact-suggestion-normalizer.util.js';

describe('artifact-suggestion-normalizer.util (NW-3)', () => {
  it('normalizes document suggestions with heading + originalSlice fallback when blockId is absent', () => {
    const sug = NormalizeDocumentSuggestion(
      {
        SuggestionID: 'doc-fallback-1',
        Domain: 'document',
        Anchor: {
          domain: 'document',
          heading: 'Live Metrics Section',
          quote: 'Initial narrative paragraph.',
        },
        OriginalSlice: 'Initial narrative paragraph.',
        ProposedReplacement: 'Revised narrative paragraph.',
        Rationale: 'Improve executive clarity',
        AuthorName: 'Test Agent',
        CreatedAt: '2026-11-15T00:00:00.000Z',
        Status: 'Pending',
      },
      'doc-fallback-1',
    );

    expect(sug).not.toBeNull();
    expect(sug?.BlockID).toBe('');
    expect(sug?.Heading).toBe('Live Metrics Section');
    expect(sug?.Quote).toBe('Initial narrative paragraph.');
    expect(sug?.OriginalMarkdown).toBe('Initial narrative paragraph.');
    expect(sug?.ProposedMarkdown).toBe('Revised narrative paragraph.');
  });

  it('rejects document suggestions that lack both blockId and any fallback anchor or slice', () => {
    const sug = NormalizeDocumentSuggestion(
      {
        SuggestionID: 'doc-missing-anchor',
        Domain: 'document',
        Anchor: { domain: 'document' },
        OriginalSlice: '',
        ProposedReplacement: 'Replacement text',
        Rationale: 'No anchor',
        AuthorName: 'Test Agent',
        CreatedAt: '2026-11-15T00:00:00.000Z',
        Status: 'Pending',
      },
      'doc-missing-anchor',
    );
    expect(sug).toBeNull();
  });

  it('normalizes slide suggestions with slideNumber fallback when slideId is absent and preserves SlideNumber on round-trip', () => {
    const sug = NormalizeSlideSuggestion(
      {
        SuggestionID: 'slide-fallback-2',
        Domain: 'slides',
        Anchor: {
          domain: 'slides',
          slideNumber: 2,
          regionId: 'body',
        },
        OriginalSlice: 'bullet B',
        ProposedReplacement: 'bullet B revised',
        Rationale: 'Tighten slide 2 bullet',
        AuthorName: 'Test Agent',
        CreatedAt: '2026-11-15T00:00:00.000Z',
        Status: 'Pending',
      },
      'slide-fallback-2',
    );

    expect(sug).not.toBeNull();
    expect(sug?.SlideID).toBe('');
    expect(sug?.SlideNumber).toBe(2);
    expect(sug?.RegionID).toBe('body');
    expect(sug?.OriginalText).toBe('bullet B');
    expect(sug?.SuggestedText).toBe('bullet B revised');

    const canonical = BuildCanonicalSlideSuggestionRecord(sug!, 2, 'art-deck-1');
    expect(canonical.Anchor.slideNumber).toBe(2);
  });

  it('infers slides domain when persisted suggestion carries slideNumber without explicit Domain', () => {
    const configJson = JSON.stringify({
      suggestions: [
        {
          SuggestionID: 'slide-inferred-1',
          Anchor: { slideNumber: 3 },
          OriginalSlice: 'Old note',
          ProposedReplacement: 'New note',
          Rationale: 'Inferred domain test',
          Status: 'Pending',
        },
      ],
    });

    const slidesOnly = ParseSuggestionsFromConfiguration(configJson, 'slides');
    expect(slidesOnly).toHaveLength(1);
    expect(slidesOnly[0]?.SuggestionID).toBe('slide-inferred-1');
  });

  it('normalizes spreadsheet suggestions with sheet name fallback when sheetId is absent', () => {
    const sug = NormalizeSpreadsheetSuggestion(
      {
        SuggestionID: 'sheet-name-1',
        Domain: 'spreadsheet',
        Anchor: {
          domain: 'spreadsheet',
          sheet: 'Revenue',
          range: 'B2',
        },
        OriginalSlice: '100',
        ProposedReplacement: '250',
        Rationale: 'Updated Q4 forecast',
        AuthorName: 'Test Agent',
        CreatedAt: '2026-11-15T00:00:00.000Z',
        Status: 'Pending',
      },
      'sheet-name-1',
    );

    expect(sug).not.toBeNull();
    expect(sug?.SheetID).toBe('Revenue');
    expect(sug?.Range).toBe('B2');
  });

  it('normalizes and round-trips Media beat-slot, narration-line, and image-prompt suggestions', () => {
    // 1. Video beat-slot suggestion
    const slotSug = NormalizeMediaSuggestion(
      {
        SuggestionID: 'media-slot-1',
        Domain: 'media',
        Anchor: {
          domain: 'media',
          mediaKind: 'video',
          mediaTargetKind: 'beat-slot',
          beatId: 'beat-2',
          slotKey: 'headline',
        },
        OriginalSlice: 'Q3 Growth',
        ProposedReplacement: 'ICF Q3 Civic Transit Ridership +18%',
        Rationale: 'Cite exact verified metric from ICF dataset',
        AuthorName: 'Claire Dubois',
        AuthorUserID: 'user-claire',
        IsAgent: false,
        CreatedAt: '2026-10-06T09:00:00.000Z',
        Status: 'Pending',
      },
      'media-slot-1',
    );
    expect(slotSug).not.toBeNull();
    expect(slotSug?.TargetKind).toBe('beat-slot');
    expect(slotSug?.BeatID).toBe('beat-2');
    expect(slotSug?.SlotKey).toBe('headline');
    expect(slotSug?.ProposedValue).toBe('ICF Q3 Civic Transit Ridership +18%');

    const canonicalSlot = BuildCanonicalMediaSuggestionRecord(slotSug!, 'art-media-1');
    expect(canonicalSlot.Domain).toBe('media');
    expect(canonicalSlot.Anchor.slotKey).toBe('headline');
    expect(NormalizeMediaSuggestion(canonicalSlot)).toEqual(slotSug);

    // 2. Audio/Video narration-line suggestion with tick offsets
    const lineSug = NormalizeMediaSuggestion(
      {
        SuggestionID: 'media-line-1',
        Domain: 'media',
        Anchor: {
          domain: 'media',
          mediaKind: 'audio',
          beatId: 'beat-4',
          lineId: 'line-4',
          startOffsetTicks: 1_000,
          endOffsetTicks: 4_500,
        },
        OriginalSlice: 'Next quarter prioritizes feeder corridors.',
        ProposedReplacement: 'Next quarter prioritizes electrified feeder corridors across 14 cities.',
        Rationale: 'Align phrasing with ICF Board brief',
        AuthorName: 'Media Producer Agent',
        IsAgent: true,
        CreatedAt: '2026-10-06T09:10:00.000Z',
        Status: 'Pending',
      },
      'media-line-1',
    );
    expect(lineSug).not.toBeNull();
    expect(lineSug?.TargetKind).toBe('narration-line');
    expect(lineSug?.LineID).toBe('line-4');
    expect(lineSug?.StartOffsetTicks).toBe(1_000);
    expect(lineSug?.EndOffsetTicks).toBe(4_500);
    expect(lineSug?.IsAgent).toBe(true);

    // 3. Image-prompt suggestion with normalized region bounds
    const imgSug = NormalizeMediaSuggestion(
      {
        SuggestionID: 'media-img-1',
        Domain: 'media',
        Anchor: {
          domain: 'media',
          mediaKind: 'image',
          iterationId: 'iter-2',
          variantId: 'var-2a',
          regionX: 0.7,
          regionY: 0.75,
          regionWidth: 0.25,
          regionHeight: 0.2,
        },
        OriginalSlice: 'Sunlit stone floor in lower right',
        ProposedReplacement: 'Soften lower-right stone floor shadows for ICF logo legibility',
        Rationale: 'Ensure WCAG AA logo contrast',
        AuthorName: 'Claire Dubois',
        CreatedAt: '2026-10-06T09:15:00.000Z',
        Status: 'Accepted',
      },
      'media-img-1',
    );
    expect(imgSug).not.toBeNull();
    expect(imgSug?.TargetKind).toBe('image-prompt');
    expect(imgSug?.IterationID).toBe('iter-2');
    expect(imgSug?.VariantID).toBe('var-2a');
    expect(imgSug?.RegionX).toBe(0.7);
    expect(imgSug?.Status).toBe('Accepted');

    // Infers 'media' domain from Configuration JSON without misclassifying ProposedValue as spreadsheet
    const configJson = JSON.stringify({
      suggestions: [
        {
          SuggestionID: 'media-inferred-1',
          BeatID: 'beat-1',
          SlotKey: 'subtitle',
          ProposedValue: 'ICF Annual Forum 2026',
          Status: 'Pending',
        },
      ],
    });
    expect(ParseSuggestionsFromConfiguration(configJson, 'media')).toHaveLength(1);
    expect(ParseSuggestionsFromConfiguration(configJson, 'spreadsheet')).toHaveLength(0);
  });

  it('rejects malformed Media suggestions with missing target keys or out-of-bounds anchor coords', () => {
    // beat-slot without slotKey
    expect(
      NormalizeMediaSuggestion({
        SuggestionID: 'bad-slot',
        Domain: 'media',
        Anchor: { domain: 'media', mediaTargetKind: 'beat-slot', beatId: 'beat-1' },
        OriginalSlice: 'a',
        ProposedReplacement: 'b',
        Rationale: '',
        AuthorName: 'Claire Dubois',
        CreatedAt: '2026-10-06T09:00:00.000Z',
        Status: 'Pending',
      }),
    ).toBeNull();

    // image-prompt with regionX + regionWidth > 1
    expect(
      NormalizeMediaSuggestion({
        SuggestionID: 'bad-region',
        Domain: 'media',
        Anchor: {
          domain: 'media',
          mediaTargetKind: 'image-prompt',
          variantId: 'var-1',
          regionX: 0.85,
          regionY: 0.2,
          regionWidth: 0.25,
        },
        OriginalSlice: 'a',
        ProposedReplacement: 'b',
        Rationale: '',
        AuthorName: 'Claire Dubois',
        CreatedAt: '2026-10-06T09:00:00.000Z',
        Status: 'Pending',
      }),
    ).toBeNull();

    // narration-line with endOffsetTicks < startOffsetTicks
    expect(
      NormalizeMediaSuggestion({
        SuggestionID: 'bad-ticks',
        Domain: 'media',
        Anchor: {
          domain: 'media',
          mediaTargetKind: 'narration-line',
          lineId: 'line-1',
          startOffsetTicks: 5_000,
          endOffsetTicks: 1_000,
        },
        OriginalSlice: 'a',
        ProposedReplacement: 'b',
        Rationale: '',
        AuthorName: 'Claire Dubois',
        CreatedAt: '2026-10-06T09:00:00.000Z',
        Status: 'Pending',
      }),
    ).toBeNull();
  });
});
