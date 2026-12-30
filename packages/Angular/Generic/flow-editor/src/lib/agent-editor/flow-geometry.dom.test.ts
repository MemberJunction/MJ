import { CreateDecorativeElementSlug } from './workflow-diagram-binding';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { UserInfoEngine, type MJAIAgentStepEntity } from '@memberjunction/core-entities';
import {
  ApplyWorkflowDraftOperation,
  CreateWorkflowDraft,
  type WorkflowDiagramOverlay,
  type WorkflowDraftDocument,
} from '@memberjunction/workflow-studio-core';
import { DiagramCanvasComponent } from '../components/diagram-canvas.component';
import { AgentFlowTransformerService } from './agent-flow-transformer.service';
import { DraftConnections, DraftNodes, MoveDraftNodes } from './draft-canvas';
import { FlowAgentEditorComponent } from './flow-agent-editor.component';

afterEach(() => {
  vi.restoreAllMocks();
});

@Component({ selector: 'mj-loading', standalone: true, template: '' })
class StubLoadingComponent {
  @Input() text: unknown;
  @Input() size: unknown;
}

@Component({ selector: 'mj-alert', standalone: true, template: '<ng-content></ng-content>' })
class StubAlertComponent {
  @Input() Variant: unknown;
  @Input() Size: unknown;
  @Input() Title: unknown;
}

@Component({ selector: 'mj-agent-step-list', standalone: true, template: '' })
class StubStepListComponent {
  @Input() Steps: unknown;
  @Input() Paths: unknown;
  @Input() SelectedStepID: unknown;
  @Output() StepClicked = new EventEmitter<unknown>();
}

@Component({ selector: 'mj-flow-editor', standalone: true, template: '<div class="stub-foblex-canvas"></div>' })
class StubFlowEditorComponent {
  @Input() Nodes: unknown;
  @Input() Connections: unknown;
  @Input() NodeTypes: unknown;
  @Input() ViewportKey: unknown;
  @Input() ReadOnly: unknown;
  @Input() ShowMinimap: unknown;
  @Input() ShowPalette: unknown;
  @Input() ShowGrid: unknown;
  @Input() ShowLegend: unknown;
  @Input() ShowStatusBar: unknown;
  @Input() ShowToolbar: unknown;
  @Input() ToolbarVisibility: unknown;
  @Input() AutoLayoutDirection: unknown;
  @Input() RoutingStyle: unknown;
  @Output() NodeSelected = new EventEmitter<unknown>();
  @Output() NodeAdded = new EventEmitter<unknown>();
  @Output() NodeRemoved = new EventEmitter<unknown>();
  @Output() NodeQuickAddClicked = new EventEmitter<unknown>();
  @Output() ConnectionCreated = new EventEmitter<unknown>();
  @Output() ConnectionRemoved = new EventEmitter<unknown>();
  @Output() ConnectionReassigned = new EventEmitter<unknown>();
  @Output() ConnectionSelected = new EventEmitter<unknown>();
  @Output() NodesChanged = new EventEmitter<unknown>();
  @Output() ConnectionsChanged = new EventEmitter<unknown>();
  @Output() GridToggled = new EventEmitter<unknown>();
  @Output() MinimapToggled = new EventEmitter<unknown>();
  @Output() LegendToggled = new EventEmitter<unknown>();
  @Output() LayoutDirectionChanged = new EventEmitter<unknown>();
  @Output() RoutingStyleChanged = new EventEmitter<unknown>();
}

@Component({ selector: 'mj-agent-properties-panel', standalone: true, template: '' })
class StubAgentPropertiesPanelComponent {
  @Input() Step: unknown;
  @Input() SelectedConnection: unknown;
  @Input() PathEntity: unknown;
  @Input() ReadOnly: unknown;
  @Input() Actions: unknown;
  @Input() Prompts: unknown;
  @Input() Agents: unknown;
  @Input() AllSteps: unknown;
  @Input() AllPaths: unknown;
  @Input() DecisionModelTypeID: unknown;
  @Input() RunProblems: unknown;
  @Output() StepChanged = new EventEmitter<unknown>();
  @Output() PathChanged = new EventEmitter<unknown>();
  @Output() DeleteStepRequested = new EventEmitter<unknown>();
  @Output() DeletePathRequested = new EventEmitter<unknown>();
  @Output() CloseRequested = new EventEmitter<unknown>();
}

