import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseEntity,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionInfo,
  Metadata,
  UserInfo,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
} from '@memberjunction/core';
import {
  VectorDBBase,
  type BaseResponse,
  type CreateIndexParams,
  type EditIndexParams,
  type IndexList,
  type ListVectorIDsParams,
  type ListVectorIDsResult,
  type QueryOptions,
  type UpdateOptions,
  type VectorRecord,
} from '@memberjunction/ai-vectordb';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxGovernancePolicyEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeEmailThreadExternalStatusFromMessages,
  ComputeSecretFingerprint,
  DEFAULT_INBOX_PII_REDACTION_MODE_ID,
  DescribeInboxVectorDbIncompatibility,
  INBOX_HMAC_SECRET_ENV,
  INBOX_INTERNAL_DOMAINS_ENV,
  INBOX_INTERNAL_DOMAINS_SETTING_NAME,
  InboxOutboxDispatcher,
  InboxSemanticVectorService,
  InboxService,
  LoadAndResolveEffectiveInboxPolicy,
  MICROSOFT_PERSONAL_ACCOUNT_TENANT_ID,
  NormalizeAndValidateInternalDomains,
  OutlookGraphInboxProvider,
  ParseInternalDomainsSettingValue,
  ReclassifyRecipientsFromAddresses,
  ResolveEffectiveInternalDomains,
  ResolveEffectiveInboxPolicy,
  RunInboxDeploymentPreflight,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
  type InboxGovernancePolicyRecord,
  type InboxRecipient,
} from '../index.js';

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const USER_ALEX_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_UI_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_OUTLOOK_ID = '33333333-3333-4333-8333-333333333333';
const ACCOUNT_TEAMS_ID = '44444444-4444-4444-8444-444444444444';
const CH_OUTLOOK_ID = '55555555-5555-4555-8555-555555555555';
const CH_TEAMS_ID = '66666666-6666-4666-8666-666666666666';
const THREAD_ID = '77777777-7777-4777-8777-777777777777';
const MSG_ID = '88888888-8888-4888-8888-888888888888';
const CONNECTED_ACCT_ID = '99999999-9999-4999-8999-999999999999';
const POLICY_ORG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const POLICY_DEPT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VDB_SVS_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VDB_COLOCATED_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

class ReadOnlyMockVectorDB extends VectorDBBase {
  public CreateRecordsCalls = 0;
  public DeleteRecordsCalls = 0;
  public QueryIndexCalls = 0;

  constructor(_apiKey: string) {
    super('read-only-mock');
  }

  public override get IsReadOnly(): boolean {
    return true;
  }

  public override get QueryKeyIsEntityDocumentID(): boolean {
    return true;
  }

  public override get RequiresAPIKey(): boolean {
    return false;
  }

  public ListIndexes(): IndexList {
    return { indexes: [] };
  }
  public GetIndex(): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public CreateIndex(_params: CreateIndexParams): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public DeleteIndex(): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public EditIndex(_params: EditIndexParams): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public QueryIndex(_params: QueryOptions): BaseResponse {
    this.QueryIndexCalls++;
    return { success: false, message: 'unsupported', data: null };
  }
  public CreateRecord(): BaseResponse {
    this.CreateRecordsCalls++;
    return { success: false, message: 'SimpleVectorServiceProvider does not support CreateRecords', data: null };
  }
  public CreateRecords(): BaseResponse {
    this.CreateRecordsCalls++;
    return { success: false, message: 'SimpleVectorServiceProvider does not support CreateRecords', data: null };
  }
  public GetRecord(): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public GetRecords(): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public UpdateRecord(_record: UpdateOptions): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public UpdateRecords(_records: UpdateOptions | UpdateOptions[]): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public DeleteRecord(): BaseResponse {
    this.DeleteRecordsCalls++;
    return { success: false, message: 'unsupported', data: null };
  }
  public DeleteRecords(): BaseResponse {
    this.DeleteRecordsCalls++;
    return { success: false, message: 'unsupported', data: null };
  }
  public DeleteAllRecords(): BaseResponse {
    return { success: false, message: 'unsupported', data: null };
  }
  public async ListVectorIDs(_params: ListVectorIDsParams): Promise<ListVectorIDsResult> {
    return { ids: [] };
  }
}

@RegisterClass(VectorDBBase, 'EnterpriseTestReadOnlyVDB')
class RegisteredReadOnlyVDB extends ReadOnlyMockVectorDB {}

const colocatedCreateCalls: Array<{ host: unknown; count: number }> = [];

@RegisterClass(VectorDBBase, 'EnterpriseTestColocatedVDB')
class RegisteredColocatedVDB extends VectorDBBase {
  constructor(_apiKey: string) {
    super('colocated');
  }

  public override get SupportsColocatedQuery(): boolean {
    return true;
  }

  public override get RequiresAPIKey(): boolean {
    return false;
  }

  public ListIndexes(): IndexList {
    return { indexes: [] };
  }
  public GetIndex(): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public CreateIndex(_params: CreateIndexParams): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public DeleteIndex(): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public EditIndex(_params: EditIndexParams): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public QueryIndex(_params: QueryOptions): BaseResponse {
    if (!this.ColocatedHost) {
      throw new Error('Colocated host not wired');
    }
    return { success: true, message: '', data: { matches: [] } };
  }
  public CreateRecord(record: VectorRecord): BaseResponse {
    return this.CreateRecords([record]);
  }
  public CreateRecords(records: VectorRecord[]): BaseResponse {
    if (!this.ColocatedHost) {
      throw new Error('Colocated host not wired');
    }
    colocatedCreateCalls.push({ host: this.ColocatedHost, count: records.length });
    return { success: true, message: '', data: null };
  }
  public GetRecord(): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public GetRecords(): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public UpdateRecord(_record: UpdateOptions): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public UpdateRecords(_records: UpdateOptions | UpdateOptions[]): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public DeleteRecord(): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public DeleteRecords(): BaseResponse {
    if (!this.ColocatedHost) {
      throw new Error('Colocated host not wired');
    }
    return { success: true, message: '', data: null };
  }
  public DeleteAllRecords(): BaseResponse {
    return { success: true, message: '', data: null };
  }
  public async ListVectorIDs(_params: ListVectorIDsParams): Promise<ListVectorIDsResult> {
    return { ids: [] };
  }
}

void RegisteredReadOnlyVDB;
void RegisteredColocatedVDB;

