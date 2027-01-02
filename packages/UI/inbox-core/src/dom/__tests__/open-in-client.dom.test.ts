// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import type { InboxChannelTypeModel, InboxThreadModel } from '../../types/inbox-models.js';

const TEAMS_CHANNEL_TYPE: InboxChannelTypeModel = {
  ID: '89522004-0FD8-4189-AF52-1467BB84DC69',
  Name: 'TeamsDelegatedChannels',
  DisplayName: 'Teams Channels',
  DriverClass: 'TeamsDelegatedChannels',
  Category: 'FirstParty',
  AuthMode: 'OAuth Delegated',
  Icon: 'fa-solid fa-hashtag',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'LocalOnly',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
  },
  Configuration: {
    ClientOpenDriverClassKey: 'TeamsInboxClientOpenDriver',
    ClientOpenLabel: 'Teams',
    PreferNativeClient: true,
  },
};

function makeTeamsThread(): InboxThreadModel {
  return {
    ID: 'thread-teams-open-1',
    AccountID: 'acct-teams-1',
    ChannelTypeID: TEAMS_CHANNEL_TYPE.ID,
    ChannelDisplayName: 'Teams Channels',
    ChannelDriverClass: 'TeamsDelegatedChannels',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'Q1 Launch Coordination',
    Snippet: 'Final checklist ready for review',
    SenderName: 'Jordan Lee',
    SenderAddress: 'jordan@northstar.example',
    Participants: [],
    LastActivityAt: '2026-12-30T15:00:00.000Z',
    Status: 'Open',
    IsRead: true,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    ContainerName: 'Northstar Engineering',
    SubContainerName: 'Release',
    ContainerDeepLinkUrl: 'https://teams.microsoft.com/l/message/19:rel@thread.tacv2/555?groupId=team-42',
    WebUrl: 'https://teams.microsoft.com/l/message/19:rel@thread.tacv2/555?groupId=team-42',
    ProviderThreadID: 'teams-channel-team-42::19:rel@thread.tacv2::555',
    Capabilities: TEAMS_CHANNEL_TYPE.Capabilities,
    EntityLinks: [],
    IsHydrated: true,
    Messages: [
      {
        ID: 'msg-1',
        ThreadID: 'thread-teams-open-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Jordan Lee',
        SenderAddress: 'jordan@northstar.example',
        Recipients: [],
        Subject: 'Q1 Launch Coordination',
        BodyPlainText: 'Final checklist ready for review',
        SentOrReceivedAt: '2026-12-30T15:00:00.000Z',
        IsExternalAudience: false,
      },
    ],
  };
}

