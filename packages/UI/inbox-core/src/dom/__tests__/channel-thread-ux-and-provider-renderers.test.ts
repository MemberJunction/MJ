// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ComputeInboxThreadRowFingerprint,
  CreateFailClosedGovernancePolicy,
  type InboxChannelTypeModel,
  type InboxEffectiveGovernanceState,
  type InboxThreadModel,
} from '../../index.js';
import {
  DefaultInboxProviderRendererRegistry,
  InboxProviderRendererRegistry,
  MJInboxComposerController,
  MJInboxThreadDetailController,
  MJInboxThreadListController,
  MJInboxWorkspaceController,
  ResolveMessageSenderAvatarLookupId,
  ResolveThreadSenderAvatarLookupId,
} from '../index.js';

const GOVERNANCE: InboxEffectiveGovernanceState = {
  EffectivePolicy: CreateFailClosedGovernancePolicy(),
  LockedByTier: {},
  AppliedPolicyIDs: [],
};

const TEAMS_CHANNEL_TYPE: InboxChannelTypeModel = {
  ID: 'ct-teams-channels',
  Name: 'Teams Channels',
  DisplayName: 'Teams Channels',
  DriverClass: 'TeamsDelegatedChannels',
  Category: 'FirstParty',
  AuthMode: 'OAuth2',
  Icon: 'fa-solid fa-hashtag',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'SourceToMJ',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: true,
  },
};

const TEAMS_DM_TYPE: InboxChannelTypeModel = {
  ID: 'ct-teams-chat',
  Name: 'Teams Messages',
  DisplayName: 'Teams Messages',
  DriverClass: 'TeamsDelegatedChat',
  Category: 'FirstParty',
  AuthMode: 'OAuth2',
  Icon: 'fa-solid fa-comment',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    ConversationModel: 'chat-stream',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'SourceToMJ',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: true,
  },
};

function makeChannelThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thread-ch-1',
    AccountID: 'acct-teams-1',
    ChannelTypeID: TEAMS_CHANNEL_TYPE.ID,
    ChannelDisplayName: 'Teams Channels',
    ChannelDriverClass: 'TeamsDelegatedChannels',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Capabilities: TEAMS_CHANNEL_TYPE.Capabilities,
    ContainerName: 'Northstar Industrial',
    SubContainerName: 'General',
    ContainerDeepLinkUrl: 'https://teams.microsoft.com/l/message/19:gen/100',
    Subject: 'Pretty incredible - NVIDIA SceneEverything',
    Snippet: 'Take a look at this real-time 3D reconstruction demo.',
    SenderName: 'Alex Morgan',
    SenderAddress: 'alex.morgan@northstar.example',
    LastMessageDirection: 'Outbound',
    LastMessageSenderName: 'Alex Morgan',
    LastMessageSenderAddress: 'alex.morgan@northstar.example',
    LastMessageIsCurrentUser: true,
    Participants: [
      { Name: 'Alex Morgan', Address: 'alex.morgan@northstar.example', IsExternal: false, IsSelf: true },
      { Name: 'Maya Chen', Address: 'maya@northstar.example', IsExternal: false },
    ],
    LastActivityAt: '2027-01-01T12:15:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 3,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: true,
    MessageCount: 2,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: 'msg-root-1',
        ThreadID: 'thread-ch-1',
        MessageKind: 'Original',
        Direction: 'Outbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Alex Morgan',
        SenderAddress: 'alex.morgan@northstar.example',
        Recipients: [{ Name: 'Maya Chen', Address: 'maya@northstar.example', IsExternal: false }],
        Subject: 'Pretty incredible - NVIDIA SceneEverything',
        BodyPlainText: 'Take a look at this real-time 3D reconstruction demo.',
        BodyHTML: '<p>Take a look at this real-time 3D reconstruction demo.</p>',
        SentOrReceivedAt: '2027-01-01T12:00:00.000Z',
        IsExternalAudience: false,
      },
      {
        ID: 'msg-reply-1',
        ThreadID: 'thread-ch-1',
        MessageKind: 'Reply',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Maya Chen',
        SenderAddress: 'maya@northstar.example',
        Recipients: [{ Name: 'Alex Morgan', Address: 'alex.morgan@northstar.example', IsExternal: false }],
        Subject: 'Pretty incredible - NVIDIA SceneEverything',
        BodyPlainText: 'Wild how fast it converges on sparse views!',
        BodyHTML: '<p>Wild how fast it converges on sparse views!</p>',
        SentOrReceivedAt: '2027-01-01T12:15:00.000Z',
        IsExternalAudience: false,
      },
    ],
    IsHydrated: true,
    ...overrides,
  };
}

