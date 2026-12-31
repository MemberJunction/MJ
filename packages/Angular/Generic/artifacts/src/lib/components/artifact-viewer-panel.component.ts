import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ViewChild, ChangeDetectorRef, HostListener, inject, Type } from '@angular/core';
import { ComputeDiagramRevision, ImportDiagramFromJson } from '@memberjunction/diagram-core';
import type { ArtifactPageSource } from './publish-artifact-to-page/publish-artifact-to-page-dialog.component';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { UserInfo, RunView, RunViewParams, RunViewResult, IRunViewProvider, IMetadataProvider, LogError, CompositeKey, DataSnapshot } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { PrintHtmlInSandboxedIframe } from '../utils/html-sandbox.util';
import { EscapeSQLString, ParseJSONRecursive, ParseJSONOptions, UUIDsEqual } from '@memberjunction/global';
import {
  ArtifactMetadataEngine,
  BuildArtifactPreviewSnapshot,
  BuildArtifactVersionConfigurationWithPreview,
  BuildSvgThumbnailDataUrl,
  ConversationEngine,
  CreateGuestShareLinkOperation,
  GetConnectedDriveLinkFromConfig,
  GetGuestShareLinksFromConfig,
  MarkGuestShareLinkRevokedInConfig,
  MergeArtifactVersionPreviewConfig,
  MJArtifactEntity,
  MJArtifactTypeEntity,
  MJArtifactUseEntity,
  MJArtifactVersionAttributeEntity,
  MJArtifactVersionEntity,
  MJCollectionArtifactEntity,
  MJCollectionEntity,
  MJConversationDetailArtifactEntity,
  MJConversationDetailEntity,
  MJConversationEntity,
  ParseArtifactVersionConfiguration,
  GraphEngine,
  RelationGraphNames,
  ResolveArtifactTypeThumbnailPolicy,
  RevokeGuestShareLinkOperation,
  UpsertGuestShareLinkInConfig,
  type ArtifactPreviewSnapshot,
  type ArtifactTypeThumbnailPolicy,
  type ConnectedDriveLinkMetadata,
  type ConversationScope,
  type GuestShareLinkRecord,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { ArtifactTypePluginViewerComponent } from './artifact-type-plugin-viewer.component';
import { type ArtifactRelatedSelection } from './artifact-related-panel.component';
import {
  ArtifactExportOption,
  ArtifactNavigationAnchor,
  ArtifactSelectionAnchor,
  ArtifactViewerTab,
  ArtifactViewerViewMode,
  IArtifactVersionDiffViewer,
  NavigationRequest,
  PreVerifiedFrozenSnapshotMap,
} from './base-artifact-viewer.component';
import { ArtifactIconService } from '../services/artifact-icon.service';
import { ArtifactFileService } from '../services/artifact-file.service';
import {
  DocumentCollaborationService,
  type LivingReportScheduleSummary,
} from '../services/document-collaboration.service';
import {
  type MediaStudioGenerationRequestEvent,
  type MediaStudioPublishResult,
} from './plugins/media-studio/media-studio.types';
import { IsMediaArtifactTypeName } from '@memberjunction/artifacts-core';
import { RecentAccessService } from '@memberjunction/ng-shared-generic';

/** Emitted after any plugin save, server collaboration save, or version restore produces a persisted version. */
export interface ArtifactVersionSavedEvent {
  ArtifactID: string;
  VersionID?: string;
  VersionNumber: number;
  Configuration?: string | null;
  PreviewSnapshot?: ArtifactPreviewSnapshot | null;
  ThumbnailDataUrl?: string | null;
  UpdatedAt: Date;
}

/** Fields of the version list query: version metadata without Content. */
const VERSION_LIST_FIELDS = [
  'ID',
  'ArtifactID',
  'VersionNumber',
  'Name',
  'Description',
  'Comments',
  'Configuration',
  'UserID',
  'User',
  'ContentHash',
  '__mj_CreatedAt',
  '__mj_UpdatedAt',
];

/** A row of the version list read: version metadata without Content. The ID-only read fills ID alone. */
type ArtifactVersionListRow = Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'VersionNumber' | 'Name' | 'Description' | '__mj_CreatedAt' | '__mj_UpdatedAt'>;

/** A row of the collection read keyed by version. */
type CollectionArtifactRow = Pick<MJCollectionArtifactEntity, 'ID' | 'CollectionID' | 'ArtifactVersionID' | 'Sequence'>;

/** A row of the conversation link read keyed by version. */
type ConversationLinkRow = Pick<MJConversationDetailArtifactEntity, 'ID' | 'ConversationDetailID' | 'ArtifactVersionID'>;

/** Summary row for `MJ: Collections`. */
type CollectionRow = Pick<MJCollectionEntity, 'ID' | 'Name' | 'OwnerID' | 'Description'>;

/** A pre-fetched batch result handed to the collection and links processors. */
type ChildRowsResult<T extends object = CollectionArtifactRow | ConversationLinkRow> = { Success: boolean; Results: T[] };

/**
 * `ArtifactVersionID IN ('…','…')` over version IDs the client already holds, or null when there
 * are none. The rows of an entity keyed by version are filtered this way, not with a subquery on
 * the Artifact Versions base view: the API refuses a client filter that reads a base view the
 * user's read of is row-level-security filtered, and that refusal fails the whole batch.
 */
function buildVersionIdFilter(versionIds: readonly string[]): string | null {
  if (versionIds.length === 0) {
    return null;
  }
  return `ArtifactVersionID IN (${versionIds.map(id => `'${EscapeSQLString(id)}'`).join(',')})`;
}

/** The IDs of the rows of a version read, without any that came back empty. */
function versionIdsOf(rows: readonly Pick<MJArtifactVersionEntity, 'ID'>[]): string[] {
  return rows.map(row => row.ID).filter(id => !!id);
}

/** Normalizes query rows carrying `ID` into a lowercase ID set for branch-scope checks. */
function toLowerIdSet(rows: ReadonlyArray<{ ID?: string }>): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    const id = typeof row.ID === 'string' ? row.ID.trim().toLowerCase() : '';
    if (id) {
      ids.add(id);
    }
  }
  return ids;
}

/**
 * Dropdown labels for the versions visible in a conversation scope, by VersionNumber. In ascending
 * order, a version whose number is not the previous visible number plus one is labelled
 * `v{n} · from v{previous}`; the first version and consecutive versions are `v{n}`.
 */
function buildScopedVersionLabels(versionNumbers: readonly number[]): Map<number, string> {
  const ascending = [...new Set(versionNumbers)].sort((a, b) => a - b);
  const labels = new Map<number, string>();
  let previous: number | null = null;
  for (const n of ascending) {
    labels.set(n, previous !== null && n !== previous + 1 ? `v${n} · from v${previous}` : `v${n}`);
    previous = n;
  }
  return labels;
}

