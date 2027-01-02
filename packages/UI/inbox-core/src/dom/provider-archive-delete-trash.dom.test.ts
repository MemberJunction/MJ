import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuildNativeNotificationsChannelType,
  CreateFailClosedGovernancePolicy,
  FormatEmptyTrashConfirmationMessage,
  GetEmptyTrashCapableAccounts,
  GetTrashCapableAccounts,
  HasTrashCapableAccount,
  ResolveThreadCapabilities,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxEmptyTrashRequest,
  type InboxThreadActionKind,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../index.js';
import { MJInboxWorkspaceController } from './workspace.controller.js';

function createGovernance(): InboxEffectiveGovernanceState {
  return {
    EffectivePolicy: {
      ...CreateFailClosedGovernancePolicy(),
      UndoWindowSeconds: 0,
      RequireExternalSendConfirm: false,
      InternalDomains: ['contoso.test'],
    },
    LockedByTier: {},
    AppliedPolicyIDs: ['policy-1'],
  };
}

const CHANNEL_TYPES: InboxChannelTypeModel[] = [
  {
    ID: 'ch-outlook',
    Name: 'OutlookGraph',
    DisplayName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    AuthMode: 'OAuth Delegated',
    Icon: 'fa-solid fa-envelope',
    IsActive: true,
    Capabilities: {
      Shape: 'Mail',
      ConversationModel: 'email-threaded',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      SupportsArchive: true,
      SupportsDelete: true,
      SupportsTrash: true,
      SupportsRestoreFromTrash: true,
      SupportsEmptyTrash: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-gmail',
    Name: 'GmailOAuth',
    DisplayName: 'Gmail',
    DriverClass: 'GmailOAuth',
    Category: 'FirstParty',
    AuthMode: 'OAuth Delegated',
    Icon: 'fa-solid fa-envelope',
    IsActive: true,
    Capabilities: {
      Shape: 'Mail',
      ConversationModel: 'email-threaded',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      SupportsArchive: true,
      SupportsDelete: true,
      SupportsTrash: true,
      SupportsRestoreFromTrash: true,
      SupportsEmptyTrash: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-teams-dm',
    Name: 'TeamsDelegatedChat',
    DisplayName: 'Teams',
    DriverClass: 'TeamsDelegatedChat',
    Category: 'FirstParty',
    AuthMode: 'OAuth Delegated',
    Icon: 'fa-solid fa-comments',
    IsActive: true,
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'chat-stream',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: false,
      SupportsArchive: false,
      SupportsDelete: false,
      SupportsTrash: false,
      SupportsRestoreFromTrash: false,
      SupportsEmptyTrash: false,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-teams-ch',
    Name: 'TeamsDelegatedChannels',
    DisplayName: 'Teams Channels',
    DriverClass: 'TeamsDelegatedChannels',
    Category: 'FirstParty',
    AuthMode: 'OAuth Delegated',
    Icon: 'fa-solid fa-hashtag',
    IsActive: true,
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'channel-threaded',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      SupportsArchive: false,
      SupportsDelete: false,
      SupportsTrash: false,
      SupportsRestoreFromTrash: false,
      SupportsEmptyTrash: false,
      ReadStateMode: 'SourceToMJ',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
];

const ACCOUNTS: InboxAccountModel[] = [
  {
    ID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelTypeName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    DisplayLabel: 'Claire Outlook',
    AddressOrHandle: 'claire@contoso.test',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
  {
    ID: 'acct-gmail',
    ChannelTypeID: 'ch-gmail',
    ChannelTypeName: 'Gmail',
    DriverClass: 'GmailOAuth',
    Category: 'FirstParty',
    DisplayLabel: 'Claire Gmail',
    AddressOrHandle: 'claire@gmail.test',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
  {
    ID: 'acct-teams-dm',
    ChannelTypeID: 'ch-teams-dm',
    ChannelTypeName: 'Teams',
    DriverClass: 'TeamsDelegatedChat',
    Category: 'FirstParty',
    DisplayLabel: 'Claire Teams',
    AddressOrHandle: 'claire@contoso.test',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  },
  {
    ID: 'acct-teams-ch',
    ChannelTypeID: 'ch-teams-ch',
    ChannelTypeName: 'Teams Channels',
    DriverClass: 'TeamsDelegatedChannels',
    Category: 'FirstParty',
    AuthMode: 'OAuth Delegated',
    DisplayLabel: 'Claire Teams Channels',
    AddressOrHandle: 'claire@contoso.test',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  } as InboxAccountModel,
];

function makeThread(overrides: Partial<InboxThreadModel> & { ID: string }): InboxThreadModel {
  return {
    AccountID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: `Subject ${overrides.ID}`,
    Snippet: 'Snippet preview',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@contoso.test',
    Participants: [{ Name: 'Marco Bellini', Address: 'marco@contoso.test', Role: 'To', IsExternal: false }],
    LastActivityAt: '2026-12-30T12:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    PromotionState: 'None',
    Messages: [
      {
        ID: `msg-${overrides.ID}`,
        ThreadID: overrides.ID,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@contoso.test',
        Recipients: [{ Name: 'Claire', Address: 'claire@contoso.test', Role: 'To', IsExternal: false }],
        Subject: `Subject ${overrides.ID}`,
        BodyPlainText: 'Hello world',
        SentOrReceivedAt: '2026-12-30T12:00:00.000Z',
        IsDraft: false,
        OutboxState: 'None',
      },
    ],
    EntityLinks: [],
    RecordLinks: [],
    IsHydrated: true,
    ...overrides,
  };
}

function makeWorkspaceData(
  threads: InboxThreadModel[],
  accounts: InboxAccountModel[] = ACCOUNTS,
  channelTypes: InboxChannelTypeModel[] = CHANNEL_TYPES,
): InboxWorkspaceData {
  return {
    Threads: threads,
    TotalThreadCount: threads.length,
    ChannelTypes: channelTypes,
    Accounts: accounts,
    Rules: [],
    Governance: createGovernance(),
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    LoadError: null,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

const mountedHosts: HTMLElement[] = [];

afterEach(() => {
  while (mountedHosts.length > 0) {
    mountedHosts.pop()?.remove();
  }
});

describe('Provider-Capability-Driven Archive, Delete, and Deleted (Trash) UX', () => {
  it('L0 helpers resolve Notifications capabilities, trash-capable accounts, and Empty Deleted confirmation text', () => {
    const notifCaps = BuildNativeNotificationsChannelType().Capabilities;
    expect(notifCaps.SupportsArchive).toBe(false);
    expect(notifCaps.SupportsDelete).toBe(false);
    expect(notifCaps.SupportsTrash).toBe(false);
    expect(notifCaps.SupportsEmptyTrash).toBe(false);

    const teamsOnlyAccounts = ACCOUNTS.filter((a) => a.ChannelTypeID.startsWith('ch-teams'));
    expect(HasTrashCapableAccount(teamsOnlyAccounts, CHANNEL_TYPES)).toBe(false);
    expect(HasTrashCapableAccount(ACCOUNTS, CHANNEL_TYPES)).toBe(true);
    expect(GetTrashCapableAccounts(ACCOUNTS, CHANNEL_TYPES).map((a) => a.ID)).toEqual([
      'acct-outlook',
      'acct-gmail',
    ]);
    expect(GetEmptyTrashCapableAccounts(ACCOUNTS, CHANNEL_TYPES).map((a) => a.ID)).toEqual([
      'acct-outlook',
      'acct-gmail',
    ]);

    expect(FormatEmptyTrashConfirmationMessage(ACCOUNTS, CHANNEL_TYPES)).toBe(
      'Permanently delete all items in Deleted across Outlook and Gmail? This cannot be undone.',
    );
    expect(
      FormatEmptyTrashConfirmationMessage(ACCOUNTS, CHANNEL_TYPES, { AccountID: 'acct-outlook' }),
    ).toBe(
      'Permanently delete all items in Deleted for Claire Outlook (Outlook)? This cannot be undone.',
    );

    // When multiple accounts share the same provider, confirmation names the individual accounts
    const twoOutlookAccounts: InboxAccountModel[] = [
      ACCOUNTS[0]!,
      {
        ...ACCOUNTS[0]!,
        ID: 'acct-outlook-2',
        DisplayLabel: 'Board Outlook',
        AddressOrHandle: 'board@contoso.test',
      },
    ];
    expect(FormatEmptyTrashConfirmationMessage(twoOutlookAccounts, CHANNEL_TYPES)).toBe(
      'Permanently delete all items in Deleted across Claire Outlook and Board Outlook? This cannot be undone.',
    );
  });

  it('hides Archive everywhere (hover, context menu, detail toolbar, bulk bar, keyboard e) on Teams DM & Teams Channels while showing Archive & Delete on Outlook/Gmail', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const tOutlook = makeThread({
      ID: 'thr-outlook',
      Subject: 'Quarterly Budget',
      LastActivityAt: '2026-12-30T12:30:00.000Z',
    });
    const tTeamsDm = makeThread({
      ID: 'thr-teams-dm',
      AccountID: 'acct-teams-dm',
      ChannelTypeID: 'ch-teams-dm',
      ChannelDisplayName: 'Teams',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Teams',
      Subject: 'Quick DM with Maya',
      LastActivityAt: '2026-12-30T12:20:00.000Z',
    });
    const tTeamsCh = makeThread({
      ID: 'thr-teams-ch',
      AccountID: 'acct-teams-ch',
      ChannelTypeID: 'ch-teams-ch',
      ChannelDisplayName: 'Teams Channels',
      ChannelDriverClass: 'TeamsDelegatedChannels',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Teams',
      ContainerName: 'Engineering',
      SubContainerName: 'General',
      Subject: 'Sprint Kickoff',
      LastActivityAt: '2026-12-30T12:10:00.000Z',
    });

    const actionCalls: Array<{ id: string; action: InboxThreadActionKind }> = [];
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([tOutlook, tTeamsDm, tTeamsCh]),
      Callbacks: {
        OnThreadAction: async (id, action) => {
          actionCalls.push({ id, action });
          return true;
        },
      },
    });
    ws.Mount(host);

    // Verify resolved capabilities
    expect(ResolveThreadCapabilities(tOutlook, CHANNEL_TYPES).SupportsArchive).toBe(true);
    expect(ResolveThreadCapabilities(tOutlook, CHANNEL_TYPES).SupportsDelete).toBe(true);
    expect(ResolveThreadCapabilities(tTeamsDm, CHANNEL_TYPES).SupportsArchive).toBe(false);
    expect(ResolveThreadCapabilities(tTeamsDm, CHANNEL_TYPES).SupportsDelete).toBe(false);
    expect(ResolveThreadCapabilities(tTeamsCh, CHANNEL_TYPES).SupportsArchive).toBe(false);

    // 1. Row hover actions: Outlook has Archive + Delete; Teams DM & Teams Channels have NEITHER
    expect(host.querySelector('[data-testid="inbox-row-hover-archive-thr-outlook"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-row-hover-delete-thr-outlook"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-row-hover-archive-thr-teams-dm"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-row-hover-delete-thr-teams-dm"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-row-hover-archive-thr-teams-ch"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-row-hover-delete-thr-teams-ch"]')).toBeNull();

    // 2. Select Outlook -> Detail toolbar shows Archive + Delete
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-outlook"]')!.click();
    expect(host.querySelector('[data-testid="inbox-action-archive"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-action-delete"]')).not.toBeNull();

    // 3. Select Teams DM -> Detail toolbar hides Archive & Delete; pressing `e` is a no-op!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-teams-dm"]')!.click();
    expect(host.querySelector('[data-testid="inbox-action-archive"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-action-delete"]')).toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await flushMicrotasks();
    expect(actionCalls.filter((c) => c.action === 'Archive')).toHaveLength(0);

    // Context menu on Teams DM hides Archive & Delete completely
    host
      .querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-teams-dm"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 120 }));
    expect(host.querySelector('[data-testid="inbox-ctx-thread-toggle-archive"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-ctx-thread-delete"]')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // 4. Select Teams Channel post -> Detail toolbar hides Archive & Delete; context menu hides Archive & Delete
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-teams-ch"]')!.click();
    expect(host.querySelector('[data-testid="inbox-action-archive"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-action-delete"]')).toBeNull();
    host
      .querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thr-teams-ch"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 140 }));
    expect(host.querySelector('[data-testid="inbox-ctx-thread-toggle-archive"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-ctx-thread-delete"]')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    // 5. Multi-select ONLY Teams DM + Teams Channel -> Bulk bar hides Archive & Delete!
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-teams-dm"]')!.click();
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-teams-ch"]')!.click();
    expect(host.querySelector('[data-testid="inbox-bulk-archive-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-bulk-delete-btn"]')).toBeNull();

    // Pressing `e` while only non-archivable threads are selected is a no-op
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await flushMicrotasks();
    expect(actionCalls.filter((c) => c.action === 'Archive')).toHaveLength(0);

    // 6. Add Outlook to selection -> Bulk bar reveals Archive & Delete with partial support badge (1/3)
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-select-checkbox-thr-outlook"]')!.click();
    expect(host.querySelector('[data-testid="inbox-bulk-archive-btn"]')?.textContent).toContain('1/3');
    expect(host.querySelector('[data-testid="inbox-bulk-delete-btn"]')?.textContent).toContain('1/3');

    ws.Destroy();
  });

  it('hides Deleted left-rail view when 0 trash-capable accounts exist, and shows it when 1+ exist', () => {
    const hostNoTrash = document.createElement('div');
    document.body.appendChild(hostNoTrash);
    mountedHosts.push(hostNoTrash);

    const teamsAccounts = ACCOUNTS.filter((a) => a.ChannelTypeID.startsWith('ch-teams'));
    const wsNoTrash = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([], teamsAccounts, CHANNEL_TYPES),
    });
    wsNoTrash.Mount(hostNoTrash);
    hostNoTrash.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
    expect(hostNoTrash.querySelector('[data-testid="inbox-view-trash"]')).toBeNull();
    wsNoTrash.Destroy();

    const hostWithTrash = document.createElement('div');
    document.body.appendChild(hostWithTrash);
    mountedHosts.push(hostWithTrash);

    const wsWithTrash = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([], ACCOUNTS, CHANNEL_TYPES),
    });
    wsWithTrash.Mount(hostWithTrash);
    hostWithTrash.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
    const trashViewBtn = hostWithTrash.querySelector('[data-testid="inbox-view-trash"]');
    expect(trashViewBtn).not.toBeNull();
    expect(trashViewBtn?.textContent).toContain('Deleted');
    expect(trashViewBtn?.querySelector('.fa-trash-can')).not.toBeNull();
    wsWithTrash.Destroy();
  });

  it('aggregates Deleted across Outlook & Gmail, supports Restore & Permanent Delete, and confirms/executes Empty Deleted', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const tOutlookTrash = makeThread({
      ID: 'thr-del-outlook',
      AccountID: 'acct-outlook',
      ChannelTypeID: 'ch-outlook',
      ChannelDisplayName: 'Outlook',
      Subject: 'Old Outlook Invoice',
      Status: 'Trash',
      LastActivityAt: '2026-12-30T12:00:00.000Z',
    });
    const tGmailTrash = makeThread({
      ID: 'thr-del-gmail',
      AccountID: 'acct-gmail',
      ChannelTypeID: 'ch-gmail',
      ChannelDisplayName: 'Gmail',
      ChannelDriverClass: 'GmailOAuth',
      Subject: 'Old Gmail Promo',
      Status: 'Trash',
      LastActivityAt: '2026-12-30T11:00:00.000Z',
    });

    const actions: Array<{ id: string; action: InboxThreadActionKind }> = [];
    const emptyTrashCalls: InboxEmptyTrashRequest[] = [];
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([tOutlookTrash, tGmailTrash]),
      Callbacks: {
        OnThreadAction: async (id, action) => {
          actions.push({ id, action });
          return true;
        },
        OnEmptyTrash: async (req) => {
          emptyTrashCalls.push(req);
          return {
            Success: true,
            DeletedCount: 1,
            EmptiedAccounts: [
              {
                AccountID: 'acct-outlook',
                DisplayLabel: 'Claire Outlook',
                ProviderName: 'Outlook',
                DeletedCount: 0,
                Success: true,
              },
              {
                AccountID: 'acct-gmail',
                DisplayLabel: 'Claire Gmail',
                ProviderName: 'Gmail',
                DeletedCount: 1,
                Success: true,
              },
            ],
          };
        },
      },
    });
    ws.Mount(host);

    // Expand More and click Deleted in the left rail -> aggregates both Outlook and Gmail deleted threads
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-view-trash"]')!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-outlook"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-gmail"]')).not.toBeNull();

    // Detail toolbar inside Deleted shows Restore to Inbox + Delete Permanently (and NO Archive)
    expect(host.querySelector('[data-testid="inbox-action-restore"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-action-permanent-delete"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-action-archive"]')).toBeNull();

    // Restore Outlook thread -> moves back to Inbox (leaves only Gmail in Deleted)
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-restore"]')!.click();
    await flushMicrotasks();
    expect(actions).toEqual([{ id: 'thr-del-outlook', action: 'Restore' }]);
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-outlook"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-gmail"]')).not.toBeNull();

    // Click Empty Deleted -> confirmation modal names Outlook and Gmail
    const emptyBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-trash-btn"]')!;
    expect(emptyBtn.disabled).toBe(false);
    emptyBtn.click();

    const confirmModal = host.querySelector('[data-testid="inbox-empty-trash-confirm-modal"]');
    expect(confirmModal).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-empty-trash-confirm-message"]')?.textContent).toContain(
      'Permanently delete all items in Deleted across Outlook and Gmail? This cannot be undone.',
    );

    // Cancel closes modal without executing
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-trash-cancel-btn"]')!.click();
    expect(host.querySelector('[data-testid="inbox-empty-trash-confirm-modal"]')).toBeNull();
    expect(emptyTrashCalls).toHaveLength(0);

    // Re-open & confirm Empty Deleted -> invokes OnEmptyTrash and clears remaining item
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-trash-btn"]')!.click();
    // Cancel button receives initial focus (never auto-focus destructive Confirm)
    expect(document.activeElement).toBe(host.querySelector('[data-testid="inbox-empty-trash-cancel-btn"]'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-empty-trash-confirm-btn"]')!.click();
    await flushMicrotasks();

    expect(emptyTrashCalls).toHaveLength(1);
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-gmail"]')).toBeNull();
    ws.Destroy();
  });

  it('requires confirmation dialog before single-item PermanentDelete in Deleted view', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const tGmailTrash = makeThread({
      ID: 'thr-del-confirm',
      AccountID: 'acct-gmail',
      ChannelTypeID: 'ch-gmail',
      ChannelDisplayName: 'Gmail',
      ChannelDriverClass: 'GmailOAuth',
      Status: 'Trash',
      Subject: 'Tax Receipt 2026',
    });
    const actions: Array<{ id: string; action: InboxThreadActionKind }> = [];
    const ws = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([tGmailTrash]),
      Callbacks: {
        OnThreadAction: async (id, action) => {
          actions.push({ id, action });
          return true;
        },
      },
    });
    ws.Mount(host);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-view-trash"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-permanent-delete"]')!.click();

    // Must open confirmation modal instead of executing immediately, with Cancel focused
    expect(actions).toHaveLength(0);
    expect(host.querySelector('[data-testid="inbox-permanent-delete-confirm-modal"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-permanent-delete-confirm-message"]')?.textContent).toContain(
      'Permanently delete "Tax Receipt 2026"? This cannot be undone.',
    );
    expect(document.activeElement).toBe(host.querySelector('[data-testid="inbox-permanent-delete-cancel-btn"]'));

    // Cancel aborts PermanentDelete
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-permanent-delete-cancel-btn"]')!.click();
    await flushMicrotasks();
    expect(actions).toHaveLength(0);
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-confirm"]')).not.toBeNull();

    // Confirm executes PermanentDelete and removes item
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-action-permanent-delete"]')!.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-permanent-delete-confirm-btn"]')!.click();
    await flushMicrotasks();
    expect(actions).toEqual([{ id: 'thr-del-confirm', action: 'PermanentDelete' }]);
    expect(host.querySelector('[data-testid="inbox-thread-row-thr-del-confirm"]')).toBeNull();
    ws.Destroy();
  });
});
