import { describe, it, expect } from 'vitest';
import { Component, EventEmitter, Input, Output, forwardRef } from '@angular/core';
import { FormsModule, NG_VALUE_ACCESSOR, ControlValueAccessor } from '@angular/forms';
import { renderComponentFixture, query, capture } from '@memberjunction/ng-test-utils';
import { MessageInputBoxComponent } from './message-input-box.component';

/**
 * DOM coverage for <mj-message-input-box> — the composer input shell (~4×) wrapping the mention
 * editor with attach / voice / plan-mode / send controls. The heavy mj-mention-editor child is
 * stubbed (as a ControlValueAccessor for its [(ngModel)] binding, plus the send-path methods).
 * Verifies the flag-gated control buttons and their output wiring (plan-mode / voice / voice-options),
 * the send path (canSend gate + textSubmitted), and the value-change relay from the editor.
 */

@Component({
  standalone: true,
  selector: 'mj-mention-editor',
  template: '',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MentionEditorStub), multi: true }],
})
class MentionEditorStub implements ControlValueAccessor {
  @Input() placeholder = '';
  @Input() disabled = false;
  @Input() currentUser: unknown;
  @Input() enableMentions = true;
  @Input() TriggerProviders: unknown;
  @Input() ExcludedTriggerKeys: unknown;
  @Input() Provider: unknown;
  @Input() enableAttachments = true;
  @Input() maxAttachments = 0;
  @Input() maxAttachmentSizeBytes = 0;
  @Input() acceptedFileTypes = '';
  @Output() valueChange = new EventEmitter<string>();
  @Output() enterPressed = new EventEmitter<string>();
  @Output() mentionSelected = new EventEmitter<unknown>();
  @Output() attachmentsChanged = new EventEmitter<unknown>();
  @Output() attachmentError = new EventEmitter<string>();
  @Output() attachmentClicked = new EventEmitter<unknown>();
  @Output() editorBlurred = new EventEmitter<void>();
  // send-path methods the host calls on the editor
  getPlainTextWithJsonMentions(): string { return 'hi [json]'; }
  hasAttachments(): boolean { return false; }
  clear(): void { /* no-op */ }
  // read by the skills button's SkillsActive binding
  IsTriggerOpen(): boolean { return false; }
  // CVA
  writeValue(): void { /* no-op */ }
  registerOnChange(): void { /* no-op */ }
  registerOnTouched(): void { /* no-op */ }
}

const render = (inputs: Record<string, unknown> = {}) =>
  renderComponentFixture(MessageInputBoxComponent, {
    imports: [FormsModule, MentionEditorStub],
    declarations: [MessageInputBoxComponent],
    inputs,
  });
type Fx = ReturnType<typeof render>;