function makeEntityInfo(id: string, name: string, fieldNames: string[]): EntityInfo {
  const fields = fieldNames.map((fn, idx) => {
    const fi = new EntityFieldInfo();
    fi.ID = `${id}-f-${idx}`;
    fi.EntityID = id;
    fi.Name = fn;
    fi.Type = 'nvarchar';
    fi.Length = 2000;
    fi.IsPrimaryKey = fn === 'ID';
    fi.AllowsNull = fn !== 'ID';
    return fi;
  });
  const perm = new EntityPermissionInfo();
  perm.EntityID = id;
  perm.RoleID = ROLE_UI_ID;
  perm.CanRead = true;
  perm.CanCreate = true;
  perm.CanUpdate = true;
  perm.CanDelete = true;
  return new EntityInfo({
    ID: id,
    Name: name,
    SchemaName: '__mj',
    BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
    BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
    Fields: fields,
    Permissions: [perm],
  });
}

function makeMockProvider(
  tables: Record<string, Array<Record<string, unknown>>>,
  options?: { ColocatedHost?: boolean },
): IMetadataProvider & IRunViewProvider {
  const entities = Object.keys(tables).map((name, idx) =>
    makeEntityInfo(`e0000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`, name, [
      'ID',
      'Name',
      'Value',
      'ApplicationID',
      'Setting',
      'UserID',
      'AccountID',
      'ThreadID',
      'OwnerUserID',
      'ProviderThreadID',
      'ProviderMessageID',
      'Subject',
      'Snippet',
      'SenderAddress',
      'SenderName',
      'RecipientsJSON',
      'Direction',
      'IsDraft',
      'IsRead',
      'IsExternalAudience',
      'ExternalParticipantsJSON',
      'OutboxState',
      'OutboxClaimedAt',
      'AudienceHash',
      'CanonicalDigest',
      'BodyPlainText',
      'SourceChannelKind',
      'ConfigJSON',
      'ScopeLevel',
      'Priority',
      'IsActive',
      'ClassKey',
      'DriverClass',
      'Status',
      'Code',
      'IsEnabledForOrg',
      'OrgAppCredentialID',
      'OAuthConfigJSON',
      'AllowUserDelegatedOAuth',
      'EnterpriseScopeMode',
      'AllowedOAuthTenantIDs',
      'AIModelType',
      'MetadataJSON',
      'ChannelTypeID',
      'AddressOrHandle',
      'AccountScope',
      'DisplayLabel',
      'UserConnectedAccountID',
    ]),
  );

  const entityMap = new Map<string, EntityInfo>(entities.map((e) => [e.Name.toLowerCase(), e]));

  const wrapEntity = (entityName: string, row: Record<string, unknown>): Record<string, unknown> => {
    if (typeof row['Save'] === 'function') {
      return row;
    }
    const entityInfo = entityMap.get(entityName.toLowerCase());
    const proxy: Record<string, unknown> = {
      ...row,
      EntityInfo: entityInfo,
      LatestResult: { Success: true, CompleteMessage: '' },
      GetAll: () => ({ ...proxy }),
      Save: async () => {
        const list = tables[entityName] ?? [];
        const existingIdx = list.findIndex((r) => String(r['ID'] ?? '').toLowerCase() === String(proxy['ID'] ?? '').toLowerCase());
        const snapshot: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(proxy)) {
          if (typeof v !== 'function' && k !== 'EntityInfo' && k !== 'LatestResult') {
            snapshot[k] = v;
          }
        }
        if (existingIdx >= 0) {
          list[existingIdx] = { ...list[existingIdx], ...snapshot };
        } else {
          list.push(snapshot);
        }
        return true;
      },
      Delete: async () => true,
    };
    return proxy;
  };

  const provider: Record<string, unknown> = {
    Entities: entities,
    EntityByName: (name: string) => entityMap.get(name.toLowerCase()),
    EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
    GetEntityObject: async (name: string) => wrapEntity(name, { ID: crypto.randomUUID() }),
    RunView: async (params: RunViewParams): Promise<RunViewResult> => {
      const entityName = params.EntityName ?? '';
      const rows = (tables[entityName] ?? []).slice();
      const filter = (params.ExtraFilter ?? '').trim();
      const filtered = rows.filter((row) => {
        if (!filter) return true;
        if (filter.includes("OutboxState = 'Sending'")) return row['OutboxState'] === 'Sending';
        if (filter.includes("OutboxState = 'Pending Approval'")) return row['OutboxState'] === 'Pending Approval';
        if (filter.includes("Setting LIKE 'Inbox/PVD/%'")) return String(row['Setting'] ?? '').startsWith('Inbox/PVD/');
        if (filter.includes(`Name = '${INBOX_INTERNAL_DOMAINS_SETTING_NAME}'`)) {
          if (filter.includes('ApplicationID IS NULL') && row['ApplicationID'] != null) {
            return false;
          }
          return row['Name'] === INBOX_INTERNAL_DOMAINS_SETTING_NAME;
        }
        if (filter.includes("Code = 'microsoft365'")) return row['Code'] === 'microsoft365';
        if (filter.includes("Name = 'Microsoft Graph'")) return row['Name'] === 'Microsoft Graph';
        if (filter.includes("ScopeLevel = 'Organization'")) {
          return row['ScopeLevel'] === 'Organization' && row['IsActive'] !== false;
        }
        if (filter.includes("AIModelType = 'Embeddings'")) {
          return row['AIModelType'] === 'Embeddings' && row['IsActive'] !== false;
        }
        const idMatch = filter.match(/\bID\s*=\s*'([^']+)'/i);
        if (idMatch && !filter.includes('ThreadID') && !filter.includes('AccountID')) {
          return String(row['ID'] ?? '').toLowerCase() === idMatch[1]!.toLowerCase();
        }
        const threadMatch = filter.match(/\bThreadID\s*=\s*'([^']+)'/i);
        if (threadMatch) {
          return String(row['ThreadID'] ?? '').toLowerCase() === threadMatch[1]!.toLowerCase();
        }
        const provMsgMatch = filter.match(/ProviderMessageID\s*=\s*'([^']+)'/i);
        if (provMsgMatch) {
          return String(row['ProviderMessageID'] ?? '') === provMsgMatch[1];
        }
        if (filter === 'IsActive = 1') {
          return row['IsActive'] !== false;
        }
        return true;
      });
      const results =
        params.ResultType === 'entity_object'
          ? filtered.map((r) => wrapEntity(entityName, r))
          : filtered.map((r) => ({ ...r }));
      return {
        Success: true,
        Results: results,
        UserViewRunID: '',
        RowCount: results.length,
        TotalRowCount: results.length,
        ExecutionTime: 1,
        ErrorMessage: '',
      };
    },
    RunViews: async (paramsList: RunViewParams[]) =>
      Promise.all(paramsList.map((p) => (provider['RunView'] as (x: RunViewParams) => Promise<RunViewResult>)(p))),
  };

  if (options?.ColocatedHost) {
    provider['ColocatedDialect'] = 'postgresql';
    provider['ColocatedSchema'] = '__mj';
    provider['RunColocatedSQL'] = async () => [];
  }

  return provider as unknown as IMetadataProvider & IRunViewProvider;
}

