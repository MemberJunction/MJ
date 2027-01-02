import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  ComputeNotificationEmailHmac,
  NOTIFICATION_HMAC_HEADER,
  NOTIFICATION_ID_HEADER,
  NotificationEngine,
} from '@memberjunction/notifications';
import type { InboxService } from '../engine/inbox-service.js';
import {
  ExtractVerifiedNotificationDedupFromHeaders,
  SanitizeAllowedOutboundNotificationHeaders,
  ShouldSuppressEmailThreadForNotification,
} from '../feed/notification-email-dedup.js';
import { BuildGmailRfc2822Message } from '../registries/gmail-channel-provider.js';
import {
  DecodeFeedCursor,
  EncodeFeedCursor,
  IsNotificationAdminUser,
  UnifiedFeedService,
} from '../feed/unified-feed-service.js';

const SECRET = 'unit-test-inbox-hmac-secret-1234567890';
const CALLER_ID = '11111111-1111-1111-1111-111111111111';
const OTHER_USER_ID = '22222222-2222-2222-2222-222222222222';
const NOTIF_ID_1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1';
const NOTIF_ID_2 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2';
const TYPE_ID_AR = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb1';
const TYPE_ID_SHARE = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2';
const REQUEST_ID = 'cccccccc-cccc-cccc-cccc-ccccccccccc1';

const STANDARD_USER: UserInfo = {
  ID: CALLER_ID,
  Name: 'Bob Standard',
  Email: 'bob@example.com',
  Type: 'User',
  IsActive: true,
  UserRoles: [{ Role: 'UI' }],
} as unknown as UserInfo;

const ADMIN_USER: UserInfo = {
  ID: CALLER_ID,
  Name: 'Admin Owner',
  Email: 'admin@example.com',
  Type: 'Owner',
  IsActive: true,
  UserRoles: [{ Role: 'Administrator' }],
} as unknown as UserInfo;

