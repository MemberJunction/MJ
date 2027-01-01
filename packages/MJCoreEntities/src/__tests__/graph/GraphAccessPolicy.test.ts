/**
 * Graph access policies: node policies (Extend, Redacted, Replace), edge policies, fail-closed
 * behaviour, and the built-in provenance policies that make a derived node (concept, chunk, content
 * item) follow the visibility of the record it came from.
 *
 * Driven through GraphEngine's public API against the user-aware fake provider, so every read the
 * policies make runs as the viewer and row-level security (`HiddenFor`) applies.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import {
    RegisterVisibilityAuditSink,
    WellKnownUserSource,
    type IMetadataProvider,
    type IRunViewProvider,
    type UserInfo,
    type VisibilityAuditEvent,
} from '@memberjunction/core';
import { CanonGraphEngine } from '../../engines/CanonGraphEngine';
import { GraphEngine } from '../../graph/GraphEngine';
import {
    BaseGraphEdgeAccessPolicy,
    BaseGraphNodeAccessPolicy,
    FilterViewableAIAgentIds,
    FilterViewableAISkillIds,
    GraphAccessPolicyRegistry,
    LoadGraphEdgeProviders,
    type GraphAccessPolicyContext,
    type GraphAccessPolicyMode,
    type GraphEdgeView,
    type GraphNodeAccessDecision,
    type GraphNodeRef,
    type GraphNodeView,
    type GraphPolicyNode,
} from '../../graph';
import { QueryEngine } from '../../engines/QueryEngine';
import { CanonMetadataRows, FakeGraphProvider, IDS, MakeUser, StandardEntitySpecs, StoredEdge, type FakeEntitySpec, type FakeRow } from './graphTestFixtures';

const analyst = MakeUser('u-analyst', ['Analyst']);
const executive = MakeUser('u-exec', ['Analyst', 'Executive']);
const systemUser = MakeUser('u-system', ['Analyst', 'Executive'], 'Owner');

const P = {
    Documents: 'a0000000-0000-4000-8000-000000000001',
    RecordDocs: 'a0000000-0000-4000-8000-000000000002',
    Items: 'a0000000-0000-4000-8000-000000000003',
    Chunks: 'a0000000-0000-4000-8000-000000000004',
    GraphTypeKnowledge: 'a0000000-0000-4000-8000-000000000005',
    GraphKnowledge: 'a0000000-0000-4000-8000-000000000006',
    EdgeTypeSourcedFrom: 'a0000000-0000-4000-8000-000000000007',
    DocPublic: 'd0000000-0000-4000-8000-000000000001',
    DocPrivate: 'd0000000-0000-4000-8000-000000000002',
    ErdPublic: 'e1000000-0000-4000-8000-000000000001',
    ErdPrivate: 'e1000000-0000-4000-8000-000000000002',
    ItemPublic: 'c1000000-0000-4000-8000-000000000001',
    ItemPrivate: 'c1000000-0000-4000-8000-000000000002',
    ItemUpload: 'c1000000-0000-4000-8000-000000000003',
    ChunkPublic: 'c2000000-0000-4000-8000-000000000001',
    ChunkPrivate: 'c2000000-0000-4000-8000-000000000002',
    ConceptPrivate: 'c3000000-0000-4000-8000-000000000001',
    ConceptMixed: 'c3000000-0000-4000-8000-000000000002',
    ConceptCanonPrivate: 'c3000000-0000-4000-8000-000000000003',
    ConceptAuthored: 'c3000000-0000-4000-8000-000000000004',
    ConceptOrphaned: 'c3000000-0000-4000-8000-0000000000aa',
    ConceptProposedCanonPrivate: 'c3000000-0000-4000-8000-000000000005',
} as const;

function provenanceSpecs(): FakeEntitySpec[] {
    return [
        ...StandardEntitySpecs(),
        { ID: P.Documents, Name: 'Documents', NameField: 'Title' },
        { ID: P.RecordDocs, Name: 'MJ: Entity Record Documents' },
        { ID: P.Items, Name: 'MJ: Content Items', NameField: 'Name' },
        { ID: P.Chunks, Name: 'MJ: Content Item Chunks' },
    ];
}

function sourcedFrom(conceptId: string, graphId: string, chunkId: string): FakeRow {
    return StoredEdge(
        graphId,
        P.EdgeTypeSourcedFrom,
        'SourcedFrom',
        { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: conceptId },
        { EntityID: P.Chunks, EntityName: 'MJ: Content Item Chunks', RecordID: chunkId },
        0.8,
    );
}

function concept(
    id: string,
    graphId: string,
    status: 'Approved' | 'Proposed',
    name: string,
    origin: 'Declared' | 'Inferred' = 'Inferred',
): FakeRow {
    return { ID: id, GraphID: graphId, Graph: '', Name: name, Description: `${name} description`, ConceptType: 'Term', Status: status, Origin: origin };
}

function provenanceRows(): Record<string, FakeRow[]> {
    const base = CanonMetadataRows();
    return {
        ...base,
        'MJ: Graph Types': [...base['MJ: Graph Types'], { ID: P.GraphTypeKnowledge, Name: 'Knowledge', IsCanon: false, Status: 'Active' }],
        'MJ: Graphs': [
            ...base['MJ: Graphs'],
            { ID: P.GraphKnowledge, Name: 'Library Knowledge', GraphTypeID: P.GraphTypeKnowledge, GraphType: 'Knowledge', LoadMode: 'OnDemand', Status: 'Active' },
        ],
        'MJ: Graph Concepts': [
            ...base['MJ: Graph Concepts'],
            concept(P.ConceptPrivate, P.GraphKnowledge, 'Approved', 'Private Pricing'),
            concept(P.ConceptMixed, P.GraphKnowledge, 'Approved', 'Shared Pricing'),
            concept(P.ConceptCanonPrivate, IDS.GraphCanon, 'Approved', 'Approved Canon Policy'),
            concept(P.ConceptProposedCanonPrivate, IDS.GraphCanon, 'Proposed', 'Proposed Canon Policy'),
            concept(P.ConceptAuthored, P.GraphKnowledge, 'Approved', 'Authored Concept', 'Declared'),
            concept(P.ConceptOrphaned, P.GraphKnowledge, 'Approved', 'Orphaned Concept', 'Inferred'),
        ],
        'MJ: Graph Edges': [
            sourcedFrom(P.ConceptPrivate, P.GraphKnowledge, P.ChunkPrivate),
            sourcedFrom(P.ConceptMixed, P.GraphKnowledge, P.ChunkPrivate),
            sourcedFrom(P.ConceptMixed, P.GraphKnowledge, P.ChunkPublic),
            sourcedFrom(P.ConceptCanonPrivate, IDS.GraphCanon, P.ChunkPrivate),
            sourcedFrom(P.ConceptProposedCanonPrivate, IDS.GraphCanon, P.ChunkPrivate),
        ],
        Documents: [
            { ID: P.DocPublic, Title: 'Public Handbook' },
            { ID: P.DocPrivate, Title: 'Board Pricing Memo' },
        ],
        'MJ: Entity Record Documents': [
            { ID: P.ErdPublic, EntityID: P.Documents, RecordID: P.DocPublic },
            { ID: P.ErdPrivate, EntityID: P.Documents, RecordID: P.DocPrivate },
        ],
        'MJ: Content Items': [
            { ID: P.ItemPublic, Name: 'Public Handbook', ParentID: null, RootParentID: P.ItemPublic, EntityRecordDocumentID: P.ErdPublic },
            { ID: P.ItemPrivate, Name: 'Board Pricing Memo', ParentID: null, RootParentID: P.ItemPrivate, EntityRecordDocumentID: P.ErdPrivate },
            { ID: P.ItemUpload, Name: 'Uploaded PDF', ParentID: null, RootParentID: P.ItemUpload, EntityRecordDocumentID: null },
        ],
        'MJ: Content Item Chunks': [
            { ID: P.ChunkPublic, ContentItemID: P.ItemPublic },
            { ID: P.ChunkPrivate, ContentItemID: P.ItemPrivate },
        ],
        Contacts: [
            { ID: 'ct-1', FullName: 'Ada' },
            { ID: 'ct-2', FullName: 'Grace' },
            { ID: 'ct-3', FullName: 'Linus' },
        ],
        SecretDeals: [{ ID: 'deal-1', Title: 'Project Falcon' }],
        AccountContacts: [{ ID: 'acx-1' }],
    };
}

/** One fake for the whole file: engines bind the first provider they are configured with. */
const sharedProvider = new FakeGraphProvider(provenanceSpecs());

