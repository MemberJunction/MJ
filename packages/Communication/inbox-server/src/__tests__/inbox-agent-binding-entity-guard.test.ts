import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import {
  AgentExecutionContext,
  ClearAllDataHooks,
  CompositeKey,
  EntityInfo,
  GetEntitySingleRecordReadChecker,
  GetServerSecurityPredicates,
  IsPostRunViewProtectedEntity,
  ProviderBase,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import { NodeAsyncAgentExecutionContextTracker } from '@memberjunction/generic-database-provider';
import {
  AgentInboxBindingError,
  INBOX_AGENT_BINDING_PROTECTED_ENTITIES,
  INBOX_HMAC_SECRET_ENV,
  InboxAgentBindingPostRunViewHook,
  InboxAgentBindingPreRunViewHook,
  InboxService,
  LoadInboxServer,
  MJInboxAccountEntityServer,
  MJInboxEntityLinkEntityServer,
  MJInboxMessageEntityServer,
  MJInboxRuleEntityServer,
  MJInboxThreadEntityServer,
  RegisterInboxAgentBindingEntityGuard,
} from '../index.js';

const USER_ALICE_ID = '31000000-0000-4000-8000-000000000001';
const USER_SYSTEM_ID = '31000000-0000-4000-8000-000000000099';
const ROLE_USER_ID = '21000000-0000-4000-8000-000000000001';

const AGENT_PEPPER_ID = '91000000-0000-4000-8000-000000000001';
const AGENT_SAGE_ID = '91000000-0000-4000-8000-000000000002';
const AGENT_RESEARCHER_ID = '91000000-0000-4000-8000-000000000003';
const AGENT_ALL_BOUND_ID = '91000000-0000-4000-8000-000000000004';

const ENTITY_AI_AGENTS_ID = '62000000-0000-4000-8000-000000000010';
const ENTITY_THREADS_ID = '62000000-0000-4000-8000-000000000001';
const ENTITY_MESSAGES_ID = '62000000-0000-4000-8000-000000000002';
const ENTITY_LINKS_ID = '62000000-0000-4000-8000-000000000003';
const ENTITY_ACCOUNTS_ID = '62000000-0000-4000-8000-000000000004';
const ENTITY_RULES_ID = '62000000-0000-4000-8000-000000000005';

const CH_OUTLOOK_ID = '41000000-0000-4000-8000-000000000001';
const CH_GMAIL_ID = '41000000-0000-4000-8000-000000000002';

const TYPE_M365_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const TYPE_GOOGLE_ID = '152F51CD-B915-4F9A-8294-38B677A2BCBD';

const UCA_M365_ID = '52000000-0000-4000-8000-000000000001';
const UCA_GMAIL_ID = '52000000-0000-4000-8000-000000000002';

const ACCT_OUTLOOK_ID = '51000000-0000-4000-8000-000000000001';
const ACCT_GMAIL_ID = '51000000-0000-4000-8000-000000000002';

const THR_OUTLOOK_ID = '71000000-0000-4000-8000-000000000001';
const THR_GMAIL_ID = '71000000-0000-4000-8000-000000000002';

const MSG_OUTLOOK_ID = '72000000-0000-4000-8000-000000000001';
const MSG_GMAIL_ID = '72000000-0000-4000-8000-000000000002';

const LINK_OUTLOOK_ID = '73000000-0000-4000-8000-000000000001';
const LINK_GMAIL_ID = '73000000-0000-4000-8000-000000000002';

const RULE_PERSONAL_ID = '74000000-0000-4000-8000-000000000001';

const VIEW_INBOX_THREADS_ID = '75000000-0000-4000-8000-000000000001';

const TEST_SECRET = 'entity-guard-test-hmac-secret-32chars!';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type TableRow = Record<string, unknown>;

function makeUser(options?: { ID?: string; Type?: string; Name?: string; Email?: string }): UserInfo {
  const id = options?.ID ?? USER_ALICE_ID;
  const type = options?.Type ?? 'Owner';
  return {
    ID: id,
    Name: options?.Name ?? 'Alice Owner',
    Email: options?.Email ?? 'alice@example.org',
    Type: type,
    IsActive: true,
    UserRoles: [{ RoleID: ROLE_USER_ID, Role: 'UI' }],
  } as unknown as UserInfo;
}

function makeEntityInfo(id: string, name: string, fieldNames: string[]): EntityInfo {
  const fields = fieldNames.map((fieldName, index) => ({
    ID: `${id}-f-${index}`,
    EntityID: id,
    Name: fieldName,
    CodeName: fieldName,
    DisplayName: fieldName,
    DisplayNameOrName: fieldName,
    Type: 'nvarchar',
    TSType: 'string',
    IsPrimaryKey: fieldName === 'ID',
    AllowsNull: fieldName !== 'ID',
    ReadOnly: false,
    SkipValidation: fieldName === 'ID',
    IsUnique: fieldName === 'ID',
    IsUniqueIdentifier: fieldName === 'ID' || fieldName.endsWith('ID'),
    HasDefaultValue: false,
    DefaultValue: null,
    MaxLength: 4000,
    IsBinaryFieldType: false,
    FixedWidthColumn: false,
    ValueIsPermittedByValueList: () => true,
    GetParsedDefaultValue: () => ({ hasValue: false, isCurrentDateFunction: false, value: null }),
  }));
  return {
    ID: id,
    Name: name,
    SchemaName: '__mj',
    BaseView: `vw${name.replace(/^MJ:\s*/, '').replace(/\s+/g, '')}`,
    BaseTable: name.replace(/^MJ:\s*/, '').replace(/\s+/g, ''),
    Fields: fields,
    FieldByName: (fieldName: string) =>
      fields.find((f) => f.Name.toLowerCase() === fieldName.trim().toLowerCase()),
    PrimaryKeys: fields.filter((f) => f.IsPrimaryKey),
    FirstPrimaryKey: fields.find((f) => f.IsPrimaryKey),
    Permissions: [],
    FieldLevelSecurityApplies: false,
    get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
    HasBinaryFields: false,
    BinaryFields: [],
    ParentChain: [],
    ParentEntityInfo: null,
    ChildEntities: [],
    RelatedEntities: [],
    Status: 'Active',
    TrackRecordChanges: false,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    AllowUserSearchAPI: true,
    IncludeInAPI: true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    CheckPermissions: () => true,
    get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
    GetDeniedReadFields: () => new Set<string>(),
    GetEffectiveRowFilterWhereClause: () => '',
    UserExemptFromRowLevelSecurity: () => true,
  } as unknown as EntityInfo;
}

class InMemoryInboxProvider extends ProviderBase {
  private readonly _tables: Record<string, TableRow[]>;
  private readonly _entities: EntityInfo[];
  private readonly _currentUser: UserInfo;
  public FailAccountsQuery: boolean = false;
  public InternalRunViewCalls: Array<{ EntityName: string; Predicates: readonly string[] }> = [];
  public LoadCalls: Array<{ EntityName: string; Key: string }> = [];

  constructor(tables: Record<string, TableRow[]>, currentUser: UserInfo) {
    super();
    this._tables = tables;
    this._currentUser = currentUser;
    this._entities = [
      makeEntityInfo(ENTITY_AI_AGENTS_ID, 'MJ: AI Agents', ['ID', 'Name']),
      makeEntityInfo(ENTITY_ACCOUNTS_ID, 'MJ: Inbox Accounts', [
        'ID',
        'ChannelTypeID',
        'OwnerUserID',
        'UserConnectedAccountID',
        'AccountScope',
        'DisplayLabel',
        'SyncPolicyJSON',
        'IsActive',
      ]),
      makeEntityInfo(ENTITY_THREADS_ID, 'MJ: Inbox Threads', [
        'ID',
        'AccountID',
        'OwnerUserID',
        'ProviderThreadID',
        'Subject',
        'Snippet',
        'Status',
      ]),
      makeEntityInfo(ENTITY_MESSAGES_ID, 'MJ: Inbox Messages', [
        'ID',
        'ThreadID',
        'AccountID',
        'OwnerUserID',
        'ProviderMessageID',
        'Direction',
        'Subject',
        'BodyPlainText',
        'IsDraft',
        'OutboxState',
      ]),
      makeEntityInfo(ENTITY_LINKS_ID, 'MJ: Inbox Entity Links', [
        'ID',
        'ThreadID',
        'MessageID',
        'ResolvedForUserID',
        'TargetEntityID',
        'TargetRecordID',
        'LinkKind',
        'State',
      ]),
      makeEntityInfo(ENTITY_RULES_ID, 'MJ: Inbox Rules', [
        'ID',
        'OwnerUserID',
        'Scope',
        'Name',
        'ConditionsJSON',
        'ActionsJSON',
        'IsActive',
      ]),
      makeEntityInfo('62000000-0000-4000-8000-000000000030', 'MJ: User Connected Account Bindings', [
        'ID',
        'UserConnectedAccountID',
        'UserID',
        'TargetEntityID',
        'TargetEntity',
        'TargetRecordID',
        'IsEnabled',
        'AllowedScopesJSON',
      ]),
      makeEntityInfo('62000000-0000-4000-8000-000000000031', 'MJ: User Connected Accounts', [
        'ID',
        'TypeID',
        'Label',
        'DisplayName',
        'ExternalEmail',
        'Status',
      ]),
      makeEntityInfo('62000000-0000-4000-8000-000000000032', 'MJ: User Connected Account Types', [
        'ID',
        'Name',
        'Code',
      ]),
      makeEntityInfo('62000000-0000-4000-8000-000000000033', 'MJ: Inbox Channel Types', [
        'ID',
        'Name',
        'DisplayName',
        'DriverClass',
      ]),
      makeEntityInfo('62000000-0000-4000-8000-000000000034', 'MJ: User Views', [
        'ID',
        'Name',
        'Entity',
        'EntityID',
      ]),
      makeEntityInfo('62000000-0000-4000-8000-000000000035', 'MJ: Contacts', ['ID', 'Name']),
    ];
  }

  public override get Entities(): EntityInfo[] {
    return this._entities;
  }

  public override EntityByName(entityName: string): EntityInfo {
    const lower = entityName.trim().toLowerCase();
    return this._entities.find((e) => e.Name.toLowerCase() === lower) as EntityInfo;
  }

  public override EntityByID(entityID: string): EntityInfo {
    return this._entities.find((e) => UUIDsEqual(e.ID, entityID)) as EntityInfo;
  }

  public override get CurrentUser(): UserInfo {
    return this._currentUser;
  }

  public override get ProviderType(): never {
    return 'Database' as never;
  }

  public override get TrustLocalCacheCompletely(): boolean {
    return true;
  }

  public override get LocalStorageProvider(): never {
    return undefined as never;
  }

  public override get FileSystemProvider(): never {
    return undefined as never;
  }

  protected override async InternalRunView<T = unknown>(
    params: RunViewParams,
    _contextUser?: UserInfo,
  ): Promise<RunViewResult<T>> {
    const entityName = params.EntityName ?? '';
    const predicates = GetServerSecurityPredicates(params);
    this.InternalRunViewCalls.push({ EntityName: entityName, Predicates: predicates });

    if (this.FailAccountsQuery && entityName === 'MJ: Inbox Accounts') {
      return {
        Success: false,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: 'simulated accounts lookup failure',
        UserViewRunID: '',
      };
    }

    const allRows = [...(this._tables[entityName] ?? [])];
    const filtered = this.applySimpleFilters(allRows, typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined);
    return {
      Success: true,
      Results: filtered as T[],
      RowCount: filtered.length,
      TotalRowCount: filtered.length,
      ExecutionTime: 1,
      ErrorMessage: '',
      UserViewRunID: '',
    };
  }

  protected override async InternalRunViews<T = unknown>(
    params: RunViewParams[],
    contextUser?: UserInfo,
  ): Promise<RunViewResult<T>[]> {
    const out: RunViewResult<T>[] = [];
    for (const p of params) {
      out.push(await this.InternalRunView<T>(p, contextUser));
    }
    return out;
  }

  protected override async Load(
    entity: { EntityInfo: EntityInfo },
    compositeKey: CompositeKey,
  ): Promise<Record<string, unknown>> {
    const entityName = entity.EntityInfo.Name;
    const idVal = String(compositeKey.GetValueByFieldName('ID') ?? '');
    this.LoadCalls.push({ EntityName: entityName, Key: idVal });
    const rows = this._tables[entityName] ?? [];
    const found = rows.find((r) => typeof r['ID'] === 'string' && UUIDsEqual(r['ID'], idVal));
    return (found ? { ...found } : null) as Record<string, unknown>;
  }

  protected override async Save(): Promise<Record<string, unknown>> {
    return { ID: 'saved-id' };
  }

  protected override async Delete(): Promise<boolean> {
    return true;
  }

  public override async GetEntityObject<T>(entityName: string, contextUser?: UserInfo): Promise<T> {
    const entityInfo = this.EntityByName(entityName);
    const ctorMap: Record<string, new (info: EntityInfo, provider?: IMetadataProvider | null) => unknown> = {
      'MJ: Inbox Threads': MJInboxThreadEntityServer,
      'MJ: Inbox Messages': MJInboxMessageEntityServer,
      'MJ: Inbox Entity Links': MJInboxEntityLinkEntityServer,
      'MJ: Inbox Accounts': MJInboxAccountEntityServer,
      'MJ: Inbox Rules': MJInboxRuleEntityServer,
    };
    const Ctor = ctorMap[entityInfo.Name];
    const instance = new Ctor(entityInfo, this) as {
      ContextCurrentUser: UserInfo | undefined;
    };
    instance.ContextCurrentUser = contextUser;
    return instance as T;
  }

  private applySimpleFilters(rows: TableRow[], extraFilter: string | undefined): TableRow[] {
    if (!extraFilter || !extraFilter.trim()) {
      return rows;
    }
    const eqMatches = [...extraFilter.matchAll(/\b([A-Za-z0-9_]+)\s*=\s*'([^']*)'/g)];
    const inMatches = [...extraFilter.matchAll(/\b([A-Za-z0-9_]+)\s+IN\s*\(([^)]+)\)/gi)];
    return rows.filter((row) => {
      for (const [, col, val] of eqMatches) {
        const actual = row[col];
        if (typeof actual !== 'string') return false;
        if (!UUIDsEqual(actual, val) && actual.toLowerCase() !== val.toLowerCase()) {
          return false;
        }
      }
      for (const [, col, listRaw] of inMatches) {
        const allowed = [...listRaw.matchAll(/'([^']*)'/g)].map((m) => m[1]);
        const actual = row[col];
        if (typeof actual !== 'string') return false;
        if (!allowed.some((v) => UUIDsEqual(actual, v) || actual.toLowerCase() === v.toLowerCase())) {
          return false;
        }
      }
      return true;
    });
  }

  protected InternalRunQuery(): never { throw new Error('not implemented'); }
  protected InternalRunQueries(): never { throw new Error('not implemented'); }
  public ExecuteSQL(): never { throw new Error('not implemented'); }
  public CreateTransactionGroup(): never { throw new Error('not implemented'); }
  public GetDatasetByName(): never { throw new Error('not implemented'); }
  public GetDatasetStatusByName(): never { throw new Error('not implemented'); }
  public GetRecordDuplicates(): never { throw new Error('not implemented'); }
  public MergeRecords(): never { throw new Error('not implemented'); }
  public GetEntityRecordName(): never { throw new Error('not implemented'); }
  public GetEntityRecordNames(): never { throw new Error('not implemented'); }
  public GetRecordDependencies(): never { throw new Error('not implemented'); }
  public Refresh(): never { throw new Error('not implemented'); }
  protected GetCurrentUser(): never { throw new Error('not implemented'); }
  public GetRecordFavoriteStatus(): never { throw new Error('not implemented'); }
  public SetRecordFavoriteStatus(): never { throw new Error('not implemented'); }
  public GetRecordChanges(): never { throw new Error('not implemented'); }
}

