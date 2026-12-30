import { afterEach, describe, expect, it, vi } from 'vitest';
import { Component, Input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJArtifactTypeEntity } from '@memberjunction/core-entities';
import {
    LibraryCreationService,
    type CreateCustomTextArtifactOptions,
    type CreatedLibraryArtifactResult,
} from '@memberjunction/ng-conversations';
import { GraphViewComponent, SendToDiagramEventArgs, type GraphDiagramScopePreview } from '@memberjunction/ng-graph-view';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
@Component({
    selector: 'mj-loading',
    standalone: false,
    template: '',
})
class StubLoadingComponent {
    @Input() text = '';
    @Input() size = '';
}

import {
    BuildLibraryDiagramQueryParams,
    GraphDiagramAuthorizationError,
    GraphDiagramCreationService,
    OpenCreatedDiagramInLibrary,
    type CreatedGraphDiagramReceipt,
} from './graph-diagram-creation.service';
import { SemanticGraphExplorerComponent } from './semantic-graph-explorer.component';

const ICF_GRAPH_ID = 'A1000000-0000-4000-8000-000000000001';
const ICF_ENV_ID = 'E1000000-0000-4000-8000-000000000077';
const ICF_COLLECTION_ID = 'C1000000-0000-4000-8000-000000000088';
const ICF_LIB_APP_ID = 'A9000000-0000-4000-8000-000000000011';
const DIAGRAM_TYPE_ID = '09FC9968-3B68-4266-98C8-D55E79A62885';

const NODE_DOMAIN = '10000000-0000-4000-8000-000000000001';
const NODE_POLICY = '10000000-0000-4000-8000-000000000002';
const NODE_REVOKED = '10000000-0000-4000-8000-000000000003';
const EDGE_ALLOWED = '20000000-0000-4000-8000-000000000001';
const EDGE_TO_REVOKED = '20000000-0000-4000-8000-000000000002';

const CLAIRE_USER = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@icf.example',
} as UserInfo;

const DIAGRAM_TYPE = {
    ID: DIAGRAM_TYPE_ID,
    Name: 'Diagram',
    DriverClass: 'DiagramArtifactViewerPlugin',
    ContentType: 'application/vnd.mj.diagram+json',
    IsEnabled: true,
} as MJArtifactTypeEntity;

function makePreview(includeRevokedNode = false): GraphDiagramScopePreview {
    const nodes = [
        { ID: NODE_DOMAIN, Label: 'ICF Aging Standards', Category: 'Domain', X: 100, Y: 100 },
        { ID: NODE_POLICY, Label: '60-Day Cure Rule', Category: 'Policy', ParentID: NODE_DOMAIN, X: 360, Y: 100 },
        ...(includeRevokedNode
            ? [{ ID: NODE_REVOKED, Label: 'Restricted Draft Note', Category: 'Policy', X: 620, Y: 100 }]
            : []),
    ];
    const edges = [
        { ID: EDGE_ALLOWED, SourceID: NODE_DOMAIN, TargetID: NODE_POLICY, Label: 'Governs', Directed: true },
        ...(includeRevokedNode
            ? [{ ID: EDGE_TO_REVOKED, SourceID: NODE_POLICY, TargetID: NODE_REVOKED, Label: 'References', Directed: true }]
            : []),
    ];
    return {
        Scope: 'multi-selection',
        ScopeLabel: `Selected subgraph (${nodes.length} nodes)`,
        Title: 'ICF Standards Subgraph',
        NodeCount: nodes.length,
        EdgeCount: edges.length,
        ClusterCount: 1,
        OmittedEdgeCount: 0,
        ClusterLabels: ['ICF Aging Standards'],
        Nodes: nodes,
        Edges: edges,
    };
}

interface MockGraphProvider extends IMetadataProvider {
    RunViews: ReturnType<typeof vi.fn>;
}

