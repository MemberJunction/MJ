import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseEntity, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  DEFAULT_UNRESTRICTED_QUICK_EMOJIS,
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  TEAMS_QUICK_REACTIONS,
  type InboxChannelType,
} from '@memberjunction/inbox-core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  ApplyMessageReactionToggle,
  BaseInboxChannelProvider,
  BuildTeamsChannelMessageProviderId,
  BuildTeamsChannelThreadProviderId,
  GmailOAuthInboxProvider,
  InboxService,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  OUTLOOK_OWNER_REACTION_EXT_PROP_ID,
  OUTLOOK_REACTIONS_SUMMARY_EXT_PROP_ID,
  OutlookGraphInboxProvider,
  ParseOutlookGraphReactions,
  ParseSlackReactions,
  ParseTeamsGraphReactions,
  ProjectReactionsForViewer,
  ReconcileSharedMailboxReactionsOnSync,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
  TeamsDelegatedChannelsInboxProvider,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxReplyAudience,
} from '../index.js';
import type { InboxRecipient } from '../crypto/inbox-crypto.js';

const USER_CLAIRE_ID = '11111111-1111-4111-8111-111111111111';
const USER_MARCO_ID = '22222222-2222-4222-8222-222222222222';
const CT_OUTLOOK_ID = '33333333-3333-4333-8333-333333333331';
const CT_GMAIL_ID = '33333333-3333-4333-8333-333333333332';
const CT_TEAMS_ID = '33333333-3333-4333-8333-333333333333';
const CT_SLACK_ID = '33333333-3333-4333-8333-333333333334';
const CT_COLLAB_ID = '33333333-3333-4333-8333-333333333335';
const ACCT_OUTLOOK_ID = '44444444-4444-4444-8444-444444444441';
const ACCT_GMAIL_ID = '44444444-4444-4444-8444-444444444442';
const ACCT_COLLAB_ID = '44444444-4444-4444-8444-444444444445';
const THR_OUTLOOK_ID = '55555555-5555-4555-8555-555555555551';
const THR_GMAIL_ID = '55555555-5555-4555-8555-555555555552';
const THR_COLLAB_ID = '55555555-5555-4555-8555-555555555555';
const MSG_OUTLOOK_ID = '66666666-6666-4666-8666-666666666661';
const MSG_GMAIL_ID = '66666666-6666-4666-8666-666666666662';
const MSG_DRAFT_ID = '66666666-6666-4666-8666-666666666663';
const MSG_COLLAB_ID = '66666666-6666-4666-8666-666666666665';
const TEST_HMAC_SECRET = 'icf-test-hmac-secret-for-reactions-unit-tests-2026';

class MinimalUnsupportedProvider extends BaseInboxChannelProvider {
  public readonly DriverClass = 'GenericImap';
  public readonly Capabilities = {
    Shape: 'Mail' as const,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message' as const, Bidirectional: true },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: false,
    PushTransport: 'PollOnly' as const,
    CachePolicy: 'EncryptedBodyCache' as const,
    MaxCacheDays: 90,
    DeletionSemantics: 'ProbeConfirmed' as const,
    ExternalAudienceAware: true,
    SupportsProviderSearch: false,
  };

  public async SyncAccount(): Promise<InboxChannelSyncResult> {
    return { SyncedThreads: 0, SyncedMessages: 0, NewMessageIDs: [] };
  }

  public ResolveReplyAudience(recipients: ReadonlyArray<InboxRecipient>): InboxReplyAudience {
    return { Recipients: [...recipients], HasExternalRecipient: false, AudienceHash: 'stub' };
  }

  public async DispatchMessage(_ctx: InboxChannelProviderContext, _input: InboxDispatchInput): Promise<InboxDispatchReceipt> {
    return { ProviderMessageID: 'imap-1', ProviderThreadID: 'imap-t1', SentAt: new Date().toISOString() };
  }
}

function makeUser(id: string, name: string, email: string): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: email,
    Type: 'User',
    UserRoles: [],
  } as unknown as UserInfo;
}

function makeChannelContext(options: {
  DriverClass: string;
  AccountID: string;
  UserConnectedAccountID?: string;
  AddressOrHandle?: string;
  AccountScope?: MJInboxAccountEntity['AccountScope'];
}): InboxChannelProviderContext {
  const user = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
  return {
    Provider: {
      EntityByName: () => undefined,
      CurrentUser: user,
    } as unknown as IMetadataProvider,
    Principal: { UserID: USER_CLAIRE_ID, ContextUser: user, IsSystem: false },
    ChannelType: {
      ID: CT_OUTLOOK_ID,
      Name: options.DriverClass,
      DriverClass: options.DriverClass,
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: options.AccountID,
      ChannelTypeID: CT_OUTLOOK_ID,
      OwnerUserID: USER_CLAIRE_ID,
      DisplayLabel: `Claire (${options.DriverClass})`,
      AddressOrHandle: options.AddressOrHandle ?? 'claire@cheese-federation.org',
      AccountScope: options.AccountScope ?? 'Personal',
      UserConnectedAccountID: options.UserConnectedAccountID ?? 'uca-icf-1',
      IsActive: true,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: TEST_HMAC_SECRET,
    InternalDomains: ['cheese-federation.org'],
  };
}

function createEntityStub<T extends Record<string, unknown>>(row: T): T & {
  GetAll: () => Record<string, unknown>;
  Save: () => Promise<boolean>;
  LatestResult?: { CompleteMessage?: string };
} {
  return Object.assign(row, {
    GetAll: () => ({ ...row }),
    Save: async () => true,
  });
}

function createInMemoryInboxProvider(tables: Record<string, Array<Record<string, unknown>>>): IMetadataProvider {
  const entitiesByName = new Map<
    string,
    { Name: string; Fields: Array<{ Name: string; MaxLength?: number }>; CheckPermissions: () => boolean }
  >();
  for (const name of Object.keys(tables)) {
    entitiesByName.set(name.toLowerCase(), {
      Name: name,
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      Fields: [],
      CheckPermissions: () => true,
    });
  }
  const runViewImpl = async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }, contextUser?: UserInfo) => {
    const key = Object.keys(tables).find((k) => k.toLowerCase() === params.EntityName.toLowerCase());
    const rows = key ? tables[key]! : [];
    const filter = (params.ExtraFilter ?? '').trim();
    const filtered = rows.filter((row) => {
      // Simulate principal-scoped RLS on Inbox Accounts, Threads, and Messages for non-system users
      const isSystem = contextUser?.Type === 'Owner';
      if (!isSystem && contextUser?.ID) {
        if (
          params.EntityName === 'MJ: Inbox Threads' ||
          params.EntityName === 'MJ: Inbox Messages' ||
          params.EntityName === 'MJ: Inbox Accounts'
        ) {
          const ownerId = row['OwnerUserID'];
          if (typeof ownerId === 'string' && ownerId.toLowerCase() !== contextUser.ID.toLowerCase()) {
            return false;
          }
        }
      }
      if (!filter) return true;
      const idMatch = /\bID\s*=\s*'([^']+)'/i.exec(filter);
      if (idMatch && String(row['ID'] ?? '').toLowerCase() !== idMatch[1]!.toLowerCase()) {
        return false;
      }
      const thrMatch = /\bThreadID\s*=\s*'([^']+)'/i.exec(filter);
      if (thrMatch && String(row['ThreadID'] ?? '').toLowerCase() !== thrMatch[1]!.toLowerCase()) {
        return false;
      }
      const acctMatch = /\bAccountID\s*=\s*'([^']+)'/i.exec(filter);
      if (acctMatch && String(row['AccountID'] ?? '').toLowerCase() !== acctMatch[1]!.toLowerCase()) {
        return false;
      }
      if (/\bIsActive\s*=\s*1\b/i.test(filter) && row['IsActive'] === false) {
        return false;
      }
      return true;
    });
    const results =
      params.ResultType === 'simple'
        ? filtered.map((r) => ({ ...r }))
        : filtered.map((r) => createEntityStub(r));
    return { Success: true, Results: results };
  };

  return {
    Entities: [...entitiesByName.values()],
    EntityByName: (name: string) => entitiesByName.get(name.trim().toLowerCase()),
    CurrentUser: makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org'),
    RunView: runViewImpl,
    RunViews: async (arr: Array<{ EntityName: string; ExtraFilter?: string; ResultType?: string }>, u?: UserInfo) =>
      Promise.all(arr.map((p) => runViewImpl(p, u))),
  } as unknown as IMetadataProvider;
}

