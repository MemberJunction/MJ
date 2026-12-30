import {
    SerializeWorkflowDraftForCollaboration,
    WORKFLOW_TRIGGER_INVOCATION_TYPES,
    type TaskGraphSpec,
} from '@memberjunction/ai-core-plus';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, Output, ViewChild, ViewEncapsulation, inject, type OnDestroy, type OnInit } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type { DocumentCollaborationSession } from '@memberjunction/ng-artifacts';
import {
    AddDecorativeElementToDraft,
    FlowAgentEditorComponent,
    WORKFLOW_DECORATIVE_TINT_TOKENS,
    type FlowRoutingStyle,
    type WorkflowDecorativeStencilKind,
} from '@memberjunction/ng-flow-editor';
import { Subscription } from 'rxjs';
import type {
    WorkflowOpenDraftOutput, WorkflowRebaseDraftInput, WorkflowPublishOutput, WorkflowPreparePublishOutput, WorkflowPreviewOutput, WorkflowPreviewOptions, WorkflowPreviewTrace
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation,
    CanonicalWorkflowJSON,
    ComputeWorkflowDraftDiff,
    MergeWorkflowDrafts,
    ResolveWorkflowVisualKey,
    ValidateWorkflowDraftStructure,
    WithNormalizedWorkflowVisualRoots,
    type WorkflowDraftChange,
    type WorkflowDraftDocument,
    type WorkflowDraftOperation,
    type WorkflowObject,
    type WorkflowVisualAnnotationKind,
    type WorkflowVisualAnnotationRow,
    type WorkflowVisualDirection,
    type WorkflowVisualGroupKind,
    type WorkflowVisualGroupOrientation,
    type WorkflowVisualGroupRow,
    type WorkflowVisualOperation,
} from '@memberjunction/workflow-studio-core';
import {
    ApplyWorkflowVisualOperation,
    ApplyWorkflowVisualOperations,
    ProjectWorkflowToDiagram,
    ResolveWorkflowAnnotationTone,
    ResolveWorkflowDirection,
} from '@memberjunction/workflow-studio-core/diagram';
import {
    MJWorkflowStepInspectorController, MJWorkflowConditionBuilderController,
    type WorkflowStepInspectorOptions, type WorkflowAccountBinding
} from '@memberjunction/workflow-studio-core/dom';
import { ExportDiagram } from '@memberjunction/diagram-core/formats';
import { ExportDiagramPng } from '@memberjunction/diagram-core/dom';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import {
    BuildDiagramScene,
    ResolveDiagramExportTheme,
    type DiagramBadgeTone,
    type DiagramThemeBinding,
} from '@memberjunction/diagram-core';
import { ParseWorkflow, WorkflowStudioSessionService, type StudioVersion } from './workflow-studio-session.service';
import { DescribeChange, PartitionWorkflowDiff, TraceBadges, TriggerLabel } from './workflow-presenter';
import {
    ClampStudioDrawerWidth, LoadWorkflowStudioPrefs, SaveWorkflowStudioPrefs,
    type WorkflowStudioMode, type WorkflowStudioViewPrefs
} from './workflow-studio-prefs.util';
import {
    ComputeWorkflowDraftRevisionHash,
    EvaluateWorkflowSuggestionStaleness,
    MergeWorkflowSuggestions,
    ParseWorkflowVisualSuggestions,
    type WorkflowVisualSuggestionItem,
} from './workflow-visual-suggestions.util';

export type { WorkflowVisualSuggestionItem } from './workflow-visual-suggestions.util';

type Mode = WorkflowStudioMode;
type Panel = 'Inspector' | 'Test Run' | 'Visual Review' | 'Governance' | 'Diagnostics' | 'Raw Draft JSON' | 'Version Diff';
type Edit<T> = T extends WorkflowDraftOperation ? Omit<T, 'ExpectedRevision'> : never;
type VisualEdit<T> = T extends WorkflowVisualOperation ? Omit<T, 'ExpectedRevision'> : never;

/** Supported one-click visual export formats for a Workflow Studio draft (§5.3). */
export type WorkflowExportFormat = 'vsdx' | 'lucid' | 'drawio' | 'mermaid' | 'svg' | 'png';

/** Result emitted when a one-click Workflow export finishes. */
export interface WorkflowExportCompletedEvent {
    Format: WorkflowExportFormat;
    FileName: string;
    MimeType: string;
    ByteLength: number;
    Warnings: readonly string[];
}

export interface WorkflowStudioContext {
    ArtifactID: string;
    AgentID: string | null;
    Mode: Mode;
    VersionID: string;
}
export interface WorkflowOpenInAppEvent {
    ArtifactID: string;
    AgentID: string | null;
}

const VALID_VISUAL_OP_TYPES: ReadonlySet<string> = new Set([
    'set_visual_geometry',
    'set_visual_edge',
    'upsert_visual_group',
    'remove_visual_group',
    'upsert_visual_annotation',
    'remove_visual_annotation',
    'set_visual_direction',
    'layout_workflow',
    'apply_workflow_theme',
]);

