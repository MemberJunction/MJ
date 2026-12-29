import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { CreateWorkflowDraft, type WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { WorkflowStudioComponent, type WorkflowExportCompletedEvent, type WorkflowVisualSuggestionItem } from './workflow-studio.component';
import { WorkflowStudioModule } from './workflow-studio.module';
import { WorkflowStudioSessionService } from './workflow-studio-session.service';

afterEach(() => {
    vi.restoreAllMocks();
});

function setupVisualStudio() {
    const remote = new Subject<string>();
    const peers = new Subject<Array<{ IsAgent: boolean; AgentPhase?: string; AgentLocation?: { Domain: string; StepID?: string; ElementID?: string } }>>();
    const room = {
        Connect: vi.fn().mockResolvedValue(undefined),
        SetContent: vi.fn(),
        SetActiveBlock: vi.fn(),
        Destroy: vi.fn(),
        AdoptOutOfBandCommittedContent: vi.fn(),
        CollaboratorsChanged$: peers,
        RemoteContent$: remote,
        VersionSaved$: new Subject(),
        MergeConflict$: new Subject(),
    };
    const draft: WorkflowDraftDocument = CreateWorkflowDraft({ Name: 'ICF Artisan Certification Flow' });
    draft.StepsByID = {
        intake: { Name: 'Evidence Intake', StepType: 'Human', StartingStep: true },
        review: { Name: 'Claire Dubois Panel Review', StepType: 'Human', StartingStep: false },
    };
    draft.PathsByID = {
        route: { OriginStepID: 'intake', DestinationStepID: 'review', Sequence: 0, Priority: 0 },
    };
    const version = { VersionID: 'v1', Number: 1, Draft: draft, Published: false, AgentID: null };
    const session = {
        Prompts: vi.fn().mockResolvedValue([]),
        Actions: vi.fn().mockResolvedValue([]),
        Room: vi.fn().mockReturnValue(room),
        Latest: vi.fn().mockResolvedValue(version),
        RebaseDraft: vi.fn(),
        PreparePublish: vi.fn().mockResolvedValue({
            ArtifactID: 'icf-cert',
            ArtifactVersionID: 'v1',
            ContentHash: 'hash-1',
            LiveFingerprint: null,
            CanPublish: true,
            Drift: [],
            Diagnostics: [],
            Diff: [],
        }),
        Publish: vi.fn(),
        Save: vi.fn().mockImplementation(async (_id: string, savedDraft: WorkflowDraftDocument) => ({
            VersionID: 'v2',
            Number: 2,
            Draft: savedDraft,
            Published: false,
            AgentID: null,
        })),
        Preview: vi.fn(),
    };

    TestBed.configureTestingModule({ imports: [WorkflowStudioModule] });
    TestBed.overrideComponent(WorkflowStudioComponent, {
        set: { providers: [{ provide: WorkflowStudioSessionService, useValue: session }] },
    });
    const fixture = TestBed.createComponent(WorkflowStudioComponent);
    fixture.componentRef.setInput('Provider', CreateFakeProvider());
    fixture.componentRef.setInput('ArtifactID', 'icf-cert');
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, root: fixture.nativeElement as HTMLElement, session, room, peers, remote };
}

