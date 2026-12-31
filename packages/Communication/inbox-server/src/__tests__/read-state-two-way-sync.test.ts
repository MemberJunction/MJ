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
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';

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

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsAll = true;
    let inQuote = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "'") {
        if (inQuote && s[i + 1] === "'") {
          i++;
          continue;
        }
        inQuote = !inQuote;
      } else if (!inQuote) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0 && i < s.length - 1) {
            wrapsAll = false;
            break;
          }
        }
      }
    }
    if (!wrapsAll) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelBoolean(expr: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;
  const kwLen = keyword.length;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === "'") {
      if (inQuote && expr[i + 1] === "'") {
        i++;
        continue;
      }
      inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (depth === 0) {
        const slice = expr.slice(i, i + kwLen).toUpperCase();
        const prevChar = i > 0 ? expr[i - 1] : ' ';
        const nextChar = i + kwLen < expr.length ? expr[i + kwLen] : ' ';
        if (slice === keyword && /\s/.test(prevChar!) && /\s/.test(nextChar!)) {
          parts.push(expr.slice(start, i).trim());
          start = i + kwLen;
          i += kwLen - 1;
        }
      }
    }
  }
  parts.push(expr.slice(start).trim());
  return parts.filter(Boolean);
}

function compareFieldValues(rawActual: unknown, rawExpected: string): number {
  if (rawActual instanceof Date) {
    const expectedMs = Date.parse(rawExpected);
    if (Number.isFinite(expectedMs)) {
      return rawActual.getTime() - expectedMs;
    }
    return rawActual.toISOString().localeCompare(rawExpected);
  }
  if (typeof rawActual === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(rawExpected)) {
    const actualMs = Date.parse(rawActual);
    const expectedMs = Date.parse(rawExpected);
    if (Number.isFinite(actualMs) && Number.isFinite(expectedMs)) {
      return actualMs - expectedMs;
    }
  }
  return String(rawActual ?? '').toLowerCase().localeCompare(rawExpected.toLowerCase());
}

function matchesFilter(row: MockRow, filter: string): boolean {
  const s = stripOuterParens(filter);
  if (!s) return true;
  const orParts = splitTopLevelBoolean(s, 'OR');
  if (orParts.length > 1) {
    return orParts.some((p) => matchesFilter(row, p));
  }
  const andParts = splitTopLevelBoolean(s, 'AND');
  if (andParts.length > 1) {
    return andParts.every((p) => matchesFilter(row, p));
  }
  const isNullMatch = /^(\w+)\s+IS\s+NULL$/i.exec(s);
  if (isNullMatch) {
    const val = row[isNullMatch[1]!];
    return val === null || val === undefined;
  }
  const eqStr = /^(\w+)\s*=\s*'((?:''|[^'])*)'$/i.exec(s);
  if (eqStr) {
    const expected = eqStr[2]!.replace(/''/g, "'");
    const actual = row[eqStr[1]!];
    if (actual === null || actual === undefined) return false;
    return compareFieldValues(actual, expected) === 0;
  }
  const ltStr = /^(\w+)\s*<\s*'((?:''|[^'])*)'$/i.exec(s);
  if (ltStr) {
    const expected = ltStr[2]!.replace(/''/g, "'");
    const actual = row[ltStr[1]!];
    if (actual === null || actual === undefined) return false;
    return compareFieldValues(actual, expected) < 0;
  }
  const eqNum = /^(\w+)\s*=\s*(\d+)$/i.exec(s);
  if (eqNum) {
    const field = eqNum[1]!;
    const expected = Number(eqNum[2]!);
    const val = row[field];
    if (typeof val === 'boolean') return (val ? 1 : 0) === expected;
    return Number(val ?? 0) === expected;
  }
  const gtMatch = /^(\w+)\s*>\s*(\d+)$/i.exec(s);
  if (gtMatch) {
    const val = Number(row[gtMatch[1]!] ?? 0);
    return val > Number(gtMatch[2]!);
  }
  const inMatch = /^(\w+)\s+IN\s*\((.+)\)$/i.exec(s);
  if (inMatch) {
    const field = inMatch[1]!;
    const rawValues = inMatch[2]!.split(',').map((item) => item.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
    return rawValues.includes(String(row[field] ?? '').toLowerCase());
  }
  return true;
}

