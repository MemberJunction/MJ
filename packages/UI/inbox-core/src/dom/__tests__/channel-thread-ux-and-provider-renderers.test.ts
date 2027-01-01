// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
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
    ContainerName: 'Blue Cypress',
    SubContainerName: 'General',
    ContainerDeepLinkUrl: 'https://teams.microsoft.com/l/message/19:gen/100',
    Subject: 'Pretty incredible - NVIDIA SceneEverything',
    Snippet: 'Take a look at this real-time 3D reconstruction demo.',
    SenderName: 'Amith Nagarajan',
    SenderAddress: 'amith@bluecypress.io',
    LastMessageDirection: 'Outbound',
    LastMessageSenderName: 'Amith Nagarajan',
    LastMessageSenderAddress: 'amith@bluecypress.io',
    LastMessageIsCurrentUser: true,
    Participants: [
      { Name: 'Amith Nagarajan', Address: 'amith@bluecypress.io', IsExternal: false, IsSelf: true },
      { Name: 'Maya Chen', Address: 'maya@bluecypress.io', IsExternal: false },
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
        SenderName: 'Amith Nagarajan',
        SenderAddress: 'amith@bluecypress.io',
        Recipients: [{ Name: 'Maya Chen', Address: 'maya@bluecypress.io', IsExternal: false }],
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
        SenderAddress: 'maya@bluecypress.io',
        Recipients: [{ Name: 'Amith Nagarajan', Address: 'amith@bluecypress.io', IsExternal: false }],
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
    SenderAddress: 'maya@bluecypress.io',
    Participants: [
      { Name: 'Amith Nagarajan', Address: 'amith@bluecypress.io', IsExternal: false, IsSelf: true },
      { Name: 'Maya Chen', Address: 'maya@bluecypress.io', IsExternal: false },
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
        SenderAddress: 'maya@bluecypress.io',
        Recipients: [{ Name: 'Amith Nagarajan', Address: 'amith@bluecypress.io', IsExternal: false }],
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
      Subject: 'Pretty incredible - NVIDIA SceneEverything (Blue Cypress / #General)',
    });
    const dmThread = makeDmThread();

    const ctrl = new MJInboxThreadListController({
      Threads: [legacyChannelThread, dmThread],
      ActiveView: 'inbox',
      SelectedThreadID: legacyChannelThread.ID,
      UnreadOnly: false,
      Density: 'comfortable',
      ChannelTypes: [TEAMS_CHANNEL_TYPE, TEAMS_DM_TYPE],
      CurrentUserAddresses: ['amith@bluecypress.io'],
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
    expect(chRow?.querySelector('[data-testid="inbox-channel-eyebrow-container"]')?.textContent).toBe('Blue Cypress');
    expect(eyebrow?.textContent).toContain('#General');
    expect(eyebrow?.textContent).toContain('Blue Cypress');

    // Instant visual distinction from 1:1 DMs: crisp # badge on avatar
    expect(chRow?.querySelector('[data-testid="inbox-channel-hash-badge"]')?.textContent).toBe('#');

    // Line 2: Clean post title with trailing (Blue Cypress / #General) stripped!
    const title = chRow?.querySelector('[data-testid="inbox-channel-row-title"]');
    expect(title?.textContent).toBe('Pretty incredible - NVIDIA SceneEverything');
    expect(title?.textContent).not.toContain('(Blue Cypress');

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
      CurrentUserAddress: 'amith@bluecypress.io',
      AccountAddress: 'amith@bluecypress.io',
      ChannelTypes: [TEAMS_CHANNEL_TYPE, TEAMS_DM_TYPE],
    });
    ctrl.Mount(host);

    // Breadcrumb bar: Team/Workspace › #ChannelName + Open in Teams ↗
    const breadcrumb = host.querySelector('[data-testid="inbox-channel-breadcrumb"]');
    expect(breadcrumb).toBeTruthy();
    expect(host.querySelector('[data-testid="inbox-channel-breadcrumb-container"]')?.textContent).toBe('Blue Cypress');
    expect(host.querySelector('[data-testid="inbox-channel-breadcrumb-channel"]')?.textContent).toBe('#General');

    const deepLink = host.querySelector<HTMLAnchorElement>('[data-testid="inbox-channel-deeplink"]');
    expect(deepLink).toBeTruthy();
    expect(deepLink?.href).toBe('https://teams.microsoft.com/l/message/19:gen/100');
    expect(deepLink?.target).toBe('_blank');
    expect(deepLink?.rel).toBe('noopener noreferrer');
    expect(deepLink?.textContent).toContain('Open in Teams');

    // Clean post title — no parenthesized suffix and no confusing DM email subheader
    const titleEl = host.querySelector('[data-testid="inbox-channel-post-title"]');
    expect(titleEl?.textContent).toBe('Pretty incredible - NVIDIA SceneEverything');
    expect(host.querySelector('.mj-inbox-chat-header-sub')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-channel-header-meta"]')?.textContent).toContain('1 reply');
    expect(host.querySelector('[data-testid="inbox-channel-header-meta"]')?.textContent).not.toContain('amith@bluecypress.io');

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
      Subject: 'Roadmap Update (Blue Cypress / #Product)',
    });

    const composer = new MJInboxComposerController({
      Thread: thread,
      Governance: GOVERNANCE,
      CurrentUserAddress: 'amith@bluecypress.io',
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
      CurrentUserAddress: 'amith@bluecypress.io',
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
      CurrentUserAddress: 'amith@bluecypress.io',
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
});
