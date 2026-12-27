// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComputeInboxThreadRowFingerprint } from '../../engines/fingerprint.engine.js';
import type { InboxThreadModel, InboxWorkspaceData } from '../../types/inbox-models.js';
import { MJInboxThreadListController } from '../thread-list.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function makeTeamsGroupThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-teams-icf-leadership',
    AccountID: 'acc-teams',
    ChannelTypeID: 'ch-teams',
    ChannelDisplayName: 'Microsoft Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'ICF Leadership',
    Snippet: 'Agenda ready for Monday review.',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@cheese-federation.org',
    Participants: [
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', IsExternal: false },
      { Name: 'Astrid Lindqvist', Address: 'astrid@cheese-federation.org', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-27T18:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 4,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 6,
    MessagesPerHour: 2,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [],
    ...overrides,
  };
}

function makeWorkspaceData(): InboxWorkspaceData {
  return {
    Accounts: [
      {
        ID: 'acc-1',
        ChannelTypeID: 'ch-1',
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
    ChannelTypes: [
      {
        ID: 'ch-1',
        Name: 'Outlook',
        DisplayName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuth2',
        Icon: 'fa-solid fa-envelope',
        IsActive: true,
        Capabilities: {
          Shape: 'Mail',
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'NoCache',
          ExternalAudienceAware: true,
        },
      },
    ],
    Threads: [makeTeamsGroupThread()],
    Rules: [],
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    AgentExtensions: [],
    SlotContributions: [],
    Governance: {
      EffectivePolicy: {
        AutoSend: 'AllowWithApproval',
        ExternalSend: 'AllowWithApproval',
        MaxAutoSendsPerHour: 10,
        UndoSendWindowSeconds: 0,
        TrustedAgentIDs: [],
        InternalDomains: ['example.org'],
        AllowAgentReply: true,
        AllowAgentCompose: false,
        AllowExternalAgentReply: false,
        AllowExternalAgentCompose: false,
        AllowSharedSnapshotPromotion: true,
        RequireHumanApprovalForExternal: true,
        AllowAutoTriage: true,
      },
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('Smoke-test UX polish: group-chat thread row hierarchy & slim-rail popover', () => {
  it('elevates Teams/Slack multi-party group title as primary with channel badge, unread count pill, and speaker-prefixed snippet', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const teamsThread = makeTeamsGroupThread();
    const slackThread = makeTeamsGroupThread({
      ID: 'thr-slack-eng',
      ChannelTypeID: 'ch-slack',
      ChannelDisplayName: 'Slack',
      ChannelDriverClass: 'SlackWorkspace',
      SourceChannelKind: 'Slack',
      Subject: '#eng-platform',
      SenderName: 'Sarah Chen',
      Snippet: 'Deploy finished cleanly.',
      UnreadCount: 120,
    });
    const emailThread = makeTeamsGroupThread({
      ID: 'thr-email-1',
      ChannelTypeID: 'ch-mail',
      ChannelDisplayName: 'Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelShape: 'Mail',
      SourceChannelKind: 'Email',
      Subject: 'Q4 Board Deck',
      SenderName: 'Claire Dubois',
      Snippet: 'Attached is the latest draft.',
      UnreadCount: 1,
    });

    const ctrl = new MJInboxThreadListController({
      Threads: [teamsThread, slackThread, emailThread],
      ActiveView: 'inbox',
      SelectedThreadID: null,
      UnreadOnly: false,
      Density: 'comfortable',
    });
    ctrl.Mount(host);

    const teamsRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-teams-icf-leadership"]')!;
    expect(teamsRow.dataset['conversationGroup']).toBe('true');
    expect(teamsRow.querySelector('[data-testid="inbox-thread-group-title"]')?.textContent).toBe('ICF Leadership');
    expect(teamsRow.querySelector('[data-testid="inbox-thread-channel-badge"]')?.getAttribute('data-vendor')).toBe('teams');
    expect(teamsRow.querySelector('[data-testid="inbox-thread-unread-pill"]')?.textContent).toBe('4');
    expect(teamsRow.querySelector('[data-testid="inbox-thread-snippet-speaker"]')?.textContent).toBe('Marco Bellini: ');
    expect(teamsRow.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe('Marco Bellini: Agenda ready for Monday review.');
    expect(teamsRow.querySelector('.mj-inbox-thread-subject')).toBeNull();

    const slackRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-slack-eng"]')!;
    expect(slackRow.dataset['conversationGroup']).toBe('true');
    expect(slackRow.querySelector('[data-testid="inbox-thread-group-title"]')?.textContent).toBe('#eng-platform');
    expect(slackRow.querySelector('[data-testid="inbox-thread-channel-badge"]')?.getAttribute('data-vendor')).toBe('slack');
    expect(slackRow.querySelector('[data-testid="inbox-thread-unread-pill"]')?.textContent).toBe('99+');
    expect(slackRow.querySelector('[data-testid="inbox-thread-snippet-speaker"]')?.textContent).toBe('Sarah Chen: ');

    // Standard Mail rows keep classic Sender + Subject + Snippet layout untouched.
    const emailRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-email-1"]')!;
    expect(emailRow.dataset['conversationGroup']).toBeUndefined();
    expect(emailRow.querySelector('.mj-inbox-thread-sender')?.textContent).toBe('Claire Dubois');
    expect(emailRow.querySelector('.mj-inbox-thread-subject')?.textContent).toBe('Q4 Board Deck');
    expect(emailRow.querySelector('[data-testid="inbox-thread-unread-pill"]')).toBeNull();

    ctrl.Destroy();
  });

  it('strips stale "Teams: " prefix defensively in group title and invalidates fingerprint when UnreadCount changes', () => {
    const t1 = makeTeamsGroupThread({ Subject: 'Teams: ICF Leadership', UnreadCount: 2 });
    const t2 = makeTeamsGroupThread({ Subject: 'Teams: ICF Leadership', UnreadCount: 5 });
    expect(ComputeInboxThreadRowFingerprint(t1)).not.toBe(ComputeInboxThreadRowFingerprint(t2));

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadListController({
      Threads: [t1],
      ActiveView: 'inbox',
      SelectedThreadID: null,
      UnreadOnly: false,
      Density: 'comfortable',
    });
    ctrl.Mount(host);
    expect(host.querySelector('[data-testid="inbox-thread-group-title"]')?.textContent).toBe('ICF Leadership');
    expect(host.querySelector('[data-testid="inbox-thread-unread-pill"]')?.textContent).toBe('2');

    ctrl.Update({ Threads: [t2] });
    expect(host.querySelector('[data-testid="inbox-thread-unread-pill"]')?.textContent).toBe('5');

    ctrl.Update({ Threads: [makeTeamsGroupThread({ IsRead: true, UnreadCount: 0 })] });
    expect(host.querySelector('[data-testid="inbox-thread-unread-pill"]')).toBeNull();
    ctrl.Destroy();
  });

  it('keeps slim-rail Accounts hover popover open across the 250ms mouse-gap grace window, bridges hover onto the flyout, and supports click-to-toggle', () => {
    vi.useFakeTimers();
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData(),
      LayoutPrefs: { NavMode: 'slim' },
    });
    ctrl.Mount(host);

    const rail = host.querySelector<HTMLElement>('[data-testid="inbox-slim-rail"]')!;
    const accountsBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-slim-accounts"]')!;
    const flyout = host.querySelector<HTMLElement>('[data-testid="inbox-nav-flyout"]')!;

    expect(flyout.hidden).toBe(true);

    // Hover Accounts icon → flyout opens immediately.
    accountsBtn.dispatchEvent(new MouseEvent('mouseenter'));
    expect(flyout.hidden).toBe(false);
    expect(flyout.querySelector('[data-testid="inbox-open-accounts-btn"]')).not.toBeNull();

    // Pointer leaves rail to cross gap → stays open during 250ms grace window.
    rail.dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(200);
    expect(flyout.hidden).toBe(false);

    // Pointer enters flyout before 250ms → cancels close timer so user can click "Manage accounts".
    flyout.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(400);
    expect(flyout.hidden).toBe(false);

    // Leaving flyout without re-entering closes after 250ms.
    flyout.dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(249);
    expect(flyout.hidden).toBe(false);
    vi.advanceTimersByTime(2);
    expect(flyout.hidden).toBe(true);

    // Click pins the flyout open even after mouseleave; clicking again toggles it closed.
    accountsBtn.click();
    expect(flyout.hidden).toBe(false);
    rail.dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(500);
    expect(flyout.hidden).toBe(false);
    accountsBtn.click();
    expect(flyout.hidden).toBe(true);

    ctrl.Destroy();
  });
});