function buildDefaultTables(): Record<string, TableRow[]> {
  return {
    'MJ: Inbox Channel Types': [
      { ID: CH_OUTLOOK_ID, Name: 'OutlookGraph', DisplayName: 'Outlook', DriverClass: 'OutlookGraph' },
      { ID: CH_GMAIL_ID, Name: 'GmailGraph', DisplayName: 'Gmail', DriverClass: 'GmailGraph' },
    ],
    'MJ: User Connected Account Types': [
      { ID: TYPE_M365_ID, Name: 'Microsoft 365', Code: 'microsoft365' },
      { ID: TYPE_GOOGLE_ID, Name: 'Google', Code: 'google' },
    ],
    'MJ: User Connected Accounts': [
      { ID: UCA_M365_ID, TypeID: TYPE_M365_ID, Label: 'Alice M365', DisplayName: 'Alice Work', ExternalEmail: 'alice@corp.com', Status: 'Connected' },
      { ID: UCA_GMAIL_ID, TypeID: TYPE_GOOGLE_ID, Label: 'Alice Gmail', DisplayName: 'Alice Personal', ExternalEmail: 'alice@gmail.com', Status: 'Connected' },
    ],
    'MJ: Inbox Accounts': [
      {
        ID: ACCT_OUTLOOK_ID,
        ChannelTypeID: CH_OUTLOOK_ID,
        OwnerUserID: USER_ALICE_ID,
        UserConnectedAccountID: UCA_M365_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice Outlook',
        SyncPolicyJSON: null,
        IsActive: true,
      },
      {
        ID: ACCT_GMAIL_ID,
        ChannelTypeID: CH_GMAIL_ID,
        OwnerUserID: USER_ALICE_ID,
        UserConnectedAccountID: UCA_GMAIL_ID,
        AccountScope: 'Personal',
        DisplayLabel: 'Alice Gmail',
        SyncPolicyJSON: null,
        IsActive: true,
      },
    ],
    'MJ: User Connected Account Bindings': [
      // Pepper is bound ONLY to M365 (not Gmail)
      {
        ID: '81000000-0000-4000-8000-000000000001',
        UserConnectedAccountID: UCA_M365_ID,
        UserID: USER_ALICE_ID,
        TargetEntityID: ENTITY_AI_AGENTS_ID,
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: AGENT_PEPPER_ID,
        IsEnabled: true,
        AllowedScopesJSON: null,
      },
      // All-Bound agent is bound to BOTH M365 and Gmail
      {
        ID: '81000000-0000-4000-8000-000000000002',
        UserConnectedAccountID: UCA_M365_ID,
        UserID: USER_ALICE_ID,
        TargetEntityID: ENTITY_AI_AGENTS_ID,
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: AGENT_ALL_BOUND_ID,
        IsEnabled: true,
        AllowedScopesJSON: null,
      },
      {
        ID: '81000000-0000-4000-8000-000000000003',
        UserConnectedAccountID: UCA_GMAIL_ID,
        UserID: USER_ALICE_ID,
        TargetEntityID: ENTITY_AI_AGENTS_ID,
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: AGENT_ALL_BOUND_ID,
        IsEnabled: true,
        AllowedScopesJSON: null,
      },
      // Sage has a PAUSED binding (IsEnabled = false) -> must still be denied!
      {
        ID: '81000000-0000-4000-8000-000000000004',
        UserConnectedAccountID: UCA_M365_ID,
        UserID: USER_ALICE_ID,
        TargetEntityID: ENTITY_AI_AGENTS_ID,
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: AGENT_SAGE_ID,
        IsEnabled: false,
        AllowedScopesJSON: null,
      },
    ],
    'MJ: Inbox Threads': [
      {
        ID: THR_OUTLOOK_ID,
        AccountID: ACCT_OUTLOOK_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderThreadID: 'outlook-thr-1',
        Subject: 'Q4 M365 Board Deck',
        Snippet: 'Confidential Outlook board numbers',
        Status: 'Open',
      },
      {
        ID: THR_GMAIL_ID,
        AccountID: ACCT_GMAIL_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderThreadID: 'gmail-thr-1',
        Subject: 'Personal Gmail Tax Return',
        Snippet: 'Private Gmail tax document',
        Status: 'Open',
      },
    ],
    'MJ: Inbox Messages': [
      {
        ID: MSG_OUTLOOK_ID,
        ThreadID: THR_OUTLOOK_ID,
        AccountID: ACCT_OUTLOOK_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderMessageID: 'outlook-msg-1',
        Direction: 'Inbound',
        Subject: 'Q4 M365 Board Deck',
        BodyPlainText: 'Secret Outlook body',
        IsDraft: false,
        OutboxState: 'None',
      },
      {
        ID: MSG_GMAIL_ID,
        ThreadID: THR_GMAIL_ID,
        AccountID: ACCT_GMAIL_ID,
        OwnerUserID: USER_ALICE_ID,
        ProviderMessageID: 'gmail-msg-1',
        Direction: 'Inbound',
        Subject: 'Personal Gmail Tax Return',
        BodyPlainText: 'Secret Gmail body',
        IsDraft: false,
        OutboxState: 'None',
      },
    ],
    'MJ: Inbox Entity Links': [
      {
        ID: LINK_OUTLOOK_ID,
        ThreadID: THR_OUTLOOK_ID,
        MessageID: MSG_OUTLOOK_ID,
        ResolvedForUserID: USER_ALICE_ID,
        TargetEntityID: '62000000-0000-4000-8000-000000000035',
        TargetRecordID: '11111111-1111-4111-8111-111111111111',
        LinkKind: 'Private Link',
        State: 'Active',
      },
      {
        ID: LINK_GMAIL_ID,
        ThreadID: THR_GMAIL_ID,
        MessageID: MSG_GMAIL_ID,
        ResolvedForUserID: USER_ALICE_ID,
        TargetEntityID: '62000000-0000-4000-8000-000000000035',
        TargetRecordID: '22222222-2222-4222-8222-222222222222',
        LinkKind: 'Private Link',
        State: 'Active',
      },
    ],
    'MJ: Inbox Rules': [
      {
        ID: RULE_PERSONAL_ID,
        OwnerUserID: USER_ALICE_ID,
        Scope: 'User',
        Name: 'VIP Client Rule',
        ConditionsJSON: '{"senderDomain":"vip-client.example"}',
        ActionsJSON: '{"priority":"Urgent"}',
        IsActive: true,
      },
    ],
    'MJ: User Views': [
      {
        ID: VIEW_INBOX_THREADS_ID,
        Name: 'My Unread Inbox Threads',
        Entity: 'MJ: Inbox Threads',
        EntityID: ENTITY_THREADS_ID,
      },
    ],
    'MJ: Contacts': [
      { ID: '11111111-1111-4111-8111-111111111111', Name: 'Jane Doe' },
    ],
  };
}