@Component({
    standalone: false,
    selector: 'mj-workflow-studio',
    templateUrl: './workflow-studio.component.html',
    styleUrls: ['./workflow-studio.component.css', '../../node_modules/@memberjunction/workflow-studio-core/styles/workflow-studio-widgets.css'],
    encapsulation: ViewEncapsulation.None,
    providers: [WorkflowStudioSessionService]
})
export class WorkflowStudioComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    @Input() public ArtifactID: string | null = null;
    @Input() public AgentID: string | null = null;
    @Input() public DraftDocument: WorkflowDraftDocument | null = null;
    @Input() public ArtifactVersionID: string | null = null;
    @Input() public ShowAgentManagerToggle = true;
    @Input() public AgentManagerOpen = false;
    @Input() public InitialMode: Mode = 'simple';
    @Input() public ReadOnly = false;
    @Input() public StartPreview = false;
    @Input() public EmbeddedArtifact = false;
    @Input() public InitialName = '';
    @Input() public InitialBrief = '';
    @Input() public InitialGraph: TaskGraphSpec | null = null;
    private versionConfiguration: string | null = null;
    @Input()
    public set VersionConfiguration(value: string | null | undefined) {
        const next = value ?? null;
        if (next === this.versionConfiguration) return;
        this.versionConfiguration = next;
        this.hydratePersistedSuggestions();
    }
    public get VersionConfiguration(): string | null {
        return this.versionConfiguration;
    }
    private pendingSuggestionsInput: WorkflowVisualSuggestionItem[] = [];
    @Input()
    public set PendingSuggestions(value: WorkflowVisualSuggestionItem[] | null | undefined) {
        this.pendingSuggestionsInput = Array.isArray(value) ? value : [];
        this.cdr.markForCheck();
    }
    public get PendingSuggestions(): WorkflowVisualSuggestionItem[] {
        return this.pendingSuggestionsInput;
    }

    public readonly InvocationTypes = WORKFLOW_TRIGGER_INVOCATION_TYPES;
    public readonly Entries = Object.entries;
    public readonly DecorativeTintTokens = WORKFLOW_DECORATIVE_TINT_TOKENS;
    public readonly AnnotationTones: readonly DiagramBadgeTone[] = ['neutral', 'brand', 'success', 'warning', 'error', 'info'];
    public readonly ExportFormats: ReadonlyArray<{ Format: WorkflowExportFormat; Label: string; Icon: string }> = [
        { Format: 'vsdx', Label: '.vsdx', Icon: 'fa-solid fa-file-export' },
        { Format: 'lucid', Label: '.lucid', Icon: 'fa-solid fa-file-zipper' },
        { Format: 'drawio', Label: '.drawio', Icon: 'fa-solid fa-diagram-project' },
        { Format: 'mermaid', Label: 'Mermaid', Icon: 'fa-solid fa-code' },
        { Format: 'svg', Label: 'SVG', Icon: 'fa-solid fa-bezier-curve' },
        { Format: 'png', Label: 'PNG', Icon: 'fa-solid fa-image' },
    ];

    public TriggerEditor = false;
    public ExportMenuOpen = false;
    public ThemeMenuOpen = false;
    public LastExportNotice = '';

    @Output() public AskAgentManagerRequested = new EventEmitter<WorkflowStudioContext>();
    @Output() public ConnectAccountRequested = new EventEmitter<WorkflowAccountBinding>();
    @Output() public RunLiveRequested = new EventEmitter<string>();
    @Output() public RecordOpenRequested = new EventEmitter<{ EntityName: string; RecordID: string }>();
    @Output() public OpenInWorkflowsRequested = new EventEmitter<WorkflowOpenInAppEvent>();
    @Output() public DraftPublished = new EventEmitter<WorkflowPublishOutput>();
    @Output() public DraftCloned = new EventEmitter<WorkflowOpenDraftOutput>();
    @Output() public DraftChanged = new EventEmitter<WorkflowDraftDocument>();
    @Output() public DraftSaved = new EventEmitter<WorkflowDraftDocument>();
    @Output() public ContextChanged = new EventEmitter<WorkflowStudioContext>();
    @Output() public CloseRequested = new EventEmitter<void>();
    @Output() public ExportCompleted = new EventEmitter<WorkflowExportCompletedEvent>();
    @Output() public VisualSuggestionReviewed = new EventEmitter<{ SuggestionID: string; Decision: 'accept' | 'reject' }>();

    public readonly Tabs: Panel[] = ['Inspector', 'Visual Review', 'Governance', 'Diagnostics', 'Raw Draft JSON', 'Version Diff'];
    public Panel: Panel = 'Inspector';
    public Mode: Mode = 'simple';
    public ShowControls = false;
    public ShowMinimap: boolean | undefined = undefined;
    public RoutingStyle: FlowRoutingStyle = 'orthogonal';
    public DrawerWidthPct = 38;
    public PreviewInfoOpen = false;
    public SelectedTraceStepID: string | null = null;
    public Document: WorkflowDraftDocument | null = null;
    public Version: StudioVersion | null = null;
    public Dirty = false;
    public Busy = '';
    public Error = '';
    public Conflict: WorkflowDraftDocument | null = null;
    public StepID: string | null = null;
    public PathID: string | null = null;
    public GroupID: string | null = null;
    public AnnotationID: string | null = null;
    public Presence: string | null = null;
    public Badges: Record<string, string> = {};
    public PreviewResult: WorkflowPreviewOutput | null = null;
    public PreviewOpen = false;
    public RebaseConflicts: string[] | null = null;
    public Approval: WorkflowPreparePublishOutput | null = null;
    public readonly TriggerLabel = TriggerLabel;
    public readonly DescribeChange = DescribeChange;
    public readonly Values = Object.values;
    public readonly JSON = JSON;
    public FixtureStep = '';
    public Budget = 0;
    public Payload = '{}';
    public DiscardPrompt = false;
    public ReadOnlyReason = '';
    public CanPreviewReadOnly = false;
    public CanCloneReadOnly = false;

    private readonly session = inject(WorkflowStudioSessionService);
    private readonly cdr = inject(ChangeDetectorRef);
    private room: DocumentCollaborationSession | null = null;
    private readonly subscriptions = new Subscription();
    private saved: WorkflowDraftDocument | null = null;
    // The room can send multiple edits before an artifact version is committed.
    private remoteBase: WorkflowDraftDocument | null = null;
    private initial: WorkflowDraftDocument | null = null;
    private fixtures: Record<string, WorkflowObject> = {};
    private answers: Record<string, WorkflowObject> = {};
    private previewOptions: WorkflowPreviewOptions = {};
    private prompts?: WorkflowStepInspectorOptions['Prompts'];
    private actions?: WorkflowStepInspectorOptions['Actions'];
    private inspector?: MJWorkflowStepInspectorController;
    private builder?: MJWorkflowConditionBuilderController;
    private host?: HTMLElement;
    private selection = 0;
    private destroyed = false;
    private pendingRefresh = false;
    private autoFitTimer: ReturnType<typeof setTimeout> | null = null;
    private loadedPrefs: WorkflowStudioViewPrefs = {};
    private loadedSuggestions: WorkflowVisualSuggestionItem[] = [];
    private currentRevisionHash: string | undefined = undefined;
    private revisionHashToken = 0;
    private readonly fallbackDraftHistoryKey = 'studio:' + crypto.randomUUID();

    @ViewChild(FlowAgentEditorComponent) private flowEditor?: FlowAgentEditorComponent;

    /** Unique session key isolating local undo/redo stacks per artifact/draft (§2.4.2). */
    public get DraftHistoryKey(): string {
        if (this.ArtifactID) return `artifact:${this.ArtifactID.toLowerCase()}`;
        if (this.Document?.Base.AgentID) return `agent:${this.Document.Base.AgentID.toLowerCase()}`;
        return this.fallbackDraftHistoryKey;
    }

    @ViewChild('widget') public set Widget(ref: ElementRef<HTMLElement> | undefined) {
        this.host = ref?.nativeElement;
        this.mount();
    }

    public get Diagnostics() { return this.Document ? ValidateWorkflowDraftStructure(this.Document) : []; }
    public get Diff(): WorkflowDraftChange[] { return this.Document && this.initial ? ComputeWorkflowDraftDiff(this.initial, this.Document) : []; }
    public get PartitionedDiff(): { Executable: WorkflowDraftChange[]; Visual: WorkflowDraftChange[] } {
        return PartitionWorkflowDiff(this.Diff);
    }
    public get SelectedGroup(): WorkflowVisualGroupRow | null {
        return this.GroupID ? (this.Document?.VisualGroupsByID?.[this.GroupID] ?? null) : null;
    }
    public get SelectedAnnotation(): WorkflowVisualAnnotationRow | null {
        return this.AnnotationID ? (this.Document?.VisualAnnotationsByID?.[this.AnnotationID] ?? null) : null;
    }
    public get SelectedAnnotationStepAnchorID(): string {
        const anchor = this.SelectedAnnotation?.Anchor;
        return anchor && anchor.Kind === 'step' ? anchor.ElementID : '';
    }
    public get CurrentDirection(): WorkflowVisualDirection {
        return this.Document ? ResolveWorkflowDirection(this.Document) : 'TB';
    }
    public get CurrentThemeAppearance(): DiagramThemeBinding['Appearance'] {
        return this.Document?.VisualSettings?.Theme?.Appearance ?? 'system';
    }
    public get EffectiveSuggestions(): WorkflowVisualSuggestionItem[] {
        return MergeWorkflowSuggestions(
            this.loadedSuggestions,
            this.pendingSuggestionsInput,
            this.Document,
            this.currentRevisionHash,
        );
    }
    public get PendingVisualSuggestionsCount(): number {
        return this.EffectiveSuggestions.filter((s) => s.Status === 'Pending').length;
    }
    public get IsCleanEmbeddedView(): boolean { return this.EmbeddedArtifact && !this.ShowControls; }
    public get EffectiveShowPalette(): boolean | null { return this.IsCleanEmbeddedView ? false : null; }
    public get EffectiveShowMinimap(): boolean | null {
        if (this.IsCleanEmbeddedView) return false;
        if (this.ShowMinimap !== undefined) return this.ShowMinimap;
        return this.EmbeddedArtifact ? false : null;
    }
    public get ShowDrawer(): boolean {
        return this.PreviewOpen || !!this.StepID || !!this.PathID || !!this.GroupID || !!this.AnnotationID || this.Panel !== 'Inspector';
    }
    public get CanvasAreaSize(): number { return this.ShowDrawer ? Math.max(44, 100 - this.DrawerWidthPct) : 100; }
    public get SimulatedStatusText(): string {
        if (this.PreviewResult?.Status === 'NeedsAIConsent') return 'Simulated · 0 external sends · AI consent needed';
        const cost = this.PreviewResult ? this.PreviewResult.ActualCostUSD.toFixed(2) : '0.00';
        return `Simulated · 0 external sends · $${cost}`;
    }
    public get SelectedTrace(): WorkflowPreviewTrace | null {
        const list = this.PreviewResult?.Trace ?? [];
        if (list.length === 0) return null;
        if (this.SelectedTraceStepID) {
            return list.find(t => t.StepID === this.SelectedTraceStepID) ?? null;
        }
        return list[0];
    }
    public get SelectedTraceNotReached(): boolean {
        return !!this.PreviewResult && !!this.SelectedTraceStepID && !this.SelectedTrace;
    }
    public get RunTargetAgentID(): string | null {
        return this.Version?.AgentID ?? (this.ReadOnly && this.CanPreviewReadOnly ? this.AgentID : null);
    }
    public get CanRun(): boolean { return !!this.RunTargetAgentID && this.RunLiveRequested.observed; }
    public get Context(): WorkflowStudioContext {
        return { ArtifactID: this.ArtifactID ?? '', AgentID: this.Version?.AgentID ?? this.AgentID, Mode: this.Mode, VersionID: this.Version?.VersionID ?? '' };
    }
    public get CanWrite(): boolean { return !this.ReadOnly && !this.Busy && !this.Approval && !this.Conflict; }
    public get CanPreview(): boolean {
        if (this.Busy || this.Approval || this.Conflict || !this.Document) return false;
        if (!this.ReadOnly) return !!this.ArtifactID && !!this.Version;
        return this.CanPreviewReadOnly && (!!this.ArtifactID || !!this.AgentID);
    }

    public ngOnInit(): void {
        this.loadedPrefs = LoadWorkflowStudioPrefs();
        this.Mode = this.InitialMode !== 'simple' ? this.InitialMode : (this.loadedPrefs.Mode ?? this.InitialMode);
        if (this.loadedPrefs.ShowControls !== undefined) this.ShowControls = this.loadedPrefs.ShowControls;
        if (this.loadedPrefs.ShowMinimap !== undefined) this.ShowMinimap = this.loadedPrefs.ShowMinimap;
        if (this.loadedPrefs.RoutingStyle) this.RoutingStyle = this.loadedPrefs.RoutingStyle;
        if (this.loadedPrefs.DrawerWidthPct !== undefined) this.DrawerWidthPct = this.loadedPrefs.DrawerWidthPct;
        this.session.ProviderToUse = this.ProviderToUse;
        void this.open();
    }
    public ngOnDestroy(): void {
        this.destroyed = true;
        if (this.autoFitTimer != null) {
            clearTimeout(this.autoFitTimer);
            this.autoFitTimer = null;
        }
        this.subscriptions.unsubscribe();
        this.room?.Destroy();
        this.unmount();
    }

    private persistViewPrefs(): void {
        const prefs: WorkflowStudioViewPrefs = {
            ...this.loadedPrefs,
            Mode: this.Mode,
            RoutingStyle: this.RoutingStyle,
            DrawerWidthPct: this.DrawerWidthPct,
        };
        if (this.EmbeddedArtifact) prefs.ShowControls = this.ShowControls;
        if (this.ShowMinimap !== undefined) prefs.ShowMinimap = this.ShowMinimap;
        this.loadedPrefs = prefs;
        SaveWorkflowStudioPrefs(prefs);
    }

    private scheduleAutoFit(delayMs = 140): void {
        if (this.destroyed) return;
        if (this.autoFitTimer != null) clearTimeout(this.autoFitTimer);
        this.autoFitTimer = setTimeout(() => {
            this.autoFitTimer = null;
            if (!this.destroyed) this.flowEditor?.ZoomToFit(false);
        }, delayMs);
    }

    public ToggleShowControls(): void {
        this.ShowControls = !this.ShowControls;
        this.persistViewPrefs();
        this.scheduleAutoFit(160);
        this.cdr.markForCheck();
    }

    public OnRoutingStyleChanged(style: FlowRoutingStyle): void {
        if (this.RoutingStyle === style) return;
        this.RoutingStyle = style;
        this.persistViewPrefs();
        this.cdr.markForCheck();
    }

    public OnMinimapChanged(show: boolean): void {
        if (this.ShowMinimap === show) return;
        this.ShowMinimap = show;
        this.persistViewPrefs();
        this.cdr.markForCheck();
    }

    public OnDrawerSplitDragEnd(sizes: readonly (number | '*')[]): void {
        if (!this.ShowDrawer) return;
        const right = sizes[1];
        if (typeof right === 'number' && Number.isFinite(right) && right > 0) {
            this.DrawerWidthPct = ClampStudioDrawerWidth(right);
            this.persistViewPrefs();
            this.cdr.markForCheck();
        }
    }

    public OnResetDrawerSplit(): void {
        this.DrawerWidthPct = 38;
        this.persistViewPrefs();
        this.cdr.markForCheck();
    }

    public TogglePreviewInfo(): void {
        this.PreviewInfoOpen = !this.PreviewInfoOpen;
        this.cdr.markForCheck();
    }

    public async OpenInWorkflows(): Promise<void> {
        if (this.Conflict || this.Busy) return;
        if (this.Dirty && this.CanWrite) {
            await this.work('Saving draft', () => this.flush());
            if (this.Error) return;
        }
        this.OpenInWorkflowsRequested.emit({
            ArtifactID: this.ArtifactID ?? '',
            AgentID: this.Version?.AgentID ?? this.AgentID,
        });
    }

    public SwitchDrawerPanel(panel: Panel): void {
        this.Panel = panel;
        if (panel === 'Inspector') this.mount();
        this.cdr.markForCheck();
    }

    public SelectTraceStep(stepID: string): void {
        this.SelectedTraceStepID = stepID;
        this.StepID = stepID;
        this.PathID = null;
        this.GroupID = null;
        this.AnnotationID = null;
        this.Panel = 'Test Run';
        this.cdr.markForCheck();
    }

    // ── Specialized Workflow Visual Authoring (§5.3) ─────────────────────────

    /** Toggles draft layout direction between TB (vertical default) and LR (horizontal) as one operation. */
    public SetWorkflowDirection(direction: WorkflowVisualDirection, relayout: boolean = true): void {
        if (!this.CanWrite || !this.Document) return;
        this.applyVisual({ Type: 'set_visual_direction', Direction: direction, Relayout: relayout });
    }

    /** Adds a decorative section box, swimlane, sticky note, callout, or floating text label (0 execution impact). */
    public AddVisualElement(kind: WorkflowDecorativeStencilKind): void {
        if (!this.CanWrite || !this.Document) return;
        const previous = this.Document;
        const count =
            Object.keys(previous.VisualGroupsByID ?? {}).length +
            Object.keys(previous.VisualAnnotationsByID ?? {}).length;
        const added = AddDecorativeElementToDraft(previous, kind, { X: 80 + (count % 5) * 32, Y: 64 + (count % 5) * 28 });
        this.replace(added.Draft);
        this.flowEditor?.RecordLocalDraftEdit(previous, added.Draft);
        this.room?.SetContent(SerializeWorkflowDraftForCollaboration(added.Draft));
        if (added.ElementKind === 'group') this.SelectGroup(added.ElementID);
        else this.SelectAnnotation(added.ElementID);
    }

    /** Updates a selected decorative group/swimlane (label, size, position, orientation, tint, collapsed). */
    public UpdateSelectedGroup(patch: Partial<Omit<WorkflowVisualGroupRow, 'ID'>>): void {
        if (!this.CanWrite || !this.Document || !this.GroupID) return;
        const existing = this.Document.VisualGroupsByID?.[this.GroupID];
        if (!existing) return;
        const nextKind: WorkflowVisualGroupKind = patch.Kind ?? existing.Kind;
        const nextOrientation: WorkflowVisualGroupOrientation | undefined = patch.Orientation ?? existing.Orientation;
        const nextLabel = (patch.Label ?? existing.Label).trim() || existing.Label;
        const nextWidth = Math.max(80, Math.round(patch.Size?.Width ?? existing.Size.Width));
        const nextHeight = Math.max(60, Math.round(patch.Size?.Height ?? existing.Size.Height));
        const nextX = Math.round(patch.Position?.X ?? existing.Position.X);
        const nextY = Math.round(patch.Position?.Y ?? existing.Position.Y);
        const nextAccent = patch.AccentToken !== undefined ? patch.AccentToken : existing.AccentToken;
        this.applyVisual({
            Type: 'upsert_visual_group',
            GroupID: this.GroupID,
            Group: {
                Kind: nextKind,
                Label: nextLabel,
                Position: { X: nextX, Y: nextY },
                Size: { Width: nextWidth, Height: nextHeight },
                ...(existing.ParentGroupID !== undefined ? { ParentGroupID: existing.ParentGroupID } : {}),
                ...(nextOrientation ? { Orientation: nextOrientation } : {}),
                ...(nextAccent ? { AccentToken: nextAccent } : {}),
                ...(patch.Collapsed !== undefined
                    ? { Collapsed: patch.Collapsed }
                    : existing.Collapsed !== undefined
                        ? { Collapsed: existing.Collapsed }
                        : {}),
            },
        });
    }

    /** Removes the currently selected decorative group/swimlane without altering executable steps. */
    public RemoveSelectedGroup(): void {
        if (!this.CanWrite || !this.Document || !this.GroupID) return;
        const id = this.GroupID;
        this.applyVisual({ Type: 'remove_visual_group', GroupID: id });
        this.SelectGroup(null);
    }

    /** Updates a selected decorative sticky note, callout, or floating text label. */
    public UpdateSelectedAnnotation(patch: Partial<Omit<WorkflowVisualAnnotationRow, 'ID'>>): void {
        if (!this.CanWrite || !this.Document || !this.AnnotationID) return;
        const existing = this.Document.VisualAnnotationsByID?.[this.AnnotationID];
        if (!existing) return;
        const nextKind: WorkflowVisualAnnotationKind = patch.Kind ?? existing.Kind;
        const nextWidth = Math.max(60, Math.round(patch.Size?.Width ?? existing.Size.Width));
        const nextHeight = Math.max(36, Math.round(patch.Size?.Height ?? existing.Size.Height));
        const nextX = Math.round(patch.Position?.X ?? existing.Position.X);
        const nextY = Math.round(patch.Position?.Y ?? existing.Position.Y);
        const nextAccent = patch.AccentToken !== undefined ? patch.AccentToken : existing.AccentToken;
        const nextTone =
            patch.Tone !== undefined
                ? patch.Tone
                : patch.AccentToken !== undefined
                  ? ResolveWorkflowAnnotationTone(patch.AccentToken, existing.Tone)
                  : existing.Tone;
        const nextAnchor = 'Anchor' in patch ? patch.Anchor : existing.Anchor;
        this.applyVisual({
            Type: 'upsert_visual_annotation',
            AnnotationID: this.AnnotationID,
            Annotation: {
                Kind: nextKind,
                Text: patch.Text ?? existing.Text,
                Position: { X: nextX, Y: nextY },
                Size: { Width: nextWidth, Height: nextHeight },
                ...(nextAnchor ? { Anchor: nextAnchor } : {}),
                ...(nextTone ? { Tone: nextTone } : {}),
                ...(nextAccent ? { AccentToken: nextAccent } : {}),
            },
        });
    }

    /** Sets or clears the structural step anchor on the currently selected decorative annotation. */
    public SetSelectedAnnotationStepAnchor(stepId: string): void {
        if (!this.SelectedAnnotation) return;
        this.UpdateSelectedAnnotation({
            Anchor: stepId ? { Kind: 'step', ElementID: stepId } : undefined,
        });
    }

    /** Removes the currently selected decorative annotation without altering executable steps. */
    public RemoveSelectedAnnotation(): void {
        if (!this.CanWrite || !this.Document || !this.AnnotationID) return;
        const id = this.AnnotationID;
        this.applyVisual({ Type: 'remove_visual_annotation', AnnotationID: id });
        this.SelectAnnotation(null);
    }

    /** Applies a Brand Kit appearance/preset binding to `VisualSettings.Theme` (§5.3). */
    public SetThemeAppearance(appearance: DiagramThemeBinding['Appearance']): void {
        if (!this.CanWrite || !this.Document) return;
        const currentTheme = this.Document.VisualSettings?.Theme;
        this.applyVisual({
            Type: 'apply_workflow_theme',
            Theme: {
                ...(currentTheme ?? {}),
                Appearance: appearance,
            },
        });
        this.ThemeMenuOpen = false;
    }

    /**
     * Reviews a pending visual-only suggestion (Accept validates revision/hash/target staleness without
     * overwriting `ExpectedRevision`, applies via guarded `ApplyWorkflowVisualOperation(s)`, and persists
     * accept/reject through the server `ReviewArtifactSuggestion` mutation when bound to an artifact, F-6).
     */
    public async ReviewVisualSuggestion(suggestionId: string, decision: 'accept' | 'reject'): Promise<void> {
        if (!this.CanWrite || !this.Document) return;
        const item = this.EffectiveSuggestions.find((s) => s.SuggestionID === suggestionId);
        if (!item || item.Status !== 'Pending') return;

        let candidateDraft: WorkflowDraftDocument | null = null;
        if (decision === 'accept') {
            const staleness = EvaluateWorkflowSuggestionStaleness(item, this.Document, this.currentRevisionHash);
            if (staleness.IsStale) {
                this.fail(staleness.Reason ? `This visual suggestion is stale (${staleness.Reason}). Refresh the draft before accepting.` : 'This visual suggestion is stale. Refresh the draft before accepting.');
                return;
            }
            const ops = item.Operations && item.Operations.length > 0 ? item.Operations : [item.Operation];
            for (const op of ops) {
                if (!VALID_VISUAL_OP_TYPES.has(op.Type)) {
                    this.fail('Visual suggestions cannot execute structural workflow operations.');
                    return;
                }
            }
            try {
                // For persisted/room records whose target slice & hash were just verified fresh above,
                // stamp the batch at current revision; for explicit caller operations, preserve their
                // exact ExpectedRevision so stale revisions fail closed instead of bypassing the check (F-6).
                const opsToApply: WorkflowVisualOperation[] =
                    item.Source === 'persisted' || item.Source === 'room'
                        ? ops.map((op) => ({ ...op, ExpectedRevision: this.Document!.Revision }))
                        : ops;
                candidateDraft =
                    opsToApply.length === 1
                        ? ApplyWorkflowVisualOperation(this.Document, opsToApply[0]!)
                        : ApplyWorkflowVisualOperations(this.Document, opsToApply, { AtomicBatch: true });
            } catch (e) {
                this.fail(e instanceof Error ? e : String(e));
                return;
            }
        }

        // Persist accept/reject through the server-authoritative review path when an artifact & session handler exist (F-6).
        let finalStatus: 'Accepted' | 'Rejected' = decision === 'accept' ? 'Accepted' : 'Rejected';
        let persistedOnServer = false;
        if (this.ArtifactID && typeof this.session.ReviewSuggestion === 'function') {
            // Do not send Studio's local non-canonical draft hash or mirror-mutated ProposedContent;
            // let MJServer verify against the stored suggestion's authoritative target hash and derive
            // the visual-only candidate inside the room lock (PR1-M07 C5-2).
            const serverExpectedHash = item.ExpectedRevisionHash ?? item.ExpectedTargetHash;
            const res = await this.session.ReviewSuggestion(this.ArtifactID, suggestionId, decision, {
                ...(serverExpectedHash ? { ExpectedRevisionHash: serverExpectedHash } : {}),
            });
            if (this.destroyed) return;
            if (res.HandledByServer) {
                if (!res.Success) {
                    this.fail(res.ErrorMessage || 'Server rejected visual suggestion review.');
                    return;
                }
                persistedOnServer = true;
                if (res.Status === 'Accepted' || res.Status === 'Rejected') {
                    finalStatus = res.Status;
                }
                this.updateCachedSuggestionConfiguration(suggestionId, finalStatus);
                if (res.VersionSaved && res.VersionID && res.VersionNumber && candidateDraft) {
                    this.Version = {
                        ...(this.Version ?? { Published: false, AgentID: this.AgentID }),
                        Draft: candidateDraft,
                        VersionID: res.VersionID,
                        Number: res.VersionNumber,
                        Configuration: this.Version?.Configuration ?? this.versionConfiguration,
                    };
                    this.saved = candidateDraft;
                    this.remoteBase = candidateDraft;
                }
            }
        }

        if (!persistedOnServer) {
            this.updateCachedSuggestionConfiguration(suggestionId, finalStatus);
        }

        if (decision === 'accept' && candidateDraft) {
            if (persistedOnServer && this.saved === candidateDraft) {
                this.replace(candidateDraft);
                this.flowEditor?.SyncExternalDraft(candidateDraft);
                this.room?.AdoptOutOfBandCommittedContent(SerializeWorkflowDraftForCollaboration(candidateDraft));
                this.DraftSaved.emit(candidateDraft);
            } else {
                this.replace(candidateDraft);
                this.flowEditor?.SyncExternalDraft(candidateDraft);
                this.room?.SetContent(SerializeWorkflowDraftForCollaboration(candidateDraft));
            }
        }

        this.loadedSuggestions = this.loadedSuggestions.map((s) =>
            s.SuggestionID === suggestionId ? { ...s, Status: finalStatus } : s,
        );
        this.pendingSuggestionsInput = this.pendingSuggestionsInput.map((s) =>
            s.SuggestionID === suggestionId ? { ...s, Status: finalStatus } : s,
        );
        this.VisualSuggestionReviewed.emit({ SuggestionID: suggestionId, Decision: decision });
        this.cdr.markForCheck();
    }

    /** Keeps cached `Configuration.suggestions` in sync after accept/reject so later edits never resurrect a reviewed item as Pending. */
    private updateCachedSuggestionConfiguration(suggestionId: string, status: 'Accepted' | 'Rejected'): void {
        const patchConfig = (raw: string | null | undefined): string | null | undefined => {
            if (!raw || !raw.trim().startsWith('{')) return raw;
            const parsed = SafeJSONParse<Record<string, unknown>>(raw);
            if (!parsed || !Array.isArray(parsed['suggestions'])) return raw;
            let changed = false;
            const updated = parsed['suggestions'].map((entry) => {
                if (typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>)['SuggestionID'] === suggestionId) {
                    changed = true;
                    return { ...(entry as Record<string, unknown>), Status: status };
                }
                return entry;
            });
            return changed ? JSON.stringify({ ...parsed, suggestions: updated }) : raw;
        };

        if (this.Version?.Configuration) {
            const next = patchConfig(this.Version.Configuration);
            if (next !== this.Version.Configuration) {
                this.Version = { ...this.Version, Configuration: next };
            }
        }
        if (this.versionConfiguration) {
            const next = patchConfig(this.versionConfiguration);
            if (next !== this.versionConfiguration) {
                this.versionConfiguration = next ?? null;
            }
        }
    }

    private hydratePersistedSuggestions(): void {
        if (!this.Document) {
            this.loadedSuggestions = [];
            return;
        }
        const config = this.Version?.Configuration ?? this.versionConfiguration;
        const roomRaw =
            this.room && typeof this.room.GetSharedSuggestionsRaw === 'function'
                ? this.room.GetSharedSuggestionsRaw()
                : null;
        this.loadedSuggestions = ParseWorkflowVisualSuggestions({
            Draft: this.Document,
            Configuration: config,
            RoomSuggestionsRaw: roomRaw,
        });
        this.cdr.markForCheck();
    }

    private refreshRevisionHash(): void {
        const doc = this.Document;
        const token = ++this.revisionHashToken;
        if (!doc) {
            this.currentRevisionHash = undefined;
            return;
        }
        void ComputeWorkflowDraftRevisionHash(doc).then((hash) => {
            if (this.destroyed || token !== this.revisionHashToken) return;
            this.currentRevisionHash = hash;
            this.cdr.markForCheck();
        });
    }

    /**
     * One-click Workflow visual export (.vsdx, .lucid, .drawio, Mermaid, SVG, PNG).
     * Projects the draft via safe visual projection (`SafeLabelsOnly: true` — freeform visual copy, §2.2, §3.2, §5.3).
     */
    public async ExportWorkflow(format: WorkflowExportFormat): Promise<WorkflowExportCompletedEvent | null> {
        if (!this.Document) return null;
        this.ExportMenuOpen = false;
        this.Error = '';
        this.LastExportNotice = '';

        try {
            const safeDiagram = ProjectWorkflowToDiagram(this.Document, { SafeLabelsOnly: true });
            const baseName = (this.Document.Agent.Name || 'workflow')
                .toLowerCase()
                .replace(/[^a-z0-9_-]+/g, '-')
                .replace(/^-+|-+$/g, '') || 'workflow';

            let bytes: Uint8Array;
            let fileName: string;
            let mimeType: string;
            let warnings: string[] = [];

            if (format === 'png') {
                const appearance = safeDiagram.Theme?.Appearance === 'dark' ? 'dark' : 'light';
                const theme = ResolveDiagramExportTheme({ Appearance: appearance, ThemeBinding: safeDiagram.Theme });
                const scene = BuildDiagramScene(safeDiagram, safeDiagram.Pages?.[0]?.ID ?? 'flow', theme);
                const png = await ExportDiagramPng(scene, { Scale: 2 });
                const buf = await png.Blob.arrayBuffer();
                bytes = new Uint8Array(buf);
                fileName = `${baseName}.png`;
                mimeType = 'image/png';
            } else {
                const exported = ExportDiagram(safeDiagram, {
                    Format: format,
                    Archive: CreateDiagramArchiveAdapter(),
                    FileName: baseName,
                });
                bytes = exported.Bytes;
                fileName = exported.FileName;
                mimeType = exported.MimeType;
                warnings = exported.Warnings.map((w) => w.Message);
            }

            this.triggerBrowserDownload(bytes, fileName, mimeType);
            const result: WorkflowExportCompletedEvent = {
                Format: format,
                FileName: fileName,
                MimeType: mimeType,
                ByteLength: bytes.byteLength,
                Warnings: warnings,
            };
            this.LastExportNotice = `Exported ${fileName} (freeform visual copy)`;
            this.ExportCompleted.emit(result);
            this.cdr.markForCheck();
            return result;
        } catch (error) {
            this.fail(error instanceof Error ? error : String(error));
            return null;
        }
    }

    private triggerBrowserDownload(bytes: Uint8Array, fileName: string, mimeType: string): void {
        if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
            return;
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy.buffer], { type: mimeType });
        const url = URL.createObjectURL(blob);
        try {
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            link.remove();
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    private async open(): Promise<void> {
        await this.work('Opening draft', async () => {
            if (this.DraftDocument) {
                this.initial = this.saved = this.Document = this.DraftDocument;
                this.hydratePersistedSuggestions();
                this.refreshRevisionHash();
                if (!this.ArtifactID || this.ReadOnly) return;
            }
            if (!this.ArtifactID) {
                if (this.ReadOnly) throw new Error('A saved version is required for read-only viewing.');
                const result = await this.session.OpenDraft({ AgentID: this.AgentID ?? undefined, Name: this.InitialName || undefined });
                if (result.ReadOnly || !result.ArtifactID) {
                    this.adoptReadOnlyLive(result);
                    return;
                }
                this.ArtifactID = result.ArtifactID;
            }
            const version = await this.session.Latest(this.ArtifactID);
            if (this.destroyed) return;
            if (this.ArtifactVersionID && !UUIDsEqual(this.ArtifactVersionID, version.VersionID)) {
                this.ReadOnly = true;
                throw new Error('A newer version exists. Open the latest version to edit.');
            }
            const importRun = !!this.InitialGraph && !version.Draft.Revision && !Object.keys(version.Draft.StepsByID).length;
            this.adopt(version, this.ReadOnly || (!importRun && !this.InitialBrief), true);
            this.initial = version.Draft;
            if (!this.ReadOnly) this.join();
            if (importRun && this.InitialGraph && !this.ReadOnly) {
                this.replace(await this.session.ImportRun(this.InitialGraph, version.Draft));
                await this.flush();
            }
            if (this.InitialBrief && !this.ReadOnly) {
                this.apply({ Type: 'set_agent_fields', Changes: { Description: this.InitialBrief } });
                await this.flush();
            }
        });
        if (this.StartPreview && (this.Version || this.CanPreview) && !this.Error) await this.Preview();
        else if (this.EmbeddedArtifact && this.Document && !this.Error) this.scheduleAutoFit(180);
    }

    private adoptReadOnlyLive(result: WorkflowOpenDraftOutput): void {
        this.ReadOnly = true;
        this.ReadOnlyReason = 'View-only access · Clone to make your own editable copy.';
        this.CanPreviewReadOnly = result.CanPreview === true;
        this.CanCloneReadOnly = result.CanClone === true;
        this.Version = null;
        this.Document = this.saved = this.remoteBase = this.initial = result.Draft;
        this.Dirty = false;
        this.Conflict = null;
        this.ContextChanged.emit(this.Context);
    }

    public async CloneToEdit(): Promise<void> {
        if (!this.ReadOnly || !this.CanCloneReadOnly || !this.Document || this.Busy) return;
        const source = structuredClone(this.Document);
        const baseName = source.Agent.Name?.trim() || 'Workflow';
        const cloneName = baseName.endsWith(' (Copy)') ? baseName : `${baseName} (Copy)`;
        await this.work('Cloning workflow', async () => {
            const opened = await this.session.OpenDraft({ Name: cloneName });
            if (opened.ReadOnly || !opened.ArtifactID) {
                throw new Error('Unable to create an editable draft copy.');
            }
            const version = await this.session.Latest(opened.ArtifactID);
            if (this.destroyed) return;
            const cloned = this.buildClonedDraft(source, version.Draft, cloneName);
            const saved = await this.session.Save(opened.ArtifactID, cloned, version.VersionID);
            if (this.destroyed) return;
            this.ReadOnly = false;
            this.ReadOnlyReason = '';
            this.CanPreviewReadOnly = false;
            this.CanCloneReadOnly = false;
            this.AgentID = null;
            this.ArtifactID = opened.ArtifactID;
            this.PreviewResult = null;
            this.PreviewOpen = false;
            this.Badges = {};
            this.adopt(saved);
            this.initial = saved.Draft;
            this.join();
            this.mount();
            this.DraftSaved.emit(saved.Draft);
            this.DraftCloned.emit({
                ...opened,
                ArtifactVersionID: saved.VersionID,
                VersionNumber: saved.Number,
                Draft: saved.Draft,
            });
        });
    }

    private buildClonedDraft(
        source: WorkflowDraftDocument,
        targetBase: WorkflowDraftDocument,
        cloneName: string
    ): WorkflowDraftDocument {
        const stepKeys = new Map(Object.keys(source.StepsByID).map(id => [id, 'new_' + crypto.randomUUID()]));
        const remapStep = (id: string) => stepKeys.get(id) ?? id;
        const stepsByID: WorkflowDraftDocument['StepsByID'] = {};
        for (const [id, step] of Object.entries(source.StepsByID)) {
            const copy = structuredClone(step);
            delete copy.OwnedPromptID;
            stepsByID[remapStep(id)] = copy;
        }
        const pathsByID: WorkflowDraftDocument['PathsByID'] = Object.fromEntries(
            Object.values(source.PathsByID).map(path => [
                'new_' + crypto.randomUUID(),
                {
                    ...structuredClone(path),
                    OriginStepID: remapStep(path.OriginStepID),
                    DestinationStepID: remapStep(path.DestinationStepID),
                    ExclusiveGroup: path.ExclusiveGroup ? remapStep(path.ExclusiveGroup) : path.ExclusiveGroup,
                },
            ])
        );
        const triggersByID: WorkflowDraftDocument['TriggersByID'] = Object.fromEntries(
            Object.values(source.TriggersByID).map(trigger => ['trigger_' + crypto.randomUUID(), structuredClone(trigger)])
        );
        const actionsByID: WorkflowDraftDocument['ActionsByID'] = Object.fromEntries(
            Object.values(source.ActionsByID ?? {}).map(action => ['new_' + crypto.randomUUID(), structuredClone(action)])
        );
        return {
            ...targetBase,
            Revision: targetBase.Revision + 1,
            Agent: {
                ...structuredClone(source.Agent),
                Name: cloneName,
                Status: 'Disabled',
                TypeID: targetBase.Agent.TypeID,
                BaseAgentID: targetBase.Agent.BaseAgentID,
                CategoryID: source.Agent.CategoryID ?? targetBase.Agent.CategoryID,
                ParentID: undefined,
                DriverClass: undefined,
            },
            StepsByID: stepsByID,
            PathsByID: pathsByID,
            ActionsByID: actionsByID,
            TriggersByID: triggersByID,
            Notifications: source.Notifications ? structuredClone(source.Notifications) : null,
            FixtureRefsByStepID: {},
        };
    }

    private join(): void {
        if (!this.ArtifactID || !this.Document) return;
        const room = this.room = this.session.Room(this.ArtifactID, this.Document);
        if (!room) return;
        this.subscriptions.add(room.CollaboratorsChanged$.subscribe(peers => {
            const activeAgent = peers.find(peer =>
                peer.IsAgent &&
                peer.AgentPhase !== 'exit' &&
                (peer.AgentLocation?.Domain === 'workflow' || peer.AgentLocation?.Domain === 'diagram')
            );
            const loc = activeAgent?.AgentLocation;
            this.Presence = loc?.StepID ?? (loc?.ElementID && this.Document?.StepsByID[loc.ElementID] ? loc.ElementID : null);
            this.cdr.markForCheck();
        }));
        this.subscriptions.add(room.RemoteContent$.subscribe(text => {
            if (!text) return;
            try { this.reconcile(ParseWorkflow(text)); } catch (e) { this.fail(e instanceof Error ? e : String(e)); }
        }));
        this.subscriptions.add(room.VersionSaved$.subscribe(() => void this.Refresh()));
        if (room.SuggestionsChanged$) {
            this.subscriptions.add(room.SuggestionsChanged$.subscribe(() => this.hydratePersistedSuggestions()));
        }
        this.subscriptions.add(room.MergeConflict$.subscribe(() => {
            this.flowEditor?.ClearDraftHistory();
            this.fail(new Error('Conflicting edits. Refresh and review before publishing.'));
        }));
        void room.Connect(null, this.ProviderToUse).catch(e => this.fail(e instanceof Error ? e : String(e)));
        this.hydratePersistedSuggestions();
    }

    private adopt(version: StudioVersion, announce = true, clearHistory = false): void {
        this.Version = version;
        if (version.Configuration !== undefined) {
            this.versionConfiguration = version.Configuration ?? null;
        }
        this.Document = this.saved = this.remoteBase = version.Draft;
        this.Dirty = false;
        this.Conflict = null;
        if (clearHistory) {
            this.flowEditor?.SyncExternalDraft(version.Draft);
            this.flowEditor?.ClearDraftHistory();
        }
        this.hydratePersistedSuggestions();
        this.refreshRevisionHash();
        if (announce) this.ContextChanged.emit(this.Context);
    }

    public async Refresh(): Promise<void> {
        if (!this.ArtifactID || this.ReadOnly || this.destroyed) return;
        if (this.Busy) { this.pendingRefresh = true; return; }
        await this.work('Refreshing', async () => {
            const version = await this.session.Latest(this.ArtifactID!);
            if (this.destroyed) return;
            if (!UUIDsEqual(this.Version?.VersionID, version.VersionID)) {
                this.reconcile(version.Draft, version);
            } else if (version.Configuration !== undefined && version.Configuration !== this.Version?.Configuration) {
                if (this.Version) {
                    this.Version = { ...this.Version, Configuration: version.Configuration };
                }
                this.versionConfiguration = version.Configuration ?? null;
                this.hydratePersistedSuggestions();
            }
        });
    }

    private reconcile(remote: WorkflowDraftDocument, version?: StudioVersion): void {
        if (!this.Document || !this.saved || this.destroyed) return;
        const previous = this.remoteBase ?? this.saved;
        if (
            !version &&
            CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(remote)) ===
                CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(previous))
        ) {
            return;
        }
        const merged = this.Conflict ? null : MergeWorkflowDrafts(previous, this.Document, remote);
        this.Approval = null;
        this.remoteBase = remote;
        if (version) {
            this.Version = version;
            if (version.Configuration !== undefined) {
                this.versionConfiguration = version.Configuration ?? null;
            }
            this.saved = remote;
            this.ContextChanged.emit(this.Context);
        }
        if (!merged) {
            this.Conflict = remote;
            this.Error = 'Both authors changed the same fields. Choose which draft to keep.';
            if (version) this.flowEditor?.ClearDraftHistory();
        } else {
            this.replace(merged);
            this.flowEditor?.SyncExternalDraft(merged);
            if (version) this.flowEditor?.ClearDraftHistory();
            this.mount();
        }
        this.hydratePersistedSuggestions();
        this.cdr.markForCheck();
    }

    public Resolve(useRemote: boolean): void {
        if (!this.Conflict || !this.Document) return;
        const chosen = useRemote ? this.Conflict : { ...this.Document, Revision: Math.max(this.Document.Revision, this.Conflict.Revision) + 1 };
        this.Conflict = null;
        this.Error = '';
        this.replace(chosen);
        this.flowEditor?.SyncExternalDraft(chosen);
        this.flowEditor?.ClearDraftHistory();
        this.room?.SetContent(SerializeWorkflowDraftForCollaboration(chosen));
        this.mount();
    }

    private async flush(): Promise<void> {
        if (!this.ArtifactID || !this.Document || !this.Version || this.ReadOnly || this.Conflict) throw new Error('Open an editable workflow version first.');
        if (!this.Dirty) return;
        const draft = this.Document;
        const saved = await this.session.Save(this.ArtifactID, draft, this.Version.VersionID);
        if (this.Document !== draft || this.Conflict || this.destroyed) throw new Error('Draft changed during save. Refresh and review.');
        this.adopt(saved);
        this.room?.AdoptOutOfBandCommittedContent(SerializeWorkflowDraftForCollaboration(saved.Draft));
        this.DraftSaved.emit(saved.Draft);
    }
    public Save(): Promise<void> { return this.work('Saving draft', () => this.flush()); }
    public Ask(): Promise<void> {
        return this.work('Preparing draft', async () => { await this.flush(); this.AskAgentManagerRequested.emit(this.Context); });
    }

    private async work(label: string, fn: () => Promise<void>): Promise<void> {
        if (this.Busy || this.destroyed) return;
        this.Error = '';
        this.Busy = label;
        try { await fn(); } catch (e) { this.fail(e instanceof Error ? e : String(e)); }
        finally {
            this.Busy = '';
            this.cdr.markForCheck();
            if (this.pendingRefresh) { this.pendingRefresh = false; void this.Refresh(); }
        }
    }
    private fail(error: Error | string): void {
        this.Error = error instanceof Error ? error.message : String(error);
        this.cdr.markForCheck();
    }

    public SetMode(mode: Mode): void {
        this.Mode = mode;
        this.Panel = this.PreviewOpen ? 'Test Run' : 'Inspector';
        this.persistViewPrefs();
        this.mount();
        this.ContextChanged.emit(this.Context);
    }
    public get HasEventTrigger(): boolean {
        return Object.values(this.Document?.TriggersByID ?? {}).some(trigger => trigger.Type === 'EntityEvent');
    }
    public AddTrigger(cron: string, entity?: string, invocation?: string): void {
        if (!this.CanWrite || (!cron.trim() && !entity?.trim())) return;
        this.apply({
            Type: 'set_trigger',
            TriggerID: 'trigger_' + crypto.randomUUID(),
            Trigger: entity
                ? { Type: 'EntityEvent', EntityName: entity.trim(), InvocationType: invocation ?? this.InvocationTypes[0] }
                : { Type: 'Schedule', Cron: cron.trim() }
        });
    }
    public RemoveTrigger(TriggerID: string): void { if (this.CanWrite) this.apply({ Type: 'remove_trigger', TriggerID }); }
    public ToggleActive(active: boolean): void {
        if (this.CanWrite) this.apply({ Type: 'set_agent_fields', Changes: { Status: active ? 'Active' : 'Disabled' } });
    }
    public Rename(name: string): void { if (this.CanWrite) this.apply({ Type: 'set_agent_fields', Changes: { Name: name } }); }
    public Change(doc: WorkflowDraftDocument): void {
        if (!this.CanWrite) return;
        this.replace(doc);
        this.room?.SetContent(SerializeWorkflowDraftForCollaboration(doc));
    }
    private replace(doc: WorkflowDraftDocument): void {
        this.Document = doc;
        this.Dirty =
            !this.saved ||
            CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(this.saved)) !==
                CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(doc));
        this.Approval = null;
        this.PreviewResult = null;
        this.Badges = {};
        if (this.StepID && !doc.StepsByID[this.StepID]) this.SelectStep(null);
        if (this.PathID && !doc.PathsByID[this.PathID]) this.SelectPath(null);
        if (this.GroupID && !doc.VisualGroupsByID?.[this.GroupID]) this.SelectGroup(null);
        if (this.AnnotationID && !doc.VisualAnnotationsByID?.[this.AnnotationID]) this.SelectAnnotation(null);
        this.hydratePersistedSuggestions();
        this.refreshRevisionHash();
        this.DraftChanged.emit(doc);
        this.cdr.markForCheck();
    }
    private apply(edit: Edit<WorkflowDraftOperation>): void {
        if (!this.Document || this.ReadOnly || this.Conflict || this.Approval) return;
        const previous = this.Document;
        const next = ApplyWorkflowDraftOperation(previous, { ...edit, ExpectedRevision: previous.Revision });
        if (next === previous) return;
        this.replace(next);
        this.flowEditor?.RecordLocalDraftEdit(previous, next);
        this.room?.SetContent(SerializeWorkflowDraftForCollaboration(next));
    }
    private applyVisual(edit: VisualEdit<WorkflowVisualOperation>): void {
        if (!this.Document || this.ReadOnly || this.Conflict || this.Approval) return;
        const previous = this.Document;
        const next = ApplyWorkflowVisualOperation(previous, { ...edit, ExpectedRevision: previous.Revision } as WorkflowVisualOperation);
        if (next === previous) return;
        this.replace(next);
        this.flowEditor?.RecordLocalDraftEdit(previous, next);
        this.room?.SetContent(SerializeWorkflowDraftForCollaboration(next));
    }

    public SelectStep(id: string | null): void {
        if (id && this.PreviewOpen && this.Panel === 'Test Run') {
            this.SelectTraceStep(id);
            return;
        }
        if (id) {
            this.PathID = null;
            this.GroupID = null;
            this.AnnotationID = null;
            this.Panel = 'Inspector';
        }
        if (this.StepID === id) return;
        this.StepID = id;
        this.room?.SetActiveBlock(id ?? undefined);
        this.mount();
    }
    public SelectPath(id: string | null): void {
        if (id) {
            this.StepID = null;
            this.GroupID = null;
            this.AnnotationID = null;
            this.Panel = 'Inspector';
        }
        if (this.PathID === id) return;
        this.PathID = id;
        this.mount();
    }
    public SelectGroup(id: string | null): void {
        if (id) {
            this.StepID = null;
            this.PathID = null;
            this.AnnotationID = null;
            this.Panel = 'Inspector';
        }
        if (this.GroupID === id) return;
        this.GroupID = id;
        this.unmount();
        this.cdr.markForCheck();
    }
    public SelectAnnotation(id: string | null): void {
        if (id) {
            this.StepID = null;
            this.PathID = null;
            this.GroupID = null;
            this.Panel = 'Inspector';
        }
        if (this.AnnotationID === id) return;
        this.AnnotationID = id;
        this.unmount();
        this.cdr.markForCheck();
    }
    public CloseDrawer(): void {
        const hadPreview = this.PreviewOpen;
        this.PreviewOpen = false;
        this.PreviewInfoOpen = false;
        this.SelectedTraceStepID = null;
        this.Panel = 'Inspector';
        this.SelectStep(null);
        this.SelectPath(null);
        this.SelectGroup(null);
        this.SelectAnnotation(null);
        if (hadPreview) this.scheduleAutoFit(120);
    }
    private unmount(): void {
        this.selection++;
        this.inspector?.Destroy();
        this.builder?.Destroy();
        this.inspector = this.builder = undefined;
    }

    private readPathVisualLabel(pathID: string): string | undefined {
        const visualKey = ResolveWorkflowVisualKey(this.Document?.VisualEdgesByID, pathID);
        return visualKey ? this.Document?.VisualEdgesByID?.[visualKey]?.Label : undefined;
    }

    private mount(): void {
        this.unmount();
        if (!this.host || !this.Document || this.Panel !== 'Inspector') return;
        if (this.GroupID || this.AnnotationID) return;
        const PathID = this.PathID;
        const Path = PathID && this.Document.PathsByID[PathID];
        if (PathID && Path) {
            this.builder = new MJWorkflowConditionBuilderController(this.host, {
                Path,
                Mode: this.Mode,
                ReadOnly: this.ReadOnly,
                IsDecision: this.Document.StepsByID[Path.OriginStepID]?.StepType === 'Decision',
                VisualLabel: this.readPathVisualLabel(PathID),
                OnPathPatch: Changes => {
                    if (!this.CanWrite) return;
                    const previousLabel = this.readPathVisualLabel(PathID);
                    this.apply({ Type: 'update_path', PathID, Changes });
                    const nextLabel = this.readPathVisualLabel(PathID);
                    if (nextLabel !== previousLabel) {
                        this.builder?.SetVisualLabel(nextLabel);
                    }
                },
                OnVisualLabelChange: Label => {
                    if (this.CanWrite) {
                        this.applyVisual({ Type: 'set_visual_edge', PathID, Geometry: { Label } });
                    }
                },
            });
        } else if (this.StepID && this.Document.StepsByID[this.StepID]) {
            void this.inspect(this.StepID, this.selection);
        }
    }

    private async inspect(StepID: string, token: number): Promise<void> {
        const step = this.Document!.StepsByID[StepID];
        let data: Awaited<ReturnType<WorkflowStudioSessionService['Inspector']>> = { Params: [] };
        try {
            if (step.StepType === 'Prompt' && this.Mode === 'pro' && !this.ReadOnly) {
                this.prompts ??= await this.session.Prompts();
            }
            if (step.StepType === 'Action' && !this.ReadOnly) {
                this.actions ??= await this.session.Actions();
                data = await this.session.Inspector(step, this.actions.find(a => UUIDsEqual(a.ID, step.ActionID)));
            }
        } catch (e) { if (token === this.selection) this.fail(e instanceof Error ? e : String(e)); }
        if (this.destroyed || token !== this.selection || !this.host || !this.Document) return;
        const options: WorkflowStepInspectorOptions = {
            ...data, Step: this.Document.StepsByID[StepID], Agent: this.Document.Agent, Mode: this.Mode, ReadOnly: this.ReadOnly,
            Prompts: this.prompts, Actions: this.actions, Variables: this.variables(StepID), Fixture: this.fixtures[StepID],
            Output: this.PreviewResult?.Trace.find(t => t.StepID === StepID)?.Result,
            Governance: this.Governance,
            OnStepPatch: Changes => {
                if (!this.CanWrite) return;
                this.apply({ Type: 'update_step', StepID, Changes });
                if ('ActionID' in Changes) this.mount();
            },
            OnAgentPatch: Changes => { if (this.CanWrite) this.apply({ Type: 'set_agent_fields', Changes }); },
            OnFixtureChange: value => this.Pin(StepID, value, false),
            OnConnectAccountRequested: account => {
                if (this.ConnectAccountRequested.observed) this.ConnectAccountRequested.emit(account);
                else this.fail('Open My Connected Accounts to connect ' + account.Name + ', then reselect this step.');
            },
            OnTestStepRequested: () => void this.Preview({ TestStepID: StepID }),
            OnPinOutputRequested: value => this.Pin(StepID, value)
        };
        this.inspector = new MJWorkflowStepInspectorController(this.host, options);
    }
    private variables(id: string): string[] {
        const paths = new Set(['payload.input']);
        for (const [key, step] of Object.entries(this.Document!.StepsByID)) {
            if (id === key) continue;
            const raw = step.ActionOutputMapping;
            const mapping = typeof raw === 'string' ? SafeJSONParse<WorkflowObject>(raw) : raw;
            for (const path of Object.values(mapping ?? {})) if (typeof path === 'string' && !path.startsWith('$'))
                paths.add(path.startsWith('payload.') ? path : 'payload.' + path);
        }
        return [...paths];
    }
    public get Governance(): string {
        if (this.ReadOnly) return 'Read only';
        const info = this.ProviderToUse.EntityByName('MJ: Action Params');
        return 'Action parameter field security · ' + (info?.FieldLevelSecurityApplies ? 'Enforced' : 'No field restrictions configured');
    }

    public Pin(id: string, output: WorkflowObject | null, refreshInspector = true): void {
        if (!this.CanWrite && !this.CanPreview) return;
        if (output) { this.fixtures[id] = output; this.Badges = { ...this.Badges, [id]: 'pinned' }; }
        else { delete this.fixtures[id]; this.Badges = { ...this.Badges }; delete this.Badges[id]; }
        if (refreshInspector && this.StepID === id) this.inspector?.SetFixture(output);
        this.FixtureStep = '';
        this.cdr.markForCheck();
    }
    public Sample(id: string, text: string, human = false): void {
        try {
            const sample: WorkflowObject = JSON.parse(text);
            if (!sample || Array.isArray(sample) || typeof sample !== 'object') throw new Error('Enter a JSON object.');
            if (human) this.answers[id] = sample;
            else this.Pin(id, sample);
            void this.Preview(this.previewOptions);
        } catch (e) { this.fail(e instanceof Error ? e : String(e)); }
    }

    public async Preview(options: WorkflowPreviewOptions = {}, consent = false): Promise<void> {
        if (!this.CanPreview) return;
        if (this.ReadOnly && consent) return;
        const wasOpen = this.PreviewOpen;
        this.PreviewOpen = true;
        this.Panel = 'Test Run';
        this.PreviewInfoOpen = false;
        this.Approval = null;
        this.previewOptions = options;
        this.PreviewResult = null;
        this.FixtureStep = '';
        this.Badges = {};
        const running = options.TestStepID ?? Object.entries(this.Document?.StepsByID ?? {}).find(([, step]) => step.StartingStep)?.[0];
        if (running) this.Badges[running] = 'running';
        if (!wasOpen) this.scheduleAutoFit(140);
        await this.work('Running preview', async () => {
            const Payload: WorkflowObject = JSON.parse(this.Payload);
            if (!Payload || typeof Payload !== 'object' || Array.isArray(Payload)) throw new Error('Preview input must be a JSON object.');
            const allowPaidAI = !this.ReadOnly && consent;
            const version = this.Version;
            if (!this.ReadOnly) await this.flush();
            const activeVersion = this.Version;
            const target = this.ArtifactID && activeVersion
                ? { ArtifactID: this.ArtifactID, ArtifactVersionID: activeVersion.VersionID }
                : { AgentID: this.AgentID! };
            const result = await this.session.Preview({
                ...options,
                ...target,
                Fixtures: this.fixtures,
                SimulatedHumanAnswers: this.answers,
                Payload,
                AllowAIExecution: allowPaidAI,
                MaxBudgetUSD: allowPaidAI ? this.Budget : 0,
            });
            if (this.destroyed || this.Dirty || (!this.ReadOnly && this.Version !== activeVersion) || (this.ReadOnly && version !== this.Version)) {
                throw new Error('Draft changed. Preview the updated version.');
            }
            this.PreviewResult = result;
            const rounded = Math.ceil((result.EstimatedCostUSD ?? 0) * 100) / 100;
            this.Budget = Math.min(rounded, result.BudgetCeilingUSD ?? rounded);
            this.Badges = Object.fromEntries(result.Trace.map(t => [t.StepID, TraceBadges[t.Status]]));
            for (const id of result.UnpinnedAIStepIDs) if (!this.Badges[id]) this.Badges[id] = 'needs-sample';
            if (options.StepThrough && result.Trace.length > 0) {
                this.SelectedTraceStepID = result.Trace[result.Trace.length - 1].StepID;
            } else if (!this.SelectedTraceStepID || !result.Trace.some(t => t.StepID === this.SelectedTraceStepID)) {
                this.SelectedTraceStepID = options.TestStepID ?? result.Trace[0]?.StepID ?? null;
            }
            this.mount();
            this.scheduleAutoFit(140);
        });
        if (!this.PreviewResult) this.Badges = {};
    }
    public Consent(): void { void this.Preview(this.previewOptions, true); }
    public Next(): void {
        void this.Preview({ ...this.previewOptions, StepThrough: true, ThroughStep: (this.previewOptions.ThroughStep ?? 1) + 1 });
    }
    public StepName(trace: WorkflowPreviewTrace): string { return this.Document?.StepsByID[trace.StepID]?.Name ?? trace.StepID; }

    public Prepare(): Promise<void> {
        return this.work('Checking publication', async () => {
            await this.flush();
            const approval = await this.session.PreparePublish({ ArtifactID: this.ArtifactID! });
            if (this.Dirty || !UUIDsEqual(approval.ArtifactVersionID, this.Version?.VersionID)) throw new Error('Draft changed. Refresh and review again.');
            this.RebaseConflicts = null;
            this.Approval = approval;
            this.PreviewOpen = false;
            if (this.Panel === 'Test Run') this.Panel = 'Inspector';
        });
    }
    public get NeedsRebase(): boolean {
        return !!this.Approval && (this.Approval.Drift.length > 0 ||
            this.Approval.Diagnostics.some(issue => issue.Code === 'StaleBase' || issue.Code === 'LiveDrift'));
    }

    /** Preview first. Only an explicit second click can pin a new baseline. */
    public Rebase(resolution?: WorkflowRebaseDraftInput['Resolution']): Promise<void> {
        return this.work('Reconciling changes', async () => {
            const approval = this.Approval;
            if (!approval || !this.NeedsRebase || this.ReadOnly || this.Dirty || this.Conflict) return;
            const { ArtifactID, ArtifactVersionID, ContentHash, LiveFingerprint } = approval;
            const result = await this.session.RebaseDraft({
                ArtifactID, ArtifactVersionID, ContentHash, LiveFingerprint,
                Confirm: this.RebaseConflicts !== null, Resolution: resolution
            });
            if (this.destroyed || !UUIDsEqual(this.ArtifactID, ArtifactID)) return;
            if (!result.Rebased) {
                if (this.Approval !== approval) return;
                this.RebaseConflicts = result.Conflicts;
                return;
            }
            const { Draft, ArtifactVersionID: VersionID, VersionNumber } = result.Rebased;
            if (this.Approval !== approval && (this.Conflict || !this.Document ||
                CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(this.Document)) !==
                    CanonicalWorkflowJSON(WithNormalizedWorkflowVisualRoots(Draft)))) {
                this.pendingRefresh = true;
                return;
            }
            this.Approval = null;
            this.RebaseConflicts = null;
            this.adopt({ Draft, VersionID, Number: VersionNumber, AgentID: Draft.Base.AgentID ?? null, Published: false }, true, true);
            this.initial = Draft;
            this.CloseDrawer();
            this.room?.AdoptOutOfBandCommittedContent(SerializeWorkflowDraftForCollaboration(Draft));
            this.DraftSaved.emit(Draft);
            this.mount();
        });
    }

    public DescribeConflict(location: string, review: WorkflowPreparePublishOutput, draft: WorkflowDraftDocument): string {
        const change = [...review.Diff, ...review.Drift].find(item =>
            [item.Section, item.Key, item.Field].filter(Boolean).join('.') === location);
        return change ? DescribeChange(change, draft) : location;
    }

    public Publish(): Promise<void> {
        return this.work('Publishing', async () => {
            if (!this.Approval?.CanPublish || this.ReadOnly || this.Dirty || this.Conflict || this.Approval.Drift.length) return;
            const { ArtifactID, ArtifactVersionID, ContentHash, LiveFingerprint } = this.Approval;
            this.Approval = null;
            const result = await this.session.Publish({ ArtifactID, ArtifactVersionID, ContentHash, LiveFingerprint });
            this.adopt({ Draft: result.Draft, VersionID: result.ArtifactVersionID, AgentID: result.AgentID, Number: (this.Version?.Number ?? 0) + 1, Published: true }, true, true);
            this.initial = result.Draft;
            this.CloseDrawer();
            this.room?.AdoptOutOfBandCommittedContent(SerializeWorkflowDraftForCollaboration(result.Draft));
            this.DraftSaved.emit(result.Draft);
            this.DraftPublished.emit(result);
        });
    }
}
