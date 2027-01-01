import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    OnDestroy,
    OnInit,
    Output,
    SimpleChanges,
    Type,
    inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { CompositeKey, LogError, RunView, type DataSnapshot, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, NormalizeUUID, RegisterClass, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import {
    BrandKitEngine,
    FilterReadableAnchoredConversations,
    MJArtifactVersionEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { CreateJsonSnapshot } from '../../snapshot-helpers';
import {
    ApplyErdSchemaRefreshToDocument,
    ApplyRenderCanvasDeltaToPersistedDocument,
    BuildDiagramDocumentFromFrozenScene,
    BuildDiagramScene,
    BuildErdNodePorts,
    BuildLiveScopeKey,
    BuildProjectedLiveDiagramDocument,
    BuildSchemaEdgeFromForeignKey,
    CloneDiagramValue,
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    ComputeIncrementalErdLayout,
    CreateBoundRecordHandleId,
    CreateDiagramId,
    DIAGRAM_SCHEMA_VERSION,
    DiagramIdsEqual,
    DiffErdSchemaDrift,
    ExportDiagramToJson,
    ExportErdDiagramToMermaid,
    ImportDiagramFromJson,
    IsFrozenDiagramSceneEnvelope,
    ParseBindingKey,
    ResolveDiagramExportTheme,
    SnapBoundRecordToAutoLayout,
    UpgradeLegacyDiagramDocument,
    ValidateDiagramDocument,
    type DiagramBrandThemeInput,
    type DiagramDocument,
    type DiagramEdge,
    type DiagramGroup,
    type DiagramNode,
    type DiagramPoint,
    type DiagramViewport,
    type ErdEntityBinding,
    type ErdMetadataSnapshot,
    type ErdPageDrift,
    type LiveDiagramBinding,
    type LiveFrame,
    type LiveProjectionScopeInput,
    type LiveProjectionVisibilityOptions,
    type ProjectedLiveNodeIdentity,
    type ProjectedMember,
} from '@memberjunction/diagram-core';
import {
    DEFAULT_PNG_EXPORT_SCALE,
    ExportDiagramPng,
    GetRegisteredDiagramLayoutWorkerFactory,
} from '@memberjunction/diagram-core/dom';
import {
    CollectUnemittedDocumentAndPageFieldLosses,
    ExportDiagram,
    ExportDiagramToPdf,
    type DiagramFormatDiagnostic,
    type DiagramFormatId,
} from '@memberjunction/diagram-core/formats';
import {
    CoalesceDiagramPresencePreview,
    CreateDiagramArchiveAdapter,
    DeriveThemeFromBrandKit,
    ExtractAnchoredCommentMentions,
    ExtractDiagramPresenceTargets,
    ProjectDiagramPresenceToViewport,
    type CollaboratorPresence,
    type CommentAgentMode,
    type DiagramCrdtOperation,
    type DocumentAnchoredThread,
} from '@memberjunction/artifacts-core';
import {
    type AfterAddSchemaEntitiesEventArgs,
    type AfterApplySchemaRefreshEventArgs,
    type AfterExportDiagramEventArgs,
    type DiagramStudioCardDisplay,
    type DiagramStudioCollaborator,
    type DiagramStudioCommentEvent,
    type DiagramStudioExportEvent,
    type DiagramStudioLiveRecordPreview,
    type DiagramStudioNavigationEvent,
    type DiagramStudioOperationEventArgs,
    type DiagramStudioOperationsEvent,
    type DiagramStudioPresenceEvent,
    type DiagramStudioRecordNavigationEventArgs,
    type DiagramStudioReviewEvent,
    type DiagramStudioSchemaGroup,
    type DiagramStudioScopedRecordTarget,
    type DiagramStudioSuggestionOverlay,
    type DiagramStudioViewMode,
    type DiagramStudioViewportEvent,
    type DiagramStudioVisibilityState,
} from '@memberjunction/ng-diagram-studio';
import {
    ArtifactExportOption,
    ArtifactNavigationAnchor,
    ArtifactViewerViewMode,
    BaseArtifactViewerPluginComponent,
    FILE_EXPORT_KEY,
    IArtifactVersionDiffViewer,
    NavigationRequest,
} from '../base-artifact-viewer.component';
import {
    DocumentCollaborationService,
    DocumentCollaborationSession,
    SubscribeCommentAgentCompletion,
} from '../../services/document-collaboration.service';
import { DiagramSessionController } from '../../services/diagram-session';
import { DiagramCardService } from '../../services/diagram-card.service';
import {
    ApplyThreadResolvedState,
    ParseAnchorMetadataRecord,
    ReadThreadResolvedState,
} from '../../utils/artifact-comment-sync.util';
import { ReadArtifactVersionConfigurationSafe } from '../../utils/artifact-suggestion-normalizer.util';
import { DiagramDiffComponent } from '../diagram/diagram-diff.component';
import {
    type DiagramCommentSubmitEvent,
    type DiagramSuggestionReviewActionEvent,
    type DiagramThreadResolveEvent,
} from '../diagram/diagram-review.component';
import {
    AppendImportedDiagramPages,
    BuildDiagramCrdtOpsFromDiff,
    ComputeDiagramSuggestionTargetHash,
    DeriveDiagramSuggestionCandidate,
    DescribeDiagramSuggestionBefore,
    EncodeDiagramAnchor,
    IsDiagramSuggestionStale,
    ToStudioSuggestionOverlay,
    type StoredDiagramSuggestionRecord,
} from '../diagram/diagram-review-utils';
import type { DiagramImportConfirmEvent } from '../diagram/diagram-import.component';
import {
    AsGraphQLProvider,
    BuildAuthorizedErdSnapshotFromProvider,
    CollectDocumentLiveBindings,
    CountErdPageDriftItems,
    CreateEmptyErdLiveDiagramDocument,
    DEFAULT_ERD_CARD_HEIGHT_PX,
    DEFAULT_ERD_CARD_WIDTH_PX,
    ExtractBindingKeyFromNode,
    FormatLiveSyncTimeShort,
    GroupErdEntitiesBySchema,
    INCREMENTAL_ERD_CLEARANCE_PX,
    INCREMENTAL_ERD_MAX_RINGS,
    IsErdNodeOnPage,
    MAX_HOST_UNDO_HISTORY,
    RESOLVE_ERD_METADATA_GQL,
    RESOLVE_LIVE_BINDING_GQL,
    StripEphemeralLiveNodes,
    type ResolveErdMetadataGqlResponse,
    type ResolveLiveBindingGqlResponse,
    type ServerLiveResolutionDto,
} from '../diagram/diagram-erd-live-viewer.helper';

interface HostRevisionSnapshot {
    Document: DiagramDocument;
    Revision: string;
    SyncedToSession?: boolean;
}

/** Built-in export menu options exposed by `DiagramArtifactViewerPlugin` (§3.2–3.3, §5.1). */
const DIAGRAM_EXPORT_OPTIONS: ReadonlyArray<ArtifactExportOption> = [
    { Key: 'png', Label: 'PNG Image (@2x)', Icon: 'fa-solid fa-image', Group: 'Visual' },
    { Key: 'svg', Label: 'Standalone SVG', Icon: 'fa-solid fa-bezier-curve', Group: 'Visual' },
    { Key: 'pdf', Label: 'Vector PDF', Icon: 'fa-solid fa-file-pdf', Group: 'Visual' },
    { Key: 'vsdx', Label: 'Diagram Package (.vsdx)', Icon: 'fa-solid fa-file-export', Group: 'Interchange' },
    { Key: 'lucid', Label: 'Standard Import (.lucid)', Icon: 'fa-solid fa-file-zipper', Group: 'Interchange' },
    { Key: 'drawio', Label: 'mxGraph (.drawio)', Icon: 'fa-solid fa-diagram-project', Group: 'Interchange' },
    { Key: 'mermaid', Label: 'Mermaid (.mmd)', Icon: 'fa-solid fa-code', Group: 'Interchange' },
    { Key: 'json', Label: 'Native Diagram JSON', Icon: 'fa-solid fa-file-code', Group: 'Interchange' },
];

const MAX_HYDRATED_THREADS = 200; // Matches Docs/Slides anchored thread fetch cap
const MAX_HYDRATED_THREAD_DETAILS = 500; // Matches Docs/Slides conversation detail fetch cap
const LOCAL_COMMIT_DEBOUNCE_MS = 600; // Coalesces rapid local edits (e.g. nudges) into one serialized version save (F-2)

/** Structured warning or fidelity loss surfaced to the user after exporting a diagram (F-3). */
export interface DiagramExportDiagnosticNotice {
    Severity: 'warning' | 'loss';
    Code: string;
    Message: string;
}

/** Result returned by {@link DiagramArtifactViewerComponent.ExportToFormat}. */
export interface DiagramViewerExportResult {
    Bytes: Uint8Array;
    FileName: string;
    MimeType: string;
    Warnings: ReadonlyArray<DiagramFormatDiagnostic>;
    Losses: ReadonlyArray<DiagramFormatDiagnostic>;
}

/**
 * Viewer plugin for native MJ Diagrams (`DiagramArtifactViewerPlugin`, §2.2, §5.1).
 * Hosts `<mj-diagram-studio>`, `<mj-diagram-review>`, and `<mj-diagram-import>`.
 * Zero server dependencies — safe for Angular Bootstrap and BootstrapLite manifests.
 */
@RegisterClass(BaseArtifactViewerPluginComponent, 'DiagramArtifactViewerPlugin')
@Component({
    standalone: false,
    selector: 'mj-diagram-artifact-viewer',
    templateUrl: './diagram-artifact-viewer.component.html',
    styleUrls: ['./diagram-artifact-viewer.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiagramArtifactViewerComponent extends BaseArtifactViewerPluginComponent implements OnInit, OnChanges, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly collabService = inject(DocumentCollaborationService, { optional: true });
    private readonly diagramCardService = inject(DiagramCardService, { optional: true });

    @Input()
    public override get artifactVersion(): MJArtifactVersionEntity {
        return super.artifactVersion;
    }
    public override set artifactVersion(value: MJArtifactVersionEntity) {
        const prev = super.artifactVersion;
        const prevId = prev?.ArtifactID?.trim() || this.loadedArtifactID;
        const nextId = value?.ArtifactID?.trim() || null;
        const isSameArtifact = Boolean(prevId && nextId && UUIDsEqual(prevId, nextId));
        const incomingVerNum = typeof value?.VersionNumber === 'number' ? value.VersionNumber : 0;
        if (isSameArtifact && !this.IsHistoricalVersion && incomingVerNum > 0 && incomingVerNum < this.lastSavedVersionNumber) {
            return;
        }
        const isArtifactSwitch = Boolean(prevId && nextId && !UUIDsEqual(prevId, nextId));
        if (this.pendingLocalCommitContent && (isArtifactSwitch || this.IsHistoricalVersion)) {
            this.FlushPendingLocalCommit();
        }
        super.artifactVersion = value;
    }

    private _canShare = false;
    @Input()
    public set CanShare(value: boolean) {
        this._canShare = Boolean(value);
        this.cdr.markForCheck();
    }
    public get CanShare(): boolean {
        return this._canShare;
    }

    @Output() public readonly ShareRequested = new EventEmitter<string>();
    public override navigationRequest = new EventEmitter<NavigationRequest>();
    public override OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
    public override openEntityRecord = this.OpenEntityRecord;

    public ActiveDocument: DiagramDocument | null = null;
    private _renderDocument: DiagramDocument | null = null;
    public LoadError: string | null = null;
    public StatusError: string | null = null;
    public ReviewError: string | null = null;
    public ImportError: string | null = null;
    public ExportError: string | null = null;
    public ExportDiagnostics: ReadonlyArray<DiagramExportDiagnosticNotice> = [];
    public StudioViewMode: DiagramStudioViewMode = 'edit';
    public Appearance: 'system' | 'light' | 'dark' = 'system';
    public BrandTheme: DiagramBrandThemeInput | null = null;
    public Collaborators: DiagramStudioCollaborator[] = [];
    public Suggestions: DiagramStudioSuggestionOverlay[] = [];
    public Threads: DocumentAnchoredThread[] = [];
    public ThreadAnchorMetadata: Record<string, string> = {};
    public CardDisplays: Record<string, DiagramStudioCardDisplay> = {};
    public ActivePageID: string | null = null;
    public ActiveAnchorKey = EncodeDiagramAnchor({ Domain: 'diagram', PageID: 'page-1', ElementKind: 'canvas', Point: { X: 0, Y: 0 } }).AnchorKey;
    public ActiveAnchorMetadata = EncodeDiagramAnchor({ Domain: 'diagram', PageID: 'page-1', ElementKind: 'canvas', Point: { X: 0, Y: 0 } }).AnchorMetadata;
    public ActiveAnchorLabel = 'Canvas';
    public ShowImportPanel = false;
    public CanUndo = false;
    public CanRedo = false;
    public CollaborationStatus = 'idle';
    public LiveSyncUnavailable = false;
    public AccessRevoked = false;
    public readonly WorkerFactory = GetRegisteredDiagramLayoutWorkerFactory();

    // Editable Custom ERD & Live Data-Bound Diagram state (#8457)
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

    private hostRevisionCounter = 1;
    private lastHostCommittedContent: string | null = null;
    private lastHostCommittedRevision: string | null = null;
    private hostUndoStack: HostRevisionSnapshot[] = [];
    private hostRedoStack: HostRevisionSnapshot[] = [];
    private undoHistoryOrder: Array<'host' | 'edit'> = [];
    private redoHistoryOrder: Array<'host' | 'edit'> = [];
    private driftDismissedSignature: string | null = null;
    private latestGroupMembersByScopeKey = new Map<string, { PageID: string; OwnerID: string; Members: readonly ProjectedMember[] }>();
    private latestSingleMembersByNodeId = new Map<string, ProjectedMember>();
    private latestProjectedIdentityByRenderNodeId = new Map<string, ProjectedLiveNodeIdentity>();
    private previousFramesByScopeKey = new Map<string, LiveFrame>();
    private layerVisibility: LiveProjectionVisibilityOptions = {
        ShowZones: true,
        ShowManualLinks: true,
        ShowAnnotations: true,
    };

    public get ParseError(): string | null { return this.LoadError; }
    public set ParseError(value: string | null) { this.LoadError = value; }
    public get PersistedDocument(): DiagramDocument {
        return this.ActiveDocument ?? CreateEmptyErdLiveDiagramDocument(this.getDisplayName());
    }
    public set PersistedDocument(value: DiagramDocument) {
        this.ActiveDocument = value;
    }
    public get RenderDocument(): DiagramDocument {
        return this._renderDocument ?? this.ActiveDocument ?? CreateEmptyErdLiveDiagramDocument(this.getDisplayName());
    }
    public set RenderDocument(value: DiagramDocument) {
        this._renderDocument = value;
    }
    public get StudioDocument(): DiagramDocument | null {
        return this._renderDocument ?? this.ActiveDocument;
    }
    public get HasLiveBindings(): boolean {
        return CollectDocumentLiveBindings(this.ActiveDocument).length > 0;
    }
    public get CanHostUndo(): boolean {
        return !this.EffectiveReadOnly && this.hostUndoStack.length > 0;
    }
    public get CanHostRedo(): boolean {
        return !this.EffectiveReadOnly && this.hostRedoStack.length > 0;
    }
    public get HasDisplayContent(): boolean {
        return !this.LoadError && Boolean(this.artifactVersion?.Content);
    }
    public get hasContent(): boolean {
        return Boolean(this.artifactVersion?.Content);
    }

    private session: DocumentCollaborationSession | null = null;
    private sessionController: DiagramSessionController | null = null;
    private sessionSubscriptions: Subscription[] = [];
    private activeSessionArtifactID: string | null = null;
    private loadedArtifactID: string | null = null;
    private lastSavedVersionNumber = 0;
    private localEditSequence = 0;
    private lastEmittedCommitSequence = 0;
    private pendingLocalCommitTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingLocalCommitContent: string | null = null;
    private pendingLocalCommitSequence = 0;
    private appearanceUserSelected = false;
    private localUndoStack: DiagramDocument[] = [];
    private localRedoStack: DiagramDocument[] = [];
    private loadSequence = 0;
    private cardResolveSequence = 0;
    private isInitialized = false;
    private isDestroyed = false;
    private storedSuggestionsById = new Map<string, StoredDiagramSuggestionRecord>();
    private inFlightReviewIds = new Set<string>();
    private agentCompletionCleanups = new Map<string, () => void>();
    private rawCollaborators: CollaboratorPresence[] = [];
    private activeRemoteCollaboratorCount = 0;
    private multiUserConflictPauseLatched = false;
    private isEndpointResolved = false;
    private hasCompletedLiveSync = false;
    private hasUnreconciledSoloEdits = false;
    private soloFallbackBaselineDoc: DiagramDocument | null = null;
    private stalePreSoloRevision: string | null = null;
    private unacknowledgedSoloRevision: string | null = null;
    private awaitingReconnectSyncConfirmation = false;
    private isEmittingServerSavedVersion = false;
    private currentViewport: DiagramViewport = { X: 0, Y: 0, Scale: 1 };
    private currentViewportSize = { Width: 960, Height: 600 };
    private lastPresenceSentMs = 0;
    private presenceDelayTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingPresenceEvent: DiagramStudioPresenceEvent | null = null;

    public override get hasDisplayContent(): boolean { return this.ActiveDocument !== null || this.LoadError !== null; }
    public override get SupportsInlineEdit(): boolean { return true; }
    public override get SupportsVersionDiff(): boolean { return true; }
    public override GetVersionDiffComponentType(): Type<IArtifactVersionDiffViewer> { return DiagramDiffComponent; }
    public override GetExportOptions(): ArtifactExportOption[] { return [...DIAGRAM_EXPORT_OPTIONS]; }
    public get IsWaitingForInitialSync(): boolean {
        if (!this.session || this.session.Transport !== 'websocket') {
            return false;
        }
        if (this.LiveSyncUnavailable || this.AccessRevoked || this.CollaborationStatus === 'revoked') {
            return false;
        }
        if (this.session.HasCompletedInitialSync !== false) {
            return false;
        }
        return !this.isEndpointResolved || this.CollaborationStatus === 'connecting';
    }

    /** Base host editability independent of session mutation readiness (prevents circular SetCanEdit lockouts). */
    private get isHostEditable(): boolean {
        return (
            !this.IsHistoricalVersion &&
            !this.readonly &&
            !this.isGuestSnapshotMode &&
            !this.FrozenMode &&
            !this.AccessRevoked
        );
    }

    /** True synchronously while `VersionSaved$` is notifying the host panel of a server-persisted version. */
    public get IsServerSavedVersionSyncActive(): boolean {
        return this.isEmittingServerSavedVersion;
    }

    /**
     * True when the active collaboration session's current connection has completed its sync handshake
     * (not merely opened the WebSocket before `syncStep2` finishes).
     */
    private isSessionCurrentConnectionSynced(): boolean {
        if (!this.session) return false;
        if (this.session.Transport === 'local-only') return true;
        if (this.LiveSyncUnavailable || this.session.HasCompletedInitialSync === false) return false;
        if (typeof this.session.IsCurrentConnectionSynced === 'boolean') {
            return this.session.IsCurrentConnectionSynced;
        }
        if (typeof this.session.IsAwaitingReconnectSync === 'boolean') {
            return !this.session.IsAwaitingReconnectSync;
        }
        return !this.awaitingReconnectSyncConfirmation;
    }

    private isProtectedLocalEditActive(): boolean {
        return (
            this.pendingLocalCommitContent !== null ||
            this.hasUnreconciledSoloEdits ||
            this.unacknowledgedSoloRevision !== null
        );
    }

    private computeSerializedRevisionSafe(serialized: string): string | null {
        try {
            return ComputeDiagramRevision(ImportDiagramFromJson(serialized));
        } catch {
            return null;
        }
    }

    /**
     * True when live collaboration sync dropped during an active multi-user room (remote peers were present).
     * Strictly reserves edit-pause lockout for multi-user conflict recovery; solo users degrade cleanly to local save.
     */
    public get IsMultiUserConflictPause(): boolean {
        return Boolean(
            !this.IsHistoricalVersion &&
            this.isHostEditable &&
            !this.AccessRevoked &&
            (this.multiUserConflictPauseLatched ||
                (this.activeRemoteCollaboratorCount > 0 &&
                    (this.LiveSyncUnavailable ||
                        this.CollaborationStatus === 'error' ||
                        (this.hasCompletedLiveSync && !this.isSessionCurrentConnectionSynced())))),
        );
    }

    /**
     * True when live collaboration WS is unavailable for a solo editor (e.g. unconfigured collab secret or
     * offline/single-user session after startup resolution) — editing stays unlocked and persists via debounced MJ Entity Save.
     */
    public get IsSoloLocalFallback(): boolean {
        if (!this.isHostEditable || this.IsMultiUserConflictPause || this.activeRemoteCollaboratorCount > 0) {
            return false;
        }
        if (this.LiveSyncUnavailable) {
            return true;
        }
        return Boolean(
            this.session &&
            this.session.Transport === 'websocket' &&
            this.isEndpointResolved &&
            !this.hasCompletedLiveSync &&
            (this.CollaborationStatus === 'local' || this.CollaborationStatus === 'error'),
        );
    }

    /** Non-blocking status label displayed in solo/offline mode when live Yjs sync is unavailable. */
    public get SoloOfflineStatusLabel(): string | null {
        if (!this.IsSoloLocalFallback) {
            return null;
        }
        return 'Solo editing · changes save locally via MJ Entity Save';
    }

    public get LiveSyncStatusBanner(): string | null {
        if (this.AccessRevoked || this.CollaborationStatus === 'revoked') {
            return 'Access revoked — this diagram is now read-only.';
        }
        if (this.IsMultiUserConflictPause) {
            return 'Live collaboration sync is unavailable — editing is paused until reconnected.';
        }
        if (this.IsWaitingForInitialSync) {
            return 'Syncing live diagram room — editing unlocks once initial sync completes.';
        }
        if (
            this.session &&
            this.session.Transport !== 'local-only' &&
            !this.IsSoloLocalFallback &&
            !this.session.CanMutateDocument
        ) {
            return 'Live collaboration session is read-only.';
        }
        return null;
    }

    public get EffectiveReadOnly(): boolean {
        if (!this.isHostEditable || this.IsMultiUserConflictPause) {
            return true;
        }
        if (this.IsSoloLocalFallback) {
            return false;
        }
        if (this.session && this.session.Transport !== 'local-only') {
            if (this.IsWaitingForInitialSync || !this.session.CanMutateDocument) {
                return true;
            }
        }
        return false;
    }
    public get CanProposeSuggestions(): boolean {
        return (
            !this.IsHistoricalVersion &&
            !this.AccessRevoked &&
            !this.IsMultiUserConflictPause &&
            !this.IsWaitingForInitialSync &&
            !this.isGuestSnapshotMode
        );
    }
    public get EffectiveShowShareAction(): boolean { return this._canShare && !this.IsHistoricalVersion && Boolean(this.artifactVersion?.ArtifactID); }
    public get CurrentRevisionHash(): string { return this.ActiveDocument ? ComputeDiagramRevision(this.ActiveDocument) : ''; }

    public get KnownElementIDs(): ReadonlySet<string> {
        const ids = new Set<string>();
        const doc = this.ActiveDocument;
        if (!doc) return ids;
        for (const n of doc.Nodes) ids.add(n.ID);
        for (const e of doc.Edges) ids.add(e.ID);
        for (const g of doc.Groups) ids.add(g.ID);
        for (const a of doc.Annotations ?? []) ids.add(a.ID);
        return ids;
    }

    public override async RunExport(key: string): Promise<void> {
        if (!this.ActiveDocument) throw new Error('No diagram document loaded for export.');
        const effectiveFormat = (key === FILE_EXPORT_KEY ? 'json' : key) as DiagramStudioExportEvent['Format'];
        const exported = await this.ExportToFormat(effectiveFormat);
        this.downloadExportBytes(exported.Bytes, exported.FileName, exported.MimeType);
    }

    public override GetCurrentStateSnapshot(): DataSnapshot | null {
        if (!this.ActiveDocument) return null;
        return CreateJsonSnapshot(ExportDiagramToJson(this.ActiveDocument, false), this.ActiveDocument.Title || this.getDisplayName());
    }

    public ngOnInit(): void {
        this.isInitialized = true;
        this.ViewerLabel = this.ProviderToUse?.CurrentUser?.Name ?? '';
        if (this.artifactVersion) void this.loadFromVersion(this.artifactVersion);
    }

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['readonly'] || changes['IsHistoricalVersion']) {
            if (this.session && !this.session.IsDestroyed) {
                // Keep session host edit capability independent of temporary multi-user conflict pause (Astra H6).
                this.session.SetCanEdit(this.isHostEditable);
            }
            this.cdr.markForCheck();
        }
    }

    public ngOnDestroy(): void {
        this.FlushPendingLocalCommit();
        this.isDestroyed = true;
        this.cancelPendingLocalCommit();
        this.clearAgentCompletionCleanups();
        this.clearPresenceTimer();
        this.teardownSession();
        this.diagramCardService?.ClearCacheForProvider(this.ProviderToUse);
    }

    protected override onArtifactVersionChanged(_prev: MJArtifactVersionEntity | undefined, current: MJArtifactVersionEntity): void {
        if (!this.isInitialized) return;
        void this.loadFromVersion(current);
    }

    protected override onViewerViewModeChanged(mode: ArtifactViewerViewMode): void {
        this.StudioViewMode = mode === 'suggest' ? 'suggest' : mode === 'diff' ? 'diff' : 'edit';
        this.cdr.markForCheck();
    }

    protected override onNavigationAnchorChanged(anchor: ArtifactNavigationAnchor): void {
        if (anchor.ElementID) {
            const encoded = EncodeDiagramAnchor({
                Domain: 'diagram',
                PageID: this.ActivePageID || 'page-1',
                ElementKind: 'node',
                ElementID: anchor.ElementID,
            });
            this.ActiveAnchorLabel = anchor.ElementID;
            this.ActiveAnchorKey = encoded.AnchorKey;
            this.ActiveAnchorMetadata = encoded.AnchorMetadata;
            this.cdr.markForCheck();
        }
    }

    public OnDismissExportDiagnostics(): void {
        this.ExportDiagnostics = [];
        this.ExportError = null;
        this.cdr.markForCheck();
    }

    /** Executes an export format and returns raw bytes, metadata, and diagnostics (respecting active page and live dark/light theme, F-3, F-12). */
    public async ExportToFormat(
        format: DiagramStudioExportEvent['Format'],
        pageId?: string,
    ): Promise<DiagramViewerExportResult> {
        const doc = this.ActiveDocument;
        if (!doc) throw new Error('No diagram document loaded for export.');
        const safeStem = (doc.Title || 'mj-diagram').replace(/[^a-zA-Z0-9._-]+/g, '-').toLowerCase();
        const theme = ResolveDiagramExportTheme({
            Appearance: this.Appearance,
            SystemAppearance: this.detectSystemAppearance(),
            ThemeBinding: doc.Theme,
            BrandTheme: this.BrandTheme ?? undefined,
            EnforceContrast: true,
        });
        const targetPage = this.resolveExportTargetPage(doc, pageId);
        this.ExportError = null;

        if (format === 'png') {
            const scene = BuildDiagramScene(doc, targetPage?.ID, theme);
            const png = await ExportDiagramPng(scene, { Scale: DEFAULT_PNG_EXPORT_SCALE });
            const losses: DiagramFormatDiagnostic[] = [];
            for (const page of doc.Pages ?? []) {
                if (targetPage && !DiagramIdsEqual(page.ID, targetPage.ID)) {
                    losses.push({
                        Code: 'PNG_PAGE_OMITTED',
                        Message: `Page '${page.Name}' was omitted because PNG exports a single page.`,
                        PageID: page.ID,
                    });
                }
            }
            this.recordExportDiagnostics([], losses);
            return { Bytes: png.Bytes, FileName: `${safeStem}@2x.png`, MimeType: png.MimeType, Warnings: [], Losses: losses };
        }
        if (format === 'pdf') {
            const pdf = ExportDiagramToPdf(doc, { Theme: theme });
            this.recordExportDiagnostics([], []);
            return { Bytes: pdf.Bytes, FileName: `${safeStem}.pdf`, MimeType: 'application/pdf', Warnings: [], Losses: [] };
        }
        if (format === 'mermaid' && doc.Preset === 'erd') {
            const mmd = ExportErdDiagramToMermaid(this.RenderDocument);
            const bytes = new TextEncoder().encode(mmd);
            const losses: DiagramFormatDiagnostic[] = [];
            CollectUnemittedDocumentAndPageFieldLosses(doc, doc.Pages ?? [], 'MERMAID', losses, {
                SupportsDirection: false,
            });
            this.recordExportDiagnostics([], losses);
            return { Bytes: bytes, FileName: `${safeStem}.mmd`, MimeType: 'text/plain', Warnings: [], Losses: losses };
        }
        const archive = CreateDiagramArchiveAdapter();
        const result = ExportDiagram(doc, {
            Format: format as DiagramFormatId,
            PageID: targetPage?.ID,
            Archive: archive,
            Theme: {
                Background: theme.Background,
                Surface: theme.Surface,
                SurfaceCard: theme.SurfaceCard,
                Border: theme.Border,
                BorderStrong: theme.BorderStrong,
                TextPrimary: theme.TextPrimary,
                TextSecondary: theme.TextSecondary,
                Accent: theme.Accent,
                EdgeStroke: theme.EdgeStroke,
            },
            FileName: safeStem,
        });
        this.recordExportDiagnostics(result.Warnings, result.Losses);
        return {
            Bytes: result.Bytes,
            FileName: result.FileName,
            MimeType: result.MimeType,
            Warnings: result.Warnings,
            Losses: result.Losses,
        };
    }

    private resolveExportTargetPage(doc: DiagramDocument, pageId?: string) {
        return (
            (pageId ? doc.Pages?.find((p) => DiagramIdsEqual(p.ID, pageId)) : undefined) ??
            (this.ActivePageID ? doc.Pages?.find((p) => DiagramIdsEqual(p.ID, this.ActivePageID!)) : undefined) ??
            doc.Pages?.[0]
        );
    }

    private recordExportDiagnostics(
        warnings: ReadonlyArray<DiagramFormatDiagnostic>,
        losses: ReadonlyArray<DiagramFormatDiagnostic>,
    ): void {
        this.ExportDiagnostics = [
            ...warnings.map((w) => ({ Severity: 'warning' as const, Code: w.Code, Message: w.Message })),
            ...losses.map((l) => ({ Severity: 'loss' as const, Code: l.Code, Message: l.Message })),
        ];
        this.cdr.markForCheck();
    }

    public OnOperationsRequested(event: DiagramStudioOperationsEvent): boolean {
        if (!this.ActiveDocument) return false;
        const prevDoc = this.ActiveDocument;
        const currentRev = ComputeDiagramRevision(prevDoc);
        const isMetadataOnlyUpdate =
            event.Operations.length > 0 && event.Operations.every((op) => op.Type === 'update_document');
        const renderRev = this._renderDocument ? ComputeDiagramRevision(this._renderDocument) : currentRev;
        const matchesPersistedRevision = !event.ExpectedRevision || event.ExpectedRevision === currentRev;
        const matchesProjectedMetadataRevision =
            !matchesPersistedRevision &&
            isMetadataOnlyUpdate &&
            Boolean(this._renderDocument) &&
            event.ExpectedRevision === renderRev;
        if (!matchesPersistedRevision && !matchesProjectedMetadataRevision) {
            return false;
        }
        if (event.Operation) {
            this.OnStudioOperationRequested(event as unknown as DiagramStudioOperationEventArgs);
            return true;
        }
        const effectiveMode = event.ViewMode ?? this.StudioViewMode;
        if (effectiveMode === 'clean-preview' || effectiveMode === 'diff') return false;
        if (effectiveMode === 'suggest') {
            if (!this.CanProposeSuggestions) {
                return false;
            }
        } else if (this.EffectiveReadOnly) {
            return false;
        }

        // For metadata-only updates (or when Studio held a transient live projection), always apply
        // operations against the authoritative persisted document rather than adopting a projected document.
        const nextDoc =
            !matchesProjectedMetadataRevision && !isMetadataOnlyUpdate && event.ProposedDocument
                ? event.ProposedDocument
                : (() => {
                      const candidate = ComputeDiagramOperationCandidate(prevDoc, event.Operations, {
                          ExpectedRevision: currentRev,
                          CanEdit: true,
                      });
                      return candidate.Success ? candidate.Document : null;
                  })();
        if (!nextDoc) return false;

        if (effectiveMode === 'suggest') {
            void this.proposeDiagramOperationsAsSuggestion(prevDoc, nextDoc, event.Reason);
            return false;
        }
        return this.commitEditDocument(prevDoc, nextDoc);
    }

    public OnUndo(): void {
        if (this.EffectiveReadOnly || this.StudioViewMode !== 'edit') return;
        const topUndo = this.undoHistoryOrder[this.undoHistoryOrder.length - 1];
        if (this.CanHostUndo && (topUndo === 'host' || (topUndo === undefined && !this.CanUndo))) {
            this.OnHostUndoRequested();
            return;
        }
        if (this.session && this.session.Transport !== 'local-only' && !this.IsSoloLocalFallback && !this.hasUnreconciledSoloEdits) {
            if (!this.canMutateLiveSession()) return;
            if (this.sessionController!.Undo()) {
                this.recordEditUndoTransition();
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.rebuildRenderProjection();
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
                return;
            }
            if (this.CanHostUndo) {
                this.OnHostUndoRequested();
            }
            return;
        }
        if (this.sessionController && this.session?.CanMutateDocument && !this.IsSoloLocalFallback && !this.hasUnreconciledSoloEdits) {
            if (this.sessionController.Undo()) {
                this.recordEditUndoTransition();
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.rebuildRenderProjection();
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.localEditSequence++;
                if (this.ActiveDocument) {
                    this.scheduleLocalCommit(ExportDiagramToJson(this.ActiveDocument, false), this.localEditSequence);
                }
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
                return;
            }
            if (this.CanHostUndo) {
                this.OnHostUndoRequested();
            }
            return;
        }
        const prev = this.localUndoStack.pop();
        if (prev && this.ActiveDocument) {
            this.recordEditUndoTransition();
            this.localRedoStack.push(this.ActiveDocument);
            this.ActiveDocument = prev;
            this.rebuildRenderProjection();
            if (this.session && this.session.Transport !== 'local-only' && !this.IsSoloLocalFallback && this.canMutateLiveSession()) {
                const effectiveBaseline = this.soloFallbackBaselineDoc ?? (this.sessionController!.ReadMaterialized()?.Document ?? null);
                if (this.sessionController!.CommitGesture(prev, effectiveBaseline)) {
                    this.clearSoloReconciliationState();
                    this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? prev;
                    this.rebuildRenderProjection();
                }
            } else if (this.IsSoloLocalFallback || this.hasUnreconciledSoloEdits) {
                if (!this.hasUnreconciledSoloEdits) {
                    this.soloFallbackBaselineDoc = this.ActiveDocument;
                    this.stalePreSoloRevision = ComputeDiagramRevision(this.ActiveDocument);
                }
                this.hasUnreconciledSoloEdits = true;
                this.localEditSequence++;
                this.scheduleLocalCommit(ExportDiagramToJson(prev, false), this.localEditSequence);
            } else {
                this.localEditSequence++;
                this.scheduleLocalCommit(ExportDiagramToJson(prev, false), this.localEditSequence);
            }
            this.CanUndo = this.localUndoStack.length > 0;
            this.CanRedo = this.localRedoStack.length > 0;
            this.refreshSuggestionsOverlay();
            this.cdr.markForCheck();
            return;
        }
        if (this.CanHostUndo) {
            this.OnHostUndoRequested();
        }
    }

    public OnRedo(): void {
        if (this.EffectiveReadOnly || this.StudioViewMode !== 'edit') return;
        const topRedo = this.redoHistoryOrder[this.redoHistoryOrder.length - 1];
        if (this.CanHostRedo && (topRedo === 'host' || (topRedo === undefined && !this.CanRedo))) {
            this.OnHostRedoRequested();
            return;
        }
        if (this.session && this.session.Transport !== 'local-only' && !this.IsSoloLocalFallback && !this.hasUnreconciledSoloEdits) {
            if (!this.canMutateLiveSession()) return;
            if (this.sessionController!.Redo()) {
                this.recordEditRedoTransition();
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.rebuildRenderProjection();
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
                return;
            }
            if (this.CanHostRedo) {
                this.OnHostRedoRequested();
            }
            return;
        }
        if (this.sessionController && this.session?.CanMutateDocument && !this.IsSoloLocalFallback && !this.hasUnreconciledSoloEdits) {
            if (this.sessionController.Redo()) {
                this.recordEditRedoTransition();
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.rebuildRenderProjection();
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.localEditSequence++;
                if (this.ActiveDocument) {
                    this.scheduleLocalCommit(ExportDiagramToJson(this.ActiveDocument, false), this.localEditSequence);
                }
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
                return;
            }
            if (this.CanHostRedo) {
                this.OnHostRedoRequested();
            }
            return;
        }
        const next = this.localRedoStack.pop();
        if (next && this.ActiveDocument) {
            this.recordEditRedoTransition();
            this.localUndoStack.push(this.ActiveDocument);
            this.ActiveDocument = next;
            this.rebuildRenderProjection();
            if (this.session && this.session.Transport !== 'local-only' && !this.IsSoloLocalFallback && this.canMutateLiveSession()) {
                const effectiveBaseline = this.soloFallbackBaselineDoc ?? (this.sessionController!.ReadMaterialized()?.Document ?? null);
                if (this.sessionController!.CommitGesture(next, effectiveBaseline)) {
                    this.clearSoloReconciliationState();
                    this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? next;
                    this.rebuildRenderProjection();
                }
            } else if (this.IsSoloLocalFallback || this.hasUnreconciledSoloEdits) {
                if (!this.hasUnreconciledSoloEdits) {
                    this.soloFallbackBaselineDoc = this.ActiveDocument;
                    this.stalePreSoloRevision = ComputeDiagramRevision(this.ActiveDocument);
                }
                this.hasUnreconciledSoloEdits = true;
                this.localEditSequence++;
                this.scheduleLocalCommit(ExportDiagramToJson(next, false), this.localEditSequence);
            } else {
                this.localEditSequence++;
                this.scheduleLocalCommit(ExportDiagramToJson(next, false), this.localEditSequence);
            }
            this.CanUndo = this.localUndoStack.length > 0;
            this.CanRedo = this.localRedoStack.length > 0;
            this.refreshSuggestionsOverlay();
            this.cdr.markForCheck();
            return;
        }
        if (this.CanHostRedo) {
            this.OnHostRedoRequested();
        }
    }

    /** Immediately flushes any debounced local-only edit to `ContentCommitted` (explicit save / unmount boundary). */
    public FlushPendingLocalCommit(): void {
        if (this.pendingLocalCommitTimer) {
            clearTimeout(this.pendingLocalCommitTimer);
            this.pendingLocalCommitTimer = null;
        }
        const content = this.pendingLocalCommitContent;
        const seq = this.pendingLocalCommitSequence;
        this.pendingLocalCommitContent = null;
        if (!content || this.isDestroyed || this.AccessRevoked || this.IsMultiUserConflictPause) return;
        const committedRev = this.computeSerializedRevisionSafe(content);
        if (this.hasUnreconciledSoloEdits && this.canMutateLiveSession() && this.sessionController && this.ActiveDocument) {
            const effectiveBaseline = this.soloFallbackBaselineDoc ?? (this.sessionController.ReadMaterialized()?.Document ?? null);
            if (this.sessionController.CommitGesture(this.ActiveDocument, effectiveBaseline)) {
                this.clearSoloReconciliationState();
            }
        }
        // Retain unacknowledged revision protection until the panel persists or the room echoes it (Astra H2).
        this.unacknowledgedSoloRevision = committedRev;
        this.lastEmittedCommitSequence = Math.max(this.lastEmittedCommitSequence, seq);
        this.ContentCommitted.emit(content);
    }

    public OnStudioNavigation(event: DiagramStudioNavigationEvent): void {
        if (event.Kind === 'page' && event.PageID) {
            this.OnActivePageChanged(event.PageID);
            return;
        }
        if (event.Kind === 'artifact' && event.ArtifactID) {
            this.navigationRequest.emit({ navItemName: 'Library', ArtifactID: event.ArtifactID, queryParams: { artifactId: event.ArtifactID } });
            return;
        }
        if (event.Kind === 'entity' && event.EntityName) {
            const entityInfo = this.ProviderToUse?.EntityByName(event.EntityName);
            if (event.RecordID && entityInfo) {
                this.OpenEntityRecord.emit({ entityName: event.EntityName, compositeKey: CompositeKey.FromURLSegment(entityInfo, event.RecordID) });
            } else {
                this.navigationRequest.emit({ appName: 'Data Explorer', navItemName: 'Entities', queryParams: { entity: event.EntityName } });
            }
        }
    }

    public OnShareRequested(): void {
        if (this.EffectiveShowShareAction && this.artifactVersion?.ArtifactID) {
            this.ShareRequested.emit(this.artifactVersion.ArtifactID);
        }
    }

    public OnActivePageChanged(pageId: string): void {
        this.ActivePageID = pageId;
        this.projectCollaborators();
        this.cdr.markForCheck();
    }

    public OnCommentRequested(event: DiagramStudioCommentEvent): void {
        const encoded = EncodeDiagramAnchor({
            Domain: 'diagram',
            PageID: event.PageID || this.ActivePageID || 'page-1',
            ElementKind: event.ElementKind,
            ElementID: event.ElementID,
            Point: event.Point,
        });
        this.ActiveAnchorKey = encoded.AnchorKey;
        this.ActiveAnchorMetadata = encoded.AnchorMetadata;
        this.ActiveAnchorLabel = event.AnchorLabel;
        this.cdr.markForCheck();
    }

    public OnStudioReview(event: DiagramStudioReviewEvent): void {
        void this.OnReviewAction({
            SuggestionID: event.SuggestionID,
            Decision: event.Decision,
            ExpectedTargetHash: this.CurrentRevisionHash,
        });
    }

    /** Routes suggestion Accept/Reject through the server-authoritative `ReviewArtifactSuggestion` path (F-2). */
    public async OnReviewAction(event: DiagramSuggestionReviewActionEvent): Promise<void> {
        if (this.EffectiveReadOnly || !this.ActiveDocument) return;
        const stored = this.storedSuggestionsById.get(event.SuggestionID);
        if (!stored) {
            this.ReviewError = `Suggestion "${event.SuggestionID}" was not found.`;
            this.cdr.markForCheck();
            return;
        }
        const currentOverlay = this.Suggestions.find((s) => s.SuggestionID === event.SuggestionID);
        if ((currentOverlay && currentOverlay.Status !== 'Pending') || this.inFlightReviewIds.has(event.SuggestionID)) {
            return;
        }

        const artifactId = this.artifactVersion?.ArtifactID?.trim();
        if (!artifactId || !this.collabService || typeof this.collabService.ReviewArtifactSuggestion !== 'function') {
            this.ReviewError = 'Cannot review suggestion: server collaboration service is unavailable.';
            this.cdr.markForCheck();
            return;
        }

        const prevDoc = this.ActiveDocument;
        let candidateDoc: DiagramDocument | null = null;
        let expectedHash = stored.ExpectedRevisionHash ?? stored.ExpectedTargetHash ?? event.ExpectedTargetHash;
        if (event.Decision === 'accept') {
            if (IsDiagramSuggestionStale(prevDoc, stored)) {
                this.ReviewError = 'Cannot accept stale suggestion — the target changed since it was proposed.';
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
                return;
            }
            candidateDoc = DeriveDiagramSuggestionCandidate(prevDoc, stored);
            if (!candidateDoc) {
                this.ReviewError = 'Stored suggestion cannot be applied cleanly to the current diagram.';
                this.cdr.markForCheck();
                return;
            }
            expectedHash = ComputeDiagramSuggestionTargetHash(prevDoc, stored);
        }

        this.ReviewError = null;
        this.inFlightReviewIds.add(event.SuggestionID);
        try {
            const res = await this.collabService.ReviewArtifactSuggestion(artifactId, event.SuggestionID, event.Decision, {
                ExpectedRevisionHash: expectedHash,
                ProposedContent: candidateDoc ? ExportDiagramToJson(candidateDoc, false) : undefined,
                ProviderOverride: this.ProviderToUse,
            });
            if (this.isDestroyed) return;
            if (!res.HandledByServer || !res.Success) {
                this.ReviewError = res.ErrorMessage || 'Server rejected suggestion review.';
                if (res.ErrorCode === 'STALE_REVISION') this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
                return;
            }

            const finalStatus = res.Status ?? (event.Decision === 'accept' ? 'Accepted' : 'Rejected');
            this.storedSuggestionsById.set(event.SuggestionID, { ...stored, Status: finalStatus });

            if (event.Decision === 'accept' && candidateDoc) {
                const responseVersionNumber = typeof res.VersionNumber === 'number' ? res.VersionNumber : null;
                const versionAlreadyAnnounced =
                    responseVersionNumber !== null && responseVersionNumber <= this.lastSavedVersionNumber;
                if (responseVersionNumber !== null && responseVersionNumber > this.lastSavedVersionNumber) {
                    this.lastSavedVersionNumber = responseVersionNumber;
                }
                if (this.sessionController && this.session?.Transport === 'websocket') {
                    const fromRoom = this.sessionController.ReadMaterialized()?.Document;
                    const roomUpdated = fromRoom && ComputeDiagramRevision(fromRoom) !== ComputeDiagramRevision(prevDoc);
                    this.ActiveDocument = roomUpdated ? fromRoom : candidateDoc;
                } else if (this.sessionController && this.session?.CanMutateDocument) {
                    this.sessionController.CommitGesture(candidateDoc, prevDoc);
                    this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? candidateDoc;
                } else {
                    this.ActiveDocument = candidateDoc;
                }
                if (!versionAlreadyAnnounced) {
                    this.ContentCommitted.emit(ExportDiagramToJson(this.ActiveDocument, false));
                }
                void this.resolveDiagramCards(this.ActiveDocument);
            }
            this.refreshSuggestionsOverlay();
            this.cdr.markForCheck();
        } catch (err) {
            if (!this.isDestroyed) {
                this.ReviewError = err instanceof Error ? err.message : 'Failed to review suggestion.';
                this.cdr.markForCheck();
            }
        } finally {
            this.inFlightReviewIds.delete(event.SuggestionID);
        }
    }

    /** Persists anchored comments & replies to `MJ: Conversations` / `MJ: Conversation Details` and dispatches `@Agent` mentions (F-3). */
    public async OnCommentSubmitted(event: DiagramCommentSubmitEvent): Promise<void> {
        const artifactId = this.artifactVersion?.ArtifactID?.trim();
        const provider = this.ProviderToUse;
        const user = provider?.CurrentUser;
        if (!artifactId || !provider || !user) {
            this.ReviewError = 'Cannot post comment: metadata provider or authenticated user is unavailable.';
            this.cdr.markForCheck();
            return;
        }
        this.ReviewError = null;
        try {
            let thread: DocumentAnchoredThread;
            if (event.ConversationID) {
                const existing = this.Threads.find((t) => UUIDsEqual(t.ConversationID, event.ConversationID!));
                if (!existing) {
                    this.ReviewError = 'Target comment thread was not found.';
                    this.cdr.markForCheck();
                    return;
                }
                const detail = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
                detail.NewRecord();
                detail.ConversationID = existing.ConversationID;
                detail.UserID = user.ID;
                detail.Role = 'User';
                detail.Message = event.Body;
                const saved = await detail.Save();
                if (!saved) {
                    this.ReviewError = detail.LatestResult?.CompleteMessage || 'Failed to save thread reply.';
                    this.cdr.markForCheck();
                    return;
                }
                const nextMsg = {
                    DetailID: detail.ID,
                    UserName: user.Name || 'Reviewer',
                    Role: 'User' as const,
                    Message: event.Body,
                    CreatedAt: new Date().toISOString(),
                    Mentions: event.Mentions,
                };
                thread = { ...existing, Messages: [...existing.Messages, nextMsg] };
                this.Threads = this.Threads.map((t) => (t.ConversationID === existing.ConversationID ? thread : t));
            } else {
                const artifactsEntityId = provider.EntityByName('MJ: Artifacts')?.ID;
                if (!artifactsEntityId) {
                    this.ReviewError = 'Cannot save comment: MJ: Artifacts entity metadata is unavailable.';
                    this.cdr.markForCheck();
                    return;
                }
                const baseMeta = ParseAnchorMetadataRecord(event.AnchorMetadata);
                const fullMeta = JSON.stringify({
                    ...baseMeta,
                    label: event.AnchorLabel,
                    quote: event.AnchorLabel,
                    agentMode: event.AgentMode,
                    status: 'Open',
                });
                const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
                conv.NewRecord();
                conv.UserID = user.ID;
                conv.Name = `DiagramComment: ${event.AnchorLabel}`;
                conv.LinkedEntityID = artifactsEntityId;
                conv.LinkedRecordID = artifactId;
                conv.AnchorType = 'DocBlock';
                conv.AnchorKey = event.AnchorKey;
                conv.IsResolved = false;
                conv.AnchorMetadata = fullMeta;
                const convSaved = await conv.Save();
                if (!convSaved || !conv.ID) {
                    this.ReviewError = conv.LatestResult?.CompleteMessage || 'Failed to save anchored comment conversation.';
                    this.cdr.markForCheck();
                    return;
                }
                const detail = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
                detail.NewRecord();
                detail.ConversationID = conv.ID;
                detail.UserID = user.ID;
                detail.Role = 'User';
                detail.Message = event.Body;
                const detailSaved = await detail.Save();
                if (!detailSaved) {
                    await conv.Delete().catch(() => false);
                    this.ReviewError = detail.LatestResult?.CompleteMessage || 'Failed to save comment message.';
                    this.cdr.markForCheck();
                    return;
                }
                const nowIso = new Date().toISOString();
                thread = {
                    ConversationID: conv.ID,
                    AnchorKey: event.AnchorKey,
                    AnchorLabel: event.AnchorLabel,
                    QuotedText: event.AnchorLabel,
                    Status: 'Open',
                    AgentMode: event.AgentMode,
                    CreatedAt: nowIso,
                    Messages: [
                        {
                            DetailID: detail.ID,
                            UserName: user.Name || 'Reviewer',
                            Role: 'User',
                            Message: event.Body,
                            CreatedAt: nowIso,
                            Mentions: event.Mentions,
                        },
                    ],
                };
                this.ThreadAnchorMetadata = { ...this.ThreadAnchorMetadata, [conv.ID]: fullMeta };
                this.Threads = [thread, ...this.Threads];
            }
            this.cdr.markForCheck();
            if (event.Mentions.length > 0) {
                await this.dispatchAgentMentions(thread, event.Body, event.Mentions, artifactId, provider);
            }
        } catch (err) {
            if (!this.isDestroyed) {
                LogError(err);
                this.ReviewError = err instanceof Error ? err.message : 'Failed to post comment.';
                this.cdr.markForCheck();
            }
        }
    }

    /** Persists thread Resolved/Open state to `MJ: Conversations` (F-3). */
    public async OnThreadResolveToggled(event: DiagramThreadResolveEvent): Promise<void> {
        const provider = this.ProviderToUse;
        const user = provider?.CurrentUser;
        if (!provider || !user) {
            this.ReviewError = 'Cannot update thread status: metadata provider or authenticated user is unavailable.';
            this.cdr.markForCheck();
            return;
        }
        this.ReviewError = null;
        try {
            const conv = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
            const loaded = await conv.Load(event.ConversationID);
            if (!loaded) {
                this.ReviewError = 'Anchored comment thread could not be loaded.';
                this.cdr.markForCheck();
                return;
            }
            ApplyThreadResolvedState(conv, event.Resolved);
            const saved = await conv.Save();
            if (!saved) {
                this.ReviewError = conv.LatestResult?.CompleteMessage || 'Failed to update thread resolution status.';
                this.cdr.markForCheck();
                return;
            }
            this.Threads = this.Threads.map((t) =>
                UUIDsEqual(t.ConversationID, event.ConversationID)
                    ? { ...t, Status: event.Resolved ? 'Resolved' : 'Open' }
                    : t,
            );
            this.cdr.markForCheck();
        } catch (err) {
            if (!this.isDestroyed) {
                LogError(err);
                this.ReviewError = err instanceof Error ? err.message : 'Failed to update thread resolution status.';
                this.cdr.markForCheck();
            }
        }
    }

    public OnOpenImport(): void {
        if (this.EffectiveReadOnly) return;
        this.ImportError = null;
        this.ShowImportPanel = true;
        this.cdr.markForCheck();
    }

    /** Remaps colliding IDs & references on append, validates before mutating, and keeps panel open on error (F-5). */
    public OnImportConfirmed(event: DiagramImportConfirmEvent): void {
        if (this.EffectiveReadOnly || !this.ActiveDocument) return;
        this.ImportError = null;
        const prevDoc = this.ActiveDocument;
        let nextDoc: DiagramDocument;
        try {
            nextDoc =
                event.Mode === 'replace'
                    ? ImportDiagramFromJson(ExportDiagramToJson(event.Document, false))
                    : AppendImportedDiagramPages(prevDoc, event.Document);
        } catch (err) {
            this.ImportError = err instanceof Error ? err.message : 'Imported diagram failed validation.';
            this.ShowImportPanel = true;
            this.cdr.markForCheck();
            return;
        }

        const committed = this.commitEditDocument(prevDoc, nextDoc);
        if (!committed) {
            this.ImportError = 'Unable to commit imported diagram into the active session.';
            this.ShowImportPanel = true;
            this.cdr.markForCheck();
            return;
        }
        this.ShowImportPanel = false;
        this.ImportError = null;
        this.cdr.markForCheck();
    }

    public OnStudioExport(event: DiagramStudioExportEvent): void {
        void this.ExportToFormat(event.Format, event.PageID)
            .then((out) => this.downloadExportBytes(out.Bytes, out.FileName, out.MimeType))
            .catch((err) => {
                if (!this.isDestroyed) {
                    this.ExportError = err instanceof Error ? err.message : 'Failed to export diagram.';
                    this.cdr.markForCheck();
                }
            });
    }

    public OnAppearanceChanged(appearance: 'system' | 'light' | 'dark'): void {
        this.Appearance = appearance;
        this.appearanceUserSelected = true;
        if (
            !this.EffectiveReadOnly &&
            this.ActiveDocument &&
            this.StudioViewMode !== 'clean-preview' &&
            this.StudioViewMode !== 'diff' &&
            this.ActiveDocument.Theme?.Appearance !== appearance
        ) {
            const nextTheme = { ...(this.ActiveDocument.Theme ?? {}), Appearance: appearance };
            this.OnOperationsRequested({
                Operations: [{ Type: 'update_document', Changes: { Theme: nextTheme } }],
                ExpectedRevision: this.CurrentRevisionHash,
                Reason: 'change-appearance',
                ViewMode: this.StudioViewMode,
            });
        }
        this.cdr.markForCheck();
    }

    /** Coalesces outbound human presence via `artifacts-core` policy and publishes to Awareness (F-14). */
    public OnStudioPresenceActivity(event: DiagramStudioPresenceEvent): void {
        if (!this.sessionController || this.IsHistoricalVersion) return;
        const now = Date.now();
        const decision = CoalesceDiagramPresencePreview(
            { PageID: event.PageID, SelectedIDs: event.SelectedIDs, Cursor: event.Cursor, DragPreview: event.DragPreview },
            this.lastPresenceSentMs,
            now,
        );
        if (!decision.Allowed || !decision.Payload) return;
        if (decision.SendImmediately) {
            this.clearPresenceTimer();
            this.lastPresenceSentMs = now;
            this.sessionController.PublishAwarenessPreview(decision.Payload);
            return;
        }
        this.pendingPresenceEvent = event;
        if (!this.presenceDelayTimer) {
            this.presenceDelayTimer = setTimeout(() => {
                this.presenceDelayTimer = null;
                const queued = this.pendingPresenceEvent;
                this.pendingPresenceEvent = null;
                if (queued && !this.isDestroyed) this.OnStudioPresenceActivity(queued);
            }, decision.DelayMs);
        }
    }

    public OnStudioViewportChanged(event: DiagramStudioViewportEvent): void {
        this.currentViewport = event.Viewport;
        this.currentViewportSize = event.ViewportSize;
        this.projectCollaborators();
        this.cdr.markForCheck();
    }

    private canMutateLiveSession(): boolean {
        return Boolean(
            this.sessionController &&
            this.session &&
            !this.session.IsDestroyed &&
            this.session.CanMutateDocument &&
            this.isSessionCurrentConnectionSynced() &&
            !this.LiveSyncUnavailable &&
            !this.IsMultiUserConflictPause &&
            !this.AccessRevoked,
        );
    }

    private scheduleLocalCommit(serialized: string, sequence: number): void {
        this.pendingLocalCommitContent = serialized;
        this.pendingLocalCommitSequence = sequence;
        if (this.pendingLocalCommitTimer) {
            clearTimeout(this.pendingLocalCommitTimer);
        }
        this.pendingLocalCommitTimer = setTimeout(() => {
            this.pendingLocalCommitTimer = null;
            this.FlushPendingLocalCommit();
        }, LOCAL_COMMIT_DEBOUNCE_MS);
    }

    private cancelPendingLocalCommit(): void {
        if (this.pendingLocalCommitTimer) {
            clearTimeout(this.pendingLocalCommitTimer);
            this.pendingLocalCommitTimer = null;
        }
        this.pendingLocalCommitContent = null;
    }

    private commitEditDocument(prevDoc: DiagramDocument, nextDoc: DiagramDocument): boolean {
        let serialized: string;
        try {
            const validated = ImportDiagramFromJson(ExportDiagramToJson(nextDoc, false));
            serialized = ExportDiagramToJson(validated, false);
            nextDoc = validated;
        } catch {
            return false;
        }

        // Live WebSocket room: route through CRDT when active, or pause if multi-user sync dropped (F-6).
        // When solo/offline fallback is active (no remote collaborators), degrade cleanly to local edit + Entity Save.
        if (this.session && this.session.Transport !== 'local-only' && !this.IsSoloLocalFallback) {
            if (!this.canMutateLiveSession()) {
                return false;
            }
            // If prior edits happened during solo fallback, diff against the pre-fallback baseline so solo
            // additions enter the CRDT room AND concurrent remote additions are preserved (Astra H2 & H5).
            const effectiveBaseline = this.hasUnreconciledSoloEdits
                ? (this.soloFallbackBaselineDoc ?? (this.sessionController!.ReadMaterialized()?.Document ?? null))
                : prevDoc;
            const committed = this.sessionController!.CommitGesture(nextDoc, effectiveBaseline);
            if (!committed) return false;
            if (this.hasUnreconciledSoloEdits) {
                this.clearSoloReconciliationState();
            }
            this.lastHostCommittedContent = null;
            this.lastHostCommittedRevision = null;
            this.undoHistoryOrder.push('edit');
            this.redoHistoryOrder = [];
            this.hostRedoStack = [];
            this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? nextDoc;
            this.rebuildRenderProjection();
            this.CanUndo = this.session.CanUndo;
            this.CanRedo = this.session.CanRedo;
            this.refreshSuggestionsOverlay();
            void this.resolveDiagramCards(this.ActiveDocument);
            this.cdr.markForCheck();
            return true;
        }

        // Local-only / solo-fallback path: coalesce rapid gestures via debounced serialized save (F-2).
        if (this.sessionController && this.session && !this.IsSoloLocalFallback) {
            if (!this.session.CanMutateDocument) return false;
            const baseline = this.sessionController.ReadMaterialized()?.Document ?? prevDoc;
            const committed = this.sessionController.CommitGesture(nextDoc, baseline);
            if (!committed) return false;
            this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? nextDoc;
            this.rebuildRenderProjection();
            this.CanUndo = this.session.CanUndo;
            this.CanRedo = this.session.CanRedo;
        } else {
            this.localUndoStack.push(prevDoc);
            this.localRedoStack = [];
            this.ActiveDocument = nextDoc;
            this.rebuildRenderProjection();
            this.CanUndo = this.localUndoStack.length > 0;
            this.CanRedo = false;
            if (this.IsSoloLocalFallback) {
                if (!this.hasUnreconciledSoloEdits) {
                    this.soloFallbackBaselineDoc = prevDoc;
                    this.stalePreSoloRevision = ComputeDiagramRevision(prevDoc);
                }
                this.hasUnreconciledSoloEdits = true;
            }
        }
        this.lastHostCommittedContent = null;
        this.lastHostCommittedRevision = null;
        this.undoHistoryOrder.push('edit');
        this.redoHistoryOrder = [];
        this.hostRedoStack = [];
        this.localEditSequence++;
        this.refreshSuggestionsOverlay();
        this.scheduleLocalCommit(serialized, this.localEditSequence);
        void this.resolveDiagramCards(this.ActiveDocument);
        this.cdr.markForCheck();
        return true;
    }

    private async proposeDiagramOperationsAsSuggestion(
        prevDoc: DiagramDocument,
        nextDoc: DiagramDocument,
        reason: string,
    ): Promise<void> {
        const crdtOps = BuildDiagramCrdtOpsFromDiff(prevDoc, nextDoc);
        if (crdtOps.length === 0) return;
        const pageId = this.ActivePageID || prevDoc.Pages?.[0]?.ID || 'page-1';
        const firstOp = crdtOps[0];
        const anchorKind: 'node' | 'edge' | 'group' | 'annotation' | 'canvas' =
            firstOp.Kind.includes('node') ? 'node' :
            firstOp.Kind.includes('edge') ? 'edge' :
            firstOp.Kind.includes('group') ? 'group' :
            firstOp.Kind.includes('annotation') ? 'annotation' : 'canvas';
        const anchorElementId =
            firstOp.Kind === 'upsert-node' ? firstOp.Node.ID :
            firstOp.Kind === 'delete-node' ? firstOp.NodeID :
            firstOp.Kind === 'upsert-edge' ? firstOp.Edge.ID :
            firstOp.Kind === 'delete-edge' ? firstOp.EdgeID :
            firstOp.Kind === 'upsert-group' ? firstOp.Group.ID :
            firstOp.Kind === 'delete-group' ? firstOp.GroupID :
            firstOp.Kind === 'upsert-annotation' ? firstOp.Annotation.ID :
            firstOp.Kind === 'delete-annotation' ? firstOp.AnnotationID : undefined;
        const encoded = EncodeDiagramAnchor({
            Domain: 'diagram',
            PageID: pageId,
            ElementKind: anchorKind,
            ElementID: anchorElementId,
            ...(anchorKind === 'canvas' ? { Point: { X: 0, Y: 0 } } : {}),
        });
        const user = this.ProviderToUse?.CurrentUser;
        const suggestionId = `diag-sug-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const draftRecord: StoredDiagramSuggestionRecord = {
            SuggestionID: suggestionId,
            Domain: 'diagram',
            ArtifactID: this.artifactVersion?.ArtifactID,
            Anchor: {
                domain: 'diagram',
                pageId,
                kind: anchorKind,
                ...(anchorElementId ? { elementId: anchorElementId } : {}),
                anchorKey: encoded.AnchorKey,
            },
            OriginalSlice: DescribeDiagramSuggestionBefore(prevDoc, crdtOps),
            ProposedReplacement: JSON.stringify(crdtOps),
            Operations: crdtOps,
            Rationale: `Proposed ${reason || 'diagram edit'}`,
            AuthorName: user?.Name || 'Reviewer',
            AuthorUserID: user?.ID,
            CreatedAt: new Date().toISOString(),
            Status: 'Pending',
        };
        draftRecord.ExpectedRevisionHash = ComputeDiagramSuggestionTargetHash(prevDoc, draftRecord);

        const persisted = await this.persistProposedSuggestion(draftRecord);
        if (!persisted || this.isDestroyed) return;

        this.storedSuggestionsById.set(draftRecord.SuggestionID, draftRecord);
        this.refreshSuggestionsOverlay();
        this.cdr.markForCheck();
    }

    /**
     * Routes Suggest-mode proposals through the server collaboration service (`ProposeArtifactSuggestion` ->
     * `ApplyServerSuggestionProposal`) rather than mutating an immutable saved `MJ: Artifact Versions` row
     * from the browser (F-1).
     */
    private async persistProposedSuggestion(record: StoredDiagramSuggestionRecord): Promise<boolean> {
        const artifactId = this.artifactVersion?.ArtifactID?.trim();
        if (!artifactId || !this.collabService) {
            this.ReviewError = 'Cannot propose suggestion: server collaboration service is unavailable.';
            this.cdr.markForCheck();
            return false;
        }
        try {
            const res = await this.collabService.ProposeArtifactSuggestion(
                artifactId,
                {
                    SuggestionID: record.SuggestionID,
                    Anchor: record.Anchor ?? {},
                    OriginalSlice: record.OriginalSlice ?? '',
                    ProposedReplacement: record.ProposedReplacement ?? '',
                    Rationale: record.Rationale ?? '',
                    ExpectedRevisionHash: record.ExpectedRevisionHash,
                    Operations: record.Operations,
                },
                { ProviderOverride: this.ProviderToUse },
            );
            if (!res.HandledByServer || !res.Success) {
                this.ReviewError = res.ErrorMessage || 'Server rejected proposed suggestion.';
                this.cdr.markForCheck();
                return false;
            }
            if (res.SuggestionID && res.SuggestionID.trim()) {
                record.SuggestionID = res.SuggestionID.trim();
            }
            this.ReviewError = null;
            return true;
        } catch (err) {
            this.ReviewError = err instanceof Error ? err.message : 'Failed to persist proposed suggestion.';
            this.cdr.markForCheck();
            return false;
        }
    }

    private async loadFromVersion(version: MJArtifactVersionEntity): Promise<void> {
        const seq = ++this.loadSequence;
        this.LoadError = null;
        this.StatusError = null;
        this.ReviewError = null;
        this.ImportError = null;

        try {
            const raw = this.getContent().trim();
            const incomingArtifactId = version.ArtifactID?.trim() || null;
            const isSameArtifact = Boolean(
                incomingArtifactId &&
                this.loadedArtifactID &&
                UUIDsEqual(incomingArtifactId, this.loadedArtifactID),
            );
            const incomingVerNum = typeof version.VersionNumber === 'number' ? version.VersionNumber : 0;
            if (isSameArtifact && !this.IsHistoricalVersion && incomingVerNum > 0 && incomingVerNum < this.lastSavedVersionNumber) {
                return;
            }

            // H6: Preserve host undo/redo history when parent assigns back our own committed version
            const matchesHostCommit =
                this.lastHostCommittedContent !== null &&
                (raw === this.lastHostCommittedContent.trim() ||
                    (this.lastHostCommittedRevision !== null &&
                        this.computeSerializedRevisionSafe(raw) === this.lastHostCommittedRevision));
            if (isSameArtifact && matchesHostCommit) {
                this.BaseRevision = `v${version.VersionNumber ?? this.hostRevisionCounter}`;
                this.lastSavedVersionNumber = Math.max(this.lastSavedVersionNumber, incomingVerNum);
                if (
                    this.unacknowledgedSoloRevision !== null &&
                    this.lastHostCommittedRevision === this.unacknowledgedSoloRevision
                ) {
                    this.unacknowledgedSoloRevision = null;
                    this.stalePreSoloRevision = null;
                }
                this.lastHostCommittedContent = null;
                this.lastHostCommittedRevision = null;
                this.cdr.markForCheck();
                return;
            }

            // H14b: Hydrate structural frozen DiagramScene envelopes via dedicated frozen renderer synchronously
            if (raw.startsWith('{')) {
                try {
                    const candidateJson: unknown = JSON.parse(raw);
                    if (IsFrozenDiagramSceneEnvelope(candidateJson)) {
                        const frozenDoc = BuildDiagramDocumentFromFrozenScene(candidateJson.Scene, this.getDisplayName());
                        this.cancelPendingLocalCommit();
                        this.teardownSession();
                        this.loadedArtifactID = incomingArtifactId;
                        this.lastSavedVersionNumber = incomingVerNum;
                        this.hostUndoStack = [];
                        this.hostRedoStack = [];
                        this.undoHistoryOrder = [];
                        this.redoHistoryOrder = [];
                        this.lastHostCommittedContent = null;
                        this.lastHostCommittedRevision = null;
                        this.ActiveDocument = frozenDoc;
                        this._renderDocument = frozenDoc;
                        this.ActivePageID = frozenDoc.Pages?.[0]?.ID ?? null;
                        this.FrozenMode = true;
                        this.FrozenSnapshotVerified = true;
                        this.BaseRevision = `v${version.VersionNumber ?? 1}`;
                        this.cdr.markForCheck();
                        return;
                    }
                } catch {
                    // Fall through to ImportDiagramFromJson error handling below
                }
            }

            let parsed: DiagramDocument;
            if (raw) {
                try {
                    parsed = ImportDiagramFromJson(raw);
                } catch (importErr) {
                    const legacyCandidate: unknown = JSON.parse(raw);
                    if (
                        legacyCandidate &&
                        typeof legacyCandidate === 'object' &&
                        !Array.isArray(legacyCandidate) &&
                        ((legacyCandidate as { SchemaVersion?: number }).SchemaVersion === 1 ||
                            (legacyCandidate as { Preset?: string }).Preset === 'erd')
                    ) {
                        parsed = UpgradeLegacyDiagramDocument(legacyCandidate as DiagramDocument);
                    } else {
                        throw importErr;
                    }
                }
            } else {
                parsed = this.createBlankDiagram(version);
            }
            parsed = StripEphemeralLiveNodes(parsed);
            if (seq !== this.loadSequence || this.isDestroyed) return;

            if (!isSameArtifact || this.IsHistoricalVersion) {
                this.cancelPendingLocalCommit();
                this.ShowImportPanel = false;
                this.ExportDiagnostics = [];
                this.ExportError = null;
                this.localUndoStack = [];
                this.localRedoStack = [];
                this.hostUndoStack = [];
                this.hostRedoStack = [];
                this.undoHistoryOrder = [];
                this.redoHistoryOrder = [];
                this.lastHostCommittedContent = null;
                this.lastHostCommittedRevision = null;
                this.localEditSequence = 0;
                this.lastEmittedCommitSequence = 0;
                this.appearanceUserSelected = false;
                this.AccessRevoked = false;
                this.LiveSyncUnavailable = false;
                this.activeRemoteCollaboratorCount = 0;
                this.multiUserConflictPauseLatched = false;
                this.isEndpointResolved = false;
                this.hasCompletedLiveSync = false;
                this.hasUnreconciledSoloEdits = false;
                this.soloFallbackBaselineDoc = null;
                this.stalePreSoloRevision = null;
                this.unacknowledgedSoloRevision = null;
                this.awaitingReconnectSyncConfirmation = false;
                this.FrozenMode = false;
                this.FrozenSnapshotVerified = false;
                this.InspectedRecord = null;
                this.SchemaDrift = null;
                this.latestGroupMembersByScopeKey.clear();
                this.latestSingleMembersByNodeId.clear();
                this.latestProjectedIdentityByRenderNodeId.clear();
                this.previousFramesByScopeKey.clear();
                this.loadedArtifactID = incomingArtifactId;
                this.lastSavedVersionNumber = incomingVerNum;
                this.BaseRevision = `v${version.VersionNumber ?? 1}`;
                this.ActiveDocument = parsed;
                this._renderDocument = null;
                this.ActivePageID = parsed.Pages?.[0]?.ID ?? null;
                this.Appearance = parsed.Theme?.Appearance ?? 'system';
            } else {
                // Same artifact refreshed after a save: keep active page, appearance, and newer local/live edits (F-2).
                this.lastSavedVersionNumber = Math.max(this.lastSavedVersionNumber, incomingVerNum);
                const parsedRev = ComputeDiagramRevision(parsed);
                if (this.unacknowledgedSoloRevision !== null && parsedRev === this.unacknowledgedSoloRevision) {
                    this.unacknowledgedSoloRevision = null;
                    this.stalePreSoloRevision = null;
                }
                const hasActiveLiveRoom = Boolean(
                    this.session &&
                    !this.session.IsDestroyed &&
                    this.session.Transport !== 'local-only' &&
                    UUIDsEqual(this.activeSessionArtifactID, incomingArtifactId),
                );
                const isStaleVersionAck = incomingVerNum > 0 && incomingVerNum < this.lastSavedVersionNumber;
                const hasUnacknowledgedHostCommit = this.lastHostCommittedContent !== null;
                const hasNewerLocalEdits =
                    isStaleVersionAck ||
                    hasUnacknowledgedHostCommit ||
                    this.isProtectedLocalEditActive() ||
                    this.localEditSequence > this.lastEmittedCommitSequence;
                if (!hasActiveLiveRoom && !hasNewerLocalEdits) {
                    this.ActiveDocument = parsed;
                    this._renderDocument = null;
                    this.BaseRevision = `v${version.VersionNumber ?? this.hostRevisionCounter}`;
                }
                const effectiveDoc = this.ActiveDocument ?? parsed;
                if (
                    !this.ActivePageID ||
                    !(effectiveDoc.Pages ?? []).some((p) => DiagramIdsEqual(p.ID, this.ActivePageID!))
                ) {
                    this.ActivePageID = effectiveDoc.Pages?.[0]?.ID ?? null;
                }
                if (parsed.Theme?.Appearance && !hasNewerLocalEdits && !hasActiveLiveRoom && !this.appearanceUserSelected) {
                    this.Appearance = parsed.Theme.Appearance;
                }
            }

            if (this.IsHistoricalVersion) {
                this.teardownSession();
            } else {
                this.bindLiveCollaborationSession(version, this.ActiveDocument ?? parsed);
            }

            this.hydrateSuggestionsFromSources(version);
            this.rebuildRenderProjection();

            const docForAsync = this.ActiveDocument ?? parsed;
            const asyncTasks: Array<Promise<void>> = [
                this.loadBrandKitTheme(docForAsync, seq),
                this.resolveDiagramCards(docForAsync),
                this.hydrateAnchoredThreads(version.ArtifactID, seq),
            ];
            if (docForAsync.Preset === 'erd' || docForAsync.Nodes.some((n) => Boolean(n.ErdBinding))) {
                asyncTasks.push(this.loadAuthorizedErdMetadata());
            }
            if (CollectDocumentLiveBindings(docForAsync).length > 0) {
                asyncTasks.push(this.RefreshLiveBindings());
            }
            await Promise.all(asyncTasks);
            if (seq === this.loadSequence && !this.isDestroyed) {
                this.cdr.markForCheck();
            }
        } catch (err) {
            if (seq !== this.loadSequence || this.isDestroyed) return;
            this.cancelPendingLocalCommit();
            this.teardownSession();
            this.ActiveDocument = null;
            this._renderDocument = null;
            this.LoadError = err instanceof Error ? err.message : 'Unable to parse Diagram artifact content.';
            this.cdr.markForCheck();
        }
    }

    private bindLiveCollaborationSession(version: MJArtifactVersionEntity, parsed: DiagramDocument): void {
        const artifactId = version.ArtifactID?.trim();
        if (!artifactId || !this.collabService || this.IsHistoricalVersion) {
            this.teardownSession();
            return;
        }
        const provider = this.ProviderToUse;
        const hasRemoteBackend =
            typeof this.collabService.HasCollaborationBackend === 'function'
                ? this.collabService.HasCollaborationBackend(provider)
                : false;
        const needsRemoteUpgrade = Boolean(hasRemoteBackend && this.session?.Transport === 'local-only');
        if (
            !needsRemoteUpgrade &&
            this.activeSessionArtifactID === artifactId &&
            this.session &&
            !this.session.IsDestroyed
        ) {
            // Keep session host edit capability independent of temporary multi-user conflict pause (Astra H6).
            this.session.SetCanEdit(this.isHostEditable);
            return;
        }
        this.teardownSession();

        const serialized = ExportDiagramToJson(parsed, false);
        const currentUser = provider?.CurrentUser;
        const session = this.collabService.CreateSession(
            artifactId,
            serialized,
            { id: currentUser?.ID ?? 'local-user', name: currentUser?.Name ?? 'User', email: currentUser?.Email },
            this.isHostEditable,
            hasRemoteBackend,
            'diagram',
        );
        this.session = session;
        this.activeSessionArtifactID = artifactId;
        this.sessionController = new DiagramSessionController(session);
        this.LiveSyncUnavailable = Boolean(session.LiveSyncUnavailable);
        this.CollaborationStatus = session.Status ?? (hasRemoteBackend ? 'connecting' : 'local-only');
        this.AccessRevoked = this.CollaborationStatus === 'revoked';
        this.isEndpointResolved = !hasRemoteBackend || this.LiveSyncUnavailable || this.CollaborationStatus === 'connected';
        this.hasCompletedLiveSync = Boolean(session.Transport === 'websocket' && session.HasCompletedInitialSync === true);

        this.sessionSubscriptions.push(
            session.ContentChanged$.subscribe((content: string) => {
                if (!content || this.isDestroyed) return;
                try {
                    const nextDoc = ImportDiagramFromJson(content);
                    const nextRev = ComputeDiagramRevision(nextDoc);
                    // Preserve unsaved/unacknowledged solo edits so a late-arriving stale room snapshot
                    // cannot clobber them (Astra H2), while allowing genuinely newer post-reconciliation
                    // Y.Doc updates through so the viewer stays synchronized with live edits (Astra M8).
                    if (this.isProtectedLocalEditActive()) {
                        if (this.pendingLocalCommitContent !== null || this.hasUnreconciledSoloEdits) {
                            return;
                        }
                        if (this.unacknowledgedSoloRevision !== null) {
                            const liveRoomDoc = this.sessionController?.ReadMaterialized()?.Document;
                            const liveRoomRev = liveRoomDoc ? ComputeDiagramRevision(liveRoomDoc) : null;
                            if (nextRev === this.unacknowledgedSoloRevision) {
                                this.unacknowledgedSoloRevision = null;
                                this.stalePreSoloRevision = null;
                            } else if (this.stalePreSoloRevision !== null && nextRev === this.stalePreSoloRevision) {
                                return;
                            } else if (
                                this.session?.Transport === 'websocket' &&
                                !this.LiveSyncUnavailable &&
                                this.isSessionCurrentConnectionSynced() &&
                                liveRoomRev !== null &&
                                nextRev === liveRoomRev
                            ) {
                                // Live Y.Doc already reflects this newer remote state after solo reconciliation.
                                this.unacknowledgedSoloRevision = null;
                                this.stalePreSoloRevision = null;
                            } else {
                                return;
                            }
                        }
                    }
                    if (
                        this.awaitingReconnectSyncConfirmation &&
                        this.CollaborationStatus === 'connected' &&
                        typeof this.session?.IsCurrentConnectionSynced !== 'boolean'
                    ) {
                        this.awaitingReconnectSyncConfirmation = false;
                        if (!this.LiveSyncUnavailable) {
                            this.multiUserConflictPauseLatched = false;
                        }
                    }
                    const currentActiveRev = this.ActiveDocument ? ComputeDiagramRevision(this.ActiveDocument) : null;
                    if (this.session?.Transport === 'websocket' && currentActiveRev !== null && nextRev !== currentActiveRev) {
                        this.hostUndoStack = [];
                        this.hostRedoStack = [];
                        this.undoHistoryOrder = this.undoHistoryOrder.filter((entry) => entry === 'edit');
                        this.redoHistoryOrder = this.redoHistoryOrder.filter((entry) => entry === 'edit');
                    }
                    this.ActiveDocument = nextDoc;
                    if (
                        !this.ActivePageID ||
                        !(nextDoc.Pages ?? []).some((p) => DiagramIdsEqual(p.ID, this.ActivePageID!))
                    ) {
                        this.ActivePageID = nextDoc.Pages?.[0]?.ID ?? null;
                    }
                    this.rebuildRenderProjection();
                    this.CanUndo = session.CanUndo;
                    this.CanRedo = session.CanRedo;
                    this.refreshSuggestionsOverlay();
                    void this.resolveDiagramCards(this.ActiveDocument);
                    this.cdr.markForCheck();
                } catch {
                    // Ignore transiently unparseable snapshots
                }
            }),
            session.CollaboratorsChanged$.subscribe((collabs) => {
                this.rawCollaborators = collabs;
                const localClientId = this.session?.YDoc?.clientID;
                this.activeRemoteCollaboratorCount = collabs.filter((c) => c.ClientID !== localClientId).length;
                this.projectCollaborators();
                this.cdr.markForCheck();
            }),
            session.CanUndo$.subscribe((canUndo: boolean) => { this.CanUndo = canUndo; this.cdr.markForCheck(); }),
            session.CanRedo$.subscribe((canRedo: boolean) => { this.CanRedo = canRedo; this.cdr.markForCheck(); }),
        );
        if (session.OnLiveSyncUnavailable$) {
            this.sessionSubscriptions.push(
                session.OnLiveSyncUnavailable$.subscribe((unavailable: boolean) => {
                    if (this.isDestroyed) return;
                    this.LiveSyncUnavailable = Boolean(unavailable);
                    if (this.LiveSyncUnavailable) {
                        this.isEndpointResolved = true;
                        if (this.hasCompletedLiveSync) {
                            this.awaitingReconnectSyncConfirmation = true;
                        }
                        if (this.activeRemoteCollaboratorCount > 0) {
                            this.multiUserConflictPauseLatched = true;
                        }
                    } else {
                        if (
                            !this.multiUserConflictPauseLatched &&
                            this.activeRemoteCollaboratorCount === 0 &&
                            this.CollaborationStatus === 'connected' &&
                            typeof this.session?.IsCurrentConnectionSynced !== 'boolean'
                        ) {
                            this.awaitingReconnectSyncConfirmation = false;
                        }
                        if (this.CollaborationStatus === 'connected' && this.isSessionCurrentConnectionSynced()) {
                            this.multiUserConflictPauseLatched = false;
                            if (this.session?.IsCurrentConnectionSynced === true) {
                                this.reconcileSoloEditsIntoLiveSession();
                            }
                        }
                    }
                    if (this.IsMultiUserConflictPause) {
                        this.cancelPendingLocalCommit();
                        this.clearPresenceTimer();
                    }
                    this.cdr.markForCheck();
                }),
            );
        }
        if (session.StatusChanged$) {
            this.sessionSubscriptions.push(
                session.StatusChanged$.subscribe((status) => {
                    if (this.isDestroyed) return;
                    this.CollaborationStatus = status;
                    if (status === 'connected') {
                        this.isEndpointResolved = true;
                        // Release multi-user conflict pause ONLY after the current connection completes Yjs resync (Astra H4).
                        if (this.isSessionCurrentConnectionSynced()) {
                            this.hasCompletedLiveSync = true;
                            this.awaitingReconnectSyncConfirmation = false;
                            if (!this.LiveSyncUnavailable) {
                                this.multiUserConflictPauseLatched = false;
                                if (this.session?.IsCurrentConnectionSynced === true) {
                                    this.reconcileSoloEditsIntoLiveSession();
                                }
                            }
                        }
                    } else if (status === 'error') {
                        this.isEndpointResolved = true;
                        if (this.hasCompletedLiveSync) {
                            this.awaitingReconnectSyncConfirmation = true;
                            if (this.activeRemoteCollaboratorCount > 0) {
                                this.multiUserConflictPauseLatched = true;
                            }
                        }
                    } else if (status === 'local' || status === 'connecting') {
                        // Ordinary WebSocket drop / reconnect attempt requires fresh sync confirmation and latches conflict pause in multi-user rooms (Astra H4).
                        if (this.hasCompletedLiveSync) {
                            this.awaitingReconnectSyncConfirmation = true;
                            if (this.activeRemoteCollaboratorCount > 0) {
                                this.multiUserConflictPauseLatched = true;
                            }
                        }
                    }
                    if (status === 'revoked') {
                        this.isEndpointResolved = true;
                        this.AccessRevoked = true;
                        this.hasUnreconciledSoloEdits = false;
                        this.soloFallbackBaselineDoc = null;
                        this.stalePreSoloRevision = null;
                        this.unacknowledgedSoloRevision = null;
                        this.cancelPendingLocalCommit();
                        this.clearPresenceTimer();
                        this.clearAgentCompletionCleanups();
                        this.ShowImportPanel = false;
                        this.cardResolveSequence++;
                        this.CardDisplays = {};
                        this.diagramCardService?.ClearCacheForProvider(this.ProviderToUse);
                        if (this.StudioViewMode === 'edit' || this.StudioViewMode === 'suggest') {
                            this.StudioViewMode = 'clean-preview';
                        }
                    }
                    if (this.IsMultiUserConflictPause) {
                        this.cancelPendingLocalCommit();
                        this.clearPresenceTimer();
                    }
                    this.cdr.markForCheck();
                }),
            );
        }
        if (session.VersionSaved$) {
            this.sessionSubscriptions.push(
                session.VersionSaved$.subscribe(({ versionNumber }) => {
                    if (this.isDestroyed) return;
                    const latestMaterialized = this.sessionController?.ReadMaterialized()?.Document;
                    if (latestMaterialized && !this.isProtectedLocalEditActive()) {
                        this.ActiveDocument = latestMaterialized;
                        this.rebuildRenderProjection();
                    }
                    if (!this.ActiveDocument) return;
                    if (versionNumber > this.lastSavedVersionNumber) {
                        this.lastSavedVersionNumber = versionNumber;
                        this.isEmittingServerSavedVersion = true;
                        try {
                            this.ContentCommitted.emit(ExportDiagramToJson(this.ActiveDocument, false));
                        } finally {
                            this.isEmittingServerSavedVersion = false;
                        }
                    }
                    this.cdr.markForCheck();
                }),
            );
        }
        if (session.SuggestionsChanged$) {
            this.sessionSubscriptions.push(
                session.SuggestionsChanged$.subscribe(() => {
                    if (this.isDestroyed) return;
                    this.hydrateSuggestionsFromSources(this.artifactVersion);
                    this.cdr.markForCheck();
                }),
            );
        }
        if (session.CommentsInvalidated$) {
            this.sessionSubscriptions.push(
                session.CommentsInvalidated$.subscribe(() => {
                    if (this.isDestroyed) return;
                    void this.hydrateAnchoredThreads(artifactId, this.loadSequence);
                }),
            );
        }
        if (hasRemoteBackend && typeof session.Connect === 'function') {
            void Promise.resolve(session.Connect(undefined, provider)).finally(() => {
                if (!this.isDestroyed && this.session === session) {
                    this.isEndpointResolved = true;
                    this.cdr.markForCheck();
                }
            });
        }
    }

    private hydrateSuggestionsFromSources(version: MJArtifactVersionEntity | undefined): void {
        const merged = new Map<string, StoredDiagramSuggestionRecord>();
        const configObj = this.parseVersionConfigObject(ReadArtifactVersionConfigurationSafe(version));
        const configList = Array.isArray(configObj['suggestions']) ? configObj['suggestions'] : [];
        for (const item of configList) {
            const rec = this.parseDiagramSuggestionRecord(item);
            if (rec) merged.set(rec.SuggestionID, rec);
        }
        if (this.session && typeof this.session.GetSharedSuggestionsRaw === 'function') {
            for (const [id, rawJson] of this.session.GetSharedSuggestionsRaw().entries()) {
                try {
                    const parsed = JSON.parse(rawJson) as unknown;
                    const rec = this.parseDiagramSuggestionRecord(parsed, id);
                    if (rec) merged.set(rec.SuggestionID, rec);
                } catch {
                    // Skip malformed suggestion entry
                }
            }
        }
        this.storedSuggestionsById = merged;
        this.refreshSuggestionsOverlay();
    }

    private refreshSuggestionsOverlay(): void {
        const doc = this.ActiveDocument;
        if (!doc) {
            this.Suggestions = [];
            return;
        }
        this.Suggestions = Array.from(this.storedSuggestionsById.values(), (rec) => ToStudioSuggestionOverlay(doc, rec));
    }

    private parseDiagramSuggestionRecord(raw: unknown, fallbackId = ''): StoredDiagramSuggestionRecord | null {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const obj = raw as Record<string, unknown>;
        const id = (typeof obj['SuggestionID'] === 'string' ? obj['SuggestionID'] : fallbackId).trim();
        if (!id) return null;
        const domain = typeof obj['Domain'] === 'string' ? obj['Domain'].trim().toLowerCase() : 'diagram';
        if (domain !== 'diagram') return null;
        return { ...(obj as unknown as StoredDiagramSuggestionRecord), SuggestionID: id, Domain: 'diagram' };
    }

    private parseVersionConfigObject(raw: string | null | undefined): Record<string, unknown> {
        if (!raw || !raw.trim()) return {};
        try {
            const parsed = JSON.parse(raw) as unknown;
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }

    private async hydrateAnchoredThreads(artifactId: string | undefined, seq: number): Promise<void> {
        const cleanId = artifactId?.trim();
        const provider = this.ProviderToUse;
        const user = provider?.CurrentUser;
        if (!cleanId || !provider || !user) return;
        const artifactsEntityId = provider.EntityByName?.('MJ: Artifacts')?.ID;
        if (!artifactsEntityId) return;

        try {
            const rv = RunView.FromMetadataProvider(provider);
            const convRes = await rv.RunView<{
                ID: string;
                Name: string;
                LinkedEntityID?: string | null;
                LinkedRecordID?: string | null;
                AnchorType?: MJConversationEntity['AnchorType'];
                AnchorKey?: string | null;
                AnchorMetadata?: string | null;
                IsResolved?: boolean | null;
                IsArchived?: boolean | null;
                __mj_CreatedAt?: string;
            }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `LinkedEntityID='${EscapeSQLString(artifactsEntityId)}' AND LinkedRecordID='${EscapeSQLString(cleanId)}' AND AnchorType='DocBlock'`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: MAX_HYDRATED_THREADS,
                    ResultType: 'simple',
                },
                user,
            );
            if (this.isDestroyed || seq !== this.loadSequence || !convRes.Success) return;
            const rawRows = convRes.Results ?? [];
            if (rawRows.length === 0) {
                this.Threads = [];
                this.ThreadAnchorMetadata = {};
                this.cdr.markForCheck();
                return;
            }
            const normalizedRows = rawRows.map((c) => ({
                ...c,
                LinkedEntityID: c.LinkedEntityID ?? artifactsEntityId,
                LinkedRecordID: c.LinkedRecordID ?? cleanId,
                AnchorType: c.AnchorType ?? ('DocBlock' as MJConversationEntity['AnchorType']),
            }));
            const readableRows = await FilterReadableAnchoredConversations(provider, user, normalizedRows);
            if (this.isDestroyed || seq !== this.loadSequence) return;

            const convIds = readableRows.filter((c) => Boolean(c.ID)).map((c) => `'${EscapeSQLString(c.ID)}'`);
            const detailsByConv = new Map<string, Array<{ ID: string; ConversationID: string; User?: string | null; Agent?: string | null; Role: string; Message: string; __mj_CreatedAt?: string }>>();
            if (convIds.length > 0) {
                const detailRes = await rv.RunView<{ ID: string; ConversationID: string; User?: string | null; Agent?: string | null; Role: string; Message: string; __mj_CreatedAt?: string }>(
                    {
                        EntityName: 'MJ: Conversation Details',
                        ExtraFilter: `ConversationID IN (${convIds.join(',')})`,
                        OrderBy: '__mj_CreatedAt ASC',
                        MaxRows: MAX_HYDRATED_THREAD_DETAILS,
                        ResultType: 'simple',
                    },
                    user,
                );
                if (this.isDestroyed || seq !== this.loadSequence) return;
                for (const d of detailRes.Results ?? []) {
                    const list = detailsByConv.get(d.ConversationID) ?? [];
                    list.push(d);
                    detailsByConv.set(d.ConversationID, list);
                }
            }

            const metaById: Record<string, string> = {};
            this.Threads = readableRows.map((c) => {
                if (typeof c.AnchorMetadata === 'string' && c.AnchorMetadata.trim()) {
                    metaById[c.ID] = c.AnchorMetadata;
                }
                const meta = ParseAnchorMetadataRecord(c.AnchorMetadata);
                const label = typeof meta['label'] === 'string' ? meta['label'] : '';
                const quote = typeof meta['quote'] === 'string' ? meta['quote'] : '';
                const rawMode = meta['agentMode'];
                const agentMode: CommentAgentMode = rawMode === 'edit' ? 'edit' : rawMode === 'comment' ? 'comment' : 'suggest';
                const resolved = ReadThreadResolvedState({ IsResolved: Boolean(c.IsResolved), IsArchived: Boolean(c.IsArchived) }, meta);
                return {
                    ConversationID: c.ID,
                    AnchorKey: c.AnchorKey || this.ActiveAnchorKey,
                    AnchorLabel: label || c.Name.replace(/^DiagramComment:\s*/i, '') || 'Diagram Anchor',
                    QuotedText: quote,
                    Status: resolved ? 'Resolved' : 'Open',
                    AgentMode: agentMode,
                    CreatedAt: c.__mj_CreatedAt ?? new Date().toISOString(),
                    Messages: (detailsByConv.get(c.ID) ?? []).map((d) => ({
                        DetailID: d.ID,
                        UserName: d.Role === 'AI' ? (d.Agent?.trim() || 'AI Assistant') : (d.User || 'Reviewer'),
                        Role: (d.Role === 'AI' ? 'Agent' : 'User') as 'User' | 'Agent',
                        Message: d.Message,
                        CreatedAt: d.__mj_CreatedAt ?? new Date().toISOString(),
                        Mentions: ExtractAnchoredCommentMentions(d.Message ?? ''),
                    })),
                };
            });
            this.ThreadAnchorMetadata = metaById;
            this.cdr.markForCheck();
        } catch (err) {
            LogError(err);
        }
    }

    private async dispatchAgentMentions(
        thread: DocumentAnchoredThread,
        body: string,
        mentions: readonly string[],
        artifactId: string,
        provider: IMetadataProvider,
    ): Promise<void> {
        if (!this.collabService || typeof this.collabService.InvokeAgentInCommentThread !== 'function') {
            this.ReviewError = 'Cannot dispatch @Agent mention: collaboration service is unavailable.';
            this.cdr.markForCheck();
            return;
        }
        const handle = mentions[0];
        if (!handle) return;
        const result = await this.collabService.InvokeAgentInCommentThread(
            {
                ConversationID: thread.ConversationID,
                CommentBody: body,
                AgentHandle: handle,
                AgentMode: thread.AgentMode,
                LinkedEntityName: 'MJ: Artifacts',
                LinkedRecordID: artifactId,
                AnchorType: 'DocBlock',
                AnchorKey: thread.AnchorKey,
                QuotedText: thread.QuotedText || thread.AnchorLabel,
            },
            provider,
        );
        if (this.isDestroyed) return;
        if (!result.HandledByServer || !result.Success) {
            this.ReviewError = result.ErrorMessage || `Failed to invoke @${handle} in comment thread.`;
            this.cdr.markForCheck();
            return;
        }
        if (result.SessionID) {
            const prev = this.agentCompletionCleanups.get(thread.ConversationID);
            prev?.();
            const cleanup = SubscribeCommentAgentCompletion({
                SessionID: result.SessionID,
                Provider: provider,
                OnComplete: (completion) => {
                    this.agentCompletionCleanups.delete(thread.ConversationID);
                    if (this.isDestroyed) return;
                    if (!completion.Success && completion.ErrorMessage) {
                        this.ReviewError = completion.ErrorMessage;
                    }
                    void this.hydrateAnchoredThreads(artifactId, this.loadSequence);
                    this.hydrateSuggestionsFromSources(this.artifactVersion);
                    this.cdr.markForCheck();
                },
            });
            this.agentCompletionCleanups.set(thread.ConversationID, cleanup);
        }
    }

    private projectCollaborators(): void {
        const targets = ExtractDiagramPresenceTargets(this.rawCollaborators, {
            ActivePageID: this.ActivePageID ?? undefined,
            ExcludeClientID: this.session?.YDoc?.clientID,
        });
        const resolver = (elementId: string): DiagramPoint | null => this.resolveElementCenter(elementId);
        this.Collaborators = targets.map((target) => {
            const projected = ProjectDiagramPresenceToViewport(target, this.currentViewport, this.currentViewportSize, resolver);
            return {
                ClientID: target.ClientID,
                Name: target.DisplayName,
                Color: target.Color,
                IsAgent: target.IsAgent,
                AgentPhase: target.AgentPhase,
                ActionSummary: target.ActionSummary,
                BadgeLabel: projected.BadgeLabel,
                PageID: target.PageID,
                ElementID: target.ElementID,
                SelectedIDs: target.SelectedIDs,
                Cursor: target.CanvasPoint,
                ViewportPoint: projected.ViewportPoint,
                InViewport: projected.InViewport,
                DragPreview: target.DragPreview,
            };
        });
    }

    private resolveElementCenter(elementId: string): DiagramPoint | null {
        const doc = this.ActiveDocument;
        if (!doc) return null;
        const node = doc.Nodes.find((n) => DiagramIdsEqual(n.ID, elementId));
        if (node) return { X: node.Position.X + node.Size.Width / 2, Y: node.Position.Y + node.Size.Height / 2 };
        const group = doc.Groups.find((g) => DiagramIdsEqual(g.ID, elementId));
        if (group) return { X: group.Position.X + group.Size.Width / 2, Y: group.Position.Y + group.Size.Height / 2 };
        const ann = (doc.Annotations ?? []).find((a) => DiagramIdsEqual(a.ID, elementId));
        if (ann) return { X: ann.Position.X + ann.Size.Width / 2, Y: ann.Position.Y + ann.Size.Height / 2 };
        return null;
    }

    private teardownSession(): void {
        this.clearPresenceTimer();
        for (const sub of this.sessionSubscriptions) sub.unsubscribe();
        this.sessionSubscriptions = [];
        this.sessionController?.Dispose();
        this.sessionController = null;
        if (this.session && !this.session.IsDestroyed) this.session.Destroy();
        this.session = null;
        this.activeSessionArtifactID = null;
        this.CollaborationStatus = 'idle';
        this.LiveSyncUnavailable = false;
        this.activeRemoteCollaboratorCount = 0;
        this.multiUserConflictPauseLatched = false;
        this.isEndpointResolved = false;
        this.hasCompletedLiveSync = false;
        this.hasUnreconciledSoloEdits = false;
        this.soloFallbackBaselineDoc = null;
        this.stalePreSoloRevision = null;
        this.unacknowledgedSoloRevision = null;
        this.awaitingReconnectSyncConfirmation = false;
        this.isEmittingServerSavedVersion = false;
        this.rawCollaborators = [];
        this.Collaborators = [];
    }

    private clearPresenceTimer(): void {
        if (this.presenceDelayTimer) {
            clearTimeout(this.presenceDelayTimer);
            this.presenceDelayTimer = null;
        }
        this.pendingPresenceEvent = null;
    }

    private clearAgentCompletionCleanups(): void {
        for (const cleanup of this.agentCompletionCleanups.values()) cleanup();
        this.agentCompletionCleanups.clear();
    }

    private async loadBrandKitTheme(doc: DiagramDocument, seq: number): Promise<void> {
        const brandKitId = doc.Theme?.BrandKitID?.trim();
        if (!brandKitId) { this.BrandTheme = null; return; }
        try {
            const engine = this.Provider
                ? (BrandKitEngine.GetProviderInstance(this.Provider, BrandKitEngine) as BrandKitEngine)
                : BrandKitEngine.Instance;
            await engine.Config(false, this.ProviderToUse?.CurrentUser, this.ProviderToUse);
            const resolved = await engine.ResolveBrandKit({ brandKitId, brandKitVersionId: doc.Theme?.BrandKitVersionID });
            if (seq !== this.loadSequence || this.isDestroyed) return;
            if (resolved) {
                const derived = DeriveThemeFromBrandKit(resolved);
                this.BrandTheme = {
                    PrimaryColor: derived.PrimaryColor,
                    AccentColor: derived.AccentColor,
                    BackgroundColor: derived.BackgroundColor,
                    SurfaceColor: derived.SurfaceColor,
                    TextColor: derived.TextColor,
                    MutedTextColor: derived.MutedTextColor,
                    HeadingFont: derived.HeadingFont,
                    BodyFont: derived.BodyFont,
                };
            }
        } catch {
            this.BrandTheme = null;
        }
    }

    private async resolveDiagramCards(doc: DiagramDocument): Promise<void> {
        const cardSeq = ++this.cardResolveSequence;
        const versionSeq = this.loadSequence;
        const cards: Array<{ OwnerID: string; Card: NonNullable<DiagramDocument['Nodes'][number]['Card']> }> = [];
        for (const node of doc.Nodes) if (node.Card) cards.push({ OwnerID: node.ID, Card: node.Card });
        for (const note of doc.Annotations ?? []) if (note.Card) cards.push({ OwnerID: note.ID, Card: note.Card });
        if (cards.length === 0 || !this.ProviderToUse || !this.diagramCardService) {
            this.CardDisplays = {};
            this.cdr.markForCheck();
            return;
        }
        const ancestorSet = new Set<string>();
        if (this.artifactVersion?.ArtifactID) ancestorSet.add(this.artifactVersion.ArtifactID);
        const resolved = await this.diagramCardService.ResolveCards(cards, {
            Provider: this.ProviderToUse,
            ContextUser: this.ProviderToUse.CurrentUser,
            PermissionEpoch: `${this.artifactVersion?.ID ?? 'live'}:${this.EffectiveReadOnly ? 'ro' : 'rw'}`,
            SourceVersionID: this.artifactVersion?.ID ?? 'live',
            AncestorArtifactIDs: ancestorSet,
        });
        if (this.isDestroyed || cardSeq !== this.cardResolveSequence || versionSeq !== this.loadSequence) {
            return;
        }
        this.CardDisplays = resolved;
        this.cdr.markForCheck();
    }

    private detectSystemAppearance(): 'light' | 'dark' {
        if (typeof document !== 'undefined' && document.documentElement?.getAttribute('data-theme') === 'dark') {
            return 'dark';
        }
        return 'light';
    }

    private createBlankDiagram(version: MJArtifactVersionEntity): DiagramDocument {
        return {
            SchemaVersion: DIAGRAM_SCHEMA_VERSION,
            ID: version.ArtifactID || 'diagram-1',
            Title: version.Name || 'Untitled Diagram',
            Direction: 'vertical',
            DefaultRouting: 'orthogonal',
            GridSize: 20,
            Pages: [{ ID: 'page-1', Name: 'Page 1', Order: 0 }],
            Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [],
            Edges: [],
        };
    }

    private downloadExportBytes(bytes: Uint8Array, fileName: string, mimeType: string): void {
        if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const url = URL.createObjectURL(new Blob([buffer], { type: mimeType }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }

    // -------------------------------------------------------------------------
    // Editable Custom ERD & Live Data-Bound Diagram Host Operations (#8457)
    // -------------------------------------------------------------------------

    /**
     * Adds selected authorized ERD entities strictly onto an unlocked layer of the active page,
     * scoping deduplication and FK wiring strictly to that page and validating before commit (H2).
     */
    public OnAfterAddSchemaEntities(args: AfterAddSchemaEntitiesEventArgs): void {
        if (this.EffectiveReadOnly || !this.LiveMetadataSnapshot) return;
        this.StatusError = null;

        const activePageId = args.PageID || this.getEffectivePageId();
        const unlockedLayerId = this.resolveUnlockedLayerId(activePageId);
        if (!unlockedLayerId) {
            this.StatusError = 'Cannot add entities: all layers on this page are locked.';
            this.cdr.markForCheck();
            return;
        }

        const pageNodes = this.PersistedDocument.Nodes.filter(
            (n) => Boolean(n.ErdBinding) && IsErdNodeOnPage(n.PageID, activePageId),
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

        this.commitHostDocumentChange(nextDoc, true);
        this.recomputeSchemaDrift();
    }

    /** Executes schema refresh against BaseRevision and registers inverse as an atomic host undo transaction (H4, H6). */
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
        this.pushHostUndoSnapshot(outcome.InverseDocument, this.BaseRevision);
        this.commitHostDocumentChange(outcome.Document, false);
        this.recomputeSchemaDrift();
    }

    /** Handles controlled live-binding insertion operations from `<mj-diagram-studio>` (H12). */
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
            this.commitHostDocumentChange(nextDoc, true);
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
            this.commitHostDocumentChange(nextDoc, true);
            void this.RefreshLiveBindings();
        }
    }

    public OnAfterExportDiagram(args: AfterExportDiagramEventArgs): void {
        this.OnStudioExport({ Format: args.Format, PageID: this.ActivePageID ?? undefined });
    }

    /** Merges ordinary canvas edits onto PersistedDocument without destroying hidden layers or parked annotations (H8). */
    public OnStudioDocumentChanged(editedRenderDoc: DiagramDocument): void {
        if (this.EffectiveReadOnly) return;
        const merged = ApplyRenderCanvasDeltaToPersistedDocument(
            this.PersistedDocument,
            editedRenderDoc,
            this.latestProjectedIdentityByRenderNodeId,
            this.layerVisibility,
        );
        this.commitHostDocumentChange(merged, true);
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
        const prev = this.hostUndoStack.pop()!;
        const currentDoc = CloneDiagramValue(this.PersistedDocument);
        const topIsHost = this.undoHistoryOrder[this.undoHistoryOrder.length - 1] === 'host';
        if (topIsHost) {
            this.undoHistoryOrder.pop();
        } else {
            while (this.undoHistoryOrder.length > 0 && this.undoHistoryOrder[this.undoHistoryOrder.length - 1] !== 'host') {
                this.undoHistoryOrder.pop();
                if (this.localUndoStack.length > 0) {
                    this.localUndoStack.pop();
                }
            }
            if (this.undoHistoryOrder[this.undoHistoryOrder.length - 1] === 'host') {
                this.undoHistoryOrder.pop();
            }
        }
        this.cancelPendingLocalCommit();

        let usedSessionUndo = false;
        const canSyncSession = Boolean(
            this.sessionController &&
                this.session &&
                !this.IsSoloLocalFallback &&
                this.session.CanMutateDocument &&
                (this.session.Transport === 'local-only' || this.canMutateLiveSession()),
        );
        if (prev.SyncedToSession && topIsHost && canSyncSession && !this.hasUnreconciledSoloEdits) {
            if (this.sessionController!.Undo()) {
                usedSessionUndo = true;
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? prev.Document;
                this.CanUndo = this.session!.CanUndo;
                this.CanRedo = this.session!.CanRedo;
            } else {
                this.ActiveDocument = prev.Document;
            }
        } else if (canSyncSession) {
            const baseline = this.hasUnreconciledSoloEdits
                ? (this.soloFallbackBaselineDoc ?? (this.sessionController!.ReadMaterialized()?.Document ?? currentDoc))
                : (this.sessionController!.ReadMaterialized()?.Document ?? currentDoc);
            if (this.sessionController!.CommitGesture(prev.Document, baseline)) {
                if (this.hasUnreconciledSoloEdits) {
                    this.clearSoloReconciliationState();
                }
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? prev.Document;
                this.CanUndo = this.session!.CanUndo;
                this.CanRedo = this.session!.CanRedo;
            } else {
                this.ActiveDocument = prev.Document;
            }
        } else {
            this.ActiveDocument = prev.Document;
            if (this.IsSoloLocalFallback) {
                if (!this.hasUnreconciledSoloEdits) {
                    this.soloFallbackBaselineDoc = currentDoc;
                    this.stalePreSoloRevision = ComputeDiagramRevision(currentDoc);
                }
                this.hasUnreconciledSoloEdits = true;
            }
        }

        this.hostRedoStack.push({ Document: currentDoc, Revision: this.BaseRevision, SyncedToSession: usedSessionUndo });
        this.redoHistoryOrder.push('host');
        this.BaseRevision = prev.Revision;
        this.rebuildRenderProjection();
        const serialized = JSON.stringify(this.PersistedDocument, null, 2);
        this.lastHostCommittedContent = serialized;
        this.lastHostCommittedRevision = this.computeSerializedRevisionSafe(serialized);
        this.localEditSequence++;
        this.lastEmittedCommitSequence = Math.max(this.lastEmittedCommitSequence, this.localEditSequence);
        if (this.IsSoloLocalFallback || this.unacknowledgedSoloRevision !== null) {
            this.unacknowledgedSoloRevision = this.lastHostCommittedRevision;
        }
        this.ContentCommitted.emit(serialized);
        this.recomputeSchemaDrift();
        this.cdr.markForCheck();
    }

    public OnHostRedoRequested(): void {
        if (!this.CanHostRedo) return;
        const nextSnap = this.hostRedoStack.pop()!;
        const currentDoc = CloneDiagramValue(this.PersistedDocument);
        const topIsHost = this.redoHistoryOrder[this.redoHistoryOrder.length - 1] === 'host';
        if (topIsHost) {
            this.redoHistoryOrder.pop();
        } else {
            while (this.redoHistoryOrder.length > 0 && this.redoHistoryOrder[this.redoHistoryOrder.length - 1] !== 'host') {
                this.redoHistoryOrder.pop();
                if (this.localRedoStack.length > 0) {
                    this.localRedoStack.pop();
                }
            }
            if (this.redoHistoryOrder[this.redoHistoryOrder.length - 1] === 'host') {
                this.redoHistoryOrder.pop();
            }
        }
        this.cancelPendingLocalCommit();

        let usedSessionRedo = false;
        const canSyncSession = Boolean(
            this.sessionController &&
                this.session &&
                !this.IsSoloLocalFallback &&
                this.session.CanMutateDocument &&
                (this.session.Transport === 'local-only' || this.canMutateLiveSession()),
        );
        if (nextSnap.SyncedToSession && topIsHost && canSyncSession && !this.hasUnreconciledSoloEdits) {
            if (this.sessionController!.Redo()) {
                usedSessionRedo = true;
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? nextSnap.Document;
                this.CanUndo = this.session!.CanUndo;
                this.CanRedo = this.session!.CanRedo;
            } else {
                this.ActiveDocument = nextSnap.Document;
            }
        } else if (canSyncSession) {
            const baseline = this.hasUnreconciledSoloEdits
                ? (this.soloFallbackBaselineDoc ?? (this.sessionController!.ReadMaterialized()?.Document ?? currentDoc))
                : (this.sessionController!.ReadMaterialized()?.Document ?? currentDoc);
            if (this.sessionController!.CommitGesture(nextSnap.Document, baseline)) {
                if (this.hasUnreconciledSoloEdits) {
                    this.clearSoloReconciliationState();
                }
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? nextSnap.Document;
                this.CanUndo = this.session!.CanUndo;
                this.CanRedo = this.session!.CanRedo;
            } else {
                this.ActiveDocument = nextSnap.Document;
            }
        } else {
            this.ActiveDocument = nextSnap.Document;
            if (this.IsSoloLocalFallback) {
                if (!this.hasUnreconciledSoloEdits) {
                    this.soloFallbackBaselineDoc = currentDoc;
                    this.stalePreSoloRevision = ComputeDiagramRevision(currentDoc);
                }
                this.hasUnreconciledSoloEdits = true;
            }
        }

        this.hostUndoStack.push({ Document: currentDoc, Revision: this.BaseRevision, SyncedToSession: usedSessionRedo });
        this.undoHistoryOrder.push('host');
        this.BaseRevision = nextSnap.Revision;
        this.rebuildRenderProjection();
        const serialized = JSON.stringify(this.PersistedDocument, null, 2);
        this.lastHostCommittedContent = serialized;
        this.lastHostCommittedRevision = this.computeSerializedRevisionSafe(serialized);
        this.localEditSequence++;
        this.lastEmittedCommitSequence = Math.max(this.lastEmittedCommitSequence, this.localEditSequence);
        if (this.IsSoloLocalFallback || this.unacknowledgedSoloRevision !== null) {
            this.unacknowledgedSoloRevision = this.lastHostCommittedRevision;
        }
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
        const bindingKey = scopedIdentity?.BindingKey ?? ExtractBindingKeyFromNode(clicked);
        if (!bindingKey) {
            this.InspectedRecord = null;
            this.cdr.markForCheck();
            return;
        }

        const parsed = ParseBindingKey(bindingKey);
        if (!parsed) return;
        const pageId = scopedIdentity?.PageID ?? clicked.PageID ?? this.getEffectivePageId();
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
        const key = entityInfo
            ? CompositeKey.FromURLSegment(entityInfo, args.RecordID)
            : CompositeKey.FromID(args.RecordID); // first-pk-ok: BindingKey RecordID is single-column by design
        this.OpenEntityRecord.emit({ entityName: args.EntityName, compositeKey: key });
    }

    public OnFrozenModeChanged(frozen: boolean): void {
        if (this.FrozenSnapshotVerified && !frozen) return;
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
            this.driftDismissedSignature = `${this.SchemaDrift.PageID}:${CountErdPageDriftItems(this.SchemaDrift)}`;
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
        const activeLayerId = this.resolveUnlockedLayerId(pageId) ?? this.getEffectiveLayerId();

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

        this.commitHostDocumentChange({ ...this.PersistedDocument, Nodes: nextNodes }, true);

        if (
            this.InspectedRecord &&
            DiagramIdsEqual(this.InspectedRecord.PageID, pageId) &&
            DiagramIdsEqual(this.InspectedRecord.OwnerID, ownerId) &&
            this.InspectedRecord.BindingKey === bindingKey
        ) {
            this.InspectedRecord = { ...this.InspectedRecord, Pinned: nowPinned };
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
            this.commitHostDocumentChange(result.Document, true);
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
        const bindings = CollectDocumentLiveBindings(this.ActiveDocument);
        if (bindings.length === 0) return;

        const seq = this.loadSequence;
        const artifactId = this.artifactVersion?.ArtifactID ?? undefined;
        const defaultPageId = this.getEffectivePageId();
        let anyFlsGuard = false;

        const groupMap = new Map<string, { PageID: string; OwnerID: string; Members: readonly ProjectedMember[] }>();
        const singleMap = new Map<string, ProjectedMember>();

        for (const entry of bindings) {
            const dto = await this.fetchLiveBindingFromServer(entry.Binding, artifactId);
            if (this.isDestroyed || seq !== this.loadSequence) return;
            if (!dto) continue;

            if (dto.FlsGuardActive) anyFlsGuard = true;
            if (entry.Kind === 'group' && entry.Group) {
                const pageId = entry.Group.PageID ?? defaultPageId;
                const scopeKey = BuildLiveScopeKey(pageId, entry.OwnerID);
                groupMap.set(scopeKey, { PageID: pageId, OwnerID: entry.OwnerID, Members: dto.Members });
            } else if (entry.Kind === 'node' && entry.Node && dto.Members[0]) {
                singleMap.set(entry.Node.ID, dto.Members[0]);
            }
        }

        this.latestGroupMembersByScopeKey = groupMap;
        this.latestSingleMembersByNodeId = singleMap;
        this.FlsGuardActive = anyFlsGuard;
        this.LastSyncedLabel = FormatLiveSyncTimeShort(new Date());
        this.rebuildRenderProjection();
    }

    public PersistViewportZoom(zoom: number): void {
        const artifactId = this.artifactVersion?.ArtifactID;
        if (!artifactId) return;
        try {
            UserInfoEngine.Instance.SetSettingDebounced(
                `mj.diagram.viewport.${NormalizeUUID(artifactId)}`,
                JSON.stringify({ Zoom: zoom }),
            );
        } catch {
            // Best-effort preference persistence
        }
    }

    private rebuildRenderProjection(): void {
        if (!this.ActiveDocument) {
            this._renderDocument = null;
            return;
        }
        if (this.FrozenMode) {
            if (!this.FrozenSnapshotVerified) {
                this.renderFrozenScenePreview();
            }
            return;
        }
        const hasLiveOrVisibility =
            this.latestGroupMembersByScopeKey.size > 0 ||
            this.latestSingleMembersByNodeId.size > 0 ||
            CollectDocumentLiveBindings(this.ActiveDocument).length > 0 ||
            !this.layerVisibility.ShowZones ||
            !this.layerVisibility.ShowManualLinks ||
            !this.layerVisibility.ShowAnnotations;
        if (!hasLiveOrVisibility) {
            this._renderDocument = this.ActiveDocument;
            this.ParkedDecorationIDs = [];
            this.LiveRecordCount = 0;
            this.cdr.markForCheck();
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

        const proj = BuildProjectedLiveDiagramDocument(this.ActiveDocument, {
            GroupScopes: groupScopes,
            SingleRecordMembersByNodeId: this.latestSingleMembersByNodeId,
            Visibility: this.layerVisibility,
        });

        for (const [scopeKey, rec] of proj.ReconciliationsByScopeKey.entries()) {
            this.previousFramesByScopeKey.set(scopeKey, rec.Frame);
        }

        this._renderDocument = proj.RenderDocument;
        this.ParkedDecorationIDs = [...proj.ParkedDecorationIDs];
        this.latestProjectedIdentityByRenderNodeId = new Map(proj.ProjectedNodeIdentityByRenderNodeId);
        this.LiveRecordCount = proj.LiveRecordCount;
        this.cdr.markForCheck();
    }

    private renderFrozenScenePreview(): void {
        if (!this.ActiveDocument) return;
        const pageId = this.getEffectivePageId();
        const scene = BuildDiagramScene(this.ActiveDocument, pageId, ResolveDiagramExportTheme('light'), {
            MaskLiveCards: true,
            AnonymizeIds: true,
        });
        const frozenDoc = BuildDiagramDocumentFromFrozenScene(
            scene,
            this.ActiveDocument.Title || this.getDisplayName(),
        );
        this._renderDocument =
            this.ActiveDocument.ShowGrid !== undefined
                ? { ...frozenDoc, ShowGrid: this.ActiveDocument.ShowGrid }
                : frozenDoc;
        this.InspectedRecord = null;
        this.cdr.markForCheck();
    }

    private async loadAuthorizedErdMetadata(): Promise<void> {
        const snapshot = await this.fetchErdMetadataSnapshot();
        if (this.isDestroyed || !snapshot) return;

        this.LiveMetadataSnapshot = snapshot;
        this.AuthorizedSchemas = GroupErdEntitiesBySchema(snapshot.Entities);
        this.recomputeSchemaDrift();
        this.cdr.markForCheck();
    }

    private recomputeSchemaDrift(): void {
        if (!this.LiveMetadataSnapshot || !this.ActiveDocument) {
            this.SchemaDrift = null;
            return;
        }
        const pageId = this.getEffectivePageId();
        const pageDrifts = DiffErdSchemaDrift(this.ActiveDocument, this.LiveMetadataSnapshot);
        const matching = pageDrifts.find((d) => d.PageID === pageId) ?? pageDrifts[0] ?? null;
        const totalChanges = CountErdPageDriftItems(matching);
        const sig = matching ? `${matching.PageID}:${totalChanges}` : null;
        this.SchemaDrift = matching && totalChanges > 0 && sig !== this.driftDismissedSignature ? matching : null;
        this.cdr.markForCheck();
    }

    private async fetchErdMetadataSnapshot(): Promise<ErdMetadataSnapshot | null> {
        const provider = this.ProviderToUse;
        const gqlProvider = AsGraphQLProvider(provider);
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
            return BuildAuthorizedErdSnapshotFromProvider(provider, provider.CurrentUser);
        }
        return null;
    }

    private async fetchLiveBindingFromServer(
        binding: LiveDiagramBinding,
        artifactId: string | undefined,
    ): Promise<ServerLiveResolutionDto | null> {
        const gqlProvider = AsGraphQLProvider(this.ProviderToUse);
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

    private clearSoloReconciliationState(): void {
        this.cancelPendingLocalCommit();
        this.hasUnreconciledSoloEdits = false;
        this.soloFallbackBaselineDoc = null;
        this.stalePreSoloRevision = null;
        this.unacknowledgedSoloRevision = null;
        this.localUndoStack = [];
        this.localRedoStack = [];
        this.hostUndoStack = [];
        this.hostRedoStack = [];
        this.undoHistoryOrder = [];
        this.redoHistoryOrder = [];
    }

    private reconcileSoloEditsIntoLiveSession(): boolean {
        if (
            !this.hasUnreconciledSoloEdits ||
            !this.sessionController ||
            !this.session ||
            this.session.Transport === 'local-only' ||
            this.IsSoloLocalFallback ||
            !this.canMutateLiveSession() ||
            !this.ActiveDocument
        ) {
            return false;
        }
        const effectiveBaseline =
            this.soloFallbackBaselineDoc ?? (this.sessionController.ReadMaterialized()?.Document ?? null);
        const preservedStaleRev = this.stalePreSoloRevision;
        if (!this.sessionController.CommitGesture(this.ActiveDocument, effectiveBaseline)) {
            return false;
        }
        this.clearSoloReconciliationState();
        this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
        this.stalePreSoloRevision = preservedStaleRev;
        this.unacknowledgedSoloRevision = ComputeDiagramRevision(this.ActiveDocument);
        this.rebuildRenderProjection();
        this.CanUndo = this.session.CanUndo;
        this.CanRedo = this.session.CanRedo;
        this.refreshSuggestionsOverlay();
        void this.resolveDiagramCards(this.ActiveDocument);
        return true;
    }

    private recordEditUndoTransition(): void {
        if (this.undoHistoryOrder[this.undoHistoryOrder.length - 1] === 'edit') {
            this.undoHistoryOrder.pop();
        }
        this.redoHistoryOrder.push('edit');
    }

    private recordEditRedoTransition(): void {
        if (this.redoHistoryOrder[this.redoHistoryOrder.length - 1] === 'edit') {
            this.redoHistoryOrder.pop();
        }
        this.undoHistoryOrder.push('edit');
    }

    private pushHostUndoSnapshot(doc: DiagramDocument, revision: string): void {
        this.hostUndoStack.push({ Document: CloneDiagramValue(doc), Revision: revision, SyncedToSession: false });
        if (this.hostUndoStack.length > MAX_HOST_UNDO_HISTORY) {
            this.hostUndoStack.shift();
            const oldestHostIdx = this.undoHistoryOrder.indexOf('host');
            if (oldestHostIdx >= 0) {
                this.undoHistoryOrder.splice(oldestHostIdx, 1);
            }
        }
        this.undoHistoryOrder.push('host');
        this.hostRedoStack = [];
        this.localRedoStack = [];
        this.redoHistoryOrder = [];
    }

    private commitHostDocumentChange(nextDoc: DiagramDocument, recordUndo: boolean): void {
        const prevDoc = this.ActiveDocument;
        if (recordUndo && prevDoc) {
            this.pushHostUndoSnapshot(prevDoc, this.BaseRevision);
        }
        this.cancelPendingLocalCommit();
        this.ActiveDocument = nextDoc;
        this.BaseRevision = `rev-${++this.hostRevisionCounter}`;
        this.rebuildRenderProjection();
        let serialized = JSON.stringify(nextDoc, null, 2);
        this.lastHostCommittedContent = serialized;
        this.lastHostCommittedRevision = this.computeSerializedRevisionSafe(serialized);
        this.localEditSequence++;
        this.lastEmittedCommitSequence = Math.max(this.lastEmittedCommitSequence, this.localEditSequence);

        let syncedToSession = false;
        if (
            this.sessionController &&
            this.session &&
            !this.IsSoloLocalFallback &&
            this.session.CanMutateDocument &&
            (this.session.Transport === 'local-only' || this.canMutateLiveSession())
        ) {
            const baseline = this.hasUnreconciledSoloEdits
                ? (this.soloFallbackBaselineDoc ?? (this.sessionController.ReadMaterialized()?.Document ?? prevDoc))
                : (this.sessionController.ReadMaterialized()?.Document ?? prevDoc);
            if (baseline && this.sessionController.CommitGesture(nextDoc, baseline)) {
                syncedToSession = true;
                if (this.hasUnreconciledSoloEdits) {
                    this.clearSoloReconciliationState();
                }
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? nextDoc;
                this.rebuildRenderProjection();
                serialized = JSON.stringify(this.ActiveDocument, null, 2);
                this.lastHostCommittedContent = serialized;
                this.lastHostCommittedRevision = this.computeSerializedRevisionSafe(serialized);
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
            }
        } else if (this.IsSoloLocalFallback && prevDoc) {
            if (!this.hasUnreconciledSoloEdits) {
                this.soloFallbackBaselineDoc = prevDoc;
                this.stalePreSoloRevision = ComputeDiagramRevision(prevDoc);
            }
            this.hasUnreconciledSoloEdits = true;
            this.unacknowledgedSoloRevision = this.lastHostCommittedRevision;
        }
        if (this.unacknowledgedSoloRevision !== null) {
            this.unacknowledgedSoloRevision = this.lastHostCommittedRevision;
        }

        if (syncedToSession && this.hostUndoStack.length > 0 && this.undoHistoryOrder[this.undoHistoryOrder.length - 1] === 'host') {
            if (this.session?.Transport === 'websocket') {
                // Live WebSocket Yjs UndoManager owns peer-safe undo/redo; do not retain a whole-document snapshot.
                this.hostUndoStack.pop();
                this.undoHistoryOrder[this.undoHistoryOrder.length - 1] = 'edit';
            } else {
                this.hostUndoStack[this.hostUndoStack.length - 1]!.SyncedToSession = true;
            }
        }

        this.ContentCommitted.emit(serialized);
        this.cdr.markForCheck();
    }

    private getEffectivePageId(): string {
        return this.ActivePageID ?? this.ActiveDocument?.Pages?.[0]?.ID ?? 'page_1';
    }

    private getEffectiveLayerId(): string {
        const pageId = this.getEffectivePageId();
        return (
            this.ActiveDocument?.Layers?.find((l) => DiagramIdsEqual(l.PageID, pageId))?.ID ??
            this.ActiveDocument?.Layers?.[0]?.ID ??
            'layer_main'
        );
    }

    private resolveUnlockedLayerId(pageId: string): string | null {
        const pageLayers = (this.ActiveDocument?.Layers ?? []).filter((l) => DiagramIdsEqual(l.PageID, pageId));
        if (pageLayers.length === 0) {
            return this.ActiveDocument?.Layers?.find((l) => !l.Locked)?.ID ?? 'layer_main';
        }
        const unlocked = pageLayers.find((l) => !l.Locked);
        return unlocked ? unlocked.ID : null;
    }
}

/** Tree-shaking prevention loader called from `LoadArtifactsModule()`. */
export function LoadDiagramArtifactViewerComponent(): void {
    void DiagramArtifactViewerComponent;
}
