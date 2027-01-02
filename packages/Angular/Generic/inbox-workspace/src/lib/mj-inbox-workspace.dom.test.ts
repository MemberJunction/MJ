import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult, UserInfo } from '@memberjunction/core';
import {
  BuildComposeSubmission,
  BuildReplySubmission,
  CreateFailClosedGovernancePolicy,
  CreateNewComposeDraft,
  CreateThreadReplyDraft,
  DecideSurface,
  ValidateComposerDraft,
  type InboxEffectiveGovernanceState,
  type InboxParticipantModel,
  type InboxWorkspaceLayoutPrefs,
  type InboxRuleModel,
} from '@memberjunction/inbox-core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
  InboxRemoteDataAdapter,
  MapAccountHealth,
  MapAccountScope,
  MapChannelCategory,
  MapEntityLinkState,
  MapOutboxState,
  MapThreadStatus,
  ParseSlotContributionsJSON,
  RuleModelToServerJson,
  ServerRuleRowToModel,
  type InboxAccountRow,
  type InboxChannelTypeRow,
  type InboxEntityLinkRow,
  type InboxMessageRow,
  type InboxRuleRow,
  type InboxThreadRow,
  type InboxThreadSummaryRow,
  type ReanchoredInboxLinkRow,
  type SharedSnapshotSummaryRow,
} from './inbox-remote-adapter';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';
import { MJInboxRecordTimelineComponent } from './mj-inbox-record-timeline.component';

const CONTRACT_HMAC_SECRET = 'test-l3a-contract-hmac-secret';

function computeServerAudienceHash(recipients: ReadonlyArray<InboxParticipantModel>): string {
  const canonical = recipients
    .map((r) => `${(r.Role ?? 'To').toLowerCase()}:${r.Address.trim().toLowerCase()}:${r.IsExternal ? '1' : '0'}`)
    .sort()
    .join('|');
  return createHmac('sha256', CONTRACT_HMAC_SECRET).update(canonical, 'utf8').digest('hex');
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createEntityStub(id: string, name: string, pk = 'ID', nameField = 'Name', fields: string[] = ['ID', 'Name']) {
  return {
    ID: id,
    Name: name,
    DisplayNameOrName: name,
    FirstPrimaryKey: { Name: pk },
    PrimaryKeys: [{ Name: pk }],
    NameField: { Name: nameField },
    ReadableNameField: () => ({ Name: nameField }),
    IsFieldReadableByUser: () => true,
    Fields: fields.map((f) => ({ Name: f })),
  };
}

function createMockProvider(
  routeHandler: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
  runViewHandler?: (params: { EntityName: string; ExtraFilter?: string }) => Promise<{ Success: boolean; Results: unknown[] }>,
): IMetadataProvider {
  const entityMap: Record<string, ReturnType<typeof createEntityStub>> = {
    Members: createEntityStub('ent-members', 'Members', 'ID', 'FullName', ['ID', 'FullName', 'Email']),
    'MJ: Companies': createEntityStub('ent-companies', 'MJ: Companies', 'ID', 'Name', ['ID', 'Name', 'Domain']),
    'MJ: Users': createEntityStub('ent-users', 'MJ: Users', 'ID', 'Name', ['ID', 'Name', 'Email']),
    'MJ: Employees': createEntityStub('ent-employees', 'MJ: Employees', 'ID', 'LastName', ['ID', 'FirstName', 'LastName', 'Email', 'Title']),
    'MJ: AI Prompts': createEntityStub('ent-prompts', 'MJ: AI Prompts', 'ID', 'Name', ['ID', 'Name', 'Description']),
    'MJ: Inbox Governance Policies': createEntityStub('ent-gov', 'MJ: Inbox Governance Policies', 'ID', 'Name', ['ID', 'Name']),
    'MJ: Inbox Promotion Sinks': createEntityStub('ent-sinks', 'MJ: Inbox Promotion Sinks', 'ID', 'DisplayName', ['ID', 'DisplayName']),
  };

  return {
    CurrentUser: { ID: 'user-1', Name: 'Test User', Email: 'test@acme.internal' } as UserInfo,
    EntityByName: (name: string) =>
      entityMap[name] as unknown as ReturnType<IMetadataProvider['EntityByName']>,
    RouteOperation: vi.fn(routeHandler),
    RunView: vi.fn(
      runViewHandler ??
        (async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: AI Prompts') {
            return {
              Success: true,
              Results: [
                { ID: 'prompt-triage-1', Name: 'Inbox: Categorize & Prioritize Message', Description: 'Fast triage' },
                { ID: 'prompt-draft-1', Name: 'Inbox: Draft Reply', Description: 'Reply drafter' },
              ],
            };
          }
          if (params.EntityName === 'MJ: Inbox Governance Policies') {
            return { Success: true, Results: [{ ID: 'user-policy-existing-1' }] };
          }
          if (params.EntityName === 'MJ: Inbox Promotion Sinks') {
            return {
              Success: true,
              Results: [
                {
                  ID: 'sink-1',
                  Name: 'Core Snapshot',
                  DisplayName: 'Core Inbox Snapshot',
                  DriverClass: 'CoreInboxSnapshot',
                  SupportsRedaction: true,
                  SupportsWORM: false,
                },
              ],
            };
          }
          if (params.EntityName === 'MJ: Companies') {
            return {
              Success: true,
              Results: [{ ID: 'comp-1', Name: 'Meridian Corp', Domain: 'meridian.org' }],
            };
          }
          if (params.EntityName === 'MJ: Employees') {
            return {
              Success: true,
              Results: [{ ID: 'emp-1', FirstName: 'Jordan', LastName: 'Lee', Email: 'jordan@acme.internal', Title: 'VP Ops' }],
            };
          }
          if (params.EntityName === 'Members') {
            return {
              Success: true,
              Results: [{ ID: 'rec-101', FullName: 'Elena Vance', Email: 'elena@memberorg.org' }],
            };
          }
          return { Success: true, Results: [] };
        }),
    ),
  } as unknown as IMetadataProvider;
}

