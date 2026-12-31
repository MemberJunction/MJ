import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { describe, it, expect, vi } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IMetadataProvider } from '@memberjunction/core';
import { NavigationService } from '@memberjunction/ng-shared';
import { renderComponentFixture, query, attr, StubEmptyStateComponent } from '@memberjunction/ng-test-utils';
import { FlowAgentFormSectionComponent } from './flow-agent-form-section.component';

/**
 * DOM coverage for <mj-flow-agent-form-section> — a thin BaseFormSectionComponent (standalone:false)
 * that wraps the flow editor. It's cheaply unit-DOM-testable: `record`/`EditMode` are plain properties
 * (not @Input, so set them in `setup`, not via setInput), and the template just branches on the
 * `AgentID` getter (record.ID):
 *   - AgentID present  → renders <mj-flow-agent-editor> with AgentID/EditMode/FullScreen bound;
 *   - AgentID absent    → renders the "save first" <mj-empty-state>.
 * The two children are replaced with light standalone stubs exposing the bound inputs/outputs, so we
 * assert THIS component's branching + binding, and its OnFullScreenToggled handler flipping IsFullScreen.
 * No async init, no entity metadata, no form host — a single synchronous render per test.
 */

@Component({
  selector: 'mj-flow-agent-editor',
  standalone: true,
  template: '<span class="stub-editor">editor</span>',
})
class StubFlowEditor {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() AgentID: string | null = null;
  @Input() EditMode = false;
  @Input() FullScreen = false;
  /** Defaults mirror the real editor's, so an unbound input is asserted as OFF rather than as absent. */
  @Input() ShowSaveControls = false;
  @Input() CanvasTitle: string | null = 'Flow Configuration';
  @Output() FlowSaved = new EventEmitter<void>();
  @Output() FullScreenToggled = new EventEmitter<boolean>();
}

/** Minimal record fake — the getter only reads `'ID' in record` + record.ID. */
const recordWithId = (id: string) => ({ ID: id }) as MJAIAgentEntityExtended;

const render = (setup: (i: FlowAgentFormSectionComponent) => void) =>
  renderComponentFixture(FlowAgentFormSectionComponent, {
    imports: [CommonModule, StubFlowEditor, StubEmptyStateComponent],
    declarations: [FlowAgentFormSectionComponent],
    setup,
  });

describe('FlowAgentFormSectionComponent (DOM)', () => {
  it('renders the flow editor once a record with an ID is present', () => {
    const fixture = render((i) => {
      i.record = recordWithId('agent-123');
      i.EditMode = true;
    });
    expect(query(fixture, 'mj-flow-agent-editor')).not.toBeNull();
    expect(query(fixture, 'mj-empty-state')).toBeNull();
  });

  it('keeps the published graph read only even during a form edit', () => {
    const fixture = render((i) => {
      i.record = recordWithId('agent-123');
      i.EditMode = true;
    });
    const editor = query(fixture, 'mj-flow-agent-editor')!;
    const editorInstance = fixture.debugElement.query((el) => el.name === 'mj-flow-agent-editor')?.componentInstance as StubFlowEditor;
    expect(editorInstance.AgentID).toBe('agent-123');
    expect(editorInstance.EditMode).toBe(false);
    expect(query(fixture,'button')?.textContent).toContain('Edit Draft in Workflow Studio');
    expect(fixture.componentInstance.HasPendingChanges).toBe(false);
    expect(editor).not.toBeNull();
  });

  it('does NOT let the editor show its own save controls', () => {
    const fixture = render((i) => {
      i.record = recordWithId('agent-123');
      i.EditMode = true;
    });
    const editor = fixture.debugElement.query((el) => el.name === 'mj-flow-agent-editor')
      ?.componentInstance as StubFlowEditor;
    expect(editor.ShowSaveControls).toBe(false);
  });

  it('suppresses the canvas title, because the form chrome already names the record', () => {
    const fixture = render((i) => {
      i.record = recordWithId('agent-123');
    });
    const editor = fixture.debugElement.query((el) => el.name === 'mj-flow-agent-editor')
      ?.componentInstance as StubFlowEditor;
    expect(editor.CanvasTitle).toBeNull();
  });

  it('renders the "save first" empty-state when there is no record', () => {
    const fixture = render(() => {
      /* no record → AgentID getter returns null */
    });
    expect(query(fixture, 'mj-flow-agent-editor')).toBeNull();
    const empty = query(fixture, 'mj-empty-state');
    expect(empty).not.toBeNull();
    expect(query(fixture, '.stub-empty-title')?.textContent).toContain('Save the agent first');
  });

  it('exposes the empty-state class on the host element for the no-record branch', () => {
    const fixture = render(() => {});
    expect(attr(fixture, 'mj-empty-state', 'class')).toContain('flow-empty-state');
  });

  it('OnFullScreenToggled flips IsFullScreen and re-binds FullScreen to the editor', () => {
    const fixture = render((i) => {
      i.record = recordWithId('agent-123');
    });
    expect(fixture.componentInstance.IsFullScreen).toBe(false);
    fixture.componentInstance.OnFullScreenToggled(true);
    fixture.detectChanges();
    expect(fixture.componentInstance.IsFullScreen).toBe(true);
    const editorInstance = fixture.debugElement.query((el) => el.name === 'mj-flow-agent-editor')?.componentInstance as StubFlowEditor;
    expect(editorInstance.FullScreen).toBe(true);
  });

  it('delegates EditDraft to Workflows via NavigationService without dirtying the read-only form', async () => {
    const switchToApp = vi.fn().mockResolvedValue(true);
    const navStub = {
      AppManager: { GetAppByName: vi.fn().mockReturnValue({ ID: 'app-workflows' }) },
      SwitchToApp: switchToApp,
    };
    const fixture = renderComponentFixture(FlowAgentFormSectionComponent, {
      imports: [CommonModule, StubFlowEditor, StubEmptyStateComponent],
      declarations: [FlowAgentFormSectionComponent],
      providers: [{ provide: NavigationService, useValue: navStub }],
      setup: (i) => {
        i.record = recordWithId('11111111-1111-4111-8111-111111111111');
        i.EditMode = true;
      },
    });
    await fixture.componentInstance.EditDraft();
    expect(switchToApp).toHaveBeenCalledWith('app-workflows', 'Workflows', {
      workflow: '11111111-1111-4111-8111-111111111111',
      tab: 'canvas',
    });
    expect(fixture.componentInstance.OpenError).toBe('');
    expect(fixture.componentInstance.HasPendingChanges).toBe(false);
  });
});
