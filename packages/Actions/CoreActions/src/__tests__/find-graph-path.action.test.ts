/**
 * FindGraphPathAction is a thin wrapper over CanonGraphEngine.ResolveGraphEndpoint and
 * GraphEngine.FindPath; both are stubbed and the tests check the endpoints it resolves, the options
 * it passes, and the result code an agent sees for each outcome.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    EntityInfo,
    ProviderBase,
    UserInfo,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityRecordNameResult,
    type ILocalStorageProvider,
    type IMetadataProvider,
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
import { CanonGraphEngine, GraphEngine, MJGraphEntity, type GraphNodeView, type GraphPath } from '@memberjunction/core-entities';
import { FindGraphPathAction, type FindGraphPathActionResult } from '../custom/data/find-graph-path.action';

const graphsEntityInfo = new EntityInfo({
    ID: 'E1000001-0000-4000-8000-000000000001',
    Name: 'MJ: Graphs',
    EntityFields: [
        { ID: 'G1', EntityID: 'E1000001-0000-4000-8000-000000000001', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: 'G2', EntityID: 'E1000001-0000-4000-8000-000000000001', Name: 'Name', Type: 'nvarchar', Sequence: 2 },
        { ID: 'G3', EntityID: 'E1000001-0000-4000-8000-000000000001', Name: 'Status', Type: 'nvarchar', Sequence: 3 },
    ],
});

function makeGraph(id: string, name: string, status: MJGraphEntity['Status'] = 'Active'): MJGraphEntity {
    const graph = new MJGraphEntity(graphsEntityInfo);
    graph.ID = id;
    graph.Name = name;
    graph.Status = status;
    return graph;
}

class EmptyActionTestProvider extends ProviderBase {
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
        throw new Error('EmptyActionTestProvider: LocalStorageProvider not used');
    }
    protected get AllowRefresh(): boolean {
        return false;
    }
    protected get Metadata(): IMetadataProvider {
        return this;
    }
    protected InternalGetEntityRecordName(): Promise<string> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public GetRecordFavoriteStatus(): Promise<boolean> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public SetRecordFavoriteStatus(): Promise<void> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected InternalRunView<T>(): Promise<RunViewResult<T>> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected InternalRunViews<T>(): Promise<RunViewResult<T>[]> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected InternalRunQuery(): Promise<RunQueryResult> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected InternalRunQueries(): Promise<RunQueryResult[]> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    protected GetCurrentUser(): Promise<UserInfo> {
        return Promise.resolve(caller);
    }
    public GetRecordDependencies(): Promise<RecordDependency[]> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public MergeRecords(): Promise<RecordMergeResult> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public GetDatasetByName(): Promise<DatasetResultType> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        throw new Error('EmptyActionTestProvider: not used');
    }
    public CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('EmptyActionTestProvider: not used');
    }
}

type FindGraphPathParamValue = string | string[] | number | boolean | null;

const caller = new UserInfo(null, {
    ID: 'u-1',
    Name: 'User 1',
    Email: 'u1@example.com',
    Type: 'User',
    IsActive: true,
    UserRoles: [{ UserID: 'u-1', RoleID: 'r-1', Role: 'Analyst' }],
});
const canon = makeGraph('g-canon', 'MJ Canon', 'Active');
const node = (id: string, label: string): GraphNodeView => ({ Key: id, EntityName: 'MJ: Graph Concepts', RecordID: id, Label: label, Icon: null, Description: null });
const foundPath: GraphPath = { Found: true, Nodes: [node('c-1', 'Open AR'), node('c-2', 'Accounts Receivable')], Edges: [], PathWeight: 0.8 };

class TestableFindGraphPathAction extends FindGraphPathAction {
    public async RunForTest(params: RunActionParams): Promise<FindGraphPathActionResult> {
        return this.InternalRunAction(params);
    }
}

function buildActionParams(params: Array<{ Name: string; Value: FindGraphPathParamValue }>, provider?: IMetadataProvider): RunActionParams {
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
    return actionParams;
}

function run(params: Array<{ Name: string; Value: FindGraphPathParamValue }>): Promise<FindGraphPathActionResult> {
    return new TestableFindGraphPathAction().RunForTest(buildActionParams(params));
}

describe('FindGraphPathAction', () => {
    let findPathSpy: ReturnType<typeof vi.spyOn>;
    let resolveConceptsSpy: ReturnType<typeof vi.spyOn>;
    let readableGraphsSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(CanonGraphEngine.Instance, 'EnsureConfigured').mockResolvedValue(undefined);
        readableGraphsSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs').mockImplementation(async (names?: readonly string[]) => {
            if (!names) {
                return [canon];
            }
            return names.some((n) => n.toLowerCase() === 'mj canon') ? [canon] : [];
        });
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((name: string) => (name.toLowerCase() === 'mj canon' ? canon : undefined));
        vi.spyOn(GraphEngine.Instance, 'Concepts', 'get').mockReturnValue([]);
        resolveConceptsSpy = vi.spyOn(CanonGraphEngine.Instance, 'ResolveConcepts').mockImplementation(async (text: string) => ({
            Status: 'Matched',
            Matches: [{ Node: node(text, text), Score: 1, Kind: 'Exact', GraphName: 'MJ Canon', GraphID: 'g-canon', Status: 'Approved' }],
            Candidates: [],
        }));
        findPathSpy = vi.spyOn(GraphEngine.Instance, 'FindPath').mockResolvedValue(foundPath);
        vi.spyOn(GraphEngine.Instance, 'DescribePathForPrompt').mockReturnValue('### Graph Path (1 hop, weight 0.80)');
    });

    it('resolves a concept name and a record object, searches at full reach by default, and returns the path', async () => {
        const result = await run([
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: '{"EntityName":"Invoices","RecordID":"inv-1"}' },
        ]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(resolveConceptsSpy.mock.calls.map((c) => c[0])).toEqual(['Open AR']);
        const [graphName, from, to, options, user] = findPathSpy.mock.calls[0];
        expect(graphName).toBe('MJ Canon');
        expect(from).toEqual({ EntityName: 'MJ: Graph Concepts', EntityID: undefined, RecordID: 'Open AR' });
        expect(to).toEqual({ EntityName: 'Invoices', RecordID: 'inv-1' });
        expect(options).toMatchObject({ Depth: 4, MaxNodes: 200, Direction: 'Both', IncludeProposed: false });
        expect(user).toBe(caller);
        expect(result.PromptText).toContain('Graph Path');
    });

    it('treats a concept name containing a comma as one name', async () => {
        await run([
            { Name: 'From', Value: 'Revenue, Recognized' },
            { Name: 'To', Value: 'Open AR' },
        ]);
        expect(resolveConceptsSpy.mock.calls[0][0]).toBe('Revenue, Recognized');
    });

    it('returns NO_PATH without naming unrequested graphs when the endpoints are not connected', async () => {
        findPathSpy.mockResolvedValue({ Found: false, Nodes: [], Edges: [], PathWeight: 0, Message: 'No path found within 4 hops.' });
        const result = await run([
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: 'Net Revenue' },
        ]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('NO_PATH');
        expect(result.Message).toContain('No path found within 4 hops.');
        expect(result.Message).not.toContain('MJ Canon');
    });

    it('returns NO_PATH with no graph names when the caller can read zero Canon graphs (Finding 66)', async () => {
        readableGraphsSpy.mockResolvedValue([]);
        const result = await run([
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: 'Net Revenue' },
        ]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('NO_PATH');
        expect(result.Message).not.toContain('MJ Canon');
        expect(findPathSpy).not.toHaveBeenCalled();
    });

    it('refuses with AMBIGUOUS_ENDPOINT and directs callers to pass RecordID or GraphName instead of guessing (Finding 65)', async () => {
        const candidates = [
            { Node: node('c-1', 'Open AR'), Score: 0.9, Kind: 'Partial' as const, GraphName: 'MJ Canon', GraphID: 'g-canon', Status: 'Approved' as const },
            { Node: node('c-3', 'Open Orders'), Score: 0.9, Kind: 'Partial' as const, GraphName: 'MJ Canon', GraphID: 'g-canon', Status: 'Approved' as const },
        ];
        resolveConceptsSpy.mockResolvedValueOnce({ Status: 'Ambiguous', Matches: candidates, Candidates: candidates });
        const result = await run([
            { Name: 'From', Value: 'open' },
            { Name: 'To', Value: 'Net Revenue' },
        ]);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('AMBIGUOUS_ENDPOINT');
        expect(result.Candidates).toHaveLength(2);
        expect(result.Message).toContain('From fits several concepts');
        expect(result.Message).toContain('RecordID');
        expect(result.Message).toContain('GraphName');
        expect(result.Message).not.toContain('exact name');
        expect(result.Message).not.toContain("concept's name");
        expect(findPathSpy).not.toHaveBeenCalled();
    });

    it('refuses with ENDPOINT_NOT_FOUND, GRAPH_NOT_FOUND and MISSING_PARAMETER where they apply', async () => {
        resolveConceptsSpy
            .mockResolvedValueOnce({ Status: 'Matched', Matches: [{ Node: node('c-1', 'Open AR'), Score: 1, Kind: 'Exact', GraphName: 'MJ Canon', GraphID: 'g-canon', Status: 'Approved' }], Candidates: [] })
            .mockResolvedValueOnce({ Status: 'NoMatch', Matches: [], Candidates: [] });
        expect((await run([{ Name: 'From', Value: 'Open AR' }, { Name: 'To', Value: 'zebra' }])).ResultCode).toBe('ENDPOINT_NOT_FOUND');
        expect((await run([{ Name: 'GraphName', Value: 'Nope' }, { Name: 'From', Value: 'a' }, { Name: 'To', Value: 'b' }])).ResultCode).toBe('GRAPH_NOT_FOUND');
        expect((await run([{ Name: 'From', Value: 'Open AR' }])).ResultCode).toBe('MISSING_PARAMETER');
    });

    it('fails closed with GRAPH_NOT_FOUND on mixed valid + unknown/inactive GraphNames regardless of ordering', async () => {
        const betweenSpy = vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs');

        const validFirst = await run([
            { Name: 'GraphNames', Value: ['MJ Canon', 'Unknown Graph'] },
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: 'Accounts Receivable' },
        ]);
        expect(validFirst.Success).toBe(false);
        expect(validFirst.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(validFirst.Message).toContain('Unknown Graph');
        expect(betweenSpy).not.toHaveBeenCalled();

        const invalidFirst = await run([
            { Name: 'GraphNames', Value: ['Unknown Graph', 'MJ Canon'] },
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: 'Accounts Receivable' },
        ]);
        expect(invalidFirst.Success).toBe(false);
        expect(invalidFirst.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(invalidFirst.Message).toContain('Unknown Graph');
        expect(betweenSpy).not.toHaveBeenCalled();

        const combinedParamMix = await run([
            { Name: 'GraphName', Value: 'MJ Canon' },
            { Name: 'GraphNames', Value: ['Disabled Graph'] },
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: 'Accounts Receivable' },
        ]);
        expect(combinedParamMix.Success).toBe(false);
        expect(combinedParamMix.ResultCode).toBe('GRAPH_NOT_FOUND');
        expect(combinedParamMix.Message).toContain('Disabled Graph');
        expect(betweenSpy).not.toHaveBeenCalled();
    });

    it('fails closed with GRAPH_NOT_FOUND on explicitly blank or whitespace GraphName and empty GraphNames instead of defaulting to MJ Canon', async () => {
        const betweenSpy = vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs');

        for (const blankValue of ['', '   ']) {
            const result = await run([
                { Name: 'GraphName', Value: blankValue },
                { Name: 'From', Value: 'Open AR' },
                { Name: 'To', Value: 'Accounts Receivable' },
            ]);
            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
            expect(betweenSpy).not.toHaveBeenCalled();
            expect(findPathSpy).not.toHaveBeenCalled();
        }

        for (const emptyMulti of [[], '']) {
            const result = await run([
                { Name: 'GraphNames', Value: emptyMulti },
                { Name: 'From', Value: 'Open AR' },
                { Name: 'To', Value: 'Accounts Receivable' },
            ]);
            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('GRAPH_NOT_FOUND');
            expect(betweenSpy).not.toHaveBeenCalled();
            expect(findPathSpy).not.toHaveBeenCalled();
        }
    });

    it('treats null GraphName as unset so every active Canon graph is searched (no default graph, D52)', async () => {
        const result = await run([
            { Name: 'GraphName', Value: null },
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: 'Accounts Receivable' },
        ]);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(findPathSpy.mock.calls[0][0]).toBe('MJ Canon');
    });

    it('with no graph given, resolves a name found in two Canon graphs once across both and returns AMBIGUOUS_ENDPOINT with each graph, never the first graph path (D52 / Findings 53-54)', async () => {
        const finance = makeGraph('g-fin', 'Finance', 'Active');
        readableGraphsSpy.mockResolvedValue([canon, finance]);
        vi.spyOn(GraphEngine.Instance, 'GetGraph').mockImplementation((name: string) => {
            const lower = name.toLowerCase();
            return lower === 'mj canon' ? canon : lower === 'finance' ? finance : undefined;
        });
        const ambigCandidates = [
            { Node: node('c-canon', 'Open AR'), Score: 1, Kind: 'Exact' as const, GraphName: 'MJ Canon', GraphID: 'g-canon', Status: 'Approved' as const },
            { Node: node('c-fin', 'Open AR'), Score: 1, Kind: 'Exact' as const, GraphName: 'Finance', GraphID: 'g-fin', Status: 'Approved' as const },
        ];
        resolveConceptsSpy.mockResolvedValueOnce({
            Status: 'Ambiguous',
            Matches: ambigCandidates,
            Candidates: ambigCandidates,
        });
        const result = await run([
            { Name: 'From', Value: 'Open AR' },
            { Name: 'To', Value: '{"EntityName":"Invoices","RecordID":"inv-1"}' },
        ]);
        expect(result.ResultCode).toBe('AMBIGUOUS_ENDPOINT');
        expect(result.Candidates?.map((c) => c.GraphName).sort()).toEqual(['Finance', 'MJ Canon']);
        expect(findPathSpy).not.toHaveBeenCalled();
    });

    it('forwards params.Provider to FindPathAcrossGraphs and DescribePathForPrompt', async () => {
        const customProvider = new EmptyActionTestProvider();
        const betweenSpy = vi.spyOn(CanonGraphEngine.Instance, 'FindPathAcrossGraphs');
        const describeSpy = vi.spyOn(GraphEngine.Instance, 'DescribePathForPrompt');
        await new TestableFindGraphPathAction().RunForTest(
            buildActionParams(
                [
                    { Name: 'From', Value: 'Open AR' },
                    { Name: 'To', Value: 'Accounts Receivable' },
                ],
                customProvider,
            ),
        );
        expect(betweenSpy.mock.calls[0][5]).toBe(customProvider);
        expect(describeSpy).toHaveBeenCalledWith(foundPath, customProvider);
    });
});
