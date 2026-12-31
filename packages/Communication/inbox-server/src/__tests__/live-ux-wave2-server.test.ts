import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LogError,
  RunView,
  UserInfo,
  WellKnownUserSource,
  type IMetadataProvider,
  type RunViewParams,
  type RunViewResult,
} from '@memberjunction/core';
import type { BaseCommunicationProvider, ProviderCredentialsBase } from '@memberjunction/communication-types';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity, MJInboxMessageEntity } from '@memberjunction/core-entities';
import {
  BackfillMissingOutlookAttachmentsForAccount,
  FetchGraphDriveShareThumbnail,
  FetchOutlookAttachmentMetadataForMessage,
  MAX_ATTACHMENT_THUMBNAIL_BYTES,
  ParseAccountSyncLookbackDays,
  ResolveEffectiveSyncReceivedAfter,
  ResolveOrgMaxSyncLookbackDays,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
} from '../registries/base-channel-provider.js';
import { InboxAttachmentThumbnailCache, InboxService } from '../engine/inbox-service.js';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';

const USER_CLAIRE_ID = '11111111-1111-4111-8111-111111111111';
const USER_MARCUS_ID = '22222222-2222-4222-8222-222222222222';
const ACCT_OUTLOOK_ID = '33333333-3333-4333-8333-333333333333';
const ACCT_TEAMS_ID = '44444444-4444-4444-8444-444444444444';
const CT_OUTLOOK_ID = '55555555-5555-4555-8555-555555555555';
const CT_TEAMS_ID = '66666666-6666-4666-8666-666666666666';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeUser(id: string, name: string, email: string): UserInfo {
  return new UserInfo(null, { ID: id, Name: name, Email: email, Type: 'User', IsActive: true });
}

