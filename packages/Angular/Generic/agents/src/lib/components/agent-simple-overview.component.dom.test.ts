import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import {
  AGENT_INBOX_APPLY_PRESET_OP_KEY,
  AGENT_INBOX_GET_OVERVIEW_OP_KEY,
  AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import { MJAgentSimpleOverviewComponent } from './agent-simple-overview.component';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const POLICY_ID = '33333333-3333-4333-8333-333333333333';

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

function makeOverviewOutput() {
  return {
    EffectiveEmailAddress: 'pepper@agents.example.org',
    PhoneNumbers: [],
    InboxAccount: {
      AccountID: ACCOUNT_ID,
      DisplayLabel: 'Pepper Inbox',
      AddressOrHandle: 'pepper@agents.example.org',
      IsActive: true,
    },
    PlainEnglishSummary: {
      AudienceKind: 'OwnerOnly',
      AudienceHeadline: 'Only you can email Pepper',
      AudienceDetail: 'External replies require your approval.',
      Sentences: ['Owner-only private tasks.'],
    },
    HandledMessageCount: 4,
    HeldMessageCount: 1,
    RecentActivity: [],
    Rules: [],
  };
}

describe('MJAgentSimpleOverviewComponent (DOM)', () => {
  it('renders all 3 overview cards, hydrates overview from AgentInbox.GetAgentOverview, and emits AgentInboxAccountResolved', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === AGENT_INBOX_GET_OVERVIEW_OP_KEY) {
        return { Success: true, ResultCode: 'SUCCESS', Output: makeOverviewOutput() };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = renderComponentFixture(MJAgentSimpleOverviewComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSimpleOverviewComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        IsOwnedDerived: true,
        Provider: provider,
      },
    });
    const resolvedAccounts = capture(fixture.componentInstance.AgentInboxAccountResolved);
    await fixture.componentInstance.Refresh();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="agent-simple-card-reach"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="agent-simple-card-who"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="agent-simple-card-activity"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="agent-simple-email-value"]')?.textContent).toBe('pepper@agents.example.org');
    expect(resolvedAccounts.length).toBeGreaterThanOrEqual(1);
    expect(resolvedAccounts[resolvedAccounts.length - 1]).toEqual({
      AccountID: ACCOUNT_ID,
      DisplayLabel: 'Pepper Inbox',
      AddressOrHandle: 'pepper@agents.example.org',
    });
    fixture.destroy();
  });

  it('emits OpenInboxRequested and OpenAdvancedTabRequested from card action buttons', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === AGENT_INBOX_GET_OVERVIEW_OP_KEY) {
        return { Success: true, ResultCode: 'SUCCESS', Output: makeOverviewOutput() };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = renderComponentFixture(MJAgentSimpleOverviewComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSimpleOverviewComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        IsOwnedDerived: true,
        Provider: provider,
      },
    });
    const openInboxEvents = capture(fixture.componentInstance.OpenInboxRequested);
    const openTabEvents = capture(fixture.componentInstance.OpenAdvancedTabRequested);
    await fixture.componentInstance.Refresh();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="agent-simple-card-open-inbox-btn"]')!.click();
    el.querySelector<HTMLButtonElement>('[data-testid="agent-simple-open-rules-btn"]')!.click();
    el.querySelector<HTMLButtonElement>('[data-testid="agent-simple-view-approvals-btn"]')!.click();

    expect(openInboxEvents).toEqual([ACCOUNT_ID]);
    expect(openTabEvents).toEqual(['rules-simulator', 'activity']);
    fixture.destroy();
  });

  it('checks email availability, saves a new email address, and emits EmailSaved + BannerMessage', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === AGENT_INBOX_GET_OVERVIEW_OP_KEY) {
        return { Success: true, ResultCode: 'SUCCESS', Output: makeOverviewOutput() };
      }
      if (key === 'Inbox.CheckAgentEmailAvailability') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Available: true,
            NormalizedAddress: 'pepper-team@agents.example.org',
            Message: 'Available',
            Suggestions: [],
          },
        };
      }
      if (key === AGENT_INBOX_UPDATE_HANDLE_OP_KEY) {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            NormalizedAddress: 'pepper-team@agents.example.org',
            InboxAccount: {
              AccountID: ACCOUNT_ID,
              DisplayLabel: 'Pepper Inbox',
              AddressOrHandle: 'pepper-team@agents.example.org',
              IsActive: true,
            },
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = renderComponentFixture(MJAgentSimpleOverviewComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSimpleOverviewComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        IsOwnedDerived: true,
        Provider: provider,
      },
    });
    const emailSavedEvents = capture(fixture.componentInstance.EmailSaved);
    const bannerEvents = capture(fixture.componentInstance.BannerMessage);
    await fixture.componentInstance.Refresh();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="agent-simple-edit-email-btn"]')!.click();
    const input = el.querySelector<HTMLInputElement>('[data-testid="agent-email-local-input"]')!;
    input.value = 'pepper-team';
    input.dispatchEvent(new Event('input'));

    el.querySelector<HTMLButtonElement>('[data-testid="agent-email-check-btn"]')!.click();
    await flushMicrotasks();

    const saveBtn = el.querySelector<HTMLButtonElement>('[data-testid="agent-email-save-btn"]')!;
    expect(saveBtn.disabled).toBe(false);
    saveBtn.click();
    await flushMicrotasks();

    expect(emailSavedEvents).toEqual(['pepper-team@agents.example.org']);
    expect(bannerEvents.some((b) => b.Style === 'success' && b.Text.includes('pepper-team@agents.example.org'))).toBe(
      true,
    );
    fixture.destroy();
  });

  it('applies a starter preset via AgentInbox.ApplyRulePreset and emits RulesUpdated + BannerMessage', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === AGENT_INBOX_GET_OVERVIEW_OP_KEY) {
        return { Success: true, ResultCode: 'SUCCESS', Output: makeOverviewOutput() };
      }
      if (key === AGENT_INBOX_APPLY_PRESET_OP_KEY) {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { RuleName: 'Only me — simple tasks' },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const policyStub = { ID: POLICY_ID, AgentID: AGENT_ID } as unknown as MJAIAgentUserPolicyEntity;
    const fixture = renderComponentFixture(MJAgentSimpleOverviewComponent, {
      imports: [CommonModule],
      declarations: [MJAgentSimpleOverviewComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        IsOwnedDerived: true,
        PolicyEntity: policyStub,
        Provider: provider,
      },
    });
    const rulesUpdatedEvents = capture(fixture.componentInstance.RulesUpdated);
    const bannerEvents = capture(fixture.componentInstance.BannerMessage);
    const pauseEvents = capture(fixture.componentInstance.TogglePauseRequested);
    await fixture.componentInstance.Refresh();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="agent-simple-edit-who-btn"]')!.click();
    el.querySelector<HTMLButtonElement>('[data-testid="agent-preset-apply-btn"]')!.click();
    await flushMicrotasks();

    expect(rulesUpdatedEvents.length).toBe(1);
    expect(bannerEvents.some((b) => b.Style === 'success' && b.Text.includes('Only me — simple tasks'))).toBe(true);
    expect(pauseEvents.length).toBe(0);
    fixture.destroy();
  });
});