function sortRowsByOrderBy(rows: MockRow[], orderBy?: string): MockRow[] {
  if (!orderBy || !orderBy.trim()) return rows;
  const specs = orderBy.split(',').map((part) => {
    const tokens = part.trim().split(/\s+/);
    return { Field: tokens[0]!, Desc: (tokens[1] ?? 'ASC').toUpperCase() === 'DESC' };
  });
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const va = a[spec.Field];
      const vb = b[spec.Field];
      if (va == null && vb == null) continue;
      if (va == null) return spec.Desc ? 1 : -1;
      if (vb == null) return spec.Desc ? -1 : 1;
      let cmp = 0;
      if (va instanceof Date && vb instanceof Date) {
        cmp = va.getTime() - vb.getTime();
      } else if (typeof va === 'number' && typeof vb === 'number') {
        cmp = va - vb;
      } else {
        cmp = String(va).toLowerCase().localeCompare(String(vb).toLowerCase());
      }
      if (cmp !== 0) return spec.Desc ? -cmp : cmp;
    }
    return 0;
  });
}

function createInMemoryProvider(tables: Record<string, MockRow[]>): IMetadataProvider {
  const getTable = (entityName: string): MockRow[] => {
    if (!tables[entityName]) tables[entityName] = [];
    return tables[entityName]!;
  };

  const wrapEntity = (entityName: string, backing: MockRow): MockRow => {
    const obj: MockRow = { ...backing };
    obj.CheckPermissions = () => true;
    obj.Load = async (id: string) => {
      const table = getTable(entityName);
      const found = table.find((r) => UUIDsEqual(r.ID, id));
      if (!found) return false;
      Object.assign(obj, found);
      return true;
    };
    obj.Save = async () => {
      const table = getTable(entityName);
      if (!obj.ID) obj.ID = randomUUID();
      const idx = table.findIndex((r) => UUIDsEqual(r.ID, obj.ID));
      const stored: MockRow = { ...obj };
      delete stored.Save;
      delete stored.Delete;
      delete stored.Load;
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
      const idx = table.findIndex((r) => UUIDsEqual(r.ID, obj.ID));
      if (idx >= 0) table.splice(idx, 1);
      return true;
    };
    return obj;
  };

  const makeEntityInfo = (name: string) => ({
    Name: name,
    Fields: [],
    FieldLevelSecurityApplies: false,
    get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
    CheckPermissions: () => true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    GetDeniedUpdateFields: () => [],
  });

  return {
    Entities: [],
    EntityByName: (name: string) => makeEntityInfo(name),
    RunView: async (params: {
      EntityName: string;
      ExtraFilter?: string;
      OrderBy?: string;
      MaxRows?: number;
      ResultType?: string;
    }) => {
      let rows = getTable(params.EntityName).filter((row) =>
        matchesFilter(row, typeof params.ExtraFilter === 'string' ? params.ExtraFilter : ''),
      );
      if (params.OrderBy) {
        rows = sortRowsByOrderBy(rows, params.OrderBy);
      }
      const totalCount = rows.length;
      if (typeof params.MaxRows === 'number' && params.MaxRows > 0) {
        rows = rows.slice(0, params.MaxRows);
      }
      const results =
        params.ResultType === 'entity_object'
          ? rows.map((r) => wrapEntity(params.EntityName, r))
          : rows.map((r) => ({ ...r }));
      return {
        Success: true,
        Results: results,
        RowCount: results.length,
        TotalRowCount: totalCount,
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
      CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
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
        PromotedFromOutbound: true,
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
        PromotedFromOutbound: true,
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
        PromotedFromOutbound: false,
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
        PromotedFromOutbound: false,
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

      const m2 = tables['MJ: Inbox Messages']!.find((m) => UUIDsEqual(m.ID, '82000000-0000-4000-8000-000000000029'))!;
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
      const healthyThread = tables['MJ: Inbox Threads']!.find((t) => UUIDsEqual(t.ID, healthyThreadId))!;
      expect(healthyThread.UnreadCount).toBe(0);
      expect(healthyThread.IsRead).toBe(true);
      // 404/403 chats left intact without crashing sync
      expect(tables['MJ: Inbox Threads']!.find((t) => UUIDsEqual(t.ID, deletedThreadId))!.UnreadCount).toBe(3);
      expect(tables['MJ: Inbox Threads']!.find((t) => UUIDsEqual(t.ID, forbiddenThreadId))!.UnreadCount).toBe(2);
    });

    it('H1: preserves Teams backward Mark-as-Unread watermark across full SyncAccount even when newest message is Outbound', async () => {
      const threadId = '72000000-0000-4000-8000-000000000041';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-backward-outbound@thread.v2',
            Subject: 'ICF Backward Watermark Check',
            Status: 'Open',
            IsArchived: false,
            IsRead: true,
            UnreadCount: 0,
            MessageCount: 2,
            LastMessageAt: new Date('2026-12-28T11:00:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000041',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-backward-outbound@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: true,
            ReceivedAt: new Date('2026-12-28T10:30:00Z'),
            MetadataJSON: JSON.stringify({
              teamsChatId: '19:icf-backward-outbound@thread.v2',
              teamsReadWatermark: '2026-12-28T11:05:00.000Z',
            }),
          },
          {
            ID: '82000000-0000-4000-8000-000000000042',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-backward-outbound@thread.v2-m2',
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'Sent',
            IsRead: true,
            SentAt: new Date('2026-12-28T11:00:00Z'),
            ReceivedAt: new Date('2026-12-28T11:00:00Z'),
            MetadataJSON: JSON.stringify({
              teamsChatId: '19:icf-backward-outbound@thread.v2',
              teamsReadWatermark: '2026-12-28T11:05:00.000Z',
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
                  id: '19:icf-backward-outbound@thread.v2',
                  chatType: 'oneOnOne',
                  lastUpdatedDateTime: '2026-12-28T11:00:00Z',
                  // User explicitly marked unread in Teams -> watermark moved backward before m1
                  viewpoint: { lastMessageReadDateTime: '2026-12-28T10:00:00Z' },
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
      const ctx = makeCtx(provider, 'TeamsDelegatedChat', {
        SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T11:05:00Z' }),
      });

      await driver.SyncAccount(ctx, false);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);

      // Second sync with the same backward watermark must STILL remain unread (override persists!).
      await driver.SyncAccount(ctx, false);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
    });

    it('H2: ignores unconfirmed Queued Undo / Pending Approval / Sending outbound rows when evaluating Teams read watermark', async () => {
      const threadId = '72000000-0000-4000-8000-000000000043';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-queued-outbox@thread.v2',
            Subject: 'ICF Queued Undo Reply',
            Status: 'Open',
            IsArchived: false,
            IsRead: false,
            UnreadCount: 1,
            MessageCount: 2,
            LastMessageAt: new Date('2026-12-28T12:00:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000043',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-queued-outbox@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: false,
            ReceivedAt: new Date('2026-12-28T11:30:00Z'),
          },
          {
            ID: '82000000-0000-4000-8000-000000000044',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'pending-outbox-44',
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'Queued Undo',
            IsRead: true,
            SentAt: new Date('2026-12-28T12:00:00Z'),
            ReceivedAt: new Date('2026-12-28T12:00:00Z'),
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
        if (url.includes('icf-queued-outbox')) {
          return new Response(
            JSON.stringify({
              id: '19:icf-queued-outbox@thread.v2',
              chatType: 'oneOnOne',
              lastUpdatedDateTime: '2026-12-28T11:30:00Z',
              // Graph omits viewpoint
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
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T12:05:00Z' }),
        }),
        false,
      );

      // Inbound message MUST remain unread because the queued outbound message is NOT confirmed sent!
      const inboundMsg = tables['MJ: Inbox Messages']!.find((m) =>
        UUIDsEqual(m.ID, '82000000-0000-4000-8000-000000000043'),
      )!;
      expect(inboundMsg.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
    });

    it('H3: preserves local Mark-as-Unread durable override across subsequent Teams syncs when Graph returns 403 or omits viewpoint', async () => {
      const threadId = '72000000-0000-4000-8000-000000000045';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Channel Types': [
          {
            ID: CH_TEAMS_ID,
            Name: 'Teams',
            DriverClass: 'TeamsDelegatedChat',
            CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
            IsActive: true,
          },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: ACC_TEAMS_ID,
            ChannelTypeID: CH_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            AccountScope: 'Personal',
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
            ProviderThreadID: 'teams-19:icf-manual-override@thread.v2',
            Subject: 'ICF Manual Unread Override',
            Status: 'Open',
            IsArchived: false,
            IsRead: true,
            UnreadCount: 0,
            MessageCount: 2,
            LastMessageAt: new Date('2026-12-28T11:15:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000000045',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-manual-override@thread.v2-m1',
            Direction: 'Inbound',
            IsDraft: false,
            OutboxState: 'None',
            IsRead: true,
            ReceivedAt: new Date('2026-12-28T11:10:00Z'),
            MetadataJSON: JSON.stringify({ teamsChatId: '19:icf-manual-override@thread.v2' }),
          },
          {
            ID: '82000000-0000-4000-8000-000000000046',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-manual-override@thread.v2-m2',
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'Sent',
            IsRead: true,
            SentAt: new Date('2026-12-28T11:15:00Z'),
            ReceivedAt: new Date('2026-12-28T11:15:00Z'),
            MetadataJSON: JSON.stringify({ teamsChatId: '19:icf-manual-override@thread.v2' }),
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
        if (url.includes('markChatUnreadForUser')) {
          // Simulate missing Chat.ReadWrite scope on Graph write-back
          return new Response(JSON.stringify({ error: { code: 'Forbidden' } }), { status: 403 });
        }
        if (url.includes('/me/chats?$top=')) {
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }
        if (url.includes('icf-manual-override')) {
          return new Response(
            JSON.stringify({
              id: '19:icf-manual-override@thread.v2',
              chatType: 'oneOnOne',
              lastUpdatedDateTime: '2026-12-28T11:15:00Z',
              // Graph omits viewpoint while latest message is Outbound!
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const user = makeUser();

      // User manually marks thread unread in MJ Inbox
      const markRes = await svc.UpdateAccessibleThread(provider, user, threadId, { IsRead: false });
      expect(markRes.Success).toBe(true);
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);

      // Subsequent Teams sync must respect the durable manual override and keep it unread!
      const driver = new TeamsDelegatedChatInboxProvider();
      await driver.SyncAccount(
        makeCtx(provider, 'TeamsDelegatedChat', {
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T12:00:00Z' }),
        }),
        false,
      );
      expect(tables['MJ: Inbox Threads']![0]!.IsRead).toBe(false);
      expect(tables['MJ: Inbox Threads']![0]!.UnreadCount).toBe(1);
    });

    it('M1 + M2 + M3: rotates stale-unread cursor past #51+ without starvation, heals drifted UnreadCount, and lets newer inbound lastMessagePreview prevent false outbound promotion', async () => {
      const threads: MockRow[] = [];
      const messages: MockRow[] = [];
      // R2-L1: Seed 60 stale unread threads (> TEAMS_STALE_UNREAD_RECONCILE_LIMIT = 50) so Sync #1 visits #1..50
      // and Sync #2 rotates via the cursor to #51..60 without starving older chats!
      for (let i = 1; i <= 60; i++) {
        const padded = String(i).padStart(2, '0');
        const tid = `72000000-0000-4000-8000-0000000010${padded}`;
        const mid = `82000000-0000-4000-8000-0000000010${padded}`;
        const ts = new Date(Date.parse('2026-12-20T00:00:00Z') + (61 - i) * 60_000);
        threads.push({
          ID: tid,
          AccountID: ACC_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: `teams-19:icf-batch-${padded}@thread.v2`,
          Subject: `ICF Batch Chat ${padded}`,
          Status: 'Open',
          IsArchived: false,
          IsRead: false,
          UnreadCount: i === 60 ? 2 : 1,
          MessageCount: 1,
          LastMessageAt: ts,
        });
        messages.push({
          ID: mid,
          ThreadID: tid,
          AccountID: ACC_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: `teams-19:icf-batch-${padded}@thread.v2-m1`,
          Direction: i === 59 ? 'Outbound' : 'Inbound',
          IsDraft: false,
          OutboxState: i === 59 ? 'Sent' : 'None',
          // Thread 60 has drifted UnreadCount=2 while its message is already IsRead=true!
          IsRead: i === 60,
          SentAt: i === 59 ? ts : null,
          ReceivedAt: ts,
        });
      }

      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': threads,
        'MJ: Inbox Messages': messages,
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
        const match = /icf-batch-(\d\d)/.exec(url);
        if (match) {
          const num = Number(match[1]!);
          const padded = match[1]!;
          if (num === 59) {
            // M3: Persisted latest is Outbound, but Graph lastMessagePreview shows a NEWER Inbound message!
            return new Response(
              JSON.stringify({
                id: `19:icf-batch-${padded}@thread.v2`,
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-20T01:30:00Z',
                lastMessagePreview: {
                  id: 'm-newer-inbound',
                  createdDateTime: '2026-12-20T01:30:00Z',
                  from: { user: { id: 'u-henrik-entra', displayName: 'Henrik Lindqvist' } },
                },
              }),
              { status: 200 },
            );
          }
          if (num >= 51) {
            return new Response(
              JSON.stringify({
                id: `19:icf-batch-${padded}@thread.v2`,
                chatType: 'oneOnOne',
                lastUpdatedDateTime: '2026-12-20T01:00:00Z',
                viewpoint: { lastMessageReadDateTime: '2026-12-21T00:00:00Z' },
              }),
              { status: 200 },
            );
          }
          // Chats #1..50 are genuinely still unread
          return new Response(
            JSON.stringify({
              id: `19:icf-batch-${padded}@thread.v2`,
              chatType: 'oneOnOne',
              lastUpdatedDateTime: '2026-12-20T01:00:00Z',
              viewpoint: { lastMessageReadDateTime: '2026-12-19T00:00:00Z' },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }) as typeof fetch;

      const provider = createInMemoryProvider(tables);
      const driver = new TeamsDelegatedChatInboxProvider();
      const ctx = makeCtx(provider, 'TeamsDelegatedChat', {
        ID: '52000000-0000-4000-8000-000000009999',
        SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T10:00:00Z' }),
      });
      // Re-point AccountID to our isolated test account so rotating cursor starts fresh
      for (const row of threads) row.AccountID = ctx.Account.ID;
      for (const row of messages) row.AccountID = ctx.Account.ID;

      // Sync #1 probes chats #1..50 (chat #51 not yet reached); Sync #2 rotates to #51..60!
      await driver.SyncAccount(ctx, false);
      const t51AfterFirst = tables['MJ: Inbox Threads']!.find((t) =>
        UUIDsEqual(t.ID, '72000000-0000-4000-8000-000000001051'),
      )!;
      expect(t51AfterFirst.IsRead).toBe(false);

      await driver.SyncAccount(ctx, false);

      // M1: Chat #51 reconciled to read on second cycle past the 50-thread cursor boundary!
      const t51 = tables['MJ: Inbox Threads']!.find((t) =>
        UUIDsEqual(t.ID, '72000000-0000-4000-8000-000000001051'),
      )!;
      expect(t51.IsRead).toBe(true);
      expect(t51.UnreadCount).toBe(0);

      // M2: Drifted thread #60 (all messages already IsRead=true, thread had UnreadCount=2) is healed!
      const t60 = tables['MJ: Inbox Threads']!.find((t) =>
        UUIDsEqual(t.ID, '72000000-0000-4000-8000-000000001060'),
      )!;
      expect(t60.IsRead).toBe(true);
      expect(t60.UnreadCount).toBe(0);

      // M3: Chat #59 had a newer inbound lastMessagePreview so it MUST NOT be falsely marked read!
      const t59 = tables['MJ: Inbox Threads']!.find((t) =>
        UUIDsEqual(t.ID, '72000000-0000-4000-8000-000000001059'),
      )!;
      expect(t59.IsRead).toBe(false);
    });

    it('M8: serializes concurrent new-tag creation in InboxService.SetThreadTags with zero duplicate MJ: Tags rows', async () => {
      const t1 = '72000000-0000-4000-8000-000000002001';
      const t2 = '72000000-0000-4000-8000-000000002002';
      const t3 = '72000000-0000-4000-8000-000000002003';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Channel Types': [
          { ID: CH_TEAMS_ID, Name: 'Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Accounts': [
          {
            ID: ACC_TEAMS_ID,
            ChannelTypeID: CH_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            AccountScope: 'Personal',
            DisplayLabel: 'Claire Teams',
            AddressOrHandle: 'claire@cheese-federation.org',
            IsActive: true,
          },
        ],
        'MJ: Inbox Threads': [
          { ID: t1, AccountID: ACC_TEAMS_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'p1', Subject: 'T1', Status: 'Open', IsRead: true, UnreadCount: 0 },
          { ID: t2, AccountID: ACC_TEAMS_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'p2', Subject: 'T2', Status: 'Open', IsRead: true, UnreadCount: 0 },
          { ID: t3, AccountID: ACC_TEAMS_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: 'p3', Subject: 'T3', Status: 'Open', IsRead: true, UnreadCount: 0 },
        ],
        'MJ: Tags': [],
        'MJ: Tagged Items': [],
        Entities: [{ ID: '11000000-0000-4000-8000-000000000001', Name: 'MJ: Inbox Threads' }],
      };

      const baseProvider = createInMemoryProvider(tables);
      // Enforce unique Name constraint on MJ: Tags to prove concurrent bulk calls never race!
      const origGetEntityObject = baseProvider.GetEntityObject.bind(baseProvider);
      const strictProvider = {
        ...baseProvider,
        EntityByName: (name: string) => ({
          ...(baseProvider.EntityByName(name) as Record<string, unknown>),
          ID: name === 'MJ: Inbox Threads' ? '11000000-0000-4000-8000-000000000001' : '11000000-0000-4000-8000-000000000002',
        }),
        GetEntityObject: async (entityName: string, user: UserInfo) => {
          const obj = (await origGetEntityObject(entityName, user)) as unknown as MockRow;
          if (entityName === 'MJ: Tags') {
            const origSave = obj.Save!;
            obj.Save = async () => {
              await new Promise((r) => setTimeout(r, 5));
              const dup = tables['MJ: Tags']!.some(
                (t) => String(t.Name ?? '').toLowerCase() === String(obj.Name ?? '').toLowerCase(),
              );
              if (dup) {
                (obj as Record<string, unknown>).LatestResult = { CompleteMessage: 'UNIQUE KEY constraint violation' };
                return false;
              }
              return origSave();
            };
          }
          return obj;
        },
      } as unknown as IMetadataProvider;

      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      const user = makeUser();
      const results = await Promise.all([
        svc.SetThreadTags(strictProvider, user, t1, ['GenevaVIP'], 'add'),
        svc.SetThreadTags(strictProvider, user, t2, ['GenevaVIP'], 'add'),
        svc.SetThreadTags(strictProvider, user, t3, ['GenevaVIP'], 'add'),
      ]);

      expect(results.every((r) => r.Success)).toBe(true);
      expect(tables['MJ: Tags']).toHaveLength(1);
      expect(tables['MJ: Tagged Items']).toHaveLength(3);
    });

    it('R2-H1: isolates concurrent new-tag creation cleanly across independent database providers', async () => {
      const makeProviderEnv = (connStr: string, threadId: string) => {
        const tables: Record<string, MockRow[]> = {
          'MJ: Inbox Channel Types': [
            { ID: CH_TEAMS_ID, Name: 'Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
          ],
          'MJ: Inbox Accounts': [
            {
              ID: ACC_TEAMS_ID,
              ChannelTypeID: CH_TEAMS_ID,
              OwnerUserID: USER_CLAIRE_ID,
              AccountScope: 'Personal',
              DisplayLabel: 'Claire Teams',
              AddressOrHandle: 'claire@cheese-federation.org',
              IsActive: true,
            },
          ],
          'MJ: Inbox Threads': [
            { ID: threadId, AccountID: ACC_TEAMS_ID, OwnerUserID: USER_CLAIRE_ID, ProviderThreadID: `p-${threadId}`, Subject: 'T', Status: 'Open', IsRead: true, UnreadCount: 0 },
          ],
          'MJ: Tags': [],
          'MJ: Tagged Items': [],
        };
        const base = createInMemoryProvider(tables);
        const provider = {
          ...base,
          InstanceConnectionString: connStr,
          EntityByName: (name: string) => ({
            ...(base.EntityByName(name) as Record<string, unknown>),
            ID: '11000000-0000-4000-8000-000000000001',
          }),
        } as unknown as IMetadataProvider;
        return { tables, provider };
      };

      const envA = makeProviderEnv('db-tenant-alpha', '72000000-0000-4000-8000-000000003001');
      const envB = makeProviderEnv('db-tenant-beta', '72000000-0000-4000-8000-000000003002');
      const sharedSvc = new InboxService({ HmacSecret: TEST_SECRET });
      const user = makeUser();

      const [resA, resB] = await Promise.all([
        sharedSvc.SetThreadTags(envA.provider, user, '72000000-0000-4000-8000-000000003001', ['SharedName'], 'add'),
        sharedSvc.SetThreadTags(envB.provider, user, '72000000-0000-4000-8000-000000003002', ['SharedName'], 'add'),
      ]);

      expect(resA.Success).toBe(true);
      expect(resB.Success).toBe(true);
      expect(envA.tables['MJ: Tags']).toHaveLength(1);
      expect(envB.tables['MJ: Tags']).toHaveLength(1);
      expect(UUIDsEqual(envA.tables['MJ: Tagged Items']![0]!.TagID as string, envA.tables['MJ: Tags']![0]!.ID)).toBe(true);
      expect(UUIDsEqual(envB.tables['MJ: Tagged Items']![0]!.TagID as string, envB.tables['MJ: Tags']![0]!.ID)).toBe(true);
      expect(UUIDsEqual(envA.tables['MJ: Tags']![0]!.ID, envB.tables['MJ: Tags']![0]!.ID)).toBe(false);
    });

    it('R2-H3 + R2-H4: preserves top-25 inbound preview during local fallback and never treats display-name-only sender without ID as outbound', async () => {
      const threadId = '72000000-0000-4000-8000-000000003010';
      const tables: Record<string, MockRow[]> = {
        'MJ: Inbox Threads': [
          {
            ID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderThreadID: 'teams-19:icf-preview-guard@thread.v2',
            Subject: 'ICF Preview Guard',
            Status: 'Open',
            IsArchived: false,
            IsRead: false,
            UnreadCount: 1,
            MessageCount: 1,
            LastMessageAt: new Date('2026-12-28T10:00:00Z'),
          },
        ],
        'MJ: Inbox Messages': [
          {
            ID: '82000000-0000-4000-8000-000000003010',
            ThreadID: threadId,
            AccountID: ACC_TEAMS_ID,
            OwnerUserID: USER_CLAIRE_ID,
            ProviderMessageID: 'teams-19:icf-preview-guard@thread.v2-m1',
            Direction: 'Outbound',
            IsDraft: false,
            OutboxState: 'Sent',
            IsRead: true,
            SentAt: new Date('2026-12-28T10:00:00Z'),
            ReceivedAt: new Date('2026-12-28T10:00:00Z'),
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
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: '19:icf-preview-guard@thread.v2',
                  chatType: 'oneOnOne',
                  lastUpdatedDateTime: '2026-12-28T10:30:00Z',
                  // Viewpoint omitted AND newer inbound preview!
                  lastMessagePreview: {
                    id: 'm2-inbound',
                    createdDateTime: '2026-12-28T10:30:00Z',
                    from: { user: { id: 'u-henrik-entra', displayName: 'Henrik Lindqvist' } },
                  },
                },
                {
                  id: '19:icf-spoof-name@thread.v2',
                  chatType: 'oneOnOne',
                  lastUpdatedDateTime: '2026-12-28T10:45:00Z',
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('icf-spoof-name') && url.includes('/members')) {
          return new Response(
            JSON.stringify({
              value: [
                { userId: 'u-claire-entra', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org' },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes('icf-spoof-name') && url.includes('/messages')) {
          return new Response(
            JSON.stringify({
              value: [
                {
                  id: 'm-no-id',
                  messageType: 'message',
                  createdDateTime: '2026-12-28T10:45:00Z',
                  // Missing sender user.id — displayName alone MUST NOT be treated as verified outbound!
                  from: { user: { displayName: 'Claire Dubois' } },
                  body: { contentType: 'text', content: 'Unverified sender name' },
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
      await driver.SyncAccount(
        makeCtx(provider, 'TeamsDelegatedChat', {
          SyncCursorJSON: JSON.stringify({ syncedAt: '2026-12-28T10:40:00Z' }),
        }),
        false,
      );

      // R2-H3: Thread with newer inbound preview stays unread!
      const previewThread = tables['MJ: Inbox Threads']!.find((t) => UUIDsEqual(t.ID, threadId))!;
      expect(previewThread.IsRead).toBe(false);

      // R2-H4: Message lacking senderId with matching displayName is Inbound & unread!
      const spoofMsg = tables['MJ: Inbox Messages']!.find((m) =>
        String(m.ProviderMessageID ?? '').includes('icf-spoof-name'),
      )!;
      expect(spoofMsg.Direction).toBe('Inbound');
      expect(spoofMsg.IsRead).toBe(false);
    });

    it.each([true, false])(
      'R2-H2 + R2-H3 seal repro (race=%s): ingestion preserves concurrent manual unread override and never clears unread when a newer inbound preview exists',
      async (race) => {
        const threadId = '72000000-0000-4000-8000-000000003099';
        const chatId = '19:icf-seal-race@thread.v2';
        const tables: Record<string, MockRow[]> = {
          'MJ: Inbox Channel Types': [
            { ID: CH_TEAMS_ID, Name: 'Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
          ],
          'MJ: Inbox Accounts': [
            {
              ID: ACC_TEAMS_ID,
              ChannelTypeID: CH_TEAMS_ID,
              OwnerUserID: USER_CLAIRE_ID,
              AccountScope: 'Personal',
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
              ProviderThreadID: `teams-${chatId}`,
              Subject: 'ICF Seal Race Check',
              Status: 'Open',
              IsArchived: false,
              IsRead: race,
              UnreadCount: race ? 0 : 1,
              MessageCount: race ? 2 : 1,
              LastMessageAt: new Date(race ? '2026-12-28T11:15:00Z' : '2026-12-28T11:10:00Z'),
            },
          ],
          'MJ: Inbox Messages': race
            ? [
                {
                  ID: '82000000-0000-4000-8000-000000003091',
                  ThreadID: threadId,
                  AccountID: ACC_TEAMS_ID,
                  OwnerUserID: USER_CLAIRE_ID,
                  ProviderMessageID: `teams-${chatId}-m1`,
                  Direction: 'Inbound',
                  IsDraft: false,
                  OutboxState: 'None',
                  IsRead: true,
                  ReceivedAt: new Date('2026-12-28T11:10:00Z'),
                  MetadataJSON: JSON.stringify({ teamsChatId: chatId }),
                },
                {
                  ID: '82000000-0000-4000-8000-000000003092',
                  ThreadID: threadId,
                  AccountID: ACC_TEAMS_ID,
                  OwnerUserID: USER_CLAIRE_ID,
                  ProviderMessageID: `teams-${chatId}-m2`,
                  Direction: 'Outbound',
                  IsDraft: false,
                  OutboxState: 'Sent',
                  IsRead: true,
                  SentAt: new Date('2026-12-28T11:15:00Z'),
                  ReceivedAt: new Date('2026-12-28T11:15:00Z'),
                  MetadataJSON: JSON.stringify({ teamsChatId: chatId }),
                },
              ]
            : [
                {
                  ID: '82000000-0000-4000-8000-000000003091',
                  ThreadID: threadId,
                  AccountID: ACC_TEAMS_ID,
                  OwnerUserID: USER_CLAIRE_ID,
                  ProviderMessageID: `teams-${chatId}-m1`,
                  Direction: 'Inbound',
                  IsDraft: false,
                  OutboxState: 'None',
                  IsRead: false,
                  ReceivedAt: new Date('2026-12-28T11:10:00Z'),
                  MetadataJSON: JSON.stringify({ teamsChatId: chatId }),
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

        const makeGraphMsg = (id: string, minute: number, sender: string) => ({
          id,
          messageType: 'message',
          createdDateTime: `2026-12-28T11:${minute}:00Z`,
          from: { user: { id: sender, displayName: sender } },
          body: { contentType: 'text', content: id },
        });
        const m1 = makeGraphMsg('m1', 10, 'u-other-entra');
        const m2 = makeGraphMsg('m2', 15, 'u-claire-entra');
        const lastMessagePreview = race ? m2 : makeGraphMsg('m3', 20, 'u-other-entra');

        globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes('/me?$select=')) {
            return new Response(
              JSON.stringify({ id: 'u-claire-entra', displayName: 'Claire Dubois', mail: 'claire@cheese-federation.org' }),
              { status: 200 },
            );
          }
          if (url.includes('markChatUnreadForUser')) {
            return new Response(JSON.stringify({ error: { code: 'Forbidden' } }), { status: 403 });
          }
          if (url.includes('/me/chats?$top=')) {
            return new Response(JSON.stringify({ value: [{ id: chatId, chatType: 'oneOnOne', lastMessagePreview }] }), { status: 200 });
          }
          if (url.includes('/messages?')) {
            return new Response(JSON.stringify({ value: [m1, m2] }), { status: 200 });
          }
          return new Response(JSON.stringify({ value: [] }), { status: 200 });
        }) as typeof fetch;

        const provider = createInMemoryProvider(tables);
        const svc = new InboxService({ HmacSecret: TEST_SECRET });
        const user = makeUser();

        if (race) {
          const origRunView = provider.RunView.bind(provider);
          let injected = false;
          vi.spyOn(provider, 'RunView').mockImplementation(async (params, ctxUser) => {
            if (
              !injected &&
              typeof params.ExtraFilter === 'string' &&
              params.ExtraFilter.includes('ProviderMessageID =')
            ) {
              injected = true;
              await svc.UpdateAccessibleThread(provider, user, threadId, { IsRead: false });
            }
            return origRunView(params, ctxUser);
          });
        }

        await new TeamsDelegatedChatInboxProvider().SyncAccount(makeCtx(provider, 'TeamsDelegatedChat'), true);

        expect(tables['MJ: Inbox Threads']![0]).toMatchObject({
          IsRead: false,
          UnreadCount: 1,
        });
      },
    );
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
          { ID: CH_TEAMS_ID, Name: 'TeamsDelegatedChat', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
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
