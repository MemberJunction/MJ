import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { SlackInboxProvider } from '../registries/slack-channel-provider.js';
import type { InboxChannelProviderContext } from '../registries/base-channel-provider.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACCT_ID = '22222222-2222-4222-8222-222222222222';
const UCA_SLACK_ID = '33333333-3333-4333-8333-333333333333';
const CH_SLACK_ID = '44444444-4444-4444-8444-444444444444';

function makeProvider() {
  const threads: Array<Record<string, unknown>> = [];
  const messages: Array<Record<string, unknown>> = [];
  const provider = {
    ProviderType: 'InMemory',
    EntityByName: () => undefined,
    RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
      if (params.EntityName === 'MJ: Inbox Threads') {
        const filter = params.ExtraFilter ?? '';
        return {
          Success: true,
          Results: threads.filter((t) => !filter.includes('ProviderThreadID =') || filter.includes(`'${String(t['ProviderThreadID'])}'`)),
        };
      }
      if (params.EntityName === 'MJ: Inbox Messages') {
        const filter = params.ExtraFilter ?? '';
        if (filter.includes('ProviderMessageID =')) {
          return {
            Success: true,
            Results: messages.filter((m) => filter.includes(`'${String(m['ProviderMessageID'])}'`)),
          };
        }
        return { Success: true, Results: [] };
      }
      return { Success: true, Results: [] };
    }),
    GetEntityObject: vi.fn(async (entityName: string) => {
      const rec: Record<string, unknown> = {
        ID: `rec-${Math.random().toString(36).slice(2, 10)}`,
        Save: vi.fn(async () => {
          if (entityName === 'MJ: Inbox Threads' && !threads.includes(rec)) threads.push(rec);
          if (entityName === 'MJ: Inbox Messages' && !messages.includes(rec)) messages.push(rec);
          return true;
        }),
        GetAll: () => ({ ...rec }),
      };
      return rec;
    }),
  } as unknown as IMetadataProvider;
  return { provider, threads, messages };
}

