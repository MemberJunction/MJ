import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { BuildDiagramScene } from '@memberjunction/diagram-core';
import {
    ReadWorkflowDraftMap,
    WriteWorkflowDraftMap,
    type WorkflowMapValue,
} from '@memberjunction/ai-core-plus';
import {
    ApplyWorkflowDraftOperation,
    CreateWorkflowDraft,
    type WorkflowDraftDocument,
    type WorkflowObject,
} from '@memberjunction/workflow-studio-core';
import { ProjectWorkflowToDiagram } from '@memberjunction/workflow-studio-core/diagram';
import { WorkflowStudioComponent, type WorkflowExportCompletedEvent, type WorkflowVisualSuggestionItem } from './workflow-studio.component';
import { WorkflowStudioModule } from './workflow-studio.module';
import { WorkflowStudioSessionService } from './workflow-studio-session.service';

afterEach(() => {
    vi.restoreAllMocks();
});

function setupVisualStudio(options?: {
    configuration?: string | null;
    roomSuggestions?: Map<string, string>;
    reviewSuggestion?: ReturnType<typeof vi.fn>;
}) {
    const remote = new Subject<string>();
    const suggestionsChanged = new Subject<void>();
    const roomSuggestions = options?.roomSuggestions ?? new Map<string, string>();
    const peers = new Subject<Array<{ IsAgent: boolean; AgentPhase?: string; AgentLocation?: { Domain: string; StepID?: string; ElementID?: string } }>>();
    const room = {
        Connect: vi.fn().mockResolvedValue(undefined),
        SetContent: vi.fn(),
        SetActiveBlock: vi.fn(),
        Destroy: vi.fn(),
        AdoptOutOfBandCommittedContent: vi.fn(),
        GetSharedSuggestionsRaw: vi.fn(() => roomSuggestions),
        CollaboratorsChanged$: peers,
        RemoteContent$: remote,
        SuggestionsChanged$: suggestionsChanged,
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
    const version = {
        VersionID: 'v1',
        Number: 1,
        Draft: draft,
        Published: false,
        AgentID: null,
        Configuration: options?.configuration ?? null,
    };
    const reviewSuggestion = options?.reviewSuggestion ?? vi.fn().mockResolvedValue({
        HandledByServer: false,
        Success: false,
    });
    const session = {
        Prompts: vi.fn().mockResolvedValue([]),
        Actions: vi.fn().mockResolvedValue([]),
        Room: vi.fn().mockReturnValue(room),
        Latest: vi.fn().mockResolvedValue(version),
        ReviewSuggestion: reviewSuggestion,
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
            Configuration: version.Configuration,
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
    return {
        fixture,
        component: fixture.componentInstance,
        root: fixture.nativeElement as HTMLElement,
        session,
        room,
        peers,
        remote,
        suggestionsChanged,
        roomSuggestions,
        reviewSuggestion,
    };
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

        // F-7 verification: clicking the Error tint swatch persists AccentToken + Tone, projects Tone, and tints rendered scene.
        const projectedBeforeTint = ProjectWorkflowToDiagram(component.Document!, { SafeLabelsOnly: false });
        const sceneBeforeTint = BuildDiagramScene(projectedBeforeTint).Annotations.find((a) => a.ID === component.AnnotationID);
        const errorSwatch = root.querySelector<HTMLButtonElement>('.ws-decor-inspector button[aria-label="Tint Error"]')!;
        expect(errorSwatch).not.toBeNull();
        errorSwatch.click();
        fixture.detectChanges();
        expect(component.SelectedAnnotation?.AccentToken).toBe('var(--mj-status-error)');
        expect(component.SelectedAnnotation?.Tone).toBe('error');
        const projectedAfterTint = ProjectWorkflowToDiagram(component.Document!, { SafeLabelsOnly: false });
        const projectedAnn = projectedAfterTint.Annotations?.find((a) => a.ID === component.AnnotationID);
        expect(projectedAnn?.Tone).toBe('error');
        const sceneAnn = BuildDiagramScene(projectedAfterTint).Annotations.find((a) => a.ID === component.AnnotationID);
        expect(sceneAnn?.Tone).toBe('error');
        expect(sceneAnn?.Paths[0]?.Fill).not.toBe(sceneBeforeTint?.Paths[0]?.Fill);
        expect(sceneAnn?.Paths[0]?.Stroke).not.toBe(sceneBeforeTint?.Paths[0]?.Stroke);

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
        await component.ReviewVisualSuggestion('sug-stale', 'accept');
        expect(component.Error).toContain('stale');
        expect(component.PendingSuggestions.find((s) => s.SuggestionID === 'sug-stale')?.Status).toBe('Pending');

        // Suggestion with mismatched ExpectedRevision WITHOUT IsStale:true must STILL be rejected (F-6).
        component.Error = '';
        component.PendingSuggestions = [
            ...component.PendingSuggestions,
            {
                SuggestionID: 'sug-rev-mismatch',
                Title: 'Outdated Revision Move',
                AuthorName: 'Agent Manager',
                Status: 'Pending',
                Operation: {
                    ExpectedRevision: component.Document!.Revision + 5,
                    Type: 'set_visual_direction',
                    Direction: 'LR',
                },
            },
        ];
        fixture.detectChanges();
        await component.ReviewVisualSuggestion('sug-rev-mismatch', 'accept');
        expect(component.Error.toLowerCase()).toContain('stale');
        expect(component.EffectiveSuggestions.find((s) => s.SuggestionID === 'sug-rev-mismatch')?.Status).toBe('Pending');

        // Fresh visual suggestion applies cleanly and marks Accepted.
        component.Error = '';
        await component.ReviewVisualSuggestion('sug-1', 'accept');
        expect(component.Document?.VisualGroupsByID?.governance?.Label).toBe('Governance Review');
        expect(component.EffectiveSuggestions.find((s) => s.SuggestionID === 'sug-1')?.Status).toBe('Accepted');
        expect(component.Dirty).toBe(true);
    });

    it('hydrates persisted Configuration.suggestions and live room suggestions, persists accept/reject via server review, and fails closed on server rejection (F-6)', async () => {
        const persistedConfig = JSON.stringify({
            suggestions: [
                {
                    SuggestionID: 'sugg-persisted-1',
                    Domain: 'workflow',
                    Anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'intake' },
                    OriginalSlice: '{"X":0,"Y":0}',
                    ProposedReplacement: JSON.stringify({
                        tool: 'upsert_visual_group',
                        input: {
                            GroupID: 'phase-audit',
                            Group: {
                                Kind: 'group',
                                Label: 'ICF Audit Phase',
                                Position: { X: 40, Y: 40 },
                                Size: { Width: 360, Height: 220 },
                            },
                        },
                    }),
                    Rationale: 'Group intake into ICF Audit Phase',
                    AuthorName: 'Agent Manager',
                    Status: 'Pending',
                },
            ],
        });

        const reviewSpy = vi.fn().mockResolvedValueOnce({
            HandledByServer: true,
            Success: false,
            ErrorCode: 'STALE_REVISION',
            ErrorMessage: 'Server detected stale workflow revision.',
        }).mockResolvedValueOnce({
            HandledByServer: true,
            Success: true,
            Status: 'Accepted',
            VersionSaved: true,
            VersionID: 'v2',
            VersionNumber: 2,
        });

        const { fixture, component, root, roomSuggestions, suggestionsChanged } = setupVisualStudio({
            configuration: persistedConfig,
            reviewSuggestion: reviewSpy,
        });
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        fixture.detectChanges();

        // Persisted suggestion hydrates automatically WITHOUT setting @Input() PendingSuggestions!
        expect(component.PendingVisualSuggestionsCount).toBe(1);
        expect(root.querySelector('[data-ws-suggest-btn]')?.textContent).toContain('Suggest (1)');
        component.SwitchDrawerPanel('Visual Review');
        fixture.detectChanges();
        expect(root.querySelector('.ws-visual-review')?.textContent).toContain('Group intake into ICF Audit Phase');

        // Live room suggestion arrival also hydrates immediately.
        roomSuggestions.set(
            'sugg-room-2',
            JSON.stringify({
                SuggestionID: 'sugg-room-2',
                Domain: 'workflow',
                Anchor: { domain: 'workflow', pageId: 'flow', elementKind: 'step', elementId: 'review' },
                OriginalSlice: 'Claire Dubois Panel Review',
                ProposedReplacement: JSON.stringify({
                    tool: 'upsert_visual_annotation',
                    input: {
                        AnnotationID: 'note-room',
                        Annotation: {
                            Kind: 'sticky',
                            Text: 'Live room sticky',
                            Position: { X: 420, Y: 120 },
                            Size: { Width: 180, Height: 90 },
                        },
                    },
                }),
                Rationale: 'Add live room note',
                AuthorName: 'Agent Manager',
                Status: 'Pending',
            }),
        );
        suggestionsChanged.next();
        fixture.detectChanges();
        expect(component.PendingVisualSuggestionsCount).toBe(2);

        const reviewedEvents: Array<{ SuggestionID: string; Decision: 'accept' | 'reject' }> = [];
        component.VisualSuggestionReviewed.subscribe((e) => reviewedEvents.push(e));

        // 1. Server rejection fails closed: draft unchanged, suggestion remains Pending.
        await component.ReviewVisualSuggestion('sugg-persisted-1', 'accept');
        expect(reviewSpy).toHaveBeenCalledTimes(1);
        expect(component.Error).toContain('Server detected stale workflow revision');
        expect(component.Document?.VisualGroupsByID?.['phase-audit']).toBeUndefined();
        expect(component.EffectiveSuggestions.find((s) => s.SuggestionID === 'sugg-persisted-1')?.Status).toBe('Pending');
        expect(reviewedEvents).toHaveLength(0);

        // 2. Server acceptance applies draft, adopts saved version, marks Accepted, and emits VisualSuggestionReviewed.
        component.Error = '';
        await component.ReviewVisualSuggestion('sugg-persisted-1', 'accept');
        expect(reviewSpy).toHaveBeenCalledTimes(2);
        expect(component.Document?.VisualGroupsByID?.['phase-audit']?.Label).toBe('ICF Audit Phase');
        expect(component.Version?.VersionID).toBe('v2');
        expect(component.Dirty).toBe(false);
        expect(component.EffectiveSuggestions.find((s) => s.SuggestionID === 'sugg-persisted-1')?.Status).toBe('Accepted');
        // Only the live room suggestion (`sugg-room-2`) remains Pending.
        expect(component.PendingVisualSuggestionsCount).toBe(1);
        expect(reviewedEvents).toEqual([{ SuggestionID: 'sugg-persisted-1', Decision: 'accept' }]);

        // 3. Subsequent visual edits MUST NOT resurrect the accepted suggestion from cached Version.Configuration.
        component.SetWorkflowDirection('LR');
        fixture.detectChanges();
        expect(component.PendingVisualSuggestionsCount).toBe(1);
        expect(component.EffectiveSuggestions.find((s) => s.SuggestionID === 'sugg-persisted-1')?.Status).toBe('Accepted');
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

    it('reaches the collaboration room on first-visual undo while preserving a collaborator step and clears undo stacks on refresh and conflict resolution (F-1, F-4)', async () => {
        const createFakeSharedMap = () => {
            const store = new Map<string, WorkflowMapValue>();
            return {
                get size() { return store.size; },
                keys() { return store.keys(); },
                get(key: string) { return store.get(key); },
                set(key: string, value: WorkflowMapValue) { store.set(key, value); },
                delete(key: string) { store.delete(key); },
                toJSON(): WorkflowObject {
                    const out: WorkflowObject = {};
                    for (const [k, v] of store.entries()) {
                        out[k] = typeof v === 'object' && v !== null && 'toJSON' in v && typeof v.toJSON === 'function'
                            ? v.toJSON()
                            : (v as WorkflowObject[string]);
                    }
                    return out;
                },
            };
        };

        const remote = new Subject<string>();
        const room = {
            Connect: vi.fn().mockResolvedValue(undefined),
            SetContent: vi.fn(),
            SetActiveBlock: vi.fn(),
            Destroy: vi.fn(),
            AdoptOutOfBandCommittedContent: vi.fn(),
            GetSharedSuggestionsRaw: vi.fn(() => new Map<string, string>()),
            CollaboratorsChanged$: new Subject(),
            RemoteContent$: remote,
            SuggestionsChanged$: new Subject<void>(),
            VersionSaved$: new Subject(),
            MergeConflict$: new Subject(),
        };
        const initialDraft: WorkflowDraftDocument = CreateWorkflowDraft({ Name: 'ICF Artisan Certification Flow' });
        initialDraft.StepsByID = {
            intake: { Name: 'Evidence Intake', StepType: 'Human', StartingStep: true },
            review: { Name: 'Claire Dubois Panel Review', StepType: 'Human', StartingStep: false },
        };
        initialDraft.PathsByID = {
            route: { OriginStepID: 'intake', DestinationStepID: 'review', Sequence: 0, Priority: 0 },
        };
        const latestSpy = vi.spyOn(WorkflowStudioSessionService.prototype, 'Latest').mockResolvedValue({
            VersionID: 'v1',
            Number: 1,
            Draft: initialDraft,
            Published: false,
            AgentID: null,
            Configuration: null,
        });
        vi.spyOn(WorkflowStudioSessionService.prototype, 'Room').mockReturnValue(room as unknown as ReturnType<WorkflowStudioSessionService['Room']>);
        vi.spyOn(WorkflowStudioSessionService.prototype, 'Prompts').mockResolvedValue([]);
        vi.spyOn(WorkflowStudioSessionService.prototype, 'Actions').mockResolvedValue([]);

        // Mount WorkflowStudioModule without overrideComponent so AOT-compiled <mj-flow-agent-editor>
        // and <mj-diagram-canvas> instantiate live inside WorkflowStudioComponent.
        TestBed.configureTestingModule({ imports: [WorkflowStudioModule] });
        const fixture = TestBed.createComponent(WorkflowStudioComponent);
        fixture.componentRef.setInput('Provider', CreateFakeProvider());
        fixture.componentRef.setInput('ArtifactID', 'icf-cert');
        fixture.detectChanges();
        const component = fixture.componentInstance;
        const root: HTMLElement = fixture.nativeElement;
        const session = { Latest: latestSpy };
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        await fixture.whenStable();
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();

        // Back room.SetContent with the real WriteWorkflowDraftMap codec on a shared Y.Map equivalent.
        const roomRoot = createFakeSharedMap();
        WriteWorkflowDraftMap(roomRoot, JSON.stringify(component.Document!), createFakeSharedMap);
        room.SetContent.mockImplementation((content: string) => {
            WriteWorkflowDraftMap(roomRoot, content, createFakeSharedMap);
        });

        const flowEditor = component['flowEditor']!;
        expect(flowEditor).toBeTruthy();
        expect(component.DraftHistoryKey).toBe('artifact:icf-cert');
        expect(flowEditor.CanUndoDraft).toBe(false);

        // 1. User A adds their very first sticky note (draft started with no visual roots).
        component.AddVisualElement('sticky');
        fixture.detectChanges();
        const noteId = Object.keys(component.Document!.VisualAnnotationsByID ?? {})[0]!;
        expect(noteId).toBeTruthy();
        expect(flowEditor.CanUndoDraft).toBe(true);
        expect(JSON.parse(ReadWorkflowDraftMap(roomRoot)!).VisualAnnotationsByID?.[noteId]).toBeDefined();

        // 2. Collaborator B adds step 'collab_c' to the room; room broadcasts merged draft to User A.
        const collabDoc = ApplyWorkflowDraftOperation(
            JSON.parse(ReadWorkflowDraftMap(roomRoot)!) as WorkflowDraftDocument,
            {
                ExpectedRevision: component.Document!.Revision,
                Type: 'add_step',
                StepID: 'collab_c',
                Step: { Name: 'Collaborator Step C', StepType: 'Human', StartingStep: false },
            },
        );
        WriteWorkflowDraftMap(roomRoot, JSON.stringify(collabDoc), createFakeSharedMap);
        remote.next(ReadWorkflowDraftMap(roomRoot)!);
        fixture.detectChanges();

        expect(component.Document!.StepsByID['collab_c']?.Name).toBe('Collaborator Step C');
        expect(component.Document!.VisualAnnotationsByID?.[noteId]).toBeDefined();

        // 3. User A presses the real canvas toolbar Undo button.
        const undoBtn = root.querySelector<HTMLButtonElement>('[data-tool-id="undo"]')!;
        expect(undoBtn).not.toBeNull();
        expect(undoBtn.disabled).toBe(false);
        undoBtn.click();
        fixture.detectChanges();

        // Collaborator B's step 'collab_c' MUST survive, and User A's note MUST be removed from BOTH Studio AND the room!
        expect(component.Document!.StepsByID['collab_c']?.Name).toBe('Collaborator Step C');
        expect(component.Document!.VisualAnnotationsByID).toEqual({});
        const roomAfterUndo = JSON.parse(ReadWorkflowDraftMap(roomRoot)!) as WorkflowDraftDocument;
        expect(roomAfterUndo.StepsByID['collab_c']?.Name).toBe('Collaborator Step C');
        expect(roomAfterUndo.VisualAnnotationsByID).toEqual({});

        // 4. Refresh (new persisted version) clears local undo/redo history.
        component.AddVisualElement('sticky');
        fixture.detectChanges();
        expect(flowEditor.CanUndoDraft).toBe(true);
        const refreshedDraft = ApplyWorkflowDraftOperation(component.Document!, {
            ExpectedRevision: component.Document!.Revision,
            Type: 'set_agent_fields',
            Changes: { Description: 'Server refresh description' },
        });
        session.Latest.mockResolvedValueOnce({
            VersionID: 'v2-refresh',
            Number: 2,
            Draft: refreshedDraft,
            Published: false,
            AgentID: null,
            Configuration: null,
        });
        await component.Refresh();
        fixture.detectChanges();
        expect(flowEditor.CanUndoDraft).toBe(false);
        expect(flowEditor.CanRedoDraft).toBe(false);

        // 5. Conflict resolution clears local undo/redo history.
        component.Rename('Local Conflict Title');
        fixture.detectChanges();
        expect(flowEditor.CanUndoDraft).toBe(true);
        const conflictingRemote = ApplyWorkflowDraftOperation(refreshedDraft, {
            ExpectedRevision: refreshedDraft.Revision,
            Type: 'set_agent_fields',
            Changes: { Name: 'Remote Conflict Title' },
        });
        remote.next(JSON.stringify(conflictingRemote));
        fixture.detectChanges();
        expect(component.Conflict).not.toBeNull();
        component.Resolve(true);
        fixture.detectChanges();
        expect(flowEditor.CanUndoDraft).toBe(false);
        expect(flowEditor.CanRedoDraft).toBe(false);
    });

    it('PR1-M07 C5-2: server-stamped ExpectedRevisionHash on a persisted suggestion is NOT falsely marked Stale, keeps Accept enabled, and calls ReviewSuggestion without ProposedContent', async () => {
        const serverStampedHash = 'a'.repeat(64);
        const persistedConfig = JSON.stringify({
            suggestions: [
                {
                    SuggestionID: 'sugg-server-stamped-1',
                    Domain: 'workflow',
                    Status: 'Pending',
                    AuthorName: 'Claire Dubois',
                    Rationale: 'Shift intake right',
                    ExpectedRevisionHash: serverStampedHash,
                    ProposedReplacement: JSON.stringify({
                        tool: 'set_visual_geometry',
                        input: { StepID: 'intake', Geometry: { Position: { X: 280, Y: 110 } } },
                    }),
                },
            ],
        });
        const reviewSpy = vi.fn().mockResolvedValue({
            HandledByServer: true,
            Success: true,
            Status: 'Accepted',
            VersionSaved: true,
            VersionID: 'v2',
            VersionNumber: 2,
        });
        const { fixture, component, root } = setupVisualStudio({
            configuration: persistedConfig,
            reviewSuggestion: reviewSpy,
        });
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        // Wait for async local revision hash to compute (different from serverStampedHash)
        await vi.waitFor(() => expect((component as unknown as { currentRevisionHash: string | null }).currentRevisionHash).toBeTruthy());
        fixture.detectChanges();

        component.SwitchDrawerPanel('Visual Review');
        fixture.detectChanges();

        const found = component.EffectiveSuggestions.find((s) => s.SuggestionID === 'sugg-server-stamped-1');
        expect(found).toBeDefined();
        expect(found!.IsStale).not.toBe(true);

        const acceptBtn = root.querySelector('[data-ws-accept-sugg="sugg-server-stamped-1"]') as HTMLButtonElement | null;
        if (acceptBtn) {
            expect(acceptBtn.disabled).toBe(false);
        }

        await component.ReviewVisualSuggestion('sugg-server-stamped-1', 'accept');
        expect(reviewSpy).toHaveBeenCalledTimes(1);
        const callArgs = reviewSpy.mock.calls[0] as unknown[];
        expect(callArgs[1]).toBe('sugg-server-stamped-1');
        expect(callArgs[2]).toBe('accept');
        const opts = (callArgs[3] ?? {}) as Record<string, unknown>;
        expect(opts['ExpectedRevisionHash']).toBe(serverStampedHash);
        expect(opts['ProposedContent']).toBeUndefined();
    });

    it('edits connector pill label from the Path inspector via set_visual_edge and clears it when the path condition changes (PR1-M08 F-2)', async () => {
        const { fixture, component, root } = setupVisualStudio();
        await vi.waitFor(() => expect(component.Busy).toBe(''));
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();

        component.SetMode('pro');
        component.SelectPath('route');
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();

        const labelInput = root.querySelector<HTMLInputElement>('[aria-label="Connector label"]')!;
        expect(labelInput).not.toBeNull();
        expect(labelInput.value).toBe('');

        // Author a crisp pill label via the Studio Path inspector (issues set_visual_edge)
        labelInput.value = 'High Confidence';
        labelInput.dispatchEvent(new Event('change'));
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();
        expect(component.Document?.VisualEdgesByID?.route?.Label).toBe('High Confidence');
        expect(ProjectWorkflowToDiagram(component.Document!, { SafeLabelsOnly: false }).Edges.find((e) => e.ID === 'route')?.Label).toBe('High Confidence');

        // Edit the path's Condition via raw expression -> stale Label is deleted and inspector input clears
        const rawBtn = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Raw expression')!;
        rawBtn.click();
        const exprArea = root.querySelector<HTMLTextAreaElement>('[aria-label="Expression"]')!;
        exprArea.value = 'payload.totallyDifferent === true';
        exprArea.dispatchEvent(new Event('change'));
        fixture.changeDetectorRef.markForCheck();
        fixture.detectChanges();

        expect(component.Document?.PathsByID.route.Condition).toBe('payload.totallyDifferent === true');
        expect(component.Document?.VisualEdgesByID?.route?.Label).toBeUndefined();
        const refreshedInput = root.querySelector<HTMLInputElement>('[aria-label="Connector label"]')!;
        expect(refreshedInput.value).toBe('');
        const projectedEdge = ProjectWorkflowToDiagram(component.Document!, { SafeLabelsOnly: false, StudioMode: 'pro' }).Edges.find((e) => e.ID === 'route');
        expect(projectedEdge?.Label).not.toBe('High Confidence');
        expect(projectedEdge?.Label).toContain('payload.totallyDifferent');
    });
});
