import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { LibraryCreationService, type CreatedLibraryArtifactResult } from '@memberjunction/ng-conversations';
import { GraphViewComponent, SendToDiagramEventArgs, type GraphDiagramScopePreview } from '@memberjunction/ng-graph-view';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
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

function makeProvider(options: {
    graphReadable?: boolean;
    readableConceptIds?: string[];
    readableEdges?: Array<{ ID: string; SourceRecordID: string; TargetRecordID: string }>;
} = {}): IMetadataProvider {
    const graphReadable = options.graphReadable !== false;
    const conceptIds = options.readableConceptIds ?? [NODE_DOMAIN, NODE_POLICY];
    const edges = options.readableEdges ?? [
        { ID: EDGE_ALLOWED, SourceRecordID: NODE_DOMAIN, TargetRecordID: NODE_POLICY },
    ];
    return {
        CurrentUser: CLAIRE_USER,
        Applications: [{ ID: ICF_LIB_APP_ID, Name: 'Library', Path: 'Library' }],
        RunViews: vi.fn(async (params: Array<{ EntityName: string }>) =>
            params.map((p) => {
                if (p.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: graphReadable ? [{ ID: ICF_GRAPH_ID }] : [] };
                }
                if (p.EntityName === 'MJ: Graph Concepts') {
                    return { Success: true, Results: conceptIds.map((ID) => ({ ID })) };
                }
                if (p.EntityName === 'MJ: Graph Edges') {
                    return { Success: true, Results: edges };
                }
                return { Success: true, Results: [] };
            }),
        ),
    } as unknown as IMetadataProvider;
}

describe('Knowledge Hub GraphDiagramCreationService & SemanticGraphExplorerComponent (§5.8, PR3-S07)', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('reauthorizes source graph & nodes before invoking LibraryCreationService.CreateCustomTextArtifact, strips revoked nodes, and guards double-clicks', async () => {
        let resolveCreate!: (val: CreatedLibraryArtifactResult) => void;
        const createCustomTextArtifact = vi.fn(
            () =>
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

        const callArgs = createCustomTextArtifact.mock.calls[0][0];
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
            declarations: [SemanticGraphExplorerComponent],
            schemas: [NO_ERRORS_SCHEMA],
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
        expect(switchToApp).toHaveBeenLastCalledWith(ICF_LIB_APP_ID, undefined, {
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
});