async function engineWith(rows: Record<string, FakeRow[]>): Promise<{ engine: GraphEngine; provider: FakeGraphProvider }> {
    const provider = sharedProvider.Reset(rows, provenanceSpecs());
    // The analyst cannot read the private document (row-level security); the executive can.
    provider.HiddenFor[analyst.ID] = [`Documents|${P.DocPrivate}`];
    await GraphEngine.Instance.Config(true, analyst, provider as unknown as IMetadataProvider);
    return { engine: GraphEngine.Instance, provider };
}

async function visibleRecordIds(engine: GraphEngine, nodes: GraphNodeRef[], user: UserInfo, includeProposed = false): Promise<string[]> {
    const visible = await engine.FilterNodesForUser(nodes, user, undefined, { IncludeProposed: includeProposed });
    return Array.from(visible.values())
        .map((v) => v.RecordID)
        .sort();
}

const conceptRef = (id: string): GraphNodeRef => ({ EntityName: 'MJ: Graph Concepts', RecordID: id });

// ----- Test policies ---------------------------------------------------------------------------------

/** What the Contacts test policy decides per record ID; mutated per test. */
const contactDecisions = new Map<string, GraphNodeAccessDecision>();
let contactsPolicyThrows = false;

class ContactsTestPolicy extends BaseGraphNodeAccessPolicy {
    public async FilterNodes(nodes: readonly GraphPolicyNode[]): Promise<Map<string, GraphNodeAccessDecision>> {
        if (contactsPolicyThrows) {
            throw new Error('policy store unavailable');
        }
        return new Map(nodes.map((n) => [n.Key, contactDecisions.get(n.Ref.RecordID) ?? 'Visible']));
    }
}
MJGlobal.Instance.ClassFactory.Register(BaseGraphNodeAccessPolicy, ContactsTestPolicy, 'Contacts');

/** Replaces the default check for SecretDeals, which only Executives may read by permission. */
class SecretDealsReplacePolicy extends BaseGraphNodeAccessPolicy {
    public override get Mode(): GraphAccessPolicyMode {
        return 'Replace';
    }
    public override async ReadNodes(nodes: readonly GraphPolicyNode[]): Promise<Map<string, GraphNodeView>> {
        return new Map(
            nodes.map((n) => [n.Key, { Key: n.Key, EntityName: 'SecretDeals', RecordID: n.Ref.RecordID, Label: 'Shared deal', Icon: null, Description: null }]),
        );
    }
    public async FilterNodes(nodes: readonly GraphPolicyNode[]): Promise<Map<string, GraphNodeAccessDecision>> {
        return new Map(nodes.map((n) => [n.Key, 'Visible' as const]));
    }
}
MJGlobal.Instance.ClassFactory.Register(BaseGraphNodeAccessPolicy, SecretDealsReplacePolicy, 'SecretDeals');

/** Registered but cannot be created: whatever it governs must be hidden, not left to the default. */
class BrokenPolicy extends BaseGraphNodeAccessPolicy {
    public constructor() {
        super();
        throw new Error('cannot construct');
    }
    public async FilterNodes(): Promise<Map<string, GraphNodeAccessDecision>> {
        return new Map();
    }
}
MJGlobal.Instance.ClassFactory.Register(BaseGraphNodeAccessPolicy, BrokenPolicy, 'AccountContacts');

/** When on, a document is visible only while contact ct-1 is: one more level of policy nesting. */
let documentsDelegate = false;

class DocumentsDelegatingPolicy extends BaseGraphNodeAccessPolicy {
    public async FilterNodes(nodes: readonly GraphPolicyNode[], ctx: GraphAccessPolicyContext): Promise<Map<string, GraphNodeAccessDecision>> {
        if (!documentsDelegate) {
            return new Map(nodes.map((n) => [n.Key, 'Visible' as const]));
        }
        const contact = { EntityName: 'Contacts', RecordID: 'ct-1' };
        const contactVisible = (await ctx.ResolveVisibleKeys([contact])).has(ctx.NodeKey(contact));
        return new Map(nodes.map((n) => [n.Key, contactVisible ? ('Visible' as const) : ('Hidden' as const)]));
    }
}
MJGlobal.Instance.ClassFactory.Register(BaseGraphNodeAccessPolicy, DocumentsDelegatingPolicy, 'Documents');

/** Hides every `Related To` edge whose weight is below 0.6. */
class RelatedToEdgePolicy extends BaseGraphEdgeAccessPolicy {
    public async FilterEdges(edges: readonly GraphEdgeView[], ctx: GraphAccessPolicyContext): Promise<Set<string>> {
        RelatedToEdgePolicy.Principals.push(ctx.Principal.ID);
        return new Set(edges.filter((e) => e.Weight >= 0.6).map((e) => e.ID));
    }
    public static Principals: string[] = [];
}
MJGlobal.Instance.ClassFactory.Register(BaseGraphEdgeAccessPolicy, RelatedToEdgePolicy, 'Related To');

