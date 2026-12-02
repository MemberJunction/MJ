/**
 * Tests for D44 CoverageScore computation and CanonGraphEngine semantic concept resolution:
 * - Visible semantic match → CoverageScore in (0, 1]
 * - Ambiguous semantic match → CoverageScore weighted by ambiguousWeight
 * - Hidden-only hits (caller or AudienceReaders) → NoMatch, CoverageScore = 0, zero leakage
 * - One visible + one hidden tied hit → Matched (hidden hit dropped before classification)
 * - No-match → CoverageScore = 0
 * - Multi-term ComputeTermCoverageScore
 * - Unconfigured or failing semantic provider → fails closed with UnavailableReason, CoverageScore = 0,
 *   and ZERO lexical word-matching fallback even when exact concept name matches
 * - Lexical ResolveConcepts leaves CoverageScore undefined
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    type ConceptMatch,
    type ConceptResolution,
} from '../engines/CanonGraphEngine';
import {
    ComputeConceptCoverageScore,
    ComputeTermCoverageScore,
    type ISemanticConceptSearchProvider,
    type SemanticConceptSearchResult,
} from '../graph/CanonSemanticSearch';
import { GraphEngine } from '../graph/GraphEngine';
import { LoadGraphEdgeProviders } from '../graph';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    type FakeRow,
} from './graph/graphTestFixtures';

const analyst = MakeUser('u-analyst', ['Analyst']);
const auditor = MakeUser('u-auditor', ['Auditor']);
const provider = new FakeGraphProvider();

async function setup(extra: Record<string, FakeRow[]> = {}, user: UserInfo = analyst): Promise<void> {
    const rows = CanonMetadataRows();
    provider.Reset({
        ...rows,
        ...extra,
        'MJ: Graph Concepts': [...rows['MJ: Graph Concepts'], ...(extra['MJ: Graph Concepts'] ?? [])],
    });
    await GraphEngine.Instance.Config(true, user, provider);
}

function makeConceptMatch(id: string, label: string, score: number, kind: ConceptMatch['Kind'] = 'Semantic'): ConceptMatch {
    return {
        Node: {
            Key: `k-${id}`,
            EntityName: 'MJ: Graph Concepts',
            RecordID: id,
            Label: label,
            Icon: null,
            Description: null,
        },
        Score: score,
        Kind: kind,
    };
}

describe('D44 CoverageScore — pure helpers', () => {
    it('returns topScore clamped to [0, 1] for Matched resolution', () => {
        const res: ConceptResolution = {
            Status: 'Matched',
            Matches: [makeConceptMatch('c1', 'Open AR', 0.87)],
            Candidates: [],
        };
        expect(ComputeConceptCoverageScore(res)).toBeCloseTo(0.87, 6);

        const clampedHigh: ConceptResolution = {
            Status: 'Matched',
            Matches: [makeConceptMatch('c1', 'Open AR', 1.25)],
            Candidates: [],
        };
        expect(ComputeConceptCoverageScore(clampedHigh)).toBe(1);

        const clampedLow: ConceptResolution = {
            Status: 'Matched',
            Matches: [makeConceptMatch('c1', 'Open AR', -0.2)],
            Candidates: [],
        };
        expect(ComputeConceptCoverageScore(clampedLow)).toBe(0);
    });

    it('applies default (0.5) and custom ambiguousWeight for Ambiguous resolution', () => {
        const res: ConceptResolution = {
            Status: 'Ambiguous',
            Matches: [makeConceptMatch('c1', 'Open AR', 0.8), makeConceptMatch('c2', 'Open Orders', 0.78)],
            Candidates: [makeConceptMatch('c1', 'Open AR', 0.8), makeConceptMatch('c2', 'Open Orders', 0.78)],
        };
        expect(ComputeConceptCoverageScore(res)).toBeCloseTo(0.4, 6);
        expect(ComputeConceptCoverageScore(res, 0.25)).toBeCloseTo(0.2, 6);
        expect(ComputeConceptCoverageScore(res, 0)).toBe(0);
    });

    it('returns 0 for NoMatch or empty Matches', () => {
        expect(ComputeConceptCoverageScore({ Status: 'NoMatch', Matches: [], Candidates: [] })).toBe(0);
        expect(ComputeConceptCoverageScore({ Status: 'Matched', Matches: [], Candidates: [] })).toBe(0);
    });

    it('computes arithmetic mean across multiple terms via ComputeTermCoverageScore', () => {
        expect(ComputeTermCoverageScore([])).toBe(0);

        const matched: ConceptResolution = {
            Status: 'Matched',
            Matches: [makeConceptMatch('c1', 'Open AR', 0.9)],
            Candidates: [],
        };
        const ambiguous: ConceptResolution = {
            Status: 'Ambiguous',
            Matches: [makeConceptMatch('c2', 'Dues', 0.8), makeConceptMatch('c3', 'Fees', 0.78)],
            Candidates: [makeConceptMatch('c2', 'Dues', 0.8), makeConceptMatch('c3', 'Fees', 0.78)],
        };
        const noMatch: ConceptResolution = {
            Status: 'NoMatch',
            Matches: [],
            Candidates: [],
        };

        // (0.9 + 0.8 * 0.5 + 0) / 3 = 1.3 / 3
        expect(ComputeTermCoverageScore([matched, ambiguous, noMatch])).toBeCloseTo(1.3 / 3, 6);
        // Custom weight 0.25 → (0.9 + 0.8 * 0.25 + 0) / 3 = 1.1 / 3
        expect(ComputeTermCoverageScore([matched, ambiguous, noMatch], 0.25)).toBeCloseTo(1.1 / 3, 6);
    });
});

describe('CanonGraphEngine.ResolveConceptsSemantic & D44 zero-leak', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        CanonGraphEngine.RegisterSemanticSearchProvider(null);
        await setup();
    });

    afterEach(() => {
        CanonGraphEngine.RegisterSemanticSearchProvider(null);
    });

    it('registers and retrieves the semantic provider via both static and instance accessors', () => {
        const fakeProvider: ISemanticConceptSearchProvider = {
            SearchConcepts: vi.fn().mockResolvedValue({ Ok: true, Hits: [] }),
        };
        expect(CanonGraphEngine.GetSemanticSearchProvider()).toBeNull();
        expect(CanonGraphEngine.Instance.GetSemanticSearchProvider()).toBeNull();

        CanonGraphEngine.Instance.RegisterSemanticSearchProvider(fakeProvider);
        expect(CanonGraphEngine.GetSemanticSearchProvider()).toBe(fakeProvider);
        expect(CanonGraphEngine.Instance.GetSemanticSearchProvider()).toBe(fakeProvider);

        CanonGraphEngine.RegisterSemanticSearchProvider(null);
        expect(CanonGraphEngine.GetSemanticSearchProvider()).toBeNull();
    });

    it('resolves a visible semantic match with Kind="Semantic" and CoverageScore in (0, 1]', async () => {
        const searchMock = vi.fn().mockResolvedValue({
            Ok: true,
            Hits: [{ ConceptID: IDS.ConceptOpenAr, GraphID: IDS.GraphCanon, Score: 0.91 }],
        } satisfies SemanticConceptSearchResult);
        CanonGraphEngine.RegisterSemanticSearchProvider({ SearchConcepts: searchMock });

        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'uncollected customer balances',
            analyst,
            provider,
        );

        expect(searchMock).toHaveBeenCalledTimes(1);
        expect(resolution.Status).toBe('Matched');
        expect(resolution.Matches).toHaveLength(1);
        expect(resolution.Matches[0].Kind).toBe('Semantic');
        expect(resolution.Matches[0].Node.RecordID).toBe(IDS.ConceptOpenAr);
        expect(resolution.Matches[0].GraphName).toBe('MJ Canon');
        expect(resolution.CoverageScore).toBeCloseTo(0.91, 6);
        expect(resolution.UnavailableReason).toBeUndefined();
    });

    it('classifies closely-scored visible semantic hits as Ambiguous and weights CoverageScore', async () => {
        const secondConceptId = '77777777-7777-4777-8777-777777777791';
        const baseConcept = CanonMetadataRows()['MJ: Graph Concepts'][0];
        await setup({
            'MJ: Graph Concepts': [
                { ...baseConcept, ID: secondConceptId, Name: 'Overdue Receivables', Status: 'Approved' },
            ],
        });

        CanonGraphEngine.RegisterSemanticSearchProvider({
            SearchConcepts: vi.fn().mockResolvedValue({
                Ok: true,
                Hits: [
                    { ConceptID: IDS.ConceptOpenAr, GraphID: IDS.GraphCanon, Score: 0.84 },
                    { ConceptID: secondConceptId, GraphID: IDS.GraphCanon, Score: 0.82 },
                ],
            }),
        });

        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'late payments',
            analyst,
            provider,
            { AmbiguousWeight: 0.5 },
        );

        expect(resolution.Status).toBe('Ambiguous');
        expect(resolution.Candidates).toHaveLength(2);
        expect(resolution.CoverageScore).toBeCloseTo(0.42, 6);
    });

    it('returns NoMatch and CoverageScore = 0 when all semantic hits are hidden from caller or AudienceReaders (D44 zero-leak)', async () => {
        provider.HiddenFor[analyst.ID] = [`MJ: Graph Concepts|${IDS.ConceptHidden}`];
        CanonGraphEngine.RegisterSemanticSearchProvider({
            SearchConcepts: vi.fn().mockResolvedValue({
                Ok: true,
                Hits: [{ ConceptID: IDS.ConceptHidden, GraphID: IDS.GraphCanon, Score: 0.96 }],
            }),
        });

        const callerHidden = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'executive compensation pool',
            analyst,
            provider,
        );
        expect(callerHidden.Status).toBe('NoMatch');
        expect(callerHidden.Matches).toEqual([]);
        expect(callerHidden.Candidates).toEqual([]);
        expect(callerHidden.CoverageScore).toBe(0);

        // Now visible to caller, but hidden from an audience reader
        provider.HiddenFor[analyst.ID] = [];
        provider.HiddenFor[auditor.ID] = [`MJ: Graph Concepts|${IDS.ConceptHidden}`];

        const audienceHidden = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'executive compensation pool',
            analyst,
            provider,
            { AudienceReaders: [auditor] },
        );
        expect(audienceHidden.Status).toBe('NoMatch');
        expect(audienceHidden.Matches).toEqual([]);
        expect(audienceHidden.Candidates).toEqual([]);
        expect(audienceHidden.CoverageScore).toBe(0);
    });

    it('filters hidden hits BEFORE classification so a hidden tied hit never makes a visible match Ambiguous', async () => {
        provider.HiddenFor[analyst.ID] = [`MJ: Graph Concepts|${IDS.ConceptHidden}`];
        CanonGraphEngine.RegisterSemanticSearchProvider({
            SearchConcepts: vi.fn().mockResolvedValue({
                Ok: true,
                Hits: [
                    { ConceptID: IDS.ConceptHidden, GraphID: IDS.GraphCanon, Score: 0.90 },
                    { ConceptID: IDS.ConceptOpenAr, GraphID: IDS.GraphCanon, Score: 0.88 },
                ],
            }),
        });

        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'open balances',
            analyst,
            provider,
        );

        expect(resolution.Status).toBe('Matched');
        expect(resolution.Candidates).toEqual([]);
        expect(resolution.Matches).toHaveLength(1);
        expect(resolution.Matches[0].Node.RecordID).toBe(IDS.ConceptOpenAr);
        expect(resolution.CoverageScore).toBeCloseTo(0.88, 6);
    });

    it('returns NoMatch with CoverageScore = 0 when provider returns zero hits', async () => {
        CanonGraphEngine.RegisterSemanticSearchProvider({
            SearchConcepts: vi.fn().mockResolvedValue({ Ok: true, Hits: [] }),
        });

        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'totally unrelated topic',
            analyst,
            provider,
        );

        expect(resolution.Status).toBe('NoMatch');
        expect(resolution.Matches).toEqual([]);
        expect(resolution.CoverageScore).toBe(0);
        expect(resolution.UnavailableReason).toBeUndefined();
    });

    it('fails closed with UnavailableReason and CoverageScore = 0 without lexical fallback when no provider is registered', async () => {
        // Note: "Open AR" is an EXACT lexical match in the graph — semantic path MUST NOT fall back to lexical!
        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'Open AR',
            analyst,
            provider,
        );

        expect(resolution.Status).toBe('NoMatch');
        expect(resolution.Matches).toEqual([]);
        expect(resolution.CoverageScore).toBe(0);
        expect(resolution.UnavailableReason).toBeTruthy();
    });

    it('Finding 346: reuses QueryVector across progressive widening retries and reports CeilingReached when 2,000 cap truncates hits', async () => {
        const seenQueryVectors: Array<readonly number[] | undefined> = [];
        const cachedConcepts = GraphEngine.Instance.Concepts;
        const originalConcepts = [...cachedConcepts];
        // Inject 2,100 expired concepts in GraphCanon so desiredBudget (2100 + topK) exceeds MAX_OVERFETCH_TOP_K (2000)
        for (let i = 0; i < 2100; i++) {
            cachedConcepts.push({
                ID: `expired-${i}`,
                GraphID: IDS.GraphCanon,
                EffectiveFrom: '2020-01-01T00:00:00Z',
                EffectiveTo: '2020-12-31T00:00:00Z',
            } as unknown as (typeof cachedConcepts)[number]);
        }
        try {
            const vec = [0.1, 0.2, 0.3];
            const searchFn = vi.fn().mockImplementation(async (params: { TopK: number; QueryVector?: readonly number[] }) => {
                seenQueryVectors.push(params.QueryVector);
                // Return TopK expired hits so the widening loop retries until hitting the 2,000 cap
                const hits = Array.from({ length: params.TopK }, (_, i) => ({
                    ConceptID: `expired-${i}`,
                    GraphID: IDS.GraphCanon,
                    Score: 0.9,
                }));
                return { Ok: true, Hits: hits, QueryVector: vec };
            });
            CanonGraphEngine.RegisterSemanticSearchProvider({ SearchConcepts: searchFn });

            const res = await CanonGraphEngine.Instance.ResolveConceptsSemantic('expired term', analyst, provider, {
                TopK: 5,
                AsOfDate: '2025-06-01',
            });
            expect(res.Status).toBe('NoMatch');
            expect(res.CeilingReached).toBe(true);
            expect(searchFn.mock.calls.length).toBeGreaterThan(1);
            expect(seenQueryVectors[0]).toBeUndefined();
            for (const reused of seenQueryVectors.slice(1)) {
                expect(reused).toEqual(vec);
            }
        } finally {
            cachedConcepts.length = 0;
            cachedConcepts.push(...originalConcepts);
        }
    });

    it('propagates UnavailableReason and returns NoMatch + CoverageScore = 0 without lexical fallback when provider returns Ok: false', async () => {
        CanonGraphEngine.RegisterSemanticSearchProvider({
            SearchConcepts: vi.fn().mockResolvedValue({
                Ok: false,
                Hits: [],
                UnavailableReason: 'Canon embedding vector index is not configured in Knowledge Hub settings.',
            }),
        });

        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'Open AR',
            analyst,
            provider,
        );

        expect(resolution.Status).toBe('NoMatch');
        expect(resolution.Matches).toEqual([]);
        expect(resolution.CoverageScore).toBe(0);
        expect(resolution.UnavailableReason).toBe('Canon embedding vector index is not configured in Knowledge Hub settings.');
    });

    it('fails closed cleanly without lexical fallback when semantic provider throws', async () => {
        CanonGraphEngine.RegisterSemanticSearchProvider({
            SearchConcepts: vi.fn().mockRejectedValue(new Error('vector store unreachable')),
        });

        const resolution = await CanonGraphEngine.Instance.ResolveConceptsSemantic(
            'Open AR',
            analyst,
            provider,
        );

        expect(resolution.Status).toBe('NoMatch');
        expect(resolution.Matches).toEqual([]);
        expect(resolution.CoverageScore).toBe(0);
        expect(resolution.UnavailableReason).toContain('vector store unreachable');
    });

    it('leaves CoverageScore undefined on lexical ResolveConcepts (Wave 1 compatibility)', async () => {
        const lexical = await CanonGraphEngine.Instance.ResolveConcepts('Open AR', analyst, { Provider: provider });
        expect(lexical.Status).toBe('Matched');
        expect(lexical.Matches[0].Kind).toBe('Exact');
        expect(lexical.CoverageScore).toBeUndefined();
    });
});
