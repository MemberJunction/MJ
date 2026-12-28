import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { WorkflowStudioComponent } from './workflow-studio.component';
import { WorkflowStudioModule } from './workflow-studio.module';
import { WorkflowStudioSessionService } from './workflow-studio-session.service';
import { WORKFLOW_STUDIO_PREFS_KEY } from './workflow-studio-prefs.util';

afterEach(() => { vi.restoreAllMocks(); });

function setup() {
    const remote = new Subject<string>();
    const peers = new Subject<{IsAgent:boolean; AgentLocation:{Domain:string; StepID:string}}[]>();
    const room = {
        Connect:vi.fn().mockResolvedValue(undefined), SetContent:vi.fn(), SetActiveBlock:vi.fn(), Destroy:vi.fn(),
        AdoptOutOfBandCommittedContent:vi.fn(), CollaboratorsChanged$:peers, RemoteContent$:remote,
        VersionSaved$:new Subject(), MergeConflict$:new Subject()
    };
    const draft = CreateWorkflowDraft({ Name:'ICF' });
    draft.StepsByID = { brief:{StepType:'Prompt', Name:'Brief', StartingStep:true}, review:{StepType:'Human',Name:'Claire Dubois',StartingStep:false} };
    draft.PathsByID = {path:{ OriginStepID:'brief',DestinationStepID:'review',Sequence:0,Priority:0 }};
    const version = {VersionID:'v1', Number:1, Draft:draft, Published:false, AgentID:null};
    const approval = { ArtifactID:'icf', ArtifactVersionID:'v1', ContentHash:'hash', LiveFingerprint:null, CanPublish:true, Drift:[], Diagnostics:[], Diff:[] };
    const session = {
        Prompts:vi.fn().mockResolvedValue([]), Room:vi.fn().mockReturnValue(room), Latest:vi.fn().mockResolvedValue(version),
        RebaseDraft:vi.fn(), PreparePublish:vi.fn().mockResolvedValue(approval), Publish:vi.fn().mockResolvedValue({...approval,AgentID:'agent',Draft:draft}),
        Save:vi.fn().mockResolvedValue(version), Preview:vi.fn()
    };
    TestBed.configureTestingModule({imports:[WorkflowStudioModule]});
    TestBed.overrideComponent(WorkflowStudioComponent,{ set:{ providers:[{provide:WorkflowStudioSessionService,useValue:session}]}});
    const fixture = TestBed.createComponent(WorkflowStudioComponent);
    fixture.componentRef.setInput('Provider',CreateFakeProvider());
    fixture.componentRef.setInput('ArtifactID','icf');
    const component = fixture.componentInstance;
    const root: HTMLElement = fixture.nativeElement;
    const click = (label:string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent.trim() === label)!.click();
    fixture.detectChanges();
    return {fixture, component, root, click, session, approval, remote, peers, draft:structuredClone(draft)};
}

