import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import {
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  MJInboxWorkspaceController,
} from '../index.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const SAMPLE_AVATAR_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2mIAAAAASUVORK5CYII=';

function makeThread(id: string, overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: id,
    AccountID: 'acct-1',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: `Subject for ${id}`,
    Snippet: `Snippet for ${id}`,
    SenderName: `Sender ${id}`,
    SenderAddress: `${id}@memberorg.org`,
    Participants: [
      { Name: `Sender ${id}`, Address: `${id}@memberorg.org`, Role: 'From', IsExternal: true },
    ],
    LastActivityAt: '2026-12-25T10:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    PromotionState: 'None',
    EntityLinks: [],
    Messages: [
      {
        ID: `msg-${id}`,
        ThreadID: id,
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: `Sender ${id}`,
        SenderAddress: `${id}@memberorg.org`,
        Recipients: [{ Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: `Subject for ${id}`,
        BodyPlainText: `Plain text body for ${id}`,
        BodyHTML: `<p>Rich HTML body for <b>${id}</b></p>`,
        SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
        IsExternalAudience: true,
      },
    ],
    IsHydrated: true,
    HydrationError: null,
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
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
      },
    ],
    Accounts: [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Work Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: threads,
    TotalThreadCount: threads.length,
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
      UserPolicyID: null,
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    IsLoading: false,
    LoadError: null,
  };
}

