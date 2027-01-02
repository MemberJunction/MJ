// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  ApplyThreadMutationToViewCounts,
  ComputeInboxThreadRowFingerprint,
  ComputeInboxThreadSummaryFingerprint,
  ComputeViewCounts,
  CreateFailClosedGovernancePolicy,
  CreateInitialStreamState,
  INBOX_VIEW_LABELS,
  INBOX_VIEW_ORDER,
  ParseInboxViewKey,
  ResolveThreadAttachmentCount,
  SelectVisibleThreads,
  ThreadMatchesView,
  type InboxChannelTypeModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../index.js';
import {
  MJInboxThreadListController,
  MJInboxWorkspaceController,
} from '../dom/index.js';

function makeChannel(id = 'ch-mail', shape: 'Mail' | 'Conversation' = 'Mail'): InboxChannelTypeModel {
  return {
    ID: id,
    Name: shape === 'Mail' ? 'Outlook' : 'Teams',
    DisplayName: shape === 'Mail' ? 'Outlook Mail' : 'Teams',
    DriverClass: shape === 'Mail' ? 'OutlookGraph' : 'TeamsDelegatedChat',
    Category: 'FirstParty',
    AuthMode: 'OAuthDelegated',
    Icon: shape === 'Mail' ? 'fa-solid fa-envelope' : 'fa-solid fa-comments',
    IsActive: true,
    Capabilities: {
      Shape: shape,
      ConversationModel: shape === 'Mail' ? 'email-threaded' : 'chat-stream',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  };
}

function makeThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-1',
    AccountID: 'acc-icf-1',
    ChannelTypeID: 'ch-mail',
    ChannelDisplayName: 'Outlook Mail',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Subject: 'ICF Annual Standards Packet',
    Snippet: 'Please review the updated PDFs.',
    SenderName: 'Claire Moreau',
    SenderAddress: 'claire@icf.example',
    Participants: [
      { Name: 'Claire Moreau', Address: 'claire@icf.example', Role: 'To', IsExternal: false },
    ],
    LastActivityAt: '2026-12-28T14:30:00.000Z',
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
    Messages: [],
    ...overrides,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  const mailCh = makeChannel('ch-mail', 'Mail');
  const teamsCh = makeChannel('ch-teams', 'Conversation');
  return {
    ChannelTypes: [mailCh, teamsCh],
    Accounts: [
      {
        ID: 'acc-icf-1',
        ChannelTypeID: 'ch-mail',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'ICF Secretariat Mail',
        AddressOrHandle: 'secretariat@icf.example',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
      {
        ID: 'acc-icf-teams',
        ChannelTypeID: 'ch-teams',
        ChannelTypeName: 'Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        DisplayLabel: 'ICF Federation Chat',
        AddressOrHandle: 'secretariat@icf.example',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: threads,
    Rules: [],
    Governance: {
      EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: ['icf.example'] },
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

describe('Inbox Thread List Attachment Badge + Built-In Attachments View (L0 + L1)', () => {
  it('resolves attachment count from authoritative AttachmentCount or hydrated messages (excluding inline/draft/cancelled)', () => {
    expect(ResolveThreadAttachmentCount(makeThread({ AttachmentCount: 4 }))).toBe(4);
    expect(ResolveThreadAttachmentCount(makeThread({ AttachmentCount: 0 }))).toBe(0);
    expect(ResolveThreadAttachmentCount(makeThread({ AttachmentCount: -3 }))).toBe(0);

    const hydrated = makeThread({
      AttachmentCount: undefined,
      Messages: [
        {
          ID: 'm-1',
          ThreadID: 'thr-1',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SenderName: 'Claire Moreau',
          SenderAddress: 'claire@icf.example',
          Recipients: [],
          Subject: 'ICF Packet',
          BodyPlainText: 'Attached.',
          SentOrReceivedAt: '2026-12-28T14:00:00.000Z',
          IsExternalAudience: false,
          Attachments: [
            { ID: 'a-1', FileName: 'brief.pdf', ContentType: 'application/pdf', SizeBytes: 1024, IsInline: false },
            { ID: 'a-cid', FileName: 'logo.png', ContentType: 'image/png', SizeBytes: 512, IsInline: true, ContentID: 'logo1' },
            { ID: 'a-2', FileName: 'budget.xlsx', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', SizeBytes: 2048 },
          ],
        },
        {
          ID: 'm-draft',
          ThreadID: 'thr-1',
          MessageKind: 'Draft',
          Direction: 'Outbound',
          SenderName: 'Me',
          SenderAddress: 'secretariat@icf.example',
          Recipients: [],
          Subject: 'Re: ICF Packet',
          BodyPlainText: 'Draft',
          SentOrReceivedAt: '2026-12-28T14:10:00.000Z',
          IsExternalAudience: false,
          IsDraft: true,
          Attachments: [
            { ID: 'a-draft', FileName: 'unsent.docx', ContentType: 'application/docx', SizeBytes: 900 },
          ],
        },
        {
          ID: 'm-cancelled',
          ThreadID: 'thr-1',
          MessageKind: 'Reply',
          Direction: 'Outbound',
          SenderName: 'Me',
          SenderAddress: 'secretariat@icf.example',
          Recipients: [],
          Subject: 'Re: ICF Packet',
          BodyPlainText: 'Cancelled',
          SentOrReceivedAt: '2026-12-28T14:12:00.000Z',
          IsExternalAudience: false,
          OutboxState: 'Cancelled',
          Attachments: [
            { ID: 'a-cancelled', FileName: 'cancelled.pdf', ContentType: 'application/pdf', SizeBytes: 800 },
          ],
        },
      ],
    });
    expect(ResolveThreadAttachmentCount(hydrated)).toBe(2);
  });

  it('registers Attachments as a first-class view, filters accurately, respects Unread/Channel/HasAttachmentsOnly, and updates fingerprints', () => {
    expect(INBOX_VIEW_ORDER).toContain('attachments');
    expect(INBOX_VIEW_LABELS.attachments).toBe('Attachments');
    expect(ParseInboxViewKey('attachments')).toBe('attachments');

    const tOpenAttUnread = makeThread({ ID: 't-1', Status: 'Open', IsRead: false, AttachmentCount: 2, ChannelTypeID: 'ch-mail' });
    const tOpenPlain = makeThread({ ID: 't-2', Status: 'Open', IsRead: false, AttachmentCount: 0, ChannelTypeID: 'ch-mail' });
    const tArchivedAttRead = makeThread({ ID: 't-3', Status: 'Archived', IsRead: true, AttachmentCount: 1, ChannelTypeID: 'ch-teams' });
    const tTrashAtt = makeThread({ ID: 't-4', Status: 'Trash', IsRead: false, AttachmentCount: 5, ChannelTypeID: 'ch-mail' });
    const all = [tOpenAttUnread, tOpenPlain, tArchivedAttRead, tTrashAtt];

    expect(ThreadMatchesView(tOpenAttUnread, 'attachments')).toBe(true);
    expect(ThreadMatchesView(tOpenPlain, 'attachments')).toBe(false);
    expect(ThreadMatchesView(tArchivedAttRead, 'attachments')).toBe(true);
    expect(ThreadMatchesView(tTrashAtt, 'attachments')).toBe(false);

    expect(ComputeViewCounts(all)).toMatchObject({
      Inbox: 2,
      Archive: 1,
      Attachments: 2,
    });

    expect(
      SelectVisibleThreads(all, CreateInitialStreamState({ ActiveView: 'attachments' })).map((t) => t.ID),
    ).toEqual(['t-1', 't-3']);
    expect(
      SelectVisibleThreads(all, CreateInitialStreamState({ ActiveView: 'attachments', UnreadOnly: true })).map((t) => t.ID),
    ).toEqual(['t-1']);
    expect(
      SelectVisibleThreads(all, CreateInitialStreamState({ ActiveView: 'attachments', ChannelTypeID: 'ch-teams' })).map((t) => t.ID),
    ).toEqual(['t-3']);
    expect(
      SelectVisibleThreads(all, CreateInitialStreamState({ ActiveView: 'inbox', HasAttachmentsOnly: true })).map((t) => t.ID),
    ).toEqual(['t-1']);

    // Mutation transitions keep Attachments count accurate independently
    const mutatedCounts = ApplyThreadMutationToViewCounts(
      { Inbox: 12, NeedsReply: 2, Starred: 1, Snoozed: 0, Archive: 5, Sent: 4, Attachments: 3 },
      tOpenAttUnread,
      { ...tOpenAttUnread, Status: 'Trash' },
    );
    expect(mutatedCounts.Inbox).toBe(11);
    expect(mutatedCounts.Attachments).toBe(2);

    // Fingerprints change when AttachmentCount changes
    expect(ComputeInboxThreadRowFingerprint(makeThread({ AttachmentCount: 0 }))).not.toBe(
      ComputeInboxThreadRowFingerprint(makeThread({ AttachmentCount: 2 })),
    );
    expect(ComputeInboxThreadSummaryFingerprint(makeThread({ AttachmentCount: 1 }))).not.toBe(
      ComputeInboxThreadSummaryFingerprint(makeThread({ AttachmentCount: 3 })),
    );
  });

  it('renders paperclip badge strictly when AttachmentCount > 0 on email and group-chat rows, hides when 0, and reconciles in-place', () => {
    const mailCh = makeChannel('ch-mail', 'Mail');
    const teamsCh = makeChannel('ch-teams', 'Conversation');
    const emailWithAtt = makeThread({ ID: 'thr-mail-att', AttachmentCount: 3, ChannelTypeID: 'ch-mail' });
    const emailNoAtt = makeThread({ ID: 'thr-mail-0', AttachmentCount: 0, ChannelTypeID: 'ch-mail' });
    const groupChatWithAtt = makeThread({
      ID: 'thr-group-att',
      AccountID: 'acc-icf-teams',
      ChannelTypeID: 'ch-teams',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      Subject: 'ICF Standards Working Group',
      SenderName: 'Marco Bellini',
      Participants: [
        { Name: 'Marco Bellini', Address: 'marco@icf.example', IsExternal: false },
        { Name: 'Elena Rossi', Address: 'elena@icf.example', IsExternal: false },
        { Name: 'Secretariat', Address: 'secretariat@icf.example', IsExternal: false, IsSelf: true },
      ],
      AttachmentCount: 2,
    });

    const toggleAttSpy = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadListController({
      Threads: [emailWithAtt, emailNoAtt, groupChatWithAtt],
      ActiveView: 'inbox',
      SelectedThreadID: 'thr-mail-att',
      UnreadOnly: false,
      HasAttachmentsOnly: false,
      Density: 'comfortable',
      ChannelTypes: [mailCh, teamsCh],
      OnToggleHasAttachmentsOnly: toggleAttSpy,
    });
    ctrl.Mount(host);

    try {
      const mailBadge = host.querySelector('[data-testid="inbox-thread-attachment-badge-thr-mail-att"]');
      expect(mailBadge).not.toBeNull();
      expect(mailBadge?.textContent?.trim()).toBe('3');
      expect(mailBadge?.getAttribute('aria-label')).toBe('3 attachments');
      expect(mailBadge?.querySelector('i.fa-paperclip')).not.toBeNull();

      // Strictly hidden when AttachmentCount === 0
      expect(host.querySelector('[data-testid="inbox-thread-attachment-badge-thr-mail-0"]')).toBeNull();

      // Group conversation row also renders the paperclip badge cleanly in top-right
      const groupBadge = host.querySelector('[data-testid="inbox-thread-attachment-badge-thr-group-att"]');
      expect(groupBadge).not.toBeNull();
      expect(groupBadge?.textContent?.trim()).toBe('2');

      // Quick-filter paperclip toggle appears in stream header on Inbox and toggles cleanly
      const quickToggle = host.querySelector<HTMLButtonElement>('[data-testid="inbox-attachments-toggle"]');
      expect(quickToggle).not.toBeNull();
      expect(quickToggle?.getAttribute('aria-pressed')).toBe('false');
      quickToggle!.click();
      expect(toggleAttSpy).toHaveBeenCalledWith(true);

      // In-place reconciliation updates badge when AttachmentCount changes 0 -> 1 and 3 -> 0
      ctrl.Update({
        Threads: [
          { ...emailWithAtt, AttachmentCount: 0 },
          { ...emailNoAtt, AttachmentCount: 1 },
          groupChatWithAtt,
        ],
      });
      expect(host.querySelector('[data-testid="inbox-thread-attachment-badge-thr-mail-att"]')).toBeNull();
      const updatedBadge = host.querySelector('[data-testid="inbox-thread-attachment-badge-thr-mail-0"]');
      expect(updatedBadge?.textContent?.trim()).toBe('1');
      expect(updatedBadge?.getAttribute('aria-label')).toBe('1 attachment');

      // Quick-filter toggle hides when already on built-in Attachments view (zero redundancy)
      ctrl.Update({ ActiveView: 'attachments', Threads: [groupChatWithAtt] });
      expect(host.querySelector('[data-testid="inbox-attachments-toggle"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('wires built-in Attachments view and HasAttachmentsOnly quick filter in MJInboxWorkspaceController without zeroing Inbox count', () => {
    const withAtt = makeThread({ ID: 'thr-w-att', AttachmentCount: 2, Subject: 'ICF Charter Annex' });
    const withoutAtt = makeThread({ ID: 'thr-w-plain', AttachmentCount: 0, Subject: 'ICF Standup Note' });
    const data: InboxWorkspaceData = {
      ...makeWorkspaceData([withAtt, withoutAtt]),
      ViewCounts: {
        Inbox: 25,
        InboxUnread: 3,
        NeedsReply: 4,
        Starred: 3,
        Snoozed: 0,
        Archive: 14,
        Sent: 8,
        Attachments: 6,
      },
    };

    const viewStateEvents: Array<{ View: string; HasAttachmentsOnly?: boolean }> = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnViewStateChanged: (args) => {
          viewStateEvents.push({ View: args.View, HasAttachmentsOnly: args.HasAttachmentsOnly });
        },
      },
    });
    ctrl.Mount(host);

    try {
      // Expand More to inspect secondary views; left rail omits noisy badges on Archive/Sent/Attachments and hides 0-count badges (Snoozed)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
      const attNavBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-view-attachments"]');
      expect(attNavBtn).not.toBeNull();
      expect(attNavBtn?.querySelector('.mj-inbox-rail-count')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-view-archive"] .mj-inbox-rail-count')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-view-sent"] .mj-inbox-rail-count')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-view-snoozed"] .mj-inbox-rail-count')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-view-needsReply"] .mj-inbox-rail-count')?.textContent).toBe('4');
      expect(host.querySelector('[data-testid="inbox-view-starred"] .mj-inbox-rail-count')?.textContent).toBe('3');

      // Quick filter on Inbox narrows rows and emits HasAttachmentsOnly: true
      const quickBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-attachments-toggle"]');
      expect(quickBtn).not.toBeNull();
      quickBtn!.click();
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-w-att"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-w-plain"]')).toBeNull();
      expect(viewStateEvents[viewStateEvents.length - 1]).toEqual({ View: 'inbox', HasAttachmentsOnly: true });

      // Clicking Attachments view switches cleanly, keeps count in center list header, and preserves Inbox unread badge (3) + tooltip
      attNavBtn!.click();
      expect(
        host.querySelector('[data-testid="inbox-view-attachments"]')?.getAttribute('aria-current'),
      ).toBe('page');
      const inboxNavBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-view-inbox"]');
      expect(inboxNavBtn?.title).toBe('3 unread · 25 total');
      const inboxBadgeEl = inboxNavBtn?.querySelector<HTMLElement>('.mj-inbox-rail-count');
      expect(inboxBadgeEl?.textContent).toBe('3');
      expect(inboxBadgeEl?.dataset['emphasis']).toBe('unread');
      expect(host.querySelector('.mj-inbox-stream-count')?.textContent).toBe('1');
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-w-att"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-w-plain"]')).toBeNull();
      expect(viewStateEvents[viewStateEvents.length - 1]).toEqual({ View: 'attachments', HasAttachmentsOnly: false });

      // Slim rail includes Attachments shortcut button
      ctrl.UpdateLayoutPrefs({ NavMode: 'slim' });
      const slimAttBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-slim-attachments"]');
      expect(slimAttBtn).not.toBeNull();
      expect(slimAttBtn?.getAttribute('aria-pressed')).toBe('true');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});