describe('Workflow Studio', () => {
    it('labels record changes as preview-only before adding one and with the editor closed', async () => {
        const { fixture, component, root, click } = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        await fixture.whenStable();
        click('Triggers');
        fixture.detectChanges();
        const entityLabel = Array.from(root.querySelectorAll('label')).find(label => label.textContent.trim() === 'Entity');
        expect(entityLabel?.querySelector('input')?.placeholder).toBe('Grant Proposals');
        expect(root.textContent).toMatch(/event triggers are preview only/i);
        const entity = entityLabel!.querySelector('input')!;
        entity.value = 'Grant Proposals';
        click('Add event');
        click('Triggers');
        fixture.detectChanges();
        expect(root.textContent).toMatch(/event triggers are preview only/i);
        expect(root.textContent).toMatch(/schedule.*on-demand.*publish/i);
        click('Triggers');
        fixture.detectChanges();
        click('Remove');
        click('Triggers');
        fixture.detectChanges();
        expect(root.textContent).not.toMatch(/event triggers are preview only/i);
    });

    it('mounts both DOM widgets, updates a step and switches modes', async () => {
        const {fixture,component,root,click} = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(""));
        await fixture.whenStable();
        component.SelectStep('brief');
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        click('Configure');
        const field = root.querySelector<HTMLInputElement>('[aria-label="Step name"]')!;
        field.value = 'ICF brief';
        field.dispatchEvent(new Event('change'));
        expect(component.Document?.StepsByID.brief.Name).toBe('ICF brief');
        click('Pro Mode');
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(root.textContent).toContain('Version Diff');
        component.SelectPath('path');
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(root.textContent).toContain('Add rule');
        expect(root.textContent).not.toContain('Pinned Sample Data');
    });
    it('offers samples instead of an invented amount or a paid action for unknown model pricing', async () => {
        const {fixture,component,root,session} = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        session.Preview.mockResolvedValue({Status:'NeedsAIConsent',UnpinnedAIStepIDs:['brief'],Trace:[],EstimatedCostUSD:null,ActualCostUSD:0});
        await component.Preview();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(root.textContent).toContain('Unknown price — cannot auto-estimate');
        expect(root.textContent).toContain('Use Sample Fixtures');
        expect(root.textContent).not.toContain('Run with AI Budget');
        expect(component.Budget).toBe(0);
    });
    it('requests consent before sending a budget and pins the output', async () => {
        const {fixture,component,root,click,session} = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(""));
        await fixture.whenStable();
        const output = {Status:'NeedsAIConsent',UnpinnedAIStepIDs:['brief'],Trace:[],EstimatedCostUSD:0.02,ActualCostUSD:0};
        session.Preview.mockResolvedValueOnce(output).mockResolvedValue({...output,Status:'Completed',Trace:[{StepID:'brief',Status:'Completed',Kind:'Prompt',Result:{Name:'ICF'}}]});
        await component.Preview();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(component.Panel).toBe('Test Run');
        expect(root.querySelector('.ws-preview-panel')).toBeTruthy();
        expect(root.querySelector('.ws-sim-pill')?.textContent).toContain('Simulated · 0 external sends');
        expect(root.querySelector('.ws-sim-popover')).toBeNull();
        root.querySelector<HTMLButtonElement>('.ws-sim-info-btn')!.click();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(root.querySelector('.ws-sim-popover')?.textContent).toContain('Preview simulates changes');
        expect(session.Preview.mock.calls[0][0].AllowAIExecution).toBe(false);
        click('Run with AI Budget');
        await vi.waitFor(() => expect(component.Busy).toBe(""));
        await fixture.whenStable();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(session.Preview.mock.calls[1][0]).toMatchObject({AllowAIExecution:true,MaxBudgetUSD:0.02});
        click('Pin Output');
        expect(component.Badges.brief).toBe('pinned');
        await component.Preview();
        expect(session.Preview.mock.calls[2][0]).toMatchObject({AllowAIExecution:false,Fixtures:{brief:{Name:'ICF'}}});
    });
    it('integrates consecutive Agent Manager edits, exposes presence and prompts for overlapping edits', async () => {
        const {component, remote, peers, draft, fixture} = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        peers.next([{IsAgent:true,AgentLocation:{Domain:'workflow',StepID:'brief'}}]);
        expect(component.Presence).toBe('brief');
        component.Rename('ICF Morning');
        for (const name of ['ICF overview','ICF brief']) {
            draft.StepsByID.brief.Name = name;
            draft.Revision++;
            remote.next(JSON.stringify(draft));
            expect(component.Conflict).toBeNull();
            expect(component.Document?.Agent.Name).toBe('ICF Morning');
            expect(component.Document?.StepsByID.brief.Name).toBe(name);
        }
        draft.Agent.Name = 'ICF inquiries';
        remote.next(JSON.stringify(draft));
        expect(component.CanWrite).toBe(false);
        expect(component.Conflict).toBeTruthy();
        component.Resolve(true);
        expect(component.Document?.Agent.Name).toBe('ICF inquiries');
        fixture.destroy();
        peers.next([]);
        expect(component.Presence).toBe('brief');
    });
    it('publishes only the reviewed hash and refuses live drift', async () => {
        const {fixture,component,session,approval,root} = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(""));
        await fixture.whenStable();
        session.PreparePublish.mockResolvedValueOnce({...approval,Drift:[{Section:'Agent',Key:'Name',Kind:'Changed'}]});
        await component.Prepare();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(root.textContent).toContain('live workflow changed');
        await component.Publish();
        expect(session.Publish).not.toHaveBeenCalled();
        component.Approval = null;
        await component.Prepare();
        await component.Publish();
        expect(session.Publish).toHaveBeenCalledWith({ArtifactID:'icf',ArtifactVersionID:'v1',ContentHash:'hash',LiveFingerprint:null});
    });
    it.each([true, false])('requires confirmation before rebasing, conflicts %s', async (conflict) => {
        const {fixture,component,session,approval,root,click,draft,remote} = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        const refresh = () => { fixture.changeDetectorRef.markForCheck(); fixture.detectChanges(); };
        const review = {...approval,CanPublish:false,LiveFingerprint:'live',
            Diff:[{Section:'StepsByID',Key:'brief',Field:'Name',Kind:'Changed'}],
            Diagnostics:[{Code:'StaleBase',Severity:'error',Message:'Older draft'}]};
        session.PreparePublish.mockResolvedValueOnce(review);
        const Conflicts = conflict ? ['StepsByID.brief.Name'] : [];
        draft.Agent.Name = 'Rebased workflow';
        session.RebaseDraft.mockResolvedValueOnce({Conflicts}).mockImplementationOnce(async () => {
            if (conflict) remote.next(JSON.stringify(draft));
            return {Conflicts, Rebased:{Draft:draft,ArtifactVersionID:'v3',VersionNumber:3}};
        });
        await component.Prepare();
        refresh();
        click('Rebase onto Live');
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        refresh();
        expect(session.RebaseDraft).toHaveBeenCalledWith(expect.objectContaining({Confirm:false,LiveFingerprint:'live'}));
        expect(root.textContent).toContain(conflict ? 'Changed step · Brief · Name' : 'No conflicts');
        click(conflict ? 'Rebase and keep draft values' : 'Confirm Rebase');
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        expect(session.RebaseDraft).toHaveBeenLastCalledWith(expect.objectContaining({
            Confirm:true,Resolution:conflict ? 'keep-draft' : undefined,ContentHash:'hash'
        }));
        expect(component.Document?.Agent.Name).toBe('Rebased workflow');
        expect(component.Version?.VersionID).toBe('v3');
        expect(component.Dirty).toBe(false);
        expect(component.Approval).toBeNull();
        expect(session.Publish).not.toHaveBeenCalled();
    });

    it('defaults to Clean Flow View in embedded artifact mode and persists prefs via UserInfoEngine', async () => {
        const engine = UserInfoEngine.Instance;
        vi.spyOn(engine, 'GetSetting').mockReturnValue(undefined);
        const setSetting = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => undefined);

        const { fixture, component, root } = setup();
        fixture.componentRef.setInput('EmbeddedArtifact', true);
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();

        expect(component.IsCleanEmbeddedView).toBe(true);
        expect(component.EffectiveShowPalette).toBe(false);
        expect(component.EffectiveShowMinimap).toBe(false);
        expect(component.RoutingStyle).toBe('orthogonal');
        expect(root.querySelector('.ws-header--compact')).toBeTruthy();
        expect(root.querySelector('.ws-compact-meta')?.textContent?.trim()).toBe('2 steps');

        component.ToggleShowControls();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(component.IsCleanEmbeddedView).toBe(false);
        expect(root.querySelector('.ws-header--compact')).toBeNull();
        expect(setSetting).toHaveBeenCalledWith(
            WORKFLOW_STUDIO_PREFS_KEY,
            expect.stringContaining('"ShowControls":true'),
        );

        component.OnRoutingStyleChanged('curved');
        component.OnMinimapChanged(true);
        expect(setSetting).toHaveBeenLastCalledWith(
            WORKFLOW_STUDIO_PREFS_KEY,
            expect.stringContaining('"ShowMinimap":true'),
        );
        // Clean Flow View always hides minimap even if ShowMinimap preference is true (M3)
        component.ToggleShowControls();
        expect(component.IsCleanEmbeddedView).toBe(true);
        expect(component.EffectiveShowMinimap).toBe(false);
    });

    it('keeps Test Run reachable from path inspection, selects latest step on step-through, and flushes before Open in Workflows', async () => {
        const { fixture, component, root, session } = setup();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        fixture.componentRef.setInput('EmbeddedArtifact', true);
        session.Preview
            .mockResolvedValueOnce({ Status: 'Paused', UnpinnedAIStepIDs: [], Trace: [{ StepID: 'brief', Status: 'Completed', Kind: 'Prompt' }], ActualCostUSD: 0 })
            .mockResolvedValueOnce({ Status: 'Completed', UnpinnedAIStepIDs: [], Trace: [{ StepID: 'brief', Status: 'Completed', Kind: 'Prompt' }, { StepID: 'review', Status: 'Simulated', Kind: 'Human' }], ActualCostUSD: 0 });

        await component.Preview({ StepThrough: true, ThroughStep: 1 });
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(component.SelectedTrace?.StepID).toBe('brief');

        // Selecting a step not reached yet shows explicit message instead of falling back to trace[0] (M2)
        component.SelectTraceStep('review');
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(component.SelectedTrace).toBeNull();
        expect(component.SelectedTraceNotReached).toBe(true);
        expect(root.textContent).toContain('was not reached in this preview');

        // Stepping forward selects the newly reached last step (M2)
        await component.Preview({ StepThrough: true, ThroughStep: 2 });
        expect(component.SelectedTrace?.StepID).toBe('review');

        // Clicking a path keeps the Test Run switcher visible (M1)
        component.SelectPath('path');
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(root.querySelector('.ws-drawer-switch')?.textContent).toContain('Test Run');

        // Dirty edits flush before OpenInWorkflows emits (M5)
        component.Rename('ICF Updated');
        const nav = vi.fn();
        component.OpenInWorkflowsRequested.subscribe(nav);
        await component.OpenInWorkflows();
        expect(session.Save).toHaveBeenCalledOnce();
        expect(nav).toHaveBeenCalledOnce();
    });

    it('opens read-only live workflow for non-admin viewers with Safe Preview and Clone to Edit', async () => {
        const liveDraft = CreateWorkflowDraft({ Name: 'Quarterly Brief', Status: 'Active' });
        liveDraft.StepsByID = {
            brief: { StepType: 'Prompt', Name: 'Brief', StartingStep: true, OwnedPromptID: 'owned-p1', PromptText: 'Draft summary.' },
            review: { StepType: 'Human', Name: 'Approve', StartingStep: false },
        };
        liveDraft.PathsByID = { p1: { OriginStepID: 'brief', DestinationStepID: 'review', Sequence: 0, Priority: 0 } };
        const emptyClone = CreateWorkflowDraft({ Name: 'Quarterly Brief (Copy)', TypeID: 'flow-type', BaseAgentID: 'base-tmpl', Status: 'Disabled' });
        const cloneVersion = { VersionID: 'v-clone-1', Number: 1, Draft: emptyClone, Published: false, AgentID: null };
        const room = {
            Connect: vi.fn().mockResolvedValue(undefined), SetContent: vi.fn(), SetActiveBlock: vi.fn(), Destroy: vi.fn(),
            AdoptOutOfBandCommittedContent: vi.fn(), CollaboratorsChanged$: new Subject(), RemoteContent$: new Subject(),
            VersionSaved$: new Subject(), MergeConflict$: new Subject(),
        };
        const session = {
            OpenDraft: vi.fn()
                .mockResolvedValueOnce({
                    ArtifactID: '', ArtifactVersionID: '', ContentHash: 'live-hash', Draft: liveDraft,
                    ReadOnly: true, CanEdit: false, CanPreview: true, CanClone: true,
                })
                .mockResolvedValueOnce({
                    ArtifactID: 'cloned-art', ArtifactVersionID: 'v-clone-1', ContentHash: 'clone-hash', Draft: emptyClone,
                    ReadOnly: false, CanEdit: true, CanPreview: true, CanClone: true,
                }),
            Latest: vi.fn().mockResolvedValue(cloneVersion),
            Save: vi.fn().mockImplementation(async (_id, doc) => ({
                VersionID: 'v-clone-2', Number: 2, Draft: doc, Published: false, AgentID: null,
            })),
            Preview: vi.fn().mockResolvedValue({
                Status: 'NeedsAIConsent', UnpinnedAIStepIDs: ['brief'], Trace: [], EstimatedCostUSD: 0.02, ActualCostUSD: 0,
            }),
            Room: vi.fn().mockReturnValue(room),
            Prompts: vi.fn().mockResolvedValue([]),
            RebaseDraft: vi.fn(),
            PreparePublish: vi.fn(),
            Publish: vi.fn(),
        };
        TestBed.configureTestingModule({ imports: [WorkflowStudioModule] });
        TestBed.overrideComponent(WorkflowStudioComponent, { set: { providers: [{ provide: WorkflowStudioSessionService, useValue: session }] } });
        const fixture = TestBed.createComponent(WorkflowStudioComponent);
        fixture.componentRef.setInput('Provider', CreateFakeProvider());
        fixture.componentRef.setInput('AgentID', 'agent-ro');
        const component = fixture.componentInstance;
        const root: HTMLElement = fixture.nativeElement;
        fixture.detectChanges();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();

        expect(component.ReadOnly).toBe(true);
        expect(component.CanWrite).toBe(false);
        expect(component.CanPreview).toBe(true);
        expect(component.CanCloneReadOnly).toBe(true);
        expect(component.Error).toBe('');
        expect(session.Latest).not.toHaveBeenCalled();
        expect(session.Room).not.toHaveBeenCalled();
        expect(root.textContent).toContain('Read-only');
        expect(root.textContent).toContain('Clone to Edit');
        expect(root.textContent).not.toContain('Publish');

        // Safe Preview works by AgentID in read-only mode without saving or offering paid AI budget
        await component.Preview();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(session.Preview).toHaveBeenCalledWith(expect.objectContaining({
            AgentID: 'agent-ro',
            AllowAIExecution: false,
            MaxBudgetUSD: 0,
        }));
        expect(session.Save).not.toHaveBeenCalled();
        expect(root.textContent).toContain('Use Sample Fixtures');
        expect(root.textContent).not.toContain('Run with AI Budget');

        // Clone to Edit creates an editable draft copy, strips OwnedPromptID, and transitions out of read-only
        const clonedEvents: unknown[] = [];
        component.DraftCloned.subscribe((e) => clonedEvents.push(e));
        await component.CloneToEdit();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(session.OpenDraft).toHaveBeenLastCalledWith({ Name: 'Quarterly Brief (Copy)' });
        expect(session.Save).toHaveBeenCalledOnce();
        const savedDoc = session.Save.mock.calls[0][1];
        expect(savedDoc.Agent.Name).toBe('Quarterly Brief (Copy)');
        expect(savedDoc.Agent.Status).toBe('Disabled');
        expect(savedDoc.StepsByID.brief.OwnedPromptID).toBeUndefined();
        expect(savedDoc.StepsByID.brief.PromptText).toBe('Draft summary.');
        expect(component.ReadOnly).toBe(false);
        expect(component.CanWrite).toBe(true);
        expect(component.ArtifactID).toBe('cloned-art');
        expect(clonedEvents).toHaveLength(1);
    });
});
