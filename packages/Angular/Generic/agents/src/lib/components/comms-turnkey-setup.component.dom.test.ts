import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import { MJCommsTurnkeySetupComponent } from './comms-turnkey-setup.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createMockProvider(
  routeHandler: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-1', Name: 'Admin', Email: 'admin@team.example.org' },
    RouteOperation: vi.fn(routeHandler),
  } as unknown as IMetadataProvider;
}

describe('MJCommsTurnkeySetupComponent (DOM)', () => {
  it('loads CommsSetup.GetState on init, renders all step buttons, and emits Loaded', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === 'CommsSetup.GetState') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            Providers: [
              { Name: 'Microsoft Graph', Status: 'Active' },
              { Name: 'SendGrid', Status: 'Active' },
            ],
            ActiveSenderCount: 2,
            OrgPolicies: {
              AgentEmailSubdomain: 'agents.team.example.org',
              AllAgentInboxesPaused: false,
              DailySpendCapUSD: 50,
              PerSenderDailySpendCapUSD: 10,
              ColleagueDomains: ['team.example.org'],
            },
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });

    const fixture = renderComponentFixture(MJCommsTurnkeySetupComponent, {
      imports: [CommonModule],
      declarations: [MJCommsTurnkeySetupComponent],
      inputs: { Provider: provider },
    });
    const loadedEvents = capture(fixture.componentInstance.Loaded);
    await fixture.componentInstance.Refresh();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="comms-turnkey-setup"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="turnkey-step-notifications"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="turnkey-step-agent-email"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="turnkey-step-org-policies"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="m365-rbac-propagation-banner"]')).not.toBeNull();
    expect(loadedEvents.length).toBeGreaterThanOrEqual(1);
    fixture.destroy();
  });

  it('switches to Agent Email step and displays SendGrid preflight notice', async () => {
    const provider = createMockProvider(async () => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Success: true,
        Providers: [{ Name: 'SendGrid', Status: 'Active' }],
        ActiveSenderCount: 1,
        OrgPolicies: {
          AgentEmailSubdomain: 'agents.team.example.org',
          AllAgentInboxesPaused: false,
          DailySpendCapUSD: 25,
          PerSenderDailySpendCapUSD: 5,
          ColleagueDomains: [],
        },
      },
    }));

    const fixture = renderComponentFixture(MJCommsTurnkeySetupComponent, {
      imports: [CommonModule],
      declarations: [MJCommsTurnkeySetupComponent],
      inputs: { Provider: provider },
    });
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="turnkey-step-agent-email"]')!.click();

    const preflight = el.querySelector('[data-testid="sendgrid-basic-auth-preflight"]');
    expect(preflight).not.toBeNull();
    expect(preflight?.textContent).toContain('agents.team.example.org');
    fixture.destroy();
  });

  it('updates org policies inputs and saves via CommsSetup.SaveOrgAgentPolicies', async () => {
    const savedPayloads: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      if (key === 'CommsSetup.GetState') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            Providers: [],
            ActiveSenderCount: 0,
            OrgPolicies: {
              AgentEmailSubdomain: 'agents.team.example.org',
              AllAgentInboxesPaused: false,
              DailySpendCapUSD: 25,
              PerSenderDailySpendCapUSD: 5,
              ColleagueDomains: [],
            },
          },
        };
      }
      if (key === 'CommsSetup.SaveOrgAgentPolicies') {
        savedPayloads.push(input);
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });

    const fixture = renderComponentFixture(MJCommsTurnkeySetupComponent, {
      imports: [CommonModule],
      declarations: [MJCommsTurnkeySetupComponent],
      inputs: { Provider: provider },
    });
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="turnkey-step-org-policies"]')!.click();

    const domainsInput = el.querySelector<HTMLInputElement>('[data-testid="turnkey-colleague-domains"]')!;
    domainsInput.value = 'team.example.org, partner.example.org';
    domainsInput.dispatchEvent(new Event('input'));

    const saveBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save Org Agent Policies'),
    );
    expect(saveBtn).toBeDefined();
    saveBtn!.click();
    await flushMicrotasks();

    expect(savedPayloads.length).toBe(1);
    expect(savedPayloads[0]?.['ColleagueDomains']).toEqual(['team.example.org', 'partner.example.org']);
    expect(el.textContent).toContain('Saved org-wide Agent Inbox policies.');
    fixture.destroy();
  });

  it('displays an error banner and still emits Loaded when CommsSetup.GetState fails', async () => {
    const provider = createMockProvider(async () => ({
      Success: false,
      ResultCode: 'FAILED',
      ErrorMessage: 'Communications setup access denied',
    }));

    const fixture = renderComponentFixture(MJCommsTurnkeySetupComponent, {
      imports: [CommonModule],
      declarations: [MJCommsTurnkeySetupComponent],
      inputs: { Provider: provider },
    });
    const loadedEvents = capture(fixture.componentInstance.Loaded);
    await fixture.componentInstance.Refresh();
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Communications setup access denied');
    expect(loadedEvents.length).toBeGreaterThanOrEqual(1);
    fixture.destroy();
  });
});
