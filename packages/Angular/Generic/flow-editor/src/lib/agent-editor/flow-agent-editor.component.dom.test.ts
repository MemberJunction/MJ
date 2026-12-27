import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { describe, expect, it, vi } from 'vitest';
import { FlowAgentEditorComponent } from './flow-agent-editor.component';

describe('Flow draft playbook', () => {
  it('projects the draft, routes selections and updates presence without saving a live agent', () => {
    TestBed.configureTestingModule({
      imports: [CommonModule], declarations: [FlowAgentEditorComponent], schemas: [NO_ERRORS_SCHEMA]
    });
    const fixture = TestBed.createComponent(FlowAgentEditorComponent);
    const draft = CreateWorkflowDraft({Name:'ICF brief'});
    draft.StepsByID = {
      brief: {Name:'Summarize inquiries', StepType:'Prompt', StartingStep:true},
      review: {Name:'Claire Dubois', StepType:'Human', StartingStep:false}
    };
    draft.PathsByID = { approval: {OriginStepID:'brief', DestinationStepID:'review', Priority:0, Sequence:0} };
    const step = vi.fn(), path = vi.fn(), changed = vi.fn();
    fixture.componentInstance.StepSelected.subscribe(step);
    fixture.componentInstance.PathSelected.subscribe(path);
    fixture.componentInstance.DraftDocumentChange.subscribe(changed);
    fixture.componentRef.setInput('DefaultViewMode','list');
    fixture.componentRef.setInput('DraftDocument',draft);
    fixture.componentRef.setInput('ActivePresenceStepID','brief');
    fixture.componentRef.setInput('PreviewStepStatuses',{brief:'simulated',review:'needs-sample'});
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
    fixture.componentRef.setInput('ActivePresenceStepID',null);
    fixture.detectChanges();
    expect(root.textContent).not.toContain('Agent Manager');
    expect(changed).not.toHaveBeenCalled();
  });
});
