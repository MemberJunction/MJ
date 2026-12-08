/**
 * @fileoverview Unit tests for Canon D67 Near-Duplicate Concept Finder backed by ClusteringEngine.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { LogError, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    CANON_NEAR_DUPLICATE_SETTING_KEYS,
    FindNearDuplicateConcepts,
    FindNearDuplicateConceptsForGraph,
    MIN_SHARED_TOKEN_SKIP_CONCEPTS,
    ReadCanonNearDuplicateSettings,
} from '../canon/CanonNearDuplicateConceptFinder';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(actual.LogError),
    };
});

describe('CanonNearDuplicateConceptFinder (Slice 7.1 / D67)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('flags groups of near-duplicate concepts using ClusteringEngine and merges NONE', async () => {
        const report = await FindNearDuplicateConcepts(
            'graph-1',
            [
                { ConceptID: 'c1', Name: 'Annual Recurring Revenue', ConceptType: 'Metric', Status: 'Approved', Synonyms: ['ARR'] },
                { ConceptID: 'c2', Name: 'Annual Recurring Revenues', ConceptType: 'Metric', Status: 'Proposed', Synonyms: ['ARR'] },
                { ConceptID: 'c3', Name: 'Sea Otter Quarantine Policy', ConceptType: 'Policy', Status: 'Approved', Synonyms: [] },
                { ConceptID: 'c4', Name: 'Annual Recurring Revenue', ConceptType: 'Metric', Status: 'Rejected', Synonyms: ['ARR'] },
                { ConceptID: 'c5', Name: 'Member Type', ConceptType: 'Term', Status: 'Approved', Synonyms: [] },
                { ConceptID: 'c6', Name: 'Member Status', ConceptType: 'Term', Status: 'Approved', Synonyms: [] },
            ],
            { MinPoints: 2 },
        );

        expect(report.GraphID).toBe('graph-1');
        expect(report.VectorSourceMode).toBe('lexical-hashed-ngrams');
        expect(report.EvaluatedConceptCount).toBe(5); // Rejected concept excluded
        expect(report.PreBlockedToSharedTokens).toBe(false);
        expect(report.SkippedHighFrequencyTokenCount).toBe(0);
        expect(report.CapsHit).toEqual([]);
        expect(report.MergedCount).toBe(0);
        expect(report.Groups.length).toBe(1);
        expect(report.Groups[0].ConceptIDs).toEqual(['c1', 'c2']);
        expect(report.Groups[0].MeanPairwiseSimilarity).toBeGreaterThan(0.65);
        expect(report.Groups[0].SuggestedReviewNote).toContain('no automatic merge');
    });

    it('uses supplied embedding vectors directly when all concepts carry consistent vectors', async () => {
        const report = await FindNearDuplicateConcepts(
            'graph-2',
            [
                { ConceptID: 'e1', Name: 'Churn Rate', Status: 'Approved', Vector: [1, 0.05, 0] },
                { ConceptID: 'e2', Name: 'Customer Attrition Rate', Status: 'Approved', Vector: [0.99, 0.08, 0] },
                { ConceptID: 'e3', Name: 'Biosecurity Protocol', Status: 'Approved', Vector: [0, 0, 1] },
            ],
            { Epsilon: 0.2, MinPoints: 2 },
        );

        expect(report.VectorSourceMode).toBe('embedding');
        expect(report.Parameters.LexicalFeatureDimensions).toBeNull();
        expect(report.MergedCount).toBe(0);
        expect(report.Groups).toHaveLength(1);
        expect(report.Groups[0].ConceptIDs).toEqual(['e1', 'e2']);
    });

    it('Slice 1 moved limits: preserves the 50-concept floor on mid-sized graphs, skips tokens exceeding max(50, floor(n * ratio)), and reports caps', async () => {
        const user = { ID: 'u-1', Name: 'Steward' } as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);

        // Build 60 concepts (> maxDirectDbscanConcepts=4):
        // - 51 concepts share 'common' (> MIN_SHARED_TOKEN_SKIP_CONCEPTS=50), so 'common' is skipped even at ratio 0.25 (floor(60*0.25)=15 -> clamped to 50)
        // - 6 concepts share 'medium' (> floor(60*0.05)=3, yet <= 50), proving the 50-concept floor preserves small/medium buckets
        // - c1 & c2 form a genuine near-duplicate pair whose 'churn' token is preserved when 'common' is skipped
        const concepts = [
            { ID: 'c1', Name: 'Common Churn Rate', ConceptType: 'Metric', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c2', Name: 'Common Churn Rates', ConceptType: 'Metric', Status: 'Approved', Synonyms: '[]', Description: null },
            ...Array.from({ length: 49 }, (_v, idx) => ({
                ID: `c-${idx + 3}`,
                Name: `Common UniqToken${idx + 3} Alpha${idx + 3}`,
                ConceptType: 'Term',
                Status: 'Approved',
                Synonyms: '[]',
                Description: null,
            })),
            ...Array.from({ length: 6 }, (_v, idx) => ({
                ID: `m-${idx + 1}`,
                Name: `Medium SoloWord${idx + 1} Beta${idx + 1}`,
                ConceptType: 'Term',
                Status: 'Approved',
                Synonyms: '[]',
                Description: null,
            })),
            { ID: 'c58', Name: 'Solo Zebra Policy', ConceptType: 'Policy', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c59', Name: 'Isolated Falcon Rule', ConceptType: 'Policy', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c60', Name: 'Singular Glacier Term', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
        ];

        const provider = {
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Applications') {
                    return { Success: true, Results: [{ ID: 'app-kh' }] };
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts, Value: '4' },
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio, Value: '0.05' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: concepts };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const report = await FindNearDuplicateConceptsForGraph('graph-3', user, provider);

        expect(MIN_SHARED_TOKEN_SKIP_CONCEPTS).toBe(50);
        expect(report.Parameters.MaxDirectDbscanConcepts).toBe(4);
        expect(report.Parameters.MaxSharedTokenFrequencyRatio).toBe(0.05);
        expect(report.PreBlockedToSharedTokens).toBe(true);
        expect(report.CapsHit).toContain('maxDirectDbscanConcepts');
        expect(report.CapsHit).toContain('maxSharedTokenFrequencyRatio');
        expect(report.SkippedHighFrequencyTokenCount).toBeGreaterThanOrEqual(1);
        expect(report.SkippedHighFrequencyTokens).toContain('common');
        expect(report.SkippedHighFrequencyTokens).not.toContain('medium');
        expect(report.PreBlockedCandidateCount).toBeLessThan(concepts.length);
        // Slice 3: EvaluatedConceptCount reports the count after filtering (including pre-blocking)
        expect(report.EvaluatedConceptCount).toBe(report.PreBlockedCandidateCount);
        // Skipping ubiquitous 'common' still preserves the legitimate 'churn' near-duplicate pair
        expect(report.Groups.some((g) => g.ConceptIDs.includes('c1') && g.ConceptIDs.includes('c2'))).toBe(true);
    });

    it('clamps code overrides downward only against Knowledge Hub settings and never allows raising caps (Finding 1263)', async () => {
        const user = { ID: 'u-1', Name: 'Steward' } as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);

        const concepts = [
            { ConceptID: 'c1', Name: 'Churn Rate', ConceptType: 'Metric', Status: 'Approved' as const, Synonyms: ['Retention'] },
            { ConceptID: 'c2', Name: 'Churn Rates', ConceptType: 'Metric', Status: 'Approved' as const, Synonyms: ['Retention'] },
            { ConceptID: 'c3', Name: 'Alpha Policy', ConceptType: 'Policy', Status: 'Approved' as const, Synonyms: [] },
            { ConceptID: 'c4', Name: 'Beta Policy', ConceptType: 'Policy', Status: 'Approved' as const, Synonyms: [] },
            { ConceptID: 'c5', Name: 'Gamma Policy', ConceptType: 'Policy', Status: 'Approved' as const, Synonyms: [] },
        ];

        const provider = {
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Applications') {
                    return { Success: true, Results: [{ ID: 'app-kh' }] };
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts, Value: '4' },
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio, Value: '0.10' },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: concepts.map((c) => ({
                            ID: c.ConceptID,
                            Name: c.Name,
                            ConceptType: c.ConceptType,
                            Status: c.Status,
                            Synonyms: JSON.stringify(c.Synonyms),
                            Description: null,
                        })),
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        // Attempt to raise overrides above configured settings (4 / 0.10) -> clamped back down to settings
        const raisedAttempt = await FindNearDuplicateConcepts('graph-raise', concepts, {
            Provider: provider,
            ContextUser: user,
            MaxDirectDbscanConcepts: 9999,
            MaxSharedTokenFrequencyRatio: 0.9,
        });
        expect(raisedAttempt.Parameters.MaxDirectDbscanConcepts).toBe(4);
        expect(raisedAttempt.Parameters.MaxSharedTokenFrequencyRatio).toBe(0.1);
        expect(raisedAttempt.PreBlockedToSharedTokens).toBe(true);

        const graphRaisedAttempt = await FindNearDuplicateConceptsForGraph('graph-raise', user, provider, {
            MaxDirectDbscanConcepts: 500,
            MaxSharedTokenFrequencyRatio: 0.8,
        });
        expect(graphRaisedAttempt.Parameters.MaxDirectDbscanConcepts).toBe(4);
        expect(graphRaisedAttempt.Parameters.MaxSharedTokenFrequencyRatio).toBe(0.1);

        // Lowering overrides below configured settings is permitted
        const lowered = await FindNearDuplicateConceptsForGraph('graph-lower', user, provider, {
            MaxDirectDbscanConcepts: 2,
            MaxSharedTokenFrequencyRatio: 0.02,
        });
        expect(lowered.Parameters.MaxDirectDbscanConcepts).toBe(2);
        expect(lowered.Parameters.MaxSharedTokenFrequencyRatio).toBe(0.02);
    });

    it('deduplicates invalid-value error logs per (key, rawValue) in ReadCanonNearDuplicateSettings (Finding 1267)', async () => {
        const user = { ID: 'u-1', Name: 'Steward' } as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
        vi.mocked(LogError).mockClear();

        const provider = {
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Applications') {
                    return { Success: true, Results: [{ ID: 'app-kh' }] };
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxDirectDbscanConcepts, Value: 'invalid-int-1267' },
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio, Value: '2.5-invalid-1267' },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const first = await ReadCanonNearDuplicateSettings(user, provider);
        const second = await ReadCanonNearDuplicateSettings(user, provider);

        expect(first.MaxDirectDbscanConcepts).toBe(1000);
        expect(first.MaxSharedTokenFrequencyRatio).toBe(0.05);
        expect(second.MaxDirectDbscanConcepts).toBe(1000);
        expect(second.MaxSharedTokenFrequencyRatio).toBe(0.05);
        expect(vi.mocked(LogError)).toHaveBeenCalledTimes(2);
    });

    it('loads stored concept embedding vectors from MJ: Entity Record Documents when indexed and falls back to lexical matching otherwise (D64)', async () => {
        const user = { ID: 'u-1', Name: 'Steward' } as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);

        const c1 = '11111111-1111-4111-8111-111111111111';
        const c2 = '22222222-2222-4222-8222-222222222222';
        const c3 = '33333333-3333-4333-8333-333333333333';
        const entityDocId = '44444444-4444-4444-8444-444444444444';
        const vectorIndexId = '55555555-5555-4555-8555-555555555555';

        const provider = {
            EntityByName: (name: string) => ({ ID: `ent-${name}`, Name: name }),
        } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Applications') {
                    return { Success: true, Results: [{ ID: 'app-kh' }] };
                }
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [{ Name: 'canon.embedding.vectorIndexId', Value: vectorIndexId }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            // Distinct wording so lexical matching would NOT group c1 & c2, proving embedding vectors drove the cluster
                            { ID: c1, Name: 'Churn Rate', ConceptType: 'Metric', Status: 'Approved', Synonyms: '[]', Description: null },
                            { ID: c2, Name: 'Customer Attrition Percentage', ConceptType: 'Metric', Status: 'Approved', Synonyms: '[]', Description: null },
                            { ID: c3, Name: 'Biosecurity Quarantine Policy', ConceptType: 'Policy', Status: 'Approved', Synonyms: '[]', Description: null },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Entity Documents') {
                    return {
                        Success: true,
                        Results: [{ ID: entityDocId, VectorIndexID: vectorIndexId }],
                    };
                }
                if (params.EntityName === 'MJ: Entity Record Documents') {
                    return {
                        Success: true,
                        Results: [
                            { RecordID: c1, VectorBinary: null, VectorJSON: JSON.stringify([1, 0.04, 0]) },
                            { RecordID: `ID|${c2}`, VectorBinary: null, VectorJSON: JSON.stringify([0.99, 0.06, 0]) },
                            { RecordID: c3, VectorBinary: null, VectorJSON: JSON.stringify([0, 0, 1]) },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const report = await FindNearDuplicateConceptsForGraph('graph-embed', user, provider, { Epsilon: 0.2, MinPoints: 2 });
        expect(report.VectorSourceMode).toBe('embedding');
        expect(report.Parameters.LexicalFeatureDimensions).toBeNull();
        expect(report.EvaluatedConceptCount).toBe(3);
        expect(report.Groups).toHaveLength(1);
        expect(report.Groups[0].ConceptIDs).toEqual([c1, c2]);
        expect(report.MergedCount).toBe(0);
    });
});
