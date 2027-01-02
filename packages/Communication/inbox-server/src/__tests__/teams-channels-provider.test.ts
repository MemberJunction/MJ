import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  AssertTrustedTeamsGraphLink,
  BuildTeamsChannelAudienceAddress,
  BuildTeamsChannelCompositeId,
  BuildTeamsChannelMessageProviderId,
  BuildTeamsChannelThreadProviderId,
  ClearTeamsChannelsDiscoveryCache,
  InspectEntraJwtMissingScopes,
  IsSafeTeamsChannelSegment,
  ParseTeamsChannelCompositeId,
  ParseTeamsChannelMessageProviderId,
  ParseTeamsChannelThreadProviderId,
  REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE,
  ResolveTeamsChannelMessageReadState,
  TeamsDelegatedChannelsInboxProvider,
} from '../registries/teams-channels-provider.js';
import { UpsertSyncedMessage } from '../registries/base-channel-provider.js';
import {
  AllowInMemoryAccountSyncLeaseForTestProvider,
  InboxAudienceMismatchError,
  type InboxChannelProviderContext,
} from '../index.js';
import { InboxService } from '../engine/inbox-service.js';

const USER_A_ID = '11111111-1111-4111-8111-111111111111';
const ACCT_CHANNELS_ID = '22222222-2222-4222-8222-222222222221';
const UCA_M365_ID = '33333333-3333-4333-8333-333333333331';
const CH_TYPE_ID = '89522004-0FD8-4189-AF52-1467BB84DC69';

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function makeUser(id = USER_A_ID, email = 'alice@contoso.com'): UserInfo {
  return { ID: id, Name: 'Alice', Email: email, IsActive: true, UserRoles: [] } as unknown as UserInfo;
}

function makeInMemoryProvider() {
  const threads: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];

  const provider = {
    ProviderType: 'InMemory',
    EntityByName: () => undefined,
    RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: Inbox Threads') {
        const filter = params.ExtraFilter ?? '';
        const matched = threads.filter((t) => {
          const ptid = String(t['ProviderThreadID'] ?? '');
          return !filter.includes('ProviderThreadID =') || filter.includes(`'${ptid}'`);
        });
        return { Success: true, Results: matched };
      }
      if (params.EntityName === 'MJ: Inbox Messages') {
        const filter = params.ExtraFilter ?? '';
        const likeMatch = /ProviderMessageID LIKE '([^']+)'/i.exec(filter);
        const likePrefix = likeMatch ? likeMatch[1].replace(/%$/, '') : null;
        const threadMatch = /ThreadID = '([^']+)'/i.exec(filter);
        const threadIdFilter = threadMatch ? threadMatch[1] : null;
        const matched = messages.filter((m) => {
          const pmid = String(m['ProviderMessageID'] ?? '');
          if (likePrefix !== null && !pmid.startsWith(likePrefix)) {
            return false;
          }
          if (filter.includes('ProviderMessageID =') && !filter.includes(`'${pmid}'`)) {
            return false;
          }
          if (threadIdFilter !== null && String(m['ThreadID'] ?? '') !== threadIdFilter) {
            return false;
          }
          return true;
        });
        return { Success: true, Results: matched };
      }
      return { Success: true, Results: [] };
    }),
    GetEntityObject: vi.fn(async (entityName: string) => {
      const record: Record<string, unknown> = {
        ID: `rec-${Math.random().toString(36).slice(2, 10)}`,
        Save: vi.fn(async () => {
          if (entityName === 'MJ: Inbox Threads') {
            if (!threads.includes(record)) threads.push(record);
          } else if (entityName === 'MJ: Inbox Messages') {
            if (!messages.includes(record)) messages.push(record);
          }
          return true;
        }),
        GetAll: () => ({ ...record }),
      };
      return record;
    }),
  } as unknown as IMetadataProvider;

  return { provider, threads, messages };
}