describe('MJInboxThreadDetailController "Open in <Provider>" split button & dropdown', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete (window as unknown as { mjDesktopBridge?: unknown }).mjDesktopBridge;
    vi.restoreAllMocks();
  });

  it('renders split button, opens dropdown with App / Browser / Copy Link, and dispatches via Electron bridge when present', async () => {
    const openExternalSpy = vi.fn(async (_url: string) => true);
    (window as unknown as { mjDesktopBridge?: unknown }).mjDesktopBridge = {
      DeepLinks: {
        OpenExternal: openExternalSpy,
      },
    };
    const writeTextSpy = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    });
    const notifyInfoSpy = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeTeamsThread(),
      ChannelTypes: [TEAMS_CHANNEL_TYPE],
      OnNotifyInfo: notifyInfoSpy,
    });
    ctrl.Mount(host);

    // Primary button clicks native msteams: URI through Electron preload bridge (zero browser prompt!)
    const primaryBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-btn"]');
    expect(primaryBtn?.textContent).toContain('Open in Teams');
    primaryBtn?.click();
    await Promise.resolve();
    expect(openExternalSpy).toHaveBeenCalledWith(
      'msteams:/l/message/19:rel@thread.tacv2/555?groupId=team-42',
    );

    // Caret opens dropdown with all 3 items
    const caretBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-menu-btn"]');
    expect(caretBtn?.getAttribute('aria-expanded')).toBe('false');
    caretBtn?.click();

    const menu = host.querySelector('[data-testid="inbox-open-in-client-menu"]');
    expect(menu).toBeTruthy();
    const nativeItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-native"]');
    const webItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-web"]');
    const copyItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-copy"]');
    expect(nativeItem?.textContent).toContain('Open in Teams App');
    expect(webItem?.textContent).toContain('Open in Browser');
    expect(copyItem?.textContent).toContain('Copy Link');

    // Clicking "Open in Browser" launches HTTPS URL
    webItem?.click();
    await Promise.resolve();
    expect(openExternalSpy).toHaveBeenLastCalledWith(
      'https://teams.microsoft.com/l/message/19:rel@thread.tacv2/555?groupId=team-42',
    );
    expect(host.querySelector('[data-testid="inbox-open-in-client-menu"]')).toBeNull();

    // Reopen and click Copy Link
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-menu-btn"]')?.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-copy"]')?.click();
    await Promise.resolve();
    expect(writeTextSpy).toHaveBeenCalledWith(
      'https://teams.microsoft.com/l/message/19:rel@thread.tacv2/555?groupId=team-42',
    );
    expect(notifyInfoSpy).toHaveBeenCalledWith('Copied Teams link');

    ctrl.Destroy();
  });

  it('hides Open in Client button completely for internal channels without an external URL (e.g. MJCollaboration)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const internalThread: InboxThreadModel = {
      ...makeTeamsThread(),
      ID: 'thread-collab-1',
      ChannelTypeID: '93979ACB-FC63-4752-B0D1-AD6F7D168D34',
      ChannelDisplayName: 'MJ Collaboration',
      ChannelDriverClass: 'MJCollaboration',
      SourceChannelKind: 'Collaboration',
      WebUrl: null,
      ContainerDeepLinkUrl: null,
      ProviderThreadID: 'collab-1',
      ContainerName: null,
      SubContainerName: null,
    };

    const ctrl = new MJInboxThreadDetailController({
      Thread: internalThread,
      ChannelTypes: [],
    });
    ctrl.Mount(host);

    expect(host.querySelector('[data-testid="inbox-open-in-client"]')).toBeNull();
    ctrl.Destroy();
  });

  it('re-renders immediately when only client-open destination fields change (no stale URL retained)', async () => {
    const opened: Array<{ Url: string; Mode: 'native' | 'web' }> = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const initial = makeTeamsThread();
    const ctrl = new MJInboxThreadDetailController({
      Thread: initial,
      ChannelTypes: [TEAMS_CHANNEL_TYPE],
      OnOpenInClient: (_target, url, mode) => {
        opened.push({ Url: url, Mode: mode });
      },
    });
    ctrl.Mount(host);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-btn"]')?.click();
    expect(opened[0]?.Url).toBe('msteams:/l/message/19:rel@thread.tacv2/555?groupId=team-42');

    // Update ONLY WebUrl and ProviderThreadID to message 666 (all other visible fields identical!)
    ctrl.Update({
      Thread: {
        ...initial,
        WebUrl: 'https://teams.microsoft.com/l/message/19:rel@thread.tacv2/666?groupId=team-42',
        ProviderThreadID: 'teams-channel-team-42::19:rel@thread.tacv2::666',
      },
    });

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-btn"]')?.click();
    expect(opened[1]?.Url).toBe('msteams:/l/message/19:rel@thread.tacv2/666?groupId=team-42');
    ctrl.Destroy();
  });

  it('opts the entire split control + dropdown out of auto-mark-read and restores keyboard focus on open and Escape', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({
      Thread: { ...makeTeamsThread(), IsRead: false, UnreadCount: 1 },
      ChannelTypes: [TEAMS_CHANNEL_TYPE],
    });
    ctrl.Mount(host);

    const wrap = host.querySelector<HTMLElement>('[data-testid="inbox-open-in-client"]');
    expect(wrap?.dataset['skipAutoMarkRead']).toBe('true');

    const caretBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-menu-btn"]')!;
    caretBtn.focus();
    caretBtn.click();

    // Opening the menu moves focus onto the first menu item (not BODY)
    const nativeItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-native"]')!;
    const copyItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-copy"]')!;
    expect(document.activeElement).toBe(nativeItem);
    expect(copyItem.closest('[data-skip-auto-mark-read="true"]')).toBeTruthy();

    // Pressing Escape dismisses menu and restores focus cleanly to the caret button (not BODY)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('[data-testid="inbox-open-in-client-menu"]')).toBeNull();
    const restoredCaret = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-menu-btn"]');
    expect(document.activeElement).toBe(restoredCaret);
    ctrl.Destroy();
  });
});
