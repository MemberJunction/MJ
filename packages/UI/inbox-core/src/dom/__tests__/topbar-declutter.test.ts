/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  CreateInitialStreamState,
  SelectVisibleThreads,
  ThreadMatchesListFilter,
  type InboxChannelTypeModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeChannel(): InboxChannelTypeModel {
  return {
    ID: 'ch-outlook',
    Name: 'Outlook',
    DisplayName: 'Outlook Mail',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    AuthMode: 'OAuthDelegated',
    Icon: 'fa-solid fa-envelope',
    IsActive: true,
    Capabilities: {
      Shape: 'Mail',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  };
}

function makeThread(overrides: Partial<InboxThreadModel> & { ID: string; Subject: string }): InboxThreadModel {
  return {
    AccountID: 'acct-1',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook Mail',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Snippet: 'Default preview snippet',
    SenderName: 'Alex Rivera',
    SenderAddress: 'alex@acme.example',
    Participants: [{ Name: 'Alex Rivera', Address: 'alex@acme.example', IsExternal: false }],
    LastActivityAt: '2026-12-30T10:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: `msg-${overrides.ID}`,
        ThreadID: overrides.ID,
        Direction: 'Inbound',
        SenderName: overrides.SenderName ?? 'Alex Rivera',
        SenderAddress: overrides.SenderAddress ?? 'alex@acme.example',
        Recipients: [{ Name: 'Me', Address: 'me@acme.example', IsExternal: false }],
        SentOrReceivedAt: overrides.LastActivityAt ?? '2026-12-30T10:00:00.000Z',
        BodyText: overrides.Snippet ?? 'Default preview snippet',
        IsRead: overrides.IsRead ?? false,
        IsDraft: false,
        OutboxState: 'None',
        Attachments: [],
        EntityLinks: [],
      },
    ],
    ...overrides,
  };
}

