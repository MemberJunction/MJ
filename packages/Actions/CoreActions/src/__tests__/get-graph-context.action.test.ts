/**
 * GetGraphContextAction is a thin wrapper over CanonGraphEngine/GraphEngine, so those engines (its
 * dependencies) are stubbed with spies and the tests check what the action asks of them and returns.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    AuditLogTypeInfo,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityInfo,
    ProviderBase,
    RegisterLogSink,
    UserInfo,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityRecordNameResult,
    type GetEntityObjectOptions,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type LogEntry,
    type PotentialDuplicateResponse,
    type ProviderType,
    type RecordDependency,
    type RecordMergeResult,
    type RunQueryResult,
    type RunViewResult,
    type ScoredCandidate,
    type TransactionGroupBase,
} from '@memberjunction/core';
import { ActionParam, RunActionParams } from '@memberjunction/actions-base';
import {
    CanonGraphEngine,
    GraphEngine,
    MJAuditLogEntity,
    MJGraphConceptEntity,
    type ConceptMatch,
    type ConceptResolution,
    type GraphNodeView,
    type GraphSubgraph,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    GRAPH_CONTEXT_AMBIGUOUS_AUDIT_TYPE,
    GRAPH_CONTEXT_NO_MATCH_AUDIT_TYPE,
    GetGraphContextAction,
    type GetGraphContextActionResult,
} from '../custom/data/get-graph-context.action';

const caller = { ID: 'u-1', Name: 'User 1', UserRoles: [{ UserID: 'u-1', RoleID: 'r-1', Role: 'Analyst' }] } as unknown as UserInfo;
const canon = { ID: 'g-canon', Name: 'MJ Canon', Status: 'Active', LoadMode: 'Preload' } as unknown as MJGraphEntity;
const concept: GraphNodeView = { Key: 'k-c', EntityName: 'MJ: Graph Concepts', RecordID: 'c-open-ar', Label: 'Open AR', Icon: null, Description: 'Unpaid invoices' };
const openOrders: GraphNodeView = { Key: 'k-o', EntityName: 'MJ: Graph Concepts', RecordID: 'c-open-orders', Label: 'Open Orders', Icon: null, Description: null };
const subgraph: GraphSubgraph = {
    Nodes: [concept, { Key: 'k-v', EntityName: 'MJ: Entity Alternate Base Views', RecordID: 'abv-1', Label: 'Invoices.vwInvoicesOpen', Icon: null, Description: null }],
    Edges: [],
};

function match(node: GraphNodeView, score = 1, kind: ConceptMatch['Kind'] = 'Exact'): ConceptMatch {
    return { Node: node, Score: score, Kind: kind };
}

function matched(...nodes: GraphNodeView[]): ConceptResolution {
    return { Status: 'Matched', Matches: nodes.map((n) => match(n)), Candidates: [] };
}

class MinimalCanonMetadataProvider extends ProviderBase {
    private readonly entitiesList: EntityInfo[];

    constructor(entities: EntityInfo[]) {
        super();
        this.entitiesList = entities;
    }

    public override get Entities(): EntityInfo[] {
        return this.entitiesList;
    }

    public override EntityByName(entityName: string): EntityInfo | undefined {
        const lower = entityName.trim().toLowerCase();
        return this.entitiesList.find((e) => e.Name.toLowerCase() === lower);
    }

    public override EntityByID(entityID: string): EntityInfo | undefined {
        const lower = entityID.trim().toLowerCase();
        return this.entitiesList.find((e) => e.ID.toLowerCase() === lower);
    }

    public override async GetEntityObject<T extends BaseEntity>(): Promise<T> {
        throw new Error('MinimalCanonMetadataProvider: GetEntityObject not used');
    }

    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): null { return null; }
    public get InstanceConnectionString(): string { return ''; }
    public get LocalStorageProvider(): ILocalStorageProvider { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected get AllowRefresh(): boolean { return false; }
    protected get Metadata(): IMetadataProvider { return this; }
    protected InternalGetEntityRecordName(): Promise<string> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public GetRecordFavoriteStatus(): Promise<boolean> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public SetRecordFavoriteStatus(): Promise<void> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected InternalRunView<T>(): Promise<RunViewResult<T>> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected InternalRunViews<T>(): Promise<RunViewResult<T>[]> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected InternalRunQuery(): Promise<RunQueryResult> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected InternalRunQueries(): Promise<RunQueryResult[]> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected InternalExecuteQueryFromSpec(): Promise<RunQueryResult> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    protected GetCurrentUser(): Promise<UserInfo> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public GetRecordDependencies(): Promise<RecordDependency[]> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public MergeRecords(): Promise<RecordMergeResult> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public GetDatasetByName(): Promise<DatasetResultType> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('MinimalCanonMetadataProvider: not used'); }
    public CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('MinimalCanonMetadataProvider: not used'); }
}

class TestableGetGraphContextAction extends GetGraphContextAction {
    public async RunForTest(params: RunActionParams): Promise<GetGraphContextActionResult> {
        return this.InternalRunAction(params);
    }
}

function run(params: Array<{ Name: string; Value: unknown }>): Promise<GetGraphContextActionResult> {
    return new TestableGetGraphContextAction().RunForTest({
        ContextUser: caller,
        Params: params.map((p) => ({ ...p, Type: 'Input' as const })),
    } as unknown as RunActionParams);
}

describe('GetGraphContextAction', () => {
    let subgraphSpy: ReturnType<typeof vi.spyOn>;
    let resolveSpy: ReturnType<typeof vi.spyOn>;
    let ensureSpy: ReturnType<typeof vi.spyOn>;
    let readableGraphsSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.restoreAllMocks();
        ensureSpy = vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        readableGraphsSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockImplementation(async (names?: readonly string[]) => {
            if (!names) {
                return [canon];
            }
            return names.some((n) => n.toLowerCase() === 'mj canon') ? [canon] : [];
        });
        resolveSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveConcepts').mockResolvedValue(matched(concept));
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((name: string) => (name.toLowerCase() === 'mj canon' ? canon : undefined));
        vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockImplementation(async (name: string) => (name.toLowerCase() === 'mj canon' ? canon : undefined));
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'EnsureGraphsConceptsLoaded').mockResolvedValue(undefined);
        vi.spyOn(GraphEngine.Instance, 'EnsureGraphConceptsLoaded').mockResolvedValue([]);
        vi.spyOn(GraphEngine.Instance, 'ConceptsForGraph').mockReturnValue([]);
        vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockResolvedValue(
            new Map([['mj: graphs:g-canon', { Key: 'mj: graphs:g-canon', EntityName: 'MJ: Graphs', RecordID: 'g-canon', Label: 'MJ Canon', Icon: null, Description: null }]]),
        );
        subgraphSpy = vi.spyOn(GraphEngine.Instance, 'Subgraph').mockResolvedValue(subgraph);
        vi.spyOn(GraphEngine.Instance, 'DescribeForPrompt').mockReturnValue('### Semantic Graph Context');
    });

    it('expands from a question as the caller and returns the subgraph and prompt text', async () => {
        const result = await run([{ Name: 'Question', Value: 'What is Unpaid Invoices?' }, { Name: 'MaxNodes', Value: 5000 }, { Name: 'Depth', Value: 9 }]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(result.Resolution).toBe('Matched');
        expect(result.NodeCount).toBe(2);
        expect(ensureSpy).toHaveBeenCalledWith(caller, undefined);
        expect(resolveSpy).toHaveBeenCalledWith('What is Unpaid Invoices?', caller, {
            GraphNames: ['MJ Canon'],
            IncludeProposed: false,
            AsOfDate: expect.any(Date),
            provider: undefined,
        });
        const [graphName, seeds, options, user, provider] = subgraphSpy.mock.calls[0];
        expect(graphName).toBe('MJ Canon');
        expect(seeds).toEqual([{ EntityName: 'MJ: Graph Concepts', EntityID: undefined, RecordID: 'c-open-ar' }]);
        expect(options).toMatchObject({ Depth: 4, MaxNodes: 200 });
        expect(user).toBe(caller);
        expect(provider).toBeUndefined(); // the action's own provider (none in this test) carries the reads
    });

    it('asks for proposed concepts only when IncludeProposed is set, for the seeds and the traversal alike', async () => {
        await run([{ Name: 'Question', Value: 'Open AR' }, { Name: 'IncludeProposed', Value: true }]);
        expect(resolveSpy).toHaveBeenCalledWith('Open AR', caller, {
            GraphNames: ['MJ Canon'],
            IncludeProposed: true,
            AsOfDate: expect.any(Date),
            provider: undefined,
        });
        expect(subgraphSpy.mock.calls[0][2]).toMatchObject({ IncludeProposed: true });
    });

    it('takes record seeds from plain objects (either casing) and ignores arrays and scalars', async () => {
        await run([{ Name: 'Seeds', Value: [{ entityName: 'Accounts', recordId: 'a-1' }, ['Accounts', 'a-2'], 42] }]);
        expect(subgraphSpy.mock.calls[0][1]).toEqual([{ EntityName: 'Accounts', EntityID: undefined, RecordID: 'a-1' }]);
    });

    it('resolves string concept seeds through ResolveConcepts scoped to the requested graph rather than picking a same-named concept from another graph', async () => {
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([
            { ID: '11111111-1111-4111-8111-111111111111', GraphID: 'g-other', Name: 'Open AR', Status: 'Deprecated' },
            { ID: '22222222-2222-4222-8222-222222222222', GraphID: 'g-canon', Name: 'Open AR', Status: 'Approved' },
        ] as unknown as typeof GraphEngine.Instance.Concepts);
        const result = await run([{ Name: 'Seeds', Value: ['Open AR', '11111111-1111-4111-8111-111111111111'] }]);
        expect(result.Success).toBe(true);
        expect(resolveSpy).toHaveBeenCalledTimes(2);
        expect(subgraphSpy.mock.calls[0][1]).toEqual([{ EntityName: 'MJ: Graph Concepts', EntityID: undefined, RecordID: 'c-open-ar' }]);
    });

    it('skips non-visible concept ID seeds without calling Subgraph or ResolveConcepts', async () => {
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([
            { ID: '33333333-3333-4333-8333-333333333333', GraphID: 'g-canon', Name: 'Draft Concept', Status: 'Proposed' },
            { ID: '44444444-4444-4444-8444-444444444444', GraphID: 'g-canon', Name: 'Old Concept', Status: 'Deprecated' },
        ] as unknown as typeof GraphEngine.Instance.Concepts);
        const hidden = await run([{ Name: 'Seeds', Value: ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'] }]);
        expect(hidden.Success).toBe(true);
        expect(hidden.ResultCode).toBe('NO_MATCH');
        expect(resolveSpy).not.toHaveBeenCalled();
        expect(subgraphSpy).not.toHaveBeenCalled();

        const withProposed = await run([{ Name: 'Seeds', Value: ['33333333-3333-4333-8333-333333333333'] }, { Name: 'IncludeProposed', Value: true }]);
        expect(withProposed.ResultCode).toBe('SUCCESS');
        expect(subgraphSpy.mock.calls[0][1]).toEqual([{ EntityName: 'MJ: Graph Concepts', RecordID: '33333333-3333-4333-8333-333333333333' }]);
    });

    it('reports AMBIGUOUS_CONCEPT with candidate retry guidance (RecordID or GraphName) and still returns their context (Finding 65)', async () => {
        const candidates = [match(concept, 0.9, 'Partial'), match(openOrders, 0.9, 'Partial')];
        resolveSpy.mockResolvedValue({ Status: 'Ambiguous', Matches: candidates, Candidates: candidates });
        const result = await run([{ Name: 'Question', Value: 'open' }]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('AMBIGUOUS_CONCEPT');
        expect(result.Resolution).toBe('Ambiguous');
        expect(result.Candidates?.map((c) => c.Node.Label)).toEqual(['Open AR', 'Open Orders']);
        expect(result.Message).toContain('"Open AR", "Open Orders"');
        expect(result.Message).toContain('RecordID');
        expect(result.Message).toContain('GraphName');
        expect(result.Message).not.toContain("concept's name");
        expect(subgraphSpy.mock.calls[0][1]).toHaveLength(2);
    });

    it('reports NO_MATCH without naming unrequested graphs when nothing the caller can see matches (Finding 66)', async () => {
        resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
        const result = await run([{ Name: 'Question', Value: 'zebra crossings' }]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('NO_MATCH');
        expect(result.NodeCount).toBe(0);
        expect(result.Message).not.toContain('MJ Canon');
        expect(subgraphSpy).not.toHaveBeenCalled();
    });

    it('fails with GRAPH_NOT_FOUND for an unknown or inactive graph instead of traversing anything', async () => {
        const result = await run([{ Name: 'GraphName', Value: 'No Such Graph' }, { Name: 'Question', Value: 'Open AR' }]);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(subgraphSpy).not.toHaveBeenCalled();
    });

    it('fails closed with GRAPH_NOT_FOUND on explicitly blank or whitespace GraphName and empty GraphNames instead of defaulting to MJ Canon', async () => {
        for (const blankValue of ['', '   ']) {
            const result = await run([
                { Name: 'GraphName', Value: blankValue },
                { Name: 'Question', Value: 'Open AR' },
            ]);
            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
            expect(resolveSpy).not.toHaveBeenCalled();
            expect(subgraphSpy).not.toHaveBeenCalled();
        }

        for (const emptyMulti of [[], '']) {
            const result = await run([
                { Name: 'GraphNames', Value: emptyMulti },
                { Name: 'Question', Value: 'Open AR' },
            ]);
            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
            expect(resolveSpy).not.toHaveBeenCalled();
            expect(subgraphSpy).not.toHaveBeenCalled();
        }
    });

    it('treats null GraphName as unset so every active Canon graph is searched (no default graph, D52)', async () => {
        const result = await run([
            { Name: 'GraphName', Value: null },
            { Name: 'Question', Value: 'Open AR' },
        ]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(resolveSpy).toHaveBeenCalledWith('Open AR', caller, {
            GraphNames: ['MJ Canon'],
            IncludeProposed: false,
            AsOfDate: expect.any(Date),
            provider: undefined,
        });
        expect(subgraphSpy.mock.calls[0][0]).toBe('MJ Canon');
    });

    it('with no graph given, searches every active Canon graph the caller can read via ResolveReadableActiveGraphs (D52 / Findings 53, 66)', async () => {
        const finance = { ID: 'g-fin', Name: 'Finance', Status: 'Active', LoadMode: 'Preload' } as unknown as MJGraphEntity;
        readableGraphsSpy.mockResolvedValue([canon, finance]);
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((name: string) => {
            const lower = name.toLowerCase();
            return lower === 'mj canon' ? canon : lower === 'finance' ? finance : undefined;
        });
        await run([{ Name: 'Question', Value: 'Open AR' }]);
        expect(readableGraphsSpy).toHaveBeenCalledWith(undefined, caller, { Provider: undefined });
        expect(resolveSpy).toHaveBeenCalledWith('Open AR', caller, {
            GraphNames: ['MJ Canon', 'Finance'],
            IncludeProposed: false,
            AsOfDate: expect.any(Date),
            provider: undefined,
        });
    });

    it('returns MISSING_PARAMETER when neither Question nor Seeds is provided', async () => {
        const result = await run([]);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('MISSING_PARAMETER');
    });

    describe('gap alert audit logging', () => {
        const noMatchTypeId = 'F2E5EE87-3E3D-457C-A2EB-C9A6F1159FAE';
        const ambiguousTypeId = '92ECF642-462D-4795-B38E-73645C92F77E';
        const graphsEntityId = 'E1000001-0000-4000-8000-000000000001';
        const auditLogsEntityId = 'E1000002-0000-4000-8000-000000000002';
        const conceptsEntityId = 'E1000003-0000-4000-8000-000000000003';

        type GapAlertParamValue = string | number | boolean | string[];

        interface ParsedGapAlertCandidate {
            Name: string;
            RecordID: string;
            Description: string | null;
            Score: number;
        }

        interface ParsedGapAlertDetails {
            graphName: string;
            question: string | null;
            resolution: 'NO_MATCH' | 'AMBIGUOUS_CONCEPT';
            candidates: ParsedGapAlertCandidate[];
            userId: string;
        }

        interface CapturedAuditRow {
            UserID?: string;
            AuditLogTypeID?: string;
            Status?: string;
            EntityID?: string | null;
            RecordID?: string | null;
            Description?: string | null;
            Details?: string | null;
            NewRecordCalled: boolean;
            SaveCalled: boolean;
            WriterUser?: UserInfo;
        }

        const auditLogsEntityInfo = new EntityInfo({
            ID: auditLogsEntityId,
            Name: 'MJ: Audit Logs',
            EntityFields: [
                { ID: 'A1', EntityID: auditLogsEntityId, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'A2', EntityID: auditLogsEntityId, Name: 'UserID', Type: 'uniqueidentifier', Sequence: 2 },
                { ID: 'A3', EntityID: auditLogsEntityId, Name: 'AuditLogTypeID', Type: 'uniqueidentifier', Sequence: 3 },
                { ID: 'A4', EntityID: auditLogsEntityId, Name: 'Status', Type: 'nvarchar', Sequence: 4 },
                { ID: 'A5', EntityID: auditLogsEntityId, Name: 'EntityID', Type: 'uniqueidentifier', Sequence: 5 },
                { ID: 'A6', EntityID: auditLogsEntityId, Name: 'RecordID', Type: 'nvarchar', Sequence: 6 },
                { ID: 'A7', EntityID: auditLogsEntityId, Name: 'Description', Type: 'nvarchar', Sequence: 7 },
                { ID: 'A8', EntityID: auditLogsEntityId, Name: 'Details', Type: 'nvarchar', Sequence: 8 },
            ],
        });

        const graphConceptsEntityInfo = new EntityInfo({
            ID: conceptsEntityId,
            Name: 'MJ: Graph Concepts',
            EntityFields: [
                { ID: 'C1', EntityID: conceptsEntityId, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
                { ID: 'C2', EntityID: conceptsEntityId, Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 },
                { ID: 'C3', EntityID: conceptsEntityId, Name: 'Name', Type: 'nvarchar', Sequence: 3 },
                { ID: 'C4', EntityID: conceptsEntityId, Name: 'Status', Type: 'nvarchar', Sequence: 4 },
            ],
        });

        class TestAuditMetadataProvider extends ProviderBase {
            private readonly auditTypesList: AuditLogTypeInfo[];
            private readonly graphsEntity: EntityInfo;
            private readonly createAuditEntity: (entityName: string, writer?: UserInfo) => Promise<MJAuditLogEntity>;

            constructor(
                auditTypes: AuditLogTypeInfo[],
                graphsEntity: EntityInfo,
                createAuditEntity: (entityName: string, writer?: UserInfo) => Promise<MJAuditLogEntity>,
            ) {
                super();
                this.auditTypesList = auditTypes;
                this.graphsEntity = graphsEntity;
                this.createAuditEntity = createAuditEntity;
            }

            public override get AuditLogTypes(): AuditLogTypeInfo[] {
                return this.auditTypesList;
            }

            public override EntityByName(entityName: string): EntityInfo | undefined {
                return entityName === 'MJ: Graphs' ? this.graphsEntity : undefined;
            }

            public override async GetEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T>;
            public override async GetEntityObject<T extends BaseEntity>(entityName: string, options: GetEntityObjectOptions, contextUser?: UserInfo): Promise<T>;
            public override async GetEntityObject<T extends BaseEntity>(entityName: string, loadKey: CompositeKey, contextUser?: UserInfo): Promise<T>;
            public override async GetEntityObject<T extends BaseEntity>(
                entityName: string,
                loadKeyOrOptionsOrContextUser?: CompositeKey | GetEntityObjectOptions | UserInfo,
                contextUser?: UserInfo,
            ): Promise<T> {
                const writer =
                    loadKeyOrOptionsOrContextUser instanceof CompositeKey ||
                    (loadKeyOrOptionsOrContextUser != null && 'SkipNewRecord' in loadKeyOrOptionsOrContextUser)
                        ? contextUser
                        : loadKeyOrOptionsOrContextUser;
                const entity = await this.createAuditEntity(entityName, writer);
                return entity as BaseEntity as T;
            }

            public get ProviderType(): ProviderType {
                return 'Database';
            }
            public get DatabaseConnection(): null {
                return null;
            }
            public get InstanceConnectionString(): string {
                return '';
            }
            public get LocalStorageProvider(): ILocalStorageProvider {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected get AllowRefresh(): boolean {
                return false;
            }
            protected get Metadata(): IMetadataProvider {
                return this;
            }
            protected InternalGetEntityRecordName(): Promise<string> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public GetRecordFavoriteStatus(): Promise<boolean> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public SetRecordFavoriteStatus(): Promise<void> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected InternalRunView<T>(): Promise<RunViewResult<T>> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected InternalRunViews<T>(): Promise<RunViewResult<T>[]> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected InternalRunQuery(): Promise<RunQueryResult> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected InternalRunQueries(): Promise<RunQueryResult[]> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            protected GetCurrentUser(): Promise<UserInfo> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public GetRecordDependencies(): Promise<RecordDependency[]> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public MergeRecords(): Promise<RecordMergeResult> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public GetDatasetByName(): Promise<DatasetResultType> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
            public CreateTransactionGroup(): Promise<TransactionGroupBase> {
                throw new Error('TestAuditMetadataProvider: not used');
            }
        }

        function createAuditProvider(options?: {
            auditTypes?: AuditLogTypeInfo[];
            saveResult?: boolean;
            saveError?: Error;
            getEntityError?: Error;
            completeMessage?: string;
        }): { provider: IMetadataProvider; savedRows: CapturedAuditRow[]; getEntitySpy: ReturnType<typeof vi.spyOn> } {
            const savedRows: CapturedAuditRow[] = [];
            const auditTypes = options?.auditTypes ?? [
                new AuditLogTypeInfo({ ID: noMatchTypeId, Name: GRAPH_CONTEXT_NO_MATCH_AUDIT_TYPE, Description: 'No match gap alert' }),
                new AuditLogTypeInfo({ ID: ambiguousTypeId, Name: GRAPH_CONTEXT_AMBIGUOUS_AUDIT_TYPE, Description: 'Ambiguous concept gap alert' }),
            ];
            const graphsEntity = new EntityInfo({
                ID: graphsEntityId,
                Name: 'MJ: Graphs',
                Permissions: [{ EntityID: graphsEntityId, RoleID: 'r-1', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            });

            const provider = new TestAuditMetadataProvider(auditTypes, graphsEntity, async (_entityName, writer) => {
                if (options?.getEntityError) {
                    throw options.getEntityError;
                }
                const auditLog = new MJAuditLogEntity(auditLogsEntityInfo);
                let newRecordCalled = false;
                let saveCalled = false;
                const origNewRecord = auditLog.NewRecord.bind(auditLog);
                vi.spyOn(auditLog, 'NewRecord').mockImplementation(() => {
                    newRecordCalled = true;
                    return origNewRecord();
                });
                const failedSaveResult = new BaseEntityResult(false, options?.completeMessage ?? 'save failed');
                vi.spyOn(auditLog, 'LatestResult', 'get').mockReturnValue(failedSaveResult);
                vi.spyOn(auditLog, 'Save').mockImplementation(async () => {
                    saveCalled = true;
                    if (options?.saveError) {
                        throw options.saveError;
                    }
                    if (options?.saveResult === false) {
                        return false;
                    }
                    savedRows.push({
                        UserID: auditLog.UserID,
                        AuditLogTypeID: auditLog.AuditLogTypeID,
                        Status: auditLog.Status,
                        EntityID: auditLog.EntityID,
                        RecordID: auditLog.RecordID,
                        Description: auditLog.Description,
                        Details: auditLog.Details,
                        NewRecordCalled: newRecordCalled,
                        SaveCalled: saveCalled,
                        WriterUser: writer,
                    });
                    return true;
                });
                return auditLog;
            });

            const getEntitySpy = vi.spyOn(provider, 'GetEntityObject');
            return { provider, savedRows, getEntitySpy };
        }

        function runWithProvider(
            params: Array<{ Name: string; Value: GapAlertParamValue }>,
            provider: IMetadataProvider | undefined,
        ): Promise<GetGraphContextActionResult> {
            const actionParams = new RunActionParams();
            actionParams.ContextUser = caller;
            actionParams.Provider = provider;
            actionParams.Params = params.map((p) => {
                const param = new ActionParam();
                param.Name = p.Name;
                param.Value = p.Value;
                param.Type = 'Input';
                return param;
            });
            return new TestableGetGraphContextAction().RunForTest(actionParams);
        }

        async function captureWarnings(fn: () => Promise<GetGraphContextActionResult>): Promise<{ result: GetGraphContextActionResult; warnings: LogEntry[] }> {
            const warnings: LogEntry[] = [];
            const unsubscribe = RegisterLogSink((entry) => {
                if (entry.severity === 'warning') {
                    warnings.push(entry);
                }
            });
            try {
                const result = await fn();
                return { result, warnings };
            } finally {
                unsubscribe();
            }
        }

        it('logs a Graph Context No Match audit row with full payload structure on NO_MATCH', async () => {
            const systemUser = new UserInfo(null, { ID: 'sys-1', Name: 'System' });
            vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
            resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
            const { provider, savedRows } = createAuditProvider();

            const result = await runWithProvider([{ Name: 'Question', Value: 'What is Net Churn Velocity?' }], provider);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(savedRows).toHaveLength(1);
            const row = savedRows[0];
            expect(row.NewRecordCalled).toBe(true);
            expect(row.SaveCalled).toBe(true);
            expect(row.WriterUser).toBe(systemUser);
            expect(row.UserID).toBe(caller.ID);
            expect(row.AuditLogTypeID).toBe(noMatchTypeId);
            expect(row.Status).toBe('Success');
            expect(row.EntityID).toBe(graphsEntityId);
            expect(row.RecordID).toBe(canon.ID);
            expect(row.Description).toContain('NO_MATCH');
            expect(row.Description).toContain('MJ Canon');
            const details = JSON.parse(row.Details ?? '{}') as ParsedGapAlertDetails;
            expect(details).toEqual({
                graphName: 'MJ Canon',
                question: 'What is Net Churn Velocity?',
                resolution: 'NO_MATCH',
                candidates: [],
                userId: caller.ID,
            });
        });

        it('logs a Graph Context Ambiguous Concept audit row with candidates on AMBIGUOUS_CONCEPT', async () => {
            vi.spyOn(UserCache.Instance, 'UserByID').mockReturnValue(undefined);
            const candidates = [match(concept, 0.9, 'Partial'), match(openOrders, 0.9, 'Partial')];
            resolveSpy.mockResolvedValue({ Status: 'Ambiguous', Matches: candidates, Candidates: candidates });
            const { provider, savedRows } = createAuditProvider();

            const result = await runWithProvider([{ Name: 'Question', Value: 'open' }], provider);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('AMBIGUOUS_CONCEPT');
            expect(savedRows).toHaveLength(1);
            const row = savedRows[0];
            expect(row.WriterUser).toBe(caller);
            expect(row.UserID).toBe(caller.ID);
            expect(row.AuditLogTypeID).toBe(ambiguousTypeId);
            expect(row.Status).toBe('Success');
            expect(row.EntityID).toBe(graphsEntityId);
            expect(row.RecordID).toBe(canon.ID);
            const details = JSON.parse(row.Details ?? '{}') as ParsedGapAlertDetails;
            expect(details).toEqual({
                graphName: 'MJ Canon',
                question: 'open',
                resolution: 'AMBIGUOUS_CONCEPT',
                candidates: [
                    { RecordID: 'c-open-ar', Score: 0.9 },
                    { RecordID: 'c-open-orders', Score: 0.9 },
                ],
                userId: caller.ID,
            });
            // Finding #22: audit log must never copy concept names or descriptions outside graph access rules
            expect(row.Details).not.toContain('Open AR');
            expect(row.Details).not.toContain('Unpaid invoices');
            expect(row.Details).not.toContain('Open Orders');
        });

        it('caps long caller-supplied question text stored in AuditLog.Details', async () => {
            resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
            const { provider, savedRows } = createAuditProvider();
            const longQuestion = 'Q'.repeat(1200);

            const result = await runWithProvider([{ Name: 'Question', Value: longQuestion }], provider);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(savedRows).toHaveLength(1);
            const details = JSON.parse(savedRows[0].Details ?? '{}') as ParsedGapAlertDetails;
            expect(details.question?.length).toBe(500);
        });

        it('returns ACCESS_DENIED / NoAccess when explicit graph is unreadable, and NO_MATCH with no names when unscoped and zero graphs are readable (Finding 66)', async () => {
            readableGraphsSpy.mockResolvedValue([]);
            const { provider, savedRows, getEntitySpy } = createAuditProvider();

            const explicitDenied = await runWithProvider(
                [
                    { Name: 'GraphName', Value: 'MJ Canon' },
                    { Name: 'Question', Value: 'secret graph question' },
                ],
                provider,
            );
            expect(explicitDenied.Success).toBe(true);
            expect(explicitDenied.ResultCode).toBe('ACCESS_DENIED');
            expect(explicitDenied.Resolution).toBe('NoAccess');
            expect(explicitDenied.Message).toContain('MJ Canon');
            expect(explicitDenied.NodeCount).toBe(0);
            expect(getEntitySpy).not.toHaveBeenCalled();
            expect(savedRows).toHaveLength(0);

            const unscopedNoReadable = await runWithProvider([{ Name: 'Question', Value: 'secret graph question' }], provider);
            expect(unscopedNoReadable.Success).toBe(true);
            expect(unscopedNoReadable.ResultCode).toBe('NO_MATCH');
            expect(unscopedNoReadable.Resolution).toBe('NoMatch');
            expect(unscopedNoReadable.Message).not.toContain('MJ Canon');
            expect(unscopedNoReadable.NodeCount).toBe(0);
            expect(getEntitySpy).not.toHaveBeenCalled();
            expect(savedRows).toHaveLength(0);
        });

        it('emits nothing to MJ: Audit Logs when the question resolves to a normal match', async () => {
            const { provider, savedRows, getEntitySpy } = createAuditProvider();

            const result = await runWithProvider([{ Name: 'Question', Value: 'What is Open AR?' }], provider);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
            expect(result.Resolution).toBe('Matched');
            expect(getEntitySpy).not.toHaveBeenCalled();
            expect(savedRows).toHaveLength(0);
        });

        it('logs question as null when NO_MATCH occurs from explicit Seeds without Question', async () => {
            const hiddenConcept = new MJGraphConceptEntity(graphConceptsEntityInfo);
            hiddenConcept.ID = '33333333-3333-4333-8333-333333333333';
            hiddenConcept.GraphID = 'g-canon';
            hiddenConcept.Name = 'Hidden';
            hiddenConcept.Status = 'Deprecated';
            vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([hiddenConcept]);
            const { provider, savedRows } = createAuditProvider();

            const result = await runWithProvider([{ Name: 'Seeds', Value: ['33333333-3333-4333-8333-333333333333'] }], provider);

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(savedRows).toHaveLength(1);
            const details = JSON.parse(savedRows[0].Details ?? '{}') as ParsedGapAlertDetails;
            expect(details.question).toBeNull();
            expect(details.resolution).toBe('NO_MATCH');
            expect(details.userId).toBe(caller.ID);
        });

        it('succeeds normally and logs a warning when Audit Log Save throws', async () => {
            resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
            const { provider, savedRows } = createAuditProvider({ saveError: new Error('DB timeout during audit write') });
            const { result, warnings } = await captureWarnings(() => runWithProvider([{ Name: 'Question', Value: 'unknown metric' }], provider));

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(result.NodeCount).toBe(0);
            expect(savedRows).toHaveLength(0);
            expect(warnings.some((w) => w.message.includes('DB timeout during audit write'))).toBe(true);
        });

        it('succeeds normally and logs a warning when Audit Log Save returns false', async () => {
            resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
            const { provider, savedRows } = createAuditProvider({ saveResult: false, completeMessage: 'RLS permission denied' });
            const { result, warnings } = await captureWarnings(() => runWithProvider([{ Name: 'Question', Value: 'unknown policy' }], provider));

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(savedRows).toHaveLength(0);
            expect(warnings.some((w) => w.message.includes('RLS permission denied'))).toBe(true);
        });

        it('succeeds normally and logs a warning when AuditLogType metadata is missing', async () => {
            resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
            const { provider, getEntitySpy } = createAuditProvider({ auditTypes: [] });
            const { result, warnings } = await captureWarnings(() => runWithProvider([{ Name: 'Question', Value: 'unseeded type test' }], provider));

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(getEntitySpy).not.toHaveBeenCalled();
            expect(warnings.some((w) => w.message.includes('not seeded in metadata'))).toBe(true);
        });

        it('succeeds normally and logs a warning when GetEntityObject throws', async () => {
            resolveSpy.mockResolvedValue({ Status: 'NoMatch', Matches: [], Candidates: [] });
            const { provider, savedRows } = createAuditProvider({ getEntityError: new Error('metadata cache corrupt') });
            const { result, warnings } = await captureWarnings(() => runWithProvider([{ Name: 'Question', Value: 'entity error test' }], provider));

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('NO_MATCH');
            expect(savedRows).toHaveLength(0);
            expect(warnings.some((w) => w.message.includes('metadata cache corrupt'))).toBe(true);
        });
    });

    describe('D44 CoverageScore & semantic resolution wiring', () => {
        it('leaves CoverageScore undefined on lexical resolution', async () => {
            CanonGraphEngine.RegisterSemanticSearchProvider(null);
            const params: ActionParam[] = [{ Name: 'Question', Value: 'Open AR', Type: 'Input' }];
            const result = await new TestableGetGraphContextAction().RunForTest({
                ContextUser: caller,
                Params: params,
            } as unknown as RunActionParams);

            expect(result.Success).toBe(true);
            expect(result.CoverageScore).toBeUndefined();
            expect(params.find((p) => p.Name === 'CoverageScore')).toBeUndefined();
        });

        it('exposes CoverageScore on result and output param when semantic provider is registered', async () => {
            CanonGraphEngine.RegisterSemanticSearchProvider({
                SearchConcepts: vi.fn().mockResolvedValue({ Ok: true, Hits: [] }),
            });
            try {
                const semanticSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveConceptsSemantic').mockResolvedValue({
                    Status: 'Matched',
                    Matches: [match(concept, 0.89, 'Semantic')],
                    Candidates: [],
                    CoverageScore: 0.89,
                });
                const params: ActionParam[] = [{ Name: 'Question', Value: 'unpaid invoices', Type: 'Input' }];
                const result = await new TestableGetGraphContextAction().RunForTest({
                    ContextUser: caller,
                    Params: params,
                } as unknown as RunActionParams);

                expect(semanticSpy).toHaveBeenCalledTimes(1);
                expect(resolveSpy).not.toHaveBeenCalled();
                expect(result.Success).toBe(true);
                expect(result.ResultCode).toBe('SUCCESS');
                expect(result.CoverageScore).toBeCloseTo(0.89, 6);
                const outputParam = params.find((p) => p.Name === 'CoverageScore');
                expect(outputParam?.Value).toBeCloseTo(0.89, 6);
            } finally {
                CanonGraphEngine.RegisterSemanticSearchProvider(null);
            }
        });

        it('surfaces CoverageScore = 0 and UnavailableReason when semantic resolution fails closed', async () => {
            CanonGraphEngine.RegisterSemanticSearchProvider({
                SearchConcepts: vi.fn().mockResolvedValue({ Ok: false, Hits: [], UnavailableReason: 'Canon embedding unconfigured' }),
            });
            try {
                vi.spyOn(CanonGraphEngine.Instance, 'ResolveConceptsSemantic').mockResolvedValue({
                    Status: 'NoMatch',
                    Matches: [],
                    Candidates: [],
                    CoverageScore: 0,
                    UnavailableReason: 'Canon embedding unconfigured',
                });
                const params: ActionParam[] = [{ Name: 'Question', Value: 'Open AR', Type: 'Input' }];
                const result = await new TestableGetGraphContextAction().RunForTest({
                    ContextUser: caller,
                    Params: params,
                } as unknown as RunActionParams);

                expect(result.Success).toBe(true);
                expect(result.ResultCode).toBe('NO_MATCH');
                expect(result.CoverageScore).toBe(0);
                expect(result.Message).toContain('Canon embedding unconfigured');
                expect(params.find((p) => p.Name === 'CoverageScore')?.Value).toBe(0);
            } finally {
                CanonGraphEngine.RegisterSemanticSearchProvider(null);
            }
        });
    });

    describe('Wave 4 Review 5: single host flag, BudgetStats, and Use permission (Findings 485, 487, 489)', () => {
        it('Finding 485: ignores model-controlled UseCanonContextResolver=true when host flag is OFF', async () => {
            delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            const result = await run([
                { Name: 'Question', Value: 'Open AR' },
                { Name: 'UseCanonContextResolver', Value: true },
            ]);
            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
            // Routed through legacy ResolveConcepts (NOT CanonContextResolver, so BudgetStats is undefined)
            expect(resolveSpy).toHaveBeenCalledTimes(1);
            expect(result.BudgetStats).toBeUndefined();
        });

        it('Findings 485, 487, 489: host flag ON routes through CanonContextResolver, returns BudgetStats, respects opt-out false, and requires Use permission', async () => {
            process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED = 'true';
            try {
                // 1. User with Read but NOT Use -> ACCESS_DENIED on explicit graph
                const canUseSpy = vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
                const denied = await run([
                    { Name: 'GraphName', Value: 'MJ Canon' },
                    { Name: 'Question', Value: 'Open AR' },
                ]);
                expect(denied.Success).toBe(true);
                expect(denied.ResultCode).toBe('ACCESS_DENIED');
                expect(denied.NodeCount).toBe(0);

                // 2. Opt-out UseCanonContextResolver=false still falls back to legacy path even when host flag is ON
                const optedOut = await run([
                    { Name: 'Question', Value: 'Open AR' },
                    { Name: 'UseCanonContextResolver', Value: false },
                ]);
                expect(optedOut.Success).toBe(true);
                expect(resolveSpy).toHaveBeenCalledTimes(1);
                expect(optedOut.BudgetStats).toBeUndefined();

                // 3. Host flag ON with Use permission returns BudgetStats on result and output params (Finding 576: proper IMetadataProvider mock)
                canUseSpy.mockResolvedValue(true);
                const canonMetadataProvider = new MinimalCanonMetadataProvider([
                    new EntityInfo({ ID: 'e-graphs', Name: 'MJ: Graphs' }),
                    new EntityInfo({ ID: 'e-concepts', Name: 'MJ: Graph Concepts' }),
                ]);
                vi.spyOn(GraphEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(canonMetadataProvider);
                const params: ActionParam[] = [{ Name: 'Question', Value: 'Open AR', Type: 'Input' }];
                const res = await new TestableGetGraphContextAction().RunForTest({
                    ContextUser: caller,
                    Provider: canonMetadataProvider,
                    Params: params,
                } as unknown as RunActionParams);
                expect(res.Success).toBe(true);
                expect(res.BudgetStats).toBeDefined();
                expect(Array.isArray(res.BudgetStats?.CapsHit)).toBe(true);
                expect(params.find((p) => p.Name === 'BudgetStats')?.Value).toEqual(res.BudgetStats);
            } finally {
                delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            }
        });
    });

    describe('Wave 7 D38 / ADV-1: Seeds-only call on cold engine lazily loads visible graphs and drops out-of-scope concept refs', () => {
        it('calls EnsureGraphsConceptsLoaded, resolves concept-ID seeds from loaded graph cache, and drops out-of-scope concept record refs via DB probe', async () => {
            delete process.env.MJ_CANON_CONTEXT_RESOLVER_ENABLED;
            const inScopeConcept = {
                ID: '11111111-1111-4111-8111-111111111111',
                GraphID: canon.ID,
                Name: 'Open AR',
                Status: 'Approved',
                EffectiveFrom: null,
                EffectiveTo: null,
            } as unknown as MJGraphConceptEntity;
            const outOfScopeConceptId = '22222222-2222-4222-8222-222222222222';

            const loadedGraphIds: string[] = [];
            vi.spyOn(GraphEngine.Instance, 'EnsureGraphsConceptsLoaded').mockImplementation(async (ids) => {
                loadedGraphIds.push(...ids);
            });
            vi.spyOn(GraphEngine.Instance, 'ConceptsForGraph').mockImplementation((gid) =>
                gid === canon.ID ? [inScopeConcept] : [],
            );
            const graphsEntity = new EntityInfo({ ID: 'e-graphs', Name: 'MJ: Graphs' });
            vi.spyOn(graphsEntity, 'GetUserPermisions').mockReturnValue({
                CanRead: true,
                CanCreate: false,
                CanUpdate: false,
                CanDelete: false,
            });
            const probeProvider = new MinimalCanonMetadataProvider([
                graphsEntity,
                new EntityInfo({ ID: 'e-concepts', Name: 'MJ: Graph Concepts' }),
            ]);
            vi.spyOn(probeProvider, 'RunView').mockResolvedValue({
                Success: true,
                Results: [{ ID: outOfScopeConceptId, GraphID: 'g-other-unloaded' }],
                RowCount: 1,
                TotalRowCount: 1,
                StartTime: new Date(),
                EndTime: new Date(),
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            });
            vi.spyOn(GraphEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(probeProvider);

            const res = await new TestableGetGraphContextAction().RunForTest({
                ContextUser: caller,
                Provider: probeProvider,
                Params: [
                    { Name: 'GraphName', Value: 'MJ Canon', Type: 'Input' },
                    {
                        Name: 'Seeds',
                        Value: [
                            inScopeConcept.ID,
                            { EntityName: 'MJ: Graph Concepts', RecordID: outOfScopeConceptId },
                        ],
                        Type: 'Input',
                    },
                ],
            } as unknown as RunActionParams);

            expect(res.Success).toBe(true);
            expect(loadedGraphIds).toContain(canon.ID);
            // Concept-ID seed must NOT fall through to text search
            expect(resolveSpy).not.toHaveBeenCalled();
            // Subgraph must receive ONLY the in-scope concept seed; out-of-scope record ref must be dropped
            expect(subgraphSpy).toHaveBeenCalledTimes(1);
            const passedSeeds = subgraphSpy.mock.calls[0][1] as Array<{ EntityName: string; RecordID: string }>;
            expect(passedSeeds).toEqual([{ EntityName: 'MJ: Graph Concepts', RecordID: inScopeConcept.ID }]);
        });
    });
});
