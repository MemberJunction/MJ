import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import { MJAgentSetupHelperComponent } from './agent-setup-helper.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createMockProvider(
  routeHandler: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex@team.example.org' },
    GetEntityObject: vi.fn(async () => ({
      ID: 'conv-1',
      UserID: '',
      Name: '',
      NewRecord: vi.fn(),
      Save: vi.fn().mockResolvedValue(true),
      LatestResult: { CompleteMessage: '' },
    })),
    RouteOperation: vi.fn(routeHandler),
  } as unknown as IMetadataProvider;
}

describe('MJAgentSetupHelperComponent (DOM)', () => {
  it('renders the scoped helper drawer with its lock badge when Visible is true', () => {
    const fixture = renderComponentFixture(MJAgentSetupHelperComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSetupHelperComponent],
      inputs: {
        Visible: true,
        SelectedAgentID: '11111111-1111-4111-8111-111111111111',
        SelectedAgentName: 'Pepper',
      },
    });
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="scoped-agent-manager-panel"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="scoped-panel-lock-badge"]')?.textContent).toContain(
      'zero inbox content access',
    );
    fixture.destroy();
  });

  it('emits Closed when the Close button is clicked', () => {
    const fixture = renderComponentFixture(MJAgentSetupHelperComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSetupHelperComponent],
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

  it('runs MyAgents.RunScopedSetupTurn on quick prompt click and emits ApplyDraftRequested when Apply Draft is clicked', async () => {
    const calls: Array<{ key: string; input: Record<string, unknown> }> = [];
    const proposedDraft = {
      PlainEnglishSummary: 'Apply private owner starter rule with $5/day cap',
      ProposedPresetKey: 'owner-private-tasks' as const,
      ProposedEmailAddress: 'pepper-alex@agents.example.org',
    };
    const provider = createMockProvider(async (key, input) => {
      calls.push({ key, input });
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Success: true,
          AssistantMessage: 'Here is a safe starter configuration.',
          DraftProposal: proposedDraft,
        },
      };
    });

    const fixture = renderComponentFixture(MJAgentSetupHelperComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSetupHelperComponent],
      inputs: {
        Visible: true,
        SelectedAgentID: '11111111-1111-4111-8111-111111111111',
        SelectedAgentName: 'Pepper',
        Provider: provider,
      },
    });
    const draftEvents = capture(fixture.componentInstance.ApplyDraftRequested);
    const el = fixture.nativeElement as HTMLElement;

    const quickChip = el.querySelector<HTMLButtonElement>('.mj-aux-chip-btn');
    expect(quickChip).not.toBeNull();
    quickChip!.click();
    await flushMicrotasks();

    expect(calls.some((c) => c.key === 'MyAgents.RunScopedSetupTurn')).toBe(true);
    expect(el.querySelector('[data-testid="setup-helper-draft-card"]')?.textContent).toContain(
      'Apply private owner starter rule',
    );

    const applyBtn = el.querySelector<HTMLButtonElement>('[data-testid="setup-helper-apply-draft"]');
    expect(applyBtn).not.toBeNull();
    applyBtn!.click();

    expect(draftEvents.length).toBe(1);
    expect(draftEvents[0]).toEqual(proposedDraft);
    fixture.destroy();
  });

  it('shows an error alert when the remote setup turn fails', async () => {
    const provider = createMockProvider(async () => ({
      Success: false,
      ResultCode: 'FAILED',
      ErrorMessage: 'Scoped helper unavailable',
    }));

    const fixture = renderComponentFixture(MJAgentSetupHelperComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSetupHelperComponent],
      inputs: {
        Visible: true,
        SelectedAgentID: '11111111-1111-4111-8111-111111111111',
        Provider: provider,
      },
    });
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('.mj-aux-chip-btn')!.click();
    await flushMicrotasks();

    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Scoped helper unavailable');
    fixture.destroy();
  });
});
