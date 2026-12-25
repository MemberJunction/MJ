import { MJGlobal, RegisterClass, RequiresSubclass } from '@memberjunction/global';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import { ComputeAudienceHash, type InboxRecipient } from '../crypto/inbox-crypto.js';
import type { InboxPrincipalContext } from './base-agent-extension.js';

/**
 * Shape and push/cache/read-state capability contract stored in
 * `MJ: Inbox Channel Types.CapabilitiesJSON`.
 */
export interface InboxChannelCapabilities {
  Shape: 'Mail' | 'Conversation' | 'Ticket';
  SupportsRichHtml: boolean;
  SupportsThreads: boolean;
  ReadState:
    | { Granularity: 'Message'; Bidirectional: boolean }
    | { Granularity: 'Cursor'; Bidirectional: boolean; CanRewind?: boolean }
    | { Granularity: 'Chat'; ToSource: 'Supported' | 'Unverified' | 'None'; FromSource: 'Poll' }
    | { Granularity: 'None' };
  SupportsDraftSync: boolean;
  SupportsAttachments: boolean;
  SupportsCalendar: boolean;
  SupportsSharedMailbox: boolean;
  EditableMessages: boolean;
  PushTransport: 'Native' | 'Webhook' | 'PubSub' | 'SocketMode' | 'PollOnly';
  CachePolicy: 'NoCache' | 'EncryptedBodyCache';
  MaxCacheDays: number;
  DeletionSemantics: 'NativeSoftDelete' | 'ProbeConfirmed';
  ExternalAudienceAware: boolean;
  SupportsProviderSearch: boolean;
}

/**
 * Execution context passed to every {@link BaseInboxChannelProvider} method.
 */
export interface InboxChannelProviderContext {
  readonly Provider: IMetadataProvider;
  readonly Principal: InboxPrincipalContext;
  readonly ChannelType: MJInboxChannelTypeEntity;
  readonly Account: MJInboxAccountEntity;
}

/**
 * Summary returned by a channel provider's incremental sync operation.
 */
export interface InboxChannelSyncResult {
  SyncedThreads: number;
  SyncedMessages: number;
  NextCursorJSON?: string | null;
}

/**
 * Computed outbound audience metadata + TOCTOU HMAC digest.
 */
export interface InboxReplyAudience {
  Recipients: InboxRecipient[];
  HasExternalRecipient: boolean;
  AudienceHash: string;
}

/**
 * Outbound dispatch request sent by the Server Undo Outbox or compose flow.
 */
export interface InboxDispatchInput {
  ThreadProviderID?: string | null;
  MessageKind: 'Original' | 'Reply' | 'Reply All' | 'Forward' | 'Draft';
  Recipients: InboxRecipient[];
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
}

/**
 * Receipt returned by a channel provider after dispatching a message.
 */
export interface InboxDispatchReceipt {
  ProviderMessageID: string;
  ProviderThreadID: string;
  SentAt: string;
}

/**
 * Axis 1 Plugin Base Class — Channel Providers.
 * First-party channels, OpenApp plugins, and custom customer adapters all
 * register subclasses via `@RegisterClass(BaseInboxChannelProvider, '<DriverClass>')`.
 */
@RequiresSubclass()
export abstract class BaseInboxChannelProvider {
  public abstract readonly DriverClass: string;
  public abstract readonly Capabilities: InboxChannelCapabilities;

  public abstract SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult>;

  public abstract ResolveReplyAudience(
    recipients: ReadonlyArray<InboxRecipient>,
    secret: string,
  ): InboxReplyAudience;

  public abstract DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt>;
}

/**
 * Axis 1 Plugin Registry instantiating `BaseInboxChannelProvider` subclasses via `ClassFactory`.
 */
export class InboxChannelRegistry {
  private readonly driverCache = new Map<string, BaseInboxChannelProvider>();