function makeCtx(provider: IMetadataProvider, syncPolicyJson: string | null = null): InboxChannelProviderContext {
  const user = { ID: USER_ID, Name: 'Alice', Email: 'alice@contoso.com', IsActive: true, UserRoles: [] } as unknown as UserInfo;
  return {
    Provider: provider,
    Principal: { UserID: user.ID, ContextUser: user, RoleIDs: [] },
    ChannelType: {
      ID: CH_SLACK_ID,
      Name: 'Slack',
      DisplayName: 'Slack',
      DriverClass: 'Slack',
      CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: ACCT_ID,
      ChannelTypeID: CH_SLACK_ID,
      OwnerUserID: user.ID,
      UserConnectedAccountID: UCA_SLACK_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Acme Slack',
      AddressOrHandle: 'alice@contoso.com',
      SyncPolicyJSON: syncPolicyJson,
      SyncCursorJSON: null,
      HealthStatus: 'Healthy',
      IsActive: true,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: 'test-hmac-secret-32-bytes-minimum!!',
    InternalDomains: ['contoso.com'],
    MaxSyncLookbackDays: 30,
  };
}

describe('SlackInboxProvider — ChannelSubscriptionConfig & live sync parity', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: UCA_SLACK_ID,
      AccessToken: 'xoxp-test-slack-token',
      ExternalEmail: 'alice@contoso.com',
    } as never);
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('discovers joined public and private channels and gracefully falls back if groups:read is missing', async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/auth.test')) {
        return new Response(JSON.stringify({ ok: true, user_id: 'U_ALICE', user: 'alice', team_id: 'T1', team: 'Acme' }), { status: 200 });
      }
      if (url.includes('/conversations.list') && url.includes('private_channel')) {
        return new Response(JSON.stringify({ ok: false, error: 'missing_scope', needed: 'groups:read' }), { status: 200 });
      }
      if (url.includes('/conversations.list') && url.includes('types=public_channel')) {
        return new Response(
          JSON.stringify({
            ok: true,
            channels: [
              { id: 'C01GEN', name: 'general', is_member: true, is_private: false, num_members: 42 },
              { id: 'C02NOTIN', name: 'other', is_member: false, is_private: false },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const { provider } = makeProvider();
    const slack = new SlackInboxProvider();
    const res = await slack.ListDiscoverableChannels(makeCtx(provider));

    expect(res.Channels).toHaveLength(1);
    expect(res.Channels[0]!.ID).toBe('C01GEN');
    expect(res.Channels[0]!.GroupName).toBe('Acme');
    expect(res.MissingScopes).toEqual(['groups:read']);
    expect(res.WarningMessage).toContain('groups:read');
  });

  it('makes zero Slack API calls when ChannelSubscriptionConfig.Mode is none', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const { provider } = makeProvider();
    const slack = new SlackInboxProvider();
    const policy = JSON.stringify({
      channelSubscription: {
        Mode: 'none',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      },
    });

    const res = await slack.SyncAccount(makeCtx(provider, policy), false);
    expect(res.SyncedThreads).toBe(0);
    expect(res.SyncedMessages).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('syncs subscribed Slack channels via conversations.history + conversations.replies with FilterMode=mentions_and_participating', async () => {
    const requestedChannels: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/auth.test')) {
        return new Response(JSON.stringify({ ok: true, user_id: 'U_ALICE', user: 'Alice', team_id: 'T1', team: 'Acme' }), { status: 200 });
      }
      if (url.pathname.endsWith('/conversations.list')) {
        return new Response(
          JSON.stringify({
            ok: true,
            channels: [
              { id: 'C01ENG', name: 'engineering', is_member: true, is_private: false },
              { id: 'C02NOISY', name: 'alerts-bot', is_member: true, is_private: false },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/conversations.history')) {
        const ch = url.searchParams.get('channel') ?? '';
        requestedChannels.push(ch);
        return new Response(
          JSON.stringify({
            ok: true,
            messages: [
              { ts: '1700000010.000100', user: 'U_BOB', text: 'Unrelated build log' },
              { ts: '1700000020.000100', user: 'U_BOB', text: 'Hey <@U_ALICE> please review PR', reply_count: 1 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/conversations.replies')) {
        return new Response(
          JSON.stringify({
            ok: true,
            messages: [
              { ts: '1700000020.000100', thread_ts: '1700000020.000100', user: 'U_BOB', text: 'Hey <@U_ALICE> please review PR' },
              { ts: '1700000025.000200', thread_ts: '1700000020.000100', user: 'U_ALICE', text: 'On it!' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/users.info')) {
        const uid = url.searchParams.get('user');
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: uid,
              profile: { display_name: uid === 'U_ALICE' ? 'Alice' : 'Bob', email: uid === 'U_ALICE' ? 'alice@contoso.com' : 'bob@contoso.com' },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const { provider, threads, messages } = makeProvider();
    const policy = JSON.stringify({
      channelSubscription: {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: ['C02NOISY'],
        SelectedChannelIDs: [],
        FilterMode: 'mentions_and_participating',
      },
    });
    const slack = new SlackInboxProvider();
    const res = await slack.SyncAccount(makeCtx(provider, policy), false);

    expect(requestedChannels).toEqual(['C01ENG']);
    expect(res.SyncedThreads).toBe(1);
    expect(res.SyncedMessages).toBe(2);
    expect(threads[0]!['ProviderThreadID']).toBe('slack-C01ENG::1700000020.000100');
    expect(messages.map((m) => m['ProviderMessageID'])).toEqual([
      'slack-C01ENG-1700000020.000100',
      'slack-C01ENG-1700000025.000200',
    ]);
    // N1: channelLatestTs MUST advance strictly from conversations.history timestamps (1700000020.000100),
    // never from replies fetched later (1700000025.000200), so concurrent root posts are never skipped.
    const cursor = JSON.parse(res.NextCursorJSON!) as {
      channelLatestTs: Record<string, string>;
      channelActiveRoots?: Record<string, Record<string, string>>;
    };
    expect(cursor.channelLatestTs['C01ENG']).toBe('1700000020.000100');
  });

  it('holds channelLatestTs and saves channelBackfillLatestTs when conversations.history hits page cap (Opus H2), handles thread_broadcast (H4), active-root replies (H3), guest users (M4), and file_share (L7)', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const parentRootTs = `${nowSec - 10_000}.000100`;
    const highTs = `${nowSec - 1_000}.000100`;
    const fileShareTs = `${nowSec - 1_010}.000100`;
    const oldestSweep1Ts = `${nowSec - 1_400}.000100`;
    const backfillDrainedTs = `${nowSec - 1_500}.000100`;
    const priorLatestTs = `${nowSec - 2_000}.000000`;
    const lateReplyTs = `${nowSec - 100}.000100`;

    let sweep = 1;
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/auth.test')) {
        return new Response(JSON.stringify({ ok: true, user_id: 'U_ALICE', user: 'Alice', team_id: 'T1', team: 'Acme' }), { status: 200 });
      }
      if (url.pathname.endsWith('/conversations.list')) {
        return new Response(
          JSON.stringify({
            ok: true,
            channels: [{ id: 'C01ENG', name: 'engineering', is_member: true, is_private: false, is_shared: false }],
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/conversations.history')) {
        if (sweep === 1) {
          // Simulate hitting the 5-page cap with has_more=true on every page
          const cursorParam = url.searchParams.get('cursor') ?? 'p0';
          const pageNum = Number.parseInt(cursorParam.replace('p', ''), 10) || 0;
          const baseTs = nowSec - 1_000 - pageNum * 100;
          const msgs =
            pageNum === 0
              ? [
                  // thread_broadcast reply referencing an older parent root (H4)
                  {
                    ts: highTs,
                    thread_ts: parentRootTs,
                    subtype: 'thread_broadcast',
                    user: 'U_GUEST',
                    text: 'Broadcasting reply to channel',
                  },
                  // file_share with empty text (L7)
                  {
                    ts: fileShareTs,
                    subtype: 'file_share',
                    user: 'U_BOB',
                    text: '',
                    files: [{ title: 'Q4-Roadmap.pdf' }],
                  },
                ]
              : [{ ts: `${baseTs}.000100`, user: 'U_BOB', text: `Page ${pageNum} message` }];
          return new Response(
            JSON.stringify({
              ok: true,
              messages: msgs,
              has_more: true,
              response_metadata: { next_cursor: `p${pageNum + 1}` },
            }),
            { status: 200 },
          );
        }
        // Sweep 2 drains the remaining backfill window (latest = oldest from sweep 1) with has_more=false
        return new Response(
          JSON.stringify({
            ok: true,
            messages: [{ ts: backfillDrainedTs, user: 'U_BOB', text: 'Backfill drained message' }],
            has_more: false,
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/conversations.replies')) {
        const rootTs = url.searchParams.get('ts');
        if (rootTs === parentRootTs && sweep === 1) {
          return new Response(
            JSON.stringify({
              ok: true,
              messages: [
                { ts: parentRootTs, thread_ts: parentRootTs, user: 'U_BOB', text: 'Original parent root' },
                { ts: highTs, thread_ts: parentRootTs, subtype: 'thread_broadcast', user: 'U_GUEST', text: 'Broadcasting reply to channel' },
              ],
            }),
            { status: 200 },
          );
        }
        if (rootTs === parentRootTs && sweep === 2) {
          // New reply arrives on older tracked root in sweep 2 (H3)
          return new Response(
            JSON.stringify({
              ok: true,
              messages: [
                { ts: parentRootTs, thread_ts: parentRootTs, user: 'U_BOB', text: 'Original parent root' },
                { ts: lateReplyTs, thread_ts: parentRootTs, user: 'U_BOB', text: 'New reply on tracked thread!' },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true, messages: [] }), { status: 200 });
      }
      if (url.pathname.endsWith('/users.info')) {
        const uid = url.searchParams.get('user');
        if (uid === 'U_GUEST') {
          return new Response(
            JSON.stringify({
              ok: true,
              user: { id: 'U_GUEST', team_id: 'T1', is_restricted: true, profile: { display_name: 'External Guest', email: 'guest@partner.com' } },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: uid, team_id: 'T1', is_restricted: false, profile: { display_name: 'Bob', email: 'bob@contoso.com' } },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const { provider, threads, messages } = makeProvider();
    const policy = JSON.stringify({
      channelSubscription: {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      },
    });
    const slack = new SlackInboxProvider();

    const ctx1 = makeCtx(provider, policy);
    ctx1.Account.SyncCursorJSON = JSON.stringify({ channelLatestTs: { C01ENG: priorLatestTs } });
    const res1 = await slack.SyncAccount(ctx1, false);

    // H2: channelLatestTs must stay at priorLatestTs while channelBackfillLatestTs + channelPendingHighTs are stored
    const c1 = JSON.parse(res1.NextCursorJSON!) as {
      channelLatestTs: Record<string, string>;
      channelBackfillLatestTs?: Record<string, string>;
      channelPendingHighTs?: Record<string, string>;
    };
    expect(c1.channelLatestTs['C01ENG']).toBe(priorLatestTs);
    expect(c1.channelBackfillLatestTs?.['C01ENG']).toBe(oldestSweep1Ts);
    expect(c1.channelPendingHighTs?.['C01ENG']).toBe(highTs);

    // H4: thread_broadcast attached to parent root, NOT orphan broadcast ts
    expect(threads.some((t) => t['ProviderThreadID'] === `slack-C01ENG::${parentRootTs}`)).toBe(true);
    expect(threads.some((t) => t['ProviderThreadID'] === `slack-C01ENG::${highTs}`)).toBe(false);

    // L7: file_share with empty text synthesized fallback text
    expect(messages.some((m) => String(m['BodyPlainText'] ?? '').includes('Q4-Roadmap.pdf'))).toBe(true);

    // M4: guest user thread marked external even though channel is_shared=false
    const broadcastThread = threads.find((t) => t['ProviderThreadID'] === `slack-C01ENG::${parentRootTs}`);
    expect(broadcastThread?.['IsExternalAudience']).toBe(true);

    // Sweep 2 finishes backfill -> advances channelLatestTs to pending high AND catches late reply (H3)
    sweep = 2;
    const ctx2 = makeCtx(provider, policy);
    ctx2.Account.SyncCursorJSON = res1.NextCursorJSON ?? null;
    const res2 = await slack.SyncAccount(ctx2, false);
    const c2 = JSON.parse(res2.NextCursorJSON!) as {
      channelLatestTs: Record<string, string>;
      channelBackfillLatestTs?: Record<string, string>;
    };
    expect(c2.channelLatestTs['C01ENG']).toBe(highTs);
    expect(c2.channelBackfillLatestTs).toBeUndefined();
    expect(messages.some((m) => m['ProviderMessageID'] === `slack-C01ENG-${lateReplyTs}`)).toBe(true);
  });

  it('reports missing Slack channels:read as Reauth Required rather than Entra AdminConsentRequired (Opus L6)', async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/auth.test')) {
        return new Response(JSON.stringify({ ok: true, user_id: 'U_ALICE', user: 'Alice', team_id: 'T1', team: 'Acme' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false, error: 'missing_scope', needed: 'channels:read' }), { status: 200 });
    }) as typeof fetch;

    const { provider } = makeProvider();
    const policy = JSON.stringify({
      channelSubscription: {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      },
    });
    const slack = new SlackInboxProvider();
    const res = await slack.SyncAccount(makeCtx(provider, policy), false);
    expect(res.AdminConsentRequired).toBeUndefined();
    expect(res.ErrorHealthStatus).toBe('Reauth Required');
    expect(res.MissingScopes).toEqual(['channels:read']);
  });

  it('rotates through all tracked active roots beyond the top 10 across consecutive sweeps (Opus N2)', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const activeRoots: Record<string, string> = {};
    for (let i = 1; i <= 15; i++) {
      const rootTs = `${nowSec - 10_000 + i * 10}.000100`;
      activeRoots[rootTs] = rootTs;
    }
    const polledRoots: string[] = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/auth.test')) {
        return new Response(JSON.stringify({ ok: true, user_id: 'U_ALICE', user: 'Alice', team_id: 'T1', team: 'Acme' }), { status: 200 });
      }
      if (url.pathname.endsWith('/conversations.list')) {
        return new Response(
          JSON.stringify({
            ok: true,
            channels: [{ id: 'C01ENG', name: 'engineering', is_member: true, is_private: false }],
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/conversations.history')) {
        return new Response(JSON.stringify({ ok: true, messages: [], has_more: false }), { status: 200 });
      }
      if (url.pathname.endsWith('/conversations.replies')) {
        const ts = url.searchParams.get('ts') ?? '';
        polledRoots.push(ts);
        return new Response(JSON.stringify({ ok: true, messages: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const { provider } = makeProvider();
    const policy = JSON.stringify({
      channelSubscription: {
        Mode: 'all_except_suppressed',
        SuppressedChannelIDs: [],
        SelectedChannelIDs: [],
        FilterMode: 'all_messages',
      },
    });
    const slack = new SlackInboxProvider();

    // Sweep 1 polls roots 1..10, sweep 2 rotates to roots 11..15 (plus wraps)
    const ctx1 = makeCtx(provider, policy);
    ctx1.Account.SyncCursorJSON = JSON.stringify({
      channelLatestTs: { C01ENG: `${nowSec - 500}.000000` },
      channelActiveRoots: { C01ENG: activeRoots },
    });
    const res1 = await slack.SyncAccount(ctx1, false);
    expect(polledRoots).toHaveLength(10);

    const ctx2 = makeCtx(provider, policy);
    ctx2.Account.SyncCursorJSON = res1.NextCursorJSON ?? null;
    await slack.SyncAccount(ctx2, false);

    // Every single one of the 15 tracked active roots was polled across 2 sweeps
    const uniquePolled = new Set(polledRoots);
    expect(uniquePolled.size).toBe(15);
  });
});