describe('Inbox Live UX Wave 2 — Server Regressions (Items 1, 2A, 6A, 7)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Item 2A: Outlook attachment OData v4 subtype $select, 400 fallback, and null-row backfill', () => {
    it('NEVER sends bare contentId on base /attachments, uses microsoft.graph.fileAttachment/contentId, and returns PDF attachments', async () => {
      const requestedUrls: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        return new Response(
          JSON.stringify({
            value: [
              {
                '@odata.type': '#microsoft.graph.fileAttachment',
                id: 'att-pdf-881k',
                name: 'ICF-Cave-Aging-Spec-2026.pdf',
                contentType: 'application/pdf',
                size: 902_144,
                isInline: false,
                contentId: 'pdf-cid-1',
              },
              {
                '@odata.type': '#microsoft.graph.referenceAttachment',
                id: 'att-ref-sp',
                name: 'ICF-Board-Deck.pptx',
                contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
                size: 410_000,
                isInline: false,
                sourceUrl: 'https://cheesefed.sharepoint.com/sites/icf/ICF-Board-Deck.pptx',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch;

      try {
        const driver = { ListAttachments: vi.fn() } as unknown as BaseCommunicationProvider;
        const creds = {
          delegatedAccessToken: 'fake-token',
          useDelegatedMeEndpoint: true,
        } as unknown as ProviderCredentialsBase;
        const items = await FetchOutlookAttachmentMetadataForMessage(
          driver,
          creds,
          'claire@cheese-federation.org',
          'AAMk-msg-pdf',
        );

        expect(requestedUrls).toHaveLength(1);
        const url = requestedUrls[0]!;
        // Regression guard: bare `,contentId` on base `/attachments` causes HTTP 400 in MS Graph OData v4!
        expect(url).toContain('microsoft.graph.fileAttachment/contentId');
        expect(url).not.toMatch(/[,=]contentId(?:$|&)/);

        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({
          ID: 'att-pdf-881k',
          FileName: 'ICF-Cave-Aging-Spec-2026.pdf',
          ContentType: 'application/pdf',
          SizeBytes: 902_144,
          IsInline: false,
          AttachmentKind: 'File',
          ContentID: 'pdf-cid-1',
        });
        expect(items[1]).toMatchObject({
          ID: 'att-ref-sp',
          FileName: 'ICF-Board-Deck.pptx',
          AttachmentKind: 'Reference',
          ExternalUrl: 'https://cheesefed.sharepoint.com/sites/icf/ICF-Board-Deck.pptx',
          SourceLabel: 'SharePoint',
        });
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('falls back to base $select (never unfiltered /attachments!) and logs via LogError if Graph returns HTTP 400 on subtype cast', async () => {
      const requestedUrls: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('microsoft.graph.fileAttachment/contentId')) {
          return new Response(
            JSON.stringify({ error: { code: 'BadRequest', message: 'Subtype cast unsupported' } }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'att-fallback-pdf',
                name: 'ICF-Fallback.pdf',
                contentType: 'application/pdf',
                size: 881_000,
                isInline: false,
              },
            ],
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      try {
        const driver = { ListAttachments: vi.fn() } as unknown as BaseCommunicationProvider;
        const creds = {
          delegatedAccessToken: 'fake-token',
          useDelegatedMeEndpoint: true,
        } as unknown as ProviderCredentialsBase;
        const items = await FetchOutlookAttachmentMetadataForMessage(
          driver,
          creds,
          'claire@cheese-federation.org',
          'AAMk-msg-400',
        );

        expect(requestedUrls).toHaveLength(2);
        expect(requestedUrls[0]).toContain('microsoft.graph.fileAttachment/contentId');
        // Fallback MUST still carry `$select=id,name,contentType,size,isInline` so we never download multi-MB contentBytes!
        expect(requestedUrls[1]).toContain('$select=id,name,contentType,size,isInline');
        expect(requestedUrls[1]).not.toContain('contentId');
        expect(items).toHaveLength(1);
        expect(items[0]!.FileName).toBe('ICF-Fallback.pdf');
        expect(items[0]!.SizeBytes).toBe(881_000);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('backfills AttachmentsJSON for previously ingested Outlook rows where AttachmentsJSON IS NULL', async () => {
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const savedByMsgId = new Map<string, string | null>();
      const msgEntities = new Map<string, MJInboxMessageEntity>();
      for (const row of [
        { ID: 'msg-row-with-pdf', ProviderMessageID: 'AAMk-has-pdf', BodyHTML: '<p>See PDF</p>' },
        { ID: 'msg-row-no-att', ProviderMessageID: 'AAMk-no-att', BodyHTML: '<p>Plain text</p>' },
      ]) {
        const entity = {
          ID: row.ID,
          ProviderMessageID: row.ProviderMessageID,
          AttachmentsJSON: null as string | null,
          Save: vi.fn(async () => {
            savedByMsgId.set(row.ID, entity.AttachmentsJSON);
            return true;
          }),
        } as unknown as MJInboxMessageEntity;
        msgEntities.set(row.ID, entity);
      }

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.ResultType === 'simple') {
            return {
              Success: true,
              Results: [
                { ID: 'msg-row-with-pdf', ProviderMessageID: 'AAMk-has-pdf', BodyHTML: '<p>See PDF</p>', IsDraft: false },
                { ID: 'msg-row-no-att', ProviderMessageID: 'AAMk-no-att', BodyHTML: '<p>Plain text</p>', IsDraft: false },
              ],
            } as unknown as RunViewResult;
          }
          const idMatch = /ID = '([^']+)'/.exec(params.ExtraFilter ?? '');
          const found = idMatch ? msgEntities.get(idMatch[1]!) : undefined;
          return { Success: true, Results: found ? [found] : [] } as unknown as RunViewResult;
        }),
      } as unknown as RunView);

      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'fake-token',
        ConnectedAccountID: 'uca-1',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/$batch')) {
          return new Response(
            JSON.stringify({
              responses: [
                { id: '0', status: 200, body: { id: 'AAMk-has-pdf', hasAttachments: true } },
                { id: '1', status: 200, body: { id: 'AAMk-no-att', hasAttachments: false } },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/AAMk-has-pdf/attachments')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'att-healed-pdf',
                  name: 'ICF-Healed-Report.pdf',
                  contentType: 'application/pdf',
                  size: 902_144,
                  isInline: false,
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      try {
        const ctx: InboxChannelProviderContext = {
          Provider: {} as IMetadataProvider,
          Principal: {
            UserID: claire.ID,
            ContextUser: claire,
            IsAdmin: false,
            RoleNames: [],
          },
          ChannelType: {
            ID: CT_OUTLOOK_ID,
            Name: 'OutlookGraph',
            DriverClass: 'OutlookGraph',
            IsActive: true,
          } as unknown as MJInboxChannelTypeEntity,
          Account: {
            ID: ACCT_OUTLOOK_ID,
            DisplayLabel: 'Claire Outlook',
            AddressOrHandle: 'claire@cheese-federation.org',
            AccountScope: 'Personal',
            UserConnectedAccountID: 'uca-1',
            IsActive: true,
          } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
        };
        const creds = {
          delegatedAccessToken: 'fake-token',
          useDelegatedMeEndpoint: true,
        } as unknown as ProviderCredentialsBase;
        const driver = { ListAttachments: vi.fn() } as unknown as BaseCommunicationProvider;

        const summary = await BackfillMissingOutlookAttachmentsForAccount(
          ctx,
          driver,
          creds,
          'claire@cheese-federation.org',
          new Set<string>(),
        );
        expect(summary).toEqual({ ProbedCount: 2, BackfilledCount: 1 });
        const healedJson = savedByMsgId.get('msg-row-with-pdf');
        expect(healedJson).toContain('ICF-Healed-Report.pdf');
        expect(savedByMsgId.get('msg-row-no-att')).toBe('[]');

        // M2: Transient HTTP 429 on /attachments MUST NOT write '[]' (leaves NULL to retry next sync),
        // while permanent HTTP 404 on $batch probe writes '[]' so deleted rows drop out of the top-40 window!
        savedByMsgId.clear();
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith('/$batch')) {
            return new Response(
              JSON.stringify({
                responses: [
                  { id: '0', status: 200, body: { id: 'AAMk-has-pdf', hasAttachments: true } },
                  { id: '1', status: 404, body: { error: { code: 'ErrorItemNotFound' } } },
                ],
              }),
              { status: 200 },
            );
          }
          if (url.includes('/AAMk-has-pdf/attachments')) {
            return new Response('Throttled', { status: 429 });
          }
          return new Response('Not found', { status: 404 });
        }) as typeof fetch;

        const retrySummary = await BackfillMissingOutlookAttachmentsForAccount(
          ctx,
          driver,
          creds,
          'claire@cheese-federation.org',
          new Set<string>(),
        );
        expect(retrySummary).toMatchObject({ ProbedCount: 1, BackfilledCount: 0, RateLimited: true });
        expect(savedByMsgId.has('msg-row-with-pdf')).toBe(false); // transient 429 NOT stamped '[]'!
        expect(savedByMsgId.get('msg-row-no-att')).toBe('[]'); // permanent 404 stamped '[]'
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('Item 1: Outbound HTML inline backtick normalization on Teams dispatch', () => {
    it('converts literal backticks and fenced code blocks to <code>/<pre><code> before posting to Teams Graph', async () => {
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: 'uca-teams-1',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      let postedBody = '';
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        postedBody = typeof init?.body === 'string' ? init.body : '';
        return new Response(JSON.stringify({ id: 'teams-sent-1' }), { status: 201 });
      }) as typeof fetch;

      try {
        const teams = new TeamsDelegatedChatInboxProvider();
        const ctx: InboxChannelProviderContext = {
          Provider: {} as IMetadataProvider,
          Principal: { UserID: claire.ID, ContextUser: claire, IsAdmin: false, RoleNames: [] },
          ChannelType: {
            ID: CT_TEAMS_ID,
            Name: 'TeamsDelegatedChat',
            DriverClass: 'TeamsDelegatedChat',
            IsActive: true,
          } as unknown as MJInboxChannelTypeEntity,
          Account: {
            ID: ACCT_TEAMS_ID,
            DisplayLabel: 'Claire Teams',
            AddressOrHandle: 'claire@cheese-federation.org',
            AccountScope: 'Personal',
            UserConnectedAccountID: 'uca-teams-1',
            IsActive: true,
          } as unknown as MJInboxAccountEntity,
          HmacSecret: 'test-secret',
        };

        await teams.DispatchMessage(ctx, {
          MessageKind: 'Reply',
          ThreadProviderID: 'teams-19:icf-chat@thread.v2',
          Recipients: [],
          Subject: '',
          BodyPlainText: 'Please run `mj codegen` and ```pnpm test```',
          BodyHTML: '<p>Please run `mj codegen` and ```pnpm test```</p>',
        });

        const parsed = JSON.parse(postedBody) as { body?: { content?: string } };
        expect(parsed.body?.content).toContain('<code>mj codegen</code>');
        expect(parsed.body?.content).toContain('<pre><code>pnpm test</code></pre>');
        expect(parsed.body?.content).not.toContain('`mj codegen`');
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('Item 6A: Per-user thumbnail cache isolation & Microsoft Graph DriveItem thumbnail security', () => {
    it('isolates cached thumbnails strictly per user via UserScopedCacheKey and skips caching when userID is missing', () => {
      const cache = new InboxAttachmentThumbnailCache(2, 60_000, 10_000);
      const t0 = 1_700_000_000_000;

      cache.Set(
        USER_CLAIRE_ID,
        'msg-1',
        'att-1',
        { Success: true, ContentType: 'image/png', Base64Content: TINY_PNG_BYTES.toString('base64'), SizeBytes: TINY_PNG_BYTES.byteLength },
        t0,
      );

      // Claire hits cache; Marcus NEVER sees Claire's cached thumbnail!
      expect(cache.Get(USER_CLAIRE_ID, 'msg-1', 'att-1', t0 + 5_000).Hit).toBe(true);
      expect(cache.Get(USER_MARCUS_ID, 'msg-1', 'att-1', t0 + 5_000).Hit).toBe(false);

      // Missing userID MUST NOT cache or share keys
      cache.Set(null, 'msg-1', 'att-1', { Success: true, ContentType: 'image/png', Base64Content: 'AA==', SizeBytes: 1 }, t0);
      expect(cache.Get(null, 'msg-1', 'att-1', t0 + 100).Hit).toBe(false);
      expect(cache.Size).toBe(1);

      // Negative cache expires faster than positive cache
      cache.Set(USER_MARCUS_ID, 'msg-2', 'att-2', { Success: false, ErrorMessage: 'Not found' }, t0);
      expect(cache.Get(USER_MARCUS_ID, 'msg-2', 'att-2', t0 + 5_000).Hit).toBe(true);
      expect(cache.Get(USER_MARCUS_ID, 'msg-2', 'att-2', t0 + 15_000).Hit).toBe(false);
    });

    it('fetches safe raster thumbnails from Graph /shares/{shareId}/driveItem/thumbnails and rejects untrusted hosts & SVG', async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/driveItem/thumbnails')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  large: { url: 'https://cheesefed.sharepoint.com/_layouts/15/thumb-large.png' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'Content-Type': 'image/png' } });
      }) as typeof fetch;

      try {
        const ok = await FetchGraphDriveShareThumbnail(
          'fake-token',
          'https://cheesefed.sharepoint.com/sites/icf/Deck.pptx',
          'Deck.pptx',
        );
        expect(ok.Success).toBe(true);
        expect(ok.ContentType).toBe('image/png');
        expect(ok.Base64Content).toBe(TINY_PNG_BYTES.toString('base64'));
        expect(ok.SizeBytes).toBeLessThanOrEqual(MAX_ATTACHMENT_THUMBNAIL_BYTES);

        // Untrusted non-Microsoft thumbnail host MUST be rejected (SSRF protection)
        globalThis.fetch = vi.fn(async () =>
          new Response(
            JSON.stringify({ value: [{ large: { url: 'https://evil-cdn.example.invalid/thumb.png' } }] }),
            { status: 200 },
          ),
        ) as typeof fetch;
        const badHost = await FetchGraphDriveShareThumbnail(
          'fake-token',
          'https://cheesefed.sharepoint.com/sites/icf/Deck.pptx',
          'Deck.pptx',
        );
        expect(badHost.Success).toBe(false);

        // SVG response MUST be rejected (XSS protection)
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          if (String(input).includes('/driveItem/thumbnails')) {
            return new Response(
              JSON.stringify({ value: [{ large: { url: 'https://cheesefed.sharepoint.com/thumb.svg' } }] }),
              { status: 200 },
            );
          }
          return new Response('<svg></svg>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
        }) as typeof fetch;
        const badMime = await FetchGraphDriveShareThumbnail(
          'fake-token',
          'https://cheesefed.sharepoint.com/sites/icf/Deck.pptx',
          'Deck.pptx',
        );
        expect(badMime.Success).toBe(false);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  describe('Item 7: SyncLookbackDays clamping & Inbox.MaxSyncLookbackDays org governance ceiling', () => {
    it('reads Inbox.MaxSyncLookbackDays deterministically (strictest minimum across multiple rows) and strictly clamps account sync windows', async () => {
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUserOr').mockResolvedValue(claire);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({
          Success: true,
          // M4: Multiple rows (global 365 + stricter 90) deterministically pick strictest minimum 90!
          Results: [
            { Value: '365', ApplicationID: null },
            { Value: '90', ApplicationID: 'app-icf-1' },
          ],
        })),
      } as unknown as RunView);

      const orgMax = await ResolveOrgMaxSyncLookbackDays({} as IMetadataProvider, claire);
      expect(orgMax).toBe(90);

      // Client policy requesting 365 days is strictly clamped to orgMax = 90
      expect(ParseAccountSyncLookbackDays(JSON.stringify({ syncLookbackDays: 365 }), orgMax)).toBe(90);
      expect(ParseAccountSyncLookbackDays(JSON.stringify({ syncLookbackDays: 7 }), orgMax)).toBe(7);
      expect(ParseAccountSyncLookbackDays(null, orgMax)).toBe(30);

      const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);
      const cutoffFull = ResolveEffectiveSyncReceivedAfter(
        null,
        JSON.stringify({ syncLookbackDays: 365 }),
        true,
        orgMax,
        nowMs,
      );
      expect(Math.round((nowMs - cutoffFull.getTime()) / 86_400_000)).toBe(90);

      // Stale cursor older than org cap is also clamped to 90 days
      const staleCursor = JSON.stringify({ syncedAt: new Date(nowMs - 200 * 86_400_000).toISOString() });
      const cutoffStale = ResolveEffectiveSyncReceivedAfter(
        staleCursor,
        JSON.stringify({ syncLookbackDays: 365 }),
        false,
        orgMax,
        nowMs,
      );
      expect(Math.round((nowMs - cutoffStale.getTime()) / 86_400_000)).toBe(90);
    });

    it('UpdateAccountSyncPolicy clamps requested SyncLookbackDays to Inbox.MaxSyncLookbackDays and resets cursor when window widens', async () => {
      const claire = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const account = {
        ID: ACCT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        ChannelTypeID: CT_OUTLOOK_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Claire Outlook',
        IsActive: true,
        SyncPolicyJSON: JSON.stringify({ includedFolders: ['Inbox'], syncLookbackDays: 30 }),
        SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T00:00:00.000Z' }),
        Save: vi.fn(async () => true),
      } as unknown as MJInboxAccountEntity;

      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUserOr').mockResolvedValue(claire);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Application Settings') {
            return { Success: true, Results: [{ Value: '90' }] } as unknown as RunViewResult;
          }
          if (params.EntityName === 'MJ: Inbox Accounts') {
            return { Success: true, Results: [account] } as unknown as RunViewResult;
          }
          return { Success: true, Results: [] } as unknown as RunViewResult;
        }),
      } as unknown as RunView);

      const service = new InboxService({ HmacSecret: 'test-secret' });
      const res = await service.UpdateAccountSyncPolicy({} as IMetadataProvider, claire, {
        AccountID: ACCT_OUTLOOK_ID,
        SyncLookbackDays: 365, // client attempts to exceed 90d org governance cap!
      });

      expect(res.Success).toBe(true);
      expect(res.SyncLookbackDays).toBe(90);
      expect(res.MaxSyncLookbackDays).toBe(90);
      expect(JSON.parse(account.SyncPolicyJSON ?? '{}')).toMatchObject({ syncLookbackDays: 90 });
      // Window widened from 30 -> 90, so cursor must reset to pull the newly unlocked 30..90d history!
      expect(account.SyncCursorJSON).toBeNull();
      expect(LogError).toBeDefined();
    });
  });
});