function makeDmThread(): InboxThreadModel {
  return {
    ID: 'thread-dm-1',
    AccountID: 'acct-teams-dm',
    ChannelTypeID: TEAMS_DM_TYPE.ID,
    ChannelDisplayName: 'Teams Messages',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Capabilities: TEAMS_DM_TYPE.Capabilities,
    Subject: 'Maya Chen',
    Snippet: 'Quick question on the Q1 slides',
    SenderName: 'Maya Chen',
    SenderAddress: 'maya@northstar.example',
    Participants: [
      { Name: 'Alex Morgan', Address: 'alex.morgan@northstar.example', IsExternal: false, IsSelf: true },
      { Name: 'Maya Chen', Address: 'maya@northstar.example', IsExternal: false },
    ],
    LastActivityAt: '2027-01-01T11:30:00.000Z',
    Status: 'Open',
    IsRead: true,
    UnreadCount: 0,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: 'msg-dm-1',
        ThreadID: 'thread-dm-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Maya Chen',
        SenderAddress: 'maya@northstar.example',
        Recipients: [{ Name: 'Alex Morgan', Address: 'alex.morgan@northstar.example', IsExternal: false }],
        Subject: 'Maya Chen',
        BodyPlainText: 'Quick question on the Q1 slides',
        SentOrReceivedAt: '2027-01-01T11:30:00.000Z',
        IsExternalAudience: false,
      },
    ],
    IsHydrated: true,
  };
}

