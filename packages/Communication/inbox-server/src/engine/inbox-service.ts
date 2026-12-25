import { randomUUID } from 'node:crypto';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
  MJAIAgentRequestEntity,
  MJInboxAccountEntity,
  MJInboxAgentExtensionEntity,
  MJInboxCategoryEntity,
  MJInboxChannelTypeEntity,
  MJInboxEntityLinkEntity,
  MJInboxEntityResolverEntity,
  MJInboxGovernancePolicyEntity,
  MJInboxMessageEntity,
  MJInboxPromotionSinkEntity,
  MJInboxRuleEntity,
  MJInboxThreadEntity,
  MJTagEntity,
  MJTaggedItemEntity,
  MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  VerifyAudienceHash,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
import {
  EvaluateSendGovernance,
  LoadAndResolveEffectiveInboxPolicy,
  type ResolvedInboxPolicyResult,
} from '../governance/governance-policy-engine.js';
import { ApplyRedactions, RunPromotionPreflight, type RedactionSpan } from '../promotion/promotion-service.js';
import { InboxChannelRegistry } from '../registries/base-channel-provider.js';
import {
  DeterministicT0Resolver,
  InboxEntityResolverRegistry,
} from '../registries/base-entity-resolver.js';
import { InboxPromotionSinkRegistry } from '../registries/inbox-promotion-sink-registry.js';
import { InboxAgentExtensionRegistry } from '../registries/inbox-agent-extension-registry.js';
import type { InboxPrincipalContext, InboxUISlotName } from '../registries/base-agent-extension.js';
import { InboxAIService } from '../ai/inbox-ai-service.js';

/** Default fallback HMAC secret key environment variable name. */
const DEFAULT_INBOX_HMAC_ENV = 'INBOX_HMAC_SECRET';

/** Fallback development-only HMAC key when env var is unset (never used for OAuth secrets). */
const FALLBACK_DEV_HMAC_KEY = 'mj-inbox-v3-dev-hmac-key';

/** Approval request expiration window in milliseconds (24 hours). */
const APPROVAL_REQUEST_TTL_MS = 24 * 60 * 60 * 1000; // gives human reviewers 1 day to approve/reject agent sends

/** Default thread query page size. */
const DEFAULT_THREAD_LIMIT = 50; // calm inbox stream page size

/**
 * Resolve the server HMAC secret used for canonical body digests and AudienceHash verification.
 */
export function ResolveInboxHmacSecret(explicitSecret?: string): string {
  return explicitSecret ?? process.env[DEFAULT_INBOX_HMAC_ENV] ?? FALLBACK_DEV_HMAC_KEY;
}

/**
 * Construct a strict non-System {@link InboxPrincipalContext} from a `UserInfo`.
 */
export function CreatePrincipalContext(user: UserInfo): InboxPrincipalContext {
  return {
    UserID: user.ID,
    ContextUser: user,
    IsSystem: false,
  };
}

/**
 * Core orchestration service for the MemberJunction Unified Inbox v3 Primitive.
 * All data operations run strictly under the calling `UserInfo` (principal-scoped RLS/FLS).
 */
export class InboxService {
  public readonly ChannelRegistry = new InboxChannelRegistry();
  public readonly ResolverRegistry = new InboxEntityResolverRegistry();
  public readonly PromotionSinkRegistry = new InboxPromotionSinkRegistry();
  public readonly AgentExtensionRegistry = new InboxAgentExtensionRegistry();
  public readonly AIService: InboxAIService;

  private readonly hmacSecret: string;

  constructor(options?: { HmacSecret?: string; AIService?: InboxAIService }) {
    this.hmacSecret = ResolveInboxHmacSecret(options?.HmacSecret);
    this.AIService = options?.AIService ?? new InboxAIService();
  }

