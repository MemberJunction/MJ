import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  OnDestroy,
  OnInit,
} from '@angular/core';
import { CompositeKey, DataSnapshot, IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { MJArtifactVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { IndexByUUID, NormalizeUUID, RegisterClass, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import {
  ApplyErdSchemaRefreshToDocument,
  ApplyRenderCanvasDeltaToPersistedDocument,
  BuildBindingKey,
  BuildDiagramDocumentFromFrozenScene,
  BuildDiagramScene,
  BuildErdNodePorts,
  BuildLiveScopeKey,
  BuildProjectedLiveDiagramDocument,
  BuildSchemaEdgeFromForeignKey,
  CloneDiagramValue,
  ComputeErdFieldSignatureHash,
  ComputeIncrementalErdLayout,
  CreateBoundRecordHandleId,
  CreateDiagramId,
  DIAGRAM_SCHEMA_VERSION,
  DiagramIdsEqual,
  DiffErdSchemaDrift,
  ExportDiagramToDrawio,
  ExportDiagramToMermaid,
  ExportDiagramToSvg,
  ExportErdDiagramToMermaid,
  IsFrozenDiagramSceneEnvelope,
  ParseBindingKey,
  ResolveDiagramExportTheme,
  SnapBoundRecordToAutoLayout,
  UpgradeLegacyDiagramDocument,
  ValidateDiagramDocument,
  type BindingKey,
  type DiagramBadge,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramGroup,
  type DiagramNode,
  type DisplayCell,
  type DynamicDataGroupBinding,
  type ErdEntityBinding,
  type ErdFieldDescriptor,
  type ErdForeignKey,
  type ErdLiveEntity,
  type ErdMetadataSnapshot,
  type ErdPageDrift,
  type LiveDiagramBinding,
  type LiveEntityRecordBinding,
  type LiveFrame,
  type LiveProjectionScopeInput,
  type LiveProjectionVisibilityOptions,
  type ProjectedLiveNodeIdentity,
  type ProjectedMember,
} from '@memberjunction/diagram-core';
import { ExportDiagramPng } from '@memberjunction/diagram-core/dom';
import type {
  AfterAddSchemaEntitiesEventArgs,
  AfterApplySchemaRefreshEventArgs,
  AfterExportDiagramEventArgs,
  DiagramStudioExportFormat,
  DiagramStudioLiveRecordPreview,
  DiagramStudioOperationEventArgs,
  DiagramStudioRecordNavigationEventArgs,
  DiagramStudioSchemaGroup,
  DiagramStudioScopedRecordTarget,
  DiagramStudioVisibilityState,
} from '@memberjunction/ng-diagram-studio';
import {
  ArtifactExportOption,
  BaseArtifactViewerPluginComponent,
  FILE_EXPORT_KEY,
} from '../base-artifact-viewer.component';

interface GraphQLExecutableProvider {
  ExecuteGQL(query: string, variables?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface ResolveErdMetadataGqlResponse {
  ResolveDiagramErdMetadata?: {
    Success: boolean;
    SnapshotJson?: string;
    ErrorMessage?: string;
  };
}

interface ResolveLiveBindingGqlResponse {
  ResolveDiagramLiveBinding?: {
    Success: boolean;
    Status: string;
    FrameJson?: string;
    ErrorMessage?: string;
  };
}

interface ServerLiveResolutionDto {
  Status: 'ok' | 'restricted' | 'error';
  Members: ProjectedMember[];
  FlsGuardActive: boolean;
  ResolvedAt: string;
  ErrorMessage?: string;
}

interface RevisionSnapshot {
  Document: DiagramDocument;
  Revision: string;
}

const RESOLVE_ERD_METADATA_GQL = `
  query ResolveDiagramErdMetadata($entityIds: [String!]) {
    ResolveDiagramErdMetadata(EntityIDs: $entityIds) {
      Success
      SnapshotJson
      ErrorMessage
    }
  }
`;

const RESOLVE_LIVE_BINDING_GQL = `
  query ResolveDiagramLiveBinding($bindingJson: String!, $artifactId: String) {
    ResolveDiagramLiveBinding(BindingJson: $bindingJson, ArtifactID: $artifactId) {
      Success
      Status
      FrameJson
      ErrorMessage
    }
  }
`;

const DEFAULT_ERD_CARD_WIDTH_PX = 264; // default ERD entity card width matching schema column typography
const DEFAULT_ERD_CARD_HEIGHT_PX = 220; // default ERD entity card height for up to 10 visible columns
const INCREMENTAL_ERD_CLEARANCE_PX = 24; // minimum gap between incrementally placed ERD cards
const INCREMENTAL_ERD_MAX_RINGS = 12; // spiral search rings before reporting no-space on dense canvases
const MAX_HOST_UNDO_HISTORY = 50; // caps in-memory revision snapshots per viewer instance

/**
 * L3A Artifact Viewer plugin for MemberJunction Diagram artifacts
 * (`application/vnd.mj.diagram+json`, `SchemaVersion = 2`).
 *
 * Bridges `<mj-diagram-studio>` (L2A) with MJ GraphQL live-data & schema resolvers,
 * strict viewer-scoped FLS/RLS projection, shared L0 transient live projection,
 * host-managed atomic undo/redo transactions, dedicated frozen-scene rendering,
 * multi-format exports (PNG/SVG/Draw.io/Mermaid/JSON), and record drill-down events.
 */
@RegisterClass(BaseArtifactViewerPluginComponent, 'DiagramArtifactViewerPlugin')
@Component({
  standalone: false,
  selector: 'mj-diagram-artifact-viewer',
  templateUrl: './diagram-artifact-viewer.component.html',
  styleUrls: ['./diagram-artifact-viewer.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiagramArtifactViewerComponent
  extends BaseArtifactViewerPluginComponent
  implements OnInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);
  private destroyed = false;
  private loadSequence = 0;
  private revisionCounter = 1;
  private lastCommittedContent: string | null = null;
  private lastHydratedArtifactId: string | null = null;
  private latestGroupMembersByScopeKey = new Map<string, { PageID: string; OwnerID: string; Members: readonly ProjectedMember[] }>();
  private latestSingleMembersByNodeId = new Map<string, ProjectedMember>();
  private latestProjectedIdentityByRenderNodeId = new Map<string, ProjectedLiveNodeIdentity>();
  private previousFramesByScopeKey = new Map<string, LiveFrame>();
  private undoStack: RevisionSnapshot[] = [];
  private redoStack: RevisionSnapshot[] = [];
  private driftDismissedSignature: string | null = null;
  private layerVisibility: LiveProjectionVisibilityOptions = {
    ShowZones: true,
    ShowManualLinks: true,
    ShowAnnotations: true,
  };

  public override OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  public override openEntityRecord = this.OpenEntityRecord;

  public PersistedDocument: DiagramDocument = createEmptyDiagramDocument();
  public RenderDocument: DiagramDocument = createEmptyDiagramDocument();
  public ParseError: string | null = null;
  public StatusError: string | null = null;

  public AuthorizedSchemas: DiagramStudioSchemaGroup[] = [];
  public LiveMetadataSnapshot: ErdMetadataSnapshot | null = null;
  public SchemaDrift: ErdPageDrift | null = null;
  public BaseRevision = 'v1';

  public FlsGuardActive = false;
  public FrozenMode = false;
  public FrozenSnapshotVerified = false;
  public LiveRecordCount = 0;
  public LastSyncedLabel = '';
  public InspectedRecord: DiagramStudioLiveRecordPreview | null = null;
  public ParkedDecorationIDs: string[] = [];
  public ViewerLabel = '';

  public get EffectiveReadOnly(): boolean {
    return this.readonly || this.IsHistoricalVersion || this.isGuestSnapshotMode || this.FrozenMode;
  }

  public get HasLiveBindings(): boolean {
    return collectDocumentLiveBindings(this.PersistedDocument).length > 0;
  }

  public get CanHostUndo(): boolean {
    return !this.EffectiveReadOnly && this.undoStack.length > 0;
  }

  public get CanHostRedo(): boolean {
    return !this.EffectiveReadOnly && this.redoStack.length > 0;
  }

  public override get SupportsInlineEdit(): boolean {
    return true;
  }

  public get HasDisplayContent(): boolean {
    return !this.ParseError && Boolean(this.artifactVersion?.Content);
  }

  public override get hasDisplayContent(): boolean {
    return this.HasDisplayContent;
  }

  public get hasContent(): boolean {
    return Boolean(this.artifactVersion?.Content);
  }

  public ngOnInit(): void {
    this.ViewerLabel = this.ProviderToUse?.CurrentUser?.Name ?? '';
    this.hydrateFromArtifactVersion();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
  }

  public override GetCurrentStateSnapshot(): DataSnapshot {
    const snap = new DataSnapshot();
    snap.title = this.PersistedDocument.Title || this.getDisplayName();
    snap.interpretation =
      this.PersistedDocument.Preset === 'erd'
        ? `Editable ERD diagram with ${this.PersistedDocument.Nodes.length} entities and ${this.PersistedDocument.Edges.length} relationships.`
        : `Diagram with ${this.RenderDocument.Nodes.length} nodes, ${this.RenderDocument.Edges.length} connectors, and ${this.LiveRecordCount} live bound records.`;
    snap.custom = {
      schemaVersion: this.PersistedDocument.SchemaVersion,
      preset: this.PersistedDocument.Preset ?? 'diagram',
      nodeCount: this.RenderDocument.Nodes.length,
      edgeCount: this.RenderDocument.Edges.length,
      liveRecordCount: this.LiveRecordCount,
      flsGuardActive: this.FlsGuardActive,
      frozenMode: this.FrozenMode,
      frozenSnapshotVerified: this.FrozenSnapshotVerified,
      schemaDriftCount: countPageDriftItems(this.SchemaDrift),
    };
    return snap;
  }

  public override GetExportOptions(): ArtifactExportOption[] {
    return [
      { Key: 'png', Label: 'PNG Image (@2x)', Icon: 'fa-regular fa-image' },
      { Key: 'svg', Label: 'SVG Vector (.svg)', Icon: 'fa-solid fa-vector-square' },
      { Key: 'drawio', Label: 'Draw.io (.drawio)', Icon: 'fa-solid fa-diagram-project' },
      { Key: 'mermaid', Label: 'Mermaid Source (.mmd)', Icon: 'fa-solid fa-code' },
      { Key: FILE_EXPORT_KEY, Label: 'Diagram JSON (v2)', Icon: 'fa-solid fa-file-code' },
    ];
  }

  public override async RunExport(optionKey: string): Promise<void> {
    if (optionKey === FILE_EXPORT_KEY) {
      await this.executeExport('json');
      return;
    }
    if (optionKey === 'png' || optionKey === 'svg' || optionKey === 'drawio' || optionKey === 'mermaid') {
      await this.executeExport(optionKey);
    }
  }

  protected override onArtifactVersionChanged(
    _previous: MJArtifactVersionEntity | undefined,
    current: MJArtifactVersionEntity,
    _isFirstChange: boolean,
  ): void {
    // H6: When the host panel assigns back the saved version we just emitted via ContentCommitted,
    // preserve undo/redo stacks instead of clearing history!
    const sameArtifact =
      Boolean(this.lastHydratedArtifactId) &&
      Boolean(current?.ArtifactID) &&
      UUIDsEqual(this.lastHydratedArtifactId!, current.ArtifactID);
    const incomingContent = current?.Content ?? '';
    if (sameArtifact && this.lastCommittedContent !== null && incomingContent === this.lastCommittedContent) {
      this.BaseRevision = `v${current.VersionNumber ?? this.revisionCounter}`;
      this.lastCommittedContent = null;
      this.cdr.markForCheck();
      return;
    }
    this.hydrateFromArtifactVersion();
  }

  /**
   * Adds selected authorized ERD entities strictly onto an unlocked layer of the active page,
   * scoping deduplication and FK wiring strictly to that page and validating before commit (H2).
   */
  public OnAfterAddSchemaEntities(args: AfterAddSchemaEntitiesEventArgs): void {
    if (this.EffectiveReadOnly || !this.LiveMetadataSnapshot) return;
    this.StatusError = null;

    const activePageId = args.PageID || this.getActivePageId();
    const unlockedLayerId = this.resolveUnlockedLayerId(activePageId);
    if (!unlockedLayerId) {
      this.StatusError = 'Cannot add entities: all layers on this page are locked.';
      this.cdr.markForCheck();
      return;
    }

    const pageNodes = this.PersistedDocument.Nodes.filter(
      (n) => Boolean(n.ErdBinding) && isNodeOnPage(n.PageID, activePageId),
    );
    const existingPageEntityIds = new UUIDSet(pageNodes.map((n) => n.ErdBinding!.EntityID));

    const additions: Array<{ Binding: ErdEntityBinding; Size: { Width: number; Height: number } }> = [];
    const nowIso = new Date().toISOString();

    const liveEntitiesById = IndexByUUID(this.LiveMetadataSnapshot.Entities, (e) => e.EntityID);
    for (const reqId of args.EntityIDs) {
      if (existingPageEntityIds.Has(reqId)) continue;
      const liveEntity = liveEntitiesById.Get(reqId);
      if (!liveEntity) continue;
      const visibleFields = liveEntity.Fields.slice(0, 10).map((f) => f.Name);
      const binding: ErdEntityBinding = {
        EntityID: liveEntity.EntityID,
        EntityName: liveEntity.EntityName,
        SchemaName: liveEntity.SchemaName,
        CapturedAt: nowIso,
        FieldSignatureHash: liveEntity.FieldSignatureHash,
        FieldSelection: 'all',
        VisibleFieldNames: visibleFields,
        FieldOverrides: {},
        Fields: [...liveEntity.Fields],
      };
      const height = Math.max(DEFAULT_ERD_CARD_HEIGHT_PX, 58 + Math.min(liveEntity.Fields.length, 10) * 20);
      additions.push({ Binding: binding, Size: { Width: DEFAULT_ERD_CARD_WIDTH_PX, Height: height } });
    }

    if (additions.length === 0) return;

    const layoutResult = ComputeIncrementalErdLayout(
      this.PersistedDocument,
      { PageID: activePageId, LayerID: unlockedLayerId },
      additions,
      this.LiveMetadataSnapshot.ForeignKeys,
      INCREMENTAL_ERD_CLEARANCE_PX,
      INCREMENTAL_ERD_MAX_RINGS,
    );
    if (layoutResult.Kind !== 'placed') {
      this.StatusError = `Not enough canvas space to place entity "${layoutResult.EntityID}".`;
      this.cdr.markForCheck();
      return;
    }

    const placementByEntityId = new Map(layoutResult.Cards.map((c) => [NormalizeUUID(c.EntityID), c]));
    const updatedGroups: DiagramGroup[] = [...this.PersistedDocument.Groups];
    const existingGroupIds = new Set(updatedGroups.map((g) => g.ID));
    for (const newZone of layoutResult.NewZones) {
      if (existingGroupIds.has(newZone.ID)) continue;
      existingGroupIds.add(newZone.ID);
      updatedGroups.push({
        ID: newZone.ID,
        Kind: 'group',
        Label: newZone.SchemaName,
        Subtitle: newZone.SchemaName,
        SchemaName: newZone.SchemaName,
        PageID: activePageId,
        LayerID: unlockedLayerId,
        Position: newZone.Position,
        Size: newZone.Size,
      });
    }

    // Scope endpoint lookup strictly to activePageId so FKs NEVER bridge across pages (H2)
    const pageNodeByEntity = new Map<string, DiagramNode>();
    for (const node of pageNodes) {
      if (node.ErdBinding?.EntityID) {
        pageNodeByEntity.set(NormalizeUUID(node.ErdBinding.EntityID), node);
      }
    }

    const addedNodes: DiagramNode[] = [];
    for (const item of additions) {
      const normId = NormalizeUUID(item.Binding.EntityID);
      const placement = placementByEntityId.get(normId);
      const pos = placement?.Position ?? { X: 80, Y: 80 };
      const node: DiagramNode = {
        ID: CreateDiagramId('erd_node'),
        Kind: 'table',
        Label: item.Binding.EntityName,
        Subtitle: item.Binding.SchemaName,
        PageID: activePageId,
        LayerID: unlockedLayerId,
        GroupID: placement?.GroupID,
        Position: pos,
        Size: item.Size,
        Ports: BuildErdNodePorts(item.Binding, item.Size.Height),
        ErdBinding: item.Binding,
      };
      pageNodeByEntity.set(normId, node);
      addedNodes.push(node);
    }

    const existingEdgeIds = new Set(this.PersistedDocument.Edges.map((e) => e.ID));
    const addedEdges: DiagramEdge[] = [];
    for (const fk of this.LiveMetadataSnapshot.ForeignKeys) {
      const childNode = pageNodeByEntity.get(NormalizeUUID(fk.ChildEntityID));
      const parentNode = pageNodeByEntity.get(NormalizeUUID(fk.ParentEntityID));
      if (!childNode || !parentNode) continue;
      const edge = BuildSchemaEdgeFromForeignKey(fk, parentNode, childNode, activePageId, unlockedLayerId);
      if (!existingEdgeIds.has(edge.ID)) {
        existingEdgeIds.add(edge.ID);
        addedEdges.push(edge);
      }
    }

    const nextDoc: DiagramDocument = {
      ...this.PersistedDocument,
      Groups: updatedGroups,
      Nodes: [...this.PersistedDocument.Nodes, ...addedNodes],
      Edges: [...this.PersistedDocument.Edges, ...addedEdges],
    };

    const validationErrors = ValidateDiagramDocument(nextDoc).filter((i) => i.Severity === 'error');
    if (validationErrors.length > 0) {
      this.StatusError = validationErrors.map((e) => e.Message).join('; ');
      this.cdr.markForCheck();
      return;
    }

    this.commitDocumentChange(nextDoc, true);
    this.recomputeSchemaDrift();
  }

  /**
   * Executes schema refresh against the locked current revision, surfaces rejections visibly,
   * and registers the inverse document as one atomic host undo transaction (H4, H6).
   */
  public OnAfterApplySchemaRefresh(args: AfterApplySchemaRefreshEventArgs): void {
    if (this.EffectiveReadOnly || !this.LiveMetadataSnapshot) return;
    this.StatusError = null;

    const outcome = ApplyErdSchemaRefreshToDocument(
      this.PersistedDocument,
      args.Operation,
      this.LiveMetadataSnapshot,
      { CurrentRevision: this.BaseRevision },
    );
    if (!outcome.Success) {
      this.StatusError = outcome.ErrorMessage ?? 'Schema refresh was rejected. Re-preview drift and retry.';
      this.cdr.markForCheck();
      return;
    }
    if (!outcome.Changed) return;

    this.driftDismissedSignature = null;
    this.pushUndoSnapshot(outcome.InverseDocument, this.BaseRevision);
    this.commitDocumentChange(outcome.Document, false);
    this.recomputeSchemaDrift();
  }

  /** Handles controlled creation operations (InsertLiveEntityRecord, InsertDynamicDataGroup) from Studio (H12). */
  public OnStudioOperationRequested(args: DiagramStudioOperationEventArgs): void {
    if (this.EffectiveReadOnly) return;
    this.StatusError = null;
    const op = args.Operation;

    if (op.Kind === 'InsertLiveEntityRecord') {
      const unlockedLayerId = this.resolveUnlockedLayerId(op.PageID);
      if (!unlockedLayerId) {
        this.StatusError = 'Cannot add live card: all layers on this page are locked.';
        this.cdr.markForCheck();
        return;
      }
      const nextDoc: DiagramDocument = {
        ...this.PersistedDocument,
        Nodes: [
          ...this.PersistedDocument.Nodes,
          {
            ID: op.NodeID,
            Kind: 'card',
            Type: 'LiveEntity',
            Label: op.Label,
            Subtitle: op.Subtitle,
            PageID: op.PageID,
            LayerID: unlockedLayerId,
            Position: { X: op.Position.X, Y: op.Position.Y },
            Size: op.Size ? { Width: op.Size.Width, Height: op.Size.Height } : { Width: 252, Height: 158 },
            Ports: [
              { ID: 'top', Direction: 'both', Side: 'top', OffsetRatio: 0.5 },
              { ID: 'right', Direction: 'both', Side: 'right', OffsetRatio: 0.5 },
              { ID: 'bottom', Direction: 'both', Side: 'bottom', OffsetRatio: 0.5 },
              { ID: 'left', Direction: 'both', Side: 'left', OffsetRatio: 0.5 },
            ],
            LayoutPin: 'user',
            Card: op.Binding,
          },
        ],
      };
      const errs = ValidateDiagramDocument(nextDoc).filter((i) => i.Severity === 'error');
      if (errs.length > 0) {
        this.StatusError = errs.map((e) => e.Message).join('; ');
        this.cdr.markForCheck();
        return;
      }
      this.commitDocumentChange(nextDoc, true);
      void this.RefreshLiveBindings();
      return;
    }

    if (op.Kind === 'InsertDynamicDataGroup') {
      const unlockedLayerId = this.resolveUnlockedLayerId(op.PageID);
      if (!unlockedLayerId) {
        this.StatusError = 'Cannot add live group: all layers on this page are locked.';
        this.cdr.markForCheck();
        return;
      }
      const nextDoc: DiagramDocument = {
        ...this.PersistedDocument,
        Groups: [
          ...this.PersistedDocument.Groups,
          {
            ID: op.GroupID,
            Kind: 'group',
            Label: op.Label,
            Subtitle: op.Subtitle,
            PageID: op.PageID,
            LayerID: unlockedLayerId,
            Position: { X: op.Position.X, Y: op.Position.Y },
            Size: { Width: op.Size.Width, Height: op.Size.Height },
            Binding: op.Binding,
          },
        ],
      };
      const errs = ValidateDiagramDocument(nextDoc).filter((i) => i.Severity === 'error');
      if (errs.length > 0) {
        this.StatusError = errs.map((e) => e.Message).join('; ');
        this.cdr.markForCheck();
        return;
      }
      this.commitDocumentChange(nextDoc, true);
      void this.RefreshLiveBindings();
    }
  }

  public OnAfterExportDiagram(args: AfterExportDiagramEventArgs): void {
    void this.executeExport(args.Format);
  }

  /**
   * Merges ordinary canvas edits onto PersistedDocument without destroying hidden layers,
   * parked annotations, or standalone live bindings (H8).
   */
  public OnStudioDocumentChanged(editedRenderDoc: DiagramDocument): void {
    if (this.EffectiveReadOnly) return;
    const merged = ApplyRenderCanvasDeltaToPersistedDocument(
      this.PersistedDocument,
      editedRenderDoc,
      this.latestProjectedIdentityByRenderNodeId,
      this.layerVisibility,
    );
    this.commitDocumentChange(merged, true);
  }

  public OnVisibilityChanged(visibility: DiagramStudioVisibilityState): void {
    this.layerVisibility = {
      ShowZones: visibility.ShowZones,
      ShowManualLinks: visibility.ShowManualLinks,
      ShowAnnotations: visibility.ShowAnnotations,
    };
    this.rebuildRenderProjection();
  }

  public OnHostUndoRequested(): void {
    if (!this.CanHostUndo) return;
    const prev = this.undoStack.pop()!;
    this.redoStack.push({ Document: CloneDiagramValue(this.PersistedDocument), Revision: this.BaseRevision });
    this.PersistedDocument = prev.Document;
    this.BaseRevision = prev.Revision;
    this.rebuildRenderProjection();
    const serialized = JSON.stringify(this.PersistedDocument, null, 2);
    this.lastCommittedContent = serialized;
    this.ContentCommitted.emit(serialized);
    this.recomputeSchemaDrift();
    this.cdr.markForCheck();
  }

  public OnHostRedoRequested(): void {
    if (!this.CanHostRedo) return;
    const nextSnap = this.redoStack.pop()!;
    this.undoStack.push({ Document: CloneDiagramValue(this.PersistedDocument), Revision: this.BaseRevision });
    this.PersistedDocument = nextSnap.Document;
    this.BaseRevision = nextSnap.Revision;
    this.rebuildRenderProjection();
    const serialized = JSON.stringify(this.PersistedDocument, null, 2);
    this.lastCommittedContent = serialized;
    this.ContentCommitted.emit(serialized);
    this.recomputeSchemaDrift();
    this.cdr.markForCheck();
  }

  /** Maps activated render node via scoped `(PageID, OwnerID, BindingKey)` identity (H9). */
  public OnElementActivated(evt: { Kind: 'node' | 'edge' | 'group'; ElementID: string }): void {
    if (evt.Kind !== 'node') return;
    const clicked = this.RenderDocument.Nodes.find((n) => UUIDsEqual(n.ID, evt.ElementID));
    if (!clicked) return;

    const scopedIdentity = this.latestProjectedIdentityByRenderNodeId.get(evt.ElementID);
    const bindingKey = scopedIdentity?.BindingKey ?? extractBindingKeyFromNode(clicked);
    if (!bindingKey) {
      this.InspectedRecord = null;
      this.cdr.markForCheck();
      return;
    }

    const parsed = ParseBindingKey(bindingKey);
    if (!parsed) return;
    const pageId = scopedIdentity?.PageID ?? clicked.PageID ?? this.getActivePageId();
    const ownerId = scopedIdentity?.OwnerID ?? clicked.GroupID ?? clicked.ID;

    const handle = this.PersistedDocument.Nodes.find(
      (n) =>
        n.BoundRecordHandle &&
        DiagramIdsEqual(n.BoundRecordHandle.PageID, pageId) &&
        DiagramIdsEqual(n.BoundRecordHandle.OwnerID, ownerId) &&
        n.BoundRecordHandle.BindingKey === bindingKey,
    );
    const zone = clicked.GroupID
      ? this.RenderDocument.Groups.find((g) => UUIDsEqual(g.ID, clicked.GroupID))?.Label
      : undefined;
    const manualLinks = this.RenderDocument.Edges
      .filter(
        (e) =>
          (UUIDsEqual(e.SourceNodeID, clicked.ID) || UUIDsEqual(e.TargetNodeID, clicked.ID)) &&
          (e.LineStyle === 'dashed' || e.LineStyle === 'dotted'),
      )
      .map((e) => e.Label || 'Informal link');

    this.InspectedRecord = {
      PageID: pageId,
      OwnerID: ownerId,
      EntityName: parsed.EntityName,
      RecordID: parsed.RecordID,
      BindingKey: bindingKey,
      Title: clicked.Label || parsed.EntityName,
      Subtitle: clicked.Subtitle,
      Cells: scopedIdentity?.Member.Cells ?? {},
      Pinned: handle?.LayoutPin === 'user' || clicked.LayoutPin === 'user',
      ZoneName: zone,
      ManualLinks: manualLinks,
    };
    this.cdr.markForCheck();
  }

  public OnRecordNavigationRequested(args: DiagramStudioRecordNavigationEventArgs): void {
    const entityInfo = this.ProviderToUse?.EntityByName(args.EntityName);
    const key =
      entityInfo
        ? CompositeKey.FromURLSegment(entityInfo, args.RecordID)
        : CompositeKey.FromID(args.RecordID); // first-pk-ok: BindingKey RecordID is single-column by design
    this.OpenEntityRecord.emit({
      entityName: args.EntityName,
      compositeKey: key,
    });
  }

  /**
   * Switches between Live projection and dedicated Frozen Scene rendering (H14).
   * Never mislabels a local preview as a verified signed snapshot.
   */
  public OnFrozenModeChanged(frozen: boolean): void {
    if (this.FrozenSnapshotVerified && !frozen) {
      // Loaded artifact IS an immutable frozen snapshot envelope; cannot switch to live
      return;
    }
    this.FrozenMode = frozen;
    if (frozen) {
      this.FrozenSnapshotVerified = false;
      this.renderFrozenScenePreview();
    } else {
      this.rebuildRenderProjection();
      void this.RefreshLiveBindings();
    }
    this.cdr.markForCheck();
  }

  public OnDismissDrift(): void {
    if (this.SchemaDrift) {
      this.driftDismissedSignature = `${this.SchemaDrift.PageID}:${countPageDriftItems(this.SchemaDrift)}`;
    }
    this.SchemaDrift = null;
    this.cdr.markForCheck();
  }

  public OnClosePreview(): void {
    this.InspectedRecord = null;
    this.cdr.markForCheck();
  }

  /** Pins/unpins strictly the targeted `(PageID, OwnerID, BindingKey)` occurrence and rebuilds live projection (H9). */
  public OnTogglePin(target: DiagramStudioScopedRecordTarget): void {
    if (this.EffectiveReadOnly) return;
    const { PageID: pageId, OwnerID: ownerId, BindingKey: bindingKey } = target;
    const activeLayerId = this.resolveUnlockedLayerId(pageId) ?? this.getActiveLayerId();

    let renderedNode: DiagramNode | undefined;
    for (const [renderId, ident] of this.latestProjectedIdentityByRenderNodeId.entries()) {
      if (
        DiagramIdsEqual(ident.PageID, pageId) &&
        DiagramIdsEqual(ident.OwnerID, ownerId) &&
        ident.BindingKey === bindingKey
      ) {
        renderedNode = this.RenderDocument.Nodes.find((n) => DiagramIdsEqual(n.ID, renderId));
        break;
      }
    }

    const existingIdx = this.PersistedDocument.Nodes.findIndex(
      (n) =>
        n.BoundRecordHandle &&
        DiagramIdsEqual(n.BoundRecordHandle.PageID, pageId) &&
        DiagramIdsEqual(n.BoundRecordHandle.OwnerID, ownerId) &&
        n.BoundRecordHandle.BindingKey === bindingKey,
    );

    const nextNodes = [...this.PersistedDocument.Nodes];
    let nowPinned = true;
    if (existingIdx >= 0) {
      const existing = nextNodes[existingIdx]!;
      nowPinned = existing.LayoutPin !== 'user';
      nextNodes[existingIdx] = {
        ...existing,
        Position: renderedNode ? { ...renderedNode.Position } : existing.Position,
        LayoutPin: nowPinned ? 'user' : 'auto',
      };
    } else if (renderedNode) {
      nextNodes.push({
        ID: CreateBoundRecordHandleId(pageId, ownerId, bindingKey),
        Kind: 'card',
        Label: renderedNode.Label,
        PageID: renderedNode.PageID ?? pageId,
        LayerID: renderedNode.LayerID ?? activeLayerId,
        Position: { ...renderedNode.Position },
        Size: { ...renderedNode.Size },
        Ports: [],
        LayoutPin: 'user',
        BoundRecordHandle: {
          PageID: pageId,
          OwnerID: ownerId,
          BindingKey: bindingKey,
        },
      });
    }

    this.commitDocumentChange(
      {
        ...this.PersistedDocument,
        Nodes: nextNodes,
      },
      true,
    );

    if (
      this.InspectedRecord &&
      DiagramIdsEqual(this.InspectedRecord.PageID, pageId) &&
      DiagramIdsEqual(this.InspectedRecord.OwnerID, ownerId) &&
      this.InspectedRecord.BindingKey === bindingKey
    ) {
      this.InspectedRecord = {
        ...this.InspectedRecord,
        Pinned: nowPinned,
      };
    }
    this.cdr.markForCheck();
  }

  /** Releases pin strictly for `(PageID, OwnerID, BindingKey)` and rebuilds live projection (H9). */
  public OnSnapToParent(target: DiagramStudioScopedRecordTarget): void {
    if (this.EffectiveReadOnly) return;
    const result = SnapBoundRecordToAutoLayout(
      this.PersistedDocument,
      target.PageID,
      target.OwnerID,
      target.BindingKey,
    );
    if (result.Changed) {
      this.commitDocumentChange(result.Document, true);
      if (
        this.InspectedRecord &&
        DiagramIdsEqual(this.InspectedRecord.PageID, target.PageID) &&
        DiagramIdsEqual(this.InspectedRecord.OwnerID, target.OwnerID) &&
        this.InspectedRecord.BindingKey === target.BindingKey
      ) {
        this.InspectedRecord = { ...this.InspectedRecord, Pinned: false };
      }
      this.cdr.markForCheck();
    }
  }

  /** Re-resolves every live binding through MJServer GraphQL under the current viewer's RLS + FLS. */
  public async RefreshLiveBindings(): Promise<void> {
    if (this.FrozenMode) return;
    const bindings = collectDocumentLiveBindings(this.PersistedDocument);
    if (bindings.length === 0) return;

    const seq = ++this.loadSequence;
    const artifactId = this.artifactVersion?.ArtifactID ?? undefined;
    const defaultPageId = this.getActivePageId();
    let anyFlsGuard = false;

    const groupMap = new Map<string, { PageID: string; OwnerID: string; Members: readonly ProjectedMember[] }>();
    const singleMap = new Map<string, ProjectedMember>();

    for (const entry of bindings) {
      const dto = await this.fetchLiveBindingFromServer(entry.Binding, artifactId);
      if (this.destroyed || seq !== this.loadSequence) return;
      if (!dto) continue;

      if (dto.FlsGuardActive) anyFlsGuard = true;
      if (entry.Kind === 'group' && entry.Group) {
        const pageId = entry.Group.PageID ?? defaultPageId;
        const scopeKey = BuildLiveScopeKey(pageId, entry.OwnerID);
        groupMap.set(scopeKey, {
          PageID: pageId,
          OwnerID: entry.OwnerID,
          Members: dto.Members,
        });
      } else if (entry.Kind === 'node' && entry.Node && dto.Members[0]) {
        singleMap.set(entry.Node.ID, dto.Members[0]);
      }
    }

    this.latestGroupMembersByScopeKey = groupMap;
    this.latestSingleMembersByNodeId = singleMap;
    this.FlsGuardActive = anyFlsGuard;
    this.LastSyncedLabel = formatTimeShort(new Date());
    this.rebuildRenderProjection();
  }

  private rebuildRenderProjection(): void {
    if (this.FrozenMode) {
      if (!this.FrozenSnapshotVerified) {
        this.renderFrozenScenePreview();
      }
      return;
    }

    const groupScopes: LiveProjectionScopeInput[] = [];
    for (const [scopeKey, entry] of this.latestGroupMembersByScopeKey.entries()) {
      groupScopes.push({
        PageID: entry.PageID,
        OwnerID: entry.OwnerID,
        Members: entry.Members,
        PreviousFrame: this.previousFramesByScopeKey.get(scopeKey),
      });
    }

    const proj = BuildProjectedLiveDiagramDocument(this.PersistedDocument, {
      GroupScopes: groupScopes,
      SingleRecordMembersByNodeId: this.latestSingleMembersByNodeId,
      Visibility: this.layerVisibility,
    });

    for (const [scopeKey, rec] of proj.ReconciliationsByScopeKey.entries()) {
      this.previousFramesByScopeKey.set(scopeKey, rec.Frame);
    }

    this.RenderDocument = proj.RenderDocument;
    this.ParkedDecorationIDs = [...proj.ParkedDecorationIDs];
    this.latestProjectedIdentityByRenderNodeId = new Map(proj.ProjectedNodeIdentityByRenderNodeId);
    this.LiveRecordCount = proj.LiveRecordCount;
    this.cdr.markForCheck();
  }

  private renderFrozenScenePreview(): void {
    const pageId = this.getActivePageId();
    const scene = BuildDiagramScene(this.PersistedDocument, pageId, ResolveDiagramExportTheme('light'), {
      MaskLiveCards: true,
      AnonymizeIds: true,
    });
    this.RenderDocument = BuildDiagramDocumentFromFrozenScene(
      scene,
      this.PersistedDocument.Title || this.getDisplayName(),
    );
    this.InspectedRecord = null;
    this.cdr.markForCheck();
  }

  private hydrateFromArtifactVersion(): void {
    this.lastHydratedArtifactId = this.artifactVersion?.ArtifactID ?? null;
    this.lastCommittedContent = null;
    this.ParseError = null;
    this.StatusError = null;
    this.InspectedRecord = null;
    this.SchemaDrift = null;
    this.FrozenMode = false;
    this.FrozenSnapshotVerified = false;
    this.undoStack = [];
    this.redoStack = [];
    this.latestGroupMembersByScopeKey.clear();
    this.latestSingleMembersByNodeId.clear();
    this.latestProjectedIdentityByRenderNodeId.clear();
    this.previousFramesByScopeKey.clear();

    const raw = this.getContent();
    if (!raw || raw.trim().length === 0) {
      this.PersistedDocument = createEmptyDiagramDocument(this.getDisplayName());
      this.RenderDocument = this.PersistedDocument;
      this.cdr.markForCheck();
      return;
    }

    try {
      const parsed: unknown = JSON.parse(raw);

      // H14: Handle structural frozen DiagramScene envelopes via dedicated frozen renderer!
      if (IsFrozenDiagramSceneEnvelope(parsed)) {
        const frozenDoc = BuildDiagramDocumentFromFrozenScene(parsed.Scene, this.getDisplayName());
        this.PersistedDocument = frozenDoc;
        this.RenderDocument = frozenDoc;
        this.FrozenMode = true;
        this.FrozenSnapshotVerified = true;
        this.BaseRevision = `v${this.artifactVersion?.VersionNumber ?? 1}`;
        this.cdr.markForCheck();
        return;
      }

      const upgraded = UpgradeLegacyDiagramDocument(parsed as DiagramDocument);
      this.PersistedDocument = stripEphemeralLiveNodes(upgraded);
      this.BaseRevision = `v${this.artifactVersion?.VersionNumber ?? 1}`;
      this.rebuildRenderProjection();

      if (this.PersistedDocument.Preset === 'erd' || this.PersistedDocument.Nodes.some((n) => Boolean(n.ErdBinding))) {
        void this.loadAuthorizedErdMetadata();
      }
      if (collectDocumentLiveBindings(this.PersistedDocument).length > 0) {
        void this.RefreshLiveBindings();
      }
    } catch (error) {
      this.ParseError = error instanceof Error ? error.message : 'Invalid Diagram JSON content.';
      this.cdr.markForCheck();
    }
  }

  private async loadAuthorizedErdMetadata(): Promise<void> {
    const snapshot = await this.fetchErdMetadataSnapshot();
    if (this.destroyed || !snapshot) return;

    this.LiveMetadataSnapshot = snapshot;
    this.AuthorizedSchemas = groupEntitiesBySchema(snapshot.Entities);
    this.recomputeSchemaDrift();
    this.cdr.markForCheck();
  }

  private recomputeSchemaDrift(): void {
    if (!this.LiveMetadataSnapshot) {
      this.SchemaDrift = null;
      return;
    }
    const pageId = this.getActivePageId();
    const pageDrifts = DiffErdSchemaDrift(this.PersistedDocument, this.LiveMetadataSnapshot);
    const matching = pageDrifts.find((d) => d.PageID === pageId) ?? pageDrifts[0] ?? null;
    const totalChanges = countPageDriftItems(matching);
    const sig = matching ? `${matching.PageID}:${totalChanges}` : null;
    if (matching && totalChanges > 0 && sig !== this.driftDismissedSignature) {
      this.SchemaDrift = matching;
    } else {
      this.SchemaDrift = null;
    }
    this.cdr.markForCheck();
  }

  private async fetchErdMetadataSnapshot(): Promise<ErdMetadataSnapshot | null> {
    const provider = this.ProviderToUse;
    const gqlProvider = asGraphQLProvider(provider);
    if (gqlProvider) {
      try {
        const res = (await gqlProvider.ExecuteGQL(RESOLVE_ERD_METADATA_GQL, {})) as ResolveErdMetadataGqlResponse;
        const payload = res?.ResolveDiagramErdMetadata;
        if (payload?.Success && payload.SnapshotJson) {
          return JSON.parse(payload.SnapshotJson) as ErdMetadataSnapshot;
        }
      } catch (err) {
        LogError(`DiagramArtifactViewer: ResolveDiagramErdMetadata GraphQL query failed: ${String(err)}`);
      }
    }
    if (provider) {
      return buildAuthorizedSnapshotFromProvider(provider, provider.CurrentUser);
    }
    return null;
  }

  private async fetchLiveBindingFromServer(
    binding: LiveDiagramBinding,
    artifactId: string | undefined,
  ): Promise<ServerLiveResolutionDto | null> {
    const gqlProvider = asGraphQLProvider(this.ProviderToUse);
    if (!gqlProvider) return null;
    try {
      const res = (await gqlProvider.ExecuteGQL(RESOLVE_LIVE_BINDING_GQL, {
        bindingJson: JSON.stringify(binding),
        artifactId: artifactId ?? null,
      })) as ResolveLiveBindingGqlResponse;
      const payload = res?.ResolveDiagramLiveBinding;
      if (payload?.FrameJson) {
        return JSON.parse(payload.FrameJson) as ServerLiveResolutionDto;
      }
    } catch (err) {
      LogError(`DiagramArtifactViewer: ResolveDiagramLiveBinding failed: ${String(err)}`);
    }
    return null;
  }

  private pushUndoSnapshot(doc: DiagramDocument, revision: string): void {
    this.undoStack.push({ Document: CloneDiagramValue(doc), Revision: revision });
    if (this.undoStack.length > MAX_HOST_UNDO_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  private commitDocumentChange(nextDoc: DiagramDocument, recordUndo: boolean): void {
    if (recordUndo) {
      this.pushUndoSnapshot(this.PersistedDocument, this.BaseRevision);
    }
    this.PersistedDocument = nextDoc;
    this.BaseRevision = `rev-${++this.revisionCounter}`;
    this.rebuildRenderProjection();
    const serialized = JSON.stringify(nextDoc, null, 2);
    this.lastCommittedContent = serialized;
    this.ContentCommitted.emit(serialized);
    this.cdr.markForCheck();
  }

  private async executeExport(format: DiagramStudioExportFormat): Promise<void> {
    const doc = this.RenderDocument;
    if (format === 'json') {
      this.DownloadTextFile(
        JSON.stringify(this.PersistedDocument, null, 2),
        this.ExportFileName('mjdiagram.json'),
        'application/vnd.mj.diagram+json',
      );
      return;
    }
    if (format === 'drawio') {
      const xml = ExportDiagramToDrawio(doc);
      this.DownloadTextFile(xml, this.ExportFileName('drawio'), 'application/xml');
      return;
    }
    if (format === 'mermaid') {
      const mmd = doc.Preset === 'erd' ? ExportErdDiagramToMermaid(doc) : ExportDiagramToMermaid(doc);
      this.DownloadTextFile(mmd, this.ExportFileName('mmd'), 'text/plain');
      return;
    }
    if (format === 'svg') {
      const theme = ResolveDiagramExportTheme('light');
      const svg = ExportDiagramToSvg(doc, { Theme: theme });
      this.DownloadTextFile(svg, this.ExportFileName('svg'), 'image/svg+xml');
      return;
    }
    if (format === 'png') {
      const theme = ResolveDiagramExportTheme('light');
      const result = await ExportDiagramPng(doc, { Scale: 2, Theme: theme });
      if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
        const url = URL.createObjectURL(result.Blob);
        try {
          const link = document.createElement('a');
          link.href = url;
          link.download = this.ExportFileName('png');
          link.click();
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    }
  }

  private getActivePageId(): string {
    return this.PersistedDocument.Pages?.[0]?.ID ?? 'page_1';
  }

  private getActiveLayerId(): string {
    const pageId = this.getActivePageId();
    return (
      this.PersistedDocument.Layers?.find((l) => DiagramIdsEqual(l.PageID, pageId))?.ID ??
      this.PersistedDocument.Layers?.[0]?.ID ??
      'layer_main'
    );
  }

  private resolveUnlockedLayerId(pageId: string): string | null {
    const pageLayers = (this.PersistedDocument.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, pageId));
    if (pageLayers.length === 0) {
      return this.PersistedDocument.Layers?.find((l) => !l.Locked)?.ID ?? 'layer_main';
    }
    const unlocked = pageLayers.find((l) => !l.Locked);
    return unlocked ? unlocked.ID : null;
  }

  private getViewportSettingKey(): string | null {
    const artifactId = this.artifactVersion?.ArtifactID;
    return artifactId ? `mj.diagram.viewport.${NormalizeUUID(artifactId)}` : null;
  }

  public PersistViewportZoom(zoom: number): void {
    const key = this.getViewportSettingKey();
    if (!key) return;
    try {
      UserInfoEngine.Instance.SetSettingDebounced(key, JSON.stringify({ Zoom: zoom }));
    } catch {
      // Best-effort preference persistence
    }
  }
}

function isNodeOnPage(nodePageId: string | undefined, activePageId: string): boolean {
  if (!nodePageId) {
    return DiagramIdsEqual(activePageId, 'page_1') || DiagramIdsEqual(activePageId, 'page_default') || DiagramIdsEqual(activePageId, 'page_erd_1');
  }
  return DiagramIdsEqual(nodePageId, activePageId);
}

// ---------------------------------------------------------------------------
// Module-private pure helpers
// ---------------------------------------------------------------------------

function createEmptyDiagramDocument(title?: string): DiagramDocument {
  return {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: CreateDiagramId('diag'),
    Title: title || 'Untitled Diagram',
    Direction: 'horizontal',
    Nodes: [],
    Edges: [],
    Groups: [],
    Annotations: [],
    Pages: [{ ID: 'page_1', Name: 'Page 1', Order: 0 }],
    Layers: [{ ID: 'layer_main', PageID: 'page_1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
  };
}

function countPageDriftItems(drift: ErdPageDrift | null): number {
  if (!drift) return 0;
  return drift.Columns.length + drift.ForeignKeys.length + drift.UnavailableEntityIDs.length;
}

function asGraphQLProvider(provider: IMetadataProvider | null | undefined): GraphQLExecutableProvider | null {
  if (!provider) return null;
  if ('ExecuteGQL' in provider && typeof (provider as Partial<GraphQLExecutableProvider>).ExecuteGQL === 'function') {
    return provider as unknown as GraphQLExecutableProvider;
  }
  return null;
}

interface CollectedLiveBindingEntry {
  Kind: 'group' | 'node';
  OwnerID: string;
  Binding: LiveDiagramBinding;
  Group?: DiagramGroup;
  Node?: DiagramNode;
}

function collectDocumentLiveBindings(doc: DiagramDocument): CollectedLiveBindingEntry[] {
  const entries: CollectedLiveBindingEntry[] = [];
  for (const group of doc.Groups) {
    if (group.Binding) {
      entries.push({
        Kind: 'group',
        OwnerID: group.ID,
        Binding: group.Binding,
        Group: group,
      });
    }
  }
  for (const node of doc.Nodes) {
    if (node.Card && node.Card.Kind === 'LiveEntityRecord') {
      entries.push({
        Kind: 'node',
        OwnerID: node.ID,
        Binding: node.Card as LiveEntityRecordBinding,
        Node: node,
      });
    }
  }
  return entries;
}

function stripEphemeralLiveNodes(doc: DiagramDocument): DiagramDocument {
  const cleanNodes = doc.Nodes.filter((n) => n.Data?.['EphemeralLiveProjection'] !== true);
  const cleanEdges = doc.Edges.filter((e) => !e.ID.startsWith('live_edge_'));
  return {
    ...doc,
    Nodes: cleanNodes,
    Edges: cleanEdges,
  };
}

function extractBindingKeyFromNode(node: DiagramNode): BindingKey | null {
  const dataKey = node.Data?.['BindingKey'];
  if (typeof dataKey === 'string' && dataKey.includes('::')) {
    return dataKey as BindingKey;
  }
  if (node.Card && node.Card.Kind === 'LiveEntityRecord') {
    return BuildBindingKey(node.Card.EntityName, node.Card.RecordID);
  }
  if (node.BoundRecordHandle) {
    return node.BoundRecordHandle.BindingKey;
  }
  return null;
}

function buildBadgesFromCells(
  cells: Readonly<Record<string, DisplayCell>>,
  templateSpec?: { StatusField?: string; KpiFields?: readonly string[] },
  customBadges?: readonly string[],
): DiagramBadge[] {
  const badges: DiagramBadge[] = [];
  for (const [slot, cell] of Object.entries(cells)) {
    if (slot === 'TitleField' || slot === 'SubtitleField' || slot === 'AvatarField' || slot === 'Title' || slot === 'Name' || slot === 'Subtitle') continue;
    let displayLabel = slot;
    let isStatus = false;
    if (slot === 'StatusField') {
      displayLabel = templateSpec?.StatusField ?? 'Status';
      isStatus = true;
    } else if (slot.startsWith('Kpi_')) {
      const idx = Number.parseInt(slot.slice(4), 10);
      displayLabel = Number.isFinite(idx) && templateSpec?.KpiFields?.[idx] ? templateSpec.KpiFields[idx]! : slot;
    }
    if (cell.Kind === 'restricted') {
      badges.push({ Label: displayLabel, Value: 'Restricted', Tone: 'warning' });
    } else if (cell.Kind === 'value' && cell.Text.trim().length > 0) {
      badges.push(
        isStatus
          ? { Label: cell.Text, Value: '', Tone: 'success' }
          : { Label: displayLabel, Value: cell.Text, Tone: 'neutral' },
      );
    }
  }
  if (customBadges) {
    for (const label of customBadges) {
      badges.push({ Label: label, Value: '', Tone: 'info' });
    }
  }
  return badges;
}

function groupEntitiesBySchema(entities: readonly ErdLiveEntity[]): DiagramStudioSchemaGroup[] {
  const map = new Map<string, ErdLiveEntity[]>();
  for (const entity of entities) {
    const schema = entity.SchemaName || 'dbo';
    const list = map.get(schema) ?? [];
    list.push(entity);
    map.set(schema, list);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([schemaName, items]) => ({
      SchemaName: schemaName,
      Entities: items
        .sort((a, b) => a.EntityName.localeCompare(b.EntityName))
        .map((e) => ({
          EntityID: e.EntityID,
          EntityName: e.EntityName,
          SchemaName: e.SchemaName,
        })),
    }));
}

function buildAuthorizedSnapshotFromProvider(
  provider: IMetadataProvider,
  currentUser: UserInfo | null | undefined,
): ErdMetadataSnapshot {
  const capturedAt = new Date().toISOString();
  const entities: ErdLiveEntity[] = [];
  const readableEntityIds: string[] = [];
  const readableFieldsByEntity = new Map<string, UUIDSet>();
  const entityMap = new Map<string, (typeof provider.Entities)[number]>();

  for (const entityInfo of provider.Entities) {
    if (currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) continue;
    const deniedLower = new Set<string>();
    if (currentUser) {
      for (const fieldName of entityInfo.GetDeniedReadFields(currentUser)) {
        deniedLower.add(fieldName.trim().toLowerCase());
      }
    }
    const fields: ErdFieldDescriptor[] = [];
    const fieldIds = new UUIDSet();

    for (const field of entityInfo.Fields) {
      if (deniedLower.has(field.Name.trim().toLowerCase())) continue;
      fieldIds.Add(field.ID);
      fields.push({
        FieldID: field.ID,
        Name: field.Name,
        Type: field.Type,
        Ordinal: field.Sequence,
        Nullable: field.AllowsNull,
        PrimaryKey: field.IsPrimaryKey,
      });
    }

    const normId = NormalizeUUID(entityInfo.ID);
    readableEntityIds.push(entityInfo.ID);
    readableFieldsByEntity.set(normId, fieldIds);
    entityMap.set(normId, entityInfo);
    entities.push({
      EntityID: entityInfo.ID,
      EntityName: entityInfo.Name,
      SchemaName: entityInfo.SchemaName || 'dbo',
      CapturedAt: capturedAt,
      FieldSignatureHash: ComputeErdFieldSignatureHash(fields),
      Fields: fields,
    });
  }

  const foreignKeys: ErdForeignKey[] = [];
  const seen = new Set<string>();
  for (const child of entityMap.values()) {
    const childKey = NormalizeUUID(child.ID);
    const childFields = readableFieldsByEntity.get(childKey);
    if (!childFields) continue;
    for (const field of child.Fields) {
      if (!field.RelatedEntityID || !childFields.Has(field.ID)) continue;
      const parentKey = NormalizeUUID(field.RelatedEntityID);
      const parent = entityMap.get(parentKey);
      if (!parent || parent.PrimaryKeys.length !== 1) continue;
      const pk = parent.FirstPrimaryKey; // first-pk-ok: FK target is single-column PK
      if (!readableFieldsByEntity.get(parentKey)?.Has(pk.ID)) continue;
      const relId = `${childKey}:${NormalizeUUID(field.ID)}->${parentKey}:${NormalizeUUID(pk.ID)}`;
      if (seen.has(relId)) continue;
      seen.add(relId);
      foreignKeys.push({
        RelationshipID: relId,
        Name: field.Name,
        ChildEntityID: child.ID,
        ParentEntityID: parent.ID,
        Pairs: [{ ChildFieldID: field.ID, ParentFieldID: pk.ID }],
        Optional: field.AllowsNull,
        Unique: field.IsUnique,
      });
    }
  }

  return {
    ComparableEntityIDs: readableEntityIds,
    Entities: entities,
    ForeignKeys: foreignKeys,
  };
}

function formatTimeShort(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
