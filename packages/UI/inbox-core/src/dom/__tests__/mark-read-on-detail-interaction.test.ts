// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BuildNativeNotificationsChannelType,
  CreateFailClosedGovernancePolicy,
  INBOX_NOTIFICATIONS_ACCOUNT_ID,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  INBOX_NOTIFICATIONS_DRIVER_CLASS,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

const EMAIL_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-email-1',
  Name: 'OutlookGraph',
  DisplayName: 'Outlook',
  DriverClass: 'OutlookGraph',
  Category: 'FirstParty',
  AuthMode: 'OAuth2',
  IsActive: true,
};

const TEAMS_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-teams-1',
  Name: 'TeamsDelegatedChat',
  DisplayName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  Category: 'FirstParty',
  AuthMode: 'OAuth2',
  IsActive: true,
  Capabilities: {
    SupportsReactions: true,
    SupportsRichFormatting: true,
    SupportsOutboundAttachments: true,
    SupportedReplyModes: ['Reply'],
    ConversationModel: 'Chat',
  },
};

const EMAIL_ACCOUNT: InboxAccountModel = {
  ID: 'acct-email-1',
  ChannelTypeID: EMAIL_CHANNEL.ID,
  ChannelTypeName: EMAIL_CHANNEL.DisplayName,
  DriverClass: EMAIL_CHANNEL.DriverClass,
  Category: 'FirstParty',
  DisplayLabel: 'Claire Dubois',
  AddressOrHandle: 'claire@cheese-federation.org',
  AccountScope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
};

const TEAMS_ACCOUNT: InboxAccountModel = {
  ID: 'acct-teams-1',
  ChannelTypeID: TEAMS_CHANNEL.ID,
  ChannelTypeName: TEAMS_CHANNEL.DisplayName,
  DriverClass: TEAMS_CHANNEL.DriverClass,
  Category: 'FirstParty',
  DisplayLabel: 'Claire Teams',
  AddressOrHandle: 'claire@cheese-federation.org',
  AccountScope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
};

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function makeEmailThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  const id = overrides.ID ?? 'thread-unread-1';
  return {
    ID: id,
    AccountID: EMAIL_ACCOUNT.ID,
    ChannelTypeID: EMAIL_CHANNEL.ID,
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Email',
    SourceChannelKind: 'Email',
    Subject: 'Q4 Cave Aging Audit',
    Snippet: 'Please review the audit figures and reply.',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@partner-dairy.test',
    Participants: [
      { Name: 'Elena Rossi', Address: 'elena@partner-dairy.test', Role: 'From', IsExternal: true },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
    ],
    LastActivityAt: '2026-12-28T15:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 1,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 2,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [
      {
        ID: 'lnk-entity-1',
        ThreadID: id,
        MessageID: `${id}-msg-2`,
        EntityID: 'ent-account',
        EntityName: 'Accounts',
        RecordID: 'acc-42',
        DisplayName: 'Alpine Dairy Co',
        MatchedText: 'Alpine Dairy Co',
        StartOffset: 21,
        EndOffset: 36,
        Confidence: 0.95,
        State: 'Confirmed',
        SourceOrigin: 'SemanticSpan',
      },
    ],
    IsHydrated: true,
    SupportsReactions: true,
    Messages: [
      {
        ID: `${id}-msg-1`,
        ThreadID: id,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Email',
        SenderName: 'Elena Rossi',
        SenderAddress: 'elena@partner-dairy.test',
        Recipients: [
          { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
        ],
        Subject: 'Q4 Cave Aging Audit',
        BodyPlainText: 'Initial audit summary attached.',
        SentOrReceivedAt: '2026-12-28T14:00:00.000Z',
        IsExternalAudience: true,
      },
      {
        ID: `${id}-msg-2`,
        ThreadID: id,
        Direction: 'Inbound',
        MessageKind: 'Reply',
        SourceChannelKind: 'Email',
        SenderName: 'Elena Rossi',
        SenderAddress: 'elena@partner-dairy.test',
        Recipients: [
          { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
        ],
        Subject: 'Re: Q4 Cave Aging Audit',
        BodyPlainText: 'Please check in with Alpine Dairy Co today.\n\n> On Dec 28, Elena wrote:\n> Initial audit summary attached.',
        SentOrReceivedAt: '2026-12-28T15:00:00.000Z',
        IsExternalAudience: true,
      },
    ],
    ...overrides,
  };
}

function makeTeamsThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  const id = overrides.ID ?? 'thread-teams-1';
  return {
    ID: id,
    AccountID: TEAMS_ACCOUNT.ID,
    ChannelTypeID: TEAMS_CHANNEL.ID,
    ChannelDisplayName: 'Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'Cheese Launch Sync',
    Snippet: 'Ready for launch signoff?',
    SenderName: 'Marcus Vance',
    SenderAddress: 'marcus@cheese-federation.org',
    Participants: [
      { Name: 'Marcus Vance', Address: 'marcus@cheese-federation.org', Role: 'From', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
    ],
    LastActivityAt: '2026-12-28T15:05:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 1,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 2,
    MentionsCurrentUser: true,
    Tags: [],
    EntityLinks: [],
    IsHydrated: true,
    SupportsReactions: true,
    Messages: [
      {
        ID: `${id}-msg-1`,
        ThreadID: id,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Teams',
        SenderName: 'Marcus Vance',
        SenderAddress: 'marcus@cheese-federation.org',
        Recipients: [],
        BodyPlainText: 'Ready for launch signoff? See https://example.test/launch',
        BodyHTML: '<p>Ready for launch signoff? See <a href="https://example.test/launch" data-testid="msg-body-link">launch doc</a></p>',
        SentOrReceivedAt: '2026-12-28T15:05:00.000Z',
        IsExternalAudience: false,
        Reactions: [
          {
            Emoji: '👍',
            ReactionType: 'like',
            Count: 1,
            ReactedByMe: false,
            Users: [{ DisplayName: 'Marcus Vance', UserIdentifier: 'marcus@cheese-federation.org' }],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeNotificationThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  const id = overrides.ID ?? 'notif-unread-1';
  return {
    ID: id,
    ItemKind: 'notification',
    NotificationID: id,
    NeedsAction: true,
    ActionCompletedAt: null,
    AccountID: INBOX_NOTIFICATIONS_ACCOUNT_ID,
    ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
    ChannelDisplayName: 'Notifications',
    ChannelDriverClass: INBOX_NOTIFICATIONS_DRIVER_CLASS,
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Ticket',
    SourceChannelKind: 'Notifications',
    Subject: 'Dashboard shared with you',
    Snippet: 'Maya Lin shared Q4 Revenue Forecast Dashboard.',
    SenderName: 'Data Explorer',
    SenderAddress: 'notifications@memberjunction',
    Participants: [],
    LastActivityAt: '2026-12-28T15:10:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 1,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 0,
    MentionsCurrentUser: false,
    Tags: ['Data Explorer'],
    EntityLinks: [],
    Messages: [],
    IsHydrated: true,
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    Threads: threads,
    ChannelTypes: [BuildNativeNotificationsChannelType(), EMAIL_CHANNEL, TEAMS_CHANNEL],
    Accounts: [EMAIL_ACCOUNT, TEAMS_ACCOUNT],
    Rules: [],
    Governance: {
      EffectivePolicy: {
        ...CreateFailClosedGovernancePolicy(),
        InternalDomains: ['cheese-federation.org'],
      },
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
    NotificationsEnabled: true,
    IsLoading: false,
    LoadError: null,
  };
}

describe('MJInboxWorkspaceController mark-read-on-detail-interaction', () => {
  let host: HTMLElement;
  let ctrl: MJInboxWorkspaceController | null = null;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    ctrl?.Destroy();
    ctrl = null;
    host.remove();
    vi.useRealTimers();
  });

  it('keeps the first auto-selected unread thread unread on passive initial load and non-interactive background clicks', async () => {
    vi.useFakeTimers();
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeEmailThread({ ID: 'thread-passive-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    await vi.advanceTimersByTimeAsync(10_000);
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();

    // Clicking non-interactive subject text / empty reader background does not mark read
    const subjectEl = host.querySelector<HTMLElement>('.mj-inbox-reader-subject')!;
    subjectEl.click();
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();
  });

  it('marks an unread thread read once when expanding a collapsed message turn or toggling quoted text, while still executing the button action', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeEmailThread({ ID: 'thread-expand-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    // Older message starts collapsed
    const collapsedBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-msg-collapsed-thread-expand-1-msg-1"]',
    )!;
    expect(collapsedBtn).not.toBeNull();
    collapsedBtn.click();
    await flushMicrotasks();

    // Both the expand action AND mark-read succeeded
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-expand-1', 'MarkRead');
    expect(
      host.querySelector('[data-testid="inbox-msg-collapsed-thread-expand-1-msg-1"]'),
    ).toBeNull();

    // Subsequent clicks inside the now-read thread do NOT emit duplicate MarkRead calls
    const quoteBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-msg-quote-toggle-thread-expand-1-msg-2"]',
    );
    quoteBtn?.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
  });

  it('marks an unread thread read once when clicking a reaction pill or link inside a chat message', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const reactionSpy = vi.fn().mockResolvedValue({ Success: true, Reactions: [] });
    const thread = makeTeamsThread({ ID: 'thread-react-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: actionSpy,
        OnToggleMessageReaction: reactionSpy,
      },
    });
    ctrl.Mount(host);

    const reactionPill = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-reaction-pill-thread-react-1-msg-1-like"]',
    )!;
    expect(reactionPill).not.toBeNull();
    reactionPill.click();
    await flushMicrotasks();

    expect(reactionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-react-1', 'MarkRead');
  });

  it('marks an unread thread read once when clicking an inline linked entity mention chip', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeEmailThread({ ID: 'thread-chip-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    const mentionBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-lnk-entity-1"]');
    expect(mentionBtn).not.toBeNull();
    mentionBtn!.click();
    await flushMicrotasks();

    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-chip-1', 'MarkRead');
  });

  it('marks an unread thread read once when clicking a hyperlink inside a chat message or activating a custom role="button" via Enter', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeTeamsThread({ ID: 'thread-link-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    const anchor = host.querySelector<HTMLAnchorElement>('.mj-inbox-reader-pane a[href="https://example.test/launch"]')!;
    expect(anchor).not.toBeNull();
    anchor.addEventListener('click', (e) => e.preventDefault());
    anchor.click();
    await flushMicrotasks();

    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-link-1', 'MarkRead');

    // Verify custom role="button" Enter activation inside a notification detail pane
    ctrl.Destroy();
    actionSpy.mockClear();
    const notif = makeNotificationThread({ ID: 'notif-kbd-1', IsRead: false });
    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([notif]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: actionSpy,
        OnRenderNotificationDetail: (container, selected) => {
          container.replaceChildren();
          if (!selected) return;
          const roleEl = document.createElement('span');
          roleEl.setAttribute('role', 'button');
          roleEl.tabIndex = 0;
          roleEl.dataset['testid'] = 'notif-custom-role-action';
          roleEl.textContent = 'View Context';
          container.appendChild(roleEl);
        },
      },
    });
    ctrl.Mount(host);

    const roleBtn = host.querySelector<HTMLElement>('[data-testid="notif-custom-role-action"]')!;
    roleBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('notif-kbd-1', 'MarkRead');
  });

  it('marks an unread thread read once when focusing the reply composer without losing focus or duplicating calls', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeEmailThread({ ID: 'thread-focus-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AlwaysShowEmailComposer: true },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    const editor = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(editor).not.toBeNull();
    editor.focus();
    editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    // Simulate click + focusin happening in the same user gesture
    editor.click();
    await flushMicrotasks();

    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-focus-1', 'MarkRead');
  });

  it('marks an unread notification read once on detail card interaction (even with stopPropagation) and respects skip exclusions', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const openSpy = vi.fn();
    const notif = makeNotificationThread({ ID: 'notif-card-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([notif]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: actionSpy,
        OnRenderNotificationDetail: (container, selected) => {
          container.replaceChildren();
          if (!selected) return;
          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.dataset['testid'] = 'custom-notif-open-target';
          openBtn.textContent = 'Open Dashboard';
          openBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openSpy();
          });

          const skipBtn = document.createElement('button');
          skipBtn.type = 'button';
          skipBtn.dataset['testid'] = 'custom-notif-skip-btn';
          skipBtn.setAttribute('data-skip-auto-mark-read', 'true');
          skipBtn.textContent = 'Keep Unread';

          const roleAction = document.createElement('span');
          roleAction.setAttribute('role', 'button');
          roleAction.tabIndex = 0;
          roleAction.dataset['testid'] = 'custom-notif-role-btn';
          roleAction.textContent = 'Inspect Details';

          container.append(skipBtn, openBtn, roleAction);
        },
      },
    });
    ctrl.Mount(host);

    // Passive load keeps notification unread
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();

    // Clicking an excluded button keeps notification unread
    host.querySelector<HTMLButtonElement>('[data-testid="custom-notif-skip-btn"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();

    // Clicking Open Dashboard (even calling stopPropagation) marks notification read once AND runs openSpy
    host.querySelector<HTMLButtonElement>('[data-testid="custom-notif-open-target"]')!.click();
    await flushMicrotasks();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('notif-card-1', 'MarkRead');
  });

  it('never overrides explicit Mark Unread (sticky even on subsequent detail interaction), never duplicates Mark Read, and skips triage toolbar buttons (Star/Snooze/Archive/AI Triage)', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const triageSpy = vi.fn().mockResolvedValue({ Success: true });
    const readThread = makeEmailThread({ ID: 'thread-read-1', IsRead: true, UnreadCount: 0 });
    const secondThread = makeEmailThread({
      ID: 'thread-other-2',
      IsRead: true,
      UnreadCount: 0,
      LastActivityAt: '2026-12-28T13:00:00.000Z',
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([readThread, secondThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AlwaysShowEmailComposer: true, AutoMarkReadMode: 'on-open', AutoMarkReadDelaySeconds: 5 },
      Callbacks: {
        OnThreadAction: actionSpy,
        OnTriageThread: triageSpy,
      },
    });
    ctrl.Mount(host);

    // 1. Clicking "Mark Unread" on a read thread marks it unread and MUST stay unread!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-read"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-read-1', 'MarkUnread');
    expect(host.querySelector('[data-testid="inbox-action-read"]')?.getAttribute('data-action')).toBe(
      'mark-read',
    );

    // 2. Clicking Star, Records toggle, or AI Triage on the now-unread thread does NOT emit MarkRead
    actionSpy.mockClear();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-star"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-read-1', 'Star');

    actionSpy.mockClear();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-toggle-inspector"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-ai-triage"]')!.click();
    await flushMicrotasks();
    expect(triageSpy).toHaveBeenCalledWith('thread-read-1');
    expect(actionSpy).not.toHaveBeenCalled();

    // 3. Sticky manual Mark Unread: interacting with detail content (expanding collapsed message,
    //    clicking entity chip, focusing composer) while staying on thread-read-1 MUST NOT undo Mark Unread!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-thread-read-1-msg-1"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-inline-link-lnk-entity-1"]')!.click();
    const editor = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    editor.focus();
    editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();

    // 4. Clicking explicit "Mark Read" fires MarkRead ONCE (never doubled by interaction handler)
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-read"]')!.click();
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-read-1', 'MarkRead');
  });

  it('marks an unread HTML email read when clicking/focusing inside its sandboxed iframe, but ignores unrelated window blurs', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const htmlThread = makeEmailThread({
      ID: 'thread-iframe-1',
      IsRead: false,
      EntityLinks: [],
      Messages: [
        {
          ID: 'thread-iframe-1-msg-1',
          ThreadID: 'thread-iframe-1',
          Direction: 'Inbound',
          MessageKind: 'Original',
          SourceChannelKind: 'Email',
          SenderName: 'Elena Rossi',
          SenderAddress: 'elena@partner-dairy.test',
          Recipients: [
            { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
          ],
          Subject: 'Audit Link',
          BodyPlainText: 'Open https://example.test/audit-report',
          BodyHTML: '<p>Please open the <a href="https://example.test/audit-report">audit report</a>.</p>',
          SentOrReceivedAt: '2026-12-28T15:00:00.000Z',
          IsExternalAudience: true,
        },
      ],
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([htmlThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    const frame = host.querySelector<HTMLIFrameElement>('.mj-inbox-reader-pane iframe.mj-inbox-sandbox-frame')!;
    expect(frame).not.toBeNull();

    // Unrelated window blur (e.g. switching browser tabs while body has focus) MUST NOT mark read
    (document.body as HTMLElement).focus();
    window.dispatchEvent(new Event('blur'));
    await flushMicrotasks();
    expect(actionSpy).not.toHaveBeenCalled();

    // Clicking a link inside the sandboxed iframe focuses the iframe and blurs the parent window -> marks read once!
    frame.tabIndex = 0;
    frame.focus();
    expect(document.activeElement).toBe(frame);
    window.dispatchEvent(new Event('blur'));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-iframe-1', 'MarkRead');
  });

  it('aborts a queued interaction MarkRead if the user switches to another thread before the microtask settles', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const t1 = makeEmailThread({ ID: 'thread-race-a', IsRead: false });
    const t2 = makeEmailThread({
      ID: 'thread-race-b',
      IsRead: false,
      LastActivityAt: '2026-12-28T14:00:00.000Z',
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([t1, t2]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'on-open', AutoMarkReadDelaySeconds: 5 },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    // Interact inside thread-race-a, then synchronously switch to thread-race-b before microtask flushes
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-thread-race-a-msg-1"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-race-b"]')!.click();
    await flushMicrotasks();

    expect(actionSpy).not.toHaveBeenCalledWith('thread-race-a', 'MarkRead');
  });

  it('skips MarkRead when clicking the per-thread AI Triage button on an unread thread', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const triageSpy = vi.fn().mockResolvedValue({ Success: true });
    const thread = makeEmailThread({ ID: 'thread-triage-skip', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnThreadAction: actionSpy,
        OnTriageThread: triageSpy,
      },
    });
    ctrl.Mount(host);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-ai-triage"]')!.click();
    await flushMicrotasks();
    expect(triageSpy).toHaveBeenCalledWith('thread-triage-skip');
    expect(actionSpy).not.toHaveBeenCalled();
  });

  it('cancels an active on-open linger timer when user interacts early so MarkRead fires immediately once', async () => {
    vi.useFakeTimers();
    const actionSpy = vi.fn().mockResolvedValue(true);
    const t1 = makeEmailThread({ ID: 'thread-linger-a', IsRead: false });
    const t2 = makeEmailThread({
      ID: 'thread-linger-b',
      IsRead: false,
      LastActivityAt: '2026-12-28T14:30:00.000Z',
    });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([t1, t2]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'on-open', AutoMarkReadDelaySeconds: 5, AlwaysShowEmailComposer: true },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    // Select t2 -> starts 5s linger timer
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-linger-b"]')!.click();
    await vi.advanceTimersByTimeAsync(1000);
    expect(actionSpy).not.toHaveBeenCalled();

    // User focuses composer at t=1s -> marks t2 read immediately and cancels the 5s timer
    const editor = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    editor.focus();
    editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(actionSpy).toHaveBeenCalledWith('thread-linger-b', 'MarkRead');

    // Advancing past the original 5s linger window must NOT trigger a second MarkRead
    await vi.advanceTimersByTimeAsync(6000);
    await flushMicrotasks();
    expect(actionSpy).toHaveBeenCalledTimes(1);
  });

  it('respects AutoMarkReadMode="manual" so detail interactions do not auto-mark read when user opted into manual-only', async () => {
    const actionSpy = vi.fn().mockResolvedValue(true);
    const thread = makeEmailThread({ ID: 'thread-manual-1', IsRead: false });

    ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([thread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      LayoutPrefs: { AutoMarkReadMode: 'manual', AlwaysShowEmailComposer: true },
      Callbacks: { OnThreadAction: actionSpy },
    });
    ctrl.Mount(host);

    const editor = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    editor.focus();
    editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-collapsed-thread-manual-1-msg-1"]')!.click();
    await flushMicrotasks();

    expect(actionSpy).not.toHaveBeenCalled();
  });
});
