import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityPermissionType, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  BeginLocalReadStatePush,
  EndLocalReadStatePush,
  GmailOAuthInboxProvider,
  InboxService,
  LoadInboxServer,
  OutlookGraphInboxProvider,
  PersistNormalizedSyncItems,
  ReconcileExistingMessagesReadState,
  ResolveEffectiveTeamsChatReadWatermark,
  ResolveTeamsChatMessageIsRead,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
} from '../index.js';
import { BaseCommunicationProvider } from '@memberjunction/communication-types';
import { MJGlobal } from '@memberjunction/global';

LoadInboxServer();

const TEST_SECRET = 'read-state-two-way-sync-unit-test-hmac-secret';
const USER_CLAIRE_ID = '32000000-0000-4000-8000-000000000010';
const CH_TEAMS_ID = '42000000-0000-4000-8000-000000000010';
const CH_OUTLOOK_ID = '42000000-0000-4000-8000-000000000011';
const CH_GMAIL_ID = '42000000-0000-4000-8000-000000000012';
const ACC_TEAMS_ID = '52000000-0000-4000-8000-000000000010';
const ACC_OUTLOOK_ID = '52000000-0000-4000-8000-000000000011';
const ACC_GMAIL_ID = '52000000-0000-4000-8000-000000000012';
const UCA_M365_ID = '62000000-0000-4000-8000-000000000010';
const UCA_GMAIL_ID = '62000000-0000-4000-8000-000000000012';

interface MockRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
  Delete?: () => Promise<boolean>;
  CheckPermissions?: (type: EntityPermissionType, throwError: boolean) => boolean;
}

function makeUser(): UserInfo {
  return {
    ID: USER_CLAIRE_ID,
    Name: 'Claire Dubois',
    Email: 'claire@cheese-federation.org',
    Type: 'Owner',
    IsActive: true,
    IsOwner: true,
    UserRoles: [],
  } as unknown as UserInfo;
}

function matchesSimpleClause(row: MockRow, clause: string): boolean {
  const trimmed = clause.trim().replace(/^\((.*)\)$/, '$1').trim();
  const eqStr = /^(\w+)\s*=\s*'((?:''|[^'])*)'$/i.exec(trimmed);
  if (eqStr) {
    const field = eqStr[1]!;
    const expected = eqStr[2]!.replace(/''/g, "'");
    return String(row[field] ?? '').toLowerCase() === expected.toLowerCase();
  }
  const eqNum = /^(\w+)\s*=\s*(\d+)$/i.exec(trimmed);
  if (eqNum) {
    const field = eqNum[1]!;
    const expected = Number(eqNum[2]!);
    const val = row[field];
    if (typeof val === 'boolean') return (val ? 1 : 0) === expected;
    return Number(val ?? 0) === expected;
  }
  const stripped = trimmed.startsWith('(') && trimmed.endsWith(')')
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  if (/\s+OR\s+/i.test(stripped)) {
    return stripped.split(/\s+OR\s+/i).some((part) => matchesSimpleClause(row, part));
  }
  const gtMatch = /^(\w+)\s*>\s*(\d+)$/i.exec(stripped);
  if (gtMatch) {
    const val = Number(row[gtMatch[1]!] ?? 0);
    return val > Number(gtMatch[2]!);
  }
  const inMatch = /^(\w+)\s+IN\s*\((.+)\)$/i.exec(stripped);
  if (inMatch) {
    const field = inMatch[1]!;
    const rawValues = inMatch[2]!.split(',').map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
    return rawValues.includes(String(row[field] ?? '').toLowerCase());
  }
  return true;
}

function matchesFilter(row: MockRow, filter: string): boolean {
  const f = filter.trim();
  if (!f) return true;
  return f.split(/\s+AND\s+/i).every((clause) => matchesSimpleClause(row, clause));
}

function createInMemoryProvider(tables: Record<string, MockRow[]>): IMetadataProvider {
  const getTable = (entityName: string): MockRow[] => {
    if (!tables[entityName]) tables[entityName] = [];
    return tables[entityName]!;
  };

  const wrapEntity = (entityName: string, backing: MockRow): MockRow => {
    const obj: MockRow = { ...backing };
    obj.CheckPermissions = () => true;
    obj.Save = async () => {
      const table = getTable(entityName);
      if (!obj.ID) obj.ID = randomUUID();
      const idx = table.findIndex((r) => r.ID.toLowerCase() === obj.ID.toLowerCase());
      const stored: MockRow = { ...obj };
      delete stored.Save;
      delete stored.Delete;
      delete stored.CheckPermissions;
      if (idx >= 0) {
        table[idx] = stored;
      } else {
        table.push(stored);
      }
      return true;
    };
    obj.Delete = async () => {
      const table = getTable(entityName);
      const idx = table.findIndex((r) => r.ID.toLowerCase() === obj.ID.toLowerCase());
      if (idx >= 0) table.splice(idx, 1);
      return true;
    };
    return obj;
  };

  const makeEntityInfo = (name: string) => ({
    Name: name,
    Fields: [],
    FieldLevelSecurityApplies: false,
    CheckPermissions: () => true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    GetDeniedUpdateFields: () => [],
  });

  return {
    Entities: [],
    EntityByName: (name: string) => makeEntityInfo(name),
    RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
      const rows = getTable(params.EntityName).filter((row) =>
        matchesFilter(row, typeof params.ExtraFilter === 'string' ? params.ExtraFilter : ''),
      );
      const results =
        params.ResultType === 'entity_object'
          ? rows.map((r) => wrapEntity(params.EntityName, r))
          : rows.map((r) => ({ ...r }));
      return {
        Success: true,
        Results: results,
        RowCount: results.length,
        TotalRowCount: results.length,
        ErrorMessage: '',
      };
    },
    GetEntityObject: async (entityName: string) =>
      wrapEntity(entityName, { ID: randomUUID() }),
  } as unknown as IMetadataProvider;
}

