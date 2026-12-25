import { describe, expect, it } from 'vitest';
import {
  ApplyClientRedactions,
  BuildComposeSubmission,
  BuildReplySubmission,
  ClampHovercardPosition,
  ClampUserGovernancePatch,
  ComputePreviewAudienceHash,
  ComputeViewCounts,
  CreateClosedHovercardState,
  CreateFailClosedGovernancePolicy,
  CreateInitialStreamState,
  CreateNewComposeDraft,
  CreateTextQuoteAnchor,
  CreateThreadReplyDraft,
  DecideSurface,
  DetectRedactableCandidates,
  EvaluateInboxRules,
  EvaluatePreflightWarnings,
  FilterRecipientCandidates,
  IsGovernanceFieldLocked,
  OpenHovercardLoading,
  ParseInboxViewKey,
  ParseRecipientInput,
  ResolveAdjacentThreadID,
  ResolveHovercardState,
  ResolveInboxKeyboardCommand,
  ResolveMonotonicGovernancePolicy,
  SearchInboxWorkspace,
  SelectVisibleThreads,
  ToggleRedactionCandidate,
  ValidateComposerDraft,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxRuleModel,
  type InboxThreadModel,
} from '../index.js';

function makeThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thread-1',
    AccountID: 'acct-1',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Subject: 'Annual Membership Renewal',
    Snippet: 'Please confirm our renewal invoice.',
    SenderName: 'Elena Vance',
    SenderAddress: 'elena@memberorg.org',
    Participants: [
      { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'To', IsExternal: true },
      { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'CC', IsExternal: false },
    ],
    LastActivityAt: '2026-12-24T12:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    PromotionState: 'None',
    EntityLinks: [
      {
        ID: 'link-1',
        ThreadID: 'thread-1',
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-42',
        DisplayName: 'Elena Vance',
        MatchedText: 'Elena Vance',
        State: 'Confirmed',
      },
    ],
    Messages: [
      {
        ID: 'msg-1',
        ThreadID: 'thread-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@memberorg.org',
        Recipients: [{ Name: 'Staff', Address: 'staff@acme.internal', Role: 'To', IsExternal: false }],
        Subject: 'Annual Membership Renewal',
        BodyPlainText: 'Hi team, please confirm our $4,500.00 renewal invoice for Elena Vance.',
        SentOrReceivedAt: '2026-12-24T12:00:00.000Z',
        IsExternalAudience: true,
      },
    ],
    ...overrides,
  };
}

describe('L0 Stream State Engine', () => {
  it('filters views, channels, unread-only, and computes accurate view counts', () => {
    const threads = [
      makeThread({ ID: 't1', Status: 'Open', IsRead: false, NeedsReply: true, IsStarred: true }),
      makeThread({ ID: 't2', Status: 'Archived', IsRead: true, NeedsReply: false, HasSentMessage: true }),
      makeThread({ ID: 't3', Status: 'Snoozed', ChannelTypeID: 'ch-teams', IsRead: true, NeedsReply: false }),
    ];

    const counts = ComputeViewCounts(threads);
    expect(counts).toEqual({
      Inbox: 1,
      NeedsReply: 1,
      Starred: 1,
      Snoozed: 1,
      Archive: 1,
      Sent: 1,
    });

    const inboxVisible = SelectVisibleThreads(threads, CreateInitialStreamState({ ActiveView: 'inbox' }));
    expect(inboxVisible.map((t) => t.ID)).toEqual(['t1']);

    const snoozedTeams = SelectVisibleThreads(
      threads,
      CreateInitialStreamState({ ActiveView: 'snoozed', ChannelTypeID: 'ch-teams' }),
    );
    expect(snoozedTeams.map((t) => t.ID)).toEqual(['t3']);

    expect(ParseInboxViewKey('needsReply')).toBe('needsReply');
    expect(ParseInboxViewKey('invalid')).toBe('inbox');
  });

  it('collapses busy unmentioned conversations via DecideSurface and navigates j/k cleanly', () => {
    const busyChat = makeThread({
      ID: 'chat-1',
      ChannelShape: 'Conversation',
      MessageCount: 12,
      MessagesPerHour: 18,
      MentionsCurrentUser: false,
    });
    const decision = DecideSurface(busyChat, 5);
    expect(decision.ShouldCollapse).toBe(true);
    expect(decision.HiddenCount).toBe(10);

    const mentionedChat = { ...busyChat, MentionsCurrentUser: true };
    expect(DecideSurface(mentionedChat, 5).ShouldCollapse).toBe(false);

    const ordered = [makeThread({ ID: 'a' }), makeThread({ ID: 'b' }), makeThread({ ID: 'c' })];
    expect(ResolveAdjacentThreadID(ordered, 'a', 'next')).toBe('b');
    expect(ResolveAdjacentThreadID(ordered, 'c', 'next')).toBe('c');
    expect(ResolveAdjacentThreadID(ordered, 'b', 'prev')).toBe('a');
  });
});

