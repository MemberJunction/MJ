/**
 * Security unit tests for graphInitialProvenanceCheck (Slice 4.2, Finding 418):
 * Proves that GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION is strictly bounded to brand-new
 * sourceless Inferred+Proposed concepts created inside the EXACT same authority frame (matching
 * server-generated `operationToken` + acting user), and can NEVER attach to or probe any
 * pre-existing sourceless, already-sourced, Approved, Declared, or cross-graph concept.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ServerOperationScopeManager, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    CheckInitialPipelineProvenanceSource,
    ClearInitialProvenanceConceptTokens,
    IsInitialPipelineProvenanceEdge,
    MarkInitialProvenanceFirstEdgeSaved,
    RecordInitialProvenanceConceptCreation,
    type InitialPipelineProvenanceInput,
} from '../custom/graphInitialProvenanceCheck';

const GRAPH_A = '11111111-1111-4111-8111-111111111111';
const GRAPH_B = '22222222-2222-4222-8222-222222222222';
const CONCEPTS_ENTITY_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPT_ID = '44444444-4444-4444-8444-444444444444';
const CALLER = { ID: '55555555-5555-4555-8555-555555555555', Name: 'Dev', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const OTHER_CALLER = { ID: '77777777-7777-4777-8777-777777777777', Name: 'Other', Type: 'User', UserRoles: [] } as unknown as UserInfo;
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

describe('graphInitialProvenanceCheck (Finding 418)', () => {
    afterEach(() => {
        ClearInitialProvenanceConceptTokens();
        vi.restoreAllMocks();
    });

    it('is ONLY eligible inside GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION with a non-empty operationToken', async () => {
        const provider = makeProvider({});
        expect(IsInitialPipelineProvenanceEdge(baseInput(), provider, CALLER)).toBe(false);

        // Without operationToken -> NOT eligible
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION, source: 'ServerEngine', allowedEntities: ['MJ: Graph Edges'], userId: CALLER.ID },
            async () => {
                expect(IsInitialPipelineProvenanceEdge(baseInput(), provider, CALLER)).toBe(false);
            },
        );

        // With operationToken -> eligible only for new Inferred Proposed SourcedFrom edge
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: CALLER.ID,
                operationToken: 'tok-1',
            },
            async () => {
                expect(IsInitialPipelineProvenanceEdge(baseInput(), provider, CALLER)).toBe(true);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ Status: 'Approved' }), provider, CALLER)).toBe(false);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ Origin: 'Declared' }), provider, CALLER)).toBe(false);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ EdgeTypeName: 'Mentions' }), provider, CALLER)).toBe(false);
                expect(IsInitialPipelineProvenanceEdge(baseInput({ IsSaved: true }), provider, CALLER)).toBe(false);
            },
        );
    });

    it('allows ONLY a concept created inside the SAME operationToken frame, and refuses pre-existing sourceless, wrong-token, sourced, Approved, Declared, or cross-graph concepts', async () => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(SYSTEM);
        const goodProvider = makeProvider({
            concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Proposed' },
            existingSourcedFromCount: 0,
        });

        // Pre-existing sourceless concept never recorded in this frame -> REFUSED (Finding 418)!
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: CALLER.ID,
                operationToken: 'tok-fresh',
            },
            async () => {
                const unrecorded = await CheckInitialPipelineProvenanceSource(baseInput(), goodProvider, CALLER);
                expect(unrecorded).toHaveLength(1);

                // Record creation inside THIS frame -> allowed!
                RecordInitialProvenanceConceptCreation(CONCEPT_ID, CALLER);
                const ok = await CheckInitialPipelineProvenanceSource(baseInput(), goodProvider, CALLER);
                expect(ok).toEqual([]);

                // Finding 493: ValidateAsync alone MUST NOT flip HadZeroPreexistingSourcesVerified before
                // the first edge actually saves -> if a SourcedFrom edge now exists without MarkInitialProvenanceFirstEdgeSaved,
                // the check MUST refuse!
                const beforeFirstSaveMarked = await CheckInitialPipelineProvenanceSource(
                    baseInput(),
                    makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 1 }),
                    CALLER,
                );
                expect(beforeFirstSaveMarked).toHaveLength(1);

                // Finding 453 & 493: once first edge saves and MarkInitialProvenanceFirstEdgeSaved is called,
                // subsequent SourcedFrom edges (e.g. chunk 2) on the SAME brand-new concept under the SAME token -> ALLOWED!
                MarkInitialProvenanceFirstEdgeSaved(CONCEPT_ID, CALLER);
                const secondChunkUnderSameToken = await CheckInitialPipelineProvenanceSource(
                    baseInput(),
                    makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 1 }),
                    CALLER,
                );
                expect(secondChunkUnderSameToken).toEqual([]);

                // Concept that ALREADY had a SourcedFrom edge BEFORE its first check -> REFUSED!
                const preSourcedConceptId = '44444444-4444-4444-8444-444444444449';
                RecordInitialProvenanceConceptCreation(preSourcedConceptId, CALLER);
                const alreadySourced = await CheckInitialPipelineProvenanceSource(
                    baseInput({ SourceRecordID: preSourcedConceptId }),
                    makeProvider({ concept: { ID: preSourcedConceptId, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 1 }),
                    CALLER,
                );
                expect(alreadySourced).toHaveLength(1);

                // Approved concept -> REFUSED!
                const approved = await CheckInitialPipelineProvenanceSource(
                    baseInput(),
                    makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Inferred', Status: 'Approved' }, existingSourcedFromCount: 0 }),
                    CALLER,
                );
                expect(approved).toHaveLength(1);

                // Declared concept -> REFUSED!
                const declared = await CheckInitialPipelineProvenanceSource(
                    baseInput(),
                    makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_A, Origin: 'Declared', Status: 'Proposed' }, existingSourcedFromCount: 0 }),
                    CALLER,
                );
                expect(declared).toHaveLength(1);

                // Cross-graph concept -> REFUSED!
                const crossGraph = await CheckInitialPipelineProvenanceSource(
                    baseInput(),
                    makeProvider({ concept: { ID: CONCEPT_ID, GraphID: GRAPH_B, Origin: 'Inferred', Status: 'Proposed' }, existingSourcedFromCount: 0 }),
                    CALLER,
                );
                expect(crossGraph).toHaveLength(1);
            },
        );

        // Different frame with a different operationToken -> REFUSED!
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: CALLER.ID,
                operationToken: 'tok-other',
            },
            async () => {
                const wrongToken = await CheckInitialPipelineProvenanceSource(baseInput(), goodProvider, CALLER);
                expect(wrongToken).toHaveLength(1);
            },
        );

        // Different user even if guessing the same token -> REFUSED!
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: OTHER_CALLER.ID,
                operationToken: 'tok-fresh',
            },
            async () => {
                const wrongUser = await CheckInitialPipelineProvenanceSource(baseInput(), goodProvider, OTHER_CALLER);
                expect(wrongUser).toHaveLength(1);
            },
        );
    });
});
