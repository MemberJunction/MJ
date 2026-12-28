/**
 * Unit tests for:
 * - Findings 453 & 462: Multi-chunk initial provenance (`SourcedFrom` x3 under same operationToken),
 *   strict `userMatches` refusal when user is absent, and explicit operationToken expiry at run end.
 * - Findings 455 & 457: `MJGraphConceptEntityServer.Delete()` and `MJGraphEdgeEntityServer.Delete()`
 *   detaching `AppliedGraphConceptID` / `AppliedGraphEdgeID` and `SourceGraphConceptID` /
 *   `SourceGraphEdgeID` on linked proposal rows inside the SAME transaction (keeping proposals as
 *   history) before `super.Delete()`.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    DatabaseProviderBase,
    EntityInfo,
    IMetadataProvider,
    RunViewParams,
    RunViewResult,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    DetachProposalReferencesForGraphTarget,
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    GraphEngine,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RecordCanonProposal,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    CheckInitialPipelineProvenanceSource,
    ClearInitialProvenanceConceptTokens,
    ExpireInitialProvenanceOperationToken,
    MarkInitialProvenanceFirstEdgeSaved,
    RecordInitialProvenanceConceptCreation,
} from '../custom/graphInitialProvenanceCheck';
import { MJAIAgentLearningCycleProposalEntityServer } from '../custom/MJAIAgentLearningCycleProposalEntityServer.server';
import { MJGraphConceptEntityServer } from '../custom/MJGraphConceptEntityServer.server';
import { MJGraphEdgeEntityServer } from '../custom/MJGraphEdgeEntityServer.server';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CONCEPT_ID = '22222222-2222-4222-8222-222222222222';
const EDGE_ID = '33333333-3333-4333-8333-333333333333';
const CONCEPTS_ENTITY_ID = '44444444-4444-4444-8444-444444444441';
const EDGES_ENTITY_ID = '44444444-4444-4444-8444-444444444442';
const PROPOSALS_ENTITY_ID = '44444444-4444-4444-8444-444444444443';
const PROPOSAL_ID = '55555555-5555-4555-8555-555555555551';
const SOURCE_ROW_ID = '55555555-5555-4555-8555-555555555552';

function makeUser(id: string, type = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: [{ UserID: id, RoleID: 'role-ui', Role: 'UI' }],
    });
}

describe('graphInitialProvenanceCheck (Findings 453 & 462)', () => {
    const caller = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const systemUser = makeUser('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Owner');

    afterEach(() => {
        ClearInitialProvenanceConceptTokens();
        vi.restoreAllMocks();
    });

    it('Finding 453: allows 1 newly created Inferred Proposed concept cited by 3 chunks to attach all 3 SourcedFrom edges under the SAME operationToken', async () => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        let storedSourcedFromCount = 0;
        const provider = {
            ProviderType: 'Database',
            EntityByID: (id: string) => (id === CONCEPTS_ENTITY_ID ? { ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts' } : undefined),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Origin: 'Inferred', Status: 'Proposed' }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [],
                        RowCount: 0,
                        TotalRowCount: storedSourcedFromCount,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
        } as unknown as IMetadataProvider;

        const opToken = 'tok-multi-chunk-1';
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: caller.ID,
                operationToken: opToken,
            },
            async () => {
                RecordInitialProvenanceConceptCreation(CONCEPT_ID, caller);
                for (let chunk = 1; chunk <= 3; chunk++) {
                    const errors = await CheckInitialPipelineProvenanceSource(
                        {
                            IsSaved: false,
                            GraphID: GRAPH_ID,
                            EdgeTypeName: 'SourcedFrom',
                            Origin: 'Inferred',
                            Status: 'Proposed',
                            SourceEntityID: CONCEPTS_ENTITY_ID,
                            SourceRecordID: CONCEPT_ID,
                        },
                        provider,
                        caller,
                    );
                    expect(errors).toEqual([]);
                    storedSourcedFromCount++; // Simulates chunk edge persisted in DB before next chunk check
                    // Finding 493: mark first edge saved ONLY after Save() returns true (never during ValidateAsync)
                    MarkInitialProvenanceFirstEdgeSaved(CONCEPT_ID, caller);
                }
            },
        );
        expect(storedSourcedFromCount).toBe(3);

        // Finding 462: expiring the operationToken immediately blocks any further edge checks
        ExpireInitialProvenanceOperationToken(opToken);
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: caller.ID,
                operationToken: opToken,
            },
            async () => {
                const postExpiryErrors = await CheckInitialPipelineProvenanceSource(
                    {
                        IsSaved: false,
                        GraphID: GRAPH_ID,
                        EdgeTypeName: 'SourcedFrom',
                        Origin: 'Inferred',
                        Status: 'Proposed',
                        SourceEntityID: CONCEPTS_ENTITY_ID,
                        SourceRecordID: CONCEPT_ID,
                    },
                    provider,
                    caller,
                );
                expect(postExpiryErrors.length).toBeGreaterThan(0);
            },
        );
    });

    it('Finding 462: CheckInitialPipelineProvenanceSource refuses when user is absent (never passes userMatches without a valid user)', async () => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        const provider = {
            ProviderType: 'Database',
            EntityByID: () => ({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts' }),
            RunView: vi.fn(),
        } as unknown as IMetadataProvider;

        const opToken = 'tok-no-user';
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts', 'MJ: Graph Edges'],
                userId: caller.ID,
                operationToken: opToken,
            },
            async () => {
                RecordInitialProvenanceConceptCreation(CONCEPT_ID, caller);
                const missingUserErrors = await CheckInitialPipelineProvenanceSource(
                    {
                        IsSaved: false,
                        GraphID: GRAPH_ID,
                        EdgeTypeName: 'SourcedFrom',
                        Origin: 'Inferred',
                        Status: 'Proposed',
                        SourceEntityID: CONCEPTS_ENTITY_ID,
                        SourceRecordID: CONCEPT_ID,
                    },
                    provider,
                    undefined,
                );
                expect(missingUserErrors.length).toBeGreaterThan(0);
            },
        );
    });
});

describe('MJGraphConceptEntityServer & MJGraphEdgeEntityServer Delete detachment (Findings 455 & 457)', () => {
    const owner = makeUser('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Owner');

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 455 & 457: deleting an Approved/applied concept detaches AppliedGraphConceptID and SourceGraphConceptID inside the same tx while keeping the proposal as history', async () => {
        let inTx = false;
        let commits = 0;
        let rollbacks = 0;
        let superDeleteCalledInTx = false;
        let detachScopeMatched = false;

        const linkedProposal = {
            ID: PROPOSAL_ID,
            Status: 'Applied',
            AppliedGraphConceptID: CONCEPT_ID as string | null,
            LatestResult: null as { CompleteMessage: string } | null,
            Save: async () => {
                expect(inTx).toBe(true);
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_DETACH_TARGET_OPERATION],
                    PROPOSAL_LEDGER_ENTITY,
                );
                detachScopeMatched = Boolean(frame?.targetRecordId === PROPOSAL_ID);
                return true;
            },
        };
        const linkedSource = {
            ID: SOURCE_ROW_ID,
            ProposalID: PROPOSAL_ID,
            SourceGraphConceptID: CONCEPT_ID as string | null,
            SourceEntityID: null as string | null,
            SourceRecordID: null as string | null,
            LatestResult: null as { CompleteMessage: string } | null,
            Save: async () => {
                expect(inTx).toBe(true);
                return true;
            },
        };

        const ents = [
            new EntityInfo({
                ID: CONCEPTS_ENTITY_ID,
                Name: 'MJ: Graph Concepts',
                BaseTable: 'GraphConcept',
                BaseView: 'vwGraphConcepts',
                Fields: [
                    { ID: 'fc1', EntityID: CONCEPTS_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                    { ID: 'fc2', EntityID: CONCEPTS_ENTITY_ID, Name: 'GraphID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                    { ID: 'fc3', EntityID: CONCEPTS_ENTITY_ID, Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
                    { ID: 'fc4', EntityID: CONCEPTS_ENTITY_ID, Name: 'Origin', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4 },
                ],
            }),
            new EntityInfo({ ID: PROPOSALS_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY, BaseTable: 'AIAgentLearningCycleProposal', BaseView: 'vwAIAgentLearningCycleProposals' }),
            new EntityInfo({ ID: '44444444-4444-4444-8444-444444444440', Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
            new EntityInfo({ ID: '33333333-3333-4333-8333-999999999998', Name: 'MJ: Graph Contradiction Sweep Verdicts', BaseTable: 'GraphContradictionSweepVerdict', BaseView: 'vwGraphContradictionSweepVerdicts' }),
        ];

        const approveAuth = new AuthorizationInfo(
            { ID: 'auth-approve-1', Name: 'Graph: Approve Edges', ParentID: null, IsActive: true },
            { AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'ar-1', AuthorizationID: 'auth-approve-1', RoleID: 'role-ui', Type: 'Allow' })] } as unknown as IMetadataProvider,
        );
        let txDepth = 0;
        const provider = {
            ProviderType: 'Database',
            Authorizations: [approveAuth],
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            QuoteIdentifier: (name: string) => `[${name}]`,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => {
                const isNested = txDepth > 0;
                txDepth++;
                inTx = true;
                return {
                    IsNested: isNested,
                    Commit: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                        if (!isNested) {
                            inTx = false;
                            commits++;
                        }
                    },
                    Rollback: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                        if (!isNested) {
                            inTx = false;
                            rollbacks++;
                        }
                    },
                };
            },
            RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
                paramsList.map((p) => {
                    if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                        return { Success: true, Results: [linkedSource], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        return { Success: true, Results: [linkedProposal], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }),
            InternalRunView: async (params: RunViewParams): Promise<RunViewResult> =>
                params.EntityName === 'MJ: Graphs'
                    ? { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            RunView: async (params?: RunViewParams): Promise<RunViewResult> =>
                params?.EntityName === 'MJ: Graphs'
                    ? { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            RunQuery: vi.fn(),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;
        Object.setPrototypeOf(provider, DatabaseProviderBase.prototype);

        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(MJGraphConceptEntity.prototype, 'Delete').mockImplementation(async () => {
            superDeleteCalledInTx = inTx;
            return true;
        });

        const concept = new MJGraphConceptEntityServer(ents[0]);
        Object.defineProperty(concept, 'ProviderToUse', { get: () => provider, configurable: true });
        concept.ContextCurrentUser = owner;
        await concept.LoadFromData({
            ID: CONCEPT_ID,
            GraphID: GRAPH_ID,
            Status: 'Approved',
            Origin: 'Inferred',
        });

        const conceptDeleted = await concept.Delete();
        expect(concept.LatestResult?.Message ?? '').toBe('');
        expect(conceptDeleted).toBe(true);
        expect(commits).toBe(1);
        expect(rollbacks).toBe(0);
        expect(superDeleteCalledInTx).toBe(true);
        expect(detachScopeMatched).toBe(true);
        // Proposal kept as history with AppliedGraphConceptID detached
        expect(linkedProposal.Status).toBe('Applied');
        expect(linkedProposal.AppliedGraphConceptID).toBeNull();
        // Proposal source converted to polymorphic soft reference preserving history
        expect(linkedSource.SourceGraphConceptID).toBeNull();
        expect(linkedSource.SourceEntityID).toBe(CONCEPTS_ENTITY_ID);
        expect(linkedSource.SourceRecordID).toBe(CONCEPT_ID);
    });

    it('Finding 455 & 457: deleting an Approved/applied edge detaches AppliedGraphEdgeID and SourceGraphEdgeID inside the same tx while keeping the proposal as history', async () => {
        let inTx = false;
        let commits = 0;
        const linkedProposal = {
            ID: PROPOSAL_ID,
            Status: 'Applied',
            AppliedGraphEdgeID: EDGE_ID as string | null,
            LatestResult: null as { CompleteMessage: string } | null,
            Save: async () => {
                expect(inTx).toBe(true);
                return true;
            },
        };
        const linkedSource = {
            ID: SOURCE_ROW_ID,
            ProposalID: PROPOSAL_ID,
            SourceGraphEdgeID: EDGE_ID as string | null,
            SourceEntityID: null as string | null,
            SourceRecordID: null as string | null,
            LatestResult: null as { CompleteMessage: string } | null,
            Save: async () => {
                expect(inTx).toBe(true);
                return true;
            },
        };
        const ents = [
            new EntityInfo({
                ID: EDGES_ENTITY_ID,
                Name: 'MJ: Graph Edges',
                BaseTable: 'GraphEdge',
                BaseView: 'vwGraphEdges',
                Fields: [
                    { ID: 'fe1', EntityID: EDGES_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                    { ID: 'fe2', EntityID: EDGES_ENTITY_ID, Name: 'GraphID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                    { ID: 'fe3', EntityID: EDGES_ENTITY_ID, Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
                    { ID: 'fe4', EntityID: EDGES_ENTITY_ID, Name: 'Origin', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4 },
                ],
            }),
            new EntityInfo({ ID: PROPOSALS_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY, BaseTable: 'AIAgentLearningCycleProposal', BaseView: 'vwAIAgentLearningCycleProposals' }),
            new EntityInfo({ ID: '44444444-4444-4444-8444-444444444440', Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
        ];
        const approveAuth = new AuthorizationInfo(
            { ID: 'auth-approve-2', Name: 'Graph: Approve Edges', ParentID: null, IsActive: true },
            { AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'ar-2', AuthorizationID: 'auth-approve-2', RoleID: 'role-ui', Type: 'Allow' })] } as unknown as IMetadataProvider,
        );
        let txDepth = 0;
        const provider = {
            ProviderType: 'Database',
            Authorizations: [approveAuth],
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            QuoteIdentifier: (name: string) => `[${name}]`,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => {
                const isNested = txDepth > 0;
                txDepth++;
                inTx = true;
                return {
                    IsNested: isNested,
                    Commit: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                        if (!isNested) {
                            inTx = false;
                            commits++;
                        }
                    },
                    Rollback: async () => {
                        txDepth = Math.max(0, txDepth - 1);
                        if (!isNested) {
                            inTx = false;
                        }
                    },
                };
            },
            RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
                paramsList.map((p) => {
                    if (p.EntityName === PROPOSAL_SOURCE_ENTITY) {
                        return { Success: true, Results: [linkedSource], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                        return { Success: true, Results: [linkedProposal], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }),
            InternalRunView: async (params: RunViewParams): Promise<RunViewResult> =>
                params.EntityName === 'MJ: Graphs'
                    ? { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            RunView: async (params?: RunViewParams): Promise<RunViewResult> =>
                params?.EntityName === 'MJ: Graphs'
                    ? { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            RunQuery: vi.fn(),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;
        Object.setPrototypeOf(provider, DatabaseProviderBase.prototype);

        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(MJGraphEdgeEntity.prototype, 'Delete').mockResolvedValue(true);

        const edge = new MJGraphEdgeEntityServer(ents[0]);
        Object.defineProperty(edge, 'ProviderToUse', { get: () => provider, configurable: true });
        edge.ContextCurrentUser = owner;
        await edge.LoadFromData({
            ID: EDGE_ID,
            GraphID: GRAPH_ID,
            Status: 'Approved',
            Origin: 'Inferred',
        });

        const edgeDeleted = await edge.Delete();
        expect(edge.LatestResult?.Message ?? '').toBe('');
        expect(edgeDeleted).toBe(true);
        expect(commits).toBe(1);
        expect(linkedProposal.Status).toBe('Applied');
        expect(linkedProposal.AppliedGraphEdgeID).toBeNull();
        expect(linkedSource.SourceGraphEdgeID).toBeNull();
        expect(linkedSource.SourceEntityID).toBe(EDGES_ENTITY_ID);
        expect(linkedSource.SourceRecordID).toBe(EDGE_ID);
    });

    it('Finding 484: deleting a concept with an open Awaiting Approval proposal rolls the proposal back to Rolled Back, cancels its linked review request in the same tx, and refuses non-transactional providers', async () => {
        const OPEN_REQ_ID = '55555555-5555-4555-8555-555555555599';
        let inTx = false;
        let commits = 0;
        let proposalSavedInWithdrawAndDetach = false;
        let requestCanceledInWithdraw = false;

        const openProposal = {
            ID: PROPOSAL_ID,
            Status: 'Awaiting Approval' as string,
            AppliedGraphConceptID: CONCEPT_ID as string | null,
            ApprovalRequestID: OPEN_REQ_ID as string | null,
            LatestResult: null as { CompleteMessage: string } | null,
            Save: async () => {
                expect(inTx).toBe(true);
                const wFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
                    PROPOSAL_LEDGER_ENTITY,
                );
                const dFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_DETACH_TARGET_OPERATION],
                    PROPOSAL_LEDGER_ENTITY,
                );
                proposalSavedInWithdrawAndDetach =
                    wFrame?.targetRecordId === PROPOSAL_ID && dFrame?.targetRecordId === PROPOSAL_ID;
                return true;
            },
        };
        const openRequest = {
            ID: OPEN_REQ_ID,
            Status: 'Requested' as string,
            LatestResult: null as { CompleteMessage: string } | null,
            InnerLoad: async () => true,
            Save: async () => {
                expect(inTx).toBe(true);
                const wFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_PROPOSAL_WITHDRAW_OPERATION],
                    AGENT_REQUESTS_ENTITY,
                );
                requestCanceledInWithdraw = wFrame?.targetRecordId === OPEN_REQ_ID;
                return true;
            },
        };

        const ents = [
            new EntityInfo({
                ID: CONCEPTS_ENTITY_ID,
                Name: 'MJ: Graph Concepts',
                BaseTable: 'GraphConcept',
                BaseView: 'vwGraphConcepts',
                Fields: [
                    { ID: 'fc1', EntityID: CONCEPTS_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                    { ID: 'fc2', EntityID: CONCEPTS_ENTITY_ID, Name: 'GraphID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
                    { ID: 'fc3', EntityID: CONCEPTS_ENTITY_ID, Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
                    { ID: 'fc4', EntityID: CONCEPTS_ENTITY_ID, Name: 'Origin', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4 },
                ],
            }),
            new EntityInfo({ ID: PROPOSALS_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY, BaseTable: 'AIAgentLearningCycleProposal', BaseView: 'vwAIAgentLearningCycleProposals' }),
            new EntityInfo({ ID: '44444444-4444-4444-8444-444444444440', Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
            new EntityInfo({ ID: '33333333-3333-4333-8333-999999999998', Name: 'MJ: Graph Contradiction Sweep Verdicts', BaseTable: 'GraphContradictionSweepVerdict', BaseView: 'vwGraphContradictionSweepVerdicts' }),
        ];

        const approveAuth = new AuthorizationInfo(
            { ID: 'auth-approve-3', Name: 'Graph: Approve Edges', ParentID: null, IsActive: true },
            { AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'ar-3', AuthorizationID: 'auth-approve-3', RoleID: 'role-ui', Type: 'Allow' })] } as unknown as IMetadataProvider,
        );
        let txDepth = 0;
        const makeDeleteProvider = (supportsTx: boolean): IMetadataProvider =>
            ({
                ProviderType: 'Database',
                Authorizations: [approveAuth],
                Entities: ents,
                EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
                EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
                QuoteIdentifier: (name: string) => `[${name}]`,
                ...(supportsTx
                    ? {
                          SupportsEntityTransactions: true,
                          BeginEntityTransaction: async () => {
                              const isNested = txDepth > 0;
                              txDepth++;
                              inTx = true;
                              return {
                                  IsNested: isNested,
                                  Commit: async () => {
                                      txDepth = Math.max(0, txDepth - 1);
                                      if (!isNested) {
                                          inTx = false;
                                          commits++;
                                      }
                                  },
                                  Rollback: async () => {
                                      txDepth = Math.max(0, txDepth - 1);
                                      if (!isNested) {
                                          inTx = false;
                                      }
                                  },
                              };
                          },
                      }
                    : { SupportsEntityTransactions: false }),
                RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
                    paramsList.map((p) => {
                        if (p.EntityName === PROPOSAL_LEDGER_ENTITY) {
                            return { Success: true, Results: [openProposal], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                        }
                        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                    }),
                InternalRunView: async (params: RunViewParams): Promise<RunViewResult> =>
                params.EntityName === 'MJ: Graphs'
                    ? { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            RunView: async (params?: RunViewParams): Promise<RunViewResult> =>
                params?.EntityName === 'MJ: Graphs'
                    ? { Success: true, Results: [{ ID: GRAPH_ID, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                RunQuery: vi.fn(),
                GetEntityObject: async (entityName: string) => {
                    if (entityName === AGENT_REQUESTS_ENTITY) {
                        return openRequest;
                    }
                    throw new Error(`Unexpected GetEntityObject '${entityName}'`);
                },
            }) as unknown as IMetadataProvider;
        const makeDeleteProviderWithProto = (supportsTx: boolean): IMetadataProvider => {
            const p = makeDeleteProvider(supportsTx);
            Object.setPrototypeOf(p, DatabaseProviderBase.prototype);
            return p;
        };

        // Non-transactional provider must be refused when referencing proposals exist
        await expect(
            DetachProposalReferencesForGraphTarget('Concept', CONCEPT_ID, owner, makeDeleteProviderWithProto(false)),
        ).rejects.toThrow(/without an entity-transaction-capable provider/);

        // Transactional concept delete rolls open proposal back AND cancels its open review request in same tx
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(MJGraphConceptEntity.prototype, 'Delete').mockResolvedValue(true);

        const concept = new MJGraphConceptEntityServer(ents[0]);
        Object.defineProperty(concept, 'ProviderToUse', { get: () => makeDeleteProviderWithProto(true), configurable: true });
        concept.ContextCurrentUser = owner;
        await concept.LoadFromData({
            ID: CONCEPT_ID,
            GraphID: GRAPH_ID,
            Status: 'Proposed',
            Origin: 'Inferred',
        });

        expect(await concept.Delete()).toBe(true);
        expect(commits).toBe(1);
        expect(proposalSavedInWithdrawAndDetach).toBe(true);
        expect(requestCanceledInWithdraw).toBe(true);
        expect(openProposal.Status).toBe('Rolled Back');
        expect(openProposal.AppliedGraphConceptID).toBeNull();
        expect(openRequest.Status).toBe('Canceled');
    });
});

describe('MJAIAgentLearningCycleProposalEntityServer (Findings 500, 501 & 508)', () => {
    const OTHER_GRAPH_ID = '11111111-1111-4111-8111-999999999999';
    const GRAPHS_ENTITY_ID = '44444444-4444-4444-8444-444444444440';
    const PERMS_ENTITY_ID = '44444444-4444-4444-8444-444444444449';
    const RETRACTED_EDGE_ID = '33333333-3333-4333-8333-999999999991';
    const RETRACTED_CONCEPT_ID = '22222222-2222-4222-8222-999999999991';
    const EXISTING_REQ_ID = '66666666-6666-4666-8666-666666666661';
    const proposer = makeUser('dddddddd-dddd-4ddd-8ddd-dddddddddddd');
    const readerOnly = makeUser('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function buildProposalServerEntities(): { readonly proposalEntityInfo: EntityInfo; readonly ents: EntityInfo[] } {
        const proposalEntityInfo = new EntityInfo({
            ID: PROPOSALS_ENTITY_ID,
            Name: PROPOSAL_LEDGER_ENTITY,
            BaseTable: 'AIAgentLearningCycleProposal',
            BaseView: 'vwAIAgentLearningCycleProposals',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            Fields: [
                { ID: 'p1', EntityID: PROPOSALS_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, AllowUpdateAPI: false },
                { ID: 'p2', EntityID: PROPOSALS_ENTITY_ID, Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2, AllowUpdateAPI: true },
                { ID: 'p3', EntityID: PROPOSALS_ENTITY_ID, Name: 'ProposalType', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3, AllowUpdateAPI: true },
                { ID: 'p4', EntityID: PROPOSALS_ENTITY_ID, Name: 'SamplerStrategy', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 4, AllowUpdateAPI: true },
                { ID: 'p5', EntityID: PROPOSALS_ENTITY_ID, Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 5, AllowUpdateAPI: true },
                { ID: 'p6', EntityID: PROPOSALS_ENTITY_ID, Name: 'Claim', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 6, AllowUpdateAPI: true },
                { ID: 'p7', EntityID: PROPOSALS_ENTITY_ID, Name: 'Rationale', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 7, AllowUpdateAPI: true },
                { ID: 'p8', EntityID: PROPOSALS_ENTITY_ID, Name: 'ProblemKey', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 8, AllowUpdateAPI: true },
                { ID: 'p9', EntityID: PROPOSALS_ENTITY_ID, Name: 'ProposedPayload', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 9, AllowUpdateAPI: true },
                { ID: 'p10', EntityID: PROPOSALS_ENTITY_ID, Name: 'ClaimHash', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 10, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p11', EntityID: PROPOSALS_ENTITY_ID, Name: 'UserID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 11, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p12', EntityID: PROPOSALS_ENTITY_ID, Name: 'ApprovalRequestID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 12, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p13', EntityID: PROPOSALS_ENTITY_ID, Name: 'PrimaryScopeEntityID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 13, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p14', EntityID: PROPOSALS_ENTITY_ID, Name: 'PrimaryScopeRecordID', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 14, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p15', EntityID: PROPOSALS_ENTITY_ID, Name: 'AppliedGraphConceptID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 15, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p16', EntityID: PROPOSALS_ENTITY_ID, Name: 'AppliedGraphEdgeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 16, AllowUpdateAPI: true, AllowsNull: true },
                { ID: 'p17', EntityID: PROPOSALS_ENTITY_ID, Name: 'SourceTrustCeiling', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 17, AllowUpdateAPI: true, AllowsNull: true },
            ],
        });
        const CHUNKS_ENTITY_ID = '44444444-4444-4444-8444-444444444443';
        const ents = [
            new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
            new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
            new EntityInfo({ ID: EDGES_ENTITY_ID, Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges' }),
            new EntityInfo({ ID: PERMS_ENTITY_ID, Name: 'MJ: Graph Permissions', BaseTable: 'GraphPermission', BaseView: 'vwGraphPermissions' }),
            new EntityInfo({
                ID: CHUNKS_ENTITY_ID,
                Name: 'MJ: Content Item Chunks',
                BaseTable: 'ContentItemChunk',
                BaseView: 'vwContentItemChunks',
                Fields: [{ ID: 'f-cc-id', EntityID: CHUNKS_ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
                Permissions: [{ ID: 'ep-cc-ui', EntityID: CHUNKS_ENTITY_ID, RoleID: 'role-ui', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            }),
            new EntityInfo({
                ID: 'e-citems',
                Name: 'MJ: Content Items',
                BaseTable: 'ContentItem',
                BaseView: 'vwContentItems',
                Fields: [{ ID: 'f-ci-id', EntityID: 'e-citems', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }],
                Permissions: [{ ID: 'ep-ci-ui', EntityID: 'e-citems', RoleID: 'role-ui', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            }),
            new EntityInfo({ ID: 'e-csrcs', Name: 'MJ: Content Sources', BaseTable: 'ContentSource', BaseView: 'vwContentSources' }),
            new EntityInfo({ ID: 'e-users', Name: 'MJ: Users', BaseTable: 'User', BaseView: 'vwUsers' }),
            new EntityInfo({ ID: 'e-psrc', Name: 'MJ: AI Agent Learning Cycle Proposal Sources', BaseTable: 'AIAgentLearningCycleProposalSource', BaseView: 'vwAIAgentLearningCycleProposalSources' }),
            new EntityInfo({ ID: 'e-req', Name: AGENT_REQUESTS_ENTITY, BaseTable: 'AIAgentRequest', BaseView: 'vwAIAgentRequests' }),
            proposalEntityInfo,
        ];
        return { proposalEntityInfo, ents };
    }

    function buildProposalServerRunView(
        savedRequests: Array<{ ID: string; Status: string; RequestTypeID: string; RequestType: string }>,
    ): (params: RunViewParams) => Promise<RunViewResult> {
        const CHUNK_ID = '55555555-5555-4555-8555-555555555555';
        const ok = (results: unknown[]): RunViewResult => ({
            Success: true,
            Results: results,
            RowCount: results.length,
            TotalRowCount: results.length,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        });
        return async (params: RunViewParams): Promise<RunViewResult> => {
            const filter = String(params.ExtraFilter ?? '');
            if (params.EntityName === 'MJ: Graphs') {
                return ok([{ ID: GRAPH_ID, ScopeEntityID: null, ScopeRecordID: null, LoadMode: 'OnDemand' }]);
            }
            if (params.EntityName === 'MJ: Graph Permissions') {
                return ok([
                    { ID: 'gp-1', GraphID: GRAPH_ID, UserID: proposer.ID, RoleID: null, PermissionLevel: 'Use' },
                    { ID: 'gp-2', GraphID: GRAPH_ID, UserID: readerOnly.ID, RoleID: null, PermissionLevel: 'Read' },
                ]);
            }
            if (params.EntityName === AGENT_REQUESTS_ENTITY) {
                const idMatch = /\[ID\] = '([^']+)'/.exec(filter);
                return ok(idMatch ? savedRequests.filter((r) => r.ID.toLowerCase() === idMatch[1].toLowerCase()) : savedRequests);
            }
            if (params.EntityName === 'MJ: Content Item Chunks') return ok([{ ID: CHUNK_ID, ContentItemID: '55555555-5555-4555-8555-555555555556' }]);
            if (params.EntityName === 'MJ: Content Items') {
                return ok([{ ID: '55555555-5555-4555-8555-555555555556', ContentSourceID: 'cs-501', ParentID: null, RootParentID: null, EntityRecordDocumentID: null }]);
            }
            if (params.EntityName === 'MJ: Content Sources') {
                return ok([{ ID: 'cs-501', Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, SourceTrustTier: 'Verified Active' } }) }]);
            }
            if (params.EntityName === 'MJ: Users') {
                return ok([{ ID: proposer.ID, Name: proposer.Name, Email: proposer.Email, Type: proposer.Type, IsActive: true }]);
            }
            return ok([]);
        };
    }

    function makeProposalServerProvider() {
        const { proposalEntityInfo, ents } = buildProposalServerEntities();
        const savedRequests: Array<{ ID: string; Status: string; RequestTypeID: string; RequestType: string }> = [
            {
                ID: EXISTING_REQ_ID,
                Status: 'Requested',
                RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
                RequestType: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
            },
        ];
        let reqSeq = 2;
        const runView = buildProposalServerRunView(savedRequests);

        const provider = {
            ProviderType: 'Database',
            Entities: ents,
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            QuoteIdentifier: (name: string) => `[${name}]`,
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({
                IsNested: false,
                Commit: async () => undefined,
                Rollback: async () => undefined,
            }),
            RunView: runView,
            RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
                Promise.all(paramsList.map((p) => runView(p))),
            GetEntityObject: async (entityName: string, user?: UserInfo) => {
                if (entityName === 'MJ: Graph Concepts') {
                    const obj = {
                        ID: '',
                        GraphID: '',
                        Status: 'Proposed' as MJGraphConceptEntity['Status'],
                        InnerLoad: async (key: { KeyValuePairs: Array<{ Value: unknown }> }) => {
                            const id = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
                            if (id === CONCEPT_ID.toLowerCase()) {
                                obj.ID = CONCEPT_ID;
                                obj.GraphID = GRAPH_ID;
                                obj.Status = 'Proposed';
                                return true;
                            }
                            if (id === RETRACTED_CONCEPT_ID.toLowerCase()) {
                                obj.ID = RETRACTED_CONCEPT_ID;
                                obj.GraphID = GRAPH_ID;
                                obj.Status = 'Deprecated';
                                return true;
                            }
                            return false;
                        },
                    };
                    return obj;
                }
                if (entityName === 'MJ: Graph Edges') {
                    const obj = {
                        ID: '',
                        GraphID: '',
                        Status: 'Proposed' as MJGraphEdgeEntity['Status'],
                        InnerLoad: async (key: { KeyValuePairs: Array<{ Value: unknown }> }) => {
                            const id = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
                            if (id === EDGE_ID.toLowerCase()) {
                                obj.ID = EDGE_ID;
                                obj.GraphID = GRAPH_ID;
                                obj.Status = 'Proposed';
                                return true;
                            }
                            if (id === RETRACTED_EDGE_ID.toLowerCase()) {
                                obj.ID = RETRACTED_EDGE_ID;
                                obj.GraphID = GRAPH_ID;
                                obj.Status = 'Rejected';
                                return true;
                            }
                            return false;
                        },
                    };
                    return obj;
                }
                if (entityName === AGENT_REQUESTS_ENTITY) {
                    const reqObj = {
                        ID: '',
                        Status: 'Requested',
                        RequestTypeID: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
                        NewRecord: () => {
                            reqObj.ID = `66666666-6666-4666-8666-66666666666${reqSeq++}`;
                        },
                        Save: async () => {
                            savedRequests.push({
                                ID: reqObj.ID,
                                Status: reqObj.Status,
                                RequestTypeID: reqObj.RequestTypeID,
                                RequestType: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                            });
                            return true;
                        },
                        LatestResult: null,
                    };
                    return reqObj;
                }
                if (entityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                    return {
                        ID: '',
                        NewRecord: () => undefined,
                        Save: async () => true,
                        LatestResult: null,
                    };
                }
                if (entityName === PROPOSAL_LEDGER_ENTITY) {
                    const p = new MJAIAgentLearningCycleProposalEntityServer(proposalEntityInfo, provider as unknown as IMetadataProvider);
                    p.ContextCurrentUser = user ?? proposer;
                    p.Save = async () => {
                        const val = await p.ValidateAsync();
                        if (!val.Success) {
                            return false;
                        }
                        if (!p.ID) {
                            p.ID = PROPOSAL_ID;
                        }
                        return true;
                    };
                    return p;
                }
                throw new Error(`Unexpected GetEntityObject '${entityName}'`);
            },
        } as unknown as IMetadataProvider;

        return { provider, proposalEntityInfo };
    }

    it('Finding 508: calling ValidateAsync() twice on a legitimate Draft edit succeeds both times, while tampering ClaimHash is still refused', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(proposer);
        const { provider, proposalEntityInfo } = makeProposalServerProvider();
        const draft = new MJAIAgentLearningCycleProposalEntityServer(proposalEntityInfo, provider);
        draft.ContextCurrentUser = proposer;
        await draft.LoadFromData({
            ID: PROPOSAL_ID,
            Status: 'Draft',
            UserID: proposer.ID,
            ProposalType: 'Create Canon Concept',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_ID,
            ProblemKey: 'canon:double-validate',
            Claim: 'Initial draft claim text',
            ClaimHash: 'a'.repeat(64),
            ApprovalRequestID: null,
        });

        draft.Claim = 'Updated legitimate draft claim text';
        const firstVal = await draft.ValidateAsync();
        expect(firstVal.Errors.map((e) => e.Message)).toEqual([]);
        expect(firstVal.Success).toBe(true);
        const hashAfterFirst = draft.ClaimHash;
        expect(hashAfterFirst).toHaveLength(64);
        expect(hashAfterFirst).not.toBe('a'.repeat(64));

        // Second ValidateAsync() on the exact same Draft edit MUST ALSO succeed (no ClaimHash self-refusal!)
        const secondVal = await draft.ValidateAsync();
        expect(secondVal.Errors.map((e) => e.Message)).toEqual([]);
        expect(secondVal.Success).toBe(true);
        expect(draft.ClaimHash).toBe(hashAfterFirst);

        // Tampering ClaimHash directly to a bogus value is STILL refused
        draft.ClaimHash = '0'.repeat(64);
        const tamperedVal = await draft.ValidateAsync();
        expect(tamperedVal.Success).toBe(false);
        expect(tamperedVal.Errors.some((e) => e.Message.includes('ClaimHash'))).toBe(true);
    });

    it('Finding 500: enforces target-graph authority, retracted-edge/concept rejection, and Use permission on create AND Draft updates', async () => {
        const { provider, proposalEntityInfo } = makeProposalServerProvider();

        // 1. Draft update trying to stamp a mismatched PrimaryScopeRecordID against AppliedGraphConceptID -> REFUSED
        const draft = new MJAIAgentLearningCycleProposalEntityServer(proposalEntityInfo, provider);
        draft.ContextCurrentUser = proposer;
        await draft.LoadFromData({
            ID: PROPOSAL_ID,
            Status: 'Draft',
            UserID: proposer.ID,
            ProposalType: 'Create Canon Concept',
            PrimaryScopeEntityID: GRAPHS_ENTITY_ID,
            PrimaryScopeRecordID: GRAPH_ID,
            AppliedGraphConceptID: CONCEPT_ID,
            ProblemKey: 'canon:draft-scope-mismatch',
            Claim: 'Claim',
            ClaimHash: 'a'.repeat(64),
        });
        draft.PrimaryScopeRecordID = OTHER_GRAPH_ID;
        const mismatchRes = await draft.ValidateAsync();
        expect(mismatchRes.Success).toBe(false);
        expect(mismatchRes.Errors.some((e) => e.Message.includes('does not match the target record'))).toBe(true);

        // 2. Create targeting a retracted edge (Status = 'Rejected') -> REFUSED
        const retractedEdgeProp = new MJAIAgentLearningCycleProposalEntityServer(proposalEntityInfo, provider);
        retractedEdgeProp.ContextCurrentUser = proposer;
        retractedEdgeProp.NewRecord();
        retractedEdgeProp.Status = 'Draft';
        retractedEdgeProp.ProposalType = 'Create Graph Edge';
        retractedEdgeProp.AppliedGraphEdgeID = RETRACTED_EDGE_ID;
        const retractedEdgeRes = await retractedEdgeProp.ValidateAsync();
        expect(retractedEdgeRes.Success).toBe(false);
        expect(retractedEdgeRes.Errors.some((e) => e.Message.includes('retracted'))).toBe(true);

        // 3. Draft update targeting a graph where user lacks Use permission (Read-only user) -> REFUSED
        const readOnlyDraft = new MJAIAgentLearningCycleProposalEntityServer(proposalEntityInfo, provider);
        readOnlyDraft.ContextCurrentUser = readerOnly;
        await readOnlyDraft.LoadFromData({
            ID: PROPOSAL_ID,
            Status: 'Draft',
            UserID: readerOnly.ID,
            ProposalType: 'Create Canon Concept',
            PrimaryScopeEntityID: null,
            PrimaryScopeRecordID: null,
            ProblemKey: 'canon:draft-no-use',
            Claim: 'New concept claim',
            ClaimHash: 'b'.repeat(64),
        });
        readOnlyDraft.PrimaryScopeEntityID = GRAPHS_ENTITY_ID;
        readOnlyDraft.PrimaryScopeRecordID = GRAPH_ID;
        const noUseRes = await readOnlyDraft.ValidateAsync();
        expect(noUseRes.Success).toBe(false);
        expect(noUseRes.Errors.some((e) => e.Message.includes('lacks Use permission'))).toBe(true);
    });

    it('Finding 501: refuses forged bind scope for pre-existing ApprovalRequestID and accepts real RecordCanonProposal creation', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(proposer);
        const { provider, proposalEntityInfo } = makeProposalServerProvider();

        // Raw RunWithAuthority with an existing open Canon request NOT created by the ledger in this scope -> REFUSED!
        const forgedBind = new MJAIAgentLearningCycleProposalEntityServer(proposalEntityInfo, provider);
        forgedBind.ContextCurrentUser = proposer;
        forgedBind.NewRecord();
        forgedBind.Status = 'Awaiting Approval';
        forgedBind.ApprovalRequestID = EXISTING_REQ_ID;
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                operationToken: EXISTING_REQ_ID,
            },
            async () => {
                const res = await forgedBind.ValidateAsync();
                expect(res.Success).toBe(false);
                expect(res.Errors.some((e) => e.Message.includes('does not match the review request created by the Canon proposal ledger'))).toBe(true);
            },
        );

        // Real RecordCanonProposal creates the request in the tx scope -> MJAIAgentLearningCycleProposalEntityServer accepts!
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Create Canon Concept',
                SamplerStrategy: 'Document Extraction',
                GraphID: GRAPH_ID,
                Title: 'Legitimate Ledger Bind',
                Claim: 'Legitimate ledger-bound claim',
                Rationale: 'Test',
                ProblemKey: 'canon:legit-ledger-bind',
                AppliedGraphConceptID: CONCEPT_ID,
                ProposedPayload: { graphId: GRAPH_ID, conceptId: CONCEPT_ID },
                Sources: [{ Kind: 'Record', EntityID: '44444444-4444-4444-8444-444444444443', RecordID: '55555555-5555-4555-8555-555555555555', Role: 'Other', TrustTier: 'Verified Active' }],
                ReviewRequest: {
                    RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                    RequestText: 'Canon proposal review required.',
                },
            },
            proposer,
            provider,
        );
        expect(recorded.ApprovalRequestID).toBeTruthy();
        expect(recorded.Proposal.ApprovalRequestID).toBe(recorded.ApprovalRequestID);
    });
});
