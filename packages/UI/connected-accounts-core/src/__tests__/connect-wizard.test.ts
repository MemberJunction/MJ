import { describe, expect, it } from 'vitest';
import {
  BuildPostConnectApplicationItems,
  ResolveEligibleInboxChannelsForAccount,
  ResolveLinkedInboxChannelsForAccountType,
  type InboxAccountLite,
  type InboxChannelTypeLite,
  type PostConnectAppTargetLite,
} from '../connect-wizard.js';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const GOOGLE_TYPE_ID = '152F51CD-B915-4F9A-8294-38B677A2BCBD';
const SLACK_TYPE_ID = '5BD74A9F-AE6B-4B41-91C6-CEB34763F983';

const CHANNEL_TYPES: InboxChannelTypeLite[] = [
  {
    ID: '2DBE890C-D677-4B0A-932A-80651EA6A669',
    Name: 'OutlookGraph',
    DisplayName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Icon: 'fa-solid fa-envelope',
    UserConnectedAccountTypeID: M365_TYPE_ID,
    IsActive: true,
  },
  {
    ID: '3719E1D3-EAC8-4D2A-8CB9-39402A31A119',
    Name: 'TeamsDelegatedChat',
    DisplayName: 'Teams',
    DriverClass: 'TeamsDelegatedChat',
    Icon: 'fa-solid fa-comments',
    UserConnectedAccountTypeID: M365_TYPE_ID,
    IsActive: true,
  },
  {
    ID: 'C260BFB6-136E-483A-AB12-48CEDFC22B3F',
    Name: 'GmailOAuth',
    DisplayName: 'Gmail',
    DriverClass: 'GmailOAuth',
    Icon: 'fa-solid fa-envelope',
    UserConnectedAccountTypeID: GOOGLE_TYPE_ID,
    IsActive: true,
  },
  {
    ID: 'A1B2C3D4-0000-4000-8000-000000000001',
    Name: 'SlackOAuth',
    DisplayName: 'Slack',
    DriverClass: 'SlackChannelProvider',
    Icon: 'fa-brands fa-slack',
    UserConnectedAccountTypeID: SLACK_TYPE_ID,
    IsActive: true,
  },
];

