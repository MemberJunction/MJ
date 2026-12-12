import { describe, it, expect } from 'vitest';
import { UUIDMap } from '@memberjunction/global';
import {
    BuildEvidenceHighlight,
    EVIDENCE_HIGHLIGHT_CONTEXT_CHARS,
    ParseStoredEdgeEvidence,
    type StoredEdgeEvidence,
} from '../canon/CanonEvidenceHighlight';
import { BuildChunkHighlights } from '../canon/CanonProposalEvidenceHydrator';
import { BuildCanonReviewBrief, RenderCanonReviewBriefMarkdown } from '../canon/CanonReviewBriefBuilder';

const CHUNK_TEXT =
    'Renewals are processed monthly. Members may renew up to 60 days after their expiry date without a late fee. ' +
    'After that, a reinstatement fee applies.';
const PASSAGE = 'Members may renew up to 60 days after their expiry date without a late fee.';
const START = CHUNK_TEXT.indexOf(PASSAGE);

function storedEvidence(overrides: Partial<StoredEdgeEvidence> = {}): StoredEdgeEvidence {
    return { Status: 'Exact', Quote: PASSAGE, SourceText: PASSAGE, StartOffset: START, EndOffset: START + PASSAGE.length, ...overrides };
}

describe('ParseStoredEdgeEvidence', () => {
    it('reads located evidence from edge Attributes', () => {
        const parsed = ParseStoredEdgeEvidence(JSON.stringify({ Evidence: storedEvidence() }));
        expect(parsed?.SourceText).toBe(PASSAGE);
        expect(parsed?.StartOffset).toBe(START);
    });

    it('ignores evidence that was not located, and malformed or missing attributes', () => {
        expect(ParseStoredEdgeEvidence(JSON.stringify({ Evidence: { Status: 'NotFound', Quote: 'x', SourceText: null } }))).toBeNull();
        expect(ParseStoredEdgeEvidence(JSON.stringify({ Evidence: { Status: 'Exact', SourceText: '' } }))).toBeNull();
        expect(ParseStoredEdgeEvidence(JSON.stringify({ Other: 1 }))).toBeNull();
        expect(ParseStoredEdgeEvidence('not json')).toBeNull();
        expect(ParseStoredEdgeEvidence(null)).toBeNull();
    });
});

describe('BuildEvidenceHighlight', () => {
    it('splits the chunk into context, match and context using the stored offsets', () => {
        const highlight = BuildEvidenceHighlight(CHUNK_TEXT, storedEvidence());
        expect(highlight?.Match).toBe(PASSAGE);
        expect(highlight?.Before).toBe('Renewals are processed monthly. ');
        expect(highlight?.After).toBe(' After that, a reinstatement fee applies.');
    });

    it('searches for the passage when the stored offsets no longer point at it', () => {
        const highlight = BuildEvidenceHighlight(CHUNK_TEXT, storedEvidence({ StartOffset: 0, EndOffset: 10 }));
        expect(highlight?.Match).toBe(PASSAGE);
    });

    it('shows no highlight when the passage is no longer in the chunk text', () => {
        expect(BuildEvidenceHighlight('The chunk was re-segmented.', storedEvidence())).toBeNull();
        expect(BuildEvidenceHighlight(null, storedEvidence())).toBeNull();
    });

    it('limits context and marks it with ellipses when the chunk is longer', () => {
        const padding = 'x'.repeat(EVIDENCE_HIGHLIGHT_CONTEXT_CHARS * 2);
        const text = `${padding}${PASSAGE}${padding}`;
        const highlight = BuildEvidenceHighlight(text, storedEvidence({ StartOffset: null, EndOffset: null }));
        expect(highlight?.Before.startsWith('…')).toBe(true);
        expect(highlight?.After.endsWith('…')).toBe(true);
        expect(highlight?.Before.length).toBe(EVIDENCE_HIGHLIGHT_CONTEXT_CHARS + 1);
    });
});

describe('BuildChunkHighlights', () => {
    it('puts evidence from a chunk-targeted edge on that chunk only', () => {
        const chunks = new UUIDMap<string>([
            ['11111111-1111-4111-8111-111111111111', CHUNK_TEXT],
            ['22222222-2222-4222-8222-222222222222', CHUNK_TEXT],
        ]);
        const highlights = BuildChunkHighlights(chunks, [
            { TargetChunkID: '22222222-2222-4222-8222-222222222222', Evidence: storedEvidence() },
        ]);
        expect(highlights.Has('11111111-1111-4111-8111-111111111111')).toBe(false);
        expect(highlights.Get('22222222-2222-4222-8222-222222222222')?.Match).toBe(PASSAGE);
    });

    it('puts evidence from a concept-to-concept edge on the cited chunk that contains its passage', () => {
        const chunks = new UUIDMap<string>([
            ['11111111-1111-4111-8111-111111111111', 'Unrelated text about committees.'],
            ['22222222-2222-4222-8222-222222222222', CHUNK_TEXT],
        ]);
        const highlights = BuildChunkHighlights(chunks, [{ TargetChunkID: null, Evidence: storedEvidence({ StartOffset: null, EndOffset: null }) }]);
        expect(highlights.Size).toBe(1);
        expect(highlights.Get('22222222-2222-4222-8222-222222222222')?.Match).toBe(PASSAGE);
    });
});

describe('RenderCanonReviewBriefMarkdown with an evidence highlight', () => {
    it('renders the passage with the quote in bold instead of the chunk opening', () => {
        const brief = BuildCanonReviewBrief({
            ProposalID: 'p-1',
            ProposalType: 'Create Graph Edge',
            Title: 'SourcedFrom',
            Claim: 'Renewal Grace Period is sourced from the bylaws chunk',
            TargetSummary: 'Renewal Grace Period',
            EvidenceLinks: [
                {
                    SourceEntityName: 'MJ: Content Item Chunks',
                    SourceRecordID: 'chunk-1',
                    Label: 'Chunk',
                    AuthorityTier: null,
                    Excerpt: 'Renewals are processed monthly.',
                    Highlight: BuildEvidenceHighlight(CHUNK_TEXT, storedEvidence()),
                },
            ],
            Dependents: [],
            Recommendation: null,
            ForceHideRecommendation: true,
        });
        const markdown = RenderCanonReviewBriefMarkdown(brief);
        expect(markdown).toContain(`**${PASSAGE}**`);
        expect(markdown).toContain('evidence exact match');
        expect(brief.EvidenceLinks[0].Highlight?.Match).toBe(PASSAGE);
    });
});
