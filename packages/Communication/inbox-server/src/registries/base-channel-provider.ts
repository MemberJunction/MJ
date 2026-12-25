import { EscapeSQLString, MJGlobal, RegisterClass, RequiresSubclass } from '@memberjunction/global';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import {
  BaseCommunicationProvider,
  type GetMessageMessage,
  type ProviderCredentialsBase,
} from '@memberjunction/communication-types';
import {
  LocalJsonCommunicationProvider,
  MJ_MOCK_COMM_DIR_ENV,
  ProcessedMessageServer,
  type LocalJsonCommunicationCredentials,
} from '@memberjunction/communication-engine';
import type {
  MJConversationDetailEntity,
  MJConversationEntity,
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
  MJUserConnectedAccountTokenEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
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
  readonly HmacSecret: string;
}

/**
 * Summary returned by a channel provider's incremental sync operation.
 */
export interface InboxChannelSyncResult {
  SyncedThreads: number;
  SyncedMessages: number;
  NextCursorJSON?: string | null;
  /** IDs of newly persisted `MJ: Inbox Messages` rows for downstream ingestion steps. */
  NewMessageIDs: string[];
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
  ReplyToProviderMessageID?: string | null;
  MessageKind: MJInboxMessageEntity['MessageKind'];
  Recipients: InboxRecipient[];
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
}

/**
 * Receipt returned by a channel provider after dispatching a message to its real backing transport.
 */
export interface InboxDispatchReceipt {
  ProviderMessageID: string;
  ProviderThreadID: string;
  SentAt: string;
}

/**
 * Error with explicit account health classification so `InboxService.SyncAccount`
 * records accurate `HealthStatus` (`Reauth Required`, `Throttled`, or `Disconnected`).
 */
export class InboxChannelError extends Error {
  public readonly HealthStatus: MJInboxAccountEntity['HealthStatus'];

  constructor(message: string, healthStatus: MJInboxAccountEntity['HealthStatus'] = 'Disconnected') {
    super(message);
    this.name = 'InboxChannelError';
    this.HealthStatus = healthStatus;
  }
}

/**
 * Map a channel type row to the matching `MJ: Inbox Messages.SourceChannelKind` value.
 */
export function DeriveSourceChannelKind(
  channelType: Pick<MJInboxChannelTypeEntity, 'DriverClass' | 'Name'>,
): MJInboxMessageEntity['SourceChannelKind'] {
  switch (channelType.DriverClass) {
    case 'TeamsDelegatedChat':
      return 'Teams';
    case 'MJCollaboration':
      return 'Collaboration';
    case 'SharedMailbox':
      return 'Shared Mailbox';
    case 'OutlookGraph':
    case 'LocalJsonMultiSource':
      return 'Email';
    default:
      return 'Other';
  }
}

/**
 * Classify recipients strictly server-side using Organization-tier `internalDomains`.
 * When `internalDomains` is empty, EVERY recipient is treated as external (fail-closed).
 * Client-supplied `IsExternal: false` is NEVER allowed to downgrade classification.
 */
export function ClassifyRecipientsServerSide(
  recipients: ReadonlyArray<InboxRecipient>,
  internalDomains: ReadonlyArray<string>,
): InboxRecipient[] {
  const domainSet = new Set(internalDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean));
  return recipients.map((r) => {
    const at = r.Address.lastIndexOf('@');
    const domain = at >= 0 ? r.Address.slice(at + 1).trim().toLowerCase() : '';
    const isInternal = domainSet.size > 0 && domain.length > 0 && domainSet.has(domain);
    return {
      ...r,
      IsExternal: r.IsExternal || !isInternal,
    };
  });
}

/**
 * Build the canonical reply audience for a thread and `MessageKind` from persisted messages
 * and optional caller-supplied recipients (used for `Original` / `Forward`).
 */
