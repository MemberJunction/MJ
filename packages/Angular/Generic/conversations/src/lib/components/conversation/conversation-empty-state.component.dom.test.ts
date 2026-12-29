import { CommonModule } from '@angular/common';
import { Component, EventEmitter, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { ConversationEmptyStateComponent } from './conversation-empty-state.component';

function stubChild(selector: string, inputs: string[], outputs: string[]): Type<object> {
  @Component({ selector, template: '', standalone: false, inputs, outputs })
  class ChildStub {
    constructor() {
      for (const output of outputs) {
        Reflect.set(this, output, new EventEmitter<void>());
      }
    }
  }
  return ChildStub;
}

const CHILD_STUBS: Type<object>[] = [
  stubChild('mj-loading', ['size', 'text'], []),
  stubChild(
    'mj-message-input',
    [
      'AllowedAgentIDs',
      'MentionPeople',
      'ModePickerTargetAgentId',
      'PreserveRealtimeSessionOnDestroy',
      'ShowAgentModePicker',
      'acceptedFileTypes',
      'currentUser',
      'disabled',
      'emptyStateMode',
      'enableAgentMentions',
      'enableAttachments',
      'enableEntityMentions',
      'enableMentions',
      'enableSkillCommands',
      'initialDraft',
      'maxAttachmentSizeBytes',
      'maxAttachments',
      'placeholder',
    ],
    ['AgentModePresetChanged', 'ComposerBlurred', 'DraftStateChanged', 'emptyStateSubmit', 'initialDraftApplied']
  ),
];

function createFixture(overrides?: Partial<Pick<ConversationEmptyStateComponent, 'ShowSuggestedPrompts' | 'OverlayMode' | 'Greeting'>>) {
  TestBed.configureTestingModule({
    imports: [CommonModule],
    declarations: [ConversationEmptyStateComponent, ...CHILD_STUBS],
  });
  const fixture = TestBed.createComponent(ConversationEmptyStateComponent);
  if (overrides?.ShowSuggestedPrompts !== undefined) {
    fixture.componentInstance.ShowSuggestedPrompts = overrides.ShowSuggestedPrompts;
  }
  if (overrides?.OverlayMode !== undefined) {
    fixture.componentInstance.OverlayMode = overrides.OverlayMode;
  }
  if (overrides?.Greeting !== undefined) {
    fixture.componentInstance.Greeting = overrides.Greeting;
  }
  fixture.detectChanges();
  return fixture;
}

describe('ConversationEmptyStateComponent (DOM)', () => {
  it('shows suggested conversation topic cards by default', () => {
    const fixture = createFixture();
    const root: HTMLElement = fixture.nativeElement;

    expect(fixture.componentInstance.ShowSuggestedPrompts).toBe(true);
    expect(root.querySelector('.suggested-prompts')).toBeTruthy();
    expect(root.querySelectorAll('.prompt-card').length).toBeGreaterThan(0);
    expect(root.querySelector('.greeting-subtitle')?.textContent).toContain('choose a suggested prompt');
    expect(root.querySelector('mj-message-input')).toBeTruthy();
  });

  it('hides suggested conversation topic cards and updates subtitle when ShowSuggestedPrompts is false', () => {
    const fixture = createFixture({ ShowSuggestedPrompts: false });
    const root: HTMLElement = fixture.nativeElement;

    expect(root.querySelector('.suggested-prompts')).toBeNull();
    expect(root.querySelectorAll('.prompt-card').length).toBe(0);
    expect(root.querySelector('.greeting-title')?.textContent?.trim()).toBe('Welcome to Conversations');
    expect(root.querySelector('.greeting-subtitle')?.textContent).not.toContain('suggested prompt');
    expect(root.querySelector('mj-message-input')).toBeTruthy();
  });

  it('renders the compact host greeting without suggested topic cards in OverlayMode', () => {
    const fixture = createFixture({
      OverlayMode: true,
      Greeting: 'What should we change in this workflow?',
    });
    const root: HTMLElement = fixture.nativeElement;

    expect(root.querySelector('.suggested-prompts')).toBeNull();
    expect(root.querySelector('.greeting-section')).toBeNull();
    expect(root.querySelector('.overlay-greeting-text')?.textContent?.trim()).toBe(
      'What should we change in this workflow?'
    );
    expect(root.querySelector('mj-message-input')).toBeTruthy();
  });
});
