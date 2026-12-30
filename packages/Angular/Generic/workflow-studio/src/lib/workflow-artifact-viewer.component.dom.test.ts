import { afterEach, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { WorkflowStudioComponent } from './workflow-studio.component';
import { WorkflowStudioSessionService } from './workflow-studio-session.service';
import { TestBed } from '@angular/core/testing';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { WorkflowArtifactViewerComponent } from './workflow-artifact-viewer.component';
import { WorkflowStudioModule } from './workflow-studio.module';

afterEach(() => { vi.restoreAllMocks(); });

it('renders saved ICF workflow content and respects read-only and historical version boundaries', () => {
    TestBed.configureTestingModule({imports:[WorkflowStudioModule]});
    const fixture = TestBed.createComponent(WorkflowArtifactViewerComponent);
    const content = JSON.stringify(CreateWorkflowDraft({Name:'ICF'}));
    fixture.componentRef.setInput('artifactVersion',{Content:content,ID:'v1',ArtifactID:'icf'});
    fixture.detectChanges();
    const viewer = fixture.componentInstance;
    expect(viewer.SupportsInlineEdit).toBe(true);
    expect(viewer.hasDisplayContent).toBe(true);
    expect(fixture.nativeElement.querySelector('mj-workflow-studio')).toBeTruthy();
    const save = vi.fn();
    viewer.ContentCommitted.subscribe(save);
    viewer.Committed(viewer.Draft!);
    expect(save).not.toHaveBeenCalled();
    viewer.readonly = false;
    viewer.Committed(viewer.Draft!);
    expect(save).toHaveBeenCalledWith(content);
    viewer.IsHistoricalVersion = true;
    viewer.Committed(viewer.Draft!);
    expect(save).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('artifactVersion',{Content:'{}',ID:'v2'});
    fixture.detectChanges();
    expect(viewer.hasDisplayContent).toBe(false);
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('valid workflow');
});

it('opens a session on inline edit and keeps preview state through its own version echo', async () => {
    const draft = CreateWorkflowDraft({Name:'ICF'});
    const version = {Draft:draft, VersionID:'v1', AgentID:null, Published:false, Number:1};
    const adapter = WorkflowStudioSessionService.prototype;
    vi.spyOn(adapter,'Room').mockReturnValue(null);
    const latest = vi.spyOn(adapter,'Latest').mockResolvedValue(version);
    vi.spyOn(adapter,'Save').mockImplementation(async (_id,Draft) => ({...version,Draft,VersionID:'v2',Number:2}));
    TestBed.configureTestingModule({imports:[WorkflowStudioModule]});
    const fixture = TestBed.createComponent(WorkflowArtifactViewerComponent);
    const studio = ():WorkflowStudioComponent => fixture.debugElement.query(By.directive(WorkflowStudioComponent)).componentInstance;
    fixture.componentRef.setInput('Provider', CreateFakeProvider());
    fixture.componentRef.setInput('artifactVersion',{Content:JSON.stringify(draft),ID:'v1',ArtifactID:'icf'});
    fixture.detectChanges();
    expect(latest).not.toHaveBeenCalled();
    fixture.componentRef.setInput('readonly',false);
    fixture.detectChanges();
    const editor = studio();
    await vi.waitFor(() => expect(editor.Busy).toBe(''));
    expect(editor.Error).toBe('');
    expect(editor.Version?.VersionID).toBe('v1');
    editor.Rename('ICF Brief');
    await editor.Save();
    editor.PreviewOpen = true;
    fixture.componentRef.setInput('artifactVersion',{Content:JSON.stringify(editor.Document),ID:'v2',ArtifactID:'icf'});
    fixture.detectChanges();
    expect(studio()).toBe(editor);
    expect(studio().PreviewOpen).toBe(true);
    expect(latest).toHaveBeenCalledOnce();
});

it('enables Clean Flow View by default and emits NavigationRequest for Open in Workflows', async () => {
    TestBed.configureTestingModule({ imports: [WorkflowStudioModule] });
    const fixture = TestBed.createComponent(WorkflowArtifactViewerComponent);
    const draft = CreateWorkflowDraft({ Name: 'ICF Grant Review' });
    draft.Base.AgentID = 'agent-123';
    fixture.componentRef.setInput('artifactVersion', { Content: JSON.stringify(draft), ID: 'v1', ArtifactID: 'art-456' });
    fixture.detectChanges();

    const studio: WorkflowStudioComponent = fixture.debugElement.query(By.directive(WorkflowStudioComponent)).componentInstance;
    await vi.waitFor(() => expect(studio.Busy).toBe(''));
    expect(studio.EmbeddedArtifact).toBe(true);
    expect(studio.IsCleanEmbeddedView).toBe(true);

    const navEvents: unknown[] = [];
    fixture.componentInstance.navigationRequest.subscribe((evt) => navEvents.push(evt));
    await studio.OpenInWorkflows();
    expect(navEvents).toEqual([
        {
            appName: 'Workflows',
            navItemName: 'Workflows',
            queryParams: { workflow: 'agent-123' },
        },
    ]);
});

it('binds persisted workflow visual suggestions from artifactVersion.Configuration into WorkflowStudioComponent and updates on review (F-6)', async () => {
    TestBed.configureTestingModule({ imports: [WorkflowStudioModule] });
    const fixture = TestBed.createComponent(WorkflowArtifactViewerComponent);
    const draft = CreateWorkflowDraft({ Name: 'ICF Viewer Suggestions' });
    draft.StepsByID = { intake: { Name: 'Intake', StepType: 'Human', StartingStep: true } };
    const config = JSON.stringify({
        suggestions: [
            {
                SuggestionID: 'viewer-sugg-1',
                Domain: 'workflow',
                Anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'intake' },
                OriginalSlice: '{"X":0,"Y":0}',
                ProposedReplacement: JSON.stringify({
                    tool: 'set_visual_direction',
                    input: { Direction: 'LR', Relayout: true },
                }),
                Rationale: 'Switch embedded flow to LR',
                AuthorName: 'Agent Manager',
                Status: 'Pending',
            },
        ],
    });
    fixture.componentRef.setInput('artifactVersion', {
        Content: JSON.stringify(draft),
        Configuration: config,
        ID: 'v1',
        ArtifactID: 'art-sugg-1',
    });
    fixture.detectChanges();

    const viewer = fixture.componentInstance;
    const studio: WorkflowStudioComponent = fixture.debugElement.query(By.directive(WorkflowStudioComponent)).componentInstance;
    await vi.waitFor(() => expect(studio.Busy).toBe(''));
    expect(viewer.PendingSuggestions).toHaveLength(1);
    expect(studio.EffectiveSuggestions).toHaveLength(1);
    expect(studio.PendingVisualSuggestionsCount).toBe(1);

    viewer.OnVisualSuggestionReviewed({ SuggestionID: 'viewer-sugg-1', Decision: 'reject' });
    expect(viewer.PendingSuggestions[0]?.Status).toBe('Rejected');
});
