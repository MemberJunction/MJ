import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    OnDestroy,
    OnInit,
    Type,
    inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { CompositeKey, type DataSnapshot } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    BrandKitEngine,
    MJArtifactVersionEntity,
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
} from '@memberjunction/diagram-core';
import {
    DEFAULT_PNG_EXPORT_SCALE,
    ExportDiagramPng,
    GetRegisteredDiagramLayoutWorkerFactory,
} from '@memberjunction/diagram-core/dom';
import {
    ExportDiagram,
    ExportDiagramToPdf,
    type DiagramFormatId,
} from '@memberjunction/diagram-core/formats';
import {
    CreateDiagramArchiveAdapter,
    DeriveThemeFromBrandKit,
    type DocumentAnchoredThread,
} from '@memberjunction/artifacts-core';
import {
    type DiagramStudioCardDisplay,
    type DiagramStudioCollaborator,
    type DiagramStudioCommentEvent,
    type DiagramStudioExportEvent,
    type DiagramStudioNavigationEvent,
    type DiagramStudioOperationsEvent,
    type DiagramStudioReviewEvent,
    type DiagramStudioSuggestionOverlay,
    type DiagramStudioViewMode,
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
} from '../../services/document-collaboration.service';
import { DiagramSessionController } from '../../services/diagram-session';
import { DiagramCardService } from '../../services/diagram-card.service';
import { DiagramDiffComponent } from '../diagram/diagram-diff.component';
import {
    EncodeDiagramAnchorKey,
    type DiagramCommentSubmitEvent,
    type DiagramSuggestionReviewActionEvent,
    type DiagramThreadResolveEvent,
} from '../diagram/diagram-review.component';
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

