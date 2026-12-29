import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    EntityInfo,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    BaseGraphContributor,
    BaseGraphEdgeProvider,
    GraphContributorRegistry,
    GraphEngine,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    type GraphContributorQueryContext,
    type GraphContributorSourceRef,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { MJGlobal, UUIDSet } from '@memberjunction/global';
import {
    EnsureUserGraphForUser,
    FindMatchingUserGraphConcepts,
    ResolveUserGraphForUser,
    RetractUserGraphProvenance,
    UpsertUserGraphConcept,
    UpsertUserGraphOutboundEdge,
    UserScopedGraphService,
} from '../custom/graph/UserScopedGraphService';

const USERS_ENTITY_ID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6';
const GRAPHS_ENTITY_ID = '10000000-0000-4000-8000-000000000001';
const CONCEPTS_ENTITY_ID = '10000000-0000-4000-8000-000000000002';
const EDGES_ENTITY_ID = '10000000-0000-4000-8000-000000000003';
const EDGE_PROVIDERS_ENTITY_ID = '10000000-0000-4000-8000-000000000004';
const CRM_ACCOUNTS_ENTITY_ID = '10000000-0000-4000-8000-000000000005';
const USER_A_ID = 'AAAAAAAA-0000-4000-8000-000000000001';
const GRAPH_A_ID = '22222222-2222-4222-8222-000000000001';
const REVOKED_GRAPH_ID = '99999999-9999-4999-8999-000000000009';
const REVOKED_CONCEPT_ID = '88888888-8888-4888-8888-000000000008';

