// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { IsChannelSubscriptionSupportedDriver } from '../engines/channel-subscription.engine.js';
import { FormatProviderShortLabel, ResolveThreadChannelContext } from '../engines/channel-context.engine.js';
import { IsChatChannelThread } from '../engines/compose-reply.engine.js';
import {
  CreateVendorChannelIcon,
  GetChannelDeclaredActions,
  NormalizeVendorChannelDisplayName,
  ResolveVendorIconKind,
} from '../dom/dom-helpers.js';
import { MJInboxChannelRegistryController } from '../dom/channel-registry.controller.js';
import type { InboxAccountModel, InboxChannelTypeModel, InboxThreadModel } from '../types/inbox-models.js';

const GOOGLE_CHAT_CHANNEL_TYPE: InboxChannelTypeModel = {
  ID: '843A7F09-9048-4042-8C0C-C3691E73B71E',
  Name: 'GoogleChat',
  DisplayName: 'Google Chat',
  DriverClass: 'GoogleChat',
  Category: 'FirstParty',
  AuthMode: 'OAuth Delegated',
  Icon: 'fa-solid fa-comments',
  BrandToken: '--mj-inbox-channel-google-chat',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    SupportsRichHtml: false,
    SupportsThreads: true,
    SupportsAttachments: true,
    SupportsOutboundAttachments: false,
    SupportsNewConversation: true,
    SupportsQuoteReply: true,
    ReadStateMode: 'LocalOnly',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: true,
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
      SupportsRemove: true,
    },
  },
};

const GOOGLE_CHAT_ACCOUNT: InboxAccountModel = {
  ID: 'acct-gchat-1',
  ChannelTypeID: GOOGLE_CHAT_CHANNEL_TYPE.ID,
  ChannelTypeName: 'Google Chat',
  DriverClass: 'GoogleChat',
  Category: 'FirstParty',
  DisplayLabel: 'Alice Workspace — Google Chat',
  AddressOrHandle: 'alice@meridian.example',
  AccountScope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  ChannelSubscription: {
    Mode: 'all_except_suppressed',
    SuppressedChannelIDs: [],
    SelectedChannelIDs: [],
    FilterMode: 'all_messages',
  },
};

describe('Google Chat Provider-Agnostic L0 & L1 UI Integration', () => {
  it('enables channel subscription picker and vendor metadata for GoogleChat', () => {
    expect(IsChannelSubscriptionSupportedDriver('GoogleChat')).toBe(true);
    expect(NormalizeVendorChannelDisplayName('Google Chat', 'GoogleChat')).toBe('Google Chat');
    expect(ResolveVendorIconKind({ ChannelDriverClass: 'GoogleChat' })).toBe('google-chat');
    const svg = CreateVendorChannelIcon(document, 'google-chat', 16);
    expect(svg.getAttribute('class')).toContain('mj-inbox-vendor-icon--google-chat');
    expect(GetChannelDeclaredActions({ DriverClass: 'GoogleChat' })).toEqual([
      expect.objectContaining({ ActionKey: 'googlechat.addReaction', SemanticAlias: 'React' }),
    ]);
    expect(FormatProviderShortLabel('Google Chat')).toBe('Google Chat');
    expect(FormatProviderShortLabel('Google Chat Spaces')).toBe('Google Chat');
    expect(FormatProviderShortLabel('Teams Chat')).toBe('Teams');
    expect(FormatProviderShortLabel('Teams Channels')).toBe('Teams');
  });

  it('renders Google Chat Spaces via provider-agnostic MJ#8654 channel-threaded context and DMs as chat-stream', () => {
    const spaceThread: InboxThreadModel = {
      ID: 'thr-gchat-space',
      AccountID: GOOGLE_CHAT_ACCOUNT.ID,
      ChannelTypeID: GOOGLE_CHAT_CHANNEL_TYPE.ID,
      ChannelDisplayName: 'Google Chat',
      ChannelDriverClass: 'GoogleChat',
      ChannelShape: 'Conversation',
      SourceChannelKind: 'Other',
      Subject: 'Q1 Launch Checklist',
      Snippet: 'All checks passed',
      LastMessageAt: '2026-12-30T10:00:00.000Z',
      UnreadCount: 1,
      IsRead: false,
      IsStarred: false,
      Status: 'Open',
      MessageCount: 2,
      Participants: [{ Name: 'Bob Chen' }],
      IsExternalAudience: false,
      ContainerName: 'meridian.example',
      SubContainerName: 'Engineering',
      ContainerDeepLinkUrl: 'https://chat.google.com/room/ENG1',
    };

    const resolvedSpace = ResolveThreadChannelContext(spaceThread, [GOOGLE_CHAT_CHANNEL_TYPE]);
    expect(resolvedSpace).toMatchObject({
      IsChannelThread: true,
      ContainerName: 'meridian.example',
      SubContainerName: 'Engineering',
      ChannelHashtagLabel: '#Engineering',
      CleanSubject: 'Q1 Launch Checklist',
      DeepLinkUrl: 'https://chat.google.com/room/ENG1',
      ProviderShortLabel: 'Google Chat',
    });
    expect(IsChatChannelThread(spaceThread, [GOOGLE_CHAT_CHANNEL_TYPE])).toBe(true);

    const dmThread: InboxThreadModel = {
      ...spaceThread,
      ID: 'thr-gchat-dm',
      Subject: 'Bob Chen',
      ContainerName: null,
      SubContainerName: null,
      ContainerDeepLinkUrl: null,
      Capabilities: {
        ...GOOGLE_CHAT_CHANNEL_TYPE.Capabilities,
        ConversationModel: 'chat-stream',
      },
    };
    const resolvedDm = ResolveThreadChannelContext(dmThread, [GOOGLE_CHAT_CHANNEL_TYPE]);
    expect(resolvedDm.IsChannelThread).toBe(false);
    expect(IsChatChannelThread(dmThread, [GOOGLE_CHAT_CHANNEL_TYPE])).toBe(true);
  });

  it('renders Google Chat inside Connected Accounts & Channels dialog with Spaces picker and Missing Scopes Reconnect CTA', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onReconnect = vi.fn();

    const ctrl = new MJInboxChannelRegistryController({
      IsOpen: true,
      ChannelTypes: [GOOGLE_CHAT_CHANNEL_TYPE],
      Accounts: [GOOGLE_CHAT_ACCOUNT],
      OnListDiscoverableChannels: vi.fn(async () => ({
        Success: true,
        AccountID: GOOGLE_CHAT_ACCOUNT.ID,
        Channels: [],
        Subscription: GOOGLE_CHAT_ACCOUNT.ChannelSubscription!,
        AdminConsentRequired: true,
        MissingScopes: [
          'https://www.googleapis.com/auth/chat.spaces.readonly',
          'https://www.googleapis.com/auth/chat.messages',
        ],
        WarningMessage:
          'Google Chat requires Google Workspace OAuth scopes. Click Reconnect to grant permissions.',
      })),
      OnUpdateChannelSubscription: vi.fn(async (req) => ({
        Success: true,
        AccountID: req.AccountID,
        Subscription: req.Subscription,
      })),
      OnReconnectAccount: onReconnect,
    });
    ctrl.Mount(host);

    await vi.waitFor(() => {
      expect(host.textContent).toContain('Google Chat');
      expect(host.textContent).toContain('chat.spaces.readonly');
    });

    ctrl.Destroy();
    host.remove();
  });
});
