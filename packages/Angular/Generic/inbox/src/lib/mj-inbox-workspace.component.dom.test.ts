import { describe, expect, it } from 'vitest';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CreateFailClosedGovernancePolicy, type InboxWorkspaceData } from '@memberjunction/inbox-core';
import { MJInboxWorkspaceComponent } from './mj-inbox-workspace.component';

function buildTestData(): InboxWorkspaceData {
  return {
    ChannelTypes: [],
    Accounts: [],
    Threads: [],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

describe('MJInboxWorkspaceComponent (L1A Angular wrapper)', () => {
  it('mounts the exact L1 Vanilla DOM workspace controller with 0px empty slots and onboarding CTA', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, {
      imports: [MJInboxWorkspaceComponent],
    });
    const comp = fixture.componentInstance;
    comp.Data = buildTestData();

    let requestedCount = 0;
    comp.OpenConnectedAccountsRequested.subscribe(() => {
      requestedCount++;
    });

    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="inbox-workspace-root"]')).not.toBeNull();
    expect(root.querySelector('[data-testid="inbox-slot-top-banner"]')?.childElementCount).toBe(0);

    const cta = root.querySelector<HTMLButtonElement>('[data-testid="inbox-onboarding-connect-cta"]');
    expect(cta).not.toBeNull();
    cta!.click();
    expect(requestedCount).toBe(1);

    fixture.destroy();
  });
});
