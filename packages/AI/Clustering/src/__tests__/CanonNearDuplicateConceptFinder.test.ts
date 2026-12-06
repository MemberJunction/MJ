/**
 * @fileoverview Unit tests for Canon D67 Near-Duplicate Concept Finder backed by ClusteringEngine.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    CANON_NEAR_DUPLICATE_SETTING_KEYS,
    FindNearDuplicateConcepts,
    FindNearDuplicateConceptsForGraph,
} from '../canon/CanonNearDuplicateConceptFinder';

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

    it('Slice 1 moved limits: reads maxDirectDbscanConcepts and maxSharedTokenFrequencyRatio from settings and reports when stopped/skipped at each limit', async () => {
        const user = { ID: 'u-1', Name: 'Steward' } as UserInfo;
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);

        const concepts = [
            { ID: 'c1', Name: 'Common Churn Rate', ConceptType: 'Metric', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c2', Name: 'Common Churn Rates', ConceptType: 'Metric', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c3', Name: 'Common Alpha Widget', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c4', Name: 'Common Beta Invoice', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c5', Name: 'Common Gamma Ledger', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c6', Name: 'Common Delta Quota', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c7', Name: 'Unique Northwind Item', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c8', Name: 'Unique Southwind Item', ConceptType: 'Term', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c9', Name: 'Distinct Zebra Policy', ConceptType: 'Policy', Status: 'Approved', Synonyms: '[]', Description: null },
            { ID: 'c10', Name: 'Distinct Falcon Rule', ConceptType: 'Policy', Status: 'Approved', Synonyms: '[]', Description: null },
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
                            { Name: CANON_NEAR_DUPLICATE_SETTING_KEYS.MaxSharedTokenFrequencyRatio, Value: '0.25' },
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

        expect(report.Parameters.MaxDirectDbscanConcepts).toBe(4);
        expect(report.Parameters.MaxSharedTokenFrequencyRatio).toBe(0.25);
        expect(report.PreBlockedToSharedTokens).toBe(true);
        expect(report.CapsHit).toContain('maxDirectDbscanConcepts');
        expect(report.CapsHit).toContain('maxSharedTokenFrequencyRatio');
        expect(report.SkippedHighFrequencyTokenCount).toBeGreaterThanOrEqual(1);
        expect(report.SkippedHighFrequencyTokens).toContain('common');
        expect(report.PreBlockedCandidateCount).toBeLessThan(concepts.length);
        // Skipping ubiquitous 'common' still preserves the legitimate 'churn' near-duplicate pair
        expect(report.Groups.some((g) => g.ConceptIDs.includes('c1') && g.ConceptIDs.includes('c2'))).toBe(true);
    });
});