describe('Entity-Layer Agent Inbox Binding Guard (unbypassable across Load, RunView, RunViews, Save, Delete)', () => {
  const prevTracker = AgentExecutionContext.Instance.GetTracker();
  let alice: UserInfo;
  let systemUser: UserInfo;
  let provider: InMemoryInboxProvider;

  beforeEach(() => {
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
    AgentExecutionContext.Instance.SetTracker(new NodeAsyncAgentExecutionContextTracker());
    ClearAllDataHooks();
    LoadInboxServer();
    RegisterInboxAgentBindingEntityGuard();
    alice = makeUser({ ID: USER_ALICE_ID, Type: 'Owner', Name: 'Alice Owner' });
    systemUser = makeUser({ ID: USER_SYSTEM_ID, Type: 'System', Name: 'System' });
    WellKnownUserSource.Instance.SetSystemUserForTesting?.(systemUser);
    provider = new InMemoryInboxProvider(buildDefaultTables(), alice);
  });

  afterEach(() => {
    AgentExecutionContext.Instance.SetTracker(prevTracker);
    delete process.env[INBOX_HMAC_SECRET_ENV];
  });

  it('registers all 5 personal Inbox entities in PostRunView-protected and SingleRecordReadChecker registries', () => {
    for (const entityName of INBOX_AGENT_BINDING_PROTECTED_ENTITIES) {
      expect(IsPostRunViewProtectedEntity(entityName)).toBe(true);
      expect(GetEntitySingleRecordReadChecker(entityName)).not.toBeNull();
    }
  });

  describe('Interception Point A — BaseEntity.Load & BaseEntity.InnerLoad', () => {
    it('HARD BLOCKS unbound agent (Sage) calling Load() and InnerLoad() across all 5 protected Inbox entities, even as Owner', async () => {
      const cases: ReadonlyArray<{ EntityName: string; RecordID: string }> = [
        { EntityName: 'MJ: Inbox Threads', RecordID: THR_OUTLOOK_ID },
        { EntityName: 'MJ: Inbox Messages', RecordID: MSG_OUTLOOK_ID },
        { EntityName: 'MJ: Inbox Entity Links', RecordID: LINK_OUTLOOK_ID },
        { EntityName: 'MJ: Inbox Accounts', RecordID: ACCT_OUTLOOK_ID },
        { EntityName: 'MJ: Inbox Rules', RecordID: RULE_PERSONAL_ID },
      ];

      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          for (const testCase of cases) {
            const entity1 = await provider.GetEntityObject<{
              Load(id: string): Promise<boolean>;
              InnerLoad(key: CompositeKey): Promise<boolean>;
            }>(testCase.EntityName, alice);

            await expect(entity1.Load(testCase.RecordID)).rejects.toThrow(AgentInboxBindingError);
            await expect(entity1.Load(testCase.RecordID)).rejects.toThrow(/AGENT_NOT_BOUND/);
            await expect(entity1.Load(testCase.RecordID)).rejects.toThrow(/Sage/);
            await expect(entity1.Load(testCase.RecordID)).rejects.toThrow(/My Connected Accounts/);

            const entity2 = await provider.GetEntityObject<{
              InnerLoad(key: CompositeKey): Promise<boolean>;
            }>(testCase.EntityName, alice);
            await expect(
              entity2.InnerLoad(CompositeKey.FromID(testCase.RecordID)), // first-pk-ok: Inbox test entities use single PK ID
            ).rejects.toThrow(AgentInboxBindingError);
          }
        },
      );

      // Zero underlying DB Load() calls executed on protected rows when fail-closed pre-check triggers
      expect(provider.LoadCalls).toHaveLength(0);
    });

    it('enforces per-account binding on Load()/InnerLoad() for partially bound agent (Pepper bound to M365 only, NOT Gmail) and clears fields on refusal', async () => {
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
        async () => {
          // Bound M365 thread, message, link, account -> ALLOWED
          const m365Thread = await provider.GetEntityObject<MJInboxThreadEntityServer>('MJ: Inbox Threads', alice);
          expect(await m365Thread.Load(THR_OUTLOOK_ID)).toBe(true);
          expect(m365Thread.Subject).toBe('Q4 M365 Board Deck');

          const m365Msg = await provider.GetEntityObject<MJInboxMessageEntityServer>('MJ: Inbox Messages', alice);
          expect(await m365Msg.Load(MSG_OUTLOOK_ID)).toBe(true);
          expect(m365Msg.BodyPlainText).toBe('Secret Outlook body');

          const m365Link = await provider.GetEntityObject<MJInboxEntityLinkEntityServer>('MJ: Inbox Entity Links', alice);
          expect(await m365Link.Load(LINK_OUTLOOK_ID)).toBe(true);

          const m365Acct = await provider.GetEntityObject<MJInboxAccountEntityServer>('MJ: Inbox Accounts', alice);
          expect(await m365Acct.Load(ACCT_OUTLOOK_ID)).toBe(true);

          // Unbound Gmail thread, message, link, account -> HARD BLOCKED + fields wiped!
          const gmailThread = await provider.GetEntityObject<MJInboxThreadEntityServer>('MJ: Inbox Threads', alice);
          await expect(gmailThread.Load(THR_GMAIL_ID)).rejects.toThrow(AgentInboxBindingError);
          expect(gmailThread.Subject).toBeNull();
          expect(gmailThread.Snippet).toBeNull();

          const gmailMsg = await provider.GetEntityObject<MJInboxMessageEntityServer>('MJ: Inbox Messages', alice);
          await expect(gmailMsg.Load(MSG_GMAIL_ID)).rejects.toThrow(AgentInboxBindingError);
          expect(gmailMsg.BodyPlainText).toBeNull();

          const gmailLink = await provider.GetEntityObject<MJInboxEntityLinkEntityServer>('MJ: Inbox Entity Links', alice);
          await expect(gmailLink.Load(LINK_GMAIL_ID)).rejects.toThrow(AgentInboxBindingError);

          const gmailAcct = await provider.GetEntityObject<MJInboxAccountEntityServer>('MJ: Inbox Accounts', alice);
          await expect(gmailAcct.Load(ACCT_GMAIL_ID)).rejects.toThrow(AgentInboxBindingError);
        },
      );
    });

    it('HARD BLOCKS unbound agent (Sage) calling Save() or Delete() on protected Inbox entities', async () => {
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          const thread = await provider.GetEntityObject<MJInboxThreadEntityServer>('MJ: Inbox Threads', alice);
          thread.AccountID = ACCT_OUTLOOK_ID;
          thread.OwnerUserID = USER_ALICE_ID;
          await expect(thread.Save()).rejects.toThrow(AgentInboxBindingError);
          await expect(thread.Delete()).rejects.toThrow(AgentInboxBindingError);

          const acct = await provider.GetEntityObject<MJInboxAccountEntityServer>('MJ: Inbox Accounts', alice);
          await expect(acct.Save()).rejects.toThrow(AgentInboxBindingError);
        },
      );
    });
  });

  describe('Interception Point B — RunView & RunViews server hooks', () => {
    it('HARD BLOCKS unbound agent (Sage) on RunView and RunViews across all protected Inbox entities and saved views', async () => {
      const rv = RunView.FromMetadataProvider(provider);

      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          for (const entityName of INBOX_AGENT_BINDING_PROTECTED_ENTITIES) {
            await expect(
              rv.RunView({ EntityName: entityName, ResultType: 'simple' }, alice),
            ).rejects.toThrow(AgentInboxBindingError);

            await expect(
              rv.RunViews([{ EntityName: entityName, ResultType: 'simple' }], alice),
            ).rejects.toThrow(AgentInboxBindingError);
          }

          // Saved ViewID targeting MJ: Inbox Threads cannot bypass the guard
          await expect(
            rv.RunView({ ViewID: VIEW_INBOX_THREADS_ID, ResultType: 'simple' }, alice),
          ).rejects.toThrow(AgentInboxBindingError);

          // Non-Inbox entities (e.g. MJ: Contacts) remain completely unaffected!
          const contactsRes = await rv.RunView({ EntityName: 'MJ: Contacts', ResultType: 'simple' }, alice);
          expect(contactsRes.Success).toBe(true);
          expect(contactsRes.Results).toHaveLength(1);
        },
      );
    });

    it('prevents RunViews dedup/linger window from leaking a human call result to an unbound agent', async () => {
      const rv = RunView.FromMetadataProvider(provider);

      // 1. Human Alice queries MJ: Inbox Threads via RunViews (populates linger cache)
      const [humanRes] = await rv.RunViews(
        [{ EntityName: 'MJ: Inbox Threads', ResultType: 'simple', BypassCache: true }],
        alice,
      );
      expect(humanRes.Success).toBe(true);
      expect(humanRes.Results).toHaveLength(2);

      // 2. Immediately afterward (inside 5s linger window), unbound Sage runs the exact same query as Alice!
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          await expect(
            rv.RunViews(
              [{ EntityName: 'MJ: Inbox Threads', ResultType: 'simple', BypassCache: true }],
              alice,
            ),
          ).rejects.toThrow(AgentInboxBindingError);
        },
      );
    });

    it('restricts partially bound agent (Pepper: M365 only) to bound rows in RunView and blocks explicit unbound AccountID filter', async () => {
      const rv = RunView.FromMetadataProvider(provider);

      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
        async () => {
          const threadsRes = await rv.RunView<{ ID: string; AccountID: string; Subject: string }>(
            { EntityName: 'MJ: Inbox Threads', ResultType: 'simple' },
            alice,
          );
          expect(threadsRes.Success).toBe(true);
          expect(threadsRes.Results.map((r) => r.ID)).toEqual([THR_OUTLOOK_ID]);
          const threadCall = provider.InternalRunViewCalls.find((c) => c.EntityName === 'MJ: Inbox Threads');
          expect(threadCall?.Predicates.some((p) => p.includes(ACCT_OUTLOOK_ID))).toBe(true);

          const msgsRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Messages', ResultType: 'simple' },
            alice,
          );
          expect(msgsRes.Success).toBe(true);
          expect(msgsRes.Results.map((r) => r.ID)).toEqual([MSG_OUTLOOK_ID]);

          const linksRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Entity Links', ResultType: 'simple' },
            alice,
          );
          expect(linksRes.Success).toBe(true);
          expect(linksRes.Results.map((r) => r.ID)).toEqual([LINK_OUTLOOK_ID]);

          const acctsRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Accounts', ResultType: 'simple' },
            alice,
          );
          expect(acctsRes.Success).toBe(true);
          expect(acctsRes.Results.map((r) => r.ID)).toEqual([ACCT_OUTLOOK_ID]);

          // Explicit query targeting unbound Gmail AccountID -> HARD BLOCKED
          await expect(
            rv.RunView(
              {
                EntityName: 'MJ: Inbox Threads',
                ExtraFilter: `AccountID = '${ACCT_GMAIL_ID}'`,
                ResultType: 'simple',
              },
              alice,
            ),
          ).rejects.toThrow(AgentInboxBindingError);
        },
      );
    });

    it('allows fully bound agent (All-Bound) and human UI callers with zero false positives', async () => {
      const rv = RunView.FromMetadataProvider(provider);

      // Human UI call (no AgentExecutionContext) -> zero extra binding queries, sees all rows
      const humanThreads = await rv.RunView<{ ID: string }>(
        { EntityName: 'MJ: Inbox Threads', ResultType: 'simple' },
        alice,
      );
      expect(humanThreads.Success).toBe(true);
      expect(humanThreads.Results).toHaveLength(2);
      expect(
        provider.InternalRunViewCalls.some((c) => c.EntityName === 'MJ: User Connected Account Bindings'),
      ).toBe(false);

      // Fully bound agent -> sees all bound accounts' rows
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_ALL_BOUND_ID, AgentName: 'AllBound', ContextUser: alice },
        async () => {
          const boundThreads = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Threads', ResultType: 'simple' },
            alice,
          );
          expect(boundThreads.Success).toBe(true);
          expect(boundThreads.Results).toHaveLength(2);
        },
      );
    });
  });

  describe('Concurrency, Sub-Agent Isolation, Fail-Closed, and InboxService Interop', () => {
    it('maintains strict AsyncLocalStorage isolation under concurrent Promise.all (Pepper + Sage + Human)', async () => {
      const rv = RunView.FromMetadataProvider(provider);

      const [pepperOutcome, sageOutcome, humanOutcome] = await Promise.all([
        AgentExecutionContext.Instance.Run(
          { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
          async () => {
            await delay(15);
            const res = await rv.RunView<{ ID: string }>(
              { EntityName: 'MJ: Inbox Threads', ResultType: 'simple', BypassCache: true },
              alice,
            );
            return res.Results.map((r) => r.ID);
          },
        ),
        AgentExecutionContext.Instance.Run(
          { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
          async () => {
            await delay(5);
            try {
              await rv.RunView(
                { EntityName: 'MJ: Inbox Threads', ResultType: 'simple', BypassCache: true },
                alice,
              );
              return 'LEAKED';
            } catch (err) {
              return err instanceof AgentInboxBindingError ? err.ErrorCode : 'OTHER_ERROR';
            }
          },
        ),
        (async () => {
          await delay(10);
          const res = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Threads', ResultType: 'simple', BypassCache: true },
            alice,
          );
          return res.Results.map((r) => r.ID);
        })(),
      ]);

      expect(pepperOutcome).toEqual([THR_OUTLOOK_ID]);
      expect(sageOutcome).toBe('AGENT_NOT_BOUND');
      expect(humanOutcome).toEqual([THR_OUTLOOK_ID, THR_GMAIL_ID]);
    });

    it('enforces each sub-agent against its OWN AgentID (unbound child never inherits bound parent; unbound parent stays blocked after bound child)', async () => {
      const rv = RunView.FromMetadataProvider(provider);

      // 1. Bound Pepper -> Unbound Researcher -> Researcher BLOCKED, Pepper restored & ALLOWED
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
        async () => {
          await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_RESEARCHER_ID, AgentName: 'Researcher', ContextUser: alice },
            async () => {
              await expect(
                rv.RunView({ EntityName: 'MJ: Inbox Threads', ResultType: 'simple' }, alice),
              ).rejects.toThrow(AgentInboxBindingError);
            },
          );
          const afterChild = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Threads', ResultType: 'simple' },
            alice,
          );
          expect(afterChild.Results.map((r) => r.ID)).toEqual([THR_OUTLOOK_ID]);
        },
      );

      // 2. Unbound Sage -> Bound Pepper -> Pepper ALLOWED for M365, Sage remains BLOCKED afterward
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
            async () => {
              const childRes = await rv.RunView<{ ID: string }>(
                { EntityName: 'MJ: Inbox Threads', ResultType: 'simple' },
                alice,
              );
              expect(childRes.Results.map((r) => r.ID)).toEqual([THR_OUTLOOK_ID]);
            },
          );
          await expect(
            rv.RunView({ EntityName: 'MJ: Inbox Threads', ResultType: 'simple' }, alice),
          ).rejects.toThrow(AgentInboxBindingError);
        },
      );
    });

    it('fails closed when MJ: Inbox Accounts lookup fails or contextUser is missing inside AgentExecutionContext', async () => {
      const rv = RunView.FromMetadataProvider(provider);
      provider.FailAccountsQuery = true;

      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
        async () => {
          await expect(
            rv.RunView({ EntityName: 'MJ: Inbox Threads', ResultType: 'simple' }, alice),
          ).rejects.toThrow(AgentInboxBindingError);
        },
      );

      provider.FailAccountsQuery = false;
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: null },
        async () => {
          await expect(
            InboxAgentBindingPreRunViewHook({ EntityName: 'MJ: Inbox Threads' }, undefined, provider),
          ).rejects.toThrow(AgentInboxBindingError);
        },
      );
    });

    it('allows System user internal lookups even inside AgentExecutionContext', async () => {
      const rv = RunView.FromMetadataProvider(provider);
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          const sysRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Inbox Threads', ResultType: 'simple' },
            systemUser,
          );
          expect(sysRes.Success).toBe(true);
          expect(sysRes.Results).toHaveLength(2);
        },
      );
    });

    it('preserves rich #8305 BindingDenial when unbound Sage invokes InboxService.Search / GetThread inside AgentExecutionContext', async () => {
      const svc = new InboxService({ HmacSecret: TEST_SECRET });
      await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_SAGE_ID, AgentName: 'Sage', ContextUser: alice },
        async () => {
          const searchRes = await svc.Search(provider, alice, {
            Query: 'Board Deck',
            TrustedAgentID: AGENT_SAGE_ID,
          });
          expect(searchRes.ErrorCode).toBe('AGENT_NOT_BOUND');
          expect(searchRes.Threads).toHaveLength(0);
          expect(searchRes.BindingDenial?.PrimaryAccountTypeCode).toBe('microsoft365');

          const threadRes = await svc.GetThread(provider, alice, THR_OUTLOOK_ID, AGENT_SAGE_ID);
          expect(threadRes.ErrorCode).toBe('AGENT_NOT_BOUND');
          expect(threadRes.Thread).toBeNull();
          expect(threadRes.BindingDenial).toBeDefined();
        },
      );
    });

    it('does not mutate frozen cache result arrays in PostRunView when filtering rows for partially bound agent', async () => {
      const frozenRows = Object.freeze([
        Object.freeze({ ID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID }),
        Object.freeze({ ID: THR_GMAIL_ID, AccountID: ACCT_GMAIL_ID }),
      ]) as unknown as Array<Record<string, unknown>>;
      const frozenResult: RunViewResult = {
        Success: true,
        Results: frozenRows,
        RowCount: 2,
        TotalRowCount: 2,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      };

      const filtered = await AgentExecutionContext.Instance.Run(
        { AgentID: AGENT_PEPPER_ID, AgentName: 'Pepper', ContextUser: alice },
        () =>
          InboxAgentBindingPostRunViewHook(
            { EntityName: 'MJ: Inbox Threads' },
            frozenResult,
            alice,
            provider,
          ),
      );

      expect(filtered.Results).toHaveLength(1);
      expect((filtered.Results[0] as { ID: string }).ID).toBe(THR_OUTLOOK_ID);
      expect(frozenRows).toHaveLength(2);
    });
  });

  describe('Metadata audit — .user-connected-account-types.json', () => {
    it('omits IsEnabledForOrg and AllowMultiplePerUser on every record and ships complete Microsoft 365 Graph scopes', () => {
      const repoRoot = path.resolve(process.cwd(), '../../..');
      const filePath = path.join(
        repoRoot,
        'metadata/user-connected-account-types/.user-connected-account-types.json',
      );
      const records = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Array<{
        fields: Record<string, unknown> & {
          Code: string;
          OAuthConfigJSON?: {
            defaultScopes?: string;
            availableScopes?: Array<{ scope: string; label: string; description: string }>;
          };
        };
      }>;

      expect(records.length).toBeGreaterThanOrEqual(7);
      for (const rec of records) {
        expect('IsEnabledForOrg' in rec.fields).toBe(false);
        expect('AllowMultiplePerUser' in rec.fields).toBe(false);
      }

      const m365 = records.find((r) => r.fields.Code === 'microsoft365');
      expect(m365).toBeDefined();
      const defaultTokens = (m365?.fields.OAuthConfigJSON?.defaultScopes ?? '').split(/\s+/);
      expect(defaultTokens).toContain('User.ReadBasic.All');
      expect(defaultTokens).toContain('Files.Read.All');

      const available = m365?.fields.OAuthConfigJSON?.availableScopes ?? [];
      const byScope = new Map(available.map((s) => [s.scope, s]));
      expect(byScope.get('User.ReadBasic.All')?.label).toBe('Colleague Profiles & Photos');
      expect(byScope.get('Files.Read.All')?.label).toBe('OneDrive & SharePoint Files (Read)');
      expect(byScope.get('Mail.ReadWrite.Shared')?.label).toBe('Shared Mailboxes (Read & Organize)');
      expect(byScope.get('Mail.Send.Shared')?.label).toBe('Shared Mailboxes (Send)');
      expect(byScope.get('Chat.ReadWrite')?.label).toBe('Teams Chats & DMs (Full Read/Write)');
      expect(byScope.get('ChannelMessage.Send')?.label).toBe('Teams Channels (Post & Reply)');
      expect(byScope.get('ChatMessage.Send')?.label).toBe('Teams Chats & DMs (Send & React)');
    });
  });
});
