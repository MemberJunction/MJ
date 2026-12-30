import { describe, expect, it } from 'vitest';
import {
  CollectBulkTagStates,
  CreateEmptyMultiSelectState,
  EvaluateBulkActionEligibility,
  FormatBulkActionFeedback,
  IsThreadMultiSelected,
  PruneMultiSelectState,
  ResolveChannelCapabilities,
  ResolveContextMenuTargetThreads,
  SelectAllVisibleThreads,
  SelectThreadRange,
  SummarizeBulkThreadSelection,
  ToggleThreadMultiSelect,
  type InboxChannelTypeModel,
  type InboxThreadModel,
} from '../index.js';

function makeThread(overrides: Partial<InboxThreadModel> & { ID: string }): InboxThreadModel {
  return {
    AccountID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: `Subject ${overrides.ID}`,
    Snippet: 'Sample synthetic ICF message snippet',
    SenderName: 'Claire Dubois',
    SenderAddress: 'claire@cheese-federation.org',
    Participants: [],
    LastActivityAt: '2026-12-28T10:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [],
    ...overrides,
  };
}

const CHANNEL_TYPES: InboxChannelTypeModel[] = [
  {
    ID: 'ch-outlook',
    Name: 'Outlook',
    DisplayName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    AuthMode: 'OAuth2',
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
  {
    ID: 'ch-teams',
    Name: 'Teams',
    DisplayName: 'Teams',
    DriverClass: 'TeamsDelegatedChat',
    Category: 'FirstParty',
    AuthMode: 'OAuth2',
    Icon: 'fa-solid fa-comments',
    IsActive: true,
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'chat-stream',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  },
  {
    ID: 'ch-sms',
    Name: 'SMS',
    DisplayName: 'SMS Gateway',
    DriverClass: 'SmsGateway',
    Category: 'Custom',
    AuthMode: 'ApiKey',
    Icon: 'fa-solid fa-comment-sms',
    IsActive: true,
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'chat-stream',
      SupportsRichHtml: false,
      SupportsArchive: false,
      SupportsTags: false,
      SupportsThreads: false,
      SupportsAttachments: false,
      ReadStateMode: 'LocalOnly',
      CachePolicy: 'NoCache',
      ExternalAudienceAware: true,
    },
  },
];