export function BuildCanonicalReplyAudience(
  messages: ReadonlyArray<Pick<MJInboxMessageEntity, 'Direction' | 'SenderAddress' | 'SenderName' | 'RecipientsJSON'>>,
  messageKind: MJInboxMessageEntity['MessageKind'],
  selfAddress: string | null | undefined,
  requestedRecipients: ReadonlyArray<InboxRecipient>,
  internalDomains: ReadonlyArray<string>,
): InboxRecipient[] {
  const normalizedSelf = (selfAddress ?? '').trim().toLowerCase();

  if (messageKind === 'Original' || messageKind === 'Forward' || messages.length === 0) {
    return ClassifyRecipientsServerSide(requestedRecipients, internalDomains);
  }

  const latestInbound = [...messages].reverse().find((m) => m.Direction === 'Inbound') ?? messages[messages.length - 1];
  const byAddress = new Map<string, InboxRecipient>();

  const addCandidate = (address: string | null | undefined, name: string | null | undefined, role: InboxRecipient['Role']): void => {
    const cleaned = (address ?? '').trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (key === normalizedSelf || byAddress.has(key)) return;
    byAddress.set(key, {
      Address: cleaned,
      Name: name?.trim() || undefined,
      Role: role,
      IsExternal: false,
    });
  };

  if (latestInbound.Direction === 'Inbound') {
    addCandidate(latestInbound.SenderAddress, latestInbound.SenderName, 'To');
  }

  if (messageKind === 'Reply All' || latestInbound.Direction !== 'Inbound') {
    for (const r of parseStoredRecipients(latestInbound.RecipientsJSON)) {
      addCandidate(r.Address, r.Name, r.Role ?? 'CC');
    }
  }

  // Merge any additional explicit recipients requested by the caller (e.g., adding a CC)
  // while keeping server-side external classification authoritative.
  for (const r of requestedRecipients) {
    addCandidate(r.Address, r.Name, r.Role ?? 'To');
  }

  return ClassifyRecipientsServerSide([...byAddress.values()], internalDomains);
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
    internalDomains?: ReadonlyArray<string>,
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

/** Shared base helper providing fail-closed audience hashing. */
abstract class AudienceAwareChannelProviderBase extends BaseInboxChannelProvider {
  public ResolveReplyAudience(
    recipients: ReadonlyArray<InboxRecipient>,
    secret: string,
    internalDomains: ReadonlyArray<string> = [],
  ): InboxReplyAudience {
    const classified = ClassifyRecipientsServerSide(recipients, internalDomains);
    return {
      Recipients: classified,
      HasExternalRecipient: classified.some((r) => r.IsExternal),
      AudienceHash: ComputeAudienceHash(classified, secret),
    };
  }
}

/** Shared persistence helper for upserting synced messages into `MJ: Inbox Threads` & `MJ: Inbox Messages`. */
async function upsertSyncedMessage(
  ctx: InboxChannelProviderContext,
  data: {
    ProviderThreadID: string;
    ProviderMessageID: string;
    Direction: MJInboxMessageEntity['Direction'];
    SenderName?: string | null;
    SenderAddress?: string | null;
    Recipients: InboxRecipient[];
    Subject: string;
    BodyPlainText: string;
    SentAt?: Date | null;
    ReceivedAt?: Date | null;
    IsRead?: boolean;
  },
): Promise<{ CreatedThread: boolean; CreatedMessage: boolean; MessageID?: string }> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const existingMsgRes = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Inbox Messages',
      Fields: ['ID'],
      ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderMessageID = '${EscapeSQLString(data.ProviderMessageID)}'`,
      MaxRows: 1,
      ResultType: 'simple',
    },
    ctx.Principal.ContextUser,
  );
  if (existingMsgRes.Success && existingMsgRes.Results.length > 0) {
    return { CreatedThread: false, CreatedMessage: false };
  }

  let createdThread = false;
  const threadRes = await rv.RunView<MJInboxThreadEntity>(
    {
      EntityName: 'MJ: Inbox Threads',
      ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(data.ProviderThreadID)}'`,
      MaxRows: 1,
      ResultType: 'entity_object',
    },
    ctx.Principal.ContextUser,
  );
  let thread = threadRes.Success && threadRes.Results.length > 0 ? threadRes.Results[0] : null;
  const eventTime = data.ReceivedAt ?? data.SentAt ?? new Date();
  const hasExternal = data.Recipients.some((r) => r.IsExternal);

  if (!thread) {
    thread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', ctx.Principal.ContextUser);
    thread.AccountID = ctx.Account.ID;
    thread.OwnerUserID = ctx.Principal.UserID;
    thread.ProviderThreadID = data.ProviderThreadID;
    thread.Subject = data.Subject;
    thread.Snippet = data.BodyPlainText.slice(0, 240);
    thread.LastMessageAt = eventTime;
    thread.UnreadCount = data.IsRead ? 0 : 1;
    thread.MessageCount = 1;
    thread.IsRead = Boolean(data.IsRead);
    thread.IsExternalAudience = hasExternal;
    thread.Status = 'Open';
    if (!(await thread.Save())) {
      throw new InboxChannelError(
        `Failed to save synced thread '${data.ProviderThreadID}': ${thread.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
    createdThread = true;
  } else {
    thread.Snippet = data.BodyPlainText.slice(0, 240);
    if (eventTime.getTime() >= thread.LastMessageAt.getTime()) {
      thread.LastMessageAt = eventTime;
    }
    thread.MessageCount = (thread.MessageCount ?? 0) + 1;
    if (!data.IsRead) {
      thread.UnreadCount = (thread.UnreadCount ?? 0) + 1;
      thread.IsRead = false;
    }
    if (hasExternal && !thread.IsExternalAudience) {
      thread.IsExternalAudience = true;
    }
    if (!(await thread.Save())) {
      throw new InboxChannelError(
        `Failed to update synced thread '${thread.ID}': ${thread.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }

  const msg = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', ctx.Principal.ContextUser);
  msg.ThreadID = thread.ID;
  msg.AccountID = ctx.Account.ID;
  msg.OwnerUserID = ctx.Principal.UserID;
  msg.ProviderMessageID = data.ProviderMessageID;
  msg.Direction = data.Direction;
  msg.MessageKind = 'Original';
  msg.AuthoredBy = data.Direction === 'Outbound' ? 'Human' : 'External Sender';
  msg.SourceChannelKind = DeriveSourceChannelKind(ctx.ChannelType);
  msg.SenderName = data.SenderName ?? null;
  msg.SenderAddress = data.SenderAddress ?? null;
  msg.RecipientsJSON = JSON.stringify(data.Recipients);
  msg.Subject = data.Subject;
  msg.BodyPlainText = data.BodyPlainText;
  msg.CanonicalDigest = ComputeCanonicalDigest(data.BodyPlainText, ctx.HmacSecret);
  msg.SentAt = data.SentAt ?? null;
  msg.ReceivedAt = data.ReceivedAt ?? eventTime;
  msg.IsRead = Boolean(data.IsRead);
  msg.IsDraft = false;
  msg.OutboxState = data.Direction === 'Outbound' ? 'Sent' : 'None';

  if (!(await msg.Save())) {
    throw new InboxChannelError(
      `Failed to save synced message '${data.ProviderMessageID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }
  return { CreatedThread: createdThread, CreatedMessage: true, MessageID: msg.ID };
}

function parseSyncPolicy(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseStoredRecipients(raw: string | null | undefined): InboxRecipient[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is InboxRecipient =>
        Boolean(item && typeof item === 'object' && typeof (item as { Address?: unknown }).Address === 'string'),
    );
  } catch {
    return [];
  }
}

function toInboxRecipients(msg: GetMessageMessage): InboxRecipient[] {
  const out: InboxRecipient[] = [];
  const toList = msg.ToRecipients && msg.ToRecipients.length > 0 ? msg.ToRecipients : msg.To ? [msg.To] : [];
  for (const addr of toList) {
    if (addr.trim()) out.push({ Address: addr.trim(), Role: 'To', IsExternal: true });
  }
  for (const addr of msg.CCRecipients ?? []) {
    if (addr.trim()) out.push({ Address: addr.trim(), Role: 'CC', IsExternal: true });
  }
  for (const addr of msg.BCCRecipients ?? []) {
    if (addr.trim()) out.push({ Address: addr.trim(), Role: 'BCC', IsExternal: true });
  }
  return out;
}

function parseCursorReceivedAfter(cursorJson: string | null | undefined, forceFullSync: boolean): Date | undefined {
  if (forceFullSync || !cursorJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(cursorJson);
    if (parsed && typeof parsed === 'object' && 'syncedAt' in parsed) {
      const value = (parsed as { syncedAt?: unknown }).syncedAt;
      if (typeof value === 'string') {
        const ms = Date.parse(value);
        if (!Number.isNaN(ms)) return new Date(ms);
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function buildProcessedMessage(
  from: string,
  input: InboxDispatchInput,
): ProcessedMessageServer {
  const to = input.Recipients.find((r) => (r.Role ?? 'To') === 'To')?.Address ?? input.Recipients[0]?.Address ?? '';
  const cc = input.Recipients.filter((r) => r.Role === 'CC').map((r) => r.Address);
  const bcc = input.Recipients.filter((r) => r.Role === 'BCC').map((r) => r.Address);
  const msg = new ProcessedMessageServer();
  msg.From = from;
  msg.To = to;
  msg.CCRecipients = cc.length > 0 ? cc : undefined;
  msg.BCCRecipients = bcc.length > 0 ? bcc : undefined;
  msg.Subject = input.Subject;
  msg.ProcessedSubject = input.Subject;
  msg.Body = input.BodyPlainText;
  msg.ProcessedBody = input.BodyPlainText;
  msg.HTMLBody = input.BodyHTML ?? undefined;
  msg.ProcessedHTMLBody = input.BodyHTML ?? undefined;
  return msg;
}

/**
 * Shared Microsoft Graph transport helper used by `OutlookGraphInboxProvider` and
 * `SharedMailboxInboxProvider`. Fails explicitly when `MSGraphProvider` or valid
 * OAuth credentials are not configured — NEVER fabricates receipts or reports Healthy.
 */
async function resolveGraphProviderAndCredentials(
  ctx: InboxChannelProviderContext,
): Promise<{ driver: BaseCommunicationProvider; credentials: ProviderCredentialsBase; mailbox: string }> {
  const mailbox = ctx.Account.AddressOrHandle?.trim();
  if (!mailbox) {
    throw new InboxChannelError(
      `Account '${ctx.Account.DisplayLabel}' is missing AddressOrHandle for Microsoft Graph.`,
      'Disconnected',
    );
  }
  const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationProvider>(
    BaseCommunicationProvider,
    'Microsoft Graph',
  );
  if (!driver) {
    throw new InboxChannelError(
      'Microsoft Graph communication provider is not registered in this server runtime.',
      'Disconnected',
    );
  }

  // Require an active UserConnectedAccount token or org-scoped CredentialID.
  const credentials: ProviderCredentialsBase = {};
  if (ctx.Account.UserConnectedAccountID) {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const tokenRes = await rv.RunView<MJUserConnectedAccountTokenEntity>(
      {
        EntityName: 'MJ: User Connected Account Tokens',
        ExtraFilter: `UserConnectedAccountID = '${EscapeSQLString(ctx.Account.UserConnectedAccountID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      ctx.Principal.ContextUser,
    );
    if (!tokenRes.Success || tokenRes.Results.length === 0) {
      throw new InboxChannelError(
        `No OAuth token found for connected account '${ctx.Account.UserConnectedAccountID}'.`,
        'Reauth Required',
      );
    }
    const tokenRow = tokenRes.Results[0] as unknown as Record<string, unknown>;
    if (typeof tokenRow.AccessToken === 'string' && tokenRow.AccessToken.trim()) {
      (credentials as Record<string, unknown>).accessToken = tokenRow.AccessToken;
    } else {
      throw new InboxChannelError(
        `Connected account '${ctx.Account.UserConnectedAccountID}' requires re-authentication.`,
        'Reauth Required',
      );
    }
  } else if (!ctx.Account.CredentialID) {
    throw new InboxChannelError(
      `Account '${ctx.Account.DisplayLabel}' has neither UserConnectedAccountID nor CredentialID configured.`,
      'Reauth Required',
    );
  }

  return { driver, credentials, mailbox };
}

@RegisterClass(BaseInboxChannelProvider, 'OutlookGraph')
export class OutlookGraphInboxProvider extends AudienceAwareChannelProviderBase {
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

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const res = await driver.GetMessages(
      { Identifier: mailbox, NumMessages: 50, ReceivedAfter: receivedAfter },
      credentials,
    );
    if (!res.Success) {
      const msg = res.ErrorMessage || 'Microsoft Graph GetMessages failed.';
      const status: MJInboxAccountEntity['HealthStatus'] = /401|auth|token/i.test(msg)
        ? 'Reauth Required'
        : /429|throttl/i.test(msg)
          ? 'Throttled'
          : 'Disconnected';
      throw new InboxChannelError(msg, status);
    }
    return persistFetchedMessages(ctx, res.Messages);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx);
    return dispatchViaCommunicationProvider(driver, credentials, mailbox, input);
  }
}

