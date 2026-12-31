import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import {
  IsProtectedDiagramArtifactBlock,
  IsProtectedDiagramLeafType,
  NormalizeProtectedDiagramLeafType,
  RenderProjectedFrozenSceneToSvg,
  ValidateProjectedFrozenDiagramScene,
  WORKFLOW_CANONICAL_PAGE_ID,
  type EmbedChrome,
  type PreparedMediaPlayback,
  type ProjectedFrozenDiagramScene,
  type ProtectedDiagramLeafType,
} from '@memberjunction/artifacts-core';
import {
  EnsureMediaPlaybackControls,
  PauseAndDetachMediaElements,
  SanitizeSvgForSandboxedFrame,
} from '@memberjunction/artifacts-core/dom';
import { PivotAggregatorEngine as DisplayPivotAggregator } from '@memberjunction/display-core';
import { MJChartController, MJPivotController } from '@memberjunction/display-core/dom';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { CompositeKey, EntityInfo, type IMetadataProvider, LogError, RunView, UserInfo, type RunQueryResult } from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  ArtifactPermissionEngine,
  DocumentLiveBlockEngine,
  MJArtifactVersionEntity,
  MJUserViewEntityExtended,
  QueryEngine,
  type BlockRecord,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/core-entities';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  ChartSeriesEngine,
  EntitySchemaAdapter,
  ToDisplayRecord,
  KanbanGroupingEngine,
  NormalizeBuiltInViewTypeName,
  NormalizeViewTypeConfigs,
  type NormalizedViewTypeConfigEntry,
  PivotAggregatorEngine,
  type BuiltInViewTypeName,
  type ChartSeriesConfig,
  type ChartViewConfigSpec,
  type EmbedContractSpec,
  type EmbedDisplayMode,
  type EmbedSourceKind,
  type KanbanConfig,
  type KanbanViewConfigSpec,
  type PivotAggregateOp,
  type PivotConfig,
  type PivotShowAs,
  type PivotViewConfigSpec,
  type ViewingRecord,
} from '@memberjunction/viewing-core';
import type { EntityViewerConfig, RecordOpenedEvent } from '@memberjunction/ng-entity-viewer';
import type {
  QueryEntityLinkClickEvent,
  QueryParameterValues,
} from '@memberjunction/ng-query-viewer';
import {
  MJ_EMBEDDED_ARTIFACT_ANCESTORS,
  MJ_MAX_EMBED_DEPTH,
} from '../artifact-type-plugin-viewer.component';
import type { NavigationRequest } from '../base-artifact-viewer.component';

/** Only a successful load carries provenance. Pagination and retries reuse the mounted generation. */
type ViewerLoadState =
  | { Loading: true; ErrorMessage?: never; RowCount?: never; RefreshedAt?: never }
  | { Loading?: never; ErrorMessage: string; RowCount?: never; RefreshedAt?: never }
  | { Loading?: never; ErrorMessage?: never; RowCount: number; RefreshedAt: string };

export type EmbedViewerCompletion = ViewerLoadState & { Generation: number };

/** Event emitted when a user requests opening the embedded source in its own tab. */
export interface EmbedOpenInTabEvent {
  SourceKind: EmbedSourceKind;
  DashboardID?: string;
  DashboardPartID?: string;
  TargetId: string;
  EntityName?: string;
  ArtifactTypeName?: string;
}

/** Payload emitted when a live embedded Diagram or Workflow resolves (or clears) a viewer-authorized projected scene. */
export interface EmbedLiveDiagramSceneEvent {
  Scene: ProjectedFrozenDiagramScene | null;
  ArtifactType: ProtectedDiagramLeafType | null;
  AccessDenied?: boolean;
  ErrorMessage?: string;
}

/** Static chart bar item computed from a frozen snapshot without live network calls. */
export interface FrozenChartBarItem {
  Label: string;
  Value: number;
  PercentHeight: number;
  FormattedValue: string;
}

/** Static kanban column summary computed from a frozen snapshot without live network calls. */
export interface FrozenKanbanColumnItem {
  Stage: string;
  Count: number;
  CardTitles: string[];
  SummaryLabel?: string;
  WipLimit?: number;
  IsOverWipLimit?: boolean;
}

/** Static pivot matrix computed from a frozen snapshot without live network calls. */
export interface FrozenPivotPreview {
  RowLabel: string;
  ColHeaders: string[];
  TruncatedColumnCount: number;
  Rows: Array<{ Label: string; Cells: string[]; Total: string; RawTotal: number | null }>;
  GrandTotal: string;
  RawGrandTotal: number | null;
}

/** Maximum frozen chart bars rendered inside a compact embed frame. */
const MAX_FROZEN_CHART_BARS = 8; // Visual legibility ceiling for compact frozen chart thumbnails

/** Maximum sample cards shown per column in a static frozen Kanban preview. */
const MAX_FROZEN_KANBAN_CARDS_PER_COL = 4; // Keeps frozen slide/doc cards scannable without overflow

/** Maximum frozen table rows shown inside a snapshot frame before truncation hint. */
const MAX_FROZEN_TABLE_ROWS = 25; // Bounds DOM size for static frozen snapshot previews

/** Maximum displayed pivot columns in a compact frozen pivot preview (totals always reflect 100% of columns). */
const MAX_FROZEN_PIVOT_COLUMNS = 6; // Prevents horizontal overflow in compact embeds while preserving full totals

/** Maximum displayed pivot rows in a compact frozen pivot preview. */
const MAX_FROZEN_PIVOT_ROWS = 10; // Bounds DOM size for compact frozen pivot thumbnails

/** Default timeout (ms) guarding live embedded artifact fetches against hung network/provider calls (§2.7). */
const DEFAULT_EMBED_LIVE_TIMEOUT_MS = 15_000; // 15s fallback live embed timeout before surfacing a retryable error

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXECUTE_DOCUMENT_LIVE_BLOCK_EMBED_QUERY = `
  query ExecuteDocumentLiveBlock($specJson: String!, $hostArtifactId: String) {
    ExecuteDocumentLiveBlock(specJson: $specJson, hostArtifactId: $hostArtifactId) {
      Success
      AccessDenied
      ErrorMessage
      ResultJSON
    }
  }
`;

interface GraphQLProviderWithExecuteGQL extends IMetadataProvider {
  ExecuteGQL: (
    query: string,
    variables?: Record<string, unknown>,
  ) => Promise<{
    ExecuteDocumentLiveBlock?: {
      Success: boolean;
      AccessDenied?: boolean;
      ErrorMessage?: string;
      ResultJSON?: string;
    } | null;
  }>;
}

function isGraphQLEmbedProvider(
  provider: IMetadataProvider | null | undefined,
): provider is GraphQLProviderWithExecuteGQL {
  return Boolean(provider && typeof (provider as Partial<GraphQLProviderWithExecuteGQL>).ExecuteGQL === 'function');
}

type RawDisplayStateRecord = Record<string, unknown>;

interface DisplayStateEntry {
  viewTypeId?: string;
  viewTypeName?: string;
  config?: RawDisplayStateRecord;
}

/**
 * Shared embed frame component for MJ Docs, MJ Sheets, and MJ Slides.
 *
 * Mounts `<mj-entity-viewer>` directly for `user_view` / `entity_records` (supporting all 13 built-in
 * ViewTypes), `<mj-artifact-type-plugin-viewer>` for `artifact`, `<mj-react-component>` for
 * `component_spec` (loaded from `MJ: Components`), `<mj-query-viewer>` for `saved_query`
 * (forwarding `MappedParameters` and resolving name-only queries), and zero-network FLS-projected
 * static snapshots when `DisplayMode === 'snapshot'` or `PresentationMode === true`.
 *
 * Enforces {@link MJ_EMBEDDED_ARTIFACT_ANCESTORS} cycle detection and {@link MJ_MAX_EMBED_DEPTH} (= 3).
 */