describe('Zero-Flash Diff & DOM Identity Preservation (L1)', () => {
  describe('MJInboxThreadListController', () => {
    it('preserves exact DOM identity (===) for rows and avatar <img> nodes on identical Update()', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const resolveAvatar = vi.fn(async () => SAMPLE_AVATAR_DATA_URL);
      const t1 = makeThread('thread-1', { LastActivityAt: '2026-12-25T10:00:00.000Z' });
      const t2 = makeThread('thread-2', { LastActivityAt: '2026-12-25T09:00:00.000Z' });

      const ctrl = new MJInboxThreadListController({
        Threads: [t1, t2],
        ActiveView: 'inbox',
        SelectedThreadID: 'thread-1',
        UnreadOnly: false,
        Density: 'comfortable',
        OnResolveParticipantAvatar: resolveAvatar,
      });
      ctrl.Mount(host);
      await flushMicrotasks();

      const row1Before = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]');
      const row2Before = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-2"]');
      const img1Before = row1Before?.querySelector('img.mj-inbox-avatar-img');
      const img2Before = row2Before?.querySelector('img.mj-inbox-avatar-img');
      expect(row1Before).toBeTruthy();
      expect(img1Before).toBeTruthy();
      expect(img2Before).toBeTruthy();

      const mutationCount = { total: 0 };
      const observer = new MutationObserver((records) => {
        mutationCount.total += records.length;
      });
      observer.observe(host, { childList: true, subtree: true, attributes: true, characterData: true });

      // Simulate silent sync returning cloned identical thread objects
      ctrl.Update({
        Threads: [
          makeThread('thread-1', { LastActivityAt: '2026-12-25T10:00:00.000Z' }),
          makeThread('thread-2', { LastActivityAt: '2026-12-25T09:00:00.000Z' }),
        ],
        SelectedThreadID: 'thread-1',
      });
      await flushMicrotasks();
      observer.disconnect();

      expect(mutationCount.total).toBe(0);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).toBe(row2Before);
      expect(row1Before?.querySelector('img.mj-inbox-avatar-img')).toBe(img1Before);
      expect(row2Before?.querySelector('img.mj-inbox-avatar-img')).toBe(img2Before);
      expect(resolveAvatar).toHaveBeenCalledTimes(2);

      ctrl.Destroy();
      host.remove();
    });

    it('switches SelectedThreadID in place without tearing down rows or avatar <img> nodes', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const resolveAvatar = vi.fn(async () => SAMPLE_AVATAR_DATA_URL);
      const afterSelect = vi.fn();
      const t1 = makeThread('thread-1');
      const t2 = makeThread('thread-2');

      const ctrl = new MJInboxThreadListController({
        Threads: [t1, t2],
        ActiveView: 'inbox',
        SelectedThreadID: 'thread-1',
        UnreadOnly: false,
        Density: 'comfortable',
        OnResolveParticipantAvatar: resolveAvatar,
        OnAfterThreadSelect: afterSelect,
      });
      ctrl.Mount(host);
      await flushMicrotasks();

      const row1Before = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]')!;
      const row2Before = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-2"]')!;
      const img1Before = row1Before.querySelector('img.mj-inbox-avatar-img')!;
      const img2Before = row2Before.querySelector('img.mj-inbox-avatar-img')!;

      // Switch via Update()
      ctrl.Update({ SelectedThreadID: 'thread-2' });
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).toBe(row2Before);
      expect(row1Before.getAttribute('aria-selected')).toBe('false');
      expect(row2Before.getAttribute('aria-selected')).toBe('true');
      expect(row1Before.querySelector('img.mj-inbox-avatar-img')).toBe(img1Before);
      expect(row2Before.querySelector('img.mj-inbox-avatar-img')).toBe(img2Before);

      // Switch back via delegated click on row1
      row1Before.click();
      expect(afterSelect).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(row1Before.getAttribute('aria-selected')).toBe('true');
      expect(row2Before.getAttribute('aria-selected')).toBe('false');
      expect(row1Before.querySelector('img.mj-inbox-avatar-img')).toBe(img1Before);
      expect(resolveAvatar).toHaveBeenCalledTimes(2);

      ctrl.Destroy();
      host.remove();
    });

    it('reconciles prepended, updated, and removed rows in place while preserving unchanged sibling DOM nodes and scrollTop', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const resolveAvatar = vi.fn(async () => SAMPLE_AVATAR_DATA_URL);
      const t1 = makeThread('thread-1', { LastActivityAt: '2026-12-25T10:00:00.000Z' });
      const t2 = makeThread('thread-2', { LastActivityAt: '2026-12-25T09:00:00.000Z' });

      const ctrl = new MJInboxThreadListController({
        Threads: [t1, t2],
        ActiveView: 'inbox',
        SelectedThreadID: 'thread-1',
        UnreadOnly: false,
        Density: 'comfortable',
        OnResolveParticipantAvatar: resolveAvatar,
      });
      ctrl.Mount(host);
      await flushMicrotasks();

      const listEl = host.querySelector<HTMLElement>('.mj-inbox-stream-list')!;
      const countEl = host.querySelector<HTMLElement>('.mj-inbox-stream-count')!;
      listEl.scrollTop = 140;

      const row1Before = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-1"]')!;
      const row2Before = host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-2"]')!;
      const img1Before = row1Before.querySelector('img.mj-inbox-avatar-img')!;
      const img2Before = row2Before.querySelector('img.mj-inbox-avatar-img')!;

      // Prepend a newly synced thread-0 at the top
      const t0 = makeThread('thread-0', { LastActivityAt: '2026-12-25T11:00:00.000Z' });
      ctrl.Update({ Threads: [t0, t1, t2] });
      await flushMicrotasks();

      expect(host.querySelector('.mj-inbox-stream-count')).toBe(countEl);
      expect(countEl.textContent).toBe('3');
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).toBe(row2Before);
      expect(row1Before.querySelector('img.mj-inbox-avatar-img')).toBe(img1Before);
      expect(row2Before.querySelector('img.mj-inbox-avatar-img')).toBe(img2Before);
      expect(listEl.scrollTop).toBe(140);
      expect(Array.from(listEl.querySelectorAll('.mj-inbox-thread-row')).map((el) => (el as HTMLElement).dataset['threadId'])).toEqual([
        'thread-0',
        'thread-1',
        'thread-2',
      ]);

      // Remove thread-0 and mutate thread-2 only — thread-1 stays untouched
      const t2Updated = makeThread('thread-2', { LastActivityAt: '2026-12-25T09:00:00.000Z', IsRead: true });
      ctrl.Update({ Threads: [t1, t2Updated] });
      expect(countEl.textContent).toBe('2');
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-0"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).not.toBe(row2Before);
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-2"]')?.dataset['unread']).toBe('false');

      ctrl.Destroy();
      host.remove();
    });

    it('toggles density repeatedly without stale closures while preserving row DOM identity', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      let density: 'comfortable' | 'compact' = 'comfortable';
      const ctrl = new MJInboxThreadListController({
        Threads: [makeThread('thread-1')],
        ActiveView: 'inbox',
        SelectedThreadID: 'thread-1',
        UnreadOnly: false,
        Density: density,
        OnToggleDensity: (next) => {
          density = next;
          ctrl.Update({ Density: next });
        },
      });
      ctrl.Mount(host);

      const rowBefore = host.querySelector('[data-testid="inbox-thread-row-thread-1"]');
      const densityBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-density-toggle"]')!;

      densityBtn.click();
      expect(density).toBe('compact');
      expect(densityBtn.textContent).toBe('Cozy');
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(rowBefore);

      densityBtn.click();
      expect(density).toBe('comfortable');
      expect(densityBtn.textContent).toBe('Compact');
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(rowBefore);

      ctrl.Destroy();
      host.remove();
    });
  });

  describe('MJInboxThreadDetailController', () => {
    it('preserves exact <iframe srcdoc> DOM identity (===) and scroll position on identical Update()', () => {
      const scrollWrap = document.createElement('div');
      scrollWrap.className = 'mj-inbox-reader-scroll';
      const host = document.createElement('div');
      scrollWrap.appendChild(host);
      document.body.appendChild(scrollWrap);

      const ctrl = new MJInboxThreadDetailController({
        Thread: makeThread('thread-1'),
        AccountAddress: 'claire@cheese-federation.org',
        ThreadViewMode: 'classic',
        HtmlEmailCanvasMode: 'match-theme',
        OnSetThreadTags: async () => ({ Success: true, ThreadID: 'thread-1', Tags: [] }),
      });
      ctrl.Mount(host);

      const detailBefore = host.querySelector('[data-testid="inbox-thread-detail"]');
      const iframeBefore = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame');
      expect(detailBefore).toBeTruthy();
      expect(iframeBefore).toBeTruthy();
      scrollWrap.scrollTop = 260;

      // Open the tag picker popover so we also prove no-op Update() does not wipe active user interaction state
      (
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-add-tag-btn"]') ??
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-header-tag-btn"]')
      )?.click();
      const tagInputBefore = host.querySelector<HTMLInputElement>('[data-testid="inbox-thread-add-tag-input"]');
      expect(tagInputBefore).toBeTruthy();
      const iframeAfterTagOpen = host.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame');
      expect(iframeAfterTagOpen).toBeTruthy();

      // Now simulate a silent background sync passing a freshly cloned identical Thread object
      ctrl.Update({
        Thread: makeThread('thread-1'),
        AccountAddress: 'claire@cheese-federation.org',
        ThreadViewMode: 'classic',
        HtmlEmailCanvasMode: 'match-theme',
      });

      expect(host.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeAfterTagOpen);
      expect(host.querySelector('[data-testid="inbox-thread-add-tag-input"]')).toBe(tagInputBefore);
      expect(scrollWrap.scrollTop).toBe(260);

      // Genuine data change (new message or tag) MUST re-render cleanly
      const updatedThread = makeThread('thread-1', { Tags: ['Urgent'] });
      ctrl.Update({ Thread: updatedThread });
      expect(host.querySelector('[data-testid="inbox-thread-tag-pill"]')?.textContent).toContain('Urgent');

      ctrl.Destroy();
      scrollWrap.remove();
    });

    it('keeps explicit HTML/plain-text toggle working after no-op Update() skips', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const ctrl = new MJInboxThreadDetailController({
        Thread: makeThread('thread-1'),
      });
      ctrl.Mount(host);

      const iframeBefore = host.querySelector('iframe.mj-inbox-sandbox-frame');
      expect(iframeBefore).toBeTruthy();

      // No-op update
      ctrl.Update({ Thread: makeThread('thread-1') });
      expect(host.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);

      // Explicit user toggle to Plain Text
      const toggleBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-html-toggle-msg-thread-1"]')!;
      toggleBtn.click();
      expect(host.querySelector('iframe.mj-inbox-sandbox-frame')).toBeNull();
      expect(host.querySelector('.mj-inbox-msg-body')?.textContent).toContain('Plain text body for thread-1');

      ctrl.Destroy();
      host.remove();
    });
  });

  describe('MJInboxWorkspaceController end-to-end zero-flash behavior', () => {
    it('preserves topbar, left rail, list rows, avatars, and reading-pane <iframe> on silent no-op UpdateData()', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const resolveAvatar = vi.fn(async () => SAMPLE_AVATAR_DATA_URL);
      const t1 = makeThread('thread-1', { LastActivityAt: '2026-12-25T10:00:00.000Z' });
      const t2 = makeThread('thread-2', { LastActivityAt: '2026-12-25T09:00:00.000Z' });

      const ctrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([t1, t2]),
        Callbacks: {
          OnResolveParticipantAvatar: resolveAvatar,
          OnSyncAllAccounts: async () => undefined,
        },
      });
      ctrl.Mount(host);
      await flushMicrotasks();

      const topbarBefore = host.querySelector('header.mj-inbox-topbar');
      const railBefore = host.querySelector('aside.mj-inbox-rail');
      const row1Before = host.querySelector('[data-testid="inbox-thread-row-thread-1"]');
      const row2Before = host.querySelector('[data-testid="inbox-thread-row-thread-2"]');
      const img1Before = row1Before?.querySelector('img.mj-inbox-avatar-img');
      const iframeBefore = host.querySelector('iframe.mj-inbox-sandbox-frame');

      expect(topbarBefore).toBeTruthy();
      expect(railBefore).toBeTruthy();
      expect(row1Before).toBeTruthy();
      expect(img1Before).toBeTruthy();
      expect(iframeBefore).toBeTruthy();

      // Silent no-op UpdateData() with fresh clones
      ctrl.UpdateData(
        makeWorkspaceData([
          makeThread('thread-1', { LastActivityAt: '2026-12-25T10:00:00.000Z' }),
          makeThread('thread-2', { LastActivityAt: '2026-12-25T09:00:00.000Z' }),
        ]),
      );
      await flushMicrotasks();

      expect(host.querySelector('header.mj-inbox-topbar')).toBe(topbarBefore);
      expect(host.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).toBe(row2Before);
      expect(row1Before?.querySelector('img.mj-inbox-avatar-img')).toBe(img1Before);
      expect(host.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);

      // Adding a new unrelated thread preserves existing sibling rows AND never recreates the open thread's <iframe>!
      const t0 = makeThread('thread-0', { LastActivityAt: '2026-12-25T11:00:00.000Z' });
      ctrl.UpdateData(makeWorkspaceData([t0, t1, t2]));
      await flushMicrotasks();

      expect(host.querySelector('[data-testid="inbox-thread-row-thread-0"]')).toBeTruthy();
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-1"]')).toBe(row1Before);
      expect(host.querySelector('[data-testid="inbox-thread-row-thread-2"]')).toBe(row2Before);
      expect(row1Before?.querySelector('img.mj-inbox-avatar-img')).toBe(img1Before);
      expect(host.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);
      // Left rail Inbox count updated cleanly from 2 -> 3
      expect(host.querySelector('[data-testid="inbox-view-inbox"] .mj-inbox-rail-count')?.textContent).toBe('3');

      ctrl.Destroy();
      host.remove();
    });

    it('keeps live sync spinner responsive in the left rail without tearing down the rail DOM', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      let resolveSync: (() => void) | null = null;
      const ctrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([makeThread('thread-1')]),
        Callbacks: {
          OnSyncAllAccounts: () =>
            new Promise<void>((resolve) => {
              resolveSync = resolve;
            }),
        },
      });
      ctrl.Mount(host);

      const railBefore = host.querySelector('aside.mj-inbox-rail');
      const syncBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-sync-all-btn"]')!;
      expect(railBefore).toBeTruthy();
      expect(syncBtn.querySelector('i.fa-spin')).toBeNull();

      syncBtn.click();
      expect(host.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(host.querySelector('[data-testid="inbox-sync-all-btn"]')).toBe(syncBtn);
      expect(syncBtn.querySelector('i.fa-spin')).toBeTruthy();

      resolveSync!();
      await flushMicrotasks();
      expect(host.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(host.querySelector('[data-testid="inbox-sync-all-btn"]')).toBe(syncBtn);
      expect(syncBtn.querySelector('i.fa-spin')).toBeNull();

      // Host-driven IsRefreshing flag also spins the sync icon in place without rebuilding the rail
      ctrl.UpdateData({ ...makeWorkspaceData([makeThread('thread-1')]), IsRefreshing: true });
      expect(host.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(syncBtn.querySelector('i.fa-spin')).toBeTruthy();

      ctrl.UpdateData({ ...makeWorkspaceData([makeThread('thread-1')]), IsRefreshing: false });
      expect(host.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(syncBtn.querySelector('i.fa-spin')).toBeNull();

      ctrl.Destroy();
      host.remove();
    });

    it('keeps already-rendered calendar events visible without flashing loading overlay on manual RefreshCalendar()', async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);

      let callCount = 0;
      let releaseRefresh!: () => void;
      const now = new Date('2026-12-25T12:00:00.000Z');
      const ctrl = new MJInboxWorkspaceController({
        Data: { ...makeWorkspaceData([makeThread('thread-1')]), InitialView: 'calendar' },
        CalendarNow: now,
        Callbacks: {
          OnLoadCalendarEvents: async () => {
            callCount++;
            if (callCount > 1) {
              await new Promise<void>((resolve) => {
                releaseRefresh = resolve;
              });
            }
            return {
              Success: true,
              Events: [
                {
                  ID: 'acct-1::primary::evt-1',
                  SourceID: 'acct-1::primary',
                  AccountID: 'acct-1',
                  CalendarID: 'primary',
                  ExternalEventID: 'evt-1',
                  Subject: 'Architecture Review',
                  StartIso: '2026-12-25T14:00:00.000Z',
                  EndIso: '2026-12-25T15:00:00.000Z',
                  IsAllDay: false,
                  IsOrganizer: true,
                  Attendees: [],
                  IsCancelled: false,
                  ShowAs: 'busy',
                  ResponseStatus: 'Accepted',
                  ColorSlot: 'brand',
                  ProviderLabel: 'Outlook',
                },
              ],
              Sources: [
                {
                  SourceID: 'acct-1::primary',
                  AccountID: 'acct-1',
                  CalendarID: 'primary',
                  DisplayName: 'Work Calendar',
                  AccountEmail: 'claire@cheese-federation.org',
                  ProviderDriver: 'OutlookGraph',
                  ProviderName: 'Microsoft Graph',
                  ColorSlot: 'brand',
                  IsPrimary: true,
                  CanEdit: true,
                  Visible: true,
                  BlocksAvailability: true,
                  HealthStatus: 'Healthy',
                  Capabilities: {
                    SupportsCalendarRead: true,
                    SupportsCalendarWrite: true,
                    SupportsFreeBusy: true,
                    SupportsFindMeetingTimes: true,
                    SupportsRSVP: true,
                    SupportsRecurrence: true,
                    SupportsOnlineMeetingCreation: true,
                    OnlineMeetingProvider: 'teams',
                    SupportsMultipleCalendars: true,
                    SupportsRoomResources: false,
                    SupportsIncrementalSync: false,
                  },
                },
              ],
              IncompleteSources: [],
            };
          },
        },
      });
      ctrl.Mount(host);
      await flushMicrotasks();

      expect(host.textContent).toContain('Architecture Review');
      expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();

      // Trigger manual same-window RefreshCalendar -> MUST NOT flash loading overlay over existing events
      const refreshPromise = ctrl.RefreshCalendar();
      expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
      expect(host.textContent).toContain('Architecture Review');

      releaseRefresh();
      await refreshPromise;
      await flushMicrotasks();
      expect(host.querySelector('[data-testid="cal-loading-overlay"]')).toBeNull();
      expect(host.textContent).toContain('Architecture Review');

      ctrl.Destroy();
      host.remove();
    });
  });
});
