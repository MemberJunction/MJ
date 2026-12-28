import { Component, EventEmitter, Output, ViewChild } from '@angular/core';
import { DataSnapshot } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { BaseArtifactViewerPluginComponent, type NavigationRequest } from '@memberjunction/ng-artifacts';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { WorkflowStudioComponent, type WorkflowOpenInAppEvent } from './workflow-studio.component';
import { ParseWorkflow } from './workflow-studio-session.service';

@Component({
    standalone:false, selector:'mj-workflow-artifact-viewer',
    styles:[':host { display:block; height:100%; min-height:24rem; }'],
    template:`
        @if (Draft) {
            @for (session of [{Key:SessionKey}]; track session.Key) {
                <mj-workflow-studio [Provider]="Provider" [ArtifactID]="artifactVersion.ArtifactID"
                    [ArtifactVersionID]="artifactVersion.ID" [DraftDocument]="Draft" [ShowAgentManagerToggle]="false"
                    [EmbeddedArtifact]="true"
                    [ReadOnly]="ViewOnly"
                    (OpenInWorkflowsRequested)="OnOpenInWorkflows($event)"
                    (DraftSaved)="Committed($event)" />
            }
        } @else { <p role="alert">This version does not contain a valid workflow.</p> }
    `
})
@RegisterClass(BaseArtifactViewerPluginComponent, 'WorkflowArtifactViewerPlugin')
export class WorkflowArtifactViewerComponent extends BaseArtifactViewerPluginComponent {
    @Output() public override navigationRequest = new EventEmitter<NavigationRequest>();

    public Draft: WorkflowDraftDocument | null = null;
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
    protected override onArtifactVersionChanged(_before: MJArtifactVersionEntity | undefined, version: MJArtifactVersionEntity): void {
        if (!UUIDsEqual(this.studio?.Version?.VersionID,version.ID)) this.sessionVersion = version.ID;
        try { this.Draft = ParseWorkflow(version.Content); }
        catch { this.Draft = null; }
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
