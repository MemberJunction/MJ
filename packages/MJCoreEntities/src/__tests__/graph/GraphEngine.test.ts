/**
 * GraphEngine: lazy loading, Preload-only edge caching, per-hop visibility as the caller and every
 * audience reader (row-level security through a user-aware fake RunView), caps, the on-demand path,
 * unknown graphs, IncludeProposed, and determinism.
 *
 * The engine is driven only through its public API (`Config`, `Subgraph`, `GetEdges`,
 * `FilterNodesForUser`); the provider it is configured with is a fake that honours the user each read
 * runs as.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { AuthorizationInfo, AuthorizationRoleInfo, BaseEntity, RowLevelSecurityFilterInfo, StartupManager, WellKnownUserSource, type BaseEntityEvent, type UserInfo } from '@memberjunction/core';
import { MJGraphEdgeEntity } from '../../generated/entity_subclasses';
import {
    GraphEngine,
    ClampGraphDepth,
    ClampGraphMaxNodes,
    CanUserApproveGraph,
    CanUserReadEntity,
    EntityReadRLSMatchesFilterOnly,
    GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GRAPH_MAX_STORED_EDGES_PER_STEP,
} from '../../graph/GraphEngine';
import { BaseGraphEdgeProvider, LoadGraphEdgeProviders, type GraphEdgeRequest, type GraphEdgeView, type GraphProviderContext } from '../../graph';
import { QueryEngine } from '../../engines/QueryEngine';
import type { MJQueryEntityExtended } from '../../custom/MJQueryEntityExtended';
import { CanonMetadataRows, FakeGraphProvider, IDS, MakeFakeApprovedQuery, MakeUser, NODE, StoredEdge, StandardEntitySpecs, type FakeRow } from './graphTestFixtures';

const analyst = MakeUser('u-analyst', ['Analyst']);
const executive = MakeUser('u-exec', ['Analyst', 'Executive']);

const PER_USER_PROVIDER = 'GraphEngineTestPerUserEdgeProvider';

/** A `save` event for an `MJ: Graph Edges` row of `graphId`, shaped as a real edge entity raises it. */
function edgeSavedEvent(graphId: string, edgeId: string): BaseEntityEvent {
    const edge: MJGraphEdgeEntity = Object.create(MJGraphEdgeEntity.prototype);
    Object.defineProperty(edge, 'GraphID', { value: graphId });
    Object.defineProperty(edge, 'ID', { value: edgeId });
    Object.defineProperty(edge, 'EntityInfo', { value: { Name: 'MJ: Graph Edges' } });
    return { type: 'save', saveSubType: 'create', baseEntity: edge, payload: null };
}

/**
 * A derived-edge provider whose output depends on the user it runs as, the way a data-scale provider's
 * read does under field-level security: an Intern's read lacks the salary and the description.
 */
class PerUserEdgeProvider extends BaseGraphEdgeProvider {
    public async GetEdges(request: GraphEdgeRequest, ctx: GraphProviderContext): Promise<GraphEdgeView[]> {
        const seed = request.Nodes.find((n) => n.RecordID === IDS.ConceptOpenAr);
        if (!seed) {
            return [];
        }
        const isIntern = (ctx.User.UserRoles ?? []).some((r) => r.Role === 'Intern');
        return [
            {
                ID: `derived:${PER_USER_PROVIDER}:${IDS.ConceptOpenAr}:acc-1`,
                GraphName: ctx.Graph.Name,
                TypeName: 'Related To',
                Source: { EntityName: 'MJ: Graph Concepts', EntityID: IDS.ConceptMeta, RecordID: IDS.ConceptOpenAr },
                Target: { EntityName: 'Accounts', EntityID: IDS.Accounts, RecordID: 'acc-1' },
                IsDirected: true,
                Weight: 0.9,
                Description: isIntern ? null : 'Owner of the salary band',
                Attributes: isIntern ? { Shared: 'yes' } : { Shared: 'yes', Salary: 120000 },
                Origin: 'Derived',
                Status: 'Approved',
                Confidence: null,
            },
        ];
    }
}
MJGlobal.Instance.ClassFactory.Register(BaseGraphEdgeProvider, PerUserEdgeProvider, PER_USER_PROVIDER);

function stubQueries(queries: MJQueryEntityExtended[]): void {
    vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue(queries);
    vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockImplementation((id: string) => queries.find((q) => q.ID.toLowerCase() === id.toLowerCase()));
}

async function configure(provider: FakeGraphProvider, user: UserInfo = analyst): Promise<GraphEngine> {
    await GraphEngine.Instance.Config(true, user, provider);
    return GraphEngine.Instance;
}

/** One fake for the whole file: engines bind the first provider they are configured with. */
const sharedProvider = new FakeGraphProvider();

function providerWith(extra: Record<string, FakeRow[]>, specs = StandardEntitySpecs()): FakeGraphProvider {
    return sharedProvider.Reset({ ...CanonMetadataRows(), ...extra }, specs);
}

const canonSeed = [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }];

