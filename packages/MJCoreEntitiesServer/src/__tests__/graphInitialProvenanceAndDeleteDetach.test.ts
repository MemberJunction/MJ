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
    EntityInfo,
    IMetadataProvider,
    RunViewParams,
    RunViewResult,
    ServerOperationScopeManager,
    UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    DetachProposalReferencesForGraphTarget,
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    GraphEngine,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    CheckInitialPipelineProvenanceSource,
    ClearInitialProvenanceConceptTokens,
    ExpireInitialProvenanceOperationToken,
    MarkInitialProvenanceFirstEdgeSaved,
    RecordInitialProvenanceConceptCreation,
} from '../custom/graphInitialProvenanceCheck';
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
            RunView: async (): Promise<RunViewResult> => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }),
            RunQuery: vi.fn(),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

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
            RunView: async (): Promise<RunViewResult> => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }),
            RunQuery: vi.fn(),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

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
                RunView: async (): Promise<RunViewResult> => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }),
                RunQuery: vi.fn(),
                GetEntityObject: async (entityName: string) => {
                    if (entityName === AGENT_REQUESTS_ENTITY) {
                        return openRequest;
                    }
                    throw new Error(`Unexpected GetEntityObject '${entityName}'`);
                },
            }) as unknown as IMetadataProvider;

        // Non-transactional provider must be refused when referencing proposals exist
        await expect(
            DetachProposalReferencesForGraphTarget('Concept', CONCEPT_ID, owner, makeDeleteProvider(false)),
        ).rejects.toThrow(/without an entity-transaction-capable provider/);

        // Transactional concept delete rolls open proposal back AND cancels its open review request in same tx
        vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(true);
        vi.spyOn(MJGraphConceptEntity.prototype, 'Delete').mockResolvedValue(true);

        const concept = new MJGraphConceptEntityServer(ents[0]);
        Object.defineProperty(concept, 'ProviderToUse', { get: () => makeDeleteProvider(true), configurable: true });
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
