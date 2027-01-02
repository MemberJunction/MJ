import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  BuildLocalJsonSourceCapabilities,
  GMAIL_API_BASE_URL,
  GRAPH_V1_BASE_URL,
  GmailOAuthInboxProvider,
  GoogleChatInboxProvider,
  InboxArchiveOrSnoozeServerOperation,
  InboxChannelRegistry,
  InboxDeleteThreadServerOperation,
  InboxEmptyTrashServerOperation,
  InboxListDeletedItemsServerOperation,
  InboxPermanentDeleteThreadServerOperation,
  InboxRestoreThreadServerOperation,
  InboxService,
  LoadInboxServer,
  LocalJsonMultiSourceInboxProvider,
  MJCollaborationInboxProvider,
  OutlookGraphInboxProvider,
  SendGridInboxChannelProvider,
  SharedMailboxInboxProvider,
  SlackInboxProvider,
  TeamsDelegatedChatInboxProvider,
  TeamsDelegatedChannelsInboxProvider,
  type InboxChannelProviderContext,
} from '../index.js';

LoadInboxServer();

const TEST_HMAC_SECRET = 'provider-archive-delete-trash-test-secret';
const USER_ALICE_ID = '31000000-0000-4000-8000-000000000001';
const CH_OUTLOOK_ID = '2DBE890C-D677-4B0A-932A-80651EA6A669';
const CH_GMAIL_ID = 'C260BFB6-136E-483A-AB12-48CEDFC22B3F';
const CH_TEAMS_DM_ID = '3719E1D3-EAC8-4D2A-8CB9-39402A31A119';
const CH_TEAMS_CH_ID = '89522004-0FD8-4189-AF52-1467BB84DC69';
const ACCT_OUTLOOK_ID = '51000000-0000-4000-8000-000000000001';
const ACCT_GMAIL_ID = '51000000-0000-4000-8000-000000000002';
const ACCT_TEAMS_DM_ID = '51000000-0000-4000-8000-000000000003';
const ACCT_TEAMS_CH_ID = '51000000-0000-4000-8000-000000000004';
const UCA_OUTLOOK_ID = '61000000-0000-4000-8000-000000000001';
const UCA_GMAIL_ID = '61000000-0000-4000-8000-000000000002';

interface StoredRecord {
  ID: string;
  [key: string]: unknown;
}

function makeAliceUser(): UserInfo {
  return {
    ID: USER_ALICE_ID,
    Name: 'Alice Example',
    Email: 'alice@contoso.test',
    Type: 'User',
    IsActive: true,
    IsOwner: false,
    UserRoles: [],
  } as unknown as UserInfo;
}

function matchesFilter(row: StoredRecord, filter: string): boolean {
  const f = (filter ?? '').trim();
  if (!f) return true;

  // Handle basic equality & inequality clauses joined by AND
  const clauses = f.split(/\s+AND\s+/i);
  for (const rawClause of clauses) {
    const clause = rawClause.trim().replace(/^\(+|\)+$/g, '');
    if (!clause) continue;

    const eqMatch = /^([A-Za-z0-9_]+)\s*=\s*'([^']*)'$/i.exec(clause);
    if (eqMatch) {
      const col = eqMatch[1]!;
      const val = eqMatch[2]!.replace(/''/g, "'");
      if (String(row[col] ?? '').toLowerCase() !== val.toLowerCase()) return false;
      continue;
    }

    const eqNum = /^([A-Za-z0-9_]+)\s*=\s*(\d+)$/i.exec(clause);
    if (eqNum) {
      const col = eqNum[1]!;
      const expected = Number(eqNum[2]);
      const actual = typeof row[col] === 'boolean' ? (row[col] ? 1 : 0) : Number(row[col]);
      if (actual !== expected) return false;
      continue;
    }

    const neqMatch = /^([A-Za-z0-9_]+)\s*<>\s*'([^']*)'$/i.exec(clause);
    if (neqMatch) {
      const col = neqMatch[1]!;
      const val = neqMatch[2]!.replace(/''/g, "'");
      if (String(row[col] ?? '').toLowerCase() === val.toLowerCase()) return false;
      continue;
    }

    const inMatch = /^([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)$/i.exec(clause);
    if (inMatch) {
      const col = inMatch[1]!;
      const vals = inMatch[2]!
        .split(',')
        .map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase());
      if (!vals.includes(String(row[col] ?? '').toLowerCase())) return false;
      continue;
    }

    const notInMatch = /^([A-Za-z0-9_]+)\s+NOT\s+IN\s*\(([^)]+)\)$/i.exec(clause);
    if (notInMatch) {
      const col = notInMatch[1]!;
      const vals = notInMatch[2]!
        .split(',')
        .map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase());
      if (vals.includes(String(row[col] ?? '').toLowerCase())) return false;
      continue;
    }
  }
  return true;
}