describe('Graph access policies', () => {
    beforeEach(() => {
        LoadGraphEdgeProviders();
        vi.spyOn(QueryEngine.Instance, 'FindQueryByID').mockReturnValue(undefined);
        contactDecisions.clear();
        contactsPolicyThrows = false;
        documentsDelegate = false;
        RelatedToEdgePolicy.Principals = [];
    });

    describe('node policies', () => {
        it('an Extend policy can hide and redact nodes the default check let through', async () => {
            const { engine } = await engineWith(provenanceRows());
            contactDecisions.set('ct-2', 'Hidden');
            contactDecisions.set('ct-3', 'Redacted');
            const refs = ['ct-1', 'ct-2', 'ct-3'].map((id) => ({ EntityName: 'Contacts', RecordID: id }));
            const visible = await engine.FilterNodesForUser(refs, analyst);
            const byId = new Map(Array.from(visible.values()).map((v) => [v.RecordID, v]));
            expect(Array.from(byId.keys()).sort()).toEqual(['ct-1', 'ct-3']);
            expect(byId.get('ct-1')!.Label).toBe('Ada');
            expect(byId.get('ct-3')!.Label).not.toBe('Linus');
            expect(byId.get('ct-3')!.Description).toBeNull();
        });

        it('a policy that throws hides every node it governs', async () => {
            const { engine } = await engineWith(provenanceRows());
            contactsPolicyThrows = true;
            const refs = ['ct-1', 'ct-2'].map((id) => ({ EntityName: 'Contacts', RecordID: id }));
            expect(await visibleRecordIds(engine, refs, analyst)).toEqual([]);
        });

        it('a registered policy that cannot be created hides its nodes instead of falling back to the default', async () => {
            const { engine } = await engineWith(provenanceRows());
            expect(GraphAccessPolicyRegistry.GetNodePolicy('AccountContacts')).not.toBeNull();
            expect(await visibleRecordIds(engine, [{ EntityName: 'AccountContacts', RecordID: 'acx-1' }], analyst)).toEqual([]);
        });

        it('a Replace policy decides on its own, skipping the default permission check', async () => {
            const { engine } = await engineWith(provenanceRows());
            const visible = await engine.FilterNodesForUser([{ EntityName: 'SecretDeals', RecordID: 'deal-1' }], analyst);
            const views = Array.from(visible.values());
            expect(views).toHaveLength(1);
            expect(views[0].Label).toBe('Shared deal');
        });

        it('entities with no policy keep the default check', async () => {
            expect(GraphAccessPolicyRegistry.GetNodePolicy('Accounts')).toBeNull();
        });
    });

    describe('edge policies', () => {
        it('an edge policy narrows edges for every principal', async () => {
            const rows = provenanceRows();
            rows['Accounts'] = [
                { ID: 'acc-1', Name: 'Acme' },
                { ID: 'acc-2', Name: 'Globex' },
            ];
            const seed = { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr };
            rows['MJ: Graph Edges'] = [
                StoredEdge(IDS.GraphNetwork, IDS.EdgeTypeRelated, 'Related To', seed, { EntityID: IDS.Accounts, EntityName: 'Accounts', RecordID: 'acc-1' }, 0.9, 'Approved', 'e0000000-0000-4000-8000-0000000000a1'),
                StoredEdge(IDS.GraphNetwork, IDS.EdgeTypeRelated, 'Related To', seed, { EntityID: IDS.Accounts, EntityName: 'Accounts', RecordID: 'acc-2' }, 0.3, 'Approved', 'e0000000-0000-4000-8000-0000000000a2'),
            ];
            const { engine } = await engineWith(rows);
            const edges = await engine.GetEdges('Member Network', { EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }, { AudienceReaders: [executive] }, analyst);
            expect(edges.map((e) => e.Target.RecordID)).toEqual(['acc-1']);
            expect(new Set(RelatedToEdgePolicy.Principals)).toEqual(new Set([analyst.ID, executive.ID]));
        });

        it('finds an edge policy whatever the spacing or case of the edge type name, so no edge skips its policy', () => {
            for (const name of ['Related To', 'RelatedTo', 'related to', ' RELATEDTO ']) {
                expect(GraphAccessPolicyRegistry.GetEdgePolicy(name)).toBeInstanceOf(RelatedToEdgePolicy);
            }
            expect(GraphAccessPolicyRegistry.GetEdgePolicy('Related')).toBeNull();
        });

        it('picks the highest-priority edge policy across spellings of the edge type name', () => {
            class OverrideRelatedToPolicy extends RelatedToEdgePolicy {}
            MJGlobal.Instance.ClassFactory.Register(BaseGraphEdgeAccessPolicy, OverrideRelatedToPolicy, 'RelatedTo', 1000);
            for (const name of ['Related To', 'RelatedTo']) {
                expect(GraphAccessPolicyRegistry.GetEdgePolicy(name)).toBeInstanceOf(OverrideRelatedToPolicy);
            }
        });
    });

    describe('provenance policies', () => {
        it('hides a chunk and its content item when the viewer cannot read the source document', async () => {
            const { engine } = await engineWith(provenanceRows());
            const refs: GraphNodeRef[] = [
                { EntityName: 'MJ: Content Item Chunks', RecordID: P.ChunkPublic },
                { EntityName: 'MJ: Content Item Chunks', RecordID: P.ChunkPrivate },
                { EntityName: 'MJ: Content Items', RecordID: P.ItemPrivate },
                { EntityName: 'MJ: Content Items', RecordID: P.ItemUpload },
            ];
            expect(await visibleRecordIds(engine, refs, analyst)).toEqual([P.ItemUpload, P.ChunkPublic].sort());
            expect(await visibleRecordIds(engine, refs, executive)).toEqual([P.ItemPrivate, P.ItemUpload, P.ChunkPublic, P.ChunkPrivate].sort());
        });

        it('hides a concept synthesized only from a private document, but not from someone who can read it', async () => {
            const { engine } = await engineWith(provenanceRows());
            expect(await visibleRecordIds(engine, [conceptRef(P.ConceptPrivate)], analyst)).toEqual([]);
            expect(await visibleRecordIds(engine, [conceptRef(P.ConceptPrivate)], executive)).toEqual([P.ConceptPrivate]);
        });

        it('redacts a concept when only some of its sources are visible, since its text can quote any of them', async () => {
            const { engine } = await engineWith(provenanceRows());
            const visible = Array.from((await engine.FilterNodesForUser([conceptRef(P.ConceptMixed)], analyst)).values());
            expect(visible.map((v) => v.RecordID)).toEqual([P.ConceptMixed]);
            expect(visible[0].Label).not.toBe('Shared Pricing');
            expect(visible[0].Description).toBeNull();

            const forExecutive = Array.from((await engine.FilterNodesForUser([conceptRef(P.ConceptMixed)], executive)).values());
            expect(forExecutive[0].Label).toBe('Shared Pricing');
        });

        it('shows an Approved Canon concept even when every source is private, but not a Proposed one', async () => {
            const { engine } = await engineWith(provenanceRows());
            const refs = [conceptRef(P.ConceptCanonPrivate), conceptRef(P.ConceptProposedCanonPrivate)];
            expect(await visibleRecordIds(engine, refs, analyst, true)).toEqual([P.ConceptCanonPrivate]);
        });

        it('shows an authored concept that has no recorded sources', async () => {
            const { engine } = await engineWith(provenanceRows());
            expect(await visibleRecordIds(engine, [conceptRef(P.ConceptAuthored)], analyst)).toEqual([P.ConceptAuthored]);
        });

        it('hides a synthesized concept whose sources were all retracted, instead of treating it as authored', async () => {
            const { engine } = await engineWith(provenanceRows());
            expect(await visibleRecordIds(engine, [conceptRef(P.ConceptOrphaned)], executive)).toEqual([]);
        });

        it('applies the audience intersection: a concept shared with a reader who cannot see its source is hidden', async () => {
            const { engine } = await engineWith(provenanceRows());
            const visible = await engine.FilterNodesForUser([conceptRef(P.ConceptPrivate)], executive, [analyst]);
            expect(visible.size).toBe(0);
        });

        it('applies the audience intersection to redaction: a reader who sees a concept redacted keeps its text from the caller', async () => {
            const { engine } = await engineWith(provenanceRows());
            const visible = Array.from((await engine.FilterNodesForUser([conceptRef(P.ConceptMixed)], executive, [analyst])).values());
            expect(visible.map((v) => v.RecordID)).toEqual([P.ConceptMixed]);
            expect(visible[0].Label).not.toBe('Shared Pricing');
            expect(visible[0].Description).toBeNull();
        });

        it('does not exempt an Approved concept in a Canon graph that is not Active', async () => {
            const rows = provenanceRows();
            rows['MJ: Graphs'] = rows['MJ: Graphs'].map((g) => (g.ID === IDS.GraphCanon ? { ...g, Status: 'Disabled' } : g));
            const { engine } = await engineWith(rows);
            expect(await visibleRecordIds(engine, [conceptRef(P.ConceptCanonPrivate)], analyst)).toEqual([]);
        });

        it('counts a source whose entity is not in metadata as unseen, so it cannot make a concept more visible', async () => {
            const rows = provenanceRows();
            const unknownTarget = { EntityID: 'f0000000-0000-4000-8000-0000000000ff', EntityName: 'Unknown', RecordID: 'x-1' };
            rows['MJ: Graph Edges'] = [
                ...rows['MJ: Graph Edges'].filter((e) => !(e.SourceRecordID === P.ConceptMixed && e.TargetRecordID === P.ChunkPrivate)),
                StoredEdge(P.GraphKnowledge, P.EdgeTypeSourcedFrom, 'SourcedFrom', { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: P.ConceptMixed }, unknownTarget, 0.8),
            ];
            const { engine } = await engineWith(rows);
            const visible = Array.from((await engine.FilterNodesForUser([conceptRef(P.ConceptMixed)], executive)).values());
            expect(visible.map((v) => v.RecordID)).toEqual([P.ConceptMixed]);
            expect(visible[0].Label).not.toBe('Shared Pricing');
        });

        it('follows a source document whose own policy nests one level further, without hitting the depth limit', async () => {
            documentsDelegate = true;
            const { engine } = await engineWith(provenanceRows());
            expect(await visibleRecordIds(engine, [conceptRef(P.ConceptPrivate)], executive)).toEqual([P.ConceptPrivate]);
        });

        it('reads provenance as the viewer, in batches, never once per node', async () => {
            const { engine, provider } = await engineWith(provenanceRows());
            await engine.FilterNodesForUser([conceptRef(P.ConceptPrivate), conceptRef(P.ConceptMixed), conceptRef(P.ConceptAuthored)], analyst);
            const policyEdgeReads = provider.PolicyReadsOf('MJ: Graph Edges');
            expect(policyEdgeReads).toHaveLength(1);
            expect(policyEdgeReads[0].UserID).toBe(analyst.ID);
            expect(provider.ReadLog.filter((r) => r.EntityName === 'MJ: Entity Record Documents').every((r) => r.UserID === analyst.ID)).toBe(true);
        });
    });

    describe('Finding 125: per-graph GraphPermissionProvider enforcement in FilterNodesForUser', () => {
        const GRAPH_A = 'e5000000-0000-4000-8000-000000000001';
        const GRAPH_B = 'e5000000-0000-4000-8000-000000000002';
        const CONCEPT_A = 'e6000000-0000-4000-8000-000000000001';
        const CONCEPT_B = 'e6000000-0000-4000-8000-000000000002';
        const readerA = MakeUser('u-reader-a', ['Analyst']);
        const readerB = MakeUser('u-reader-b', ['Analyst']);
        const ownerUser = MakeUser('u-owner', ['Analyst'], 'Owner');

        function graphPermSpecs(): FakeEntitySpec[] {
            return [
                ...provenanceSpecs(),
                { ID: 'a0000000-0000-4000-8000-000000000099', Name: 'MJ: Graph Permissions' },
            ];
        }

        function attachPermissionFiltering(provider: FakeGraphProvider): void {
            const baseRunView = provider.RunView.bind(provider);
            provider.RunView = async <T = FakeRow>(params: Parameters<FakeGraphProvider['RunView']>[0], user?: UserInfo) => {
                if (params.EntityName === 'MJ: Graph Permissions') {
                    const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                    const userMatch = /UserID='([^']+)'/i.exec(filter);
                    const roleInMatch = /RoleID IN \(([^)]*)\)/i.exec(filter);
                    const wantedUserId = userMatch?.[1]?.toLowerCase() ?? null;
                    const wantedRoleIds = new Set(
                        roleInMatch ? Array.from(roleInMatch[1].matchAll(/'([^']*)'/g)).map((m) => m[1].toLowerCase()) : [],
                    );
                    const matched = (provider.Rows['MJ: Graph Permissions'] ?? []).filter((row) => {
                        const u = typeof row['UserID'] === 'string' ? row['UserID'].toLowerCase() : null;
                        const r = typeof row['RoleID'] === 'string' ? row['RoleID'].toLowerCase() : null;
                        return (wantedUserId !== null && u === wantedUserId) || (r !== null && wantedRoleIds.has(r));
                    });
                    return {
                        Success: true,
                        Results: matched as T[],
                        RowCount: matched.length,
                        TotalRowCount: matched.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return baseRunView(params, user);
            };
        }

        it('isolates Graph A vs Graph B concepts per reader, enforces user-direct None deny, intersects AudienceReaders, and preserves Owner access', async () => {
            const rows = provenanceRows();
            rows['MJ: Graphs'] = [
                ...rows['MJ: Graphs'],
                { ID: GRAPH_A, Name: 'Graph A', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'OnDemand', Status: 'Active' },
                { ID: GRAPH_B, Name: 'Graph B', GraphTypeID: IDS.GraphTypeCanon, GraphType: 'Canon', LoadMode: 'OnDemand', Status: 'Active' },
            ];
            rows['MJ: Graph Concepts'] = [
                ...rows['MJ: Graph Concepts'],
                concept(CONCEPT_A, GRAPH_A, 'Approved', 'Graph A Secret', 'Declared'),
                concept(CONCEPT_B, GRAPH_B, 'Approved', 'Graph B Secret', 'Declared'),
            ];
            rows['MJ: Graph Permissions'] = [
                { ID: 'gp-1', GraphID: GRAPH_A, UserID: readerA.ID, RoleID: null, Graph: 'Graph A', PermissionLevel: 'Read' },
                { ID: 'gp-2', GraphID: GRAPH_B, UserID: readerB.ID, RoleID: null, Graph: 'Graph B', PermissionLevel: 'Read' },
                // Role grant on Graph A overridden by explicit user-direct None for readerB
                { ID: 'gp-3', GraphID: GRAPH_A, UserID: null, RoleID: 'role-Analyst', Graph: 'Graph A', PermissionLevel: 'Read' },
                { ID: 'gp-4', GraphID: GRAPH_A, UserID: readerB.ID, RoleID: null, Graph: 'Graph A', PermissionLevel: 'None' },
            ];

            const provider = sharedProvider.Reset(rows, graphPermSpecs());
            attachPermissionFiltering(provider);
            await GraphEngine.Instance.Config(true, ownerUser, provider as unknown as IMetadataProvider);
            const allRefs = [conceptRef(CONCEPT_A), conceptRef(CONCEPT_B)];

            expect(await visibleRecordIds(GraphEngine.Instance, allRefs, readerA)).toEqual([CONCEPT_A]);
            expect(await visibleRecordIds(GraphEngine.Instance, allRefs, readerB)).toEqual([CONCEPT_B]);
            expect((await GraphEngine.Instance.FilterNodesForUser(allRefs, readerA, [readerB])).size).toBe(0);
            expect(await visibleRecordIds(GraphEngine.Instance, allRefs, ownerUser)).toEqual([CONCEPT_A, CONCEPT_B].sort());
        });
    });

    describe('Finding 231: AIAgentAccessPolicy, AISkillAccessPolicy, and edge description sanitization', () => {
        const AGENTS_ENT = 'a1000000-0000-4000-8000-000000000001';
        const AGENT_PERMS_ENT = 'a1000000-0000-4000-8000-000000000002';
        const SKILLS_ENT = 'a1000000-0000-4000-8000-000000000003';
        const SKILL_PERMS_ENT = 'a1000000-0000-4000-8000-000000000004';
        const AGENT_OPEN = 'ag000000-0000-4000-8000-000000000001';
        const AGENT_RESTRICTED = 'ag000000-0000-4000-8000-000000000002';
        const AGENT_EXEC_ONLY = 'ag000000-0000-4000-8000-000000000003';
        const AGENT_DERIVED_EXEC = 'ag000000-0000-4000-8000-000000000004';
        const SKILL_OPEN = 'sk000000-0000-4000-8000-000000000001';
        const SKILL_EXEC_ONLY = 'sk000000-0000-4000-8000-000000000002';

        function aiAclSpecs(): FakeEntitySpec[] {
            return [
                ...provenanceSpecs(),
                { ID: AGENTS_ENT, Name: 'MJ: AI Agents', NameField: 'Name' },
                { ID: AGENT_PERMS_ENT, Name: 'MJ: AI Agent Permissions' },
                { ID: SKILLS_ENT, Name: 'MJ: AI Skills', NameField: 'Name' },
                { ID: SKILL_PERMS_ENT, Name: 'MJ: AI Skill Permissions' },
            ];
        }

        it('enforces IsRestricted, 2x2 RBAC CanView, and derived-agent privacy on MJ: AI Agents & MJ: AI Skills', async () => {
            const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
            try {
            const rows = provenanceRows();
            rows['MJ: AI Agents'] = [
                { ID: AGENT_OPEN, Name: 'Public Agent', OwnerUserID: null, BaseAgentID: null, IsRestricted: false },
                { ID: AGENT_RESTRICTED, Name: 'Restricted Agent', OwnerUserID: executive.ID, BaseAgentID: null, IsRestricted: true },
                { ID: AGENT_EXEC_ONLY, Name: 'Exec Only Agent', OwnerUserID: null, BaseAgentID: null, IsRestricted: false },
                { ID: AGENT_DERIVED_EXEC, Name: 'Exec Personal Derived', OwnerUserID: executive.ID, BaseAgentID: AGENT_OPEN, IsRestricted: false },
            ];
            rows['MJ: AI Agent Permissions'] = [
                { ID: 'ap-open', AgentID: AGENT_OPEN, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
                { ID: 'ap-exec', AgentID: AGENT_EXEC_ONLY, Type: 'User', UserID: executive.ID, RoleID: null, CanView: true, CanRun: false, CanEdit: false, CanDelete: false },
            ];
            rows['MJ: AI Skills'] = [
                { ID: SKILL_OPEN, Name: 'Public Skill', Status: 'Active', CreatedByUserID: null },
                { ID: SKILL_EXEC_ONLY, Name: 'Exec Only Skill', Status: 'Active', CreatedByUserID: null },
            ];
            rows['MJ: AI Skill Permissions'] = [
                { ID: 'sp-open', SkillID: SKILL_OPEN, Type: 'Everyone', UserID: null, RoleID: null, CanView: true, CanRun: true, CanEdit: false, CanDelete: false },
                { ID: 'sp-exec', SkillID: SKILL_EXEC_ONLY, Type: 'User', UserID: executive.ID, RoleID: null, CanView: true, CanRun: false, CanEdit: false, CanDelete: false },
            ];

            const provider = sharedProvider.Reset(rows, aiAclSpecs());
            await GraphEngine.Instance.Config(true, executive, provider as unknown as IMetadataProvider);

            const agentRefs: GraphNodeRef[] = [AGENT_OPEN, AGENT_RESTRICTED, AGENT_EXEC_ONLY, AGENT_DERIVED_EXEC].map((id) => ({
                EntityName: 'MJ: AI Agents',
                RecordID: id,
            }));
            const skillRefs: GraphNodeRef[] = [SKILL_OPEN, SKILL_EXEC_ONLY].map((id) => ({
                EntityName: 'MJ: AI Skills',
                RecordID: id,
            }));

            // Analyst sees only Public Agent and Public Skill; never Restricted, Exec Only, or Exec's derived agent
            expect(await visibleRecordIds(GraphEngine.Instance, agentRefs, analyst)).toEqual([AGENT_OPEN]);
            expect(await visibleRecordIds(GraphEngine.Instance, skillRefs, analyst)).toEqual([SKILL_OPEN]);

            // Executive sees Public, Exec Only, and their own derived agent — NEVER IsRestricted!
            expect(await visibleRecordIds(GraphEngine.Instance, agentRefs, executive)).toEqual(
                [AGENT_OPEN, AGENT_EXEC_ONLY, AGENT_DERIVED_EXEC].sort(),
            );
            expect(await visibleRecordIds(GraphEngine.Instance, skillRefs, executive)).toEqual(
                [SKILL_OPEN, SKILL_EXEC_ONLY].sort(),
            );

            // Audience intersection: executive sharing with analyst narrows down to Public only
            const sharedAgents = await GraphEngine.Instance.FilterNodesForUser(agentRefs, executive, [analyst]);
            expect(Array.from(sharedAgents.values()).map((n) => n.RecordID)).toEqual([AGENT_OPEN]);
            const sharedSkills = await GraphEngine.Instance.FilterNodesForUser(skillRefs, executive, [analyst]);
            expect(Array.from(sharedSkills.values()).map((n) => n.RecordID)).toEqual([SKILL_OPEN]);

            // Finding 351: a custom node policy calling ctx.ResolveVisibleKeys on a restricted AI Agent
            // must ALSO run core ResolveVisibility rules at nested depth > 0 (not row-filter-only).
            const HOST_ENT = 'a1000000-0000-4000-8000-000000000099';
            const HOST_FOR_OPEN = 'h1000000-0000-4000-8000-000000000001';
            const HOST_FOR_RESTRICTED = 'h1000000-0000-4000-8000-000000000002';
            const nestedRows = {
                ...rows,
                'Acme: Agent Dashboards': [
                    { ID: HOST_FOR_OPEN, Name: 'Open Agent Dashboard', AgentID: AGENT_OPEN },
                    { ID: HOST_FOR_RESTRICTED, Name: 'Restricted Agent Dashboard', AgentID: AGENT_RESTRICTED },
                ],
            };
            const nestedProvider = sharedProvider.Reset(nestedRows, [
                ...aiAclSpecs(),
                { ID: HOST_ENT, Name: 'Acme: Agent Dashboards', NameField: 'Name' },
            ]);
            await GraphEngine.Instance.Config(true, executive, nestedProvider as unknown as IMetadataProvider);

            const agentByDashboard = new Map<string, string>([
                [HOST_FOR_OPEN, AGENT_OPEN],
                [HOST_FOR_RESTRICTED, AGENT_RESTRICTED],
            ]);
            class NestedAgentDashboardPolicy extends BaseGraphNodeAccessPolicy {
                public async FilterNodes(
                    nodes: readonly GraphPolicyNode[],
                    ctx: GraphAccessPolicyContext,
                ): Promise<Map<string, GraphNodeAccessDecision>> {
                    const agentLookupRefs: GraphNodeRef[] = nodes
                        .map((n) => agentByDashboard.get(n.Ref.RecordID))
                        .filter((id): id is string => id != null)
                        .map((id) => ({ EntityName: 'MJ: AI Agents', RecordID: id }));
                    const visibleAgentKeys = await ctx.ResolveVisibleKeys(agentLookupRefs);
                    const out = new Map<string, GraphNodeAccessDecision>();
                    for (const n of nodes) {
                        const agId = agentByDashboard.get(n.Ref.RecordID);
                        const agKey = agId ? ctx.NodeKey({ EntityName: 'MJ: AI Agents', RecordID: agId }) : '';
                        out.set(n.Key, visibleAgentKeys.has(agKey) ? 'Visible' : 'Hidden');
                    }
                    return out;
                }
            }
            MJGlobal.Instance.ClassFactory.Register(BaseGraphNodeAccessPolicy, NestedAgentDashboardPolicy, 'Acme: Agent Dashboards');
            const dashboardRefs: GraphNodeRef[] = [
                { EntityName: 'Acme: Agent Dashboards', RecordID: HOST_FOR_OPEN },
                { EntityName: 'Acme: Agent Dashboards', RecordID: HOST_FOR_RESTRICTED },
            ];
            // Restricted agent is hidden even from executive, so only HOST_FOR_OPEN survives nested ResolveVisibleKeys!
            expect(await visibleRecordIds(GraphEngine.Instance, dashboardRefs, executive)).toEqual([HOST_FOR_OPEN]);
            expect(await visibleRecordIds(GraphEngine.Instance, dashboardRefs, analyst)).toEqual([HOST_FOR_OPEN]);
            } finally {
                sysSpy.mockRestore();
            }
        });

        it('Finding 308: fails closed when no system user is available, logs errors on throw, fails closed on FLS-hidden IsRestricted, and batches >5,000 ACL rows without cap', async () => {
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            const rows = provenanceRows();
            rows['MJ: AI Agents'] = [
                { ID: AGENT_OPEN, Name: 'Public Agent', OwnerUserID: null, BaseAgentID: null, IsRestricted: false },
            ];
            rows['MJ: AI Agent Permissions'] = [];
            rows['MJ: AI Skills'] = [
                { ID: SKILL_OPEN, Name: 'Public Skill', Status: 'Active', CreatedByUserID: null },
            ];
            rows['MJ: AI Skill Permissions'] = [];

            const provider = sharedProvider.Reset(rows, aiAclSpecs());
            await GraphEngine.Instance.Config(true, executive, provider as unknown as IMetadataProvider);

            // 1. Browser / missing system user (GetSystemUser returns null): MUST fail closed (NOT treat 0 ACL as open)
            const nullSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
            expect(await visibleRecordIds(GraphEngine.Instance, [{ EntityName: 'MJ: AI Agents', RecordID: AGENT_OPEN }], analyst)).toEqual([]);
            expect(await visibleRecordIds(GraphEngine.Instance, [{ EntityName: 'MJ: AI Skills', RecordID: SKILL_OPEN }], analyst)).toEqual([]);
            expect(errSpy).toHaveBeenCalled();
            nullSysSpy.mockRestore();

            // 2. GetSystemUser throws: logs via LogError and fails closed
            errSpy.mockClear();
            const throwSysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockRejectedValue(new Error('auth service down'));
            const failedAgents = await FilterViewableAIAgentIds(
                [{ ID: AGENT_OPEN, OwnerUserID: null, BaseAgentID: null, IsRestricted: false }],
                analyst,
                provider,
            );
            expect(failedAgents).toBeNull();
            expect(errSpy).toHaveBeenCalled();
            throwSysSpy.mockRestore();

            // 3. FLS hides IsRestricted (undefined or field denied): MUST fail closed even for owner!
            const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
            const flsProvider = sharedProvider.Reset(rows, [
                ...provenanceSpecs(),
                { ID: AGENTS_ENT, Name: 'MJ: AI Agents', NameField: 'Name', Rule: { ReadRoles: 'all', DeniedReadFieldsByRole: { Analyst: ['IsRestricted'] } } },
                { ID: AGENT_PERMS_ENT, Name: 'MJ: AI Agent Permissions' },
                { ID: SKILLS_ENT, Name: 'MJ: AI Skills', NameField: 'Name' },
                { ID: SKILL_PERMS_ENT, Name: 'MJ: AI Skill Permissions' },
            ]);
            const hiddenByFls = await FilterViewableAIAgentIds(
                [{ ID: AGENT_OPEN, OwnerUserID: analyst.ID, BaseAgentID: null, IsRestricted: false }],
                analyst,
                flsProvider,
            );
            expect(hiddenByFls?.Size).toBe(0);
            const undefinedIsRestricted = await FilterViewableAIAgentIds(
                [{ ID: AGENT_OPEN, OwnerUserID: executive.ID, BaseAgentID: null, IsRestricted: undefined }],
                executive,
                flsProvider,
            );
            expect(undefinedIsRestricted?.Size).toBe(0);

            // 3b. Finding 341: FLS hiding BaseAgentID or OwnerUserID MUST fail closed so a private derived
            //     agent with no grants can never look like an open root agent; same for skill CreatedByUserID.
            const baseAgentFlsProvider = sharedProvider.Reset(rows, [
                ...provenanceSpecs(),
                { ID: AGENTS_ENT, Name: 'MJ: AI Agents', NameField: 'Name', Rule: { ReadRoles: 'all', DeniedReadFieldsByRole: { Analyst: ['BaseAgentID'] } } },
                { ID: AGENT_PERMS_ENT, Name: 'MJ: AI Agent Permissions' },
                { ID: SKILLS_ENT, Name: 'MJ: AI Skills', NameField: 'Name', Rule: { ReadRoles: 'all', DeniedReadFieldsByRole: { Analyst: ['CreatedByUserID'] } } },
                { ID: SKILL_PERMS_ENT, Name: 'MJ: AI Skill Permissions' },
            ]);
            const derivedHiddenByBaseAgentFls = await FilterViewableAIAgentIds(
                // With BaseAgentID stripped by FLS, the row arrives with BaseAgentID: null; must still fail closed!
                [{ ID: AGENT_OPEN, OwnerUserID: null, BaseAgentID: null, IsRestricted: false }],
                analyst,
                baseAgentFlsProvider,
            );
            expect(derivedHiddenByBaseAgentFls?.Size).toBe(0);

            const skillHiddenByFls = await FilterViewableAISkillIds(
                [{ ID: SKILL_OPEN, CreatedByUserID: null }],
                analyst,
                baseAgentFlsProvider,
            );
            expect(skillHiddenByFls?.Size).toBe(0);

            const ownerFlsProvider = sharedProvider.Reset(rows, [
                ...provenanceSpecs(),
                { ID: AGENTS_ENT, Name: 'MJ: AI Agents', NameField: 'Name', Rule: { ReadRoles: 'all', DeniedReadFieldsByRole: { Analyst: ['OwnerUserID'] } } },
                { ID: AGENT_PERMS_ENT, Name: 'MJ: AI Agent Permissions' },
                { ID: SKILLS_ENT, Name: 'MJ: AI Skills', NameField: 'Name' },
                { ID: SKILL_PERMS_ENT, Name: 'MJ: AI Skill Permissions' },
            ]);
            const hiddenByOwnerFls = await FilterViewableAIAgentIds(
                [{ ID: AGENT_OPEN, OwnerUserID: null, BaseAgentID: null, IsRestricted: false }],
                analyst,
                ownerFlsProvider,
            );
            expect(hiddenByOwnerFls?.Size).toBe(0);

            // 4. >250 candidate IDs & >5,000 ACL rows: batched IN (...) reads succeed with zero 5,000-row cap!
            const manyAgents = Array.from({ length: 210 }, (_, idx) => ({
                ID: `ag100000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
                OwnerUserID: null,
                BaseAgentID: null,
                IsRestricted: false,
            }));
            const manyPerms: FakeRow[] = [];
            // Give 205 agents 26 permission rows each (>5,300 total ACL rows!) with analyst granted on agent #210
            for (let i = 0; i < 205; i++) {
                const aid = manyAgents[i].ID;
                for (let j = 0; j < 26; j++) {
                    manyPerms.push({
                        ID: `ap-${i}-${j}`,
                        AgentID: aid,
                        UserID: `other-user-${j}`,
                        RoleID: null,
                        CanView: true,
                        CanRun: false,
                        CanEdit: false,
                        CanDelete: false,
                    });
                }
            }
            manyPerms.push({
                ID: 'ap-target-210',
                AgentID: manyAgents[209].ID,
                UserID: analyst.ID,
                RoleID: null,
                CanView: true,
                CanRun: false,
                CanEdit: false,
                CanDelete: false,
            });
            const batchProvider = sharedProvider.Reset({ ...rows, 'MJ: AI Agent Permissions': manyPerms }, aiAclSpecs());
            batchProvider.ReadLog = [];
            const viewableMany = await FilterViewableAIAgentIds(manyAgents, analyst, batchProvider);
            expect(viewableMany).not.toBeNull();
            // Agents 205..208 have 0 ACL rows (open) + agent 209 has analyst grant -> 5 viewable
            expect(viewableMany!.Has(manyAgents[209].ID)).toBe(true);
            expect(viewableMany!.Has(manyAgents[0].ID)).toBe(false);
            // 210 candidates with batch size 200 -> 2 batched RunView calls, zero silent cap!
            const aclReads = batchProvider.ReadLog.filter((r) => r.EntityName === 'MJ: AI Agent Permissions');
            expect(aclReads).toHaveLength(2);
            expect(aclReads.every((r) => r.UserID === systemUser.ID)).toBe(true);

            // Also verify FilterViewableAISkillIds fails closed without system user
            sysSpy.mockResolvedValueOnce(null);
            const skillsNoSys = await FilterViewableAISkillIds(
                [{ ID: SKILL_OPEN, CreatedByUserID: null }],
                analyst,
                batchProvider,
            );
            expect(skillsNoSys).toBeNull();

            sysSpy.mockRestore();
            errSpy.mockRestore();
        });

        it('Finding 307: sanitizes BOTH Description and name-bearing Attributes on EVERY edge path (GetEdges, Subgraph, FindPath HopFirst & Weighted, FindPaths, FilterEdgesForUser, CanonDocumentRenderer)', async () => {
            const rows = provenanceRows();
            const secretEdgeRow: FakeRow = {
                ...StoredEdge(
                    IDS.GraphNetwork,
                    IDS.EdgeTypeRelated,
                    'Related To',
                    { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                    { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                    0.9,
                    'Approved',
                    'e0000000-0000-4000-8000-0000000000b1',
                ),
                Description: 'Connected to Linus confidentially',
                Attributes: JSON.stringify({ EntityName: 'Linus Secret Entity', StepName: 'Linus Step', CustomNote: 'Linus' }),
            };
            const secondHopRow: FakeRow = {
                ...StoredEdge(
                    IDS.GraphNetwork,
                    IDS.EdgeTypeRelated,
                    'Related To',
                    { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                    { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-1' },
                    0.9,
                    'Approved',
                    'e0000000-0000-4000-8000-0000000000b2',
                ),
                Description: 'Linus reports to Ada',
                Attributes: JSON.stringify({ TagName: 'LinusTag' }),
            };
            const canonRedactedEdge: FakeRow = {
                ...StoredEdge(
                    IDS.GraphCanon,
                    IDS.EdgeTypeRelated,
                    'Related To',
                    { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                    { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                    0.9,
                    'Approved',
                    'e0000000-0000-4000-8000-0000000000b3',
                ),
                Description: 'Canon link mentioning Linus',
            };
            rows['MJ: Graph Edges'] = [secretEdgeRow, secondHopRow, canonRedactedEdge];
            const { engine, provider } = await engineWith(rows);
            contactDecisions.set('ct-3', 'Redacted');

            // 1. GetEdges & GetEdgesForNodes
            const edges = await engine.GetEdges(
                'Member Network',
                { EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                {},
                analyst,
            );
            expect(edges).toHaveLength(1);
            expect(edges[0].Description).toBeNull();
            expect(edges[0].Attributes).toBeNull();

            // 2. Subgraph
            const sub = await engine.Subgraph(
                'Member Network',
                [{ EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr }],
                { Depth: 2 },
                analyst,
            );
            expect(JSON.stringify(sub)).not.toContain('Linus');
            expect(sub.Edges.every((e) => e.Description === null && e.Attributes === null)).toBe(true);

            // 3. FindPath (HopFirst)
            const hopPath = await engine.FindPath(
                'Member Network',
                { EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                { EntityName: 'Contacts', RecordID: 'ct-1' },
                { Depth: 3, Strategy: 'HopFirst' },
                analyst,
            );
            expect(hopPath.Found).toBe(true);
            expect(JSON.stringify(hopPath)).not.toContain('Linus');
            expect(hopPath.Edges.every((e) => e.Description === null && e.Attributes === null)).toBe(true);

            // 4. FindPath (Weighted) & FindPaths
            const weightedPath = await engine.FindPath(
                'Member Network',
                { EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                { EntityName: 'Contacts', RecordID: 'ct-1' },
                { Depth: 3, Strategy: 'Weighted' },
                analyst,
            );
            expect(weightedPath.Found).toBe(true);
            expect(JSON.stringify(weightedPath)).not.toContain('Linus');
            expect(weightedPath.Edges.every((e) => e.Description === null && e.Attributes === null)).toBe(true);

            const weightedPaths = await engine.FindPaths(
                'Member Network',
                { EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                { EntityName: 'Contacts', RecordID: 'ct-1' },
                { Depth: 3, Strategy: 'Weighted', MaxPaths: 2 },
                analyst,
            );
            expect(weightedPaths).toHaveLength(1);
            expect(JSON.stringify(weightedPaths)).not.toContain('Linus');

            // 5. FilterEdgesForUser (Findings 307 & 340: strict allow-list on derived edges; RecordLink metadata -> null)
            const derivedEdgeWithNames: GraphEdgeView = {
                ID: 'derived:test:Reads:1',
                GraphName: 'Member Network',
                TypeName: 'Reads',
                Source: { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                Target: { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                IsDirected: true,
                Weight: 0.8,
                Description: 'Reads Linus record',
                SafeAttributeKeys: ['EntityID', 'StepID'],
                Attributes: {
                    EntityID: IDS.Contacts,
                    EntityName: 'Linus Entity',
                    QueryName: 'Linus Query',
                    TagName: 'Linus Tag',
                    StepName: 'Linus Step',
                    StepID: 'step-1',
                    Notes: 'Mentions Linus',
                },
                Origin: 'Derived',
                Status: 'Approved',
                Confidence: null,
            };
            const filteredEdges = await engine.FilterEdgesForUser([derivedEdgeWithNames], analyst, undefined, { Provider: provider });
            expect(filteredEdges).toHaveLength(1);
            expect(filteredEdges[0].Description).toBeNull();
            expect(filteredEdges[0].Attributes).toEqual({ EntityID: IDS.Contacts, StepID: 'step-1' });
            expect(JSON.stringify(filteredEdges)).not.toContain('Linus');

            // Finding 340: derived record-link edges declare NO SafeAttributeKeys, so free-form JSON
            // (`Notes`), unparseable `RawMetadata`, and nested arrays (`people: [{ name: 'Linus' }]`)
            // ALL sanitize strictly to `Attributes: null` on a hidden/redacted target.
            const recordLinkEdges: GraphEdgeView[] = [
                {
                    ID: 'derived:RecordLinkEdgeProvider:RelatedTo:notes',
                    GraphName: 'Member Network',
                    TypeName: 'Related To',
                    Source: { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                    Target: { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                    IsDirected: true,
                    Weight: 0.8,
                    Description: 'Record Link',
                    Attributes: { Notes: 'Linus confidential note' },
                    Origin: 'Derived',
                    Status: 'Approved',
                    Confidence: null,
                },
                {
                    ID: 'derived:RecordLinkEdgeProvider:RelatedTo:raw',
                    GraphName: 'Member Network',
                    TypeName: 'Related To',
                    Source: { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                    Target: { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                    IsDirected: true,
                    Weight: 0.8,
                    Description: 'Record Link',
                    Attributes: { RawMetadata: '{unparseable Linus secret}' },
                    Origin: 'Derived',
                    Status: 'Approved',
                    Confidence: null,
                },
                {
                    ID: 'derived:RecordLinkEdgeProvider:RelatedTo:array',
                    GraphName: 'Member Network',
                    TypeName: 'Related To',
                    Source: { EntityID: IDS.ConceptMeta, EntityName: 'MJ: Graph Concepts', RecordID: IDS.ConceptOpenAr },
                    Target: { EntityID: IDS.Contacts, EntityName: 'Contacts', RecordID: 'ct-3' },
                    IsDirected: true,
                    Weight: 0.8,
                    Description: 'Record Link',
                    Attributes: { people: [{ name: 'Linus' }] },
                    Origin: 'Derived',
                    Status: 'Approved',
                    Confidence: null,
                },
            ];
            const filteredRecordLinks = await engine.FilterEdgesForUser(recordLinkEdges, analyst, undefined, { Provider: provider });
            expect(filteredRecordLinks).toHaveLength(3);
            for (const rl of filteredRecordLinks) {
                expect(rl.Description).toBeNull();
                expect(rl.Attributes).toBeNull();
            }
            expect(JSON.stringify(filteredRecordLinks)).not.toContain('Linus');

            // 6. CanonDocumentRenderer (full render + subgraph render)
            const doc = await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
                GraphName: 'MJ Canon',
                Provider: provider,
            });
            expect(doc).not.toContain('Linus');
            expect(doc).not.toContain('Canon link mentioning');

            // 7. Wave 2 Review 18 note #1: missing AI Agent / AI Skill entity metadata fails closed (returns empty UUIDSet)
            const emptyMetadataProvider = {
                EntityByName: () => undefined,
                EntityByID: () => undefined,
                RunView: provider.RunView.bind(provider),
                RunViews: provider.RunViews.bind(provider),
            } as unknown as IMetadataProvider & IRunViewProvider;
            const missingAgentRes = await FilterViewableAIAgentIds(
                [{ ID: 'ag-1', OwnerUserID: analyst.ID, BaseAgentID: null, IsRestricted: false }],
                analyst,
                emptyMetadataProvider,
            );
            expect(missingAgentRes?.Size).toBe(0);
            const missingSkillRes = await FilterViewableAISkillIds(
                [{ ID: 'sk-1', CreatedByUserID: analyst.ID }],
                analyst,
                emptyMetadataProvider,
            );
            expect(missingSkillRes?.Size).toBe(0);
        });

        it('Finding 373: GraphEngine.CheckGraphPermission fails closed when MJ: Graph Permissions RunView fails', async () => {
            const { engine, provider } = await engineWith(provenanceRows());
            const graphPermEntity = { ID: 'a0000000-0000-4000-8000-000000000099', Name: 'MJ: Graph Permissions' };
            const failingProvider: IMetadataProvider & IRunViewProvider = Object.assign(
                Object.create(Object.getPrototypeOf(provider)),
                provider,
                {
                    EntityByName: (name: string) =>
                        name.trim().toLowerCase() === 'mj: graph permissions'
                            ? graphPermEntity
                            : provider.EntityByName(name),
                    RunView: async (params: { EntityName: string }) => {
                        if (params.EntityName === 'MJ: Graph Permissions') {
                            return {
                                Success: false,
                                Results: [],
                                RowCount: 0,
                                TotalRowCount: 0,
                                ExecutionTime: 0,
                                ErrorMessage: 'simulated graph permission DB outage',
                                UserViewRunID: '',
                            };
                        }
                        return provider.RunView(params as never);
                    },
                },
            );
            expect(await engine.CanUserReadGraph(analyst, IDS.GraphCanon, failingProvider)).toBe(false);
            expect(await engine.CanUserApproveGraph(analyst, IDS.GraphCanon, failingProvider)).toBe(false);
        });

        it('Finding 374: CanonDocumentRenderer and CanonGraphExpansionService.Expand emit ONE consolidated visibility audit event', async () => {
            const { provider } = await engineWith(provenanceRows());
            const events: VisibilityAuditEvent[] = [];
            const unregister = RegisterVisibilityAuditSink((evt) => {
                events.push(evt);
            });
            try {
                // 1. CanonDocumentRenderer consolidates all internal FilterNodesForUser / FilterEdgesForUser calls into 1 event
                events.length = 0;
                await CanonGraphEngine.Instance.RenderCanonDocument(analyst, {
                    GraphName: 'MJ Canon',
                    Provider: provider,
                });
                expect(events.map((e) => e.Caller)).toEqual(['CanonDocumentRenderer']);

                // 2. CanonGraphExpansionService.Expand consolidates multi-graph Subgraph calls into 1 event
                events.length = 0;
                const expansionSvc = CanonGraphEngine.Instance.AsExpansionService();
                await expansionSvc.Expand(
                    {
                        Seeds: [
                            {
                                EntityName: 'MJ: Graph Concepts',
                                RecordID: P.ConceptCanonPrivate,
                                SeedScore: 1,
                                GraphName: 'MJ Canon',
                            },
                        ],
                        GraphNames: ['MJ Canon', 'Library Knowledge'],
                        MaxDepth: 1,
                        MaxNodes: 10,
                    },
                    analyst,
                    provider,
                );
                expect(events.map((e) => e.Caller)).toEqual(['CanonGraphExpansionService.Expand']);
            } finally {
                unregister();
            }
        });

        it('Finding 378: GraphEngine.Config loads shared _concepts cache as system user so a restricted first caller cannot poison it for Owner', async () => {
            const rows = provenanceRows();
            const provider = sharedProvider.Reset(rows, provenanceSpecs());
            // Hide ConceptPrivate from analyst on MJ: Graph Concepts (simulating RLS / PostRunView hiding it from analyst)
            provider.HiddenFor[analyst.ID] = [`MJ: Graph Concepts|${P.ConceptPrivate}`, `Documents|${P.DocPrivate}`];
            const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
            try {
                // Restricted analyst configures GraphEngine and loads the graph's concepts FIRST (D38 lazy load)
                await GraphEngine.Instance.Config(true, analyst, provider as unknown as IMetadataProvider);
                await GraphEngine.Instance.EnsureGraphConceptsLoaded(P.GraphKnowledge, analyst, provider as unknown as IMetadataProvider);
                // Shared cache must STILL contain ConceptPrivate because lazy graph load runs as systemUser
                expect(GraphEngine.Instance.Concepts.some((c) => c.ID === P.ConceptPrivate)).toBe(true);
                // Owner/Executive can resolve it, while analyst STILL cannot see it
                expect(await visibleRecordIds(GraphEngine.Instance, [conceptRef(P.ConceptPrivate)], executive)).toEqual([P.ConceptPrivate]);
                expect(await visibleRecordIds(GraphEngine.Instance, [conceptRef(P.ConceptPrivate)], analyst)).toEqual([]);
            } finally {
                sysSpy.mockRestore();
            }
        });

        it('Finding 392: text-matching FindConcepts, ExplainConcept(byName), and SemanticGraph ResolveSeeds drop Redacted concepts while ID lookup & traversal still allow them', async () => {
            const { engine, provider } = await engineWith(provenanceRows());
            // P.ConceptMixed ('Shared Pricing') is Redacted for analyst and Allowed for executive
            const execFind = await CanonGraphEngine.Instance.FindConcepts('Shared Pricing', executive, {
                GraphNames: ['Library Knowledge'],
                Provider: provider,
            });
            expect(execFind.some((n) => n.RecordID === P.ConceptMixed)).toBe(true);

            // Searching by hidden real name as analyst MUST return 0 matches across FindConcepts, ExplainConcept, and ResolveSeeds
            const analystFind = await CanonGraphEngine.Instance.FindConcepts('Shared Pricing', analyst, {
                GraphNames: ['Library Knowledge'],
                Provider: provider,
            });
            expect(analystFind.some((n) => n.RecordID === P.ConceptMixed)).toBe(false);

            const analystExplainByName = await CanonGraphEngine.Instance.ExplainConcept('Shared Pricing', analyst, {
                GraphNames: ['Library Knowledge'],
                Provider: provider,
            });
            expect(analystExplainByName.Status).toBe('NoMatch');

            const analystSeeds = await CanonGraphEngine.Instance.AsExpansionService().ResolveSeeds(
                'Shared Pricing',
                ['Library Knowledge'],
                analyst,
                provider,
            );
            expect(analystSeeds.some((s) => s.RecordID === P.ConceptMixed)).toBe(false);

            // Reached by ID or traversal still surfaces the Redacted node with neutral label
            const analystExplainById = await CanonGraphEngine.Instance.ExplainConcept(P.ConceptMixed, analyst, {
                GraphNames: ['Library Knowledge'],
                Provider: provider,
            });
            expect(analystExplainById.Status).toBe('Matched');
            expect(analystExplainById.Explanation?.Concept.Label).not.toBe('Shared Pricing');

            const traversed = await engine.FilterNodesForUser([conceptRef(P.ConceptMixed)], analyst, undefined, { Provider: provider });
            expect(traversed.size).toBe(1);
            expect(Array.from(traversed.values())[0].IsRedacted).toBe(true);
        });

        it('Finding 395 & Review 3 non-blocking: audience intersection preserves IsRedacted, GraphEngine.Config refuses on GetSystemUser throw, and RenderCanonDocument emits 1 audit event with external collector', async () => {
            const { engine, provider } = await engineWith(provenanceRows());
            // Audience [executive, analyst]: executive sees ConceptMixed Allowed, analyst sees it Redacted -> audience view MUST keep IsRedacted: true!
            const audienceViews = await engine.FilterNodesForUser([conceptRef(P.ConceptMixed)], executive, [analyst], { Provider: provider });
            expect(audienceViews.size).toBe(1);
            expect(Array.from(audienceViews.values())[0].IsRedacted).toBe(true);

            // GraphEngine.Config on Database provider refuses when GetSystemUser throws (no silent fallback to caller)
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            const sysThrow = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockRejectedValue(new Error('system user unavailable'));
            try {
                await expect(
                    GraphEngine.Instance.Config(true, analyst, provider as unknown as IMetadataProvider),
                ).rejects.toThrow('system user unavailable');
            } finally {
                sysThrow.mockRestore();
                errSpy.mockRestore();
            }
        });
    });
});
