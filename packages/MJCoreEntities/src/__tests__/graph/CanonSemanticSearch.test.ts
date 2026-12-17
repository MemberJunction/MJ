import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJGraphEntity } from '../../generated/entity_subclasses';
import {
    ExecuteSemanticConceptResolution,
    type ISemanticConceptSearchProvider,
    type SemanticWithheldConceptHit,
} from '../../graph/CanonSemanticSearch';
import { FormatGraphNodeKey, type GraphNodeView } from '../../graph/BaseGraphEdgeProvider';
import { GraphEngine } from '../../graph/GraphEngine';

const CONCEPT_ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const GRAPH_ID = '22222222-2222-2222-2222-222222222222';
const VISIBLE_CONCEPT_ID = '33333333-3333-3333-3333-333333333333';
const HIDDEN_CONCEPT_ID = '44444444-4444-4444-4444-444444444444';
const REDACTED_CONCEPT_ID = '55555555-5555-5555-5555-555555555555';

const mockUser = { ID: '99999999-9999-9999-9999-999999999999', Name: 'Reader', Email: 'reader@example.com' } as UserInfo;

const mockProvider = {
    Applications: [],
    EntityByName: (name: string) => (name === 'MJ: Graph Concepts' ? { ID: CONCEPT_ENTITY_ID, Name: name } : undefined),
} as unknown as IMetadataProvider;

const mockGraph = { ID: GRAPH_ID, Name: 'Test Canon' } as MJGraphEntity;

describe('ExecuteSemanticConceptResolution OnWithheldHit telemetry (Frozen Test #7)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('emits OnWithheldHit for Hidden and Redacted hits while returning NoMatch and CoverageScore 0', async () => {
        const redactedView: GraphNodeView = {
            Key: FormatGraphNodeKey(CONCEPT_ENTITY_ID, REDACTED_CONCEPT_ID),
            EntityID: CONCEPT_ENTITY_ID,
            EntityName: 'MJ: Graph Concepts',
            RecordID: REDACTED_CONCEPT_ID,
            Label: '',
            Icon: null,
            Description: null,
            IsRedacted: true,
        };
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'ConceptsByID', 'get').mockReturnValue(new Map() as never);
        vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockResolvedValue(
            new Map([[FormatGraphNodeKey(CONCEPT_ENTITY_ID, REDACTED_CONCEPT_ID), redactedView]]),
        );

        const searchProvider: ISemanticConceptSearchProvider = {
            SearchConcepts: async () => ({
                Ok: true,
                Hits: [
                    { ConceptID: HIDDEN_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.91 },
                    { ConceptID: REDACTED_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.84 },
                ],
            }),
        };

        const withheld: SemanticWithheldConceptHit[] = [];
        const resolution = await ExecuteSemanticConceptResolution({
            Text: 'confidential policy',
            ContextUser: mockUser,
            Provider: mockProvider,
            ReadableGraphs: [mockGraph],
            SearchProvider: searchProvider,
            Options: {
                OnWithheldHit: (hit) => withheld.push(hit),
            },
            ClassifyMatches: (matches) => ({
                Status: matches.length > 0 ? 'Matched' : 'NoMatch',
                Matches: [...matches],
                Candidates: [...matches],
            }),
        });

        expect(resolution.Status).toBe('NoMatch');
        expect(resolution.Matches).toHaveLength(0);
        expect(resolution.CoverageScore).toBe(0);
        expect(withheld).toEqual([
            { ConceptID: HIDDEN_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.91, Outcome: 'Hidden' },
            { ConceptID: REDACTED_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.84, Outcome: 'Redacted' },
        ]);
    });

    it('returns visible matches normally while reporting withheld sibling hits only to OnWithheldHit', async () => {
        const visibleView: GraphNodeView = {
            Key: FormatGraphNodeKey(CONCEPT_ENTITY_ID, VISIBLE_CONCEPT_ID),
            EntityID: CONCEPT_ENTITY_ID,
            EntityName: 'MJ: Graph Concepts',
            RecordID: VISIBLE_CONCEPT_ID,
            Label: 'Visible Revenue Rule',
            Icon: null,
            Description: null,
            IsRedacted: false,
        };
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'ConceptsByID', 'get').mockReturnValue({
            Get: () => undefined,
        } as never);
        vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockResolvedValue(
            new Map([[FormatGraphNodeKey(CONCEPT_ENTITY_ID, VISIBLE_CONCEPT_ID), visibleView]]),
        );

        const searchProvider: ISemanticConceptSearchProvider = {
            SearchConcepts: async () => ({
                Ok: true,
                Hits: [
                    { ConceptID: HIDDEN_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.95 },
                    { ConceptID: VISIBLE_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.82 },
                ],
            }),
        };

        const withheld: SemanticWithheldConceptHit[] = [];
        const resolution = await ExecuteSemanticConceptResolution({
            Text: 'revenue rule',
            ContextUser: mockUser,
            Provider: mockProvider,
            ReadableGraphs: [mockGraph],
            SearchProvider: searchProvider,
            Options: {
                OnWithheldHit: (hit) => withheld.push(hit),
            },
            ClassifyMatches: (matches) => ({
                Status: matches.length > 0 ? 'Matched' : 'NoMatch',
                Matches: [...matches],
                Candidates: [...matches],
            }),
        });

        expect(resolution.Status).toBe('Matched');
        expect(resolution.Matches).toHaveLength(1);
        expect(resolution.Matches[0].Node.RecordID).toBe(VISIBLE_CONCEPT_ID);
        expect(resolution.CoverageScore).toBeCloseTo(0.82, 5);
        expect(withheld).toEqual([
            { ConceptID: HIDDEN_CONCEPT_ID, GraphID: GRAPH_ID, Score: 0.95, Outcome: 'Hidden' },
        ]);
    });
});