function createInMemoryInboxProvider(seed: {
  ChannelTypes?: StoredRecord[];
  Accounts?: StoredRecord[];
  Threads?: StoredRecord[];
  Messages?: StoredRecord[];
}): {
  Provider: IMetadataProvider;
  Tables: Record<string, StoredRecord[]>;
} {
  let seq = 1;
  const tables: Record<string, StoredRecord[]> = {
    'MJ: Inbox Channel Types': [...(seed.ChannelTypes ?? [])],
    'MJ: Inbox Accounts': [...(seed.Accounts ?? [])],
    'MJ: Inbox Threads': [...(seed.Threads ?? [])],
    'MJ: Inbox Messages': [...(seed.Messages ?? [])],
    'MJ: User Connected Accounts': [],
    'MJ: Inbox Governance Policies': [],
    'MJ: Inbox Thread Tags': [],
    'MJ: Inbox Entity Links': [],
  };

  const wrap = (entityName: string, row?: StoredRecord): StoredRecord => {
    const tbl = tables[entityName] ?? (tables[entityName] = []);
    const rec: StoredRecord = row
      ? row
      : { ID: `90000000-0000-4000-8000-${String(seq++).padStart(12, '0')}` };
    rec['GetAll'] = () => {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (typeof v !== 'function') copy[k] = v;
      }
      return copy;
    };
    rec['Save'] = async () => {
      const idx = tbl.findIndex((r) => String(r.ID).toLowerCase() === String(rec.ID).toLowerCase());
      if (idx >= 0) tbl[idx] = rec;
      else tbl.push(rec);
      return true;
    };
    rec['Delete'] = async () => {
      const idx = tbl.findIndex((r) => String(r.ID).toLowerCase() === String(rec.ID).toLowerCase());
      if (idx >= 0) tbl.splice(idx, 1);
      return true;
    };
    rec['Load'] = async (id: string) => {
      const found = tbl.find((r) => String(r.ID).toLowerCase() === id.toLowerCase());
      if (!found) return false;
      Object.assign(rec, found);
      return true;
    };
    return rec;
  };

  for (const [entityName, list] of Object.entries(tables)) {
    tables[entityName] = list.map((r) => wrap(entityName, r));
  }

  const runViewSingle = async (params: RunViewParams) => {
    const tbl = tables[params.EntityName] ?? [];
    const matched = tbl.filter((r) => matchesFilter(r, params.ExtraFilter ?? ''));
    if (params.ResultType === 'count_only') {
      return { Success: true, Results: [], TotalRowCount: matched.length };
    }
    const start = params.StartRow ?? 0;
    const max = params.MaxRows ?? matched.length;
    const slice = matched.slice(start, start + max);
    return {
      Success: true,
      Results: slice.map((r) => wrap(params.EntityName, r)),
      TotalRowCount: matched.length,
    };
  };

  const provider = {
    CurrentUser: makeAliceUser(),
    EntityByName: (name: string) => ({
      Name: name,
      Fields: [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'Subject', MaxLength: 500 },
        { Name: 'Snippet', MaxLength: 1000 },
        { Name: 'SenderName', MaxLength: 255 },
        { Name: 'SenderAddress', MaxLength: 320 },
      ],
      EffectiveReadFieldSecurityApplies: false,
      EffectiveUpdateFieldSecurityApplies: false,
      GetEffectiveDeniedReadFields: () => new Set<string>(),
      GetEffectiveDeniedUpdateFields: () => new Set<string>(),
      CheckPermissions: () => true,
      GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    }),
    GetEntityObject: async (entityName: string) => wrap(entityName),
    RunView: runViewSingle,
    RunViews: async (specs: RunViewParams[]) => Promise.all(specs.map((s) => runViewSingle(s))),
  } as unknown as IMetadataProvider;

  return { Provider: provider, Tables: tables };
}