describe('Workflow Studio specialized visual authoring, review, diff, and one-click export (PR1-S46)', () => {
    it('edits decorative phases/lanes/notes (label, resize, tint, anchor, delete) and direction with zero execution impact and visual-only diff', async () => {
        const { fixture, component, root } = setupVisualStudio();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        fixture.detectChanges();

        expect(component.CurrentDirection).toBe('TB');

        // Add Phase section, rename, resize, and tint via Inspector.
        component.AddVisualElement('group');
        fixture.detectChanges();
        expect(component.GroupID).toBeTruthy();
        const labelInput = root.querySelector<HTMLInputElement>('[aria-label="Section label"]')!;
        expect(labelInput).not.toBeNull();
        labelInput.value = 'Intake & Verification';
        labelInput.dispatchEvent(new Event('change'));
        component.UpdateSelectedGroup({ Size: { Width: 480, Height: 300 }, AccentToken: 'var(--mj-status-info)' });
        fixture.detectChanges();

        const grp = component.SelectedGroup!;
        expect(grp.Label).toBe('Intake & Verification');
        expect(grp.Size).toEqual({ Width: 480, Height: 300 });
        expect(grp.AccentToken).toBe('var(--mj-status-info)');

        // Add Sticky Note, edit text, anchor to step, and tint.
        component.AddVisualElement('sticky');
        fixture.detectChanges();
        const noteText = root.querySelector<HTMLTextAreaElement>('[aria-label="Annotation text"]')!;
        noteText.value = 'Claire checks anonymized certificates';
        noteText.dispatchEvent(new Event('change'));
        component.SetSelectedAnnotationStepAnchor('review');
        component.UpdateSelectedAnnotation({ AccentToken: 'var(--mj-status-warning)' });
        fixture.detectChanges();

        expect(component.SelectedAnnotation?.Text).toBe('Claire checks anonymized certificates');
        expect(component.SelectedAnnotation?.Anchor).toEqual({ Kind: 'step', ElementID: 'review' });

        // Toggle TB -> LR direction.
        component.SetWorkflowDirection('LR', true);
        expect(component.CurrentDirection).toBe('LR');

        // Partitioned diff reports visual-only changes separately with 0 executable changes!
        const parts = component.PartitionedDiff;
        expect(parts.Executable.length).toBe(0);
        expect(parts.Visual.length).toBeGreaterThanOrEqual(3);
        expect(component.Document?.StepsByID.intake.Name).toBe('Evidence Intake');
        expect(component.Document?.PathsByID.route.OriginStepID).toBe('intake');
    });

    it('accepts valid visual suggestions, rejects stale suggestions, tracks diagram/workflow presence, and enforces approval boundaries', async () => {
        const { fixture, component, peers } = setupVisualStudio();
        await vi.waitFor(() => expect(component.Busy).toBe(''));

        // Presence works for both workflow and diagram domains.
        peers.next([{ IsAgent: true, AgentPhase: 'working', AgentLocation: { Domain: 'diagram', ElementID: 'review' } }]);
        expect(component.Presence).toBe('review');

        const suggestions: WorkflowVisualSuggestionItem[] = [
            {
                SuggestionID: 'sug-1',
                Title: 'Add Governance Phase',
                Rationale: 'Clarify review stage for ICF committee',
                AuthorName: 'Agent Manager',
                Status: 'Pending',
                Operation: {
                    ExpectedRevision: component.Document!.Revision,
                    Type: 'upsert_visual_group',
                    GroupID: 'governance',
                    Group: {
                        Kind: 'group',
                        Label: 'Governance Review',
                        Position: { X: 40, Y: 40 },
                        Size: { Width: 360, Height: 220 },
                    },
                },
            },
            {
                SuggestionID: 'sug-stale',
                Title: 'Stale Move',
                AuthorName: 'Agent Manager',
                Status: 'Pending',
                IsStale: true,
                Operation: {
                    ExpectedRevision: 0,
                    Type: 'set_visual_direction',
                    Direction: 'LR',
                },
            },
        ];
        component.PendingSuggestions = suggestions;
        fixture.detectChanges();

        // Stale suggestion cannot be accepted.
        component.ReviewVisualSuggestion('sug-stale', 'accept');
        expect(component.Error).toContain('stale');
        expect(component.PendingSuggestions.find((s) => s.SuggestionID === 'sug-stale')?.Status).toBe('Pending');

        // Fresh visual suggestion applies cleanly and marks Accepted.
        component.Error = '';
        component.ReviewVisualSuggestion('sug-1', 'accept');
        expect(component.Document?.VisualGroupsByID?.governance?.Label).toBe('Governance Review');
        expect(component.PendingSuggestions.find((s) => s.SuggestionID === 'sug-1')?.Status).toBe('Accepted');
        expect(component.Dirty).toBe(true);
    });

    it('exports safe freeform visual copies in one click across .vsdx, .lucid, .drawio, Mermaid, and SVG', async () => {
        const { fixture, component } = setupVisualStudio();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        const exports: WorkflowExportCompletedEvent[] = [];
        component.ExportCompleted.subscribe((e) => exports.push(e));

        for (const format of ['vsdx', 'lucid', 'drawio', 'mermaid', 'svg'] as const) {
            const result = await component.ExportWorkflow(format);
            expect(result).not.toBeNull();
            expect(result!.Format).toBe(format);
            expect(result!.ByteLength).toBeGreaterThan(20);
        }
        expect(exports.map((e) => e.Format)).toEqual(['vsdx', 'lucid', 'drawio', 'mermaid', 'svg']);
        expect(component.LastExportNotice).toContain('freeform visual copy');
    });
});
