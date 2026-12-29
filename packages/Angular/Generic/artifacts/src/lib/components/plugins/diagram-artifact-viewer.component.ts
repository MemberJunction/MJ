import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    OnInit,
    Output,
    Type,
    inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { CompositeKey, LogError, RunView, type DataSnapshot, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BrandKitEngine,
    FilterReadableAnchoredConversations,
    MJArtifactVersionEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
} from '@memberjunction/core-entities';
import { CreateJsonSnapshot } from '../../snapshot-helpers';
import {
    BuildDiagramScene,
    ComputeDiagramOperationCandidate,
    ComputeDiagramRevision,
    DIAGRAM_SCHEMA_VERSION,
    DiagramIdsEqual,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    ResolveDiagramExportTheme,
    type DiagramBrandThemeInput,
    type DiagramDocument,
    type DiagramPoint,
    type DiagramViewport,
} from '@memberjunction/diagram-core';
import {
    DEFAULT_PNG_EXPORT_SCALE,
    ExportDiagramPng,
    GetRegisteredDiagramLayoutWorkerFactory,
} from '@memberjunction/diagram-core/dom';
import { ExportDiagram, ExportDiagramToPdf, type DiagramFormatDiagnostic, type DiagramFormatId } from '@memberjunction/diagram-core/formats';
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
    type DiagramStudioCardDisplay,
    type DiagramStudioCollaborator,
    type DiagramStudioCommentEvent,
    type DiagramStudioExportEvent,
    type DiagramStudioNavigationEvent,
    type DiagramStudioOperationsEvent,
    type DiagramStudioPresenceEvent,
    type DiagramStudioReviewEvent,
    type DiagramStudioSuggestionOverlay,
    type DiagramStudioViewMode,
    type DiagramStudioViewportEvent,
} from '@memberjunction/ng-diagram-studio';
import {
    ArtifactExportOption,
    ArtifactNavigationAnchor,
    ArtifactViewerViewMode,
    BaseArtifactViewerPluginComponent,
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
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-dav" data-testid="diagram-artifact-viewer">
            @if (IsHistoricalVersion) {
                <div class="mj-dav__banner" data-testid="diagram-historical-banner">
                    <i class="fa-solid fa-clock-rotate-left"></i>
                    <span>Viewing historical version v{{ artifactVersion.VersionNumber }} (read-only)</span>
                </div>
            } @else if (LiveSyncStatusBanner; as syncMsg) {
                <div
                    class="mj-dav__banner"
                    [class.mj-dav__banner--warning]="AccessRevoked || LiveSyncUnavailable"
                    role="status"
                    data-testid="diagram-collab-status-banner"
                >
                    <i class="fa-solid" [class.fa-lock]="AccessRevoked" [class.fa-triangle-exclamation]="LiveSyncUnavailable && !AccessRevoked" [class.fa-rotate]="!AccessRevoked && !LiveSyncUnavailable"></i>
                    <span>{{ syncMsg }}</span>
                </div>
            }

            @if (ExportError) {
                <div class="mj-dav__banner mj-dav__banner--error" role="alert" data-testid="diagram-export-error-banner">
                    <i class="fa-solid fa-circle-exclamation"></i>
                    <span class="mj-dav__banner-text">{{ ExportError }}</span>
                    <button type="button" class="mj-dav__banner-dismiss" aria-label="Dismiss export error" data-testid="diagram-export-error-dismiss" (click)="OnDismissExportDiagnostics()">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
            } @else if (ExportDiagnostics.length > 0) {
                <div class="mj-dav__banner mj-dav__banner--warning" role="status" data-testid="diagram-export-diagnostics-banner">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <ul class="mj-dav__diag-list">
                        @for (diag of ExportDiagnostics; track diag.Code + ':' + diag.Message) {
                            <li [attr.data-diagnostic-code]="diag.Code" [attr.data-diagnostic-severity]="diag.Severity">
                                <strong>{{ diag.Severity === 'loss' ? 'Fidelity loss' : 'Warning' }} ({{ diag.Code }}):</strong>
                                {{ diag.Message }}
                            </li>
                        }
                    </ul>
                    <button type="button" class="mj-dav__banner-dismiss" aria-label="Dismiss export notices" data-testid="diagram-export-diagnostics-dismiss" (click)="OnDismissExportDiagnostics()">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
            }

            @if (LoadError) {
                <div class="mj-dav__error" role="alert" data-testid="diagram-load-error">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>{{ LoadError }}</span>
                </div>
            } @else if (ActiveDocument; as doc) {
                @if (ShowImportPanel) {
                    <div class="mj-dav__import-overlay" data-testid="diagram-import-modal">
                        <mj-diagram-import
                            [ReadOnly]="EffectiveReadOnly"
                            [ExternalError]="ImportError"
                            (ImportConfirmed)="OnImportConfirmed($event)"
                            (Cancelled)="ShowImportPanel = false; ImportError = null"
                        />
                    </div>
                }

                <mj-diagram-studio
                    [Document]="doc"
                    [ReadOnly]="EffectiveReadOnly"
                    [CanSuggest]="CanProposeSuggestions"
                    [ViewMode]="StudioViewMode"
                    [Appearance]="Appearance"
                    [BrandTheme]="BrandTheme"
                    [Collaborators]="Collaborators"
                    [Suggestions]="Suggestions"
                    [CardDisplays]="CardDisplays"
                    [ActivePageID]="ActivePageID"
                    [CanUndo]="CanUndo"
                    [CanRedo]="CanRedo"
                    [ShowShareAction]="EffectiveShowShareAction"
                    [LayoutWorkerFactory]="WorkerFactory"
                    (OperationsRequested)="OnOperationsRequested($event)"
                    (NavigationRequested)="OnStudioNavigation($event)"
                    (CommentRequested)="OnCommentRequested($event)"
                    (ReviewRequested)="OnStudioReview($event)"
                    (ExportRequested)="OnStudioExport($event)"
                    (ImportRequested)="OnOpenImport()"
                    (ShareRequested)="OnShareRequested()"
                    (UndoRequested)="OnUndo()"
                    (RedoRequested)="OnRedo()"
                    (ActivePageChanged)="OnActivePageChanged($event)"
                    (AppearanceChanged)="OnAppearanceChanged($event)"
                    (ViewModeChanged)="StudioViewMode = $event"
                    (PresenceActivity)="OnStudioPresenceActivity($event)"
                    (ViewportChanged)="OnStudioViewportChanged($event)"
                >
                    <div studioReviewRail>
                        <mj-diagram-review
                            [Suggestions]="Suggestions"
                            [Threads]="Threads"
                            [KnownElementIDs]="KnownElementIDs"
                            [ThreadAnchorMetadata]="ThreadAnchorMetadata"
                            [ErrorMessage]="ReviewError"
                            [ReadOnly]="EffectiveReadOnly"
                            [CanComment]="!IsHistoricalVersion"
                            [CanResolveThreads]="!EffectiveReadOnly"
                            [ActiveAnchorKey]="ActiveAnchorKey"
                            [ActiveAnchorMetadata]="ActiveAnchorMetadata"
                            [ActiveAnchorLabel]="ActiveAnchorLabel"
                            [CurrentTargetHash]="CurrentRevisionHash"
                            (ReviewAction)="OnReviewAction($event)"
                            (CommentSubmitted)="OnCommentSubmitted($event)"
                            (ThreadResolveToggled)="OnThreadResolveToggled($event)"
                        />
                    </div>
                </mj-diagram-studio>
            }
        </div>
    `,
    styles: [`
        :host { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 400px; }
        .mj-dav { display: flex; flex-direction: column; flex: 1; height: 100%; min-height: 0; position: relative; background: var(--mj-bg-page); color: var(--mj-text-primary); }
        .mj-dav > mj-diagram-studio { flex: 1 1 0%; min-height: 0; }
        .mj-dav__banner { display: flex; align-items: center; gap: 8px; padding: 6px 12px; background: var(--mj-status-info-bg); color: var(--mj-status-info-text); border-bottom: 1px solid var(--mj-status-info-border); font-size: 12px; font-weight: 600; }
        .mj-dav__banner--warning { background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); border-bottom-color: var(--mj-status-warning-border); }
        .mj-dav__banner--error { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); border-bottom-color: var(--mj-status-error-border); }
        .mj-dav__banner-text { flex: 1; }
        .mj-dav__diag-list { flex: 1; margin: 0; padding-left: 18px; font-weight: 500; }
        .mj-dav__banner-dismiss { background: transparent; border: none; color: inherit; cursor: pointer; padding: 2px 6px; font-size: 12px; }
        .mj-dav__error { display: flex; align-items: center; gap: 8px; margin: 16px; padding: 12px; border-radius: 8px; background: var(--mj-status-error-bg); color: var(--mj-status-error-text); border: 1px solid var(--mj-status-error-border); font-size: 13px; }
        .mj-dav__import-overlay { position: absolute; top: 12px; left: 12px; right: 12px; z-index: var(--mj-z-drawer); max-width: 560px; margin: 0 auto; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22); }
    `],
})
export class DiagramArtifactViewerComponent extends BaseArtifactViewerPluginComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly collabService = inject(DocumentCollaborationService, { optional: true });
    private readonly diagramCardService = inject(DiagramCardService);

    @Input()
    public override get artifactVersion(): MJArtifactVersionEntity {
        return super.artifactVersion;
    }
    public override set artifactVersion(value: MJArtifactVersionEntity) {
        const prev = super.artifactVersion;
        const prevId = prev?.ArtifactID?.trim() || this.loadedArtifactID;
        const nextId = value?.ArtifactID?.trim() || null;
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

    public ActiveDocument: DiagramDocument | null = null;
    public LoadError: string | null = null;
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
        return Boolean(
            this.session &&
            this.session.Transport !== 'local-only' &&
            this.session.HasCompletedInitialSync === false,
        );
    }

    public get LiveSyncStatusBanner(): string | null {
        if (this.AccessRevoked || this.CollaborationStatus === 'revoked') {
            return 'Access revoked — this diagram is now read-only.';
        }
        if (this.LiveSyncUnavailable) {
            return 'Live collaboration sync is unavailable — editing is paused until reconnected.';
        }
        if (this.IsWaitingForInitialSync) {
            return 'Syncing live diagram room — editing unlocks once initial sync completes.';
        }
        if (this.session && this.session.Transport !== 'local-only' && !this.session.CanMutateDocument) {
            return 'Live collaboration session is read-only.';
        }
        return null;
    }

    public get EffectiveReadOnly(): boolean {
        if (this.IsHistoricalVersion || this.readonly || this.AccessRevoked || this.LiveSyncUnavailable) {
            return true;
        }
        if (this.session && this.session.Transport !== 'local-only') {
            if (this.session.HasCompletedInitialSync === false || !this.session.CanMutateDocument) {
                return true;
            }
        }
        return false;
    }
    public get CanProposeSuggestions(): boolean {
        return (
            !this.IsHistoricalVersion &&
            !this.AccessRevoked &&
            !this.LiveSyncUnavailable &&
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
        const exported = await this.ExportToFormat(key as DiagramStudioExportEvent['Format']);
        this.downloadExportBytes(exported.Bytes, exported.FileName, exported.MimeType);
    }

    public override GetCurrentStateSnapshot(): DataSnapshot | null {
        if (!this.ActiveDocument) return null;
        return CreateJsonSnapshot(ExportDiagramToJson(this.ActiveDocument, false), this.ActiveDocument.Title || this.getDisplayName());
    }

    public ngOnInit(): void {
        this.isInitialized = true;
        if (this.artifactVersion) void this.loadFromVersion(this.artifactVersion);
    }

    public ngOnDestroy(): void {
        this.FlushPendingLocalCommit();
        this.isDestroyed = true;
        this.cancelPendingLocalCommit();
        this.clearAgentCompletionCleanups();
        this.clearPresenceTimer();
        this.teardownSession();
        this.diagramCardService.ClearCacheForProvider(this.ProviderToUse);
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
        const effectiveMode = event.ViewMode ?? this.StudioViewMode;
        if (effectiveMode === 'clean-preview' || effectiveMode === 'diff') return false;
        if (effectiveMode === 'suggest') {
            if (!this.CanProposeSuggestions) {
                return false;
            }
        } else if (this.EffectiveReadOnly) {
            return false;
        }

        const prevDoc = this.ActiveDocument;
        const nextDoc =
            event.ProposedDocument ??
            (() => {
                const candidate = ComputeDiagramOperationCandidate(prevDoc, event.Operations, {
                    ExpectedRevision: event.ExpectedRevision,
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
        if (this.session && this.session.Transport !== 'local-only') {
            if (!this.canMutateLiveSession()) return;
            if (this.sessionController!.Undo()) {
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
            }
            return;
        }
        if (this.sessionController && this.session?.CanMutateDocument) {
            if (this.sessionController.Undo()) {
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.localEditSequence++;
                if (this.ActiveDocument) {
                    this.scheduleLocalCommit(ExportDiagramToJson(this.ActiveDocument, false), this.localEditSequence);
                }
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
            }
            return;
        }
        const prev = this.localUndoStack.pop();
        if (prev && this.ActiveDocument) {
            this.localRedoStack.push(this.ActiveDocument);
            this.ActiveDocument = prev;
            this.CanUndo = this.localUndoStack.length > 0;
            this.CanRedo = this.localRedoStack.length > 0;
            this.localEditSequence++;
            this.refreshSuggestionsOverlay();
            this.scheduleLocalCommit(ExportDiagramToJson(prev, false), this.localEditSequence);
            this.cdr.markForCheck();
        }
    }

    public OnRedo(): void {
        if (this.EffectiveReadOnly || this.StudioViewMode !== 'edit') return;
        if (this.session && this.session.Transport !== 'local-only') {
            if (!this.canMutateLiveSession()) return;
            if (this.sessionController!.Redo()) {
                this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
            }
            return;
        }
        if (this.sessionController && this.session?.CanMutateDocument) {
            if (this.sessionController.Redo()) {
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
                this.localEditSequence++;
                if (this.ActiveDocument) {
                    this.scheduleLocalCommit(ExportDiagramToJson(this.ActiveDocument, false), this.localEditSequence);
                }
                this.refreshSuggestionsOverlay();
                this.cdr.markForCheck();
            }
            return;
        }
        const next = this.localRedoStack.pop();
        if (next && this.ActiveDocument) {
            this.localUndoStack.push(this.ActiveDocument);
            this.ActiveDocument = next;
            this.CanUndo = this.localUndoStack.length > 0;
            this.CanRedo = this.localRedoStack.length > 0;
            this.localEditSequence++;
            this.refreshSuggestionsOverlay();
            this.scheduleLocalCommit(ExportDiagramToJson(next, false), this.localEditSequence);
            this.cdr.markForCheck();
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
        if (!content || this.isDestroyed || this.AccessRevoked || this.LiveSyncUnavailable) return;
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
            this.session.HasCompletedInitialSync !== false &&
            !this.LiveSyncUnavailable &&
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

        // Live WebSocket room: NEVER fall back to local-only edits if syncing, unavailable, or revoked (F-6),
        // and let the room persist working state / versions without emitting ContentCommitted per gesture (F-2).
        if (this.session && this.session.Transport !== 'local-only') {
            if (!this.canMutateLiveSession()) {
                return false;
            }
            const committed = this.sessionController!.CommitGesture(nextDoc, prevDoc);
            if (!committed) return false;
            this.ActiveDocument = this.sessionController!.ReadMaterialized()?.Document ?? nextDoc;
            this.CanUndo = this.session.CanUndo;
            this.CanRedo = this.session.CanRedo;
            this.refreshSuggestionsOverlay();
            void this.resolveDiagramCards(this.ActiveDocument);
            this.cdr.markForCheck();
            return true;
        }

        // Local-only / standalone path: coalesce rapid gestures via debounced serialized save (F-2).
        if (this.sessionController && this.session) {
            if (!this.session.CanMutateDocument) return false;
            const committed = this.sessionController.CommitGesture(nextDoc, prevDoc);
            if (!committed) return false;
            this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? nextDoc;
            this.CanUndo = this.session.CanUndo;
            this.CanRedo = this.session.CanRedo;
        } else {
            this.localUndoStack.push(prevDoc);
            this.localRedoStack = [];
            this.ActiveDocument = nextDoc;
            this.CanUndo = this.localUndoStack.length > 0;
            this.CanRedo = false;
        }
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
        this.ReviewError = null;
        this.ImportError = null;

        try {
            const raw = this.getContent().trim();
            const parsed = raw ? ImportDiagramFromJson(raw) : this.createBlankDiagram(version);
            if (seq !== this.loadSequence || this.isDestroyed) return;

            const incomingArtifactId = version.ArtifactID?.trim() || null;
            const isSameArtifact = Boolean(
                incomingArtifactId &&
                this.loadedArtifactID &&
                UUIDsEqual(incomingArtifactId, this.loadedArtifactID),
            );
            const incomingVerNum = typeof version.VersionNumber === 'number' ? version.VersionNumber : 0;

            if (!isSameArtifact || this.IsHistoricalVersion) {
                this.cancelPendingLocalCommit();
                this.ShowImportPanel = false;
                this.ExportDiagnostics = [];
                this.ExportError = null;
                this.localUndoStack = [];
                this.localRedoStack = [];
                this.localEditSequence = 0;
                this.lastEmittedCommitSequence = 0;
                this.appearanceUserSelected = false;
                this.AccessRevoked = false;
                this.LiveSyncUnavailable = false;
                this.loadedArtifactID = incomingArtifactId;
                this.lastSavedVersionNumber = incomingVerNum;
                this.ActiveDocument = parsed;
                this.ActivePageID = parsed.Pages?.[0]?.ID ?? null;
                this.Appearance = parsed.Theme?.Appearance ?? 'system';
            } else {
                // Same artifact refreshed after a save: keep active page, appearance, and newer local/live edits (F-2).
                this.lastSavedVersionNumber = Math.max(this.lastSavedVersionNumber, incomingVerNum);
                const hasActiveLiveRoom = Boolean(
                    this.session &&
                    !this.session.IsDestroyed &&
                    this.session.Transport !== 'local-only' &&
                    UUIDsEqual(this.activeSessionArtifactID, incomingArtifactId),
                );
                const hasNewerLocalEdits =
                    this.pendingLocalCommitContent !== null || this.localEditSequence > this.lastEmittedCommitSequence;
                if (!hasActiveLiveRoom && !hasNewerLocalEdits) {
                    this.ActiveDocument = parsed;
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

            const docForAsync = this.ActiveDocument ?? parsed;
            await Promise.all([
                this.loadBrandKitTheme(docForAsync, seq),
                this.resolveDiagramCards(docForAsync),
                this.hydrateAnchoredThreads(version.ArtifactID, seq),
            ]);
            if (seq === this.loadSequence && !this.isDestroyed) {
                this.cdr.markForCheck();
            }
        } catch (err) {
            if (seq !== this.loadSequence || this.isDestroyed) return;
            this.cancelPendingLocalCommit();
            this.teardownSession();
            this.ActiveDocument = null;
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
            this.session.SetCanEdit(!this.EffectiveReadOnly);
            return;
        }
        this.teardownSession();

        const serialized = ExportDiagramToJson(parsed, false);
        const currentUser = provider?.CurrentUser;
        const session = this.collabService.CreateSession(
            artifactId,
            serialized,
            { id: currentUser?.ID ?? 'local-user', name: currentUser?.Name ?? 'User', email: currentUser?.Email },
            !this.EffectiveReadOnly,
            hasRemoteBackend,
            'diagram',
        );
        this.session = session;
        this.activeSessionArtifactID = artifactId;
        this.sessionController = new DiagramSessionController(session);
        this.LiveSyncUnavailable = Boolean(session.LiveSyncUnavailable);
        this.CollaborationStatus = session.Status ?? (hasRemoteBackend ? 'connecting' : 'local-only');
        this.AccessRevoked = this.CollaborationStatus === 'revoked';

        this.sessionSubscriptions.push(
            session.ContentChanged$.subscribe((content: string) => {
                if (!content || this.isDestroyed) return;
                try {
                    const nextDoc = ImportDiagramFromJson(content);
                    this.ActiveDocument = nextDoc;
                    if (
                        !this.ActivePageID ||
                        !(nextDoc.Pages ?? []).some((p) => DiagramIdsEqual(p.ID, this.ActivePageID!))
                    ) {
                        this.ActivePageID = nextDoc.Pages?.[0]?.ID ?? null;
                    }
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
                    if (status === 'revoked') {
                        this.AccessRevoked = true;
                        this.cancelPendingLocalCommit();
                        this.clearPresenceTimer();
                        this.clearAgentCompletionCleanups();
                        this.ShowImportPanel = false;
                        this.cardResolveSequence++;
                        this.CardDisplays = {};
                        this.diagramCardService.ClearCacheForProvider(this.ProviderToUse);
                        if (this.StudioViewMode === 'edit' || this.StudioViewMode === 'suggest') {
                            this.StudioViewMode = 'clean-preview';
                        }
                    }
                    this.cdr.markForCheck();
                }),
            );
        }
        if (session.VersionSaved$) {
            this.sessionSubscriptions.push(
                session.VersionSaved$.subscribe(({ versionNumber }) => {
                    if (this.isDestroyed || !this.ActiveDocument) return;
                    if (versionNumber > this.lastSavedVersionNumber) {
                        this.lastSavedVersionNumber = versionNumber;
                        this.ContentCommitted.emit(ExportDiagramToJson(this.ActiveDocument, false));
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
            void session.Connect(undefined, provider);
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
        if (cards.length === 0 || !this.ProviderToUse) {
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
}

/** Tree-shaking prevention loader called from `LoadArtifactsModule()`. */
export function LoadDiagramArtifactViewerComponent(): void {
    void DiagramArtifactViewerComponent;
}