describe('L0 Post-Connect Applications & Unified Inbox Channel Resolution', () => {
  it('resolves Outlook Email + Microsoft Teams for Microsoft 365 and honors existing InboxAccount IsActive state', () => {
    const existingAccounts: InboxAccountLite[] = [
      {
        ID: 'inbox-acct-outlook-1',
        ChannelTypeID: '2dbe890c-d677-4b0a-932a-80651ea6a669', // lowercase UUID verifies case-insensitive matching
        UserConnectedAccountID: '11111111-2222-4333-8444-555555555555',
        DisplayLabel: 'Claire ICF M365',
        IsActive: true,
      },
    ];

    const channels = ResolveEligibleInboxChannelsForAccount({
      AccountId: '11111111-2222-4333-8444-555555555555'.toUpperCase(),
      AccountTypeId: M365_TYPE_ID,
      AccountTypeCode: 'microsoft365',
      ChannelTypes: CHANNEL_TYPES,
      ExistingInboxAccounts: existingAccounts,
      DefaultEnableWhenNew: false,
    });

    expect(channels).toHaveLength(2);
    expect(channels[0]).toMatchObject({
      DriverClass: 'OutlookGraph',
      DisplayName: 'Outlook Email',
      ExistingInboxAccountId: 'inbox-acct-outlook-1',
      InitiallyEnabled: true,
    });
    expect(channels[1]).toMatchObject({
      DriverClass: 'TeamsDelegatedChat',
      DisplayName: 'Microsoft Teams',
      ExistingInboxAccountId: null,
      InitiallyEnabled: false,
    });
  });

  it('resolves Gmail for Google accounts and pre-enables channels when launched from Unified Inbox', () => {
    const apps: PostConnectAppTargetLite[] = [
      { EntityID: 'ent-apps', RecordID: 'app-inbox', Name: 'Inbox', Subtitle: 'Unified Inbox' },
      { EntityID: 'ent-apps', RecordID: 'app-kh', Name: 'Knowledge Hub', Subtitle: 'Document search' },
    ];

    const items = BuildPostConnectApplicationItems({
      AccountId: 'uca-marco-google',
      AccountTypeId: GOOGLE_TYPE_ID,
      AccountTypeCode: 'google',
      AccountTypeName: 'Google',
      ChannelTypes: CHANNEL_TYPES,
      ExistingInboxAccounts: [],
      ApplicationTargets: apps,
      BoundApplicationIds: ['app-kh'],
      DefaultEnableInboxChannels: true,
    });

    // Unified Inbox appears first (deduplicating raw 'Inbox' app row), followed by Knowledge Hub
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      Key: 'unified-inbox',
      Kind: 'unified-inbox',
      Name: 'Unified Inbox',
      InitiallyBound: true,
    });
    expect(items[0]!.InboxChannels).toHaveLength(1);
    expect(items[0]!.InboxChannels[0]).toMatchObject({
      DriverClass: 'GmailOAuth',
      DisplayName: 'Gmail',
      InitiallyEnabled: true,
    });
    expect(items[1]).toMatchObject({
      Kind: 'app-binding',
      Name: 'Knowledge Hub',
      InitiallyBound: true,
    });
  });

  it('hides Google Chat from users when org-disabled (IsActive=false) and surfaces it alongside Gmail when org-enabled (IsActive=true)', () => {
    const googleChatDisabled: InboxChannelTypeLite = {
      ID: '843A7F09-9048-4042-8C0C-C3691E73B71E',
      Name: 'GoogleChat',
      DisplayName: 'Google Chat',
      DriverClass: 'GoogleChat',
      Icon: 'fa-solid fa-comments',
      UserConnectedAccountTypeID: GOOGLE_TYPE_ID,
      IsActive: false,
    };

    // Org-disabled default: users see Gmail only, NOT Google Chat
    const disabledChannels = ResolveEligibleInboxChannelsForAccount({
      AccountId: 'uca-google-1',
      AccountTypeId: GOOGLE_TYPE_ID,
      AccountTypeCode: 'google',
      ChannelTypes: [...CHANNEL_TYPES, googleChatDisabled],
      ExistingInboxAccounts: [],
      DefaultEnableWhenNew: true,
    });
    expect(disabledChannels.map((c) => c.DriverClass)).toEqual(['GmailOAuth']);

    // Admin view sees BOTH Gmail and org-disabled Google Chat so admins can toggle it on
    const adminChannels = ResolveLinkedInboxChannelsForAccountType({
      AccountTypeId: GOOGLE_TYPE_ID,
      AccountTypeCode: 'google',
      ChannelTypes: [...CHANNEL_TYPES, googleChatDisabled],
    });
    expect(adminChannels.map((c) => ({ DriverClass: c.DriverClass, IsActive: c.IsActive }))).toEqual([
      { DriverClass: 'GoogleChat', IsActive: false },
    ]);

    // Once org-enabled (IsActive=true): Google Chat automatically appears alongside Gmail!
    const enabledChannels = ResolveEligibleInboxChannelsForAccount({
      AccountId: 'uca-google-1',
      AccountTypeId: GOOGLE_TYPE_ID,
      AccountTypeCode: 'google',
      ChannelTypes: [...CHANNEL_TYPES, { ...googleChatDisabled, IsActive: true }],
      ExistingInboxAccounts: [],
      DefaultEnableWhenNew: true,
    });
    expect(enabledChannels.map((c) => ({ DriverClass: c.DriverClass, DisplayName: c.DisplayName }))).toEqual([
      { DriverClass: 'GmailOAuth', DisplayName: 'Gmail' },
      { DriverClass: 'GoogleChat', DisplayName: 'Google Chat' },
    ]);
  });

  it('limits admin Organization Connectors toggles to opt-in channels and applies fail-closed org settings', async () => {
    const {
      ApplyOptInInboxChannelOrgSettings,
      IsOptInOrgInboxChannelDriver,
      ResolveLinkedInboxChannelsForAccountType,
    } = await import('../connect-wizard.js');

    expect(IsOptInOrgInboxChannelDriver('GoogleChat')).toBe(true);
    expect(IsOptInOrgInboxChannelDriver('GmailOAuth')).toBe(false);
    expect(IsOptInOrgInboxChannelDriver('OutlookGraph')).toBe(false);

    const rawTypes = [
      {
        ID: 'ct-gmail',
        Name: 'GmailOAuth',
        DisplayName: 'Gmail',
        DriverClass: 'GmailOAuth',
        UserConnectedAccountTypeID: 'type-google',
        IsActive: true,
      },
      {
        ID: 'ct-gchat',
        Name: 'GoogleChat',
        DisplayName: 'Google Chat',
        DriverClass: 'GoogleChat',
        UserConnectedAccountTypeID: 'type-google',
        IsActive: true,
      },
    ];

    // Fail-closed when org flag is omitted or false
    const withDefaultOff = ApplyOptInInboxChannelOrgSettings(rawTypes, {});
    expect(withDefaultOff.find((c) => c.DriverClass === 'GmailOAuth')?.IsActive).toBe(true);
    expect(withDefaultOff.find((c) => c.DriverClass === 'GoogleChat')?.IsActive).toBe(false);

    // Enabled when org flag is explicitly true
    const withOrgOn = ApplyOptInInboxChannelOrgSettings(rawTypes, { GoogleChat: true });
    expect(withOrgOn.find((c) => c.DriverClass === 'GoogleChat')?.IsActive).toBe(true);

    // Default OptInOnly=true exposes ONLY GoogleChat for Admin org toggle (never Gmail)
    const adminToggles = ResolveLinkedInboxChannelsForAccountType({
      AccountTypeId: 'type-google',
      AccountTypeCode: 'google',
      ChannelTypes: withDefaultOff,
    });
    expect(adminToggles.map((c) => c.DriverClass)).toEqual(['GoogleChat']);
  });
});
