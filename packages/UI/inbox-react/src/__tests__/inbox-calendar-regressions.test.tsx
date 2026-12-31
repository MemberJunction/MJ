import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import {
  CreateIcfCalendarFixtureEvents,
  CreateIcfCalendarFixtureSources,
} from '@memberjunction/calendar-core';
import { CreateFailClosedGovernancePolicy, type InboxWorkspaceData } from '@memberjunction/inbox-core';
import { MJInboxCalendarWorkspace } from '../components/inbox-calendar-react-wrappers.js';
import { MJInboxWorkspace } from '../components/inbox-react-wrappers.js';

describe('MJInboxCalendarWorkspace Astra R1 Regressions (H12, M9)', () => {
  it('H12: forwards IncompleteSources and renders cal-incomplete-banner', () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const { container } = render(
      <MJInboxCalendarWorkspace
        Sources={sources}
        Events={events}
        IncompleteSources={[
          { SourceID: 'icf-google::primary', DisplayName: 'Google — Board & Advisory', ErrorMessage: 'Timeout' },
        ]}
        AnchorDateKey="2026-10-15"
      />,
    );
    const banner = container.querySelector('[data-testid="cal-incomplete-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Google — Board & Advisory');
  });

  it('M9: uncontrolled mode switch to Month persists across unrelated parent re-renders', () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const { container, rerender } = render(
      <MJInboxCalendarWorkspace
        Sources={sources}
        Events={events}
        AnchorDateKey="2026-10-15"
      />,
    );
    const monthBtn = container.querySelector<HTMLButtonElement>('[data-testid="cal-view-month-btn"]')!;
    fireEvent.click(monthBtn);
    expect(container.querySelector('[data-testid="cal-month-view"]')).not.toBeNull();

    // Unrelated re-render with updated Events reference must NOT revert Month back to Week!
    rerender(
      <MJInboxCalendarWorkspace
        Sources={sources}
        Events={[...events]}
        AnchorDateKey="2026-10-15"
      />,
    );
    expect(container.querySelector('[data-testid="cal-month-view"]')).not.toBeNull();
  });

  it('R2-H1: rerendering MJInboxWorkspace with removed accounts and a replacement loader never invokes the old loader for the new account set', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const baseData: InboxWorkspaceData = {
      Threads: [],
      ChannelTypes: [],
      Accounts: [
        {
          ID: 'acct-1',
          ChannelTypeID: 'ch-1',
          ChannelName: 'Outlook',
          DisplayLabel: 'Work',
          AddressOrHandle: 'a@example.com',
          IsActive: true,
          UnreadCount: 0,
        },
      ],
      Rules: [],
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
      Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {} },
      InitialView: 'calendar',
    };

    const oldLoader = vi.fn(async () => ({
      Success: true,
      Events: events,
      Sources: sources,
      IncompleteSources: [],
    }));
    const newLoader = vi.fn(async () => ({
      Success: true,
      Events: [],
      Sources: [],
      IncompleteSources: [],
    }));

    const { rerender, unmount } = render(
      <MJInboxWorkspace
        Data={baseData}
        CurrentUserID="user-a"
        Callbacks={{ OnLoadCalendarEvents: oldLoader }}
      />,
    );
    await new Promise((r) => setTimeout(r, 10));
    const oldCallsBeforeRemoval = oldLoader.mock.calls.length;

    rerender(
      <MJInboxWorkspace
        Data={{ ...baseData, Accounts: [] }}
        CurrentUserID="user-a"
        Callbacks={{ OnLoadCalendarEvents: newLoader }}
      />,
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(oldLoader.mock.calls.length).toBe(oldCallsBeforeRemoval);
    expect(newLoader.mock.calls.length).toBeGreaterThanOrEqual(1);
    unmount();
  });

  it('R3-H1: rerendering MJInboxWorkspace from authenticated CurrentUserID to undefined clears prior user data and loads new email-scoped user', async () => {
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    const baseData: InboxWorkspaceData = {
      Threads: [],
      ChannelTypes: [],
      Accounts: [],
      Rules: [],
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
      Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {} },
      InitialView: 'calendar',
    };

    const loaderA = vi.fn(async () => ({ Success: true, Events: events, Sources: sources, IncompleteSources: [] }));
    const loaderB = vi.fn(async () => ({ Success: true, Events: [], Sources: [], IncompleteSources: [] }));

    const { container, rerender, unmount } = render(
      <MJInboxWorkspace
        Data={baseData}
        CurrentUserID="user-a"
        CurrentUserAddress="a@example.com"
        Callbacks={{ OnLoadCalendarEvents: loaderA }}
      />,
    );
    await new Promise((r) => setTimeout(r, 10));

    rerender(
      <MJInboxWorkspace
        Data={baseData}
        CurrentUserID={undefined}
        CurrentUserAddress="b@example.com"
        Callbacks={{ OnLoadCalendarEvents: loaderB }}
      />,
    );
    await new Promise((r) => setTimeout(r, 15));

    expect(loaderB).toHaveBeenCalled();
    expect(container.textContent?.includes(events[0]!.Subject)).toBe(false);
    unmount();
  });
});
