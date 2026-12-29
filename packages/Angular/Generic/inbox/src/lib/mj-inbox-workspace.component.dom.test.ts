import { describe, expect, it, vi } from 'vitest';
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

  it('opens a semantic document through the mounted Wave 2 pane', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      comp.Data = { ...buildTestData(), IsLoading: true };
      fixture.detectChanges();
      expect(comp.OpenDocumentInPreviewPane({
        ContentBase64: 'UG9saWN5', ContentType: 'text/plain', FileName: 'Readme.txt', SizeBytes: 6,
      })).toBe(true);
      const root = fixture.nativeElement as HTMLElement;
      const pane = root.querySelector<HTMLElement>('[data-testid="inbox-attachment-preview-pane"]');
      expect(pane?.hidden).toBe(false);
      expect(pane?.textContent).toContain('Policy');
    } finally {
      fixture.destroy();
    }
  });

  it('upgrades legacy layout inputs and forwards each interaction once through both output paths', () => {
    const fixture = RenderComponentFixture(MJInboxWorkspaceComponent, { imports: [MJInboxWorkspaceComponent] });
    try {
      const comp = fixture.componentInstance;
      const output = vi.fn();
      const callback = vi.fn();
      comp.Data = { ...buildTestData(), IsLoading: true };
      comp.LayoutPrefs = { NavCollapsed: true, InspectorWidth: 365, ThreadViewMode: 'timeline' };
      comp.Callbacks = { OnLayoutChange: callback };
      comp.LayoutPrefsChange.subscribe(output);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-restore-slim-btn"]')!.click();
      root.querySelector<HTMLButtonElement>('[data-testid="inbox-collapse-list-btn"]')!.click();
      expect(comp.LayoutPrefs).toMatchObject({
        NavMode: 'slim', NavCollapsed: false, ListCollapsed: true, InspectorWidth: 365, ThreadViewMode: 'timeline',
      });
      expect(callback).toHaveBeenLastCalledWith(comp.LayoutPrefs);
      expect(output).toHaveBeenLastCalledWith(comp.LayoutPrefs);
      comp.LayoutPrefs = { ...comp.LayoutPrefs };
      fixture.detectChanges();
      expect(output).toHaveBeenCalledTimes(2);
      expect(callback).toHaveBeenCalledTimes(2);
    } finally {
      fixture.destroy();
    }
  });
});
