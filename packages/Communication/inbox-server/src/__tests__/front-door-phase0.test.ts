import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey, type EntityInfo, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  BaseCommunicationProvider,
  type GetMessageMessage,
  type GetMessagesParams,
  type GetMessagesResult,
} from '@memberjunction/communication-types';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { MJGlobal } from '@memberjunction/global';
import {
  CollectResolverParticipants,
  DeterministicT0Resolver,
  ExtractEmailDomain,
  ExtractSenderNameFromSourceItem,
  FindWordBoundaryMatch,
  INBOX_HMAC_SECRET_ENV,
  InboxService,
  IsFreeEmailDomain,
  LoadInboxServer,
  NormalizeDomainValue,
  OutlookGraphInboxProvider,
  ParseResolverTargets,
  SharedMailboxInboxProvider,
  type DeterministicT0BatchCache,
  type InboxChannelProviderContext,
  type InboxPrincipalContext,
} from '../index.js';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';

LoadInboxServer();

const TEST_SECRET = 'front-door-phase0-unit-test-hmac-secret';
const USER_ALICE_ID = '31000000-0000-4000-8000-000000000001';
const ACCOUNT_OUTLOOK_ID = '51000000-0000-4000-8000-000000000001';
const ACCOUNT_SHARED_ID = '51000000-0000-4000-8000-000000000002';
const ACCOUNT_TEAMS_ID = '51000000-0000-4000-8000-000000000003';
const ACCOUNT_COLLAB_ID = '51000000-0000-4000-8000-000000000004';
const CH_OUTLOOK_ID = '41000000-0000-4000-8000-000000000001';
const CH_SHARED_ID = '41000000-0000-4000-8000-000000000002';
const CH_TEAMS_ID = '41000000-0000-4000-8000-000000000003';
const CH_COLLAB_ID = '41000000-0000-4000-8000-000000000004';
const ENTITY_CONTACTS_ID = '61000000-0000-4000-8000-000000000001';
const ENTITY_COMPANIES_ID = '61000000-0000-4000-8000-000000000002';
const ENTITY_MEMBERS_ID = '61000000-0000-4000-8000-000000000003';
const RESOLVER_T0_ID = 'cdac2eb0-2902-42ba-9e94-3d1d16977232';

interface MockRow extends Record<string, unknown> {
  ID: string;
  Save?: () => Promise<boolean>;
}

function makeUser(id: string = USER_ALICE_ID): UserInfo {
  return {
    ID: id,
    Name: 'Alice Example',
    Email: 'alice@example.org',
    Type: 'Owner',
    IsActive: true,
    IsOwner: true,
    UserRoles: [],
  } as unknown as UserInfo;
}

function evaluateSimpleExtraFilter(rows: MockRow[], extraFilter: string): MockRow[] {
  const f = extraFilter.trim();
  if (!f) return rows;

  const lowerInClauses = [...f.matchAll(/LOWER\((\w+)\)\s+IN\s*\(([^)]+)\)/gi)];
  if (lowerInClauses.length > 0) {
    const isOr = /\bOR\b/i.test(f);
    const matchers = lowerInClauses.map((m) => ({
      field: m[1]!,
      values: new Set(
        m[2]!
          .split(',')
          .map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase())
          .filter(Boolean),
      ),
    }));
    return rows.filter((row) =>
      isOr
        ? matchers.some(({ field, values }) => values.has(String(row[field] ?? '').trim().toLowerCase()))
        : matchers.every(({ field, values }) => values.has(String(row[field] ?? '').trim().toLowerCase())),
    );
  }

  let out = rows;
  const eqMatches = [...f.matchAll(/(?:^|\s|\()(?:\[|")?(\w+)(?:\]|")?\s*=\s*'((?:[^']|'')*)'/gi)];
  for (const m of eqMatches) {
    const field = m[1]!;
    const expected = m[2]!.replace(/''/g, "'").toLowerCase();
    out = out.filter((r) => String(r[field] ?? '').toLowerCase() === expected);
  }
  const inMatches = [...f.matchAll(/\b(\w+)\s+IN\s*\(([^)]+)\)/gi)];
  for (const m of inMatches) {
    const field = m[1]!;
    const allowed = new Set(
      m[2]!
        .split(',')
        .map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase()),
    );
    out = out.filter((r) => allowed.has(String(r[field] ?? '').toLowerCase()));
  }
  if (/\bIsActive\s*=\s*1\b/i.test(f)) {
    out = out.filter((r) => r.IsActive !== false && r.IsActive !== 0);
  }
  if (/\bIsEnabled\s*=\s*1\b/i.test(f)) {
    out = out.filter((r) => r.IsEnabled !== false && r.IsEnabled !== 0);
  }
  return out;
}

