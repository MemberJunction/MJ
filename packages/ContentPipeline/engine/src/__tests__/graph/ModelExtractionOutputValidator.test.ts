import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { FinalizeGraphOverlayConfig } from '@memberjunction/content-pipeline-base';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    GRAPH_CONCEPTS_ENTITY_NAME,
    ValidateModelExtractionOutput,
    type ModelExtractionValidationContext,
} from '../../graph/ModelExtractionOutputValidator.js';
import {
    KNOWN_GRAPH_EDGE_TYPES,
    ManagedPromptConceptSynthesizer,
} from '../../ManagedPromptConceptSynthesizer.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../..');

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

    it('production prompt -> validator path exposes opaque section/item aliases and validates SourcedFrom, Mentions, and Contradicts edges without leaking real IDs', () => {
        const templatePath = resolve(
            REPO_ROOT,
            'metadata/prompts/templates/knowledge-hub/graph-concept-extraction.template.md',
        );
        const templateText = readFileSync(templatePath, 'utf8');

        const realSectionID = '99999999-1111-4111-8111-111111111111';
        const realItemID = '88888888-2222-4222-8222-222222222222';
        const synthesizer = new ManagedPromptConceptSynthesizer();
        const overlayConfig = FinalizeGraphOverlayConfig(
            { EnableGraphOverlay: true, GraphID: 'graph-prod-path', AuthorityTier: 'Bylaws', GroundingMode: 'full-canon' },
            { GraphType: null, AuthorityTiers: [] },
        );
        const user = new UserInfo(undefined, { ID: 'user-1', Name: 'Tester', Email: 'test@example.com' });
        const promptStub = { Name: 'Graph Concept Extraction' } as MJAIPromptEntityExtended;

        const promptParams = synthesizer.BuildPromptParams(promptStub, {
            GraphID: 'graph-prod-path',
            OverlayConfig: overlayConfig,
            Section: {
                SectionID: realSectionID,
                ContentItemID: realItemID,
                ContentSourceID: 'source-1',
                Text: 'Bylaws Section 4.2 defines the Renewal Grace Period as 60 calendar days.',
                Hints: {
                    Title: 'Association Bylaws',
                    HeadingPath: 'Article IV > Renewal Grace Period',
                    Tags: ['GovernanceTag'],
                    URL: 'https://example.org/bylaws',
                    FileType: 'markdown',
                    AuthorityTier: 'Bylaws',
                },
                ContentHash: 'hash-1',
                Sequence: 0,
            },
            ExistingConcepts: [],
            ConceptTypes: [
                { ID: 'ct-policy', Name: 'Policy', Rank: 10 },
                { ID: 'ct-term', Name: 'Term', Rank: 60 },
            ],
            GroundingTargets: [
                {
                    EntityName: 'MJ: Entities',
                    RecordID: 'ent-members',
                    Name: 'Members',
                    Description: 'Organization member roster',
                    SynonymsOrKeywords: ['Renewal Grace Period'],
                },
            ],
            EdgeTypeRules: KNOWN_GRAPH_EDGE_TYPES,
            AuthorityTiers: [],
            ContextUser: user,
            Provider: {} as IMetadataProvider,
            Signal: new AbortController().signal,
            ReportProgress: () => {},
        });

        const data = (promptParams.data ?? {}) as Record<string, string | number | boolean | null | undefined>;
        const renderedPrompt = templateText.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_match, key: string) => {
            expect(Object.prototype.hasOwnProperty.call(data, key)).toBe(true);
            return String(data[key] ?? '');
        });

        // Production prompt must expose opaque provenance aliases and NEVER leak real chunk/item IDs
        expect(renderedPrompt).not.toContain('{{');
        expect(renderedPrompt).not.toContain(realSectionID);
        expect(renderedPrompt).not.toContain(realItemID);
        expect(renderedPrompt).toContain(EXTRACTION_SECTION_ALIAS);
        expect(renderedPrompt).toContain(EXTRACTION_CONTENT_ITEM_ALIAS);
        expect(renderedPrompt).toContain('Renewal Grace Period');

        // Realistic model JSON referencing only the opaque aliases from the rendered prompt
        const modelResponse = JSON.stringify({
            concepts: [
                {
                    name: 'Renewal Grace Period',
                    conceptType: 'Policy',
                    description: 'Grants 60 calendar days after due date.',
                    synonyms: ['GovernanceTag', 'Grace Window'],
                    confidence: 0.93,
                },
            ],
            edges: [
                {
                    sourceEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                    sourceName: 'Renewal Grace Period',
                    edgeTypeName: 'SourcedFrom',
                    targetEntityName: 'MJ: Content Item Chunks',
                    targetRecordId: EXTRACTION_SECTION_ALIAS,
                    weight: 1.0,
                    confidence: 1.0,
                    description: 'Concept sourced from active section.',
                },
                {
                    sourceEntityName: 'MJ: Content Items',
                    sourceRecordId: EXTRACTION_CONTENT_ITEM_ALIAS,
                    edgeTypeName: 'Mentions',
                    targetEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                    targetName: 'Renewal Grace Period',
                    weight: 0.93,
                    confidence: 0.93,
                    description: 'Content item mentions concept.',
                },
                {
                    sourceEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                    sourceName: 'Renewal Grace Period',
                    edgeTypeName: 'Contradicts',
                    targetEntityName: 'MJ: Content Item Chunks',
                    targetRecordId: EXTRACTION_SECTION_ALIAS,
                    weight: 0.85,
                    confidence: 0.85,
                    description: 'Section contradicts policy.',
                },
                {
                    // Foreign chunk ID must still be rejected
                    sourceEntityName: GRAPH_CONCEPTS_ENTITY_NAME,
                    sourceName: 'Renewal Grace Period',
                    edgeTypeName: 'SourcedFrom',
                    targetEntityName: 'MJ: Content Item Chunks',
                    targetRecordId: 'foreign-chunk-id-999',
                },
            ],
        });

        const validated = ValidateModelExtractionOutput(modelResponse, {
            GraphID: 'graph-prod-path',
            ContentItemID: realItemID,
            ContentSourceID: 'source-1',
            SectionID: realSectionID,
            SectionAlias: EXTRACTION_SECTION_ALIAS,
            ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
            HeadingPath: 'Article IV > Renewal Grace Period',
            AuthorityTier: 'Bylaws',
            AuthorityTierID: null,
            DocumentTags: ['GovernanceTag'],
            ExistingConcepts: [],
            ConceptTypes: [
                { ID: 'ct-policy', Name: 'Policy', Rank: 10 },
                { ID: 'ct-term', Name: 'Term', Rank: 60 },
            ],
            GroundingTargets: [],
            EdgeTypeRules: KNOWN_GRAPH_EDGE_TYPES,
        });

        expect(validated.Concepts).toHaveLength(1);
        expect(validated.Concepts[0].Synonyms).toEqual(['Grace Window']);
        expect(validated.Edges).toHaveLength(3);
        expect(validated.Edges.find((e) => e.EdgeTypeName === 'SourcedFrom')?.TargetRecordID).toBe(realSectionID);
        expect(validated.Edges.find((e) => e.EdgeTypeName === 'Mentions')?.SourceRecordID).toBe(realItemID);
        expect(validated.Edges.find((e) => e.EdgeTypeName === 'Contradicts')?.TargetRecordID).toBe(realSectionID);
        expect(validated.Rejected).toHaveLength(1);
        expect(validated.Rejected[0].Reason).toContain('not in grounding targets');
    });
});