function makeContext(
  provider: IMetadataProvider,
  syncPolicyJson: string | null = null,
  syncCursorJson: string | null = null,
): InboxChannelProviderContext {
  const user = makeUser();
  return {
    Provider: provider,
    Principal: { UserID: user.ID, ContextUser: user, RoleIDs: [] },
    ChannelType: {
      ID: CH_TYPE_ID,
      Name: 'TeamsDelegatedChannels',
      DisplayName: 'Teams Channels',
      DriverClass: 'TeamsDelegatedChannels',
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: ACCT_CHANNELS_ID,
      ChannelTypeID: CH_TYPE_ID,
      OwnerUserID: user.ID,
      UserConnectedAccountID: UCA_M365_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Alice — Teams Channels',
      AddressOrHandle: 'alice@contoso.com',
      SyncPolicyJSON: syncPolicyJson,
      SyncCursorJSON: syncCursorJson,
      HealthStatus: 'Healthy',
      IsActive: true,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: 'test-hmac-secret-32-bytes-minimum!!',
    InternalDomains: ['contoso.com'],
    MaxSyncLookbackDays: 30,
  };
}

describe('TeamsDelegatedChannelsInboxProvider', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    ClearTeamsChannelsDiscoveryCache();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  describe('Composite ID & 2-level thread ID helpers', () => {
    it('builds and parses safe composite and 2-level thread/message IDs and rejects traversal', () => {
      const comp = BuildTeamsChannelCompositeId('team-1', '19:abc@thread.tacv2');
      expect(comp).toBe('team-1::19:abc@thread.tacv2');
      expect(ParseTeamsChannelCompositeId(comp)).toEqual({
        TeamID: 'team-1',
        ChannelID: '19:abc@thread.tacv2',
      });

      const threadId = BuildTeamsChannelThreadProviderId('team-1', '19:abc@thread.tacv2', '1700001');
      expect(ParseTeamsChannelThreadProviderId(threadId)).toEqual({
        TeamID: 'team-1',
        ChannelID: '19:abc@thread.tacv2',
        RootMessageID: '1700001',
      });

      const msgId = BuildTeamsChannelMessageProviderId('team-1', '19:abc@thread.tacv2', '1700001', '1700002');
      expect(ParseTeamsChannelMessageProviderId(msgId)).toEqual({
        TeamID: 'team-1',
        ChannelID: '19:abc@thread.tacv2',
        RootMessageID: '1700001',
        MessageID: '1700002',
      });

      expect(IsSafeTeamsChannelSegment('../evil')).toBe(false);
      expect(IsSafeTeamsChannelSegment('a/b')).toBe(false);
      expect(ParseTeamsChannelCompositeId('../evil::19:ok@thread.tacv2')).toBeNull();
    });

    it('detects missing scopes in Entra JWT scp claims and ignores opaque tokens', () => {
      const missingJwt = makeFakeJwt({ scp: 'User.Read Chat.Read Mail.ReadWrite' });
      expect(InspectEntraJwtMissingScopes(missingJwt, ['Team.ReadBasic.All', 'ChannelMessage.Read.All'])).toEqual([
        'Team.ReadBasic.All',
        'ChannelMessage.Read.All',
      ]);

      const fullJwt = makeFakeJwt({
        scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All',
      });
      expect(InspectEntraJwtMissingScopes(fullJwt, ['Team.ReadBasic.All', 'ChannelMessage.Read.All'])).toEqual([]);
      expect(InspectEntraJwtMissingScopes('opaque-non-jwt-token', ['Team.ReadBasic.All'])).toEqual([]);

      // Broader Graph scope Group.Read.All satisfies ChannelMessage.Read.All / Team / Channel reads (Opus M5)
      const broadJwt = makeFakeJwt({ scp: 'User.Read Group.Read.All' });
      expect(
        InspectEntraJwtMissingScopes(broadJwt, [
          'Team.ReadBasic.All',
          'Channel.ReadBasic.All',
          'ChannelMessage.Read.All',
        ]),
      ).toEqual([]);

      // Explicit ports on Graph continuation URLs must be rejected (Opus L10)
      expect(AssertTrustedTeamsGraphLink('https://graph.microsoft.com/v1.0/teams/t1/channels')).toBeTruthy();
      expect(AssertTrustedTeamsGraphLink('https://graph.microsoft.com:443/v1.0/teams/t1/channels')).toBeNull();
      expect(AssertTrustedTeamsGraphLink('https://graph.microsoft.com:8443/v1.0/teams/t1/channels')).toBeNull();
    });
  });

  describe('ListDiscoverableChannels & graceful OAuth scope degradation', () => {
    it('discovers joined Teams and channels grouped by team', async () => {
      const token = makeFakeJwt({
        oid: 'user-oid-alice',
        scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1.0/me/joinedTeams')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: 'team-eng', displayName: 'Engineering' },
                { id: 'team-ops', displayName: 'Operations', isArchived: true },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/v1.0/teams/team-eng/channels')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: '19:gen@thread.tacv2', displayName: 'General', membershipType: 'standard' },
                { id: '19:priv@thread.tacv2', displayName: 'Incident Room', membershipType: 'private' },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const res = await driver.ListDiscoverableChannels(makeContext(provider));

      expect(res.AdminConsentRequired).toBeUndefined();
      expect(res.Channels).toHaveLength(2);
      expect(res.Channels.map((c) => c.ID)).toEqual([
        'team-eng::19:gen@thread.tacv2',
        'team-eng::19:priv@thread.tacv2',
      ]);
      expect(res.Channels[0]!.GroupName).toBe('Engineering');
      expect(res.Channels[1]!.IsPrivate).toBe(true);
    });

    it('gracefully returns AdminConsentRequired on HTTP 403 without throwing Reauth Required', async () => {
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: 'opaque-token-without-channel-consent',
        ExternalEmail: 'alice@contoso.com',
      } as never);

      globalThis.fetch = vi.fn(async () => new Response('Authorization_RequestDenied', { status: 403 })) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const res = await driver.ListDiscoverableChannels(makeContext(provider));

      expect(res.AdminConsentRequired).toBe(true);
      expect(res.MissingScopes).toContain('Team.ReadBasic.All');
      expect(res.Channels).toEqual([]);
      expect(res.WarningMessage).toContain('Admin Consent');
    });
  });

  describe('SyncAccount: ChannelSubscriptionConfig + 2-level delta sync + FilterMode', () => {
    it('makes zero Graph calls when Mode is none', async () => {
      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as unknown as typeof fetch;
      const { provider } = makeInMemoryProvider();
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'none',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      const res = await driver.SyncAccount(makeContext(provider, policy), false);
      expect(res.SyncedThreads).toBe(0);
      expect(res.SyncedMessages).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('applies all_except_suppressed, syncs delta root + replies into 2-level threads, and stores deltaLink', async () => {
      const token = makeFakeJwt({
        oid: 'user-oid-alice',
        scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const nowIso = new Date().toISOString();
      const fetchedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url.endsWith('/v1.0/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: 'team-1', displayName: 'Product' }] }), { status: 200 });
        }
        if (url.endsWith('/v1.0/teams/team-1/channels')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: '19:allowed@thread.tacv2', displayName: 'General', membershipType: 'standard' },
                { id: '19:suppressed@thread.tacv2', displayName: 'Noisy Bot', membershipType: 'standard' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/v1.0/me?$select=')) {
          return new Response(
            JSON.stringify({ id: 'user-oid-alice', displayName: 'Alice', mail: 'alice@contoso.com' }),
            { status: 200 },
          );
        }
        if (url.includes('/channels/19%3Aallowed%40thread.tacv2/messages/delta')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'root-100',
                  createdDateTime: nowIso,
                  subject: 'Launch Checklist',
                  body: { contentType: 'html', content: '<p>Ready for launch?</p>' },
                  from: { user: { id: 'user-oid-bob', displayName: 'Bob' } },
                },
              ],
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Aallowed%40thread.tacv2/messages/delta?$deltatoken=tok-1',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/channels/19%3Aallowed%40thread.tacv2/messages/root-100/replies')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'reply-101',
                  replyToId: 'root-100',
                  createdDateTime: nowIso,
                  body: { contentType: 'html', content: '<p>Yes, shipping today!</p>' },
                  from: { user: { id: 'user-oid-alice', displayName: 'Alice' } },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/channels/19%3Aallowed%40thread.tacv2/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'user-oid-alice', displayName: 'Alice', email: 'alice@contoso.com' },
                { userId: 'user-oid-bob', displayName: 'Bob', email: 'bob@contoso.com' },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider, threads, messages } = makeInMemoryProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: ['team-1::19:suppressed@thread.tacv2'],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const res = await driver.SyncAccount(makeContext(provider, policy), false);

      expect(res.SyncedThreads).toBe(1);
      expect(res.SyncedMessages).toBe(2);
      expect(fetchedUrls.some((u) => u.includes('suppressed'))).toBe(false);
      expect(threads).toHaveLength(1);
      expect(threads[0]!['ProviderThreadID']).toBe('teams-channel-team-1::19:allowed@thread.tacv2::root-100');
      // Newly synced channel posts keep Subject clean (no trailing `(Team / #Channel)`) and store structured container metadata
      expect(threads[0]!['Subject']).toBe('Launch Checklist');
      const rootMeta = JSON.parse(String(messages[0]!['MetadataJSON'] ?? '{}')) as Record<string, unknown>;
      expect(rootMeta['containerName']).toBe('Product');
      expect(rootMeta['subContainerName']).toBe('General');
      expect(messages.map((m) => m['ProviderMessageID'])).toEqual([
        'teams-channel-team-1::19:allowed@thread.tacv2::root-100::root-100',
        'teams-channel-team-1::19:allowed@thread.tacv2::root-100::reply-101',
      ]);
      const parsedCursor = JSON.parse(res.NextCursorJSON!) as { channelDeltaLinks: Record<string, string> };
      expect(parsedCursor.channelDeltaLinks['team-1::19:allowed@thread.tacv2']).toContain('$deltatoken=tok-1');
    });

    it('filters out non-mentioned/non-participating threads under FilterMode=mentions_and_participating', async () => {
      const token = makeFakeJwt({
        oid: 'user-oid-alice',
        scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const nowIso = new Date().toISOString();
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1.0/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: 'team-1', displayName: 'Product' }] }), { status: 200 });
        }
        if (url.endsWith('/v1.0/teams/team-1/channels')) {
          return new Response(
            JSON.stringify({ value: [{ id: '19:gen@thread.tacv2', displayName: 'General', membershipType: 'standard' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/v1.0/me?$select=')) {
          return new Response(
            JSON.stringify({ id: 'user-oid-alice', displayName: 'Alice', mail: 'alice@contoso.com' }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/delta')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'root-unmentioned',
                  createdDateTime: nowIso,
                  body: { contentType: 'text', content: 'Random chatter' },
                  from: { user: { id: 'user-oid-bob', displayName: 'Bob' } },
                },
                {
                  id: 'root-mentioned',
                  createdDateTime: nowIso,
                  body: { contentType: 'text', content: 'Hey @Alice can you review?' },
                  from: { user: { id: 'user-oid-bob', displayName: 'Bob' } },
                  mentions: [{ mentioned: { user: { id: 'user-oid-alice', displayName: 'Alice' } } }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/replies')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'user-oid-alice', displayName: 'Alice', email: 'alice@contoso.com' },
                { userId: 'user-oid-bob', displayName: 'Bob', email: 'bob@contoso.com' },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider, threads } = makeInMemoryProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'selected_only',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: ['team-1::19:gen@thread.tacv2'],
          FilterMode: 'mentions_and_participating',
        },
      });
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const res = await driver.SyncAccount(makeContext(provider, policy), false);

      expect(res.SyncedThreads).toBe(1);
      expect(threads[0]!['ProviderThreadID']).toBe('teams-channel-team-1::19:gen@thread.tacv2::root-mentioned');
    });

    it('preserves lookback floor across multi-page nextLink backfill (Opus H1) and polls replies on older tracked roots (Opus H3)', async () => {
      const token = makeFakeJwt({
        oid: 'user-oid-alice',
        scp: 'User.Read Group.Read.All',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const twoDaysAgoIso = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
      const oneHourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const nowIso = new Date().toISOString();
      const channelKey = 'team-1::19:gen@thread.tacv2';

      // Sweep 1: resume an in-progress multi-page backfill whose syncedAt was stamped AFTER the older message
      const priorCursorWithNextLink = JSON.stringify({
        syncedAt: nowIso,
        channelNextLinks: {
          [channelKey]: 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Agen%40thread.tacv2/messages/delta?$skiptoken=page-2',
        },
        channelBackfillFloorMs: {
          [channelKey]: Date.now() - 10 * 24 * 60 * 60 * 1000,
        },
      });

      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1.0/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: 'team-1', displayName: 'Product' }] }), { status: 200 });
        }
        if (url.endsWith('/v1.0/teams/team-1/channels')) {
          return new Response(
            JSON.stringify({ value: [{ id: '19:gen@thread.tacv2', displayName: 'General', membershipType: 'standard' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/v1.0/me?$select=')) {
          return new Response(JSON.stringify({ id: 'user-oid-alice', displayName: 'Alice', mail: 'alice@contoso.com' }), { status: 200 });
        }
        if (url.includes('$skiptoken=page-2')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'root-old-backfill',
                  createdDateTime: twoDaysAgoIso,
                  body: { contentType: 'text', content: 'Older message from backfill page 2' },
                  from: { user: { id: 'user-oid-bob', displayName: 'Bob' } },
                },
              ],
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Agen%40thread.tacv2/messages/delta?$deltatoken=done-1',
            }),
            { status: 200 },
          );
        }
        if (url.includes('$deltatoken=done-1')) {
          // Sweep 2: delta returns no root updates, but a new reply was added to root-old-backfill!
          return new Response(
            JSON.stringify({
              value: [],
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Agen%40thread.tacv2/messages/delta?$deltatoken=done-2',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/root-old-backfill/replies')) {
          // On sweep 2 (after deltaLink exists), return a brand-new reply
          const replies = url.includes('replies') && sweep === 2
            ? [
                {
                  id: 'reply-late-999',
                  replyToId: 'root-old-backfill',
                  createdDateTime: oneHourAgoIso,
                  body: { contentType: 'text', content: 'Late reply on older thread!' },
                  from: { user: { id: 'user-oid-bob', displayName: 'Bob' } },
                },
              ]
            : [];
          return new Response(JSON.stringify({ value: replies }), { status: 200 });
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'user-oid-alice', displayName: 'Alice', email: 'alice@contoso.com' },
                { userId: 'user-oid-bob', displayName: 'Bob', email: 'bob@contoso.com' },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider, messages } = makeInMemoryProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      const driver = new TeamsDelegatedChannelsInboxProvider();

      let sweep = 1;
      const res1 = await driver.SyncAccount(makeContext(provider, policy, priorCursorWithNextLink), false);
      expect(res1.SyncedMessages).toBe(1);
      expect(messages.some((m) => m['ProviderMessageID'] === 'teams-channel-team-1::19:gen@thread.tacv2::root-old-backfill::root-old-backfill')).toBe(true);

      // Sweep 2 uses res1.NextCursorJSON (which tracks root-old-backfill in channelActiveRoots)
      sweep = 2;
      const res2 = await driver.SyncAccount(makeContext(provider, policy, res1.NextCursorJSON ?? null), false);
      expect(res2.SyncedMessages).toBe(1);
      expect(messages.some((m) => m['ProviderMessageID'] === 'teams-channel-team-1::19:gen@thread.tacv2::root-old-backfill::reply-late-999')).toBe(true);
    });

    it('isolates per-channel 429 throttling, preserves prior cursors (M1/M2), and fails closed when member roster fails (M4)', async () => {
      const token = makeFakeJwt({
        oid: 'user-oid-alice',
        scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const nowIso = new Date().toISOString();
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1.0/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: 'team-1', displayName: 'Product' }] }), { status: 200 });
        }
        if (url.endsWith('/v1.0/teams/team-1/channels')) {
          return new Response(
            JSON.stringify({
              value: [
                { id: '19:alpha@thread.tacv2', displayName: 'Alpha', membershipType: 'standard' },
                { id: '19:beta@thread.tacv2', displayName: 'Beta', membershipType: 'standard' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/v1.0/me?$select=')) {
          return new Response(JSON.stringify({ id: 'user-oid-alice', displayName: 'Alice', mail: 'alice@contoso.com' }), { status: 200 });
        }
        if (url.includes('alpha') && url.includes('/messages/delta')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'root-a1',
                  createdDateTime: nowIso,
                  body: { contentType: 'text', content: 'Hello from Alpha' },
                  from: { user: { id: 'user-oid-bob', displayName: 'Bob' } },
                },
              ],
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Aalpha%40thread.tacv2/messages/delta?$deltatoken=alpha-1',
            }),
            { status: 200 },
          );
        }
        if (url.includes('alpha') && url.includes('/members')) {
          // Roster fails (403 missing ChannelMember.Read.All) -> fail-closed
          return new Response('Forbidden', { status: 403 });
        }
        if (url.includes('alpha') && url.includes('/replies')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (url.includes('beta') && url.includes('/messages/delta')) {
          return new Response('TooManyRequests', { status: 429, headers: { 'retry-after': '15' } });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      // Carry an existing cursor for a channel temporarily absent from discovery (M1)
      const priorCursor = JSON.stringify({
        channelDeltaLinks: {
          'team-absent::19:old@thread.tacv2': 'https://graph.microsoft.com/v1.0/teams/team-absent/channels/19%3Aold%40thread.tacv2/messages/delta?$deltatoken=keep-me',
        },
      });

      const driver = new TeamsDelegatedChannelsInboxProvider();
      const res = await driver.SyncAccount(makeContext(provider, policy, priorCursor), false);

      expect(res.SyncedMessages).toBe(1);
      expect(res.ErrorHealthStatus).toBe('Throttled');
      expect(res.RetryAfterSeconds).toBe(15);
      const cursor = JSON.parse(res.NextCursorJSON!) as {
        channelDeltaLinks: Record<string, string>;
        nextChannelStartIndex?: number;
      };
      // Alpha's new deltaLink AND absent channel's old deltaLink are both preserved
      expect(cursor.channelDeltaLinks['team-1::19:alpha@thread.tacv2']).toContain('$deltatoken=alpha-1');
      expect(cursor.channelDeltaLinks['team-absent::19:old@thread.tacv2']).toContain('$deltatoken=keep-me');
      expect(cursor.nextChannelStartIndex).toBe(1);
    });

    it('rotates through all tracked active roots beyond the top 10 across consecutive sweeps (Opus N2)', async () => {
      const token = makeFakeJwt({
        oid: 'user-oid-alice',
        scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const channelKey = 'team-1::19:gen@thread.tacv2';
      const nowIso = new Date().toISOString();
      const activeRoots: Record<string, string> = {};
      for (let i = 1; i <= 15; i++) {
        activeRoots[`root-${String(i).padStart(2, '0')}`] = nowIso;
      }
      const polledRoots: string[] = [];

      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith('/v1.0/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: 'team-1', displayName: 'Product' }] }), { status: 200 });
        }
        if (url.endsWith('/v1.0/teams/team-1/channels')) {
          return new Response(
            JSON.stringify({ value: [{ id: '19:gen@thread.tacv2', displayName: 'General', membershipType: 'standard' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/v1.0/me?$select=')) {
          return new Response(JSON.stringify({ id: 'user-oid-alice', displayName: 'Alice', mail: 'alice@contoso.com' }), { status: 200 });
        }
        if (url.includes('/messages/delta')) {
          return new Response(
            JSON.stringify({
              value: [],
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Agen%40thread.tacv2/messages/delta?$deltatoken=d1',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({ value: [{ userId: 'user-oid-alice', displayName: 'Alice', email: 'alice@contoso.com' }] }),
            { status: 200 },
          );
        }
        const replyMatch = url.match(/\/messages\/(root-\d+)\/replies/);
        if (replyMatch) {
          polledRoots.push(replyMatch[1]!);
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      const initialCursor = JSON.stringify({
        channelDeltaLinks: {
          [channelKey]: 'https://graph.microsoft.com/v1.0/teams/team-1/channels/19%3Agen%40thread.tacv2/messages/delta?$deltatoken=d0',
        },
        channelActiveRoots: { [channelKey]: activeRoots },
      });

      const driver = new TeamsDelegatedChannelsInboxProvider();
      const res1 = await driver.SyncAccount(makeContext(provider, policy, initialCursor), false);
      expect(polledRoots).toHaveLength(10);

      await driver.SyncAccount(makeContext(provider, policy, res1.NextCursorJSON ?? null), false);
      expect(new Set(polledRoots).size).toBe(15);
    });
  });

  describe('Outbound DispatchMessage (reply & new channel post)', () => {
    it('posts replies to /replies and new posts to /messages', async () => {
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: 'valid-token',
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const postCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        postCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
        return new Response(JSON.stringify({ id: 'created-msg-99' }), { status: 201 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const ctx = makeContext(provider);

      const replyReceipt = await driver.DispatchMessage(ctx, {
        MessageKind: 'Reply',
        ThreadProviderID: 'teams-channel-team-1::19:gen@thread.tacv2::root-100',
        Subject: '',
        BodyPlainText: 'Sounds good!',
        Recipients: [],
      });
      expect(postCalls[0]!.url).toContain('/teams/team-1/channels/19%3Agen%40thread.tacv2/messages/root-100/replies');
      expect(replyReceipt.ProviderThreadID).toBe('teams-channel-team-1::19:gen@thread.tacv2::root-100');
      expect(replyReceipt.ProviderMessageID).toBe('teams-channel-team-1::19:gen@thread.tacv2::root-100::created-msg-99');

      const newPostReceipt = await driver.DispatchMessage(ctx, {
        MessageKind: 'Original',
        ComposeTarget: { Source: 'TeamsChannel', TeamID: 'team-1', ChannelID: '19:gen@thread.tacv2' },
        Subject: 'Sprint Kickoff',
        BodyPlainText: 'Welcome to Sprint 42',
        Recipients: [],
      });
      expect(postCalls[1]!.url).toContain('/teams/team-1/channels/19%3Agen%40thread.tacv2/messages');
      expect(postCalls[1]!.url).not.toContain('/replies');
      expect(postCalls[1]!.body['subject']).toBe('Sprint Kickoff');
      expect(newPostReceipt.ProviderThreadID).toBe('teams-channel-team-1::19:gen@thread.tacv2::created-msg-99');

      // Missing id in Graph POST response throws instead of fabricating a random UUID (Opus L5)
      globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 201 })) as typeof fetch;
      await expect(
        driver.DispatchMessage(ctx, {
          MessageKind: 'Original',
          ComposeTarget: { Source: 'TeamsChannel', TeamID: 'team-1', ChannelID: '19:gen@thread.tacv2' },
          Subject: 'Missing ID test',
          BodyPlainText: 'Should fail cleanly',
          Recipients: [],
        }),
      ).rejects.toThrow(/omitted a message id/i);
    });
  });

  describe('InboxService integration: graceful AdminConsentRequired & UpdateChannelSubscription', () => {
    it('does not mark account Reauth Required or send reauth notifications when Teams Channels returns AdminConsentRequired', async () => {
      const { provider } = makeInMemoryProvider();
      AllowInMemoryAccountSyncLeaseForTestProvider(provider);
      const alice = makeUser();
      const svc = new InboxService({ HmacSecret: 'test-hmac-secret-32-bytes-minimum!!' });
      const channelType = {
        ID: CH_TYPE_ID,
        Name: 'TeamsDelegatedChannels',
        DisplayName: 'Teams Channels',
        DriverClass: 'TeamsDelegatedChannels',
        IsActive: true,
      } as unknown as MJInboxChannelTypeEntity;
      const account = {
        ID: ACCT_CHANNELS_ID,
        ChannelTypeID: CH_TYPE_ID,
        OwnerUserID: alice.ID,
        UserConnectedAccountID: UCA_M365_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice — Teams Channels',
        HealthStatus: 'Healthy',
        IsActive: true,
        SyncPolicyJSON: null,
        SyncCursorJSON: null,
        Save: vi.fn(async () => true),
        PrimaryKey: CompositeKey.FromID(ACCT_CHANNELS_ID),
      } as unknown as MJInboxAccountEntity;

      vi.spyOn(svc as unknown as { loadAccount: () => Promise<MJInboxAccountEntity | null> }, 'loadAccount').mockResolvedValue(account);
      vi.spyOn(svc as unknown as { loadAccountWithStatus: () => Promise<{ Status: 'found'; Account: MJInboxAccountEntity }> }, 'loadAccountWithStatus').mockResolvedValue({ Status: 'found', Account: account });
      vi.spyOn(svc as unknown as { loadChannelTypeWithStatus: () => Promise<{ Status: 'found'; ChannelType: MJInboxChannelTypeEntity }> }, 'loadChannelTypeWithStatus').mockResolvedValue({ Status: 'found', ChannelType: channelType });
      vi.spyOn(svc.ChannelRegistry, 'ResolveDriver').mockReturnValue({
        SyncAccount: vi.fn(async () => ({
          SyncedThreads: 0,
          SyncedMessages: 0,
          NewMessageIDs: [],
          AdminConsentRequired: true,
          MissingScopes: ['ChannelMessage.Read.All'],
          ScopeStatusMessage: 'Microsoft Entra Tenant Admin Consent required for ChannelMessage.Read.All.',
        })),
      } as unknown as ReturnType<typeof svc.ChannelRegistry.ResolveDriver>);

      const res = await svc.SyncAccount(provider, alice, ACCT_CHANNELS_ID, false);
      expect(res.Success).toBe(true);
      expect(res.AdminConsentRequired).toBe(true);
      expect(res.MissingScopes).toEqual(['ChannelMessage.Read.All']);
      expect(res.HealthStatus).toBe('Healthy');
      expect(res.ReauthNotified).toBe(false);
    });

    it('enforces strict owner isolation and validates payloads in UpdateChannelSubscription', async () => {
      const { provider } = makeInMemoryProvider();
      const alice = makeUser(USER_A_ID, 'alice@contoso.com');
      const bob = makeUser('99999999-9999-4999-8999-999999999999', 'bob@contoso.com');
      const svc = new InboxService({ HmacSecret: 'test-hmac-secret-32-bytes-minimum!!' });
      const account = {
        ID: ACCT_CHANNELS_ID,
        ChannelTypeID: CH_TYPE_ID,
        OwnerUserID: alice.ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice — Teams Channels',
        SyncPolicyJSON: JSON.stringify({ syncLookbackDays: 90 }),
        SyncCursorJSON: '{"syncedAt":"2026-12-30T00:00:00Z"}',
        SyncConfigRevision: 1,
        CursorResetRevision: 0,
        Save: vi.fn(async () => true),
      } as unknown as MJInboxAccountEntity;

      vi.spyOn(svc as unknown as { loadAccount: () => Promise<MJInboxAccountEntity | null> }, 'loadAccount').mockResolvedValue(account);

      // Bob cannot mutate Alice's personal account
      const denied = await svc.UpdateChannelSubscription(provider, bob, {
        AccountID: ACCT_CHANNELS_ID,
        Subscription: {
          Mode: 'none',
          SuppressedChannelIDs: [],
          SelectedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      expect(denied.Success).toBe(false);
      expect(denied.ErrorMessage).toContain('not authorized');

      // Invalid payload rejected
      const invalid = await svc.UpdateChannelSubscription(provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        Subscription: { Mode: 'invalid_mode' },
      });
      expect(invalid.Success).toBe(false);

      // Valid update preserves syncLookbackDays and resets cursor
      const updated = await svc.UpdateChannelSubscription(provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        Subscription: {
          Mode: 'all_except_suppressed',
          SuppressedChannelIDs: ['team-1::19:noisy@thread.tacv2'],
          SelectedChannelIDs: [],
          FilterMode: 'mentions_and_participating',
        },
      });
      expect(updated.Success).toBe(true);
      expect(updated.Subscription?.SuppressedChannelIDs).toEqual(['team-1::19:noisy@thread.tacv2']);
      const savedPolicy = JSON.parse(account.SyncPolicyJSON!) as Record<string, unknown>;
      expect(savedPolicy['syncLookbackDays']).toBe(90);
      expect(account.SyncCursorJSON).toBeNull();
    });
  });

  describe('Channel audience resolution & outbound send without ChannelMember.Read.All (HTTP 403)', () => {
    const THREAD_ID = '44444444-4444-4444-8444-444444444441';
    const ROOT_MSG_ID = '55555555-5555-4555-8555-555555555551';
    const POLICY_ORG_ID = '66666666-6666-4666-8666-666666666661';
    const POLICY_ROLE_ID = '66666666-6666-4666-8666-666666666662';
    const ROLE_ID = '77777777-7777-4777-8777-777777777771';
    const TEAM_ID = 'team-ai';
    const CHANNEL_ID = '19:allthingsai@thread.tacv2';
    const PROVIDER_THREAD_ID = BuildTeamsChannelThreadProviderId(TEAM_ID, CHANNEL_ID, 'root-self-1');
    const PROVIDER_ROOT_MSG_ID = BuildTeamsChannelMessageProviderId(TEAM_ID, CHANNEL_ID, 'root-self-1', 'root-self-1');

    function mockTeamsToken(email = 'alice@contoso.com') {
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: 'delegated-token-without-member-read',
        ExternalEmail: email,
      } as never);
    }

    function makeSelfAuthoredRootMessage() {
      return {
        ID: ROOT_MSG_ID,
        ThreadID: THREAD_ID,
        AccountID: ACCT_CHANNELS_ID,
        OwnerUserID: USER_A_ID,
        ProviderMessageID: PROVIDER_ROOT_MSG_ID,
        Direction: 'Outbound',
        MessageKind: 'Original',
        SourceChannelKind: 'Teams',
        SenderName: 'Alice',
        SenderAddress: 'alice@contoso.com',
        RecipientsJSON: '[]',
        Subject: 'Weekly AI roundup',
        BodyPlainText: 'Starting a thread in #engineering-updates',
        BodyHTML: '<p>Starting a thread in #engineering-updates</p>',
        IsDraft: false,
        IsRead: true,
        OutboxState: 'Sent',
        SentAt: new Date('2026-12-30T10:00:00Z'),
        ReceivedAt: new Date('2026-12-30T10:00:00Z'),
        MetadataJSON: JSON.stringify({
          containerName: 'Company Team',
          subContainerName: 'engineering-updates',
          teamsTeamId: TEAM_ID,
          teamsChannelId: CHANNEL_ID,
          teamsChannelName: 'engineering-updates',
          teamsRootMessageId: 'root-self-1',
          teamsMessageId: 'root-self-1',
        }),
      };
    }

    function makeFullServiceProvider(options: {
      policies: Array<Record<string, unknown>>;
      includeExistingThread?: boolean;
    }) {
      const channelType: Record<string, unknown> = {
        ID: CH_TYPE_ID,
        Name: 'TeamsDelegatedChannels',
        DisplayName: 'Teams Channels',
        DriverClass: 'TeamsDelegatedChannels',
        IsActive: true,
        CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
        CachePolicy: 'EncryptedBodyCache',
        GetAll: () => ({ ...channelType }),
      };
      const account: Record<string, unknown> = {
        ID: ACCT_CHANNELS_ID,
        ChannelTypeID: CH_TYPE_ID,
        OwnerUserID: USER_A_ID,
        UserConnectedAccountID: UCA_M365_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice — Teams Channels',
        AddressOrHandle: 'alice@contoso.com',
        SyncPolicyJSON: null,
        SyncCursorJSON: null,
        HealthStatus: 'Healthy',
        IsActive: true,
        Save: vi.fn(async () => true),
        GetAll: () => ({ ...account }),
      };
      const existingThread: Record<string, unknown> = {
        ID: THREAD_ID,
        AccountID: ACCT_CHANNELS_ID,
        OwnerUserID: USER_A_ID,
        ProviderThreadID: PROVIDER_THREAD_ID,
        Subject: 'Weekly AI roundup',
        Snippet: 'Starting a thread in #engineering-updates',
        State: 'Open',
        UnreadCount: 0,
        MessageCount: 1,
        IsExternalAudience: false,
        ExternalParticipantsJSON: null,
        LastMessageAt: new Date('2026-12-30T10:00:00Z'),
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        GetAll: () => ({ ...existingThread }),
      };
      const rootMsgRaw = makeSelfAuthoredRootMessage();
      const rootMsg: Record<string, unknown> = {
        ...rootMsgRaw,
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        GetAll: () => ({ ...rootMsg }),
      };

      const threads: Array<Record<string, unknown>> = options.includeExistingThread !== false ? [existingThread] : [];
      const messages: Array<Record<string, unknown>> = options.includeExistingThread !== false ? [rootMsg] : [];

      const makeEntityMeta = (id: string, name: string) => ({
        ID: id,
        Name: name,
        Fields: [],
        CheckPermissions: () => true,
        GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
      });
      const entityMap = new Map<string, ReturnType<typeof makeEntityMeta>>([
        ['MJ: Inbox Threads', makeEntityMeta('ent-threads', 'MJ: Inbox Threads')],
        ['MJ: Inbox Messages', makeEntityMeta('ent-messages', 'MJ: Inbox Messages')],
        ['MJ: Inbox Accounts', makeEntityMeta('ent-accounts', 'MJ: Inbox Accounts')],
        ['MJ: Inbox Channel Types', makeEntityMeta('ent-ct', 'MJ: Inbox Channel Types')],
        ['MJ: Inbox Governance Policies', makeEntityMeta('ent-pol', 'MJ: Inbox Governance Policies')],
        [
          'MJ: User Connected Account Bindings',
          makeEntityMeta('ent-bindings', 'MJ: User Connected Account Bindings'),
        ],
      ]);

      const provider = {
        ProviderType: 'InMemory',
        Entities: [...entityMap.values()],
        EntityByName: (name: string) => entityMap.get(name),
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; StartRow?: number; MaxRows?: number }) => {
          const filter = (params.ExtraFilter ?? '').toLowerCase();
          const paginate = <T>(rows: T[]) => {
            const start = typeof params.StartRow === 'number' && params.StartRow > 0 ? params.StartRow : 0;
            const end = typeof params.MaxRows === 'number' && params.MaxRows > 0 ? start + params.MaxRows : undefined;
            return { Success: true, Results: rows.slice(start, end), TotalRowCount: rows.length };
          };
          if (params.EntityName === 'MJ: User Connected Account Bindings') {
            return paginate([
              {
                ID: 'bind-1',
                UserConnectedAccountID: UCA_M365_ID,
                UserID: USER_A_ID,
                TargetEntityID: 'ent-ai-agents',
                TargetEntity: 'MJ: AI Agents',
                TargetRecordID: '88888888-8888-4888-8888-888888888881',
                IsEnabled: true,
                AllowedScopesJSON: null,
              },
            ]);
          }
          if (params.EntityName === 'MJ: Inbox Governance Policies') {
            return paginate([...options.policies]);
          }
          if (params.EntityName === 'MJ: Inbox Accounts') {
            return paginate([account]);
          }
          if (params.EntityName === 'MJ: Inbox Channel Types') {
            return paginate([channelType]);
          }
          if (params.EntityName === 'MJ: Inbox Threads') {
            const matched = threads.filter((t) => {
              const id = String(t['ID'] ?? '').toLowerCase();
              const ptid = String(t['ProviderThreadID'] ?? '').toLowerCase();
              if (/(?:^|\s)id = '/.test(filter) && !filter.includes(`'${id}'`)) return false;
              if (filter.includes("providerthreadid = '") && !filter.includes(`'${ptid}'`)) return false;
              return true;
            });
            return paginate(matched);
          }
          if (params.EntityName === 'MJ: Inbox Messages') {
            const matched = messages.filter((m) => {
              const id = String(m['ID'] ?? '').toLowerCase();
              const tid = String(m['ThreadID'] ?? '').toLowerCase();
              const state = String(m['OutboxState'] ?? '').toLowerCase();
              if (filter.includes("threadid = '") && !filter.includes(`'${tid}'`)) return false;
              if (/(?:^|\s)id = '/.test(filter) && !filter.includes(`'${id}'`)) return false;
              if (filter.includes("outboxstate = 'queued undo'") && state !== 'queued undo') return false;
              if (filter.includes("outboxstate = 'pending approval'") && state !== 'pending approval') return false;
              return true;
            });
            return paginate(matched);
          }
          return paginate([]);
        }),
        GetEntityObject: vi.fn(async (entityName: string) => {
          const record: Record<string, unknown> = {
            ID: `rec-${Math.random().toString(36).slice(2, 10)}`,
            Load: vi.fn(async (id: string) => {
              const pool =
                entityName === 'MJ: Inbox Threads'
                  ? threads
                  : entityName === 'MJ: Inbox Messages'
                    ? messages
                    : entityName === 'MJ: Inbox Accounts'
                      ? [account]
                      : entityName === 'MJ: Inbox Channel Types'
                        ? [channelType]
                        : [];
              const found = pool.find((r) => String(r['ID']).toLowerCase() === id.toLowerCase());
              if (!found) return false;
              Object.assign(record, found);
              return true;
            }),
            LoadFromData: vi.fn(async (data: Record<string, unknown>) => {
              Object.assign(record, data);
              return true;
            }),
            Save: vi.fn(async () => {
              const pool =
                entityName === 'MJ: Inbox Threads'
                  ? threads
                  : entityName === 'MJ: Inbox Messages'
                    ? messages
                    : null;
              if (pool) {
                const idx = pool.findIndex((r) => String(r['ID']).toLowerCase() === String(record['ID']).toLowerCase());
                if (idx >= 0) {
                  Object.assign(pool[idx]!, record);
                } else {
                  pool.push(record);
                }
              }
              return true;
            }),
            GetAll: () => ({ ...record }),
          };
          return record;
        }),
      } as unknown as IMetadataProvider;

      return { provider, threads, messages, account, channelType };
    }

    function makeOrgPolicy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
      return {
        ID: POLICY_ORG_ID,
        Name: 'Default Org Policy',
        ScopeLevel: 'Organization',
        Priority: 1,
        AllowExternalAutoSend: false,
        AllowInternalAutoSend: false,
        AllowAgentDrafting: true,
        RequireApprovalForExternal: true,
        RequireExternalSendConfirm: false,
        MaxAutoSendsPerHour: 10,
        UndoWindowSeconds: 0,
        ReadDwellMs: 1500,
        BusyChatCollapseThreshold: 5,
        BodyRetentionDays: 90,
        AllowedChannelTypeIDsJSON: null,
        EnableAITriage: true,
        ConfigJSON: JSON.stringify({ InternalDomains: ['contoso.com'], RequireExternalSendConfirm: false }),
        IsActive: true,
        ...overrides,
      };
    }

    it('resolves deterministic channel-level audience and dispatches on HTTP 403 /members when strict verification is disabled', async () => {
      mockTeamsToken();
      const postCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/members')) {
          return new Response('Forbidden: missing ChannelMember.Read.All', { status: 403 });
        }
        if (method === 'GET' && url.endsWith(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}`)) {
          return new Response(
            JSON.stringify({ id: CHANNEL_ID, displayName: 'engineering-updates', membershipType: 'standard' }),
            { status: 200 },
          );
        }
        if (method === 'POST' && url.includes('/messages/root-self-1/replies')) {
          postCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
          return new Response(JSON.stringify({ id: 'reply-created-42' }), { status: 201 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const ctx = makeContext(provider);
      const driver = new TeamsDelegatedChannelsInboxProvider();
      const selfOnlyThread = [makeSelfAuthoredRootMessage() as never];

      const previewRes = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        ThreadMessages: selfOnlyThread,
        Mode: 'preview',
        RequireStrictMemberVerification: false,
      });
      const queueRes = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        ThreadMessages: selfOnlyThread,
        Mode: 'queue',
        RequireStrictMemberVerification: false,
      });
      const dispatchRes = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        ThreadMessages: selfOnlyThread,
        Mode: 'dispatch',
        RequireStrictMemberVerification: false,
      });

      const expectedAddr = BuildTeamsChannelAudienceAddress(TEAM_ID, CHANNEL_ID);
      for (const res of [previewRes, queueRes, dispatchRes]) {
        expect(res?.Authoritative).toBe(true);
        expect(res?.MemberRosterUnverified).toBe(true);
        expect(res?.ErrorMessage).toBeUndefined();
        expect(res?.Recipients).toEqual([
          { Name: '#engineering-updates', Address: expectedAddr, Role: 'To', IsExternal: false },
        ]);
      }

      // ResolveReplyAudience MUST NOT misclassify @thread.tacv2 inside teams-channel:... as external!
      const classified = driver.ResolveReplyAudience(queueRes!.Recipients, ctx.HmacSecret, ctx.InternalDomains);
      expect(classified.HasExternalRecipient).toBe(false);
      expect(classified.Recipients[0]!.IsExternal).toBe(false);

      // DispatchMessage with ExpectedAudienceHash passes write-boundary verification and posts reply
      const receipt = await driver.DispatchMessage(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        Recipients: classified.Recipients,
        Subject: '',
        BodyPlainText: 'Replying to my own post!',
        ExpectedAudienceHash: classified.AudienceHash,
        RequireStrictMemberVerification: false,
      });
      expect(postCalls).toHaveLength(1);
      expect(receipt.ProviderMessageID).toBe(
        BuildTeamsChannelMessageProviderId(TEAM_ID, CHANNEL_ID, 'root-self-1', 'reply-created-42'),
      );
    });

    it('marks shared channels IsExternal=true on fallback and blocks TOCTOU channel-type escalation before post', async () => {
      mockTeamsToken();
      let currentMembershipType = 'standard';
      const postCalls: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/members')) {
          return new Response('Forbidden', { status: 403 });
        }
        if (method === 'GET' && url.endsWith(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}`)) {
          return new Response(
            JSON.stringify({ id: CHANNEL_ID, displayName: 'Partner Shared', membershipType: currentMembershipType }),
            { status: 200 },
          );
        }
        if (method === 'POST') {
          postCalls.push(url);
          return new Response(JSON.stringify({ id: 'should-not-post' }), { status: 201 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const ctx = makeContext(provider);
      const driver = new TeamsDelegatedChannelsInboxProvider();

      // Queued while channel was 'standard'
      const queuedAudience = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        Mode: 'queue',
        RequireStrictMemberVerification: false,
      });
      const queuedClassified = driver.ResolveReplyAudience(queuedAudience!.Recipients, ctx.HmacSecret, ctx.InternalDomains);
      expect(queuedClassified.HasExternalRecipient).toBe(false);

      // Channel becomes 'shared' before dispatch -> fallback reports IsExternal=true AND TOCTOU blocks post!
      currentMembershipType = 'shared';
      const sharedAudience = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        Mode: 'preview',
        RequireStrictMemberVerification: false,
      });
      expect(sharedAudience?.Recipients[0]?.IsExternal).toBe(true);

      await expect(
        driver.DispatchMessage(ctx, {
          ThreadProviderID: PROVIDER_THREAD_ID,
          MessageKind: 'Reply',
          Recipients: queuedClassified.Recipients,
          Subject: '',
          BodyPlainText: 'Should be blocked by TOCTOU',
          ExpectedAudienceHash: queuedClassified.AudienceHash,
          RequireStrictMemberVerification: false,
        }),
      ).rejects.toBeInstanceOf(InboxAudienceMismatchError);
      expect(postCalls).toHaveLength(0);
    });

    it('fails closed with an actionable ChannelMember.Read.All error when RequireStrictMemberVerification is true or omitted', async () => {
      mockTeamsToken();
      const postCalls: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/members')) {
          return new Response('Forbidden', { status: 403 });
        }
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
          postCalls.push(url);
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeInMemoryProvider();
      const ctx = makeContext(provider);
      const driver = new TeamsDelegatedChannelsInboxProvider();

      // Default (omitted RequireStrictMemberVerification) MUST fail closed
      for (const mode of ['preview', 'queue', 'dispatch'] as const) {
        const res = await driver.ResolveConversationReplyAudience(ctx, {
          ThreadProviderID: PROVIDER_THREAD_ID,
          MessageKind: 'Reply',
          Mode: mode,
        });
        expect(res?.Authoritative).toBe(false);
        expect(res?.Recipients).toEqual([]);
        expect(res?.ErrorMessage).toContain(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);
      }

      // Explicit RequireStrictMemberVerification: true on DispatchMessage MUST throw with ChannelMember.Read.All and never POST
      await expect(
        driver.DispatchMessage(ctx, {
          ThreadProviderID: PROVIDER_THREAD_ID,
          MessageKind: 'Reply',
          Recipients: [],
          Subject: '',
          BodyPlainText: 'Blocked under strict policy',
          ExpectedAudienceHash: 'some-hash',
          RequireStrictMemberVerification: true,
        }),
      ).rejects.toThrow(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);
      expect(postCalls).toHaveLength(0);
    });

    it('still fails closed on non-403 /members errors and HTTP 404 channel metadata even when strict verification is false', async () => {
      mockTeamsToken();
      const { provider } = makeInMemoryProvider();
      const ctx = makeContext(provider);
      const driver = new TeamsDelegatedChannelsInboxProvider();

      // Non-403 /members error (HTTP 500) -> fail closed
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        if (String(input).includes('/members')) {
          return new Response('Internal Server Error', { status: 500 });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      const err500 = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        Mode: 'queue',
        RequireStrictMemberVerification: false,
      });
      expect(err500?.Authoritative).toBe(false);
      expect(err500?.ErrorMessage).toMatch(/Unable to verify current Microsoft Teams channel membership/i);

      // HTTP 403 /members + HTTP 404 /channels/{channelId} (channel deleted) -> fail closed
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        if (String(input).includes('/members')) {
          return new Response('Forbidden', { status: 403 });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;
      const err404 = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        Mode: 'queue',
        RequireStrictMemberVerification: false,
      });
      expect(err404?.Authoritative).toBe(false);
      expect(err404?.ErrorMessage).toContain('404');

      // HTTP 403 /members + HTTP 403 /channels/{channelId} (missing Channel.ReadBasic.All) -> fail closed with clear scope
      globalThis.fetch = vi.fn(async () => new Response('Forbidden', { status: 403 })) as typeof fetch;
      const err403Meta = await driver.ResolveConversationReplyAudience(ctx, {
        ThreadProviderID: PROVIDER_THREAD_ID,
        MessageKind: 'Reply',
        Mode: 'queue',
        RequireStrictMemberVerification: false,
      });
      expect(err403Meta?.Authoritative).toBe(false);
      expect(err403Meta?.ErrorMessage).toContain('Channel.ReadBasic.All');
    });

    it('InboxService end-to-end: allows human reply to own 1-message channel post and new channel post when /members is HTTP 403 and no strict policy is active', async () => {
      mockTeamsToken();
      const postCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/members')) {
          return new Response('Forbidden', { status: 403 });
        }
        if (method === 'GET' && url.endsWith(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}`)) {
          return new Response(
            JSON.stringify({ id: CHANNEL_ID, displayName: 'engineering-updates', membershipType: 'standard' }),
            { status: 200 },
          );
        }
        if (method === 'POST' && url.includes(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}/messages`)) {
          postCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
          return new Response(JSON.stringify({ id: `posted-${postCalls.length}` }), { status: 201 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const { provider } = makeFullServiceProvider({ policies: [makeOrgPolicy()] });
      const alice = makeUser();
      const svc = new InboxService({ HmacSecret: 'test-hmac-secret-32-bytes-minimum!!' });

      // 1) PreviewAudience on 1-message self-authored thread succeeds with channel target
      const preview = await svc.PreviewAudience(provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
      });
      expect(preview.Success).toBe(true);
      expect(preview.HasExternalRecipient).toBe(false);
      expect(preview.AudienceHash).toBeTruthy();
      expect(preview.Recipients).toEqual([
        {
          Name: '#engineering-updates',
          Address: BuildTeamsChannelAudienceAddress(TEAM_ID, CHANNEL_ID),
          Role: 'To',
          IsExternal: false,
        },
      ]);

      // 2) SendOrReply replies immediately (UndoWindowSeconds=0 -> queue + dispatch + POST /replies)
      const sendRes = await svc.SendOrReply(provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
        Subject: '',
        BodyPlainText: 'Following up on my own post!',
        ExpectedAudienceHash: preview.AudienceHash,
      });
      expect(sendRes.Success).toBe(true);
      expect(sendRes.OutboxState).toBe('Sent');
      expect(postCalls).toHaveLength(1);
      expect(postCalls[0]!.url).toContain('/messages/root-self-1/replies');

      // 3) New channel post via ComposeTarget also succeeds end-to-end
      const newPostRes = await svc.SendOrReply(provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        MessageKind: 'Original',
        ComposeTarget: { Source: 'TeamsChannel', TeamID: TEAM_ID, ChannelID: CHANNEL_ID },
        Subject: 'New AI Topic',
        BodyPlainText: 'Hello #engineering-updates',
      });
      expect(newPostRes.Success).toBe(true);
      expect(newPostRes.OutboxState).toBe('Sent');
      expect(postCalls).toHaveLength(2);
      expect(postCalls[1]!.url).toContain(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}/messages`);
      expect(postCalls[1]!.url).not.toContain('/replies');
    });

    it('InboxService end-to-end: blocks fail-closed with ChannelMember.Read.All under strict external-confirm, narrowed InternalDomains, and autonomous agent sends', async () => {
      mockTeamsToken();
      const postCalls: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/members')) {
          return new Response('Forbidden', { status: 403 });
        }
        if (method === 'GET' && url.endsWith(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}`)) {
          return new Response(
            JSON.stringify({ id: CHANNEL_ID, displayName: 'engineering-updates', membershipType: 'standard' }),
            { status: 200 },
          );
        }
        if (method === 'POST') {
          postCalls.push(url);
          return new Response(JSON.stringify({ id: 'should-never-post' }), { status: 201 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const alice = makeUser();
      const svc = new InboxService({ HmacSecret: 'test-hmac-secret-32-bytes-minimum!!' });

      // A) Org enforces RequireExternalSendConfirm: true -> PreviewAudience and SendOrReply MUST fail closed
      const strictConfirmEnv = makeFullServiceProvider({
        policies: [
          makeOrgPolicy({
            RequireExternalSendConfirm: true,
            ConfigJSON: JSON.stringify({ InternalDomains: ['contoso.com'], RequireExternalSendConfirm: true }),
          }),
        ],
      });
      const strictPreview = await svc.PreviewAudience(strictConfirmEnv.provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
      });
      expect(strictPreview.Success).toBe(false);
      expect(strictPreview.ErrorMessage).toContain(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);

      const strictSend = await svc.SendOrReply(strictConfirmEnv.provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
        Subject: '',
        BodyPlainText: 'Should be blocked by RequireExternalSendConfirm',
      });
      expect(strictSend.Success).toBe(false);
      expect(strictSend.ErrorMessage).toContain(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);

      // B) Autonomous agent send (even when RequireExternalSendConfirm is false) -> MUST fail closed
      const agentEnv = makeFullServiceProvider({
        policies: [
          makeOrgPolicy({
            AllowInternalAutoSend: true,
            AllowExternalAutoSend: false,
          }),
        ],
      });
      const agentSend = await svc.SendOrReply(agentEnv.provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
        Subject: '',
        BodyPlainText: 'Autonomous agent post must require verified roster',
        TrustedAgentID: '88888888-8888-4888-8888-888888888881',
        TrustedAgentRunID: '99999999-9999-4999-8999-999999999991',
      });
      expect(agentSend.Success).toBe(false);
      expect(agentSend.ErrorMessage).toContain(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);

      // C) Lower-tier Role policy narrowed InternalDomains -> InternalDomainsLockedByLowerTier=true -> MUST fail closed
      const aliceWithRole = {
        ...alice,
        UserRoles: [{ RoleID: ROLE_ID }],
      } as unknown as UserInfo;
      const narrowedEnv = makeFullServiceProvider({
        policies: [
          makeOrgPolicy(),
          {
            ...makeOrgPolicy({
              ID: POLICY_ROLE_ID,
              Name: 'Strict Role Domain Policy',
              ScopeLevel: 'Role',
              RoleID: ROLE_ID,
              ConfigJSON: JSON.stringify({ InternalDomains: [] }),
            }),
          },
        ],
      });
      const narrowedSend = await svc.SendOrReply(narrowedEnv.provider, aliceWithRole, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
        Subject: '',
        BodyPlainText: 'Should be blocked when lower tier locks InternalDomains',
      });
      expect(narrowedSend.Success).toBe(false);
      expect(narrowedSend.ErrorMessage).toContain(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);

      expect(postCalls).toHaveLength(0);
    });

    it('InboxService end-to-end: cancels queued send if admin enables RequireExternalSendConfirm during undo window', async () => {
      mockTeamsToken();
      const postCalls: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/members')) {
          return new Response('Forbidden', { status: 403 });
        }
        if (method === 'GET' && url.endsWith(`/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}`)) {
          return new Response(
            JSON.stringify({ id: CHANNEL_ID, displayName: 'engineering-updates', membershipType: 'standard' }),
            { status: 200 },
          );
        }
        if (method === 'POST') {
          postCalls.push(url);
          return new Response(JSON.stringify({ id: 'should-never-post' }), { status: 201 });
        }
        return new Response('{}', { status: 404 });
      }) as typeof fetch;

      const policies = [makeOrgPolicy({ UndoWindowSeconds: 5 })];
      const { provider, messages } = makeFullServiceProvider({ policies });
      const alice = makeUser();
      const svc = new InboxService({ HmacSecret: 'test-hmac-secret-32-bytes-minimum!!' });

      // Queue succeeds while RequireExternalSendConfirm is false
      const queued = await svc.SendOrReply(provider, alice, {
        AccountID: ACCT_CHANNELS_ID,
        ThreadID: THREAD_ID,
        MessageKind: 'Reply',
        Subject: '',
        BodyPlainText: 'Queued during permissive policy',
      });
      expect(queued.Success).toBe(true);
      expect(queued.OutboxState).toBe('Queued Undo');
      expect(queued.MessageID).toBeTruthy();

      // Admin enables RequireExternalSendConfirm BEFORE undo window flushes
      policies[0] = makeOrgPolicy({
        UndoWindowSeconds: 5,
        RequireExternalSendConfirm: true,
        ConfigJSON: JSON.stringify({ InternalDomains: ['contoso.com'], RequireExternalSendConfirm: true }),
      });
      const queuedMsg = messages.find((m) => m['ID'] === queued.MessageID);
      expect(queuedMsg).toBeTruthy();
      queuedMsg!['OutboxSendsAt'] = new Date(Date.now() - 1000);

      const dispatchedCount = await svc.FlushDueOutboxMessages(provider, alice);
      expect(dispatchedCount).toBe(0);
      expect(queuedMsg!['OutboxState']).toBe('Cancelled');
      expect(String(queuedMsg!['OutboxError'] ?? '')).toContain(REQUIRED_TEAMS_CHANNEL_MEMBER_READ_SCOPE);
      expect(postCalls).toHaveLength(0);
    });
  });

  describe('read-state hardening (pre-baseline historical = read, post-baseline = unread, later self-reply = read)', () => {
    it('ResolveTeamsChannelMessageReadState applies pre-baseline, backfill, post-baseline, and later self-reply rules', () => {
      const baselineMs = Date.parse('2026-12-20T12:00:00.000Z');
      const oldMsgMs = Date.parse('2026-12-10T09:00:00.000Z');
      const newMsgMs = Date.parse('2026-12-21T15:00:00.000Z');
      const laterSelfMs = Date.parse('2026-12-21T16:00:00.000Z');

      // Initial channel sync marks historical messages from others as read
      expect(
        ResolveTeamsChannelMessageReadState({
          IsSelf: false,
          CreatedMs: oldMsgMs,
          ChannelBaselineMs: baselineMs,
          IsInitialChannelSync: true,
          IsHistoricalBackfill: false,
          LatestSelfMessageMs: null,
        }).IsRead,
      ).toBe(true);

      // Historical backfill ("Load older history 30d") marks pre-baseline messages as read
      expect(
        ResolveTeamsChannelMessageReadState({
          IsSelf: false,
          CreatedMs: oldMsgMs,
          ChannelBaselineMs: baselineMs,
          IsInitialChannelSync: false,
          IsHistoricalBackfill: true,
          LatestSelfMessageMs: null,
        }).IsRead,
      ).toBe(true);

      // Post-baseline message from another teammate defaults to unread
      expect(
        ResolveTeamsChannelMessageReadState({
          IsSelf: false,
          CreatedMs: newMsgMs,
          ChannelBaselineMs: baselineMs,
          IsInitialChannelSync: false,
          IsHistoricalBackfill: false,
          LatestSelfMessageMs: null,
        }).IsRead,
      ).toBe(false);

      // Earlier teammate message in a thread where the user already sent a later reply is always read
      expect(
        ResolveTeamsChannelMessageReadState({
          IsSelf: false,
          CreatedMs: newMsgMs,
          ChannelBaselineMs: baselineMs,
          IsInitialChannelSync: false,
          IsHistoricalBackfill: false,
          LatestSelfMessageMs: laterSelfMs,
        }).IsRead,
      ).toBe(true);

      // Self-authored messages are always read
      expect(
        ResolveTeamsChannelMessageReadState({
          IsSelf: true,
          CreatedMs: newMsgMs,
          ChannelBaselineMs: baselineMs,
          IsInitialChannelSync: false,
          IsHistoricalBackfill: false,
          LatestSelfMessageMs: null,
        }).IsRead,
      ).toBe(true);
    });

    it('marks historical channel messages read on initial sync and marks post-baseline teammate messages unread unless user replied later', async () => {
      const TEAM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const CHANNEL_ID = '19:readstate001@thread.tacv2';
      const token = makeFakeJwt({
        scp: 'Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All ChannelMember.Read.All',
        oid: 'self-oid-alice',
        upn: 'alice@contoso.com',
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: token,
        ExternalEmail: 'alice@contoso.com',
      } as never);

      let syncPhase: 'initial' | 'incremental' = 'initial';
      const historicalIso = new Date(Date.now() - 2 * 86_400_000).toISOString();
      const postBaselineIso = new Date(Date.now() + 60_000).toISOString();
      const postBaselineReplyIso = new Date(Date.now() + 120_000).toISOString();
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/v1.0/me') && !url.includes('/joinedTeams')) {
          return new Response(JSON.stringify({ id: 'self-oid-alice', displayName: 'Alice', mail: 'alice@contoso.com' }), { status: 200 });
        }
        if (url.includes('/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: TEAM_ID, displayName: 'Engineering' }] }), { status: 200 });
        }
        if (url.includes(`/teams/${TEAM_ID}/channels`) && !url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              value: [{ id: CHANNEL_ID, displayName: 'General', membershipType: 'standard', webUrl: `https://teams.microsoft.com/l/channel/${CHANNEL_ID}/General?groupId=${TEAM_ID}` }],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/delta') || url.includes('/messages?$top')) {
          if (syncPhase === 'initial') {
            return new Response(
              JSON.stringify({
                value: [
                  {
                    id: '1000',
                    messageType: 'message',
                    createdDateTime: historicalIso,
                    subject: 'Old launch recap',
                    webUrl: `https://teams.microsoft.com/l/message/${CHANNEL_ID}/1000?groupId=${TEAM_ID}`,
                    body: { contentType: 'text', content: 'Historical message from days ago' },
                    from: { user: { id: 'teammate-bob', displayName: 'Bob' } },
                  },
                ],
                '@odata.deltaLink': `https://graph.microsoft.com/v1.0/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}/messages/delta?$deltatoken=t1`,
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: '2000',
                  messageType: 'message',
                  createdDateTime: postBaselineIso,
                  subject: 'Fresh post-baseline alert',
                  webUrl: `https://teams.microsoft.com/l/message/${CHANNEL_ID}/2000?groupId=${TEAM_ID}`,
                  body: { contentType: 'text', content: 'Brand new incident update' },
                  from: { user: { id: 'teammate-bob', displayName: 'Bob' } },
                },
                {
                  id: '3000',
                  messageType: 'message',
                  createdDateTime: postBaselineIso,
                  subject: 'Thread user already replied to',
                  webUrl: `https://teams.microsoft.com/l/message/${CHANNEL_ID}/3000?groupId=${TEAM_ID}`,
                  body: { contentType: 'text', content: 'Can you review PR #42?' },
                  from: { user: { id: 'teammate-bob', displayName: 'Bob' } },
                },
              ],
              '@odata.deltaLink': `https://graph.microsoft.com/v1.0/teams/${TEAM_ID}/channels/${encodeURIComponent(CHANNEL_ID)}/messages/delta?$deltatoken=t2`,
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/3000/replies')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: '3001',
                  replyToId: '3000',
                  messageType: 'message',
                  createdDateTime: postBaselineReplyIso,
                  body: { contentType: 'text', content: 'Approved and merged!' },
                  from: { user: { id: 'self-oid-alice', displayName: 'Alice' } },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/replies')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const { provider, messages } = makeInMemoryProvider();
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'selected_only',
          SelectedChannelIDs: [BuildTeamsChannelCompositeId(TEAM_ID, CHANNEL_ID)],
          SuppressedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      const driver = new TeamsDelegatedChannelsInboxProvider();

      // Phase 1: Initial sync — historical message must be IsRead: true and baseline persisted
      const initRes = await driver.SyncAccount(makeContext(provider, policy, null), false);
      expect(initRes.SyncedMessages).toBe(1);
      const oldMsg = messages.find((m) => String(m['ProviderMessageID']).endsWith(':1000'));
      expect(oldMsg?.['IsRead']).toBe(true);
      const parsedCursor = JSON.parse(initRes.NextCursorJSON ?? '{}') as { channelBaselineMs?: Record<string, number> };
      const channelKey = BuildTeamsChannelCompositeId(TEAM_ID, CHANNEL_ID);
      expect(typeof parsedCursor.channelBaselineMs?.[channelKey]).toBe('number');

      // Phase 2: Incremental sync — post-baseline message without self-reply is unread; thread with later self-reply is read
      syncPhase = 'incremental';
      const incRes = await driver.SyncAccount(makeContext(provider, policy, initRes.NextCursorJSON ?? null), false);
      expect(incRes.SyncedMessages).toBe(3);
      const freshUnreadMsg = messages.find((m) => String(m['ProviderMessageID']).endsWith(':2000'));
      expect(freshUnreadMsg?.['IsRead']).toBe(false);
      const repliedRootMsg = messages.find((m) => String(m['ProviderMessageID']).endsWith(':3000'));
      expect(repliedRootMsg?.['IsRead']).toBe(true);
      const selfReplyMsg = messages.find((m) => String(m['ProviderMessageID']).endsWith(':3001'));
      expect(selfReplyMsg?.['IsRead']).toBe(true);
    });

    it('reconciles earlier persisted unread root messages when a later incremental sync delivers only the self-reply', async () => {
      const TEAM_ID = 'team-cross-sync-1';
      const CHANNEL_ID = '19:crosssync@thread.tacv2';
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: UCA_M365_ID,
        AccessToken: makeFakeJwt({
          scp: 'User.Read Team.ReadBasic.All Channel.ReadBasic.All ChannelMessage.Read.All ChannelMember.Read.All',
        }),
        ExternalEmail: 'alice@contoso.com',
      } as never);

      const baselineMs = Date.now() - 60_000;
      const rootTimeIso = new Date(baselineMs + 10_000).toISOString();
      const replyTimeIso = new Date(baselineMs + 30_000).toISOString();
      let phase: 'root-only' | 'reply-only' = 'root-only';

      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/me?$select')) {
          return new Response(
            JSON.stringify({ id: 'self-aad-1', displayName: 'Alice', mail: 'alice@contoso.com', userPrincipalName: 'alice@contoso.com' }),
            { status: 200 },
          );
        }
        if (url.includes('/me/joinedTeams')) {
          return new Response(JSON.stringify({ value: [{ id: TEAM_ID, displayName: 'Eng' }] }), { status: 200 });
        }
        if (url.includes(`/teams/${TEAM_ID}/channels?`) || url.endsWith(`/teams/${TEAM_ID}/channels`)) {
          return new Response(
            JSON.stringify({ value: [{ id: CHANNEL_ID, displayName: 'General', membershipType: 'standard' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'self-aad-1', displayName: 'Alice', email: 'alice@contoso.com' },
                { userId: 'bob-aad-2', displayName: 'Bob', email: 'bob@contoso.com' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/delta')) {
          if (phase === 'root-only') {
            return new Response(
              JSON.stringify({
                value: [
                  {
                    id: 'root-4000',
                    createdDateTime: rootTimeIso,
                    lastModifiedDateTime: rootTimeIso,
                    subject: 'Need review',
                    body: { contentType: 'text', content: 'Can you review PR 4000?' },
                    from: { user: { id: 'bob-aad-2', displayName: 'Bob', userIdentityType: 'aadUser' } },
                  },
                ],
                '@odata.deltaLink': `https://graph.microsoft.com/v1.0/teams/${TEAM_ID}/channels/${CHANNEL_ID}/messages/delta?deltatoken=d2`,
              }),
              { status: 200 },
            );
          }
          // Phase 2 delta returns NO root changes — only active-root reply polling fetches the reply!
          return new Response(
            JSON.stringify({
              value: [],
              '@odata.deltaLink': `https://graph.microsoft.com/v1.0/teams/${TEAM_ID}/channels/${CHANNEL_ID}/messages/delta?deltatoken=d3`,
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/root-4000/replies')) {
          if (phase === 'reply-only') {
            return new Response(
              JSON.stringify({
                value: [
                  {
                    id: 'reply-4001',
                    replyToId: 'root-4000',
                    createdDateTime: replyTimeIso,
                    lastModifiedDateTime: replyTimeIso,
                    body: { contentType: 'text', content: 'LGTM, approved!' },
                    from: { user: { id: 'self-aad-1', displayName: 'Alice', userIdentityType: 'aadUser' } },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const { provider, threads, messages } = makeInMemoryProvider();
      const channelKey = BuildTeamsChannelCompositeId(TEAM_ID, CHANNEL_ID);
      const policy = JSON.stringify({
        channelSubscription: {
          Mode: 'selected_only',
          SelectedChannelIDs: [channelKey],
          SuppressedChannelIDs: [],
          FilterMode: 'all_messages',
        },
      });
      const initialCursor = JSON.stringify({
        channelBaselineMs: { [channelKey]: baselineMs },
      });

      const driver = new TeamsDelegatedChannelsInboxProvider();
      // Sync 1: Root message from Bob arrives post-baseline -> unread
      const res1 = await driver.SyncAccount(makeContext(provider, policy, initialCursor), false);
      expect(res1.SyncedMessages).toBe(1);
      const rootRow = messages.find((m) => String(m['ProviderMessageID']).endsWith(':root-4000'));
      expect(rootRow?.['IsRead']).toBe(false);
      expect(threads[0]?.['IsRead']).toBe(false);
      expect(threads[0]?.['UnreadCount']).toBe(1);

      // Sync 2: Only Alice's reply arrives via active-root reply polling (root NOT in payload)
      phase = 'reply-only';
      const res2 = await driver.SyncAccount(makeContext(provider, policy, res1.NextCursorJSON ?? null), false);
      expect(res2.SyncedMessages).toBe(1);
      // Earlier persisted inbound root message AND thread must BOTH be reconciled to read!
      expect(rootRow?.['IsRead']).toBe(true);
      expect(threads[0]?.['IsRead']).toBe(true);
      expect(threads[0]?.['UnreadCount']).toBe(0);
    });

    it('gives valid ChannelBaselineMs precedence over IsInitialChannelSync for post-baseline messages', () => {
      expect(
        ResolveTeamsChannelMessageReadState({
          IsSelf: false,
          CreatedMs: 2_000,
          IsInitialChannelSync: true,
          IsHistoricalBackfill: false,
          ChannelBaselineMs: 1_000,
          LatestSelfMessageMs: null,
        }),
      ).toEqual({ IsRead: false, HasExplicitReadState: false });
    });

    it('preserves authoritative per-message unread state when an older sent email is backfilled between two unread inbound emails', async () => {
      const { provider, threads, messages } = makeInMemoryProvider();
      const baseCtx = makeContext(provider);
      const emailCtx: InboxChannelProviderContext = {
        ...baseCtx,
        ChannelType: {
          ...baseCtx.ChannelType,
          Name: 'OutlookGraph',
          DisplayName: 'Outlook',
          DriverClass: 'OutlookGraph',
        } as unknown as MJInboxChannelTypeEntity,
      };
      AllowInMemoryAccountSyncLeaseForTestProvider(provider);

      // T1 unread inbound email
      await UpsertSyncedMessage(emailCtx, {
        ProviderThreadID: 'outlook-conv-1',
        ProviderMessageID: 'email-msg-t1',
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        SenderName: 'Bob',
        SenderAddress: 'bob@contoso.com',
        Recipients: [{ Name: 'Alice', Address: 'alice@contoso.com', Role: 'To', IsExternal: false }],
        Subject: 'Quarterly Plan',
        BodyPlainText: 'First unread message',
        ReceivedAt: new Date('2026-12-29T10:00:00.000Z'),
        IsRead: false,
      });
      // T3 newer unread inbound email
      await UpsertSyncedMessage(emailCtx, {
        ProviderThreadID: 'outlook-conv-1',
        ProviderMessageID: 'email-msg-t3',
        SourceChannelKind: 'Email',
        Direction: 'Inbound',
        SenderName: 'Bob',
        SenderAddress: 'bob@contoso.com',
        Recipients: [{ Name: 'Alice', Address: 'alice@contoso.com', Role: 'To', IsExternal: false }],
        Subject: 'Quarterly Plan',
        BodyPlainText: 'Follow-up unread message',
        ReceivedAt: new Date('2026-12-29T12:00:00.000Z'),
        IsRead: false,
      });
      // T2 backfilled older sent email must NOT mark T1 unread email as read!
      await UpsertSyncedMessage(emailCtx, {
        ProviderThreadID: 'outlook-conv-1',
        ProviderMessageID: 'email-msg-t2',
        SourceChannelKind: 'Email',
        Direction: 'Outbound',
        OutboundVerified: true,
        SenderName: 'Alice',
        SenderAddress: 'alice@contoso.com',
        Recipients: [{ Name: 'Bob', Address: 'bob@contoso.com', Role: 'To', IsExternal: false }],
        Subject: 'Re: Quarterly Plan',
        BodyPlainText: 'Backfilled sent reply at T2',
        SentAt: new Date('2026-12-29T11:00:00.000Z'),
        ReceivedAt: new Date('2026-12-29T11:00:00.000Z'),
        IsRead: true,
      });

      const t1 = messages.find((m) => m['ProviderMessageID'] === 'email-msg-t1');
      const t3 = messages.find((m) => m['ProviderMessageID'] === 'email-msg-t3');
      expect(t1?.['IsRead']).toBe(false);
      expect(t3?.['IsRead']).toBe(false);
      expect(threads[0]?.['IsRead']).toBe(false);
      expect(threads[0]?.['UnreadCount']).toBe(2);
    });

    it('never zeroes thread UnreadCount when reconciling an earlier inbound message fails Save()', async () => {
      const { provider, threads, messages } = makeInMemoryProvider();
      const ctx = makeContext(provider);
      AllowInMemoryAccountSyncLeaseForTestProvider(provider);

      await UpsertSyncedMessage(ctx, {
        ProviderThreadID: 'teams-channel-team1::19:ch@thread.tacv2::root9',
        ProviderMessageID: 'teams-channel-team1::19:ch@thread.tacv2::root9::root9',
        SourceChannelKind: 'Teams',
        Direction: 'Inbound',
        SenderName: 'Bob',
        SenderAddress: 'bob@contoso.com',
        Recipients: [],
        Subject: 'Failing save test',
        BodyPlainText: 'Unread root',
        ReceivedAt: new Date('2026-12-29T10:00:00.000Z'),
        IsRead: false,
      });

      // Force the persisted inbound message Save() to fail (return false)
      const rootRow = messages.find((m) => String(m['ProviderMessageID']).endsWith('::root9'))!;
      rootRow['Save'] = vi.fn(async () => false);

      await UpsertSyncedMessage(ctx, {
        ProviderThreadID: 'teams-channel-team1::19:ch@thread.tacv2::root9',
        ProviderMessageID: 'teams-channel-team1::19:ch@thread.tacv2::root9::reply9',
        SourceChannelKind: 'Teams',
        Direction: 'Outbound',
        OutboundVerified: true,
        SenderName: 'Alice',
        SenderAddress: 'alice@contoso.com',
        Recipients: [],
        Subject: 'Failing save test',
        BodyPlainText: 'Self reply',
        SentAt: new Date('2026-12-29T10:05:00.000Z'),
        ReceivedAt: new Date('2026-12-29T10:05:00.000Z'),
        IsRead: true,
      });

      // Because Save() returned false, rootRow stays unread AND thread keeps UnreadCount = 1!
      expect(rootRow['IsRead']).toBe(false);
      expect(threads[0]?.['IsRead']).toBe(false);
      expect(threads[0]?.['UnreadCount']).toBe(1);
    });
  });
});
