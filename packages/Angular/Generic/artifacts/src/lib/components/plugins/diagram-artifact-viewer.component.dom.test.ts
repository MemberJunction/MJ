import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider } from '@memberjunction/core';
import { MJArtifactVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import {
  BuildBindingKey,
  BuildDiagramScene,
  ComputeErdFieldSignatureHash,
  ComputeErdRefreshHashes,
  CreateBoundRecordHandleId,
  DIAGRAM_SCHEMA_VERSION,
  ResolveDiagramExportTheme,
  type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
  AfterAddSchemaEntitiesEventArgs,
  AfterApplySchemaRefreshEventArgs,
  DiagramStudioOperationEventArgs,
} from '@memberjunction/ng-diagram-studio';
import { DiagramStudioComponent } from '@memberjunction/ng-diagram-studio';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { DiagramArtifactViewerComponent } from './diagram-artifact-viewer.component';

afterEach(() => vi.restoreAllMocks());

function makeMockArtifactVersion(doc: DiagramDocument): MJArtifactVersionEntity {
  return {
    ID: 'ver-11111111-1111-1111-1111-111111111111',
    ArtifactID: 'art-11111111-1111-1111-1111-111111111111',
    VersionNumber: 1,
    Name: doc.Title,
    Content: JSON.stringify(doc),
  } as unknown as MJArtifactVersionEntity;
}

describe('DiagramArtifactViewerComponent (DOM)', () => {
  it('renders an Editable ERD artifact, detects schema drift, and exposes PNG/SVG/Draw.io/Mermaid/JSON exports', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

    const baselineFields = [
      { FieldID: 'f-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
      { FieldID: 'f-name', Name: 'DisplayName', Type: 'nvarchar(150)', Ordinal: 2, Nullable: false, PrimaryKey: false },
    ];
    const erdDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'erd-icf-core',
      Title: 'ICF Core Domain ERD',
      Preset: 'erd',
      Direction: 'horizontal',
      Pages: [{ ID: 'page_1', Name: 'Core', Order: 0 }],
      Layers: [{ ID: 'layer_main', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
      Groups: [],
      Annotations: [],
      Edges: [],
      Nodes: [
        {
          ID: 'n-members',
          Kind: 'table',
          Label: 'ICF: Members',
          Subtitle: 'icf',
          PageID: 'page_1',
          LayerID: 'layer_main',
          Position: { X: 40, Y: 40 },
          Size: { Width: 260, Height: 180 },
          Ports: [],
          ErdBinding: {
            EntityID: '11111111-1111-1111-1111-111111111111',
            EntityName: 'ICF: Members',
            SchemaName: 'icf',
            CapturedAt: '2026-12-29T00:00:00Z',
            FieldSignatureHash: ComputeErdFieldSignatureHash(baselineFields),
            FieldSelection: 'all',
            VisibleFieldNames: ['ID', 'DisplayName'],
            FieldOverrides: {},
            Fields: baselineFields,
          },
        },
      ],
    };

    const liveFields = [
      ...baselineFields,
      { FieldID: 'f-tier', Name: 'TierCode', Type: 'nvarchar(40)', Ordinal: 3, Nullable: true, PrimaryKey: false },
    ];
    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Claire' },
      Entities: [],
      ExecuteGQL: vi.fn().mockResolvedValue({
        ResolveDiagramErdMetadata: {
          Success: true,
          SnapshotJson: JSON.stringify({
            ComparableEntityIDs: ['11111111-1111-1111-1111-111111111111'],
            Entities: [
              {
                EntityID: '11111111-1111-1111-1111-111111111111',
                EntityName: 'ICF: Members',
                SchemaName: 'icf',
                CapturedAt: '2026-12-29T01:00:00Z',
                FieldSignatureHash: ComputeErdFieldSignatureHash(liveFields),
                Fields: liveFields,
              },
            ],
            ForeignKeys: [],
          }),
        },
      }),
    } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: makeMockArtifactVersion(erdDoc),
        Provider: mockProvider,
        readonly: false,
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    fixture.detectChanges();

    const comp = fixture.componentInstance;
    expect(comp.ParseError).toBeNull();
    expect(comp.hasDisplayContent).toBe(true);
    expect(comp.SchemaDrift?.Columns.length).toBe(1);

    const exportKeys = comp.GetExportOptions().map((o) => o.Key);
    expect(exportKeys).toEqual(['png', 'svg', 'drawio', 'mermaid', 'file']);
  });

  it('H2/H6 regression: blocks locked-layer adds, avoids cross-page FKs, rejects stale revision refresh, and supports atomic host Undo', async () => {
    const P1 = 'page_1';
    const P2 = 'page_2';
    const ORG_ID = '11111111-1111-4111-8111-111111111111';
    const PEOPLE_ID = '22222222-2222-4222-8222-222222222222';
    const orgFields = [{ FieldID: 'o-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true }];
    const peopleFields = [
      { FieldID: 'p-id', Name: 'ID', Type: 'uniqueidentifier', Ordinal: 1, Nullable: false, PrimaryKey: true },
      { FieldID: 'p-org', Name: 'OrgID', Type: 'uniqueidentifier', Ordinal: 2, Nullable: true, PrimaryKey: false },
    ];
    const erdDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'erd-h2-h6',
      Title: 'Multi-Page ERD',
      Preset: 'erd',
      Direction: 'horizontal',
      Pages: [
        { ID: P1, Name: 'Page 1', Order: 0 },
        { ID: P2, Name: 'Page 2', Order: 1 },
      ],
      Layers: [
        { ID: 'layer_p1_locked', PageID: P1, Name: 'Locked P1', Order: 0, Visible: true, Locked: true },
        { ID: 'layer_p2', PageID: P2, Name: 'P2 Main', Order: 0, Visible: true, Locked: false },
      ],
      Groups: [],
      Annotations: [],
      Edges: [],
      Nodes: [
        {
          ID: 'node_org_p2',
          Kind: 'table',
          Label: 'Organizations',
          Subtitle: 'dbo',
          PageID: P2,
          LayerID: 'layer_p2',
          Position: { X: 40, Y: 40 },
          Size: { Width: 240, Height: 140 },
          Ports: [],
          ErdBinding: {
            EntityID: ORG_ID,
            EntityName: 'Organizations',
            SchemaName: 'dbo',
            CapturedAt: '2026-12-29T00:00:00Z',
            FieldSignatureHash: ComputeErdFieldSignatureHash(orgFields),
            FieldSelection: 'all',
            VisibleFieldNames: ['ID'],
            FieldOverrides: {},
            Fields: orgFields,
          },
        },
      ],
    };

    const snapshot = {
      ComparableEntityIDs: [ORG_ID, PEOPLE_ID],
      Entities: [
        { EntityID: ORG_ID, EntityName: 'Organizations', SchemaName: 'dbo', CapturedAt: '2026-12-29T01:00:00Z', FieldSignatureHash: ComputeErdFieldSignatureHash(orgFields), Fields: orgFields },
        { EntityID: PEOPLE_ID, EntityName: 'People', SchemaName: 'dbo', CapturedAt: '2026-12-29T01:00:00Z', FieldSignatureHash: ComputeErdFieldSignatureHash(peopleFields), Fields: peopleFields },
      ],
      ForeignKeys: [
        {
          RelationshipID: 'fk_people_org',
          Name: 'OrgID',
          ChildEntityID: PEOPLE_ID,
          ParentEntityID: ORG_ID,
          Pairs: [{ ChildFieldID: 'p-org', ParentFieldID: 'o-id' }],
          Optional: true,
          Unique: false,
        },
      ],
    };

    const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: makeMockArtifactVersion(erdDoc),
        Provider: { CurrentUser: { ID: 'u-1', Name: 'Claire' }, Entities: [] } as unknown as IMetadataProvider,
        readonly: false,
      },
    });
    const comp = fixture.componentInstance;
    comp.LiveMetadataSnapshot = snapshot;

    // H2a: Locked layer refuses addition cleanly
    comp.OnAfterAddSchemaEntities(new AfterAddSchemaEntitiesEventArgs(P1, [PEOPLE_ID]));
    expect(comp.StatusError).toContain('locked');
    expect(comp.PersistedDocument.Nodes).toHaveLength(1);

    // H2b: Unlock P1 and add People -> MUST NOT create cross-page FK edge targeting node_org_p2!
    comp.PersistedDocument.Layers![0]!.Locked = false;
    comp.OnAfterAddSchemaEntities(new AfterAddSchemaEntitiesEventArgs(P1, [PEOPLE_ID]));
    expect(comp.StatusError).toBeNull();
    expect(comp.PersistedDocument.Nodes).toHaveLength(2);
    expect(comp.PersistedDocument.Edges).toHaveLength(0); // zero cross-page edges!

    // H6: Stale revision rejected visibly; valid revision succeeds and host Undo restores original state
    const addedFields = [...peopleFields, { FieldID: 'p-email', Name: 'Email', Type: 'nvarchar(100)', Ordinal: 3, Nullable: true, PrimaryKey: false }];
    const driftedSnap = {
      ...snapshot,
      Entities: [
        snapshot.Entities[0]!,
        { ...snapshot.Entities[1]!, Fields: addedFields, FieldSignatureHash: ComputeErdFieldSignatureHash(addedFields) },
      ],
    };
    comp.LiveMetadataSnapshot = driftedSnap;
    const hashes = ComputeErdRefreshHashes(comp.PersistedDocument, P1, driftedSnap, [PEOPLE_ID])!;

    comp.OnAfterApplySchemaRefresh(
      new AfterApplySchemaRefreshEventArgs({
        Kind: 'ApplyErdSchemaRefresh',
        BaseRevision: 'stale-v0',
        PageID: P1,
        EntityIDs: [PEOPLE_ID],
        ExpectedBaselineHash: hashes.ExpectedBaselineHash,
        ExpectedMetadataHash: hashes.ExpectedMetadataHash,
      }),
    );
    expect(comp.StatusError).toContain('Stale diagram revision');

    const beforeRefreshNodes = JSON.stringify(comp.PersistedDocument.Nodes);
    comp.OnAfterApplySchemaRefresh(
      new AfterApplySchemaRefreshEventArgs({
        Kind: 'ApplyErdSchemaRefresh',
        BaseRevision: comp.BaseRevision,
        PageID: P1,
        EntityIDs: [PEOPLE_ID],
        ExpectedBaselineHash: hashes.ExpectedBaselineHash,
        ExpectedMetadataHash: hashes.ExpectedMetadataHash,
      }),
    );
    expect(comp.StatusError).toBeNull();
    expect(comp.PersistedDocument.Nodes.find((n) => n.ErdBinding?.EntityID === PEOPLE_ID)?.ErdBinding?.Fields).toHaveLength(3);
    expect(comp.CanHostUndo).toBe(true);

    // H6 self-save preserves CanHostUndo when parent assigns back newly saved version with same ArtifactID & committed content!
    const committedContent = JSON.stringify(comp.PersistedDocument, null, 2);
    comp.artifactVersion = {
      ID: 'ver-22222222-2222-2222-2222-222222222222',
      ArtifactID: 'art-11111111-1111-1111-1111-111111111111',
      VersionNumber: 2,
      Name: comp.PersistedDocument.Title,
      Content: committedContent,
    } as unknown as MJArtifactVersionEntity;
    expect(comp.CanHostUndo).toBe(true);

    comp.OnHostUndoRequested();
    expect(JSON.stringify(comp.PersistedDocument.Nodes)).toBe(beforeRefreshNodes);
  });

  it('H8/H9/H10/H12/H14 regression: preserves hidden annotations on edits, pins scoped group B without blanking live cards, excludes parked annotations, inserts live bindings, and renders frozen scene envelopes', async () => {
    const recKey = BuildBindingKey('MJ_BizApps_Common: People', '11111111-1111-4111-8111-111111111111');
    const goneKey = BuildBindingKey('MJ_BizApps_Common: People', '99999999-9999-4999-8999-999999999999');
    const liveDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'live-h8-h14',
      Title: 'Dual Group Live Org',
      Direction: 'vertical',
      Pages: [{ ID: 'page_1', Name: 'Org', Order: 0 }],
      Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
      Groups: [
        {
          ID: 'grp_a',
          Kind: 'group',
          Label: 'Group A',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 20, Y: 20 },
          Size: { Width: 320, Height: 260 },
          Binding: {
            Kind: 'DynamicDataGroup',
            Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
            RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
            LayoutMode: 'org-tree',
            TemplateSpec: { TitleField: 'DisplayName' },
            RefreshMode: { Kind: 'on-open' },
          },
        },
        {
          ID: 'grp_b',
          Kind: 'group',
          Label: 'Group B',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 400, Y: 20 },
          Size: { Width: 320, Height: 260 },
          Binding: {
            Kind: 'DynamicDataGroup',
            Source: { Kind: 'RunView', EntityName: 'MJ_BizApps_Common: People' },
            RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorPersonID' },
            LayoutMode: 'org-tree',
            TemplateSpec: { TitleField: 'DisplayName' },
            RefreshMode: { Kind: 'on-open' },
          },
        },
      ],
      Nodes: [
        {
          ID: 'static_box',
          Kind: 'process',
          Label: 'Static',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 800, Y: 20 },
          Size: { Width: 160, Height: 70 },
          Ports: [],
        },
      ],
      Edges: [],
      Annotations: [
        {
          ID: 'ann_visible',
          Kind: 'sticky',
          Text: 'Keep me safe',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 800, Y: 140 },
          Size: { Width: 180, Height: 80 },
        },
        {
          ID: 'ann_parked',
          Kind: 'sticky',
          Text: 'Orphaned',
          PageID: 'page_1',
          LayerID: 'layer_1',
          Position: { X: 20, Y: 320 },
          Size: { Width: 180, Height: 80 },
          Anchor: { Kind: 'bound-record', PageID: 'page_1', OwnerID: 'grp_a', BindingKey: goneKey },
        },
      ],
    };

    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Claire' },
      Entities: [],
      ExecuteGQL: vi.fn().mockResolvedValue({
        ResolveDiagramLiveBinding: {
          Success: true,
          Status: 'ok',
          FrameJson: JSON.stringify({
            Status: 'ok',
            FlsGuardActive: true,
            ResolvedAt: '2026-12-29T12:00:00Z',
            Members: [
              {
                Key: recKey,
                Cells: { TitleField: { Kind: 'value', Text: 'Elena Rodriguez' } },
                Order: 0,
                Size: { Width: 252, Height: 158 },
              },
            ],
          }),
        },
      }),
    } as unknown as IMetadataProvider;

    const fixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: makeMockArtifactVersion(liveDoc),
        Provider: mockProvider,
        readonly: false,
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    const comp = fixture.componentInstance;

    // H10: Both groups rendered (2 live records) AND ann_parked is in ParkedDecorationIDs but NOT in RenderDocument.Annotations!
    expect(comp.LiveRecordCount).toBe(2);
    expect(comp.ParkedDecorationIDs).toContain('ann_parked');
    expect(comp.RenderDocument.Annotations?.some((a) => a.ID === 'ann_parked')).toBe(false);

    // H8: Hide annotations, move static_box -> PersistedDocument keeps BOTH annotations!
    comp.OnVisibilityChanged({ ShowZones: true, ShowManualLinks: true, ShowAnnotations: false });
    expect(comp.RenderDocument.Annotations).toHaveLength(0);
    const edited = JSON.parse(JSON.stringify(comp.RenderDocument)) as DiagramDocument;
    edited.Nodes.find((n) => n.ID === 'static_box')!.Position = { X: 860, Y: 40 };
    comp.OnStudioDocumentChanged(edited);
    expect(comp.PersistedDocument.Annotations).toHaveLength(2);
    expect(comp.PersistedDocument.Nodes.find((n) => n.ID === 'static_box')?.Position).toEqual({ X: 860, Y: 40 });

    // H9: Pin strictly Group B's occurrence -> creates handle for grp_b (NOT grp_a) AND LiveRecordCount stays 2 (never blanks!)
    comp.OnTogglePin({ PageID: 'page_1', OwnerID: 'grp_b', BindingKey: recKey });
    expect(comp.PersistedDocument.Nodes.some((n) => n.ID === CreateBoundRecordHandleId('page_1', 'grp_b', recKey))).toBe(true);
    expect(comp.PersistedDocument.Nodes.some((n) => n.ID === CreateBoundRecordHandleId('page_1', 'grp_a', recKey))).toBe(false);
    expect(comp.LiveRecordCount).toBe(2);

    // H12: Insert standalone LiveEntityRecord via controlled operation
    comp.OnStudioOperationRequested(
      new DiagramStudioOperationEventArgs({
        Kind: 'InsertLiveEntityRecord',
        PageID: 'page_1',
        LayerID: 'layer_1',
        NodeID: 'live_card_new',
        Position: { X: 820, Y: 260 },
        Label: 'Sponsor Card',
        Binding: {
          Kind: 'LiveEntityRecord',
          EntityName: 'MJ_BizApps_Common: Organizations',
          RecordID: '44444444-4444-4444-8444-444444444444',
          TemplateSpec: { TitleField: 'Name' },
          RefreshMode: { Kind: 'on-open' },
        },
      }),
    );
    expect(comp.PersistedDocument.Nodes.some((n) => n.ID === 'live_card_new' && n.Card?.Kind === 'LiveEntityRecord')).toBe(true);

    // H14: Frozen mode renders dedicated masked frozen scene, keeps HasLiveBindings=true so user can switch back to Live, and does NOT falsely claim FrozenSnapshotVerified!
    comp.OnFrozenModeChanged(true);
    expect(comp.FrozenMode).toBe(true);
    expect(comp.HasLiveBindings).toBe(true);
    expect(comp.FrozenSnapshotVerified).toBe(false);
    expect(comp.RenderDocument.Metadata?.['FrozenSceneRender']).toBe(true);
    comp.OnFrozenModeChanged(false);
    expect(comp.FrozenMode).toBe(false);

  });

  it('H14b regression: hydrates a structural frozen DiagramScene envelope via dedicated frozen renderer without crashing', async () => {
    const mockProvider = { CurrentUser: { ID: 'u-1', Name: 'Claire' }, Entities: [] } as unknown as IMetadataProvider;
    const liveDoc: DiagramDocument = {
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'live-frozen-src',
      Title: 'Frozen Source',
      Pages: [{ ID: 'page_1', Name: 'Org', Order: 0 }],
      Layers: [{ ID: 'layer_1', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
      Groups: [],
      Nodes: [{ ID: 'n1', Kind: 'card', Label: 'Secret', PageID: 'page_1', LayerID: 'layer_1', Position: { X: 40, Y: 40 }, Size: { Width: 220, Height: 120 }, Ports: [], Card: { Kind: 'LiveEntityRecord', EntityName: 'Common: People', RecordID: '11111111-1111-4111-8111-111111111111', TemplateSpec: { TitleField: 'Name' }, RefreshMode: { Kind: 'on-open' } } }],
      Edges: [],
    };
    const scene = BuildDiagramScene(liveDoc, 'page_1', ResolveDiagramExportTheme('light'), { MaskLiveCards: true, AnonymizeIds: true });
    const frozenEnvelope = {
      SceneSchema: 1,
      SourceType: 'Diagram',
      SourceArtifactID: 'art-11111111-1111-1111-1111-111111111111',
      SourceVersionID: 'ver-11111111-1111-1111-1111-111111111111',
      PageID: 'page_1',
      Scene: scene,
    };
    const frozenFixture = renderComponentFixture(DiagramArtifactViewerComponent, {
      imports: [CommonModule, DiagramStudioComponent],
      declarations: [DiagramArtifactViewerComponent],
      inputs: {
        artifactVersion: {
          ID: 'ver-frozen',
          ArtifactID: 'art-11111111-1111-1111-1111-111111111111',
          VersionNumber: 2,
          Name: 'Frozen Snapshot',
          Content: JSON.stringify(frozenEnvelope),
        } as unknown as MJArtifactVersionEntity,
        Provider: mockProvider,
        readonly: true,
      },
    });
    expect(frozenFixture.componentInstance.ParseError).toBeNull();
    expect(frozenFixture.componentInstance.FrozenMode).toBe(true);
    expect(frozenFixture.componentInstance.FrozenSnapshotVerified).toBe(true);
  });
});