describe('MessageInputBoxComponent (DOM)', () => {
  it('hides the plan-mode button when plan mode is disabled', () => {
    expect(query(render({ EnablePlanMode: false }), '.plan-mode-button-icon')).toBeNull();
  });

  it('renders the plan-mode button when plan mode is enabled', () => {
    expect(query(render({ EnablePlanMode: true }), '.plan-mode-button-icon')).not.toBeNull();
  });

  it('emits planModeToggle when the plan-mode button is clicked and reflects the active state', () => {
    const f = render({ EnablePlanMode: true, PlanModeActive: true });
    const out = capture(f.componentInstance.PlanModeToggle);
    const btn = query(f, '.plan-mode-button-icon') as HTMLElement;
    expect(btn.classList.contains('plan-mode-button-icon--active')).toBe(true);
    btn.click();
    expect(out.length).toBe(1);
  });

  it('renders the voice button when realtime is enabled and emits voiceRequested on click', () => {
    const f = render({ EnableRealtime: true, VoiceActive: true });
    const btn = query(f, '.voice-button-icon') as HTMLElement;
    expect(btn).not.toBeNull();
    expect(btn.classList.contains('voice-button-icon--active')).toBe(true);
    const out = capture(f.componentInstance.VoiceRequested);
    btn.click();
    expect(out.length).toBe(1);
  });

  it('emits voiceOptionsRequested from the voice-options button', () => {
    const f = render({ EnableRealtime: true });
    const out = capture(f.componentInstance.VoiceOptionsRequested);
    (query(f, '.voice-options-button-icon') as HTMLElement).click();
    expect(out.length).toBe(1);
  });

  it('hides the attach / voice / plan-mode buttons when their flags are off', () => {
    const f = render({ EnableAttachments: false, EnableRealtime: false, EnablePlanMode: false });
    expect(query(f, '.attach-buttons')).toBeNull();
  });

  it('submits the editor text via textSubmitted when send is clicked with content', () => {
    const f = render({ Value: 'hi' });
    const out = capture(f.componentInstance.TextSubmitted);
    (query(f, '.send-button-icon') as HTMLElement).click();
    expect(out).toEqual(['hi [json]']); // from the stub's getPlainTextWithJsonMentions()
  });

  it('does not submit when there is no content (canSend false)', () => {
    const f = render({ Value: '' });
    const out = capture(f.componentInstance.TextSubmitted);
    (query(f, '.send-button-icon') as HTMLElement).click();
    expect(out.length).toBe(0);
  });

  it('relays the editor valueChange through valueChange', () => {
    const f = render({ Value: '' });
    const out = capture(f.componentInstance.ValueChange);
    f.componentInstance.OnValueChange('typed');
    expect(out).toContain('typed');
  });

  // ── The send slot as a stop control ─────────────────────────────────────────────────────
  describe('send slot modes', () => {
    it('in stop mode the same button is a live stop control carrying the host\'s label', () => {
      const f = render({ Value: '', SendSlotMode: 'stop', StopLabel: 'Stop Sage' });
      const btn = query(f, '.send-button-icon') as HTMLButtonElement;
      expect(btn.classList.contains('send-button-icon--stop')).toBe(true);
      expect(btn.disabled).toBe(false); // live even with nothing typed
      expect(btn.getAttribute('aria-label')).toBe('Stop Sage');
      expect(btn.title).toBe('Stop Sage');
      expect(query(f, '.send-button-icon .fa-stop')).not.toBeNull();
      expect(query(f, '.send-slot-label')).toBeNull(); // the square alone at one
    });

    it('a click in stop mode emits StopClicked and never submits', () => {
      const f = render({ Value: 'draft', SendSlotMode: 'stop' });
      const stops = capture(f.componentInstance.StopClicked);
      const sends = capture(f.componentInstance.TextSubmitted);
      (query(f, '.send-button-icon') as HTMLElement).click();
      expect(stops.length).toBe(1);
      expect(sends.length).toBe(0);
    });

    it('above one, the slot reads "Stop all" with the count', () => {
      const f = render({ SendSlotMode: 'stop', StopCount: 2, StopLabel: 'Stop all 2 runs' });
      const btn = query(f, '.send-button-icon') as HTMLElement;
      expect(btn.classList.contains('send-button-icon--stop-all')).toBe(true);
      expect((query(f, '.send-slot-label') as HTMLElement).textContent).toBe('Stop all');
      expect((query(f, '.send-slot-count') as HTMLElement).textContent).toBe('2');
    });

    it('while stopping the slot is disabled, busy, and a click does nothing', () => {
      const f = render({ Value: 'draft', SendSlotMode: 'stopping' });
      const btn = query(f, '.send-button-icon') as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      expect(btn.getAttribute('aria-busy')).toBe('true');
      expect(btn.getAttribute('aria-label')).toBe('Stopping');
      expect(btn.classList.contains('send-button-icon--stopping')).toBe(true);
      const stops = capture(f.componentInstance.StopClicked);
      const sends = capture(f.componentInstance.TextSubmitted);
      f.componentInstance.OnSendSlotClick();
      expect(stops.length + sends.length).toBe(0);
    });

    it('in send mode StopClicked never fires and the send gate is unchanged', () => {
      const f = render({ Value: 'hi', SendSlotMode: 'send' });
      const stops = capture(f.componentInstance.StopClicked);
      const sends = capture(f.componentInstance.TextSubmitted);
      (query(f, '.send-button-icon') as HTMLElement).click();
      expect(stops.length).toBe(0);
      expect(sends).toEqual(['hi [json]']);
    });

    it('renders the status line as a polite live region, with the elapsed time hidden from it', () => {
      const f = render({ StatusText: 'Sage is working', StatusElapsed: '41s' });
      const line = query(f, '.send-slot-status') as HTMLElement;
      expect(line.getAttribute('aria-live')).toBe('polite');
      expect((query(f, '.send-slot-status-text') as HTMLElement).textContent).toBe('Sage is working');
      const elapsed = query(f, '.send-slot-status-elapsed') as HTMLElement;
      expect(elapsed.getAttribute('aria-hidden')).toBe('true');
      expect(elapsed.textContent?.trim()).toBe('41s'); // a pill of its own: no comma joining it to the text
      expect(line.textContent).not.toContain(',');
    });

    it('hides the status line when there is no status text', () => {
      const f = render({ StatusText: null });
      expect(query(f, '.send-slot-status')).toBeNull();
    });
  });
});

describe('MessageInputBoxComponent (DOM) — action row layout', () => {
  it('puts every action button in its own row after the editor, not over it', () => {
    const f = render({ EnableAttachments: true, EnableRealtime: true, EnablePlanMode: true, EnableSkills: true });
    const editor = query(f, 'mj-mention-editor') as HTMLElement;
    const row = query(f, '.composer-actions') as HTMLElement;
    expect(row).not.toBeNull();
    expect(editor.nextElementSibling).toBe(row);
    expect(row.querySelector('.attach-buttons')).not.toBeNull();
    expect(row.querySelector('.send-button-icon')).not.toBeNull();
    expect(row.querySelectorAll('.attach-button-icon').length).toBe(5); // skills, plan, attach, voice, voice options
  });

  it('keeps the row (with just the send button) when every optional control is off', () => {
    const f = render({ EnableAttachments: false, EnableRealtime: false, EnablePlanMode: false, EnableSkills: false });
    const row = query(f, '.composer-actions') as HTMLElement;
    expect(row.querySelector('.attach-buttons')).toBeNull();
    expect(row.children.length).toBe(1);
    expect(row.firstElementChild?.classList.contains('send-button-icon')).toBe(true);
  });

  it('projects [mjComposerLeft] controls at the start of .composer-actions', () => {
    @Component({
      standalone: false,
      template: `
        <mj-message-input-box [EnableAttachments]="true">
          <div mjComposerLeft class="projected-left-slot">Agent &amp; Mode</div>
        </mj-message-input-box>
      `,
    })
    class HostComponent {}

    const f = renderComponentFixture(HostComponent, {
      imports: [FormsModule, MentionEditorStub],
      declarations: [HostComponent, MessageInputBoxComponent],
    });
    const row = query(f, '.composer-actions') as HTMLElement;
    const projected = row.querySelector('.projected-left-slot') as HTMLElement;
    expect(projected).not.toBeNull();
    expect(projected.textContent).toContain('Agent & Mode');
    expect(row.firstElementChild).toBe(projected);
  });
});