function createDraftFixture(): WorkflowDraftDocument {
  const draft = CreateWorkflowDraft({ Name: 'ICF Member Renewal Flow' });
  draft.StepsByID = {
    intake: { Name: 'Intake Renewal', StepType: 'Human', StartingStep: true },
    decision: { Name: 'Check Engagement', StepType: 'Decision', StartingStep: false },
  };
  draft.PathsByID = {
    p1: {
      OriginStepID: 'intake',
      DestinationStepID: 'decision',
      Priority: 0,
      Sequence: 0,
      Description:
        'Forward the complete International Cheese Foundation member renewal dossier directly into the automated engagement score threshold check without bypassing audit logging',
    },
  };
  return draft;
}

describe('FlowAgentEditor unified geometry, TB preference isolation, and decorative palette (PR1-S45)', () => {
  it('routes DraftNodes, MoveDraftNodes, and AgentFlowTransformerService.ApplyNodePosition through the single geometry writer', () => {
    const draft = createDraftFixture();
    const nodes = DraftNodes(draft, [], null, null);
    expect(nodes.length).toBe(2);
    // Unpositioned draft computes TB vertical layout without mutating the source draft.
    expect(draft.VisualNodesByID).toBeUndefined();
    expect(draft.StepsByID.intake.PositionX).toBeUndefined();

    // Concise edge pill fix: 120+ char unconditional description never renders as a huge connector pill.
    const conns = DraftConnections(draft, false);
    expect(conns[0]?.Label).toBeUndefined();
    expect(conns[0]?.LabelDetail).toContain('International Cheese Foundation member renewal dossier');

    // Moving nodes writes both VisualNodesByID and legacy PositionX/Y mirrors in ONE revision.
    nodes[0]!.Position = { X: 142.4, Y: 88.6 };
    const moved = MoveDraftNodes(draft, nodes);
    expect(moved.Revision).toBe(draft.Revision + 1);
    expect(moved.VisualNodesByID?.intake?.Position).toEqual({ X: 142, Y: 89 });
    expect(moved.StepsByID.intake.PositionX).toBe(142);
    expect(moved.StepsByID.intake.PositionY).toBe(89);

    // Transformer ApplyNodePosition delegates rounding/validation to ApplyWorkflowNodeGeometry.
    const transformer = new AgentFlowTransformerService();
    const fakeStep = {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Claire Step',
      StepType: 'Human',
      Status: 'Active',
      StartingStep: true,
      PositionX: 0,
      PositionY: 0,
      Width: 220,
      Height: 100,
    } as unknown as MJAIAgentStepEntity;

    transformer.ApplyNodePosition(fakeStep, {
      ID: fakeStep.ID,
      Type: 'Human',
      Label: 'Claire Step',
      Status: 'default',
      Position: { X: 310.7, Y: 190.2 },
      Size: { Width: 256.4, Height: 104.6 },
      Ports: [],
    });
    expect(fakeStep.PositionX).toBe(311);
    expect(fakeStep.PositionY).toBe(190);
    expect(fakeStep.Width).toBe(256);
    expect(fakeStep.Height).toBe(105);

    // Overlay-first read takes authored overlay over legacy entity columns.
    const overlay: WorkflowDiagramOverlay = {
      SchemaVersion: 1,
      Direction: 'TB',
      NodesByStepID: {
        [fakeStep.ID]: { Position: { X: 480, Y: 220 }, Size: { Width: 270, Height: 110 } },
      },
      EdgesByPathID: {},
      GroupsByID: {},
      AnnotationsByID: {},
    };
    const projected = transformer.StepToNode(fakeStep, [], [], [], overlay);
    expect(projected.Position).toEqual({ X: 480, Y: 220 });
    expect(projected.Size).toEqual({ Width: 270, Height: 110 });
  });

  it('defaults drafts to TB, isolates draft direction from saved/late horizontal view prefs, and mounts unified diagram canvas with decorative palette', () => {
    const getSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'GetSetting')
      .mockReturnValue(JSON.stringify({ layoutDirection: 'horizontal', minimap: true }));
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {});

    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        DiagramCanvasComponent,
        StubLoadingComponent,
        StubAlertComponent,
        StubStepListComponent,
        StubFlowEditorComponent,
        StubAgentPropertiesPanelComponent,
      ],
      declarations: [FlowAgentEditorComponent],
    });

    const fixture = TestBed.createComponent(FlowAgentEditorComponent);
    const comp = fixture.componentInstance;
    const draft = createDraftFixture();
    const emitted: WorkflowDraftDocument[] = [];
    comp.DraftDocumentChange.subscribe((next) => emitted.push(next));

    fixture.componentRef.setInput('DraftDocument', draft);
    fixture.componentRef.setInput('EditMode', true);
    fixture.detectChanges();

    // Draft ignores saved horizontal preference and resolves to TB ('vertical').
    expect(getSettingSpy).toHaveBeenCalled();
    expect(comp.EffectiveWorkflowDirection).toBe('TB');
    expect(comp.EffectiveLayoutDirection).toBe('vertical');

    // Late async preference arrival cannot overwrite draft direction.
    comp.ReloadViewPreferences();
    expect(comp.EffectiveWorkflowDirection).toBe('TB');
    expect(comp.EffectiveLayoutDirection).toBe('vertical');

    // Renders unified <mj-diagram-canvas> (NOT parallel <mj-flow-editor>).
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('mj-diagram-canvas')).not.toBeNull();
    expect(root.querySelector('.stub-foblex-canvas')).toBeNull();

    // Place decorative Section Box, Swimlane, Sticky Note, Callout, and Text Label (0 execution impact).
    for (const kind of ['group', 'swimlane', 'sticky', 'callout', 'label'] as const) {
      const btn = root.querySelector<HTMLButtonElement>(`[data-decor-add="${kind}"]`);
      expect(btn).not.toBeNull();
      btn!.click();
      fixture.detectChanges();
    }

    const latestAfterDecor = comp.DraftDocument!;
    expect(Object.keys(latestAfterDecor.VisualGroupsByID ?? {}).length).toBe(2);
    expect(Object.keys(latestAfterDecor.VisualAnnotationsByID ?? {}).length).toBe(3);
    // Zero execution impact: StepsByID & PathsByID are completely untouched.
    expect(Object.keys(latestAfterDecor.StepsByID)).toEqual(['intake', 'decision']);
    expect(Object.keys(latestAfterDecor.PathsByID)).toEqual(['p1']);

    // Toggling draft direction switches TB -> LR in VisualSettings without touching flow-editor/view-prefs.
    const dirBtn = root.querySelector<HTMLButtonElement>('[data-wf-direction-toggle]')!;
    dirBtn.click();
    fixture.detectChanges();
    expect(comp.DraftDocument?.VisualSettings?.Direction).toBe('LR');
    expect(comp.EffectiveLayoutDirection).toBe('horizontal');
    expect(setSettingSpy).not.toHaveBeenCalled();
    expect(emitted.length).toBeGreaterThanOrEqual(6);
  });

  it('persists annotation drags and mixed node+annotation drags through move_elements in ONE revision without double-apply (F-2)', () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        DiagramCanvasComponent,
        StubLoadingComponent,
        StubAlertComponent,
        StubStepListComponent,
        StubFlowEditorComponent,
        StubAgentPropertiesPanelComponent,
      ],
      declarations: [FlowAgentEditorComponent],
    });

    const fixture = TestBed.createComponent(FlowAgentEditorComponent);
    const comp = fixture.componentInstance;
    const draft = createDraftFixture();
    draft.VisualNodesByID = {
      intake: { Position: { X: 104, Y: 80 }, Size: { Width: 240, Height: 96 } },
      decision: { Position: { X: 104, Y: 280 }, Size: { Width: 240, Height: 96 } },
    };
    draft.StepsByID.intake.PositionX = 104;
    draft.StepsByID.intake.PositionY = 80;
    draft.StepsByID.decision.PositionX = 104;
    draft.StepsByID.decision.PositionY = 280;
    draft.VisualAnnotationsByID = {
      'sticky-claire': {
        ID: 'sticky-claire',
        Kind: 'sticky',
        Text: 'Claire review reminder',
        Position: { X: 424, Y: 104 },
        Size: { Width: 188, Height: 116 },
        Tone: 'warning',
        AccentToken: 'var(--mj-status-error)',
      },
    };

    const emitted: WorkflowDraftDocument[] = [];
    comp.DraftDocumentChange.subscribe((next) => emitted.push(next));
    fixture.componentRef.setInput('DraftDocument', draft);
    fixture.componentRef.setInput('EditMode', true);
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const stageEl = root.querySelector<HTMLElement>('.mj-diagram-stage')!;
    const annEl = root.querySelector<HTMLElement>('.mj-diagram-annotation[data-annotation-id="sticky-claire"]')!;
    expect(stageEl).not.toBeNull();
    expect(annEl).not.toBeNull();
    // F-7 DOM check: AccentToken renders the semantic tone class, workflow tinted class & CSS custom property.
    expect(annEl.classList.contains('mj-diagram-annotation--tone-error')).toBe(true);
    expect(annEl.classList.contains('mj-wf-annotation--tinted')).toBe(true);
    expect(annEl.style.getPropertyValue('--mj-diagram-annotation-accent')).toBe('var(--mj-status-error)');

    // Stub non-zero bounding rect and reset viewport scale=1 so pointer delta === world delta.
    vi.spyOn(stageEl, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, width: 1200, height: 800, right: 1200, bottom: 800, toJSON: () => ({}),
    });
    const canvasComp = comp['diagramCanvas']!;
    canvasComp.ResetViewport();
    const revBefore = comp.DraftDocument!.Revision;

    // 1. Real pointer drag on the mounted .mj-diagram-annotation element (+80, +64).
    const makePointer = (type: string, clientX: number, clientY: number) => {
      const evt = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
      Object.defineProperty(evt, 'pointerId', { value: 1 });
      return evt;
    };
    annEl.dispatchEvent(makePointer('pointerdown', 460, 140));
    window.dispatchEvent(makePointer('pointermove', 540, 204));
    window.dispatchEvent(makePointer('pointerup', 540, 204));
    fixture.detectChanges();

    expect(comp.DraftDocument!.Revision).toBe(revBefore + 1);
    expect(comp.DraftDocument!.VisualAnnotationsByID?.['sticky-claire']?.Position).toEqual({ X: 504, Y: 168 });
    expect(comp.DraftDocument!.VisualAnnotationsByID?.['sticky-claire']?.AccentToken).toBe('var(--mj-status-error)');

    // 2. Mixed node + annotation drag (+64, +48) must move BOTH in ONE single revision with ZERO double-apply.
    const revBeforeMixed = comp.DraftDocument!.Revision;
    emitted.length = 0;
    canvasComp.Select({ NodeIDs: ['intake'], AnnotationIDs: ['sticky-claire'] });
    const nodeEl = root.querySelector<HTMLElement>('.mj-diagram-node[data-node-id="intake"]')!;
    expect(nodeEl).not.toBeNull();
    nodeEl.dispatchEvent(makePointer('pointerdown', 150, 120));
    window.dispatchEvent(makePointer('pointermove', 214, 168));
    window.dispatchEvent(makePointer('pointerup', 214, 168));
    fixture.detectChanges();

    expect(emitted).toHaveLength(1);
    expect(comp.DraftDocument!.Revision).toBe(revBeforeMixed + 1);
    expect(comp.DraftDocument!.VisualNodesByID?.intake?.Position).toEqual({ X: 168, Y: 128 });
    expect(comp.DraftDocument!.StepsByID.intake.PositionX).toBe(168);
    expect(comp.DraftDocument!.VisualAnnotationsByID?.['sticky-claire']?.Position).toEqual({ X: 568, Y: 216 });
  });

  it('wires real toolbar Undo, Redo, Arrange, Direction, and Paste/Duplicate for workflow drafts including executable deletes (F-5)', () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        DiagramCanvasComponent,
        StubLoadingComponent,
        StubAlertComponent,
        StubStepListComponent,
        StubFlowEditorComponent,
        StubAgentPropertiesPanelComponent,
      ],
      declarations: [FlowAgentEditorComponent],
    });

    const fixture = TestBed.createComponent(FlowAgentEditorComponent);
    const comp = fixture.componentInstance;
    const draft = createDraftFixture();
    draft.VisualGroupsByID = {
      'phase-main': {
        ID: 'phase-main',
        Kind: 'group',
        Label: 'Main Phase',
        Position: { X: 40, Y: 20 },
        Size: { Width: 300, Height: 420 },
      },
    };
    draft.VisualNodesByID = {
      intake: { Position: { X: 80, Y: 60 }, Size: { Width: 240, Height: 96 }, GroupID: 'phase-main' },
      decision: { Position: { X: 80, Y: 280 }, Size: { Width: 240, Height: 96 }, GroupID: 'phase-main' },
    };
    draft.StepsByID.intake.PositionX = 80;
    draft.StepsByID.intake.PositionY = 60;
    draft.StepsByID.decision.PositionX = 80;
    draft.StepsByID.decision.PositionY = 280;

    fixture.componentRef.setInput('DraftDocument', draft);
    fixture.componentRef.setInput('EditMode', true);
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const canvasComp = comp['diagramCanvas']!;
    const undoBtn = () => root.querySelector<HTMLButtonElement>('[data-tool-id="undo"]')!;
    const redoBtn = () => root.querySelector<HTMLButtonElement>('[data-tool-id="redo"]')!;
    const arrangeBtn = () => root.querySelector<HTMLButtonElement>('[data-tool-id="arrange"]')!;
    const directionBtn = () => root.querySelector<HTMLButtonElement>('[data-tool-id="direction"]')!;

    expect(undoBtn().disabled).toBe(true);
    expect(redoBtn().disabled).toBe(true);

    // 1. Delete an executable step ('decision') via canvas DeleteSelected -> then click real toolbar Undo & Redo!
    canvasComp.Select({ NodeIDs: ['decision'] });
    expect(canvasComp.DeleteSelected()).toBe(true);
    fixture.detectChanges();
    expect(comp.DraftDocument!.StepsByID.decision).toBeUndefined();
    expect(comp.DraftDocument!.PathsByID.p1).toBeUndefined();
    expect(undoBtn().disabled).toBe(false);

    undoBtn().click();
    fixture.detectChanges();
    expect(comp.DraftDocument!.StepsByID.decision?.Name).toBe('Check Engagement');
    expect(comp.DraftDocument!.PathsByID.p1?.DestinationStepID).toBe('decision');
    expect(redoBtn().disabled).toBe(false);

    redoBtn().click();
    fixture.detectChanges();
    expect(comp.DraftDocument!.StepsByID.decision).toBeUndefined();
    // Restore step again via Undo before testing Arrange / Direction / Duplicate.
    undoBtn().click();
    fixture.detectChanges();
    expect(comp.DraftDocument!.StepsByID.decision).toBeDefined();

    // 2. Real toolbar Direction button switches TB -> LR, resizing phase-main around moved steps.
    directionBtn().click();
    fixture.detectChanges();
    expect(comp.DraftDocument!.VisualSettings?.Direction).toBe('LR');
    expect(comp.EffectiveLayoutDirection).toBe('horizontal');
    const phaseLR = comp.DraftDocument!.VisualGroupsByID!['phase-main']!;
    expect(phaseLR.Size.Width).toBeGreaterThan(phaseLR.Size.Height);

    // 3. Real toolbar Arrange button runs layout_workflow cleanly.
    const revBeforeArrange = comp.DraftDocument!.Revision;
    arrangeBtn().click();
    fixture.detectChanges();
    expect(comp.DraftDocument!.Revision).toBeGreaterThanOrEqual(revBeforeArrange);

    // 4. Keyboard Duplicate (Ctrl+D) pastes a real step into DraftDocument, and Undo removes it.
    const stepCountBeforeDup = Object.keys(comp.DraftDocument!.StepsByID).length;
    canvasComp.Select({ NodeIDs: ['intake'] });
    const canvasRoot = root.querySelector<HTMLElement>('.mj-diagram-root')!;
    canvasRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(Object.keys(comp.DraftDocument!.StepsByID).length).toBe(stepCountBeforeDup + 1);
    const clonedStep = Object.entries(comp.DraftDocument!.StepsByID).find(([id]) => id !== 'intake' && id !== 'decision')?.[1];
    expect(clonedStep?.Name).toBe('Intake Renewal');
    expect(clonedStep?.StartingStep).toBe(false);

    // Undo restores exact step count before duplicate.
    undoBtn().click();
    fixture.detectChanges();
    expect(Object.keys(comp.DraftDocument!.StepsByID).length).toBe(stepCountBeforeDup);
  });

  it('performs selective local undo preserving collaborator steps, excludes parent-bound remote edits, refuses remote deletion restores, and isolates stacks by DraftSessionKey (F-1)', () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        DiagramCanvasComponent,
        StubLoadingComponent,
        StubAlertComponent,
        StubStepListComponent,
        StubFlowEditorComponent,
        StubAgentPropertiesPanelComponent,
      ],
      declarations: [FlowAgentEditorComponent],
    });

    const fixture = TestBed.createComponent(FlowAgentEditorComponent);
    const comp = fixture.componentInstance;
    const initial = createDraftFixture();
    const emitted: WorkflowDraftDocument[] = [];
    comp.DraftDocumentChange.subscribe((next) => emitted.push(next));

    fixture.componentRef.setInput('DraftSessionKey', 'artifact:new-draft-a');
    fixture.componentRef.setInput('DraftDocument', initial);
    fixture.componentRef.setInput('EditMode', true);
    fixture.detectChanges();

    const root: HTMLElement = fixture.nativeElement;
    const undoBtn = () => root.querySelector<HTMLButtonElement>('[data-tool-id="undo"]')!;

    // 1. Remote parent-bound edit alone (no local edits) MUST NOT enable UndoDraft or toolbar undo.
    const remoteStepBeforeLocal = ApplyWorkflowDraftOperation(initial, {
      ExpectedRevision: initial.Revision,
      Type: 'add_step',
      StepID: 'remote_audit',
      Step: { Name: 'Remote Audit', StepType: 'Human', StartingStep: false },
    });
    fixture.componentRef.setInput('DraftDocument', remoteStepBeforeLocal);
    fixture.detectChanges();
    expect(comp.CanUndoDraft).toBe(false);
    expect(undoBtn().disabled).toBe(true);
    expect(comp.UndoDraft()).toBe(false);

    // 2. Local user adds a sticky note; then collaborator adds step 'collab_c' via parent binding.
    comp.AddDecorativeElement('sticky');
    fixture.detectChanges();
    expect(comp.CanUndoDraft).toBe(true);
    expect(undoBtn().disabled).toBe(false);
    const afterNote = comp.DraftDocument!;
    const addedNoteID = Object.keys(afterNote.VisualAnnotationsByID ?? {})[0]!;
    expect(addedNoteID).toBeTruthy();

    const mergedWithCollab = ApplyWorkflowDraftOperation(afterNote, {
      ExpectedRevision: afterNote.Revision,
      Type: 'add_step',
      StepID: 'collab_c',
      Step: { Name: 'Collaborator Step C', StepType: 'Human', StartingStep: false },
    });
    fixture.componentRef.setInput('DraftDocument', mergedWithCollab);
    fixture.detectChanges();

    // 3. Pressing UndoDraft removes ONLY the local sticky note, preserves collaborator's 'collab_c',
    // and normalizes all five lifted visual roots for the collaboration room (F-1 + F-4).
    expect(comp.UndoDraft()).toBe(true);
    fixture.detectChanges();
    expect(comp.DraftDocument!.StepsByID['collab_c']?.Name).toBe('Collaborator Step C');
    expect(comp.DraftDocument!.StepsByID['remote_audit']?.Name).toBe('Remote Audit');
    expect(comp.DraftDocument!.VisualAnnotationsByID).toEqual({});
    expect(comp.CanUndoDraft).toBe(false);
    expect(comp.CanRedoDraft).toBe(true);

    // Redo restores the local sticky note while keeping collaborator's 'collab_c'.
    expect(comp.RedoDraft()).toBe(true);
    fixture.detectChanges();
    expect(comp.DraftDocument!.StepsByID['collab_c']?.Name).toBe('Collaborator Step C');
    expect(comp.DraftDocument!.VisualAnnotationsByID?.[addedNoteID]).toBeDefined();

    // 4. Local user moves step 'decision', then collaborator DELETES 'decision': Undo MUST NOT silently restore it (§2.4.2).
    const beforeLocalMove = comp.DraftDocument!;
    const afterLocalMove = ApplyWorkflowDraftOperation(beforeLocalMove, {
      ExpectedRevision: beforeLocalMove.Revision,
      Type: 'update_step',
      StepID: 'decision',
      Changes: { Name: 'Local Rename Decision' },
    });
    comp.RecordLocalDraftEdit(beforeLocalMove, afterLocalMove);
    fixture.detectChanges();
    const afterRemoteDelete = ApplyWorkflowDraftOperation(afterLocalMove, {
      ExpectedRevision: afterLocalMove.Revision,
      Type: 'remove_step',
      StepID: 'decision',
    });
    fixture.componentRef.setInput('DraftDocument', afterRemoteDelete);
    fixture.detectChanges();
    expect(comp.UndoDraft()).toBe(false);
    expect(comp.DraftDocument!.StepsByID['decision']).toBeUndefined();

    // 5. Switching DraftSessionKey between two unsaved new drafts (both Base.AgentID === undefined) resets history.
    expect(comp.CanUndoDraft).toBe(true);
    fixture.componentRef.setInput('DraftSessionKey', 'artifact:new-draft-b');
    fixture.componentRef.setInput('DraftDocument', createDraftFixture());
    fixture.detectChanges();
    expect(comp.CanUndoDraft).toBe(false);
    expect(comp.CanRedoDraft).toBe(false);
  });

  it('preserves stored horizontal layoutDirection in flow-editor/view-prefs when toggling grid, minimap, legend, or routing in a Workflow draft (F-5)', () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(
      JSON.stringify({ layoutDirection: 'horizontal', grid: true, minimap: true, legend: false, routingStyle: 'orthogonal' }),
    );
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {});

    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        DiagramCanvasComponent,
        StubLoadingComponent,
        StubAlertComponent,
        StubStepListComponent,
        StubFlowEditorComponent,
        StubAgentPropertiesPanelComponent,
      ],
      declarations: [FlowAgentEditorComponent],
    });

    const fixture = TestBed.createComponent(FlowAgentEditorComponent);
    const comp = fixture.componentInstance;
    fixture.componentRef.setInput('DraftDocument', createDraftFixture());
    fixture.componentRef.setInput('EditMode', true);
    fixture.detectChanges();

    // Draft still defaults to TB vertical layout.
    expect(comp.EffectiveWorkflowDirection).toBe('TB');
    expect(comp.EffectiveLayoutDirection).toBe('vertical');

    // Toggling grid, minimap, legend, and routing in a draft MUST carry layoutDirection: 'horizontal' unchanged.
    comp['onGridPrefChanged'](false);
    comp['onMinimapPrefChanged'](false);
    comp['onLegendPrefChanged'](true);
    comp['onRoutingStylePrefChanged']('curved');

    expect(setSettingSpy).toHaveBeenCalledTimes(4);
    for (const call of setSettingSpy.mock.calls) {
      const saved = JSON.parse(String(call[1])) as { layoutDirection?: string };
      expect(saved.layoutDirection).toBe('horizontal');
    }
    const lastSaved = JSON.parse(String(setSettingSpy.mock.calls[3]![1])) as {
      grid: boolean;
      minimap: boolean;
      legend: boolean;
      layoutDirection: string;
      routingStyle: string;
    };
    expect(lastSaved).toEqual({
      grid: false,
      minimap: false,
      legend: true,
      layoutDirection: 'horizontal',
      routingStyle: 'curved',
    });
  });

  it('PR1-M07 F-4: CreateDecorativeElementSlug produces distinct random-suffix IDs on simultaneous first-adds from an identical base draft', () => {
    const emptyDraft = {
      SchemaVersion: 1,
      Kind: 'Flow',
      Revision: 1,
      Agent: { Name: 'ICF Concurrent Add', TypeConfiguration: null },
      Base: {},
      StepsByID: {},
      PathsByID: {},
      TriggersByID: {},
      ActionsByID: {},
      PromptsByID: {},
      SubAgentsByID: {},
      Notifications: null,
      FixtureRefsByStepID: {},
      VisualGroupsByID: {},
      VisualAnnotationsByID: {},
    } as Parameters<typeof CreateDecorativeElementSlug>[0];
    const idA = CreateDecorativeElementSlug(emptyDraft, 'sticky');
    const idB = CreateDecorativeElementSlug(emptyDraft, 'sticky');
    expect(idA).toMatch(/^sticky-[a-f0-9]{8}$/);
    expect(idB).toMatch(/^sticky-[a-f0-9]{8}$/);
    expect(idA).not.toBe(idB);
  });
});