describe('Provider-Capability-Driven Archive, Delete, and Trash (Server)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Provider capability flags on every Inbox channel provider class', () => {
    it('declares accurate Archive/Delete/Trash/Restore/EmptyTrash capabilities on mail vs chat providers', () => {
      const outlook = new OutlookGraphInboxProvider().Capabilities;
      expect(outlook.SupportsArchive).toBe(true);
      expect(outlook.SupportsDelete).toBe(true);
      expect(outlook.SupportsTrash).toBe(true);
      expect(outlook.SupportsRestoreFromTrash).toBe(true);
      expect(outlook.SupportsEmptyTrash).toBe(true);

      const shared = new SharedMailboxInboxProvider().Capabilities;
      expect(shared.SupportsArchive).toBe(true);
      expect(shared.SupportsDelete).toBe(true);
      expect(shared.SupportsTrash).toBe(true);
      expect(shared.SupportsRestoreFromTrash).toBe(true);
      expect(shared.SupportsEmptyTrash).toBe(true);

      const gmail = new GmailOAuthInboxProvider().Capabilities;
      expect(gmail.SupportsArchive).toBe(true);
      expect(gmail.SupportsDelete).toBe(true);
      expect(gmail.SupportsTrash).toBe(true);
      expect(gmail.SupportsRestoreFromTrash).toBe(true);
      expect(gmail.SupportsEmptyTrash).toBe(true);

      const sendgrid = new SendGridInboxChannelProvider().Capabilities;
      expect(sendgrid.SupportsArchive).toBe(true);
      expect(sendgrid.SupportsDelete).toBe(false);
      expect(sendgrid.SupportsTrash).toBe(false);
      expect(sendgrid.SupportsRestoreFromTrash).toBe(false);
      expect(sendgrid.SupportsEmptyTrash).toBe(false);

      // Chat / DM / Channel providers MUST NOT advertise Archive or Trash
      for (const chatProvider of [
        new TeamsDelegatedChatInboxProvider(),
        new TeamsDelegatedChannelsInboxProvider(),
        new SlackInboxProvider(),
        new GoogleChatInboxProvider(),
        new MJCollaborationInboxProvider(),
      ]) {
        expect(chatProvider.Capabilities.SupportsArchive).toBe(false);
        expect(chatProvider.Capabilities.SupportsDelete).toBe(false);
        expect(chatProvider.Capabilities.SupportsTrash).toBe(false);
        expect(chatProvider.Capabilities.SupportsRestoreFromTrash).toBe(false);
        expect(chatProvider.Capabilities.SupportsEmptyTrash).toBe(false);
      }

      // LocalJson multi-source per-source capabilities
      const localEmail = BuildLocalJsonSourceCapabilities('Email');
      expect(localEmail.SupportsArchive).toBe(true);
      expect(localEmail.SupportsDelete).toBe(true);
      expect(localEmail.SupportsTrash).toBe(true);
      expect(localEmail.SupportsEmptyTrash).toBe(true);

      const localTeams = BuildLocalJsonSourceCapabilities('Teams');
      expect(localTeams.SupportsArchive).toBe(false);
      expect(localTeams.SupportsDelete).toBe(false);
      expect(localTeams.SupportsTrash).toBe(false);
      expect(localTeams.SupportsEmptyTrash).toBe(false);

      const localSlack = BuildLocalJsonSourceCapabilities('Slack');
      expect(localSlack.SupportsArchive).toBe(false);
      expect(localSlack.SupportsDelete).toBe(false);
      expect(localSlack.SupportsTrash).toBe(false);
      expect(localSlack.SupportsEmptyTrash).toBe(false);
    });
  });

  describe('OutlookGraphInboxProvider Delete / Restore / PermanentDelete / ListDeletedItems / EmptyTrash', () => {
    it('calls Graph deleteditems move, inbox restore, DELETE, deleteditems list, and $batch DELETE', async () => {
      const { Provider, Tables } = createInMemoryInboxProvider({});
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'graph-access-token',
        ConnectedAccountID: UCA_OUTLOOK_ID,
        ExternalUserID: 'entra-oid-1',
        ExternalEmail: 'alice@contoso.test',
      } as never);

      const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = init?.method ?? 'GET';
          const body = typeof init?.body === 'string' ? init.body : undefined;
          fetchCalls.push({ url, method, body });

          if (url.includes('/mailFolders/deleteditems/messages') && url.includes('$select=id,conversationId')) {
            return new Response(
              JSON.stringify({
                value: [
                  {
                    id: 'graph-del-1',
                    conversationId: 'conv-del-1',
                    subject: 'Deleted Outlook Memo',
                    bodyPreview: 'Old draft notes',
                    receivedDateTime: '2026-12-30T10:00:00.000Z',
                    isRead: true,
                    from: { emailAddress: { name: 'Bob', address: 'bob@contoso.test' } },
                    toRecipients: [{ emailAddress: { name: 'Alice', address: 'alice@contoso.test' } }],
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url.includes('/mailFolders/deleteditems/messages') && url.includes('$select=id')) {
            return new Response(
              JSON.stringify({ value: [{ id: 'graph-del-1' }, { id: 'graph-del-2' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (url === `${GRAPH_V1_BASE_URL}/$batch`) {
            return new Response(
              JSON.stringify({
                responses: [
                  { id: '1', status: 204 },
                  { id: '2', status: 204 },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(null, { status: 204 });
        }),
      );

      const provider = new OutlookGraphInboxProvider();
      const ctx: InboxChannelProviderContext = {
        Provider,
        Principal: { UserID: USER_ALICE_ID, ContextUser: makeAliceUser() },
        ChannelType: {
          ID: CH_OUTLOOK_ID,
          Name: 'OutlookGraph',
          DisplayName: 'Outlook',
          DriverClass: 'OutlookGraph',
          IsActive: true,
        } as unknown as MJInboxChannelTypeEntity,
        Account: {
          ID: ACCT_OUTLOOK_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alice Outlook',
          AddressOrHandle: 'alice@contoso.test',
          UserConnectedAccountID: UCA_OUTLOOK_ID,
          IsActive: true,
        } as unknown as MJInboxAccountEntity,
        HmacSecret: TEST_HMAC_SECRET,
      };

      const delRes = await provider.ApplyAction(ctx, { Action: 'Delete', ProviderMessageIDs: ['m-1'] });
      expect(delRes.Success).toBe(true);
      expect(delRes.PropagatedToSource).toBe(true);
      expect(fetchCalls[0]).toMatchObject({
        url: `${GRAPH_V1_BASE_URL}/me/messages/m-1/move`,
        method: 'POST',
        body: JSON.stringify({ destinationId: 'deleteditems' }),
      });

      const restoreRes = await provider.ApplyAction(ctx, { Action: 'Restore', ProviderMessageIDs: ['m-1'] });
      expect(restoreRes.Success).toBe(true);
      expect(fetchCalls[1]).toMatchObject({
        url: `${GRAPH_V1_BASE_URL}/me/messages/m-1/move`,
        method: 'POST',
        body: JSON.stringify({ destinationId: 'inbox' }),
      });

      const permRes = await provider.ApplyAction(ctx, { Action: 'PermanentDelete', ProviderMessageIDs: ['m-1'] });
      expect(permRes.Success).toBe(true);
      expect(fetchCalls[2]).toMatchObject({
        url: `${GRAPH_V1_BASE_URL}/me/messages/m-1`,
        method: 'DELETE',
      });

      const listRes = await provider.ListDeletedItems(ctx, { Limit: 25 });
      expect(listRes.Success).toBe(true);
      expect(listRes.SyncedThreads).toBe(1);
      expect(Tables['MJ: Inbox Threads'][0]?.Status).toBe('Trash');

      const emptyRes = await provider.EmptyTrash(ctx);
      expect(emptyRes.Success).toBe(true);
      expect(emptyRes.DeletedCount).toBe(2);
      expect(fetchCalls.some((c) => c.url === `${GRAPH_V1_BASE_URL}/$batch` && c.method === 'POST')).toBe(true);
    });
  });

  describe('GmailOAuthInboxProvider Delete / Restore / PermanentDelete / ListDeletedItems / EmptyTrash', () => {
    it('calls Gmail messages.trash, messages.untrash+modify(INBOX), messages.delete, TRASH list, and batchDelete', async () => {
      const { Provider, Tables } = createInMemoryInboxProvider({});
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        AccessToken: 'gmail-access-token',
        ConnectedAccountID: UCA_GMAIL_ID,
        ExternalUserID: 'google-sub-1',
        ExternalEmail: 'alice@gmail.test',
      } as never);

      const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = init?.method ?? 'GET';
          const body = typeof init?.body === 'string' ? init.body : undefined;
          fetchCalls.push({ url, method, body });

          if (url.endsWith('/profile')) {
            return new Response(JSON.stringify({ emailAddress: 'alice@gmail.test' }), { status: 200 });
          }
          if (url.includes('/labels')) {
            return new Response(JSON.stringify({ labels: [] }), { status: 200 });
          }
          if (url.includes('/messages?labelIds=TRASH')) {
            return new Response(
              JSON.stringify({ messages: [{ id: 'gm-del-1', threadId: 'gm-thr-1' }] }),
              { status: 200 },
            );
          }
          if (url.includes('/messages/gm-del-1?format=full')) {
            return new Response(
              JSON.stringify({
                id: 'gm-del-1',
                threadId: 'gm-thr-1',
                labelIds: ['TRASH'],
                snippet: 'Trashed Gmail item',
                internalDate: String(Date.parse('2026-12-30T11:00:00.000Z')),
                payload: {
                  headers: [
                    { name: 'From', value: 'Carol <carol@example.org>' },
                    { name: 'To', value: 'alice@gmail.test' },
                    { name: 'Subject', value: 'Deleted Gmail Note' },
                  ],
                },
              }),
              { status: 200 },
            );
          }
          if (method === 'DELETE' || url.endsWith('/batchDelete')) {
            return new Response(null, { status: 204 });
          }
          return new Response(JSON.stringify({ id: 'gm-1' }), { status: 200 });
        }),
      );

      const provider = new GmailOAuthInboxProvider();
      const ctx: InboxChannelProviderContext = {
        Provider,
        Principal: { UserID: USER_ALICE_ID, ContextUser: makeAliceUser() },
        ChannelType: {
          ID: CH_GMAIL_ID,
          Name: 'GmailOAuth',
          DisplayName: 'Gmail',
          DriverClass: 'GmailOAuth',
          IsActive: true,
        } as unknown as MJInboxChannelTypeEntity,
        Account: {
          ID: ACCT_GMAIL_ID,
          ChannelTypeID: CH_GMAIL_ID,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alice Gmail',
          AddressOrHandle: 'alice@gmail.test',
          UserConnectedAccountID: UCA_GMAIL_ID,
          IsActive: true,
        } as unknown as MJInboxAccountEntity,
        HmacSecret: TEST_HMAC_SECRET,
      };

      const delRes = await provider.ApplyAction(ctx, { Action: 'Delete', ProviderMessageIDs: ['gm-1'] });
      expect(delRes.Success).toBe(true);
      expect(fetchCalls.some((c) => c.url === `${GMAIL_API_BASE_URL}/messages/gm-1/trash` && c.method === 'POST')).toBe(true);

      const restoreRes = await provider.ApplyAction(ctx, { Action: 'Restore', ProviderMessageIDs: ['gm-1'] });
      expect(restoreRes.Success).toBe(true);
      expect(fetchCalls.some((c) => c.url === `${GMAIL_API_BASE_URL}/messages/gm-1/untrash` && c.method === 'POST')).toBe(true);
      expect(
        fetchCalls.some(
          (c) =>
            c.url === `${GMAIL_API_BASE_URL}/messages/gm-1/modify` &&
            c.body === JSON.stringify({ addLabelIds: ['INBOX'] }),
        ),
      ).toBe(true);

      const permRes = await provider.ApplyAction(ctx, { Action: 'PermanentDelete', ProviderMessageIDs: ['gm-1'] });
      expect(permRes.Success).toBe(true);
      expect(fetchCalls.some((c) => c.url === `${GMAIL_API_BASE_URL}/messages/gm-1` && c.method === 'DELETE')).toBe(true);

      const listRes = await provider.ListDeletedItems(ctx, { Limit: 25 });
      expect(listRes.Success).toBe(true);
      expect(listRes.SyncedThreads).toBe(1);
      expect(Tables['MJ: Inbox Threads'][0]?.Status).toBe('Trash');

      const emptyRes = await provider.EmptyTrash(ctx);
      expect(emptyRes.Success).toBe(true);
      expect(emptyRes.DeletedCount).toBe(1);
      expect(
        fetchCalls.some(
          (c) =>
            c.url === `${GMAIL_API_BASE_URL}/messages/batchDelete` &&
            c.method === 'POST' &&
            c.body === JSON.stringify({ ids: ['gm-del-1'] }),
        ),
      ).toBe(true);

      // Verify HTTP 403 insufficient scope returns actionable message naming https://mail.google.com/
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/messages?labelIds=TRASH')) {
            return new Response(JSON.stringify({ messages: [{ id: 'gm-del-403' }] }), { status: 200 });
          }
          if (init?.method === 'DELETE' || url.endsWith('/batchDelete')) {
            return new Response(JSON.stringify({ error: { code: 403, message: 'Insufficient Permission' } }), {
              status: 403,
            });
          }
          return new Response(JSON.stringify({}), { status: 200 });
        }),
      );
      const perm403 = await provider.ApplyAction(ctx, { Action: 'PermanentDelete', ProviderMessageIDs: ['gm-del-403'] });
      expect(perm403.Success).toBe(false);
      expect(perm403.ErrorMessage).toContain('https://mail.google.com/');

      const empty403 = await provider.EmptyTrash(ctx);
      expect(empty403.Success).toBe(false);
      expect(empty403.ErrorMessage).toContain('https://mail.google.com/');
    });
  });

  describe('InboxService cross-provider capability enforcement, Trash aggregation, Restore, and EmptyTrash', () => {
    it('enforces capability boundaries, Sent Items protection, fail-closed writeback, Trash aggregation, Restore, and EmptyTrash', async () => {
      const { Provider, Tables } = createInMemoryInboxProvider({
        ChannelTypes: [
          { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true },
          { ID: CH_GMAIL_ID, Name: 'GmailOAuth', DisplayName: 'Gmail', DriverClass: 'GmailOAuth', IsActive: true },
          { ID: CH_TEAMS_DM_ID, Name: 'TeamsDelegatedChat', DisplayName: 'Teams', DriverClass: 'TeamsDelegatedChat', IsActive: true },
          { ID: CH_TEAMS_CH_ID, Name: 'TeamsDelegatedChannels', DisplayName: 'Teams Channels', DriverClass: 'TeamsDelegatedChannels', IsActive: true },
        ],
        Accounts: [
          { ID: ACCT_OUTLOOK_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Outlook', AddressOrHandle: 'alice@contoso.test', IsActive: true },
          { ID: ACCT_GMAIL_ID, ChannelTypeID: CH_GMAIL_ID, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Gmail', AddressOrHandle: 'alice@gmail.test', IsActive: true },
          { ID: ACCT_TEAMS_DM_ID, ChannelTypeID: CH_TEAMS_DM_ID, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Teams', AddressOrHandle: 'alice@contoso.test', IsActive: true },
          { ID: ACCT_TEAMS_CH_ID, ChannelTypeID: CH_TEAMS_CH_ID, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Teams Channels', AddressOrHandle: 'alice@contoso.test', IsActive: true },
        ],
        Threads: [
          { ID: '70000000-0000-4000-8000-000000000001', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Outlook Thread', Status: 'Open', DeletionState: 'Active', IsArchived: false, IsRead: false, LastMessageAt: '2026-12-30T10:00:00.000Z' },
          { ID: '70000000-0000-4000-8000-000000000002', AccountID: ACCT_GMAIL_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Gmail Trash Thread', Status: 'Trash', DeletionState: 'Active', IsArchived: false, IsRead: true, LastMessageAt: '2026-12-30T09:00:00.000Z' },
          { ID: '70000000-0000-4000-8000-000000000003', AccountID: ACCT_TEAMS_DM_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Teams DM Thread', Status: 'Open', DeletionState: 'Active', IsArchived: false, IsRead: false, LastMessageAt: '2026-12-30T11:00:00.000Z' },
          { ID: '70000000-0000-4000-8000-000000000004', AccountID: ACCT_TEAMS_CH_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Teams Channel Post', Status: 'Open', DeletionState: 'Active', IsArchived: false, IsRead: false, LastMessageAt: '2026-12-30T11:30:00.000Z' },
        ],
        Messages: [
          { ID: '80000000-0000-4000-8000-000000000001', ThreadID: '70000000-0000-4000-8000-000000000001', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: 'o-msg-1', Direction: 'Inbound', SourceChannelKind: 'Email', SenderName: 'Bob', SenderAddress: 'bob@contoso.test', IsRead: false, IsDraft: false, OutboxState: 'None' },
          { ID: '80000000-0000-4000-8000-000000000009', ThreadID: '70000000-0000-4000-8000-000000000001', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: 'o-msg-sent', Direction: 'Outbound', SourceChannelKind: 'Email', SenderName: 'Alice', SenderAddress: 'alice@contoso.test', IsRead: true, IsDraft: false, OutboxState: 'Sent' },
          { ID: '80000000-0000-4000-8000-000000000002', ThreadID: '70000000-0000-4000-8000-000000000002', AccountID: ACCT_GMAIL_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: 'g-msg-1', Direction: 'Inbound', SourceChannelKind: 'Email', SenderName: 'Carol', SenderAddress: 'carol@example.org', IsRead: true, IsDraft: false, OutboxState: 'None' },
        ],
      });

      const outlookApplySpy = vi
        .spyOn(OutlookGraphInboxProvider.prototype, 'ApplyAction')
        .mockResolvedValue({ Success: true, PropagatedToSource: true, UpdatedCount: 1 });
      const gmailApplySpy = vi
        .spyOn(GmailOAuthInboxProvider.prototype, 'ApplyAction')
        .mockResolvedValue({ Success: true, PropagatedToSource: true, UpdatedCount: 1 });

      const user = makeAliceUser();
      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

      // Teams DM & Teams Channels MUST reject Archive (both CanArchiveThread AND UpdateAccessibleThread) and Delete
      expect((await service.CanArchiveThread(Provider, user, '70000000-0000-4000-8000-000000000003')).Allowed).toBe(false);
      expect((await service.CanArchiveThread(Provider, user, '70000000-0000-4000-8000-000000000004')).Allowed).toBe(false);
      expect(
        (await service.UpdateAccessibleThread(Provider, user, '70000000-0000-4000-8000-000000000003', { Status: 'Archived', IsArchived: true })).Success,
      ).toBe(false);
      expect((await service.DeleteThread(Provider, user, '70000000-0000-4000-8000-000000000003')).Success).toBe(false);

      // Outlook Delete fails closed when provider ApplyAction returns Success: false (status stays 'Open')
      outlookApplySpy.mockResolvedValueOnce({ Success: false, PropagatedToSource: false, UpdatedCount: 0, ErrorMessage: 'Graph 503' });
      const failedDel = await service.DeleteThread(Provider, user, '70000000-0000-4000-8000-000000000001');
      expect(failedDel.Success).toBe(false);
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000001')?.Status).toBe('Open');

      // Outlook allows Archive & Delete, and protects Sent Items ('o-msg-sent' excluded from Delete payload)
      expect((await service.CanArchiveThread(Provider, user, '70000000-0000-4000-8000-000000000001')).Allowed).toBe(true);
      const delOutlook = await service.DeleteThread(Provider, user, '70000000-0000-4000-8000-000000000001');
      expect(delOutlook.Success).toBe(true);
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000001')?.Status).toBe('Trash');
      const lastDeleteInput = outlookApplySpy.mock.calls.at(-1)?.[1];
      expect(lastDeleteInput?.ProviderMessageIDs).toEqual(['o-msg-1']);

      // Aggregated ListDeletedItems returns BOTH Outlook and Gmail deleted threads
      const allDeleted = await service.ListDeletedItems(Provider, user, { SyncFromProvider: false, IncludeViewCounts: true });
      expect(allDeleted.Threads.map((t) => t.ID).sort()).toEqual([
        '70000000-0000-4000-8000-000000000001',
        '70000000-0000-4000-8000-000000000002',
      ]);
      expect(allDeleted.ViewCounts?.Trash).toBe(2);

      // Filtered to Outlook account only returns Outlook deleted thread
      const outlookOnlyDeleted = await service.ListDeletedItems(Provider, user, {
        AccountID: ACCT_OUTLOOK_ID,
        SyncFromProvider: false,
      });
      expect(outlookOnlyDeleted.Threads.map((t) => t.ID)).toEqual(['70000000-0000-4000-8000-000000000001']);

      // PermanentDeleteThread fails closed without purging locally when provider ApplyAction fails
      gmailApplySpy.mockResolvedValueOnce({ Success: false, PropagatedToSource: false, UpdatedCount: 0, ErrorMessage: 'Gmail 403 scope missing' });
      const failedPerm = await service.PermanentDeleteThread(Provider, user, '70000000-0000-4000-8000-000000000002');
      expect(failedPerm.Success).toBe(false);
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000002')?.DeletionState).toBe('Active');

      // Restore Outlook thread back to Inbox (also excludes Sent Items 'o-msg-sent')
      const restoreRes = await service.RestoreThread(Provider, user, '70000000-0000-4000-8000-000000000001');
      expect(restoreRes.Success).toBe(true);
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000001')?.Status).toBe('Open');
      expect(outlookApplySpy.mock.calls.at(-1)?.[1]?.ProviderMessageIDs).toEqual(['o-msg-1']);

      // RestoreThread rejects non-Trash thread
      expect((await service.RestoreThread(Provider, user, '70000000-0000-4000-8000-000000000001')).Success).toBe(false);

      // Delete Outlook again then verify EmptyTrash fail-closed cases (ErrorMessage, empty-message failure, HasMore pagination truncation)
      await service.DeleteThread(Provider, user, '70000000-0000-4000-8000-000000000001');

      const outlookEmptySpy = vi
        .spyOn(OutlookGraphInboxProvider.prototype, 'EmptyTrash')
        .mockResolvedValueOnce({ Success: false, PropagatedToSource: false, DeletedCount: 0, ErrorMessage: 'Graph 401 expired token' })
        .mockResolvedValueOnce({ Success: false, PropagatedToSource: false, DeletedCount: 0 })
        .mockResolvedValueOnce({ Success: true, PropagatedToSource: true, DeletedCount: 1000, HasMore: true })
        .mockResolvedValue({ Success: true, PropagatedToSource: true, DeletedCount: 1 });
      const gmailEmptySpy = vi
        .spyOn(GmailOAuthInboxProvider.prototype, 'EmptyTrash')
        .mockResolvedValue({ Success: true, PropagatedToSource: true, DeletedCount: 1 });

      // 1) Explicit error -> fails closed without hiding local Outlook trash thread
      const failedOutlookEmpty = await service.EmptyTrash(Provider, user, { AccountID: ACCT_OUTLOOK_ID });
      expect(failedOutlookEmpty.Success).toBe(false);
      expect(failedOutlookEmpty.ErrorMessage).toContain('Graph 401');
      expect(outlookEmptySpy).toHaveBeenCalledTimes(1);
      expect(gmailEmptySpy).toHaveBeenCalledTimes(0);

      // 2) Success: false with NO ErrorMessage -> STILL fails closed!
      const silentFailEmpty = await service.EmptyTrash(Provider, user, { AccountID: ACCT_OUTLOOK_ID });
      expect(silentFailEmpty.Success).toBe(false);

      // 3) HasMore: true (page cap reached) -> STILL fails closed without purging remaining local rows!
      const truncatedEmpty = await service.EmptyTrash(Provider, user, { AccountID: ACCT_OUTLOOK_ID });
      expect(truncatedEmpty.Success).toBe(false);
      const stillInTrash = await service.ListDeletedItems(Provider, user, { SyncFromProvider: false });
      expect(stillInTrash.Threads).toHaveLength(2);

      // 4) Cross-provider EmptyTrash succeeds across BOTH Outlook and Gmail (and ignores Teams DM/Channels)
      const emptyRes = await service.EmptyTrash(Provider, user);
      expect(emptyRes.Success).toBe(true);
      expect(emptyRes.DeletedCount).toBe(2);
      expect(emptyRes.EmptiedAccounts.map((a) => a.ProviderName).sort()).toEqual(['Gmail', 'Outlook']);
      expect(outlookEmptySpy).toHaveBeenCalledTimes(4);
      expect(gmailEmptySpy).toHaveBeenCalledTimes(1);

      const afterEmpty = await service.ListDeletedItems(Provider, user, { SyncFromProvider: false });
      expect(afterEmpty.Threads).toHaveLength(0);

      // Ensure all new server remote operations are registered & exported
      expect(InboxListDeletedItemsServerOperation).toBeDefined();
      expect(InboxDeleteThreadServerOperation).toBeDefined();
      expect(InboxRestoreThreadServerOperation).toBeDefined();
      expect(InboxPermanentDeleteThreadServerOperation).toBeDefined();
      expect(InboxEmptyTrashServerOperation).toBeDefined();
      expect(InboxArchiveOrSnoozeServerOperation).toBeDefined();
      expect(new InboxChannelRegistry().ResolveDriver('LocalJsonMultiSource')).toBeInstanceOf(LocalJsonMultiSourceInboxProvider);
    });

    it('fails closed on PermanentDelete and EmptyTrash when AllowProviderWriteback is disabled or caller lacks update permission', async () => {
      const { Provider, Tables } = createInMemoryInboxProvider({
        ChannelTypes: [
          { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true },
        ],
        Accounts: [
          { ID: ACCT_OUTLOOK_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Outlook', AddressOrHandle: 'alice@contoso.test', IsActive: true },
        ],
        Threads: [
          { ID: '70000000-0000-4000-8000-000000000010', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Trashed Policy Thread', Status: 'Trash', DeletionState: 'Active', IsArchived: false, IsRead: true, LastMessageAt: '2026-12-30T10:00:00.000Z' },
        ],
        Messages: [
          { ID: '80000000-0000-4000-8000-000000000010', ThreadID: '70000000-0000-4000-8000-000000000010', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: 'o-pol-1', Direction: 'Inbound', SourceChannelKind: 'Email', SenderName: 'Bob', SenderAddress: 'bob@contoso.test', IsRead: true, IsDraft: false, OutboxState: 'None' },
        ],
      });
      // Disable provider writeback via Org governance policy
      Tables['MJ: Inbox Governance Policies'].push({
        ID: '99000000-0000-4000-8000-000000000001',
        Name: 'No Writeback Org Policy',
        ScopeLevel: 'Organization',
        Priority: 10,
        IsActive: true,
        ConfigJSON: JSON.stringify({ AllowProviderWriteback: false }),
      });

      const user = makeAliceUser();
      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

      const permDenied = await service.PermanentDeleteThread(Provider, user, '70000000-0000-4000-8000-000000000010');
      expect(permDenied.Success).toBe(false);
      expect(permDenied.ErrorMessage).toContain('writeback is disabled');
      expect(Tables['MJ: Inbox Threads'][0]?.DeletionState).toBe('Active');

      const emptyDenied = await service.EmptyTrash(Provider, user);
      expect(emptyDenied.Success).toBe(false);
      expect(emptyDenied.ErrorMessage).toContain('writeback is disabled');
      expect(Tables['MJ: Inbox Threads'][0]?.DeletionState).toBe('Active');

      // Permission denied when CheckPermissions returns false
      const restrictedProvider = {
        ...Provider,
        EntityByName: (name: string) => ({
          ...(Provider.EntityByName(name) as unknown as Record<string, unknown>),
          CheckPermissions: () => false,
        }),
      } as unknown as IMetadataProvider;
      expect((await service.DeleteThread(restrictedProvider, user, '70000000-0000-4000-8000-000000000010')).Success).toBe(false);
      expect((await service.RestoreThread(restrictedProvider, user, '70000000-0000-4000-8000-000000000010')).Success).toBe(false);
      expect((await service.PermanentDeleteThread(restrictedProvider, user, '70000000-0000-4000-8000-000000000010')).Success).toBe(false);
      expect((await service.EmptyTrash(restrictedProvider, user)).Success).toBe(false);
    });

    it('enforces FLS field update denials, blocks UpdateAccessibleThread bypass on Trash/Purged, and fails closed when message load fails', async () => {
      const { Provider, Tables } = createInMemoryInboxProvider({
        ChannelTypes: [
          { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph', IsActive: true },
        ],
        Accounts: [
          { ID: ACCT_OUTLOOK_ID, ChannelTypeID: CH_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', DisplayLabel: 'Alice Outlook', AddressOrHandle: 'alice@contoso.test', IsActive: true },
        ],
        Threads: [
          { ID: '70000000-0000-4000-8000-000000000020', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Trashed FLS Thread', Status: 'Trash', DeletionState: 'Active', IsArchived: false, IsRead: true, LastMessageAt: '2026-12-30T10:00:00.000Z' },
          { ID: '70000000-0000-4000-8000-000000000021', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Purged Thread', Status: 'Trash', DeletionState: 'Purged', IsArchived: false, IsRead: true, LastMessageAt: '2026-12-30T10:00:00.000Z' },
        ],
        Messages: [
          { ID: '80000000-0000-4000-8000-000000000020', ThreadID: '70000000-0000-4000-8000-000000000020', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: 'o-fls-1', Direction: 'Inbound', SourceChannelKind: 'Email', SenderName: 'Bob', SenderAddress: 'bob@contoso.test', IsRead: true, IsDraft: false, OutboxState: 'None' },
        ],
      });

      const user = makeAliceUser();
      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });

      // 1. P1-A: FLS denying 'DeletionState' blocks Restore, PermanentDelete, and EmptyTrash BEFORE touching provider
      const applySpy = vi
        .spyOn(OutlookGraphInboxProvider.prototype, 'ApplyAction')
        .mockResolvedValue({ Success: true, PropagatedToSource: true, UpdatedCount: 1 });
      const emptySpy = vi
        .spyOn(OutlookGraphInboxProvider.prototype, 'EmptyTrash')
        .mockResolvedValue({ Success: true, PropagatedToSource: true, DeletedCount: 1 });

      const flsDeniedProvider = {
        ...Provider,
        EntityByName: (name: string) => ({
          ...(Provider.EntityByName(name) as unknown as Record<string, unknown>),
          FieldLevelSecurityApplies: true,
          GetDeniedUpdateFields: () => new Set(['deletionstate']),
        }),
      } as unknown as IMetadataProvider;

      const flsRestore = await service.RestoreThread(flsDeniedProvider, user, '70000000-0000-4000-8000-000000000020');
      expect(flsRestore.Success).toBe(false);
      expect(flsRestore.ErrorMessage).toContain('DeletionState');

      const flsPerm = await service.PermanentDeleteThread(flsDeniedProvider, user, '70000000-0000-4000-8000-000000000020');
      expect(flsPerm.Success).toBe(false);
      expect(flsPerm.ErrorMessage).toContain('DeletionState');

      const flsEmpty = await service.EmptyTrash(flsDeniedProvider, user);
      expect(flsEmpty.Success).toBe(false);
      expect(flsEmpty.ErrorMessage).toContain('DeletionState');
      expect(applySpy).not.toHaveBeenCalled();
      expect(emptySpy).not.toHaveBeenCalled();

      // 2. P1-B: UpdateAccessibleThread MUST NOT reopen/archive/snooze a Trash thread or mutate a Purged thread
      expect(
        (await service.UpdateAccessibleThread(Provider, user, '70000000-0000-4000-8000-000000000020', { Status: 'Open' })).Success,
      ).toBe(false);
      expect(
        (await service.UpdateAccessibleThread(Provider, user, '70000000-0000-4000-8000-000000000020', { Status: 'Archived', IsArchived: true })).Success,
      ).toBe(false);
      expect(
        (await service.UpdateAccessibleThread(Provider, user, '70000000-0000-4000-8000-000000000021', { Status: 'Open' })).Success,
      ).toBe(false);
      expect((await service.RestoreThread(Provider, user, '70000000-0000-4000-8000-000000000021')).Success).toBe(false);

      // 3. P1-C: PermanentDeleteThread fails closed when MJ: Inbox Messages query fails
      const failingMsgProvider = {
        ...Provider,
        RunView: async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Inbox Messages') {
            return { Success: false, Results: [], TotalRowCount: 0, ErrorMessage: 'DB read timeout' };
          }
          return (Provider as unknown as { RunView: (p: RunViewParams) => Promise<unknown> }).RunView(params);
        },
      } as unknown as IMetadataProvider;

      const msgFailPerm = await service.PermanentDeleteThread(
        failingMsgProvider,
        user,
        '70000000-0000-4000-8000-000000000020',
      );
      expect(msgFailPerm.Success).toBe(false);
      expect(msgFailPerm.ErrorMessage).toContain('Failed to load thread messages');
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000020')?.DeletionState).toBe('Active');

      // 4. Local-only failed-send thread deletes cleanly, while provider-backed inbound message missing ProviderMessageID fails closed
      Tables['MJ: Inbox Threads'].push(
        { ID: '70000000-0000-4000-8000-000000000022', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Failed Outbound Send', Status: 'Open', DeletionState: 'Active', IsArchived: false, IsRead: true, LastMessageAt: '2026-12-30T10:00:00.000Z' },
        { ID: '70000000-0000-4000-8000-000000000023', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Inbound Missing ProviderID', Status: 'Open', DeletionState: 'Active', IsArchived: false, IsRead: false, LastMessageAt: '2026-12-30T10:00:00.000Z' },
      );
      Tables['MJ: Inbox Messages'].push(
        { ID: '80000000-0000-4000-8000-000000000022', ThreadID: '70000000-0000-4000-8000-000000000022', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: null, Direction: 'Outbound', SourceChannelKind: 'Email', SenderName: 'Alice', SenderAddress: 'alice@contoso.test', IsRead: true, IsDraft: false, OutboxState: 'Failed' },
        { ID: '80000000-0000-4000-8000-000000000023', ThreadID: '70000000-0000-4000-8000-000000000023', AccountID: ACCT_OUTLOOK_ID, OwnerUserID: USER_ALICE_ID, ProviderMessageID: null, Direction: 'Inbound', SourceChannelKind: 'Email', SenderName: 'Bob', SenderAddress: 'bob@contoso.test', IsRead: false, IsDraft: false, OutboxState: 'None' },
      );

      const delFailedSend = await service.DeleteThread(Provider, user, '70000000-0000-4000-8000-000000000022');
      expect(delFailedSend.Success).toBe(true);
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000022')?.Status).toBe('Trash');

      const delMissingId = await service.DeleteThread(Provider, user, '70000000-0000-4000-8000-000000000023');
      expect(delMissingId.Success).toBe(false);
      expect(delMissingId.ErrorMessage).toContain('missing provider message IDs');
      expect(Tables['MJ: Inbox Threads'].find((t) => t.ID === '70000000-0000-4000-8000-000000000023')?.Status).toBe('Open');
    });
  });
});
