/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuildThreadAvatarElement,
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  ResolveSafeThreadIconUrl,
} from '../index.js';
import {
  ComputeInboxThreadRowFingerprint,
  ComputeInboxThreadSummaryFingerprint,
} from '../../engines/fingerprint.engine.js';
import type { InboxThreadModel } from '../../types/inbox-models.js';

const TEAM_LOGO_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const GROUP_CHAT_LOGO_URL = 'https://cdn.northstar.example/mj-dev-core-logo.png';

function makeTeamsChannelThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-teams-ch-1',
    AccountID: 'acct-teams-ch-1',
    ChannelTypeID: 'ct-teams-ch-1',
    ChannelDisplayName: 'Teams Channels',
    ChannelDriverClass: 'TeamsDelegatedChannels',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'channel-threaded',
      SupportedReplyModes: ['reply'],
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'LocalOnly',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
    ContainerName: 'Northstar Industrial',
    SubContainerName: 'Engineering',
    Subject: 'Release 6.3 Launch Checklist',
    Snippet: 'All integration checks passed.',
    SenderName: 'Matt Johnson',
    SenderAddress: 'matt@northstar.example',
    Participants: [
      { Name: 'Matt Johnson', Address: 'matt@northstar.example', IsExternal: false },
      { Name: 'Caitlin Brooks', Address: 'caitlin@northstar.example', IsExternal: false },
    ],
    LastActivityAt: '2027-01-01T18:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 2,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    AttachmentCount: 0,
    MessageCount: 2,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: 'msg-ch-1',
        ThreadID: 'thr-teams-ch-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Matt Johnson',
        SenderAddress: 'matt@northstar.example',
        Recipients: [],
        Subject: 'Release 6.3 Launch Checklist',
        BodyPlainText: 'All integration checks passed.',
        BodyHTML: null,
        SentOrReceivedAt: '2027-01-01T18:00:00.000Z',
        IsExternalAudience: false,
        Attachments: [],
      },
    ],
    IsHydrated: true,
    ...overrides,
  };
}

function makeTeamsGroupChatThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ...makeTeamsChannelThread(),
    ID: 'thr-teams-grp-1',
    AccountID: 'acct-teams-chat-1',
    ChannelTypeID: 'ct-teams-chat-1',
    ChannelDisplayName: 'Teams Messages',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ContainerName: null,
    SubContainerName: null,
    Subject: 'MJ Dev (Core)',
    Capabilities: {
      Shape: 'Conversation',
      ConversationModel: 'chat-stream',
      SupportedReplyModes: ['reply'],
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: false,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
    Participants: [
      { Name: 'Alex', Address: 'alex.morgan@northstar.example', IsSelf: true, IsExternal: false },
      { Name: 'Matt Johnson', Address: 'matt@northstar.example', IsExternal: false },
      { Name: 'Caitlin Brooks', Address: 'caitlin@northstar.example', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@northstar.example', IsExternal: false },
    ],
    ...overrides,
  };
}