/**
 * Viewer plugin for native MJ Diagrams (`DiagramArtifactViewerPlugin`, §2.2, §5.1).
 *
 * Hosts `<mj-diagram-studio>`, `<mj-diagram-review>`, and `<mj-diagram-import>`.
 * - Historical versions (`IsHistoricalVersion === true`) NEVER open a live collaboration session.
 * - Live editable versions bind a `DocumentCollaborationSession` + `DiagramSessionController`.
 * - Resolves published Brand Kits via `BrandKitEngine` scoped to `this.ProviderToUse`.
 * - Zero server dependencies — safe for Angular Bootstrap and BootstrapLite manifests.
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
                            (ImportConfirmed)="OnImportConfirmed($event)"
                            (Cancelled)="ShowImportPanel = false"
                        />
                    </div>
                }

                <mj-diagram-studio
                    [Document]="doc"
                    [ReadOnly]="EffectiveReadOnly"
                    [ViewMode]="StudioViewMode"
                    [Appearance]="Appearance"
                    [BrandTheme]="BrandTheme"
                    [Collaborators]="Collaborators"
                    [Suggestions]="Suggestions"
                    [CardDisplays]="CardDisplays"
                    [ActivePageID]="ActivePageID"
                    [CanUndo]="CanUndo"
                    [CanRedo]="CanRedo"
                    [LayoutWorkerFactory]="WorkerFactory"
                    (OperationsRequested)="OnOperationsRequested($event)"
                    (NavigationRequested)="OnStudioNavigation($event)"
                    (CommentRequested)="OnCommentRequested($event)"
                    (ReviewRequested)="OnStudioReview($event)"
                    (ExportRequested)="OnStudioExport($event)"
                    (ImportRequested)="OnOpenImport()"
                    (UndoRequested)="OnUndo()"
                    (RedoRequested)="OnRedo()"
                    (ActivePageChanged)="ActivePageID = $event"
                    (AppearanceChanged)="OnAppearanceChanged($event)"
                    (ViewModeChanged)="StudioViewMode = $event"
                >
                    <div studioReviewRail>
                        <mj-diagram-review
                            [Suggestions]="Suggestions"
                            [Threads]="Threads"
                            [KnownElementIDs]="KnownElementIDs"
                            [ReadOnly]="EffectiveReadOnly"
                            [CanComment]="!IsHistoricalVersion"
                            [CanResolveThreads]="!EffectiveReadOnly"
                            [ActiveAnchorKey]="ActiveAnchorKey"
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
        :host {
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
            min-height: 400px;
        }
        .mj-dav {
            display: flex;
            flex-direction: column;
            flex: 1;
            min-height: 0;
            position: relative;
            background: var(--mj-bg-page);
            color: var(--mj-text-primary);
        }
        .mj-dav__banner {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 6px 12px;
            background: var(--mj-status-info-bg);
            color: var(--mj-status-info-text);
            border-bottom: 1px solid var(--mj-status-info-border);
            font-size: 12px;
            font-weight: 600;
        }
        .mj-dav__error {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 16px;
            padding: 12px;
            border-radius: 8px;
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border: 1px solid var(--mj-status-error-border);
            font-size: 13px;
        }
        .mj-dav__import-overlay {
            position: absolute;
            top: 12px;
            left: 12px;
            right: 12px;
            z-index: var(--mj-z-drawer);
            max-width: 560px;
            margin: 0 auto;
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
        }
    `],
})
export class DiagramArtifactViewerComponent extends BaseArtifactViewerPluginComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly collabService = inject(DocumentCollaborationService, { optional: true });
    private readonly diagramCardService = inject(DiagramCardService);

    public override navigationRequest = new EventEmitter<NavigationRequest>();
    public override OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();

    public ActiveDocument: DiagramDocument | null = null;
    public LoadError: string | null = null;
    public StudioViewMode: DiagramStudioViewMode = 'edit';
    public Appearance: 'system' | 'light' | 'dark' = 'system';
    public BrandTheme: DiagramBrandThemeInput | null = null;
    public Collaborators: DiagramStudioCollaborator[] = [];
    public Suggestions: DiagramStudioSuggestionOverlay[] = [];
    public Threads: DocumentAnchoredThread[] = [];
    public CardDisplays: Record<string, DiagramStudioCardDisplay> = {};
    public ActivePageID: string | null = null;
    public ActiveAnchorKey = '7:diagram|4:main|6:canvas|3:0,0';
    public ActiveAnchorLabel = 'Canvas';
    public ShowImportPanel = false;
    public CanUndo = false;
    public CanRedo = false;
    public readonly WorkerFactory = GetRegisteredDiagramLayoutWorkerFactory();

    private session: DocumentCollaborationSession | null = null;
    private sessionController: DiagramSessionController | null = null;
    private sessionSubscriptions: Subscription[] = [];
    private activeSessionArtifactID: string | null = null;
    private localUndoStack: DiagramDocument[] = [];
    private localRedoStack: DiagramDocument[] = [];
    private loadSequence = 0;

    public override get hasDisplayContent(): boolean {
        return this.ActiveDocument !== null || this.LoadError !== null;
    }

    public override get SupportsInlineEdit(): boolean {
        return true;
    }

    public override get SupportsVersionDiff(): boolean {
        return true;
    }

    public override GetVersionDiffComponentType(): Type<IArtifactVersionDiffViewer> {
        return DiagramDiffComponent;
    }

    public override GetExportOptions(): ArtifactExportOption[] {
        return [...DIAGRAM_EXPORT_OPTIONS];
    }

    public override async RunExport(key: string): Promise<void> {
        if (!this.ActiveDocument) {
            throw new Error('No diagram document loaded for export.');
        }
        const exported = await this.ExportToFormat(key as DiagramStudioExportEvent['Format']);
        this.downloadExportBytes(exported.Bytes, exported.FileName, exported.MimeType);
    }

    /** Returns a point-in-time {@link DataSnapshot} of the currently rendered Diagram document. */
    public override GetCurrentStateSnapshot(): DataSnapshot | null {
        if (!this.ActiveDocument) return null;
        return CreateJsonSnapshot(
            ExportDiagramToJson(this.ActiveDocument, false),
            this.ActiveDocument.Title || this.getDisplayName(),
        );
    }

    public get EffectiveReadOnly(): boolean {
        return this.IsHistoricalVersion || this.readonly;
    }

    public get CurrentRevisionHash(): string {
        return this.ActiveDocument ? ComputeDiagramRevision(this.ActiveDocument) : '';
    }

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

    public ngOnInit(): void {
        if (this.artifactVersion) {
            void this.loadFromVersion(this.artifactVersion);
        }
    }

    public ngOnDestroy(): void {
        this.teardownSession();
        this.diagramCardService.ClearCacheForProvider(this.ProviderToUse);
    }

    protected override onArtifactVersionChanged(
        _previous: MJArtifactVersionEntity | undefined,
        current: MJArtifactVersionEntity,
    ): void {
        void this.loadFromVersion(current);
    }

    protected override onViewerViewModeChanged(mode: ArtifactViewerViewMode): void {
        if (mode === 'suggest') {
            this.StudioViewMode = 'suggest';
        } else if (mode === 'diff') {
            this.StudioViewMode = 'diff';
        } else {
            this.StudioViewMode = 'edit';
        }
        this.cdr.markForCheck();
    }

    protected override onNavigationAnchorChanged(anchor: ArtifactNavigationAnchor): void {
        if (anchor.ElementID) {
            this.ActiveAnchorLabel = anchor.ElementID;
            this.ActiveAnchorKey = EncodeDiagramAnchorKey({
                Domain: 'diagram',
                PageID: this.ActivePageID || 'page-1',
                ElementKind: 'node',
                ElementID: anchor.ElementID,
            });
            this.cdr.markForCheck();
        }
    }

    /** Executes an export format and returns raw bytes + metadata (testable without triggering DOM download). */
    public async ExportToFormat(
        format: DiagramStudioExportEvent['Format'],
        pageId?: string,
    ): Promise<{ Bytes: Uint8Array; FileName: string; MimeType: string }> {
        const doc = this.ActiveDocument;
        if (!doc) {
            throw new Error('No diagram document loaded for export.');
        }
        const safeStem = (doc.Title || 'mj-diagram').replace(/[^a-zA-Z0-9._-]+/g, '-').toLowerCase();
        const theme = ResolveDiagramExportTheme({
            Appearance: this.Appearance,
            ThemeBinding: doc.Theme,
            BrandTheme: this.BrandTheme ?? undefined,
        });

        if (format === 'png') {
            const targetPage =
                (pageId ? doc.Pages?.find((p) => DiagramIdsEqual(p.ID, pageId)) : undefined) ??
                (this.ActivePageID ? doc.Pages?.find((p) => DiagramIdsEqual(p.ID, this.ActivePageID!)) : undefined) ??
                doc.Pages?.[0];
            const scene = BuildDiagramScene(doc, targetPage?.ID, theme);
            const png = await ExportDiagramPng(scene, { Scale: DEFAULT_PNG_EXPORT_SCALE });
            return { Bytes: png.Bytes, FileName: `${safeStem}@2x.png`, MimeType: png.MimeType };
        }

        if (format === 'pdf') {
            const pdf = ExportDiagramToPdf(doc, { Theme: theme });
            return { Bytes: pdf.Bytes, FileName: `${safeStem}.pdf`, MimeType: 'application/pdf' };
        }

        const archive = CreateDiagramArchiveAdapter();
        const formatId: DiagramFormatId = format;
        const result = ExportDiagram(doc, {
            Format: formatId,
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
        return { Bytes: result.Bytes, FileName: result.FileName, MimeType: result.MimeType };
    }

    public OnOperationsRequested(event: DiagramStudioOperationsEvent): void {
        if (this.EffectiveReadOnly || !this.ActiveDocument) return;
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
        if (!nextDoc) return;

        if (this.sessionController && this.session?.CanMutateDocument) {
            const committed = this.sessionController.CommitGesture(nextDoc, prevDoc);
            if (!committed) return;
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

        this.ContentCommitted.emit(ExportDiagramToJson(this.ActiveDocument, false));
        void this.resolveDiagramCards(this.ActiveDocument);
        this.cdr.markForCheck();
    }

    public OnUndo(): void {
        if (this.EffectiveReadOnly) return;
        if (this.sessionController && this.session?.CanMutateDocument) {
            if (this.sessionController.Undo()) {
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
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
            this.ContentCommitted.emit(ExportDiagramToJson(prev, false));
            this.cdr.markForCheck();
        }
    }

    public OnRedo(): void {
        if (this.EffectiveReadOnly) return;
        if (this.sessionController && this.session?.CanMutateDocument) {
            if (this.sessionController.Redo()) {
                this.ActiveDocument = this.sessionController.ReadMaterialized()?.Document ?? this.ActiveDocument;
                this.CanUndo = this.session.CanUndo;
                this.CanRedo = this.session.CanRedo;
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
            this.ContentCommitted.emit(ExportDiagramToJson(next, false));
            this.cdr.markForCheck();
        }
    }

    public OnStudioNavigation(event: DiagramStudioNavigationEvent): void {
        if (event.Kind === 'page' && event.PageID) {
            this.ActivePageID = event.PageID;
            this.cdr.markForCheck();
            return;
        }
        if (event.Kind === 'artifact' && event.ArtifactID) {
            this.navigationRequest.emit({
                navItemName: 'Library',
                ArtifactID: event.ArtifactID,
                queryParams: { artifactId: event.ArtifactID },
            });
            return;
        }
        if (event.Kind === 'entity' && event.EntityName) {
            const entityInfo = this.ProviderToUse?.EntityByName(event.EntityName);
            if (event.RecordID && entityInfo) {
                this.OpenEntityRecord.emit({
                    entityName: event.EntityName,
                    compositeKey: CompositeKey.FromURLSegment(entityInfo, event.RecordID),
                });
            } else {
                this.navigationRequest.emit({
                    appName: 'Data Explorer',
                    navItemName: 'Entities',
                    queryParams: { entity: event.EntityName },
                });
            }
        }
    }

    public OnCommentRequested(event: DiagramStudioCommentEvent): void {
        this.ActiveAnchorKey = EncodeDiagramAnchorKey({
            Domain: 'diagram',
            PageID: event.PageID || this.ActivePageID || 'page-1',
            ElementKind: event.ElementKind,
            ElementID: event.ElementID,
        });
        this.ActiveAnchorLabel = event.AnchorLabel;
        this.StudioViewMode = 'suggest';
        this.cdr.markForCheck();
    }

    public OnStudioReview(event: DiagramStudioReviewEvent): void {
        this.OnReviewAction({
            SuggestionID: event.SuggestionID,
            Decision: event.Decision,
            ExpectedTargetHash: this.CurrentRevisionHash,
        });
    }

    public OnReviewAction(event: DiagramSuggestionReviewActionEvent): void {
        if (this.EffectiveReadOnly) return;
        this.Suggestions = this.Suggestions.map((s) =>
            s.SuggestionID === event.SuggestionID
                ? { ...s, Status: event.Decision === 'accept' ? 'Accepted' : 'Rejected' }
                : s,
        );
        this.cdr.markForCheck();
    }

    public OnCommentSubmitted(event: DiagramCommentSubmitEvent): void {
        const nowIso = new Date().toISOString();
        const thread: DocumentAnchoredThread = {
            ConversationID: event.ConversationID ?? `local-thread-${Date.now()}`,
            AnchorKey: event.AnchorKey,
            AnchorLabel: event.AnchorLabel,
            QuotedText: event.AnchorLabel,
            Status: 'Open',
            AgentMode: event.AgentMode,
            CreatedAt: nowIso,
            Messages: [
                {
                    DetailID: `detail-${Date.now()}`,
                    UserName: this.ProviderToUse?.CurrentUser?.Name ?? 'Reviewer',
                    Role: 'User',
                    Message: event.Body,
                    CreatedAt: nowIso,
                    Mentions: event.Mentions,
                },
            ],
        };
        this.Threads = [thread, ...this.Threads];
        this.cdr.markForCheck();
    }

    public OnThreadResolveToggled(event: DiagramThreadResolveEvent): void {
        this.Threads = this.Threads.map((t) =>
            t.ConversationID === event.ConversationID
                ? { ...t, Status: event.Resolved ? 'Resolved' : 'Open' }
                : t,
        );
        this.cdr.markForCheck();
    }

    public OnOpenImport(): void {
        if (this.EffectiveReadOnly) return;
        this.ShowImportPanel = true;
        this.cdr.markForCheck();
    }

    public OnImportConfirmed(event: DiagramImportConfirmEvent): void {
        if (this.EffectiveReadOnly || !this.ActiveDocument) return;
        this.ShowImportPanel = false;
        const prevDoc = this.ActiveDocument;
        const nextDoc: DiagramDocument =
            event.Mode === 'replace'
                ? event.Document
                : {
                      ...prevDoc,
                      Pages: [...(prevDoc.Pages ?? []), ...(event.Document.Pages ?? [])],
                      Layers: [...(prevDoc.Layers ?? []), ...(event.Document.Layers ?? [])],
                      Nodes: [...prevDoc.Nodes, ...event.Document.Nodes],
                      Edges: [...prevDoc.Edges, ...event.Document.Edges],
                      Groups: [...prevDoc.Groups, ...event.Document.Groups],
                      Annotations: [...(prevDoc.Annotations ?? []), ...(event.Document.Annotations ?? [])],
                  };

        this.OnOperationsRequested({
            Operations: [],
            ProposedDocument: nextDoc,
            ExpectedRevision: ComputeDiagramRevision(prevDoc),
            Reason: `import-${event.Format}-${event.Mode}`,
        });
    }

    public OnStudioExport(event: DiagramStudioExportEvent): void {
        void this.ExportToFormat(event.Format, event.PageID).then((out) =>
            this.downloadExportBytes(out.Bytes, out.FileName, out.MimeType),
        );
    }

    public OnAppearanceChanged(appearance: 'system' | 'light' | 'dark'): void {
        this.Appearance = appearance;
        this.cdr.markForCheck();
    }

    private async loadFromVersion(version: MJArtifactVersionEntity): Promise<void> {
        const seq = ++this.loadSequence;
        this.LoadError = null;
        this.ShowImportPanel = false;

        try {
            const raw = this.getContent().trim();
            const parsed = raw ? ImportDiagramFromJson(raw) : this.createBlankDiagram(version);
            if (seq !== this.loadSequence) return;

            this.ActiveDocument = parsed;
            this.ActivePageID = parsed.Pages?.[0]?.ID ?? null;
            this.Appearance = parsed.Theme?.Appearance ?? 'system';

            // Historical versions MUST NEVER join a live collaboration session (§5.1).
            if (this.IsHistoricalVersion) {
                this.teardownSession();
            } else {
                this.bindLiveCollaborationSession(version, parsed);
            }

            await Promise.all([
                this.loadBrandKitTheme(parsed, seq),
                this.resolveDiagramCards(parsed),
            ]);
            if (seq === this.loadSequence) {
                this.cdr.markForCheck();
            }
        } catch (err) {
            if (seq !== this.loadSequence) return;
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
        if (this.activeSessionArtifactID === artifactId && this.session && !this.session.IsDestroyed) {
            this.session.SetCanEdit(!this.EffectiveReadOnly);
            return;
        }
        this.teardownSession();

        const serialized = ExportDiagramToJson(parsed, false);
        const currentUser = this.ProviderToUse?.CurrentUser;
        const session = this.collabService.CreateSession(
            artifactId,
            serialized,
            {
                id: currentUser?.ID ?? 'local-user',
                name: currentUser?.Name ?? 'User',
                email: currentUser?.Email,
            },
            !this.EffectiveReadOnly,
            false,
            'diagram',
        );
        this.session = session;
        this.activeSessionArtifactID = artifactId;
        this.sessionController = new DiagramSessionController(session);

        this.sessionSubscriptions.push(
            session.ContentChanged$.subscribe((content: string) => {
                if (!content) return;
                try {
                    this.ActiveDocument = ImportDiagramFromJson(content);
                    this.CanUndo = session.CanUndo;
                    this.CanRedo = session.CanRedo;
                    this.cdr.markForCheck();
                } catch {
                    // Ignore transiently unparseable snapshots
                }
            }),
            session.CollaboratorsChanged$.subscribe((collabs) => {
                this.Collaborators = collabs.map((c) => ({
                    ClientID: c.ClientID,
                    Name: c.IsAgent ? (c.AgentName || c.Name) : c.Name,
                    Color: c.Color,
                    IsAgent: c.IsAgent,
                    AgentPhase: c.AgentPhase,
                    ActionSummary: c.ActionSummary,
                    PageID: c.DiagramPreview?.PageID ?? c.AgentLocation?.PageID,
                    ElementID: c.AgentLocation?.ElementID ?? c.DiagramPreview?.SelectedIDs?.[0],
                    Cursor: c.DiagramPreview?.Cursor,
                }));
                this.cdr.markForCheck();
            }),
            session.CanUndo$.subscribe((canUndo: boolean) => {
                this.CanUndo = canUndo;
                this.cdr.markForCheck();
            }),
            session.CanRedo$.subscribe((canRedo: boolean) => {
                this.CanRedo = canRedo;
                this.cdr.markForCheck();
            }),
        );
    }

    private teardownSession(): void {
        for (const sub of this.sessionSubscriptions) {
            sub.unsubscribe();
        }
        this.sessionSubscriptions = [];
        this.sessionController?.Dispose();
        this.sessionController = null;
        if (this.session && !this.session.IsDestroyed) {
            this.session.Destroy();
        }
        this.session = null;
        this.activeSessionArtifactID = null;
        this.Collaborators = [];
    }

    private async loadBrandKitTheme(doc: DiagramDocument, seq: number): Promise<void> {
        const brandKitId = doc.Theme?.BrandKitID?.trim();
        if (!brandKitId) {
            this.BrandTheme = null;
            return;
        }
        try {
            const engine = this.Provider
                ? (BrandKitEngine.GetProviderInstance(this.Provider, BrandKitEngine) as BrandKitEngine)
                : BrandKitEngine.Instance;
            await engine.Config(false, this.ProviderToUse?.CurrentUser, this.ProviderToUse);
            const resolved = await engine.ResolveBrandKit({
                brandKitId,
                brandKitVersionId: doc.Theme?.BrandKitVersionID,
            });
            if (seq !== this.loadSequence) return;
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
        const cards: Array<{ OwnerID: string; Card: NonNullable<DiagramDocument['Nodes'][number]['Card']> }> = [];
        for (const node of doc.Nodes) {
            if (node.Card) cards.push({ OwnerID: node.ID, Card: node.Card });
        }
        for (const note of doc.Annotations ?? []) {
            if (note.Card) cards.push({ OwnerID: note.ID, Card: note.Card });
        }
        if (cards.length === 0 || !this.ProviderToUse) {
            this.CardDisplays = {};
            return;
        }
        const ancestorSet = new Set<string>();
        if (this.artifactVersion?.ArtifactID) {
            ancestorSet.add(this.artifactVersion.ArtifactID);
        }
        this.CardDisplays = await this.diagramCardService.ResolveCards(cards, {
            Provider: this.ProviderToUse,
            ContextUser: this.ProviderToUse.CurrentUser,
            PermissionEpoch: `${this.artifactVersion?.ID ?? 'live'}:${this.EffectiveReadOnly ? 'ro' : 'rw'}`,
            SourceVersionID: this.artifactVersion?.ID ?? 'live',
            AncestorArtifactIDs: ancestorSet,
        });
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
        if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
            return;
        }
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const blob = new Blob([buffer], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
    }
}

/** Tree-shaking prevention loader called from `LoadArtifactsModule()`. */
export function LoadDiagramArtifactViewerComponent(): void {
    // References DiagramArtifactViewerComponent so @RegisterClass executes in production bundles.
    void DiagramArtifactViewerComponent;
}