describe('Provider-Capability-Driven Message Reactions (Server)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('BaseInboxChannelProvider & per-provider GetReactionCapabilities', () => {
    it('returns fail-closed defaults on BaseInboxChannelProvider and rejects Add/Remove/Toggle', async () => {
      const imap = new MinimalUnsupportedProvider();
      expect(imap.GetReactionCapabilities('Email')).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });

      const ctx = makeChannelContext({ DriverClass: 'GenericImap', AccountID: ACCT_GMAIL_ID });
      const addRes = await imap.AddMessageReaction(ctx, {
        ThreadProviderID: 'imap-t1',
        ProviderMessageID: 'imap-m1',
        Emoji: '👍',
      });
      expect(addRes.Success).toBe(false);
      expect(addRes.ErrorMessage).toContain('does not support message reactions');

      const removeRes = await imap.RemoveMessageReaction(ctx, {
        ThreadProviderID: 'imap-t1',
        ProviderMessageID: 'imap-m1',
        Emoji: '👍',
      });
      expect(removeRes.Success).toBe(false);

      const toggleRes = await imap.ToggleReaction(ctx, {
        ThreadProviderID: 'imap-t1',
        ProviderMessageID: 'imap-m1',
        ReactionType: '👍',
        Action: 'add',
      });
      expect(toggleRes.Success).toBe(false);
    });

    it('exposes exact capabilities per provider & channel type', () => {
      // Outlook & Shared Mailbox fail closed on Email reactions because Microsoft Graph
      // v1.0 & beta do not expose a public Mail /setReaction endpoint (both return HTTP 400).
      const outlook = new OutlookGraphInboxProvider();
      expect(outlook.GetReactionCapabilities('Email')).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });
      expect(outlook.GetReactionCapabilities('Calendar').Supported).toBe(false);

      const shared = new SharedMailboxInboxProvider();
      expect(shared.GetReactionCapabilities('Shared Mailbox')).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });

      const teams = new TeamsDelegatedChatInboxProvider();
      expect(teams.GetReactionCapabilities('Teams')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        QuickReactions: [...TEAMS_QUICK_REACTIONS],
        SupportsRemove: true,
      });
      expect(teams.GetReactionCapabilities('Email').Supported).toBe(false);

      const teamsChannels = new TeamsDelegatedChannelsInboxProvider();
      expect(teamsChannels.GetReactionCapabilities('Teams')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        QuickReactions: [...TEAMS_QUICK_REACTIONS],
        SupportsRemove: true,
      });
      expect(teamsChannels.GetReactionCapabilities('Email').Supported).toBe(false);

      const slack = new SlackInboxProvider();
      expect(slack.GetReactionCapabilities('Slack')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: ['👍', '❤️', '😂', '🎉', '👀', '🙏'],
        SupportsRemove: true,
      });
      expect(slack.GetReactionCapabilities('Email').Supported).toBe(false);

      const collab = new MJCollaborationInboxProvider();
      expect(collab.GetReactionCapabilities('Collaboration')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: [...DEFAULT_UNRESTRICTED_QUICK_EMOJIS],
        SupportsRemove: true,
      });
      expect(collab.GetReactionCapabilities('Email').Supported).toBe(false);

      const gmail = new GmailOAuthInboxProvider();
      expect(gmail.GetReactionCapabilities('Email')).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });

      const local = new LocalJsonMultiSourceInboxProvider();
      expect(local.GetReactionCapabilities('Email').Supported).toBe(false);
      expect(local.GetReactionCapabilities('Calendar').Supported).toBe(false);
      expect(local.GetReactionCapabilities('Slack')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: [...DEFAULT_UNRESTRICTED_QUICK_EMOJIS],
        SupportsRemove: true,
      });
      expect(local.GetReactionCapabilities('Teams')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        QuickReactions: [...TEAMS_QUICK_REACTIONS],
        SupportsRemove: true,
      });
    });
  });

  describe('Microsoft 365 Outlook Email reactions (fail-closed until Graph Mail API exists)', () => {
    it('fails closed on Outlook Email AddMessageReaction and RemoveMessageReaction with zero Microsoft Graph HTTP requests', async () => {
      const outlook = new OutlookGraphInboxProvider();
      const shared = new SharedMailboxInboxProvider();
      const ctx = makeChannelContext({ DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        calls.push({ url: String(input) });
        return new Response('BadRequest', { status: 400 });
      }) as typeof fetch;

      try {
        const addRes = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '👍',
          ChannelType: 'Email',
        });
        expect(addRes.Success).toBe(false);
        expect(addRes.PropagatedToSource).toBe(false);
        expect(addRes.ErrorMessage).toContain('does not support message reactions');
        expect(calls).toHaveLength(0);

        const removeRes = await outlook.RemoveMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '👍',
          ChannelType: 'Email',
        });
        expect(removeRes.Success).toBe(false);
        expect(removeRes.PropagatedToSource).toBe(false);
        expect(calls).toHaveLength(0);

        const sharedRes = await shared.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '❤️',
          ChannelType: 'Shared Mailbox',
        });
        expect(sharedRes.Success).toBe(false);
        expect(sharedRes.PropagatedToSource).toBe(false);
        expect(calls).toHaveLength(0);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('parses synced Outlook email reactions from both Graph reactions[] and singleValueExtendedProperties', () => {
      const parsed = ParseOutlookGraphReactions(
        {
          reactions: [
            {
              reactionType: 'like',
              user: { displayName: 'Marco Bellini', emailAddress: { address: 'marco@cheese-federation.org' } },
            },
            {
              reactionType: 'celebrate',
              user: { displayName: 'Claire Dubois', emailAddress: { address: 'claire@cheese-federation.org' } },
            },
          ],
          singleValueExtendedProperties: [
            {
              id: OUTLOOK_OWNER_REACTION_EXT_PROP_ID,
              value: 'heart',
            },
            {
              id: OUTLOOK_REACTIONS_SUMMARY_EXT_PROP_ID,
              value: JSON.stringify({
                ReactionsSummary: [
                  { ReactionType: 'laugh', Reactors: [{ Name: 'Elena Rossi', Email: 'elena@artisanal-dairy.example' }] },
                ],
              }),
            },
          ],
        },
        { Email: 'claire@cheese-federation.org', DisplayName: 'Claire Dubois' },
      );

      expect(parsed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ Emoji: '👍', ReactionType: 'like', Count: 1, ReactedByMe: false }),
          expect.objectContaining({ Emoji: '🎉', ReactionType: 'celebrate', Count: 1, ReactedByMe: true }),
          expect.objectContaining({ Emoji: '❤️', ReactionType: 'heart', Count: 1, ReactedByMe: true }),
          expect.objectContaining({ Emoji: '😂', ReactionType: 'laugh', Count: 1, ReactedByMe: false }),
        ]),
      );
    });
  });

  describe('Microsoft Teams & Slack provider reactions', () => {
    it('TeamsDelegatedChatInboxProvider & TeamsDelegatedChannelsInboxProvider support full Unicode emojis on chats, channel posts, AND channel replies', async () => {
      const teams = new TeamsDelegatedChatInboxProvider();
      const teamsChannels = new TeamsDelegatedChannelsInboxProvider();
      const ctx = makeChannelContext({ DriverClass: 'TeamsDelegatedChat', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string; body?: string }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : undefined });
        return new Response(null, { status: 204 });
      }) as typeof fetch;

      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: 'uca-icf-1',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      try {
        // 1. Channel root message via TeamsDelegatedChat sends literal Unicode emoji
        const channelAdd = await teams.AddMessageReaction(ctx, {
          ThreadProviderID: 'teams-chan-1',
          ProviderMessageID: '1712345678',
          Emoji: '😡',
          ChannelType: 'Teams',
          MetadataJSON: JSON.stringify({
            teamsTeamId: 'team-icf-99',
            teamsChannelId: '19:channel-cheese@thread.tacv2',
            teamsMessageId: '1712345678',
          }),
        });
        expect(channelAdd).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[0]!.url).toBe(
          'https://graph.microsoft.com/v1.0/teams/team-icf-99/channels/19%3Achannel-cheese%40thread.tacv2/messages/1712345678/setReaction',
        );
        expect(calls[0]!.body).toBe(JSON.stringify({ reactionType: '😡' }));

        // 2. Arbitrary Unicode emoji like 🔥 / 🎉 / 🚀 is accepted on Teams chats
        const chatFire = await teams.AddMessageReaction(ctx, {
          ThreadProviderID: 'teams-19:chat@thread.v2',
          ProviderMessageID: 'teams-19:chat@thread.v2-123',
          Emoji: '🔥',
          ChannelType: 'Teams',
        });
        expect(chatFire).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[1]!.url).toBe(
          'https://graph.microsoft.com/v1.0/chats/19%3Achat%40thread.v2/messages/123/setReaction',
        );
        expect(calls[1]!.body).toBe(JSON.stringify({ reactionType: '🔥' }));

        // 3. TeamsDelegatedChannelsInboxProvider sends literal Unicode emojis (NOT legacy 'like') on BOTH root posts AND threaded sub-message replies!
        const chCtx = makeChannelContext({ DriverClass: 'TeamsDelegatedChannels', AccountID: ACCT_OUTLOOK_ID });
        const threadProviderId = BuildTeamsChannelThreadProviderId('team-1', '19:chan@thread.tacv2', 'root-100');
        const rootLike = await teamsChannels.AddMessageReaction(chCtx, {
          ThreadProviderID: threadProviderId,
          ProviderMessageID: BuildTeamsChannelMessageProviderId('team-1', '19:chan@thread.tacv2', 'root-100', 'root-100'),
          Emoji: 'like',
          ChannelType: 'Teams',
        });
        expect(rootLike).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[2]!.url).toBe(
          'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Achan%40thread.tacv2/messages/root-100/setReaction',
        );
        expect(calls[2]!.body).toBe(JSON.stringify({ reactionType: '👍' }));

        const replyProviderMsgId = BuildTeamsChannelMessageProviderId('team-1', '19:chan@thread.tacv2', 'root-100', 'reply-200');
        const replyPartyAdd = await teamsChannels.AddMessageReaction(chCtx, {
          ThreadProviderID: threadProviderId,
          ProviderMessageID: replyProviderMsgId,
          Emoji: '🎉',
          ChannelType: 'Teams',
        });
        expect(replyPartyAdd).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[3]!.url).toBe(
          'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Achan%40thread.tacv2/messages/root-100/replies/reply-200/setReaction',
        );
        expect(calls[3]!.body).toBe(JSON.stringify({ reactionType: '🎉' }));

        const replyPartyRemove = await teamsChannels.RemoveMessageReaction(chCtx, {
          ThreadProviderID: threadProviderId,
          ProviderMessageID: replyProviderMsgId,
          Emoji: '🎉',
          ChannelType: 'Teams',
        });
        expect(replyPartyRemove).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[4]!.url).toBe(
          'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Achan%40thread.tacv2/messages/root-100/replies/reply-200/unsetReaction',
        );
        expect(calls[4]!.body).toBe(JSON.stringify({ reactionType: '🎉' }));

        // 4. Non-emoji ASCII strings and unknown shortcodes are rejected fail-closed BEFORE calling Graph
        const badAscii = await teams.AddMessageReaction(ctx, {
          ThreadProviderID: 'teams-19:chat@thread.v2',
          ProviderMessageID: 'teams-19:chat@thread.v2-123',
          Emoji: 'foo',
          ChannelType: 'Teams',
        });
        expect(badAscii.Success).toBe(false);
        const badShortcode = await teamsChannels.AddMessageReaction(chCtx, {
          ThreadProviderID: threadProviderId,
          ProviderMessageID: replyProviderMsgId,
          Emoji: ':shipit:',
          ChannelType: 'Teams',
        });
        expect(badShortcode.Success).toBe(false);
        expect(calls).toHaveLength(5);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('deduplicates Microsoft Graph legacy keys (like/heart/angry/celebrate) and raw Unicode emojis (👍/❤️/❤/😡/😠/🎉) into single buckets', () => {
      const members = new Map([
        ['entra-robert', { Name: 'Robert Smith', Address: 'robert@cheese-federation.org', ExternalUserID: 'entra-robert', IsExternal: false }],
        ['entra-claire', { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', ExternalUserID: 'entra-claire', IsExternal: false, IsSelf: true }],
      ]);

      const parsed = ParseTeamsGraphReactions(
        [
          { reactionType: 'like', user: { user: { id: 'entra-robert', displayName: 'Robert Smith' } } },
          { reactionType: '👍', user: { user: { id: 'entra-claire', displayName: 'Claire Dubois' } } },
          { reactionType: 'heart', user: { user: { id: 'entra-robert', displayName: 'Robert Smith' } } },
          { reactionType: '❤', user: { user: { id: 'entra-claire', displayName: 'Claire Dubois' } } },
          { reactionType: 'angry', user: { user: { id: 'entra-robert', displayName: 'Robert Smith' } } },
          { reactionType: '😠', user: { user: { id: 'entra-claire', displayName: 'Claire Dubois' } } },
          { reactionType: 'celebrate', user: { user: { id: 'entra-robert', displayName: 'Robert Smith' } } },
          { reactionType: '🎉', user: { user: { id: 'entra-claire', displayName: 'Claire Dubois' } } },
        ],
        members,
        { UserID: 'entra-claire', Email: 'claire@cheese-federation.org', DisplayName: 'Claire Dubois' },
      );

      expect(parsed).toHaveLength(4);
      expect(parsed.find((r) => r.Emoji === '👍')).toMatchObject({ ReactionType: 'like', Count: 2, ReactedByMe: true });
      expect(parsed.find((r) => r.Emoji === '❤️')).toMatchObject({ ReactionType: 'heart', Count: 2, ReactedByMe: true });
      expect(parsed.find((r) => r.Emoji === '😡')).toMatchObject({ ReactionType: 'angry', Count: 2, ReactedByMe: true });
      expect(parsed.find((r) => r.Emoji === '🎉')).toMatchObject({ ReactionType: '🎉', Count: 2, ReactedByMe: true });

      // Toggling '👍' off on a bucket stored as ReactionType 'like' updates cleanly with zero duplicates
      const afterRemoveLike = ApplyMessageReactionToggle(
        parsed,
        '👍',
        'remove',
        { UserID: 'entra-claire', Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
      );
      expect(afterRemoveLike.find((r) => r.Emoji === '👍')).toMatchObject({ Count: 1, ReactedByMe: false });
    });

    it('SlackInboxProvider calls reactions.add / reactions.remove with shortcode mapping and parses Slack reactions', async () => {
      const slack = new SlackInboxProvider();
      const ctx = makeChannelContext({ DriverClass: 'Slack', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string; body?: string }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), body: typeof init?.body === 'string' ? init.body : undefined });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'xoxp-fake-slack-token',
        ConnectedAccountID: 'uca-icf-1',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      try {
        const addRes = await slack.AddMessageReaction(ctx, {
          ThreadProviderID: 'slack-C01CHEESE',
          ProviderMessageID: 'slack-C01CHEESE-1700000123.000100',
          Emoji: '🔥',
          ChannelType: 'Slack',
        });
        expect(addRes).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[0]!.url).toBe('https://slack.com/api/reactions.add');
        expect(JSON.parse(calls[0]!.body!)).toEqual({
          channel: 'C01CHEESE',
          timestamp: '1700000123.000100',
          name: 'fire',
        });

        const removeRes = await slack.RemoveMessageReaction(ctx, {
          ThreadProviderID: 'slack-C01CHEESE',
          ProviderMessageID: 'slack-C01CHEESE-1700000123.000100',
          Emoji: '👍',
          ChannelType: 'Slack',
        });
        expect(removeRes).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[1]!.url).toBe('https://slack.com/api/reactions.remove');
        expect(JSON.parse(calls[1]!.body!)).toEqual({
          channel: 'C01CHEESE',
          timestamp: '1700000123.000100',
          name: 'thumbsup',
        });

        const parsed = ParseSlackReactions(
          [
            { name: 'tada', count: 2, users: ['U_CLAIRE', 'U_MARCO'] },
            { name: 'fire', count: 1, users: ['U_MARCO'] },
          ],
          'U_CLAIRE',
          new Map([
            ['U_CLAIRE', 'Claire Dubois'],
            ['U_MARCO', 'Marco Bellini'],
          ]),
        );
        expect(parsed).toEqual([
          {
            Emoji: '🎉',
            ReactionType: 'tada',
            Count: 2,
            Users: [
              { ID: 'U_CLAIRE', Name: 'Claire Dubois', IsSelf: true },
              { ID: 'U_MARCO', Name: 'Marco Bellini' },
            ],
            ReactedByMe: true,
          },
          {
            Emoji: '🔥',
            ReactionType: 'fire',
            Count: 1,
            Users: [{ ID: 'U_MARCO', Name: 'Marco Bellini' }],
            ReactedByMe: false,
          },
        ]);

        // Also supports rich SlackReactionUserProfile map preserving Email + IsSelf + ID fallback
        const parsedProfiles = ParseSlackReactions(
          [{ name: 'thumbsup', count: 2, users: ['U_CLAIRE', 'U_UNKNOWN'] }],
          'U_CLAIRE',
          new Map([['U_CLAIRE', { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' }]]),
        );
        expect(parsedProfiles).toEqual([
          {
            Emoji: '👍',
            ReactionType: 'thumbsup',
            Count: 2,
            Users: [
              { ID: 'U_CLAIRE', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', IsSelf: true },
              { ID: 'U_UNKNOWN', Name: 'U_UNKNOWN' },
            ],
            ReactedByMe: true,
          },
        ]);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('preserves Teams and Outlook reactor display names, emails, IsSelf, and ReactedAt timestamps', () => {
      const members = new Map([
        [
          'entra-claire',
          {
            Name: 'Claire Dubois',
            Address: 'claire@cheese-federation.org',
            ExternalUserID: 'entra-claire',
            IsExternal: false,
            IsSelf: true,
          },
        ],
        [
          'entra-marco',
          {
            Name: 'Marco Bellini',
            Address: 'marco@cheese-federation.org',
            ExternalUserID: 'entra-marco',
            IsExternal: false,
          },
        ],
      ]);

      const teamsParsed = ParseTeamsGraphReactions(
        [
          {
            reactionType: 'like',
            createdDateTime: '2026-12-30T15:10:00.000Z',
            user: { user: { id: 'entra-claire', displayName: 'Claire Dubois' } },
          },
          {
            reactionType: 'like',
            createdDateTime: '2026-12-30T15:12:00.000Z',
            user: { user: { id: 'entra-marco', displayName: 'Marco Bellini' } },
          },
        ],
        members,
        { UserID: 'entra-claire', Email: 'claire@cheese-federation.org', DisplayName: 'Claire Dubois' },
      );

      expect(teamsParsed).toEqual([
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 2,
          ReactedByMe: true,
          Users: [
            {
              ID: 'entra-claire',
              Email: 'claire@cheese-federation.org',
              Name: 'Claire Dubois',
              IsSelf: true,
              ReactedAt: '2026-12-30T15:10:00.000Z',
            },
            {
              ID: 'entra-marco',
              Email: 'marco@cheese-federation.org',
              Name: 'Marco Bellini',
              ReactedAt: '2026-12-30T15:12:00.000Z',
            },
          ],
        },
      ]);

      const outlookParsed = ParseOutlookGraphReactions(
        {
          reactions: [
            {
              reactionType: 'heart',
              createdDateTime: '2026-12-30T15:20:00.000Z',
              user: { displayName: 'Elena Rossi', emailAddress: { address: 'elena@artisanal-dairy.example' } },
            },
          ],
          singleValueExtendedProperties: [
            {
              id: OUTLOOK_REACTIONS_SUMMARY_EXT_PROP_ID,
              value: JSON.stringify({
                ReactionsSummary: [
                  {
                    ReactionType: 'celebrate',
                    Reactors: [
                      {
                        Name: 'Claire Dubois',
                        Email: 'claire@cheese-federation.org',
                        CreatedDateTime: '2026-12-30T15:25:00.000Z',
                      },
                    ],
                  },
                ],
              }),
            },
          ],
        },
        { Email: 'claire@cheese-federation.org', DisplayName: 'Claire Dubois' },
      );

      expect(outlookParsed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Emoji: '❤️',
            Users: [
              expect.objectContaining({
                Name: 'Elena Rossi',
                Email: 'elena@artisanal-dairy.example',
                ReactedAt: '2026-12-30T15:20:00.000Z',
              }),
            ],
          }),
          expect.objectContaining({
            Emoji: '🎉',
            ReactedByMe: true,
            Users: [
              expect.objectContaining({
                Name: 'Claire Dubois',
                Email: 'claire@cheese-federation.org',
                IsSelf: true,
                ReactedAt: '2026-12-30T15:25:00.000Z',
              }),
            ],
          }),
        ]),
      );

      // ProjectReactionsForViewer strips stale IsSelf from other users on Org Shared / delegated mailboxes (M1)
      // and never conflates two distinct users who share a display name (M6).
      const projectedForMarco = ProjectReactionsForViewer(
        [
          {
            Emoji: '👍',
            ReactionType: 'like',
            Count: 2,
            ReactedByMe: true,
            Users: [
              { ID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois', IsSelf: true },
              { ID: USER_MARCO_ID, Email: 'marco@cheese-federation.org', Name: 'Marco Bellini' },
            ],
          },
        ],
        { UserID: USER_MARCO_ID, Email: 'marco@cheese-federation.org', Name: 'Marco Bellini' },
        { IsOrgShared: true },
      );
      expect(projectedForMarco[0]!.ReactedByMe).toBe(true);
      expect(projectedForMarco[0]!.Users[0]!.IsSelf).toBeUndefined();
      expect(projectedForMarco[0]!.Users[1]!.IsSelf).toBe(true);

      const projectedNamesakes = ProjectReactionsForViewer(
        [
          {
            Emoji: '👍',
            ReactionType: 'like',
            Count: 2,
            ReactedByMe: true,
            Users: [
              { ID: 'u-chris-1', Email: 'chris.1@cheese-federation.org', Name: 'Chris Lee', IsSelf: true },
              { ID: 'u-chris-2', Email: 'chris.2@cheese-federation.org', Name: 'Chris Lee' },
            ],
          },
        ],
        { UserID: 'u-chris-2', Email: 'chris.2@cheese-federation.org', Name: 'Chris Lee' },
        { IsOrgShared: true },
      );
      expect(projectedNamesakes[0]!.Users[0]!.IsSelf).toBeUndefined();
      expect(projectedNamesakes[0]!.Users[1]!.IsSelf).toBe(true);
    });
  });

  describe('InboxService.ToggleMessageReaction security, fail-closed validation, and hydration', () => {
    function buildServiceAndTables() {
      const tables: Record<string, Array<Record<string, unknown>>> = {
        'MJ: Inbox Channel Types': [
          { ID: CT_OUTLOOK_ID, Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache","CachePolicy":"EncryptedBodyCache"}' },
          { ID: CT_GMAIL_ID, Name: 'GmailOAuth', DisplayName: 'Gmail', DriverClass: 'GmailOAuth', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache","CachePolicy":"EncryptedBodyCache"}' },
          { ID: CT_TEAMS_ID, Name: 'TeamsDelegatedChat', DisplayName: 'Teams', DriverClass: 'TeamsDelegatedChat', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache","CachePolicy":"EncryptedBodyCache"}' },
          { ID: CT_SLACK_ID, Name: 'Slack', DisplayName: 'Slack', DriverClass: 'Slack', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache","CachePolicy":"EncryptedBodyCache"}' },
          { ID: CT_COLLAB_ID, Name: 'MJCollaboration', DisplayName: 'MJ Collaboration', DriverClass: 'MJCollaboration', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{}' },
        ],
        'MJ: Inbox Accounts': [
          { ID: ACCT_OUTLOOK_ID, ChannelTypeID: CT_OUTLOOK_ID, OwnerUserID: USER_CLAIRE_ID, AccountScope: 'Personal', DisplayLabel: 'Claire Outlook', AddressOrHandle: 'claire@cheese-federation.org', UserConnectedAccountID: 'uca-1', IsActive: true },
          { ID: ACCT_GMAIL_ID, ChannelTypeID: CT_GMAIL_ID, OwnerUserID: USER_CLAIRE_ID, AccountScope: 'Personal', DisplayLabel: 'Claire Gmail', AddressOrHandle: 'claire@gmail.example', UserConnectedAccountID: 'uca-2', IsActive: true },
          { ID: ACCT_COLLAB_ID, ChannelTypeID: CT_COLLAB_ID, OwnerUserID: USER_CLAIRE_ID, AccountScope: 'Native Virtual', DisplayLabel: 'Claire Collab', AddressOrHandle: 'claire@cheese-federation.org', IsActive: true },
        ],
        'MJ: Inbox Threads': [
          { ID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'conv-outlook-1', Subject: 'Brie Tasting', Status: 'Open', IsRead: true },
          { ID: THR_GMAIL_ID, AccountID: ACCT_GMAIL_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'gmail-t-1', Subject: 'Vendor Quote', Status: 'Open', IsRead: true },
          { ID: THR_COLLAB_ID, AccountID: ACCT_COLLAB_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'c011ab00-0000-4000-8000-000000000002', Subject: 'Design Review', Status: 'Open', IsRead: true },
        ],
        'MJ: Inbox Messages': [
          { ID: MSG_OUTLOOK_ID, ThreadID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'AAMk-live-1', SourceChannelKind: 'Email', Direction: 'Inbound', MessageKind: 'Original', IsDraft: false, BodyPlainText: 'Ready for tasting.', MetadataJSON: '{}' },
          { ID: MSG_GMAIL_ID, ThreadID: THR_GMAIL_ID, AccountID: ACCT_GMAIL_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'gmail-m-1', SourceChannelKind: 'Email', Direction: 'Inbound', MessageKind: 'Original', IsDraft: false, BodyPlainText: 'Quote attached.', MetadataJSON: '{}' },
          { ID: MSG_DRAFT_ID, ThreadID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'draft-local-1', SourceChannelKind: 'Email', Direction: 'Outbound', MessageKind: 'Draft', IsDraft: true, BodyPlainText: 'Work in progress.', MetadataJSON: '{}' },
          { ID: MSG_COLLAB_ID, ThreadID: THR_COLLAB_ID, AccountID: ACCT_COLLAB_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'collab-m-1', SourceChannelKind: 'Collaboration', Direction: 'Inbound', MessageKind: 'Original', IsDraft: false, BodyPlainText: 'Great work team!', MetadataJSON: '{}' },
        ],
        'MJ: Conversations': [
          { ID: 'c011ab00-0000-4000-8000-000000000002', UserID: USER_CLAIRE_ID, ApplicationScope: 'Global', ApplicationID: null, Name: 'Design Review', IsArchived: false },
        ],
        'MJ: Inbox Governance Policies': [],
        'MJ: Inbox Entity Links': [],
        'MJ: Tagged Items': [],
        'MJ: Tags': [],
      };
      const provider = createInMemoryInboxProvider(tables);
      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      return { tables, provider, service };
    }

    it('rejects unauthorized cross-user reaction toggles, draft reactions, Gmail reactions, and disallowed Outlook emojis server-side', async () => {
      const { tables, provider, service } = buildServiceAndTables();
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const marco = makeUser(USER_MARCO_ID, 'Marco Bellini', 'marco@cheese-federation.org');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // 1. Unauthorized user Marco cannot react to Claire's thread
      const crossUser = await service.ToggleMessageReaction(provider, marco, {
        MessageID: MSG_OUTLOOK_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(crossUser.Success).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      // 2. Outlook Email fails closed server-side before hitting Graph (no public Mail reaction API)
      const disallowedOutlook = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_OUTLOOK_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(disallowedOutlook.Success).toBe(false);
      expect(disallowedOutlook.ErrorMessage).toContain('does not support message reactions');
      expect(fetchSpy).not.toHaveBeenCalled();

      // 3. Gmail message fails closed server-side
      const gmailRejected = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_GMAIL_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(gmailRejected.Success).toBe(false);
      expect(gmailRejected.ErrorMessage).toContain('does not support message reactions');
      expect(fetchSpy).not.toHaveBeenCalled();

      // 4. Draft message rejected
      const draftRejected = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_DRAFT_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(draftRejected.Success).toBe(false);
      expect(draftRejected.ErrorMessage).toContain('draft');

      // Ensure DB metadata was untouched by any rejected call
      expect(tables['MJ: Inbox Messages']![0]!['MetadataJSON']).toBe('{}');
    });

    it('persists unrestricted native MJ Collaboration reactions and Outlook single-reaction replacement cleanly in MetadataJSON', async () => {
      const { tables, provider, service } = buildServiceAndTables();
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');

      // Unrestricted native collaboration supports arbitrary emojis like 🧀 and multiple reactions per user
      const addCheese = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_COLLAB_ID,
        ReactionType: '🧀',
        Action: 'add',
      });
      expect(addCheese.Success).toBe(true);
      expect(addCheese.Reactions).toHaveLength(1);
      expect(addCheese.Reactions[0]).toMatchObject({ Emoji: '🧀', Count: 1, ReactedByMe: true });

      const addRocket = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_COLLAB_ID,
        ReactionType: '🚀',
        Action: 'add',
      });
      expect(addRocket.Success).toBe(true);
      expect(addRocket.Reactions).toHaveLength(2);

      const removeCheese = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_COLLAB_ID,
        ReactionType: '🧀',
        Action: 'remove',
      });
      expect(removeCheese.Success).toBe(true);
      expect(removeCheese.Reactions).toHaveLength(1);
      expect(removeCheese.Reactions[0]!.Emoji).toBe('🚀');

      // Single-reaction replacement (MaxPerMessagePerUser: 1) works cleanly in ApplyMessageReactionToggle
      const afterLike = ApplyMessageReactionToggle(
        [],
        '👍',
        'add',
        { ID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
        { MaxPerMessagePerUser: 1 },
      );
      expect(afterLike.map((r) => r.Emoji)).toEqual(['👍']);
      const afterSwitch = ApplyMessageReactionToggle(
        afterLike,
        '❤️',
        'add',
        { ID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
        { MaxPerMessagePerUser: 1 },
      );
      expect(afterSwitch.map((r) => r.Emoji)).toEqual(['❤️']);
      expect(OUTLOOK_EMAIL_ALLOWED_EMOJIS).toContain('👍');
    });

    it('hydrates accurate ReactionCapabilities in GetThread and ResolveChannelTypeReactionCapabilities', async () => {
      const { provider, service } = buildServiceAndTables();
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');

      // Avoid full entity permission check noise on mock provider
      vi.spyOn(service as unknown as { canReadEntity: () => boolean }, 'canReadEntity').mockReturnValue(true);

      const outlookThread = await service.GetThread(provider, claire, THR_OUTLOOK_ID, undefined, {
        IncludeFrontDoorContext: false,
      });
      expect(outlookThread.ReactionCapabilities).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });

      const gmailThread = await service.GetThread(provider, claire, THR_GMAIL_ID, undefined, {
        IncludeFrontDoorContext: false,
      });
      expect(gmailThread.ReactionCapabilities).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });

      const collabCaps = service.ResolveChannelTypeReactionCapabilities({
        DriverClass: 'MJCollaboration',
        Name: 'MJCollaboration',
      });
      expect(collabCaps.Default).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: [...DEFAULT_UNRESTRICTED_QUICK_EMOJIS],
        SupportsRemove: true,
      });

      const outlookChannelMap = service.ResolveChannelTypeReactionCapabilities({
        DriverClass: 'OutlookGraph',
        CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
        Name: 'OutlookGraph',
      });
      expect(outlookChannelMap.Default).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });
      expect(outlookChannelMap.ByChannel['Calendar' as InboxChannelType]?.Supported).toBe(false);
    });

    it('Round 1 adversarial regressions (fail-closed Outlook Email, H2 Org Shared viewer projection, M2 serialization, M4 mismatched identity removal, M5 Slack guards)', async () => {
      // Outlook Email fails closed before hitting Graph so HTTP 400 /setReaction never triggers
      const outlook = new OutlookGraphInboxProvider();
      const outlookCtx = makeChannelContext({ DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;

      try {
        const urls: string[] = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          urls.push(String(input));
          return new Response('{"error":{"code":"BadRequest","message":"Unknown action"}}', { status: 400 });
        }) as typeof fetch;
        const resBlocked = await outlook.AddMessageReaction(outlookCtx, {
          ThreadProviderID: 'conv-1',
          ProviderMessageID: 'AAMk-400',
          Emoji: '👍',
          ChannelType: 'Email',
        });
        expect(resBlocked.Success).toBe(false);
        expect(resBlocked.ErrorMessage).toContain('does not support message reactions');
        expect(urls).toHaveLength(0);
      } finally {
        globalThis.fetch = origFetch;
      }

      // H2: Org Shared mailbox projects ReactedByMe strictly per viewer (Marco does not see Claire's reaction as his own)
      const sharedReactions = [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 1,
          Users: [{ ID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' }],
          ReactedByMe: true,
        },
      ];
      const forMarco = ProjectReactionsForViewer(
        sharedReactions,
        { UserID: USER_MARCO_ID, Email: 'marco@cheese-federation.org', Name: 'Marco Bellini' },
        { IsOrgShared: true },
      );
      expect(forMarco[0]!.ReactedByMe).toBe(false);
      const forClaire = ProjectReactionsForViewer(
        sharedReactions,
        { UserID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
        { IsOrgShared: true },
      );
      expect(forClaire[0]!.ReactedByMe).toBe(true);

      // M4: Removing own reaction succeeds even when Entra display name differs from MJ name (via IsSelf/Email)
      const syncedPersonal = [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 1,
          Users: [{ ID: 'entra-guid-claire', Email: 'claire@cheese-federation.org', Name: 'Dubois, Claire', IsSelf: true }],
          ReactedByMe: true,
        },
      ];
      const afterRemove = ApplyMessageReactionToggle(
        syncedPersonal,
        '👍',
        'remove',
        { UserID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
        { IsOrgShared: false },
      );
      expect(afterRemove).toEqual([]);

      // M2: Overlapping concurrent toggles on the same message serialize cleanly without dropping either reaction
      const { provider, service } = buildServiceAndTables();
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const [r1, r2] = await Promise.all([
        service.ToggleMessageReaction(provider, claire, { MessageID: MSG_COLLAB_ID, ReactionType: '🧀', Action: 'add' }),
        service.ToggleMessageReaction(provider, claire, { MessageID: MSG_COLLAB_ID, ReactionType: '🚀', Action: 'add' }),
      ]);
      expect(r1.Success).toBe(true);
      expect(r2.Success).toBe(true);
      expect(r2.Reactions.map((r) => r.Emoji).sort()).toEqual(['🚀', '🧀'].sort());

      // M5: SlackInboxProvider.SyncAccount fails closed on unavailable OAuth token and DispatchMessage preserves thread_ts & rejects attachments
      const slack = new SlackInboxProvider();
      const slackCtx = makeChannelContext({ DriverClass: 'Slack', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', AccountID: ACCT_OUTLOOK_ID });
      await expect(slack.SyncAccount(slackCtx, false)).rejects.toThrow(/Delegated Slack OAuth token is unavailable/i);
      await expect(
        slack.DispatchMessage(slackCtx, {
          ThreadProviderID: 'slack-C01CHEESE::1700000123.000100',
          MessageKind: 'Reply',
          Recipients: [],
          Subject: '',
          BodyPlainText: 'With file',
          Attachments: [{ ID: 'a1', FileName: 'notes.txt', ContentType: 'text/plain', SizeBytes: 4, ContentBase64: 'dGVzdA==' }],
        }),
      ).rejects.toThrow(/attachments/i);

      // Round 2: Org Shared sync preserves Claire's reactor attribution when the same mailbox reaction is refetched
      const existingMeta = JSON.stringify({
        reactions: [
          {
            Emoji: '👍',
            ReactionType: 'like',
            Count: 1,
            Users: [{ ID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' }],
            ReactedByMe: true,
          },
        ],
      });
      const syncedExtra = {
        reactions: [
          {
            Emoji: '👍',
            ReactionType: 'like',
            Count: 1,
            Users: [{ Email: 'support@cheese-federation.org', Name: 'support@cheese-federation.org' }],
            ReactedByMe: false,
          },
        ],
      };
      const reconciled = ReconcileSharedMailboxReactionsOnSync(
        existingMeta,
        syncedExtra,
        true,
        'support@cheese-federation.org',
      ) as { reactions: Array<{ Users: Array<{ ID?: string; Name: string }> }> };
      expect(reconciled.reactions[0]!.Users).toEqual([
        { ID: USER_CLAIRE_ID, Email: 'claire@cheese-federation.org', Name: 'Claire Dubois' },
      ]);

      // M1-b: Delegate Marco toggling 👍 on Claire's shared personal thread preserves Claire's row & IsSelf,
      // does not stamp IsSelf on Marco's persisted entry, projects per-caller in the response, and removing
      // Marco's 👍 leaves Claire's 👍 intact.
      const { tables: delTables, provider: delProvider, service: delService } = buildServiceAndTables();
      const ownerClaire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const delegateMarco = makeUser(USER_MARCO_ID, 'Marco Bellini', 'marco@cheese-federation.org');
      // Owner Claire reacts first with 👍
      const claireAdd = await delService.ToggleMessageReaction(delProvider, ownerClaire, {
        MessageID: MSG_COLLAB_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(claireAdd.Success).toBe(true);

      // Grant delegate Marco shared access to Claire's thread + conversation scope
      delTables['MJ: Conversations']![0]!['UserID'] = USER_MARCO_ID;
      vi.spyOn(
        delService as unknown as {
          loadThreadWithAgentBinding: () => Promise<{
            Status: 'ok';
            Thread: Record<string, unknown>;
            IsSharedGrant: boolean;
            Account: Record<string, unknown>;
          }>;
        },
        'loadThreadWithAgentBinding',
      ).mockResolvedValue({
        Status: 'ok',
        Thread: delTables['MJ: Inbox Threads']!.find((t) => t['ID'] === THR_COLLAB_ID)!,
        IsSharedGrant: true,
        Account: delTables['MJ: Inbox Accounts']!.find((a) => a['ID'] === ACCT_COLLAB_ID)!,
      });
      vi.spyOn(
        delService as unknown as { loadAccount: () => Promise<Record<string, unknown>> },
        'loadAccount',
      ).mockResolvedValue(delTables['MJ: Inbox Accounts']!.find((a) => a['ID'] === ACCT_COLLAB_ID)!);
      const msgRow = delTables['MJ: Inbox Messages']!.find((m) => m['ID'] === MSG_COLLAB_ID)!;
      vi.spyOn(
        delService as unknown as {
          loadMessageForReactionMutation: () => Promise<Record<string, unknown>>;
        },
        'loadMessageForReactionMutation',
      ).mockImplementation(async () => createEntityStub(msgRow));
      vi.spyOn(
        delService as unknown as {
          persistMessageMetadataJsonTransform: (
            _p: IMetadataProvider,
            _u: UserInfo,
            msg: Record<string, unknown>,
            buildPatch: (liveBase: string | null | undefined) => Record<string, unknown> | null,
            sharedNonOwner: boolean,
          ) => Promise<boolean>;
        },
        'persistMessageMetadataJsonTransform',
      ).mockImplementation(async (_p, _u, msg, buildPatch, sharedNonOwner) => {
        expect(sharedNonOwner).toBe(true);
        const liveBase = typeof msgRow['MetadataJSON'] === 'string' ? msgRow['MetadataJSON'] : '{}';
        const patch = buildPatch(liveBase);
        if (!patch) return false;
        const merged = { ...(JSON.parse(liveBase) as Record<string, unknown>), ...patch };
        msgRow['MetadataJSON'] = JSON.stringify(merged);
        msg['MetadataJSON'] = msgRow['MetadataJSON'];
        return true;
      });

      const marcoAdd = await delService.ToggleMessageReaction(delProvider, delegateMarco, {
        MessageID: MSG_COLLAB_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(marcoAdd.Success).toBe(true);
      expect(marcoAdd.Reactions).toHaveLength(1);
      expect(marcoAdd.Reactions[0]!.Count).toBe(2);
      expect(marcoAdd.Reactions[0]!.ReactedByMe).toBe(true);
      // In Marco's response, Claire's IsSelf is stripped and Marco's is projected as IsSelf=true.
      const claireInMarcoRes = marcoAdd.Reactions[0]!.Users.find((u) => u.ID === USER_CLAIRE_ID);
      const marcoInMarcoRes = marcoAdd.Reactions[0]!.Users.find((u) => u.ID === USER_MARCO_ID);
      expect(claireInMarcoRes?.IsSelf).toBeUndefined();
      expect(marcoInMarcoRes?.IsSelf).toBe(true);

      // In persisted MetadataJSON, Claire's IsSelf survives while Marco's entry does NOT carry IsSelf=true.
      const persistedAfterAdd = JSON.parse(
        String(delTables['MJ: Inbox Messages']!.find((m) => m['ID'] === MSG_COLLAB_ID)!['MetadataJSON']),
      ) as { reactions: Array<{ Users: Array<{ ID?: string; IsSelf?: boolean }> }> };
      expect(persistedAfterAdd.reactions[0]!.Users.find((u) => u.ID === USER_CLAIRE_ID)?.IsSelf).toBe(true);
      expect(persistedAfterAdd.reactions[0]!.Users.find((u) => u.ID === USER_MARCO_ID)?.IsSelf).toBeUndefined();

      // When Marco removes 👍, Claire's 👍 survives untouched!
      const marcoRemove = await delService.ToggleMessageReaction(delProvider, delegateMarco, {
        MessageID: MSG_COLLAB_ID,
        ReactionType: '👍',
        Action: 'remove',
      });
      expect(marcoRemove.Success).toBe(true);
      expect(marcoRemove.Reactions).toHaveLength(1);
      expect(marcoRemove.Reactions[0]!.Count).toBe(1);
      expect(marcoRemove.Reactions[0]!.ReactedByMe).toBe(false);
      expect(marcoRemove.Reactions[0]!.Users).toHaveLength(1);
      expect(marcoRemove.Reactions[0]!.Users[0]!.ID).toBe(USER_CLAIRE_ID);
      expect(marcoRemove.Reactions[0]!.Users[0]!.IsSelf).toBeUndefined();
    });
  });
});

// Keep BaseEntity referenced only via type-safe check (avoids unused import warning if needed)
expect(typeof BaseEntity).toBe('function');
