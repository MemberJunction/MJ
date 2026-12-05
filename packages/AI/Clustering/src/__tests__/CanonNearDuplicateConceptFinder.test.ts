/**
 * @fileoverview Unit tests for Canon D67 Near-Duplicate Concept Finder backed by ClusteringEngine.
 */

import { describe, expect, it } from 'vitest';
import { FindNearDuplicateConcepts } from '../canon/CanonNearDuplicateConceptFinder';

describe('CanonNearDuplicateConceptFinder (Slice 7.1 / D67)', () => {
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
});
