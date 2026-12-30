/**
 * @fileoverview Knowledge Hub Semantic Graph & Canon Explorer (Visualize > Graphs & Canon mode)
 *
 * Interactive 2-pane workspace built on `@memberjunction/ng-graph-view` (`<mj-graph-view>`)
 * for exploring `MJ: Graphs` (grouped by `MJ: Graph Types` and `IsCanon`), ranked
 * `MJ: Graph Concept Types` (`Policy #10`, `Metric #20`, `Process #30`, `Role #40`,
 * `Domain #50`, `Term #60`), `MJ: Graph Concepts`, grounded MJ primitives, source
 * provenance chunks (`SourcedFrom`), and cross-source authority conflicts (`Contradicts`).
 */

import {
    Component,
    Input,
    Output,
    EventEmitter,
    ChangeDetectorRef,
    OnInit,
    inject,
} from '@angular/core';
import { IMetadataProvider, RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { NavigationService } from '@memberjunction/ng-shared';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CanUserApproveGraph,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    type MJGraphTypeEntity,
    type MJGraphConceptTypeEntity,
    type MJGraphAuthorityTierEntity,
    type MJGraphEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import {
    DEFAULT_GRAPH_CATEGORIES,
    type GraphNode,
    type GraphEdge,
    type GraphCategoryConfig,
    type GraphLayoutMode,
    type GraphConflictItem,
    type GraphGroundingItem,
    type GraphProvenanceChunkItem,
    type GraphSelectionChangedEventArgs,
    type BeforeHopExpandEventArgs,
    type BeforeLayoutChangeEventArgs,
    type HopExpandedEventArgs,
    type LayoutChangedEventArgs,
    type NodeNavigatedEventArgs,
    type NodeActionEventArgs,
    type NodeSelectedEventArgs,
    type SendToDiagramEventArgs,
} from '@memberjunction/ng-graph-view';
import { BuildProvenanceSnippet } from './canon-review-queue.helpers';
import {
    GraphDiagramCreationService,
    OpenCreatedDiagramInLibrary,
    type CreatedGraphDiagramReceipt,
} from './graph-diagram-creation.service';

/** Default ranked Canon & Semantic Graph categories used by the Knowledge Hub explorer. */
export const DEFAULT_SEMANTIC_GRAPH_CATEGORIES: GraphCategoryConfig[] = [
    { Category: 'Policy', Label: 'Policy', Color: '#f43f5e', IconClass: 'fa-solid fa-gavel', Rank: 10 },
    { Category: 'Metric', Label: 'Metric', Color: '#10b981', IconClass: 'fa-solid fa-chart-line', Rank: 20 },
    { Category: 'Process', Label: 'Process', Color: '#8b5cf6', IconClass: 'fa-solid fa-gears', Rank: 30 },
    { Category: 'Role', Label: 'Role', Color: '#f59e0b', IconClass: 'fa-solid fa-user-shield', Rank: 40 },
    { Category: 'Domain', Label: 'Domain', Color: '#3b82f6', IconClass: 'fa-solid fa-layer-group', Rank: 50 },
    { Category: 'Term', Label: 'Term', Color: '#06b6d4', IconClass: 'fa-solid fa-book-bookmark', Rank: 60 },
    { Category: 'grounding', Label: 'Grounded Primitive', Color: '#14b8a6', IconClass: 'fa-solid fa-bolt', Rank: 90 },
    { Category: 'chunk', Label: 'Source Chunk', Color: '#64748b', IconClass: 'fa-solid fa-file-lines', Rank: 95 },
    ...DEFAULT_GRAPH_CATEGORIES,
];

/** Summary of a selectable `MJ: Graphs` partition in the left rail. */
export interface SemanticGraphOption {
    ID: string;
    Name: string;
    Description: string;
    GraphTypeID: string;
    GraphTypeName: string;
    IsCanon: boolean;
    GraphTypeRank: number;
    IconClass: string;
    ConceptCount: number;
    ConflictCount: number;
    SourceNames: string[];
    IsSample?: boolean;
}

/** Ranked `MJ: Graph Concept Types` filter pill descriptor. */
export interface ConceptTypeFilterOption {
    ID: string;
    Name: string;
    Rank: number;
    IconClass: string;
    Color: string;
    Count: number;
}

/** Request to open an underlying MJ entity record in Explorer. */
export interface GraphRecordOpenRequest {
    EntityName: string;
    RecordID: string;
}

/** Active view-mode tab inside the Semantic Graph Explorer workspace (Slice 5.4). */
export type SemanticGraphExplorerTab = 'canvas' | 'review-queue' | 'fleet-view';

/** Emitted when a concept node is selected so the host can update agent context or drilldown. */
export interface GraphConceptSelection {
    NodeID: string;
    Label: string;
    ConceptType: string;
    Status: string;
    AuthorityTier: string;
    ConnectedChunkCount: number;
    ConflictCount: number;
}

const SAMPLE_GRAPH_ID = 'D1000000-0000-4000-8000-000000000004';

const CONCEPT_TYPE_COLORS: Record<string, string> = {
    policy: '#f43f5e',
    metric: '#10b981',
    process: '#8b5cf6',
    role: '#f59e0b',
    domain: '#3b82f6',
    term: '#06b6d4',
};


/** Shown for a concept with no authority tier. Tiers are metadata; no tier name is assumed here. */
const UNRANKED_TIER_LABEL = 'Unranked';

@Component({
    standalone: false,
    selector: 'app-kh-semantic-graph',
    templateUrl: './semantic-graph-explorer.component.html',
    styleUrls: ['./semantic-graph-explorer.component.css'],
})
export class SemanticGraphExplorerComponent extends BaseAngularComponent implements OnInit {
    private cdr = inject(ChangeDetectorRef);
    private readonly graphDiagramCreation = inject(GraphDiagramCreationService, { optional: true });
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly notificationService = inject(MJNotificationService, { optional: true });

    @Input() override Provider: IMetadataProvider | null = null;

    /** Optional target Library CollectionID scoped by the host surface (§5.8). */
    @Input() CollectionID: string | null = null;

    /** Optional target EnvironmentID scoped by the host surface (§5.8). */
    @Input() EnvironmentID?: string;

    /** Emitted when the user requests to open an entity record from the graph or inspector. */
    @Output() OpenRecordRequested = new EventEmitter<GraphRecordOpenRequest>();

    /** Emitted when a graph node is selected on canvas. */
    @Output() ConceptSelected = new EventEmitter<GraphConceptSelection>();

    /** Emitted after a Library Diagram artifact is created from the active graph subset (§5.8). */
    @Output() DiagramCreated = new EventEmitter<CreatedGraphDiagramReceipt>();

    // ================================================================
    // State
    // ================================================================

    public IsLoading = true;
    public LoadError: string | null = null;
    public ActionError: string | null = null;
    public IsSendingToDiagram = false;
    public SendDiagramError: string | null = null;
    public SendDiagramNotice: string | null = null;
    public PendingDiagramNavigation: CreatedGraphDiagramReceipt | null = null;
    public LastCreatedDiagram: CreatedGraphDiagramReceipt | null = null;
    public GraphOptions: SemanticGraphOption[] = [];
    public ConceptTypeOptions: ConceptTypeFilterOption[] = [];
    public SelectedGraphID = '';
    public OnlyCanonGraphs = false;
    public ActiveConceptTypeFilter: string | null = null;
    public LayoutMode: GraphLayoutMode = 'force';
    public ActiveTab: SemanticGraphExplorerTab = 'canvas';
    private authorityTiersById = new Map<string, MJGraphAuthorityTierEntity>();

    /** Edge / Node Overlay Toggles */
    public ShowGroundedPrimitives = true;
    public ShowSourceChunks = true;
    public HighlightConflicts = true;
    public LastHopExpandedNodeID: string | null = null;

    /** Raw & Filtered Graph Data passed to <mj-graph-view> */
    private rawNodes: GraphNode[] = [];
    private rawEdges: GraphEdge[] = [];
    public Nodes: GraphNode[] = [];
    public Edges: GraphEdge[] = [];
    public Categories: GraphCategoryConfig[] = [...DEFAULT_SEMANTIC_GRAPH_CATEGORIES];
    public SelectedNodeId?: string;
    public SelectedNodeIds: string[] = [];
    private provenanceEdgesByNodeKey = new Map<string, MJGraphEdgeEntity[]>();
    private hydratedProvenanceNodeKeys = new Set<string>();

    // ================================================================
    // Lifecycle
    // ================================================================

    async ngOnInit(): Promise<void> {
        await this.LoadGraphCatalog();
    }

    // ================================================================
    // Public Getters & Actions
    // ================================================================

    public get VisibleGraphOptions(): SemanticGraphOption[] {
        if (!this.OnlyCanonGraphs) {
            return this.GraphOptions;
        }
        return this.GraphOptions.filter(g => g.IsCanon);
    }

    public get SelectedGraph(): SemanticGraphOption | undefined {
        return this.GraphOptions.find(g => UUIDsEqual(g.ID, this.SelectedGraphID));
    }

    /** True for local sample previews or when the current user holds `Graph: Approve Edges`. */
    public get CanApproveSelectedGraph(): boolean {
        return Boolean(this.SelectedGraph?.IsSample) || CanUserApproveGraph(this.ProviderToUse?.CurrentUser, this.ProviderToUse?.Authorizations);
    }

    private _cachedGraphOptionsRef: SemanticGraphOption[] | null = null;
    private _cachedGraphNameByIDMap: ReadonlyMap<string, string> = new Map<string, string>();

    public get GraphNameByIDMap(): ReadonlyMap<string, string> {
        if (this._cachedGraphOptionsRef !== this.GraphOptions) {
            const map = new Map<string, string>();
            for (const g of this.GraphOptions) {
                map.set(g.ID, g.Name);
                map.set(NormalizeUUID(g.ID), g.Name);
            }
            this._cachedGraphNameByIDMap = map;
            this._cachedGraphOptionsRef = this.GraphOptions;
        }
        return this._cachedGraphNameByIDMap;
    }

    public SetActiveTab(tab: SemanticGraphExplorerTab): void {
        if (this.ActiveTab !== tab) {
            this.ActiveTab = tab;
            this.cdr.detectChanges();
        }
    }

    public async OnFleetGraphSelected(graphId: string): Promise<void> {
        this.ActiveTab = 'canvas';
        await this.SelectGraph(graphId);
        this.cdr.detectChanges();
    }

    public async OnReviewQueueSettled(): Promise<void> {
        if (this.SelectedGraph && !this.SelectedGraph.IsSample) {
            await this.LoadSelectedGraphData();
        }
    }

    public async SelectGraph(graphId: string): Promise<void> {
        if (UUIDsEqual(this.SelectedGraphID, graphId)) {
            return;
        }
        this.SelectedGraphID = graphId;
        this.ActiveConceptTypeFilter = null;
        this.SendDiagramError = null;
        this.SendDiagramNotice = null;
        this.PendingDiagramNavigation = null;
        await this.LoadSelectedGraphData();
    }

    public ToggleCanonFilter(): void {
        this.OnlyCanonGraphs = !this.OnlyCanonGraphs;
        const visible = this.VisibleGraphOptions;
        if (visible.length > 0 && !visible.some(g => UUIDsEqual(g.ID, this.SelectedGraphID))) {
            void this.SelectGraph(visible[0].ID);
        } else {
            this.cdr.detectChanges();
        }
    }

    public ToggleConceptTypeFilter(typeName: string | null): void {
        if (!typeName || (this.ActiveConceptTypeFilter && this.ActiveConceptTypeFilter.toLowerCase() === typeName.toLowerCase())) {
            this.ActiveConceptTypeFilter = null;
        } else {
            this.ActiveConceptTypeFilter = typeName;
        }
        this.rebuildConceptTypeCounts();
        this.cdr.detectChanges();
    }

    public OnCategoryFilterChangedFromCanvas(category: string | null): void {
        this.ActiveConceptTypeFilter = category;
        this.cdr.detectChanges();
    }

    public OnBeforeLayoutChange(_event: BeforeLayoutChangeEventArgs): void {
        // Extension point: host may veto layout changes when editing or printing.
    }

    public OnLayoutChanged(event: LayoutChangedEventArgs): void {
        this.LayoutMode = event.NewMode;
        this.cdr.detectChanges();
    }

    public OnBeforeHopExpand(_event: BeforeHopExpandEventArgs): void {
        // Extension point: host may veto hop expansion for sample or offline graphs.
    }

    public OnHopExpanded(event: HopExpandedEventArgs): void {
        this.LastHopExpandedNodeID = event.Node.ID;
        this.cdr.detectChanges();
    }

    /**
     * Source-bound callback for `<mj-graph-view>`'s "Send Subgraph to MJ Diagram" action (§5.8).
     * Reauthorizes the visible projection, creates the native Library Diagram artifact via
     * `LibraryCreationService.CreateCustomTextArtifact`, guards against double-clicks, and
     * opens the resulting Artifact & Version in Library via `NavigationService`.
     */
    public async OnSendSubgraphToDiagram(
        event: SendToDiagramEventArgs,
    ): Promise<CreatedGraphDiagramReceipt | null> {
        if (this.IsSendingToDiagram) {
            return null;
        }
        if (
            !this.graphDiagramCreation ||
            typeof this.graphDiagramCreation.CreateDiagramFromGraphSubset !== 'function'
        ) {
            this.SendDiagramError = 'Diagram creation service is unavailable in this host.';
            this.cdr.detectChanges();
            return null;
        }

        this.IsSendingToDiagram = true;
        this.SendDiagramError = null;
        this.SendDiagramNotice = null;
        this.PendingDiagramNavigation = null;
        this.cdr.detectChanges();

        try {
            const receipt = await this.graphDiagramCreation.CreateDiagramFromGraphSubset({
                Preview: event.Preview,
                Title: event.Title,
                SourceGraphID: this.SelectedGraph?.ID ?? null,
                SourceGraphName: this.SelectedGraph?.Name ?? null,
                IsSample: Boolean(this.SelectedGraph?.IsSample),
                CollectionID: this.CollectionID,
                EnvironmentID: this.EnvironmentID,
                Provider: this.ProviderToUse,
            });
            this.LastCreatedDiagram = receipt;
            if (receipt.CountMismatchNotice) {
                this.SendDiagramNotice = receipt.CountMismatchNotice;
                this.notificationService?.CreateSimpleNotification(receipt.CountMismatchNotice, 'warning', 7000);
            }
            this.DiagramCreated.emit(receipt);
            await this.OpenDiagramReceiptInLibrary(receipt);
            return receipt;
        } catch (err) {
            this.SendDiagramError = err instanceof Error ? err.message : String(err);
            return null;
        } finally {
            this.IsSendingToDiagram = false;
            this.cdr.detectChanges();
        }
    }

    /**
     * Opens a previously created Diagram receipt in Library via `NavigationService`.
     * On navigation failure, retains the receipt in `PendingDiagramNavigation` so the user
     * can safely retry opening the exact same `ArtifactID` without creating a duplicate (§5.8).
     */
    public async OpenDiagramReceiptInLibrary(receipt: CreatedGraphDiagramReceipt): Promise<boolean> {
        const opened = await OpenCreatedDiagramInLibrary(
            this.navigationService,
            receipt,
            this.ProviderToUse,
        );
        if (opened) {
            this.PendingDiagramNavigation = null;
            this.SendDiagramError = null;
        } else {
            this.PendingDiagramNavigation = receipt;
            this.SendDiagramError =
                `Created "${receipt.Title}" in Library, but opening it failed. Retry opening without creating a duplicate.`;
        }
        this.cdr.detectChanges();
        return opened;
    }

    /** Retries Library deep-link navigation for the already-created Diagram artifact (§5.8). */
    public async RetryOpenCreatedDiagram(): Promise<boolean> {
        if (!this.PendingDiagramNavigation) {
            return false;
        }
        return this.OpenDiagramReceiptInLibrary(this.PendingDiagramNavigation);
    }

    public DismissSendDiagramError(): void {
        this.SendDiagramError = null;
        this.PendingDiagramNavigation = null;
        this.cdr.detectChanges();
    }

    public DismissSendDiagramNotice(): void {
        this.SendDiagramNotice = null;
        this.cdr.detectChanges();
    }

    public OnSelectionChanged(event: GraphSelectionChangedEventArgs): void {
        this.SelectedNodeIds = [...event.SelectedNodeIds];
        this.SelectedNodeId =
            event.SelectedNodeIds.length > 0
                ? event.SelectedNodeIds[event.SelectedNodeIds.length - 1]
                : undefined;
        this.cdr.detectChanges();
    }

    public OnOverlayToggleChanged(): void {
        this.applyOverlayFilters();
        this.cdr.detectChanges();
    }

    public CreateNewGraphRecord(): void {
        if (this.SelectedGraph && !this.SelectedGraph.IsSample) {
            this.OpenRecordRequested.emit({
                EntityName: 'MJ: Graphs',
                RecordID: this.SelectedGraph.ID,
            });
        }
    }

    public OnNodeSelected(event: NodeSelectedEventArgs): void {
        const node = event.Node;
        this.SelectedNodeId = node.ID;
        this.ConceptSelected.emit({
            NodeID: node.ID,
            Label: node.Label,
            ConceptType: String(node.Category),
            Status: String(node.Status ?? 'Approved'),
            AuthorityTier: String(node.AuthorityTier ?? UNRANKED_TIER_LABEL),
            ConnectedChunkCount: node.ProvenanceChunks?.length ?? 0,
            ConflictCount: node.Conflicts?.length ?? 0,
        });
        void this.hydrateNodeProvenanceOnDemand(node);
    }

    public OnNodeNavigated(event: NodeNavigatedEventArgs): void {
        const entityName = event.EntityName || String(event.Node.Data?.['EntityName'] ?? 'MJ: Graph Concepts');
        const recordId = event.RecordID || String(event.Node.Data?.['RecordID'] ?? event.Node.ID);
        if (entityName && recordId && !recordId.startsWith('sample-')) {
            this.OpenRecordRequested.emit({ EntityName: entityName, RecordID: recordId });
        }
    }

    public async OnNodeAction(event: NodeActionEventArgs): Promise<void> {
        if (event.Action === 'approve') {
            const node = event.Node;
            this.ActionError = null;
            if (node.ID.startsWith('sample-') || this.SelectedGraph?.IsSample) {
                node.Status = 'Approved';
                this.Nodes = [...this.Nodes];
                this.cdr.detectChanges();
                return;
            }
            const provider = this.ProviderToUse;
            if (!CanUserApproveGraph(provider?.CurrentUser, provider?.Authorizations)) {
                this.ActionError = `Approving a concept into Canon requires the "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization.`;
                this.cdr.detectChanges();
                return;
            }
            try {
                const conceptEntity = await provider.GetEntityObject<MJGraphConceptEntity>(
                    'MJ: Graph Concepts',
                    provider.CurrentUser,
                );
                if (await conceptEntity.Load(node.ID)) {
                    conceptEntity.Status = 'Approved';
                    const saved = await conceptEntity.Save();
                    if (saved) {
                        node.Status = 'Approved';
                        this.Nodes = [...this.Nodes];
                    } else {
                        this.ActionError =
                            conceptEntity.LatestResult?.CompleteMessage || 'Failed to save concept approval.';
                    }
                } else {
                    this.ActionError = `Could not load Graph Concept ${node.ID}.`;
                }
            } catch (err) {
                this.ActionError = err instanceof Error ? err.message : String(err);
            }
            this.cdr.detectChanges();
        }
    }

    public LoadSampleGraphPreview(): void {
        this.LoadError = null;
        this.ActionError = null;
        const sampleOpt = this.buildSampleGraphOption();
        if (!this.GraphOptions.some(o => UUIDsEqual(o.ID, sampleOpt.ID))) {
            this.GraphOptions = [...this.GraphOptions, sampleOpt];
        }
        this.SelectedGraphID = sampleOpt.ID;
        this.loadSampleCanonGraphNodesAndEdges();
        this.applyOverlayFilters();
        this.rebuildConceptTypeCounts();
        this.cdr.detectChanges();
    }

    // ================================================================
    // Data Loading (MJ: Graph Types, MJ: Graph Concept Types, MJ: Graphs)
    // ================================================================

    public async LoadGraphCatalog(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.ActionError = null;
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const rv = RunView.FromMetadataProvider(provider);
            const user = provider.CurrentUser;

            const [graphTypesRes, conceptTypesRes, authorityTiersRes, graphsRes, sourcesRes] = await rv.RunViews([
                {
                    EntityName: 'MJ: Graph Types',
                    ExtraFilter: `Status = 'Active'`,
                    OrderBy: 'Rank ASC, Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Graph Concept Types',
                    ExtraFilter: `Status = 'Active'`,
                    OrderBy: 'Rank ASC, Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Graph Authority Tiers',
                    ExtraFilter: `Status = 'Active'`,
                    OrderBy: 'Rank DESC, Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Graphs',
                    ExtraFilter: `Status = 'Active'`,
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Content Sources',
                    Fields: ['ID', 'Name', 'GraphID'],
                    ResultType: 'simple',
                },
            ], user);

            const graphTypesById = new Map<string, MJGraphTypeEntity>();
            for (const gt of (graphTypesRes?.Results ?? []) as MJGraphTypeEntity[]) {
                graphTypesById.set(NormalizeUUID(gt.ID), gt);
            }

            this.authorityTiersById.clear();
            for (const at of (authorityTiersRes?.Results ?? []) as MJGraphAuthorityTierEntity[]) {
                this.authorityTiersById.set(NormalizeUUID(at.ID), at);
            }

            const conceptTypes = (conceptTypesRes?.Results ?? []) as MJGraphConceptTypeEntity[];
            this.ConceptTypeOptions = conceptTypes.length > 0
                ? conceptTypes.map(ct => ({
                    ID: ct.ID,
                    Name: ct.Name,
                    Rank: ct.Rank ?? 100,
                    IconClass: ct.IconClass || 'fa-solid fa-circle-dot',
                    Color: this.resolveConceptTypeColor(ct.Name),
                    Count: 0,
                }))
                : this.buildDefaultConceptTypeOptions();

            this.Categories = [
                ...this.ConceptTypeOptions.map(ct => ({
                    Category: ct.Name,
                    Label: ct.Name,
                    Color: ct.Color,
                    IconClass: ct.IconClass,
                    Rank: ct.Rank,
                })),
                { Category: 'grounding', Label: 'Grounded Primitive', Color: '#14b8a6', IconClass: 'fa-solid fa-bolt', Rank: 90 },
                { Category: 'chunk', Label: 'Source Chunk', Color: '#64748b', IconClass: 'fa-solid fa-file-lines', Rank: 95 },
            ];

            const sourcesByGraphId = new Map<string, string[]>();
            for (const src of (sourcesRes?.Results ?? []) as Array<{ ID: string; Name: string; GraphID: string | null }>) {
                if (src.GraphID) {
                    const key = NormalizeUUID(src.GraphID);
                    const list = sourcesByGraphId.get(key) ?? [];
                    list.push(src.Name || 'Untitled Source');
                    sourcesByGraphId.set(key, list);
                }
            }

            const dbGraphs = (graphsRes?.Results ?? []) as MJGraphEntity[];
            const options: SemanticGraphOption[] = dbGraphs.map(g => {
                const gt = graphTypesById.get(NormalizeUUID(g.GraphTypeID));
                return {
                    ID: g.ID,
                    Name: g.Name,
                    Description: g.Description ?? '',
                    GraphTypeID: g.GraphTypeID,
                    GraphTypeName: gt?.Name ?? g.GraphType ?? 'Custom',
                    IsCanon: Boolean(gt?.IsCanon ?? (g.GraphType === 'Canon')),
                    GraphTypeRank: gt?.Rank ?? 100,
                    IconClass: gt?.IconClass || 'fa-solid fa-diagram-project',
                    ConceptCount: 0,
                    ConflictCount: 0,
                    SourceNames: sourcesByGraphId.get(NormalizeUUID(g.ID)) ?? [],
                };
            }).sort((a, b) => a.GraphTypeRank - b.GraphTypeRank || a.Name.localeCompare(b.Name));

            this.GraphOptions = options;
            if (this.GraphOptions.length > 0) {
                if (!this.SelectedGraphID || !this.GraphOptions.some(o => UUIDsEqual(o.ID, this.SelectedGraphID))) {
                    this.SelectedGraphID = this.GraphOptions[0].ID;
                }
                await this.LoadSelectedGraphData();
            } else {
                this.rawNodes = [];
                this.rawEdges = [];
                this.Nodes = [];
                this.Edges = [];
            }
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : String(err);
            this.ConceptTypeOptions = this.buildDefaultConceptTypeOptions();
            this.rawNodes = [];
            this.rawEdges = [];
            this.Nodes = [];
            this.Edges = [];
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    public async LoadSelectedGraphData(): Promise<void> {
        const selected = this.SelectedGraph;
        if (!selected) {
            this.rawNodes = [];
            this.rawEdges = [];
            this.applyOverlayFilters();
            this.rebuildConceptTypeCounts();
            this.cdr.detectChanges();
            return;
        }
        if (selected.IsSample) {
            this.loadSampleCanonGraphNodesAndEdges();
            this.applyOverlayFilters();
            this.rebuildConceptTypeCounts();
            this.cdr.detectChanges();
            return;
        }

        if (!this.isValidUUID(selected.ID)) {
            this.LoadError = `Invalid Graph ID: ${selected.ID}`;
            return;
        }

        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.detectChanges();

        try {
            const provider = this.ProviderToUse;
            const rv = RunView.FromMetadataProvider(provider);
            const user = provider.CurrentUser;
            const normalizedGraphId = NormalizeUUID(selected.ID);

            const [conceptsRes, edgesRes] = await rv.RunViews([
                {
                    EntityName: 'MJ: Graph Concepts',
                    ExtraFilter: `GraphID = '${normalizedGraphId}'`,
                    OrderBy: 'Name ASC',
                    MaxRows: 500,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Graph Edges',
                    ExtraFilter: `GraphID = '${normalizedGraphId}'`,
                    MaxRows: 1000,
                    ResultType: 'simple',
                },
            ], user);

            const concepts = (conceptsRes?.Results ?? []) as MJGraphConceptEntity[];
            const edges = (edgesRes?.Results ?? []) as MJGraphEdgeEntity[];

            if (concepts.length === 0 && edges.length === 0) {
                this.rawNodes = [];
                this.rawEdges = [];
                selected.ConceptCount = 0;
                selected.ConflictCount = 0;
                this.applyOverlayFilters();
                this.rebuildConceptTypeCounts();
                return;
            }

            const rankByTypeName = new Map<string, number>();
            for (const ct of this.ConceptTypeOptions) {
                rankByTypeName.set(ct.Name.toLowerCase(), ct.Rank);
            }

            const nodes: GraphNode[] = concepts.map(c => {
                const typeName = c.ConceptType || 'Term';
                const rank = rankByTypeName.get(typeName.toLowerCase()) ?? 60;
                const tierEntity = c.AuthorityTierID ? this.authorityTiersById.get(NormalizeUUID(c.AuthorityTierID)) : undefined;
                const tierLabel = tierEntity ? `${tierEntity.Name} (${tierEntity.Rank})` : (c.AuthorityTier || UNRANKED_TIER_LABEL);
                return {
                    ID: c.ID,
                    Label: c.Name,
                    Sublabel: `${typeName} · ${tierEntity?.Name ?? c.AuthorityTier ?? UNRANKED_TIER_LABEL}`,
                    Category: typeName,
                    Rank: rank,
                    Badge: `#${rank}`,
                    Status: c.Status,
                    AuthorityTier: tierLabel,
                    ParentID: c.ParentID ?? undefined,
                    Description: c.Description,
                    Specification: c.Specification ?? undefined,
                    Conflicts: [],
                    Groundings: [],
                    ProvenanceChunks: [],
                    Data: {
                        EntityName: 'MJ: Graph Concepts',
                        RecordID: c.ID,
                    },
                };
            });

            const nodeById = new Map<string, GraphNode>();
            for (const n of nodes) {
                nodeById.set(NormalizeUUID(n.ID), n);
            }

            const graphEdges: GraphEdge[] = [];
            let conflictCount = 0;
            this.provenanceEdgesByNodeKey.clear();
            this.hydratedProvenanceNodeKeys.clear();

            for (const e of edges) {
                const edgeLabel = e.EdgeType || 'RelatedTo';
                const isConflict = edgeLabel.toLowerCase().includes('contradict');
                if (isConflict) {
                    conflictCount++;
                }

                // Ensure synthetic endpoint nodes exist for non-concept endpoints (chunks or grounded MJ entities)
                const srcKey = NormalizeUUID(e.SourceRecordID);
                const tgtKey = NormalizeUUID(e.TargetRecordID);

                if (!nodeById.has(srcKey)) {
                    const synth = this.createSyntheticEndpointNode(e.SourceEntity || 'Record', e.SourceRecordID, edgeLabel);
                    nodes.push(synth);
                    nodeById.set(srcKey, synth);
                }
                if (!nodeById.has(tgtKey)) {
                    const synth = this.createSyntheticEndpointNode(e.TargetEntity || 'Record', e.TargetRecordID, edgeLabel);
                    nodes.push(synth);
                    nodeById.set(tgtKey, synth);
                }

                const srcNode = nodeById.get(srcKey)!;
                const tgtNode = nodeById.get(tgtKey)!;

                if (edgeLabel === 'Defines' || edgeLabel === 'Describes' || edgeLabel === 'Measures' || edgeLabel === 'Implements') {
                    srcNode.Groundings = srcNode.Groundings ?? [];
                    srcNode.Groundings.push({
                        EdgeLabel: edgeLabel,
                        TargetEntityName: e.TargetEntity || 'MJ: Entities',
                        TargetRecordID: e.TargetRecordID,
                        TargetDisplayName: `${e.TargetEntity || 'Entity'}: ${tgtNode.Label}`,
                    });
                } else if (edgeLabel === 'SourcedFrom') {
                    const edgeList = this.provenanceEdgesByNodeKey.get(srcKey) ?? [];
                    edgeList.push(e);
                    this.provenanceEdgesByNodeKey.set(srcKey, edgeList);
                    srcNode.ProvenanceChunks = srcNode.ProvenanceChunks ?? [];
                    srcNode.ProvenanceChunks.push({
                        ChunkID: e.TargetRecordID,
                        SourceName: e.TargetEntity || 'MJ: Content Item Chunks',
                        Snippet: BuildProvenanceSnippet(e.Attributes, e.TargetRecordID, e.Confidence, null),
                    });
                } else if (isConflict) {
                    const conflictItem: GraphConflictItem = {
                        HigherAuthoritySummary: srcNode.Label,
                        ConflictingSummary: tgtNode.Label,
                        ResolutionNote: 'Flagged by Contradicts edge for steward review.',
                        EdgeID: e.ID,
                    };
                    srcNode.Conflicts = [...(srcNode.Conflicts ?? []), conflictItem];
                    tgtNode.Conflicts = [...(tgtNode.Conflicts ?? []), conflictItem];
                }

                graphEdges.push({
                    ID: e.ID,
                    SourceID: e.SourceRecordID,
                    TargetID: e.TargetRecordID,
                    Label: edgeLabel,
                    Direction: 'directed',
                    Weight: e.Weight ?? 1,
                    Style: isConflict ? 'dashed' : (edgeLabel === 'SourcedFrom' ? 'dotted' : 'solid'),
                    Color: isConflict ? '#f43f5e' : undefined,
                    Animated: isConflict,
                });
            }

            selected.ConceptCount = concepts.length;
            selected.ConflictCount = conflictCount;
            this.rawNodes = nodes;
            this.rawEdges = graphEdges;
            this.applyOverlayFilters();
            this.rebuildConceptTypeCounts();
        } catch (err) {
            console.error('[SemanticGraphExplorer] Error loading graph data:', err);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    /**
     * Lazy-loads readable `Text` for the selected concept's `SourcedFrom` chunks when its detail
     * drawer opens — avoids pulling chunk text for the entire graph upfront while keeping strict
     * viewer-permission enforcement via `MJ: Content Item Chunks`.
     */
    private async hydrateNodeProvenanceOnDemand(node: GraphNode): Promise<void> {
        if (!this.SelectedGraph || this.SelectedGraph.IsSample) return;
        const nodeKey = NormalizeUUID(node.ID);
        if (this.hydratedProvenanceNodeKeys.has(nodeKey)) return;
        const nodeEdges = this.provenanceEdgesByNodeKey.get(nodeKey);
        if (!nodeEdges || nodeEdges.length === 0) return;

        const graphIDAtStart = this.SelectedGraphID;
        this.hydratedProvenanceNodeKeys.add(nodeKey);
        const provider = this.ProviderToUse;
        const rv = RunView.FromMetadataProvider(provider);
        const textsByID = await this.loadReadableProvenanceChunkTexts(rv, nodeEdges, provider.CurrentUser);
        if (!UUIDsEqual(this.SelectedGraphID, graphIDAtStart)) return;

        node.ProvenanceChunks = nodeEdges.map((e) => ({
            ChunkID: e.TargetRecordID,
            SourceName: e.TargetEntity || 'MJ: Content Item Chunks',
            Snippet: BuildProvenanceSnippet(
                e.Attributes,
                e.TargetRecordID,
                e.Confidence,
                textsByID.get(NormalizeUUID(e.TargetRecordID)) ?? null,
            ),
        }));
        // Mutate node.ProvenanceChunks in place and refresh inspector without replacing
        // this.Nodes, so GraphView does not remount the SVG and drop keyboard multiselect focus.
        this.cdr.markForCheck();
        this.cdr.detectChanges();
    }

    /**
     * Batch-loads `Text` for `SourcedFrom` chunk targets as the current user so provenance quotes
     * inherit the exact read permissions of `MJ: Content Item Chunks`. Fails closed (empty map) on
     * read error so unreadable source text is never revealed.
     */
    private async loadReadableProvenanceChunkTexts(
        rv: RunView,
        edges: readonly MJGraphEdgeEntity[],
        user: IMetadataProvider['CurrentUser'],
    ): Promise<Map<string, string>> {
        const textsByID = new Map<string, string>();
        const chunkIDs = new Set<string>();
        for (const e of edges) {
            if ((e.EdgeType || '') !== 'SourcedFrom') continue;
            const targetEntity = (e.TargetEntity || 'MJ: Content Item Chunks').trim().toLowerCase();
            if (targetEntity !== 'mj: content item chunks') continue;
            if (this.isValidUUID(e.TargetRecordID)) {
                chunkIDs.add(NormalizeUUID(e.TargetRecordID));
            }
        }
        if (chunkIDs.size === 0) {
            return textsByID;
        }
        try {
            const inList = Array.from(chunkIDs)
                .map((id) => `'${EscapeSQLString(id)}'`)
                .join(',');
            const res = await rv.RunView<{ ID: string; Text: string | null }>(
                {
                    EntityName: 'MJ: Content Item Chunks',
                    ExtraFilter: `[ID] IN (${inList})`,
                    Fields: ['ID', 'Text'],
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                user,
            );
            if (res.Success && Array.isArray(res.Results)) {
                for (const row of res.Results) {
                    if (typeof row.ID === 'string' && typeof row.Text === 'string' && row.Text.length > 0) {
                        textsByID.set(NormalizeUUID(row.ID), row.Text);
                    }
                }
            }
        } catch {
            // Fail closed: unreadable or errored chunks simply show neutral chunk ID + confidence.
        }
        return textsByID;
    }

    // ================================================================
    // Private Helpers & Sample Canon Graph
    // ================================================================

    private applyOverlayFilters(): void {
        const filteredNodes = this.rawNodes.filter(n => {
            if (!this.ShowGroundedPrimitives && n.Category === 'grounding') {
                return false;
            }
            if (!this.ShowSourceChunks && n.Category === 'chunk') {
                return false;
            }
            return true;
        });

        const visibleNodeIds = new Set(filteredNodes.map(n => NormalizeUUID(n.ID)));
        const filteredEdges = this.rawEdges.filter(e => {
            if (!visibleNodeIds.has(NormalizeUUID(e.SourceID)) || !visibleNodeIds.has(NormalizeUUID(e.TargetID))) {
                return false;
            }
            if (!this.HighlightConflicts && e.Label.toLowerCase().includes('contradict')) {
                return false;
            }
            return true;
        });

        this.Nodes = filteredNodes;
        this.Edges = filteredEdges;
    }

    private rebuildConceptTypeCounts(): void {
        const counts = new Map<string, number>();
        for (const n of this.rawNodes) {
            const key = String(n.Category || '').toLowerCase();
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        this.ConceptTypeOptions = this.ConceptTypeOptions.map(opt => ({
            ...opt,
            Count: counts.get(opt.Name.toLowerCase()) ?? 0,
        }));
    }

    private createSyntheticEndpointNode(entityName: string, recordId: string, edgeLabel: string): GraphNode {
        const isChunk = entityName.toLowerCase().includes('chunk') || edgeLabel === 'SourcedFrom';
        return {
            ID: recordId,
            Label: isChunk ? `Chunk ${recordId.slice(0, 6)}` : `${entityName.replace(/^MJ:\s*/, '')}`,
            Sublabel: entityName,
            Category: isChunk ? 'chunk' : 'grounding',
            Badge: isChunk ? '§' : '⚡',
            Radius: 20,
            Status: 'Approved',
            Data: {
                EntityName: entityName,
                RecordID: recordId,
            },
        };
    }

    public OpenGroundingRecord(grounding: GraphGroundingItem): void {
        if (grounding.TargetEntityName && grounding.TargetRecordID && !grounding.TargetRecordID.startsWith('sample-')) {
            this.OpenRecordRequested.emit({
                EntityName: grounding.TargetEntityName,
                RecordID: grounding.TargetRecordID,
            });
        }
    }

    private isValidUUID(id: string): boolean {
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim());
    }

    private resolveConceptTypeColor(name: string): string {
        return CONCEPT_TYPE_COLORS[name.trim().toLowerCase()] ?? '#38bdf8';
    }

    private buildDefaultConceptTypeOptions(): ConceptTypeFilterOption[] {
        return [
            { ID: 'ct-policy', Name: 'Policy', Rank: 10, IconClass: 'fa-solid fa-gavel', Color: '#f43f5e', Count: 0 },
            { ID: 'ct-metric', Name: 'Metric', Rank: 20, IconClass: 'fa-solid fa-chart-line', Color: '#10b981', Count: 0 },
            { ID: 'ct-process', Name: 'Process', Rank: 30, IconClass: 'fa-solid fa-gears', Color: '#8b5cf6', Count: 0 },
            { ID: 'ct-role', Name: 'Role', Rank: 40, IconClass: 'fa-solid fa-user-shield', Color: '#f59e0b', Count: 0 },
            { ID: 'ct-domain', Name: 'Domain', Rank: 50, IconClass: 'fa-solid fa-layer-group', Color: '#3b82f6', Count: 0 },
            { ID: 'ct-term', Name: 'Term', Rank: 60, IconClass: 'fa-solid fa-book-bookmark', Color: '#06b6d4', Count: 0 },
        ];
    }

    private buildSampleGraphOption(): SemanticGraphOption {
        return {
            ID: SAMPLE_GRAPH_ID,
            Name: 'Association Governance Canon',
            Description: 'Multi-source Canon graph illustrating ranked Concept Types, AuthorityTier precedence, grounded ABVs/Queries, and Contradicts conflict detection.',
            GraphTypeID: 'A4B9E210-1001-4C81-9A01-000000000001',
            GraphTypeName: 'Canon',
            IsCanon: true,
            GraphTypeRank: 10,
            IconClass: 'fa-solid fa-scale-balanced',
            ConceptCount: 5,
            ConflictCount: 1,
            SourceNames: ['Association Bylaws (PDF)', 'Finance & Dues SOPs', 'Staff Desk Manual'],
            IsSample: true,
        };
    }

    private loadSampleCanonGraphNodesAndEdges(): void {
        const ID_DOMAIN_GOV = 'C3000000-0000-4000-8000-000000000001';
        const ID_POLICY_GRACE = 'C3000000-0000-4000-8000-000000000002';
        const ID_METRIC_NRR = 'C3000000-0000-4000-8000-000000000003';
        const ID_PROCESS_RENEWAL = 'C3000000-0000-4000-8000-000000000004';
        const ID_ROLE_STEWARD = 'C3000000-0000-4000-8000-000000000005';
        const ID_CHUNK_BYLAWS = 'C3000000-0000-4000-8000-000000000006';
        const ID_CHUNK_MANUAL = 'C3000000-0000-4000-8000-000000000007';
        const ID_ABV_GRACE = 'B4000000-0000-4000-8000-000000000001';
        const ID_ABV_ACTIVE = 'B4000000-0000-4000-8000-000000000002';
        const ID_QUERY_RETENTION = 'B4000000-0000-4000-8000-000000000003';

        const conflictDetail: GraphConflictItem = {
            HigherAuthoritySummary: 'Association Bylaws (Article IV §4.2) — "60 days"',
            ConflictingSummary: 'Staff Desk Manual (Ch. 3 p. 42) — "90 days"',
            ResolutionNote: 'Resolved in favor of Bylaws (Rank 100 > DeptPractice 40); Contradicts edge flagged for steward review.',
        };

        const sampleChunks: GraphProvenanceChunkItem[] = [
            {
                ChunkID: ID_CHUNK_BYLAWS,
                SourceName: 'Association Bylaws PDF',
                Locator: 'Article IV > §4.2',
                AuthorityTier: 'Bylaws (100)',
                Snippet: 'A member whose dues remain unpaid 60 days after the renewal date shall be suspended.',
            },
            {
                ChunkID: ID_CHUNK_MANUAL,
                SourceName: 'Staff Desk Manual',
                Locator: 'Chapter 3 > Grace Handling',
                AuthorityTier: 'DeptPractice (40)',
                Snippet: 'Customer service reps wait 90 days before deactivating member portal access.',
            },
        ];

        const sampleGroundingsGrace: GraphGroundingItem[] = [
            {
                EdgeLabel: 'Defines',
                TargetEntityName: 'MJ: Entity Alternate Base Views',
                TargetRecordID: ID_ABV_GRACE,
                TargetDisplayName: 'MembersInGracePeriod (vwUsers)',
            },
        ];

        const sampleGroundingsMetric: GraphGroundingItem[] = [
            {
                EdgeLabel: 'Measures',
                TargetEntityName: 'MJ: Queries',
                TargetRecordID: ID_QUERY_RETENTION,
                TargetDisplayName: 'Golden Query: Annual Cohort Retention',
            },
            {
                EdgeLabel: 'Defines',
                TargetEntityName: 'MJ: Entity Alternate Base Views',
                TargetRecordID: ID_ABV_ACTIVE,
                TargetDisplayName: 'Active Subscribers (vwUsers)',
            },
        ];

        this.rawNodes = [
            {
                ID: ID_DOMAIN_GOV,
                Label: 'Membership Governance',
                Sublabel: 'Domain · Bylaws',
                Category: 'Domain',
                Rank: 50,
                Badge: '#50',
                Status: 'Approved',
                AuthorityTier: 'Bylaws (100)',
                Description: 'Umbrella governance domain for member standing, eligibility, dues billing, and suspension rules.',
                Specification: '### Scope\nCovers all active membership classes, renewal cycles, and standing transitions across national and chapter tiers.',
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_DOMAIN_GOV },
            },
            {
                ID: ID_POLICY_GRACE,
                Label: 'Renewal Grace Period',
                Sublabel: 'Policy · Bylaws',
                Category: 'Policy',
                Rank: 10,
                Badge: '#10',
                ParentID: ID_DOMAIN_GOV,
                Status: 'Proposed',
                AuthorityTier: 'Bylaws (100)',
                Description: 'Members have 60 calendar days after invoice due date before benefits are suspended.',
                Specification: '### Canonical Rule (Bylaws Precedence)\n- Grace Window: Strictly 60 calendar days past invoice due date.\n- Late Notice: Triggered at day 30 and day 45.\n- Overrides the 90-day informal practice in the Staff Desk Manual.',
                Conflicts: [conflictDetail],
                Groundings: sampleGroundingsGrace,
                ProvenanceChunks: sampleChunks,
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_POLICY_GRACE },
            },
            {
                ID: ID_METRIC_NRR,
                Label: 'Net Member Retention Rate',
                Sublabel: 'Metric · ExecutiveSOP',
                Category: 'Metric',
                Rank: 20,
                Badge: '#20',
                ParentID: ID_DOMAIN_GOV,
                Status: 'Approved',
                AuthorityTier: 'ExecutiveSOP (60)',
                Description: 'Percentage of active cohort members renewing within the 60-day grace window.',
                Specification: '### Formula\nRenewedActiveMembers / PriorPeriodActiveSubscribers * 100',
                Groundings: sampleGroundingsMetric,
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_METRIC_NRR },
            },
            {
                ID: ID_PROCESS_RENEWAL,
                Label: 'Dues Renewal & Escalation',
                Sublabel: 'Process · ExecutiveSOP',
                Category: 'Process',
                Rank: 30,
                Badge: '#30',
                ParentID: ID_DOMAIN_GOV,
                Status: 'Proposed',
                AuthorityTier: 'ExecutiveSOP (60)',
                Description: 'End-to-end invoice dispatch, D&B credit check, 60-day grace monitoring, and suspension workflow.',
                Specification: '### Steps\n1. Dispatch invoice 30 days prior to expiration.\n2. Run credit risk check for enterprise tiers.\n3. Enforce 60-day Renewal Grace Period.',
                Groundings: [
                    {
                        EdgeLabel: 'Defines',
                        TargetEntityName: 'MJ: Entity Alternate Base Views',
                        TargetRecordID: ID_ABV_GRACE,
                        TargetDisplayName: 'MembersInGracePeriod (vwUsers)',
                    },
                ],
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_PROCESS_RENEWAL },
            },
            {
                ID: ID_ROLE_STEWARD,
                Label: 'Finance Policy Steward',
                Sublabel: 'Role · Bylaws',
                Category: 'Role',
                Rank: 40,
                Badge: '#40',
                ParentID: ID_DOMAIN_GOV,
                Status: 'Approved',
                AuthorityTier: 'Bylaws (100)',
                Description: 'Designated officer authorized to approve grace waivers and canon policy updates.',
                Specification: '### Authority\nApproves Proposed GraphConcepts in the Association Core Canon and resolves Contradicts edges.',
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_ROLE_STEWARD },
            },
            {
                ID: ID_ABV_ACTIVE,
                Label: 'ABV: Active Subscribers',
                Sublabel: 'MJ: Entity Alternate Base Views',
                Category: 'grounding',
                Badge: '⚡',
                Radius: 21,
                Status: 'Approved',
                AuthorityTier: 'Schema Grounded',
                Description: 'Governed SQL cohort view filtering active paid members.',
                Specification: "WHERE Status = 'Active' AND PaidThroughDate >= GETUTCDATE()",
                Data: { EntityName: 'MJ: Entity Alternate Base Views', RecordID: ID_ABV_ACTIVE },
            },
            {
                ID: ID_QUERY_RETENTION,
                Label: 'Query: Cohort Retention',
                Sublabel: 'MJ: Queries',
                Category: 'grounding',
                Badge: '⚡',
                Radius: 21,
                Status: 'Approved',
                AuthorityTier: 'Schema Grounded',
                Description: 'Verified Golden Query computing trailing 12-month cohort retention.',
                Data: { EntityName: 'MJ: Queries', RecordID: ID_QUERY_RETENTION },
            },
            {
                ID: ID_CHUNK_BYLAWS,
                Label: 'Bylaws §4.2 ("60 days")',
                Sublabel: 'Association Bylaws PDF',
                Category: 'chunk',
                Badge: '§',
                Radius: 20,
                Status: 'Approved',
                AuthorityTier: 'Bylaws (100)',
                Description: 'Authoritative chunk from Association Bylaws Article IV §4.2.',
                Specification: '"A member whose dues remain unpaid 60 days after the renewal date shall be suspended from good standing."',
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_CHUNK_BYLAWS },
            },
            {
                ID: ID_CHUNK_MANUAL,
                Label: 'Desk Manual p.42 ("90 days")',
                Sublabel: 'Staff Desk Manual',
                Category: 'chunk',
                Badge: '§',
                Radius: 20,
                Status: 'Proposed',
                AuthorityTier: 'DeptPractice (40)',
                Description: 'Conflicting lower-authority chunk from Staff Desk Manual Ch. 3.',
                Specification: '"Customer service reps wait 90 days before deactivating member portal access."',
                Conflicts: [conflictDetail],
                Data: { EntityName: 'MJ: Graph Concepts', RecordID: ID_CHUNK_MANUAL },
            },
        ];

        this.rawEdges = [
            { ID: 'e-1', SourceID: ID_DOMAIN_GOV, TargetID: ID_POLICY_GRACE, Label: 'BroaderThan', Direction: 'directed' },
            { ID: 'e-2', SourceID: ID_DOMAIN_GOV, TargetID: ID_METRIC_NRR, Label: 'BroaderThan', Direction: 'directed' },
            { ID: 'e-3', SourceID: ID_DOMAIN_GOV, TargetID: ID_PROCESS_RENEWAL, Label: 'BroaderThan', Direction: 'directed' },
            { ID: 'e-4', SourceID: ID_ROLE_STEWARD, TargetID: ID_POLICY_GRACE, Label: 'Governs', Direction: 'directed' },
            { ID: 'e-5', SourceID: ID_METRIC_NRR, TargetID: ID_ABV_ACTIVE, Label: 'Defines', Direction: 'directed' },
            { ID: 'e-6', SourceID: ID_METRIC_NRR, TargetID: ID_QUERY_RETENTION, Label: 'Measures', Direction: 'directed' },
            { ID: 'e-7', SourceID: ID_POLICY_GRACE, TargetID: ID_CHUNK_BYLAWS, Label: 'SourcedFrom', Direction: 'directed', Style: 'dotted' },
            { ID: 'e-8', SourceID: ID_POLICY_GRACE, TargetID: ID_CHUNK_MANUAL, Label: 'SourcedFrom', Direction: 'directed', Style: 'dotted' },
            {
                ID: 'e-conflict-1',
                SourceID: ID_CHUNK_BYLAWS,
                TargetID: ID_CHUNK_MANUAL,
                Label: 'Contradicts (60d vs 90d)',
                Direction: 'directed',
                Style: 'dashed',
                Color: '#f43f5e',
                Animated: true,
                Weight: 2.5,
            },
        ];

        this.SelectedNodeId = ID_POLICY_GRACE;
        this.SelectedNodeIds = [ID_POLICY_GRACE];
    }
}

/** Tree-shaking prevention */
export function LoadSemanticGraphExplorerComponent(): void {
    // Prevents tree-shaking of the component
}
