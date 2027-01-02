import { describe, expect, it } from 'vitest';
import {
  ApplyQuickEditUpdatesToPreview,
  BuildLoadingInboxRecordPreview,
  BuildResolvedInboxRecordPreview,
  BuildSafeImageDataUrl,
  ClassifyAttachmentForPreview,
  DecodeAttachmentText,
  DecodeBase64ToBytes,
  DoesInboxHovercardMatchLink,
  ExtractDocxParagraphs,
  InboxRecordKeysEqual,
  ApplyClientRedactions,
  BuildComposeSubmission,
  BuildReplySubmission,
  BuildSendDraftSubmission,
  ClampUserGovernancePatch,
  CollectInboxRecordLinks,
  CoalesceInboxConnectedRecords,
  SelectInboxConnectedRecords,
  ComputeInboxThreadSummaryFingerprint,
  ComputePreviewAudienceHash,
  ApplyThreadMutationToViewCounts,
  ComputeViewCounts,
  CreateFailClosedGovernancePolicy,
  ResolveRailViewBadge,
  CreateInitialStreamState,
  CreateNewComposeDraft,
  CreateTextQuoteAnchor,
  CreateThreadReplyDraft,
  IsAddressExternal,
  IsChatChannelThread,
  IsEligibleReplyAnchorMessage,
  NormalizeRecipientClassification,
  DecideSurface,
  DetectRedactableCandidates,
  EvaluateInboxRules,
  EvaluatePreflightWarnings,
  FilterRecipientCandidates,
  IsGovernanceFieldLocked,
  IsPlausibleRecipientAddress,
  ParseInboxViewKey,
  NormalizeInboxLayoutPrefs,
  ParseRecipientInput,
  ResolveAdjacentThreadID,
  ResolveInboxKeyboardCommand,
  ResolveMonotonicGovernancePolicy,
  SearchInboxWorkspace,
  SelectVisibleThreads,
  ToggleRedactionCandidate,
  ValidateComposerDraft,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxParticipantModel,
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
    AudienceHash: 'server-hmac-reply-hash-1234',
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
        Recipients: [
          { Name: 'Staff', Address: 'staff@acme.internal', Role: 'To', IsExternal: false },
          { Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'CC', IsExternal: false },
        ],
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
  it('filters views, excludes Trash from Inbox, and computes accurate view counts', () => {
    const threads = [
      makeThread({ ID: 't1', Status: 'Open', IsRead: false, NeedsReply: true, IsStarred: true }),
      makeThread({ ID: 't2', Status: 'Archived', IsRead: true, NeedsReply: false, HasSentMessage: true }),
      makeThread({ ID: 't3', Status: 'Snoozed', ChannelTypeID: 'ch-teams', IsRead: true, NeedsReply: false }),
      makeThread({ ID: 't4', Status: 'Trash', IsRead: false, NeedsReply: true, IsStarred: true }),
    ];

    const counts = ComputeViewCounts(threads);
    expect(counts).toEqual({
      Inbox: 1,
      InboxUnread: 1,
      NeedsReply: 1,
      Starred: 1,
      Snoozed: 1,
      Archive: 1,
      Sent: 1,
      Attachments: 0,
      Trash: 1,
    });

    // Standard Outlook/Gmail/Superhuman left-rail badge semantics
    expect(ResolveRailViewBadge('inbox', { ...counts, Inbox: 119, InboxUnread: 3 })).toEqual({
      BadgeCount: 3,
      Emphasize: true,
      Title: '3 unread · 119 total',
    });
    expect(ResolveRailViewBadge('inbox', { ...counts, Inbox: 119, InboxUnread: 0 })).toEqual({
      BadgeCount: null,
      Emphasize: false,
      Title: '0 unread · 119 total',
    });
    expect(ResolveRailViewBadge('needsReply', { ...counts, NeedsReply: 4 })).toEqual({
      BadgeCount: 4,
      Emphasize: false,
      Title: null,
    });
    expect(ResolveRailViewBadge('needsReply', { ...counts, NeedsReply: 0 })).toEqual({
      BadgeCount: null,
      Emphasize: false,
      Title: null,
    });
    expect(ResolveRailViewBadge('snoozed', { ...counts, Snoozed: 2 }).BadgeCount).toBe(2);
    expect(ResolveRailViewBadge('snoozed', { ...counts, Snoozed: 0 }).BadgeCount).toBeNull();
    expect(ResolveRailViewBadge('starred', { ...counts, Starred: 1 }).BadgeCount).toBe(1);
    expect(ResolveRailViewBadge('starred', { ...counts, Starred: 0 }).BadgeCount).toBeNull();
    expect(ResolveRailViewBadge('archive', { ...counts, Archive: 500 }).BadgeCount).toBeNull();
    expect(ResolveRailViewBadge('sent', { ...counts, Sent: 250 }).BadgeCount).toBeNull();
    expect(ResolveRailViewBadge('attachments', { ...counts, Attachments: 40 }).BadgeCount).toBeNull();

    // MarkRead / MarkUnread / Archive updates InboxUnread accurately
    const afterRead = ApplyThreadMutationToViewCounts(counts, threads[0], { ...threads[0]!, IsRead: true });
    expect(afterRead.Inbox).toBe(1);
    expect(afterRead.InboxUnread).toBe(0);
    const afterUnread = ApplyThreadMutationToViewCounts(afterRead, { ...threads[0]!, IsRead: true }, threads[0]);
    expect(afterUnread.InboxUnread).toBe(1);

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

describe('L0 Compose & Reply Engine (F-1 & F-2 invariants)', () => {
  const defaultGov: InboxEffectiveGovernanceState = {
    EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: ['acme.internal'] },
    LockedByTier: {},
    AppliedPolicyIDs: [],
  };

  it('never submits a client FNV hash as ExpectedAudienceHash and only reuses thread AudienceHash for Reply', () => {
    const thread = makeThread({ AudienceHash: 'hmac-server-reply-only' });

    // Reply reuses the thread's server-issued Reply hash
    const reply = CreateThreadReplyDraft(thread, 'reply', 'staff@acme.internal');
    expect(reply.To.map((r) => r.Address)).toEqual(['elena@memberorg.org']);
    expect(reply.ServerAudienceHash).toBe('hmac-server-reply-only');

    // Reply All has a DIFFERENT audience -> MUST NOT reuse the Reply-only hash!
    const replyAll = CreateThreadReplyDraft(thread, 'replyAll', 'staff@acme.internal');
    expect(replyAll.To.map((r) => r.Address)).toEqual(['elena@memberorg.org']);
    expect(replyAll.CC.map((r) => r.Address)).toEqual(['alex@acme.internal']);
    expect(replyAll.ServerAudienceHash).toBeNull();
    replyAll.BodyPlainText = 'Renewal confirmed!';

    // By default (RequireExternalConfirmation OFF), external recipients do not require the confirmation checkbox,
    // and the submission accurately reflects that the user never checked an acknowledgement box (R3-H4).
    const defaultValid = ValidateComposerDraft(replyAll, defaultGov);
    expect(defaultValid.HasExternalRecipients).toBe(true);
    expect(defaultValid.RequiresExternalAck).toBe(false);
    expect(defaultValid.CanSend).toBe(true);
    expect(BuildReplySubmission(replyAll, defaultValid).ExternalAcknowledged).toBe(false);

    // When RequireExternalConfirmation is explicitly enabled, unacknowledged external sends are blocked
    const unacked = ValidateComposerDraft(replyAll, defaultGov, { RequireExternalConfirmation: true });
    expect(unacked.HasExternalRecipients).toBe(true);
    expect(unacked.RequiresExternalAck).toBe(true);
    expect(unacked.CanSend).toBe(false);
    expect(unacked.EffectiveAudienceHash).toBeNull();
    expect(unacked.PreviewFingerprint).toBe(ComputePreviewAudienceHash([...replyAll.To, ...replyAll.CC]));

    replyAll.ExternalAcknowledged = true;
    const acked = ValidateComposerDraft(replyAll, defaultGov, { RequireExternalConfirmation: true });
    expect(acked.CanSend).toBe(true);
    expect(acked.EffectiveAudienceHash).toBeNull();

    const subWithoutServerHash = BuildReplySubmission(replyAll, acked);
    expect(subWithoutServerHash.ExpectedAudienceHash).toBeUndefined();

    // Once server supplies HMAC hash, it is submitted verbatim
    replyAll.ServerAudienceHash = 'hmac-server-reply-all-verified';
    const verified = ValidateComposerDraft(replyAll, defaultGov);
    expect(verified.EffectiveAudienceHash).toBe('hmac-server-reply-all-verified');
    expect(BuildReplySubmission(replyAll, verified).ExpectedAudienceHash).toBe('hmac-server-reply-all-verified');

    // Forward clears recipients and ServerAudienceHash
    const fwd = CreateThreadReplyDraft(thread, 'forward', 'staff@acme.internal');
    expect(fwd.To).toEqual([]);
    expect(fwd.ServerAudienceHash).toBeNull();

    // AI Draft gating when locked by Organization
    const lockedDraftGov: InboxEffectiveGovernanceState = {
      EffectivePolicy: { ...defaultGov.EffectivePolicy, AllowAgentDrafting: false },
      LockedByTier: { AllowAgentDrafting: 'Organization' },
      AppliedPolicyIDs: ['org-1'],
    };
    const gated = ValidateComposerDraft(replyAll, lockedDraftGov);
    expect(gated.CanRequestAIDraft).toBe(false);
    expect(gated.AIDraftDisabledReason).toContain('Organization');
  });

  it('derives Reply/Reply All from latest inbound message excluding self and rejects blank/invalid addresses', () => {
    const thread = makeThread({
      SenderName: 'Unknown Sender',
      SenderAddress: '',
      Participants: [],
      Messages: [
        {
          ID: 'msg-in',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SenderName: 'Partner Lead',
          SenderAddress: 'lead@partner.org',
          Recipients: [
            { Name: 'Staff', Address: 'staff@acme.internal', Role: 'To', IsExternal: false },
            { Name: 'Teammate', Address: 'teammate@acme.internal', Role: 'CC', IsExternal: false },
          ],
          Subject: 'Proposal',
          BodyPlainText: 'Attached.',
          SentOrReceivedAt: '2026-12-24T10:00:00.000Z',
          IsExternalAudience: true,
        },
        {
          ID: 'msg-out',
          ThreadID: 'thread-1',
          MessageKind: 'Reply',
          Direction: 'Outbound',
          SenderName: 'Staff',
          SenderAddress: 'staff@acme.internal',
          Recipients: [{ Name: 'Partner Lead', Address: 'lead@partner.org', Role: 'To', IsExternal: true }],
          Subject: 'Re: Proposal',
          BodyPlainText: 'Got it.',
          SentOrReceivedAt: '2026-12-24T11:00:00.000Z',
          IsExternalAudience: true,
        },
      ],
    });

    const reply = CreateThreadReplyDraft(thread, 'reply', 'staff@acme.internal');
    expect(reply.To.map((r) => r.Address)).toEqual(['lead@partner.org']);

    const replyAll = CreateThreadReplyDraft(thread, 'replyAll', 'staff@acme.internal');
    expect(replyAll.To.map((r) => r.Address)).toEqual(['lead@partner.org']);
    expect(replyAll.CC.map((r) => r.Address)).toEqual(['teammate@acme.internal']);

    // Blank / invalid recipient addresses must be rejected by validation!
    expect(IsPlausibleRecipientAddress('')).toBe(false);
    expect(IsPlausibleRecipientAddress('not-an-email')).toBe(false);
    expect(IsPlausibleRecipientAddress('valid@example.com')).toBe(true);

    const invalidDraft = CreateNewComposeDraft('acct-1');
    invalidDraft.To = [{ Name: 'Ghost', Address: '', Role: 'To', IsExternal: false }];
    invalidDraft.Subject = 'Hello';
    invalidDraft.BodyPlainText = 'Body';
    const invalidValidation = ValidateComposerDraft(invalidDraft, defaultGov);
    expect(invalidValidation.CanSend).toBe(false);
    expect(invalidValidation.BlockingReason).toContain('valid address');
  });

  it('Cycle 2 F-4: excludes BOTH account AddressOrHandle and user Email on Reply, Reply All, and outbound-only threads', () => {
    const sharedMailboxThread = makeThread({
      AccountID: 'acct-support',
      SenderName: 'External Client',
      SenderAddress: 'client@outside.io',
      Participants: [
        { Name: 'External Client', Address: 'client@outside.io', Role: 'To', IsExternal: true },
        { Name: 'Support Mailbox', Address: 'support@acme.com', Role: 'To', IsExternal: false },
        { Name: 'Jane Doe', Address: 'jane@acme.com', Role: 'CC', IsExternal: false },
        { Name: 'Bob Peer', Address: 'bob@acme.com', Role: 'CC', IsExternal: false },
      ],
      Messages: [
        {
          ID: 'msg-shared-in',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SenderName: 'External Client',
          SenderAddress: 'client@outside.io',
          Recipients: [
            { Name: 'Support Mailbox', Address: 'support@acme.com', Role: 'To', IsExternal: false },
            { Name: 'Jane Doe', Address: 'jane@acme.com', Role: 'CC', IsExternal: false },
            { Name: 'Bob Peer', Address: 'bob@acme.com', Role: 'CC', IsExternal: false },
          ],
          Subject: 'Support Ticket #42',
          BodyPlainText: 'Need help with renewal.',
          SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
          IsExternalAudience: true,
        },
      ],
    });

    const reply = CreateThreadReplyDraft(
      sharedMailboxThread,
      'reply',
      'jane@acme.com',
      'support@acme.com',
    );
    expect(reply.To.map((r) => r.Address)).toEqual(['client@outside.io']);
    expect(reply.CC).toEqual([]);

    const replyAll = CreateThreadReplyDraft(
      sharedMailboxThread,
      'replyAll',
      'jane@acme.com',
      'support@acme.com',
    );
    expect(replyAll.To.map((r) => r.Address)).toEqual(['client@outside.io']);
    expect(replyAll.CC.map((r) => r.Address)).toEqual(['bob@acme.com']);
    const allAddrs = [...replyAll.To, ...replyAll.CC].map((r) => r.Address.toLowerCase());
    expect(allAddrs).not.toContain('support@acme.com');
    expect(allAddrs).not.toContain('jane@acme.com');

    // Outbound-only thread sent from support@acme.com to client@outside.io + CC bob@acme.com + support@acme.com + jane@acme.com
    const outboundOnlyThread = makeThread({
      AccountID: 'acct-support',
      SenderName: 'Support Mailbox',
      SenderAddress: 'support@acme.com',
      Participants: [
        { Name: 'Support Mailbox', Address: 'support@acme.com', Role: 'To', IsExternal: false },
        { Name: 'External Client', Address: 'client@outside.io', Role: 'To', IsExternal: true },
        { Name: 'Jane Doe', Address: 'jane@acme.com', Role: 'CC', IsExternal: false },
        { Name: 'Bob Peer', Address: 'bob@acme.com', Role: 'CC', IsExternal: false },
      ],
      Messages: [
        {
          ID: 'msg-out-only',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Outbound',
          SenderName: 'Support Mailbox',
          SenderAddress: 'support@acme.com',
          Recipients: [
            { Name: 'External Client', Address: 'client@outside.io', Role: 'To', IsExternal: true },
            { Name: 'Support Mailbox', Address: 'support@acme.com', Role: 'CC', IsExternal: false },
            { Name: 'Jane Doe', Address: 'jane@acme.com', Role: 'CC', IsExternal: false },
            { Name: 'Bob Peer', Address: 'bob@acme.com', Role: 'CC', IsExternal: false },
          ],
          Subject: 'Outbound Follow-up',
          BodyPlainText: 'Following up on your onboarding.',
          SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
          IsExternalAudience: true,
        },
      ],
    });

    const outReply = CreateThreadReplyDraft(
      outboundOnlyThread,
      'reply',
      'jane@acme.com',
      'support@acme.com',
    );
    expect(outReply.To.map((r) => r.Address)).toEqual(['client@outside.io']);
    expect(outReply.CC.map((r) => r.Address)).toEqual(['bob@acme.com']);
    expect([...outReply.To, ...outReply.CC].map((r) => r.Address)).not.toContain('support@acme.com');
    expect([...outReply.To, ...outReply.CC].map((r) => r.Address)).not.toContain('jane@acme.com');

    const outReplyAll = CreateThreadReplyDraft(
      outboundOnlyThread,
      'replyAll',
      'jane@acme.com',
      'support@acme.com',
    );
    expect(outReplyAll.To.map((r) => r.Address)).toEqual(['client@outside.io']);
    expect(outReplyAll.CC.map((r) => r.Address)).toEqual(['bob@acme.com']);
  });

  it('builds new Compose drafts with recipient parsing, attachments, and never client FNV hash', () => {
    const draft = CreateNewComposeDraft('acct-1');
    draft.To = ParseRecipientInput('Jordan <jordan@acme.internal>, client@external.io', 'To', ['acme.internal']);
    draft.Subject = 'Quarterly Review';
    draft.BodyPlainText = 'Agenda attached.';
    draft.ExternalAcknowledged = true;
    draft.Attachments = [
      { ID: 'a1', FileName: 'agenda.txt', ContentType: 'text/plain', SizeBytes: 12, ContentBase64: 'SGVsbG8=' },
    ];

    const validation = ValidateComposerDraft(draft, defaultGov);
    expect(validation.CanSend).toBe(true);
    expect(validation.EffectiveAudienceHash).toBeNull();
    const sub = BuildComposeSubmission(draft, validation);
    expect(sub.To).toHaveLength(2);
    expect(sub.To[0]?.IsExternal).toBe(false);
    expect(sub.To[1]?.IsExternal).toBe(true);
    expect(sub.ExpectedAudienceHash).toBeUndefined();
    expect(sub.Attachments).toHaveLength(1);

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
    // Numeric values are sanitized without clamping against EffectivePolicy so the server /
    // monotonic resolver enforces upper-tier bounds without ratcheting against the user's own row.
    expect(clamped.MaxAutoSendsPerHour).toBe(99);
    expect(clamped.UndoWindowSeconds).toBe(3);
    expect(clamped.DefaultDraftPromptID).toBe('prompt-custom');

    const reResolvedOutOfBounds = ResolveMonotonicGovernancePolicy([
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
        Policy: clamped,
      },
    ]);
    expect(reResolvedOutOfBounds.EffectivePolicy.MaxAutoSendsPerHour).toBe(2);
    expect(reResolvedOutOfBounds.EffectivePolicy.UndoWindowSeconds).toBe(15);
    expect(reResolvedOutOfBounds.EffectivePolicy.DefaultDraftPromptID).toBe('prompt-custom');
  });

  it('Cycle 7 F-1: does not ratchet MaxAutoSendsPerHour or UndoWindowSeconds against the user own row while preserving org bounds', () => {
    const orgRow = {
      ID: 'org',
      Name: 'Org Default',
      ScopeLevel: 'Organization' as const,
      Priority: 10,
      IsActive: true,
      Policy: {
        MaxAutoSendsPerHour: 50,
        UndoWindowSeconds: 10,
        AllowExternalAutoSend: false,
        RequireApprovalForExternal: true,
      },
    };
    const initialUserRow = {
      ID: 'user',
      Name: 'User Prefs',
      ScopeLevel: 'User' as const,
      Priority: 100,
      IsActive: true,
      Policy: {
        MaxAutoSendsPerHour: 5,
        UndoWindowSeconds: 30,
      },
    };

    const initialResolved = ResolveMonotonicGovernancePolicy([orgRow, initialUserRow]);
    expect(initialResolved.EffectivePolicy.UndoWindowSeconds).toBe(30);
    expect(initialResolved.EffectivePolicy.MaxAutoSendsPerHour).toBe(5);
    expect(initialResolved.LockedByTier.UndoWindowSeconds).toBe('Organization');
    expect(initialResolved.LockedByTier.MaxAutoSendsPerHour).toBe('Organization');

    // Editing within org bounds (undo 30 -> 15, cap 5 -> 20) MUST NOT be ratcheted back to 30 / 5!
    const relaxedWithinOrgPatch = ClampUserGovernancePatch(initialResolved, {
      UndoWindowSeconds: 15,
      MaxAutoSendsPerHour: 20,
    });
    expect(relaxedWithinOrgPatch).toEqual({
      UndoWindowSeconds: 15,
      MaxAutoSendsPerHour: 20,
    });

    const resolvedAfterRelax = ResolveMonotonicGovernancePolicy([
      orgRow,
      { ...initialUserRow, Policy: { ...initialUserRow.Policy, ...relaxedWithinOrgPatch } },
    ]);
    expect(resolvedAfterRelax.EffectivePolicy.UndoWindowSeconds).toBe(15);
    expect(resolvedAfterRelax.EffectivePolicy.MaxAutoSendsPerHour).toBe(20);

    // Editing outside org bounds (undo 3 < org 10, cap 99 > org 50) still resolves to org bounds (10 / 50)
    const outsideOrgPatch = ClampUserGovernancePatch(resolvedAfterRelax, {
      UndoWindowSeconds: 3,
      MaxAutoSendsPerHour: 99,
    });
    expect(outsideOrgPatch).toEqual({
      UndoWindowSeconds: 3,
      MaxAutoSendsPerHour: 99,
    });

    const resolvedOutsideOrg = ResolveMonotonicGovernancePolicy([
      orgRow,
      { ...initialUserRow, Policy: { ...initialUserRow.Policy, ...outsideOrgPatch } },
    ]);
    expect(resolvedOutsideOrg.EffectivePolicy.UndoWindowSeconds).toBe(10);
    expect(resolvedOutsideOrg.EffectivePolicy.MaxAutoSendsPerHour).toBe(50);

    // Negative values clamp to 0 and fractional numbers floor cleanly; non-finite values are omitted
    const sanitizedInvalid = ClampUserGovernancePatch(initialResolved, {
      UndoWindowSeconds: -5,
      MaxAutoSendsPerHour: 12.9,
      ReadDwellMs: 2500.7,
      BusyChatCollapseThreshold: Number.NaN,
    });
    expect(sanitizedInvalid).toEqual({
      UndoWindowSeconds: 0,
      MaxAutoSendsPerHour: 12,
      ReadDwellMs: 2500,
    });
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

  it('evaluates server-aligned deterministic T0 rules, hides Retracted links in search, and handles shortcuts', () => {
    const thread = makeThread({
      EntityLinks: [
        ...makeThread().EntityLinks,
        {
          ID: 'link-retracted',
          ThreadID: 'thread-1',
          EntityID: 'ent-member',
          EntityName: 'Members',
          RecordID: 'rec-99',
          DisplayName: 'Retracted Secret',
          MatchedText: 'Retracted Secret',
          State: 'Retracted',
        },
      ],
    });
    const rules: InboxRuleModel[] = [
      {
        ID: 'r1',
        Name: 'Tag External Renewals',
        Scope: 'Org Lock',
        Priority: 10,
        ConditionField: 'SubjectContains',
        ConditionValue: 'renewal',
        ActionType: 'AddTags',
        ActionValue: 'Renewals, Billing',
        IsActive: true,
      },
      {
        ID: 'r2',
        Name: 'Snooze MemberOrg',
        Scope: 'User',
        Priority: 50,
        ConditionField: 'SenderDomain',
        ConditionValue: 'memberorg.org',
        ActionType: 'SnoozeMinutes',
        ActionValue: '120',
        IsActive: true,
      },
    ];

    const evalRes = EvaluateInboxRules(rules, thread);
    expect(evalRes.MatchedRuleIDs).toEqual(['r1', 'r2']);
    expect(evalRes.AppliedTags).toEqual(['Renewals', 'Billing']);
    expect(evalRes.SnoozeMinutes).toBe(120);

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
    const retractedHits = SearchInboxWorkspace('Retracted Secret', [thread], channels);
    expect(retractedHits).toHaveLength(0);

    const activeLink = thread.EntityLinks[0]!;
    const loadingPreview = BuildLoadingInboxRecordPreview(activeLink);
    expect(loadingPreview.EntityDisplayName).toBe('Members');
    expect(loadingPreview.CanEditRecord).toBe(false);

    // Cycle 5 F-2: mismatched EntityID or RecordID (including case-sensitive non-UUID PKs) MUST be rejected!
    expect(
      DoesInboxHovercardMatchLink(activeLink, {
        Allowed: true,
        EntityID: 'ent-other',
        EntityName: 'Other',
        RecordID: 'rec-42',
        DisplayName: 'Wrong Entity',
        Fields: { Secret: 'nope' },
      }),
    ).toBe(false);
    expect(
      DoesInboxHovercardMatchLink(activeLink, {
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-99',
        DisplayName: 'Wrong Record',
        Fields: { Secret: 'nope' },
      }),
    ).toBe(false);
    expect(
      DoesInboxHovercardMatchLink(activeLink, {
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'REC-42',
        DisplayName: 'Wrong Case Non-UUID',
        Fields: { Secret: 'nope' },
      }),
    ).toBe(false);

    // Denied RLS payload fails closed with zero entity fields and CanEditRecord=false
    const denied = BuildResolvedInboxRecordPreview(activeLink, {
      Allowed: false,
      EntityID: 'ent-member',
      EntityName: 'Members',
      RecordID: 'rec-42',
      DisplayName: 'Elena Vance',
      Fields: { Secret: 'must-not-appear' },
      Reason: 'Denied by RLS',
    });
    expect(denied.Allowed).toBe(false);
    expect(denied.ErrorMessage).toBe('Denied by RLS');
    expect(denied.Summary.StatusValue).toBe('Restricted');
    expect(denied.Summary.Fields).toHaveLength(0);
    expect(denied.Summary.CanEditRecord).toBe(false);

    // UUID EntityID & RecordID match case-insensitively (SQL Server uppercase vs PostgreSQL lowercase)
    const uuidLink = {
      ...activeLink,
      EntityID: '550E8400-E29B-41D4-A716-446655440000',
      RecordID: '660E8400-E29B-41D4-A716-446655440001',
    };
    const uuidData = {
      Allowed: true,
      EntityID: '550e8400-e29b-41d4-a716-446655440000',
      EntityName: 'MJ: Members',
      RecordID: '660e8400-e29b-41d4-a716-446655440001',
      DisplayName: 'Elena Vance',
      Fields: { Status: 'Active', City: 'Madison' },
    };
    expect(DoesInboxHovercardMatchLink(uuidLink, uuidData)).toBe(true);
    // F-3 & F-8: nested Preview RecordID/EntityName mismatches MUST be rejected; non-UUID keys compare case-sensitively
    expect(InboxRecordKeysEqual('rec-42', 'REC-42')).toBe(false);
    expect(InboxRecordKeysEqual('660E8400-E29B-41D4-A716-446655440001', '660e8400-e29b-41d4-a716-446655440001')).toBe(true);
    expect(
      DoesInboxHovercardMatchLink(activeLink, {
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-42',
        DisplayName: 'Elena Vance',
        Fields: {},
        Preview: {
          EntityName: 'Members',
          EntityDisplayName: 'Members',
          EntityIcon: 'fa-solid fa-user',
          RecordID: 'rec-999',
          Title: 'Other Record',
          StatusValue: null,
          Fields: [],
        },
      }),
    ).toBe(false);
    expect(
      DoesInboxHovercardMatchLink(activeLink, {
        Allowed: true,
        EntityID: 'ent-member',
        EntityName: 'Members',
        RecordID: 'rec-42',
        DisplayName: 'Elena Vance',
        Fields: {},
        Preview: {
          EntityName: 'Invoices',
          EntityDisplayName: 'Invoices',
          EntityIcon: 'fa-solid fa-receipt',
          RecordID: 'rec-42',
          Title: 'Wrong Entity Preview',
          StatusValue: null,
          Fields: [],
        },
      }),
    ).toBe(false);
    const allowedPreview = BuildResolvedInboxRecordPreview(uuidLink, uuidData);
    expect(allowedPreview.Allowed).toBe(true);
    expect(allowedPreview.Summary.EntityDisplayName).toBe('Members');
    expect(allowedPreview.Summary.StatusValue).toBe('Active');
    expect(allowedPreview.Summary.Fields).toHaveLength(2);

    // Quick edit local projection updates Title, StatusValue, and edited field values
    const updatedPreview = ApplyQuickEditUpdatesToPreview(
      {
        ...allowedPreview.Summary,
        NameFieldName: 'Name',
        NameFieldEditable: true,
        CanEditRecord: true,
      },
      { Name: 'Elena Vance-Reed', City: 'Chicago', Status: 'Renewed' },
    );
    expect(updatedPreview.Title).toBe('Elena Vance-Reed');
    expect(updatedPreview.StatusValue).toBe('Renewed');
    expect(updatedPreview.Fields.find((f) => f.FieldName === 'City')?.Value).toBe('Chicago');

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

import {
  ApplyLayoutPrefsToInboxUserSettings,
  DEFAULT_INBOX_USER_SETTINGS,
  INBOX_USER_SETTINGS_KEY,
  InboxUserSettingsToLayoutPrefs,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
} from '../types/inbox-models.js';

describe('Unified InboxUserSettings (Inbox/UserSettings) & legacy migration', () => {
  it('parses defaults, round-trips unified InboxUserSettings, and migrates legacy LayoutState + TriageSteering transparently', () => {
    expect(INBOX_USER_SETTINGS_KEY).toBe('Inbox/UserSettings');
    expect(ParseInboxUserSettings(null)).toEqual(DEFAULT_INBOX_USER_SETTINGS);

    const migrated = ParseInboxUserSettings(
      null,
      JSON.stringify({
        navCollapsed: true,
        navWidth: 230,
        listWidth: 320,
        inspectorCollapsed: true,
        threadViewMode: 'timeline',
        density: 'compact',
        htmlEmailCanvasMode: 'light-paper',
        requireExternalConfirmation: true,
        undoSendDelaySeconds: 15,
        autoSyncIntervalSeconds: 0,
        syncTagsToSourceDefault: false,
        writeCorrelationIdToSourceDefault: false,
      }),
      'Prioritize board emails as High',
    );
    expect(migrated).toMatchObject({
      Version: 1,
      Layout: {
        RailMode: 'hidden',
        RailWidthPx: 230,
        ListWidthPx: 320,
        InspectorOpen: false,
        ThreadViewStyle: 'timeline',
        Density: 'compact',
        EmailBackground: 'light',
      },
      Sending: { ConfirmExternalSend: true, UndoSendDelaySeconds: 15 },
      Sync: { AutoSyncIntervalSeconds: 0, SyncTagsToSource: false, WriteCorrelationIdToSource: false },
      Triage: { SteeringInstructions: 'Prioritize board emails as High', EnableSmartModelOverride: false },
    });

    const projected = InboxUserSettingsToLayoutPrefs(migrated);
    expect(projected.NavMode).toBe('hidden');
    expect(projected.SyncTagsToSourceDefault).toBe(false);

    const updated = ApplyLayoutPrefsToInboxUserSettings(migrated, { ...projected, NavMode: 'slim', UndoSendDelaySeconds: 5 });
    const roundTripped = ParseInboxUserSettings(SerializeInboxUserSettings(updated));
    expect(roundTripped.Layout.RailMode).toBe('slim');
    expect(roundTripped.Sending.UndoSendDelaySeconds).toBe(5);
    expect(roundTripped.Triage.SteeringInstructions).toBe('Prioritize board emails as High');
  });
});

describe('Inbox layout preferences', () => {
  it('normalizes both generations of saved settings, invalid sizes and partial legacy patches', () => {
    const old = NormalizeInboxLayoutPrefs({ navCollapsed: true, navWidth: 222, listWidth: 326, density: 'compact' });
    expect(old).toEqual({
      NavCollapsed: true, NavMode: 'hidden', NavWidth: 222, ListWidth: 326, Density: 'compact',
      ListCollapsed: false, InspectorCollapsed: false, InspectorWidth: 304, PreviewPaneWidth: 480, ThreadViewMode: 'classic',
      HtmlEmailCanvasMode: 'match-theme',
      UnreadOnly: false, HasAttachmentsOnly: false, ActiveView: 'inbox',
      ActiveUserViewID: null, ChannelTypeID: null,
      RequireExternalConfirmation: false, UndoSendDelaySeconds: 0,
      AutoSyncIntervalSeconds: 90, SyncTagsToSourceDefault: true, WriteCorrelationIdToSourceDefault: true,
      MirrorSnoozeToFolder: false,
      AutoMarkReadMode: 'on-open', AutoMarkReadDelaySeconds: 2, TrustedImageSenders: [],
      DefaultEmailReplyMode: 'reply', AlwaysShowEmailComposer: false,
      ReadingPaneWidth: 'full', BumpOnOwnReply: 'chat-only',
      ShowMyDayRail: false, CalendarViewMode: 'week',
      HiddenCalendarSourceIDs: [], SchedulingOpen: false, SchedulingSubView: 'team',
      RecentReactionEmojis: [], LeftRailExpanded: {},
    });
    const next = NormalizeInboxLayoutPrefs({ NavMode: 'slim', NavCollapsed: true, InspectorWidth: 500, PreviewPaneWidth: 640, ThreadViewMode: 'timeline', RequireExternalConfirmation: true, UndoSendDelaySeconds: 15, AutoSyncIntervalSeconds: 0, SyncTagsToSourceDefault: false, WriteCorrelationIdToSourceDefault: false, AutoMarkReadDelaySeconds: 5 }, old);
    expect(next).toMatchObject({ NavMode: 'slim', NavCollapsed: false, InspectorWidth: 420, PreviewPaneWidth: 640, ThreadViewMode: 'timeline', Density: 'compact', RequireExternalConfirmation: true, UndoSendDelaySeconds: 15, AutoSyncIntervalSeconds: 0, SyncTagsToSourceDefault: false, WriteCorrelationIdToSourceDefault: false, AutoMarkReadDelaySeconds: 5 });
    expect(NormalizeInboxLayoutPrefs({ UndoSendDelaySeconds: 999 }).UndoSendDelaySeconds).toBe(120);
    expect(NormalizeInboxLayoutPrefs({ UndoSendDelaySeconds: -5 }).UndoSendDelaySeconds).toBe(0);
    expect(NormalizeInboxLayoutPrefs({ AutoMarkReadDelaySeconds: 999 }).AutoMarkReadDelaySeconds).toBe(60);
    expect(NormalizeInboxLayoutPrefs({ AutoMarkReadDelaySeconds: -5 }).AutoMarkReadDelaySeconds).toBe(0);
    expect(NormalizeInboxLayoutPrefs({ AutoMarkReadDelaySeconds: Number.NaN }).AutoMarkReadDelaySeconds).toBe(2);
    expect(NormalizeInboxLayoutPrefs({ PreviewPaneWidth: 100 }).PreviewPaneWidth).toBe(320);
    expect(NormalizeInboxLayoutPrefs({ PreviewPaneWidth: 2000 }).PreviewPaneWidth).toBe(820);
    expect(NormalizeInboxLayoutPrefs({ PreviewPaneWidth: Number.NaN }).PreviewPaneWidth).toBe(480);
    expect(NormalizeInboxLayoutPrefs({ AutoSyncIntervalSeconds: 0 }).AutoSyncIntervalSeconds).toBe(0);
    expect(NormalizeInboxLayoutPrefs({ InspectorWidth: -1 }).InspectorWidth).toBe(240);
    expect(NormalizeInboxLayoutPrefs({ InspectorWidth: Number.NaN }).InspectorWidth).toBe(304);
    expect(NormalizeInboxLayoutPrefs({ NavCollapsed: false }, old).NavMode).toBe('full');
    expect(NormalizeInboxLayoutPrefs({ MirrorSnoozeToFolder: true }, old).MirrorSnoozeToFolder).toBe(true);
    expect(ParseInboxUserSettings(null, null, null, 'true').Sync.MirrorSnoozeToFolder).toBe(true);
  });
});

describe('Connected record identity', () => {
  it('folds UUID case, preserves case-sensitive keys, and keeps individual inline anchors', () => {
    const thread = makeThread();
    const link = thread.EntityLinks[0]!;
    const uuid = 'f9fafe26-bfce-4c29-8927-29f50126c262';
    thread.RecordLinks = [
      { ...link, ID: 'second', RecordID: link.RecordID.toUpperCase() },
      { ...link, ID: 'third', RecordID: uuid, State: 'Active' },
      { ...link, ID: 'fourth', RecordID: uuid.toUpperCase() },
      { ...link, ID: 'hidden', State: 'Retracted' },
    ];
    thread.Messages[0]!.EntityReferences = [
      { ...link, ID: 'fifth' },
      { ...link, ID: 'hidden', RecordID: 'old' },
    ];
    const links = CollectInboxRecordLinks(thread);
    expect(links).toHaveLength(5);
    expect(links.at(-1)?.MessageID).toBe('msg-1');
    expect(SelectInboxConnectedRecords(links).map(item => item.ID)).toEqual(['link-1', 'second', 'fourth']);
  });
});

describe('Self-sent email reply fallback', () => {
  it('falls back to keeping selfAddress on Reply and Reply All when stripping self leaves 0 recipients', () => {
    const selfThread = makeThread({
      SenderName: 'Claire Dubois',
      SenderAddress: 'claire@cheese-federation.org',
      Participants: [
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
      ],
      Messages: [
        {
          ID: 'msg-self',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          Recipients: [
            { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
          ],
          Subject: 'Claire Q1 Priorities',
          BodyPlainText: 'Notes to self.',
          SentOrReceivedAt: '2026-12-26T10:00:00.000Z',
          IsExternalAudience: false,
        },
      ],
    });

    const replyDraft = CreateThreadReplyDraft(
      selfThread,
      'reply',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(replyDraft.To.map((r) => r.Address)).toEqual(['claire@cheese-federation.org']);
    replyDraft.BodyPlainText = 'Adding Q1 follow-up item.';
    const gov = {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    };
    const validation = ValidateComposerDraft(replyDraft, gov);
    expect(validation.CanSend).toBe(true);

    const replyAllDraft = CreateThreadReplyDraft(
      selfThread,
      'replyAll',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(replyAllDraft.To.map((r) => r.Address)).toEqual(['claire@cheese-federation.org']);
  });
});

describe('Inbox Pass 2 L0 engines (chat replies, account domain, and connected-record coalescing)', () => {
  it('treats Teams/Slack/Collaboration as chat channels, never flags raw GUIDs external, and treats account domain as internal', () => {
    const teamsThread = makeThread({
      ChannelShape: 'Conversation',
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Subject: 'ICF Leadership',
      Participants: [
        { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', IsExternal: false },
        { Name: 'Astrid Lindqvist', Address: '00000000-0000-4000-8000-00000000a001', IsExternal: false },
      ],
    });
    expect(IsChatChannelThread(teamsThread)).toBe(true);
    expect(IsAddressExternal('00000000-0000-4000-8000-00000000a001', [])).toBe(false);
    expect(IsAddressExternal('marco@cheese-federation.org', [], 'claire@cheese-federation.org')).toBe(false);
    expect(IsAddressExternal('partner@outside.org', [], 'claire@cheese-federation.org')).toBe(true);

    const draft = CreateThreadReplyDraft(teamsThread, 'reply', 'claire@cheese-federation.org', 'claire@cheese-federation.org');
    expect(draft.IsChatReply).toBe(true);
    expect(draft.To.some((r) => r.Address.includes('00000000-0000-4000'))).toBe(false);
    const val = ValidateComposerDraft(
      { ...draft, BodyPlainText: 'Sounds great team!' },
      { EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: [] }, LockedByTier: {}, AppliedPolicyIDs: [] },
    );
    expect(val.CanSend).toBe(true);
    expect(val.RequiresExternalAck).toBe(false);
  });

  it('coalesces duplicate People + MJ: Users records into ONE primary People card with folded secondary Users record', () => {
    const coalesced = CoalesceInboxConnectedRecords([
      {
        ID: 'l-user', ThreadID: 't1', EntityID: 'e-users', EntityName: 'MJ: Users', RecordID: 'u-1',
        DisplayName: 'Henri Dubois', MatchedText: 'henri@example.com', State: 'Active', Confidence: 0.95,
      },
      {
        ID: 'l-person', ThreadID: 't1', EntityID: 'e-people', EntityName: 'People', RecordID: 'p-1',
        DisplayName: 'Henri Dubois', MatchedText: 'henri@example.com', State: 'Active', Confidence: 0.9,
      },
      {
        ID: 'l-org', ThreadID: 't1', EntityID: 'e-orgs', EntityName: 'Organizations', RecordID: 'o-1',
        DisplayName: 'Acme Corp', MatchedText: 'Acme Corp', State: 'Active', Confidence: 0.85,
      },
    ]);
    expect(coalesced).toHaveLength(2);
    expect(coalesced[0]!.Primary.EntityName).toBe('People');
    expect(coalesced[0]!.Secondary.map((x) => x.EntityName)).toEqual(['MJ: Users']);
    expect(coalesced[1]!.Primary.EntityName).toBe('Organizations');
    expect(coalesced[1]!.Secondary).toHaveLength(0);
  });
});

function buildStoredZipBytes(fileName: string, contentUtf8: string): Uint8Array {
  const enc = new TextEncoder();
  const nameBytes = enc.encode(fileName);
  const dataBytes = enc.encode(contentUtf8);
  const localHeaderSize = 30 + nameBytes.byteLength;
  const centralHeaderSize = 46 + nameBytes.byteLength;
  const totalSize = localHeaderSize + dataBytes.byteLength + centralHeaderSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // Local file header
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, 0, true); // stored (no compression)
  view.setUint32(18, dataBytes.byteLength, true);
  view.setUint32(22, dataBytes.byteLength, true);
  view.setUint16(26, nameBytes.byteLength, true);
  out.set(nameBytes, 30);
  out.set(dataBytes, localHeaderSize);

  // Central directory header
  const cdOffset = localHeaderSize + dataBytes.byteLength;
  view.setUint32(cdOffset, 0x02014b50, true);
  view.setUint16(cdOffset + 4, 20, true);
  view.setUint16(cdOffset + 6, 20, true);
  view.setUint16(cdOffset + 10, 0, true);
  view.setUint32(cdOffset + 20, dataBytes.byteLength, true);
  view.setUint32(cdOffset + 24, dataBytes.byteLength, true);
  view.setUint16(cdOffset + 28, nameBytes.byteLength, true);
  view.setUint32(cdOffset + 42, 0, true);
  out.set(nameBytes, cdOffset + 46);

  // End of central directory
  const eocdOffset = cdOffset + centralHeaderSize;
  view.setUint32(eocdOffset, 0x06054b50, true);
  view.setUint16(eocdOffset + 8, 1, true);
  view.setUint16(eocdOffset + 10, 1, true);
  view.setUint32(eocdOffset + 12, centralHeaderSize, true);
  view.setUint32(eocdOffset + 16, cdOffset, true);
  return out;
}

describe('L0 Attachment Preview Engine (classification, safe decoding, SVG URL guard, zero-dep DOCX extraction)', () => {
  it('classifies images, PDF, text/JSON/HTML-as-text, DOCX, and unsupported binaries accurately', () => {
    expect(ClassifyAttachmentForPreview('photo.png', 'image/png').Kind).toBe('image');
    expect(ClassifyAttachmentForPreview('diagram.svg', 'image/svg+xml').Kind).toBe('image');
    expect(ClassifyAttachmentForPreview('report.pdf', 'application/pdf').Kind).toBe('pdf');
    expect(ClassifyAttachmentForPreview('notes.txt', 'text/plain; charset=utf-8').Kind).toBe('text');
    expect(ClassifyAttachmentForPreview('data.json', 'application/json')).toMatchObject({
      Kind: 'text',
      IsJson: true,
      KindLabel: 'JSON',
    });
    // HTML attachments route to strictly sandboxed 'html' preview (with Preview | Source toggle)
    expect(ClassifyAttachmentForPreview('payload.html', 'text/html')).toMatchObject({
      Kind: 'html',
      KindLabel: 'HTML Document',
    });
    expect(ClassifyAttachmentForPreview('brief.md', 'text/markdown')).toMatchObject({
      Kind: 'markdown',
      KindLabel: 'Markdown',
    });
    expect(
      ClassifyAttachmentForPreview(
        'proposal.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ).Kind,
    ).toBe('docx');
    expect(ClassifyAttachmentForPreview('archive.zip', 'application/zip')).toMatchObject({
      Kind: 'unsupported',
      CanPrint: false,
    });
  });

  it('builds strictly allowlisted image data URLs and decodes UTF-8 / JSON text cleanly', () => {
    expect(BuildSafeImageDataUrl('iVBORw0KGgo=', 'image/png')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(BuildSafeImageDataUrl('PHN2Zz48L3N2Zz4=', 'image/svg+xml')).toBe(
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    );
    expect(BuildSafeImageDataUrl('PHNjcmlwdD4=', 'text/html')).toBeNull();
    expect(BuildSafeImageDataUrl('not valid base64!!', 'image/png')).toBeNull();

    const jsonBytes = DecodeBase64ToBytes(btoa('{"ok":true,"count":3}'));
    const decoded = DecodeAttachmentText(jsonBytes, true);
    expect(decoded.Truncated).toBe(false);
    expect(decoded.Text).toBe('{\n  "ok": true,\n  "count": 3\n}');

    const truncated = DecodeAttachmentText(new TextEncoder().encode('abcdefghij'), false, 4);
    expect(truncated).toEqual({ Text: 'abcd', Truncated: true, TotalChars: 10 });
  });

  it('extracts plain-text DOCX paragraphs from word/document.xml safely and fails gracefully on invalid archives', async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document><w:body>' +
      '<w:p><w:r><w:t>Executive Summary &amp; Goals</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Second line with &lt;script&gt; literal text</w:t></w:r></w:p>' +
      '</w:body></w:document>';
    const docxBytes = buildStoredZipBytes('word/document.xml', xml);
    const extracted = await ExtractDocxParagraphs(docxBytes);
    expect(extracted).toEqual({
      Paragraphs: ['Executive Summary & Goals', 'Second line with <script> literal text'],
      Truncated: false,
    });

    // Corrupt / non-ZIP bytes degrade cleanly to null (fallback card)
    expect(await ExtractDocxParagraphs(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });
});

describe('Chat reply AudienceHash & external guest confirmation invariants (Teams / Slack)', () => {
  it('omits client-cached Recipients on chat replies while preserving ExpectedAudienceHash and federated UUID guest IsExternal', () => {
    const teamsGroup = makeThread({
      ChannelShape: 'Conversation',
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      Subject: 'Partner Launch Group',
      AudienceHash: 'hmac-teams-group-1',
      Participants: [
        { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', IsSelf: true, IsExternal: false },
        { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', IsExternal: false },
        { Name: 'Federated Guest', Address: '00000000-0000-4000-8000-00000000e001', IsExternal: true },
      ],
    });

    const draft = CreateThreadReplyDraft(
      teamsGroup,
      'reply',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(draft.IsChatReply).toBe(true);
    expect(draft.ServerAudienceHash).toBe('hmac-teams-group-1');
    // Raw UUID is hidden from display Address, preserved in ExternalUserID, and IsExternal=true stays intact!
    const fedGuest = draft.To.find((p) => p.Name === 'Federated Guest');
    expect(fedGuest?.Address).toBe('');
    expect(fedGuest?.ExternalUserID).toBe('00000000-0000-4000-8000-00000000e001');
    expect(fedGuest?.IsExternal).toBe(true);

    const strictGov = {
      EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: [], RequireExternalSendConfirm: true },
      LockedByTier: {},
      AppliedPolicyIDs: [],
    };
    const unacked = ValidateComposerDraft({ ...draft, BodyPlainText: 'Hi all!' }, strictGov);
    expect(unacked.HasExternalRecipients).toBe(true);
    expect(unacked.RequiresExternalAck).toBe(true);
    expect(unacked.CanSend).toBe(false);

    const ackedDraft = { ...draft, BodyPlainText: 'Hi all!', ExternalAcknowledged: true };
    const acked = ValidateComposerDraft(ackedDraft, strictGov);
    expect(acked.CanSend).toBe(true);

    const replySub = BuildReplySubmission(ackedDraft, acked);
    expect(replySub.Recipients).toEqual([]);
    expect(replySub.ExpectedAudienceHash).toBe('hmac-teams-group-1');
    expect(replySub.ExternalAcknowledged).toBe(true);

    // ServerRequiresExternalConfirmation forces confirmation even when local draft.To is empty
    const emptyChatDraft = {
      ...draft,
      To: [],
      BodyPlainText: 'Hello',
      ExternalAcknowledged: false,
      ServerRequiresExternalConfirmation: true,
    };
    const forcedConfirm = ValidateComposerDraft(emptyChatDraft, {
      EffectivePolicy: { ...CreateFailClosedGovernancePolicy(), InternalDomains: [], RequireExternalSendConfirm: false },
      LockedByTier: {},
      AppliedPolicyIDs: [],
    });
    expect(forcedConfirm.HasExternalRecipients).toBe(true);
    expect(forcedConfirm.RequiresExternalAck).toBe(true);
    expect(forcedConfirm.CanSend).toBe(false);

    // R2-H2 + R2-M8: NormalizeRecipientClassification normalizes legacy same-domain IsExternal=true,
    // and BuildSendDraftSubmission preserves external classification even when passed cloned recipient objects!
    const normalizedLegacy = NormalizeRecipientClassification(
      [
        { Name: 'Marco', Address: 'marco@cheese-federation.org', Role: 'To', IsExternal: true },
        { Name: 'Partner', Address: 'partner@outside.io', Role: 'CC', IsExternal: true },
      ],
      [],
      'claire@cheese-federation.org',
      false,
    );
    expect(normalizedLegacy[0]?.IsExternal).toBe(false);
    expect(normalizedLegacy[1]?.IsExternal).toBe(true);

    const draftForClone = {
      Mode: 'compose' as const,
      AccountID: 'acct-1',
      AccountAddress: 'claire@cheese-federation.org',
      ThreadID: null,
      To: [{ Name: 'Partner', Address: 'partner@outside.io', Role: 'To' as const, IsExternal: true }],
      CC: [],
      BCC: [],
      Subject: 'Hello',
      BodyPlainText: 'Body',
      Attachments: [],
      ExternalAcknowledged: true,
      IsDraftingAI: false,
      ServerAudienceHash: 'hmac-ext-1',
      SourceDraftMessageID: 'draft-clone-1',
    };
    const origVal = ValidateComposerDraft(draftForClone, strictGov);
    const clonedDraft = {
      ...draftForClone,
      To: draftForClone.To.map((r) => ({ ...r })),
    };
    const clonedSub = BuildSendDraftSubmission(clonedDraft, origVal);
    expect(clonedSub.Recipients[0]?.IsExternal).toBe(true);

    // R2-M9: Outbound-only thread containing only a Queued message does NOT pre-populate reply recipients!
    const queuedOnlyThread = makeThread({
      SenderName: 'Claire Dubois',
      SenderAddress: 'claire@cheese-federation.org',
      Participants: [],
      Messages: [
        {
          ID: 'msg-queued-only',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Outbound',
          OutboxState: 'Queued',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          Recipients: [{ Name: 'Outside', Address: 'queued@outside.io', Role: 'To', IsExternal: true }],
          Subject: 'Queued outbound',
          BodyPlainText: 'Pending undo window',
          SentOrReceivedAt: '2026-12-28T16:00:00Z',
          IsExternalAudience: true,
          Attachments: [],
          EntityReferences: [],
        },
      ],
    });
    expect(IsEligibleReplyAnchorMessage(queuedOnlyThread.Messages[0]!)).toBe(false);
    const queuedReplyDraft = CreateThreadReplyDraft(
      queuedOnlyThread,
      'reply',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(queuedReplyDraft.To).toHaveLength(0);
    expect(queuedReplyDraft.CC).toHaveLength(0);

    // R3-H8 + R3-M8 + R4-L1: Historical BCC recipients are NEVER promoted into Reply/Reply All,
    // and address-only wire recipients parsed without `Name` never throw TypeError!
    const parsedWireRecipients: InboxParticipantModel[] = JSON.parse(
      JSON.stringify([
        { Address: 'visible@cheese-federation.org', Role: 'To', IsExternal: false },
        { Name: 'Hidden Exec', Address: 'secret@outside.io', Role: 'BCC', IsExternal: true },
      ]),
    );
    const bccAndNamelessThread = makeThread({
      SenderName: 'Claire Dubois',
      SenderAddress: 'claire@cheese-federation.org',
      Participants: [],
      Messages: [
        {
          ID: 'msg-outbound-bcc',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Outbound',
          OutboxState: 'Sent',
          SenderName: 'Claire Dubois',
          SenderAddress: 'claire@cheese-federation.org',
          Recipients: parsedWireRecipients,
          Subject: 'Outbound with BCC',
          BodyPlainText: 'Initial note',
          SentOrReceivedAt: '2026-12-28T16:00:00Z',
          IsExternalAudience: true,
          Attachments: [],
          EntityReferences: [],
        },
      ],
    });
    const safeReply = CreateThreadReplyDraft(
      bccAndNamelessThread,
      'replyAll',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(safeReply.To.map((r) => r.Address)).toEqual(['visible@cheese-federation.org']);
    expect(safeReply.To[0]?.Name).toBe('visible@cheese-federation.org');
    expect(safeReply.CC).toHaveLength(0);
    expect(safeReply.BCC).toHaveLength(0);

    // R4-H13: Historical participant visible in an earlier message who was BCC on the latest anchor
    // MUST NEVER be reintroduced into Reply All as visible CC!
    const historicalBccThread = makeThread({
      SenderName: 'Claire Dubois',
      SenderAddress: 'claire@cheese-federation.org',
      Participants: [
        { Name: 'Alice', Address: 'alice@partner.org', Role: 'To', IsExternal: true },
        { Name: 'Bob', Address: 'bob@outside.io', Role: 'To', IsExternal: true },
      ],
      Messages: [
        {
          ID: 'msg-1',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Inbound',
          OutboxState: 'None',
          SenderName: 'Alice',
          SenderAddress: 'alice@partner.org',
          Recipients: [
            { Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
            { Name: 'Bob', Address: 'bob@outside.io', Role: 'CC', IsExternal: true },
          ],
          Subject: 'Negotiation',
          BodyPlainText: 'First round',
          SentOrReceivedAt: '2026-12-28T15:00:00Z',
          IsExternalAudience: true,
          Attachments: [],
          EntityReferences: [],
        },
        {
          ID: 'msg-2',
          ThreadID: 'thread-1',
          MessageKind: 'Reply',
          Direction: 'Inbound',
          OutboxState: 'None',
          SenderName: 'Alice',
          SenderAddress: 'alice@partner.org',
          Recipients: [
            { Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
            { Name: 'Bob', Address: 'bob@outside.io', Role: 'BCC', IsExternal: true },
          ],
          Subject: 'Re: Negotiation',
          BodyPlainText: 'Moved Bob to BCC on latest inbound',
          SentOrReceivedAt: '2026-12-28T16:00:00Z',
          IsExternalAudience: true,
          Attachments: [],
          EntityReferences: [],
        },
      ],
    });
    const noBccLeak = CreateThreadReplyDraft(
      historicalBccThread,
      'replyAll',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(noBccLeak.To.map((r) => r.Address)).toEqual(['alice@partner.org']);
    expect(noBccLeak.CC.map((r) => r.Address)).toEqual([]);
    expect(noBccLeak.BCC.map((r) => r.Address)).toEqual([]);

    // R4-M4: CC-only outbound anchor MUST stay CC (matching server BuildCanonicalReplyAudience), not promote to To!
    const ccOnlyAnchorThread = makeThread({
      SenderName: 'Claire Dubois',
      SenderAddress: 'claire@cheese-federation.org',
      Participants: [],
      Messages: [
        {
          ID: 'msg-cc-only',
          ThreadID: 'thread-1',
          MessageKind: 'Original',
          Direction: 'Outbound',
          OutboxState: 'Sent',
          SenderName: 'Claire',
          SenderAddress: 'claire@cheese-federation.org',
          Recipients: [{ Name: 'Watcher', Address: 'watcher@partner.org', Role: 'CC', IsExternal: true }],
          Subject: 'CC Only',
          BodyPlainText: 'FYI',
          SentOrReceivedAt: '2026-12-28T16:00:00Z',
          IsExternalAudience: true,
          Attachments: [],
          EntityReferences: [],
        },
      ],
    });
    const ccReply = CreateThreadReplyDraft(
      ccOnlyAnchorThread,
      'reply',
      'claire@cheese-federation.org',
      'claire@cheese-federation.org',
    );
    expect(ccReply.To).toHaveLength(0);
    expect(ccReply.CC.map((r) => r.Address)).toEqual(['watcher@partner.org']);

    // R4-H11: Chat thread with server-authoritative AudienceRecipients retains every verified member
    // (including a login-matching distinct participant or unnamed UUID), while legacy fallback clears
    // ServerAudienceHash if filtering drops a candidate!
    const teamsWithAuthoritative = makeThread({
      ChannelShape: 'Conversation',
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      AudienceHash: 'hmac-auth-1',
      AudienceRecipients: [
        { Name: '', Address: '11111111-1111-4111-8111-111111111111', Role: 'To', IsExternal: true },
        { Name: 'Shared Login', Address: 'login@company.org', Role: 'To', IsExternal: false },
      ],
      Participants: [],
      Messages: [],
    });
    const authDraft = CreateThreadReplyDraft(
      teamsWithAuthoritative,
      'reply',
      'login@company.org',
      'shared-inbox@company.org',
    );
    expect(authDraft.ServerAudienceHash).toBe('hmac-auth-1');
    expect(authDraft.To).toHaveLength(2);

    const teamsLegacyDropped = makeThread({
      ChannelShape: 'Conversation',
      ChannelDriverClass: 'TeamsDelegatedChat',
      SourceChannelKind: 'Teams',
      AudienceHash: 'hmac-stale-1',
      Participants: [
        { Name: '', Address: '11111111-1111-4111-8111-111111111111', Role: 'To', IsExternal: true },
        { Name: 'Sam', Address: 'sam@company.org', Role: 'To', IsExternal: false },
      ],
      Messages: [],
    });
    const droppedDraft = CreateThreadReplyDraft(
      teamsLegacyDropped,
      'reply',
      'alex@company.org',
      'alex@company.org',
    );
    expect(droppedDraft.ServerAudienceHash).toBeNull();

    // R5-H9: Chat draft flagged with ServerRequiresAudienceVerification blocks send without a
    // verified ServerAudienceHash when no live preview callback is available, and unblocks once verified!
    const govWithConfirm: InboxEffectiveGovernanceState = {
      EffectivePolicy: {
        AllowInternalAutoSend: true,
        AllowExternalAutoSend: false,
        RequireApprovalForExternal: false,
        RequireExternalSendConfirm: true,
        AllowAgentDrafting: true,
        EnableAITriage: true,
        UndoWindowSeconds: 0,
        MaxAutoSendsPerHour: 10,
        BodyRetentionDays: 90,
        InternalDomains: ['company.org'],
      },
      LockedByTier: {},
      AppliedPolicyIDs: [],
    };
    const blockedChat = ValidateComposerDraft(
      {
        ...authDraft,
        BodyPlainText: 'Retry without preview',
        ServerAudienceHash: null,
        ServerRequiresAudienceVerification: true,
        ExternalAcknowledged: true,
      },
      govWithConfirm,
      { CanRefreshAudiencePreview: false },
    );
    expect(blockedChat.CanSend).toBe(false);
    expect(blockedChat.BlockingReason).toMatch(/refresh chat recipients/i);

    const verifiedChat = ValidateComposerDraft(
      {
        ...authDraft,
        BodyPlainText: 'Retry with verified hash',
        ServerAudienceHash: 'hmac-fresh-verified',
        ServerRequiresAudienceVerification: false,
        ExternalAcknowledged: true,
      },
      govWithConfirm,
      { CanRefreshAudiencePreview: false },
    );
    expect(verifiedChat.CanSend).toBe(true);

    // R5-H12: ComputeInboxThreadSummaryFingerprint changes when AudienceRecipients changes!
    const fpA = ComputeInboxThreadSummaryFingerprint(teamsWithAuthoritative);
    const fpB = ComputeInboxThreadSummaryFingerprint({
      ...teamsWithAuthoritative,
      AudienceRecipients: [
        { Name: 'Different Peer', Address: 'other@outside.io', Role: 'To', IsExternal: true },
      ],
    });
    expect(fpA).not.toBe(fpB);
  });
});