@RegisterClass(BaseInboxChannelProvider, 'TeamsDelegatedChat')
export class TeamsDelegatedChatInboxProvider extends AudienceAwareChannelProviderBase {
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

  public async SyncAccount(): Promise<InboxChannelSyncResult> {
    throw new InboxChannelError(
      'TeamsDelegatedChat channel provider is deferred and inactive in this deployment (requires Graph delegated Chat.ReadWrite adapter).',
      'Disconnected',
    );
  }

  public async DispatchMessage(): Promise<InboxDispatchReceipt> {
    throw new InboxChannelError(
      'TeamsDelegatedChat channel provider is deferred and inactive in this deployment.',
      'Disconnected',
    );
  }
}

@RegisterClass(BaseInboxChannelProvider, 'MJCollaboration')
export class MJCollaborationInboxProvider extends AudienceAwareChannelProviderBase {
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

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    _forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const convRes = await rv.RunView<MJConversationEntity>(
      {
        EntityName: 'MJ: Conversations',
        ExtraFilter: `UserID = '${EscapeSQLString(ctx.Principal.UserID)}' AND IsArchived = 0`,
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 50,
        ResultType: 'entity_object',
      },
      ctx.Principal.ContextUser,
    );
    if (!convRes.Success) {
      throw new InboxChannelError(`Failed to sync MJ Conversations: ${convRes.ErrorMessage}`, 'Disconnected');
    }

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];

    for (const conv of convRes.Results) {
      const detailsRes = await rv.RunView<MJConversationDetailEntity>(
        {
          EntityName: 'MJ: Conversation Details',
          ExtraFilter: `ConversationID = '${EscapeSQLString(conv.ID)}' AND HiddenToUser = 0`,
          OrderBy: '__mj_CreatedAt ASC',
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      );
      if (!detailsRes.Success) {
        continue;
      }
      for (const detail of detailsRes.Results) {
        const isOutbound = detail.Role === 'User';
        const outcome = await upsertSyncedMessage(ctx, {
          ProviderThreadID: conv.ID,
          ProviderMessageID: detail.ID,
          Direction: isOutbound ? 'Outbound' : 'Inbound',
          SenderName: isOutbound ? ctx.Principal.ContextUser.Name : 'Collaborator',
          SenderAddress: isOutbound ? ctx.Principal.ContextUser.Email : null,
          Recipients: [],
          Subject: conv.Name ?? 'MJ Collaboration',
          BodyPlainText: detail.Message,
          SentAt: detail.__mj_CreatedAt,
          ReceivedAt: detail.__mj_CreatedAt,
          IsRead: isOutbound,
        });
        if (outcome.CreatedThread) syncedThreads++;
        if (outcome.CreatedMessage) {
          syncedMessages++;
          if (outcome.MessageID) newMessageIds.push(outcome.MessageID);
        }
      }
    }

    return {
      SyncedThreads: syncedThreads,
      SyncedMessages: syncedMessages,
      NextCursorJSON: JSON.stringify({ syncedAt: new Date().toISOString() }),
      NewMessageIDs: newMessageIds,
    };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    let conversationId = input.ThreadProviderID ?? null;
    if (!conversationId) {
      const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.Principal.ContextUser);
      conv.UserID = ctx.Principal.UserID;
      conv.Name = input.Subject || 'Inbox Collaboration';
      conv.IsArchived = false;
      if (!(await conv.Save())) {
        throw new InboxChannelError(
          `Failed to create MJ Collaboration conversation: ${conv.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
      conversationId = conv.ID;
    }

    const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>(
      'MJ: Conversation Details',
      ctx.Principal.ContextUser,
    );
    detail.ConversationID = conversationId;
    detail.UserID = ctx.Principal.UserID;
    detail.Role = 'User';
    detail.Message = input.BodyPlainText;
    detail.HiddenToUser = false;
    if (!(await detail.Save())) {
      throw new InboxChannelError(
        `Failed to dispatch MJ Collaboration message: ${detail.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }

    return {
      ProviderMessageID: detail.ID,
      ProviderThreadID: conversationId,
      SentAt: new Date().toISOString(),
    };
  }
}

@RegisterClass(BaseInboxChannelProvider, 'SharedMailbox')
export class SharedMailboxInboxProvider extends AudienceAwareChannelProviderBase {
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

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const res = await driver.GetMessages(
      { Identifier: mailbox, NumMessages: 50, ReceivedAfter: receivedAfter },
      credentials,
    );
    if (!res.Success) {
      throw new InboxChannelError(res.ErrorMessage || 'SharedMailbox sync failed.', 'Disconnected');
    }
    return persistFetchedMessages(ctx, res.Messages);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx);
    return dispatchViaCommunicationProvider(driver, credentials, mailbox, input);
  }
}

