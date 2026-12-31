import { describe, expect, it } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import { BuildInboxAgentContext } from '../Inbox/inbox-agent-context';

describe('BuildInboxAgentContext', () => {
  it('publishes only read-only counts and navigation state without message bodies or credentials', () => {
    const data: InboxWorkspaceData = {
      ChannelTypes: [
        {
          ID: 'ch-1',
          Name: 'Outlook',
          DisplayName: 'Outlook',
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
      ],
      Accounts: [],
      Threads: [
        {
          ID: 't-1',
          AccountID: 'a-1',
          ChannelTypeID: 'ch-1',
          ChannelDisplayName: 'Outlook',
          ChannelDriverClass: 'OutlookGraph',
          ChannelCategory: 'FirstParty',
          ChannelShape: 'Mail',
          Subject: 'Confidential Subject',
          Snippet: 'Secret body snippet',
          SenderName: 'Alice',
          SenderAddress: 'alice@example.com',
          Participants: [],
          LastActivityAt: '2026-12-25T10:00:00.000Z',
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
          EntityLinks: [],
          Messages: [],
        },
      ],
      Rules: [],
      Governance: {
        EffectivePolicy: CreateFailClosedGovernancePolicy(),
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
    };

    const ctx = BuildInboxAgentContext('needsReply', 'ch-1', 't-1', data);
    expect(ctx).toEqual({
      WorkspaceMode: 'inbox',
      SchedulingSubView: null,
      ActiveView: 'needsReply',
      ActiveChannelID: 'ch-1',
      SelectedThreadID: 't-1',
      ConnectedAccountCount: 0,
      ChannelTypeCount: 1,
      TotalThreadCount: 1,
      UnreadThreadCount: 1,
      RuleCount: 0,
      ActiveAgentSlotCount: 0,
    });
    const schedCtx = BuildInboxAgentContext('needsReply', 'ch-1', 't-1', data, { Open: true, SubView: 'booking' });
    expect(schedCtx.WorkspaceMode).toBe('scheduling');
    expect(schedCtx.SchedulingSubView).toBe('booking');
    expect(schedCtx.SelectedThreadID).toBeNull();
    expect(schedCtx.ActiveChannelID).toBeNull();
    expect(JSON.stringify(ctx)).not.toContain('Secret body snippet');
  });
});