describe('Teams custom icon/logo treatment in L0/L1 inbox-core (list rows + detail headers)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('ResolveSafeThreadIconUrl accepts ChannelIconUrl and ThreadAvatarUrl independently while rejecting unsafe URLs', () => {
    expect(ResolveSafeThreadIconUrl({ ChannelIconUrl: TEAM_LOGO_DATA_URL })).toBe(TEAM_LOGO_DATA_URL);
    expect(ResolveSafeThreadIconUrl({ ThreadAvatarUrl: GROUP_CHAT_LOGO_URL })).toBe(GROUP_CHAT_LOGO_URL);
    // Unsafe or empty ChannelIconUrl must fall back cleanly to valid ThreadAvatarUrl
    expect(ResolveSafeThreadIconUrl({ ChannelIconUrl: '', ThreadAvatarUrl: GROUP_CHAT_LOGO_URL })).toBe(GROUP_CHAT_LOGO_URL);
    expect(ResolveSafeThreadIconUrl({ ChannelIconUrl: 'javascript:alert(1)', ThreadAvatarUrl: GROUP_CHAT_LOGO_URL })).toBe(GROUP_CHAT_LOGO_URL);
    expect(ResolveSafeThreadIconUrl({ ChannelIconUrl: 'javascript:alert(1)' })).toBeNull();
    expect(ResolveSafeThreadIconUrl({ ThreadAvatarUrl: 'http://insecure.example/icon.png' })).toBeNull();
  });

  it('renders custom Team icon ONCE in Teams Channel list row avatar and ONCE in detail header, falling back cleanly when absent', () => {
    const withIcon = makeTeamsChannelThread({
      ChannelIconUrl: TEAM_LOGO_DATA_URL,
      ThreadAvatarUrl: TEAM_LOGO_DATA_URL,
    });
    const withoutIcon = makeTeamsChannelThread({
      ID: 'thr-teams-ch-2',
      ChannelIconUrl: null,
      ThreadAvatarUrl: null,
    });

    const listHost = document.createElement('div');
    document.body.appendChild(listHost);
    const listCtrl = new MJInboxThreadListController({
      Threads: [withIcon, withoutIcon],
      ActiveView: 'inbox',
      SelectedThreadID: withIcon.ID,
      UnreadOnly: false,
      Density: 'comfortable',
    });
    listCtrl.Mount(listHost);

    // Channel row WITH custom icon renders custom logo ONCE (in the row avatar slot, not duplicated in eyebrow)
    const iconRow = listHost.querySelector(`[data-testid="inbox-thread-row-${withIcon.ID}"]`);
    expect(iconRow?.querySelector('[data-testid="inbox-channel-eyebrow-icon"]')).toBeNull();
    expect(
      iconRow?.querySelector('[data-testid="inbox-thread-channel-icon-avatar"] img')?.getAttribute('src'),
    ).toBe(TEAM_LOGO_DATA_URL);

    // Channel row WITHOUT custom icon falls back cleanly to author avatar + vendor icon
    const fallbackRow = listHost.querySelector(`[data-testid="inbox-thread-row-${withoutIcon.ID}"]`);
    expect(fallbackRow?.querySelector('[data-testid="inbox-thread-channel-icon-avatar"]')).toBeNull();
    expect(fallbackRow?.querySelector('.mj-inbox-channel-author-avatar')).not.toBeNull();

    // Detail header WITH custom icon renders custom logo ONCE (in header title group, not duplicated in breadcrumb)
    const detailHost = document.createElement('div');
    document.body.appendChild(detailHost);
    const detailCtrl = new MJInboxThreadDetailController({
      Thread: withIcon,
    });
    detailCtrl.Mount(detailHost);
    expect(detailHost.querySelector('[data-testid="inbox-channel-breadcrumb-icon"]')).toBeNull();
    expect(
      detailHost.querySelector('[data-testid="inbox-thread-channel-icon-avatar"] img')?.getAttribute('src'),
    ).toBe(TEAM_LOGO_DATA_URL);

    // Switching to channel thread without icon removes custom logo and renders vendor icon
    detailCtrl.Update({ Thread: withoutIcon });
    expect(detailHost.querySelector('[data-testid="inbox-thread-channel-icon-avatar"]')).toBeNull();

    listCtrl.Destroy();
    detailCtrl.Destroy();
  });

  it('renders custom Group Chat icon via ThreadAvatarUrl in BOTH list row and chat detail header, and falls back to composite avatar on image error', () => {
    const groupWithIcon = makeTeamsGroupChatThread({
      ThreadAvatarUrl: GROUP_CHAT_LOGO_URL,
    });

    const listHost = document.createElement('div');
    document.body.appendChild(listHost);
    const listCtrl = new MJInboxThreadListController({
      Threads: [groupWithIcon],
      ActiveView: 'inbox',
      SelectedThreadID: groupWithIcon.ID,
      UnreadOnly: false,
      Density: 'comfortable',
      CurrentUserAddresses: ['alex.morgan@northstar.example'],
    });
    listCtrl.Mount(listHost);

    const rowImg = listHost.querySelector<HTMLImageElement>(
      `[data-testid="inbox-thread-row-${groupWithIcon.ID}"] [data-testid="inbox-thread-channel-icon-avatar"] img`,
    );
    expect(rowImg?.getAttribute('src')).toBe(GROUP_CHAT_LOGO_URL);

    const detailHost = document.createElement('div');
    document.body.appendChild(detailHost);
    const detailCtrl = new MJInboxThreadDetailController({
      Thread: groupWithIcon,
      CurrentUserAddress: 'alex.morgan@northstar.example',
    });
    detailCtrl.Mount(detailHost);

    const headerImg = detailHost.querySelector<HTMLImageElement>(
      '[data-testid="inbox-thread-channel-icon-avatar"] img',
    );
    expect(headerImg?.getAttribute('src')).toBe(GROUP_CHAT_LOGO_URL);

    // Broken image error falls back seamlessly to multi-participant composite avatar
    const directHost = document.createElement('div');
    document.body.appendChild(directHost);
    const avatarEl = BuildThreadAvatarElement(document, groupWithIcon, undefined, {
      CurrentUserAddresses: ['alex.morgan@northstar.example'],
      Size: 'list',
    });
    directHost.appendChild(avatarEl);
    const img = directHost.querySelector('img');
    img?.dispatchEvent(new Event('error'));
    expect(directHost.querySelector('[data-testid="inbox-composite-avatar"]')).not.toBeNull();
    expect(directHost.querySelector('[data-testid="inbox-thread-channel-icon-avatar"]')).toBeNull();

    listCtrl.Destroy();
    detailCtrl.Destroy();
  });

  it('includes ChannelIconUrl and ThreadAvatarUrl in row and summary fingerprints so icon updates trigger DOM reconciliation', () => {
    const base = makeTeamsChannelThread({ ChannelIconUrl: null, ThreadAvatarUrl: null });
    const withIcon = makeTeamsChannelThread({
      ChannelIconUrl: TEAM_LOGO_DATA_URL,
      ThreadAvatarUrl: TEAM_LOGO_DATA_URL,
    });
    expect(ComputeInboxThreadRowFingerprint(base)).not.toBe(ComputeInboxThreadRowFingerprint(withIcon));
    expect(ComputeInboxThreadSummaryFingerprint(base)).not.toBe(ComputeInboxThreadSummaryFingerprint(withIcon));
  });
});