@RegisterClass(BaseInboxChannelProvider, 'LocalJsonMultiSource')
export class LocalJsonMultiSourceInboxProvider extends AudienceAwareChannelProviderBase {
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

  private resolveLocalDriver(account: MJInboxAccountEntity): {
    driver: LocalJsonCommunicationProvider;
    credentials: LocalJsonCommunicationCredentials;
    mailbox: string;
  } {
    const policy = parseSyncPolicy(account.SyncPolicyJSON);
    const configuredDir =
      typeof policy.mockDir === 'string' && policy.mockDir.trim()
        ? policy.mockDir.trim()
        : process.env[MJ_MOCK_COMM_DIR_ENV]?.trim();
    if (!configuredDir) {
      throw new InboxChannelError(
        `LocalJsonMultiSource requires 'mockDir' in SyncPolicyJSON or the ${MJ_MOCK_COMM_DIR_ENV} environment variable.`,
        'Disconnected',
      );
    }
    const mailbox = account.AddressOrHandle?.trim();
    if (!mailbox) {
      throw new InboxChannelError(
        `Account '${account.DisplayLabel}' is missing AddressOrHandle for LocalJsonMultiSource.`,
        'Disconnected',
      );
    }
    const driver = new LocalJsonCommunicationProvider(configuredDir);
    return { driver, credentials: { mockDir: configuredDir }, mailbox };
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.Account);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const res = await driver.GetMessages(
      { Identifier: mailbox, NumMessages: 100, ReceivedAfter: receivedAfter },
      credentials,
    );
    if (!res.Success) {
      throw new InboxChannelError(
        res.ErrorMessage || `LocalJsonMultiSource GetMessages failed for '${mailbox}'.`,
        'Disconnected',
      );
    }
    return persistFetchedMessages(ctx, res.Messages);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.Account);
    const before = driver.LoadOrSeedMailbox(mailbox, credentials);
    const priorIds = new Set(before.Messages.map((m) => m.ID));

    if (
      (input.MessageKind === 'Reply' || input.MessageKind === 'Reply All' || input.MessageKind === 'Forward') &&
      input.ReplyToProviderMessageID
    ) {
      return dispatchViaCommunicationProvider(driver, credentials, mailbox, input);
    }

    const message = buildProcessedMessage(mailbox, input);
    message.ContextData = { Mailbox: mailbox };
    const res = await driver.SendSingleMessage(message, credentials);
    if (!res.Success) {
      throw new InboxChannelError(res.Error || 'LocalJsonMultiSource SendSingleMessage failed.', 'Disconnected');
    }
    const after = driver.LoadOrSeedMailbox(mailbox, credentials);
    const created = after.Messages.find((m) => !priorIds.has(m.ID));
    if (!created) {
      throw new InboxChannelError(
        'LocalJsonMultiSource SendSingleMessage returned success but no persisted message was found.',
        'Disconnected',
      );
    }
    return {
      ProviderMessageID: created.ID,
      ProviderThreadID: created.ThreadID,
      SentAt: created.SentAt ?? created.CreatedAt,
    };
  }
}