@Component({
  standalone: false,
  selector: 'mj-artifact-viewer-panel',
  templateUrl: './artifact-viewer-panel.component.html',
  styleUrls: ['./artifact-viewer-panel.component.css']
})
export class ArtifactViewerPanelComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private _artifactId!: string;
  private _versionNumber?: number;
  private initialized = false;
  private pendingInputSyncScheduled = false;
  private pendingArtifactReload = false;
  private pendingVersionSwitch: number | undefined = undefined;

  @Input() set artifactId(value: string) {
    const changed = this._artifactId !== value;
    if (this.initialized && changed) {
      this.flushActivePluginPendingCommit();
    }
    this._artifactId = value;
    if (this.initialized && changed) {
      this.pendingArtifactReload = true;
      this.scheduleInputSync();
    }
  }
  get artifactId(): string {
    return this._artifactId;
  }

  @Input() CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() EnvironmentId!: string;

  /** @deprecated Use {@link EnvironmentId}. */
  @Input() set environmentId(value: string) {
    this.EnvironmentId = value;
  }
  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
  }

  @Input() set VersionNumber(value: number | undefined) {
    const changed = this._versionNumber !== value;
    this._versionNumber = value;
    if (this.initialized && changed && value != null) {
      this.pendingVersionSwitch = value;
      this.scheduleInputSync();
    }
  }
  get VersionNumber(): number | undefined {
    return this._versionNumber;
  }

  /** @deprecated Use {@link VersionNumber}. */
  @Input() set versionNumber(value: number | undefined) {
    this.VersionNumber = value;
  }
  /** @deprecated Use {@link VersionNumber}. */
  get versionNumber(): number | undefined {
    return this.VersionNumber;
  } // Version to display
  @Input() ShowSaveToCollection: boolean = true;

  /** @deprecated Use {@link ShowSaveToCollection}. */
  @Input() set showSaveToCollection(value: boolean) {
    this.ShowSaveToCollection = value;
  }
  /** @deprecated Use {@link ShowSaveToCollection}. */
  get showSaveToCollection(): boolean {
    return this.ShowSaveToCollection;
  } // Control whether Save to Collection button is shown
  @Input() ShowHeader: boolean = true;

  /** @deprecated Use {@link ShowHeader}. */
  @Input() set showHeader(value: boolean) {
    this.ShowHeader = value;
  }
  /** @deprecated Use {@link ShowHeader}. */
  get showHeader(): boolean {
    return this.ShowHeader;
  } // Control whether the header section is shown
  @Input() ShowTabs: boolean = true;

  /** @deprecated Use {@link ShowTabs}. */
  @Input() set showTabs(value: boolean) {
    this.ShowTabs = value;
  }
  /** @deprecated Use {@link ShowTabs}. */
  get showTabs(): boolean {
    return this.ShowTabs;
  } // Control whether the tab navigation is shown (false = show only Display tab content)
  @Input() ShowCloseButton: boolean = true;

  /** @deprecated Use {@link ShowCloseButton}. */
  @Input() set showCloseButton(value: boolean) {
    this.ShowCloseButton = value;
  }
  /** @deprecated Use {@link ShowCloseButton}. */
  get showCloseButton(): boolean {
    return this.ShowCloseButton;
  } // Control whether the close button is shown in header
  @Input() ShowMaximizeButton: boolean = true;

  /** @deprecated Use {@link ShowMaximizeButton}. */
  @Input() set showMaximizeButton(value: boolean) {
    this.ShowMaximizeButton = value;
  }
  /** @deprecated Use {@link ShowMaximizeButton}. */
  get showMaximizeButton(): boolean {
    return this.ShowMaximizeButton;
  } // Control whether the maximize/restore button is shown in header
  @Input() RefreshTrigger?: Subject<{artifactId: string; versionNumber: number}>;

  /** @deprecated Use {@link RefreshTrigger}. */
  @Input() set refreshTrigger(value: Subject<{artifactId: string; versionNumber: number}> | undefined) {
    this.RefreshTrigger = value;
  }
  /** @deprecated Use {@link RefreshTrigger}. */
  get refreshTrigger(): Subject<{artifactId: string; versionNumber: number}> | undefined {
    return this.RefreshTrigger;
  }
  @Input() ViewContext: 'conversation' | 'collection' | null = null;

  /** @deprecated Use {@link ViewContext}. */
  @Input() set viewContext(value: 'conversation' | 'collection' | null) {
    this.ViewContext = value;
  }
  /** @deprecated Use {@link ViewContext}. */
  get viewContext(): 'conversation' | 'collection' | null {
    return this.ViewContext;
  } // Where artifact is being viewed

  /**
   * The conversation path whose versions the viewer lists. With a scope, the version list holds
   * the versions linked from a message on that path plus versions made outside any conversation;
   * null lists every version. Ignored in collection context.
   */
  @Input() Scope: ConversationScope | null = null;
  @Input() ContextCollectionId?: string;

  /** @deprecated Use {@link ContextCollectionId}. */
  @Input() set contextCollectionId(value: string | undefined) {
    this.ContextCollectionId = value;
  }
  /** @deprecated Use {@link ContextCollectionId}. */
  get contextCollectionId(): string | undefined {
    return this.ContextCollectionId;
  } // If viewing in collection, which collection
  private _canShare?: boolean;
  @Input()
  set canShare(value: boolean | undefined) {
    this._canShare = value;
    this.syncPluginShareCapability();
  }
  get canShare(): boolean | undefined {
    return this._canShare;
  } // Whether user can share this artifact
  private _canEdit = false; // Default read-only unless explicitly granted edit permission
  @Input()
  set canEdit(value: boolean) {
    const normalized = Boolean(value);
    const prev = this._canEdit;
    this._canEdit = normalized;
    if (!normalized) {
      this.ShowLivingReportModal = false;
      this.cdr.markForCheck();
    } else if (
      !prev &&
      !this.isLoading &&
      this.artifactId &&
      this.artifactVersion &&
      this.ShowLivingReportControls &&
      !this.ActiveLivingReportSchedule
    ) {
      void this.loadLivingReportSchedule(this.artifactId, this.artifactLoadToken);
      this.cdr.markForCheck();
    }
  }
  get canEdit(): boolean {
    return this._canEdit;
  }
  /** PascalCase alias for {@link canEdit}. */
  @Input()
  set CanEdit(value: boolean) {
    this.canEdit = value;
  }
  get CanEdit(): boolean {
    return this.canEdit;
  }
  @Input() IsMaximized: boolean = false;
  @Input() HasConnectedDriveLink = false;
  /** Offer the host's Save As workflow separately from sync with an existing file. */
  @Input() ShowDriveExport = false;
  private _driverClass?: string;
  /** Optional explicit plugin DriverClass override (for anonymous/guest share rendering without metadata lookup). */
  @Input()
  set DriverClass(value: string | undefined) {
    this._driverClass = value;
    if (value?.trim()) {
      this.artifactTypeDriverClass = value.trim();
    }
  }
  get DriverClass(): string | undefined {
    return this._driverClass;
  }
  /** CamelCase alias for {@link DriverClass}. */
  @Input() set driverClass(value: string | undefined) {
    this.DriverClass = value;
  }
  get driverClass(): string | undefined {
    return this.DriverClass;
  }

  /** Optional server-verified frozen snapshot provenance map forwarded to plugin viewers (`NW-1`). */
  @Input() PreVerifiedFrozenSnapshots: PreVerifiedFrozenSnapshotMap | null = null;
  /** @deprecated Use {@link PreVerifiedFrozenSnapshots}. */
  @Input() set preVerifiedFrozenSnapshots(value: PreVerifiedFrozenSnapshotMap | null | undefined) {
    this.PreVerifiedFrozenSnapshots = value ?? null;
  }
  /** @deprecated Use {@link PreVerifiedFrozenSnapshots}. */
  get preVerifiedFrozenSnapshots(): PreVerifiedFrozenSnapshotMap | null {
    return this.PreVerifiedFrozenSnapshots;
  }

  /** Optional synchronized mode (`'edit' | 'suggest' | 'diff' | 'present'`) forwarded to plugin viewers (`NW-6`). */
  @Input('ViewMode') SyncViewMode?: ArtifactViewerViewMode;
  /** CamelCase alias for {@link SyncViewMode}. */
  @Input('viewMode') set syncViewMode(value: ArtifactViewerViewMode | undefined) {
    this.SyncViewMode = value;
  }
  get syncViewMode(): ArtifactViewerViewMode | undefined {
    return this.SyncViewMode;
  }

  /** Optional target heading/block/sheet/slide anchor forwarded to plugin viewers (`NW-6`). */
  @Input() NavigationAnchor: ArtifactNavigationAnchor | null = null;
  /** CamelCase alias for {@link NavigationAnchor}. */
  @Input() set navigationAnchor(value: ArtifactNavigationAnchor | null | undefined) {
    this.NavigationAnchor = value ?? null;
  }
  get navigationAnchor(): ArtifactNavigationAnchor | null {
    return this.NavigationAnchor;
  }

  /** @deprecated Use {@link IsMaximized}. */
  @Input() set isMaximized(value: boolean) {
    this.IsMaximized = value;
  }
  /** @deprecated Use {@link IsMaximized}. */
  get isMaximized(): boolean {
    return this.IsMaximized;
  } // Whether the panel is currently maximized
  @Output() Closed = new EventEmitter<void>();

  /**
   * @deprecated Use {@link Closed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (closed) keeps working. Must stay AFTER Closed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() closed = this.Closed;
  @Output() SaveToCollectionRequested = new EventEmitter<{artifactId: string; excludedCollectionIds: string[]}>();

  /**
   * @deprecated Use {@link SaveToCollectionRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (saveToCollectionRequested) keeps working. Must stay AFTER SaveToCollectionRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() saveToCollectionRequested = this.SaveToCollectionRequested;
  @Output() NavigateToLink = new EventEmitter<{type: 'conversation' | 'collection'; id: string; artifactId?: string; versionNumber?: number; versionId?: string}>();

  /**
   * @deprecated Use {@link NavigateToLink}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (navigateToLink) keeps working. Must stay AFTER NavigateToLink: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() navigateToLink = this.NavigateToLink;
  @Output() ShareRequested = new EventEmitter<string>();

  /**
   * @deprecated Use {@link ShareRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (shareRequested) keeps working. Must stay AFTER ShareRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() shareRequested = this.ShareRequested; // Emits artifactId when share is clicked
  @Output() VersionSaved = new EventEmitter<ArtifactVersionSavedEvent>();
  /** Emitted when the active plugin's selection (heading, block, cell range, or slide) changes (`NW-6`). */
  @Output() SelectionChanged = new EventEmitter<ArtifactSelectionAnchor>();
  /** CamelCase alias for {@link SelectionChanged}. */
  @Output() selectionChanged = this.SelectionChanged;
  /** Bubbled up from Media Studio viewer plugins when a rendition is published. */
  @Output() Published = new EventEmitter<MediaStudioPublishResult>();
  /** Bubbled up from Media Studio viewer plugins when image generation is requested. */
  @Output() GenerationRequested = new EventEmitter<MediaStudioGenerationRequestEvent>();
  /** The Library should prompt for a drive destination for the displayed version. */
  @Output() ExportToDriveRequested = new EventEmitter<number>();
  @Output() ConnectedDriveSyncRequested = new EventEmitter<{
    artifactId: string;
    versionId?: string;
    direction: 'push' | 'pull';
  }>();
  @Output() MaximizeToggled = new EventEmitter<void>();

  /**
   * @deprecated Use {@link MaximizeToggled}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (maximizeToggled) keeps working. Must stay AFTER MaximizeToggled: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() maximizeToggled = this.MaximizeToggled; // Emits when user clicks maximize/restore button
  @Output() OpenEntityRecord = new EventEmitter<{entityName: string; compositeKey: CompositeKey}>();
  /**
   * The person picked a related artifact in the Related tab. When nothing subscribes, the viewer
   * switches to that artifact in place.
   */
  @Output() OpenArtifactRequested = new EventEmitter<string>();

  /**
   * @deprecated Use {@link OpenEntityRecord}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (openEntityRecord) keeps working. Must stay AFTER OpenEntityRecord: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() openEntityRecord = this.OpenEntityRecord;
  @Output() navigationRequest = new EventEmitter<NavigationRequest>();
  @Output() AnalyzeRequested = new EventEmitter<{ artifactId: string; snapshot: DataSnapshot }>();

  /**
   * @deprecated Use {@link AnalyzeRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (analyzeRequested) keeps working. Must stay AFTER AnalyzeRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() analyzeRequested = this.AnalyzeRequested;
  /**
   * "Apply to my form" — bubbled from the form-aware component-artifact-viewer
   * branch. Carries the spec + entity. Consumer (chat message card, etc.)
   * confirms and invokes the Create-or-Modify Interactive Form action.
   */
  @Output() ApplyFormRequested = new EventEmitter<{ spec: ComponentSpec; entityName: string }>();

  /**
   * @deprecated Use {@link ApplyFormRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (applyFormRequested) keeps working. Must stay AFTER ApplyFormRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() applyFormRequested = this.ApplyFormRequested;

  @ViewChild(ArtifactTypePluginViewerComponent) PluginViewer?: ArtifactTypePluginViewerComponent;

  /** @deprecated Use {@link PluginViewer}. */
  get pluginViewer(): ArtifactTypePluginViewerComponent | undefined {
    return this.PluginViewer;
  }
  /** @deprecated Use {@link PluginViewer}. */
  set pluginViewer(value: ArtifactTypePluginViewerComponent | undefined) {
    this.PluginViewer = value;
  }

  private destroy$ = new Subject<void>();
  private pluginShareSub?: { unsubscribe(): void };
  private artifactLoadToken = 0;
  private versionSelectionToken = 0;

  public Artifact: MJArtifactEntity | null = null;

  /** @deprecated Use {@link Artifact}. */
  public get artifact(): MJArtifactEntity | null {
    return this.Artifact;
  }
  /** @deprecated Use {@link Artifact}. */
  public set artifact(value: MJArtifactEntity | null) {
    this.Artifact = value;
  }
  public artifactVersion: MJArtifactVersionEntity | null = null;
  public AllVersions: MJArtifactVersionEntity[] = [];
  /**
   * The ID of every version of the loaded artifact. {@link AllVersions} can be fewer: in a
   * conversation scope it lists only the versions on the path.
   */
  private artifactVersionIds: string[] = [];

  /** The live room follows the newest artifact version, even when it is on another conversation branch. */
  public get IsHistoricalVersion(): boolean {
    const latestId = this.artifactVersionIds[0] ?? this.AllVersions[0]?.ID;
    return !!latestId && !!this.artifactVersion?.ID && !UUIDsEqual(this.artifactVersion.ID, latestId);
  }

  /** @deprecated Use {@link AllVersions}. */
  public get allVersions(): MJArtifactVersionEntity[] {
    return this.AllVersions;
  }
  /** @deprecated Use {@link AllVersions}. */
  public set allVersions(value: MJArtifactVersionEntity[]) {
    this.AllVersions = value;
  }
  public SelectedVersionNumber: number = 1;

  /** @deprecated Use {@link SelectedVersionNumber}. */
  public get selectedVersionNumber(): number {
    return this.SelectedVersionNumber;
  }
  /** @deprecated Use {@link SelectedVersionNumber}. */
  public set selectedVersionNumber(value: number) {
    this.SelectedVersionNumber = value;
  }
  public isLoading = true;
  public error: string | null = null;

  /** One line shown above the content when the requested version is not in the scope; null otherwise. */
  public ScopeNotice: string | null = null;

  /** Version numbers of the listed versions, handed to the viewer plugin; null when the viewer has no scope. */
  public PluginVisibleVersionNumbers: number[] | null = null;

  /** Dropdown labels by VersionNumber; empty when the viewer has no scope. */
  private versionLabels = new Map<number, string>();
  public JsonContent = '';

  /** @deprecated Use {@link JsonContent}. */
  public get jsonContent() {
    return this.JsonContent;
  }
  /** @deprecated Use {@link JsonContent}. */
  public set jsonContent(value) {
    this.JsonContent = value;
  }
  public ShowVersionDropdown = false;

  /** @deprecated Use {@link ShowVersionDropdown}. */
  public get showVersionDropdown() {
    return this.ShowVersionDropdown;
  }
  /** @deprecated Use {@link ShowVersionDropdown}. */
  public set showVersionDropdown(value) {
    this.ShowVersionDropdown = value;
  }

  // Git-style Version Compare workspace state
  public IsCompareMode = false;
  public CompareBaseVersionNumber = 1;
  public CompareTargetVersionNumber = 1;
  public CompareBaseVersion: MJArtifactVersionEntity | null = null;
  public CompareTargetVersion: MJArtifactVersionEntity | null = null;
  public IsLoadingCompareVersions = false;
  public IsRestoringVersion = false;
  public MessageLinkedVersionIds: Set<string> = new Set<string>();
  private fullVersionCache = new Map<string, MJArtifactVersionEntity>();
  private compareLoadToken = 0;
  public ArtifactCollections: CollectionArtifactRow[] = [];

  /** @deprecated Use {@link ArtifactCollections}. */
  public get artifactCollections(): CollectionArtifactRow[] {
    return this.ArtifactCollections;
  }
  /** @deprecated Use {@link ArtifactCollections}. */
  public set artifactCollections(value: CollectionArtifactRow[]) {
    this.ArtifactCollections = value;
  } // All collections for ALL versions
  public CurrentVersionCollections: CollectionArtifactRow[] = [];

  /** @deprecated Use {@link CurrentVersionCollections}. */
  public get currentVersionCollections(): CollectionArtifactRow[] {
    return this.CurrentVersionCollections;
  }
  /** @deprecated Use {@link CurrentVersionCollections}. */
  public set currentVersionCollections(value: CollectionArtifactRow[]) {
    this.CurrentVersionCollections = value;
  } // Collections containing CURRENT version only
  public PrimaryCollection: MJCollectionEntity | null = null;

  /** @deprecated Use {@link PrimaryCollection}. */
  public get primaryCollection(): MJCollectionEntity | null {
    return this.PrimaryCollection;
  }
  /** @deprecated Use {@link PrimaryCollection}. */
  public set primaryCollection(value: MJCollectionEntity | null) {
    this.PrimaryCollection = value;
  }

  // Tabbed interface
  public ActiveTab: string = 'display';

  /** @deprecated Use {@link ActiveTab}. */
  public get activeTab(): string {
    return this.ActiveTab;
  }
  /** @deprecated Use {@link ActiveTab}. */
  public set activeTab(value: string) {
    this.ActiveTab = value;
  } // Changed to string to support dynamic tabs
  public DisplayMarkdown: string | null = null;

  /** @deprecated Use {@link DisplayMarkdown}. */
  public get displayMarkdown(): string | null {
    return this.DisplayMarkdown;
  }
  /** @deprecated Use {@link DisplayMarkdown}. */
  public set displayMarkdown(value: string | null) {
    this.DisplayMarkdown = value;
  }
  public DisplayHtml: string | null = null;

  /** @deprecated Use {@link DisplayHtml}. */
  public get displayHtml(): string | null {
    return this.DisplayHtml;
  }
  /** @deprecated Use {@link DisplayHtml}. */
  public set displayHtml(value: string | null) {
    this.DisplayHtml = value;
  }
  /**
   * The no-plugin fallback. An artifact type with no viewer plugin (CSV today) used to render an empty
   * pane: the display tab only knew the extracted markdown/HTML attributes, and a file-backed version
   * has no inline Content to show. Now such an artifact gets a file card with a Download action, and
   * text-like content (text/*, JSON, CSV) is fetched and shown as plain text — capped, so a large file
   * is downloaded rather than rendered.
   */
  public FallbackText: string | null = null;

  /** @deprecated Use {@link FallbackText}. */
  public get fallbackText(): string | null {
    return this.FallbackText;
  }
  /** @deprecated Use {@link FallbackText}. */
  public set fallbackText(value: string | null) {
    this.FallbackText = value;
  }
  public FallbackTextTruncated = false;

  /** @deprecated Use {@link FallbackTextTruncated}. */
  public get fallbackTextTruncated() {
    return this.FallbackTextTruncated;
  }
  /** @deprecated Use {@link FallbackTextTruncated}. */
  public set fallbackTextTruncated(value) {
    this.FallbackTextTruncated = value;
  }
  public FallbackBusy = false;

  /** @deprecated Use {@link FallbackBusy}. */
  public get fallbackBusy() {
    return this.FallbackBusy;
  }
  /** @deprecated Use {@link FallbackBusy}. */
  public set fallbackBusy(value) {
    this.FallbackBusy = value;
  }
  private static readonly FALLBACK_TEXT_MAX_CHARS = 200_000;
  public VersionAttributes: MJArtifactVersionAttributeEntity[] = [];

  /** @deprecated Use {@link VersionAttributes}. */
  public get versionAttributes(): MJArtifactVersionAttributeEntity[] {
    return this.VersionAttributes;
  }
  /** @deprecated Use {@link VersionAttributes}. */
  public set versionAttributes(value: MJArtifactVersionAttributeEntity[]) {
    this.VersionAttributes = value;
  }
  private artifactTypeDriverClass: string | null = null;
  /** Populated from ArtifactType.ContentCategory. Used to suppress the JSON tab for
   *  binary file-type artifacts — driven by metadata, not hardcoded plugin overrides. */
  private artifactContentCategory: 'File' | 'Text' | null = null;

  // Links tab data
  public OriginConversation: MJConversationEntity | null = null;

  /** @deprecated Use {@link OriginConversation}. */
  public get originConversation(): MJConversationEntity | null {
    return this.OriginConversation;
  }
  /** @deprecated Use {@link OriginConversation}. */
  public set originConversation(value: MJConversationEntity | null) {
    this.OriginConversation = value;
  }
  public AllCollections: CollectionRow[] = [];

  /** @deprecated Use {@link AllCollections}. */
  public get allCollections(): CollectionRow[] {
    return this.AllCollections;
  }
  /** @deprecated Use {@link AllCollections}. */
  public set allCollections(value: CollectionRow[]) {
    this.AllCollections = value;
  }
  public HasAccessToOriginConversation: boolean = false;

  /** @deprecated Use {@link HasAccessToOriginConversation}. */
  public get hasAccessToOriginConversation(): boolean {
    return this.HasAccessToOriginConversation;
  }
  /** @deprecated Use {@link HasAccessToOriginConversation}. */
  public set hasAccessToOriginConversation(value: boolean) {
    this.HasAccessToOriginConversation = value;
  }
  public OriginConversationVersionId: string | null = null;

  /** @deprecated Use {@link OriginConversationVersionId}. */
  public get originConversationVersionId(): string | null {
    return this.OriginConversationVersionId;
  }
  /** @deprecated Use {@link OriginConversationVersionId}. */
  public set originConversationVersionId(value: string | null) {
    this.OriginConversationVersionId = value;
  } // Version ID that came from origin conversation

  // Dynamic tabs from plugin
  public get AllTabs(): string[] {
    const tabs: string[] = [];

    // Only add Display tab if there's content to display
    if (this.HasDisplayTab) {
      tabs.push('Display');
    }

    // Get plugin tabs directly from plugin instance (no caching needed - plugin always exists)
    if (this.PluginViewer?.pluginInstance?.GetAdditionalTabs) {
      const pluginTabs = this.PluginViewer.pluginInstance.GetAdditionalTabs();
      const pluginTabLabels = pluginTabs.map((t: ArtifactViewerTab) => t.label);
      tabs.push(...pluginTabLabels);
    }

    // Get tabs to remove from plugin (case-insensitive)
    const removals = this.PluginViewer?.pluginInstance?.GetStandardTabRemovals?.() || [];
    const removalsLower = removals.map(r => r.toLowerCase());

    // File-category artifacts (PDF, Excel, Word) have binary content — the JSON tab
    // would show a base64 blob or a storage reference, which is meaningless. Suppress it
    // using ArtifactType.ContentCategory from the database rather than a hardcoded plugin override.
    const isFileArtifact = this.artifactContentCategory === 'File';

    // Add standard tabs (unless suppressed by metadata or plugin)
    if (!isFileArtifact && !removalsLower.includes('json')) {
      tabs.push('JSON');
    }
    if (!removalsLower.includes('details')) {
      tabs.push('Details');
    }

    // Only add Links tab if there are links to show (unless plugin explicitly removes it)
    if (!removalsLower.includes('links') && this.LinksToShow.length > 0) {
      tabs.push('Links');
    }

    // Related tab: shown when some active graph projects document links or shared concepts
    if (!removalsLower.includes('related') && this.HasRelationGraphs) {
      tabs.push('Related');
    }

    return tabs;
  }

  /** @deprecated Use {@link AllTabs}. */
  public get allTabs(): string[] {
    return this.AllTabs;
  }

  /**
   * Get the full tab definition for a given tab name.
   * Returns the ArtifactViewerTab which may include component info for custom component tabs.
   */
  public GetTabDefinition(tabName: string): ArtifactViewerTab | null {
    // Check if this is a plugin-provided tab
    if (this.PluginViewer?.pluginInstance?.GetAdditionalTabs) {
      const pluginTabs = this.PluginViewer.pluginInstance.GetAdditionalTabs();
      const pluginTab = pluginTabs.find((t: ArtifactViewerTab) =>
        t.label.toLowerCase() === tabName.toLowerCase()
      );
      if (pluginTab) {
        return pluginTab;
      }
    }

    // Handle base tabs
    switch (tabName.toLowerCase()) {
      case 'json':
        return { label: 'JSON', contentType: 'json', content: this.JsonContent, language: 'json' };
      case 'details':
        return { label: 'Details', contentType: 'html', content: this.DisplayMarkdown || this.DisplayHtml || '' };
      default:
        return null;
    }
  }

  /**
   * Get resolved tab content for string-based tabs (non-component tabs).
   * For component tabs, use GetTabDefinition() and render the component directly.
   */
  public GetTabContent(tabName: string): { type: string; content: string; language?: string } | null {
    const tabDef = this.GetTabDefinition(tabName);
    if (!tabDef) return null;

    // Component tabs don't have string content
    if (tabDef.contentType === 'component') {
      return null;
    }

    const content = typeof tabDef.content === 'function'
      ? tabDef.content()
      : tabDef.content || '';

    return {
      type: tabDef.contentType,
      content: content,
      language: tabDef.language
    };
  }

  /**
   * Check if a tab is a component tab (renders a custom Angular component)
   */
  public IsComponentTab(tabName: string): boolean {
    const tabDef = this.GetTabDefinition(tabName);
    return tabDef?.contentType === 'component' && !!tabDef.component;
  }

  /**
   * Get the component type for a component tab.
   * Returns null if the tab is not a component tab (used for template type safety).
   */
  public GetComponentTabType(tabName: string): Type<object> | null {
    const tabDef = this.GetTabDefinition(tabName);
    if (tabDef?.contentType === 'component' && tabDef.component) {
      return tabDef.component;
    }
    return null;
  }

  /**
   * Get the component inputs for a component tab
   */
  public GetComponentInputs(
    tabName: string,
  ): Record<string, string | number | boolean | object | null | undefined> {
    const tabDef = this.GetTabDefinition(tabName);
    if (!tabDef || tabDef.contentType !== 'component') {
      return {};
    }
    return typeof tabDef.componentInputs === 'function'
      ? tabDef.componentInputs()
      : tabDef.componentInputs || {};
  }

  private recentAccessService: RecentAccessService;
  private readonly collabService = inject(DocumentCollaborationService);

  constructor(
    private cdr: ChangeDetectorRef,
    private notificationService: MJNotificationService,
    private sanitizer: DomSanitizer,
    private artifactIconService: ArtifactIconService,
    private artifactFileService: ArtifactFileService
  ) {
    super();
    this.recentAccessService = new RecentAccessService();
  }

  async ngOnInit() {
    this.initialized = true;
    void this.detectRelationGraphs();
    // Subscribe to refresh trigger for dynamic version changes
    if (this.RefreshTrigger) {
      this.RefreshTrigger.pipe(takeUntil(this.destroy$)).subscribe(async (data) => {
        // UUIDsEqual, not ===: SQL Server hands back upper-case UUIDs and PostgreSQL lower-case, so
        // a raw comparison silently drops a legitimate refresh whenever the emitting side and this
        // input picked up the id from differently-cased sources.
        if (UUIDsEqual(data.artifactId, this.artifactId)) {
          // Reload all versions to get any new ones
          await this.loadArtifact(data.versionNumber);
        }
      });
    }

    // Defer the initial load past Angular's first stable CD cycle so that the inner
    // awaits in loadArtifact can't mutate `this.artifact`/`this.artifactVersion` between
    // the main CD pass and dev-mode's verifyNoChanges pass (the classic NG0100
    // "ExpressionChangedAfterItHasBeenCheckedError" we used to hit on the title).
    // Using setTimeout(0) instead of Promise.resolve() because we need a fresh
    // macrotask boundary — microtasks can still drain inside Angular's CD cycle.
    setTimeout(async () => {
      await this.loadArtifact(this.VersionNumber);

      // Track that user viewed this artifact (deferred so it runs after the load)
      if (this.artifactVersion?.ID && this.CurrentUser) {
        this.trackArtifactUsage('Viewed');
        // Also log to User Record Logs for recents feature (fire-and-forget)
        this.recentAccessService.logAccess('MJ: Artifacts', this.artifactId, 'artifact');
      }
    }, 0);
  }

  private scheduleInputSync(): void {
    if (this.pendingInputSyncScheduled) {
      return;
    }
    this.pendingInputSyncScheduled = true;
    void Promise.resolve().then(async () => {
      this.pendingInputSyncScheduled = false;
      const reloadArtifact = this.pendingArtifactReload;
      const targetVersion = this.pendingVersionSwitch;
      this.pendingArtifactReload = false;
      this.pendingVersionSwitch = undefined;

      if (reloadArtifact) {
        await this.loadArtifact(this.VersionNumber);
        return;
      }
      if (targetVersion != null) {
        await this.switchToVersionNumber(targetVersion);
      }
    });
  }

  private async switchToVersionNumber(newVersionNumber: number): Promise<void> {
    // Check if we have metadata for this version (AllVersions has lightweight metadata)
    const targetVersion = this.AllVersions.find(v => v.VersionNumber === newVersionNumber);
    if (targetVersion && !this.isLoading) {
      await this.SelectVersion(targetVersion);
    } else {
      // Need to reload to get this version (shouldn't normally happen)
      await this.loadArtifact(newVersionNumber);
    }
  }

  ngOnDestroy() {
    this.flushActivePluginPendingCommit();
    this.artifactLoadToken++;
    this.versionSelectionToken++;
    this.destroy$.next();
    this.destroy$.complete();
  }

  private flushActivePluginPendingCommit(): void {
    this.PluginViewer?.FlushActivePluginPendingCommit?.();
  }

  private isCurrentArtifactLoad(artifactId: string, loadToken: number): boolean {
    return loadToken === this.artifactLoadToken && UUIDsEqual(artifactId, this.artifactId);
  }

  private clearLoadedArtifactState(): void {
    this.versionSelectionToken++;
    this.PageSource = null;
    this.Artifact = null;
    this.artifactVersion = null;
    this.AllVersions = [];
    this.artifactVersionIds = [];
    this.VersionAttributes = [];
    this.JsonContent = '';
    this.DisplayMarkdown = null;
    this.DisplayHtml = null;
    this.FallbackText = null;
    this.FallbackTextTruncated = false;
    this.ArtifactCollections = [];
    this.CurrentVersionCollections = [];
    this.PrimaryCollection = null;
    this.artifactTypeDriverClass = null;
    this.artifactContentCategory = null;
    this.ScopeNotice = null;
    this.PluginVisibleVersionNumbers = null;
    this.versionLabels = new Map<number, string>();
    this.IsCompareMode = false;
    this.CompareBaseVersion = null;
    this.CompareTargetVersion = null;
    this.IsLoadingCompareVersions = false;
    this.IsRestoringVersion = false;
    this.MessageLinkedVersionIds = new Set<string>();
    this.fullVersionCache.clear();
    this.ActiveLivingReportSchedule = null;
    this.LivingReportRefreshing = false;
    this.LivingReportBusy = false;
    this.ShowLivingReportModal = false;
    this.LivingReportError = '';
    this.resetLivingReportFormDefaults();
    this.clearLinksData();
  }

  /** The scope the version list is read in: {@link Scope}, or null in collection context. */
  private get activeScope(): ConversationScope | null {
    return this.ViewContext === 'collection' ? null : this.Scope;
  }

  /** Unscoped metadata query listing all versions of an artifact, newest first (scoped filtering runs in-memory via RunView on MJ: Conversation Details). */
  private buildVersionListQuery(artifactId: string): RunViewParams {
    return {
      EntityName: 'MJ: Artifact Versions',
      ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}'`,
      OrderBy: 'VersionNumber DESC',
      Fields: VERSION_LIST_FIELDS,
      ResultType: 'simple'
    };
  }

  /**
   * Resolves both the full version list and the subset visible in `scope` using first-class `RunView`
   * reads on `MJ: Artifact Versions`, `MJ: Conversation Details`, and `MJ: Conversation Detail Artifacts`,
   * avoiding `[__mj].[vwConversationDetails]` subqueries blocked by `ClientClauseScreen`.
   */
  private async loadScopedVersionSnapshot(
    artifactId: string,
    scope: ConversationScope | null,
    additionalQueries: RunViewParams[] = [],
  ): Promise<{
    allVersions: MJArtifactVersionEntity[];
    visibleVersions: MJArtifactVersionEntity[];
    extraResults: RunViewResult<MJArtifactVersionEntity>[];
    discoveryFailed?: boolean;
    discoveryError?: string;
  }> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const batch: RunViewParams[] = [this.buildVersionListQuery(artifactId)];
    if (scope) {
      batch.push(ConversationEngine.BuildScopedDetailIdsQuery(scope));
    }
    const extraStartIdx = batch.length;
    batch.push(...additionalQueries);

    const providerWithViews = this.ProviderToUse as Partial<IRunViewProvider>;
    const batchRes = typeof providerWithViews.RunViews === 'function'
      ? await rv.RunViews<MJArtifactVersionEntity>(batch, this.CurrentUser)
      : await Promise.all(batch.map((q) => rv.RunView<MJArtifactVersionEntity>(q, this.CurrentUser)));
    const versionsRes = batchRes?.[0];
    const scopedDetailsRes = scope ? batchRes?.[1] : undefined;
    const extraResults = (batchRes?.slice(extraStartIdx) ?? []) as RunViewResult<MJArtifactVersionEntity>[];
    if (!versionsRes?.Success) {
      return {
        allVersions: [],
        visibleVersions: [],
        extraResults,
        discoveryFailed: true,
        discoveryError: versionsRes?.ErrorMessage || 'Failed to query existing artifact versions.',
      };
    }
    const allVersions = (versionsRes.Results ?? []) as MJArtifactVersionEntity[];
    if (!scope || allVersions.length === 0) {
      return { allVersions, visibleVersions: allVersions, extraResults, discoveryFailed: false };
    }
    if (!scopedDetailsRes?.Success) {
      return {
        allVersions,
        visibleVersions: [],
        extraResults,
        discoveryFailed: true,
        discoveryError: scopedDetailsRes?.ErrorMessage || 'Failed to query scoped conversation details.',
      };
    }
    const linkQuery = this.buildConversationLinkQuery(versionIdsOf(allVersions));
    const linkRes = linkQuery
      ? await rv.RunView<ConversationLinkRow>(linkQuery, this.CurrentUser)
      : undefined;
    if (linkQuery && !linkRes?.Success) {
      return {
        allVersions,
        visibleVersions: [],
        extraResults,
        discoveryFailed: true,
        discoveryError: linkRes?.ErrorMessage || 'Failed to query conversation artifact links.',
      };
    }
    const visibleVersions = ConversationEngine.FilterArtifactVersionsByScope(
      allVersions,
      linkRes?.Results ?? [],
      toLowerIdSet(scopedDetailsRes.Results ?? []),
    );
    return { allVersions, visibleVersions, extraResults, discoveryFailed: false };
  }

  /** The collection rows of the given versions, or null when there are no versions to ask about. */
  private buildCollectionArtifactsQuery(versionIds: readonly string[]): RunViewParams | null {
    const filter = buildVersionIdFilter(versionIds);
    if (!filter) {
      return null;
    }
    return {
      EntityName: 'MJ: Collection Artifacts',
      ExtraFilter: filter,
      Fields: ['ID', 'CollectionID', 'ArtifactVersionID', 'Sequence'],
      ResultType: 'simple'
    };
  }

  /** Conversation links of the given versions (for the Links tab and in-place user save detection), or null when there are no versions. */
  private buildConversationLinkQuery(versionIds: readonly string[]): RunViewParams | null {
    const filter = buildVersionIdFilter(versionIds);
    if (!filter) {
      return null;
    }
    return {
      EntityName: 'MJ: Conversation Detail Artifacts',
      ExtraFilter: filter,
      Fields: ['ID', 'ConversationDetailID', 'ArtifactVersionID'],
      SkipTotalRowCount: true,
      ResultType: 'simple'
    };
  }

  /**
   * Batch-loads the collection rows and the conversation link of the given versions. A batch that
   * fails resolves to no results, so each processor reads its own rows and the artifact still opens.
   */
  private async loadVersionChildRows(
    versionIds: readonly string[],
  ): Promise<[ChildRowsResult<CollectionArtifactRow> | undefined, ChildRowsResult<ConversationLinkRow> | undefined]> {
    const collectionsQuery = this.buildCollectionArtifactsQuery(versionIds);
    const linkQuery = this.buildConversationLinkQuery(versionIds);
    if (!collectionsQuery || !linkQuery) {
      return [undefined, undefined];
    }
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [collectionsResult, linkResult] = await rv.RunViews<CollectionArtifactRow | ConversationLinkRow>([collectionsQuery, linkQuery], this.CurrentUser);
      return [
        collectionsResult as ChildRowsResult<CollectionArtifactRow>,
        linkResult as ChildRowsResult<ConversationLinkRow>,
      ];
    } catch (err) {
      console.error('Error loading artifact collection and link rows:', err);
      return [undefined, undefined];
    }
  }

  /** With a scope, builds the dropdown labels and the version numbers handed to the plugin. */
  private applyVersionScope(scope: ConversationScope | null): void {
    if (!scope) {
      return;
    }
    const numbers = this.AllVersions.map(v => v.VersionNumber);
    this.versionLabels = buildScopedVersionLabels(numbers);
    this.PluginVisibleVersionNumbers = numbers;
  }

  /**
   * The listed version to show: the requested one, else the newest. With a scope, a requested
   * version that is not listed sets {@link ScopeNotice}. When newer versions exist that were saved
   * directly in the editor (unlinked to any subsequent chat message card) or when opened from a
   * collection, shows the newest version so in-place user edits are surfaced immediately.
   */
  private pickVersionToShow(
    versions: ArtifactVersionListRow[],
    targetVersionNumber: number | undefined,
    scope: ConversationScope | null,
    messageLinkedVersionIds?: ReadonlySet<string>
  ): ArtifactVersionListRow {
    const newest = versions[0];
    if (!targetVersionNumber) {
      return newest;
    }
    const requested = versions.find(v => v.VersionNumber === targetVersionNumber);
    if (requested) {
      const newestNum = newest.VersionNumber || 1;
      const requestedNum = requested.VersionNumber || 1;
      const newestId = String(newest.ID || '').toLowerCase();
      const requestedId = String(requested.ID || '').toLowerCase();
      const hasUnlinkedNewerUserSave =
        Boolean(messageLinkedVersionIds) &&
        messageLinkedVersionIds!.has(requestedId) &&
        !messageLinkedVersionIds!.has(newestId);
      if (newestNum > requestedNum && (this.ViewContext === 'collection' || hasUnlinkedNewerUserSave)) {
        return newest;
      }
      return requested;
    }
    if (scope) {
      this.ScopeNotice = `Version ${targetVersionNumber} is on another branch; showing v${newest.VersionNumber}.`;
    }
    return newest;
  }

  /** The dropdown label of a version: `v{n}`, or `v{n} · from v{previous}` after a gap in the scope's versions. */
  public GetVersionLabel(versionNumber: number): string {
    return this.versionLabels.get(versionNumber) ?? `v${versionNumber}`;
  }

  public VersionConflictMessage: string | null = null;
  public VersionConflictLatestVersionNumber: number | null = null;

  public async ReloadAfterVersionConflict(): Promise<void> {
    const targetVersion = this.VersionConflictLatestVersionNumber ?? undefined;
    this.VersionConflictMessage = null;
    this.VersionConflictLatestVersionNumber = null;
    this.cdr.detectChanges();
    await this.loadArtifact(targetVersion);
  }

  private async loadArtifact(targetVersionNumber?: number): Promise<void> {
    const artifactId = this.artifactId;
    const loadToken = ++this.artifactLoadToken;
    const isCurrentLoad = () => this.isCurrentArtifactLoad(artifactId, loadToken);

    try {
      this.isLoading = true;
      this.error = null;
      this.VersionConflictMessage = null;
      this.VersionConflictLatestVersionNumber = null;
      this.clearLoadedArtifactState();

      const md = this.ProviderToUse;

      // Overlap artifact entity Load with version list + optional scope RunViews (all need only artifactId/scope).
      const scope = this.activeScope;
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const versionQueries: RunViewParams[] = [this.buildVersionListQuery(artifactId)];
      if (scope) {
        versionQueries.push(ConversationEngine.BuildScopedDetailIdsQuery(scope));
      }

      const loadArtifactEntity = async (): Promise<{ entity: MJArtifactEntity; loaded: boolean }> => {
        const entity = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', this.CurrentUser);
        const entityLoaded = await entity.Load(artifactId);
        return { entity, loaded: entityLoaded };
      };

      const [{ entity: artifactEntity, loaded }, [versionsResult, scopedDetailsResult]] = await Promise.all([
        loadArtifactEntity(),
        rv.RunViews<ArtifactVersionListRow>(versionQueries, this.CurrentUser),
      ]);
      if (!isCurrentLoad()) {
        return;
      }

      if (!loaded) {
        this.error = 'Access denied or artifact unavailable: you do not have permission to view this artifact.';
        return;
      }
      if (!isCurrentLoad()) {
        return;
      }

      if (!versionsResult.Success || !versionsResult.Results || versionsResult.Results.length === 0) {
        this.error = 'No artifact version found';
        return;
      }

      const allVersions = versionsResult.Results;
      const allVersionIds = versionIdsOf(allVersions);

      // PERF: Resolve the artifact type and batch-load the collection associations and conversation
      // links of the artifact's versions in parallel (by version IDs, never a base-view subquery).
      const [, [collectionsResult, convDetailResult]] = await Promise.all([
        this.loadArtifactType(artifactEntity.Type, artifactId, loadToken),
        this.loadVersionChildRows(allVersionIds)
      ]);
      if (!isCurrentLoad()) {
        return;
      }

      let visibleVersions: ArtifactVersionListRow[];
      if (scope) {
        if (!scopedDetailsResult?.Success || !convDetailResult?.Success) {
          visibleVersions = [];
        } else {
          visibleVersions = ConversationEngine.FilterArtifactVersionsByScope(
            allVersions,
            convDetailResult.Results,
            toLowerIdSet(scopedDetailsResult.Results ?? []),
          );
        }
        if (visibleVersions.length === 0) {
          this.error = 'No version of this artifact is on the current path.';
          return;
        }
      } else {
        visibleVersions = allVersions;
      }

      this.Artifact = artifactEntity;
      this.AllVersions = visibleVersions as MJArtifactVersionEntity[];
      this.artifactVersionIds = allVersionIds;
      this.applyVersionScope(scope);

      const messageLinkedVersionIds = new Set<string>(
        ((convDetailResult?.Success && convDetailResult.Results) ? (convDetailResult.Results as ConversationLinkRow[]) : [])
          .map(r => String(r.ArtifactVersionID || '').toLowerCase())
          .filter(Boolean)
      );
      this.MessageLinkedVersionIds = messageLinkedVersionIds;

      // The requested version, or the latest (first in DESC order)
      const versionToLoad = this.pickVersionToShow(
        visibleVersions,
        targetVersionNumber,
        scope,
        messageLinkedVersionIds
      );
      this.SelectedVersionNumber = versionToLoad.VersionNumber || 1;

      const selectedVersionEntity = await this.loadVersionContent(versionToLoad.ID);
      if (!isCurrentLoad()) {
        return;
      }

      if (selectedVersionEntity) {
        this.artifactVersion = selectedVersionEntity;
        this.JsonContent = this.formatJSON(selectedVersionEntity.Content || '{}');
      } else {
        this.error = 'Failed to load artifact version content';
        return;
      }

      // PERF: Process collection/links associations and load selected version attributes in parallel
      await Promise.all([
        this.processCollectionAssociations(collectionsResult, artifactId, loadToken),
        this.processLinksData(collectionsResult, convDetailResult, artifactId, loadToken),
        this.loadVersionAttributes(artifactId, loadToken),
      ]);
      if (!isCurrentLoad()) {
        return;
      }
      this.setActiveTabToFirstAvailable();
      if (this.ShowLivingReportControls) {
        void this.loadLivingReportSchedule(artifactId, loadToken);
      }
    } catch (err) {
      if (!isCurrentLoad()) {
        return;
      }
      console.error('Error loading artifact:', err);
      this.error = 'Error loading artifact: ' + (err as Error).message;
    } finally {
      if (!isCurrentLoad()) {
        return;
      }
      this.isLoading = false;
      this.updateArtifactIcon();
      // Projected title bindings belong to the host view, which may use OnPush.
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }
  }

  /**
   * Load full content for a single version by ID.
   * This avoids downloading Content for ALL versions when only one is displayed,
   * and caches loaded versions for instant version switching and comparison.
   */
  private async loadVersionContent(versionId: string): Promise<MJArtifactVersionEntity | null> {
    const cacheKey = String(versionId || '').toLowerCase();
    const cached = cacheKey ? this.fullVersionCache.get(cacheKey) : undefined;
    if (cached && typeof cached.Content === 'string') {
      return cached;
    }

    try {
      const md = this.ProviderToUse;
      const versionEntity = await md.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', this.CurrentUser);
      const loaded = await versionEntity.Load(versionId);
      if (loaded && cacheKey) {
        this.fullVersionCache.set(cacheKey, versionEntity);
      }
      return loaded ? versionEntity : null;
    } catch (err) {
      console.error('Error loading version content:', err);
      return null;
    }
  }

  /**
   * Clear all links-related data to prevent stale data when switching artifacts
   */
  private clearLinksData(): void {
    this.AllCollections = [];
    this.OriginConversation = null;
    this.HasAccessToOriginConversation = false;
    this.OriginConversationVersionId = null;
  }

  private async loadArtifactType(artifactTypeName: string | null | undefined = this.Artifact?.Type, artifactId: string = this.artifactId, loadToken: number = this.artifactLoadToken): Promise<void> {
    const isCurrentLoad = () => this.isCurrentArtifactLoad(artifactId, loadToken);
    const explicitDriverClass = this._driverClass?.trim() || null;
    this.artifactTypeDriverClass = explicitDriverClass;
    this.artifactContentCategory = null;

    if (explicitDriverClass) {
      return;
    }

    if (!artifactTypeName) {
      return;
    }

    try {
      const mdEngine = this.Provider
        ? (ArtifactMetadataEngine.GetProviderInstance(
            this.Provider,
            ArtifactMetadataEngine,
          ) as ArtifactMetadataEngine)
        : ArtifactMetadataEngine.Instance;
      await mdEngine.Config(false, this.CurrentUser);
      if (!isCurrentLoad()) {
        return;
      }

      const artifactType = mdEngine.FindArtifactType(artifactTypeName);
      if (artifactType) {
        // Resolve DriverClass by traversing parent hierarchy if needed
        const driverClass = await this.resolveDriverClassForType(artifactType);
        if (!isCurrentLoad()) {
          return;
        }
        this.artifactTypeDriverClass = driverClass;
        this.artifactContentCategory = artifactType.ContentCategory;
      }
    } catch (err) {
      console.error('Error loading artifact type:', err);
      // Don't fail the whole load if we can't get the artifact type
    }
  }

  private async loadVersionAttributes(artifactId: string = this.artifactId, loadToken: number = this.artifactLoadToken): Promise<void> {
    const version = this.artifactVersion;
    const isCurrentLoad = () => this.isCurrentArtifactLoad(artifactId, loadToken) && this.artifactVersion === version;
    if (!version) return;

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJArtifactVersionAttributeEntity>({
        EntityName: 'MJ: Artifact Version Attributes',
        ExtraFilter: `ArtifactVersionID='${version.ID}'`,
        ResultType: 'simple'
      }, this.CurrentUser);
      if (!isCurrentLoad()) {
        return;
      }

      if (result.Success && result.Results) {
        this.VersionAttributes = result.Results;

        // Check for displayMarkdown or displayHtml attributes
        const displayMarkdownAttr = this.VersionAttributes.find(a => a.Name?.toLowerCase() === 'displaymarkdown');
        const displayHtmlAttr = this.VersionAttributes.find(a => a.Name?.toLowerCase() === 'displayhtml');

        // Parse values - they might be JSON-encoded strings
        this.DisplayMarkdown = this.parseAttributeValue(displayMarkdownAttr?.Value);
        this.DisplayHtml = this.parseAttributeValue(displayHtmlAttr?.Value);

        // Clean up double-escaped characters in HTML (from LLM generation)
        if (this.DisplayHtml) {
          this.DisplayHtml = this.cleanEscapedCharacters(this.DisplayHtml);
        }

        // Set active tab to the first available tab
        this.setActiveTabToFirstAvailable();
      }
      await this.prepareNoPluginFallback(isCurrentLoad);
    } catch (err) {
      if (!isCurrentLoad()) {
        return;
      }
      console.error('Error loading version attributes:', err);
    } finally {
      if (isCurrentLoad()) {
        this.cdr.detectChanges(); // zone.js 0.15: async RunView doesn't trigger CD
      }
    }
  }

  get displayName(): string {
    if (this.artifactVersion?.Name) {
      return this.artifactVersion.Name;
    }
    return this.Artifact?.Name || 'Artifact';
  }

  get DisplayDescription(): string | null {
    if (this.artifactVersion?.Description) {
      return this.artifactVersion.Description;
    }
    return this.Artifact?.Description || null;
  }

  /** @deprecated Use {@link DisplayDescription}. */
  get displayDescription(): string | null {
    return this.DisplayDescription;
  }

  get HasDisplayTab(): boolean {
    // Show Display tab if:
    // 1. We have a plugin AND it reports having content to display, OR
    // 2. We have displayMarkdown or displayHtml attributes from extract rules
    //
    // Note: hasDisplayContent defaults to false in base class, so plugins must
    // explicitly opt-in by overriding to return true when they have content.
    // This prevents showing Display tab before plugin loads or when plugin has no content.
    const pluginHasContent = this.PluginViewer?.pluginInstance?.hasDisplayContent ?? false;

    return pluginHasContent || !!this.DisplayMarkdown || !!this.DisplayHtml;
  }

  /** @deprecated Use {@link HasDisplayTab}. */
  get hasDisplayTab(): boolean {
    return this.HasDisplayTab;
  }

  /** True when the display tab has nothing better than the file card to show. */
  get ShowFileFallback(): boolean {
    return !this.HasPlugin && !!this.artifactVersion && !this.DisplayMarkdown && !this.DisplayHtml;
  }

  /** @deprecated Use {@link ShowFileFallback}. */
  get showFileFallback(): boolean {
    return this.ShowFileFallback;
  }

  /** The file name shown on the fallback card. */
  get FallbackFileName(): string {
    return this.artifactVersion?.FileName || this.Artifact?.Name || 'file';
  }

  /** @deprecated Use {@link FallbackFileName}. */
  get fallbackFileName(): string {
    return this.FallbackFileName;
  }

  /** Human file size for the fallback card, when the version knows it. */
  get FallbackSize(): string | null {
    const content = this.artifactVersion?.Content;
    if (this.artifactVersion?.ContentMode === 'Text' && content?.startsWith('data:')) {
      const b64 = content.slice(content.indexOf(',') + 1);
      return this.formatBytes(Math.floor((b64.length * 3) / 4));
    }
    return null;
  }

  /** @deprecated Use {@link FallbackSize}. */
  get fallbackSize(): string | null {
    return this.FallbackSize;
  }

  /** Text-like MIME types are shown inline on the fallback card; everything else is download-only. */
  private isTextLike(mime: string | null | undefined): boolean {
    const m = (mime ?? '').toLowerCase();
    return m.startsWith('text/') || m === 'application/json' || m === 'application/xml' || m === 'application/csv';
  }

  /**
   * Fetch text-like content for the no-plugin fallback. File-backed: MJ's pre-authenticated URL;
   * inline: the data URL. Silent on failure — the Download action still works.
   */
  private async prepareNoPluginFallback(isCurrentLoad: () => boolean): Promise<void> {
    this.FallbackText = null;
    this.FallbackTextTruncated = false;
    const version = this.artifactVersion;
    if (!this.ShowFileFallback || !version || !this.isTextLike(version.MimeType)) return;
    try {
      let text: string | null = null;
      if (version.ContentMode === 'File') {
        const url = await this.artifactFileService.GetDownloadUrl(version.ID, false, this.ProviderToUse);
        const res = await fetch(url);
        if (res.ok) text = await res.text();
      } else if (version.Content?.startsWith('data:')) {
        text = new TextDecoder().decode(this.artifactFileService.dataUrlToArrayBuffer(version.Content));
      } else if (typeof version.Content === 'string') {
        text = version.Content;
      }
      if (!isCurrentLoad() || text == null) return;
      if (text.length > ArtifactViewerPanelComponent.FALLBACK_TEXT_MAX_CHARS) {
        text = text.slice(0, ArtifactViewerPanelComponent.FALLBACK_TEXT_MAX_CHARS);
        this.FallbackTextTruncated = true;
      }
      this.FallbackText = text;
      this.cdr.markForCheck();
    } catch (err) {
      LogError(`Artifact viewer: could not load text for the no-plugin fallback: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Download the artifact's file: file-backed via MJ's URL (fetched to a blob so the browser saves it), inline via the data URL. */
  public async DownloadArtifactFile(): Promise<void> {
    const version = this.artifactVersion;
    if (!version || this.FallbackBusy) return;
    this.FallbackBusy = true;
    try {
      let objectUrl: string | null = null;
      if (version.ContentMode === 'File') {
        const url = await this.artifactFileService.GetDownloadUrl(version.ID, false, this.ProviderToUse);
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          objectUrl = URL.createObjectURL(await res.blob());
        } catch {
          window.open(url, '_blank', 'noopener'); // storage refused the cross-origin fetch — let the browser handle it
          return;
        }
      } else if (version.Content?.startsWith('data:')) {
        objectUrl = this.artifactFileService.dataUrlToObjectUrl(version.Content, version.MimeType || 'application/octet-stream');
      } else if (typeof version.Content === 'string') {
        objectUrl = URL.createObjectURL(new Blob([version.Content], { type: version.MimeType || 'text/plain' }));
      }
      if (!objectUrl) return;
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = this.FallbackFileName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl as string), 60_000);
    } finally {
      this.FallbackBusy = false;
      this.cdr.markForCheck();
    }
  }

  /** @deprecated Use {@link DownloadArtifactFile}. */
  public async downloadArtifactFile(): Promise<void> {
    return this.DownloadArtifactFile();
  }

  private formatBytes(n: number): string {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  get HasPlugin(): boolean {
    // Check explicit DriverClass override (guest share) or resolved artifact type DriverClass
    return !!(this._driverClass?.trim() || this.artifactTypeDriverClass);
  }

  /** @deprecated Use {@link HasPlugin}. */
  get hasPlugin(): boolean {
    return this.HasPlugin;
  }

  get HasJsonTab(): boolean {
    // Query plugin directly (no cache needed - plugin always exists when it should)
    const pluginInstance = this.PluginViewer?.pluginInstance;
    return pluginInstance?.parentShouldShowRawContent || false;
  }

  /** @deprecated Use {@link HasJsonTab}. */
  get hasJsonTab(): boolean {
    return this.HasJsonTab;
  }

  get ArtifactTypeName(): string {
    return this.Artifact?.Type || '';
  }

  /** @deprecated Use {@link ArtifactTypeName}. */
  get artifactTypeName(): string {
    return this.ArtifactTypeName;
  }

  get ContentType(): string | undefined {
    // Try to get content type from artifact type or attributes
    const contentTypeAttr = this.VersionAttributes.find(a => a.Name?.toLowerCase() === 'contenttype');
    return contentTypeAttr?.Value || undefined;
  }

  /** @deprecated Use {@link ContentType}. */
  get contentType(): string | undefined {
    return this.ContentType;
  }

  get FilteredAttributes(): MJArtifactVersionAttributeEntity[] {
    // Filter out displayMarkdown and displayHtml as they're shown in the Display tab
    return this.VersionAttributes.filter(attr => {
      const name = attr.Name?.toLowerCase();
      return name !== 'displaymarkdown' && name !== 'displayhtml';
    });
  }

  /** @deprecated Use {@link FilteredAttributes}. */
  get filteredAttributes(): MJArtifactVersionAttributeEntity[] {
    return this.FilteredAttributes;
  }

  setActiveTab(tab: 'display' | 'json' | 'details' | 'links'): void {  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
    this.ActiveTab = tab;
  }

  /**
   * Sets the active tab to the first available tab in the list.
   * Called when tabs change or when the currently active tab becomes unavailable.
   */
  private setActiveTabToFirstAvailable(): void {
    const tabs = this.AllTabs;
    if (tabs.length > 0) {
      // If current tab is still available, keep it; otherwise switch to first
      const currentTabStillAvailable = tabs.some(t => t.toLowerCase() === this.ActiveTab.toLowerCase());
      if (!currentTabStillAvailable) {
        this.ActiveTab = tabs[0].toLowerCase();
      }
    } else {
      // Fallback to details if no tabs available (shouldn't happen)
      this.ActiveTab = 'details';
    }
  }

  /**
   * Called when a plugin's async tab data changes (e.g., ComponentArtifactViewer loads
   * the full spec from the registry after initial render with a stripped spec).
   * Forces re-evaluation of allTabs so new tab labels render correctly.
   */
  OnTabsChanged(): void {
    // If Display tab just became available (e.g., after plugin async load),
    // switch to it — it should be the default when present.
    const tabs = this.AllTabs;
    if (tabs.length > 0 && tabs[0].toLowerCase() === 'display' && this.ActiveTab !== 'display') {
      this.ActiveTab = 'display';
    }
    this.cdr.detectChanges(); // zone.js 0.15: plugin emitted tabsChanged, force CD to re-evaluate allTabs
  }

  /** @deprecated Use {@link OnTabsChanged}. */
  onTabsChanged(): void {
    return this.OnTabsChanged();
  }

  /**
   * Called when the plugin viewer finishes loading.
   * Selects the first available tab now that plugin tabs are available.
   */
  OnPluginLoaded(): void {
    // Now that plugin is loaded, we have accurate tab information
    // Always select the first tab since this is the initial load
    this.syncPluginShareCapability();
    const tabs = this.AllTabs;
    if (tabs.length > 0) {
      this.ActiveTab = tabs[0].toLowerCase();
    }
    this.cdr.detectChanges(); // zone.js 0.15: plugin loaded via async callback, force CD
  }

  private syncPluginShareCapability(): void {
    const pv = this.PluginViewer;
    if (!pv) return;
    pv.CanShare = Boolean(this._canShare && !this.IsHistoricalVersion && this.ShareRequested.observed);
    this.pluginShareSub?.unsubscribe();
    this.pluginShareSub = pv.ShareRequested.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.OnShare();
    });
  }

  private isSavingPluginContent = false;
  private pendingPluginContentSaves: Array<{
    ArtifactID: string;
    Artifact: MJArtifactEntity;
    CurrentUser: UserInfo;
    Provider: IMetadataProvider;
    ArtifactVersion: MJArtifactVersionEntity | null;
    AllVersions: MJArtifactVersionEntity[];
    Scope: ConversationScope | null;
    VersionName: string;
    Configuration: string | null;
    SerializedContent: string;
    IsServerSavedVersionSync: boolean;
  }> = [];
  private pluginContentSavePromise: Promise<void> | null = null;

  /**
   * Synchronizes the panel's version list or persists a new `MJArtifactVersionEntity` when an
   * inline-editable viewer plugin emits `ContentCommitted`. Captures the outgoing artifact
   * context synchronously so rapid switches/unmounts commit against the outgoing artifact,
   * serializes overlapping commits with per-artifact latest-wins semantics, preserves
   * `Configuration` across versions, and detects Media/Diagram version conflicts cleanly.
   */
  public async OnPluginContentCommitted(
    serializedContent: string,
    options?: { IsServerSavedVersionSync?: boolean },
  ): Promise<void> {
    if (!this.Artifact || !this.CurrentUser || !this.canEdit || this.IsHistoricalVersion) {
      return;
    }

    const pluginInstance = this.PluginViewer?.pluginInstance as
      | { IsServerSavedVersionSyncActive?: boolean }
      | null
      | undefined;
    const isServerSavedVersionSync = Boolean(
      options?.IsServerSavedVersionSync || pluginInstance?.IsServerSavedVersionSyncActive,
    );

    const commitItem = {
      ArtifactID: this.Artifact.ID,
      Artifact: this.Artifact,
      CurrentUser: this.CurrentUser,
      Provider: this.ProviderToUse,
      ArtifactVersion: this.artifactVersion,
      AllVersions: [...this.AllVersions],
      Scope: this.activeScope,
      VersionName: this.artifactVersion?.Name || this.Artifact.Name,
      Configuration: this.artifactVersion?.Configuration ?? null,
      SerializedContent: serializedContent,
      IsServerSavedVersionSync: isServerSavedVersionSync,
    };

    if (!this.pendingPluginContentSaves) {
      this.pendingPluginContentSaves = [];
    }
    const existingIdx = this.pendingPluginContentSaves.findIndex((entry) =>
      UUIDsEqual(entry.ArtifactID, commitItem.ArtifactID),
    );
    if (existingIdx >= 0) {
      this.pendingPluginContentSaves[existingIdx] = commitItem;
    } else {
      this.pendingPluginContentSaves.push(commitItem);
    }

    if (this.isSavingPluginContent && this.pluginContentSavePromise) {
      return this.pluginContentSavePromise;
    }

    this.isSavingPluginContent = true;
    this.pluginContentSavePromise = this.drainPluginContentSaveQueue();
    return this.pluginContentSavePromise;
  }

  private areDiagramPayloadsEquivalent(persisted: string, incoming: string): boolean {
    try {
      return (
        ComputeDiagramRevision(ImportDiagramFromJson(persisted)) ===
        ComputeDiagramRevision(ImportDiagramFromJson(incoming))
      );
    } catch {
      return false;
    }
  }

  private async drainPluginContentSaveQueue(): Promise<void> {
    try {
      while (this.pendingPluginContentSaves.length > 0) {
        const nextItem = this.pendingPluginContentSaves.shift()!;
        await this.executeSerializedPluginContentSave(nextItem);
      }
    } finally {
      this.isSavingPluginContent = false;
      this.pluginContentSavePromise = null;
    }
  }

  private async executeSerializedPluginContentSave(item: {
    ArtifactID: string;
    Artifact: MJArtifactEntity;
    CurrentUser: UserInfo;
    Provider: IMetadataProvider;
    ArtifactVersion: MJArtifactVersionEntity | null;
    AllVersions: MJArtifactVersionEntity[];
    Scope: ConversationScope | null;
    VersionName: string;
    Configuration: string | null;
    SerializedContent: string;
    IsServerSavedVersionSync: boolean;
  }): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(item.Provider);
      const isSameArtifact = (): boolean =>
        Boolean(this.Artifact?.ID && UUIDsEqual(this.Artifact.ID, item.ArtifactID));
      const activeVersions = isSameArtifact() ? this.AllVersions : item.AllVersions;
      const currentMaxVersion = activeVersions.reduce((max, v) => Math.max(max, v.VersionNumber || 0), 0);

      // Check whether the plugin itself already saved the new version row in the database, plus
      // the unscoped MAX(VersionNumber) so nextVersionNum never collides with another branch's version.
      const [snapshot, unscopedMaxCheck] = await Promise.all([
        this.loadScopedVersionSnapshot(item.ArtifactID, item.Scope),
        rv.RunView<{ ID: string; VersionNumber: number }>(
          {
            EntityName: 'MJ: Artifact Versions',
            ExtraFilter: `ArtifactID='${EscapeSQLString(item.ArtifactID)}'`,
            OrderBy: 'VersionNumber DESC',
            Fields: ['ID', 'VersionNumber'],
            MaxRows: 1,
            ResultType: 'simple',
          },
          item.CurrentUser,
        ),
      ]);
      const { allVersions, visibleVersions } = snapshot;

      if (!unscopedMaxCheck.Success) {
        const errMsg =
          unscopedMaxCheck.ErrorMessage || 'Failed to query latest artifact version number.';
        LogError(errMsg);
        this.notificationService.CreateSimpleNotification(errMsg, 'error', 4000);
        return;
      }

      const dbMaxVersion = Math.max(
        currentMaxVersion,
        unscopedMaxCheck.Results?.[0]?.VersionNumber ?? 0,
      );

      // Abort save if version discovery failed and could not establish the baseline (Astra H3),
      // while preserving legitimate conversation-scope exclusions (where allVersions.length > 0).
      if (snapshot.discoveryFailed || (dbMaxVersion > currentMaxVersion && allVersions.length === 0)) {
        const errMsg =
          snapshot.discoveryError ||
          'Unable to verify the latest artifact version before saving. Please reload and try again.';
        LogError(errMsg);
        this.notificationService.CreateSimpleNotification(errMsg, 'error', 5000);
        return;
      }

      if (visibleVersions.length > 0) {
        const newestInDb = visibleVersions[0];
        if ((newestInDb.VersionNumber || 0) > currentMaxVersion) {
          const fullNewest = newestInDb.ID ? await this.loadVersionContent(newestInDb.ID) : null;
          const activeVer = fullNewest ?? newestInDb;
          const persistedContent =
            typeof activeVer.Content === 'string' ? activeVer.Content : null;

          // Media plugins and local/solo Diagram saves rely on the panel as their writer and MUST
          // enforce conflict detection so a newer concurrent version from another user/agent is
          // never silently adopted in place of the local edit (H3). Diagrams compare via semantic
          // revision hash so server-persisted Yjs compactions adopt cleanly, and live VersionSaved$
          // announcements from the collab server adopt cleanly even if post-compaction live edits
          // have already occurred in memory (Astra M2).
          const isMediaArtifact = IsMediaArtifactTypeName(item.Artifact.Type);
          const isDiagramArtifact = (item.Artifact.Type ?? '').trim().toLowerCase() === 'diagram';
          const matchesPersisted =
            persistedContent !== null &&
            (persistedContent === item.SerializedContent ||
              (isDiagramArtifact && this.areDiagramPayloadsEquivalent(persistedContent, item.SerializedContent)));
          if ((!isMediaArtifact && !isDiagramArtifact) || matchesPersisted || item.IsServerSavedVersionSync) {
            if (activeVer.ID) {
              this.fullVersionCache.set(String(activeVer.ID).toLowerCase(), activeVer);
            }
            if (isSameArtifact()) {
              this.AllVersions = visibleVersions;
              this.artifactVersionIds = versionIdsOf(allVersions);
              this.applyVersionScope(this.activeScope);
              this.VersionConflictMessage = null;
              this.VersionConflictLatestVersionNumber = null;
              this.artifactVersion = activeVer;
              this.SelectedVersionNumber = activeVer.VersionNumber || dbMaxVersion;
              this.JsonContent = this.formatJSON(activeVer.Content || item.SerializedContent);
              await this.loadVersionAttributes();
              this.cdr.detectChanges();
            }
            this.emitVersionSavedEvent(
              activeVer.ID,
              activeVer.VersionNumber || dbMaxVersion,
              activeVer.Content || item.SerializedContent,
              activeVer.Configuration,
              item.Artifact,
            );
            return;
          }

          // Another collaborator or agent created a newer visible version whose content differs
          // from this edit. Never silently adopt it and discard the user's unsaved edit.
          const latestNum = activeVer.VersionNumber || newestInDb.VersionNumber || dbMaxVersion;
          const conflictMsg = `A newer version (v${latestNum}) was created while you were editing. Your edit was not saved so v${latestNum} isn't overwritten. Reload the latest version to review changes before re-applying.`;
          if (isSameArtifact()) {
            this.VersionConflictMessage = conflictMsg;
            this.VersionConflictLatestVersionNumber = latestNum;
            this.pendingPluginContentSaves = this.pendingPluginContentSaves.filter(
              (entry) => !UUIDsEqual(entry.ArtifactID, item.ArtifactID),
            );
            this.cdr.detectChanges();
          }
          this.notificationService.CreateSimpleNotification(conflictMsg, 'warning', 6000);
          return;
        }
      }

      const nextVersionNum = dbMaxVersion + 1;
      const newVer = await item.Provider.GetEntityObject<MJArtifactVersionEntity>(
        'MJ: Artifact Versions',
        item.CurrentUser,
      );
      newVer.NewRecord();
      newVer.ArtifactID = item.ArtifactID;
      newVer.UserID = item.CurrentUser.ID;
      newVer.VersionNumber = nextVersionNum;
      newVer.Name = item.VersionName;
      newVer.Content = item.SerializedContent;
      const { TypeEntity, AllTypes, Policy } = this.resolveCurrentThumbnailPolicy(item.Artifact);
      const capturedThumb =
        isSameArtifact() && Policy.Enabled && Policy.Mode === 'Rendered'
          ? await (this.PluginViewer?.PluginInstance?.CaptureRenderedThumbnail({
              maskLiveDataBlocks: Policy.MaskLiveDataBlocks,
            }) ?? Promise.resolve(null))
          : null;
      const effectiveSourceConfig =
        item.Configuration ?? (isSameArtifact() ? (this.artifactVersion?.Configuration ?? null) : null);
      const mergedConfig = BuildArtifactVersionConfigurationWithPreview(
        effectiveSourceConfig,
        item.SerializedContent,
        TypeEntity?.DriverClass ?? null,
        newVer.Name,
        {
          Policy,
          ArtifactType: TypeEntity,
          AllArtifactTypes: AllTypes,
          CapturedThumbnailDataUrl: capturedThumb,
        },
      );
      if (mergedConfig !== null) {
        newVer.Configuration = mergedConfig;
      } else if (effectiveSourceConfig !== null) {
        newVer.Configuration = effectiveSourceConfig;
      }
      const saved = await newVer.Save();
      if (saved) {
        if (newVer.ID) {
          this.fullVersionCache.set(String(newVer.ID).toLowerCase(), newVer);
        }
        if (isSameArtifact()) {
          this.VersionConflictMessage = null;
          this.VersionConflictLatestVersionNumber = null;
          this.artifactVersion = newVer;
          this.SelectedVersionNumber = nextVersionNum;
          this.AllVersions = [newVer, ...this.AllVersions];
          this.artifactVersionIds.unshift(newVer.ID);
          this.JsonContent = this.formatJSON(item.SerializedContent);
          this.cdr.detectChanges();
        }
        this.emitVersionSavedEvent(
          newVer.ID,
          nextVersionNum,
          item.SerializedContent,
          newVer.Configuration,
          item.Artifact,
        );
      } else {
        const errMsg =
          newVer.LatestResult?.CompleteMessage ||
          newVer.LatestResult?.Message ||
          'Failed to save new artifact version.';
        LogError(errMsg);
        this.notificationService.CreateSimpleNotification(errMsg, 'error', 4000);
      }
    } catch (err) {
      LogError(err);
      this.notificationService.CreateSimpleNotification(
        err instanceof Error ? err.message : 'Failed to save new artifact version.',
        'error',
        4000,
      );
    }
  }

  private resolveCurrentThumbnailPolicy(targetArtifact: MJArtifactEntity | null = this.Artifact): {
    TypeEntity: MJArtifactTypeEntity | null;
    AllTypes: ReadonlyArray<MJArtifactTypeEntity>;
    Policy: ArtifactTypeThumbnailPolicy;
  } {
    const mdEngine = this.Provider
      ? (ArtifactMetadataEngine.GetProviderInstance(
          this.Provider,
          ArtifactMetadataEngine,
        ) as ArtifactMetadataEngine)
      : ArtifactMetadataEngine.Instance;
    const allTypes = mdEngine.ArtifactTypes ?? [];
    const typeEntity =
      (targetArtifact?.TypeID
        ? allTypes.find((t) => UUIDsEqual(t.ID, targetArtifact?.TypeID))
        : undefined) ??
      (targetArtifact?.Type ? mdEngine.FindArtifactType(targetArtifact.Type) : undefined) ??
      null;
    const policy = ResolveArtifactTypeThumbnailPolicy(
      typeEntity ?? targetArtifact?.Type ?? null,
      allTypes,
      typeEntity?.DriverClass ?? null,
    );
    return { TypeEntity: typeEntity, AllTypes: allTypes, Policy: policy };
  }

  private emitVersionSavedEvent(
    versionId: string | undefined,
    versionNumber: number,
    serializedContent: string | null | undefined,
    rawConfig?: string | null,
    targetArtifact: MJArtifactEntity | null = this.Artifact,
  ): void {
    if (!targetArtifact?.ID) {
      return;
    }
    const { TypeEntity, Policy } = this.resolveCurrentThumbnailPolicy(targetArtifact);
    if (!Policy.Enabled || Policy.Mode !== 'Rendered') {
      const sanitizedConfig = MergeArtifactVersionPreviewConfig(rawConfig, null, null, true);
      this.VersionSaved.emit({
        ArtifactID: targetArtifact.ID,
        VersionID: versionId,
        VersionNumber: versionNumber,
        Configuration: sanitizedConfig,
        PreviewSnapshot: null,
        ThumbnailDataUrl: null,
        UpdatedAt: new Date(),
      });
      return;
    }

    const driverClass = TypeEntity?.DriverClass;
    const parsedConfig = ParseArtifactVersionConfiguration(rawConfig);
    const previewSnapshot =
      parsedConfig?.previewSnapshot ??
      BuildArtifactPreviewSnapshot(serializedContent, driverClass, targetArtifact.Name);
    const thumbnailDataUrl =
      parsedConfig?.thumbnailDataUrl ?? BuildSvgThumbnailDataUrl(previewSnapshot);
    const mergedConfig =
      rawConfig && parsedConfig?.previewSnapshot && parsedConfig?.thumbnailDataUrl
        ? rawConfig
        : MergeArtifactVersionPreviewConfig(rawConfig, previewSnapshot, thumbnailDataUrl);
    this.VersionSaved.emit({
      ArtifactID: targetArtifact.ID,
      VersionID: versionId,
      VersionNumber: versionNumber,
      Configuration: mergedConfig,
      PreviewSnapshot: previewSnapshot,
      ThumbnailDataUrl: thumbnailDataUrl,
      UpdatedAt: new Date(),
    });
  }

  /** @deprecated Use {@link OnPluginLoaded}. */
  onPluginLoaded(): void {
    return this.OnPluginLoaded();
  }

  private parseAttributeValue(value: string | null | undefined): string | null {
    if (!value) return null;

    // Check if it's a JSON-encoded string (starts and ends with quotes)
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        return JSON.parse(value);
      } catch (e) {
        console.warn('Failed to parse attribute value as JSON:', e);
        return value;
      }
    }

    return value;
  }

  /**
   * Clean up double-escaped characters that appear in LLM-generated HTML
   * Removes literal "\\n" and "\\t" which cause rendering issues
   */
  private cleanEscapedCharacters(html: string): string {
    // Remove escaped newlines (\\n becomes nothing)
    // HTML doesn't need whitespace for formatting, and these cause display issues
    let cleaned = html.replace(/\\n/g, '');

    // Remove escaped tabs
    cleaned = cleaned.replace(/\\t/g, '');

    // Remove double-escaped tabs
    cleaned = cleaned.replace(/\\\\t/g, '');

    // Remove double-escaped newlines
    cleaned = cleaned.replace(/\\\\n/g, '');

    return cleaned;
  }

  /**
   * Process pre-fetched collection association data.
   * Accepts the batch result from loadArtifact() to avoid duplicate queries.
   */
  private async processCollectionAssociations(
    collectionsResult?: ChildRowsResult<CollectionArtifactRow>,
    artifactId: string = this.artifactId,
    loadToken: number = this.artifactLoadToken
  ): Promise<void> {
    if (!artifactId) return;
    const isCurrentLoad = () => this.isCurrentArtifactLoad(artifactId, loadToken);

    try {
      // If no pre-fetched data, fetch it (used by selectVersion/saveToCollections reload)
      let collectionRows: CollectionArtifactRow[] = [];
      if (collectionsResult?.Success && collectionsResult.Results) {
        collectionRows = collectionsResult.Results;
      } else {
        const query = this.buildCollectionArtifactsQuery(this.artifactVersionIds);
        if (query) {
          const rv = RunView.FromMetadataProvider(this.ProviderToUse);
          const result = await rv.RunView<CollectionArtifactRow>(query, this.CurrentUser);
          collectionRows = result.Success ? result.Results : [];
        }
      }
      if (!isCurrentLoad()) {
        return;
      }

      // Store as simple objects — these are read-only display data
      this.ArtifactCollections = collectionRows;

      // Filter to get only collections containing the CURRENT version
      const currentVersionId = this.artifactVersion?.ID;
      if (currentVersionId) {
        const currentIdStr = String(currentVersionId).toLowerCase();
        this.CurrentVersionCollections = collectionRows.filter(ca => {
          const versionIdStr = String(ca.ArtifactVersionID || '').toLowerCase();
          return versionIdStr && currentIdStr && versionIdStr === currentIdStr;
        });
      } else {
        this.CurrentVersionCollections = [];
      }

      // Load the primary collection details if exists
      if (this.ArtifactCollections.length > 0) {
        const collectionId = this.ArtifactCollections[0].CollectionID;
        if (collectionId) {
          const md = this.ProviderToUse;
          const primaryCollection = await md.GetEntityObject<MJCollectionEntity>('MJ: Collections', this.CurrentUser);
          await primaryCollection.Load(collectionId);
          if (!isCurrentLoad()) {
            return;
          }
          this.PrimaryCollection = primaryCollection;
        }
      } else {
        this.PrimaryCollection = null;
      }
    } catch (err) {
      if (!isCurrentLoad()) {
        return;
      }
      console.error('Error processing collection associations:', err);
    } finally {
      if (isCurrentLoad()) {
        this.cdr.detectChanges();
      }
    }
  }

  /**
   * @deprecated Use processCollectionAssociations() instead. Kept as a shim for callers
   * that don't have pre-fetched data (e.g., selectVersion, saveToCollections).
   */
  private async loadCollectionAssociations(): Promise<void> {
    return this.processCollectionAssociations();
  }

  get IsInCollection(): boolean {
    return this.CurrentVersionCollections.length > 0;
  }

  /** @deprecated Use {@link IsInCollection}. */
  get isInCollection(): boolean {
    return this.IsInCollection;
  }

  /**
   * Get collection IDs that already contain the current version
   * Used to exclude them from the save picker
   */
  get CurrentVersionCollectionIds(): string[] {
    return this.CurrentVersionCollections.map(ca => ca.CollectionID);
  }

  /** @deprecated Use {@link CurrentVersionCollectionIds}. */
  get currentVersionCollectionIds(): string[] {
    return this.CurrentVersionCollectionIds;
  }

  OnCopyToClipboard(): void {
    // Get content from the currently active tab instead of always copying jsonContent
    const tabData = this.GetTabContent(this.ActiveTab);
    if (tabData?.content) {
      navigator.clipboard.writeText(tabData.content);
    } else if (this.JsonContent) {
      // Fallback to jsonContent if tab content not found
      navigator.clipboard.writeText(this.JsonContent);
    }
  }

  /** @deprecated Use {@link OnCopyToClipboard}. */
  onCopyToClipboard(): void {
    return this.OnCopyToClipboard();
  }

  OnCopyDisplayContent(): void {
    const content = this.DisplayHtml || this.DisplayMarkdown;
    if (content) {
      navigator.clipboard.writeText(content).catch(err => {
        console.error('Failed to copy to clipboard:', err);
      });
    }
  }

  /** @deprecated Use {@link OnCopyDisplayContent}. */
  onCopyDisplayContent(): void {
    return this.OnCopyDisplayContent();
  }

  OnPrintDisplayContent(): void {
    // Try to delegate to the plugin viewer's print method
    const pluginInstance = this.PluginViewer?.PluginInstance as
      | (typeof this.PluginViewer extends undefined ? never : { PrintHtml?: () => void; printHtml?: () => void })
      | null
      | undefined;
    if (pluginInstance) {
      if (typeof pluginInstance.PrintHtml === 'function') {
        pluginInstance.PrintHtml();
        return;
      }
      if (typeof pluginInstance.printHtml === 'function') {
        pluginInstance.printHtml();
        return;
      }
    }

    // Fallback: isolate extracted HTML or Markdown inside a sandboxed print iframe
    // (sandbox="allow-modals", never allow-same-origin) without document.write()
    const content = this.DisplayHtml || this.DisplayMarkdown;
    if (content) {
      PrintHtmlInSandboxedIframe(content, {
        Title: this.Artifact?.Name || 'Print',
        AlreadyPlainText: !this.DisplayHtml,
      });
    }
  }

  /** @deprecated Use {@link OnPrintDisplayContent}. */
  onPrintDisplayContent(): void {
    return this.OnPrintDisplayContent();
  }

  ToggleVersionDropdown(): void {
    if (this.AllVersions.length > 1) {
      this.ShowVersionDropdown = !this.ShowVersionDropdown;
    }
  }

  /** @deprecated Use {@link ToggleVersionDropdown}. */
  toggleVersionDropdown(): void {
    return this.ToggleVersionDropdown();
  }

  async SelectVersion(version: MJArtifactVersionEntity): Promise<void> {
    this.flushActivePluginPendingCommit();
    const selection = ++this.versionSelectionToken;
    this.ShowVersionDropdown = false;
    this.IsCompareMode = false;

    // Keep the label and the document together until the requested content is available.
    const fullVersion = await this.loadVersionContent(version.ID);
    if (selection !== this.versionSelectionToken) return;
    if (!fullVersion) {
      this.notificationService.CreateSimpleNotification(`Could not load v${version.VersionNumber}.`, 'error');
      return;
    }

    this.ScopeNotice = null;
    this.SelectedVersionNumber = fullVersion.VersionNumber || 1;
    this.artifactVersion = fullVersion;
    this.JsonContent = this.formatJSON(fullVersion.Content || '{}');
    this.cdr.markForCheck();
    this.cdr.detectChanges();

    // Load attributes and collection data in parallel
    await Promise.all([
      this.loadVersionAttributes(),
      this.loadCollectionAssociations(),
      this.loadLinksData()
    ]);

    if (selection === this.versionSelectionToken) {
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link SelectVersion}. */
  async selectVersion(version: MJArtifactVersionEntity): Promise<void> {
    return this.SelectVersion(version);
  }

  /**
   * Returns the active viewer plugin's custom visual diff component class when implemented,
   * or `null` when only the universal JSON Tree / Unified / Split compare views apply.
   */
  public get ActiveVisualDiffComponentType(): Type<IArtifactVersionDiffViewer> | null {
    const plugin = this.PluginViewer?.pluginInstance;
    if (plugin?.SupportsVersionDiff) {
      return plugin.GetVersionDiffComponentType();
    }
    return null;
  }

  /**
   * Opens the Git-style Version History & Compare workspace.
   * Defaults to comparing the currently viewed version against its immediate predecessor
   * (or `v1 -> HEAD` when currently viewing the oldest version).
   */
  public async OpenVersionCompare(baseVersionNum?: number, targetVersionNum?: number): Promise<void> {
    this.ShowVersionDropdown = false;
    if (this.AllVersions.length < 2) {
      return;
    }

    let resolvedBase = baseVersionNum;
    let resolvedTarget = targetVersionNum;

    if (resolvedBase == null || resolvedTarget == null) {
      const selectedIdx = this.AllVersions.findIndex(v => v.VersionNumber === this.SelectedVersionNumber);
      const effectiveIdx = selectedIdx >= 0 ? selectedIdx : 0;
      const currentVer = this.AllVersions[effectiveIdx];
      const olderNeighbor = this.AllVersions[effectiveIdx + 1];

      if (olderNeighbor) {
        resolvedBase = resolvedBase ?? olderNeighbor.VersionNumber;
        resolvedTarget = resolvedTarget ?? currentVer.VersionNumber;
      } else {
        resolvedBase = resolvedBase ?? currentVer.VersionNumber;
        resolvedTarget = resolvedTarget ?? this.AllVersions[0].VersionNumber;
      }
    }

    this.IsCompareMode = true;
    await this.OnComparePairChanged({
      baseVersionNumber: resolvedBase,
      targetVersionNumber: resolvedTarget,
    });
  }

  /**
   * Exits Version Compare mode and returns immediately to the mounted viewer.
   */
  public ExitVersionCompare(): void {
    this.IsCompareMode = false;
    this.ShowVersionDropdown = false;
    this.cdr.detectChanges();
  }

  /**
   * Loads both compared `MJArtifactVersionEntity` records (from cache or DB) whenever the
   * user selects a different Base/Target pair or clicks a commit in the Git timeline.
   */
  public async OnComparePairChanged(pair: { baseVersionNumber: number; targetVersionNumber: number }): Promise<void> {
    const token = ++this.compareLoadToken;
    this.CompareBaseVersionNumber = pair.baseVersionNumber;
    this.CompareTargetVersionNumber = pair.targetVersionNumber;
    this.IsLoadingCompareVersions = true;
    this.cdr.detectChanges();

    try {
      const [baseEntity, targetEntity] = await Promise.all([
        this.resolveFullVersionByNumber(pair.baseVersionNumber),
        this.resolveFullVersionByNumber(pair.targetVersionNumber),
      ]);
      if (token !== this.compareLoadToken) {
        return;
      }
      this.CompareBaseVersion = baseEntity;
      this.CompareTargetVersion = targetEntity;
    } finally {
      if (token === this.compareLoadToken) {
        this.IsLoadingCompareVersions = false;
        this.cdr.detectChanges();
      }
    }
  }

  private async resolveFullVersionByNumber(versionNumber: number): Promise<MJArtifactVersionEntity | null> {
    if (this.artifactVersion?.VersionNumber === versionNumber && typeof this.artifactVersion.Content === 'string') {
      if (this.artifactVersion.ID) {
        this.fullVersionCache.set(String(this.artifactVersion.ID).toLowerCase(), this.artifactVersion);
      }
      return this.artifactVersion;
    }

    const meta = this.AllVersions.find(v => v.VersionNumber === versionNumber);
    if (!meta) {
      return null;
    }

    if (meta.ID) {
      const cached = this.fullVersionCache.get(String(meta.ID).toLowerCase());
      if (cached && typeof cached.Content === 'string') {
        return cached;
      }
      const loaded = await this.loadVersionContent(meta.ID);
      if (loaded) {
        return loaded;
      }
    }

    // Fallback when in-memory version objects already carry Content (e.g., unit/DOM fixtures)
    if (typeof meta.Content === 'string') {
      return meta;
    }
    return null;
  }

  /**
   * Non-destructively restores an older version by creating a new latest `MJ: Artifact Versions`
   * checkpoint (`v(N+1)`) with `Description = "Restored from vK"`.
   */
  public async OnRestoreComparedVersion(versionNumber: number): Promise<void> {
    if (!this.Artifact || !this.CurrentUser || !this.canEdit || this.IsRestoringVersion) {
      return;
    }
    this.IsRestoringVersion = true;
    this.cdr.detectChanges();

    try {
      const sourceVersion = await this.resolveFullVersionByNumber(versionNumber);
      if (!sourceVersion) {
        this.notificationService.CreateSimpleNotification(
          `Could not load v${versionNumber} content to restore.`,
          'error',
          4000
        );
        return;
      }

      const md = this.ProviderToUse;
      if (sourceVersion.ID && this.Artifact?.ID) {
        const serverRestore = await this.collabService.RestoreArtifactVersion(
          this.Artifact.ID,
          sourceVersion.ID,
          this.ProviderToUse,
        );
        if (serverRestore.Supported) {
          if (serverRestore.Success && serverRestore.VersionID) {
            const restoredVer = await md.GetEntityObject<MJArtifactVersionEntity>(
              'MJ: Artifact Versions',
              this.CurrentUser,
            );
            let loaded = false;
            try {
              loaded = await restoredVer.Load(serverRestore.VersionID);
            } catch (loadErr) {
              LogError(loadErr);
              loaded = false;
            }
            if (!loaded) {
              LogError(
                `ArtifactViewerPanelComponent: server restored version '${serverRestore.VersionID}' (v${serverRestore.VersionNumber ?? '?'}) could not be loaded.`,
              );
              const scope = this.activeScope;
              const singleVerFilter = serverRestore.VersionID
                ? `ArtifactID='${EscapeSQLString(this.Artifact.ID)}' AND ID='${EscapeSQLString(serverRestore.VersionID)}'`
                : `ArtifactID='${EscapeSQLString(this.Artifact.ID)}' AND VersionNumber=${Math.floor(serverRestore.VersionNumber!)}`;
              const singleVerQuery: RunViewParams = {
                EntityName: 'MJ: Artifact Versions',
                ExtraFilter: singleVerFilter,
                MaxRows: 1,
                ResultType: 'entity_object',
              };
              const { allVersions, visibleVersions, extraResults } = await this.loadScopedVersionSnapshot(
                this.Artifact.ID,
                scope,
                [singleVerQuery],
              );
              const singleVerRes = extraResults[0];

              if (singleVerRes?.Success && singleVerRes.Results && singleVerRes.Results.length > 0) {
                const matched = singleVerRes.Results[0] as MJArtifactVersionEntity;
                const baseList = visibleVersions.length > 0 ? visibleVersions : this.AllVersions;
                this.AllVersions = [matched, ...baseList.filter(v => !UUIDsEqual(v.ID, matched.ID))];
                this.artifactVersionIds = versionIdsOf(allVersions.length > 0 ? allVersions : this.AllVersions);
                if (matched.ID && !this.artifactVersionIds.some(id => UUIDsEqual(id, matched.ID))) {
                  this.artifactVersionIds.unshift(matched.ID);
                }
                this.applyVersionScope(scope);

                if (matched.ID) {
                  this.fullVersionCache.set(String(matched.ID).toLowerCase(), matched);
                }
                this.artifactVersion = matched;
                const restoredVersionNum =
                  matched.VersionNumber ?? serverRestore.VersionNumber ?? versionNumber + 1;
                this.SelectedVersionNumber = restoredVersionNum;
                this.JsonContent = this.formatJSON(matched.Content || '{}');
                this.IsCompareMode = false;
                await this.loadVersionAttributes();
                this.emitVersionSavedEvent(
                  matched.ID,
                  restoredVersionNum,
                  matched.Content,
                  matched.Configuration,
                );
                this.notificationService.CreateSimpleNotification(
                  `Restored v${versionNumber} as new version v${restoredVersionNum}`,
                  'success',
                  3500,
                );
                return;
              }

              this.notificationService.CreateSimpleNotification(
                `Restored v${versionNumber} on server, but could not reload the new version record. Please refresh.`,
                'error',
                4000,
              );
              return;
            }

            const restoredVersionNum =
              serverRestore.VersionNumber ??
              (restoredVer.VersionNumber ? restoredVer.VersionNumber : versionNumber + 1);
            if (serverRestore.VersionID) {
              this.fullVersionCache.set(String(serverRestore.VersionID).toLowerCase(), restoredVer);
            }
            this.artifactVersion = restoredVer;
            this.SelectedVersionNumber = restoredVersionNum;
            this.AllVersions = [restoredVer, ...this.AllVersions.filter(v => !UUIDsEqual(v.ID, restoredVer.ID))];
            this.artifactVersionIds.unshift(restoredVer.ID);
            this.applyVersionScope(this.activeScope);
            this.JsonContent = this.formatJSON(restoredVer.Content || '{}');
            this.IsCompareMode = false;
            await this.loadVersionAttributes();
            this.emitVersionSavedEvent(
              restoredVer.ID,
              restoredVersionNum,
              restoredVer.Content,
              restoredVer.Configuration,
            );
            this.notificationService.CreateSimpleNotification(
              `Restored v${versionNumber} as new version v${restoredVersionNum}`,
              'success',
              3500,
            );
            return;
          } else {
            this.notificationService.CreateSimpleNotification(
              serverRestore.ErrorMessage || `Failed to restore v${versionNumber}`,
              'error',
              4000,
            );
            return;
          }
        }
      }

      const rv = RunView.FromMetadataProvider(md);
      const maxRes = await rv.RunView<{ VersionNumber: number }>(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ArtifactID='${EscapeSQLString(this.Artifact.ID)}'`,
          OrderBy: 'VersionNumber DESC',
          Fields: ['VersionNumber'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        this.CurrentUser,
      );
      const currentMaxVersion = Math.max(
        this.AllVersions.reduce((max, v) => Math.max(max, v.VersionNumber || 0), 0),
        maxRes.Success && maxRes.Results?.[0]?.VersionNumber ? maxRes.Results[0].VersionNumber : 0,
      );
      const nextVersionNum = currentMaxVersion + 1;

      const restoredVer = await md.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', this.CurrentUser);
      restoredVer.NewRecord();
      restoredVer.ArtifactID = this.Artifact.ID;
      restoredVer.UserID = this.CurrentUser.ID;
      restoredVer.VersionNumber = nextVersionNum;
      restoredVer.Name = sourceVersion.Name || this.Artifact.Name;
      restoredVer.Description = `Restored from v${versionNumber}`;
      restoredVer.Comments = `Restored from v${versionNumber}`;
      restoredVer.Content = sourceVersion.Content;
      const { TypeEntity, AllTypes, Policy } = this.resolveCurrentThumbnailPolicy();
      const sourceParsedConfig = ParseArtifactVersionConfiguration(sourceVersion.Configuration);
      const restoredConfig = BuildArtifactVersionConfigurationWithPreview(
        sourceVersion.Configuration,
        sourceVersion.Content,
        TypeEntity?.DriverClass ?? null,
        restoredVer.Name,
        {
          Policy,
          ArtifactType: TypeEntity,
          AllArtifactTypes: AllTypes,
          CapturedThumbnailDataUrl: sourceParsedConfig?.thumbnailDataUrl ?? null,
        },
      );
      if (restoredConfig !== null && restoredConfig !== undefined) {
        restoredVer.Configuration = restoredConfig;
      }

      const saved = await restoredVer.Save();
      if (saved) {
        if (restoredVer.ID) {
          this.fullVersionCache.set(String(restoredVer.ID).toLowerCase(), restoredVer);
        }
        this.artifactVersion = restoredVer;
        this.SelectedVersionNumber = nextVersionNum;
        this.AllVersions = [restoredVer, ...this.AllVersions];
        this.artifactVersionIds.unshift(restoredVer.ID);
        this.applyVersionScope(this.activeScope);
        this.JsonContent = this.formatJSON(restoredVer.Content || '{}');
        this.IsCompareMode = false;
        this.emitVersionSavedEvent(
          restoredVer.ID,
          nextVersionNum,
          restoredVer.Content,
          restoredVer.Configuration,
        );
        this.notificationService.CreateSimpleNotification(
          `Restored v${versionNumber} as new version v${nextVersionNum}`,
          'success',
          3500
        );
      } else {
        this.notificationService.CreateSimpleNotification(
          `Failed to restore v${versionNumber}`,
          'error',
          4000
        );
      }
    } catch (err) {
      LogError(err);
      this.notificationService.CreateSimpleNotification(
        `Error restoring v${versionNumber}: ${err instanceof Error ? err.message : String(err)}`,
        'error',
        4000
      );
    } finally {
      this.IsRestoringVersion = false;
      this.cdr.detectChanges();
    }
  }

  async OnSaveToLibrary(): Promise<void> {
    // Always show the collection picker modal
    // Artifacts can be saved to multiple collections
    this.SaveToCollectionRequested.emit({
      artifactId: this.artifactId,
      excludedCollectionIds: this.ExcludedCollectionIds
    });
  }

  /** @deprecated Use {@link OnSaveToLibrary}. */
  async onSaveToLibrary(): Promise<void> {
    return this.OnSaveToLibrary();
  }

  get ExcludedCollectionIds(): string[] {
    // Return IDs of collections that already contain the CURRENT VERSION
    // This allows saving different versions to the same collection
    const excluded = this.CurrentVersionCollections
      .filter(ca => ca.CollectionID)
      .map(ca => String(ca.CollectionID));
    return excluded;
  }

  /** @deprecated Use {@link ExcludedCollectionIds}. */
  get excludedCollectionIds(): string[] {
    return this.ExcludedCollectionIds;
  }

  /**
   * Reload the cached set of collections that contain the *current version* of this artifact.
   * Called by the chat-area after the collection picker reports successful saves so the bookmark
   * icon and "already saved" exclusion list refresh without a full artifact reload.
   */
  public async ReloadCollectionAssociations(): Promise<void> {
    await this.loadCollectionAssociations();
  }

  /**
   * @deprecated Writes are now owned by the picker modal so the dialog can render per-collection
   * progress and partial-failure UI. Kept for any external consumer that still calls it; new code
   * should pass `artifactVersionId` to the picker and listen for its `completed` event.
   */
  async saveToCollections(collectionIds: string[]): Promise<boolean> {
    if (!this.artifactId || collectionIds.length === 0) {
      return false;
    }

    try {
      const md = this.ProviderToUse;
      let successCount = 0;

      // Get current version ID - save the version being viewed
      const currentVersionId = this.artifactVersion?.ID;
      if (!currentVersionId) {
        console.error('No current version ID available');
        MJNotificationService.Instance.CreateSimpleNotification(
          'Cannot save: no version selected',
          'error'
        );
        return false;
      }

      // Save artifact version to each selected collection
      for (const collectionId of collectionIds) {
        // Double check this exact version doesn't already exist in the collection
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const existingResult = await rv.RunView<MJCollectionArtifactEntity>({
          EntityName: 'MJ: Collection Artifacts',
          ExtraFilter: `CollectionID='${collectionId}' AND ArtifactVersionID='${currentVersionId}'`,
          ResultType: 'entity_object'
        }, this.CurrentUser);

        if (existingResult.Success && existingResult.Results && existingResult.Results.length > 0) {
          continue;
        }

        // Create junction record with version ID
        const collectionArtifact = await md.GetEntityObject<MJCollectionArtifactEntity>('MJ: Collection Artifacts', this.CurrentUser);
        collectionArtifact.CollectionID = collectionId;
        collectionArtifact.ArtifactVersionID = currentVersionId;
        collectionArtifact.Sequence = 0;

        const saved = await collectionArtifact.Save();
        if (saved) {
          successCount++;
        } else {
          console.error(`Failed to save artifact version to collection ${collectionId}`);
        }
      }

      if (successCount > 0) {
        MJNotificationService.Instance.CreateSimpleNotification(
          `Artifact saved to ${successCount} collection(s) successfully!`,
          'success',
          3000
        );

        // Reload collection associations to update the bookmark icon state
        await this.loadCollectionAssociations();
        return true;
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          'Failed to save artifact to any collections',
          'error'
        );
        return false;
      }
    } catch (err) {
      console.error('Error saving to collections:', err);
      LogError(err);
      MJNotificationService.Instance.CreateSimpleNotification(
        'Error saving artifact to collections. Please try again.',
        'error'
      );
      return false;
    }
  }

  /**
   * Process links data using pre-fetched batch results from loadArtifact().
   * Reuses collection data from the same batch to avoid duplicate queries.
   */
  private async processLinksData(
    collectionsResult?: ChildRowsResult<CollectionArtifactRow>,
    convDetailResult?: ChildRowsResult<ConversationLinkRow>,
    artifactId: string = this.artifactId,
    loadToken: number = this.artifactLoadToken
  ): Promise<void> {
    if (!artifactId) return;
    const isCurrentLoad = () => this.isCurrentArtifactLoad(artifactId, loadToken);

    // Clear old links data first to prevent stale data from previous artifact
    this.clearLinksData();

    try {
      const md = this.ProviderToUse;
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);

      // Use pre-fetched collection data or fetch if not provided
      let collectionRows: CollectionArtifactRow[] = [];
      if (collectionsResult?.Success && collectionsResult.Results) {
        collectionRows = collectionsResult.Results;
      } else {
        const query = this.buildCollectionArtifactsQuery(this.artifactVersionIds);
        if (query) {
          const result = await rv.RunView<CollectionArtifactRow>(query, this.CurrentUser);
          collectionRows = result.Success ? result.Results : [];
        }
      }
      if (!isCurrentLoad()) {
        return;
      }

      // Get unique collection IDs and load collection details
      const collectionIds = [...new Set(
        collectionRows.map(ca => ca.CollectionID)
      )].filter(Boolean);

      if (collectionIds.length > 0) {
        const collectionsFilter = collectionIds.map(id => `ID='${EscapeSQLString(id)}'`).join(' OR ');
        const collectionsEntityResult = await rv.RunView<CollectionRow>({
          EntityName: 'MJ: Collections',
          ExtraFilter: collectionsFilter,
          Fields: ['ID', 'Name', 'OwnerID', 'Description'],
          ResultType: 'simple'
        }, this.CurrentUser);
        if (!isCurrentLoad()) {
          return;
        }

        if (collectionsEntityResult.Success && collectionsEntityResult.Results) {
          this.AllCollections = collectionsEntityResult.Results;
        }
      }

      // Use pre-fetched conversation detail artifact data or fetch if not provided
      let convDetailRows: ConversationLinkRow[] = [];
      if (convDetailResult?.Success && convDetailResult.Results) {
        convDetailRows = convDetailResult.Results;
      } else {
        const query = this.buildConversationLinkQuery(this.artifactVersionIds);
        if (query) {
          const result = await rv.RunView<ConversationLinkRow>(query, this.CurrentUser);
          convDetailRows = result.Success ? result.Results : [];
        }
      }
      if (!isCurrentLoad()) {
        return;
      }

      // Load origin conversation if we have a link
      if (convDetailRows.length > 0) {
        const conversationDetailId = convDetailRows[0].ConversationDetailID;
        const artifactVersionId = convDetailRows[0].ArtifactVersionID;

        if (!isCurrentLoad()) {
          return;
        }
        this.OriginConversationVersionId = artifactVersionId;

        // Load conversation detail to get conversation ID
        const conversationDetail = await md.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', this.CurrentUser);
        const detailLoaded = await conversationDetail.Load(conversationDetailId);
        if (!isCurrentLoad()) {
          return;
        }

        if (detailLoaded && conversationDetail.ConversationID) {
          const conversation = await md.GetEntityObject<MJConversationEntity>('MJ: Conversations', this.CurrentUser);
          const loaded = await conversation.Load(conversationDetail.ConversationID);
          if (!isCurrentLoad()) {
            return;
          }

          if (loaded) {
            // Check if user has access (is owner or participant)
            const userIsOwner = UUIDsEqual(conversation.UserID, this.CurrentUser.ID);

            // conversation-scope: access check; a message on any branch makes the user a participant
            const participantResult = await rv.RunView({
              EntityName: 'MJ: Conversation Details',
              ExtraFilter: `ConversationID='${conversation.ID}' AND UserID='${this.CurrentUser.ID}'`,
              MaxRows: 1,
              SkipTotalRowCount: true,
              Fields: ['ID'],
              ResultType: 'simple'
            }, this.CurrentUser);
            if (!isCurrentLoad()) {
              return;
            }

            const userIsParticipant = participantResult.Success &&
                                       participantResult.Results &&
                                       participantResult.Results.length > 0;

            this.OriginConversation = conversation;
            this.HasAccessToOriginConversation = userIsOwner || userIsParticipant;
          }
        }
      }
    } catch (error) {
      if (!isCurrentLoad()) {
        return;
      }
      console.error('Error loading links data:', error);
    } finally {
      if (isCurrentLoad()) {
        this.cdr.detectChanges();
      }
    }
  }

  /**
   * @deprecated Use processLinksData() instead. Kept as shim for callers without pre-fetched data.
   */
  private async loadLinksData(): Promise<void> {
    return this.processLinksData();
  }

  get LinksToShow(): Array<{type: 'conversation' | 'collection'; id: string; name: string; hasAccess: boolean}> {
    const links: Array<{type: 'conversation' | 'collection'; id: string; name: string; hasAccess: boolean}> = [];

    // Get current version ID being viewed
    const currentVersionId = this.artifactVersion?.ID;

    // RULE: In conversation context, show ONLY collection links
    // RULE: In collection context, show ONLY conversation links
    if (this.ViewContext === 'conversation') {
      // Show all collections containing this artifact (any version)
      for (const collection of this.AllCollections) {
        links.push({
          type: 'collection',
          id: collection.ID,
          name: collection.Name,
          hasAccess: true
        });
      }
    } else if (this.ViewContext === 'collection') {
      // Show origin conversation if it exists
      // Show for ALL versions of the artifact, not just the original version that was added
      if (this.OriginConversation) {
        links.push({
          type: 'conversation',
          id: this.OriginConversation.ID,
          name: this.OriginConversation.Name || 'Untitled Conversation',
          hasAccess: this.HasAccessToOriginConversation
        });
      }
    }
    // If viewContext is null, show nothing (no links)

    return links;
  }

  /** @deprecated Use {@link LinksToShow}. */
  get linksToShow(): Array<{type: 'conversation' | 'collection'; id: string; name: string; hasAccess: boolean}> {
    return this.LinksToShow;
  }

  /**
   * Navigate to a linked conversation or collection
   */
  OnNavigateToLink(link: {type: 'conversation' | 'collection'; id: string; name: string; hasAccess: boolean}): void {
    if (!link.hasAccess) {
      return;
    }

    // Include artifact ID, version number, and version ID so destination can show the artifact with correct URL
    this.NavigateToLink.emit({
      type: link.type,
      id: link.id,
      artifactId: this.artifactId,
      versionNumber: this.SelectedVersionNumber,
      versionId: this.artifactVersion?.ID
    });
  }

  /** @deprecated Use {@link OnNavigateToLink}. */
  onNavigateToLink(link: {type: 'conversation' | 'collection'; id: string; name: string; hasAccess: boolean}): void {
    return this.OnNavigateToLink(link);
  }

  OnClose(): void {
    this.Closed.emit();
  }

  /** @deprecated Use {@link OnClose}. */
  onClose(): void {
    return this.OnClose();
  }

  OnShare(): void {
    this.ShareRequested.emit(this.artifactId);
  }

  /** True while an export is being prepared: the header button shows progress and ignores clicks. */
  IsExporting = false;
  public IsTransferDialogOpen = false;
  public TransferDialogMode: 'import' | 'export' = 'export';

  /** True for collaborative Office/ODF-compatible artifact types that support lossless round-trip transfer. */
  public get SupportsOfficeRoundTripTransfer(): boolean {
    const typeName = this.artifact?.Type ?? '';
    return typeName === 'Markdown Document' || typeName === 'Excel Spreadsheet' || typeName === 'Presentation';
  }

  /** Opens the drop-in lossless Office/ODF import or export dialog for this artifact. */
  public OpenOfficeTransferDialog(mode: 'import' | 'export'): void {
    this.TransferDialogMode = mode;
    this.IsTransferDialogOpen = true;
    this.cdr.detectChanges();
  }

  public async OnOfficeTransferCompleted(): Promise<void> {
    if (this.TransferDialogMode === 'import' && this.artifactId) {
      await this.loadArtifact();
    }
  }

  /** The export formats the loaded viewer offers. The header shows no Export button when empty. */
  get ExportOptions(): ArtifactExportOption[] {
    const base = this.pluginViewer?.GetExportOptions() ?? [];
    if (!this.SupportsOfficeRoundTripTransfer || !this.artifactId) {
      return base;
    }
    const roundTrip: ArtifactExportOption[] = [
      {
        Key: '__office_roundtrip_export__',
        Label: 'Round-Trip Export (OpenXML / ODF)…',
        Icon: 'fa-solid fa-file-shield',
        Description: 'Lossless patch with comments & tracked changes',
        Group: 'Lossless Transfer',
      },
      {
        Key: '__office_roundtrip_import__',
        Label: 'Import New Version (.docx/.xlsx/.pptx/.odt/.ods/.odp)…',
        Icon: 'fa-solid fa-file-import',
        Description: 'Update from Office or OpenDocument file',
        Group: 'Lossless Transfer',
      },
    ];
    return [...base, ...roundTrip];
  }

  /** True when the option at `index` starts a new group, so the menu shows the group's heading above it. */
  StartsExportGroup(options: ArtifactExportOption[], index: number): boolean {
    const group = options[index]?.Group;
    return !!group && group !== options[index - 1]?.Group;
  }

  /** Closes the version dropdown on any click outside it (it stops its own clicks) or on Escape. */
  @HostListener('document:click')
  @HostListener('document:keydown.escape')
  CloseHeaderMenus(): void {
    if (this.ShowVersionDropdown) {
      this.ShowVersionDropdown = false;
      this.cdr.detectChanges();
    }
  }

  /** Runs the chosen Export menu option through the viewer and tells the user if it fails. */
  async OnExport(option: ArtifactExportOption): Promise<void> {
    if (option.Key === '__office_roundtrip_export__') {
      this.OpenOfficeTransferDialog('export');
      return;
    }
    if (option.Key === '__office_roundtrip_import__') {
      this.OpenOfficeTransferDialog('import');
      return;
    }
    if (option.DisabledReason || this.IsExporting) {
      return;
    }
    this.IsExporting = true;
    this.cdr.detectChanges();
    try {
      await this.pluginViewer?.RunExport(option.Key);
    } catch (error) {
      console.error(`[ArtifactViewerPanel] Export "${option.Key}" failed:`, error);
      this.notificationService.CreateSimpleNotification(`Could not export ${option.Label}. See the browser console for details.`, 'error', 5000);
    } finally {
      this.IsExporting = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnShare}. */
  onShare(): void {
    return this.OnShare();
  }

  OnMaximizeToggle(): void {
    this.MaximizeToggled.emit();
  }

  /** @deprecated Use {@link OnMaximizeToggle}. */
  onMaximizeToggle(): void {
    return this.OnMaximizeToggle();
  }

  /**
   * Handle entity record open request from artifact viewer plugin (React component)
   * Propagates the event up to parent components
   */
  OnOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
    this.OpenEntityRecord.emit(event);
  }

  /**
   * Handle opening a referenced `MJ: Queries` record from the unified SQL composition viewer.
   */
  public OnOpenQueryRecordFromSql(event: { queryId: string; queryName: string }): void {
    if (!event?.queryId) {
      return;
    }
    this.OpenEntityRecord.emit({
      entityName: 'MJ: Queries',
      compositeKey: CompositeKey.FromID(event.queryId),
    });
  }

  /** True once the graph engine reports a graph that projects document relations. */
  public HasRelationGraphs = false;

  /** A related artifact was picked in the Related tab. */
  OnRelatedArtifactOpen(artifactId: string): void {
    if (this.OpenArtifactRequested.observed) {
      this.OpenArtifactRequested.emit(artifactId);
    } else {
      this.artifactId = artifactId;
    }
  }

  /** A related record that is not an artifact was picked in the Related tab. */
  OnRelatedRecordOpen(selection: ArtifactRelatedSelection): void {
    const entity = this.ProviderToUse.EntityByName(selection.EntityName);
    if (!entity) {
      LogError(`Artifact viewer: related record entity "${selection.EntityName}" is not in metadata`);
      return;
    }
    this.OpenEntityRecord.emit({ entityName: selection.EntityName, compositeKey: CompositeKey.FromURLSegment(entity, selection.RecordID) });
  }

  /** Load the graph engine in the background and show the Related tab when a relation graph exists. */
  private async detectRelationGraphs(): Promise<void> {
    try {
      const provider = this.ProviderToUse;
      const engine = GraphEngine.GetProviderInstance<GraphEngine>(provider, GraphEngine) as GraphEngine;
      await engine.Config(false, provider.CurrentUser, provider);
      const has = RelationGraphNames(engine).length > 0;
      if (has !== this.HasRelationGraphs) {
        this.HasRelationGraphs = has;
        this.cdr.markForCheck();
      }
    } catch (error) {
      LogError(`Artifact viewer: could not check for relation graphs: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** @deprecated Use {@link OnOpenEntityRecord}. */
  onOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
    return this.OnOpenEntityRecord(event);
  }

  /**
   * Handle navigation request from artifact viewer plugin.
   * Propagates the event up to parent components for app-level navigation.
   */
  OnNavigationRequest(event: NavigationRequest): void {
    this.navigationRequest.emit(event);
  }

  /** @deprecated Use {@link OnNavigationRequest}. */
  onNavigationRequest(event: NavigationRequest): void {
    return this.OnNavigationRequest(event);
  }

  /**
   * Resolves the DriverClass for an artifact type checking exact protected leaves first
   * (Workflow never degrades to Diagram/JSON, §2.2), then traversing parent hierarchy with cycle protection.
   */
  private async resolveDriverClassForType(
    artifactType: MJArtifactTypeEntity,
    visitedIds = new Set<string>(),
    isLeaf = true,
  ): Promise<string | null> {
    const normId = (artifactType.ID ?? '').trim().toLowerCase();
    if (normId) {
      if (visitedIds.has(normId)) {
        return null;
      }
      visitedIds.add(normId);
    }

    const leafNorm = (artifactType.Name ?? '').trim().toLowerCase();
    const configuredDriver = artifactType.DriverClass?.trim() || null;

    if (isLeaf && leafNorm === 'workflow') {
      if (configuredDriver && configuredDriver !== 'DiagramArtifactViewerPlugin' && configuredDriver !== 'JsonArtifactViewerPlugin') {
        return configuredDriver;
      }
      return 'WorkflowArtifactViewerPlugin';
    }
    if (isLeaf && leafNorm === 'diagram') {
      return configuredDriver || 'DiagramArtifactViewerPlugin';
    }

    // Check if current artifact type has a DriverClass
    if (configuredDriver) {
      return configuredDriver;
    }

    // No DriverClass on current type - check if it has a parent
    if (artifactType.ParentID) {
      const parentType = await this.getArtifactTypeById(artifactType.ParentID);

      if (parentType) {
        // Recursively check parent
        return await this.resolveDriverClassForType(parentType, visitedIds, false);
      }
    }

    // Reached root with no DriverClass
    return null;
  }

  /**
   * Loads an artifact type by ID
   */
  private async getArtifactTypeById(id: string): Promise<MJArtifactTypeEntity | null> {
    try {
      const md = this.ProviderToUse;
      const artifactType = await md.GetEntityObject<MJArtifactTypeEntity>('MJ: Artifact Types', this.CurrentUser);
      const loaded = await artifactType.Load(id);

      if (loaded) {
        return artifactType;
      }

      return null;
    } catch (err) {
      console.error('Error loading artifact type by ID:', err);
      return null;
    }
  }

  /**
   * Format JSON content using ParseJSONRecursive for deep parsing and formatting
   */
  private formatJSON(content: string): string {
    try {
      // First parse the JSON string to an object
      const obj = JSON.parse(content);

      // Then use ParseJSONRecursive to extract any inline JSON strings
      const parseOptions: ParseJSONOptions = {
        extractInlineJson: true,
        maxDepth: 100,
        debug: false
      };
      const parsed = ParseJSONRecursive(obj, parseOptions);

      // Finally stringify with formatting
      return JSON.stringify(parsed, null, 2);
    } catch (e) {
      // Fallback to simple parse/stringify if ParseJSONRecursive fails
      try {
        const obj = JSON.parse(content);
        return JSON.stringify(obj, null, 2);
      } catch (e2) {
        // If even simple parse fails, return as-is
        return content;
      }
    }
  }

  /**
   * Get icon class for a tab
   */
  public GetTabIcon(tabName: string): string | null {
    // Base tabs
    const baseIcons: Record<string, string> = {
      'Display': 'fa-solid fa-eye',
      'Code': 'fa-solid fa-code',
      'JSON': 'fa-solid fa-file-code',
      'Details': 'fa-solid fa-info-circle',
      'Links': 'fa-solid fa-link',
      'Related': 'fa-solid fa-diagram-project'
    };

    if (baseIcons[tabName]) {
      return baseIcons[tabName];
    }

    // Check plugin tabs
    const plugin = this.PluginViewer?.pluginInstance;
    if (plugin?.GetAdditionalTabs) {
      const pluginTab = plugin.GetAdditionalTabs().find((t: ArtifactViewerTab) => t.label === tabName);
      if (pluginTab?.icon) {
        return 'fa-solid ' + pluginTab.icon; // Ensure full Font Awesome class
      }
    }

    return null;
  }

  /**
   * Set active tab
   */
  public SetActiveTab(tabName: string): void {
    this.ActiveTab = tabName.toLowerCase();
  }

  /**
   * Track artifact usage event
   */
  private async trackArtifactUsage(usageType: 'Viewed' | 'Opened' | 'Shared' | 'Saved' | 'Exported'): Promise<void> {
    try {
      if (!this.artifactVersion?.ID || !this.CurrentUser?.ID) {
        return;
      }

      const md = this.ProviderToUse;
      const usage = await md.GetEntityObject<MJArtifactUseEntity>('MJ: Artifact Uses');

      usage.ArtifactVersionID = this.artifactVersion.ID;
      usage.UserID = this.CurrentUser.ID;
      usage.UsageType = usageType;
      usage.UsageContext = JSON.stringify({
        viewContext: this.ViewContext,
        contextCollectionId: this.ContextCollectionId,
        timestamp: new Date().toISOString()
      });

      // Save asynchronously - don't block UI
      usage.Save().catch(error => {
        console.error('Failed to track artifact usage:', error);
      });

    } catch (error) {
      console.error('Error tracking artifact usage:', error);
    }
  }

  /**
   * Get the icon for this artifact using the centralized icon service.
   * Fallback priority: Plugin icon > Metadata icon > Hardcoded mapping > Generic icon
   */
  /** Cached icon class — set once after artifact loads to avoid mid-cycle flicker */
  public ArtifactIcon: string = 'fa-file';

  /** @deprecated Use {@link ArtifactIcon}. */
  public get artifactIcon(): string {
    return this.ArtifactIcon;
  }
  /** @deprecated Use {@link ArtifactIcon}. */
  public set artifactIcon(value: string) {
    this.ArtifactIcon = value;
  }

  /** Update the cached icon from the loaded artifact */
  private updateArtifactIcon(): void {
    this.ArtifactIcon = this.Artifact
      ? this.artifactIconService.getArtifactIcon(this.Artifact)
      : 'fa-file';
  }

  /**
   * Capture the current snapshot and emit an analyze event.
   * The parent component handles routing this to an agent conversation.
   */
  public OnAnalyze(): void {
    const snapshot = this.GetCurrentStateSnapshot();
    if (snapshot && this.Artifact) {
      this.AnalyzeRequested.emit({
        artifactId: this.Artifact.ID,
        snapshot
      });
    } else {
      this.notificationService.CreateSimpleNotification(
        'No data available to analyze',
        'warning',
        3000
      );
    }
  }

  /**
   * Passthrough to the active plugin's GetCurrentStateSnapshot().
   * Returns null if no plugin is loaded or the plugin has no snapshot.
   */
  public GetCurrentStateSnapshot(): DataSnapshot | null {
    return this.PluginViewer?.pluginInstance?.GetCurrentStateSnapshot() ?? null;
  }

  public PageSource: ArtifactPageSource | null = null;

  public get CanPublishToPage(): boolean {
    const user = this.CurrentUser;
    return !!(this.canShare && this.CanEdit && user?.ID && user.IsActive && user.Type === 'User' &&
      !user.IsMagicLinkAnonymous && !user.MagicLinkScope && !user.WidgetGuestContext && !user.ReturningVisitorContext &&
      !this.PreVerifiedFrozenSnapshots && !this.DriverClass && !this.isLoading && !this.error &&
      this.artifactVersion?.ID && this.Artifact?.ID && UUIDsEqual(this.Artifact.ID, this.artifactVersion.ArtifactID) &&
      ['Document', 'Markdown', 'Markdown Document', 'Sheet', 'Excel Spreadsheet', 'Spreadsheet', 'Slides',
        'Presentation', 'Diagram', 'SVG', 'Whiteboard', 'Image', 'Video', 'Audio'].includes(this.ArtifactTypeName));
  }

  /** Pin the selected version at the time the dialog opens, including historical selections. */
  public OpenPagePublisher(): void {
    if (!this.CanPublishToPage || !this.Artifact || !this.artifactVersion) return;
    this.PageSource = {
      ArtifactID: this.Artifact.ID, VersionID: this.artifactVersion.ID, VersionNumber: this.artifactVersion.VersionNumber,
      Name: this.displayName, Type: this.ArtifactTypeName,
    };
    this.cdr.markForCheck();
  }

  public ShowGuestShareModal = false;
  public GuestShareLabel = '';
  public GuestShareExpiresHours = 168;
  public GuestShareBusy = false;
  public GuestShareError = '';
  public LatestCreatedGuestShareUrl = '';

  public ActiveLivingReportSchedule: LivingReportScheduleSummary | null = null;
  public ShowLivingReportModal = false;
  public LivingReportBusy = false;
  public LivingReportRefreshing = false;
  private static readonly DEFAULT_TIMEZONE_CHOICES: ReadonlyArray<string> = [
    'UTC',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'Europe/London',
    'Europe/Berlin',
    'Europe/Paris',
    'Asia/Tokyo',
    'Asia/Singapore',
    'Australia/Sydney',
  ];

  private getDefaultBrowserTimezone(): string {
    return typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' : 'UTC';
  }

  private resetLivingReportFormDefaults(): void {
    this.LivingReportScheduleName = this.displayName ? `${this.displayName} Living Report` : '';
    this.LivingReportSchedulePreset = 'daily';
    this.LivingReportCronExpression = '0 0 8 * * *';
    this.LivingReportTimezone = this.getDefaultBrowserTimezone();
    this.LivingReportEnabled = true;
    this.LivingReportForceSave = false;
  }

  public LivingReportError = '';
  public LivingReportScheduleName = '';
  public LivingReportSchedulePreset: 'hourly' | 'daily' | 'weekly' | 'custom' = 'daily';
  public LivingReportCronExpression = '0 0 8 * * *';
  public LivingReportTimezone = this.getDefaultBrowserTimezone();
  public LivingReportEnabled = true;
  public LivingReportForceSave = false;

  public get LivingReportTimezoneOptions(): ReadonlyArray<string> {
    const candidates = [
      this.LivingReportTimezone,
      this.ActiveLivingReportSchedule?.Timezone,
      this.getDefaultBrowserTimezone(),
      ...ArtifactViewerPanelComponent.DEFAULT_TIMEZONE_CHOICES,
    ];
    return Array.from(new Set(candidates.filter((tz): tz is string => Boolean(tz && tz.trim().length > 0))));
  }

  public get ShowLivingReportControls(): boolean {
    if (!this.canEdit || this.PreVerifiedFrozenSnapshots != null || !this.artifactVersion) {
      return false;
    }
    const driver = (this.DriverClass || this.artifactTypeDriverClass || '').trim();
    return (
      driver === 'MarkdownArtifactViewerPlugin' ||
      driver === 'SlideDeckArtifactViewerPlugin' ||
      driver === 'SpreadsheetArtifactViewerPlugin'
    );
  }

  public get ActiveLivingReportBadgeLabel(): string | null {
    if (!this.ActiveLivingReportSchedule) {
      return null;
    }
    return this.ActiveLivingReportSchedule.Enabled ? 'Scheduled' : 'Paused';
  }

  public async OnRefreshLivingArtifactNow(): Promise<void> {
    const targetArtifactId = this.artifactId;
    const loadToken = this.artifactLoadToken;
    if (!targetArtifactId || this.LivingReportRefreshing || !this.canEdit) {
      return;
    }
    this.LivingReportRefreshing = true;
    this.LivingReportError = '';
    this.cdr.markForCheck();
    try {
      const res = await this.collabService.RefreshLivingArtifactNow(
        targetArtifactId,
        {
          VersionComments: 'Manual Living Report refresh from Artifact Viewer',
          ForceSaveIfUnchanged: false,
        },
        this.ProviderToUse,
      );
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      if (!res.HandledByServer || !res.Success) {
        const err = res.ErrorMessage || 'Failed to refresh Live Data on this artifact.';
        this.LivingReportError = err;
        this.notificationService.CreateSimpleNotification(err, 'error', 4000);
        return;
      }
      if (res.SavedNewVersion && typeof res.VersionNumber === 'number') {
        this.fullVersionCache.clear();
        const expectedReloadToken = this.artifactLoadToken + 1;
        await this.loadArtifact(res.VersionNumber);
        if (!this.isCurrentArtifactLoad(targetArtifactId, expectedReloadToken)) {
          return;
        }
        this.VersionSaved.emit({
          ArtifactID: targetArtifactId,
          VersionID: res.ArtifactVersionID,
          VersionNumber: res.VersionNumber,
          Configuration: this.artifactVersion?.Configuration ?? null,
          UpdatedAt: new Date(),
        });
        this.notificationService.CreateSimpleNotification(
          `Living Report refreshed to v${res.VersionNumber}${res.DiffSummary ? `: ${res.DiffSummary}` : '.'}`,
          'success',
          4000,
        );
      } else {
        this.notificationService.CreateSimpleNotification(
          res.DiffSummary || `Live data verified on v${this.selectedVersionNumber} — no changes detected.`,
          'info',
          3500,
        );
      }
    } catch (err) {
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to refresh Living Report.';
      this.LivingReportError = msg;
      this.notificationService.CreateSimpleNotification(msg, 'error', 4000);
    } finally {
      if (UUIDsEqual(targetArtifactId, this.artifactId)) {
        this.LivingReportRefreshing = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async OpenLivingReportScheduleModal(): Promise<void> {
    const targetArtifactId = this.artifactId;
    const loadToken = this.artifactLoadToken;
    if (!this.ShowLivingReportControls || !targetArtifactId) {
      return;
    }
    this.ShowLivingReportModal = true;
    this.LivingReportError = '';
    this.LivingReportBusy = true;
    this.cdr.markForCheck();
    try {
      const res = await this.collabService.GetLivingReportSchedule(targetArtifactId, this.ProviderToUse);
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      if (res.HandledByServer && res.Success && res.Schedule) {
        this.applyScheduleSummaryToForm(res.Schedule);
      } else if (!res.HandledByServer || !res.Success) {
        if (res.ErrorMessage) {
          this.LivingReportError = res.ErrorMessage;
        }
      } else {
        this.ActiveLivingReportSchedule = null;
        this.resetLivingReportFormDefaults();
      }
    } finally {
      if (UUIDsEqual(targetArtifactId, this.artifactId)) {
        this.LivingReportBusy = false;
        this.cdr.markForCheck();
      }
    }
  }

  public CloseLivingReportScheduleModal(): void {
    this.ShowLivingReportModal = false;
    this.LivingReportError = '';
    this.cdr.markForCheck();
  }

  public OnLivingReportPresetChange(preset: 'hourly' | 'daily' | 'weekly' | 'custom'): void {
    this.LivingReportSchedulePreset = preset;
    if (preset === 'hourly') {
      this.LivingReportCronExpression = '0 0 * * * *';
    } else if (preset === 'daily') {
      this.LivingReportCronExpression = '0 0 8 * * *';
    } else if (preset === 'weekly') {
      this.LivingReportCronExpression = '0 0 8 * * 1';
    }
    this.cdr.markForCheck();
  }

  public async SaveLivingReportSchedule(): Promise<void> {
    const targetArtifactId = this.artifactId;
    const loadToken = this.artifactLoadToken;
    if (!targetArtifactId || this.LivingReportBusy) {
      return;
    }
    this.LivingReportBusy = true;
    this.LivingReportError = '';
    this.cdr.markForCheck();
    try {
      const ownScheduleId = this.ActiveLivingReportSchedule?.IsCallerScheduleOwner
        ? this.ActiveLivingReportSchedule.ScheduleID
        : undefined;
      const res = await this.collabService.UpsertLivingReportSchedule(
        {
          ArtifactID: targetArtifactId,
          Name: this.LivingReportScheduleName.trim() || `${this.displayName || 'Artifact'} Living Report`,
          CronExpression: this.LivingReportCronExpression.trim(),
          Timezone: this.LivingReportTimezone.trim() || 'UTC',
          Enabled: this.LivingReportEnabled,
          ForceSaveIfUnchanged: this.LivingReportForceSave,
          ScheduleID: ownScheduleId,
        },
        this.ProviderToUse,
      );
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      if (!res.HandledByServer || !res.Success || !res.Schedule) {
        this.LivingReportError = res.ErrorMessage || 'Failed to save Living Report schedule.';
        return;
      }
      this.ActiveLivingReportSchedule = res.Schedule;
      this.applyScheduleSummaryToForm(res.Schedule);
      this.ShowLivingReportModal = false;
      this.notificationService.CreateSimpleNotification(
        `Living Report schedule ${res.Schedule.Enabled ? 'active' : 'paused'} (${res.Schedule.CronExpression}).`,
        'success',
        3500,
      );
    } catch (err) {
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      this.LivingReportError =
        err instanceof Error ? err.message : 'Failed to save Living Report schedule.';
    } finally {
      if (UUIDsEqual(targetArtifactId, this.artifactId)) {
        this.LivingReportBusy = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async RemoveLivingReportSchedule(): Promise<void> {
    const targetArtifactId = this.artifactId;
    const loadToken = this.artifactLoadToken;
    const targetSchedule = this.ActiveLivingReportSchedule;
    if (!targetArtifactId || !targetSchedule || !targetSchedule.CanDelete || this.LivingReportBusy) {
      return;
    }
    this.LivingReportBusy = true;
    this.LivingReportError = '';
    this.cdr.markForCheck();
    try {
      const res = await this.collabService.DeleteLivingReportSchedule(
        targetArtifactId,
        targetSchedule.ScheduleID,
        this.ProviderToUse,
      );
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      if (!res.HandledByServer || !res.Success || !res.Deleted) {
        this.LivingReportError = res.ErrorMessage || 'Failed to remove Living Report schedule.';
        return;
      }
      this.ActiveLivingReportSchedule = null;
      this.resetLivingReportFormDefaults();
      this.ShowLivingReportModal = false;
      this.notificationService.CreateSimpleNotification(
        'Living Report schedule removed.',
        'info',
        3000,
      );
    } catch (err) {
      if (!this.isCurrentArtifactLoad(targetArtifactId, loadToken)) {
        return;
      }
      this.LivingReportError =
        err instanceof Error ? err.message : 'Failed to remove Living Report schedule.';
    } finally {
      if (UUIDsEqual(targetArtifactId, this.artifactId)) {
        this.LivingReportBusy = false;
        this.cdr.markForCheck();
      }
    }
  }

  private async loadLivingReportSchedule(artifactId: string, loadToken: number): Promise<void> {
    try {
      const res = await this.collabService.GetLivingReportSchedule(artifactId, this.ProviderToUse);
      if (!this.isCurrentArtifactLoad(artifactId, loadToken)) {
        return;
      }
      if (res.HandledByServer && res.Success) {
        this.ActiveLivingReportSchedule = res.Schedule ?? null;
        if (res.Schedule) {
          this.applyScheduleSummaryToForm(res.Schedule);
        }
        this.cdr.markForCheck();
      }
    } catch {
      // Non-fatal: schedule metadata simply stays hidden when unavailable
    }
  }

  private applyScheduleSummaryToForm(schedule: LivingReportScheduleSummary): void {
    this.ActiveLivingReportSchedule = schedule;
    this.LivingReportScheduleName = schedule.Name;
    this.LivingReportCronExpression = schedule.CronExpression;
    this.LivingReportTimezone = schedule.Timezone || 'UTC';
    this.LivingReportEnabled = schedule.Enabled;
    this.LivingReportForceSave = schedule.ForceSaveIfUnchanged;
    const cron = schedule.CronExpression.trim();
    if (cron === '0 0 * * * *') {
      this.LivingReportSchedulePreset = 'hourly';
    } else if (cron === '0 0 8 * * *') {
      this.LivingReportSchedulePreset = 'daily';
    } else if (cron === '0 0 8 * * 1') {
      this.LivingReportSchedulePreset = 'weekly';
    } else {
      this.LivingReportSchedulePreset = 'custom';
    }
  }

  public get ActiveConnectedDriveLink(): ConnectedDriveLinkMetadata | null {
    return GetConnectedDriveLinkFromConfig(this.artifactVersion?.Configuration);
  }

  public get HasMoreActions(): boolean {
    return (this.ShowSaveToCollection && this.SaveToCollectionRequested.observed) ||
      (this.ShowConnectedDriveSyncControls && this.ConnectedDriveSyncRequested.observed) ||
      this.canShare || this.ShowLivingReportControls || this.AnalyzeRequested.observed ||
      Boolean(this.PluginViewer?.SupportsFeedback);
  }

  public get ShowConnectedDriveSyncControls(): boolean {
    return Boolean(this.HasConnectedDriveLink || this.ActiveConnectedDriveLink);
  }

  public get ActiveGuestShareLinks(): GuestShareLinkRecord[] {
    return GetGuestShareLinksFromConfig(this.artifactVersion?.Configuration).filter(
      (link) => !link.RevokedAt,
    );
  }

  public OnConnectedDriveSync(direction: 'push' | 'pull'): void {
    if (!this.artifactId) {
      return;
    }
    this.ConnectedDriveSyncRequested.emit({
      artifactId: this.artifactId,
      versionId: this.artifactVersion?.ID,
      direction,
    });
  }

  public OpenGuestShareModal(): void {
    this.ShowGuestShareModal = true;
    this.GuestShareError = '';
    this.LatestCreatedGuestShareUrl = '';
    this.cdr.markForCheck();
  }

  public CloseGuestShareModal(): void {
    this.ShowGuestShareModal = false;
    this.GuestShareError = '';
    this.cdr.markForCheck();
  }

  public async CreateGuestShareLink(): Promise<void> {
    if (!this.artifactId || this.GuestShareBusy) {
      return;
    }
    this.GuestShareBusy = true;
    this.GuestShareError = '';
    this.cdr.markForCheck();
    try {
      const op = new CreateGuestShareLinkOperation();
      const res = await op.Execute(
        {
          ArtifactID: this.artifactId,
          VersionID: this.artifactVersion?.ID ?? null,
          ExpiresInHours: this.GuestShareExpiresHours,
          Label: this.GuestShareLabel.trim() || null,
        },
        { provider: this.ProviderToUse },
      );
      if (!res.Success || !res.Output) {
        this.GuestShareError =
          res.ErrorMessage ||
          'Guest share links require all Live data blocks to be Frozen first.';
        return;
      }
      const created = res.Output;
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      this.LatestCreatedGuestShareUrl = `${origin}${created.ShareUrlPath}`;
      if (this.artifactVersion) {
        this.artifactVersion.Configuration = UpsertGuestShareLinkInConfig(
          this.artifactVersion.Configuration,
          {
            LinkID: created.LinkID,
            ArtifactID: created.ArtifactID,
            VersionID: created.VersionID,
            VersionNumber: created.VersionNumber,
            ShareMode: 'Frozen',
            CreatedByUserID: this.CurrentUser?.ID ?? '',
            CreatedAt: new Date().toISOString(),
            ExpiresAt: created.ExpiresAt,
            Label: created.Label,
          },
        );
      }
      this.GuestShareLabel = '';
      await this.CopyGuestShareUrl(this.LatestCreatedGuestShareUrl);
    } catch (err) {
      this.GuestShareError =
        err instanceof Error ? err.message : 'Failed to create guest share link.';
    } finally {
      this.GuestShareBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async RevokeGuestShareLink(link: GuestShareLinkRecord): Promise<void> {
    if (!this.artifactId || !this.artifactVersion?.ID || this.GuestShareBusy) {
      return;
    }
    this.GuestShareBusy = true;
    this.GuestShareError = '';
    this.cdr.markForCheck();
    try {
      const op = new RevokeGuestShareLinkOperation();
      const res = await op.Execute(
        {
          ArtifactID: this.artifactId,
          VersionID: this.artifactVersion.ID,
          LinkID: link.LinkID,
        },
        { provider: this.ProviderToUse },
      );
      if (!res.Success || !res.Output?.Revoked) {
        this.GuestShareError = res.ErrorMessage || 'Failed to revoke guest link.';
        return;
      }
      const revoked = MarkGuestShareLinkRevokedInConfig(
        this.artifactVersion.Configuration,
        link.LinkID,
        this.CurrentUser?.ID ?? '',
      );
      if (revoked.Found) {
        this.artifactVersion.Configuration = revoked.UpdatedConfigJson;
      }
      this.notificationService.CreateSimpleNotification(
        'Guest share link revoked.',
        'success',
        2500,
      );
    } catch (err) {
      this.GuestShareError =
        err instanceof Error ? err.message : 'Failed to revoke guest share link.';
    } finally {
      this.GuestShareBusy = false;
      this.cdr.markForCheck();
    }
  }

  public async CopyGuestShareUrl(url: string): Promise<void> {
    if (!url || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      this.notificationService.CreateSimpleNotification(
        'Clipboard access is unavailable in this browser. Copy the share link manually.',
        'warning',
        3500,
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      this.notificationService.CreateSimpleNotification(
        'Frozen guest share link copied to clipboard.',
        'success',
        2500,
      );
    } catch {
      this.notificationService.CreateSimpleNotification(
        'Could not copy to clipboard (permission denied). Copy the share link manually.',
        'error',
        3500,
      );
    }
  }
}