function makeCtx(
  provider: IMetadataProvider,
  driverClass: 'TeamsDelegatedChat' | 'OutlookGraph' | 'GmailOAuth',
  accountOverrides: Partial<MJInboxAccountEntity> = {},
): InboxChannelProviderContext {
  const channelId =
    driverClass === 'TeamsDelegatedChat'
      ? CH_TEAMS_ID
      : driverClass === 'OutlookGraph'
        ? CH_OUTLOOK_ID
        : CH_GMAIL_ID;
  const accountId =
    driverClass === 'TeamsDelegatedChat'
      ? ACC_TEAMS_ID
      : driverClass === 'OutlookGraph'
        ? ACC_OUTLOOK_ID
        : ACC_GMAIL_ID;
  const ucaId = driverClass === 'GmailOAuth' ? UCA_GMAIL_ID : UCA_M365_ID;

  return {
    Provider: provider,
    Principal: { UserID: USER_CLAIRE_ID, ContextUser: makeUser(), IsSystem: false },
    ChannelType: {
      ID: channelId,
      Name: driverClass,
      DriverClass: driverClass,
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: accountId,
      ChannelTypeID: channelId,
      AccountScope: 'Personal',
      OwnerUserID: USER_CLAIRE_ID,
      DisplayLabel: `Claire — ${driverClass}`,
      AddressOrHandle: 'claire@cheese-federation.org',
      UserConnectedAccountID: ucaId,
      IsActive: true,
      SyncCursorJSON: null,
      ...accountOverrides,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: TEST_SECRET,
    InternalDomains: ['cheese-federation.org'],
  };
}

describe('Two-way read/unread sync across Teams, Outlook, and Gmail', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  describe('Teams viewpoint.lastMessageReadDateTime watermark', () => {
    it('ResolveTeamsChatMessageIsRead marks outbound and <= watermark messages read and > watermark messages unread', () => {
      expect(
        ResolveTeamsChatMessageIsRead({
          Direction: 'Outbound',
          MessageCreatedDateTime: '2026-12-28T10:30:00Z',
          ChatLastMessageReadDateTime: null,
        }),
      ).toBe(true);

      expect(
        ResolveTeamsChatMessageIsRead({
          Direction: 'Inbound',
          MessageCreatedDateTime: '2026-12-28T10:00:00Z',
          ChatLastMessageReadDateTime: '2026-12-28T10:05:00Z',
        }),
      ).toBe(true);

      expect(
        ResolveTeamsChatMessageIsRead({
          Direction: 'Inbound',
          MessageCreatedDateTime: '2026-12-28T10:05:00Z',
          ChatLastMessageReadDateTime: '2026-12-28T10:05:00Z',
        }),
      ).toBe(true);

      expect(
        ResolveTeamsChatMessageIsRead({
          Direction: 'Inbound',
          MessageCreatedDateTime: '2026-12-28T10:06:00Z',
          ChatLastMessageReadDateTime: '2026-12-28T10:05:00Z',
        }),
      ).toBe(false);

      expect(
        ResolveTeamsChatMessageIsRead({
          Direction: 'Inbound',
          MessageCreatedDateTime: '2026-12-28T10:00:00Z',
          ChatLastMessageReadDateTime: null,
        }),
      ).toBe(false);
    });

    it('initial Teams sync marks older messages read and newer messages unread using chat.viewpoint.lastMessageReadDateTime', async () => {
      const tables: Record<string, MockRow[]> = {};
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me/chats') && !url.includes('/members') && !url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: '19:icf-tasting@thread.v2',
                  chatType: 'group',
                  topic: 'ICF Tasting Board',
                  lastUpdatedDateTime: '2026-12-28T10:12:00Z',
                  viewpoint: {
                    isHidden: false,
                    lastMessageReadDateTime: '2026-12-28T10:05:00Z',
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'u-claire-entra', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org' },
                { userId: 'u-marco-entra', displayName: 'Marco Bellini', email: 'marco@cheese-federation.org' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'm1',
                  messageType: 'message',
                  createdDateTime: '2026-12-28T10:00:00Z',
                  from: { user: { id: 'u-marco-entra', displayName: 'Marco Bellini' } },
                  body: { contentType: 'text', content: 'Older message already read in Teams' },
                },
                {
                  id: 'm2',
                  messageType: 'message',
                  createdDateTime: '2026-12-28T10:10:00Z',
                  from: { user: { id: 'u-marco-entra', displayName: 'Marco Bellini' } },
                  body: { contentType: 'text', content: 'Newer unread message in Teams' },
                },
                {
                  id: 'm3',
                  messageType: 'message',
                  createdDateTime: '2026-12-28T10:03:00Z',
                  from: { user: { id: 'u-claire-entra', displayName: 'Claire Dubois' } },
                  body: { contentType: 'text', content: 'Outbound reply from Claire' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      await driver.SyncAccount(makeCtx(provider, 'TeamsDelegatedChat'), true);

      const msgs = tables['MJ: Inbox Messages']!;
      expect(msgs).toHaveLength(3);
      const m1 = msgs.find((m) => m.ProviderMessageID === 'teams-19:icf-tasting@thread.v2-m1')!;
      const m2 = msgs.find((m) => m.ProviderMessageID === 'teams-19:icf-tasting@thread.v2-m2')!;
      const m3 = msgs.find((m) => m.ProviderMessageID === 'teams-19:icf-tasting@thread.v2-m3')!;
      expect(m1.IsRead).toBe(true);
      expect(m2.IsRead).toBe(false);
      expect(m3.IsRead).toBe(true);

      const thread = tables['MJ: Inbox Threads']![0]!;
      expect(thread.UnreadCount).toBe(1);
      expect(thread.IsRead).toBe(false);
    });

    it('incremental Teams sync reconciles viewpoint advancement to IsRead=true & UnreadCount=0 without re-triaging or reopening archived threads', async () => {
      const threadId = '72000000-0000-4000-8000-000000000010';
      const msgId = '82000000-0000-4000-8000-000000000010';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-archive@thread.v2',
            Subject: 'ICF Standards',
            Status: 'Archived',
            IsArchived: true,
            IsRead: false,
            UnreadCount: 1,
            MessageCount: 1,
            TriageSummary: 'Preserve existing triage summary',
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: msgId,
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-archive@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-28T10:10:00Z'),
            MetadataJSON: JSON.stringify({ teamsReadWatermark: '2026-12-28T10:05:00Z' }),
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            value: [
              {
                id: '19:icf-archive@thread.v2',
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-28T10:10:00Z',
                viewpoint: {
                  isHidden: false,
                  lastMessageReadDateTime: '2026-12-28T10:20:00Z',
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      const ctx = makeCtx(provider, 'TeamsDelegatedChat', {
        SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T10:15:00Z' }),
      });

      const syncRes = await driver.SyncAccount(ctx, false);
      expect(syncRes.NewMessageIDs).toEqual([]);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(true);
      const thr = tables['MJ: Inbox Threads']![0]!;
      expect(thr.UnreadCount).toBe(0);
      expect(thr.IsRead).toBe(true);
      expect(thr.Status).toBe('Archived');
      expect(thr.IsArchived).toBe(true);
      expect(thr.TriageSummary).toBe('Preserve existing triage summary');

      // Backward watermark movement (user explicitly clicked "Mark as unread" in MS Teams) flips back to unread.
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            value: [
              {
                id: '19:icf-archive@thread.v2',
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-28T10:10:00Z',
                viewpoint: {
                  isHidden: false,
                  lastMessageReadDateTime: '2026-12-28T10:09:00Z',
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ) as typeof fetch;

      await driver.SyncAccount(ctx, false);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.Status).toBe('Archived');
    });

    it('ResolveEffectiveTeamsChatReadWatermark promotes outbound latest message when viewpoint is omitted or lags, while preserving explicit backward Mark-as-Unread', () => {
      const outboundMs = Date.parse('2026-12-28T11:00:00Z');
      // Omitted viewpoint + verified outbound latest -> promoted to outbound timestamp
      expect(
        ResolveEffectiveTeamsChatReadWatermark({
          ViewpointLastMessageReadDateTime: null,
          LatestMessageDirection: 'Outbound',
          LatestMessageTimestampMs: outboundMs,
        }),
      ).toEqual({
        WatermarkIso: '2026-12-28T11:00:00.000Z',
        WatermarkMs: outboundMs,
        MovedBackward: false,
      });

      // Lagging viewpoint + verified outbound latest -> promoted to outbound timestamp
      expect(
        ResolveEffectiveTeamsChatReadWatermark({
          ViewpointLastMessageReadDateTime: '2026-12-28T10:05:00Z',
          LatestMessageDirection: 'Outbound',
          LatestMessageTimestampMs: outboundMs,
        }),
      ).toEqual({
        WatermarkIso: '2026-12-28T11:00:00.000Z',
        WatermarkMs: outboundMs,
        MovedBackward: false,
      });

      // Explicit backward watermark move (user clicked Mark as Unread in Teams) is NOT overridden
      expect(
        ResolveEffectiveTeamsChatReadWatermark({
          ViewpointLastMessageReadDateTime: '2026-12-28T10:00:00Z',
          LatestMessageDirection: 'Outbound',
          LatestMessageTimestampMs: outboundMs,
          PreviousWatermarkMs: Date.parse('2026-12-28T11:05:00Z'),
        }),
      ).toEqual({
        WatermarkIso: '2026-12-28T10:00:00Z',
        WatermarkMs: Date.parse('2026-12-28T10:00:00Z'),
        MovedBackward: true,
      });

      // Inbound latest message after viewpoint stays strictly at viewpoint
      expect(
        ResolveEffectiveTeamsChatReadWatermark({
          ViewpointLastMessageReadDateTime: '2026-12-28T10:05:00Z',
          LatestMessageDirection: 'Inbound',
          LatestMessageTimestampMs: outboundMs,
        }),
      ).toEqual({
        WatermarkIso: '2026-12-28T10:05:00Z',
        WatermarkMs: Date.parse('2026-12-28T10:05:00Z'),
        MovedBackward: false,
      });
    });

    it('reconciles locally-unread Teams chat ranked #26+ (absent from top-25 page) to read via viewpoint.lastMessageReadDateTime', async () => {
      const oldThreadId = '72000000-0000-4000-8000-000000000026';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: oldThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-ranked-26@thread.v2',
            Subject: 'ICF Vintage Cellar Audit',
            Status: 'Open',
            IsArchived: false,
            IsRead: false,
            UnreadCount: 25,
            MessageCount: 2,
            LastMessageAt: new Date('2026-12-20T09:00:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000026',
            ThreadID: oldThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-ranked-26@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-20T08:50:00Z'),
            MetadataJSON: JSON.stringify({ teamsChatId: '19:icf-ranked-26@thread.v2' }),
          },
          {
            ID: '82000000-0000-4000-8000-000000000027',
            ThreadID: oldThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-ranked-26@thread.v2-m2',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-20T09:00:00Z'),
            MetadataJSON: JSON.stringify({ teamsChatId: '19:icf-ranked-26@thread.v2' }),
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      const requestedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/me?$select=')) {
          return new Response(
            JSON.stringify({ id: 'u-claire-entra', displayName: 'Claire Dubois', mail: 'claire@cheese-federation.org' }),
            { status: 200 },
          );
        }
        // Top-25 page contains only newer chats, NOT 19:icf-ranked-26@thread.v2
        if (url.includes('/me/chats?$top=')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: '19:icf-recent-1@thread.v2',
                  chatType: 'oneOnOne',
                  lastUpdatedDateTime: '2026-12-28T08:00:00Z',
                  viewpoint: { lastMessageReadDateTime: '2026-12-28T08:05:00Z' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        // Bounded stale-unread probe for chat ranked #26+
        if (url.includes('/me/chats/19%3Aicf-ranked-26%40thread.v2')) {
          return new Response(
            JSON.stringify({
              id: '19:icf-ranked-26@thread.v2',
              chatType: 'group',
              lastUpdatedDateTime: '2026-12-20T09:00:00Z',
              viewpoint: { lastMessageReadDateTime: '2026-12-20T09:05:00Z' },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      const res = await driver.SyncAccount(
        makeCtx(provider, 'TeamsDelegatedChat', {
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T10:00:00Z' }),
        }),
        false,
      );

      expect(res.ErrorMessage).toBeUndefined();
      expect(requestedUrls.some((u) => u.includes('/me/chats/19%3Aicf-ranked-26%40thread.v2'))).toBe(true);
      expect(tables['MJ: Inbox Messages']!.every((m) => m.IsRead === true)).toBe(true);
      const thread = tables['MJ: Inbox Threads']![0]!;
      expect(thread.UnreadCount).toBe(0);
      expect(thread.IsRead).toBe(true);
    });

    it('marks Teams chat read when Graph omits viewpoint and latest message is verified Outbound ("You:")', async () => {
      const tables: Record<string, MockRow[]> = {};
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select=')) {
          return new Response(
            JSON.stringify({ id: 'u-claire-entra', displayName: 'Claire Dubois', mail: 'claire@cheese-federation.org' }),
            { status: 200 },
          );
        }
        if (url.includes('/me/chats?$top=')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: '19:icf-outbound-no-viewpoint@thread.v2',
                  chatType: 'oneOnOne',
                  lastUpdatedDateTime: '2026-12-28T11:15:00Z',
                  // viewpoint deliberately omitted by Graph
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'u-claire-entra', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org' },
                { userId: 'u-henrik-entra', displayName: 'Henrik Lindqvist', email: 'henrik@nordic-dairy.org' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'm1',
                  messageType: 'message',
                  createdDateTime: '2026-12-28T11:10:00Z',
                  from: { user: { id: 'u-henrik-entra', displayName: 'Henrik Lindqvist' } },
                  body: { contentType: 'text', content: 'Are the Gouda scores finalized?' },
                },
                {
                  id: 'm2',
                  messageType: 'message',
                  createdDateTime: '2026-12-28T11:15:00Z',
                  from: { user: { id: 'u-claire-entra', displayName: 'Claire Dubois' } },
                  body: { contentType: 'text', content: 'Yes, published to the ICF portal!' },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      await driver.SyncAccount(makeCtx(provider, 'TeamsDelegatedChat'), true);

      const msgs = tables['MJ: Inbox Messages']!;
      expect(msgs).toHaveLength(2);
      expect(msgs.every((m) => m.IsRead === true)).toBe(true);
      const thread = tables['MJ: Inbox Threads']![0]!;
      expect(thread.UnreadCount).toBe(0);
      expect(thread.IsRead).toBe(true);
    });

    it('keeps Teams chat ranked #26+ unread when latest message is Inbound strictly after lastMessageReadDateTime', async () => {
      const unreadThreadId = '72000000-0000-4000-8000-000000000028';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: unreadThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-still-unread@thread.v2',
            Subject: 'ICF Cold Chain Logistics',
            Status: 'Open',
            IsArchived: false,
            IsRead: false,
            UnreadCount: 1,
            MessageCount: 2,
            LastMessageAt: new Date('2026-12-21T15:00:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000028',
            ThreadID: unreadThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-still-unread@thread.v2-m1',
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: true,
            SentAt: new Date('2026-12-21T14:00:00Z'),
            ReceivedAt: new Date('2026-12-21T14:00:00Z'),
          },
          {
            ID: '82000000-0000-4000-8000-000000000029',
            ThreadID: unreadThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-still-unread@thread.v2-m2',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-21T15:00:00Z'),
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select=')) {
          return new Response(
            JSON.stringify({ id: 'u-claire-entra', displayName: 'Claire Dubois', mail: 'claire@cheese-federation.org' }),
            { status: 200 },
          );
        }
        if (url.includes('/me/chats?$top=')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (url.includes('/me/chats/19%3Aicf-still-unread%40thread.v2')) {
          return new Response(
            JSON.stringify({
              id: '19:icf-still-unread@thread.v2',
              chatType: 'oneOnOne',
              lastUpdatedDateTime: '2026-12-21T15:00:00Z',
              viewpoint: { lastMessageReadDateTime: '2026-12-21T14:30:00Z' },
              lastMessagePreview: {
                id: 'm2',
                createdDateTime: '2026-12-21T15:00:00Z',
                from: { user: { id: 'u-marco-entra', displayName: 'Marco Bellini' } },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      await driver.SyncAccount(
        makeCtx(provider, 'TeamsDelegatedChat', {
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T10:00:00Z' }),
        }),
        false,
      );

      const m2 = tables['MJ: Inbox Messages']!.find((m) => m.ID === '82000000-0000-4000-8000-000000000029')!;
      expect(m2.IsRead).toBe(false);
      const thread = tables['MJ: Inbox Threads']![0]!;
      expect(thread.UnreadCount).toBe(1);
      expect(thread.IsRead).toBe(false);
    });

    it('fails soft on 404/403 deleted or forbidden Teams chats during stale-unread reconciliation without aborting sync', async () => {
      const deletedThreadId = '72000000-0000-4000-8000-000000000031';
      const forbiddenThreadId = '72000000-0000-4000-8000-000000000032';
      const healthyThreadId = '72000000-0000-4000-8000-000000000033';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: deletedThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-deleted@thread.v2',
            Subject: 'Deleted Chat',
            Status: 'Open',
            IsRead: false,
            UnreadCount: 3,
            LastMessageAt: new Date('2026-12-18T10:00:00Z'),
          },
          {
            ID: forbiddenThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-forbidden@thread.v2',
            Subject: 'Left Chat',
            Status: 'Open',
            IsRead: false,
            UnreadCount: 2,
            LastMessageAt: new Date('2026-12-18T09:00:00Z'),
          },
          {
            ID: healthyThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-healthy-26@thread.v2',
            Subject: 'ICF Jury Panel',
            Status: 'Open',
            IsRead: false,
            UnreadCount: 4,
            LastMessageAt: new Date('2026-12-18T08:00:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000033',
            ThreadID: healthyThreadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-healthy-26@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-18T08:00:00Z'),
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/me?$select=')) {
          return new Response(
            JSON.stringify({ id: 'u-claire-entra', displayName: 'Claire Dubois', mail: 'claire@cheese-federation.org' }),
            { status: 200 },
          );
        }
        if (url.includes('/me/chats?$top=')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (url.includes('icf-deleted')) {
          return new Response(JSON.stringify({ error: { code: 'NotFound' } }), { status: 404 });
        }
        if (url.includes('icf-forbidden')) {
          return new Response(JSON.stringify({ error: { code: 'Forbidden' } }), { status: 403 });
        }
        if (url.includes('icf-healthy-26')) {
          return new Response(
            JSON.stringify({
              id: '19:icf-healthy-26@thread.v2',
              chatType: 'group',
              lastUpdatedDateTime: '2026-12-18T08:00:00Z',
              viewpoint: { lastMessageReadDateTime: '2026-12-18T08:30:00Z' },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      const res = await driver.SyncAccount(
        makeCtx(provider, 'TeamsDelegatedChat', {
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T10:00:00Z' }),
        }),
        false,
      );

      expect(res.ErrorMessage).toBeUndefined();
      expect(res.ErrorHealthStatus).toBeUndefined();
      const healthyThread = tables['MJ: Inbox Threads']!.find((t) => t.ID === healthyThreadId)!;
      expect(healthyThread.UnreadCount).toBe(0);
      expect(healthyThread.IsRead).toBe(true);
      // 404/403 chats left intact without crashing sync
      expect(tables['MJ: Inbox Threads']!.find((t) => t.ID === deletedThreadId)!.UnreadCount).toBe(3);
      expect(tables['MJ: Inbox Threads']!.find((t) => t.ID === forbiddenThreadId)!.UnreadCount).toBe(2);
    });
  });

  describe('Teams outbound markChatReadForUser / markChatUnreadForUser push & graceful scope fallback', () => {
    it('pushes markChatReadForUser and markChatUnreadForUser with user.id and falls back gracefully on 403 missing scope', async () => {
      const threadId = '72000000-0000-4000-8000-000000000020';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-ops@thread.v2',
            Subject: 'ICF Ops',
            Status: 'Open',
            IsRead: false,
            UnreadCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000020',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-ops@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-28T12:00:00Z'),
            MetadataJSON: JSON.stringify({
              chatParticipants: [
                {
                  Name: 'Claire Dubois',
                  Address: 'claire@cheese-federation.org',
                  ExternalUserID: 'u-claire-entra-id',
                  TenantID: 't-icf-tenant-id',
                  IsExternal: false,
                  IsSelf: true,
                },
              ],
            }),
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
      let nextStatus = 204;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
        });
        if (nextStatus === 204) {
          return new Response(null, { status: 204 });
        }
        return new Response(JSON.stringify({ error: { code: 'Forbidden', message: 'Missing Chat.ReadWrite' } }), {
          status: nextStatus,
        });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      const ctx = makeCtx(provider, 'TeamsDelegatedChat');

      const readRes = await driver.ApplyAction(ctx, {
        Action: 'MarkRead',
        ThreadProviderID: 'teams-19:icf-ops@thread.v2',
        ProviderMessageIDs: ['teams-19:icf-ops@thread.v2-m1'],
      });
      expect(readRes.Success).toBe(true);
      expect(readRes.PropagatedToSource).toBe(true);
      expect(calls[0]!.url).toBe('https://graph.microsoft.com/v1.0/chats/19%3Aicf-ops%40thread.v2/markChatReadForUser');
      expect(calls[0]!.method).toBe('POST');
      expect(calls[0]!.body).toEqual({
        user: { id: 'u-claire-entra-id', tenantId: 't-icf-tenant-id' },
      });

      const unreadRes = await driver.ApplyAction(ctx, {
        Action: 'MarkUnread',
        ThreadProviderID: 'teams-19:icf-ops@thread.v2',
        ProviderMessageIDs: ['teams-19:icf-ops@thread.v2-m1'],
        CursorTimestamp: '2026-12-28T11:59:59.000Z',
      });
      expect(unreadRes.Success).toBe(true);
      expect(unreadRes.PropagatedToSource).toBe(true);
      expect(calls[1]!.url).toBe('https://graph.microsoft.com/v1.0/chats/19%3Aicf-ops%40thread.v2/markChatUnreadForUser');
      expect(calls[1]!.body).toEqual({
        user: { id: 'u-claire-entra-id', tenantId: 't-icf-tenant-id' },
        lastMessageReadDateTime: '2026-12-28T11:59:59.000Z',
      });

      // Missing write scope (HTTP 403) fails gracefully without throwing and never breaks local MarkRead.
      nextStatus = 403;
      const forbiddenRes = await driver.ApplyAction(ctx, {
        Action: 'MarkRead',
        ThreadProviderID: 'teams-19:icf-ops@thread.v2',
        ProviderMessageIDs: ['teams-19:icf-ops@thread.v2-m1'],
      });
      expect(forbiddenRes.Success).toBe(false);
      expect(forbiddenRes.PropagatedToSource).toBe(false);
      expect(forbiddenRes.ErrorMessage).toContain('Chat.ReadWrite');
    });

    it('InboxService.UpdateAccessibleThread persists local message read state and pushes Teams markChatUnreadForUser cursor even when Graph 403 occurs', async () => {
      const threadId = '72000000-0000-4000-8000-000000000025';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Channel Types': [
          { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: ACC_TEAMS_ID,
            ChannelTypeID: CH_TEAMS_ID,
            AccountScope: 'Personal',
            OwnerUserID: USER_CLAIRE_ID,
            DisplayLabel: 'Claire Teams',
            AddressOrHandle: 'claire@cheese-federation.org',
            UserConnectedAccountID: UCA_M365_ID,
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-service@thread.v2',
            Subject: 'ICF Board',
            Status: 'Open',
            IsRead: false,
            UnreadCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000025',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-service@thread.v2-m1',
            SourceChannelKind: 'Teams',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-28T14:00:00.000Z'),
            MetadataJSON: JSON.stringify({
              teamsReadWatermark: '2026-12-28T13:55:00.000Z',
              chatParticipants: [
                {
                  Name: 'Claire Dubois',
                  Address: 'claire@cheese-federation.org',
                  ExternalUserID: 'u-claire-entra-id',
                  TenantID: 't-icf-tenant-id',
                  IsExternal: false,
                  IsSelf: true,
                },
              ],
            }),
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      const postBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
      let status = 403;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        postBodies.push({
          url: String(input),
          body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
        });
        return status === 204
          ? new Response(null, { status: 204 })
          : new Response('Forbidden', { status });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const service = new InboxService({ HmacSecret: TEST_SECRET });
      const user = makeUser();

      // MarkRead succeeds locally even when Graph returns 403 (missing Chat.ReadWrite scope).
      const readOutcome = await service.UpdateAccessibleThread(provider, user, threadId, { IsRead: true });
      expect(readOutcome.Success).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(0);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(true);

      // MarkUnread flips local thread + message unread and sends 1s rewind timestamp to markChatUnreadForUser.
      status = 204;
      const unreadOutcome = await service.UpdateAccessibleThread(provider, user, threadId, { IsRead: false });
      expect(unreadOutcome.Success).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(false);
      const unreadCall = postBodies.find((c) => c.url.includes('markChatUnreadForUser'));
      expect(unreadCall).toBeDefined();
      expect(unreadCall!.body).toEqual({
        user: { id: 'u-claire-entra-id', tenantId: 't-icf-tenant-id' },
        lastMessageReadDateTime: '2026-12-28T13:59:59.000Z',
      });

      // R1-H2: If local MarkUnread occurred while Graph write-back returned 403, a subsequent sync
      // with an UNCHANGED Teams viewpoint watermark must NOT silently revert local unread back to read.
      tables['MJ: Inbox Messages']![0]!.MetadataJSON = JSON.stringify({
        teamsReadWatermark: '2026-12-28T14:05:00.000Z',
        chatParticipants: [
          {
            Name: 'Claire Dubois',
            Address: 'claire@cheese-federation.org',
            ExternalUserID: 'u-claire-entra-id',
            TenantID: 't-icf-tenant-id',
            IsExternal: false,
            IsSelf: true,
          },
        ],
      });
      globalThis.fetch = vi.fn(async () =>
        new Response(
          JSON.stringify({
            value: [
              {
                id: '19:icf-service@thread.v2',
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-28T14:00:00.000Z',
                viewpoint: { lastMessageReadDateTime: '2026-12-28T14:05:00.000Z' },
              },
            ],
          }),
          { status: 200 },
        ),
      ) as typeof fetch;

      const teamsDriver = new TeamsDelegatedChatInboxProvider();
      await teamsDriver.SyncAccount(
        makeCtx(provider, 'TeamsDelegatedChat', {
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T14:02:00.000Z' }),
        }),
        false,
      );
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
    });
  });

  describe('Outlook & Gmail existing-message read-state reconciliation and in-flight push guard', () => {
    it('reconciles existing Outlook unread -> read and read -> unread via re-sync without re-triaging or reopening archived threads', async () => {
      const threadId = '72000000-0000-4000-8000-000000000030';
      const msgId = '82000000-0000-4000-8000-000000000030';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_OUTLOOK_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'conv-outlook-1',
            Subject: 'ICF Annual Audit',
            Status: 'Archived',
            IsArchived: true,
            IsRead: false,
            UnreadCount: 1,
            MessageCount: 1,
            TriageSummary: 'Existing Outlook triage',
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: msgId,
            ThreadID: threadId,
            AccountID: ACC_OUTLOOK_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'outlook-msg-1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
          },
        ],
      };

      const provider = createInMemoryProvider(tables);
      const ctx = makeCtx(provider, 'OutlookGraph', {
        SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T09:00:00Z' }),
      });

      // 1. Direct re-sync via PersistNormalizedSyncItems marks unread -> read without creating a new message or reopening archive.
      const res1 = await PersistNormalizedSyncItems(
        ctx,
        [
          {
            ProviderThreadID: 'conv-outlook-1',
            ProviderMessageID: 'outlook-msg-1',
            Direction: 'Inbound',
            SenderName: 'Henrik Lindholm',
            SenderAddress: 'henrik@cheese-federation.org',
            Recipients: [{ Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
            Subject: 'ICF Annual Audit',
            BodyPlainText: 'Audit schedule attached.',
            ReceivedAt: new Date('2026-12-28T08:00:00Z'),
            IsRead: true,
            HasExplicitReadState: true,
            CursorTimestampMs: Date.parse('2026-12-28T08:00:00Z'),
          },
        ],
        'test',
      );
      expect(res1.NewMessageIDs).toEqual([]);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(0);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!.Status).toBe('Archived');
      expect(tables['MJ: Inbox Threads']![0]!.TriageSummary).toBe('Existing Outlook triage');

      // 2. Incremental OutlookGraph sync picks up read -> unread from Graph lastModifiedDateTime delta.
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-outlook-token',
        ConnectedAccountID: UCA_M365_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      const mockCommDriver = {
        GetMessages: vi.fn(async () => ({ Success: true, Messages: [], SourceData: [] })),
      } as unknown as BaseCommunicationProvider;
      vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(mockCommDriver);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('lastModifiedDateTime')) {
          return new Response(
            JSON.stringify({ value: [{ id: 'outlook-msg-1', isRead: false }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ responses: [] }), { status: 200 });
      }) as typeof fetch;

      const outlookDriver = new OutlookGraphInboxProvider();
      const incRes = await outlookDriver.SyncAccount(ctx, false);
      expect(incRes.NewMessageIDs).toEqual([]);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.Status).toBe('Archived');
    });

    it('Gmail incremental history.list reconciles UNREAD labelRemoved and labelAdded without re-triaging or reopening archived threads', async () => {
      const archivedThreadId = '72000000-0000-4000-8000-000000000040';
      const openThreadId = '72000000-0000-4000-8000-000000000041';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: archivedThreadId,
            AccountID: ACC_GMAIL_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'gthr-1',
            Subject: 'ICF Press Release',
            Status: 'Archived',
            IsArchived: true,
            IsRead: false,
            UnreadCount: 1,
            MessageCount: 1,
          },
          {
            ID: openThreadId,
            AccountID: ACC_GMAIL_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'gthr-2',
            Subject: 'ICF Cheese Expo',
            Status: 'Open',
            IsArchived: false,
            IsRead: true,
            UnreadCount: 0,
            MessageCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000040',
            ThreadID: archivedThreadId,
            AccountID: ACC_GMAIL_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'gm-1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
          },
          {
            ID: '82000000-0000-4000-8000-000000000041',
            ThreadID: openThreadId,
            AccountID: ACC_GMAIL_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'gm-2',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: true,
          },
        ],
      };

      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        AccessToken: 'fake-gmail-token',
        ConnectedAccountID: UCA_GMAIL_ID,
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/labels')) {
          return new Response(
            JSON.stringify({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/history?')) {
          expect(url).toContain('historyTypes=labelAdded');
          expect(url).toContain('historyTypes=labelRemoved');
          return new Response(
            JSON.stringify({
              historyId: '5002',
              history: [
                {
                  id: '5001',
                  labelsRemoved: [{ message: { id: 'gm-1', threadId: 'gthr-1' }, labelIds: ['UNREAD'] }],
                  labelsAdded: [{ message: { id: 'gm-2', threadId: 'gthr-2' }, labelIds: ['UNREAD'] }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/gm-1?format=minimal')) {
          return new Response(
            JSON.stringify({ id: 'gm-1', threadId: 'gthr-1', historyId: '5002', labelIds: [] }),
            { status: 200 },
          );
        }
        if (url.includes('/messages/gm-2?format=minimal')) {
          return new Response(
            JSON.stringify({ id: 'gm-2', threadId: 'gthr-2', historyId: '5002', labelIds: ['INBOX', 'UNREAD'] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new GmailOAuthInboxProvider();
      const ctx = makeCtx(provider, 'GmailOAuth', {
        SyncCursorJSON: JSON.stringify({ historyId: '5000' }),
      });

      const syncRes = await driver.SyncAccount(ctx, false);
      expect(syncRes.NewMessageIDs).toEqual([]);

      const gm1 = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'gm-1')!;
      const gm2 = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'gm-2')!;
      expect(gm1.IsRead).toBe(true);
      expect(gm2.IsRead).toBe(false);

      const t1 = tables['MJ: Inbox Threads']!.find((t) => t.ID === archivedThreadId)!;
      const t2 = tables['MJ: Inbox Threads']!.find((t) => t.ID === openThreadId)!;
      expect(t1.IsRead).toBe(true);
      expect(t1.UnreadCount).toBe(0);
      expect(t1.Status).toBe('Archived');
      expect(t1.IsArchived).toBe(true);
      expect(t2.IsRead).toBe(false);
      expect(t2.UnreadCount).toBe(1);
      expect(JSON.parse(syncRes.NextCursorJSON ?? '{}').historyId).toBe('5002');

      // R1-M5: If messages.get(minimal) fails transiently (e.g. HTTP 500), Gmail holds historyId so next sync retries!
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/labels')) {
          return new Response(
            JSON.stringify({ labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/history?')) {
          return new Response(
            JSON.stringify({
              historyId: '5010',
              history: [
                {
                  id: '5009',
                  labelsRemoved: [{ message: { id: 'gm-2', threadId: 'gthr-2' }, labelIds: ['UNREAD'] }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('Transient 500', { status: 500 });
      }) as typeof fetch;

      const failedRes = await driver.SyncAccount(
        makeCtx(provider, 'GmailOAuth', {
          SyncCursorJSON: JSON.stringify({ historyId: '5002' }),
        }),
        false,
      );
      expect(JSON.parse(failedRes.NextCursorJSON ?? '{}').historyId).toBe('5002');
    });

    it('never overwrites an explicit in-flight local MarkRead before outbound push finishes', async () => {
      const threadId = '72000000-0000-4000-8000-000000000050';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_OUTLOOK_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'conv-inflight',
            Subject: 'ICF Contract',
            Status: 'Open',
            IsRead: true,
            UnreadCount: 0,
            MessageCount: 1,
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000050',
            ThreadID: threadId,
            AccountID: ACC_OUTLOOK_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'outlook-inflight-1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: true,
          },
        ],
      };

      const provider = createInMemoryProvider(tables);
      const ctx = makeCtx(provider, 'OutlookGraph');

      const token = BeginLocalReadStatePush(threadId);
      try {
        const skipped = await ReconcileExistingMessagesReadState(ctx, [
          { ProviderMessageID: 'outlook-inflight-1', IsRead: false },
        ]);
        expect(skipped.UpdatedMessageCount).toBe(0);
        expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(true);
        expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(true);
      } finally {
        EndLocalReadStatePush(threadId, token);
      }

      // After outbound push settles, explicit provider unread reconciles cleanly.
      const applied = await ReconcileExistingMessagesReadState(ctx, [
        { ProviderMessageID: 'outlook-inflight-1', IsRead: false },
      ]);
      expect(applied.UpdatedMessageCount).toBe(1);
      expect(tables['MJ: Inbox Messages']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
    });
  });
});
