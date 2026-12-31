import { LogError } from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { CompareSlackTs } from '@memberjunction/communication-engine';
import {
  EmojiToSlackShortcode,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
  type InboxChannelType,
  type InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import type { InboxRecipient } from '../crypto/inbox-crypto.js';
import { SanitizeInboundInboxMessageTier0 } from '../security/inbox-tier0-sanitizer.js';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  ClassifyRecipientsServerSide,
  InboxChannelError,
  ParseRetryAfterSeconds,
  PersistNormalizedSyncItems,
  ResolveEffectiveSyncReceivedAfter,
  type InboxChannelCapabilities,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxMessageReaction,
  type InboxMessageReactionInput,
  type InboxToggleReactionResult,
  type NormalizedSyncItem,
} from './base-channel-provider.js';
import { ParseSlackThreadProviderId } from './local-json-multisource-helpers.js';
import {
  ExtractSlackErrorCode,
  FetchSlackChannelHistory,
  FetchSlackSelfIdentity,
  FetchSlackThreadReplies,
  ListSlackConversations,
  ResolveSlackUserProfile,
  SLACK_WEB_API_BASE_URL,
  type SlackConversation,
  type SlackMessage,
  type SlackSelfIdentity,
  type SlackUserLookupState,
  type SlackUserProfile,
} from './slack-api-client.js';
import {
  EpochMsToSlackTs,
  FormatSlackConversationSubject,
  MapSlackFilesToAttachments,
  MaxSlackTs,
  ParseSlackChannelSubscriptionPolicy,
  ParseSlackReactionEntries,
  ParseSlackReactionTarget,
  ParseSlackSyncCursor,
  PruneSlackThreadCursors,
  SerializeSlackCursorJson,
  ShouldSyncSlackChannel,
  SlackTsToEpochMs,
  TextMentionsSlackUser,
  type SlackChannelPendingBackfill,
  type SlackMessageFilterMode,
  type SlackReactionUserProfile,
  type SlackSyncCursorState,
} from './slack-channel-helpers.js';

/** Raw Slack message reaction object as returned by `conversations.history` / `reactions.get`. */
export interface SlackRawReaction {
  name?: string | null;
  count?: number | null;
  users?: ReadonlyArray<string> | null;
}

/**
 * Parse Slack Web API `message.reactions[]` entries into canonical MJ {@link InboxMessageReaction}
 * buckets using {@link SlackShortcodeToEmoji}.
 */
export function ParseSlackReactions(
  rawReactions: ReadonlyArray<SlackRawReaction> | null | undefined,
  selfSlackUserId?: string | null,
  displayNamesByUserId?: ReadonlyMap<string, string | SlackReactionUserProfile>,
): InboxMessageReaction[] {
  if (!Array.isArray(rawReactions) || rawReactions.length === 0) return [];
  const entries = rawReactions.map((r) => ({
    Name: r?.name ?? '',
    Count: typeof r?.count === 'number' && r.count > 0 ? r.count : 0,
    Users: Array.isArray(r?.users)
      ? r.users.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : [],
  }));
  return ParseSlackReactionEntries(entries, selfSlackUserId, displayNamesByUserId);
}

// Preserve intra-package exports of Slack helper APIs from slack-channel-provider.ts for existing callers.
export {
  ParseSlackChannelSubscriptionPolicy,
  ParseSlackSyncCursor,
  ShouldSyncSlackChannel,
  type SlackChannelPendingBackfill,
  type SlackChannelSubscriptionMode,
  type SlackChannelSubscriptionPolicy,
  type SlackConversationType,
  type SlackMessageFilterMode,
  type SlackReactionUserProfile,
  type SlackSyncCursorState,
} from './slack-channel-helpers.js';
export { SLACK_WEB_API_BASE_URL } from './slack-api-client.js';

const SLACK_SKIPPABLE_CHANNEL_ERRORS: ReadonlySet<string> = new Set([
  'is_archived',
  'channel_not_found',
  'not_in_channel',
]);