@Component({
  standalone: false,
  selector: 'mj-artifact-embed-frame',
  templateUrl: './artifact-embed-frame.component.html',
  styleUrls: ['./artifact-embed-frame.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArtifactEmbedFrameComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly parentAncestors = inject(MJ_EMBEDDED_ARTIFACT_ANCESTORS, {
    optional: true,
    skipSelf: true,
  });

  private initialized = false;
  private destroyed = false;
  private loadGeneration = 0;
  private lastLoadedKey: string | null = null;

  private _spec: EmbedContractSpec | null = null;
  private _entityName: string | null = null;
  private _viewEntity: MJUserViewEntityExtended | null = null;
  private _extraFilter: string | null = null;
  private _artifactVersion: MJArtifactVersionEntity | null = null;
  private _artifactTypeName: string | null = null;
  private _driverClass: string | null = null;
  private _frozenSnapshot: FrozenBlockSnapshot | null = null;
  private _snapshotVerified: boolean | null = null;
  private _presentationMode = false;
  private _editable = false;
  private _showHeader = true;
  private _compact = false;
  private _ancestorArtifactIDs: ReadonlySet<string> | null = null;
  private _hostArtifactID: string | null = null;
  private _pageID: string | null = null;
  private _liveLoadTimeoutMs = DEFAULT_EMBED_LIVE_TIMEOUT_MS;
  private _queryParameters: BlockRecord | null = null;
  private _serializedQueryParams = '';
  private _effectiveQueryParameters: QueryParameterValues | null = null;
  private _effectiveComponentProps: Record<string, unknown> = {};

  private frozenRevision = '';
  private projectionGeneration = 0;
  private projectedProvider?: IMetadataProvider;
  private cachedProjectedSnapKey = '';
  private cachedProjectedSnap: FrozenBlockSnapshot | null = null;
  private cachedSnapshotProjectionError: string | null = null;
  private cachedFrozenDiagramScene: ProjectedFrozenDiagramScene | null = null;
  private cachedFrozenDiagramSvgHtml: SafeHtml | null = null;
  private cachedChildAncestorsKey = '';
  private cachedChildAncestors: ReadonlySet<string> = new Set<string>();

  /** All 10 built-in ViewType names offered in the ViewType override selector. */
  public readonly BuiltInViewTypeOptions: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;

  /** Compact `<mj-entity-viewer>` config removing redundant outer grid chrome inside embeds. */
  public readonly CompactEntityViewerConfig: Partial<EntityViewerConfig> = {
    showFilter: false,
    showViewModeToggle: false,
    showRecordCount: false,
    showPagination: true,
    gridShowToolbar: false,
    gridShowRecycleBin: false,
    gridShowNewButton: false,
    gridShowRefreshButton: false,
    gridShowAddToListButton: false,
    gridSelectionMode: 'none',
  };

  /** The embedding block can provide its own signature, provenance and refresh controls. */
  private refreshTrigger = 0;

  @Input()
  public set RefreshTrigger(value: number) {
    if (this.refreshTrigger === value) return;
    this.refreshTrigger = value;
    if (this.initialized && this.EffectiveDisplayMode === 'live') this.loadTargetIfNeeded(true);
  }

  @Output() public readonly LiveDataCompleted = new EventEmitter<EmbedViewerCompletion>();
  /** Preserve the original output for existing hosts. */
  @Output() public readonly ViewerCompleted = this.LiveDataCompleted;

  /** Remount even when resolution finishes between two change detection passes. */
  public get ViewerGeneration(): number {
    return this.loadGeneration;
  }

  private emitViewerState(generation: number, state: ViewerLoadState): void {
    if (this.destroyed || generation !== this.loadGeneration || this.EffectiveDisplayMode !== 'live') return;
    this.LiveDataCompleted.emit({ Generation: this.refreshTrigger, ...state });
  }

  public OnViewerStarted(generation: number): void {
    this.emitViewerState(generation, { Loading: true });
  }

  public OnViewerFailed(generation: number, error: Error): void {
    this.emitViewerState(generation, { ErrorMessage: error?.message || 'Refresh failed' });
  }

  public OnQueryCompleted(generation: number, result: RunQueryResult): void {
    if (result?.Success === false || !Array.isArray(result?.Results)) {
      this.emitViewerState(generation, { ErrorMessage: result?.ErrorMessage || 'Refresh failed' });
      return;
    }
    this.OnViewerCompleted(generation, result.Results.length);
  }

  public OnViewerCompleted(generation: number, rowCount: number): void {
    this.emitViewerState(generation, { RowCount: rowCount, RefreshedAt: new Date().toISOString() });
  }

  @Input() public ShowSnapshotBar = true;
  @Input() public EmbedChrome: EmbedChrome | null = null;
  @Input() public DefaultEmbedChrome: EmbedChrome = 'full';
  @Input() public PreparedMedia: PreparedMediaPlayback | null = null;
  @Output() public EmbedChromeChanged = new EventEmitter<EmbedChrome>();

  public get EffectiveEmbedChrome(): EmbedChrome {
    return this.EmbedChrome ?? this.Spec?.EmbedChrome ?? (this.IsSlideSlot ? 'content-only' : this.DefaultEmbedChrome);
  }

  /** A prepared source is ephemeral and can never turn a data block into a media block. */
  public get PresentationMedia(): PreparedMediaPlayback | null {
    const media = this.PreparedMedia;
    if (!this.PresentationMode || !this.IsArtifactSource || !media || !UUIDsEqual(this.Spec?.TargetId, media.ArtifactID) ||
        (this.Spec?.VersionId && !UUIDsEqual(this.Spec.VersionId, media.ArtifactVersionID)) ||
        this.SnapshotProjectionError || (this.FrozenSnapshot && this.SnapshotVerified !== true)) return null;
    return media;
  }

  public readonly EnsureControls = EnsureMediaPlaybackControls;
  private player?: HTMLMediaElement;
  @ViewChild('preparedPlayer')
  private set preparedPlayer(value: ElementRef<HTMLMediaElement> | undefined) {
    if (this.player && this.player !== value?.nativeElement) PauseAndDetachMediaElements(this.player);
    this.player = value?.nativeElement;
  }

  public OnPlaybackError(): void {
    this.ErrorMessage = 'Media unavailable or access denied.';
  }

  public EmbeddedViewTypeConfigs: NormalizedViewTypeConfigEntry[] | null = null;

  public IsLoading = false;
  public ErrorMessage: string | null = null;
  public AccessDenied = false;
  public CycleBlocked = false;
  public DepthBlocked = false;
  public CycleGuardMessage: string | null = null;

  public ResolvedEntityInfo: EntityInfo | null = null;
  public ResolvedViewEntity: MJUserViewEntityExtended | null = null;
  public ResolvedViewTypeID: string | null = null;
  public ResolvedViewTypeName: BuiltInViewTypeName | null = null;
  public ResolvedArtifactVersion: MJArtifactVersionEntity | null = null;
  public ResolvedComponentSpec: ComponentSpec | null = null;
  public ResolvedQueryId: string | null = null;
  public ResolvedArtifactTypeName: string = '';
  public ResolvedTitle: string = '';
  public ResolvedVersionNumber: number | null = null;
  /** Viewer-authorized server-projected closed scene for live Diagram/Workflow embeds (zero raw Content, §2.7.1). */
  public LiveProjectedDiagramScene: ProjectedFrozenDiagramScene | null = null;
  /** Sanitized standalone SVG markup for live Diagram/Workflow embeds rendered read-only inside the embed frame. */
  public LiveProjectedDiagramSvgHtml: SafeHtml | null = null;

  private viewTypeIdByName = new Map<string, string>();
  private viewTypeNameById = new Map<string, BuiltInViewTypeName>();

  @Input()
  get Spec(): EmbedContractSpec | null {
    return this._spec;
  }
  set Spec(value: EmbedContractSpec | null) {
    const changed = JSON.stringify(this._spec) !== JSON.stringify(value);
    this._spec = value;
    if (this.initialized && changed) {
      this.loadTargetIfNeeded();
    }
  }

  @Input()
  get EntityName(): string | null {
    return this._entityName;
  }
  set EntityName(value: string | null) {
    if (this._entityName !== value) {
      this._entityName = value;
      this.invalidateSnapshotProjectionCache();
      if (this.initialized) {
        this.loadTargetIfNeeded();
      }
    }
  }

  @Input()
  get ViewEntity(): MJUserViewEntityExtended | null {
    return this._viewEntity;
  }
  set ViewEntity(value: MJUserViewEntityExtended | null) {
    if (this._viewEntity !== value) {
      this._viewEntity = value;
      if (this.initialized) {
        this.loadTargetIfNeeded();
      }
    }
  }

  @Input()
  get ExtraFilter(): string | null {
    return this._extraFilter;
  }
  set ExtraFilter(value: string | null) {
    if (this._extraFilter !== value) {
      this._extraFilter = value;
      this.cdr.markForCheck();
    }
  }

  @Input()
  get ArtifactVersion(): MJArtifactVersionEntity | null {
    return this._artifactVersion;
  }
  set ArtifactVersion(value: MJArtifactVersionEntity | null) {
    if (this._artifactVersion !== value) {
      this._artifactVersion = value;
      if (this.initialized) {
        this.loadTargetIfNeeded();
      }
    }
  }

  @Input()
  get ArtifactTypeName(): string | null {
    return this._artifactTypeName;
  }
  set ArtifactTypeName(value: string | null) {
    if (this._artifactTypeName !== value) {
      this._artifactTypeName = value;
      if (value) {
        this.ResolvedArtifactTypeName = value;
      }
      this.invalidateSnapshotProjectionCache();
      this.cdr.markForCheck();
    }
  }

  @Input()
  get DriverClass(): string | null {
    return this._driverClass;
  }
  set DriverClass(value: string | null) {
    this._driverClass = value;
    this.cdr.markForCheck();
  }

  @Input()
  get FrozenSnapshot(): FrozenBlockSnapshot | null {
    return this._frozenSnapshot;
  }
  set FrozenSnapshot(value: FrozenBlockSnapshot | null) {
    // Compare the actual viewer projection once per input change. Its signed hash alone
    // cannot distinguish two different field projections of the same source snapshot.
    const revision = JSON.stringify(value);
    this._frozenSnapshot = value;
    if (this.frozenRevision !== revision) {
      this.frozenRevision = revision;
      this.invalidateSnapshotProjectionCache();
      this.cdr.markForCheck();
    }
  }

  @Input()
  get SnapshotVerified(): boolean | null {
    return this._snapshotVerified;
  }
  set SnapshotVerified(value: boolean | null) {
    if (this._snapshotVerified !== value) {
      this._snapshotVerified = value;
      this.invalidateSnapshotProjectionCache();
      this.cdr.markForCheck();
    }
  }

  @Input()
  get PresentationMode(): boolean {
    return this._presentationMode;
  }
  set PresentationMode(value: boolean) {
    const next = Boolean(value);
    if (this._presentationMode !== next) {
      this._presentationMode = next;
      if (this.initialized) {
        this.loadTargetIfNeeded();
      }
      this.cdr.markForCheck();
    }
  }

  @Input()
  get Editable(): boolean {
    return this._editable;
  }
  set Editable(value: boolean) {
    this._editable = Boolean(value);
    this.cdr.markForCheck();
  }

  @Input()
  get ShowHeader(): boolean {
    return this._showHeader;
  }
  set ShowHeader(value: boolean) {
    this._showHeader = Boolean(value);
    this.updateEmbeddedViewConfigs();
    this.cdr.markForCheck();
  }

  @Input()
  get Compact(): boolean {
    return this._compact;
  }
  set Compact(value: boolean) {
    this._compact = Boolean(value);
    this.updateEmbeddedViewConfigs();
    this.cdr.markForCheck();
  }

  @Input()
  get HostArtifactID(): string | null {
    return this._hostArtifactID;
  }
  set HostArtifactID(value: string | null) {
    const next = value?.trim() || null;
    if (this._hostArtifactID !== next) {
      this._hostArtifactID = next;
      this.invalidateSnapshotProjectionCache();
      this.cdr.markForCheck();
    }
  }

  @Input()
  get PageID(): string | null {
    return this._pageID;
  }
  set PageID(value: string | null) {
    const next = value?.trim() || null;
    if (this._pageID !== next) {
      this._pageID = next;
      this.invalidateSnapshotProjectionCache();
      if (this.initialized) {
        this.loadTargetIfNeeded();
      }
      this.cdr.markForCheck();
    }
  }

  @Input()
  get LiveLoadTimeoutMs(): number {
    return this._liveLoadTimeoutMs;
  }
  set LiveLoadTimeoutMs(value: number) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      this._liveLoadTimeoutMs = value;
    }
  }

  @Input()
  get AncestorArtifactIDs(): ReadonlySet<string> | null {
    return this._ancestorArtifactIDs;
  }
  set AncestorArtifactIDs(value: ReadonlySet<string> | null) {
    if (this.areNormalizedSetsEqual(this._ancestorArtifactIDs, value)) {
      return;
    }
    this._ancestorArtifactIDs = value;
    if (this.initialized) {
      this.loadTargetIfNeeded();
    }
  }

  @Input()
  get QueryParameters(): BlockRecord | null {
    return this._queryParameters;
  }
  set QueryParameters(value: BlockRecord | null) {
    const serialized = this.serializeQueryParams(value);
    if (serialized === this._serializedQueryParams) {
      return;
    }
    this._queryParameters = value;
    this._serializedQueryParams = serialized;
    this._effectiveQueryParameters = this.convertToQueryParameterValues(value);
    this._effectiveComponentProps = value ? { Parameters: value, Input: value } : {};
    if (this.initialized) {
      this.loadTargetIfNeeded();
    }
    this.cdr.markForCheck();
  }

  @Output() RefreshRequested = new EventEmitter<void>();
  @Output() DisplayModeChanged = new EventEmitter<EmbedDisplayMode>();
  @Output() ViewTypeOverrideChanged = new EventEmitter<BuiltInViewTypeName | null>();
  @Output() OpenInTabRequested = new EventEmitter<EmbedOpenInTabEvent>();
  @Output() RemoveRequested = new EventEmitter<void>();
  @Output() FreezeRequested = new EventEmitter<void>();
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() NavigationRequested = new EventEmitter<NavigationRequest>();
  @Output() ContentCommitted = new EventEmitter<string>();
  @Output() LiveDiagramSceneResolved = new EventEmitter<EmbedLiveDiagramSceneEvent>();

  ngOnInit(): void {
    this.initialized = true;
    this.loadTargetIfNeeded();
  }

  ngOnDestroy(): void {
    if (this.player) PauseAndDetachMediaElements(this.player);
    this.frozenWidget?.Destroy();
    this.destroyed = true;
    this.loadGeneration++;
  }

  /** Normalized `MappedParameters` object forwarded to `<mj-query-viewer>`. */
  public get EffectiveQueryParameters(): QueryParameterValues | null {
    return this._effectiveQueryParameters;
  }

  /** Normalized `ComponentProps` object forwarded to `<mj-react-component>` for `component_spec` embeds. */
  public get EffectiveComponentProps(): Record<string, unknown> {
    return this._effectiveComponentProps;
  }

  /**
   * FLS-projected frozen snapshot for the current viewer (`P0 #1` defense-in-depth).
   * Fails closed (returning empty `Columns` and `Rows`) when entity metadata or viewer context
   * cannot be established for an entity-backed snapshot.
   */
  public get EffectiveFrozenSnapshot(): FrozenBlockSnapshot | null {
    this.ensureSnapshotProjected();
    return this.cachedProjectedSnap;
  }

  /** Non-null when FLS projection failed closed for the active frozen snapshot. */
  public get SnapshotProjectionError(): string | null {
    this.ensureSnapshotProjected();
    return this.cachedSnapshotProjectionError;
  }

  /** Effective rendering mode: Presentation Mode always forces zero-network `'snapshot'` mode. */
  public get EffectiveDisplayMode(): EmbedDisplayMode {
    if (this._presentationMode) {
      return 'snapshot';
    }
    return this._spec?.DisplayMode ?? 'live';
  }

  /** Effective ViewType name considering explicit override, snapshot metadata, and resolved view type. */
  public get EffectiveVisualTypeName(): BuiltInViewTypeName {
    const snap = this.EffectiveFrozenSnapshot;
    const override = NormalizeBuiltInViewTypeName(
      this._spec?.ViewTypeOverride ?? snap?.ViewTypeOverride,
    );
    if (override) {
      return override;
    }
    const snapType = NormalizeBuiltInViewTypeName(snap?.ViewTypeName);
    if (snapType) {
      return snapType;
    }
    return this.ResolvedViewTypeName ?? 'Grid';
  }

  /** Effective `MJ: View Types.ID` passed into `<mj-entity-viewer>`. */
  public get EffectiveViewTypeID(): string | null {
    const override = NormalizeBuiltInViewTypeName(this._spec?.ViewTypeOverride);
    if (override) {
      const mapped = this.viewTypeIdByName.get(override.toLowerCase());
      if (mapped) {
        return mapped;
      }
    }
    return this.ResolvedViewTypeID ?? this._viewEntity?.ViewTypeID ?? this.EffectiveFrozenSnapshot?.ViewTypeID ?? null;
  }

  /** Verified, sanitized SVG markup for a frozen Diagram or Workflow scene (zero source requests, §2.7.3). */
  public get FrozenDiagramSvgHtml(): SafeHtml | null {
    this.ensureSnapshotProjected();
    return this.cachedFrozenDiagramSvgHtml;
  }

  /** Validated closed scene DTO for a frozen Diagram or Workflow embed, or `null` when unavailable/unverified. */
  public get FrozenDiagramScene(): ProjectedFrozenDiagramScene | null {
    this.ensureSnapshotProjected();
    return this.cachedFrozenDiagramScene;
  }

  /** True when the embedded artifact is a `Workflow` (strictly read-only visual preview + Open in Studio, §2.7.1). */
  public get IsWorkflowArtifactSource(): boolean {
    const t = (
      this.ResolvedArtifactTypeName ||
      this._artifactTypeName ||
      this._frozenSnapshot?.ArtifactTypeSnapshot ||
      ''
    )
      .trim()
      .toLowerCase();
    return this.IsArtifactSource && t === 'workflow';
  }

  /** True when the embedded artifact is a `Diagram` leaf type. */
  public get IsDiagramArtifactSource(): boolean {
    const t = (
      this.ResolvedArtifactTypeName ||
      this._artifactTypeName ||
      this._frozenSnapshot?.ArtifactTypeSnapshot ||
      ''
    )
      .trim()
      .toLowerCase();
    return this.IsArtifactSource && t === 'diagram';
  }

  /** True when this embed targets a protected `Diagram` or `Workflow` leaf type. */
  public get IsProtectedDiagramOrWorkflowSource(): boolean {
    return (
      this.IsDiagramArtifactSource ||
      this.IsWorkflowArtifactSource ||
      IsProtectedDiagramLeafType(this._artifactTypeName) ||
      IsProtectedDiagramLeafType(this._frozenSnapshot?.ArtifactTypeSnapshot)
    );
  }

  /** Effective read-only flag for nested plugin viewers: Workflows are NEVER editable inside embeds (§2.7.1). */
  public get EffectiveArtifactViewerReadOnly(): boolean {
    return !this.Editable || this.IsWorkflowArtifactSource;
  }

  /** Display title rendered in the calm chrome header. */
  public get HeaderTitle(): string {
    const snap = this.EffectiveFrozenSnapshot;
    return (
      this._spec?.TitleOverride?.trim() ||
      this.ResolvedTitle ||
      this._viewEntity?.Name ||
      snap?.ViewName ||
      this._entityName ||
      snap?.EntityName ||
      this._artifactVersion?.Name ||
      this._spec?.TargetId ||
      'Embedded Content'
    );
  }

  /** Source icon class matching the embedded source kind or active ViewType. */
  public get SourceIconClass(): string {
    const kind = this._spec?.SourceKind;
    if (kind === 'user_view' || kind === 'entity_records') {
      return this.getIconForViewType(this.EffectiveVisualTypeName);
    }
    if (kind === 'saved_query') {
      return 'fa-solid fa-database';
    }
    if (kind === 'component_spec') {
      return 'fa-solid fa-bolt';
    }
    if (kind === 'dashboard_part') return 'fa-solid fa-gauge';
    const artType = (this.ResolvedArtifactTypeName || this._artifactTypeName || '').toLowerCase();
    if (artType === 'diagram') return 'fa-solid fa-shapes';
    if (artType === 'workflow') return 'fa-solid fa-diagram-project';
    if (artType === 'image production') return 'fa-solid fa-wand-magic-sparkles';
    if (artType === 'video production') return 'fa-solid fa-clapperboard';
    if (artType === 'audio production') return 'fa-solid fa-microphone-lines';
    if (artType === 'media') return 'fa-solid fa-photo-film';
    if (artType === 'image') return 'fa-solid fa-image';
    if (artType === 'video') return 'fa-solid fa-video';
    if (artType === 'audio') return 'fa-solid fa-volume-high';
    if (artType.includes('sheet') || artType.includes('excel')) return 'fa-solid fa-file-excel';
    if (artType.includes('slide') || artType.includes('present')) return 'fa-solid fa-display';
    if (artType.includes('whiteboard')) return 'fa-solid fa-chalkboard';
    if (artType.includes('markdown') || artType.includes('doc')) return 'fa-solid fa-file-lines';
    return 'fa-solid fa-cube';
  }

  /** Badge showing ViewType or Artifact Type next to the title. */
  public get SourceBadgeLabel(): string {
    const kind = this._spec?.SourceKind;
    if (kind === 'user_view' || kind === 'entity_records') {
      return this.EffectiveVisualTypeName;
    }
    if (kind === 'saved_query') {
      return 'Saved Query';
    }
    if (kind === 'component_spec') {
      return 'Component';
    }
    if (kind === 'dashboard_part') return 'Dashboard Part';
    return this.ResolvedArtifactTypeName || this._artifactTypeName || 'Artifact';
  }

  /** Human-readable status pill (`Live` / `Pinned vN` / `Snapshot` / `Presentation Frozen` / `Card`). */
  public get StatusPillLabel(): string {
    if (this._presentationMode) {
      return 'Presentation Frozen';
    }
    const mode = this.EffectiveDisplayMode;
    if (mode === 'snapshot') {
      return 'Snapshot';
    }
    if (mode === 'card') {
      return 'Card';
    }
    if (this._spec?.VersionId) {
      return this.ResolvedVersionNumber ? `Pinned v${this.ResolvedVersionNumber}` : 'Pinned';
    }
    return 'Live';
  }

  /** Visual tone CSS modifier for the status pill. */
  public get StatusPillTone(): 'live' | 'pinned' | 'frozen' | 'card' {
    if (this._presentationMode || this.EffectiveDisplayMode === 'snapshot') {
      return 'frozen';
    }
    if (this.EffectiveDisplayMode === 'card') {
      return 'card';
    }
    if (this._spec?.VersionId) {
      return 'pinned';
    }
    return 'live';
  }

  /** True when this embed is backed by an MJ entity / user view. */
  public get IsEntityViewSource(): boolean {
    return this._spec?.SourceKind === 'user_view' || this._spec?.SourceKind === 'entity_records';
  }

  /** True when this embed delegates to `<mj-artifact-type-plugin-viewer>`. */
  public get IsArtifactSource(): boolean {
    return this._spec?.SourceKind === 'artifact';
  }

  /** True when this embed loads from `MJ: Components` and mounts `<mj-react-component>`. */
  public get IsComponentSpecSource(): boolean {
    return this._spec?.SourceKind === 'component_spec';
  }

  /** True when this embed delegates to `<mj-query-viewer>`. */
  public get IsSavedQuerySource(): boolean {
    return this._spec?.SourceKind === 'saved_query';
  }

  /** Memoized merged ancestor artifact IDs forwarded to nested `<mj-artifact-type-plugin-viewer>` children. */
  public get ChildAncestorArtifactIDs(): ReadonlySet<string> {
    const next = this.collectEffectiveAncestors();
    if (this.IsArtifactSource && this._spec?.TargetId) {
      const normalized = this._spec.TargetId.trim().toLowerCase();
      if (normalized) {
        next.add(normalized);
      }
    }
    const key = Array.from(next).sort().join('|');
    if (key !== this.cachedChildAncestorsKey) {
      this.cachedChildAncestorsKey = key;
      this.cachedChildAncestors = next;
    }
    return this.cachedChildAncestors;
  }

  /** Fit within a logical slide rectangle even when it is shorter than a regular embed. */
  @Input() public IsSlideSlot = false;

  /** Effective container body height in pixels. */
  public get EffectiveHeightPx(): number {
    if (this._spec?.HeightPx && this._spec.HeightPx > 0) {
      return this._spec.HeightPx;
    }
    return this._compact ? 260 : 380;
  }

  /** Rows sliced to {@link MAX_FROZEN_TABLE_ROWS} for static snapshot tables. */
  public get SnapshotTableRows(): BlockRecord[] {
    const rows = this.EffectiveFrozenSnapshot?.Rows ?? [];
    return rows.slice(0, MAX_FROZEN_TABLE_ROWS);
  }

  /** Guard both the mounted controllers and the compact compatibility summaries. */
  public get FrozenAnalyticsWarning(): string | null {
    const snap = this.EffectiveFrozenSnapshot;
    const visual = this.EffectiveVisualTypeName;
    if (!snap || (visual !== 'Chart' && visual !== 'Pivot')) return null;
    if (snap.TotalRowCount != null && snap.TotalRowCount > snap.Rows.length) {
      return `Snapshot contains ${snap.Rows.length} of ${snap.TotalRowCount} rows — partial datasets cannot compute complete chart/pivot totals. Switch to Live or capture a complete snapshot.`;
    }
    if (!snap.Rows.length) return null;
    const required = this.requiredAnalyticsFields(snap, visual);
    // Hidden keys can be present in rows. An explicit null is valid, a missing property is not.
    const missing = required.filter(field => field && field !== '*' &&
      !snap.Rows.every(row => Object.prototype.hasOwnProperty.call(row, field)));
    return missing.length
      ? `Required measure or dimension unavailable in this snapshot (${missing.join(', ')}). Switch to Live or capture a complete snapshot.`
      : null;
  }

  private requiredAnalyticsFields(snap: FrozenBlockSnapshot, visual: 'Chart' | 'Pivot'): Array<string | undefined> {
    if (visual === 'Chart') {
      const cfg = this.frozenChartConfig(snap);
      return [cfg.categoryField, cfg.seriesField, cfg.valueField, cfg.secondaryValueField];
    }
    const cfg = this.frozenPivotConfig(snap);
    return [...(cfg.rowFields ?? []), ...(cfg.columnFields ?? []), ...(cfg.values ?? []).map(metric => metric.field)];
  }

  private frozenWidget?: MJChartController | MJPivotController;

  public get FrozenVisualKey(): string {
    const visual = this.EffectiveVisualTypeName;
    return visual + ':' + this.projectionGeneration;
  }

  /** The keyed host changes with the projected snapshot, including a change of viewer or visual type. */
  @ViewChild('frozenVisual')
  public set FrozenVisual(host: ElementRef<HTMLElement> | undefined) {
    this.frozenWidget?.Destroy();
    this.frozenWidget = undefined;
    const snap = this.EffectiveFrozenSnapshot;
    if (!host || !snap || this.SnapshotProjectionError || this.FrozenAnalyticsWarning) return;
    const { entityInfo, user } = this.resolveSnapshotSecurityContext(snap);
    const options = {
      Container: host.nativeElement,
      Records: snap.Rows.map(ToDisplayRecord),
      Schema: entityInfo ? EntitySchemaAdapter.FromEntity(entityInfo, { User: user }) : null,
      DeniedFields: entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : undefined,
      AriaLabel: this.Spec?.TitleOverride || this.EffectiveVisualTypeName,
      HideTableToggle: true,
    };
    this.frozenWidget = this.EffectiveVisualTypeName === 'Chart'
      ? new MJChartController({ ...options, Config: this.frozenChartConfig(snap) })
      : new MJPivotController({ ...options, Config: this.frozenPivotConfig(snap) });
  }

  private frozenChartConfig(snap: FrozenBlockSnapshot): ChartViewConfigSpec {
    const cfg = this.extractSignedDisplayStateConfig<ChartViewConfigSpec & { groupByField?: string }>(snap, 'Chart');
    const categoryField = cfg?.categoryField || cfg?.groupByField ||
      snap.Columns.find(c => (c.Type ?? 'string') === 'string' && !c.IsPrimaryKey)?.Name || snap.Columns[0]?.Name;
    const valueField = cfg?.valueField || snap.Columns.find(c => c.Type === 'number')?.Name ||
      snap.Columns.find(c => typeof snap.Rows[0]?.[c.Name] === 'number')?.Name;
    return {
      hideSummaryVisually: true,
      legendPosition: 'top',
      ...(cfg?.chartType === 'combo' ? { showPeakCallouts: true, showReferenceLine: true } : {}),
      ...cfg,
      categoryField,
      valueField,
      op: cfg?.op ?? (valueField ? 'sum' : 'count'),
      maxCategories: cfg?.maxCategories ?? cfg?.topN,
      secondarySeriesLabel: cfg?.secondarySeriesLabel ?? cfg?.secondaryLabel,
    };
  }

  /** Compatibility summary for callers that only consume the primary measure. The widget renders all series. */
  public get FrozenChartBars(): FrozenChartBarItem[] {
    const snap = this.EffectiveFrozenSnapshot;
    if (!snap?.Rows.length || this.FrozenAnalyticsWarning) return [];
    const cfg = this.frozenChartConfig(snap);
    if (!cfg.categoryField) return [];
    const chartConfig: ChartSeriesConfig = {
      ChartType: cfg.chartType ?? 'bar', CategoryField: cfg.categoryField,
      ValueField: cfg.valueField, SeriesField: cfg.seriesField, Op: cfg.op,
      SecondaryValueField: cfg.secondaryValueField, SecondaryOp: cfg.secondaryOp,
      SecondarySeriesLabel: cfg.secondarySeriesLabel, DateBucket: cfg.dateBucket,
      HiddenSeries: cfg.hiddenSeries, SortBy: cfg.sortBy,
      MaxCategories: cfg.maxCategories ?? undefined, GroupOther: cfg.groupOther, GroupOverflowLabel: cfg.groupOverflowLabel,
    };
    const { entityInfo, user } = this.resolveSnapshotSecurityContext(snap);
    const projection = ChartSeriesEngine.Build(snap.Rows as ViewingRecord[], chartConfig, entityInfo, user);
    const primary = projection.Series.find(series => series.AxisIndex !== 1);
    if (projection.RestrictedByFls || !primary) return [];
    const bars = projection.Categories.slice(0, MAX_FROZEN_CHART_BARS).flatMap((Label, index) => {
      const Value = primary.Data[index];
      return Value == null ? [] : [{ Label, Value }];
    });
    const max = Math.max(...bars.map(bar => Math.abs(bar.Value))) || 1;
    return bars.map(bar => ({
      ...bar, PercentHeight: Math.round(Math.abs(bar.Value) / max * 100),
      FormattedValue: this.formatCompactNumber(bar.Value),
    }));
  }

  /**
   * Static Kanban columns computed from FLS-projected frozen snapshot rows via
   * {@link KanbanGroupingEngine}, honoring signed `DisplayState` configuration.
   */
  public get FrozenKanbanColumns(): FrozenKanbanColumnItem[] {
    const snap = this.EffectiveFrozenSnapshot;
    if (!snap || snap.Rows.length === 0 || snap.Columns.length === 0) {
      return [];
    }
    const cfg = this.extractSignedDisplayStateConfig<KanbanViewConfigSpec>(snap, 'Kanban');
    const fallbackStageCol =
      snap.Columns.find((c) => /status|stage|state|phase|priority/i.test(c.Name))?.Name ??
      snap.Columns.find((c) => (c.Type ?? 'string') === 'string' && !c.IsPrimaryKey && !c.IsNameField)?.Name ??
      snap.Columns[0]?.Name;
    const groupByField = cfg?.groupByField || fallbackStageCol;
    if (!groupByField) {
      return [];
    }

    const titleField =
      cfg?.titleField ||
      snap.Columns.find((c) => c.IsNameField)?.Name ||
      snap.Columns.find((c) => c.Name !== groupByField && !c.IsPrimaryKey)?.Name ||
      snap.Columns[0]?.Name;
    const subtitleField = cfg?.subtitleField;

    const kanbanConfig: KanbanConfig = {
      GroupByField: groupByField,
      ColumnOrder: cfg?.columnOrder,
      IncludeUnassignedColumn: cfg?.includeUnassignedColumn,
      UnassignedLabel: cfg?.unassignedLabel,
      WipLimits: cfg?.wipLimits,
      SortByField: cfg?.sortByField,
      SortDirection: cfg?.sortDirection,
      SwimlaneField: cfg?.swimlaneField ?? undefined,
      SummaryField: cfg?.summaryField ?? undefined,
      SummaryOp: cfg?.summaryOp,
    };

    const { entityInfo, user } = this.resolveSnapshotSecurityContext(snap);
    const projection = KanbanGroupingEngine.Group(snap.Rows as ViewingRecord[], kanbanConfig, entityInfo, user);
    if (projection.RestrictedByFls) {
      return [];
    }

    return projection.Columns.map((col) => {
      const cardTitles = col.Records.slice(0, MAX_FROZEN_KANBAN_CARDS_PER_COL).map((rec) => {
        const main = String(rec[titleField] ?? 'Record');
        const sub = subtitleField && rec[subtitleField] != null ? String(rec[subtitleField]).trim() : '';
        return sub ? `${main} · ${sub}` : main;
      });
      return {
        Stage: col.Label,
        Count: col.Count,
        CardTitles: cardTitles,
        ...(col.SummaryValue != null ? { SummaryLabel: this.formatCompactNumber(col.SummaryValue) } : {}),
        ...(col.WipLimit != null ? { WipLimit: col.WipLimit, IsOverWipLimit: col.IsOverWipLimit } : {}),
      };
    });
  }

  private frozenPivotConfig(snap: FrozenBlockSnapshot): PivotViewConfigSpec {
    const cfg = this.extractSignedDisplayStateConfig<
      PivotViewConfigSpec & { rows?: string[]; columns?: string[]; measureField?: string; op?: PivotAggregateOp; showAs?: PivotShowAs }
    >(snap, 'Pivot');
    const dimensions = snap.Columns.filter(c => (c.Type ?? 'string') === 'string' && !c.IsPrimaryKey);
    const measure = cfg?.measureField || snap.Columns.find(c => c.Type === 'number')?.Name ||
      snap.Columns.find(c => typeof snap.Rows[0]?.[c.Name] === 'number')?.Name;
    return {
      hideToolbarTitle: true,
      ...cfg,
      rowFields: cfg?.rowFields ?? cfg?.rows ?? dimensions.slice(0, 1).map(c => c.Name),
      columnFields: cfg?.columnFields ?? cfg?.columns ?? dimensions.slice(1, 2).map(c => c.Name),
      values: cfg?.values?.length ? cfg.values : [{
        field: measure || '*', op: cfg?.op ?? (measure ? 'sum' : 'count'), showAs: cfg?.showAs,
      }],
    };
  }

  /** Compact summary for existing consumers. The Core widget itself has no row or column cap. */
  public get FrozenPivotMatrix(): FrozenPivotPreview | null {
    const snap = this.EffectiveFrozenSnapshot;
    if (!snap?.Rows.length || this.FrozenAnalyticsWarning) return null;
    const cfg = this.frozenPivotConfig(snap);
    const rowFields = cfg.rowFields ?? [];
    const pivotConfig: PivotConfig = {
      RowFields: rowFields, ColumnFields: cfg.columnFields ?? [],
      Values: (cfg.values ?? []).map(value => ({
        Field: value.field, Op: value.op, ShowAs: value.showAs, Label: value.label,
        Format: value.format, CurrencyCode: value.currencyCode, Decimals: value.decimals,
      })),
      BlankLabel: cfg.blankLabel,
      DateBuckets: cfg.dateBuckets, SortDirection: cfg.sortDirection,
      HideEmptyRows: cfg.hideEmptyRows, ShowSubtotals: cfg.showSubtotals,
    };
    const { entityInfo, user } = this.resolveSnapshotSecurityContext(snap);
    const projection = PivotAggregatorEngine.Build(snap.Rows as ViewingRecord[], pivotConfig, entityInfo, user);
    if (projection.Rows.length === 0 || projection.MetricLabels.length === 0) {
      return null;
    }

    const primaryMetricLabel = projection.MetricLabels[0];
    const primaryMetricCfg = projection.MetricConfigs[0];
    const totalColCount = projection.ColumnKeys.length;
    const visibleColKeys = projection.ColumnKeys.slice(0, MAX_FROZEN_PIVOT_COLUMNS);
    const truncatedColumnCount = Math.max(0, totalColCount - visibleColKeys.length);
    const colHeaders = projection.ColumnHeaders.slice(0, MAX_FROZEN_PIVOT_COLUMNS).flatMap(parts => {
      const title = parts.join(' / ') || 'Total';
      return projection.MetricLabels.map(metric => projection.MetricLabels.length > 1 ? `${title} · ${metric}` : title);
    });
    const rows = projection.Rows.slice(0, MAX_FROZEN_PIVOT_ROWS).map((pivotRow) => {
      const cells = visibleColKeys.flatMap(colKey => projection.MetricConfigs.map((metric, index) => {
        const value = pivotRow.DisplayCellValues.get(colKey)?.[index];
        return value == null ? '—' : DisplayPivotAggregator.FormatValue(value, metric);
      }));
      // Use PivotAggregatorEngine's full RowTotals computed over 100% of columns BEFORE column cap!
      const rawTotal = pivotRow.RowTotals[primaryMetricLabel] ?? null;
      const displayTotal =
        primaryMetricCfg.ShowAs && primaryMetricCfg.ShowAs !== 'value'
          ? (pivotRow.DisplayRowTotals[primaryMetricLabel] ?? rawTotal)
          : rawTotal;
      return {
        Label: pivotRow.RowLabels.join(' / ') || 'Total',
        Cells: cells,
        Total: displayTotal != null ? DisplayPivotAggregator.FormatValue(displayTotal, primaryMetricCfg) : '—',
        RawTotal: rawTotal,
      };
    });

    const rawGrandTotal = projection.GrandTotals[primaryMetricLabel] ?? null;
    const displayGrandTotal =
      primaryMetricCfg.ShowAs && primaryMetricCfg.ShowAs !== 'value'
        ? (projection.DisplayGrandTotals[primaryMetricLabel] ?? rawGrandTotal)
        : rawGrandTotal;
    const firstRowField = rowFields[0] ?? '';
    const matchedRowCol = snap.Columns.find((c) => c.Name.toLowerCase() === firstRowField.toLowerCase());

    return {
      RowLabel: matchedRowCol?.DisplayName || firstRowField || 'Row',
      ColHeaders: colHeaders,
      TruncatedColumnCount: truncatedColumnCount,
      Rows: rows,
      GrandTotal: displayGrandTotal != null ? DisplayPivotAggregator.FormatValue(displayGrandTotal, primaryMetricCfg) : '—',
      RawGrandTotal: rawGrandTotal,
    };
  }

  public OnRefreshClick(): void {
    const delegated = this.refreshTrigger > 0 && this.RefreshRequested.observed;
    this.RefreshRequested.emit();
    if (!delegated && this.EffectiveDisplayMode === 'live') {
      this.loadTargetIfNeeded(true);
    }
  }

  public OnDisplayModeSelect(mode: EmbedDisplayMode): void {
    if (this._presentationMode) {
      return;
    }
    if (this._spec) {
      this._spec = { ...this._spec, DisplayMode: mode };
    }
    this.DisplayModeChanged.emit(mode);
    this.loadTargetIfNeeded();
    this.cdr.markForCheck();
  }

  public OnViewTypeOverrideSelect(rawValue: string): void {
    const normalized = rawValue ? NormalizeBuiltInViewTypeName(rawValue) : null;
    if (this._spec) {
      this._spec = { ...this._spec, ViewTypeOverride: normalized };
    }
    this.ViewTypeOverrideChanged.emit(normalized);
    this.cdr.markForCheck();
  }

  public OnOpenInTabClick(): void {
    if (!this._spec) {
      return;
    }
    this.OpenInTabRequested.emit({
      SourceKind: this._spec.SourceKind,
      ...(this._spec.SourceKind === 'dashboard_part' ? { DashboardID: this._spec.DashboardID, DashboardPartID: this._spec.DashboardPartID } : {}),
      TargetId: this._spec.TargetId,
      EntityName: this.ResolvedEntityInfo?.Name ?? this._entityName ?? this.EffectiveFrozenSnapshot?.EntityName ?? undefined,
      ArtifactTypeName: this.ResolvedArtifactTypeName || this._artifactTypeName || undefined,
    });
  }

  public OnRemoveClick(): void {
    this.RemoveRequested.emit();
  }

  public OnFreezeClick(): void {
    this.FreezeRequested.emit();
  }

  public OnEntityRecordOpened(event: RecordOpenedEvent): void {
    if (!event?.entity || !event.record) {
      return;
    }
    const compositeKey = CompositeKey.FromEntityRecord(event.entity, event.record);
    this.OpenEntityRecord.emit({ entityName: event.entity.Name, compositeKey });
  }

  public OnReactOpenEntityRecord(event: { entityName: string; key: CompositeKey }): void {
    if (!event?.entityName || !event.key) {
      return;
    }
    this.OpenEntityRecord.emit({ entityName: event.entityName, compositeKey: event.key });
  }

  public OnQueryEntityLinkClick(event: QueryEntityLinkClickEvent): void {
    if (!event?.entityName || !event.recordId) {
      return;
    }
    const entity = this.ProviderToUse?.EntityByName(event.entityName);
    const compositeKey = entity
      ? CompositeKey.FromURLSegment(entity, event.recordId)
      : CompositeKey.FromID(event.recordId); // first-pk-ok: fallback when query link target entity metadata is unavailable
    this.OpenEntityRecord.emit({ entityName: event.entityName, compositeKey });
  }

  public FormatSnapshotCell(value: unknown): string {
    if (value === null || value === undefined) {
      return '—';
    }
    if (typeof value === 'number') {
      return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
    if (typeof value === 'boolean') {
      return value ? 'Yes' : 'No';
    }
    if (value instanceof Date) {
      return value.toLocaleDateString();
    }
    return String(value);
  }

  /** Evaluates circular-reference and max-depth guards independently of data loading (`P1 #6`). */
  private evaluateCycleAndDepthGuards(): boolean {
    this.CycleBlocked = false;
    this.DepthBlocked = false;
    this.CycleGuardMessage = null;

    if (!this._spec) {
      return false;
    }

    const ancestors = this.collectEffectiveAncestors();
    const maxDepth =
      this._spec.MaxDepth && this._spec.MaxDepth > 0
        ? Math.min(this._spec.MaxDepth, MJ_MAX_EMBED_DEPTH)
        : MJ_MAX_EMBED_DEPTH;

    if (this.IsArtifactSource && this._spec.TargetId) {
      const normalizedTarget = this._spec.TargetId.trim().toLowerCase();
      if (normalizedTarget && ancestors.has(normalizedTarget)) {
        this.CycleBlocked = true;
        this.CycleGuardMessage = `Circular embed blocked: this artifact is already open in an ancestor frame (${[...ancestors].join(' → ')}).`;
        return true;
      }
    }

    if (ancestors.size >= maxDepth) {
      this.DepthBlocked = true;
      this.CycleGuardMessage = `Maximum nested embed depth (${maxDepth}) reached. Open this item in a new tab to inspect further.`;
      return true;
    }

    return false;
  }

  /** Runs guards and triggers live source loading ONLY when the effective load key actually changes (`P1 #6`). */
  private loadTargetIfNeeded(force = false): void {
    const blocked = this.evaluateCycleAndDepthGuards();
    if (!this._spec || blocked) {
      this.loadGeneration++;
      this.lastLoadedKey = null;
      this.IsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    // Never fire live network queries when in snapshot, card, or Presentation Mode,
    // and immediately cancel any in-flight live load via monotonic loadGeneration!
    if (this.EffectiveDisplayMode === 'snapshot' || this.EffectiveDisplayMode === 'card') {
      this.loadGeneration++;
      this.lastLoadedKey = null;
      this.IsLoading = false;
      this.ErrorMessage = null;
      this.AccessDenied = false;
      this.LiveProjectedDiagramScene = null;
      this.LiveProjectedDiagramSvgHtml = null;
      this.LiveDiagramSceneResolved?.emit({ Scene: null, ArtifactType: null });
      this.cdr.markForCheck();
      return;
    }

    const nextKey = this.computeEffectiveLoadKey();
    if (!force && nextKey === this.lastLoadedKey) {
      return;
    }
    this.lastLoadedKey = nextKey;
    this.ErrorMessage = null;
    this.AccessDenied = false;
    void this.loadLiveSource(++this.loadGeneration);
  }

  private computeEffectiveLoadKey(): string {
    const s = this._spec;
    return [
      s?.SourceKind ?? '',
      s?.DashboardID ?? '',
      s?.DashboardPartID ?? '',
      (s?.TargetId ?? '').trim().toLowerCase(),
      (s?.VersionId ?? '').trim().toLowerCase(),
      (this._pageID ?? '').trim().toLowerCase(),
      (this._hostArtifactID ?? '').trim().toLowerCase(),
      this.EffectiveDisplayMode,
      s?.ViewTypeOverride ?? '',
      (this._entityName ?? '').trim().toLowerCase(),
      this._viewEntity?.ID ?? '',
      this._artifactVersion?.ID ?? '',
      this._serializedQueryParams,
    ].join('|');
  }

  private async loadLiveSource(gen: number): Promise<void> {
    if (!this._spec) {
      return;
    }
    try {
      this.IsLoading = true;
      this.cdr.markForCheck();

      switch (this._spec.SourceKind) {
        case 'entity_records':
        case 'user_view':
          await this.loadEntityViewSource(gen);
          if (gen === this.loadGeneration && !this.destroyed) this.updateEmbeddedViewConfigs();
          return;
        case 'component_spec': return await this.loadComponentSpecSource(gen);
        case 'artifact': return await this.loadArtifactSource(gen);
        case 'saved_query': return await this.loadSavedQuerySource(gen);
        case 'dashboard_part':
          this.ErrorMessage = 'Live dashboard parts are unsupported in this frame. Use a verified snapshot.';
          return;
        default: {
          const exhaustive: never = this._spec.SourceKind;
          throw new Error(`Unsupported embed source ${exhaustive}`);
        }
      }
    } catch (err) {
      if (gen !== this.loadGeneration || this.destroyed) {
        return;
      }
      LogError(err);
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load embedded content.';
    } finally {
      if (gen === this.loadGeneration && !this.destroyed) {
        this.IsLoading = false;
        // Missing metadata or permission failures prevent the data viewer from mounting at all.
        const missingViewer = (this.IsEntityViewSource && !this.ResolvedEntityInfo) ||
          (this.IsSavedQuerySource && !this.ResolvedQueryId);
        if (missingViewer || this.ErrorMessage) {
          this.emitViewerState(gen, { ErrorMessage: this.ErrorMessage || 'Live data source unavailable.' });
        }
        this.cdr.markForCheck();
      }
    }
  }

  /** Supply a stable input between loads. Never write presentation defaults into a saved view. */
  private updateEmbeddedViewConfigs(): void {
    if (!this.initialized || !this.IsEntityViewSource || this.EffectiveDisplayMode !== 'live') return;
    const compact = this.Compact || !this.ShowHeader;
    if (!compact && !this.EmbeddedViewTypeConfigs) return;

    const types = ['Chart', 'Pivot'].flatMap(type => {
      const id = this.viewTypeIdByName.get(type.toLowerCase());
      return id ? [{ CanonicalId: id, Aliases: [type, `${type}ViewType`] }] : [];
    });
    const entries = NormalizeViewTypeConfigs(this.ResolvedViewEntity?.DisplayStateObject?.viewTypeConfigs, types);
    this.EmbeddedViewTypeConfigs = entries;
    if (!compact) return;

    const byId = new UUIDMap(entries.map(entry => [entry.viewTypeId, entry] as const));
    for (const { CanonicalId: id, Aliases: [type] } of types) {
      const active = byId.Get(id);
      const saved = active?.config ?? {};
      const defaults: ChartViewConfigSpec | PivotViewConfigSpec = type === 'Pivot'
        ? { hideToolbarTitle: true, hideEmptyRows: true }
        : {
            hideSummaryVisually: true,
            legendPosition: 'top',
            ...(saved['chartType'] === 'combo' ? { showPeakCallouts: true, showReferenceLine: true } : {}),
          };
      const config = { ...defaults, ...saved };
      if (active) active.config = config;
      else entries.push({ viewTypeId: id, config });
    }
  }

  private async loadEntityViewSource(gen: number): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider || !this._spec) {
      return;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const user = provider.CurrentUser;

    await this.ensureViewTypesMapLoaded(rv, user);
    if (gen !== this.loadGeneration || this.destroyed) {
      return;
    }

    this.ResolvedViewEntity = null;
    this.ResolvedViewTypeID = null;
    this.ResolvedViewTypeName = null;
    this.ResolvedEntityInfo = null;
    if (this._viewEntity) {
      this.ResolvedViewEntity = this._viewEntity;
      this.ResolvedTitle = this._viewEntity.Name || this.ResolvedTitle;
      this.ResolvedViewTypeID = this._viewEntity.ViewTypeID ?? null;
      this.ResolvedViewTypeName = this.lookupViewTypeName(this.ResolvedViewTypeID);
      const ent =
        provider.Entities.find((e) => UUIDsEqual(e.ID, this._viewEntity!.EntityID)) ??
        (this._entityName ? provider.EntityByName(this._entityName) : undefined);
      this.ResolvedEntityInfo = ent ?? null;
      return;
    }

    if (this._spec.SourceKind === 'user_view' && this._spec.TargetId) {
      const viewRes = await rv.RunView<MJUserViewEntityExtended>(
        {
          EntityName: 'MJ: User Views',
          ExtraFilter: `ID='${EscapeSQLString(this._spec.TargetId)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      );
      if (gen !== this.loadGeneration || this.destroyed) {
        return;
      }
      if (viewRes.Success && viewRes.Results && viewRes.Results.length > 0) {
        const viewEnt = viewRes.Results[0];
        this.ResolvedViewEntity = viewEnt;
        this.ResolvedTitle = viewEnt.Name;
        this.ResolvedViewTypeID = viewEnt.ViewTypeID ?? null;
        this.ResolvedViewTypeName = this.lookupViewTypeName(this.ResolvedViewTypeID);
        const entityInfo =
          provider.Entities.find((e) => UUIDsEqual(e.ID, viewEnt.EntityID)) ??
          (this._entityName ? provider.EntityByName(this._entityName) : undefined);
        this.ResolvedEntityInfo = entityInfo ?? null;
        if (entityInfo && !entityInfo.GetUserPermisions(user)?.CanRead) {
          this.AccessDenied = true;
          this.ErrorMessage = `You do not have permission to read ${entityInfo.DisplayNameOrName}.`;
          this.ResolvedEntityInfo = null;
        }
        return;
      }
    }

    const fallbackEntityName = this._entityName || (this._spec.SourceKind === 'entity_records' ? this._spec.TargetId : '');
    if (fallbackEntityName) {
      const ent = provider.EntityByName(fallbackEntityName);
      if (!ent) {
        this.ErrorMessage = `Entity '${fallbackEntityName}' was not found.`;
        return;
      }
      if (!ent.GetUserPermisions(user)?.CanRead) {
        this.AccessDenied = true;
        this.ErrorMessage = `You do not have permission to read ${ent.DisplayNameOrName}.`;
        return;
      }
      this.ResolvedEntityInfo = ent;
      this.ResolvedTitle = this._spec.TitleOverride || ent.DisplayNameOrName;
    }
  }

  /**
   * Loads `SourceKind === 'component_spec'` from `MJ: Components` (enforcing read permissions & FLS)
   * and parses `Specification` JSON for `<mj-react-component>` (`P1 #15`).
   */
  private async loadComponentSpecSource(gen: number): Promise<void> {
    this.ResolvedComponentSpec = null;
    if (!this._spec) {
      return;
    }
    const provider = this.ProviderToUse;
    const rawTarget = (this._spec.TargetId ?? '').trim();
    if (!provider || !rawTarget) {
      return;
    }
    const user = provider.CurrentUser;
    const compEntityInfo = provider.EntityByName('MJ: Components');
    if (compEntityInfo && !compEntityInfo.GetUserPermisions(user)?.CanRead) {
      this.AccessDenied = true;
      this.ErrorMessage = `You do not have permission to read ${compEntityInfo.DisplayNameOrName}.`;
      return;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const safeTarget = EscapeSQLString(rawTarget);
    const filter = UUID_PATTERN.test(rawTarget) ? `ID='${safeTarget}'` : `Name='${safeTarget}'`;
    const compRes = await rv.RunView<{
      ID?: string;
      Name?: string;
      Title?: string | null;
      Specification?: string | null;
    }>(
      {
        EntityName: 'MJ: Components',
        ExtraFilter: filter,
        Fields: ['ID', 'Name', 'Title', 'Specification'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    if (gen !== this.loadGeneration || this.destroyed) {
      return;
    }
    if (!compRes.Success || !compRes.Results || compRes.Results.length === 0) {
      this.ErrorMessage = `Component '${rawTarget}' was not found.`;
      return;
    }

    const row = compRes.Results[0];
    this.ResolvedTitle = this._spec.TitleOverride || row.Title || row.Name || 'Component';
    this.ResolvedArtifactTypeName = 'Component';

    const parsedSpec =
      typeof row.Specification === 'string' && row.Specification.trim().length > 0
        ? SafeJSONParse<ComponentSpec>(row.Specification)
        : null;
    if (!parsedSpec || typeof parsedSpec !== 'object') {
      this.ErrorMessage = `Component '${row.Name || rawTarget}' does not contain a valid Specification.`;
      return;
    }
    this.ResolvedComponentSpec = parsedSpec;
  }

  private async loadArtifactSource(gen: number): Promise<void> {
    if (!this._spec) {
      return;
    }
    this.LiveProjectedDiagramScene = null;
    this.LiveProjectedDiagramSvgHtml = null;
    this.LiveDiagramSceneResolved?.emit({ Scene: null, ArtifactType: null });

    // Never hand raw Workflow or Diagram MJArtifactVersionEntity content into a live plugin viewer;
    // always render protected leaf embeds through a viewer-authorized projected scene (§2.7.1).
    const hintProtectedLeaf = NormalizeProtectedDiagramLeafType(this._artifactTypeName);
    if (this._artifactVersion && !hintProtectedLeaf) {
      this.ResolvedArtifactVersion = this._artifactVersion;
      this.ResolvedArtifactTypeName = this._artifactTypeName || 'Artifact';
      this.ResolvedVersionNumber = this._artifactVersion.VersionNumber ?? null;
      this.ResolvedTitle = this._artifactVersion.Name || this.ResolvedTitle;
      return;
    }

    const provider = this.ProviderToUse;
    if (!provider || !this._spec.TargetId) {
      return;
    }
    const user = provider.CurrentUser;
    const permPromise = ArtifactPermissionEngine.Instance.ResolvePermissions(provider, this._spec.TargetId, user);
    const perms = await this.raceWithTimeout(permPromise, 'Timed out checking permissions for embedded artifact.');
    if (gen !== this.loadGeneration || this.destroyed) {
      return;
    }
    if (!perms.CanRead) {
      this.ResolvedArtifactVersion = null;
      this.AccessDenied = true;
      this.ErrorMessage = perms.Reason || 'You do not have permission to view this embedded artifact.';
      this.LiveDiagramSceneResolved?.emit({
        Scene: null,
        ArtifactType: hintProtectedLeaf,
        AccessDenied: true,
        ErrorMessage: this.ErrorMessage,
      });
      return;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const safeId = EscapeSQLString(this._spec.TargetId);

    // Query ONLY non-content artifact metadata first so raw `MJ: Artifact Versions.Content`
    // is NEVER requested over the network for protected Diagram or Workflow embeds (§2.7.1).
    const artRes = await this.raceWithTimeout(
      rv.RunView<{ ID: string; Name?: string; Type?: string }>(
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `ID='${safeId}'`,
          Fields: ['ID', 'Name', 'Type'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      ),
      'Timed out loading embedded artifact metadata.',
    );
    if (gen !== this.loadGeneration || this.destroyed) {
      return;
    }

    const artRow = artRes.Success ? artRes.Results?.[0] : undefined;
    if (!artRow) {
      this.ResolvedArtifactVersion = null;
      this.ErrorMessage = 'Embedded artifact was not found.';
      return;
    }

    const resolvedType = artRow.Type || this._artifactTypeName || 'Artifact';
    const protectedLeaf = NormalizeProtectedDiagramLeafType(resolvedType);
    if (protectedLeaf) {
      await this.loadProtectedDiagramOrWorkflowScene(gen, protectedLeaf, provider, user, artRow.Name);
      return;
    }

    const versionFilter = this._spec.VersionId
      ? `ArtifactID='${safeId}' AND ID='${EscapeSQLString(this._spec.VersionId)}'`
      : `ArtifactID='${safeId}'`;

    const verRes = await this.raceWithTimeout(
      rv.RunView<MJArtifactVersionEntity>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: versionFilter,
          OrderBy: 'VersionNumber DESC',
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user,
      ),
      'Timed out loading embedded artifact content.',
    );
    if (gen !== this.loadGeneration || this.destroyed) {
      return;
    }

    const verEntity = verRes.Success ? verRes.Results?.[0] : undefined;
    if (!verEntity) {
      this.ResolvedArtifactVersion = null;
      this.ErrorMessage = 'Embedded artifact or version was not found.';
      return;
    }

    this.ResolvedTitle = artRow.Name || verEntity.Name || 'Embedded Artifact';
    this.ResolvedArtifactTypeName = resolvedType;
    this.ResolvedVersionNumber = verEntity.VersionNumber ?? null;
    this.ResolvedArtifactVersion = verEntity;
  }

  /**
   * Loads a viewer-authorized server-projected closed scene for live Diagram and Workflow embeds
   * without ever requesting raw `MJ: Artifact Versions.Content` from the browser (§2.7.1).
   */
  private async loadProtectedDiagramOrWorkflowScene(
    gen: number,
    leaf: ProtectedDiagramLeafType,
    provider: IMetadataProvider,
    user: UserInfo,
    artifactName?: string,
  ): Promise<void> {
    if (!this._spec?.TargetId) {
      return;
    }
    this.ResolvedArtifactVersion = null;
    const requestedPageId =
      leaf === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : (this._pageID ?? undefined);
    const liveBlockSpec: DocumentBlockSpec = {
      BlockID: `embed-${this._spec.TargetId}`,
      Kind: 'Artifact',
      Mode: 'Live',
      Title: this._spec.TitleOverride || artifactName || leaf,
      ArtifactID: this._spec.TargetId,
      ArtifactType: leaf,
      VersionID: this._spec.VersionId ?? null,
      ...(requestedPageId ? { PageID: requestedPageId } : {}),
      EmbedMode: 'Link',
    };

    let execResult: DocumentBlockExecutionResult | null = null;
    if (isGraphQLEmbedProvider(provider)) {
      if (!this._hostArtifactID) {
        this.ErrorMessage = `Host artifact binding is required to load live ${leaf} preview from server.`;
        return;
      }
      const gqlRes = await this.raceWithTimeout(
        provider.ExecuteGQL(EXECUTE_DOCUMENT_LIVE_BLOCK_EMBED_QUERY, {
          specJson: JSON.stringify(liveBlockSpec),
          hostArtifactId: this._hostArtifactID,
        }),
        `Timed out loading projected ${leaf} preview from server.`,
      );
      if (gen !== this.loadGeneration || this.destroyed) {
        return;
      }
      const payload = gqlRes?.ExecuteDocumentLiveBlock;
      if (!payload) {
        this.ErrorMessage = `Server did not return a projected ${leaf} preview.`;
        return;
      }
      if (payload.AccessDenied) {
        this.AccessDenied = true;
        this.ErrorMessage = payload.ErrorMessage || `Access denied reading embedded ${leaf}.`;
        this.LiveDiagramSceneResolved?.emit({
          Scene: null,
          ArtifactType: leaf,
          AccessDenied: true,
          ErrorMessage: this.ErrorMessage,
        });
        return;
      }
      if (!payload.Success) {
        this.ErrorMessage = payload.ErrorMessage || `Failed to load projected ${leaf} preview.`;
        this.LiveDiagramSceneResolved?.emit({
          Scene: null,
          ArtifactType: leaf,
          ErrorMessage: this.ErrorMessage,
        });
        return;
      }
      execResult = payload.ResultJSON ? SafeJSONParse<DocumentBlockExecutionResult>(payload.ResultJSON) : null;
    } else {
      execResult = await this.raceWithTimeout(
        DocumentLiveBlockEngine.Instance.ExecuteBlock(
          liveBlockSpec,
          user,
          provider,
          undefined,
          this._hostArtifactID,
        ),
        `Timed out projecting embedded ${leaf} preview.`,
      );
      if (gen !== this.loadGeneration || this.destroyed) {
        return;
      }
    }

    if (!execResult) {
      this.ErrorMessage = `Projected ${leaf} preview payload was empty.`;
      return;
    }
    if (execResult.AccessDenied) {
      this.AccessDenied = true;
      this.ErrorMessage = execResult.ErrorMessage || `You do not have permission to view this embedded ${leaf}.`;
      this.LiveDiagramSceneResolved?.emit({
        Scene: null,
        ArtifactType: leaf,
        AccessDenied: true,
        ErrorMessage: this.ErrorMessage,
      });
      return;
    }
    if (!execResult.Success || !execResult.ArtifactContent) {
      this.ErrorMessage = execResult.ErrorMessage || `Unable to project embedded ${leaf} preview.`;
      this.LiveDiagramSceneResolved?.emit({
        Scene: null,
        ArtifactType: leaf,
        ErrorMessage: this.ErrorMessage,
      });
      return;
    }

    const sceneCheck = ValidateProjectedFrozenDiagramScene(execResult.ArtifactContent, {
      SourceType: leaf,
      SourceArtifactID: this._spec.TargetId,
      ...(this._spec.VersionId ? { SourceVersionID: this._spec.VersionId } : {}),
      ...(requestedPageId ? { PageID: requestedPageId } : {}),
    });
    if (!sceneCheck.Valid || !sceneCheck.Scene) {
      this.ErrorMessage =
        sceneCheck.ErrorMessage || `Embedded ${leaf} projection failed closed scene validation.`;
      return;
    }

    this.ResolvedTitle =
      this._spec.TitleOverride || execResult.ArtifactName || artifactName || sceneCheck.Scene.Title || leaf;
    this.ResolvedArtifactTypeName = sceneCheck.Scene.SourceType;
    this.ResolvedVersionNumber = execResult.ArtifactVersionNumber ?? null;
    this.LiveProjectedDiagramScene = sceneCheck.Scene;
    this.LiveDiagramSceneResolved?.emit({
      Scene: sceneCheck.Scene,
      ArtifactType: sceneCheck.Scene.SourceType,
    });
    const safeSvg = SanitizeSvgForSandboxedFrame(
      RenderProjectedFrozenSceneToSvg(sceneCheck.Scene, { IncludeDimensions: false }),
    );
    this.LiveProjectedDiagramSvgHtml = this.sanitizer.bypassSecurityTrustHtml(safeSvg);
    this.OnViewerCompleted(gen, sceneCheck.Scene.Nodes.length);
  }

  private raceWithTimeout<T>(promise: Promise<T>, message: string): Promise<T> {
    const ms = this._liveLoadTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | null = null;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]).finally(() => {
      if (timer !== null) {
        clearTimeout(timer);
      }
    });
  }

  /**
   * Resolves `SourceKind === 'saved_query'` targets: passes UUID IDs directly and resolves
   * name-only query references via `QueryEngine` or `RunView('MJ: Queries')` before mounting
   * `<mj-query-viewer>` (`P1 #15`).
   */
  private async loadSavedQuerySource(gen: number): Promise<void> {
    if (!this._spec) {
      this.ResolvedQueryId = null;
      return;
    }
    const rawTarget = (this._spec.TargetId ?? '').trim();
    if (!rawTarget) {
      this.ResolvedQueryId = null;
      return;
    }
    if (UUID_PATTERN.test(rawTarget)) {
      this.ResolvedQueryId = rawTarget;
      this.ResolvedTitle = this._spec.TitleOverride || this.ResolvedTitle || 'Saved Query';
      return;
    }

    const provider = this.ProviderToUse;
    if (!provider) {
      this.ResolvedQueryId = null;
      this.ErrorMessage = `Cannot resolve saved query '${rawTarget}': metadata provider unavailable.`;
      return;
    }

    // 1. Check already-loaded QueryEngine metadata for a matching Name or ID
    const lowerTarget = rawTarget.toLowerCase();
    try {
      const engine = QueryEngine.GetProviderInstance(provider, QueryEngine) as QueryEngine;
      const matched = engine?.Queries?.find(
        (q) => UUIDsEqual(q.ID, rawTarget) || q.Name.trim().toLowerCase() === lowerTarget,
      );
      if (matched) {
        this.ResolvedQueryId = matched.ID;
        this.ResolvedTitle = this._spec.TitleOverride || matched.Name;
        return;
      }
    } catch {
      // Fall through to RunView lookup when QueryEngine is not initialized
    }

    // 2. Resolve by Name via RunView('MJ: Queries') as the current user
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID?: string; Name?: string }>(
      {
        EntityName: 'MJ: Queries',
        ExtraFilter: `Name='${EscapeSQLString(rawTarget)}'`,
        Fields: ['ID', 'Name'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      provider.CurrentUser,
    );
    if (gen !== this.loadGeneration || this.destroyed) {
      return;
    }

    const found = res.Success && res.Results && res.Results.length > 0 ? res.Results[0] : undefined;
    if (found?.ID) {
      this.ResolvedQueryId = found.ID;
      this.ResolvedTitle = this._spec.TitleOverride || found.Name || rawTarget;
      return;
    }

    this.ResolvedQueryId = null;
    this.ErrorMessage = `Saved query '${rawTarget}' was not found.`;
  }

  private async ensureViewTypesMapLoaded(rv: RunView, user: typeof this.ProviderToUse.CurrentUser): Promise<void> {
    if (this.viewTypeIdByName.size > 0) {
      return;
    }
    const res = await rv.RunView<{ ID: string; Name: string }>(
      {
        EntityName: 'MJ: View Types',
        Fields: ['ID', 'Name'],
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success || !res.Results) {
      return;
    }
    for (const row of res.Results) {
      const canonical = NormalizeBuiltInViewTypeName(row.Name);
      if (row.ID && canonical) {
        this.viewTypeIdByName.set(canonical.toLowerCase(), row.ID);
        this.viewTypeNameById.set(row.ID.trim().toLowerCase(), canonical);
      }
    }
  }

  private lookupViewTypeName(viewTypeId: string | null | undefined): BuiltInViewTypeName | null {
    if (!viewTypeId) {
      return null;
    }
    return this.viewTypeNameById.get(viewTypeId.trim().toLowerCase()) ?? null;
  }

  private invalidateSnapshotProjectionCache(): void {
    this.cachedProjectedSnapKey = '';
  }

  private ensureSnapshotProjected(): void {
    const snap = this._frozenSnapshot;
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    const entityName = snap?.EntityName || this._entityName;
    const entity = entityName && snap ? provider?.EntityByName?.(entityName) : undefined;
    const denied = entity?.EffectiveReadFieldSecurityApplies && user ? [...entity.GetEffectiveDeniedReadFields(user)] : [];
    const key = JSON.stringify([
      this._entityName,
      this._spec?.SourceKind,
      this._spec?.TargetId,
      this._spec?.VersionId,
      this._pageID,
      this._hostArtifactID,
      this._artifactTypeName,
      this._snapshotVerified,
      user?.ID,
      entity?.Name,
      denied,
    ]);

    if (key === this.cachedProjectedSnapKey && provider === this.projectedProvider) {
      return;
    }
    this.projectedProvider = provider;
    this.cachedProjectedSnapKey = key;
    this.projectionGeneration++;
    this.cachedFrozenDiagramScene = null;
    this.cachedFrozenDiagramSvgHtml = null;

    if (!snap) {
      this.cachedProjectedSnap = null;
      this.cachedSnapshotProjectionError = null;
      return;
    }

    const isProtectedDiagram = IsProtectedDiagramArtifactBlock({
      Kind: this.IsArtifactSource ? 'Artifact' : 'EntityView',
      ArtifactType: this._artifactTypeName ?? snap.ArtifactTypeSnapshot ?? undefined,
      FrozenSnapshot: snap,
    });
    if (isProtectedDiagram) {
      // Never treat browser-side parse as proof: require server verification (`SnapshotVerified === true`)
      // and valid closed projected scene matching pinned outer selectors (§2.7.3).
      if (this._snapshotVerified !== true) {
        this.cachedProjectedSnap = null;
        this.cachedSnapshotProjectionError =
          'Frozen Diagram/Workflow snapshot requires server HMAC verification before rendering.';
        return;
      }
      if (!this._hostArtifactID) {
        this.cachedProjectedSnap = null;
        this.cachedSnapshotProjectionError =
          'Host artifact binding is required to display a frozen Diagram or Workflow snapshot.';
        return;
      }
      if (snap.Binding?.ArtifactID && !UUIDsEqual(snap.Binding.ArtifactID, this._hostArtifactID)) {
        this.cachedProjectedSnap = null;
        this.cachedSnapshotProjectionError =
          'Frozen Diagram/Workflow snapshot host binding does not match the current host artifact.';
        return;
      }
      if (snap.Columns.length > 0 || snap.Rows.length > 0 || snap.TotalRowCount !== 0) {
        this.cachedProjectedSnap = null;
        this.cachedSnapshotProjectionError =
          'Frozen Diagram/Workflow snapshot carries unexpected tabular data and requires refreeze.';
        return;
      }
      const expectedLeaf = NormalizeProtectedDiagramLeafType(snap.ArtifactTypeSnapshot ?? this._artifactTypeName);
      if (!expectedLeaf) {
        this.cachedProjectedSnap = null;
        this.cachedSnapshotProjectionError =
          'Frozen Diagram/Workflow snapshot is missing authoritative type metadata.';
        return;
      }
      const sceneValidation = ValidateProjectedFrozenDiagramScene(snap.ArtifactContentSnapshot, {
        SourceType: expectedLeaf,
        SourceArtifactID: this._spec?.TargetId || undefined,
        SourceVersionID: this._spec?.VersionId || undefined,
        PageID: this._pageID || undefined,
      });
      if (!sceneValidation.Valid || !sceneValidation.Scene) {
        this.cachedProjectedSnap = null;
        this.cachedSnapshotProjectionError =
          sceneValidation.ErrorMessage ?? 'Frozen Diagram/Workflow scene is invalid or unprojected and requires authorized refreeze.';
        return;
      }
      this.cachedProjectedSnap = {
        ...snap,
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContentSnapshot: JSON.stringify(sceneValidation.Scene),
      };
      this.cachedFrozenDiagramScene = sceneValidation.Scene;
      const safeSvg = SanitizeSvgForSandboxedFrame(
        RenderProjectedFrozenSceneToSvg(sceneValidation.Scene, { IncludeDimensions: false }),
      );
      this.cachedFrozenDiagramSvgHtml = this.sanitizer.bypassSecurityTrustHtml(safeSvg);
      this.cachedSnapshotProjectionError = null;
      return;
    }

    const isEntityBacked = this.IsEntityViewSource || Boolean(snap.EntityName?.trim());
    if (!isEntityBacked) {
      this.cachedProjectedSnap = snap;
      this.cachedSnapshotProjectionError = null;
      return;
    }

    const projection = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
      {
        Kind: 'EntityView',
        EntityName: this._entityName ?? undefined,
        ViewID: this._spec?.SourceKind === 'user_view' ? this._spec.TargetId : undefined,
        FrozenSnapshot: snap,
      },
      user,
      provider,
      this._hostArtifactID,
    );
    this.cachedProjectedSnap = projection.Snapshot;
    this.cachedSnapshotProjectionError = projection.Allowed
      ? null
      : (projection.ErrorMessage ?? 'Cannot enforce field-level security on frozen snapshot.');
  }

  private resolveSnapshotSecurityContext(snap: FrozenBlockSnapshot): {
    entityInfo: EntityInfo | null;
    user: UserInfo | null;
  } {
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser ?? null;
    const entityName = (snap.EntityName ?? '').trim();
    const entityInfo =
      entityName && provider && typeof provider.EntityByName === 'function'
        ? (provider.EntityByName(entityName) ?? null)
        : null;
    return { entityInfo, user };
  }

  private extractSignedDisplayStateConfig<T extends object>(
    snap: FrozenBlockSnapshot,
    viewType: 'Chart' | 'Kanban' | 'Pivot',
  ): T | null {
    const raw = snap.DisplayState;
    if (!raw) {
      return null;
    }
    const parsed: RawDisplayStateRecord | null =
      typeof raw === 'string'
        ? SafeJSONParse<RawDisplayStateRecord>(raw)
        : typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as RawDisplayStateRecord)
          : null;
    if (!parsed) {
      return null;
    }

    const vtc = parsed['viewTypeConfigs'];
    const entries: DisplayStateEntry[] = [];
    if (Array.isArray(vtc)) {
      for (const entry of vtc) {
        if (entry && typeof entry === 'object') entries.push(entry as DisplayStateEntry);
      }
    } else if (vtc && typeof vtc === 'object') {
      for (const [key, value] of Object.entries(vtc)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const entry = value as DisplayStateEntry;
        entries.push({
          viewTypeId: entry.viewTypeId ?? key,
          viewTypeName: entry.viewTypeName ?? key.replace(/ViewType$/i, ''),
          config: entry.config ?? (value as RawDisplayStateRecord),
        });
      }
    }

    // An override retains the original view ID. Only prefer that ID when its
    // saved type matches, and never let an empty Grid config mask a real metric.
    const mappedId = this.viewTypeIdByName.get(viewType.toLowerCase());
    const targetId = mappedId ?? (NormalizeBuiltInViewTypeName(snap.ViewTypeName) === viewType ? snap.ViewTypeID : undefined);
    const candidates = entries.filter(entry => this.matchesViewTypeConfigShape(entry?.config, viewType));
    // A fresh frozen frame has no ID map. Prefer a canonical config over legacy name aliases.
    const canonical = !mappedId && viewType !== 'Kanban'
      ? candidates.find(entry => typeof entry.viewTypeId === 'string' && UUID_PATTERN.test(entry.viewTypeId))
      : undefined;
    const exact = candidates.find(entry => targetId && typeof entry.viewTypeId === 'string' && UUIDsEqual(entry.viewTypeId, targetId));
    const matched = (exact && targetId && UUID_PATTERN.test(targetId) ? exact : canonical) ?? exact ??
      candidates.find(entry => typeof entry.viewTypeName === 'string' && NormalizeBuiltInViewTypeName(entry.viewTypeName) === viewType) ??
      candidates[0];
    if (matched?.config) return matched.config as T;

    if (this.matchesViewTypeConfigShape(parsed, viewType)) {
      return parsed as T;
    }
    return null;
  }

  private matchesViewTypeConfigShape(
    obj: RawDisplayStateRecord | undefined,
    viewType: 'Chart' | 'Kanban' | 'Pivot',
  ): boolean {
    if (!obj || typeof obj !== 'object') {
      return false;
    }
    if (viewType === 'Chart') {
      return 'chartType' in obj || 'categoryField' in obj || 'valueField' in obj || 'secondaryValueField' in obj ||
        ('groupByField' in obj && 'op' in obj);
    }
    if (viewType === 'Kanban') {
      return 'groupByField' in obj || 'wipLimits' in obj || 'swimlaneField' in obj;
    }
    return Array.isArray(obj['rowFields']) || Array.isArray(obj['columnFields']) || Array.isArray(obj['rows']) ||
      Array.isArray(obj['values']) || 'measureField' in obj;
  }

  private areNormalizedSetsEqual(
    a: ReadonlySet<string> | null,
    b: ReadonlySet<string> | null,
  ): boolean {
    if (a === b) {
      return true;
    }
    const normA = new Set<string>();
    if (a) {
      for (const id of a) {
        const trimmed = id.trim().toLowerCase();
        if (trimmed) normA.add(trimmed);
      }
    }
    const normB = new Set<string>();
    if (b) {
      for (const id of b) {
        const trimmed = id.trim().toLowerCase();
        if (trimmed) normB.add(trimmed);
      }
    }
    if (normA.size !== normB.size) {
      return false;
    }
    for (const id of normA) {
      if (!normB.has(id)) {
        return false;
      }
    }
    return true;
  }

  private serializeQueryParams(params: BlockRecord | null): string {
    if (!params) {
      return '';
    }
    const keys = Object.keys(params).sort();
    const ordered: BlockRecord = {};
    for (const k of keys) {
      ordered[k] = params[k];
    }
    return JSON.stringify(ordered);
  }

  private convertToQueryParameterValues(params: BlockRecord | null): QueryParameterValues | null {
    if (!params) {
      return null;
    }
    const out: QueryParameterValues = {};
    let hasAny = false;
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) {
        continue;
      }
      hasAny = true;
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        value instanceof Date
      ) {
        out[key] = value;
      } else if (Array.isArray(value)) {
        out[key] = value.map((item) => String(item));
      } else {
        out[key] = JSON.stringify(value);
      }
    }
    return hasAny ? out : null;
  }

  private collectEffectiveAncestors(): Set<string> {
    const ancestors = new Set<string>();
    if (this.parentAncestors) {
      for (const id of this.parentAncestors) {
        const normalized = id.trim().toLowerCase();
        if (normalized) {
          ancestors.add(normalized);
        }
      }
    }
    if (this._ancestorArtifactIDs) {
      for (const id of this._ancestorArtifactIDs) {
        const normalized = id.trim().toLowerCase();
        if (normalized) {
          ancestors.add(normalized);
        }
      }
    }
    return ancestors;
  }

  private getIconForViewType(viewType: BuiltInViewTypeName): string {
    switch (viewType) {
      case 'Chart':
        return 'fa-solid fa-chart-column';
      case 'Pivot':
        return 'fa-solid fa-table-cells';
      case 'Kanban':
        return 'fa-solid fa-columns';
      case 'Cards':
        return 'fa-solid fa-grip';
      case 'Timeline':
        return 'fa-solid fa-timeline';
      case 'Map':
        return 'fa-solid fa-map-location-dot';
      case 'Calendar':
        return 'fa-solid fa-calendar-days';
      case 'Cluster':
        return 'fa-solid fa-circle-nodes';
      case 'TagCloud':
        return 'fa-solid fa-cloud';
      case 'Grid':
      default:
        return 'fa-solid fa-table';
    }
  }

  private formatCompactNumber(val: number): string {
    if (Math.abs(val) >= 1_000_000) {
      return `${(val / 1_000_000).toFixed(1)}M`;
    }
    if (Math.abs(val) >= 1_000) {
      return `${(val / 1_000).toFixed(1)}K`;
    }
    return Number.isInteger(val) ? val.toLocaleString() : val.toFixed(1);
  }
}