describe('GraphEngine', () => {
    beforeEach(async () => {
        LoadGraphEdgeProviders();
        stubQueries(
            await Promise.all([
                MakeFakeApprovedQuery({ ID: IDS.QueryArAging, Name: 'AR Aging by Customer', CanRunFor: () => true }),
                MakeFakeApprovedQuery({ ID: IDS.QueryRestricted, Name: 'Restricted Executive Query', CanRunFor: () => false }),
            ]),
        );
    });

    describe('loading', () => {
        it('is not registered for startup: nothing loads until a caller configures it', () => {
            const names = StartupManager.Instance.GetRegistrations().map((r) => r.constructor.name);
            expect(names).not.toContain('GraphEngine');
        });

        it('loads no stored edges at Config, and caches a Preload graph\'s approved edges on its first traversal', async () => {
            const provider = providerWith({});
            const engine = await configure(provider);
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(0);

            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            const edgeLoads = provider.ReadsOf('MJ: Graph Edges');
            expect(edgeLoads).toHaveLength(1);
            expect(edgeLoads[0].Filter).toContain(IDS.GraphCanon);
            expect(edgeLoads[0].Filter).not.toContain(IDS.GraphNetwork);
            expect(edgeLoads[0].Filter).not.toContain(IDS.GraphDisabled);
            expect(edgeLoads[0].Filter).toContain("[Status] = 'Approved'");

            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 2 }, analyst);
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(1);
        });

        it('has no AdditionalLoading override, so BaseEngine updates its cached configs in place on a save', () => {
            expect(Object.prototype.hasOwnProperty.call(GraphEngine.prototype, 'AdditionalLoading')).toBe(false);
        });

        it('reloads only the graph an edge change touches', async () => {
            const rows = CanonMetadataRows();
            const provider = providerWith({
                'MJ: Graphs': rows['MJ: Graphs'].map((g) => (g['ID'] === IDS.GraphNetwork ? { ...g, LoadMode: 'Preload' } : g)),
                Accounts: [{ ID: 'a1', Name: 'A1' }],
            });
            const engine = await configure(provider);
            const accountSeed = [{ EntityName: 'Accounts', RecordID: 'a1' }];
            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            await engine.Subgraph('Member Network', accountSeed, { Depth: 1 }, analyst);
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(2);

            provider.ReadLog = [];
            MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args: edgeSavedEvent(IDS.GraphNetwork, 'e-new'), component: null as never });
            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(0);
            await engine.Subgraph('Member Network', accountSeed, { Depth: 1 }, analyst);
            const reloads = provider.ReadsOf('MJ: Graph Edges');
            expect(reloads).toHaveLength(1);
            expect(reloads[0].Filter).toContain(IDS.GraphNetwork);
            expect(reloads[0].Filter).not.toContain(IDS.GraphCanon);
        });

        it('on a server loads its cache as the system user, yet checks every node as the caller', async () => {
            const systemUser = MakeUser('u-system', ['Analyst', 'Executive']);
            class TestSystemUserSource extends WellKnownUserSource {
                public override async GetSystemUser(): Promise<UserInfo | null> {
                    return systemUser;
                }
            }
            MJGlobal.Instance.ClassFactory.Register(WellKnownUserSource, TestSystemUserSource, 'graph-test', 1000);
            try {
                const provider = providerWith({
                    'MJ: Graph Edges': [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeBroader, 'Broader Than', NODE.Deal('deal-1'), NODE.Concept(IDS.ConceptOpenAr), 0.9)],
                    SecretDeals: [{ ID: 'deal-1', Title: 'Project Falcon' }],
                    'MJ: Graph Concepts': CanonMetadataRows()['MJ: Graph Concepts'],
                });
                provider.ProviderType = 'Database';
                // A fresh instance so the sticky system-user resolution runs for this provider.
                const engine = await configure(provider);

                const sub = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
                expect(provider.ReadsOf('MJ: Graph Edges', systemUser.ID)).toHaveLength(1);
                expect(sub.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr]);
                expect(provider.ReadsOf('MJ: Graph Concepts', analyst.ID).length).toBeGreaterThan(0);
            } finally {
                MJGlobal.Instance.ClassFactory.Register(WellKnownUserSource, WellKnownUserSource, 'graph-test-reset', 2000);
            }
        });
    });

    describe('the provider a caller passes', () => {
        it('carries every read made for the caller, not the provider the engine was configured with', async () => {
            const extra = {
                'MJ: Graph Edges': [StoredEdge(IDS.GraphNetwork, IDS.EdgeTypeRelated, 'Related To', NODE.Account('a1'), NODE.Account('a2'), 0.9)],
                Accounts: [
                    { ID: 'a1', Name: 'A1' },
                    { ID: 'a2', Name: 'A2' },
                ],
            };
            const engine = await configure(providerWith(extra));
            const requestProvider = new FakeGraphProvider().Reset({ ...CanonMetadataRows(), ...extra });
            sharedProvider.ReadLog = [];
            const sub = await engine.Subgraph('Member Network', [{ EntityName: 'Accounts', RecordID: 'a1' }], { Depth: 1 }, analyst, requestProvider);
            expect(sub.Nodes.map((n) => n.RecordID).sort()).toEqual(['a1', 'a2']);
            expect(sharedProvider.ReadLog.filter((r) => r.UserID === analyst.ID)).toEqual([]);
            expect(requestProvider.ReadsOf('Accounts', analyst.ID).length).toBeGreaterThan(0);
            expect(requestProvider.ReadsOf('MJ: Graph Edges', analyst.ID).length).toBeGreaterThan(0);

            requestProvider.ReadLog = [];
            await engine.Expand('Member Network', [{ EntityName: 'Accounts', RecordID: 'a1' }], { Depth: 1 }, analyst, requestProvider);
            expect(requestProvider.ReadsOf('Accounts', analyst.ID).length).toBeGreaterThan(0);
            expect(sharedProvider.ReadLog.filter((r) => r.UserID === analyst.ID)).toEqual([]);
        });
    });

    describe('unknown and inactive graphs', () => {
        it('returns an empty subgraph with a message instead of traversing every graph', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 0.9)],
            });
            const engine = await configure(provider);
            const unknown = await engine.Subgraph('No Such Graph', canonSeed, {}, analyst);
            expect(unknown.Nodes).toEqual([]);
            expect(unknown.Message).toContain('not found or is not active');

            const disabled = await engine.Subgraph('Old Graph', canonSeed, {}, analyst);
            expect(disabled.Nodes).toEqual([]);
            expect(disabled.Message).toBeDefined();

            expect(await engine.GetEdges('No Such Graph', canonSeed[0], {}, analyst)).toEqual([]);
        });
    });

    describe('visibility as the caller', () => {
        it('hides a query the caller cannot run (UserCanRun().canRun)', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryArAging), NODE.Concept(IDS.ConceptOpenAr), 0.92),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeMeasures, 'Measures', NODE.Query(IDS.QueryRestricted), NODE.Concept(IDS.ConceptOpenAr), 0.99),
                ],
            });
            const sub = await (await configure(provider)).Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            const labels = sub.Nodes.map((n) => n.Label);
            expect(labels).toContain('AR Aging by Customer');
            expect(labels).not.toContain('Restricted Executive Query');
        });

        it('reads concept and data nodes as the caller, so row-level security hides them', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeBroader, 'Broader Than', NODE.Concept(IDS.ConceptOpenAr), NODE.Concept(IDS.ConceptHidden), 0.9),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-visible'), 0.8),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-hidden'), 0.8),
                ],
                Accounts: [
                    { ID: 'acc-visible', Name: 'Acme Corp' },
                    { ID: 'acc-hidden', Name: 'Hidden Co' },
                ],
            });
            provider.HiddenFor[analyst.ID] = [`MJ: Graph Concepts|${IDS.ConceptHidden}`, 'Accounts|acc-hidden'];
            const sub = await (await configure(provider)).Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            const ids = sub.Nodes.map((n) => n.RecordID);
            expect(ids).toContain('acc-visible');
            expect(ids).not.toContain('acc-hidden');
            expect(ids).not.toContain(IDS.ConceptHidden);
            expect(sub.Edges.every((e) => e.Target.RecordID !== 'acc-hidden')).toBe(true);
            // Every node read ran as the caller, one batched read per entity per step (never per node).
            const nodeReads = provider.ReadLog.filter((r) => r.EntityName === 'Accounts');
            expect(nodeReads.every((r) => r.UserID === analyst.ID)).toBe(true);
            expect(nodeReads).toHaveLength(1);
            expect(nodeReads[0].Filter).toContain('acc-visible');
            expect(nodeReads[0].Filter).toContain('acc-hidden');
        });

        it('admits only Approved concepts (Proposed with IncludeProposed; Draft and Deprecated never), as a seed or through an edge', async () => {
            const draftId = '77777777-7777-4777-8777-777777777791';
            const proposedId = '77777777-7777-4777-8777-777777777792';
            const deprecatedId = '77777777-7777-4777-8777-777777777793';
            const concept = (id: string, name: string, status: string): FakeRow => ({ ID: id, GraphID: IDS.GraphCanon, Graph: 'MJ Canon', Name: name, Description: null, Status: status });
            const provider = providerWith({
                'MJ: Graph Concepts': [
                    ...CanonMetadataRows()['MJ: Graph Concepts'],
                    concept(draftId, 'Draft Concept', 'Draft'),
                    concept(proposedId, 'Proposed Concept', 'Proposed'),
                    concept(deprecatedId, 'Old Concept', 'Deprecated'),
                ],
                'MJ: Graph Edges': [draftId, proposedId, deprecatedId].map((id) =>
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeBroader, 'Broader Than', NODE.Concept(IDS.ConceptOpenAr), NODE.Concept(id), 0.9),
                ),
            });
            const engine = await configure(provider);

            const reached = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(reached.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr]);
            const withProposed = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, IncludeProposed: true }, analyst);
            expect(withProposed.Nodes.map((n) => n.RecordID).sort()).toEqual([IDS.ConceptOpenAr, proposedId].sort());

            for (const id of [draftId, proposedId, deprecatedId]) {
                const asSeed = await engine.Subgraph('MJ Canon', [{ EntityName: 'MJ: Graph Concepts', RecordID: id }], { Depth: 1 }, analyst);
                expect(asSeed.Nodes).toEqual([]);
            }
            expect((await engine.FilterNodesForUser([NODE.Concept(proposedId)], analyst, [], { IncludeProposed: true })).size).toBe(1);
            expect((await engine.FilterNodesForUser([NODE.Concept(draftId)], analyst, [], { IncludeProposed: true })).size).toBe(0);
        });

        it('treats a concept whose Status a principal cannot read as not approved', async () => {
            const provider = providerWith({});
            const engine = await configure(provider);
            // What this caller's read returns when field-level security drops the Status column.
            provider.Rows['MJ: Graph Concepts'] = provider.Rows['MJ: Graph Concepts'].map((c) => {
                const { Status: _dropped, ...rest } = c;
                return rest;
            });
            expect((await engine.FilterNodesForUser([NODE.Concept(IDS.ConceptOpenAr)], analyst)).size).toBe(0);
        });

        it('gives no user type a bypass: an Owner without a read grant is denied', () => {
            const provider = providerWith({});
            const owner = MakeUser('u-owner', [], 'Owner');
            expect(CanUserReadEntity(provider.EntityByName('SecretDeals'), owner)).toBe(false);
            expect(CanUserReadEntity(undefined, analyst)).toBe(false);
            expect(CanUserReadEntity(provider.EntityByName('SecretDeals'), executive)).toBe(true);
        });

        it('drops an unusable alternate base view and an entity the caller cannot read', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeDescribes, 'Describes', NODE.Abv(IDS.InvoicesOpenAbv), NODE.Concept(IDS.ConceptOpenAr), 0.95),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeDescribes, 'Describes', NODE.Abv(IDS.InvoicesBrokenAbv), NODE.Concept(IDS.ConceptOpenAr), 0.95),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Deal('deal-1'), 0.9),
                ],
                SecretDeals: [{ ID: 'deal-1', Title: 'Project Falcon' }],
            });
            const sub = await (await configure(provider)).Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            const labels = sub.Nodes.map((n) => n.Label);
            expect(labels).toContain('Invoices.vwInvoicesOpen');
            expect(labels).not.toContain('Invoices.vwInvoicesBroken');
            expect(labels).not.toContain('Project Falcon');
            const asExec = await GraphEngine.Instance.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, executive);
            expect(asExec.Nodes.map((n) => n.Label)).toContain('Project Falcon');
        });
    });

    describe('field-level security on labels and edge text', () => {
        const intern = MakeUser('u-intern', ['Intern']);
        const specs = (): ReturnType<typeof StandardEntitySpecs> =>
            StandardEntitySpecs({
                Accounts: { ReadRoles: 'all', DeniedReadFieldsByRole: { Intern: ['Name'] } },
                'MJ: Graph Edges': { ReadRoles: 'all', DeniedReadFieldsByRole: { Intern: ['Description', 'Attributes'] } },
            });
        const secretEdge = (): FakeRow => ({
            ...StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-1'), 0.9),
            Description: 'Board-approved merger rationale',
            Attributes: JSON.stringify({ DealCode: 'FALCON' }),
        });

        it('shows a node label only when every principal may read the name field; otherwise a neutral label', async () => {
            const provider = providerWith({ 'MJ: Graph Edges': [secretEdge()], Accounts: [{ ID: 'acc-1', Name: 'Acme Corp' }] }, specs());
            const engine = await configure(provider);
            const alone = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(alone.Nodes.find((n) => n.RecordID === 'acc-1')?.Label).toBe('Acme Corp');

            const withIntern = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, AudienceReaders: [intern] }, analyst);
            const node = withIntern.Nodes.find((n) => n.RecordID === 'acc-1');
            expect(node?.Label).toBe('Accounts acc-1'); // the intern reads the row, so the node stays, unnamed
            expect(JSON.stringify(withIntern)).not.toContain('Acme Corp');
            expect(engine.DescribeForPrompt(withIntern)).not.toContain('Acme Corp');
            expect((await engine.FilterNodesForUser([NODE.Account('acc-1')], analyst, [intern])).get(engine.GetNodeKey(NODE.Account('acc-1')))?.Label).toBe('Accounts acc-1');
        });

        it('shows a stored edge\'s Description and Attributes only when every principal may read them, cache path included', async () => {
            const provider = providerWith({ 'MJ: Graph Edges': [secretEdge()], Accounts: [{ ID: 'acc-1', Name: 'Acme Corp' }] }, specs());
            const engine = await configure(provider);
            const alone = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(alone.Edges[0].Description).toBe('Board-approved merger rationale');
            expect(alone.Edges[0].Attributes).toEqual({ DealCode: 'FALCON' });

            const withIntern = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, AudienceReaders: [intern] }, analyst);
            expect(withIntern.Edges).toHaveLength(1);
            expect(withIntern.Edges[0].Description).toBeNull();
            expect(withIntern.Edges[0].Attributes).toBeNull();

            // The intern alone is served from the preload cache (loaded with every column): still no text.
            const internAlone = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, intern);
            expect(JSON.stringify(internAlone)).not.toContain('merger rationale');
            expect(JSON.stringify(internAlone)).not.toContain('FALCON');
        });

        it('keeps only the derived-edge text every principal\'s own provider read produced', async () => {
            const provider = providerWith({
                'MJ: Graph Edge Providers': [{ ID: 'p-1', GraphID: IDS.GraphCanon, Name: 'Per-user', DriverClass: PER_USER_PROVIDER, Configuration: null, Sequence: 1, IsActive: true }],
                Accounts: [{ ID: 'acc-1', Name: 'Acme Corp' }],
            });
            const engine = await configure(provider);
            const withIntern = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, AudienceReaders: [intern] }, analyst);
            const derived = withIntern.Edges.find((e) => e.ID.startsWith('derived:'));
            expect(derived?.Description).toBeNull();
            expect(derived?.Attributes).toEqual({ Shared: 'yes' });
            const alone = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(alone.Edges.find((e) => e.ID.startsWith('derived:'))?.Attributes).toEqual({ Shared: 'yes', Salary: 120000 });
        });
    });

    describe('stored edges and the preload cache', () => {
        it('reads stored edges on demand as the caller when the caller is row-filtered on MJ: Graph Edges', async () => {
            const edgeVisible = StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-1'), 0.8);
            const edgeHidden = StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-2'), 0.8);
            const specs = StandardEntitySpecs({ 'MJ: Graph Edges': { ReadRoles: 'all', RowFiltered: true } });
            const provider = providerWith(
                {
                    'MJ: Graph Edges': [edgeVisible, edgeHidden],
                    Accounts: [
                        { ID: 'acc-1', Name: 'One' },
                        { ID: 'acc-2', Name: 'Two' },
                    ],
                },
                specs,
            );
            provider.HiddenFor[analyst.ID] = [`MJ: Graph Edges|${String(edgeHidden['ID'])}`];
            const engine = await configure(provider);
            provider.ReadLog = [];
            const sub = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(sub.Nodes.map((n) => n.RecordID)).toContain('acc-1');
            expect(sub.Nodes.map((n) => n.RecordID)).not.toContain('acc-2');
            const edgeReads = provider.ReadsOf('MJ: Graph Edges');
            expect(edgeReads.length).toBeGreaterThan(0);
            expect(edgeReads.every((r) => r.UserID === analyst.ID)).toBe(true);
            expect(edgeReads[0].Filter).toContain(`[GraphID] = '${IDS.GraphCanon}'`);
            expect(edgeReads[0].MaxRows).toBe(GRAPH_MAX_STORED_EDGES_PER_STEP);
            expect(edgeReads[0].OrderBy).toBe('ID ASC');
        });

        it('serves an RLS-exempt caller from the cache with no per-step edge reads', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-1'), 0.8)],
                Accounts: [{ ID: 'acc-1', Name: 'One' }],
            });
            const engine = await configure(provider);
            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst); // loads the graph's cache once
            provider.ReadLog = [];
            const sub = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 2 }, analyst);
            expect(sub.Nodes.map((n) => n.RecordID)).toContain('acc-1');
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(0);
        });

        it('uses the preload cache when MJ: Graph Edges carries only Graph: Accessible Edges RLS and reader holds GraphPermission Read', async () => {
            const specs = [
                ...StandardEntitySpecs(),
                {
                    ID: '22222222-2222-4222-8222-222222222299',
                    Name: 'MJ: Graph Permissions',
                    Fields: [
                        { ID: 'gp-f1', Name: 'GraphID' },
                        { ID: 'gp-f2', Name: 'UserID' },
                        { ID: 'gp-f3', Name: 'RoleID' },
                        { ID: 'gp-f4', Name: 'PermissionLevel' },
                    ],
                },
            ];
            const provider = providerWith(
                {
                    'MJ: Graph Edges': [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-rls'), 0.8)],
                    Accounts: [{ ID: 'acc-rls', Name: 'RLS Preload Account' }],
                    'MJ: Graph Permissions': [
                        { ID: 'gp-analyst-canon', GraphID: IDS.GraphCanon, UserID: analyst.ID, RoleID: null, PermissionLevel: 'Read' },
                    ],
                },
                specs,
            );
            const edgeEntity = provider.EntityByName('MJ: Graph Edges')!;
            vi.spyOn(edgeEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
            vi.spyOn(edgeEntity, 'GetUserRowLevelSecurityInfo').mockReturnValue([
                new RowLevelSecurityFilterInfo({ ID: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID, Name: 'Graph: Accessible Edges' }),
            ]);

            const engine = await configure(provider);
            provider.ReadLog = [];
            const first = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(first.Nodes.map((n) => n.RecordID)).toContain('acc-rls');
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(1);
            expect(provider.ReadsOf('MJ: Graph Edges')[0].MaxRows).toBe(100_000); // keyset preload page size, not bounded step read (1000)

            provider.ReadLog = [];
            const second = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 2 }, analyst);
            expect(second.Nodes.map((n) => n.RecordID)).toContain('acc-rls');
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(0);
        });

        it('falls back to on-demand reads when MJ: Graph Edges carries a non-GraphPermission RLS filter or an API-key filter', async () => {
            const edgeVisible = StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-other'), 0.8);
            const provider = providerWith({
                'MJ: Graph Edges': [edgeVisible],
                Accounts: [{ ID: 'acc-other', Name: 'Other Filter Co' }],
            });
            const edgeEntity = provider.EntityByName('MJ: Graph Edges')!;
            vi.spyOn(edgeEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
            vi.spyOn(edgeEntity, 'GetUserRowLevelSecurityInfo').mockReturnValue([
                new RowLevelSecurityFilterInfo({ ID: '99999999-9999-4999-8999-999999999999', Name: 'Custom Edge RLS' }),
            ]);

            const engine = await configure(provider);
            provider.ReadLog = [];
            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            const customRlsReads = provider.ReadsOf('MJ: Graph Edges');
            expect(customRlsReads.length).toBeGreaterThan(0);
            expect(customRlsReads[0].MaxRows).toBe(GRAPH_MAX_STORED_EDGES_PER_STEP);
            expect(customRlsReads[0].UserID).toBe(analyst.ID);

            // Even when role RLS is Graph: Accessible Edges only, an API-key row filter falls back to the full filter path instead of using the preload cache.
            vi.spyOn(edgeEntity, 'GetUserRowLevelSecurityInfo').mockReturnValue([
                new RowLevelSecurityFilterInfo({ ID: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID, Name: 'Graph: Accessible Edges' }),
            ]);
            vi.spyOn(edgeEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('[GraphID] IS NOT NULL');
            provider.ReadLog = [];
            await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            const apiKeyReads = provider.ReadsOf('MJ: Graph Edges');
            expect(apiKeyReads.length).toBeGreaterThan(0);
            expect(apiKeyReads[0].MaxRows).toBe(GRAPH_MAX_STORED_EDGES_PER_STEP);
            expect(apiKeyReads[0].UserID).toBe(analyst.ID);

            // A user holding both an unfiltered role (UserExemptFromRowLevelSecurity=true) and an RLS role
            // MUST be turned away by EntityReadRLSMatchesFilterOnly even when GetUserRowLevelSecurityInfo matches.
            vi.spyOn(edgeEntity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('');
            vi.spyOn(edgeEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(true);
            expect(EntityReadRLSMatchesFilterOnly(edgeEntity, analyst, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID)).toBe(false);
        });

        it('falls back to DB reads or denies access when an AudienceReaders mix includes a principal without graph Read or with a custom RLS filter', async () => {
            const noGrantUser = MakeUser('u-no-grant', ['Analyst']);
            const filteredReader = MakeUser('u-filtered-reader', ['RestrictedReader']);
            const specs = [
                ...StandardEntitySpecs(),
                {
                    ID: '22222222-2222-4222-8222-222222222299',
                    Name: 'MJ: Graph Permissions',
                    Fields: [
                        { ID: 'gp-f1', Name: 'GraphID' },
                        { ID: 'gp-f2', Name: 'UserID' },
                        { ID: 'gp-f3', Name: 'RoleID' },
                        { ID: 'gp-f4', Name: 'PermissionLevel' },
                    ],
                },
            ];
            const provider = providerWith(
                {
                    'MJ: Graph Edges': [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-mix'), 0.8)],
                    Accounts: [{ ID: 'acc-mix', Name: 'Mixed Audience Account' }],
                    'MJ: Graph Permissions': [
                        { ID: 'gp-analyst-canon', GraphID: IDS.GraphCanon, UserID: analyst.ID, RoleID: null, PermissionLevel: 'Read' },
                        { ID: 'gp-filtered-canon', GraphID: IDS.GraphCanon, UserID: filteredReader.ID, RoleID: null, PermissionLevel: 'Read' },
                    ],
                },
                specs,
            );
            const edgeEntity = provider.EntityByName('MJ: Graph Edges')!;
            vi.spyOn(edgeEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
            vi.spyOn(edgeEntity, 'GetUserRowLevelSecurityInfo').mockImplementation((user: UserInfo) =>
                user.ID === filteredReader.ID
                    ? [new RowLevelSecurityFilterInfo({ ID: '88888888-8888-4888-8888-888888888888', Name: 'Reader Custom Filter' })]
                    : [new RowLevelSecurityFilterInfo({ ID: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID, Name: 'Graph: Accessible Edges' })],
            );

            const engine = await configure(provider);
            // Warm preload cache as analyst.
            const solo = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(solo.Nodes.map((n) => n.RecordID)).toContain('acc-mix');
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(1);

            // Audience mix where one reader lacks GraphPermission Read -> returns empty without serving cached edges.
            const deniedMix = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, AudienceReaders: [noGrantUser] }, analyst);
            expect(deniedMix.Nodes).toEqual([]);
            expect(deniedMix.Edges).toEqual([]);

            // Audience mix where reader holds GraphPermission Read but carries a non-Graph: Accessible Edges filter -> falls back to the full filter path instead of using the preload cache.
            provider.ReadLog = [];
            const customMix = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, AudienceReaders: [filteredReader] }, analyst);
            expect(customMix.Nodes.map((n) => n.RecordID)).toContain('acc-mix');
            const fallbackReads = provider.ReadsOf('MJ: Graph Edges');
            expect(fallbackReads.length).toBeGreaterThan(0);
            expect(fallbackReads[0].MaxRows).toBe(GRAPH_MAX_STORED_EDGES_PER_STEP);
            expect(fallbackReads.some((r) => r.UserID === filteredReader.ID)).toBe(true);
        });

        it('honors a direct None deny over role/admin grants with the preload cache and batches admin denies in FilterReadableGraphs', async () => {
            const adminWithDeny = MakeUser('u-admin-deny', ['Administrator']);
            const roleReaderDenied = MakeUser('u-role-denied', ['Analyst']);
            const rows = CanonMetadataRows();
            const specs = [
                ...StandardEntitySpecs(),
                {
                    ID: '22222222-2222-4222-8222-222222222299',
                    Name: 'MJ: Graph Permissions',
                    Fields: [
                        { ID: 'gp-f1', Name: 'GraphID' },
                        { ID: 'gp-f2', Name: 'UserID' },
                        { ID: 'gp-f3', Name: 'RoleID' },
                        { ID: 'gp-f4', Name: 'PermissionLevel' },
                    ],
                },
            ];
            const provider = providerWith(
                {
                    'MJ: Graphs': rows['MJ: Graphs'].map((g) => ({ ...g, LoadMode: 'Preload' })),
                    'MJ: Graph Edges': [
                        StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-c'), 0.9),
                        StoredEdge(IDS.GraphNetwork, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-n'), 0.9),
                    ],
                    Accounts: [
                        { ID: 'acc-c', Name: 'Canon Co' },
                        { ID: 'acc-n', Name: 'Network Co' },
                    ],
                    'MJ: Graph Permissions': [
                        { ID: 'gp-role-analyst-canon', GraphID: IDS.GraphCanon, UserID: null, RoleID: 'role-Analyst', PermissionLevel: 'Read' },
                        { ID: 'gp-role-analyst-net', GraphID: IDS.GraphNetwork, UserID: null, RoleID: 'role-Analyst', PermissionLevel: 'Read' },
                        { ID: 'gp-direct-deny-role-user', GraphID: IDS.GraphCanon, UserID: roleReaderDenied.ID, RoleID: null, PermissionLevel: 'None' },
                        { ID: 'gp-direct-deny-admin-net', GraphID: IDS.GraphNetwork, UserID: adminWithDeny.ID, RoleID: null, PermissionLevel: 'None' },
                    ],
                },
                specs,
            );
            const edgeEntity = provider.EntityByName('MJ: Graph Edges')!;
            vi.spyOn(edgeEntity, 'UserExemptFromRowLevelSecurity').mockReturnValue(false);
            vi.spyOn(edgeEntity, 'GetUserRowLevelSecurityInfo').mockReturnValue([
                new RowLevelSecurityFilterInfo({ ID: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID, Name: 'Graph: Accessible Edges' }),
            ]);

            const engine = await configure(provider);
            // Warm both preload caches as analyst (whose role holds Read on both graphs).
            expect((await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst)).Nodes.map((n) => n.RecordID)).toContain('acc-c');
            expect((await engine.Subgraph('Member Network', canonSeed, { Depth: 1 }, analyst)).Nodes.map((n) => n.RecordID)).toContain('acc-n');
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(2);

            // Role-granted reader with a direct None deny on MJ Canon is blocked even when cache is warm.
            provider.ReadLog = [];
            expect((await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, roleReaderDenied)).Nodes).toEqual([]);
            expect(await engine.CheckGraphPermission(roleReaderDenied, IDS.GraphCanon, 'Read', provider)).toBe(false);
            expect((await engine.FilterReadableGraphs(engine.Graphs, roleReaderDenied, undefined, provider)).map((g) => g.ID)).toEqual([
                IDS.GraphNetwork,
            ]);

            // Batched admin deny check excludes Member Network in one Permission Read while serving MJ Canon from cache.
            provider.ReadLog = [];
            const readableForAdmin = await engine.FilterReadableGraphs(engine.Graphs, adminWithDeny, undefined, provider);
            expect(readableForAdmin.map((g) => g.ID)).toEqual([IDS.GraphCanon]);
            const permReads = provider.ReadsOf('MJ: Graph Permissions');
            expect(permReads).toHaveLength(1);
            expect(permReads[0].Filter).toContain("PermissionLevel='None'");
            expect(permReads[0].Filter).toContain(IDS.GraphCanon);
            expect(permReads[0].Filter).toContain(IDS.GraphNetwork);

            expect(await engine.CheckGraphPermission(adminWithDeny, IDS.GraphNetwork, 'Read', provider)).toBe(false);
            expect((await engine.Subgraph('Member Network', canonSeed, { Depth: 1 }, adminWithDeny)).Nodes).toEqual([]);
            provider.ReadLog = [];
            expect((await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, adminWithDeny)).Nodes.map((n) => n.RecordID)).toContain('acc-c');
            expect(provider.ReadsOf('MJ: Graph Edges')).toHaveLength(0);
        });

        it('honours IncludeProposed on a Preload graph by reading proposed edges on demand', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('acc-p'), 0.8, 'Proposed')],
                Accounts: [{ ID: 'acc-p', Name: 'Proposed Co' }],
            });
            const engine = await configure(provider);
            const without = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1 }, analyst);
            expect(without.Nodes.map((n) => n.RecordID)).not.toContain('acc-p');
            const withProposed = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 1, IncludeProposed: true }, analyst);
            expect(withProposed.Nodes.map((n) => n.RecordID)).toContain('acc-p');
        });

        it('reads an OnDemand graph per step, filtered by its GraphID, never another graph', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [
                    StoredEdge(IDS.GraphNetwork, IDS.EdgeTypeRelated, 'Related To', NODE.Account('a1'), NODE.Account('a2'), 0.9),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Account('a1'), NODE.Account('a3'), 0.9),
                ],
                Accounts: [
                    { ID: 'a1', Name: 'A1' },
                    { ID: 'a2', Name: 'A2' },
                    { ID: 'a3', Name: 'A3' },
                ],
            });
            const engine = await configure(provider);
            provider.ReadLog = [];
            const sub = await engine.Subgraph('Member Network', [{ EntityName: 'Accounts', RecordID: 'a1' }], { Depth: 1 }, analyst);
            expect(sub.Nodes.map((n) => n.RecordID).sort()).toEqual(['a1', 'a2']);
            expect(provider.ReadsOf('MJ: Graph Edges').every((r) => r.Filter.includes(IDS.GraphNetwork))).toBe(true);
        });
    });

    describe('audience during traversal', () => {
        it('never expands through a node a reader cannot see', async () => {
            const provider = providerWith({
                'MJ: Graph Edges': [
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('mid'), 0.9),
                    StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Account('mid'), NODE.Account('far'), 0.9),
                ],
                Accounts: [
                    { ID: 'mid', Name: 'Middle' },
                    { ID: 'far', Name: 'Far' },
                ],
            });
            const reader = MakeUser('u-reader', ['Analyst']);
            provider.HiddenFor[reader.ID] = ['Accounts|mid'];
            const engine = await configure(provider);

            const callerOnly = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 2 }, analyst);
            expect(callerOnly.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr, 'mid', 'far']);

            const withReader = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 2, AudienceReaders: [reader] }, analyst);
            // 'far' is visible to both, but only reachable through 'mid', which the reader cannot see.
            expect(withReader.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr]);
            expect(provider.ReadsOf('Accounts', reader.ID).length).toBeGreaterThan(0);
        });
    });

    describe('derived edges under an audience', () => {
        it('keeps a derived edge only when every principal derives it (a reader who cannot read the join rows loses it)', async () => {
            const specs = StandardEntitySpecs({ AccountContacts: { ReadRoles: ['Analyst'] } });
            const rows = CanonMetadataRows();
            const provider = providerWith(
                {
                    'MJ: Graph Edge Providers': [
                        {
                            ID: 'prov-join',
                            GraphID: IDS.GraphNetwork,
                            Name: 'Contacts',
                            DriverClass: 'JoinEntityEdgeProvider',
                            Configuration: JSON.stringify({ JoinEntity: 'AccountContacts', SourceField: 'AccountID', SourceEntity: 'Accounts', TargetField: 'ContactID', TargetEntity: 'Contacts', EdgeTypeName: 'Has Contact' }),
                            Sequence: 1,
                            IsActive: true,
                        },
                    ],
                    'MJ: Graph Edges': rows['MJ: Graph Edges'],
                    AccountContacts: [{ ID: 'ac-1', AccountID: 'acc-1', ContactID: 'con-1' }],
                    Accounts: [{ ID: 'acc-1', Name: 'Acme' }],
                    Contacts: [{ ID: 'con-1', FullName: 'Pat' }],
                },
                specs,
            );
            const engine = await configure(provider);
            const seed = [{ EntityName: 'Accounts', RecordID: 'acc-1' }];
            const alone = await engine.Subgraph('Member Network', seed, { Depth: 1 }, analyst);
            expect(alone.Nodes.map((n) => n.RecordID)).toEqual(['acc-1', 'con-1']);

            const guest = MakeUser('u-guest', ['Guest']); // reads Accounts and Contacts, not AccountContacts
            const withGuest = await engine.Subgraph('Member Network', seed, { Depth: 1, AudienceReaders: [guest] }, analyst);
            expect(withGuest.Nodes.map((n) => n.RecordID)).toEqual(['acc-1']);
        });
    });

    describe('caps, cycles and determinism', () => {
        function chainProvider(): FakeGraphProvider {
            const ids = ['n1', 'n2', 'n3', 'n4', 'n5'];
            const edges = [StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('n1'), 0.9)];
            for (let i = 0; i < ids.length - 1; i++) {
                edges.push(StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Account(ids[i]), NODE.Account(ids[i + 1]), 0.9));
            }
            edges.push(StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Account('n5'), NODE.Account('n1'), 0.9)); // cycle
            return providerWith({ 'MJ: Graph Edges': edges, Accounts: ids.map((id) => ({ ID: id, Name: id.toUpperCase() })) });
        }

        it('stops at the depth limit and terminates on cycles', async () => {
            const engine = await configure(chainProvider());
            const sub = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 2 }, analyst);
            expect(sub.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr, 'n1', 'n2', 'n5']);
            const deep = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 99 }, analyst);
            expect(deep.Nodes).toHaveLength(6);
            expect(deep.Nodes.find((n) => n.RecordID === 'n3')?.Hop).toBe(3);
        });

        it('stops at MaxNodes and says so', async () => {
            const engine = await configure(chainProvider());
            const sub = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 4, MaxNodes: 2 }, analyst);
            expect(sub.Nodes).toHaveLength(2);
            expect(sub.Message).toContain('2-node limit');
        });

        it('clamps depth to 1..4 and MaxNodes to 1..200', () => {
            expect(ClampGraphDepth(99)).toBe(4);
            expect(ClampGraphDepth(0)).toBe(1);
            expect(ClampGraphDepth(undefined)).toBe(2);
            expect(ClampGraphMaxNodes(5000)).toBe(200);
            expect(ClampGraphMaxNodes(-3)).toBe(1);
        });

        describe('FindPath', () => {
            const n3 = NODE.Account('n3');

            it('returns the fewest-hop path, in order, with the edge joining each pair', async () => {
                const chainProv = chainProvider();
                const engine = await configure(chainProv);
                const path = await engine.FindPath('MJ Canon', canonSeed[0], n3, {}, analyst);
                expect(path.Found).toBe(true);
                expect(path.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr, 'n1', 'n2', 'n3']);
                expect(path.Edges).toHaveLength(3);
                expect(path.Edges[2].Source.RecordID).toBe('n2');
                expect(path.PathWeight).toBeCloseTo(path.Nodes[3].PathWeight ?? 0);
                expect(engine.DescribePathForPrompt(path)).toContain('### Graph Path (3 hops');
                expect(engine.DescribePathForPrompt(path, chainProv)).toContain('### Graph Path (3 hops');
            });

            it('says no path when the end is beyond the depth limit', async () => {
                const engine = await configure(chainProvider());
                const path = await engine.FindPath('MJ Canon', canonSeed[0], n3, { Depth: 2 }, analyst);
                expect(path.Found).toBe(false);
                expect(path.Nodes).toEqual([]);
                expect(path.Message).toBe('No path found within 2 hops.');
                expect(engine.DescribePathForPrompt(path)).toContain('No graph path found');
            });

            it('never routes through a node the caller cannot see, and gives a hidden end the same answer as an unconnected one', async () => {
                const provider = chainProvider();
                provider.HiddenFor[analyst.ID] = ['Accounts|n2'];
                const engine = await configure(provider);
                const around = await engine.FindPath('MJ Canon', canonSeed[0], n3, {}, analyst);
                expect(around.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr, 'n1', 'n5', 'n4', 'n3']);
                const hidden = await engine.FindPath('MJ Canon', canonSeed[0], NODE.Account('n2'), {}, analyst);
                const missing = await engine.FindPath('MJ Canon', canonSeed[0], NODE.Account('no-such-row'), {}, analyst);
                expect(hidden.Found).toBe(false);
                expect(hidden.Message).toBe(missing.Message);
            });

            it('treats a path from a node to itself as found with no edges, and reports an unknown graph', async () => {
                const engine = await configure(chainProvider());
                const self = await engine.FindPath('MJ Canon', n3, n3, {}, analyst);
                expect(self.Found).toBe(true);
                expect(self.Nodes.map((n) => n.RecordID)).toEqual(['n3']);
                expect(self.Edges).toEqual([]);
                const unknown = await engine.FindPath('No Such Graph', canonSeed[0], n3, {}, analyst);
                expect(unknown.Found).toBe(false);
                expect(unknown.Message).toContain('was not found or is not active');
            });

            it('resolves a visible direct-hop target before MaxNodes neighbor truncation while still enforcing visibility', async () => {
                const accounts: Array<{ ID: string; Name: string }> = [];
                const edges = [];
                for (let i = 0; i < 12; i++) {
                    const id = `a-sib-${String(i).padStart(2, '0')}`;
                    accounts.push({ ID: id, Name: id });
                    edges.push(StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account(id), 0.9));
                }
                accounts.push({ ID: 'z-target', Name: 'Direct Target' });
                edges.push(StoredEdge(IDS.GraphCanon, IDS.EdgeTypeRelated, 'Related To', NODE.Concept(IDS.ConceptOpenAr), NODE.Account('z-target'), 0.9));
                const provider = providerWith({ 'MJ: Graph Edges': edges, Accounts: accounts });

                const engine = await configure(provider);
                const found = await engine.FindPath('MJ Canon', canonSeed[0], NODE.Account('z-target'), { MaxNodes: 5 }, analyst);
                expect(found.Found).toBe(true);
                expect(found.Nodes.map((n) => n.RecordID)).toEqual([IDS.ConceptOpenAr, 'z-target']);

                provider.HiddenFor[analyst.ID] = ['Accounts|z-target'];
                const denied = await engine.FindPath('MJ Canon', canonSeed[0], NODE.Account('z-target'), { MaxNodes: 5 }, analyst);
                expect(denied.Found).toBe(false);
            });
        });

        it('returns the same nodes in the same order every run, with path provenance', async () => {
            const engine = await configure(chainProvider());
            const a = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 3 }, analyst);
            const b = await engine.Subgraph('MJ Canon', canonSeed, { Depth: 3 }, analyst);
            expect(a.Nodes.map((n) => n.Key)).toEqual(b.Nodes.map((n) => n.Key));
            const n2 = a.Nodes.find((n) => n.RecordID === 'n2');
            expect(n2?.ParentKey).toBe(a.Nodes.find((n) => n.RecordID === 'n1')?.Key);
            expect(n2?.ViaEdgeID).toBeTruthy();
            expect(engine.DescribeForPrompt(a)).toContain('### Semantic Graph Context');
        });
    });

    describe('CanUserApproveGraph', () => {
        function makeAuthList(grantedRoleId: string, name: string = GRAPH_APPROVE_EDGES_AUTHORIZATION): AuthorizationInfo[] {
            const authId = 'auth-graph-approve';
            const owningProvider = new FakeGraphProvider();
            owningProvider.AuthorizationRoles = [
                new AuthorizationRoleInfo({ ID: 'ar-graph-approve', AuthorizationID: authId, RoleID: grantedRoleId, Type: 'Allow' }),
            ];
            return [new AuthorizationInfo({ ID: authId, Name: name, ParentID: null, IsActive: true }, owningProvider)];
        }

        it('fails closed when user, authorizations, or the seeded authorization are missing', () => {
            const execRoleId = executive.UserRoles[1].RoleID;
            const auths = makeAuthList(execRoleId);
            expect(CanUserApproveGraph(undefined, auths)).toBe(false);
            expect(CanUserApproveGraph(null, auths)).toBe(false);
            expect(CanUserApproveGraph(executive, undefined)).toBe(false);
            expect(CanUserApproveGraph(executive, [])).toBe(false);
            expect(CanUserApproveGraph(executive, makeAuthList(execRoleId, 'Some Other Authorization'))).toBe(false);
        });

        it('allows callers holding the granted role (or Owner) and denies callers without it', () => {
            const execRoleId = executive.UserRoles[1].RoleID;
            const auths = makeAuthList(execRoleId);
            expect(CanUserApproveGraph(analyst, auths)).toBe(false);
            expect(CanUserApproveGraph(executive, auths)).toBe(true);
        });
    });

    describe('Astra R11-H4: secondary-provider concept cache isolation', () => {
        it('isolates identical graph and concept UUIDs across primary provider A and secondary provider B', async () => {
            const sharedGraphId = '99110000-0000-4000-8000-000000000001';
            const sharedConceptId = '99110000-0000-4000-8000-000000000002';
            const claire = MakeUser('99110000-0000-4000-8000-0000000000c1', ['Analyst'], 'User');

            const baseMeta = CanonMetadataRows();
            const providerA = new FakeGraphProvider(StandardEntitySpecs());
            Object.assign(providerA, { InstanceConnectionString: 'postgres://icf-tenant-a-h4.invalid/mj' });
            providerA.Reset(
                {
                    ...baseMeta,
                    'MJ: Graphs': [
                        { ID: sharedGraphId, Name: 'ICF Canon A', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'Preload', Status: 'Active', StaleMemberPolicy: 'Hide' },
                    ],
                    'MJ: Graph Concepts': [
                        { ID: sharedConceptId, GraphID: sharedGraphId, Name: 'ICF Tenant A Roquefort Standard', Status: 'Approved', Origin: 'Declared' },
                    ],
                    'MJ: Graph Edges': [],
                    'MJ: Graph Edge Providers': [],
                },
                StandardEntitySpecs(),
            );

            const providerB = new FakeGraphProvider(StandardEntitySpecs());
            Object.assign(providerB, { InstanceConnectionString: 'postgres://icf-tenant-b-h4.invalid/mj' });
            providerB.Reset(
                {
                    ...baseMeta,
                    'MJ: Graphs': [
                        { ID: sharedGraphId, Name: 'ICF Canon B', GraphTypeID: IDS.GraphTypeCanon, LoadMode: 'Preload', Status: 'Active', StaleMemberPolicy: 'Hide' },
                    ],
                    'MJ: Graph Concepts': [
                        { ID: sharedConceptId, GraphID: sharedGraphId, Name: 'ICF Tenant B Brie Standard', Status: 'Approved', Origin: 'Declared' },
                    ],
                    'MJ: Graph Edges': [],
                    'MJ: Graph Edge Providers': [],
                },
                StandardEntitySpecs(),
            );

            const engine = new GraphEngine();
            await engine.Config(true, claire, providerA);
            await engine.EnsureGraphConceptsLoaded(sharedGraphId, claire, providerA);
            await engine.EnsureGraphConceptsLoaded(sharedGraphId, claire, providerB);

            const conceptsA = engine.GetConceptsByIDForProvider(providerA);
            const conceptsB = engine.GetConceptsByIDForProvider(providerB);
            expect(conceptsA.Get(sharedConceptId)?.Name).toBe('ICF Tenant A Roquefort Standard');
            expect(conceptsB.Get(sharedConceptId)?.Name).toBe('ICF Tenant B Brie Standard');
            expect(engine.ConceptsForGraph(sharedGraphId, providerA).map((c) => c.Name)).toEqual(['ICF Tenant A Roquefort Standard']);
            expect(engine.ConceptsForGraph(sharedGraphId, providerB).map((c) => c.Name)).toEqual(['ICF Tenant B Brie Standard']);
        });
    });
});