async function persistFetchedMessages(
  ctx: InboxChannelProviderContext,
  messages: ReadonlyArray<GetMessageMessage>,
): Promise<InboxChannelSyncResult> {
  let syncedThreads = 0;
  let syncedMessages = 0;
  const newMessageIds: string[] = [];

  for (const raw of messages) {
    const providerMessageId = raw.ExternalSystemRecordID?.trim();
    if (!providerMessageId) {
      continue;
    }
    const providerThreadId = raw.ThreadID?.trim() || providerMessageId;
    const outcome = await upsertSyncedMessage(ctx, {
      ProviderThreadID: providerThreadId,
      ProviderMessageID: providerMessageId,
      Direction: raw.Direction ?? 'Inbound',
      SenderName: raw.From,
      SenderAddress: raw.From,
      Recipients: toInboxRecipients(raw),
      Subject: raw.Subject ?? '(No Subject)',
      BodyPlainText: raw.Body ?? '',
      SentAt: raw.SentAt ?? null,
      ReceivedAt: raw.ReceivedAt ?? raw.CreatedAt ?? new Date(),
      IsRead: raw.Direction === 'Outbound',
    });
    if (outcome.CreatedThread) syncedThreads++;
    if (outcome.CreatedMessage) {
      syncedMessages++;
      if (outcome.MessageID) newMessageIds.push(outcome.MessageID);
    }
  }

  return {
    SyncedThreads: syncedThreads,
    SyncedMessages: syncedMessages,
    NextCursorJSON: JSON.stringify({ syncedAt: new Date().toISOString() }),
    NewMessageIDs: newMessageIds,
  };
}