describe('L0 Multi-Select & Cross-Provider Bulk Action Engine', () => {
  const t1 = makeThread({ ID: 'AAA-1', IsRead: false, Tags: ['Urgent', 'ICF'] });
  const t2 = makeThread({
    ID: 'bbb-2',
    ChannelTypeID: 'ch-teams',
    ChannelDisplayName: 'Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    IsRead: true,
    IsStarred: true,
    Tags: ['ICF'],
  });
  const t3 = makeThread({
    ID: 'CCC-3',
    ChannelTypeID: 'ch-sms',
    ChannelDisplayName: 'SMS Gateway',
    ChannelDriverClass: 'SmsGateway',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'SMS',
    IsRead: false,
    Status: 'Archived',
    Tags: [],
  });
  const visible = [t1, t2, t3];

  it('toggles, range-selects (case-insensitive UUIDs), selects all visible, and prunes hidden rows', () => {
    let state = CreateEmptyMultiSelectState();
    state = ToggleThreadMultiSelect(state, 'aaa-1');
    expect(IsThreadMultiSelected(state, 'AAA-1')).toBe(true);
    expect(state.AnchorThreadID).toBe('aaa-1');

    // Shift+Click range from AAA-1 to CCC-3 selects all 3
    state = SelectThreadRange(state, visible, 'ccc-3');
    expect(state.SelectedIDs).toEqual(['AAA-1', 'bbb-2', 'CCC-3']);

    // Toggle middle thread off
    state = ToggleThreadMultiSelect(state, 'BBB-2');
    expect(state.SelectedIDs).toEqual(['AAA-1', 'CCC-3']);

    // Select all visible
    state = SelectAllVisibleThreads(visible);
    expect(state.SelectedIDs).toEqual(['AAA-1', 'bbb-2', 'CCC-3']);

    // Prune drops rows removed from visible stream
    const pruned = PruneMultiSelectState(state, [t1, t2]);
    expect(pruned.SelectedIDs).toEqual(['AAA-1', 'bbb-2']);
  });

  it('resolves right-click targets: full selection when inside selection, single thread when outside', () => {
    expect(ResolveContextMenuTargetThreads(t2, [t1, t2]).map((t) => t.ID)).toEqual(['AAA-1', 'bbb-2']);
    expect(ResolveContextMenuTargetThreads(t3, [t1, t2]).map((t) => t.ID)).toEqual(['CCC-3']);
    expect(ResolveContextMenuTargetThreads(t1, [t1]).map((t) => t.ID)).toEqual(['AAA-1']);
  });

  it('summarizes heterogeneous selections and evaluates per-provider capability eligibility gracefully', () => {
    const summary = SummarizeBulkThreadSelection(visible);
    expect(summary.Count).toBe(3);
    expect(summary.IsHeterogeneous).toBe(true);
    expect(summary.ProviderNames).toEqual(['Outlook', 'Teams', 'SMS Gateway']);
    expect(summary.UnreadCount).toBe(2);
    expect(summary.ReadCount).toBe(1);
    expect(summary.ArchivedCount).toBe(1);
    expect(summary.NonArchivedCount).toBe(2);
    expect(summary.StarredCount).toBe(1);
    expect(summary.UnstarredCount).toBe(2);

    // Partial provider support: SMS has SupportsArchive: false
    const archiveElig = EvaluateBulkActionEligibility(visible, 'Archive', CHANNEL_TYPES);
    expect(archiveElig.CanExecute).toBe(true);
    expect(archiveElig.EligibleThreads.map((t) => t.ID)).toEqual(['AAA-1', 'bbb-2']);
    expect(archiveElig.UnsupportedThreads.map((t) => t.ID)).toEqual(['CCC-3']);
    expect(archiveElig.PartialSupportNote).toContain('2 of 3');
    expect(archiveElig.PartialSupportNote).toContain('SMS Gateway');

    // Fully unsupported when only SMS is selected
    const smsOnlyArchive = EvaluateBulkActionEligibility([t3], 'Archive', CHANNEL_TYPES);
    expect(smsOnlyArchive.CanExecute).toBe(false);
    expect(smsOnlyArchive.DisabledReason).toContain('SMS Gateway');

    // Tagging disabled when workspace has no tag handler
    const noTagHandler = EvaluateBulkActionEligibility([t1, t2], 'AddTag', CHANNEL_TYPES, {
      HasTagHandler: false,
    });
    expect(noTagHandler.CanExecute).toBe(false);
  });

  it('computes bulk tag coverage states and formats full, partial-support, and failure feedback', () => {
    const tagStates = CollectBulkTagStates([t1, t2], ['ICF', 'Urgent', 'Jury']);
    expect(tagStates).toEqual([
      { Tag: 'ICF', AppliedCount: 2, TotalCount: 2, Coverage: 'all' },
      { Tag: 'Jury', AppliedCount: 0, TotalCount: 2, Coverage: 'none' },
      { Tag: 'Urgent', AppliedCount: 1, TotalCount: 2, Coverage: 'some' },
    ]);

    expect(
      FormatBulkActionFeedback({
        Action: 'Archive',
        TotalRequested: 3,
        SucceededCount: 2,
        FailedCount: 0,
        SkippedUnsupportedCount: 1,
        SkippedNoOpCount: 0,
        Errors: [],
      }),
    ).toEqual({
      Message: 'Archived 2 threads (1 unsupported).',
      Tone: 'info',
    });

    expect(
      FormatBulkActionFeedback({
        Action: 'MarkRead',
        TotalRequested: 4,
        SucceededCount: 3,
        FailedCount: 1,
        SkippedUnsupportedCount: 0,
        SkippedNoOpCount: 0,
        Errors: ['Timeout'],
      }),
    ).toEqual({
      Message: 'Marked 3 threads as read (1 failed).',
      Tone: 'warning',
    });

    expect(
      FormatBulkActionFeedback({
        Action: 'AddTag',
        TotalRequested: 2,
        SucceededCount: 0,
        FailedCount: 2,
        SkippedUnsupportedCount: 0,
        SkippedNoOpCount: 0,
        Tag: 'VIP',
        Errors: ['Permission denied'],
      }),
    ).toEqual({
      Message: 'Could not add tag 2 threads: Permission denied',
      Tone: 'error',
    });
  });

  it('derives SupportsRichFormatting strictly from provider capability metadata', () => {
    expect(ResolveChannelCapabilities({ SupportsRichHtml: true }).SupportsRichFormatting).toBe(true);
    expect(ResolveChannelCapabilities({ SupportsRichHtml: false }).SupportsRichFormatting).toBe(false);
    expect(
      ResolveChannelCapabilities({ SupportsRichHtml: true, SupportsRichFormatting: false })
        .SupportsRichFormatting,
    ).toBe(false);
  });
});
