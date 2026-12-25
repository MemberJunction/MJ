import { randomUUID } from 'node:crypto';
import { EscapeSQLString, GroupByUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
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
  ValidateAndNormalizeRecipients,
  VerifyAudienceHash,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
import {
  EvaluateSendGovernance,
  LoadAndResolveEffectiveInboxPolicy,
  type ResolvedInboxPolicyResult,
} from '../governance/governance-policy-engine.js';
import {
  ApplyRedactions,
  RunPromotionPreflight,
  UnresolvedRedactionError,
  type RedactionSpan,
} from '../promotion/promotion-service.js';
import { EvaluateDeterministicRules, type InboxRuleRecord } from '../rules/deterministic-rule-engine.js';
import {
  BuildCanonicalReplyAudience,
  ClassifyRecipientsServerSide,
  DeriveSourceChannelKind,
  InboxChannelError,
  InboxChannelRegistry,
  type InboxChannelProviderContext,
} from '../registries/base-channel-provider.js';
import {
  DeterministicT0Resolver,
  InboxEntityResolverRegistry,
  ParseResolverTargets,
} from '../registries/base-entity-resolver.js';
import { InboxPromotionSinkRegistry } from '../registries/inbox-promotion-sink-registry.js';
import { InboxAgentExtensionRegistry } from '../registries/inbox-agent-extension-registry.js';
import type {
  InboxPrincipalContext,
  InboxUISlotName,
  PrincipalScopedInboxTools,
} from '../registries/base-agent-extension.js';
import { InboxAIService } from '../ai/inbox-ai-service.js';

/** Environment variable supplying the required server HMAC secret for Inbox digests & AudienceHash. */
export const INBOX_HMAC_SECRET_ENV = 'INBOX_HMAC_SECRET';

/** Approval request expiration window in milliseconds (24 hours). */
const APPROVAL_REQUEST_TTL_MS = 24 * 60 * 60 * 1000; // gives human reviewers 1 day to approve/reject agent sends

/** Default thread query page size. */
const DEFAULT_THREAD_LIMIT = 50; // calm inbox stream page size

/** Hour window in milliseconds for autonomous send rate capping. */
const ONE_HOUR_MS = 60 * 60 * 1000; // sliding 60-minute cap for MaxAutoSendsPerHour

/** Default priority assigned when saving a rule without an explicit priority. */
const DEFAULT_RULE_PRIORITY = 100; // allows Org Lock/Default rules to precede user rules cleanly

/** In-process per-message mutex preventing cancel/flush and concurrent dispatch races. */
const messageLocks = new Map<string, Promise<unknown>>();

async function withMessageLock<T>(messageId: string, fn: () => Promise<T>): Promise<T> {
  const key = messageId.toLowerCase();
  const prev = messageLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  messageLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (messageLocks.get(key) === chained) {
      messageLocks.delete(key);
    }
  }
}

/**
 * Resolve the required server HMAC secret used for canonical body digests and AudienceHash verification.
 * Fails closed when unset — NEVER falls back to a public hard-coded secret.
 */
export function ResolveInboxHmacSecret(explicitSecret?: string): string {
  const secret = (explicitSecret ?? process.env[INBOX_HMAC_SECRET_ENV] ?? '').trim();
  if (!secret) {
    throw new Error(
      `Missing required ${INBOX_HMAC_SECRET_ENV} environment variable. Unified Inbox fails closed without a configured HMAC secret.`,
    );
  }
  return secret;
}

/**
 * Escape SQL `LIKE` wildcards (`\`, `%`, `_`, `[`) for safe literal substring search
 * paired with `ESCAPE '\'`.
 */