async function dispatchViaCommunicationProvider(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  input: InboxDispatchInput,
): Promise<InboxDispatchReceipt> {
  const nowIso = new Date().toISOString();
  if (input.MessageKind === 'Forward' && input.ReplyToProviderMessageID) {
    const to = input.Recipients.filter((r) => (r.Role ?? 'To') === 'To').map((r) => r.Address);
    const cc = input.Recipients.filter((r) => r.Role === 'CC').map((r) => r.Address);
    const bcc = input.Recipients.filter((r) => r.Role === 'BCC').map((r) => r.Address);
    const res = await driver.ForwardMessage(
      {
        MessageID: input.ReplyToProviderMessageID,
        Message: input.BodyPlainText,
        ToRecipients: to.length > 0 ? to : input.Recipients.map((r) => r.Address),
        CCRecipients: cc.length > 0 ? cc : undefined,
        BCCRecipients: bcc.length > 0 ? bcc : undefined,
        ContextData: { Mailbox: mailbox },
      },
      credentials,
    );
    if (!res.Success) {
      throw new InboxChannelError(res.ErrorMessage || 'ForwardMessage failed.', 'Disconnected');
    }
    const resultObj = res.Result as { MessageID?: string } | undefined;
    if (!resultObj?.MessageID) {
      throw new InboxChannelError('ForwardMessage succeeded without returning a provider MessageID.', 'Disconnected');
    }
    return {
      ProviderMessageID: resultObj.MessageID,
      ProviderThreadID: input.ThreadProviderID || resultObj.MessageID,
      SentAt: nowIso,
    };
  }

  if ((input.MessageKind === 'Reply' || input.MessageKind === 'Reply All') && input.ReplyToProviderMessageID) {
    const message = buildProcessedMessage(mailbox, input);
    const res = await driver.ReplyToMessage(
      {
        MessageID: input.ReplyToProviderMessageID,
        Message: message,
        ContextData: { Mailbox: mailbox },
      },
      credentials,
    );
    if (!res.Success) {
      throw new InboxChannelError(res.ErrorMessage || 'ReplyToMessage failed.', 'Disconnected');
    }
    const resultObj = res.Result as { MessageID?: string } | undefined;
    if (!resultObj?.MessageID) {
      throw new InboxChannelError('ReplyToMessage succeeded without returning a provider MessageID.', 'Disconnected');
    }
    return {
      ProviderMessageID: resultObj.MessageID,
      ProviderThreadID: input.ThreadProviderID || resultObj.MessageID,
      SentAt: nowIso,
    };
  }

  const message = buildProcessedMessage(mailbox, input);
  message.ContextData = { Mailbox: mailbox };
  const res = await driver.SendSingleMessage(message, credentials);
  if (!res.Success) {
    throw new InboxChannelError(res.Error || 'SendSingleMessage failed.', 'Disconnected');
  }
  const externalId = (res as { ExternalSystemRecordID?: string }).ExternalSystemRecordID;
  if (externalId) {
    return {
      ProviderMessageID: externalId,
      ProviderThreadID: input.ThreadProviderID || externalId,
      SentAt: nowIso,
    };
  }
  throw new InboxChannelError(
    'Communication provider accepted SendSingleMessage without returning a provider MessageID.',
    'Disconnected',
  );
}
