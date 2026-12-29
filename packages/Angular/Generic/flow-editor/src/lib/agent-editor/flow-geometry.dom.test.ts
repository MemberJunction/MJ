import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { UserInfoEngine, type MJAIAgentStepEntity } from '@memberjunction/core-entities';
import {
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
});