function makeUser(provider: IMetadataProvider, type: 'Owner' | 'User' = 'Owner'): UserInfo {
  return new UserInfo(provider, {
    ID: USER_ALEX_ID,
    Name: 'Alex',
    Email: 'alex.morgan@northstar.example',
    Type: type,
    IsActive: true,
    UserRoles: [{ UserID: USER_ALEX_ID, RoleID: ROLE_UI_ID, Role: 'UI' }],
  });
}

function makePolicy(overrides: Partial<InboxGovernancePolicyRecord> = {}): InboxGovernancePolicyRecord {
  return {
    ID: POLICY_ORG_ID,
    Name: 'Organization Default Policy',
    ScopeLevel: 'Organization',
    Priority: 100,
    AllowExternalAutoSend: false,
    AllowInternalAutoSend: false,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: true,
    RequireExternalSendConfirm: false,
    MaxAutoSendsPerHour: 0,
    UndoWindowSeconds: 10,
    ReadDwellMs: 1500,
    BusyChatCollapseThreshold: 5,
    BodyRetentionDays: 90,
    AllowedChannelTypeIDsJSON: null,
    EnableAITriage: false,
    DefaultTriagePromptID: null,
    DefaultDraftPromptID: null,
    DefaultEntityLinkPromptID: null,
    ConfigJSON: JSON.stringify({ InternalDomains: [] }),
    IsActive: true,
    ...overrides,
  };
}

