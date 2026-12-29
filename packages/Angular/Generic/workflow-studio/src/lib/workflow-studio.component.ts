import {WORKFLOW_TRIGGER_INVOCATION_TYPES, type TaskGraphSpec} from '@memberjunction/ai-core-plus';
import { ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, Output, ViewChild, ViewEncapsulation, inject, type OnDestroy, type OnInit } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import type { DocumentCollaborationSession } from '@memberjunction/ng-artifacts';
import { FlowAgentEditorComponent, type FlowRoutingStyle } from '@memberjunction/ng-flow-editor';
import { Subscription } from 'rxjs';
import type {
    WorkflowOpenDraftOutput, WorkflowRebaseDraftInput, WorkflowPublishOutput, WorkflowPreparePublishOutput, WorkflowPreviewOutput, WorkflowPreviewOptions, WorkflowPreviewTrace
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation, CanonicalWorkflowJSON, ComputeWorkflowDraftDiff, MergeWorkflowDrafts, ValidateWorkflowDraftStructure,
    type WorkflowDraftDocument, type WorkflowDraftOperation, type WorkflowObject
} from '@memberjunction/workflow-studio-core';
import {
    MJWorkflowStepInspectorController, MJWorkflowConditionBuilderController,
    type WorkflowStepInspectorOptions, type WorkflowAccountBinding
} from '@memberjunction/workflow-studio-core/dom';
import { ParseWorkflow, WorkflowStudioSessionService, type StudioVersion } from './workflow-studio-session.service';
import { DescribeChange, TraceBadges, TriggerLabel } from './workflow-presenter';
import {
    ClampStudioDrawerWidth, LoadWorkflowStudioPrefs, SaveWorkflowStudioPrefs,
    type WorkflowStudioMode, type WorkflowStudioViewPrefs
} from './workflow-studio-prefs.util';

type Mode = WorkflowStudioMode;
type Panel = 'Inspector' | 'Test Run' | 'Governance' | 'Diagnostics' | 'Raw Draft JSON' | 'Version Diff';
type Edit<T> = T extends WorkflowDraftOperation ? Omit<T,'ExpectedRevision'> : never;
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

