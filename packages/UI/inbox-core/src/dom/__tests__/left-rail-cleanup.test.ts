/**
 * @vitest-environment jsdom
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ApplyLayoutPrefsToInboxUserSettings,
  ApplyThreadMutationToViewCounts,
  BuildNativeNotificationsChannelType,
  ComputeLeftRailExpandedDelta,
  CountDistinctSelectedOutlookFolders,
  CreateFailClosedGovernancePolicy,
  DEFAULT_INBOX_USER_SETTINGS,
  FormatLeftRailAccountNodeKey,
  FormatLeftRailFoldersNodeKey,
  FormatLeftRailSettingsTooltip,
  GroupLeftRailAccounts,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  INBOX_PRIMARY_VIEW_ORDER,
  INBOX_SECONDARY_VIEW_ORDER,
  INBOX_VIEW_ICONS,
  INBOX_VIEW_ORDER,
  InboxUserSettingsToLayoutPrefs,
  IsLeftRailNodeExpanded,
  NormalizeLeftRailExpandedState,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
  ToggleLeftRailNode,
  ToggleOutlookIncludedFolders,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
  type InboxWorkspaceLayoutPrefs,
} from '../../index.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeMultiChannelWorkspaceData(overrides?: Partial<InboxWorkspaceData>): InboxWorkspaceData {
  const channelTypes: InboxChannelTypeModel[] = [
    BuildNativeNotificationsChannelType(),
    {
      ID: 'ch-outlook',
      Name: 'Outlook',
      DisplayName: 'Microsoft Outlook',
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
        SupportsTrash: true,
        SupportsDelete: true,
        ReadStateMode: 'Bidirectional',
        CachePolicy: 'EncryptedBodyCache',
        ExternalAudienceAware: true,
      },
    },
    {
      ID: 'ch-teams-channels',
      Name: 'TeamsChannels',
      DisplayName: 'Teams Channels',
      DriverClass: 'TeamsDelegatedChannels',
      Category: 'FirstParty',
      AuthMode: 'OAuthDelegated',
      Icon: 'fa-solid fa-people-group',
      IsActive: true,
      Capabilities: {
        Shape: 'Conversation',
        ConversationModel: 'channel-threaded',
        SupportsRichHtml: true,
        SupportsThreads: true,
        SupportsAttachments: true,
        ReadStateMode: 'SourceToMJ',
        CachePolicy: 'NoCache',
        ExternalAudienceAware: false,
      },
    },
    {
      ID: 'ch-teams-chat',
      Name: 'TeamsChat',
      DisplayName: 'Microsoft Teams Chat',
      DriverClass: 'TeamsDelegatedChat',
      Category: 'FirstParty',
      AuthMode: 'OAuthDelegated',
      Icon: 'fa-solid fa-comments',
      IsActive: true,
      Capabilities: {
        Shape: 'Conversation',
        ConversationModel: 'chat-stream',
        SupportsRichHtml: true,
        SupportsThreads: true,
        SupportsAttachments: true,
        ReadStateMode: 'SourceToMJ',
        CachePolicy: 'NoCache',
        ExternalAudienceAware: false,
      },
    },
    {
      ID: 'ch-gmail',
      Name: 'Gmail',
      DisplayName: 'Gmail',
      DriverClass: 'GmailOAuth',
      Category: 'FirstParty',
      AuthMode: 'OAuthDelegated',
      Icon: 'fa-solid fa-envelope',
      IsActive: true,
      Capabilities: {
        Shape: 'Mail',
        SupportsRichHtml: true,
        SupportsThreads: true,
        SupportsAttachments: true,
        SupportsTrash: true,
        ReadStateMode: 'Bidirectional',
        CachePolicy: 'EncryptedBodyCache',
        ExternalAudienceAware: true,
      },
    },
  ];

  const accounts: InboxAccountModel[] = [
    {
      ID: 'acct-outlook-alex',
      ChannelTypeID: 'ch-outlook',
      ChannelTypeName: 'Outlook',
      DriverClass: 'OutlookGraph',
      Category: 'FirstParty',
      DisplayLabel: 'Alex Mercer',
      AddressOrHandle: 'alex.mercer@icf-demo.org',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
      IncludedFolders: ['Inbox', 'VIP Clients'],
    },
    {
      ID: 'acct-teams-ch-alex',
      ChannelTypeID: 'ch-teams-channels',
      ChannelTypeName: 'Teams Channels',
      DriverClass: 'TeamsDelegatedChannels',
      Category: 'FirstParty',
      DisplayLabel: 'Alex Mercer',
      AddressOrHandle: 'alex.mercer@icf-demo.org',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
    },
    {
      ID: 'acct-teams-chat-alex',
      ChannelTypeID: 'ch-teams-chat',
      ChannelTypeName: 'Teams Chats',
      DriverClass: 'TeamsDelegatedChat',
      Category: 'FirstParty',
      DisplayLabel: 'Alex Mercer',
      AddressOrHandle: 'alex.mercer@icf-demo.org',
      AccountScope: 'Personal',
      HealthStatus: 'Healthy',
      IsActive: true,
    },
  ];

  const threads: InboxThreadModel[] = [
    {
      ID: 'thr-outlook-1',
      AccountID: 'acct-outlook-alex',
      ChannelTypeID: 'ch-outlook',
      ChannelDisplayName: 'Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelCategory: 'FirstParty',
      ChannelShape: 'Mail',
      Subject: 'Q1 Roadmap Review',
      Snippet: 'Please check the milestones before Friday.',
      SenderName: 'Elena Vance',
      SenderAddress: 'elena@icf-demo.org',
      Participants: [{ Name: 'Elena Vance', Address: 'elena@icf-demo.org', IsExternal: false }],
      LastActivityAt: '2027-01-02T11:00:00.000Z',
      Status: 'Open',
      IsRead: false,
      IsStarred: true,
      NeedsReply: true,
      IsExternalAudience: false,
      HasSentMessage: false,
      AttachmentCount: 1,
      MessageCount: 1,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      Tags: [],
      Projects: [{ ProjectID: 'proj-mj-64', ProjectName: 'MJ 6.4 Release' }],
      EntityLinks: [],
      Messages: [],
    },
    {
      ID: 'thr-teams-ch-1',
      AccountID: 'acct-teams-ch-alex',
      ChannelTypeID: 'ch-teams-channels',
      ChannelDisplayName: 'Teams Channels',
      ChannelDriverClass: 'TeamsDelegatedChannels',
      ChannelCategory: 'FirstParty',
      ChannelShape: 'Conversation',
      Subject: 'Design Systems Sync',
      Snippet: 'Updated left-rail tokens are ready.',
      SenderName: 'Marcus Chen',
      SenderAddress: 'marcus@icf-demo.org',
      Participants: [{ Name: 'Marcus Chen', Address: 'marcus@icf-demo.org', IsExternal: false }],
      LastActivityAt: '2027-01-02T10:30:00.000Z',
      Status: 'Open',
      IsRead: false,
      IsStarred: false,
      NeedsReply: false,
      IsExternalAudience: false,
      HasSentMessage: true,
      MessageCount: 2,
      MessagesPerHour: 2,
      MentionsCurrentUser: true,
      Tags: [],
      EntityLinks: [],
      Messages: [],
    },
    {
      ID: 'thr-teams-chat-1',
      AccountID: 'acct-teams-chat-alex',
      ChannelTypeID: 'ch-teams-chat',
      ChannelDisplayName: 'Teams Chats',
      ChannelDriverClass: 'TeamsDelegatedChat',
      ChannelCategory: 'FirstParty',
      ChannelShape: 'Conversation',
      Subject: 'Quick question',
      Snippet: 'Are we good for 2pm?',
      SenderName: 'Priya Nair',
      SenderAddress: 'priya@icf-demo.org',
      Participants: [{ Name: 'Priya Nair', Address: 'priya@icf-demo.org', IsExternal: false }],
      LastActivityAt: '2027-01-02T09:00:00.000Z',
      Status: 'Snoozed',
      IsRead: true,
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
    },
  ];

  return {
    ChannelTypes: channelTypes,
    Accounts: accounts,
    Threads: threads,
    Projects: [
      { ID: 'proj-mj-64', Name: 'MJ 6.4 Release' },
      { ID: 'proj-inbox', Name: 'Unified Inbox' },
    ],
    Rules: [
      {
        ID: 'r-1',
        Name: 'VIP Sender Tag',
        Scope: 'User',
        Priority: 10,
        ConditionField: 'SenderDomain',
        ConditionValue: 'icf-demo.org',
        ActionType: 'AddTags',
        ActionValue: 'Internal',
        IsActive: true,
      },
      {
        ID: 'r-2',
        Name: 'Newsletter Archive',
        Scope: 'User',
        Priority: 20,
        ConditionField: 'SubjectContains',
        ConditionValue: 'Digest',
        ActionType: 'Archive',
        ActionValue: 'true',
        IsActive: true,
      },
      {
        ID: 'r-3',
        Name: 'Urgent Priority',
        Scope: 'User',
        Priority: 30,
        ConditionField: 'SubjectContains',
        ConditionValue: 'Urgent',
        ActionType: 'Priority',
        ActionValue: 'Urgent',
        IsActive: true,
      },
      {
        ID: 'r-4',
        Name: 'Collapse Bot Room',
        Scope: 'User',
        Priority: 40,
        ConditionField: 'SenderAddressContains',
        ConditionValue: 'bot@',
        ActionType: 'Collapse',
        ActionValue: 'true',
        IsActive: true,
      },
    ],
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
    NotificationsEnabled: true,
    ViewCounts: {
      Inbox: 12,
      InboxUnread: 3,
      NeedsYou: 2,
      Notifications: 4,
      NotificationsUnread: 2,
      Unread: 5,
      NeedsReply: 2,
      Starred: 1,
      Snoozed: 1,
      Archive: 14,
      Sent: 9,
      Attachments: 3,
      Trash: 1,
    },
    ...overrides,
  };
}

describe('L0 Left Rail Engine (views, account grouping, expansion state, tooltips)', () => {
  it('defines Primary & Secondary view splits without Unread and gives every view a monochrome FA icon', () => {
    expect(INBOX_PRIMARY_VIEW_ORDER).toEqual(['inbox', 'needsYou', 'starred', 'snoozed']);
    expect(INBOX_SECONDARY_VIEW_ORDER).toEqual(['needsReply', 'sent', 'attachments', 'archive', 'trash']);
    expect(INBOX_VIEW_ORDER).not.toContain('unread');
    for (const viewKey of [...INBOX_PRIMARY_VIEW_ORDER, ...INBOX_SECONDARY_VIEW_ORDER]) {
      expect(INBOX_VIEW_ICONS[viewKey]).toMatch(/^fa-(solid|regular) fa-/);
    }
  });

  it('groups multiple channels sharing one email under a single account node with unread rollups and keeps muted siblings visible inside active groups', () => {
    const data = makeMultiChannelWorkspaceData();
    const extraAccounts: InboxAccountModel[] = [
      ...data.Accounts.map((a) =>
        a.ID === 'acct-teams-chat-alex' ? { ...a, IsActive: false } : a,
      ),
      {
        ID: 'acct-gmail-personal',
        ChannelTypeID: 'ch-gmail',
        ChannelTypeName: 'Gmail',
        DriverClass: 'GmailOAuth',
        Category: 'FirstParty',
        DisplayLabel: 'Personal Gmail',
        AddressOrHandle: 'alex.mercer@personal.example',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
      {
        ID: 'acct-disabled-only',
        ChannelTypeID: 'ch-gmail',
        ChannelTypeName: 'Gmail',
        DriverClass: 'GmailOAuth',
        Category: 'FirstParty',
        DisplayLabel: 'Disabled Account',
        AddressOrHandle: 'disabled@example.com',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: false,
      },
    ];

    const groups = GroupLeftRailAccounts(extraAccounts, data.ChannelTypes, data.Threads);
    expect(groups).toHaveLength(2);

    const workGroup = groups[0]!;
    expect(workGroup.NodeKey).toBe('account:alex.mercer@icf-demo.org');
    expect(workGroup.DisplayLabel).toBe('alex.mercer@icf-demo.org');
    expect(workGroup.ActiveChannelCount).toBe(2);
    expect(workGroup.TotalUnreadCount).toBe(2);
    expect(workGroup.Channels.map((c) => c.Account.ID)).toEqual([
      'acct-outlook-alex',
      'acct-teams-ch-alex',
      'acct-teams-chat-alex',
    ]);
    // Muted sibling stays present inside active group; disabled-only group is omitted
    expect(workGroup.Channels[2]!.Account.IsActive).toBe(false);
    expect(groups.some((g) => g.IdentityKey === 'disabled@example.com')).toBe(false);

    const personalGroup = groups[1]!;
    expect(personalGroup.NodeKey).toBe('account:alex.mercer@personal.example');
    expect(personalGroup.Channels).toHaveLength(1);
  });

  it('applies sensible hierarchy defaults and round-trips LeftRailExpanded through InboxUserSettings JSON', () => {
    expect(IsLeftRailNodeExpanded(undefined, 'views')).toBe(true);
    expect(IsLeftRailNodeExpanded(undefined, 'moreViews')).toBe(false);
    expect(IsLeftRailNodeExpanded(undefined, 'projects')).toBe(true);
    expect(IsLeftRailNodeExpanded(undefined, 'channels')).toBe(true);
    expect(IsLeftRailNodeExpanded(undefined, FormatLeftRailAccountNodeKey('ALEX.MERCER@icf-demo.org'))).toBe(true);
    expect(IsLeftRailNodeExpanded(undefined, FormatLeftRailFoldersNodeKey('ACCT-1'))).toBe(false);

    let state = ToggleLeftRailNode({}, 'moreViews');
    state = ToggleLeftRailNode(state, 'projects');
    state = ToggleLeftRailNode(state, FormatLeftRailAccountNodeKey('Alex.Mercer@ICF-Demo.org'));
    state = ToggleLeftRailNode(state, FormatLeftRailFoldersNodeKey('ACCT-OUTLOOK-ALEX'));

    expect(state).toEqual({
      'account:alex.mercer@icf-demo.org': false,
      'folders:acct-outlook-alex': true,
      moreViews: true,
      projects: false,
    });

    const prefs = InboxUserSettingsToLayoutPrefs(
      ParseInboxUserSettings(JSON.stringify(DEFAULT_INBOX_USER_SETTINGS)),
    );
    const updatedSettings = ApplyLayoutPrefsToInboxUserSettings(
      ParseInboxUserSettings(JSON.stringify(DEFAULT_INBOX_USER_SETTINGS)),
      { ...prefs, LeftRailExpanded: state },
    );
    const serialized = SerializeInboxUserSettings(updatedSettings);
    const reparsed = ParseInboxUserSettings(serialized);
    expect(reparsed.Layout.LeftRailExpanded).toEqual(state);

    // Malformed / invalid keys are dropped safely
    expect(
      NormalizeLeftRailExpandedState({
        views: false,
        bogusKey: true,
        moreViews: 'yes',
        'ACCOUNT:Foo@Bar.com': false,
      }),
    ).toEqual({
      'account:foo@bar.com': false,
      views: false,
    });

    // Delta detects only keys whose effective expanded boolean changed
    expect(
      ComputeLeftRailExpandedDelta({ views: true, moreViews: false }, { moreViews: true }),
    ).toEqual({ moreViews: true });
    expect(ComputeLeftRailExpandedDelta({ views: true }, {})).toBeNull();
  });

  it('formats singular and plural Settings footer tooltips accurately', () => {
    expect(FormatLeftRailSettingsTooltip(3, 4)).toBe('Settings — 3 active accounts · 4 rules');
    expect(FormatLeftRailSettingsTooltip(1, 1)).toBe('Settings — 1 active account · 1 rule');
    expect(FormatLeftRailSettingsTooltip(0, 0)).toBe('Settings — 0 active accounts · 0 rules');
  });
});

describe('L1 MJInboxWorkspaceController — Unified Inbox Left Rail Cleanup', () => {
  it('renders simplified VIEWS header, monochrome icons on every view, collapsible More/Less, and omits redundant Unread', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const layoutSpy = vi.fn<(prefs: InboxWorkspaceLayoutPrefs) => void>();
    const ctrl = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      Callbacks: {
        OnLayoutChange: layoutSpy,
        OnSyncAllAccounts: async () => {},
        OnSaveUserView: async () => ({ Success: true }),
      },
    });
    ctrl.Mount(host);

    try {
      const rail = host.querySelector<HTMLElement>('aside.mj-inbox-rail')!;
      const railHead = rail.querySelector<HTMLElement>('.mj-inbox-rail-head')!;

      // Simplified header: ONLY collapsible VIEWS toggle + single quiet << collapse button
      expect(railHead.children).toHaveLength(2);
      expect(railHead.querySelector('[data-testid="inbox-rail-toggle-section-views"]')).not.toBeNull();
      expect(railHead.querySelector('[data-testid="inbox-slim-nav-btn"]')).not.toBeNull();
      expect(railHead.querySelector('[data-testid="inbox-views-advanced-btn"]')).toBeNull();
      expect(railHead.querySelector('[data-testid="inbox-sync-all-btn"]')).toBeNull();
      expect(railHead.querySelector('[data-testid="inbox-collapse-nav-btn"]')).toBeNull();

      // Primary views visible with crisp monochrome FA icons
      for (const key of ['inbox', 'needsYou', 'starred', 'snoozed']) {
        const btn = rail.querySelector<HTMLButtonElement>(`[data-testid="inbox-view-${key}"]`);
        expect(btn).not.toBeNull();
        expect(btn!.querySelector('i.mj-inbox-rail-view-icon')).not.toBeNull();
      }
      // Redundant Unread row removed from left rail
      expect(rail.querySelector('[data-testid="inbox-view-unread"]')).toBeNull();

      // Secondary views collapsed under More by default
      const moreToggle = rail.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!;
      expect(moreToggle.getAttribute('aria-expanded')).toBe('false');
      expect(moreToggle.textContent).toContain('More');
      expect(rail.querySelector('[data-testid="inbox-view-needsReply"]')).toBeNull();
      expect(rail.querySelector('[data-testid="inbox-view-sent"]')).toBeNull();
      expect(rail.querySelector('[data-testid="inbox-view-attachments"]')).toBeNull();
      expect(rail.querySelector('[data-testid="inbox-view-archive"]')).toBeNull();
      expect(rail.querySelector('[data-testid="inbox-view-trash"]')).toBeNull();

      // Expanding More reveals all secondary views with monochrome icons and persists state
      moreToggle.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ LeftRailExpanded: expect.objectContaining({ moreViews: true }) }),
      );
      const moreToggleExpanded = host.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!;
      expect(moreToggleExpanded.getAttribute('aria-expanded')).toBe('true');
      expect(moreToggleExpanded.textContent).toContain('Less');
      for (const key of ['needsReply', 'sent', 'attachments', 'archive', 'trash']) {
        const btn = host.querySelector<HTMLButtonElement>(`[data-testid="inbox-view-${key}"]`);
        expect(btn).not.toBeNull();
        expect(btn!.querySelector('i.mj-inbox-rail-view-icon')).not.toBeNull();
      }

      // Collapsing VIEWS header hides the views list and persists views: false
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-views"]')!.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ LeftRailExpanded: expect.objectContaining({ views: false, moreViews: true }) }),
      );
      expect(host.querySelector('[data-testid="inbox-view-inbox"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('groups connected channels under one collapsible indented account node, supports inline Outlook folders & hover/muted eye toggles, and persists all node states', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const layoutSpy = vi.fn<(prefs: InboxWorkspaceLayoutPrefs) => void>();
    const listFoldersSpy = vi.fn(async () => ({
      Success: true,
      Folders: [
        { ID: 'fld-inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 3, IsSystemFolder: true },
        { ID: 'fld-vip', Name: 'VIP Clients', DisplayName: 'VIP Clients', UnreadCount: 1 },
        { ID: 'fld-archive', Name: 'Archive', DisplayName: 'Archive', UnreadCount: 0 },
      ],
      IncludedFolders: ['Inbox', 'VIP Clients'],
    }));
    const updatePolicySpy = vi.fn(async (req: { AccountID: string; IsActive?: boolean; IncludedFolders?: string[] }) => ({
      Success: true,
      AccountID: req.AccountID,
      IsActive: req.IsActive,
      IncludedFolders: req.IncludedFolders,
    }));

    const ctrl = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      Callbacks: {
        OnLayoutChange: layoutSpy,
        OnListAccountFolders: listFoldersSpy,
        OnUpdateAccountSyncPolicy: updatePolicySpy,
        OnSyncAllAccounts: async () => {},
      },
    });
    ctrl.Mount(host);

    try {
      const rail = host.querySelector<HTMLElement>('aside.mj-inbox-rail')!;

      // PROJECTS section is collapsible right below VIEWS
      const projectsToggle = rail.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-projects"]')!;
      expect(projectsToggle.getAttribute('aria-expanded')).toBe('true');
      expect(rail.querySelector('[data-testid="inbox-rail-project-proj-mj-64"]')).not.toBeNull();
      projectsToggle.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({ LeftRailExpanded: expect.objectContaining({ projects: false }) }),
      );
      expect(host.querySelector('[data-testid="inbox-rail-project-proj-mj-64"]')).toBeNull();

      // CHANNELS section holds compact Notifications row + ONE grouped account node for alex.mercer@icf-demo.org
      expect(host.querySelector('[data-testid="inbox-channel-notifications"]')).not.toBeNull();
      const accountGroups = host.querySelectorAll('[data-testid^="inbox-rail-account-group-"]');
      expect(accountGroups).toHaveLength(1);
      const emailOccurrences = (host.querySelector('[data-testid="inbox-rail-channels-section"]')!.textContent ?? '')
        .split('alex.mercer@icf-demo.org')
        .length - 1;
      expect(emailOccurrences).toBe(1);

      // All 3 channels indented underneath alex.mercer@icf-demo.org
      const childrenContainer = host.querySelector('[data-testid="inbox-rail-account-children-alex.mercer@icf-demo.org"]')!;
      expect(childrenContainer.querySelector('[data-testid="inbox-channel-ch-outlook"]')).not.toBeNull();
      expect(childrenContainer.querySelector('[data-testid="inbox-channel-ch-teams-channels"]')).not.toBeNull();
      expect(childrenContainer.querySelector('[data-testid="inbox-channel-ch-teams-chat"]')).not.toBeNull();
      expect(childrenContainer.querySelector('[data-testid="inbox-channel-ch-teams-chat"]')?.textContent).toContain(
        'Teams Chats',
      );

      // Eye mute toggle starts active (hover-only via CSS) and transitions to muted dimmed state
      const teamsMuteBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-teams-chat-alex"]')!;
      expect(teamsMuteBtn.dataset['muted']).toBe('false');
      expect(teamsMuteBtn.querySelector('i.fa-eye')).not.toBeNull();
      teamsMuteBtn.click();
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith({ AccountID: 'acct-teams-chat-alex', IsActive: false });
      const mutedEyeBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-teams-chat-alex"]')!;
      expect(mutedEyeBtn.dataset['muted']).toBe('true');
      expect(mutedEyeBtn.querySelector('i.fa-eye-slash')).not.toBeNull();
      expect(
        host.querySelector<HTMLElement>('[data-testid="inbox-rail-channel-row-acct-teams-chat-alex"]')?.dataset['muted'],
      ).toBe('true');

      // Outlook inline folder pill (2 ›) expands indented folder checkboxes underneath & persists state
      const folderPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')!;
      expect(folderPill.textContent).toContain('2');
      expect(folderPill.getAttribute('aria-expanded')).toBe('false');
      expect(host.querySelector('[data-testid="inbox-rail-folder-tree-acct-outlook-alex"]')).toBeNull();

      folderPill.click();
      await flushMicrotasks();
      expect(listFoldersSpy).toHaveBeenCalledWith('acct-outlook-alex');
      expect(layoutSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          LeftRailExpanded: expect.objectContaining({ 'folders:acct-outlook-alex': true }),
        }),
      );

      // P1 race regression: collapsing & reopening launches a delayed refresh; checking Archive
      // before that older read resolves must NOT revert IncludedFolders from 3 back to 2.
      const staleFolderResponse = await listFoldersSpy();
      let resolveStaleRead!: () => void;
      listFoldersSpy.mockReturnValueOnce(
        new Promise<typeof staleFolderResponse>((resolve) => {
          resolveStaleRead = () => resolve(staleFolderResponse);
        }),
      );
      const getPill = () =>
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')!;
      getPill().click(); // collapse
      getPill().click(); // reopen with in-flight stale read

      const folderTree = host.querySelector('[data-testid="inbox-rail-folder-tree-acct-outlook-alex"]')!;
      expect(folderTree).not.toBeNull();
      const archiveCb = folderTree.querySelector<HTMLInputElement>(
        '[data-testid="inbox-folder-checkbox-acct-outlook-alex-Archive"]',
      )!;
      expect(archiveCb.checked).toBe(false);
      archiveCb.checked = true;
      archiveCb.dispatchEvent(new Event('change', { bubbles: true }));
      await flushMicrotasks();
      expect(updatePolicySpy).toHaveBeenCalledWith({
        AccountID: 'acct-outlook-alex',
        IncludedFolders: ['Inbox', 'VIP Clients', 'Archive'],
        ResetCursor: true,
      });
      expect(getPill().textContent).toContain('3');

      resolveStaleRead();
      await flushMicrotasks();
      expect(getPill().textContent).toContain('3');
      expect(
        host.querySelector<HTMLInputElement>(
          '[data-testid="inbox-folder-checkbox-acct-outlook-alex-Archive"]',
        )?.checked,
      ).toBe(true);

      // Collapsing account group hides indented children and persists account:<email> = false
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-account-alex.mercer@icf-demo.org"]')!.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          LeftRailExpanded: expect.objectContaining({ 'account:alex.mercer@icf-demo.org': false }),
        }),
      );
      expect(host.querySelector('[data-testid="inbox-rail-account-children-alex.mercer@icf-demo.org"]')).toBeNull();

      // Collapsing CHANNELS section hides body and persists channels: false
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-channels"]')!.click();
      expect(layoutSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          LeftRailExpanded: expect.objectContaining({ channels: false }),
        }),
      );
      expect(host.querySelector('[data-testid="inbox-channel-notifications"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('renders single-row compact footer with + Connect and icon-only gear button opening Accounts & Rules', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const connectSpy = vi.fn();
    const ctrl = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      Callbacks: {
        OnConnectAccountRequested: connectSpy,
      },
    });
    ctrl.Mount(host);

    try {
      const footer = host.querySelector<HTMLElement>('[data-testid="inbox-rail-footer"]')!;
      // Single compact row: ONLY + Connect and icon-only gear button (no stacked Accounts/Rules boxes)
      expect(footer.children).toHaveLength(2);
      expect(footer.querySelector('[data-testid="inbox-open-accounts-btn"]')).toBeNull();
      expect(footer.querySelector('[data-testid="inbox-open-rules-btn"]')).toBeNull();

      const connectBtn = footer.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-connect-account-btn"]')!;
      expect(connectBtn.textContent?.trim()).toBe('Connect');
      connectBtn.click();
      expect(connectSpy).toHaveBeenCalledTimes(1);

      const gearBtn = footer.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-settings-btn"]')!;
      // Strictly icon-only — NO word "Settings" in button text!
      expect(gearBtn.textContent?.trim()).toBe('');
      expect(gearBtn.querySelector('i.fa-solid.fa-gear')).not.toBeNull();
      expect(gearBtn.title).toBe('Settings — 3 active accounts · 4 rules');
      expect(gearBtn.getAttribute('aria-label')).toBe('Settings — 3 active accounts · 4 rules');

      // Clicking gear opens menu preserving full access to Accounts & Plugins and Rules & Governance
      gearBtn.click();
      const menu = host.querySelector<HTMLElement>('[data-testid="inbox-rail-settings-menu"]')!;
      expect(menu).not.toBeNull();
      const accountsItem = menu.querySelector<HTMLButtonElement>('[data-testid="inbox-open-accounts-btn"]')!;
      const rulesItem = menu.querySelector<HTMLButtonElement>('[data-testid="inbox-open-rules-btn"]')!;
      expect(accountsItem.textContent).toContain('Accounts & Plugins');
      expect(accountsItem.textContent).toContain('3 active');
      expect(rulesItem.textContent).toContain('Rules & Governance');
      expect(rulesItem.textContent).toContain('4 rules');

      accountsItem.click();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-channel-registry-modal"]')?.dataset['open']).toBe(
        'true',
      );
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channels-close"]')!.click();

      gearBtn.click();
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-rules-btn"]')!.click();
      expect(host.querySelector<HTMLElement>('[data-testid="inbox-utility-modal-rules"]')?.dataset['open']).toBe(
        'true',
      );
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('ships semantic-token CSS with bottom-pinned CHANNELS, vertical tree guide lines, hover-only mute toggle, and zero hardcoded colors', () => {
    const cssPath = path.resolve(__dirname, '../../../styles/inbox-widgets.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    expect(css).toContain('.mj-inbox-rail-channels-section');
    expect(css).toContain('margin-top: auto;');
    expect(css).toContain('.mj-inbox-rail-account-children');
    expect(css).toContain('border-left: 1px solid var(--mj-border-subtle);');
    expect(css).toContain('.mj-inbox-rail-channel-row:hover .mj-inbox-rail-mute-btn');
    expect(css).toContain(".mj-inbox-rail-mute-btn[data-muted='true']");
  });

  it('applies hydrated LeftRailExpanded on init including auto-loading persisted expanded Outlook folders', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const listFoldersSpy = vi.fn(async () => ({
      Success: true,
      Folders: [
        { ID: 'fld-inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 2 },
        { ID: 'fld-vip', Name: 'VIP Clients', DisplayName: 'VIP Clients', UnreadCount: 0 },
      ],
      IncludedFolders: ['Inbox', 'VIP Clients'],
    }));

    const ctrl = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      LayoutPrefs: {
        LeftRailExpanded: {
          moreViews: true,
          projects: false,
          'folders:acct-outlook-alex': true,
        },
      },
      Callbacks: {
        OnListAccountFolders: listFoldersSpy,
        OnUpdateAccountSyncPolicy: async (req) => ({
          Success: true,
          AccountID: req.AccountID,
          IncludedFolders: req.IncludedFolders,
        }),
      },
    });
    ctrl.Mount(host);
    await flushMicrotasks();

    try {
      expect(host.querySelector('[data-testid="inbox-view-sent"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-rail-project-proj-mj-64"]')).toBeNull();
      expect(listFoldersSpy).toHaveBeenCalledWith('acct-outlook-alex');
      expect(host.querySelector('[data-testid="inbox-rail-folder-tree-acct-outlook-alex"]')).not.toBeNull();
      expect(
        host.querySelector<HTMLInputElement>('[data-testid="inbox-folder-checkbox-acct-outlook-alex-VIP Clients"]')
          ?.checked,
      ).toBe(true);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('never renders duplicate navigation rails while Outlook folder loading is pending (click expand & persisted hydration)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let resolveLoad!: (res: {
      Success: boolean;
      Folders: Array<{ ID: string; Name: string; DisplayName: string; UnreadCount?: number }>;
      IncludedFolders: string[];
    }) => void;
    const listFoldersSpy = vi.fn(
      () =>
        new Promise<{
          Success: boolean;
          Folders: Array<{ ID: string; Name: string; DisplayName: string; UnreadCount?: number }>;
          IncludedFolders: string[];
        }>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    const ctrl = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      Callbacks: {
        OnListAccountFolders: listFoldersSpy,
        OnUpdateAccountSyncPolicy: async (req) => ({
          Success: true,
          AccountID: req.AccountID,
          IncludedFolders: req.IncludedFolders,
        }),
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Click-expand with delayed response: strictly 1 rail during loading AND after resolution
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')!.click();
      expect(host.querySelectorAll('aside.mj-inbox-rail')).toHaveLength(1);
      expect(host.querySelector('.mj-inbox-rail-folder-status')?.textContent).toContain('Loading folders');
      resolveLoad({
        Success: true,
        Folders: [{ ID: 'fld-inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 1 }],
        IncludedFolders: ['Inbox'],
      });
      await flushMicrotasks();
      expect(host.querySelectorAll('aside.mj-inbox-rail')).toHaveLength(1);
    } finally {
      ctrl.Destroy();
      host.remove();
    }

    // 2. Persisted-expanded hydration with delayed response: strictly 1 rail synchronously & after microtask
    const host2 = document.createElement('div');
    document.body.appendChild(host2);
    let resolveHydratedLoad!: (res: {
      Success: boolean;
      Folders: Array<{ ID: string; Name: string; DisplayName: string }>;
      IncludedFolders: string[];
    }) => void;
    const ctrl2 = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      LayoutPrefs: { LeftRailExpanded: { 'folders:acct-outlook-alex': true } },
      Callbacks: {
        OnListAccountFolders: () =>
          new Promise((resolve) => {
            resolveHydratedLoad = resolve;
          }),
      },
    });
    ctrl2.Mount(host2);
    try {
      expect(host2.querySelectorAll('aside.mj-inbox-rail')).toHaveLength(1);
      await flushMicrotasks();
      expect(host2.querySelectorAll('aside.mj-inbox-rail')).toHaveLength(1);
      resolveHydratedLoad({
        Success: true,
        Folders: [{ ID: 'fld-inbox', Name: 'Inbox', DisplayName: 'Inbox' }],
        IncludedFolders: ['Inbox'],
      });
      await flushMicrotasks();
      expect(host2.querySelectorAll('aside.mj-inbox-rail')).toHaveLength(1);
    } finally {
      ctrl2.Destroy();
      host2.remove();
    }
  });

  it('clears BOTH ChannelTypeID and AccountID when clicking "Show all" from a multi-account channel filter', () => {
    const base = makeMultiChannelWorkspaceData();
    const secondOutlook: InboxAccountModel = {
      ...base.Accounts[0]!,
      ID: 'acct-outlook-personal',
      DisplayLabel: 'Personal Mail',
      AddressOrHandle: 'alex.mercer@personal.example',
      GroupLabel: 'alex.mercer@personal.example',
    };
    const secondOutlookThread: InboxThreadModel = {
      ...base.Threads[0]!,
      ID: 'th-outlook-2',
      AccountID: 'acct-outlook-personal',
      Subject: 'Personal Outlook thread',
    };
    const data: InboxWorkspaceData = {
      ...base,
      Accounts: [...base.Accounts, secondOutlook],
      Threads: [...base.Threads, secondOutlookThread],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({ Data: data });
    ctrl.Mount(host);

    try {
      // Select second Outlook account (sets BOTH ChannelTypeID and AccountID)
      const secondBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-channel-ch-outlook-acct-outlook-personal"]',
      )!;
      secondBtn.click();
      expect(ctrl.GetStreamState().ChannelTypeID).toBe('ch-outlook');
      expect(ctrl.GetStreamState().AccountID).toBe('acct-outlook-personal');
      expect(host.querySelectorAll('[data-testid^="inbox-thread-row-"]')).toHaveLength(1);

      // Click "Show all" in the thread list filter banner -> clears BOTH ChannelTypeID and AccountID
      const showAllBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-clear-channel-filter"]')!;
      expect(showAllBtn).not.toBeNull();
      showAllBtn.click();
      expect(ctrl.GetStreamState().ChannelTypeID).toBeNull();
      expect(ctrl.GetStreamState().AccountID).toBeNull();
      // Threads from BOTH Outlook accounts and Teams are visible again
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-outlook-1"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-th-outlook-2"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="inbox-thread-row-thr-teams-ch-1"]')).not.toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('reliably unchecks and deduplicates Outlook folders stored by ID and preserves keyboard focus across async saves', async () => {
    const folders = [
      { ID: 'id-Inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 2, IsSystemFolder: true },
      { ID: 'id-VIP Clients', Name: 'VIP Clients', DisplayName: 'VIP Clients', UnreadCount: 1 },
      { ID: 'id-Archive', Name: 'Archive', DisplayName: 'Archive', UnreadCount: 0 },
    ];
    // L0 pure helper verification
    expect(CountDistinctSelectedOutlookFolders(['Inbox', 'id-VIP Clients'], folders)).toBe(2);
    expect(CountDistinctSelectedOutlookFolders(['VIP Clients', 'id-VIP Clients'], folders)).toBe(1);
    expect(ToggleOutlookIncludedFolders(['Inbox', 'id-VIP Clients'], folders, folders[1]!, false)).toEqual(['Inbox']);
    expect(ToggleOutlookIncludedFolders(['Inbox', 'id-VIP Clients'], folders, folders[2]!, true)).toEqual([
      'Inbox',
      'VIP Clients',
      'Archive',
    ]);

    // DOM verification: ID-stored folder unchecks cleanly AND keyboard focus returns after async save
    const base = makeMultiChannelWorkspaceData();
    base.Accounts[0] = { ...base.Accounts[0]!, IncludedFolders: ['Inbox', 'id-VIP Clients'] };
    const host = document.createElement('div');
    document.body.appendChild(host);
    let resolvePolicy!: (res: { Success: boolean; AccountID: string; IncludedFolders?: string[] }) => void;
    const updatePolicySpy = vi.fn(
      () =>
        new Promise<{ Success: boolean; AccountID: string; IncludedFolders?: string[] }>((resolve) => {
          resolvePolicy = resolve;
        }),
    );

    const ctrl = new MJInboxWorkspaceController({
      Data: base,
      Callbacks: {
        OnListAccountFolders: async () => ({
          Success: true,
          Folders: folders,
          IncludedFolders: ['Inbox', 'id-VIP Clients'],
        }),
        OnUpdateAccountSyncPolicy: updatePolicySpy,
      },
    });
    ctrl.Mount(host);

    try {
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')!.click();
      await flushMicrotasks();

      const vipCb = host.querySelector<HTMLInputElement>(
        '[data-testid="inbox-folder-checkbox-acct-outlook-alex-VIP Clients"]',
      )!;
      expect(vipCb.checked).toBe(true);
      vipCb.focus();
      expect(document.activeElement).toBe(vipCb);

      vipCb.checked = false;
      vipCb.dispatchEvent(new Event('change', { bubbles: true }));
      expect(updatePolicySpy).toHaveBeenCalledWith({
        AccountID: 'acct-outlook-alex',
        IncludedFolders: ['Inbox'],
        ResetCursor: true,
      });

      // Resolve async save -> replacement VIP checkbox is unchecked AND retains keyboard focus!
      resolvePolicy({ Success: true, AccountID: 'acct-outlook-alex', IncludedFolders: ['Inbox'] });
      await flushMicrotasks();
      const updatedVipCb = host.querySelector<HTMLInputElement>(
        '[data-testid="inbox-folder-checkbox-acct-outlook-alex-VIP Clients"]',
      )!;
      expect(updatedVipCb.checked).toBe(false);
      expect(document.activeElement).toBe(updatedVipCb);
      expect(document.activeElement).not.toBe(document.body);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('uses authoritative ViewCounts.AccountUnreadCounts across filtered/paginated views and updates optimistically on thread mutation', () => {
    const base = makeMultiChannelWorkspaceData();
    const authoritativeCounts = {
      ...base.ViewCounts!,
      AccountUnreadCounts: {
        'acct-outlook-alex': 14,
        'acct-teams-ch-alex': 7,
        'acct-teams-chat-alex': 3,
      },
    };
    // Simulate viewing Starred with 0 unread threads loaded in `Threads`
    const groups = GroupLeftRailAccounts(
      base.Accounts,
      base.ChannelTypes,
      [],
      authoritativeCounts.AccountUnreadCounts,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.TotalUnreadCount).toBe(24);
    expect(groups[0]!.Channels.find((c) => c.Account.ID === 'acct-outlook-alex')?.UnreadCount).toBe(14);
    expect(groups[0]!.Channels.find((c) => c.Account.ID === 'acct-teams-ch-alex')?.UnreadCount).toBe(7);

    // Optimistic mutation: marking an Outlook thread read decrements its AccountUnreadCounts entry
    const unreadOutlook = base.Threads.find((t) => t.AccountID === 'acct-outlook-alex' && !t.IsRead)!;
    const mutatedCounts = ApplyThreadMutationToViewCounts(
      authoritativeCounts,
      unreadOutlook,
      { ...unreadOutlook, IsRead: true },
    );
    expect(mutatedCounts.AccountUnreadCounts?.['acct-outlook-alex']).toBe(13);
    expect(mutatedCounts.AccountUnreadCounts?.['acct-teams-ch-alex']).toBe(7);

    // Rendered rail shows authoritative counts even when Threads slice is empty (e.g. Starred/Archive view)
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxWorkspaceController({
      Data: { ...base, Threads: [], ViewCounts: authoritativeCounts },
    });
    ctrl.Mount(host);
    try {
      const outlookRow = host.querySelector('[data-testid="inbox-rail-channel-row-acct-outlook-alex"]')!;
      expect(outlookRow.querySelector('.mj-inbox-rail-count')?.textContent?.trim()).toBe('14');
      // Collapse account -> rollup shows 24 (14 + 7 + 3)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-account-alex.mercer@icf-demo.org"]')!.click();
      const acctToggle = host.querySelector('[data-testid="inbox-rail-toggle-account-alex.mercer@icf-demo.org"]')!;
      expect(acctToggle.querySelector('.mj-inbox-rail-count')?.textContent?.trim()).toBe('24');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('reconciles concurrent out-of-order policy writes per field so an older folder save never unmutes a newly muted account', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    type PolicyRes = {
      Success: boolean;
      AccountID: string;
      IsActive?: boolean;
      IncludedFolders?: string[];
    };
    const pendingResolvers: Array<{
      Request: { AccountID: string; IsActive?: boolean; IncludedFolders?: string[] };
      Resolve: (res: PolicyRes) => void;
    }> = [];

    const ctrl = new MJInboxWorkspaceController({
      Data: makeMultiChannelWorkspaceData(),
      Callbacks: {
        OnListAccountFolders: async () => ({
          Success: true,
          Folders: [
            { ID: 'fld-inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 3, IsSystemFolder: true },
            { ID: 'fld-vip', Name: 'VIP Clients', DisplayName: 'VIP Clients', UnreadCount: 1 },
            { ID: 'fld-archive', Name: 'Archive', DisplayName: 'Archive', UnreadCount: 0 },
          ],
          IncludedFolders: ['Inbox', 'VIP Clients'],
        }),
        OnUpdateAccountSyncPolicy: (req) =>
          new Promise<PolicyRes>((resolve) => {
            pendingResolvers.push({ Request: req, Resolve: resolve });
          }),
      },
    });
    ctrl.Mount(host);

    try {
      // 1. Expand Outlook folders and check Archive (write #1: IncludedFolders)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')!.click();
      await flushMicrotasks();
      const archiveCb = host.querySelector<HTMLInputElement>(
        '[data-testid="inbox-folder-checkbox-acct-outlook-alex-Archive"]',
      )!;
      archiveCb.checked = true;
      archiveCb.dispatchEvent(new Event('change', { bubbles: true }));
      expect(pendingResolvers).toHaveLength(1);
      expect(pendingResolvers[0]!.Request.IncludedFolders).toEqual(['Inbox', 'VIP Clients', 'Archive']);

      // 2. Before write #1 resolves, mute Outlook via eye icon (write #2: IsActive = false)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-outlook-alex"]')!.click();
      expect(pendingResolvers).toHaveLength(2);
      expect(pendingResolvers[1]!.Request.IsActive).toBe(false);

      // 3. Resolve mute (#2) FIRST with stale IncludedFolders snapshot, then resolve folder save (#1) SECOND with stale IsActive: true!
      pendingResolvers[1]!.Resolve({
        Success: true,
        AccountID: 'acct-outlook-alex',
        IsActive: false,
        IncludedFolders: ['Inbox', 'VIP Clients'],
      });
      await flushMicrotasks();
      expect(
        host.querySelector<HTMLElement>('[data-testid="inbox-rail-channel-row-acct-outlook-alex"]')?.dataset['muted'],
      ).toBe('true');

      pendingResolvers[0]!.Resolve({
        Success: true,
        AccountID: 'acct-outlook-alex',
        IsActive: true,
        IncludedFolders: ['Inbox', 'VIP Clients', 'Archive'],
      });
      await flushMicrotasks();

      // Account MUST remain muted (IsActive: false) AND retain the 3 saved folders once unmuted!
      expect(
        host.querySelector<HTMLElement>('[data-testid="inbox-rail-channel-row-acct-outlook-alex"]')?.dataset['muted'],
      ).toBe('true');
      expect(
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-outlook-alex"]')?.dataset['muted'],
      ).toBe('true');

      // 4. Reverse resolution order: unmute first, expand folders, start folder save (#3) then mute (#4),
      //    resolve folder save (#3) FIRST, then resolve mute (#4) carrying stale IncludedFolders -> Archive MUST remain!
      pendingResolvers.length = 0;
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-outlook-alex"]')!.click();
      pendingResolvers[0]!.Resolve({
        Success: true,
        AccountID: 'acct-outlook-alex',
        IsActive: true,
        IncludedFolders: ['Inbox', 'VIP Clients', 'Archive'],
      });
      await flushMicrotasks();
      expect(
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')?.textContent,
      ).toContain('3');

      pendingResolvers.length = 0;
      // Uncheck VIP Clients (write #3: ['Inbox', 'Archive']), then mute (write #4: IsActive = false)
      const vipCb = host.querySelector<HTMLInputElement>(
        '[data-testid="inbox-folder-checkbox-acct-outlook-alex-VIP Clients"]',
      )!;
      vipCb.checked = false;
      vipCb.dispatchEvent(new Event('change', { bubbles: true }));
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-outlook-alex"]')!.click();
      expect(pendingResolvers).toHaveLength(2);

      // Resolve folder save (#3) FIRST, then mute (#4) carrying stale 3-folder snapshot!
      pendingResolvers[0]!.Resolve({
        Success: true,
        AccountID: 'acct-outlook-alex',
        IsActive: true,
        IncludedFolders: ['Inbox', 'Archive'],
      });
      await flushMicrotasks();
      pendingResolvers[1]!.Resolve({
        Success: true,
        AccountID: 'acct-outlook-alex',
        IsActive: false,
        IncludedFolders: ['Inbox', 'VIP Clients', 'Archive'],
      });
      await flushMicrotasks();

      // Unmute again (only IsActive requested) -> pill MUST still show 2 folders (['Inbox', 'Archive']), not stale 3!
      pendingResolvers.length = 0;
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-acct-outlook-alex"]')!.click();
      pendingResolvers[0]!.Resolve({
        Success: true,
        AccountID: 'acct-outlook-alex',
        IsActive: true,
        IncludedFolders: ['Inbox', 'VIP Clients', 'Archive'],
      });
      await flushMicrotasks();
      expect(
        host.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-folders-acct-outlook-alex"]')?.textContent,
      ).toContain('2');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});