function makeWorkspaceData(threads?: InboxThreadModel[]): InboxWorkspaceData {
  return {
    ChannelTypes: [makeChannel()],
    Accounts: [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Work Mail',
        AddressOrHandle: 'me@acme.example',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: threads ?? [
      makeThread({
        ID: 'thr-budget',
        Subject: 'Q4 Budget Approval',
        SenderName: 'Elena Rossi',
        SenderAddress: 'elena@icf.example',
        Snippet: 'Please review the attached capital plan.',
        Tags: ['Finance'],
        IsRead: false,
        LastActivityAt: '2026-12-30T12:00:00.000Z',
      }),
      makeThread({
        ID: 'thr-launch',
        Subject: 'Product Launch Checklist',
        SenderName: 'Marcus Vance',
        SenderAddress: 'marcus@icf.example',
        Snippet: 'Final QA signoff for release 6.4.',
        ContainerName: 'Engineering',
        SubContainerName: 'releases',
        Tags: ['Launch'],
        IsRead: false,
        LastActivityAt: '2026-12-30T11:00:00.000Z',
        EntityLinks: [
          {
            ID: 'lnk-1',
            ThreadID: 'thr-launch',
            EntityID: 'ent-projects',
            EntityName: 'MJ: Projects',
            RecordID: 'proj-1',
            DisplayName: 'Project Aurora',
            MatchedText: 'Aurora',
            State: 'Confirmed',
            Confidence: 0.96,
          },
          {
            ID: 'lnk-dismissed',
            ThreadID: 'thr-launch',
            EntityID: 'ent-projects',
            EntityName: 'MJ: Projects',
            RecordID: 'proj-2',
            DisplayName: 'Dismissed Secret',
            MatchedText: 'Secret',
            State: 'Dismissed',
            Confidence: 0.5,
          },
        ],
      }),
      makeThread({
        ID: 'thr-read',
        Subject: 'Weekly Notes',
        SenderName: 'Priya Nair',
        SenderAddress: 'priya@icf.example',
        Snippet: 'Summary from Monday standup.',
        IsRead: true,
        LastActivityAt: '2026-12-30T09:00:00.000Z',
      }),
    ],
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

describe('ThreadMatchesListFilter & SelectVisibleThreads (L0 inline list filter)', () => {
  it('matches case-insensitively across subject, sender, snippet, tags, channel container, and active entity links', () => {
    const data = makeWorkspaceData();
    const budget = data.Threads[0]!;
    const launch = data.Threads[1]!;

    expect(ThreadMatchesListFilter(budget, '')).toBe(true);
    expect(ThreadMatchesListFilter(budget, '   ')).toBe(true);
    expect(ThreadMatchesListFilter(budget, 'budget')).toBe(true);
    expect(ThreadMatchesListFilter(budget, 'ELENA@ICF')).toBe(true);
    expect(ThreadMatchesListFilter(budget, 'capital plan')).toBe(true);
    expect(ThreadMatchesListFilter(budget, 'finance')).toBe(true);
    expect(ThreadMatchesListFilter(launch, 'releases')).toBe(true);
    expect(ThreadMatchesListFilter(launch, 'engineering')).toBe(true);
    expect(ThreadMatchesListFilter(launch, 'project aurora')).toBe(true);
    // Dismissed links must NOT match
    expect(ThreadMatchesListFilter(launch, 'dismissed secret')).toBe(false);
    expect(ThreadMatchesListFilter(budget, 'nonexistent-xyz')).toBe(false);
  });

  it('filters visible threads in SelectVisibleThreads including on custom server views', () => {
    const data = makeWorkspaceData();
    const state = CreateInitialStreamState({ ListFilterQuery: 'aurora' });
    const visible = SelectVisibleThreads(data.Threads, state);
    expect(visible.map((t) => t.ID)).toEqual(['thr-launch']);

    const customViewState = CreateInitialStreamState({
      ActiveUserViewID: 'uv-custom',
      ActiveUserViewIsCustom: true,
      ListFilterQuery: 'elena',
    });
    expect(SelectVisibleThreads(data.Threads, customViewState).map((t) => t.ID)).toEqual(['thr-budget']);
  });
});

describe('Unified Inbox 2-Zone Top Bar Declutter (L1 DOM)', () => {
  it('renders a crisp 2-zone top bar without redundant search, topbar triage, or standalone ? button', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(),
      ShowSchedulingTab: true,
      Callbacks: {
        OnLoadCalendarEvents: async () => ({ Events: [] }),
        OnTriageThread: async (threadID) => ({ Success: true, ThreadID: threadID }),
      },
    });
    ctrl.Mount(host);
    try {
      const topbar = host.querySelector<HTMLElement>('header.mj-inbox-topbar')!;
      expect(topbar).not.toBeNull();
      // Strictly 2 zones: left switcher & right actions
      expect(topbar.children).toHaveLength(2);
      expect(topbar.children[0]!.classList.contains('mj-inbox-topbar-left')).toBe(true);
      expect(topbar.children[1]!.classList.contains('mj-inbox-topbar-right')).toBe(true);

      // Left zone: segmented [Inbox | Calendar | Scheduling] switcher
      const left = topbar.querySelector('.mj-inbox-topbar-left')!;
      expect(left.querySelector('[data-testid="inbox-mode-inbox-btn"]')).not.toBeNull();
      expect(left.querySelector('[data-testid="inbox-mode-calendar-btn"]')).not.toBeNull();
      expect(left.querySelector('[data-testid="inbox-mode-scheduling-btn"]')).not.toBeNull();

      // Removed from topbar: search trigger, AI Triage Unread, standalone ? button
      expect(topbar.querySelector('[data-testid="inbox-open-search-btn"]')).toBeNull();
      expect(topbar.querySelector('.mj-inbox-search-trigger')).toBeNull();
      expect(topbar.querySelector('[data-testid="inbox-triage-unread-btn"]')).toBeNull();
      expect(topbar.querySelector('[data-testid="inbox-open-shortcuts-btn"]')).toBeNull();

      // Right zone: [My Day] · [+ Compose] · [⚙]
      const right = topbar.querySelector('.mj-inbox-topbar-right')!;
      const rightTestIds = Array.from(right.children).map((el) => (el as HTMLElement).dataset['testid']);
      expect(rightTestIds).toEqual([
        'inbox-my-day-toggle-btn',
        'inbox-compose-btn',
        'inbox-open-governance-btn',
      ]);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('tucks Preferences and Keyboard Shortcuts (?) inside the ⚙ popover menu with toggle, Escape, and outside-click dismiss', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(),
      ShowSchedulingTab: true,
    });
    ctrl.Mount(host);
    try {
      const gearBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!;
      expect(gearBtn.getAttribute('aria-haspopup')).toBe('menu');
      expect(gearBtn.getAttribute('aria-expanded')).toBe('false');
      expect(gearBtn.dataset['skipAutoMarkRead']).toBe('true');

      // 1. Click opens menu with Preferences + Keyboard Shortcuts (?)
      gearBtn.click();
      const menu = host.querySelector<HTMLElement>('[data-testid="inbox-settings-menu"]');
      expect(menu).not.toBeNull();
      expect(menu!.getAttribute('role')).toBe('menu');
      expect(gearBtn.getAttribute('aria-expanded')).toBe('true');
      const prefsItem = menu!.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!;
      const shortcutsItem = menu!.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-shortcuts"]')!;
      expect(prefsItem.textContent).toContain('Preferences');
      expect(shortcutsItem.textContent).toContain('Keyboard Shortcuts');
      expect(shortcutsItem.textContent).toContain('?');

      // 2. Clicking gear again (even with real-browser pointerdown + mousedown) toggles menu closed
      gearBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      gearBtn.click();
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).toBeNull();
      expect(gearBtn.getAttribute('aria-expanded')).toBe('false');

      // 3. Re-open and press Escape -> closes menu and restores focus to gear button
      gearBtn.click();
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).toBeNull();
      expect(gearBtn.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(gearBtn);

      // 4. Open menu -> click Keyboard Shortcuts -> opens shortcuts modal
      gearBtn.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-shortcuts"]')!.click();
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).toBeNull();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-utility-modal-shortcuts"]')?.dataset['open']).toBe(
        'true',
      );
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-utility-close"]')!.click();

      // 5. Open menu -> click Preferences -> opens 4-tab Settings drawer
      gearBtn.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-settings-drawer"]')).not.toBeNull();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-utility-close"]')!.click();

      // 6. Outside mousedown dismisses open menu
      gearBtn.click();
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).not.toBeNull();
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      expect(host.querySelector('[data-testid="inbox-settings-menu"]')).toBeNull();
      expect(gearBtn.getAttribute('aria-expanded')).toBe('false');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('places AI Triage Unread in the middle-column thread list toolbar with data-skip-auto-mark-read="true" and updates progress in-place', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const triagedIds: string[] = [];
    let resolveFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });

    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(),
      Callbacks: {
        OnTriageThread: vi.fn(async (threadID: string) => {
          triagedIds.push(threadID);
          if (triagedIds.length === 1) {
            await firstGate;
          }
          return {
            Success: true,
            ThreadID: threadID,
            Priority: 'High' as const,
            Summary: 'Needs decision',
          };
        }),
      },
    });
    ctrl.Mount(host);
    try {
      const topbar = host.querySelector('header.mj-inbox-topbar')!;
      const listPane = host.querySelector('[data-testid="inbox-thread-list"]')!;
      const streamControls = listPane.querySelector('.mj-inbox-stream-controls')!;

      // Not in topbar; lives in thread list controls beside Unread
      expect(topbar.querySelector('[data-testid="inbox-triage-unread-btn"]')).toBeNull();
      const triageBtn = streamControls.querySelector<HTMLButtonElement>('[data-testid="inbox-triage-unread-btn"]')!;
      expect(triageBtn).not.toBeNull();
      expect(triageBtn.dataset['skipAutoMarkRead']).toBe('true');
      expect(triageBtn.disabled).toBe(false);
      expect(triageBtn.textContent).toContain('AI Triage Unread');

      // Ensure it is right beside Unread
      const controlIds = Array.from(streamControls.children).map((el) => (el as HTMLElement).dataset['testid']);
      const unreadIdx = controlIds.indexOf('inbox-unread-toggle');
      const triageIdx = controlIds.indexOf('inbox-triage-unread-btn');
      const filterIdx = controlIds.indexOf('inbox-list-filter-toggle');
      expect(unreadIdx).toBeGreaterThanOrEqual(0);
      expect(triageIdx).toBe(unreadIdx + 1);
      expect(filterIdx).toBe(triageIdx + 1);

      // Click starts batch triage, updates progress in-place without replacing topbar DOM
      const topbarRightBefore = topbar.querySelector('.mj-inbox-topbar-right');
      triageBtn.click();
      await flushMicrotasks();
      expect(triageBtn.disabled).toBe(true);
      expect(triageBtn.textContent).toContain('Triaging 1/2...');
      expect(topbar.querySelector('.mj-inbox-topbar-right')).toBe(topbarRightBefore);

      // Finish triage
      resolveFirst();
      await flushMicrotasks();
      await flushMicrotasks();
      expect(triagedIds).toEqual(['thr-budget', 'thr-launch']);
      // All unread threads are now triaged -> button disables cleanly
      const triageBtnAfter = streamControls.querySelector<HTMLButtonElement>('[data-testid="inbox-triage-unread-btn"]')!;
      expect(triageBtnAfter.disabled).toBe(true);
      expect(triageBtnAfter.textContent).toContain('AI Triage Unread');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('provides an unobtrusive inline filter toggle/input in the thread list toolbar with focus preservation, Escape, and empty-state clear', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(),
    });
    ctrl.Mount(host);
    try {
      const listPane = host.querySelector('[data-testid="inbox-thread-list"]')!;
      const toggleBtn = listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-list-filter-toggle"]')!;
      const filterBar = listPane.querySelector<HTMLElement>('[data-testid="inbox-list-filter-bar"]')!;
      const input = listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!;

      // Unobtrusive at rest: filter bar hidden
      expect(toggleBtn.dataset['skipAutoMarkRead']).toBe('true');
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(filterBar.hidden).toBe(true);
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(3);

      // Click toggle -> reveals bar & focuses input
      toggleBtn.click();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(filterBar.hidden).toBe(false);
      expect(document.activeElement).toBe(input);

      // Typing filters loaded threads live without losing focus
      input.value = 'Aurora';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(1);
      expect(listPane.querySelector('[data-testid="inbox-thread-row-thr-launch"]')).not.toBeNull();
      expect(listPane.querySelector('.mj-inbox-stream-count')?.textContent).toBe('1');
      expect(document.activeElement).toBe(input);

      // Single-key shortcuts (e.g. 'c' compose) must NOT hijack typing in filter input
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-compose-modal"]')?.dataset['open']).not.toBe('true');

      // Typing non-matching text shows empty filter state with Clear filter button while preserving focus
      input.value = 'zzzz-no-match';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(0);
      expect(listPane.textContent).toContain('No matching messages');
      const liveInputAfterEmpty = listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!;
      expect(document.activeElement).toBe(liveInputAfterEmpty);

      // Clicking "Clear filter" restores all rows
      listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-clear-filter-btn"]')!.click();
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(3);
      expect(listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!.value).toBe('');

      // Escape clears non-empty text first, then collapses on second Escape
      const activeInput = listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!;
      activeInput.value = 'Budget';
      activeInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(1);

      activeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(activeInput.value).toBe('');
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(3);
      expect(listPane.querySelector<HTMLElement>('[data-testid="inbox-list-filter-bar"]')!.hidden).toBe(false);

      activeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(listPane.querySelector<HTMLElement>('[data-testid="inbox-list-filter-bar"]')!.hidden).toBe(true);
      expect(
        listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-list-filter-toggle"]')!.getAttribute(
          'aria-expanded',
        ),
      ).toBe('false');

      // Deep-linking to a filtered-out thread relaxes ListFilterQuery so it is visible
      listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-list-filter-toggle"]')!.click();
      const input2 = listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!;
      input2.value = 'Budget';
      input2.dispatchEvent(new Event('input', { bubbles: true }));
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(1);
      ctrl.ApplyNavigationState({ SelectedThreadID: 'thr-launch' });
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(3);
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thr-launch');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('notifies host when filter changes selection (M1), relaxes filter on ⌘K search pick (M2), preserves Clear filter focus on background update (m1), and exposes disclosure/live-region ARIA (m2/m3)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const viewChanges: Array<string | null> = [];
    const data = makeWorkspaceData();
    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnViewStateChanged: (args) => viewChanges.push(args.SelectedThreadID),
      },
    });
    ctrl.Mount(host);
    try {
      const listPane = host.querySelector('[data-testid="inbox-thread-list"]')!;
      const toggleBtn = listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-list-filter-toggle"]')!;
      const filterBar = listPane.querySelector<HTMLElement>('[data-testid="inbox-list-filter-bar"]')!;
      const statusEl = listPane.querySelector<HTMLElement>('[data-testid="inbox-list-filter-status"]')!;
      const input = listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!;

      // m3: Pure ARIA disclosure semantics (aria-expanded + aria-controls, no aria-pressed)
      expect(toggleBtn.getAttribute('aria-pressed')).toBeNull();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(toggleBtn.getAttribute('aria-controls')).toBe(filterBar.id);
      expect(filterBar.id).toBeTruthy();

      // m2: Polite status region for screen readers
      expect(statusEl.getAttribute('role')).toBe('status');
      expect(statusEl.getAttribute('aria-live')).toBe('polite');
      expect(statusEl.textContent).toBe('');

      // M1: Filtering out the currently selected thread notifies host of the new SelectedThreadID
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thr-budget');
      viewChanges.length = 0;
      toggleBtn.click();
      input.value = 'Aurora';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thr-launch');
      expect(viewChanges).toEqual(['thr-launch']);
      expect(statusEl.textContent).toBe('1 matching message.');

      // Typing a refinement that keeps the same selected thread does NOT spam host notifications
      input.value = 'Project Aurora';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(viewChanges).toEqual(['thr-launch']);

      // M2: Selecting a filtered-out thread from ⌘K search relaxes ListFilterQuery
      ctrl.OpenSearchModal();
      const searchResultBtn = Array.from(
        host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-utility-modal-search"] button'),
      ).find((b) => b.textContent?.includes('Q4 Budget Approval'));
      expect(searchResultBtn).toBeTruthy();
      searchResultBtn!.click();
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thr-budget');
      expect(ctrl.GetStreamState().ListFilterQuery).toBe('');
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(3);

      // m1: Focusing "Clear filter" in empty filtered state survives background UpdateData without losing focus
      input.value = 'no-match-xyz';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(statusEl.textContent).toBe('No matching messages for "no-match-xyz".');
      const clearEmptyBtn = listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-clear-filter-btn"]')!;
      clearEmptyBtn.focus();
      expect(document.activeElement).toBe(clearEmptyBtn);

      ctrl.UpdateData({ ...data });
      expect(listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-clear-filter-btn"]')).toBe(
        clearEmptyBtn,
      );
      expect(document.activeElement).toBe(clearEmptyBtn);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});
