import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { describe, expect, it, vi } from 'vitest';
import { DiagramCanvasComponent } from '../components/diagram-canvas.component';
import { FlowAgentEditorComponent } from './flow-agent-editor.component';

@Component({ selector: 'mj-loading', template: '' })
class StubLoadingComponent {
  @Input() text: unknown;
  @Input() size: unknown;
}

@Component({ selector: 'mj-alert', template: '<ng-content></ng-content>' })
class StubAlertComponent {
  @Input() Variant: unknown;
  @Input() Size: unknown;
  @Input() Title: unknown;
}

@Component({ selector: 'mj-agent-step-list', template: '' })
class StubStepListComponent {
  @Input() Steps: unknown;
  @Input() Paths: unknown;
  @Input() SelectedStepID: unknown;
  @Output() StepClicked = new EventEmitter<unknown>();
}

@Component({ selector: 'mj-flow-editor', template: '' })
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

@Component({ selector: 'mj-agent-properties-panel', template: '' })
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

describe('Flow draft playbook', () => {
  it('projects the draft, routes selections and updates presence without saving a live agent', () => {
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
    const draft = CreateWorkflowDraft({ Name: 'ICF brief' });
    draft.StepsByID = {
      brief: { Name: 'Summarize inquiries', StepType: 'Prompt', StartingStep: true },
      review: { Name: 'Claire Dubois', StepType: 'Human', StartingStep: false },
    };
    draft.PathsByID = { approval: { OriginStepID: 'brief', DestinationStepID: 'review', Priority: 0, Sequence: 0 } };
    const step = vi.fn();
    const path = vi.fn();
    const changed = vi.fn();
    fixture.componentInstance.StepSelected.subscribe(step);
    fixture.componentInstance.PathSelected.subscribe(path);
    fixture.componentInstance.DraftDocumentChange.subscribe(changed);
    fixture.componentRef.setInput('DefaultViewMode', 'list');
    fixture.componentRef.setInput('DraftDocument', draft);
    fixture.componentRef.setInput('ActivePresenceStepID', 'brief');
    fixture.componentRef.setInput('PreviewStepStatuses', { brief: 'simulated', review: 'needs-sample' });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const playbook = root.querySelector('.mj-draft-playbook')!;
    const active = playbook.querySelector<HTMLButtonElement>('.mj-flow-node-body--presence')!;
    expect(active.textContent).toContain('Agent Manager');
    expect(active.textContent).toContain('simulated');
    expect(playbook.textContent).toContain('needs-sample');
    active.click();
    expect(step).toHaveBeenCalledWith('brief');
    playbook.querySelectorAll('button')[1].click();
    expect(path).toHaveBeenCalledWith('approval');
    fixture.componentRef.setInput('ActivePresenceStepID', null);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Agent Manager');
    expect(changed).not.toHaveBeenCalled();
  });
});