export function EscapeInboxLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[');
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
 * Result returned by {@link InboxService.SendOrReply} and {@link InboxService.SendDraft}.
 */
export interface InboxSendOutcome {
  Success: boolean;
  ThreadID?: string;
  MessageID?: string;
  OutboxState: MJInboxMessageEntity['OutboxState'];
  OutboxSendsAt?: string;
  AudienceHash?: string;
  ApprovalRequestID?: string;
  ProviderMessageID?: string;
  ErrorMessage?: string;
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

  /** Exposed read-only secret accessor strictly for internal dispatcher / channel context wiring. */
  public get HmacSecret(): string {
    return this.hmacSecret;
  }

  /**
   * Discover `MJ: User Connected Accounts` owned by `user` whose `TypeID` matches an active
   * `MJ: Inbox Channel Types.UserConnectedAccountTypeID` and ensure matching `MJ: Inbox Accounts`
   * rows exist. Checks every `Save()` return value.
   */
  public async DiscoverConnectedAccounts(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ CreatedCount: number; Accounts: MJInboxAccountEntity[]; Errors: string[] }> {
    const rv = RunView.FromMetadataProvider(provider);
    const [chRes, accRes, ucaRes] = await Promise.all([
      rv.RunView<MJInboxChannelTypeEntity>(
        { EntityName: 'MJ: Inbox Channel Types', ExtraFilter: 'IsActive = 1', ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJInboxAccountEntity>(
        {
          EntityName: 'MJ: Inbox Accounts',
          ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}'`,
          ResultType: 'entity_object',
        },
        user,
      ),
      rv.RunView<MJUserConnectedAccountEntity>(
        {
          EntityName: 'MJ: User Connected Accounts',
          ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND Status = 'Connected'`,
          ResultType: 'entity_object',
        },
        user,
      ),
    ]);

    const errors: string[] = [];
    if (!chRes.Success) errors.push(`Channel types load failed: ${chRes.ErrorMessage}`);
    if (!accRes.Success) errors.push(`Inbox accounts load failed: ${accRes.ErrorMessage}`);
    if (!ucaRes.Success) errors.push(`Connected accounts load failed: ${ucaRes.ErrorMessage}`);
    if (errors.length > 0) {
      return { CreatedCount: 0, Accounts: accRes.Success ? accRes.Results : [], Errors: errors };
    }

    const existingAccounts = [...accRes.Results];
    const existingPairs = new Set<string>(
      existingAccounts
        .filter((a) => a.UserConnectedAccountID)
        .map((a) => `${a.UserConnectedAccountID!.toLowerCase()}:${a.ChannelTypeID.toLowerCase()}`),
    );
    const channelTypesByUcaType = GroupByUUID(
      chRes.Results.filter((ct) => ct.UserConnectedAccountTypeID),
      (ct) => ct.UserConnectedAccountTypeID!,
    );
    let createdCount = 0;

    for (const uca of ucaRes.Results) {
      const matchingTypes = channelTypesByUcaType.Get(uca.TypeID) ?? [];
      for (const ct of matchingTypes) {
        const pairKey = `${uca.ID.toLowerCase()}:${ct.ID.toLowerCase()}`;
        if (existingPairs.has(pairKey)) {
          continue;
        }
        const acct = await provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', user);
        acct.ChannelTypeID = ct.ID;
        acct.OwnerUserID = user.ID;
        acct.UserConnectedAccountID = uca.ID;
        acct.AccountScope = 'Personal';
        acct.DisplayLabel = uca.Label || uca.DisplayName || `${ct.DisplayName} (${uca.ExternalEmail ?? user.Email})`;
        acct.AddressOrHandle = uca.ExternalEmail ?? user.Email;
        acct.HealthStatus = 'Healthy';
        acct.IsActive = true;
        if (!(await acct.Save())) {
          errors.push(
            `Failed to create Inbox account for connected account '${uca.ID}': ${acct.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
          continue;
        }
        existingPairs.add(pairKey);
        existingAccounts.push(acct);
        createdCount++;
      }
    }

    return { CreatedCount: createdCount, Accounts: existingAccounts, Errors: errors };
  }

  /**
   * List active channel types, the user's Inbox accounts (discovering any newly connected
   * `MJ: User Connected Accounts` first), and connected-account onboarding status.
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
    await this.DiscoverConnectedAccounts(provider, user);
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
   * Trigger incremental sync for an account via its registered `BaseInboxChannelProvider`,
   * then run the full ingestion pipeline on every newly synced message:
   * 1. Deterministic `MJ: Inbox Rules` (zero AI)
   * 2. Enabled `MJ: Inbox Entity Resolvers` (persisting `TextQuoteAnchorJSON`)
   * 3. Optional swappable AI triage (`$0` bypass when `EnableAITriage = false`) + native tags
   * 4. Enabled `MJ: Inbox Agent Extensions` lifecycle events (0 calls when 0 enabled)
   *
   * On driver error, records accurate `HealthStatus` and `LastSyncError` without updating `LastSyncedAt`.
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
    let syncResult;
    try {
      syncResult = await driver.SyncAccount(this.buildChannelContext(provider, user, channelType, account), forceFullSync);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const healthStatus: MJInboxAccountEntity['HealthStatus'] =
        err instanceof InboxChannelError ? err.HealthStatus : 'Disconnected';
      account.HealthStatus = healthStatus;
      account.LastSyncError = errorMessage;
      const saved = await account.Save();
      if (!saved) {
        return {
          Success: false,
          SyncedThreads: 0,
          SyncedMessages: 0,
          ErrorMessage: `${errorMessage} (also failed to persist account health: ${account.LatestResult?.CompleteMessage ?? 'unknown error'})`,
        };
      }
      return { Success: false, SyncedThreads: 0, SyncedMessages: 0, ErrorMessage: errorMessage };
    }

    account.SyncCursorJSON = syncResult.NextCursorJSON ?? account.SyncCursorJSON;
    account.LastSyncedAt = new Date();
    account.HealthStatus = 'Healthy';
    account.LastSyncError = null;
    if (!(await account.Save())) {
      return {
        Success: false,
        SyncedThreads: syncResult.SyncedThreads,
        SyncedMessages: syncResult.SyncedMessages,
        ErrorMessage: `Sync persisted messages but failed to update account state: ${account.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      };
    }

    if (syncResult.NewMessageIDs.length > 0) {
      await this.runIngestionPipeline(provider, user, channelType, syncResult.NewMessageIDs);
    }

    return {
      Success: true,
      SyncedThreads: syncResult.SyncedThreads,
      SyncedMessages: syncResult.SyncedMessages,
    };
  }

  /**
   * List principal-scoped threads with optional filters.
   * Applies `TagName` filter in the SQL `ExtraFilter` BEFORE `MaxRows`, escapes LIKE
   * wildcards with `ESCAPE '\'`, and returns the true `TotalRowCount`.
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

    if (filters.TagName && filters.TagName.trim()) {
      const taggedIds = await this.loadThreadIdsForTag(provider, user, filters.TagName.trim());
      if (taggedIds.length === 0) {
        return { Threads: [], TotalCount: 0 };
      }
      const inList = taggedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      clauses.push(`ID IN (${inList})`);
    }

    if (filters.Query && filters.Query.trim()) {
      const q = EscapeSQLString(EscapeInboxLikePattern(filters.Query.trim()));
      clauses.push(`(Subject LIKE '%${q}%' ESCAPE '\\' OR Snippet LIKE '%${q}%' ESCAPE '\\')`);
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
    const totalCount =
      typeof res.TotalRowCount === 'number' && res.TotalRowCount >= res.Results.length
        ? res.TotalRowCount
        : res.Results.length;
    return { Threads: res.Results, TotalCount: totalCount };
  }

  /**
   * Search principal-scoped threads across BOTH thread headers (`Subject`, `Snippet`)
   * AND message content (`BodyPlainText`, `Subject`, `SenderAddress`, `SenderName`).
   */
  public async Search(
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
    const query = filters.Query?.trim();
    if (!query) {
      return this.ListThreads(provider, user, filters);
    }

    const escaped = EscapeSQLString(EscapeInboxLikePattern(query));
    const rv = RunView.FromMetadataProvider(provider);
    const msgMatchRes = await rv.RunView<{ ThreadID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ThreadID'],
        ExtraFilter:
          `OwnerUserID = '${EscapeSQLString(user.ID)}' AND ` +
          `(BodyPlainText LIKE '%${escaped}%' ESCAPE '\\' OR ` +
          `Subject LIKE '%${escaped}%' ESCAPE '\\' OR ` +
          `SenderAddress LIKE '%${escaped}%' ESCAPE '\\' OR ` +
          `SenderName LIKE '%${escaped}%' ESCAPE '\\')`,
        ResultType: 'simple',
      },
      user,
    );

    const matchedThreadIds = new Set<string>(
      (msgMatchRes.Success ? msgMatchRes.Results : []).map((m) => m.ThreadID).filter(Boolean),
    );

    const clauses: string[] = [`OwnerUserID = '${EscapeSQLString(user.ID)}'`, `DeletionState = 'Active'`];
    if (filters.AccountID) clauses.push(`AccountID = '${EscapeSQLString(filters.AccountID)}'`);
    if (filters.Status) clauses.push(`Status = '${EscapeSQLString(filters.Status)}'`);
    if (filters.CategoryID) clauses.push(`TriageCategoryID = '${EscapeSQLString(filters.CategoryID)}'`);
    if (filters.Priority) clauses.push(`TriagePriority = '${EscapeSQLString(filters.Priority)}'`);
    if (filters.UnreadOnly) clauses.push('IsRead = 0');

    if (filters.TagName && filters.TagName.trim()) {
      const taggedIds = await this.loadThreadIdsForTag(provider, user, filters.TagName.trim());
      if (taggedIds.length === 0) {
        return { Threads: [], TotalCount: 0 };
      }
      clauses.push(`ID IN (${taggedIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }

    const textClauses = [
      `Subject LIKE '%${escaped}%' ESCAPE '\\'`,
      `Snippet LIKE '%${escaped}%' ESCAPE '\\'`,
    ];
    if (matchedThreadIds.size > 0) {
      const inList = [...matchedThreadIds].map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      textClauses.push(`ID IN (${inList})`);
    }
    clauses.push(`(${textClauses.join(' OR ')})`);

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
    const totalCount =
      typeof res.TotalRowCount === 'number' && res.TotalRowCount >= res.Results.length
        ? res.TotalRowCount
        : res.Results.length;
    return { Threads: res.Results, TotalCount: totalCount };
  }

  /**
   * Load full thread details with ordered messages, principal-bound entity links
   * (with live RLS/FLS check applied to every `Shared Snapshot` link), native tags,
   * and the driver-computed reply `AudienceHash` matching `SendOrReply`.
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
    const thread = await this.loadOwnedThread(provider, user, threadId);
    if (!thread) {
      return { Thread: null, Messages: [], Links: [], Tags: [], AudienceHash: null };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const [msgRes, linkRes, tags, resolvedPolicy, account] = await Promise.all([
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
          ExtraFilter: `ThreadID = '${EscapeSQLString(thread.ID)}'`,
          ResultType: 'entity_object',
        },
        user,
      ),
      this.loadTagsForThread(provider, user, thread.ID),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
      this.loadAccount(provider, user, thread.AccountID),
    ]);

    const messages = msgRes.Success ? msgRes.Results : [];
    const accessibleLinks = await this.filterAccessibleLinks(
      provider,
      user,
      linkRes.Success ? linkRes.Results : [],
    );

    const canonicalReply = BuildCanonicalReplyAudience(
      messages,
      'Reply',
      account?.AddressOrHandle ?? user.Email,
      [],
      resolvedPolicy.EffectivePolicy.InternalDomains,
    );

    let audienceHash: string | null = null;
    if (canonicalReply.length > 0) {
      if (account) {
        const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
        if (channelType) {
          const driver = this.ChannelRegistry.ResolveDriver(channelType);
          audienceHash = driver.ResolveReplyAudience(
            canonicalReply,
            this.hmacSecret,
            resolvedPolicy.EffectivePolicy.InternalDomains,
          ).AudienceHash;
        }
      }
      if (!audienceHash) {
        audienceHash = ComputeAudienceHash(canonicalReply, this.hmacSecret);
      }
    }

    return {
      Thread: thread,
      Messages: messages,
      Links: accessibleLinks,
      Tags: tags,
      AudienceHash: audienceHash,
    };
  }

  /**
   * Queue (or immediately dispatch when `UndoWindowSeconds === 0`) a composed message or
   * Reply / Reply All / Forward through:
   * - Recipient boundary validation + server-side external classification (Org-only domains)
   * - Channel allowlist enforcement for BOTH human and agent senders
   * - Shared-account send grant check
   * - Required `ExpectedAudienceHash` TOCTOU guard for external sends
   * - 3-tier monotonic governance evaluation (server-resolved DepartmentKey)
   * - Server Undo Outbox atomic dispatch / approval draft creation
   */
  public async SendOrReply(
    provider: IMetadataProvider,
    user: UserInfo,
    input: {
      AccountID?: string;
      ThreadID?: string | null;
      MessageKind: MJInboxMessageEntity['MessageKind'];
      Recipients: unknown;
      Subject: string;
      BodyPlainText: string;
      BodyHTML?: string | null;
      ExpectedAudienceHash?: string;
      ExternalAcknowledged?: boolean;
      /** Trusted server-side AgentID stamped by `BaseAgent.StampActionContext` — never from LLM params. */
      TrustedAgentID?: string | null;
      /** Trusted server-side AgentRunID stamped by `BaseAgent.StampActionContext`. */
      TrustedAgentRunID?: string | null;
      ActionExecutionLogID?: string | null;
      ForceAgentGovernance?: boolean;
    },
  ): Promise<InboxSendOutcome> {
    let validatedRecipients: InboxRecipient[];
    try {
      validatedRecipients = ValidateAndNormalizeRecipients(input.Recipients);
    } catch (err) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    // Fail closed if caller supplied a ThreadID that does not exist or is not owned by user.
    let existingThread: MJInboxThreadEntity | null = null;
    let threadMessages: MJInboxMessageEntity[] = [];
    if (input.ThreadID) {
      existingThread = await this.loadOwnedThread(provider, user, input.ThreadID);
      if (!existingThread) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: `Thread '${input.ThreadID}' not found or not accessible to caller.`,
        };
      }
      if (input.AccountID && !UUIDsEqual(existingThread.AccountID, input.AccountID)) {
        return {
          Success: false,
          OutboxState: 'None',
          ErrorMessage: `AccountID '${input.AccountID}' does not match thread '${input.ThreadID}' account.`,
        };
      }
      threadMessages = await this.loadThreadMessages(provider, user, existingThread.ID);
    }

    const accountId = input.AccountID ?? existingThread?.AccountID;
    if (!accountId) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'AccountID or valid ThreadID is required.' };
    }
    const account = await this.loadAccount(provider, user, accountId);
    if (!account) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Inbox account not found.' };
    }
    if (!this.canSendFromAccount(user, account)) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: `Caller does not have an explicit grant to send from shared account '${account.DisplayLabel}'.`,
      };
    }
    const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
    if (!channelType) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Channel type not found.' };
    }

    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const driver = this.ChannelRegistry.ResolveDriver(channelType);

    const isReplyLike = input.MessageKind === 'Reply' || input.MessageKind === 'Reply All';
    const rawAudience = isReplyLike && existingThread
      ? BuildCanonicalReplyAudience(
          threadMessages,
          input.MessageKind,
          account.AddressOrHandle ?? user.Email,
          validatedRecipients,
          resolvedPolicy.EffectivePolicy.InternalDomains,
        )
      : ClassifyRecipientsServerSide(validatedRecipients, resolvedPolicy.EffectivePolicy.InternalDomains);

    const resolvedAudience = driver.ResolveReplyAudience(
      rawAudience,
      this.hmacSecret,
      resolvedPolicy.EffectivePolicy.InternalDomains,
    );
    const recipients = resolvedAudience.Recipients;
    const hasExternal = resolvedAudience.HasExternalRecipient;
    const audienceHash = resolvedAudience.AudienceHash;

    const isAgentInitiated = Boolean(input.TrustedAgentRunID || input.TrustedAgentID || input.ForceAgentGovernance);
    const recentAgentSends = isAgentInitiated ? await this.countAgentSendsLastHour(provider, user) : 0;
    const decision = EvaluateSendGovernance(
      resolvedPolicy,
      account.ChannelTypeID,
      hasExternal,
      recentAgentSends,
      isAgentInitiated,
    );

    // Channel allowlist is strictly enforced for ALL senders (human AND agent).
    if (!decision.ChannelAllowed) {
      return {
        Success: false,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: decision.Reasons.join(' ') || 'Channel type is not permitted by active governance policy.',
      };
    }

    // TOCTOU guardrail: external human sends MUST provide a matching ExpectedAudienceHash
    // AND ExternalAcknowledged = true. Any supplied hash must match server-computed live hash.
    if (input.ExpectedAudienceHash && !VerifyAudienceHash(recipients, input.ExpectedAudienceHash, this.hmacSecret)) {
      return {
        Success: false,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: 'Audience changed since preview (AudienceHash TOCTOU check failed). Please re-review recipients.',
      };
    }
    if (!isAgentInitiated && hasExternal) {
      if (!input.ExpectedAudienceHash) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: 'External sends require ExpectedAudienceHash from thread/compose preview.',
        };
      }
      if (!input.ExternalAcknowledged) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: 'External recipients detected. Explicit ExternalAcknowledged confirmation is required.',
        };
      }
    }

    const activeThread =
      existingThread ??
      (await this.createOutboundThread(provider, user, account.ID, input.Subject, input.BodyPlainText, hasExternal));
    if (!activeThread) {
      return { Success: false, OutboxState: 'None', ErrorMessage: 'Failed to create outbound thread.' };
    }

    const msg = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
    msg.ThreadID = activeThread.ID;
    msg.AccountID = account.ID;
    msg.OwnerUserID = user.ID;
    msg.ProviderMessageID = `pending-out-${randomUUID()}`;
    msg.Direction = 'Outbound';
    msg.MessageKind = input.MessageKind;
    msg.SourceChannelKind = DeriveSourceChannelKind(channelType);
    msg.SenderName = user.Name;
    msg.SenderAddress = account.AddressOrHandle ?? user.Email;
    msg.RecipientsJSON = JSON.stringify(recipients);
    msg.Subject = input.Subject;
    msg.BodyPlainText = input.BodyPlainText;
    msg.BodyHTML = input.BodyHTML ?? null;
    msg.CanonicalDigest = ComputeCanonicalDigest(input.BodyPlainText, this.hmacSecret);
    msg.SentAt = null;
    msg.ReceivedAt = new Date();
    msg.IsRead = true;
    msg.AudienceHash = audienceHash;
    msg.ExternalAcknowledged = Boolean(input.ExternalAcknowledged);
    msg.InitiatedByAgentRunID = input.TrustedAgentRunID ?? null;
    msg.ActionExecutionLogID = input.ActionExecutionLogID ?? null;
    msg.GovernanceDecisionJSON = JSON.stringify(decision);

    if (isAgentInitiated && !decision.AllowedToSend) {
      return this.saveAgentApprovalOrPlainDraft(
        provider,
        user,
        msg,
        activeThread,
        recipients,
        decision.Reasons,
        hasExternal,
        audienceHash,
        input.TrustedAgentID ?? null,
        input.TrustedAgentRunID ?? null,
      );
    }

    const undoWindowSec = Math.max(0, decision.UndoWindowSeconds);
    const sendsAt = new Date(Date.now() + undoWindowSec * 1000);
    msg.AuthoredBy = isAgentInitiated ? 'Agent Auto Send' : 'Human';
    msg.IsDraft = false;
    msg.OutboxState = 'Queued Undo';
    msg.OutboxSendsAt = sendsAt;

    if (!(await msg.Save())) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save outbound message.',
      };
    }

    await this.updateThreadAfterOutbound(activeThread, hasExternal);

    // When UndoWindowSeconds === 0, dispatch immediately through the real channel driver
    // instead of marking Sent without calling DispatchMessage.
    if (undoWindowSec === 0) {
      const dispatchOutcome = await this.claimAndDispatchMessage(provider, user, msg.ID, new Date(), false);
      if (!dispatchOutcome.Dispatched) {
        return {
          Success: false,
          ThreadID: activeThread.ID,
          MessageID: msg.ID,
          OutboxState: dispatchOutcome.OutboxState,
          AudienceHash: audienceHash,
          ErrorMessage: dispatchOutcome.ErrorMessage,
        };
      }
      return {
        Success: true,
        ThreadID: activeThread.ID,
        MessageID: msg.ID,
        OutboxState: 'Sent',
        ProviderMessageID: dispatchOutcome.ProviderMessageID,
        AudienceHash: audienceHash,
      };
    }

    return {
      Success: true,
      ThreadID: activeThread.ID,
      MessageID: msg.ID,
      OutboxState: 'Queued Undo',
      OutboxSendsAt: sendsAt.toISOString(),
      AudienceHash: audienceHash,
    };
  }

  /**
   * Send a previously persisted draft message (`IsDraft = true`) through the full
   * governance, AudienceHash TOCTOU, and Undo/Dispatch pipeline.
   */
  public async SendDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    options?: {
      ExpectedAudienceHash?: string;
      ExternalAcknowledged?: boolean;
      Recipients?: unknown;
    },
  ): Promise<InboxSendOutcome> {
    return withMessageLock(messageId, async () => {
      const msg = await this.loadOwnedMessage(provider, user, messageId);
      if (!msg) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Draft message not found.' };
      }
      if (!msg.IsDraft && msg.OutboxState !== 'Cancelled') {
        return { Success: false, OutboxState: msg.OutboxState, ErrorMessage: `Message is not a sendable draft (state '${msg.OutboxState}').` };
      }

      const rawRecipients = options?.Recipients ?? parseRecipientsStrict(msg.RecipientsJSON);
      let validatedRecipients: InboxRecipient[];
      try {
        validatedRecipients = ValidateAndNormalizeRecipients(rawRecipients);
      } catch (err) {
        return { Success: false, OutboxState: 'None', ErrorMessage: err instanceof Error ? err.message : String(err) };
      }

      const account = await this.loadAccount(provider, user, msg.AccountID);
      if (!account) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Inbox account not found.' };
      }
      if (!this.canSendFromAccount(user, account)) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Caller is not authorized to send from this account.' };
      }
      const channelType = await this.loadChannelType(provider, user, account.ChannelTypeID);
      if (!channelType) {
        return { Success: false, OutboxState: 'None', ErrorMessage: 'Channel type not found.' };
      }

      const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
      const classified = ClassifyRecipientsServerSide(
        validatedRecipients,
        resolvedPolicy.EffectivePolicy.InternalDomains,
      );
      const hasExternal = classified.some((r) => r.IsExternal);
      const audienceHash = ComputeAudienceHash(classified, this.hmacSecret);
      const decision = EvaluateSendGovernance(resolvedPolicy, account.ChannelTypeID, hasExternal, 0, false);

      if (!decision.ChannelAllowed) {
        return { Success: false, OutboxState: 'None', AudienceHash: audienceHash, ErrorMessage: decision.Reasons.join(' ') };
      }
      if (options?.ExpectedAudienceHash && !VerifyAudienceHash(classified, options.ExpectedAudienceHash, this.hmacSecret)) {
        return { Success: false, OutboxState: 'None', AudienceHash: audienceHash, ErrorMessage: 'AudienceHash TOCTOU check failed.' };
      }
      if (hasExternal && (!options?.ExpectedAudienceHash || !options?.ExternalAcknowledged)) {
        return {
          Success: false,
          OutboxState: 'None',
          AudienceHash: audienceHash,
          ErrorMessage: 'External draft send requires ExpectedAudienceHash and ExternalAcknowledged = true.',
        };
      }

      const undoWindowSec = Math.max(0, decision.UndoWindowSeconds);
      const sendsAt = new Date(Date.now() + undoWindowSec * 1000);
      msg.RecipientsJSON = JSON.stringify(classified);
      msg.AudienceHash = audienceHash;
      msg.ExternalAcknowledged = Boolean(options?.ExternalAcknowledged);
      msg.SourceChannelKind = DeriveSourceChannelKind(channelType);
      msg.AuthoredBy = msg.AuthoredBy === 'Agent Draft Unedited' ? 'Agent Draft Edited' : 'Human';
      msg.IsDraft = false;
      msg.OutboxState = 'Queued Undo';
      msg.OutboxSendsAt = sendsAt;
      msg.GovernanceDecisionJSON = JSON.stringify(decision);

      if (!(await msg.Save())) {
        return { Success: false, OutboxState: 'None', ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to queue draft.' };
      }

      const thread = await this.loadOwnedThread(provider, user, msg.ThreadID);
      if (thread) {
        await this.updateThreadAfterOutbound(thread, hasExternal);
      }

      if (undoWindowSec === 0) {
        const res = await this.claimAndDispatchMessageInner(provider, user, msg.ID, new Date(), false);
        return {
          Success: res.Dispatched,
          ThreadID: msg.ThreadID,
          MessageID: msg.ID,
          OutboxState: res.OutboxState,
          ProviderMessageID: res.ProviderMessageID,
          AudienceHash: audienceHash,
          ErrorMessage: res.ErrorMessage,
        };
      }

      return {
        Success: true,
        ThreadID: msg.ThreadID,
        MessageID: msg.ID,
        OutboxState: 'Queued Undo',
        OutboxSendsAt: sendsAt.toISOString(),
        AudienceHash: audienceHash,
      };
    });
  }

  /**
   * Cancel a message queued inside the Server Undo Outbox before its grace window elapses.
   * Synchronized via {@link withMessageLock} so cancel and flush can never race.
   */
  public async CancelUndoOutbox(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    return withMessageLock(messageId, async () => {
      const msg = await this.loadOwnedMessage(provider, user, messageId, true);
      if (!msg) {
        return { Success: false, ErrorMessage: 'Message not found.' };
      }
      if (msg.OutboxState !== 'Queued Undo') {
        return { Success: false, ErrorMessage: `Message cannot be undone in state '${msg.OutboxState}'.` };
      }
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      const saved = await msg.Save();
      return saved
        ? { Success: true }
        : { Success: false, ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to cancel message.' };
    });
  }

  /**
   * Flush elapsed `Queued Undo` messages through their registered channel provider.
   * Each message is atomically locked, re-read with `BypassCache: true`, re-checked against
   * current monotonic governance policy + `AudienceHash`, and dispatched only once.
   */
  public async FlushDueOutboxMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    now: Date = new Date(),
  ): Promise<number> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string; OutboxSendsAt: Date | null }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID', 'OutboxSendsAt'],
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND OutboxState = 'Queued Undo'`,
        BypassCache: true,
        ResultType: 'simple',
      },
      user,
    );
    if (!res.Success) {
      return 0;
    }

    let flushed = 0;
    for (const row of res.Results) {
      if (row.OutboxSendsAt && new Date(row.OutboxSendsAt).getTime() > now.getTime()) {
        continue;
      }
      const outcome = await this.claimAndDispatchMessage(provider, user, row.ID, now, false);
      if (outcome.Dispatched) {
        flushed++;
      }
    }
    return flushed;
  }

  /**
   * Process resolved `MJ: AI Agent Requests` approvals for `user`'s `Pending Approval` messages:
   * - `Approved` -> re-check channel allowlist & AudienceHash, dispatch via real driver, mark `Sent`.
   * - `Rejected` / `Expired` / `Canceled` -> move back to cancelled draft (`IsDraft = true`).
   */
  public async ProcessApprovedSendRequests(
    provider: IMetadataProvider,
    user: UserInfo,
  ): Promise<{ SentCount: number; CancelledCount: number; Errors: string[] }> {
    const rv = RunView.FromMetadataProvider(provider);
    const pendingRes = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter:
          `OwnerUserID = '${EscapeSQLString(user.ID)}' AND ` +
          `OutboxState = 'Pending Approval' AND ApprovalRequestID IS NOT NULL`,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!pendingRes.Success) {
      return { SentCount: 0, CancelledCount: 0, Errors: [pendingRes.ErrorMessage || 'Failed to load pending approvals.'] };
    }

    let sentCount = 0;
    let cancelledCount = 0;
    const errors: string[] = [];

    for (const msg of pendingRes.Results) {
      if (!msg.ApprovalRequestID) continue;
      const reqRes = await rv.RunView<MJAIAgentRequestEntity>(
        {
          EntityName: 'MJ: AI Agent Requests',
          ExtraFilter: `ID = '${EscapeSQLString(msg.ApprovalRequestID)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        user,
      );
      if (!reqRes.Success || reqRes.Results.length === 0) {
        continue;
      }
      const req = reqRes.Results[0];
      if (req.Status === 'Approved') {
        const outcome = await this.claimAndDispatchMessage(provider, user, msg.ID, new Date(), true);
        if (outcome.Dispatched) {
          sentCount++;
        } else if (outcome.ErrorMessage) {
          errors.push(`Message '${msg.ID}': ${outcome.ErrorMessage}`);
        }
      } else if (req.Status === 'Rejected' || req.Status === 'Expired' || req.Status === 'Canceled') {
        await withMessageLock(msg.ID, async () => {
          const fresh = await this.loadOwnedMessage(provider, user, msg.ID, true);
          if (!fresh || fresh.OutboxState !== 'Pending Approval') return;
          fresh.OutboxState = 'Cancelled';
          fresh.IsDraft = true;
          if (await fresh.Save()) {
            cancelledCount++;
          } else {
            errors.push(`Failed to cancel rejected message '${fresh.ID}': ${fresh.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          }
        });
      }
    }

    return { SentCount: sentCount, CancelledCount: cancelledCount, Errors: errors };
  }

  /**
   * Attach tags to an `MJ: Inbox Threads` record using MJ's native `MJ: Tags` & `MJ: Tagged Items`.
   * Checks every `Save()` return value.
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
        if (!(await tag.Save())) {
          throw new Error(`Failed to create native tag '${name}': ${tag.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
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
        if (!(await item.Save())) {
          throw new Error(
            `Failed to attach native tag '${name}' to thread '${threadId}': ${item.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
        }
      }
      applied.push(name);
    }
    return applied;
  }

  /**
   * Preview promotion pre-flight findings & click-to-redact output across BOTH subject and body.
   * Fails closed on any unresolved anchor/offset or foreign `MessageID`.
   */
  public async PreviewPromotion(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
    messageId: string | undefined,
    redactionSpans: ReadonlyArray<RedactionSpan>,
    subjectRedactionSpans: ReadonlyArray<RedactionSpan> = [],
  ): Promise<{
    Success: boolean;
    RedactedSubject: string;
    RedactedText: string;
    Warnings: ReturnType<typeof RunPromotionPreflight>;
    HasBlockingWarnings: boolean;
    ErrorMessage?: string;
  }> {
    const data = await this.GetThread(provider, user, threadId);
    if (!data.Thread) {
      return {
        Success: false,
        RedactedSubject: '',
        RedactedText: '',
        Warnings: [],
        HasBlockingWarnings: false,
        ErrorMessage: 'Thread not found.',
      };
    }
    const targetMsg = resolveThreadMessage(data.Messages, messageId);
    if (messageId && !targetMsg) {
      return {
        Success: false,
        RedactedSubject: '',
        RedactedText: '',
        Warnings: [],
        HasBlockingWarnings: false,
        ErrorMessage: `Message '${messageId}' does not belong to thread '${threadId}'.`,
      };
    }
    const sourceSubject = data.Thread.Subject ?? '';
    const sourceText = targetMsg?.BodyPlainText ?? data.Thread.Snippet ?? '';

    try {
      const redactedSubject = ApplyRedactions(sourceSubject, subjectRedactionSpans, this.hmacSecret);
      const redactedBody = ApplyRedactions(sourceText, redactionSpans, this.hmacSecret);
      const subjectWarnings = RunPromotionPreflight(redactedSubject.RedactedText, data.Thread.IsExternalAudience);
      const bodyWarnings = RunPromotionPreflight(redactedBody.RedactedText, data.Thread.IsExternalAudience);
      const warnings = mergePreflightWarnings(subjectWarnings, bodyWarnings);
      return {
        Success: true,
        RedactedSubject: redactedSubject.RedactedText,
        RedactedText: redactedBody.RedactedText,
        Warnings: warnings,
        HasBlockingWarnings: warnings.some((w) => w.Severity === 'Blocking'),
      };
    } catch (err) {
      if (err instanceof UnresolvedRedactionError) {
        return {
          Success: false,
          RedactedSubject: '',
          RedactedText: '',
          Warnings: [],
          HasBlockingWarnings: true,
          ErrorMessage: err.message,
        };
      }
      throw err;
    }
  }

  /**
   * Attach a thread/message to an MJ record as either `Private Link` or redacted `Shared Snapshot`.
   * - Verifies LIVE caller RLS/FLS access to the target record BEFORE creating the link.
   * - Validates `MessageID` belongs to the thread.
   * - Redacts & preflights BOTH subject and body; `Blocking` warnings are non-bypassable!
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
      SubjectRedactionSpans?: ReadonlyArray<RedactionSpan>;
      AcknowledgeWarnings?: boolean;
    },
  ): Promise<{ Success: boolean; LinkID?: string; LinkKind?: string; SinkRecordID?: string; ErrorMessage?: string }> {
    const data = await this.GetThread(provider, user, input.ThreadID);
    if (!data.Thread) {
      return { Success: false, ErrorMessage: 'Thread not found.' };
    }

    // Reject foreign MessageIDs that do not belong to this thread.
    const targetMsg = resolveThreadMessage(data.Messages, input.MessageID);
    if (input.MessageID && !targetMsg) {
      return { Success: false, ErrorMessage: `Message '${input.MessageID}' does not belong to thread '${input.ThreadID}'.` };
    }

    // Enforce LIVE principal RLS/FLS check on the target record before linking.
    const access = await this.ResolveEntityHovercard(provider, user, input.TargetEntityID, input.TargetRecordID);
    if (!access.Allowed) {
      return {
        Success: false,
        ErrorMessage: access.Reason || 'Caller lacks live read access to the target record.',
      };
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
      const sourceSubject = data.Thread.Subject ?? '';
      const sourceText = targetMsg?.BodyPlainText ?? data.Thread.Snippet ?? '';
      let redactedSubject;
      let redactedBody;
      try {
        redactedSubject = ApplyRedactions(sourceSubject, input.SubjectRedactionSpans ?? [], this.hmacSecret);
        redactedBody = ApplyRedactions(sourceText, input.RedactionSpans ?? [], this.hmacSecret);
      } catch (err) {
        return { Success: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
      }

      const subjectWarnings = RunPromotionPreflight(redactedSubject.RedactedText, data.Thread.IsExternalAudience);
      const bodyWarnings = RunPromotionPreflight(redactedBody.RedactedText, data.Thread.IsExternalAudience);
      const warnings = mergePreflightWarnings(subjectWarnings, bodyWarnings);

      // Blocking preflight findings (SSN, secrets, payment cards) are strictly NON-bypassable.
      if (warnings.some((w) => w.Severity === 'Blocking')) {
        return {
          Success: false,
          ErrorMessage: 'Blocking pre-flight warnings detected in subject or body. Redact sensitive content before sharing.',
        };
      }

      const sinkRow = await this.loadPromotionSink(provider, user, input.SinkDriverClass ?? 'CoreInboxSnapshot');
      if (!sinkRow) {
        return {
          Success: false,
          ErrorMessage: `Active promotion sink '${input.SinkDriverClass ?? 'CoreInboxSnapshot'}' not found.`,
        };
      }
      const sinkDriver = this.PromotionSinkRegistry.ResolveDriver(sinkRow.DriverClass);
      const entityInfo = provider.Entities.find((e) => UUIDsEqual(e.ID, input.TargetEntityID));
      const promotedAt = new Date();

      link.PromotionSinkID = sinkRow.ID;
      link.RedactedSnapshotText = redactedBody.RedactedText;
      link.RedactionsJSON = JSON.stringify({
        Subject: redactedSubject.AppliedRedactions,
        Body: redactedBody.AppliedRedactions,
      });
      link.PreflightWarningsJSON = JSON.stringify(warnings);
      link.PromotedAt = promotedAt;

      if (!(await link.Save())) {
        return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to persist entity link.' };
      }

      const sinkRes = await sinkDriver.WriteSnapshot(
        CreatePrincipalContext(user),
        {
          LinkID: link.ID,
          ThreadID: data.Thread.ID,
          MessageID: input.MessageID ?? null,
          Subject: redactedSubject.RedactedText,
          RedactedText: redactedBody.RedactedText,
          Redactions: redactedBody.AppliedRedactions,
          PreflightWarnings: warnings,
          PromotedAt: promotedAt.toISOString(),
        },
        {
          EntityID: input.TargetEntityID,
          EntityName: entityInfo?.Name ?? input.TargetEntityID,
          RecordID: input.TargetRecordID,
        },
      );

      link.SinkRecordID = sinkRes.SinkRecordID;
      if (!(await link.Save())) {
        return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to update link SinkRecordID.' };
      }
      data.Thread.PromotionState = 'Shared Snapshot';
    } else {
      if (!(await link.Save())) {
        return { Success: false, ErrorMessage: link.LatestResult?.CompleteMessage ?? 'Failed to save entity link.' };
      }
      if (data.Thread.PromotionState === 'None') {
        data.Thread.PromotionState = 'Private Link';
      }
    }

    if (!(await data.Thread.Save())) {
      return {
        Success: false,
        LinkID: link.ID,
        ErrorMessage: data.Thread.LatestResult?.CompleteMessage ?? 'Entity link saved, but failed to update thread PromotionState.',
      };
    }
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
   * Save a rule, authorizing edits against the LOADED row's scope & owner (never trusting
   * the caller's requested scope when updating an existing row).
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
    const requestedScope = input.Scope ?? 'User';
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
      const isOrgRow = rule.Scope !== 'User';
      if ((isOrgRow || requestedScope !== 'User') && !isInboxAdmin(user)) {
        return { Success: false, ErrorMessage: 'Only organization administrators may manage org-scoped rules.' };
      }
      if (!isOrgRow && rule.OwnerUserID && !UUIDsEqual(rule.OwnerUserID, user.ID) && !isInboxAdmin(user)) {
        return { Success: false, ErrorMessage: 'Cannot edit another user’s personal rule.' };
      }
    } else {
      if (requestedScope !== 'User' && !isInboxAdmin(user)) {
        return { Success: false, ErrorMessage: 'Only organization administrators may manage org-scoped rules.' };
      }
      rule = await provider.GetEntityObject<MJInboxRuleEntity>('MJ: Inbox Rules', user);
      rule.OwnerUserID = requestedScope === 'User' ? user.ID : null;
    }

    rule.Name = input.Name;
    rule.Description = input.Description ?? null;
    rule.Scope = requestedScope;
    rule.Priority = input.Priority ?? DEFAULT_RULE_PRIORITY;
    rule.ConditionsJSON = input.ConditionsJSON;
    rule.ActionsJSON = input.ActionsJSON;
    rule.IsActive = input.IsActive ?? true;
    const saved = await rule.Save();
    return saved
      ? { Success: true, RuleID: rule.ID }
      : { Success: false, ErrorMessage: rule.LatestResult?.CompleteMessage ?? 'Failed to save rule.' };
  }

  /**
   * Save a governance policy row, authorizing updates against the LOADED row's `ScopeLevel`
   * and `UserID` so non-admins can never modify Organization / Department / Role policies
   * or escalate scope.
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
    const requestedScope = input.ScopeLevel ?? 'User';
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
      const isUpperTierRow = policy.ScopeLevel !== 'User';
      if ((isUpperTierRow || requestedScope !== 'User') && !isInboxAdmin(user)) {
        return {
          Success: false,
          ErrorMessage: 'Only organization administrators may edit Organization, Department, or Role policies.',
        };
      }
      if (!isUpperTierRow && policy.UserID && !UUIDsEqual(policy.UserID, user.ID) && !isInboxAdmin(user)) {
        return { Success: false, ErrorMessage: 'Cannot edit another user’s personal governance policy.' };
      }
    } else {
      if (requestedScope !== 'User' && !isInboxAdmin(user)) {
        return {
          Success: false,
          ErrorMessage: 'Only organization administrators may create Organization, Department, or Role policies.',
        };
      }
      policy = await provider.GetEntityObject<MJInboxGovernancePolicyEntity>('MJ: Inbox Governance Policies', user);
      policy.ScopeLevel = requestedScope;
      policy.UserID = requestedScope === 'User' ? user.ID : null;
      policy.RoleID = requestedScope === 'Role' ? (input.RoleID ?? null) : null;
      policy.DepartmentKey = requestedScope === 'Department' ? (input.DepartmentKey ?? null) : null;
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
    // Always resolve using server-derived department (never client-supplied DepartmentKey).
    const resolved = await LoadAndResolveEffectiveInboxPolicy(provider, user);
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

  /**
   * Ingestion pipeline executed for newly synced messages:
   * Rules -> T0 Entity Linking (persisting `TextQuoteAnchorJSON`) -> Optional AI Triage -> Extension Events.
   */
  private async runIngestionPipeline(
    provider: IMetadataProvider,
    user: UserInfo,
    channelType: MJInboxChannelTypeEntity,
    newMessageIds: ReadonlyArray<string>,
  ): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const [rulesRes, resolversRes, extRes, resolvedPolicy] = await Promise.all([
      rv.RunView<InboxRuleRecord>(
        { EntityName: 'MJ: Inbox Rules', ExtraFilter: 'IsActive = 1', ResultType: 'simple' },
        user,
      ),
      rv.RunView<MJInboxEntityResolverEntity>(
        { EntityName: 'MJ: Inbox Entity Resolvers', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
        user,
      ),
      rv.RunView<MJInboxAgentExtensionEntity>(
        { EntityName: 'MJ: Inbox Agent Extensions', ExtraFilter: 'IsEnabled = 1', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
        user,
      ),
      LoadAndResolveEffectiveInboxPolicy(provider, user),
    ]);

    const rules = rulesRes.Success ? rulesRes.Results : [];
    const resolvers = resolversRes.Success ? resolversRes.Results : [];
    const extensions = extRes.Success ? extRes.Results : [];
    const principal = CreatePrincipalContext(user);

    for (const msgId of newMessageIds) {
      const msg = await this.loadOwnedMessage(provider, user, msgId);
      if (!msg) continue;
      const thread = await this.loadOwnedThread(provider, user, msg.ThreadID);
      if (!thread) continue;

      const recipients = ClassifyRecipientsServerSide(
        parseRecipientsStrict(msg.RecipientsJSON),
        resolvedPolicy.EffectivePolicy.InternalDomains,
      );
      const channelKind = DeriveSourceChannelKind(channelType);

      // 1. Deterministic zero-AI rules
      if (rules.length > 0) {
        const ruleOutcome = EvaluateDeterministicRules(rules, {
          SenderAddress: msg.SenderAddress,
          Subject: msg.Subject ?? thread.Subject,
          ChannelKind: channelKind,
          IsExternalAudience: thread.IsExternalAudience,
          Direction: msg.Direction,
        });
        let threadDirty = false;
        if (ruleOutcome.CategoryName) {
          const cat = await this.FindCategoryByName(provider, user, ruleOutcome.CategoryName);
          if (cat) {
            thread.TriageCategoryID = cat.ID;
            threadDirty = true;
          }
        }
        if (ruleOutcome.Priority) {
          thread.TriagePriority = ruleOutcome.Priority;
          threadDirty = true;
        }
        if (ruleOutcome.Archive) {
          thread.Status = 'Archived';
          thread.IsArchived = true;
          threadDirty = true;
        }
        if (ruleOutcome.MarkRead) {
          thread.IsRead = true;
          thread.UnreadCount = 0;
          threadDirty = true;
        }
        if (ruleOutcome.MarkNeedsReply !== null) {
          thread.NeedsReply = ruleOutcome.MarkNeedsReply;
          threadDirty = true;
        }
        if (ruleOutcome.SnoozeUntil) {
          thread.Status = 'Snoozed';
          thread.SnoozedUntil = ruleOutcome.SnoozeUntil;
          threadDirty = true;
        }
        if (threadDirty) {
          await thread.Save();
        }
        if (ruleOutcome.TagsToAdd.length > 0) {
          await this.ApplyNativeTags(provider, user, thread.ID, ruleOutcome.TagsToAdd);
        }
      }

      // 2. Enabled Entity Resolvers (T0 with persisted TextQuoteAnchorJSON)
      const bodyText = msg.BodyPlainText ?? '';
      for (const resolverMeta of resolvers) {
        const targets = ParseResolverTargets(resolverMeta.ConfigurationJSON);
        if (targets.length === 0) continue;
        const resolverDriver = this.ResolverRegistry.ResolveDriver(resolverMeta.DriverClass);
        const candidates = await resolverDriver.ResolveCandidates(
          provider,
          principal,
          bodyText,
          this.hmacSecret,
          recipients,
          targets,
        );
        for (const candidate of candidates) {
          const link = await provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', user);
          link.ThreadID = thread.ID;
          link.MessageID = msg.ID;
          link.ResolvedForUserID = user.ID;
          link.TargetEntityID = candidate.TargetEntityID;
          link.TargetRecordID = candidate.TargetRecordID;
          link.ResolverID = resolverMeta.ID;
          link.LinkKind = 'Inline T0';
          link.TextQuoteAnchorJSON = JSON.stringify(candidate.Anchor);
          link.Confidence = candidate.Confidence;
          link.State = 'Active';
          await link.Save();
        }
      }

      // 3. Optional swappable AI Triage ($0 bypass when EnableAITriage = false)
      const triage = await this.AIService.TriageMessage(provider, user, resolvedPolicy, {
        ChannelKind: channelKind,
        IsExternalAudience: thread.IsExternalAudience,
        SenderName: msg.SenderName,
        SenderAddress: msg.SenderAddress,
        Subject: msg.Subject ?? thread.Subject,
        BodyText: bodyText,
      });
      if (!triage.Skipped && !triage.ErrorMessage) {
        if (triage.CategoryID) thread.TriageCategoryID = triage.CategoryID;
        if (triage.Priority) thread.TriagePriority = triage.Priority;
        if (triage.Summary) thread.TriageSummary = triage.Summary;
        if (triage.NeedsReply !== undefined) thread.NeedsReply = triage.NeedsReply;
        await thread.Save();
        if (triage.SuggestedTags.length > 0) {
          await this.ApplyNativeTags(provider, user, thread.ID, triage.SuggestedTags);
        }
      }

      // 4. Optional Axis 4 Agent Extensions (strictly zero calls when 0 enabled)
      if (extensions.length > 0) {
        const descriptors = extensions.map((e) => ({
          DriverClass: e.DriverClass,
          IsEnabled: e.IsEnabled,
          Priority: e.Priority,
        }));
        const tools = this.buildPrincipalScopedTools(provider, user);
        await this.AgentExtensionRegistry.DispatchEvent(
          principal,
          descriptors,
          {
            EventName: 'MessageArrived',
            ThreadID: thread.ID,
            MessageID: msg.ID,
            OccurredAt: new Date().toISOString(),
          },
          tools,
        );
        if (thread.IsExternalAudience) {
          await this.AgentExtensionRegistry.DispatchEvent(
            principal,
            descriptors,
            {
              EventName: 'ExternalAudienceDetected',
              ThreadID: thread.ID,
              MessageID: msg.ID,
              OccurredAt: new Date().toISOString(),
            },
            tools,
          );
        }
      }
    }
  }

  private buildPrincipalScopedTools(provider: IMetadataProvider, user: UserInfo): PrincipalScopedInboxTools {
    return {
      ProposeDraft: async (threadId: string, bodyPlainText: string) => {
        const thread = await this.loadOwnedThread(provider, user, threadId);
        if (!thread) throw new Error('Thread not found.');
        const draft = await provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', user);
        draft.ThreadID = thread.ID;
        draft.AccountID = thread.AccountID;
        draft.OwnerUserID = user.ID;
        draft.ProviderMessageID = `ext-draft-${randomUUID()}`;
        draft.Direction = 'Outbound';
        draft.MessageKind = 'Draft';
        draft.AuthoredBy = 'Agent Draft Unedited';
        draft.Subject = `Re: ${thread.Subject ?? ''}`;
        draft.BodyPlainText = bodyPlainText;
        draft.IsDraft = true;
        draft.IsRead = true;
        draft.OutboxState = 'None';
        if (!(await draft.Save())) {
          throw new Error(draft.LatestResult?.CompleteMessage ?? 'Failed to save extension draft.');
        }
        return { DraftMessageID: draft.ID };
      },
      ApplyTag: async (threadId: string, tagName: string) => {
        await this.ApplyNativeTags(provider, user, threadId, [tagName]);
      },
      SnoozeThread: async (threadId: string, untilIso: string) => {
        const thread = await this.loadOwnedThread(provider, user, threadId);
        if (!thread) throw new Error('Thread not found.');
        thread.Status = 'Snoozed';
        thread.SnoozedUntil = new Date(untilIso);
        if (!(await thread.Save())) {
          throw new Error(thread.LatestResult?.CompleteMessage ?? 'Failed to snooze thread.');
        }
      },
    };
  }

  private async claimAndDispatchMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    now: Date,
    approvedByHuman: boolean,
  ): Promise<{ Dispatched: boolean; OutboxState: MJInboxMessageEntity['OutboxState']; ProviderMessageID?: string; ErrorMessage?: string }> {
    return withMessageLock(messageId, () =>
      this.claimAndDispatchMessageInner(provider, user, messageId, now, approvedByHuman),
    );
  }

  private async claimAndDispatchMessageInner(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    now: Date,
    approvedByHuman: boolean,
  ): Promise<{ Dispatched: boolean; OutboxState: MJInboxMessageEntity['OutboxState']; ProviderMessageID?: string; ErrorMessage?: string }> {
    const msg = await this.loadOwnedMessage(provider, user, messageId, true);
    if (!msg) {
      return { Dispatched: false, OutboxState: 'None', ErrorMessage: 'Message not found.' };
    }
    const expectedState: MJInboxMessageEntity['OutboxState'] = approvedByHuman ? 'Pending Approval' : 'Queued Undo';
    if (msg.OutboxState !== expectedState) {
      return { Dispatched: false, OutboxState: msg.OutboxState };
    }
    if (!approvedByHuman && msg.OutboxSendsAt && new Date(msg.OutboxSendsAt).getTime() > now.getTime()) {
      return { Dispatched: false, OutboxState: msg.OutboxState };
    }

    const account = await this.loadAccount(provider, user, msg.AccountID);
    const channelType = account ? await this.loadChannelType(provider, user, account.ChannelTypeID) : null;
    if (!account || !channelType) {
      return { Dispatched: false, OutboxState: msg.OutboxState, ErrorMessage: 'Account or channel type unavailable at dispatch.' };
    }
    if (!this.canSendFromAccount(user, account)) {
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      await msg.Save();
      return { Dispatched: false, OutboxState: 'Cancelled', ErrorMessage: 'Caller lost send grant on account before dispatch.' };
    }

    // Re-evaluate monotonic governance + AudienceHash right before dispatch to defeat
    // direct CRUD tampering with OutboxState or policy tightening during the grace window.
    const resolvedPolicy = await LoadAndResolveEffectiveInboxPolicy(provider, user);
    const rawRecipients = parseRecipientsStrict(msg.RecipientsJSON);
    const classified = ClassifyRecipientsServerSide(rawRecipients, resolvedPolicy.EffectivePolicy.InternalDomains);
    const hasExternal = classified.some((r) => r.IsExternal);

    if (!msg.AudienceHash || !VerifyAudienceHash(classified, msg.AudienceHash, this.hmacSecret)) {
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      await msg.Save();
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: 'Dispatch blocked: AudienceHash missing or does not match current recipients.',
      };
    }

    const isAgentSend = msg.AuthoredBy === 'Agent Auto Send' || Boolean(msg.InitiatedByAgentRunID);
    const recentAgentSends = isAgentSend && !approvedByHuman ? await this.countAgentSendsLastHour(provider, user) : 0;
    const decision = EvaluateSendGovernance(
      resolvedPolicy,
      account.ChannelTypeID,
      hasExternal,
      recentAgentSends,
      isAgentSend && !approvedByHuman,
    );

    if (!decision.ChannelAllowed || (!approvedByHuman && isAgentSend && !decision.AllowedToSend)) {
      msg.OutboxState = 'Cancelled';
      msg.IsDraft = true;
      msg.GovernanceDecisionJSON = JSON.stringify(decision);
      await msg.Save();
      return {
        Dispatched: false,
        OutboxState: 'Cancelled',
        ErrorMessage: `Dispatch blocked by re-evaluated governance policy: ${decision.Reasons.join(' ')}`,
      };
    }

    const thread = await this.loadOwnedThread(provider, user, msg.ThreadID);
    const threadMessages = thread ? await this.loadThreadMessages(provider, user, thread.ID) : [];
    const replyTarget = [...threadMessages]
      .reverse()
      .find((m) => !UUIDsEqual(m.ID, msg.ID) && m.ProviderMessageID && !m.ProviderMessageID.startsWith('pending-'));

    const driver = this.ChannelRegistry.ResolveDriver(channelType);
    let receipt;
    try {
      receipt = await driver.DispatchMessage(this.buildChannelContext(provider, user, channelType, account), {
        ThreadProviderID: thread?.ProviderThreadID ?? null,
        ReplyToProviderMessageID: replyTarget?.ProviderMessageID ?? null,
        MessageKind: msg.MessageKind,
        Recipients: classified,
        Subject: msg.Subject ?? '',
        BodyPlainText: msg.BodyPlainText ?? '',
        BodyHTML: msg.BodyHTML,
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      return { Dispatched: false, OutboxState: msg.OutboxState, ErrorMessage: errorMessage };
    }

    msg.ProviderMessageID = receipt.ProviderMessageID;
    msg.OutboxState = 'Sent';
    msg.IsDraft = false;
    msg.SentAt = new Date(receipt.SentAt);
    msg.ExternalAcknowledged = msg.ExternalAcknowledged || approvedByHuman;
    msg.GovernanceDecisionJSON = JSON.stringify(decision);

    if (!(await msg.Save())) {
      return {
        Dispatched: false,
        OutboxState: msg.OutboxState,
        ErrorMessage: `Driver dispatched message (${receipt.ProviderMessageID}), but failed to update OutboxState: ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      };
    }
    if (thread && hasExternal && !thread.IsExternalAudience) {
      thread.IsExternalAudience = true;
      await thread.Save();
    }
    return { Dispatched: true, OutboxState: 'Sent', ProviderMessageID: receipt.ProviderMessageID };
  }

  private async saveAgentApprovalOrPlainDraft(
    provider: IMetadataProvider,
    user: UserInfo,
    msg: MJInboxMessageEntity,
    activeThread: MJInboxThreadEntity,
    recipients: ReadonlyArray<InboxRecipient>,
    reasons: ReadonlyArray<string>,
    hasExternal: boolean,
    audienceHash: string,
    trustedAgentId: string | null,
    trustedAgentRunId: string | null,
  ): Promise<InboxSendOutcome> {
    const approvalResult = await this.createApprovalRequest(
      provider,
      user,
      msg.Subject ?? '',
      msg.BodyPlainText ?? '',
      recipients,
      reasons,
      trustedAgentId,
      trustedAgentRunId,
    );

    msg.AuthoredBy = 'Agent Draft Unedited';
    msg.IsDraft = true;

    // Never mark Pending Approval without a real persisted MJ: AI Agent Requests record!
    if (!approvalResult.ApprovalRequestID) {
      msg.OutboxState = 'None';
      msg.ApprovalRequestID = null;
      await msg.Save();
      await this.updateThreadAfterOutbound(activeThread, hasExternal);
      return {
        Success: false,
        ThreadID: activeThread.ID,
        MessageID: msg.ID,
        OutboxState: 'None',
        AudienceHash: audienceHash,
        ErrorMessage: `Could not create approval request (${approvalResult.ErrorMessage ?? 'missing trusted AgentID'}). Saved as plain draft instead.`,
      };
    }

    msg.OutboxState = 'Pending Approval';
    msg.ApprovalRequestID = approvalResult.ApprovalRequestID;
    if (!(await msg.Save())) {
      return {
        Success: false,
        OutboxState: 'None',
        ErrorMessage: msg.LatestResult?.CompleteMessage ?? 'Failed to save pending-approval draft.',
      };
    }
    await this.updateThreadAfterOutbound(activeThread, hasExternal);
    return {
      Success: true,
      ThreadID: activeThread.ID,
      MessageID: msg.ID,
      OutboxState: 'Pending Approval',
      AudienceHash: audienceHash,
      ApprovalRequestID: approvalResult.ApprovalRequestID,
    };
  }

  private async updateThreadAfterOutbound(thread: MJInboxThreadEntity, hasExternal: boolean): Promise<void> {
    thread.LastMessageAt = new Date();
    thread.MessageCount = (thread.MessageCount ?? 0) + 1;
    if (hasExternal && !thread.IsExternalAudience) {
      thread.IsExternalAudience = true;
    }
    await thread.Save();
  }

  private buildChannelContext(
    provider: IMetadataProvider,
    user: UserInfo,
    channelType: MJInboxChannelTypeEntity,
    account: MJInboxAccountEntity,
  ): InboxChannelProviderContext {
    return {
      Provider: provider,
      Principal: CreatePrincipalContext(user),
      ChannelType: channelType,
      Account: account,
      HmacSecret: this.hmacSecret,
    };
  }

  private canSendFromAccount(user: UserInfo, account: MJInboxAccountEntity): boolean {
    if (isInboxAdmin(user)) return true;
    if (account.OwnerUserID && UUIDsEqual(account.OwnerUserID, user.ID)) return true;
    if (account.AccountScope === 'Personal') return false;
    // Org Shared / Native Virtual accounts require an explicit grant for non-owners.
    const policy = parseJsonObject(account.SyncPolicyJSON);
    const allowedUsers = new UUIDSet(
      Array.isArray(policy.AuthorizedUserIDs)
        ? policy.AuthorizedUserIDs.filter((id): id is string => typeof id === 'string')
        : [],
    );
    if (allowedUsers.Has(user.ID)) {
      return true;
    }
    const allowedRoles = new UUIDSet(
      Array.isArray(policy.AuthorizedRoleIDs)
        ? policy.AuthorizedRoleIDs.filter((id): id is string => typeof id === 'string')
        : [],
    );
    const userRoles = user.UserRoles?.map((r) => r.RoleID) ?? [];
    return userRoles.some((rid) => allowedRoles.Has(rid));
  }

  private async filterAccessibleLinks(
    provider: IMetadataProvider,
    user: UserInfo,
    links: ReadonlyArray<MJInboxEntityLinkEntity>,
  ): Promise<MJInboxEntityLinkEntity[]> {
    const out: MJInboxEntityLinkEntity[] = [];
    for (const link of links) {
      if (link.LinkKind === 'Shared Snapshot') {
        const access = await this.ResolveEntityHovercard(provider, user, link.TargetEntityID, link.TargetRecordID);
        if (access.Allowed) {
          out.push(link);
        }
      } else if (UUIDsEqual(link.ResolvedForUserID, user.ID)) {
        out.push(link);
      }
    }
    return out;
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

  private async loadOwnedMessage(
    provider: IMetadataProvider,
    user: UserInfo,
    messageId: string,
    bypassCache: boolean = false,
  ): Promise<MJInboxMessageEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ID = '${EscapeSQLString(messageId)}' AND OwnerUserID = '${EscapeSQLString(user.ID)}'`,
        MaxRows: 1,
        BypassCache: bypassCache,
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
  }

  private async loadThreadMessages(
    provider: IMetadataProvider,
    user: UserInfo,
    threadId: string,
  ): Promise<MJInboxMessageEntity[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJInboxMessageEntity>(
      {
        EntityName: 'MJ: Inbox Messages',
        ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
        OrderBy: 'ReceivedAt ASC, SentAt ASC',
        ResultType: 'entity_object',
      },
      user,
    );
    return res.Success ? res.Results : [];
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
    const cutoffIso = new Date(Date.now() - ONE_HOUR_MS).toISOString();
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID'],
        ExtraFilter: `OwnerUserID = '${EscapeSQLString(user.ID)}' AND AuthoredBy = 'Agent Auto Send' AND SentAt >= '${cutoffIso}'`,
        BypassCache: true,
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
    trustedAgentId: string | null,
    trustedAgentRunId: string | null,
  ): Promise<{ ApprovalRequestID: string | null; ErrorMessage?: string }> {
    const agentId = trustedAgentId || (await this.resolveApprovalAgentId(provider, user, trustedAgentRunId));
    if (!agentId) {
      return {
        ApprovalRequestID: null,
        ErrorMessage: 'Trusted AgentID could not be resolved from execution context.',
      };
    }

    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', user);
    req.AgentID = agentId;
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
    if (!(await req.Save())) {
      return {
        ApprovalRequestID: null,
        ErrorMessage: req.LatestResult?.CompleteMessage ?? 'Failed to save MJ: AI Agent Requests row.',
      };
    }
    return { ApprovalRequestID: req.ID };
  }

  private async resolveApprovalAgentId(
    provider: IMetadataProvider,
    user: UserInfo,
    trustedAgentRunId: string | null,
  ): Promise<string | null> {
    if (!trustedAgentRunId) {
      return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const runRes = await rv.RunView<{ AgentID: string }>(
      {
        EntityName: 'MJ: AI Agent Runs',
        Fields: ['AgentID'],
        ExtraFilter: `ID = '${EscapeSQLString(trustedAgentRunId)}'`,
        MaxRows: 1,
        ResultType: 'simple',
      },
      user,
    );
    if (runRes.Success && runRes.Results.length > 0 && runRes.Results[0].AgentID) {
      return runRes.Results[0].AgentID;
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

  private async loadThreadIdsForTag(provider: IMetadataProvider, user: UserInfo, tagName: string): Promise<string[]> {
    const threadEntity = provider.EntityByName('MJ: Inbox Threads');
    if (!threadEntity) return [];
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
    return res.Success ? res.Results.map((r) => r.RecordID).filter(Boolean) : [];
  }
}

function isInboxAdmin(user: UserInfo): boolean {
  return user.Type === 'Owner';
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseRecipientsStrict(raw: string | null | undefined): InboxRecipient[] {
  if (!raw) return [];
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

function resolveThreadMessage(
  messages: ReadonlyArray<MJInboxMessageEntity>,
  messageId: string | undefined,
): MJInboxMessageEntity | undefined {
  if (!messageId) {
    return messages[messages.length - 1];
  }
  return messages.find((m) => UUIDsEqual(m.ID, messageId));
}

function mergePreflightWarnings(
  subjectWarnings: ReturnType<typeof RunPromotionPreflight>,
  bodyWarnings: ReturnType<typeof RunPromotionPreflight>,
): ReturnType<typeof RunPromotionPreflight> {
  const seen = new Set<string>();
  const merged: ReturnType<typeof RunPromotionPreflight> = [];
  for (const w of subjectWarnings) {
    const key = `subject:${w.Code}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push({ ...w, Message: `[Subject] ${w.Message}` });
    }
  }
  for (const w of bodyWarnings) {
    const key = `body:${w.Code}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(w);
    }
  }
  return merged;
}
