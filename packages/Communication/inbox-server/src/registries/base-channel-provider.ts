import { randomUUID } from 'node:crypto';
import { EscapeSQLString, MJGlobal, RegisterClass, RequiresSubclass, UUIDsEqual } from '@memberjunction/global';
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
import {
  BuildDelegatedProviderCredentials,
  DefaultUserDelegatedOAuthTokenResolver,
} from '@memberjunction/core-actions';
import { CredentialEngine } from '@memberjunction/credentials';
import type {
  MJConversationDetailEntity,
  MJConversationEntity,
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
  MJResourcePermissionEntity,
  MJUserEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  NormalizeCanonicalText,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import type { InboxPrincipalContext } from './base-agent-extension.js';

/** `MJ: Resource Types.ID` for `MJ: Conversations`. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

/** Default page size for incremental mailbox sync calls. */
const SYNC_PAGE_SIZE = 50; // Graph-friendly page size preventing oversized payloads

/** Safety bound on pages walked per single SyncAccount invocation. */
const MAX_SYNC_PAGES = 100; // guards against misbehaving providers returning identical timestamps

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
  /** Organization-tier internal domains used to classify synced sender/recipients (fail-closed when empty). */
  readonly InternalDomains?: ReadonlyArray<string>;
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

  // When the caller supplies explicit recipients for Reply / Reply All, treat that list as
  // the authoritative replacement so participants can be removed intentionally.
  if (requestedRecipients.length > 0) {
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
    BodyHTML?: string | null;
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

  const normalizedSubject = NormalizeCanonicalText(data.Subject);
  const normalizedBody = NormalizeCanonicalText(data.BodyPlainText);
  const bodyDigest = ComputeCanonicalDigest(normalizedBody, ctx.HmacSecret);

  // M-1: Reconcile any placeholder `graph-sent-<uuid>` outbound row instead of importing a duplicate.
  if (data.Direction === 'Outbound') {
    const sentinelRes = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter:
          `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ` +
          `ProviderMessageID LIKE 'graph-sent-%' AND ` +
          `CanonicalDigest = '${EscapeSQLString(bodyDigest)}'`,
        MaxRows: 5,
        ResultType: 'entity_object',
      },
      ctx.Principal.ContextUser,
    );
    const sentinelMatch = (sentinelRes.Success ? sentinelRes.Results : []).find(
      (row) => NormalizeCanonicalText(row.Subject ?? '').toLowerCase() === normalizedSubject.toLowerCase(),
    );
    if (sentinelMatch) {
      sentinelMatch.ProviderMessageID = data.ProviderMessageID;
      if (data.SentAt) sentinelMatch.SentAt = data.SentAt;
      if (data.BodyHTML && !sentinelMatch.BodyHTML) sentinelMatch.BodyHTML = data.BodyHTML;
      const reconciled = await RunInInboxServerWriteScope(
        ctx.Principal.UserID,
        ['MJ: Inbox Messages'],
        () => sentinelMatch.Save(),
      );
      if (!reconciled) {
        throw new InboxChannelError(
          `Failed to reconcile sentinel message '${sentinelMatch.ID}': ${sentinelMatch.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
      const thrRes = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `ID = '${EscapeSQLString(sentinelMatch.ThreadID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      );
      const thr = thrRes.Success && thrRes.Results.length > 0 ? thrRes.Results[0] : null;
      if (thr && (!thr.ProviderThreadID || thr.ProviderThreadID.startsWith('graph-sent-') || thr.ProviderThreadID.startsWith('local-thr-'))) {
        thr.ProviderThreadID = data.ProviderThreadID;
        await thr.Save();
      }
      return { CreatedThread: false, CreatedMessage: false, MessageID: sentinelMatch.ID };
    }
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
  const senderDomain = (() => {
    const addr = (data.SenderAddress ?? '').trim().toLowerCase();
    const at = addr.lastIndexOf('@');
    return at >= 0 ? addr.slice(at + 1) : '';
  })();
  const internalSet = new Set(
    (ctx.InternalDomains ?? []).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
  );
  const senderIsExternal =
    data.Direction === 'Inbound' &&
    Boolean(data.SenderAddress?.trim()) &&
    (internalSet.size === 0 || !senderDomain || !internalSet.has(senderDomain));
  const hasExternal = senderIsExternal || data.Recipients.some((r) => r.IsExternal);

  if (!thread) {
    thread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', ctx.Principal.ContextUser);
    thread.AccountID = ctx.Account.ID;
    thread.OwnerUserID = ctx.Principal.UserID;
    thread.ProviderThreadID = data.ProviderThreadID;
    thread.Subject = normalizedSubject;
    thread.Snippet = normalizedBody.slice(0, 240);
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
    thread.Snippet = normalizedBody.slice(0, 240);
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
  msg.Subject = normalizedSubject;
  msg.BodyPlainText = normalizedBody;
  if (data.BodyHTML) {
    msg.BodyHTML = data.BodyHTML;
  }
  msg.CanonicalDigest = bodyDigest;
  msg.SentAt = data.SentAt ?? null;
  msg.ReceivedAt = data.ReceivedAt ?? eventTime;
  msg.IsRead = Boolean(data.IsRead);
  msg.IsDraft = false;
  msg.OutboxState = data.Direction === 'Outbound' ? 'Sent' : 'None';

  const saved = await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Messages'], () => msg.Save());
  if (!saved) {
    throw new InboxChannelError(
      `Failed to save synced message '${data.ProviderMessageID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }
  return { CreatedThread: createdThread, CreatedMessage: true, MessageID: msg.ID };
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

function toInboxRecipients(msg: GetMessageMessage, internalDomains: ReadonlyArray<string>): InboxRecipient[] {
  const out: InboxRecipient[] = [];
  const toList = msg.ToRecipients && msg.ToRecipients.length > 0 ? msg.ToRecipients : msg.To ? [msg.To] : [];
  for (const addr of toList) {
    if (addr.trim()) out.push({ Address: addr.trim(), Role: 'To', IsExternal: false });
  }
  for (const addr of msg.CCRecipients ?? []) {
    if (addr.trim()) out.push({ Address: addr.trim(), Role: 'CC', IsExternal: false });
  }
  for (const addr of msg.BCCRecipients ?? []) {
    if (addr.trim()) out.push({ Address: addr.trim(), Role: 'BCC', IsExternal: false });
  }
  return ClassifyRecipientsServerSide(out, internalDomains);
}

/**
 * Strip HTML tags/entities cleanly when a provider returns HTML content despite `ReturnAsPlainText: true`.
 */
function stripHtmlToPlainText(raw: string): string {
  if (!raw) return '';
  if (!/<[a-zA-Z][^>]*>/.test(raw)) return raw;
  return raw
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractRawHtmlFromSourceItem(sourceItem: unknown): string | null {
  if (!sourceItem || typeof sourceItem !== 'object') return null;
  const obj = sourceItem as { body?: { contentType?: unknown; content?: unknown } };
  if (
    obj.body &&
    typeof obj.body.contentType === 'string' &&
    obj.body.contentType.toLowerCase() === 'html' &&
    typeof obj.body.content === 'string'
  ) {
    return obj.body.content;
  }
  return null;
}

interface PagedFetchResult {
  Messages: GetMessageMessage[];
  HtmlByMessageId: Map<string, string>;
}

/**
 * Page through a communication provider's `GetMessages` until exhausted using `ReceivedBefore`
 * window stepping, deduplicating by `ExternalSystemRecordID` and preventing infinite loops.
 */
async function fetchAllMessagesPaged(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  receivedAfter: Date | undefined,
  extraContextData: Record<string, unknown>,
  pageSize: number = SYNC_PAGE_SIZE,
): Promise<PagedFetchResult> {
  const seen = new Set<string>();
  const collected: GetMessageMessage[] = [];
  const htmlByMessageId = new Map<string, string>();
  let receivedBefore: Date | undefined;

  for (let page = 0; page < MAX_SYNC_PAGES; page++) {
    const res = await driver.GetMessages(
      {
        Identifier: mailbox,
        NumMessages: pageSize,
        ReceivedAfter: receivedAfter,
        ReceivedBefore: receivedBefore,
        ContextData: extraContextData,
      },
      credentials,
    );
    if (!res.Success) {
      const msg = res.ErrorMessage || 'GetMessages failed.';
      const status: MJInboxAccountEntity['HealthStatus'] = /401|auth|token/i.test(msg)
        ? 'Reauth Required'
        : /429|throttl/i.test(msg)
          ? 'Throttled'
          : 'Disconnected';
      throw new InboxChannelError(msg, status);
    }
    const batch = res.Messages ?? [];
    const sourceArr = Array.isArray(res.SourceData) ? res.SourceData : [];
    let addedThisPage = 0;
    let oldestMs = Number.POSITIVE_INFINITY;

    for (let i = 0; i < batch.length; i++) {
      const raw = batch[i];
      const id = raw.ExternalSystemRecordID?.trim();
      if (!id) continue;
      const msgDate = raw.ReceivedAt ?? raw.SentAt ?? raw.CreatedAt;
      const msgMs = msgDate ? new Date(msgDate).getTime() : Number.NaN;
      if (!Number.isNaN(msgMs) && msgMs < oldestMs) {
        oldestMs = msgMs;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      collected.push(raw);
      const html = extractRawHtmlFromSourceItem(sourceArr[i]);
      if (html) htmlByMessageId.set(id, html);
      addedThisPage++;
    }

    if (batch.length < pageSize || addedThisPage === 0 || !Number.isFinite(oldestMs)) {
      break;
    }
    if (receivedBefore && oldestMs >= receivedBefore.getTime()) {
      break;
    }
    receivedBefore = new Date(oldestMs);
  }

  return { Messages: collected, HtmlByMessageId: htmlByMessageId };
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
  const toRecipients = input.Recipients.filter((r) => (r.Role ?? 'To') === 'To').map((r) => r.Address.trim()).filter(Boolean);
  const effectiveToList = toRecipients.length > 0 ? toRecipients : input.Recipients.map((r) => r.Address.trim()).filter(Boolean);
  const cc = input.Recipients.filter((r) => r.Role === 'CC').map((r) => r.Address.trim()).filter(Boolean);
  const bcc = input.Recipients.filter((r) => r.Role === 'BCC').map((r) => r.Address.trim()).filter(Boolean);
  const msg = new ProcessedMessageServer();
  msg.From = from;
  msg.To = effectiveToList[0] ?? '';
  msg.ToRecipients = effectiveToList;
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
 * `SharedMailboxInboxProvider`.
 *
 * Security invariants (N-1, F-2):
 * - Rejects inactive channel types and inactive accounts.
 * - ALWAYS sets `disableEnvironmentFallback: true` so deployment-wide `AZURE_*` credentials
 *   can never be reached by a user-owned account.
 * - Connected-account OAuth tokens are resolved exclusively via `DefaultUserDelegatedOAuthTokenResolver`
 *   and bound to the verified connected-account identity (`token.ExternalEmail`), never to a
 *   user-editable `AddressOrHandle`.
 * - Organization `CredentialID` credentials are permitted ONLY for `Org Shared` accounts and
 *   are loaded/decrypted through `CredentialEngine.Instance.GetCredential` under caller auth.
 */
async function resolveGraphProviderAndCredentials(
  ctx: InboxChannelProviderContext,
  allowSend: boolean,
): Promise<{ driver: BaseCommunicationProvider; credentials: ProviderCredentialsBase; mailbox: string }> {
  if (!ctx.ChannelType.IsActive) {
    throw new InboxChannelError(
      `Channel type '${ctx.ChannelType.Name}' is inactive in this deployment.`,
      'Disconnected',
    );
  }
  if (!ctx.Account.IsActive) {
    throw new InboxChannelError(
      `Inbox account '${ctx.Account.DisplayLabel}' is inactive.`,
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

  if (ctx.Account.UserConnectedAccountID) {
    const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
    const token = await tokenResolver.ResolveTokenForCommunicationProvider(
      'Microsoft Graph',
      ctx.Principal.ContextUser,
      ctx.Provider,
      { ConnectedAccountID: ctx.Account.UserConnectedAccountID },
    );
    if (!token || !UUIDsEqual(token.ConnectedAccountID, ctx.Account.UserConnectedAccountID)) {
      throw new InboxChannelError(
        `Connected account '${ctx.Account.UserConnectedAccountID}' requires re-authentication or does not belong to the caller.`,
        'Reauth Required',
      );
    }
    const verifiedMailbox = token.ExternalEmail?.trim();
    if (!verifiedMailbox) {
      throw new InboxChannelError(
        `Connected account '${ctx.Account.UserConnectedAccountID}' is missing a verified external email identity.`,
        'Reauth Required',
      );
    }
    const credentials: ProviderCredentialsBase = BuildDelegatedProviderCredentials(token, {
      AllowSend: allowSend,
    });
    return { driver, credentials, mailbox: verifiedMailbox };
  }

  if (ctx.Account.CredentialID) {
    if (ctx.Account.AccountScope !== 'Org Shared') {
      throw new InboxChannelError(
        `Personal Inbox account '${ctx.Account.DisplayLabel}' may not use an organization CredentialID; connect a personal OAuth account instead.`,
        'Reauth Required',
      );
    }
    await CredentialEngine.Instance.Config(false, ctx.Principal.ContextUser);
    let resolved;
    try {
      resolved = await CredentialEngine.Instance.GetCredential('', {
        credentialId: ctx.Account.CredentialID,
        contextUser: ctx.Principal.ContextUser,
        subsystem: 'Communication',
      });
    } catch (err) {
      throw new InboxChannelError(
        `Credential '${ctx.Account.CredentialID}' could not be loaded for caller: ${err instanceof Error ? err.message : String(err)}`,
        'Reauth Required',
      );
    }
    const credentials: ProviderCredentialsBase = {
      ...resolved.values,
      disableEnvironmentFallback: true,
    };
    const configuredMailbox =
      (typeof resolved.values.accountEmail === 'string' && resolved.values.accountEmail.trim()) ||
      ctx.Account.AddressOrHandle?.trim();
    if (!configuredMailbox) {
      throw new InboxChannelError(
        `Shared mailbox account '${ctx.Account.DisplayLabel}' is missing a configured mailbox address.`,
        'Disconnected',
      );
    }
    return { driver, credentials, mailbox: configuredMailbox };
  }

  throw new InboxChannelError(
    `Account '${ctx.Account.DisplayLabel}' has neither UserConnectedAccountID nor an org-scoped CredentialID configured.`,
    'Reauth Required',
  );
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
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, false);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const fetched = await fetchAllMessagesPaged(
      driver,
      credentials,
      mailbox,
      receivedAfter,
      { Email: mailbox, ReturnAsPlainText: true },
    );
    return persistFetchedMessages(ctx, fetched.Messages, fetched.HtmlByMessageId);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, true);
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
    const [ownedRes, sharedPermRes] = await Promise.all([
      rv.RunView<MJConversationEntity>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `UserID = '${EscapeSQLString(ctx.Principal.UserID)}' AND IsArchived = 0`,
          OrderBy: '__mj_UpdatedAt DESC',
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      ),
      rv.RunView<Pick<MJResourcePermissionEntity, 'ResourceRecordID'>>(
        {
          EntityName: 'MJ: Resource Permissions',
          Fields: ['ResourceRecordID'],
          ExtraFilter:
            `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
            `UserID = '${EscapeSQLString(ctx.Principal.UserID)}' AND ` +
            `Status = 'Approved'`,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      ),
    ]);
    if (!ownedRes.Success) {
      throw new InboxChannelError(`Failed to sync MJ Conversations: ${ownedRes.ErrorMessage}`, 'Disconnected');
    }

    const conversationsById = new Map<string, MJConversationEntity>();
    for (const c of ownedRes.Results) {
      conversationsById.set(c.ID.toLowerCase(), c);
    }
    const sharedConvIds = (sharedPermRes.Success ? sharedPermRes.Results : [])
      .map((p) => p.ResourceRecordID)
      .filter((id) => id && !conversationsById.has(id.toLowerCase()));
    if (sharedConvIds.length > 0) {
      const inList = sharedConvIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const sharedConvRes = await rv.RunView<MJConversationEntity>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `ID IN (${inList}) AND IsArchived = 0`,
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      );
      if (sharedConvRes.Success) {
        for (const c of sharedConvRes.Results) {
          conversationsById.set(c.ID.toLowerCase(), c);
        }
      }
    }

    const conversations = [...conversationsById.values()];
    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    let newestCursorMs = -1;

    for (const conv of conversations) {
      const [detailsRes, permRes] = await Promise.all([
        rv.RunView<MJConversationDetailEntity>(
          {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ConversationID = '${EscapeSQLString(conv.ID)}' AND HiddenToUser = 0`,
            OrderBy: '__mj_CreatedAt ASC',
            ResultType: 'entity_object',
          },
          ctx.Principal.ContextUser,
        ),
        rv.RunView<Pick<MJResourcePermissionEntity, 'UserID'>>(
          {
            EntityName: 'MJ: Resource Permissions',
            Fields: ['UserID'],
            ExtraFilter:
              `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
              `ResourceRecordID = '${EscapeSQLString(conv.ID)}' AND ` +
              `Type = 'User' AND Status = 'Approved' AND UserID IS NOT NULL`,
            ResultType: 'simple',
          },
          ctx.Principal.ContextUser,
        ),
      ]);
      if (!detailsRes.Success) {
        continue;
      }

      const participantIds = new Set<string>();
      if (conv.UserID) participantIds.add(conv.UserID);
      for (const p of permRes.Success ? permRes.Results : []) {
        if (p.UserID) participantIds.add(p.UserID);
      }
      for (const d of detailsRes.Results) {
        if (d.UserID) participantIds.add(d.UserID);
      }

      const userMap = await loadUsersByIds(ctx, [...participantIds]);
      for (const detail of detailsRes.Results) {
        const senderId = detail.UserID || conv.UserID;
        const isOutbound = Boolean(senderId && UUIDsEqual(senderId, ctx.Principal.UserID));
        const senderInfo = senderId ? userMap.get(senderId.toLowerCase()) : undefined;
        const senderEmail = senderInfo?.Email?.trim() || (isOutbound ? ctx.Principal.ContextUser.Email : null);
        const senderName = senderInfo?.Name?.trim() || (isOutbound ? ctx.Principal.ContextUser.Name : 'Collaborator');

        const recipients: InboxRecipient[] = [];
        for (const [idLower, u] of userMap.entries()) {
          if (senderId && idLower === senderId.toLowerCase()) continue;
          if (!u.Email?.trim()) continue;
          recipients.push({
            Address: u.Email.trim(),
            Name: u.Name?.trim() || undefined,
            Role: 'To',
            IsExternal: false,
          });
        }

        const msgTime = detail.__mj_CreatedAt ? new Date(detail.__mj_CreatedAt) : new Date();
        if (msgTime.getTime() > newestCursorMs) {
          newestCursorMs = msgTime.getTime();
        }

        const outcome = await upsertSyncedMessage(ctx, {
          ProviderThreadID: conv.ID,
          ProviderMessageID: detail.ID,
          Direction: isOutbound ? 'Outbound' : 'Inbound',
          SenderName: senderName,
          SenderAddress: senderEmail,
          Recipients: recipients,
          Subject: conv.Name ?? 'MJ Collaboration',
          BodyPlainText: detail.Message,
          SentAt: msgTime,
          ReceivedAt: msgTime,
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
      NextCursorJSON: newestCursorMs >= 0
        ? JSON.stringify({ syncedAt: new Date(newestCursorMs).toISOString() })
        : ctx.Account.SyncCursorJSON ?? undefined,
      NewMessageIDs: newMessageIds,
    };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    // Resolve and validate all recipients as active MJ users (reject unreachable/external recipients).
    const recipientUsers: Array<Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>> = [];
    if (input.Recipients.length > 0) {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const emailFilters = input.Recipients.map((r) => `Email = '${EscapeSQLString(r.Address.trim().toLowerCase())}'`);
      const userRes = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>>(
        {
          EntityName: 'MJ: Users',
          Fields: ['ID', 'Email', 'IsActive'],
          ExtraFilter: `(${emailFilters.join(' OR ')})`,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!userRes.Success) {
        throw new InboxChannelError(
          `Unable to verify MJ Collaboration recipients: ${userRes.ErrorMessage ?? 'query failed'}`,
        );
      }
      const activeByEmail = new Map<string, Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>>();
      for (const u of userRes.Results) {
        if (u.IsActive !== false && u.Email) {
          activeByEmail.set(u.Email.trim().toLowerCase(), u);
        }
      }
      const unreachable: string[] = [];
      for (const r of input.Recipients) {
        const match = activeByEmail.get(r.Address.trim().toLowerCase());
        if (!match) {
          unreachable.push(r.Address.trim());
        } else {
          recipientUsers.push(match);
        }
      }
      if (unreachable.length > 0) {
        throw new InboxChannelError(
          `MJ Collaboration cannot deliver to non-MJ or inactive recipient(s): ${unreachable.join(', ')}.`,
        );
      }
    }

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

    // N-3: Grant real MJ: Resource Permissions to every recipient (other than sender) so they can actually read/reply!
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    for (const recipient of recipientUsers) {
      if (UUIDsEqual(recipient.ID, ctx.Principal.UserID)) continue;
      const existingPerm = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Resource Permissions',
          Fields: ['ID'],
          ExtraFilter:
            `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
            `ResourceRecordID = '${EscapeSQLString(conversationId)}' AND ` +
            `UserID = '${EscapeSQLString(recipient.ID)}' AND Status = 'Approved'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!existingPerm.Success || existingPerm.Results.length === 0) {
        const perm = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>(
          'MJ: Resource Permissions',
          ctx.Principal.ContextUser,
        );
        perm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
        perm.ResourceRecordID = conversationId;
        perm.Type = 'User';
        perm.UserID = recipient.ID;
        perm.PermissionLevel = 'Edit';
        perm.Status = 'Approved';
        perm.SharedByUserID = ctx.Principal.UserID;
        if (!(await perm.Save())) {
          throw new InboxChannelError(
            `Failed to share MJ Collaboration conversation with '${recipient.Email}': ${perm.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
      }
    }

    const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>(
      'MJ: Conversation Details',
      ctx.Principal.ContextUser,
    );
    detail.ConversationID = conversationId;
    detail.UserID = ctx.Principal.UserID;
    detail.Role = 'User';
    detail.Message = NormalizeCanonicalText(input.BodyPlainText);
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
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, false);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const fetched = await fetchAllMessagesPaged(
      driver,
      credentials,
      mailbox,
      receivedAfter,
      { Email: mailbox, ReturnAsPlainText: true },
    );
    return persistFetchedMessages(ctx, fetched.Messages, fetched.HtmlByMessageId);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, true);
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

  private resolveLocalDriver(channelType: MJInboxChannelTypeEntity, account: MJInboxAccountEntity): {
    driver: LocalJsonCommunicationProvider;
    credentials: LocalJsonCommunicationCredentials;
    mailbox: string;
  } {
    if (!channelType.IsActive) {
      throw new InboxChannelError(
        `Channel type '${channelType.Name}' is inactive in this deployment.`,
        'Disconnected',
      );
    }
    if (!account.IsActive) {
      throw new InboxChannelError(
        `Inbox account '${account.DisplayLabel}' is inactive.`,
        'Disconnected',
      );
    }
    // Security (N-2): NEVER read mockDir from user-writable SyncPolicyJSON.
    // Only server environment configuration may enable LocalJsonMultiSource.
    const configuredDir = process.env[MJ_MOCK_COMM_DIR_ENV]?.trim();
    if (!configuredDir) {
      throw new InboxChannelError(
        `LocalJsonMultiSource requires the server ${MJ_MOCK_COMM_DIR_ENV} environment variable (account SyncPolicyJSON.mockDir is ignored).`,
        'Disconnected',
      );
    }
    const mailbox = account.AddressOrHandle?.trim();
    if (!mailbox || /[\\/]|\.\./.test(mailbox)) {
      throw new InboxChannelError(
        `Account '${account.DisplayLabel}' has a missing or invalid AddressOrHandle for LocalJsonMultiSource.`,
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
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const fetched = await fetchAllMessagesPaged(
      driver,
      credentials,
      mailbox,
      receivedAfter,
      { Email: mailbox },
      100,
    );
    return persistFetchedMessages(ctx, fetched.Messages, fetched.HtmlByMessageId);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const before = driver.LoadOrSeedMailbox(mailbox, credentials);
    const priorIds = new Set(before.Messages.map((m) => m.ID));

    if (
      (input.MessageKind === 'Reply' || input.MessageKind === 'Reply All' || input.MessageKind === 'Forward') &&
      input.ReplyToProviderMessageID
    ) {
      return dispatchViaCommunicationProvider(driver, credentials, mailbox, input);
    }

    const message = buildProcessedMessage(mailbox, input);
    message.ContextData = { Email: mailbox };
    const res = await driver.SendSingleMessage(message, credentials);
    if (!res.Success) {
      throw new InboxChannelError(res.Error || 'LocalJsonMultiSource SendSingleMessage failed.', 'Disconnected');
    }
    if (res.ProviderMessageID) {
      const after = driver.LoadOrSeedMailbox(mailbox, credentials);
      const created = after.Messages.find((m) => UUIDsEqual(m.ID, res.ProviderMessageID!));
      return {
        ProviderMessageID: res.ProviderMessageID,
        ProviderThreadID: created?.ThreadID ?? input.ThreadProviderID ?? res.ProviderMessageID,
        SentAt: created?.SentAt ?? created?.CreatedAt ?? new Date().toISOString(),
      };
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

async function loadUsersByIds(
  ctx: InboxChannelProviderContext,
  userIds: ReadonlyArray<string>,
): Promise<Map<string, Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>> {
  const out = new Map<string, Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>();
  if (userIds.length === 0) return out;
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const inList = userIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const res = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>(
    {
      EntityName: 'MJ: Users',
      Fields: ['ID', 'Name', 'Email'],
      ExtraFilter: `ID IN (${inList})`,
      ResultType: 'simple',
    },
    ctx.Principal.ContextUser,
  );
  if (res.Success) {
    for (const u of res.Results) {
      if (u.ID) out.set(u.ID.toLowerCase(), u);
    }
  }
  return out;
}

async function persistFetchedMessages(
  ctx: InboxChannelProviderContext,
  messages: ReadonlyArray<GetMessageMessage>,
  htmlByMessageId?: Map<string, string>,
): Promise<InboxChannelSyncResult> {
  let syncedThreads = 0;
  let syncedMessages = 0;
  const newMessageIds: string[] = [];
  let newestTimestampMs = -1;
  const internalDomains = ctx.InternalDomains ?? [];

  for (const raw of messages) {
    const providerMessageId = raw.ExternalSystemRecordID?.trim();
    if (!providerMessageId) {
      continue;
    }
    const providerThreadId = raw.ThreadID?.trim() || providerMessageId;
    const rawBody = raw.Body ?? '';
    const extractedHtml = htmlByMessageId?.get(providerMessageId) ?? (/<[a-zA-Z][^>]*>/.test(rawBody) ? rawBody : null);
    const plainBody = stripHtmlToPlainText(rawBody);
    const receivedAt = raw.ReceivedAt ?? raw.SentAt ?? raw.CreatedAt ?? new Date();
    const receivedMs = new Date(receivedAt).getTime();
    if (Number.isFinite(receivedMs) && receivedMs > newestTimestampMs) {
      newestTimestampMs = receivedMs;
    }

    const recipients = toInboxRecipients(raw, internalDomains);
    const outcome = await upsertSyncedMessage(ctx, {
      ProviderThreadID: providerThreadId,
      ProviderMessageID: providerMessageId,
      Direction: raw.Direction ?? 'Inbound',
      SenderName: raw.From,
      SenderAddress: raw.From,
      Recipients: recipients,
      Subject: raw.Subject ?? '(No Subject)',
      BodyPlainText: plainBody,
      BodyHTML: extractedHtml,
      SentAt: raw.SentAt ?? null,
      ReceivedAt: receivedAt,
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
    NextCursorJSON:
      newestTimestampMs >= 0
        ? JSON.stringify({ syncedAt: new Date(newestTimestampMs).toISOString() })
        : ctx.Account.SyncCursorJSON ?? undefined,
    NewMessageIDs: newMessageIds,
  };
}

async function lookupSentMessageReceipt(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  subject: string,
  sentAfter: Date,
  fallbackThreadId: string | null | undefined,
): Promise<InboxDispatchReceipt> {
  const sentIso = new Date().toISOString();
  try {
    const lookback = new Date(sentAfter.getTime() - 5_000);
    const res = await driver.GetMessages(
      { Identifier: mailbox, NumMessages: 10, ReceivedAfter: lookback, ContextData: { Email: mailbox } },
      credentials,
    );
    if (res.Success && Array.isArray(res.Messages)) {
      const normalizedSubject = subject.trim().toLowerCase();
      const match = res.Messages.find(
        (m) =>
          m.Direction === 'Outbound' &&
          m.ExternalSystemRecordID &&
          (!normalizedSubject || (m.Subject ?? '').trim().toLowerCase() === normalizedSubject),
      );
      if (match?.ExternalSystemRecordID) {
        return {
          ProviderMessageID: match.ExternalSystemRecordID,
          ProviderThreadID: match.ThreadID || fallbackThreadId || match.ExternalSystemRecordID,
          SentAt: match.SentAt ? new Date(match.SentAt).toISOString() : sentIso,
        };
      }
    }
  } catch {
    // Best-effort lookup only: never fail after provider accepted the send (prevents double-sends).
  }
  const sentinelId = `graph-sent-${randomUUID()}`;
  return {
    ProviderMessageID: sentinelId,
    ProviderThreadID: fallbackThreadId || sentinelId,
    SentAt: sentIso,
  };
}

async function dispatchViaCommunicationProvider(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  input: InboxDispatchInput,
): Promise<InboxDispatchReceipt> {
  const now = new Date();
  const nowIso = now.toISOString();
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
        ContextData: { Email: mailbox },
      },
      credentials,
    );
    if (!res.Success) {
      throw new InboxChannelError(res.ErrorMessage || 'ForwardMessage failed.', 'Disconnected');
    }
    const resultObj = res.Result as { MessageID?: string; ThreadID?: string } | undefined;
    if (resultObj?.MessageID) {
      return {
        ProviderMessageID: resultObj.MessageID,
        ProviderThreadID: resultObj.ThreadID || input.ThreadProviderID || resultObj.MessageID,
        SentAt: nowIso,
      };
    }
    // Graph /forward returns 202 empty body: treat accepted send as Sent and look up real ID best-effort.
    return lookupSentMessageReceipt(driver, credentials, mailbox, input.Subject, now, input.ThreadProviderID);
  }

  if ((input.MessageKind === 'Reply' || input.MessageKind === 'Reply All') && input.ReplyToProviderMessageID) {
    const message = buildProcessedMessage(mailbox, input);
    const res = await driver.ReplyToMessage(
      {
        MessageID: input.ReplyToProviderMessageID,
        Message: message,
        ContextData: { Email: mailbox },
      },
      credentials,
    );
    if (!res.Success) {
      throw new InboxChannelError(res.ErrorMessage || 'ReplyToMessage failed.', 'Disconnected');
    }
    const resultObj = res.Result as { MessageID?: string; ThreadID?: string } | undefined;
    if (resultObj?.MessageID) {
      return {
        ProviderMessageID: resultObj.MessageID,
        ProviderThreadID: resultObj.ThreadID || input.ThreadProviderID || resultObj.MessageID,
        SentAt: nowIso,
      };
    }
    // Graph /reply returns 202 empty body: treat accepted send as Sent and look up real ID best-effort.
    return lookupSentMessageReceipt(driver, credentials, mailbox, input.Subject, now, input.ThreadProviderID);
  }

  const message = buildProcessedMessage(mailbox, input);
  message.ContextData = { Email: mailbox, saveToSentItems: true };
  const res = await driver.SendSingleMessage(message, credentials);
  if (!res.Success) {
    throw new InboxChannelError(res.Error || 'SendSingleMessage failed.', 'Disconnected');
  }
  const providerId = res.ProviderMessageID || (res as { ExternalSystemRecordID?: string }).ExternalSystemRecordID;
  if (providerId) {
    return {
      ProviderMessageID: providerId,
      ProviderThreadID: input.ThreadProviderID || providerId,
      SentAt: nowIso,
    };
  }
  // Graph /sendMail returns 202 empty body: NEVER throw after accepted send (avoids double-sends).
  return lookupSentMessageReceipt(driver, credentials, mailbox, input.Subject, now, input.ThreadProviderID);
}