describe('L0 Compose & Reply Engine', () => {
  const defaultGov: InboxEffectiveGovernanceState = {
    EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: ['acme.internal'] },
    LockedByTier: {},
    AppliedPolicyIDs: [],
  };

  it('enforces External-Audience Guardrail, AudienceHash, and AI Draft gating', () => {
    const thread = makeThread();
    const replyAll = CreateThreadReplyDraft(thread, 'replyAll', 'staff@acme.internal');
    expect(replyAll.To.length).toBe(1);
    expect(replyAll.CC.length).toBe(1);
    replyAll.BodyPlainText = 'Renewal confirmed!';

    const unacked = ValidateComposerDraft(replyAll, defaultGov);
    expect(unacked.HasExternalRecipients).toBe(true);
    expect(unacked.CanSend).toBe(false);
    expect(unacked.CanRequestAIDraft).toBe(true);

    replyAll.ExternalAcknowledged = true;
    const acked = ValidateComposerDraft(replyAll, defaultGov);
    expect(acked.CanSend).toBe(true);
    expect(acked.EffectiveAudienceHash).toBe(
      ComputePreviewAudienceHash([...replyAll.To, ...replyAll.CC]),
    );

    const submission = BuildReplySubmission(replyAll, acked);
    expect(submission.MessageKind).toBe('Reply All');
    expect(submission.ExternalAcknowledged).toBe(true);

    const lockedDraftGov: InboxEffectiveGovernanceState = {
      EffectivePolicy: { ...defaultGov.EffectivePolicy, AllowAgentDrafting: false },
      LockedByTier: { AllowAgentDrafting: 'Organization' },
      AppliedPolicyIDs: ['org-1'],
    };
    const gated = ValidateComposerDraft(replyAll, lockedDraftGov);
    expect(gated.CanRequestAIDraft).toBe(false);
    expect(gated.AIDraftDisabledReason).toContain('Organization');
  });

  it('builds new Compose drafts with recipient parsing and autocomplete filtering', () => {
    const draft = CreateNewComposeDraft('acct-1');
    draft.To = ParseRecipientInput('Jordan <jordan@acme.internal>, client@external.io', 'To', ['acme.internal']);
    draft.Subject = 'Quarterly Review';
    draft.BodyPlainText = 'Agenda attached.';
    draft.ExternalAcknowledged = true;

    const validation = ValidateComposerDraft(draft, defaultGov);
    expect(validation.CanSend).toBe(true);
    const sub = BuildComposeSubmission(draft, validation);
    expect(sub.To).toHaveLength(2);
    expect(sub.To[0]?.IsExternal).toBe(false);
    expect(sub.To[1]?.IsExternal).toBe(true);

    const matches = FilterRecipientCandidates(
      [
        { ID: '1', Name: 'Jordan Lee', Address: 'jordan@acme.internal', Organization: 'Acme', IsExternal: false },
        { ID: '2', Name: 'Elena Vance', Address: 'elena@memberorg.org', Organization: 'MemberOrg', IsExternal: true },
      ],
      'member',
      [],
    );
    expect(matches.map((m) => m.ID)).toEqual(['2']);
  });
});

describe('L0 3-Tier Monotonic Governance Engine', () => {
  it('intersects tiers monotonically and prevents user overrides from loosening locks', () => {
    const resolved = ResolveMonotonicGovernancePolicy([
      {
        ID: 'org',
        Name: 'Org Default',
        ScopeLevel: 'Organization',
        Priority: 10,
        IsActive: true,
        Policy: {
          AllowExternalAutoSend: false,
          RequireApprovalForExternal: true,
          MaxAutoSendsPerHour: 10,
          UndoWindowSeconds: 10,
          AllowAgentDrafting: true,
          EnableAITriage: true,
        },
      },
      {
        ID: 'dept',
        Name: 'Legal Dept',
        ScopeLevel: 'Department',
        Priority: 20,
        IsActive: true,
        Policy: {
          MaxAutoSendsPerHour: 2,
          UndoWindowSeconds: 15,
          AllowAgentDrafting: false,
        },
      },
      {
        ID: 'user',
        Name: 'User Prefs',
        ScopeLevel: 'User',
        Priority: 100,
        IsActive: true,
        Policy: {
          AllowExternalAutoSend: true,
          MaxAutoSendsPerHour: 50,
          UndoWindowSeconds: 5,
        },
      },
    ]);

    expect(resolved.EffectivePolicy.AllowExternalAutoSend).toBe(false);
    expect(resolved.EffectivePolicy.MaxAutoSendsPerHour).toBe(2);
    expect(resolved.EffectivePolicy.UndoWindowSeconds).toBe(15);
    expect(resolved.EffectivePolicy.AllowAgentDrafting).toBe(false);
    expect(IsGovernanceFieldLocked(resolved, 'AllowExternalAutoSend')).toBe(true);
    expect(resolved.LockedByTier.AllowAgentDrafting).toBe('Department');

    const clamped = ClampUserGovernancePatch(resolved, {
      AllowExternalAutoSend: true,
      MaxAutoSendsPerHour: 99,
      UndoWindowSeconds: 3,
      DefaultDraftPromptID: 'prompt-custom',
    });
    expect(clamped.AllowExternalAutoSend).toBeUndefined();
    expect(clamped.MaxAutoSendsPerHour).toBe(2);
    expect(clamped.UndoWindowSeconds).toBe(15);
    expect(clamped.DefaultDraftPromptID).toBe('prompt-custom');
  });
});