function makeEntities(): EntityInfo[] {
    return [
        new EntityInfo({ ID: USERS_ENTITY_ID, Name: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, BaseTable: 'User', BaseView: 'vwUsers' }),
        new EntityInfo({ ID: GRAPHS_ENTITY_ID, Name: 'MJ: Graphs', BaseTable: 'Graph', BaseView: 'vwGraphs' }),
        new EntityInfo({ ID: CONCEPTS_ENTITY_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
        new EntityInfo({ ID: EDGES_ENTITY_ID, Name: 'MJ: Graph Edges', BaseTable: 'GraphEdge', BaseView: 'vwGraphEdges' }),
        new EntityInfo({ ID: EDGE_PROVIDERS_ENTITY_ID, Name: 'MJ: Graph Edge Providers', BaseTable: 'GraphEdgeProvider', BaseView: 'vwGraphEdgeProviders' }),
        new EntityInfo({ ID: CRM_ACCOUNTS_ENTITY_ID, Name: 'CRM: Accounts', BaseTable: 'Account', BaseView: 'vwAccounts' }),
    ];
}

function makeUser(provider: IMetadataProvider): UserInfo {
    return new UserInfo(provider, {
        ID: USER_A_ID,
        Name: 'User A',
        Email: 'usera@icf-example.org',
        Type: 'User',
        IsActive: true,
    });
}

class OptionalContributor extends BaseGraphContributor {
    public readonly ContributorKey = 'OptionalTest';
    public readonly SourceEntityNames = ['MJ: Optional Items'] as const;
    public override readonly DerivedEdgeProvider = {
        DriverClass: 'UnregisteredOptionalProvider',
        Name: 'Optional Provider',
        Description: 'Best-effort provider whose class is not loaded.',
        DefaultConfiguration: {},
        Sequence: 30,
        Required: false,
    };

    public async ExtractQueryContext(_source: GraphContributorSourceRef): Promise<GraphContributorQueryContext | null> {
        return null;
    }
}

describe('UserScopedGraphService (Generalized User-Scoped Graph Engine)', () => {
    beforeEach(() => {
        GraphContributorRegistry.Instance.Clear();
    });

    afterEach(() => {
        GraphContributorRegistry.Instance.Clear();
        vi.restoreAllMocks();
    });

    it('provisions a user-scoped OnDemand graph and attaches built-in derived edge providers while skipping optional unloaded ones', async () => {
        GraphContributorRegistry.Instance.RegisterContributor(new OptionalContributor());

        const entities = makeEntities();
        const savedObjects: Array<Record<string, unknown>> = [];
        let edgeProvidersInEngine: Array<{ GraphID: string; DriverClass: string; IsActive: boolean }> = [];

        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Types') {
                    return { Success: true, Results: [{ ID: 'gt-personal', Name: 'Personal' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Providers') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                const obj: Record<string, unknown> = {
                    ID: entityName === 'MJ: Graphs' ? GRAPH_A_ID : 'ep-new-1',
                    Save: vi.fn(async () => true),
                };
                savedObjects.push(obj);
                return obj;
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(GraphEngine.Instance, 'EdgeProviders', 'get').mockImplementation(
            () => edgeProvidersInEngine as unknown as (typeof GraphEngine.Instance.EdgeProviders),
        );
        const configSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockImplementation(async () => {
            edgeProvidersInEngine = [{ GraphID: GRAPH_A_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true }];
        });

        const user = makeUser(provider);
        const res = await EnsureUserGraphForUser(provider, user);
        expect(res.ErrorMessage).toBeUndefined();
        expect(res.Graph?.ID).toBe(GRAPH_A_ID);
        expect(savedObjects.length).toBe(2); // 1 graph + 1 required InboxEntityLinkEdgeProvider (optional skipped)
        expect(savedObjects[0]?.LoadMode).toBe('OnDemand');
        expect(savedObjects[0]?.ScopeEntityID).toBe(USERS_ENTITY_ID);
        expect(savedObjects[0]?.ScopeRecordID).toBe(USER_A_ID.toLowerCase());
        expect(savedObjects[1]?.DriverClass).toBe('InboxEntityLinkEdgeProvider');
        expect(configSpy).toHaveBeenCalledWith(true, user, provider);
    });

    it('resolves existing user graph and upserts concepts + directed outbound edges with cache invalidation', async () => {
        const entities = makeEntities();
        const existingGraph = {
            ID: GRAPH_A_ID,
            ScopeEntityID: USERS_ENTITY_ID,
            ScopeRecordID: USER_A_ID,
            LoadMode: 'OnDemand',
            Status: 'Active',
        } as unknown as MJGraphEntity;

        const savedConcept = { ID: 'concept-1', Save: vi.fn(async () => true) };
        const savedEdge = { ID: 'edge-1', Save: vi.fn(async () => true) };

        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [existingGraph], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return { Success: true, Results: [{ ID: 'ct-ext', Name: 'ExternalDocument' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    return { Success: true, Results: [{ ID: 'et-sim', Name: 'SimilarIssue', GraphID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
            GetEntityObject: vi.fn(async (entityName: string) =>
                entityName === 'MJ: Graph Concepts' ? savedConcept : savedEdge,
            ),
        } as unknown as IMetadataProvider;

        const invSpy = vi.spyOn(GraphEngine.Instance, 'InvalidateUserGraphCaches').mockImplementation(() => {});
        const user = makeUser(provider);

        const resolved = await ResolveUserGraphForUser(provider, user);
        expect(resolved?.ID).toBe(GRAPH_A_ID);

        const cRes = await UpsertUserGraphConcept(provider, user, GRAPH_A_ID, {
            Name: 'Q4 Compliance Checklist',
            ConceptTypeName: 'ExternalDocument',
            Description: 'External Drive pointer',
        });
        expect(cRes.ConceptID).toBe('concept-1');
        expect(cRes.Created).toBe(true);
        expect((savedConcept as Record<string, unknown>).ConceptTypeID).toBe('ct-ext');

        const eRes = await UpsertUserGraphOutboundEdge(provider, user, GRAPH_A_ID, {
            SourceConceptID: 'concept-1',
            TargetEntityName: 'CRM: Accounts',
            TargetRecordID: 'acct-99',
            EdgeTypeName: 'SimilarIssue',
            Weight: 1.5, // Should clamp to 1.0
            Origin: 'Inferred',
            Status: 'Proposed',
        });
        expect(eRes.EdgeID).toBe('edge-1');
        expect((savedEdge as Record<string, unknown>).Weight).toBe(1);
        expect((savedEdge as Record<string, unknown>).Origin).toBe('Inferred');
        expect((savedEdge as Record<string, unknown>).Status).toBe('Proposed');
        expect(invSpy).toHaveBeenCalledWith(USER_A_ID);
    });

    it('finds matching concepts across pages and ranks exact matches first', async () => {
        const entities = makeEntities();
        const rows = [
            { ID: 'c-1', Name: 'Billing Notes', Description: 'General renewal notes', Synonyms: null },
            { ID: 'c-2', Name: 'Renewal Risk', Description: 'Exact concept match', Synonyms: null },
        ];
        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: rows,
                RowCount: rows.length,
                TotalRowCount: rows.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            })),
        } as unknown as IMetadataProvider;

        const seeds = await FindMatchingUserGraphConcepts(provider, makeUser(provider), GRAPH_A_ID, 'Renewal Risk');
        expect(seeds[0]?.RecordID).toBe('c-2');
    });

    it('retracts revoked graph/concept edges, prunes multi-source provenance, and preserves edges on indeterminate live checks', async () => {
        const entities = makeEntities();
        const acctRevoked = '33333333-3333-4333-8333-333333333333';
        const acctValid = '44444444-4444-4444-8444-444444444444';

        const edgeRevokedConcept = {
            ID: 'edge-del-concept',
            SourceEntityID: USERS_ENTITY_ID,
            SourceRecordID: USER_A_ID,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetRecordID: REVOKED_CONCEPT_ID,
            Attributes: null,
            Delete: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        } as unknown as MJGraphEdgeEntity;

        const edgePartialPrune = {
            ID: 'edge-prune',
            SourceEntityID: USERS_ENTITY_ID,
            SourceRecordID: USER_A_ID,
            TargetEntityID: CRM_ACCOUNTS_ENTITY_ID,
            TargetRecordID: 'acct-shared-1',
            Attributes: JSON.stringify({
                sources: [{ accountId: acctRevoked }, { accountId: acctValid }],
            }),
            Delete: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        } as unknown as MJGraphEdgeEntity;

        const edgeIndeterminate = {
            ID: 'edge-indet',
            SourceEntityID: USERS_ENTITY_ID,
            SourceRecordID: USER_A_ID,
            TargetEntityID: CRM_ACCOUNTS_ENTITY_ID,
            TargetRecordID: 'acct-transient-err',
            Attributes: null,
            Delete: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        } as unknown as MJGraphEdgeEntity;

        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: GRAPH_A_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: [{ ID: REVOKED_CONCEPT_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [edgeRevokedConcept, edgePartialPrune, edgeIndeterminate],
                        RowCount: 3,
                        TotalRowCount: 3,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(GraphEngine.Instance, 'InvalidateUserGraphCaches').mockImplementation(() => {});

        const outcome = await RetractUserGraphProvenance(provider, makeUser(provider), {
            RevokedGraphID: REVOKED_GRAPH_ID,
            ReconcileLiveAccess: true,
            VerifyAccountAccessBatch: async () => {
                const allowed = new UUIDSet();
                allowed.Add(acctValid);
                return { Success: true, AllowedAccountIDs: allowed };
            },
            VerifyLiveTargetAccess: async (_entId, recId) =>
                recId === 'acct-transient-err'
                    ? { Allowed: false, Indeterminate: true, Reason: 'Transient DB timeout' }
                    : { Allowed: true },
        });

        expect(outcome.RetractedCount).toBe(2); // 1 deleted (revoked concept) + 1 pruned (revoked account)
        expect(outcome.Success).toBe(false); // Indeterminate error surfaced for safe retry
        expect(outcome.ErrorMessage).toContain('Transient DB timeout');
        expect(edgeRevokedConcept.Delete).toHaveBeenCalledTimes(1);
        expect(edgePartialPrune.Save).toHaveBeenCalledTimes(1);
        expect(edgePartialPrune.Delete).not.toHaveBeenCalled();
        expect(edgeIndeterminate.Delete).not.toHaveBeenCalled();
    });

    it('keeps BaseGraphEdgeProvider registration intact for InboxEntityLinkEdgeProvider', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseGraphEdgeProvider, 'InboxEntityLinkEdgeProvider');
        expect(reg).toBeDefined();
    });

    it('M2/M3/M4/M5: preserves Rejected/Inferred edge state on upsert, rejects missing explicit ConceptTypeName, and ignores foreign-graph edge types', async () => {
        const entities = makeEntities();
        const existingRejectedEdge = {
            ID: 'edge-rej-1',
            Origin: 'Inferred',
            Status: 'Rejected',
            Weight: 0,
            Description: 'User dismissed',
            Save: vi.fn(async () => true),
        } as unknown as MJGraphEdgeEntity;

        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return { Success: true, Results: [{ ID: 'ct-1', Name: 'Entity' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    if (params.ExtraFilter?.includes('ForeignOnly')) {
                        return { Success: true, Results: [{ ID: 'et-foreign', Name: 'ForeignOnly', GraphID: REVOKED_GRAPH_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                    }
                    return { Success: true, Results: [{ ID: 'et-sim', Name: 'SimilarIssue', GraphID: null }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return { Success: true, Results: [existingRejectedEdge], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        vi.spyOn(GraphEngine.Instance, 'InvalidateUserGraphCaches').mockImplementation(() => {});
        const user = makeUser(provider);

        // M3: explicit non-existent ConceptTypeName returns an error instead of falling back.
        const missingType = await UpsertUserGraphConcept(provider, user, GRAPH_A_ID, {
            Name: 'Some Doc',
            ConceptTypeName: 'NonExistentType',
        });
        expect(missingType.ConceptID).toBeNull();
        expect(missingType.ErrorMessage).toContain('NonExistentType');

        // M4: edge type scoped to a different graph is rejected.
        const foreignEdge = await UpsertUserGraphOutboundEdge(provider, user, GRAPH_A_ID, {
            TargetEntityName: 'CRM: Accounts',
            TargetRecordID: 'acct-1',
            EdgeTypeName: 'ForeignOnly',
        });
        expect(foreignEdge.EdgeID).toBeNull();

        // M2: UpsertExisting without explicit Origin/Status preserves existing Rejected & Inferred state.
        const upserted = await UpsertUserGraphOutboundEdge(provider, user, GRAPH_A_ID, {
            TargetEntityName: 'CRM: Accounts',
            TargetRecordID: 'acct-1',
            EdgeTypeName: 'SimilarIssue',
            Description: 'Updated note',
            UpsertExisting: true,
        });
        expect(upserted.EdgeID).toBe('edge-rej-1');
        expect(upserted.Created).toBe(false);
        expect(existingRejectedEdge.Status).toBe('Rejected');
        expect(existingRejectedEdge.Origin).toBe('Inferred');
    });

    it('attaches contributor edge providers via System user for verified personal graph only, never elevating for non-owned graphs', async () => {
        const entities = makeEntities();
        const edgeProviderActors: string[] = [];
        let edgeProvidersInEngine: Array<{ GraphID: string; DriverClass: string; IsActive: boolean }> = [];

        const systemUser = new UserInfo(undefined, {
            ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
            Name: 'System',
            Email: 'system@memberjunction.org',
            Type: 'Owner',
            IsActive: true,
        });

        const provider = {
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Types') {
                    return { Success: true, Results: [{ ID: 'gt-personal', Name: 'Personal' }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Providers') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
            }),
            GetEntityObject: vi.fn(async (entityName: string, actor?: UserInfo) => {
                if (entityName === 'MJ: Graph Edge Providers') {
                    edgeProviderActors.push(actor?.ID ?? 'none');
                }
                return {
                    ID: entityName === 'MJ: Graphs' ? GRAPH_A_ID : 'ep-new-2',
                    Save: vi.fn(async () => true),
                };
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(UserScopedGraphService.Instance as unknown as { resolveSystemUser: (p: IMetadataProvider, f: UserInfo) => Promise<UserInfo> }, 'resolveSystemUser')
            .mockResolvedValue(systemUser);
        vi.spyOn(GraphEngine.Instance, 'EdgeProviders', 'get').mockImplementation(
            () => edgeProvidersInEngine as unknown as (typeof GraphEngine.Instance.EdgeProviders),
        );
        vi.spyOn(GraphEngine.Instance, 'Config').mockImplementation(async () => {
            edgeProvidersInEngine = [
                { GraphID: GRAPH_A_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true },
                { GraphID: REVOKED_GRAPH_ID, DriverClass: 'InboxEntityLinkEdgeProvider', IsActive: true },
            ];
        });

        const uiUser = makeUser(provider);
        const ensured = await EnsureUserGraphForUser(provider, uiUser);
        expect(ensured.Graph?.ID).toBe(GRAPH_A_ID);
        expect(edgeProviderActors).toEqual([systemUser.ID]);

        // Direct call for a graph not owned by `uiUser` must NOT elevate to System user.
        edgeProviderActors.length = 0;
        await UserScopedGraphService.Instance.EnsureEdgeProvidersReady(provider, uiUser, REVOKED_GRAPH_ID);
        expect(edgeProviderActors).toEqual([uiUser.ID]);
    });
});
