import { describe, expect, it, vi } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  BaseInboxAgentExtension,
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  CreateTextQuoteAnchor,
  DeterministicT0Resolver,
  EvaluateDeterministicRules,
  EvaluateSendGovernance,
  InboxAgentExtensionRegistry,
  InboxAIService,
  InboxChannelRegistry,
  InboxEntityResolverRegistry,
  InboxPromotionSinkRegistry,
  InboxService,
  LoadInboxServer,
  ReanchorTextQuote,
  ResolveEffectiveInboxPolicy,
  RunPromotionPreflight,
  SealOpaqueKey,
  SendInboxMessageAction,
  UnsealOpaqueKey,
  VerifyAudienceHash,
  VerifyTextQuoteAnchor,
  ApplyRedactions,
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

// Ensure decorators run
LoadInboxServer();

const TEST_SECRET = 'unit-test-inbox-hmac-secret';
const ORG_POLICY_ID = '10000000-0000-4000-8000-000000000001';
const DEPT_POLICY_ID = '10000000-0000-4000-8000-000000000002';
const ROLE_POLICY_ID = '10000000-0000-4000-8000-000000000003';
const USER_POLICY_ID = '10000000-0000-4000-8000-000000000004';
const ROLE_SALES_ID = '20000000-0000-4000-8000-000000000001';
const USER_ALICE_ID = '30000000-0000-4000-8000-000000000001';
const CH_OUTLOOK = '40000000-0000-4000-8000-000000000001';
const CH_TEAMS = '40000000-0000-4000-8000-000000000002';
const CH_SLACK = '40000000-0000-4000-8000-000000000003';
const ACCOUNT_ID = '50000000-0000-4000-8000-000000000001';
const ENTITY_MEMBERS_ID = '60000000-0000-4000-8000-000000000001';
const AGENT_RUN_ID = '70000000-0000-4000-8000-000000000001';
const ACTION_LOG_ID = '80000000-0000-4000-8000-000000000001';
const AGENT_ID = '90000000-0000-4000-8000-000000000001';

function makeUser(id: string = USER_ALICE_ID, roles: string[] = [ROLE_SALES_ID]): UserInfo {
  return {
    ID: id,
    Name: 'Alice Example',
    Email: 'alice@example.org',
    Type: 'User',
    UserRoles: roles.map((RoleID) => ({ RoleID })),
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
    ConfigJSON: null,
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
    _event: InboxHookEvent,
    tools: PrincipalScopedInboxTools,
  ): Promise<void> {
    await tools.ApplyTag('thr-1', 'briefed');
  }
}

interface FakeRecord extends Record<string, unknown> {
  ID: string;
  Save: () => Promise<boolean>;
  LatestResult?: { CompleteMessage: string };
}

