import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import { renderComponentFixture, capture } from '@memberjunction/ng-test-utils';
import { MJAgentRuleBuilderSimulatorComponent } from './agent-rule-builder-simulator.component';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const POLICY_ID = '22222222-2222-4222-8222-222222222222';
const RULE_ID = '33333333-3333-4333-8333-333333333333';
const CHANNEL_ID = '44444444-4444-4444-8444-444444444444';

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

describe('MJAgentRuleBuilderSimulatorComponent (DOM)', () => {
  it('mounts the rule builder and simulator shell and runs initial overview + simulation', async () => {
    const calledKeys: string[] = [];
    const provider = createMockProvider(async (key) => {
      calledKeys.push(key);
      if (key === 'AgentInbox.GetAgentOverview') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Rules: [],
          },
        };
      }
      if (key === 'AgentInbox.SimulateChannelPolicy') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ConfiguredColleagueDomains: ['team.example.org'],
            ClassifiedSenderTrustLevel: 'Colleague',
            IsAuthenticated: true,
            IsolationMode: 'CleanContext',
            IsRunTainted: false,
            RequiresApproval: true,
            MatchedRuleNames: ['Colleagues — check when I am free (Draft)'],
            AllowedActionIDs: [],
            BoundActionParams: null,
            EligibleForPoliteDecline: false,
            VerdictBanner: 'Matched colleague free/busy draft rule.',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = renderComponentFixture(MJAgentRuleBuilderSimulatorComponent, {
      imports: [CommonModule],
      declarations: [MJAgentRuleBuilderSimulatorComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        Provider: provider,
      },
    });
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="rule-builder-simulator"]')).not.toBeNull();
    expect(calledKeys).toContain('AgentInbox.GetAgentOverview');
    expect(calledKeys).toContain('AgentInbox.SimulateChannelPolicy');
    expect(el.querySelector('[data-testid="rbs-sim-result"]')?.textContent).toContain(
      'Matched colleague free/busy draft rule.',
    );
    fixture.destroy();
  });

  it('saves the draft rule via AgentInbox.SaveChannelPolicyRule and emits RulesChanged', async () => {
    const calls: Array<{ key: string; input: Record<string, unknown> }> = [];
    const provider = createMockProvider(async (key, input) => {
      calls.push({ key, input });
      if (key === 'AgentInbox.GetAgentOverview') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { Rules: [] } };
      }
      if (key === 'AgentInbox.SaveChannelPolicyRule') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            RuleID: RULE_ID,
            ChannelID: CHANNEL_ID,
            Name: 'Colleague Calendar Rule',
            IsActive: true,
          },
        };
      }
      if (key === 'AgentInbox.SimulateChannelPolicy') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ConfiguredColleagueDomains: ['team.example.org'],
            ClassifiedSenderTrustLevel: 'Colleague',
            IsAuthenticated: true,
            IsolationMode: 'CleanContext',
            IsRunTainted: false,
            RequiresApproval: true,
            MatchedRuleNames: ['Colleague Calendar Rule'],
            AllowedActionIDs: [],
            BoundActionParams: null,
            EligibleForPoliteDecline: false,
            VerdictBanner: 'Allowed.',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const policyStub = { ID: POLICY_ID, AgentID: AGENT_ID } as unknown as MJAIAgentUserPolicyEntity;
    const fixture = renderComponentFixture(MJAgentRuleBuilderSimulatorComponent, {
      imports: [CommonModule],
      declarations: [MJAgentRuleBuilderSimulatorComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        PolicyEntity: policyStub,
        Provider: provider,
      },
    });
    const rulesChangedEvents = capture(fixture.componentInstance.RulesChanged);
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    const saveBtn = el.querySelector<HTMLButtonElement>('[data-testid="rbs-save-rule-btn"]');
    expect(saveBtn).not.toBeNull();
    saveBtn!.click();
    await flushMicrotasks();

    expect(calls.some((c) => c.key === 'AgentInbox.SaveChannelPolicyRule')).toBe(true);
    expect(rulesChangedEvents.length).toBe(1);
    expect(el.textContent).toContain('Saved channel rule "Colleague Calendar Rule".');
    fixture.destroy();
  });

  it('shows a validation banner and does not emit RulesChanged when PolicyEntity is missing', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === 'AgentInbox.GetAgentOverview') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { Rules: [] } };
      }
      return { Success: false, ResultCode: 'FAILED', ErrorMessage: 'Not needed' };
    });

    const fixture = renderComponentFixture(MJAgentRuleBuilderSimulatorComponent, {
      imports: [CommonModule],
      declarations: [MJAgentRuleBuilderSimulatorComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        PolicyEntity: null,
        Provider: provider,
      },
    });
    const rulesChangedEvents = capture(fixture.componentInstance.RulesChanged);
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="rbs-save-rule-btn"]')!.click();
    await flushMicrotasks();

    expect(rulesChangedEvents.length).toBe(0);
    expect(el.textContent).toContain('Save your agent governance policy before adding channel rules.');
    fixture.destroy();
  });

  it('triggers a new simulation when a quick scenario button is clicked', async () => {
    const simInputs: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      if (key === 'AgentInbox.GetAgentOverview') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { Rules: [] } };
      }
      if (key === 'AgentInbox.SimulateChannelPolicy') {
        simInputs.push(input);
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ConfiguredColleagueDomains: ['team.example.org'],
            ClassifiedSenderTrustLevel: input['IsAuthenticated'] ? 'External' : 'Untrusted',
            IsAuthenticated: Boolean(input['IsAuthenticated']),
            IsolationMode: 'CleanContext',
            IsRunTainted: !input['IsAuthenticated'],
            RequiresApproval: true,
            MatchedRuleNames: [],
            AllowedActionIDs: [],
            BoundActionParams: null,
            EligibleForPoliteDecline: false,
            VerdictBanner: input['IsAuthenticated'] ? 'External sender evaluated.' : 'Spoofed sender held.',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = renderComponentFixture(MJAgentRuleBuilderSimulatorComponent, {
      imports: [CommonModule],
      declarations: [MJAgentRuleBuilderSimulatorComponent],
      inputs: {
        AgentID: AGENT_ID,
        AgentName: 'Pepper',
        Provider: provider,
      },
    });
    await flushMicrotasks();

    const el = fixture.nativeElement as HTMLElement;
    const spoofBtn = el.querySelector<HTMLButtonElement>('[data-testid="rbs-scenario-spoofed"]');
    expect(spoofBtn).not.toBeNull();
    spoofBtn!.click();
    await flushMicrotasks();

    const lastSim = simInputs[simInputs.length - 1];
    expect(lastSim?.['IsAuthenticated']).toBe(false);
    expect(el.querySelector('[data-testid="rbs-sim-result"]')?.textContent).toContain('Spoofed sender held.');
    fixture.destroy();
  });
});
