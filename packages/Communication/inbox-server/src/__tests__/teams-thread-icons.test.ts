import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { InboxService, ValidateSafeThreadIconUrl } from '../engine/inbox-service.js';

const HMAC_SECRET = 'test-teams-icon-hmac-secret-0123456789abcdef';
const USER_A = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Alex', Email: 'alex.morgan@northstar.example' } as UserInfo;
const USER_B = { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'Claire', Email: 'claire@northstar.example' } as UserInfo;
const ACCT_CHANNELS_ID = '11111111-1111-4111-8111-111111111111';
const ACCT_CHAT_ID = '22222222-2222-4222-8222-222222222222';
const CT_CHANNELS_ID = '33333333-3333-4333-8333-333333333333';
const CT_CHAT_ID = '44444444-4444-4444-8444-444444444444';
const CONNECTED_ACCT_ID = '55555555-5555-4555-8555-555555555555';

// Valid 8-byte PNG signature header
const SAMPLE_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
// Valid JPEG header
const SAMPLE_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

describe('Teams Thread/Channel Custom Icon Resolution (server-side fail-soft & cached)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('ValidateSafeThreadIconUrl', () => {
    it('accepts safe https:// URLs and raster base64 data URLs while rejecting unsafe schemes and SVGs', () => {
      expect(ValidateSafeThreadIconUrl('https://cdn.example.com/team-logo.png')).toBe(
        'https://cdn.example.com/team-logo.png',
      );
      const validDataUrl = `data:image/png;base64,${Buffer.from(SAMPLE_PNG_BYTES).toString('base64')}`;
      expect(ValidateSafeThreadIconUrl(validDataUrl)).toBe(validDataUrl);
      expect(ValidateSafeThreadIconUrl('http://insecure.example.com/logo.png')).toBeNull();
      expect(ValidateSafeThreadIconUrl('javascript:alert(1)')).toBeNull();
      expect(ValidateSafeThreadIconUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull();
      expect(ValidateSafeThreadIconUrl('')).toBeNull();
      expect(ValidateSafeThreadIconUrl(null)).toBeNull();
    });
  });

  describe('InboxService.GetTeamsThreadIcon', () => {
    function setupService(driverClass: 'TeamsDelegatedChannels' | 'TeamsDelegatedChat', accountId: string) {
      const svc = new InboxService({ HmacSecret: HMAC_SECRET });
      const channelTypeId = driverClass === 'TeamsDelegatedChannels' ? CT_CHANNELS_ID : CT_CHAT_ID;
      vi.spyOn(svc as unknown as { loadAccount: () => Promise<unknown> }, 'loadAccount').mockResolvedValue({
        ID: accountId,
        ChannelTypeID: channelTypeId,
        IsActive: true,
        UserConnectedAccountID: CONNECTED_ACCT_ID,
      });
      vi.spyOn(svc as unknown as { loadChannelType: () => Promise<unknown> }, 'loadChannelType').mockResolvedValue({
        ID: channelTypeId,
        DriverClass: driverClass,
        IsActive: true,
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        Provider: 'Microsoft Graph',
        TypeID: '66666666-6666-4666-8666-666666666666',
        ConnectedAccountID: CONNECTED_ACCT_ID,
        ExternalEmail: 'alex.morgan@northstar.example',
        AccessToken: 'delegated-graph-token',
        ExpiresAt: new Date(Date.now() + 3_600_000),
      });
      return svc;
    }

    it('fetches GET /teams/{teamId}/photos/48x48/$value first (falling back to /photo/$value on 404), caches per user+account, deduplicates concurrent fetches, and isolates users', async () => {
      const fetchUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        fetchUrls.push(String(input));
        return new Response(SAMPLE_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
      }) as typeof fetch;

      const svc = setupService('TeamsDelegatedChannels', ACCT_CHANNELS_ID);
      const provider = {} as IMetadataProvider;

      // 3 concurrent calls for the same user + team deduplicate into ONE compact 48x48 Graph request
      const results = await Promise.all([
        svc.GetTeamsThreadIcon(provider, USER_A, { AccountID: ACCT_CHANNELS_ID, TeamID: 'team-mj-core' }),
        svc.GetTeamsThreadIcon(provider, USER_A, { AccountID: ACCT_CHANNELS_ID, TeamID: 'team-mj-core' }),
        svc.GetTeamsThreadIcon(provider, USER_A, { AccountID: ACCT_CHANNELS_ID, TeamID: 'team-mj-core' }),
      ]);
      expect(results.every((r) => r.Success && r.DataUrl?.startsWith('data:image/png;base64,'))).toBe(true);
      expect(fetchUrls).toHaveLength(1);
      expect(fetchUrls[0]).toBe('https://graph.microsoft.com/v1.0/teams/team-mj-core/photos/48x48/$value');

      // Second sequential call hits cache with zero extra Graph requests
      const cachedRes = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-mj-core',
      });
      expect(cachedRes.Cached).toBe(true);
      expect(cachedRes.DataUrl).toBe(results[0]!.DataUrl);
      expect(fetchUrls).toHaveLength(1);

      // User B MUST NOT read User A's cached icon (strict user isolation)
      const userBRes = await svc.GetTeamsThreadIcon(provider, USER_B, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-mj-core',
      });
      expect(userBRes.Cached).toBe(false);
      expect(userBRes.DataUrl).toBe(results[0]!.DataUrl);
      expect(fetchUrls).toHaveLength(2);
    });

    it('falls back to /photo/$value on 404 from /photos/48x48/$value, negative-caches 404/403, and applies short backoff cache on 429/500 to prevent retry storms', async () => {
      const fetchUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchUrls.push(url);
        if (url.includes('team-fallback-only') && url.includes('/photos/48x48/')) {
          return new Response('Not Found', { status: 404 });
        }
        if (url.includes('team-fallback-only') && url.includes('/photo/$value')) {
          return new Response(SAMPLE_JPEG_BYTES, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        }
        if (url.includes('team-400-sized') && url.includes('/photos/48x48/')) {
          return new Response('Bad Request', { status: 400 });
        }
        if (url.includes('team-400-sized') && url.includes('/photo/$value')) {
          return new Response(SAMPLE_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (url.includes('team-no-photo')) return new Response('Not Found', { status: 404 });
        if (url.includes('team-forbidden')) return new Response('Forbidden', { status: 403 });
        if (url.includes('team-throttled')) {
          return new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '30' } });
        }
        if (url.includes('team-flaky')) {
          return new Response('Server Error', { status: 500 });
        }
        return new Response('Method Not Allowed', { status: 405 });
      }) as typeof fetch;

      const svc = setupService('TeamsDelegatedChannels', ACCT_CHANNELS_ID);
      const provider = {} as IMetadataProvider;

      // 48x48 returns 404 -> falls back cleanly to /photo/$value and caches JPEG
      const fallbackRes = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-fallback-only',
      });
      expect(fallbackRes.Success).toBe(true);
      expect(fallbackRes.DataUrl).toMatch(/^data:image\/jpeg;base64,/);

      // 48x48 returns 400 (unsupported sized path on /teams) -> falls back cleanly to /photo/$value and caches PNG
      const fallback400Res = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-400-sized',
      });
      expect(fallback400Res.Success).toBe(true);
      expect(fallback400Res.DataUrl).toMatch(/^data:image\/png;base64,/);

      // 404 on both -> fail soft + negative cache
      const miss1 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-no-photo',
      });
      expect(miss1).toEqual({ Success: true, DataUrl: null, Cached: false });
      const callsAfterMiss1 = fetchUrls.length;
      const miss2 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-no-photo',
      });
      expect(miss2).toEqual({ Success: true, DataUrl: null, Cached: true });
      expect(fetchUrls.length).toBe(callsAfterMiss1);

      // 403 (missing scope) -> fail soft + negative cache
      const forbidden1 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-forbidden',
      });
      expect(forbidden1).toEqual({ Success: true, DataUrl: null, Cached: false });
      const forbidden2 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-forbidden',
      });
      expect(forbidden2).toEqual({ Success: true, DataUrl: null, Cached: true });

      // 429 -> fail soft + negative-cached for Retry-After backoff window (zero immediate retry storm!)
      const throttled1 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-throttled',
      });
      expect(throttled1).toEqual({ Success: true, DataUrl: null, Cached: false });
      const callsAfter429 = fetchUrls.length;
      const throttled2 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-throttled',
      });
      expect(throttled2).toEqual({ Success: true, DataUrl: null, Cached: true });
      expect(fetchUrls.length).toBe(callsAfter429);

      // 500 -> fail soft + short transient backoff cache (prevents retry storms during Graph outages)
      const flaky1 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-flaky',
      });
      expect(flaky1).toEqual({ Success: true, DataUrl: null, Cached: false });
      const callsAfter500 = fetchUrls.length;
      const flaky2 = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-flaky',
      });
      expect(flaky2).toEqual({ Success: true, DataUrl: null, Cached: true });
      expect(fetchUrls.length).toBe(callsAfter500);
    });

    it('rejects path-traversal segments and unsupported content types cleanly without throwing', async () => {
      const fetchSpy = vi.fn(async () => new Response('<svg></svg>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }));
      globalThis.fetch = fetchSpy as typeof fetch;

      const svc = setupService('TeamsDelegatedChannels', ACCT_CHANNELS_ID);
      const provider = {} as IMetadataProvider;

      // Path traversal must never issue a Graph request
      const badSeg = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: '../users/admin',
      });
      expect(badSeg).toEqual({ Success: true, DataUrl: null });
      expect(fetchSpy).not.toHaveBeenCalled();

      // SVG response must be rejected and negative-cached as null
      const svgRes = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHANNELS_ID,
        TeamID: 'team-svg',
      });
      expect(svgRes).toEqual({ Success: true, DataUrl: null, Cached: false });
    });

    it('fetches Teams Group Chat photo via GET /chats/{chatId}/photo/$value and fails soft cleanly on 404', async () => {
      const fetchUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchUrls.push(url);
        if (url.includes('19%3Achat-with-logo')) {
          return new Response(SAMPLE_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;

      const svc = setupService('TeamsDelegatedChat', ACCT_CHAT_ID);
      const provider = {} as IMetadataProvider;

      const withLogo = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHAT_ID,
        ChatID: '19:chat-with-logo@thread.v2',
      });
      expect(withLogo.Success).toBe(true);
      expect(withLogo.DataUrl).toMatch(/^data:image\/png;base64,/);
      expect(fetchUrls[0]).toBe(
        'https://graph.microsoft.com/v1.0/chats/19%3Achat-with-logo%40thread.v2/photos/48x48/$value',
      );

      const withoutLogo = await svc.GetTeamsThreadIcon(provider, USER_A, {
        AccountID: ACCT_CHAT_ID,
        ChatID: '19:chat-no-logo@thread.v2',
      });
      expect(withoutLogo).toEqual({ Success: true, DataUrl: null, Cached: false });
    });
  });

  describe('Summary batch enrichment (Teams channels + group chats, skipping 1:1 DMs)', () => {
    it('hydrates ChannelIconUrl and ThreadAvatarUrl on Teams Channel & Group Chat summaries while skipping 1:1 DMs', async () => {
      const svc = new InboxService({ HmacSecret: HMAC_SECRET });
      const getIconSpy = vi.spyOn(svc, 'GetTeamsThreadIcon').mockImplementation(async (_p, _u, input) => {
        if (input.TeamID === 'team-northstar') {
          return { Success: true, DataUrl: `data:image/png;base64,${Buffer.from(SAMPLE_PNG_BYTES).toString('base64')}`, Cached: false };
        }
        if (input.ChatID === '19:group-chat@thread.v2') {
          return { Success: true, DataUrl: `data:image/jpeg;base64,${Buffer.from(SAMPLE_JPEG_BYTES).toString('base64')}`, Cached: false };
        }
        return { Success: true, DataUrl: null, Cached: false };
      });

      const { UUIDMap } = await import('@memberjunction/global');
      const threads = [
        { ID: 't-ch-1', AccountID: ACCT_CHANNELS_ID, ProviderThreadID: 'teams-channel-team-northstar::19:ch1::root1' },
        { ID: 't-ch-2', AccountID: ACCT_CHANNELS_ID, ProviderThreadID: 'teams-channel-team-northstar::19:ch2::root2' },
        { ID: 't-grp-1', AccountID: ACCT_CHAT_ID, ProviderThreadID: 'teams-19:group-chat@thread.v2' },
        { ID: 't-dm-1', AccountID: ACCT_CHAT_ID, ProviderThreadID: 'teams-19:dm-chat@unq.gbl.spaces' },
      ];
      const summaries = threads.map((t) => ({ ThreadID: t.ID }));
      const messagesByThread = new UUIDMap<Array<{ MetadataJSON?: string | null }>>();
      messagesByThread.Set('t-ch-1', [{ MetadataJSON: JSON.stringify({ teamsTeamId: 'team-northstar' }) }]);
      messagesByThread.Set('t-ch-2', [{ MetadataJSON: JSON.stringify({ teamsTeamId: 'team-northstar' }) }]);
      messagesByThread.Set('t-grp-1', [{ MetadataJSON: JSON.stringify({ teamsChatId: '19:group-chat@thread.v2', chatType: 'group' }) }]);
      messagesByThread.Set('t-dm-1', [{ MetadataJSON: JSON.stringify({ teamsChatId: '19:dm-chat@unq.gbl.spaces', chatType: 'oneOnOne' }) }]);

      const provenanceByAccount = new UUIDMap<{ ChannelDriverClass: string }>();
      provenanceByAccount.Set(ACCT_CHANNELS_ID, { ChannelDriverClass: 'TeamsDelegatedChannels' });
      provenanceByAccount.Set(ACCT_CHAT_ID, { ChannelDriverClass: 'TeamsDelegatedChat' });

      await (
        svc as unknown as {
          enrichThreadSummariesWithTeamsIcons: (
            p: IMetadataProvider,
            u: UserInfo,
            th: unknown[],
            su: Array<{ ThreadID: string; ChannelIconUrl?: string | null; ThreadAvatarUrl?: string | null }>,
            m: unknown,
            pr: unknown,
          ) => Promise<void>;
        }
      ).enrichThreadSummariesWithTeamsIcons({} as IMetadataProvider, USER_A, threads, summaries, messagesByThread, provenanceByAccount);

      // Deduplicated: two channels in the same team triggered only ONE Team icon fetch, plus ONE group chat fetch (0 for 1:1 DM!)
      expect(getIconSpy).toHaveBeenCalledTimes(2);
      expect(summaries[0]).toMatchObject({
        ChannelIconUrl: expect.stringMatching(/^data:image\/png;base64,/),
        ThreadAvatarUrl: expect.stringMatching(/^data:image\/png;base64,/),
      });
      expect(summaries[1]).toMatchObject({
        ChannelIconUrl: summaries[0]?.ChannelIconUrl,
        ThreadAvatarUrl: summaries[0]?.ThreadAvatarUrl,
      });
      expect(summaries[2]).toMatchObject({
        ChannelIconUrl: expect.stringMatching(/^data:image\/jpeg;base64,/),
        ThreadAvatarUrl: expect.stringMatching(/^data:image\/jpeg;base64,/),
      });
      // 1:1 DM stays icon-less so clients render the peer's profile avatar
      expect((summaries[3] as { ChannelIconUrl?: string }).ChannelIconUrl).toBeUndefined();
    });
  });
});
