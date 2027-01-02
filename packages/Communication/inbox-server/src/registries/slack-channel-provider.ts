import { LogError, RunView, WellKnownUserSource } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import { CompareSlackTs } from '@memberjunction/communication-engine';
import {
  EmojiToSlackShortcode,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
  ValidateSafeHttpsUrl,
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
  type InboxDiscoverableChannelsProviderResult,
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
  ExtractSlackMissingScope,
  FetchSlackChannelHistory,
  FetchSlackDiscoverableChannels,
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
  ResolveSlackMessagePlainText,
  SerializeSlackCursorJson,
  ShouldSyncSlackChannel,
  SLACK_MAX_TRACKED_THREADS_POLLED_PER_SWEEP,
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
  NextThreadPollOffset: number;
}

function isSlackAuthError(errorCode: string | undefined): boolean {
  return (
    errorCode === 'invalid_auth' ||
    errorCode === 'token_revoked' ||
    errorCode === 'account_inactive' ||
    errorCode === 'not_authed' ||
    errorCode === 'token_expired'
  );
}

/** Input for evaluating Slack message read state with `LastReadTs` and pre-sync=read fallback. */
export interface SlackMessageReadStateInput {
  IsOutbound: boolean;
  IsThreaded: boolean;
  MessageTs: string;
  LastReadTs: string | null;
  IsInitialChannelSync: boolean;
  IsHistoricalBackfill: boolean;
  ChannelBaselineTs: string | null;
  LatestSelfTsInThread: string | null;
}

/**
 * Evaluate read state for a Slack message:
 * 1. Outbound messages are always read.
 * 2. When the channel exposes a non-zero `LastReadTs` cursor and the message is a top-level
 *    message, compare `MessageTs <= LastReadTs` (`HasExplicitReadState: true`).
 * 3. Messages at or before a later self-authored message in the same thread are read.
 * 4. When `LastReadTs` is null/empty/zero (e.g., freshly-joined or backfilled channel) or on
 *    threaded replies without a per-thread read cursor, historical pre-baseline messages default
 *    to read so subscribing/backfilling does not flood unread.
 */
export function ResolveSlackMessageReadState(
  input: SlackMessageReadStateInput,
): { IsRead: boolean; HasExplicitReadState: boolean } {
  if (input.IsOutbound) {
    return { IsRead: true, HasExplicitReadState: true };
  }
  const cleanLastRead = (input.LastReadTs ?? '').trim();
  const hasUsableLastRead = Boolean(cleanLastRead && Number.parseFloat(cleanLastRead) > 0);
  if (hasUsableLastRead && !input.IsThreaded) {
    return {
      IsRead: CompareSlackTs(input.MessageTs, cleanLastRead) <= 0,
      HasExplicitReadState: true,
    };
  }
  if (input.LatestSelfTsInThread && CompareSlackTs(input.MessageTs, input.LatestSelfTsInThread) <= 0) {
    return { IsRead: true, HasExplicitReadState: true };
  }
  if (hasUsableLastRead && input.IsThreaded && CompareSlackTs(input.MessageTs, cleanLastRead) <= 0) {
    return { IsRead: true, HasExplicitReadState: false };
  }
  if (input.ChannelBaselineTs && input.MessageTs) {
    return {
      IsRead: CompareSlackTs(input.MessageTs, input.ChannelBaselineTs) <= 0,
      HasExplicitReadState: false,
    };
  }
  if (input.IsInitialChannelSync || input.IsHistoricalBackfill) {
    return { IsRead: true, HasExplicitReadState: false };
  }
  return { IsRead: false, HasExplicitReadState: false };
}

/**
 * First-party Slack channel provider supporting:
 * - Unified channel discovery (`conversations.list`) via {@link ListDiscoverableChannels}
 *   and shared `ChannelSubscriptionConfig` (`all_except_suppressed` / `selected_only` / `none` + `FilterMode`)
 * - Live incremental inbound sync (`conversations.list`, `conversations.history`, `conversations.replies`
 *   with resumable backfills, `thread_broadcast` parent attachment, rotated active-thread reply polling,
 *   and Tier-0 sanitization for external Slack Connect / guest messages)
 * - Outbound posting/replies (`chat.postMessage`)
 * - Full unrestricted emoji reactions (`AllowedEmojis: null`) via `reactions.add` / `reactions.remove`
 */