function createResolverMockProvider(options: {
  tables: Record<string, MockRow[]>;
  runViewCalls?: Array<{ EntityName: string; ExtraFilter?: string; Fields?: string[] }>;
}): IMetadataProvider {
  const entities: EntityInfo[] = [
    {
      ID: ENTITY_CONTACTS_ID,
      Name: 'Contacts',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      NameField: { Name: 'Name' },
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      Fields: [
        { Name: 'ID' },
        { Name: 'Name', IsNameField: true, IncludeInUserSearchAPI: true },
        { Name: 'Email', IncludeInUserSearchAPI: true },
      ],
    },
    {
      ID: ENTITY_COMPANIES_ID,
      Name: 'Companies',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      NameField: { Name: 'Name' },
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      Fields: [
        { Name: 'ID' },
        { Name: 'Name', IsNameField: true, IncludeInUserSearchAPI: true },
        { Name: 'Domain', IncludeInUserSearchAPI: true },
        { Name: 'Website', IncludeInUserSearchAPI: true },
        { Name: 'Code', IncludeInUserSearchAPI: true },
      ],
    },
    {
      ID: ENTITY_MEMBERS_ID,
      Name: 'Members',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      NameField: { Name: 'Name' },
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      Fields: [
        { Name: 'ID' },
        { Name: 'Name', IsNameField: true, IncludeInUserSearchAPI: true },
        { Name: 'AccountCode', IncludeInUserSearchAPI: true },
      ],
    },
    {
      ID: 'e0000000-0000-4000-8000-00000000c001',
      Name: 'MJ: Conversations',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      Fields: [{ Name: 'ID' }, { Name: 'UserID' }, { Name: 'ApplicationScope' }, { Name: 'ApplicationID' }],
    },
  ] as unknown as EntityInfo[];

  let seq = 1;
  const attachSave = (entityName: string, row: MockRow): MockRow => {
    const bucket = (options.tables[entityName] ??= []);
    row.Save = async () => {
      const idx = bucket.findIndex((r) => r.ID.toLowerCase() === row.ID.toLowerCase());
      if (idx >= 0) bucket[idx] = row;
      else bucket.push(row);
      return true;
    };
    Object.defineProperty(row, 'PrimaryKey', {
      get: () => CompositeKey.FromID(row.ID),
      configurable: true,
    });
    Object.defineProperty(row, 'InnerLoad', {
      value: async (key: CompositeKey) => {
        const targetId = String(key.KeyValuePairs[0]?.Value ?? '').toLowerCase();
        const found = bucket.find((r) => r.ID.toLowerCase() === targetId);
        if (!found) return false;
        for (const [k, v] of Object.entries(found)) {
          if (typeof v !== 'function') row[k] = v;
        }
        return true;
      },
      configurable: true,
    });
    Object.defineProperty(row, 'GetAll', {
      value: () => {
        const plain: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (typeof v !== 'function') plain[k] = v;
        }
        return plain;
      },
      configurable: true,
    });
    return row;
  };

  return {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    GetEntityObject: async (entityName: string) => {
      const row: MockRow = { ID: `99000000-0000-4000-8000-${String(seq++).padStart(12, '0')}` };
      return attachSave(entityName, row);
    },
    RunView: async (params: {
      EntityName: string;
      ExtraFilter?: string;
      Fields?: string[];
      MaxRows?: number;
      AfterKey?: { KeyValuePairs: Array<{ FieldName: string; Value: string }> };
    }) => {
      options.runViewCalls?.push({
        EntityName: params.EntityName,
        ExtraFilter: params.ExtraFilter,
        Fields: params.Fields,
      });
      let filtered = [...(options.tables[params.EntityName] ?? [])];
      if (params.ExtraFilter) {
        filtered = evaluateSimpleExtraFilter(filtered, params.ExtraFilter);
      }
      if (params.AfterKey && params.AfterKey.KeyValuePairs.length > 0) {
        const afterVal = String(params.AfterKey.KeyValuePairs[0]!.Value);
        const sorted = [...filtered].sort((a, b) => a.ID.localeCompare(b.ID));
        const idx = sorted.findIndex((r) => r.ID === afterVal);
        filtered = idx >= 0 ? sorted.slice(idx + 1) : sorted.filter((r) => r.ID > afterVal);
      }
      if (params.MaxRows) {
        filtered = filtered.slice(0, params.MaxRows);
      }
      for (const row of filtered) {
        if (!row.Save) attachSave(params.EntityName, row);
      }
      return { Success: true, Results: filtered, TotalRowCount: filtered.length };
    },
    RunViews: async (
      paramsList: Array<{ EntityName: string; ExtraFilter?: string; Fields?: string[]; MaxRows?: number }>,
    ) => {
      const results = [];
      for (const p of paramsList) {
        options.runViewCalls?.push({ EntityName: p.EntityName, ExtraFilter: p.ExtraFilter, Fields: p.Fields });
        const rows = evaluateSimpleExtraFilter([...(options.tables[p.EntityName] ?? [])], p.ExtraFilter ?? '');
        results.push({ Success: true, Results: rows, TotalRowCount: rows.length });
      }
      return results;
    },
  } as unknown as IMetadataProvider;
}

