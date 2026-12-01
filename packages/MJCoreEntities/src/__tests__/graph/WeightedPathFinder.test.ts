import { describe, expect, it } from 'vitest';
import { EntityFieldInfo, EntityIndexFieldInfo, EntityIndexInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import type { GraphDataProvider, GraphEdgeView, GraphNodeRef, GraphNodeView } from '../../graph/BaseGraphEdgeProvider';
import { FormatGraphNodeKey } from '../../graph/BaseGraphEdgeProvider';
import {
    EntityMetadataEdgeProvider,
    EvaluateEntityColumnAccess,
    type EntityReferenceEdgeAttributes,
} from '../../graph/providers/EntityMetadataEdgeProvider';
import {
    ComputeEdgePhysicalCost,
    DefaultGraphNodeKey,
    DescribePathsWithAnnotations,
    FindWeightedPaths,
    IsActiveEntityForPathSearch,
    SEMANTIC_TIER_DISFAVORED,
    SEMANTIC_TIER_ENDORSED,
    SEMANTIC_TIER_SCHEMA,
} from '../../graph/WeightedPathFinder';
import type { MJGraphEntity } from '../../generated/entity_subclasses';

const ENTITIES_META_ID = 'E0000000-0000-4000-8000-000000000001';
const CUSTOMERS_ID = 'E1000000-0000-4000-8000-000000000001';
const ORDERS_ID = 'E1000000-0000-4000-8000-000000000002';
const INVOICES_ID = 'E1000000-0000-4000-8000-000000000003';
const LEGACY_BRIDGE_ID = 'E1000000-0000-4000-8000-000000000004';
const ACTIVE_BRIDGE_ID = 'E1000000-0000-4000-8000-000000000005';
const CANON_VIEW_ID = 'E1000000-0000-4000-8000-000000000006';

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

        // Proposed index must NOT count as an Active index seek
        expect(byField.get('UnindexedCustomerID')?.ReverseAccess.AccessPath).toBe('TableScan');
        expect(EvaluateEntityColumnAccess(orders, 'UnindexedCustomerID').AccessPath).toBe('TableScan');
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

describe('WeightedPathFinder (exact additive Dijkstra, Canon-first, Yen top-k, D45)', () => {
    function makeRefEdge(opts: {
        id: string;
        fromId: string;
        toId: string;
        forwardPath: 'PrimaryKey' | 'UniqueIndex' | 'IndexSeek' | 'FilteredIndex' | 'TableScan';
        reversePath?: 'PrimaryKey' | 'UniqueIndex' | 'IndexSeek' | 'FilteredIndex' | 'TableScan';
        targetRows?: number;
        sourceRows?: number;
        indexName?: string | null;
        weight?: number;
    }): GraphEdgeView {
        return {
            ID: opts.id,
            GraphName: 'MJ Schema',
            TypeName: 'References',
            InverseTypeName: 'Referenced By',
            Source: refNode(opts.fromId),
            Target: refNode(opts.toId),
            IsDirected: true,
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
                    AccessPath: opts.forwardPath,
                    IndexName: opts.indexName ?? null,
                    IndexType: opts.forwardPath === 'TableScan' ? null : 'BTree',
                    IsUnique: opts.forwardPath === 'PrimaryKey' || opts.forwardPath === 'UniqueIndex',
                    HasFilter: opts.forwardPath === 'FilteredIndex',
                    FilterDefinition: opts.forwardPath === 'FilteredIndex' ? '([Active] = 1)' : null,
                    IncludeColumns: [],
                },
                ReverseAccess: {
                    AccessPath: opts.reversePath ?? opts.forwardPath,
                    IndexName: opts.indexName ?? null,
                    IndexType: (opts.reversePath ?? opts.forwardPath) === 'TableScan' ? null : 'BTree',
                    IsUnique: false,
                    HasFilter: false,
                    FilterDefinition: null,
                    IncludeColumns: [],
                },
            },
            Origin: 'Derived',
            Status: 'Approved',
            Confidence: null,
        };
    }

    it('ranks a 2-hop indexed seek path ahead of a 1-hop 1M-row table scan when meaning is tied', async () => {
        const nodes = new Map<string, GraphNodeView>([
            [DefaultGraphNodeKey(refNode(CUSTOMERS_ID)), viewNode(CUSTOMERS_ID, 'Customers')],
            [DefaultGraphNodeKey(refNode(ORDERS_ID)), viewNode(ORDERS_ID, 'Orders')],
            [DefaultGraphNodeKey(refNode(INVOICES_ID)), viewNode(INVOICES_ID, 'Invoices')],
        ]);
        const edges: GraphEdgeView[] = [
            // 1-hop unindexed table scan over 1,000,000 rows
            makeRefEdge({ id: 'e-direct-scan', fromId: CUSTOMERS_ID, toId: INVOICES_ID, forwardPath: 'TableScan', targetRows: 1_000_000 }),
            // 2-hop indexed route: Customers -> Orders -> Invoices
            makeRefEdge({ id: 'e-hop1-idx', fromId: CUSTOMERS_ID, toId: ORDERS_ID, forwardPath: 'IndexSeek', indexName: 'IX_Orders_CustomerID', targetRows: 5000 }),
            makeRefEdge({ id: 'e-hop2-pk', fromId: ORDERS_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', indexName: 'PK_Invoices', targetRows: 5000 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(CUSTOMERS_ID),
            To: refNode(INVOICES_ID),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 3,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            GetEdgesForFrontier: async (frontier) => {
                const keys = new Set(frontier.map(DefaultGraphNodeKey));
                return edges.filter((e) => keys.has(DefaultGraphNodeKey(e.Source)) || keys.has(DefaultGraphNodeKey(e.Target)));
            },
            ResolveVisibleNodes: async (candidates) => {
                const out = new Map<string, GraphNodeView>();
                for (const c of candidates) {
                    const k = DefaultGraphNodeKey(c);
                    const v = nodes.get(k);
                    if (v) out.set(k, v);
                }
                return out;
            },
        });

        expect(paths).toHaveLength(2);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-hop1-idx', 'e-hop2-pk']);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-direct-scan']);
        expect(paths[0].TotalCost!).toBeLessThan(paths[1].TotalCost!);
        expect(ComputeEdgePhysicalCost(edges[0], true)).toBeGreaterThan(ComputeEdgePhysicalCost(edges[1], true));

        const rendered = DescribePathsWithAnnotations(paths, DefaultGraphNodeKey);
        expect(rendered).toContain('Top 2 Graph Paths');
        expect(rendered).toContain('[IndexSeek: IX_Orders_CustomerID]');
        expect(rendered).toContain('[PK Seek: PK_Invoices]');
        expect(rendered).toContain('[TableScan ~1.0M rows]');
    });

    it('always ranks a Canon-endorsed path above a faster raw FK shortcut (meaning wins; physical cost only breaks ties)', async () => {
        const nodes = new Map<string, GraphNodeView>([
            [DefaultGraphNodeKey(refNode(CUSTOMERS_ID)), viewNode(CUSTOMERS_ID, 'Customers')],
            [DefaultGraphNodeKey(refNode(CANON_VIEW_ID)), viewNode(CANON_VIEW_ID, 'ActiveRevenueView')],
            [DefaultGraphNodeKey(refNode(INVOICES_ID)), viewNode(INVOICES_ID, 'Invoices')],
        ]);
        const edges: GraphEdgeView[] = [
            // Fast 1-hop raw PK FK shortcut
            makeRefEdge({ id: 'e-raw-pk', fromId: CUSTOMERS_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', indexName: 'PK_Invoices', targetRows: 100 }),
            // 2-hop Canon-endorsed semantic path (Defines + TableScan FK)
            {
                ID: 'e-canon-defines',
                GraphName: 'MJ Schema',
                TypeName: 'Defines',
                Source: refNode(CUSTOMERS_ID),
                Target: refNode(CANON_VIEW_ID),
                IsDirected: true,
                Weight: 0.9,
                Description: 'Canon endorsed view',
                Attributes: null,
                Origin: 'Declared',
                Status: 'Approved',
                Confidence: 1,
            },
            makeRefEdge({ id: 'e-canon-to-inv', fromId: CANON_VIEW_ID, toId: INVOICES_ID, forwardPath: 'TableScan', targetRows: 5_000_000 }),
        ];

        const paths = await FindWeightedPaths({
            From: refNode(CUSTOMERS_ID),
            To: refNode(INVOICES_ID),
            MaxDepth: 4,
            MaxNodes: 50,
            MaxPaths: 2,
            MinWeight: 0,
            NodeKey: DefaultGraphNodeKey,
            GetEdgesForFrontier: async (frontier) => {
                const keys = new Set(frontier.map(DefaultGraphNodeKey));
                return edges.filter((e) => keys.has(DefaultGraphNodeKey(e.Source)) || keys.has(DefaultGraphNodeKey(e.Target)));
            },
            ResolveVisibleNodes: async (candidates) => {
                const out = new Map<string, GraphNodeView>();
                for (const c of candidates) {
                    const k = DefaultGraphNodeKey(c);
                    const v = nodes.get(k);
                    if (v) out.set(k, v);
                }
                return out;
            },
        });

        expect(paths).toHaveLength(2);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_ENDORSED);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-canon-defines', 'e-canon-to-inv']);
        expect(paths[1].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-raw-pk']);
    });

    it('demotes paths crossing a Preferred Over target into SEMANTIC_TIER_DISFAVORED', async () => {
        const nodes = new Map<string, GraphNodeView>([
            [DefaultGraphNodeKey(refNode(CUSTOMERS_ID)), viewNode(CUSTOMERS_ID, 'Customers')],
            [DefaultGraphNodeKey(refNode(LEGACY_BRIDGE_ID)), viewNode(LEGACY_BRIDGE_ID, 'LegacyBridge')],
            [DefaultGraphNodeKey(refNode(ACTIVE_BRIDGE_ID)), viewNode(ACTIVE_BRIDGE_ID, 'ActiveBridge')],
            [DefaultGraphNodeKey(refNode(INVOICES_ID)), viewNode(INVOICES_ID, 'Invoices')],
        ]);
        const edges: GraphEdgeView[] = [
            // ActiveBridge Preferred Over LegacyBridge
            {
                ID: 'e-pref',
                GraphName: 'MJ Schema',
                TypeName: 'Preferred Over',
                Source: refNode(ACTIVE_BRIDGE_ID),
                Target: refNode(LEGACY_BRIDGE_ID),
                IsDirected: true,
                Weight: 1,
                Description: 'ActiveBridge preferred over LegacyBridge',
                Attributes: null,
                Origin: 'Declared',
                Status: 'Approved',
                Confidence: 1,
            },
            // Fast path through LegacyBridge
            makeRefEdge({ id: 'e-leg-1', fromId: CUSTOMERS_ID, toId: LEGACY_BRIDGE_ID, forwardPath: 'PrimaryKey', targetRows: 10 }),
            makeRefEdge({ id: 'e-leg-2', fromId: LEGACY_BRIDGE_ID, toId: INVOICES_ID, forwardPath: 'PrimaryKey', targetRows: 10 }),
            // Slower path through ActiveBridge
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
            GetEdgesForFrontier: async (frontier) => {
                const keys = new Set(frontier.map(DefaultGraphNodeKey));
                return edges.filter((e) => keys.has(DefaultGraphNodeKey(e.Source)) || keys.has(DefaultGraphNodeKey(e.Target)));
            },
            ResolveVisibleNodes: async (candidates) => {
                const out = new Map<string, GraphNodeView>();
                for (const c of candidates) {
                    const k = DefaultGraphNodeKey(c);
                    const v = nodes.get(k);
                    if (v) out.set(k, v);
                }
                return out;
            },
        });

        expect(paths.length).toBeGreaterThanOrEqual(2);
        expect(paths[0].Edges.map((e) => e.ID)).toEqual(['e-act-1', 'e-act-2']);
        expect(paths[0].SemanticTier).toBe(SEMANTIC_TIER_SCHEMA);
        expect(paths[1].Edges.map((e) => e.ID)).toEqual(['e-leg-1', 'e-leg-2']);
        expect(paths[1].SemanticTier).toBe(SEMANTIC_TIER_DISFAVORED);
    });

    it('enforces D45 IsActiveEntityForPathSearch for Active vs Deprecated/Disabled entities', () => {
        expect(IsActiveEntityForPathSearch({ Status: 'Active' })).toBe(true);
        expect(IsActiveEntityForPathSearch({ Status: 'Deprecated' })).toBe(false);
        expect(IsActiveEntityForPathSearch({ Status: 'Disabled' })).toBe(false);
        expect(IsActiveEntityForPathSearch(undefined)).toBe(false);
    });
});
