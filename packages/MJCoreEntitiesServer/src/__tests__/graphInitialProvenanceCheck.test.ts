/**
 * Security unit tests for graphInitialProvenanceCheck (Slice 4.2):
 * Proves that GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION is strictly bounded to newly created
 * sourceless Inferred+Proposed concepts in the same graph, and can NEVER attach to or probe an
 * existing hidden concept that already has a SourcedFrom edge, is Approved, is Declared, or belongs
 * to another graph.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ServerOperationScopeManager, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
    CheckInitialPipelineProvenanceSource,
    IsInitialPipelineProvenanceEdge,
    type InitialPipelineProvenanceInput,
} from '../custom/graphInitialProvenanceCheck';

const GRAPH_A = '11111111-1111-4111-8111-111111111111';
const GRAPH_B = '22222222-2222-4222-8222-222222222222';
const CONCEPTS_ENTITY_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPT_ID = '44444444-4444-4444-8444-444444444444';
const CALLER = { ID: '55555555-5555-4555-8555-555555555555', Name: 'Dev', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const SYSTEM = { ID: '66666666-6666-4666-8666-666666666666', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

function baseInput(overrides: Partial<InitialPipelineProvenanceInput> = {}): InitialPipelineProvenanceInput {
    return {
        IsSaved: false,
        GraphID: GRAPH_A,
        EdgeTypeName: 'SourcedFrom',
        Origin: 'Inferred',
        Status: 'Proposed',
        SourceEntityID: CONCEPTS_ENTITY_ID,
        SourceRecordID: CONCEPT_ID,
        ...overrides,
    };
}

function makeProvider(opts: {
    concept?: { ID: string; GraphID: string; Origin: string; Status: string } | null;
    existingSourcedFromCount?: number;
}): IMetadataProvider {
    return {
        EntityByID: (id: string) => (id === CONCEPTS_ENTITY_ID ? { ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts' } : undefined),
        RunView: async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: opts.concept ? [opts.concept] : [],
                    RowCount: opts.concept ? 1 : 0,
                    TotalRowCount: opts.concept ? 1 : 0,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                const count = opts.existingSourcedFromCount ?? 0;
                return {
                    Success: true,
                    Results: [],
                    RowCount: count,
                    TotalRowCount: count,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'unexpected', UserViewRunID: '' };
        },
    } as unknown as IMetadataProvider;
}

describe('graphInitialProvenanceCheck', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('is ONLY eligible inside GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION for new Inferred Proposed SourcedFrom edges', async () => {
        const provider = makeProvider({});
        expect(IsInitialPipelineProvenanceEdge(baseInput(), provider, CALLER)).toBe(false);

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Edges'], userId: CALLER.ID },
            async () => {
                expect(IsInitialPipelineProvenanceEdge(baseInput(), provider, CALLER)).toBe(true);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ Status: 'Approved' }), provider, CALLER)).toBe(false);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ Origin: 'Declared' }), provider, CALLER)).toBe(false);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ EdgeTypeName: 'Mentions' }), provider, CALLER)).toBe(false);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ IsSaved: true }), provider, CALLER)).toBe(false);
            },
        );
    });

    it('allows a brand-new sourceless Inferred Proposed concept in the same graph, and refuses any existing sourced, Approved, Declared, or cross-graph concept', async () => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(SYSTEM);

        // Brand-new sourceless Inferred+Proposed in GRAPH_A -> allowed
        const ok = await CheckInitialPipelineProvenanceSource(
            baseInput(),
            makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 0 }),
        );
        expect(ok).toEqual([]);

        // Hidden concept that ALREADY has a SourcedFrom edge -> REFUSED!
        const alreadySourced = await CheckInitialPipelineProvenanceSource(
            baseInput(),
            makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 1 }),
        );
        expect(alreadySourced).toHaveLength(1);

        // Approved concept -> REFUSED!
        const approved = await CheckInitialPipelineProvenanceSource(
            baseInput(),
            makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Approved' }, existingSourcedFromCount: 0 }),
        );
        expect(approved).toHaveLength(1);

        // Declared concept -> REFUSED!
        const declared = await CheckInitialPipelineProvenanceSource(
            baseInput(),
            makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Declared', Status: 'Proposed' }, existingSourcedFromCount: 0 }),
        );
        expect(declared).toHaveLength(1);

        // Cross-graph concept -> REFUSED!
        const crossGraph = await CheckInitialPipelineProvenanceSource(
            baseInput(),
            makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_B, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 0 }),
        );
        expect(crossGraph).toHaveLength(1);
    });
});