function makeProvider(options: {
    graphReadable?: boolean;
    graphQuerySuccess?: boolean;
    graphQueryError?: string;
    conceptsQuerySuccess?: boolean;
    conceptsQueryError?: string;
    edgesQuerySuccess?: boolean;
    edgesQueryError?: string;
    readableConceptIds?: string[];
    readableEdges?: Array<{ ID: string; SourceRecordID: string; TargetRecordID: string }>;
} = {}): MockGraphProvider {
    const graphReadable = options.graphReadable !== false;
    const conceptIds = options.readableConceptIds ?? [NODE_DOMAIN, NODE_POLICY];
    const edges = options.readableEdges ?? [
        { ID: EDGE_ALLOWED, SourceRecordID: NODE_DOMAIN, TargetRecordID: NODE_POLICY },
    ];
    return {
        CurrentUser: CLAIRE_USER,
        Applications: [{ ID: ICF_LIB_APP_ID, Name: 'Library', Path: 'Library' }],
        RunViews: vi.fn(async (params: Array<{ EntityName: string; ExtraFilter?: string }>) =>
            params.map((p) => {
                if (p.EntityName === 'MJ: Graphs') {
                    if (options.graphQuerySuccess === false) {
                        return { Success: false, ErrorMessage: options.graphQueryError ?? 'Graphs timeout', Results: [] };
                    }
                    return { Success: true, Results: graphReadable ? [{ ID: ICF_GRAPH_ID }] : [] };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    if (options.conceptsQuerySuccess === false) {
                        return { Success: false, ErrorMessage: options.conceptsQueryError ?? 'Concepts query timeout', Results: [] };
                    }
                    return { Success: true, Results: conceptIds.map((ID) => ({ ID })) };
                }
                if (p.EntityName === 'MJ: Graph Edges') {
                    if (options.edgesQuerySuccess === false) {
                        return { Success: false, ErrorMessage: options.edgesQueryError ?? 'Edges query timeout', Results: [] };
                    }
                    return { Success: true, Results: edges };
                }
                return { Success: true, Results: [] };
            }),
        ),
    } as unknown as MockGraphProvider;
}