describe('Unified Feed & Verified Email Deduplication (Wave 1B)', () => {
  const originalSecret = process.env.INBOX_HMAC_SECRET;

  beforeEach(() => {
    process.env.INBOX_HMAC_SECRET = SECRET;
  });

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.INBOX_HMAC_SECRET;
    } else {
      process.env.INBOX_HMAC_SECRET = originalSecret;
    }
    vi.restoreAllMocks();
  });

  describe('Email Dedup (HMAC-verified, single-message only, owner-scoped)', () => {
    it('extracts verified headers and suppresses single-message email owned by caller, but restores on reply', () => {
      const hmac = ComputeNotificationEmailHmac(NOTIF_ID_1, SECRET)!;
      const meta = ExtractVerifiedNotificationDedupFromHeaders(
        [
          { name: NOTIFICATION_ID_HEADER, value: NOTIF_ID_1 },
          { name: NOTIFICATION_HMAC_HEADER, value: hmac },
        ],
        SECRET,
      );
      expect(meta).toEqual({ notificationId: NOTIF_ID_1, hmac });

      const metaJson = JSON.stringify({ mjNotification: meta });
      const owned = new Set([NOTIF_ID_1.toLowerCase()]);

      // Single message + verified HMAC + owned -> suppressed
      expect(
        ShouldSuppressEmailThreadForNotification({
          MessageCount: 1,
          SingleMessageMetadataJSON: metaJson,
          OwnedNotificationIdsLower: owned,
          HmacSecret: SECRET,
        }),
      ).toEqual({ Suppressed: true, NotificationID: NOTIF_ID_1 });

      // Human replies (MessageCount = 2) -> NEVER suppressed (reappears immediately!)
      expect(
        ShouldSuppressEmailThreadForNotification({
          MessageCount: 2,
          SingleMessageMetadataJSON: metaJson,
          OwnedNotificationIdsLower: owned,
          HmacSecret: SECRET,
        }).Suppressed,
      ).toBe(false);

      // Caller does NOT own that notification -> NEVER suppressed
      expect(
        ShouldSuppressEmailThreadForNotification({
          MessageCount: 1,
          SingleMessageMetadataJSON: metaJson,
          OwnedNotificationIdsLower: new Set(),
          HmacSecret: SECRET,
        }).Suppressed,
      ).toBe(false);

      // Forged HMAC -> NEVER suppressed
      expect(
        ShouldSuppressEmailThreadForNotification({
          MessageCount: 1,
          SingleMessageMetadataJSON: JSON.stringify({
            mjNotification: { notificationId: NOTIF_ID_1, hmac: 'f'.repeat(64) },
          }),
          OwnedNotificationIdsLower: owned,
          HmacSecret: SECRET,
        }).Suppressed,
      ).toBe(false);
    });
  });

  describe('Keyset Cursor Codec', () => {
    it('round-trips valid cursors and returns null on tampered/malformed cursors', () => {
      const encoded = EncodeFeedCursor({
        t: '2026-12-31T12:00:00.000Z',
        k: 'notification',
        id: NOTIF_ID_1,
        p: 'High',
      });
      expect(DecodeFeedCursor(encoded)).toEqual({
        t: '2026-12-31T12:00:00.000Z',
        k: 'notification',
        id: NOTIF_ID_1,
        p: 'High',
      });
      expect(DecodeFeedCursor('not-valid-base64!!!')).toBeNull();
      expect(DecodeFeedCursor(Buffer.from('{"k":"invalid"}').toString('base64url'))).toBeNull();
    });
  });

  describe('UnifiedFeedService.ListFeed (A2 pinned Needs you + live UserPriority + cursor paging)', () => {
    it('merges notifications and threads, applies live UserPriority, pins NeedsYou, and paginates deterministically', async () => {
      const hmac = ComputeNotificationEmailHmac(NOTIF_ID_2, SECRET)!;
      const runViewMock = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
        if (params.EntityName === 'MJ: User Notifications') {
          if (params.ResultType === 'count_only') {
            if (params.ExtraFilter?.includes('NeedsAction=1')) return { Success: true, TotalRowCount: 1, Results: [] };
            return { Success: true, TotalRowCount: 2, Results: [] };
          }
          if (params.ResultType === 'entity_object') {
            return { Success: true, TotalRowCount: 0, Results: [] };
          }
          if (params.ExtraFilter?.includes('ID IN (')) {
            return { Success: true, TotalRowCount: 1, Results: [{ ID: NOTIF_ID_2 }] };
          }
          const allNotifs = [
            {
              ID: NOTIF_ID_1,
              UserID: CALLER_ID,
              Title: 'Agent needs approval',
              Message: 'Approve budget?',
              Unread: true,
              NotificationTypeID: TYPE_ID_AR,
              Priority: 'High',
              NeedsAction: true,
              ActionCompletedAt: null,
              __mj_CreatedAt: new Date('2026-12-31T10:00:00.000Z'),
              __mj_UpdatedAt: new Date('2026-12-31T10:00:00.000Z'),
            },
            {
              ID: NOTIF_ID_2,
              UserID: CALLER_ID,
              Title: 'Dashboard shared with you',
              Message: 'Alice shared Q4 KPIs',
              Unread: true,
              NotificationTypeID: TYPE_ID_SHARE,
              Priority: 'Normal',
              NeedsAction: false,
              ActionCompletedAt: null,
              __mj_CreatedAt: new Date('2026-12-31T11:00:00.000Z'),
              __mj_UpdatedAt: new Date('2026-12-31T11:00:00.000Z'),
            },
          ];
          const filtered = params.ExtraFilter?.includes('NeedsAction=1')
            ? allNotifs.filter((n) => n.NeedsAction)
            : params.ExtraFilter?.includes('NeedsAction=0')
              ? allNotifs.filter((n) => !n.NeedsAction)
              : allNotifs;
          return { Success: true, TotalRowCount: filtered.length, Results: filtered };
        }
        if (params.EntityName === 'MJ: User Notification Types') {
          return {
            Success: true,
            Results: [
              {
                ID: TYPE_ID_AR,
                Name: 'Agent Request',
                Icon: 'fa-light fa-comment-dots',
                Color: '#EA580C',
                DefaultPriority: 'High',
                CardDriverClass: 'AgentRequestNotificationCard',
              },
              {
                ID: TYPE_ID_SHARE,
                Name: 'Resource Shared',
                Icon: 'fa-share-nodes',
                Color: 'not-a-hex',
                DefaultPriority: 'Normal',
                CardDriverClass: 'ShareNotificationCard',
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: User Notification Preferences') {
          return {
            Success: true,
            Results: [
              { UserID: CALLER_ID, NotificationTypeID: TYPE_ID_SHARE, UserPriority: 'High' },
            ],
          };
        }
        if (params.EntityName === 'MJ: Inbox Messages') {
          return {
            Success: true,
            Results: [
              {
                ThreadID: 'thread-dup',
                MetadataJSON: JSON.stringify({ mjNotification: { notificationId: NOTIF_ID_2, hmac } }),
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      });
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewMock } as unknown as RunView);

      const allThreads = [
        {
          ID: 'thread-real',
          Subject: 'Customer question',
          TriagePriority: 'Normal',
          NeedsReply: true,
          UnreadCount: 1,
          MessageCount: 2,
          LastMessageAt: new Date('2026-12-31T12:00:00.000Z'),
          GetAll: () => ({ ID: 'thread-real', Subject: 'Customer question' }),
        },
        {
          ID: 'thread-dup',
          Subject: 'Dashboard shared with you',
          TriagePriority: 'Normal',
          NeedsReply: false,
          UnreadCount: 1,
          MessageCount: 1,
          LastMessageAt: new Date('2026-12-31T11:01:00.000Z'),
          GetAll: () => ({ ID: 'thread-dup', Subject: 'Dashboard shared with you' }),
        },
      ];
      const mockInboxService = {
        ListThreads: vi.fn().mockImplementation(async (_p: unknown, _u: unknown, f: { NeedsReplyOnly?: boolean }) => {
          const rows = f.NeedsReplyOnly ? allThreads.filter((t) => t.NeedsReply) : allThreads;
          return { Threads: rows, ThreadSummaries: [], TotalCount: rows.length };
        }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 2,
          InboxUnread: 2,
          NeedsReply: 1,
          Starred: 0,
          Snoozed: 0,
          Archive: 0,
          Sent: 0,
          Attachments: 0,
        }),
      } as unknown as InboxService;

      const fakeProvider = {
        EntityByName: vi.fn().mockReturnValue(null),
      } as unknown as IMetadataProvider;

      const feedService = new UnifiedFeedService(mockInboxService);
      const res = await feedService.ListFeed(fakeProvider, STANDARD_USER, {
        View: 'all',
        GroupByNeedsAction: true,
        Limit: 10,
        NeedsYouLimit: 10,
      });

      const needsYou = JSON.parse(res.NeedsYouItemsJSON ?? '[]') as Array<{
        Kind: string;
        ID: string;
        Priority: string;
        IconClass?: string | null;
        AccentColor?: string | null;
        Notification?: { NotificationTypeIcon?: string | null; NotificationTypeColor?: string | null };
      }>;
      const fyi = JSON.parse(res.ItemsJSON) as Array<{
        Kind: string;
        ID: string;
        Priority: string;
        IconClass?: string | null;
        AccentColor?: string | null;
        Notification?: { NotificationTypeIcon?: string | null; NotificationTypeColor?: string | null };
      }>;
      const counts = JSON.parse(res.ViewCountsJSON) as Record<string, number>;

      // Needs you pinned top section has Agent Request (High) + NeedsReply thread (Normal)
      expect(needsYou.map((x) => x.ID)).toEqual([NOTIF_ID_1, 'thread-real']);
      expect(needsYou[0].IconClass).toBe('fa-solid fa-comment-dots');
      expect(needsYou[0].AccentColor).toBe('#EA580C');
      expect(needsYou[0].Notification?.NotificationTypeIcon).toBe('fa-solid fa-comment-dots');
      expect(needsYou[0].Notification?.NotificationTypeColor).toBe('#EA580C');
      // Duplicate notification email thread (`thread-dup`) was suppressed; Share notification has live UserPriority='High'
      expect(fyi.map((x) => x.ID)).toEqual([NOTIF_ID_2]);
      expect(fyi[0].Priority).toBe('High');
      expect(fyi[0].IconClass).toBe('fa-solid fa-share-nodes');
      expect(fyi[0].AccentColor).toBeNull();
      expect(fyi[0].Notification?.NotificationTypeColor).toBeNull();
      // Badge counts: NotificationsUnread = 2, NeedsYou = 1 notif + 1 thread = 2, Unread = 2 + 2 - 1 dedup = 3
      expect(counts['NotificationsUnread']).toBe(2);
      expect(counts['NeedsYou']).toBe(2);
      expect(counts['Unread']).toBe(3);
    });

    it('paginates cleanly past 150 threads and 600 notifications via cursor offsets with zero drops (Opus H1)', async () => {
      const baseMs = Date.parse('2026-12-31T20:00:00.000Z');
      const totalThreads = 150;
      const totalNotifs = 600;
      const allThreads = Array.from({ length: totalThreads }, (_, i) => ({
        ID: `10000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        Subject: `Thread ${i}`,
        TriagePriority: 'Normal',
        NeedsReply: false,
        UnreadCount: 0,
        MessageCount: 2,
        LastMessageAt: new Date(baseMs - i * 10_000),
        GetAll: () => ({ ID: `10000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}` }),
      }));
      const allNotifs = Array.from({ length: totalNotifs }, (_, i) => ({
        ID: `20000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        UserID: CALLER_ID,
        Title: `Notif ${i}`,
        Message: 'Body',
        Unread: false,
        NotificationTypeID: TYPE_ID_SHARE,
        Priority: 'Normal',
        NeedsAction: false,
        ActionCompletedAt: null,
        __mj_CreatedAt: new Date(baseMs - (i * 10_000 + 5_000)),
        __mj_UpdatedAt: new Date(baseMs - (i * 10_000 + 5_000)),
      }));

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: { EntityName: string; StartRow?: number; MaxRows?: number; ResultType?: string }) => {
          if (params.EntityName === 'MJ: User Notifications') {
            if (params.ResultType === 'count_only') {
              return { Success: true, TotalRowCount: totalNotifs, Results: [] };
            }
            const start = params.StartRow ?? 0;
            const max = params.MaxRows ?? 50;
            return {
              Success: true,
              TotalRowCount: totalNotifs,
              Results: allNotifs.slice(start, start + max),
            };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const mockInboxService = {
        ListThreads: vi.fn().mockImplementation(async (_p: unknown, _u: unknown, f: { StartRow?: number; Limit?: number }) => {
          const start = f.StartRow ?? 0;
          const lim = f.Limit ?? 50;
          const slice = allThreads.slice(start, start + lim);
          return {
            Threads: slice,
            ThreadSummaries: [],
            TotalCount: totalThreads,
            HasMoreRawRows: start + slice.length < totalThreads,
          };
        }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: totalThreads,
          InboxUnread: 0,
          NeedsReply: 0,
          Starred: 0,
          Snoozed: 0,
          Archive: 0,
          Sent: 0,
          Attachments: 0,
        }),
      } as unknown as InboxService;

      const feedService = new UnifiedFeedService(mockInboxService);
      const fakeProvider = { EntityByName: vi.fn().mockReturnValue(null) } as unknown as IMetadataProvider;

      const seenIds = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      let firstTotalCount = 0;
      do {
        const res = await feedService.ListFeed(fakeProvider, STANDARD_USER, {
          View: 'all',
          Limit: 100,
          Cursor: cursor,
        });
        if (pages === 0) {
          firstTotalCount = res.TotalCount;
        }
        const items = JSON.parse(res.ItemsJSON) as Array<{ ID: string }>;
        for (const item of items) {
          expect(seenIds.has(item.ID)).toBe(false);
          seenIds.add(item.ID);
        }
        cursor = res.NextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 20);

      expect(firstTotalCount).toBe(totalThreads + totalNotifs);
      expect(seenIds.size).toBe(totalThreads + totalNotifs);
      expect(pages).toBe(8);
    });

    it('Opus R2-H1 #1: returns High-priority NeedsYou item at index 8 FIRST on page 1 across page size 3', async () => {
      const baseMs = Date.parse('2026-12-31T20:00:00.000Z');
      const notifs = Array.from({ length: 10 }, (_, i) => ({
        ID: `30000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        UserID: CALLER_ID,
        Title: `Task ${i}`,
        Message: 'Action needed',
        Unread: true,
        NotificationTypeID: TYPE_ID_AR,
        Priority: i === 8 ? 'High' : 'Normal',
        NeedsAction: true,
        ActionCompletedAt: null,
        __mj_CreatedAt: new Date(baseMs - i * 10_000),
        __mj_UpdatedAt: new Date(baseMs - i * 10_000),
      }));

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: { EntityName: string; StartRow?: number; MaxRows?: number; ResultType?: string }) => {
          if (params.EntityName === 'MJ: User Notifications') {
            if (params.ResultType === 'count_only') return { Success: true, TotalRowCount: 10, Results: [] };
            if (params.ResultType === 'entity_object') return { Success: true, TotalRowCount: 0, Results: [] };
            const start = params.StartRow ?? 0;
            const max = params.MaxRows ?? 100;
            return { Success: true, TotalRowCount: 10, Results: notifs.slice(start, start + max) };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const mockInboxService = {
        ListThreads: vi.fn().mockResolvedValue({ Threads: [], ThreadSummaries: [], TotalCount: 0 }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 0, InboxUnread: 0, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0,
        }),
      } as unknown as InboxService;

      const feedService = new UnifiedFeedService(mockInboxService);
      const fakeProvider = { EntityByName: vi.fn().mockReturnValue(null) } as unknown as IMetadataProvider;

      const collected: string[] = [];
      let cursor: string | undefined;
      for (let p = 0; p < 10; p++) {
        const res = await feedService.ListFeed(fakeProvider, STANDARD_USER, {
          View: 'needsYou',
          Limit: 3,
          Cursor: cursor,
        });
        const items = JSON.parse(res.ItemsJSON) as Array<{ ID: string }>;
        collected.push(...items.map((x) => x.ID));
        cursor = res.NextCursor ?? undefined;
        if (!cursor) break;
      }

      // High-priority item at chronological index 8 MUST be first on page 1, and all 10 items returned!
      expect(collected[0]).toBe(notifs[8].ID);
      expect(new Set(collected).size).toBe(10);
      expect(collected.length).toBe(10);
    });

    it('Opus R2-H1 #2: hidden duplicate email at thread #3 never skips thread #0 when page 1 emits only newer notifications', async () => {
      const baseMs = Date.parse('2026-12-31T20:00:00.000Z');
      const dupNotifId = '40000000-0000-0000-0000-000000000001';
      const hmac = ComputeNotificationEmailHmac(dupNotifId, SECRET)!;
      const notifs = Array.from({ length: 5 }, (_, i) => ({
        ID: `40000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        UserID: CALLER_ID,
        Title: `Newer Notif ${i}`,
        Message: 'Body',
        Unread: false,
        NotificationTypeID: TYPE_ID_SHARE,
        Priority: 'Normal',
        NeedsAction: false,
        ActionCompletedAt: null,
        __mj_CreatedAt: new Date(baseMs - i * 1_000),
        __mj_UpdatedAt: new Date(baseMs - i * 1_000),
      }));
      const threads = Array.from({ length: 20 }, (_, i) => ({
        ID: `50000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        Subject: `Thread ${i}`,
        TriagePriority: 'Normal',
        NeedsReply: false,
        UnreadCount: 0,
        MessageCount: i === 3 ? 1 : 2,
        LastMessageAt: new Date(baseMs - 100_000 - i * 1_000),
        GetAll: () => ({ ID: `50000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}` }),
      }));

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: { EntityName: string; StartRow?: number; MaxRows?: number; ExtraFilter?: string; ResultType?: string }) => {
          if (params.EntityName === 'MJ: User Notifications') {
            if (params.ResultType === 'count_only') return { Success: true, TotalRowCount: 5, Results: [] };
            if (params.ResultType === 'entity_object') return { Success: true, TotalRowCount: 0, Results: [] };
            if (params.ExtraFilter?.includes('ID IN (')) return { Success: true, TotalRowCount: 1, Results: [{ ID: dupNotifId }] };
            const start = params.StartRow ?? 0;
            const max = params.MaxRows ?? 50;
            return { Success: true, TotalRowCount: 5, Results: notifs.slice(start, start + max) };
          }
          if (params.EntityName === 'MJ: Inbox Messages') {
            return {
              Success: true,
              Results: [
                {
                  ThreadID: threads[3].ID,
                  MetadataJSON: JSON.stringify({ mjNotification: { notificationId: dupNotifId, hmac } }),
                },
              ],
            };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const mockInboxService = {
        ListThreads: vi.fn().mockImplementation(async (_p: unknown, _u: unknown, f: { StartRow?: number; Limit?: number }) => {
          const start = f.StartRow ?? 0;
          const lim = f.Limit ?? 50;
          const slice = threads.slice(start, start + lim);
          return { Threads: slice, ThreadSummaries: [], TotalCount: 20, HasMoreRawRows: start + slice.length < 20 };
        }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 20, InboxUnread: 0, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0,
        }),
      } as unknown as InboxService;

      const feedService = new UnifiedFeedService(mockInboxService);
      const fakeProvider = { EntityByName: vi.fn().mockReturnValue(null) } as unknown as IMetadataProvider;

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let p = 0; p < 10; p++) {
        const res = await feedService.ListFeed(fakeProvider, STANDARD_USER, { View: 'all', Limit: 5, Cursor: cursor });
        const items = JSON.parse(res.ItemsJSON) as Array<{ ID: string }>;
        seen.push(...items.map((x) => x.ID));
        cursor = res.NextCursor ?? undefined;
        if (!cursor) break;
      }

      // Thread #0 MUST be present (right after the 5 newer notifs), thread #3 suppressed -> 5 + 19 = 24 total!
      expect(seen).toContain(threads[0].ID);
      expect(seen).not.toContain(threads[3].ID);
      expect(new Set(seen).size).toBe(24);
    });

    it('Opus R2-H1 #3: sparse Priorities:["High"] filter refills across 50 Normal items without stalling', async () => {
      const baseMs = Date.parse('2026-12-31T20:00:00.000Z');
      const notifs = Array.from({ length: 53 }, (_, i) => ({
        ID: `60000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        UserID: CALLER_ID,
        Title: `Item ${i}`,
        Message: 'Body',
        Unread: false,
        NotificationTypeID: TYPE_ID_SHARE,
        Priority: i >= 50 ? 'High' : 'Normal',
        NeedsAction: false,
        ActionCompletedAt: null,
        __mj_CreatedAt: new Date(baseMs - i * 1_000),
        __mj_UpdatedAt: new Date(baseMs - i * 1_000),
      }));

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: { EntityName: string; StartRow?: number; MaxRows?: number; ResultType?: string }) => {
          if (params.EntityName === 'MJ: User Notifications') {
            if (params.ResultType === 'count_only') return { Success: true, TotalRowCount: 53, Results: [] };
            if (params.ResultType === 'entity_object') return { Success: true, TotalRowCount: 0, Results: [] };
            const start = params.StartRow ?? 0;
            const max = params.MaxRows ?? 25;
            return { Success: true, TotalRowCount: 53, Results: notifs.slice(start, start + max) };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const mockInboxService = {
        ListThreads: vi.fn().mockResolvedValue({ Threads: [], ThreadSummaries: [], TotalCount: 0 }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 0, InboxUnread: 0, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0,
        }),
      } as unknown as InboxService;

      const feedService = new UnifiedFeedService(mockInboxService);
      const fakeProvider = { EntityByName: vi.fn().mockReturnValue(null) } as unknown as IMetadataProvider;

      const res = await feedService.ListFeed(fakeProvider, STANDARD_USER, {
        View: 'notifications',
        Priorities: ['High'],
        Limit: 5,
      });
      const items = JSON.parse(res.ItemsJSON) as Array<{ ID: string }>;
      expect(items.map((x) => x.ID)).toEqual([notifs[50].ID, notifs[51].ID, notifs[52].ID]);
      expect(res.HasMore).toBe(false);
    });

    it('Opus R3: handles 6 same-timestamp threads (leading-run offset) and 1,000 Normal + 1 High sparse filter without stalling', async () => {
      // Case A: 6 threads with identical LastMessageAt in ascending ID order, page size 2 -> ALL 6 returned
      const sameTs = new Date('2026-12-31T20:00:00.000Z');
      const tiedThreads = Array.from({ length: 6 }, (_, i) => ({
        ID: `70000000-0000-0000-0000-00000000000${i + 1}`,
        Subject: `Tied ${i + 1}`,
        TriagePriority: 'Normal',
        NeedsReply: false,
        UnreadCount: 0,
        MessageCount: 2,
        LastMessageAt: sameTs,
        GetAll: () => ({ ID: `70000000-0000-0000-0000-00000000000${i + 1}` }),
      }));

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockResolvedValue({ Success: true, TotalRowCount: 0, Results: [] }),
      } as unknown as RunView);

      const tiedInbox = {
        ListThreads: vi.fn().mockImplementation(async (_p: unknown, _u: unknown, f: { StartRow?: number; Limit?: number }) => {
          const start = f.StartRow ?? 0;
          const lim = f.Limit ?? 25;
          const slice = tiedThreads.slice(start, start + lim);
          return { Threads: slice, ThreadSummaries: [], TotalCount: 6, HasMoreRawRows: start + slice.length < 6 };
        }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 6, InboxUnread: 0, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0,
        }),
      } as unknown as InboxService;

      const fakeProvider = { EntityByName: vi.fn().mockReturnValue(null) } as unknown as IMetadataProvider;
      const tiedFeed = new UnifiedFeedService(tiedInbox);
      const seenTied: string[] = [];
      let cursor: string | undefined;
      for (let p = 0; p < 10; p++) {
        const page = await tiedFeed.ListFeed(fakeProvider, STANDARD_USER, { View: 'all', Scope: 'threads', Limit: 2, Cursor: cursor });
        const items = JSON.parse(page.ItemsJSON) as Array<{ ID: string }>;
        seenTied.push(...items.map((x) => x.ID));
        cursor = page.NextCursor ?? undefined;
        if (!cursor) break;
      }
      expect(new Set(seenTied).size).toBe(6);
      expect(seenTied.length).toBe(6);

      // Case B: 1,000 Normal threads + 1 High thread under Priorities:['High'], page size 5 -> never stalls, finds High item
      const baseMs = Date.parse('2026-12-31T20:00:00.000Z');
      const sparseThreads = Array.from({ length: 1001 }, (_, i) => ({
        ID: `80000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        Subject: `Sparse ${i}`,
        TriagePriority: i === 1000 ? 'High' : 'Normal',
        NeedsReply: false,
        UnreadCount: 0,
        MessageCount: 2,
        LastMessageAt: new Date(baseMs - i * 1_000),
        GetAll: () => ({ ID: `80000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}` }),
      }));
      const sparseInbox = {
        ListThreads: vi.fn().mockImplementation(async (_p: unknown, _u: unknown, f: { StartRow?: number; Limit?: number }) => {
          const start = f.StartRow ?? 0;
          const lim = f.Limit ?? 25;
          const slice = sparseThreads.slice(start, start + lim);
          return { Threads: slice, ThreadSummaries: [], TotalCount: 1001, HasMoreRawRows: start + slice.length < 1001 };
        }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 1001, InboxUnread: 0, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0,
        }),
      } as unknown as InboxService;

      const sparseFeed = new UnifiedFeedService(sparseInbox);
      const foundHigh: string[] = [];
      let sCursor: string | undefined;
      for (let p = 0; p < 10; p++) {
        const page = await sparseFeed.ListFeed(fakeProvider, STANDARD_USER, {
          View: 'all',
          Scope: 'threads',
          Priorities: ['High'],
          Limit: 5,
          Cursor: sCursor,
        });
        const items = JSON.parse(page.ItemsJSON) as Array<{ ID: string }>;
        foundHigh.push(...items.map((x) => x.ID));
        if (page.HasMore) {
          expect(page.NextCursor).toBeTruthy();
        }
        sCursor = page.NextCursor ?? undefined;
        if (!sCursor) break;
      }
      expect(foundHigh).toEqual([sparseThreads[1000].ID]);

      // Case C (Opus R4): Mixed stream — 3 Normal notifications from 2025 (exhausted) + 1,001 2026 threads
      // with High at index 700 under View:'all', Priorities:['High'], page size 5 -> High thread MUST be found!
      const oldNotifs = Array.from({ length: 3 }, (_, i) => ({
        ID: `90000000-0000-0000-0000-00000000000${i + 1}`,
        UserID: CALLER_ID,
        Title: `Old 2025 Notif ${i}`,
        Message: 'Old',
        Unread: false,
        NotificationTypeID: TYPE_ID_SHARE,
        Priority: 'Normal',
        NeedsAction: false,
        ActionCompletedAt: null,
        __mj_CreatedAt: new Date(Date.parse('2025-01-01T00:00:00.000Z') - i * 1_000),
        __mj_UpdatedAt: new Date(Date.parse('2025-01-01T00:00:00.000Z') - i * 1_000),
      }));
      const mixedThreads = Array.from({ length: 1001 }, (_, i) => ({
        ID: `91000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`,
        Subject: `Mixed 2026 Thread ${i}`,
        TriagePriority: i === 700 ? 'High' : 'Normal',
        NeedsReply: false,
        UnreadCount: 0,
        MessageCount: 2,
        LastMessageAt: new Date(baseMs - i * 1_000),
        GetAll: () => ({ ID: `91000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}` }),
      }));
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: { EntityName: string; StartRow?: number; MaxRows?: number; ResultType?: string }) => {
          if (params.EntityName === 'MJ: User Notifications') {
            if (params.ResultType === 'count_only') return { Success: true, TotalRowCount: 3, Results: [] };
            if (params.ResultType === 'entity_object') return { Success: true, TotalRowCount: 0, Results: [] };
            const start = params.StartRow ?? 0;
            const max = params.MaxRows ?? 25;
            return { Success: true, TotalRowCount: 3, Results: oldNotifs.slice(start, start + max) };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);
      const mixedInbox = {
        ListThreads: vi.fn().mockImplementation(async (_p: unknown, _u: unknown, f: { StartRow?: number; Limit?: number }) => {
          const start = f.StartRow ?? 0;
          const lim = f.Limit ?? 25;
          const slice = mixedThreads.slice(start, start + lim);
          return { Threads: slice, ThreadSummaries: [], TotalCount: 1001, HasMoreRawRows: start + slice.length < 1001 };
        }),
        GetViewCounts: vi.fn().mockResolvedValue({
          Inbox: 1001, InboxUnread: 0, NeedsReply: 0, Starred: 0, Snoozed: 0, Archive: 0, Sent: 0, Attachments: 0,
        }),
      } as unknown as InboxService;

      const mixedFeed = new UnifiedFeedService(mixedInbox);
      const foundMixed: string[] = [];
      let mCursor: string | undefined;
      for (let p = 0; p < 10; p++) {
        const page = await mixedFeed.ListFeed(fakeProvider, STANDARD_USER, {
          View: 'all',
          Priorities: ['High'],
          Limit: 5,
          Cursor: mCursor,
        });
        const items = JSON.parse(page.ItemsJSON) as Array<{ ID: string }>;
        foundMixed.push(...items.map((x) => x.ID));
        mCursor = page.NextCursor ?? undefined;
        if (!mCursor) break;
      }
      expect(foundMixed).toEqual([mixedThreads[700].ID]);
    });

    it('Opus R2-H2: strictly allowlists ExtraHeaders and strips Bcc/Cc/From/Reply-To injection in Gmail MIME', () => {
      const sanitized = SanitizeAllowedOutboundNotificationHeaders({
        Bcc: 'attacker@evil.example',
        Cc: 'spy@evil.example',
        From: 'spoof@evil.example',
        'Reply-To': 'phish@evil.example',
        'X-MJ-Notification-ID': NOTIF_ID_1,
        'Auto-Submitted': 'auto-generated',
      });
      expect(sanitized).toEqual({
        'X-MJ-Notification-ID': NOTIF_ID_1,
        'Auto-Submitted': 'auto-generated',
      });

      const mime = BuildGmailRfc2822Message({
        From: 'agent@company.example',
        To: [{ Address: 'user@company.example', Role: 'To', IsExternal: false }],
        Subject: 'Hello',
        BodyPlainText: 'World',
        ExtraHeaders: {
          Bcc: 'attacker@evil.example',
          'X-MJ-Notification-ID': NOTIF_ID_1,
        },
      });
      expect(mime.RawMessage).not.toContain('attacker@evil.example');
      expect(mime.RawMessage).not.toMatch(/^Bcc:/im);
      expect(mime.RawMessage).toContain(`X-MJ-Notification-ID: ${NOTIF_ID_1}`);
    });
  });

  describe('UnifiedFeedService.GetOwnedNotification (fail-closed owner-only + resolved banner)', () => {
    it('returns non-identifying not_found_or_forbidden for another user notification and invalid UUID', async () => {
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockResolvedValue({
          Success: true,
          Results: [{ ID: NOTIF_ID_1, UserID: OTHER_USER_ID }],
        }),
      } as unknown as RunView);

      const feedService = new UnifiedFeedService({} as InboxService);
      expect(await feedService.GetOwnedNotification({} as IMetadataProvider, STANDARD_USER, { NotificationID: 'bad-id' })).toEqual({
        Found: false,
        Reason: 'not_found_or_forbidden',
      });
      expect(await feedService.GetOwnedNotification({} as IMetadataProvider, STANDARD_USER, { NotificationID: NOTIF_ID_1 })).toEqual({
        Found: false,
        Reason: 'not_found_or_forbidden',
      });
    });

    it('returns resolved banner and auto-stamps ActionCompletedAt when underlying agent request is already approved', async () => {
      const notifRow = {
        ID: NOTIF_ID_1,
        UserID: CALLER_ID,
        Title: 'Approve expense',
        Message: 'Approve $500?',
        Unread: true,
        NotificationTypeID: TYPE_ID_AR,
        ResourceRecordID: REQUEST_ID,
        ResourceConfiguration: JSON.stringify({ type: 'agent-request', requestId: REQUEST_ID }),
        Priority: 'High',
        NeedsAction: true,
        ActionCompletedAt: null as Date | null,
        __mj_CreatedAt: new Date('2026-12-31T10:00:00.000Z'),
        __mj_UpdatedAt: new Date('2026-12-31T10:00:00.000Z'),
        Save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: User Notifications') return { Success: true, Results: [notifRow] };
          if (params.EntityName === 'MJ: AI Agent Requests') {
            return {
              Success: true,
              Results: [
                {
                  ID: REQUEST_ID,
                  RequestForUserID: CALLER_ID,
                  Status: 'Approved',
                  RespondedAt: '2026-12-31T10:05:00.000Z',
                  Response: 'Looks good',
                },
              ],
            };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const feedService = new UnifiedFeedService({} as InboxService);
      const fakeProvider = { EntityByName: vi.fn().mockReturnValue(null) } as unknown as IMetadataProvider;
      const res = await feedService.GetOwnedNotification(fakeProvider, STANDARD_USER, { NotificationID: NOTIF_ID_1 });

      expect(res.Found).toBe(true);
      expect(notifRow.ActionCompletedAt).toBeInstanceOf(Date);
      expect(notifRow.Save).toHaveBeenCalledTimes(1);
      const banner = JSON.parse(res.ResolvedBannerJSON ?? 'null') as { Status: string; Label: string };
      expect(banner.Status).toBe('approved');
      expect(banner.Label).toContain('approved');
    });
  });

  describe('Admin Authorization on PreviewNotificationEmail & SendTestNotificationEmail', () => {
    it('blocks non-admin callers (even with role string named Admin) and allows Owner or CanUpdate entity permission', async () => {
      const spoofedRoleUser = {
        ...STANDARD_USER,
        UserRoles: [{ Role: 'Administrator' }],
      } as unknown as UserInfo;
      const fakeProviderNoPerm = {
        EntityByName: vi.fn().mockReturnValue({
          GetUserPermisions: () => ({ CanUpdate: false }),
        }),
      } as unknown as IMetadataProvider;
      const fakeProviderWithPerm = {
        EntityByName: vi.fn().mockReturnValue({
          GetUserPermisions: () => ({ CanUpdate: true }),
        }),
      } as unknown as IMetadataProvider;

      expect(IsNotificationAdminUser(STANDARD_USER, fakeProviderNoPerm)).toBe(false);
      expect(IsNotificationAdminUser(spoofedRoleUser, fakeProviderNoPerm)).toBe(false);
      expect(IsNotificationAdminUser(STANDARD_USER, fakeProviderWithPerm)).toBe(true);
      expect(IsNotificationAdminUser(ADMIN_USER, fakeProviderNoPerm)).toBe(true);

      const feedService = new UnifiedFeedService({} as InboxService);
      await expect(
        feedService.PreviewNotificationEmail(fakeProviderNoPerm, STANDARD_USER, {}),
      ).rejects.toThrow(/Administrator or Owner/i);
      await expect(
        feedService.SendTestNotificationEmail(fakeProviderNoPerm, STANDARD_USER, {
          NotificationTypeIDOrName: 'Agent Request',
          Channels: ['inApp'],
        }),
      ).rejects.toThrow(/Administrator or Owner/i);

      vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
      const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
        success: true,
        inAppNotificationId: NOTIF_ID_1,
        emailSent: true,
        messagingSent: false,
        deliveryChannels: { inApp: true, email: true, sms: false },
      });

      const sendRes = await feedService.SendTestNotificationEmail(fakeProviderNoPerm, ADMIN_USER, {
        NotificationTypeIDOrName: 'Agent Request',
        Channels: ['inApp', 'email'],
      });
      expect(sendRes.Success).toBe(true);
      expect(sendRes.InAppNotificationID).toBe(NOTIF_ID_1);
      expect(sendRes.EmailSent).toBe(true);
      // Strictly sends to calling admin only
      expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({ userId: ADMIN_USER.ID }), ADMIN_USER);
    });
  });
});
