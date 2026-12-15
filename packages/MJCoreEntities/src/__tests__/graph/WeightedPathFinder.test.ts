import { describe, expect, it } from 'vitest';
import { EntityFieldInfo, EntityIndexFieldInfo, EntityIndexInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import type { GraphDataProvider, GraphEdgeView, GraphNodeRef, GraphNodeView } from '../../graph/BaseGraphEdgeProvider';
import { FormatGraphNodeKey } from '../../graph/BaseGraphEdgeProvider';
import {
    EntityMetadataEdgeProvider,
    EvaluateEntityColumnAccess,
    type EntityReferenceAccessPath,
    type EntityReferenceEdgeAttributes,
} from '../../graph/providers/EntityMetadataEdgeProvider';
import {
    ComputeEdgePhysicalCost,
    DefaultGraphNodeKey,
    DescribePathWithAnnotations,
    DescribePathsWithAnnotations,
    EstimateJoinStepWork,
    ExtractReferenceAccess,
    FindWeightedPaths,
    FindWeightedPathsDetailed,
    FormatReferenceAccessBadge,
    FormatReferenceFanoutBadge,
    IsActiveEntityForPathSearch,
    IsActiveNodeEntityForPathSearch,
    IsEndorsedSemanticEdge,
    SEMANTIC_TIER_DISFAVORED,
    SEMANTIC_TIER_ENDORSED,
    SEMANTIC_TIER_SCHEMA,
} from '../../graph/WeightedPathFinder';
import {
    ClampGraphMaxNodes,
    ClampWeightedPathMaxNodes,
    GRAPH_MAX_NODES,
    GRAPH_MAX_WEIGHTED_PATH_NODES,
} from '../../graph/GraphEngine';
import type { MJGraphEntity } from '../../generated/entity_subclasses';

const ENTITIES_META_ID = 'E0000000-0000-4000-8000-000000000001';
const CUSTOMERS_ID = 'E1000000-0000-4000-8000-000000000001';
const ORDERS_ID = 'E1000000-0000-4000-8000-000000000002';
const INVOICES_ID = 'E1000000-0000-4000-8000-000000000003';
const LEGACY_BRIDGE_ID = 'E1000000-0000-4000-8000-000000000004';
const ACTIVE_BRIDGE_ID = 'E1000000-0000-4000-8000-000000000005';
const CANON_VIEW_ID = 'E1000000-0000-4000-8000-000000000006';
const NODE_A = 'E2000000-0000-4000-8000-000000000001';
const NODE_B = 'E2000000-0000-4000-8000-000000000002';
const NODE_C = 'E2000000-0000-4000-8000-000000000003';
const NODE_D = 'E2000000-0000-4000-8000-000000000004';
const NODE_T = 'E2000000-0000-4000-8000-000000000005';
const NODE_X = 'E2000000-0000-4000-8000-000000000006';
const NODE_Y = 'E2000000-0000-4000-8000-000000000007';
const NODE_Z = 'E2000000-0000-4000-8000-000000000008';

interface MockIndexSpec {
    ID: string;
    Name: string;
    IsPrimaryKey?: boolean;
    IsUnique?: boolean;
    IndexType?: string;
    FilterDefinition?: string | null;
    Status?: 'Active' | 'Proposed' | 'Rejected';
    KeyColumns: string[];
    IncludeColumns?: string[];
}

function makeEntity(opts: {
    ID: string;
    Name: string;
    Status?: 'Active' | 'Deprecated' | 'Disabled';
    RowCount?: number | null;
    Fields: Array<{ ID: string; Name: string; IsPrimaryKey?: boolean; RelatedEntityID?: string | null; RelatedEntity?: string | null; RelatedEntityFieldName?: string | null }>;
    Indexes?: MockIndexSpec[];
}): EntityInfo {
    const fieldByName = new Map<string, EntityFieldInfo>();
    const fields = opts.Fields.map((f, idx) => {
        const fi = new EntityFieldInfo({
            ID: f.ID,
            EntityID: opts.ID,
            Name: f.Name,
            Sequence: idx + 1,
            IsPrimaryKey: f.IsPrimaryKey === true,
            RelatedEntityID: f.RelatedEntityID ?? null,
            RelatedEntity: f.RelatedEntity ?? null,
            RelatedEntityFieldName: f.RelatedEntityFieldName ?? null,
        });
        fieldByName.set(f.Name.toLowerCase(), fi);
        return fi;
    });
    const indexes = (opts.Indexes ?? []).map((spec) => {
        const idxFields: EntityIndexFieldInfo[] = [];
        let seq = 1;
        for (const col of spec.KeyColumns) {
            const f = fieldByName.get(col.toLowerCase());
            idxFields.push(
                new EntityIndexFieldInfo({
                    ID: `${spec.ID}-k-${seq}`,
                    EntityIndexID: spec.ID,
                    EntityFieldID: f?.ID ?? null,
                    EntityField: col,
                    Sequence: seq++,
                    Role: 'Key',
                    SortDirection: 'ASC',
                }),
            );
        }
        for (const col of spec.IncludeColumns ?? []) {
            const f = fieldByName.get(col.toLowerCase());
            idxFields.push(
                new EntityIndexFieldInfo({
                    ID: `${spec.ID}-i-${seq}`,
                    EntityIndexID: spec.ID,
                    EntityFieldID: f?.ID ?? null,
                    EntityField: col,
                    Sequence: seq++,
                    Role: 'Include',
                    SortDirection: 'ASC',
                }),
            );
        }
        return new EntityIndexInfo({
            ID: spec.ID,
            EntityID: opts.ID,
            Name: spec.Name,
            IndexType: spec.IndexType ?? 'BTree',
            NativeType: spec.IsPrimaryKey ? 'CLUSTERED' : 'NONCLUSTERED',
            IsUnique: spec.IsUnique === true || spec.IsPrimaryKey === true,
            IsPrimaryKey: spec.IsPrimaryKey === true,
            IsClustered: spec.IsPrimaryKey === true,
            FilterDefinition: spec.FilterDefinition ?? null,
            HasExpressions: false,
            Source: 'Database',
            Status: spec.Status ?? 'Active',
            Fields: idxFields,
        });
    });
    return new EntityInfo({
        ID: opts.ID,
        Name: opts.Name,
        BaseTable: opts.Name,
        BaseView: `vw${opts.Name}`,
        SchemaName: 'dbo',
        Status: opts.Status ?? 'Active',
        RowCount: opts.RowCount ?? null,
        Fields: fields,
        Indexes: indexes,
    });
}

function makeMockProvider(entities: EntityInfo[]): GraphDataProvider {
    const byId = new Map(entities.map((e) => [e.ID.toLowerCase(), e]));
    const byName = new Map(entities.map((e) => [e.Name.toLowerCase(), e]));
    return {
        Entities: entities,
        EntityByID: (id: string) => byId.get(id.toLowerCase()),
        EntityByName: (name: string) => byName.get(name.toLowerCase()),
        RunView: async () => ({ Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
        RunViews: async () => [],
        RunQuery: async () => ({ Success: true, Results: [], QueryID: '', QueryName: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
    } as unknown as GraphDataProvider;
}

function refNode(id: string): GraphNodeRef {
    return { EntityName: 'MJ: Entities', EntityID: ENTITIES_META_ID, RecordID: id };
}

function viewNode(id: string, label: string): GraphNodeView {
    return {
        Key: FormatGraphNodeKey(ENTITIES_META_ID, id),
        EntityName: 'MJ: Entities',
        EntityID: ENTITIES_META_ID,
        RecordID: id,
        Label: label,
        Icon: null,
        Description: null,
    };
}

function makeNodeMap(entries: Array<[string, string]>): Map<string, GraphNodeView> {
    return new Map(entries.map(([id, label]) => [DefaultGraphNodeKey(refNode(id)), viewNode(id, label)]));
}

function makeGraphCallbacks(
    nodes: Map<string, GraphNodeView>,
    edges: GraphEdgeView[],
): {
    GetEdgesForFrontier: (frontier: GraphNodeRef[]) => Promise<GraphEdgeView[]>;
    ResolveVisibleNodes: (candidates: GraphNodeRef[]) => Promise<Map<string, GraphNodeView>>;
} {
    return {
        GetEdgesForFrontier: async (frontier) => {
            const keys = new Set(frontier.map(DefaultGraphNodeKey));
            return edges.filter((e) => keys.has(DefaultGraphNodeKey(e.Source)) || keys.has(DefaultGraphNodeKey(e.Target)));
        },
        ResolveVisibleNodes: async (candidates) => {
            const out = new Map<string, GraphNodeView>();
            for (const c of candidates) {
                const k = DefaultGraphNodeKey(c);
                const v = nodes.get(k);
                if (v) {
                    out.set(k, v);
                }
            }
            return out;
        },
    };
}

function makeRefEdge(opts: {
    id: string;
    fromId: string;
    toId: string;
    forwardPath?: EntityReferenceAccessPath;
    reversePath?: EntityReferenceAccessPath;
    targetRows?: number;
    sourceRows?: number;
    indexName?: string | null;
    filterDefinition?: string | null;
    weight?: number;
    isDirected?: boolean;
    graphName?: string;
    origin?: GraphEdgeView['Origin'];
}): GraphEdgeView {
    const forwardPath: EntityReferenceAccessPath = opts.forwardPath ?? 'IndexSeek';
    const revPath: EntityReferenceAccessPath = opts.reversePath ?? forwardPath;
    return {
        ID: opts.id,
        GraphName: opts.graphName ?? 'MJ Schema',
        TypeName: 'References',
        InverseTypeName: 'Referenced By',
        Source: refNode(opts.fromId),
        Target: refNode(opts.toId),
        IsDirected: opts.isDirected ?? true,
        Weight: opts.weight ?? 0.6,
        Description: `${opts.fromId} -> ${opts.toId}`,
        Attributes: {
            FieldName: 'RefID',
            FieldID: 'F1',
            TargetFieldName: 'ID',
            SourceRowCount: opts.sourceRows ?? 1000,
            TargetRowCount: opts.targetRows ?? 1000,
            SourceStatus: 'Active',
            TargetStatus: 'Active',
            EstimatedCardinality: 'ManyToOne',
            ForwardAccess: {
                AccessPath: forwardPath,
                IndexName: opts.indexName ?? null,
                IndexType: forwardPath === 'TableScan' || forwardPath === 'Unknown' ? null : 'BTree',
                IsUnique: forwardPath === 'PrimaryKey' || forwardPath === 'UniqueIndex',
                HasFilter: forwardPath === 'FilteredIndex',
                FilterDefinition: opts.filterDefinition ?? (forwardPath === 'FilteredIndex' ? "([TenantSecret] = 'SENSITIVE-42')" : null),
                IncludeColumns: [],
            },
            ReverseAccess: {
                AccessPath: revPath,
                IndexName: opts.indexName ?? null,
                IndexType: revPath === 'TableScan' || revPath === 'Unknown' ? null : 'BTree',
                IsUnique: revPath === 'PrimaryKey' || revPath === 'UniqueIndex',
                HasFilter: revPath === 'FilteredIndex',
                FilterDefinition: null,
                IncludeColumns: [],
            },
        },
        Origin: opts.origin ?? 'Derived',
        Status: 'Approved',
        Confidence: null,
    };
}

function makeSemanticEdge(opts: {
    id: string;
    fromId: string;
    toId: string;
    typeName?: string;
    weight?: number;
    origin?: GraphEdgeView['Origin'];
    status?: GraphEdgeView['Status'];
    isDirected?: boolean;
    graphName?: string;
    attributes?: GraphEdgeView['Attributes'];
}): GraphEdgeView {
    return {
        ID: opts.id,
        GraphName: opts.graphName ?? 'MJ Canon',
        TypeName: opts.typeName ?? 'Defines',
        Source: refNode(opts.fromId),
        Target: refNode(opts.toId),
        IsDirected: opts.isDirected ?? true,
        Weight: opts.weight ?? 0.9,
        Description: `${opts.typeName ?? 'Defines'} edge`,
        Attributes: opts.attributes ?? null,
        Origin: opts.origin ?? 'Declared',
        Status: opts.status ?? 'Approved',
        Confidence: 1,
    };
}

describe('EntityMetadataEdgeProvider index & cardinality enrichment (MJ #6956)', () => {
    it('attaches directional index access, include columns, row counts, status, and cardinality on References edges with zero new edge types', async () => {
        const metaEntity = makeEntity({ ID: ENTITIES_META_ID, Name: 'MJ: Entities', Fields: [{ ID: 'F0', Name: 'ID', IsPrimaryKey: true }] });
        const customers = makeEntity({
            ID: CUSTOMERS_ID,
            Name: 'Customers',
            RowCount: 5000,
            Fields: [{ ID: 'FC1', Name: 'ID', IsPrimaryKey: true }],
            Indexes: [{ ID: 'IXC1', Name: 'PK_Customers', IsPrimaryKey: true, KeyColumns: ['ID'] }],
        });
        const orders = makeEntity({
            ID: ORDERS_ID,
            Name: 'Orders',
            RowCount: 250000,
            Fields: [
                { ID: 'FO1', Name: 'ID', IsPrimaryKey: true },
                { ID: 'FO2', Name: 'CustomerID', RelatedEntityID: CUSTOMERS_ID, RelatedEntity: 'Customers', RelatedEntityFieldName: 'ID' },
                { ID: 'FO3', Name: 'PrimaryProfileID', RelatedEntityID: CUSTOMERS_ID, RelatedEntity: 'Customers', RelatedEntityFieldName: 'ID' },
                { ID: 'FO4', Name: 'FilteredCustomerID', RelatedEntityID: CUSTOMERS_ID, RelatedEntity: 'Customers', RelatedEntityFieldName: 'ID' },
                { ID: 'FO5', Name: 'UnindexedCustomerID', RelatedEntityID: CUSTOMERS_ID, RelatedEntity: 'Customers', RelatedEntityFieldName: 'ID' },
            ],
            Indexes: [
                { ID: 'IXO1', Name: 'IX_Orders_CustomerID', KeyColumns: ['CustomerID'], IncludeColumns: ['ID'] },
                { ID: 'IXO2', Name: 'UQ_Orders_PrimaryProfileID', IsUnique: true, KeyColumns: ['PrimaryProfileID'] },
                { ID: 'IXO3', Name: 'IX_Orders_FilteredCust', KeyColumns: ['FilteredCustomerID'], FilterDefinition: '([FilteredCustomerID] IS NOT NULL)' },
                { ID: 'IXO4', Name: 'IX_Orders_Proposed', Status: 'Proposed', KeyColumns: ['UnindexedCustomerID'] },
            ],
        });

        const provider = makeMockProvider([metaEntity, customers, orders]);
        const edgeProvider = new EntityMetadataEdgeProvider();
        const edges = await edgeProvider.GetEdges(
            { Nodes: [refNode(ORDERS_ID)], Direction: 'Out' },
            {
                Graph: { Name: 'MJ Schema' } as MJGraphEntity,
                Config: { Include: ['References'] },
                User: new UserInfo(undefined, { ID: 'U1' }),
                Provider: provider,
            },
        );

        expect(edges).toHaveLength(4);
        expect(edges.every((e) => e.TypeName === 'References' && e.InverseTypeName === 'Referenced By')).toBe(true);

        const byField = new Map(edges.map((e) => [String(e.Attributes?.['FieldName']), e.Attributes as EntityReferenceEdgeAttributes]));
        expect(byField.get('CustomerID')?.ForwardAccess.AccessPath).toBe('PrimaryKey');
        expect(byField.get('CustomerID')?.ReverseAccess.AccessPath).toBe('IndexSeek');
        expect(byField.get('CustomerID')?.ReverseAccess.IndexName).toBe('IX_Orders_CustomerID');
        expect(byField.get('CustomerID')?.ReverseAccess.IncludeColumns).toEqual(['ID']);
        expect(byField.get('CustomerID')?.EstimatedCardinality).toBe('ManyToOne');
        expect(byField.get('CustomerID')?.SourceRowCount).toBe(250000);
        expect(byField.get('CustomerID')?.TargetRowCount).toBe(5000);

        expect(byField.get('PrimaryProfileID')?.ReverseAccess.AccessPath).toBe('UniqueIndex');
        expect(byField.get('PrimaryProfileID')?.EstimatedCardinality).toBe('OneToOne');

        expect(byField.get('FilteredCustomerID')?.ReverseAccess.AccessPath).toBe('FilteredIndex');
        expect(byField.get('FilteredCustomerID')?.ReverseAccess.HasFilter).toBe(true);

        // Proposed index must NOT count as an Active index seek when active indexes exist on the entity
        expect(byField.get('UnindexedCustomerID')?.ReverseAccess.AccessPath).toBe('TableScan');
        expect(EvaluateEntityColumnAccess(orders, 'UnindexedCustomerID').AccessPath).toBe('TableScan');
    });

    it('reports Unknown with zero physical penalty when an entity has no active index rows (Finding 275)', async () => {
        const metaEntity = makeEntity({ ID: ENTITIES_META_ID, Name: 'MJ: Entities', Fields: [{ ID: 'F0', Name: 'ID', IsPrimaryKey: true }] });
        const customers = makeEntity({
            ID: CUSTOMERS_ID,
            Name: 'Customers',
            RowCount: 5000,
            Fields: [{ ID: 'FC1', Name: 'ID', IsPrimaryKey: true }],
            Indexes: [],
        });
        const noIdxOrders = makeEntity({
            ID: ORDERS_ID,
            Name: 'NoIndexOrders',
            RowCount: 900_000,
            Fields: [
                { ID: 'FO1', Name: 'ID', IsPrimaryKey: true },
                { ID: 'FO2', Name: 'CustomerID', RelatedEntityID: CUSTOMERS_ID, RelatedEntity: 'Customers', RelatedEntityFieldName: 'ID' },
            ],
            Indexes: [{ ID: 'IXP', Name: 'IX_ProposedOnly', Status: 'Proposed', KeyColumns: ['CustomerID'] }],
        });

        expect(EvaluateEntityColumnAccess(noIdxOrders, 'CustomerID').AccessPath).toBe('Unknown');
        // PK fallback still identifies PrimaryKey even when ActiveIndexes is empty
        expect(EvaluateEntityColumnAccess(customers, 'ID').AccessPath).toBe('PrimaryKey');

        const provider = makeMockProvider([metaEntity, customers, noIdxOrders]);
        const edgeProvider = new EntityMetadataEdgeProvider();
        const edges = await edgeProvider.GetEdges(
            { Nodes: [refNode(ORDERS_ID)], Direction: 'Out' },
            {
                Graph: { Name: 'MJ Schema' } as MJGraphEntity,
                Config: { Include: ['References'] },
                User: new UserInfo(undefined, { ID: 'U1' }),
                Provider: provider,
            },
        );
        expect(edges).toHaveLength(1);
        const attrs = edges[0].Attributes as EntityReferenceEdgeAttributes;
        expect(attrs.ReverseAccess.AccessPath).toBe('Unknown');
        expect(ComputeEdgePhysicalCost(edges[0], false)).toBe(0);
        const reverseBadge = FormatReferenceAccessBadge(edges[0], false);
        expect(reverseBadge).toBe('[Index Unknown]');
        expect(reverseBadge).not.toContain('TableScan');
    });

    it('treats leading column of a composite unique index as IndexSeek and ManyToOne even when legacy EntityField.IsUnique is true', async () => {
        const graphs = makeEntity({
            ID: CUSTOMERS_ID,
            Name: 'Graphs',
            Fields: [{ ID: 'G-ID', Name: 'ID', IsPrimaryKey: true }],
            Indexes: [{ ID: 'PK-G', Name: 'PK_Graph', IsPrimaryKey: true, KeyColumns: ['ID'] }],
        });
        const edges = makeEntity({
            ID: ORDERS_ID,
            Name: 'GraphEdges',
            Fields: [
                { ID: 'GE-ID', Name: 'ID', IsPrimaryKey: true },
                { ID: 'GE-GID', Name: 'GraphID', RelatedEntityID: CUSTOMERS_ID, RelatedEntity: 'Graphs', RelatedEntityFieldName: 'ID' },
                { ID: 'GE-ETID', Name: 'EdgeTypeID' },
            ],
            Indexes: [
                { ID: 'PK-GE', Name: 'PK_GraphEdge', IsPrimaryKey: true, KeyColumns: ['ID'] },
                { ID: 'UQ-GE', Name: 'UQ_GraphEdge', IsUnique: true, KeyColumns: ['GraphID', 'EdgeTypeID'] },
            ],
        });
        // Simulate PostgreSQL legacy EntityField.IsUnique=true on a composite-unique participant
        const graphIdField = edges.Fields.find((f) => f.Name === 'GraphID');
        if (graphIdField) {
            (graphIdField as { IsUnique: boolean }).IsUnique = true;
        }

        const provider = makeMockProvider([graphs, edges]);
        const edgeProvider = new EntityMetadataEdgeProvider();
        const result = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Entities', RecordID: ORDERS_ID }], Direction: 'Out' },
            { Graph: { ID: 'G1', Name: 'MJ Schema' } as MJGraphEntity, User: {} as UserInfo, Provider: provider, Config: { Include: ['References'] } },
        );
        const edge = result.find((e) => e.Attributes?.['FieldName'] === 'GraphID');
        const attrs = edge?.Attributes as EntityReferenceEdgeAttributes | undefined;
        expect(attrs?.EstimatedCardinality).toBe('ManyToOne');
        expect(attrs?.ReverseAccess.AccessPath).toBe('IndexSeek');
    });
});

describe('WeightedPathFinder truthful facts & labels (Finding 275)', () => {
    it('counts ONLY approved stored semantic edges in a Canon graph as Canon-endorsed', () => {
        const derivedSubsets = makeSemanticEdge({
            id: 'e-derived-subsets',
            fromId: NODE_A,
            toId: NODE_B,
            typeName: 'Subsets',
            origin: 'Derived',
            status: 'Approved',
            graphName: 'MJ Schema',
        });
        const storedDefines = makeSemanticEdge({
            id: 'e-stored-defines',
            fromId: NODE_A,
            toId: NODE_B,
            typeName: 'Defines',
            origin: 'Declared',
            status: 'Approved',
        });
        const proposedDefines = makeSemanticEdge({
            id: 'e-proposed-defines',
            fromId: NODE_A,
            toId: NODE_B,
            typeName: 'Defines',
            origin: 'Declared',
            status: 'Proposed',
        });

        expect(IsEndorsedSemanticEdge(derivedSubsets, false)).toBe(false);
        expect(IsEndorsedSemanticEdge(derivedSubsets, true)).toBe(false);
        expect(IsEndorsedSemanticEdge(storedDefines, false)).toBe(false);
        expect(IsEndorsedSemanticEdge(storedDefines)).toBe(false);
        expect(IsEndorsedSemanticEdge(storedDefines, true)).toBe(true);
        expect(IsEndorsedSemanticEdge(proposedDefines, true)).toBe(false);
    });

    it('reads ForwardAccess/ReverseAccess ONLY from derived References edges and never prints FilterDefinition', () => {
        const spoofedStoredRef = makeRefEdge({
            id: 'e-spoofed-stored',
            fromId: NODE_A,
            toId: NODE_B,
            forwardPath: 'TableScan',
            targetRows: 9_000_000,
            origin: 'Declared',
        });
        expect(ExtractReferenceAccess(spoofedStoredRef, true).Access).toBeNull();
        expect(ComputeEdgePhysicalCost(spoofedStoredRef, true)).toBe(0);
        expect(FormatReferenceAccessBadge(spoofedStoredRef, true)).toBeNull();

        const spoofedNonRef = makeSemanticEdge({
            id: 'e-spoofed-defines',
            fromId: NODE_A,
            toId: NODE_B,
            origin: 'Derived',
            typeName: 'Subsets',
            attributes: {
                ForwardAccess: { AccessPath: 'TableScan', IndexName: 'INJECTED', IndexType: null, IsUnique: false, HasFilter: false, FilterDefinition: null, IncludeColumns: [] },
            },
        });
        expect(ExtractReferenceAccess(spoofedNonRef, true).Access).toBeNull();
        expect(FormatReferenceAccessBadge(spoofedNonRef, true)).toBeNull();

        const filteredDerivedRef = makeRefEdge({
            id: 'e-filtered',
            fromId: NODE_A,
            toId: NODE_B,
            forwardPath: 'FilteredIndex',
            indexName: 'IX_Orders_Active',
            filterDefinition: "([TenantSecret] = 'SECRET-VALUE-99')",
        });
        const badge = FormatReferenceAccessBadge(filteredDerivedRef, true);
        expect(badge).toBe('[FILTERED: IX_Orders_Active]');
        expect(badge).not.toContain('SECRET-VALUE-99');
        expect(badge).not.toContain('TenantSecret');
    });
});

describe('WeightedPathFinder (exact search, lexicographic ranking, budget, direction, D45)', () => {
    it('breaks a true meaning tie using physical access cost (indexed seek beats table scan on equal meaning)', async () => {
        const nodes = makeNodeMap([
            [CUSTOMERS_ID, 'Customers'],
            [ORDERS_ID, 'Orders'],
            [ACTIVE_BRIDGE_ID, 'IndexedBridge'],
            [INVOICES_ID, 'Invoices'],
        ]);
        const edges: GraphEdgeView[] = [
            // 2-hop route via unindexed 1M-row table scan
            makeRefEdge({ id: 'e-scan-1', fromId: CUSTOMERS_ID, toId: ORDERS_ID, forwardPath: 'TableScan', targetRows: 1_000_000 }),
            makeRefEdge({ id: 'e-scan-2', fromId: ORDERS_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', indexName: 'PK_Invoices', targetRows: 5000 }),
            // Equal-meaning 2-hop route via indexed seek + PK
            makeRefEdge({ id: 'e-idx-1', fromId: CUSTOMERS_ID, toId: ACTIVE_BRIDGE_ID, forwardPath: 'IndexSeek', indexName: 'IX_Bridge_CustomerID', targetRows: 5000 }),
            makeRefEdge({ id: 'e-idx-2', fromId: ACTIVE_BRIDGE_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', indexName: 'PK_Invoices', targetRows: 5000 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(CUSTOMERS_ID),
            To: refNode(INVOICES_ID),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 3,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths).toHaveLength(2);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-idx-1', 'e-idx-2']);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-scan-1', 'e-scan-2']);
        // Meaning cost (TotalCost) is tied; PhysicalCost strictly breaks the tie
        expect(paths[0].TotalCost!).toBeCloseTo(paths[1].TotalCost!, 9);
        expect(paths[0].PhysicalCost!).toBeLessThan(paths[1].PhysicalCost!);
        expect(ComputeEdgePhysicalCost(edges[0], true)).toBeGreaterThan(ComputeEdgePhysicalCost(edges[2], true));

        const rendered = DescribePathsWithAnnotations(paths, DefaultGraphNodeKey);
        expect(rendered).toContain('Top 2 Graph Paths');
        expect(rendered).toContain('[IndexSeek: IX_Bridge_CustomerID]');
        expect(rendered).toContain('[PK Seek: PK_Invoices]');
        expect(rendered).toContain('[TableScan ~1.0M rows]');
    });

    it('lets stronger meaning with a 10M-row table scan beat weaker meaning with a PK seek, while physical cost still breaks a true tie (Finding 272 / 274e)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B_StrongScan'],
            [NODE_C, 'C_WeakPK'],
            [NODE_D, 'D_StrongPK'],
            [NODE_T, 'T'],
        ]);
        const baseEdges: GraphEdgeView[] = [
            // Stronger meaning (Defines 0.9) + 10M-row TableScan
            makeSemanticEdge({ id: 'e-strong-scan-1', fromId: NODE_A, toId: NODE_B, weight: 0.9 }),
            makeRefEdge({ id: 'e-strong-scan-2', fromId: NODE_B, toId: NODE_T, forwardPath: 'TableScan', targetRows: 10_000_000, weight: 0.6 }),
            // Weaker meaning (Defines 0.4) + PrimaryKey seek on 100 rows
            makeSemanticEdge({ id: 'e-weak-pk-1', fromId: NODE_A, toId: NODE_C, weight: 0.4 }),
            makeRefEdge({ id: 'e-weak-pk-2', fromId: NODE_C, toId: NODE_T, forwardPath: 'PrimaryKey', indexName: 'PK_T', targetRows: 100, weight: 0.6 }),
        ];

        const twoPaths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, baseEdges),
        });

        expect(twoPaths).toHaveLength(2);
        expect(twoPaths[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(twoPaths[1].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        // Stronger meaning MUST win despite 10M-row table scan
        expect(twoPaths[0].Edges.map((e) => e.ID)).toEqual(['e-strong-scan-1', 'e-strong-scan-2']);
        expect(twoPaths[1].Edges.map((e) => e.ID)).toEqual(['e-weak-pk-1', 'e-weak-pk-2']);
        expect(twoPaths[0].TotalCost!).toBeLessThan(twoPaths[1].TotalCost!);
        expect(twoPaths[0].PhysicalCost!).toBeGreaterThan(twoPaths[1].PhysicalCost!);

        // Now add a 3rd path with IDENTICAL meaning (Defines 0.9 + Ref 0.6) and a PK seek: physical cost breaks the tie!
        const withTie = [
            ...baseEdges,
            makeSemanticEdge({ id: 'e-strong-pk-1', fromId: NODE_A, toId: NODE_D, weight: 0.9 }),
            makeRefEdge({ id: 'e-strong-pk-2', fromId: NODE_D, toId: NODE_T, forwardPath: 'PrimaryKey', indexName: 'PK_T', targetRows: 100, weight: 0.6 }),
        ];
        const threePaths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 3,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, withTie),
        });

        expect(threePaths.map((p) => p.Edges.map((e) => e.ID))).toEqual([
            ['e-strong-pk-1', 'e-strong-pk-2'],
            ['e-strong-scan-1', 'e-strong-scan-2'],
            ['e-weak-pk-1', 'e-weak-pk-2'],
        ]);
        expect(threePaths[0].TotalCost!).toBeCloseTo(threePaths[1].TotalCost!, 9);
        expect(threePaths[0].PhysicalCost!).toBeLessThan(threePaths[1].PhysicalCost!);
    });

    it('finds a deeper Tier 0 path when a cheaper Tier 1 direct goal exists (tier improves late, Finding 271 / 274a)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B'],
            [NODE_C, 'C'],
            [NODE_T, 'T'],
        ]);
        const edges: GraphEdgeView[] = [
            // Cheap 1-hop Tier 1 direct FK shortcut
            makeRefEdge({ id: 'e-direct-ref', fromId: NODE_A, toId: NODE_T, forwardPath: 'PrimaryKey', targetRows: 10, weight: 0.9 }),
            // 3-hop path whose endorsed Defines edge appears ONLY on the final hop
            makeRefEdge({ id: 'e-ab', fromId: NODE_A, toId: NODE_B, forwardPath: 'IndexSeek', weight: 0.6 }),
            makeRefEdge({ id: 'e-bc', fromId: NODE_B, toId: NODE_C, forwardPath: 'IndexSeek', weight: 0.6 }),
            makeSemanticEdge({ id: 'e-ct-defines', fromId: NODE_C, toId: NODE_T, typeName: 'Defines', weight: 0.5 }),
        ];

        const topOne = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 1,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(topOne).toHaveLength(1);
        expect(topOne[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(topOne[0].Edges.map((e) => e.ID)).toEqual(['e-ab', 'e-bc', 'e-ct-defines']);

        const topTwo = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(topTwo).toHaveLength(2);
        expect(topTwo[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(topTwo[1].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(topTwo[0].TotalCost!).toBeGreaterThan(topTwo[1].TotalCost!);
    });

    it('returns top 5 paths in strict lexicographic order across Tier 0, Tier 1, and Tier 2 (Finding 271 / 274b)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B_Tier0_Cheap'],
            [NODE_C, 'C_Tier0_Expensive'],
            [NODE_D, 'D_Tier1_Idx'],
            [NODE_X, 'X_Tier1_Scan'],
            [NODE_Y, 'Y_Tier2_Proposed'],
            [NODE_Z, 'Z_Tier2_Disfavored'],
            [NODE_T, 'T'],
        ]);
        const edges: GraphEdgeView[] = [
            // Tier 0 cheap (Defines 0.9 + Ref 0.8)
            makeSemanticEdge({ id: 't0-cheap-1', fromId: NODE_A, toId: NODE_B, weight: 0.9 }),
            makeRefEdge({ id: 't0-cheap-2', fromId: NODE_B, toId: NODE_T, forwardPath: 'PrimaryKey', weight: 0.8 }),
            // Tier 0 more expensive (Ref 0.5 + Defines 0.4) — endorsed on 2nd hop
            makeRefEdge({ id: 't0-exp-1', fromId: NODE_A, toId: NODE_C, forwardPath: 'PrimaryKey', weight: 0.5 }),
            makeSemanticEdge({ id: 't0-exp-2', fromId: NODE_C, toId: NODE_T, weight: 0.4 }),
            // Tier 1 tied meaning (Ref 0.6 + Ref 0.6), indexed
            makeRefEdge({ id: 't1-idx-1', fromId: NODE_A, toId: NODE_D, forwardPath: 'PrimaryKey', targetRows: 100, weight: 0.6 }),
            makeRefEdge({ id: 't1-idx-2', fromId: NODE_D, toId: NODE_T, forwardPath: 'PrimaryKey', targetRows: 100, weight: 0.6 }),
            // Tier 1 tied meaning (Ref 0.6 + Ref 0.6), table scan
            makeRefEdge({ id: 't1-scan-1', fromId: NODE_A, toId: NODE_X, forwardPath: 'TableScan', targetRows: 500_000, weight: 0.6 }),
            makeRefEdge({ id: 't1-scan-2', fromId: NODE_X, toId: NODE_T, forwardPath: 'TableScan', targetRows: 500_000, weight: 0.6 }),
            // Tier 2 (Proposed edge, very high weight)
            makeSemanticEdge({ id: 't2-prop-1', fromId: NODE_A, toId: NODE_Y, weight: 1.0, status: 'Proposed' }),
            makeRefEdge({ id: 't2-prop-2', fromId: NODE_Y, toId: NODE_T, forwardPath: 'PrimaryKey', weight: 1.0 }),
            // Tier 2 (Disfavored node via Preferred Over, lower weight so ranks 6th and dropped by MaxPaths=5)
            makeSemanticEdge({ id: 'e-pref-disfavor', fromId: NODE_D, toId: NODE_Z, typeName: 'Preferred Over', weight: 1.0 }),
            makeRefEdge({ id: 't2-dis-1', fromId: NODE_A, toId: NODE_Z, forwardPath: 'PrimaryKey', weight: 0.3 }),
            makeRefEdge({ id: 't2-dis-2', fromId: NODE_Z, toId: NODE_T, forwardPath: 'PrimaryKey', weight: 0.3 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 2,
            MaxNodes: 50,
            MaxPaths: 5,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths).toHaveLength(5);
        expect(paths.map((p) => p.SemanticTier)).toEqual([
            SEMANTIC_TIER_ENDORSED,
            SEMANTIC_TIER_ENDORSED,
            SEMANTIC_TIER_SCHEMA,
            SEMANTIC_TIER_SCHEMA,
            SEMANTIC_TIER_DISFAVORED,
        ]);
        expect(paths.map((p) => p.Edges.map((e) => e.ID))).toEqual([
            ['t0-cheap-1', 't0-cheap-2'],
            ['t0-exp-1', 't0-exp-2'],
            ['t1-idx-1', 't1-idx-2'],
            ['t1-scan-1', 't1-scan-2'],
            ['t2-prop-1', 't2-prop-2'],
        ]);
    });

    it('never lets a cheaper prefix through node X block the only loopless continuation through X (Finding 271 / 274c)', async () => {
        // A -> Y -> X is much cheaper than A -> Z -> X, but the ONLY endorsed path to T is
        // X -[Defines]-> Y -> T. Prefix A -> Y -> X already visited Y, so A -> Z -> X MUST survive
        // and produce the loopless Tier 0 path A -> Z -> X -> Y -> T.
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_Y, 'Y'],
            [NODE_Z, 'Z'],
            [NODE_X, 'X'],
            [NODE_T, 'T'],
        ]);
        const edges: GraphEdgeView[] = [
            makeRefEdge({ id: 'e-ay', fromId: NODE_A, toId: NODE_Y, forwardPath: 'PrimaryKey', weight: 0.99 }),
            makeRefEdge({ id: 'e-yx', fromId: NODE_Y, toId: NODE_X, forwardPath: 'PrimaryKey', weight: 0.99 }),
            makeRefEdge({ id: 'e-az', fromId: NODE_A, toId: NODE_Z, forwardPath: 'PrimaryKey', weight: 0.4 }),
            makeRefEdge({ id: 'e-zx', fromId: NODE_Z, toId: NODE_X, forwardPath: 'PrimaryKey', weight: 0.4 }),
            makeSemanticEdge({ id: 'e-xy-defines', fromId: NODE_X, toId: NODE_Y, typeName: 'Defines', weight: 0.9 }),
            makeRefEdge({ id: 'e-yt', fromId: NODE_Y, toId: NODE_T, forwardPath: 'PrimaryKey', weight: 0.9 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            Direction: 'Out',
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths.length).toBeGreaterThanOrEqual(2);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-az', 'e-zx', 'e-xy-defines', 'e-yt']);
        expect(paths[1].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-ay', 'e-yt']);
    });

    it('ranks parallel edges between the same pair of nodes accurately and distinctly (Finding 274d)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_T, 'T'],
        ]);
        const edges: GraphEdgeView[] = [
            makeRefEdge({ id: 'e-parallel-scan', fromId: NODE_A, toId: NODE_T, forwardPath: 'TableScan', targetRows: 1_000_000, weight: 0.6 }),
            makeRefEdge({ id: 'e-parallel-pk', fromId: NODE_A, toId: NODE_T, forwardPath: 'PrimaryKey', indexName: 'PK_T', targetRows: 100, weight: 0.6 }),
            makeSemanticEdge({ id: 'e-parallel-defines', fromId: NODE_A, toId: NODE_T, typeName: 'Defines', weight: 0.5 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 2,
            MaxNodes: 50,
            MaxPaths: 3,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths).toHaveLength(3);
        expect(paths.map((p) => p.Edges.map((e) => e.ID))).toEqual([
            ['e-parallel-defines'],
            ['e-parallel-pk'],
            ['e-parallel-scan'],
        ]);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(paths[1].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[2].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
    });

    it('surfaces LimitReached and NodesExpanded when MaxNodes budget truncates frontier expansion (Finding 273 / 274f)', async () => {
        const fanNodes = [NODE_B, NODE_C, NODE_D, NODE_X, NODE_Y];
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_T, 'T'],
            ...fanNodes.map((id, i): [string, string] => [id, `Mid_${i}`]),
        ]);
        const edges: GraphEdgeView[] = fanNodes.flatMap((mid, i) => [
            makeRefEdge({ id: `e-a-${i}`, fromId: NODE_A, toId: mid, forwardPath: 'PrimaryKey', weight: 0.6 }),
            makeRefEdge({ id: `e-${i}-t`, fromId: mid, toId: NODE_T, forwardPath: 'PrimaryKey', weight: 0.6 }),
        ]);

        // MaxNodes = 4 fits start + target + at most 2 of the 5 middle nodes
        const detailed = await FindWeightedPathsDetailed({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 2,
            MaxNodes: 4,
            MaxPaths: 3,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(detailed.LimitReached).toBe(true);
        expect(detailed.NodesExpanded).toBeLessThanOrEqual(4);
        expect(detailed.EndpointUnavailable).toBe(false);
        expect(detailed.Paths.length).toBeGreaterThanOrEqual(1);
        expect(detailed.Paths[0].Message).toContain('4-node limit');

        const prompt = DescribePathsWithAnnotations(detailed.Paths, DefaultGraphNodeKey, {
            LimitReached: detailed.LimitReached,
            MaxNodes: 4,
        });
        expect(prompt).toContain('4-node limit');
        expect(prompt).toContain('may not be optimal');
    });

    it('honors Direction (Out, In, Both) and edge.IsDirected (Finding 279)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B'],
        ]);
        const directedEdge = makeRefEdge({ id: 'e-dir', fromId: NODE_A, toId: NODE_B, forwardPath: 'PrimaryKey', isDirected: true });
        const undirectedEdge = makeRefEdge({ id: 'e-undir', fromId: NODE_A, toId: NODE_B, forwardPath: 'PrimaryKey', isDirected: false });

        // Directed edge A -> B with Direction='Out'
        const outAB = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_B),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            Direction: 'Out',
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, [directedEdge]),
        });
        const outBA = await FindWeightedPaths({
            From: refNode(NODE_B),
            To: refNode(NODE_A),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            Direction: 'Out',
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, [directedEdge]),
        });
        expect(outAB).toHaveLength(1);
        expect(outBA).toHaveLength(0);

        // Directed edge A -> B with Direction='In' (traverses incoming edges: B -> A allowed, A -> B blocked)
        const inBA = await FindWeightedPaths({
            From: refNode(NODE_B),
            To: refNode(NODE_A),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            Direction: 'In',
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, [directedEdge]),
        });
        const inAB = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_B),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            Direction: 'In',
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, [directedEdge]),
        });
        expect(inBA).toHaveLength(1);
        expect(inAB).toHaveLength(0);

        // Undirected edge A <-> B can be traversed either way even with Direction='Out' or 'In'
        const undirOutBA = await FindWeightedPaths({
            From: refNode(NODE_B),
            To: refNode(NODE_A),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            Direction: 'Out',
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, [undirectedEdge]),
        });
        const undirInAB = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_B),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            Direction: 'In',
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, [undirectedEdge]),
        });
        expect(undirOutBA).toHaveLength(1);
        expect(undirInAB).toHaveLength(1);
    });

    it('always ranks a Canon-endorsed path above a faster raw FK shortcut in a Canon graph', async () => {
        const nodes = makeNodeMap([
            [CUSTOMERS_ID, 'Customers'],
            [CANON_VIEW_ID, 'ActiveRevenueView'],
            [INVOICES_ID, 'Invoices'],
        ]);
        const edges: GraphEdgeView[] = [
            makeRefEdge({ id: 'e-raw-pk', fromId: CUSTOMERS_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', indexName: 'PK_Invoices', targetRows: 100 }),
            makeSemanticEdge({ id: 'e-canon-defines', fromId: CUSTOMERS_ID, toId: CANON_VIEW_ID, typeName: 'Defines', weight: 0.9 }),
            makeRefEdge({ id: 'e-canon-to-inv', fromId: CANON_VIEW_ID, toId: INVOICES_ID, forwardPath: 'TableScan', targetRows: 5_000_000 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(CUSTOMERS_ID),
            To: refNode(INVOICES_ID),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths).toHaveLength(2);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-canon-defines', 'e-canon-to-inv']);
        expect(paths[1].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-raw-pk']);
    });

    it('demotes paths crossing a Preferred Over target into SEMANTIC_TIER_DISFAVORED', async () => {
        const nodes = makeNodeMap([
            [CUSTOMERS_ID, 'Customers'],
            [LEGACY_BRIDGE_ID, 'LegacyBridge'],
            [ACTIVE_BRIDGE_ID, 'ActiveBridge'],
            [INVOICES_ID, 'Invoices'],
        ]);
        const edges: GraphEdgeView[] = [
            makeSemanticEdge({ id: 'e-pref', fromId: ACTIVE_BRIDGE_ID, toId: LEGACY_BRIDGE_ID, typeName: 'Preferred Over', weight: 1 }),
            makeRefEdge({ id: 'e-leg-1', fromId: CUSTOMERS_ID, toId: LEGACY_BRIDGE_ID, forwardPath: 'PrimaryKey', targetRows: 10 }),
            makeRefEdge({ id: 'e-leg-2', fromId: LEGACY_BRIDGE_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', targetRows: 10 }),
            makeRefEdge({ id: 'e-act-1', fromId: CUSTOMERS_ID, toId: ACTIVE_BRIDGE_ID, forwardPath: 'TableScan', targetRows: 500_000 }),
            makeRefEdge({ id: 'e-act-2', fromId: ACTIVE_BRIDGE_ID, toId: INVOICES_ID, forwardPath: 'TableScan', targetRows: 500_000 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(CUSTOMERS_ID),
            To: refNode(INVOICES_ID),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths.length).toBeGreaterThanOrEqual(2);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-act-1', 'e-act-2']);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-leg-1', 'e-leg-2']);
        expect(paths[1].SemanticTier).toBe(SEMANTIC_TIER_DISFAVORED);
    });

    it('enforces D45 IsActiveEntityForPathSearch and IsActiveNodeEntityForPathSearch (Finding 278)', () => {
        expect(IsActiveEntityForPathSearch({ Status: 'Active' })).toBe(true);
        expect(IsActiveEntityForPathSearch({ Status: 'Deprecated' })).toBe(false);
        expect(IsActiveEntityForPathSearch({ Status: 'Disabled' })).toBe(false);
        expect(IsActiveEntityForPathSearch(undefined)).toBe(false);

        expect(IsActiveNodeEntityForPathSearch({ Status: 'Active' })).toBe(true);
        expect(IsActiveNodeEntityForPathSearch({ Status: 'Deprecated' })).toBe(false);
        expect(IsActiveNodeEntityForPathSearch({ Status: 'Disabled' })).toBe(false);
    });

    it('clamps MaxDepth inside FindWeightedPathsDetailed and reports DepthClamped (Finding 321)', async () => {
        // 5-hop chain A -> B -> C -> D -> X -> T; MaxDepth=7 must clamp to 4 and NOT reach T
        const chainNodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B'],
            [NODE_C, 'C'],
            [NODE_D, 'D'],
            [NODE_X, 'X'],
            [NODE_T, 'T'],
        ]);
        const chainEdges = [
            makeRefEdge({ id: 'c1', fromId: NODE_A, toId: NODE_B, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'c2', fromId: NODE_B, toId: NODE_C, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'c3', fromId: NODE_C, toId: NODE_D, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'c4', fromId: NODE_D, toId: NODE_X, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'c5', fromId: NODE_X, toId: NODE_T, forwardPath: 'IndexSeek' }),
        ];
        const res = await FindWeightedPathsDetailed({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 7,
            MaxNodes: 50,
            MaxPaths: 1,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(chainNodes, chainEdges),
        });
        expect(res.DepthClamped).toBe(true);
        expect(res.Paths).toEqual([]);
    });

    it('omits SemanticTier on a zero-hop identity path and does not raise LimitReached for hidden candidates (Review 11)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B'],
            [NODE_T, 'T'],
        ]);
        const zeroHop = await FindWeightedPathsDetailed({
            From: refNode(NODE_A),
            To: refNode(NODE_A),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            IsCanonGraph: true,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, []),
        });
        expect(zeroHop.Paths).toHaveLength(1);
        expect(zeroHop.Paths[0].SemanticTier).toBeUndefined();

        // Hidden neighbors NODE_C and NODE_D are not in `nodes` (invisible), while NODE_B is visible.
        // With MaxNodes=3 (A, T, B), the 2 hidden candidates must NOT trigger LimitReached.
        const edges = [
            makeRefEdge({ id: 'e-ab', fromId: NODE_A, toId: NODE_B, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'e-ac', fromId: NODE_A, toId: NODE_C, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'e-ad', fromId: NODE_A, toId: NODE_D, forwardPath: 'IndexSeek' }),
            makeRefEdge({ id: 'e-bt', fromId: NODE_B, toId: NODE_T, forwardPath: 'IndexSeek' }),
        ];
        const res = await FindWeightedPathsDetailed({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 2,
            MaxNodes: 3,
            MaxPaths: 1,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });
        expect(res.Paths).toHaveLength(1);
        expect(res.LimitReached).toBe(false);
    });

    it('bounds ResolveVisibleNodes calls on high-degree hubs via priority-ordered batching (Finding 339)', async () => {
        const entries: Array<[string, string]> = [
            [NODE_A, 'HubStart'],
            [NODE_T, 'Target'],
        ];
        const edges: GraphEdgeView[] = [];
        for (let i = 0; i < 1000; i++) {
            const id = `F0000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
            entries.push([id, `Neighbor_${i}`]);
            edges.push(makeRefEdge({ id: `e-hub-${i}`, fromId: NODE_A, toId: id, forwardPath: 'IndexSeek' }));
        }
        edges.push(makeRefEdge({ id: 'e-to-t', fromId: `F0000000-0000-4000-8000-${String(1).padStart(12, '0')}`, toId: NODE_T, forwardPath: 'IndexSeek' }));

        const nodes = makeNodeMap(entries);
        const base = makeGraphCallbacks(nodes, edges);
        let totalResolvedCandidates = 0;
        const res = await FindWeightedPathsDetailed({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 2,
            MaxNodes: 10,
            MaxPaths: 1,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            GetEdgesForFrontier: base.GetEdgesForFrontier,
            ResolveVisibleNodes: async (candidates) => {
                totalResolvedCandidates += candidates.length;
                return base.ResolveVisibleNodes(candidates);
            },
        });

        expect(res.LimitReached).toBe(true);
        expect(res.NodesExpanded).toBeLessThanOrEqual(10);
        // Must resolve only endpoints (2) + bounded first batch (~10), NEVER all 1,000 hub neighbors
        expect(totalResolvedCandidates).toBeLessThanOrEqual(30);
    });

    it('Finding 319: pre-loads incoming Supersedes/PreferredOver edges via LoadDisfavorEdges even under Direction=Out', async () => {
        const edges: GraphEdgeView[] = [
            makeRefEdge({ id: 'e-ab', fromId: NODE_A, toId: NODE_B, forwardPath: 'IndexSeek', weight: 0.9 }),
            makeRefEdge({ id: 'e-bt', fromId: NODE_B, toId: NODE_T, forwardPath: 'IndexSeek', weight: 0.9 }),
            makeRefEdge({ id: 'e-ac', fromId: NODE_A, toId: NODE_C, forwardPath: 'IndexSeek', weight: 0.9 }),
            makeRefEdge({ id: 'e-ct', fromId: NODE_C, toId: NODE_T, forwardPath: 'IndexSeek', weight: 0.9 }),
        ];
        const disfavorEdge: GraphEdgeView = {
            ID: 'e-supersede-b',
            GraphName: 'Schema',
            TypeName: 'Supersedes',
            Source: refNode(NODE_C),
            Target: refNode(NODE_B),
            IsDirected: true,
            Weight: 1.0,
            Description: 'C supersedes B',
            Attributes: null,
            Origin: 'Declared',
            Status: 'Approved',
            Confidence: null,
        };
        const nodes = makeNodeMap([
            [NODE_A, 'A'],
            [NODE_B, 'B'],
            [NODE_C, 'C'],
            [NODE_T, 'T'],
        ]);
        const base = makeGraphCallbacks(nodes, edges);

        const res = await FindWeightedPathsDetailed({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 3,
            MaxNodes: 20,
            MaxPaths: 2,
            MinWeight: 0,
            Direction: 'Out',
            NodeKey: DefaultGraphNodeKey,
            GetEdgesForFrontier: base.GetEdgesForFrontier,
            ResolveVisibleNodes: base.ResolveVisibleNodes,
            LoadDisfavorEdges: async () => [disfavorEdge],
        });

        expect(res.Paths).toHaveLength(2);
        // Path through C (not superseded) ranks ahead of path through superseded B (which moves to tier 2)!
        expect(res.Paths[0].Nodes.map((n) => n.RecordID)).toEqual([NODE_A, NODE_C, NODE_T]);
        expect(res.Paths[0].SemanticTier).toBe(1);
        expect(res.Paths[1].Nodes.map((n) => n.RecordID)).toEqual([NODE_A, NODE_B, NODE_T]);
        expect(res.Paths[1].SemanticTier).toBe(2);
    });

    it('classifies non-leading composite index keys as NonLeadingIndexKey rather than TableScan (MJ #6956)', () => {
        const orders = makeEntity({
            ID: ORDERS_ID,
            Name: 'Orders',
            Fields: [
                { ID: 'F-ORD-PK', Name: 'ID', IsPrimaryKey: true },
                { ID: 'F-ORD-TENANT', Name: 'TenantID' },
                { ID: 'F-ORD-CUST', Name: 'CustomerID', RelatedEntityID: CUSTOMERS_ID, RelatedEntityFieldName: 'ID' },
            ],
            Indexes: [
                {
                    ID: 'IDX-ORD-PK',
                    Name: 'PK_Orders',
                    IsPrimaryKey: true,
                    IsUnique: true,
                    KeyColumns: ['ID'],
                },
                {
                    ID: 'IDX-ORD-COMP-FILTERED',
                    Name: 'IX_Orders_Tenant_Cust_Active',
                    FilterDefinition: "[Status]='Active'",
                    KeyColumns: ['TenantID', 'CustomerID'],
                },
                {
                    ID: 'IDX-ORD-COMP',
                    Name: 'IX_Orders_Tenant_Cust',
                    KeyColumns: ['TenantID', 'CustomerID'],
                },
            ],
        });

        const access = EvaluateEntityColumnAccess(orders, 'CustomerID');
        expect(access.AccessPath).toBe('NonLeadingIndexKey');
        // Unfiltered composite index is preferred over filtered composite index at the same tier
        expect(access.IndexName).toBe('IX_Orders_Tenant_Cust');
        expect(access.HasFilter).toBe(false);

        const seekEdge = makeRefEdge({ id: 'e-seek', fromId: NODE_A, toId: NODE_B, forwardPath: 'IndexSeek', targetRows: 100_000 });
        const filteredEdge = makeRefEdge({ id: 'e-flt', fromId: NODE_A, toId: NODE_B, forwardPath: 'FilteredIndex', targetRows: 100_000 });
        const nonLeadingEdge = makeRefEdge({
            id: 'e-nl',
            fromId: NODE_A,
            toId: NODE_B,
            forwardPath: 'NonLeadingIndexKey',
            indexName: 'IX_Orders_Tenant_Cust',
            targetRows: 100_000,
        });
        const scanEdge = makeRefEdge({ id: 'e-scan', fromId: NODE_A, toId: NODE_B, forwardPath: 'TableScan', targetRows: 100_000 });

        expect(ComputeEdgePhysicalCost(seekEdge, true)).toBeLessThan(ComputeEdgePhysicalCost(filteredEdge, true));
        expect(ComputeEdgePhysicalCost(filteredEdge, true)).toBeLessThan(ComputeEdgePhysicalCost(nonLeadingEdge, true));
        expect(ComputeEdgePhysicalCost(nonLeadingEdge, true)).toBeLessThan(ComputeEdgePhysicalCost(scanEdge, true));
        expect(FormatReferenceAccessBadge(nonLeadingEdge, true)).toBe('[NonLeadingIndex: IX_Orders_Tenant_Cust]');
    });

    it('renders SQL BaseTable, PK, and ON join keys in DescribePathWithAnnotations / DescribePathsWithAnnotations (MJ #6956)', async () => {
        const edgeOrdCust = makeRefEdge({
            id: 'e-ord-cust',
            fromId: ORDERS_ID,
            toId: CUSTOMERS_ID,
            forwardPath: 'PrimaryKey',
            reversePath: 'IndexSeek',
            indexName: 'IX_Orders_CustomerID',
        });
        (edgeOrdCust.Attributes as Record<string, unknown>)['FieldName'] = 'CustomerID';
        (edgeOrdCust.Attributes as Record<string, unknown>)['TargetFieldName'] = 'ID';

        const edgeInvOrd = makeRefEdge({
            id: 'e-inv-ord',
            fromId: INVOICES_ID,
            toId: ORDERS_ID,
            forwardPath: 'PrimaryKey',
            reversePath: 'IndexSeek',
            indexName: 'IX_Invoices_OrderID',
        });
        (edgeInvOrd.Attributes as Record<string, unknown>)['FieldName'] = 'OrderID';
        (edgeInvOrd.Attributes as Record<string, unknown>)['TargetFieldName'] = 'OrderID';

        const edges: GraphEdgeView[] = [edgeOrdCust, edgeInvOrd];
        const nodes = makeNodeMap([
            [CUSTOMERS_ID, 'Customers'],
            [ORDERS_ID, 'Orders'],
            [INVOICES_ID, 'Invoices'],
        ]);
        const base = makeGraphCallbacks(nodes, edges);
        const paths = await FindWeightedPaths({
            From: refNode(CUSTOMERS_ID),
            To: refNode(INVOICES_ID),
            MaxDepth: 3,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            GetEdgesForFrontier: base.GetEdgesForFrontier,
            ResolveVisibleNodes: base.ResolveVisibleNodes,
        });

        const sqlInfoMap = new Map([
            [CUSTOMERS_ID, { BaseTable: 'dbo.Customer', PrimaryKey: 'ID' }],
            [ORDERS_ID, { BaseTable: 'dbo.Order', PrimaryKey: 'OrderID' }],
            [INVOICES_ID, { BaseTable: 'dbo.Invoice', PrimaryKey: 'ID' }],
        ]);
        const resolveSql = (node: GraphNodeView) => sqlInfoMap.get(node.RecordID) ?? null;

        const singleRendered = DescribePathWithAnnotations(paths[0], DefaultGraphNodeKey, undefined, {
            ResolveEntitySqlInfo: resolveSql,
        });
        expect(singleRendered).toContain('(`dbo.Customer`, PK: `ID`)');
        expect(singleRendered).toContain('(`dbo.Order`, PK: `OrderID`)');
        expect(singleRendered).toContain('(`dbo.Invoice`, PK: `ID`)');
        // Reverse traversal: Customers <-- Orders <-- Invoices
        expect(singleRendered).toContain('[ON `dbo.Customer.ID = dbo.Order.CustomerID`]');
        expect(singleRendered).toContain('[ON `dbo.Order.OrderID = dbo.Invoice.OrderID`]');

        // Multi-path rendering propagates ResolveEntitySqlInfo to every sub-path
        const multiRendered = DescribePathsWithAnnotations([paths[0], paths[0]], DefaultGraphNodeKey, {
            ResolveEntitySqlInfo: resolveSql,
        });
        expect(multiRendered).toContain('#### Path #1');
        expect(multiRendered).toContain('#### Path #2');
        expect(multiRendered).toContain('(`dbo.Order`, PK: `OrderID`)');

        // Stored edges must never emit ON clauses from untrusted Attributes (Finding 275)
        const storedSpoof = makeRefEdge({ id: 'e-spoof', fromId: ORDERS_ID, toId: CUSTOMERS_ID, origin: 'Declared' });
        const spoofPath = { ...paths[0], Edges: [storedSpoof], Nodes: [paths[0].Nodes[0], paths[0].Nodes[1]] };
        expect(DescribePathWithAnnotations(spoofPath, DefaultGraphNodeKey)).not.toContain('[ON ');
    });

    it('clamps weighted path node budget to GRAPH_MAX_WEIGHTED_PATH_NODES (500) without altering general GRAPH_MAX_NODES (200)', () => {
        expect(GRAPH_MAX_NODES).toBe(200);
        expect(GRAPH_MAX_WEIGHTED_PATH_NODES).toBe(500);
        expect(ClampGraphMaxNodes(5000)).toBe(200);
        expect(ClampWeightedPathMaxNodes(undefined)).toBe(500);
        expect(ClampWeightedPathMaxNodes(5000)).toBe(500);
        expect(ClampWeightedPathMaxNodes(350)).toBe(350);
        expect(ClampWeightedPathMaxNodes(0)).toBe(1);
    });
});

describe('Analytical relational join-cost model & running cardinality fan-out (Step 5A / MJ #6956)', () => {
    it('models selective index seek, covering bonus, unselective HashJoin crossover, non-equi nested loop, and zero-penalty Unknown', () => {
        const idxEdge = makeRefEdge({
            id: 'e-sel-idx',
            fromId: NODE_A,
            toId: NODE_B,
            forwardPath: 'IndexSeek',
            sourceRows: 10_000,
            targetRows: 10_000_000,
        });
        const scanEdge = makeRefEdge({
            id: 'e-sel-scan',
            fromId: NODE_A,
            toId: NODE_B,
            forwardPath: 'TableScan',
            sourceRows: 10_000,
            targetRows: 10_000_000,
        });
        const unknownEdge = makeRefEdge({
            id: 'e-sel-unk',
            fromId: NODE_A,
            toId: NODE_B,
            forwardPath: 'Unknown',
            sourceRows: 10_000,
            targetRows: 10_000_000,
        });

        const idxAccess = ExtractReferenceAccess(idxEdge, true);
        const scanAccess = ExtractReferenceAccess(scanEdge, true);
        const unkAccess = ExtractReferenceAccess(unknownEdge, true);

        expect(idxAccess.SourceRows).toBe(10_000);
        expect(idxAccess.TargetRows).toBe(10_000_000);
        expect(idxAccess.DirectedCardinality).toBe('ManyToOne');
        expect(ExtractReferenceAccess(idxEdge, false).DirectedCardinality).toBe('OneToMany');

        // Selective probe (a=500 << b=10M): IndexSeek crushes 10M TableScan HashJoin (>500x)
        const selNonCov = EstimateJoinStepWork(500, idxAccess, { IsCovering: false });
        const selCov = EstimateJoinStepWork(500, idxAccess, { IsCovering: true });
        const selScan = EstimateJoinStepWork(500, scanAccess);
        const selNonEqui = EstimateJoinStepWork(500, scanAccess, { IsEquiJoin: false });
        expect(selNonCov.Operator).toBe('IndexSeek');
        expect(selCov.StepWork).toBeLessThan(selNonCov.StepWork);
        expect(selNonCov.StepWork * 500).toBeLessThan(selScan.StepWork);
        expect(selScan.Operator).toBe('TableScan+HashJoin');
        expect(selNonEqui.Operator).toBe('NestedLoop(NonEqui)');
        expect(selScan.StepWork * 100).toBeLessThan(selNonEqui.StepWork);

        // Unselective full-table join (a=1M, b=1M): optimizer crossover selects HashJoin(FullScan)
        const fullIdx = EstimateJoinStepWork(1_000_000, {
            ...idxAccess,
            DrivingSideRows: 1_000_000,
            ScannedRows: 1_000_000,
        });
        expect(fullIdx.Operator).toBe('HashJoin(FullScan)');

        // Unknown access path never fabricates physical penalty
        const unkEst = EstimateJoinStepWork(10_000, unkAccess);
        expect(unkEst.StepWork).toBe(0);
        expect(unkEst.Operator).toBe('Unknown');
    });

    it('penalizes 1:N -> 1:N chasm-trap fan-out over an equal-meaning low-fanout indexed path and annotates fan-out', async () => {
        // Two equal-meaning 2-hop indexed paths from Members (50k) -> Campaigns (500):
        //   Chasm path: Members (50k) <--[1:N 50x]-- Invoices (2.5M) -->[N:1 PK]-- Campaigns (500)
        //   Clean path: Members (50k) <--[1:N 2x]-- MemberCampaigns (100k) -->[N:1 PK]-- Campaigns (500)
        // Both paths are 100% indexed (IndexSeek + PK) with identical semantic weights (0.6 + 0.6).
        const nodes = makeNodeMap([
            [NODE_A, 'Members'],
            [NODE_B, 'Invoices'],
            [NODE_C, 'MemberCampaigns'],
            [NODE_T, 'Campaigns'],
        ]);
        const edges: GraphEdgeView[] = [
            // Invoices.MemberID -> Members.ID (traversed in reverse: Members <-- Invoices is 1:N 50x!)
            makeRefEdge({
                id: 'e-chasm-1',
                fromId: NODE_B,
                toId: NODE_A,
                forwardPath: 'PrimaryKey',
                reversePath: 'IndexSeek',
                indexName: 'IX_Invoices_MemberID',
                sourceRows: 2_500_000,
                targetRows: 50_000,
                weight: 0.6,
            }),
            makeRefEdge({
                id: 'e-chasm-2',
                fromId: NODE_B,
                toId: NODE_T,
                forwardPath: 'PrimaryKey',
                indexName: 'PK_Campaigns',
                sourceRows: 2_500_000,
                targetRows: 500,
                weight: 0.6,
            }),
            // MemberCampaigns.MemberID -> Members.ID (reverse: 1:N 2x)
            makeRefEdge({
                id: 'e-clean-1',
                fromId: NODE_C,
                toId: NODE_A,
                forwardPath: 'PrimaryKey',
                reversePath: 'IndexSeek',
                indexName: 'IX_MemberCampaigns_MemberID',
                sourceRows: 100_000,
                targetRows: 50_000,
                weight: 0.6,
            }),
            makeRefEdge({
                id: 'e-clean-2',
                fromId: NODE_C,
                toId: NODE_T,
                forwardPath: 'PrimaryKey',
                indexName: 'PK_Campaigns',
                sourceRows: 100_000,
                targetRows: 500,
                weight: 0.6,
            }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 3,
            MaxNodes: 20,
            MaxPaths: 2,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths).toHaveLength(2);
        // Clean low-fanout route MUST rank ahead of 50x chasm-trap route on equal meaning
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-clean-1', 'e-clean-2']);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-chasm-1', 'e-chasm-2']);
        expect(paths[0].TotalCost!).toBeCloseTo(paths[1].TotalCost!, 9);
        expect(paths[0].PhysicalCost! * 2).toBeLessThan(paths[1].PhysicalCost!);

        // Fan-out warning badge surfaces for 50x hop but stays quiet for 2x hop
        expect(FormatReferenceFanoutBadge(edges[0], false)).toBe('[1:N ~50x fan-out]');
        expect(FormatReferenceFanoutBadge(edges[2], false)).toBeNull();
        const chasmMd = DescribePathWithAnnotations(paths[1], DefaultGraphNodeKey);
        expect(chasmMd).toContain('[1:N ~50x fan-out]');
    });

    it('supports explicit DrivingRows=1 for point-lookup benchmarks (AQHA LIVE-AQ2 separation >1,000x)', async () => {
        const nodes = makeNodeMap([
            [NODE_A, 'BreedingPermitDetail'],
            [NODE_B, 'HorseReg'],
            [NODE_T, 'MareBreedingDetail'],
        ]);
        const edges: GraphEdgeView[] = [
            // Unindexed route (same meaning cost: 2-hop weight=0.6 vs 2-hop weight=0.6)
            makeRefEdge({
                id: 'e-scan-1',
                fromId: NODE_A,
                toId: NODE_C,
                forwardPath: 'PrimaryKey',
                sourceRows: 500_000,
                targetRows: 500_000,
                weight: 0.6,
            }),
            makeRefEdge({
                id: 'e-scan-2',
                fromId: NODE_C,
                toId: NODE_T,
                forwardPath: 'TableScan',
                sourceRows: 500_000,
                targetRows: 7_080_000,
                weight: 0.6,
            }),
            // Indexed route via HorseReg
            makeRefEdge({
                id: 'e-idx-1',
                fromId: NODE_A,
                toId: NODE_B,
                forwardPath: 'PrimaryKey',
                sourceRows: 500_000,
                targetRows: 6_500_000,
                weight: 0.6,
            }),
            makeRefEdge({
                id: 'e-idx-2',
                fromId: NODE_B,
                toId: NODE_T,
                forwardPath: 'IndexSeek',
                sourceRows: 6_500_000,
                targetRows: 7_080_000,
                weight: 0.6,
            }),
        ];
        nodes.set(DefaultGraphNodeKey(refNode(NODE_C)), viewNode(NODE_C, 'UnindexedBridge'));

        const paths = await FindWeightedPaths({
            From: refNode(NODE_A),
            To: refNode(NODE_T),
            MaxDepth: 3,
            MaxNodes: 20,
            MaxPaths: 2,
            MinWeight: 0,
            DrivingRows: 1,
            NodeKey: DefaultGraphNodeKey,
            ...makeGraphCallbacks(nodes, edges),
        });

        expect(paths).toHaveLength(2);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-idx-1', 'e-idx-2']);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-scan-1', 'e-scan-2']);
        expect(paths[0].PhysicalCost! * 1000).toBeLessThan(paths[1].PhysicalCost!);
    });
});