describe('Channel-Thread UX & Per-Provider Renderer Override Seam', () => {
  afterEach(() => {
    DefaultInboxProviderRendererRegistry.Clear();
    document.body.innerHTML = '';
  });

  it('renders channel-first eyebrow (#ChannelName · Team), # avatar badge, clean title, and no generic Teams Channels pill', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onEyebrowClick = vi.fn();

    const legacyChannelThread = makeChannelThread({
      ID: 'thread-ch-legacy',
      ContainerName: null,
      SubContainerName: null,
      Subject: 'Pretty incredible - NVIDIA SceneEverything (Northstar Industrial / #General)',
    });
    const dmThread = makeDmThread();

    const ctrl = new MJInboxThreadListController({
      Threads: [legacyChannelThread, dmThread],
      ActiveView: 'inbox',
      SelectedThreadID: legacyChannelThread.ID,
      UnreadOnly: false,
      Density: 'comfortable',
      ChannelTypes: [TEAMS_CHANNEL_TYPE, TEAMS_DM_TYPE],
      CurrentUserAddresses: ['alex.morgan@northstar.example'],
      OnChannelEyebrowClick: onEyebrowClick,
    });
    ctrl.Mount(host);

    const chRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-ch-legacy"]');
    expect(chRow).toBeTruthy();
    expect(chRow?.dataset['channelThread']).toBe('true');
    expect(chRow?.dataset['conversationModel']).toBe('channel-threaded');

    // Line 1: #ChannelName FIRST, then · Team/Workspace
    const eyebrow = chRow?.querySelector<HTMLElement>('[data-testid="inbox-channel-eyebrow"]');
    expect(eyebrow).toBeTruthy();
    expect(chRow?.querySelector('[data-testid="inbox-channel-eyebrow-name"]')?.textContent).toBe('#General');
    expect(chRow?.querySelector('[data-testid="inbox-channel-eyebrow-container"]')?.textContent).toBe('Northstar Industrial');
    expect(eyebrow?.textContent).toContain('#General');
    expect(eyebrow?.textContent).toContain('Northstar Industrial');

    // Instant visual distinction from 1:1 DMs: crisp # badge on avatar
    expect(chRow?.querySelector('[data-testid="inbox-channel-hash-badge"]')?.textContent).toBe('#');

    // Line 2: Clean post title with trailing (Northstar Industrial / #General) stripped!
    const title = chRow?.querySelector('[data-testid="inbox-channel-row-title"]');
    expect(title?.textContent).toBe('Pretty incredible - NVIDIA SceneEverything');
    expect(title?.textContent).not.toContain('(Northstar Industrial');

    // No redundant generic "Teams Channels" vendor pill in bottom meta
    expect(chRow?.querySelector('.mj-inbox-chip-vendor')).toBeNull();

    // Clicking the eyebrow delegates filter click cleanly without selecting the row
    eyebrow?.click();
    expect(onEyebrowClick).toHaveBeenCalledTimes(1);
    expect(onEyebrowClick.mock.calls[0]?.[1]?.ChannelHashtagLabel).toBe('#General');

    // 1:1 DM row MUST NOT show channel eyebrow or # badge
    const dmRow = host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-dm-1"]');
    expect(dmRow?.dataset['channelThread']).toBeUndefined();
    expect(dmRow?.querySelector('[data-testid="inbox-channel-eyebrow"]')).toBeNull();
    expect(dmRow?.querySelector('[data-testid="inbox-channel-hash-badge"]')).toBeNull();

    ctrl.Destroy();
  });

  it('renders right-pane channel breadcrumb, Open in Teams link, clean title, left-aligned own root post card, and nested replies', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeChannelThread();
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      CurrentUserAddress: 'alex.morgan@northstar.example',
      AccountAddress: 'alex.morgan@northstar.example',
      ChannelTypes: [TEAMS_CHANNEL_TYPE, TEAMS_DM_TYPE],
    });
    ctrl.Mount(host);

    // Breadcrumb bar: Team/Workspace › #ChannelName
    const breadcrumb = host.querySelector('[data-testid="inbox-channel-breadcrumb"]');
    expect(breadcrumb).toBeTruthy();
    expect(host.querySelector('[data-testid="inbox-channel-breadcrumb-container"]')?.textContent).toBe('Northstar Industrial');
    expect(host.querySelector('[data-testid="inbox-channel-breadcrumb-channel"]')?.textContent).toBe('#General');

    // Unified 2-tier "Open in Teams ▾" split button in thread detail header toolbar
    const openBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-btn"]');
    expect(openBtn).toBeTruthy();
    expect(openBtn?.textContent).toContain('Open in Teams');
    expect(openBtn?.dataset['openUrl']).toBe('msteams:/l/message/19:gen/100');

    const menuBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-menu-btn"]');
    expect(menuBtn).toBeTruthy();
    menuBtn?.click();
    const nativeItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-native"]');
    const webItem = host.querySelector<HTMLButtonElement>('[data-testid="inbox-open-in-client-web"]');
    expect(nativeItem?.dataset['openUrl']).toBe('msteams:/l/message/19:gen/100');
    expect(webItem?.dataset['openUrl']).toBe('https://teams.microsoft.com/l/message/19:gen/100');

    // Clean post title — no parenthesized suffix and no confusing DM email subheader
    const titleEl = host.querySelector('[data-testid="inbox-channel-post-title"]');
    expect(titleEl?.textContent).toBe('Pretty incredible - NVIDIA SceneEverything');
    expect(host.querySelector('.mj-inbox-chat-header-sub')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-channel-header-meta"]')?.textContent).toContain('1 reply');
    expect(host.querySelector('[data-testid="inbox-channel-header-meta"]')?.textContent).not.toContain('alex.morgan@northstar.example');

    // Root post card is LEFT-ALIGNED even though authored by the signed-in user (never a right-aligned DM bubble!)
    const rootWrap = host.querySelector('[data-testid="inbox-channel-root-post"]');
    expect(rootWrap).toBeTruthy();
    const rootArticle = rootWrap?.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-root-1"]');
    expect(rootArticle).toBeTruthy();
    expect(rootArticle?.dataset['role']).toBe('root-post');
    expect(rootArticle?.dataset['self']).toBe('true');
    expect(rootArticle?.dataset['align']).toBe('left');
    expect(rootArticle?.classList.contains('mj-inbox-channel-post-card')).toBe(true);
    expect(rootArticle?.classList.contains('mj-inbox-chat-bubble')).toBe(false);
    expect(rootArticle?.querySelector('[data-testid="inbox-channel-you-pill-msg-root-1"]')?.textContent).toBe('You');

    // Threaded replies cleanly nested below root post
    const repliesSection = host.querySelector('[data-testid="inbox-channel-replies"]');
    expect(repliesSection).toBeTruthy();
    expect(host.querySelector('[data-testid="inbox-channel-replies-header"]')?.textContent).toContain('1 reply');
    const replyArticle = repliesSection?.querySelector<HTMLElement>('[data-testid="inbox-msg-msg-reply-1"]');
    expect(replyArticle?.dataset['role']).toBe('channel-reply');
    expect(replyArticle?.dataset['align']).toBe('left');
    expect(replyArticle?.textContent).toContain('Wild how fast it converges on sparse views!');

    ctrl.Destroy();
  });

  it('shows safe public-channel composer hint and channel-aware placeholder', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const thread = makeChannelThread({
      ContainerName: null,
      SubContainerName: null,
      Subject: 'Roadmap Update (Northstar Industrial / #Product)',
    });

    const composer = new MJInboxComposerController({
      Thread: thread,
      Governance: GOVERNANCE,
      CurrentUserAddress: 'alex.morgan@northstar.example',
      ChannelTypes: [TEAMS_CHANNEL_TYPE],
    });
    composer.Mount(host);

    const hint = host.querySelector('[data-testid="inbox-channel-composer-hint"]');
    expect(hint).toBeTruthy();
    expect(hint?.textContent).toBe('Reply in #Product · Visible to channel members');

    const editor = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]');
    expect(editor?.getAttribute('aria-label')).toBe('Reply in #Product');

    composer.Destroy();
  });

  it('supports optional per-provider row and detail renderer overrides with clean fallback to default ConversationModel renderers', () => {
    const registry = new InboxProviderRendererRegistry();
    const cleanupSpy = vi.fn();
    const destroySpy = vi.fn();

    registry.RegisterRowRenderer('CustomAdaptiveCardDriver', {
      RenderRow: (ctx) => {
        if (ctx.Thread.ID === 'thread-custom-fallback') {
          return null; // explicitly defer to default ConversationModel row
        }
        const wrap = ctx.Document.createElement('div');
        wrap.dataset['testid'] = `custom-row-${ctx.Thread.ID}`;
        wrap.textContent = `Custom Card: ${ctx.ChannelContext.CleanSubject || ctx.Thread.Subject}`;
        return wrap;
      },
    });

    registry.RegisterDetailRenderer('CustomAdaptiveCardDriver', {
      RenderDetail: (ctx) => {
        if (ctx.Thread.ID === 'thread-custom-fallback') {
          return { Handled: false }; // fall back to default channel-thread detail view
        }
        const card = ctx.Document.createElement('section');
        card.dataset['testid'] = `custom-detail-${ctx.Thread.ID}`;
        card.textContent = `Custom Adaptive Card Preview for ${ctx.Thread.Subject}`;
        ctx.Container.appendChild(card);
        return {
          Handled: true,
          HideComposer: true,
          Cleanup: cleanupSpy,
        };
      },
      Destroy: destroySpy,
    });

    const customChannelType: InboxChannelTypeModel = {
      ...TEAMS_CHANNEL_TYPE,
      ID: 'ct-custom-cards',
      Name: 'Custom Cards',
      DisplayName: 'Custom Cards',
      DriverClass: 'CustomAdaptiveCardDriver',
    };

    const customHandledThread = makeChannelThread({
      ID: 'thread-custom-1',
      ChannelTypeID: customChannelType.ID,
      ChannelDisplayName: 'Custom Cards',
      ChannelDriverClass: 'CustomAdaptiveCardDriver',
      Subject: 'Expense Approval #402',
    });
    const customFallbackThread = makeChannelThread({
      ID: 'thread-custom-fallback',
      ChannelTypeID: customChannelType.ID,
      ChannelDisplayName: 'Custom Cards',
      ChannelDriverClass: 'CustomAdaptiveCardDriver',
      Subject: 'Standard Channel Discussion',
    });

    const workspaceHost = document.createElement('div');
    document.body.appendChild(workspaceHost);

    const workspace = new MJInboxWorkspaceController({
      Data: {
        Threads: [customHandledThread, customFallbackThread],
        ChannelTypes: [customChannelType],
        Accounts: [],
        Rules: [],
        Governance: GOVERNANCE,
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      },
      CurrentUserAddress: 'alex.morgan@northstar.example',
      ProviderRendererRegistry: registry,
    });
    workspace.Mount(workspaceHost);

    // 1. Custom row renderer used for thread-custom-1, default channel-thread row used for fallback thread
    const row1 = workspaceHost.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-custom-1"]');
    expect(row1?.dataset['customRowRenderer']).toBe('true');
    expect(row1?.querySelector('[data-testid="custom-row-thread-custom-1"]')?.textContent).toContain('Custom Card: Expense Approval #402');

    const row2 = workspaceHost.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-custom-fallback"]');
    expect(row2?.dataset['customRowRenderer']).toBeUndefined();
    expect(row2?.querySelector('[data-testid="inbox-channel-eyebrow"]')).toBeTruthy();

    // 2. Custom detail preview mounted for thread-custom-1 and composer dock hidden via HideComposer: true
    expect(workspaceHost.querySelector('[data-testid="custom-detail-thread-custom-1"]')?.textContent).toContain(
      'Custom Adaptive Card Preview for Expense Approval #402',
    );
    const composerDock = workspaceHost.querySelector<HTMLElement>('.mj-inbox-reply-dock');
    expect(composerDock?.hidden).toBe(true);

    // 3. Selecting fallback thread triggers cleanup/destroy on custom renderer AND restores default channel-thread detail + composer
    row2?.click();
    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(workspaceHost.querySelector('[data-testid="inbox-channel-root-post"]')).toBeTruthy();
    expect(composerDock?.hidden).toBe(false);

    workspace.Destroy();
  });

  it('falls through to row selection when eyebrow filter is already active (H2) and preserves HideComposer across notification round-trip (H3) and same-thread custom detail updates (M6)', () => {
    const registry = new InboxProviderRendererRegistry();
    const detailDestroySpy = vi.fn();
    let detailRenderCalls = 0;

    registry.RegisterDetailRenderer('CustomReadOnlyCardDriver', {
      RenderDetail: (ctx) => {
        detailRenderCalls++;
        let marker = ctx.Container.querySelector<HTMLElement>('[data-testid="stateful-card"]');
        if (!marker) {
          marker = ctx.Document.createElement('div');
          marker.dataset['testid'] = 'stateful-card';
          marker.dataset['mountId'] = String(detailRenderCalls);
          ctx.Container.appendChild(marker);
        }
        marker.textContent = `${ctx.Thread.Subject} (render #${detailRenderCalls})`;
        return { Handled: true, HideComposer: true };
      },
      Destroy: detailDestroySpy,
    });

    const cardChannelType: InboxChannelTypeModel = {
      ...TEAMS_CHANNEL_TYPE,
      ID: 'ct-custom-ro',
      Name: 'Custom RO',
      DisplayName: 'Custom RO',
      DriverClass: 'CustomReadOnlyCardDriver',
    };

    const cardThread = makeChannelThread({
      ID: 'thread-ro-1',
      ChannelTypeID: cardChannelType.ID,
      ChannelDisplayName: 'Custom RO',
      ChannelDriverClass: 'CustomReadOnlyCardDriver',
      Subject: 'Approval Card',
    });
    const secondChannelThread = makeChannelThread({
      ID: 'thread-ch-2',
      Subject: 'Second Post',
    });
    const notifThread: InboxThreadModel = {
      ...makeDmThread(),
      ID: 'notif-1',
      ItemKind: 'notification',
      ChannelDriverClass: 'MJNotifications',
      ChannelDisplayName: 'Notifications',
      Subject: 'System Alert',
    };

    const host = document.createElement('div');
    document.body.appendChild(host);

    const workspace = new MJInboxWorkspaceController({
      Data: {
        Threads: [cardThread, notifThread, secondChannelThread],
        ChannelTypes: [cardChannelType, TEAMS_CHANNEL_TYPE],
        Accounts: [],
        Rules: [],
        Governance: GOVERNANCE,
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
      },
      CurrentUserAddress: 'alex.morgan@northstar.example',
      ProviderRendererRegistry: registry,
    });
    workspace.Mount(host);

    const composerDock = host.querySelector<HTMLElement>('.mj-inbox-reply-dock');
    expect(composerDock?.hidden).toBe(true);
    const initialMountId = host.querySelector<HTMLElement>('[data-testid="stateful-card"]')?.dataset['mountId'];

    // M6: Same-thread metadata update updates custom detail IN PLACE without destroying/remounting!
    workspace.UpdateData({
      Threads: [{ ...cardThread, IsStarred: true }, notifThread, secondChannelThread],
      ChannelTypes: [cardChannelType, TEAMS_CHANNEL_TYPE],
      Accounts: [],
      Rules: [],
      Governance: GOVERNANCE,
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
    });
    expect(detailDestroySpy).toHaveBeenCalledTimes(0);
    expect(host.querySelector<HTMLElement>('[data-testid="stateful-card"]')?.dataset['mountId']).toBe(
      initialMountId,
    );

    // H3: Switch to a Notification and back to cardThread — composer MUST remain hidden!
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-notif-1"]')?.click();
    expect(composerDock?.hidden).toBe(true);
    host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-ro-1"]')?.click();
    expect(composerDock?.hidden).toBe(true);

    // H2: Click eyebrow on secondChannelThread to filter, then click eyebrow again when already filtered -> opens thread!
    const eyebrow2 = host.querySelector<HTMLElement>(
      '[data-testid="inbox-thread-row-thread-ch-2"] [data-testid="inbox-channel-eyebrow"]',
    );
    eyebrow2?.click();
    // Now filtered to TEAMS_CHANNEL_TYPE; clicking eyebrow again must fall through and select thread-ch-2
    const filteredEyebrow = host.querySelector<HTMLElement>(
      '[data-testid="inbox-thread-row-thread-ch-2"] [data-testid="inbox-channel-eyebrow"]',
    );
    filteredEyebrow?.click();
    expect(
      host
        .querySelector<HTMLElement>('[data-testid="inbox-thread-row-thread-ch-2"]')
        ?.getAttribute('aria-selected'),
    ).toBe('true');

    workspace.Destroy();
  });

  it('resolves middle-column channel row avatar <img> photos via AAD user ID, Participants (empty Address), and Messages fallbacks matching the right pane', async () => {
    const devonAadId = '11111111-2222-4333-8444-555555555555';
    const rileyAadId = '66666666-7777-4888-8999-aaaaaaaaaaaa';
    const mayaAadId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const devonPhoto = 'data:image/jpeg;base64,REVWT04=';
    const rileyPhoto = 'data:image/jpeg;base64,UklMRVk=';
    const mayaPhoto = 'data:image/jpeg;base64,TUFZQQ==';

    const avatarResolver = vi.fn(async (_accountID: string, userIdentifier: string): Promise<string | null> => {
      if (userIdentifier === devonAadId) return devonPhoto;
      if (userIdentifier === rileyAadId) return rileyPhoto;
      if (userIdentifier === mayaAadId) return mayaPhoto;
      return null;
    });

    // Case 1: Unhydrated Teams Channel thread with empty SenderAddress + SenderExternalUserID (server summary)
    const devonThread = makeChannelThread({
      ID: 'thread-ch-devon',
      Subject: 'Opus and Sonnet 5.6',
      SenderName: 'Devon Park',
      SenderAddress: '',
      SenderExternalUserID: devonAadId,
      Participants: [],
      Messages: [],
      IsHydrated: false,
    });

    // Case 2: Unhydrated Teams Channel thread where SenderExternalUserID is absent,
    // and Participants has empty Address: "" + populated ExternalUserID (guards against `"" ?? fallback` bug!)
    const rileyThread = makeChannelThread({
      ID: 'thread-ch-riley',
      Subject: 'Release Readiness',
      SenderName: 'Riley Brooks',
      SenderAddress: '',
      SenderExternalUserID: null,
      Participants: [
        { Name: 'Riley Brooks', Address: '', ExternalUserID: rileyAadId, IsExternal: false },
      ],
      Messages: [],
      IsHydrated: false,
    });

    // Case 3: Hydrated Teams Channel thread where only Messages[] carries SenderExternalUserID
    const mayaThread = makeChannelThread({
      ID: 'thread-ch-maya',
      Subject: 'Design Review',
      SenderName: 'Maya Chen',
      SenderAddress: '',
      SenderExternalUserID: null,
      Participants: [],
      Messages: [
        {
          ID: 'msg-maya-root',
          ThreadID: 'thread-ch-maya',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SourceChannelKind: 'Teams',
          SenderName: 'Maya Chen',
          SenderAddress: '',
          SenderExternalUserID: mayaAadId,
          Recipients: [],
          Subject: 'Design Review',
          BodyPlainText: 'Updated the figma mocks.',
          SentOrReceivedAt: '2027-01-01T12:00:00.000Z',
          IsExternalAudience: false,
        },
      ],
      IsHydrated: true,
    });

    // Verify helper parity between thread-list and right-pane message lookup
    expect(ResolveThreadSenderAvatarLookupId(devonThread, 'Devon Park')).toBe(devonAadId);
    expect(ResolveThreadSenderAvatarLookupId(rileyThread, 'Riley Brooks')).toBe(rileyAadId);
    expect(ResolveThreadSenderAvatarLookupId(mayaThread, 'Maya Chen')).toBe(mayaAadId);
    expect(ResolveMessageSenderAvatarLookupId(mayaThread.Messages[0]!, mayaThread)).toBe(mayaAadId);

    const listHost = document.createElement('div');
    document.body.appendChild(listHost);
    const listCtrl = new MJInboxThreadListController({
      Threads: [devonThread, rileyThread, mayaThread],
      ActiveView: 'inbox',
      SelectedThreadID: devonThread.ID,
      UnreadOnly: false,
      Density: 'comfortable',
      ChannelTypes: [TEAMS_CHANNEL_TYPE],
      OnResolveParticipantAvatar: avatarResolver,
    });
    listCtrl.Mount(listHost);

    // Wait deterministically for async AttachLazyAvatarPhoto hydration
    await vi.waitFor(() => {
      for (const threadId of ['thread-ch-devon', 'thread-ch-riley', 'thread-ch-maya']) {
        const img = listHost.querySelector<HTMLImageElement>(
          `[data-testid="inbox-thread-row-${threadId}"] .mj-inbox-channel-author-avatar img.mj-inbox-avatar-img`,
        );
        expect(img).toBeTruthy();
      }
    });

    expect(avatarResolver).toHaveBeenCalledWith('acct-teams-1', devonAadId);
    expect(avatarResolver).toHaveBeenCalledWith('acct-teams-1', rileyAadId);
    expect(avatarResolver).toHaveBeenCalledWith('acct-teams-1', mayaAadId);

    for (const [threadId, expectedSrc, expectedAlt] of [
      ['thread-ch-devon', devonPhoto, 'Devon Park'],
      ['thread-ch-riley', rileyPhoto, 'Riley Brooks'],
      ['thread-ch-maya', mayaPhoto, 'Maya Chen'],
    ] as const) {
      const row = listHost.querySelector<HTMLElement>(`[data-testid="inbox-thread-row-${threadId}"]`);
      expect(row?.classList.contains('mj-inbox-row--channel')).toBe(true);
      const avatarEl = row?.querySelector<HTMLElement>('.mj-inbox-channel-author-avatar');
      expect(avatarEl?.dataset['hasPhoto']).toBe('true');
      const img = avatarEl?.querySelector<HTMLImageElement>('img.mj-inbox-avatar-img');
      expect(img).toBeTruthy();
      expect(img?.src).toBe(expectedSrc);
      expect(img?.alt).toBe(expectedAlt);
      // Crisp `#` channel badge must remain intact beside the hydrated photo
      expect(row?.querySelector('[data-testid="inbox-channel-hash-badge"]')?.textContent).toBe('#');
    }

    // Verify fingerprint updates when SenderExternalUserID arrives later (in-place reconciliation triggers avatar load)
    const fpBefore = ComputeInboxThreadRowFingerprint({ ...devonThread, SenderExternalUserID: null });
    const fpAfter = ComputeInboxThreadRowFingerprint(devonThread);
    expect(fpAfter).not.toBe(fpBefore);

    listCtrl.Destroy();
  });

  it('refuses ambiguous name-only avatar lookup when multiple participants share a display name', () => {
    const ambiguousThread = makeChannelThread({
      ID: 'thread-ch-ambiguous-chris',
      SenderName: 'Chris Smith',
      SenderAddress: '',
      SenderExternalUserID: null,
      Participants: [
        {
          Name: 'Chris Smith',
          Address: '',
          ExternalUserID: '11111111-1111-4111-8111-111111111111',
          IsExternal: false,
        },
        {
          Name: 'Chris Smith',
          Address: '',
          ExternalUserID: '22222222-2222-4222-8222-222222222222',
          IsExternal: false,
        },
      ],
      Messages: [
        {
          ID: 'msg-chris-1',
          ThreadID: 'thread-ch-ambiguous-chris',
          MessageKind: 'Original',
          Direction: 'Inbound',
          SourceChannelKind: 'Teams',
          SenderName: 'Chris Smith',
          SenderAddress: '',
          SenderExternalUserID: null,
          Recipients: [],
          Subject: 'Quarterly Sync',
          BodyPlainText: 'Following up.',
          SentOrReceivedAt: '2027-01-01T12:00:00.000Z',
          IsExternalAudience: false,
        },
      ],
    });

    // Two distinct Chris Smith participants -> fail closed to null (initials) instead of risking wrong photo
    expect(ResolveThreadSenderAvatarLookupId(ambiguousThread, 'Chris Smith')).toBeNull();
    expect(ResolveMessageSenderAvatarLookupId(ambiguousThread.Messages[0]!, ambiguousThread)).toBeNull();

    // One identifiable + one unidentifiable namesake is also ambiguous -> fail closed to null
    const partiallyIdentifiableThread = makeChannelThread({
      ...ambiguousThread,
      Participants: [
        {
          Name: 'Chris Smith',
          Address: '',
          ExternalUserID: '11111111-1111-4111-8111-111111111111',
          IsExternal: false,
        },
        {
          Name: 'Chris Smith',
          Address: '',
          ExternalUserID: null,
          IsExternal: false,
        },
      ],
    });
    expect(ResolveThreadSenderAvatarLookupId(partiallyIdentifiableThread, 'Chris Smith')).toBeNull();

    // Ambiguous messages sharing a display name with different AAD IDs also fail closed
    const ambiguousMessagesThread = makeChannelThread({
      ...ambiguousThread,
      Participants: [],
      Messages: [
        {
          ...ambiguousThread.Messages[0]!,
          ID: 'msg-chris-a',
          SenderExternalUserID: '11111111-1111-4111-8111-111111111111',
        },
        {
          ...ambiguousThread.Messages[0]!,
          ID: 'msg-chris-b',
          SenderExternalUserID: '22222222-2222-4222-8222-222222222222',
        },
      ],
    });
    expect(ResolveThreadSenderAvatarLookupId(ambiguousMessagesThread, 'Chris Smith')).toBeNull();
  });

  it('applies polished channel row classes and spacing/alignment rules in inbox-widgets.css', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const thread = makeChannelThread();

    const ctrl = new MJInboxThreadListController({
      Threads: [thread],
      ActiveView: 'inbox',
      SelectedThreadID: thread.ID,
      UnreadOnly: false,
      Density: 'comfortable',
      ChannelTypes: [TEAMS_CHANNEL_TYPE],
    });
    ctrl.Mount(host);

    const row = host.querySelector<HTMLElement>(`[data-testid="inbox-thread-row-${thread.ID}"]`);
    expect(row?.classList.contains('mj-inbox-row--channel')).toBe(true);
    expect(row?.dataset['channelThread']).toBe('true');
    expect(row?.querySelector('.mj-inbox-channel-row-top')).toBeTruthy();
    expect(row?.querySelector('.mj-inbox-channel-row-title-line')).toBeTruthy();
    expect(row?.querySelector('.mj-inbox-channel-row-snippet')).toBeTruthy();

    const testDir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(testDir, '../../../styles/inbox-widgets.css'), 'utf8');
    expect(css).toMatch(/\.mj-inbox-thread-row\.mj-inbox-row--channel[\s\S]*?padding:\s*13px 16px 14px 18px;/);
    expect(css).toMatch(/\.mj-inbox-thread-row\.mj-inbox-row--channel[\s\S]*?gap:\s*7px;/);
    expect(css).toContain('.mj-inbox-channel-row-title-line');
    expect(css).toContain('.mj-inbox-channel-row-snippet');

    ctrl.Destroy();
  });
});