describe('@memberjunction/ng-inbox-workspace (L3A Strict Entity & Server Contract Suite)', () => {
  it('F-13: exhaustively maps every generated MJ entity enum value accurately with zero optimistic defaults', () => {
    expect(MapChannelCategory('First Party')).toBe('FirstParty');
    expect(MapChannelCategory('Open App')).toBe('OpenApp');
    expect(MapChannelCategory('Custom')).toBe('Custom');

    expect(MapAccountScope('Personal')).toBe('Personal');
    expect(MapAccountScope('Org Shared')).toBe('OrgShared');
    expect(MapAccountScope('Native Virtual')).toBe('NativeVirtual');

    expect(MapAccountHealth('Healthy')).toBe('Healthy');
    expect(MapAccountHealth('Reauth Required')).toBe('ReauthRequired');
    expect(MapAccountHealth('Throttled')).toBe('Throttled');
    expect(MapAccountHealth('Disconnected')).toBe('Disconnected');

    expect(MapThreadStatus('Open')).toBe('Open');
    expect(MapThreadStatus('Snoozed')).toBe('Snoozed');
    expect(MapThreadStatus('Archived')).toBe('Archived');
    expect(MapThreadStatus('Trash')).toBe('Trash');

    expect(MapOutboxState('Queued Undo')).toBe('Queued');
    expect(MapOutboxState('Pending Approval')).toBe('Pending Approval');
    expect(MapOutboxState('Sending')).toBe('Sending');
    expect(MapOutboxState('Sent')).toBe('Sent');
    expect(MapOutboxState('Cancelled')).toBe('Cancelled');
    expect(MapOutboxState('Failed')).toBe('Failed');
    expect(MapOutboxState('None')).toBe('None');

    expect(MapEntityLinkState('Active')).toBe('Active');
    expect(MapEntityLinkState('Confirmed')).toBe('Confirmed');
    expect(MapEntityLinkState('Corrected')).toBe('Corrected');
    expect(MapEntityLinkState('Dismissed')).toBe('Dismissed');
    expect(MapEntityLinkState('Retracted')).toBe('Retracted');
  });

  it('F-6: translates deterministic Inbox rules bidirectionally to server schema, preserves unrepresented keys on toggle, and stores server RuleID', async () => {
    const complexServerRule: InboxRuleRow = {
      ID: 'rule-srv-1',
      Name: 'External Billing Auto-Archive',
      Scope: 'User',
      Priority: 50,
      ConditionsJSON: JSON.stringify({
        SenderDomain: 'billing.partner.org',
        IsExternalAudience: true,
        SubjectContains: 'Invoice',
      }),
      ActionsJSON: JSON.stringify({
        AddTags: ['Billing', 'Finance'],
        Archive: true,
        SnoozeMinutes: 30,
      }),
      IsActive: true,
    };

    const uiModel = ServerRuleRowToModel(complexServerRule);
    expect(uiModel.ConditionField).toBe('SenderDomain');
    expect(uiModel.ConditionValue).toBe('billing.partner.org');
    expect(uiModel.ActionType).toBe('AddTags');
    expect(uiModel.ActionValue).toBe('Billing, Finance');

    // Toggle IsActive ONLY -> MUST preserve ALL original server conditions & actions verbatim!
    const toggledPayload = RuleModelToServerJson({ ...uiModel, IsActive: false });
    expect(JSON.parse(toggledPayload.ConditionsJSON)).toEqual({
      SenderDomain: 'billing.partner.org',
      IsExternalAudience: true,
      SubjectContains: 'Invoice',
    });
    expect(JSON.parse(toggledPayload.ActionsJSON)).toEqual({
      AddTags: ['Billing', 'Finance'],
      Archive: true,
      SnoozeMinutes: 30,
    });

    // Brand-new UI rule emits real server keys (NEVER { Field, Value } or { Type, Value })
    const newRule: InboxRuleModel = {
      ID: 'rule-temp-123',
      Name: 'Snooze Newsletters',
      Scope: 'User',
      Priority: 100,
      ConditionField: 'SubjectContains',
      ConditionValue: 'digest',
      ActionType: 'SnoozeMinutes',
      ActionValue: '120',
      IsActive: true,
    };
    const savedCalls: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      if (key === 'Inbox.SaveRule') {
        savedCalls.push(input);
        return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, RuleID: 'server-uuid-rule-9' } };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });
    const adapter = new InboxRemoteDataAdapter(provider);
    const saveRes = await adapter.SaveRule(newRule);
    expect(saveRes).toEqual({ Success: true, RuleID: 'server-uuid-rule-9', ErrorMessage: null });
    expect(savedCalls[0]?.['RuleID']).toBeUndefined();
    expect(JSON.parse(String(savedCalls[0]?.['ConditionsJSON']))).toEqual({ SubjectContains: 'digest' });
    expect(JSON.parse(String(savedCalls[0]?.['ActionsJSON']))).toEqual({ SnoozeMinutes: 120 });
  });

  it('F-1 + F-5 + F-7 + F-10 + F-11 + F-16: exercises PreviewAudience HMAC for all 4 modes, SetStarred, Attach both modes, Prompts, Slot-keyed JSON, Attachments, People/Org search, and Governance PolicyID reuse', async () => {
    const calls: Array<{ key: string; input: Record<string, unknown> }> = [];
    const provider = createMockProvider(async (key, input) => {
      calls.push({ key, input });
      switch (key) {
        case 'Inbox.PreviewAudience': {
          const recs = JSON.parse(String(input['RecipientsJSON'] ?? '[]')) as InboxParticipantModel[];
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              RecipientsJSON: JSON.stringify(recs),
              HasExternalRecipient: recs.some((r) => r.IsExternal),
              AudienceHash: computeServerAudienceHash(recs),
            },
          };
        }
        case 'Inbox.SendMessage':
        case 'Inbox.ReplyToThread': {
          const recs = JSON.parse(String(input['RecipientsJSON'] ?? '[]')) as InboxParticipantModel[];
          const expected = computeServerAudienceHash(recs);
          const supplied = input['ExpectedAudienceHash'] as string | undefined;
          if (supplied && supplied !== expected) {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: { Success: false, OutboxState: 'None', ErrorMessage: 'Audience changed since preview' },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: 'thr-1',
              MessageID: 'msg-sent-1',
              OutboxState: 'Queued Undo',
              AudienceHash: expected,
            },
          };
        }
        case 'Inbox.SetStarred':
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.AttachToRecord':
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.SaveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              PolicyID: String(input['PolicyID'] ?? 'user-policy-existing-1'),
              EffectivePolicyJSON: JSON.stringify({ UndoWindowSeconds: 15, DefaultDraftPromptID: 'prompt-draft-1' }),
              LockedByTierJSON: JSON.stringify({ AllowExternalAutoSend: 'Organization', UndoWindowSeconds: 'Department' }),
            },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const adapter = new InboxRemoteDataAdapter(provider);
    const gov: InboxEffectiveGovernanceState = {
      EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: ['acme.internal'] },
      LockedByTier: {},
      AppliedPolicyIDs: ['org-1'],
      UserPolicyID: 'user-policy-existing-1',
    };

    // F-1 + F-11: Compose with attachments uses server PreviewAudience HMAC (NEVER client FNV aud_*)
    const composeDraft = CreateNewComposeDraft('acct-1');
    composeDraft.To = [{ Name: 'Elena', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }];
    composeDraft.Subject = 'Contract';
    composeDraft.BodyPlainText = 'Attached.';
    composeDraft.Attachments = [
      { ID: 'a1', FileName: 'plan.pdf', ContentType: 'application/pdf', SizeBytes: 100, ContentBase64: 'JVBERi0=' },
    ];
    composeDraft.ExternalAcknowledged = true;

    const previewRes = await adapter.PreviewAudience({
      AccountID: 'acct-1',
      MessageKind: 'Original',
      Recipients: composeDraft.To,
    });
    expect(previewRes.AudienceHash).toHaveLength(64);
    composeDraft.ServerAudienceHash = previewRes.AudienceHash;

    const composeValidation = ValidateComposerDraft(composeDraft, gov);
    const composeSub = BuildComposeSubmission(composeDraft, composeValidation);
    const composeSend = await adapter.SendMessage(composeSub);
    expect(composeSend.Success).toBe(true);
    expect(composeSend.OutboxState).toBe('Queued');
    const sendCall = calls.find((c) => c.key === 'Inbox.SendMessage')!;
    expect(sendCall.input['AttachmentsJSON']).toContain('plan.pdf');
    expect(sendCall.input['ExpectedAudienceHash']).toBe(previewRes.AudienceHash);

    // F-1: Reply, Reply All & Forward through real HMAC verification
    const thread = {
      ID: 'thr-1',
      AccountID: 'acct-1',
      ChannelTypeID: 'ch-1',
      ChannelDisplayName: 'Outlook',
      ChannelDriverClass: 'OutlookGraph',
      ChannelCategory: 'FirstParty' as const,
      ChannelShape: 'Mail' as const,
      Subject: 'Hello',
      Snippet: 'Hi',
      SenderName: 'Elena',
      SenderAddress: 'elena@memberorg.org',
      Participants: [
        { Name: 'Elena', Address: 'elena@memberorg.org', Role: 'To' as const, IsExternal: true },
        { Name: 'Jordan', Address: 'jordan@acme.internal', Role: 'CC' as const, IsExternal: false },
      ],
      LastActivityAt: '2026-12-25T10:00:00.000Z',
      Status: 'Open' as const,
      IsRead: false,
      IsStarred: false,
      NeedsReply: true,
      IsExternalAudience: true,
      HasSentMessage: false,
      MessageCount: 1,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      Tags: [],
      EntityLinks: [],
      Messages: [
        {
          ID: 'm-1',
          ThreadID: 'thr-1',
          MessageKind: 'Original' as const,
          Direction: 'Inbound' as const,
          SenderName: 'Elena',
          SenderAddress: 'elena@memberorg.org',
          Recipients: [
            { Name: 'Test', Address: 'test@acme.internal', Role: 'To' as const, IsExternal: false },
            { Name: 'Jordan', Address: 'jordan@acme.internal', Role: 'CC' as const, IsExternal: false },
          ],
          Subject: 'Hello',
          BodyPlainText: 'Hi',
          SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
          IsExternalAudience: true,
        },
      ],
    };
    for (const mode of ['reply', 'replyAll', 'forward'] as const) {
      const d = CreateThreadReplyDraft(thread, mode, 'test@acme.internal');
      if (mode === 'forward') {
        d.To = [{ Name: 'Legal', Address: 'legal@outside.io', Role: 'To', IsExternal: true }];
      }
      d.BodyPlainText = `Body ${mode}`;
      d.ExternalAcknowledged = true;
      const p = await adapter.PreviewAudience({
        ThreadID: thread.ID,
        MessageKind: mode === 'replyAll' ? 'Reply All' : mode === 'forward' ? 'Forward' : 'Reply',
        Recipients: [...d.To, ...d.CC, ...d.BCC],
      });
      d.ServerAudienceHash = p.AudienceHash;
      const v = ValidateComposerDraft(d, gov);
      const r = await adapter.ReplyToThread(BuildReplySubmission(d, v));
      expect(r.Success).toBe(true);
    }

    // F-5: Star & Unstar call Inbox.SetStarred; unknown action fails closed
    expect(await adapter.ApplyThreadAction('thr-1', 'Star')).toBe(true);
    expect(await adapter.ApplyThreadAction('thr-1', 'Unstar')).toBe(true);
    expect(calls.filter((c) => c.key === 'Inbox.SetStarred')).toHaveLength(2);
    expect(await adapter.ApplyThreadAction('thr-1', 'UnknownAction' as 'Star')).toBe(false);

    // F-7: Attach both modes + SearchPromotionTargets
    const targets = await adapter.SearchPromotionTargets('Meridian');
    expect(targets.some((t) => t.DisplayName === 'Meridian Corp')).toBe(true);
    for (const mode of ['Private Link', 'Shared Snapshot'] as const) {
      const att = await adapter.AttachToRecord({
        ThreadID: 'thr-1',
        TargetEntityID: 'ent-companies',
        TargetEntityName: 'MJ: Companies',
        TargetRecordID: 'comp-1',
        Mode: mode,
        SinkDriverClass: 'CoreInboxSnapshot',
        RedactionSpans: [],
        AcknowledgeWarnings: true,
      });
      expect(att.Success).toBe(true);
    }

    // F-10: Slot-keyed server object flattened cleanly; empty object stays []
    expect(ParseSlotContributionsJSON('{}')).toEqual([]);
    const parsedSlots = ParseSlotContributionsJSON(
      JSON.stringify({
        TopBannerSlot: [
          { ExtensionDriverClass: 'BriefingExt', Slot: 'TopBannerSlot', Title: 'Briefing', Summary: '2 items' },
        ],
        InlineThreadSlot: [
          { ExtensionDriverClass: 'MemberExt', Slot: 'InlineThreadSlot', Title: 'Member Context' },
        ],
      }),
    );
    expect(parsedSlots).toHaveLength(2);
    expect(parsedSlots.map((s) => s.Slot)).toEqual(['TopBannerSlot', 'InlineThreadSlot']);

    // F-11: People / Employees / Companies search returns multi-entity candidates
    const candidates = await adapter.SearchRecipientCandidates('Meridian', ['acme.internal']);
    expect(candidates.some((c) => c.EntityName === 'MJ: Companies')).toBe(true);
    expect(candidates.some((c) => c.EntityName === 'Members')).toBe(true);

    // F-16: SaveGovernance reuses UserPolicyID and returns server-resolved policy + locks
    const govSave = await adapter.SaveGovernance(
      { UndoWindowSeconds: 5, DefaultDraftPromptID: 'prompt-draft-1' },
      'user-policy-existing-1',
      ['org-1'],
    );
    expect(govSave.Success).toBe(true);
    expect(govSave.Governance?.EffectivePolicy.UndoWindowSeconds).toBe(15);
    expect(govSave.Governance?.LockedByTier.UndoWindowSeconds).toBe('Department');
    const saveGovCall = calls.find((c) => c.key === 'Inbox.SaveGovernancePolicy')!;
    expect(saveGovCall.input['PolicyID']).toBe('user-policy-existing-1');
  });

  it('F-2 + F-8 + F-10 + F-14 + F-15: loads real entity fixtures, hydrates effective selection + deep links + slot reloads, handles stale discard and LoadError', async () => {
    const channelTypes: InboxChannelTypeRow[] = [
      {
        ID: 'ch-1',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'First Party',
        AuthMode: 'OAuth Delegated',
        CapabilitiesJSON: '{"Shape":"Mail"}',
        Icon: 'fa-solid fa-envelope',
        BrandToken: null,
        IsActive: true,
      },
      {
        ID: 'ch-openapp',
        Name: 'Community Forum',
        DisplayName: 'Community Forum',
        DriverClass: 'CommunityForum',
        Category: 'Open App',
        AuthMode: 'Native MJ Auth',
        CapabilitiesJSON: '{"Shape":"Conversation"}',
        Icon: 'fa-solid fa-users',
        BrandToken: null,
        IsActive: true,
      },
    ];
    const accounts: InboxAccountRow[] = [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-1',
        AccountScope: 'Org Shared',
        DisplayLabel: 'Shared Sales',
        AddressOrHandle: 'sales@acme.internal',
        HealthStatus: 'Reauth Required',
        LastSyncedAt: '2026-12-25T09:00:00.000Z',
        IsActive: true,
        ChannelType: 'Outlook',
        AgentID: null,
        Agent: null,
      },
    ];
    const threads: InboxThreadRow[] = [
      {
        ID: 't-1',
        AccountID: 'acct-1',
        Subject: 'Renewal Thread',
        Snippet: 'Elena Vance sent an update',
        LastMessageAt: '2026-12-25T10:00:00.000Z',
        MessageCount: 2,
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        SnoozedUntil: null,
        IsExternalAudience: true,
        PromotionState: 'None',
        Status: 'Open',
      },
      {
        ID: 't-trashed',
        AccountID: 'acct-1',
        Subject: 'Deleted Trash Thread',
        Snippet: 'Should not appear in Inbox',
        LastMessageAt: '2026-12-25T11:00:00.000Z',
        MessageCount: 1,
        IsRead: false,
        IsStarred: false,
        NeedsReply: false,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Trash',
      },
    ];
    const summaries: InboxThreadSummaryRow[] = [
      {
        ThreadID: 't-1',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        Participants: [{ Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true }],
        HasSentMessage: false,
        MessagesPerHour: 2,
        MentionsCurrentUser: true,
        Tags: ['Renewals'],
      },
    ];
    const messagesT1: InboxMessageRow[] = [
      {
        ID: 'm-1',
        ThreadID: 't-1',
        Direction: 'Inbound',
        MessageKind: 'Original',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        RecipientsJSON: JSON.stringify([{ Name: 'Sales', Address: 'sales@acme.internal', Role: 'To', IsExternal: false }]),
        Subject: 'Renewal Thread',
        BodyPlainText: 'Please review Elena Vance contract.',
        BodyHTML: null,
        AttachmentsJSON: null,
        SentAt: null,
        ReceivedAt: '2026-12-25T10:00:00.000Z',
        IsDraft: false,
        OutboxState: 'None',
        OutboxSendsAt: null,
        MetadataJSON: null,
        OutboxError: null,
        TrustState: 'Trusted',
        SanitizerStatus: 'Clean',
        SanitizerSummaryJSON: null,
        AgentHandledAt: null,
        AgentHandledByRunID: null,
        RuleEvaluationJSON: null,
      },
    ];
    const linksT1: InboxEntityLinkRow[] = [
      {
        ID: 'lnk-active',
        ThreadID: 't-1',
        MessageID: 'm-1',
        TargetEntityID: 'ent-members',
        TargetEntity: 'Members',
        TargetRecordID: 'rec-101',
        TargetDisplayName: 'Elena Vance',
        TextQuoteAnchorJSON: JSON.stringify({ Exact: 'Elena Vance', StartOffset: 14, EndOffset: 25 }),
        Confidence: 0.95,
        State: 'Active',
      },
      {
        ID: 'lnk-retracted',
        ThreadID: 't-1',
        MessageID: 'm-1',
        TargetEntityID: 'ent-members',
        TargetEntity: 'Members',
        TargetRecordID: 'rec-999',
        TargetDisplayName: 'Retracted Secret',
        TextQuoteAnchorJSON: JSON.stringify({ Exact: 'contract', StartOffset: 26, EndOffset: 34 }),
        Confidence: 0.9,
        State: 'Retracted',
      },
    ];
    const reanchoredT1: ReanchoredInboxLinkRow[] = [
      {
        LinkID: 'lnk-active',
        MessageID: 'm-1',
        TargetEntityID: 'ent-members',
        TargetRecordID: 'rec-101',
        State: 'Active',
        Confidence: 0.95,
        MatchedText: 'Elena Vance',
        Anchor: { Matched: true, StartOffset: 14, EndOffset: 25 },
      },
    ];

    const slotThreadCalls: Array<string | undefined> = [];
    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(channelTypes),
              AccountsJSON: JSON.stringify(accounts),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify(threads),
              ThreadSummariesJSON: JSON.stringify(summaries),
              TotalCount: 2,
            },
          };
        case 'Inbox.GetThread': {
          const tid = String(input['ThreadID']);
          if (tid === 't-deep-archived') {
            const deepRow: InboxThreadRow = {
              ID: 't-deep-archived',
              AccountID: 'acct-1',
              Subject: 'Deep Linked Archived Thread',
              Snippet: 'Historical record',
              LastMessageAt: '2026-12-20T08:00:00.000Z',
              MessageCount: 1,
              IsRead: true,
              IsStarred: false,
              NeedsReply: false,
              SnoozedUntil: null,
              IsExternalAudience: false,
              PromotionState: 'None',
              Status: 'Archived',
            };
            const deepMsg: InboxMessageRow = {
              ID: 'm-deep',
              ThreadID: 't-deep-archived',
              Direction: 'Inbound',
              MessageKind: 'Original',
              SenderName: 'Board Chair',
              SenderAddress: 'chair@acme.internal',
              RecipientsJSON: '[]',
              Subject: 'Deep Linked Archived Thread',
              BodyPlainText: 'Full archived body content.',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: '2026-12-20T08:00:00.000Z',
              IsDraft: false,
              OutboxState: 'None',
              OutboxSendsAt: null,
              MetadataJSON: null,
              OutboxError: null,
              TrustState: 'Trusted',
              SanitizerStatus: 'Clean',
              SanitizerSummaryJSON: null,
              AgentHandledAt: null,
              AgentHandledByRunID: null,
              RuleEvaluationJSON: null,
            };
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                Found: true,
                ThreadJSON: JSON.stringify(deepRow),
                MessagesJSON: JSON.stringify([deepMsg]),
                LinksJSON: '[]',
                ReanchoredLinksJSON: '[]',
                TagsJSON: '[]',
              },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(threads[0]),
              MessagesJSON: JSON.stringify(messagesT1),
              LinksJSON: JSON.stringify(linksT1),
              ReanchoredLinksJSON: JSON.stringify(reanchoredT1),
              TagsJSON: '["Renewals"]',
              AudienceHash: 'hmac-server-t1',
            },
          };
        }
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({ AllowAgentDrafting: true, UndoWindowSeconds: 10 }),
              LockedByTierJSON: JSON.stringify({ AllowExternalAutoSend: 'Organization' }),
              AppliedPolicyIDsJSON: '["org-1"]',
            },
          };
        case 'Inbox.GetAgentSlotContributions': {
          const tid = input['ThreadID'] as string | undefined;
          slotThreadCalls.push(tid);
          const payload = tid
            ? {
                InlineThreadSlot: [
                  { ExtensionDriverClass: 'MemberExt', Slot: 'InlineThreadSlot', Title: `Context for ${tid}` },
                ],
              }
            : {};
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ContributionsJSON: JSON.stringify(payload), EnabledExtensionCount: tid ? 1 : 0 },
          };
        }
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    await fixture.componentInstance.Refresh();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    const data = fixture.componentInstance.WorkspaceData;
    // F-13: Open App / Org Shared / Reauth Required / Trash mapped faithfully
    expect(data.ChannelTypes[1]?.Category).toBe('OpenApp');
    expect(data.Accounts[0]?.AccountScope).toBe('OrgShared');
    expect(data.Accounts[0]?.HealthStatus).toBe('ReauthRequired');
    // F-7: Real prompt options & promotion targets loaded
    expect(data.TriagePromptOptions.map((p) => p.ID)).toContain('prompt-triage-1');
    expect(data.DraftPromptOptions.map((p) => p.ID)).toContain('prompt-draft-1');
    expect(data.PromotionTargets.length).toBeGreaterThan(0);

    // F-2 + F-8: Effective thread t-1 (NOT trashed t-trashed) hydrated with real sender & reanchored TargetDisplayName!
    const t1 = data.Threads.find((t) => t.ID === 't-1')!;
    expect(t1.SenderName).toBe('Elena Vance');
    expect(t1.SenderAddress).toBe('elena@memberorg.org');
    expect(t1.Messages).toHaveLength(1);
    expect(t1.EntityLinks[0]).toMatchObject({
      ID: 'lnk-active',
      DisplayName: 'Elena Vance',
      MatchedText: 'Elena Vance',
      StartOffset: 14,
      EndOffset: 25,
      State: 'Active',
    });
    expect(t1.EntityLinks[1]?.State).toBe('Retracted');

    // F-10: Thread-scoped agent slot contributions reloaded for t-1
    expect(slotThreadCalls).toContain('t-1');
    expect(fixture.componentInstance.WorkspaceData.SlotContributions[0]?.Title).toBe('Context for t-1');

    // F-14: Deep-link to unloaded archived thread fetches via Inbox.GetThread and hydrates!
    fixture.componentInstance.ApplyNavigationState({ SelectedThreadID: 't-deep-archived' });
    await flushMicrotasks();
    fixture.detectChanges();
    const deep = fixture.componentInstance.WorkspaceData.Threads.find((t) => t.ID === 't-deep-archived');
    expect(deep).toBeDefined();
    expect(deep?.Messages[0]?.BodyPlainText).toBe('Full archived body content.');
    expect(slotThreadCalls).toContain('t-deep-archived');

    fixture.destroy();
  });

  it('F-15: renders LoadError UI with Retry instead of 0-accounts onboarding when Inbox.ListChannels fails', async () => {
    const failingProvider = createMockProvider(async (key) => {
      if (key === 'Inbox.ListChannels') {
        return { Success: false, ResultCode: 'FAILED', ErrorMessage: 'Database unavailable' };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });
    const errFixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: failingProvider },
    });
    await errFixture.componentInstance.Refresh();
    errFixture.detectChanges();
    const errEl = errFixture.nativeElement as HTMLElement;
    expect(errFixture.componentInstance.LoadError).toContain('Database unavailable');
    expect(errEl.querySelector('[data-testid="inbox-load-error"]')).not.toBeNull();
    expect(errEl.querySelector('[data-testid="inbox-onboarding-empty"]')).toBeNull();
    errFixture.destroy();
  });

  it('F-14: per-thread hydration keeps other threads intact, discards stale same-thread hydration, and discards stale slots on rapid thread switch', async () => {
    let resolveSlowFirst!: (val: RemoteOpResult<unknown>) => void;
    const slowFirstPromise = new Promise<RemoteOpResult<unknown>>((resolve) => {
      resolveSlowFirst = resolve;
    });
    let resolveSlowSlot!: (val: RemoteOpResult<unknown>) => void;
    const slowSlotPromise = new Promise<RemoteOpResult<unknown>>((resolve) => {
      resolveSlowSlot = resolve;
    });
    let slowGetThreadCalls = 0;

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: 't-slow',
                  AccountID: 'acct-1',
                  Subject: 'Slow Thread',
                  Snippet: 'First',
                  LastMessageAt: '2026-12-25T10:00:00.000Z',
                  MessageCount: 1,
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  SnoozedUntil: null,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  Status: 'Open',
                },
                {
                  ID: 't-fast',
                  AccountID: 'acct-1',
                  Subject: 'Fast Thread',
                  Snippet: 'Second',
                  LastMessageAt: '2026-12-25T09:00:00.000Z',
                  MessageCount: 1,
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  SnoozedUntil: null,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 2,
            },
          };
        case 'Inbox.GetThread':
          if (input['ThreadID'] === 't-slow') {
            slowGetThreadCalls++;
            if (slowGetThreadCalls === 1) {
              return slowFirstPromise;
            }
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                Found: true,
                ThreadJSON: JSON.stringify({ ID: 't-slow', Subject: 'Slow Thread', Status: 'Open' }),
                MessagesJSON: JSON.stringify([
                  {
                    ID: 'm-slow-v2',
                    ThreadID: 't-slow',
                    Direction: 'Inbound',
                    MessageKind: 'Original',
                    SenderName: 'Fresh Sender',
                    SenderAddress: 'fresh@acme.internal',
                    RecipientsJSON: '[]',
                    Subject: 'Slow Thread',
                    BodyPlainText: 'Fresh v2 body',
                    BodyHTML: null,
                    AttachmentsJSON: null,
                    SentAt: null,
                    ReceivedAt: '2026-12-25T10:05:00.000Z',
                    IsDraft: false,
                    OutboxState: 'None',
                    OutboxSendsAt: null,
                    MetadataJSON: null,
                    OutboxError: null,
                  },
                ]),
                LinksJSON: '[]',
                ReanchoredLinksJSON: '[]',
                TagsJSON: '[]',
              },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({ ID: 't-fast', Subject: 'Fast Thread', Status: 'Open' }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'm-fast',
                  ThreadID: 't-fast',
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: 'Fast Sender',
                  SenderAddress: 'fast@acme.internal',
                  RecipientsJSON: '[]',
                  Subject: 'Fast Thread',
                  BodyPlainText: 'Fast body loaded',
                  BodyHTML: null,
                  AttachmentsJSON: null,
                  SentAt: null,
                  ReceivedAt: '2026-12-25T09:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                  OutboxSendsAt: null,
                  MetadataJSON: null,
                  OutboxError: null,
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          if (input['ThreadID'] === 't-slow') {
            return slowSlotPromise;
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ContributionsJSON: JSON.stringify({
                TopBannerSlot: [
                  {
                    ExtensionDriverClass: 'DemoExt',
                    Slot: 'TopBannerSlot',
                    Title: `Slots for ${String(input['ThreadID'] ?? 'none')}`,
                  },
                ],
              }),
            },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const refreshPromise = fixture.componentInstance.Refresh();
    await flushMicrotasks();

    // Before t-slow resolves, user navigates to t-fast
    fixture.componentInstance.ApplyNavigationState({ SelectedThreadID: 't-fast' });
    await flushMicrotasks();
    fixture.detectChanges();

    // Trigger a newer forced rehydration for t-slow while t-slow v1 is still pending
    await fixture.componentInstance.WorkspaceCallbacks.OnRetryHydrateThread?.('t-slow');
    await flushMicrotasks();

    // Now stale t-slow v1 hydration and stale t-slow slots arrive late -> BOTH MUST be discarded!
    resolveSlowFirst({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Found: true,
        ThreadJSON: JSON.stringify({ ID: 't-slow', Subject: 'Slow Thread', Status: 'Open' }),
        MessagesJSON: JSON.stringify([
          {
            ID: 'm-slow',
            ThreadID: 't-slow',
            Direction: 'Inbound',
            MessageKind: 'Original',
            SenderName: 'Stale Sender',
            SenderAddress: 'stale@acme.internal',
            RecipientsJSON: '[]',
            Subject: 'Slow Thread',
            BodyPlainText: 'Stale v1 body',
            BodyHTML: null,
            AttachmentsJSON: null,
            SentAt: null,
            ReceivedAt: '2026-12-25T10:00:00.000Z',
            IsDraft: false,
            OutboxState: 'None',
            OutboxSendsAt: null,
            MetadataJSON: null,
            OutboxError: null,
          },
        ]),
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
      },
    });
    resolveSlowSlot({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        ContributionsJSON: JSON.stringify({
          TopBannerSlot: [
            { ExtensionDriverClass: 'DemoExt', Slot: 'TopBannerSlot', Title: 'Slots for t-slow' },
          ],
        }),
      },
    });
    await refreshPromise;
    await flushMicrotasks();
    fixture.detectChanges();

    const fastThread = fixture.componentInstance.WorkspaceData.Threads.find((t) => t.ID === 't-fast')!;
    const slowThread = fixture.componentInstance.WorkspaceData.Threads.find((t) => t.ID === 't-slow')!;
    expect(fastThread.Messages[0]?.BodyPlainText).toBe('Fast body loaded');
    expect(slowThread.Messages[0]?.BodyPlainText).toBe('Fresh v2 body');
    expect(fixture.componentInstance.WorkspaceData.SlotContributions[0]?.Title).toBe('Slots for t-fast');
    fixture.destroy();
  });

  it('F-9: renders real SharedSnapshotSummary fields in <mj-inbox-record-timeline> and shows Open in Inbox ONLY when AccessibleThreadID is non-null', async () => {
    const snapshots: SharedSnapshotSummaryRow[] = [
      {
        LinkID: 'snap-accessible',
        TargetEntityID: 'ent-members',
        TargetRecordID: 'rec-101',
        RedactedSnapshotText: 'Renewal [REDACTED: SSN] confirmed.',
        PreflightWarningsJSON: '[]',
        PromotedAt: '2026-12-25T10:00:00.000Z',
        SinkRecordID: 'sink-rec-1',
        RedactionCount: 1,
        SinkDriverClass: 'CoreInboxSnapshot',
        SinkDisplayName: 'Core Inbox Snapshot',
        AccessibleThreadID: 'thread-99',
      },
      {
        LinkID: 'snap-restricted',
        TargetEntityID: 'ent-members',
        TargetRecordID: 'rec-101',
        RedactedSnapshotText: 'Teammate snapshot without thread access.',
        PreflightWarningsJSON: '[]',
        PromotedAt: '2026-12-25T11:00:00.000Z',
        SinkRecordID: 'sink-rec-2',
        RedactionCount: 2,
        SinkDriverClass: 'CoreInboxSnapshot',
        SinkDisplayName: 'Core Inbox Snapshot',
        AccessibleThreadID: null,
      },
    ];

    const provider = createMockProvider(async (key) => {
      if (key === 'Inbox.ListSnapshotsForRecord') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Allowed: true, SnapshotsJSON: JSON.stringify(snapshots) },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      imports: [MJInboxRecordTimelineComponent],
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-101' },
    });
    const comp = fixture.componentInstance;

    let openedThreadId = '';
    comp.ThreadOpenRequested.subscribe((e) => {
      openedThreadId = e.ThreadID;
    });

    await comp.LoadSnapshots();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    // Real RedactedSnapshotText rendered, NO invented 'Team Member' fallback!
    expect(el.querySelector('[data-testid="inbox-timeline-body-snap-accessible"]')?.textContent).toContain(
      'Renewal [REDACTED: SSN] confirmed.',
    );
    expect(el.querySelector('[data-testid="inbox-timeline-body-snap-restricted"]')?.textContent).toContain(
      'Teammate snapshot without thread access.',
    );
    expect(el.textContent).not.toContain('Team Member');

    // Accessible snapshot shows Open in Inbox and emits ThreadOpenRequested
    const openBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-timeline-open-snap-accessible"]')!;
    expect(openBtn).not.toBeNull();
    openBtn.click();
    expect(openedThreadId).toBe('thread-99');

    // Restricted snapshot (AccessibleThreadID === null) MUST NOT render Open in Inbox!
    expect(el.querySelector('[data-testid="inbox-timeline-open-snap-restricted"]')).toBeNull();

    fixture.destroy();
  });

  it('Cycle 2 F-2: Archive, Star, SaveRule, and Dismiss link persist in L3A WorkspaceData across subsequent selection & slot refreshes', async () => {
    const channelTypes: InboxChannelTypeRow[] = [
      {
        ID: 'ch-1',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'First Party',
        AuthMode: 'OAuth Delegated',
        CapabilitiesJSON: '{"Shape":"Mail"}',
        Icon: 'fa-solid fa-envelope',
        BrandToken: null,
        IsActive: true,
      },
    ];
    const accounts: InboxAccountRow[] = [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-1',
        AccountScope: 'Personal',
        DisplayLabel: 'Work',
        AddressOrHandle: 'test@acme.internal',
        HealthStatus: 'Healthy',
        IsActive: true,
        ChannelType: 'Outlook',
        AgentID: null,
        Agent: null,
      },
    ];
    const threads: InboxThreadRow[] = [
      {
        ID: 't-1',
        AccountID: 'acct-1',
        Subject: 'First Thread',
        Snippet: 'Snippet 1',
        LastMessageAt: '2026-12-25T10:00:00.000Z',
        MessageCount: 1,
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Open',
      },
      {
        ID: 't-2',
        AccountID: 'acct-1',
        Subject: 'Second Thread',
        Snippet: 'Snippet 2',
        LastMessageAt: '2026-12-25T09:00:00.000Z',
        MessageCount: 1,
        IsRead: true,
        IsStarred: false,
        NeedsReply: false,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Open',
      },
    ];
    const linksForT1: InboxEntityLinkRow[] = [
      {
        ID: 'lnk-1',
        ThreadID: 't-1',
        MessageID: 'm-1',
        TargetEntityID: 'ent-members',
        TargetEntity: 'Members',
        TargetRecordID: 'rec-101',
        TargetDisplayName: 'Elena Vance',
        TextQuoteAnchorJSON: JSON.stringify({ Exact: 'Elena Vance', StartOffset: 0, EndOffset: 11 }),
        Confidence: 0.9,
        State: 'Active',
      },
    ];

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(channelTypes),
              AccountsJSON: JSON.stringify(accounts),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ThreadsJSON: JSON.stringify(threads), ThreadSummariesJSON: '[]', TotalCount: 2 },
          };
        case 'Inbox.GetThread': {
          const tid = String(input['ThreadID']);
          const row = threads.find((t) => t.ID === tid)!;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(row),
              MessagesJSON: JSON.stringify([
                {
                  ID: `m-${tid}`,
                  ThreadID: tid,
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: 'Elena Vance',
                  SenderAddress: 'elena@acme.internal',
                  RecipientsJSON: '[]',
                  Subject: row.Subject,
                  BodyPlainText: 'Elena Vance update.',
                  BodyHTML: null,
                  AttachmentsJSON: null,
                  SentAt: null,
                  ReceivedAt: row.LastMessageAt,
                  IsDraft: false,
                  OutboxState: 'None',
                  OutboxSendsAt: null,
                  MetadataJSON: null,
                  OutboxError: null,
                },
              ]),
              LinksJSON: JSON.stringify(tid === 't-1' ? linksForT1 : []),
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        }
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ContributionsJSON: JSON.stringify({
                TopBannerSlot: [
                  {
                    ExtensionDriverClass: 'DemoExt',
                    Slot: 'TopBannerSlot',
                    Title: `Slots for ${String(input['ThreadID'] ?? 'none')}`,
                  },
                ],
              }),
            },
          };
        case 'Inbox.SaveRule':
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, RuleID: 'srv-rule-42' } };
        case 'Inbox.SetStarred': {
          const target = threads.find((t) => t.ID === input['ThreadID']);
          if (target) target.IsStarred = Boolean(input['IsStarred']);
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        }
        case 'Inbox.ArchiveOrSnooze': {
          const target = threads.find((t) => t.ID === input['ThreadID']);
          if (target) {
            target.Status =
              input['Operation'] === 'Archive'
                ? 'Archived'
                : input['Operation'] === 'Snooze'
                  ? 'Snoozed'
                  : 'Open';
          }
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        }
        case 'Inbox.SubmitLinkFeedback': {
          const lnk = linksForT1.find((l) => l.ID === input['LinkID']);
          if (lnk && input['Feedback'] === 'Dismiss') lnk.State = 'Dismissed';
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        }
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.Refresh();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    // 1. Star t-2, save a rule, dismiss link lnk-1 on t-1, and archive t-1
    expect(await comp.WorkspaceCallbacks.OnThreadAction?.('t-2', 'Star')).toBe(true);
    const savedRule = await comp.WorkspaceCallbacks.OnSaveRule?.({
      ID: 'rule-temp-9',
      Name: 'Tag VIP',
      Scope: 'User',
      Priority: 100,
      ConditionField: 'SubjectContains',
      ConditionValue: 'vip',
      ActionType: 'AddTags',
      ActionValue: 'VIP',
      IsActive: true,
    });
    expect(savedRule).toMatchObject({ Success: true, RuleID: 'srv-rule-42' });
    expect(await comp.WorkspaceCallbacks.OnSubmitLinkFeedback?.('lnk-1', 'Dismiss')).toBe(true);

    // Archive t-1 via UI button (triggers selection change -> ViewStateChanged -> reloadSlotContributions -> WorkspaceData reassignment!)
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-action-archive"]')!.click();
    await flushMicrotasks();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    // All 4 mutations MUST survive slot refresh & WorkspaceData reassignment!
    const t1 = comp.WorkspaceData.Threads.find((t) => t.ID === 't-1')!;
    const t2 = comp.WorkspaceData.Threads.find((t) => t.ID === 't-2')!;
    expect(t1.Status).toBe('Archived');
    expect(t2.IsStarred).toBe(true);
    expect(t1.EntityLinks.find((l) => l.ID === 'lnk-1')?.State).toBe('Dismissed');
    expect(comp.WorkspaceData.Rules.some((r) => r.ID === 'srv-rule-42' && r.Name === 'Tag VIP')).toBe(true);
    // And t-1 MUST NOT reappear in the rendered Inbox list!
    expect(el.querySelector('[data-testid="inbox-thread-row-t-1"]')).toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-t-2"]')).not.toBeNull();

    fixture.destroy();
  });

  it('Cycle 2 F-5: hydrating a busy conversation where account is a recipient (no body mention) keeps MentionsCurrentUser false and still collapses', async () => {
    const nowIso = new Date().toISOString();
    const busyMessages: InboxMessageRow[] = Array.from({ length: 40 }, (_, i) => ({
      ID: `m-busy-${i}`,
      ThreadID: 't-busy',
      Direction: 'Inbound' as const,
      MessageKind: 'Original' as const,
      SenderName: `Teammate ${i}`,
      SenderAddress: `peer${i}@acme.internal`,
      RecipientsJSON: JSON.stringify([
        { Name: 'Test User', Address: 'test@acme.internal', Role: 'To', IsExternal: false },
      ]),
      Subject: '#eng-deployments',
      BodyPlainText: `Deployment build #${i} completed cleanly.`,
      BodyHTML: null,
      AttachmentsJSON: null,
      SentAt: null,
      ReceivedAt: nowIso,
      IsDraft: false,
      OutboxState: 'None' as const,
      OutboxSendsAt: null,
      MetadataJSON: null,
      OutboxError: null,
      TrustState: 'Trusted' as const,
      SanitizerStatus: 'Clean' as const,
      SanitizerSummaryJSON: null,
      AgentHandledAt: null,
      AgentHandledByRunID: null,
      RuleEvaluationJSON: null,
    }));

    const provider = createMockProvider(async (key) => {
      if (key === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: 't-busy',
              AccountID: 'acct-chat',
              Subject: '#eng-deployments',
              Snippet: 'Deployment build #39 completed cleanly.',
              LastMessageAt: nowIso,
              MessageCount: 40,
              IsRead: false,
              IsStarred: false,
              NeedsReply: false,
              SnoozedUntil: null,
              IsExternalAudience: false,
              PromotionState: 'None',
              Status: 'Open',
            }),
            MessagesJSON: JSON.stringify(busyMessages),
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const adapter = new InboxRemoteDataAdapter(provider);
    const hydrated = await adapter.HydrateThread(
      {
        ID: 't-busy',
        AccountID: 'acct-chat',
        ChannelTypeID: 'ch-slack',
        ChannelDisplayName: 'Slack',
        ChannelDriverClass: 'SlackChannels',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Conversation',
        Subject: '#eng-deployments',
        Snippet: 'Deployment build #39 completed cleanly.',
        SenderName: 'Teammate 39',
        SenderAddress: 'peer39@acme.internal',
        Participants: [],
        LastActivityAt: nowIso,
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: false,
        HasSentMessage: false,
        MessageCount: 40,
        MessagesPerHour: 40,
        MentionsCurrentUser: false,
        Tags: [],
        EntityLinks: [],
        Messages: [],
      },
      [
        {
          ID: 'acct-chat',
          ChannelTypeID: 'ch-slack',
          ChannelTypeName: 'Slack',
          DriverClass: 'SlackChannels',
          Category: 'FirstParty',
          DisplayLabel: 'Eng Slack',
          AddressOrHandle: 'test@acme.internal',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      ['acme.internal'],
    );

    expect(hydrated.MentionsCurrentUser).toBe(false);
    expect(DecideSurface(hydrated, 5).ShouldCollapse).toBe(true);
  });

  it('Cycle 2 F-7: sent replies appear immediately in reader via forced rehydration, and newer list summaries clear IsHydrated to trigger rehydration', async () => {
    const channelTypes: InboxChannelTypeRow[] = [
      {
        ID: 'ch-1',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'First Party',
        AuthMode: 'OAuth Delegated',
        CapabilitiesJSON: '{"Shape":"Mail"}',
        Icon: 'fa-solid fa-envelope',
        BrandToken: null,
        IsActive: true,
      },
    ];
    const accounts: InboxAccountRow[] = [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-1',
        AccountScope: 'Personal',
        DisplayLabel: 'Work',
        AddressOrHandle: 'test@acme.internal',
        HealthStatus: 'Healthy',
        IsActive: true,
        ChannelType: 'Outlook',
        AgentID: null,
        Agent: null,
      },
    ];

    let serverMessageCount = 1;
    let serverLastMessageAt = '2026-12-25T10:00:00.000Z';
    let serverAudienceHash = 'hmac-hash-v1';
    const serverMessages: InboxMessageRow[] = [
      {
        ID: 'm-1',
        ThreadID: 't-1',
        Direction: 'Inbound',
        MessageKind: 'Original',
        SenderName: 'Jordan Lee',
        SenderAddress: 'jordan@acme.internal',
        RecipientsJSON: JSON.stringify([{ Name: 'Test', Address: 'test@acme.internal', Role: 'To', IsExternal: false }]),
        Subject: 'Q1 Budget',
        BodyPlainText: 'Initial inbound message.',
        BodyHTML: null,
        AttachmentsJSON: null,
        SentAt: null,
        ReceivedAt: '2026-12-25T10:00:00.000Z',
        IsDraft: false,
        OutboxState: 'None',
        OutboxSendsAt: null,
        MetadataJSON: null,
        OutboxError: null,
        TrustState: 'Trusted',
        SanitizerStatus: 'Clean',
        SanitizerSummaryJSON: null,
        AgentHandledAt: null,
        AgentHandledByRunID: null,
        RuleEvaluationJSON: null,
      },
    ];

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(channelTypes),
              AccountsJSON: JSON.stringify(accounts),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: 't-1',
                  AccountID: 'acct-1',
                  Subject: 'Q1 Budget',
                  Snippet: serverMessages[serverMessages.length - 1]!.BodyPlainText,
                  LastMessageAt: serverLastMessageAt,
                  MessageCount: serverMessageCount,
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: false,
                  SnoozedUntil: null,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: 't-1',
                AccountID: 'acct-1',
                Subject: 'Q1 Budget',
                Snippet: serverMessages[serverMessages.length - 1]!.BodyPlainText,
                LastMessageAt: serverLastMessageAt,
                MessageCount: serverMessageCount,
                IsRead: true,
                IsStarred: false,
                NeedsReply: false,
                SnoozedUntil: null,
                IsExternalAudience: false,
                PromotionState: 'None',
                Status: 'Open',
              }),
              MessagesJSON: JSON.stringify(serverMessages),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: serverAudienceHash,
            },
          };
        case 'Inbox.ReplyToThread': {
          const body = String(input['BodyPlainText'] ?? '');
          serverMessageCount++;
          serverLastMessageAt = '2026-12-25T10:05:00.000Z';
          serverAudienceHash = 'hmac-hash-v2';
          serverMessages.push({
            ID: 'm-reply-1',
            ThreadID: 't-1',
            Direction: 'Outbound',
            MessageKind: 'Reply',
            SenderName: 'Test User',
            SenderAddress: 'test@acme.internal',
            RecipientsJSON: String(input['RecipientsJSON'] ?? '[]'),
            Subject: 'Re: Q1 Budget',
            BodyPlainText: body,
            BodyHTML: null,
            AttachmentsJSON: null,
            SentAt: serverLastMessageAt,
            ReceivedAt: serverLastMessageAt,
            IsDraft: false,
            OutboxState: 'Queued Undo',
            OutboxSendsAt: '2026-12-25T10:05:10.000Z',
            MetadataJSON: null,
            OutboxError: null,
            TrustState: 'Trusted',
            SanitizerStatus: 'Clean',
            SanitizerSummaryJSON: null,
            AgentHandledAt: null,
            AgentHandledByRunID: null,
            RuleEvaluationJSON: null,
          });
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: 't-1',
              MessageID: 'm-reply-1',
              OutboxState: 'Queued Undo',
              AudienceHash: serverAudienceHash,
            },
          };
        }
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.Refresh();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    // 1. Send a reply via UI composer -> MUST force-rehydrate and appear immediately in the reader DOM!
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapsed-reply"]')?.click();
    const area = el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    area.value = 'Approved Q1 budget numbers!';
    area.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(el.textContent).toContain('Approved Q1 budget numbers!');
    expect(comp.WorkspaceData.Threads[0]?.Messages).toHaveLength(2);
    expect(comp.WorkspaceData.Threads[0]?.AudienceHash).toBe('hmac-hash-v2');

    // 2. Simulate a new inbound message arriving on the server (newer LastMessageAt + MessageCount + new AudienceHash)
    serverMessageCount = 3;
    serverLastMessageAt = '2026-12-25T10:15:00.000Z';
    serverAudienceHash = 'hmac-hash-v3';
    serverMessages.push({
      ID: 'm-inbound-new',
      ThreadID: 't-1',
      Direction: 'Inbound',
      MessageKind: 'Reply',
      SenderName: 'Jordan Lee',
      SenderAddress: 'jordan@acme.internal',
      RecipientsJSON: JSON.stringify([{ Name: 'Test', Address: 'test@acme.internal', Role: 'To', IsExternal: false }]),
      Subject: 'Re: Q1 Budget',
      BodyPlainText: 'Brand new inbound follow-up after reload!',
      BodyHTML: null,
      AttachmentsJSON: null,
      SentAt: null,
      ReceivedAt: serverLastMessageAt,
      IsDraft: false,
      OutboxState: 'None',
      OutboxSendsAt: null,
      MetadataJSON: null,
      OutboxError: null,
      TrustState: 'Trusted',
      SanitizerStatus: 'Clean',
      SanitizerSummaryJSON: null,
      AgentHandledAt: null,
      AgentHandledByRunID: null,
      RuleEvaluationJSON: null,
    });

    // Switch view to starred and back to inbox so loadThreadsForActiveView fetches the newer summary
    comp.ApplyNavigationState({ View: 'starred' });
    await flushMicrotasks();
    comp.ApplyNavigationState({ View: 'inbox', SelectedThreadID: 't-1' });
    await flushMicrotasks();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(comp.WorkspaceData.Threads[0]?.Messages).toHaveLength(3);
    expect(comp.WorkspaceData.Threads[0]?.AudienceHash).toBe('hmac-hash-v3');
    expect(el.textContent).toContain('Brand new inbound follow-up after reload!');

    fixture.destroy();
  });

  it('Cycle 3 F-3: Undo toast and Cancel confirmation appear immediately even when post-send list, thread, and slot refreshes never resolve', async () => {
    let hangOutboundRefreshes = false;
    const neverResolving = <T,>() => new Promise<T>(() => undefined);

    const provider = createMockProvider(async (key) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          if (hangOutboundRefreshes) {
            return neverResolving<RemoteOpResult<unknown>>();
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: 't-1',
                  AccountID: 'acct-1',
                  Subject: 'Immediate Undo Thread',
                  Snippet: 'Hello',
                  LastMessageAt: '2026-12-25T10:00:00.000Z',
                  MessageCount: 1,
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: true,
                  SnoozedUntil: null,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          if (hangOutboundRefreshes) {
            return neverResolving<RemoteOpResult<unknown>>();
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: 't-1',
                AccountID: 'acct-1',
                Subject: 'Immediate Undo Thread',
                Snippet: 'Hello',
                LastMessageAt: '2026-12-25T10:00:00.000Z',
                MessageCount: 1,
                IsRead: true,
                IsStarred: false,
                NeedsReply: true,
                SnoozedUntil: null,
                IsExternalAudience: false,
                PromotionState: 'None',
                Status: 'Open',
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'm-1',
                  ThreadID: 't-1',
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: 'Jordan Lee',
                  SenderAddress: 'jordan@acme.internal',
                  RecipientsJSON: JSON.stringify([
                    { Name: 'Test', Address: 'test@acme.internal', Role: 'To', IsExternal: false },
                  ]),
                  Subject: 'Immediate Undo Thread',
                  BodyPlainText: 'Initial note.',
                  BodyHTML: null,
                  AttachmentsJSON: null,
                  SentAt: null,
                  ReceivedAt: '2026-12-25T10:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                  OutboxSendsAt: null,
                  MetadataJSON: null,
                  OutboxError: null,
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        case 'Inbox.GetAgentSlotContributions':
          if (hangOutboundRefreshes) {
            return neverResolving<RemoteOpResult<unknown>>();
          }
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        case 'Inbox.ReplyToThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: 't-1',
              MessageID: 'm-outbox-immediate-1',
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
            },
          };
        case 'Inbox.CancelUndoOutbox':
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({ UndoWindowSeconds: 10 }),
              LockedByTierJSON: '{}',
              AppliedPolicyIDsJSON: '[]',
            },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.Refresh();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    // Hang ALL post-send refreshes (ListThreads, GetThread, GetAgentSlotContributions)
    hangOutboundRefreshes = true;

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapsed-reply"]')?.click();
    const area = el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    area.value = 'Urgent reply needing immediate Undo!';
    area.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    fixture.detectChanges();

    // Inline Queued card Undo button MUST appear immediately (no duplicate floating toast) and composer must NOT remain stuck on 'Queueing...'
    expect(el.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
    const undoBtn = el.querySelector<HTMLButtonElement>('[data-testid^="inbox-queued-undo-"]');
    expect(undoBtn).not.toBeNull();
    expect(el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')?.textContent).not.toBe(
      'Queueing...',
    );

    // Clicking Undo MUST confirm cancellation and restore the draft immediately even while refreshes hang forever
    undoBtn!.click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="inbox-toast-region"]')?.textContent).toContain(
      'Send cancelled — draft restored to composer.',
    );
    expect(
      el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')?.value,
    ).toBe('Urgent reply needing immediate Undo!');

    fixture.destroy();
  });

  it('Cycle 3 F-4: switching threads during post-reply refresh shows the new thread messages and slots without cross-thread discard', async () => {
    let deferPostReplyList = false;
    let resolvePostReplyList: ((val: RemoteOpResult<unknown>) => void) | null = null;
    let deferT2Hydration = false;
    let resolveT2Hydration: (() => void) | null = null;
    let replySent = false;

    const baseThreads: InboxThreadRow[] = [
      {
        ID: 't-1',
        AccountID: 'acct-1',
        Subject: 'Thread One',
        Snippet: 'First thread snippet',
        LastMessageAt: '2026-12-25T10:00:00.000Z',
        MessageCount: 1,
        IsRead: true,
        IsStarred: false,
        NeedsReply: true,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Open',
      },
      {
        ID: 't-2',
        AccountID: 'acct-1',
        Subject: 'Thread Two',
        Snippet: 'Second thread snippet',
        LastMessageAt: '2026-12-25T09:00:00.000Z',
        MessageCount: 1,
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Open',
      },
    ];

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads': {
          const listPayload: RemoteOpResult<unknown> = {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify(
                baseThreads.map((t) =>
                  t.ID === 't-1' && replySent
                    ? { ...t, MessageCount: 2, LastMessageAt: '2026-12-25T10:05:00.000Z' }
                    : t,
                ),
              ),
              ThreadSummariesJSON: '[]',
              TotalCount: 2,
            },
          };
          if (deferPostReplyList) {
            return new Promise<RemoteOpResult<unknown>>((resolve) => {
              resolvePostReplyList = () => resolve(listPayload);
            });
          }
          return listPayload;
        }
        case 'Inbox.GetThread': {
          const tid = String(input['ThreadID']);
          const row = baseThreads.find((t) => t.ID === tid)!;
          const messages: InboxMessageRow[] = [
            {
              ID: `m-${tid}-1`,
              ThreadID: tid,
              Direction: 'Inbound',
              MessageKind: 'Original',
              SenderName: tid === 't-1' ? 'Alice One' : 'Bob Two',
              SenderAddress: tid === 't-1' ? 'alice@acme.internal' : 'bob@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Test', Address: 'test@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: row.Subject,
              BodyPlainText: tid === 't-1' ? 'Body for thread 1' : 'Body for thread 2',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: row.LastMessageAt,
              IsDraft: false,
              OutboxState: 'None',
              OutboxSendsAt: null,
              MetadataJSON: null,
              OutboxError: null,
              TrustState: 'Trusted',
              SanitizerStatus: 'Clean',
              SanitizerSummaryJSON: null,
              AgentHandledAt: null,
              AgentHandledByRunID: null,
              RuleEvaluationJSON: null,
            },
          ];
          if (tid === 't-1' && replySent) {
            messages.push({
              ID: 'm-t1-reply',
              ThreadID: 't-1',
              Direction: 'Outbound',
              MessageKind: 'Reply',
              SenderName: 'Test User',
              SenderAddress: 'test@acme.internal',
              RecipientsJSON: '[]',
              Subject: 'Re: Thread One',
              BodyPlainText: 'Reply sent to thread 1',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: '2026-12-25T10:05:00.000Z',
              ReceivedAt: '2026-12-25T10:05:00.000Z',
              IsDraft: false,
              OutboxState: 'Queued Undo',
              OutboxSendsAt: null,
              MetadataJSON: null,
              OutboxError: null,
              TrustState: 'Trusted',
              SanitizerStatus: 'Clean',
              SanitizerSummaryJSON: null,
              AgentHandledAt: null,
              AgentHandledByRunID: null,
              RuleEvaluationJSON: null,
            });
          }
          const threadPayload: RemoteOpResult<unknown> = {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(row),
              MessagesJSON: JSON.stringify(messages),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
          if (tid === 't-2' && deferT2Hydration) {
            return new Promise<RemoteOpResult<unknown>>((resolve) => {
              resolveT2Hydration = () => resolve(threadPayload);
            });
          }
          return threadPayload;
        }
        case 'Inbox.ReplyToThread':
          replySent = true;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: 't-1',
              MessageID: 'm-t1-reply',
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
            },
          };
        case 'Inbox.GetAgentSlotContributions': {
          const tid = String(input['ThreadID'] ?? 'none');
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ContributionsJSON: JSON.stringify({
                TopBannerSlot: [
                  {
                    ExtensionDriverClass: 'DemoExt',
                    Slot: 'TopBannerSlot',
                    Title: `Slots for ${tid}`,
                  },
                ],
              }),
            },
          };
        }
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    await comp.Refresh();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Body for thread 1');
    expect(el.querySelector('[data-testid="inbox-slot-top-banner"]')?.textContent).toContain('Slots for t-1');

    // Defer post-reply ListThreads AND t-2 hydration so t-1 forced rehydration overlaps t-2's in-flight hydration!
    deferPostReplyList = true;
    deferT2Hydration = true;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapsed-reply"]')?.click();
    const area = el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
    area.value = 'Reply sent to thread 1';
    area.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
    await flushMicrotasks();
    fixture.detectChanges();

    // User moves to t-2 while post-reply list refresh is still in flight
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-t-2"]')!.click();
    await flushMicrotasks();
    fixture.detectChanges();
    expect(resolveT2Hydration).not.toBeNull();

    // Post-reply ListThreads resolves FIRST and runs t-1 forced rehydration while t-2 hydration is STILL pending!
    expect(resolvePostReplyList).not.toBeNull();
    deferPostReplyList = false;
    resolvePostReplyList!({ Success: true, ResultCode: 'SUCCESS', Output: {} });
    await flushMicrotasks();
    fixture.detectChanges();

    // Now t-2's in-flight hydration resolves AFTER t-1's forced rehydration -> MUST NOT have been discarded!
    deferT2Hydration = false;
    resolveT2Hydration!();
    await flushMicrotasks();
    fixture.detectChanges();
    await flushMicrotasks();
    fixture.detectChanges();

    const t2 = comp.WorkspaceData.Threads.find((t) => t.ID === 't-2')!;
    const t1 = comp.WorkspaceData.Threads.find((t) => t.ID === 't-1')!;
    expect(t2.IsHydrated).toBe(true);
    expect(t2.Messages).toHaveLength(1);
    expect(t2.Messages[0]?.BodyPlainText).toBe('Body for thread 2');
    expect(el.textContent).toContain('Body for thread 2');

    const slotText = el.querySelector('[data-testid="inbox-slot-top-banner"]')?.textContent ?? '';
    expect(slotText).toContain('Slots for t-2');
    expect(slotText).not.toContain('Slots for t-1');

    // Background rehydration of t-1 also succeeded without disturbing t-2
    expect(t1.Messages).toHaveLength(2);

    fixture.destroy();
  });

  async function runCycle4F1SlotSwitchCase(
    t2SlotBehavior: 'never-resolves' | 'throws',
  ): Promise<void> {
    const baseThreads: InboxThreadRow[] = [
      {
        ID: 't-1',
        AccountID: 'acct-1',
        Subject: 'Thread One',
        Snippet: 'First thread snippet',
        LastMessageAt: '2026-12-25T10:00:00.000Z',
        MessageCount: 1,
        IsRead: true,
        IsStarred: false,
        NeedsReply: true,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Open',
      },
      {
        ID: 't-2',
        AccountID: 'acct-1',
        Subject: 'Thread Two',
        Snippet: 'Second thread snippet',
        LastMessageAt: '2026-12-25T09:00:00.000Z',
        MessageCount: 1,
        IsRead: false,
        IsStarred: false,
        NeedsReply: true,
        SnoozedUntil: null,
        IsExternalAudience: false,
        PromotionState: 'None',
        Status: 'Open',
      },
    ];

    let failT1Refresh = false;

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify(baseThreads),
              ThreadSummariesJSON: '[]',
              TotalCount: 2,
            },
          };
        case 'Inbox.GetThread': {
          const tid = String(input['ThreadID']);
          const row = baseThreads.find((t) => t.ID === tid)!;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify(row),
              MessagesJSON: JSON.stringify([
                {
                  ID: `m-${tid}`,
                  ThreadID: tid,
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: tid === 't-1' ? 'Alice One' : 'Bob Two',
                  SenderAddress: tid === 't-1' ? 'alice@acme.internal' : 'bob@acme.internal',
                  RecipientsJSON: JSON.stringify([
                    { Name: 'Test', Address: 'test@acme.internal', Role: 'To', IsExternal: false },
                  ]),
                  Subject: row.Subject,
                  BodyPlainText: tid === 't-1' ? 'Body for thread 1' : 'Body for thread 2',
                  BodyHTML: null,
                  AttachmentsJSON: null,
                  SentAt: null,
                  ReceivedAt: row.LastMessageAt,
                  IsDraft: false,
                  OutboxState: 'None',
                  OutboxSendsAt: null,
                  MetadataJSON: null,
                  OutboxError: null,
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        }
        case 'Inbox.GetAgentSlotContributions': {
          const tid = input['ThreadID'] as string | undefined;
          if (tid === 't-2') {
            if (t2SlotBehavior === 'never-resolves') {
              return new Promise<RemoteOpResult<unknown>>(() => undefined);
            }
            throw new Error('Agent extension error on t-2');
          }
          if (tid === 't-1' && failT1Refresh) {
            throw new Error('Transient error refreshing t-1');
          }
          if (tid === 't-1') {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                ContributionsJSON: JSON.stringify({
                  InlineThreadSlot: [
                    {
                      ExtensionDriverClass: 'DemoDraftExt',
                      Slot: 'InlineThreadSlot',
                      Title: 'Slots for t-1',
                      ActionLabel: 'Insert AI Draft',
                      ActionDraftText: 'AI draft about t-1',
                    },
                  ],
                }),
              },
            };
          }
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        }
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;

    try {
      await comp.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(el.textContent).toContain('Body for thread 1');
      expect(el.querySelector('[data-testid="inbox-slot-inline-thread"]')?.textContent).toContain(
        'Slots for t-1',
      );
      const staleT1InsertBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-slot-insert-draft"]')!;
      expect(staleT1InsertBtn).not.toBeNull();

      // Same-thread slot reload failure on t-1 preserves t-1's already-loaded valid slots
      failT1Refresh = true;
      await comp.WorkspaceCallbacks.OnRetryHydrateThread?.('t-1');
      fixture.detectChanges();
      expect(comp.WorkspaceData.SlotContributions[0]?.Title).toBe('Slots for t-1');
      failT1Refresh = false;

      // Switch to t-2 and type user's own reply while t-2's slot request either hangs forever or throws
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-t-2"]')!.click();
      await flushMicrotasks();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapsed-reply"]')?.click();
      const t2Area = el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      t2Area.value = 'my own reply to Bob';
      t2Area.dispatchEvent(new Event('input'));

      // Reader shows t-2, NO t-1 slot or insert button is rendered, and WorkspaceData slots are cleared!
      expect(el.textContent).toContain('Body for thread 2');
      expect(comp.WorkspaceData.SlotContributions).toEqual([]);
      expect(el.querySelector('[data-testid="inbox-slot-top-banner"]')?.childElementCount).toBe(0);
      expect(el.querySelector('[data-testid="inbox-slot-inline-thread"]')?.childElementCount).toBe(0);
      expect(el.querySelector('[data-testid="inbox-slot-right-rail"]')?.childElementCount).toBe(0);
      expect(el.textContent).not.toContain('Slots for t-1');
      expect(el.querySelector('[data-testid="inbox-slot-insert-draft"]')).toBeNull();

      // Even clicking a detached stale t-1 insert button reference leaves t-2 composer text completely untouched!
      staleT1InsertBtn.click();
      expect(
        el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!.value,
      ).toBe('my own reply to Bob');
    } finally {
      fixture.destroy();
    }
  }

  it('Cycle 4 F-1 (pending): clears t-1 agent slots and insert-draft button immediately when t-2 slot request never resolves', async () => {
    await runCycle4F1SlotSwitchCase('never-resolves');
  });

  it('Cycle 4 F-1 (throws): clears t-1 agent slots and insert-draft button when t-2 slot request throws while leaving t-2 composer unchanged', async () => {
    await runCycle4F1SlotSwitchCase('throws');
  });

  it('Cycle 6 F-1: <mj-inbox-record-timeline> discards out-of-order success, late denial, and late error responses', async () => {
    type DeferredSnapshot = {
      resolve: (val: RemoteOpResult<unknown>) => void;
      reject: (err: Error) => void;
    };
    const pendingByRecord = new Map<string, DeferredSnapshot>();
    const makeSnapshotOutput = (id: string, recordID: string, text: string): RemoteOpResult<unknown> => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Allowed: true,
        SnapshotsJSON: JSON.stringify([
          {
            LinkID: id,
            TargetEntityID: 'ent-members',
            TargetRecordID: recordID,
            RedactedSnapshotText: text,
            PreflightWarningsJSON: '[]',
            PromotedAt: '2026-12-25T10:00:00.000Z',
            SinkRecordID: `sink-${id}`,
            RedactionCount: 0,
            SinkDriverClass: 'CoreInboxSnapshot',
            SinkDisplayName: 'Core Inbox Snapshot',
            AccessibleThreadID: `thr-${id}`,
          } satisfies SharedSnapshotSummaryRow,
        ]),
      },
    });

    const provider = createMockProvider(async (key, input) => {
      if (key === 'Inbox.ListSnapshotsForRecord') {
        const recId = String(input['TargetRecordID']);
        return new Promise<RemoteOpResult<unknown>>((resolve, reject) => {
          pendingByRecord.set(recId, { resolve, reject });
        });
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      imports: [MJInboxRecordTimelineComponent],
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'A' },
    });
    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    try {
      await flushMicrotasks();
      expect(pendingByRecord.has('A')).toBe(true);
      expect(comp.IsLoading).toBe(true);

      // 1. Out-of-order success: switch to B, resolve B then A -> B MUST stay rendered!
      comp.RecordID = 'B';
      await flushMicrotasks();
      expect(pendingByRecord.has('B')).toBe(true);

      pendingByRecord.get('B')!.resolve(makeSnapshotOutput('snap-b', 'B', 'text of B'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.RecordID).toBe('B');
      expect(comp.IsLoading).toBe(false);
      expect(el.textContent).toContain('text of B');

      pendingByRecord.get('A')!.resolve(makeSnapshotOutput('snap-a', 'A', 'text of A'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.RecordID).toBe('B');
      expect(comp.IsLoading).toBe(false);
      expect(comp.AccessDeniedReason).toBeNull();
      expect(comp.Snapshots.map((s) => s.ID)).toEqual(['snap-b']);
      expect(el.textContent).toContain('text of B');
      expect(el.textContent).not.toContain('text of A');

      // 2. Late error while newer request is still pending MUST NOT clear IsLoading or surface stale error;
      //    late denial after newer request succeeds MUST NOT overwrite valid results!
      comp.RecordID = 'C';
      await flushMicrotasks();
      expect(pendingByRecord.has('C')).toBe(true);
      expect(comp.Snapshots).toEqual([]);
      expect(comp.IsLoading).toBe(true);

      comp.RecordID = 'D';
      await flushMicrotasks();
      expect(pendingByRecord.has('D')).toBe(true);

      // Reject C while D is still in flight -> IsLoading must remain true!
      pendingByRecord.get('C')!.reject(new Error('Late network error for C'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.IsLoading).toBe(true);
      expect(comp.AccessDeniedReason).toBeNull();

      pendingByRecord.get('D')!.resolve(makeSnapshotOutput('snap-d', 'D', 'text of D'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.IsLoading).toBe(false);
      expect(el.textContent).toContain('text of D');

      // 3. Late denial AND late error arriving AFTER valid newer response MUST NOT overwrite it!
      comp.RecordID = 'E';
      await flushMicrotasks();
      comp.RecordID = 'F';
      await flushMicrotasks();

      pendingByRecord.get('F')!.resolve(makeSnapshotOutput('snap-f', 'F', 'text of F'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(el.textContent).toContain('text of F');

      pendingByRecord.get('E')!.resolve({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { Allowed: false, SnapshotsJSON: '[]', Reason: 'Denied for E' },
      });
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.AccessDeniedReason).toBeNull();
      expect(comp.Snapshots.map((s) => s.ID)).toEqual(['snap-f']);
      expect(el.textContent).toContain('text of F');
      expect(el.textContent).not.toContain('Denied for E');

      // Also verify late rejection after valid newer response
      comp.RecordID = 'G';
      await flushMicrotasks();
      comp.RecordID = 'H';
      await flushMicrotasks();
      pendingByRecord.get('H')!.resolve(makeSnapshotOutput('snap-h', 'H', 'text of H'));
      await flushMicrotasks();
      fixture.detectChanges();

      pendingByRecord.get('G')!.reject(new Error('Late error for G'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.AccessDeniedReason).toBeNull();
      expect(comp.IsLoading).toBe(false);
      expect(comp.Snapshots.map((s) => s.ID)).toEqual(['snap-h']);
      expect(el.textContent).toContain('text of H');
      expect(el.textContent).not.toContain('Late error for G');
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 6 F-1: <mj-inbox-record-timeline> invalidates in-flight loads on input clear and destroy, and coalesces simultaneous EntityName+RecordID updates', async () => {
    const calls: Array<{ entityID: string; recordID: string }> = [];
    const resolvers: Array<{ entityID: string; recordID: string; resolve: (val: RemoteOpResult<unknown>) => void }> = [];

    const makeSnapshot = (id: string, entityID: string, recordID: string, text: string): RemoteOpResult<unknown> => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Allowed: true,
        SnapshotsJSON: JSON.stringify([
          {
            LinkID: id,
            TargetEntityID: entityID,
            TargetRecordID: recordID,
            RedactedSnapshotText: text,
            PreflightWarningsJSON: '[]',
            PromotedAt: '2026-12-25T10:00:00.000Z',
            SinkRecordID: `sink-${id}`,
            RedactionCount: 0,
            SinkDriverClass: 'CoreInboxSnapshot',
            SinkDisplayName: 'Core Inbox Snapshot',
            AccessibleThreadID: null,
          } satisfies SharedSnapshotSummaryRow,
        ]),
      },
    });

    const provider = createMockProvider(async (key, input) => {
      if (key === 'Inbox.ListSnapshotsForRecord') {
        const entityID = String(input['TargetEntityID']);
        const recordID = String(input['TargetRecordID']);
        calls.push({ entityID, recordID });
        return new Promise<RemoteOpResult<unknown>>((resolve) => {
          resolvers.push({ entityID, recordID, resolve });
        });
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      imports: [MJInboxRecordTimelineComponent],
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-101' },
    });
    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    try {
      await flushMicrotasks();
      expect(calls).toEqual([{ entityID: 'ent-members', recordID: 'rec-101' }]);

      // 1. Clearing RecordID while a request is in flight clears loading/state and invalidates the late response
      comp.RecordID = '';
      fixture.detectChanges();
      expect(comp.IsLoading).toBe(false);
      expect(comp.Snapshots).toEqual([]);
      expect(comp.AccessDeniedReason).toBeNull();
      expect(el.querySelector('[data-testid="inbox-timeline-empty"]')).not.toBeNull();

      resolvers[0]!.resolve(makeSnapshot('snap-stale', 'ent-members', 'rec-101', 'stale text after clear'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.Snapshots).toEqual([]);
      expect(comp.IsLoading).toBe(false);
      expect(el.textContent).not.toContain('stale text after clear');

      // 2. Changing BOTH EntityName and RecordID together in the same tick coalesces into ONE load
      //    and NEVER sends the mixed (newEntity, oldRecord) request!
      comp.EntityName = 'Members';
      comp.RecordID = 'rec-101';
      await flushMicrotasks();
      expect(calls).toHaveLength(2);
      resolvers[1]!.resolve(makeSnapshot('snap-member', 'ent-members', 'rec-101', 'Member snapshot'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(el.textContent).toContain('Member snapshot');

      // Simultaneously switch from (Members, rec-101) -> (MJ: Companies, comp-1)
      comp.EntityName = 'MJ: Companies';
      comp.RecordID = 'comp-1';
      // Stale member snapshots MUST clear immediately before the new load resolves!
      expect(comp.Snapshots).toEqual([]);
      expect(comp.IsLoading).toBe(true);
      await flushMicrotasks();

      expect(calls).toEqual([
        { entityID: 'ent-members', recordID: 'rec-101' },
        { entityID: 'ent-members', recordID: 'rec-101' },
        { entityID: 'ent-companies', recordID: 'comp-1' },
      ]);
      // Prove mixed (ent-companies, rec-101) request was NEVER sent
      expect(calls.some((c) => c.entityID === 'ent-companies' && c.recordID === 'rec-101')).toBe(false);

      resolvers[2]!.resolve(makeSnapshot('snap-company', 'ent-companies', 'comp-1', 'Company snapshot'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(el.textContent).toContain('Company snapshot');
      expect(el.textContent).not.toContain('Member snapshot');

      // 3. Clearing EntityName while a request is in flight also invalidates it
      comp.EntityName = 'Members';
      comp.RecordID = 'rec-202';
      await flushMicrotasks();
      expect(calls).toHaveLength(4);
      expect(calls[3]).toEqual({ entityID: 'ent-members', recordID: 'rec-202' });
      expect(calls.some((c) => c.entityID === 'ent-members' && c.recordID === 'comp-1')).toBe(false);

      comp.EntityName = '';
      fixture.detectChanges();
      expect(comp.IsLoading).toBe(false);
      expect(comp.Snapshots).toEqual([]);
      resolvers[3]!.resolve(makeSnapshot('snap-202', 'ent-members', 'rec-202', 'late rec-202 after entity clear'));
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.Snapshots).toEqual([]);
      expect(el.textContent).not.toContain('late rec-202 after entity clear');

      // 4. Destroy while a coalesced load is scheduled cancels it without sending a request
      comp.EntityName = 'Members';
      comp.RecordID = 'rec-destroyed';
      fixture.destroy();
      await flushMicrotasks();
      expect(calls.some((c) => c.recordID === 'rec-destroyed')).toBe(false);
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 6 F-1 (setInput): coalesces simultaneous EntityName+RecordID updates via Angular ComponentRef.setInput()', async () => {
    const setInputCalls: Array<{ entityID: string; recordID: string }> = [];
    const setInputProvider = createMockProvider(async (key, input) => {
      if (key === 'Inbox.ListSnapshotsForRecord') {
        const entityID = String(input['TargetEntityID']);
        const recordID = String(input['TargetRecordID']);
        setInputCalls.push({ entityID, recordID });
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Allowed: true,
            SnapshotsJSON: JSON.stringify([
              {
                LinkID: `snap-${recordID}`,
                TargetEntityID: entityID,
                TargetRecordID: recordID,
                RedactedSnapshotText: `snapshot for ${entityID}:${recordID}`,
                PreflightWarningsJSON: '[]',
                PromotedAt: '2026-12-25T10:00:00.000Z',
                SinkRecordID: `sink-${recordID}`,
                RedactionCount: 0,
                SinkDriverClass: 'CoreInboxSnapshot',
                SinkDisplayName: 'Core Inbox Snapshot',
                AccessibleThreadID: null,
              } satisfies SharedSnapshotSummaryRow,
            ]),
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const hostFixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      imports: [MJInboxRecordTimelineComponent],
      inputs: { Provider: setInputProvider, EntityName: 'Members', RecordID: 'rec-101' },
    });
    try {
      await flushMicrotasks();
      hostFixture.detectChanges();
      expect(setInputCalls).toEqual([{ entityID: 'ent-members', recordID: 'rec-101' }]);

      hostFixture.componentRef.setInput('EntityName', 'MJ: Companies');
      hostFixture.componentRef.setInput('RecordID', 'comp-1');
      hostFixture.detectChanges();
      await flushMicrotasks();
      hostFixture.detectChanges();

      expect(setInputCalls).toEqual([
        { entityID: 'ent-members', recordID: 'rec-101' },
        { entityID: 'ent-companies', recordID: 'comp-1' },
      ]);
      expect(setInputCalls.some((c) => c.entityID === 'ent-companies' && c.recordID === 'rec-101')).toBe(false);
      expect((hostFixture.nativeElement as HTMLElement).textContent).toContain('snapshot for ent-companies:comp-1');
    } finally {
      hostFixture.destroy();
    }
  });

  it('Cycle 6 F-2: SaveGovernance passes null through unchanged to clear saved Triage and Draft prompt overrides while keeping undefined for omitted fields', async () => {
    const saveGovInputs: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      if (key === 'Inbox.SaveGovernancePolicy') {
        saveGovInputs.push({ ...input });
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            PolicyID: String(input['PolicyID'] ?? 'user-policy-existing-1'),
            EffectivePolicyJSON: JSON.stringify({
              UndoWindowSeconds: 10,
              DefaultTriagePromptID: input['DefaultTriagePromptID'] === null ? 'prompt-org-triage' : input['DefaultTriagePromptID'],
              DefaultDraftPromptID: input['DefaultDraftPromptID'] === null ? null : input['DefaultDraftPromptID'],
            }),
            LockedByTierJSON: '{}',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });

    const adapter = new InboxRemoteDataAdapter(provider);

    // 1. Clearing both prompt overrides passes explicit `null` (NOT undefined / omitted)
    const clearRes = await adapter.SaveGovernance(
      { DefaultTriagePromptID: null, DefaultDraftPromptID: null },
      'user-policy-existing-1',
      ['org-1'],
    );
    expect(clearRes.Success).toBe(true);
    expect(saveGovInputs).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(saveGovInputs[0], 'DefaultTriagePromptID')).toBe(true);
    expect(saveGovInputs[0]!['DefaultTriagePromptID']).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(saveGovInputs[0], 'DefaultDraftPromptID')).toBe(true);
    expect(saveGovInputs[0]!['DefaultDraftPromptID']).toBeNull();
    // Server-resolved fallback prompts are applied back to the client state
    expect(clearRes.Governance?.EffectivePolicy.DefaultTriagePromptID).toBe('prompt-org-triage');
    expect(clearRes.Governance?.EffectivePolicy.DefaultDraftPromptID).toBeNull();

    // 2. Omitting prompt fields keeps them `undefined` ("not changed")
    const partialRes = await adapter.SaveGovernance(
      { UndoWindowSeconds: 15 },
      'user-policy-existing-1',
      ['org-1'],
    );
    expect(partialRes.Success).toBe(true);
    expect(saveGovInputs).toHaveLength(2);
    expect(saveGovInputs[1]!['DefaultTriagePromptID']).toBeUndefined();
    expect(saveGovInputs[1]!['DefaultDraftPromptID']).toBeUndefined();
  });

  it('Cycle 6 F-2 (UI modal): selecting Default Platform Prompt in Governance modal sends null and reflects cleared fallback prompts', async () => {
    const saveGovInputs: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ThreadsJSON: '[]', ThreadSummariesJSON: '[]', TotalCount: 0 } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({
                UndoWindowSeconds: 10,
                DefaultTriagePromptID: 'prompt-triage-1',
                DefaultDraftPromptID: 'prompt-draft-1',
              }),
              LockedByTierJSON: '{}',
              AppliedPolicyIDsJSON: '["org-1","user-policy-existing-1"]',
            },
          };
        case 'Inbox.SaveGovernancePolicy':
          saveGovInputs.push({ ...input });
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              PolicyID: 'user-policy-existing-1',
              EffectivePolicyJSON: JSON.stringify({
                UndoWindowSeconds: 10,
                DefaultTriagePromptID: null,
                DefaultDraftPromptID: null,
              }),
              LockedByTierJSON: '{}',
            },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;

    try {
      await comp.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(comp.WorkspaceData.Governance.EffectivePolicy.DefaultTriagePromptID).toBe('prompt-triage-1');
      expect(comp.WorkspaceData.Governance.EffectivePolicy.DefaultDraftPromptID).toBe('prompt-draft-1');

      const el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!.click();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-tab-governance"]')?.click();
      fixture.detectChanges();

      const triageSelect = el.querySelector<HTMLSelectElement>('[data-testid="inbox-gov-select-DefaultTriagePromptID"]')!;
      const draftSelect = el.querySelector<HTMLSelectElement>('[data-testid="inbox-gov-select-DefaultDraftPromptID"]')!;
      triageSelect.value = '';
      triageSelect.dispatchEvent(new Event('change'));
      draftSelect.value = '';
      draftSelect.dispatchEvent(new Event('change'));

      el.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(saveGovInputs).toHaveLength(1);
      expect(saveGovInputs[0]!['DefaultTriagePromptID']).toBeNull();
      expect(saveGovInputs[0]!['DefaultDraftPromptID']).toBeNull();
      expect(comp.WorkspaceData.Governance.EffectivePolicy.DefaultTriagePromptID).toBeNull();
      expect(comp.WorkspaceData.Governance.EffectivePolicy.DefaultDraftPromptID).toBeNull();
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 7 F-1 & F-2 (UI modal -> adapter): editing UndoWindowSeconds and MaxAutoSendsPerHour omits untouched inherited fields and does not ratchet against prior user limits', async () => {
    const saveGovInputs: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ThreadsJSON: '[]', ThreadSummariesJSON: '[]', TotalCount: 0 } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({
                UndoWindowSeconds: 30,
                MaxAutoSendsPerHour: 5,
                DefaultTriagePromptID: 'ORG-A',
                DefaultDraftPromptID: 'ORG-DRAFT-A',
              }),
              LockedByTierJSON: JSON.stringify({
                AllowExternalAutoSend: 'Organization',
                RequireApprovalForExternal: 'Organization',
                UndoWindowSeconds: 'Organization',
                MaxAutoSendsPerHour: 'Organization',
              }),
              AppliedPolicyIDsJSON: '["org-1","user-policy-existing-1"]',
            },
          };
        case 'Inbox.SaveGovernancePolicy': {
          saveGovInputs.push({ ...input });
          const nextUndo = Math.max(10, Number(input['UndoWindowSeconds'] ?? 30));
          const nextCap = Math.min(50, Number(input['MaxAutoSendsPerHour'] ?? 5));
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              PolicyID: 'user-policy-existing-1',
              EffectivePolicyJSON: JSON.stringify({
                UndoWindowSeconds: nextUndo,
                MaxAutoSendsPerHour: nextCap,
                DefaultTriagePromptID: 'ORG-A',
                DefaultDraftPromptID: 'ORG-DRAFT-A',
              }),
              LockedByTierJSON: JSON.stringify({
                AllowExternalAutoSend: 'Organization',
                RequireApprovalForExternal: 'Organization',
                UndoWindowSeconds: 'Organization',
                MaxAutoSendsPerHour: 'Organization',
              }),
            },
          };
        }
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;

    try {
      await comp.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!.click();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-tab-governance"]')?.click();
      fixture.detectChanges();

      const undoInput = el.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-UndoWindowSeconds"]')!;
      undoInput.value = '15';
      undoInput.dispatchEvent(new Event('input'));

      const capInput = el.querySelector<HTMLInputElement>('[data-testid="inbox-gov-input-MaxAutoSendsPerHour"]')!;
      capInput.value = '20';
      capInput.dispatchEvent(new Event('input'));

      el.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(saveGovInputs).toHaveLength(1);
      expect(saveGovInputs[0]!['UndoWindowSeconds']).toBe(15);
      expect(saveGovInputs[0]!['MaxAutoSendsPerHour']).toBe(20);
      // Untouched inherited prompts & toggles MUST NOT be copied into the SaveGovernancePolicy call
      expect(Object.prototype.hasOwnProperty.call(saveGovInputs[0], 'DefaultTriagePromptID')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(saveGovInputs[0], 'DefaultDraftPromptID')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(saveGovInputs[0], 'EnableAITriage')).toBe(false);
      expect(comp.WorkspaceData.Governance.EffectivePolicy.UndoWindowSeconds).toBe(15);
      expect(comp.WorkspaceData.Governance.EffectivePolicy.MaxAutoSendsPerHour).toBe(20);

      // Cycle 8 F-1: Clicking Save with NO changes in the Governance modal MUST NOT call Inbox.SaveGovernancePolicy
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!.click();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-preferences"]')!.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-tab-governance"]')?.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-gov-save-btn"]')!.click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(saveGovInputs).toHaveLength(1);

      // Direct adapter SaveGovernance({}) with empty patch ALSO skips Inbox.SaveGovernancePolicy
      const emptyAdapterRes = await new InboxRemoteDataAdapter(provider).SaveGovernance({}, null, ['org-1']);
      expect(emptyAdapterRes.Success).toBe(true);
      expect(emptyAdapterRes.Governance).toBeNull();
      expect(saveGovInputs).toHaveLength(1);
    } finally {
      fixture.destroy();
    }
  });

  it('Slice I5 F-4 & F-5: resolves channel provenance for inactive accounts omitted by ListChannels, prevents pre-load ApplyNavigationState provenance clobber, and maps re-verified/FLS-denied TargetDisplayName without entity-name duplication', async () => {
    const chLocalId = '875090e4-1967-4288-8771-2b341c1e7a20';
    const inactiveAcctId = 'a1f80410-9b2d-4c6e-8f11-000000000099';
    const inactiveThreadId = '820378f8-2b4d-4428-a72c-edcc00000099';

    let releaseListChannels!: (val: RemoteOpResult<unknown>) => void;
    let deferFirstListChannels = false;

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels': {
          const includeInactive = Boolean(input['IncludeInactive']);
          const activeResult: RemoteOpResult<unknown> = {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chLocalId,
                  Name: 'LocalJsonMultiSource',
                  DisplayName: 'Local Multi-Source Fixture',
                  DriverClass: 'LocalJsonMultiSource',
                  Category: 'Custom',
                  AuthMode: 'LocalFixture',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                },
              ]),
              // Active accounts list omits inactiveAcctId!
              AccountsJSON: JSON.stringify(
                includeInactive
                  ? [
                      {
                        ID: inactiveAcctId,
                        ChannelTypeID: chLocalId,
                        ChannelType: 'LocalJsonMultiSource',
                        AccountScope: 'Org Shared',
                        DisplayLabel: 'Archived Shared Inbox',
                        AddressOrHandle: 'members@morecheese.org',
                        HealthStatus: 'Healthy',
                        IsActive: false,
                      },
                    ]
                  : [],
              ),
              ConnectedAccountsJSON: '[]',
            },
          };
          if (deferFirstListChannels) {
            deferFirstListChannels = false;
            return new Promise<RemoteOpResult<unknown>>((resolve) => {
              releaseListChannels = resolve;
            });
          }
          return activeResult;
        }
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: inactiveThreadId,
                  AccountID: inactiveAcctId,
                  Subject: 'Fromagerie Saint-Clair — Renewal #R-904',
                  Snippet: 'Bonjour Member Services',
                  LastMessageAt: '2026-12-25T14:48:00.000Z',
                  MessageCount: 1,
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: true,
                  PromotionState: 'None',
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: inactiveThreadId,
                  SenderName: 'Henri Dubois',
                  SenderAddress: 'henri@lakemail.example',
                  Participants: [
                    { Name: 'Henri Dubois', Address: 'henri@lakemail.example', Role: 'To', IsExternal: true },
                  ],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  ChannelTypeID: chLocalId,
                  ChannelDisplayName: 'Local Multi-Source Fixture',
                  ChannelDriverClass: 'LocalJsonMultiSource',
                  ChannelCategory: 'Custom',
                  ChannelShape: 'Mail',
                  SourceChannelKind: 'Email',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: inactiveThreadId,
                AccountID: inactiveAcctId,
                Subject: 'Fromagerie Saint-Clair — Renewal #R-904',
                Snippet: 'Bonjour Member Services',
                LastMessageAt: '2026-12-25T14:48:00.000Z',
                MessageCount: 1,
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: true,
                PromotionState: 'None',
                Status: 'Open',
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'msg-f5-1',
                  ThreadID: inactiveThreadId,
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SourceChannelKind: 'Email',
                  SenderName: 'Henri Dubois',
                  SenderAddress: 'henri@lakemail.example',
                  RecipientsJSON: '[]',
                  Subject: 'Fromagerie Saint-Clair — Renewal #R-904',
                  BodyPlainText: 'Bonjour Member Services',
                  ReceivedAt: '2026-12-25T14:48:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                },
              ]),
              LinksJSON: JSON.stringify([
                // Participant-only link (null anchor) whose name was re-verified on server
                {
                  ID: 'lnk-part-verified',
                  ThreadID: inactiveThreadId,
                  MessageID: 'msg-f5-1',
                  TargetEntityID: 'ent-users',
                  TargetEntity: 'MJ: Users',
                  TargetRecordID: 'user-demo-1',
                  TargetDisplayName: 'Demo User',
                  TextQuoteAnchorJSON: null,
                  Confidence: 0.95,
                  State: 'Active',
                },
                // Participant-only link whose target Name field is FLS-denied (Reanchored TargetDisplayName: null)
                {
                  ID: 'lnk-part-fls-denied',
                  ThreadID: inactiveThreadId,
                  MessageID: 'msg-f5-1',
                  TargetEntityID: 'ent-users',
                  TargetEntity: 'MJ: Users',
                  TargetRecordID: 'user-secret-2',
                  TargetDisplayName: 'STALE_SECRET_SHOULD_NOT_SHOW',
                  TextQuoteAnchorJSON: null,
                  Confidence: 0.95,
                  State: 'Active',
                },
              ]),
              ReanchoredLinksJSON: JSON.stringify([
                {
                  LinkID: 'lnk-part-verified',
                  MessageID: 'msg-f5-1',
                  TargetEntityID: 'ent-users',
                  TargetRecordID: 'user-demo-1',
                  TargetDisplayName: 'Demo User',
                  State: 'Active',
                  Confidence: 0.95,
                  MatchedText: null,
                  Anchor: null,
                },
                {
                  LinkID: 'lnk-part-fls-denied',
                  MessageID: 'msg-f5-1',
                  TargetEntityID: 'ent-users',
                  TargetRecordID: 'user-secret-2',
                  TargetDisplayName: null,
                  State: 'Active',
                  Confidence: 0.95,
                  MatchedText: null,
                  Anchor: null,
                },
              ]),
              TagsJSON: '[]',
              AudienceHash: 'hash-f5-1',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const adapter = new InboxRemoteDataAdapter(provider);

    // 1. Adapter LoadWorkspaceData includes hidden (IsActive=false) accounts so users can toggle them in Accounts & Plugins,
    //    AND resolves friendly individual source badge!
    const wsData = await adapter.LoadWorkspaceData();
    expect(wsData.Accounts).toHaveLength(1);
    expect(wsData.Accounts[0]!.IsActive).toBe(false);
    expect(wsData.Threads).toHaveLength(1);
    expect(wsData.Threads[0]!.ChannelTypeID).toBe(chLocalId);
    expect(wsData.Threads[0]!.ChannelDisplayName).toBe('Email');
    expect(wsData.Threads[0]!.SourceChannelKind).toBe('Email');
    expect(wsData.Threads[0]!.ChannelDriverClass).toBe('LocalJsonMultiSource');

    // 2. Adapter FetchThreadByID resolves inactive account provenance via IncludeInactive: true fallback
    //    AND maps participant-only verified & FLS-denied TargetDisplayName cleanly without "MJ: Users: MJ: Users"!
    const fetched = await adapter.FetchThreadByID(inactiveThreadId, [], []);
    expect(fetched).not.toBeNull();
    expect(fetched!.ChannelTypeID).toBe(chLocalId);
    expect(fetched!.ChannelDisplayName).toBe('Email');
    expect(fetched!.SourceChannelKind).toBe('Email');
    expect(fetched!.ChannelDriverClass).toBe('LocalJsonMultiSource');
    const verifiedLink = fetched!.EntityLinks.find((l) => l.ID === 'lnk-part-verified');
    expect(verifiedLink?.DisplayName).toBe('Demo User');
    const deniedLink = fetched!.EntityLinks.find((l) => l.ID === 'lnk-part-fls-denied');
    expect(deniedLink?.DisplayName).toBe('user-secret-2');
    expect(deniedLink?.DisplayName).not.toContain('STALE_SECRET');
    expect(deniedLink?.DisplayName).not.toBe('MJ: Users');

    // 3. Connected workspace ApplyNavigationState arriving BEFORE initial Refresh completes MUST NOT clobber provenance!
    deferFirstListChannels = true;
    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    try {
      const refreshPromise = comp.Refresh();
      // Deep-link navigation arrives while Refresh() is still awaiting LoadWorkspaceData()
      comp.ApplyNavigationState({ SelectedThreadID: inactiveThreadId });
      releaseListChannels({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          ChannelTypesJSON: JSON.stringify([
            {
              ID: chLocalId,
              Name: 'LocalJsonMultiSource',
              DisplayName: 'Local Multi-Source Fixture',
              DriverClass: 'LocalJsonMultiSource',
              Category: 'Custom',
              AuthMode: 'LocalFixture',
              CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
              Icon: 'fa-solid fa-envelope',
              IsActive: true,
            },
          ]),
          AccountsJSON: JSON.stringify([
            {
              ID: inactiveAcctId,
              ChannelTypeID: chLocalId,
              ChannelType: 'LocalJsonMultiSource',
              AccountScope: 'Org Shared',
              DisplayLabel: 'ICF Member Services Shared Inbox',
              AddressOrHandle: 'members@morecheese.org',
              HealthStatus: 'Healthy',
              IsActive: true,
            },
          ]),
          ConnectedAccountsJSON: '[]',
        },
      });
      await refreshPromise;
      await flushMicrotasks();
      fixture.detectChanges();

      const thread = comp.WorkspaceData.Threads.find((t) => t.ID === inactiveThreadId);
      expect(thread).toBeDefined();
      expect(thread!.ChannelTypeID).toBe(chLocalId);
      expect(thread!.ChannelDisplayName).toBe('Email');
      expect(thread!.SourceChannelKind).toBe('Email');
      expect(thread!.ChannelDriverClass).toBe('LocalJsonMultiSource');
      expect(thread!.IsHydrated).toBe(true);
    } finally {
      fixture.destroy();
    }
  });

  it('Slice I5 1B.3: maps LocalJsonMultiSource threads to individual friendly source badges (Email, Calendar, Slack, Teams)', async () => {
    const chLocalId = '875090e4-1967-4288-8771-2b341c1e7a20';
    const acctId = 'a1f80410-9b2d-4c6e-8f11-000000000001';
    const provider = createMockProvider(async (key) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chLocalId,
                  Name: 'LocalJsonMultiSource',
                  DisplayName: 'Local Multi-Source Fixture',
                  DriverClass: 'LocalJsonMultiSource',
                  Category: 'Custom',
                  AuthMode: 'LocalFixture',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                  Icon: 'fa-solid fa-database',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chLocalId,
                  ChannelType: 'LocalJsonMultiSource',
                  AccountScope: 'Personal',
                  DisplayLabel: 'ICF Executive Inbox',
                  AddressOrHandle: 'demo.user@morecheese.org',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: 't-email', AccountID: acctId, ProviderThreadID: 'thread-1', Subject: 'Email Thread', Snippet: 'hi', Status: 'Open', IsRead: false, IsStarred: false, NeedsReply: true, IsExternalAudience: true, PromotionState: 'None', MessageCount: 1 },
                { ID: 't-cal', AccountID: acctId, ProviderThreadID: 'cal-evt-1', Subject: 'Calendar Invite', Snippet: 'meet', Status: 'Open', IsRead: false, IsStarred: false, NeedsReply: false, IsExternalAudience: true, PromotionState: 'None', MessageCount: 1 },
                { ID: 't-slack', AccountID: acctId, ProviderThreadID: 'slack-ch-1', Subject: '#triage', Snippet: 'ping', Status: 'Open', IsRead: false, IsStarred: false, NeedsReply: false, IsExternalAudience: false, PromotionState: 'None', MessageCount: 1 },
                { ID: 't-teams', AccountID: acctId, ProviderThreadID: 'teams-chat-1', Subject: 'Marketing Chat', Snippet: 'sync', Status: 'Open', IsRead: false, IsStarred: false, NeedsReply: false, IsExternalAudience: false, PromotionState: 'None', MessageCount: 1 },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                { ThreadID: 't-email', SenderName: 'Henri', SenderAddress: 'h@x.org', Participants: [], HasSentMessage: false, MessagesPerHour: 1, MentionsCurrentUser: false, Tags: [], SourceChannelKind: 'Email' },
                { ThreadID: 't-cal', SenderName: 'Henri', SenderAddress: 'h@x.org', Participants: [], HasSentMessage: false, MessagesPerHour: 1, MentionsCurrentUser: false, Tags: [], SourceChannelKind: 'Calendar' },
                { ThreadID: 't-slack', SenderName: 'Wei-Lin', SenderAddress: 'w@mc.org', Participants: [], HasSentMessage: false, MessagesPerHour: 1, MentionsCurrentUser: false, Tags: [], SourceChannelKind: 'Slack' },
                { ThreadID: 't-teams', SenderName: 'Noor', SenderAddress: 'n@mc.org', Participants: [], HasSentMessage: false, MessagesPerHour: 1, MentionsCurrentUser: false, Tags: [], SourceChannelKind: 'Teams' },
              ]),
              TotalCount: 4,
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' } };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const adapter = new InboxRemoteDataAdapter(provider);
    const data = await adapter.LoadWorkspaceData();
    const byId = new Map(data.Threads.map((t) => [t.ID, t]));
    expect(byId.get('t-email')?.ChannelDisplayName).toBe('Email');
    expect(byId.get('t-cal')?.ChannelDisplayName).toBe('Calendar');
    expect(byId.get('t-slack')?.ChannelDisplayName).toBe('Slack');
    expect(byId.get('t-teams')?.ChannelDisplayName).toBe('Teams');
    for (const thread of data.Threads) {
      expect(thread.ChannelDisplayName).not.toContain('Local Multi-Source Fixture');
      expect(thread.ChannelTypeID).toBe(chLocalId);
    }
  });

  it('recovers cleanly to the first visible thread when InitialThreadID references a deleted or missing thread', async () => {
    const chId = '875090e4-1967-4288-8771-2b341c1e7a20';
    const acctId = 'a1f80410-9b2d-4c6e-8f11-000000000001';
    const validThreadId = '11111111-1111-4111-8111-111111111111';
    const staleThreadId = '99999999-9999-4999-8999-999999999999';
    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chId,
                  Name: 'LocalJsonMultiSource',
                  DisplayName: 'Local Multi-Source Fixture',
                  DriverClass: 'LocalJsonMultiSource',
                  Category: 'Custom',
                  AuthMode: 'LocalFixture',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                  Icon: 'fa-solid fa-database',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chId,
                  ChannelType: 'LocalJsonMultiSource',
                  AccountScope: 'Personal',
                  DisplayLabel: 'ICF Executive Inbox',
                  AddressOrHandle: 'demo.user@morecheese.org',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: validThreadId,
                  AccountID: acctId,
                  ProviderThreadID: 'thread-valid',
                  Subject: 'Valid Lead Thread',
                  Snippet: 'Hello world',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  MessageCount: 1,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: validThreadId,
                  SenderName: 'Henri Dubois',
                  SenderAddress: 'henri@saintclair.fr',
                  Participants: [],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  SourceChannelKind: 'Email',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          if (String(input?.['ThreadID'] ?? '').toLowerCase() === staleThreadId) {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: { Found: false },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: validThreadId,
                AccountID: acctId,
                Subject: 'Valid Lead Thread',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: false,
                PromotionState: 'None',
                MessageCount: 1,
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'm-valid-1',
                  ThreadID: validThreadId,
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SourceChannelKind: 'Email',
                  SenderName: 'Henri Dubois',
                  SenderAddress: 'henri@saintclair.fr',
                  RecipientsJSON: '[]',
                  Subject: 'Valid Lead Thread',
                  BodyPlainText: 'Recovered thread body content.',
                  BodyHTML: null,
                  AttachmentsJSON: null,
                  SentAt: null,
                  ReceivedAt: '2026-12-25T10:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                  OutboxSendsAt: null,
                  MetadataJSON: null,
                  OutboxError: null,
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' } };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider, InitialThreadID: staleThreadId },
    });
    try {
      const comp = fixture.componentInstance;
      const emittedSelections: Array<string | null> = [];
      comp.ViewStateChanged.subscribe((e) => emittedSelections.push(e.SelectedThreadID));

      await comp.Refresh();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(emittedSelections).toContain(validThreadId);
      const validThread = comp.WorkspaceData.Threads.find((t) => t.ID === validThreadId);
      expect(validThread?.IsHydrated).toBe(true);
      expect(validThread?.Messages[0]?.BodyPlainText).toBe('Recovered thread body content.');
      expect(fixture.nativeElement.querySelectorAll('.mj-inbox-msg-card').length).toBe(1);
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 4 F-1 (L3A): maps OutboxError & IsDraft from Inbox.GetThread, surfaces server-cancelled Not sent card, wires Inbox.DiscardDraft, and preserves Undo-restored draft across server refresh', async () => {
    const chId = '875090e4-1967-4288-8771-2b341c1e7a20';
    const acctId = 'a1f80410-9b2d-4c6e-8f11-000000000001';
    const threadId = '22222222-2222-4222-8222-222222222222';
    const serverBlockedMsgId = '33333333-3333-4333-8333-333333333333';
    const queuedUndoMsgId = '44444444-4444-4444-8444-444444444444';

    const discardedIds: string[] = [];
    let undoCancelledOnServer = false;
    let queuedReplyBody = '';

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chId,
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chId,
                  ChannelType: 'Outlook',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work Outlook',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: threadId,
                  AccountID: acctId,
                  Subject: 'Outbox Error & Undo Thread',
                  Snippet: 'Please send update',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  MessageCount: 2,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: threadId,
                  SenderName: 'Jordan Lee',
                  SenderAddress: 'jordan@acme.internal',
                  Participants: [
                    { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
                  ],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  SourceChannelKind: 'Email',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread': {
          const msgs: Array<Record<string, unknown>> = [
            {
              ID: 'm-in-1',
              ThreadID: threadId,
              Direction: 'Inbound',
              MessageKind: 'Original',
              SourceChannelKind: 'Email',
              SenderName: 'Jordan Lee',
              SenderAddress: 'jordan@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Test User', Address: 'test@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Outbox Error & Undo Thread',
              BodyPlainText: 'Can you confirm the Q1 budget?',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: '2026-12-25T10:00:00.000Z',
              IsDraft: false,
              OutboxState: 'None',
              OutboxSendsAt: null,
              MetadataJSON: null,
              OutboxError: null,
            },
          ];
          if (!discardedIds.includes(serverBlockedMsgId)) {
            msgs.push({
              ID: serverBlockedMsgId,
              ThreadID: threadId,
              Direction: 'Outbound',
              MessageKind: 'Reply',
              SourceChannelKind: 'Email',
              SenderName: 'Test User',
              SenderAddress: 'test@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Re: Outbox Error & Undo Thread',
              BodyPlainText: 'Server-blocked budget confirmation.',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: '2026-12-25T10:05:00.000Z',
              IsDraft: true,
              OutboxState: 'Cancelled',
              OutboxSendsAt: null,
              MetadataJSON: null,
              OutboxError: 'Caller lost send grant on account before dispatch.',
            });
          }
          if (queuedReplyBody) {
            msgs.push({
              ID: queuedUndoMsgId,
              ThreadID: threadId,
              Direction: 'Outbound',
              MessageKind: 'Reply',
              SourceChannelKind: 'Email',
              SenderName: 'Test User',
              SenderAddress: 'test@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Re: Outbox Error & Undo Thread',
              BodyPlainText: queuedReplyBody,
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: '2026-12-25T10:10:00.000Z',
              IsDraft: undoCancelledOnServer,
              OutboxState: undoCancelledOnServer ? 'Cancelled' : 'Queued Undo',
              OutboxSendsAt: undoCancelledOnServer ? null : new Date(Date.now() + 10_000).toISOString(),
              OutboxError: null,
            });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: threadId,
                AccountID: acctId,
                Subject: 'Outbox Error & Undo Thread',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: false,
                PromotionState: 'None',
                MessageCount: msgs.length,
              }),
              MessagesJSON: JSON.stringify(msgs),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        }
        case 'Inbox.ReplyToThread':
          queuedReplyBody = String(input['BodyPlainText'] ?? '');
          undoCancelledOnServer = false;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: threadId,
              MessageID: queuedUndoMsgId,
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
            },
          };
        case 'Inbox.CancelUndoOutbox':
          undoCancelledOnServer = true;
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.DiscardDraft':
          discardedIds.push(String(input['MessageID'] ?? ''));
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' } };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      const comp = fixture.componentInstance;
      await comp.Refresh();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const hydrated = comp.WorkspaceData.Threads.find((t) => t.ID === threadId)!;
      expect(hydrated.HasSentMessage).toBe(false);
      const mappedCancelled = hydrated.Messages.find((m) => m.ID === serverBlockedMsgId)!;
      expect(mappedCancelled.OutboxError).toBe('Caller lost send grant on account before dispatch.');
      expect(mappedCancelled.IsDraft).toBe(true);

      // Server-cancelled card renders with reason, body, Edit & Discard
      const blockedCard = fixture.nativeElement.querySelector(
        `[data-testid="inbox-msg-${serverBlockedMsgId}"]`,
      ) as HTMLElement;
      expect(blockedCard).not.toBeNull();
      expect(blockedCard.textContent).toContain('Not sent');
      expect(blockedCard.textContent).toContain('Caller lost send grant on account before dispatch.');
      expect(blockedCard.textContent).toContain('Server-blocked budget confirmation.');

      // Clicking Discard invokes Inbox.DiscardDraft and removes the card
      (
        blockedCard.querySelector(
          `[data-testid="inbox-msg-discard-${serverBlockedMsgId}"]`,
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(discardedIds).toContain(serverBlockedMsgId);
      expect(
        fixture.nativeElement.querySelector(`[data-testid="inbox-msg-${serverBlockedMsgId}"]`),
      ).toBeNull();

      // Queue a reply -> click Undo -> draft text restored AND undone server row stays hidden after refresh!
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-composer-collapsed-reply"]',
        ) as HTMLButtonElement | null
      )?.click();
      const area = fixture.nativeElement.querySelector(
        '[data-testid="inbox-composer-textarea"]',
      ) as HTMLTextAreaElement;
      area.value = 'Approved Q1 budget — please proceed.';
      area.dispatchEvent(new Event('input'));
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-composer-send-btn"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();

      expect(fixture.nativeElement.querySelector('[data-testid="inbox-outbox-toast"]')).toBeNull();
      const undoBtn = fixture.nativeElement.querySelector(
        `[data-testid="inbox-queued-undo-${queuedUndoMsgId}"]`,
      ) as HTMLButtonElement;
      expect(undoBtn).not.toBeNull();
      undoBtn.click();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(
        (
          fixture.nativeElement.querySelector(
            '[data-testid="inbox-composer-textarea"]',
          ) as HTMLTextAreaElement
        ).value,
      ).toBe('Approved Q1 budget — please proceed.');
      expect(
        fixture.nativeElement.querySelector(`[data-testid="inbox-msg-${queuedUndoMsgId}"]`),
      ).toBeNull();
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 5 F-1 (L3A): editing & re-sending a cancelled message with a server-stored attachment calls Inbox.SendDraft with RetainedAttachmentID without discarding, and SendMessage/ReplyToThread fail visibly on contentless attachments', async () => {
    const chId = '875090e4-1967-4288-8771-2b341c1e7a20';
    const acctId = 'a1f80410-9b2d-4c6e-8f11-00000000c501';
    const threadId = '22222222-2222-4222-8222-22222222c501';
    const cancelledMsgId = '33333333-3333-4333-8333-33333333c501';

    const sendDraftCalls: Array<Record<string, unknown>> = [];
    const sendMessageCalls: Array<Record<string, unknown>> = [];
    const discardCalls: Array<Record<string, unknown>> = [];
    let isRequeued = false;

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chId,
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chId,
                  ChannelType: 'Outlook',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work Outlook',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: threadId,
                  AccountID: acctId,
                  Subject: 'Contract With Attachment',
                  Snippet: 'Attached contract.pdf',
                  Status: 'Open',
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: false,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  MessageCount: 1,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: threadId,
                  SenderName: 'Test User',
                  SenderAddress: 'test@acme.internal',
                  Participants: [
                    { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
                  ],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  SourceChannelKind: 'Email',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: threadId,
                AccountID: acctId,
                Subject: 'Contract With Attachment',
                Status: 'Open',
                IsRead: true,
                IsStarred: false,
                NeedsReply: false,
                IsExternalAudience: false,
                PromotionState: 'None',
                MessageCount: 1,
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: cancelledMsgId,
                  ThreadID: threadId,
                  Direction: 'Outbound',
                  MessageKind: 'Original',
                  SourceChannelKind: 'Email',
                  SenderName: 'Test User',
                  SenderAddress: 'test@acme.internal',
                  RecipientsJSON: JSON.stringify([
                    { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
                  ]),
                  Subject: 'Contract With Attachment',
                  BodyPlainText: 'Please review contract.pdf',
                  BodyHTML: null,
                  AttachmentsJSON: JSON.stringify([
                    {
                      ID: 'att-stored-pdf',
                      FileName: 'contract.pdf',
                      ContentType: 'application/pdf',
                      SizeBytes: 12000,
                      ScanStatus: 'Not Scanned',
                    },
                    {
                      ID: 'att-remove-csv',
                      FileName: 'old-notes.csv',
                      ContentType: 'text/csv',
                      SizeBytes: 2048,
                      ScanStatus: 'Not Scanned',
                    },
                  ]),
                  SentAt: null,
                  ReceivedAt: '2026-12-25T10:00:00.000Z',
                  IsDraft: !isRequeued,
                  OutboxState: isRequeued ? 'Queued Undo' : 'Cancelled',
                  OutboxSendsAt: isRequeued ? new Date(Date.now() + 10_000).toISOString() : null,
                  OutboxError: isRequeued ? null : 'Approval rejected',
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        case 'Inbox.SendDraft':
          sendDraftCalls.push(input);
          isRequeued = true;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: threadId,
              MessageID: cancelledMsgId,
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
            },
          };
        case 'Inbox.SendMessage':
          sendMessageCalls.push(input);
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, OutboxState: 'Queued Undo' } };
        case 'Inbox.DiscardDraft':
          discardCalls.push(input);
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' } };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    // 1. Adapter guard: SendMessage / ReplyToThread MUST fail visibly when an attachment has no ContentBase64!
    const adapter = new InboxRemoteDataAdapter(provider);
    const badSend = await adapter.SendMessage({
      AccountID: acctId,
      To: [{ Name: 'Jordan', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false }],
      CC: [],
      BCC: [],
      Subject: 'Test',
      BodyPlainText: 'Body',
      Attachments: [{ ID: 'a-missing', FileName: 'contract.pdf', ContentType: 'application/pdf', SizeBytes: 12000 }],
      ExternalAcknowledged: false,
    });
    expect(badSend.Success).toBe(false);
    expect(badSend.ErrorMessage).toContain('contract.pdf');
    expect(sendMessageCalls).toHaveLength(0);

    // 2. Full L3A component: click Edit -> remove old-notes.csv -> keep contract.pdf -> Send -> calls Inbox.SendDraft with RetainedAttachmentID only, NEVER SendMessage or DiscardDraft!
    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      (
        fixture.nativeElement.querySelector(
          `[data-testid="inbox-msg-edit-${cancelledMsgId}"]`,
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();

      expect(
        fixture.nativeElement.querySelector('[data-testid="inbox-compose-attachments"]')?.textContent,
      ).toContain('contract.pdf');

      // Remove old-notes.csv, keep contract.pdf
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-compose-remove-att-att-remove-csv"]',
        ) as HTMLButtonElement
      ).click();

      const bodyIn = fixture.nativeElement.querySelector(
        '[data-testid="inbox-compose-body"]',
      ) as HTMLTextAreaElement;
      bodyIn.value = 'Updated body keeping contract.pdf';
      bodyIn.dispatchEvent(new Event('input'));

      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-compose-send-btn"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();

      expect(sendDraftCalls).toHaveLength(1);
      expect(sendDraftCalls[0]!['MessageID']).toBe(cancelledMsgId);
      expect(sendDraftCalls[0]!['BodyPlainText']).toBe('Updated body keeping contract.pdf');
      expect(JSON.parse(String(sendDraftCalls[0]!['AttachmentsJSON']))).toEqual([
        { RetainedAttachmentID: 'att-stored-pdf' },
      ]);
      expect(sendMessageCalls).toHaveLength(0);
      expect(discardCalls).toHaveLength(0);
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 5 F-2 (L3A): queued reply shows Queued status label, re-hydrates automatically when Undo window ends without Undo, and displays Not sent card + error toast without reload', async () => {
    const chId = '875090e4-1967-4288-8771-2b341c1e7a20';
    const acctId = 'a1f80410-9b2d-4c6e-8f11-00000000c502';
    const threadId = '22222222-2222-4222-8222-22222222c502';
    const replyMsgId = '44444444-4444-4444-8444-44444444c502';

    let replyQueued = false;
    let getThreadCallsAfterQueue = 0;

    const provider = createMockProvider(async (key, _input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chId,
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chId,
                  ChannelType: 'Outlook',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work Outlook',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: threadId,
                  AccountID: acctId,
                  Subject: 'Live Outbox Settlement Thread',
                  Snippet: 'Can we ship today?',
                  LastMessageAt: '2026-12-25T10:00:00.000Z',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  MessageCount: replyQueued ? 2 : 1,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: threadId,
                  SenderName: 'Jordan Lee',
                  SenderAddress: 'jordan@acme.internal',
                  Participants: [
                    { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
                  ],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  SourceChannelKind: 'Email',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread': {
          if (replyQueued) {
            getThreadCallsAfterQueue++;
          }
          // Call 1 (immediate refresh after queue) + Call 2 (1st post-undo poll): still Queued Undo.
          // Call 3 (2nd post-undo poll): background dispatcher has cancelled with OutboxError (thread LastMessageAt & MessageCount unchanged!).
          const serverCancelledNow = getThreadCallsAfterQueue >= 3;
          const msgs: Array<Record<string, unknown>> = [
            {
              ID: 'm-in-c5-2',
              ThreadID: threadId,
              Direction: 'Inbound',
              MessageKind: 'Original',
              SourceChannelKind: 'Email',
              SenderName: 'Jordan Lee',
              SenderAddress: 'jordan@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Test User', Address: 'test@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Live Outbox Settlement Thread',
              BodyPlainText: 'Can we ship today?',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: '2026-12-25T10:00:00.000Z',
              IsDraft: false,
              OutboxState: 'None',
              OutboxSendsAt: null,
              MetadataJSON: null,
              OutboxError: null,
            },
          ];
          if (replyQueued) {
            msgs.push({
              ID: replyMsgId,
              ThreadID: threadId,
              Direction: 'Outbound',
              MessageKind: 'Reply',
              SourceChannelKind: 'Email',
              SenderName: 'Test User',
              SenderAddress: 'test@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Re: Live Outbox Settlement Thread',
              BodyPlainText: 'Yes — shipping at 3pm.',
              BodyHTML: null,
              AttachmentsJSON: null,
              SentAt: null,
              ReceivedAt: '2026-12-25T10:05:00.000Z',
              IsDraft: serverCancelledNow,
              OutboxState: serverCancelledNow ? 'Cancelled' : 'Queued Undo',
              OutboxSendsAt: serverCancelledNow ? null : new Date(Date.now() + 40).toISOString(),
              OutboxError: serverCancelledNow
                ? 'Dispatch blocked: account send grant revoked.'
                : null,
            });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: threadId,
                AccountID: acctId,
                Subject: 'Live Outbox Settlement Thread',
                LastMessageAt: '2026-12-25T10:00:00.000Z',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: false,
                PromotionState: 'None',
                MessageCount: msgs.length,
              }),
              MessagesJSON: JSON.stringify(msgs),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        }
        case 'Inbox.ReplyToThread':
          replyQueued = true;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: threadId,
              MessageID: replyMsgId,
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 45).toISOString(),
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' } };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider, OutboxSettlementRetryDelayMs: 25 },
    });
    try {
      await fixture.componentInstance.Refresh();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-composer-collapsed-reply"]',
        ) as HTMLButtonElement | null
      )?.click();
      const ta = fixture.nativeElement.querySelector(
        '[data-testid="inbox-composer-textarea"]',
      ) as HTMLTextAreaElement;
      ta.value = 'Yes — shipping at 3pm.';
      ta.dispatchEvent(new Event('input'));
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-composer-send-btn"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      // Immediately after queueing, card shows Queued status label (NEVER looks like a sent message!)
      expect(
        fixture.nativeElement.querySelector(`[data-testid="inbox-msg-status-badge-${replyMsgId}"]`)
          ?.textContent,
      ).toBe('Queued');

      // Wait for the undo window to expire without clicking Undo -> bounded re-hydration detects Cancelled + OutboxError without reload!
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          const card = fixture.nativeElement.querySelector(
            `[data-testid="inbox-msg-${replyMsgId}"]`,
          ) as HTMLElement | null;
          expect(card).not.toBeNull();
          expect(card?.textContent).toContain('Not sent');
          expect(card?.textContent).toContain('Dispatch blocked: account send grant revoked.');
          expect(
            fixture.nativeElement.querySelector('[data-testid="inbox-toast-region"]')?.textContent,
          ).toContain('Dispatch blocked: account send grant revoked.');
        },
        { timeout: 2000 },
      );
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 6 F-1 (L3A): maps Outbound SentAt ahead of older ReceivedAt on sent messages while keeping ReceivedAt for Inbound and unsent Outbound messages', async () => {
    const threadId = '70000000-0000-4000-8000-00000000c621';
    const inboundId = '80000000-0000-4000-8000-00000000c621';
    const sentOutboundId = '80000000-0000-4000-8000-00000000c622';
    const queuedOutboundId = '80000000-0000-4000-8000-00000000c623';

    const provider = createMockProvider(async (opName) => {
      if (opName === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: threadId,
              AccountID: 'acct-1',
              Subject: 'Timestamp Parity Thread',
              Status: 'Open',
              IsRead: true,
              IsStarred: false,
              IsArchived: false,
              IsExternalAudience: false,
              NeedsReply: false,
              UnreadCount: 0,
              MessageCount: 3,
              LastMessageAt: '2026-12-25T15:00:00.000Z',
              PromotionState: 'None',
            }),
            MessagesJSON: JSON.stringify([
              {
                ID: inboundId,
                ThreadID: threadId,
                MessageKind: 'Original',
                Direction: 'Inbound',
                SenderName: 'Bob',
                SenderAddress: 'bob@example.org',
                RecipientsJSON: '[]',
                Subject: 'Timestamp Parity Thread',
                BodyPlainText: 'Inbound message.',
                ReceivedAt: '2026-12-24T10:00:00.000Z',
                SentAt: '2026-12-24T09:59:00.000Z',
                IsDraft: false,
                OutboxState: 'None',
              },
              {
                ID: sentOutboundId,
                ThreadID: threadId,
                MessageKind: 'Reply',
                Direction: 'Outbound',
                SenderName: 'Alice',
                SenderAddress: 'alice@example.org',
                RecipientsJSON: '[]',
                Subject: 'Re: Timestamp Parity Thread',
                BodyPlainText: 'Dispatched outbound reply.',
                ReceivedAt: '2026-12-23T08:00:00.000Z',
                SentAt: '2026-12-25T14:30:00.000Z',
                IsDraft: false,
                OutboxState: 'Sent',
              },
              {
                ID: queuedOutboundId,
                ThreadID: threadId,
                MessageKind: 'Reply',
                Direction: 'Outbound',
                SenderName: 'Alice',
                SenderAddress: 'alice@example.org',
                RecipientsJSON: '[]',
                Subject: 'Re: Timestamp Parity Thread',
                BodyPlainText: 'Queued outbound reply.',
                ReceivedAt: '2026-12-25T15:00:00.000Z',
                SentAt: null,
                IsDraft: false,
                OutboxState: 'Queued Undo',
              },
            ]),
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });

    const adapter = new InboxRemoteDataAdapter(provider);
    const hydrated = await adapter.HydrateThread({
      ID: threadId,
      AccountID: 'acct-1',
      ChannelTypeID: 'ch-1',
      ChannelDisplayName: 'Email',
      ChannelDriverClass: 'LocalJsonMultiSource',
      ChannelCategory: 'Custom',
      ChannelShape: 'Mail',
      SourceChannelKind: 'Email',
      Subject: 'Timestamp Parity Thread',
      Snippet: '',
      SenderName: 'Bob',
      SenderAddress: 'bob@example.org',
      Participants: [],
      LastActivityAt: '2026-12-25T15:00:00.000Z',
      MessageCount: 3,
      Status: 'Open',
      SnoozedUntil: null,
      IsRead: true,
      IsStarred: false,
      IsExternalAudience: false,
      NeedsReply: false,
      HasSentMessage: true,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      AudienceHash: null,
      Tags: [],
      PromotionState: 'None',
      EntityLinks: [],
      Messages: [],
    });

    expect(hydrated).not.toBeNull();
    expect(hydrated!.Messages).toHaveLength(3);
    expect(hydrated!.Messages[0]!.SentOrReceivedAt).toBe('2026-12-24T10:00:00.000Z');
    expect(hydrated!.Messages[1]!.SentOrReceivedAt).toBe('2026-12-25T14:30:00.000Z');
    expect(hydrated!.Messages[2]!.SentOrReceivedAt).toBe('2026-12-25T15:00:00.000Z');
  });

  it('Cycle 10 F-2 (L3A): discarding the last message of a MessageCount=0 compose thread removes the thread from WorkspaceData, moves selection to a valid thread, and blocks stale ListThreads resurrection', async () => {
    const acctId = '50000000-0000-4000-8000-00000000c10f';
    const chId = '40000000-0000-4000-8000-00000000c10f';
    const ghostThreadId = '70000000-0000-4000-8000-00000000c101';
    const realThreadId = '70000000-0000-4000-8000-00000000c102';
    const ghostMsgId = '80000000-0000-4000-8000-00000000c101';
    const realMsgId = '80000000-0000-4000-8000-00000000c102';

    let discarded = false;
    const provider = createMockProvider(async (opName, params) => {
      switch (opName) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                { ID: chId, Name: 'OutlookGraph', DisplayName: 'Microsoft Outlook', DriverClass: 'OutlookGraph', Category: 'First Party', IsActive: true },
              ]),
              AccountsJSON: JSON.stringify([
                { ID: acctId, ChannelTypeID: chId, AccountScope: 'Personal', DisplayLabel: 'Work Mail', AddressOrHandle: 'alex@acme.internal', HealthStatus: 'Healthy', IsActive: true },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          // Intentionally still returns ghostThreadId even after discard to simulate a stale in-flight list refresh!
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: ghostThreadId,
                  AccountID: acctId,
                  Subject: 'Ghost Compose Thread',
                  Snippet: 'Discarded draft text',
                  LastMessageAt: '2026-12-26T12:00:00.000Z',
                  Status: 'Open',
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: false,
                  IsExternalAudience: true,
                  PromotionState: 'None',
                  MessageCount: 0,
                },
                {
                  ID: realThreadId,
                  AccountID: acctId,
                  Subject: 'Real Active Thread',
                  Snippet: 'Actual conversation',
                  LastMessageAt: '2026-12-26T11:00:00.000Z',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  MessageCount: 1,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                { ThreadID: ghostThreadId, ChannelTypeID: chId, ChannelDisplayName: 'Microsoft Outlook', ChannelDriverClass: 'OutlookGraph', ChannelCategory: 'First Party', ChannelShape: 'Mail' },
                { ThreadID: realThreadId, ChannelTypeID: chId, ChannelDisplayName: 'Microsoft Outlook', ChannelDriverClass: 'OutlookGraph', ChannelCategory: 'First Party', ChannelShape: 'Mail' },
              ]),
              TotalCount: 2,
            },
          };
        case 'Inbox.GetThread': {
          const requestedId = String((params as { ThreadID?: string })?.ThreadID ?? '');
          if (requestedId.toLowerCase() === ghostThreadId.toLowerCase()) {
            return {
              Success: true,
              ResultCode: 'SUCCESS',
              Output: {
                Found: !discarded,
                ThreadJSON: JSON.stringify({
                  ID: ghostThreadId,
                  AccountID: acctId,
                  Subject: 'Ghost Compose Thread',
                  Snippet: 'Discarded draft text',
                  LastMessageAt: '2026-12-26T12:00:00.000Z',
                  Status: 'Open',
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: false,
                  IsExternalAudience: true,
                  PromotionState: 'None',
                  MessageCount: 0,
                }),
                MessagesJSON: JSON.stringify([
                  {
                    ID: ghostMsgId,
                    ThreadID: ghostThreadId,
                    MessageKind: 'Original',
                    Direction: 'Outbound',
                    SenderName: 'Alex',
                    SenderAddress: 'alex@acme.internal',
                    RecipientsJSON: '[]',
                    Subject: 'Ghost Compose Thread',
                    BodyPlainText: 'Discarded draft text',
                    ReceivedAt: '2026-12-26T12:00:00.000Z',
                    SentAt: null,
                    IsDraft: true,
                    OutboxState: 'Cancelled',
                    OutboxError: 'Undone by user',
                  },
                ]),
                LinksJSON: '[]',
                ReanchoredLinksJSON: '[]',
                TagsJSON: '[]',
              },
            };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: realThreadId,
                AccountID: acctId,
                Subject: 'Real Active Thread',
                Snippet: 'Actual conversation',
                LastMessageAt: '2026-12-26T11:00:00.000Z',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: false,
                PromotionState: 'None',
                MessageCount: 1,
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: realMsgId,
                  ThreadID: realThreadId,
                  MessageKind: 'Original',
                  Direction: 'Inbound',
                  SenderName: 'Alex',
                  SenderAddress: 'alex@acme.internal',
                  RecipientsJSON: '[]',
                  Subject: 'Real Active Thread',
                  BodyPlainText: 'Actual conversation',
                  ReceivedAt: '2026-12-26T11:00:00.000Z',
                  SentAt: '2026-12-26T11:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        }
        case 'Inbox.DiscardDraft':
          discarded = true;
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return { Success: true, ResultCode: 'SUCCESS', Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' } };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const viewEvents: Array<string | null> = [];
    fixture.componentInstance.ViewStateChanged.subscribe((e) => viewEvents.push(e.SelectedThreadID));

    try {
      await fixture.componentInstance.Refresh();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(
        fixture.nativeElement.querySelector(`[data-testid="inbox-thread-row-${ghostThreadId}"]`),
      ).not.toBeNull();

      (
        fixture.nativeElement.querySelector(
          `[data-testid="inbox-msg-discard-${ghostMsgId}"]`,
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(discarded).toBe(true);
      expect(
        fixture.componentInstance.WorkspaceData.Threads.some((t) => t.ID === ghostThreadId),
      ).toBe(false);
      expect(
        fixture.nativeElement.querySelector(`[data-testid="inbox-thread-row-${ghostThreadId}"]`),
      ).toBeNull();
      expect(viewEvents[viewEvents.length - 1]).toBe(realThreadId);

      // Simulate a stale in-flight ListThreads response arriving right after discard -> MUST NOT resurrect ghostThreadId!
      await (
        fixture.componentInstance as unknown as {
          loadThreadsForActiveView: (append: boolean, skipAutoHydrate?: boolean) => Promise<void>;
        }
      ).loadThreadsForActiveView(false, true);
      fixture.detectChanges();
      expect(
        fixture.componentInstance.WorkspaceData.Threads.some((t) => t.ID === ghostThreadId),
      ).toBe(false);
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 12 F-1 (L3A): propagates server DiscardDraft ErrorMessage into the UI toast and submits the latest real MessageID on AttachToRecord after reply->undo refresh', async () => {
    const acctId = '50000000-0000-4000-8000-00000000c121';
    const chId = '60000000-0000-4000-8000-00000000c121';
    const threadId = '70000000-0000-4000-8000-00000000c121';
    const realMsgId = '80000000-0000-4000-8000-00000000c121';
    const undoneMsgId = '80000000-0000-4000-8000-00000000c122';
    const blockedDraftId = '80000000-0000-4000-8000-00000000c123';
    const targetEntId = '90000000-0000-4000-8000-00000000c121';

    let hasQueuedReply = false;
    let hasCancelledReply = false;
    const attachInputs: Array<Record<string, unknown>> = [];

    const provider = createMockProvider(async (opKey, input) => {
      switch (opKey) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chId,
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'FirstParty',
                  AuthMode: 'OAuthDelegated',
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail', SupportsAttachments: true }),
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chId,
                  DisplayLabel: 'Work Mail',
                  AddressOrHandle: 'exec@acme.internal',
                  AccountScope: 'Personal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              TotalCount: 1,
              ThreadsJSON: JSON.stringify([
                {
                  ID: threadId,
                  AccountID: acctId,
                  Subject: 'Cycle 12 Attach Thread',
                  Snippet: 'Real inbound correspondence body.',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: false,
                  MessageCount: 1,
                  LastMessageAt: '2026-12-26T10:00:00.000Z',
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: threadId,
                  SenderName: 'Jordan Lee',
                  SenderAddress: 'jordan@acme.internal',
                  HasSentMessage: false,
                  ChannelTypeID: chId,
                  ChannelDisplayName: 'Outlook Mail',
                  ChannelDriverClass: 'OutlookGraph',
                  ChannelCategory: 'FirstParty',
                  ChannelShape: 'Mail',
                },
              ]),
            },
          };
        case 'Inbox.GetThread': {
          const messages: Array<Record<string, unknown>> = [
            {
              ID: realMsgId,
              ThreadID: threadId,
              MessageKind: 'Original',
              Direction: 'Inbound',
              SenderName: 'Jordan Lee',
              SenderAddress: 'jordan@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Exec', Address: 'exec@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Cycle 12 Attach Thread',
              BodyPlainText: 'Real inbound correspondence body.',
              ReceivedAt: '2026-12-26T10:00:00.000Z',
              IsDraft: false,
              OutboxState: 'None',
            },
            {
              ID: blockedDraftId,
              ThreadID: threadId,
              MessageKind: 'Reply',
              Direction: 'Outbound',
              SenderName: 'Exec',
              SenderAddress: 'exec@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Re: Cycle 12 Attach Thread',
              BodyPlainText: 'Legacy draft blocked by Shared Snapshot.',
              ReceivedAt: '2026-12-26T10:05:00.000Z',
              IsDraft: true,
              OutboxState: 'Cancelled',
              OutboxError: 'Previously cancelled',
            },
          ];
          if (hasQueuedReply || hasCancelledReply) {
            messages.push({
              ID: undoneMsgId,
              ThreadID: threadId,
              MessageKind: 'Reply',
              Direction: 'Outbound',
              SenderName: 'Exec',
              SenderAddress: 'exec@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Re: Cycle 12 Attach Thread',
              BodyPlainText: 'UNSENT reply text after undo.',
              ReceivedAt: '2026-12-26T10:10:00.000Z',
              IsDraft: hasCancelledReply,
              OutboxState: hasCancelledReply ? 'Cancelled' : 'Queued Undo',
              ...(hasCancelledReply ? {} : { OutboxSendsAt: new Date(Date.now() + 10_000).toISOString() }),
            });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: threadId,
                AccountID: acctId,
                Subject: 'Cycle 12 Attach Thread',
                Snippet: 'Real inbound correspondence body.',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: false,
                MessageCount: 1,
                LastMessageAt: '2026-12-26T10:00:00.000Z',
              }),
              MessagesJSON: JSON.stringify(messages),
              LinksJSON: JSON.stringify([
                {
                  ID: 'lnk-c12-1',
                  ThreadID: threadId,
                  MessageID: realMsgId,
                  TargetEntityID: targetEntId,
                  TargetRecordID: 'rec-c12-1',
                  TargetDisplayName: 'Fromagerie Saint-Clair',
                  State: 'Confirmed',
                },
              ]),
              ReanchoredLinksJSON: JSON.stringify([
                {
                  LinkID: 'lnk-c12-1',
                  TargetEntityID: targetEntId,
                  TargetEntityName: 'MJ: Companies',
                  TargetRecordID: 'rec-c12-1',
                  TargetDisplayName: 'Fromagerie Saint-Clair',
                  State: 'Confirmed',
                },
              ]),
              TagsJSON: '[]',
            },
          };
        }
        case 'Inbox.ReplyToThread':
          hasQueuedReply = true;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: threadId,
              MessageID: undoneMsgId,
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 10_000).toISOString(),
            },
          };
        case 'Inbox.CancelUndoOutbox':
          hasCancelledReply = true;
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
        case 'Inbox.AttachToRecord':
          attachInputs.push(input);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { Success: true, LinkID: 'lnk-created-c12', LinkKind: String(input['Mode']) },
          };
        case 'Inbox.DiscardDraft':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: false,
              ErrorMessage: 'Cannot discard this message because it is referenced by a Shared Snapshot.',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });

    try {
      await fixture.componentInstance.Refresh();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      // 1. Discard failure surfaces exact server ErrorMessage in toast instead of generic 'Please try again'
      (
        fixture.nativeElement.querySelector(
          `[data-testid="inbox-msg-discard-${blockedDraftId}"]`,
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const toastText =
        fixture.nativeElement.querySelector('[data-testid="inbox-toast-region"]')?.textContent ?? '';
      expect(toastText).toContain('referenced by a Shared Snapshot');
      expect(toastText).not.toContain('Please try again');

      // 2. Reply -> Undo (triggers refreshAfterOutboundMutation returning undoneMsgId last) -> Attach -> uses realMsgId!
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-composer-collapsed-reply"]',
        ) as HTMLButtonElement | null
      )?.click();
      const area = fixture.nativeElement.querySelector(
        '[data-testid="inbox-composer-textarea"]',
      ) as HTMLTextAreaElement;
      area.value = 'UNSENT reply text after undo.';
      area.dispatchEvent(new Event('input'));
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-composer-send-btn"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();

      (
        fixture.nativeElement.querySelector(
          '[data-testid^="inbox-queued-undo-"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-action-attach"]',
        ) as HTMLButtonElement
      ).click();
      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-attach-mode-shared"]',
        ) as HTMLButtonElement
      ).click();
      const preview = fixture.nativeElement.querySelector(
        '[data-testid="inbox-redact-preview"]',
      ) as HTMLElement;
      expect(preview.textContent).toContain('Real inbound correspondence body.');
      expect(preview.textContent).not.toContain('UNSENT reply text');

      (
        fixture.nativeElement.querySelector(
          '[data-testid="inbox-attach-confirm-btn"]',
        ) as HTMLButtonElement
      ).click();
      await flushMicrotasks();
      await flushMicrotasks();

      expect(attachInputs).toHaveLength(1);
      expect(attachInputs[0]!['MessageID']).toBe(realMsgId);
    } finally {
      fixture.destroy();
    }
  });

  it('Cycle 13 F-1 (L3A connected workspace): keeps Attach-to-Record pinned to the reviewed message with its staged redactions and acknowledgement when an undo-window reply settles to Sent mid-review', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00.000Z'));

    const acctId = '50000000-0000-4000-8000-00000000c131';
    const chId = '60000000-0000-4000-8000-00000000c131';
    const threadId = '70000000-0000-4000-8000-00000000c131';
    const recvMsgId = '80000000-0000-4000-8000-00000000c131';
    const replyMsgId = '80000000-0000-4000-8000-00000000c132';
    const targetEntId = '90000000-0000-4000-8000-00000000c131';

    let replyState: 'none' | 'Queued Undo' | 'Sent' = 'none';
    let replyBody = '';
    const attachInputs: Array<Record<string, unknown>> = [];

    const provider = createMockProvider(async (opKey, input) => {
      switch (opKey) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chId,
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'FirstParty',
                  AuthMode: 'OAuthDelegated',
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail', SupportsAttachments: true }),
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctId,
                  ChannelTypeID: chId,
                  DisplayLabel: 'Work Mail',
                  AddressOrHandle: 'exec@acme.internal',
                  AccountScope: 'Personal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              TotalCount: 1,
              ThreadsJSON: JSON.stringify([
                {
                  ID: threadId,
                  AccountID: acctId,
                  Subject: 'Cycle 13 Mid-Review Settlement Thread',
                  Snippet: 'Vendor accepts renewal. Contact SSN 123-45-6789.',
                  Status: 'Open',
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: true,
                  MessageCount: replyState === 'Sent' ? 2 : 1,
                  LastMessageAt:
                    replyState === 'Sent'
                      ? '2026-12-26T12:00:02.000Z'
                      : '2026-12-26T11:00:00.000Z',
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: threadId,
                  SenderName: 'Elena Vance',
                  SenderAddress: 'elena@memberorg.org',
                  HasSentMessage: replyState === 'Sent',
                  ChannelTypeID: chId,
                  ChannelDisplayName: 'Outlook Mail',
                  ChannelDriverClass: 'OutlookGraph',
                  ChannelCategory: 'FirstParty',
                  ChannelShape: 'Mail',
                },
              ]),
            },
          };
        case 'Inbox.GetThread': {
          const messages: Array<Record<string, unknown>> = [
            {
              ID: recvMsgId,
              ThreadID: threadId,
              MessageKind: 'Original',
              Direction: 'Inbound',
              SenderName: 'Elena Vance',
              SenderAddress: 'elena@memberorg.org',
              RecipientsJSON: JSON.stringify([
                { Name: 'Exec', Address: 'exec@acme.internal', Role: 'To', IsExternal: false },
              ]),
              Subject: 'Cycle 13 Mid-Review Settlement Thread',
              BodyPlainText: 'Vendor accepts renewal. Contact SSN 123-45-6789.',
              ReceivedAt: '2026-12-26T11:00:00.000Z',
              IsDraft: false,
              OutboxState: 'None',
            },
          ];
          if (replyState !== 'none') {
            messages.push({
              ID: replyMsgId,
              ThreadID: threadId,
              MessageKind: 'Reply',
              Direction: 'Outbound',
              SenderName: 'Exec',
              SenderAddress: 'exec@acme.internal',
              RecipientsJSON: JSON.stringify([
                { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true },
              ]),
              Subject: 'Re: Cycle 13 Mid-Review Settlement Thread',
              BodyPlainText: replyBody,
              ReceivedAt: '2026-12-26T12:00:01.000Z',
              SentAt: replyState === 'Sent' ? '2026-12-26T12:00:02.000Z' : null,
              IsDraft: false,
              OutboxState: replyState,
              OutboxSendsAt:
                replyState === 'Queued Undo' ? '2026-12-26T12:00:01.500Z' : null,
            });
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: threadId,
                AccountID: acctId,
                Subject: 'Cycle 13 Mid-Review Settlement Thread',
                Snippet: 'Vendor accepts renewal. Contact SSN 123-45-6789.',
                Status: 'Open',
                IsRead: true,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: true,
                MessageCount: replyState === 'Sent' ? 2 : 1,
                LastMessageAt:
                  replyState === 'Sent'
                    ? '2026-12-26T12:00:02.000Z'
                    : '2026-12-26T11:00:00.000Z',
              }),
              MessagesJSON: JSON.stringify(messages),
              LinksJSON: JSON.stringify([
                {
                  ID: 'lnk-c13-1',
                  ThreadID: threadId,
                  MessageID: recvMsgId,
                  TargetEntityID: targetEntId,
                  TargetRecordID: 'rec-c13-1',
                  TargetDisplayName: 'Fromagerie Saint-Clair',
                  State: 'Confirmed',
                },
              ]),
              ReanchoredLinksJSON: JSON.stringify([
                {
                  LinkID: 'lnk-c13-1',
                  TargetEntityID: targetEntId,
                  TargetEntityName: 'MJ: Companies',
                  TargetRecordID: 'rec-c13-1',
                  TargetDisplayName: 'Fromagerie Saint-Clair',
                  State: 'Confirmed',
                },
              ]),
              TagsJSON: '[]',
              AudienceHash: 'hmac-c13-ext',
            },
          };
        }
        case 'Inbox.PreviewAudience':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              RecipientsJSON: JSON.stringify([
                { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true },
              ]),
              HasExternalRecipient: true,
              AudienceHash: 'hmac-c13-ext',
            },
          };
        case 'Inbox.ReplyToThread':
          replyBody = String(input['BodyPlainText'] ?? '');
          replyState = 'Queued Undo';
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: threadId,
              MessageID: replyMsgId,
              OutboxState: 'Queued Undo',
              OutboxSendsAt: new Date(Date.now() + 1_500).toISOString(),
              AudienceHash: 'hmac-c13-ext',
            },
          };
        case 'Inbox.AttachToRecord':
          attachInputs.push(input);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { Success: true, LinkID: 'lnk-c13-shared', LinkKind: String(input['Mode']) },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({
                UndoWindowSeconds: 10,
                InternalDomains: ['acme.internal'],
              }),
              LockedByTierJSON: '{}',
              AppliedPolicyIDsJSON: '[]',
            },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider, OutboxSettlementRetryDelayMs: 50 },
    });

    try {
      await fixture.componentInstance.Refresh();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;

      // 1. Send confidential reply (enters 1.5s undo window)
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-collapsed-reply"]')?.click();
      const area = el.querySelector<HTMLTextAreaElement>('[data-testid="inbox-composer-textarea"]')!;
      area.value = 'INTERNAL: strictly confidential - our walk-away price is 40k.';
      area.dispatchEvent(new Event('input'));
      const extAck = el.querySelector<HTMLInputElement>('[data-testid="inbox-external-ack-checkbox"]');
      if (extAck) {
        extAck.checked = true;
        extAck.dispatchEvent(new Event('change'));
      }
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-composer-send-btn"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      // 2. Open Attach to Record during the undo window, choose Shared Snapshot, redact SSN, acknowledge warning
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-action-attach"]')!.click();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-mode-shared"]')!.click();
      expect(el.querySelector('[data-testid="inbox-redact-preview"]')?.textContent).toContain(
        'Vendor accepts renewal.',
      );
      el.querySelector<HTMLButtonElement>('[data-testid^="inbox-redact-span-SSN_PATTERN"]')!.click();
      const ack = el.querySelector<HTMLInputElement>('[data-testid="inbox-attach-ack-warnings"]')!;
      ack.checked = true;
      ack.dispatchEvent(new Event('change'));

      // 3. Server dispatches reply ('Sent') as undo window elapses -> OnOutboxWindowElapsed rehydrates thread while modal stays open!
      replyState = 'Sent';
      await vi.advanceTimersByTimeAsync(1_600);
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      // Verify thread now holds the settled reply, yet the open Attach modal STILL previews & targets recvMsgId with SSN redacted!
      expect(
        fixture.componentInstance.WorkspaceData.Threads[0]?.Messages.some(
          (m) => m.ID === replyMsgId && m.OutboxState === 'Sent',
        ),
      ).toBe(true);
      const previewAfter = el.querySelector('[data-testid="inbox-redact-preview"]')?.textContent ?? '';
      expect(previewAfter).toContain('Vendor accepts renewal.');
      expect(previewAfter).toContain('[REDACTED: SSN]');
      expect(previewAfter).not.toContain('walk-away price');

      // 4. Publish Shared Snapshot -> MUST submit recvMsgId + SSN redaction span, NEVER replyMsgId!
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-attach-confirm-btn"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      expect(attachInputs).toHaveLength(1);
      expect(attachInputs[0]!['MessageID']).toBe(recvMsgId);
      expect(attachInputs[0]!['Mode']).toBe('Shared Snapshot');
      expect(attachInputs[0]!['AcknowledgeWarnings']).toBe(true);
      const spans = JSON.parse(String(attachInputs[0]!['RedactionSpansJSON'] ?? '[]')) as Array<{
        ExpectedText: string;
      }>;
      expect(spans).toHaveLength(1);
      expect(spans[0]!.ExpectedText).toBe('123-45-6789');
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('ResolveHovercard enriches RLS-allowed links with universal RecordPreviewData and SaveRecordPreview enforces update permissions & FLS', async () => {
    const companyId = '44444444-4444-4444-4444-444444444444';
    const recordId = '55555555-5555-5555-5555-555555555555';
    let allowHovercard = true;
    let canUpdateEntity = true;
    let canUpdateCity = true;
    const savedFieldValues: Record<string, unknown> = {};

    const nameField = {
      Name: 'Name',
      DisplayNameOrName: 'Name',
      IsPrimaryKey: false,
      ReadOnly: false,
      IsVirtual: false,
      AllowUpdateAPI: true,
      DefaultInView: true,
      TSType: 'string',
      GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: true }),
    };
    const cityField = {
      Name: 'City',
      DisplayNameOrName: 'City',
      IsPrimaryKey: false,
      ReadOnly: false,
      IsVirtual: false,
      AllowUpdateAPI: true,
      DefaultInView: true,
      TSType: 'string',
      GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: canUpdateCity }),
    };
    const entityStub = {
      ID: companyId,
      Name: 'MJ: Companies',
      DisplayNameOrName: 'MJ: Companies',
      Icon: 'fa-solid fa-building',
      AllowUpdateAPI: true,
      FieldLevelSecurityApplies: true,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
      NameField: nameField,
      Fields: [{ Name: 'ID', IsPrimaryKey: true }, nameField, cityField],
      GetUserPermisions: () => ({ CanRead: true, CanUpdate: canUpdateEntity }),
    };

    const provider = {
      CurrentUser: { ID: 'user-1', Email: 'demo@example.org' } as UserInfo,
      Entities: [entityStub],
      EntityByName: (name: string) => (name === 'MJ: Companies' ? entityStub : undefined),
      RouteOperation: vi.fn(async (opName: string) => {
        if (opName === 'Inbox.ResolveEntityHovercard') {
          return {
            Success: true,
            Output: allowHovercard
              ? {
                  Allowed: true,
                  EntityName: 'MJ: Companies',
                  RecordID: recordId,
                  DisplayName: 'Fromagerie Saint-Clair',
                  FieldsJSON: JSON.stringify({ Name: 'Fromagerie Saint-Clair', City: 'Lyon' }),
                  Reason: null,
                }
              : {
                  Allowed: false,
                  EntityName: 'MJ: Companies',
                  RecordID: recordId,
                  DisplayName: 'Fromagerie Saint-Clair',
                  FieldsJSON: '{}',
                  Reason: 'Denied by RLS policy',
                },
          } as RemoteOpResult<Record<string, unknown>>;
        }
        return { Success: true, Output: {} } as RemoteOpResult<Record<string, unknown>>;
      }),
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [{ ID: recordId, Name: 'Fromagerie Saint-Clair', City: savedFieldValues['City'] ?? 'Lyon' }],
      })),
      GetEntityObject: vi.fn(async () => ({
        InnerLoad: vi.fn(async () => true),
        Set: vi.fn((fieldName: string, value: unknown) => {
          savedFieldValues[fieldName] = value;
        }),
        Save: vi.fn(async () => true),
        LatestResult: { Message: '' },
      })),
    } as unknown as IMetadataProvider;

    const adapter = new InboxRemoteDataAdapter(provider);
    const link = {
      ID: 'lnk-company-1',
      ThreadID: 'thr-1',
      EntityID: companyId,
      EntityName: 'MJ: Companies',
      RecordID: recordId,
      DisplayName: 'Fromagerie Saint-Clair',
      MatchedText: 'Fromagerie Saint-Clair',
      State: 'Confirmed' as const,
    };

    // 1. RLS-allowed resolves full universal RecordPreviewData with icon, stripped badge, and Quick Edit metadata
    const allowedRes = await adapter.ResolveHovercard(link);
    expect(allowedRes.Allowed).toBe(true);
    expect(allowedRes.Preview).not.toBeNull();
    expect(allowedRes.Preview?.EntityDisplayName).toBe('Companies');
    expect(allowedRes.Preview?.EntityIcon).toBe('fa-solid fa-building');
    expect(allowedRes.Preview?.CanEditRecord).toBe(true);
    expect(allowedRes.Preview?.Fields.find((f) => f.FieldName === 'City')?.Value).toBe('Lyon');

    // 2. SaveRecordPreview persists edited fields and returns refreshed preview
    const saveOk = await adapter.SaveRecordPreview({
      Link: link,
      Summary: allowedRes.Preview!,
      UpdatedFields: { City: 'Paris' },
    });
    expect(saveOk.Success).toBe(true);
    expect(savedFieldValues['City']).toBe('Paris');
    expect(saveOk.Preview?.Fields.find((f) => f.FieldName === 'City')?.Value).toBe('Paris');

    // 3. FLS CanUpdate=false rejects unauthorized field edit fail-closed
    canUpdateCity = false;
    const flsDenied = await adapter.SaveRecordPreview({
      Link: link,
      Summary: allowedRes.Preview!,
      UpdatedFields: { City: 'Blocked' },
    });
    expect(flsDenied.Success).toBe(false);
    expect(flsDenied.ErrorMessage).toContain('permission');
    canUpdateCity = true;

    // 4. Entity CanUpdate=false rejects edit fail-closed
    canUpdateEntity = false;
    const entityDenied = await adapter.SaveRecordPreview({
      Link: link,
      Summary: allowedRes.Preview!,
      UpdatedFields: { City: 'Blocked' },
    });
    expect(entityDenied.Success).toBe(false);
    canUpdateEntity = true;

    // 5. RLS-denied ResolveHovercard fails closed with zero Preview / zero Fields
    allowHovercard = false;
    const deniedRes = await adapter.ResolveHovercard(link);
    expect(deniedRes.Allowed).toBe(false);
    expect(deniedRes.Preview).toBeUndefined();
    expect(deniedRes.Reason).toBe('Denied by RLS policy');
  });

  it('Opus F-2, F-3, F-8: SaveRecordPreview fails closed without CurrentUser, on unknown/read-only fields, or mismatched Summary (never calls Save); ResolveHovercard rejects entity mismatch; non-UUID DisplayName update is case-sensitive', async () => {
    const companyId = '44444444-4444-4444-4444-444444444444';
    const otherEntityId = '99999999-9999-9999-9999-999999999999';
    const recordId = 'rec-42';
    const saveSpy = vi.fn(async () => true);
    const getEntitySpy = vi.fn(async () => ({
      InnerLoad: vi.fn(async () => true),
      Set: vi.fn(),
      Save: saveSpy,
      LatestResult: { Message: '' },
    }));

    const nameField = {
      Name: 'Name',
      DisplayNameOrName: 'Name',
      IsPrimaryKey: false,
      ReadOnly: false,
      IsVirtual: false,
      AllowUpdateAPI: true,
      DefaultInView: true,
      TSType: 'string',
      GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: true }),
    };
    const readOnlyField = {
      Name: 'CreatedCode',
      DisplayNameOrName: 'Created Code',
      IsPrimaryKey: false,
      ReadOnly: true,
      IsVirtual: false,
      AllowUpdateAPI: true,
      TSType: 'string',
      GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: true }),
    };
    const companyStub = {
      ID: companyId,
      Name: 'MJ: Companies',
      DisplayNameOrName: 'MJ: Companies',
      Icon: 'fa-solid fa-building',
      AllowUpdateAPI: true,
      FieldLevelSecurityApplies: true,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
      NameField: nameField,
      Fields: [{ Name: 'ID', IsPrimaryKey: true }, nameField, readOnlyField],
      GetUserPermisions: () => ({ CanRead: true, CanUpdate: true }),
    };
    const otherStub = {
      ID: otherEntityId,
      Name: 'MJ: Invoices',
      DisplayNameOrName: 'MJ: Invoices',
      Icon: 'fa-solid fa-receipt',
      AllowUpdateAPI: true,
      FieldLevelSecurityApplies: false,
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      FirstPrimaryKey: { Name: 'ID' },
      PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
      NameField: nameField,
      Fields: [{ Name: 'ID', IsPrimaryKey: true }, nameField],
      GetUserPermisions: () => ({ CanRead: true, CanUpdate: true }),
    };

    let currentUser: UserInfo | undefined = undefined;
    const provider = {
      get CurrentUser() {
        return currentUser;
      },
      Entities: [companyStub, otherStub],
      EntityByName: (name: string) =>
        name === 'MJ: Companies' ? companyStub : name === 'MJ: Invoices' ? otherStub : undefined,
      RouteOperation: vi.fn(async (opName: string) => {
        if (opName === 'Inbox.ResolveEntityHovercard') {
          return {
            Success: true,
            Output: {
              Allowed: true,
              EntityName: 'MJ: Invoices', // disagrees with link.EntityID (companyId)!
              RecordID: recordId,
              DisplayName: 'Mismatched Invoice',
              FieldsJSON: JSON.stringify({ Name: 'Secret Invoice' }),
              Reason: null,
            },
          } as RemoteOpResult<Record<string, unknown>>;
        }
        return { Success: true, Output: {} } as RemoteOpResult<Record<string, unknown>>;
      }),
      RunView: vi.fn(async () => ({ Success: true, Results: [{ ID: recordId, Name: 'Renamed Co' }] })),
      GetEntityObject: getEntitySpy,
    } as unknown as IMetadataProvider;

    const adapter = new InboxRemoteDataAdapter(provider);
    const link = {
      ID: 'lnk-1',
      ThreadID: 'thr-1',
      EntityID: companyId,
      EntityName: 'MJ: Companies',
      RecordID: recordId,
      DisplayName: 'Fromagerie',
      MatchedText: 'Fromagerie',
      State: 'Confirmed' as const,
    };
    const summary = {
      EntityName: 'MJ: Companies',
      EntityDisplayName: 'Companies',
      EntityIcon: 'fa-solid fa-building',
      RecordID: recordId,
      Title: 'Fromagerie',
      StatusValue: null,
      Fields: [],
      CanEditRecord: true,
      NameFieldName: 'Name',
      NameFieldEditable: true,
    };

    // F-3: Server EntityName disagreeing with link.EntityID fails closed
    const mismatchResolve = await adapter.ResolveHovercard(link);
    expect(mismatchResolve.Allowed).toBe(false);
    expect(mismatchResolve.Reason).toContain('mismatch');

    // F-2: Missing CurrentUser fails closed and NEVER calls GetEntityObject/Save
    const noUserRes = await adapter.SaveRecordPreview({
      Link: link,
      Summary: summary,
      UpdatedFields: { Name: 'Should Fail' },
    });
    expect(noUserRes.Success).toBe(false);
    expect(getEntitySpy).not.toHaveBeenCalled();

    currentUser = { ID: 'u-1', Email: 'demo@example.org' } as UserInfo;

    // F-2: Unknown field fails closed before calling GetEntityObject/Save
    const unknownFieldRes = await adapter.SaveRecordPreview({
      Link: link,
      Summary: summary,
      UpdatedFields: { NonExistentField: 'Injected' },
    });
    expect(unknownFieldRes.Success).toBe(false);
    expect(unknownFieldRes.ErrorMessage).toContain('Unknown field');
    expect(getEntitySpy).not.toHaveBeenCalled();

    // F-2: Read-only field fails closed before calling GetEntityObject/Save
    const readOnlyRes = await adapter.SaveRecordPreview({
      Link: link,
      Summary: summary,
      UpdatedFields: { CreatedCode: 'HACK' },
    });
    expect(readOnlyRes.Success).toBe(false);
    expect(readOnlyRes.ErrorMessage).toContain('not quick-editable');
    expect(getEntitySpy).not.toHaveBeenCalled();

    // F-3: Summary targeting a different RecordID fails closed
    const badSummaryRes = await adapter.SaveRecordPreview({
      Link: link,
      Summary: { ...summary, RecordID: 'REC-42' },
      UpdatedFields: { Name: 'Wrong Record' },
    });
    expect(badSummaryRes.Success).toBe(false);
    expect(badSummaryRes.ErrorMessage).toContain('does not match');
    expect(getEntitySpy).not.toHaveBeenCalled();

    // F-8: updateEntityLinkDisplayName uses exact comparison for non-UUID RecordIDs ('rec-42' != 'REC-42')
    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      inputs: { Provider: provider },
    });
    try {
      const comp = fixture.componentInstance;
      comp.WorkspaceData = {
        ...comp.WorkspaceData,
        Threads: [
          {
            ID: 'thr-case',
            AccountID: 'acct-1',
            ChannelTypeID: 'ch-1',
            ChannelDisplayName: 'Mail',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            Subject: 'Case Test',
            Snippet: '',
            SenderName: 'Alice',
            SenderAddress: 'alice@example.org',
            Participants: [],
            LastActivityAt: '2026-12-25T10:00:00.000Z',
            Status: 'Open',
            IsRead: true,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            MessageCount: 0,
            MessagesPerHour: 0,
            MentionsCurrentUser: false,
            Tags: [],
            PromotionState: 'None',
            Messages: [],
            EntityLinks: [
              { ...link, ID: 'lnk-lower', RecordID: 'rec-42', DisplayName: 'Lower Co' },
              { ...link, ID: 'lnk-upper', RecordID: 'REC-42', DisplayName: 'Upper Co' },
            ],
          },
        ],
      };
      const saveOk = await comp.WorkspaceCallbacks.OnSaveRecordPreview!({
        Link: link,
        Summary: summary,
        UpdatedFields: { Name: 'Renamed Co' },
      });
      expect(saveOk.Success).toBe(true);
      const linksAfter = comp.WorkspaceData.Threads[0]!.EntityLinks;
      expect(linksAfter.find((l) => l.ID === 'lnk-lower')?.DisplayName).toBe('Renamed Co');
      expect(linksAfter.find((l) => l.ID === 'lnk-upper')?.DisplayName).toBe('Upper Co');
    } finally {
      fixture.destroy();
    }
  });
});