describe('Overnight Track A1 — Front Door Phase 0 Server Audit Fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Fix 1: DeterministicT0Resolver always includes From sender (SenderAddress & SenderName) across all 4 providers', () => {
    it('merges sender metadata via CollectResolverParticipants and resolves From sender directly', async () => {
      const merged = CollectResolverParticipants(
        [{ Address: 'alice@example.org', Name: 'Alice Example', Role: 'To', IsExternal: false }],
        { SenderAddress: 'claire@partner.org', SenderName: 'Claire Beaumont' },
      );
      expect(merged).toHaveLength(2);
      expect(merged[0]).toEqual({ Address: 'claire@partner.org', Name: 'Claire Beaumont', IsExternal: false });

      // Existing recipient with same address gets enriched with SenderName rather than duplicated
      const enriched = CollectResolverParticipants(
        [{ Address: 'claire@partner.org', Role: 'To', IsExternal: true }],
        { SenderAddress: 'CLAIRE@partner.org', SenderName: 'Claire Beaumont' },
      );
      expect(enriched).toHaveLength(1);
      expect(enriched[0]!.Name).toBe('Claire Beaumont');

      const runViewCalls: Array<{ EntityName: string; ExtraFilter?: string }> = [];
      const provider = createResolverMockProvider({
        runViewCalls,
        tables: {
          Contacts: [
            { ID: 'c-claire', Name: 'Claire Beaumont', Email: 'claire@partner.org' },
            { ID: 'c-other', Name: 'Unrelated Person', Email: 'other@elsewhere.io' },
          ],
        },
      });
      const user = makeUser();
      const principal: InboxPrincipalContext = { UserID: user.ID, ContextUser: user, IsSystem: false };
      const resolver = new DeterministicT0Resolver();

      const drafts = await resolver.ResolveCandidates(
        provider,
        principal,
        'Just checking in on next week.',
        TEST_SECRET,
        [{ Address: 'alice@example.org', Name: 'Alice Example', Role: 'To', IsExternal: false }],
        [{ EntityName: 'Contacts', DisplayField: 'Name', CodeField: 'Email' }],
        undefined,
        { SenderAddress: 'claire@partner.org', SenderName: 'Claire Beaumont' },
      );

      expect(drafts).toHaveLength(1);
      expect(drafts[0]!.TargetRecordID).toBe('c-claire');
      expect(drafts[0]!.TargetDisplayName).toBe('Claire Beaumont');
      expect(drafts[0]!.Anchor).toBeNull();
    });

    it('resolves From sender across OutlookGraph, SharedMailbox, TeamsDelegatedChat, and MJCollaboration ingestion', async () => {
      process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
      const providersToTest: Array<{
        driverClass: string;
        channelId: string;
        accountId: string;
        senderAddress: string;
        senderName: string;
        expectedContactId: string;
      }> = [
        {
          driverClass: 'OutlookGraph',
          channelId: CH_OUTLOOK_ID,
          accountId: ACCOUNT_OUTLOOK_ID,
          senderAddress: 'from-outlook@partner.org',
          senderName: 'Olivia Outlook',
          expectedContactId: 'c-outlook',
        },
        {
          driverClass: 'SharedMailbox',
          channelId: CH_SHARED_ID,
          accountId: ACCOUNT_SHARED_ID,
          senderAddress: 'from-shared@partner.org',
          senderName: 'Sam Shared',
          expectedContactId: 'c-shared',
        },
        {
          driverClass: 'TeamsDelegatedChat',
          channelId: CH_TEAMS_ID,
          accountId: ACCOUNT_TEAMS_ID,
          senderAddress: 'from-teams@partner.org',
          senderName: 'Taylor Teams',
          expectedContactId: 'c-teams',
        },
        {
          driverClass: 'MJCollaboration',
          channelId: CH_COLLAB_ID,
          accountId: ACCOUNT_COLLAB_ID,
          senderAddress: 'from-collab@partner.org',
          senderName: 'Casey Collab',
          expectedContactId: 'c-collab',
        },
      ];

      const user = makeUser();
      const svc = new InboxService({ HmacSecret: TEST_SECRET });

      for (const scenario of providersToTest) {
        const threadId = `71000000-0000-4000-8000-0000000000${scenario.channelId.slice(-2)}`;
        const msgId = `81000000-0000-4000-8000-0000000000${scenario.channelId.slice(-2)}`;
        const tables: Record<string, MockRow[]> = {
          'MJ: Inbox Governance Policies': [
            {
              ID: '11000000-0000-4000-8000-000000000001',
              Name: 'Org Default',
              ScopeLevel: 'Organization',
              Priority: 1,
              EnableAITriage: false,
              IsActive: true,
              ConfigJSON: JSON.stringify({ InternalDomains: ['example.org'] }),
            },
          ],
          'MJ: Inbox Rules': [],
          'MJ: Inbox Agent Extensions': [],
          'MJ: Inbox Entity Resolvers': [
            {
              ID: RESOLVER_T0_ID,
              Name: 'DeterministicT0',
              DriverClass: 'DeterministicT0',
              Priority: 10,
              IsEnabled: true,
              ConfigurationJSON: JSON.stringify({
                Targets: [{ EntityName: 'Contacts', DisplayField: 'Name', CodeField: 'Email' }],
              }),
            },
          ],
          Contacts: [
            { ID: scenario.expectedContactId, Name: scenario.senderName, Email: scenario.senderAddress },
          ],
          'MJ: Inbox Channel Types': [
            {
              ID: scenario.channelId,
              Name: scenario.driverClass,
              DisplayName: scenario.driverClass,
              DriverClass: scenario.driverClass,
              Category: 'First Party',
              IsActive: true,
              CapabilitiesJSON: '{}',
            },
          ],
          'MJ: Conversations':
            scenario.driverClass === 'MJCollaboration'
              ? [
                  {
                    ID: `c011ab00-0000-4000-8000-0000000000${scenario.channelId.slice(-2)}`,
                    UserID: USER_ALICE_ID,
                    ApplicationScope: 'Global',
                    ApplicationID: null,
                    Name: 'Collab Thread',
                    IsArchived: false,
                  },
                ]
              : [],
          'MJ: Inbox Accounts': [
            {
              ID: scenario.accountId,
              ChannelTypeID: scenario.channelId,
              OwnerUserID: USER_ALICE_ID,
              AccountScope: 'Personal',
              DisplayLabel: `${scenario.driverClass} Account`,
              AddressOrHandle: 'alice@example.org',
              IsActive: true,
            },
          ],
          'MJ: Inbox Threads': [
            {
              ID: threadId,
              AccountID: scenario.accountId,
              OwnerUserID: USER_ALICE_ID,
              ProviderThreadID:
                scenario.driverClass === 'MJCollaboration'
                  ? `c011ab00-0000-4000-8000-0000000000${scenario.channelId.slice(-2)}`
                  : `pt-${scenario.driverClass}`,
              Subject: `Hello from ${scenario.driverClass}`,
              Status: 'Open',
              DeletionState: 'Active',
              IsExternalAudience: true,
            },
          ],
          'MJ: Inbox Messages': [
            {
              ID: msgId,
              ThreadID: threadId,
              AccountID: scenario.accountId,
              OwnerUserID: USER_ALICE_ID,
              ProviderMessageID: `pm-${scenario.driverClass}`,
              Direction: 'Inbound',
              SenderName: scenario.senderName,
              SenderAddress: scenario.senderAddress,
              // RecipientsJSON contains ONLY To: Alice — never the From sender!
              RecipientsJSON: JSON.stringify([
                { Name: 'Alice Example', Address: 'alice@example.org', Role: 'To', IsExternal: false },
              ]),
              Subject: `Hello from ${scenario.driverClass}`,
              BodyPlainText: 'Quick status note without mentioning any contact name.',
              IsDraft: false,
            },
          ],
          'MJ: Inbox Entity Links': [],
        };

        const provider = createResolverMockProvider({ tables });
        const accountEntity = {
          ID: scenario.accountId,
          ChannelTypeID: scenario.channelId,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Personal',
          AddressOrHandle: 'alice@example.org',
          IsActive: true,
        } as unknown as MJInboxAccountEntity;
        const channelEntity = {
          ID: scenario.channelId,
          Name: scenario.driverClass,
          DriverClass: scenario.driverClass,
          IsActive: true,
        } as unknown as MJInboxChannelTypeEntity;

        await (svc as unknown as {
          runIngestionPipeline: (
            p: IMetadataProvider,
            u: UserInfo,
            a: MJInboxAccountEntity,
            c: MJInboxChannelTypeEntity,
            ids: string[],
          ) => Promise<{ Errors: string[] }>;
        }).runIngestionPipeline(provider, user, accountEntity, channelEntity, [msgId]);

        const links = tables['MJ: Inbox Entity Links']!;
        expect(links, `Expected From sender link for ${scenario.driverClass}`).toHaveLength(1);
        expect(links[0]!.TargetRecordID).toBe(scenario.expectedContactId);
        expect(links[0]!.TargetDisplayName).toBe(scenario.senderName);
      }
    });
  });

  describe('Fix 2: OutlookGraphInboxProvider & SharedMailboxInboxProvider extract from.emailAddress.name into SenderName', () => {
    it('ExtractSenderNameFromSourceItem extracts Graph from.emailAddress.name, falls back to sender, and returns null when blank', () => {
      expect(
        ExtractSenderNameFromSourceItem({
          from: { emailAddress: { name: '  Claire Beaumont  ', address: 'claire@partner.org' } },
        }),
      ).toBe('Claire Beaumont');

      expect(
        ExtractSenderNameFromSourceItem({
          from: { emailAddress: { name: '   ', address: '' } },
          sender: { emailAddress: { name: 'Fallback Sender', address: 'claire@partner.org' } },
        }),
      ).toBe('Fallback Sender');

      expect(
        ExtractSenderNameFromSourceItem({
          from: { emailAddress: { name: '   ', address: 'claire@partner.org' } },
          sender: { emailAddress: { name: 'Different Sender', address: 'other@partner.org' } },
        }),
      ).toBeNull();

      expect(
        ExtractSenderNameFromSourceItem({
          from: { emailAddress: { name: '', address: 'noreply@partner.org' } },
        }),
      ).toBeNull();
    });

    it('persists from.emailAddress.name into SenderName (with email fallback) for both OutlookGraph and SharedMailbox sync', async () => {
      const mockMessages: GetMessageMessage[] = [
        {
          ExternalSystemRecordID: 'graph-msg-named',
          ThreadID: 'graph-conv-1',
          From: 'claire@partner.org',
          To: 'alice@example.org',
          ToRecipients: ['alice@example.org'],
          Subject: 'Named Sender Email',
          Body: 'Hello from Claire.',
          Direction: 'Inbound',
          ReceivedAt: new Date('2026-12-26T10:00:00.000Z'),
        },
        {
          ExternalSystemRecordID: 'graph-msg-unnamed',
          ThreadID: 'graph-conv-2',
          From: 'noreply@partner.org',
          To: 'alice@example.org',
          ToRecipients: ['alice@example.org'],
          Subject: 'Address Only Email',
          Body: 'Automated alert.',
          Direction: 'Inbound',
          ReceivedAt: new Date('2026-12-26T10:05:00.000Z'),
        },
      ];
      const mockSourceData = [
        {
          id: 'graph-msg-named',
          from: { emailAddress: { name: 'Claire Beaumont', address: 'claire@partner.org' } },
          isRead: false,
          hasAttachments: false,
        },
        {
          id: 'graph-msg-unnamed',
          from: { emailAddress: { name: '   ', address: 'noreply@partner.org' } },
          isRead: true,
          hasAttachments: false,
        },
      ];

      const fakeGraphDriver = {
        GetMessages: vi.fn(async (_params: GetMessagesParams): Promise<GetMessagesResult> => ({
          Success: true,
          Messages: mockMessages,
          SourceData: mockSourceData,
        })),
      } as unknown as BaseCommunicationProvider;

      const origCreate = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
      vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key, ...args) => {
        if (baseClass === BaseCommunicationProvider && key === 'Microsoft Graph') {
          return fakeGraphDriver;
        }
        return origCreate(baseClass, key, ...args);
      });
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: 'uca-graph-1',
        AccessToken: 'tok-graph-test',
        ExternalEmail: 'alice@example.org',
      } as never);

      const user = makeUser();
      const providers: Array<{ name: string; driver: OutlookGraphInboxProvider | SharedMailboxInboxProvider; accountScope: MJInboxAccountEntity['AccountScope'] }> = [
        { name: 'OutlookGraph', driver: new OutlookGraphInboxProvider(), accountScope: 'Personal' },
        { name: 'SharedMailbox', driver: new SharedMailboxInboxProvider(), accountScope: 'Org Shared' },
      ];

      for (const entry of providers) {
        const tables: Record<string, MockRow[]> = {
          'MJ: Communication Providers': [
            { ID: 'comm-msgraph', Name: 'Microsoft Graph', DriverClass: 'Microsoft Graph', IsActive: true },
          ],
          'MJ: Inbox Threads': [],
          'MJ: Inbox Messages': [],
        };
        const provider = createResolverMockProvider({ tables });
        const ctx: InboxChannelProviderContext = {
          Provider: provider,
          Principal: { UserID: user.ID, ContextUser: user, IsSystem: false },
          ChannelType: {
            ID: CH_OUTLOOK_ID,
            Name: entry.name,
            DriverClass: entry.name,
            IsActive: true,
          } as unknown as MJInboxChannelTypeEntity,
          Account: {
            ID: ACCOUNT_OUTLOOK_ID,
            ChannelTypeID: CH_OUTLOOK_ID,
            OwnerUserID: user.ID,
            DisplayLabel: `${entry.name} Mailbox`,
            AccountScope: entry.accountScope,
            AddressOrHandle: 'alice@example.org',
            CredentialID: null,
            UserConnectedAccountID: 'uca-graph-1',
            SyncPolicyJSON: JSON.stringify({ includedFolders: ['Inbox'] }),
            SyncCursorJSON: null,
            IsActive: true,
          } as unknown as MJInboxAccountEntity,
          HmacSecret: TEST_SECRET,
          InternalDomains: ['example.org'],
        };

        const syncRes = await entry.driver.SyncAccount(ctx, true);
        expect(syncRes.SyncedMessages, `${entry.name} synced messages`).toBe(2);

        const persistedNamed = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'graph-msg-named');
        const persistedUnnamed = tables['MJ: Inbox Messages']!.find((m) => m.ProviderMessageID === 'graph-msg-unnamed');
        expect(persistedNamed?.SenderName, `${entry.name} named SenderName`).toBe('Claire Beaumont');
        expect(persistedNamed?.SenderAddress, `${entry.name} named SenderAddress`).toBe('claire@partner.org');
        expect(persistedUnnamed?.SenderName, `${entry.name} fallback SenderName`).toBe('noreply@partner.org');
        expect(persistedUnnamed?.SenderAddress, `${entry.name} fallback SenderAddress`).toBe('noreply@partner.org');
      }
    });
  });

  describe('Fix 3: DeterministicT0Resolver targeted batched IN ExtraFilter queries & word-boundary hygiene', () => {
    it('uses batched LOWER(...) IN (...) ExtraFilter queries for email/domain targets instead of full-table scans', async () => {
      const runViewCalls: Array<{ EntityName: string; ExtraFilter?: string; Fields?: string[] }> = [];
      const provider = createResolverMockProvider({
        runViewCalls,
        tables: {
          Contacts: [
            { ID: 'c-1', Name: "Sean O'Brien", Email: "sean.o'brien@acme.com" },
            { ID: 'c-2', Name: 'Jane Gmail', Email: 'jane@gmail.com' },
            { ID: 'c-noise', Name: 'Noise Contact', Email: 'noise@unrelated.org' },
          ],
          Companies: [
            { ID: 'co-acme', Name: 'Acme Industries', Domain: 'acme.com' },
            { ID: 'co-gmail', Name: 'Gmail Corp', Domain: 'gmail.com' },
            { ID: 'co-other', Name: 'Other Corp', Domain: 'other.org' },
          ],
        },
      });

      const user = makeUser();
      const principal: InboxPrincipalContext = { UserID: user.ID, ContextUser: user, IsSystem: false };
      const resolver = new DeterministicT0Resolver();
      const batchCache: DeterministicT0BatchCache = new Map();
      const targets = ParseResolverTargets(
        JSON.stringify({
          Targets: [
            { EntityName: 'Contacts', DisplayField: 'Name', EmailField: 'Email' },
            { EntityName: 'Companies', DisplayField: 'Name', DomainField: 'Domain' },
          ],
        }),
      );

      const drafts = await resolver.ResolveCandidates(
        provider,
        principal,
        'Quick note from our partner team.',
        TEST_SECRET,
        [{ Address: 'jane@gmail.com', Name: 'Jane Gmail', Role: 'CC', IsExternal: true }],
        targets,
        batchCache,
        { SenderAddress: "sean.o'brien@acme.com", SenderName: "Sean O'Brien" },
      );

      // Every RunView query MUST carry a targeted ExtraFilter (zero unfiltered full-table scans!)
      expect(runViewCalls.length).toBeGreaterThanOrEqual(2);
      for (const call of runViewCalls) {
        expect(call.ExtraFilter).toBeTruthy();
        expect(call.ExtraFilter).toMatch(/LOWER\(/i);
        expect(call.ExtraFilter).toMatch(/\bIN\s*\(/i);
      }

      // Single quote in email is SQL-escaped cleanly (`''`)
      const contactQuery = runViewCalls.find((c) => c.EntityName === 'Contacts')!;
      expect(contactQuery.ExtraFilter).toContain("sean.o''brien@acme.com");

      // Free webmail domain `gmail.com` MUST NOT be queried or linked to Companies!
      const companyQuery = runViewCalls.find((c) => c.EntityName === 'Companies')!;
      expect(companyQuery.ExtraFilter).toContain("'acme.com'");
      expect(companyQuery.ExtraFilter).not.toContain("'gmail.com'");

      const matchedIds = drafts.map((d) => d.TargetRecordID).sort();
      expect(matchedIds).toEqual(['c-1', 'c-2', 'co-acme']);
      expect(matchedIds).not.toContain('co-gmail');
      expect(matchedIds).not.toContain('c-noise');

      // Re-running with identical lookup keys hits batchCache with zero extra RunView queries
      const countBefore = runViewCalls.length;
      const cachedDrafts = await resolver.ResolveCandidates(
        provider,
        principal,
        'Quick note from our partner team.',
        TEST_SECRET,
        [{ Address: 'jane@gmail.com', Name: 'Jane Gmail', Role: 'CC', IsExternal: true }],
        targets,
        batchCache,
        { SenderAddress: "sean.o'brien@acme.com", SenderName: "Sean O'Brien" },
      );
      expect(cachedDrafts.map((d) => d.TargetRecordID).sort()).toEqual(['c-1', 'c-2', 'co-acme']);
      expect(runViewCalls.length).toBe(countBefore);
    });

    it('prevents substring false positives for short names ("Al", "Ed") and partial words ("Art", "Sam", "ACME-10")', async () => {
      // Pure helper assertions
      expect(FindWordBoundaryMatch('Also updated already scheduled Alice and Edward', 'Al')).toBeNull();
      expect(FindWordBoundaryMatch('Updated the scheduled report for Edward', 'Ed')).toBeNull();
      expect(FindWordBoundaryMatch('Our partner started the quarterly chart', 'Art')).toBeNull();
      expect(FindWordBoundaryMatch('Please review this sample document.', 'Sam')).toBeNull();
      expect(FindWordBoundaryMatch('Ticket ACME-105 is open.', 'ACME-10')).toBeNull();
      expect(FindWordBoundaryMatch('Ticket [ACME-10]: resolved.', 'ACME-10')).toEqual({ start: 8, end: 15 });
      expect(FindWordBoundaryMatch('Please contact Art regarding the sculpture.', 'Art')).toEqual({ start: 15, end: 18 });
      expect(FindWordBoundaryMatch('Call AT&T and François Müller today.', 'François Müller')).toEqual({ start: 14, end: 29 });

      expect(ExtractEmailDomain('User@Sub.Acme.COM')).toBe('sub.acme.com');
      expect(NormalizeDomainValue('https://www.Acme.com/pricing?ref=1')).toBe('acme.com');
      expect(NormalizeDomainValue('www.acme.com...')).toBe('acme.com');
      expect(NormalizeDomainValue('acme....')).toBeNull();
      expect(IsFreeEmailDomain('gmail.com')).toBe(true);
      expect(IsFreeEmailDomain('acme.com')).toBe(false);

      // End-to-end resolver test: short names "Al" / "Ed" & partial words do NOT link prose,
      // while exact word-boundary matches and exact participant email for "Al" DO link accurately.
      const provider = createResolverMockProvider({
        tables: {
          Members: [
            { ID: 'm-al', Name: 'Al' },
            { ID: 'm-ed', Name: 'Ed' },
            { ID: 'm-art', Name: 'Art' },
            { ID: 'm-sam', Name: 'Sam' },
            { ID: 'm-code', Name: 'Acme Division', AccountCode: 'ACME-10' },
            { ID: 'm-real', Name: 'Northstar Industrial' },
          ],
          Contacts: [
            { ID: 'c-al', Name: 'Al', Email: 'al@partner.org' },
          ],
        },
      });
      const user = makeUser();
      const principal: InboxPrincipalContext = { UserID: user.ID, ContextUser: user, IsSystem: false };
      const resolver = new DeterministicT0Resolver();

      const proseDrafts = await resolver.ResolveCandidates(
        provider,
        principal,
        'Also updated the sample quarterly partner calendar for ACME-105 with Northstar Industrial.',
        TEST_SECRET,
        [],
        [{ EntityName: 'Members', DisplayField: 'Name', CodeField: 'AccountCode' }],
      );
      expect(proseDrafts.map((d) => d.TargetRecordID)).toEqual(['m-real']);
      expect(proseDrafts[0]!.Anchor?.Exact).toBe('Northstar Industrial');

      // Short-name contact "Al" STILL matches when they are the actual From sender by exact email!
      const emailDrafts = await resolver.ResolveCandidates(
        provider,
        principal,
        'Also updated the calendar.',
        TEST_SECRET,
        [],
        [{ EntityName: 'Contacts', DisplayField: 'Name', CodeField: 'Email' }],
        undefined,
        { SenderAddress: 'al@partner.org', SenderName: 'Al' },
      );
      expect(emailDrafts.map((d) => d.TargetRecordID)).toEqual(['c-al']);
      expect(emailDrafts[0]!.Anchor).toBeNull();
    });
  });
});
