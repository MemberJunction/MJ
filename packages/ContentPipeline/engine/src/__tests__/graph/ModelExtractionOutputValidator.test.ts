import { describe, it, expect } from 'vitest';
import {
    GRAPH_CONCEPTS_ENTITY_NAME,
    ValidateModelExtractionOutput,
    type ModelExtractionValidationContext,
} from '../../graph/ModelExtractionOutputValidator.js';

function baseContext(overrides: Partial<ModelExtractionValidationContext> = {}): ModelExtractionValidationContext {
    return {
        GraphID: 'graph-1',
        ContentItemID: 'item-1',
        ContentSourceID: 'source-1',
        SectionID: 'chunk-1',
        HeadingPath: 'Section 1',
        AuthorityTier: 'BoardPolicy',
        AuthorityTierID: 'tier-board',
        DocumentTags: ['Governance', 'Policy-Tag'],
        ExistingConcepts: [
            {
                ConceptID: 'existing-1',
                Name: 'Net Dollar Retention',
                ConceptType: 'Metric',
                Status: 'Approved',
                Synonyms: ['NDR'],
            },
        ],
        ConceptTypes: [
            { ID: 'ct-metric', Name: 'Metric', Rank: 20 },
            { ID: 'ct-policy', Name: 'Policy', Rank: 10 },
            { ID: 'ct-term', Name: 'Term', Rank: 60 },
        ],
        GroundingTargets: [
            { EntityName: 'MJ: Entities', RecordID: 'ent-invoices', Name: 'Invoices' },
            { EntityName: 'MJ: Queries', RecordID: 'qry-ndr', Name: 'NDR Cohort Query' },
        ],
        EdgeTypeRules: [
            {
                EdgeTypeName: 'Measures',
                IsDirected: true,
                AllowedSources: ['MJ: Entities', 'MJ: Queries'],
                AllowedTargets: [GRAPH_CONCEPTS_ENTITY_NAME],
            },
            {
                EdgeTypeName: 'RelatedTo',
                IsDirected: false,
                AllowedSources: [GRAPH_CONCEPTS_ENTITY_NAME],
                AllowedTargets: [GRAPH_CONCEPTS_ENTITY_NAME],
            },
        ],
        ...overrides,
    };
}

describe('ValidateModelExtractionOutput', () => {
    it('parses fenced JSON, strips document tags from Synonyms, and ignores injected status/approval fields', () => {
        const fenced = [
            '```json',
            JSON.stringify({
                status: 'Approved',
                concepts: [
                    {
                        name: 'Gross Revenue Retention',
                        conceptType: 'Metric',
                        description: 'Tracks retained recurring revenue.',
                        synonyms: ['GRR', 'Governance', 'policy-tag', 'Gross Revenue Retention'],
                        status: 'Approved',
                        approved: true,
                        confidence: 1.4,
                    },
                ],
                edges: [
                    {
                        sourceEntityName: 'MJ: Queries',
                        sourceName: 'NDR Cohort Query',
                        sourceRecordId: 'qry-ndr',
                        edgeTypeName: 'Measures',
                        targetEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                        targetName: 'Gross Revenue Retention',
                        weight: 0.9,
                        status: 'Approved',
                    },
                ],
            }),
            '```',
        ].join('\n');

        const result = ValidateModelExtractionOutput(fenced, baseContext());

        expect(result.Rejected).toHaveLength(0);
        expect(result.Concepts).toHaveLength(1);
        expect(result.Concepts[0].Name).toBe('Gross Revenue Retention');
        expect(result.Concepts[0].Synonyms).toEqual(['GRR']);
        expect(result.Concepts[0].Confidence).toBe(1);
        expect(result.Edges).toHaveLength(1);
        expect(result.Edges[0].EdgeTypeName).toBe('Measures');
        expect(result.Edges[0].SourceEntityName).toBe('MJ: Queries');
        expect(result.Edges[0].TargetRecordID).toBe('concept:Gross Revenue Retention');
    });

    it('rejects reversed/invalid MJ: Graph Edge Type Endpoints edges and dangling targets', () => {
        const result = ValidateModelExtractionOutput(
            {
                concepts: [{ name: 'Revenue Recognition', conceptType: 'Policy' }],
                edges: [
                    // Reversed direction: Measures requires Artifact -> Concept, NOT Concept -> Query
                    {
                        sourceEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                        sourceName: 'Revenue Recognition',
                        edgeTypeName: 'Measures',
                        targetEntityName: 'MJ: Queries',
                        targetRecordId: 'qry-ndr',
                    },
                    // Unknown edge type
                    {
                        sourceEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                        sourceName: 'Revenue Recognition',
                        edgeTypeName: 'InventedRelation',
                        targetEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                        targetName: 'Net Dollar Retention',
                    },
                    // Self-loop
                    {
                        sourceEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                        sourceName: 'Revenue Recognition',
                        edgeTypeName: 'RelatedTo',
                        targetEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                        targetName: 'Revenue Recognition',
                    },
                ],
            },
            baseContext(),
        );

        expect(result.Concepts).toHaveLength(1);
        expect(result.Edges).toHaveLength(0);
        expect(result.Rejected).toHaveLength(3);
        expect(result.Rejected[0].Reason).toContain('not an allowed Source');
        expect(result.Rejected[1].Reason).toContain('does not exist');
        expect(result.Rejected[2].Reason).toContain('Self-loop');
    });

    it('returns empty collections cleanly for malformed JSON or empty inputs', () => {
        const bad = ValidateModelExtractionOutput('not json at all', baseContext());
        expect(bad.Concepts).toHaveLength(0);
        expect(bad.Edges).toHaveLength(0);
        expect(bad.Rejected).toHaveLength(1);

        const empty = ValidateModelExtractionOutput('{"concepts":[],"edges":[]}', baseContext());
        expect(empty.Concepts).toHaveLength(0);
        expect(empty.Edges).toHaveLength(0);
        expect(empty.Rejected).toHaveLength(0);
    });

    it('preserves ExistingConcept ConceptTypeID and clears self-referential ParentConceptName', () => {
        const result = ValidateModelExtractionOutput(
            {
                concepts: [
                    {
                        name: 'Net Dollar Retention',
                        conceptType: 'Policy', // Conflicts with ExistingConcept's Metric type
                        parentConceptName: 'Net Dollar Retention', // Self-parent must be cleared
                        description: 'Updated description.',
                    },
                ],
                edges: [],
            },
            baseContext(),
        );

        expect(result.Rejected).toHaveLength(0);
        expect(result.Concepts).toHaveLength(1);
        expect(result.Concepts[0].ExistingConceptID).toBe('existing-1');
        expect(result.Concepts[0].ConceptType).toBe('Metric');
        expect(result.Concepts[0].ConceptTypeID).toBe('ct-metric');
        expect(result.Concepts[0].ParentConceptName).toBeNull();
    });
});
