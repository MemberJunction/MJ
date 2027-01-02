import { describe, expect, it } from 'vitest';
import {
  ComputeInboxThreadRowFingerprint,
  ComputeInboxThreadSummaryFingerprint,
  ExtractChannelContainerMetadataFromJson,
  FormatProviderShortLabel,
  IsChannelThreadedModel,
  NormalizeChannelSubContainerName,
  ParseLegacyChannelSubject,
  ResolveChannelCapabilities,
  ResolveThreadChannelContext,
  type InboxChannelTypeModel,
  type InboxThreadModel,
} from '../index.js';

function makeChannelThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thread-ch-1',
    AccountID: 'acct-1',
    ChannelTypeID: 'ct-teams-channels',
    ChannelDisplayName: 'Teams Channels',
    ChannelDriverClass: 'TeamsDelegatedChannels',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'channel-threaded',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'SourceToMJ',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
    Subject: 'Pretty incredible - NVIDIA SceneEverything',
    Snippet: 'Check out this live demo from SIGGRAPH',
    SenderName: 'Alex Morgan',
    SenderAddress: 'alex.morgan@northstar.example',
    Participants: [],
    LastActivityAt: '2027-01-01T12:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 2,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 3,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [],
    ...overrides,
  };
}

describe('channel-context.engine', () => {
  it('normalizes sub-container names by stripping leading hash prefixes', () => {
    expect(NormalizeChannelSubContainerName('#General')).toBe('General');
    expect(NormalizeChannelSubContainerName('##product-design')).toBe('product-design');
    expect(NormalizeChannelSubContainerName('  Engineering  ')).toBe('Engineering');
    expect(NormalizeChannelSubContainerName('###')).toBeNull();
    expect(NormalizeChannelSubContainerName(null)).toBeNull();
  });

  it('parses legacy (Team / #Channel) and (#Channel) subjects without breaking normal parenthetical titles', () => {
    expect(
      ParseLegacyChannelSubject('Pretty incredible - NVIDIA SceneEverything (Northstar Industrial / #General)'),
    ).toEqual({
      CleanSubject: 'Pretty incredible - NVIDIA SceneEverything',
      ContainerName: 'Northstar Industrial',
      SubContainerName: 'General',
    });

    expect(
      ParseLegacyChannelSubject('Pretty incredible (v2) (Northstar Industrial / #AI Research)'),
    ).toEqual({
      CleanSubject: 'Pretty incredible (v2)',
      ContainerName: 'Northstar Industrial',
      SubContainerName: 'AI Research',
    });

    expect(ParseLegacyChannelSubject('Quarterly Review (#Announcements)')).toEqual({
      CleanSubject: 'Quarterly Review',
      ContainerName: null,
      SubContainerName: 'Announcements',
    });

    expect(ParseLegacyChannelSubject('Northstar Industrial / #General')).toEqual({
      CleanSubject: '',
      ContainerName: 'Northstar Industrial',
      SubContainerName: 'General',
    });

    expect(ParseLegacyChannelSubject('#general')).toEqual({
      CleanSubject: '',
      ContainerName: null,
      SubContainerName: 'general',
    });

    // Normal parenthetical text and ordinary prose MUST NOT be stripped (Opus H1 regression tests)
    expect(ParseLegacyChannelSubject('Q3 Budget (Draft)')).toEqual({
      CleanSubject: 'Q3 Budget (Draft)',
      ContainerName: null,
      SubContainerName: null,
    });
    expect(ParseLegacyChannelSubject('Fix login bug (#1234)')).toEqual({
      CleanSubject: 'Fix login bug (#1234)',
      ContainerName: null,
      SubContainerName: null,
    });
    expect(ParseLegacyChannelSubject('#1 priority: ship the release')).toEqual({
      CleanSubject: '#1 priority: ship the release',
      ContainerName: null,
      SubContainerName: null,
    });
    expect(ParseLegacyChannelSubject('See docs/#setup for details')).toEqual({
      CleanSubject: 'See docs/#setup for details',
      ContainerName: null,
      SubContainerName: null,
    });
    expect(ParseLegacyChannelSubject('Compare A / #B options')).toEqual({
      CleanSubject: 'Compare A / #B options',
      ContainerName: null,
      SubContainerName: null,
    });
    expect(ParseLegacyChannelSubject('Teams: reorg plan')).toEqual({
      CleanSubject: 'Teams: reorg plan',
      ContainerName: null,
      SubContainerName: null,
    });
  });

  it('extracts strictly provider-agnostic container metadata from MetadataJSON', () => {
    const genericMeta = ExtractChannelContainerMetadataFromJson(
      JSON.stringify({
        containerName: 'Acme Workspace',
        subContainerName: '#launch-pad',
        containerDeepLinkUrl: 'https://chat.google.com/room/AAAA/1234',
      }),
    );
    expect(genericMeta).toEqual({
      ContainerName: 'Acme Workspace',
      SubContainerName: 'launch-pad',
      ContainerDeepLinkUrl: 'https://chat.google.com/room/AAAA/1234',
      ConversationModelOverride: null,
    });

    // Rejects unsafe non-https URLs
    const unsafeMeta = ExtractChannelContainerMetadataFromJson(
      JSON.stringify({
        containerName: 'Acme',
        subContainerName: 'general',
        containerDeepLinkUrl: 'javascript:alert(1)',
      }),
    );
    expect(unsafeMeta.ContainerDeepLinkUrl).toBeNull();

    // Explicit chat-stream / isDirectMessage classifies conversation as DM, not a channel
    const dmMeta = ExtractChannelContainerMetadataFromJson(
      JSON.stringify({
        conversationModel: 'chat-stream',
        isDirectMessage: true,
        channelName: 'D12345',
      }),
    );
    expect(dmMeta).toEqual({
      ContainerName: null,
      SubContainerName: null,
      ContainerDeepLinkUrl: null,
      ConversationModelOverride: 'chat-stream',
    });
  });

  it('never clobbers ordinary titles when structured container metadata is already present', () => {
    const withIssueNum = ResolveThreadChannelContext(
      makeChannelThread({
        Subject: 'Fix login bug (#1234)',
        ContainerName: 'Northstar Industrial',
        SubContainerName: 'General',
      }),
    );
    expect(withIssueNum.CleanSubject).toBe('Fix login bug (#1234)');
    expect(withIssueNum.ContainerName).toBe('Northstar Industrial');
    expect(withIssueNum.SubContainerName).toBe('General');

    const withHashProse = ResolveThreadChannelContext(
      makeChannelThread({
        Subject: '#1 priority: ship the release',
        ContainerName: 'Northstar Industrial',
        SubContainerName: 'General',
      }),
    );
    expect(withHashProse.CleanSubject).toBe('#1 priority: ship the release');
  });

  it('resolves structured channel metadata AND gracefully upgrades legacy DB rows without re-sync', () => {
    const structured = ResolveThreadChannelContext(
      makeChannelThread({
        ContainerName: 'Northstar Industrial',
        SubContainerName: 'General',
        ContainerDeepLinkUrl: 'https://teams.microsoft.com/l/message/19:gen/999',
      }),
    );
    expect(structured).toEqual({
      IsChannelThread: true,
      ContainerName: 'Northstar Industrial',
      SubContainerName: 'General',
      ChannelHashtagLabel: '#General',
      CleanSubject: 'Pretty incredible - NVIDIA SceneEverything',
      DeepLinkUrl: 'https://teams.microsoft.com/l/message/19:gen/999',
      ProviderShortLabel: 'Teams',
    });

    // Legacy already-synced row with NO structured ContainerName/SubContainerName
    const legacy = ResolveThreadChannelContext(
      makeChannelThread({
        Subject: 'Pretty incredible - NVIDIA SceneEverything (Northstar Industrial / #General)',
        ContainerName: null,
        SubContainerName: null,
        ContainerDeepLinkUrl: null,
      }),
    );
    expect(legacy).toEqual({
      IsChannelThread: true,
      ContainerName: 'Northstar Industrial',
      SubContainerName: 'General',
      ChannelHashtagLabel: '#General',
      CleanSubject: 'Pretty incredible - NVIDIA SceneEverything',
      DeepLinkUrl: null,
      ProviderShortLabel: 'Teams',
    });
  });

  it('normalizes channel-thread alias and derives provider short labels without hardcoding vendors', () => {
    const caps = ResolveChannelCapabilities({
      Shape: 'Conversation',
      ConversationModel: 'channel-thread' as never,
    });
    expect(caps.ConversationModel).toBe('channel-threaded');
    expect(IsChannelThreadedModel(caps)).toBe(true);

    expect(FormatProviderShortLabel('Teams Channels')).toBe('Teams');
    expect(FormatProviderShortLabel('Google Chat Spaces')).toBe('Google Chat');
    expect(FormatProviderShortLabel('Slack')).toBe('Slack');
    expect(FormatProviderShortLabel('MJ Collaboration')).toBe('MJ Collaboration');

    // Resolves via channelTypes when thread omits inline Capabilities
    const channelTypes: InboxChannelTypeModel[] = [
      {
        ID: 'ct-gchat',
        Name: 'GoogleChatSpaces',
        DisplayName: 'Google Chat Spaces',
        DriverClass: 'GoogleChatSpaces',
        Category: 'Custom',
        AuthMode: 'OAuth2',
        Icon: 'fa-solid fa-comments',
        IsActive: true,
        Capabilities: {
          Shape: 'Conversation',
          ConversationModel: 'channel-threaded',
          SupportsRichHtml: false,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'SourceToMJ',
          CachePolicy: 'EncryptedBodyCache',
          ExternalAudienceAware: true,
        },
      },
    ];
    const gchatCtx = ResolveThreadChannelContext(
      makeChannelThread({
        ChannelTypeID: 'ct-gchat',
        ChannelDisplayName: 'Google Chat Spaces',
        ChannelDriverClass: 'GoogleChatSpaces',
        Capabilities: null,
        Subject: 'Release Cutover',
        ContainerName: 'Engineering',
        SubContainerName: 'releases',
      }),
      channelTypes,
    );
    expect(gchatCtx.IsChannelThread).toBe(true);
    expect(gchatCtx.ProviderShortLabel).toBe('Google Chat');
    expect(gchatCtx.ChannelHashtagLabel).toBe('#releases');
  });

  it('invalidates row and summary fingerprints when structured container metadata changes', () => {
    const base = makeChannelThread({ ContainerName: 'Team A', SubContainerName: 'General' });
    const renamed = makeChannelThread({ ContainerName: 'Team A', SubContainerName: 'Announcements' });
    const withLink = makeChannelThread({
      ContainerName: 'Team A',
      SubContainerName: 'General',
      ContainerDeepLinkUrl: 'https://teams.microsoft.com/l/message/1',
    });

    expect(ComputeInboxThreadRowFingerprint(base)).not.toBe(
      ComputeInboxThreadRowFingerprint(renamed),
    );
    expect(ComputeInboxThreadSummaryFingerprint(base)).not.toBe(
      ComputeInboxThreadSummaryFingerprint(withLink),
    );
  });
});
