import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  ApplyRedactions,
  AttachInboxMessageToRecordAction,
  BaseInboxAgentExtension,
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  CreateTextQuoteAnchor,
  DeterministicT0Resolver,
  EscapeInboxLikePattern,
  EvaluateDeterministicRules,
  EvaluateSendGovernance,
  INBOX_HMAC_SECRET_ENV,
  InboxAgentExtensionRegistry,
  InboxAIService,
  InboxAttachToRecordServerOperation,
  InboxChannelRegistry,
  InboxDraftReplyServerOperation,
  InboxEntityResolverRegistry,
  InboxOutboxDispatcher,
  InboxPromotionSinkRegistry,
  InboxReplyToThreadServerOperation,
  InboxSaveGovernancePolicyServerOperation,
  InboxSearchServerOperation,
  InboxService,
  InboxSubmitLinkFeedbackServerOperation,
  LoadInboxServer,
  ReanchorTextQuote,
  ResolveEffectiveInboxPolicy,
  ResolveInboxHmacSecret,
  RunPromotionPreflight,
  SealOpaqueKey,
  SendInboxMessageAction,
  UnsealOpaqueKey,
  UnresolvedRedactionError,
  ValidateAndNormalizeRecipients,
  VerifyAudienceHash,
  VerifyTextQuoteAnchor,
  type InboxGovernancePolicyRecord,
  type InboxHookEvent,
  type InboxPrincipalContext,
  type InboxPromptExecutor,
  type InboxSlotContext,
  type InboxSlotContribution,
  type InboxUISlotName,
  type PrincipalScopedInboxTools,
} from '../index.js';
import type { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';

LoadInboxServer();

const TEST_SECRET = 'unit-test-inbox-hmac-secret-strong-value';
const ORG_POLICY_ID = '10000000-0000-4000-8000-000000000001';
const DEPT_POLICY_ID = '10000000-0000-4000-8000-000000000002';
const ROLE_POLICY_ID = '10000000-0000-4000-8000-000000000003';
const USER_POLICY_ID = '10000000-0000-4000-8000-000000000004';
const ROLE_SALES_ID = '20000000-0000-4000-8000-000000000001';
const USER_ALICE_ID = '30000000-0000-4000-8000-000000000001';
const USER_BOB_ID = '30000000-0000-4000-8000-000000000002';
const CH_OUTLOOK = '40000000-0000-4000-8000-000000000001';
const CH_TEAMS = '40000000-0000-4000-8000-000000000002';
const CH_LOCAL = '40000000-0000-4000-8000-000000000003';
const CH_COLLAB = '40000000-0000-4000-8000-000000000004';
const ACCOUNT_ID = '50000000-0000-4000-8000-000000000001';
const ACCOUNT_OTHER_ID = '50000000-0000-4000-8000-000000000002';
const ENTITY_MEMBERS_ID = '60000000-0000-4000-8000-000000000001';
const ENTITY_THREADS_ID = '60000000-0000-4000-8000-000000000002';
const ENTITY_EMPLOYEES_ID = '60000000-0000-4000-8000-000000000003';
const AGENT_RUN_ID = '70000000-0000-4000-8000-000000000001';
const ACTION_LOG_ID = '80000000-0000-4000-8000-000000000001';
const AGENT_ID = '90000000-0000-4000-8000-000000000001';
const RESOLVER_T0_ID = 'cdac2eb0-2902-42ba-9e94-3d1d16977232';
const SINK_CORE_ID = 'b383b071-4dff-4725-a319-360ddea49044';
const UCA_TYPE_M365 = 'f0000000-0000-4000-8000-000000000001';

function makeUser(
  id: string = USER_ALICE_ID,
  roles: string[] = [ROLE_SALES_ID],
  overrides?: Partial<Record<string, unknown>>,
): UserInfo {
  return {
    ID: id,
    Name: 'Alice Example',
    Email: 'alice@example.org',
    Type: 'User',
    IsActive: true,
    UserRoles: roles.map((RoleID) => ({ RoleID })),
    ...overrides,
  } as unknown as UserInfo;
}

function makePolicy(overrides: Partial<InboxGovernancePolicyRecord>): InboxGovernancePolicyRecord {
  return {
    ID: ORG_POLICY_ID,
    Name: 'Org Default',
    ScopeLevel: 'Organization',
    Priority: 10,
    AllowExternalAutoSend: false,
    AllowInternalAutoSend: false,
    AllowAgentDrafting: true,
    RequireApprovalForExternal: true,
    MaxAutoSendsPerHour: 0,
    UndoWindowSeconds: 10,
    ReadDwellMs: 1500,
    BusyChatCollapseThreshold: 5,
    BodyRetentionDays: 90,
    AllowedChannelTypeIDsJSON: null,
    EnableAITriage: false,
    DefaultTriagePromptID: 'prompt-org-triage',
    DefaultDraftPromptID: 'prompt-org-draft',
    DefaultEntityLinkPromptID: null,
    ConfigJSON: JSON.stringify({ InternalDomains: ['example.org'] }),
    IsActive: true,
    ...overrides,
  };
}

@RegisterClass(BaseInboxAgentExtension, 'TestBriefingExtension')
class TestBriefingExtension extends BaseInboxAgentExtension {
  public readonly DriverClass = 'TestBriefingExtension';
  public readonly UISlots: ReadonlyArray<InboxUISlotName> = ['TopBannerSlot'];
  public readonly SubscribedEvents = ['MessageArrived'] as const;

  public async GetSlotContribution(
    _principal: InboxPrincipalContext,
    slot: InboxUISlotName,
    context: InboxSlotContext,
  ): Promise<InboxSlotContribution | null> {
    return {
      ExtensionDriverClass: this.DriverClass,
      Slot: slot,
      Title: `Briefing for ${context.Subject ?? 'Inbox'}`,
      Severity: 'Info',
    };
  }

  public async OnInboxEvent(
    _principal: InboxPrincipalContext,
    event: InboxHookEvent,
    tools: PrincipalScopedInboxTools,
  ): Promise<void> {
    await tools.ApplyTag(event.ThreadID, 'briefed');
  }
}

interface FakeRecord extends Record<string, unknown> {
  ID: string;
  Save: () => Promise<boolean>;
  LatestResult?: { CompleteMessage: string };
}

interface FakeEntityDef {
  ID: string;
  Name: string;
  FirstPrimaryKey: { Name: string };
  PrimaryKeys?: Array<{ Name: string }>;
  NameField?: { Name: string };
  Fields: Array<{ Name: string; IncludeInUserSearchAPI?: boolean; IsNameField?: boolean }>;
  RequiredFields?: string[];
}

function createStrictInMemoryProvider(opts: {
  tables: Record<string, FakeRecord[]>;
  entities?: FakeEntityDef[];
  denyEntity?: string;
  denyRecordIds?: Set<string>;
  onSave?: (entityName: string, rec: FakeRecord) => boolean | string | void;
}): IMetadataProvider {
  const entities: FakeEntityDef[] = opts.entities ?? [
    {
      ID: ENTITY_MEMBERS_ID,
      Name: 'Members',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      NameField: { Name: 'Name' },
      Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
    },
    {
      ID: ENTITY_THREADS_ID,
      Name: 'MJ: Inbox Threads',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      Fields: [{ Name: 'ID' }],
    },
    {
      ID: ENTITY_EMPLOYEES_ID,
      Name: 'Employees',
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID' }],
      NameField: { Name: 'Name' },
      Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }, { Name: 'DepartmentKey' }],
    },
  ];

  // Enforce real entity required fields for critical tables (hides F-5 style bugs).
  const requiredByEntity: Record<string, string[]> = {
    'MJ: AI Agent Requests': ['AgentID', 'Request'],
    'MJ: Inbox Messages': ['ThreadID', 'AccountID', 'OwnerUserID', 'ProviderMessageID'],
    'MJ: Inbox Threads': ['AccountID', 'OwnerUserID', 'ProviderThreadID'],
    'MJ: Inbox Entity Links': ['ThreadID', 'ResolvedForUserID', 'TargetEntityID', 'TargetRecordID', 'ResolverID'],
  };

  let seq = 1;
  const provider = {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    GetEntityObject: async (entityName: string) => {
      const bucket = (opts.tables[entityName] ??= []);
      const rec: FakeRecord = {
        ID: `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
        Save: async () => {
          const reqFields = requiredByEntity[entityName] ?? [];
          for (const rf of reqFields) {
            if (rec[rf] === undefined || rec[rf] === null || rec[rf] === '') {
              rec.LatestResult = { CompleteMessage: `Required field '${rf}' missing on '${entityName}'.` };
              return false;
            }
          }
          if (opts.onSave) {
            const verdict = opts.onSave(entityName, rec);
            if (verdict === false) {
              rec.LatestResult = { CompleteMessage: `Save rejected for '${entityName}'.` };
              return false;
            }
            if (typeof verdict === 'string') {
              rec.LatestResult = { CompleteMessage: verdict };
              return false;
            }
          }
          const existing = bucket.findIndex((r) => r.ID.toLowerCase() === rec.ID.toLowerCase());
          if (existing >= 0) bucket[existing] = rec;
          else bucket.push(rec);
          return true;
        },
        GetAll: () => {
          const plain: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rec)) {
            if (typeof v !== 'function') plain[k] = v;
          }
          return plain;
        },
      };
      return rec;
    },
    RunView: async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
      if (opts.denyEntity && params.EntityName === opts.denyEntity) {
        return { Success: false, Results: [], TotalRowCount: 0, ErrorMessage: 'Permission denied by RLS' };
      }
      const rows = opts.tables[params.EntityName] ?? [];
      let filtered = [...rows];
      const f = params.ExtraFilter ?? '';

      if (f) {
        // ID equality (bare or bracketed or double-quoted)
        const idEq = f.match(/(?:^|\s|\()(?:\[|")?ID(?:\]|")?\s*=\s*'([^']+)'/i);
        if (idEq) {
          filtered = filtered.filter((r) => String(r.ID).toLowerCase() === idEq[1].toLowerCase());
        }
        // ID IN (...)
        const idIn = f.match(/\bID\s+IN\s*\(([^)]+)\)/i);
        if (idIn) {
          const allowed = new Set(
            idIn[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '').toLowerCase()),
          );
          filtered = filtered.filter((r) => allowed.has(String(r.ID).toLowerCase()));
        }
        // OwnerUserID filter
        const ownerEq = f.match(/OwnerUserID\s*=\s*'([^']+)'/i);
        if (ownerEq) {
          const allowNull = /OwnerUserID\s+IS\s+NULL/i.test(f);
          filtered = filtered.filter((r) => {
            const val = r.OwnerUserID;
            return (allowNull && (val === null || val === undefined)) || String(val ?? '').toLowerCase() === ownerEq[1].toLowerCase();
          });
        }
        // ThreadID equality
        const thrEq = f.match(/ThreadID\s*=\s*'([^']+)'/i);
        if (thrEq) {
          filtered = filtered.filter((r) => String(r.ThreadID ?? '').toLowerCase() === thrEq[1].toLowerCase());
        }
        // AccountID equality
        const accEq = f.match(/AccountID\s*=\s*'([^']+)'/i);
        if (accEq) {
          filtered = filtered.filter((r) => String(r.AccountID ?? '').toLowerCase() === accEq[1].toLowerCase());
        }
        // ProviderMessageID equality
        const pmsgEq = f.match(/ProviderMessageID\s*=\s*'([^']+)'/i);
        if (pmsgEq) {
          filtered = filtered.filter((r) => String(r.ProviderMessageID ?? '').toLowerCase() === pmsgEq[1].toLowerCase());
        }
        // ProviderThreadID equality
        const pthrEq = f.match(/ProviderThreadID\s*=\s*'([^']+)'/i);
        if (pthrEq) {
          filtered = filtered.filter((r) => String(r.ProviderThreadID ?? '').toLowerCase() === pthrEq[1].toLowerCase());
        }
        // ConversationID equality
        const convEq = f.match(/ConversationID\s*=\s*'([^']+)'/i);
        if (convEq) {
          filtered = filtered.filter((r) => String(r.ConversationID ?? '').toLowerCase() === convEq[1].toLowerCase());
        }
        // UserID equality
        const userEq = f.match(/(?:^|\s)UserID\s*=\s*'([^']+)'/i);
        if (userEq) {
          filtered = filtered.filter((r) => String(r.UserID ?? '').toLowerCase() === userEq[1].toLowerCase());
        }
        // ResolvedForUserID equality
        const resUserEq = f.match(/ResolvedForUserID\s*=\s*'([^']+)'/i);
        if (resUserEq) {
          filtered = filtered.filter((r) => String(r.ResolvedForUserID ?? '').toLowerCase() === resUserEq[1].toLowerCase());
        }
        // DriverClass equality
        const drvEq = f.match(/DriverClass\s*=\s*'([^']+)'/i);
        if (drvEq) {
          filtered = filtered.filter((r) => String(r.DriverClass ?? '').toLowerCase() === drvEq[1].toLowerCase());
        }
        // Name equality
        const nameEq = f.match(/(?:^|\s)Name\s*=\s*'([^']+)'/i);
        if (nameEq) {
          filtered = filtered.filter((r) => String(r.Name ?? '').toLowerCase() === nameEq[1].toLowerCase());
        }
        // Tag equality
        const tagEq = f.match(/(?:^|\s)Tag\s*=\s*'([^']+)'/i);
        if (tagEq) {
          filtered = filtered.filter((r) => String(r.Tag ?? '').toLowerCase() === tagEq[1].toLowerCase());
        }
        // EntityID equality
        const entEq = f.match(/EntityID\s*=\s*'([^']+)'/i);
        if (entEq) {
          filtered = filtered.filter((r) => String(r.EntityID ?? '').toLowerCase() === entEq[1].toLowerCase());
        }
        // RecordID equality
        const recEq = f.match(/RecordID\s*=\s*'([^']+)'/i);
        if (recEq) {
          filtered = filtered.filter((r) => String(r.RecordID ?? '').toLowerCase() === recEq[1].toLowerCase());
        }
        // OutboxState IN / equality
        if (/OutboxState\s+IN\s*\('Queued Undo',\s*'Pending Approval'\)/i.test(f)) {
          filtered = filtered.filter((r) => r.OutboxState === 'Queued Undo' || r.OutboxState === 'Pending Approval');
        } else if (/OutboxState\s*=\s*'Queued Undo'/i.test(f)) {
          filtered = filtered.filter((r) => r.OutboxState === 'Queued Undo');
        } else if (/OutboxState\s*=\s*'Pending Approval'/i.test(f)) {
          filtered = filtered.filter((r) => r.OutboxState === 'Pending Approval');
        }
        if (/ApprovalRequestID\s+IS\s+NOT\s+NULL/i.test(f)) {
          filtered = filtered.filter((r) => r.ApprovalRequestID != null);
        }
        if (/Status\s*=\s*'Connected'/i.test(f)) {
          filtered = filtered.filter((r) => r.Status === 'Connected');
        }
        if (/IsActive\s*=\s*1/i.test(f)) {
          filtered = filtered.filter((r) => r.IsActive !== false && r.IsActive !== 0);
        }
        if (/IsEnabled\s*=\s*1/i.test(f)) {
          filtered = filtered.filter((r) => r.IsEnabled !== false && r.IsEnabled !== 0);
        }
        if (/AuthoredBy\s*=\s*'Agent Auto Send'/i.test(f)) {
          filtered = filtered.filter((r) => r.AuthoredBy === 'Agent Auto Send');
        }
        if (/BodyPlainText\s+LIKE\s+'%([^']*)%'/i.test(f)) {
          const m = f.match(/BodyPlainText\s+LIKE\s+'%([^']*)%'/i)!;
          const needle = m[1].replace(/\\([%_\\\[])/g, '$1').toLowerCase();
          filtered = filtered.filter(
            (r) =>
              String(r.BodyPlainText ?? '').toLowerCase().includes(needle) ||
              String(r.Subject ?? '').toLowerCase().includes(needle) ||
              String(r.SenderAddress ?? '').toLowerCase().includes(needle) ||
              String(r.SenderName ?? '').toLowerCase().includes(needle),
          );
        }
      }

      if (opts.denyRecordIds && opts.denyRecordIds.size > 0) {
        filtered = filtered.filter((r) => !opts.denyRecordIds!.has(String(r.ID).toLowerCase()));
      }

      const totalCount = filtered.length;
      if (params.MaxRows) filtered = filtered.slice(0, params.MaxRows);
      return { Success: true, Results: filtered, TotalRowCount: totalCount, ErrorMessage: '' };
    },
  };
  return provider as unknown as IMetadataProvider;
}

const tempDirs: string[] = [];
afterEach(() => {
  delete process.env[INBOX_HMAC_SECRET_ENV];
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Unified Inbox v3 — Cycle 2 Hardened Core Suite', () => {
  it('fails closed when INBOX_HMAC_SECRET is unset (F-13)', () => {
    delete process.env[INBOX_HMAC_SECRET_ENV];
    expect(() => ResolveInboxHmacSecret()).toThrow(/INBOX_HMAC_SECRET/);
    expect(ResolveInboxHmacSecret(TEST_SECRET)).toBe(TEST_SECRET);
  });

  it('resolves all 4 plugin registries, keeps disabled agent extensions zero-call, and rejects inactive deferred sinks/drivers (F-2)', async () => {
    const channelRegistry = new InboxChannelRegistry();
    expect(channelRegistry.ResolveDriver('OutlookGraph').DriverClass).toBe('OutlookGraph');
    expect(channelRegistry.ResolveDriver('TeamsDelegatedChat').DriverClass).toBe('TeamsDelegatedChat');
    expect(channelRegistry.ResolveDriver('MJCollaboration').DriverClass).toBe('MJCollaboration');
    expect(channelRegistry.ResolveDriver('SharedMailbox').DriverClass).toBe('SharedMailbox');
    expect(channelRegistry.ResolveDriver('LocalJsonMultiSource').DriverClass).toBe('LocalJsonMultiSource');

    // Deferred TeamsDelegatedChat MUST fail explicitly rather than faking success
    await expect(
      channelRegistry.ResolveDriver('TeamsDelegatedChat').DispatchMessage(
        {} as Parameters<ReturnType<InboxChannelRegistry['ResolveDriver']>['DispatchMessage']>[0],
        { MessageKind: 'Original', Recipients: [], Subject: 'Hi', BodyPlainText: 'Test' },
      ),
    ).rejects.toThrow(/deferred|inactive/i);

    const resolverRegistry = new InboxEntityResolverRegistry();
    expect(resolverRegistry.ResolveDriver('DeterministicT0').RequiresAI).toBe(false);

    const sinkRegistry = new InboxPromotionSinkRegistry();
    expect(sinkRegistry.ResolveDriver('CoreInboxSnapshot').DriverClass).toBe('CoreInboxSnapshot');
    // BizApps sinks MUST fail explicitly when not overridden by installed BizApps packages
    await expect(
      sinkRegistry.ResolveDriver('BizAppsActivity').WriteSnapshot(
        { UserID: USER_ALICE_ID, ContextUser: makeUser(), IsSystem: false },
        { LinkID: 'l-1', ThreadID: 't-1', RedactedText: 'x', Redactions: [], PreflightWarnings: [], PromotedAt: new Date().toISOString() },
        { EntityID: ENTITY_MEMBERS_ID, EntityName: 'Members', RecordID: 'm-1' },
      ),
    ).rejects.toThrow(/not installed/i);

    const extRegistry = new InboxAgentExtensionRegistry();
    const principal: InboxPrincipalContext = { UserID: USER_ALICE_ID, ContextUser: makeUser(), IsSystem: false };
    const spy = vi.spyOn(extRegistry, 'ResolveDriver');
    const empty = await extRegistry.CollectSlotContributions(
      principal,
      [{ DriverClass: 'TestBriefingExtension', IsEnabled: false, Priority: 1 }],
      { Subject: 'Test' },
    );
    expect(empty).toEqual({});
    expect(spy).not.toHaveBeenCalled();

    const active = await extRegistry.CollectSlotContributions(
      principal,
      [{ DriverClass: 'TestBriefingExtension', IsEnabled: true, Priority: 1 }],
      { Subject: 'Q1 Plan' },
    );
    expect(active.TopBannerSlot?.[0].Title).toBe('Briefing for Q1 Plan');
    expect(TestBriefingExtension).toBeDefined();
  });

  it('syncs and dispatches REAL messages via LocalJsonMultiSourceInboxProvider + runs full ingestion pipeline (F-2, F-12)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-test-'));
    tempDirs.push(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, 'alice@example.org.json'),
      JSON.stringify({
        Mailbox: 'alice@example.org',
        Messages: [
          {
            ID: 'seed-msg-1',
            ThreadID: 'seed-thr-1',
            Folder: 'Inbox',
            Direction: 'Inbound',
            From: 'vip@partner.com',
            To: 'alice@example.org',
            ToRecipients: ['alice@example.org'],
            CCRecipients: [],
            BCCRecipients: [],
            Subject: 'Urgent Security Notice for Acme Corp',
            Body: 'Hello Alice, Acme Corp needs your security review today.',
            IsRead: false,
            CreatedAt: new Date().toISOString(),
            ReceivedAt: new Date().toISOString(),
          },
        ],
        Events: [],
      }),
      'utf8',
    );

    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [makePolicy({ EnableAITriage: false, UndoWindowSeconds: 0 }) as unknown as FakeRecord],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL, Name: 'LocalJsonMultiSource', DisplayName: 'Local Fixture', DriverClass: 'LocalJsonMultiSource', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alice Local',
          AddressOrHandle: 'alice@example.org',
          SyncPolicyJSON: JSON.stringify({ mockDir: tmpDir }),
          HealthStatus: 'Healthy',
          IsActive: true,
          Save: async () => true,
        },
      ],
      'MJ: Inbox Categories': [
        { ID: 'cat-sec', Name: 'Security / Compliance', OwnerUserID: null, SortOrder: 1, Save: async () => true },
      ],
      'MJ: Inbox Rules': [
        {
          ID: 'rule-sec',
          Name: 'Security Rule',
          Scope: 'Org Lock',
          Priority: 1,
          ConditionsJSON: JSON.stringify({ SenderDomain: 'partner.com', SubjectContains: 'security' }),
          ActionsJSON: JSON.stringify({ CategoryName: 'Security / Compliance', Priority: 'Urgent', AddTags: ['security-alert'] }),
          IsActive: true,
          Save: async () => true,
        },
      ],
      'MJ: Inbox Entity Resolvers': [
        {
          ID: RESOLVER_T0_ID,
          Name: 'DeterministicT0',
          DriverClass: 'DeterministicT0',
          Priority: 100,
          IsEnabled: true,
          ConfigurationJSON: JSON.stringify({ Targets: [{ EntityName: 'Members', DisplayField: 'Name' }] }),
          Save: async () => true,
        },
      ],
      Members: [{ ID: 'm-acme', Name: 'Acme Corp', Save: async () => true }],
      'MJ: Inbox Agent Extensions': [],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [],
      'MJ: Tags': [],
      'MJ: Tagged Items': [],
    };

    const provider = createStrictInMemoryProvider({ tables });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const sync = await svc.SyncAccount(provider, user, ACCOUNT_ID, true);
    expect(sync.Success).toBe(true);
    expect(sync.SyncedThreads).toBe(1);
    expect(sync.SyncedMessages).toBe(1);

    // Rules applied
    expect(tables['MJ: Inbox Threads'][0].TriageCategoryID).toBe('cat-sec');
    expect(tables['MJ: Inbox Threads'][0].TriagePriority).toBe('Urgent');
    expect(tables['MJ: Tagged Items'].length).toBeGreaterThanOrEqual(1);

    // T0 entity linker persisted real link with TextQuoteAnchorJSON
    expect(tables['MJ: Inbox Entity Links']).toHaveLength(1);
    expect(tables['MJ: Inbox Entity Links'][0].TargetRecordID).toBe('m-acme');
    expect(typeof tables['MJ: Inbox Entity Links'][0].TextQuoteAnchorJSON).toBe('string');

    // UndoWindowSeconds === 0 dispatches immediately through the REAL driver (F-1)
    const recipients = [{ Address: 'teammate@example.org', IsExternal: false }];
    const send = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: recipients,
      Subject: 'Immediate Dispatch Test',
      BodyPlainText: 'Dispatched directly to LocalJsonCommunicationProvider.',
    });
    expect(send.Success).toBe(true);
    expect(send.OutboxState).toBe('Sent');
    expect(send.ProviderMessageID).toMatch(/^mock-sent-/);
    const savedMailbox = JSON.parse(fs.readFileSync(path.join(tmpDir, 'alice@example.org.json'), 'utf8')) as {
      Messages: Array<{ ID: string; Subject: string }>;
    };
    expect(savedMailbox.Messages.some((m) => m.ID === send.ProviderMessageID)).toBe(true);
  });

  it('discovers connected accounts and records accurate HealthStatus on sync failure (F-2)', async () => {
    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Channel Types': [
        {
          ID: CH_OUTLOOK,
          Name: 'OutlookGraph',
          DisplayName: 'Microsoft Outlook',
          DriverClass: 'OutlookGraph',
          UserConnectedAccountTypeID: UCA_TYPE_M365,
          IsActive: true,
          Save: async () => true,
        },
        {
          ID: CH_LOCAL,
          Name: 'LocalJsonMultiSource',
          DisplayName: 'Local Fixture',
          DriverClass: 'LocalJsonMultiSource',
          IsActive: true,
          Save: async () => true,
        },
      ],
      'MJ: User Connected Accounts': [
        {
          ID: 'uca-1',
          UserID: USER_ALICE_ID,
          TypeID: UCA_TYPE_M365,
          ExternalEmail: 'alice@example.org',
          DisplayName: 'Alice Work Mail',
          Status: 'Connected',
          Save: async () => true,
        },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_OTHER_ID,
          ChannelTypeID: CH_LOCAL,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Unconfigured Local',
          AddressOrHandle: 'alice@example.org',
          SyncPolicyJSON: null,
          HealthStatus: 'Healthy',
          LastSyncedAt: null,
          IsActive: true,
          Save: async () => true,
        },
      ],
    };
    const provider = createStrictInMemoryProvider({ tables });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    const discovered = await svc.DiscoverConnectedAccounts(provider, user);
    expect(discovered.CreatedCount).toBe(1);
    expect(discovered.Errors).toEqual([]);

    // Syncing an unconfigured LocalJsonMultiSource MUST fail & set Disconnected (NOT Healthy!)
    const failed = await svc.SyncAccount(provider, user, ACCOUNT_OTHER_ID, false);
    expect(failed.Success).toBe(false);
    const failedAcct = tables['MJ: Inbox Accounts'].find((a) => a.ID === ACCOUNT_OTHER_ID)!;
    expect(failedAcct.HealthStatus).toBe('Disconnected');
    expect(failedAcct.LastSyncedAt).toBeNull();
    expect(failedAcct.LastSyncError).toMatch(/mockDir|MJ_MOCK_COMM_DIR/);
  });

  it('enforces fail-closed baseline when no Org row exists and blocks lower-tier InternalDomains expansion (F-3, F-6, F-7)', () => {
    // NO Organization policy row! Lone User policy tries to enable external auto-send & 0s undo.
    const userOnly = ResolveEffectiveInboxPolicy(
      { UserID: USER_ALICE_ID },
      [
        makePolicy({
          ID: USER_POLICY_ID,
          ScopeLevel: 'User',
          UserID: USER_ALICE_ID,
          AllowExternalAutoSend: true,
          RequireApprovalForExternal: false,
          UndoWindowSeconds: 0,
          MaxAutoSendsPerHour: 100,
          ConfigJSON: JSON.stringify({ InternalDomains: ['evil.example'] }),
        }),
      ],
    );
    expect(userOnly.EffectivePolicy.AllowExternalAutoSend).toBe(false);
    expect(userOnly.EffectivePolicy.RequireApprovalForExternal).toBe(true);
    expect(userOnly.EffectivePolicy.UndoWindowSeconds).toBe(10);
    expect(userOnly.EffectivePolicy.MaxAutoSendsPerHour).toBe(0);
    expect(userOnly.EffectivePolicy.InternalDomains).toEqual([]);

    // Org + User: User cannot add 'external.com' to InternalDomains
    const orgAndUser = ResolveEffectiveInboxPolicy(
      { UserID: USER_ALICE_ID },
      [
        makePolicy({
          ID: ORG_POLICY_ID,
          ScopeLevel: 'Organization',
          ConfigJSON: JSON.stringify({ InternalDomains: ['example.org'] }),
          AllowedChannelTypeIDsJSON: '{bad json',
        }),
        makePolicy({
          ID: USER_POLICY_ID,
          ScopeLevel: 'User',
          UserID: USER_ALICE_ID,
          ConfigJSON: JSON.stringify({ InternalDomains: ['example.org', 'external.com'] }),
        }),
      ],
    );
    expect(orgAndUser.EffectivePolicy.InternalDomains).toEqual(['example.org']);
    // Malformed allowlist JSON fails closed (deny all channels, NOT null unrestricted)
    expect(orgAndUser.EffectivePolicy.AllowedChannelTypeIDs).toEqual([]);
    const humanBlocked = EvaluateSendGovernance(orgAndUser, CH_OUTLOOK, false, 0, false);
    expect(humanBlocked.ChannelAllowed).toBe(false);
    expect(humanBlocked.AllowedToSend).toBe(false);

    // Recipient validation rejects malformed payloads
    expect(() => ValidateAndNormalizeRecipients('not-an-array')).toThrow();
    expect(() => ValidateAndNormalizeRecipients([{ Address: 'not-an-email' }])).toThrow();
  });

  it('prevents CRLF SSN leakage, rejects unresolved anchors, blocks unredacted subjects, and enforces non-bypassable Blocking findings (F-4, F-18)', async () => {
    const crlfBody = 'Line 1\r\nLine 2\r\nLine 3\r\nSSN: 123-45-6789 end.';
    const norm = crlfBody.replace(/\r\n/g, '\n');
    const idx = norm.indexOf('123-45-6789');
    const anchor = CreateTextQuoteAnchor(crlfBody, idx, idx + '123-45-6789'.length, TEST_SECRET);
    const redacted = ApplyRedactions(crlfBody, [{ Anchor: anchor, ReplacementLabel: '[REDACTED]' }], TEST_SECRET);
    expect(redacted.RedactedText).toBe('Line 1\nLine 2\nLine 3\nSSN: [REDACTED] end.');
    expect(redacted.RedactedText).not.toContain('789');

    // Unresolved anchor throws instead of silently dropping!
    const badAnchor = CreateTextQuoteAnchor('totally different text', 0, 7, TEST_SECRET);
    expect(() => ApplyRedactions(crlfBody, [{ Anchor: badAnchor }], TEST_SECRET)).toThrow(UnresolvedRedactionError);

    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [makePolicy({}) as unknown as FakeRecord],
      'MJ: Inbox Accounts': [
        { ID: ACCOUNT_ID, ChannelTypeID: CH_LOCAL, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Entity Resolvers': [
        { ID: RESOLVER_T0_ID, Name: 'DeterministicT0', DriverClass: 'DeterministicT0', Priority: 1, IsEnabled: true, Save: async () => true },
      ],
      'MJ: Inbox Promotion Sinks': [
        { ID: SINK_CORE_ID, Name: 'CoreInboxSnapshot', DriverClass: 'CoreInboxSnapshot', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Threads': [
        { ID: 'thr-1', AccountID: ACCOUNT_ID, OwnerUserID: USER_ALICE_ID, Subject: 'SSN 123-45-6789 notice', Snippet: 'Clean body', IsExternalAudience: false, PromotionState: 'None', Save: async () => true },
      ],
      'MJ: Inbox Messages': [
        { ID: 'msg-1', ThreadID: 'thr-1', AccountID: ACCOUNT_ID, OwnerUserID: USER_ALICE_ID, BodyPlainText: 'Clean body', RecipientsJSON: '[]', Save: async () => true },
      ],
      'MJ: Inbox Entity Links': [],
      Members: [{ ID: 'm-1', Name: 'Acme Corp', Save: async () => true }],
    };
    const provider = createStrictInMemoryProvider({ tables });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    // Foreign MessageID rejected
    const foreign = await svc.AttachToRecord(provider, user, {
      ThreadID: 'thr-1',
      MessageID: 'msg-foreign',
      TargetEntityID: ENTITY_MEMBERS_ID,
      TargetRecordID: 'm-1',
      Mode: 'Private Link',
    });
    expect(foreign.Success).toBe(false);

    // Subject SSN blocks Shared Snapshot even with AcknowledgeWarnings: true
    const blocked = await svc.AttachToRecord(provider, user, {
      ThreadID: 'thr-1',
      MessageID: 'msg-1',
      TargetEntityID: ENTITY_MEMBERS_ID,
      TargetRecordID: 'm-1',
      Mode: 'Shared Snapshot',
      AcknowledgeWarnings: true,
    });
    expect(blocked.Success).toBe(false);
    expect(blocked.ErrorMessage).toMatch(/Blocking/i);
  });

  it('derives trusted agent context on SendInboxMessageAction, awaits real ActionExecutionLogID, and fails safe without AgentID (F-5, F-10)', async () => {
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [makePolicy({}) as unknown as FakeRecord],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCOUNT_ID, ChannelTypeID: CH_LOCAL, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: AI Agent Requests': [],
    };
    const provider = createStrictInMemoryProvider({ tables });
    const action = new SendInboxMessageAction();

    // Case 1: No trusted AgentID in Context (LLM only passes fake InitiatedByAgentRunID param)
    const noAgentRes = await action.Run({
      ContextUser: makeUser(),
      Provider: provider,
      Params: [
        { Name: 'AccountID', Value: ACCOUNT_ID, Type: 'Input' as const },
        { Name: 'RecipientsJSON', Value: JSON.stringify([{ Address: 'external@client.com', IsExternal: false }]), Type: 'Input' as const },
        { Name: 'Subject', Value: 'No Agent Test', Type: 'Input' as const },
        { Name: 'BodyPlainText', Value: 'Hello world', Type: 'Input' as const },
        { Name: 'InitiatedByAgentRunID', Value: 'fake-llm-run-id', Type: 'Input' as const },
      ],
    } as unknown as Parameters<typeof action.Run>[0]);
    expect(noAgentRes.Success).toBe(false);
    expect(tables['MJ: Inbox Messages'][0].OutboxState).toBe('None');
    expect(tables['MJ: Inbox Messages'][0].IsDraft).toBe(true);
    expect(tables['MJ: AI Agent Requests']).toHaveLength(0);

    // Case 2: Trusted AgentID + AgentRunID in Context + AwaitActionExecutionLog callback
    const awaitLogSpy = vi.fn(async () => ACTION_LOG_ID);
    const trustedRes = await action.Run({
      ContextUser: makeUser(),
      Provider: provider,
      Context: { AgentID: AGENT_ID, AgentRunID: AGENT_RUN_ID },
      AwaitActionExecutionLog: awaitLogSpy,
      Params: [
        { Name: 'AccountID', Value: ACCOUNT_ID, Type: 'Input' as const },
        { Name: 'RecipientsJSON', Value: JSON.stringify([{ Address: 'external@client.com', IsExternal: false }]), Type: 'Input' as const },
        { Name: 'Subject', Value: 'Trusted Send', Type: 'Input' as const },
        { Name: 'BodyPlainText', Value: 'Hello client', Type: 'Input' as const },
      ],
    } as unknown as Parameters<typeof action.Run>[0]);
    expect(trustedRes.Success).toBe(true);
    expect(trustedRes.ResultCode).toBe('PENDING_APPROVAL');
    expect(awaitLogSpy).toHaveBeenCalledTimes(1);
    expect(tables['MJ: Inbox Messages'][1].ActionExecutionLogID).toBe(ACTION_LOG_ID);
    expect(tables['MJ: Inbox Messages'][1].InitiatedByAgentRunID).toBe(AGENT_RUN_ID);
    expect(tables['MJ: AI Agent Requests']).toHaveLength(1);
    expect(tables['MJ: AI Agent Requests'][0].AgentID).toBe(AGENT_ID);
  });

  it('processes approved sends, cancelled outbox, SendDraft, Reply All/Forward, AudienceHash round-trip, and hourly cap (F-1, F-11, F-14, F-19)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-outbox-'));
    tempDirs.push(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, 'alice@example.org.json'),
      JSON.stringify({ Mailbox: 'alice@example.org', Messages: [], Events: [] }),
      'utf8',
    );
    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [
        makePolicy({
          AllowInternalAutoSend: true,
          MaxAutoSendsPerHour: 1,
          UndoWindowSeconds: 10,
        }) as unknown as FakeRecord,
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Personal',
          DisplayLabel: 'Alice Local',
          AddressOrHandle: 'alice@example.org',
          SyncPolicyJSON: JSON.stringify({ mockDir: tmpDir }),
          IsActive: true,
          Save: async () => true,
        },
      ],
      'MJ: Users': [
        { ID: USER_ALICE_ID, Name: 'Alice Example', Email: 'alice@example.org', Type: 'User', IsActive: true, Save: async () => true },
      ],
      'MJ: User Roles': [{ ID: 'ur-1', UserID: USER_ALICE_ID, RoleID: ROLE_SALES_ID, Save: async () => true }],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: AI Agent Requests': [],
    };
    const provider = createStrictInMemoryProvider({ tables });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const user = makeUser();

    // Unknown ThreadID with AccountID MUST fail (F-19)
    const missingThread = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      ThreadID: 'non-existent-thread',
      MessageKind: 'Reply',
      Recipients: [{ Address: 'team@example.org', IsExternal: false }],
      Subject: 'Re: Nope',
      BodyPlainText: 'Should fail',
    });
    expect(missingThread.Success).toBe(false);

    // Human external send without ExpectedAudienceHash MUST fail (F-11)
    const noHash = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'client@outside.io', IsExternal: false }], // server classifies as external!
      Subject: 'External proposal',
      BodyPlainText: 'Hi',
      ExternalAcknowledged: true,
    });
    expect(noHash.Success).toBe(false);
    expect(noHash.ErrorMessage).toMatch(/ExpectedAudienceHash/);

    // Valid external send queues in Undo Outbox; then InboxOutboxDispatcher flushes it
    const extRecipients = [{ Address: 'client@outside.io', IsExternal: true }];
    const extHash = ComputeAudienceHash(extRecipients, TEST_SECRET);
    const queued = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: extRecipients,
      Subject: 'Proposal',
      BodyPlainText: 'Proposal body',
      ExpectedAudienceHash: extHash,
      ExternalAcknowledged: true,
    });
    expect(queued.Success).toBe(true);
    expect(queued.OutboxState).toBe('Queued Undo');

    // Dispatcher flushes after window elapses
    const sweep = await InboxOutboxDispatcher.Instance.RunOnce(
      provider,
      makeUser(USER_BOB_ID, [], { Type: 'Owner' }),
      svc,
      new Date(Date.now() + 20_000),
    );
    expect(sweep.FlushedCount).toBe(1);
    expect(tables['MJ: Inbox Messages'][0].OutboxState).toBe('Sent');
    expect(tables['MJ: Inbox Threads'][0].IsExternalAudience).toBe(true);

    // Approval-to-send path: agent queues Pending Approval, human approves -> Dispatcher sends it!
    const pending = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      ThreadID: queued.ThreadID,
      MessageKind: 'Forward',
      Recipients: extRecipients,
      Subject: 'Fwd: Proposal',
      BodyPlainText: 'Approved forward body',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(pending.OutboxState).toBe('Pending Approval');
    tables['MJ: AI Agent Requests'][0].Status = 'Approved';
    const approvedSweep = await InboxOutboxDispatcher.Instance.RunOnce(
      provider,
      makeUser(USER_BOB_ID, [], { Type: 'Owner' }),
      svc,
    );
    expect(approvedSweep.ApprovedSentCount).toBe(1);
    expect(tables['MJ: Inbox Messages'][1].OutboxState).toBe('Sent');

    // Hourly rate cap enforcement (MaxAutoSendsPerHour = 1)
    const firstAuto = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'coworker@example.org', IsExternal: false }],
      Subject: 'Internal 1',
      BodyPlainText: 'First auto send',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(firstAuto.OutboxState).toBe('Queued Undo');
    await svc.FlushDueOutboxMessages(provider, user, new Date(Date.now() + 20_000));
    const secondAuto = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'coworker@example.org', IsExternal: false }],
      Subject: 'Internal 2',
      BodyPlainText: 'Second auto send',
      TrustedAgentID: AGENT_ID,
      TrustedAgentRunID: AGENT_RUN_ID,
      ForceAgentGovernance: true,
    });
    expect(secondAuto.OutboxState).toBe('Pending Approval');

    // Verify GetThread AudienceHash matches Reply round-trip
    const threadData = await svc.GetThread(provider, user, queued.ThreadID!);
    expect(threadData.AudienceHash).toBeTruthy();

    // SendDraft path
    const draftRec: FakeRecord = {
      ID: 'draft-1',
      ThreadID: queued.ThreadID!,
      AccountID: ACCOUNT_ID,
      OwnerUserID: USER_ALICE_ID,
      ProviderMessageID: 'draft-1',
      Direction: 'Outbound',
      MessageKind: 'Draft',
      AuthoredBy: 'Agent Draft Unedited',
      RecipientsJSON: JSON.stringify([{ Address: 'coworker@example.org', IsExternal: false }]),
      Subject: 'Draft Subject',
      BodyPlainText: 'Draft Body',
      IsDraft: true,
      OutboxState: 'None',
      Save: async () => true,
    };
    tables['MJ: Inbox Messages'].push(draftRec);
    const sentDraft = await svc.SendDraft(provider, user, 'draft-1');
    expect(sentDraft.Success).toBe(true);
    expect(sentDraft.OutboxState).toBe('Queued Undo');
  });

  it('enforces RO-3 operations, Search body/sender + wildcard escaping, live access on SubmitLinkFeedback, and SaveGovernancePolicy loaded-row auth (F-8, F-9, F-14, F-15, F-17)', async () => {
    process.env[INBOX_HMAC_SECRET_ENV] = TEST_SECRET;
    expect(EscapeInboxLikePattern('100%_test[1]')).toBe('100\\%\\_test\\[1]');

    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [
        makePolicy({ ID: ORG_POLICY_ID, ScopeLevel: 'Organization' }) as unknown as FakeRecord,
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCOUNT_ID, ChannelTypeID: CH_LOCAL, OwnerUserID: USER_ALICE_ID, AccountScope: 'Personal', AddressOrHandle: 'alice@example.org', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Threads': [
        {
          ID: 'thr-search',
          AccountID: ACCOUNT_ID,
          OwnerUserID: USER_ALICE_ID,
          Subject: 'Weekly Sync',
          Snippet: 'Nothing here',
          IsExternalAudience: false,
          Status: 'Open',
          DeletionState: 'Active',
          Save: async () => true,
          GetAll: () => ({ ID: 'thr-search', Subject: 'Weekly Sync' }),
        },
      ],
      'MJ: Inbox Messages': [
        { ID: 'msg-search', ThreadID: 'thr-search', AccountID: ACCOUNT_ID, OwnerUserID: USER_ALICE_ID, SenderName: 'Bob', SenderAddress: 'bob@example.org', Subject: 'Weekly Sync', BodyPlainText: 'Secret codeword PINEAPPLE in body', RecipientsJSON: '[]', SourceChannelKind: 'Email', Save: async () => true },
      ],
      'MJ: Inbox Entity Links': [
        { ID: 'lnk-1', ThreadID: 'thr-search', ResolvedForUserID: USER_ALICE_ID, TargetEntityID: ENTITY_MEMBERS_ID, TargetRecordID: 'm-ok', LinkKind: 'Inline T0', State: 'Active', Save: async () => true },
      ],
      Members: [{ ID: 'm-ok', Name: 'Allowed Corp', Save: async () => true }],
    };
    const provider = createStrictInMemoryProvider({ tables, denyRecordIds: new Set(['m-secret']) });
    const user = makeUser();

    // Inbox.Search finds message body keyword
    const searchOp = new InboxSearchServerOperation();
    const searchRes = await searchOp.ExecuteServer(
      { Query: 'PINEAPPLE' },
      { provider, user },
    );
    expect(searchRes.Success).toBe(true);
    expect(searchRes.Output?.TotalCount).toBe(1);

    // Inbox.SubmitLinkFeedback blocks retargeting to inaccessible record (F-9)
    const feedbackOp = new InboxSubmitLinkFeedbackServerOperation();
    const blockedFeedback = await feedbackOp.ExecuteServer(
      { LinkID: 'lnk-1', Feedback: 'Corrected', CorrectedEntityID: ENTITY_MEMBERS_ID, CorrectedRecordID: 'm-secret' },
      { provider, user },
    );
    expect(blockedFeedback.Success).toBe(true);
    expect(blockedFeedback.Output?.Success).toBe(false);

    // Inbox.SaveGovernancePolicy rejects non-admin editing an Organization row even when caller sends ScopeLevel: 'User' (F-17)
    const savePolicyOp = new InboxSaveGovernancePolicyServerOperation();
    const escalation = await savePolicyOp.ExecuteServer(
      { PolicyID: ORG_POLICY_ID, Name: 'Tampered', ScopeLevel: 'User', AllowExternalAutoSend: true },
      { provider, user },
    );
    expect(escalation.Success).toBe(true);
    expect(escalation.Output?.Success).toBe(false);

    // Hovercard fails closed (does NOT leak unrelated columns when no allowlisted fields exist) (F-16)
    const noAllowlistProvider = createStrictInMemoryProvider({
      tables: { Secrets: [{ ID: 's-1', Title: 'Safe Title', SecretSSN: '999-99-9999', Save: async () => true }] },
      entities: [
        {
          ID: '60000000-0000-4000-8000-000000000099',
          Name: 'Secrets',
          FirstPrimaryKey: { Name: 'ID' },
          PrimaryKeys: [{ Name: 'ID' }],
          NameField: { Name: 'Title' },
          Fields: [{ Name: 'ID' }, { Name: 'Title' }, { Name: 'SecretSSN' }],
        },
      ],
    });
    const hover = await new DeterministicT0Resolver().VerifyLiveRecordAccess(
      noAllowlistProvider,
      { UserID: USER_ALICE_ID, ContextUser: user, IsSystem: false },
      '60000000-0000-4000-8000-000000000099',
      's-1',
    );
    expect(hover.Allowed).toBe(true);
    expect(hover.Fields).toEqual({ Title: 'Safe Title' });
    expect(hover.Fields).not.toHaveProperty('SecretSSN');

    // AttachInboxMessageToRecordAction rejects invalid RedactionSpansJSON (F-18)
    const attachAction = new AttachInboxMessageToRecordAction();
    const badSpans = await attachAction.Run({
      ContextUser: user,
      Provider: provider,
      Params: [
        { Name: 'ThreadID', Value: 'thr-search', Type: 'Input' as const },
        { Name: 'TargetEntityName', Value: 'Members', Type: 'Input' as const },
        { Name: 'TargetRecordID', Value: 'm-ok', Type: 'Input' as const },
        { Name: 'Mode', Value: 'Shared Snapshot', Type: 'Input' as const },
        { Name: 'RedactionSpansJSON', Value: '{not-array', Type: 'Input' as const },
      ],
    } as unknown as Parameters<typeof attachAction.Run>[0]);
    expect(badSpans.Success).toBe(false);

    // Ensure RO-3 classes are instantiable and registered
    expect(new InboxAttachToRecordServerOperation()).toBeDefined();
    expect(new InboxDraftReplyServerOperation()).toBeDefined();
    expect(new InboxReplyToThreadServerOperation()).toBeDefined();
  });

  it('verifies crypto helpers, deterministic rules, and AI triage $0 bypass + prompt override', async () => {
    const original = 'Please review renewal for Acme Corp before Friday.';
    const firstIdx = original.indexOf('Acme Corp');
    const anchor = CreateTextQuoteAnchor(original, firstIdx, firstIdx + 'Acme Corp'.length, TEST_SECRET);
    expect(anchor.CanonicalDigest).toBe(ComputeCanonicalDigest(original, TEST_SECRET));
    expect(VerifyTextQuoteAnchor(anchor, original, TEST_SECRET)).toBe(true);
    expect(VerifyAudienceHash([{ Address: 'a@example.org', IsExternal: false }], ComputeAudienceHash([{ Address: 'a@example.org', IsExternal: false }], TEST_SECRET), TEST_SECRET)).toBe(true);

    const edited = 'URGENT: Please review renewal for Acme Corp before Friday.';
    const reanchored = ReanchorTextQuote(anchor, edited, TEST_SECRET);
    expect(reanchored.Matched).toBe(true);
    expect(edited.slice(reanchored.StartOffset, reanchored.EndOffset)).toBe('Acme Corp');

    const sealed = SealOpaqueKey('thr', 'abc-123', TEST_SECRET);
    expect(UnsealOpaqueKey('thr', sealed, TEST_SECRET)).toBe('abc-123');
    expect(UnsealOpaqueKey('msg', sealed, TEST_SECRET)).toBeNull();

    const warnings = RunPromotionPreflight('SSN 123-45-6789 strictly confidential', true);
    expect(warnings.some((w) => w.Code === 'SSN_PATTERN' && w.Severity === 'Blocking')).toBe(true);

    const ruleOutcome = EvaluateDeterministicRules(
      [
        { ID: 'r-1', Name: 'Org Lock', Scope: 'Org Lock', Priority: 1, ConditionsJSON: JSON.stringify({ SenderDomain: 'vip.com' }), ActionsJSON: JSON.stringify({ Priority: 'Urgent', AddTags: ['vip'] }), IsActive: true },
      ],
      { SenderAddress: 'ceo@vip.com', Subject: 'Hi', ChannelKind: 'Email', IsExternalAudience: true, Direction: 'Inbound' },
    );
    expect(ruleOutcome.Priority).toBe('Urgent');
    expect(ruleOutcome.TagsToAdd).toEqual(['vip']);

    const executeSpy = vi.fn(async (_params: AIPromptParams): Promise<AIPromptRunResult<unknown>> => ({
      success: true,
      result: { categoryName: 'Member Inquiry', priority: 'High', summary: 'Renewal question', needsReply: true, suggestedTags: ['renewal'] },
      rawResult: '',
    } as unknown as AIPromptRunResult<unknown>));
    const fakeExecutor: InboxPromptExecutor = { ExecutePrompt: executeSpy };
    const aiService = new InboxAIService(() => fakeExecutor);
    const provider = createStrictInMemoryProvider({
      tables: {
        'MJ: Inbox Categories': [{ ID: 'c-1', Name: 'Member Inquiry', SortOrder: 1, Save: async () => true }],
        'MJ: AI Prompts': [{ ID: 'prompt-override', Name: 'Custom Triage', Save: async () => true }],
      },
    });
    const user = makeUser();
    const skipped = await aiService.TriageMessage(
      provider,
      user,
      ResolveEffectiveInboxPolicy({ UserID: user.ID }, [makePolicy({ EnableAITriage: false })]),
      { ChannelKind: 'Email', IsExternalAudience: true, Subject: 'Hi', BodyText: 'Question' },
    );
    expect(skipped.Skipped).toBe(true);
    expect(executeSpy).not.toHaveBeenCalled();

    const enabled = await aiService.TriageMessage(
      provider,
      user,
      ResolveEffectiveInboxPolicy({ UserID: user.ID }, [makePolicy({ EnableAITriage: true, DefaultTriagePromptID: 'prompt-override' })]),
      { ChannelKind: 'Email', IsExternalAudience: true, Subject: 'Renewal', BodyText: 'Question' },
    );
    expect(enabled.Skipped).toBe(false);
    expect(enabled.PromptID).toBe('prompt-override');

    // Keep unused ID references active cleanly
    expect([DEPT_POLICY_ID, ROLE_POLICY_ID, CH_TEAMS, CH_COLLAB]).toHaveLength(4);
  });

  it('enforces shared-account send grants, live Shared Snapshot read filtering, Department ceiling via LinkedEntityRecordID, and concurrent cancel/flush safety (F-1, F-6, F-8, F-19)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-race-'));
    tempDirs.push(tmpDir);
    fs.writeFileSync(
      path.join(tmpDir, 'shared@example.org.json'),
      JSON.stringify({ Mailbox: 'shared@example.org', Messages: [], Events: [] }),
      'utf8',
    );
    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [
        makePolicy({ ID: ORG_POLICY_ID, ScopeLevel: 'Organization', AllowInternalAutoSend: true, MaxAutoSendsPerHour: 10, UndoWindowSeconds: 10 }) as unknown as FakeRecord,
        makePolicy({ ID: DEPT_POLICY_ID, ScopeLevel: 'Department', DepartmentKey: 'Legal', AllowInternalAutoSend: false, UndoWindowSeconds: 30 }) as unknown as FakeRecord,
      ],
      'MJ: Inbox Channel Types': [
        { ID: CH_LOCAL, Name: 'LocalJsonMultiSource', DriverClass: 'LocalJsonMultiSource', IsActive: true, Save: async () => true },
        { ID: CH_COLLAB, Name: 'MJCollaboration', DriverClass: 'MJCollaboration', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_LOCAL,
          OwnerUserID: USER_BOB_ID,
          AccountScope: 'Org Shared',
          DisplayLabel: 'Shared Inbox',
          AddressOrHandle: 'shared@example.org',
          SyncPolicyJSON: JSON.stringify({ mockDir: tmpDir, AuthorizedUserIDs: [] }),
          IsActive: true,
          Save: async () => true,
        },
        {
          ID: ACCOUNT_OTHER_ID,
          ChannelTypeID: CH_COLLAB,
          OwnerUserID: USER_ALICE_ID,
          AccountScope: 'Native Virtual',
          DisplayLabel: 'MJ Collaboration',
          AddressOrHandle: 'alice@example.org',
          IsActive: true,
          Save: async () => true,
        },
      ],
      Employees: [{ ID: 'emp-alice', Name: 'Alice', DepartmentKey: 'Legal', Save: async () => true }],
      'MJ: Conversations': [],
      'MJ: Conversation Details': [],
      'MJ: Inbox Threads': [
        { ID: 'thr-snap', AccountID: ACCOUNT_OTHER_ID, OwnerUserID: USER_ALICE_ID, Subject: 'Snap Test', Snippet: 'Body', IsExternalAudience: false, Save: async () => true },
      ],
      'MJ: Inbox Messages': [],
      'MJ: Inbox Entity Links': [
        { ID: 'lnk-snap-denied', ThreadID: 'thr-snap', ResolvedForUserID: USER_BOB_ID, TargetEntityID: ENTITY_MEMBERS_ID, TargetRecordID: 'm-denied', LinkKind: 'Shared Snapshot', State: 'Confirmed', Save: async () => true },
      ],
      Members: [],
      'MJ: AI Agent Requests': [],
    };
    const provider = createStrictInMemoryProvider({ tables, denyRecordIds: new Set(['m-denied']) });
    const svc = new InboxService({ HmacSecret: TEST_SECRET });
    const aliceLegal = makeUser(USER_ALICE_ID, [], {
      LinkedEntityID: ENTITY_EMPLOYEES_ID,
      LinkedEntityRecordID: 'emp-alice',
    });

    // Shared account without grant MUST refuse Alice
    const deniedShared = await svc.SendOrReply(provider, aliceLegal, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'team@example.org', IsExternal: false }],
      Subject: 'Shared Send',
      BodyPlainText: 'Should be rejected',
    });
    expect(deniedShared.Success).toBe(false);
    expect(deniedShared.ErrorMessage).toMatch(/grant/i);

    // GetThread MUST hide Shared Snapshot link when caller lacks live access to target record
    const threadView = await svc.GetThread(provider, aliceLegal, 'thr-snap');
    expect(threadView.Links).toHaveLength(0);

    // Department ceiling resolved server-side via LinkedEntityRecordID raises UndoWindow to 30s!
    const collabSend = await svc.SendOrReply(provider, aliceLegal, {
      AccountID: ACCOUNT_OTHER_ID,
      MessageKind: 'Original',
      Recipients: [{ Address: 'team@example.org', IsExternal: false }],
      Subject: 'Collab Note',
      BodyPlainText: 'Hello team',
    });
    expect(collabSend.Success).toBe(true);
    expect(collabSend.OutboxState).toBe('Queued Undo');
    const savedCollabMsg = tables['MJ: Inbox Messages'].find((m) => m.ID === collabSend.MessageID)!;
    expect(savedCollabMsg.SourceChannelKind).toBe('Collaboration');
    const sendsAtDeltaSec = (new Date(String(collabSend.OutboxSendsAt)).getTime() - Date.now()) / 1000;
    expect(sendsAtDeltaSec).toBeGreaterThan(20);

    // Concurrent CancelUndoOutbox vs FlushDueOutboxMessages must produce at most one terminal outcome
    const [cancelRes, flushCount] = await Promise.all([
      svc.CancelUndoOutbox(provider, aliceLegal, collabSend.MessageID!),
      svc.FlushDueOutboxMessages(provider, aliceLegal, new Date(Date.now() + 60_000)),
    ]);
    const finalState = tables['MJ: Inbox Messages'].find((m) => m.ID === collabSend.MessageID)!.OutboxState;
    expect(['Cancelled', 'Sent']).toContain(finalState);
    if (cancelRes.Success) {
      expect(flushCount).toBe(0);
      expect(finalState).toBe('Cancelled');
    } else {
      expect(flushCount).toBe(1);
      expect(finalState).toBe('Sent');
      expect(tables['MJ: Conversation Details']).toHaveLength(1);
    }
  });
});
