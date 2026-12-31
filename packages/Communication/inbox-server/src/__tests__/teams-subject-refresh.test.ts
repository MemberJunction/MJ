import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import {
  LoadInboxServer,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
} from '../index.js';

LoadInboxServer();

const TEST_SECRET = 'teams-subject-refresh-unit-test-hmac-secret';
const USER_CLAIRE_ID = '31000000-0000-4000-8000-000000000010';
const ACCOUNT_TEAMS_ID = '51000000-0000-4000-8000-000000000010';
const CH_TEAMS_ID = '41000000-0000-4000-8000-000000000010';
const THREAD_ID = '71000000-0000-4000-8000-000000000010';
const MSG_ID = '81000000-0000-4000-8000-000000000010';

interface MockRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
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

function matchesAndFilter(row: MockRow, filter: string): boolean {
  const f = filter.trim();
  if (!f) return true;
  const parts = f.split(/\s+AND\s+/i);
  return parts.every((part) => {
    const match = /^(\w+)\s*=\s*'((?:''|[^'])*)'$/i.exec(part.trim());
    if (!match) return true;
    const field = match[1]!;
    const expected = match[2]!.replace(/''/g, "'");
    return String(row[field] ?? '').toLowerCase() === expected.toLowerCase();
  });
}

function createInMemoryProvider(tables: Record<string, MockRow[]>): IMetadataProvider {
  const getTable = (entityName: string): MockRow[] => {
    if (!tables[entityName]) tables[entityName] = [];
    return tables[entityName]!;
  };

  const wrapEntity = (entityName: string, backing: MockRow): MockRow => {
    const obj: MockRow = { ...backing };
    obj.Save = async () => {
      const table = getTable(entityName);
      if (!obj.ID) obj.ID = randomUUID();
      const idx = table.findIndex((r) => r.ID.toLowerCase() === obj.ID.toLowerCase());
      const stored: MockRow = { ...obj };
      delete stored.Save;
      if (idx >= 0) {
        table[idx] = stored;
      } else {
        table.push(stored);
      }
      return true;
    };
    return obj;
  };

  return {
    Entities: [],
    EntityByName: () => undefined,
    RunView: async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
      const rows = getTable(params.EntityName).filter((row) =>
        matchesAndFilter(row, typeof params.ExtraFilter === 'string' ? params.ExtraFilter : ''),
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

function makeTeamsCtx(provider: IMetadataProvider): InboxChannelProviderContext {
  return {
    Provider: provider,
    Principal: { UserID: USER_CLAIRE_ID, ContextUser: makeUser(), IsSystem: false },
    ChannelType: {
      ID: CH_TEAMS_ID,
      Name: 'TeamsDelegatedChat',
      DriverClass: 'TeamsDelegatedChat',
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: ACCOUNT_TEAMS_ID,
      AccountScope: 'Personal',
      DisplayLabel: 'Claire — Teams',
      AddressOrHandle: 'claire@cheese-federation.org',
      UserConnectedAccountID: 'uca-teams-1',
      IsActive: true,
      SyncCursorJSON: null,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: TEST_SECRET,
    InternalDomains: ['cheese-federation.org'],
  };
}

describe('TeamsDelegatedChatInboxProvider legacy "Teams: ..." subject refresh on re-sync', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  function stubTeamsGraph(chat: Record<string, unknown>, members: Array<Record<string, unknown>>, messages: Array<Record<string, unknown>>): void {
    vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
      .mockResolvedValue({
        AccessToken: 'fake-teams-token',
        ConnectedAccountID: 'uca-teams-1',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/members')) {
        return new Response(JSON.stringify({ value: members }), { status: 200 });
      }
      if (url.includes('/messages')) {
        return new Response(JSON.stringify({ value: messages }), { status: 200 });
      }
      if (url.includes('/me/chats')) {
        return new Response(JSON.stringify({ value: [chat] }), { status: 200 });
      }
      return new Response(JSON.stringify({ value: [] }), { status: 200 });
    }) as typeof fetch;
  }

  it('replaces legacy "Teams: ..." subject with explicit chat.topic ("ICF Leadership") during re-sync of existing messages', async () => {
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Threads': [
        {
          ID: THREAD_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:icf-leadership@thread.v2',
          Subject: 'Teams: Claire Dubois, Marco Bellini',
          Snippet: 'Agenda ready',
          Status: 'Open',
          IsRead: false,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 1,
          UnreadCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: MSG_ID,
          ThreadID: THREAD_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:icf-leadership@thread.v2-m1',
          SenderName: 'Marco Bellini',
          SenderAddress: 'marco@cheese-federation.org',
        },
      ],
    };

    stubTeamsGraph(
      { id: '19:icf-leadership@thread.v2', chatType: 'group', topic: 'ICF Leadership', lastUpdatedDateTime: '2026-12-27T18:00:00Z' },
      [
        { userId: 'u-claire', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org' },
        { userId: 'u-marco', displayName: 'Marco Bellini', email: 'marco@cheese-federation.org' },
        { userId: 'u-astrid', displayName: 'Astrid Lindqvist', email: 'astrid@cheese-federation.org' },
      ],
      [
        {
          id: 'm1',
          messageType: 'message',
          createdDateTime: '2026-12-27T18:00:00Z',
          from: { user: { id: 'u-marco', displayName: 'Marco Bellini' } },
          body: { contentType: 'text', content: 'Agenda ready for ICF Leadership' },
        },
      ],
    );

    const provider = createInMemoryProvider(tables);
    const driver = new TeamsDelegatedChatInboxProvider();
    await driver.SyncAccount(makeTeamsCtx(provider), true);

    expect(tables['MJ: Inbox Threads']![0]!.Subject).toBe('ICF Leadership');
  });

  it('replaces legacy "Teams: ..." subject with clean !IsSelf participant title when chat.topic is null and on new messages', async () => {
    const tables: Record<string, MockRow[]> = {
      'MJ: Inbox Threads': [
        {
          ID: THREAD_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderThreadID: 'teams-19:dm-chat@thread.v2',
          Subject: 'Teams: Claire Dubois, Marco Bellini',
          Snippet: 'Earlier note',
          Status: 'Open',
          IsRead: false,
          IsArchived: false,
          IsExternalAudience: false,
          MessageCount: 1,
          UnreadCount: 1,
        },
      ],
      'MJ: Inbox Messages': [
        {
          ID: MSG_ID,
          ThreadID: THREAD_ID,
          AccountID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_CLAIRE_ID,
          ProviderMessageID: 'teams-19:dm-chat@thread.v2-m1',
          SenderName: 'Marco Bellini',
          SenderAddress: 'marco@cheese-federation.org',
        },
      ],
    };

    stubTeamsGraph(
      { id: '19:dm-chat@thread.v2', chatType: 'group', topic: null, lastUpdatedDateTime: '2026-12-27T18:05:00Z' },
      [
        { userId: 'u-claire', displayName: 'Claire Dubois', email: 'claire@cheese-federation.org' },
        { userId: 'u-marco', displayName: 'Marco Bellini', email: 'marco@cheese-federation.org' },
        { userId: 'u-astrid', displayName: 'Astrid Lindqvist', email: 'astrid@cheese-federation.org' },
      ],
      [
        {
          id: 'm2',
          messageType: 'message',
          createdDateTime: '2026-12-27T18:05:00Z',
          from: { user: { id: 'u-astrid', displayName: 'Astrid Lindqvist' } },
          body: { contentType: 'text', content: 'Following up on Q1 milestones.' },
        },
      ],
    );

    const provider = createInMemoryProvider(tables);
    const driver = new TeamsDelegatedChatInboxProvider();
    const res = await driver.SyncAccount(makeTeamsCtx(provider), true);

    expect(res.SyncedMessages).toBe(1);
    expect(tables['MJ: Inbox Threads']![0]!.Subject).toBe('Marco Bellini, Astrid Lindqvist');
  });
});