function createInMemoryProvider(opts: {
  tables: Record<string, FakeRecord[]>;
  entities?: Array<{ ID: string; Name: string; FirstPrimaryKey: { Name: string }; NameField?: { Name: string }; Fields: Array<{ Name: string; IncludeInUserSearchAPI?: boolean; IsNameField?: boolean }> }>;
  denyEntity?: string;
}): IMetadataProvider {
  const entities = opts.entities ?? [
    {
      ID: ENTITY_MEMBERS_ID,
      Name: 'Members',
      FirstPrimaryKey: { Name: 'ID' },
      NameField: { Name: 'Name' },
      Fields: [{ Name: 'ID' }, { Name: 'Name', IsNameField: true }],
    },
    {
      ID: '60000000-0000-4000-8000-000000000002',
      Name: 'MJ: Inbox Threads',
      FirstPrimaryKey: { Name: 'ID' },
      Fields: [{ Name: 'ID' }],
    },
  ];

  let seq = 1;
  const provider = {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    GetEntityObject: async (entityName: string) => {
      const bucket = (opts.tables[entityName] ??= []);
      const rec: FakeRecord = {
        ID: `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
        Save: async () => {
          const existing = bucket.findIndex((r) => r.ID === rec.ID);
          if (existing >= 0) bucket[existing] = rec;
          else bucket.push(rec);
          return true;
        },
        GetAll: () => ({ ...rec }),
      };
      return rec;
    },
    RunView: async (params: { EntityName: string; ExtraFilter?: string; MaxRows?: number }) => {
      if (opts.denyEntity && params.EntityName === opts.denyEntity) {
        return { Success: false, Results: [], ErrorMessage: 'Permission denied by RLS' };
      }
      const rows = opts.tables[params.EntityName] ?? [];
      let filtered = [...rows];
      if (params.ExtraFilter) {
        const idMatch = params.ExtraFilter.match(/(?:^|\s)ID\s*=\s*'([^']+)'/i);
        if (idMatch) filtered = filtered.filter((r) => String(r.ID).toLowerCase() === idMatch[1].toLowerCase());
        const ownerMatch = params.ExtraFilter.match(/OwnerUserID\s*=\s*'([^']+)'/i);
        if (ownerMatch) {
          const allowNull = /OwnerUserID\s+IS\s+NULL/i.test(params.ExtraFilter);
          filtered = filtered.filter((r) => {
            const val = r.OwnerUserID;
            return (allowNull && (val === null || val === undefined)) || String(val ?? '').toLowerCase() === ownerMatch[1].toLowerCase();
          });
        }
        if (/OutboxState\s*=\s*'Queued Undo'/i.test(params.ExtraFilter)) {
          filtered = filtered.filter((r) => r.OutboxState === 'Queued Undo');
        }
        if (/IsActive\s*=\s*1/i.test(params.ExtraFilter)) {
          filtered = filtered.filter((r) => r.IsActive !== false && r.IsActive !== 0);
        }
        if (/AuthoredBy\s*=\s*'Agent Auto Send'/i.test(params.ExtraFilter)) {
          filtered = filtered.filter((r) => r.AuthoredBy === 'Agent Auto Send');
        }
      }
      if (params.MaxRows) filtered = filtered.slice(0, params.MaxRows);
      return { Success: true, Results: filtered, ErrorMessage: '' };
    },
  };
  return provider as unknown as IMetadataProvider;
}

describe('Unified Inbox v3 — Core Engine & Governance Suite', () => {
  it('resolves all 4 plugin registries via ClassFactory and keeps agent extensions zero-call when disabled', async () => {
    const channelRegistry = new InboxChannelRegistry();
    expect(channelRegistry.ResolveDriver('OutlookGraph').DriverClass).toBe('OutlookGraph');
    expect(channelRegistry.ResolveDriver('TeamsDelegatedChat').DriverClass).toBe('TeamsDelegatedChat');
    expect(channelRegistry.ResolveDriver('MJCollaboration').DriverClass).toBe('MJCollaboration');
    expect(channelRegistry.ResolveDriver('SharedMailbox').DriverClass).toBe('SharedMailbox');
    expect(channelRegistry.ResolveDriver('LocalJsonMultiSource').DriverClass).toBe('LocalJsonMultiSource');

    const resolverRegistry = new InboxEntityResolverRegistry();
    const t0 = resolverRegistry.ResolveDriver('DeterministicT0');
    expect(t0.RequiresAI).toBe(false);

    const sinkRegistry = new InboxPromotionSinkRegistry();
    expect(sinkRegistry.ResolveDriver('CoreInboxSnapshot').DriverClass).toBe('CoreInboxSnapshot');
    expect(sinkRegistry.ResolveDriver('BizAppsActivity').DriverClass).toBe('BizAppsActivity');
    expect(sinkRegistry.ResolveDriver('BizAppsCollaboration').DriverClass).toBe('BizAppsCollaboration');

    const extRegistry = new InboxAgentExtensionRegistry();
    const principal: InboxPrincipalContext = { UserID: USER_ALICE_ID, ContextUser: makeUser(), IsSystem: false };
    const spy = vi.spyOn(extRegistry, 'ResolveDriver');

    // 0 enabled extensions => empty {} and 0 calls
    const empty = await extRegistry.CollectSlotContributions(
      principal,
      [{ DriverClass: 'TestBriefingExtension', IsEnabled: false, Priority: 1 }],
      { Subject: 'Test' },
    );
    expect(empty).toEqual({});
    expect(spy).not.toHaveBeenCalled();

    // Enabled extension contributes cleanly
    const active = await extRegistry.CollectSlotContributions(
      principal,
      [{ DriverClass: 'TestBriefingExtension', IsEnabled: true, Priority: 1 }],
      { Subject: 'Q1 Plan' },
    );
    expect(active.TopBannerSlot).toHaveLength(1);
    expect(active.TopBannerSlot?.[0].Title).toBe('Briefing for Q1 Plan');
    expect(TestBriefingExtension).toBeDefined();
  });

  it('enforces 3-tier monotonic governance (Org -> Dept/Role -> User): tighten allowed, weaken blocked', () => {
    const policies: InboxGovernancePolicyRecord[] = [
      makePolicy({
        ID: ORG_POLICY_ID,
        ScopeLevel: 'Organization',
        AllowExternalAutoSend: false,
        AllowInternalAutoSend: true,
        RequireApprovalForExternal: true,
        MaxAutoSendsPerHour: 10,
        UndoWindowSeconds: 10,
        BodyRetentionDays: 90,
        AllowedChannelTypeIDsJSON: JSON.stringify([CH_OUTLOOK, CH_TEAMS]),
        EnableAITriage: true,
        DefaultTriagePromptID: 'prompt-org',
      }),
      makePolicy({
        ID: DEPT_POLICY_ID,
        ScopeLevel: 'Department',
        DepartmentKey: 'Sales',
        AllowExternalAutoSend: true, // Attempt to WEAKEN Org false -> MUST STAY false
        AllowInternalAutoSend: true,
        RequireApprovalForExternal: false, // Attempt to WEAKEN Org true -> MUST STAY true
        MaxAutoSendsPerHour: 5, // Tightens 10 -> 5
        UndoWindowSeconds: 20, // Raises floor 10 -> 20
        BodyRetentionDays: 60, // Tightens 90 -> 60
        AllowedChannelTypeIDsJSON: JSON.stringify([CH_OUTLOOK, CH_SLACK]), // Intersection -> [CH_OUTLOOK]
        EnableAITriage: true,
        DefaultTriagePromptID: 'prompt-dept',
      }),
      makePolicy({
        ID: ROLE_POLICY_ID,
        ScopeLevel: 'Role',
        RoleID: ROLE_SALES_ID,
        AllowExternalAutoSend: true, // MUST STAY false
        AllowInternalAutoSend: false, // Tightens true -> false
        RequireApprovalForExternal: false, // MUST STAY true
        MaxAutoSendsPerHour: 8, // Cannot exceed Dept ceiling 5
        UndoWindowSeconds: 15, // Cannot drop below Dept floor 20
        BodyRetentionDays: 120, // Cannot exceed Dept ceiling 60
        EnableAITriage: true,
      }),
      makePolicy({
        ID: USER_POLICY_ID,
        ScopeLevel: 'User',
        UserID: USER_ALICE_ID,
        AllowExternalAutoSend: true, // MUST STAY false
        AllowInternalAutoSend: true, // MUST STAY false (locked by Role)
        RequireApprovalForExternal: false, // MUST STAY true (locked by Org)
        MaxAutoSendsPerHour: 50, // MUST STAY 5
        UndoWindowSeconds: 0, // MUST STAY 20
        BodyRetentionDays: 365, // MUST STAY 60
        EnableAITriage: true,
        DefaultTriagePromptID: 'prompt-user-override', // User override allowed for swappable prompt
      }),
    ];

    const resolved = ResolveEffectiveInboxPolicy(
      { UserID: USER_ALICE_ID, RoleIDs: [ROLE_SALES_ID], DepartmentKey: 'Sales' },
      policies,
    );

    expect(resolved.EffectivePolicy.AllowExternalAutoSend).toBe(false);
    expect(resolved.EffectivePolicy.AllowInternalAutoSend).toBe(false);
    expect(resolved.EffectivePolicy.RequireApprovalForExternal).toBe(true);
    expect(resolved.EffectivePolicy.MaxAutoSendsPerHour).toBe(5);
    expect(resolved.EffectivePolicy.UndoWindowSeconds).toBe(20);
    expect(resolved.EffectivePolicy.BodyRetentionDays).toBe(60);
    expect(resolved.EffectivePolicy.AllowedChannelTypeIDs).toEqual([CH_OUTLOOK]);
    expect(resolved.EffectivePolicy.DefaultTriagePromptID).toBe('prompt-user-override');
    expect(resolved.LockedByTier.AllowExternalAutoSend).toBe('Organization');
    expect(resolved.LockedByTier.RequireApprovalForExternal).toBe('Organization');
    expect(resolved.LockedByTier.AllowInternalAutoSend).toBe('Role');
    expect(resolved.LockedByTier.UndoWindowSeconds).toBe('Department');
    expect(resolved.LockedByTier.MaxAutoSendsPerHour).toBe('Department');

    const deniedChannelDecision = EvaluateSendGovernance(resolved, CH_TEAMS, false, 0, true);
    expect(deniedChannelDecision.ChannelAllowed).toBe(false);
    expect(deniedChannelDecision.AllowedToSend).toBe(false);
  });

  it('routes Send Inbox Message Action to Draft + Approval Request with full audit fields when auto-send is forbidden', async () => {
    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [makePolicy({}) as unknown as FakeRecord],
      'MJ: Inbox Accounts': [
        {
          ID: ACCOUNT_ID,
          ChannelTypeID: CH_OUTLOOK,
          OwnerUserID: USER_ALICE_ID,
          IsActive: true,
          Save: async () => true,
        },
      ],
      'MJ: AI Agent Runs': [
        {
          ID: AGENT_RUN_ID,
          AgentID: AGENT_ID,
          Save: async () => true,
        },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
      'MJ: AI Agent Requests': [],
    };
    const provider = createInMemoryProvider({ tables });
    const action = new SendInboxMessageAction();
    const params = {
      ContextUser: makeUser(),
      Provider: provider,
      ActionExecutionLogID: ACTION_LOG_ID,
      Params: [
        { Name: 'AccountID', Value: ACCOUNT_ID, Type: 'Input' as const },
        { Name: 'RecipientsJSON', Value: JSON.stringify([{ Address: 'external@client.com', IsExternal: true }]), Type: 'Input' as const },
        { Name: 'Subject', Value: 'Renewal Follow-Up', Type: 'Input' as const },
        { Name: 'BodyPlainText', Value: 'Hello, checking in on your renewal.', Type: 'Input' as const },
        { Name: 'InitiatedByAgentRunID', Value: AGENT_RUN_ID, Type: 'Input' as const },
      ],
    };

    const result = await action.Run(params as unknown as Parameters<typeof action.Run>[0]);
    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('PENDING_APPROVAL');

    const msgs = tables['MJ: Inbox Messages'];
    expect(msgs).toHaveLength(1);
    expect(msgs[0].OutboxState).toBe('Pending Approval');
    expect(msgs[0].IsDraft).toBe(true);
    expect(msgs[0].InitiatedByAgentRunID).toBe(AGENT_RUN_ID);
    expect(msgs[0].ActionExecutionLogID).toBe(ACTION_LOG_ID);
    expect(msgs[0].ApprovalRequestID).toBeDefined();
    expect(typeof msgs[0].GovernanceDecisionJSON).toBe('string');

    const approvals = tables['MJ: AI Agent Requests'];
    expect(approvals).toHaveLength(1);
    expect(approvals[0].AgentID).toBe(AGENT_ID);
    expect(approvals[0].Status).toBe('Requested');
  });

  it('supports Compose, Reply, External AudienceHash TOCTOU rejection, and 10s Server Undo Outbox cancel/flush', async () => {
    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Governance Policies': [makePolicy({ UndoWindowSeconds: 10 }) as unknown as FakeRecord],
      'MJ: Inbox Channel Types': [
        { ID: CH_OUTLOOK, Name: 'OutlookGraph', DriverClass: 'OutlookGraph', IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Accounts': [
        { ID: ACCOUNT_ID, ChannelTypeID: CH_OUTLOOK, OwnerUserID: USER_ALICE_ID, IsActive: true, Save: async () => true },
      ],
      'MJ: Inbox Threads': [],
      'MJ: Inbox Messages': [],
    };
    const provider = createInMemoryProvider({ tables });
    const user = makeUser();
    const svc = new InboxService({ HmacSecret: TEST_SECRET });

    // Reject external send without acknowledgement
    const externalRecipients = [{ Address: 'buyer@external.io', IsExternal: true }];
    const blocked = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: externalRecipients,
      Subject: 'Proposal',
      BodyPlainText: 'Attached proposal',
      ExternalAcknowledged: false,
    });
    expect(blocked.Success).toBe(false);

    // Reject TOCTOU mismatch when audience changed
    const originalHash = ComputeAudienceHash([{ Address: 'team@example.org', IsExternal: false }], TEST_SECRET);
    expect(VerifyAudienceHash([{ Address: 'team@example.org', IsExternal: false }], originalHash, TEST_SECRET)).toBe(true);
    const toctou = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: externalRecipients,
      Subject: 'Proposal',
      BodyPlainText: 'Body',
      ExpectedAudienceHash: originalHash,
      ExternalAcknowledged: true,
    });
    expect(toctou.Success).toBe(false);
    expect(toctou.ErrorMessage).toContain('TOCTOU');

    // Valid compose queues into 10s Undo Outbox
    const expectedHash = ComputeAudienceHash(externalRecipients, TEST_SECRET);
    const queued = await svc.SendOrReply(provider, user, {
      AccountID: ACCOUNT_ID,
      MessageKind: 'Original',
      Recipients: externalRecipients,
      Subject: 'Proposal',
      BodyPlainText: 'Valid proposal text',
      ExpectedAudienceHash: expectedHash,
      ExternalAcknowledged: true,
    });
    expect(queued.Success).toBe(true);
    expect(queued.OutboxState).toBe('Queued Undo');
    expect(queued.MessageID).toBeDefined();

    // CancelUndoOutbox turns queued send back into draft
    const cancelled = await svc.CancelUndoOutbox(provider, user, queued.MessageID!);
    expect(cancelled.Success).toBe(true);
    expect(tables['MJ: Inbox Messages'][0].OutboxState).toBe('Cancelled');
    expect(tables['MJ: Inbox Messages'][0].IsDraft).toBe(true);

    // Queue a Reply and flush it after grace period elapses
    const reply = await svc.SendOrReply(provider, user, {
      ThreadID: queued.ThreadID,
      MessageKind: 'Reply',
      Recipients: externalRecipients,
      Subject: 'Re: Proposal',
      BodyPlainText: 'Follow-up reply',
      ExternalAcknowledged: true,
    });
    expect(reply.OutboxState).toBe('Queued Undo');
    const flushedCount = await svc.FlushDueOutboxMessages(provider, user, new Date(Date.now() + 15_000));
    expect(flushedCount).toBe(1);
    expect(tables['MJ: Inbox Messages'][1].OutboxState).toBe('Sent');
  });

  it('verifies keyed HMAC-SHA-256 TextQuoteAnchor, Reanchor(), opaque keys, and blocks unauthorized T0 hovercards', async () => {
    const original = 'Please review renewal for Acme Corp before Friday. Also mention Acme Corp in the notes.';
    const firstIdx = original.indexOf('Acme Corp');
    const anchor = CreateTextQuoteAnchor(original, firstIdx, firstIdx + 'Acme Corp'.length, TEST_SECRET);
    expect(anchor.CanonicalDigest).toBe(ComputeCanonicalDigest(original, TEST_SECRET));
    expect(VerifyTextQuoteAnchor(anchor, original, TEST_SECRET)).toBe(true);
    expect(VerifyTextQuoteAnchor(anchor, original, 'wrong-secret')).toBe(false);

    const edited = 'URGENT: Please review renewal for Acme Corp before Friday. Also mention Acme Corp in the notes.';
    const reanchored = ReanchorTextQuote(anchor, edited, TEST_SECRET);
    expect(reanchored.Matched).toBe(true);
    expect(reanchored.Reanchored).toBe(true);
    expect(edited.slice(reanchored.StartOffset, reanchored.EndOffset)).toBe('Acme Corp');

    const sealed = SealOpaqueKey('thr', 'abc-123', TEST_SECRET);
    expect(UnsealOpaqueKey('thr', sealed, TEST_SECRET)).toBe('abc-123');
    expect(UnsealOpaqueKey('msg', sealed, TEST_SECRET)).toBeNull();
    expect(UnsealOpaqueKey('thr', sealed, 'bad-key')).toBeNull();

    // T0 live RLS blocks unauthorized caller
    const restrictedProvider = createInMemoryProvider({
      tables: { Members: [{ ID: 'm-1', Name: 'Acme Corp', Save: async () => true }] },
      denyEntity: 'Members',
    });
    const resolver = new DeterministicT0Resolver();
    const hover = await resolver.VerifyLiveRecordAccess(
      restrictedProvider,
      { UserID: USER_ALICE_ID, ContextUser: makeUser(), IsSystem: false },
      ENTITY_MEMBERS_ID,
      'm-1',
    );
    expect(hover.Allowed).toBe(false);
  });

  it('runs promotion preflight checks, click-to-redact SharedSnapshot redactions, and deterministic rules', () => {
    const body = 'Client SSN is 123-45-6789 and note is strictly confidential.';
    const warnings = RunPromotionPreflight(body, true);
    expect(warnings.some((w) => w.Code === 'SSN_PATTERN' && w.Severity === 'Blocking')).toBe(true);
    expect(warnings.some((w) => w.Code === 'PRIVILEGED_NOTICE' && w.Severity === 'Warning')).toBe(true);
    expect(warnings.some((w) => w.Code === 'EXTERNAL_AUDIENCE')).toBe(true);

    const ssnIdx = body.indexOf('123-45-6789');
    const anchor = CreateTextQuoteAnchor(body, ssnIdx, ssnIdx + '123-45-6789'.length, TEST_SECRET);
    const redacted = ApplyRedactions(body, [{ Anchor: anchor, ReplacementLabel: '[SSN REDACTED]' }], TEST_SECRET);
    expect(redacted.RedactedText).toBe('Client SSN is [SSN REDACTED] and note is strictly confidential.');
    expect(RunPromotionPreflight(redacted.RedactedText, false).some((w) => w.Severity === 'Blocking')).toBe(false);

    const ruleOutcome = EvaluateDeterministicRules(
      [
        {
          ID: 'r-user',
          Name: 'User rule',
          Scope: 'User',
          Priority: 1,
          ConditionsJSON: JSON.stringify({ SenderDomain: 'vip.com' }),
          ActionsJSON: JSON.stringify({ CategoryName: 'FYI / Updates', AddTags: ['user-tag'] }),
          IsActive: true,
        },
        {
          ID: 'r-lock',
          Name: 'Org lock',
          Scope: 'Org Lock',
          Priority: 50,
          ConditionsJSON: JSON.stringify({ SenderDomain: 'vip.com', SubjectContains: 'security' }),
          ActionsJSON: JSON.stringify({ CategoryName: 'Security / Compliance', Priority: 'Urgent', AddTags: ['sec'] }),
          IsActive: true,
        },
      ],
      {
        SenderAddress: 'ciso@vip.com',
        Subject: 'Security notice',
        ChannelKind: 'Email',
        IsExternalAudience: true,
        Direction: 'Inbound',
      },
    );
    expect(ruleOutcome.CategoryName).toBe('Security / Compliance');
    expect(ruleOutcome.Priority).toBe('Urgent');
    expect(ruleOutcome.TagsToAdd).toEqual(['sec', 'user-tag']);
  });

  it('bypasses AI triage at $0 when disabled and dynamically injects categories when enabled', async () => {
    let capturedData: Record<string, unknown> | undefined;
    const executeSpy = vi.fn(async (params: AIPromptParams): Promise<AIPromptRunResult<unknown>> => {
      capturedData = params.data;
      return {
        success: true,
        result: {
          categoryName: 'Member Inquiry',
          priority: 'High',
          summary: 'Member asks about renewal invoice.',
          needsReply: true,
          suggestedTags: ['renewal'],
        },
        rawResult: '',
      } as unknown as AIPromptRunResult<unknown>;
    });
    const fakeExecutor: InboxPromptExecutor = { ExecutePrompt: executeSpy };
    const aiService = new InboxAIService(() => fakeExecutor);

    const tables: Record<string, FakeRecord[]> = {
      'MJ: Inbox Categories': [
        { ID: 'c-1', Name: 'Member Inquiry', Description: 'Questions from members', SortOrder: 1, Save: async () => true },
      ],
      'MJ: AI Prompts': [
        { ID: 'prompt-override', Name: 'Custom Triage', Save: async () => true },
        { ID: 'prompt-draft', Name: 'Inbox: Draft Reply', Save: async () => true },
      ],
    };
    const provider = createInMemoryProvider({ tables });
    const user = makeUser();

    // $0 bypass when EnableAITriage = false
    const skipped = await aiService.TriageMessage(
      provider,
      user,
      ResolveEffectiveInboxPolicy({ UserID: user.ID }, [makePolicy({ EnableAITriage: false })]),
      { ChannelKind: 'Email', IsExternalAudience: true, Subject: 'Hi', BodyText: 'Question' },
    );
    expect(skipped.Skipped).toBe(true);
    expect(executeSpy).not.toHaveBeenCalled();

    // Enabled + per-user prompt override dynamically injects active categories
    const enabled = await aiService.TriageMessage(
      provider,
      user,
      ResolveEffectiveInboxPolicy({ UserID: user.ID }, [
        makePolicy({ EnableAITriage: true, DefaultTriagePromptID: 'prompt-override' }),
      ]),
      { ChannelKind: 'Email', IsExternalAudience: true, Subject: 'Invoice', BodyText: 'Need my renewal invoice.' },
    );
    expect(enabled.Skipped).toBe(false);
    expect(enabled.PromptID).toBe('prompt-override');
    expect(enabled.CategoryName).toBe('Member Inquiry');
    expect(enabled.Priority).toBe('High');
    expect(String(capturedData?.categoriesList)).toContain('Member Inquiry: Questions from members');

    // Draft reply blocked when AllowAgentDrafting = false
    const blockedDraft = await aiService.GenerateDraftReply(
      provider,
      user,
      ResolveEffectiveInboxPolicy({ UserID: user.ID }, [makePolicy({ AllowAgentDrafting: false })]),
      { ChannelKind: 'Email', MessageKind: 'Reply', IsExternalAudience: true, Subject: 'Invoice', ThreadHistory: '...' },
    );
    expect(blockedDraft.Success).toBe(false);
  });
});