describe('Knowledge Hub GraphDiagramCreationService & SemanticGraphExplorerComponent (§5.8, PR3-S07)', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('reauthorizes source graph & nodes before invoking LibraryCreationService.CreateCustomTextArtifact, strips revoked nodes, and guards double-clicks', async () => {
        let resolveCreate!: (val: CreatedLibraryArtifactResult) => void;
        const createCustomTextArtifact = vi.fn(
            (_opts: CreateCustomTextArtifactOptions) =>
                new Promise<CreatedLibraryArtifactResult>((resolve) => {
                    resolveCreate = resolve;
                }),
        );
        const mockLibraryCreation = {
            LoadEnabledArtifactTypes: vi.fn().mockResolvedValue([DIAGRAM_TYPE]),
            FindStarterArtifactType: vi.fn().mockReturnValue(DIAGRAM_TYPE),
            CreateCustomTextArtifact: createCustomTextArtifact,
        };

        TestBed.configureTestingModule({
            providers: [
                GraphDiagramCreationService,
                { provide: LibraryCreationService, useValue: mockLibraryCreation },
            ],
        });
        const service = TestBed.inject(GraphDiagramCreationService);
        const provider = makeProvider({
            graphReadable: true,
            readableConceptIds: [NODE_DOMAIN, NODE_POLICY], // NODE_REVOKED omitted by reauthorization
            readableEdges: [{ ID: EDGE_ALLOWED, SourceRecordID: NODE_DOMAIN, TargetRecordID: NODE_POLICY }],
        });

        // Fire two concurrent sends (double-click) — must coalesce to ONE artifact creation
        const p1 = service.CreateDiagramFromGraphSubset({
            Preview: makePreview(true),
            Title: 'ICF Reauthorized Subgraph',
            SourceGraphID: ICF_GRAPH_ID,
            SourceGraphName: 'ICF Canon',
            IsSample: false,
            CollectionID: ICF_COLLECTION_ID,
            EnvironmentID: ICF_ENV_ID,
            Provider: provider,
        });
        const p2 = service.CreateDiagramFromGraphSubset({
            Preview: makePreview(true),
            Title: 'ICF Reauthorized Subgraph',
            SourceGraphID: ICF_GRAPH_ID,
            SourceGraphName: 'ICF Canon',
            IsSample: false,
            CollectionID: ICF_COLLECTION_ID,
            EnvironmentID: ICF_ENV_ID,
            Provider: provider,
        });
        expect(service.IsInFlight(ICF_GRAPH_ID)).toBe(true);

        // Wait a microtask so reauthorization resolves and CreateCustomTextArtifact is invoked once
        await vi.waitFor(() => expect(createCustomTextArtifact).toHaveBeenCalledTimes(1));

        resolveCreate({
            Artifact: { ID: 'art-icf-101', Name: 'ICF Reauthorized Subgraph' } as CreatedLibraryArtifactResult['Artifact'],
            Version: { ID: 'ver-icf-101', VersionNumber: 1 } as CreatedLibraryArtifactResult['Version'],
            ArtifactType: DIAGRAM_TYPE,
            CollectionLink: null,
        });

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toEqual(r2);
        expect(service.IsInFlight(ICF_GRAPH_ID)).toBe(false);
        expect(createCustomTextArtifact).toHaveBeenCalledTimes(1);

        const callArgs = createCustomTextArtifact.mock.calls[0]![0];
        expect(callArgs.ArtifactTypeID).toBe(DIAGRAM_TYPE_ID);
        expect(callArgs.CollectionID).toBe(ICF_COLLECTION_ID);
        expect(callArgs.EnvironmentID).toBe(ICF_ENV_ID);
        expect(callArgs.CurrentUser).toBe(CLAIRE_USER);
        expect(callArgs.Provider).toBe(provider);

        // Revoked node and edge were stripped before Diagram v2 serialization
        const doc = JSON.parse(callArgs.Content) as {
            SchemaVersion: number;
            Nodes: Array<{ Label: string }>;
            Edges: Array<{ Label?: string }>;
        };
        expect(doc.SchemaVersion).toBe(2);
        expect(doc.Nodes).toHaveLength(2);
        expect(doc.Nodes.map((n) => n.Label)).not.toContain('Restricted Draft Note');
        expect(doc.Edges).toHaveLength(1);
        expect(r1.OmittedEdgeCount).toBe(1);
    });

    it('fails closed without calling LibraryCreationService when source graph access is revoked', async () => {
        const createCustomTextArtifact = vi.fn();
        TestBed.configureTestingModule({
            providers: [
                GraphDiagramCreationService,
                {
                    provide: LibraryCreationService,
                    useValue: {
                        LoadEnabledArtifactTypes: vi.fn().mockResolvedValue([DIAGRAM_TYPE]),
                        FindStarterArtifactType: vi.fn().mockReturnValue(DIAGRAM_TYPE),
                        CreateCustomTextArtifact: createCustomTextArtifact,
                    },
                },
            ],
        });
        const service = TestBed.inject(GraphDiagramCreationService);
        const revokedProvider = makeProvider({ graphReadable: false });

        await expect(
            service.CreateDiagramFromGraphSubset({
                Preview: makePreview(false),
                SourceGraphID: ICF_GRAPH_ID,
                IsSample: false,
                Provider: revokedProvider,
            }),
        ).rejects.toBeInstanceOf(GraphDiagramAuthorizationError);
        expect(createCustomTextArtifact).not.toHaveBeenCalled();
    });

    it('opens created diagram in Library with artifactId, version, canvas=1, and collectionId, and safely retries failed navigation without duplicate creation', async () => {
        const switchToApp = vi.fn()
            .mockResolvedValueOnce(false) // First navigation attempt fails
            .mockResolvedValueOnce(true); // Retry succeeds
        const openNavItemByName = vi.fn().mockResolvedValue(null);
        const openArtifact = vi.fn().mockReturnValue('');
        const createMock = vi.fn().mockResolvedValue({
            ArtifactID: 'art-icf-retry-1',
            VersionID: 'ver-icf-retry-1',
            VersionNumber: 1,
            Title: 'ICF Retry Diagram',
            Scope: 'multi-selection',
            CollectionID: ICF_COLLECTION_ID,
            EnvironmentID: ICF_ENV_ID,
            NodeCount: 2,
            EdgeCount: 1,
            ClusterCount: 1,
            OmittedEdgeCount: 0,
        } satisfies CreatedGraphDiagramReceipt);

        TestBed.configureTestingModule({
            imports: [CommonModule, FormsModule, GraphViewComponent, MJButtonDirective],
            declarations: [SemanticGraphExplorerComponent, StubLoadingComponent],
            providers: [
                { provide: GraphDiagramCreationService, useValue: { CreateDiagramFromGraphSubset: createMock } },
                {
                    provide: NavigationService,
                    useValue: {
                        SwitchToApp: switchToApp,
                        OpenNavItemByName: openNavItemByName,
                        OpenArtifact: openArtifact,
                    },
                },
            ],
        });

        vi.spyOn(SemanticGraphExplorerComponent.prototype, 'LoadGraphCatalog').mockResolvedValue(undefined);
        const fixture = TestBed.createComponent(SemanticGraphExplorerComponent);
        const comp = fixture.componentInstance;
        comp.Provider = makeProvider();
        comp.CollectionID = ICF_COLLECTION_ID;
        comp.EnvironmentID = ICF_ENV_ID;
        comp.IsLoading = false;
        comp.LoadSampleGraphPreview();
        fixture.detectChanges();

        const preview = makePreview(false);
        const receipt = await comp.OnSendSubgraphToDiagram(new SendToDiagramEventArgs(preview, 'ICF Retry Diagram'));
        expect(receipt?.ArtifactID).toBe('art-icf-retry-1');
        expect(createMock).toHaveBeenCalledTimes(1);

        // First navigation failed -> banner with "Retry Open in Library" button is rendered
        expect(comp.PendingDiagramNavigation?.ArtifactID).toBe('art-icf-retry-1');
        expect(comp.SendDiagramError).toContain('Retry opening');
        fixture.detectChanges();

        const retryBtn = fixture.nativeElement.querySelector('[data-testid="semantic-graph-retry-open-btn"]') as HTMLButtonElement | null;
        expect(retryBtn).not.toBeNull();

        // Click Retry -> navigates to the EXACT SAME ArtifactID without re-creating
        retryBtn!.click();
        await vi.waitFor(() => expect(comp.PendingDiagramNavigation).toBeNull());
        expect(createMock).toHaveBeenCalledTimes(1);
        expect(switchToApp).toHaveBeenCalledTimes(2);
        expect(switchToApp).toHaveBeenLastCalledWith(ICF_LIB_APP_ID, 'Library', {
            artifactId: 'art-icf-retry-1',
            version: '1',
            canvas: '1',
            collectionId: ICF_COLLECTION_ID,
        });
        expect(comp.SendDiagramError).toBeNull();

        // Direct helper check for deep-link params & OpenCreatedDiagramInLibrary fallback
        const params = BuildLibraryDiagramQueryParams(receipt!);
        expect(params).toEqual({
            artifactId: 'art-icf-retry-1',
            version: '1',
            canvas: '1',
            collectionId: ICF_COLLECTION_ID,
        });
        const fallbackNav = { OpenArtifact: vi.fn().mockReturnValue('tab-art-1') };
        expect(await OpenCreatedDiagramInLibrary(fallbackNav, receipt!, null)).toBe(true);
        expect(fallbackNav.OpenArtifact).toHaveBeenCalledWith('art-icf-retry-1', 'ICF Retry Diagram', {
            queryParams: params,
        });

        fixture.destroy();
    });

    it('F-1: real SemanticGraphExplorerComponent template preserves Shift+Click (2 then 3 nodes) and Shift+Space multiselect across change detection', () => {
        TestBed.configureTestingModule({
            imports: [CommonModule, FormsModule, GraphViewComponent, MJButtonDirective],
            declarations: [SemanticGraphExplorerComponent, StubLoadingComponent],
            providers: [
                { provide: GraphDiagramCreationService, useValue: { CreateDiagramFromGraphSubset: vi.fn() } },
                { provide: NavigationService, useValue: { SwitchToApp: vi.fn().mockResolvedValue(true) } },
            ],
        });

        vi.spyOn(SemanticGraphExplorerComponent.prototype, 'LoadGraphCatalog').mockResolvedValue(undefined);
        const fixture = TestBed.createComponent(SemanticGraphExplorerComponent);
        const comp = fixture.componentInstance;
        comp.Provider = makeProvider();
        comp.IsLoading = false;
        comp.LoadSampleGraphPreview();
        fixture.detectChanges();

        const nodeEls = Array.from(fixture.nativeElement.querySelectorAll('.mj-node-group')) as Element[];
        expect(nodeEls.length).toBeGreaterThanOrEqual(4);

        // Plain click node 0, then Shift+Click node 1 -> 2 nodes selected after change detection
        nodeEls[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
        fixture.detectChanges();
        nodeEls[1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('2 nodes selected');
        const sendBtn = fixture.nativeElement.querySelector('[data-testid="graph-send-to-diagram-btn"]') as HTMLButtonElement;
        sendBtn.click();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="graph-send-scope"]')?.textContent).toContain('Selected subgraph');
        expect(fixture.nativeElement.querySelector('[data-testid="graph-send-node-count"]')?.textContent?.trim()).toBe('2');

        // Shift+Click node 2 -> 3 nodes selected after change detection, live preview updates to 3
        nodeEls[2].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('3 nodes selected');
        expect(fixture.nativeElement.querySelector('[data-testid="graph-send-node-count"]')?.textContent?.trim()).toBe('3');

        // Shift+Space on node 3 -> 4 nodes selected after change detection
        nodeEls[3].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="graph-multiselect-badge"]')?.textContent).toContain('4 nodes selected');
        expect(fixture.nativeElement.querySelector('[data-testid="graph-send-node-count"]')?.textContent?.trim()).toBe('4');

        fixture.destroy();
    });

    it('F-2: targets the Library nav item explicitly even when only a File Browser tab is open in the Library app', async () => {
        // Simulates NavigationService.SwitchToApp behavior: when navItemName is omitted it activates
        // the first open tab (File Browser); when navItemName is 'Library' it opens/activates LibraryResource.
        const openTabs: Array<{ navItemName: string; queryParams?: Record<string, string | null> }> = [
            { navItemName: 'File Browser' },
        ];
        let activeTab = openTabs[0];
        const statefulNav = {
            SwitchToApp: vi.fn(
                async (_appId: string, navItemName?: string, queryParams?: Record<string, string | null>) => {
                    if (navItemName) {
                        const existing = openTabs.find((t) => t.navItemName === navItemName);
                        if (existing) {
                            activeTab = existing;
                        } else {
                            activeTab = { navItemName };
                            openTabs.push(activeTab);
                        }
                    } else {
                        activeTab = openTabs[0];
                    }
                    activeTab.queryParams = queryParams;
                    return true;
                },
            ),
        };

        const receipt: CreatedGraphDiagramReceipt = {
            ArtifactID: 'art-icf-file-browser-guard',
            VersionID: 'ver-icf-1',
            VersionNumber: 1,
            Title: 'ICF Library Target Check',
            Scope: 'multi-selection',
            CollectionID: ICF_COLLECTION_ID,
            EnvironmentID: ICF_ENV_ID,
            NodeCount: 2,
            EdgeCount: 1,
            ClusterCount: 1,
            OmittedEdgeCount: 0,
        };

        const ok = await OpenCreatedDiagramInLibrary(statefulNav, receipt, makeProvider());
        expect(ok).toBe(true);
        expect(statefulNav.SwitchToApp).toHaveBeenCalledWith(ICF_LIB_APP_ID, 'Library', {
            artifactId: 'art-icf-file-browser-guard',
            version: '1',
            canvas: '1',
            collectionId: ICF_COLLECTION_ID,
        });
        expect(activeTab.navItemName).toBe('Library');
        expect(activeTab.queryParams?.['artifactId']).toBe('art-icf-file-browser-guard');
        expect(openTabs[0].navItemName).toBe('File Browser');
        expect(openTabs[0].queryParams).toBeUndefined();
    });

    it('F-5: authorizes unconnected synthetic chunk/grounding nodes (UUID and non-UUID) via readable graph edges and notifies user on count mismatch', async () => {
        const CHUNK_UUID = '30000000-0000-4000-8000-000000000001';
        const GROUNDING_NON_UUID = 'Entity|42';
        const EDGE_TOUCHING_CHUNK = '20000000-0000-4000-8000-000000000010';
        const EDGE_TOUCHING_GROUNDING = '20000000-0000-4000-8000-000000000011';

        const createCustomTextArtifact = vi.fn().mockResolvedValue({
            Artifact: { ID: 'art-icf-synth-1', Name: 'ICF Synthetic Nodes' },
            Version: { ID: 'ver-icf-synth-1', VersionNumber: 1 },
            ArtifactType: DIAGRAM_TYPE,
            CollectionLink: null,
        });

        TestBed.configureTestingModule({
            providers: [
                GraphDiagramCreationService,
                {
                    provide: LibraryCreationService,
                    useValue: {
                        LoadEnabledArtifactTypes: vi.fn().mockResolvedValue([DIAGRAM_TYPE]),
                        FindStarterArtifactType: vi.fn().mockReturnValue(DIAGRAM_TYPE),
                        CreateCustomTextArtifact: createCustomTextArtifact,
                    },
                },
            ],
        });
        const service = TestBed.inject(GraphDiagramCreationService);
        const provider = makeProvider({
            graphReadable: true,
            readableConceptIds: [NODE_DOMAIN],
            readableEdges: [
                { ID: EDGE_TOUCHING_CHUNK, SourceRecordID: NODE_POLICY, TargetRecordID: CHUNK_UUID },
                { ID: EDGE_TOUCHING_GROUNDING, SourceRecordID: NODE_POLICY, TargetRecordID: GROUNDING_NON_UUID },
            ],
        });

        // Case A: concept + unconnected chunk + non-UUID grounding with ZERO preview edges
        const edgelessPreview: GraphDiagramScopePreview = {
            Scope: 'multi-selection',
            ScopeLabel: 'Selected subgraph (3 nodes)',
            Title: 'ICF Synthetic Nodes',
            NodeCount: 3,
            EdgeCount: 0,
            ClusterCount: 3,
            OmittedEdgeCount: 0,
            ClusterLabels: ['Domain', 'chunk', 'grounding'],
            Nodes: [
                { ID: NODE_DOMAIN, Label: 'ICF Aging Standards', Category: 'Domain' },
                { ID: CHUNK_UUID, Label: 'Bylaws §4.2', Category: 'chunk' },
                { ID: GROUNDING_NON_UUID, Label: 'Query: Cohort Retention', Category: 'grounding' },
            ],
            Edges: [],
        };

        const rA = await service.CreateDiagramFromGraphSubset({
            Preview: edgelessPreview,
            SourceGraphID: ICF_GRAPH_ID,
            IsSample: false,
            Provider: provider,
        });
        expect(rA.NodeCount).toBe(3);
        expect(rA.CountMismatchNotice).toBeNull();
        const runViewsCalls = provider.RunViews.mock.calls[0]![0] as Array<{ EntityName: string; ExtraFilter?: string }>;
        const edgeQuery = runViewsCalls.find((q) => q.EntityName === 'MJ: Graph Edges');
        expect(edgeQuery?.ExtraFilter).toContain('SourceRecordID IN');
        expect(edgeQuery?.ExtraFilter).toContain('TargetRecordID IN');
        expect(edgeQuery?.ExtraFilter).toContain(GROUNDING_NON_UUID);

        // Case B: selecting two synthetic nodes with ZERO preview edges succeeds
        const twoSyntheticPreview: GraphDiagramScopePreview = {
            Scope: 'multi-selection',
            ScopeLabel: 'Selected subgraph (2 nodes)',
            Title: 'ICF Two Synthetic Nodes',
            NodeCount: 2,
            EdgeCount: 0,
            ClusterCount: 2,
            OmittedEdgeCount: 0,
            ClusterLabels: ['chunk', 'grounding'],
            Nodes: [
                { ID: CHUNK_UUID, Label: 'Bylaws §4.2', Category: 'chunk' },
                { ID: GROUNDING_NON_UUID, Label: 'Query: Cohort Retention', Category: 'grounding' },
            ],
            Edges: [],
        };
        const rB = await service.CreateDiagramFromGraphSubset({
            Preview: twoSyntheticPreview,
            SourceGraphID: ICF_GRAPH_ID,
            IsSample: false,
            Provider: provider,
        });
        expect(rB.NodeCount).toBe(2);

        // Case C: when a node is revoked between preview and create, receipt carries CountMismatchNotice and UI displays it
        const partialReceipt = await service.CreateDiagramFromGraphSubset({
            Preview: makePreview(true), // 3 nodes, 2 edges previewed; NODE_REVOKED not readable -> 1 node, 0 edges
            SourceGraphID: ICF_GRAPH_ID,
            IsSample: false,
            Provider: makeProvider({
                graphReadable: true,
                readableConceptIds: [NODE_DOMAIN, NODE_POLICY],
                readableEdges: [{ ID: EDGE_ALLOWED, SourceRecordID: NODE_DOMAIN, TargetRecordID: NODE_POLICY }],
            }),
        });
        expect(partialReceipt.NodeCount).toBe(2);
        expect(partialReceipt.RequestedNodeCount).toBe(3);
        expect(partialReceipt.CountMismatchNotice).toContain('2 of 3 previewed nodes');
        expect(partialReceipt.CountMismatchNotice).toContain('1 of 2 edges');

        // Verify SemanticGraphExplorerComponent surfaces CountMismatchNotice to the user
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            imports: [CommonModule, FormsModule, GraphViewComponent, MJButtonDirective],
            declarations: [SemanticGraphExplorerComponent, StubLoadingComponent],
            providers: [
                { provide: GraphDiagramCreationService, useValue: { CreateDiagramFromGraphSubset: vi.fn().mockResolvedValue(partialReceipt) } },
                { provide: NavigationService, useValue: { SwitchToApp: vi.fn().mockResolvedValue(true) } },
            ],
        });
        vi.spyOn(SemanticGraphExplorerComponent.prototype, 'LoadGraphCatalog').mockResolvedValue(undefined);
        const uiFixture = TestBed.createComponent(SemanticGraphExplorerComponent);
        uiFixture.componentInstance.Provider = makeProvider();
        uiFixture.componentInstance.IsLoading = false;
        uiFixture.componentInstance.LoadSampleGraphPreview();
        uiFixture.detectChanges();

        await uiFixture.componentInstance.OnSendSubgraphToDiagram(new SendToDiagramEventArgs(makePreview(true), 'ICF Mismatch'));
        uiFixture.detectChanges();
        const noticeEl = uiFixture.nativeElement.querySelector('[data-testid="semantic-graph-diagram-notice"]') as HTMLElement | null;
        expect(noticeEl).not.toBeNull();
        expect(noticeEl?.textContent).toContain('2 of 3 previewed nodes');
        uiFixture.destroy();
    });

    it('F-6: throws a retryable error containing ErrorMessage when Concepts or Edges reauthorization queries fail without creating a partial diagram', async () => {
        const createCustomTextArtifact = vi.fn().mockResolvedValue({
            Artifact: { ID: 'art-icf-after-retry', Name: 'ICF Recovered' },
            Version: { ID: 'ver-icf-after-retry', VersionNumber: 1 },
            ArtifactType: DIAGRAM_TYPE,
            CollectionLink: null,
        });

        TestBed.configureTestingModule({
            providers: [
                GraphDiagramCreationService,
                {
                    provide: LibraryCreationService,
                    useValue: {
                        LoadEnabledArtifactTypes: vi.fn().mockResolvedValue([DIAGRAM_TYPE]),
                        FindStarterArtifactType: vi.fn().mockReturnValue(DIAGRAM_TYPE),
                        CreateCustomTextArtifact: createCustomTextArtifact,
                    },
                },
            ],
        });
        const service = TestBed.inject(GraphDiagramCreationService);

        // 1. Failed MJ: Graph Edges query (e.g. DB timeout) -> fails before creating any edgeless diagram
        const edgeFailProvider = makeProvider({
            edgesQuerySuccess: false,
            edgesQueryError: 'SQL request timeout on vwGraphEdges',
        });
        await expect(
            service.CreateDiagramFromGraphSubset({
                Preview: makePreview(false),
                SourceGraphID: ICF_GRAPH_ID,
                IsSample: false,
                Provider: edgeFailProvider,
            }),
        ).rejects.toThrow(/SQL request timeout on vwGraphEdges/);
        expect(createCustomTextArtifact).not.toHaveBeenCalled();
        expect(service.IsInFlight(ICF_GRAPH_ID)).toBe(false);

        // 2. Failed MJ: Graph Concepts query -> fails before creating any partial diagram
        const conceptFailProvider = makeProvider({
            conceptsQuerySuccess: false,
            conceptsQueryError: 'Transient connection reset on vwGraphConcepts',
        });
        await expect(
            service.CreateDiagramFromGraphSubset({
                Preview: makePreview(false),
                SourceGraphID: ICF_GRAPH_ID,
                IsSample: false,
                Provider: conceptFailProvider,
            }),
        ).rejects.toThrow(/Transient connection reset on vwGraphConcepts/);
        expect(createCustomTextArtifact).not.toHaveBeenCalled();
        expect(service.IsInFlight(ICF_GRAPH_ID)).toBe(false);

        // 3. Subsequent retry with healthy provider succeeds cleanly
        const recovered = await service.CreateDiagramFromGraphSubset({
            Preview: makePreview(false),
            SourceGraphID: ICF_GRAPH_ID,
            IsSample: false,
            Provider: makeProvider(),
        });
        expect(recovered.ArtifactID).toBe('art-icf-after-retry');
        expect(createCustomTextArtifact).toHaveBeenCalledTimes(1);
    });
});
