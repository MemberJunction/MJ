import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  AssertTrustedTeamsGraphLink,
  BuildTeamsChannelCompositeId,
  BuildTeamsChannelMessageProviderId,
  BuildTeamsChannelThreadProviderId,
  ClearTeamsChannelsDiscoveryCache,
  InspectEntraJwtMissingScopes,
  IsSafeTeamsChannelSegment,
  ParseTeamsChannelCompositeId,
  ParseTeamsChannelMessageProviderId,
  ParseTeamsChannelThreadProviderId,
  TeamsDelegatedChannelsInboxProvider,
} from '../registries/teams-channels-provider.js';
import {
  AllowInMemoryAccountSyncLeaseForTestProvider,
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
        const matched = messages.filter((m) => {
          const pmid = String(m['ProviderMessageID'] ?? '');
          return !filter.includes('ProviderMessageID =') || filter.includes(`'${pmid}'`);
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
});