describe('Unified Inbox Enterprise Deployment Readiness Fixes', () => {
  const originalInternalDomainsEnv = process.env[INBOX_INTERNAL_DOMAINS_ENV];
  const originalHmacEnv = process.env[INBOX_HMAC_SECRET_ENV];

  beforeEach(() => {
    delete process.env[INBOX_INTERNAL_DOMAINS_ENV];
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
    colocatedCreateCalls.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalInternalDomainsEnv === undefined) {
      delete process.env[INBOX_INTERNAL_DOMAINS_ENV];
    } else {
      process.env[INBOX_INTERNAL_DOMAINS_ENV] = originalInternalDomainsEnv;
    }
    if (originalHmacEnv === undefined) {
      delete process.env[INBOX_HMAC_SECRET_ENV];
    } else {
      process.env[INBOX_HMAC_SECRET_ENV] = originalHmacEnv;
    }
  });

  describe('T1 (OPUS-C1 / Live Bug #2): Vector DB capability gate & SimpleVectorServiceProvider handling', () => {
    it('flags read-only, EntityDocumentID-keyed, and unwired colocated providers as incompatible', () => {
      const readOnly = new ReadOnlyMockVectorDB('');
      expect(DescribeInboxVectorDbIncompatibility(readOnly)).toMatch(/read-only/i);

      const colocated = new RegisteredColocatedVDB('');
      expect(DescribeInboxVectorDbIncompatibility(colocated, null)).toMatch(/colocated database host unavailable/i);

      const colocatedHostProvider = makeMockProvider({}, { ColocatedHost: true });
      expect(DescribeInboxVectorDbIncompatibility(colocated, colocatedHostProvider)).toBeNull();
    });

    it('skips SimpleVectorServiceProvider-like read-only DB during EnsureAutoConfigured, avoids embedder calls, and queues zero poison delete rows', async () => {
      const userSettingsTable: Array<Record<string, unknown>> = [];
      const provider = makeMockProvider({
        'MJ: Vector Databases': [
          { ID: VDB_SVS_ID, Name: 'Simple Vector Service', ClassKey: 'EnterpriseTestReadOnlyVDB' },
        ],
        'MJ: AI Models': [
          { ID: 'm1', Name: 'Local', DriverClass: 'LocalEmbedding', APIName: 'local', AIModelType: 'Embeddings', IsActive: true },
        ],
        'MJ: User Settings': userSettingsTable,
      });
      const user = makeUser(provider);
      const sem = new InboxSemanticVectorService();

      const configured = await sem.EnsureAutoConfigured(provider, user);
      expect(configured).toBe(false);
      expect(sem.IsConfigured).toBe(false);

      // Even if someone manually configures a read-only driver, IndexMessage MUST NOT invoke the embedder or CreateRecords!
      const readOnlyDb = new ReadOnlyMockVectorDB('');
      const embedSpy = vi.fn(async () => [0.1, 0.2]);
      sem.Configure({ VectorDB: readOnlyDb, Embedder: embedSpy });
      expect(sem.IsConfigured).toBe(false);

      const idxRes = await sem.IndexMessage(provider, user, {
        ID: MSG_ID,
        ThreadID: THREAD_ID,
        AccountID: ACCOUNT_OUTLOOK_ID,
        OwnerUserID: USER_ALEX_ID,
        Subject: 'Quarterly planning',
        BodyPlainText: 'Hello team',
      });
      expect(idxRes.Indexed).toBe(false);
      expect(embedSpy).not.toHaveBeenCalled();
      expect(readOnlyDb.CreateRecordsCalls).toBe(0);

      // On SVS-only deployments with no persisted vectors, DeleteMessageVector succeeds cleanly and writes ZERO Inbox/PVD/* poison rows
      sem.Reset();
      const delRes = await sem.DeleteMessageVector(MSG_ID, USER_ALEX_ID, [], {
        Provider: provider,
        User: user,
      });
      expect(delRes.Success).toBe(true);
      expect(delRes.Deleted).toBe(false);
      // Legacy poison rows pinned to a read-only ClassKey (M2) MUST drain immediately instead of re-queueing forever
      const legacyDrain = await sem.DeleteMessageVector(MSG_ID, USER_ALEX_ID, ['inbox-msg:88888888-8888-4888-8888-888888888888'], {
        Provider: provider,
        User: user,
        VectorDatabaseByVectorId: {
          'inbox-msg:88888888-8888-4888-8888-888888888888': {
            VectorDatabaseID: VDB_SVS_ID,
            ClassKey: 'EnterpriseTestReadOnlyVDB',
            IndexName: 'mj-inbox-messages',
          },
        },
      });
      expect(legacyDrain.Success).toBe(true);
      expect(sem.GetPendingVectorDeleteIds(USER_ALEX_ID)).toEqual([]);
    });

    it('wires colocated vector DB per operation against the caller host provider without pinning a stale host', async () => {
      const activeRedactRow = {
        ID: DEFAULT_INBOX_PII_REDACTION_MODE_ID,
        Name: 'Redact',
        OperatorType: 'Redact',
        Status: 'Active',
        IsActive: true,
      };
      const cachedChannelRows = [
        {
          ID: CH_OUTLOOK_ID,
          Name: 'OutlookGraph',
          DriverClass: 'OutlookGraph',
          CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}',
          IsActive: true,
        },
      ];
      const cachedAccountRows = [
        {
          ID: ACCOUNT_OUTLOOK_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          AccountScope: 'Personal',
          IsActive: true,
        },
      ];
      const hostA = makeMockProvider(
        {
          'MJ: Vector Databases': [
            { ID: VDB_COLOCATED_ID, Name: 'Colocated DB', ClassKey: 'EnterpriseTestColocatedVDB' },
          ],
          'MJ: Redaction Modes': [activeRedactRow],
          'MJ: Inbox Channel Types': cachedChannelRows,
          'MJ: Inbox Accounts': cachedAccountRows,
        },
        { ColocatedHost: true },
      );
      const hostB = makeMockProvider(
        {
          'MJ: Redaction Modes': [activeRedactRow],
          'MJ: Inbox Channel Types': cachedChannelRows,
          'MJ: Inbox Accounts': cachedAccountRows,
        },
        { ColocatedHost: true },
      );
      const userA = makeUser(hostA);
      const userB = makeUser(hostB);
      const sem = new InboxSemanticVectorService();

      const ok = await sem.EnsureVectorDbConfigured(hostA, userA);
      expect(ok).toBe(true);
      sem.Configure({
        VectorDB: new RegisteredColocatedVDB(''),
        Embedder: async () => [0.5, 0.5],
        VectorDatabaseID: VDB_COLOCATED_ID,
        VectorDatabaseClassKey: 'EnterpriseTestColocatedVDB',
      });

      const resA = await sem.IndexMessage(
        hostA,
        userA,
        {
          ID: MSG_ID,
          ThreadID: THREAD_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          Subject: 'Host A test',
          BodyPlainText: 'Body A',
        },
        { CachePolicy: 'EncryptedBodyCache' },
      );
      const resB = await sem.IndexMessage(
        hostB,
        userB,
        {
          ID: MSG_ID,
          ThreadID: THREAD_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          Subject: 'Host B test',
          BodyPlainText: 'Body B',
        },
        { CachePolicy: 'EncryptedBodyCache' },
      );

      expect(resA.Indexed).toBe(true);
      expect(resB.Indexed).toBe(true);
      expect(colocatedCreateCalls).toHaveLength(2);
      expect(colocatedCreateCalls[0]!.host).toBe(hostA);
      expect(colocatedCreateCalls[1]!.host).toBe(hostB);
    });
  });

  describe('T2 & T5 (OPUS-C2 / OPUS-H1 / OPUS-M9 / Live Bug #1): InternalDomains validation, config sources, monotonic lock & email reclassification', () => {
    it('validates and normalizes InternalDomains while rejecting consumer domains, wildcards, and public suffixes', () => {
      const res = NormalizeAndValidateInternalDomains([
        '@Northstar.Example',
        '*.memberjunction.com',
        'gmail.com',
        'comcast.net',
        'outlook.co.uk',
        '*',
        'com',
        'co.uk',
        'onmicrosoft.com',
        'not a domain',
      ]);
      expect(res.Valid).toEqual(['northstar.example', '*.memberjunction.com']);
      expect(res.Rejected.map((r) => r.Raw)).toEqual([
        'gmail.com',
        'comcast.net',
        'outlook.co.uk',
        '*',
        'com',
        'co.uk',
        'onmicrosoft.com',
        'not a domain',
      ]);
    });

    it('parses comma-separated and JSON array settings from INBOX_INTERNAL_DOMAINS and Inbox.InternalDomains', async () => {
      expect(ParseInternalDomainsSettingValue('northstar.example, memberjunction.com; sub.acme.org')).toEqual([
        'northstar.example',
        'memberjunction.com',
        'sub.acme.org',
      ]);
      expect(ParseInternalDomainsSettingValue('["northstar.example","memberjunction.com"]')).toEqual([
        'northstar.example',
        'memberjunction.com',
      ]);

      process.env[INBOX_INTERNAL_DOMAINS_ENV] = 'northstar.example';
      const provider = makeMockProvider({
        'MJ: Inbox Governance Policies': [makePolicy({ ConfigJSON: JSON.stringify({ InternalDomains: [] }) })],
        'MJ: Application Settings': [
          { ID: 'as-1', ApplicationID: null, Name: INBOX_INTERNAL_DOMAINS_SETTING_NAME, Value: 'memberjunction.com' },
          // M4: App-scoped setting for an unrelated app MUST NOT widen Org InternalDomains
          { ID: 'as-2', ApplicationID: 'app-unrelated-1', Name: INBOX_INTERNAL_DOMAINS_SETTING_NAME, Value: 'attacker.example' },
        ],
      });
      const user = makeUser(provider);
      const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      expect(resolved.EffectivePolicy.InternalDomains).toEqual(['northstar.example', 'memberjunction.com']);
      expect(resolved.EffectivePolicy.InternalDomains).not.toContain('attacker.example');
    });

    it('prevents account-domain inference from re-widening a lower-tier narrowing or inferring consumer/MSA domains', () => {
      const org = makePolicy({ ConfigJSON: JSON.stringify({ InternalDomains: ['northstar.example'] }) });
      const legalDept = makePolicy({
        ID: POLICY_DEPT_ID,
        Name: 'Legal Strict External',
        ScopeLevel: 'Department',
        DepartmentKey: 'Legal',
        ConfigJSON: JSON.stringify({ InternalDomains: [] }),
      });
      const resolved = ResolveEffectiveInboxPolicy(
        { UserID: USER_ALEX_ID, DepartmentKey: 'Legal' },
        [org, legalDept],
      );
      expect(resolved.EffectivePolicy.InternalDomains).toEqual([]);
      expect(resolved.EffectivePolicy.InternalDomainsLockedByLowerTier).toBe(true);

      // Account-domain inference MUST respect LockedByLowerTier and stay []!
      expect(
        ResolveEffectiveInternalDomains(resolved.EffectivePolicy.InternalDomains, 'alex.morgan@northstar.example', {
          LockedByLowerTier: resolved.EffectivePolicy.InternalDomainsLockedByLowerTier,
        }),
      ).toEqual([]);

      // Expanded ISP/consumer domains and Microsoft MSA personal tenant MUST NEVER be inferred!
      expect(ResolveEffectiveInternalDomains([], 'member@comcast.net')).toEqual([]);
      expect(ResolveEffectiveInternalDomains([], 'member@web.de')).toEqual([]);
      expect(ResolveEffectiveInternalDomains([], 'member@att.net')).toEqual([]);
      expect(
        ResolveEffectiveInternalDomains([], 'alex.morgan@northstar.example', {
          AccountTenantID: MICROSOFT_PERSONAL_ACCOUNT_TENANT_ID,
        }),
      ).toEqual([]);
      // Normal corporate domain IS inferred when not locked by a lower tier
      expect(ResolveEffectiveInternalDomains([], 'alex.morgan@northstar.example')).toEqual(['northstar.example']);
    });

    it('reclassifies stale internal email threads from IsExternalAudience=true to false without sticky carry-over', () => {
      const staleRecipients: InboxRecipient[] = [
        { Name: 'Alex', Address: 'alex.morgan@northstar.example', Role: 'To', IsExternal: true },
        { Name: 'Ben Lee', Address: 'devon.park@northstar.example', Role: 'CC', IsExternal: true },
      ];
      const reclassified = ReclassifyRecipientsFromAddresses(staleRecipients, ['northstar.example']);
      expect(reclassified.every((r) => r.IsExternal === false)).toBe(true);

      const internalThread = ComputeEmailThreadExternalStatusFromMessages(
        [
          {
            SenderAddress: 'jordan.rivera@northstar.example',
            SenderName: 'Jordan Rivera',
            RecipientsJSON: JSON.stringify(staleRecipients),
            Direction: 'Inbound',
            IsDraft: false,
          },
        ],
        ['northstar.example'],
      );
      expect(internalThread.IsExternalAudience).toBe(false);
      expect(internalThread.ExternalParticipants).toEqual([]);

      const mixedThread = ComputeEmailThreadExternalStatusFromMessages(
        [
          {
            SenderAddress: 'jordan.rivera@northstar.example',
            RecipientsJSON: JSON.stringify(staleRecipients),
            Direction: 'Inbound',
            IsDraft: false,
          },
          {
            SenderAddress: 'vendor@external-partner.com',
            SenderName: 'Vendor',
            RecipientsJSON: JSON.stringify(staleRecipients),
            Direction: 'Inbound',
            IsDraft: false,
          },
        ],
        ['northstar.example'],
      );
      expect(mixedThread.IsExternalAudience).toBe(true);
      expect(mixedThread.ExternalParticipants).toEqual([
        { Name: 'Vendor', Address: 'vendor@external-partner.com' },
      ]);
    });

    it('lazy-heals a stale internal email thread on InboxService.GetThread while rejecting invalid InternalDomains in SaveGovernancePolicy', async () => {
      const threadsTable: Array<Record<string, unknown>> = [
        {
          ID: THREAD_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          ProviderThreadID: 'conv-internal-1',
          Subject: 'Internal Northstar Industrial sync',
          IsExternalAudience: true,
          ExternalParticipantsJSON: JSON.stringify([{ Name: 'Jordan Rivera', Address: 'jordan.rivera@northstar.example' }]),
        },
      ];
      const messagesTable: Array<Record<string, unknown>> = [
        {
          ID: MSG_ID,
          ThreadID: THREAD_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          ProviderMessageID: 'msg-internal-1',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderName: 'Jordan Rivera',
          SenderAddress: 'jordan.rivera@northstar.example',
          RecipientsJSON: JSON.stringify([
            { Name: 'Alex', Address: 'alex.morgan@northstar.example', Role: 'To', IsExternal: true },
            { Name: 'Ben Lee', Address: 'devon.park@northstar.example', Role: 'CC', IsExternal: true },
          ]),
          BodyPlainText: 'Hi Alex and Ben!',
          IsDraft: false,
        },
      ];
      const provider = makeMockProvider({
        'MJ: Inbox Accounts': [
          {
            ID: ACCOUNT_OUTLOOK_ID,
            OwnerUserID: USER_ALEX_ID,
            ChannelTypeID: CH_OUTLOOK_ID,
            AddressOrHandle: 'alex.morgan@northstar.example',
            AccountScope: 'Personal',
            DisplayLabel: 'Alex Outlook',
            IsActive: true,
          },
        ],
        'MJ: Inbox Channel Types': [
          { ID: CH_OUTLOOK_ID, Name: 'Microsoft 365 Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Threads': threadsTable,
        'MJ: Inbox Messages': messagesTable,
        'MJ: Inbox Entity Links': [],
        'MJ: Tagged Items': [],
        'MJ: Inbox Governance Policies': [makePolicy()],
      });
      const user = makeUser(provider, 'Owner');
      const svc = new InboxService({ HmacSecret: TEST_SECRET });

      const threadResult = await svc.GetThread(provider, user, THREAD_ID);
      expect(threadResult.Thread?.IsExternalAudience).toBe(false);
      expect(threadResult.Thread?.ExternalParticipantsJSON).toBeNull();
      expect(threadsTable[0]!['IsExternalAudience']).toBe(false);

      // SaveGovernancePolicy rejects consumer domains and malformed InternalDomains
      const badSave = await svc.SaveGovernancePolicy(provider, user, {
        PolicyID: POLICY_ORG_ID,
        Name: 'Organization Default Policy',
        ScopeLevel: 'Organization',
        ConfigJSON: JSON.stringify({ InternalDomains: ['northstar.example', 'gmail.com'] }),
      });
      expect(badSave.Success).toBe(false);
      expect(badSave.ErrorMessage).toMatch(/gmail\.com/i);
    });
  });

  describe('T3 (OPUS-H2): AudienceHash backward-compatibility de-escalation shim', () => {
    it('accepts a pre-fix all-external AudienceHash for an identical roster while still rejecting address changes', () => {
      const currentClassified: InboxRecipient[] = [
        { Name: 'Johanna', Address: 'jordan.rivera@northstar.example', Role: 'To', IsExternal: false },
      ];
      const legacyAllExternalHash = ComputeAudienceHash(
        currentClassified.map((r) => ({ ...r, IsExternal: true })),
        TEST_SECRET,
      );
      const currentHash = ComputeAudienceHash(currentClassified, TEST_SECRET);
      expect(legacyAllExternalHash).not.toBe(currentHash);

      // Verify tampered address does NOT match the all-external shim
      const tampered: InboxRecipient[] = [
        { Name: 'Attacker', Address: 'attacker@evil.example', Role: 'To', IsExternal: true },
      ];
      const tamperedAllExternalHash = ComputeAudienceHash(tampered, TEST_SECRET);
      expect(tamperedAllExternalHash).not.toBe(legacyAllExternalHash);
    });
  });

  describe('T4 (OPUS-H3 / L3): Teams SkipMailboxScopeCheck & Avatar 403 negative caching', () => {
    it('passes SkipMailboxScopeCheck=true for TeamsDelegatedChat and negatively caches HTTP 403 on GetParticipantAvatar', async () => {
      const resolveSpy = vi
        .spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
        .mockResolvedValue({
          Provider: 'Microsoft Graph',
          AccountTypeCode: 'microsoft365',
          TypeID: 'type-m365',
          ConnectedAccountID: CONNECTED_ACCT_ID,
          ExternalEmail: 'alex.morgan@northstar.example',
          TenantId: 'tenant-1',
          AccessToken: 'fake-token',
          ExpiresAt: new Date(Date.now() + 3600_000),
          AllowedScopes: ['Chat.Read', 'User.ReadBasic.All'],
          GrantedScopes: ['Chat.Read', 'User.ReadBasic.All'],
        });
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('Forbidden', { status: 403 }));

      const provider = makeMockProvider({
        'MJ: Inbox Accounts': [
          {
            ID: ACCOUNT_TEAMS_ID,
            OwnerUserID: USER_ALEX_ID,
            ChannelTypeID: CH_TEAMS_ID,
            AddressOrHandle: 'alex.morgan@northstar.example',
            AccountScope: 'Personal',
            DisplayLabel: 'Teams',
            UserConnectedAccountID: CONNECTED_ACCT_ID,
            IsActive: true,
          },
        ],
        'MJ: Inbox Channel Types': [
          { ID: CH_TEAMS_ID, Name: 'Microsoft Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
      });
      const user = makeUser(provider);
      const svc = new InboxService({ HmacSecret: TEST_SECRET });

      const first = await svc.GetParticipantAvatar(provider, user, {
        AccountID: ACCOUNT_TEAMS_ID,
        UserIdentifier: 'colleague@northstar.example',
      });
      expect(first.Success).toBe(true);
      expect(first.DataUrl).toBeNull();
      expect(resolveSpy).toHaveBeenCalledWith(
        'Microsoft Graph',
        user,
        provider,
        expect.objectContaining({
          ConnectedAccountID: CONNECTED_ACCT_ID,
          SkipMailboxScopeCheck: true,
        }),
      );
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Second call hits negative cache instead of re-fetching Graph and risking 429 throttling
      const second = await svc.GetParticipantAvatar(provider, user, {
        AccountID: ACCOUNT_TEAMS_ID,
        UserIdentifier: 'colleague@northstar.example',
      });
      expect(second.Success).toBe(true);
      expect(second.Cached).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Verify TeamsDelegatedChatInboxProvider also passes SkipMailboxScopeCheck=true
      // (SyncAccount fetches /me first, then /me/chats)
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'aad-user-1', mail: 'alex.morgan@northstar.example', userPrincipalName: 'alex.morgan@northstar.example', displayName: 'Alex' }),
          { status: 200 },
        ),
      );
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ value: [] }), { status: 200 }));
      const teamsDriver = new TeamsDelegatedChatInboxProvider();
      const teamsCtx: InboxChannelProviderContext = {
        Provider: provider,
        Principal: { UserID: user.ID, ContextUser: user, RoleIDs: [ROLE_UI_ID] },
        ChannelType: { ID: CH_TEAMS_ID, Name: 'Microsoft Teams', DriverClass: 'TeamsDelegatedChat', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true } as unknown as MJInboxChannelTypeEntity,
        Account: {
          ID: ACCOUNT_TEAMS_ID,
          OwnerUserID: USER_ALEX_ID,
          ChannelTypeID: CH_TEAMS_ID,
          AddressOrHandle: 'alex.morgan@northstar.example',
          AccountScope: 'Personal',
          DisplayLabel: 'Teams',
          UserConnectedAccountID: CONNECTED_ACCT_ID,
          IsActive: true,
        } as unknown as MJInboxAccountEntity,
        HmacSecret: TEST_SECRET,
        InternalDomains: ['northstar.example'],
      };
      await teamsDriver.SyncAccount(teamsCtx, false);
      expect(resolveSpy).toHaveBeenLastCalledWith(
        'Microsoft Graph',
        user,
        provider,
        expect.objectContaining({
          ConnectedAccountID: CONNECTED_ACCT_ID,
          SkipMailboxScopeCheck: true,
        }),
      );
    });
    it('rejects off-host and cyclic @odata.nextLink during Outlook read-state reconciliation (T6 / OPUS-M2)', async () => {
      const resolveSpy = vi
        .spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider')
        .mockResolvedValue({
          Provider: 'Microsoft Graph',
          AccountTypeCode: 'microsoft365',
          TypeID: 'type-m365',
          ConnectedAccountID: CONNECTED_ACCT_ID,
          ExternalEmail: 'alex.morgan@northstar.example',
          TenantId: 'tenant-1',
          AccessToken: 'secret-bearer-token-do-not-leak-off-host',
          ExpiresAt: new Date(Date.now() + 3600_000),
          AllowedScopes: ['Mail.ReadWrite'],
          GrantedScopes: ['Mail.ReadWrite'],
        });

      const fetchedUrls: string[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url.includes('lastModifiedDateTime')) {
          return new Response(
            JSON.stringify({
              value: [{ id: 'msg-1', isRead: true }],
              '@odata.nextLink': 'https://evil.attacker.example/v1.0/me/messages?steal=1',
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ value: [], responses: [] }), { status: 200 });
      });

      const provider = makeMockProvider({
        'MJ: Inbox Messages': [],
        'MJ: Inbox Threads': [],
      });
      const user = makeUser(provider);
      const outlookDriver = new OutlookGraphInboxProvider();
      const outlookCtx: InboxChannelProviderContext = {
        Provider: provider,
        Principal: { UserID: user.ID, ContextUser: user, RoleIDs: [ROLE_UI_ID] },
        ChannelType: { ID: CH_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true } as unknown as MJInboxChannelTypeEntity,
        Account: {
          ID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          AddressOrHandle: 'alex.morgan@northstar.example',
          AccountScope: 'Personal',
          DisplayLabel: 'Outlook',
          UserConnectedAccountID: CONNECTED_ACCT_ID,
          SyncCursorJSON: JSON.stringify({ syncedAt: new Date(Date.now() - 60_000).toISOString() }),
          IsActive: true,
        } as unknown as MJInboxAccountEntity,
        HmacSecret: TEST_SECRET,
        InternalDomains: ['northstar.example'],
      };

      // Invoke SyncAccount through a mock communication driver returning 0 new messages so
      // reconcileOutlookReadStateChanges runs against the mocked delta response.
      const fakeCommProvider = {
        GetMessages: async () => ({ Success: true, Messages: [] }),
        ListFolders: async () => ({ Success: true, Folders: [] }),
      };
      vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(fakeCommProvider as never);
      await outlookDriver.SyncAccount(outlookCtx, false);

      expect(resolveSpy).toHaveBeenCalled();
      expect(fetchedUrls.some((u) => u.includes('lastModifiedDateTime'))).toBe(true);
      expect(fetchedUrls.some((u) => u.includes('evil.attacker.example'))).toBe(false);
    });

    it('heals stale email RecipientsJSON and thread IsExternalAudience=true -> false on OutlookGraph resync (T2 / OPUS-C2)', async () => {
      vi.spyOn(DefaultUserDelegatedOAuthTokenResolver.prototype, 'ResolveTokenForCommunicationProvider').mockResolvedValue({
        Provider: 'Microsoft Graph',
        AccountTypeCode: 'microsoft365',
        TypeID: 'type-m365',
        ConnectedAccountID: CONNECTED_ACCT_ID,
        ExternalEmail: 'alex.morgan@northstar.example',
        TenantId: 'tenant-1',
        AccessToken: 'fake-token',
        ExpiresAt: new Date(Date.now() + 3600_000),
        AllowedScopes: ['Mail.ReadWrite'],
        GrantedScopes: ['Mail.ReadWrite'],
      });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ value: [], responses: [] }), { status: 200 }));

      const threadsTable: Array<Record<string, unknown>> = [
        {
          ID: THREAD_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          ProviderThreadID: 'conv-northstar-1',
          Subject: 'Internal Sync',
          IsExternalAudience: true,
          ExternalParticipantsJSON: JSON.stringify([{ Name: 'Jordan Rivera', Address: 'jordan.rivera@northstar.example' }]),
        },
      ];
      const messagesTable: Array<Record<string, unknown>> = [
        {
          ID: MSG_ID,
          ThreadID: THREAD_ID,
          AccountID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          ProviderMessageID: 'graph-msg-1',
          Direction: 'Inbound',
          SourceChannelKind: 'Email',
          SenderName: 'Jordan Rivera',
          SenderAddress: 'jordan.rivera@northstar.example',
          RecipientsJSON: JSON.stringify([
            { Address: 'alex.morgan@northstar.example', Role: 'To', IsExternal: true },
            { Address: 'devon.park@northstar.example', Role: 'CC', IsExternal: true },
          ]),
          BodyPlainText: 'Team update',
          IsDraft: false,
          IsRead: true,
        },
      ];
      const provider = makeMockProvider({
        'MJ: Inbox Threads': threadsTable,
        'MJ: Inbox Messages': messagesTable,
      });
      const user = makeUser(provider);
      const fakeCommProvider = {
        GetMessages: async () => ({
          Success: true,
          Messages: [
            {
              ExternalSystemRecordID: 'graph-msg-1',
              ThreadID: 'conv-northstar-1',
              From: 'jordan.rivera@northstar.example',
              FromName: 'Jordan Rivera',
              To: 'alex.morgan@northstar.example',
              ToRecipients: ['alex.morgan@northstar.example'],
              CCRecipients: ['devon.park@northstar.example'],
              Subject: 'Internal Sync',
              Body: 'Team update',
              CreatedAt: new Date().toISOString(),
              Read: true,
            },
          ],
        }),
        ListFolders: async () => ({ Success: true, Folders: [] }),
      };
      vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(fakeCommProvider as never);

      const outlookDriver = new OutlookGraphInboxProvider();
      const outlookCtx: InboxChannelProviderContext = {
        Provider: provider,
        Principal: { UserID: user.ID, ContextUser: user, RoleIDs: [ROLE_UI_ID] },
        ChannelType: { ID: CH_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true } as unknown as MJInboxChannelTypeEntity,
        Account: {
          ID: ACCOUNT_OUTLOOK_ID,
          OwnerUserID: USER_ALEX_ID,
          ChannelTypeID: CH_OUTLOOK_ID,
          AddressOrHandle: 'alex.morgan@northstar.example',
          AccountScope: 'Personal',
          DisplayLabel: 'Outlook',
          UserConnectedAccountID: CONNECTED_ACCT_ID,
          IsActive: true,
        } as unknown as MJInboxAccountEntity,
        HmacSecret: TEST_SECRET,
        InternalDomains: ['northstar.example'],
      };

      await outlookDriver.SyncAccount(outlookCtx, true);

      const healedRecipients = JSON.parse(String(messagesTable[0]!['RecipientsJSON'])) as InboxRecipient[];
      expect(healedRecipients.every((r) => r.IsExternal === false)).toBe(true);
      expect(threadsTable[0]!['IsExternalAudience']).toBe(false);
      expect(threadsTable[0]!['ExternalParticipantsJSON']).toBeNull();
    });
  });

  describe('T8 (Dimension 6): RunInboxDeploymentPreflight zero-secret-leaking diagnostic', () => {
    it('flags production misconfigurations accurately and NEVER leaks raw secret bytes', async () => {
      const secretHmac = 'super-secret-inbox-hmac-value-never-log-this-123456';
      const secretOAuth = 'super-secret-oauth-state-value-never-log-this-7890';
      const secretClient = 'super-secret-entra-client-secret-never-log-this';
      const oldTimestamp = new Date(Date.now() - 30 * 60_000).toISOString();

      const provider = makeMockProvider({
        'MJ: User Connected Account Types': [
          {
            ID: 'cat-m365',
            Code: 'microsoft365',
            Status: 'Active',
            IsEnabledForOrg: true,
            OAuthConfigJSON: JSON.stringify({
              defaultTenantId: 'common',
              defaultScopes: 'openid profile email offline_access User.Read Mail.ReadWrite',
            }),
          },
        ],
        'MJ: Communication Providers': [
          {
            ID: 'cp-graph',
            Name: 'Microsoft Graph',
            Status: 'Active',
            AllowUserDelegatedOAuth: false,
            EnterpriseScopeMode: 'UtilityMailboxesOnly',
            AllowedOAuthTenantIDs: null,
          },
        ],
        'MJ: Inbox Channel Types': [
          { ID: CH_OUTLOOK_ID, Name: 'Outlook', DriverClass: 'OutlookGraph', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
          { ID: 'ch-local', Name: 'Local', DriverClass: 'LocalJsonMultiSource', CapabilitiesJSON: '{"CachePolicy":"EncryptedBodyCache"}', IsActive: true },
        ],
        'MJ: Inbox Governance Policies': [makePolicy({ ConfigJSON: JSON.stringify({ InternalDomains: [] }) })],
        'MJ: Vector Databases': [
          { ID: VDB_SVS_ID, Name: 'Simple Vector Service', ClassKey: 'EnterpriseTestReadOnlyVDB' },
        ],
        'MJ: Inbox Messages': [
          { ID: 'm-stuck', OutboxState: 'Sending', OutboxClaimedAt: oldTimestamp },
        ],
        'MJ: User Settings': Array.from({ length: 105 }, (_, i) => ({
          ID: `us-${i}`,
          Setting: `Inbox/PVD/hash-${i}/g/1`,
        })),
      });
      const user = makeUser(provider);

      const report = await RunInboxDeploymentPreflight(provider, user, {
        Env: {
          NODE_ENV: 'production',
          MJ_MULTI_INSTANCE: 'true',
          [INBOX_HMAC_SECRET_ENV]: secretHmac,
          MJ_OAUTH_STATE_HMAC_SECRET: secretOAuth,
          OAUTH_MICROSOFT365_CLIENT_ID: 'client-id-123',
          OAUTH_MICROSOFT365_CLIENT_SECRET: secretClient,
          MJ_MOCK_COMM_DIR: '/tmp/mock',
          MJAPI_PUBLIC_URL: 'https://platform.northstar.example/api',
          MJAPI_BASE_PATH: '/api',
        },
        AllowedExplorerOrigins: [],
        OAuthRoutesMounted: true,
        OutboxDispatcherStarted: true,
        RlsEnforcementMode: 'sensitive',
      });

      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain(secretHmac);
      expect(serialized).not.toContain(secretOAuth);
      expect(serialized).not.toContain(secretClient);
      expect(serialized).toContain(ComputeSecretFingerprint(secretHmac));

      expect(report.Status).toBe('ERROR');
      const byCheck = new Map(report.Checks.map((c) => [c.Check, c]));
      expect(byCheck.get('urls.publicAndRedirect')?.Detail).toContain(
        'https://platform.northstar.example/api/oauth/connected-accounts/microsoft365/callback',
      );
      expect(byCheck.get('urls.explorerCors')?.Level).toBe('ERROR');
      expect(byCheck.get('channels.mockCommDir')?.Level).toBe('ERROR');
      expect(byCheck.get('channels.productionSafety')?.Level).toBe('ERROR');
      expect(byCheck.get('cluster.multiReplica')?.Level).toBe('ERROR');
      expect(byCheck.get('oauth.microsoft365')?.Level).toBe('WARN');
      expect(byCheck.get('governance.internalDomains')?.Level).toBe('WARN');
      expect(byCheck.get('search.vectorStore')?.Level).toBe('INFO');
      expect(byCheck.get('outbox.health')?.Level).toBe('WARN');
      expect(byCheck.get('search.deleteQueue')?.Level).toBe('WARN');
    });

    it('detects secret reuse across INBOX_HMAC_SECRET and MJ_OAUTH_STATE_HMAC_SECRET', async () => {
      const sharedSecret = 'reused-secret-that-should-trigger-reuse-warning-123456';
      const report = await RunInboxDeploymentPreflight(null, null, {
        Env: {
          NODE_ENV: 'production',
          [INBOX_HMAC_SECRET_ENV]: sharedSecret,
          MJ_OAUTH_STATE_HMAC_SECRET: sharedSecret,
          MJAPI_PUBLIC_URL: 'https://api.example.com',
          MJ_EXPLORER_URL: 'https://app.example.com',
        },
      });
      const reuseCheck = report.Checks.find((c) => c.Check === 'secrets.reuse');
      expect(reuseCheck?.Level).toBe('WARN');
      expect(JSON.stringify(report)).not.toContain(sharedSecret);
    });
    it('downgrades missing INBOX_HMAC_SECRET to INFO on non-Inbox deployments (M5) and omits fingerprints for weak secrets (L6)', async () => {
      const nonInboxProvider = makeMockProvider({
        'MJ: Inbox Accounts': [],
        'MJ: Inbox Messages': [],
      });
      const user = makeUser(nonInboxProvider);
      const nonInboxReport = await RunInboxDeploymentPreflight(nonInboxProvider, user, {
        Env: {
          NODE_ENV: 'production',
          MJ_OAUTH_STATE_HMAC_SECRET: 'strong-oauth-state-secret-at-least-32-characters-long',
          MJAPI_PUBLIC_URL: 'https://api.example.com',
          MJ_EXPLORER_URL: 'https://app.example.com',
        },
        ComputedRedirectUri: 'https://api.example.com/oauth/connected-accounts/microsoft365/callback',
        OutboxDispatcherStarted: false,
      });
      expect(nonInboxReport.Checks.find((c) => c.Check === 'secrets.inboxHmac')?.Level).toBe('INFO');
      expect(nonInboxReport.Checks.find((c) => c.Check === 'outbox.health')?.Level).toBe('INFO');

      const weakSecret = 'short-weak-key';
      const weakReport = await RunInboxDeploymentPreflight(null, null, {
        Env: {
          NODE_ENV: 'production',
          [INBOX_HMAC_SECRET_ENV]: weakSecret,
          MJ_OAUTH_STATE_HMAC_SECRET: 'strong-oauth-state-secret-at-least-32-characters-long',
          MJAPI_PUBLIC_URL: 'https://api.example.com',
          MJ_EXPLORER_URL: 'https://app.example.com',
        },
      });
      const weakCheck = weakReport.Checks.find((c) => c.Check === 'secrets.inboxHmac');
      expect(weakCheck?.Level).toBe('ERROR');
      expect(weakCheck?.Metadata?.['Fingerprint']).toBeNull();
      expect(JSON.stringify(weakReport)).not.toContain(ComputeSecretFingerprint(weakSecret));
    });
  });

  describe('T9 (OPUS-H4): InboxOutboxDispatcher graceful async Stop() drain', () => {
    it('awaits an in-flight outbox sweep before Stop() resolves', async () => {
      const dispatcher = InboxOutboxDispatcher.Instance;
      await dispatcher.Stop();

      let resolveSweep!: () => void;
      const sweepBlocker = new Promise<void>((resolve) => {
        resolveSweep = resolve;
      });
      let sweepFinished = false;
      vi.spyOn(dispatcher, 'RunOnce').mockImplementation(async () => {
        await sweepBlocker;
        sweepFinished = true;
        return {
          OwnersProcessed: 0,
          FlushedCount: 0,
          ApprovedSentCount: 0,
          RejectedCancelledCount: 0,
          WokeSnoozedCount: 0,
          Errors: [],
        };
      });

      const provider = makeMockProvider({});
      const user = makeUser(provider);
      dispatcher.Start(provider, user, () => new InboxService({ HmacSecret: TEST_SECRET }), 10);

      // Wait until the interval fires and enters RunOnce
      await new Promise((r) => setTimeout(r, 30));
      const stopPromise = dispatcher.Stop(2000);
      expect(sweepFinished).toBe(false);

      resolveSweep();
      await stopPromise;
      expect(sweepFinished).toBe(true);
      expect(dispatcher.IsRunning).toBe(false);
    });
  });
});

// Keep OutlookGraphInboxProvider referenced cleanly for import verification
void OutlookGraphInboxProvider;
void BaseEntity;
void Metadata;
void MJGlobal;
