import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import { MJAgentGuidedSetupWizardComponent } from './agent-guided-setup-wizard.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createMockProvider(
  routeHandler: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex@team.example.org' },
    RouteOperation: vi.fn(routeHandler),
  } as unknown as IMetadataProvider;
}

describe('MJAgentGuidedSetupWizardComponent (DOM)', () => {
  it('renders nothing when Visible is false', () => {
    const hiddenFixture = renderComponentFixture(MJAgentGuidedSetupWizardComponent, {
      imports: [CommonModule],
      declarations: [MJAgentGuidedSetupWizardComponent],
      inputs: { Visible: false },
    });
    expect((hiddenFixture.nativeElement as HTMLElement).querySelector('[data-testid="guided-setup-wizard"]')).toBeNull();
    hiddenFixture.destroy();
  });

  it('renders the wizard dialog when Visible is true', () => {
    const visibleFixture = renderComponentFixture(MJAgentGuidedSetupWizardComponent, {
      imports: [CommonModule],
      declarations: [MJAgentGuidedSetupWizardComponent],
      inputs: {
        Visible: true,
        AgentEmailDomain: 'agents.example.org',
      },
    });
    const el = visibleFixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="guided-setup-wizard"]')).not.toBeNull();
    expect(el.textContent).toContain('Guided Personal Agent Setup');
    visibleFixture.destroy();
  });

  it('emits Closed when the Close button in the header is clicked', () => {
    const fixture = renderComponentFixture(MJAgentGuidedSetupWizardComponent, {
      imports: [CommonModule],
      declarations: [MJAgentGuidedSetupWizardComponent],
      inputs: { Visible: true },
    });
    const closedEvents = capture(fixture.componentInstance.Closed);

    const el = fixture.nativeElement as HTMLElement;
    const closeBtn = Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Close');
    expect(closeBtn).toBeDefined();
    closeBtn!.click();

    expect(closedEvents.length).toBe(1);
    fixture.destroy();
  });

  it('walks to step 4 and emits Completed after AgentInbox.CreatePersonalAgent succeeds', async () => {
    const calls: Array<{ key: string; input: Record<string, unknown> }> = [];
    const provider = createMockProvider(async (key, input) => {
      calls.push({ key, input });
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          AgentID: '11111111-1111-4111-8111-111111111111',
          AgentName: 'Pepper',
          EmailAddress: 'pepper@agents.example.org',
          PhoneNumber: null,
          PhoneVerified: false,
          AppliedPresetKey: 'owner-private-tasks',
        },
      };
    });

    const fixture = renderComponentFixture(MJAgentGuidedSetupWizardComponent, {
      imports: [CommonModule],
      declarations: [MJAgentGuidedSetupWizardComponent],
      inputs: {
        Visible: true,
        AgentEmailDomain: 'agents.example.org',
        Provider: provider,
      },
    });
    const completedEvents = capture(fixture.componentInstance.Completed);
    const el = fixture.nativeElement as HTMLElement;

    // Enter new agent name on step 1
    const nameInput = el.querySelector<HTMLInputElement>('[data-testid="wizard-new-agent-name"]');
    expect(nameInput).not.toBeNull();
    nameInput!.value = 'Pepper';
    nameInput!.dispatchEvent(new Event('input'));

    // Jump to step 4 via the stepper button
    const step4Btn = Array.from(el.querySelectorAll<HTMLButtonElement>('.mj-aux-step-pill')).find((b) =>
      b.textContent?.startsWith('4.'),
    );
    expect(step4Btn).toBeDefined();
    step4Btn!.click();

    const saveBtn = el.querySelector<HTMLButtonElement>('[data-testid="wizard-save-finish"]');
    expect(saveBtn).not.toBeNull();
    saveBtn!.click();
    await flushMicrotasks();

    expect(calls.some((c) => c.key === 'AgentInbox.CreatePersonalAgent')).toBe(true);
    expect(completedEvents.length).toBe(1);
    expect(completedEvents[0]).toEqual({
      AgentID: '11111111-1111-4111-8111-111111111111',
      AgentName: 'Pepper',
      EmailAddress: 'pepper@agents.example.org',
      PhoneNumber: null,
      PhoneVerified: false,
      SelectedPresetKey: 'owner-private-tasks',
    });
    fixture.destroy();
  });

  it('displays an error alert banner when saving fails', async () => {
    const provider = createMockProvider(async () => ({
      Success: false,
      ResultCode: 'FAILED',
      ErrorMessage: 'Handle already taken',
    }));

    const fixture = renderComponentFixture(MJAgentGuidedSetupWizardComponent, {
      imports: [CommonModule],
      declarations: [MJAgentGuidedSetupWizardComponent],
      inputs: {
        Visible: true,
        Provider: provider,
      },
    });
    const completedEvents = capture(fixture.componentInstance.Completed);
    const el = fixture.nativeElement as HTMLElement;

    const step4Btn = Array.from(el.querySelectorAll<HTMLButtonElement>('.mj-aux-step-pill')).find((b) =>
      b.textContent?.startsWith('4.'),
    );
    step4Btn!.click();
    el.querySelector<HTMLButtonElement>('[data-testid="wizard-save-finish"]')!.click();
    await flushMicrotasks();

    const alertEl = el.querySelector('[role="alert"]');
    expect(alertEl).not.toBeNull();
    expect(alertEl?.textContent).toContain('Handle already taken');
    expect(completedEvents.length).toBe(0);
    fixture.destroy();
  });
});
