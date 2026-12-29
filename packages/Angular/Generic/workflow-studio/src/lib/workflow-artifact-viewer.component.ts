import { Component, EventEmitter, Output, ViewChild } from '@angular/core';
import { DataSnapshot } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
    BaseArtifactViewerPluginComponent,
    type ArtifactExportOption,
    type NavigationRequest,
} from '@memberjunction/ng-artifacts';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import {
    WorkflowStudioComponent,
    type WorkflowExportFormat,
    type WorkflowOpenInAppEvent,
    type WorkflowVisualSuggestionItem,
} from './workflow-studio.component';
import { ParseWorkflow } from './workflow-studio-session.service';
import { ParseWorkflowVisualSuggestions } from './workflow-visual-suggestions.util';

const WORKFLOW_EXPORT_OPTIONS: ReadonlyArray<ArtifactExportOption> = [
    { Key: 'png', Label: 'PNG Image (@2x)', Icon: 'fa-solid fa-image', Group: 'Visual' },
    { Key: 'svg', Label: 'Standalone SVG', Icon: 'fa-solid fa-bezier-curve', Group: 'Visual' },
    { Key: 'vsdx', Label: 'Diagram Package (.vsdx)', Icon: 'fa-solid fa-file-export', Group: 'Interchange' },
    { Key: 'lucid', Label: 'Standard Import (.lucid)', Icon: 'fa-solid fa-file-zipper', Group: 'Interchange' },
    { Key: 'drawio', Label: 'mxGraph (.drawio)', Icon: 'fa-solid fa-diagram-project', Group: 'Interchange' },
    { Key: 'mermaid', Label: 'Mermaid (.mmd)', Icon: 'fa-solid fa-code', Group: 'Interchange' },
];

@Component({
    standalone: false,
    selector: 'mj-workflow-artifact-viewer',
    styles: [':host { display:block; height:100%; min-height:24rem; }'],
    template: `
        @if (Draft) {
            @for (session of [{Key:SessionKey}]; track session.Key) {
                <mj-workflow-studio [Provider]="Provider" [ArtifactID]="artifactVersion.ArtifactID"
                    [ArtifactVersionID]="artifactVersion.ID" [DraftDocument]="Draft"
                    [VersionConfiguration]="VersionConfiguration"
                    [PendingSuggestions]="PendingSuggestions"
                    [ShowAgentManagerToggle]="false"
                    [EmbeddedArtifact]="true"
                    [ReadOnly]="ViewOnly"
                    (OpenInWorkflowsRequested)="OnOpenInWorkflows($event)"
                    (VisualSuggestionReviewed)="OnVisualSuggestionReviewed($event)"
                    (DraftSaved)="Committed($event)" />
            }
        } @else { <p role="alert">This version does not contain a valid workflow.</p> }
    `
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'WorkflowArtifactViewerPlugin')
export class WorkflowArtifactViewerComponent extends BaseArtifactViewerPluginComponent {
    @Output() public override navigationRequest = new EventEmitter<NavigationRequest>();

    public Draft: WorkflowDraftDocument | null = null;
    public VersionConfiguration: string | null = null;
    public PendingSuggestions: WorkflowVisualSuggestionItem[] = [];
    @ViewChild(WorkflowStudioComponent) private studio?: WorkflowStudioComponent;
    private sessionVersion = '';
    public get ViewOnly(): boolean { return this.readonly || this.IsHistoricalVersion || this.isGuestSnapshotMode; }
    public get SessionKey(): string {
        // Permission changes and historical navigation create separate sessions. The panel
        // can echo the version we just saved while Preview or PreparePublish is still running.
        return this.ViewOnly ? 'view-' + this.artifactVersion.ID : 'edit-' + this.sessionVersion;
    }
    public override get SupportsInlineEdit(): boolean { return true; }
    public override get hasDisplayContent(): boolean { return this.Draft !== null; }

    public override GetExportOptions(): ArtifactExportOption[] {
        return [...WORKFLOW_EXPORT_OPTIONS];
    }

    public override async RunExport(key: string): Promise<void> {
        if (!this.studio) throw new Error('Workflow studio is not initialized.');
        await this.studio.ExportWorkflow(key as WorkflowExportFormat);
    }

    protected override onArtifactVersionChanged(_before: MJArtifactVersionEntity | undefined, version: MJArtifactVersionEntity): void {
        if (!UUIDsEqual(this.studio?.Version?.VersionID, version.ID)) this.sessionVersion = version.ID;
        this.VersionConfiguration = version.Configuration ?? null;
        try {
            this.Draft = ParseWorkflow(version.Content);
            this.PendingSuggestions = ParseWorkflowVisualSuggestions({
                Draft: this.Draft,
                Configuration: this.VersionConfiguration,
            });
        } catch {
            this.Draft = null;
            this.PendingSuggestions = [];
        }
    }
    public OnVisualSuggestionReviewed(event: { SuggestionID: string; Decision: 'accept' | 'reject' }): void {
        this.PendingSuggestions = this.PendingSuggestions.map((s) =>
            s.SuggestionID === event.SuggestionID
                ? { ...s, Status: event.Decision === 'accept' ? 'Accepted' : 'Rejected' }
                : s,
        );
        if (event.Decision === 'accept' && this.studio?.Document && !this.ViewOnly) {
            this.Draft = this.studio.Document;
        }
    }
    public OnOpenInWorkflows(event: WorkflowOpenInAppEvent): void {
        const agentId = event.AgentID ?? this.Draft?.Base?.AgentID ?? null;
        const artifactId = event.ArtifactID || this.artifactVersion?.ArtifactID || '';
        const queryParams: Record<string, string> = agentId
            ? { workflow: agentId }
            : (artifactId ? { draft: artifactId } : {});
        this.navigationRequest.emit({
            appName: 'Workflows',
            navItemName: 'Workflows',
            queryParams,
        });
    }
    public Committed(draft: WorkflowDraftDocument): void {
        if (this.ViewOnly) return;
        this.Draft = draft;
        this.ContentCommitted.emit(JSON.stringify(draft));
    }
    public override GetCurrentStateSnapshot(): DataSnapshot | null {
        const draft = this.studio?.Document ?? this.Draft;
        if (!draft) return null;
        const snapshot = new DataSnapshot();
        snapshot.title = draft.Agent.Name;
        snapshot.interpretation = Object.keys(draft.StepsByID).length + ' workflow steps';
        return snapshot;
    }
}