  public ResolveDriver(channelType: MJInboxChannelTypeEntity | string): BaseInboxChannelProvider {
    const driverClass = typeof channelType === 'string' ? channelType : channelType.DriverClass;
    const cached = this.driverCache.get(driverClass);
    if (cached) {
      return cached;
    }
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxChannelProvider>(
      BaseInboxChannelProvider,
      driverClass,
    );
    if (!instance) {
      throw new Error(`Inbox channel driver '${driverClass}' is not registered.`);
    }
    this.driverCache.set(driverClass, instance);
    return instance;
  }
}

/** Shared base helper implementing deterministic audience hashing and dispatch receipt generation. */
abstract class StandardInboxChannelProviderBase extends BaseInboxChannelProvider {
  public ResolveReplyAudience(
    recipients: ReadonlyArray<InboxRecipient>,
    secret: string,
  ): InboxReplyAudience {
    return {
      Recipients: [...recipients],
      HasExternalRecipient: recipients.some((r) => r.IsExternal),
      AudienceHash: ComputeAudienceHash(recipients, secret),
    };
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    _forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    return {
      SyncedThreads: 0,
      SyncedMessages: 0,
      NextCursorJSON: ctx.Account.SyncCursorJSON ?? JSON.stringify({ syncedAt: new Date().toISOString() }),
    };
  }

  public async DispatchMessage(
    _ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const now = new Date().toISOString();
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return {
      ProviderMessageID: `${this.DriverClass.toLowerCase()}-msg-${suffix}`,
      ProviderThreadID: input.ThreadProviderID || `${this.DriverClass.toLowerCase()}-thr-${suffix}`,
      SentAt: now,
    };
  }
}

@RegisterClass(BaseInboxChannelProvider, 'OutlookGraph')
export class OutlookGraphInboxProvider extends StandardInboxChannelProviderBase {
  public readonly DriverClass = 'OutlookGraph';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Mail',
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: true },
    SupportsDraftSync: true,
    SupportsAttachments: true,
    SupportsCalendar: true,
    SupportsSharedMailbox: false,
    EditableMessages: false,
    PushTransport: 'Webhook',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 180,
    DeletionSemantics: 'ProbeConfirmed',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
  };
}

@RegisterClass(BaseInboxChannelProvider, 'TeamsDelegatedChat')
export class TeamsDelegatedChatInboxProvider extends StandardInboxChannelProviderBase {
  public readonly DriverClass = 'TeamsDelegatedChat';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Chat', ToSource: 'Unverified', FromSource: 'Poll' },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: true,
    PushTransport: 'Webhook',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
  };
}

@RegisterClass(BaseInboxChannelProvider, 'MJCollaboration')
export class MJCollaborationInboxProvider extends StandardInboxChannelProviderBase {
  public readonly DriverClass = 'MJCollaboration';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Cursor', Bidirectional: true, CanRewind: true },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsCalendar: false,
    SupportsSharedMailbox: true,
    EditableMessages: true,
    PushTransport: 'Native',
    CachePolicy: 'NoCache',
    MaxCacheDays: 0,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
  };
}

@RegisterClass(BaseInboxChannelProvider, 'SharedMailbox')
export class SharedMailboxInboxProvider extends StandardInboxChannelProviderBase {
  public readonly DriverClass = 'SharedMailbox';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Mail',
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: true },
    SupportsDraftSync: true,
    SupportsAttachments: true,
    SupportsCalendar: false,
    SupportsSharedMailbox: true,
    EditableMessages: false,
    PushTransport: 'Webhook',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 180,
    DeletionSemantics: 'ProbeConfirmed',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
  };
}

@RegisterClass(BaseInboxChannelProvider, 'LocalJsonMultiSource')
export class LocalJsonMultiSourceInboxProvider extends StandardInboxChannelProviderBase {
  public readonly DriverClass = 'LocalJsonMultiSource';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Mail',
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: true },
    SupportsDraftSync: true,
    SupportsAttachments: true,
    SupportsCalendar: true,
    SupportsSharedMailbox: true,
    EditableMessages: true,
    PushTransport: 'Native',
    CachePolicy: 'NoCache',
    MaxCacheDays: 0,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
  };
}