@Component({
    standalone:false, selector:'mj-workflow-studio', templateUrl:'./workflow-studio.component.html',
    styleUrls:['./workflow-studio.component.css','../../node_modules/@memberjunction/workflow-studio-core/styles/workflow-studio-widgets.css'],
    encapsulation:ViewEncapsulation.None, providers:[WorkflowStudioSessionService]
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
    public readonly InvocationTypes = WORKFLOW_TRIGGER_INVOCATION_TYPES;
    public readonly Entries = Object.entries;
    public TriggerEditor = false;
    @Output() public AskAgentManagerRequested = new EventEmitter<WorkflowStudioContext>();
    @Output() public ConnectAccountRequested = new EventEmitter<WorkflowAccountBinding>();
    @Output() public RunLiveRequested = new EventEmitter<string>();
    @Output() public RecordOpenRequested = new EventEmitter<{EntityName:string; RecordID:string}>();
    @Output() public OpenInWorkflowsRequested = new EventEmitter<WorkflowOpenInAppEvent>();
    @Output() public DraftPublished = new EventEmitter<WorkflowPublishOutput>();
    @Output() public DraftCloned = new EventEmitter<WorkflowOpenDraftOutput>();
    @Output() public DraftChanged = new EventEmitter<WorkflowDraftDocument>();
    @Output() public DraftSaved = new EventEmitter<WorkflowDraftDocument>();
    @Output() public ContextChanged = new EventEmitter<WorkflowStudioContext>();
    @Output() public CloseRequested = new EventEmitter<void>();

    public readonly Tabs: Panel[] = ['Inspector','Governance','Diagnostics','Raw Draft JSON','Version Diff'];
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
    public Presence: string | null = null;
    public Badges: Record<string,string> = {};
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
    private fixtures: Record<string,WorkflowObject> = {};
    private answers: Record<string,WorkflowObject> = {};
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

    @ViewChild(FlowAgentEditorComponent) private flowEditor?: FlowAgentEditorComponent;

    @ViewChild('widget') public set Widget(ref: ElementRef<HTMLElement> | undefined) {
        this.host = ref?.nativeElement;
        this.mount();
    }

    public get Diagnostics() { return this.Document ? ValidateWorkflowDraftStructure(this.Document) : []; }
    public get Diff() { return this.Document && this.initial ? ComputeWorkflowDraftDiff(this.initial,this.Document) : []; }
    public get IsCleanEmbeddedView(): boolean { return this.EmbeddedArtifact && !this.ShowControls; }
    public get EffectiveShowPalette(): boolean | null { return this.IsCleanEmbeddedView ? false : null; }
    public get EffectiveShowMinimap(): boolean | null {
        if (this.IsCleanEmbeddedView) return false;
        if (this.ShowMinimap !== undefined) return this.ShowMinimap;
        return this.EmbeddedArtifact ? false : null;
    }
    public get ShowDrawer(): boolean { return this.PreviewOpen || !!this.StepID || !!this.PathID || this.Panel !== 'Inspector'; }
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
        return { ArtifactID:this.ArtifactID ?? '', AgentID:this.Version?.AgentID ?? this.AgentID, Mode:this.Mode, VersionID:this.Version?.VersionID ?? '' };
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
        this.Panel = 'Test Run';
        this.cdr.markForCheck();
    }

    private async open(): Promise<void> {
        await this.work('Opening draft', async () => {
            if (this.DraftDocument) {
                this.initial = this.saved = this.Document = this.DraftDocument;
                if (!this.ArtifactID || this.ReadOnly) return;
            }
            if (!this.ArtifactID) {
                if (this.ReadOnly) throw new Error('A saved version is required for read-only viewing.');
                const result = await this.session.OpenDraft({ AgentID:this.AgentID ?? undefined, Name:this.InitialName || undefined });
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
            this.adopt(version, this.ReadOnly || (!importRun && !this.InitialBrief));
            this.initial = version.Draft;
            if (!this.ReadOnly) this.join();
            if (importRun && this.InitialGraph && !this.ReadOnly) {
                this.replace(await this.session.ImportRun(this.InitialGraph,version.Draft));
                await this.flush();
            }
            if (this.InitialBrief && !this.ReadOnly) {
                this.apply({ Type:'set_agent_fields', Changes:{ Description:this.InitialBrief } });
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
            this.Presence = peers.find(peer => peer.IsAgent && peer.AgentPhase !== 'exit' && peer.AgentLocation?.Domain === 'workflow')?.AgentLocation?.StepID ?? null;
            this.cdr.markForCheck();
        }));
        this.subscriptions.add(room.RemoteContent$.subscribe(text => {
            if (!text) return;
            try { this.reconcile(ParseWorkflow(text)); } catch (e) { this.fail(e instanceof Error ? e : String(e)); }
        }));
        this.subscriptions.add(room.VersionSaved$.subscribe(() => void this.Refresh()));
        this.subscriptions.add(room.MergeConflict$.subscribe(() => this.fail(new Error('Conflicting edits. Refresh and review before publishing.'))));
        void room.Connect(null,this.ProviderToUse).catch(e => this.fail(e instanceof Error ? e : String(e)));
    }

    private adopt(version: StudioVersion, announce = true): void {
        this.Version = version;
        this.Document = this.saved = this.remoteBase = version.Draft;
        this.Dirty = false;
        this.Conflict = null;
        if (announce) this.ContextChanged.emit(this.Context);
    }

    public async Refresh(): Promise<void> {
        if (!this.ArtifactID || this.ReadOnly || this.destroyed) return;
        if (this.Busy) { this.pendingRefresh = true; return; }
        await this.work('Refreshing', async () => {
            const version = await this.session.Latest(this.ArtifactID!);
            if (!this.destroyed && !UUIDsEqual(this.Version?.VersionID,version.VersionID)) this.reconcile(version.Draft,version);
        });
    }

    private reconcile(remote: WorkflowDraftDocument, version?: StudioVersion): void {
        if (!this.Document || !this.saved || this.destroyed) return;
        const previous = this.remoteBase ?? this.saved;
        if (!version && CanonicalWorkflowJSON(remote) === CanonicalWorkflowJSON(previous)) return;
        const merged = this.Conflict ? null : MergeWorkflowDrafts(previous,this.Document,remote);
        this.Approval = null;
        this.remoteBase = remote;
        if (version) {
            this.Version = version;
            this.saved = remote;
            this.ContextChanged.emit(this.Context);
        }
        if (!merged) { this.Conflict = remote; this.Error = 'Both authors changed the same fields. Choose which draft to keep.'; }
        else { this.replace(merged); this.mount(); }
        this.cdr.markForCheck();
    }

    public Resolve(useRemote: boolean): void {
        if (!this.Conflict || !this.Document) return;
        const chosen = useRemote ? this.Conflict : { ...this.Document, Revision: Math.max(this.Document.Revision,this.Conflict.Revision)+1 };
        this.Conflict = null;
        this.Error = '';
        this.Change(chosen);
        this.mount();
    }

    private async flush(): Promise<void> {
        if (!this.ArtifactID || !this.Document || !this.Version || this.ReadOnly || this.Conflict) throw new Error('Open an editable workflow version first.');
        if (!this.Dirty) return;
        const draft = this.Document;
        const saved = await this.session.Save(this.ArtifactID,draft,this.Version.VersionID);
        if (this.Document !== draft || this.Conflict || this.destroyed) throw new Error('Draft changed during save. Refresh and review.');
        this.adopt(saved);
        this.room?.AdoptOutOfBandCommittedContent(JSON.stringify(saved.Draft));
        this.DraftSaved.emit(saved.Draft);
    }
    public Save(): Promise<void> { return this.work('Saving draft', () => this.flush()); }
    public Ask(): Promise<void> {
        return this.work('Preparing draft', async () => { await this.flush(); this.AskAgentManagerRequested.emit(this.Context); });
    }

    private async work(label:string, fn:()=>Promise<void>): Promise<void> {
        if (this.Busy || this.destroyed) return;
        this.Error = '';
        this.Busy = label;
        try { await fn(); } catch(e) { this.fail(e instanceof Error ? e : String(e)); }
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
    public AddTrigger(cron:string, entity?:string, invocation?:string): void {
        if (!this.CanWrite || (!cron.trim() && !entity?.trim())) return;
        this.apply({Type:'set_trigger',TriggerID:'trigger_'+crypto.randomUUID(),Trigger: entity
            ? {Type:'EntityEvent', EntityName:entity.trim(),InvocationType:invocation ?? this.InvocationTypes[0]}
            : {Type:'Schedule', Cron:cron.trim()}});
    }
    public RemoveTrigger(TriggerID:string): void { if (this.CanWrite) this.apply({Type:'remove_trigger',TriggerID}); }
    public ToggleActive(active:boolean): void {
        if (this.CanWrite) this.apply({Type:'set_agent_fields',Changes:{Status:active?'Active':'Disabled'}});
    }
    public Rename(name: string): void { if (this.CanWrite) this.apply({Type:'set_agent_fields',Changes:{Name:name}}); }
    public Change(doc: WorkflowDraftDocument): void {
        if (!this.CanWrite) return;
        this.replace(doc);
        this.room?.SetContent(JSON.stringify(doc));
    }
    private replace(doc: WorkflowDraftDocument): void {
        this.Document = doc;
        this.Dirty = !this.saved || CanonicalWorkflowJSON(this.saved) !== CanonicalWorkflowJSON(doc);
        this.Approval = null;
        this.PreviewResult = null;
        this.Badges = {};
        if (this.StepID && !doc.StepsByID[this.StepID]) this.SelectStep(null);
        if (this.PathID && !doc.PathsByID[this.PathID]) this.SelectPath(null);
        this.DraftChanged.emit(doc);
        this.cdr.markForCheck();
    }
    private apply(edit: Edit<WorkflowDraftOperation>): void {
        if (!this.Document || this.ReadOnly || this.Conflict || this.Approval) return;
        const next = ApplyWorkflowDraftOperation(this.Document, {...edit, ExpectedRevision:this.Document.Revision});
        this.replace(next);
        this.room?.SetContent(JSON.stringify(next));
    }

    public SelectStep(id:string|null): void {
        if (id && this.PreviewOpen && this.Panel === 'Test Run') {
            this.SelectTraceStep(id);
            return;
        }
        if (id) { this.PathID = null; this.Panel = 'Inspector'; }
        if (this.StepID === id) return;
        this.StepID = id;
        this.room?.SetActiveBlock(id ?? undefined);
        this.mount();
    }
    public SelectPath(id:string|null): void {
        if (id) { this.StepID = null; this.Panel = 'Inspector'; }
        if (this.PathID === id) return;
        this.PathID = id;
        this.mount();
    }
    public CloseDrawer(): void {
        const hadPreview = this.PreviewOpen;
        this.PreviewOpen = false;
        this.PreviewInfoOpen = false;
        this.SelectedTraceStepID = null;
        this.Panel = 'Inspector';
        this.SelectStep(null);
        this.SelectPath(null);
        if (hadPreview) this.scheduleAutoFit(120);
    }
    private unmount(): void {
        this.selection++;
        this.inspector?.Destroy();
        this.builder?.Destroy();
        this.inspector = this.builder = undefined;
    }

    private mount(): void {
        this.unmount();
        if (!this.host || !this.Document || this.Panel !== 'Inspector') return;
        const PathID = this.PathID;
        const Path = PathID && this.Document.PathsByID[PathID];
        if (PathID && Path) {
            this.builder = new MJWorkflowConditionBuilderController(this.host, {
                Path, Mode:this.Mode, ReadOnly:this.ReadOnly, IsDecision:this.Document.StepsByID[Path.OriginStepID]?.StepType === 'Decision',
                OnPathPatch:Changes => { if (this.CanWrite) this.apply({Type:'update_path', PathID, Changes}); }
            });
        } else if (this.StepID && this.Document.StepsByID[this.StepID]) {
            void this.inspect(this.StepID,this.selection);
        }
    }

    private async inspect(StepID:string, token:number): Promise<void> {
        const step = this.Document!.StepsByID[StepID];
        let data: Awaited<ReturnType<WorkflowStudioSessionService['Inspector']>> = {Params:[]};
        try {
            if (step.StepType === 'Prompt' && this.Mode === 'pro' && !this.ReadOnly) {
                this.prompts ??= await this.session.Prompts();
            }
            if (step.StepType === 'Action' && !this.ReadOnly) {
                this.actions ??= await this.session.Actions();
                data = await this.session.Inspector(step,this.actions.find(a => UUIDsEqual(a.ID,step.ActionID)));
            }
        } catch(e) { if (token === this.selection) this.fail(e instanceof Error ? e : String(e)); }
        if (this.destroyed || token !== this.selection || !this.host || !this.Document) return;
        const options: WorkflowStepInspectorOptions = {
            ...data, Step:this.Document.StepsByID[StepID], Agent:this.Document.Agent, Mode:this.Mode, ReadOnly:this.ReadOnly,
            Prompts:this.prompts, Actions:this.actions, Variables:this.variables(StepID), Fixture:this.fixtures[StepID],
            Output:this.PreviewResult?.Trace.find(t => t.StepID === StepID)?.Result,
            Governance:this.Governance,
            OnStepPatch:Changes => {
                if (!this.CanWrite) return;
                this.apply({Type:'update_step', StepID, Changes});
                if ('ActionID' in Changes) this.mount();
            },
            OnAgentPatch:Changes => { if (this.CanWrite) this.apply({Type:'set_agent_fields',Changes}); },
            OnFixtureChange:value => this.Pin(StepID,value,false),
            OnConnectAccountRequested:account => {
                if (this.ConnectAccountRequested.observed) this.ConnectAccountRequested.emit(account);
                else this.fail('Open My Connected Accounts to connect ' + account.Name + ', then reselect this step.');
            },
            OnTestStepRequested:() => void this.Preview({TestStepID:StepID}),
            OnPinOutputRequested:value => this.Pin(StepID,value)
        };
        this.inspector = new MJWorkflowStepInspectorController(this.host,options);
    }
    private variables(id:string): string[] {
        const paths = new Set(['payload.input']);
        for (const [key,step] of Object.entries(this.Document!.StepsByID)) {
            if (id === key) continue;
            const raw = step.ActionOutputMapping;
            const mapping = typeof raw === 'string' ? SafeJSONParse<WorkflowObject>(raw) : raw;
            for (const path of Object.values(mapping ?? {})) if (typeof path === 'string' && !path.startsWith('$'))
                paths.add(path.startsWith('payload.') ? path : 'payload.'+path);
        }
        return [...paths];
    }
    public get Governance(): string {
        if (this.ReadOnly) return 'Read only';
        const info = this.ProviderToUse.EntityByName('MJ: Action Params');
        return 'Action parameter field security · ' + (info?.FieldLevelSecurityApplies ? 'Enforced' : 'No field restrictions configured');
    }

    public Pin(id:string, output:WorkflowObject|null, refreshInspector = true): void {
        if (!this.CanWrite && !this.CanPreview) return;
        if (output) { this.fixtures[id] = output; this.Badges = {...this.Badges,[id]:'pinned'}; }
        else { delete this.fixtures[id]; this.Badges = {...this.Badges}; delete this.Badges[id]; }
        if (refreshInspector && this.StepID === id) this.inspector?.SetFixture(output);
        this.FixtureStep = '';
        this.cdr.markForCheck();
    }
    public Sample(id:string, text:string, human = false): void {
        try {
            const sample: WorkflowObject = JSON.parse(text);
            if (!sample || Array.isArray(sample) || typeof sample !== 'object') throw new Error('Enter a JSON object.');
            if (human) this.answers[id] = sample;
            else this.Pin(id,sample);
            void this.Preview(this.previewOptions);
        } catch(e) { this.fail(e instanceof Error ? e : String(e)); }
    }

    public async Preview(options:WorkflowPreviewOptions = {}, consent = false): Promise<void> {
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
        const running = options.TestStepID ?? Object.entries(this.Document?.StepsByID ?? {}).find(([,step])=>step.StartingStep)?.[0];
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
    public Consent(): void { void this.Preview(this.previewOptions,true); }
    public Next(): void {
        void this.Preview({...this.previewOptions,StepThrough:true,ThroughStep:(this.previewOptions.ThroughStep ?? 1)+1});
    }
    public StepName(trace:WorkflowPreviewTrace): string { return this.Document?.StepsByID[trace.StepID]?.Name ?? trace.StepID; }

    public Prepare(): Promise<void> {
        return this.work('Checking publication',async () => {
            await this.flush();
            const approval = await this.session.PreparePublish({ArtifactID:this.ArtifactID!});
            if (this.Dirty || !UUIDsEqual(approval.ArtifactVersionID,this.Version?.VersionID)) throw new Error('Draft changed. Refresh and review again.');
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
            const {ArtifactID, ArtifactVersionID, ContentHash, LiveFingerprint} = approval;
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
            const {Draft, ArtifactVersionID: VersionID, VersionNumber} = result.Rebased;
            // A post-commit room update can arrive before the operation response.
            // Adopt its receipt only if the editor still shows that exact content.
            if (this.Approval !== approval && (this.Conflict || !this.Document ||
                CanonicalWorkflowJSON(this.Document) !== CanonicalWorkflowJSON(Draft))) {
                this.pendingRefresh = true;
                return;
            }
            this.Approval = null;
            this.RebaseConflicts = null;
            this.adopt({Draft, VersionID, Number:VersionNumber, AgentID:Draft.Base.AgentID ?? null, Published:false});
            this.initial = Draft;
            this.CloseDrawer();
            this.room?.AdoptOutOfBandCommittedContent(JSON.stringify(Draft));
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
        return this.work('Publishing',async () => {
            if (!this.Approval?.CanPublish || this.ReadOnly || this.Dirty || this.Conflict || this.Approval.Drift.length) return;
            const {ArtifactID,ArtifactVersionID,ContentHash,LiveFingerprint} = this.Approval;
            this.Approval = null;
            const result = await this.session.Publish({ArtifactID,ArtifactVersionID,ContentHash,LiveFingerprint});
            this.adopt({Draft:result.Draft,VersionID:result.ArtifactVersionID,AgentID:result.AgentID,Number:(this.Version?.Number ?? 0)+1,Published:true});
            this.initial = result.Draft;
            this.CloseDrawer();
            this.room?.AdoptOutOfBandCommittedContent(JSON.stringify(result.Draft));
            this.DraftSaved.emit(result.Draft);
            this.DraftPublished.emit(result);
        });
    }
}