describe('Connected Inbox layout preferences', () => {
  it('migrates legacy settings and restores all fields for the same UserInfoEngine principal', async () => {
    const provider = createMockProvider(async () => ({ Success: true, ResultCode: 'SUCCESS', Output: { Success: true } }));
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const key = 'Inbox/LayoutState';
    let stored = JSON.stringify({ navCollapsed: true, navWidth: 252, listWidth: 352, listCollapsed: false });
    const read = vi.spyOn(engine, 'GetSetting').mockImplementation(name => name === key ? stored : undefined);
    const save = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((name, value) => {
      if (name === key) stored = value;
    });
    const mount = () => RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent], inputs: { Provider: provider },
    });
    const next: InboxWorkspaceLayoutPrefs = {
      NavMode: 'slim', NavCollapsed: false, NavWidth: 226, ListCollapsed: true, ListWidth: 333,
      InspectorWidth: 351, InspectorCollapsed: true, Density: 'compact', ThreadViewMode: 'timeline',
      HtmlEmailCanvasMode: 'match-theme', RequireExternalConfirmation: false, UndoSendDelaySeconds: 0,
      AutoSyncIntervalSeconds: 90, SyncTagsToSourceDefault: true, WriteCorrelationIdToSourceDefault: true,
    };
    let unifiedStored: string | undefined;
    read.mockImplementation(name => {
      if (name === 'Inbox/UserSettings') return unifiedStored;
      if (name === key) return stored;
      return undefined;
    });
    save.mockImplementation((name, value) => {
      if (name === 'Inbox/UserSettings') unifiedStored = value;
      if (name === key) stored = value;
    });
    try {
      const first = mount();
      try {
        first.detectChanges();
        await flushMicrotasks();
        expect(read).toHaveBeenCalledWith('Inbox/UserSettings', provider.CurrentUser);
        expect(read).toHaveBeenCalledWith(key, provider.CurrentUser);
        expect(first.componentInstance.LayoutPrefs).toMatchObject({
          NavMode: 'hidden', NavWidth: 252, ListWidth: 352, ThreadViewMode: 'classic', InspectorCollapsed: false,
        });
        first.componentInstance.WorkspaceCallbacks.OnLayoutChange?.(next);
        expect(save).toHaveBeenCalledWith('Inbox/UserSettings', unifiedStored, provider.CurrentUser);
        const persisted = JSON.parse(unifiedStored!);
        expect(persisted).toMatchObject({
          Version: 1,
          Layout: {
            RailMode: 'slim',
            RailWidthPx: 226,
            ListWidthPx: 333,
            InspectorOpen: false,
            InspectorWidthPx: 351,
            ThreadViewStyle: 'timeline',
            Density: 'compact',
            EmailBackground: 'theme',
          },
          Sending: { ConfirmExternalSend: false, UndoSendDelaySeconds: 0 },
          Sync: { AutoSyncIntervalSeconds: 90, SyncTagsToSource: true, WriteCorrelationIdToSource: true },
        });
      } finally {
        first.destroy();
      }
      const second = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      second.componentRef.setInput('Provider', provider);
      try {
        second.detectChanges();
        await flushMicrotasks();
        expect(second.componentInstance.LayoutPrefs).toMatchObject({
          NavMode: 'slim', NavCollapsed: false, NavWidth: 226, ListWidth: 333,
          InspectorWidth: 351, InspectorCollapsed: true, Density: 'compact', ThreadViewMode: 'timeline',
          HtmlEmailCanvasMode: 'match-theme', RequireExternalConfirmation: false, UndoSendDelaySeconds: 0,
          AutoSyncIntervalSeconds: 90, SyncTagsToSourceDefault: true, WriteCorrelationIdToSourceDefault: true,
        });
        expect(save).toHaveBeenCalledTimes(1);
      } finally {
        second.destroy();
      }
    } finally {
      read.mockRestore();
      save.mockRestore();
    }
  });

  it('batches OnSyncAllAccounts with a single in-place refresh (no IsLoading flash, no success toast) and runs silent background auto-sync', async () => {
    vi.useFakeTimers();
    const syncCalls: string[] = [];
    let listThreadsCalls = 0;
    const provider = createMockProvider(async (opKey, input) => {
      if (opKey === 'Inbox.ListChannels') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ChannelTypesJSON: JSON.stringify([
              {
                ID: 'ch-outlook',
                Name: 'OutlookGraph',
                DisplayName: 'Outlook',
                DriverClass: 'OutlookGraph',
                Category: 'First Party',
                AuthMode: 'OAuthDelegated',
                CapabilitiesJSON: '{}',
                Icon: 'fa-solid fa-envelope',
                IsActive: true,
              },
            ]),
            AccountsJSON: JSON.stringify([
              {
                ID: 'acct-1',
                ChannelTypeID: 'ch-outlook',
                AccountScope: 'Personal',
                DisplayLabel: 'Work Outlook',
                AddressOrHandle: 'alex.morgan@northstar.example',
                HealthStatus: 'Healthy',
                IsActive: true,
              },
              {
                ID: 'acct-2',
                ChannelTypeID: 'ch-outlook',
                AccountScope: 'Personal',
                DisplayLabel: 'Second Account',
                AddressOrHandle: 'alex2@northstar.example',
                HealthStatus: 'Healthy',
                IsActive: true,
              },
            ]),
          },
        };
      }
      if (opKey === 'Inbox.ListThreads') {
        listThreadsCalls++;
        return { Success: true, ResultCode: 'SUCCESS', Output: { ThreadsJSON: '[]', ThreadSummariesJSON: '[]', TotalCount: 0 } };
      }
      if (opKey === 'Inbox.ListRules') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
      }
      if (opKey === 'Inbox.GetEffectiveGovernancePolicy') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
        };
      }
      if (opKey === 'Inbox.GetAgentSlotContributions') {
        return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
      }
      if (opKey === 'Inbox.SyncAccount') {
        syncCalls.push((input as { AccountID: string }).AccountID);
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Success: true, AccountID: (input as { AccountID: string }).AccountID, SyncedThreads: 2, SyncedMessages: 2 },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const notifications: Array<{ Message: string; Style: string }> = [];
    const sub = fixture.componentInstance.Notification.subscribe((e) => notifications.push(e));
    try {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      const listBeforeSync = listThreadsCalls;

      await fixture.componentInstance.SyncAllActiveAccounts({ Silent: false });
      expect(syncCalls).toEqual(['acct-1', 'acct-2']);
      expect(listThreadsCalls - listBeforeSync).toBe(1);
      expect(fixture.componentInstance.WorkspaceData.IsLoading).toBe(false);
      expect(notifications).toEqual([]);

      syncCalls.length = 0;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(syncCalls).toEqual(['acct-1', 'acct-2']);
      expect(notifications).toEqual([]);
    } finally {
      sub.unsubscribe();
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('wires SimulateTriagePlan, ApplyTriagePlan, RollbackTriagePlan, ExplainThreadTriage, ExecuteProviderAction and extracts triageProvenance in adapter & workspace', async () => {
    const calls: Array<{ Key: string; Input: Record<string, unknown> }> = [];
    const sampleProvenance = {
      MatchedRuleIDs: ['r-1'],
      MatchedRuleNames: ['VIP Rule'],
      Reasoning: 'Matched VIP domain and urgent SLA.',
      Confidence: 0.91,
      Disposition: 'Keep' as const,
      FollowUp: { DueAtIso: '2026-03-22T15:00:00.000Z', Owner: 'Me' as const, CommitmentText: 'Reply today' },
      DraftProposal: null,
      RecommendedActions: [
        { Kind: 'ProviderAction' as const, Key: 'outlook.setFlag', Label: 'Flag', RequiresConfirmation: false },
      ],
      SmartOverrideApplied: true,
      PromptRunID: 'run-smart-1',
      AppliedAt: '2026-03-20T10:00:00.000Z',
      ExecutedActions: [],
    };
    let planApplied = false;

    const provider = createMockProvider(async (opKey, input) => {
      calls.push({ Key: opKey, Input: (input ?? {}) as Record<string, unknown> });
      switch (opKey) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'OutlookGraph',
                  DisplayName: 'Microsoft Outlook',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuthDelegated',
                  CapabilitiesJSON: JSON.stringify({
                    Shape: 'Mail',
                    DeclaredActions: [
                      {
                        ActionKey: 'outlook.moveToFolder',
                        DisplayName: 'Move to Folder',
                        Description: 'Move message to folder',
                        SemanticAlias: 'MoveBucket',
                        RiskLevel: 'LocalMutation',
                        SupportsUndo: true,
                        Params: [],
                      },
                    ],
                  }),
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Alice',
                  AddressOrHandle: 'alice@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: 'thr-1',
                  AccountID: 'acct-1',
                  Subject: 'VIP Renewal',
                  Snippet: 'Need renewal quote',
                  LastMessageAt: '2026-03-20T10:00:00.000Z',
                  MessageCount: 1,
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  Status: 'Open',
                  TriagePriority: 'High',
                },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: 'thr-1',
                AccountID: 'acct-1',
                Subject: 'VIP Renewal',
                Snippet: 'Need renewal quote',
                LastMessageAt: '2026-03-20T10:00:00.000Z',
                MessageCount: 1,
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                Status: 'Open',
                TriagePriority: 'High',
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'msg-1',
                  ThreadID: 'thr-1',
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: 'CEO',
                  SenderAddress: 'ceo@partner.com',
                  RecipientsJSON: '[]',
                  Subject: 'VIP Renewal',
                  BodyPlainText: 'Please reply today.',
                  ReceivedAt: '2026-03-20T10:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                  MetadataJSON: JSON.stringify({ triageProvenance: sampleProvenance }),
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        case 'Inbox.ListRules':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              RulesJSON: JSON.stringify(
                planApplied
                  ? [
                      {
                        ID: 'rule-new',
                        Name: 'Compiled VIP Rule',
                        Scope: 'User',
                        Priority: 10,
                        ConditionsJSON: '{"SenderDomain":"partner.com"}',
                        ActionsJSON: '{"Priority":"High"}',
                        IsActive: true,
                      },
                    ]
                  : [],
              ),
            },
          };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        case 'Inbox.SimulateTriagePlan':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              EvaluatedThreadCount: 1,
              ChangedThreadCount: 1,
              ThreadsJSON: JSON.stringify([
                {
                  ThreadID: 'thr-1',
                  Subject: 'VIP Renewal',
                  Sender: 'ceo@partner.com',
                  Changed: true,
                  Before: { CategoryName: null, Priority: 'Normal', Tags: [], Status: 'Open', NeedsReply: false, Collapsed: false },
                  After: { CategoryName: 'VIP', Priority: 'High', Tags: ['VIP'], Status: 'Open', NeedsReply: true, Collapsed: false },
                  MatchedRuleNames: ['Compiled VIP Rule'],
                  ProposedActions: ['Priority(High)'],
                  WouldSkipAI: true,
                },
              ]),
              WarningsJSON: '[]',
            },
          };
        case 'Inbox.ApplyTriagePlan':
          planApplied = true;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              PlanRevisionID: 'rev-100',
              CreatedRuleIDsJSON: '["rule-new"]',
              UpdatedRuleIDsJSON: '[]',
              UpdatedSteering: true,
            },
          };
        case 'Inbox.RollbackTriagePlan':
          planApplied = false;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              RolledBackRevisionID: 'rev-100',
              RestoredRuleIDsJSON: '[]',
              DeactivatedRuleIDsJSON: '["rule-new"]',
              RestoredSteering: true,
            },
          };
        case 'Inbox.ExplainThreadTriage':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              Found: true,
              ThreadID: 'thr-1',
              ProvenanceJSON: JSON.stringify(sampleProvenance),
              LockedByTierJSON: '{"AllowAutoDisposition":"Organization"}',
              AvailableProviderActionsJSON: '[]',
            },
          };
        case 'Inbox.ExecuteProviderAction':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: 'thr-1',
              ActionKey: 'outlook.setFlag',
              PropagatedToSource: true,
              UndoTokenJSON: '{"previousFlag":"notFlagged"}',
            },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    // 1. Adapter direct tests
    const adapter = new InboxRemoteDataAdapter(provider);
    const loaded = await adapter.LoadWorkspaceData();
    expect(loaded.ChannelTypes[0]?.DeclaredActions?.[0]?.ActionKey).toBe('outlook.moveToFolder');

    const hydrated = await adapter.HydrateThread(loaded.Threads[0]!, loaded.Accounts, ['acme.internal']);
    expect(hydrated.TriageProvenance?.Reasoning).toBe('Matched VIP domain and urgent SLA.');
    expect(hydrated.TriageProvenance?.SmartOverrideApplied).toBe(true);

    const sim = await adapter.SimulateTriagePlan({ SampleSize: 10, ProposedSteeringText: 'Flag VIPs' });
    expect(sim.Success).toBe(true);
    expect(sim.ChangedThreadCount).toBe(1);

    const exp = await adapter.ExplainThreadTriage('thr-1');
    expect(exp.Success).toBe(true);
    expect(exp.LockedByTier.AllowAutoDisposition).toBe('Organization');

    const act = await adapter.ExecuteProviderAction({
      ThreadID: 'thr-1',
      ActionKey: 'outlook.setFlag',
      Params: { flagStatus: 'flagged' },
    });
    expect(act.Success).toBe(true);
    expect(act.UndoToken).toEqual({ previousFlag: 'notFlagged' });

    // 2. Connected workspace component wiring for Apply & Rollback updates rules & LastPlanRevisionID
    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      const applyRes = await fixture.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan!({
        ProposedSteeringText: 'Prioritize VIP renewals',
      });
      expect(applyRes.Success).toBe(true);
      expect(fixture.componentInstance.WorkspaceData.LastPlanRevisionID).toBe('rev-100');
      expect(fixture.componentInstance.WorkspaceData.Rules).toHaveLength(1);
      expect(fixture.componentInstance.WorkspaceData.TriageSteering).toBe('Prioritize VIP renewals');

      const rbRes = await fixture.componentInstance.WorkspaceCallbacks.OnRollbackTriagePlan!('rev-100');
      expect(rbRes.Success).toBe(true);
      expect(fixture.componentInstance.WorkspaceData.Rules).toHaveLength(0);
      expect(calls.some((c) => c.Key === 'Inbox.RollbackTriagePlan')).toBe(true);
    } finally {
      fixture.destroy();
    }
  });

  it('Overnight Track A1: opens inline Attachment Preview Modal via Inbox.GetAttachmentContent and clears hidden activeChannelID before reloading threads', async () => {
    const listThreadInputs: Array<Record<string, unknown>> = [];
    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-outlook',
                  Name: 'Outlook',
                  DisplayName: 'Outlook',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: '{"Shape":"Mail","SupportsAttachments":true}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
                {
                  ID: 'ch-icf',
                  Name: 'LocalJsonMultiSource',
                  DisplayName: 'ICF Demo',
                  DriverClass: 'LocalJsonMultiSource',
                  Category: 'Custom',
                  AuthMode: 'None',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-outlook',
                  ChannelTypeID: 'ch-outlook',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'alex.morgan@northstar.example',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
                {
                  ID: 'acct-icf',
                  ChannelTypeID: 'ch-icf',
                  AccountScope: 'Personal',
                  DisplayLabel: 'ICF Demo',
                  AddressOrHandle: 'demo@icf.org',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          listThreadInputs.push((input ?? {}) as Record<string, unknown>);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              TotalCount: 1,
              ThreadsJSON: JSON.stringify([
                {
                  ID: 'thr-att',
                  AccountID: 'acct-outlook',
                  Subject: 'Q1 Budget Attachment',
                  Snippet: 'See attached notes',
                  LastMessageAt: '2026-12-26T10:00:00.000Z',
                  MessageCount: 1,
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: false,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: 'thr-att',
                  SenderName: 'Claire Beaumont',
                  SenderAddress: 'claire@partner.org',
                  Participants: [],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                },
              ]),
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: 'thr-att',
                AccountID: 'acct-outlook',
                Subject: 'Q1 Budget Attachment',
                Snippet: 'See attached notes',
                LastMessageAt: '2026-12-26T10:00:00.000Z',
                MessageCount: 1,
                IsRead: false,
                IsStarred: false,
                NeedsReply: false,
                IsExternalAudience: false,
                PromotionState: 'None',
                Status: 'Open',
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'msg-att-1',
                  ThreadID: 'thr-att',
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: 'Claire Beaumont',
                  SenderAddress: 'claire@partner.org',
                  RecipientsJSON: '[]',
                  Subject: 'Q1 Budget Attachment',
                  BodyPlainText: 'Please review the attached JSON.',
                  BodyHTML: null,
                  AttachmentsJSON: JSON.stringify([
                    {
                      ID: 'att-json-1',
                      FileName: 'budget.json',
                      ContentType: 'application/json',
                      SizeBytes: 24,
                    },
                  ]),
                  MetadataJSON: null,
                  ReceivedAt: '2026-12-26T10:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
            },
          };
        case 'Inbox.GetAttachmentContent':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              Name: 'budget.json',
              ContentType: 'application/json',
              Base64Content: btoa('{"quarter":"Q1","approved":true}'),
              SizeBytes: 32,
            },
          };
        case 'Inbox.UpdateAccountSyncPolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              AccountID: String((input as { AccountID?: string })?.AccountID ?? 'acct-icf'),
              IsActive: Boolean((input as { IsActive?: boolean })?.IsActive),
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      // 1. Clicking attachment chip fetches via Inbox.GetAttachmentContent & opens slide-in side-by-side Attachment Preview Pane
      const chip = el.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-att-json-1"]')!;
      expect(chip).not.toBeNull();
      chip.click();
      await flushMicrotasks();
      fixture.detectChanges();

      const previewPane = el.querySelector<HTMLElement>('[data-testid="inbox-attachment-preview-pane"]')!;
      expect(previewPane).not.toBeNull();
      expect(previewPane.dataset['open']).toBe('true');
      expect(previewPane.querySelector('[data-testid="inbox-att-preview-text"]')?.textContent).toContain('"quarter": "Q1"');

      // Escape closes preview pane cleanly
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(previewPane.dataset['open']).toBe('false');

      // 2. Filtering to ICF Demo then hiding acct-icf clears activeChannelID BEFORE calling Inbox.ListThreads
      fixture.componentInstance.ApplyNavigationState({ ChannelTypeID: 'ch-icf' });
      await flushMicrotasks();
      listThreadInputs.length = 0;

      const updateRes = await fixture.componentInstance.WorkspaceCallbacks.OnUpdateAccountSyncPolicy!({
        AccountID: 'acct-icf',
        IsActive: false,
      });
      expect(updateRes.Success).toBe(true);
      expect(listThreadInputs.length).toBeGreaterThanOrEqual(1);
      expect(listThreadInputs[listThreadInputs.length - 1]?.['ChannelTypeID']).toBeUndefined();
    } finally {
      fixture.destroy();
    }
  });

  it('hydrates latest Teams chatParticipants from newest synced message and sends empty RecipientsJSON with verified ExpectedAudienceHash on Teams reply', async () => {
    const chTeamsId = '44000000-0000-4000-8000-000000000001';
    const acctTeamsId = '54000000-0000-4000-8000-000000000001';
    const thrTeamsId = '74000000-0000-4000-8000-000000000001';
    const replyCalls: Array<Record<string, unknown>> = [];

    const provider = createMockProvider(async (key, input) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: chTeamsId,
                  Name: 'TeamsDelegatedChat',
                  DisplayName: 'Microsoft Teams Chat',
                  DriverClass: 'TeamsDelegatedChat',
                  Category: 'Chat',
                  AuthMode: 'OAuthDelegated',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Conversation', SupportsReactions: true }),
                  Icon: 'fa-brands fa-microsoft',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: acctTeamsId,
                  ChannelTypeID: chTeamsId,
                  ChannelType: 'TeamsDelegatedChat',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Alex — Teams',
                  AddressOrHandle: 'alex@northstar.example',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: thrTeamsId,
                  AccountID: acctTeamsId,
                  ProviderThreadID: 'teams-19:group@thread.v2',
                  Subject: 'Partner Sync',
                  Snippet: 'Welcome Vendor Guest!',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: true,
                  PromotionState: 'None',
                  MessageCount: 2,
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: thrTeamsId,
                  SenderName: 'Sam Patel',
                  SenderAddress: 'sam@northstar.example',
                  Participants: [],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  SourceChannelKind: 'Teams',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: thrTeamsId,
                AccountID: acctTeamsId,
                ProviderThreadID: 'teams-19:group@thread.v2',
                Subject: 'Partner Sync',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: true,
                PromotionState: 'None',
                MessageCount: 2,
              }),
              // Oldest message only had internal Sam; newest synced message includes newly joined external guest!
              MessagesJSON: JSON.stringify([
                {
                  ID: 'msg-old',
                  ThreadID: thrTeamsId,
                  MessageKind: 'Original',
                  Direction: 'Inbound',
                  SourceChannelKind: 'Teams',
                  SenderName: 'Sam Patel',
                  SenderAddress: 'sam@northstar.example',
                  RecipientsJSON: '[]',
                  Subject: 'Partner Sync',
                  BodyPlainText: 'Initial internal kick-off.',
                  ReceivedAt: '2026-12-28T15:00:00Z',
                  OutboxState: 'None',
                  MetadataJSON: JSON.stringify({
                    chatParticipants: [
                      { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
                      { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
                    ],
                  }),
                },
                {
                  ID: 'msg-new',
                  ThreadID: thrTeamsId,
                  MessageKind: 'Reply',
                  Direction: 'Inbound',
                  SourceChannelKind: 'Teams',
                  SenderName: 'Sam Patel',
                  SenderAddress: 'sam@northstar.example',
                  RecipientsJSON: '[]',
                  Subject: 'Partner Sync',
                  BodyPlainText: 'Welcome Vendor Guest!',
                  ReceivedAt: '2026-12-28T16:00:00Z',
                  OutboxState: 'None',
                  MetadataJSON: JSON.stringify({
                    chatParticipants: [
                      { Name: 'Alex Morgan', Address: 'alex@northstar.example', IsSelf: true, IsExternal: false },
                      { Name: 'Sam Patel', Address: 'sam@northstar.example', IsSelf: false, IsExternal: false },
                      { Name: 'Vendor Guest', Address: 'guest@partner.io', IsSelf: false, IsExternal: true },
                    ],
                  }),
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'hmac-teams-latest-roster',
            },
          };
        case 'Inbox.ReplyToThread':
          replyCalls.push(input as Record<string, unknown>);
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: thrTeamsId,
              MessageID: 'msg-teams-sent-99',
              OutboxState: 'Sent',
              AudienceHash: 'hmac-teams-latest-roster',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({
                InternalDomains: ['northstar.example'],
                RequireExternalSendConfirm: true,
                UndoWindowSeconds: 0,
              }),
              LockedByTierJSON: '{}',
              AppliedPolicyIDsJSON: '[]',
            },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const adapter = new InboxRemoteDataAdapter(provider);
    const workspaceData = await adapter.LoadWorkspaceData();
    const hydrated = await adapter.HydrateThread(
      workspaceData.Threads[0]!,
      workspaceData.Accounts,
      ['northstar.example'],
    );

    // Must extract chatParticipants from the NEWEST message (including Vendor Guest), NOT the oldest message!
    expect(hydrated.Participants.map((p) => p.Address)).toContain('guest@partner.io');
    expect(hydrated.AudienceHash).toBe('hmac-teams-latest-roster');

    const draft = CreateThreadReplyDraft(hydrated, 'reply', 'alex@northstar.example', 'alex@northstar.example');
    const unackedVal = ValidateComposerDraft({ ...draft, BodyPlainText: 'Hi everyone!' }, workspaceData.Governance);
    expect(unackedVal.HasExternalRecipients).toBe(true);
    expect(unackedVal.RequiresExternalAck).toBe(true);
    expect(unackedVal.CanSend).toBe(false);

    const ackedDraft = { ...draft, BodyPlainText: 'Hi everyone!', ExternalAcknowledged: true };
    const ackedVal = ValidateComposerDraft(ackedDraft, workspaceData.Governance);
    expect(ackedVal.CanSend).toBe(true);

    const sendRes = await adapter.ReplyToThread(BuildReplySubmission(ackedDraft, ackedVal));
    expect(sendRes.Success).toBe(true);
    expect(replyCalls).toHaveLength(1);
    expect(replyCalls[0]).toMatchObject({
      ThreadID: thrTeamsId,
      MessageKind: 'Reply',
      RecipientsJSON: '[]',
      ExpectedAudienceHash: 'hmac-teams-latest-roster',
      ExternalAcknowledged: true,
    });

    // M14: Re-hydrating when server intentionally returns no AudienceHash (source unavailable) MUST clear stale hash!
    const providerNoHash = createMockProvider(async (key) => {
      if (key === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: thrTeamsId,
              AccountID: acctTeamsId,
              ProviderThreadID: 'teams-19:group@thread.v2',
              Subject: 'Partner Sync',
              Status: 'Open',
              IsRead: false,
              IsStarred: false,
              NeedsReply: true,
              IsExternalAudience: true,
              PromotionState: 'None',
              MessageCount: 2,
            }),
            MessagesJSON: '[]',
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });
    const rehydratedNoHash = await new InboxRemoteDataAdapter(providerNoHash).HydrateThread(
      hydrated,
      workspaceData.Accounts,
      ['northstar.example'],
    );
    expect(rehydratedNoHash.AudienceHash).toBeNull();

    // R2-M9 + R3-M6: Unsent Queued/Failed messages MUST NOT pollute derived thread.Participants EVEN when fallback summary has stale participants!
    const thrQueuedId = '99000000-0000-4000-8000-000000000098';
    const sendDraftOps: Array<Record<string, unknown>> = [];
    const providerQueuedOnly = createMockProvider(async (key, input) => {
      if (key === 'Inbox.SendDraft') {
        sendDraftOps.push({ ...input });
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Success: true, MessageID: 'draft-chat-m2', OutboxState: 'Sent' },
        };
      }
      if (key === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: thrQueuedId,
              AccountID: acctTeamsId,
              ProviderThreadID: 'email-queued-only',
              Subject: 'Queued Outbound Thread',
              Status: 'Open',
              IsRead: true,
              IsStarred: false,
              NeedsReply: false,
              IsExternalAudience: true,
              PromotionState: 'None',
              MessageCount: 1,
            }),
            MessagesJSON: JSON.stringify([
              {
                ID: '99100000-0000-4000-8000-000000000098',
                ThreadID: thrQueuedId,
                AccountID: acctTeamsId,
                Direction: 'Outbound',
                MessageKind: 'Original',
                SourceChannelKind: 'Email',
                SenderName: 'Alex Morgan',
                SenderAddress: 'alex@northstar.example',
                // R3-M8: Address-only recipient (no Name property) must normalize safely without crashing!
                RecipientsJSON: JSON.stringify([
                  { Address: 'queued@outside.io', Role: 'To', IsExternal: true },
                ]),
                Subject: 'Queued Outbound Thread',
                BodyPlainText: 'Still in undo outbox',
                ReceivedAt: '2026-12-28T16:10:00Z',
                IsDraft: false,
                OutboxState: 'Queued Undo',
                IsExternalAudience: true,
              },
            ]),
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });
    const queuedAdapter = new InboxRemoteDataAdapter(providerQueuedOnly);
    const hydratedQueued = await queuedAdapter.HydrateThread(
      {
        ...hydrated,
        ID: thrQueuedId,
        ChannelShape: 'Mail',
        ChannelDriverClass: 'OutlookGraph',
        SourceChannelKind: 'Email',
        // Stale fallback summary participants MUST NOT leak when all hydrated messages are unsent (R3-M6)!
        Participants: [{ Name: 'Stale Summary', Address: 'queued@outside.io', Role: 'To', IsExternal: true }],
      },
      workspaceData.Accounts,
      ['northstar.example'],
    );
    expect(hydratedQueued.Participants).toHaveLength(0);
    expect(hydratedQueued.Messages[0]?.Recipients[0]?.Name).toBe('queued@outside.io');

    // R3-M2 + R4-M2: Chat SendDraft (`IsChatReply: true`) with empty Recipients omits RecipientsJSON
    // so server preserves explicit MJ Collaboration additions, while Email SendDraft with empty
    // Recipients sends `RecipientsJSON: "[]"` so server rejects it loudly!
    await queuedAdapter.SendDraft({
      MessageID: 'draft-chat-m2',
      AccountID: acctTeamsId,
      ThreadID: thrTeamsId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Launch Room',
      BodyPlainText: 'Sending saved collaboration draft',
      Attachments: [],
      ExpectedAudienceHash: 'hmac-collab-1',
      ExternalAcknowledged: false,
      IsChatReply: true,
    });
    await queuedAdapter.SendDraft({
      MessageID: 'draft-email-m2',
      AccountID: acctTeamsId,
      ThreadID: thrQueuedId,
      MessageKind: 'Reply',
      Recipients: [],
      Subject: 'Email Draft',
      BodyPlainText: 'Empty email recipients',
      Attachments: [],
      ExpectedAudienceHash: null,
      ExternalAcknowledged: false,
      IsChatReply: false,
    });
    expect(sendDraftOps).toHaveLength(2);
    expect(Object.prototype.hasOwnProperty.call(sendDraftOps[0], 'RecipientsJSON')).toBe(false);
    expect(sendDraftOps[1]?.RecipientsJSON).toBe('[]');

    // R4-H7 + R4-H11 + R4-H12 + R4-M10 + R4-L2:
    // 1) PreviewAudience forwards DraftMessageID and fails closed when server returns empty/malformed RecipientsJSON
    // 2) HydrateThread maps AudienceRecipientsJSON, skips BCC and draft chatParticipants, returns [] on 0 messages, and tolerates [null]
    const previewInputs: Array<Record<string, unknown>> = [];
    const providerR4 = createMockProvider(async (opKey, input) => {
      if (opKey === 'Inbox.PreviewAudience') {
        previewInputs.push(input);
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            RecipientsJSON: '[]',
            HasExternalRecipient: false,
            AudienceHash: 'hmac-should-not-install',
          },
        };
      }
      if (opKey === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: thrTeamsId,
              AccountID: acctTeamsId,
              ProviderThreadID: 'teams-19:r4-test@thread.v2',
              Subject: 'R4 Adapter Check',
              Status: 'Open',
              IsRead: true,
              IsStarred: false,
              NeedsReply: false,
              IsExternalAudience: true,
              MessageCount: 0,
            }),
            MessagesJSON: JSON.stringify([null]),
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
            AudienceHash: 'hmac-r4-auth',
            AudienceRecipientsJSON: JSON.stringify([
              { Name: 'Verified Peer', Address: 'peer@outside.io', Role: 'To', IsExternal: true },
            ]),
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });
    const adapterR4 = new InboxRemoteDataAdapter(providerR4);
    const badPreview = await adapterR4.PreviewAudience({
      AccountID: acctTeamsId,
      ThreadID: thrTeamsId,
      DraftMessageID: 'draft-r4-preview-1',
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(previewInputs[0]?.DraftMessageID).toBe('draft-r4-preview-1');
    expect(badPreview.Success).toBe(false);
    expect(badPreview.AudienceHash).toBeNull();
    expect(badPreview.Recipients).toEqual([]);

    const hydratedR4 = await adapterR4.HydrateThread(
      {
        ...hydrated,
        ID: thrTeamsId,
        Participants: [{ Name: 'Stale', Address: 'stale@outside.io', Role: 'To', IsExternal: true }],
      },
      workspaceData.Accounts,
      ['northstar.example'],
    );
    expect(hydratedR4.Participants).toEqual([]);
    expect(hydratedR4.AudienceHash).toBe('hmac-r4-auth');
    expect(hydratedR4.AudienceRecipients?.map((r) => r.Address)).toEqual(['peer@outside.io']);

    // R5-H12 + R5-M5:
    // 1) PreviewAudience rejects Role: 'From' and string IsExternal: "false"
    // 2) HydrateThread error clears BOTH AudienceHash AND AudienceRecipients
    // 3) Malformed/empty AudienceRecipientsJSON clears BOTH AudienceHash AND AudienceRecipients
    let r5OpCall = 0;
    const providerR5 = createMockProvider(async (opKey) => {
      if (opKey === 'Inbox.PreviewAudience') {
        r5OpCall++;
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            RecipientsJSON:
              r5OpCall === 1
                ? JSON.stringify([{ Name: 'FromOnly', Address: 'from@outside.io', Role: 'From', IsExternal: true }])
                : JSON.stringify([{ Name: 'StrBool', Address: 'peer@outside.io', Role: 'To', IsExternal: 'false' }]),
            HasExternalRecipient: true,
            AudienceHash: 'hmac-bad-r5',
          },
        };
      }
      if (opKey === 'Inbox.GetThread') {
        r5OpCall++;
        if (r5OpCall === 3) {
          return { Success: false, ResultCode: 'ERROR', ErrorMessage: 'Access denied' };
        }
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: thrTeamsId,
              AccountID: acctTeamsId,
              ProviderThreadID: 'teams-19:r5-malformed@thread.v2',
              Subject: 'Malformed Roster',
              Status: 'Open',
              IsRead: true,
              IsStarred: false,
              NeedsReply: false,
              IsExternalAudience: true,
              MessageCount: 0,
            }),
            MessagesJSON: '[]',
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
            AudienceHash: 'hmac-orphaned-should-clear',
            AudienceRecipientsJSON: '{bad-json',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
    });
    const adapterR5 = new InboxRemoteDataAdapter(providerR5);
    const fromRolePreview = await adapterR5.PreviewAudience({
      AccountID: acctTeamsId,
      ThreadID: thrTeamsId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(fromRolePreview.Success).toBe(false);
    expect(fromRolePreview.AudienceHash).toBeNull();

    const strBoolPreview = await adapterR5.PreviewAudience({
      AccountID: acctTeamsId,
      ThreadID: thrTeamsId,
      MessageKind: 'Reply',
      Recipients: [],
    });
    expect(strBoolPreview.Success).toBe(false);
    expect(strBoolPreview.AudienceHash).toBeNull();

    const failedHydrate = await adapterR5.HydrateThread(hydratedR4, workspaceData.Accounts, ['northstar.example']);
    expect(failedHydrate.AudienceHash).toBeNull();
    expect(failedHydrate.AudienceRecipients).toBeNull();

    const malformedRosterHydrate = await adapterR5.HydrateThread(hydratedR4, workspaceData.Accounts, ['northstar.example']);
    expect(malformedRosterHydrate.AudienceHash).toBeNull();
    expect(malformedRosterHydrate.AudienceRecipients).toBeNull();
  });

  it('Teams attachments & outbound reply preview (L3A round-trip): renders SharePoint PDF attachment card, strips <attachment> tags, rejects javascript: URLs, and prefixes "You: " on outbound Teams reply', async () => {
    const provider = createMockProvider(async (opKey) => {
      switch (opKey) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-teams',
                  Name: 'TeamsDelegatedChat',
                  DisplayName: 'Microsoft Teams',
                  DriverClass: 'TeamsDelegatedChat',
                  Category: 'First Party',
                  AuthMode: 'OAuth2',
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Conversation', SupportsAttachments: true }),
                  Icon: 'fa-solid fa-comments',
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-teams',
                  ChannelTypeID: 'ch-teams',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Claire — Teams',
                  AddressOrHandle: 'claire@cheese-federation.org',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: 'thr-teams-dm-1',
                  AccountID: 'acct-teams',
                  Subject: 'Marcus Chen',
                  Snippet: "Let's run both in parallel",
                  LastMessageAt: '2026-12-28T15:25:00.000Z',
                  MessageCount: 2,
                  IsRead: true,
                  UnreadCount: 0,
                  IsStarred: false,
                  NeedsReply: false,
                  IsExternalAudience: false,
                  PromotionState: 'None',
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: 'thr-teams-dm-1',
                  SenderName: 'Marcus Chen',
                  SenderAddress: 'marcus@cheese-federation.org',
                  LastMessageDirection: 'Outbound',
                  LastMessageSenderName: 'Claire Dubois',
                  LastMessageSenderAddress: 'claire@cheese-federation.org',
                  Participants: [
                    { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', IsExternal: false },
                    { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false },
                  ],
                  HasSentMessage: true,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                  ChannelTypeID: 'ch-teams',
                  ChannelDisplayName: 'Microsoft Teams',
                  ChannelDriverClass: 'TeamsDelegatedChat',
                  ChannelShape: 'Conversation',
                  SourceChannelKind: 'Teams',
                },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: 'thr-teams-dm-1',
                AccountID: 'acct-teams',
                Subject: 'Marcus Chen',
                Snippet: "Let's run both in parallel",
                LastMessageAt: '2026-12-28T15:25:00.000Z',
                MessageCount: 2,
                IsRead: true,
                UnreadCount: 0,
                IsStarred: false,
                NeedsReply: false,
                IsExternalAudience: false,
                PromotionState: 'None',
                Status: 'Open',
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: 'msg-teams-1',
                  ThreadID: 'thr-teams-dm-1',
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SourceChannelKind: 'Teams',
                  SenderName: 'Marcus Chen',
                  SenderAddress: 'marcus@cheese-federation.org',
                  RecipientsJSON: JSON.stringify([
                    { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsExternal: false },
                  ]),
                  Subject: 'Marcus Chen',
                  BodyPlainText: 'Floorplan attached.',
                  BodyHTML: '<div><attachment id="att-sp-pdf"></attachment><p>Floorplan attached.</p></div>',
                  AttachmentsJSON: JSON.stringify([
                    {
                      ID: 'att-sp-pdf',
                      FileName: 'icf-pavilion-floorplan.pdf',
                      ContentType: 'reference',
                      SizeBytes: 0,
                      IsInline: false,
                      ExternalUrl: 'https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf',
                      AttachmentKind: 'Reference',
                      SourceLabel: 'SharePoint',
                    },
                    {
                      ID: 'att-js-bad',
                      FileName: 'bad-link.pdf',
                      ContentType: 'reference',
                      SizeBytes: 0,
                      IsInline: false,
                      ExternalUrl: 'javascript:alert(1)',
                      AttachmentKind: 'Reference',
                    },
                  ]),
                  ReceivedAt: '2026-12-28T15:10:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                },
                {
                  ID: 'msg-teams-2',
                  ThreadID: 'thr-teams-dm-1',
                  Direction: 'Outbound',
                  MessageKind: 'Reply',
                  SourceChannelKind: 'Teams',
                  SenderName: 'Claire Dubois',
                  SenderAddress: 'claire@cheese-federation.org',
                  RecipientsJSON: JSON.stringify([
                    { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', IsExternal: false },
                  ]),
                  Subject: 'Marcus Chen',
                  BodyPlainText: "Let's run both in parallel",
                  SentAt: '2026-12-28T15:25:00.000Z',
                  ReceivedAt: '2026-12-28T15:25:00.000Z',
                  IsDraft: false,
                  OutboxState: 'Sent',
                },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'aud-teams-1',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;

      // 1. Middle-rail row shows Marcus Chen (no unread dot) + "You: Let's run both in parallel"
      const row = el.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-teams-dm-1"]')!;
      expect(row).not.toBeNull();
      expect(row.querySelector('.mj-inbox-thread-sender')?.textContent).toBe('Marcus Chen');
      expect(row.querySelector('.mj-inbox-unread-dot')).toBeNull();
      expect(row.querySelector('[data-testid="inbox-thread-snippet-speaker"]')?.textContent).toBe('You: ');
      expect(row.querySelector('.mj-inbox-thread-snippet')?.textContent).toBe("You: Let's run both in parallel");

      // 2. Inline message attachment card renders the SharePoint PDF as a rich Teams-style doc card button
      //    AND compact header 📎 popover lists it too; clicking opens the slide-in side-by-side preview pane!
      const headerAttBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-header-attachments-btn"]')!;
      expect(headerAttBtn).not.toBeNull();
      const pdfCard = el.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-att-sp-pdf"]')!;
      expect(pdfCard).not.toBeNull();
      expect(pdfCard.tagName).toBe('BUTTON');
      expect(pdfCard.classList.contains('mj-inbox-att-doc-card')).toBe(true);
      expect(pdfCard.querySelector('[data-testid="inbox-attachment-badge-att-sp-pdf"]')?.textContent).toBe('PDF');
      expect(pdfCard.textContent).toContain('icf-pavilion-floorplan.pdf');
      expect(pdfCard.textContent).toContain('SharePoint');
      pdfCard.click();
      await flushMicrotasks();
      fixture.detectChanges();
      const previewOpenLink = el.querySelector<HTMLAnchorElement>('[data-testid="inbox-att-preview-open-external"]')!;
      expect(previewOpenLink).not.toBeNull();
      expect(previewOpenLink.href).toBe('https://icf.sharepoint.com/sites/events/icf-pavilion-floorplan.pdf');
      expect(previewOpenLink.target).toBe('_blank');
      expect(previewOpenLink.rel).toBe('noopener noreferrer');

      // 3. Malicious javascript: attachment is stripped by InboxRemoteDataAdapter (NEVER an <a> with javascript: href!)
      const badAtt = el.querySelector<HTMLElement>('[data-testid="inbox-msg-attachment-att-js-bad"]')!;
      expect(badAtt).not.toBeNull();
      expect(badAtt.tagName).toBe('BUTTON');
      expect(badAtt.getAttribute('href')).toBeNull();
    } finally {
      fixture.destroy();
    }
  });

  it('Wave 2 L2 wiring: forwards Variant=thumbnail, SyncLookbackDays, and ForceFullSync=true LoadOlderHistory over RemoteOperations', async () => {
    const ops: Array<{ Key: string; Input: Record<string, unknown> }> = [];
    const provider = createMockProvider(async (key, input) => {
      ops.push({ Key: key, Input: input });
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-outlook',
                  Name: 'OutlookGraph',
                  DisplayName: 'Outlook',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  IsActive: true,
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail', SupportsRichHtml: true, SupportsAttachments: true }),
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-icf-mail',
                  ChannelTypeID: 'ch-outlook',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Claire Outlook',
                  AddressOrHandle: 'claire@cheese-federation.org',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  SyncPolicyJSON: JSON.stringify({ includedFolders: ['Inbox'], syncLookbackDays: 30 }),
                  MaxSyncLookbackDays: 90,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ThreadsJSON: '[]', ThreadSummariesJSON: '[]', TotalCount: 0 },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '{}' } };
        case 'Inbox.GetAttachmentContent':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              Name: 'ICF-Deck.pptx',
              ContentType: 'image/png',
              Base64Content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
              SizeBytes: 68,
            },
          };
        case 'Inbox.UpdateAccountSyncPolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              AccountID: 'acct-icf-mail',
              SyncLookbackDays: 90,
              MaxSyncLookbackDays: 90,
            },
          };
        case 'Inbox.SyncAccount':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              AccountID: 'acct-icf-mail',
              SyncedThreads: 4,
              SyncedMessages: 9,
            },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();

      const acct = fixture.componentInstance.WorkspaceData.Accounts[0]!;
      expect(acct.SyncLookbackDays).toBe(30);
      expect(acct.MaxSyncLookbackDays).toBe(90);

      // 1. Thumbnail fetch sends Variant: 'thumbnail'
      const thumbRes = await fixture.componentInstance.WorkspaceCallbacks.OnGetAttachmentThumbnail!(
        'msg-1',
        'att-1',
      );
      expect(thumbRes.Success).toBe(true);
      expect(ops.find((o) => o.Key === 'Inbox.GetAttachmentContent')?.Input).toMatchObject({
        MessageID: 'msg-1',
        AttachmentID: 'att-1',
        Variant: 'thumbnail',
      });

      // 2. SyncLookbackDays update updates local WorkspaceData.Accounts with clamped server values
      const policyRes = await fixture.componentInstance.WorkspaceCallbacks.OnUpdateAccountSyncPolicy!({
        AccountID: 'acct-icf-mail',
        SyncLookbackDays: 365,
      });
      expect(policyRes.Success).toBe(true);
      expect(fixture.componentInstance.WorkspaceData.Accounts[0]?.SyncLookbackDays).toBe(90);
      expect(fixture.componentInstance.WorkspaceData.Accounts[0]?.MaxSyncLookbackDays).toBe(90);

      // 3. Load older history triggers Inbox.SyncAccount with ForceFullSync: true
      const olderRes = await fixture.componentInstance.WorkspaceCallbacks.OnLoadOlderHistory!('acct-icf-mail');
      expect(olderRes && 'Success' in olderRes ? olderRes.Success : false).toBe(true);
      expect(ops.find((o) => o.Key === 'Inbox.SyncAccount')?.Input).toEqual({
        AccountID: 'acct-icf-mail',
        ForceFullSync: true,
      });
    } finally {
      fixture.destroy();
    }
  });

  it('maps metadata-driven outbound attachment capabilities, routes Inbox.SearchRecipients with AccountID + cache, and escapes LIKE wildcards on fallback', async () => {
    const ops: Array<{ Key: string; Input: Record<string, unknown> }> = [];
    let failRemoteSearch = false;
    const provider = createMockProvider(async (key, input) => {
      ops.push({ Key: key, Input: { ...input } });
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-outlook-cap',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuth Delegated',
                  CapabilitiesJSON: JSON.stringify({
                    Shape: 'Mail',
                    SupportsRichHtml: true,
                    SupportsThreads: true,
                    SupportsAttachments: true,
                    SupportsOutboundAttachments: true,
                    MaxAttachmentSizeBytes: 3 * 1024 * 1024,
                    MaxAttachmentCount: 6,
                    ReadStateMode: 'Bidirectional',
                    CachePolicy: 'EncryptedBodyCache',
                    ExternalAudienceAware: true,
                  }),
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-icf-cap',
                  ChannelTypeID: 'ch-outlook-cap',
                  AccountScope: 'Personal',
                  DisplayLabel: 'ICF Mail',
                  AddressOrHandle: 'claire@icf.example',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.SearchRecipients':
          if (failRemoteSearch) {
            return { Success: false, ResultCode: 'UNAVAILABLE', ErrorMessage: 'Offline', Output: {} };
          }
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              CandidatesJSON: JSON.stringify([
                {
                  ID: 'rc-1',
                  Name: 'Henri Delacroix',
                  Address: 'henri.delacroix@icf.example',
                  Organization: 'ICF Board',
                  IsExternal: false,
                  Source: 'Recent',
                  Frequency: 11,
                },
              ]),
            },
          };
        case 'Inbox.ListThreads':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ThreadsJSON: '[]', ThreadSummariesJSON: '[]', TotalCount: 0 } };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();

      const ch = fixture.componentInstance.WorkspaceData.ChannelTypes[0]!;
      expect(ch.Capabilities.SupportsOutboundAttachments).toBe(true);
      expect(ch.Capabilities.MaxAttachmentSizeBytes).toBe(3 * 1024 * 1024);
      expect(ch.Capabilities.MaxAttachmentCount).toBe(6);

      // 1. Account-scoped Inbox.SearchRecipients invoked + cached on second identical call
      const first = await fixture.componentInstance.WorkspaceCallbacks.OnSearchRecipients!('henri', 'acct-icf-cap');
      expect(first).toHaveLength(1);
      expect(first[0]!.Source).toBe('Recent');
      expect(first[0]!.Frequency).toBe(11);
      expect(ops.filter((o) => o.Key === 'Inbox.SearchRecipients')).toHaveLength(1);
      expect(ops.find((o) => o.Key === 'Inbox.SearchRecipients')?.Input).toMatchObject({
        AccountID: 'acct-icf-cap',
        Query: 'henri',
      });

      const cached = await fixture.componentInstance.WorkspaceCallbacks.OnSearchRecipients!('henri', 'acct-icf-cap');
      expect(cached).toHaveLength(1);
      expect(ops.filter((o) => o.Key === 'Inbox.SearchRecipients')).toHaveLength(1);

      // 2. Fallback path when Inbox.SearchRecipients fails does not throw on SQL LIKE wildcards
      failRemoteSearch = true;
      const fallback = await fixture.componentInstance.WorkspaceCallbacks.OnSearchRecipients!("o'%_[test]", 'acct-icf-cap');
      expect(Array.isArray(fallback)).toBe(true);
    } finally {
      fixture.destroy();
    }
  });

  it('mounts the decluttered 2-zone topbar, ⚙ Settings & Shortcuts menu, and middle-column AI Triage + inline filter in L3A connected workspace', async () => {
    const provider = createMockProvider(async (key) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: 'ch-1',
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'FirstParty',
                  AuthMode: 'OAuthDelegated',
                  CapabilitiesJSON: '{"Shape":"Mail"}',
                  Icon: 'fa-solid fa-envelope',
                  BrandToken: null,
                  IsActive: true,
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  AccountScope: 'Personal',
                  DisplayLabel: 'Work',
                  AddressOrHandle: 'test@acme.internal',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                  ChannelType: 'Outlook',
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: 'thr-1',
                  AccountID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  Subject: 'Quarterly Roadmap Sync',
                  Snippet: 'Draft agenda attached.',
                  SenderName: 'Maya Chen',
                  SenderAddress: 'maya@acme.internal',
                  LastActivityAt: '2026-12-30T10:00:00.000Z',
                  Status: 'Open',
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: false,
                  MessageCount: 1,
                },
                {
                  ID: 'thr-2',
                  AccountID: 'acct-1',
                  ChannelTypeID: 'ch-1',
                  Subject: 'Vendor Invoice #4821',
                  Snippet: 'Due net-30.',
                  SenderName: 'Billing Desk',
                  SenderAddress: 'billing@vendor.example',
                  LastActivityAt: '2026-12-30T09:00:00.000Z',
                  Status: 'Open',
                  IsRead: true,
                  IsStarred: false,
                  NeedsReply: false,
                  MessageCount: 1,
                },
              ]),
              ThreadSummariesJSON: '[]',
              TotalCount: 2,
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    try {
      await fixture.componentInstance.Refresh();
      fixture.detectChanges();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const topbar = el.querySelector('header.mj-inbox-topbar')!;
      expect(topbar.children).toHaveLength(2);
      expect(topbar.querySelector('[data-testid="inbox-open-search-btn"]')).toBeNull();
      expect(topbar.querySelector('[data-testid="inbox-triage-unread-btn"]')).toBeNull();
      expect(topbar.querySelector('[data-testid="inbox-open-shortcuts-btn"]')).toBeNull();

      // ⚙ menu opens Preferences & Keyboard Shortcuts
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-open-governance-btn"]')!.click();
      expect(el.querySelector('[data-testid="inbox-settings-menu"]')).not.toBeNull();
      expect(el.querySelector('[data-testid="inbox-settings-menu-preferences"]')).not.toBeNull();
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-settings-menu-shortcuts"]')!.click();
      expect(el.querySelector<HTMLElement>('[data-testid="inbox-utility-modal-shortcuts"]')?.dataset['open']).toBe(
        'true',
      );
      el.querySelector<HTMLButtonElement>('[data-testid="inbox-utility-close"]')!.click();

      // Middle-column thread list toolbar holds AI Triage Unread (with skip-auto-mark-read) + inline filter
      const listPane = el.querySelector('[data-testid="inbox-thread-list"]')!;
      const triageBtn = listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-triage-unread-btn"]')!;
      expect(triageBtn).not.toBeNull();
      expect(triageBtn.dataset['skipAutoMarkRead']).toBe('true');

      listPane.querySelector<HTMLButtonElement>('[data-testid="inbox-list-filter-toggle"]')!.click();
      const input = listPane.querySelector<HTMLInputElement>('[data-testid="inbox-list-filter-input"]')!;
      input.value = 'Invoice';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(listPane.querySelectorAll('.mj-inbox-thread-row')).toHaveLength(1);
      expect(listPane.querySelector('[data-testid="inbox-thread-row-thr-2"]')).not.toBeNull();
    } finally {
      fixture.destroy();
    }
  });
});