const SLACK_QUICK_REACTIONS: ReadonlyArray<string> = Object.freeze([
  '👍',
  '❤️',
  '😂',
  '🎉',
  '👀',
  '🙏',
]);

@RegisterClass(BaseInboxChannelProvider, 'Slack')
export class SlackInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'Slack';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    ReactionPalette: [...SLACK_QUICK_REACTIONS],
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
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      QuickReactions: [...SLACK_QUICK_REACTIONS],
      SupportsRemove: true,
    },
    SupportsSourceTags: false,
    SupportsSourceCorrelationMetadata: false,
    SupportsSnoozeFolderMirror: false,
    SupportsArchive: false,
    SupportsDelete: false,
    SupportsTrash: false,
    SupportsRestoreFromTrash: false,
    SupportsEmptyTrash: false,
  };

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Slack') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: [...SLACK_QUICK_REACTIONS],
        SupportsRemove: true,
      };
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

  /**
   * Discover Slack channels the user belongs to via `conversations.list` (public + private,
   * gracefully falling back to public-only when `groups:read` has not been granted).
   */
  public override async ListDiscoverableChannels(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxDiscoverableChannelsProviderResult> {
    const token = await this.resolveSlackAccessToken(ctx);
    const auth = await FetchSlackSelfIdentity(token, ctx.AbortSignal);
    const listRes = await FetchSlackDiscoverableChannels(token, auth.TeamID, auth.TeamName, ctx.AbortSignal);
    return {
      Channels: listRes.Channels,
      ...(listRes.MissingScopes.length > 0 ? { MissingScopes: listRes.MissingScopes } : {}),
      ...(listRes.WarningMessage ? { WarningMessage: listRes.WarningMessage } : {}),
    };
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
    const parsedExistingCursor = ParseSlackSyncCursor(ctx.Account.SyncCursorJSON);
    const preservedBaselines: Record<string, string> = { ...(parsedExistingCursor.ChannelBaselines ?? {}) };
    const fallbackPriorTs =
      parsedExistingCursor.SyncedAt && Number.isFinite(Date.parse(parsedExistingCursor.SyncedAt))
        ? EpochMsToSlackTs(Date.parse(parsedExistingCursor.SyncedAt))
        : null;
    for (const [chId, ts] of Object.entries(parsedExistingCursor.ChannelCursors)) {
      if (!preservedBaselines[chId]) {
        preservedBaselines[chId] = fallbackPriorTs ?? ts;
      }
    }
    const storedCursor: SlackSyncCursorState = forceFullSync
      ? {
          ChannelCursors: {},
          ChannelBaselines: preservedBaselines,
          PendingBackfills: {},
          ThreadCursors: {},
        }
      : {
          ...parsedExistingCursor,
          ChannelBaselines: preservedBaselines,
        };

    let conversations: SlackConversation[];
    try {
      conversations = await ListSlackConversations(
        identity.AccessToken,
        policy.ConversationTypes,
        ctx.AbortSignal,
      );
    } catch (err) {
      if (ExtractSlackErrorCode(err) === 'missing_scope') {
        const needed = ExtractSlackMissingScope(err) ?? 'channels:read';
        const msg = `Slack channel sync requires the ${needed} scope. Reconnect your Slack account in My Connected Accounts.`;
        return {
          SyncedThreads: 0,
          SyncedMessages: 0,
          NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
          NewMessageIDs: [],
          ErrorMessage: msg,
          ErrorHealthStatus: 'Reauth Required',
          MissingScopes: [needed],
          ScopeStatusMessage: msg,
        };
      }
      throw err;
    }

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
        : isSlackAuthError(payload.error)
          ? 'Reauth Required'
          : 'Disconnected';
      throw new InboxChannelError(
        `Slack chat.postMessage failed: ${payload.error || `HTTP ${res.status}`}`,
        health,
        'Definite',
        retryAfterSeconds,
      );
    }
    const effectiveThreadId = input.ThreadProviderID?.trim() || `slack-${channelId}::${threadTs ?? payload.ts}`;
    return {
      ProviderMessageID: `slack-${channelId}-${payload.ts}`,
      ProviderThreadID: effectiveThreadId,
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
    const syncStartedAtTs = EpochMsToSlackTs(Date.now());
    const userState: SlackUserLookupState = { ProfileCache: new Map(), DisplayNames: new Map(), SkipLookups: false };
    const candidateState: SlackSyncCursorState = {
      ChannelCursors: { ...storedCursor.ChannelCursors },
      ChannelBaselines: { ...(storedCursor.ChannelBaselines ?? {}) },
      PendingBackfills: { ...storedCursor.PendingBackfills },
      ThreadCursors: { ...storedCursor.ThreadCursors },
      ThreadPollOffsets: { ...(storedCursor.ThreadPollOffsets ?? {}) },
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
      const priorPollOffset = !forceFullSync ? (storedCursor.ThreadPollOffsets?.[conv.ChannelID] ?? 0) : 0;
      const priorBaselineTs = candidateState.ChannelBaselines?.[conv.ChannelID] ?? null;
      const isInitialChannelSync = !storedChannelTs && !pendingBackfill && !priorBaselineTs;
      const effectiveBaselineTs = priorBaselineTs ?? syncStartedAtTs;

      try {
        const outcome = await this.syncSingleSlackConversation(
          ctx,
          identity,
          selfIdentity,
          conv,
          effectiveOldestTs,
          pendingBackfill,
          trackedThreads,
          priorPollOffset,
          filterMode,
          userState,
          {
            IsInitialChannelSync: isInitialChannelSync,
            IsHistoricalBackfill: forceFullSync || Boolean(pendingBackfill),
            ChannelBaselineTs: effectiveBaselineTs,
          },
        );
        succeededChannels++;
        if (candidateState.ChannelBaselines && !candidateState.ChannelBaselines[conv.ChannelID]) {
          candidateState.ChannelBaselines[conv.ChannelID] = effectiveBaselineTs;
        }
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
      if (state.ThreadPollOffsets) {
        if (outcome.NextThreadPollOffset > 0) {
          state.ThreadPollOffsets[channelId] = outcome.NextThreadPollOffset;
        } else {
          delete state.ThreadPollOffsets[channelId];
        }
      }
    } else {
      delete state.ThreadCursors[channelId];
      if (state.ThreadPollOffsets) delete state.ThreadPollOffsets[channelId];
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
      ...(allFailedMissingScope ? { MissingScopes: ['channels:history'] } : {}),
      ...(effectiveRetryAfter !== undefined ? { RetryAfterSeconds: effectiveRetryAfter } : {}),
    };
  }

  private async filterChannelMessagesByMode(
    ctx: InboxChannelProviderContext,
    conv: SlackConversation,
    messages: ReadonlyArray<SlackMessage>,
    filterMode: SlackMessageFilterMode,
    selfSlackUserId: string | null,
  ): Promise<SlackMessage[]> {
    if (filterMode === 'all_messages' || conv.IsIm || conv.IsMpim) return [...messages];
    if (!selfSlackUserId) return [];

    const matchingThreadKeys = new Set<string>();
    const unmatchedThreadKeys = new Set<string>();
    for (const msg of messages) {
      const key = msg.ThreadTs || msg.Ts;
      const isMatch =
        msg.UserID === selfSlackUserId ||
        TextMentionsSlackUser(msg.Text, selfSlackUserId) ||
        msg.ReplyUsers.includes(selfSlackUserId);
      if (isMatch) {
        matchingThreadKeys.add(key);
        unmatchedThreadKeys.delete(key);
      } else if (!matchingThreadKeys.has(key)) {
        unmatchedThreadKeys.add(key);
      }
    }

    // Also include replies belonging to threads that already exist in the user's Inbox.
    if (unmatchedThreadKeys.size > 0) {
      const existingKeys = await this.findExistingSyncedThreadKeys(ctx, conv.ChannelID, unmatchedThreadKeys);
      for (const k of existingKeys) matchingThreadKeys.add(k);
    }

    return messages.filter((msg) => matchingThreadKeys.has(msg.ThreadTs || msg.Ts));
  }

  private async findExistingSyncedThreadKeys(
    ctx: InboxChannelProviderContext,
    channelId: string,
    candidateThreadKeys: ReadonlySet<string>,
  ): Promise<Set<string>> {
    const matched = new Set<string>();
    const providerIdsByKey = new Map<string, string>();
    for (const key of candidateThreadKeys) {
      providerIdsByKey.set(`slack-${channelId}::${key}`, key);
    }
    if (providerIdsByKey.size === 0) return matched;
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
      const lookupUser = isOrgShared
        ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
        : ctx.Principal.ContextUser;
      const idList = [...providerIdsByKey.keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
      const existing = await rv.RunView<{ ProviderThreadID: string }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ProviderThreadID'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID IN (${idList})`,
          MaxRows: providerIdsByKey.size,
          ResultType: 'simple',
        },
        lookupUser,
      );
      if (existing.Success) {
        for (const row of existing.Results) {
          const key = providerIdsByKey.get(row.ProviderThreadID);
          if (key) matched.add(key);
        }
      }
    } catch {
      // Non-fatal fallback: keep direct mention/participation matches only.
    }
    return matched;
  }

  private async expandSlackThreadsForConversation(
    accessToken: string,
    channelId: string,
    byTs: Map<string, SlackMessage>,
    historyThreadRoots: ReadonlyArray<SlackMessage>,
    trackedThreadCursors: Readonly<Record<string, string>>,
    priorPollOffset: number,
    abortSignal?: AbortSignal,
  ): Promise<{ NextThreadCursors: Record<string, string>; NextPollOffset: number }> {
    const nextThreadCursors: Record<string, string> = { ...trackedThreadCursors };
    const threadsToPoll = new Map<string, string | null>();
    for (const root of historyThreadRoots) {
      const threadTs = root.ThreadTs || root.Ts;
      threadsToPoll.set(threadTs, trackedThreadCursors[threadTs] ?? null);
    }

    // Rotate through previously tracked active roots not seen in conversations.history so
    // channels with >10 active threads poll every tracked root fairly across sweeps (Opus N2).
    const remainingTracked = Object.entries(trackedThreadCursors)
      .filter(([trackedTs]) => !threadsToPoll.has(trackedTs))
      .sort((a, b) => CompareSlackTs(a[0], b[0]));

    let nextPollOffset = 0;
    if (remainingTracked.length > 0) {
      const startIdx = priorPollOffset % remainingTracked.length;
      const pollCount = Math.min(SLACK_MAX_TRACKED_THREADS_POLLED_PER_SWEEP, remainingTracked.length);
      for (let i = 0; i < pollCount; i++) {
        const [trackedTs, lastReplyTs] = remainingTracked[(startIdx + i) % remainingTracked.length]!;
        threadsToPoll.set(trackedTs, lastReplyTs);
      }
      if (remainingTracked.length > SLACK_MAX_TRACKED_THREADS_POLLED_PER_SWEEP) {
        nextPollOffset = (startIdx + pollCount) % remainingTracked.length;
      }
    }

    for (const [threadTs, replyOldest] of threadsToPoll.entries()) {
      if (abortSignal?.aborted) break;
      const replies = await FetchSlackThreadReplies(accessToken, channelId, threadTs, replyOldest, abortSignal);
      let newestInThread: string | null = replyOldest;
      for (const reply of replies.Messages) {
        if (reply.Subtype && SLACK_IGNORED_MESSAGE_SUBTYPES.has(reply.Subtype)) continue;
        if (replyOldest && reply.Ts === threadTs && CompareSlackTs(reply.Ts, replyOldest) <= 0 && !byTs.has(reply.Ts)) continue;
        const existing = byTs.get(reply.Ts);
        const mergedReplyCount = Math.max(
          existing?.ReplyCount ?? 0,
          reply.ReplyCount,
          reply.Ts === threadTs && replies.Messages.length > 1 ? replies.Messages.length - 1 : 0,
        );
        byTs.set(
          reply.Ts,
          existing
            ? { ...existing, ...reply, ThreadTs: reply.ThreadTs || threadTs, ReplyCount: mergedReplyCount }
            : { ...reply, ThreadTs: reply.ThreadTs || threadTs, ReplyCount: mergedReplyCount },
        );
        newestInThread = MaxSlackTs(newestInThread, reply.Ts);
      }
      // conversations.replies returns oldest-first, so advancing to newestInThread even on page cap safely resumes next sweep (M-2).
      if (newestInThread) nextThreadCursors[threadTs] = newestInThread;
      else if (!nextThreadCursors[threadTs]) nextThreadCursors[threadTs] = threadTs;
    }
    return { NextThreadCursors: PruneSlackThreadCursors(nextThreadCursors), NextPollOffset: nextPollOffset };
  }

  private async syncSingleSlackConversation(
    ctx: InboxChannelProviderContext,
    identity: SlackDelegatedIdentity,
    selfIdentity: SlackSelfIdentity,
    conv: SlackConversation,
    effectiveOldestTs: string,
    pendingBackfill: SlackChannelPendingBackfill | null,
    trackedThreadCursors: Readonly<Record<string, string>>,
    priorPollOffset: number,
    filterMode: SlackMessageFilterMode,
    userState: SlackUserLookupState,
    readStateCtx: {
      IsInitialChannelSync: boolean;
      IsHistoricalBackfill: boolean;
      ChannelBaselineTs: string | null;
    },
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
      const isBroadcastReply = Boolean(msg.ThreadTs && msg.ThreadTs !== msg.Ts);
      if (msg.ReplyCount > 0 || isBroadcastReply) {
        historyThreadRoots.push(msg);
      }
    }

    const { NextThreadCursors: nextThreadCursors, NextPollOffset: nextPollOffset } =
      await this.expandSlackThreadsForConversation(
        identity.AccessToken,
        conv.ChannelID,
        byTs,
        historyThreadRoots,
        trackedThreadCursors,
        priorPollOffset,
        ctx.AbortSignal,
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

    const keptMessages = await this.filterChannelMessagesByMode(
      ctx,
      conv,
      [...byTs.values()],
      filterMode,
      selfIdentity.UserID,
    );
    if (keptMessages.length === 0) {
      return {
        Items: [],
        NextChannelTs: history.Aborted ? null : historyHighestTs,
        PendingBackfill: nextPendingBackfill,
        NextThreadCursors: nextThreadCursors,
        NextThreadPollOffset: nextPollOffset,
      };
    }

    const dmPartnerProfile =
      conv.IsIm && conv.UserID
        ? await ResolveSlackUserProfile(identity.AccessToken, conv.UserID, userState, ctx.AbortSignal)
        : null;
    const latestSelfTsByThreadKey = new Map<string, string>();
    if (selfIdentity.UserID) {
      for (const m of keptMessages) {
        if (m.UserID !== selfIdentity.UserID) continue;
        const threaded = Boolean(m.ThreadTs && (m.ThreadTs !== m.Ts || m.ReplyCount > 0));
        const key = threaded ? (m.ThreadTs ?? m.Ts) : conv.ChannelID;
        const prev = latestSelfTsByThreadKey.get(key);
        const nextMax = MaxSlackTs(prev, m.Ts);
        if (nextMax) latestSelfTsByThreadKey.set(key, nextMax);
      }
    }
    const subject = FormatSlackConversationSubject(conv, dmPartnerProfile?.DisplayName ?? null);
    const items: NormalizedSyncItem[] = [];
    for (const msg of keptMessages) {
      const threaded = Boolean(msg.ThreadTs && (msg.ThreadTs !== msg.Ts || msg.ReplyCount > 0));
      const threadKey = threaded ? (msg.ThreadTs ?? msg.Ts) : conv.ChannelID;
      const item = await this.mapSlackMessageToNormalizedItem(
        ctx,
        identity,
        selfIdentity,
        conv,
        subject,
        dmPartnerProfile,
        msg,
        userState,
        {
          ...readStateCtx,
          LatestSelfTsInThread: latestSelfTsByThreadKey.get(threadKey) ?? null,
        },
      );
      items.push(item);
    }
    return {
      Items: items,
      NextChannelTs: history.Aborted ? null : historyHighestTs,
      PendingBackfill: nextPendingBackfill,
      NextThreadCursors: nextThreadCursors,
      NextThreadPollOffset: nextPollOffset,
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
    readStateCtx: {
      IsInitialChannelSync: boolean;
      IsHistoricalBackfill: boolean;
      ChannelBaselineTs: string | null;
      LatestSelfTsInThread: string | null;
    },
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
        dmPartnerProfile?.IsRestricted === true ||
        Boolean(selfIdentity.TeamID && dmPartnerProfile?.TeamID && dmPartnerProfile.TeamID !== selfIdentity.TeamID));
    const isExternalSlackMessage =
      conv.IsExtShared ||
      conv.IsShared ||
      isExternalDm ||
      senderProfile?.IsStranger === true ||
      senderProfile?.IsRestricted === true ||
      Boolean(selfIdentity.TeamID && senderProfile?.TeamID && senderProfile.TeamID !== selfIdentity.TeamID);

    const plainText = ResolveSlackMessagePlainText(msg);
    const tsMs = SlackTsToEpochMs(msg.Ts);
    const eventDate = new Date(tsMs);
    const readState = ResolveSlackMessageReadState({
      IsOutbound: isOutbound,
      IsThreaded: isThreaded,
      MessageTs: msg.Ts,
      LastReadTs: conv.LastReadTs,
      IsInitialChannelSync: readStateCtx.IsInitialChannelSync,
      IsHistoricalBackfill: readStateCtx.IsHistoricalBackfill,
      ChannelBaselineTs: readStateCtx.ChannelBaselineTs,
      LatestSelfTsInThread: readStateCtx.LatestSelfTsInThread,
    });
    const attachments = MapSlackFilesToAttachments(msg.Files);
    const reactions = ParseSlackReactionEntries(msg.Reactions, selfIdentity.UserID, userState.DisplayNames);
    const shouldSanitizeExternalInbound = isExternalSlackMessage && !isOutbound;
    const externalSanitizer = shouldSanitizeExternalInbound
      ? SanitizeInboundInboxMessageTier0({ Subject: subject, BodyPlainText: plainText, BodyHTML: null })
      : null;

    const isChannelConv = !conv.IsIm && !conv.IsMpim;
    const normalizedChannelName = (conv.Name ?? conv.ChannelID).replace(/^#/, '').trim();
    const slackWebDeepLink =
      selfIdentity.TeamID && conv.ChannelID
        ? ValidateSafeHttpsUrl(
            `https://app.slack.com/client/${encodeURIComponent(selfIdentity.TeamID)}/${encodeURIComponent(conv.ChannelID)}`,
          )
        : null;
    const slackChannelDeepLink = isChannelConv ? slackWebDeepLink : null;

    return {
      ProviderThreadID: providerThreadId,
      ProviderMessageID: `slack-${conv.ChannelID}-${msg.Ts}`,
      SourceChannelKind: 'Slack',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: senderName,
      SenderAddress: senderAddress,
      Recipients: this.buildSlackMessageRecipients(ctx, identity, conv, dmPartnerProfile, isOutbound),
      Subject: subject,
      BodyPlainText: plainText,
      BodyHTML: null,
      ...(attachments.length > 0 ? { Attachments: attachments } : {}),
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: readState.IsRead,
      HasExplicitReadState: readState.HasExplicitReadState,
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
        conversationModel: isChannelConv ? 'channel-threaded' : 'chat-stream',
        ...(isChannelConv
          ? {
              containerName: selfIdentity.TeamName ?? null,
              subContainerName: normalizedChannelName || null,
              ...(slackChannelDeepLink ? { containerDeepLinkUrl: slackChannelDeepLink } : {}),
            }
          : {
              isDirectMessage: true,
            }),
        ...(slackWebDeepLink ? { webUrl: slackWebDeepLink } : {}),
        ...(selfIdentity.TeamID ? { slackTeamId: selfIdentity.TeamID } : {}),
        ...(selfIdentity.TeamName ? { slackTeamName: selfIdentity.TeamName } : {}),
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