  /**
   * List active channel types, the user's Inbox accounts, and connected-account onboarding
   * status directly from `MJ: User Connected Accounts` (`My Connected Accounts`).
   */
  public async ListChannels(
    provider: IMetadataProvider,
    user: UserInfo,
    includeInactive: boolean = false,
  ): Promise<{
    ChannelTypes: MJInboxChannelTypeEntity[];
    Accounts: MJInboxAccountEntity[];
    ConnectedAccounts: MJUserConnectedAccountEntity[];
  }> {
    const rv = RunView.FromMetadataProvider(provider);
    const activeClause = includeInactive ? '' : 'IsActive = 1';
    const [chRes, accRes, ucaRes] = await Promise.all([
      rv.RunView<MJInboxChannelTypeEntity>(
        { EntityName: 'MJ: Inbox Channel Types', ExtraFilter: activeClause, ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJInboxAccountEntity>(
        { EntityName: 'MJ: Inbox Accounts', ExtraFilter: activeClause, ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJUserConnectedAccountEntity>(
        {
          EntityName: 'MJ: User Connected Accounts',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}'`,
          ResultType: 'entity_object',
        },
        user,
      ),
    ]);

    return {
      ChannelTypes: chRes.Success ? chRes.Results : [],
      Accounts: accRes.Success ? accRes.Results : [],
      ConnectedAccounts: ucaRes.Success ? ucaRes.Results : [],
    };
  }

  /**
   * Trigger incremental sync for an account via its registered `BaseInboxChannelProvider`.
   */
  public async SyncAccount(
    provider: IMetadataProvider,
    user: UserInfo,
    accountId: string,
    forceFullSync: boolean = false,
  ): Promise<{ Success: boolean; SyncedThreads: number; SyncedMessages: number; ErrorMessage?: string }> {
    const account = await this.loadAccount(provider, user, accountId);
    if (!account) {
      return { Success: false, SyncedThreads: 0, SyncedMessages: 0, ErrorMessage: 'Inbox account not found.' };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType) {
      return { Success: false, SyncedThreads: 0, SyncedMessages: 0, ErrorMessage: 'Channel type not found.' };
    }

    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    const result = await driver.SyncAccount(
      { Provider: provider, Principal: CreatePrincipalContext(user), ChannelType: channelType, Account: account },
      forceFullSync,
    );

    account.SyncCursorJSON = result.NextCursorJSON ?? account.SyncCursorJSON;
    account.LastSyncedAt = new Date();
    account.HealthStatus = 'Healthy';
    account.LastSyncError = null;
    await account.Save();

    return { Success: true, SyncedThreads: result.SyncedThreads, SyncedMessages: result.SyncedMessages };
  }

  /**
   * List principal-scoped threads with optional filters, including native tag filters.
   */
  public async ListThreads(
    provider: IMetadataProvider,
    user: UserInfo,
    filters: {
      AccountID?: string;
      Status?: string;
      CategoryID?: string;
      Priority?: string;
      UnreadOnly?: boolean;
      TagName?: string;
      Query?: string;
      Limit?: number;
    },
  ): Promise<{ Threads: MJInboxThreadEntity[]; TotalCount: number }> {
    const clauses: string[] = [`OwnerUserID = '${EscapeSQLString(user.ID)}'`, `DeletionState = 'Active'`];
    if (filters.AccountID) clauses.push(`AccountID = '${EscapeSQLString(filters.AccountID)}'`);
    if (filters.Status) clauses.push(`Status = '${EscapeSQLString(filters.Status)}'`);
    if (filters.CategoryID) clauses.push(`TriageCategoryID = '${EscapeSQLString(filters.CategoryID)}'`);
    if (filters.Priority) clauses.push(`TriagePriority = '${EscapeSQLString(filters.Priority)}'`);
    if (filters.UnreadOnly) clauses.push('IsRead = 0');
    if (filters.Query && filters.Query.trim()) {
      const q = EscapeSQLString(filters.Query.trim());
      clauses.push(`(Subject LIKE '%${q}%' OR Snippet LIKE '%${q}%')`);
    }

    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: clauses.join(' AND '),
        OrderBy: 'LastMessageAt DESC',
        MaxRows: filters.Limit ?? DEFAULT_THREAD_LIMIT,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!res.Success) {
      return { Threads: [], TotalCount: 0 };
    }

    let threads = res.Results;
    if (filters.TagName && filters.TagName.trim()) {
      const taggedIds = await this.loadThreadIdsForTag(provider, user, filters.TagName.trim());
      threads = threads.filter((t) => taggedIds.has(t.ID.toLowerCase()));
    }
    return { Threads: threads, TotalCount: threads.length };
  }

  /**
   * Load full thread details with ordered messages, principal-bound entity links,
   * native tags from `MJ: Tags` / `MJ: Tagged Items`, and computed `AudienceHash`.
   */
  public async GetThread(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
  ): Promise<{
    Thread: MJInboxThreadEntity | null;
    Messages: MJInboxMessageEntity[];
    Links: MJInboxEntityLinkEntity[];
    Tags: string[];
    AudienceHash: string | null;
  }> {
    const rv = RunView.FromMetadataProvider(provider);
    const threadRes = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!threadRes.Success || threadRes.Results.length === 0) {
      return { Thread: null, Messages: [], Links: [], Tags: [], AudienceHash: null };
    }

    const thread = threadRes.Results[0];
    const [msgRes, linkRes, tags] = await Promise.all([
      rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID = '${EscapeSQLString(thread.ID)}'`,
          OrderBy: 'ReceivedAt ASC, SentAt ASC',
          ResultType: 'entity_object',
        },
        user,
      ),
      rv.RunView<MJInboxEntityLinkEntity>(
        {
          EntityName: 'MJ: Inbox Entity Links',
          ExtraFilter: `ThreadID = '${EscapeSQLString(thread.ID)}' AND (ResolvedForUserID = '${EscapeSQLString(user.ID)}' OR LinkKind = 'Shared Snapshot')`,
          ResultType: 'entity_object',
        },
        user,
      ),
      this.loadTagsForThread(provider, user, thread.ID),
    ]);

    const messages = msgRes.Success ? msgRes.Results : [];
    const recipients = collectThreadRecipients(messages);
    return {
      Thread: thread,
      Messages: messages,
      Links: linkRes.Success ? linkRes.Results : [],
      Tags: tags,
      AudienceHash: recipients.length > 0 ? ComputeAudienceHash(recipients, this.hmacSecret) : null,
    };
  }

  /**
   * Queue a brand-new composed message or Reply / Reply All / Forward through the
   * 3-tier monotonic governance check, External-Audience `AudienceHash` TOCTOU guard,
   * and Server Undo Outbox grace window.
   */
  public async SendOrReply(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID?: string;
      ThreadID?: string | null;
      MessageKind: MJInboxMessageEntity['MessageKind'];
      Recipients: InboxRecipient[];
      Subject: string;
      BodyPlainText: string;
      BodyHTML?: string | null;
      ExpectedAudienceHash?: string;
      ExternalAcknowledged?: boolean;
      InitiatedByAgentRunID?: string | null;
      ActionExecutionLogID?: string | null;
      ForceAgentGovernance?: boolean;
    },
  ): Promise<{
    Success: boolean;
    ThreadID?: string;
    MessageID?: string;
    OutboxState: MJInboxMessageEntity['OutboxState'];
    OutboxSendsAt?: string;
    AudienceHash?: string;
    ApprovalRequestID?: string;
    ErrorMessage?: string;
  }> {
    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const recipients = classifyRecipients(input.Recipients, resolvedPolicy.EffectivePolicy.InternalDomains);
    const hasExternal = recipients.some((r) => r.IsExternal);
    const audienceHash = ComputeAudienceHash(recipients, this.hmacSecret);

    // TOCTOU guardrail check whenever caller supplied an expected AudienceHash.
    if (input.ExpectedAudienceHash && !VerifyAudienceHash(recipients, input.ExpectedAudienceHash, this.hmacSecret)) {
      return {
        Success: false,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: 'Audience changed since preview (AudienceHash TOCTOU check failed). Please re-review recipients.',
      };
    }

    const isAgentInitiated = Boolean(input.InitiatedByAgentRunID || input.ForceAgentGovernance);
    if (!isAgentInitiated && hasExternal && !input.ExternalAcknowledged) {
      return {
        Success: false,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: 'External recipients detected. Explicit ExternalAcknowledged confirmation is required.',
      };
    }

    const thread = input.ThreadID ? await this.loadOwnedThread(provider, user, input.ThreadID) : null;
    const accountId = input.AccountID ?? thread?.AccountID;
    if (!accountId) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'AccountID or valid ThreadID is required.' };
    }
    const account = await this.loadAccount(provider, user, accountId);
    if (!account) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Inbox account not found.' };
    }

    const recentAgentSends = isAgentInitiated ? await this.countAgentSendsLastHour(provider, user) : 0;
    const decision = EvaluateSendGovernance(
      resolvedPolicy,
      account.ChannelTypeID,
      hasExternal,
      recentAgentSends,
      isAgentInitiated,
    );

    const activeThread = thread ?? (await this.createOutboundThread(provider, user, account.ID, input.Subject, input.BodyPlainText, hasExternal));
    if (!activeThread) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Failed to create outbound thread.' };
    }

    const msg = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
    msg.ThreadID = activeThread.ID;
    msg.AccountID = account.ID;
    msg.OwnerUserID = user.ID;
    msg.ProviderMessageID = `local-out-${randomUUID()}`;
    msg.Direction = 'Outbound';
    msg.MessageKind = input.MessageKind;
    msg.SenderName = user.Name;
    msg.SenderAddress = user.Email;
    msg.RecipientsJSON = JSON.stringify(recipients);
    msg.Subject = input.Subject;
    msg.BodyPlainText = input.BodyPlainText;
    msg.BodyHTML = input.BodyHTML ?? null;
    msg.CanonicalDigest = ComputeCanonicalDigest(input.BodyPlainText, this.hmacSecret);
    msg.SentAt = new Date();
    msg.ReceivedAt = new Date();
    msg.IsRead = true;
    msg.AudienceHash = audienceHash;
    msg.ExternalAcknowledged = Boolean(input.ExternalAcknowledged);
    msg.InitiatedByAgentRunID = input.InitiatedByAgentRunID ?? null;
    msg.ActionExecutionLogID = input.ActionExecutionLogID ?? null;
    msg.GovernanceDecisionJSON = JSON.stringify(decision);

    if (isAgentInitiated && !decision.AllowedToSend) {
      const approvalId = await this.createApprovalRequest(
        provider,
        user,
        input.Subject,
        input.BodyPlainText,
        recipients,
        decision.Reasons,
        input.InitiatedByAgentRunID ?? null,
      );
      msg.AuthoredBy = 'Agent Draft Unedited';
      msg.IsDraft = true;
      msg.OutboxState = 'Pending Approval';
      msg.ApprovalRequestID = approvalId;
      const saved = await msg.Save();
      if (!saved) {
        return { Success: false, OutboxState: 'None', ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save draft.' };
      }
      return {
        Success: true,
        ThreadID: activeThread.ID,
        MessageID: msg.ID,
        OutboxState: 'Pending Approval',
        AudienceHash: audienceHash,
        ApprovalRequestID: approvalId ?? undefined,
      };
    }

    const undoWindowSec = Math.max(0, decision.UndoWindowSeconds);
    const sendsAt = new Date(Date.now() + undoWindowSec * 1000);
    msg.AuthoredBy = isAgentInitiated ? 'Agent Auto Send' : 'Human';
    msg.IsDraft = false;
    msg.OutboxState = undoWindowSec > 0 ? 'Queued Undo' : 'Sent';
    msg.OutboxSendsAt = undoWindowSec > 0 ? sendsAt : new Date();

    const saved = await msg.Save();
    if (!saved) {
      return { Success: false, OutboxState: 'None', ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save outbound message.' };
    }

    activeThread.LastMessageAt = new Date();
    activeThread.MessageCount = (activeThread.MessageCount ?? 0) + 1;
    await activeThread.Save();

    return {
      Success: true,
      ThreadID: activeThread.ID,
      MessageID: msg.ID,
      OutboxState: msg.OutboxState,
      OutboxSendsAt: msg.OutboxSendsAt?.toISOString(),
      AudienceHash: audienceHash,
    };
  }

  /**
   * Cancel a message queued inside the Server Undo Outbox before its grace window elapses.
   */
  public async CancelUndoOutbox(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!res.Success || res.Results.length === 0) {
      return { Success: false, ErrorMessage: 'Message not found.' };
    }
    const msg = res.Results[0];
    if (msg.OutboxState !== 'Queued Undo') {
      return { Success: false, ErrorMessage: `Message cannot be undone in state '${msg.OutboxState}'.` };
    }
    msg.OutboxState = 'Cancelled';
    msg.IsDraft = true;
    const saved = await msg.Save();
    return saved
      ? { Success: true }
      : { Success: false, ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to cancel message.' };
  }

  /**
   * Flush elapsed `Queued Undo` messages through their registered channel provider.
   */
  public async FlushDueOutboxMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    now: Date = new Date(),
  ): Promise<number> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND OutboxState = 'Queued Undo'`,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!res.Success) {
      return 0;
    }

    let flushed = 0;
    for (const msg of res.Results) {
      if (msg.OutboxSendsAt && msg.OutboxSendsAt.getTime() > now.getTime()) {
        continue;
      }
      const account = await this.loadAccount(provider, user, msg.AccountID);
      const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
      if (!account || !channelType) {
        continue;
      }
      const driver = this.ChannelRegistry.ResolveDriver(channelType);
      const recipients = parseRecipients(msg.RecipientsJSON);
      await driver.DispatchMessage(
        { Provider: provider, Principal: CreatePrincipalContext(user), ChannelType: channelType, Account: account },
        {
          MessageKind: msg.MessageKind,
          Recipients: recipients,
          Subject: msg.Subject ?? '',
          BodyPlainText: msg.BodyPlainText ?? '',
          BodyHTML: msg.BodyHTML,
        },
      );
      msg.OutboxState = 'Sent';
      msg.SentAt = new Date();
      if (await msg.Save()) {
        flushed++;
      }
    }
    return flushed;
  }

  /**
   * Attach tags to an `MJ: Inbox Threads` record using MJ's native `MJ: Tags` & `MJ: Tagged Items`.
   */
  public async ApplyNativeTags(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    tagNames: ReadonlyArray<string>,
  ): Promise<string[]> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity || tagNames.length === 0) {
      return [];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const applied: string[] = [];
    for (const rawName of tagNames) {
      const name = rawName.trim();
      if (!name) continue;
      const existingTag = await rv.RunView<MJTagEntity>(
        { EntityName: 'MJ: Tags', ExtraFilter: `Name = '${EscapeSQLString(name)}'`, MaxRows: 1, ResultType: 'entity_object' },
        user,
      );
      let tag = existingTag.Success && existingTag.Results.length > 0 ? existingTag.Results[0] : null;
      if (!tag) {
        tag = await provider.GetEntityObject<MJTagEntity>('MJ: Tags', user);
        tag.Name = name;
        tag.DisplayName = name;
        if (!(await tag.Save())) continue;
      }

      const existingLink = await rv.RunView<MJTaggedItemEntity>(
        {
          EntityName: 'MJ: Tagged Items',
          ExtraFilter: `TagID = '${EscapeSQLString(tag.ID)}' AND EntityID = '${EscapeSQLString(threadEntity.ID)}' AND RecordID = '${EscapeSQLString(threadId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (!existingLink.Success || existingLink.Results.length === 0) {
        const item = await provider.GetEntityObject<MJTaggedItemEntity>('MJ: Tagged Items', user);
        item.TagID = tag.ID;
        item.EntityID = threadEntity.ID;
        item.RecordID = threadId;
        item.Weight = 1;
        await item.Save();
      }
      applied.push(name);
    }
    return applied;
  }

  /**
   * Preview promotion pre-flight findings & click-to-redact output.
   */
  public async PreviewPromotion(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    messageId: string | undefined,
    redactionSpans: ReadonlyArray<RedactionSpan>,
  ): Promise<{ Success: boolean; RedactedText: string; Warnings: ReturnType<typeof RunPromotionPreflight>; HasBlockingWarnings: boolean; ErrorMessage?: string }> {
    const data = await this.GetThread(provider, user, threadId);
    if (!data.Thread) {
      return { Success: false, RedactedText: '', Warnings: [], HasBlockingWarnings: false, ErrorMessage: 'Thread not found.' };
    }
    const targetMsg = messageId ? data.Messages.find((m) => UUIDsEqual(m.ID, messageId)) : data.Messages[data.Messages.length - 1];
    const sourceText = targetMsg?.BodyPlainText ?? data.Thread.Snippet ?? '';
    const redacted = ApplyRedactions(sourceText, redactionSpans, this.hmacSecret);
    const warnings = RunPromotionPreflight(redacted.RedactedText, data.Thread.IsExternalAudience);
    return {
      Success: true,
      RedactedText: redacted.RedactedText,
      Warnings: warnings,
      HasBlockingWarnings: warnings.some((w) => w.Severity === 'Blocking'),
    };
  }

  /**
   * Attach a thread/message to an MJ record as either `Private Link` or redacted `Shared Snapshot`.
   */
  public async AttachToRecord(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      ThreadID: string;
      MessageID?: string;
      TargetEntityID: string;
      TargetRecordID: string;
      Mode: 'Private Link' | 'Shared Snapshot';
      SinkDriverClass?: string;
      RedactionSpans?: ReadonlyArray<RedactionSpan>;
      AcknowledgeWarnings?: boolean;
    },
  ): Promise<{ Success: boolean; LinkID?: string; LinkKind?: string; SinkRecordID?: string; ErrorMessage?: string }> {
    const data = await this.GetThread(provider, user, input.ThreadID);
    if (!data.Thread) {
      return { Success: false, ErrorMessage: 'Thread not found.' };
    }
    const resolver = await this.loadDefaultResolver(provider, user);
    if (!resolver) {
      return { Success: false, ErrorMessage: 'No enabled Inbox Entity Resolver found.' };
    }

    const link = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
    link.ThreadID = data.Thread.ID;
    link.MessageID = input.MessageID ?? null;
    link.ResolvedForUserID = user.ID;
    link.TargetEntityID = input.TargetEntityID;
    link.TargetRecordID = input.TargetRecordID;
    link.ResolverID = resolver.ID;
    link.LinkKind = input.Mode;
    link.Confidence = 1;
    link.State = 'Confirmed';

    if (input.Mode === 'Shared Snapshot') {
      const targetMsg = input.MessageID ? data.Messages.find((m) => UUIDsEqual(m.ID, input.MessageID)) : data.Messages[data.Messages.length - 1];
      const sourceText = targetMsg?.BodyPlainText ?? data.Thread.Snippet ?? '';
      const redacted = ApplyRedactions(sourceText, input.RedactionSpans ?? [], this.hmacSecret);
      const warnings = RunPromotionPreflight(redacted.RedactedText, data.Thread.IsExternalAudience);
      if (warnings.some((w) => w.Severity === 'Blocking') && !input.AcknowledgeWarnings) {
        return { Success: false, ErrorMessage: 'Blocking pre-flight warnings detected. Redact sensitive content or acknowledge warnings.' };
      }

      const sinkRow = await this.loadPromotionSink(provider, user, input.SinkDriverClass ?? 'CoreInboxSnapshot');
      if (!sinkRow) {
        return { Success: false, ErrorMessage: `Promotion sink '${input.SinkDriverClass ?? 'CoreInboxSnapshot'}' not found.` };
      }
      const sinkDriver = this.PromotionSinkRegistry.ResolveDriver(sinkRow.DriverClass);
      const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, input.TargetEntityID));
      const sinkRes = await sinkDriver.WriteSnapshot(
        CreatePrincipalContext(user),
        {
          ThreadID: data.Thread.ID,
          MessageID: input.MessageID ?? null,
          Subject: data.Thread.Subject,
          RedactedText: redacted.RedactedText,
          Redactions: redacted.AppliedRedactions,
          PreflightWarnings: warnings,
          PromotedAt: new Date().toISOString(),
        },
        {
          EntityID: input.TargetEntityID,
          EntityName: entityInfo?.Name ?? input.TargetEntityID,
          RecordID: input.TargetRecordID,
        },
      );

      link.PromotionSinkID = sinkRow.ID;
      link.SinkRecordID = sinkRes.SinkRecordID;
      link.RedactedSnapshotText = redacted.RedactedText;
      link.RedactionsJSON = JSON.stringify(redacted.AppliedRedactions);
      link.PreflightWarningsJSON = JSON.stringify(warnings);
      link.PromotedAt = new Date();
      data.Thread.PromotionState = 'Shared Snapshot';
    } else if (data.Thread.PromotionState === 'None') {
      data.Thread.PromotionState = 'Private Link';
    }

    if (!(await link.Save())) {
      return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to save entity link.' };
    }
    await data.Thread.Save();
    return { Success: true, LinkID: link.ID, LinkKind: link.LinkKind, SinkRecordID: link.SinkRecordID ?? undefined };
  }

  /**
   * Resolve a live RLS/FLS-checked hovercard for a target MJ record.
   */
  public async ResolveEntityHovercard(
    provider: IMetadataProvider,
    user: UserInfo,
    targetEntityId: string,
    targetRecordId: string,
  ): Promise<{ Allowed: boolean; EntityName?: string; RecordID?: string; DisplayName?: string; Fields?: Record<string, unknown>; Reason?: string }> {
    const resolver = new DeterministicT0Resolver();
    const res = await resolver.VerifyLiveRecordAccess(provider, CreatePrincipalContext(user), targetEntityId, targetRecordId);
    return { ...res, RecordID: targetRecordId };
  }

  /**
   * Return UI slot contributions from enabled `MJ: Inbox Agent Extensions`.
   * Returns `{}` immediately with 0 calls when 0 extensions are enabled.
   */
  public async GetAgentSlotContributions(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId?: string,
    slotName?: InboxUISlotName,
  ): Promise<{ Contributions: Partial<Record<InboxUISlotName, unknown[]>>; EnabledExtensionCount: number }> {
    const rv = RunView.FromMetadataProvider(provider);
    const extRes = await rv.RunView<MJInboxAgentExtensionEntity>(
      { EntityName: 'MJ: Inbox Agent Extensions', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
      user,
    );
    if (!extRes.Success || extRes.Results.length === 0) {
      return { Contributions: {}, EnabledExtensionCount: 0 };
    }
    const thread = threadId ? await this.loadOwnedThread(provider, user, threadId) : null;
    const contributions = await this.AgentExtensionRegistry.CollectSlotContributions(
      CreatePrincipalContext(user),
      extRes.Results.map((e) => ({ DriverClass: e.DriverClass, IsEnabled: e.IsEnabled, Priority: e.Priority })),
      { ThreadID: thread?.ID ?? null, Subject: thread?.Subject ?? null, IsExternalAudience: thread?.IsExternalAudience ?? false },
      slotName,
    );
    return { Contributions: contributions, EnabledExtensionCount: extRes.Results.length };
  }

  /**
   * Save a rule (non-System callers may only edit personal `User`-scope rules).
   */
  public async SaveRule(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      RuleID?: string;
      Name: string;
      Description?: string;
      Scope?: MJInboxRuleEntity['Scope'];
      Priority?: number;
      ConditionsJSON: string;
      ActionsJSON: string;
      IsActive?: boolean;
    },
  ): Promise<{ Success: boolean; RuleID?: string; ErrorMessage?: string }> {
    const scope = input.Scope ?? 'User';
    if (scope !== 'User' && user.Type !== 'Owner') {
      return { Success: false, ErrorMessage: 'Only organization administrators may manage org-scoped rules.' };
    }
    const rv = RunView.FromMetadataProvider(provider);
    let rule: MJInboxRuleEntity;
    if (input.RuleID) {
      const existing = await rv.RunView<MJInboxRuleEntity>(
        { EntityName: 'MJ: Inbox Rules', ExtraFilter: `ID = '${EscapeSQLString(input.RuleID)}'`, MaxRows: 1, ResultType: 'entity_object' },
        user,
      );
      if (!existing.Success || existing.Results.length === 0) {
        return { Success: false, ErrorMessage: 'Rule not found.' };
      }
      rule = existing.Results[0];
    } else {
      rule = await provider.GetEntityObject<MJInboxRuleEntity>('MJ: Inbox Rules', user);
      rule.OwnerUserID = scope === 'User' ? user.ID : null;
    }
    rule.Name = input.Name;
    rule.Description = input.Description ?? null;
    rule.Scope = scope;
    rule.Priority = input.Priority ?? 100;
    rule.ConditionsJSON = input.ConditionsJSON;
    rule.ActionsJSON = input.ActionsJSON;
    rule.IsActive = input.IsActive ?? true;
    const saved = await rule.Save();
    return saved
      ? { Success: true, RuleID: rule.ID }
      : { Success: false, ErrorMessage: rule.LatestResult?.CompleteMessage ?? 'Failed to save rule.' };
  }

  /**
   * Save a governance policy row and return the newly resolved effective policy & locks.
   */
  public async SaveGovernancePolicy(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      PolicyID?: string;
      Name: string;
      Description?: string;
      ScopeLevel?: MJInboxGovernancePolicyEntity['ScopeLevel'];
      RoleID?: string;
      DepartmentKey?: string;
      Priority?: number;
      AllowExternalAutoSend?: boolean;
      AllowInternalAutoSend?: boolean;
      AllowAgentDrafting?: boolean;
      RequireApprovalForExternal?: boolean;
      MaxAutoSendsPerHour?: number;
      UndoWindowSeconds?: number;
      ReadDwellMs?: number;
      BusyChatCollapseThreshold?: number;
      BodyRetentionDays?: number;
      AllowedChannelTypeIDsJSON?: string;
      EnableAITriage?: boolean;
      DefaultTriagePromptID?: string;
      DefaultDraftPromptID?: string;
      DefaultEntityLinkPromptID?: string;
      ConfigJSON?: string;
      IsActive?: boolean;
    },
  ): Promise<{ Success: boolean; PolicyID?: string; Resolved?: ResolvedInboxPolicyResult; ErrorMessage?: string }> {
    const scope = input.ScopeLevel ?? 'User';
    if (scope !== 'User' && user.Type !== 'Owner') {
      return { Success: false, ErrorMessage: 'Only organization administrators may edit Organization, Department, or Role policies.' };
    }
    let policy: MJInboxGovernancePolicyEntity;
    if (input.PolicyID) {
      const rv = RunView.FromMetadataProvider(provider);
      const res = await rv.RunView<MJInboxGovernancePolicyEntity>(
        { EntityName: 'MJ: Inbox Governance Policies', ExtraFilter: `ID = '${EscapeSQLString(input.PolicyID)}'`, MaxRows: 1, ResultType: 'entity_object' },
        user,
      );
      if (!res.Success || res.Results.length === 0) {
        return { Success: false, ErrorMessage: 'Governance policy not found.' };
      }
      policy = res.Results[0];
    } else {
      policy = await provider.GetEntityObject<MJInboxGovernancePolicyEntity>('MJ: Inbox Governance Policies', user);
      policy.ScopeLevel = scope;
      policy.UserID = scope === 'User' ? user.ID : null;
      policy.RoleID = scope === 'Role' ? (input.RoleID ?? null) : null;
      policy.DepartmentKey = scope === 'Department' ? (input.DepartmentKey ?? null) : null;
    }

    policy.Name = input.Name;
    if (input.Description !== undefined) policy.Description = input.Description;
    if (input.Priority !== undefined) policy.Priority = input.Priority;
    if (input.AllowExternalAutoSend !== undefined) policy.AllowExternalAutoSend = input.AllowExternalAutoSend;
    if (input.AllowInternalAutoSend !== undefined) policy.AllowInternalAutoSend = input.AllowInternalAutoSend;
    if (input.AllowAgentDrafting !== undefined) policy.AllowAgentDrafting = input.AllowAgentDrafting;
    if (input.RequireApprovalForExternal !== undefined) policy.RequireApprovalForExternal = input.RequireApprovalForExternal;
    if (input.MaxAutoSendsPerHour !== undefined) policy.MaxAutoSendsPerHour = input.MaxAutoSendsPerHour;
    if (input.UndoWindowSeconds !== undefined) policy.UndoWindowSeconds = input.UndoWindowSeconds;
    if (input.ReadDwellMs !== undefined) policy.ReadDwellMs = input.ReadDwellMs;
    if (input.BusyChatCollapseThreshold !== undefined) policy.BusyChatCollapseThreshold = input.BusyChatCollapseThreshold;
    if (input.BodyRetentionDays !== undefined) policy.BodyRetentionDays = input.BodyRetentionDays;
    if (input.AllowedChannelTypeIDsJSON !== undefined) policy.AllowedChannelTypeIDsJSON = input.AllowedChannelTypeIDsJSON;
    if (input.EnableAITriage !== undefined) policy.EnableAITriage = input.EnableAITriage;
    if (input.DefaultTriagePromptID !== undefined) policy.DefaultTriagePromptID = input.DefaultTriagePromptID;
    if (input.DefaultDraftPromptID !== undefined) policy.DefaultDraftPromptID = input.DefaultDraftPromptID;
    if (input.DefaultEntityLinkPromptID !== undefined) policy.DefaultEntityLinkPromptID = input.DefaultEntityLinkPromptID;
    if (input.ConfigJSON !== undefined) policy.ConfigJSON = input.ConfigJSON;
    if (input.IsActive !== undefined) policy.IsActive = input.IsActive;

    if (!(await policy.Save())) {
      return { Success: false, ErrorMessage: policy.LatestResult?.CompleteMessage ?? 'Failed to save governance policy.' };
    }
    const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user, input.DepartmentKey);
    return { Success: true, PolicyID: policy.ID, Resolved: resolved };
  }

  /**
   * Look up a category by name (org or user-owned).
   */
  public async FindCategoryByName(
    provider: IMetadataProvider,
    user: UserInfo,
    name: string,
  ): Promise<MJInboxCategoryEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxCategoryEntity>(
      {
        EntityName: 'MJ: Inbox Categories',
        ExtraFilter: `Name = '${EscapeSQLString(name)}' AND (OwnerUserID IS NULL OR OwnerUserID = '${EscapeSQLString(user.ID)}')`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadAccount(provider: IMetadataProvider, user: UserInfo, accountId: string): Promise<MJInboxAccountEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxAccountEntity>(
      { EntityName: 'MJ: Inbox Accounts', ExtraFilter: `ID = '${EscapeSQLString(accountId)}'`, MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadChannelType(provider: IMetadataProvider, user: UserInfo, channelTypeId: string): Promise<MJInboxChannelTypeEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxChannelTypeEntity>(
      { EntityName: 'MJ: Inbox Channel Types', ExtraFilter: `ID = '${EscapeSQLString(channelTypeId)}'`, MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadOwnedThread(provider: IMetadataProvider, user: UserInfo, threadId: string): Promise<MJInboxThreadEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async createOutboundThread(
    provider: IMetadataProvider,
    user: UserInfo,
    accountId: string,
    subject: string,
    bodyText: string,
    isExternal: boolean,
  ): Promise<MJInboxThreadEntity | null> {
    const thread = await provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', user);
    thread.AccountID = accountId;
    thread.OwnerUserID = user.ID;
    thread.ProviderThreadID = `local-thr-${randomUUID()}`;
    thread.Subject = subject;
    thread.Snippet = bodyText.slice(0, 240);
    thread.LastMessageAt = new Date();
    thread.UnreadCount = 0;
    thread.MessageCount = 0;
    thread.IsRead = true;
    thread.IsExternalAudience = isExternal;
    thread.Status = 'Open';
    return (await thread.Save()) ? thread : null;
  }

  private async countAgentSendsLastHour(provider: IMetadataProvider, user: UserInfo): Promise<number> {
    const cutoffIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID'],
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND AuthoredBy = 'Agent Auto Send' AND SentAt >= '${cutoffIso}'`,
        ResultType: 'simple',
      },
      user,
    );
    return res.Success ? res.Results.length : 0;
  }

  private async createApprovalRequest(
    provider: IMetadataProvider,
    user: UserInfo,
    subject: string,
    bodyText: string,
    recipients: ReadonlyArray<InboxRecipient>,
    reasons: ReadonlyArray<string>,
    initiatedByAgentRunId: string | null,
  ): Promise<string | null> {
    const agentId = await this.resolveApprovalAgentId(provider, user, initiatedByAgentRunId);
    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', user);
    if (agentId) {
      req.AgentID = agentId;
    }
    req.RequestForUserID = user.ID;
    req.Status = 'Requested';
    req.Request = JSON.stringify({
      Type: 'InboxSendApproval',
      Subject: subject,
      Recipients: recipients,
      BodyPreview: bodyText.slice(0, 500),
      Reasons: reasons,
    });
    req.ExpiresAt = new Date(Date.now() + APPROVAL_REQUEST_TTL_MS);
    return (await req.Save()) ? req.ID : null;
  }

  private async resolveApprovalAgentId(
    provider: IMetadataProvider,
    user: UserInfo,
    initiatedByAgentRunId: string | null,
  ): Promise<string | null> {
    const rv = RunView.FromMetadataProvider(provider);
    if (initiatedByAgentRunId) {
      const runRes = await rv.RunView<{ AgentID: string }>(
        {
          EntityName: 'MJ: AI Agent Runs',
          Fields: ['AgentID'],
          ExtraFilter: `ID = '${EscapeSQLString(initiatedByAgentRunId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        user,
      );
      if (runRes.Success && runRes.Results.length > 0 && runRes.Results[0].AgentID) {
        return runRes.Results[0].AgentID;
      }
    }
    return null;
  }

  private async loadDefaultResolver(provider: IMetadataProvider, user: UserInfo): Promise<MJInboxEntityResolverEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxEntityResolverEntity>(
      { EntityName: 'MJ: Inbox Entity Resolvers', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadPromotionSink(provider: IMetadataProvider, user: UserInfo, driverClass: string): Promise<MJInboxPromotionSinkEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxPromotionSinkEntity>(
      { EntityName: 'MJ: Inbox Promotion Sinks', ExtraFilter: `DriverClass = '${EscapeSQLString(driverClass)}' AND IsActive = 1`, MaxRows: 1, ResultType: 'entity_object' },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadTagsForThread(provider: IMetadataProvider, user: UserInfo, threadId: string): Promise<string[]> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity) return [];
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ Tag: string }>(
      {
        EntityName: 'MJ: Tagged Items',
        Fields: ['Tag'],
        ExtraFilter: `EntityID = '${EscapeSQLString(threadEntity.ID)}' AND RecordID = '${EscapeSQLString(threadId)}'`,
        ResultType: 'simple',
      },
      user,
    );
    return res.Success ? res.Results.map((r) => r.Tag).filter(Boolean) : [];
  }

  private async loadThreadIdsForTag(provider: IMetadataProvider, user: UserInfo, tagName: string): Promise<Set<string>> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity) return new Set();
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ RecordID: string }>(
      {
        EntityName: 'MJ: Tagged Items',
        Fields: ['RecordID'],
        ExtraFilter: `EntityID = '${EscapeSQLString(threadEntity.ID)}' AND Tag = '${EscapeSQLString(tagName)}'`,
        ResultType: 'simple',
      },
      user,
    );
    return new Set((res.Success ? res.Results : []).map((r) => r.RecordID.toLowerCase()));
  }
}

function parseRecipients(raw: string | null | undefined): InboxRecipient[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as InboxRecipient[]) : [];
  } catch {
    return [];
  }
}

function collectThreadRecipients(messages: ReadonlyArray<MJInboxMessageEntity>): InboxRecipient[] {
  const seen = new Set<string>();
  const out: InboxRecipient[] = [];
  for (const msg of messages) {
    for (const r of parseRecipients(msg.RecipientsJSON)) {
      const key = r.Address.trim().toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(r);
      }
    }
  }
  return out;
}

function classifyRecipients(
  recipients: ReadonlyArray<InboxRecipient>,
  internalDomains: ReadonlyArray<string>,
): InboxRecipient[] {
  if (internalDomains.length === 0) {
    return [...recipients];
  }
  return recipients.map((r) => {
    const at = r.Address.lastIndexOf('@');
    const domain = at >= 0 ? r.Address.slice(at + 1).trim().toLowerCase() : '';
    const isInternal = domain.length > 0 && internalDomains.includes(domain);
    return { ...r, IsExternal: r.IsExternal || !isInternal };
  });
}