describe('L0 Redaction, Pre-Flight, Rules, Search, Hovercard & Keyboard Engines', () => {
  it('detects blocking PII, toggles TextQuoteAnchor redactions, and clears blocking warnings', () => {
    const raw = 'Member SSN 123-45-6789 and fee $2,500.00 — strictly confidential.';
    const candidates = DetectRedactableCandidates(raw);
    expect(candidates.some((c) => c.Code === 'SSN_PATTERN')).toBe(true);

    const anchor = CreateTextQuoteAnchor(raw, 11, 22);
    expect(anchor.Exact).toBe('123-45-6789');

    const beforePf = EvaluatePreflightWarnings(raw, true);
    expect(beforePf.HasBlockingWarnings).toBe(true);

    const ssnCandidate = candidates.find((c) => c.Code === 'SSN_PATTERN')!;
    const spans = ToggleRedactionCandidate([], ssnCandidate);
    const redacted = ApplyClientRedactions(raw, spans);
    expect(redacted).toContain('[REDACTED: SSN]');
    expect(redacted).not.toContain('123-45-6789');

    const afterPf = EvaluatePreflightWarnings(redacted, false);
    expect(afterPf.HasBlockingWarnings).toBe(false);
  });

  it('evaluates deterministic T0 rules, unified search, hovercard bounds, and shortcuts', () => {
    const thread = makeThread();
    const rules: InboxRuleModel[] = [
      {
        ID: 'r1',
        Name: 'Tag External Renewals',
        Scope: 'Org Lock',
        Priority: 10,
        ConditionField: 'SubjectContains',
        ConditionValue: 'renewal',
        ActionType: 'ApplyTag',
        ActionValue: 'Renewals',
        IsActive: true,
      },
      {
        ID: 'r2',
        Name: 'Star MemberOrg',
        Scope: 'User',
        Priority: 50,
        ConditionField: 'SenderDomain',
        ConditionValue: 'memberorg.org',
        ActionType: 'Star',
        ActionValue: 'true',
        IsActive: true,
      },
    ];

    const evalRes = EvaluateInboxRules(rules, thread);
    expect(evalRes.MatchedRuleIDs).toEqual(['r1', 'r2']);
    expect(evalRes.AppliedTags).toEqual(['Renewals']);
    expect(evalRes.ShouldStar).toBe(true);

    const channels: InboxChannelTypeModel[] = [
      {
        ID: 'ch-outlook',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
        Icon: 'fa-solid fa-envelope',
        IsActive: true,
        Capabilities: {
          Shape: 'Mail',
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'EncryptedBodyCache',
          ExternalAudienceAware: true,
        },
      },
    ];
    const searchHits = SearchInboxWorkspace('Elena', [thread], channels);
    expect(searchHits.some((h) => h.Kind === 'Thread')).toBe(true);
    expect(searchHits.some((h) => h.Kind === 'EntityRecord')).toBe(true);

    let hc = CreateClosedHovercardState();
    hc = OpenHovercardLoading(thread.EntityLinks[0]!, 1200, 750);
    hc = ResolveHovercardState(hc, {
      Allowed: false,
      EntityID: 'ent-member',
      EntityName: 'Members',
      RecordID: 'rec-42',
      DisplayName: 'Elena Vance',
      Fields: {},
      Reason: 'Denied by RLS',
    });
    expect(hc.ErrorMessage).toBe('Denied by RLS');
    const pos = ClampHovercardPosition(1200, 750, 1280, 800);
    expect(pos.Left).toBeLessThanOrEqual(1280 - 320);

    expect(
      ResolveInboxKeyboardCommand({
        Key: 'k',
        MetaKey: true,
        CtrlKey: false,
        AltKey: false,
        ShiftKey: false,
        IsEditableTarget: true,
      }),
    ).toBe('OpenSearch');
    expect(
      ResolveInboxKeyboardCommand({
        Key: 'c',
        MetaKey: false,
        CtrlKey: false,
        AltKey: false,
        ShiftKey: false,
        IsEditableTarget: true,
      }),
    ).toBeNull();
    expect(
      ResolveInboxKeyboardCommand({
        Key: 'c',
        MetaKey: false,
        CtrlKey: false,
        AltKey: false,
        ShiftKey: false,
        IsEditableTarget: false,
      }),
    ).toBe('Compose');
  });
});
