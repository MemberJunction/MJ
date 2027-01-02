/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
  ApplyLayoutPrefsToInboxUserSettings,
  InboxUserSettingsToLayoutPrefs,
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
  TEAMS_QUICK_REACTIONS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  type InboxChannelTypeModel,
} from '@memberjunction/inbox-core';
import {
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListThreadsOperation,
  InboxListRulesOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetAgentSlotContributionsOperation,
} from '@memberjunction/core-entities';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter.js';
import { MJInboxThreadDetailController } from '@memberjunction/inbox-core/dom';

const CT_OUTLOOK_ID = '99999999-1111-4111-8111-111111111111';
const CT_GMAIL_ID = '99999999-2222-4222-8222-222222222222';
const ACCT_OUTLOOK_ID = '88888888-1111-4111-8111-111111111111';
const ACCT_GMAIL_ID = '88888888-2222-4222-8222-222222222222';
const THR_OUTLOOK_ID = '77777777-1111-4111-8111-111111111111';
const THR_GMAIL_ID = '77777777-2222-4222-8222-222222222222';
const MSG_OUTLOOK_ID = '66666666-1111-4111-8111-111111111111';
const MSG_GMAIL_ID = '66666666-2222-4222-8222-222222222222';

function makeMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-claire', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('InboxRemoteDataAdapter ReactionCapabilities hydration & DOM enforcement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates M365 Outlook Email 6-emoji restriction and Gmail unsupported capabilities end-to-end into the DOM', async () => {
    vi.spyOn(InboxListChannelsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ChannelTypesJSON: JSON.stringify([
          {
            ID: CT_OUTLOOK_ID,
            Name: 'OutlookGraph',
            DisplayName: 'Outlook',
            DriverClass: 'OutlookGraph',
            Category: 'First Party',
            AuthMode: 'OAuth Delegated',
            Icon: 'fa-solid fa-envelope',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({
              Shape: 'Mail',
              SupportsRichHtml: true,
              SupportsThreads: true,
              SupportsAttachments: true,
              SupportsReactions: true,
              ReactionCapabilities: {
                Supported: true,
                AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
                SupportsRemove: true,
                MaxPerMessagePerUser: 1,
              },
            }),
          },
          {
            ID: CT_GMAIL_ID,
            Name: 'GmailOAuth',
            DisplayName: 'Gmail',
            DriverClass: 'GmailOAuth',
            Category: 'First Party',
            AuthMode: 'OAuth Delegated',
            Icon: 'fa-solid fa-envelope',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({
              Shape: 'Mail',
              SupportsRichHtml: true,
              SupportsThreads: true,
              SupportsAttachments: true,
              SupportsReactions: false,
              ReactionCapabilities: UNSUPPORTED_REACTION_CAPABILITIES,
            }),
          },
        ]),
        AccountsJSON: JSON.stringify([
          {
            ID: ACCT_OUTLOOK_ID,
            ChannelTypeID: CT_OUTLOOK_ID,
            DisplayLabel: 'Claire Outlook',
            AddressOrHandle: 'claire@cheese-federation.org',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
          {
            ID: ACCT_GMAIL_ID,
            ChannelTypeID: CT_GMAIL_ID,
            DisplayLabel: 'Claire Gmail',
            AddressOrHandle: 'claire@more-cheese.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ]),
        ConnectedAccountsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxListChannelsOperation['Execute']>>);

    vi.spyOn(InboxListThreadsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ThreadsJSON: JSON.stringify([
          { ID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, Subject: 'Comte Aging Notes', Snippet: 'Looks great!', Status: 'Open', IsRead: true },
          { ID: THR_GMAIL_ID, AccountID: ACCT_GMAIL_ID, Subject: 'External Shipping Invoice', Snippet: 'Attached PDF', Status: 'Open', IsRead: true },
        ]),
        ThreadSummariesJSON: JSON.stringify([
          {
            ThreadID: THR_OUTLOOK_ID,
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@cheese-federation.org',
            Participants: [],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Email',
            ReactionCapabilities: {
              Supported: true,
              AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
              SupportsRemove: true,
              MaxPerMessagePerUser: 1,
            },
          },
          {
            ThreadID: THR_GMAIL_ID,
            SenderName: 'Elena Rossi',
            SenderAddress: 'elena@artisanal-dairy.example',
            Participants: [],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Email',
            ReactionCapabilities: UNSUPPORTED_REACTION_CAPABILITIES,
          },
        ]),
        TotalCount: 2,
      },
    } as Awaited<ReturnType<InboxListThreadsOperation['Execute']>>);

    vi.spyOn(InboxListRulesOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { RulesJSON: '[]' },
    } as Awaited<ReturnType<InboxListRulesOperation['Execute']>>);

    vi.spyOn(InboxGetEffectiveGovernancePolicyOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        EffectivePolicyJSON: JSON.stringify({ InternalDomains: ['cheese-federation.org'] }),
        LockedByTierJSON: '{}',
        AppliedPolicyIDsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxGetEffectiveGovernancePolicyOperation['Execute']>>);

    vi.spyOn(InboxGetAgentSlotContributionsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { ContributionsJSON: '{}' },
    } as Awaited<ReturnType<InboxGetAgentSlotContributionsOperation['Execute']>>);

    vi.spyOn(InboxGetThreadOperation.prototype, 'Execute').mockImplementation(async (input) => {
      const isOutlook = input.ThreadID === THR_OUTLOOK_ID;
      return {
        Success: true,
        Output: {
          Found: true,
          ThreadJSON: JSON.stringify({
            ID: input.ThreadID,
            AccountID: isOutlook ? ACCT_OUTLOOK_ID : ACCT_GMAIL_ID,
            Subject: isOutlook ? 'Comte Aging Notes' : 'External Shipping Invoice',
            Status: 'Open',
            IsRead: true,
          }),
          MessagesJSON: JSON.stringify([
            {
              ID: isOutlook ? MSG_OUTLOOK_ID : MSG_GMAIL_ID,
              ThreadID: input.ThreadID,
              MessageKind: 'Original',
              Direction: 'Inbound',
              SourceChannelKind: 'Email',
              SenderName: isOutlook ? 'Marco Bellini' : 'Elena Rossi',
              SenderAddress: isOutlook ? 'marco@cheese-federation.org' : 'elena@artisanal-dairy.example',
              RecipientsJSON: '[]',
              Subject: isOutlook ? 'Comte Aging Notes' : 'External Shipping Invoice',
              BodyPlainText: 'Hello from ICF!',
              ReceivedAt: '2026-12-28T16:00:00.000Z',
              IsDraft: false,
              MetadataJSON: '{}',
            },
          ]),
          LinksJSON: '[]',
          ReanchoredLinksJSON: '[]',
          TagsJSON: '[]',
          ReactionCapabilitiesJSON: JSON.stringify(
            isOutlook
              ? {
                  Supported: true,
                  AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
                  SupportsRemove: true,
                  MaxPerMessagePerUser: 1,
                }
              : UNSUPPORTED_REACTION_CAPABILITIES,
          ),
        },
      } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>;
    });

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const workspace = await adapter.LoadWorkspaceData();
    const outlookChannel = workspace.ChannelTypes.find((c: InboxChannelTypeModel) => c.DriverClass === 'OutlookGraph');
    const gmailChannel = workspace.ChannelTypes.find((c: InboxChannelTypeModel) => c.DriverClass === 'GmailOAuth');
    expect(outlookChannel?.Capabilities.ReactionCapabilities?.AllowedEmojis).toEqual([...OUTLOOK_EMAIL_ALLOWED_EMOJIS]);
    expect(gmailChannel?.Capabilities.ReactionCapabilities?.Supported).toBe(false);

    const hydratedOutlook = await adapter.HydrateThread(workspace.Threads[0]!, workspace.Accounts, ['cheese-federation.org']);
    const hydratedGmail = await adapter.HydrateThread(workspace.Threads[1]!, workspace.Accounts, ['cheese-federation.org']);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({ Thread: hydratedOutlook });
    ctrl.Mount(host);

    try {
      // M365 Outlook Email renders ONLY its exact 6 allowed emojis
      const outlookButtons = Array.from(
        host.querySelectorAll<HTMLButtonElement>(`[data-testid="inbox-msg-quick-react-${MSG_OUTLOOK_ID}"] .mj-inbox-quick-react-btn`),
      );
      expect(outlookButtons.map((b) => b.textContent)).toEqual(['👍', '❤️', '🎉', '😂', '😮', '😢']);
      expect(host.querySelector(`[data-testid="inbox-reaction-more-btn-${MSG_OUTLOOK_ID}"]`)).toBeNull();

      // Gmail thread hides the reaction control completely
      ctrl.Update({ Thread: hydratedGmail });
      expect(host.querySelector(`[data-testid="inbox-msg-quick-react-${MSG_GMAIL_ID}"]`)).toBeNull();
      expect(host.querySelector(`[data-testid="inbox-msg-reactions-${MSG_GMAIL_ID}"]`)).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('preserves rich reactor metadata and legacy count-only fallbacks through InboxRemoteDataAdapter into the reaction hover card', async () => {
    vi.spyOn(InboxGetThreadOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        Found: true,
        ThreadJSON: JSON.stringify({
          ID: THR_OUTLOOK_ID,
          AccountID: ACCT_OUTLOOK_ID,
          Subject: 'Comte Aging Notes',
          Status: 'Open',
          IsRead: true,
        }),
        MessagesJSON: JSON.stringify([
          {
            ID: MSG_OUTLOOK_ID,
            ThreadID: THR_OUTLOOK_ID,
            MessageKind: 'Original',
            Direction: 'Inbound',
            SourceChannelKind: 'Email',
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@cheese-federation.org',
            RecipientsJSON: '[]',
            Subject: 'Comte Aging Notes',
            BodyPlainText: 'Aged 18 months in Jura caves.',
            ReceivedAt: '2026-12-30T15:00:00.000Z',
            IsDraft: false,
            MetadataJSON: JSON.stringify({
              reactions: [
                {
                  Emoji: '👍',
                  ReactionType: 'like',
                  Count: 2,
                  ReactedByMe: true,
                  Users: [
                    { Name: 'Marco Bellini', Email: 'marco@cheese-federation.org', ReactedAt: '2026-12-30T15:05:00.000Z' },
                    { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', IsSelf: true, ReactedAt: '2026-12-30T15:10:00.000Z' },
                  ],
                },
                {
                  Emoji: '🎉',
                  ReactionType: 'celebrate',
                  Count: 3,
                },
              ],
            }),
          },
        ]),
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
        ReactionCapabilitiesJSON: JSON.stringify({
          Supported: true,
          AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
          SupportsRemove: true,
        }),
      },
    } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>);

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const hydrated = await adapter.HydrateThread(
      {
        ID: THR_OUTLOOK_ID,
        AccountID: ACCT_OUTLOOK_ID,
        ChannelTypeID: CT_OUTLOOK_ID,
        ChannelDisplayName: 'Outlook',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        SourceChannelKind: 'Email',
        Subject: 'Comte Aging Notes',
        Snippet: 'Aged 18 months',
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Participants: [],
        LastActivityAt: '2026-12-30T15:00:00.000Z',
        Status: 'Open',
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
      [
        {
          ID: ACCT_OUTLOOK_ID,
          ChannelTypeID: CT_OUTLOOK_ID,
          ChannelTypeName: 'OutlookGraph',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Claire Outlook',
          AddressOrHandle: 'claire@cheese-federation.org',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      ['cheese-federation.org'],
    );

    expect(hydrated.Messages[0]!.Reactions).toHaveLength(2);
    expect(hydrated.Messages[0]!.Reactions![0]!.Users[1]).toMatchObject({
      Name: 'Claire Dubois',
      Email: 'claire@cheese-federation.org',
      IsSelf: true,
      ReactedAt: '2026-12-30T15:10:00.000Z',
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({
      Thread: hydrated,
      CurrentUserAddress: 'claire@cheese-federation.org',
      ReactionHoverDelayMs: 0,
      ReactionCloseDelayMs: 0,
    });
    ctrl.Mount(host);

    try {
      const likePill = host.querySelector<HTMLButtonElement>(
        `[data-testid="inbox-reaction-pill-${MSG_OUTLOOK_ID}-like"]`,
      );
      expect(likePill).not.toBeNull();
      likePill!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

      const hovercard = host.querySelector<HTMLElement>(
        `[data-testid="inbox-reaction-hovercard-${MSG_OUTLOOK_ID}"]`,
      );
      expect(hovercard).not.toBeNull();
      const rows = Array.from(hovercard!.querySelectorAll<HTMLElement>('[data-testid="inbox-reaction-hc-row"]'));
      expect(rows[0]!.dataset['self']).toBe('true');
      expect(rows[0]!.textContent).toContain('You');
      expect(rows[1]!.textContent).toContain('Marco Bellini');

      // Legacy count-only 🎉 pill opens fallback text cleanly via the hovercard tab.
      hovercard!.querySelector<HTMLButtonElement>('[data-testid="inbox-reaction-hc-tab-celebrate"]')!.click();
      const updated = host.querySelector<HTMLElement>(`[data-testid="inbox-reaction-hovercard-${MSG_OUTLOOK_ID}"]`)!;
      expect(updated.querySelector('[data-testid="inbox-reaction-hc-fallback"]')?.textContent).toBe('3 people reacted');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('persists recently used reaction emojis through InboxUserSettings (UserInfoEngine schema) and hydrates Teams full Unicode capabilities', async () => {
    const base = ParseInboxUserSettings(null);
    const prefs = InboxUserSettingsToLayoutPrefs(base);
    expect(prefs.RecentReactionEmojis).toEqual([]);

    const updated = ApplyLayoutPrefsToInboxUserSettings(base, {
      ...prefs,
      RecentReactionEmojis: ['🎉', '🚀', '🔥'],
    });
    const serialized = SerializeInboxUserSettings(updated);
    const hydratedPrefs = InboxUserSettingsToLayoutPrefs(ParseInboxUserSettings(serialized));
    expect(hydratedPrefs.RecentReactionEmojis).toEqual(['🎉', '🚀', '🔥']);

    // Verify Teams full-Unicode capability payload preserves QuickReactions + SupportsFullUnicodeReactions through adapter
    vi.spyOn(InboxGetThreadOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        Found: true,
        ThreadJSON: JSON.stringify({
          ID: THR_OUTLOOK_ID,
          AccountID: ACCT_OUTLOOK_ID,
          Subject: 'Teams Launch Thread',
          Status: 'Open',
          IsRead: true,
        }),
        MessagesJSON: JSON.stringify([
          {
            ID: MSG_OUTLOOK_ID,
            ThreadID: THR_OUTLOOK_ID,
            MessageKind: 'Original',
            Direction: 'Inbound',
            SourceChannelKind: 'Teams',
            SenderName: 'Robert Smith',
            SenderAddress: 'robert@cheese-federation.org',
            RecipientsJSON: '[]',
            BodyPlainText: 'Release is live!',
            ReceivedAt: '2026-12-30T15:00:00.000Z',
            IsDraft: false,
            MetadataJSON: JSON.stringify({
              reactions: [{ Emoji: '🎉', ReactionType: '🎉', Count: 1, Users: [{ Name: 'Robert Smith' }], ReactedByMe: false }],
            }),
          },
        ]),
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
        ReactionCapabilitiesJSON: JSON.stringify({
          Supported: true,
          AllowedEmojis: null,
          SupportsFullUnicodeReactions: true,
          QuickReactions: TEAMS_QUICK_REACTIONS,
          SupportsRemove: true,
        }),
      },
    } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>);

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const hydrated = await adapter.HydrateThread(
      {
        ID: THR_OUTLOOK_ID,
        AccountID: ACCT_OUTLOOK_ID,
        ChannelTypeID: CT_OUTLOOK_ID,
        ChannelDisplayName: 'Teams',
        ChannelDriverClass: 'TeamsChannels',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Conversation',
        SourceChannelKind: 'Teams',
        Subject: 'Teams Launch Thread',
        Snippet: 'Release is live!',
        SenderName: 'Robert Smith',
        SenderAddress: 'robert@cheese-federation.org',
        Participants: [],
        LastActivityAt: '2026-12-30T15:00:00.000Z',
        Status: 'Open',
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
      [
        {
          ID: ACCT_OUTLOOK_ID,
          ChannelTypeID: CT_OUTLOOK_ID,
          ChannelTypeName: 'TeamsChannels',
          DriverClass: 'TeamsChannels',
          Category: 'FirstParty',
          DisplayLabel: 'Claire Teams',
          AddressOrHandle: 'claire@cheese-federation.org',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      ['cheese-federation.org'],
    );

    expect(hydrated.ReactionCapabilities).toEqual({
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      QuickReactions: [...TEAMS_QUICK_REACTIONS],
      SupportsRemove: true,
    });
  });
});
