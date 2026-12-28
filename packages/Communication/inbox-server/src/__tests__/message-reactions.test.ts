import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseEntity, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  TEAMS_ALLOWED_EMOJIS,
  type InboxChannelType,
} from '@memberjunction/inbox-core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  ApplyMessageReactionToggle,
  BaseInboxChannelProvider,
  GmailOAuthInboxProvider,
  InboxService,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  OUTLOOK_OWNER_REACTION_EXT_PROP_ID,
  OUTLOOK_REACTIONS_SUMMARY_EXT_PROP_ID,
  OutlookGraphInboxProvider,
  ParseOutlookGraphReactions,
  ParseSlackReactions,
  ProjectReactionsForViewer,
  ReconcileSharedMailboxReactionsOnSync,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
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
      const outlook = new OutlookGraphInboxProvider();
      expect(outlook.GetReactionCapabilities('Email')).toEqual({
        Supported: true,
        AllowedEmojis: [...OUTLOOK_EMAIL_ALLOWED_EMOJIS],
        SupportsRemove: true,
        MaxPerMessagePerUser: 1,
      });
      expect(outlook.GetReactionCapabilities('Calendar').Supported).toBe(false);

      const shared = new SharedMailboxInboxProvider();
      expect(shared.GetReactionCapabilities('Shared Mailbox')).toEqual({
        Supported: true,
        AllowedEmojis: [...OUTLOOK_EMAIL_ALLOWED_EMOJIS],
        SupportsRemove: true,
        MaxPerMessagePerUser: 1,
      });

      const teams = new TeamsDelegatedChatInboxProvider();
      expect(teams.GetReactionCapabilities('Teams')).toEqual({
        Supported: true,
        AllowedEmojis: [...TEAMS_ALLOWED_EMOJIS],
        SupportsRemove: true,
      });
      expect(teams.GetReactionCapabilities('Email').Supported).toBe(false);

      const slack = new SlackInboxProvider();
      expect(slack.GetReactionCapabilities('Slack')).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsRemove: true,
      });
      expect(slack.GetReactionCapabilities('Email').Supported).toBe(false);

      const collab = new MJCollaborationInboxProvider();
      expect(collab.GetReactionCapabilities('Collaboration')).toEqual({
        Supported: true,
        AllowedEmojis: null,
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
        SupportsRemove: true,
      });
      expect(local.GetReactionCapabilities('Teams')).toEqual({
        Supported: true,
        AllowedEmojis: [...TEAMS_ALLOWED_EMOJIS],
        SupportsRemove: true,
      });
    });
  });

  describe('Microsoft 365 Outlook Email reactions', () => {
    it('rejects disallowed emojis before touching Microsoft Graph and succeeds for the 6 allowed emojis', async () => {
      const outlook = new OutlookGraphInboxProvider();
      const ctx = makeChannelContext({ DriverClass: 'OutlookGraph', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;
      const calls: Array<{ url: string; body?: string; prefer?: string | null }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const hdrs = init?.headers as Record<string, string> | undefined;
        calls.push({
          url: String(input),
          body: typeof init?.body === 'string' ? init.body : undefined,
          prefer: hdrs?.['Prefer'] ?? null,
        });
        return new Response(null, { status: 204 });
      }) as typeof fetch;

      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'fake-outlook-token',
        ConnectedAccountID: 'uca-icf-1',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      try {
        // Disallowed emojis fail closed with zero Graph requests.
        const badFire = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '🔥',
          ChannelType: 'Email',
        });
        expect(badFire.Success).toBe(false);
        expect(badFire.ErrorMessage).toContain('not supported');
        expect(calls).toHaveLength(0);

        const badAngry = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '😡',
          ChannelType: 'Email',
        });
        expect(badAngry.Success).toBe(false);
        expect(calls).toHaveLength(0);

        // Allowed Outlook emoji succeeds and sends canonical Graph reactionType.
        const addRes = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '🎉',
          ChannelType: 'Email',
        });
        expect(addRes).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls).toHaveLength(1);
        expect(calls[0]!.url).toBe('https://graph.microsoft.com/v1.0/me/messages/AAMk-msg-1/setReaction');
        expect(calls[0]!.body).toBe(JSON.stringify({ reactionType: 'celebrate' }));
        expect(calls[0]!.prefer).toBe('IdType="ImmutableId"');

        // Remove allowed emoji calls unsetReaction.
        const removeRes = await outlook.RemoveMessageReaction(ctx, {
          ThreadProviderID: 'conv-icf-1',
          ProviderMessageID: 'AAMk-msg-1',
          Emoji: '🎉',
          ChannelType: 'Email',
        });
        expect(removeRes).toEqual({ Success: true, PropagatedToSource: true });
        expect(calls[1]!.url).toBe('https://graph.microsoft.com/v1.0/me/messages/AAMk-msg-1/unsetReaction');
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('handles Graph 404 (beta fallback + unsupported tenant) and 403 gracefully without crashing', async () => {
      const outlook = new OutlookGraphInboxProvider();
      const ctx = makeChannelContext({ DriverClass: 'OutlookGraph', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;

      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'fake-outlook-token',
        ConnectedAccountID: 'uca-icf-1',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      try {
        // Case 1: v1.0 returns 404, beta succeeds
        const urls1: string[] = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          urls1.push(url);
          return url.includes('/v1.0/')
            ? new Response('Not found', { status: 404 })
            : new Response(null, { status: 204 });
        }) as typeof fetch;

        const betaOk = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-1',
          ProviderMessageID: 'AAMk-beta-1',
          Emoji: '👍',
          ChannelType: 'Email',
        });
        expect(betaOk).toEqual({ Success: true, PropagatedToSource: true });
        expect(urls1).toEqual([
          'https://graph.microsoft.com/v1.0/me/messages/AAMk-beta-1/setReaction',
          'https://graph.microsoft.com/beta/me/messages/AAMk-beta-1/setReaction',
        ]);

        // Case 2: Both v1.0 and beta return 404 -> graceful non-crashing failure
        globalThis.fetch = vi.fn(async () => new Response('Not found', { status: 404 })) as typeof fetch;
        const notSupported = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-1',
          ProviderMessageID: 'AAMk-404-1',
          Emoji: '👍',
          ChannelType: 'Email',
        });
        expect(notSupported.Success).toBe(false);
        expect(notSupported.PropagatedToSource).toBe(false);
        expect(notSupported.ErrorMessage).toContain('HTTP 404');

        // Case 3: 403 Forbidden -> immediate graceful error (no beta retry)
        const urls3: string[] = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          urls3.push(String(input));
          return new Response('Forbidden', { status: 403 });
        }) as typeof fetch;
        const forbidden = await outlook.AddMessageReaction(ctx, {
          ThreadProviderID: 'conv-1',
          ProviderMessageID: 'AAMk-403-1',
          Emoji: '❤️',
          ChannelType: 'Email',
        });
        expect(forbidden.Success).toBe(false);
        expect(forbidden.ErrorMessage).toContain('HTTP 403');
        expect(urls3).toHaveLength(1);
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
    it('TeamsDelegatedChatInboxProvider supports both chat and team channel reaction endpoints and rejects disallowed emojis', async () => {
      const teams = new TeamsDelegatedChatInboxProvider();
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
        // Channel message uses /teams/{teamId}/channels/{channelId}/messages/{messageId}/setReaction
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

        // Disallowed emoji fails closed before calling fetch
        const bad = await teams.AddMessageReaction(ctx, {
          ThreadProviderID: 'teams-19:chat@thread.v2',
          ProviderMessageID: 'teams-19:chat@thread.v2-123',
          Emoji: '🔥',
          ChannelType: 'Teams',
        });
        expect(bad.Success).toBe(false);
        expect(calls).toHaveLength(1);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('SlackInboxProvider calls reactions.add / reactions.remove with shortcode mapping and parses Slack reactions', async () => {
      const slack = new SlackInboxProvider();
      const ctx = makeChannelContext({ DriverClass: 'Slack', AccountID: ACCT_OUTLOOK_ID });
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
              { ID: 'U_CLAIRE', Name: 'Claire Dubois' },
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
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('InboxService.ToggleMessageReaction security, fail-closed validation, and hydration', () => {
    function buildServiceAndTables() {
      const tables: Record<string, Array<Record<string, unknown>>> = {
        'MJ: Inbox Channel Types': [
          { ID: CT_OUTLOOK_ID, Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{}' },
          { ID: CT_GMAIL_ID, Name: 'GmailOAuth', DisplayName: 'Gmail', DriverClass: 'GmailOAuth', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{}' },
          { ID: CT_TEAMS_ID, Name: 'TeamsDelegatedChat', DisplayName: 'Teams', DriverClass: 'TeamsDelegatedChat', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{}' },
          { ID: CT_SLACK_ID, Name: 'Slack', DisplayName: 'Slack', DriverClass: 'Slack', Category: 'First Party', IsActive: true, CapabilitiesJSON: '{}' },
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
          { ID: THR_COLLAB_ID, AccountID: ACCT_COLLAB_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'collab-1', Subject: 'Design Review', Status: 'Open', IsRead: true },
        ],
        'MJ: Inbox Messages': [
          { ID: MSG_OUTLOOK_ID, ThreadID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'AAMk-live-1', SourceChannelKind: 'Email', Direction: 'Inbound', MessageKind: 'Original', IsDraft: false, BodyPlainText: 'Ready for tasting.', MetadataJSON: '{}' },
          { ID: MSG_GMAIL_ID, ThreadID: THR_GMAIL_ID, AccountID: ACCT_GMAIL_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'gmail-m-1', SourceChannelKind: 'Email', Direction: 'Inbound', MessageKind: 'Original', IsDraft: false, BodyPlainText: 'Quote attached.', MetadataJSON: '{}' },
          { ID: MSG_DRAFT_ID, ThreadID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'draft-local-1', SourceChannelKind: 'Email', Direction: 'Outbound', MessageKind: 'Draft', IsDraft: true, BodyPlainText: 'Work in progress.', MetadataJSON: '{}' },
          { ID: MSG_COLLAB_ID, ThreadID: THR_COLLAB_ID, AccountID: ACCT_COLLAB_ID, OwnerUserID: USER_CLAIRE_ID, ProviderMessageID: 'collab-m-1', SourceChannelKind: 'Collaboration', Direction: 'Inbound', MessageKind: 'Original', IsDraft: false, BodyPlainText: 'Great work team!', MetadataJSON: '{}' },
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

      // 2. Disallowed emoji on Outlook Email rejected server-side before hitting Graph
      const disallowedOutlook = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_OUTLOOK_ID,
        ReactionType: '🔥',
        Action: 'add',
      });
      expect(disallowedOutlook.Success).toBe(false);
      expect(disallowedOutlook.ErrorMessage).toContain('not supported');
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

      // Outlook Email enforces MaxPerMessagePerUser: 1 replacement when provider accepts the toggle
      vi.spyOn(OutlookGraphInboxProvider.prototype, 'AddMessageReaction').mockResolvedValue({
        Success: true,
        PropagatedToSource: true,
      });
      vi.spyOn(OutlookGraphInboxProvider.prototype, 'RemoveMessageReaction').mockResolvedValue({
        Success: true,
        PropagatedToSource: true,
      });

      const addLike = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_OUTLOOK_ID,
        ReactionType: '👍',
        Action: 'add',
      });
      expect(addLike.Success).toBe(true);
      expect(addLike.Reactions.map((r) => r.Emoji)).toEqual(['👍']);

      const switchToHeart = await service.ToggleMessageReaction(provider, claire, {
        MessageID: MSG_OUTLOOK_ID,
        ReactionType: '❤️',
        Action: 'add',
      });
      expect(switchToHeart.Success).toBe(true);
      expect(switchToHeart.Reactions.map((r) => r.Emoji)).toEqual(['❤️']);

      const storedMeta = JSON.parse(String(tables['MJ: Inbox Messages']![0]!['MetadataJSON'])) as {
        reactions?: Array<{ Emoji: string }>;
      };
      expect(storedMeta.reactions?.map((r) => r.Emoji)).toEqual(['❤️']);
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
        Supported: true,
        AllowedEmojis: [...OUTLOOK_EMAIL_ALLOWED_EMOJIS],
        SupportsRemove: true,
        MaxPerMessagePerUser: 1,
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
        SupportsRemove: true,
      });

      const outlookChannelMap = service.ResolveChannelTypeReactionCapabilities({
        DriverClass: 'OutlookGraph',
        Name: 'OutlookGraph',
      });
      expect(outlookChannelMap.Default.AllowedEmojis).toEqual([...OUTLOOK_EMAIL_ALLOWED_EMOJIS]);
      expect(outlookChannelMap.ByChannel['Calendar' as InboxChannelType]?.Supported).toBe(false);
    });

    it('Round 1 adversarial regressions (H1 400 fallback, H2 Org Shared viewer projection, M2 serialization, M4 mismatched identity removal, M5 Slack guards)', async () => {
      // H1: Graph HTTP 400 on v1.0 falls back to beta and handles unsupported cleanly without raw OData error
      const outlook = new OutlookGraphInboxProvider();
      const outlookCtx = makeChannelContext({ DriverClass: 'OutlookGraph', AccountID: ACCT_OUTLOOK_ID });
      const origFetch = globalThis.fetch;
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'fake-token',
        ConnectedAccountID: 'uca-icf-1',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      try {
        const urls: string[] = [];
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          urls.push(String(input));
          return new Response('{"error":{"code":"BadRequest","message":"Unknown action"}}', { status: 400 });
        }) as typeof fetch;
        const res400 = await outlook.AddMessageReaction(outlookCtx, {
          ThreadProviderID: 'conv-1',
          ProviderMessageID: 'AAMk-400',
          Emoji: '👍',
          ChannelType: 'Email',
        });
        expect(res400.Success).toBe(false);
        expect(res400.ErrorMessage).toContain('HTTP 400');
        expect(res400.ErrorMessage).not.toContain('Unknown action');
        expect(urls).toHaveLength(2);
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

      // M5: SlackInboxProvider.SyncAccount fails loudly and DispatchMessage preserves thread_ts & rejects attachments
      const slack = new SlackInboxProvider();
      const slackCtx = makeChannelContext({ DriverClass: 'Slack', AccountID: ACCT_OUTLOOK_ID });
      await expect(slack.SyncAccount(slackCtx, false)).rejects.toThrow(/not yet implemented/i);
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
    });
  });
});

// Keep BaseEntity referenced only via type-safe check (avoids unused import warning if needed)
expect(typeof BaseEntity).toBe('function');