const SLACK_IGNORED_MESSAGE_SUBTYPES: ReadonlySet<string> = new Set([
  'channel_join',
  'channel_leave',
  'group_join',
  'group_leave',
  'channel_topic',
  'channel_purpose',
  'channel_name',
  'group_topic',
  'group_purpose',
  'group_name',
]);

interface SlackDelegatedIdentity {
  AccessToken: string;
  ExternalEmail: string | null;
}

interface SlackConversationSyncOutcome {
  Items: NormalizedSyncItem[];
  NextChannelTs: string | null;
  PendingBackfill: SlackChannelPendingBackfill | null;
  NextThreadCursors: Record<string, string>;
}

/**
 * First-party Slack channel provider supporting live incremental inbound sync
 * (`conversations.list`, `conversations.history`, `conversations.replies` with resumable
 * backfills and active-thread reply polling), outbound `chat.postMessage`, and unrestricted
 * emoji reactions (`reactions.add` / `reactions.remove`).
 */
@RegisterClass(BaseInboxChannelProvider, 'Slack')
export class SlackInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'Slack';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    ReactionPalette: ['👍', '❤️', '😂', '🎉', '👀', '🙏'],
    SupportsQuoteReply: true,
    SupportsRichHtml: false,
    SupportsThreads: true,
    ReadState: { Granularity: 'Cursor', Bidirectional: true, CanRewind: true },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsOutboundAttachments: false,
    SupportsNewConversation: false,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: false,
    PushTransport: 'PollOnly',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: false,
    SupportsReactions: true,
    ReactionCapabilities: { Supported: true, AllowedEmojis: null, SupportsRemove: true },
    SupportsSourceTags: false,
    SupportsSourceCorrelationMetadata: false,
    SupportsSnoozeFolderMirror: false,
  };

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Slack') {
      return { Supported: true, AllowedEmojis: null, SupportsRemove: true };
    }
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleSlackReaction(ctx, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleSlackReaction(ctx, input, 'remove');
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    if (ctx.AbortSignal?.aborted) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
        ErrorMessage: 'Account sync lease aborted before Slack sync.',
        ErrorHealthStatus: 'Disconnected',
      };
    }

    const policy = ParseSlackChannelSubscriptionPolicy(ctx.Account.SyncPolicyJSON);
    if (policy.Mode === 'none') {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
      };
    }

    const identity = await this.resolveSlackDelegatedIdentity(ctx);
    const selfIdentity = await FetchSlackSelfIdentity(identity.AccessToken, ctx.AbortSignal);
    const lookbackFloorTs = EpochMsToSlackTs(
      ResolveEffectiveSyncReceivedAfter(null, ctx.Account.SyncPolicyJSON, true, ctx.MaxSyncLookbackDays).getTime(),
    );
    const storedCursor: SlackSyncCursorState = forceFullSync
      ? { ChannelCursors: {}, PendingBackfills: {}, ThreadCursors: {} }
      : ParseSlackSyncCursor(ctx.Account.SyncCursorJSON);

    const conversations = await ListSlackConversations(
      identity.AccessToken,
      policy.ConversationTypes,
      ctx.AbortSignal,
    );
    const eligibleBase = conversations.filter((conv) => {
      if (conv.IsArchived) return false;
      if (!conv.IsIm && !conv.IsMpim && conv.IsMember === false) return false;
      return ShouldSyncSlackChannel(conv.ChannelID, policy);
    });
    // Rotate starting channel when resuming after a 429 throttle so later channels never starve (M-5).
    const resumeIdx = !forceFullSync && storedCursor.ResumeFromChannelID
      ? eligibleBase.findIndex((c) => c.ChannelID === storedCursor.ResumeFromChannelID)
      : -1;
    const eligible =
      resumeIdx > 0
        ? [...eligibleBase.slice(resumeIdx), ...eligibleBase.slice(0, resumeIdx)]
        : eligibleBase;

    const sweep = await this.sweepEligibleConversations(
      ctx,
      identity,
      selfIdentity,
      eligible,
      storedCursor,
      lookbackFloorTs,
      policy.FilterMode,
      forceFullSync,
    );

    if (sweep.FatalError && sweep.CollectedItems.length === 0) {
      throw sweep.FatalError;
    }

    return this.persistAndFinalizeSlackSync(ctx, storedCursor, sweep, eligible.length, forceFullSync);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.Attachments && input.Attachments.length > 0) {
      throw new InboxChannelError(
        'SlackInboxProvider.DispatchMessage does not yet support outbound file attachments.',
        'Healthy',
        'Definite',
      );
    }
    const token = await this.resolveSlackAccessToken(ctx);
    const parsedThread = input.ThreadProviderID ? ParseSlackThreadProviderId(input.ThreadProviderID) : null;
    const target = ParseSlackReactionTarget({
      ThreadProviderID: input.ThreadProviderID ?? '',
      ProviderMessageID: input.ReplyToProviderMessageID ?? '',
      Emoji: '',
    });
    const channelId =
      input.ComposeTarget?.Source === 'Slack'
        ? input.ComposeTarget.ChannelID.trim()
        : parsedThread?.ChannelID || target.Channel;
    const threadTs =
      input.ComposeTarget?.Source === 'Slack'
        ? input.ComposeTarget.ThreadTs ?? null
        : parsedThread?.ThreadTs ?? null;
    if (!channelId) {
      throw new InboxChannelError('Slack dispatch requires a target Slack channel ID.', 'Healthy', 'Definite');
    }
    const res = await fetch(`${SLACK_WEB_API_BASE_URL}/chat.postMessage`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ channel: channelId, text: input.BodyPlainText, ...(threadTs ? { thread_ts: threadTs } : {}) }),
    });
    const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; ts?: string; error?: string };
    if (!res.ok || !payload.ok || !payload.ts) {
      const isThrottled = res.status === 429 || payload.error === 'ratelimited';
      const retryAfterSeconds = isThrottled ? ParseRetryAfterSeconds(res.headers.get('retry-after')) : undefined;
      const health = isThrottled
        ? 'Throttled'
        : payload.error === 'invalid_auth' || payload.error === 'token_revoked'
          ? 'Reauth Required'
          : 'Disconnected';
      throw new InboxChannelError(
        `Slack chat.postMessage failed: ${payload.error || `HTTP ${res.status}`}`,
        health,
        'Definite',
        retryAfterSeconds,
      );
    }
    return {
      ProviderMessageID: `slack-${channelId}-${payload.ts}`,
      ProviderThreadID: input.ThreadProviderID?.trim() || `slack-${channelId}`,
      SentAt: new Date().toISOString(),
    };
  }

  private async sweepEligibleConversations(
    ctx: InboxChannelProviderContext,
    identity: SlackDelegatedIdentity,
    selfIdentity: SlackSelfIdentity,
    eligible: ReadonlyArray<SlackConversation>,
    storedCursor: SlackSyncCursorState,
    lookbackFloorTs: string,
    filterMode: SlackMessageFilterMode,
    forceFullSync: boolean,
  ): Promise<{
    CollectedItems: NormalizedSyncItem[];
    CandidateState: SlackSyncCursorState;
    SucceededChannels: number;
    MissingScopeChannels: string[];
    UnexpectedErrors: string[];
    FatalError: InboxChannelError | null;
  }> {
    const userState: SlackUserLookupState = { ProfileCache: new Map(), DisplayNames: new Map(), SkipLookups: false };
    const candidateState: SlackSyncCursorState = {
      ChannelCursors: { ...storedCursor.ChannelCursors },
      PendingBackfills: { ...storedCursor.PendingBackfills },
      ThreadCursors: { ...storedCursor.ThreadCursors },
    };
    const collectedItems: NormalizedSyncItem[] = [];
    const missingScopeChannels: string[] = [];
    const unexpectedErrors: string[] = [];
    let succeededChannels = 0;
    let fatalError: InboxChannelError | null = null;

    for (const conv of eligible) {
      if (ctx.AbortSignal?.aborted) break;
      const storedChannelTs = !forceFullSync ? storedCursor.ChannelCursors[conv.ChannelID] : undefined;
      const effectiveOldestTs =
        storedChannelTs && CompareSlackTs(storedChannelTs, lookbackFloorTs) > 0 ? storedChannelTs : lookbackFloorTs;
      const pendingBackfill = !forceFullSync ? storedCursor.PendingBackfills[conv.ChannelID] ?? null : null;
      const trackedThreads = !forceFullSync ? storedCursor.ThreadCursors[conv.ChannelID] ?? {} : {};

      try {
        const outcome = await this.syncSingleSlackConversation(
          ctx, identity, selfIdentity, conv, effectiveOldestTs, pendingBackfill, trackedThreads, filterMode, userState,
        );
        succeededChannels++;
        collectedItems.push(...outcome.Items);
        this.applyChannelCursorOutcome(candidateState, conv.ChannelID, outcome);
      } catch (err) {
        if (err instanceof InboxChannelError && (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Reauth Required')) {
          if (err.HealthStatus === 'Throttled') {
            candidateState.ResumeFromChannelID = conv.ChannelID;
          }
          fatalError = err;
          break;
        }
        const errCode = ExtractSlackErrorCode(err);
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`[SlackInboxProvider] Isolated error syncing Slack channel '${conv.ChannelID}': ${msg}`);
        if (errCode === 'missing_scope') missingScopeChannels.push(conv.ChannelID);
        else if (!errCode || !SLACK_SKIPPABLE_CHANNEL_ERRORS.has(errCode)) unexpectedErrors.push(`Channel ${conv.ChannelID}: ${msg}`);
      }
    }

    if (missingScopeChannels.length > 0) {
      LogError(
        `[SlackInboxProvider] Partial Slack OAuth scope warning for '${ctx.Account.DisplayLabel}': missing history scope on ${missingScopeChannels.length} channel(s): ${missingScopeChannels.join(', ')}`,
      );
    }
    return {
      CollectedItems: collectedItems,
      CandidateState: candidateState,
      SucceededChannels: succeededChannels,
      MissingScopeChannels: missingScopeChannels,
      UnexpectedErrors: unexpectedErrors,
      FatalError: fatalError,
    };
  }

  private applyChannelCursorOutcome(
    state: SlackSyncCursorState,
    channelId: string,
    outcome: SlackConversationSyncOutcome,
  ): void {
    if (outcome.PendingBackfill) {
      state.PendingBackfills[channelId] = outcome.PendingBackfill;
    } else {
      delete state.PendingBackfills[channelId];
      if (outcome.NextChannelTs) {
        const nextTs = MaxSlackTs(state.ChannelCursors[channelId], outcome.NextChannelTs);
        if (nextTs) state.ChannelCursors[channelId] = nextTs;
      }
    }
    if (Object.keys(outcome.NextThreadCursors).length > 0) {
      state.ThreadCursors[channelId] = outcome.NextThreadCursors;
    } else {
      delete state.ThreadCursors[channelId];
    }
  }

  private async persistAndFinalizeSlackSync(
    ctx: InboxChannelProviderContext,
    storedCursor: SlackSyncCursorState,
    sweep: {
      CollectedItems: NormalizedSyncItem[];
      CandidateState: SlackSyncCursorState;
      SucceededChannels: number;
      MissingScopeChannels: string[];
      UnexpectedErrors: string[];
      FatalError: InboxChannelError | null;
    },
    eligibleCount: number,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const sortedItems = sweep.CollectedItems.sort((a, b) => (a.CursorTimestampMs ?? 0) - (b.CursorTimestampMs ?? 0));
    const persisted = await PersistNormalizedSyncItems(ctx, sortedItems, 'SlackInboxProvider.SyncAccount');
    const finalCursorState = persisted.ErrorMessage ? storedCursor : sweep.CandidateState;
    const mergedCursorJson = SerializeSlackCursorJson(
      persisted.NextCursorJSON ?? ctx.Account.SyncCursorJSON,
      finalCursorState,
      forceFullSync,
    );

    const allFailedMissingScope =
      eligibleCount > 0 && sweep.SucceededChannels === 0 && sweep.MissingScopeChannels.length === eligibleCount;
    const allFailedUnexpected =
      eligibleCount > 0 && sweep.SucceededChannels === 0 && sweep.UnexpectedErrors.length > 0;

    const errors: string[] = [];
    if (sweep.FatalError) errors.push(sweep.FatalError.message);
    if (persisted.ErrorMessage) errors.push(persisted.ErrorMessage);
    if (allFailedMissingScope) {
      errors.push(
        `Slack OAuth token is missing required history scopes for all ${eligibleCount} eligible channel(s). Reconnect Slack with channel/DM history scopes.`,
      );
    } else if (allFailedUnexpected) {
      errors.push(...sweep.UnexpectedErrors);
    }

    const effectiveHealth =
      sweep.FatalError?.HealthStatus ??
      persisted.ErrorHealthStatus ??
      (allFailedMissingScope ? 'Reauth Required' : allFailedUnexpected ? 'Disconnected' : undefined);
    const effectiveRetryAfter = sweep.FatalError?.RetryAfterSeconds ?? persisted.RetryAfterSeconds;

    return {
      ...persisted,
      NextCursorJSON: mergedCursorJson,
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; '), ErrorHealthStatus: effectiveHealth } : {}),
      ...(effectiveRetryAfter !== undefined ? { RetryAfterSeconds: effectiveRetryAfter } : {}),
    };
  }

  private filterChannelMessagesByMode(
    conv: SlackConversation,
    messages: ReadonlyArray<SlackMessage>,
    filterMode: SlackMessageFilterMode,
    selfSlackUserId: string | null,
  ): SlackMessage[] {
    if (filterMode === 'all_messages' || conv.IsIm || conv.IsMpim) return [...messages];
    if (!selfSlackUserId) return [];

    const matchingThreadKeys = new Set<string>();
    for (const msg of messages) {
      const isMatch =
        msg.UserID === selfSlackUserId ||
        TextMentionsSlackUser(msg.Text, selfSlackUserId) ||
        msg.ReplyUsers.includes(selfSlackUserId);
      if (isMatch) matchingThreadKeys.add(msg.ThreadTs || msg.Ts);
    }
    return messages.filter((msg) => matchingThreadKeys.has(msg.ThreadTs || msg.Ts));
  }

  private async expandSlackThreadsForConversation(
    accessToken: string,
    channelId: string,
    byTs: Map<string, SlackMessage>,
    historyThreadRoots: ReadonlyArray<SlackMessage>,
    trackedThreadCursors: Readonly<Record<string, string>>,
    abortSignal?: AbortSignal,
  ): Promise<Record<string, string>> {
    const nextThreadCursors: Record<string, string> = { ...trackedThreadCursors };
    const threadsToPoll = new Map<string, string | null>();
    for (const root of historyThreadRoots) {
      const threadTs = root.ThreadTs || root.Ts;
      threadsToPoll.set(threadTs, trackedThreadCursors[threadTs] ?? null);
    }
    for (const [trackedTs, lastReplyTs] of Object.entries(trackedThreadCursors)) {
      if (!threadsToPoll.has(trackedTs)) threadsToPoll.set(trackedTs, lastReplyTs);
    }

    for (const [threadTs, replyOldest] of threadsToPoll.entries()) {
      if (abortSignal?.aborted) break;
      const replies = await FetchSlackThreadReplies(accessToken, channelId, threadTs, replyOldest, abortSignal);
      let newestInThread: string | null = replyOldest;
      for (const reply of replies.Messages) {
        if (reply.Subtype && SLACK_IGNORED_MESSAGE_SUBTYPES.has(reply.Subtype)) continue;
        if (replyOldest && reply.Ts === threadTs && CompareSlackTs(reply.Ts, replyOldest) <= 0 && !byTs.has(reply.Ts)) continue;
        const existing = byTs.get(reply.Ts);
        byTs.set(
          reply.Ts,
          existing ? { ...existing, ...reply, ThreadTs: reply.ThreadTs || threadTs } : { ...reply, ThreadTs: reply.ThreadTs || threadTs },
        );
        newestInThread = MaxSlackTs(newestInThread, reply.Ts);
      }
      // conversations.replies returns oldest-first, so advancing to newestInThread even on page cap safely resumes next sweep (M-2).
      if (newestInThread) nextThreadCursors[threadTs] = newestInThread;
      else if (!nextThreadCursors[threadTs]) nextThreadCursors[threadTs] = threadTs;
    }
    return PruneSlackThreadCursors(nextThreadCursors);
  }

  private async syncSingleSlackConversation(
    ctx: InboxChannelProviderContext,
    identity: SlackDelegatedIdentity,
    selfIdentity: SlackSelfIdentity,
    conv: SlackConversation,
    effectiveOldestTs: string,
    pendingBackfill: SlackChannelPendingBackfill | null,
    trackedThreadCursors: Readonly<Record<string, string>>,
    filterMode: SlackMessageFilterMode,
    userState: SlackUserLookupState,
  ): Promise<SlackConversationSyncOutcome> {
    const history = await FetchSlackChannelHistory(
      identity.AccessToken, conv.ChannelID, effectiveOldestTs, pendingBackfill, ctx.AbortSignal,
    );

    const byTs = new Map<string, SlackMessage>();
    const historyThreadRoots: SlackMessage[] = [];
    let historyHighestTs: string | null = pendingBackfill?.LatestBound ?? null;

    for (const msg of history.Messages) {
      historyHighestTs = MaxSlackTs(historyHighestTs, msg.Ts);
      if (msg.Subtype && SLACK_IGNORED_MESSAGE_SUBTYPES.has(msg.Subtype)) continue;
      byTs.set(msg.Ts, msg);
      if (msg.ReplyCount > 0) historyThreadRoots.push(msg);
    }

    const nextThreadCursors = await this.expandSlackThreadsForConversation(
      identity.AccessToken, conv.ChannelID, byTs, historyThreadRoots, trackedThreadCursors, ctx.AbortSignal,
    );
    const nextPendingBackfill: SlackChannelPendingBackfill | null =
      history.NextCursor && !history.Aborted
        ? {
            Oldest: pendingBackfill?.Oldest ?? effectiveOldestTs,
            LatestBound: pendingBackfill?.LatestBound ?? history.Page1NewestTs ?? effectiveOldestTs,
            NextCursor: history.NextCursor,
          }
        : pendingBackfill && history.Aborted
          ? pendingBackfill
          : null;

    const keptMessages = this.filterChannelMessagesByMode(conv, [...byTs.values()], filterMode, selfIdentity.UserID);
    if (keptMessages.length === 0) {
      return {
        Items: [],
        NextChannelTs: history.Aborted ? null : historyHighestTs,
        PendingBackfill: nextPendingBackfill,
        NextThreadCursors: nextThreadCursors,
      };
    }

    const dmPartnerProfile =
      conv.IsIm && conv.UserID
        ? await ResolveSlackUserProfile(identity.AccessToken, conv.UserID, userState, ctx.AbortSignal)
        : null;
    const subject = FormatSlackConversationSubject(conv, dmPartnerProfile?.DisplayName ?? null);
    const items: NormalizedSyncItem[] = [];
    for (const msg of keptMessages) {
      const item = await this.mapSlackMessageToNormalizedItem(ctx, identity, selfIdentity, conv, subject, dmPartnerProfile, msg, userState);
      items.push(item);
    }
    return {
      Items: items,
      NextChannelTs: history.Aborted ? null : historyHighestTs,
      PendingBackfill: nextPendingBackfill,
      NextThreadCursors: nextThreadCursors,
    };
  }

  private buildSlackMessageRecipients(
    ctx: InboxChannelProviderContext,
    identity: SlackDelegatedIdentity,
    conv: SlackConversation,
    dmPartnerProfile: SlackUserProfile | null,
    isOutbound: boolean,
  ): InboxRecipient[] {
    const rawRecipients: InboxRecipient[] = [];
    if (conv.IsIm && dmPartnerProfile && !isOutbound) {
      const selfAddr = identity.ExternalEmail || ctx.Account.AddressOrHandle || ctx.Principal.ContextUser.Email || '';
      if (selfAddr) rawRecipients.push({ Address: selfAddr, Name: ctx.Principal.ContextUser.Name, Role: 'To', IsExternal: false });
    } else if (conv.IsIm && dmPartnerProfile && isOutbound && dmPartnerProfile.Email) {
      rawRecipients.push({ Address: dmPartnerProfile.Email, Name: dmPartnerProfile.DisplayName, Role: 'To', IsExternal: false });
    }
    return ClassifyRecipientsServerSide(rawRecipients, ctx.InternalDomains ?? []);
  }

  private async mapSlackMessageToNormalizedItem(
    ctx: InboxChannelProviderContext,
    identity: SlackDelegatedIdentity,
    selfIdentity: SlackSelfIdentity,
    conv: SlackConversation,
    subject: string,
    dmPartnerProfile: SlackUserProfile | null,
    msg: SlackMessage,
    userState: SlackUserLookupState,
  ): Promise<NormalizedSyncItem> {
    const isThreaded = Boolean(msg.ThreadTs && (msg.ThreadTs !== msg.Ts || msg.ReplyCount > 0));
    const effectiveThreadTs = isThreaded ? (msg.ThreadTs ?? msg.Ts) : null;
    const providerThreadId = effectiveThreadTs ? `slack-${conv.ChannelID}::${effectiveThreadTs}` : `slack-${conv.ChannelID}`;

    const isOutbound = Boolean(selfIdentity.UserID && msg.UserID && msg.UserID === selfIdentity.UserID);
    const senderProfile = msg.UserID
      ? await ResolveSlackUserProfile(identity.AccessToken, msg.UserID, userState, ctx.AbortSignal)
      : null;
    const senderName = senderProfile?.DisplayName || msg.Username || msg.UserID || msg.BotID || 'Slack';
    const senderAddress =
      senderProfile?.Email ||
      (isOutbound ? (identity.ExternalEmail || ctx.Account.AddressOrHandle || ctx.Principal.ContextUser.Email || null) : null);

    const isExternalDm =
      conv.IsIm &&
      (dmPartnerProfile?.IsStranger === true ||
        Boolean(selfIdentity.TeamID && dmPartnerProfile?.TeamID && dmPartnerProfile.TeamID !== selfIdentity.TeamID));
    const isExternalSlackMessage =
      conv.IsExtShared ||
      isExternalDm ||
      senderProfile?.IsStranger === true ||
      Boolean(selfIdentity.TeamID && senderProfile?.TeamID && senderProfile.TeamID !== selfIdentity.TeamID);

    const tsMs = SlackTsToEpochMs(msg.Ts);
    const eventDate = new Date(tsMs);
    const hasChannelCursorRead = Boolean(!isThreaded && conv.LastReadTs);
    const isRead = isOutbound ? true : hasChannelCursorRead ? CompareSlackTs(msg.Ts, conv.LastReadTs!) <= 0 : false;
    const attachments = MapSlackFilesToAttachments(msg.Files);
    const reactions = ParseSlackReactionEntries(msg.Reactions, selfIdentity.UserID, userState.DisplayNames);
    const shouldSanitizeExternalInbound = isExternalSlackMessage && !isOutbound;
    const externalSanitizer = shouldSanitizeExternalInbound
      ? SanitizeInboundInboxMessageTier0({ Subject: subject, BodyPlainText: msg.Text, BodyHTML: null })
      : null;

    return {
      ProviderThreadID: providerThreadId,
      ProviderMessageID: `slack-${conv.ChannelID}-${msg.Ts}`,
      SourceChannelKind: 'Slack',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: senderName,
      SenderAddress: senderAddress,
      Recipients: this.buildSlackMessageRecipients(ctx, identity, conv, dmPartnerProfile, isOutbound),
      Subject: subject,
      BodyPlainText: msg.Text,
      BodyHTML: null,
      ...(attachments.length > 0 ? { Attachments: attachments } : {}),
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: isRead,
      HasExplicitReadState: isOutbound || hasChannelCursorRead,
      IsArchived: false,
      OutboundVerified: isOutbound,
      // Only raise external-audience monotonically so later internal/outbound replies never downgrade an external thread (M-A).
      ...(isExternalSlackMessage ? { AuthoritativeIsExternal: true } : {}),
      // Write TrustState/SanitizerStatus atomically at insert time (zero post-insert Trusted window, M-B).
      ...(externalSanitizer
        ? {
            TrustState: externalSanitizer.SanitizerStatus === 'Held' ? 'Quarantined' : 'Untrusted',
            SanitizerStatus: externalSanitizer.SanitizerStatus,
            SanitizerSummaryJSON: JSON.stringify(externalSanitizer.Summary),
          }
        : {}),
      ExtraMetadata: {
        source: 'Slack',
        slackChannelId: conv.ChannelID,
        channelId: conv.ChannelID,
        channelName: conv.Name ?? conv.ChannelID,
        conversationKind: conv.IsIm ? 'im' : conv.IsMpim ? 'mpim' : conv.IsPrivate ? 'private_channel' : 'public_channel',
        slackMessageTs: msg.Ts,
        ts: msg.Ts,
        threadTs: effectiveThreadTs,
        reactions,
        ...(externalSanitizer
          ? { isExternalSlackConnect: true, sanitizerStatus: externalSanitizer.SanitizerStatus }
          : {}),
      },
      CursorTimestampMs: tsMs,
    };
  }

  private async resolveSlackDelegatedIdentity(ctx: InboxChannelProviderContext): Promise<SlackDelegatedIdentity> {
    if (!ctx.Account.UserConnectedAccountID) {
      throw new InboxChannelError(
        `Slack account '${ctx.Account.DisplayLabel}' is missing a linked UserConnectedAccountID.`,
        'Reauth Required',
        'Definite',
      );
    }
    const resolver = new DefaultUserDelegatedOAuthTokenResolver();
    const resolved = await resolver.ResolveTokenForCommunicationProvider(
      'Slack',
      ctx.Principal.ContextUser,
      ctx.Provider,
      { ConnectedAccountID: ctx.Account.UserConnectedAccountID },
    );
    if (!resolved || !UUIDsEqual(resolved.ConnectedAccountID, ctx.Account.UserConnectedAccountID)) {
      throw new InboxChannelError(
        `Delegated Slack OAuth token is unavailable for '${ctx.Account.DisplayLabel}'.`,
        'Reauth Required',
        'Definite',
      );
    }
    const accessToken = resolved.AccessToken?.trim();
    if (!accessToken) {
      throw new InboxChannelError('Delegated Slack access token is empty.', 'Reauth Required', 'Definite');
    }
    return { AccessToken: accessToken, ExternalEmail: resolved.ExternalEmail?.trim() || null };
  }

  private async resolveSlackAccessToken(ctx: InboxChannelProviderContext): Promise<string> {
    const identity = await this.resolveSlackDelegatedIdentity(ctx);
    return identity.AccessToken;
  }

  private async toggleSlackReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
    action: 'add' | 'remove',
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Slack';
    const caps = this.GetReactionCapabilities(channelType);
    const validation = ValidateReactionAgainstCapabilities(caps, input.Emoji || input.ReactionType || '', action);
    if (validation.Valid === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: validation.ErrorMessage };
    }
    const { Channel, Timestamp } = ParseSlackReactionTarget(input);
    if (!Channel || !Timestamp) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: 'Slack message is missing channel or message timestamp metadata.' };
    }
    const shortcode = EmojiToSlackShortcode(validation.CanonicalEmoji);
    if (!shortcode) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: `Unable to map reaction '${validation.CanonicalEmoji}' to a Slack emoji shortcode.` };
    }
    let accessToken: string;
    try {
      accessToken = await this.resolveSlackAccessToken(ctx);
    } catch (err) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: err instanceof Error ? err.message : String(err) };
    }
    const endpoint = action === 'remove' ? 'reactions.remove' : 'reactions.add';
    try {
      const res = await fetch(`${SLACK_WEB_API_BASE_URL}/${endpoint}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ channel: Channel, timestamp: Timestamp, name: shortcode }),
      });
      const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && payload.ok) return { Success: true, PropagatedToSource: true };
      if ((action === 'add' && payload.error === 'already_reacted') || (action === 'remove' && payload.error === 'no_reaction')) {
        return { Success: true, PropagatedToSource: true };
      }
      return { Success: false, PropagatedToSource: false, ErrorMessage: `Slack ${endpoint} failed: ${payload.error || `HTTP ${res.status}`}` };
    } catch (err) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: `Slack ${endpoint} request failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
}
