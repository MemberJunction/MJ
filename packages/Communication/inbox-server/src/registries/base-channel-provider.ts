import { randomUUID } from 'node:crypto';
import {
  ExtractVerifiedNotificationDedupFromHeaders,
  type InboxMessageNotificationDedupMetadata,
} from '../feed/notification-email-dedup.js';
import {
  BuildEligibleCollaborationConversationSqlFilter,
  ChunkValues,
  EvaluateCollaborationConversationScope,
  FilterAccessibleCollaborationConversationIds,
  HasReadableConversationScopeFields,
  INBOX_SQL_IN_CHUNK_SIZE,
  IsSystemOwnedUserId,
  IsUnreconciledLocalThreadId,
  NormalizeCollaborationConversationTarget,
  ResolveKnownSystemUserIds,
  VerifyCollaborationConversationScope,
  VerifyCollaborationConversationScopeBatch,
} from './collaboration-scope-guard.js';
import {
  BuildSnoozeMirrorCacheKey,
  GetSnoozeMirrorProviderScope,
  GetSnoozeMirrorState,
  INBOX_SNOOZE_MIRROR_FOLDER_NAME,
  MirrorGraphMessagesToSnoozeFolder,
  RestoreGraphMirroredSnoozedMessages,
  SNOOZE_MIRROR_HTTP_TIMEOUT_MS,
  type InboxSnoozeMirrorOutcome,
  type InboxSnoozeMirrorTarget,
} from './snooze-mirror-helpers.js';
import {
  EscapeSQLString,
  GetGlobalObjectStore,
  IsValidUUID,
  MJGlobal,
  RegisterClass,
  RequiresSubclass,
  UUIDMap,
  UUIDSet,
  UUIDsEqual,
} from '@memberjunction/global';
import {
  LogError,
  RunInEntityTransaction,
  RunView,
  WellKnownUserSource,
  type IEntityDataProvider,
  type IMetadataProvider,
  type IRunViewProvider,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import {
  BaseCommunicationProvider,
  type GetMessageMessage,
  type OutboundMessageAttachment,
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
import { IsSharedInboxAccountScope } from '@memberjunction/scheduling-engine';
import { SanitizeInboxSyncErrorMessage } from '../engine/inbox-background-sync-policy.js';
import {
  AssertAccountSyncLeaseHeldInTransaction,
  InboxAccountSyncLeaseLostError,
} from '../engine/inbox-account-sync-lease.js';
import {
  ComputeCanonicalParticipantCohort,
  EMAIL_THREAD_BRANCH_SEPARATOR,
  IsEmailThreadBranchId,
  IsExplicitForwardSubject,
  NormalizeEmailMessageIdToken,
  ParseEmailReferencesHeader,
  PartitionEmailSyncBatchBranches,
  PreserveEmailBranchThreadIdOnReceipt,
  StripEmailThreadBranchSuffix,
  type EmailThreadBranchState,
} from './inbox-email-branching.js';
import {
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
  DEFAULT_UNRESTRICTED_QUICK_EMOJIS,
  EscapeInboxHtml,
  HasVisibleHtmlContent,
  InferAttachmentMimeType,
  InferAttachmentSourceLabel,
  SniffSafeRasterImageMime,
  NormalizeOutboundInboxHtml,
  NormalizePlainTextBody,
  NormalizeReactionEmoji,
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  RenderInboxHtmlToSlackMrkdwn,
  RenderInboxMarkdownToSafeHtml,
  RenderInboxMarkdownToSlackMrkdwn,
  SanitizeInboxChannelHtml,
  StripTeamsAttachmentPlaceholders,
  StripTeamsHostedContentImages,
  TEAMS_ALLOWED_EMOJIS,
  TEAMS_QUICK_REACTIONS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
  ValidateSafeHttpsUrl,
  type InboxAttachmentKind,
  type InboxChannelType,
  type InboxDiscoverableChannelModel,
  type InboxMeetingInviteModel,
  type InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import {
  BUILT_IN_CONVERSATION_TYPE_IDS,
  IsInheritingFolderAccess,
  type MJConversationDetailEntity,
  type MJConversationEntity,
  type MJInboxAccountEntity,
  type MJInboxChannelTypeEntity,
  type MJInboxMessageEntity,
  type MJInboxThreadEntity,
  type MJProjectEntity,
  type MJResourcePermissionEntity,
  type MJUserEntity,
  type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
  ComputeAudienceHash,
  ComputeCanonicalDigest,
  NormalizeCanonicalText,
  VerifyAudienceHash,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
import { IsDomainInInternalSet } from '../governance/governance-policy-engine.js';
import {
  IsPlaceholderProviderMessageId,
  LockFreshInboxMessageMetadataJson,
  RunInInboxServerWriteScope,
  RunInOptionalInboxMessageMetadataTx,
  WithInboxMessageMetadataLock,
} from '../entities/inbox-server-scope.js';
import type { InboxPrincipalContext } from './base-agent-extension.js';
import { MAX_ICS_INPUT_BYTES, ParseIcsCalendarInvite } from '../parsers/ics-parser.js';
import {
  IsOutlookEventMessageSource,
  ParseOutlookGraphEventMessage,
} from '../parsers/outlook-meeting-parser.js';
import {
  ExtractGoogleChatManualUnreadOverride,
  IsGoogleChatManualUnreadOverrideActive,
} from './google-chat-helpers.js';
import {
  BuildComposeTargetProviderThreadId,
  BuildLocalJsonSourceCapabilities,
  CollectLocalJsonMultiSourceItems,
  FindMatchingSlackForwardChannel,
  FindMatchingTeamsForwardChat,
  ParseCalendarThreadProviderId,
  ParseSafeLocalJsonSyncPolicy,
  ParseSlackThreadProviderId,
  ParseTeamsThreadProviderId,
  RecipientAddressSetsEqual,
  ResolveLiveCalendarEventAudience,
  ResolveLiveSlackChannelAudience,
  ResolveLiveTeamsChatAudience,
  type LocalJsonVirtualSourceKind,
} from './local-json-multisource-helpers.js';

/** `MJ: Resource Types.ID` for `MJ: Conversations`. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

/** `MJ: Resource Types.ID` for `MJ: Projects` (matches ConversationReadSecurityHook). */
const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';

/** Upper bound on Microsoft Graph `/members` continuation pages to guard against runaway pagination. */
const MAX_GRAPH_MEMBER_PAGES = 200;

/** Explicit positive page size for deterministic paginated `MJ: Resource Permissions` / `MJ: User Roles` / `MJ: Users` lookups. */
const COLLAB_MEMBERSHIP_PAGE_SIZE = 200;

/** Chunk size for SQL `IN (...)` lookups in MJ Collaboration readership resolution. */
const COLLAB_USERS_CHUNK_SIZE = 200;

/** Default page size for incremental mailbox sync calls. */
const SYNC_PAGE_SIZE = 50; // Graph-friendly page size preventing oversized payloads

/** Safety bound on pages walked per single SyncAccount invocation. */
const MAX_SYNC_PAGES = 100; // guards against misbehaving providers returning identical timestamps

/** Fallback MaxLength for InboxThread.Subject and InboxMessage.Subject (NVARCHAR(500)). */
const DEFAULT_SUBJECT_MAX_LENGTH = 500; // Matches InboxThread.Subject / InboxMessage.Subject NVARCHAR(500) schema column

/** Maximum preview length stored in InboxThread.Snippet (within NVARCHAR(1000) schema column). */
const DEFAULT_SNIPPET_PREVIEW_LENGTH = 240; // Concise UI thread snippet preview length, safely within NVARCHAR(1000)

/** Fallback MaxLength for InboxMessage.SenderName (NVARCHAR(255)). */
const DEFAULT_SENDER_NAME_MAX_LENGTH = 255; // Matches InboxMessage.SenderName NVARCHAR(255) schema column

/** Fallback MaxLength for InboxMessage.SenderAddress (NVARCHAR(320)). */
const DEFAULT_SENDER_ADDRESS_MAX_LENGTH = 320; // Matches InboxMessage.SenderAddress NVARCHAR(320) RFC 5321 schema column

/** Mail folders excluded from Graph and shared-mailbox sync so unsent drafts, deleted items, and junk are never ingested. */
const GRAPH_SYNC_EXCLUDED_FOLDERS: ReadonlyArray<string> = ['Drafts', 'Deleted Items', 'Junk Email'];

/** Default Outlook Graph mail folder allowlist when `SyncPolicyJSON.includedFolders` is unset or empty. */
export const DEFAULT_OUTLOOK_INCLUDED_FOLDERS: ReadonlyArray<string> = ['Inbox'];

/** Default maximum number of Microsoft Teams chats fetched per delegated Graph sync. */
const TEAMS_CHATS_PAGE_SIZE = 25; // keeps interactive delegated Graph /me/chats queries fast and bounded

/** Default maximum number of messages fetched per Microsoft Teams chat during sync. */
const TEAMS_CHAT_MESSAGES_PAGE_SIZE = 25; // bounds per-chat Graph message reads while capturing recent conversation history

/** Maximum locally-unread Teams threads ranked outside the top-25 `/me/chats` page reconciled per sync. */
const TEAMS_STALE_UNREAD_RECONCILE_LIMIT = 50; // bounds per-sync Graph chat lookup cost for older unread Teams threads

/** Maximum concurrent Microsoft Graph `/me/chats/{chatId}` calls during stale-unread Teams reconciliation. */
const TEAMS_STALE_UNREAD_RECONCILE_CONCURRENCY = 4; // avoids Graph throttling while keeping stale-unread reconciliation fast

/** Overlap subtracted from incremental cursor when querying Outlook lastModifiedDateTime read-state deltas. */
const OUTLOOK_READ_SYNC_LOOKBACK_MS = 5 * 60 * 1000; // 5-minute overlap to absorb Exchange lastModifiedDateTime indexing lag

/** Maximum lightweight id+isRead rows requested per Outlook incremental read-state delta page. */
const OUTLOOK_READ_SYNC_DELTA_TOP = 100; // keeps Graph id+isRead delta payloads tiny and fast

/** Maximum delta pages followed via `@odata.nextLink` per incremental Outlook read-state pass. */
const OUTLOOK_READ_SYNC_MAX_DELTA_PAGES = 5; // covers up to 500 modified messages per sync while staying bounded

/** Maximum local unread messages checked via Graph $batch per incremental Outlook sync. */
const OUTLOOK_UNREAD_RECONCILE_LIMIT = 50; // bounds per-sync reconciliation of pre-existing unread messages

/** Maximum sub-requests allowed by Microsoft Graph JSON $batch API per HTTP POST. */
const GRAPH_BATCH_CHUNK_SIZE = 20; // Microsoft Graph v1.0 $batch protocol limit of 20 requests per batch

/** Maximum ProviderMessageIDs queried per SQL IN(...) batch during read-state reconciliation. */
const READ_STATE_RECONCILE_IN_CHUNK_SIZE = 50; // keeps SQL IN clauses compact and index-friendly

/** Global object store key holding active in-flight local read-state push tokens keyed by ThreadID. */
const PENDING_LOCAL_READ_PUSH_STORE_KEY = '___MJ_INBOX_PENDING_LOCAL_READ_PUSHES___';

/** Global object store key holding rotating stale-unread Teams reconciliation keyset cursors keyed by AccountID. */
const TEAMS_STALE_UNREAD_CURSOR_STORE_KEY = '___MJ_INBOX_TEAMS_STALE_UNREAD_CURSORS___';

/** Durable unread-override marker persisted on Teams message MetadataJSON to preserve manual or backward Mark-as-Unread. */
export interface TeamsUnreadOverrideMetadata {
  ObservedWatermarkMs: number | null;
  ObservedOutboundId: string | null;
  ObservedOutboundMs: number | null;
  Reason: 'manual' | 'backward';
  MarkedAtIso: string;
}

/** Extract durable Teams unread-override metadata from a message's `MetadataJSON`, or `null` if absent. */
export function ExtractTeamsUnreadOverrideFromMetadata(
  metadataJson: string | null | undefined,
): TeamsUnreadOverrideMetadata | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = (parsed as { teamsUnreadOverride?: unknown }).teamsUnreadOverride;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const obsWm =
      typeof obj['ObservedWatermarkMs'] === 'number' && Number.isFinite(obj['ObservedWatermarkMs'])
        ? obj['ObservedWatermarkMs']
        : null;
    const obsOutMs =
      typeof obj['ObservedOutboundMs'] === 'number' && Number.isFinite(obj['ObservedOutboundMs'])
        ? obj['ObservedOutboundMs']
        : null;
    const obsOutId =
      typeof obj['ObservedOutboundId'] === 'string' && obj['ObservedOutboundId'].trim()
        ? obj['ObservedOutboundId'].trim()
        : null;
    const reason = obj['Reason'] === 'backward' ? 'backward' : 'manual';
    const markedAtIso = typeof obj['MarkedAtIso'] === 'string' ? obj['MarkedAtIso'] : '';
    return {
      ObservedWatermarkMs: obsWm,
      ObservedOutboundId: obsOutId,
      ObservedOutboundMs: obsOutMs,
      Reason: reason,
      MarkedAtIso: markedAtIso,
    };
  } catch {
    return null;
  }
}

/**
 * Return `true` only when a persisted Teams message represents confirmed outbound delivery
 * (never Draft, Queued Undo, Pending Approval, Sending, Cancelled, or Failed).
 */
export function IsConfirmedTeamsOutboundMessage(
  msg: Pick<MJInboxMessageEntity, 'Direction' | 'IsDraft' | 'OutboxState' | 'ProviderMessageID' | 'SentAt'>,
): boolean {
  if (msg.IsDraft || msg.Direction !== 'Outbound') return false;
  const state = msg.OutboxState;
  if (
    state === 'Queued Undo' ||
    state === 'Pending Approval' ||
    state === 'Sending' ||
    state === 'Cancelled' ||
    state === 'Failed'
  ) {
    return false;
  }
  const hasProviderId =
    typeof msg.ProviderMessageID === 'string' && msg.ProviderMessageID.trim().startsWith('teams-');
  return hasProviderId || state === 'Sent' || (state === 'None' && msg.SentAt != null);
}

/** Return `true` while a durable manual/backward Teams unread override still suppresses outbound promotion. */
export function IsTeamsUnreadOverrideActive(
  override: TeamsUnreadOverrideMetadata | null | undefined,
  rawWatermarkMs: number | null,
  latestConfirmedOutbound: { ID: string | null; TimestampMs: number } | null,
): boolean {
  if (!override) return false;
  // Cleared if Graph's authoritative raw viewpoint strictly advanced beyond what was observed.
  if (
    rawWatermarkMs !== null &&
    Number.isFinite(rawWatermarkMs) &&
    (override.ObservedWatermarkMs === null || rawWatermarkMs > override.ObservedWatermarkMs)
  ) {
    return false;
  }
  // Cleared if a genuinely NEWER confirmed outbound message arrived after the override was recorded.
  if (latestConfirmedOutbound && Number.isFinite(latestConfirmedOutbound.TimestampMs)) {
    if (override.ObservedOutboundMs === null) {
      return false;
    }
    if (latestConfirmedOutbound.TimestampMs > override.ObservedOutboundMs) {
      return false;
    }
    if (
      latestConfirmedOutbound.TimestampMs === override.ObservedOutboundMs &&
      latestConfirmedOutbound.ID &&
      override.ObservedOutboundId &&
      !UUIDsEqual(latestConfirmedOutbound.ID, override.ObservedOutboundId)
    ) {
      return false;
    }
  }
  return true;
}

interface TeamsStaleUnreadCursor {
  LastMessageAtIso: string;
  ThreadID: string;
}

function getTeamsStaleUnreadCursorMap(): UUIDMap<TeamsStaleUnreadCursor> {
  const store = GetGlobalObjectStore();
  if (!store[TEAMS_STALE_UNREAD_CURSOR_STORE_KEY]) {
    store[TEAMS_STALE_UNREAD_CURSOR_STORE_KEY] = new UUIDMap<TeamsStaleUnreadCursor>();
  }
  return store[TEAMS_STALE_UNREAD_CURSOR_STORE_KEY] as UUIDMap<TeamsStaleUnreadCursor>;
}

/** Graph v1.0 base URL for delegated Microsoft Teams chat API calls. */
export const GRAPH_V1_BASE_URL = 'https://graph.microsoft.com/v1.0';

function getPendingLocalReadPushMap(): UUIDMap<Set<symbol>> {
  const store = GetGlobalObjectStore();
  let map = store[PENDING_LOCAL_READ_PUSH_STORE_KEY] as UUIDMap<Set<symbol>> | undefined;
  if (!map) {
    map = new UUIDMap<Set<symbol>>();
    store[PENDING_LOCAL_READ_PUSH_STORE_KEY] = map;
  }
  return map;
}

/**
 * Mark a thread as having an in-flight local `MarkRead` / `MarkUnread` outbound push so concurrent
 * background syncs do not overwrite the user's explicit local read state before push finishes.
 */
export function BeginLocalReadStatePush(threadId: string): symbol {
  const token = Symbol('inbox-local-read-push');
  const map = getPendingLocalReadPushMap();
  let set = map.Get(threadId);
  if (!set) {
    set = new Set<symbol>();
    map.Set(threadId, set);
  }
  set.add(token);
  return token;
}

/** Release a previously acquired {@link BeginLocalReadStatePush} guard token (always call in `finally`). */
export function EndLocalReadStatePush(threadId: string, token: symbol): void {
  const map = getPendingLocalReadPushMap();
  const set = map.Get(threadId);
  if (!set) return;
  set.delete(token);
  if (set.size === 0) {
    map.Delete(threadId);
  }
}

/** Return `true` while an explicit local read/unread push is still in flight for `threadId`. */
export function HasPendingLocalReadStatePush(threadId: string | null | undefined): boolean {
  if (!threadId || !threadId.trim()) return false;
  const set = getPendingLocalReadPushMap().Get(threadId);
  return Boolean(set && set.size > 0);
}

/**
 * Resolve whether a Microsoft Teams chat message is read using the chat's
 * `viewpoint.lastMessageReadDateTime` cursor. Outbound messages are always read.
 */
export function ResolveTeamsChatMessageIsRead(params: {
  Direction: MJInboxMessageEntity['Direction'];
  MessageCreatedDateTime?: string | null;
  ChatLastMessageReadDateTime?: string | null;
}): boolean {
  if (params.Direction === 'Outbound') {
    return true;
  }
  const watermarkMs = params.ChatLastMessageReadDateTime
    ? Date.parse(params.ChatLastMessageReadDateTime)
    : Number.NaN;
  if (!Number.isFinite(watermarkMs)) {
    return false;
  }
  const createdMs = params.MessageCreatedDateTime
    ? Date.parse(params.MessageCreatedDateTime)
    : Number.NaN;
  if (!Number.isFinite(createdMs)) {
    return false;
  }
  return createdMs <= watermarkMs;
}

/**
 * Resolve the effective Microsoft Teams chat read watermark combining Graph's
 * `viewpoint.lastMessageReadDateTime` with verified outbound latest-message evidence.
 * When the newest message in a chat is verified `Outbound` ("You:") and Graph omits
 * `viewpoint.lastMessageReadDateTime` or lags behind the user's own reply (without an
 * explicit backward Mark-as-Unread transition), promotes the effective watermark to
 * the outbound message timestamp so the thread reconciles to read (`UnreadCount = 0`).
 */
export function ResolveEffectiveTeamsChatReadWatermark(params: {
  ViewpointLastMessageReadDateTime?: string | null;
  LatestMessageDirection?: MJInboxMessageEntity['Direction'] | null;
  LatestMessageTimestampMs?: number | null;
  PreviousWatermarkMs?: number | null;
  SuppressOutboundPromotion?: boolean;
}): { WatermarkIso: string | null; WatermarkMs: number | null; MovedBackward: boolean; PromotedFromOutbound: boolean } {
  const rawIso = params.ViewpointLastMessageReadDateTime?.trim() || null;
  const rawMs = rawIso ? Date.parse(rawIso) : Number.NaN;
  const hasRaw = Number.isFinite(rawMs);
  const movedBackward =
    hasRaw &&
    typeof params.PreviousWatermarkMs === 'number' &&
    Number.isFinite(params.PreviousWatermarkMs) &&
    rawMs < params.PreviousWatermarkMs;

  const latestMs =
    typeof params.LatestMessageTimestampMs === 'number' &&
    Number.isFinite(params.LatestMessageTimestampMs)
      ? params.LatestMessageTimestampMs
      : null;

  if (
    !movedBackward &&
    !params.SuppressOutboundPromotion &&
    params.LatestMessageDirection === 'Outbound' &&
    latestMs !== null &&
    (!hasRaw || rawMs < latestMs)
  ) {
    return {
      WatermarkIso: new Date(latestMs).toISOString(),
      WatermarkMs: latestMs,
      MovedBackward: false,
      PromotedFromOutbound: true,
    };
  }

  if (hasRaw) {
    return {
      WatermarkIso: rawIso,
      WatermarkMs: rawMs,
      MovedBackward: movedBackward,
      PromotedFromOutbound: false,
    };
  }

  return {
    WatermarkIso: null,
    WatermarkMs: null,
    MovedBackward: false,
    PromotedFromOutbound: false,
  };
}

/** Graph beta base URL used as a graceful fallback for preview Outlook mail actions when v1.0 returns 404/405/501. */
const GRAPH_BETA_BASE_URL = 'https://graph.microsoft.com/beta';

/** MAPI extended property ID storing the mailbox owner's Outlook email reaction type. */
export const OUTLOOK_OWNER_REACTION_EXT_PROP_ID =
  'String {41F28F13-83F4-4114-A584-EEDB5A6B0BFF} Name OwnerReactionType';

/** MAPI extended property ID storing Outlook email reaction summary metadata when exposed by Exchange. */
export const OUTLOOK_REACTIONS_SUMMARY_EXT_PROP_ID =
  'String {41F28F13-83F4-4114-A584-EEDB5A6B0BFF} Name ReactionsSummary';

/** OData `$expand` clause requesting the mailbox owner's Outlook email reaction extended property alongside messages. */
const OUTLOOK_REACTIONS_EXPAND_CLAUSE =
  `singleValueExtendedProperties($filter=id eq '${OUTLOOK_OWNER_REACTION_EXT_PROP_ID}')`;

const OUTLOOK_EMAIL_REACTION_TYPE_BY_EMOJI: Readonly<Record<string, string>> = {
  '👍': 'like',
  '❤️': 'heart',
  '❤': 'heart',
  '🎉': 'celebrate',
  '😂': 'laugh',
  '😮': 'surprised',
  '😢': 'sad',
};

const OUTLOOK_EMAIL_EMOJI_BY_REACTION_TYPE: Readonly<Record<string, string>> = {
  like: '👍',
  heart: '❤️',
  love: '❤️',
  celebrate: '🎉',
  laugh: '😂',
  surprised: '😮',
  sad: '😢',
};

/** Map an Outlook Email emoji or token into its canonical Microsoft Graph reactionType name, or null if unsupported. */
export function MapOutlookEmojiToReactionType(emojiOrToken: string): string | null {
  const trimmed = emojiOrToken.trim();
  if (!trimmed) return null;
  const direct = OUTLOOK_EMAIL_REACTION_TYPE_BY_EMOJI[trimmed];
  if (direct) return direct;
  const normalizedEmoji = NormalizeReactionEmoji(trimmed);
  if (normalizedEmoji && OUTLOOK_EMAIL_REACTION_TYPE_BY_EMOJI[normalizedEmoji]) {
    return OUTLOOK_EMAIL_REACTION_TYPE_BY_EMOJI[normalizedEmoji]!;
  }
  const lower = trimmed.toLowerCase();
  if (lower in OUTLOOK_EMAIL_EMOJI_BY_REACTION_TYPE) {
    return lower === 'love' ? 'heart' : lower;
  }
  return null;
}

/** Map a Microsoft Graph Outlook email reactionType name (or raw emoji) to its canonical Unicode emoji. */
export function MapOutlookReactionTypeToEmoji(reactionTypeOrEmoji: string): string | null {
  const trimmed = reactionTypeOrEmoji.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower in OUTLOOK_EMAIL_EMOJI_BY_REACTION_TYPE) {
    return OUTLOOK_EMAIL_EMOJI_BY_REACTION_TYPE[lower]!;
  }
  const normalized = NormalizeReactionEmoji(trimmed);
  return normalized && normalized in OUTLOOK_EMAIL_REACTION_TYPE_BY_EMOJI ? normalized : null;
}

/** Open-type extension name used when stamping MJ correlation metadata onto Microsoft Graph messages. */
export const MJ_INBOX_GRAPH_EXTENSION_NAME = 'io.memberjunction.inbox';

/** Per-account bidirectional source tagging & correlation write-back preferences parsed from `SyncPolicyJSON`. */
export interface InboxAccountSourceSyncOptions {
  SyncTagsToSource: boolean;
  WriteCorrelationIdToSource: boolean;
}

/**
 * Resolve per-account source tag and correlation write-back flags from `MJ: Inbox Accounts.SyncPolicyJSON`.
 * Both default to `true` when the channel provider supports the capability (or when capabilities are omitted),
 * and honor explicit boolean overrides (`syncTagsToSource` / `SyncTagsToSource`, `writeCorrelationIdToSource` / `WriteCorrelationIdToSource`).
 */
export function ParseAccountSourceSyncOptions(
  syncPolicyJson: string | null | undefined,
  capabilities?: Pick<InboxChannelCapabilities, 'SupportsSourceTags' | 'SupportsSourceCorrelationMetadata'>,
): InboxAccountSourceSyncOptions {
  const defaultSyncTags = capabilities ? Boolean(capabilities.SupportsSourceTags) : true;
  const defaultWriteCorr = capabilities ? Boolean(capabilities.SupportsSourceCorrelationMetadata) : true;
  if (!syncPolicyJson || !syncPolicyJson.trim()) {
    return {
      SyncTagsToSource: defaultSyncTags,
      WriteCorrelationIdToSource: defaultWriteCorr,
    };
  }
  try {
    const parsed: unknown = JSON.parse(syncPolicyJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        SyncTagsToSource: defaultSyncTags,
        WriteCorrelationIdToSource: defaultWriteCorr,
      };
    }
    const obj = parsed as {
      syncTagsToSource?: unknown;
      SyncTagsToSource?: unknown;
      writeCorrelationIdToSource?: unknown;
      WriteCorrelationIdToSource?: unknown;
    };
    const rawSyncTags =
      typeof obj.syncTagsToSource === 'boolean'
        ? obj.syncTagsToSource
        : typeof obj.SyncTagsToSource === 'boolean'
          ? obj.SyncTagsToSource
          : defaultSyncTags;
    const rawWriteCorr =
      typeof obj.writeCorrelationIdToSource === 'boolean'
        ? obj.writeCorrelationIdToSource
        : typeof obj.WriteCorrelationIdToSource === 'boolean'
          ? obj.WriteCorrelationIdToSource
          : defaultWriteCorr;
    return {
      SyncTagsToSource: rawSyncTags,
      WriteCorrelationIdToSource: rawWriteCorr,
    };
  } catch {
    return {
      SyncTagsToSource: defaultSyncTags,
      WriteCorrelationIdToSource: defaultWriteCorr,
    };
  }
}

/**
 * Compute deduplicated, case-insensitive merged source tags for `'add' | 'remove' | 'replace'`
 * while preserving existing non-targeted user tags and original display casing.
 */
export function ComputeMergedSourceTags(
  existingTags: ReadonlyArray<string>,
  targetTags: ReadonlyArray<string>,
  mode: 'add' | 'remove' | 'replace',
): string[] {
  const dedupePreserveCase = (list: ReadonlyArray<string>): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
      const cleaned = raw.trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out;
  };

  const cleanedTarget = dedupePreserveCase(targetTags);
  if (mode === 'replace') {
    return cleanedTarget;
  }
  const cleanedExisting = dedupePreserveCase(existingTags);
  if (mode === 'add') {
    return dedupePreserveCase([...cleanedExisting, ...cleanedTarget]);
  }
  const removeSet = new Set(cleanedTarget.map((t) => t.toLowerCase()));
  return cleanedExisting.filter((t) => !removeSet.has(t.toLowerCase()));
}

/**
 * Resolve the configured folder allowlist (`includedFolders`) from an account's `SyncPolicyJSON`.
 * Defaults strictly to `['Inbox']` when unset, invalid, or empty so Outlook sync never pulls
 * Archive or other folders unless the user explicitly opts in.
 */
export function ParseAccountIncludedFolders(
  syncPolicyJson: string | null | undefined,
): string[] {
  if (!syncPolicyJson || !syncPolicyJson.trim()) {
    return [...DEFAULT_OUTLOOK_INCLUDED_FOLDERS];
  }
  try {
    const parsed: unknown = JSON.parse(syncPolicyJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [...DEFAULT_OUTLOOK_INCLUDED_FOLDERS];
    }
    const obj = parsed as { includedFolders?: unknown; IncludedFolders?: unknown };
    const rawList = Array.isArray(obj.includedFolders)
      ? obj.includedFolders
      : Array.isArray(obj.IncludedFolders)
        ? obj.IncludedFolders
        : null;
    if (!rawList) {
      return [...DEFAULT_OUTLOOK_INCLUDED_FOLDERS];
    }
    const cleaned = rawList
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim());
    return cleaned.length > 0 ? cleaned : [...DEFAULT_OUTLOOK_INCLUDED_FOLDERS];
  } catch {
    return [...DEFAULT_OUTLOOK_INCLUDED_FOLDERS];
  }
}

/** `MJ: Application Settings` key storing the org-wide sync lookback governance ceiling in days. */
export const INBOX_MAX_SYNC_LOOKBACK_DAYS_SETTING_NAME = 'Inbox.MaxSyncLookbackDays';
/** Default per-account initial sync lookback window (days) when unset in `SyncPolicyJSON`. */
export const DEFAULT_INBOX_SYNC_LOOKBACK_DAYS_SERVER = 30; // matches client default of 30 days of initial history
/** Fallback organization governance ceiling (days) when `Inbox.MaxSyncLookbackDays` is unset or invalid. */
export const DEFAULT_INBOX_MAX_SYNC_LOOKBACK_DAYS_SERVER = 365; // matches seeded metadata default (1 year)
const MIN_INBOX_SYNC_LOOKBACK_DAYS = 1; // minimum valid sync history window is 1 day
const ABSOLUTE_MAX_INBOX_SYNC_LOOKBACK_DAYS = 3650; // 10-year sanity ceiling guarding against corrupt numeric settings
const MS_PER_DAY = 86_400_000; // milliseconds in one 24-hour calendar day

/**
 * Resolve the authoritative org-level maximum sync lookback ceiling (`Inbox.MaxSyncLookbackDays`)
 * from `MJ: Application Settings` using the system principal so non-admin users cannot bypass or
 * fail to read org governance caps. Evaluates all matching rows deterministically and takes the
 * strictest (minimum) valid positive ceiling so a looser unrelated per-application row can never
 * weaken org governance regardless of database row order.
 */
export async function ResolveOrgMaxSyncLookbackDays(
  provider: IMetadataProvider,
  contextUser: UserInfo,
): Promise<number> {
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const lookupUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, contextUser);
    const res = await rv.RunView<{ Value?: string | null; ApplicationID?: string | null }>(
      {
        EntityName: 'MJ: Application Settings',
        Fields: ['Value', 'ApplicationID'],
        ExtraFilter: `Name = '${EscapeSQLString(INBOX_MAX_SYNC_LOOKBACK_DAYS_SETTING_NAME)}'`,
        OrderBy: 'ID ASC',
        IgnoreMaxRows: true,
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (res.Success && Array.isArray(res.Results) && res.Results.length > 0) {
      let strictestCap: number | null = null;
      for (const row of res.Results) {
        const raw = row?.Value;
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const parsed = Number.parseInt(raw.trim(), 10);
        if (Number.isFinite(parsed) && parsed >= MIN_INBOX_SYNC_LOOKBACK_DAYS) {
          const clamped = Math.min(ABSOLUTE_MAX_INBOX_SYNC_LOOKBACK_DAYS, parsed);
          strictestCap = strictestCap === null ? clamped : Math.min(strictestCap, clamped);
        }
      }
      if (strictestCap !== null) {
        return strictestCap;
      }
    }
  } catch (err) {
    LogError(
      `Inbox failed to read '${INBOX_MAX_SYNC_LOOKBACK_DAYS_SETTING_NAME}' from MJ: Application Settings (falling back to ${DEFAULT_INBOX_MAX_SYNC_LOOKBACK_DAYS_SERVER}d): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return DEFAULT_INBOX_MAX_SYNC_LOOKBACK_DAYS_SERVER;
}

/**
 * Parse and strictly clamp an account's configured `SyncLookbackDays` from `SyncPolicyJSON`
 * against the server-authoritative organization governance cap (`orgMaxDays`).
 */
export function ParseAccountSyncLookbackDays(
  syncPolicyJson: string | null | undefined,
  orgMaxDays: number = DEFAULT_INBOX_MAX_SYNC_LOOKBACK_DAYS_SERVER,
): number {
  const safeCap =
    Number.isFinite(orgMaxDays) && orgMaxDays >= MIN_INBOX_SYNC_LOOKBACK_DAYS
      ? Math.min(ABSOLUTE_MAX_INBOX_SYNC_LOOKBACK_DAYS, Math.floor(orgMaxDays))
      : DEFAULT_INBOX_MAX_SYNC_LOOKBACK_DAYS_SERVER;
  let requested = DEFAULT_INBOX_SYNC_LOOKBACK_DAYS_SERVER;
  if (syncPolicyJson && syncPolicyJson.trim()) {
    try {
      const parsed: unknown = JSON.parse(syncPolicyJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as { syncLookbackDays?: unknown; SyncLookbackDays?: unknown };
        const raw =
          typeof obj.syncLookbackDays === 'number'
            ? obj.syncLookbackDays
            : typeof obj.SyncLookbackDays === 'number'
              ? obj.SyncLookbackDays
              : undefined;
        if (typeof raw === 'number' && Number.isFinite(raw) && raw >= MIN_INBOX_SYNC_LOOKBACK_DAYS) {
          requested = Math.floor(raw);
        }
      }
    } catch {
      // Keep default on malformed SyncPolicyJSON.
    }
  }
  return Math.max(MIN_INBOX_SYNC_LOOKBACK_DAYS, Math.min(safeCap, requested));
}

/**
 * Resolve the effective `receivedAfter` lower-bound timestamp for a channel sync, combining any
 * incremental cursor with the account's `SyncLookbackDays` strictly clamped by `orgMaxDays`.
 * Always returns a bounded `Date` so initial syncs and on-demand "Load older history" backfills
 * never exceed the organization governance cap.
 */
export function ResolveEffectiveSyncReceivedAfter(
  cursorJson: string | null | undefined,
  syncPolicyJson: string | null | undefined,
  forceFullSync: boolean,
  orgMaxDays: number = DEFAULT_INBOX_MAX_SYNC_LOOKBACK_DAYS_SERVER,
  nowMs: number = Date.now(),
): Date {
  const effectiveLookbackDays = ParseAccountSyncLookbackDays(syncPolicyJson, orgMaxDays);
  const lookbackFloorMs = Math.max(0, nowMs - effectiveLookbackDays * MS_PER_DAY);
  const cursorDate = parseCursorReceivedAfter(cursorJson, forceFullSync);
  if (!cursorDate) {
    return new Date(lookbackFloorMs);
  }
  return new Date(Math.max(cursorDate.getTime(), lookbackFloorMs));
}

/** Maximum byte size fetched and cached in memory for a document/image thumbnail preview (4 MiB). */
export const MAX_ATTACHMENT_THUMBNAIL_BYTES = 4 * 1024 * 1024; // accommodates Retina Teams screenshots & phone photos while InboxAttachmentThumbnailCache enforces a strict byte budget
const ATTACHMENT_THUMBNAIL_TIMEOUT_MS = 10_000; // fast timeout so unavailable thumbnails never stall chat/email rendering
const SAFE_ATTACHMENT_THUMBNAIL_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
]);

/** Returns true only for safe raster image MIME types permitted in thumbnail `<img>` previews (never SVG/HTML). */
export function IsSafeAttachmentThumbnailMime(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return SAFE_ATTACHMENT_THUMBNAIL_MIME_TYPES.has(base);
}

/** Maximum byte size downloaded in memory for Teams hosted images or SharePoint/OneDrive files (25 MiB). */
const MAX_TEAMS_ATTACHMENT_DOWNLOAD_BYTES = 25 * 1024 * 1024; // bounds server memory during on-demand Teams attachment proxy fetches

/** Request timeout in milliseconds for on-demand Teams hosted image and SharePoint/OneDrive attachment downloads. */
const TEAMS_ATTACHMENT_DOWNLOAD_TIMEOUT_MS = 30_000; // prevents stalled chunked streams from holding server sockets open indefinitely

/** Persisted attachment metadata entry stored inside `MJ: Inbox Messages.AttachmentsJSON`. */
export interface PersistedInboxAttachmentMetadata {
  ID: string;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  IsInline?: boolean;
  /** Normalized MIME `Content-ID` (without surrounding `< >`) for inline `cid:` image resolution. */
  ContentID?: string | null;
  ScanStatus?: 'Clean' | 'Pending' | 'Blocked' | 'Not Scanned';
  /** Strictly validated `https://` URL for cloud reference attachments (e.g. Teams SharePoint/OneDrive files). */
  ExternalUrl?: string;
  /** Strictly validated `https://` thumbnail preview URL when provided by the channel. */
  ThumbnailUrl?: string;
  /** Source classification distinguishing binary files from cloud reference links, hosted inline images, or cards. */
  AttachmentKind?: InboxAttachmentKind;
  /** Human-friendly cloud source label (e.g. `'SharePoint'`, `'OneDrive'`, `'Teams'`). */
  SourceLabel?: string;
}

/** Downloaded attachment payload returned by {@link BaseInboxChannelProvider.GetAttachmentContent}. */
export interface InboxAttachmentContentResult {
  Success: boolean;
  Name?: string;
  ContentType?: string;
  Base64Content?: string;
  SizeBytes?: number;
  /** Strictly validated `https://` URL for cloud-hosted reference attachments when binary download is unavailable. */
  ExternalUrl?: string;
  /** Informative explanation surfaced when server-side inline preview fell back to external link (e.g. missing Files.Read.All scope). */
  FallbackReason?: string;
  /** Original file extension/format when the server converted an Office document to PDF (`?format=pdf`) for inline preview. */
  PreviewConvertedFrom?: string;
  ErrorMessage?: string;
}

/** Conversation interaction paradigm declared by a channel provider (zero hardcoded vendor UI branches). */
export type InboxProviderConversationModel = 'email-threaded' | 'chat-stream' | 'channel-threaded';

/** Supported reply modes declared by a channel provider. */
export type InboxProviderReplyMode = 'reply' | 'reply-all' | 'forward';

export const GENERIC_ACCOUNT_LABELS: ReadonlySet<string> = new Set([
  'outlook',
  'teams',
  'microsoft teams',
  'microsoft outlook',
  'gmail',
  'slack',
  'email',
  'mail',
  'inbox',
  'personal',
  'shared mailbox',
  'mj collaboration',
  'collaboration',
  'localjsonmultisource',
]);

/**
 * Resolve the authoritative sender display name for an outbound message, reply, or draft.
 * - When the connected account represents an `Org Shared` mailbox OR a different email/identity
 *   than `user.Email` (for example, an authenticated `"Camille Laurent"` M365 mailbox linked under
 *   a local QA user `"QA Owner <qa-owner@icf.example>"`), strictly prefers the connected
 *   account's cleaned `DisplayLabel` (stripping trailing `" — Teams"` / `" — Outlook"` / `"(email)"`)
 *   or `AddressOrHandle` so an unrelated `MJ: Users.Name` never leaks onto outbound messages.
 * - When the connected personal account's `AddressOrHandle` matches `user.Email`, prefers `user.Name`
 *   so an arbitrary account nickname like `"Alice Work"` does not override the user's real full name.
 */
const TRAILING_CHANNEL_LABEL_SUFFIXES: ReadonlyArray<string> = [
  'teams',
  'outlook',
  'gmail',
  'slack',
  'mail',
  'email',
  'calendar',
  'chat',
  'inbox',
  'shared mailbox',
  'collaboration',
];

export function StripTrailingAccountDecorations(rawLabel: string): string {
  let cleaned = rawLabel.trim();
  // Strip trailing parenthetical email annotation, e.g. "Marco Bellini (marco@example.com)" in O(n).
  if (cleaned.endsWith(')')) {
    const openIdx = cleaned.lastIndexOf('(');
    if (openIdx > 0) {
      const inner = cleaned.slice(openIdx + 1, -1);
      if (inner.includes('@') && !inner.includes('(') && !inner.includes(')')) {
        cleaned = cleaned.slice(0, openIdx).trimEnd();
      }
    }
  }
  // Strip trailing channel suffix separated by dash/em-dash/en-dash, e.g. "Elena Rossi — Teams" in O(n).
  const lower = cleaned.toLowerCase();
  for (const suffix of TRAILING_CHANNEL_LABEL_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      const beforeSuffix = cleaned.slice(0, cleaned.length - suffix.length).trimEnd();
      const lastChar = beforeSuffix.slice(-1);
      if (lastChar === '—' || lastChar === '–' || lastChar === '-') {
        const candidate = beforeSuffix.slice(0, -1).trimEnd();
        if (candidate.length > 0) {
          cleaned = candidate;
          break;
        }
      }
    }
  }
  return cleaned.trim();
}

export function ResolveOutboundSenderDisplayName(
  account: Pick<MJInboxAccountEntity, 'DisplayLabel' | 'AddressOrHandle' | 'AccountScope'> | null | undefined,
  user: Pick<UserInfo, 'Name' | 'Email'> | null | undefined,
): string {
  const accountAddr = (account?.AddressOrHandle ?? '').trim();
  const userEmail = (user?.Email ?? '').trim();
  const userName = (user?.Name ?? '').trim();
  const isOrgShared = account?.AccountScope === 'Org Shared';
  const samePersonalIdentity =
    !isOrgShared &&
    Boolean(accountAddr) &&
    Boolean(userEmail) &&
    accountAddr.toLowerCase() === userEmail.toLowerCase();

  if (samePersonalIdentity && userName) {
    return userName;
  }

  const rawLabel = (account?.DisplayLabel ?? '').trim();
  if (rawLabel) {
    const cleaned = StripTrailingAccountDecorations(rawLabel);
    if (cleaned && !GENERIC_ACCOUNT_LABELS.has(cleaned.toLowerCase())) {
      return cleaned;
    }
  }

  if (accountAddr && !IsUuidIdentifier(accountAddr) && !samePersonalIdentity) {
    return accountAddr;
  }

  return userName || accountAddr || userEmail || 'Me';
}

/** Normalized mail folder descriptor returned by {@link BaseInboxChannelProvider.ListAccountFolders}. */
export interface InboxAccountFolderInfo {
  ID: string;
  Name: string;
  DisplayName: string;
  UnreadCount?: number;
  MessageCount?: number;
  IsSystemFolder?: boolean;
  SystemFolderType?: string;
}

/** Step back from the earliest failed message when rewinding a cursor so inclusive >= / ge filters always re-fetch it even at 1-second timestamp granularity. */
const RETRY_CURSOR_LOOKBACK_MS = 1000; // 1 second strictly before earliestFailedMs for inclusive provider filters

/** Maximum time delta between a 202 placeholder outbound row and its synced sent copy during fallback reconciliation. */
const SENT_RECONCILE_WINDOW_MS = 10 * 60 * 1000; // 10-minute send-time window for delayed Sent Items visibility

/** Normalize UUID-backed provider IDs (e.g. MJCollaboration) to lowercase on write and lookup across CS_AS SQL Server and PostgreSQL. */
function normalizeCollaborationProviderId(id: string): string {
  return id.trim().toLowerCase();
}

/** Repeatedly strip leading Re:/FW:/Fwd: prefixes and normalize case for subject reconciliation. */
function stripSubjectReplyForwardPrefixes(subject: string): string {
  let out = NormalizeCanonicalText(subject).trim();
  while (/^(?:re|fw|fwd)\s*:/i.test(out)) {
    out = out.replace(/^(?:re|fw|fwd)\s*:\s*/i, '').trim();
  }
  return out.toLowerCase();
}

function normalizeRecipientAddressSet(recipients: ReadonlyArray<Pick<InboxRecipient, 'Address'>>): string[] {
  const unique = new Set<string>();
  for (const r of recipients) {
    const cleaned = r.Address.trim().toLowerCase();
    if (cleaned) unique.add(cleaned);
  }
  return [...unique].sort();
}

function recipientsMatch(
  left: ReadonlyArray<Pick<InboxRecipient, 'Address'>>,
  right: ReadonlyArray<Pick<InboxRecipient, 'Address'>>,
): boolean {
  const a = normalizeRecipientAddressSet(left);
  const b = normalizeRecipientAddressSet(right);
  if (a.length !== b.length) return false;
  return a.every((addr, idx) => addr === b[idx]);
}

function sentBodyMatchesPlaceholder(syncedBody: string, placeholderBody: string): boolean {
  const syncedNorm = NormalizeCanonicalText(syncedBody).trim();
  const placeholderNorm = NormalizeCanonicalText(placeholderBody).trim();
  if (syncedNorm === placeholderNorm) return true;
  if (placeholderNorm.length === 0) return false;
  return syncedNorm.startsWith(placeholderNorm);
}

function extractRawMessageRecipients(msg: GetMessageMessage): InboxRecipient[] {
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
  return out;
}

/**
 * Truncate a string to the entity field's metadata `MaxLength` (falling back to the
 * schema column length when lightweight metadata stubs omit `MaxLength`), avoiding
 * splitting a trailing UTF-16 surrogate pair.
 */
export function TruncateToEntityFieldMaxLength(
  provider: IMetadataProvider,
  entityName: string,
  fieldName: string,
  value: string,
  fallbackMaxLength: number,
): string {
  const entityInfo = provider.EntityByName(entityName);
  const field = entityInfo?.Fields?.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
  const maxLen =
    field && typeof field.MaxLength === 'number' && field.MaxLength > 0
      ? field.MaxLength
      : fallbackMaxLength;
  if (maxLen <= 0 || value.length <= maxLen) {
    return value;
  }
  let cut = value.slice(0, maxLen);
  const lastCode = cut.charCodeAt(cut.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut = cut.slice(0, -1);
  }
  return cut;
}

/**
 * Shape and push/cache/read-state capability contract stored in
 * `MJ: Inbox Channel Types.CapabilitiesJSON`.
 */
/**
 * Effective body/snippet persistence policy for a Unified Inbox channel.
 * - `'NoCache'`: Fail-closed zero-persistence policy — message bodies, HTML, thread snippets,
 *   vector embeddings, AI triage summaries/provenance prose, graph excerpts, and approval body
 *   previews are NEVER persisted; interactive viewers rely on live authorized read-through.
 * - `'EncryptedBodyCache'`: Standard cached channel permitting encrypted/protected body cache.
 */
export type InboxCachePolicy = 'NoCache' | 'EncryptedBodyCache';

/** Transient message body hydrated on demand from an authoritative source for a `NoCache` viewer. */
export interface InboxLiveMessageBody {
  ProviderMessageID: string;
  BodyPlainText: string | null;
  BodyHTML?: string | null;
}

/** Input passed to {@link BaseInboxChannelProvider.HydrateMessageBodies}. */
export interface InboxHydrateMessageBodiesInput {
  ThreadProviderID: string;
  ProviderMessageIDs: ReadonlyArray<string>;
}

export interface InboxChannelCapabilities {
  Shape: 'Mail' | 'Conversation' | 'Ticket';
  /** Authoritative conversation rendering & reply model for zero-branch client UI. */
  ConversationModel?: InboxProviderConversationModel;
  /** Reply modes supported by this provider (`reply`, `reply-all`, `forward`). */
  SupportedReplyModes?: ReadonlyArray<InboxProviderReplyMode>;
  /** Whether users can edit To/CC/BCC recipients inline in the reply composer. */
  SupportsRecipientEditing?: boolean;
  /** Whether users can edit the thread/message subject inline. */
  SupportsSubjectEditing?: boolean;
  /** Default quick-reaction emoji palette rendered in hover toolbars when `SupportsReactions` is true. */
  ReactionPalette?: ReadonlyArray<string>;
  /** Whether users can quote-reply individual messages. */
  SupportsQuoteReply?: boolean;
  SupportsRichHtml: boolean;
  SupportsThreads: boolean;
  ReadState:
    | { Granularity: 'Message'; Bidirectional: boolean }
    | { Granularity: 'Cursor'; Bidirectional: boolean; CanRewind?: boolean }
    | { Granularity: 'Chat'; ToSource: 'Supported' | 'Unverified' | 'None'; FromSource: 'Poll' }
    | { Granularity: 'None' };
  SupportsDraftSync: boolean;
  SupportsAttachments: boolean;
  /** Whether the provider accepts outbound file attachments on new messages and replies/forwards. */
  SupportsOutboundAttachments?: boolean;
  /** Maximum per-file outbound attachment size in bytes permitted by this provider. */
  MaxAttachmentSizeBytes?: number;
  /** Maximum number of outbound attachments permitted per message by this provider. */
  MaxAttachmentCount?: number;
  /** Whether this provider can initiate brand-new conversations from `+ Compose` without an existing thread/channel target. */
  SupportsNewConversation?: boolean;
  SupportsCalendar: boolean;
  SupportsSharedMailbox: boolean;
  EditableMessages: boolean;
  PushTransport: 'Native' | 'Webhook' | 'PubSub' | 'SocketMode' | 'PollOnly';
  CachePolicy: InboxCachePolicy;
  MaxCacheDays: number;
  DeletionSemantics: 'NativeSoftDelete' | 'ProbeConfirmed';
  ExternalAudienceAware: boolean;
  SupportsProviderSearch: boolean;
  /** Whether the channel supports message emoji reactions (read and toggle). */
  SupportsReactions?: boolean;
  /** Provider-driven reaction capabilities (supported flag, allowed emoji set, remove support). */
  ReactionCapabilities?: InboxReactionCapabilities;
  /** Whether the channel supports reading and writing source-side tags/categories/labels (e.g. Outlook categories). */
  SupportsSourceTags?: boolean;
  /** Whether the channel supports stamping MJ correlation metadata onto source messages (e.g. Graph openTypeExtension). */
  SupportsSourceCorrelationMetadata?: boolean;
  /** Whether threads from this provider can be archived / reopened. */
  SupportsArchive?: boolean;
  /** Whether threads/messages from this provider can be deleted (moved to Trash or deleted). */
  SupportsDelete?: boolean;
  /** Whether this provider exposes a Deleted Items / Trash folder aggregated in the `Deleted` view. */
  SupportsTrash?: boolean;
  /** Whether deleted items from this provider can be restored back to Inbox. */
  SupportsRestoreFromTrash?: boolean;
  /** Whether this provider supports permanently emptying its Deleted Items / Trash folder. */
  SupportsEmptyTrash?: boolean;
  /** Whether the channel supports opt-in mirroring of snoozed emails to an `MJ Snoozed` folder/label. */
  SupportsSnoozeFolderMirror?: boolean;
}

/** Source-side tag/category/label descriptor returned by {@link BaseInboxChannelProvider.GetSourceTags}. */
export interface InboxSourceTag {
  Name: string;
  SourceID?: string;
  Color?: string;
}

/** Input passed to {@link BaseInboxChannelProvider.GetSourceTags}. */
export interface InboxGetSourceTagsInput {
  ThreadProviderID?: string | null;
  ProviderMessageID: string;
}

/** Outcome returned by {@link BaseInboxChannelProvider.GetSourceTags}. */
export interface InboxGetSourceTagsResult {
  Success: boolean;
  Tags: InboxSourceTag[];
  ErrorMessage?: string;
}

/** Input passed to {@link BaseInboxChannelProvider.SetSourceTags}. */
export interface InboxSetSourceTagsInput {
  ThreadProviderID?: string | null;
  ProviderMessageIDs: ReadonlyArray<string>;
  Tags: ReadonlyArray<string>;
  Mode: 'add' | 'remove' | 'replace';
}

/** Outcome returned by {@link BaseInboxChannelProvider.SetSourceTags}. */
export interface InboxSetSourceTagsResult {
  Success: boolean;
  PropagatedToSource: boolean;
  AppliedTags: string[];
  UpdatedCount: number;
  ErrorMessage?: string;
}

/** Input passed to {@link BaseInboxChannelProvider.WriteSourceCorrelationMetadata}. */
export interface InboxSourceCorrelationInput {
  ThreadProviderID?: string | null;
  ProviderMessageIDs: ReadonlyArray<string>;
  MJThreadID: string;
  MJMessageIDs?: Readonly<Record<string, string>>;
  MJRecordUrl?: string;
}

/** Outcome returned by {@link BaseInboxChannelProvider.WriteSourceCorrelationMetadata}. */
export interface InboxSourceCorrelationResult {
  Success: boolean;
  PropagatedToSource: boolean;
  UpdatedCount: number;
  ErrorMessage?: string;
}

/** Single reactor descriptor inside a persisted message reaction bucket. */
export interface InboxMessageReactionUser {
  ID?: string;
  Email?: string;
  Name: string;
  /** Stable self-identity flag set during personal-mailbox sync so identity mismatches still allow removal. */
  IsSelf?: boolean;
  /** Optional ISO-8601 timestamp when this user added the reaction. */
  ReactedAt?: string;
}

/** Canonical message emoji reaction aggregate persisted in `MJ: Inbox Messages.MetadataJSON`. */
export interface InboxMessageReaction {
  Emoji: string;
  ReactionType: string;
  Count: number;
  Users: InboxMessageReactionUser[];
  ReactedByMe: boolean;
}

/** Input passed to {@link BaseInboxChannelProvider.AddMessageReaction} and {@link BaseInboxChannelProvider.RemoveMessageReaction}. */
export interface InboxMessageReactionInput {
  ThreadProviderID: string;
  ProviderMessageID: string;
  Emoji: string;
  ReactionType?: string;
  ChannelType?: InboxChannelType;
  MetadataJSON?: string | null;
}

/** Input passed to {@link BaseInboxChannelProvider.ToggleReaction}. */
export interface InboxToggleReactionInput {
  ThreadProviderID: string;
  ProviderMessageID: string;
  ReactionType: string;
  Action: 'add' | 'remove';
  ChannelType?: InboxChannelType;
  MetadataJSON?: string | null;
}

/** Outcome returned by {@link BaseInboxChannelProvider.ToggleReaction}. */
export interface InboxToggleReactionResult {
  Success: boolean;
  PropagatedToSource: boolean;
  ErrorMessage?: string;
}

/** Deduplicated chat/thread participant persisted inside message/thread metadata (zero DB migration). */
export interface InboxThreadParticipantRecord {
  Name: string;
  Address: string;
  ExternalUserID?: string | null;
  TenantID?: string | null;
  IsExternal: boolean;
  IsSelf?: boolean;
  Role?: 'To' | 'CC' | 'BCC';
}

const UUID_IDENTIFIER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Check whether a string is a raw UUID / Entra object GUID (never an email domain). */
export function IsUuidIdentifier(value: string | null | undefined): boolean {
  return typeof value === 'string' && UUID_IDENTIFIER_RE.test(value.trim());
}

const TEAMS_REACTION_TYPE_TO_EMOJI: Readonly<Record<string, string>> = {
  like: '👍',
  heart: '❤️',
  laugh: '😂',
  surprised: '😮',
  sad: '😢',
  angry: '😡',
  celebrate: '🎉',
};

const EMOJI_TO_TEAMS_REACTION_TYPE: Readonly<Record<string, string>> = {
  '👍': 'like',
  '❤️': 'heart',
  '❤': 'heart',
  '😂': 'laugh',
  '😮': 'surprised',
  '😢': 'sad',
  '😡': 'angry',
  '😠': 'angry',
  '🎉': '🎉',
};

/** Map a Microsoft Graph Teams `reactionType` token (or raw emoji) to a display emoji. */
export function MapTeamsReactionTypeToEmoji(reactionType: string): string {
  const trimmed = reactionType.trim();
  if (!trimmed) return '👍';
  const mapped = TEAMS_REACTION_TYPE_TO_EMOJI[trimmed.toLowerCase()];
  if (mapped) return mapped;
  return NormalizeReactionEmoji(trimmed) || trimmed;
}

/** Normalize a reaction key or emoji into the canonical Teams Graph `reactionType` bucket key. */
export function NormalizeReactionTypeForTeams(reactionTypeOrEmoji: string): string {
  const trimmed = reactionTypeOrEmoji.trim();
  if (!trimmed) return 'like';
  const fromEmoji = EMOJI_TO_TEAMS_REACTION_TYPE[trimmed];
  if (fromEmoji) return fromEmoji;
  const lower = trimmed.toLowerCase();
  if (lower in TEAMS_REACTION_TYPE_TO_EMOJI) {
    return lower === 'celebrate' ? '🎉' : lower;
  }
  const normalizedEmoji = NormalizeReactionEmoji(trimmed);
  if (normalizedEmoji && normalizedEmoji in EMOJI_TO_TEAMS_REACTION_TYPE) {
    return EMOJI_TO_TEAMS_REACTION_TYPE[normalizedEmoji]!;
  }
  return normalizedEmoji || trimmed;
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
  /** Authoritative org-level maximum sync lookback ceiling (days) resolved from `Inbox.MaxSyncLookbackDays`. */
  readonly MaxSyncLookbackDays?: number;
  /** Optional resolved channel driver instance for fail-closed capability evaluation. */
  readonly ChannelDriver?: BaseInboxChannelProvider;
  /** Optional abort signal fired if the active account sync lease expires or is lost (R2-H03). */
  readonly AbortSignal?: AbortSignal;
  /** Active account sync lease owner token for transactional persistence fencing (R3-H02). */
  readonly LeaseOwner?: string;
  /** Optional transactional lease-ownership verifier invoked inside DB write transactions (R3-H02). */
  readonly AssertLeaseHeldInTransaction?: () => Promise<boolean>;
  /** Optional unit/integration test hook invoked inside existing-message persistence before asserting lease ownership (R4-H01). */
  readonly OnBeforeExistingMessagePersistForTest?: (messageId: string) => Promise<void>;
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
  /** Optional map of persisted `MJ: Inbox Messages.ID` -> source tags/categories imported during sync. */
  SourceTagsByMessageID?: Record<string, string[]>;
  /** IDs of previously `Snoozed` threads woken back to `Open` by new inbound messages in this sync batch. */
  WokenSnoozedThreadIDs?: string[];
  /** Non-fatal partial persistence error when a message failed mid-batch. */
  ErrorMessage?: string;
  /** Account health status associated with {@link ErrorMessage}, if any. */
  ErrorHealthStatus?: MJInboxAccountEntity['HealthStatus'];
  /** Optional provider Retry-After delay in seconds when HTTP 429 throttling occurred. */
  RetryAfterSeconds?: number;
  /** True when the provider lacks tenant-admin-consented OAuth scopes (e.g. Teams `ChannelMessage.Read.All`). */
  AdminConsentRequired?: boolean;
  /** Missing delegated OAuth scopes reported during graceful scope degradation. */
  MissingScopes?: string[];
  /** Human-readable non-fatal status message describing missing scopes / admin consent requirements. */
  ScopeStatusMessage?: string;
}

/** Result returned by {@link BaseInboxChannelProvider.ListDiscoverableChannels}. */
export interface InboxDiscoverableChannelsProviderResult {
  Channels: InboxDiscoverableChannelModel[];
  AdminConsentRequired?: boolean;
  MissingScopes?: string[];
  WarningMessage?: string;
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
 * Optional explicit channel target when composing a brand-new message (`MessageKind === 'Original'`)
 * on a multi-source channel driver (e.g. targeting a Fake Slack channel/DM or Fake Teams chat).
 */
export type InboxComposeTarget =
  | { Source: 'Email' }
  | { Source: 'Slack'; ChannelID: string; ThreadTs?: string | null }
  | { Source: 'Teams'; ChatID: string }
  | { Source: 'TeamsChannel'; TeamID: string; ChannelID: string }
  | { Source: 'GoogleChat'; SpaceID: string; ThreadID?: string | null };

/** Explicit Calendar RSVP decision for Calendar event threads. */
export type InboxCalendarRsvpResponse = 'Accept' | 'TentativelyAccept' | 'Decline';

/** Input passed to {@link BaseInboxChannelProvider.RespondToCalendarEvent}. */
export interface InboxCalendarRsvpInput {
  ThreadProviderID: string;
  /** Optional provider calendar event ID (e.g. Microsoft Graph `event.id` for eventMessage invites). */
  EventID?: string;
  /** Optional provider message ID used to resolve `event.id` lazily when absent. */
  ProviderMessageID?: string;
  Response: InboxCalendarRsvpResponse;
  Comment?: string;
}

/** Result returned by {@link BaseInboxChannelProvider.RespondToCalendarEvent}. */
export interface InboxCalendarRsvpResult {
  Success: boolean;
  EventID?: string;
  Response?: InboxCalendarRsvpResponse;
  ErrorMessage?: string;
}

/** Live conversation audience resolved by a conversation-shaped channel driver. */
/** Invocation phase passed to {@link BaseInboxChannelProvider.ResolveConversationReplyAudience}. */
export type InboxConversationAudienceMode = 'preview' | 'queue' | 'dispatch';

/** Shared input payload for {@link BaseInboxChannelProvider.ResolveConversationReplyAudience}. */
export interface InboxConversationAudienceInput {
  ThreadProviderID?: string | null;
  MessageKind: MJInboxMessageEntity['MessageKind'];
  RequestedRecipients?: ReadonlyArray<InboxRecipient>;
  ComposeTarget?: InboxComposeTarget | null;
  ThreadMessages?: ReadonlyArray<
    Pick<
      MJInboxMessageEntity,
      'MetadataJSON' | 'IsDraft' | 'Direction' | 'OutboxState' | 'SenderAddress' | 'SenderName' | 'RecipientsJSON'
    >
  >;
  /** `'dispatch'` skips explicit-override mismatch errors so dispatch TOCTOU runs cleanly via `VerifyAudienceHash`. Defaults conservatively to `'queue'` when omitted (R5-L3). */
  Mode?: InboxConversationAudienceMode;
  /** True when the caller supplied an `ExpectedAudienceHash` confirming a previously previewed roster (R5-H5). */
  HasExpectedAudienceHash?: boolean;
  /** Deliberately requested new member additions distinct from echoed preview rosters (e.g. saved draft metadata, R5-H5). */
  ExplicitAddedRecipients?: ReadonlyArray<InboxRecipient>;
  /**
   * When `false`, the caller has verified via effective governance policy that strict member-by-member
   * enumeration is not required (human send with `RequireExternalSendConfirm === false` and no lower-tier
   * `InternalDomains` lock). Defaults conservatively to `true` (fail-closed) when omitted.
   */
  RequireStrictMemberVerification?: boolean;
}

export interface InboxConversationAudienceResult {
  Authoritative: boolean;
  Recipients: InboxRecipient[];
  /** Explicit caller-requested additions preserved alongside live conversation members (e.g. MJ Collaboration). */
  PreservedExplicitRecipients?: InboxRecipient[];
  /**
   * True when live member enumeration was unavailable due to missing optional read scope (e.g. Teams
   * `ChannelMember.Read.All` HTTP 403 under a non-strict policy) and a deterministic channel-level
   * audience target was returned instead of an enumerated member roster.
   */
  MemberRosterUnverified?: boolean;
  ErrorMessage?: string;
}

/** Directory recipient candidate returned by {@link BaseInboxChannelProvider.SearchDirectoryRecipients}. */
export interface InboxDirectoryRecipientResult {
  ID?: string;
  Name: string;
  Address: string;
  Organization?: string | null;
}

/** Validated outbound file attachment payload passed into channel providers. */
export interface InboxOutboundAttachment {
  ID: string;
  FileName: string;
  ContentType: string;
  SizeBytes: number;
  ContentBase64: string;
}

/** Pre-queue outbound dispatch validation input. */
export interface InboxOutboundValidationInput {
  ThreadProviderID?: string | null;
  MessageKind: MJInboxMessageEntity['MessageKind'];
  Recipients: ReadonlyArray<InboxRecipient>;
  ComposeTarget?: InboxComposeTarget | null;
  CalendarResponse?: InboxCalendarRsvpResponse | null;
  Attachments?: ReadonlyArray<InboxOutboundAttachment>;
}

/** Pre-queue outbound dispatch validation result. */
export interface InboxOutboundValidationResult {
  Valid: boolean;
  ErrorMessage?: string;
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
  Attachments?: ReadonlyArray<InboxOutboundAttachment>;
  ComposeTarget?: InboxComposeTarget | null;
  CalendarResponse?: InboxCalendarRsvpResponse | null;
  /** Optional MJ Inbox Thread ID stamped onto outbound headers (e.g., Gmail X-MJ-Thread-ID). */
  CorrelationThreadID?: string | null;
  /** Optional MJ Inbox Message ID stamped onto outbound headers (e.g., Gmail X-MJ-Message-ID). */
  CorrelationMessageID?: string | null;
  /** Optional safe outbound RFC 5322 headers (e.g., X-MJ-Notification-ID, X-MJ-Notification-HMAC, Auto-Submitted). */
  ExtraHeaders?: Record<string, string>;
  /** Verified `AudienceHash` re-checked at the provider write boundary to minimize TOCTOU windows. */
  ExpectedAudienceHash?: string | null;
  /** Explicit caller-requested recipient additions kept distinct from existing conversation readers (e.g. MJ Collaboration). */
  ExplicitAddedRecipients?: ReadonlyArray<InboxRecipient>;
  /**
   * Mirrors {@link InboxConversationAudienceInput.RequireStrictMemberVerification} at the provider
   * dispatch write boundary. Defaults conservatively to `true` (fail-closed) when omitted.
   */
  RequireStrictMemberVerification?: boolean;
}

/**
 * Receipt returned by a channel provider after dispatching a message to its real backing transport.
 */
export interface InboxDispatchReceipt {
  ProviderMessageID: string;
  ProviderThreadID: string;
  InternetMessageID?: string | null;
  SentAt: string;
}

/**
 * Classification of whether a channel dispatch failure is definitely pre-acceptance
 * (safe to retry/revert to draft) or unknown/ambiguous (provider may have accepted
 * the send — MUST reconcile before retrying).
 */
export type InboxDispatchFailureKind = 'Definite' | 'Unknown';

/**
 * Error with explicit account health and dispatch-failure certainty classification so
 * `InboxService.SyncAccount` records accurate `HealthStatus` and `claimAndDispatchMessage`
 * only permits retries after definite pre-acceptance failures (M-1).
 */
/** Maximum provider Retry-After delay honored before clamping (24 hours per RFC 9110 safety bound). */
const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60; // bounds absurd upstream Retry-After headers to 24h

/**
 * Parses an HTTP `Retry-After` header (RFC 9110 §10.2.3 delta-seconds or HTTP-date)
 * into a bounded positive integer number of seconds, or `undefined` when absent/invalid.
 */
export function ParseRetryAfterSeconds(
  rawHeader: string | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (!rawHeader || typeof rawHeader !== 'string') return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(secs) || secs <= 0) return undefined;
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, secs));
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return undefined;
  const deltaSec = Math.ceil((parsedMs - nowMs) / 1000);
  if (deltaSec <= 0) return undefined;
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, deltaSec));
}

/** Extracts a bounded `Retry-After` delay in seconds from an `InboxChannelError` or error message. */
export function ExtractRetryAfterSecondsFromError(err: unknown): number | undefined {
  if (err instanceof InboxChannelError && typeof err.RetryAfterSeconds === 'number' && err.RetryAfterSeconds > 0) {
    return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(err.RetryAfterSeconds));
  }
  if (err && typeof err === 'object' && 'RetryAfterSeconds' in err) {
    const candidate = (err as { RetryAfterSeconds?: unknown }).RetryAfterSeconds;
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      return Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(candidate));
    }
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const numericMatch = msg.match(/retry[-\s]?after[:=\s]+(\d+)/i);
  if (numericMatch?.[1]) {
    return ParseRetryAfterSeconds(numericMatch[1]);
  }
  const dateMatch = msg.match(/retry[-\s]?after[:=\s]+([A-Za-z]{3},\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+GMT)/i);
  if (dateMatch?.[1]) {
    return ParseRetryAfterSeconds(dateMatch[1]);
  }
  return undefined;
}

export class InboxChannelError extends Error {
  public readonly HealthStatus: MJInboxAccountEntity['HealthStatus'];
  public readonly FailureKind: InboxDispatchFailureKind;
  public readonly RetryAfterSeconds?: number;

  constructor(
    message: string,
    healthStatus: MJInboxAccountEntity['HealthStatus'] = 'Disconnected',
    failureKind: InboxDispatchFailureKind = 'Unknown',
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'InboxChannelError';
    this.HealthStatus = healthStatus;
    this.FailureKind = failureKind;
    if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      this.RetryAfterSeconds = Math.min(MAX_RETRY_AFTER_SECONDS, Math.ceil(retryAfterSeconds));
    }
  }
}

/**
 * Distinct recoverable error raised when a channel provider detects a live audience mismatch
 * right at its outbound write boundary so `InboxService` cancels the outbox item cleanly and
 * returns the fresh `CurrentAudienceHash` for immediate UI refresh/recovery (R5-M11).
 */
export class InboxAudienceMismatchError extends InboxChannelError {
  public readonly CurrentAudienceHash?: string;

  constructor(message: string, currentAudienceHash?: string) {
    super(message, 'Healthy', 'Definite');
    this.name = 'InboxAudienceMismatchError';
    this.CurrentAudienceHash = currentAudienceHash;
  }
}

/**
 * Classify a raw provider error message as `'Definite'` (proven pre-acceptance rejection)
 * or `'Unknown'` (timeout, network error, 5xx, or ambiguous failure — fail-closed).
 */
export function ClassifyProviderFailureKind(message: string): InboxDispatchFailureKind {
  if (!message || !message.trim()) {
    return 'Unknown';
  }
  if (
    /timeout|timed\s*out|econnreset|etimedout|econnrefused|enotfound|eai_again|socket|network|abort|\b408\b|\b50[0-4]\b|fetch\s+failed|service\s+unavailable|bad\s+gateway|gateway\s+timeout|ambiguous/i.test(
      message,
    )
  ) {
    return 'Unknown';
  }
  if (
    /\b(?:400|401|403|404|422|429)\b|invalid\s+recipient|unauthorized|forbidden|not\s+found|reauth|inactive|throttl|rate\s+limit|cannot\s+deliver|only\s+the\s+conversation\s+owner/i.test(
      message,
    )
  ) {
    return 'Definite';
  }
  return 'Unknown';
}

/**
 * Map a channel type row to the matching `MJ: Inbox Messages.SourceChannelKind` value.
 */
export function DeriveSourceChannelKind(
  channelType: Pick<MJInboxChannelTypeEntity, 'DriverClass' | 'Name'>,
): MJInboxMessageEntity['SourceChannelKind'] {
  switch (channelType.DriverClass) {
    case 'TeamsDelegatedChat':
    case 'TeamsDelegatedChannels':
      return 'Teams';
    case 'Slack':
      return 'Slack';
    case 'MJCollaboration':
      return 'Collaboration';
    case 'SharedMailbox':
      return 'Shared Mailbox';
    case 'OutlookGraph':
    case 'GmailOAuth':
    case 'LocalJsonMultiSource':
      return 'Email';
    default:
      return 'Other';
  }
}

/**
 * Infer a virtual source kind from a multi-source `ProviderThreadID` prefix (`slack-`, `teams-`, `cal-`),
 * or return `null` when no source-specific prefix is present.
 */
export function DeriveSourceChannelKindFromProviderThreadId(
  providerThreadId: string | null | undefined,
): MJInboxMessageEntity['SourceChannelKind'] | null {
  if (!providerThreadId) return null;
  if (providerThreadId.startsWith('slack-')) return 'Slack';
  if (providerThreadId.startsWith('teams-')) return 'Teams';
  if (providerThreadId.startsWith('cal-')) return 'Calendar';
  return null;
}

/**
 * Resolve the accurate `SourceChannelKind` for an existing or newly composed thread:
 * 1. Explicit `ComposeTarget` (for brand-new multi-source compose),
 * 2. Existing thread messages (preferring non-draft messages),
 * 3. `ProviderThreadID` prefix (`slack-`, `teams-`, `cal-`),
 * 4. Existing message `SourceChannelKind` (if any),
 * 5. Fallback to {@link DeriveSourceChannelKind}(channelType) for brand-new threads.
 */
export function ResolveSourceChannelKind(options: {
  ComposeTarget?: InboxComposeTarget | null;
  ThreadMessages?: ReadonlyArray<Pick<MJInboxMessageEntity, 'SourceChannelKind' | 'IsDraft'>>;
  ThreadProviderID?: string | null;
  MessageSourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'] | null;
  ChannelType?: Pick<MJInboxChannelTypeEntity, 'DriverClass' | 'Name'> | null;
}): MJInboxMessageEntity['SourceChannelKind'] {
  if (options.ComposeTarget) {
    if (options.ComposeTarget.Source === 'TeamsChannel') return 'Teams';
    if (options.ComposeTarget.Source === 'GoogleChat') return 'Other';
    return options.ComposeTarget.Source;
  }
  if (options.ThreadMessages && options.ThreadMessages.length > 0) {
    const nonDraft = [...options.ThreadMessages].reverse().find((m) => !m.IsDraft && m.SourceChannelKind);
    if (nonDraft?.SourceChannelKind) {
      return nonDraft.SourceChannelKind;
    }
    const anyMsg = [...options.ThreadMessages].reverse().find((m) => m.SourceChannelKind);
    if (anyMsg?.SourceChannelKind) {
      return anyMsg.SourceChannelKind;
    }
  }
  const fromPrefix = DeriveSourceChannelKindFromProviderThreadId(options.ThreadProviderID);
  if (fromPrefix) {
    return fromPrefix;
  }
  if (options.MessageSourceChannelKind) {
    return options.MessageSourceChannelKind;
  }
  return options.ChannelType
    ? DeriveSourceChannelKind(options.ChannelType)
    : DeriveSourceChannelKind({ DriverClass: 'Other', Name: 'Other' });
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
  return recipients.map((r) => {
    const at = r.Address.lastIndexOf('@');
    const domain = at >= 0 ? r.Address.slice(at + 1).trim().toLowerCase() : '';
    const isInternal = domain.length > 0 && IsDomainInInternalSet(domain, internalDomains);
    return {
      ...r,
      IsExternal: r.IsExternal || !isInternal,
    };
  });
}

/**
 * Non-sticky recipient reclassification derived strictly from raw email addresses and
 * `internalDomains`. Used ONLY on non-authoritative email resync/reclassification so previously
 * over-flagged internal recipients (`IsExternal: true` before `InternalDomains` was configured)
 * heal accurately to `false` while external addresses remain `true`.
 */
export function ReclassifyRecipientsFromAddresses(
  recipients: ReadonlyArray<InboxRecipient>,
  internalDomains: ReadonlyArray<string>,
): InboxRecipient[] {
  return recipients.map((r) => {
    const at = r.Address.lastIndexOf('@');
    const domain = at >= 0 ? r.Address.slice(at + 1).trim().toLowerCase() : '';
    const isInternal = domain.length > 0 && IsDomainInInternalSet(domain, internalDomains);
    return {
      ...r,
      IsExternal: !isInternal,
    };
  });
}

/**
 * Compute authoritative email thread `IsExternalAudience` and external participant list from
 * all non-draft messages' raw `SenderAddress` and `RecipientsJSON` addresses against `internalDomains`.
 * Uses a non-sticky address check so stale `true` flags heal cleanly when org domains are configured,
 * and fails closed (`IsExternalAudience: true`) when `internalDomains` is empty.
 */
export function ComputeEmailThreadExternalStatusFromMessages(
  messages: ReadonlyArray<{
    SenderAddress?: string | null;
    SenderName?: string | null;
    RecipientsJSON?: string | null;
    Direction?: MJInboxMessageEntity['Direction'] | string | null;
    IsDraft?: boolean | null;
  }>,
  internalDomains: ReadonlyArray<string>,
): {
  IsExternalAudience: boolean;
  ExternalParticipants: Array<{ Name: string; Address: string }>;
} {
  const nonDrafts = messages.filter((m) => !m.IsDraft);
  const targetMessages = nonDrafts.length > 0 ? nonDrafts : messages;
  const externalByAddr = new Map<string, { Name: string; Address: string }>();
  let anyExternal = false;

  const inspectAddress = (addrRaw: string | null | undefined, displayName?: string | null): void => {
    const addr = (addrRaw ?? '').trim();
    if (!addr || IsUuidIdentifier(addr)) {
      return;
    }
    const at = addr.lastIndexOf('@');
    const domain = at >= 0 ? addr.slice(at + 1).trim().toLowerCase() : '';
    const isInternal = domain.length > 0 && IsDomainInInternalSet(domain, internalDomains);
    if (!isInternal) {
      anyExternal = true;
      const key = addr.toLowerCase();
      if (!externalByAddr.has(key)) {
        externalByAddr.set(key, {
          Name: (displayName ?? '').trim() || addr,
          Address: addr,
        });
      }
    }
  };

  for (const m of targetMessages) {
    if (m.Direction !== 'Outbound') {
      inspectAddress(m.SenderAddress, m.SenderName);
    }
    for (const r of parseStoredRecipients(m.RecipientsJSON)) {
      inspectAddress(r.Address, r.Name);
    }
  }

  return {
    IsExternalAudience: anyExternal,
    ExternalParticipants: Array.from(externalByAddr.values()),
  };
}

/**
 * Build the canonical reply audience for a thread and `MessageKind` from persisted messages
 * and optional caller-supplied recipients (used for `Original` / `Forward`).
 */
export function BuildCanonicalReplyAudience(
  messages: ReadonlyArray<
    Pick<MJInboxMessageEntity, 'Direction' | 'SenderAddress' | 'SenderName' | 'RecipientsJSON'> &
      Partial<Pick<MJInboxMessageEntity, 'IsDraft' | 'OutboxState' | 'ProviderMessageID'>>
  >,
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

  // Ignore unsent drafts and non-sent placeholder rows so direct draft creation cannot hijack
  // the default reply recipient on an outbound-only thread (while still allowing server-sent
  // 202 `graph-sent-*` messages whose OutboxState is 'Sent' and IsDraft is false).
  const eligibleMessages = messages.filter((m) => {
    if (m.IsDraft) return false;
    if (m.OutboxState && m.OutboxState !== 'None' && m.OutboxState !== 'Sent') return false;
    if (
      m.ProviderMessageID !== undefined &&
      m.OutboxState !== 'Sent' &&
      IsPlaceholderProviderMessageId(m.ProviderMessageID)
    ) {
      return false;
    }
    return true;
  });
  if (eligibleMessages.length === 0) {
    return [];
  }

  const latestInbound =
    [...eligibleMessages].reverse().find((m) => m.Direction === 'Inbound') ??
    eligibleMessages[eligibleMessages.length - 1];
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
      if (r.Role === 'BCC') continue;
      addCandidate(r.Address, r.Name, r.Role ?? 'CC');
    }
  }

  // Self-sent email fallback (Apple Mail / Gmail / Outlook behavior):
  // If removing selfAddress left 0 recipients on a Reply / Reply All, fall back to keeping
  // the original sender (or selfAddress) so users can reply to their own self-sent threads.
  if (byAddress.size === 0) {
    const fallbackAddress = (latestInbound.SenderAddress ?? '').trim() || (selfAddress ?? '').trim();
    if (fallbackAddress) {
      const storedSelf = parseStoredRecipients(latestInbound.RecipientsJSON).find(
        (r) => r.Address.trim().toLowerCase() === fallbackAddress.toLowerCase(),
      );
      byAddress.set(fallbackAddress.toLowerCase(), {
        Address: fallbackAddress,
        Name: latestInbound.SenderName?.trim() || storedSelf?.Name?.trim() || undefined,
        Role: 'To',
        IsExternal: false,
      });
    }
  }

  return ClassifyRecipientsServerSide([...byAddress.values()], internalDomains);
}

/**
 * Bidirectional state mutation action applied to a channel provider.
 */
export type InboxChannelActionKind =
  | 'MarkRead'
  | 'MarkUnread'
  | 'Archive'
  | 'Reopen'
  | 'Snooze'
  | 'Star'
  | 'Unstar'
  | 'Delete'
  | 'Restore'
  | 'PermanentDelete';

/**
 * Input payload passed to {@link BaseInboxChannelProvider.ApplyAction}.
 */
export interface InboxChannelActionInput {
  Action: InboxChannelActionKind;
  ThreadProviderID?: string | null;
  ProviderMessageIDs: ReadonlyArray<string>;
  SourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'];
  SnoozedUntil?: Date | null;
  CursorTimestamp?: string | null;
  /** Opt-in flag enabling mailbox folder/label mirroring (`MJ Snoozed`) on snooze/restore. */
  MirrorSnoozeFolder?: boolean;
  /**
   * When true on `Reopen`, indicates an unsnooze/wake transition (NOT unarchiving an archived thread):
   * providers must ONLY restore recorded snooze mirror targets and never touch unmirrored or outbound mail.
   */
  IsUnsnoozeOnly?: boolean;
  /** Per-message snooze mirror targets carrying original/mirrored folder & message metadata. */
  SnoozeMirrorTargets?: ReadonlyArray<InboxSnoozeMirrorTarget>;
}

/**
 * Outcome returned by {@link BaseInboxChannelProvider.ApplyAction}.
 */
export interface InboxChannelActionResult {
  Success: boolean;
  PropagatedToSource: boolean;
  UpdatedCount?: number;
  SnoozeMirrorOutcomes?: InboxSnoozeMirrorOutcome[];
  ErrorMessage?: string;
}

/** Result returned by {@link BaseInboxChannelProvider.ListDeletedItems}. */
export interface InboxListDeletedItemsProviderResult {
  Success: boolean;
  SyncedThreads: number;
  SyncedMessages: number;
  ErrorMessage?: string;
}

/** Result returned by {@link BaseInboxChannelProvider.EmptyTrash}. */
export interface InboxEmptyTrashProviderResult {
  Success: boolean;
  PropagatedToSource: boolean;
  DeletedCount: number;
  /** True when the provider's Deleted/Trash folder contained more items than a single pass could empty. */
  HasMore?: boolean;
  ErrorMessage?: string;
}

/** Parameter value types declared by provider-specific action plugins. */
export type ProviderActionParamType =
  | 'string'
  | 'boolean'
  | 'date'
  | 'enum'
  | 'folder'
  | 'label'
  | 'channel';

/** Schema describing one parameter accepted by a {@link ProviderActionDescriptor}. */
export interface ProviderActionParamSchema {
  Name: string;
  Label: string;
  Type: ProviderActionParamType;
  Required: boolean;
  Options?: ReadonlyArray<{ Value: string; Label: string }>;
  DynamicOptionsSource?: string;
}

/** Cross-provider semantic alias allowing compiled workflows to target portable verbs. */
export type ProviderActionSemanticAlias =
  | 'MoveBucket'
  | 'FlagForFollowUp'
  | 'SyncCategory'
  | 'React'
  | 'ForwardToChannel'
  | 'TransitionStatus'
  | 'Assign';

/** Risk level governing confirmation and autonomous execution eligibility for a provider action. */
export type ProviderActionRiskLevel = 'ReadOnly' | 'LocalMutation' | 'ExternalBroadcast';

/** Declarative metadata describing a single provider-specific action exposed by a channel plugin. */
export interface ProviderActionDescriptor {
  ActionKey: string;
  DisplayName: string;
  Description: string;
  SemanticAlias?: ProviderActionSemanticAlias;
  RiskLevel: ProviderActionRiskLevel;
  SupportsUndo: boolean;
  Params: ReadonlyArray<ProviderActionParamSchema>;
}

/** Primitive parameter value passed into {@link InboxExecuteProviderActionInput.Params}. */
export type ProviderActionParamValue = string | number | boolean | null;

/** Input payload passed to {@link BaseInboxChannelProvider.ExecuteProviderAction}. */
export interface InboxExecuteProviderActionInput {
  ActionKey: string;
  ThreadProviderID?: string | null;
  ProviderMessageIDs: ReadonlyArray<string>;
  SourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'];
  Params?: Readonly<Record<string, ProviderActionParamValue | ReadonlyArray<string>>>;
  MetadataJSON?: string | null;
}

/** Outcome returned by {@link BaseInboxChannelProvider.ExecuteProviderAction}. */
export interface InboxExecuteProviderActionResult {
  Success: boolean;
  PropagatedToSource: boolean;
  UndoToken?: Record<string, string | number | boolean | null>;
  ErrorMessage?: string;
}

/** Verdict returned by {@link BaseInboxChannelProvider.ValidateThreadAccess}. */
export interface InboxThreadAccessValidationResult {
  Allowed: boolean;
  /** True when the caller can read the backing resource and it is explicitly restricted by channel scope policy. */
  ScopeRestricted?: boolean;
  ErrorMessage?: string;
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

  /**
   * Explicit capability flag indicating whether threads belonging to this driver must pass
   * live {@link ValidateThreadAccess} / {@link FilterAccessibleThreadProviderIDs} checks
   * before being served, listed, searched, counted, or mutated.
   */
  public readonly RequiresLiveThreadAccessValidation: boolean = false;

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

  /**
   * Optional provider-level hook for conversation-shaped channels (e.g. Slack channels, Teams
   * 1:1/group chats) where EVERY participant in the live conversation sees a post regardless of
   * who sent the last message. When non-null, `InboxService` uses this live participant set as the
   * authoritative audience for external classification, `AudienceHash`, acknowledgement, and
   * governance at both queue time and dispatch time.
   */
  public async ResolveConversationReplyAudience(
    _ctx: InboxChannelProviderContext,
    _input: InboxConversationAudienceInput,
  ): Promise<InboxConversationAudienceResult | null> {
    return null;
  }

  /**
   * Optional live thread-access validation hook invoked before serving or mutating a synced
   * Inbox thread. Drivers with backing resources governed by independent ownership or scope
   * rules (such as `MJCollaboration`) override this to fail closed on restricted threads,
   * including pre-existing legacy rows.
   */
  public async ValidateThreadAccess(
    _ctx: InboxChannelProviderContext,
    _threadProviderId: string | null | undefined,
  ): Promise<InboxThreadAccessValidationResult> {
    return { Allowed: true };
  }

  /**
   * Optional batch filter invoked by `ListThreads` / `Search` to hide pre-existing threads
   * whose backing channel resource is no longer eligible for Unified Inbox. Returns `null`
   * when no driver-level filtering is required, or a `UUIDSet` of permitted `ProviderThreadID`s.
   */
  public async FilterAccessibleThreadProviderIDs(
    _ctx: InboxChannelProviderContext,
    _threadProviderIds: ReadonlyArray<string>,
  ): Promise<UUIDSet | null> {
    return null;
  }

  /**
   * Optional pre-queue outbound validation hook allowing drivers to reject unsupported operations
   * (e.g. non-Email `ComposeTarget`, `CalendarResponse`, Calendar Forward, Slack/Teams Forward with
   * no matching target conversation, or unknown compose targets) cleanly BEFORE looking up/creating
   * a thread or queueing into the outbox.
   *
   * Base default fails closed: rejects any non-Email `ComposeTarget` and any `CalendarResponse`
   * unless a subclass explicitly overrides and supports them.
   */
  public async ValidateOutboundDispatch(
    _ctx: InboxChannelProviderContext,
    input: InboxOutboundValidationInput,
  ): Promise<InboxOutboundValidationResult> {
    if (input.ComposeTarget && input.ComposeTarget.Source !== 'Email') {
      return {
        Valid: false,
        ErrorMessage: `Channel driver '${this.DriverClass}' does not support ComposeTarget.Source '${input.ComposeTarget.Source}'.`,
      };
    }
    if (input.CalendarResponse) {
      return {
        Valid: false,
        ErrorMessage: `Channel driver '${this.DriverClass}' does not support CalendarResponse RSVP operations.`,
      };
    }
    if (input.Attachments && input.Attachments.length > 0) {
      const supportsOutbound =
        this.Capabilities.SupportsOutboundAttachments ?? this.Capabilities.SupportsAttachments;
      if (!supportsOutbound) {
        return {
          Valid: false,
          ErrorMessage: `Channel driver '${this.DriverClass}' does not support outbound file attachments.`,
        };
      }
      const maxCount = this.Capabilities.MaxAttachmentCount;
      if (typeof maxCount === 'number' && maxCount > 0 && input.Attachments.length > maxCount) {
        return {
          Valid: false,
          ErrorMessage: `Channel driver '${this.DriverClass}' permits at most ${maxCount} attachments per message.`,
        };
      }
      const maxSize = this.Capabilities.MaxAttachmentSizeBytes;
      if (typeof maxSize === 'number' && maxSize > 0) {
        const oversized = input.Attachments.find((att) => att.SizeBytes > maxSize);
        if (oversized) {
          return {
            Valid: false,
            ErrorMessage: `Attachment '${oversized.FileName}' (${oversized.SizeBytes} bytes) exceeds the ${maxSize} byte limit for '${this.DriverClass}'.`,
          };
        }
      }
    }
    return { Valid: true };
  }

  /**
   * Optional provider-scoped directory autocomplete search hook (e.g. Microsoft Graph
   * `/me/people` + `/users`). Implementations MUST sanitize OData/query inputs and fail soft
   * (`[]`) when offline or unconsented so local correspondents and MJ directory still work.
   */
  public async SearchDirectoryRecipients(
    _ctx: InboxChannelProviderContext,
    _query: string,
    _limit: number,
  ): Promise<InboxDirectoryRecipientResult[]> {
    return [];
  }

  /**
   * Optional Calendar RSVP response hook (`Accept`, `TentativelyAccept`, `Decline`).
   */
  public async RespondToCalendarEvent(
    _ctx: InboxChannelProviderContext,
    _input: InboxCalendarRsvpInput,
  ): Promise<InboxCalendarRsvpResult> {
    return {
      Success: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support Calendar RSVP responses.`,
    };
  }

  /**
   * Optional bidirectional state write-back hook (`MarkRead`, `MarkUnread`, `Archive`,
   * `Reopen`, `Snooze`, `Star`, `Unstar`). Defaults to a no-op for channels that do not
   * support source write-back.
   */
  public async ApplyAction(
    _ctx: InboxChannelProviderContext,
    _input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
  }

  /**
   * Optional provider hook that refreshes deleted/trashed items from the source provider's
   * Deleted Items / Trash folder into local `Status = 'Trash'` threads.
   * Defaults to a clean no-op for providers with `SupportsTrash !== true`.
   */
  public async ListDeletedItems(
    _ctx: InboxChannelProviderContext,
    _options?: { Limit?: number },
  ): Promise<InboxListDeletedItemsProviderResult> {
    return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
  }

  /**
   * Optional provider hook that permanently empties the provider's Deleted Items / Trash folder.
   * Defaults fail-closed for providers with `SupportsEmptyTrash !== true`.
   */
  public async EmptyTrash(
    _ctx: InboxChannelProviderContext,
  ): Promise<InboxEmptyTrashProviderResult> {
    return {
      Success: false,
      PropagatedToSource: false,
      DeletedCount: 0,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support emptying Deleted items.`,
    };
  }

  /**
   * Optional folder enumeration hook for mail-shaped channels (e.g. Outlook Graph `/me/mailFolders`).
   * Returns an empty list for channels without user-selectable sync folders.
   */
  public async ListAccountFolders(
    _ctx: InboxChannelProviderContext,
  ): Promise<InboxAccountFolderInfo[]> {
    return [];
  }

  /**
   * Optional channel discovery hook for channel-based providers (e.g. Teams Channels, Slack)
   * returning all channels the user can subscribe to or suppress via `ChannelSubscriptionConfig`.
   */
  public async ListDiscoverableChannels(
    _ctx: InboxChannelProviderContext,
  ): Promise<InboxDiscoverableChannelsProviderResult> {
    return { Channels: [] };
  }

  /**
   * Optional attachment download hook for channels that store attachment metadata in
   * `AttachmentsJSON` and fetch bytes on demand (e.g. Outlook Graph `/me/messages/{id}/attachments/{attId}`).
   */
  public async GetAttachmentContent(
    _ctx: InboxChannelProviderContext,
    _input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    return {
      Success: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support on-demand attachment downloads.`,
    };
  }

  /**
   * Optional lightweight page-1 / raster thumbnail hook for Teams-style rich document preview cards.
   * Returns a safe raster image (`image/jpeg`, `image/png`, `image/webp`, `image/gif`) bounded to
   * {@link MAX_ATTACHMENT_THUMBNAIL_BYTES}, or `{ Success: false }` when no thumbnail is available.
   */
  public async GetAttachmentThumbnail(
    _ctx: InboxChannelProviderContext,
    _input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    return {
      Success: false,
      ErrorMessage: `Thumbnail preview is not available for driver '${this.DriverClass}'.`,
    };
  }

  /**
   * Optional lazy inline `cid:` attachment resolver for already-synced HTML emails whose
   * persisted `AttachmentsJSON` predates inline `ContentID` storage.
   */
  public async ResolveInlineAttachmentByContentID(
    _ctx: InboxChannelProviderContext,
    _input: { ProviderMessageID: string; ContentID: string },
  ): Promise<InboxAttachmentContentResult> {
    return {
      Success: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support inline Content-ID attachment lookup.`,
    };
  }

  /**
   * Return the provider's emoji reaction capabilities for the given channel type.
   * Defaults fail-closed (`Supported: false, AllowedEmojis: null`) so providers that do not
   * support reactions (e.g. Gmail, IMAP, Calendar) automatically hide reaction UI controls
   * and reject server-side reaction requests.
   */
  public GetReactionCapabilities(_channelType: InboxChannelType): InboxReactionCapabilities {
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  /**
   * Optional provider hook adding an emoji reaction to a synced message.
   * Defaults fail-closed with an explicit unsupported error.
   */
  public async AddMessageReaction(
    _ctx: InboxChannelProviderContext,
    _input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support message reactions.`,
    };
  }

  /**
   * Optional provider hook removing an emoji reaction from a synced message.
   * Defaults fail-closed with an explicit unsupported error.
   */
  public async RemoveMessageReaction(
    _ctx: InboxChannelProviderContext,
    _input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support removing message reactions.`,
    };
  }

  /**
   * Optional emoji reaction toggle hook for reaction-capable channels.
   * Validates the requested emoji/action against {@link GetReactionCapabilities} and
   * delegates to {@link AddMessageReaction} or {@link RemoveMessageReaction}.
   */
  public async ToggleReaction(
    ctx: InboxChannelProviderContext,
    input: InboxToggleReactionInput,
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? DeriveSourceChannelKind(ctx.ChannelType);
    const caps = this.GetReactionCapabilities(channelType);
    const validation = ValidateReactionAgainstCapabilities(caps, input.ReactionType, input.Action);
    if (validation.Valid === false) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: validation.ErrorMessage,
      };
    }
    const reactionInput: InboxMessageReactionInput = {
      ThreadProviderID: input.ThreadProviderID,
      ProviderMessageID: input.ProviderMessageID,
      Emoji: validation.CanonicalEmoji,
      ReactionType: input.ReactionType,
      ChannelType: channelType,
      MetadataJSON: input.MetadataJSON,
    };
    return input.Action === 'remove'
      ? this.RemoveMessageReaction(ctx, reactionInput)
      : this.AddMessageReaction(ctx, reactionInput);
  }

  /**
   * Optional hook reading source-side tags/categories/labels for a synced message
   * (e.g. Microsoft Graph Outlook `categories`). Defaults to a safe no-op.
   */
  public async GetSourceTags(
    _ctx: InboxChannelProviderContext,
    _input: InboxGetSourceTagsInput,
  ): Promise<InboxGetSourceTagsResult> {
    return { Success: true, Tags: [] };
  }

  /**
   * Optional hook writing source-side tags/categories/labels onto synced message(s)
   * (`add` / `remove` / `replace`). Defaults to a safe no-op for channels without source tags.
   */
  public async SetSourceTags(
    _ctx: InboxChannelProviderContext,
    _input: InboxSetSourceTagsInput,
  ): Promise<InboxSetSourceTagsResult> {
    return { Success: true, PropagatedToSource: false, AppliedTags: [], UpdatedCount: 0 };
  }

  /**
   * Optional hook stamping MJ correlation metadata (`MJThreadID` / `MJMessageID`) onto
   * source message(s) (e.g. Microsoft Graph `openTypeExtension`). Defaults to a safe no-op.
   */
  public async WriteSourceCorrelationMetadata(
    _ctx: InboxChannelProviderContext,
    _input: InboxSourceCorrelationInput,
  ): Promise<InboxSourceCorrelationResult> {
    return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
  }

  /**
   * Declarative catalog of provider-specific actions supported by this channel driver
   * (e.g. `outlook.moveToFolder`, `outlook.setFlag`, `teams.addReaction`).
   */
  public GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return [];
  }

  /**
   * Resolve a provider-specific action descriptor by portable {@link ProviderActionSemanticAlias}.
   */
  public ResolveActionKeyBySemanticAlias(
    alias: ProviderActionSemanticAlias,
  ): ProviderActionDescriptor | null {
    const found = this.GetDeclaredActions().find((a) => a.SemanticAlias === alias);
    return found ?? null;
  }

  /**
   * Optional live read-through hydration hook for `NoCache` providers. Fetches message bodies on
   * demand from the authoritative source under caller authorization (`ctx.Principal.ContextUser`)
   * strictly for transient interactive rendering — callers MUST NEVER persist hydrated text back
   * to `MJ: Inbox Messages` or `MJ: Inbox Threads`.
   */
  public async HydrateMessageBodies(
    _ctx: InboxChannelProviderContext,
    _input: InboxHydrateMessageBodiesInput,
  ): Promise<Map<string, InboxLiveMessageBody>> {
    return new Map<string, InboxLiveMessageBody>();
  }

  /**
   * Execute a declared provider-specific action (`ActionKey`). Subclasses that declare actions
   * via {@link GetDeclaredActions} override this method to apply mutations against the backing channel.
   */
  public async ExecuteProviderAction(
    _ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support provider action '${input.ActionKey}'.`,
    };
  }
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

  /**
   * Bind an explicit driver instance to a `driverClass` key within this registry instance only
   * (without mutating `MJGlobal.Instance.ClassFactory` or process-global environment variables).
   */
  public RegisterDriver(driverClass: string, driver: BaseInboxChannelProvider): void {
    const key = driverClass.trim();
    if (!key) {
      throw new Error('InboxChannelRegistry.RegisterDriver requires a non-empty driverClass.');
    }
    this.driverCache.set(key, driver);
  }
}

function tryResolveChannelDriverForPolicy(
  driverClass: string | null | undefined,
  registry?: InboxChannelRegistry,
): BaseInboxChannelProvider | null {
  const trimmed = driverClass?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    if (registry) {
      return registry.ResolveDriver(trimmed);
    }
    return (
      MJGlobal.Instance.ClassFactory.CreateInstance<BaseInboxChannelProvider>(
        BaseInboxChannelProvider,
        trimmed,
      ) ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Resolve the effective {@link InboxCachePolicy} with strict fail-closed precedence (most
 * restrictive wins across the registered driver capability and `MJ: Inbox Channel Types.CapabilitiesJSON`).
 * Missing drivers, malformed `CapabilitiesJSON`, or unrecognized `CachePolicy` values ALWAYS
 * fail closed to `'NoCache'`.
 */
export function ResolveEffectiveInboxCachePolicy(input: {
  ChannelType?: { DriverClass?: string | null; CapabilitiesJSON?: string | null } | null;
  Driver?: Pick<BaseInboxChannelProvider, 'Capabilities'> | null;
  ChannelRegistry?: InboxChannelRegistry;
}): InboxCachePolicy {
  const driver =
    input.Driver ??
    tryResolveChannelDriverForPolicy(input.ChannelType?.DriverClass, input.ChannelRegistry);
  if (!driver || driver.Capabilities?.CachePolicy !== 'EncryptedBodyCache') {
    return 'NoCache';
  }
  // Fail closed: BOTH the driver AND MJ: Inbox Channel Types.CapabilitiesJSON must affirmatively
  // declare CachePolicy === 'EncryptedBodyCache'. Absent, empty, malformed, or unrecognized JSON
  // ALWAYS resolves to 'NoCache'.
  const rawCapsJson = input.ChannelType?.CapabilitiesJSON;
  if (typeof rawCapsJson !== 'string' || rawCapsJson.trim().length === 0) {
    return 'NoCache';
  }
  try {
    const parsed: unknown = JSON.parse(rawCapsJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return 'NoCache';
    }
    const declared = (parsed as Record<string, unknown>)['CachePolicy'];
    if (declared !== 'EncryptedBodyCache') {
      return 'NoCache';
    }
  } catch {
    return 'NoCache';
  }
  return 'EncryptedBodyCache';
}

/** Returns true whenever the effective cache policy prohibits persisting body/snippet/preview text. */
export function IsInboxNoCachePolicy(policy: InboxCachePolicy | null | undefined): boolean {
  return policy !== 'EncryptedBodyCache';
}

/**
 * Resolve the effective {@link InboxCachePolicy} for a given `AccountID` by loading its
 * `MJ: Inbox Accounts` and `MJ: Inbox Channel Types` rows. Fails closed to `'NoCache'` on any
 * missing record, query failure, malformed JSON, or unresolved driver.
 */
/**
 * Batch-resolve the effective {@link InboxCachePolicy} for a list of account IDs in at most
 * 2 metadata queries (`MJ: Inbox Accounts` + `MJ: Inbox Channel Types`), avoiding per-account
 * N+1 lookups. Missing, malformed, or unresolved entries fail closed to `'NoCache'`.
 */
export async function ResolveAccountsEffectiveCachePolicies(
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
  accountIds: ReadonlyArray<string>,
  channelRegistry?: InboxChannelRegistry,
): Promise<UUIDMap<InboxCachePolicy>> {
  const out = new UUIDMap<InboxCachePolicy>();
  const uniqueIds = [...new UUIDSet(accountIds.map((id) => id?.trim()).filter((id): id is string => Boolean(id)))];
  if (uniqueIds.length === 0) {
    return out;
  }
  for (const id of uniqueIds) {
    out.Set(id, 'NoCache');
  }
  if (!provider || !user) {
    return out;
  }
  try {
    const lookupUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const rv = RunView.FromMetadataProvider(provider);
    const acctRes = await rv.RunView<Pick<MJInboxAccountEntity, 'ID' | 'ChannelTypeID'>>(
      {
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID', 'ChannelTypeID'],
        ExtraFilter: `ID IN (${uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (!acctRes.Success || acctRes.Results.length === 0) {
      return out;
    }
    const channelTypeIds = [
      ...new UUIDSet(
        acctRes.Results.map((a) => a.ChannelTypeID?.trim()).filter((id): id is string => Boolean(id)),
      ),
    ];
    if (channelTypeIds.length === 0) {
      return out;
    }
    const chRes = await rv.RunView<Pick<MJInboxChannelTypeEntity, 'ID' | 'DriverClass' | 'CapabilitiesJSON'>>(
      {
        EntityName: 'MJ: Inbox Channel Types',
        Fields: ['ID', 'DriverClass', 'CapabilitiesJSON'],
        ExtraFilter: `ID IN (${channelTypeIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (!chRes.Success || chRes.Results.length === 0) {
      return out;
    }
    const channelById = new UUIDMap<Pick<MJInboxChannelTypeEntity, 'ID' | 'DriverClass' | 'CapabilitiesJSON'>>();
    for (const ch of chRes.Results) {
      if (ch.ID) channelById.Set(ch.ID, ch);
    }
    for (const acct of acctRes.Results) {
      if (!acct.ID || !acct.ChannelTypeID) continue;
      const ch = channelById.Get(acct.ChannelTypeID) ?? null;
      const policy = ch
        ? ResolveEffectiveInboxCachePolicy({
            ChannelType: ch,
            ChannelRegistry: channelRegistry,
          })
        : 'NoCache';
      out.Set(acct.ID, policy);
    }
    return out;
  } catch {
    return out;
  }
}

export async function ResolveAccountEffectiveCachePolicy(
  provider: IMetadataProvider | null | undefined,
  user: UserInfo | null | undefined,
  accountId: string | null | undefined,
  channelRegistry?: InboxChannelRegistry,
): Promise<InboxCachePolicy> {
  const normalizedAccountId = accountId?.trim();
  if (!provider || !user || !normalizedAccountId) {
    return 'NoCache';
  }
  const map = await ResolveAccountsEffectiveCachePolicies(
    provider,
    user,
    [normalizedAccountId],
    channelRegistry,
  );
  return map.Get(normalizedAccountId) ?? 'NoCache';
}

function scrubNoCacheAttachmentsArray(rawAttachments: unknown): { Value: unknown; Changed: boolean } {
  if (!Array.isArray(rawAttachments)) {
    return { Value: rawAttachments, Changed: false };
  }
  let changed = false;
  const next = rawAttachments.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return item;
    }
    const obj = item as Record<string, unknown>;
    if (!('ExtractedText' in obj) && !('extractedText' in obj) && !('Text' in obj) && !('text' in obj)) {
      return item;
    }
    changed = true;
    const copy: Record<string, unknown> = { ...obj };
    delete copy['ExtractedText'];
    delete copy['extractedText'];
    delete copy['Text'];
    delete copy['text'];
    return copy;
  });
  return { Value: next, Changed: changed };
}

function scrubNoCacheTriageProvenance(rawProv: unknown): { Value: unknown; Changed: boolean } {
  if (!rawProv || typeof rawProv !== 'object' || Array.isArray(rawProv)) {
    return { Value: rawProv, Changed: false };
  }
  const prov = rawProv as Record<string, unknown>;
  let changed = false;
  const copy: Record<string, unknown> = { ...prov };
  for (const key of ['Reasoning', 'reasoning', 'FollowUp', 'followUp', 'DraftProposal', 'draftProposal', 'Summary', 'summary']) {
    if (key in copy && copy[key] != null) {
      copy[key] = null;
      changed = true;
    }
  }
  if (Array.isArray(copy['SourceManifest']) && copy['SourceManifest'].length > 0) {
    copy['SourceManifest'] = [];
    changed = true;
  }
  return { Value: changed ? copy : rawProv, Changed: changed };
}

function scrubNoCacheMetadataRecord(
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!meta) {
    return meta;
  }
  let changed = false;
  const copy: Record<string, unknown> = { ...meta };
  for (const key of [
    'bodyPreview',
    'BodyPreview',
    'snippet',
    'Snippet',
    'ExtractedText',
    'extractedText',
    'draftSourceManifest',
  ]) {
    if (key in copy) {
      delete copy[key];
      changed = true;
    }
  }
  if ('attachments' in copy) {
    const scrubbed = scrubNoCacheAttachmentsArray(copy['attachments']);
    if (scrubbed.Changed) {
      copy['attachments'] = scrubbed.Value;
      changed = true;
    }
  }
  if ('triageProvenance' in copy) {
    const scrubbedProv = scrubNoCacheTriageProvenance(copy['triageProvenance']);
    if (scrubbedProv.Changed) {
      copy['triageProvenance'] = scrubbedProv.Value;
      changed = true;
    }
  }
  return changed ? copy : meta;
}

/**
 * Scrub cached body previews, extracted attachment text, and triage prose fields from a
 * serialized `MetadataJSON` payload for `NoCache` channels while preserving structural routing keys.
 */
export function ScrubNoCacheMetadataJsonString(
  rawJson: string | null | undefined,
): { Value: string | null; Changed: boolean } {
  if (!rawJson || !rawJson.trim()) {
    return { Value: rawJson ?? null, Changed: false };
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      // Fail closed on structurally invalid legacy metadata on NoCache accounts so unvalidated
      // strings or arrays can never retain unredacted previews or prose.
      return { Value: null, Changed: true };
    }
    const rec = parsed as Record<string, unknown>;
    const scrubbed = scrubNoCacheMetadataRecord(rec);
    if (!scrubbed || scrubbed === rec) {
      return { Value: rawJson, Changed: false };
    }
    return { Value: JSON.stringify(scrubbed), Changed: true };
  } catch {
    // Fail closed on malformed/truncated JSON so legacy corrupted metadata cannot survive scrubbing.
    return { Value: null, Changed: true };
  }
}

/** Shared base helper providing fail-closed audience hashing. */
export abstract class AudienceAwareChannelProviderBase extends BaseInboxChannelProvider {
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

/**
 * R3-H02: Verifies active account sync lease ownership INSIDE the active persistence transaction
 * (row-locking `InboxAccount` via `spInboxAssertAccountSyncLeaseHeld` on DB providers, or checking
 * the injected/in-memory lease verifier), throwing {@link InboxAccountSyncLeaseLostError} on loss
 * so `RunInEntityTransaction` rolls back cleanly with zero stale thread/message writes.
 */
async function assertContextLeaseHeldForPersistence(ctx: InboxChannelProviderContext): Promise<void> {
  if (!ctx.LeaseOwner && !ctx.AssertLeaseHeldInTransaction) {
    return;
  }
  if (ctx.AbortSignal?.aborted) {
    throw new InboxAccountSyncLeaseLostError(ctx.Account.ID, ctx.LeaseOwner ?? 'aborted');
  }
  const held = ctx.AssertLeaseHeldInTransaction
    ? await ctx.AssertLeaseHeldInTransaction()
    : await AssertAccountSyncLeaseHeldInTransaction(
        ctx.Provider,
        ctx.Principal.ContextUser,
        ctx.Account.ID,
        ctx.LeaseOwner!,
      );
  if (!held || ctx.AbortSignal?.aborted) {
    throw new InboxAccountSyncLeaseLostError(ctx.Account.ID, ctx.LeaseOwner ?? 'unknown');
  }
}

function isTransactionalProvider(
  provider: IMetadataProvider | (IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>),
): provider is IMetadataProvider & Required<Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>> {
  return (
    'SupportsEntityTransactions' in provider &&
    provider.SupportsEntityTransactions === true &&
    'BeginEntityTransaction' in provider &&
    typeof provider.BeginEntityTransaction === 'function'
  );
}

async function cleanupOrphanEntity(
  entity: { Delete?: () => Promise<boolean>; LatestResult?: { CompleteMessage?: string } },
  label: string,
): Promise<void> {
  if (typeof entity.Delete !== 'function') {
    return;
  }
  try {
    const deleted = await entity.Delete();
    if (!deleted) {
      LogError(
        `Inbox upsertSyncedMessage failed to clean up orphan ${label}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  } catch (cleanupErr) {
    LogError(
      `Inbox upsertSyncedMessage cleanup threw for orphan ${label}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
    );
  }
}

function escapeSqlLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\[/g, '\\[');
}

/**
 * Merge JSON patch fields into an existing `MetadataJSON` column value safely.
 */
export function MergeInboxMetadataJson(existing: string | null | undefined, patch: Record<string, unknown>): string {
  let base: Record<string, unknown> = {};
  if (existing && existing.trim()) {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      base = {};
    }
  }
  return JSON.stringify({ ...base, ...patch });
}

function readInternetMessageIdFromMetadata(metadataJson: string | null | undefined): string | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { internetMessageId?: unknown }).internetMessageId === 'string'
    ) {
      const val = (parsed as { internetMessageId: string }).internetMessageId.trim();
      return val.length > 0 ? val : null;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fallback dedupe for providers (notably Exchange/Graph without or before ImmutableId) whose
 * message IDs change when a user moves a message between folders. Matches per account on the
 * persisted RFC 5322 `internetMessageId` in `MetadataJSON` and updates `ProviderMessageID`
 * in place so no duplicate row is inserted and archived/read threads never reopen.
 */
async function scrubNoCacheThreadById(
  ctx: InboxChannelProviderContext,
  rv: RunView,
  lookupUser: InboxPrincipalContext['ContextUser'],
  threadId: string,
  preloadedThread?: MJInboxThreadEntity | null,
): Promise<void> {
  let thread = preloadedThread ?? null;
  if (!thread) {
    const thrRes = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'entity_object',
      },
      lookupUser,
    );
    thread = thrRes.Success ? (thrRes.Results[0] ?? null) : null;
    if (!thread) {
      throw new InboxChannelError(
        `Failed to reload NoCache thread '${threadId}' for mandatory scrub: ${thrRes.ErrorMessage ?? 'thread not found'}`,
      );
    }
  }
  if (thread.Snippet == null && thread.TriageSummary == null) {
    return;
  }
  thread.Snippet = null;
  thread.TriageSummary = null;
  const txProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
  const saved = await RunInEntityTransaction(txProvider, async () => {
    await assertContextLeaseHeldForPersistence(ctx);
    return RunInInboxServerWriteScope(
      lookupUser.ID,
      ['MJ: Inbox Threads'],
      () => thread!.Save(),
    );
  });
  if (!saved) {
    throw new InboxChannelError(
      `Failed to persist mandatory NoCache scrub on thread '${thread.ID}': ${thread.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }
}

async function reconcileByInternetMessageId(
  ctx: InboxChannelProviderContext,
  rv: RunView,
  lookupUser: InboxPrincipalContext['ContextUser'],
  internetMessageId: string,
  newProviderMessageId: string,
  isNoCache: boolean = false,
): Promise<string | null> {
  const escapedLiteral = EscapeSQLString(escapeSqlLikePattern(JSON.stringify(internetMessageId)));
  const candidatesRes = await rv.RunView<MJInboxMessageEntity>(
    {
      EntityName: 'MJ: Inbox Messages',
      ExtraFilter:
        `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ` +
        `MetadataJSON LIKE '%${escapedLiteral}%' ESCAPE '\\'`,
      MaxRows: 10,
      ResultType: 'entity_object',
    },
    lookupUser,
  );
  if (!candidatesRes.Success) {
    if (isNoCache) {
      throw new InboxChannelError(
        `Failed to inspect existing NoCache messages by InternetMessageID for account '${ctx.Account.ID}': ${candidatesRes.ErrorMessage || 'RunView failed'}`,
        'Disconnected',
        'Definite',
      );
    }
    return null;
  }
  if (candidatesRes.Results.length === 0) {
    return null;
  }
  const needleLower = internetMessageId.toLowerCase();
  const match = candidatesRes.Results.find(
    (row) => readInternetMessageIdFromMetadata(row.MetadataJSON)?.toLowerCase() === needleLower,
  );
  if (!match) {
    return null;
  }
  const scrubbedMeta = isNoCache
    ? ScrubNoCacheMetadataJsonString(match.MetadataJSON)
    : { Value: match.MetadataJSON ?? null, Changed: false };
  const needsMessageScrub =
    isNoCache &&
    (match.BodyPlainText != null ||
      match.BodyHTML != null ||
      match.CanonicalDigest != null ||
      scrubbedMeta.Changed);
  if (match.ProviderMessageID !== newProviderMessageId || needsMessageScrub) {
    match.ProviderMessageID = newProviderMessageId;
    if (isNoCache) {
      match.BodyPlainText = null;
      match.BodyHTML = null;
      match.CanonicalDigest = null;
      if (scrubbedMeta.Changed) {
        match.MetadataJSON = scrubbedMeta.Value;
      }
    }
    const txProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
    const updated = await RunInEntityTransaction(txProvider, async () => {
      await assertContextLeaseHeldForPersistence(ctx);
      return RunInInboxServerWriteScope(
        ctx.Principal.UserID,
        ['MJ: Inbox Messages'],
        () => match.Save(),
      );
    });
    if (!updated) {
      throw new InboxChannelError(
        `Failed to update moved message '${match.ID}' ProviderMessageID: ${match.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  }
  if (isNoCache && match.ThreadID) {
    await scrubNoCacheThreadById(ctx, rv, lookupUser, match.ThreadID);
  }
  return match.ID;
}

async function loadThreadsByIds(
  rv: RunView,
  lookupUser: InboxPrincipalContext['ContextUser'],
  threadIds: ReadonlyArray<string>,
  throwOnFailure: boolean = false,
): Promise<UUIDMap<MJInboxThreadEntity>> {
  const threadsById = new UUIDMap<MJInboxThreadEntity>();
  if (threadIds.length === 0) {
    return threadsById;
  }
  const inList = threadIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
  const thrRes = await rv.RunView<MJInboxThreadEntity>(
    {
      EntityName: 'MJ: Inbox Threads',
      ExtraFilter: `ID IN (${inList})`,
      IgnoreMaxRows: true,
      ResultType: 'entity_object',
    },
    lookupUser,
  );
  if (!thrRes.Success) {
    if (throwOnFailure) {
      throw new InboxChannelError(
        `Failed to load parent threads during mandatory NoCache reconciliation: ${thrRes.ErrorMessage || 'RunView failed'}`,
        'Disconnected',
        'Definite',
      );
    }
    return threadsById;
  }
  for (const thr of thrRes.Results) {
    threadsById.Set(thr.ID, thr);
  }
  return threadsById;
}

function isPlaceholderProviderThreadId(threadId: string | null | undefined): boolean {
  return !threadId || threadId.startsWith('graph-sent-') || threadId.startsWith('local-thr-');
}

function findBestPlaceholderCandidate(
  candidates: ReadonlyArray<MJInboxMessageEntity>,
  threadsById: UUIDMap<MJInboxThreadEntity>,
  data: {
    ProviderThreadID: string;
    InternetMessageID?: string | null;
    Recipients: InboxRecipient[];
    SentAt?: Date | null;
    ReceivedAt?: Date | null;
  },
  normalizedSubject: string,
  normalizedBody: string,
  bodyDigest: string,
  isNoCache: boolean = false,
): { Row: MJInboxMessageEntity; Thread: MJInboxThreadEntity } | null {
  const syncedMs = (data.SentAt ?? data.ReceivedAt ?? new Date()).getTime();
  const syncedCoreSubject = stripSubjectReplyForwardPrefixes(normalizedSubject);
  const syncedImidLower = data.InternetMessageID?.trim().toLowerCase() || null;
  const scored: Array<{
    Row: MJInboxMessageEntity;
    Thread: MJInboxThreadEntity;
    ExactThread: boolean;
    ExactInternetMessageId: boolean;
    HasStoredBody: boolean;
    DeltaMs: number;
  }> = [];

  for (const row of candidates) {
    const thr = threadsById.Get(row.ThreadID);
    if (!thr) continue;
    const exactThread =
      thr.ProviderThreadID === data.ProviderThreadID ||
      (StripEmailThreadBranchSuffix(thr.ProviderThreadID) ===
        StripEmailThreadBranchSuffix(data.ProviderThreadID) &&
        (IsEmailThreadBranchId(thr.ProviderThreadID) || IsEmailThreadBranchId(data.ProviderThreadID)));
    if (!exactThread && !isPlaceholderProviderThreadId(thr.ProviderThreadID)) continue;
    const storedImidLower = readInternetMessageIdFromMetadata(row.MetadataJSON)?.toLowerCase() || null;
    const exactInternetMessageId = Boolean(syncedImidLower && storedImidLower && storedImidLower === syncedImidLower);
    const storedRecipients = parseStoredRecipients(row.RecipientsJSON);
    if (storedRecipients.length > 0) {
      if (!recipientsMatch(storedRecipients, data.Recipients)) continue;
    } else if (!exactInternetMessageId && row.CanonicalDigest !== bodyDigest) {
      continue;
    }
    const rowTime = row.SentAt ?? row.ReceivedAt;
    const deltaMs = rowTime ? Math.abs(syncedMs - new Date(rowTime).getTime()) : 0;
    if (deltaMs > SENT_RECONCILE_WINDOW_MS) continue;
    if (stripSubjectReplyForwardPrefixes(row.Subject ?? '') !== syncedCoreSubject) continue;
    const hasStoredPlaceholderBody = typeof row.BodyPlainText === 'string' && row.BodyPlainText.trim().length > 0;
    if ((!isNoCache || hasStoredPlaceholderBody) && !sentBodyMatchesPlaceholder(normalizedBody, row.BodyPlainText ?? '')) {
      continue;
    }
    scored.push({
      Row: row,
      Thread: thr,
      ExactThread: exactThread,
      ExactInternetMessageId: exactInternetMessageId,
      HasStoredBody: hasStoredPlaceholderBody,
      DeltaMs: deltaMs,
    });
  }

  if (scored.length === 0) return null;
  const exactImidMatches = scored.filter((c) => c.ExactInternetMessageId);
  if (exactImidMatches.length === 1) {
    return { Row: exactImidMatches[0].Row, Thread: exactImidMatches[0].Thread };
  }
  // M7: On NoCache where the placeholder body was scrubbed, never guess among multiple ambiguous
  // candidates lacking an authoritative InternetMessageID match — leave unreconciled until unique.
  if (isNoCache && scored.some((c) => !c.HasStoredBody) && scored.length > 1) {
    return null;
  }
  scored.sort((a, b) => (a.ExactThread !== b.ExactThread ? (a.ExactThread ? -1 : 1) : a.DeltaMs - b.DeltaMs));
  return { Row: scored[0].Row, Thread: scored[0].Thread };
}

/**
 * Fallback reconciliation for outbound rows left with a `graph-sent-<uuid>` placeholder
 * by a 202-only provider whose sent copy was not visible immediately at send time.
 * Matches by account, conversationId (or placeholder thread), recipients, send-time window,
 * prefix-stripped subject (RE/FW/Fwd), and body starting with the sent text (tolerating
 * quoted reply/forward history appended by Exchange/Graph).
 */
async function reconcileOutboundPlaceholderMessage(
  ctx: InboxChannelProviderContext,
  rv: RunView,
  lookupUser: InboxPrincipalContext['ContextUser'],
  data: {
    ProviderThreadID: string;
    ProviderMessageID: string;
    InternetMessageID?: string | null;
    Recipients: InboxRecipient[];
    BodyHTML?: string | null;
    SentAt?: Date | null;
    ReceivedAt?: Date | null;
  },
  normalizedSubject: string,
  normalizedBody: string,
  bodyDigest: string,
  isNoCache: boolean = false,
): Promise<string | null> {
  const sentinelRes = await rv.RunView<MJInboxMessageEntity>(
    {
      EntityName: 'MJ: Inbox Messages',
      ExtraFilter:
        `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ` +
        `ProviderMessageID LIKE 'graph-sent-%'`,
      // Under NoCache, fetch all placeholder rows without a 25-row truncation cap so ambiguous
      // scrubbed candidates beyond row 25 are never hidden from disambiguation (M7).
      ...(isNoCache ? { IgnoreMaxRows: true } : { MaxRows: 25 }),
      ResultType: 'entity_object',
    },
    lookupUser,
  );
  if (!sentinelRes.Success) {
    if (isNoCache) {
      throw new InboxChannelError(
        `Failed to inspect outbound placeholder messages for NoCache account '${ctx.Account.ID}': ${sentinelRes.ErrorMessage || 'RunView failed'}`,
        'Disconnected',
        'Definite',
      );
    }
    return null;
  }
  if (sentinelRes.Results.length === 0) {
    return null;
  }

  const threadIds = [...new UUIDSet(sentinelRes.Results.map((r) => r.ThreadID).filter(Boolean))];
  const threadsById = await loadThreadsByIds(rv, lookupUser, threadIds, isNoCache);
  const best = findBestPlaceholderCandidate(
    sentinelRes.Results,
    threadsById,
    data,
    normalizedSubject,
    normalizedBody,
    bodyDigest,
    isNoCache,
  );
  if (!best) {
    return null;
  }

  const sentinelMatch = best.Row;
  sentinelMatch.ProviderMessageID = data.ProviderMessageID;
  if (data.InternetMessageID) {
    sentinelMatch.MetadataJSON = MergeInboxMetadataJson(sentinelMatch.MetadataJSON, {
      internetMessageId: data.InternetMessageID,
    });
  }
  if (data.SentAt) sentinelMatch.SentAt = data.SentAt;
  if (isNoCache) {
    sentinelMatch.BodyPlainText = null;
    sentinelMatch.BodyHTML = null;
    sentinelMatch.CanonicalDigest = null;
    const scrubbedMeta = ScrubNoCacheMetadataJsonString(sentinelMatch.MetadataJSON);
    if (scrubbedMeta.Changed) {
      sentinelMatch.MetadataJSON = scrubbedMeta.Value;
    }
  } else if (data.BodyHTML && !sentinelMatch.BodyHTML) {
    sentinelMatch.BodyHTML = data.BodyHTML;
  }
  const sentinelTxProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
  const reconciled = await RunInEntityTransaction(sentinelTxProvider, async () => {
    await assertContextLeaseHeldForPersistence(ctx);
    return RunInInboxServerWriteScope(
      ctx.Principal.UserID,
      ['MJ: Inbox Messages'],
      () => sentinelMatch.Save(),
    );
  });
  if (!reconciled) {
    throw new InboxChannelError(
      `Failed to reconcile sentinel message '${sentinelMatch.ID}': ${sentinelMatch.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }
  const threadNeedsIdReconcile = isPlaceholderProviderThreadId(best.Thread.ProviderThreadID);
  const threadNeedsNoCacheScrub =
    isNoCache && (best.Thread.Snippet != null || best.Thread.TriageSummary != null);
  if (threadNeedsIdReconcile || threadNeedsNoCacheScrub) {
    if (threadNeedsIdReconcile) {
      best.Thread.ProviderThreadID = data.ProviderThreadID;
    }
    if (threadNeedsNoCacheScrub) {
      best.Thread.Snippet = null;
      best.Thread.TriageSummary = null;
    }
    const threadReconciled = await RunInEntityTransaction(sentinelTxProvider, async () => {
      await assertContextLeaseHeldForPersistence(ctx);
      return RunInInboxServerWriteScope(
        lookupUser.ID,
        ['MJ: Inbox Threads'],
        () => best.Thread.Save(),
      );
    });
    if (!threadReconciled) {
      const errMsg = `Inbox reconcileOutboundPlaceholderMessage failed to update thread '${best.Thread.ID}': ${best.Thread.LatestResult?.CompleteMessage ?? 'unknown error'}`;
      if (threadNeedsNoCacheScrub) {
        throw new InboxChannelError(errMsg);
      }
      LogError(errMsg);
    }
  }
  return sentinelMatch.ID;
}

const LEGACY_TEAMS_SUBJECT_PREFIX_RE = /^Teams:\s*/i;
const GENERIC_TEAMS_CHAT_TITLE_RE = /^Teams(?:\s+Group)?\s+Chat$/i;

function isLegacyAutoGeneratedTeamsSubject(subject: string | null | undefined): boolean {
  const trimmed = (subject ?? '').trim();
  if (!trimmed || trimmed === '(No subject)') return true;
  return LEGACY_TEAMS_SUBJECT_PREFIX_RE.test(trimmed) || GENERIC_TEAMS_CHAT_TITLE_RE.test(trimmed);
}

function shouldRefreshTeamsThreadSubject(
  currentSubject: string | null | undefined,
  candidateSubject: string,
  driverClass: string,
  sourceChannelKind: MJInboxMessageEntity['SourceChannelKind'] | undefined,
  authoritativeSubject: boolean | undefined,
): boolean {
  if (
    driverClass !== 'TeamsDelegatedChat' &&
    driverClass !== 'TeamsDelegatedChannels' &&
    sourceChannelKind !== 'Teams'
  ) {
    return false;
  }
  const nextTrimmed = candidateSubject.trim();
  if (!nextTrimmed || isLegacyAutoGeneratedTeamsSubject(nextTrimmed)) {
    return false;
  }
  const currentTrimmed = (currentSubject ?? '').trim();
  if (currentTrimmed === nextTrimmed) {
    return false;
  }
  return isLegacyAutoGeneratedTeamsSubject(currentTrimmed) || Boolean(authoritativeSubject);
}

function extractTeamsReadWatermarkMsFromMetadata(metadataJson: string | null | undefined): number | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const raw = (parsed as { teamsReadWatermark?: unknown }).teamsReadWatermark;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

function extractTeamsEffectiveWatermarkMsFromMetadata(metadataJson: string | null | undefined): number | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as { teamsReadWatermark?: unknown; teamsOutboundReadWatermark?: unknown };
    const rawMs = typeof obj.teamsReadWatermark === 'string' ? Date.parse(obj.teamsReadWatermark) : Number.NaN;
    const outMs =
      typeof obj.teamsOutboundReadWatermark === 'string'
        ? Date.parse(obj.teamsOutboundReadWatermark)
        : Number.NaN;
    const hasRaw = Number.isFinite(rawMs);
    const hasOut = Number.isFinite(outMs);
    if (hasRaw && hasOut) return Math.max(rawMs, outMs);
    if (hasRaw) return rawMs;
    if (hasOut) return outMs;
    return null;
  } catch {
    return null;
  }
}

/**
 * Recalculate `MJ: Inbox Threads.UnreadCount` and `IsRead` strictly from persisted non-draft
 * messages without re-running triage, re-running rules, or reopening archived/snoozed threads.
 */
async function recalculateThreadReadStateFromMessages(
  ctx: InboxChannelProviderContext,
  rv: RunView,
  lookupUser: UserInfo,
  threadId: string,
  preloadedThread?: MJInboxThreadEntity | null,
): Promise<boolean> {
  if (HasPendingLocalReadStatePush(threadId)) {
    return false;
  }
  const msgsRes = await rv.RunView<{
    ID: string;
    IsRead?: boolean;
    IsDraft?: boolean;
    OutboxState?: MJInboxMessageEntity['OutboxState'];
    Direction?: MJInboxMessageEntity['Direction'];
  }>(
    {
      EntityName: 'MJ: Inbox Messages',
      Fields: ['ID', 'IsRead', 'IsDraft', 'OutboxState', 'Direction'],
      ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
      IgnoreMaxRows: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    lookupUser,
  );
  if (!msgsRes.Success) {
    return false;
  }
  const unreadCount = msgsRes.Results.filter(
    (m) =>
      !m.IsDraft &&
      m.OutboxState !== 'Cancelled' &&
      m.OutboxState !== 'Failed' &&
      m.Direction !== 'Outbound' &&
      !m.IsRead,
  ).length;
  const nextIsRead = unreadCount === 0;

  let thread = preloadedThread ?? null;
  if (!thread) {
    const thrRes = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `ID = '${EscapeSQLString(threadId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      lookupUser,
    );
    thread = thrRes.Success ? (thrRes.Results[0] ?? null) : null;
  }
  if (!thread) {
    return false;
  }
  if (thread.UnreadCount === unreadCount && Boolean(thread.IsRead) === nextIsRead) {
    return false;
  }
  thread.UnreadCount = unreadCount;
  thread.IsRead = nextIsRead;
  const txProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
  const saved = await RunInEntityTransaction(txProvider, async () => {
    await assertContextLeaseHeldForPersistence(ctx);
    return RunInInboxServerWriteScope(lookupUser.ID, ['MJ: Inbox Threads'], () => thread.Save());
  });
  if (!saved) {
    LogError(
      `Inbox failed to persist recalculated read state for thread '${threadId}': ${SanitizeInboxSyncErrorMessage(thread.LatestResult?.CompleteMessage ?? 'unknown error')}`,
    );
    return false;
  }
  return true;
}

/** Provider-reported read-state update for an already-ingested message. */
export interface InboxMessageReadStateUpdate {
  ProviderMessageID: string;
  IsRead: boolean;
}

/**
 * Reconcile provider-reported read/unread state changes onto already-ingested `MJ: Inbox Messages`
 * rows and recalculate parent thread `UnreadCount` / `IsRead` without re-running triage, rules,
 * or reopening archived threads. Skips any thread with an in-flight local read push.
 */
export async function ReconcileExistingMessagesReadState(
  ctx: InboxChannelProviderContext,
  updates: ReadonlyArray<InboxMessageReadStateUpdate>,
): Promise<{ UpdatedMessageCount: number; UpdatedThreadCount: number; FailedCount: number; ErrorMessage?: string }> {
  const byProviderMsgId = new Map<string, boolean>();
  for (const u of updates) {
    const id = u.ProviderMessageID?.trim();
    if (id) {
      byProviderMsgId.set(id, Boolean(u.IsRead));
    }
  }
  if (byProviderMsgId.size === 0) {
    return { UpdatedMessageCount: 0, UpdatedThreadCount: 0, FailedCount: 0 };
  }

  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
  const lookupUser = isOrgShared
    ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
    : ctx.Principal.ContextUser;
  const txProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;

  const allProviderIds = [...byProviderMsgId.keys()];
  const affectedThreadIds = new UUIDSet();
  let updatedMessageCount = 0;
  let failedCount = 0;
  let firstErrorMessage: string | undefined;

  for (let i = 0; i < allProviderIds.length; i += READ_STATE_RECONCILE_IN_CHUNK_SIZE) {
    const chunk = allProviderIds.slice(i, i + READ_STATE_RECONCILE_IN_CHUNK_SIZE);
    const idClause =
      chunk.length === 1
        ? `ProviderMessageID = '${EscapeSQLString(chunk[0])}'`
        : `ProviderMessageID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
    const existingRes = await rv.RunView<{
      ID: string;
      ThreadID?: string;
      ProviderMessageID: string;
      IsRead?: boolean;
      IsDraft?: boolean;
      Direction?: MJInboxMessageEntity['Direction'];
    }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID', 'ThreadID', 'ProviderMessageID', 'IsRead', 'IsDraft', 'Direction'],
        ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ${idClause}`,
        IgnoreMaxRows: true,
        BypassCache: true,
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (!existingRes.Success) {
      failedCount++;
      if (!firstErrorMessage) {
        firstErrorMessage = SanitizeInboxSyncErrorMessage(
          existingRes.ErrorMessage || 'Failed to query existing Inbox messages for read-state reconciliation.',
        );
      }
      continue;
    }

    for (const row of existingRes.Results) {
      if (!row.ProviderMessageID || !byProviderMsgId.has(row.ProviderMessageID)) continue;
      if (row.IsDraft || row.Direction === 'Outbound') continue;
      if (HasPendingLocalReadStatePush(row.ThreadID)) continue;

      const nextIsRead = byProviderMsgId.get(row.ProviderMessageID)!;
      if (Boolean(row.IsRead) === nextIsRead) continue;

      const msgRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ID = '${EscapeSQLString(row.ID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        lookupUser,
      );
      if (!msgRes.Success) {
        failedCount++;
        if (!firstErrorMessage) {
          firstErrorMessage = SanitizeInboxSyncErrorMessage(
            msgRes.ErrorMessage || `Failed to load Inbox message '${row.ID}' for read-state reconciliation.`,
          );
        }
        continue;
      }
      const msgEntity = msgRes.Results[0];
      if (!msgEntity) continue;
      msgEntity.IsRead = nextIsRead;
      // R4-H01: Fence read-state reconciliation writes inside an entity transaction asserting active lease ownership.
      const saved = await RunInEntityTransaction(txProvider, async () => {
        await assertContextLeaseHeldForPersistence(ctx);
        return RunInInboxServerWriteScope(
          ctx.Principal.UserID,
          ['MJ: Inbox Messages'],
          () => msgEntity.Save(),
        );
      });
      if (!saved) {
        failedCount++;
        const safeErr = SanitizeInboxSyncErrorMessage(msgEntity.LatestResult?.CompleteMessage ?? 'unknown error');
        if (!firstErrorMessage) {
          firstErrorMessage = `Failed to reconcile read state for message '${row.ID}': ${safeErr}`;
        }
        LogError(`Inbox failed to reconcile IsRead for message '${row.ID}': ${safeErr}`);
        continue;
      }
      updatedMessageCount++;
      if (row.ThreadID) {
        affectedThreadIds.Add(row.ThreadID);
      }
    }
  }

  let updatedThreadCount = 0;
  for (const threadId of affectedThreadIds) {
    if (await recalculateThreadReadStateFromMessages(ctx, rv, lookupUser, threadId)) {
      updatedThreadCount++;
    }
  }
  return {
    UpdatedMessageCount: updatedMessageCount,
    UpdatedThreadCount: updatedThreadCount,
    FailedCount: failedCount,
    ...(firstErrorMessage ? { ErrorMessage: firstErrorMessage } : {}),
  };
}

/**
 * Preserve MJ-recorded user attribution on an Org Shared mailbox when a subsequent sync
 * refetches the same mailbox-level `OwnerReactionType` (preventing sync from replacing the
 * user's entry with the shared mailbox address and causing duplicate/stuck pills).
 */
export function ReconcileSharedMailboxReactionsOnSync(
  existingMetadataJson: string | null,
  extraMeta: Record<string, unknown>,
  isOrgShared: boolean,
  mailboxAddress: string | null | undefined,
): Record<string, unknown> {
  if (!isOrgShared || !Array.isArray(extraMeta['reactions']) || !existingMetadataJson?.trim()) {
    return extraMeta;
  }
  let prevReactions: InboxMessageReaction[] = [];
  try {
    const parsed = JSON.parse(existingMetadataJson) as { reactions?: InboxMessageReaction[] };
    if (Array.isArray(parsed.reactions)) {
      prevReactions = parsed.reactions;
    }
  } catch {
    return extraMeta;
  }
  if (prevReactions.length === 0) {
    return extraMeta;
  }
  const mailboxLower = (mailboxAddress ?? '').trim().toLowerCase();
  const synced = extraMeta['reactions'] as InboxMessageReaction[];
  const reconciled = synced.map((item) => {
    const onlyMailboxUser =
      item.Users.length === 1 &&
      mailboxLower.length > 0 &&
      ((item.Users[0]?.Email ?? '').trim().toLowerCase() === mailboxLower ||
        item.Users[0]?.Name.trim().toLowerCase() === mailboxLower);
    if (!onlyMailboxUser) {
      return item;
    }
    const prevMatch = prevReactions.find(
      (p) =>
        p.ReactionType.trim().toLowerCase() === item.ReactionType.trim().toLowerCase() &&
        p.Users.length > 0,
    );
    if (!prevMatch) {
      return item;
    }
    return {
      ...item,
      Count: prevMatch.Users.length,
      Users: prevMatch.Users.map((u) => ({ ...u })),
      ReactedByMe: false,
    };
  });
  return { ...extraMeta, reactions: reconciled };
}

/** Shared persistence helper for upserting synced messages into `MJ: Inbox Threads` & `MJ: Inbox Messages`. */
export async function UpsertSyncedMessage(
  ctx: Parameters<typeof upsertSyncedMessage>[0],
  data: Parameters<typeof upsertSyncedMessage>[1],
  syncBatchMemo?: Parameters<typeof upsertSyncedMessage>[2],
  txHooks?: Parameters<typeof upsertSyncedMessage>[3],
): ReturnType<typeof upsertSyncedMessage> {
  return upsertSyncedMessage(ctx, data, syncBatchMemo, txHooks);
}

async function upsertSyncedMessage(
  ctx: InboxChannelProviderContext,
  data: {
    ProviderThreadID: string;
    ProviderMessageID: string;
    InternetMessageID?: string | null;
    SourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'];
    Direction: MJInboxMessageEntity['Direction'];
    AuthoredBy?: MJInboxMessageEntity['AuthoredBy'];
    SenderName?: string | null;
    SenderAddress?: string | null;
    Recipients: InboxRecipient[];
    Subject: string;
    /** When true (e.g., an explicit Teams chat topic), allows re-sync to refresh an existing thread subject. */
    AuthoritativeSubject?: boolean;
    BodyPlainText: string;
    BodyHTML?: string | null;
    Attachments?: ReadonlyArray<PersistedInboxAttachmentMetadata>;
    SentAt?: Date | null;
    ReceivedAt?: Date | null;
    IsRead?: boolean;
    /** False when the source provider omits read state; prevents overwriting local read state on re-sync. */
    HasExplicitReadState?: boolean;
    /** For Teams, allows true->false transition only when viewpoint.lastMessageReadDateTime moved strictly backward. */
    TeamsReadWatermarkMs?: number | null;
    /** Raw Graph viewpoint watermark (distinct from synthetic outbound promotion) for locked override checks. */
    TeamsRawWatermarkMs?: number | null;
    /** Latest confirmed outbound message observed for this Teams chat for locked override checks. */
    TeamsLatestConfirmedOutbound?: { ID: string | null; TimestampMs: number } | null;
    /** Native Google Chat `spaceReadState.lastReadTime` observed on this sync for manual unread override checks. */
    GoogleChatSpaceReadWatermarkIso?: string | null;
    /** Native Google Chat `threadReadState.lastReadTime` observed on this sync for manual unread override checks. */
    GoogleChatThreadReadWatermarkIso?: string | null;
    IsArchived?: boolean;
    IsDeleted?: boolean;
    /**
     * When true, `Direction === 'Outbound'` comes from a source-verified sent signal (e.g. Teams
     * Entra ID identity, Gmail `SENT` label, or Exchange Sent Items folder) rather than an unverified
     * `From` header match, making it safe to clear thread unread state when newest.
     */
    OutboundVerified?: boolean;
    ExtraMetadata?: Record<string, unknown>;
    /** Optional insert-time trust classification (prevents brief default `'Trusted'` window on inbound rows). */
    TrustState?: MJInboxMessageEntity['TrustState'];
    /** Optional insert-time sanitizer status (prevents brief default `'Clean'` window on inbound rows). */
    SanitizerStatus?: MJInboxMessageEntity['SanitizerStatus'];
    /** Optional insert-time serialized Tier-0 sanitizer summary JSON. */
    SanitizerSummaryJSON?: MJInboxMessageEntity['SanitizerSummaryJSON'];
    /** Optional insert-time serialized rule/policy evaluation JSON. */
    RuleEvaluationJSON?: MJInboxMessageEntity['RuleEvaluationJSON'];
    /** When explicitly provided (e.g. tenant-aware Teams chat membership), overrides domain-only external inference. */
    AuthoritativeIsExternal?: boolean;
    /** Optional external participants list to persist in `MJ: Inbox Threads.ExternalParticipantsJSON`. */
    ThreadExternalParticipants?: ReadonlyArray<InboxRecipient>;
    SkipDedupeCheck?: boolean;
  },
  syncBatchMemo?: { ReclassifiedEmailThreadIds: Set<string> },
  txHooks?: {
    BeforePersist?: () => Promise<'allow' | 'skip'>;
    AfterPersist?: () => Promise<void>;
  },
): Promise<{
  CreatedThread: boolean;
  CreatedMessage: boolean;
  MessageID?: string;
  ThreadID?: string;
  WokeSnoozedThread?: boolean;
  Skipped?: boolean;
}> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
  const lookupUser = isOrgShared
    ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
    : ctx.Principal.ContextUser;
  const recordOwnerUserId = isOrgShared
    ? (ctx.Account.OwnerUserID ?? lookupUser.ID)
    : ctx.Principal.UserID;

  const normalizedSubject = NormalizeCanonicalText(data.Subject);
  const threadSubject = TruncateToEntityFieldMaxLength(
    ctx.Provider,
    'MJ: Inbox Threads',
    'Subject',
    normalizedSubject,
    DEFAULT_SUBJECT_MAX_LENGTH,
  );
  const isTeamsChannel =
    ctx.ChannelType.DriverClass === 'TeamsDelegatedChat' ||
    ctx.ChannelType.DriverClass === 'TeamsDelegatedChannels' ||
    data.SourceChannelKind === 'Teams';

  const isVerifiedOutbound = data.Direction === 'Outbound' && data.OutboundVerified !== false;
  const effectiveIsRead = isVerifiedOutbound ? true : Boolean(data.IsRead);

  const effectiveCachePolicy = ResolveEffectiveInboxCachePolicy({
    ChannelType: ctx.ChannelType,
    Driver: ctx.ChannelDriver,
  });
  const isNoCache = IsInboxNoCachePolicy(effectiveCachePolicy);
  const safeExtraMetadata = isNoCache ? scrubNoCacheMetadataRecord(data.ExtraMetadata) : data.ExtraMetadata;

  const normalizedBody = NormalizeCanonicalText(data.BodyPlainText);
  const rawSnippetSource = isNoCache
    ? ''
    : normalizedBody.trim().length > 0
      ? normalizedBody
      : data.Attachments && data.Attachments.length > 0
        ? data.Attachments.length === 1
          ? `Attachment: ${data.Attachments[0]!.FileName}`
          : `${data.Attachments.length} attachments: ${data.Attachments[0]!.FileName}`
        : '';
  const threadSnippet: string | null = isNoCache
    ? null
    : TruncateToEntityFieldMaxLength(
        ctx.Provider,
        'MJ: Inbox Threads',
        'Snippet',
        rawSnippetSource.slice(0, DEFAULT_SNIPPET_PREVIEW_LENGTH),
        DEFAULT_SNIPPET_PREVIEW_LENGTH,
      );
  const bodyDigest = ComputeCanonicalDigest(normalizedBody, ctx.HmacSecret);
  const persistedBodyPlainText: string | null = isNoCache ? null : normalizedBody;
  const persistedBodyHtml: string | null = isNoCache ? null : (data.BodyHTML ?? null);
  const persistedCanonicalDigest: string | null = isNoCache ? null : bodyDigest;

  if (!data.SkipDedupeCheck) {
    const existingMsgRes = await rv.RunView<{
      ID: string;
      ThreadID?: string;
      ProviderMessageID: string;
      Direction?: MJInboxMessageEntity['Direction'];
      IsRead?: boolean;
      BodyPlainText?: string | null;
      BodyHTML?: string | null;
      CanonicalDigest?: string | null;
      AttachmentsJSON?: string | null;
      SenderAddress?: string | null;
      RecipientsJSON?: string | null;
      MetadataJSON?: string | null;
    }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: [
          'ID',
          'ThreadID',
          'ProviderMessageID',
          'Direction',
          'IsRead',
          'BodyPlainText',
          'BodyHTML',
          'CanonicalDigest',
          'AttachmentsJSON',
          'SenderAddress',
          'RecipientsJSON',
          'MetadataJSON',
        ],
        ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderMessageID = '${EscapeSQLString(data.ProviderMessageID)}'`,
        MaxRows: 10,
        ResultType: 'simple',
      },
      lookupUser,
    );
    const existingExact = existingMsgRes.Success
      ? existingMsgRes.Results.find((row) => row.ProviderMessageID === data.ProviderMessageID)
      : undefined;
    if (existingExact) {
      const needsAttachmentBackfill =
        Boolean(data.Attachments && data.Attachments.length > 0) &&
        (!existingExact.AttachmentsJSON || existingExact.AttachmentsJSON.trim() === '' || existingExact.AttachmentsJSON.trim() === '[]');
      const needsDirectionBackfill =
        isVerifiedOutbound &&
        (existingExact.Direction !== 'Outbound' || existingExact.IsRead === false);
      const existingBodyHasAttachmentTag =
        !isNoCache &&
        typeof existingExact.BodyPlainText === 'string' &&
        existingExact.BodyPlainText.toLowerCase().includes('<attachment');
      const needsBodyPlainTextBackfill =
        !isNoCache &&
        existingBodyHasAttachmentTag &&
        normalizedBody !== existingExact.BodyPlainText;
      const needsBodyHtmlBackfill =
        !isNoCache &&
        typeof existingExact.BodyHTML === 'string' &&
        (existingExact.BodyHTML.toLowerCase().includes('<attachment') ||
          existingExact.BodyHTML.toLowerCase().includes('/hostedcontents/')) &&
        data.BodyHTML !== undefined &&
        data.BodyHTML !== existingExact.BodyHTML;
      const needsNoCacheBodyScrub =
        isNoCache &&
        (existingExact.BodyPlainText != null ||
          existingExact.BodyHTML != null ||
          existingExact.CanonicalDigest != null);
      const scrubbedExistingMeta = isNoCache
        ? ScrubNoCacheMetadataJsonString(existingExact.MetadataJSON)
        : { Value: existingExact.MetadataJSON ?? null, Changed: false };
      const prevAddr = (existingExact.SenderAddress ?? '').trim();
      const nextAddr = (data.SenderAddress ?? '').trim();
      const needsSenderBackfill =
        (IsUuidIdentifier(prevAddr) || !prevAddr) &&
        nextAddr !== prevAddr &&
        !IsUuidIdentifier(nextAddr);
      const nextExtraMeta = safeExtraMetadata && Object.keys(safeExtraMetadata).length > 0
        ? ReconcileSharedMailboxReactionsOnSync(scrubbedExistingMeta.Value, safeExtraMetadata, isOrgShared, ctx.Account.AddressOrHandle)
        : null;
      const mergedMetaCandidate = nextExtraMeta
        ? MergeInboxMetadataJson(scrubbedExistingMeta.Value, nextExtraMeta)
        : scrubbedExistingMeta.Changed
          ? scrubbedExistingMeta.Value
          : null;
      const needsMetaBackfill =
        scrubbedExistingMeta.Changed ||
        (mergedMetaCandidate !== null && mergedMetaCandidate !== (existingExact.MetadataJSON ?? ''));
      const effectiveChannelKind = data.SourceChannelKind ?? DeriveSourceChannelKind(ctx.ChannelType);
      const isEmailNonAuthoritative =
        !isTeamsChannel &&
        data.AuthoritativeIsExternal === undefined &&
        effectiveChannelKind === 'Email';
      const reclassifiedEmailRecipients =
        isEmailNonAuthoritative && data.Recipients.length > 0
          ? ReclassifyRecipientsFromAddresses(data.Recipients, ctx.InternalDomains ?? [])
          : data.Recipients;
      const nextRecipientsJson = JSON.stringify(reclassifiedEmailRecipients);
      const needsEmailRecipientsReclassify = (() => {
        if (!isEmailNonAuthoritative || reclassifiedEmailRecipients.length === 0) {
          return false;
        }
        const stored = parseStoredRecipients(existingExact.RecipientsJSON);
        if (stored.length !== reclassifiedEmailRecipients.length) {
          return stored.length === 0;
        }
        return stored.some((prev, idx) => {
          const next = reclassifiedEmailRecipients[idx];
          return (
            !next ||
            prev.Address.trim().toLowerCase() !== next.Address.trim().toLowerCase() ||
            Boolean(prev.IsExternal) !== Boolean(next.IsExternal)
          );
        });
      })();
      const needsRecipientsBackfill =
        needsEmailRecipientsReclassify ||
        (data.SourceChannelKind === 'Teams' &&
          data.Recipients.length > 0 &&
          nextRecipientsJson !== (existingExact.RecipientsJSON ?? ''));

      const prevTeamsWatermarkMs = isTeamsChannel
        ? extractTeamsReadWatermarkMsFromMetadata(existingExact.MetadataJSON ?? null)
        : null;
      const teamsWatermarkMovedForward =
        prevTeamsWatermarkMs === null ||
        (typeof data.TeamsReadWatermarkMs === 'number' &&
          Number.isFinite(data.TeamsReadWatermarkMs) &&
          data.TeamsReadWatermarkMs > prevTeamsWatermarkMs);
      const teamsWatermarkMovedBackward =
        isTeamsChannel &&
        prevTeamsWatermarkMs !== null &&
        typeof data.TeamsReadWatermarkMs === 'number' &&
        Number.isFinite(data.TeamsReadWatermarkMs) &&
        data.TeamsReadWatermarkMs < prevTeamsWatermarkMs;

      const providerReadTarget = data.IsRead !== undefined ? Boolean(data.IsRead) : undefined;
      const canReconcileReadState =
        providerReadTarget !== undefined &&
        data.HasExplicitReadState !== false &&
        data.Direction !== 'Outbound' &&
        existingExact.Direction !== 'Outbound' &&
        !HasPendingLocalReadStatePush(existingExact.ThreadID) &&
        (!isTeamsChannel ||
          (providerReadTarget === true && teamsWatermarkMovedForward) ||
          (providerReadTarget === false && teamsWatermarkMovedBackward));
      const needsReadStateUpdate =
        canReconcileReadState && Boolean(existingExact.IsRead) !== providerReadTarget;

      let readStateUpdated = false;
      if (
        needsAttachmentBackfill ||
        needsDirectionBackfill ||
        needsBodyPlainTextBackfill ||
        needsBodyHtmlBackfill ||
        needsNoCacheBodyScrub ||
        needsSenderBackfill ||
        needsMetaBackfill ||
        needsRecipientsBackfill ||
        needsReadStateUpdate
      ) {
        // Astra R7-M14: Route provider metadata backfill through the same per-(database, messageId)
        // lock + optional SQL row lock used by InboxService so concurrent automation reservations,
        // escalation claims, or reactions committed between reads are NEVER erased!
        await WithInboxMessageMetadataLock(ctx.Provider, existingExact.ID, () =>
          RunInOptionalInboxMessageMetadataTx(ctx.Provider, async () => {
            if (ctx.OnBeforeExistingMessagePersistForTest) {
              await ctx.OnBeforeExistingMessagePersistForTest(existingExact.ID);
            }
            // R4-H01: Fence existing-message updates inside the active DB transaction so a stale worker
            // suspended across lease replacement rolls back with ZERO stale writes.
            await assertContextLeaseHeldForPersistence(ctx);
            const existingEntityRes = await rv.RunView<MJInboxMessageEntity>(
              {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `ID = '${EscapeSQLString(existingExact.ID)}'`,
                MaxRows: 1,
                BypassCache: true,
                ResultType: 'entity_object',
              },
              lookupUser,
            );
            const requiresMandatoryNoCacheMessageScrub =
              isNoCache && (needsNoCacheBodyScrub || scrubbedExistingMeta.Changed);
            const existingEntity = existingEntityRes.Success ? existingEntityRes.Results[0] : undefined;
            if (!existingEntity) {
              if (requiresMandatoryNoCacheMessageScrub) {
                throw new InboxChannelError(
                  `Failed to reload NoCache message '${existingExact.ID}' for mandatory scrub: ${existingEntityRes.ErrorMessage ?? 'record not found'}`,
                );
              }
              return;
            }
            if (needsAttachmentBackfill && data.Attachments) {
              existingEntity.AttachmentsJSON = JSON.stringify(data.Attachments);
            }
            if (needsDirectionBackfill) {
              existingEntity.Direction = 'Outbound';
              existingEntity.IsRead = true;
              existingEntity.OutboxState = 'Sent';
              existingEntity.AuthoredBy = data.AuthoredBy ?? 'Human';
            }
            if (needsNoCacheBodyScrub) {
              existingEntity.BodyPlainText = null;
              existingEntity.BodyHTML = null;
              existingEntity.CanonicalDigest = null;
            } else {
              if (needsBodyPlainTextBackfill) {
                existingEntity.BodyPlainText = normalizedBody;
                existingEntity.CanonicalDigest = bodyDigest;
              }
              if (needsBodyHtmlBackfill) {
                existingEntity.BodyHTML = data.BodyHTML ?? null;
              }
            }
            if (needsSenderBackfill) {
              existingEntity.SenderAddress = nextAddr || null;
            }
            if (needsRecipientsBackfill) {
              existingEntity.RecipientsJSON = nextRecipientsJson;
            }
            let freshMetaForLock: string | null | undefined;
            const loadFreshMetaOnce = async (): Promise<string | null> => {
              if (freshMetaForLock === undefined) {
                freshMetaForLock = await LockFreshInboxMessageMetadataJson(
                  ctx.Provider,
                  lookupUser,
                  existingEntity,
                  false,
                );
              }
              return freshMetaForLock;
            };
            if (needsMetaBackfill) {
              const freshMeta = await loadFreshMetaOnce();
              const baseMeta = isNoCache ? ScrubNoCacheMetadataJsonString(freshMeta).Value : freshMeta;
              existingEntity.MetadataJSON = nextExtraMeta
                ? MergeInboxMetadataJson(baseMeta, nextExtraMeta)
                : baseMeta;
            }
            let appliedReadStateUpdate = false;
            if (needsReadStateUpdate && providerReadTarget !== undefined && !needsDirectionBackfill) {
              let blockedByFreshOverride = false;
              if (isTeamsChannel && providerReadTarget === true) {
                const freshMeta = await loadFreshMetaOnce();
                const freshOverride = ExtractTeamsUnreadOverrideFromMetadata(freshMeta);
                if (
                  IsTeamsUnreadOverrideActive(
                    freshOverride,
                    data.TeamsRawWatermarkMs ?? null,
                    data.TeamsLatestConfirmedOutbound ?? null,
                  )
                ) {
                  blockedByFreshOverride = true;
                }
              } else if (ctx.ChannelType.DriverClass === 'GoogleChat' && providerReadTarget === true) {
                const freshMeta = await loadFreshMetaOnce();
                const freshGChatOverride = ExtractGoogleChatManualUnreadOverride(freshMeta);
                if (freshGChatOverride) {
                  let isThreadReply = false;
                  try {
                    const parsedMeta = freshMeta ? (JSON.parse(freshMeta) as Record<string, unknown>) : null;
                    isThreadReply = parsedMeta?.['gchatThreadReply'] === true;
                  } catch {
                    isThreadReply = false;
                  }
                  const active = IsGoogleChatManualUnreadOverrideActive({
                    Override: freshGChatOverride,
                    SpaceWatermarkIso: data.GoogleChatSpaceReadWatermarkIso ?? null,
                    ThreadWatermarkIso: data.GoogleChatThreadReadWatermarkIso ?? null,
                    IsThreadReply: isThreadReply,
                  });
                  if (active) {
                    blockedByFreshOverride = true;
                  } else {
                    // Watermark genuinely advanced past override baseline — retire override marker.
                    try {
                      const parsed = existingEntity.MetadataJSON
                        ? (JSON.parse(existingEntity.MetadataJSON) as Record<string, unknown>)
                        : {};
                      delete parsed['gchatManualUnreadOverride'];
                      existingEntity.MetadataJSON = JSON.stringify(parsed);
                    } catch {
                      // Non-fatal metadata cleanup
                    }
                  }
                }
              }
              if (!blockedByFreshOverride) {
                existingEntity.IsRead = providerReadTarget;
                appliedReadStateUpdate = true;
              }
            }
            const saved = await RunInInboxServerWriteScope(
              ctx.Principal.UserID,
              ['MJ: Inbox Messages'],
              () => existingEntity.Save(),
            );
            if (!saved && requiresMandatoryNoCacheMessageScrub) {
              throw new InboxChannelError(
                `Failed to persist mandatory NoCache scrub on message '${existingExact.ID}': ${existingEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
              );
            }
            if (saved && appliedReadStateUpdate) {
              readStateUpdated = true;
            }
          }),
        );
      }
      // M3: Avoid N+1 queries on every unchanged existing email message during incremental sync:
      // only recompute thread-level IsExternalAudience when RecipientsJSON actually changed,
      // and memoize by ThreadID within a sync batch so multi-message threads recompute once.
      const emailThreadKey = existingExact.ThreadID ? existingExact.ThreadID.trim().toLowerCase() : '';
      const shouldRecomputeEmailThreadExternal =
        isEmailNonAuthoritative &&
        needsEmailRecipientsReclassify &&
        Boolean(emailThreadKey) &&
        !syncBatchMemo?.ReclassifiedEmailThreadIds.has(emailThreadKey);
      const needsThreadCheck =
        isNoCache ||
        Boolean(data.IsDeleted) ||
        data.AuthoritativeIsExternal !== undefined ||
        isTeamsChannel ||
        needsDirectionBackfill ||
        needsBodyPlainTextBackfill ||
        shouldRecomputeEmailThreadExternal ||
        (needsAttachmentBackfill && existingBodyHasAttachmentTag);
      let existingThr: MJInboxThreadEntity | undefined;
      if (needsThreadCheck && existingExact.ThreadID) {
        const existingThrRes = await rv.RunView<MJInboxThreadEntity>(
          {
            EntityName: 'MJ: Inbox Threads',
            ExtraFilter: `ID = '${EscapeSQLString(existingExact.ThreadID)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
          },
          lookupUser,
        );
        existingThr = existingThrRes.Success ? existingThrRes.Results[0] : undefined;
        if (isNoCache && !existingThr) {
          throw new InboxChannelError(
            `Failed to reload NoCache thread '${existingExact.ThreadID}' for mandatory scrub: ${existingThrRes.ErrorMessage ?? 'record not found'}`,
          );
        }
        if (existingThr) {
          let threadChanged = false;
          let requiresMandatoryNoCacheThreadScrub = false;
          if (data.IsDeleted && existingThr.Status !== 'Trash' && (existingThr.MessageCount ?? 0) <= 1) {
            existingThr.Status = 'Trash';
            existingThr.IsArchived = false;
            existingThr.SnoozedUntil = null;
            threadChanged = true;
          } else if (!data.IsDeleted && !data.IsArchived && existingThr.Status === 'Trash') {
            existingThr.Status = 'Open';
            existingThr.IsArchived = false;
            threadChanged = true;
          }
          if (data.AuthoritativeIsExternal !== undefined) {
            const extJson =
              data.ThreadExternalParticipants && data.ThreadExternalParticipants.length > 0
                ? JSON.stringify(data.ThreadExternalParticipants)
                : null;
            if (
              existingThr.IsExternalAudience !== data.AuthoritativeIsExternal ||
              (extJson !== null && existingThr.ExternalParticipantsJSON !== extJson) ||
              (!data.AuthoritativeIsExternal && existingThr.ExternalParticipantsJSON !== null)
            ) {
              existingThr.IsExternalAudience = data.AuthoritativeIsExternal;
              existingThr.ExternalParticipantsJSON = data.AuthoritativeIsExternal ? extJson : null;
              threadChanged = true;
            }
          } else if (shouldRecomputeEmailThreadExternal) {
            syncBatchMemo?.ReclassifiedEmailThreadIds.add(emailThreadKey);
            const thrMsgsRes = await rv.RunView<{
              SenderAddress?: string | null;
              SenderName?: string | null;
              RecipientsJSON?: string | null;
              Direction?: MJInboxMessageEntity['Direction'] | null;
              IsDraft?: boolean | null;
            }>(
              {
                EntityName: 'MJ: Inbox Messages',
                Fields: ['SenderAddress', 'SenderName', 'RecipientsJSON', 'Direction', 'IsDraft'],
                ExtraFilter: `ThreadID = '${EscapeSQLString(existingThr.ID)}'`,
                BypassCache: true,
                ResultType: 'simple',
              },
              lookupUser,
            );
            if (thrMsgsRes.Success && thrMsgsRes.Results.length > 0) {
              const recomputed = ComputeEmailThreadExternalStatusFromMessages(
                thrMsgsRes.Results,
                ctx.InternalDomains ?? [],
              );
              const nextExtJson =
                recomputed.IsExternalAudience && recomputed.ExternalParticipants.length > 0
                  ? JSON.stringify(recomputed.ExternalParticipants)
                  : null;
              if (
                existingThr.IsExternalAudience !== recomputed.IsExternalAudience ||
                (existingThr.ExternalParticipantsJSON ?? null) !== nextExtJson
              ) {
                existingThr.IsExternalAudience = recomputed.IsExternalAudience;
                existingThr.ExternalParticipantsJSON = nextExtJson;
                threadChanged = true;
              }
            }
          }
          if (
            shouldRefreshTeamsThreadSubject(
              existingThr.Subject,
              threadSubject,
              ctx.ChannelType.DriverClass,
              data.SourceChannelKind,
              data.AuthoritativeSubject,
            )
          ) {
            existingThr.Subject = threadSubject;
            threadChanged = true;
          }
          const existingEventTime = data.ReceivedAt ?? data.SentAt ?? null;
          const existingThreadLastMs = existingThr.LastMessageAt
            ? new Date(existingThr.LastMessageAt).getTime()
            : Number.NaN;
          const isLatestOrUnstamped =
            !Number.isFinite(existingThreadLastMs) ||
            (existingEventTime !== null && existingEventTime.getTime() >= existingThreadLastMs);
          if (isNoCache) {
            if (existingThr.Snippet != null) {
              existingThr.Snippet = null;
              threadChanged = true;
              requiresMandatoryNoCacheThreadScrub = true;
            }
            if (existingThr.TriageSummary != null) {
              existingThr.TriageSummary = null;
              threadChanged = true;
              requiresMandatoryNoCacheThreadScrub = true;
            }
          } else if (
            typeof existingThr.Snippet === 'string' &&
            existingThr.Snippet.toLowerCase().includes('<attachment') &&
            (isLatestOrUnstamped || needsBodyPlainTextBackfill) &&
            threadSnippet !== existingThr.Snippet
          ) {
            existingThr.Snippet = threadSnippet;
            threadChanged = true;
          }
          // Only reconcile unread counters when backfilling a previously misclassified outbound row,
          // so subsequent incremental or full syncs never undo a user's manual "Mark unread".
          if (needsDirectionBackfill) {
            if (isLatestOrUnstamped && (!existingThr.IsRead || (existingThr.UnreadCount ?? 0) > 0)) {
              existingThr.IsRead = true;
              existingThr.UnreadCount = 0;
              threadChanged = true;
            } else if (existingExact.IsRead === false && (existingThr.UnreadCount ?? 0) > 0) {
              existingThr.UnreadCount = Math.max(0, (existingThr.UnreadCount ?? 0) - 1);
              if (existingThr.UnreadCount === 0) {
                existingThr.IsRead = true;
              }
              threadChanged = true;
            }
          }
          if (threadChanged) {
            const existingThrTxProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
            const threadSaved = await RunInEntityTransaction(existingThrTxProvider, async () => {
              await assertContextLeaseHeldForPersistence(ctx);
              return RunInInboxServerWriteScope(lookupUser.ID, ['MJ: Inbox Threads'], () => existingThr!.Save());
            });
            if (!threadSaved && requiresMandatoryNoCacheThreadScrub) {
              throw new InboxChannelError(
                `Failed to persist mandatory NoCache scrub on thread '${existingThr.ID}': ${existingThr.LatestResult?.CompleteMessage ?? 'unknown error'}`,
              );
            }
          }
        }
      }
      if (readStateUpdated && existingExact.ThreadID) {
        await recalculateThreadReadStateFromMessages(ctx, rv, lookupUser, existingExact.ThreadID, existingThr);
      }
      return { CreatedThread: false, CreatedMessage: false, MessageID: existingExact.ID };
    }
    if (data.InternetMessageID) {
      const movedMatchId = await reconcileByInternetMessageId(
        ctx,
        rv,
        lookupUser,
        data.InternetMessageID,
        data.ProviderMessageID,
        isNoCache,
      );
      if (movedMatchId) {
        return { CreatedThread: false, CreatedMessage: false, MessageID: movedMatchId };
      }
    }
  }

  const messageSubject = TruncateToEntityFieldMaxLength(
    ctx.Provider,
    'MJ: Inbox Messages',
    'Subject',
    normalizedSubject,
    DEFAULT_SUBJECT_MAX_LENGTH,
  );
  const senderName =
    data.SenderName != null
      ? TruncateToEntityFieldMaxLength(
          ctx.Provider,
          'MJ: Inbox Messages',
          'SenderName',
          data.SenderName,
          DEFAULT_SENDER_NAME_MAX_LENGTH,
        )
      : null;
  const senderAddress =
    data.SenderAddress != null
      ? TruncateToEntityFieldMaxLength(
          ctx.Provider,
          'MJ: Inbox Messages',
          'SenderAddress',
          data.SenderAddress,
          DEFAULT_SENDER_ADDRESS_MAX_LENGTH,
        )
      : null;

  // Fallback reconciliation for any 202-only provider that stored a `graph-sent-<uuid>` placeholder:
  // matches by account, conversationId (or placeholder thread), recipients, send-time window,
  // prefix-stripped subject (RE/FW/Fwd), and body starting with the sent text (quoted history safe).
  if (data.Direction === 'Outbound') {
    const reconciledId = await reconcileOutboundPlaceholderMessage(
      ctx,
      rv,
      lookupUser,
      data,
      normalizedSubject,
      normalizedBody,
      bodyDigest,
      isNoCache,
    );
    if (reconciledId) {
      return { CreatedThread: false, CreatedMessage: false, MessageID: reconciledId };
    }
  }

  const eventTime = data.ReceivedAt ?? data.SentAt ?? new Date();
  const senderDomain = (() => {
    const addr = (data.SenderAddress ?? '').trim().toLowerCase();
    const at = addr.lastIndexOf('@');
    return at >= 0 ? addr.slice(at + 1) : '';
  })();
  const internalDomainsList = ctx.InternalDomains ?? [];
  const senderIsExternal =
    data.Direction === 'Inbound' &&
    Boolean(data.SenderAddress?.trim()) &&
    !IsUuidIdentifier(data.SenderAddress) &&
    (!senderDomain || !IsDomainInInternalSet(senderDomain, internalDomainsList));
  const hasExternal =
    data.AuthoritativeIsExternal !== undefined
      ? data.AuthoritativeIsExternal
      : senderIsExternal || data.Recipients.some((r) => r.IsExternal);
  const txProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
  const supportsTx = txProvider !== null;

  // F-3: Keep thread and message persistence atomic via RunInEntityTransaction, and for
  // existing threads save the message first before updating counters (cleaning up any
  // newly created orphan row when running on a non-transactional provider).
  return RunInEntityTransaction(txProvider, async () => {
    if (txHooks?.BeforePersist) {
      const decision = await txHooks.BeforePersist();
      if (decision === 'skip') {
        return { CreatedThread: false, CreatedMessage: false, Skipped: true };
      }
    }
    // R3-H02: Fence thread/message creation inside the active DB transaction so a worker
    // suspended past lease expiry/replacement rolls back with zero stale writes.
    await assertContextLeaseHeldForPersistence(ctx);
    const threadRes = await rv.RunView<MJInboxThreadEntity>(
      {
        EntityName: 'MJ: Inbox Threads',
        ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(data.ProviderThreadID)}'`,
        MaxRows: 10,
        ResultType: 'entity_object',
      },
      lookupUser,
    );
    const existingThread = threadRes.Success
      ? (threadRes.Results.find((t) => t.ProviderThreadID === data.ProviderThreadID) ?? null)
      : null;
    let createdThread = false;
    let thread: MJInboxThreadEntity;

    if (!existingThread) {
      thread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', lookupUser);
      thread.AccountID = ctx.Account.ID;
      thread.OwnerUserID = recordOwnerUserId;
      thread.ProviderThreadID = data.ProviderThreadID;
      thread.Subject = threadSubject;
      thread.Snippet = threadSnippet;
      thread.LastMessageAt = eventTime;
      thread.UnreadCount = effectiveIsRead ? 0 : 1;
      thread.MessageCount = 1;
      thread.IsRead = effectiveIsRead;
      thread.IsArchived = Boolean(data.IsArchived);
      thread.IsExternalAudience = hasExternal;
      if (data.ThreadExternalParticipants && data.ThreadExternalParticipants.length > 0) {
        thread.ExternalParticipantsJSON = JSON.stringify(data.ThreadExternalParticipants);
      }
      thread.Status = data.IsDeleted ? 'Trash' : data.IsArchived ? 'Archived' : 'Open';
      if (data.IsDeleted) {
        thread.IsArchived = false;
      }
      if (!(await RunInInboxServerWriteScope(lookupUser.ID, ['MJ: Inbox Threads'], () => thread.Save()))) {
        throw new InboxChannelError(
          `Failed to save synced thread '${data.ProviderThreadID}': ${thread.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
      createdThread = true;
    } else {
      thread = existingThread;
      if (data.IsDeleted && thread.Status !== 'Trash' && (thread.MessageCount ?? 0) <= 1) {
        thread.Status = 'Trash';
        thread.IsArchived = false;
        thread.SnoozedUntil = null;
        await RunInInboxServerWriteScope(lookupUser.ID, ['MJ: Inbox Threads'], () => thread.Save());
      }
    }

    const msg = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', lookupUser);
    msg.ThreadID = thread.ID;
    msg.AccountID = ctx.Account.ID;
    msg.OwnerUserID = recordOwnerUserId;
    msg.ProviderMessageID = data.ProviderMessageID;
    msg.Direction = data.Direction;
    msg.MessageKind = 'Original';
    msg.AuthoredBy = data.AuthoredBy ?? (data.Direction === 'Outbound' ? 'Human' : 'External Sender');
    msg.SourceChannelKind = data.SourceChannelKind ?? DeriveSourceChannelKind(ctx.ChannelType);
    msg.SenderName = senderName;
    msg.SenderAddress = senderAddress;
    msg.RecipientsJSON = JSON.stringify(data.Recipients);
    msg.Subject = messageSubject;
    msg.BodyPlainText = persistedBodyPlainText;
    if (persistedBodyHtml) {
      msg.BodyHTML = persistedBodyHtml;
    } else if (isNoCache) {
      msg.BodyHTML = null;
    }
    if (data.Attachments && data.Attachments.length > 0) {
      msg.AttachmentsJSON = JSON.stringify(data.Attachments);
    }
    msg.CanonicalDigest = persistedCanonicalDigest;
    msg.SentAt = data.SentAt ?? null;
    msg.ReceivedAt = data.ReceivedAt ?? eventTime;
    msg.IsRead = effectiveIsRead;
    msg.IsDraft = false;
    msg.OutboxState = data.Direction === 'Outbound' ? 'Sent' : 'None';
    if (data.TrustState !== undefined) {
      msg.TrustState = data.TrustState;
    }
    if (data.SanitizerStatus !== undefined) {
      msg.SanitizerStatus = data.SanitizerStatus;
    }
    if (data.SanitizerSummaryJSON !== undefined) {
      msg.SanitizerSummaryJSON = data.SanitizerSummaryJSON;
    }
    if (data.RuleEvaluationJSON !== undefined) {
      msg.RuleEvaluationJSON = data.RuleEvaluationJSON;
    }
    const pendingIngestionMarker =
      data.Direction === 'Inbound'
        ? { triagePendingReason: 'INGESTION_PENDING', triagePendingAt: new Date().toISOString() }
        : {};
    if (data.InternetMessageID || safeExtraMetadata || data.Direction === 'Inbound') {
      msg.MetadataJSON = MergeInboxMetadataJson(msg.MetadataJSON, {
        ...(safeExtraMetadata ?? {}),
        ...(data.InternetMessageID ? { internetMessageId: data.InternetMessageID } : {}),
        ...pendingIngestionMarker,
      });
    }

    let saved = false;
    try {
      saved = await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Messages'], () => msg.Save());
    } catch (saveErr) {
      if (createdThread && !supportsTx) {
        await cleanupOrphanEntity(thread, `synced thread '${thread.ID}'`);
      }
      throw saveErr;
    }
    if (!saved) {
      if (createdThread && !supportsTx) {
        await cleanupOrphanEntity(thread, `synced thread '${thread.ID}'`);
      }
      throw new InboxChannelError(
        `Failed to save synced message '${data.ProviderMessageID}': ${msg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }

    if (!createdThread) {
      const currentLastMs = thread.LastMessageAt ? new Date(thread.LastMessageAt).getTime() : Number.NaN;
      const isNewestMessage = !Number.isFinite(currentLastMs) || eventTime.getTime() >= currentLastMs;
      const isStrictlyNewerMessage = !Number.isFinite(currentLastMs) || eventTime.getTime() > currentLastMs;
      if (isNewestMessage) {
        thread.LastMessageAt = eventTime;
        thread.Snippet = threadSnippet;
      } else if (isNoCache && thread.Snippet != null) {
        thread.Snippet = null;
      }
      if (isNoCache && thread.TriageSummary != null) {
        thread.TriageSummary = null;
      }
      thread.MessageCount = (thread.MessageCount ?? 0) + 1;
      if (!effectiveIsRead) {
        thread.UnreadCount = (thread.UnreadCount ?? 0) + 1;
        thread.IsRead = false;
      } else if (isVerifiedOutbound && !HasPendingLocalReadStatePush(thread.ID)) {
        const isEmailChannel =
          data.SourceChannelKind === 'Email' ||
          ctx.ChannelType.DriverClass === 'OutlookGraph' ||
          ctx.ChannelType.DriverClass === 'GmailOAuth';
        if (isEmailChannel) {
          // Email servers provide authoritative per-message read state; never overwrite earlier
          // explicitly-unread inbound emails when an older sent reply is backfilled out of order.
          if (isNewestMessage) {
            thread.IsRead = true;
            thread.UnreadCount = 0;
          }
        } else {
          let blockedByThreadOverride = false;
          const thrMsgs = await rv.RunView<MJInboxMessageEntity>(
            {
              EntityName: 'MJ: Inbox Messages',
              ExtraFilter: `ThreadID = '${EscapeSQLString(thread.ID)}'`,
              IgnoreMaxRows: true,
              BypassCache: true,
              ResultType: 'entity_object',
            },
            lookupUser,
          );
          if (thrMsgs.Success && isTeamsChannel) {
            for (const row of thrMsgs.Results) {
              const ov = ExtractTeamsUnreadOverrideFromMetadata(row.MetadataJSON);
              if (
                IsTeamsUnreadOverrideActive(
                  ov,
                  data.TeamsRawWatermarkMs ?? null,
                  data.TeamsLatestConfirmedOutbound ?? null,
                )
              ) {
                blockedByThreadOverride = true;
                break;
              }
            }
          }
          if (!blockedByThreadOverride) {
            const outboundTimeMs = eventTime.getTime();
            let remainingUnread = 0;
            let inspectedPersistedRows = false;
            if (thrMsgs.Success && thrMsgs.Results.length > 0) {
              for (const row of thrMsgs.Results) {
                if (row.ThreadID && !UUIDsEqual(row.ThreadID, thread.ID)) {
                  continue;
                }
                inspectedPersistedRows = true;
                if (row.IsDraft || row.OutboxState === 'Cancelled' || row.OutboxState === 'Failed') {
                  continue;
                }
                if (row.Direction !== 'Inbound' || row.IsRead) {
                  continue;
                }
                const rowRawTime = row.SentAt ?? row.ReceivedAt;
                const rowMs = rowRawTime ? new Date(rowRawTime).getTime() : Number.NaN;
                if (!Number.isFinite(rowMs) || rowMs <= outboundTimeMs) {
                  const prevIsRead = row.IsRead;
                  row.IsRead = true;
                  const savedRow =
                    typeof row.Save === 'function'
                      ? await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Messages'], () => row.Save())
                      : true;
                  if (!savedRow) {
                    row.IsRead = prevIsRead;
                    remainingUnread++;
                  }
                } else {
                  remainingUnread++;
                }
              }
            }
            if (inspectedPersistedRows) {
              thread.UnreadCount = remainingUnread;
              thread.IsRead = remainingUnread === 0;
            } else if (isNewestMessage) {
              thread.IsRead = true;
              thread.UnreadCount = 0;
            }
          }
        }
      }
      let wokeSnoozedThread = false;
      if (data.Direction === 'Inbound' && thread.Status !== 'Trash') {
        if (thread.Status === 'Snoozed' && isStrictlyNewerMessage) {
          // Any new inbound reply newer than the thread's latest message wakes a Snoozed thread
          // even if already read on another device, while ignoring older historical backfill.
          wokeSnoozedThread = true;
          thread.Status = 'Open';
          thread.IsArchived = false;
          thread.SnoozedUntil = null;
        } else if (!effectiveIsRead && (thread.Status === 'Archived' || thread.IsArchived)) {
          thread.Status = 'Open';
          thread.IsArchived = false;
          thread.SnoozedUntil = null;
        }
      }
      if (
        shouldRefreshTeamsThreadSubject(
          thread.Subject,
          threadSubject,
          ctx.ChannelType.DriverClass,
          data.SourceChannelKind,
          data.AuthoritativeSubject,
        )
      ) {
        thread.Subject = threadSubject;
      }
      if (data.AuthoritativeIsExternal !== undefined) {
        thread.IsExternalAudience = data.AuthoritativeIsExternal;
        thread.ExternalParticipantsJSON =
          data.AuthoritativeIsExternal && data.ThreadExternalParticipants && data.ThreadExternalParticipants.length > 0
            ? JSON.stringify(data.ThreadExternalParticipants)
            : null;
      } else if (hasExternal && !thread.IsExternalAudience) {
        thread.IsExternalAudience = true;
      }
      let threadUpdated = false;
      try {
        threadUpdated = await RunInInboxServerWriteScope(
          lookupUser.ID,
          ['MJ: Inbox Threads'],
          () => thread.Save(),
        );
      } catch (updateErr) {
        if (!supportsTx) {
          await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Messages'], () =>
            cleanupOrphanEntity(msg, `synced message '${msg.ID}'`),
          );
        }
        throw updateErr;
      }
      if (!threadUpdated) {
        if (!supportsTx) {
          await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Messages'], () =>
            cleanupOrphanEntity(msg, `synced message '${msg.ID}'`),
          );
        }
        throw new InboxChannelError(
          `Failed to update synced thread '${thread.ID}': ${thread.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
      if (supportsTx && txHooks?.AfterPersist) {
        await txHooks.AfterPersist();
      }
      return {
        CreatedThread: createdThread,
        CreatedMessage: true,
        MessageID: msg.ID,
        ThreadID: thread.ID,
        ...(wokeSnoozedThread ? { WokeSnoozedThread: true } : {}),
      };
    }

    if (supportsTx && txHooks?.AfterPersist) {
      await txHooks.AfterPersist();
    }
    return { CreatedThread: createdThread, CreatedMessage: true, MessageID: msg.ID, ThreadID: thread.ID };
  });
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

const PLAIN_TEXT_HTML_ENTITY_MAP: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
};

const BLOCK_CLOSING_TAGS = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
/**
 * Convert HTML explicitly declared as `contentType: 'html'` into plain text.
 * Uses a single-pass tag scanner and single-pass entity decoder (no HTML-filtering regexes or
 * double-unescaping). Callers MUST only invoke this when the provider explicitly declared HTML
 * AND has not already converted the body to plain text (F-20).
 */
export function StripHtmlToPlainText(html: string): string {
  if (!html) return '';
  const sourceHtml = StripTeamsAttachmentPlaceholders(html);
  const chunks: string[] = [];
  let skipUntilTag: 'script' | 'style' | null = null;
  let i = 0;

  while (i < sourceHtml.length) {
    if (sourceHtml[i] === '<') {
      const closeIdx = sourceHtml.indexOf('>', i + 1);
      if (closeIdx === -1) {
        // Unterminated angle bracket: drop the remainder to avoid partial tag leakage.
        break;
      }
      const rawTag = sourceHtml.slice(i + 1, closeIdx).trim();
      const isClosing = rawTag.startsWith('/');
      const nameBody = isClosing ? rawTag.slice(1).trim() : rawTag;
      const nameMatch = /^([a-z][a-z0-9-]*)/i.exec(nameBody);
      const tagName = nameMatch ? nameMatch[1]!.toLowerCase() : '';

      if (skipUntilTag) {
        if (isClosing && tagName === skipUntilTag) {
          skipUntilTag = null;
          chunks.push(' ');
        }
      } else if (!isClosing && (tagName === 'script' || tagName === 'style')) {
        if (!rawTag.endsWith('/')) {
          skipUntilTag = tagName;
        }
      } else if (tagName === 'br' || (isClosing && BLOCK_CLOSING_TAGS.has(tagName))) {
        chunks.push('\n');
      }
      i = closeIdx + 1;
      continue;
    }

    const nextTag = sourceHtml.indexOf('<', i);
    const segmentEnd = nextTag === -1 ? sourceHtml.length : nextTag;
    if (!skipUntilTag) {
      chunks.push(sourceHtml.slice(i, segmentEnd));
    }
    i = segmentEnd;
  }

  return chunks
    .join('')
    .replace(/&(nbsp|amp|lt|gt|quot|#39);/gi, (match, key: string) => {
      return PLAIN_TEXT_HTML_ENTITY_MAP[key.toLowerCase()] ?? match;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface DeclaredSourceBody {
  ContentType: 'html' | 'text' | 'unknown';
  Content: string | null;
}

/**
 * Extract the provider-declared body content type and raw HTML payload from `SourceData[i]`.
 * Never guesses HTML via regex against `raw.Body` (F-20).
 */
function extractDeclaredBodyFromSourceItem(sourceItem: unknown): DeclaredSourceBody {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return { ContentType: 'unknown', Content: null };
  }
  const obj = sourceItem as {
    body?: { contentType?: unknown; content?: unknown };
    HTMLBody?: unknown;
  };
  if (obj.body && typeof obj.body.contentType === 'string' && typeof obj.body.content === 'string') {
    const ct = obj.body.contentType.trim().toLowerCase();
    if (ct === 'html') {
      return { ContentType: 'html', Content: obj.body.content };
    }
    if (ct === 'text' || ct === 'plain') {
      return { ContentType: 'text', Content: obj.body.content };
    }
  }
  // LocalJsonStoredMessage declares HTMLBody separately from plain-text Body.
  if (typeof obj.HTMLBody === 'string' && obj.HTMLBody.trim().length > 0) {
    return { ContentType: 'html', Content: obj.HTMLBody };
  }
  return { ContentType: 'unknown', Content: null };
}

function isDraftSourceItem(sourceItem: unknown): boolean {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return false;
  }
  const obj = sourceItem as { isDraft?: unknown; IsDraft?: unknown };
  return obj.isDraft === true || obj.IsDraft === true;
}

function extractInternetMessageIdFromSourceItem(sourceItem: unknown): string | null {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return null;
  }
  const obj = sourceItem as {
    internetMessageId?: unknown;
    InternetMessageID?: unknown;
    internetMessageHeaders?: unknown;
  };
  if (typeof obj.internetMessageId === 'string' && obj.internetMessageId.trim().length > 0) {
    return obj.internetMessageId.trim();
  }
  if (typeof obj.InternetMessageID === 'string' && obj.InternetMessageID.trim().length > 0) {
    return obj.InternetMessageID.trim();
  }
  if (Array.isArray(obj.internetMessageHeaders)) {
    for (const h of obj.internetMessageHeaders) {
      if (
        h &&
        typeof h === 'object' &&
        typeof (h as { name?: unknown }).name === 'string' &&
        (h as { name: string }).name.toLowerCase() === 'message-id' &&
        typeof (h as { value?: unknown }).value === 'string' &&
        (h as { value: string }).value.trim().length > 0
      ) {
        return (h as { value: string }).value.trim();
      }
    }
  }
  return null;
}

function extractThreadingHeadersFromSourceItem(sourceItem: unknown): {
  InReplyTo: string | null;
  References: string[];
} {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return { InReplyTo: null, References: [] };
  }
  const obj = sourceItem as {
    inReplyTo?: unknown;
    InReplyTo?: unknown;
    references?: unknown;
    References?: unknown;
    internetMessageHeaders?: unknown;
  };
  let inReplyTo: string | null =
    typeof obj.inReplyTo === 'string' && obj.inReplyTo.trim()
      ? obj.inReplyTo.trim()
      : typeof obj.InReplyTo === 'string' && obj.InReplyTo.trim()
        ? obj.InReplyTo.trim()
        : null;
  let references: string[] = Array.isArray(obj.references)
    ? obj.references.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : Array.isArray(obj.References)
      ? obj.References.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : typeof obj.references === 'string'
        ? ParseEmailReferencesHeader(obj.references)
        : typeof obj.References === 'string'
          ? ParseEmailReferencesHeader(obj.References)
          : [];

  if (Array.isArray(obj.internetMessageHeaders)) {
    for (const h of obj.internetMessageHeaders) {
      if (!h || typeof h !== 'object') continue;
      const name = typeof (h as { name?: unknown }).name === 'string' ? (h as { name: string }).name.toLowerCase() : '';
      const value = typeof (h as { value?: unknown }).value === 'string' ? (h as { value: string }).value.trim() : '';
      if (!value) continue;
      if (name === 'in-reply-to' && !inReplyTo) {
        inReplyTo = value;
      } else if (name === 'references' && references.length === 0) {
        references = ParseEmailReferencesHeader(value);
      }
    }
  }
  return { InReplyTo: inReplyTo, References: references };
}

function extractNotificationDedupFromSourceItem(
  sourceItem: unknown,
): InboxMessageNotificationDedupMetadata | null {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return null;
  }
  const obj = sourceItem as { internetMessageHeaders?: unknown };
  if (!Array.isArray(obj.internetMessageHeaders)) {
    return null;
  }
  return ExtractVerifiedNotificationDedupFromHeaders(obj.internetMessageHeaders);
}

function extractReadStateFromSourceItem(sourceItem: unknown): boolean | null {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return null;
  }
  const obj = sourceItem as { isRead?: unknown; IsRead?: unknown };
  if (typeof obj.isRead === 'boolean') {
    return obj.isRead;
  }
  if (typeof obj.IsRead === 'boolean') {
    return obj.IsRead;
  }
  return null;
}

function extractHasAttachmentsFromSourceItem(sourceItem: unknown): boolean {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return false;
  }
  const obj = sourceItem as { hasAttachments?: unknown; HasAttachments?: unknown };
  return obj.hasAttachments === true || obj.HasAttachments === true;
}

function extractSourceTagsFromSourceItem(sourceItem: unknown): string[] {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return [];
  }
  const obj = sourceItem as { categories?: unknown; Categories?: unknown; tags?: unknown; Tags?: unknown };
  const raw = Array.isArray(obj.categories)
    ? obj.categories
    : Array.isArray(obj.Categories)
      ? obj.Categories
      : Array.isArray(obj.tags)
        ? obj.tags
        : Array.isArray(obj.Tags)
          ? obj.Tags
          : null;
  if (!raw) {
    return [];
  }
  return ComputeMergedSourceTags(
    [],
    raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0),
    'replace',
  );
}

interface GraphEmailRecipientLike {
  emailAddress?: { name?: unknown; address?: unknown };
  name?: unknown;
  address?: unknown;
}

interface GraphHeaderLike {
  name?: unknown;
  value?: unknown;
}

const RFC2047_ENCODED_WORD_RE = /=\?[^?]+\?[BbQq]\?[^?]*\?=/;

function splitFirstRfcMailbox(rawValue: string): string {
  let inQuotes = false;
  let angleDepth = 0;
  for (let i = 0; i < rawValue.length; i++) {
    const ch = rawValue[i];
    if (ch === '\\' && inQuotes && i + 1 < rawValue.length) {
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch === '<') {
      angleDepth++;
    } else if (!inQuotes && ch === '>' && angleDepth > 0) {
      angleDepth--;
    } else if (!inQuotes && angleDepth === 0 && ch === ',') {
      return rawValue.slice(0, i).trim();
    }
  }
  return rawValue.trim();
}

function parseAddressFromRfcHeaderValue(rawValue: string): { Name: string | null; Address: string | null } {
  const firstMailbox = splitFirstRfcMailbox(rawValue);
  if (!firstMailbox || firstMailbox === '<>') {
    return { Name: null, Address: null };
  }
  // Scan outside double quotes so a quoted display name containing `<` never truncates the name,
  // and take the first mailbox when a header carries multiple comma-separated addresses.
  let inQuotes = false;
  let angleStart = -1;
  let angleEnd = -1;
  for (let i = 0; i < firstMailbox.length; i++) {
    const ch = firstMailbox[i];
    if (ch === '\\' && inQuotes && i + 1 < firstMailbox.length) {
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && ch === '<' && angleStart < 0) {
      angleStart = i;
    } else if (!inQuotes && ch === '>' && angleStart >= 0) {
      angleEnd = i;
      break;
    }
  }
  if (angleStart >= 0 && angleEnd > angleStart) {
    const addr = firstMailbox.slice(angleStart + 1, angleEnd).trim();
    const rawDisplay = firstMailbox
      .slice(0, angleStart)
      .trim()
      .replace(/^["']+|["']+$/g, '')
      .trim();
    const cleanDisplay = rawDisplay && !RFC2047_ENCODED_WORD_RE.test(rawDisplay) ? rawDisplay : null;
    return {
      Name: cleanDisplay,
      Address: addr && addr.includes('@') ? addr : null,
    };
  }
  if (firstMailbox.includes('@') && !/\s/.test(firstMailbox)) {
    return { Name: null, Address: firstMailbox };
  }
  return { Name: null, Address: null };
}

/** Matched sender display name and email address resolved from a single candidate source. */
export interface ExtractedSourceSender {
  Name: string | null;
  Address: string | null;
}

function cleanOptionalSenderString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function extractRecipientSenderPair(
  recipient: GraphEmailRecipientLike | null | undefined,
): ExtractedSourceSender | null {
  if (!recipient || typeof recipient !== 'object') {
    return null;
  }
  const name =
    cleanOptionalSenderString(recipient.emailAddress?.name) ??
    cleanOptionalSenderString(recipient.name);
  const address =
    cleanOptionalSenderString(recipient.emailAddress?.address) ??
    cleanOptionalSenderString(recipient.address);
  if (!name && !address) {
    return null;
  }
  return { Name: name, Address: address };
}

function extractFlatSenderPair(name: unknown, address: unknown): ExtractedSourceSender | null {
  const cleanName = cleanOptionalSenderString(name);
  const cleanAddress = cleanOptionalSenderString(address);
  if (!cleanName && !cleanAddress) {
    return null;
  }
  return { Name: cleanName, Address: cleanAddress };
}

function selectWinningSenderPair(
  candidates: ReadonlyArray<ExtractedSourceSender | null>,
): ExtractedSourceSender {
  let firstWithNameOnly: ExtractedSourceSender | null = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.Address) {
      return { Name: candidate.Name, Address: candidate.Address };
    }
    if (!firstWithNameOnly && candidate.Name) {
      firstWithNameOnly = { Name: candidate.Name, Address: null };
    }
  }
  return firstWithNameOnly ?? { Name: null, Address: null };
}

function extractSenderFromInternetMessageHeaders(headers: unknown): ExtractedSourceSender {
  if (!Array.isArray(headers)) {
    return { Name: null, Address: null };
  }
  const byName = new Map<string, string>();
  for (const h of headers as GraphHeaderLike[]) {
    if (!h || typeof h !== 'object') continue;
    if (typeof h.name !== 'string' || typeof h.value !== 'string') continue;
    const key = h.name.trim().toLowerCase();
    const val = h.value.trim();
    if (key && val && !byName.has(key)) {
      byName.set(key, val);
    }
  }
  const candidates: ExtractedSourceSender[] = [];
  for (const headerName of ['from', 'sender', 'reply-to']) {
    const val = byName.get(headerName);
    if (!val) continue;
    const parsed = parseAddressFromRfcHeaderValue(val);
    if (parsed.Name || parsed.Address) {
      candidates.push(parsed);
    }
  }
  return selectWinningSenderPair(candidates);
}

/**
 * Resolve the sender's display name and email address as ONE matched pair from the same winning
 * candidate source (`from` -> `sender` -> `replyTo` -> `internetMessageHeaders` `From` ->
 * `Sender` -> `Reply-To`). Picks the first candidate with a non-empty address (or, if none have
 * an address, the first with a non-empty name) and returns BOTH `Name` and `Address` strictly
 * from that winning source so a bare `from` address can never be paired with a display name from
 * `sender` or `replyTo`.
 */
export function ExtractSenderFromSourceItem(sourceItem: unknown): ExtractedSourceSender {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return { Name: null, Address: null };
  }
  const obj = sourceItem as {
    from?: GraphEmailRecipientLike;
    sender?: GraphEmailRecipientLike;
    replyTo?: unknown;
    internetMessageHeaders?: unknown;
    FromName?: unknown;
    FromAddress?: unknown;
    SenderName?: unknown;
    SenderAddress?: unknown;
  };
  const candidates: Array<ExtractedSourceSender | null> = [
    extractRecipientSenderPair(obj.from),
    extractFlatSenderPair(obj.FromName, obj.FromAddress),
    extractRecipientSenderPair(obj.sender),
    extractFlatSenderPair(obj.SenderName, obj.SenderAddress),
  ];
  if (Array.isArray(obj.replyTo)) {
    for (const rt of obj.replyTo as GraphEmailRecipientLike[]) {
      candidates.push(extractRecipientSenderPair(rt));
    }
  }
  const headerSender = extractSenderFromInternetMessageHeaders(obj.internetMessageHeaders);
  if (headerSender.Name || headerSender.Address) {
    candidates.push(headerSender);
  }
  return selectWinningSenderPair(candidates);
}

/**
 * Extract the sender's human display name from the single winning sender source of a raw provider
 * message object, returning `null` when that winning source has no display name so callers fall
 * back to the winning address rather than pairing a display name from another mailbox.
 */
export function ExtractSenderNameFromSourceItem(sourceItem: unknown): string | null {
  return ExtractSenderFromSourceItem(sourceItem).Name;
}

/**
 * Extract the sender's email address from the single winning sender source of a raw provider
 * message object (`from` -> `sender` -> `replyTo` -> `internetMessageHeaders` `From` -> `Sender`
 * -> `Reply-To`) for Exchange Online automatic replies and server-generated messages whose `from`
 * field is null or empty.
 */
export function ExtractSenderAddressFromSourceItem(sourceItem: unknown): string | null {
  return ExtractSenderFromSourceItem(sourceItem).Address;
}

function extractParentFolderIdFromSourceItem(sourceItem: unknown): string | null {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return null;
  }
  const obj = sourceItem as { parentFolderId?: unknown; folder?: unknown; Folder?: unknown };
  for (const candidate of [obj.parentFolderId, obj.folder, obj.Folder]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return null;
}

function extractWebLinkFromSourceItem(sourceItem: unknown): string | null {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return null;
  }
  const obj = sourceItem as { webLink?: unknown; webUrl?: unknown; WebUrl?: unknown };
  for (const candidate of [obj.webLink, obj.webUrl, obj.WebUrl]) {
    if (typeof candidate === 'string') {
      const safe = ValidateSafeHttpsUrl(candidate);
      if (safe) {
        return safe;
      }
    }
  }
  return null;
}

interface ExtractedSourceItemMetadata {
  DeclaredBody: DeclaredSourceBody;
  InternetMessageID: string | null;
  InReplyTo?: string | null;
  References?: string[];
  IsRead: boolean | null;
  HasAttachments: boolean;
  ParentFolderID?: string | null;
  SenderName?: string | null;
  SenderAddress?: string | null;
  SourceTags?: string[];
  Reactions?: InboxMessageReaction[];
  IsEventMessage?: boolean;
  RawEventMessage?: unknown;
  NotificationDedup?: InboxMessageNotificationDedupMetadata;
  WebUrl?: string | null;
}

/**
 * Parse Outlook Email message reactions from a raw Microsoft Graph message object.
 * Supports both first-class `reactions[]` arrays (when returned by Graph) and Exchange
 * `singleValueExtendedProperties` (`OwnerReactionType` and `ReactionsSummary` JSON).
 */
export function ParseOutlookGraphReactions(
  sourceItem: unknown,
  selfContext: { Email?: string | null; DisplayName?: string | null; IsOrgShared?: boolean } = {},
): InboxMessageReaction[] {
  if (!sourceItem || typeof sourceItem !== 'object') {
    return [];
  }
  const obj = sourceItem as {
    reactions?: unknown;
    singleValueExtendedProperties?: unknown;
  };
  const isOrgShared = Boolean(selfContext.IsOrgShared);
  const selfEmailLower = (selfContext.Email ?? '').trim().toLowerCase();
  const selfNameLower = (selfContext.DisplayName ?? '').trim().toLowerCase();
  const selfDisplay = (selfContext.DisplayName ?? selfContext.Email ?? 'You').trim() || 'You';

  const buckets = new Map<
    string,
    { Emoji: string; ReactionType: string; Users: Map<string, InboxMessageReactionUser>; ReactedByMe: boolean }
  >();

  const addReaction = (
    rawTypeOrEmoji: string,
    reactor: { ID?: string; Name?: string; Email?: string; ReactedAt?: string },
    forceIsMe = false,
  ): void => {
    const reactionType = MapOutlookEmojiToReactionType(rawTypeOrEmoji);
    const emoji = reactionType ? MapOutlookReactionTypeToEmoji(reactionType) : null;
    if (!reactionType || !emoji) return;
    let bucket = buckets.get(reactionType);
    if (!bucket) {
      bucket = { Emoji: emoji, ReactionType: reactionType, Users: new Map(), ReactedByMe: false };
      buckets.set(reactionType, bucket);
    }
    const emailLower = (reactor.Email ?? '').trim().toLowerCase();
    const displayName = (reactor.Name ?? reactor.Email ?? 'Someone').trim() || 'Someone';
    const uid = (reactor.ID ?? '').trim();
    const reactedAt = (reactor.ReactedAt ?? '').trim();
    const isMe =
      !isOrgShared &&
      (forceIsMe ||
        (selfEmailLower.length > 0 && emailLower === selfEmailLower) ||
        (selfNameLower.length > 0 && displayName.toLowerCase() === selfNameLower));
    const key = (isMe && selfEmailLower ? selfEmailLower : uid || emailLower || displayName).toLowerCase();
    if (!bucket.Users.has(key)) {
      bucket.Users.set(key, {
        ...(uid ? { ID: uid } : {}),
        ...(reactor.Email?.trim() ? { Email: reactor.Email.trim() } : {}),
        Name: displayName,
        ...(isMe ? { IsSelf: true } : {}),
        ...(reactedAt ? { ReactedAt: reactedAt } : {}),
      });
    }
    if (isMe) {
      bucket.ReactedByMe = true;
    }
  };

  if (Array.isArray(obj.reactions)) {
    for (const raw of obj.reactions) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as {
        reactionType?: unknown;
        type?: unknown;
        createdDateTime?: unknown;
        user?: {
          id?: unknown;
          displayName?: unknown;
          emailAddress?: { name?: unknown; address?: unknown } | unknown;
          user?: { id?: unknown; displayName?: unknown };
        };
      };
      const rawType =
        typeof entry.reactionType === 'string'
          ? entry.reactionType
          : typeof entry.type === 'string'
            ? entry.type
            : '';
      if (!rawType.trim()) continue;
      const nestedEmail =
        entry.user?.emailAddress && typeof entry.user.emailAddress === 'object'
          ? (entry.user.emailAddress as { name?: unknown; address?: unknown })
          : null;
      const reactorEmail = typeof nestedEmail?.address === 'string' ? nestedEmail.address : undefined;
      const reactorName =
        (typeof entry.user?.displayName === 'string' && entry.user.displayName.trim()) ||
        (typeof entry.user?.user?.displayName === 'string' && entry.user.user.displayName.trim()) ||
        (typeof nestedEmail?.name === 'string' && nestedEmail.name.trim()) ||
        reactorEmail ||
        'Someone';
      const reactorId =
        (typeof entry.user?.id === 'string' && entry.user.id.trim()) ||
        (typeof entry.user?.user?.id === 'string' && entry.user.user.id.trim()) ||
        undefined;
      const reactedAt =
        typeof entry.createdDateTime === 'string' && entry.createdDateTime.trim()
          ? entry.createdDateTime.trim()
          : undefined;
      addReaction(rawType, { ID: reactorId, Name: reactorName, Email: reactorEmail, ReactedAt: reactedAt });
    }
  }

  if (Array.isArray(obj.singleValueExtendedProperties)) {
    for (const prop of obj.singleValueExtendedProperties) {
      if (!prop || typeof prop !== 'object') continue;
      const rec = prop as { id?: unknown; value?: unknown };
      const propId = typeof rec.id === 'string' ? rec.id.trim().toLowerCase() : '';
      const propVal = typeof rec.value === 'string' ? rec.value.trim() : '';
      if (!propId || !propVal) continue;

      if (propId.includes('ownerreactiontype')) {
        // On Org Shared mailboxes, attribute the mailbox owner reaction to the shared mailbox address rather than the syncing user (H2).
        addReaction(
          propVal,
          {
            Name: isOrgShared ? (selfContext.Email?.trim() || selfDisplay) : selfDisplay,
            Email: selfContext.Email ?? undefined,
          },
          !isOrgShared,
        );
      } else if (propId.includes('reactionssummary')) {
        let jsonText: string | null = propVal.startsWith('{') ? propVal : null;
        if (!jsonText && propId.startsWith('binary')) {
          try {
            const decoded = Buffer.from(propVal, 'base64').toString('utf8').trim();
            if (decoded.startsWith('{')) {
              jsonText = decoded;
            }
          } catch {
            jsonText = null;
          }
        }
        if (jsonText) {
          try {
            const parsed = JSON.parse(jsonText) as {
              ReactionsSummary?: Array<{
                ReactionType?: unknown;
                Reactors?: Array<{ Name?: unknown; Email?: unknown; CreatedDateTime?: unknown; ReactedAt?: unknown }>;
              }>;
            };
            if (Array.isArray(parsed.ReactionsSummary)) {
              for (const summaryItem of parsed.ReactionsSummary) {
                const rType = typeof summaryItem?.ReactionType === 'string' ? summaryItem.ReactionType : '';
                if (!rType.trim() || !Array.isArray(summaryItem.Reactors)) continue;
                for (const reactor of summaryItem.Reactors) {
                  const reactedAt =
                    typeof reactor?.ReactedAt === 'string' && reactor.ReactedAt.trim()
                      ? reactor.ReactedAt.trim()
                      : typeof reactor?.CreatedDateTime === 'string' && reactor.CreatedDateTime.trim()
                        ? reactor.CreatedDateTime.trim()
                        : undefined;
                  addReaction(rType, {
                    Name: typeof reactor?.Name === 'string' ? reactor.Name : undefined,
                    Email: typeof reactor?.Email === 'string' ? reactor.Email : undefined,
                    ReactedAt: reactedAt,
                  });
                }
              }
            }
          } catch {
            // Ignore non-JSON or opaque Exchange extended property blobs safely.
          }
        }
      }
    }
  }

  return [...buckets.values()].map((b) => ({
    Emoji: b.Emoji,
    ReactionType: b.ReactionType,
    Count: b.Users.size,
    Users: [...b.Users.values()],
    ReactedByMe: b.ReactedByMe,
  }));
}

interface PagedFetchResult {
  Messages: GetMessageMessage[];
  SourceMetadataByMessageId: Map<string, ExtractedSourceItemMetadata>;
  /** True when reaction fields were requested via `$expand` or returned directly by Graph so removals clear stale state (M3). */
  ReactionsSynced?: boolean;
}

/**
 * Page through a communication provider's `GetMessages` until exhausted using `ReceivedBefore`
 * window stepping, deduplicating by `ExternalSystemRecordID`, skipping provider drafts
 * (`SourceData[i].isDraft === true`), and preventing infinite loops.
 */
async function fetchAllMessagesPaged(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  receivedAfter: Date | undefined,
  extraContextData: Record<string, unknown>,
  pageSize: number = SYNC_PAGE_SIZE,
  excludeFolders?: ReadonlyArray<string>,
  includeFolders?: ReadonlyArray<string>,
  selfDisplayName?: string | null,
  isOrgShared: boolean = false,
): Promise<PagedFetchResult> {
  const seen = new Set<string>();
  const collected: GetMessageMessage[] = [];
  const sourceMetadataByMessageId = new Map<string, ExtractedSourceItemMetadata>();
  let receivedBefore: Date | undefined;

  for (let page = 0; page < MAX_SYNC_PAGES; page++) {
    const res = await driver.GetMessages(
      {
        Identifier: mailbox,
        NumMessages: pageSize,
        ReceivedAfter: receivedAfter,
        ReceivedBefore: receivedBefore,
        ...(includeFolders && includeFolders.length > 0 ? { IncludeFolders: [...includeFolders] } : {}),
        ...(excludeFolders && excludeFolders.length > 0 ? { ExcludeFolders: [...excludeFolders] } : {}),
        ContextData: extraContextData,
      },
      credentials,
    );
    if (!res.Success) {
      const msg = res.ErrorMessage || 'GetMessages failed.';
      const sanitizedMsg = SanitizeInboxSyncErrorMessage(msg);
      const status: MJInboxAccountEntity['HealthStatus'] =
        /\b(?:http|status(?:\s+code)?)\s*[:=]?\s*429\b|\b429\s+too\s+many\s+requests\b|throttl|too\s+many\s+requests|rate[\s_-]?limit/i.test(msg)
          ? 'Throttled'
          : /\b(?:http|status(?:\s+code)?)\s*[:=]?\s*401\b|\b401\s+unauthorized\b|invalidauthenticationtoken|expired\s+token|token\s+expired|invalid_grant|interaction_required|requires\s+re-?authentication/i.test(msg)
            ? 'Reauth Required'
            : 'Disconnected';
      throw new InboxChannelError(sanitizedMsg, status, ClassifyProviderFailureKind(msg), ExtractRetryAfterSecondsFromError(msg));
    }
    const batch = res.Messages ?? [];
    const sourceArr = Array.isArray(res.SourceData) ? res.SourceData : [];
    let processedThisPage = 0;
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
      processedThisPage++;
      // F-4: Never ingest provider drafts (e.g. Graph messages with isDraft=true) as sent/received mail.
      if (isDraftSourceItem(sourceArr[i])) {
        continue;
      }
      collected.push(raw);
      const declaredBody = extractDeclaredBodyFromSourceItem(sourceArr[i]);
      const internetMessageId = extractInternetMessageIdFromSourceItem(sourceArr[i]);
      const threadingHeaders = extractThreadingHeadersFromSourceItem(sourceArr[i]);
      const notificationDedup = extractNotificationDedupFromSourceItem(sourceArr[i]);
      const isRead = extractReadStateFromSourceItem(sourceArr[i]);
      const hasAttachments = extractHasAttachmentsFromSourceItem(sourceArr[i]);
      const parentFolderId = extractParentFolderIdFromSourceItem(sourceArr[i]);
      const sender = ExtractSenderFromSourceItem(sourceArr[i]);
      const senderName = sender.Name;
      const senderAddress = sender.Address;
      const sourceTags = extractSourceTagsFromSourceItem(sourceArr[i]);
      const reactions = ParseOutlookGraphReactions(sourceArr[i], {
        Email: mailbox,
        DisplayName: selfDisplayName,
        IsOrgShared: isOrgShared,
      });
      const isEventMessage = IsOutlookEventMessageSource(sourceArr[i]);
      const webLink = extractWebLinkFromSourceItem(sourceArr[i]);
      if (
        declaredBody.ContentType !== 'unknown' ||
        internetMessageId !== null ||
        threadingHeaders.InReplyTo !== null ||
        threadingHeaders.References.length > 0 ||
        isRead !== null ||
        hasAttachments ||
        parentFolderId !== null ||
        senderName !== null ||
        senderAddress !== null ||
        sourceTags.length > 0 ||
        reactions.length > 0 ||
        isEventMessage ||
        notificationDedup !== null ||
        webLink !== null
      ) {
        sourceMetadataByMessageId.set(id, {
          DeclaredBody: declaredBody,
          InternetMessageID: internetMessageId,
          ...(threadingHeaders.InReplyTo ? { InReplyTo: threadingHeaders.InReplyTo } : {}),
          ...(threadingHeaders.References.length > 0 ? { References: threadingHeaders.References } : {}),
          IsRead: isRead,
          HasAttachments: hasAttachments,
          ...(parentFolderId !== null ? { ParentFolderID: parentFolderId } : {}),
          ...(senderName !== null ? { SenderName: senderName } : {}),
          ...(senderAddress !== null ? { SenderAddress: senderAddress } : {}),
          ...(sourceTags.length > 0 ? { SourceTags: sourceTags } : {}),
          ...(reactions.length > 0 ? { Reactions: reactions } : {}),
          ...(isEventMessage ? { IsEventMessage: true, RawEventMessage: sourceArr[i] } : {}),
          ...(notificationDedup ? { NotificationDedup: notificationDedup } : {}),
          ...(webLink ? { WebUrl: webLink } : {}),
        });
      }
    }

    if (batch.length < pageSize || processedThisPage === 0 || !Number.isFinite(oldestMs)) {
      break;
    }
    if (receivedBefore && oldestMs >= receivedBefore.getTime()) {
      break;
    }
    receivedBefore = new Date(oldestMs);
  }

  return { Messages: collected, SourceMetadataByMessageId: sourceMetadataByMessageId };
}

interface ParsedSyncCursor {
  SyncedAtMs: number | null;
  RetryFromMs: number | null;
  RetryFullSync: boolean;
}

function parseIsoTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function parseStoredSyncCursor(cursorJson: string | null | undefined): ParsedSyncCursor {
  if (!cursorJson) {
    return { SyncedAtMs: null, RetryFromMs: null, RetryFullSync: false };
  }
  try {
    const parsed: unknown = JSON.parse(cursorJson);
    if (!parsed || typeof parsed !== 'object') {
      return { SyncedAtMs: null, RetryFromMs: null, RetryFullSync: false };
    }
    const obj = parsed as { syncedAt?: unknown; retryFrom?: unknown; retryFullSync?: unknown };
    return {
      SyncedAtMs: parseIsoTimestampMs(obj.syncedAt),
      RetryFromMs: parseIsoTimestampMs(obj.retryFrom),
      RetryFullSync: obj.retryFullSync === true,
    };
  } catch {
    return { SyncedAtMs: null, RetryFromMs: null, RetryFullSync: false };
  }
}

function parseCursorReceivedAfter(cursorJson: string | null | undefined, forceFullSync: boolean): Date | undefined {
  if (forceFullSync || !cursorJson) return undefined;
  const parsed = parseStoredSyncCursor(cursorJson);
  if (parsed.RetryFullSync) {
    return undefined;
  }
  if (parsed.SyncedAtMs !== null && parsed.RetryFromMs !== null) {
    return new Date(Math.min(parsed.SyncedAtMs, parsed.RetryFromMs));
  }
  if (parsed.RetryFromMs !== null) {
    return new Date(parsed.RetryFromMs);
  }
  if (parsed.SyncedAtMs !== null) {
    return new Date(parsed.SyncedAtMs);
  }
  return undefined;
}

function clearPendingRetryCursor(cursorJson: string | null | undefined): string | null | undefined {
  if (!cursorJson) return cursorJson ?? undefined;
  const parsed = parseStoredSyncCursor(cursorJson);
  if (!parsed.RetryFullSync && parsed.RetryFromMs === null) {
    return cursorJson;
  }
  return parsed.SyncedAtMs !== null
    ? JSON.stringify({ syncedAt: new Date(parsed.SyncedAtMs).toISOString() })
    : null;
}

/**
 * Compute the next persisted `SyncCursorJSON` given the previous stored cursor and the
 * timestamps of handled and failed messages in the current batch.
 *
 * When a failure is at or older than the stored `syncedAt` high-water mark (for example,
 * an MJCollaboration backfill of a newly shared older conversation or a `forceFullSync`
 * failing on an older message), preserves `syncedAt` and records `retryFrom` (or
 * `retryFullSync`) so the next normal incremental sync widens its fetch to retry the
 * failure until it succeeds.
 */
function computeNextSyncCursorJson(
  storedCursorJson: string | null | undefined,
  handledTimestampsMs: ReadonlyArray<number>,
  earliestFailedMs: number | null,
  hasFailedWithoutTimestamp: boolean,
): string | null {
  const stored = parseStoredSyncCursor(storedCursorJson);
  const storedSyncedAtMs = stored.SyncedAtMs;

  if (hasFailedWithoutTimestamp) {
    return storedSyncedAtMs !== null
      ? JSON.stringify({ syncedAt: new Date(storedSyncedAtMs).toISOString(), retryFullSync: true })
      : null;
  }

  if (earliestFailedMs === null) {
    const maxHandledMs = handledTimestampsMs.length > 0 ? Math.max(...handledTimestampsMs) : null;
    const finalSyncedAtMs =
      maxHandledMs !== null
        ? storedSyncedAtMs !== null
          ? Math.max(storedSyncedAtMs, maxHandledMs)
          : maxHandledMs
        : storedSyncedAtMs;
    return finalSyncedAtMs !== null
      ? JSON.stringify({ syncedAt: new Date(finalSyncedAtMs).toISOString() })
      : null;
  }

  const eligible = handledTimestampsMs.filter((t) => t < earliestFailedMs);
  const candidate = eligible.length > 0 ? Math.max(...eligible) : null;

  if (storedSyncedAtMs === null) {
    return candidate !== null ? JSON.stringify({ syncedAt: new Date(candidate).toISOString() }) : null;
  }
  if (storedSyncedAtMs < earliestFailedMs) {
    const advanced = candidate !== null && candidate > storedSyncedAtMs ? candidate : storedSyncedAtMs;
    return JSON.stringify({ syncedAt: new Date(advanced).toISOString() });
  }

  const retryFromMs = candidate !== null ? candidate : earliestFailedMs - RETRY_CURSOR_LOOKBACK_MS;
  return JSON.stringify({
    syncedAt: new Date(storedSyncedAtMs).toISOString(),
    retryFrom: new Date(retryFromMs).toISOString(),
  });
}

function buildProcessedMessage(
  from: string,
  input: InboxDispatchInput,
): ProcessedMessageServer {
  const toRecipients = input.Recipients.filter((r) => (r.Role ?? 'To') === 'To').map((r) => r.Address.trim()).filter(Boolean);
  const cc = input.Recipients.filter((r) => r.Role === 'CC').map((r) => r.Address.trim()).filter(Boolean);
  const bcc = input.Recipients.filter((r) => r.Role === 'BCC').map((r) => r.Address.trim()).filter(Boolean);
  const msg = new ProcessedMessageServer();
  msg.From = from;
  msg.To = toRecipients[0] ?? '';
  msg.ToRecipients = toRecipients;
  msg.CCRecipients = cc.length > 0 ? cc : undefined;
  msg.BCCRecipients = bcc.length > 0 ? bcc : undefined;
  msg.Subject = input.Subject;
  msg.ProcessedSubject = input.Subject;
  const normalizedPlain = NormalizePlainTextBody(input.BodyPlainText ?? '');
  const resolvedHtml = input.BodyHTML?.trim()
    ? NormalizeOutboundInboxHtml(input.BodyHTML)
    : RenderInboxMarkdownToSafeHtml(normalizedPlain) || undefined;
  msg.Body = normalizedPlain;
  msg.ProcessedBody = normalizedPlain;
  msg.HTMLBody = resolvedHtml;
  msg.ProcessedHTMLBody = resolvedHtml;
  if (input.Attachments && input.Attachments.length > 0) {
    msg.Attachments = input.Attachments.map(
      (att): OutboundMessageAttachment => ({
        ID: att.ID,
        FileName: att.FileName,
        ContentType: att.ContentType,
        ContentBase64: att.ContentBase64,
        SizeBytes: att.SizeBytes,
      }),
    );
  }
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
      'Definite',
    );
  }
  if (!ctx.Account.IsActive) {
    throw new InboxChannelError(
      `Inbox account '${ctx.Account.DisplayLabel}' is inactive.`,
      'Disconnected',
      'Definite',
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
      'Definite',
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
        'Definite',
      );
    }
    const verifiedMailbox = token.ExternalEmail?.trim();
    if (!verifiedMailbox) {
      throw new InboxChannelError(
        `Connected account '${ctx.Account.UserConnectedAccountID}' is missing a verified external email identity.`,
        'Reauth Required',
        'Definite',
      );
    }
    const credentials: ProviderCredentialsBase = BuildDelegatedProviderCredentials(token, {
      AllowSend: allowSend,
    });
    return { driver, credentials, mailbox: verifiedMailbox };
  }

  if (ctx.Account.CredentialID) {
    const canUseOrgCredential =
      IsSharedInboxAccountScope(ctx.Account.AccountScope) ||
      (!ctx.Account.OwnerUserID && Boolean(ctx.Account.AgentID));
    if (!canUseOrgCredential) {
      throw new InboxChannelError(
        `Personal Inbox account '${ctx.Account.DisplayLabel}' may not use an organization CredentialID; connect a personal OAuth account instead.`,
        'Reauth Required',
        'Definite',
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
      const rawErrMsg = err instanceof Error ? err.message : String(err);
      const safeErrMsg = SanitizeInboxSyncErrorMessage(rawErrMsg);
      const isPermOrConfigAuthError =
        /not\s*found|unauthorized|forbidden|permission|access\s*denied|decrypt|invalid\s*(?:grant|token|secret|credential)|revoked|expired/i.test(
          rawErrMsg,
        );
      throw new InboxChannelError(
        `Credential '${ctx.Account.CredentialID}' could not be loaded for caller: ${safeErrMsg}`,
        isPermOrConfigAuthError ? 'Reauth Required' : 'Disconnected',
        isPermOrConfigAuthError ? 'Definite' : 'Unknown',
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
        'Definite',
      );
    }
    return { driver, credentials, mailbox: configuredMailbox };
  }

  throw new InboxChannelError(
    `Account '${ctx.Account.DisplayLabel}' has neither UserConnectedAccountID nor an org-scoped CredentialID configured.`,
    'Reauth Required',
    'Definite',
  );
}

@RegisterClass(BaseInboxChannelProvider, 'OutlookGraph')
export class OutlookGraphInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'OutlookGraph';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Mail',
    ConversationModel: 'email-threaded',
    SupportedReplyModes: ['reply', 'reply-all', 'forward'],
    SupportsRecipientEditing: true,
    SupportsSubjectEditing: true,
    ReactionPalette: [],
    SupportsQuoteReply: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: true },
    SupportsDraftSync: true,
    SupportsAttachments: true,
    SupportsOutboundAttachments: true,
    MaxAttachmentSizeBytes: DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
    MaxAttachmentCount: DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
    SupportsCalendar: true,
    SupportsSharedMailbox: false,
    EditableMessages: false,
    PushTransport: 'Webhook',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 180,
    DeletionSemantics: 'ProbeConfirmed',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    // Microsoft Graph has no public /setReaction or /unsetReaction API on Outlook Mail messages
    // (v1.0 and beta both return HTTP 400). Fail closed until Microsoft ships a public Mail reaction API.
    SupportsReactions: false,
    ReactionCapabilities: { ...UNSUPPORTED_REACTION_CAPABILITIES },
    SupportsSourceTags: true,
    SupportsSourceCorrelationMetadata: true,
    SupportsSnoozeFolderMirror: true,
    SupportsArchive: true,
    SupportsDelete: true,
    SupportsTrash: true,
    SupportsRestoreFromTrash: true,
    SupportsEmptyTrash: true,
  };

  public override GetReactionCapabilities(_channelType: InboxChannelType): InboxReactionCapabilities {
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return graphToggleOutlookEmailReaction(ctx, this, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return graphToggleOutlookEmailReaction(ctx, this, input, 'remove');
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, false);
    const receivedAfter = ResolveEffectiveSyncReceivedAfter(
      ctx.Account.SyncCursorJSON,
      ctx.Account.SyncPolicyJSON,
      forceFullSync,
      ctx.MaxSyncLookbackDays,
    );
    const includedFolders = ParseAccountIncludedFolders(ctx.Account.SyncPolicyJSON);
    const fetched = await fetchOutlookMessagesWithReactionExpandFallback(
      driver,
      credentials,
      mailbox,
      receivedAfter,
      { Email: mailbox, ReturnAsPlainText: true, UseImmutableId: true },
      SYNC_PAGE_SIZE,
      GRAPH_SYNC_EXCLUDED_FOLDERS,
      includedFolders,
      ctx.Account.AccountScope === 'Org Shared'
        ? (ctx.Account.DisplayLabel || mailbox)
        : ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser),
      ctx.Account.AccountScope === 'Org Shared',
    );
    const isSharedMailbox = ctx.Account.AccountScope === 'Org Shared';
    const targetSharedMailbox = isSharedMailbox
      ? (ctx.Account.AddressOrHandle?.trim() || mailbox?.trim() || '')
      : '';
    const sharedMessagesBase = targetSharedMailbox
      ? `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(targetSharedMailbox)}/messages`
      : undefined;
    const attachmentsByMessageId = await fetchOutlookMessageAttachmentsBatch(
      driver,
      credentials,
      mailbox,
      fetched.Messages,
      fetched.SourceMetadataByMessageId,
      sharedMessagesBase,
    );
    const meetingInvitesByMessageId = await fetchOutlookMeetingInvitesBatch(
      ctx,
      driver,
      credentials,
      mailbox,
      fetched.Messages,
      fetched.SourceMetadataByMessageId,
      attachmentsByMessageId,
    );
    const sentFolderIds = await resolveSentFolderIdsForMailSync(
      driver,
      credentials,
      mailbox,
      fetched.SourceMetadataByMessageId,
    );
    const result = await persistFetchedMessages(
      { ...ctx, ChannelDriver: this },
      fetched.Messages,
      fetched.SourceMetadataByMessageId,
      attachmentsByMessageId,
      Boolean(fetched.ReactionsSynced),
      sentFolderIds,
      meetingInvitesByMessageId,
    );
    const alreadyCheckedIds = new Set<string>(
      fetched.Messages
        .map((m) => m.ExternalSystemRecordID?.trim())
        .filter((id): id is string => Boolean(id)),
    );
    const readReconcile = await reconcileOutlookReadStateChanges(ctx, receivedAfter, alreadyCheckedIds);
    let optionalRateLimited = readReconcile.RateLimited;
    let optionalReauthRequired = readReconcile.ReauthRequired;
    let optionalRetryAfterSeconds = readReconcile.RetryAfterSeconds;
    let optionalErrorMessage = readReconcile.ErrorMessage;

    if (!optionalRateLimited && !optionalReauthRequired && !ctx.AbortSignal?.aborted) {
      const backfill = await BackfillMissingOutlookAttachmentsForAccount(ctx, driver, credentials, mailbox, alreadyCheckedIds);
      if (backfill.RateLimited) {
        optionalRateLimited = true;
      }
      if (backfill.ReauthRequired) {
        optionalReauthRequired = true;
      }
      if (backfill.RetryAfterSeconds !== undefined) {
        optionalRetryAfterSeconds =
          optionalRetryAfterSeconds === undefined
            ? backfill.RetryAfterSeconds
            : Math.max(optionalRetryAfterSeconds, backfill.RetryAfterSeconds);
      }
      if (backfill.ErrorMessage && !optionalErrorMessage) {
        optionalErrorMessage = backfill.ErrorMessage;
      }
    }

    const combinedRetryAfter =
      result.RetryAfterSeconds !== undefined && optionalRetryAfterSeconds !== undefined
        ? Math.max(result.RetryAfterSeconds, optionalRetryAfterSeconds)
        : (result.RetryAfterSeconds ?? optionalRetryAfterSeconds);
    const combinedErrorHealth: MJInboxAccountEntity['HealthStatus'] | undefined =
      result.ErrorHealthStatus === 'Reauth Required' || optionalReauthRequired
        ? 'Reauth Required'
        : result.ErrorHealthStatus === 'Throttled' || optionalRateLimited
          ? 'Throttled'
          : result.ErrorHealthStatus;
    const combinedErrorMessage =
      result.ErrorMessage && optionalErrorMessage
        ? `${result.ErrorMessage} | ${optionalErrorMessage}`
        : (result.ErrorMessage ?? optionalErrorMessage);

    return {
      ...result,
      ...(combinedErrorMessage ? { ErrorMessage: combinedErrorMessage } : {}),
      ...(combinedErrorHealth ? { ErrorHealthStatus: combinedErrorHealth } : {}),
      ...(combinedRetryAfter !== undefined ? { RetryAfterSeconds: combinedRetryAfter } : {}),
    };
  }

  public override async GetAttachmentContent(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    return outlookGetAttachmentContent(ctx, input);
  }

  public override async GetAttachmentThumbnail(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    return outlookGetAttachmentThumbnail(ctx, input);
  }

  public override async ResolveInlineAttachmentByContentID(
    ctx: InboxChannelProviderContext,
    input: { ProviderMessageID: string; ContentID: string },
  ): Promise<InboxAttachmentContentResult> {
    return outlookResolveInlineAttachmentByContentID(ctx, input);
  }

  public override async ListAccountFolders(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxAccountFolderInfo[]> {
    return graphListAccountFolders(ctx);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, true);
    return dispatchViaCommunicationProvider(driver, credentials, mailbox, input, {
      UseImmutableId: true,
      UseDraftSend: true,
    });
  }

  public override async ApplyAction(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    return graphApplyAction(ctx, input);
  }

  public override async ListDeletedItems(
    ctx: InboxChannelProviderContext,
    options?: { Limit?: number },
  ): Promise<InboxListDeletedItemsProviderResult> {
    return graphListDeletedItems(ctx, this, options?.Limit);
  }

  public override async EmptyTrash(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxEmptyTrashProviderResult> {
    return graphEmptyTrash(ctx);
  }

  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return OUTLOOK_DECLARED_ACTIONS;
  }

  public override async ExecuteProviderAction(
    ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    return graphExecuteOutlookProviderAction(ctx, this, input);
  }

  public override async GetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxGetSourceTagsInput,
  ): Promise<InboxGetSourceTagsResult> {
    return graphGetSourceTags(ctx, input);
  }

  public override async SetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxSetSourceTagsInput,
  ): Promise<InboxSetSourceTagsResult> {
    return graphSetSourceTags(ctx, input);
  }

  public override async WriteSourceCorrelationMetadata(
    ctx: InboxChannelProviderContext,
    input: InboxSourceCorrelationInput,
  ): Promise<InboxSourceCorrelationResult> {
    return graphWriteSourceCorrelationMetadata(ctx, input);
  }

  public override async RespondToCalendarEvent(
    ctx: InboxChannelProviderContext,
    input: InboxCalendarRsvpInput,
  ): Promise<InboxCalendarRsvpResult> {
    return graphRespondToOutlookCalendarEvent(ctx, input);
  }

  public override async SearchDirectoryRecipients(
    ctx: InboxChannelProviderContext,
    query: string,
    limit: number,
  ): Promise<InboxDirectoryRecipientResult[]> {
    return graphSearchDirectoryRecipients(ctx, query, limit);
  }
}

async function fetchOutlookMessagesWithReactionExpandFallback(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  receivedAfter: Date | undefined,
  baseContextData: Record<string, unknown>,
  pageSize: number,
  excludeFolders: ReadonlyArray<string>,
  includeFolders?: ReadonlyArray<string>,
  selfDisplayName?: string | null,
  isOrgShared: boolean = false,
): Promise<PagedFetchResult> {
  try {
    const res = await fetchAllMessagesPaged(
      driver,
      credentials,
      mailbox,
      receivedAfter,
      { ...baseContextData, Expand: OUTLOOK_REACTIONS_EXPAND_CLAUSE },
      pageSize,
      excludeFolders,
      includeFolders,
      selfDisplayName,
      isOrgShared,
    );
    return { ...res, ReactionsSynced: true };
  } catch (err) {
    if (
      err instanceof InboxChannelError &&
      (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Reauth Required')
    ) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    // R3-M10: Only retry without `$expand` on genuine request-shape/unsupported-expand failures,
    // never on throttled/reauth errors or unrelated numeric tokens (such as Retry-After: 400).
    if (/(?:http|status)\s*(?:code\s*)?(?:400|501)\b|\b(?:bad\s*request|not\s*implemented)\b|\$?expand|extendedpropert/i.test(msg)) {
      const res = await fetchAllMessagesPaged(
        driver,
        credentials,
        mailbox,
        receivedAfter,
        baseContextData,
        pageSize,
        excludeFolders,
        includeFolders,
        selfDisplayName,
        isOrgShared,
      );
      return { ...res, ReactionsSynced: false };
    }
    throw err;
  }
}

async function graphToggleOutlookEmailReaction(
  ctx: InboxChannelProviderContext,
  provider: BaseInboxChannelProvider,
  input: InboxMessageReactionInput,
  action: 'add' | 'remove',
): Promise<InboxToggleReactionResult> {
  const channelType = input.ChannelType ?? DeriveSourceChannelKind(ctx.ChannelType);
  const caps = provider.GetReactionCapabilities(channelType);
  const validation = ValidateReactionAgainstCapabilities(caps, input.Emoji || input.ReactionType || '', action);
  if (validation.Valid === false) {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: validation.ErrorMessage,
    };
  }

  const providerMessageId = input.ProviderMessageID?.trim() ?? '';
  if (!providerMessageId || IsPlaceholderProviderMessageId(providerMessageId)) {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: 'Cannot react to an unsent or placeholder Outlook message.',
    };
  }

  const outlookReactionType = MapOutlookEmojiToReactionType(validation.CanonicalEmoji);
  if (!outlookReactionType) {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Reaction '${validation.CanonicalEmoji}' is not supported for Microsoft 365 Outlook Email.`,
    };
  }

  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: resolved.ErrorMessage,
    };
  }

  const endpointAction = action === 'remove' ? 'unsetReaction' : 'setReaction';
  const v1Url = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(providerMessageId)}/${endpointAction}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Prefer: 'IdType="ImmutableId"',
  };
  const body = JSON.stringify({ reactionType: outlookReactionType });

  try {
    let res = await fetch(v1Url, { method: 'POST', headers, body });
    if (res.ok) {
      return { Success: true, PropagatedToSource: true };
    }
    // Graph returns 400 (unknown OData action), 404, 405, or 501 when mail reactions are unsupported on v1.0.
    if (res.status === 400 || res.status === 404 || res.status === 405 || res.status === 501) {
      const betaUrl = v1Url.startsWith(GRAPH_V1_BASE_URL)
        ? `${GRAPH_BETA_BASE_URL}${v1Url.slice(GRAPH_V1_BASE_URL.length)}`
        : null;
      if (betaUrl) {
        res = await fetch(betaUrl, { method: 'POST', headers, body });
        if (res.ok) {
          return { Success: true, PropagatedToSource: true };
        }
      }
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Microsoft Graph does not currently support Outlook email reactions on this tenant/mailbox (HTTP ${res.status}).`,
      };
    }
    if (res.status === 401) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Microsoft 365 authorization expired. Reconnect your Microsoft 365 account to react to emails.',
      };
    }
    if (res.status === 403) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage:
          'Microsoft Graph denied Outlook email reaction (HTTP 403). Verify Mail.ReadWrite permission and tenant reaction policies.',
      };
    }
    const errText = await res.text().catch(() => '');
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Microsoft Graph Outlook reaction failed (HTTP ${res.status}): ${errText.slice(0, 200).trim() || res.statusText}`,
    };
  } catch (err) {
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Microsoft Graph Outlook reaction request failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Declarative Outlook Graph / Shared Mailbox provider actions. */
export const OUTLOOK_DECLARED_ACTIONS: ReadonlyArray<ProviderActionDescriptor> = [
  {
    ActionKey: 'outlook.moveToFolder',
    DisplayName: 'Move to Folder',
    Description: 'Move message(s) in Outlook to a target mail folder (resolved by ID or display name).',
    SemanticAlias: 'MoveBucket',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'folder',
        Label: 'Destination Folder',
        Type: 'folder',
        Required: true,
        DynamicOptionsSource: 'ListAccountFolders',
      },
    ],
  },
  {
    ActionKey: 'outlook.setFlag',
    DisplayName: 'Flag for Follow-Up',
    Description: 'Set or clear the Microsoft Outlook follow-up flag and optional due date.',
    SemanticAlias: 'FlagForFollowUp',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'flagStatus',
        Label: 'Flag Status',
        Type: 'enum',
        Required: true,
        Options: [
          { Value: 'flagged', Label: 'Flagged' },
          { Value: 'complete', Label: 'Complete' },
          { Value: 'notFlagged', Label: 'Clear Flag' },
        ],
      },
      {
        Name: 'dueDateIso',
        Label: 'Due Date (ISO-8601)',
        Type: 'date',
        Required: false,
      },
    ],
  },
  {
    ActionKey: 'outlook.setCategories',
    DisplayName: 'Sync Categories',
    Description: 'Add, remove, or replace Outlook categories on the message(s).',
    SemanticAlias: 'SyncCategory',
    RiskLevel: 'LocalMutation',
    SupportsUndo: false,
    Params: [
      {
        Name: 'categories',
        Label: 'Categories',
        Type: 'label',
        Required: true,
      },
      {
        Name: 'mode',
        Label: 'Update Mode',
        Type: 'enum',
        Required: false,
        Options: [
          { Value: 'add', Label: 'Add' },
          { Value: 'remove', Label: 'Remove' },
          { Value: 'replace', Label: 'Replace' },
        ],
      },
    ],
  },
];

const GRAPH_WELL_KNOWN_FOLDER_NAMES = new Set<string>([
  'inbox',
  'archive',
  'drafts',
  'sentitems',
  'deleteditems',
  'junkemail',
]);

async function graphListAccountFolders(
  ctx: InboxChannelProviderContext,
): Promise<InboxAccountFolderInfo[]> {
  const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, false);
  const res = await driver.ListFolders(
    { IncludeCounts: true, ContextData: { Email: mailbox } },
    credentials,
  );
  if (!res.Success) {
    throw new InboxChannelError(
      res.ErrorMessage || 'Failed to list Microsoft Outlook mail folders.',
      /401|auth|token/i.test(res.ErrorMessage || '') ? 'Reauth Required' : 'Disconnected',
      ClassifyProviderFailureKind(res.ErrorMessage || ''),
    );
  }
  const excludedSet = new Set(GRAPH_SYNC_EXCLUDED_FOLDERS.map((f) => f.toLowerCase()));
  const folders: InboxAccountFolderInfo[] = (res.Folders ?? [])
    .filter((f) => f.Name && !excludedSet.has(f.Name.trim().toLowerCase()))
    .map((f) => ({
      ID: f.ID,
      Name: f.Name,
      DisplayName: f.Name,
      UnreadCount: typeof f.UnreadCount === 'number' ? f.UnreadCount : undefined,
      MessageCount: typeof f.MessageCount === 'number' ? f.MessageCount : undefined,
      IsSystemFolder: Boolean(f.IsSystemFolder),
      SystemFolderType: f.SystemFolderType,
    }));
  return sortOutlookAccountFolders(folders);
}

async function resolveGraphDestinationFolderId(
  ctx: InboxChannelProviderContext,
  provider: BaseInboxChannelProvider,
  rawFolder: string,
): Promise<{ Ok: true; DestinationId: string } | { Ok: false; ErrorMessage: string }> {
  const trimmed = rawFolder.trim();
  if (!trimmed) {
    return { Ok: false, ErrorMessage: 'Destination folder is required for outlook.moveToFolder.' };
  }
  const lower = trimmed.toLowerCase();
  if (GRAPH_WELL_KNOWN_FOLDER_NAMES.has(lower)) {
    return { Ok: true, DestinationId: lower };
  }
  try {
    const folders = await provider.ListAccountFolders(ctx);
    const folderByExactId = new Map<string, InboxAccountFolderInfo>();
    for (const f of folders) {
      folderByExactId.set(f.ID, f);
    }
    const exactId = folderByExactId.get(trimmed);
    if (exactId) {
      return { Ok: true, DestinationId: exactId.ID };
    }
    const byName = folders.find(
      (f) => f.DisplayName.trim().toLowerCase() === lower || f.Name.trim().toLowerCase() === lower,
    );
    if (byName) {
      return { Ok: true, DestinationId: byName.ID };
    }
    if (folders.length > 0) {
      return {
        Ok: false,
        ErrorMessage: `Outlook folder '${trimmed}' not found in account folders.`,
      };
    }
  } catch {
    // Fall back to direct ID when folder listing is unavailable (e.g. direct immutable folder ID).
  }
  return { Ok: true, DestinationId: trimmed };
}

async function graphMoveMessagesToFolder(
  ctx: InboxChannelProviderContext,
  provider: BaseInboxChannelProvider,
  providerMessageIds: ReadonlyArray<string>,
  rawFolder: string,
): Promise<InboxExecuteProviderActionResult> {
  const realIds = providerMessageIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && !IsPlaceholderProviderMessageId(id));
  if (realIds.length === 0) {
    return { Success: true, PropagatedToSource: false };
  }
  const dest = await resolveGraphDestinationFolderId(ctx, provider, rawFolder);
  if (dest.Ok === false) {
    return { Success: false, PropagatedToSource: false, ErrorMessage: dest.ErrorMessage };
  }
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return { Success: false, PropagatedToSource: false, ErrorMessage: resolved.ErrorMessage };
  }

  let movedCount = 0;
  const errors: string[] = [];
  for (const id of realIds) {
    try {
      const moveUrl = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}/move`;
      const res = await fetch(moveUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId"',
        },
        body: JSON.stringify({ destinationId: dest.DestinationId }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        errors.push(
          `Microsoft Graph moveToFolder failed for '${id}' (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
        );
        continue;
      }
      movedCount++;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: movedCount > 0,
    ...(movedCount > 0
      ? {
          UndoToken: {
            previousFolderId: 'inbox',
            destinationId: dest.DestinationId,
            movedCount,
          },
        }
      : {}),
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

async function graphSetMessagesFlag(
  ctx: InboxChannelProviderContext,
  providerMessageIds: ReadonlyArray<string>,
  rawFlagStatus: string,
  dueDateIso?: string | null,
): Promise<InboxExecuteProviderActionResult> {
  const realIds = providerMessageIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && !IsPlaceholderProviderMessageId(id));
  if (realIds.length === 0) {
    return { Success: true, PropagatedToSource: false };
  }
  const flagStatus: 'flagged' | 'complete' | 'notFlagged' =
    rawFlagStatus === 'complete' || rawFlagStatus === 'notFlagged' ? rawFlagStatus : 'flagged';

  let normalizedDueIso: string | null = null;
  if (dueDateIso && dueDateIso.trim()) {
    const parsed = new Date(dueDateIso.trim());
    if (Number.isNaN(parsed.getTime())) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Invalid dueDateIso '${dueDateIso}' for outlook.setFlag.`,
      };
    }
    normalizedDueIso = parsed.toISOString();
  }

  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return { Success: false, PropagatedToSource: false, ErrorMessage: resolved.ErrorMessage };
  }

  const flagPayload: {
    flagStatus: 'flagged' | 'complete' | 'notFlagged';
    dueDateTime?: { dateTime: string; timeZone: string };
  } = {
    flagStatus,
    ...(normalizedDueIso && flagStatus === 'flagged'
      ? { dueDateTime: { dateTime: normalizedDueIso, timeZone: 'UTC' } }
      : {}),
  };

  let updatedCount = 0;
  const errors: string[] = [];
  for (const id of realIds) {
    try {
      const patchUrl = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}`;
      const res = await fetch(patchUrl, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId"',
        },
        body: JSON.stringify({ flag: flagPayload }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        errors.push(
          `Microsoft Graph setFlag failed for '${id}' (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
        );
        continue;
      }
      updatedCount++;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    ...(updatedCount > 0
      ? {
          UndoToken: {
            previousFlagStatus: flagStatus === 'notFlagged' ? 'flagged' : 'notFlagged',
            flagStatus,
            updatedCount,
          },
        }
      : {}),
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

async function graphApplyAction(
  ctx: InboxChannelProviderContext,
  input: InboxChannelActionInput,
): Promise<InboxChannelActionResult> {
  const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
    (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
  );
  const mirrorTargets = (input.SnoozeMirrorTargets ?? []).filter(
    (t) => t.ProviderMessageID.trim().length > 0 && !IsPlaceholderProviderMessageId(t.ProviderMessageID),
  );
  if (input.Action === 'Snooze') {
    if (!input.MirrorSnoozeFolder || mirrorTargets.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const resolved = await resolveGraphRestEndpoint(ctx);
    if (resolved.Ok === false) {
      return {
        Success: false,
        PropagatedToSource: false,
        UpdatedCount: 0,
        ErrorMessage: resolved.ErrorMessage,
      };
    }
    const mailboxKey = ctx.Account.AddressOrHandle?.trim() || ctx.Account.ID;
    const mirrorRes = await MirrorGraphMessagesToSnoozeFolder({
      ProviderName: ctx.ChannelType.DriverClass || 'OutlookGraph',
      CacheKey: BuildSnoozeMirrorCacheKey(
        ctx.ChannelType.DriverClass || 'OutlookGraph',
        ctx.Account.ID,
        mailboxKey,
        GetSnoozeMirrorProviderScope(ctx.Provider),
      ),
      MessagesBaseUrl: resolved.Endpoint.MessagesBaseUrl,
      AccessToken: resolved.Endpoint.AccessToken,
      Targets: mirrorTargets,
    });
    return {
      Success: mirrorRes.Success,
      PropagatedToSource: mirrorRes.PropagatedToSource,
      UpdatedCount: mirrorRes.UpdatedCount,
      SnoozeMirrorOutcomes: mirrorRes.Outcomes,
      ...(mirrorRes.ErrorMessage ? { ErrorMessage: mirrorRes.ErrorMessage } : {}),
    };
  }
  if (realIds.length === 0 && mirrorTargets.length === 0) {
    return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
  }

  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return {
      Success: false,
      PropagatedToSource: false,
      UpdatedCount: 0,
      ErrorMessage: resolved.ErrorMessage,
    };
  }

  let updatedCount = 0;
  const errors: string[] = [];
  const snoozeMirrorOutcomes: InboxSnoozeMirrorOutcome[] = [];
  const handledMirrorMsgIds = new Set<string>();
  const outboundProviderIds = new Set<string>(
    mirrorTargets.filter((t) => t.Direction === 'Outbound').map((t) => t.ProviderMessageID.trim()),
  );

  if (input.Action === 'Reopen' || input.Action === 'Archive' || input.Action === 'Delete') {
    const activeMirrors =
      input.MirrorSnoozeFolder === false ? [] : mirrorTargets.filter((t) => Boolean(t.ExistingMirror));
    if (activeMirrors.length > 0 && input.Action !== 'Delete') {
      const restoreRes = await RestoreGraphMirroredSnoozedMessages({
        MessagesBaseUrl: resolved.Endpoint.MessagesBaseUrl,
        AccessToken: resolved.Endpoint.AccessToken,
        Targets: activeMirrors,
        ArchiveInsteadOfInbox: input.Action === 'Archive',
      });
      updatedCount += restoreRes.UpdatedCount;
      snoozeMirrorOutcomes.push(...restoreRes.Outcomes);
      if (restoreRes.ErrorMessage) {
        errors.push(restoreRes.ErrorMessage);
      }
      for (const t of activeMirrors) {
        handledMirrorMsgIds.add(t.ProviderMessageID.trim());
        if (t.ExistingMirror?.MirroredMessageID) {
          handledMirrorMsgIds.add(t.ExistingMirror.MirroredMessageID.trim());
        }
      }
    }
    // On unsnooze/wake (IsUnsnoozeOnly), operate EXCLUSIVELY on recorded mirror targets so unmirrored
    // or outbound Sent Items messages are never moved into Inbox (H1).
    if (input.Action === 'Reopen' && input.IsUnsnoozeOnly) {
      return {
        Success: errors.length === 0,
        PropagatedToSource: updatedCount > 0,
        UpdatedCount: updatedCount,
        ...(snoozeMirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: snoozeMirrorOutcomes } : {}),
        ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
      };
    }
  }

  const remainingIds = realIds.filter((id) => {
    if (handledMirrorMsgIds.has(id)) return false;
    if ((input.Action === 'Archive' || input.Action === 'Reopen') && outboundProviderIds.has(id)) {
      return false;
    }
    return true;
  });
  for (const id of remainingIds) {
    try {
      let url = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}`;
      let method: 'PATCH' | 'POST' | 'DELETE' = 'PATCH';
      let body: Record<string, unknown> | undefined;

      if (input.Action === 'MarkRead' || input.Action === 'MarkUnread') {
        body = { isRead: input.Action === 'MarkRead' };
      } else if (input.Action === 'Star' || input.Action === 'Unstar') {
        body = { flag: { flagStatus: input.Action === 'Star' ? 'flagged' : 'notFlagged' } };
      } else if (input.Action === 'Archive' || input.Action === 'Reopen') {
        method = 'POST';
        url = `${url}/move`;
        body = { destinationId: input.Action === 'Archive' ? 'archive' : 'inbox' };
      } else if (input.Action === 'Delete') {
        method = 'POST';
        url = `${url}/move`;
        body = { destinationId: 'deleteditems' };
      } else if (input.Action === 'Restore') {
        method = 'POST';
        url = `${url}/move`;
        body = { destinationId: 'inbox' };
      } else if (input.Action === 'PermanentDelete') {
        method = 'DELETE';
        body = undefined;
      } else {
        continue;
      }

      const timeoutSignal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(SNOOZE_MIRROR_HTTP_TIMEOUT_MS)
          : undefined;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const res = await fetch(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(timeoutSignal ? { signal: timeoutSignal } : {}),
      });
      if (!res.ok && !(input.Action === 'PermanentDelete' && res.status === 404)) {
        const errBody = await res.text().catch(() => '');
        errors.push(
          `Microsoft Graph ApplyAction(${input.Action}) failed for '${id}' (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
        );
        continue;
      }
      updatedCount++;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    UpdatedCount: updatedCount,
    ...(snoozeMirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: snoozeMirrorOutcomes } : {}),
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

/** Maximum deleted items fetched per provider refresh of the `Deleted` view. */
const GRAPH_DELETED_ITEMS_PAGE_SIZE = 50; // bounded interactive page size for Deleted Items listing
/** Maximum Graph deleted-item pages walked during `EmptyTrash`. */
const GRAPH_EMPTY_TRASH_MAX_PAGES = 20; // covers up to 1,000 items per empty-trash call without runaway loops
/** HTTP timeout in ms for Graph Deleted Items list and batch-delete calls. */
const GRAPH_TRASH_FETCH_TIMEOUT_MS = 30_000; // prevents hung network calls from stalling Empty Deleted / Trash refresh

interface GraphDeletedMessageRow {
  id?: string;
  conversationId?: string;
  subject?: string;
  bodyPreview?: string;
  internetMessageId?: string;
  receivedDateTime?: string;
  sentDateTime?: string;
  isRead?: boolean;
  from?: { emailAddress?: { name?: string; address?: string } };
  toRecipients?: Array<{ emailAddress?: { name?: string; address?: string } }>;
  ccRecipients?: Array<{ emailAddress?: { name?: string; address?: string } }>;
}

function buildGraphMailFoldersBaseUrl(messagesBaseUrl: string): string {
  return messagesBaseUrl.replace(/\/messages\/?$/i, '/mailFolders');
}

function buildGraphBatchSubRequestBasePath(messagesBaseUrl: string): string {
  try {
    const parsed = new URL(messagesBaseUrl);
    return parsed.pathname.replace(/^\/(?:v1\.0|beta)/i, '');
  } catch {
    return messagesBaseUrl.replace(/^https?:\/\/[^/]+\/(?:v1\.0|beta)/i, '');
  }
}

function buildGraphBatchEndpointUrl(messagesBaseUrl: string): string {
  try {
    const parsed = new URL(messagesBaseUrl);
    const versionMatch = /^\/(v1\.0|beta)\b/i.exec(parsed.pathname);
    const versionPrefix = versionMatch ? `/${versionMatch[1]}` : '/v1.0';
    return `${parsed.origin}${versionPrefix}/$batch`;
  } catch {
    return `${GRAPH_V1_BASE_URL}/$batch`;
  }
}

async function graphListDeletedItems(
  ctx: InboxChannelProviderContext,
  driver: BaseInboxChannelProvider,
  limit = GRAPH_DELETED_ITEMS_PAGE_SIZE,
): Promise<InboxListDeletedItemsProviderResult> {
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return {
      Success: false,
      SyncedThreads: 0,
      SyncedMessages: 0,
      ErrorMessage: resolved.ErrorMessage,
    };
  }
  const safeLimit = Math.max(1, Math.min(GRAPH_DELETED_ITEMS_PAGE_SIZE, Math.floor(limit || GRAPH_DELETED_ITEMS_PAGE_SIZE)));
  const foldersBase = buildGraphMailFoldersBaseUrl(resolved.Endpoint.MessagesBaseUrl);
  const select = 'id,conversationId,subject,bodyPreview,internetMessageId,receivedDateTime,sentDateTime,isRead,from,toRecipients,ccRecipients';
  const url = `${foldersBase}/deleteditems/messages?$top=${safeLimit}&$orderby=receivedDateTime%20desc&$select=${select}`;
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(GRAPH_TRASH_FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
      },
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        Success: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ErrorMessage: `Microsoft Graph deleteditems fetch failed (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
      };
    }
    const payload = (await res.json()) as { value?: GraphDeletedMessageRow[] };
    const rows = Array.isArray(payload.value) ? payload.value : [];
    if (rows.length === 0) {
      return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
    }
    const mailboxLower = (ctx.Account.AddressOrHandle ?? '').trim().toLowerCase();
    const items: NormalizedSyncItem[] = [];
    for (const row of rows) {
      const msgId = row.id?.trim();
      if (!msgId) continue;
      const senderAddr = row.from?.emailAddress?.address?.trim() ?? '';
      const senderName = row.from?.emailAddress?.name?.trim() || senderAddr || null;
      const isOutbound = Boolean(mailboxLower && senderAddr && senderAddr.toLowerCase() === mailboxLower);
      const recipients: InboxRecipient[] = [];
      for (const r of row.toRecipients ?? []) {
        const addr = r.emailAddress?.address?.trim();
        if (addr) recipients.push({ Name: r.emailAddress?.name?.trim() || undefined, Address: addr, Role: 'To', IsExternal: false });
      }
      for (const r of row.ccRecipients ?? []) {
        const addr = r.emailAddress?.address?.trim();
        if (addr) recipients.push({ Name: r.emailAddress?.name?.trim() || undefined, Address: addr, Role: 'CC', IsExternal: false });
      }
      const receivedAt = row.receivedDateTime ? new Date(row.receivedDateTime) : null;
      const sentAt = row.sentDateTime ? new Date(row.sentDateTime) : receivedAt;
      items.push({
        ProviderThreadID: row.conversationId?.trim() || msgId,
        ProviderMessageID: msgId,
        InternetMessageID: row.internetMessageId?.trim() || null,
        SourceChannelKind: 'Email',
        Direction: isOutbound ? 'Outbound' : 'Inbound',
        SenderName: senderName,
        SenderAddress: senderAddr || null,
        Recipients: recipients,
        Subject: row.subject?.trim() || '(No subject)',
        BodyPlainText: row.bodyPreview?.trim() || '',
        SentAt: sentAt && !Number.isNaN(sentAt.getTime()) ? sentAt : null,
        ReceivedAt: receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt : null,
        IsRead: row.isRead === true,
        HasExplicitReadState: typeof row.isRead === 'boolean',
        IsDeleted: true,
        CursorTimestampMs: receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt.getTime() : null,
      });
    }
    const persisted = await PersistNormalizedSyncItems(
      { ...ctx, ChannelDriver: driver },
      items,
      'OutlookGraph.ListDeletedItems',
    );
    return {
      Success: true,
      SyncedThreads: persisted.SyncedThreads,
      SyncedMessages: persisted.SyncedMessages,
    };
  } catch (err) {
    return {
      Success: false,
      SyncedThreads: 0,
      SyncedMessages: 0,
      ErrorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

async function graphEmptyTrash(
  ctx: InboxChannelProviderContext,
): Promise<InboxEmptyTrashProviderResult> {
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return {
      Success: false,
      PropagatedToSource: false,
      DeletedCount: 0,
      ErrorMessage: resolved.ErrorMessage,
    };
  }
  const foldersBase = buildGraphMailFoldersBaseUrl(resolved.Endpoint.MessagesBaseUrl);
  const subReqBase = buildGraphBatchSubRequestBasePath(resolved.Endpoint.MessagesBaseUrl);
  const batchEndpointUrl = buildGraphBatchEndpointUrl(resolved.Endpoint.MessagesBaseUrl);
  const messageIds: string[] = [];
  let nextUrl: string | null = `${foldersBase}/deleteditems/messages?$select=id&$top=${GRAPH_DELETED_ITEMS_PAGE_SIZE}`;
  const errors: string[] = [];

  for (let page = 0; page < GRAPH_EMPTY_TRASH_MAX_PAGES && nextUrl; page++) {
    try {
      const res = await fetch(nextUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(GRAPH_TRASH_FETCH_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId"',
        },
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        return {
          Success: false,
          PropagatedToSource: false,
          DeletedCount: 0,
          ErrorMessage: `Microsoft Graph deleteditems enumeration failed (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
        };
      }
      const data = (await res.json()) as { value?: Array<{ id?: string }>; '@odata.nextLink'?: string };
      for (const row of data.value ?? []) {
        if (row.id?.trim()) messageIds.push(row.id.trim());
      }
      nextUrl = typeof data['@odata.nextLink'] === 'string' && data['@odata.nextLink'].trim()
        ? data['@odata.nextLink'].trim()
        : null;
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        DeletedCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
  const hasMore = Boolean(nextUrl);

  if (messageIds.length === 0) {
    return { Success: !hasMore, PropagatedToSource: true, DeletedCount: 0, ...(hasMore ? { HasMore: true } : {}) };
  }

  let deletedCount = 0;
  for (let i = 0; i < messageIds.length; i += GRAPH_BATCH_CHUNK_SIZE) {
    const chunk = messageIds.slice(i, i + GRAPH_BATCH_CHUNK_SIZE);
    const expectedIds = chunk.map((_id, idx) => String(idx + 1));
    const batchBody = {
      requests: chunk.map((id, idx) => ({
        id: expectedIds[idx]!,
        method: 'DELETE',
        url: `${subReqBase}/${encodeURIComponent(id)}`,
      })),
    };
    try {
      const batchRes = await fetch(batchEndpointUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(GRAPH_TRASH_FETCH_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId"',
        },
        body: JSON.stringify(batchBody),
      });
      if (batchRes.ok) {
        const batchJson = (await batchRes.json()) as {
          responses?: Array<{ id?: string; status?: number }>;
        };
        const responseById = new Map<string, number>();
        for (const r of batchJson.responses ?? []) {
          if (typeof r.id === 'string' && typeof r.status === 'number') {
            responseById.set(r.id, r.status);
          }
        }
        for (const expectedId of expectedIds) {
          const status = responseById.get(expectedId);
          if (typeof status === 'number' && ((status >= 200 && status < 300) || status === 404)) {
            deletedCount++;
          } else {
            errors.push(
              `Graph batch DELETE sub-request ${expectedId} ${status === undefined ? 'was missing from batch response' : `returned HTTP ${status}`}`,
            );
          }
        }
        continue;
      }
      // Fallback to individual DELETE calls when $batch is unavailable
      for (const id of chunk) {
        const singleRes = await fetch(`${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          signal: AbortSignal.timeout(GRAPH_TRASH_FETCH_TIMEOUT_MS),
          headers: {
            Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
            Accept: 'application/json',
            Prefer: 'IdType="ImmutableId"',
          },
        });
        if (singleRes.ok || singleRes.status === 404) {
          deletedCount++;
        } else {
          errors.push(`Graph DELETE failed for '${id}' (HTTP ${singleRes.status})`);
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (hasMore) {
    errors.push(
      'Deleted items folder has more items than could be emptied in one pass; run Empty Deleted again to finish.',
    );
  }
  return {
    Success: errors.length === 0 && !hasMore,
    PropagatedToSource: deletedCount > 0,
    DeletedCount: deletedCount,
    ...(hasMore ? { HasMore: true } : {}),
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

function extractCategoriesParam(
  params: InboxExecuteProviderActionInput['Params'],
): string[] {
  const raw = params?.['categories'] ?? params?.['tags'];
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

async function graphExecuteOutlookProviderAction(
  ctx: InboxChannelProviderContext,
  provider: BaseInboxChannelProvider,
  input: InboxExecuteProviderActionInput,
): Promise<InboxExecuteProviderActionResult> {
  const key = input.ActionKey.trim().toLowerCase();
  if (key === 'outlook.movetofolder') {
    const rawFolder =
      (typeof input.Params?.['folder'] === 'string' ? input.Params['folder'] : '') ||
      (typeof input.Params?.['destinationId'] === 'string' ? input.Params['destinationId'] : '') ||
      (typeof input.Params?.['destinationFolderId'] === 'string' ? input.Params['destinationFolderId'] : '') ||
      (typeof input.Params?.['folderName'] === 'string' ? input.Params['folderName'] : '');
    return graphMoveMessagesToFolder(ctx, provider, input.ProviderMessageIDs, rawFolder);
  }
  if (key === 'outlook.setflag') {
    const flagStatus =
      typeof input.Params?.['flagStatus'] === 'string' ? input.Params['flagStatus'] : 'flagged';
    const dueDateIso =
      typeof input.Params?.['dueDateIso'] === 'string'
        ? input.Params['dueDateIso']
        : typeof input.Params?.['dueDateTime'] === 'string'
          ? input.Params['dueDateTime']
          : null;
    return graphSetMessagesFlag(ctx, input.ProviderMessageIDs, flagStatus, dueDateIso);
  }
  if (key === 'outlook.setcategories') {
    const categories = extractCategoriesParam(input.Params);
    const rawMode = typeof input.Params?.['mode'] === 'string' ? input.Params['mode'].trim().toLowerCase() : 'add';
    const mode: 'add' | 'remove' | 'replace' =
      rawMode === 'remove' || rawMode === 'replace' ? rawMode : 'add';
    const res = await provider.SetSourceTags(ctx, {
      ThreadProviderID: input.ThreadProviderID,
      ProviderMessageIDs: input.ProviderMessageIDs,
      Tags: categories,
      Mode: mode,
    });
    return {
      Success: res.Success,
      PropagatedToSource: res.PropagatedToSource,
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }
  return {
    Success: false,
    PropagatedToSource: false,
    ErrorMessage: `Channel driver '${provider.DriverClass}' does not support provider action '${input.ActionKey}'.`,
  };
}

interface GraphRestEndpointInfo {
  AccessToken: string;
  MessagesBaseUrl: string;
}

async function resolveGraphRestEndpoint(
  ctx: InboxChannelProviderContext,
): Promise<{ Ok: true; Endpoint: GraphRestEndpointInfo } | { Ok: false; ErrorMessage: string }> {
  try {
    const isSharedMailbox =
      ctx.ChannelType.DriverClass === 'SharedMailbox' || ctx.Account.AccountScope === 'Org Shared';
    const { credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, isSharedMailbox);
    const delegatedToken = extractDelegatedAccessToken(credentials);
    if (delegatedToken) {
      const targetSharedMailbox = isSharedMailbox
        ? (ctx.Account.AddressOrHandle?.trim() || mailbox?.trim() || '')
        : '';
      return {
        Ok: true,
        Endpoint: {
          AccessToken: delegatedToken,
          MessagesBaseUrl: targetSharedMailbox
            ? `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(targetSharedMailbox)}/messages`
            : `${GRAPH_V1_BASE_URL}/me/messages`,
        },
      };
    }
    const rec = credentials as Record<string, unknown>;
    const appAccessToken =
      typeof rec['accessToken'] === 'string' && rec['accessToken'].trim()
        ? rec['accessToken'].trim()
        : null;
    if (appAccessToken && mailbox) {
      return {
        Ok: true,
        Endpoint: {
          AccessToken: appAccessToken,
          MessagesBaseUrl: `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(mailbox)}/messages`,
        },
      };
    }
    return {
      Ok: false,
      ErrorMessage: 'Microsoft Graph REST access token is unavailable for this account.',
    };
  } catch (err) {
    return {
      Ok: false,
      ErrorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

async function fetchGraphCategoriesForMessage(
  endpoint: GraphRestEndpointInfo,
  providerMessageId: string,
): Promise<InboxGetSourceTagsResult> {
  try {
    const url = `${endpoint.MessagesBaseUrl}/${encodeURIComponent(providerMessageId)}?$select=categories`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${endpoint.AccessToken}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
      },
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        Success: false,
        Tags: [],
        ErrorMessage: `Microsoft Graph GetSourceTags failed (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
      };
    }
    const payload = (await res.json()) as { categories?: unknown };
    const categories = Array.isArray(payload.categories)
      ? payload.categories.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : [];
    return {
      Success: true,
      Tags: ComputeMergedSourceTags([], categories, 'replace').map((Name) => ({ Name })),
    };
  } catch (err) {
    return {
      Success: false,
      Tags: [],
      ErrorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

async function graphGetSourceTags(
  ctx: InboxChannelProviderContext,
  input: InboxGetSourceTagsInput,
): Promise<InboxGetSourceTagsResult> {
  const messageId = input.ProviderMessageID?.trim();
  if (!messageId || IsPlaceholderProviderMessageId(messageId)) {
    return { Success: true, Tags: [] };
  }
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return { Success: false, Tags: [], ErrorMessage: resolved.ErrorMessage };
  }
  return fetchGraphCategoriesForMessage(resolved.Endpoint, messageId);
}

async function graphSetSourceTags(
  ctx: InboxChannelProviderContext,
  input: InboxSetSourceTagsInput,
): Promise<InboxSetSourceTagsResult> {
  const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
    (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
  );
  if (realIds.length === 0) {
    return { Success: true, PropagatedToSource: false, AppliedTags: [], UpdatedCount: 0 };
  }
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return {
      Success: false,
      PropagatedToSource: false,
      AppliedTags: [],
      UpdatedCount: 0,
      ErrorMessage: resolved.ErrorMessage,
    };
  }

  let updatedCount = 0;
  let lastApplied: string[] = [];
  const errors: string[] = [];

  for (const id of realIds) {
    try {
      let existingNames: string[] = [];
      if (input.Mode === 'add' || input.Mode === 'remove') {
        const current = await fetchGraphCategoriesForMessage(resolved.Endpoint, id);
        if (!current.Success) {
          errors.push(current.ErrorMessage ?? `Failed to read current categories for message '${id}'.`);
          continue;
        }
        existingNames = current.Tags.map((t) => t.Name);
      }
      const nextCategories = ComputeMergedSourceTags(existingNames, input.Tags, input.Mode);
      const patchUrl = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}`;
      const res = await fetch(patchUrl, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId"',
        },
        body: JSON.stringify({ categories: nextCategories }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        errors.push(
          `Microsoft Graph SetSourceTags failed for '${id}' (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
        );
        continue;
      }
      updatedCount++;
      lastApplied = nextCategories;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    AppliedTags: lastApplied,
    UpdatedCount: updatedCount,
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

async function graphWriteSourceCorrelationMetadata(
  ctx: InboxChannelProviderContext,
  input: InboxSourceCorrelationInput,
): Promise<InboxSourceCorrelationResult> {
  const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
    (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
  );
  if (realIds.length === 0) {
    return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
  }
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return {
      Success: false,
      PropagatedToSource: false,
      UpdatedCount: 0,
      ErrorMessage: resolved.ErrorMessage,
    };
  }

  let updatedCount = 0;
  const errors: string[] = [];

  for (const id of realIds) {
    try {
      const mjMessageId = input.MJMessageIDs?.[id];
      const baseFields: Record<string, string> = {
        mjThreadId: input.MJThreadID,
        ...(mjMessageId ? { mjMessageId } : {}),
        ...(input.MJRecordUrl ? { mjRecordUrl: input.MJRecordUrl } : {}),
      };
      const postUrl = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}/extensions`;
      const postRes = await fetch(postUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId"',
        },
        body: JSON.stringify({
          '@odata.type': 'microsoft.graph.openTypeExtension',
          extensionName: MJ_INBOX_GRAPH_EXTENSION_NAME,
          ...baseFields,
        }),
      });
      if (postRes.ok) {
        updatedCount++;
        continue;
      }
      if (postRes.status === 409) {
        const patchUrl = `${resolved.Endpoint.MessagesBaseUrl}/${encodeURIComponent(id)}/extensions/${encodeURIComponent(MJ_INBOX_GRAPH_EXTENSION_NAME)}`;
        const patchRes = await fetch(patchUrl, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Prefer: 'IdType="ImmutableId"',
          },
          body: JSON.stringify(baseFields),
        });
        if (patchRes.ok) {
          updatedCount++;
          continue;
        }
        const patchErr = await patchRes.text().catch(() => '');
        errors.push(
          `Microsoft Graph correlation PATCH failed for '${id}' (HTTP ${patchRes.status}): ${patchErr.slice(0, 200).trim() || patchRes.statusText}`,
        );
        continue;
      }
      const postErr = await postRes.text().catch(() => '');
      errors.push(
        `Microsoft Graph correlation POST failed for '${id}' (HTTP ${postRes.status}): ${postErr.slice(0, 200).trim() || postRes.statusText}`,
      );
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    Success: errors.length === 0,
    PropagatedToSource: updatedCount > 0,
    UpdatedCount: updatedCount,
    ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
  };
}

function extractDelegatedAccessToken(credentials: ProviderCredentialsBase): string | null {
  const rec = credentials as Record<string, unknown>;
  const token =
    typeof rec['delegatedAccessToken'] === 'string' && rec['delegatedAccessToken'].trim()
      ? rec['delegatedAccessToken'].trim()
      : typeof rec['accessToken'] === 'string' && rec['accessToken'].trim()
        ? rec['accessToken'].trim()
        : null;
  return rec['useDelegatedMeEndpoint'] === true ? token : null;
}

function normalizeProviderContentId(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  if (/^cid:/i.test(cleaned)) {
    cleaned = cleaned.slice(4).trim();
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned.toLowerCase();
}

const MAX_OUTLOOK_ATTACHMENT_PAGES = 5; // bounds @odata.nextLink pagination per message during attachment metadata sync
const OUTLOOK_ATTACHMENT_SELECT_WITH_SUBTYPE_CID =
  'id,name,contentType,size,isInline,microsoft.graph.fileAttachment/contentId';
const OUTLOOK_ATTACHMENT_SELECT_BASE_FIELDS = 'id,name,contentType,size,isInline';
const OUTLOOK_ATTACHMENT_BACKFILL_LIMIT = 40; // bounds per-sync healing of previously ingested Outlook rows with AttachmentsJSON IS NULL

interface GraphOutlookAttachmentItem {
  '@odata.type'?: string;
  id?: string;
  name?: string;
  contentType?: string;
  size?: number;
  isInline?: boolean;
  contentId?: string;
  'microsoft.graph.fileAttachment/contentId'?: string;
  sourceUrl?: string;
}

function mapGraphOutlookAttachmentItems(
  items: ReadonlyArray<GraphOutlookAttachmentItem>,
): PersistedInboxAttachmentMetadata[] {
  const out: PersistedInboxAttachmentMetadata[] = [];
  const seenIds = new Set<string>();
  for (const att of items) {
    const id = att.id?.trim();
    const rawCid = att.contentId ?? att['microsoft.graph.fileAttachment/contentId'];
    const normCid = normalizeProviderContentId(rawCid);
    if (!id || seenIds.has(id) || !(att.name || normCid)) {
      continue;
    }
    seenIds.add(id);
    const odataType = (att['@odata.type'] ?? '').toLowerCase();
    const isReference = odataType.includes('referenceattachment');
    const safeExternalUrl = isReference ? ValidateSafeHttpsUrl(att.sourceUrl) : null;
    // Trust Graph's authoritative `isInline` flag — regular attachments (e.g. Gmail-sent PDFs)
    // frequently carry a `contentId` with `isInline: false` and must remain visible as attachments.
    const isInline = att.isInline === true;
    const fileName = att.name || normCid || 'attachment';
    out.push({
      ID: id,
      FileName: fileName,
      ContentType: InferAttachmentMimeType(fileName, att.contentType),
      SizeBytes: typeof att.size === 'number' && Number.isFinite(att.size) ? att.size : 0,
      IsInline: isInline,
      AttachmentKind: isReference ? 'Reference' : 'File',
      ...(normCid ? { ContentID: normCid } : {}),
      ...(safeExternalUrl
        ? {
            ExternalUrl: safeExternalUrl,
            SourceLabel: InferAttachmentSourceLabel(safeExternalUrl) ?? 'OneDrive',
          }
        : {}),
    });
  }
  return out;
}

async function fetchOutlookAttachmentMetadataWithStatus(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  providerMessageId: string,
  messagesBaseUrl: string = `${GRAPH_V1_BASE_URL}/me/messages`,
): Promise<
  | { Ok: true; Items: PersistedInboxAttachmentMetadata[] }
  | { Ok: false; RateLimited?: boolean; ReauthRequired?: boolean; RetryAfterSeconds?: number; StatusCode?: number }
> {
  const delegatedToken = extractDelegatedAccessToken(credentials);
  if (delegatedToken) {
    let cleanBase = messagesBaseUrl;
    while (cleanBase.endsWith('/')) {
      cleanBase = cleanBase.slice(0, -1);
    }
    const baseUrl = `${cleanBase}/${encodeURIComponent(providerMessageId)}/attachments`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${delegatedToken}`,
      Accept: 'application/json',
      Prefer: 'IdType="ImmutableId"',
    };

    const fetchPage = async (url: string): Promise<Response> =>
      fetch(url, { method: 'GET', headers });

    let firstUrl = `${baseUrl}?$select=${OUTLOOK_ATTACHMENT_SELECT_WITH_SUBTYPE_CID}`;
    let res = await fetchPage(firstUrl);
    if (res.status === 400) {
      const errText = await res.text().catch(() => '');
      LogError(
        `Inbox OutlookGraph attachment subtype $select returned HTTP 400 for message '${providerMessageId}' (${errText.slice(0, 200).trim() || res.statusText}); retrying with base $select fields.`,
      );
      firstUrl = `${baseUrl}?$select=${OUTLOOK_ATTACHMENT_SELECT_BASE_FIELDS}`;
      res = await fetchPage(firstUrl);
    }
    if (!res.ok) {
      const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
      const errText = await res.text().catch(() => '');
      LogError(
        `Inbox OutlookGraph failed to list attachments for message '${providerMessageId}' (HTTP ${res.status}): ${SanitizeInboxSyncErrorMessage(errText.slice(0, 200).trim() || res.statusText)}`,
      );
      return {
        Ok: false,
        StatusCode: res.status,
        RateLimited: res.status === 429 || (res.status === 503 && retryAfterSeconds !== undefined) || retryAfterSeconds !== undefined,
        ReauthRequired: res.status === 401,
        RetryAfterSeconds: retryAfterSeconds,
      };
    }

    const collected: GraphOutlookAttachmentItem[] = [];
    let currentRes: Response | null = res;
    for (let page = 0; page < MAX_OUTLOOK_ATTACHMENT_PAGES && currentRes; page++) {
      const payload = (await currentRes.json()) as {
        value?: GraphOutlookAttachmentItem[];
        '@odata.nextLink'?: unknown;
      };
      if (Array.isArray(payload.value)) {
        collected.push(...payload.value);
      }
      const nextLink =
        typeof payload['@odata.nextLink'] === 'string' && payload['@odata.nextLink'].trim()
          ? payload['@odata.nextLink'].trim()
          : null;
      if (!nextLink || !nextLink.startsWith(`${GRAPH_V1_BASE_URL}/`) || page + 1 >= MAX_OUTLOOK_ATTACHMENT_PAGES) {
        break;
      }
      const nextRes = await fetchPage(nextLink);
      if (!nextRes.ok) {
        const retryAfterSeconds = ParseRetryAfterSeconds(nextRes.headers.get('retry-after'));
        const errText = await nextRes.text().catch(() => '');
        LogError(
          `Inbox OutlookGraph attachment pagination failed for message '${providerMessageId}' (HTTP ${nextRes.status}): ${SanitizeInboxSyncErrorMessage(errText.slice(0, 200).trim() || nextRes.statusText)}`,
        );
        return {
          Ok: false,
          StatusCode: nextRes.status,
          RateLimited: nextRes.status === 429 || (nextRes.status === 503 && retryAfterSeconds !== undefined) || retryAfterSeconds !== undefined,
          ReauthRequired: nextRes.status === 401,
          RetryAfterSeconds: retryAfterSeconds,
        };
      }
      currentRes = nextRes;
    }

    return { Ok: true, Items: mapGraphOutlookAttachmentItems(collected) };
  }

  const listed = await driver.ListAttachments(
    { MessageID: providerMessageId, ContextData: { Email: mailbox, UseImmutableId: true } },
    credentials,
  );
  if (!listed.Success || !Array.isArray(listed.Attachments)) {
    if (listed.ErrorMessage) {
      LogError(
        `Inbox OutlookGraph driver.ListAttachments failed for message '${providerMessageId}': ${listed.ErrorMessage}`,
      );
    }
    return { Ok: false };
  }
  return {
    Ok: true,
    Items: listed.Attachments
      .filter((att) => Boolean(att.ID && (att.Filename || att.ContentID)))
      .map((att) => {
        const normCid = normalizeProviderContentId(att.ContentID);
        const isInline = att.IsInline === true;
        const fileName = att.Filename || normCid || 'attachment';
        return {
          ID: att.ID,
          FileName: fileName,
          ContentType: InferAttachmentMimeType(fileName, att.ContentType),
          SizeBytes: typeof att.Size === 'number' ? att.Size : 0,
          IsInline: isInline,
          AttachmentKind: 'File' as const,
          ...(normCid ? { ContentID: normCid } : {}),
        };
      }),
  };
}

/**
 * Fetch attachment metadata for a single Outlook message without downloading multi-megabyte
 * `contentBytes`. In Microsoft Graph OData v4, `contentId` exists only on the derived subtype
 * `microsoft.graph.fileAttachment` (not base `microsoft.graph.attachment`), so this uses the
 * subtype-cast `$select` and falls back to base `$select` (never unfiltered `/attachments`) if
 * Graph rejects the cast with HTTP 400, logging any non-2xx failure via `LogError`.
 */
export async function FetchOutlookAttachmentMetadataForMessage(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  providerMessageId: string,
  messagesBaseUrl: string = `${GRAPH_V1_BASE_URL}/me/messages`,
): Promise<PersistedInboxAttachmentMetadata[]> {
  const res = await fetchOutlookAttachmentMetadataWithStatus(
    driver,
    credentials,
    mailbox,
    providerMessageId,
    messagesBaseUrl,
  );
  return res.Ok ? res.Items : [];
}

async function fetchOutlookAttachmentMetadataForMessage(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  providerMessageId: string,
  messagesBaseUrl?: string,
): Promise<PersistedInboxAttachmentMetadata[]> {
  return FetchOutlookAttachmentMetadataForMessage(driver, credentials, mailbox, providerMessageId, messagesBaseUrl);
}

async function outlookGetAttachmentContent(
  ctx: InboxChannelProviderContext,
  input: {
    ProviderMessageID: string;
    AttachmentID: string;
    Attachment?: PersistedInboxAttachmentMetadata;
    MetadataJSON?: string | null;
  },
): Promise<InboxAttachmentContentResult> {
  const isSharedMailbox =
    ctx.ChannelType.DriverClass === 'SharedMailbox' || ctx.Account.AccountScope === 'Org Shared';
  const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, isSharedMailbox);
  const delegatedToken = extractDelegatedAccessToken(credentials);
  if (delegatedToken) {
    const targetSharedMailbox = isSharedMailbox
      ? (ctx.Account.AddressOrHandle?.trim() || mailbox?.trim() || '')
      : '';
    const messagesBase = targetSharedMailbox
      ? `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(targetSharedMailbox)}/messages`
      : `${GRAPH_V1_BASE_URL}/me/messages`;
    const url = `${messagesBase}/${encodeURIComponent(input.ProviderMessageID)}/attachments/${encodeURIComponent(input.AttachmentID)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${delegatedToken}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
      },
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        Success: false,
        ErrorMessage: `Microsoft Graph attachment download failed (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
      };
    }
    const payload = (await res.json()) as {
      name?: string;
      contentType?: string;
      contentBytes?: string;
      size?: number;
      sourceUrl?: string;
    };
    if (!payload.contentBytes) {
      const safeExternalUrl = ValidateSafeHttpsUrl(payload.sourceUrl ?? input.Attachment?.ExternalUrl);
      if (safeExternalUrl) {
        const resolvedName = payload.name || input.Attachment?.FileName || 'attachment';
        const resolvedType = InferAttachmentMimeType(
          resolvedName,
          payload.contentType || input.Attachment?.ContentType || 'application/octet-stream',
        );
        if (isMicrosoftCloudDriveHost(safeExternalUrl)) {
          const driveResolved = await FetchMicrosoftGraphDriveReferenceContent(
            delegatedToken,
            safeExternalUrl,
            resolvedName,
            resolvedType,
            typeof payload.size === 'number' ? payload.size : (input.Attachment?.SizeBytes ?? 0),
          );
          if (driveResolved) {
            return driveResolved;
          }
        }
        return {
          Success: true,
          Name: resolvedName,
          ContentType: resolvedType,
          SizeBytes: typeof payload.size === 'number' ? payload.size : input.Attachment?.SizeBytes ?? 0,
          ExternalUrl: safeExternalUrl,
        };
      }
      return {
        Success: false,
        ErrorMessage: 'Attachment does not contain downloadable file bytes.',
      };
    }
    return {
      Success: true,
      Name: payload.name || 'attachment',
      ContentType: payload.contentType || 'application/octet-stream',
      Base64Content: payload.contentBytes,
      SizeBytes:
        typeof payload.size === 'number' ? payload.size : Buffer.from(payload.contentBytes, 'base64').byteLength,
    };
  }

  const dl = await driver.DownloadAttachment(
    {
      MessageID: input.ProviderMessageID,
      AttachmentID: input.AttachmentID,
      ContextData: { Email: mailbox, UseImmutableId: true },
    },
    credentials,
  );
  if (!dl.Success || !dl.ContentBase64) {
    return {
      Success: false,
      ErrorMessage: dl.ErrorMessage || 'Failed to download Outlook attachment.',
    };
  }
  return {
    Success: true,
    Name: dl.Filename || 'attachment',
    ContentType: dl.ContentType || 'application/octet-stream',
    Base64Content: dl.ContentBase64,
    SizeBytes: dl.Content ? dl.Content.byteLength : Buffer.from(dl.ContentBase64, 'base64').byteLength,
  };
}

async function outlookGetAttachmentThumbnail(
  ctx: InboxChannelProviderContext,
  input: {
    ProviderMessageID: string;
    AttachmentID: string;
    Attachment?: PersistedInboxAttachmentMetadata;
    MetadataJSON?: string | null;
  },
): Promise<InboxAttachmentContentResult> {
  const att = input.Attachment;
  const fallbackName = att?.FileName || 'attachment';
  const safeExternalUrl = ValidateSafeHttpsUrl(att?.ExternalUrl);
  if (safeExternalUrl && isMicrosoftCloudDriveHost(safeExternalUrl)) {
    const { credentials } = await resolveGraphProviderAndCredentials(ctx, false);
    const delegatedToken = extractDelegatedAccessToken(credentials);
    if (delegatedToken) {
      return fetchGraphDriveShareThumbnail(delegatedToken, safeExternalUrl, fallbackName);
    }
  }
  const resolvedMime = InferAttachmentMimeType(fallbackName, att?.ContentType);
  if (!IsSafeAttachmentThumbnailMime(resolvedMime)) {
    return { Success: false, ErrorMessage: 'Thumbnail preview is not available for this attachment type.' };
  }
  if (typeof att?.SizeBytes === 'number' && att.SizeBytes > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
    return { Success: false, ErrorMessage: 'Image attachment exceeds thumbnail size limit.' };
  }
  const content = await outlookGetAttachmentContent(ctx, input);
  if (!content.Success || !content.Base64Content) {
    return { Success: false, ErrorMessage: content.ErrorMessage || 'Failed to load image thumbnail.' };
  }
  const decodedBuf = Buffer.from(content.Base64Content, 'base64');
  if (decodedBuf.byteLength === 0 || decodedBuf.byteLength > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
    return { Success: false, ErrorMessage: 'Image attachment exceeds thumbnail size limit.' };
  }
  const sniffedMime = SniffSafeRasterImageMime(decodedBuf);
  if (!sniffedMime || !IsSafeAttachmentThumbnailMime(sniffedMime)) {
    return { Success: false, ErrorMessage: 'Attachment bytes are not a valid safe raster image.' };
  }
  return {
    Success: true,
    Name: content.Name || fallbackName,
    ContentType: sniffedMime,
    Base64Content: content.Base64Content,
    SizeBytes: decodedBuf.byteLength,
  };
}

async function outlookResolveInlineAttachmentByContentID(
  ctx: InboxChannelProviderContext,
  input: { ProviderMessageID: string; ContentID: string },
): Promise<InboxAttachmentContentResult> {
  const targetCid = normalizeProviderContentId(input.ContentID);
  if (!targetCid) {
    return { Success: false, ErrorMessage: 'ContentID is required.' };
  }
  const isSharedMailbox =
    ctx.ChannelType.DriverClass === 'SharedMailbox' || ctx.Account.AccountScope === 'Org Shared';
  const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, isSharedMailbox);
  const targetSharedMailbox = isSharedMailbox
    ? (ctx.Account.AddressOrHandle?.trim() || mailbox?.trim() || '')
    : '';
  const messagesBase = targetSharedMailbox
    ? `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(targetSharedMailbox)}/messages`
    : `${GRAPH_V1_BASE_URL}/me/messages`;
  const listed = await fetchOutlookAttachmentMetadataForMessage(
    driver,
    credentials,
    mailbox,
    input.ProviderMessageID,
    messagesBase,
  );
  const matched = listed.find((att) => normalizeProviderContentId(att.ContentID) === targetCid);
  if (!matched) {
    return { Success: false, ErrorMessage: `Inline attachment '${targetCid}' not found on message.` };
  }
  return outlookGetAttachmentContent(ctx, {
    ProviderMessageID: input.ProviderMessageID,
    AttachmentID: matched.ID,
  });
}

/**
 * Automatically heal already-ingested Outlook messages whose `AttachmentsJSON` is `NULL`
 * (e.g. messages synced prior to the Graph OData subtype `$select` fix) by batch-probing
 * `hasAttachments` via Graph `$batch` (20/call) and backfilling attachment metadata for any
 * message with real attachments or inline `cid:` images. Messages confirmed to have zero
 * attachments are stamped `'[]'` so they are never re-probed on subsequent syncs.
 */
export async function BackfillMissingOutlookAttachmentsForAccount(
  ctx: InboxChannelProviderContext,
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  alreadyCheckedIds: ReadonlySet<string>,
): Promise<{
  ProbedCount: number;
  BackfilledCount: number;
  RateLimited?: boolean;
  ReauthRequired?: boolean;
  RetryAfterSeconds?: number;
  ErrorMessage?: string;
}> {
  let rateLimited = false;
  let reauthRequired = false;
  let retryAfterSeconds: number | undefined;
  let errorMessage: string | undefined;
  try {
    const resolved = await resolveGraphRestEndpoint(ctx);
    if (resolved.Ok === false) {
      return { ProbedCount: 0, BackfilledCount: 0 };
    }
    const { AccessToken, MessagesBaseUrl } = resolved.Endpoint;
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
    const lookupUser = isOrgShared
      ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
      : ctx.Principal.ContextUser;

    const missingRes = await rv.RunView<{
      ID: string;
      ProviderMessageID?: string | null;
      BodyHTML?: string | null;
      IsDraft?: boolean;
    }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ID', 'ProviderMessageID', 'BodyHTML', 'IsDraft'],
        ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND AttachmentsJSON IS NULL AND IsDraft = 0`,
        OrderBy: 'ReceivedAt DESC',
        MaxRows: OUTLOOK_ATTACHMENT_BACKFILL_LIMIT,
        BypassCache: true,
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (!missingRes.Success || missingRes.Results.length === 0) {
      return { ProbedCount: 0, BackfilledCount: 0 };
    }

    const candidates: Array<{ ID: string; ProviderMessageID: string; HasInlineCid: boolean }> = [];
    for (const row of missingRes.Results) {
      if (row.IsDraft) continue;
      const providerId = row.ProviderMessageID?.trim();
      if (!providerId || IsPlaceholderProviderMessageId(providerId) || alreadyCheckedIds.has(providerId)) {
        continue;
      }
      candidates.push({
        ID: row.ID,
        ProviderMessageID: providerId,
        HasInlineCid: Boolean(row.BodyHTML && /cid:/i.test(row.BodyHTML)),
      });
    }
    if (candidates.length === 0) {
      return { ProbedCount: 0, BackfilledCount: 0 };
    }

    const relativeMessagesPath = MessagesBaseUrl.startsWith(GRAPH_V1_BASE_URL)
      ? MessagesBaseUrl.slice(GRAPH_V1_BASE_URL.length)
      : '/me/messages';
    const hasAttachmentsByProviderId = new Map<string, boolean>();
    const permanentlyMissingProviderIds = new Set<string>();
    for (let i = 0; i < candidates.length; i += GRAPH_BATCH_CHUNK_SIZE) {
      const chunk = candidates.slice(i, i + GRAPH_BATCH_CHUNK_SIZE);
      const requests = chunk.map((c, idx) => ({
        id: String(idx),
        method: 'GET',
        url: `${relativeMessagesPath}/${encodeURIComponent(c.ProviderMessageID)}?$select=id,hasAttachments`,
        headers: { Prefer: 'IdType="ImmutableId"' },
      }));
      const batchRes = await fetch(`${GRAPH_V1_BASE_URL}/$batch`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${AccessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ requests }),
      });
      if (!batchRes.ok) {
        const ra = ParseRetryAfterSeconds(batchRes.headers.get('retry-after'));
        if (batchRes.status === 429 || ra !== undefined) {
          rateLimited = true;
          retryAfterSeconds = ra !== undefined ? Math.max(retryAfterSeconds ?? 0, ra) : retryAfterSeconds;
          errorMessage = `Outlook attachment backfill throttled (HTTP ${batchRes.status}${ra ? `; Retry-After: ${ra}s` : ''}).`;
        } else if (batchRes.status === 401) {
          reauthRequired = true;
          errorMessage = 'Outlook attachment backfill returned HTTP 401 Unauthorized.';
        }
        LogError(
          `Inbox Outlook attachment backfill $batch probe failed (HTTP ${batchRes.status}).`,
        );
        break;
      }
      const batchPayload = (await batchRes.json()) as {
        responses?: Array<{
          id?: string;
          status?: number;
          body?: { id?: string; hasAttachments?: unknown };
        }>;
      };
      for (const resp of batchPayload.responses ?? []) {
        const idx = Number.parseInt(resp.id ?? '', 10);
        const orig = Number.isInteger(idx) && idx >= 0 && idx < chunk.length ? chunk[idx] : undefined;
        if (!orig) continue;
        if (resp.status === 404) {
          // Deleted in Exchange or permanently unresolvable ID — stamp '[]' so it does not stall the top-40 window forever.
          permanentlyMissingProviderIds.add(orig.ProviderMessageID);
          continue;
        }
        if (resp.status === 200 && resp.body && typeof resp.body.hasAttachments === 'boolean') {
          hasAttachmentsByProviderId.set(orig.ProviderMessageID, resp.body.hasAttachments);
        }
      }
    }

    let backfilledCount = 0;
    for (const candidate of candidates) {
      const isPermanentlyMissing = permanentlyMissingProviderIds.has(candidate.ProviderMessageID);
      const graphHasAttachments = hasAttachmentsByProviderId.get(candidate.ProviderMessageID);
      if (!isPermanentlyMissing && graphHasAttachments === undefined && !candidate.HasInlineCid) {
        continue;
      }
      let nextAttachments: PersistedInboxAttachmentMetadata[] = [];
      if (!isPermanentlyMissing && (graphHasAttachments === true || candidate.HasInlineCid)) {
        if (rateLimited || reauthRequired) {
          // R4-M06: Stop all further Graph HTTP calls once throttled or reauth-required; local-only 404/empty batch results below still persist with 0 HTTP calls.
          continue;
        }
        try {
          const fetchResult = await fetchOutlookAttachmentMetadataWithStatus(
            driver,
            credentials,
            mailbox,
            candidate.ProviderMessageID,
            MessagesBaseUrl,
          );
          if (fetchResult.Ok === false) {
            if (fetchResult.RateLimited) {
              rateLimited = true;
              if (fetchResult.RetryAfterSeconds !== undefined) {
                retryAfterSeconds =
                  retryAfterSeconds === undefined
                    ? fetchResult.RetryAfterSeconds
                    : Math.max(retryAfterSeconds, fetchResult.RetryAfterSeconds);
              }
              errorMessage = `Outlook attachment backfill throttled (HTTP ${fetchResult.StatusCode ?? 429}${fetchResult.RetryAfterSeconds ? `; Retry-After: ${fetchResult.RetryAfterSeconds}s` : ''}).`;
              continue;
            }
            if (fetchResult.ReauthRequired) {
              reauthRequired = true;
              errorMessage = 'Outlook attachment backfill returned HTTP 401 Unauthorized.';
              continue;
            }
            // Transient Graph failure — leave AttachmentsJSON NULL so the next sync retries cleanly.
            continue;
          }
          nextAttachments = fetchResult.Items;
        } catch (err) {
          if (err instanceof InboxAccountSyncLeaseLostError) throw err;
          LogError(
            `Inbox Outlook attachment backfill failed for message '${candidate.ProviderMessageID}': ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
          );
          continue;
        }
      }

      const msgRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ID = '${EscapeSQLString(candidate.ID)}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        lookupUser,
      );
      const msgEntity = msgRes.Success ? msgRes.Results[0] : undefined;
      if (!msgEntity) continue;
      msgEntity.AttachmentsJSON = JSON.stringify(nextAttachments);
      const backfillTxProvider = isTransactionalProvider(ctx.Provider) ? ctx.Provider : null;
      const saved = await RunInEntityTransaction(backfillTxProvider, async () => {
        await assertContextLeaseHeldForPersistence(ctx);
        return RunInInboxServerWriteScope(
          ctx.Principal.UserID,
          ['MJ: Inbox Messages'],
          () => msgEntity.Save(),
        );
      });
      if (saved && nextAttachments.length > 0) {
        backfilledCount++;
      } else if (!saved) {
        LogError(
          `Inbox Outlook attachment backfill failed to save message '${candidate.ID}': ${SanitizeInboxSyncErrorMessage(msgEntity.LatestResult?.CompleteMessage ?? 'unknown error')}`,
        );
      }
    }

    return {
      ProbedCount: hasAttachmentsByProviderId.size,
      BackfilledCount: backfilledCount,
      ...(rateLimited ? { RateLimited: true } : {}),
      ...(reauthRequired ? { ReauthRequired: true } : {}),
      ...(retryAfterSeconds !== undefined ? { RetryAfterSeconds: retryAfterSeconds } : {}),
      ...(errorMessage ? { ErrorMessage: errorMessage } : {}),
    };
  } catch (err) {
    if (err instanceof InboxAccountSyncLeaseLostError) {
      throw err;
    }
    LogError(
      `Inbox Outlook attachment backfill warning (non-fatal): ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
    );
    return { ProbedCount: 0, BackfilledCount: 0 };
  }
}

async function fetchOutlookMessageAttachmentsBatch(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  messages: ReadonlyArray<GetMessageMessage>,
  sourceMetadataByMessageId: Map<string, ExtractedSourceItemMetadata>,
  messagesBaseUrl?: string,
): Promise<Map<string, PersistedInboxAttachmentMetadata[]>> {
  const result = new Map<string, PersistedInboxAttachmentMetadata[]>();
  for (const raw of messages) {
    const id = raw.ExternalSystemRecordID?.trim();
    if (!id) continue;
    const sourceMeta = sourceMetadataByMessageId.get(id);
    // Graph sets hasAttachments=false for emails containing ONLY inline cid: images,
    // so also inspect declared HTML bodies for cid: references.
    const hasInlineCid = Boolean(
      sourceMeta?.DeclaredBody?.Content && /cid:/i.test(sourceMeta.DeclaredBody.Content),
    );
    if (!sourceMeta?.HasAttachments && !hasInlineCid) continue;
    try {
      const attachments = await fetchOutlookAttachmentMetadataForMessage(
        driver,
        credentials,
        mailbox,
        id,
        messagesBaseUrl,
      );
      if (attachments.length > 0) {
        result.set(id, attachments);
      }
    } catch (err) {
      LogError(
        `Inbox OutlookGraph failed to fetch attachment metadata for message '${id}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

function isIcsAttachmentCandidate(att: PersistedInboxAttachmentMetadata): boolean {
  const ct = (att.ContentType || '').toLowerCase();
  const name = (att.FileName || '').toLowerCase();
  const isCalendarType = ct.includes('text/calendar') || ct.includes('application/ics') || name.endsWith('.ics');
  return isCalendarType && att.SizeBytes <= MAX_ICS_INPUT_BYTES;
}

function buildGraphEventsBaseUrl(messagesBaseUrl: string): string {
  if (messagesBaseUrl.endsWith('/messages')) {
    return `${messagesBaseUrl.slice(0, -'/messages'.length)}/events`;
  }
  return `${GRAPH_V1_BASE_URL}/me/events`;
}

const OUTLOOK_MEETING_INVITE_FETCH_CONCURRENCY = 4; // bounds parallel Graph eventMessage lookups to avoid 429 throttling during backfills

const GRAPH_EXPANDED_EVENT_SELECT =
  'id,iCalUId,subject,start,end,isAllDay,isCancelled,location,onlineMeeting,attendees,organizer,responseStatus,recurrence';

function isGraphEventMessageRequestSource(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rawType = (raw as Record<string, unknown>)['@odata.type'];
  if (typeof rawType !== 'string') return false;
  const lower = rawType.trim().toLowerCase();
  return lower === '#microsoft.graph.eventmessagerequest' || lower.endsWith('.eventmessagerequest');
}

function isGraphEventMessageResponseSource(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rawType = (raw as Record<string, unknown>)['@odata.type'];
  if (typeof rawType === 'string') {
    const lower = rawType.trim().toLowerCase();
    if (lower === '#microsoft.graph.eventmessageresponse' || lower.endsWith('.eventmessageresponse')) {
      return true;
    }
  }
  const mmt = (raw as Record<string, unknown>)['meetingMessageType'];
  if (typeof mmt === 'string') {
    const lower = mmt.trim().toLowerCase();
    return (
      lower === 'meetingaccepted' ||
      lower === 'meetingtentativelyaccepted' ||
      lower === 'meetingtenativelyaccepted' ||
      lower === 'meetingdeclined'
    );
  }
  return false;
}

function extractFallbackFromRawEventMessage(
  rawEventMessage: unknown,
  rawFrom: string | null | undefined,
): { Name?: string; Email: string } | undefined {
  if (rawEventMessage && typeof rawEventMessage === 'object' && !Array.isArray(rawEventMessage)) {
    const fromObj = (rawEventMessage as { from?: { emailAddress?: { name?: unknown; address?: unknown } | null } | null }).from;
    const addr = typeof fromObj?.emailAddress?.address === 'string' ? fromObj.emailAddress.address.trim() : '';
    const name = typeof fromObj?.emailAddress?.name === 'string' ? fromObj.emailAddress.name.trim() : '';
    if (addr || name) {
      return { ...(name ? { Name: name } : {}), Email: addr || name };
    }
  }
  const fallbackAddr = (rawFrom ?? '').trim();
  return fallbackAddr ? { Email: fallbackAddr } : undefined;
}

async function fetchGraphEventMessageWithFallback(
  endpoint: GraphRestEndpointInfo,
  providerMessageId: string,
  rawEventMessage?: unknown,
): Promise<unknown | null> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${endpoint.AccessToken}`,
    Accept: 'application/json',
    Prefer: 'IdType="ImmutableId"',
  };
  const encodedId = encodeURIComponent(providerMessageId);

  if (isGraphEventMessageRequestSource(rawEventMessage)) {
    const requestCastBase = `${endpoint.MessagesBaseUrl}/${encodedId}/microsoft.graph.eventMessageRequest`;
    const requestExpandedUrl =
      `${requestCastBase}?$select=meetingMessageType,meetingRequestType,isAllDay,startDateTime,endDateTime,location,recurrence,from,subject` +
      `&$expand=event($select=${GRAPH_EXPANDED_EVENT_SELECT})`;
    const requestExpandedRes = await fetch(requestExpandedUrl, { method: 'GET', headers });
    if (requestExpandedRes.ok) {
      return (await requestExpandedRes.json()) as unknown;
    }
    if (requestExpandedRes.status !== 400 && requestExpandedRes.status !== 404) {
      return null;
    }
  }

  if (isGraphEventMessageResponseSource(rawEventMessage)) {
    const responseCastBase = `${endpoint.MessagesBaseUrl}/${encodedId}/microsoft.graph.eventMessageResponse`;
    const responseExpandedUrl =
      `${responseCastBase}?$select=meetingMessageType,responseType,isAllDay,startDateTime,endDateTime,location,recurrence,from,subject` +
      `&$expand=event($select=${GRAPH_EXPANDED_EVENT_SELECT})`;
    const responseExpandedRes = await fetch(responseExpandedUrl, { method: 'GET', headers });
    if (responseExpandedRes.ok) {
      return (await responseExpandedRes.json()) as unknown;
    }
    if (responseExpandedRes.status !== 400 && responseExpandedRes.status !== 404) {
      return null;
    }
  }

  const castBase = `${endpoint.MessagesBaseUrl}/${encodedId}/microsoft.graph.eventMessage`;
  const expandedUrl =
    `${castBase}?$select=meetingMessageType,isAllDay,startDateTime,endDateTime,location,recurrence,from,subject` +
    `&$expand=event($select=${GRAPH_EXPANDED_EVENT_SELECT})`;

  const expandedRes = await fetch(expandedUrl, { method: 'GET', headers });
  if (expandedRes.ok) {
    return (await expandedRes.json()) as unknown;
  }
  if (expandedRes.status === 400 || expandedRes.status === 404) {
    const simpleUrl = `${castBase}?$select=meetingMessageType,isAllDay,startDateTime,endDateTime,location,from,subject`;
    const simpleRes = await fetch(simpleUrl, { method: 'GET', headers });
    if (simpleRes.ok) {
      return (await simpleRes.json()) as unknown;
    }
  }
  return null;
}

async function downloadOutlookIcsText(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  providerMessageId: string,
  attachment: PersistedInboxAttachmentMetadata,
  endpoint: GraphRestEndpointInfo | null,
): Promise<string | null> {
  if (endpoint) {
    const url = `${endpoint.MessagesBaseUrl}/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(attachment.ID)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${endpoint.AccessToken}`,
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
      },
    });
    if (res.ok) {
      const payload = (await res.json()) as { contentBytes?: unknown };
      if (typeof payload.contentBytes === 'string' && payload.contentBytes.trim()) {
        return Buffer.from(payload.contentBytes, 'base64').toString('utf8');
      }
    }
    return null;
  }
  const dl = await driver.DownloadAttachment(
    { MessageID: providerMessageId, AttachmentID: attachment.ID, ContextData: { Email: mailbox } },
    credentials,
  );
  if (dl.Success && dl.ContentBase64) {
    return Buffer.from(dl.ContentBase64, 'base64').toString('utf8');
  }
  return null;
}

async function fetchOutlookMeetingInvitesBatch(
  ctx: InboxChannelProviderContext,
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  messages: ReadonlyArray<GetMessageMessage>,
  sourceMetadataByMessageId: Map<string, ExtractedSourceItemMetadata>,
  attachmentsByMessageId: Map<string, PersistedInboxAttachmentMetadata[]> | undefined,
): Promise<Map<string, InboxMeetingInviteModel>> {
  const result = new Map<string, InboxMeetingInviteModel>();
  const candidates: Array<{
    MessageID: string;
    Raw: GetMessageMessage;
    SourceMeta: ExtractedSourceItemMetadata | undefined;
    IcsAttachment: PersistedInboxAttachmentMetadata | undefined;
  }> = [];

  for (const raw of messages) {
    const id = raw.ExternalSystemRecordID?.trim();
    if (!id) continue;
    const sourceMeta = sourceMetadataByMessageId.get(id);
    const icsAttachment = (attachmentsByMessageId?.get(id) ?? []).find(isIcsAttachmentCandidate);
    if (!sourceMeta?.IsEventMessage && !icsAttachment) continue;
    candidates.push({ MessageID: id, Raw: raw, SourceMeta: sourceMeta, IcsAttachment: icsAttachment });
  }

  if (candidates.length === 0) {
    return result;
  }

  const endpointRes = await resolveGraphRestEndpoint(ctx);
  const endpoint = endpointRes.Ok ? endpointRes.Endpoint : null;

  let cursor = 0;
  const workerCount = Math.min(OUTLOOK_MEETING_INVITE_FETCH_CONCURRENCY, candidates.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < candidates.length) {
      const idx = cursor++;
      const candidate = candidates[idx];
      if (!candidate) break;
      const { MessageID: id, Raw: raw, SourceMeta: sourceMeta, IcsAttachment: icsAttachment } = candidate;
      try {
        let invite: InboxMeetingInviteModel | null = null;
        if (sourceMeta?.IsEventMessage) {
          const fetchedEventMsg = endpoint
            ? await fetchGraphEventMessageWithFallback(endpoint, id, sourceMeta.RawEventMessage)
            : null;
          const fallbackFrom = extractFallbackFromRawEventMessage(sourceMeta.RawEventMessage, raw.From);
          invite = ParseOutlookGraphEventMessage(fetchedEventMsg ?? sourceMeta.RawEventMessage, {
            SelfEmail: mailbox,
            FallbackSubject: raw.Subject,
            FallbackBodyText: raw.Body,
            FallbackFrom: fallbackFrom,
          });
        }
        if (!invite && icsAttachment) {
          const icsText = await downloadOutlookIcsText(driver, credentials, mailbox, id, icsAttachment, endpoint);
          if (icsText) {
            const fallbackFrom = extractFallbackFromRawEventMessage(sourceMeta?.RawEventMessage, raw.From);
            invite = ParseIcsCalendarInvite(icsText, {
              SelfEmail: mailbox,
              SenderEmail: fallbackFrom?.Email,
              SenderName: fallbackFrom?.Name,
              FallbackSubject: raw.Subject,
            });
          }
        }
        if (invite) {
          result.set(id, invite);
        }
      } catch (err) {
        LogError(
          `Inbox OutlookGraph meeting invite parse warning for '${id}' (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  });
  await Promise.all(workers);
  return result;
}

function mapRsvpToGraphActionPath(response: InboxCalendarRsvpResponse): string {
  switch (response) {
    case 'Accept':
      return 'accept';
    case 'TentativelyAccept':
      return 'tentativelyAccept';
    case 'Decline':
      return 'decline';
  }
}

async function resolveGraphEventIdForRsvp(
  endpoint: GraphRestEndpointInfo,
  input: InboxCalendarRsvpInput,
): Promise<string | null> {
  const explicitId = input.EventID?.trim();
  if (explicitId) return explicitId;
  const msgId = input.ProviderMessageID?.trim();
  if (!msgId || IsPlaceholderProviderMessageId(msgId)) return null;
  const url = `${endpoint.MessagesBaseUrl}/${encodeURIComponent(msgId)}/microsoft.graph.eventMessage?$select=id&$expand=event($select=id)`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${endpoint.AccessToken}`,
      Accept: 'application/json',
      Prefer: 'IdType="ImmutableId"',
    },
  });
  if (!res.ok) return null;
  const payload = (await res.json()) as { event?: { id?: unknown } | null };
  return typeof payload.event?.id === 'string' && payload.event.id.trim()
    ? payload.event.id.trim()
    : null;
}

async function graphRespondToOutlookCalendarEvent(
  ctx: InboxChannelProviderContext,
  input: InboxCalendarRsvpInput,
): Promise<InboxCalendarRsvpResult> {
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return { Success: false, ErrorMessage: resolved.ErrorMessage };
  }
  const eventId = await resolveGraphEventIdForRsvp(resolved.Endpoint, input);
  if (!eventId) {
    return {
      Success: false,
      ErrorMessage: 'Unable to locate the Microsoft 365 calendar event for this meeting invite.',
    };
  }

  const actionSegment = mapRsvpToGraphActionPath(input.Response);
  const eventsBaseUrl = buildGraphEventsBaseUrl(resolved.Endpoint.MessagesBaseUrl);
  const postUrl = `${eventsBaseUrl}/${encodeURIComponent(eventId)}/${actionSegment}`;
  const bodyPayload: { sendResponse: boolean; comment?: string } = {
    sendResponse: true,
    ...(input.Comment?.trim() ? { comment: input.Comment.trim() } : {}),
  };

  try {
    const res = await fetch(postUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resolved.Endpoint.AccessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Prefer: 'IdType="ImmutableId"',
      },
      body: JSON.stringify(bodyPayload),
    });
    if (res.ok) {
      return { Success: true, EventID: eventId, Response: input.Response };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        Success: false,
        EventID: eventId,
        ErrorMessage:
          'Microsoft 365 calendar permission (Calendars.ReadWrite) is required to respond to meeting invites. Reconnect your account in My Connected Accounts.',
      };
    }
    if (res.status === 404) {
      return {
        Success: false,
        EventID: eventId,
        ErrorMessage: 'This calendar event no longer exists or was removed from your calendar.',
      };
    }
    const errBody = await res.text().catch(() => '');
    return {
      Success: false,
      EventID: eventId,
      ErrorMessage: `Microsoft Graph meeting RSVP failed (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
    };
  } catch (err) {
    return {
      Success: false,
      EventID: eventId,
      ErrorMessage: `Microsoft Graph meeting RSVP request failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function sortOutlookAccountFolders(folders: InboxAccountFolderInfo[]): InboxAccountFolderInfo[] {
  const rank = (name: string): number => {
    const lower = name.trim().toLowerCase();
    if (lower === 'inbox') return 0;
    if (lower === 'archive') return 1;
    if (lower === 'sent items') return 2;
    return 10;
  };
  return [...folders].sort((a, b) => {
    const ra = rank(a.Name);
    const rb = rank(b.Name);
    if (ra !== rb) return ra - rb;
    return a.Name.localeCompare(b.Name);
  });
}

interface GraphTeamsChatUser {
  id?: string | null;
  displayName?: string | null;
  userIdentityType?: string | null;
}

interface GraphTeamsChatReaction {
  reactionType?: string | null;
  createdDateTime?: string | null;
  user?: {
    user?: GraphTeamsChatUser | null;
    application?: { displayName?: string | null } | null;
  } | null;
}

export interface GraphTeamsChatMember {
  id?: string | null;
  displayName?: string | null;
  email?: string | null;
  userId?: string | null;
  tenantId?: string | null;
  userIdentityType?: string | null;
  roles?: string[] | null;
}

/** Microsoft Graph Teams `chatMessage.attachments[]` item shape. */
export interface GraphTeamsChatAttachment {
  id?: string | null;
  contentType?: string | null;
  contentUrl?: string | null;
  content?: string | null;
  name?: string | null;
  thumbnailUrl?: string | null;
  teamsAppId?: string | null;
}

/** Microsoft Graph Teams `chatMessage.hostedContents[]` item shape. */
export interface GraphTeamsHostedContent {
  id?: string | null;
  contentBytes?: string | null;
  contentType?: string | null;
}

export interface GraphTeamsChatMessage {
  id?: string;
  messageType?: string;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  deletedDateTime?: string | null;
  subject?: string | null;
  webUrl?: string | null;
  body?: { contentType?: string; content?: string };
  from?: {
    user?: GraphTeamsChatUser | null;
    application?: { displayName?: string | null } | null;
  } | null;
  reactions?: GraphTeamsChatReaction[] | null;
  attachments?: GraphTeamsChatAttachment[] | null;
  hostedContents?: GraphTeamsHostedContent[] | null;
}

interface GraphTeamsChatViewpoint {
  isHidden?: boolean | null;
  lastMessageReadDateTime?: string | null;
}

interface GraphTeamsChat {
  id?: string;
  topic?: string | null;
  chatType?: string;
  webUrl?: string | null;
  lastUpdatedDateTime?: string;
  viewpoint?: GraphTeamsChatViewpoint | null;
  lastMessagePreview?: {
    id?: string;
    createdDateTime?: string;
    from?: { user?: GraphTeamsChatUser | null } | null;
    body?: { contentType?: string; content?: string };
  } | null;
}

/**
 * Lightweight Graph REST read-state reconciliation pass for Outlook and Shared Mailbox accounts.
 * 1) Fetches lightweight `{ id, isRead }` changes modified since `receivedAfter` (minus 5m overlap)
 *    so BOTH read (`false -> true`) and mark-unread (`true -> false`) changes on older emails sync cleanly.
 * 2) Probes any remaining local unread messages via Graph `$batch` (20/call) so messages read in Outlook
 *    prior to the current cursor also reconcile immediately.
 */
async function reconcileOutlookReadStateChanges(
  ctx: InboxChannelProviderContext,
  receivedAfter: Date | undefined,
  alreadyCheckedIds: ReadonlySet<string>,
): Promise<{
  RateLimited: boolean;
  ReauthRequired: boolean;
  RetryAfterSeconds?: number;
  ErrorMessage?: string;
}> {
  let rateLimited = false;
  let reauthRequired = false;
  let retryAfterSeconds: number | undefined;
  let errorMessage: string | undefined;
  try {
    const resolved = await resolveGraphRestEndpoint(ctx);
    if (resolved.Ok === false) {
      return { RateLimited: false, ReauthRequired: false };
    }
    const { AccessToken, MessagesBaseUrl } = resolved.Endpoint;
    const updates: InboxMessageReadStateUpdate[] = [];
    const seenIds = new Set<string>(alreadyCheckedIds);

    if (receivedAfter) {
      const sinceIso = new Date(
        Math.max(0, receivedAfter.getTime() - OUTLOOK_READ_SYNC_LOOKBACK_MS),
      ).toISOString();
      let nextDeltaUrl: string | null =
        `${MessagesBaseUrl}?$select=id,isRead,lastModifiedDateTime` +
        `&$filter=${encodeURIComponent(`lastModifiedDateTime ge ${sinceIso}`)}` +
        `&$orderby=${encodeURIComponent('lastModifiedDateTime desc')}` +
        `&$top=${OUTLOOK_READ_SYNC_DELTA_TOP}`;
      const visitedDeltaUrls = new Set<string>();
      for (let page = 0; page < OUTLOOK_READ_SYNC_MAX_DELTA_PAGES && nextDeltaUrl; page++) {
        visitedDeltaUrls.add(nextDeltaUrl);
        const deltaRes = await fetch(nextDeltaUrl, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${AccessToken}`,
            Accept: 'application/json',
            Prefer: 'IdType="ImmutableId"',
          },
        });
        if (!deltaRes.ok) {
          const ra = ParseRetryAfterSeconds(deltaRes.headers.get('retry-after'));
          if (deltaRes.status === 429 || ra !== undefined) {
            rateLimited = true;
            if (ra !== undefined) {
              retryAfterSeconds = retryAfterSeconds === undefined ? ra : Math.max(retryAfterSeconds, ra);
            }
            errorMessage = `Outlook read-state delta reconciliation throttled (HTTP ${deltaRes.status}${ra ? `; Retry-After: ${ra}s` : ''}).`;
          } else if (deltaRes.status === 401) {
            reauthRequired = true;
            errorMessage = 'Outlook read-state delta reconciliation returned HTTP 401 Unauthorized.';
          }
          break;
        }
        const payload = (await deltaRes.json()) as {
          value?: Array<{ id?: string; isRead?: unknown }>;
          '@odata.nextLink'?: unknown;
        };
        for (const item of payload.value ?? []) {
          const id = item.id?.trim();
          if (id && typeof item.isRead === 'boolean') {
            seenIds.add(id);
            updates.push({ ProviderMessageID: id, IsRead: item.isRead });
          }
        }
        const rawNext = typeof payload['@odata.nextLink'] === 'string' ? payload['@odata.nextLink'].trim() : '';
        if (rawNext && rawNext.startsWith(`${GRAPH_V1_BASE_URL}/`) && !visitedDeltaUrls.has(rawNext)) {
          nextDeltaUrl = rawNext;
        } else {
          if (rawNext && !rawNext.startsWith(`${GRAPH_V1_BASE_URL}/`)) {
            LogError('Inbox Outlook read-state reconciliation rejected off-host @odata.nextLink.');
          }
          nextDeltaUrl = null;
        }
      }
    }

    // R4-M06: Stop further optional Graph requests immediately after a delta throttle or 401!
    if (!rateLimited && !reauthRequired && !ctx.AbortSignal?.aborted) {
      const batchRes = await fetchOutlookLocalUnreadBatchReadStates(ctx, AccessToken, MessagesBaseUrl, seenIds);
      updates.push(...batchRes.Updates);
      if (batchRes.RateLimited) {
        rateLimited = true;
        if (batchRes.RetryAfterSeconds !== undefined) {
          retryAfterSeconds =
            retryAfterSeconds === undefined
              ? batchRes.RetryAfterSeconds
              : Math.max(retryAfterSeconds, batchRes.RetryAfterSeconds);
        }
        if (!errorMessage && batchRes.ErrorMessage) {
          errorMessage = batchRes.ErrorMessage;
        }
      }
      if (batchRes.ReauthRequired) {
        reauthRequired = true;
        if (!errorMessage && batchRes.ErrorMessage) {
          errorMessage = batchRes.ErrorMessage;
        }
      }
    }

    if (updates.length > 0 && !ctx.AbortSignal?.aborted) {
      await ReconcileExistingMessagesReadState(ctx, updates);
    }
  } catch (err) {
    if (err instanceof InboxAccountSyncLeaseLostError) {
      throw err;
    }
    LogError(
      `Inbox Outlook read-state reconciliation warning (non-fatal): ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
    );
  }
  return {
    RateLimited: rateLimited,
    ReauthRequired: reauthRequired,
    ...(retryAfterSeconds !== undefined ? { RetryAfterSeconds: retryAfterSeconds } : {}),
    ...(errorMessage ? { ErrorMessage: errorMessage } : {}),
  };
}

async function fetchOutlookLocalUnreadBatchReadStates(
  ctx: InboxChannelProviderContext,
  accessToken: string,
  messagesBaseUrl: string,
  alreadySeenIds: ReadonlySet<string>,
): Promise<{
  Updates: InboxMessageReadStateUpdate[];
  RateLimited: boolean;
  ReauthRequired: boolean;
  RetryAfterSeconds?: number;
  ErrorMessage?: string;
}> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
  const lookupUser = isOrgShared
    ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
    : ctx.Principal.ContextUser;
  const unreadRes = await rv.RunView<{
    ProviderMessageID?: string | null;
    Direction?: MJInboxMessageEntity['Direction'];
    IsDraft?: boolean;
    IsRead?: boolean;
  }>(
    {
      EntityName: 'MJ: Inbox Messages',
      Fields: ['ProviderMessageID', 'Direction', 'IsDraft', 'IsRead'],
      ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND IsRead = 0 AND IsDraft = 0`,
      OrderBy: 'ReceivedAt DESC',
      MaxRows: OUTLOOK_UNREAD_RECONCILE_LIMIT,
      BypassCache: true,
      ResultType: 'simple',
    },
    lookupUser,
  );
  if (!unreadRes.Success || unreadRes.Results.length === 0) {
    return { Updates: [], RateLimited: false, ReauthRequired: false };
  }

  const candidateIds: string[] = [];
  for (const row of unreadRes.Results) {
    if (row.IsDraft || row.Direction === 'Outbound' || row.IsRead) continue;
    const id = row.ProviderMessageID?.trim();
    if (!id || IsPlaceholderProviderMessageId(id) || alreadySeenIds.has(id)) continue;
    candidateIds.push(id);
  }
  if (candidateIds.length === 0) {
    return { Updates: [], RateLimited: false, ReauthRequired: false };
  }

  const relativeMessagesPath = messagesBaseUrl.startsWith(GRAPH_V1_BASE_URL)
    ? messagesBaseUrl.slice(GRAPH_V1_BASE_URL.length)
    : '/me/messages';
  const updates: InboxMessageReadStateUpdate[] = [];

  for (let i = 0; i < candidateIds.length; i += GRAPH_BATCH_CHUNK_SIZE) {
    const chunk = candidateIds.slice(i, i + GRAPH_BATCH_CHUNK_SIZE);
    const requests = chunk.map((msgId, idx) => ({
      id: String(idx),
      method: 'GET',
      url: `${relativeMessagesPath}/${encodeURIComponent(msgId)}?$select=id,isRead`,
      headers: { Prefer: 'IdType="ImmutableId"' },
    }));
    const batchRes = await fetch(`${GRAPH_V1_BASE_URL}/$batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ requests }),
    });
    if (!batchRes.ok) {
      const ra = ParseRetryAfterSeconds(batchRes.headers.get('retry-after'));
      if (batchRes.status === 429 || ra !== undefined) {
        return {
          Updates: updates,
          RateLimited: true,
          ReauthRequired: false,
          ...(ra !== undefined ? { RetryAfterSeconds: ra } : {}),
          ErrorMessage: `Outlook unread $batch reconciliation throttled (HTTP ${batchRes.status}${ra ? `; Retry-After: ${ra}s` : ''}).`,
        };
      }
      if (batchRes.status === 401) {
        return {
          Updates: updates,
          RateLimited: false,
          ReauthRequired: true,
          ErrorMessage: 'Outlook unread $batch reconciliation returned HTTP 401 Unauthorized.',
        };
      }
      break;
    }
    const batchPayload = (await batchRes.json()) as {
      responses?: Array<{
        id?: string;
        status?: number;
        headers?: Record<string, string>;
        body?: { id?: string; isRead?: unknown };
      }>;
    };
    let batchRateLimited = false;
    let batchReauthRequired = false;
    let batchRetryAfter: number | undefined;
    for (const resp of batchPayload.responses ?? []) {
      if (resp.status === 429 || resp.status === 503) {
        const raRaw = resp.headers?.['Retry-After'] ?? resp.headers?.['retry-after'];
        const ra = ParseRetryAfterSeconds(raRaw);
        if (resp.status === 429 || ra !== undefined) {
          batchRateLimited = true;
          if (ra !== undefined) {
            batchRetryAfter = batchRetryAfter === undefined ? ra : Math.max(batchRetryAfter, ra);
          }
        }
        continue;
      }
      if (resp.status === 401) {
        batchReauthRequired = true;
        continue;
      }
      if (resp.status !== 200 || !resp.body || typeof resp.body.isRead !== 'boolean') continue;
      const idx = Number.parseInt(resp.id ?? '', 10);
      const originalId = Number.isInteger(idx) && idx >= 0 && idx < chunk.length ? chunk[idx] : resp.body.id?.trim();
      if (originalId) {
        updates.push({ ProviderMessageID: originalId, IsRead: resp.body.isRead });
      }
    }
    if (batchRateLimited || batchReauthRequired) {
      return {
        Updates: updates,
        RateLimited: batchRateLimited,
        ReauthRequired: batchReauthRequired,
        ...(batchRetryAfter !== undefined ? { RetryAfterSeconds: batchRetryAfter } : {}),
        ErrorMessage: batchReauthRequired
          ? 'Outlook unread $batch item returned HTTP 401 Unauthorized.'
          : `Outlook unread $batch item throttled (HTTP 429${batchRetryAfter ? `; Retry-After: ${batchRetryAfter}s` : ''}).`,
      };
    }
  }

  return { Updates: updates, RateLimited: false, ReauthRequired: false };
}

function extractEntraJwtIdentityClaims(accessToken: string): {
  ObjectId: string | null;
  TenantId: string | null;
} {
  const parts = accessToken.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return { ObjectId: null, TenantId: null };
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const payload: unknown = JSON.parse(decoded);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ObjectId: null, TenantId: null };
    }
    const obj = payload as { oid?: unknown; tid?: unknown };
    return {
      ObjectId: typeof obj.oid === 'string' && obj.oid.trim() ? obj.oid.trim() : null,
      TenantId: typeof obj.tid === 'string' && obj.tid.trim() ? obj.tid.trim() : null,
    };
  } catch {
    return { ObjectId: null, TenantId: null };
  }
}

/** Resolve a delegated Microsoft Graph access token for a Teams inbox account. */
export async function ResolveTeamsDelegatedToken(
  ctx: InboxChannelProviderContext,
): Promise<{ accessToken: string; userEmail: string }> {
  return resolveTeamsDelegatedToken(ctx);
}

async function resolveTeamsDelegatedToken(
  ctx: InboxChannelProviderContext,
): Promise<{ accessToken: string; userEmail: string }> {
  if (!ctx?.ChannelType || !ctx.ChannelType.IsActive) {
    throw new InboxChannelError(
      `Channel type '${ctx?.ChannelType?.Name ?? 'TeamsDelegatedChat'}' is inactive in this deployment.`,
      'Disconnected',
      'Definite',
    );
  }
  if (!ctx.Account || !ctx.Account.IsActive) {
    throw new InboxChannelError(
      `Inbox account '${ctx?.Account?.DisplayLabel ?? 'Teams'}' is inactive.`,
      'Disconnected',
      'Definite',
    );
  }
  if (!ctx.Account.UserConnectedAccountID) {
    throw new InboxChannelError(
      `Teams account '${ctx.Account.DisplayLabel}' requires a connected Microsoft 365 or Microsoft Teams OAuth account.`,
      'Reauth Required',
      'Definite',
    );
  }
  const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
  const token = await tokenResolver.ResolveTokenForCommunicationProvider(
    'Microsoft Graph',
    ctx.Principal.ContextUser,
    ctx.Provider,
    { ConnectedAccountID: ctx.Account.UserConnectedAccountID, SkipMailboxScopeCheck: true },
  );
  if (!token || !UUIDsEqual(token.ConnectedAccountID, ctx.Account.UserConnectedAccountID)) {
    throw new InboxChannelError(
      `Connected account '${ctx.Account.UserConnectedAccountID}' requires re-authentication or does not belong to the caller.`,
      'Reauth Required',
      'Definite',
    );
  }
  const accessToken = token.AccessToken?.trim();
  if (!accessToken) {
    throw new InboxChannelError(
      `Connected account '${ctx.Account.UserConnectedAccountID}' is missing a valid delegated access token.`,
      'Reauth Required',
      'Definite',
    );
  }
  const userEmail = (token.ExternalEmail ?? ctx.Account.AddressOrHandle ?? ctx.Principal.ContextUser.Email ?? '').trim();
  return { accessToken, userEmail };
}

/** Classify a Microsoft Teams Graph HTTP error into a structured `InboxChannelError`. */
export function ClassifyTeamsGraphError(
  status: number,
  rawBody: string,
  requiredScope: string,
  retryAfterSeconds?: number,
): InboxChannelError {
  return classifyTeamsGraphError(status, rawBody, requiredScope, retryAfterSeconds);
}

function classifyTeamsGraphError(status: number, rawBody: string, requiredScope: string, retryAfterSeconds?: number): InboxChannelError {
  const snippet = SanitizeInboxSyncErrorMessage(rawBody.slice(0, 300).trim());
  // R2-M08 / R3-M10: Always prioritize HTTP 429 and transient 5xx (preserving Retry-After) BEFORE auth heuristics.
  if (status === 429) {
    return new InboxChannelError(
      retryAfterSeconds
        ? `Microsoft Teams Graph API throttled requests (HTTP 429; Retry-After: ${retryAfterSeconds}s).`
        : `Microsoft Teams Graph API throttled requests (HTTP 429). Retry shortly.`,
      'Throttled',
      'Unknown',
      retryAfterSeconds,
    );
  }
  // R3-M11: Transient server errors (5xx) must NEVER become permanent Reauth Required pauses,
  // even if upstream error bodies mention permission/scope strings; always preserve Retry-After (e.g. HTTP 503).
  if (status >= 500 && status <= 599) {
    return new InboxChannelError(
      retryAfterSeconds
        ? `Microsoft Teams Graph API transient error (HTTP ${status}; Retry-After: ${retryAfterSeconds}s): ${snippet || 'service unavailable'}`
        : `Microsoft Teams Graph API error (HTTP ${status}): ${snippet || 'unexpected response'}`,
      retryAfterSeconds !== undefined ? 'Throttled' : 'Disconnected',
      'Unknown',
      retryAfterSeconds,
    );
  }
  if (status === 401 || status === 403) {
    if (requiredScope === 'ChatMessage.Send') {
      return new InboxChannelError(
        'Microsoft Teams reply requires the ChatMessage.Send permission — enable it on your Microsoft 365 app registration and reconnect in My Connected Accounts.',
        'Reauth Required',
        'Definite',
        retryAfterSeconds,
      );
    }
    return new InboxChannelError(
      `Microsoft Teams chat requires the delegated '${requiredScope}' permission on your Microsoft 365 account. Reconnect your account in My Connected Accounts with Teams chat access enabled (Graph HTTP ${status}).`,
      'Reauth Required',
      'Definite',
      retryAfterSeconds,
    );
  }
  return new InboxChannelError(
    `Microsoft Teams Graph API error (HTTP ${status}): ${snippet || 'unexpected response'}`,
    retryAfterSeconds !== undefined ? 'Throttled' : 'Disconnected',
    ClassifyProviderFailureKind(rawBody),
    retryAfterSeconds,
  );
}

async function fetchTeamsGraphJson<T>(url: string, accessToken: string, requiredScope: string): Promise<T> {
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
    throw classifyTeamsGraphError(res.status, errText, requiredScope, retryAfterSeconds);
  }
  return (await res.json()) as T;
}

function extractEmailDomain(address: string | null | undefined): string {
  const cleaned = (address ?? '').trim().toLowerCase();
  const at = cleaned.lastIndexOf('@');
  return at >= 0 ? cleaned.slice(at + 1).trim() : '';
}

/**
 * Determine whether a Teams chat member is external to the user's tenant/organization.
 * Never treats a raw Entra GUID or missing email as an external email domain.
 */
interface GraphTeamsChatMembersPage {
  value?: unknown;
  '@odata.nextLink'?: unknown;
}

function hasTeamsGuestRole(roles: ReadonlyArray<string> | null | undefined): boolean {
  if (!Array.isArray(roles)) return false;
  return roles.some((r) => typeof r === 'string' && r.trim().toLowerCase() === 'guest');
}

/**
 * Strictly validate a Microsoft Graph `/members` entry (R5-H1):
 * - Must be a plain object with valid property types when populated
 * - Must carry at least one usable identity (`email`, `userId`, or `displayName`) so malformed
 *   entries like `{}` or `{ id: 'membership-ID' }` NEVER disappear silently from the audience.
 */
/** Validate a Microsoft Graph Teams member entry, rejecting unidentifiable objects. */
export function ValidateGraphTeamsChatMember(value: unknown): GraphTeamsChatMember | null {
  return validateGraphTeamsChatMember(value);
}

function validateGraphTeamsChatMember(value: unknown): GraphTeamsChatMember | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const rec = value as Record<string, unknown>;
  const checkOptionalString = (field: string): boolean => {
    const v = rec[field];
    return v === undefined || v === null || typeof v === 'string';
  };
  if (
    !checkOptionalString('id') ||
    !checkOptionalString('displayName') ||
    !checkOptionalString('email') ||
    !checkOptionalString('userId') ||
    !checkOptionalString('tenantId') ||
    !checkOptionalString('userIdentityType')
  ) {
    return null;
  }
  const rawRoles = rec['roles'];
  if (rawRoles !== undefined && rawRoles !== null) {
    if (!Array.isArray(rawRoles) || rawRoles.some((r) => typeof r !== 'string')) {
      return null;
    }
  }
  const email = typeof rec['email'] === 'string' ? rec['email'].trim() : '';
  const userId = typeof rec['userId'] === 'string' ? rec['userId'].trim() : '';
  const displayName = typeof rec['displayName'] === 'string' ? rec['displayName'].trim() : '';
  if (!email && !userId && !displayName) {
    return null;
  }
  return rec as GraphTeamsChatMember;
}

function isPermissionWindowActive(
  perm: Pick<MJResourcePermissionEntity, 'Status' | 'StartSharingAt' | 'EndSharingAt'>,
  now: Date,
): boolean {
  if (perm.Status !== 'Approved') return false;
  if (perm.StartSharingAt && new Date(perm.StartSharingAt) > now) return false;
  if (perm.EndSharingAt && new Date(perm.EndSharingAt) <= now) return false;
  return true;
}

function buildCaseInsensitiveRecordIdClause(columnName: string, rawId: string): string {
  const trimmed = rawId.trim();
  const lower = trimmed.toLowerCase();
  const variants = [...new Set([trimmed, lower, trimmed.toUpperCase()])].filter(Boolean);
  const inList = variants.map((v) => `'${EscapeSQLString(v)}'`).join(', ');
  // R5-M2: Combine canonical IN (...) with LOWER(...) so arbitrarily mixed-case UUIDs stored in
  // NVARCHAR ResourceRecordID match on CS_AS SQL Server AND PostgreSQL.
  return `(${columnName} IN (${inList}) OR LOWER(${columnName}) = '${EscapeSQLString(lower)}')`;
}

const collaborationConversationLocks = new Map<string, Promise<void>>();

async function withCollaborationConversationLock<T>(
  conversationId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = conversationId.trim().toLowerCase();
  const prev = collaborationConversationLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  collaborationConversationLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (collaborationConversationLocks.get(key) === chained) {
      collaborationConversationLocks.delete(key);
    }
  }
}

/**
 * Deterministically read ALL pages of an entity query with strict completeness & consistency
 * checks (R4-H5 + R5-H7):
 * - Requires every row to carry a non-empty `ID` so overlapping pages cannot hide behind missing IDs.
 * - Rejects query failures, negative/non-finite/shifting `TotalRowCount`, overlapping pages,
 *   and final row counts not strictly equal to `TotalRowCount`.
 * - When `TotalRowCount` is omitted (`null`), keeps paging until an empty page proves exhaustion
 *   so finite entity-level `UserViewMaxRows` caps never silently truncate membership!
 */
async function runViewAllPagesComplete<T extends { ID?: string | null }>(
  rv: RunView,
  baseParams: Omit<RunViewParams, 'MaxRows' | 'StartRow' | 'OrderBy' | 'BypassCache' | 'ResultType'>,
  user: InboxPrincipalContext['ContextUser'],
  pageSize: number,
  label: string,
  initialFirstPage?: RunViewResult<T>,
): Promise<{ Ok: true; Rows: T[] } | { Ok: false; ErrorMessage: string }> {
  const allRows: T[] = [];
  const seenIds = new UUIDSet();
  let offset = 0;
  let expectedTotal: number | null = null;
  let pendingFirstPage = initialFirstPage;

  while (true) {
    const res: RunViewResult<T> =
      pendingFirstPage !== undefined
        ? pendingFirstPage
        : await rv.RunView<T>(
            {
              ...baseParams,
              OrderBy: 'ID ASC',
              MaxRows: pageSize,
              StartRow: offset,
              BypassCache: true,
              ResultType: 'simple',
            },
            user,
          );
    pendingFirstPage = undefined;
    if (!res.Success) {
      return {
        Ok: false,
        ErrorMessage: `Unable to verify complete ${label}: ${res.ErrorMessage || 'query failed'}.`,
      };
    }

    const pageTotal =
      typeof res.TotalRowCount === 'number' && Number.isFinite(res.TotalRowCount)
        ? res.TotalRowCount
        : res.TotalRowCount !== undefined && res.TotalRowCount !== null
          ? Number.NaN
          : null;
    if (pageTotal !== null) {
      if (!Number.isInteger(pageTotal) || pageTotal < 0) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify complete ${label} (invalid TotalRowCount).`,
        };
      }
      if (expectedTotal === null) {
        expectedTotal = pageTotal;
      } else if (pageTotal !== expectedTotal) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify complete ${label} (result set changed during pagination).`,
        };
      }
    }

    if (res.Results.length === 0) {
      if (expectedTotal !== null && allRows.length !== expectedTotal) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify complete ${label} (truncated result set: ${allRows.length}/${expectedTotal}).`,
        };
      }
      break;
    }

    let added = 0;
    let duplicates = 0;
    for (const row of res.Results) {
      const id = typeof row.ID === 'string' ? row.ID.trim() : '';
      if (!id) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify complete ${label} (row missing required ID).`,
        };
      }
      if (seenIds.Has(id)) {
        duplicates++;
        continue;
      }
      seenIds.Add(id);
      allRows.push(row);
      added++;
    }

    if (duplicates > 0) {
      return {
        Ok: false,
        ErrorMessage: `Unable to verify complete ${label} (overlapping pages detected during pagination).`,
      };
    }
    if (added === 0) {
      return {
        Ok: false,
        ErrorMessage: `Unable to verify complete ${label} (pagination stalled).`,
      };
    }

    offset += res.Results.length;

    if (expectedTotal !== null) {
      if (allRows.length > expectedTotal) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify complete ${label} (row count ${allRows.length} exceeded TotalRowCount ${expectedTotal}).`,
        };
      }
      if (allRows.length === expectedTotal) {
        break;
      }
      if (offset >= expectedTotal) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify complete ${label} (truncated result set: ${allRows.length}/${expectedTotal}).`,
        };
      }
      continue;
    }

    // R5-H7: When TotalRowCount is omitted, NEVER stop on a short non-empty page (an entity
    // UserViewMaxRows cap can return fewer rows than pageSize); continue until an empty page proves exhaustion!
  }

  if (expectedTotal !== null && allRows.length !== expectedTotal) {
    return {
      Ok: false,
      ErrorMessage: `Unable to verify complete ${label} (incomplete result set: ${allRows.length}/${expectedTotal}).`,
    };
  }

  return { Ok: true, Rows: allRows };
}

export function ClassifyTeamsMemberIsExternal(
  member: {
    Email?: string | null;
    TenantID?: string | null;
    UserIdentityType?: string | null;
    Roles?: ReadonlyArray<string> | null;
    IsSelf?: boolean;
  },
  context: {
    SelfTenantID?: string | null;
    SelfEmailDomain?: string | null;
    InternalDomains?: ReadonlyArray<string>;
  },
): boolean {
  if (member.IsSelf) return false;
  // R4-H3: Confirmed guest role, federated identity, and cross-tenant identity MUST supersede
  // email-domain inference so a different-tenant guest using an account-domain email is NEVER
  // misclassified as internal.
  if (hasTeamsGuestRole(member.Roles)) {
    return true;
  }
  if ((member.UserIdentityType ?? '').trim().toLowerCase() === 'federateduser') {
    return true;
  }
  const selfTenant = (context.SelfTenantID ?? '').trim().toLowerCase();
  const memberTenant = (member.TenantID ?? '').trim().toLowerCase();
  if (selfTenant && memberTenant && memberTenant !== selfTenant) {
    return true;
  }

  const internalSet = new Set(
    (context.InternalDomains ?? []).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
  );
  const memberDomain = extractEmailDomain(member.Email);
  if (memberDomain && internalSet.has(memberDomain)) {
    return false;
  }
  if (selfTenant && memberTenant) {
    // Same tenant and not a guest/federated user.
    return false;
  }
  if (memberDomain) {
    const selfDomain = (context.SelfEmailDomain ?? '').trim().toLowerCase();
    if (internalSet.size > 0) {
      return !internalSet.has(memberDomain);
    }
    if (selfDomain) {
      return memberDomain !== selfDomain;
    }
    return false;
  }
  // Same-tenant Teams member with no email (only Entra userId GUID) is internal by default.
  return false;
}

/** Parse Microsoft Graph Teams message `reactions` into deduplicated UI/persistence reaction buckets. */
export function ParseTeamsGraphReactions(
  rawReactions: ReadonlyArray<GraphTeamsChatReaction> | null | undefined,
  membersByUserId: ReadonlyMap<string, InboxThreadParticipantRecord>,
  selfContext: { UserID?: string | null; Email?: string | null; DisplayName?: string | null },
): InboxMessageReaction[] {
  if (!Array.isArray(rawReactions) || rawReactions.length === 0) return [];
  const selfIdLower = (selfContext.UserID ?? '').trim().toLowerCase();
  const selfEmailLower = (selfContext.Email ?? '').trim().toLowerCase();
  const selfNameLower = (selfContext.DisplayName ?? '').trim().toLowerCase();

  const buckets = new Map<string, { Emoji: string; ReactionType: string; Users: Map<string, InboxMessageReactionUser>; ReactedByMe: boolean }>();
  for (const r of rawReactions) {
    const rawType = (r.reactionType ?? '').trim();
    if (!rawType) continue;
    const normalizedType = NormalizeReactionTypeForTeams(rawType);
    const key = normalizedType.replace(/\uFE0F/g, '').toLowerCase();
    const emoji = MapTeamsReactionTypeToEmoji(normalizedType);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { Emoji: emoji, ReactionType: normalizedType, Users: new Map(), ReactedByMe: false };
      buckets.set(key, bucket);
    }
    const uid = r.user?.user?.id?.trim() || '';
    const member = uid ? membersByUserId.get(uid.toLowerCase()) : undefined;
    const displayName =
      r.user?.user?.displayName?.trim() ||
      member?.Name ||
      r.user?.application?.displayName?.trim() ||
      'Someone';
    const userKey = (uid || displayName).toLowerCase();
    const isMe =
      (selfIdLower.length > 0 && uid.toLowerCase() === selfIdLower) ||
      (selfEmailLower.length > 0 && (member?.Address ?? '').toLowerCase() === selfEmailLower) ||
      (selfNameLower.length > 0 && displayName.toLowerCase() === selfNameLower);
    const reactedAt = (r.createdDateTime ?? '').trim();
    if (!bucket.Users.has(userKey)) {
      bucket.Users.set(userKey, {
        ...(uid ? { ID: uid } : {}),
        ...(member?.Address?.trim() ? { Email: member.Address.trim() } : {}),
        Name: displayName,
        ...(isMe ? { IsSelf: true } : {}),
        ...(reactedAt ? { ReactedAt: reactedAt } : {}),
      });
    }
    if (isMe) {
      bucket.ReactedByMe = true;
    }
  }

  return [...buckets.values()].map((b) => ({
    Emoji: b.Emoji,
    ReactionType: b.ReactionType,
    Count: b.Users.size,
    Users: [...b.Users.values()],
    ReactedByMe: b.ReactedByMe,
  }));
}

interface TeamsGraphMeProfile {
  UserId: string | null;
  Emails: string[];
  DisplayName: string | null;
}

/** Resolve the signed-in Microsoft Graph user's profile (`UserId`, `DisplayName`, `Emails`). */
export async function ResolveTeamsGraphMeProfile(accessToken: string): Promise<TeamsGraphMeProfile> {
  return resolveTeamsGraphMeProfile(accessToken);
}

async function resolveTeamsGraphMeProfile(accessToken: string): Promise<TeamsGraphMeProfile> {
  try {
    const url = `${GRAPH_V1_BASE_URL}/me?$select=id,mail,userPrincipalName,displayName`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
      if (res.status === 429 || res.status === 401 || retryAfterSeconds !== undefined) {
        const errText = await res.text().catch(() => '');
        throw classifyTeamsGraphError(res.status, errText, 'User.Read', retryAfterSeconds);
      }
      return { UserId: null, Emails: [], DisplayName: null };
    }
    const payload = (await res.json()) as {
      id?: unknown;
      mail?: unknown;
      userPrincipalName?: unknown;
      displayName?: unknown;
    };
    const emails: string[] = [];
    for (const raw of [payload.mail, payload.userPrincipalName]) {
      if (typeof raw === 'string' && raw.trim() && !emails.includes(raw.trim().toLowerCase())) {
        emails.push(raw.trim().toLowerCase());
      }
    }
    return {
      UserId: typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : null,
      Emails: emails,
      DisplayName:
        typeof payload.displayName === 'string' && payload.displayName.trim()
          ? payload.displayName.trim()
          : null,
    };
  } catch (err) {
    if (
      err instanceof InboxChannelError &&
      (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Reauth Required')
    ) {
      throw err;
    }
    return { UserId: null, Emails: [], DisplayName: null };
  }
}

const TEAMS_HOSTED_CONTENT_SRC_RE =
  /https:\/\/graph\.microsoft\.com\/(?:v1\.0|beta)\/chats\/[^/"'\s]+\/messages\/[^/"'\s]+\/hostedContents\/([^/"'\s?]+)\/\$value/gi;

function deriveFileNameFromHttpsUrl(safeUrl: string): string | null {
  try {
    const parsed = new URL(safeUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (!last) return null;
    const decoded = decodeURIComponent(last).trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

function extensionForImageMime(contentType: string): string {
  switch (contentType.toLowerCase()) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'image/bmp':
      return 'bmp';
    case 'image/svg+xml':
      return 'svg';
    default:
      return 'png';
  }
}

function extractAdaptiveCardSummary(
  att: GraphTeamsChatAttachment,
): { Title: string; ActionUrl?: string } | null {
  if (!att.content || !att.content.trim()) return null;
  try {
    const parsed = JSON.parse(att.content) as Record<string, unknown>;
    let title = (att.name ?? '').trim();
    if (!title && typeof parsed['title'] === 'string') {
      title = parsed['title'].trim();
    }
    if (!title && Array.isArray(parsed['body'])) {
      for (const block of parsed['body']) {
        if (block && typeof block === 'object' && typeof (block as Record<string, unknown>)['text'] === 'string') {
          const text = ((block as Record<string, unknown>)['text'] as string).trim();
          if (text) {
            title = text.slice(0, 120);
            break;
          }
        }
      }
    }
    let actionUrl: string | undefined;
    if (Array.isArray(parsed['actions'])) {
      for (const action of parsed['actions']) {
        if (action && typeof action === 'object') {
          const candidate = ValidateSafeHttpsUrl((action as Record<string, unknown>)['url']);
          if (candidate) {
            actionUrl = candidate;
            break;
          }
        }
      }
    }
    if (!title && !actionUrl) return null;
    return { Title: title || 'Teams Card', ...(actionUrl ? { ActionUrl: actionUrl } : {}) };
  } catch {
    return null;
  }
}

const TEAMS_ATTACHMENT_CARD_SNIPPET_LIMIT = 120; // concise single-line title extracted from Adaptive Card body text
const TEAMS_ATTACHMENT_FALLBACK_TEXT_LIMIT = 400; // readable summary cap for card-only, code-snippet, and forwarded messages

function parseTeamsReferenceAttachment(
  att: GraphTeamsChatAttachment,
  rawId: string,
  safeContentUrl: string | undefined,
  safeThumbnailUrl: string | undefined,
): PersistedInboxAttachmentMetadata | null {
  // A reference attachment with an unsafe or missing URL MUST be rejected (never allow javascript:/data:/http:).
  if (!safeContentUrl) {
    return null;
  }
  const fileName = (att.name ?? '').trim() || deriveFileNameFromHttpsUrl(safeContentUrl) || 'Teams Attachment';
  return {
    ID: rawId,
    FileName: fileName,
    ContentType: InferAttachmentMimeType(fileName, 'reference'),
    SizeBytes: 0,
    IsInline: false,
    ExternalUrl: safeContentUrl,
    ...(safeThumbnailUrl ? { ThumbnailUrl: safeThumbnailUrl } : {}),
    AttachmentKind: 'Reference',
    SourceLabel: InferAttachmentSourceLabel(safeContentUrl) ?? 'SharePoint',
  };
}

function parseTeamsCardAttachment(
  att: GraphTeamsChatAttachment,
  rawId: string,
  rawType: string,
  hasRawContentUrl: boolean,
  safeContentUrl: string | undefined,
  safeThumbnailUrl: string | undefined,
): PersistedInboxAttachmentMetadata | null {
  if (hasRawContentUrl && !safeContentUrl) {
    return null;
  }
  const cardInfo = extractAdaptiveCardSummary(att);
  const cardUrl = safeContentUrl ?? cardInfo?.ActionUrl;
  if (!cardUrl) {
    return null;
  }
  const cardTitle = (att.name ?? '').trim() || cardInfo?.Title || 'Teams Card';
  return {
    ID: rawId,
    FileName: cardTitle,
    ContentType: rawType,
    SizeBytes: 0,
    IsInline: false,
    ExternalUrl: cardUrl,
    ...(safeThumbnailUrl ? { ThumbnailUrl: safeThumbnailUrl } : {}),
    AttachmentKind: 'Card',
    SourceLabel: InferAttachmentSourceLabel(cardUrl) ?? 'Teams',
  };
}

function parseTeamsGenericUrlAttachment(
  att: GraphTeamsChatAttachment,
  rawId: string,
  rawType: string,
  hasRawContentUrl: boolean,
  safeContentUrl: string | undefined,
  safeThumbnailUrl: string | undefined,
): PersistedInboxAttachmentMetadata | null {
  if ((hasRawContentUrl && !safeContentUrl) || !safeContentUrl) {
    return null;
  }
  const fileName = (att.name ?? '').trim() || deriveFileNameFromHttpsUrl(safeContentUrl) || 'Teams Attachment';
  return {
    ID: rawId,
    FileName: fileName,
    ContentType: InferAttachmentMimeType(fileName, rawType),
    SizeBytes: 0,
    IsInline: false,
    ExternalUrl: safeContentUrl,
    ...(safeThumbnailUrl ? { ThumbnailUrl: safeThumbnailUrl } : {}),
    AttachmentKind: 'Reference',
    SourceLabel: InferAttachmentSourceLabel(safeContentUrl) ?? 'Teams',
  };
}

function collectTeamsHostedImageAttachments(
  hostedContents: ReadonlyArray<GraphTeamsHostedContent> | null | undefined,
  bodyHtml: string | null | undefined,
  seenIds: Set<string>,
): PersistedInboxAttachmentMetadata[] {
  const hostedMap = new Map<string, { ContentType: string; SizeBytes: number }>();
  for (const hc of hostedContents ?? []) {
    const id = (hc?.id ?? '').trim();
    if (!id) continue;
    const ct = InferAttachmentMimeType('', hc.contentType ?? 'image/png');
    const size =
      typeof hc.contentBytes === 'string' && hc.contentBytes.trim().length > 0
        ? Buffer.from(hc.contentBytes, 'base64').byteLength
        : 0;
    hostedMap.set(id, { ContentType: ct === 'application/octet-stream' ? 'image/png' : ct, SizeBytes: size });
  }
  if (bodyHtml) {
    TEAMS_HOSTED_CONTENT_SRC_RE.lastIndex = 0;
    let match: RegExpExecArray | null = TEAMS_HOSTED_CONTENT_SRC_RE.exec(bodyHtml);
    while (match !== null) {
      const rawHostedId = match[1];
      if (rawHostedId) {
        let decodedId = rawHostedId;
        try {
          decodedId = decodeURIComponent(rawHostedId);
        } catch {
          // Keep raw token if malformed percent-encoding.
        }
        if (!hostedMap.has(decodedId)) {
          hostedMap.set(decodedId, { ContentType: 'image/png', SizeBytes: 0 });
        }
      }
      match = TEAMS_HOSTED_CONTENT_SRC_RE.exec(bodyHtml);
    }
  }

  const out: PersistedInboxAttachmentMetadata[] = [];
  let hostedIdx = 0;
  for (const [hostedId, meta] of hostedMap.entries()) {
    const attId = `hosted:${hostedId}`;
    if (seenIds.has(attId.toLowerCase())) continue;
    seenIds.add(attId.toLowerCase());
    hostedIdx++;
    out.push({
      ID: attId,
      FileName: `teams-image-${hostedIdx}.${extensionForImageMime(meta.ContentType)}`,
      ContentType: meta.ContentType,
      SizeBytes: meta.SizeBytes,
      IsInline: false,
      AttachmentKind: 'HostedImage',
      SourceLabel: 'Teams',
    });
  }
  return out;
}

/**
 * Extract readable fallback plain text for non-file Teams attachments (URL-less Adaptive Cards,
 * code snippets, forwarded messages, and quoted message references) so messages containing only
 * these attachments are preserved rather than silently skipped during sync.
 */
export function ExtractTeamsAttachmentFallbackText(
  attachments: ReadonlyArray<GraphTeamsChatAttachment> | null | undefined,
): string {
  const parts: string[] = [];
  for (const att of attachments ?? []) {
    if (!att) continue;
    const rawType = (att.contentType ?? '').trim().toLowerCase();
    const parsedContent = tryParseJsonRecord(att.content);

    if (rawType === 'application/vnd.microsoft.card.codesnippet' || rawType === 'codesnippet') {
      const title = readFirstNonEmptyString([att.name, parsedContent?.['title']]);
      const lang = readFirstNonEmptyString([parsedContent?.['language']]);
      const header = title || (lang ? `Code snippet (${lang})` : '[Code snippet]');
      parts.push(header);
      continue;
    }

    if (rawType === 'forwardedmessagereference' || rawType === 'messagereference') {
      const preview = readFirstNonEmptyString([
        parsedContent?.['messagePreview'],
        parsedContent?.['messageSender'] && typeof parsedContent['messageSender'] === 'object'
          ? (parsedContent['messageSender'] as Record<string, unknown>)['displayName']
          : undefined,
      ]);
      const label = rawType === 'forwardedmessagereference' ? '[Forwarded message]' : '[Quoted message]';
      parts.push(preview ? `${label} ${preview}` : label);
      continue;
    }

    if (rawType.startsWith('application/vnd.microsoft.card.')) {
      const cardInfo = extractAdaptiveCardSummary(att);
      const subtitle = readFirstNonEmptyString([parsedContent?.['subtitle'], parsedContent?.['text']]);
      const cardSummary = [cardInfo?.Title, subtitle].filter(Boolean).join(' — ');
      parts.push(cardSummary || (att.name ?? '').trim() || '[Teams card]');
      continue;
    }

    const name = (att.name ?? '').trim();
    parts.push(name ? `[Teams attachment: ${name}]` : '[Teams attachment]');
  }
  return parts.join('\n').trim().slice(0, TEAMS_ATTACHMENT_FALLBACK_TEXT_LIMIT);
}

function extractHtmlTagAttribute(attrs: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

/** Replace empty Teams emoji tags with readable Unicode emoji text. */
export function ReplaceEmptyTeamsEmojiTags(html: string): string {
  return replaceEmptyTeamsEmojiTags(html);
}

function replaceEmptyTeamsEmojiTags(html: string): string {
  if (!html || !html.toLowerCase().includes('<emoji')) return html;
  return html
    .replace(/<emoji\b([^>]*)>\s*<\/emoji>/gi, (_m, attrs: string) => {
      return extractHtmlTagAttribute(attrs, 'alt') || extractHtmlTagAttribute(attrs, 'title');
    })
    .replace(/<emoji\b([^>]*)\/>/gi, (_m, attrs: string) => {
      return extractHtmlTagAttribute(attrs, 'alt') || extractHtmlTagAttribute(attrs, 'title');
    });
}

/** Extract fallback alt text from Teams HTML image nodes when plain text is empty. */
export function ExtractTeamsImageAltFallback(html: string): string {
  return extractTeamsImageAltFallback(html);
}

function extractTeamsImageAltFallback(html: string): string {
  if (!html || !html.toLowerCase().includes('<img')) return '';
  const alts: string[] = [];
  const imgRe = /<img\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null = imgRe.exec(html);
  while (m !== null) {
    const alt = extractHtmlTagAttribute(m[1] ?? '', 'alt');
    if (alt) alts.push(alt);
    m = imgRe.exec(html);
  }
  return alts.join(' ').trim();
}

function tryParseJsonRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readFirstNonEmptyString(candidates: ReadonlyArray<unknown>): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim().slice(0, TEAMS_ATTACHMENT_CARD_SNIPPET_LIMIT);
    }
  }
  return '';
}

/**
 * Parse Microsoft Graph Teams `chatMessage.attachments[]` and `hostedContents` (including
 * inline hosted-content `<img>` URLs) into persisted Inbox attachment metadata.
 *
 * Security invariants:
 * - Strictly validates `contentUrl` and `thumbnailUrl` with `ValidateSafeHttpsUrl`
 *   (ONLY `https://` allowed; rejects `javascript:`, `data:`, `http:`, `vbscript:`, etc.).
 * - Skips `messageReference` and `forwardedMessageReference` quote markers so they never
 *   appear as broken file cards.
 * - Infers accurate MIME types from filenames when Graph reports `contentType: "reference"`.
 */
export function ParseTeamsGraphAttachments(input: {
  Attachments?: ReadonlyArray<GraphTeamsChatAttachment> | null;
  HostedContents?: ReadonlyArray<GraphTeamsHostedContent> | null;
  BodyHtml?: string | null;
}): PersistedInboxAttachmentMetadata[] {
  const out: PersistedInboxAttachmentMetadata[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < (input.Attachments ?? []).length; i++) {
    const att = input.Attachments![i];
    if (!att) continue;
    const rawType = (att.contentType ?? '').trim().toLowerCase();
    // Teams uses messageReference / forwardedMessageReference for quoted or forwarded previews, not files.
    if (rawType === 'messagereference' || rawType === 'forwardedmessagereference') {
      continue;
    }

    const rawId = (att.id ?? '').trim() || `teams-att-${i + 1}`;
    const hasRawContentUrl = typeof att.contentUrl === 'string' && att.contentUrl.trim().length > 0;
    const safeContentUrl = ValidateSafeHttpsUrl(att.contentUrl);
    const safeThumbnailUrl = ValidateSafeHttpsUrl(att.thumbnailUrl);

    const parsed =
      rawType === 'reference'
        ? parseTeamsReferenceAttachment(att, rawId, safeContentUrl, safeThumbnailUrl)
        : rawType.startsWith('application/vnd.microsoft.card.')
          ? parseTeamsCardAttachment(att, rawId, rawType, hasRawContentUrl, safeContentUrl, safeThumbnailUrl)
          : parseTeamsGenericUrlAttachment(att, rawId, rawType, hasRawContentUrl, safeContentUrl, safeThumbnailUrl);

    if (parsed && !seenIds.has(parsed.ID.toLowerCase())) {
      seenIds.add(parsed.ID.toLowerCase());
      out.push(parsed);
    }
  }

  out.push(...collectTeamsHostedImageAttachments(input.HostedContents, input.BodyHtml, seenIds));
  return out;
}

function isMicrosoftCloudDriveHost(safeHttpsUrl: string): boolean {
  try {
    const host = new URL(safeHttpsUrl).hostname.toLowerCase();
    return (
      host === 'sharepoint.com' ||
      host.endsWith('.sharepoint.com') ||
      host === 'onedrive.live.com' ||
      host.endsWith('.onedrive.live.com') ||
      host === '1drv.ms'
    );
  } catch {
    return false;
  }
}

const MICROSOFT_DOWNLOAD_REDIRECT_HOST_SUFFIXES: ReadonlyArray<string> = [
  'sharepoint.com',
  'sharepoint-df.com',
  'sharepoint.us',
  'sharepoint.de',
  'sharepoint.cn',
  'onedrive.live.com',
  '1drv.com',
  '1drv.ms',
  'storage.live.com',
  'svc.ms',
  'microsoft.com',
  'office.com',
  'office365.com',
];

function isMicrosoftDownloadRedirectHost(safeHttpsUrl: string): boolean {
  try {
    const host = new URL(safeHttpsUrl).hostname.toLowerCase();
    return MICROSOFT_DOWNLOAD_REDIRECT_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

function encodeGraphShareUrlId(safeHttpsUrl: string): string {
  const b64url = Buffer.from(safeHttpsUrl, 'utf8').toString('base64url');
  return `u!${b64url}`;
}

/** Maximum allowlisted redirect hops followed when downloading pre-signed SharePoint/OneDrive files. */
const MAX_DRIVE_DOWNLOAD_REDIRECT_HOPS = 3; // covers Graph -> SharePoint _layouts/15/download.aspx -> CDN blob redirects without loops

const GRAPH_PDF_CONVERTIBLE_EXTENSIONS: ReadonlySet<string> = new Set([
  'docx',
  'doc',
  'pptx',
  'ppt',
  'rtf',
  'odt',
  'odp',
]);

const GRAPH_PDF_CONVERTIBLE_MIMES: ReadonlySet<string> = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-powerpoint',
  'application/rtf',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.presentation',
]);

function extractConvertibleOfficeExt(fileName: string, contentType: string): string | null {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const ext = fileName.slice(dotIdx + 1).toLowerCase();
    if (GRAPH_PDF_CONVERTIBLE_EXTENSIONS.has(ext)) {
      return ext;
    }
  }
  const normalizedMime = (contentType || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (GRAPH_PDF_CONVERTIBLE_MIMES.has(normalizedMime)) {
    if (normalizedMime.includes('presentation') || normalizedMime.includes('powerpoint')) return 'pptx';
    if (normalizedMime.includes('word')) return 'docx';
    return 'doc';
  }
  return null;
}

async function followSafeMicrosoftDownloadRedirects(
  initialLocationHeader: string | null,
  timeoutMs: number,
): Promise<Response | null> {
  let nextLocation = initialLocationHeader;
  for (let hop = 0; hop < MAX_DRIVE_DOWNLOAD_REDIRECT_HOPS; hop++) {
    const safeLocation = ValidateSafeHttpsUrl(nextLocation);
    if (!safeLocation || !isMicrosoftDownloadRedirectHost(safeLocation)) {
      return null;
    }
    // NEVER forward Bearer Authorization headers to pre-signed SharePoint/OneDrive CDN redirects.
    const hopRes = await fetch(safeLocation, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (hopRes.status >= 300 && hopRes.status < 400) {
      nextLocation = hopRes.headers.get('location');
      await hopRes.body?.cancel().catch(() => undefined);
      continue;
    }
    return hopRes.ok ? hopRes : null;
  }
  return null;
}

/**
 * Resolve a OneDrive or SharePoint reference attachment URL server-side via Microsoft Graph
 * `/shares/u!{base64url}/driveItem/content` (using `?format=pdf` for Word/PowerPoint documents
 * while downloading PDFs, Excel/CSV spreadsheets, images, and text files directly).
 *
 * Strictly enforces:
 * - Host allowlist (`*.sharepoint.com`, `sharepoint.com`, `onedrive.live.com`, `*.onedrive.live.com`, `1drv.ms`)
 * - Allowlisted Microsoft-only redirect validation (never leaks OAuth bearer tokens to redirect hops)
 * - Bounded response body size (`MAX_TEAMS_ATTACHMENT_DOWNLOAD_BYTES`)
 * - Clean `FallbackReason` on HTTP 401/403 (missing `Files.Read.All` scope) while preserving `ExternalUrl`
 */
export async function FetchMicrosoftGraphDriveReferenceContent(
  accessToken: string,
  safeExternalUrl: string,
  fallbackName: string,
  fallbackType: string,
  fallbackSizeBytes = 0,
): Promise<InboxAttachmentContentResult | null> {
  if (!isMicrosoftCloudDriveHost(safeExternalUrl)) {
    return null;
  }
  const shareId = encodeGraphShareUrlId(safeExternalUrl);
  const baseContentUrl = `${GRAPH_V1_BASE_URL}/shares/${encodeURIComponent(shareId)}/driveItem/content`;
  const convertibleExt = extractConvertibleOfficeExt(fallbackName, fallbackType);

  const attemptUrls: Array<{ Url: string; ConvertedFrom: string | null }> = convertibleExt
    ? [
        { Url: `${baseContentUrl}?format=pdf`, ConvertedFrom: convertibleExt },
        { Url: baseContentUrl, ConvertedFrom: null },
      ]
    : [{ Url: baseContentUrl, ConvertedFrom: null }];

  let sawPermissionDenied = false;

  for (const attempt of attemptUrls) {
    try {
      const shareRes = await fetch(attempt.Url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(TEAMS_ATTACHMENT_DOWNLOAD_TIMEOUT_MS),
      });

      if (shareRes.status === 401 || shareRes.status === 403) {
        sawPermissionDenied = true;
        await shareRes.body?.cancel().catch(() => undefined);
        break;
      }

      const contentRes =
        shareRes.status >= 300 && shareRes.status < 400
          ? await followSafeMicrosoftDownloadRedirects(
              shareRes.headers.get('location'),
              TEAMS_ATTACHMENT_DOWNLOAD_TIMEOUT_MS,
            )
          : shareRes.ok
            ? shareRes
            : null;

      if (!contentRes) {
        await shareRes.body?.cancel().catch(() => undefined);
        continue;
      }

      const buf = await readBoundedResponseBuffer(contentRes, MAX_TEAMS_ATTACHMENT_DOWNLOAD_BYTES);
      if (!buf || buf.byteLength === 0) {
        continue;
      }

      if (attempt.ConvertedFrom) {
        // Verify Graph actually returned PDF bytes (%PDF-) on ?format=pdf; otherwise fall back to raw content.
        const isPdfMagic = buf.byteLength >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
        if (!isPdfMagic) {
          continue;
        }
      }

      const dlMime = contentRes.headers.get('content-type')?.split(';')[0]?.trim();
      const effectiveMime = attempt.ConvertedFrom
        ? 'application/pdf'
        : InferAttachmentMimeType(fallbackName, dlMime || fallbackType);

      return {
        Success: true,
        Name: fallbackName,
        ContentType: effectiveMime,
        Base64Content: buf.toString('base64'),
        SizeBytes: buf.byteLength,
        ExternalUrl: safeExternalUrl,
        ...(attempt.ConvertedFrom ? { PreviewConvertedFrom: attempt.ConvertedFrom } : {}),
      };
    } catch {
      // Try next attempt or fall back cleanly to ExternalUrl
    }
  }

  if (sawPermissionDenied) {
    return {
      Success: true,
      Name: fallbackName,
      ContentType: fallbackType,
      SizeBytes: fallbackSizeBytes,
      ExternalUrl: safeExternalUrl,
      FallbackReason:
        'Inline preview requires Microsoft 365 file access permission (Files.Read.All). Reconnect your Microsoft 365 account or open the file directly in OneDrive.',
    };
  }
  return null;
}

async function readBoundedResponseBuffer(
  res: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const clHeader = res.headers.get('content-length');
  if (clHeader) {
    const declared = Number(clHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks, totalBytes);
    } finally {
      reader.releaseLock();
    }
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    return null;
  }
  return Buffer.from(ab);
}

/**
 * Fetch a page-1 raster thumbnail for a SharePoint/OneDrive document via Microsoft Graph
 * `/shares/{shareId}/driveItem/thumbnails`, strictly validating that the returned CDN thumbnail
 * URL is an HTTPS Microsoft/SharePoint host and that the response is a bounded safe raster image.
 */
export async function FetchGraphDriveShareThumbnail(
  accessToken: string,
  safeExternalUrl: string,
  fallbackName: string,
): Promise<InboxAttachmentContentResult> {
  try {
    const shareId = encodeGraphShareUrlId(safeExternalUrl);
    const metaUrl = `${GRAPH_V1_BASE_URL}/shares/${encodeURIComponent(shareId)}/driveItem/thumbnails?$select=large,medium,small`;
    const metaRes = await fetch(metaUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(ATTACHMENT_THUMBNAIL_TIMEOUT_MS),
    });
    if (!metaRes.ok) {
      return {
        Success: false,
        ErrorMessage: `Microsoft Graph thumbnail lookup failed (HTTP ${metaRes.status}).`,
      };
    }
    const payload = (await metaRes.json()) as {
      value?: Array<{
        large?: { url?: string };
        medium?: { url?: string };
        small?: { url?: string };
      }>;
    };
    const firstSet = payload.value?.[0];
    const candidateUrl = firstSet?.large?.url ?? firstSet?.medium?.url ?? firstSet?.small?.url ?? null;
    const safeThumbUrl = ValidateSafeHttpsUrl(candidateUrl);
    if (!safeThumbUrl || !isMicrosoftDownloadRedirectHost(safeThumbUrl)) {
      return { Success: false, ErrorMessage: 'No valid Microsoft thumbnail URL returned for document.' };
    }
    const imgRes = await fetch(safeThumbUrl, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(ATTACHMENT_THUMBNAIL_TIMEOUT_MS),
    });
    if (!imgRes.ok) {
      return {
        Success: false,
        ErrorMessage: `Document thumbnail fetch failed (HTTP ${imgRes.status}).`,
      };
    }
    const mime = imgRes.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? 'image/jpeg';
    if (!IsSafeAttachmentThumbnailMime(mime)) {
      await imgRes.body?.cancel().catch(() => undefined);
      return { Success: false, ErrorMessage: 'Thumbnail response is not a safe raster image.' };
    }
    const buf = await readBoundedResponseBuffer(imgRes, MAX_ATTACHMENT_THUMBNAIL_BYTES);
    if (!buf || buf.byteLength === 0) {
      return { Success: false, ErrorMessage: 'Document thumbnail exceeded size limit or was empty.' };
    }
    const sniffedMime = SniffSafeRasterImageMime(buf);
    if (!sniffedMime || !IsSafeAttachmentThumbnailMime(sniffedMime)) {
      return { Success: false, ErrorMessage: 'Thumbnail response bytes are not a valid safe raster image.' };
    }
    return {
      Success: true,
      Name: fallbackName,
      ContentType: sniffedMime,
      Base64Content: buf.toString('base64'),
      SizeBytes: buf.byteLength,
      ExternalUrl: safeExternalUrl,
    };
  } catch (err) {
    return {
      Success: false,
      ErrorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

async function fetchGraphDriveShareThumbnail(
  accessToken: string,
  safeExternalUrl: string,
  fallbackName: string,
): Promise<InboxAttachmentContentResult> {
  return FetchGraphDriveShareThumbnail(accessToken, safeExternalUrl, fallbackName);
}

/** Build normalized participant roster and lookup maps from Graph Teams members. */
export function BuildTeamsChatParticipants(
  members: Parameters<typeof buildTeamsChatParticipants>[0],
  selfEmail: Parameters<typeof buildTeamsChatParticipants>[1],
  selfName: Parameters<typeof buildTeamsChatParticipants>[2],
  internalDomains?: Parameters<typeof buildTeamsChatParticipants>[3],
  selfHints?: Parameters<typeof buildTeamsChatParticipants>[4],
): ReturnType<typeof buildTeamsChatParticipants> {
  return buildTeamsChatParticipants(members, selfEmail, selfName, internalDomains, selfHints);
}

function buildTeamsChatParticipants(
  rawMembers: ReadonlyArray<GraphTeamsChatMember>,
  userEmail: string,
  _selfName: string,
  internalDomains: ReadonlyArray<string>,
  selfIdentity?: {
    UserId?: string | null;
    Emails?: ReadonlyArray<string>;
    DisplayNames?: ReadonlyArray<string>;
  },
): {
  Participants: InboxThreadParticipantRecord[];
  ByUserId: Map<string, InboxThreadParticipantRecord>;
  ByNameLower: Map<string, InboxThreadParticipantRecord>;
  SelfUserId: string | null;
  SelfIdentityResolved: boolean;
} {
  const selfEmailSet = new Set<string>();
  for (const e of [userEmail, ...(selfIdentity?.Emails ?? [])]) {
    const cleaned = (e ?? '').trim().toLowerCase();
    if (cleaned) selfEmailSet.add(cleaned);
  }
  const selfEmailDomain = extractEmailDomain(userEmail || [...selfEmailSet][0] || '');

  let selfTenantId: string | null = null;
  let selfUserId: string | null = selfIdentity?.UserId?.trim() || null;
  let selfIdentityResolved = Boolean(selfUserId);

  // Pass 1 (R4-H2 + R5-H3): Require a positively verified Entra userId (from /me) or email match
  // (non-guest, non-federated) to identify self. Never identify an email-less participant solely by displayName!
  const uidMatchedSelf = selfUserId
    ? rawMembers.find((m) => {
        const uidLower = (m.userId ?? '').trim().toLowerCase();
        const isFed = (m.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
        return uidLower === selfUserId!.toLowerCase() && !hasTeamsGuestRole(m.roles) && !isFed;
      })
    : undefined;
  if (uidMatchedSelf) {
    selfIdentityResolved = true;
    if (uidMatchedSelf.tenantId?.trim()) selfTenantId = uidMatchedSelf.tenantId.trim();
  } else {
    const emailMatchedSelfCandidates = rawMembers.filter((m) => {
      const emailLower = (m.email ?? '').trim().toLowerCase();
      const isFed = (m.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
      return emailLower.length > 0 && selfEmailSet.has(emailLower) && !hasTeamsGuestRole(m.roles) && !isFed;
    });
    if (emailMatchedSelfCandidates.length === 1) {
      const selfCandidate = emailMatchedSelfCandidates[0]!;
      selfIdentityResolved = true;
      if (selfCandidate.tenantId?.trim()) selfTenantId = selfCandidate.tenantId.trim();
      if (!selfUserId && selfCandidate.userId?.trim()) selfUserId = selfCandidate.userId.trim();
    } else if (emailMatchedSelfCandidates.length > 1) {
      const distinctTenants = new Set(
        emailMatchedSelfCandidates.map((m) => (m.tenantId ?? '').trim().toLowerCase()).filter(Boolean),
      );
      if (distinctTenants.size === 1) {
        selfTenantId = [...distinctTenants][0]!;
      }
    }
  }

  const byKey = new Map<string, InboxThreadParticipantRecord>();
  const byUserId = new Map<string, InboxThreadParticipantRecord>();
  const byNameLower = new Map<string, InboxThreadParticipantRecord>();
  const ambiguousNames = new Set<string>();

  for (const m of rawMembers) {
    const name = (m.displayName ?? '').trim();
    const email = (m.email ?? '').trim();
    const uid = (m.userId ?? '').trim();
    const tenantId = (m.tenantId ?? '').trim() || null;
    const userIdentityType = (m.userIdentityType ?? '').trim() || null;
    if (!name && !email && !uid) continue;

    // Never allow a display-name match, guest role, federated identity, or contradictory
    // email / userId / tenantId to be misidentified as self (R4-H2 + R5-H3).
    const emailLower = email.toLowerCase();
    const hasEmail = emailLower.length > 0;
    const hasUid = uid.length > 0;
    const isGuestRole = hasTeamsGuestRole(m.roles);
    const isFederated = (userIdentityType ?? '').toLowerCase() === 'federateduser';
    const matchesEmail =
      selfIdentityResolved && hasEmail && selfEmailSet.has(emailLower);
    const contradictsEmail = hasEmail && selfEmailSet.size > 0 && !selfEmailSet.has(emailLower);
    const matchesUid = hasUid && selfUserId !== null && uid.toLowerCase() === selfUserId.toLowerCase();
    const contradictsUid = hasUid && selfUserId !== null && uid.toLowerCase() !== selfUserId.toLowerCase();
    const contradictsTenant = Boolean(
      selfTenantId && tenantId && tenantId.toLowerCase() !== selfTenantId.toLowerCase(),
    );
    const isSelf =
      !isGuestRole &&
      !isFederated &&
      !contradictsEmail &&
      !contradictsUid &&
      !contradictsTenant &&
      (matchesEmail || matchesUid);

    const isExternal = ClassifyTeamsMemberIsExternal(
      {
        Email: email,
        TenantID: tenantId,
        UserIdentityType: userIdentityType,
        Roles: m.roles ?? null,
        IsSelf: isSelf,
      },
      { SelfTenantID: selfTenantId, SelfEmailDomain: selfEmailDomain, InternalDomains: internalDomains },
    );
    const resolvedEmail = email || (isSelf ? userEmail.trim() : '');
    const resolvedName = name || resolvedEmail || 'Teams Participant';
    // R5-H2: Key strictly by stable provider userId first so two distinct Teams identities
    // sharing an email (e.g. internal user + cross-tenant guest) NEVER collapse into one entry!
    const dedupeKey = uid
      ? `uid:${uid.toLowerCase()}`
      : resolvedEmail
        ? `email:${resolvedEmail.toLowerCase()}::tenant:${(tenantId ?? '').toLowerCase()}::ext:${isExternal ? '1' : '0'}`
        : `anon:${resolvedName.toLowerCase()}::tenant:${(tenantId ?? '').toLowerCase()}::${byKey.size}`;

    const record: InboxThreadParticipantRecord = {
      Name: resolvedName,
      Address: resolvedEmail,
      ExternalUserID: uid || null,
      TenantID: tenantId,
      IsExternal: isExternal,
      IsSelf: isSelf,
      Role: 'To',
    };
    const existing = byKey.get(dedupeKey);
    if (!existing) {
      byKey.set(dedupeKey, record);
    } else {
      byKey.set(dedupeKey, {
        ...existing,
        IsExternal: Boolean(existing.IsExternal) || isExternal,
        IsSelf: Boolean(existing.IsSelf) && isSelf,
      });
    }
    if (uid) {
      byUserId.set(uid.toLowerCase(), byKey.get(dedupeKey)!);
    }
    if (resolvedName) {
      const nameKey = resolvedName.toLowerCase();
      if (byNameLower.has(nameKey) || ambiguousNames.has(nameKey)) {
        // Collision: remove from ByNameLower so SyncAccount never misattributes a guest's message!
        byNameLower.delete(nameKey);
        ambiguousNames.add(nameKey);
      } else {
        byNameLower.set(nameKey, byKey.get(dedupeKey)!);
      }
    }
  }

  return {
    Participants: [...byKey.values()],
    ByUserId: byUserId,
    ByNameLower: byNameLower,
    SelfUserId: selfUserId,
    SelfIdentityResolved: selfIdentityResolved,
  };
}

function formatTeamsChatTitle(
  chat: GraphTeamsChat,
  messages: ReadonlyArray<GraphTeamsChatMessage>,
  participants: ReadonlyArray<InboxThreadParticipantRecord>,
  selfNameLower: string,
): string {
  if (chat.topic && chat.topic.trim().length > 0) {
    return chat.topic.trim();
  }
  const otherMembers = participants
    .filter((p) => !p.IsSelf && p.Name.trim().length > 0)
    .map((p) => p.Name.trim());
  if (otherMembers.length > 0) {
    return otherMembers.slice(0, 3).join(', ');
  }
  const previewSender = chat.lastMessagePreview?.from?.user?.displayName?.trim();
  const otherSenders = new Set<string>();
  for (const m of messages) {
    const name = m.from?.user?.displayName?.trim();
    if (name && name.toLowerCase() !== selfNameLower) {
      otherSenders.add(name);
    }
  }
  if (otherSenders.size === 0 && previewSender && previewSender.toLowerCase() !== selfNameLower) {
    otherSenders.add(previewSender);
  }
  if (otherSenders.size > 0) {
    return [...otherSenders].slice(0, 3).join(', ');
  }
  return chat.chatType === 'oneOnOne' ? 'Teams Chat' : 'Teams Group Chat';
}

@RegisterClass(BaseInboxChannelProvider, 'TeamsDelegatedChat')
export class TeamsDelegatedChatInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'TeamsDelegatedChat';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'chat-stream',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    ReactionPalette: [...TEAMS_ALLOWED_EMOJIS],
    SupportsQuoteReply: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Chat', ToSource: 'Supported', FromSource: 'Poll' },
    SupportsDraftSync: false,
    SupportsAttachments: false,
    SupportsOutboundAttachments: false,
    SupportsNewConversation: false,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: true,
    PushTransport: 'Webhook',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    SupportsReactions: true,
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      RequireUnicodeEmoji: true,
      QuickReactions: [...TEAMS_QUICK_REACTIONS],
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
    if (channelType === 'Teams') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        QuickReactions: [...TEAMS_QUICK_REACTIONS],
        SupportsRemove: true,
      };
    }
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async SearchDirectoryRecipients(
    ctx: InboxChannelProviderContext,
    query: string,
    limit: number,
  ): Promise<InboxDirectoryRecipientResult[]> {
    try {
      const { accessToken } = await resolveTeamsDelegatedToken(ctx);
      return await fetchGraphDirectoryWithBearerToken(accessToken, true, query, limit);
    } catch {
      return [];
    }
  }

  /**
   * Preserve tenant-aware Teams chat participant external classification instead of
   * flagging same-tenant members or non-email handles as external when InternalDomains is empty.
   */
  public override ResolveReplyAudience(
    recipients: ReadonlyArray<InboxRecipient>,
    secret: string,
    internalDomains: ReadonlyArray<string> = [],
  ): InboxReplyAudience {
    const internalSet = new Set(
      internalDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
    );
    const classified = recipients.map((r) => {
      const addr = r.Address.trim();
      if (IsUuidIdentifier(addr) || !addr.includes('@') || addr.toLowerCase().startsWith('teams-chat:')) {
        return { ...r, IsExternal: Boolean(r.IsExternal) };
      }
      const domain = extractEmailDomain(addr);
      if (internalSet.size > 0) {
        return { ...r, IsExternal: Boolean(r.IsExternal) || !internalSet.has(domain) };
      }
      return { ...r, IsExternal: Boolean(r.IsExternal) };
    });
    return {
      Recipients: classified,
      HasExternalRecipient: classified.some((r) => r.IsExternal),
      AudienceHash: ComputeAudienceHash(classified, secret),
    };
  }

  public override async ResolveConversationReplyAudience(
    ctx: InboxChannelProviderContext,
    input: InboxConversationAudienceInput,
  ): Promise<InboxConversationAudienceResult | null> {
    if (input.MessageKind === 'Forward') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: 'TeamsDelegatedChat does not support forwarding messages to another chat.',
      };
    }
    const rawThreadId = input.ThreadProviderID?.trim() ?? '';
    const chatId = rawThreadId.startsWith('teams-') ? rawThreadId.slice('teams-'.length) : rawThreadId;
    if (!chatId) {
      return null;
    }
    const selfName = ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser);
    const accountEmail = (ctx.Account.AddressOrHandle ?? ctx.Principal.ContextUser.Email ?? '').trim();

    let participants: InboxThreadParticipantRecord[] = [];
    let liveGraphSucceededEmpty = false;
    let liveGraphError: string | null = null;

    // Always query complete live Graph membership (following @odata.nextLink) first so newly
    // added external guests are never missed at preview, queue, or dispatch time.
    try {
      const { accessToken, userEmail } = await resolveTeamsDelegatedToken(ctx);
      const liveMembers = await this.fetchAllTeamsChatMembers(accessToken, chatId);
      if (liveMembers.length > 0) {
        const built = buildTeamsChatParticipants(
          liveMembers,
          userEmail || accountEmail,
          selfName,
          ctx.InternalDomains ?? [],
        );
        participants = built.Participants;
      } else {
        liveGraphSucceededEmpty = true;
      }
    } catch (err) {
      liveGraphError = err instanceof Error ? err.message : String(err);
    }

    // Queue and dispatch MUST fail closed unless live Graph positively returned current chat members.
    const effectiveMode = input.Mode ?? 'queue';
    if (effectiveMode === 'queue' || effectiveMode === 'dispatch') {
      if (participants.length === 0) {
        return {
          Authoritative: false,
          Recipients: [],
          ErrorMessage: liveGraphError
            ? `Unable to verify current Microsoft Teams chat membership: ${liveGraphError}`
            : 'Unable to verify current Microsoft Teams chat membership (Graph returned no chat members).',
        };
      }
    } else if (participants.length === 0 && !liveGraphSucceededEmpty) {
      // Offline preview fallback: read persisted chatParticipants newest-first with explicit
      // positive MaxRows + deterministic ID tie-breaker so entity UserViewMaxRows caps never
      // mask a newer roster.
      participants = await this.loadLatestChatParticipantsFromStore(ctx, chatId);
      if (participants.length === 0) {
        participants = this.extractLatestChatParticipantsFromMessages(input.ThreadMessages);
      }
    }

    const recipients = this.buildRecipientsFromChatParticipants(participants, accountEmail);
    if (recipients.length === 0) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: liveGraphError
          ? `Unable to verify Microsoft Teams chat participants: ${liveGraphError}`
          : 'Unable to verify Microsoft Teams chat participants (no chat members available).',
      };
    }

    return {
      Authoritative: true,
      Recipients: recipients,
    };
  }

  private async fetchAllTeamsChatMembers(
    accessToken: string,
    chatId: string,
  ): Promise<GraphTeamsChatMember[]> {
    const members: GraphTeamsChatMember[] = [];
    const visited = new Set<string>();
    let nextUrl: string | null = `${GRAPH_V1_BASE_URL}/me/chats/${encodeURIComponent(chatId)}/members`;
    let pageCount = 0;

    while (nextUrl !== null) {
      if (visited.has(nextUrl)) {
        throw new Error('Microsoft Graph /members pagination encountered a cyclic @odata.nextLink.');
      }
      if (pageCount >= MAX_GRAPH_MEMBER_PAGES) {
        throw new Error('Microsoft Graph /members pagination exceeded maximum page limit.');
      }
      visited.add(nextUrl);
      pageCount++;

      const page: GraphTeamsChatMembersPage = await fetchTeamsGraphJson<GraphTeamsChatMembersPage>(
        nextUrl,
        accessToken,
        'Chat.Read',
      );
      // R4-H1 + R5-H1: Reject malformed pages without a valid `value` array or with unidentifiable
      // member objects (e.g. `{}` or `{ id: 'membership-ID' }`) instead of silently skipping them.
      if (!Array.isArray(page.value)) {
        throw new Error('Microsoft Graph /members response omitted a valid value array.');
      }
      for (const item of page.value) {
        const validatedMember = validateGraphTeamsChatMember(item);
        if (!validatedMember) {
          throw new Error('Microsoft Graph /members response contained a malformed or unidentifiable member entry.');
        }
        members.push(validatedMember);
      }

      const hasNextLinkProp = Object.prototype.hasOwnProperty.call(page, '@odata.nextLink');
      const rawNext: unknown = page['@odata.nextLink'];
      if (!hasNextLinkProp || rawNext === undefined) {
        nextUrl = null;
      } else if (typeof rawNext !== 'string') {
        throw new Error('Microsoft Graph /members returned a non-string @odata.nextLink.');
      } else {
        const trimmedNext = rawNext.trim();
        if (!trimmedNext || !trimmedNext.startsWith(`${GRAPH_V1_BASE_URL}/`)) {
          throw new Error('Microsoft Graph /members returned an invalid or off-host @odata.nextLink.');
        }
        if (visited.has(trimmedNext)) {
          throw new Error('Microsoft Graph /members returned a cyclic @odata.nextLink.');
        }
        nextUrl = trimmedNext;
      }
    }
    return members;
  }

  public override async ValidateOutboundDispatch(
    ctx: InboxChannelProviderContext,
    input: InboxOutboundValidationInput,
  ): Promise<InboxOutboundValidationResult> {
    const base = await super.ValidateOutboundDispatch(ctx, input);
    if (!base.Valid) {
      return base;
    }
    if (input.MessageKind === 'Forward') {
      return {
        Valid: false,
        ErrorMessage: 'TeamsDelegatedChat does not support forwarding messages to another chat.',
      };
    }
    if (input.Attachments && input.Attachments.length > 0) {
      return {
        Valid: false,
        ErrorMessage: 'TeamsDelegatedChat does not support outbound file attachments.',
      };
    }
    const rawThreadId = input.ThreadProviderID?.trim() ?? '';
    const chatId = rawThreadId.startsWith('teams-') ? rawThreadId.slice('teams-'.length) : rawThreadId;
    if (!chatId) {
      return {
        Valid: false,
        ErrorMessage: 'TeamsDelegatedChat requires an existing Teams chat ThreadProviderID to send a reply.',
      };
    }
    return { Valid: true };
  }

  private extractLatestChatParticipantsFromMessages(
    messages:
      | ReadonlyArray<
          Pick<MJInboxMessageEntity, 'MetadataJSON'> &
            Partial<Pick<MJInboxMessageEntity, 'IsDraft' | 'OutboxState'>>
        >
      | undefined,
  ): InboxThreadParticipantRecord[] {
    if (!messages || messages.length === 0) {
      return [];
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m) continue;
      // R4-M10: Only read persisted chatParticipants from eligible non-draft/sent rows.
      if (m.IsDraft) continue;
      if (m.OutboxState && m.OutboxState !== 'None' && m.OutboxState !== 'Sent') continue;
      const parsed = this.parseChatParticipantsFromMetadata(m.MetadataJSON);
      if (parsed.length > 0) {
        return parsed;
      }
    }
    return [];
  }

  private async loadLatestChatParticipantsFromStore(
    ctx: InboxChannelProviderContext,
    chatId: string,
  ): Promise<InboxThreadParticipantRecord[]> {
    const TEAMS_PARTICIPANT_LOOKUP_PAGE_SIZE = 50; // explicit positive MaxRows required by GenericDatabaseProvider for OFFSET/StartRow pagination
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const threadRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ID'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(`teams-${chatId}`)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      const threadId = threadRes.Success ? threadRes.Results[0]?.ID : undefined;
      if (!threadId) {
        return [];
      }
      let offset = 0;
      const seenMessageIds = new UUIDSet();
      while (true) {
        const msgRes = await rv.RunView<{
          ID?: string;
          IsDraft?: boolean;
          OutboxState?: MJInboxMessageEntity['OutboxState'];
          MetadataJSON?: string | null;
        }>(
          {
            EntityName: 'MJ: Inbox Messages',
            Fields: ['ID', 'IsDraft', 'OutboxState', 'MetadataJSON'],
            ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}' AND IsDraft = 0 AND OutboxState IN ('None', 'Sent')`,
            OrderBy: 'ReceivedAt DESC, __mj_CreatedAt DESC, ID DESC',
            MaxRows: TEAMS_PARTICIPANT_LOOKUP_PAGE_SIZE,
            StartRow: offset,
            BypassCache: true,
            ResultType: 'simple',
          },
          ctx.Principal.ContextUser,
        );
        if (!msgRes.Success || msgRes.Results.length === 0) {
          break;
        }
        let sawNewRow = false;
        for (const row of msgRes.Results) {
          const rowId = row.ID?.trim();
          if (rowId) {
            if (seenMessageIds.Has(rowId)) continue;
            seenMessageIds.Add(rowId);
          }
          sawNewRow = true;
          if (row.IsDraft) continue;
          if (row.OutboxState && row.OutboxState !== 'None' && row.OutboxState !== 'Sent') continue;
          const parsed = this.parseChatParticipantsFromMetadata(row.MetadataJSON);
          if (parsed.length > 0) {
            return parsed;
          }
        }
        if (!sawNewRow) {
          break;
        }
        offset += msgRes.Results.length;
        const totalRowCount = typeof msgRes.TotalRowCount === 'number' ? msgRes.TotalRowCount : 0;
        if (totalRowCount > 0 && offset >= totalRowCount) {
          break;
        }
        if (totalRowCount <= 0 && msgRes.Results.length < TEAMS_PARTICIPANT_LOOKUP_PAGE_SIZE) {
          break;
        }
      }
    } catch {
      // Fail closed in caller when no participants are found.
    }
    return [];
  }

  private parseChatParticipantsFromMetadata(
    metadataJson: string | null | undefined,
  ): InboxThreadParticipantRecord[] {
    if (!metadataJson) {
      return [];
    }
    try {
      const parsed = JSON.parse(metadataJson) as { chatParticipants?: InboxThreadParticipantRecord[] };
      return Array.isArray(parsed.chatParticipants) && parsed.chatParticipants.length > 0
        ? parsed.chatParticipants
        : [];
    } catch {
      return [];
    }
  }

  private buildRecipientsFromChatParticipants(
    participants: ReadonlyArray<InboxThreadParticipantRecord>,
    accountEmail: string,
  ): InboxRecipient[] {
    if (participants.length === 0) {
      return [];
    }
    const accountEmailLower = accountEmail.toLowerCase();
    // R5-H2: NEVER discard a confirmed non-self participant (`p.IsSelf === false`, e.g. a
    // cross-tenant guest sharing the sender's email) solely because its email matches accountEmail!
    const others = participants.filter((p) => {
      if (p.IsSelf === true) return false;
      if (p.IsSelf === false) return true;
      if (p.IsExternal) return true;
      const addrLower = (p.Address ?? '').trim().toLowerCase();
      return !(accountEmailLower && addrLower && addrLower === accountEmailLower);
    });
    // Allow self-only chats ONLY when positively established by a non-empty participants list.
    const chosen = others.length > 0 ? others : participants;
    // Detect email address collisions across distinct Teams identities (e.g. internal user and
    // external guest with different userIds sharing one email) and disambiguate via ExternalUserID
    // so both identities survive distinctly into AudienceHash and external classification!
    const emailCounts = new Map<string, number>();
    for (const p of chosen) {
      const emailLower = (p.Address ?? '').trim().toLowerCase();
      if (emailLower) {
        emailCounts.set(emailLower, (emailCounts.get(emailLower) ?? 0) + 1);
      }
    }
    const seenIdentity = new Set<string>();
    const recipients: InboxRecipient[] = [];
    for (let idx = 0; idx < chosen.length; idx++) {
      const p = chosen[idx]!;
      const rawEmail = (p.Address ?? '').trim();
      const rawUid = (p.ExternalUserID ?? '').trim();
      const rawName = (p.Name ?? '').trim();
      const emailCollides = Boolean(rawEmail && (emailCounts.get(rawEmail.toLowerCase()) ?? 0) > 1);
      const address =
        emailCollides && rawUid
          ? rawUid
          : rawEmail || rawUid || rawName;
      if (!address) continue;
      // R6-1 + R6-2: Preserve stable ExternalUserID on every recipient so replacing a member's
      // Entra userId (even with the same email!) invalidates AudienceHash, and NEVER collapse
      // two anonymous display-name-only members sharing a name!
      const identityKey = rawUid
        ? `uid:${rawUid.toLowerCase()}`
        : rawEmail
          ? `addr:${rawEmail.toLowerCase()}:ext:${p.IsExternal ? '1' : '0'}:tenant:${(p.TenantID ?? '').toLowerCase()}`
          : `anon:${idx}:${rawName.toLowerCase()}:ext:${p.IsExternal ? '1' : '0'}`;
      if (seenIdentity.has(identityKey)) continue;
      seenIdentity.add(identityKey);
      recipients.push({
        Name: rawName || undefined,
        Address: address,
        ...(rawUid ? { ExternalUserID: rawUid } : {}),
        Role: 'To',
        IsExternal: Boolean(p.IsExternal),
      });
    }
    return recipients;
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { accessToken, userEmail } = await resolveTeamsDelegatedToken(ctx);
    const receivedAfter = ResolveEffectiveSyncReceivedAfter(
      ctx.Account.SyncCursorJSON,
      ctx.Account.SyncPolicyJSON,
      forceFullSync,
      ctx.MaxSyncLookbackDays,
    );
    const meProfile = await resolveTeamsGraphMeProfile(accessToken);
    const selfEmails = new Set<string>();
    for (const candidate of [
      userEmail,
      ctx.Account.AddressOrHandle,
      ctx.Principal.ContextUser.Email,
      ...meProfile.Emails,
    ]) {
      const cleaned = (candidate ?? '').trim().toLowerCase();
      if (cleaned) selfEmails.add(cleaned);
    }
    const resolvedAccountDisplayName = ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser);
    const selfNames = new Set<string>();
    for (const candidate of [ctx.Principal.ContextUser.Name, meProfile.DisplayName, resolvedAccountDisplayName]) {
      const cleaned = (candidate ?? '').trim().toLowerCase();
      if (cleaned) selfNames.add(cleaned);
    }
    const selfName = (meProfile.DisplayName || resolvedAccountDisplayName || '').trim();
    const selfNameLower = selfName.toLowerCase();
    const primarySelfEmail = userEmail || meProfile.Emails[0] || '';
    const selfEmailDomain = extractEmailDomain(primarySelfEmail);

    // R3-H11 / R4-H08 / R5-H01: Capture traversal start time before listing chats and parse
    // durable Teams continuation state (pendingNextChatsUrl, pendingChatMessageLinks,
    // pendingTraversalStartedAt, pendingHighWatermark, and carried failure markers) so >250 chats
    // and >250 messages/chat resume across sweeps without losing messages arriving mid-traversal!
    const sweepStartMs = Date.now();
    const parsedTeamsExtra = (() => {
      if (forceFullSync || !ctx.Account.SyncCursorJSON?.trim()) {
        return {
          PendingNextChatsUrl: null as string | null,
          PendingChatMessageLinks: {} as Record<string, string>,
          PendingHighWatermarkMs: null as number | null,
          PendingTraversalStartedAtMs: null as number | null,
          PendingEarliestFailedMs: null as number | null,
          PendingHasFailedWithoutTimestamp: false,
        };
      }
      try {
        const obj = JSON.parse(ctx.Account.SyncCursorJSON) as Record<string, unknown>;
        const rawChats =
          typeof obj['pendingNextChatsUrl'] === 'string' &&
          obj['pendingNextChatsUrl'].trim().startsWith(`${GRAPH_V1_BASE_URL}/`)
            ? obj['pendingNextChatsUrl'].trim()
            : null;
        const rawMsgLinks: Record<string, string> = {};
        if (obj['pendingChatMessageLinks'] && typeof obj['pendingChatMessageLinks'] === 'object' && !Array.isArray(obj['pendingChatMessageLinks'])) {
          for (const [k, v] of Object.entries(obj['pendingChatMessageLinks'] as Record<string, unknown>)) {
            if (typeof v === 'string' && v.trim().startsWith(`${GRAPH_V1_BASE_URL}/`)) {
              rawMsgLinks[k] = v.trim();
            }
          }
        }
        const rawHigh = parseIsoTimestampMs(obj['pendingHighWatermark']);
        const rawTraversalStart = parseIsoTimestampMs(obj['pendingTraversalStartedAt']);
        const rawEarliestFailed = parseIsoTimestampMs(obj['pendingEarliestFailed']);
        const rawHasFailedWithoutTs = obj['pendingHasFailedWithoutTimestamp'] === true;
        return {
          PendingNextChatsUrl: rawChats,
          PendingChatMessageLinks: rawMsgLinks,
          PendingHighWatermarkMs: rawHigh,
          PendingTraversalStartedAtMs: rawTraversalStart,
          PendingEarliestFailedMs: rawEarliestFailed,
          PendingHasFailedWithoutTimestamp: rawHasFailedWithoutTs,
        };
      } catch {
        return {
          PendingNextChatsUrl: null as string | null,
          PendingChatMessageLinks: {} as Record<string, string>,
          PendingHighWatermarkMs: null as number | null,
          PendingTraversalStartedAtMs: null as number | null,
          PendingEarliestFailedMs: null as number | null,
          PendingHasFailedWithoutTimestamp: false,
        };
      }
    })();

    const TEAMS_MAX_CHAT_PAGES = 10; // bounds Graph pagination to 250 chats per sweep
    const chats: GraphTeamsChat[] = [];
    let nextChatsUrl: string | null =
      parsedTeamsExtra.PendingNextChatsUrl ??
      `${GRAPH_V1_BASE_URL}/me/chats?$top=${TEAMS_CHATS_PAGE_SIZE}&$expand=lastMessagePreview`;
    const visitedChatUrls = new Set<string>();
    let chatsTruncated = false;
    let nextPendingChatsUrl: string | null = null;
    let invalidPaginationLinkSeen = false;
    for (let chatPage = 0; chatPage < TEAMS_MAX_CHAT_PAGES && nextChatsUrl; chatPage++) {
      if (ctx.AbortSignal?.aborted) {
        chatsTruncated = true;
        nextPendingChatsUrl = nextChatsUrl;
        break;
      }
      visitedChatUrls.add(nextChatsUrl);
      const chatsResp = await fetchTeamsGraphJson<{ value?: GraphTeamsChat[]; '@odata.nextLink'?: unknown }>(
        nextChatsUrl,
        accessToken,
        'Chat.Read',
      );
      if (Array.isArray(chatsResp.value)) {
        chats.push(...chatsResp.value);
      }
      const rawNext = typeof chatsResp['@odata.nextLink'] === 'string' ? chatsResp['@odata.nextLink'].trim() : '';
      if (!rawNext) {
        nextChatsUrl = null;
      } else if (!rawNext.startsWith(`${GRAPH_V1_BASE_URL}/`) || visitedChatUrls.has(rawNext)) {
        LogError('Inbox Teams chat pagination rejected invalid or cyclic @odata.nextLink; holding cursor.');
        invalidPaginationLinkSeen = true;
        chatsTruncated = true;
        nextChatsUrl = null;
      } else if (chatPage === TEAMS_MAX_CHAT_PAGES - 1) {
        chatsTruncated = true;
        nextPendingChatsUrl = rawNext;
        nextChatsUrl = null;
      } else {
        nextChatsUrl = rawNext;
      }
    }
    const nextPendingChatLinks: Record<string, string> = { ...parsedTeamsExtra.PendingChatMessageLinks };

    let syncedThreads = 0;
    let syncedMessages = 0;
    const newMessageIds: string[] = [];
    const handledTimestampsMs: number[] = [];
    const seenChatIds = new Set<string>();
    const reconciledChatIds = new Set<string>();
    let earliestFailedMs: number | null = null;
    let hasFailedWithoutTimestamp = false;
    let firstErrorMessage: string | undefined;

    const seenChatEvidenceById = new Map<
      string,
      {
        PreviewInfo: {
          TimestampMs: number;
          IsVerifiedOutbound: boolean;
          SenderUserId: string | null;
          MessageId: string | null;
        } | null;
        RawCandidate: {
          Direction: MJInboxMessageEntity['Direction'];
          TimestampMs: number;
          ID: string | null;
        } | null;
      }
    >();

    for (const chat of chats) {
      if (ctx.AbortSignal?.aborted) {
        break;
      }
      const chatId = chat.id?.trim();
      if (!chatId) continue;
      seenChatIds.add(chatId.toLowerCase());

      const chatReadWatermark = chat.viewpoint?.lastMessageReadDateTime?.trim() || null;
      const chatReadWatermarkMs = chatReadWatermark ? Date.parse(chatReadWatermark) : Number.NaN;
      const hasValidWatermark = Number.isFinite(chatReadWatermarkMs);
      const previewInfo = this.extractTeamsChatPreviewInfo(chat, meProfile.UserId);
      seenChatEvidenceById.set(chatId.toLowerCase(), { PreviewInfo: previewInfo, RawCandidate: null });

      const chatUpdatedRaw = chat.lastMessagePreview?.createdDateTime ?? chat.lastUpdatedDateTime;
      const chatUpdatedMs = chatUpdatedRaw ? Date.parse(chatUpdatedRaw) : Number.NaN;
      const pendingChatResumeUrl = nextPendingChatLinks[chatId] ?? null;
      if (!pendingChatResumeUrl && receivedAfter && Number.isFinite(chatUpdatedMs) && chatUpdatedMs < receivedAfter.getTime()) {
        if (hasValidWatermark || previewInfo?.IsVerifiedOutbound) {
          reconciledChatIds.add(chatId.toLowerCase());
          await this.reconcileTeamsChatReadWatermark(
            ctx,
            chatId,
            chatReadWatermark,
            hasValidWatermark ? chatReadWatermarkMs : null,
            { PreviewInfo: previewInfo, SelfUserId: meProfile.UserId },
          );
        }
        continue;
      }

      let rawMembers: GraphTeamsChatMember[] = [];
      try {
        // R4-M10: Fetch ALL membership pages (following @odata.nextLink) during sync too.
        rawMembers = await this.fetchAllTeamsChatMembers(accessToken, chatId);
      } catch (memberErr) {
        // R2-M07: Propagate throttling (Retry-After) and reauth errors instead of swallowing and continuing Graph calls.
        if (
          memberErr instanceof InboxChannelError &&
          (memberErr.HealthStatus === 'Throttled' || memberErr.HealthStatus === 'Reauth Required')
        ) {
          throw memberErr;
        }
        // Non-fatal: continue syncing messages even if /members is unavailable on a specific chat.
      }

      const memberRoster = buildTeamsChatParticipants(
        rawMembers,
        primarySelfEmail,
        selfName,
        ctx.InternalDomains ?? [],
        {
          UserId: meProfile.UserId,
          Emails: [...selfEmails],
          DisplayNames: [...selfNames],
        },
      );

      // R3-H11 / R4-H08: Paginate `/me/chats/{chatId}/messages` via host-validated `@odata.nextLink`.
      // On truncation or invalid/cyclic nextLink, NEVER advance the global watermark via another chat's
      // timestamp (unprocessed messages are OLDER than the oldest retrieved page!); persist durable
      // per-chat continuation links and hold syncedAt strictly anchored until all pages drain.
      const TEAMS_MAX_MESSAGE_PAGES_PER_CHAT = 10; // bounds Graph pagination to 250 messages/chat/sweep
      const collectedChatMessages: GraphTeamsChatMessage[] = [];
      let nextMsgsUrl: string | null =
        pendingChatResumeUrl ??
        `${GRAPH_V1_BASE_URL}/me/chats/${encodeURIComponent(chatId)}/messages?$top=${TEAMS_CHAT_MESSAGES_PAGE_SIZE}`;
      const visitedMsgUrls = new Set<string>();
      let chatMsgTruncated = false;
      for (let msgPage = 0; msgPage < TEAMS_MAX_MESSAGE_PAGES_PER_CHAT && nextMsgsUrl; msgPage++) {
        if (ctx.AbortSignal?.aborted) {
          hasFailedWithoutTimestamp = true;
          nextPendingChatLinks[chatId] = nextMsgsUrl;
          chatMsgTruncated = true;
          break;
        }
        visitedMsgUrls.add(nextMsgsUrl);
        const msgsResp = await fetchTeamsGraphJson<{ value?: GraphTeamsChatMessage[]; '@odata.nextLink'?: unknown }>(
          nextMsgsUrl,
          accessToken,
          'Chat.Read',
        );
        const pageItems = Array.isArray(msgsResp.value) ? msgsResp.value : [];
        collectedChatMessages.push(...pageItems);

        let reachedBeforeCutoff = false;
        if (receivedAfter && pageItems.length > 0) {
          let oldestPageMs = Number.POSITIVE_INFINITY;
          for (const pm of pageItems) {
            const pMs = pm.createdDateTime ? Date.parse(pm.createdDateTime) : Number.NaN;
            if (Number.isFinite(pMs) && pMs < oldestPageMs) {
              oldestPageMs = pMs;
            }
          }
          if (Number.isFinite(oldestPageMs) && oldestPageMs < receivedAfter.getTime()) {
            reachedBeforeCutoff = true;
          }
        }
        const rawNext = typeof msgsResp['@odata.nextLink'] === 'string' ? msgsResp['@odata.nextLink'].trim() : '';
        if (reachedBeforeCutoff || !rawNext) {
          delete nextPendingChatLinks[chatId];
          nextMsgsUrl = null;
        } else if (!rawNext.startsWith(`${GRAPH_V1_BASE_URL}/`) || visitedMsgUrls.has(rawNext)) {
          LogError('Inbox Teams message pagination rejected invalid or cyclic @odata.nextLink; holding global watermark.');
          delete nextPendingChatLinks[chatId];
          invalidPaginationLinkSeen = true;
          hasFailedWithoutTimestamp = true;
          chatMsgTruncated = true;
          nextMsgsUrl = null;
        } else if (msgPage === TEAMS_MAX_MESSAGE_PAGES_PER_CHAT - 1) {
          nextPendingChatLinks[chatId] = rawNext;
          chatMsgTruncated = true;
          nextMsgsUrl = null;
        } else {
          nextMsgsUrl = rawNext;
        }
      }
      if (!chatMsgTruncated) {
        delete nextPendingChatLinks[chatId];
      }
      const rawMessages = collectedChatMessages
        .filter((m) => m.id && !m.deletedDateTime && (!m.messageType || m.messageType === 'message'))
        .sort((a, b) => {
          const ta = a.createdDateTime ? Date.parse(a.createdDateTime) : 0;
          const tb = b.createdDateTime ? Date.parse(b.createdDateTime) : 0;
          return ta - tb;
        });

      const chatTitle = formatTeamsChatTitle(chat, rawMessages, memberRoster.Participants, selfNameLower);
      const isGroupChat = chat.chatType !== 'oneOnOne' || memberRoster.Participants.length > 2;
      const chatHasExternalMember = memberRoster.Participants.some((p) => p.IsExternal);
      const externalParticipants: InboxRecipient[] = memberRoster.Participants
        .filter((p) => p.IsExternal)
        .map((p) => ({
          Name: p.Name,
          Address: p.Address || p.Name,
          Role: 'To',
          IsExternal: true,
        }));

      const effectiveSelfUserId = memberRoster.SelfUserId ?? meProfile.UserId;
      // M3 / R2-M4: Evaluate ALL raw messages using strict stable-identity verification so
      // equal-timestamp Inbound/Outbound ties always break conservatively in favor of Inbound.
      const rawCandidate = this.pickNewestTeamsMessageCandidate(
        rawMessages.map((rm) => {
          const ts = rm.createdDateTime ? Date.parse(rm.createdDateTime) : Number.NaN;
          if (!Number.isFinite(ts)) return null;
          const dir: MJInboxMessageEntity['Direction'] = this.isTeamsMessageFromSelf(
            rm,
            memberRoster,
            effectiveSelfUserId,
            true,
          )
            ? 'Outbound'
            : 'Inbound';
          return {
            Direction: dir,
            TimestampMs: ts,
            ID: rm.id?.trim() ? `teams-${chatId}-${rm.id.trim()}` : null,
          };
        }),
      );
      const previewCandidate = previewInfo
        ? {
            Direction: (previewInfo.IsVerifiedOutbound ? 'Outbound' : 'Inbound') as MJInboxMessageEntity['Direction'],
            TimestampMs: previewInfo.TimestampMs,
            ID: previewInfo.MessageId ? `teams-${chatId}-${previewInfo.MessageId}` : null,
          }
        : null;
      seenChatEvidenceById.set(chatId.toLowerCase(), {
        PreviewInfo: previewInfo,
        RawCandidate: rawCandidate,
      });
      const newestGraphCandidate = this.pickNewestTeamsMessageCandidate([rawCandidate, previewCandidate]);

      // H1 + H3: Load existing persisted raw watermark & durable unread override BEFORE ingesting
      // so explicit backward watermark moves or manual Mark-as-Unread are never reversed during ingestion.
      const priorBaseline = await this.loadExistingTeamsChatReadBaseline(ctx, chatId);
      const latestConfirmedOutboundFromGraph =
        newestGraphCandidate?.Direction === 'Outbound'
          ? { ID: newestGraphCandidate.ID, TimestampMs: newestGraphCandidate.TimestampMs }
          : null;
      const suppressOutbound = IsTeamsUnreadOverrideActive(
        priorBaseline.UnreadOverride,
        hasValidWatermark ? chatReadWatermarkMs : null,
        latestConfirmedOutboundFromGraph,
      );
      const effectiveChatWatermark = ResolveEffectiveTeamsChatReadWatermark({
        ViewpointLastMessageReadDateTime: chatReadWatermark,
        LatestMessageDirection: newestGraphCandidate?.Direction ?? null,
        LatestMessageTimestampMs: newestGraphCandidate?.TimestampMs ?? null,
        PreviousWatermarkMs: priorBaseline.MaxPrevRawWatermarkMs,
        SuppressOutboundPromotion: suppressOutbound,
      });

      for (const m of rawMessages) {
        if (ctx.AbortSignal?.aborted) {
          hasFailedWithoutTimestamp = true;
          break;
        }
        const msgId = m.id?.trim();
        if (!msgId) continue;
        const createdMs = m.createdDateTime ? Date.parse(m.createdDateTime) : Number.NaN;
        if (receivedAfter && Number.isFinite(createdMs) && createdMs < receivedAfter.getTime()) {
          continue;
        }
        const rawContent = m.body?.content ?? '';
        const isHtml = (m.body?.contentType ?? '').trim().toLowerCase() === 'html';
        const parsedAttachments = ParseTeamsGraphAttachments({
          Attachments: m.attachments,
          HostedContents: m.hostedContents,
          BodyHtml: isHtml ? rawContent : null,
        });
        const hasRawAttachments = Array.isArray(m.attachments) && m.attachments.length > 0;
        const cleanedHtml = isHtml
          ? replaceEmptyTeamsEmojiTags(StripTeamsHostedContentImages(StripTeamsAttachmentPlaceholders(rawContent)))
          : '';
        let plainText = isHtml ? StripHtmlToPlainText(cleanedHtml) : rawContent.trim();
        if (!plainText && isHtml && parsedAttachments.length === 0) {
          plainText = extractTeamsImageAltFallback(cleanedHtml);
        }
        if (!plainText && parsedAttachments.length === 0 && hasRawAttachments) {
          plainText = ExtractTeamsAttachmentFallbackText(m.attachments);
        }
        if (!plainText && !cleanedHtml.trim() && parsedAttachments.length === 0 && !hasRawAttachments) continue;

        const senderId = m.from?.user?.id?.trim() || '';
        const rawSenderDisplayName = m.from?.user?.displayName?.trim() || '';
        // R4-H2: Never match by display name when senderId is present, and rely only on
        // unambiguous ByNameLower entries when senderId is absent.
        const matchedMember = senderId
          ? memberRoster.ByUserId.get(senderId.toLowerCase())
          : rawSenderDisplayName
            ? memberRoster.ByNameLower.get(rawSenderDisplayName.toLowerCase())
            : undefined;

        const senderName =
          rawSenderDisplayName ||
          matchedMember?.Name ||
          m.from?.application?.displayName?.trim() ||
          'Teams Participant';
        const effectiveSelfUserId = memberRoster.SelfUserId ?? meProfile.UserId;
        const isFederatedSender =
          (m.from?.user?.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
        // R5-H3 / R2-H4: Never infer self from displayName alone (including via display-name roster lookup
        // when senderId is absent), and never let a matched member overwrite federatedUser evidence.
        const isSelf =
          !isFederatedSender &&
          senderId.length > 0 &&
          (matchedMember
            ? Boolean(matchedMember.IsSelf)
            : Boolean(
                effectiveSelfUserId !== null &&
                  senderId.toLowerCase() === effectiveSelfUserId.toLowerCase(),
              ));

        const senderAddress = isSelf
          ? primarySelfEmail || matchedMember?.Address || ''
          : matchedMember?.Address || '';

        const senderExternal =
          isFederatedSender ||
          (matchedMember
            ? matchedMember.IsExternal
            : ClassifyTeamsMemberIsExternal(
                {
                  Email: senderAddress,
                  UserIdentityType: m.from?.user?.userIdentityType ?? null,
                  IsSelf: isSelf,
                },
                {
                  SelfEmailDomain: selfEmailDomain,
                  InternalDomains: ctx.InternalDomains ?? [],
                },
              ));

        const eventDate = Number.isFinite(createdMs) ? new Date(createdMs) : new Date();

        let recipients: InboxRecipient[];
        if (isGroupChat) {
          recipients = memberRoster.Participants
            .filter((p) => {
              if (senderAddress && p.Address && p.Address.toLowerCase() === senderAddress.toLowerCase()) return false;
              if (senderId && p.ExternalUserID && p.ExternalUserID.toLowerCase() === senderId.toLowerCase()) return false;
              return Boolean(p.Address || p.Name);
            })
            .map((p): InboxRecipient => ({
              Name: p.Name,
              Address: p.Address || p.Name,
              Role: 'To',
              IsExternal: p.IsExternal,
            }));
        } else {
          const other = memberRoster.Participants.find((p) => !p.IsSelf);
          if (isSelf && other) {
            recipients = [{ Name: other.Name, Address: other.Address || other.Name, Role: 'To', IsExternal: other.IsExternal }];
          } else if (!isSelf && primarySelfEmail) {
            recipients = [{ Name: selfName || primarySelfEmail, Address: primarySelfEmail, Role: 'To', IsExternal: false }];
          } else {
            recipients = [];
          }
        }

        const reactions = ParseTeamsGraphReactions(m.reactions, memberRoster.ByUserId, {
          UserID: effectiveSelfUserId,
          Email: primarySelfEmail,
          DisplayName: selfName,
        });

        const messageDirection: MJInboxMessageEntity['Direction'] = isSelf ? 'Outbound' : 'Inbound';
        const messageIsRead = ResolveTeamsChatMessageIsRead({
          Direction: messageDirection,
          MessageCreatedDateTime: m.createdDateTime ?? null,
          ChatLastMessageReadDateTime: effectiveChatWatermark.WatermarkIso,
        });

        const chatMessageWebUrl = ValidateSafeHttpsUrl(m.webUrl) ?? ValidateSafeHttpsUrl(chat.webUrl);

        try {
          const res = await upsertSyncedMessage({ ...ctx, ChannelDriver: this }, {
            ProviderThreadID: `teams-${chatId}`,
            ProviderMessageID: `teams-${chatId}-${msgId}`,
            SourceChannelKind: 'Teams',
            Direction: messageDirection,
            SenderName: senderName,
            SenderAddress: senderAddress || null,
            Recipients: recipients,
            Subject: m.subject?.trim() || chatTitle,
            AuthoritativeSubject: Boolean(chat.topic && chat.topic.trim().length > 0),
            BodyPlainText: plainText,
            BodyHTML: isHtml && HasVisibleHtmlContent(cleanedHtml) ? cleanedHtml : null,
            Attachments: parsedAttachments.length > 0 ? parsedAttachments : undefined,
            SentAt: isSelf ? eventDate : null,
            ReceivedAt: eventDate,
            IsRead: messageIsRead,
            HasExplicitReadState: isSelf || effectiveChatWatermark.WatermarkMs !== null,
            TeamsReadWatermarkMs: effectiveChatWatermark.WatermarkMs,
            TeamsRawWatermarkMs: hasValidWatermark ? chatReadWatermarkMs : null,
            TeamsLatestConfirmedOutbound: latestConfirmedOutboundFromGraph,
            OutboundVerified: isSelf && newestGraphCandidate?.Direction === 'Outbound' && !suppressOutbound,
            AuthoritativeIsExternal: chatHasExternalMember || senderExternal,
            ThreadExternalParticipants: externalParticipants,
            ExtraMetadata: {
              teamsChatId: chatId,
              teamsMessageId: msgId,
              chatType: chat.chatType ?? null,
              ...(chatMessageWebUrl ? { webUrl: chatMessageWebUrl } : {}),
              ...(hasValidWatermark && chatReadWatermark ? { teamsReadWatermark: chatReadWatermark } : {}),
              ...(effectiveChatWatermark.PromotedFromOutbound && effectiveChatWatermark.WatermarkIso
                ? { teamsOutboundReadWatermark: effectiveChatWatermark.WatermarkIso }
                : {}),
              ...(senderId ? { teamsSenderUserId: senderId } : {}),
              ...(memberRoster.Participants.length > 0 ? { chatParticipants: memberRoster.Participants } : {}),
              reactions: reactions,
            },
          });
          if (res.CreatedThread) syncedThreads++;
          if (res.CreatedMessage) {
            syncedMessages++;
            if (res.MessageID) newMessageIds.push(res.MessageID);
          }
          if (Number.isFinite(createdMs)) {
            handledTimestampsMs.push(createdMs);
          }
        } catch (err) {
          if (!firstErrorMessage) {
            firstErrorMessage = err instanceof Error ? err.message : String(err);
          }
          if (Number.isFinite(createdMs)) {
            earliestFailedMs = earliestFailedMs === null ? createdMs : Math.min(earliestFailedMs, createdMs);
          } else {
            hasFailedWithoutTimestamp = true;
          }
        }
      }

      // Reconcile older messages in this chat once per sync using combined raw/preview/baseline evidence.
      if (hasValidWatermark || newestGraphCandidate?.Direction === 'Outbound') {
        reconciledChatIds.add(chatId.toLowerCase());
        await this.reconcileTeamsChatReadWatermark(
          ctx,
          chatId,
          chatReadWatermark,
          hasValidWatermark ? chatReadWatermarkMs : null,
          {
            LatestMessageDirection: rawCandidate?.Direction ?? null,
            LatestMessageTimestampMs: rawCandidate?.TimestampMs ?? null,
            LatestMessageId: rawCandidate?.ID ?? null,
            PreviewInfo: previewInfo,
            SelfUserId: effectiveSelfUserId,
            PriorRawWatermarkMs: priorBaseline.MaxPrevRawWatermarkMs,
          },
        );
      }
    }

    // Reconcile locally-unread Teams threads ranked outside fetched chat pages (skip when aborted).
    const staleReconcile = ctx.AbortSignal?.aborted
      ? { RateLimited: false, RetryAfterSeconds: undefined }
      : await this.reconcileStaleUnreadTeamsThreads(
          ctx,
          accessToken,
          seenChatIds,
          reconciledChatIds,
          seenChatEvidenceById,
          meProfile.UserId,
        );

    // R4-H08 / R5-H01: Hold the global syncedAt watermark strictly anchored whenever chat pagination OR any
    // chat's message pagination has remaining continuations or encountered an invalid/cyclic link.
    // When a multi-sweep continuation drains, clamp the committed watermark to the traversal start
    // boundary (minus a 60s clock-skew/visibility overlap) so messages arriving in already-visited chats
    // between sweeps are ALWAYS re-discovered on the next sweep!
    const TEAMS_CONTINUATION_OVERLAP_MS = 60_000;
    const hasPendingChatLinks = Object.keys(nextPendingChatLinks).length > 0;
    const hasDurableTeamsContinuation = Boolean(nextPendingChatsUrl || hasPendingChatLinks);
    const wasDrainingContinuation = Boolean(
      parsedTeamsExtra.PendingNextChatsUrl ||
      Object.keys(parsedTeamsExtra.PendingChatMessageLinks).length > 0 ||
      parsedTeamsExtra.PendingTraversalStartedAtMs !== null,
    );
    if (ctx.AbortSignal?.aborted || invalidPaginationLinkSeen) {
      hasFailedWithoutTimestamp = true;
    }
    if (parsedTeamsExtra.PendingHasFailedWithoutTimestamp) {
      hasFailedWithoutTimestamp = true;
    }
    if (parsedTeamsExtra.PendingEarliestFailedMs !== null) {
      earliestFailedMs =
        earliestFailedMs === null
          ? parsedTeamsExtra.PendingEarliestFailedMs
          : Math.min(earliestFailedMs, parsedTeamsExtra.PendingEarliestFailedMs);
    }
    if (parsedTeamsExtra.PendingHighWatermarkMs !== null) {
      handledTimestampsMs.push(parsedTeamsExtra.PendingHighWatermarkMs);
    }

    const storedTeams = parseStoredSyncCursor(ctx.Account.SyncCursorJSON);
    let nextCursorJson: string | null;
    if (hasDurableTeamsContinuation) {
      const traversalStartMs = parsedTeamsExtra.PendingTraversalStartedAtMs ?? sweepStartMs;
      const maxHandledNow = handledTimestampsMs.length > 0 ? Math.max(...handledTimestampsMs) : null;
      const heldObj: Record<string, unknown> = {};
      if (storedTeams.SyncedAtMs !== null) {
        heldObj['syncedAt'] = new Date(storedTeams.SyncedAtMs).toISOString();
      }
      if (storedTeams.RetryFromMs !== null) {
        heldObj['retryFrom'] = new Date(storedTeams.RetryFromMs).toISOString();
      }
      if (storedTeams.RetryFullSync) {
        heldObj['retryFullSync'] = true;
      }
      if (nextPendingChatsUrl) {
        heldObj['pendingNextChatsUrl'] = nextPendingChatsUrl;
      }
      if (hasPendingChatLinks) {
        heldObj['pendingChatMessageLinks'] = nextPendingChatLinks;
      }
      heldObj['pendingTraversalStartedAt'] = new Date(traversalStartMs).toISOString();
      if (maxHandledNow !== null) {
        heldObj['pendingHighWatermark'] = new Date(maxHandledNow).toISOString();
      }
      if (earliestFailedMs !== null) {
        heldObj['pendingEarliestFailed'] = new Date(earliestFailedMs).toISOString();
      }
      if (hasFailedWithoutTimestamp) {
        heldObj['pendingHasFailedWithoutTimestamp'] = true;
      }
      nextCursorJson = JSON.stringify(heldObj);
    } else if (chatsTruncated) {
      nextCursorJson = computeNextSyncCursorJson(
        ctx.Account.SyncCursorJSON,
        handledTimestampsMs,
        earliestFailedMs,
        true,
      );
    } else {
      // R5-H01 / R6-M01: Always clamp committed Teams syncedAt to traversalStart - 60s (both single-sweep
      // and multi-sweep continuations) so messages arriving in already-visited chats during the sweep
      // are re-discovered on the next sync! Legacy continuations without a recorded start time hold syncedAt.
      let effectiveHandledTimestamps = handledTimestampsMs;
      if (wasDrainingContinuation && parsedTeamsExtra.PendingTraversalStartedAtMs === null) {
        effectiveHandledTimestamps = [];
      } else {
        const traversalOriginMs = parsedTeamsExtra.PendingTraversalStartedAtMs ?? sweepStartMs;
        const safeBoundaryMs = Math.max(
          storedTeams.SyncedAtMs ?? 0,
          traversalOriginMs - TEAMS_CONTINUATION_OVERLAP_MS,
        );
        effectiveHandledTimestamps = handledTimestampsMs.map((ts) => Math.min(ts, safeBoundaryMs));
      }
      nextCursorJson = computeNextSyncCursorJson(
        ctx.Account.SyncCursorJSON,
        effectiveHandledTimestamps,
        earliestFailedMs,
        hasFailedWithoutTimestamp,
      );
    }
    const effectiveErrorMessage =
      firstErrorMessage ??
      (staleReconcile.RateLimited
        ? staleReconcile.RetryAfterSeconds
          ? `Microsoft Teams stale-unread reconciliation throttled (HTTP 429; Retry-After: ${staleReconcile.RetryAfterSeconds}s).`
          : 'Microsoft Teams stale-unread reconciliation throttled (HTTP 429).'
        : undefined);
    const effectiveErrorHealth: MJInboxAccountEntity['HealthStatus'] | undefined = staleReconcile.RateLimited
      ? 'Throttled'
      : effectiveErrorMessage
        ? 'Disconnected'
        : undefined;
    return {
      SyncedThreads: syncedThreads,
      SyncedMessages: syncedMessages,
      NextCursorJSON: nextCursorJson,
      NewMessageIDs: newMessageIds,
      ...(effectiveErrorMessage ? { ErrorMessage: effectiveErrorMessage, ErrorHealthStatus: effectiveErrorHealth } : {}),
      ...(staleReconcile.RetryAfterSeconds !== undefined ? { RetryAfterSeconds: staleReconcile.RetryAfterSeconds } : {}),
    };
  }

  public override async GetAttachmentContent(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    const attMeta = input.Attachment;
    const fallbackName = attMeta?.FileName || 'Teams Attachment';
    const fallbackType = InferAttachmentMimeType(fallbackName, attMeta?.ContentType);

    if (input.AttachmentID.startsWith('hosted:') || attMeta?.AttachmentKind === 'HostedImage') {
      return this.downloadTeamsHostedImage(ctx, input, fallbackName, fallbackType);
    }

    const safeExternalUrl = ValidateSafeHttpsUrl(attMeta?.ExternalUrl);
    if (!safeExternalUrl) {
      return {
        Success: false,
        ErrorMessage: 'Teams attachment does not have a valid HTTPS URL or downloadable content.',
      };
    }

    if (isMicrosoftCloudDriveHost(safeExternalUrl)) {
      const downloaded = await this.tryDownloadMicrosoftDriveReference(
        ctx,
        safeExternalUrl,
        fallbackName,
        fallbackType,
        attMeta?.SizeBytes ?? 0,
      );
      if (downloaded) {
        return downloaded;
      }
    }

    return {
      Success: true,
      Name: fallbackName,
      ContentType: fallbackType,
      SizeBytes: attMeta?.SizeBytes ?? 0,
      ExternalUrl: safeExternalUrl,
    };
  }

  public override async GetAttachmentThumbnail(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    const attMeta = input.Attachment;
    const fallbackName = attMeta?.FileName || 'Teams Attachment';
    const fallbackType = InferAttachmentMimeType(fallbackName, attMeta?.ContentType);

    if (input.AttachmentID.startsWith('hosted:') || attMeta?.AttachmentKind === 'HostedImage') {
      const hosted = await this.downloadTeamsHostedImage(ctx, input, fallbackName, fallbackType);
      if (!hosted.Success || !hosted.Base64Content) {
        return hosted;
      }
      const decodedBuf = Buffer.from(hosted.Base64Content, 'base64');
      if (decodedBuf.byteLength === 0 || decodedBuf.byteLength > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
        return { Success: false, ErrorMessage: 'Hosted image exceeds thumbnail size limit.' };
      }
      const sniffedMime = SniffSafeRasterImageMime(decodedBuf);
      if (!sniffedMime || !IsSafeAttachmentThumbnailMime(sniffedMime)) {
        return { Success: false, ErrorMessage: 'Hosted image is not a safe raster thumbnail.' };
      }
      return {
        ...hosted,
        ContentType: sniffedMime,
        SizeBytes: decodedBuf.byteLength,
      };
    }

    const safeExternalUrl = ValidateSafeHttpsUrl(attMeta?.ExternalUrl);
    if (!safeExternalUrl || !isMicrosoftCloudDriveHost(safeExternalUrl)) {
      return { Success: false, ErrorMessage: 'No Microsoft Drive thumbnail available for this attachment.' };
    }
    const { accessToken } = await resolveTeamsDelegatedToken(ctx);
    return fetchGraphDriveShareThumbnail(accessToken, safeExternalUrl, fallbackName);
  }

  private async downloadTeamsHostedImage(
    ctx: InboxChannelProviderContext,
    input: { ProviderMessageID: string; AttachmentID: string; MetadataJSON?: string | null },
    fallbackName: string,
    fallbackType: string,
  ): Promise<InboxAttachmentContentResult> {
    const hostedId = input.AttachmentID.startsWith('hosted:')
      ? input.AttachmentID.slice('hosted:'.length).trim()
      : input.AttachmentID.trim();
    const ids = this.extractTeamsChatAndMessageIds(input.ProviderMessageID, input.MetadataJSON);
    if (!hostedId || !ids) {
      return { Success: false, ErrorMessage: 'Teams hosted image is missing Graph chat/message identifiers.' };
    }
    const { accessToken } = await resolveTeamsDelegatedToken(ctx);
    const url = `${GRAPH_V1_BASE_URL}/me/chats/${encodeURIComponent(ids.ChatId)}/messages/${encodeURIComponent(ids.MessageId)}/hostedContents/${encodeURIComponent(hostedId)}/$value`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TEAMS_ATTACHMENT_DOWNLOAD_TIMEOUT_MS),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        Success: false,
        ErrorMessage: `Microsoft Teams hosted image download failed (HTTP ${res.status}): ${errBody.slice(0, 200).trim() || res.statusText}`,
      };
    }
    const buf = await readBoundedResponseBuffer(res, MAX_TEAMS_ATTACHMENT_DOWNLOAD_BYTES);
    if (!buf) {
      return { Success: false, ErrorMessage: 'Teams hosted image exceeds the maximum downloadable size.' };
    }
    const rawHeaderMime = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    const sniffedMime = SniffSafeRasterImageMime(buf);
    const responseMime =
      sniffedMime ??
      (rawHeaderMime && rawHeaderMime !== 'application/octet-stream' ? rawHeaderMime : fallbackType);
    return {
      Success: true,
      Name: fallbackName,
      ContentType: responseMime,
      Base64Content: buf.toString('base64'),
      SizeBytes: buf.byteLength,
    };
  }

  private async tryDownloadMicrosoftDriveReference(
    ctx: InboxChannelProviderContext,
    safeExternalUrl: string,
    fallbackName: string,
    fallbackType: string,
    fallbackSizeBytes = 0,
  ): Promise<InboxAttachmentContentResult | null> {
    try {
      const { accessToken } = await resolveTeamsDelegatedToken(ctx);
      return await FetchMicrosoftGraphDriveReferenceContent(
        accessToken,
        safeExternalUrl,
        fallbackName,
        fallbackType,
        fallbackSizeBytes,
      );
    } catch {
      // Non-fatal: fall back cleanly to safe ExternalUrl so users can open directly in SharePoint/OneDrive.
      return null;
    }
  }

  private extractTeamsChatAndMessageIds(
    providerMessageId: string,
    metadataJson?: string | null,
  ): { ChatId: string; MessageId: string } | null {
    if (metadataJson) {
      try {
        const meta = JSON.parse(metadataJson) as { teamsChatId?: unknown; teamsMessageId?: unknown };
        if (
          typeof meta.teamsChatId === 'string' &&
          meta.teamsChatId.trim() &&
          typeof meta.teamsMessageId === 'string' &&
          meta.teamsMessageId.trim()
        ) {
          return { ChatId: meta.teamsChatId.trim(), MessageId: meta.teamsMessageId.trim() };
        }
      } catch {
        // Fall through to ProviderMessageID parsing.
      }
    }
    const trimmed = providerMessageId.trim();
    if (!trimmed.startsWith('teams-')) return null;
    const withoutPrefix = trimmed.slice('teams-'.length);
    const lastDash = withoutPrefix.lastIndexOf('-');
    if (lastDash <= 0 || lastDash === withoutPrefix.length - 1) return null;
    return {
      ChatId: withoutPrefix.slice(0, lastDash),
      MessageId: withoutPrefix.slice(lastDash + 1),
    };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.MessageKind === 'Forward') {
      throw new InboxChannelError(
        'TeamsDelegatedChat does not support forwarding messages to another chat.',
        'Healthy',
        'Definite',
      );
    }
    if (input.Attachments && input.Attachments.length > 0) {
      throw new InboxChannelError(
        'TeamsDelegatedChat does not support outbound file attachments.',
        'Healthy',
        'Definite',
      );
    }
    const { accessToken, userEmail } = await resolveTeamsDelegatedToken(ctx);
    const rawThreadId = input.ThreadProviderID?.trim() ?? '';
    const chatId = rawThreadId.startsWith('teams-') ? rawThreadId.slice('teams-'.length) : rawThreadId;
    if (!chatId) {
      throw new InboxChannelError(
        'TeamsDelegatedChat requires an existing Teams chat ThreadProviderID to send a reply.',
        'Healthy',
        'Definite',
      );
    }
    // R4-H6: Re-verify live chat membership immediately before POST using the same already-resolved
    // accessToken to minimize the residual TOCTOU window between service claim and Graph POST.
    if (input.ExpectedAudienceHash) {
      let liveMembers: GraphTeamsChatMember[];
      try {
        liveMembers = await this.fetchAllTeamsChatMembers(accessToken, chatId);
      } catch (err) {
        throw new InboxChannelError(
          `Dispatch blocked: unable to verify live Teams chat membership before send: ${err instanceof Error ? err.message : String(err)}`,
          'Healthy',
          'Definite',
        );
      }
      const selfName = ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser);
      const accountEmail = (userEmail || ctx.Account.AddressOrHandle || ctx.Principal.ContextUser.Email || '').trim();
      const built = buildTeamsChatParticipants(liveMembers, accountEmail, selfName, ctx.InternalDomains ?? []);
      const liveRecipients = this.buildRecipientsFromChatParticipants(built.Participants, accountEmail);
      const resolved = this.ResolveReplyAudience(liveRecipients, ctx.HmacSecret, ctx.InternalDomains ?? []);
      if (
        resolved.Recipients.length === 0 ||
        !VerifyAudienceHash(resolved.Recipients, input.ExpectedAudienceHash, ctx.HmacSecret)
      ) {
        throw new InboxAudienceMismatchError(
          'Dispatch blocked: AudienceHash missing or does not match current recipients.',
          resolved.AudienceHash,
        );
      }
    }
    const url = `${GRAPH_V1_BASE_URL}/me/chats/${encodeURIComponent(chatId)}/messages`;
    const renderedHtml = input.BodyHTML?.trim()
      ? SanitizeInboxChannelHtml(NormalizeOutboundInboxHtml(input.BodyHTML))
      : RenderInboxMarkdownToSafeHtml(input.BodyPlainText ?? '');
    const bodyPayload = {
      body: {
        contentType: 'html',
        content: renderedHtml || EscapeInboxHtml(input.BodyPlainText ?? ''),
      },
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw classifyTeamsGraphError(res.status, errText, 'ChatMessage.Send');
    }
    const created = (await res.json()) as { id?: string };
    return {
      ProviderMessageID: created.id ? `teams-${chatId}-${created.id}` : `teams-${chatId}-${randomUUID()}`,
      ProviderThreadID: `teams-${chatId}`,
      SentAt: new Date().toISOString(),
    };
  }

  private isTeamsMessageFromSelf(
    message: GraphTeamsChatMessage,
    memberRoster: ReturnType<typeof buildTeamsChatParticipants>,
    effectiveSelfUserId: string | null,
    requireStableIdentity = false,
  ): boolean {
    const isFederatedSender =
      (message.from?.user?.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
    if (isFederatedSender) {
      return false;
    }
    const senderId = message.from?.user?.id?.trim() || '';
    if (requireStableIdentity && !senderId) {
      return false;
    }
    const rawSenderDisplayName = message.from?.user?.displayName?.trim() || '';
    const matchedMember = senderId
      ? memberRoster.ByUserId.get(senderId.toLowerCase())
      : rawSenderDisplayName
        ? memberRoster.ByNameLower.get(rawSenderDisplayName.toLowerCase())
        : undefined;
    if (matchedMember) {
      return Boolean(matchedMember.IsSelf);
    }
    return Boolean(
      effectiveSelfUserId !== null &&
        senderId.length > 0 &&
        senderId.toLowerCase() === effectiveSelfUserId.toLowerCase(),
    );
  }

  private extractTeamsChatPreviewInfo(
    chat: GraphTeamsChat,
    selfUserId: string | null,
  ): { TimestampMs: number; IsVerifiedOutbound: boolean; SenderUserId: string | null; MessageId: string | null } | null {
    const preview = chat.lastMessagePreview;
    if (!preview?.createdDateTime) {
      return null;
    }
    const tsMs = Date.parse(preview.createdDateTime);
    if (!Number.isFinite(tsMs)) {
      return null;
    }
    const isFederated =
      (preview.from?.user?.userIdentityType ?? '').trim().toLowerCase() === 'federateduser';
    const senderUserId = preview.from?.user?.id?.trim() || null;
    const isVerifiedOutbound =
      !isFederated &&
      Boolean(selfUserId && senderUserId && senderUserId.toLowerCase() === selfUserId.toLowerCase());
    return {
      TimestampMs: tsMs,
      IsVerifiedOutbound: isVerifiedOutbound,
      SenderUserId: isFederated ? null : senderUserId,
      MessageId: preview.id?.trim() || null,
    };
  }

  private pickNewestTeamsMessageCandidate(
    candidates: ReadonlyArray<{
      Direction: MJInboxMessageEntity['Direction'];
      TimestampMs: number;
      ID: string | null;
    } | null>,
  ): { Direction: MJInboxMessageEntity['Direction']; TimestampMs: number; ID: string | null } | null {
    let best: { Direction: MJInboxMessageEntity['Direction']; TimestampMs: number; ID: string | null } | null = null;
    for (const c of candidates) {
      if (!c || !Number.isFinite(c.TimestampMs)) continue;
      if (!best || c.TimestampMs > best.TimestampMs) {
        best = c;
      } else if (c.TimestampMs === best.TimestampMs && c.Direction === 'Inbound') {
        // Conservative tie-breaking: never promote outbound over a simultaneous inbound message.
        best = c;
      }
    }
    return best;
  }

  private async loadExistingTeamsChatReadBaseline(
    ctx: InboxChannelProviderContext,
    chatId: string,
  ): Promise<{ MaxPrevRawWatermarkMs: number | null; UnreadOverride: TeamsUnreadOverrideMetadata | null }> {
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
      const lookupUser = isOrgShared
        ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
        : ctx.Principal.ContextUser;
      const thrRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ID'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(`teams-${chatId}`)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        lookupUser,
      );
      const threadId = thrRes.Success ? thrRes.Results[0]?.ID : undefined;
      if (!threadId) {
        return { MaxPrevRawWatermarkMs: null, UnreadOverride: null };
      }
      const msgsRes = await rv.RunView<{ MetadataJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['MetadataJSON'],
          ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        lookupUser,
      );
      if (!msgsRes.Success) {
        return { MaxPrevRawWatermarkMs: null, UnreadOverride: null };
      }
      let maxPrevRawWatermarkMs: number | null = null;
      let latestOverride: TeamsUnreadOverrideMetadata | null = null;
      for (const row of msgsRes.Results) {
        const rawMs = extractTeamsReadWatermarkMsFromMetadata(row.MetadataJSON);
        if (rawMs !== null && (maxPrevRawWatermarkMs === null || rawMs > maxPrevRawWatermarkMs)) {
          maxPrevRawWatermarkMs = rawMs;
        }
        const ov = ExtractTeamsUnreadOverrideFromMetadata(row.MetadataJSON);
        if (ov && (!latestOverride || ov.MarkedAtIso >= latestOverride.MarkedAtIso)) {
          latestOverride = ov;
        }
      }
      return { MaxPrevRawWatermarkMs: maxPrevRawWatermarkMs, UnreadOverride: latestOverride };
    } catch {
      return { MaxPrevRawWatermarkMs: null, UnreadOverride: null };
    }
  }

  private extractPersistedSelfUserId(messages: ReadonlyArray<MJInboxMessageEntity>): string | null {
    for (const msg of messages) {
      if (!msg.MetadataJSON) continue;
      try {
        const parsed = JSON.parse(msg.MetadataJSON) as { chatParticipants?: InboxThreadParticipantRecord[] };
        const selfEntry = parsed.chatParticipants?.find((p) => p.IsSelf && p.ExternalUserID?.trim());
        if (selfEntry?.ExternalUserID?.trim()) {
          return selfEntry.ExternalUserID.trim();
        }
      } catch {
        // ignore malformed metadata JSON
      }
    }
    return null;
  }

  private resolveLatestDirectionAndTimestamp(
    messages: ReadonlyArray<MJInboxMessageEntity>,
    chatId: string,
    options?: {
      LatestMessageDirection?: MJInboxMessageEntity['Direction'] | null;
      LatestMessageTimestampMs?: number | null;
      LatestMessageId?: string | null;
      PreviewInfo?: { TimestampMs: number; IsVerifiedOutbound: boolean; SenderUserId: string | null; MessageId: string | null } | null;
      SelfUserId?: string | null;
    },
  ): {
    Direction: MJInboxMessageEntity['Direction'] | null;
    TimestampMs: number | null;
    MessageId: string | null;
    LatestConfirmedOutbound: { ID: string | null; TimestampMs: number } | null;
  } {
    let persistedCandidate: { Direction: MJInboxMessageEntity['Direction']; TimestampMs: number; ID: string | null } | null = null;
    let latestConfirmedOutbound: { ID: string | null; TimestampMs: number } | null = null;

    for (const msg of messages) {
      if (msg.IsDraft || msg.OutboxState === 'Cancelled' || msg.OutboxState === 'Failed') continue;
      // H2: Exclude unsent outbox messages (Queued Undo, Pending Approval, Sending) from outbound read inference.
      if (msg.Direction === 'Outbound' && !IsConfirmedTeamsOutboundMessage(msg)) continue;
      const msgTime = msg.Direction === 'Outbound' ? (msg.SentAt ?? msg.ReceivedAt) : (msg.ReceivedAt ?? msg.SentAt);
      const msgMs = msgTime ? new Date(msgTime).getTime() : Number.NaN;
      if (!Number.isFinite(msgMs)) continue;
      const msgIdent = msg.ProviderMessageID?.trim() || msg.ID || null;
      if (msg.Direction === 'Outbound') {
        if (!latestConfirmedOutbound || msgMs > latestConfirmedOutbound.TimestampMs) {
          latestConfirmedOutbound = { ID: msgIdent, TimestampMs: msgMs };
        }
      }
      persistedCandidate = this.pickNewestTeamsMessageCandidate([
        persistedCandidate,
        { Direction: msg.Direction, TimestampMs: msgMs, ID: msgIdent },
      ]);
    }

    const rawCandidate =
      options?.LatestMessageDirection &&
      typeof options.LatestMessageTimestampMs === 'number' &&
      Number.isFinite(options.LatestMessageTimestampMs)
        ? {
            Direction: options.LatestMessageDirection,
            TimestampMs: options.LatestMessageTimestampMs,
            ID: options.LatestMessageId ?? null,
          }
        : null;
    if (rawCandidate?.Direction === 'Outbound') {
      if (!latestConfirmedOutbound || rawCandidate.TimestampMs > latestConfirmedOutbound.TimestampMs) {
        latestConfirmedOutbound = { ID: rawCandidate.ID, TimestampMs: rawCandidate.TimestampMs };
      }
    }

    let previewCandidate: { Direction: MJInboxMessageEntity['Direction']; TimestampMs: number; ID: string | null } | null = null;
    if (options?.PreviewInfo) {
      const persistedSelfId = options.SelfUserId ?? this.extractPersistedSelfUserId(messages);
      const previewOutbound =
        options.PreviewInfo.IsVerifiedOutbound ||
        Boolean(
          persistedSelfId &&
            options.PreviewInfo.SenderUserId &&
            options.PreviewInfo.SenderUserId.toLowerCase() === persistedSelfId.toLowerCase(),
        );
      const previewId = options.PreviewInfo.MessageId
        ? `teams-${chatId}-${options.PreviewInfo.MessageId}`
        : null;
      previewCandidate = {
        Direction: previewOutbound ? 'Outbound' : 'Inbound',
        TimestampMs: options.PreviewInfo.TimestampMs,
        ID: previewId,
      };
      if (previewOutbound) {
        if (!latestConfirmedOutbound || options.PreviewInfo.TimestampMs > latestConfirmedOutbound.TimestampMs) {
          latestConfirmedOutbound = { ID: previewId, TimestampMs: options.PreviewInfo.TimestampMs };
        }
      }
    }

    // M3: Independently evaluate persisted, raw, and preview candidates; newest wins (Inbound wins ties).
    const winner = this.pickNewestTeamsMessageCandidate([
      persistedCandidate,
      rawCandidate,
      previewCandidate,
    ]);
    return {
      Direction: winner?.Direction ?? null,
      TimestampMs: winner?.TimestampMs ?? null,
      MessageId: winner?.ID ?? null,
      LatestConfirmedOutbound: latestConfirmedOutbound,
    };
  }

  /**
   * Bounded reconciliation pass for locally-unread Teams threads ranked past `TEAMS_CHATS_PAGE_SIZE`
   * using a rotating account-scoped keyset cursor so #51+ chats are never permanently starved.
   * Fails soft on 404/403/410/429/5xx without aborting sync.
   */
  private async reconcileStaleUnreadTeamsThreads(
    ctx: InboxChannelProviderContext,
    accessToken: string,
    seenChatIds: ReadonlySet<string>,
    reconciledChatIds: ReadonlySet<string>,
    seenChatEvidenceById: ReadonlyMap<
      string,
      {
        PreviewInfo: {
          TimestampMs: number;
          IsVerifiedOutbound: boolean;
          SenderUserId: string | null;
          MessageId: string | null;
        } | null;
        RawCandidate: {
          Direction: MJInboxMessageEntity['Direction'];
          TimestampMs: number;
          ID: string | null;
        } | null;
      }
    >,
    selfUserId: string | null,
  ): Promise<{ RateLimited: boolean; RetryAfterSeconds?: number }> {
    let rateLimited = false;
    let maxRetryAfterSeconds: number | undefined;
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
      const lookupUser = isOrgShared
        ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
        : ctx.Principal.ContextUser;

      const unreadRes = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND (UnreadCount > 0 OR IsRead = 0)`,
          OrderBy: 'LastMessageAt DESC, ID DESC',
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        lookupUser,
      );
      if (!unreadRes.Success || unreadRes.Results.length === 0) {
        getTeamsStaleUnreadCursorMap().Delete(ctx.Account.ID);
        return { RateLimited: false };
      }

      // Exclude already-reconciled chats, in-flight pushes, and non-Teams threads BEFORE consuming budget.
      const allRemoteCandidates: Array<{ Thread: MJInboxThreadEntity; ChatId: string; SortMs: number }> = [];
      const localOnlyCandidates: Array<{ Thread: MJInboxThreadEntity; ChatId: string }> = [];
      for (const thread of unreadRes.Results) {
        if (HasPendingLocalReadStatePush(thread.ID)) continue;
        const rawProviderThreadId = (thread.ProviderThreadID ?? '').trim();
        if (!rawProviderThreadId.startsWith('teams-')) continue;
        const chatId = rawProviderThreadId.slice('teams-'.length).trim();
        if (!chatId) continue;
        const chatKey = chatId.toLowerCase();
        // H1: Never run a second null-watermark pass over a chat already reconciled in this sync.
        if (reconciledChatIds.has(chatKey)) continue;
        if (seenChatIds.has(chatKey)) {
          localOnlyCandidates.push({ Thread: thread, ChatId: chatId });
        } else {
          const sortMs = thread.LastMessageAt ? new Date(thread.LastMessageAt).getTime() : 0;
          allRemoteCandidates.push({ Thread: thread, ChatId: chatId, SortMs: Number.isFinite(sortMs) ? sortMs : 0 });
        }
      }

      for (const entry of localOnlyCandidates) {
        // R2-H3: Preserve raw & preview evidence from the top-25 pass so a newer inbound preview
        // is never discarded during local-only reconciliation.
        const evidence = seenChatEvidenceById.get(entry.ChatId.toLowerCase());
        await this.reconcileTeamsChatReadWatermark(ctx, entry.ChatId, null, null, {
          PreloadedThread: entry.Thread,
          LatestMessageDirection: evidence?.RawCandidate?.Direction ?? null,
          LatestMessageTimestampMs: evidence?.RawCandidate?.TimestampMs ?? null,
          LatestMessageId: evidence?.RawCandidate?.ID ?? null,
          PreviewInfo: evidence?.PreviewInfo ?? null,
          SelfUserId: selfUserId,
        });
      }

      if (allRemoteCandidates.length === 0) {
        getTeamsStaleUnreadCursorMap().Delete(ctx.Account.ID);
        return { RateLimited: false };
      }

      // M1: Deterministic ordering + rotating account-scoped cursor prevents permanent #51+ starvation.
      allRemoteCandidates.sort((a, b) => {
        if (b.SortMs !== a.SortMs) return b.SortMs - a.SortMs;
        return b.Thread.ID.toLowerCase().localeCompare(a.Thread.ID.toLowerCase());
      });

      const cursorMap = getTeamsStaleUnreadCursorMap();
      const prevCursor = cursorMap.Get(ctx.Account.ID);
      let startIdx = 0;
      if (prevCursor) {
        const prevMs = Date.parse(prevCursor.LastMessageAtIso);
        const prevIdLower = prevCursor.ThreadID.toLowerCase();
        const foundIdx = allRemoteCandidates.findIndex(
          (c) =>
            c.SortMs < prevMs ||
            (c.SortMs === prevMs && c.Thread.ID.toLowerCase().localeCompare(prevIdLower) < 0),
        );
        startIdx = foundIdx >= 0 ? foundIdx : 0;
      }

      const batch: Array<{ Thread: MJInboxThreadEntity; ChatId: string; SortMs: number }> = [];
      for (let i = 0; i < Math.min(TEAMS_STALE_UNREAD_RECONCILE_LIMIT, allRemoteCandidates.length); i++) {
        batch.push(allRemoteCandidates[(startIdx + i) % allRemoteCandidates.length]!);
      }

      let cursorIndex = 0;
      let stopRemoteFetches = false;
      let lastProcessed: { Thread: MJInboxThreadEntity; ChatId: string; SortMs: number } | null = null;
      const workerCount = Math.min(TEAMS_STALE_UNREAD_RECONCILE_CONCURRENCY, batch.length);
      const workers: Array<Promise<void>> = [];

      for (let w = 0; w < workerCount; w++) {
        workers.push(
          (async () => {
            while (!stopRemoteFetches) {
              const idx = cursorIndex++;
              const item = batch[idx];
              if (!item) return;

              const fetched = await this.fetchSingleTeamsChatFailSoft(accessToken, item.ChatId);
              if (fetched.Kind === 'rate_limited') {
                rateLimited = true;
                if (fetched.RetryAfterSeconds !== undefined) {
                  maxRetryAfterSeconds =
                    maxRetryAfterSeconds === undefined
                      ? fetched.RetryAfterSeconds
                      : Math.max(maxRetryAfterSeconds, fetched.RetryAfterSeconds);
                }
                stopRemoteFetches = true;
                return;
              }
              lastProcessed = item;
              if (fetched.Kind !== 'ok') {
                continue;
              }
              const chat = fetched.Chat;
              const watermarkIso = chat.viewpoint?.lastMessageReadDateTime?.trim() || null;
              const watermarkMs = watermarkIso ? Date.parse(watermarkIso) : Number.NaN;
              const previewInfo = this.extractTeamsChatPreviewInfo(chat, selfUserId);
              await this.reconcileTeamsChatReadWatermark(
                ctx,
                item.ChatId,
                watermarkIso,
                Number.isFinite(watermarkMs) ? watermarkMs : null,
                {
                  PreloadedThread: item.Thread,
                  PreviewInfo: previewInfo,
                  SelfUserId: selfUserId,
                },
              );
            }
          })(),
        );
      }
      await Promise.all(workers);

      if (allRemoteCandidates.length <= TEAMS_STALE_UNREAD_RECONCILE_LIMIT && !stopRemoteFetches) {
        cursorMap.Delete(ctx.Account.ID);
      } else {
        const anchor = lastProcessed ?? batch[batch.length - 1] ?? null;
        if (anchor) {
          cursorMap.Set(ctx.Account.ID, {
            LastMessageAtIso: new Date(anchor.SortMs).toISOString(),
            ThreadID: anchor.Thread.ID,
          });
        }
      }
    } catch (err) {
      if (err instanceof InboxAccountSyncLeaseLostError) {
        throw err;
      }
      LogError(
        `Teams stale-unread reconciliation warning for account '${ctx.Account.ID}' (non-fatal): ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
      );
    }
    return { RateLimited: rateLimited, RetryAfterSeconds: maxRetryAfterSeconds };
  }

  private async fetchSingleTeamsChatFailSoft(
    accessToken: string,
    chatId: string,
  ): Promise<{ Kind: 'ok'; Chat: GraphTeamsChat } | { Kind: 'skip' } | { Kind: 'rate_limited'; RetryAfterSeconds?: number }> {
    try {
      const url = `${GRAPH_V1_BASE_URL}/me/chats/${encodeURIComponent(chatId)}?$expand=lastMessagePreview`;
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
      const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
      if (res.status === 429 || (res.status === 503 && retryAfterSeconds !== undefined)) {
        LogError(
          `Teams stale-unread reconciliation hit Graph HTTP ${res.status} throttling on chat '${chatId}'${retryAfterSeconds ? ` (Retry-After: ${retryAfterSeconds}s)` : ''}; stopping pass cleanly.`,
        );
        return { Kind: 'rate_limited', RetryAfterSeconds: retryAfterSeconds };
      }
      if (res.status === 404 || res.status === 403 || res.status === 410) {
        return { Kind: 'skip' };
      }
      if (!res.ok) {
        LogError(`Teams stale-unread reconciliation skipped chat '${chatId}' (HTTP ${res.status}).`);
        return { Kind: 'skip' };
      }
      const chat = (await res.json()) as GraphTeamsChat;
      return { Kind: 'ok', Chat: chat };
    } catch (err) {
      LogError(
        `Teams stale-unread reconciliation failed soft on chat '${chatId}': ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
      );
      return { Kind: 'skip' };
    }
  }

  /**
   * Reconcile existing ingested messages in a Teams chat against the chat's
   * `viewpoint.lastMessageReadDateTime` watermark (and verified outbound latest-message evidence)
   * without re-triaging, reopening archived threads, overwriting concurrent metadata, or undoing manual/backward unread.
   */
  private async reconcileTeamsChatReadWatermark(
    ctx: InboxChannelProviderContext,
    chatId: string,
    watermarkIso: string | null,
    _watermarkMs: number | null,
    options?: {
      PreloadedThread?: MJInboxThreadEntity;
      LatestMessageDirection?: MJInboxMessageEntity['Direction'] | null;
      LatestMessageTimestampMs?: number | null;
      LatestMessageId?: string | null;
      PreviewInfo?: { TimestampMs: number; IsVerifiedOutbound: boolean; SenderUserId: string | null; MessageId: string | null } | null;
      SelfUserId?: string | null;
      PriorRawWatermarkMs?: number | null;
    },
  ): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
      const lookupUser = isOrgShared
        ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
        : ctx.Principal.ContextUser;
      let thread = options?.PreloadedThread;
      if (!thread) {
        const threadProviderId = `teams-${chatId}`;
        const thrRes = await rv.RunView<MJInboxThreadEntity>(
          {
            EntityName: 'MJ: Inbox Threads',
            ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(threadProviderId)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
          },
          lookupUser,
        );
        thread = thrRes.Success ? thrRes.Results[0] : undefined;
      }
      if (!thread || HasPendingLocalReadStatePush(thread.ID)) {
        return;
      }

      const msgsRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `ThreadID = '${EscapeSQLString(thread.ID)}'`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        lookupUser,
      );
      if (!msgsRes.Success || msgsRes.Results.length === 0) {
        return;
      }

      let maxPrevRawWatermarkMs: number | null = options?.PriorRawWatermarkMs ?? null;
      let latestUnreadOverride: TeamsUnreadOverrideMetadata | null = null;
      for (const msg of msgsRes.Results) {
        const prevMs = extractTeamsReadWatermarkMsFromMetadata(msg.MetadataJSON);
        if (prevMs !== null && (maxPrevRawWatermarkMs === null || prevMs > maxPrevRawWatermarkMs)) {
          maxPrevRawWatermarkMs = prevMs;
        }
        const ov = ExtractTeamsUnreadOverrideFromMetadata(msg.MetadataJSON);
        if (ov && (!latestUnreadOverride || ov.MarkedAtIso >= latestUnreadOverride.MarkedAtIso)) {
          latestUnreadOverride = ov;
        }
      }

      const rawWatermarkMs = watermarkIso ? Date.parse(watermarkIso) : Number.NaN;
      const hasRawViewpoint = Boolean(watermarkIso && Number.isFinite(rawWatermarkMs));
      const latest = this.resolveLatestDirectionAndTimestamp(msgsRes.Results, chatId, options);
      const overrideActive = IsTeamsUnreadOverrideActive(
        latestUnreadOverride,
        hasRawViewpoint ? rawWatermarkMs : null,
        latest.LatestConfirmedOutbound,
      );

      const effective = ResolveEffectiveTeamsChatReadWatermark({
        ViewpointLastMessageReadDateTime: watermarkIso,
        LatestMessageDirection: latest.Direction,
        LatestMessageTimestampMs: latest.TimestampMs,
        PreviousWatermarkMs: maxPrevRawWatermarkMs,
        SuppressOutboundPromotion: overrideActive,
      });
      if (effective.WatermarkMs === null || !effective.WatermarkIso) {
        return;
      }
      const effectiveWatermarkMs = effective.WatermarkMs;
      const effectiveWatermarkIso = effective.WatermarkIso;
      const watermarkMovedBackward = effective.MovedBackward;
      const promotedFromOutbound = effective.PromotedFromOutbound;
      const clearOverride = Boolean(latestUnreadOverride && !overrideActive && !watermarkMovedBackward);
      const backwardOverrideRecord: TeamsUnreadOverrideMetadata | null = watermarkMovedBackward
        ? {
            ObservedWatermarkMs: hasRawViewpoint ? rawWatermarkMs : null,
            ObservedOutboundId: latest.LatestConfirmedOutbound?.ID ?? null,
            ObservedOutboundMs: latest.LatestConfirmedOutbound?.TimestampMs ?? null,
            Reason: 'backward',
            MarkedAtIso: new Date().toISOString(),
          }
        : null;

      let anyMessageReadStateChanged = false;
      let anyOverrideBlockedSave = false;
      let hasAnyInboundMessage = false;
      let allInboundRead = true;
      const overrideGuard = {
        RawWatermarkMs: hasRawViewpoint ? rawWatermarkMs : null,
        LatestConfirmedOutbound: latest.LatestConfirmedOutbound,
      };

      for (const msg of msgsRes.Results) {
        if (msg.IsDraft || msg.OutboxState === 'Cancelled' || msg.OutboxState === 'Failed') continue;
        if (msg.Direction === 'Outbound') {
          // R2-M1 + R2-M2: Keep outbound messages aligned when a backward watermark moves lower or
          // when clearing stale overrides/synthetic watermarks so old timestamps never re-trigger backward moves.
          const outboundPatch: Record<string, unknown> = {};
          if (watermarkMovedBackward && hasRawViewpoint && watermarkIso) {
            const prevOutRaw = extractTeamsReadWatermarkMsFromMetadata(msg.MetadataJSON);
            if (prevOutRaw !== rawWatermarkMs) {
              outboundPatch['teamsReadWatermark'] = watermarkIso;
            }
            if (extractTeamsEffectiveWatermarkMsFromMetadata(msg.MetadataJSON) !== prevOutRaw) {
              outboundPatch['teamsOutboundReadWatermark'] = null;
            }
          }
          if (clearOverride && ExtractTeamsUnreadOverrideFromMetadata(msg.MetadataJSON)) {
            outboundPatch['teamsUnreadOverride'] = null;
          }
          if (Object.keys(outboundPatch).length > 0) {
            await this.saveTeamsMessageReadMetadataLocked(ctx, rv, lookupUser, thread.ID, msg.ID, {
              MetadataPatch: outboundPatch,
            });
          }
          continue;
        }
        hasAnyInboundMessage = true;
        const msgTime = msg.ReceivedAt ?? msg.SentAt;
        const msgMs = msgTime ? new Date(msgTime).getTime() : Number.NaN;
        if (!Number.isFinite(msgMs)) {
          if (!msg.IsRead) allInboundRead = false;
          continue;
        }

        const isReadByWatermark = msgMs <= effectiveWatermarkMs;
        const prevMsgRawWatermarkMs = extractTeamsReadWatermarkMsFromMetadata(msg.MetadataJSON);
        const prevMsgEffWatermarkMs = extractTeamsEffectiveWatermarkMsFromMetadata(msg.MetadataJSON);
        // R2-M2: When Graph supplies an authoritative raw viewpoint (not synthetic outbound promotion),
        // compare advancement against the raw watermark so a cleared/stale synthetic outbound watermark
        // never blocks legitimate recovery when Graph advances back to that timestamp.
        const comparisonPrevMs =
          hasRawViewpoint && !promotedFromOutbound ? prevMsgRawWatermarkMs : prevMsgEffWatermarkMs;
        const watermarkMovedForward =
          comparisonPrevMs === null || effectiveWatermarkMs > comparisonPrevMs;
        const shouldMarkRead = !overrideActive && !msg.IsRead && isReadByWatermark && watermarkMovedForward;
        const shouldMarkUnread = msg.IsRead && !isReadByWatermark && watermarkMovedBackward;
        const rawChanged = hasRawViewpoint && prevMsgRawWatermarkMs !== rawWatermarkMs;
        const outboundWatermarkChanged =
          promotedFromOutbound && prevMsgEffWatermarkMs !== effectiveWatermarkMs;
        const shouldClearSyntheticOutbound =
          watermarkMovedBackward && prevMsgEffWatermarkMs !== prevMsgRawWatermarkMs;
        const needsBackwardOverrideStamp = Boolean(backwardOverrideRecord && !isReadByWatermark);
        const needsOverrideClear = Boolean(clearOverride && ExtractTeamsUnreadOverrideFromMetadata(msg.MetadataJSON));

        const projectedIsRead = shouldMarkRead ? true : shouldMarkUnread ? false : Boolean(msg.IsRead);
        if (!projectedIsRead) {
          allInboundRead = false;
        }

        if (
          !shouldMarkRead &&
          !shouldMarkUnread &&
          !rawChanged &&
          !outboundWatermarkChanged &&
          !shouldClearSyntheticOutbound &&
          !needsBackwardOverrideStamp &&
          !needsOverrideClear
        ) {
          continue;
        }

        const metaPatch: Record<string, unknown> = {};
        if (rawChanged && watermarkIso) {
          metaPatch['teamsReadWatermark'] = watermarkIso;
        }
        if (shouldClearSyntheticOutbound) {
          metaPatch['teamsOutboundReadWatermark'] = null;
        } else if (outboundWatermarkChanged) {
          metaPatch['teamsOutboundReadWatermark'] = effectiveWatermarkIso;
        }
        if (needsBackwardOverrideStamp && backwardOverrideRecord) {
          metaPatch['teamsUnreadOverride'] = backwardOverrideRecord;
        } else if (needsOverrideClear || shouldMarkRead) {
          if (ExtractTeamsUnreadOverrideFromMetadata(msg.MetadataJSON)) {
            metaPatch['teamsUnreadOverride'] = null;
          }
        }

        // H4 / R2-H2: Reload fresh entity + lock MetadataJSON AND re-verify active override inside the lock!
        const saveOutcome = await this.saveTeamsMessageReadMetadataLocked(ctx, rv, lookupUser, thread.ID, msg.ID, {
          NextIsRead: shouldMarkRead ? true : shouldMarkUnread ? false : undefined,
          MetadataPatch: Object.keys(metaPatch).length > 0 ? metaPatch : undefined,
          GuardMarkReadAgainstOverride: shouldMarkRead ? overrideGuard : undefined,
        });
        if (saveOutcome === 'blocked-by-override') {
          anyOverrideBlockedSave = true;
          allInboundRead = false;
        } else if (saveOutcome === 'saved' && (shouldMarkRead || shouldMarkUnread)) {
          anyMessageReadStateChanged = true;
        }
      }

      // M2: Heal drifted thread UnreadCount whenever authoritative evidence shows read (respecting overrides).
      const threadHasStaleUnread = (thread.UnreadCount ?? 0) > 0 || !thread.IsRead;
      const rawViewpointAdvanced =
        hasRawViewpoint && (maxPrevRawWatermarkMs === null || rawWatermarkMs > maxPrevRawWatermarkMs);
      const canHealDriftedAggregate =
        !overrideActive &&
        !anyOverrideBlockedSave &&
        threadHasStaleUnread &&
        hasAnyInboundMessage &&
        allInboundRead &&
        (hasRawViewpoint || promotedFromOutbound);

      if (anyMessageReadStateChanged || (!anyOverrideBlockedSave && rawViewpointAdvanced) || canHealDriftedAggregate) {
        await recalculateThreadReadStateFromMessages(ctx, rv, lookupUser, thread.ID, thread);
      }
    } catch (err) {
      if (err instanceof InboxAccountSyncLeaseLostError) {
        throw err;
      }
      LogError(
        `Teams read-watermark reconciliation warning for chat '${chatId}' (non-fatal): ${SanitizeInboxSyncErrorMessage(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  private async saveTeamsMessageReadMetadataLocked(
    ctx: InboxChannelProviderContext,
    rv: RunView,
    lookupUser: UserInfo,
    threadId: string,
    messageId: string,
    update: {
      NextIsRead?: boolean;
      MetadataPatch?: Record<string, unknown>;
      GuardMarkReadAgainstOverride?: {
        RawWatermarkMs: number | null;
        LatestConfirmedOutbound: { ID: string | null; TimestampMs: number } | null;
      };
    },
  ): Promise<'saved' | 'blocked-by-override' | 'skipped'> {
    let outcome: 'saved' | 'blocked-by-override' | 'skipped' = 'skipped';
    await WithInboxMessageMetadataLock(ctx.Provider, messageId, () =>
      RunInOptionalInboxMessageMetadataTx(ctx.Provider, async () => {
        await assertContextLeaseHeldForPersistence(ctx);
        if (HasPendingLocalReadStatePush(threadId)) {
          return;
        }
        const freshRes = await rv.RunView<MJInboxMessageEntity>(
          {
            EntityName: 'MJ: Inbox Messages',
            ExtraFilter: `ID = '${EscapeSQLString(messageId)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
          },
          lookupUser,
        );
        const freshMsg = freshRes.Success ? freshRes.Results[0] : undefined;
        if (!freshMsg) {
          return;
        }
        const freshMeta = await LockFreshInboxMessageMetadataJson(ctx.Provider, lookupUser, freshMsg, false);
        // R2-H2: Re-evaluate active manual/backward unread override against locked fresh metadata!
        if (update.NextIsRead === true && update.GuardMarkReadAgainstOverride) {
          const freshOverride = ExtractTeamsUnreadOverrideFromMetadata(freshMeta);
          if (
            IsTeamsUnreadOverrideActive(
              freshOverride,
              update.GuardMarkReadAgainstOverride.RawWatermarkMs,
              update.GuardMarkReadAgainstOverride.LatestConfirmedOutbound,
            )
          ) {
            outcome = 'blocked-by-override';
            return;
          }
        }
        if (update.NextIsRead !== undefined) {
          freshMsg.IsRead = update.NextIsRead;
        }
        if (update.MetadataPatch) {
          freshMsg.MetadataJSON = MergeInboxMetadataJson(freshMeta, update.MetadataPatch);
        }
        const saved = await RunInInboxServerWriteScope(
          ctx.Principal.UserID,
          ['MJ: Inbox Messages'],
          () => freshMsg.Save(),
        );
        if (!saved) {
          LogError(
            `Teams read-watermark reconciliation failed to save message '${messageId}': ${freshMsg.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          );
          return;
        }
        outcome = 'saved';
      }),
    );
    return outcome;
  }

  /**
   * Resolve the signed-in user's Entra object ID and tenant ID (`teamworkUserIdentity`) for
   * Microsoft Graph Teams `markChatReadForUser` / `markChatUnreadForUser` calls, checking
   * persisted chat metadata first before falling back to chat `/members`, `/me`, `/organization`,
   * and standard JWT `tid`/`oid` claims.
   */
  private async resolveTeamsSelfUserIdentity(
    ctx: InboxChannelProviderContext,
    accessToken: string,
    chatId: string,
    userEmail: string,
  ): Promise<{ UserId: string; TenantId: string | null } | null> {
    let userId: string | null = null;
    let tenantId: string | null = null;

    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const thrRes = await rv.RunView<{ ID: string }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ID'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(`teams-${chatId}`)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      const threadId = thrRes.Success ? thrRes.Results[0]?.ID : undefined;
      if (threadId) {
        const msgRes = await rv.RunView<{ MetadataJSON?: string | null }>(
          {
            EntityName: 'MJ: Inbox Messages',
            Fields: ['MetadataJSON'],
            ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}'`,
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: 5,
            ResultType: 'simple',
          },
          ctx.Principal.ContextUser,
        );
        if (msgRes.Success) {
          for (const row of msgRes.Results) {
            if (!row.MetadataJSON) continue;
            try {
              const parsed = JSON.parse(row.MetadataJSON) as { chatParticipants?: InboxThreadParticipantRecord[] };
              const selfEntry = parsed.chatParticipants?.find((p) => p.IsSelf && p.ExternalUserID?.trim());
              if (selfEntry?.ExternalUserID?.trim()) {
                userId = selfEntry.ExternalUserID.trim();
                tenantId = selfEntry.TenantID?.trim() || null;
                break;
              }
            } catch {
              // ignore malformed JSON
            }
          }
        }
      }
    } catch {
      // Fall through to Graph lookups.
    }

    // If either userId or tenantId is still missing, inspect chat /members (returns both userId & tenantId).
    if (!userId || !tenantId) {
      try {
        const membersResp = await fetchTeamsGraphJson<{ value?: GraphTeamsChatMember[] }>(
          `${GRAPH_V1_BASE_URL}/me/chats/${encodeURIComponent(chatId)}/members`,
          accessToken,
          'Chat.Read',
        );
        const built = buildTeamsChatParticipants(
          Array.isArray(membersResp.value) ? membersResp.value : [],
          userEmail,
          ResolveOutboundSenderDisplayName(ctx.Account, ctx.Principal.ContextUser),
          ctx.InternalDomains ?? [],
        );
        if (!userId && built.SelfUserId) {
          userId = built.SelfUserId;
        }
        const selfParticipant = built.Participants.find((p) => p.IsSelf);
        if (!tenantId && selfParticipant?.TenantID?.trim()) {
          tenantId = selfParticipant.TenantID.trim();
        }
      } catch {
        // Fall through to /me and JWT claim extraction.
      }
    }

    if (!userId) {
      try {
        const meRes = await fetch(`${GRAPH_V1_BASE_URL}/me?$select=id`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
        });
        if (meRes.ok) {
          const me = (await meRes.json()) as { id?: string };
          if (me.id?.trim()) {
            userId = me.id.trim();
          }
        }
      } catch {
        // Fall through to JWT claim extraction.
      }
    }

    if (!userId || !tenantId) {
      const jwtClaims = extractEntraJwtIdentityClaims(accessToken);
      if (!userId && jwtClaims.ObjectId) userId = jwtClaims.ObjectId;
      if (!tenantId && jwtClaims.TenantId) tenantId = jwtClaims.TenantId;
    }

    return userId ? { UserId: userId, TenantId: tenantId } : null;
  }

  /**
   * Push `MarkRead` (`POST /chats/{chatId}/markChatReadForUser`) and `MarkUnread`
   * (`POST /chats/{chatId}/markChatUnreadForUser`) back to Microsoft Teams Graph.
   * Includes both `user.id` and `user.tenantId` per Graph `teamworkUserIdentity` contract.
   * Fails gracefully (logs a warning, never throws or breaks local read state) if the
   * tenant/token lacks `Chat.ReadWrite` scope.
   */
  public override async ApplyAction(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    if (input.Action !== 'MarkRead' && input.Action !== 'MarkUnread') {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const rawThreadId = input.ThreadProviderID?.trim() ?? '';
    const chatId = rawThreadId.startsWith('teams-') ? rawThreadId.slice('teams-'.length) : rawThreadId;
    if (!chatId) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }

    try {
      const { accessToken, userEmail } = await resolveTeamsDelegatedToken(ctx);
      const identity = await this.resolveTeamsSelfUserIdentity(ctx, accessToken, chatId, userEmail);
      if (!identity) {
        const msg = `TeamsDelegatedChat ApplyAction(${input.Action}) skipped: unable to resolve Microsoft Graph user ID for chat '${chatId}'.`;
        LogError(msg);
        return { Success: false, PropagatedToSource: false, UpdatedCount: 0, ErrorMessage: msg };
      }

      const isMarkRead = input.Action === 'MarkRead';
      const actionPath = isMarkRead ? 'markChatReadForUser' : 'markChatUnreadForUser';
      const url = `${GRAPH_V1_BASE_URL}/chats/${encodeURIComponent(chatId)}/${actionPath}`;
      const userPayload: { id: string; tenantId?: string } = identity.TenantId
        ? { id: identity.UserId, tenantId: identity.TenantId }
        : { id: identity.UserId };
      const bodyPayload: Record<string, unknown> = isMarkRead
        ? { user: userPayload }
        : {
            user: userPayload,
            lastMessageReadDateTime: input.CursorTimestamp?.trim() || new Date(0).toISOString(),
          };

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(bodyPayload),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const detail = errBody.slice(0, 200).trim() || res.statusText;
        const scopeHint =
          res.status === 401 || res.status === 403
            ? ' (token may lack Chat.ReadWrite scope — local read state preserved)'
            : '';
        const msg = `Microsoft Teams ${actionPath} failed for chat '${chatId}' (HTTP ${res.status}): ${detail}${scopeHint}`;
        LogError(msg);
        return { Success: false, PropagatedToSource: false, UpdatedCount: 0, ErrorMessage: msg };
      }
      return { Success: true, PropagatedToSource: true, UpdatedCount: 1 };
    } catch (err) {
      const msg = `Microsoft Teams ApplyAction(${input.Action}) warning for chat '${chatId}' (local read state preserved): ${err instanceof Error ? err.message : String(err)}`;
      LogError(msg);
      return { Success: false, PropagatedToSource: false, UpdatedCount: 0, ErrorMessage: msg };
    }
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleTeamsGraphReaction(ctx, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleTeamsGraphReaction(ctx, input, 'remove');
  }

  private async toggleTeamsGraphReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
    action: 'add' | 'remove',
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Teams';
    const caps = this.GetReactionCapabilities(channelType);
    const validation = ValidateReactionAgainstCapabilities(caps, input.Emoji || input.ReactionType || '', action);
    if (validation.Valid === false) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: validation.ErrorMessage,
      };
    }

    const { accessToken } = await resolveTeamsDelegatedToken(ctx);
    let chatId = input.ThreadProviderID.trim();
    if (chatId.startsWith('teams-')) chatId = chatId.slice('teams-'.length);
    let teamsTeamId = '';
    let teamsChannelId = '';
    let teamsRootMsgId = '';
    let teamsMsgId = input.ProviderMessageID.trim();
    const msgPrefix = `teams-${chatId}-`;
    if (chatId && teamsMsgId.startsWith(msgPrefix)) {
      teamsMsgId = teamsMsgId.slice(msgPrefix.length);
    }
    if (input.MetadataJSON) {
      try {
        const meta = JSON.parse(input.MetadataJSON) as {
          teamsChatId?: string;
          teamsTeamId?: string;
          teamsChannelId?: string;
          teamsRootMessageId?: string;
          teamsMessageId?: string;
        };
        if (meta.teamsChatId?.trim()) chatId = meta.teamsChatId.trim();
        if (meta.teamsTeamId?.trim()) teamsTeamId = meta.teamsTeamId.trim();
        if (meta.teamsChannelId?.trim()) teamsChannelId = meta.teamsChannelId.trim();
        if (meta.teamsRootMessageId?.trim()) teamsRootMsgId = meta.teamsRootMessageId.trim();
        if (meta.teamsMessageId?.trim()) teamsMsgId = meta.teamsMessageId.trim();
      } catch {
        // use parsed IDs
      }
    }

    const isChannelMessage = Boolean(teamsTeamId && teamsChannelId);
    if ((!isChannelMessage && !chatId) || !teamsMsgId) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Teams message is missing Graph chat/channel message identifiers.',
      };
    }

    const endpoint = action === 'remove' ? 'unsetReaction' : 'setReaction';
    // Microsoft Graph v1.0 chatMessage: setReaction / unsetReaction uses root /chats/... or /teams/.../channels/... and requires a Unicode emoji reactionType.
    const reactionType = validation.CanonicalEmoji;
    const isChannelReply = isChannelMessage && Boolean(teamsRootMsgId) && teamsRootMsgId !== teamsMsgId;
    const url = isChannelReply
      ? `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamsTeamId)}/channels/${encodeURIComponent(teamsChannelId)}/messages/${encodeURIComponent(teamsRootMsgId)}/replies/${encodeURIComponent(teamsMsgId)}/${endpoint}`
      : isChannelMessage
        ? `${GRAPH_V1_BASE_URL}/teams/${encodeURIComponent(teamsTeamId)}/channels/${encodeURIComponent(teamsChannelId)}/messages/${encodeURIComponent(teamsMsgId)}/${endpoint}`
        : `${GRAPH_V1_BASE_URL}/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(teamsMsgId)}/${endpoint}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ reactionType }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const err = classifyTeamsGraphError(res.status, errText, 'ChatMessage.Send');
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err.message,
      };
    }
    return {
      Success: true,
      PropagatedToSource: true,
    };
  }

  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return TEAMS_DECLARED_ACTIONS;
  }

  public override async ExecuteProviderAction(
    ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    if (input.ActionKey.trim().toLowerCase() !== 'teams.addreaction') {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Channel driver '${this.DriverClass}' does not support provider action '${input.ActionKey}'.`,
      };
    }
    const reactionType =
      typeof input.Params?.['reactionType'] === 'string' && input.Params['reactionType'].trim()
        ? input.Params['reactionType'].trim()
        : typeof input.Params?.['emoji'] === 'string' && input.Params['emoji'].trim()
          ? input.Params['emoji'].trim()
          : 'like';
    const rawAction =
      typeof input.Params?.['action'] === 'string' ? input.Params['action'].trim().toLowerCase() : 'add';
    const action: 'add' | 'remove' = rawAction === 'remove' ? 'remove' : 'add';
    const targetMsgId = input.ProviderMessageIDs.find((id) => id.trim().length > 0)?.trim() ?? '';
    if (!targetMsgId) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'teams.addReaction requires at least one synced ProviderMessageID.',
      };
    }
    const res = await this.ToggleReaction(ctx, {
      ThreadProviderID: input.ThreadProviderID ?? '',
      ProviderMessageID: targetMsgId,
      ReactionType: reactionType,
      Action: action,
      MetadataJSON: input.MetadataJSON,
    });
    return {
      Success: res.Success,
      PropagatedToSource: res.PropagatedToSource,
      ...(res.Success
        ? {
            UndoToken: {
              reactionType,
              inverseAction: action === 'remove' ? 'add' : 'remove',
            },
          }
        : {}),
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }
}

/** Declarative Microsoft Teams delegated chat provider actions. */
export const TEAMS_DECLARED_ACTIONS: ReadonlyArray<ProviderActionDescriptor> = [
  {
    ActionKey: 'teams.addReaction',
    DisplayName: 'Add Emoji Reaction',
    Description: 'Add or remove an emoji reaction on a Microsoft Teams chat message.',
    SemanticAlias: 'React',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'reactionType',
        Label: 'Reaction',
        Type: 'enum',
        Required: true,
        Options: [
          { Value: 'like', Label: '👍 Like' },
          { Value: 'heart', Label: '❤️ Heart' },
          { Value: 'laugh', Label: '😂 Laugh' },
          { Value: 'surprised', Label: '😮 Surprised' },
          { Value: 'celebrate', Label: '🎉 Celebrate' },
        ],
      },
      {
        Name: 'action',
        Label: 'Action',
        Type: 'enum',
        Required: false,
        Options: [
          { Value: 'add', Label: 'Add' },
          { Value: 'remove', Label: 'Remove' },
        ],
      },
    ],
  },
];

@RegisterClass(BaseInboxChannelProvider, 'MJCollaboration')
export class MJCollaborationInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'MJCollaboration';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'chat-stream',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    ReactionPalette: ['👍', '❤️', '😂', '🎉', '👀', '🙏'],
    SupportsQuoteReply: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Cursor', Bidirectional: true, CanRewind: true },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsOutboundAttachments: false,
    SupportsCalendar: false,
    SupportsSharedMailbox: true,
    EditableMessages: true,
    PushTransport: 'Native',
    CachePolicy: 'NoCache',
    MaxCacheDays: 0,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    SupportsReactions: true,
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
      SupportsFullUnicodeReactions: true,
      QuickReactions: [...DEFAULT_UNRESTRICTED_QUICK_EMOJIS],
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

  public override readonly RequiresLiveThreadAccessValidation: boolean = true;

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Collaboration') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: [...DEFAULT_UNRESTRICTED_QUICK_EMOJIS],
        SupportsRemove: true,
      };
    }
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async ValidateThreadAccess(
    ctx: InboxChannelProviderContext,
    threadProviderId: string | null | undefined,
  ): Promise<InboxThreadAccessValidationResult> {
    if (IsUnreconciledLocalThreadId(threadProviderId)) {
      const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
      if (sysRes.Ok === false) {
        return {
          Allowed: false,
          ScopeRestricted: false,
          ErrorMessage: sysRes.ErrorMessage,
        };
      }
      if (IsSystemOwnedUserId(ctx.Principal.UserID, sysRes.SystemUserIds)) {
        return {
          Allowed: false,
          ScopeRestricted: true,
          ErrorMessage:
            'System-owned accounts cannot access or create MJ Collaboration threads through Unified Inbox.',
        };
      }
      return { Allowed: true };
    }
    const target = NormalizeCollaborationConversationTarget(threadProviderId);
    if (target.Kind !== 'persisted') {
      return {
        Allowed: false,
        ScopeRestricted: false,
        ErrorMessage:
          target.Kind === 'invalid'
            ? target.ErrorMessage
            : 'MJ Collaboration conversation ID is required.',
      };
    }
    const verdict = await VerifyCollaborationConversationScope(
      ctx.Provider,
      ctx.Principal.ContextUser,
      target.ConversationId,
    );
    if (verdict.Allowed === false) {
      return {
        Allowed: false,
        ScopeRestricted: verdict.ScopeRestricted,
        ErrorMessage: verdict.ErrorMessage,
      };
    }
    return { Allowed: true };
  }

  public override async FilterAccessibleThreadProviderIDs(
    ctx: InboxChannelProviderContext,
    threadProviderIds: ReadonlyArray<string>,
  ): Promise<UUIDSet | null> {
    const allowed = new UUIDSet();
    if (threadProviderIds.length === 0) {
      return allowed;
    }
    const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
    if (sysRes.Ok === false) {
      return allowed;
    }
    const isSystemCaller = IsSystemOwnedUserId(ctx.Principal.UserID, sysRes.SystemUserIds);
    const idsToCheck: string[] = [];
    for (const rawId of threadProviderIds) {
      if (IsUnreconciledLocalThreadId(rawId)) {
        if (!isSystemCaller) {
          allowed.Add(rawId.trim());
        }
        continue;
      }
      const target = NormalizeCollaborationConversationTarget(rawId);
      if (target.Kind === 'persisted') {
        idsToCheck.push(target.ConversationId);
      }
    }
    if (idsToCheck.length > 0) {
      const verified = await FilterAccessibleCollaborationConversationIds(
        ctx.Provider,
        ctx.Principal.ContextUser,
        idsToCheck,
      );
      for (const id of verified) {
        allowed.Add(id);
      }
    }
    return allowed;
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Collaboration';
    const validation = ValidateReactionAgainstCapabilities(
      this.GetReactionCapabilities(channelType),
      input.Emoji || input.ReactionType || '',
      'add',
    );
    if (validation.Valid === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: validation.ErrorMessage };
    }
    const target = NormalizeCollaborationConversationTarget(input.ThreadProviderID);
    if (target.Kind !== 'persisted') {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage:
          target.Kind === 'invalid'
            ? target.ErrorMessage
            : 'Reactions require a persisted MJ Collaboration conversation.',
      };
    }
    const scopeVerdict = await VerifyCollaborationConversationScope(
      ctx.Provider,
      ctx.Principal.ContextUser,
      target.ConversationId,
    );
    if (scopeVerdict.Allowed === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: scopeVerdict.ErrorMessage };
    }
    return { Success: true, PropagatedToSource: true };
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Collaboration';
    const validation = ValidateReactionAgainstCapabilities(
      this.GetReactionCapabilities(channelType),
      input.Emoji || input.ReactionType || '',
      'remove',
    );
    if (validation.Valid === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: validation.ErrorMessage };
    }
    const target = NormalizeCollaborationConversationTarget(input.ThreadProviderID);
    if (target.Kind !== 'persisted') {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage:
          target.Kind === 'invalid'
            ? target.ErrorMessage
            : 'Reactions require a persisted MJ Collaboration conversation.',
      };
    }
    const scopeVerdict = await VerifyCollaborationConversationScope(
      ctx.Provider,
      ctx.Principal.ContextUser,
      target.ConversationId,
    );
    if (scopeVerdict.Allowed === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: scopeVerdict.ErrorMessage };
    }
    return { Success: true, PropagatedToSource: true };
  }

  public override async ResolveConversationReplyAudience(
    ctx: InboxChannelProviderContext,
    input: InboxConversationAudienceInput,
  ): Promise<InboxConversationAudienceResult | null> {
    if (input.MessageKind === 'Forward') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: 'MJ Collaboration does not support forwarding messages to another conversation.',
      };
    }
    const target = NormalizeCollaborationConversationTarget(input.ThreadProviderID);
    if (target.Kind === 'invalid') {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: target.ErrorMessage,
      };
    }
    if (target.Kind === 'new_compose') {
      const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
      if (sysRes.Ok === false) {
        return {
          Authoritative: false,
          Recipients: [],
          ErrorMessage: sysRes.ErrorMessage,
        };
      }
      if (IsSystemOwnedUserId(ctx.Principal.UserID, sysRes.SystemUserIds)) {
        return {
          Authoritative: false,
          Recipients: [],
          ErrorMessage:
            'System-owned accounts cannot create MJ Collaboration conversations through Unified Inbox.',
        };
      }
      // Brand-new Original conversation compose (including unreconciled local-thr-* draft):
      // no persisted conversation readership exists yet.
      return null;
    }
    const conversationId = target.ConversationId;

    const selfEmailLower = (ctx.Account.AddressOrHandle ?? ctx.Principal.ContextUser.Email ?? '')
      .trim()
      .toLowerCase();
    const internalDomains = ctx.InternalDomains ?? [];

    const membershipRes = await this.loadCompleteEffectiveReadership(ctx, conversationId);
    if (membershipRes.Ok === false) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: membershipRes.ErrorMessage,
      };
    }
    if (membershipRes.EffectiveUserIds.length === 0) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: `MJ Collaboration conversation '${conversationId}' has no resolvable members.`,
      };
    }
    const usersRes = await this.loadUsersByIdsComplete(ctx, membershipRes.EffectiveUserIds);
    if (usersRes.Ok === false) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: usersRes.ErrorMessage,
      };
    }
    const liveRecipRes = this.buildRecipientsFromCollaborationUsers(
      usersRes.Users,
      ctx,
      selfEmailLower,
      internalDomains,
    );
    if (liveRecipRes.Ok === false) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: liveRecipRes.ErrorMessage,
      };
    }
    const liveRecipients = liveRecipRes.Recipients;

    // R5-H5 + R6-6: Separate deliberate member additions (`ExplicitAddedRecipients`, or a pure
    // non-overlapping invitee list) from an echoed preview roster submitted after a reader was
    // revoked! Never treat an echoed roster overlapping live members OR any previously seen
    // thread participant (revoked reader!) as an authorization to re-grant Edit permission.
    const effectiveMode = input.Mode ?? 'queue';
    const isAgentChannel = Boolean(
      membershipRes.Conversation.TypeID &&
        UUIDsEqual(membershipRes.Conversation.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL),
    );
    const isConversationOwner = Boolean(
      membershipRes.Conversation.UserID &&
        UUIDsEqual(membershipRes.Conversation.UserID, ctx.Principal.UserID),
    );
    const liveKeys = new Set(liveRecipients.map((r) => r.Address.trim().toLowerCase()));
    const historicalThreadEmails = new Set<string>();
    for (const m of input.ThreadMessages ?? []) {
      if (m.IsDraft) continue;
      const sender = (m.SenderAddress ?? '').trim().toLowerCase();
      if (sender) historicalThreadEmails.add(sender);
      if (m.RecipientsJSON && m.RecipientsJSON.trim()) {
        try {
          const parsed: unknown = JSON.parse(m.RecipientsJSON);
          if (Array.isArray(parsed)) {
            for (const entry of parsed) {
              if (entry && typeof entry === 'object') {
                const a = (entry as Record<string, unknown>)['Address'];
                if (typeof a === 'string' && a.trim()) {
                  historicalThreadEmails.add(a.trim().toLowerCase());
                }
              }
            }
          }
        } catch {
          // Ignore unparseable historical recipient metadata.
        }
      }
    }
    const combined: InboxRecipient[] = [...liveRecipients];
    const preservedAdditions: InboxRecipient[] = [];
    const seenCombined = new Set(liveKeys);

    let additionCandidates: ReadonlyArray<InboxRecipient> = [];
    if (input.ExplicitAddedRecipients && input.ExplicitAddedRecipients.length > 0) {
      additionCandidates = input.ExplicitAddedRecipients;
    } else if (effectiveMode !== 'dispatch' && input.RequestedRecipients && input.RequestedRecipients.length > 0) {
      const requestedKeys = input.RequestedRecipients
        .map((r) => r.Address.trim().toLowerCase())
        .filter((k) => Boolean(k) && (!selfEmailLower || k !== selfEmailLower));
      const overlapsLive = requestedKeys.some((k) => liveKeys.has(k));
      if (input.HasExpectedAudienceHash && overlapsLive) {
        // An ExpectedAudienceHash call whose RequestedRecipients includes live members is echoing a
        // previously reviewed roster — NEVER treat missing (revoked!) members as new additions!
        additionCandidates = [];
      } else {
        // Otherwise exclude any revoked historical thread participant so echoing a stale roster into
        // UpdateDraft/SendOrReply can never silently restore a revoked reader's permission.
        additionCandidates = input.RequestedRecipients.filter((r) => {
          const k = r.Address.trim().toLowerCase();
          return !(!liveKeys.has(k) && historicalThreadEmails.has(k));
        });
      }
    }

    if (additionCandidates.length > 0) {
      const classifiedCandidates = ClassifyRecipientsServerSide(additionCandidates, internalDomains);
      const pendingNewEmails = classifiedCandidates
        .map((r) => r.Address.trim().toLowerCase())
        .filter((k) => Boolean(k) && (!selfEmailLower || k !== selfEmailLower) && !seenCombined.has(k));
      const resolvedAdditions =
        pendingNewEmails.length > 0
          ? await this.loadUsersByEmailsComplete(ctx, pendingNewEmails)
          : { Ok: true as const, ActiveByEmail: new Map<string, Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>>() };
      if (resolvedAdditions.Ok === false) {
        return {
          Authoritative: false,
          Recipients: [],
          ErrorMessage: resolvedAdditions.ErrorMessage,
        };
      }
      for (const req of classifiedCandidates) {
        const addr = req.Address.trim();
        const key = addr.toLowerCase();
        if (!addr || (selfEmailLower && key === selfEmailLower)) continue;
        if (!seenCombined.has(key)) {
          if (isAgentChannel) {
            return {
              Authoritative: false,
              Recipients: [],
              ErrorMessage: `Cannot add recipient '${addr}' to an Agent Channel conversation via resource permissions; enroll them as an Agent Channel Participant instead.`,
            };
          }
          if (!isConversationOwner) {
            return {
              Authoritative: false,
              Recipients: [],
              ErrorMessage: `Only the conversation owner can add new recipient '${addr}' to this MJ Collaboration conversation.`,
            };
          }
          const matchedUser = resolvedAdditions.ActiveByEmail.get(key);
          seenCombined.add(key);
          const normalizedAddition: InboxRecipient = {
            Name: req.Name?.trim() || undefined,
            Address: addr,
            ...(matchedUser?.ID ? { ExternalUserID: matchedUser.ID } : {}),
            Role: 'To',
            IsExternal: req.IsExternal,
          };
          combined.push(normalizedAddition);
          preservedAdditions.push(normalizedAddition);
        }
      }
    }

    // If non-self readers exist, strip self; otherwise retain live self-only readership.
    const nonSelf = combined.filter(
      (r) => !selfEmailLower || r.Address.trim().toLowerCase() !== selfEmailLower,
    );
    const finalRecipients = nonSelf.length > 0 ? nonSelf : combined;
    if (finalRecipients.length === 0) {
      return {
        Authoritative: false,
        Recipients: [],
        ErrorMessage: `Unable to resolve active recipients for MJ Collaboration conversation '${conversationId}'.`,
      };
    }

    return {
      Authoritative: true,
      Recipients: finalRecipients,
      ...(preservedAdditions.length > 0 ? { PreservedExplicitRecipients: preservedAdditions } : {}),
    };
  }

  private async loadCompleteEffectiveReadership(
    ctx: InboxChannelProviderContext,
    conversationId: string,
  ): Promise<
    | {
        Ok: true;
        Conversation: Pick<
          MJConversationEntity,
          | 'ID'
          | 'UserID'
          | 'ApplicationScope'
          | 'ApplicationID'
          | 'ParentID'
          | 'ProjectID'
          | 'AdditionalData'
          | 'TypeID'
          | 'AnchorType'
          | 'LinkedEntityID'
          | 'LinkedRecordID'
          | 'ExternalID'
        >;
        EffectiveUserIds: string[];
        EffectiveUserIdSet: UUIDSet;
      }
    | { Ok: false; NotFound?: boolean; ErrorMessage: string }
  > {
    const trimmedConvId = typeof conversationId === 'string' ? conversationId.trim() : '';
    if (!trimmedConvId || !IsValidUUID(trimmedConvId)) {
      return {
        Ok: false,
        ErrorMessage: 'Invalid MJ Collaboration conversation identifier.',
      };
    }
    if (!HasReadableConversationScopeFields(ctx.Provider, ctx.Principal.ContextUser)) {
      return {
        Ok: false,
        ErrorMessage:
          'Unable to verify MJ Collaboration conversation scope due to field-level security restrictions.',
      };
    }
    const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
    if (sysRes.Ok === false) {
      return {
        Ok: false,
        ErrorMessage: sysRes.ErrorMessage,
      };
    }

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    type ConvSecurityRow = Pick<
      MJConversationEntity,
      | 'ID'
      | 'UserID'
      | 'ApplicationScope'
      | 'ApplicationID'
      | 'ParentID'
      | 'ProjectID'
      | 'AdditionalData'
      | 'TypeID'
      | 'AnchorType'
      | 'LinkedEntityID'
      | 'LinkedRecordID'
      | 'ExternalID'
    >;
    type PermSecurityRow = Pick<
      MJResourcePermissionEntity,
      'ID' | 'Type' | 'UserID' | 'RoleID' | 'Status' | 'StartSharingAt' | 'EndSharingAt'
    >;

    const convParams: RunViewParams = {
      EntityName: 'MJ: Conversations',
      Fields: [
        'ID',
        'UserID',
        'ApplicationScope',
        'ApplicationID',
        'ParentID',
        'ProjectID',
        'AdditionalData',
        'TypeID',
        'AnchorType',
        'LinkedEntityID',
        'LinkedRecordID',
        'ExternalID',
      ],
      ExtraFilter: `ID = '${EscapeSQLString(trimmedConvId)}'`,
      MaxRows: 1,
      BypassCache: true,
      ResultType: 'simple',
    };
    // Case-insensitive ResourceRecordID lookup for CS_AS SQL Server / PostgreSQL parity (R4-H4 + R5-M2).
    const convRecordClause = buildCaseInsensitiveRecordIdClause('ResourceRecordID', trimmedConvId);
    const convPermBaseParams = {
      EntityName: 'MJ: Resource Permissions',
      Fields: ['ID', 'Type', 'UserID', 'RoleID', 'Status', 'StartSharingAt', 'EndSharingAt'],
      ExtraFilter:
        `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
        `${convRecordClause} AND ` +
        `Status = 'Approved'`,
    };
    const firstPermParams: RunViewParams = {
      ...convPermBaseParams,
      OrderBy: 'ID ASC',
      MaxRows: COLLAB_MEMBERSHIP_PAGE_SIZE,
      StartRow: 0,
      BypassCache: true,
      ResultType: 'simple',
    };

    const batchProvider = ctx.Provider as Partial<IRunViewProvider>;
    let convRes: RunViewResult<ConvSecurityRow>;
    let firstPermRes: RunViewResult<PermSecurityRow>;
    if (typeof batchProvider.RunViews === 'function') {
      const [cRes, pRes] = await rv.RunViews([convParams, firstPermParams], ctx.Principal.ContextUser);
      convRes = cRes as RunViewResult<ConvSecurityRow>;
      firstPermRes = pRes as RunViewResult<PermSecurityRow>;
    } else {
      const [cRes, pRes] = await Promise.all([
        rv.RunView<ConvSecurityRow>(convParams, ctx.Principal.ContextUser),
        rv.RunView<PermSecurityRow>(firstPermParams, ctx.Principal.ContextUser),
      ]);
      convRes = cRes;
      firstPermRes = pRes;
    }

    if (!convRes.Success) {
      LogError(
        `[MJCollaborationInboxProvider] Failed to load conversation '${trimmedConvId}': ${convRes.ErrorMessage || 'query failed'}`,
      );
      return {
        Ok: false,
        ErrorMessage: 'Unable to load MJ Collaboration conversation.',
      };
    }
    if (convRes.Results.length === 0) {
      return {
        Ok: false,
        NotFound: true,
        ErrorMessage: 'MJ Collaboration conversation was not found or is not accessible to the caller.',
      };
    }

    const conv = convRes.Results[0]!;
    if (!conv.ID || !UUIDsEqual(conv.ID, trimmedConvId)) {
      LogError(
        `[MJCollaborationInboxProvider] Conversation lookup returned mismatched ID '${conv.ID ?? ''}' for '${trimmedConvId}'.`,
      );
      return {
        Ok: false,
        NotFound: true,
        ErrorMessage: 'MJ Collaboration conversation was not found or is not accessible to the caller.',
      };
    }
    const scopeVerdict = EvaluateCollaborationConversationScope(conv, sysRes.SystemUserIds);
    if (scopeVerdict.Allowed === false) {
      return {
        Ok: false,
        ErrorMessage: scopeVerdict.ErrorMessage,
      };
    }
    // R4-H4: Match ConversationReadSecurityHook semantics strictly — fail closed on anchored or
    // anonymous-scoped conversations whose readership cannot be bounded to a finite user list.
    if (conv.AnchorType && conv.LinkedEntityID && conv.LinkedRecordID) {
      return {
        Ok: false,
        ErrorMessage:
          'Unable to verify complete readership for an anchored MJ Collaboration conversation.',
      };
    }
    if (conv.ExternalID) {
      return {
        Ok: false,
        ErrorMessage:
          'Unable to verify complete readership for an externally scoped MJ Collaboration conversation.',
      };
    }

    const effectiveUserIdSet = new UUIDSet();
    const effectiveUserIds: string[] = [];
    const addUserId = (id: string | null | undefined): void => {
      if (!id || !id.trim() || effectiveUserIdSet.Has(id)) return;
      effectiveUserIdSet.Add(id);
      effectiveUserIds.push(id.trim());
    };
    const roleIdSet = new UUIDSet();
    const roleIds: string[] = [];
    const addRoleId = (id: string | null | undefined): void => {
      if (!id || !id.trim() || roleIdSet.Has(id)) return;
      roleIdSet.Add(id);
      roleIds.push(id.trim());
    };

    addUserId(conv.UserID);

    const now = new Date();
    const processPermissions = (
      perms: ReadonlyArray<PermSecurityRow>,
      scopeLabel: string,
    ): { Ok: true } | { Ok: false; ErrorMessage: string } => {
      for (const perm of perms) {
        if (!isPermissionWindowActive(perm, now)) continue;
        if (perm.Type === 'User') {
          if (!perm.UserID || !perm.UserID.trim()) {
            return {
              Ok: false,
              ErrorMessage: `Unable to verify ${scopeLabel} user permission '${perm.ID}' (missing UserID).`,
            };
          }
          addUserId(perm.UserID);
        } else if (perm.Type === 'Role') {
          if (!perm.RoleID || !perm.RoleID.trim()) {
            return {
              Ok: false,
              ErrorMessage: `Unable to verify ${scopeLabel} role permission '${perm.ID}' (missing RoleID).`,
            };
          }
          addRoleId(perm.RoleID);
        } else {
          return {
            Ok: false,
            ErrorMessage: `Unable to verify ${scopeLabel} permission type '${String(perm.Type)}'.`,
          };
        }
      }
      return { Ok: true };
    };

    // R5-M1: Match ConversationReadSecurityHook.ts lines 673–678 strictly: Agent Channel
    // conversations derive readership EXCLUSIVELY from owner + MJ: Agent Channel Participants
    // (NOT ordinary MJ: Resource Permissions or inherited MJ: Projects).
    if (conv.TypeID && UUIDsEqual(conv.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL)) {
      const channelPartsRes = await runViewAllPagesComplete<{ ID?: string; UserID?: string | null }>(
        rv,
        {
          EntityName: 'MJ: Agent Channel Participants',
          Fields: ['ID', 'UserID'],
          ExtraFilter: `AgentChannelID = '${EscapeSQLString(conv.ID)}'`,
        },
        ctx.Principal.ContextUser,
        COLLAB_MEMBERSHIP_PAGE_SIZE,
        'MJ Agent Channel participants',
      );
      if (channelPartsRes.Ok === false) {
        return channelPartsRes;
      }
      for (const row of channelPartsRes.Rows) {
        addUserId(row.UserID);
      }
      return {
        Ok: true,
        Conversation: conv,
        EffectiveUserIds: effectiveUserIds,
        EffectiveUserIdSet: effectiveUserIdSet,
      };
    }

    const convPermsRes = await runViewAllPagesComplete<PermSecurityRow>(
      rv,
      convPermBaseParams,
      ctx.Principal.ContextUser,
      COLLAB_MEMBERSHIP_PAGE_SIZE,
      'MJ Collaboration conversation permissions',
      firstPermRes,
    );
    if (convPermsRes.Ok === false) {
      return convPermsRes;
    }
    const convPermProc = processPermissions(convPermsRes.Rows, 'MJ Collaboration conversation');
    if (convPermProc.Ok === false) {
      return convPermProc;
    }

    // Inherited Project / Folder visibility (matches ConversationReadSecurityHook lines 681–687).
    if (!conv.ParentID && conv.ProjectID && IsInheritingFolderAccess(conv)) {
      const projRes = await rv.RunView<Pick<MJProjectEntity, 'ID' | 'OwnerUserID'>>(
        {
          EntityName: 'MJ: Projects',
          Fields: ['ID', 'OwnerUserID'],
          ExtraFilter: `ID = '${EscapeSQLString(conv.ProjectID)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!projRes.Success || projRes.Results.length === 0) {
        return {
          Ok: false,
          ErrorMessage: `Unable to verify inherited MJ Project '${conv.ProjectID}' visibility for conversation '${conv.ID}'.`,
        };
      }
      const proj = projRes.Results[0]!;
      if (!proj.OwnerUserID) {
        // Public project is readable by every authenticated user — fail closed.
        return {
          Ok: false,
          ErrorMessage:
            'Unable to verify bounded readership for an MJ Collaboration conversation inheriting public project visibility.',
        };
      }
      addUserId(proj.OwnerUserID);

      const projRecordClause = buildCaseInsensitiveRecordIdClause('ResourceRecordID', proj.ID);
      const projPermsRes = await runViewAllPagesComplete<
        Pick<
          MJResourcePermissionEntity,
          'ID' | 'Type' | 'UserID' | 'RoleID' | 'Status' | 'StartSharingAt' | 'EndSharingAt'
        >
      >(
        rv,
        {
          EntityName: 'MJ: Resource Permissions',
          Fields: ['ID', 'Type', 'UserID', 'RoleID', 'Status', 'StartSharingAt', 'EndSharingAt'],
          ExtraFilter:
            `ResourceTypeID = '${PROJECTS_RESOURCE_TYPE_ID}' AND ` +
            `${projRecordClause} AND ` +
            `Status = 'Approved'`,
        },
        ctx.Principal.ContextUser,
        COLLAB_MEMBERSHIP_PAGE_SIZE,
        'MJ Collaboration inherited project permissions',
      );
      if (projPermsRes.Ok === false) {
        return projPermsRes;
      }
      const projPermProc = processPermissions(projPermsRes.Rows, 'MJ Collaboration inherited project');
      if (projPermProc.Ok === false) {
        return projPermProc;
      }
    }

    // Resolve all users belonging to any active role-based grants (R4-H4).
    if (roleIds.length > 0) {
      for (let start = 0; start < roleIds.length; start += COLLAB_USERS_CHUNK_SIZE) {
        const chunk = roleIds.slice(start, start + COLLAB_USERS_CHUNK_SIZE);
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const userRolesRes = await runViewAllPagesComplete<Pick<MJUserRoleEntity, 'ID' | 'UserID' | 'RoleID'>>(
          rv,
          {
            EntityName: 'MJ: User Roles',
            Fields: ['ID', 'UserID', 'RoleID'],
            ExtraFilter: `RoleID IN (${inList})`,
          },
          ctx.Principal.ContextUser,
          COLLAB_MEMBERSHIP_PAGE_SIZE,
          'MJ Collaboration role members',
        );
        if (userRolesRes.Ok === false) {
          return userRolesRes;
        }
        for (const ur of userRolesRes.Rows) {
          addUserId(ur.UserID);
        }
      }
    }

    return {
      Ok: true,
      Conversation: conv,
      EffectiveUserIds: effectiveUserIds,
      EffectiveUserIdSet: effectiveUserIdSet,
    };
  }

  private async loadUsersByIdsComplete(
    ctx: InboxChannelProviderContext,
    userIds: ReadonlyArray<string>,
  ): Promise<
    | { Ok: true; Users: Array<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'IsActive'>> }
    | { Ok: false; ErrorMessage: string }
  > {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const loadedUsers: Array<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'IsActive'>> = [];
    const seenUserIds = new UUIDSet();

    for (let start = 0; start < userIds.length; start += COLLAB_USERS_CHUNK_SIZE) {
      const chunk = userIds.slice(start, start + COLLAB_USERS_CHUNK_SIZE);
      const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const chunkRes = await runViewAllPagesComplete<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'IsActive'>>(
        rv,
        {
          EntityName: 'MJ: Users',
          Fields: ['ID', 'Name', 'Email', 'IsActive'],
          ExtraFilter: `ID IN (${inList})`,
        },
        ctx.Principal.ContextUser,
        chunk.length,
        'MJ Collaboration member user records',
      );
      if (chunkRes.Ok === false) {
        return chunkRes;
      }
      for (const u of chunkRes.Rows) {
        if (seenUserIds.Has(u.ID)) continue;
        seenUserIds.Add(u.ID);
        loadedUsers.push(u);
      }
    }

    if (loadedUsers.length < userIds.length) {
      return {
        Ok: false,
        ErrorMessage: `Unable to verify all MJ Collaboration conversation members (${loadedUsers.length}/${userIds.length} resolved).`,
      };
    }

    return { Ok: true, Users: loadedUsers };
  }

  private async loadUsersByEmailsComplete(
    ctx: InboxChannelProviderContext,
    emails: ReadonlyArray<string>,
  ): Promise<
    | { Ok: true; ActiveByEmail: Map<string, Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>> }
    | { Ok: false; ErrorMessage: string }
  > {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const uniqueEmails = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const activeByEmail = new Map<string, Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>>();

    for (let start = 0; start < uniqueEmails.length; start += COLLAB_USERS_CHUNK_SIZE) {
      const chunk = uniqueEmails.slice(start, start + COLLAB_USERS_CHUNK_SIZE);
      // R6-8: Case-insensitive Email lookup via LOWER(Email) for CS_AS SQL Server / PostgreSQL parity!
      const emailFilters = chunk.map((email) => {
        const escaped = EscapeSQLString(email);
        return `(Email = '${escaped}' OR LOWER(Email) = '${escaped}')`;
      });
      const chunkRes = await runViewAllPagesComplete<Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>>(
        rv,
        {
          EntityName: 'MJ: Users',
          Fields: ['ID', 'Email', 'IsActive'],
          ExtraFilter: `(${emailFilters.join(' OR ')})`,
        },
        ctx.Principal.ContextUser,
        COLLAB_MEMBERSHIP_PAGE_SIZE,
        'MJ Collaboration recipient user lookup',
      );
      if (chunkRes.Ok === false) {
        return chunkRes;
      }
      for (const u of chunkRes.Rows) {
        if (u.IsActive !== false && u.Email) {
          activeByEmail.set(u.Email.trim().toLowerCase(), u);
        }
      }
    }

    return { Ok: true, ActiveByEmail: activeByEmail };
  }

  private buildRecipientsFromCollaborationUsers(
    loadedUsers: ReadonlyArray<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'IsActive'>>,
    ctx: InboxChannelProviderContext,
    selfEmailLower: string,
    internalDomains: ReadonlyArray<string>,
  ): { Ok: true; Recipients: InboxRecipient[] } | { Ok: false; ErrorMessage: string } {
    const activeUsers = loadedUsers.filter((u) => u.IsActive !== false);
    // R6-5: Never silently drop an active MJ Collaboration reader with an empty/missing Email!
    const missingEmailReader = activeUsers.find((u) => !u.Email || !u.Email.trim());
    if (missingEmailReader) {
      return {
        Ok: false,
        ErrorMessage: `Unable to verify MJ Collaboration reader '${missingEmailReader.ID}': user record is missing an email address.`,
      };
    }
    const nonSelf = activeUsers.filter(
      (u) =>
        !UUIDsEqual(u.ID, ctx.Principal.UserID) &&
        (!selfEmailLower || u.Email!.trim().toLowerCase() !== selfEmailLower),
    );
    const chosen = nonSelf.length > 0 ? nonSelf : activeUsers;
    const seen = new Set<string>();
    const raw: InboxRecipient[] = [];
    for (const u of chosen) {
      const email = u.Email!.trim();
      const key = `${email.toLowerCase()}::${u.ID.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      raw.push({
        Name: u.Name?.trim() || undefined,
        Address: email,
        ExternalUserID: u.ID,
        Role: 'To',
        IsExternal: false,
      });
    }
    return {
      Ok: true,
      Recipients: ClassifyRecipientsServerSide(raw, internalDomains),
    };
  }

  private async loadCollaborationMemberRecipients(
    ctx: InboxChannelProviderContext,
    conversationId: string,
    selfEmailLower: string,
    internalDomains: ReadonlyArray<string>,
  ): Promise<{ Ok: true; Recipients: InboxRecipient[] } | { Ok: false; ErrorMessage: string }> {
    try {
      const membership = await this.loadCompleteEffectiveReadership(ctx, conversationId);
      if (membership.Ok === false) {
        return membership;
      }
      if (membership.EffectiveUserIds.length === 0) {
        return {
          Ok: false,
          ErrorMessage: `MJ Collaboration conversation '${conversationId}' has no resolvable members.`,
        };
      }
      const usersRes = await this.loadUsersByIdsComplete(ctx, membership.EffectiveUserIds);
      if (usersRes.Ok === false) {
        return usersRes;
      }
      return this.buildRecipientsFromCollaborationUsers(
        usersRes.Users,
        ctx,
        selfEmailLower,
        internalDomains,
      );
    } catch (err) {
      LogError(
        `[MJCollaborationInboxProvider] Membership lookup threw for '${conversationId}': ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        Ok: false,
        ErrorMessage: 'Unable to verify MJ Collaboration conversation membership.',
      };
    }
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    if (!HasReadableConversationScopeFields(ctx.Provider, ctx.Principal.ContextUser)) {
      throw new InboxChannelError(
        'Unable to verify MJ Collaboration conversation scope due to field-level security restrictions.',
        'Disconnected',
        'Definite',
      );
    }

    const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
    if (sysRes.Ok === false) {
      throw new InboxChannelError(sysRes.ErrorMessage, 'Disconnected', 'Definite');
    }
    const systemUserIds = sysRes.SystemUserIds;
    if (IsSystemOwnedUserId(ctx.Principal.UserID, systemUserIds)) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: clearPendingRetryCursor(ctx.Account.SyncCursorJSON),
        NewMessageIDs: [],
      };
    }

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const receivedAfter = parseCursorReceivedAfter(ctx.Account.SyncCursorJSON, forceFullSync);
    const scopeSqlFilter = BuildEligibleCollaborationConversationSqlFilter(systemUserIds);

    // Do NOT filter conversations by their own __mj_UpdatedAt (inserting ConversationDetail
    // rows does not touch the parent Conversation). Select candidate conversations from membership
    // with BypassCache: true so scope transitions are never masked by opportunistic caching,
    // and apply the incremental cursor to ConversationDetail.__mj_UpdatedAt instead (F-2).
    const [ownedRes, sharedPermRes] = await Promise.all([
      rv.RunView<MJConversationEntity>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `UserID = '${EscapeSQLString(ctx.Principal.UserID)}' AND IsArchived = 0 AND ${scopeSqlFilter}`,
          OrderBy: '__mj_UpdatedAt DESC',
          BypassCache: true,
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
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      ),
    ]);
    if (!ownedRes.Success) {
      LogError(`[MJCollaborationInboxProvider.SyncAccount] Owned conversations query failed: ${ownedRes.ErrorMessage}`);
      throw new InboxChannelError('Failed to sync MJ Collaboration conversations.', 'Disconnected', 'Definite');
    }
    if (!sharedPermRes.Success) {
      LogError(`[MJCollaborationInboxProvider.SyncAccount] Shared permissions query failed: ${sharedPermRes.ErrorMessage}`);
      throw new InboxChannelError('Failed to load MJ Collaboration shared permissions.', 'Disconnected', 'Definite');
    }

    // Defense-in-depth scope filter so test fakes ignoring SQL ExtraFilter and malformed rows
    // never admit application-scoped, application-bound, or system-owned conversations.
    const conversationsById = new UUIDMap<MJConversationEntity>();
    for (const c of ownedRes.Results) {
      if (EvaluateCollaborationConversationScope(c, systemUserIds).Allowed) {
        conversationsById.Set(c.ID, c);
      }
    }
    const sharedConvIdSet = new UUIDSet();
    for (const p of sharedPermRes.Results) {
      const id = typeof p.ResourceRecordID === 'string' ? p.ResourceRecordID.trim() : '';
      if (id && IsValidUUID(id) && !conversationsById.Has(id)) {
        sharedConvIdSet.Add(id);
      }
    }
    for (const chunk of ChunkValues([...sharedConvIdSet], INBOX_SQL_IN_CHUNK_SIZE)) {
      const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const sharedConvRes = await rv.RunView<MJConversationEntity>(
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `ID IN (${inList}) AND IsArchived = 0 AND ${scopeSqlFilter}`,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      );
      if (!sharedConvRes.Success) {
        LogError(`[MJCollaborationInboxProvider.SyncAccount] Shared conversations query failed: ${sharedConvRes.ErrorMessage}`);
        throw new InboxChannelError('Failed to load shared MJ Collaboration conversations.', 'Disconnected', 'Definite');
      }
      for (const c of sharedConvRes.Results) {
        if (EvaluateCollaborationConversationScope(c, systemUserIds).Allowed) {
          conversationsById.Set(c.ID, c);
        }
      }
    }

    const candidateConvIds = [...conversationsById.Values()].map((c) => c.ID);
    if (candidateConvIds.length === 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: clearPendingRetryCursor(ctx.Account.SyncCursorJSON),
        NewMessageIDs: [],
      };
    }

    // Batch-load all approved share rows in bounded chunks to restrict sync strictly to collaboration conversations (F-21).
    const permsByConvId = new UUIDMap<string[]>();
    for (const chunk of ChunkValues(candidateConvIds, INBOX_SQL_IN_CHUNK_SIZE)) {
      const convInList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const allPermRes = await rv.RunView<Pick<MJResourcePermissionEntity, 'ResourceRecordID' | 'UserID'>>(
        {
          EntityName: 'MJ: Resource Permissions',
          Fields: ['ResourceRecordID', 'UserID'],
          ExtraFilter:
            `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
            `ResourceRecordID IN (${convInList}) AND ` +
            `Type = 'User' AND Status = 'Approved' AND UserID IS NOT NULL`,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!allPermRes.Success) {
        LogError(`[MJCollaborationInboxProvider.SyncAccount] Collaborator permissions query failed: ${allPermRes.ErrorMessage}`);
        throw new InboxChannelError('Failed to verify MJ Collaboration participants.', 'Disconnected', 'Definite');
      }
      for (const p of allPermRes.Results) {
        if (!p.ResourceRecordID || !p.UserID) continue;
        const list = permsByConvId.Get(p.ResourceRecordID) ?? [];
        list.push(p.UserID);
        permsByConvId.Set(p.ResourceRecordID, list);
      }
    }

    // Keep only conversations that have at least one collaborator share row (excludes solo AI chats).
    const collabConversationsById = new UUIDMap<MJConversationEntity>();
    for (const c of conversationsById.Values()) {
      if (permsByConvId.Has(c.ID)) {
        collabConversationsById.Set(c.ID, c);
      }
    }
    const collabConversations = [...collabConversationsById.Values()];
    if (collabConversations.length === 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: clearPendingRetryCursor(ctx.Account.SyncCursorJSON),
        NewMessageIDs: [],
      };
    }

    // Identify conversations for which this account has no thread yet so newly shared
    // older conversations backfill their full message history even during incremental sync (F-2).
    const trackedConvIdSet = new UUIDSet();
    if (receivedAfter) {
      const normalizedCollabIds = collabConversations.map((c) => normalizeCollaborationProviderId(c.ID));
      for (const chunk of ChunkValues(normalizedCollabIds, INBOX_SQL_IN_CHUNK_SIZE)) {
        const normalizedCollabInList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const existingThreadsRes = await rv.RunView<Pick<MJInboxThreadEntity, 'ProviderThreadID'>>(
          {
            EntityName: 'MJ: Inbox Threads',
            Fields: ['ProviderThreadID'],
            ExtraFilter:
              `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ` +
              `ProviderThreadID IN (${normalizedCollabInList})`,
            BypassCache: true,
            ResultType: 'simple',
          },
          ctx.Principal.ContextUser,
        );
        if (!existingThreadsRes.Success) {
          LogError(`[MJCollaborationInboxProvider.SyncAccount] Existing threads lookup failed: ${existingThreadsRes.ErrorMessage}`);
          throw new InboxChannelError('Failed to check existing MJ Collaboration threads.', 'Disconnected', 'Definite');
        }
        for (const t of existingThreadsRes.Results) {
          if (t.ProviderThreadID) trackedConvIdSet.Add(t.ProviderThreadID);
        }
      }
    }

    const untrackedConvIdSet = new UUIDSet();
    const trackedIds: string[] = [];
    const untrackedIds: string[] = [];
    for (const c of collabConversations) {
      if (!receivedAfter || trackedConvIdSet.Has(c.ID)) {
        trackedIds.push(c.ID);
      } else {
        untrackedConvIdSet.Add(c.ID);
        untrackedIds.push(c.ID);
      }
    }

    const allDetailResults: MJConversationDetailEntity[] = [];
    const loadDetailsForIds = async (ids: ReadonlyArray<string>, applySinceCursor: boolean): Promise<void> => {
      for (const chunk of ChunkValues(ids, INBOX_SQL_IN_CHUNK_SIZE)) {
        const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const extraFilter = applySinceCursor && receivedAfter
          ? `ConversationID IN (${inList}) AND HiddenToUser = 0 AND Status = 'Complete' AND __mj_UpdatedAt >= '${receivedAfter.toISOString()}'`
          : `ConversationID IN (${inList}) AND HiddenToUser = 0 AND Status = 'Complete'`;
        const detailsRes = await rv.RunView<MJConversationDetailEntity>(
          {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: extraFilter,
            OrderBy: '__mj_UpdatedAt ASC',
            BypassCache: true,
            ResultType: 'entity_object',
          },
          ctx.Principal.ContextUser,
        );
        if (!detailsRes.Success) {
          LogError(`[MJCollaborationInboxProvider.SyncAccount] Conversation details query failed: ${detailsRes.ErrorMessage}`);
          throw new InboxChannelError('Failed to load MJ Conversation Details.', 'Disconnected', 'Definite');
        }
        allDetailResults.push(...detailsRes.Results);
      }
    };
    if (!receivedAfter) {
      await loadDetailsForIds(collabConversations.map((c) => c.ID), false);
    } else {
      if (trackedIds.length > 0) {
        await loadDetailsForIds(trackedIds, true);
      }
      if (untrackedIds.length > 0) {
        await loadDetailsForIds(untrackedIds, false);
      }
    }

    // Defense-in-depth filter for test fakes that ignore SQL ExtraFilter clauses.
    // Uses __mj_UpdatedAt so rows that transition from In-Progress to Complete after the
    // previous cursor are captured, and always backfills untracked (newly shared) conversations.
    const completedDetails = allDetailResults.filter((d) => {
      if (!collabConversationsById.Has(d.ConversationID)) return false;
      if (d.HiddenToUser) return false;
      if (d.Status !== 'Complete' && d.Status !== undefined && d.Status !== null) return false;
      if (!receivedAfter) return true;
      if (untrackedConvIdSet.Has(d.ConversationID)) return true;
      const cursorSource = d.__mj_UpdatedAt ?? d.__mj_CreatedAt;
      if (!cursorSource) return true;
      return new Date(cursorSource).getTime() >= receivedAfter.getTime();
    });

    if (completedDetails.length === 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: clearPendingRetryCursor(ctx.Account.SyncCursorJSON),
        NewMessageIDs: [],
      };
    }

    // Batch-dedupe existing ProviderMessageIDs and inspect existing NoCache threads in bounded
    // chunks (F-21 / #8520), normalized to lowercase for CS_AS / PG parity. Any stale cached body,
    // digest, metadata preview/malformed JSON, or thread Snippet/TriageSummary routes through
    // upsertSyncedMessage for mandatory scrubbing (H4 / H5).
    const existingIds = new Set<string>();
    const staleCachedMessageIds = new Set<string>();
    const normalizedDetailIds = completedDetails.map((d) => normalizeCollaborationProviderId(d.ID));
    for (const chunk of ChunkValues(normalizedDetailIds, INBOX_SQL_IN_CHUNK_SIZE)) {
      const detailIdInList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const existingRes = await rv.RunView<{
        ProviderMessageID: string;
        BodyPlainText?: string | null;
        BodyHTML?: string | null;
        CanonicalDigest?: string | null;
        MetadataJSON?: string | null;
      }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ProviderMessageID', 'BodyPlainText', 'BodyHTML', 'CanonicalDigest', 'MetadataJSON'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderMessageID IN (${detailIdInList})`,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!existingRes.Success) {
        LogError(`[MJCollaborationInboxProvider.SyncAccount] Message dedupe lookup failed: ${existingRes.ErrorMessage}`);
        throw new InboxChannelError(
          `Failed to inspect existing NoCache collaboration messages for account '${ctx.Account.ID}': ${existingRes.ErrorMessage || 'RunView failed'}`,
          'Disconnected',
          'Definite',
        );
      }
      for (const r of existingRes.Results) {
        const pid = r.ProviderMessageID ? normalizeCollaborationProviderId(r.ProviderMessageID) : '';
        if (!pid) continue;
        existingIds.add(pid);
        if (
          r.BodyPlainText != null ||
          r.BodyHTML != null ||
          r.CanonicalDigest != null ||
          ScrubNoCacheMetadataJsonString(r.MetadataJSON).Changed
        ) {
          staleCachedMessageIds.add(pid);
        }
      }
    }

    const verifiedCleanThreadProviderIds = new Set<string>();
    const staleThreadProviderIds = new Set<string>();
    const normalizedCollabIds = collabConversations.map((c) => normalizeCollaborationProviderId(c.ID));
    for (const chunk of ChunkValues(normalizedCollabIds, INBOX_SQL_IN_CHUNK_SIZE)) {
      const convIdInList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const existingCollabThreadsRes = await rv.RunView<{
        ProviderThreadID: string;
        Snippet?: string | null;
        TriageSummary?: string | null;
      }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ProviderThreadID', 'Snippet', 'TriageSummary'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID IN (${convIdInList})`,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!existingCollabThreadsRes.Success) {
        LogError(
          `[MJCollaborationInboxProvider.SyncAccount] Thread scrub inspection failed: ${existingCollabThreadsRes.ErrorMessage}`,
        );
        throw new InboxChannelError(
          `Failed to inspect existing NoCache collaboration threads for account '${ctx.Account.ID}': ${existingCollabThreadsRes.ErrorMessage || 'RunView failed'}`,
          'Disconnected',
          'Definite',
        );
      }
      for (const t of existingCollabThreadsRes.Results) {
        const tid = t.ProviderThreadID ? normalizeCollaborationProviderId(t.ProviderThreadID) : '';
        if (!tid) continue;
        if (t.Snippet != null || t.TriageSummary != null) {
          staleThreadProviderIds.add(tid);
        } else {
          verifiedCleanThreadProviderIds.add(tid);
        }
      }
    }

    // Batch-load all participant users across all collaboration conversations in one query (F-21).
    const allParticipantIds = new UUIDSet();
    for (const conv of collabConversations) {
      if (conv.UserID) allParticipantIds.Add(conv.UserID);
      for (const uid of permsByConvId.Get(conv.ID) ?? []) {
        allParticipantIds.Add(uid);
      }
    }
    for (const detail of completedDetails) {
      if (detail.Role === 'User' && detail.UserID) {
        allParticipantIds.Add(detail.UserID);
      }
    }
    const userMap = await loadUsersByIds(ctx, [...allParticipantIds]);

    // Order oldest-to-newest by cursor timestamp (__mj_UpdatedAt, falling back to __mj_CreatedAt)
    // so thread state, ingestion order, and partial-failure cursor retention stay deterministic.
    const orderedDetails = completedDetails
      .map((detail, index) => {
        const rawTime = detail.__mj_UpdatedAt ?? detail.__mj_CreatedAt;
        const ms = rawTime != null ? new Date(rawTime).getTime() : Number.NaN;
        return { detail, index, ms: Number.isFinite(ms) ? ms : null };
      })
      .sort((a, b) => {
        if (a.ms !== null && b.ms !== null) {
          return a.ms !== b.ms ? a.ms - b.ms : a.index - b.index;
        }
        if (a.ms !== null) return -1;
        if (b.ms !== null) return 1;
        return a.index - b.index;
      })
      .map((entry) => entry.detail);

    const syncItems: NormalizedSyncItem[] = [];
    for (const detail of orderedDetails) {
      const conv = collabConversationsById.Get(detail.ConversationID);
      if (!conv) continue;

      const normalizedConvId = normalizeCollaborationProviderId(conv.ID);
      const normalizedDetailId = normalizeCollaborationProviderId(detail.ID);
      const msgTime = detail.__mj_CreatedAt ? new Date(detail.__mj_CreatedAt) : new Date();
      const rawCursorTime = detail.__mj_UpdatedAt ?? detail.__mj_CreatedAt;
      const cursorMs = rawCursorTime != null ? new Date(rawCursorTime).getTime() : Number.NaN;

      const needsNoCacheScrub =
        staleCachedMessageIds.has(normalizedDetailId) ||
        staleThreadProviderIds.has(normalizedConvId) ||
        !verifiedCleanThreadProviderIds.has(normalizedConvId);
      if (existingIds.has(normalizedDetailId) && !needsNoCacheScrub) {
        syncItems.push({
          ProviderThreadID: normalizedConvId,
          ProviderMessageID: normalizedDetailId,
          Direction: 'Inbound',
          Recipients: [],
          Subject: conv.Name ?? 'MJ Collaboration',
          BodyPlainText: '',
          CursorTimestampMs: Number.isFinite(cursorMs) ? cursorMs : null,
          AlreadyPersisted: true,
        });
        continue;
      }

      const role = detail.Role;
      const isUserRole = role === 'User';
      const senderId = isUserRole ? detail.UserID || null : null;
      const isOutbound = Boolean(isUserRole && senderId && UUIDsEqual(senderId, ctx.Principal.UserID));
      const senderInfo = senderId ? userMap.Get(senderId) : undefined;
      const senderEmail = isUserRole
        ? senderInfo?.Email?.trim() || (isOutbound ? ctx.Principal.ContextUser.Email : null)
        : null;
      const senderName = isUserRole
        ? senderInfo?.Name?.trim() || (isOutbound ? ctx.Principal.ContextUser.Name : 'Collaborator')
        : role === 'AI'
          ? 'AI Assistant'
          : 'System';
      const authoredBy: MJInboxMessageEntity['AuthoredBy'] = isOutbound ? 'Human' : 'External Sender';

      const convParticipantIds = new UUIDSet();
      if (conv.UserID) convParticipantIds.Add(conv.UserID);
      for (const uid of permsByConvId.Get(conv.ID) ?? []) {
        convParticipantIds.Add(uid);
      }

      const recipients: InboxRecipient[] = [];
      for (const uid of convParticipantIds) {
        if (senderId && UUIDsEqual(uid, senderId)) continue;
        const u = userMap.Get(uid);
        if (!u?.Email?.trim()) continue;
        recipients.push({
          Address: u.Email.trim(),
          Name: u.Name?.trim() || undefined,
          Role: 'To',
          IsExternal: false,
        });
      }

      syncItems.push({
        ProviderThreadID: normalizedConvId,
        ProviderMessageID: normalizedDetailId,
        Direction: isOutbound ? 'Outbound' : 'Inbound',
        AuthoredBy: authoredBy,
        SenderName: senderName,
        SenderAddress: senderEmail,
        Recipients: recipients,
        Subject: conv.Name ?? 'MJ Collaboration',
        BodyPlainText: detail.Message,
        SentAt: msgTime,
        ReceivedAt: msgTime,
        IsRead: isOutbound,
        HasExplicitReadState: isOutbound,
        SkipDedupeCheck: !existingIds.has(normalizedDetailId),
        CursorTimestampMs: Number.isFinite(cursorMs) ? cursorMs : null,
      });
      existingIds.add(normalizedDetailId);
      staleCachedMessageIds.delete(normalizedDetailId);
      staleThreadProviderIds.delete(normalizedConvId);
    }

    // Revalidate all pending candidate conversation IDs live (BypassCache: true) right before
    // persistence so any scope transition during sync cannot persist restricted rows (#8520 H4).
    const pendingConvIds = new UUIDSet();
    for (const item of syncItems) {
      if (!item.AlreadyPersisted && item.ProviderThreadID) {
        pendingConvIds.Add(item.ProviderThreadID);
      }
    }
    let eligibleSyncItems = syncItems;
    if (pendingConvIds.Size > 0) {
      const revalidation = await VerifyCollaborationConversationScopeBatch(
        ctx.Provider,
        ctx.Principal.ContextUser,
        [...pendingConvIds],
      );
      if (revalidation.Ok === false) {
        throw new InboxChannelError(revalidation.ErrorMessage, 'Disconnected', 'Definite');
      }
      eligibleSyncItems = syncItems.filter(
        (item) => item.AlreadyPersisted || revalidation.AllowedIds.Has(item.ProviderThreadID),
      );
    }

    const verifyItemScopeAtWriteBoundary = async (
      item: NormalizedSyncItem,
    ): Promise<'allow' | 'skip'> => {
      const verdict = await VerifyCollaborationConversationScope(
        ctx.Provider,
        ctx.Principal.ContextUser,
        item.ProviderThreadID,
      );
      if (verdict.Allowed === true) {
        return 'allow';
      }
      if (
        verdict.ReasonCode === 'LOOKUP_FAILED' ||
        verdict.ReasonCode === 'FLS_DENIED' ||
        verdict.ReasonCode === 'IDENTITY_RESOLUTION_FAILED'
      ) {
        throw new InboxChannelError(verdict.ErrorMessage, 'Disconnected', 'Definite');
      }
      return 'skip';
    };

    return PersistNormalizedSyncItems(
      { ...ctx, ChannelDriver: this },
      eligibleSyncItems,
      'MJCollaborationInboxProvider.SyncAccount',
      {
        BeforePersistItem: verifyItemScopeAtWriteBoundary,
        AfterPersistItem: async (item) => {
          const postCheck = await verifyItemScopeAtWriteBoundary(item);
          if (postCheck !== 'allow') {
            throw new InboxChannelError(
              'MJ Collaboration conversation scope changed during sync persistence; write rolled back.',
              'Disconnected',
              'Definite',
            );
          }
        },
      },
    );
  }

  /**
   * Live read-through hydration for `MJCollaboration` (`CachePolicy: 'NoCache'`): enforces both
   * `ApplicationScope = 'Global'` isolation and active caller ownership or approved
   * `MJ: Resource Permissions` on the backing `MJ: Conversations` record before loading
   * `MJ: Conversation Details.Message`. Never writes back to `MJ: Inbox Messages` or `MJ: Inbox Threads`.
   */
  public override async HydrateMessageBodies(
    ctx: InboxChannelProviderContext,
    input: InboxHydrateMessageBodiesInput,
  ): Promise<Map<string, InboxLiveMessageBody>> {
    const out = new Map<string, InboxLiveMessageBody>();
    const conversationId = input.ThreadProviderID?.trim();
    const wantedIds = Array.from(
      new Set(input.ProviderMessageIDs.map((id) => normalizeCollaborationProviderId(id)).filter(Boolean)),
    );
    if (!conversationId || wantedIds.length === 0) {
      return out;
    }
    const authorizedConvId = await this.verifyLiveConversationReadAccess(ctx, conversationId);
    if (!authorizedConvId) {
      return out;
    }
    return this.loadLiveConversationDetailBodies(ctx, authorizedConvId, wantedIds);
  }

  private async verifyLiveConversationReadAccess(
    ctx: InboxChannelProviderContext,
    conversationId: string,
  ): Promise<string | null> {
    const scopeVerdict = await VerifyCollaborationConversationScope(
      ctx.Provider,
      ctx.Principal.ContextUser,
      conversationId,
    );
    if (scopeVerdict.Allowed !== true) {
      return null;
    }
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [convRes, permRes] = await Promise.all([
      rv.RunView<Pick<MJConversationEntity, 'ID' | 'UserID' | 'IsArchived'>>(
        {
          EntityName: 'MJ: Conversations',
          Fields: ['ID', 'UserID', 'IsArchived'],
          ExtraFilter: `ID = '${EscapeSQLString(conversationId)}'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      ),
      rv.RunView<Pick<MJResourcePermissionEntity, 'ResourceRecordID' | 'UserID'>>(
        {
          EntityName: 'MJ: Resource Permissions',
          Fields: ['ResourceRecordID', 'UserID'],
          ExtraFilter:
            `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
            `ResourceRecordID = '${EscapeSQLString(conversationId)}' AND ` +
            `UserID = '${EscapeSQLString(ctx.Principal.UserID)}' AND ` +
            `Type = 'User' AND Status = 'Approved'`,
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      ),
    ]);
    const conv = convRes.Success
      ? convRes.Results.find((c) => c.ID && UUIDsEqual(c.ID, conversationId))
      : undefined;
    if (!conv) {
      return null;
    }
    const isOwner = Boolean(conv.UserID && UUIDsEqual(conv.UserID, ctx.Principal.UserID));
    const hasApprovedGrant = Boolean(
      permRes.Success &&
        permRes.Results.some(
          (p) =>
            p.ResourceRecordID &&
            p.UserID &&
            UUIDsEqual(p.ResourceRecordID, conv.ID) &&
            UUIDsEqual(p.UserID, ctx.Principal.UserID),
        ),
    );
    return isOwner || hasApprovedGrant ? conv.ID : null;
  }

  private async loadLiveConversationDetailBodies(
    ctx: InboxChannelProviderContext,
    conversationId: string,
    wantedIds: ReadonlyArray<string>,
  ): Promise<Map<string, InboxLiveMessageBody>> {
    const out = new Map<string, InboxLiveMessageBody>();
    const wantedSet = new Set(wantedIds);
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    for (const chunk of ChunkValues(wantedIds, INBOX_SQL_IN_CHUNK_SIZE)) {
      const idInList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const detailRes = await rv.RunView<
        Pick<MJConversationDetailEntity, 'ID' | 'ConversationID' | 'Message' | 'HiddenToUser' | 'Status'>
      >(
        {
          EntityName: 'MJ: Conversation Details',
          Fields: ['ID', 'ConversationID', 'Message', 'HiddenToUser', 'Status'],
          ExtraFilter:
            `ConversationID = '${EscapeSQLString(conversationId)}' AND ID IN (${idInList}) AND ` +
            `HiddenToUser = 0 AND Status = 'Complete'`,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!detailRes.Success) {
        return new Map<string, InboxLiveMessageBody>();
      }
      for (const detail of detailRes.Results) {
        if (!detail.ID || !detail.ConversationID || !UUIDsEqual(detail.ConversationID, conversationId)) continue;
        if (detail.HiddenToUser) continue;
        if (detail.Status !== 'Complete' && detail.Status !== undefined && detail.Status !== null) continue;
        const normalizedId = normalizeCollaborationProviderId(detail.ID);
        if (!wantedSet.has(normalizedId)) continue;
        out.set(normalizedId, {
          ProviderMessageID: normalizedId,
          BodyPlainText: NormalizeCanonicalText(detail.Message ?? ''),
          BodyHTML: null,
        });
      }
    }
    return out;
  }

  public override async ValidateOutboundDispatch(
    ctx: InboxChannelProviderContext,
    input: InboxOutboundValidationInput,
  ): Promise<InboxOutboundValidationResult> {
    const base = await super.ValidateOutboundDispatch(ctx, input);
    if (!base.Valid) {
      return base;
    }
    if (input.MessageKind === 'Forward') {
      return {
        Valid: false,
        ErrorMessage: 'MJ Collaboration does not support forwarding messages to another conversation.',
      };
    }
    if (input.Attachments && input.Attachments.length > 0) {
      return {
        Valid: false,
        ErrorMessage: 'MJ Collaboration does not support outbound file attachments.',
      };
    }
    const target = NormalizeCollaborationConversationTarget(input.ThreadProviderID);
    if (target.Kind === 'invalid') {
      return {
        Valid: false,
        ErrorMessage: target.ErrorMessage,
      };
    }
    if (target.Kind === 'persisted') {
      const scopeVerdict = await VerifyCollaborationConversationScope(
        ctx.Provider,
        ctx.Principal.ContextUser,
        target.ConversationId,
      );
      if (scopeVerdict.Allowed === false) {
        return {
          Valid: false,
          ErrorMessage: scopeVerdict.ErrorMessage,
        };
      }
    } else {
      const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
      if (sysRes.Ok === false) {
        return {
          Valid: false,
          ErrorMessage: sysRes.ErrorMessage,
        };
      }
      if (IsSystemOwnedUserId(ctx.Principal.UserID, sysRes.SystemUserIds)) {
        return {
          Valid: false,
          ErrorMessage:
            'System-owned accounts cannot create MJ Collaboration conversations through Unified Inbox.',
        };
      }
    }
    return { Valid: true };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.MessageKind === 'Forward') {
      throw new InboxChannelError(
        'MJ Collaboration does not support forwarding messages to another conversation.',
        'Disconnected',
        'Definite',
      );
    }
    if (input.Attachments && input.Attachments.length > 0) {
      throw new InboxChannelError(
        'MJ Collaboration does not support outbound file attachments.',
        'Disconnected',
        'Definite',
      );
    }
    const dispatchTarget = NormalizeCollaborationConversationTarget(input.ThreadProviderID);
    if (dispatchTarget.Kind === 'invalid') {
      throw new InboxChannelError(dispatchTarget.ErrorMessage, 'Disconnected', 'Definite');
    }
    const normalizedTargetConversationId =
      dispatchTarget.Kind === 'persisted' ? dispatchTarget.ConversationId : null;
    const executeWriteBoundary = async (): Promise<InboxDispatchReceipt> => {
      // R5-H6 + R4-M1: Perform recipient-user resolution INSIDE the transaction/write boundary!
      const recipientUsers: Array<Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>> = [];
      const requestedEmailsToResolve = [
        ...input.Recipients.map((r) => r.Address.trim()),
        ...(input.ExplicitAddedRecipients ?? []).map((r) => r.Address.trim()),
      ].filter(Boolean);
      if (requestedEmailsToResolve.length > 0) {
        const lookupRes = await this.loadUsersByEmailsComplete(ctx, requestedEmailsToResolve);
        if (lookupRes.Ok === false) {
          throw new InboxChannelError(lookupRes.ErrorMessage, 'Disconnected', 'Definite');
        }
        const unreachable: string[] = [];
        for (const r of input.Recipients) {
          const match = lookupRes.ActiveByEmail.get(r.Address.trim().toLowerCase());
          if (!match) {
            unreachable.push(r.Address.trim());
          } else {
            recipientUsers.push(match);
          }
        }
        if (unreachable.length > 0) {
          throw new InboxChannelError(
            `MJ Collaboration cannot deliver to non-MJ or inactive recipient(s): ${unreachable.join(', ')}.`,
            'Disconnected',
            'Definite',
          );
        }
      }

      const selfEmailLower = (ctx.Account.AddressOrHandle ?? ctx.Principal.ContextUser.Email ?? '')
        .trim()
        .toLowerCase();
      const internalDomains = ctx.InternalDomains ?? [];

      const computeBoundaryAudience = async (
        convId: string,
      ): Promise<{
        Conversation: Pick<MJConversationEntity, 'ID' | 'UserID' | 'TypeID'>;
        EffectiveUserIdSet: UUIDSet;
        Audience: InboxRecipient[];
        AudienceHash: string;
      }> => {
        const membership = await this.loadCompleteEffectiveReadership(ctx, convId);
        if (membership.Ok === false) {
          throw new InboxChannelError(membership.ErrorMessage, 'Disconnected', 'Definite');
        }
        const liveUsersRes = await this.loadUsersByIdsComplete(ctx, membership.EffectiveUserIds);
        if (liveUsersRes.Ok === false) {
          throw new InboxChannelError(liveUsersRes.ErrorMessage, 'Disconnected', 'Definite');
        }
        const liveRecipRes = this.buildRecipientsFromCollaborationUsers(
          liveUsersRes.Users,
          ctx,
          selfEmailLower,
          internalDomains,
        );
        if (liveRecipRes.Ok === false) {
          throw new InboxChannelError(liveRecipRes.ErrorMessage, 'Disconnected', 'Definite');
        }
        const liveRecipients = liveRecipRes.Recipients;
        const explicitAdditions = input.ExplicitAddedRecipients ?? [];
        const combined = [...liveRecipients];
        const seenCombined = new Set(liveRecipients.map((r) => r.Address.trim().toLowerCase()));
        for (const addRecip of ClassifyRecipientsServerSide(explicitAdditions, internalDomains)) {
          const key = addRecip.Address.trim().toLowerCase();
          if (!key || (selfEmailLower && key === selfEmailLower) || seenCombined.has(key)) continue;
          seenCombined.add(key);
          combined.push({
            Name: addRecip.Name?.trim() || undefined,
            Address: addRecip.Address.trim(),
            ...(addRecip.ExternalUserID ? { ExternalUserID: addRecip.ExternalUserID } : {}),
            Role: 'To',
            IsExternal: addRecip.IsExternal,
          });
        }
        const nonSelf = combined.filter(
          (r) => !selfEmailLower || r.Address.trim().toLowerCase() !== selfEmailLower,
        );
        const boundaryAudience = nonSelf.length > 0 ? nonSelf : combined;
        return {
          Conversation: membership.Conversation,
          EffectiveUserIdSet: membership.EffectiveUserIdSet,
          Audience: boundaryAudience,
          AudienceHash: ComputeAudienceHash(boundaryAudience, ctx.HmacSecret),
        };
      };

      let conversationId = normalizedTargetConversationId;
      let convOwnerId: string | null = null;
      let isAgentChannel = false;
      let existingMemberIds = new UUIDSet();

      if (conversationId) {
        const boundary = await computeBoundaryAudience(conversationId);
        conversationId = boundary.Conversation.ID;
        convOwnerId = boundary.Conversation.UserID ?? null;
        isAgentChannel = Boolean(
          boundary.Conversation.TypeID &&
            UUIDsEqual(boundary.Conversation.TypeID, BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL),
        );
        existingMemberIds = boundary.EffectiveUserIdSet;

        if (
          input.ExpectedAudienceHash &&
          !VerifyAudienceHash(boundary.Audience, input.ExpectedAudienceHash, ctx.HmacSecret)
        ) {
          throw new InboxAudienceMismatchError(
            'Dispatch blocked: AudienceHash missing or does not match current recipients.',
            boundary.AudienceHash,
          );
        }
      }

      // N-3 + R4-H6 + R5-M1: On an existing conversation when ExplicitAddedRecipients was supplied,
      // ONLY users explicitly requested as new additions may be shared — never silently re-sharing
      // a revoked reader or granting ordinary permissions on an Agent Channel!
      const isConversationOwner =
        !conversationId || Boolean(convOwnerId && UUIDsEqual(convOwnerId, ctx.Principal.UserID));
      const explicitAdditionEmails =
        conversationId && (input.ExplicitAddedRecipients !== undefined || Boolean(input.ExpectedAudienceHash))
          ? new Set((input.ExplicitAddedRecipients ?? []).map((r) => r.Address.trim().toLowerCase()))
          : null;
      const recipientsToShare: Array<Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'>> = [];
      for (const recipient of recipientUsers) {
        if (UUIDsEqual(recipient.ID, ctx.Principal.UserID)) continue;
        if (convOwnerId && UUIDsEqual(recipient.ID, convOwnerId)) continue;
        if (existingMemberIds.Has(recipient.ID)) continue;
        if (
          explicitAdditionEmails !== null &&
          !explicitAdditionEmails.has((recipient.Email ?? '').trim().toLowerCase())
        ) {
          throw new InboxAudienceMismatchError(
            'Dispatch blocked: AudienceHash missing or does not match current recipients.',
          );
        }
        if (isAgentChannel) {
          throw new InboxChannelError(
            `Cannot add new recipient '${recipient.Email}' to an Agent Channel conversation via resource permissions.`,
            'Disconnected',
            'Definite',
          );
        }
        if (!isConversationOwner) {
          throw new InboxChannelError(
            `Only the conversation owner can add new recipient '${recipient.Email}' to this MJ Collaboration conversation.`,
            'Disconnected',
            'Definite',
          );
        }
        recipientsToShare.push(recipient);
      }

      if (!conversationId) {
        const sysRes = await ResolveKnownSystemUserIds(ctx.Provider);
        if (sysRes.Ok === false) {
          throw new InboxChannelError(sysRes.ErrorMessage, 'Disconnected', 'Definite');
        }
        if (IsSystemOwnedUserId(ctx.Principal.UserID, sysRes.SystemUserIds)) {
          throw new InboxChannelError(
            'System-owned accounts cannot create MJ Collaboration conversations through Unified Inbox.',
            'Disconnected',
            'Definite',
          );
        }
        const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.Principal.ContextUser);
        conv.UserID = ctx.Principal.UserID;
        conv.Name = input.Subject || 'Inbox Collaboration';
        conv.IsArchived = false;
        conv.ApplicationScope = 'Global';
        conv.ApplicationID = null;
        if (!(await conv.Save())) {
          throw new InboxChannelError(
            `Failed to create MJ Collaboration conversation: ${conv.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            'Disconnected',
            'Definite',
          );
        }
        conversationId = conv.ID;
        convOwnerId = ctx.Principal.UserID;
      }

      // R5-H6: Pre-allocate entity objects BEFORE final membership re-verification so any
      // concurrent permission mutation during entity acquisition is caught with ZERO writes!
      const permEntitiesToSave: Array<{ Entity: MJResourcePermissionEntity; Recipient: Pick<MJUserEntity, 'ID' | 'Email' | 'IsActive'> }> = [];
      for (const recipient of recipientsToShare) {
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
        permEntitiesToSave.push({ Entity: perm, Recipient: recipient });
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
      detail.Status = 'Complete';

      // Final pre-save scope, membership & added-recipient identity verification immediately before any write (R5-H6 + R6-7)!
      if (normalizedTargetConversationId && input.ExpectedAudienceHash) {
        if (recipientsToShare.length > 0) {
          const recheckAdded = await this.loadUsersByIdsComplete(
            ctx,
            recipientsToShare.map((r) => r.ID),
          );
          if (recheckAdded.Ok === false) {
            throw new InboxChannelError(recheckAdded.ErrorMessage, 'Disconnected', 'Definite');
          }
          const recheckedById = new UUIDMap<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'IsActive'>>();
          for (const u of recheckAdded.Users) {
            recheckedById.Set(u.ID, u);
          }
          for (const target of recipientsToShare) {
            const liveUser = recheckedById.Get(target.ID);
            if (
              !liveUser ||
              liveUser.IsActive === false ||
              (liveUser.Email ?? '').trim().toLowerCase() !== (target.Email ?? '').trim().toLowerCase()
            ) {
              throw new InboxAudienceMismatchError(
                'Dispatch blocked: AudienceHash missing or does not match current recipients.',
              );
            }
          }
        }
        const finalBoundary = await computeBoundaryAudience(conversationId);
        if (!VerifyAudienceHash(finalBoundary.Audience, input.ExpectedAudienceHash, ctx.HmacSecret)) {
          throw new InboxAudienceMismatchError(
            'Dispatch blocked: AudienceHash missing or does not match current recipients.',
            finalBoundary.AudienceHash,
          );
        }
      } else if (normalizedTargetConversationId) {
        const preSaveScope = await VerifyCollaborationConversationScope(
          ctx.Provider,
          ctx.Principal.ContextUser,
          conversationId,
        );
        if (preSaveScope.Allowed === false) {
          throw new InboxChannelError(preSaveScope.ErrorMessage, 'Disconnected', 'Definite');
        }
      }

      for (const { Entity: perm, Recipient: recipient } of permEntitiesToSave) {
        if (!(await perm.Save())) {
          throw new InboxChannelError(
            `Failed to share MJ Collaboration conversation with '${recipient.Email}': ${perm.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            'Disconnected',
            'Definite',
          );
        }
        existingMemberIds.Add(recipient.ID);
      }

      if (!(await detail.Save())) {
        throw new InboxChannelError(
          `Failed to dispatch MJ Collaboration message: ${detail.LatestResult?.CompleteMessage ?? 'unknown error'}`,
          'Disconnected',
          'Definite',
        );
      }

      // Inside a real DB transaction, perform a post-save verification before commit so any
      // concurrent permission or ApplicationScope change rolls back the entire transaction atomically (R5-H6).
      if (isTransactional && normalizedTargetConversationId) {
        if (input.ExpectedAudienceHash) {
          const postSaveBoundary = await computeBoundaryAudience(conversationId);
          if (!VerifyAudienceHash(postSaveBoundary.Audience, input.ExpectedAudienceHash, ctx.HmacSecret)) {
            throw new InboxAudienceMismatchError(
              'Dispatch blocked: AudienceHash missing or does not match current recipients.',
              postSaveBoundary.AudienceHash,
            );
          }
        } else {
          const postSaveScope = await VerifyCollaborationConversationScope(
            ctx.Provider,
            ctx.Principal.ContextUser,
            conversationId,
          );
          if (postSaveScope.Allowed === false) {
            throw new InboxChannelError(postSaveScope.ErrorMessage, 'Disconnected', 'Definite');
          }
        }
      }

      return {
        ProviderMessageID: normalizeCollaborationProviderId(detail.ID),
        ProviderThreadID: normalizeCollaborationProviderId(conversationId),
        SentAt: new Date().toISOString(),
      };
    };

    const txProvider = ctx.Provider as Partial<Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>>;
    const isTransactional = Boolean(
      txProvider.SupportsEntityTransactions && typeof txProvider.BeginEntityTransaction === 'function',
    );
    const runLocked = async (): Promise<InboxDispatchReceipt> =>
      isTransactional
        ? RunInEntityTransaction(
            ctx.Provider as IMetadataProvider & Required<Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>>,
            executeWriteBoundary,
          )
        : executeWriteBoundary();

    return normalizedTargetConversationId
      ? withCollaborationConversationLock(normalizedTargetConversationId, runLocked)
      : runLocked();
  }
}

@RegisterClass(BaseInboxChannelProvider, 'SharedMailbox')
export class SharedMailboxInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'SharedMailbox';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Mail',
    ConversationModel: 'email-threaded',
    SupportedReplyModes: ['reply', 'reply-all', 'forward'],
    SupportsRecipientEditing: true,
    SupportsSubjectEditing: true,
    ReactionPalette: [],
    SupportsQuoteReply: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: true },
    SupportsDraftSync: true,
    SupportsAttachments: true,
    SupportsOutboundAttachments: true,
    MaxAttachmentSizeBytes: DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
    MaxAttachmentCount: DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
    SupportsCalendar: false,
    SupportsSharedMailbox: true,
    EditableMessages: false,
    PushTransport: 'Webhook',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 180,
    DeletionSemantics: 'ProbeConfirmed',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    // Microsoft Graph has no public /setReaction or /unsetReaction API on Outlook Mail messages.
    SupportsReactions: false,
    ReactionCapabilities: { ...UNSUPPORTED_REACTION_CAPABILITIES },
    SupportsSourceTags: true,
    SupportsSourceCorrelationMetadata: true,
    SupportsSnoozeFolderMirror: false,
    SupportsArchive: true,
    SupportsDelete: true,
    SupportsTrash: true,
    SupportsRestoreFromTrash: true,
    SupportsEmptyTrash: true,
  };

  public override GetReactionCapabilities(_channelType: InboxChannelType): InboxReactionCapabilities {
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return graphToggleOutlookEmailReaction(ctx, this, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return graphToggleOutlookEmailReaction(ctx, this, input, 'remove');
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, false);
    const receivedAfter = ResolveEffectiveSyncReceivedAfter(
      ctx.Account.SyncCursorJSON,
      ctx.Account.SyncPolicyJSON,
      forceFullSync,
      ctx.MaxSyncLookbackDays,
    );
    const includedFolders = ParseAccountIncludedFolders(ctx.Account.SyncPolicyJSON);
    const fetched = await fetchOutlookMessagesWithReactionExpandFallback(
      driver,
      credentials,
      mailbox,
      receivedAfter,
      { Email: mailbox, ReturnAsPlainText: true, UseImmutableId: true },
      SYNC_PAGE_SIZE,
      GRAPH_SYNC_EXCLUDED_FOLDERS,
      includedFolders,
      ctx.Account.DisplayLabel || mailbox,
      true,
    );
    const targetSharedMailbox = ctx.Account.AddressOrHandle?.trim() || mailbox?.trim() || '';
    const sharedMessagesBase = targetSharedMailbox
      ? `${GRAPH_V1_BASE_URL}/users/${encodeURIComponent(targetSharedMailbox)}/messages`
      : undefined;
    const attachmentsByMessageId = await fetchOutlookMessageAttachmentsBatch(
      driver,
      credentials,
      mailbox,
      fetched.Messages,
      fetched.SourceMetadataByMessageId,
      sharedMessagesBase,
    );
    const meetingInvitesByMessageId = await fetchOutlookMeetingInvitesBatch(
      ctx,
      driver,
      credentials,
      mailbox,
      fetched.Messages,
      fetched.SourceMetadataByMessageId,
      attachmentsByMessageId,
    );
    const sentFolderIds = await resolveSentFolderIdsForMailSync(
      driver,
      credentials,
      mailbox,
      fetched.SourceMetadataByMessageId,
    );
    const result = await persistFetchedMessages(
      { ...ctx, ChannelDriver: this },
      fetched.Messages,
      fetched.SourceMetadataByMessageId,
      attachmentsByMessageId,
      Boolean(fetched.ReactionsSynced),
      sentFolderIds,
      meetingInvitesByMessageId,
    );
    const alreadyCheckedIds = new Set<string>(
      fetched.Messages
        .map((m) => m.ExternalSystemRecordID?.trim())
        .filter((id): id is string => Boolean(id)),
    );
    const readReconcile = await reconcileOutlookReadStateChanges(ctx, receivedAfter, alreadyCheckedIds);
    let optionalRateLimited = readReconcile.RateLimited;
    let optionalReauthRequired = readReconcile.ReauthRequired;
    let optionalRetryAfterSeconds = readReconcile.RetryAfterSeconds;
    let optionalErrorMessage = readReconcile.ErrorMessage;

    if (!optionalRateLimited && !optionalReauthRequired && !ctx.AbortSignal?.aborted) {
      const backfill = await BackfillMissingOutlookAttachmentsForAccount(ctx, driver, credentials, mailbox, alreadyCheckedIds);
      if (backfill.RateLimited) {
        optionalRateLimited = true;
      }
      if (backfill.ReauthRequired) {
        optionalReauthRequired = true;
      }
      if (backfill.RetryAfterSeconds !== undefined) {
        optionalRetryAfterSeconds =
          optionalRetryAfterSeconds === undefined
            ? backfill.RetryAfterSeconds
            : Math.max(optionalRetryAfterSeconds, backfill.RetryAfterSeconds);
      }
      if (backfill.ErrorMessage && !optionalErrorMessage) {
        optionalErrorMessage = backfill.ErrorMessage;
      }
    }

    const combinedRetryAfter =
      result.RetryAfterSeconds !== undefined && optionalRetryAfterSeconds !== undefined
        ? Math.max(result.RetryAfterSeconds, optionalRetryAfterSeconds)
        : (result.RetryAfterSeconds ?? optionalRetryAfterSeconds);
    const combinedErrorHealth: MJInboxAccountEntity['HealthStatus'] | undefined =
      result.ErrorHealthStatus === 'Reauth Required' || optionalReauthRequired
        ? 'Reauth Required'
        : result.ErrorHealthStatus === 'Throttled' || optionalRateLimited
          ? 'Throttled'
          : result.ErrorHealthStatus;
    const combinedErrorMessage =
      result.ErrorMessage && optionalErrorMessage
        ? `${result.ErrorMessage} | ${optionalErrorMessage}`
        : (result.ErrorMessage ?? optionalErrorMessage);

    return {
      ...result,
      ...(combinedErrorMessage ? { ErrorMessage: combinedErrorMessage } : {}),
      ...(combinedErrorHealth ? { ErrorHealthStatus: combinedErrorHealth } : {}),
      ...(combinedRetryAfter !== undefined ? { RetryAfterSeconds: combinedRetryAfter } : {}),
    };
  }

  public override async GetAttachmentContent(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    return outlookGetAttachmentContent(ctx, input);
  }

  public override async GetAttachmentThumbnail(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    return outlookGetAttachmentThumbnail(ctx, input);
  }

  public override async ResolveInlineAttachmentByContentID(
    ctx: InboxChannelProviderContext,
    input: { ProviderMessageID: string; ContentID: string },
  ): Promise<InboxAttachmentContentResult> {
    return outlookResolveInlineAttachmentByContentID(ctx, input);
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { driver, credentials, mailbox } = await resolveGraphProviderAndCredentials(ctx, true);
    return dispatchViaCommunicationProvider(driver, credentials, mailbox, input, {
      UseImmutableId: true,
      UseDraftSend: true,
    });
  }

  public override async ListAccountFolders(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxAccountFolderInfo[]> {
    return graphListAccountFolders(ctx);
  }

  public override async ApplyAction(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    return graphApplyAction(ctx, input);
  }

  public override async ListDeletedItems(
    ctx: InboxChannelProviderContext,
    options?: { Limit?: number },
  ): Promise<InboxListDeletedItemsProviderResult> {
    return graphListDeletedItems(ctx, this, options?.Limit);
  }

  public override async EmptyTrash(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxEmptyTrashProviderResult> {
    return graphEmptyTrash(ctx);
  }

  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return OUTLOOK_DECLARED_ACTIONS;
  }

  public override async ExecuteProviderAction(
    ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    return graphExecuteOutlookProviderAction(ctx, this, input);
  }

  public override async GetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxGetSourceTagsInput,
  ): Promise<InboxGetSourceTagsResult> {
    return graphGetSourceTags(ctx, input);
  }

  public override async SetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxSetSourceTagsInput,
  ): Promise<InboxSetSourceTagsResult> {
    return graphSetSourceTags(ctx, input);
  }

  public override async WriteSourceCorrelationMetadata(
    ctx: InboxChannelProviderContext,
    input: InboxSourceCorrelationInput,
  ): Promise<InboxSourceCorrelationResult> {
    return graphWriteSourceCorrelationMetadata(ctx, input);
  }

  public override async RespondToCalendarEvent(
    ctx: InboxChannelProviderContext,
    input: InboxCalendarRsvpInput,
  ): Promise<InboxCalendarRsvpResult> {
    return graphRespondToOutlookCalendarEvent(ctx, input);
  }

  public override async SearchDirectoryRecipients(
    ctx: InboxChannelProviderContext,
    query: string,
    limit: number,
  ): Promise<InboxDirectoryRecipientResult[]> {
    return graphSearchDirectoryRecipients(ctx, query, limit);
  }
}

/** Declarative deterministic in-memory actions for {@link LocalJsonMultiSourceInboxProvider}. */
export const LOCAL_JSON_DECLARED_ACTIONS: ReadonlyArray<ProviderActionDescriptor> = [
  {
    ActionKey: 'local.moveToFolder',
    DisplayName: 'Move to Folder',
    Description: 'Move message(s) to a local folder in memory with deterministic UndoToken support.',
    SemanticAlias: 'MoveBucket',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [{ Name: 'folder', Label: 'Destination Folder', Type: 'folder', Required: true }],
  },
  {
    ActionKey: 'local.setFlag',
    DisplayName: 'Flag for Follow-Up',
    Description: 'Flag or clear follow-up status on local fixture message(s).',
    SemanticAlias: 'FlagForFollowUp',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'flagStatus',
        Label: 'Flag Status',
        Type: 'enum',
        Required: true,
        Options: [
          { Value: 'flagged', Label: 'Flagged' },
          { Value: 'complete', Label: 'Complete' },
          { Value: 'notFlagged', Label: 'Clear Flag' },
        ],
      },
      { Name: 'dueDateIso', Label: 'Due Date (ISO-8601)', Type: 'date', Required: false },
    ],
  },
  {
    ActionKey: 'local.setCategories',
    DisplayName: 'Sync Categories',
    Description: 'Add, remove, or replace source categories on local fixture message(s).',
    SemanticAlias: 'SyncCategory',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      { Name: 'categories', Label: 'Categories', Type: 'label', Required: true },
      {
        Name: 'mode',
        Label: 'Update Mode',
        Type: 'enum',
        Required: false,
        Options: [
          { Value: 'add', Label: 'Add' },
          { Value: 'remove', Label: 'Remove' },
          { Value: 'replace', Label: 'Replace' },
        ],
      },
    ],
  },
  {
    ActionKey: 'local.addReaction',
    DisplayName: 'Add Emoji Reaction',
    Description: 'Toggle an emoji reaction on local fixture message(s).',
    SemanticAlias: 'React',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      { Name: 'reactionType', Label: 'Reaction', Type: 'string', Required: true },
      {
        Name: 'action',
        Label: 'Action',
        Type: 'enum',
        Required: false,
        Options: [
          { Value: 'add', Label: 'Add' },
          { Value: 'remove', Label: 'Remove' },
        ],
      },
    ],
  },
];

@RegisterClass(BaseInboxChannelProvider, 'LocalJsonMultiSource')
export class LocalJsonMultiSourceInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'LocalJsonMultiSource';
  private readonly overrideMockDir?: string;

  /**
   * Optional constructor-injected fixture directory strictly for isolated test registries.
   * Production instances use the zero-argument constructor and read ONLY `MJ_MOCK_COMM_DIR`.
   */
  constructor(overrideMockDir?: string) {
    super();
    const trimmed = overrideMockDir?.trim();
    this.overrideMockDir = trimmed && trimmed.length > 0 ? trimmed : undefined;
  }
  public readonly Capabilities: InboxChannelCapabilities = {
    ...BuildLocalJsonSourceCapabilities('Email'),
    SupportsReactions: false,
    ReactionCapabilities: { ...UNSUPPORTED_REACTION_CAPABILITIES },
    SupportsSourceTags: true,
    SupportsSourceCorrelationMetadata: true,
    SupportsSnoozeFolderMirror: true,
  };

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Slack' || channelType === 'Collaboration') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        QuickReactions: [...DEFAULT_UNRESTRICTED_QUICK_EMOJIS],
        SupportsRemove: true,
      };
    }
    if (channelType === 'Teams') {
      return {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        QuickReactions: [...TEAMS_QUICK_REACTIONS],
        SupportsRemove: true,
      };
    }
    return { ...UNSUPPORTED_REACTION_CAPABILITIES };
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleLocalReaction(ctx, input, 'add');
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    return this.toggleLocalReaction(ctx, input, 'remove');
  }

  private toggleLocalReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
    action: 'add' | 'remove',
  ): InboxToggleReactionResult {
    const channelType =
      input.ChannelType ??
      DeriveSourceChannelKindFromProviderThreadId(input.ThreadProviderID) ??
      'Email';
    const caps = this.GetReactionCapabilities(channelType);
    const validation = ValidateReactionAgainstCapabilities(caps, input.Emoji || input.ReactionType || '', action);
    if (validation.Valid === false) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: validation.ErrorMessage,
      };
    }
    const metaKey = this.buildLocalMetaKey(ctx.Account.ID, input.ProviderMessageID);
    const existing = this.localReactionsByKey.get(metaKey) ?? [];
    const next =
      action === 'remove'
        ? existing.filter((r) => r !== validation.CanonicalEmoji)
        : existing.includes(validation.CanonicalEmoji)
          ? existing
          : [...existing, validation.CanonicalEmoji];
    this.localReactionsByKey.set(metaKey, next);
    return { Success: true, PropagatedToSource: true };
  }
  private readonly overlayDrivers = new Map<string, LocalJsonCommunicationProvider>();
  private readonly sourceTagsByKey = new Map<string, string[]>();
  private readonly sourceCorrelationByKey = new Map<
    string,
    { MJThreadID: string; MJMessageID?: string; MJRecordUrl?: string }
  >();
  private readonly localFolderByKey = new Map<string, string>();
  private readonly localFlagByKey = new Map<string, { FlagStatus: string; DueDateIso: string | null }>();
  private readonly localReactionsByKey = new Map<string, string[]>();

  /**
   * Optional provider-level hook to empty locally tracked deleted Email items in fixture mode.
   */
  public override async EmptyTrash(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxEmptyTrashProviderResult> {
    const { mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const prefix = `${mailbox.toLowerCase()}::`;
    let deletedCount = 0;
    for (const [key, folder] of this.localFolderByKey.entries()) {
      if (key.startsWith(prefix) && folder === 'Deleted Items') {
        this.localFolderByKey.delete(key);
        deletedCount++;
      }
    }
    return { Success: true, PropagatedToSource: true, DeletedCount: deletedCount };
  }

  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return LOCAL_JSON_DECLARED_ACTIONS;
  }

  public override async ExecuteProviderAction(
    ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
      (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
    );
    if (realIds.length === 0) {
      return { Success: true, PropagatedToSource: false };
    }
    const key = input.ActionKey.trim().toLowerCase();
    if (key === 'local.movetofolder') {
      const folder =
        (typeof input.Params?.['folder'] === 'string' ? input.Params['folder'].trim() : '') ||
        (typeof input.Params?.['destinationId'] === 'string' ? input.Params['destinationId'].trim() : '') ||
        (typeof input.Params?.['destinationFolderId'] === 'string' ? input.Params['destinationFolderId'].trim() : '') ||
        (typeof input.Params?.['folderName'] === 'string' ? input.Params['folderName'].trim() : '');
      if (!folder) {
        return { Success: false, PropagatedToSource: false, ErrorMessage: 'Destination folder is required.' };
      }
      const firstKey = this.buildLocalMetaKey(ctx.Account.ID, realIds[0]!);
      const previousFolder = this.localFolderByKey.get(firstKey) ?? 'Inbox';
      for (const id of realIds) {
        this.localFolderByKey.set(this.buildLocalMetaKey(ctx.Account.ID, id), folder);
      }
      return {
        Success: true,
        PropagatedToSource: true,
        UndoToken: { previousFolder, folder, updatedCount: realIds.length },
      };
    }
    if (key === 'local.setflag') {
      const flagStatus =
        typeof input.Params?.['flagStatus'] === 'string' && input.Params['flagStatus'].trim()
          ? input.Params['flagStatus'].trim()
          : 'flagged';
      const dueDateIso =
        typeof input.Params?.['dueDateIso'] === 'string' && input.Params['dueDateIso'].trim()
          ? input.Params['dueDateIso'].trim()
          : null;
      const firstKey = this.buildLocalMetaKey(ctx.Account.ID, realIds[0]!);
      const previousFlag = this.localFlagByKey.get(firstKey)?.FlagStatus ?? 'notFlagged';
      for (const id of realIds) {
        this.localFlagByKey.set(this.buildLocalMetaKey(ctx.Account.ID, id), {
          FlagStatus: flagStatus,
          DueDateIso: dueDateIso,
        });
      }
      return {
        Success: true,
        PropagatedToSource: true,
        UndoToken: { previousFlagStatus: previousFlag, flagStatus, updatedCount: realIds.length },
      };
    }
    if (key === 'local.setcategories') {
      const categories = extractCategoriesParam(input.Params);
      const rawMode = typeof input.Params?.['mode'] === 'string' ? input.Params['mode'].trim().toLowerCase() : 'add';
      const mode: 'add' | 'remove' | 'replace' =
        rawMode === 'remove' || rawMode === 'replace' ? rawMode : 'add';
      const firstKey = this.buildLocalMetaKey(ctx.Account.ID, realIds[0]!);
      const previousTags = [...(this.sourceTagsByKey.get(firstKey) ?? [])];
      const res = await this.SetSourceTags(ctx, {
        ThreadProviderID: input.ThreadProviderID,
        ProviderMessageIDs: realIds,
        Tags: categories,
        Mode: mode,
      });
      return {
        Success: res.Success,
        PropagatedToSource: res.PropagatedToSource,
        UndoToken: { previousTags: previousTags.join(','), appliedCount: res.UpdatedCount },
        ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
      };
    }
    if (key === 'local.addreaction') {
      const reactionType =
        typeof input.Params?.['reactionType'] === 'string' && input.Params['reactionType'].trim()
          ? input.Params['reactionType'].trim()
          : 'like';
      const rawAction =
        typeof input.Params?.['action'] === 'string' ? input.Params['action'].trim().toLowerCase() : 'add';
      const action: 'add' | 'remove' = rawAction === 'remove' ? 'remove' : 'add';
      for (const id of realIds) {
        const metaKey = this.buildLocalMetaKey(ctx.Account.ID, id);
        const existing = this.localReactionsByKey.get(metaKey) ?? [];
        const next =
          action === 'remove'
            ? existing.filter((r) => r.toLowerCase() !== reactionType.toLowerCase())
            : existing.some((r) => r.toLowerCase() === reactionType.toLowerCase())
              ? existing
              : [...existing, reactionType];
        this.localReactionsByKey.set(metaKey, next);
      }
      return {
        Success: true,
        PropagatedToSource: true,
        UndoToken: { reactionType, inverseAction: action === 'remove' ? 'add' : 'remove' },
      };
    }
    return {
      Success: false,
      PropagatedToSource: false,
      ErrorMessage: `Channel driver '${this.DriverClass}' does not support provider action '${input.ActionKey}'.`,
    };
  }

  /** Read back in-memory provider action state for deterministic testing & demo verification. */
  public GetStoredProviderActionState(
    accountId: string,
    providerMessageId: string,
  ): {
    Folder: string | null;
    Flag: { FlagStatus: string; DueDateIso: string | null } | null;
    Categories: string[];
    Reactions: string[];
  } {
    const key = this.buildLocalMetaKey(accountId, providerMessageId);
    return {
      Folder: this.localFolderByKey.get(key) ?? null,
      Flag: this.localFlagByKey.get(key) ?? null,
      Categories: [...(this.sourceTagsByKey.get(key) ?? [])],
      Reactions: [...(this.localReactionsByKey.get(key) ?? [])],
    };
  }

  private buildLocalMetaKey(accountId: string, providerMessageId: string): string {
    return `${accountId.trim().toLowerCase()}::${providerMessageId.trim()}`;
  }

  public override async GetAttachmentContent(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const isUuid = (val: string): boolean =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
    const idsMatch = (candidate: string | null | undefined, target: string | null | undefined): boolean => {
      const left = (candidate ?? '').trim();
      const right = (target ?? '').trim();
      if (!left || !right) return false;
      return isUuid(left) && isUuid(right) ? UUIDsEqual(left, right) : left === right;
    };
    const msg = state.Messages.find((m) => idsMatch(m.ID, input.ProviderMessageID));
    const matched = msg?.Attachments?.find((a) => idsMatch(a.ID, input.AttachmentID));
    if (!matched || !matched.ContentBase64) {
      return { Success: false, ErrorMessage: 'Attachment content not found in local mailbox fixture.' };
    }
    const contentType = InferAttachmentMimeType(matched.FileName, matched.ContentType);
    const byteLength = Buffer.from(matched.ContentBase64, 'base64').byteLength;
    return {
      Success: true,
      Name: matched.FileName,
      ContentType: contentType,
      Base64Content: matched.ContentBase64,
      SizeBytes: byteLength,
    };
  }

  public override async GetAttachmentThumbnail(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: PersistedInboxAttachmentMetadata;
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    const content = await this.GetAttachmentContent(ctx, input);
    if (!content.Success || !content.Base64Content) {
      return content;
    }
    const decodedBuf = Buffer.from(content.Base64Content, 'base64');
    if (decodedBuf.byteLength === 0 || decodedBuf.byteLength > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
      return { Success: false, ErrorMessage: 'Attachment exceeds thumbnail size limit.' };
    }
    const sniffedMime = SniffSafeRasterImageMime(decodedBuf);
    if (!sniffedMime || !IsSafeAttachmentThumbnailMime(sniffedMime)) {
      return { Success: false, ErrorMessage: 'Attachment bytes are not a valid safe raster image.' };
    }
    return {
      ...content,
      ContentType: sniffedMime,
      SizeBytes: decodedBuf.byteLength,
    };
  }

  public override async GetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxGetSourceTagsInput,
  ): Promise<InboxGetSourceTagsResult> {
    const id = input.ProviderMessageID?.trim();
    if (!id || IsPlaceholderProviderMessageId(id)) {
      return { Success: true, Tags: [] };
    }
    const stored = this.sourceTagsByKey.get(this.buildLocalMetaKey(ctx.Account.ID, id)) ?? [];
    return {
      Success: true,
      Tags: stored.map((Name) => ({ Name })),
    };
  }

  public override async SetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxSetSourceTagsInput,
  ): Promise<InboxSetSourceTagsResult> {
    const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
      (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
    );
    if (realIds.length === 0) {
      return { Success: true, PropagatedToSource: false, AppliedTags: [], UpdatedCount: 0 };
    }
    let lastApplied: string[] = [];
    for (const id of realIds) {
      const key = this.buildLocalMetaKey(ctx.Account.ID, id);
      const existing = this.sourceTagsByKey.get(key) ?? [];
      const merged = ComputeMergedSourceTags(existing, input.Tags, input.Mode);
      this.sourceTagsByKey.set(key, merged);
      lastApplied = merged;
    }
    return {
      Success: true,
      PropagatedToSource: true,
      AppliedTags: lastApplied,
      UpdatedCount: realIds.length,
    };
  }

  public override async WriteSourceCorrelationMetadata(
    ctx: InboxChannelProviderContext,
    input: InboxSourceCorrelationInput,
  ): Promise<InboxSourceCorrelationResult> {
    const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
      (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
    );
    if (realIds.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    for (const id of realIds) {
      const key = this.buildLocalMetaKey(ctx.Account.ID, id);
      this.sourceCorrelationByKey.set(key, {
        MJThreadID: input.MJThreadID,
        ...(input.MJMessageIDs?.[id] ? { MJMessageID: input.MJMessageIDs[id] } : {}),
        ...(input.MJRecordUrl ? { MJRecordUrl: input.MJRecordUrl } : {}),
      });
    }
    return {
      Success: true,
      PropagatedToSource: true,
      UpdatedCount: realIds.length,
    };
  }

  /** Read back stamped correlation metadata stored in-memory for a local message (primarily for deterministic verification). */
  public GetStoredSourceCorrelation(
    accountId: string,
    providerMessageId: string,
  ): { MJThreadID: string; MJMessageID?: string; MJRecordUrl?: string } | null {
    return this.sourceCorrelationByKey.get(this.buildLocalMetaKey(accountId, providerMessageId)) ?? null;
  }

  /**
   * Return accurate per-source {@link InboxChannelCapabilities} across all 4 virtual sources
   * (`Email`, `Calendar`, `Slack`, `Teams`).
   */
  public GetCapabilitiesForSource(source: LocalJsonVirtualSourceKind): InboxChannelCapabilities {
    return BuildLocalJsonSourceCapabilities(source);
  }

  /**
   * Clear cached in-memory overlay drivers (useful between hermetic test runs).
   */
  public ResetOverlays(): void {
    this.overlayDrivers.clear();
    this.sourceTagsByKey.clear();
    this.sourceCorrelationByKey.clear();
    this.localFolderByKey.clear();
    this.localFlagByKey.clear();
    this.localReactionsByKey.clear();
  }

  private resolveLocalDriver(channelType: MJInboxChannelTypeEntity, account: MJInboxAccountEntity): {
    driver: LocalJsonCommunicationProvider;
    credentials: LocalJsonCommunicationCredentials;
    mailbox: string;
    enabledSources: ReadonlySet<LocalJsonVirtualSourceKind>;
  } {
    if (!channelType.IsActive) {
      throw new InboxChannelError(
        `Channel type '${channelType.Name}' is inactive in this deployment.`,
        'Disconnected',
        'Definite',
      );
    }
    if (!account.IsActive) {
      throw new InboxChannelError(
        `Inbox account '${account.DisplayLabel}' is inactive.`,
        'Disconnected',
        'Definite',
      );
    }
    // Security (N-2): NEVER read mockDir from user-writable SyncPolicyJSON.
    // Only server environment configuration (or an isolated constructor-injected test path) may enable LocalJsonMultiSource.
    const configuredDir = this.overrideMockDir ?? process.env[MJ_MOCK_COMM_DIR_ENV]?.trim();
    if (!configuredDir) {
      throw new InboxChannelError(
        `LocalJsonMultiSource requires the server ${MJ_MOCK_COMM_DIR_ENV} environment variable (account SyncPolicyJSON.mockDir is ignored).`,
        'Disconnected',
        'Definite',
      );
    }
    const mailbox = account.AddressOrHandle?.trim();
    if (!mailbox || /[\\/]|\.\./.test(mailbox)) {
      throw new InboxChannelError(
        `Account '${account.DisplayLabel}' has a missing or invalid AddressOrHandle for LocalJsonMultiSource.`,
        'Disconnected',
        'Definite',
      );
    }

    const policy = ParseSafeLocalJsonSyncPolicy(account.SyncPolicyJSON, configuredDir);
    const credentials: LocalJsonCommunicationCredentials = {
      mockDir: configuredDir,
      PersistWrites: policy.PersistWrites,
      ...(policy.FixtureFilePath ? { FixtureFilePath: policy.FixtureFilePath } : {}),
    };

    if (!policy.PersistWrites) {
      const cacheKey = `${configuredDir}::${policy.FixtureFilePath ?? mailbox.toLowerCase()}`;
      let driver = this.overlayDrivers.get(cacheKey);
      if (!driver) {
        driver = new LocalJsonCommunicationProvider(configuredDir, {
          PersistWrites: false,
          FixtureFilePath: policy.FixtureFilePath ?? undefined,
        });
        this.overlayDrivers.set(cacheKey, driver);
      }
      return { driver, credentials, mailbox, enabledSources: policy.EnabledSources };
    }

    const driver = new LocalJsonCommunicationProvider(configuredDir, {
      PersistWrites: true,
      FixtureFilePath: policy.FixtureFilePath ?? undefined,
    });
    return { driver, credentials, mailbox, enabledSources: policy.EnabledSources };
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    _forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { driver, credentials, mailbox, enabledSources } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const allItems = CollectLocalJsonMultiSourceItems(
      state,
      mailbox,
      ctx.InternalDomains ?? [],
      enabledSources,
    );
    if (allItems.length === 0) {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: clearPendingRetryCursor(ctx.Account.SyncCursorJSON),
        NewMessageIDs: [],
      };
    }

    // Batch-fetch already-synced ProviderMessageIDs + read state so incremental syncs ingest ONLY
    // newly appended items while still reconciling provider read/unread state changes cleanly.
    const isNoCache = IsInboxNoCachePolicy(
      ResolveEffectiveInboxCachePolicy({ ChannelType: ctx.ChannelType, Driver: this }),
    );
    const existingByProviderId = await this.loadExistingProviderMessages(ctx, isNoCache);
    const readStateUpdates: InboxMessageReadStateUpdate[] = [];
    const syncItems: NormalizedSyncItem[] = allItems.map((item) => {
      const existing = existingByProviderId.get(item.ProviderMessageID);
      if (existing && !existing.NeedsNoCacheScrub) {
        if (item.Direction !== 'Outbound' && existing.IsRead !== Boolean(item.IsRead)) {
          readStateUpdates.push({
            ProviderMessageID: item.ProviderMessageID,
            IsRead: Boolean(item.IsRead),
          });
        }
        return {
          ProviderThreadID: item.ProviderThreadID,
          ProviderMessageID: item.ProviderMessageID,
          SourceChannelKind: item.SourceChannelKind,
          Direction: item.Direction,
          Recipients: [],
          Subject: item.Subject,
          BodyPlainText: '',
          CursorTimestampMs: item.CursorTimestampMs,
          AlreadyPersisted: true,
        };
      }
      existingByProviderId.set(item.ProviderMessageID, {
        IsRead: Boolean(item.IsRead),
        NeedsNoCacheScrub: false,
      });
      return {
        ProviderThreadID: item.ProviderThreadID,
        ProviderMessageID: item.ProviderMessageID,
        InternetMessageID: item.InternetMessageID,
        SourceChannelKind: item.SourceChannelKind,
        Direction: item.Direction,
        SenderName: item.SenderName,
        SenderAddress: item.SenderAddress,
        Recipients: item.Recipients,
        Subject: item.Subject,
        BodyPlainText: item.BodyPlainText,
        BodyHTML: item.BodyHTML,
        ...(item.Attachments && item.Attachments.length > 0 ? { Attachments: item.Attachments } : {}),
        SentAt: item.SentAt,
        ReceivedAt: item.ReceivedAt,
        IsRead: item.IsRead,
        HasExplicitReadState: true,
        IsArchived: item.IsArchived,
        OutboundVerified: item.Direction === 'Outbound',
        ExtraMetadata: item.ExtraMetadata,
        SourceTags: ComputeMergedSourceTags(
          this.sourceTagsByKey.get(this.buildLocalMetaKey(ctx.Account.ID, item.ProviderMessageID)) ?? [],
          item.SourceTags ?? [],
          'add',
        ),
        SkipDedupeCheck: !existing,
        CursorTimestampMs: item.CursorTimestampMs,
      };
    });

    const persisted = await PersistNormalizedSyncItems(
      { ...ctx, ChannelDriver: this },
      syncItems,
      'LocalJsonMultiSourceInboxProvider.SyncAccount',
    );
    if (readStateUpdates.length > 0) {
      await ReconcileExistingMessagesReadState(ctx, readStateUpdates);
    }
    return persisted;
  }

  public override async HydrateMessageBodies(
    ctx: InboxChannelProviderContext,
    input: InboxHydrateMessageBodiesInput,
  ): Promise<Map<string, InboxLiveMessageBody>> {
    const out = new Map<string, InboxLiveMessageBody>();
    const wanted = new Set(input.ProviderMessageIDs.map((id) => id.trim()).filter(Boolean));
    if (wanted.size === 0) {
      return out;
    }
    const { driver, credentials, mailbox, enabledSources } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const allItems = CollectLocalJsonMultiSourceItems(
      state,
      mailbox,
      ctx.InternalDomains ?? [],
      enabledSources,
    );
    const threadFilter = input.ThreadProviderID?.trim();
    for (const item of allItems) {
      if (!wanted.has(item.ProviderMessageID)) continue;
      if (threadFilter && item.ProviderThreadID !== threadFilter) continue;
      out.set(item.ProviderMessageID, {
        ProviderMessageID: item.ProviderMessageID,
        BodyPlainText: NormalizeCanonicalText(item.BodyPlainText),
        BodyHTML: item.BodyHTML ?? null,
      });
    }
    return out;
  }

  private async loadExistingProviderMessages(
    ctx: InboxChannelProviderContext,
    checkNoCacheScrub: boolean = false,
  ): Promise<Map<string, { IsRead: boolean; NeedsNoCacheScrub: boolean }>> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
    const lookupUser = isOrgShared
      ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
      : ctx.Principal.ContextUser;
    const fields = checkNoCacheScrub
      ? ['ProviderMessageID', 'ThreadID', 'IsRead', 'BodyPlainText', 'BodyHTML', 'CanonicalDigest', 'MetadataJSON']
      : ['ProviderMessageID', 'IsRead'];
    const [res, staleThreadsRes] = await Promise.all([
      rv.RunView<{
        ProviderMessageID: string;
        ThreadID?: string | null;
        IsRead?: boolean;
        BodyPlainText?: string | null;
        BodyHTML?: string | null;
        CanonicalDigest?: string | null;
        MetadataJSON?: string | null;
      }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: fields,
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}'`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        lookupUser,
      ),
      checkNoCacheScrub
        ? rv.RunView<{ ID: string; Snippet?: string | null; TriageSummary?: string | null }>(
            {
              EntityName: 'MJ: Inbox Threads',
              Fields: ['ID', 'Snippet', 'TriageSummary'],
              ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND (Snippet IS NOT NULL OR TriageSummary IS NOT NULL)`,
              IgnoreMaxRows: true,
              BypassCache: true,
              ResultType: 'simple',
            },
            lookupUser,
          )
        : Promise.resolve({
            Success: true,
            Results: [] as Array<{ ID: string; Snippet?: string | null; TriageSummary?: string | null }>,
            ErrorMessage: '',
          }),
    ]);
    if (!res.Success) {
      throw new InboxChannelError(
        `Failed to load existing Inbox messages for account '${ctx.Account.ID}': ${res.ErrorMessage || 'RunView failed'}`,
        'Disconnected',
        'Definite',
      );
    }
    if (checkNoCacheScrub && !staleThreadsRes.Success) {
      throw new InboxChannelError(
        `Failed to inspect NoCache Inbox threads for account '${ctx.Account.ID}': ${staleThreadsRes.ErrorMessage || 'RunView failed'}`,
        'Disconnected',
        'Definite',
      );
    }
    const staleThreadIds = new UUIDSet();
    if (checkNoCacheScrub) {
      for (const thr of staleThreadsRes.Results) {
        if (thr.ID && (thr.Snippet != null || thr.TriageSummary != null)) {
          staleThreadIds.Add(thr.ID);
        }
      }
    }
    const out = new Map<string, { IsRead: boolean; NeedsNoCacheScrub: boolean }>();
    for (const row of res.Results) {
      if (row.ProviderMessageID) {
        const needsScrub =
          checkNoCacheScrub &&
          (row.BodyPlainText != null ||
            row.BodyHTML != null ||
            row.CanonicalDigest != null ||
            ScrubNoCacheMetadataJsonString(row.MetadataJSON).Changed ||
            Boolean(row.ThreadID && staleThreadIds.Has(row.ThreadID)));
        out.set(row.ProviderMessageID, { IsRead: Boolean(row.IsRead), NeedsNoCacheScrub: needsScrub });
      }
    }
    return out;
  }

  public override async ResolveConversationReplyAudience(
    ctx: InboxChannelProviderContext,
    input: InboxConversationAudienceInput,
  ): Promise<InboxConversationAudienceResult | null> {
    const target = this.resolveConversationScope(input.ThreadProviderID, input.ComposeTarget, input.MessageKind);
    if (!target) {
      return null;
    }

    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const internalDomains = ctx.InternalDomains ?? [];
    const live =
      target.Source === 'Slack'
        ? ResolveLiveSlackChannelAudience(state, target.ConversationID, mailbox, internalDomains)
        : target.Source === 'Teams'
          ? ResolveLiveTeamsChatAudience(state, target.ConversationID, mailbox, internalDomains)
          : ResolveLiveCalendarEventAudience(state, target.ConversationID, mailbox, internalDomains);

    if (!live.Found) {
      const noun = target.Source === 'Calendar' ? 'Calendar event' : `${target.Source} conversation`;
      return {
        Authoritative: true,
        Recipients: [],
        ErrorMessage: `${noun} '${target.ConversationID}' was not found in mailbox '${mailbox}'.`,
      };
    }
    if (live.Recipients.length === 0) {
      const detail =
        target.Source === 'Calendar'
          ? `Calendar event '${target.ConversationID}' has no other organizer or attendees to receive the RSVP response.`
          : `${target.Source} conversation '${target.ConversationID}' has no other participants to receive the message.`;
      return {
        Authoritative: true,
        Recipients: [],
        ErrorMessage: detail,
      };
    }

    const requested = input.RequestedRecipients ?? [];
    if (
      input.Mode !== 'dispatch' &&
      requested.length > 0 &&
      !RecipientAddressSetsEqual(requested, live.Recipients)
    ) {
      const liveSummary = live.Recipients.map((r) => r.Address).join(', ');
      const detail =
        target.Source === 'Calendar'
          ? `Recipient override does not match the live Calendar event audience [${liveSummary}]. Calendar RSVPs are addressed to the event organizer (or attendees when you are the organizer).`
          : `Recipient override does not match the live ${target.Source} conversation audience [${liveSummary}]. Posts to a ${target.Source} conversation are visible to every participant; use Forward to send to a different conversation.`;
      return {
        Authoritative: true,
        Recipients: live.Recipients,
        ErrorMessage: detail,
      };
    }

    return { Authoritative: true, Recipients: live.Recipients };
  }

  public override async ValidateOutboundDispatch(
    ctx: InboxChannelProviderContext,
    input: InboxOutboundValidationInput,
  ): Promise<InboxOutboundValidationResult> {
    const targetConflict = this.checkComposeTargetMatchesThread(input.ComposeTarget, input.ThreadProviderID);
    if (targetConflict) {
      return { Valid: false, ErrorMessage: targetConflict };
    }
    const hasNonEmailCompose = Boolean(input.ComposeTarget && input.ComposeTarget.Source !== 'Email');
    const calEventId = input.ThreadProviderID ? ParseCalendarThreadProviderId(input.ThreadProviderID) : null;
    const slackTarget = input.ThreadProviderID ? ParseSlackThreadProviderId(input.ThreadProviderID) : null;
    const teamsChatId = input.ThreadProviderID ? ParseTeamsThreadProviderId(input.ThreadProviderID) : null;

    if (hasNonEmailCompose && input.CalendarResponse) {
      return {
        Valid: false,
        ErrorMessage: 'CalendarResponse cannot be combined with a Slack or Teams ComposeTarget.',
      };
    }
    if (input.CalendarResponse && !calEventId) {
      return {
        Valid: false,
        ErrorMessage: 'CalendarResponse is only supported on Calendar event threads.',
      };
    }
    if (!hasNonEmailCompose && !calEventId && !slackTarget && !teamsChatId) {
      return super.ValidateOutboundDispatch(ctx, input);
    }
    if (input.Attachments && input.Attachments.length > 0) {
      return {
        Valid: false,
        ErrorMessage: 'Outbound file attachments are only supported for Email messages on this channel.',
      };
    }

    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);

    if (input.ComposeTarget && input.ComposeTarget.Source !== 'Email') {
      return this.validateComposeTarget(state, mailbox, input.ComposeTarget);
    }

    if (input.ThreadProviderID) {
      if (calEventId) {
        return this.validateCalendarDispatch(ctx, state, mailbox, input.ThreadProviderID, calEventId, input);
      }

      if (slackTarget) {
        if (input.MessageKind === 'Forward') {
          const matched = FindMatchingSlackForwardChannel(state, slackTarget.ChannelID, mailbox, input.Recipients);
          if (!matched) {
            const addrList = input.Recipients.map((r) => r.Address).join(', ');
            return {
              Valid: false,
              ErrorMessage: `Cannot forward Slack message: no other Slack channel or DM matches requested recipient(s) [${addrList}] (refusing to post into source channel '${slackTarget.ChannelID}').`,
            };
          }
          return { Valid: true };
        }
        const exists = (state.SlackChannels ?? []).some((c) => UUIDsEqual(c.ID, slackTarget.ChannelID));
        if (!exists) {
          return {
            Valid: false,
            ErrorMessage: `Slack channel '${slackTarget.ChannelID}' was not found in mailbox '${mailbox}'.`,
          };
        }
        return { Valid: true };
      }

      if (teamsChatId) {
        if (input.MessageKind === 'Forward') {
          const matched = FindMatchingTeamsForwardChat(state, teamsChatId, mailbox, input.Recipients);
          if (!matched) {
            const addrList = input.Recipients.map((r) => r.Address).join(', ');
            return {
              Valid: false,
              ErrorMessage: `Cannot forward Teams message: no other Teams chat matches requested recipient(s) [${addrList}] (refusing to post into source chat '${teamsChatId}').`,
            };
          }
          return { Valid: true };
        }
        const exists = (state.TeamsChats ?? []).some((c) => UUIDsEqual(c.ID, teamsChatId));
        if (!exists) {
          return {
            Valid: false,
            ErrorMessage: `Teams chat '${teamsChatId}' was not found in mailbox '${mailbox}'.`,
          };
        }
        return { Valid: true };
      }
    }

    return { Valid: true };
  }

  public override async RespondToCalendarEvent(
    ctx: InboxChannelProviderContext,
    input: InboxCalendarRsvpInput,
  ): Promise<InboxCalendarRsvpResult> {
    const eventId = input.EventID?.trim() || ParseCalendarThreadProviderId(input.ThreadProviderID);
    if (!eventId) {
      return {
        Success: false,
        ErrorMessage: `Thread '${input.ThreadProviderID}' is not a Calendar event thread.`,
      };
    }
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const res = await driver.RespondToCalendarEvent(
      {
        Identifier: mailbox,
        EventID: eventId,
        Response: input.Response,
        Comment: input.Comment,
        SendResponse: true,
      },
      credentials,
    );
    return {
      Success: res.Success,
      EventID: eventId,
      Response: input.Response,
      ErrorMessage: res.ErrorMessage,
    };
  }

  public override async SearchDirectoryRecipients(
    ctx: InboxChannelProviderContext,
    query: string,
    limit: number,
  ): Promise<InboxDirectoryRecipientResult[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    try {
      const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
      const state = driver.LoadOrSeedMailbox(mailbox, credentials);
      const seen = new Set<string>();
      const results: InboxDirectoryRecipientResult[] = [];
      const add = (name: string | null | undefined, addr: string | null | undefined, org: string): void => {
        const email = (addr ?? '').trim();
        const key = email.toLowerCase();
        if (!key || !key.includes('@') || seen.has(key)) return;
        const cleanName = (name ?? '').trim() || email;
        if (!cleanName.toLowerCase().includes(needle) && !key.includes(needle)) return;
        seen.add(key);
        results.push({ ID: `local:${key}`, Name: cleanName, Address: email, Organization: org });
      };
      for (const m of state.Messages ?? []) {
        add(m.FromName, m.From, 'Mailbox');
        for (const to of m.ToRecipients ?? []) add(null, to, 'Mailbox');
        for (const cc of m.CCRecipients ?? []) add(null, cc, 'Mailbox');
      }
      for (const ch of state.SlackChannels ?? []) {
        for (const p of ch.Participants ?? []) add(p.Name ?? p.Handle, p.Email, `#${ch.Name}`);
      }
      for (const chat of state.TeamsChats ?? []) {
        for (const p of chat.Participants ?? []) add(p.Name, p.Email, chat.Topic || 'Teams');
      }
      return results.slice(0, Math.max(1, limit));
    } catch {
      return [];
    }
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const targetConflict = this.checkComposeTargetMatchesThread(input.ComposeTarget, input.ThreadProviderID);
    if (targetConflict) {
      throw new InboxChannelError(targetConflict, 'Disconnected', 'Definite');
    }
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);

    if (input.ThreadProviderID) {
      const calEventId = ParseCalendarThreadProviderId(input.ThreadProviderID);
      if (calEventId) {
        return this.dispatchCalendarMessage(ctx, driver, credentials, mailbox, input.ThreadProviderID, calEventId, input);
      }
      const slackTarget = ParseSlackThreadProviderId(input.ThreadProviderID);
      if (slackTarget) {
        return this.dispatchSlackMessage(ctx, driver, credentials, mailbox, slackTarget.ChannelID, slackTarget.ThreadTs, input);
      }
      const teamsChatId = ParseTeamsThreadProviderId(input.ThreadProviderID);
      if (teamsChatId) {
        return this.dispatchTeamsMessage(ctx, driver, credentials, mailbox, teamsChatId, input);
      }
    }

    if (input.ComposeTarget?.Source === 'Slack') {
      return this.dispatchSlackMessage(
        ctx,
        driver,
        credentials,
        mailbox,
        input.ComposeTarget.ChannelID.trim(),
        input.ComposeTarget.ThreadTs?.trim() || null,
        input,
      );
    }
    if (input.ComposeTarget?.Source === 'Teams') {
      return this.dispatchTeamsMessage(
        ctx,
        driver,
        credentials,
        mailbox,
        input.ComposeTarget.ChatID.trim(),
        input,
      );
    }

    return this.dispatchEmailMessage(driver, credentials, mailbox, input);
  }

  private checkComposeTargetMatchesThread(
    composeTarget: InboxComposeTarget | null | undefined,
    threadProviderId: string | null | undefined,
  ): string | null {
    if (!composeTarget || !threadProviderId) {
      return null;
    }
    if (composeTarget.Source === 'Email') {
      if (
        ParseCalendarThreadProviderId(threadProviderId) ||
        ParseSlackThreadProviderId(threadProviderId) ||
        ParseTeamsThreadProviderId(threadProviderId)
      ) {
        return `Email ComposeTarget cannot dispatch onto non-Email thread '${threadProviderId}'.`;
      }
      return null;
    }
    const expectedThreadId = BuildComposeTargetProviderThreadId(composeTarget);
    if (expectedThreadId && threadProviderId !== expectedThreadId) {
      return `ComposeTarget ('${expectedThreadId}') does not match ThreadProviderID ('${threadProviderId}').`;
    }
    return null;
  }

  private resolveConversationScope(
    threadProviderId: string | null | undefined,
    composeTarget: InboxComposeTarget | null | undefined,
    messageKind: MJInboxMessageEntity['MessageKind'],
  ): { Source: 'Slack' | 'Teams' | 'Calendar'; ConversationID: string } | null {
    if (composeTarget?.Source === 'Slack') {
      return { Source: 'Slack', ConversationID: composeTarget.ChannelID.trim() };
    }
    if (composeTarget?.Source === 'Teams') {
      return { Source: 'Teams', ConversationID: composeTarget.ChatID.trim() };
    }
    if (messageKind === 'Forward' || !threadProviderId) {
      return null;
    }
    const calEventId = ParseCalendarThreadProviderId(threadProviderId);
    if (calEventId) {
      return { Source: 'Calendar', ConversationID: calEventId };
    }
    const slack = ParseSlackThreadProviderId(threadProviderId);
    if (slack) {
      return { Source: 'Slack', ConversationID: slack.ChannelID };
    }
    const teamsChatId = ParseTeamsThreadProviderId(threadProviderId);
    if (teamsChatId) {
      return { Source: 'Teams', ConversationID: teamsChatId };
    }
    return null;
  }

  private validateComposeTarget(
    state: ReturnType<LocalJsonCommunicationProvider['LoadOrSeedMailbox']>,
    mailbox: string,
    target: Exclude<InboxComposeTarget, { Source: 'Email' }>,
  ): InboxOutboundValidationResult {
    if (target.Source === 'Slack') {
      const channelId = target.ChannelID?.trim();
      if (!channelId) {
        return { Valid: false, ErrorMessage: 'Slack compose requires a non-empty ChannelID.' };
      }
      const exists = (state.SlackChannels ?? []).some((c) => UUIDsEqual(c.ID, channelId));
      if (!exists) {
        return { Valid: false, ErrorMessage: `Slack channel '${channelId}' was not found in mailbox '${mailbox}'.` };
      }
      return { Valid: true };
    }
    if (target.Source !== 'Teams') {
      return {
        Valid: false,
        ErrorMessage: `LocalJsonMultiSource does not support ComposeTarget.Source '${target.Source}'.`,
      };
    }
    const chatId = target.ChatID?.trim();
    if (!chatId) {
      return { Valid: false, ErrorMessage: 'Teams compose requires a non-empty ChatID.' };
    }
    const exists = (state.TeamsChats ?? []).some((c) => UUIDsEqual(c.ID, chatId));
    if (!exists) {
      return { Valid: false, ErrorMessage: `Teams chat '${chatId}' was not found in mailbox '${mailbox}'.` };
    }
    return { Valid: true };
  }

  private validateCalendarDispatch(
    ctx: InboxChannelProviderContext,
    state: ReturnType<LocalJsonCommunicationProvider['LoadOrSeedMailbox']>,
    mailbox: string,
    threadProviderId: string,
    eventId: string,
    input: InboxOutboundValidationInput,
  ): InboxOutboundValidationResult {
    const live = ResolveLiveCalendarEventAudience(state, eventId, mailbox, ctx.InternalDomains ?? []);
    if (!live.Found) {
      return {
        Valid: false,
        ErrorMessage: `Calendar event '${eventId}' was not found in mailbox '${mailbox}'.`,
      };
    }
    if (input.MessageKind === 'Forward') {
      return {
        Valid: false,
        ErrorMessage: `Calendar event thread '${threadProviderId}' does not support Forward; compose a new Email message or use Calendar RSVP instead.`,
      };
    }
    if (!input.CalendarResponse) {
      return {
        Valid: false,
        ErrorMessage: `Calendar event thread '${threadProviderId}' requires an explicit CalendarResponse ('Accept' | 'TentativelyAccept' | 'Decline').`,
      };
    }
    if (live.Recipients.length === 0) {
      return {
        Valid: false,
        ErrorMessage: `Calendar event '${eventId}' has no other organizer or attendees to receive the RSVP response.`,
      };
    }
    if (input.Recipients.length === 0 || !RecipientAddressSetsEqual(input.Recipients, live.Recipients)) {
      const liveSummary = live.Recipients.map((r) => r.Address).join(', ');
      return {
        Valid: false,
        ErrorMessage: `Calendar RSVP recipients must match the live event audience [${liveSummary}].`,
      };
    }
    return { Valid: true };
  }

  private async dispatchCalendarMessage(
    ctx: InboxChannelProviderContext,
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    threadProviderId: string,
    eventId: string,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.MessageKind === 'Forward') {
      throw new InboxChannelError(
        `Calendar event thread '${threadProviderId}' does not support Forward.`,
        'Disconnected',
        'Definite',
      );
    }
    if (!input.CalendarResponse) {
      throw new InboxChannelError(
        `Calendar event thread '${threadProviderId}' requires an explicit CalendarResponse ('Accept' | 'TentativelyAccept' | 'Decline').`,
        'Disconnected',
        'Definite',
      );
    }
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const live = ResolveLiveCalendarEventAudience(state, eventId, mailbox, ctx.InternalDomains ?? []);
    if (!live.Found) {
      throw new InboxChannelError(
        `Calendar event '${eventId}' was not found in mailbox '${mailbox}'.`,
        'Disconnected',
        'Definite',
      );
    }
    if (live.Recipients.length === 0 || input.Recipients.length === 0 || !RecipientAddressSetsEqual(input.Recipients, live.Recipients)) {
      throw new InboxChannelError(
        `Calendar RSVP blocked: recipients do not match the live event audience for event '${eventId}'.`,
        'Disconnected',
        'Definite',
      );
    }
    const res = await driver.RespondToCalendarEvent(
      {
        Identifier: mailbox,
        EventID: eventId,
        Response: input.CalendarResponse,
        Comment: input.BodyPlainText,
        SendResponse: true,
      },
      credentials,
    );
    if (!res.Success) {
      const errMsg = res.ErrorMessage || `Calendar RSVP failed for event '${eventId}'.`;
      throw new InboxChannelError(errMsg, 'Disconnected', ClassifyProviderFailureKind(errMsg));
    }
    return {
      ProviderMessageID: `cal-rsvp-${eventId}-${randomUUID()}`,
      ProviderThreadID: threadProviderId,
      SentAt: new Date().toISOString(),
    };
  }

  private dispatchSlackMessage(
    ctx: InboxChannelProviderContext,
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    channelId: string,
    threadTs: string | null,
    input: InboxDispatchInput,
  ): InboxDispatchReceipt {
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    if (input.MessageKind === 'Forward') {
      const targetChannel = FindMatchingSlackForwardChannel(state, channelId, mailbox, input.Recipients);
      if (!targetChannel) {
        const addrList = input.Recipients.map((r) => r.Address).join(', ');
        throw new InboxChannelError(
          `Cannot forward Slack message: no other Slack channel or DM matches requested recipient(s) [${addrList}] (refusing to post into source channel '${channelId}').`,
          'Disconnected',
          'Definite',
        );
      }
      const slackForwardBody = input.BodyHTML?.trim()
        ? RenderInboxHtmlToSlackMrkdwn(input.BodyHTML)
        : RenderInboxMarkdownToSlackMrkdwn(input.BodyPlainText ?? '');
      const posted = driver.PostSlackMessage(
        {
          Identifier: mailbox,
          ChannelID: targetChannel.ID,
          ThreadTs: null,
          SenderEmail: mailbox,
          SenderName: ctx.Principal.ContextUser.Name || mailbox,
          Body: slackForwardBody,
        },
        credentials,
      );
      return {
        ProviderMessageID: `slack-${posted.ID}`,
        ProviderThreadID: `slack-${targetChannel.ID}`,
        SentAt: posted.CreatedAt,
      };
    }

    const live = ResolveLiveSlackChannelAudience(state, channelId, mailbox, ctx.InternalDomains ?? []);
    if (!live.Found) {
      throw new InboxChannelError(`Slack channel '${channelId}' was not found in mailbox '${mailbox}'.`, 'Disconnected', 'Definite');
    }
    if (input.Recipients.length > 0 && !RecipientAddressSetsEqual(input.Recipients, live.Recipients)) {
      throw new InboxChannelError(
        `Slack post blocked: recipients do not match the live participants of channel '${channelId}'.`,
        'Disconnected',
        'Definite',
      );
    }

    const slackBody = input.BodyHTML?.trim()
      ? RenderInboxHtmlToSlackMrkdwn(input.BodyHTML)
      : RenderInboxMarkdownToSlackMrkdwn(input.BodyPlainText ?? '');
    const posted = driver.PostSlackMessage(
      {
        Identifier: mailbox,
        ChannelID: channelId,
        ThreadTs: threadTs,
        SenderEmail: mailbox,
        SenderName: ctx.Principal.ContextUser.Name || mailbox,
        Body: slackBody,
      },
      credentials,
    );
    return {
      ProviderMessageID: `slack-${posted.ID}`,
      ProviderThreadID: threadTs ? `slack-${channelId}::${threadTs}` : `slack-${channelId}`,
      SentAt: posted.CreatedAt,
    };
  }

  private dispatchTeamsMessage(
    ctx: InboxChannelProviderContext,
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    chatId: string,
    input: InboxDispatchInput,
  ): InboxDispatchReceipt {
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    if (input.MessageKind === 'Forward') {
      const targetChat = FindMatchingTeamsForwardChat(state, chatId, mailbox, input.Recipients);
      if (!targetChat) {
        const addrList = input.Recipients.map((r) => r.Address).join(', ');
        throw new InboxChannelError(
          `Cannot forward Teams message: no other Teams chat matches requested recipient(s) [${addrList}] (refusing to post into source chat '${chatId}').`,
          'Disconnected',
          'Definite',
        );
      }
      const resolvedTeamsHtml = input.BodyHTML?.trim()
        ? SanitizeInboxChannelHtml(input.BodyHTML)
        : RenderInboxMarkdownToSafeHtml(input.BodyPlainText ?? '') || undefined;
      const posted = driver.PostTeamsMessage(
        {
          Identifier: mailbox,
          ChatID: targetChat.ID,
          ReplyToMessageID: null,
          SenderEmail: mailbox,
          SenderName: ctx.Principal.ContextUser.Name || mailbox,
          Body: input.BodyPlainText,
          BodyHTML: resolvedTeamsHtml,
        },
        credentials,
      );
      return {
        ProviderMessageID: `teams-${posted.ID}`,
        ProviderThreadID: `teams-${targetChat.ID}`,
        SentAt: posted.CreatedAt,
      };
    }

    const live = ResolveLiveTeamsChatAudience(state, chatId, mailbox, ctx.InternalDomains ?? []);
    if (!live.Found) {
      throw new InboxChannelError(`Teams chat '${chatId}' was not found in mailbox '${mailbox}'.`, 'Disconnected', 'Definite');
    }
    if (input.Recipients.length > 0 && !RecipientAddressSetsEqual(input.Recipients, live.Recipients)) {
      throw new InboxChannelError(
        `Teams post blocked: recipients do not match the live participants of chat '${chatId}'.`,
        'Disconnected',
        'Definite',
      );
    }

    const replyMsgId = input.ReplyToProviderMessageID?.startsWith('teams-')
      ? input.ReplyToProviderMessageID.slice('teams-'.length)
      : null;
    const resolvedTeamsHtml = input.BodyHTML?.trim()
      ? SanitizeInboxChannelHtml(input.BodyHTML)
      : RenderInboxMarkdownToSafeHtml(input.BodyPlainText ?? '') || undefined;
    const posted = driver.PostTeamsMessage(
      {
        Identifier: mailbox,
        ChatID: chatId,
        ReplyToMessageID: replyMsgId,
        SenderEmail: mailbox,
        SenderName: ctx.Principal.ContextUser.Name || mailbox,
        Body: input.BodyPlainText,
        BodyHTML: resolvedTeamsHtml,
      },
      credentials,
    );
    return {
      ProviderMessageID: `teams-${posted.ID}`,
      ProviderThreadID: `teams-${chatId}`,
      SentAt: posted.CreatedAt,
    };
  }

  private async dispatchEmailMessage(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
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
      const errMsg = res.Error || 'LocalJsonMultiSource SendSingleMessage failed.';
      throw new InboxChannelError(errMsg, 'Disconnected', ClassifyProviderFailureKind(errMsg));
    }
    if (res.ProviderMessageID) {
      const after = driver.LoadOrSeedMailbox(mailbox, credentials);
      const created = after.Messages.find((m) => UUIDsEqual(m.ID, res.ProviderMessageID!));
      return {
        ProviderMessageID: res.ProviderMessageID,
        ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
          input.ThreadProviderID,
          created?.ThreadID,
          res.ProviderMessageID,
        ),
        SentAt: created?.SentAt ?? created?.CreatedAt ?? new Date().toISOString(),
      };
    }
    const after = driver.LoadOrSeedMailbox(mailbox, credentials);
    const created = after.Messages.find((m) => !priorIds.has(m.ID));
    if (!created) {
      throw new InboxChannelError(
        'LocalJsonMultiSource SendSingleMessage returned success but no persisted message was found.',
        'Disconnected',
        'Unknown',
      );
    }
    return {
      ProviderMessageID: created.ID,
      ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
        input.ThreadProviderID,
        created.ThreadID,
        created.ID,
      ),
      SentAt: created.SentAt ?? created.CreatedAt,
    };
  }

  public override async ApplyAction(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    const { driver, credentials, mailbox } = this.resolveLocalDriver(ctx.ChannelType, ctx.Account);
    const threadProviderId = input.ThreadProviderID ?? '';

    if (input.SourceChannelKind === 'Slack' || threadProviderId.startsWith('slack-')) {
      return this.applySlackAction(driver, credentials, mailbox, threadProviderId, input);
    }
    if (input.SourceChannelKind === 'Teams' || threadProviderId.startsWith('teams-')) {
      return this.applyTeamsAction(driver, credentials, mailbox, threadProviderId, input);
    }
    if (input.SourceChannelKind === 'Calendar' || threadProviderId.startsWith('cal-')) {
      return this.applyCalendarAction(driver, credentials, mailbox, input);
    }
    return this.applyEmailAction(driver, credentials, mailbox, input);
  }

  private applySlackAction(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    threadProviderId: string,
    input: InboxChannelActionInput,
  ): InboxChannelActionResult {
    const parsed = ParseSlackThreadProviderId(threadProviderId);
    if (!parsed) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const messageIds = input.ProviderMessageIDs.map((id) =>
      (id.startsWith('slack-') ? id.slice('slack-'.length) : id).trim(),
    ).filter(Boolean);
    if (messageIds.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    if (input.Action === 'MarkRead' || input.Action === 'MarkUnread') {
      const res = driver.MarkSlackChannelRead(
        {
          Identifier: mailbox,
          ChannelID: parsed.ChannelID,
          ThreadTs: parsed.ThreadTs,
          LastReadTs: input.CursorTimestamp ?? undefined,
          IsRead: input.Action === 'MarkRead',
          MessageIDs: messageIds,
        },
        credentials,
      );
      return {
        Success: res.Success,
        PropagatedToSource: res.Success && res.UpdatedCount > 0,
        UpdatedCount: res.UpdatedCount,
      };
    }
    if (input.Action === 'Archive' || input.Action === 'Reopen') {
      const res = driver.ArchiveSlackChannel(
        {
          Identifier: mailbox,
          ChannelID: parsed.ChannelID,
          ThreadTs: parsed.ThreadTs,
          IsArchived: input.Action === 'Archive',
          MessageIDs: messageIds,
        },
        credentials,
      );
      return {
        Success: res.Success,
        PropagatedToSource: res.Success && res.UpdatedCount > 0,
        UpdatedCount: res.UpdatedCount,
      };
    }
    if (input.Action === 'Snooze') {
      const res = driver.SnoozeSlackChannel(
        {
          Identifier: mailbox,
          ChannelID: parsed.ChannelID,
          ThreadTs: parsed.ThreadTs,
          SnoozedUntil: input.SnoozedUntil?.toISOString() ?? null,
          MessageIDs: messageIds,
        },
        credentials,
      );
      return {
        Success: res.Success,
        PropagatedToSource: res.Success && res.UpdatedCount > 0,
        UpdatedCount: res.UpdatedCount,
      };
    }
    return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
  }

  private applyTeamsAction(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    threadProviderId: string,
    input: InboxChannelActionInput,
  ): InboxChannelActionResult {
    const chatId = ParseTeamsThreadProviderId(threadProviderId);
    if (!chatId) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const messageIds = input.ProviderMessageIDs.map((id) =>
      (id.startsWith('teams-') ? id.slice('teams-'.length) : id).trim(),
    ).filter(Boolean);
    if (messageIds.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    if (input.Action === 'MarkRead' || input.Action === 'MarkUnread') {
      const res = driver.MarkTeamsChatRead(
        {
          Identifier: mailbox,
          ChatID: chatId,
          LastReadAt: input.CursorTimestamp ?? undefined,
          IsRead: input.Action === 'MarkRead',
          MessageIDs: messageIds,
        },
        credentials,
      );
      return { Success: res.Success, PropagatedToSource: res.Success && res.UpdatedCount > 0, UpdatedCount: res.UpdatedCount };
    }
    if (input.Action === 'Archive' || input.Action === 'Reopen') {
      const res = driver.ArchiveTeamsChat(
        {
          Identifier: mailbox,
          ChatID: chatId,
          IsArchived: input.Action === 'Archive',
          MessageIDs: messageIds,
        },
        credentials,
      );
      return { Success: res.Success, PropagatedToSource: res.Success && res.UpdatedCount > 0, UpdatedCount: res.UpdatedCount };
    }
    if (input.Action === 'Snooze') {
      const res = driver.SnoozeTeamsChat(
        {
          Identifier: mailbox,
          ChatID: chatId,
          SnoozedUntil: input.SnoozedUntil?.toISOString() ?? null,
          MessageIDs: messageIds,
        },
        credentials,
      );
      return { Success: res.Success, PropagatedToSource: res.Success && res.UpdatedCount > 0, UpdatedCount: res.UpdatedCount };
    }
    return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
  }

  private applyCalendarAction(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    input: InboxChannelActionInput,
  ): InboxChannelActionResult {
    const eventIds = input.ProviderMessageIDs.map((id) => (id.startsWith('cal-') ? id.slice(4) : id)).filter(Boolean);
    if (eventIds.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const patch = this.buildCalendarActionPatch(input);
    if (!patch) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const res = driver.MarkCalendarEventState(
      {
        Identifier: mailbox,
        EventIDs: eventIds,
        ...patch,
      },
      credentials,
    );
    return {
      Success: res.Success,
      PropagatedToSource: res.Success && res.UpdatedCount > 0,
      UpdatedCount: res.UpdatedCount,
    };
  }

  private buildCalendarActionPatch(
    input: InboxChannelActionInput,
  ): { IsRead?: boolean; IsArchived?: boolean; SnoozedUntil?: string | null } | null {
    switch (input.Action) {
      case 'MarkRead':
        return { IsRead: true };
      case 'MarkUnread':
        return { IsRead: false };
      case 'Archive':
        return { IsArchived: true, SnoozedUntil: null };
      case 'Reopen':
        return { IsArchived: false, SnoozedUntil: null };
      case 'Snooze':
        return { IsArchived: false, SnoozedUntil: input.SnoozedUntil?.toISOString() ?? null };
      default:
        return null;
    }
  }

  private async applyEmailAction(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    const ids = [...input.ProviderMessageIDs].filter(Boolean);
    if (ids.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const contextData = { Email: mailbox };
    switch (input.Action) {
      case 'MarkRead':
      case 'MarkUnread': {
        const res = await driver.MarkAsRead({ MessageIDs: ids, IsRead: input.Action === 'MarkRead', ContextData: contextData }, credentials);
        return { Success: res.Success, PropagatedToSource: res.Success && (res.UpdatedCount ?? 0) > 0, UpdatedCount: res.UpdatedCount, ErrorMessage: res.ErrorMessage };
      }
      case 'Archive': {
        const res = await driver.ArchiveMessage({ MessageIDs: ids, ContextData: contextData }, credentials);
        if (res.Success) {
          driver.SnoozeMessages({ MessageIDs: ids, SnoozedUntil: null, ContextData: contextData }, credentials);
        }
        const clearedOutcomes: InboxSnoozeMirrorOutcome[] = (input.SnoozeMirrorTargets ?? [])
          .filter((t) => Boolean(t.ExistingMirror))
          .map((t) => ({ MessageID: t.MessageID, Action: 'cleared', Mirror: null }));
        return {
          Success: res.Success,
          PropagatedToSource: res.Success && (res.ArchivedCount ?? 0) > 0,
          UpdatedCount: res.ArchivedCount,
          ...(clearedOutcomes.length > 0 && res.Success ? { SnoozeMirrorOutcomes: clearedOutcomes } : {}),
          ErrorMessage: res.ErrorMessage,
        };
      }
      case 'Reopen': {
        return this.reopenEmailMessages(
          driver,
          credentials,
          mailbox,
          ids,
          contextData,
          input.SnoozeMirrorTargets,
          Boolean(input.IsUnsnoozeOnly),
        );
      }
      case 'Snooze': {
        const res = driver.SnoozeMessages({ MessageIDs: ids, SnoozedUntil: input.SnoozedUntil?.toISOString() ?? null, ContextData: contextData }, credentials);
        if (!input.MirrorSnoozeFolder) {
          return { Success: res.Success, PropagatedToSource: res.Success && res.UpdatedCount > 0, UpdatedCount: res.UpdatedCount };
        }
        const mirrorOutcomes = await this.mirrorLocalJsonSnoozedMessages(
          driver,
          credentials,
          mailbox,
          contextData,
          input.SnoozeMirrorTargets ?? [],
        );
        const mirroredCount = mirrorOutcomes.filter((o) => o.Action === 'mirrored').length;
        return {
          Success: res.Success,
          PropagatedToSource: (res.Success && res.UpdatedCount > 0) || mirroredCount > 0,
          UpdatedCount: Math.max(res.UpdatedCount, mirroredCount),
          ...(mirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: mirrorOutcomes } : {}),
        };
      }
      case 'Star':
      case 'Unstar': {
        const res = driver.SetMessageStarred({ MessageIDs: ids, IsStarred: input.Action === 'Star', ContextData: contextData }, credentials);
        return { Success: res.Success, PropagatedToSource: res.Success && res.UpdatedCount > 0, UpdatedCount: res.UpdatedCount };
      }
      case 'Delete':
      case 'Restore':
      case 'PermanentDelete': {
        for (const id of ids) {
          const key = `${mailbox.toLowerCase()}::${id}`;
          if (input.Action === 'Delete') {
            this.localFolderByKey.set(key, 'Deleted Items');
          } else if (input.Action === 'Restore') {
            this.localFolderByKey.set(key, 'Inbox');
          } else {
            this.localFolderByKey.delete(key);
          }
        }
        return { Success: true, PropagatedToSource: true, UpdatedCount: ids.length };
      }
      default:
        return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
  }

  private async mirrorLocalJsonSnoozedMessages(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    contextData: { Email: string },
    targets: ReadonlyArray<InboxSnoozeMirrorTarget>,
  ): Promise<InboxSnoozeMirrorOutcome[]> {
    const eligible = targets.filter(
      (t) => t.Direction !== 'Outbound' && (!t.ExistingMirror || GetSnoozeMirrorState(t.ExistingMirror) !== 'mirrored'),
    );
    if (eligible.length === 0) {
      return [];
    }
    await driver.CreateFolder(
      { FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME, IfNotExists: true, ContextData: contextData },
      credentials,
    );
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const folderByMsgId = new Map<string, string>();
    for (const msg of state.Messages) {
      if (msg.ID) folderByMsgId.set(msg.ID, msg.Folder?.trim() || 'Inbox');
    }
    const nowIso = new Date().toISOString();
    const outcomes: InboxSnoozeMirrorOutcome[] = [];
    for (const target of eligible) {
      const msgId = target.ProviderMessageID.trim();
      const liveFolder = folderByMsgId.get(msgId);
      if (!liveFolder) {
        outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
        continue;
      }
      const lowerLive = liveFolder.toLowerCase();
      if (lowerLive === INBOX_SNOOZE_MIRROR_FOLDER_NAME.toLowerCase()) {
        if (target.IsRecoveryRetry && target.ExistingMirror && GetSnoozeMirrorState(target.ExistingMirror) === 'pending_mirror') {
          const orig = target.ExistingMirror.OriginalFolderID?.trim() || 'Inbox';
          outcomes.push({
            MessageID: target.MessageID,
            Action: 'mirrored',
            Mirror: {
              Provider: 'LocalJsonMultiSource',
              FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
              MirroredFolderID: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
              OriginalFolderID: orig.toLowerCase() === INBOX_SNOOZE_MIRROR_FOLDER_NAME.toLowerCase() ? 'Inbox' : orig,
              MirroredMessageID: msgId,
              OriginalMessageID: msgId,
              MirroredAt: target.ExistingMirror.MirroredAt || nowIso,
              State: 'mirrored',
              ...(target.Generation || target.ExistingMirror.Generation
                ? { Generation: target.Generation ?? target.ExistingMirror.Generation }
                : {}),
            },
          });
        } else {
          outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
        }
        continue;
      }
      if (lowerLive === 'sent' || lowerLive === 'trash' || lowerLive === 'spam' || lowerLive === 'drafts') {
        outcomes.push({ MessageID: target.MessageID, Action: 'skipped' });
        continue;
      }
      const moveRes = await driver.MoveMessage(
        { MessageIDs: [msgId], DestinationFolderID: INBOX_SNOOZE_MIRROR_FOLDER_NAME, ContextData: contextData },
        credentials,
      );
      if (moveRes.Success) {
        outcomes.push({
          MessageID: target.MessageID,
          Action: 'mirrored',
          Mirror: {
            Provider: 'LocalJsonMultiSource',
            FolderName: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
            MirroredFolderID: INBOX_SNOOZE_MIRROR_FOLDER_NAME,
            OriginalFolderID: liveFolder,
            MirroredMessageID: msgId,
            OriginalMessageID: msgId,
            MirroredAt: nowIso,
            State: 'mirrored',
            ...(target.Generation ? { Generation: target.Generation } : {}),
          },
        });
      } else {
        outcomes.push({
          MessageID: target.MessageID,
          Action: 'failed',
          ErrorMessage: moveRes.ErrorMessage,
        });
      }
    }
    return outcomes;
  }

  private async reopenEmailMessages(
    driver: LocalJsonCommunicationProvider,
    credentials: LocalJsonCommunicationCredentials,
    mailbox: string,
    ids: ReadonlyArray<string>,
    contextData: { Email: string },
    snoozeMirrorTargets?: ReadonlyArray<InboxSnoozeMirrorTarget>,
    isUnsnoozeOnly: boolean = false,
  ): Promise<InboxChannelActionResult> {
    const state = driver.LoadOrSeedMailbox(mailbox, credentials);
    const idSet = new Set<string>(ids);
    const mirrorByProviderId = new Map<string, InboxSnoozeMirrorTarget>();
    for (const target of snoozeMirrorTargets ?? []) {
      if (target.ExistingMirror) {
        mirrorByProviderId.set(target.ProviderMessageID.trim(), target);
      }
    }
    const inboundByDest = new Map<string, string[]>();
    const outboundIds: string[] = [];
    const restoredOutcomes: InboxSnoozeMirrorOutcome[] = [];
    const seenMirrorProviderIds = new Set<string>();

    for (const msg of state.Messages) {
      const mirrorTarget = mirrorByProviderId.get(msg.ID);
      if (isUnsnoozeOnly && !mirrorTarget) continue;
      if (!isUnsnoozeOnly && !idSet.has(msg.ID) && !mirrorTarget) continue;

      if (mirrorTarget) {
        seenMirrorProviderIds.add(msg.ID);
      }

      if (msg.Direction === 'Outbound') {
        if (!isUnsnoozeOnly) {
          outboundIds.push(msg.ID);
        }
        continue;
      }

      if (mirrorTarget?.ExistingMirror) {
        const currentFolder = (msg.Folder?.trim() || '').toLowerCase();
        if (currentFolder !== INBOX_SNOOZE_MIRROR_FOLDER_NAME.toLowerCase()) {
          // User already moved message out of MJ Snoozed externally; respect external location.
          restoredOutcomes.push({ MessageID: mirrorTarget.MessageID, Action: 'cleared', Mirror: null });
          continue;
        }
      }

      const rawDest = mirrorTarget?.ExistingMirror?.OriginalFolderID?.trim() || 'Inbox';
      const dest =
        rawDest.toLowerCase() === INBOX_SNOOZE_MIRROR_FOLDER_NAME.toLowerCase() ? 'Inbox' : rawDest;
      const list = inboundByDest.get(dest) ?? [];
      list.push(msg.ID);
      inboundByDest.set(dest, list);
    }

    // Any mirrored target whose message no longer exists in mailbox is cleanly cleared.
    for (const [providerId, mt] of mirrorByProviderId.entries()) {
      if (!seenMirrorProviderIds.has(providerId)) {
        restoredOutcomes.push({ MessageID: mt.MessageID, Action: 'cleared', Mirror: null });
      }
    }

    let movedCount = 0;
    for (const [destFolder, destIds] of inboundByDest.entries()) {
      let inRes = await driver.MoveMessage(
        { MessageIDs: destIds, DestinationFolderID: destFolder, ContextData: contextData },
        credentials,
      );
      if (!inRes.Success && destFolder.toLowerCase() !== 'inbox') {
        inRes = await driver.MoveMessage(
          { MessageIDs: destIds, DestinationFolderID: 'Inbox', ContextData: contextData },
          credentials,
        );
      }
      if (!inRes.Success) {
        return { Success: false, PropagatedToSource: false, UpdatedCount: movedCount, ErrorMessage: inRes.ErrorMessage };
      }
      movedCount += inRes.MovedCount ?? 0;
      for (const mid of destIds) {
        const mt = mirrorByProviderId.get(mid);
        if (mt) {
          restoredOutcomes.push({ MessageID: mt.MessageID, Action: 'restored', Mirror: null });
        }
      }
    }
    if (!isUnsnoozeOnly && outboundIds.length > 0) {
      const outRes = await driver.MoveMessage(
        { MessageIDs: outboundIds, DestinationFolderID: 'Sent', ContextData: contextData },
        credentials,
      );
      if (!outRes.Success) {
        return { Success: false, PropagatedToSource: false, UpdatedCount: movedCount, ErrorMessage: outRes.ErrorMessage };
      }
      movedCount += outRes.MovedCount ?? 0;
    }

    const allIds = Array.from(new Set<string>([...ids, ...Array.from(inboundByDest.values()).flat(), ...outboundIds]));
    const snoozeCleared =
      allIds.length > 0
        ? driver.SnoozeMessages({ MessageIDs: allIds, SnoozedUntil: null, ContextData: contextData }, credentials)
        : { UpdatedCount: 0 };
    const updatedCount = Math.max(movedCount, snoozeCleared.UpdatedCount, restoredOutcomes.length);
    return {
      Success: true,
      PropagatedToSource: updatedCount > 0,
      UpdatedCount: updatedCount,
      ...(restoredOutcomes.length > 0 ? { SnoozeMirrorOutcomes: restoredOutcomes } : {}),
    };
  }
}

async function loadUsersByIds(
  ctx: InboxChannelProviderContext,
  userIds: ReadonlyArray<string>,
): Promise<UUIDMap<Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>> {
  const out = new UUIDMap<Pick<MJUserEntity, 'ID' | 'Name' | 'Email'>>();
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
      if (u.ID) out.Set(u.ID, u);
    }
  }
  return out;
}

function sortMessagesChronologically(messages: ReadonlyArray<GetMessageMessage>): GetMessageMessage[] {
  return messages
    .map((raw, index) => {
      const rawTime = raw.ReceivedAt ?? raw.SentAt ?? raw.CreatedAt;
      const ms = rawTime != null ? new Date(rawTime).getTime() : Number.NaN;
      return { raw, index, ms: Number.isFinite(ms) ? ms : null };
    })
    .sort((a, b) => {
      if (a.ms !== null && b.ms !== null) {
        return a.ms !== b.ms ? a.ms - b.ms : a.index - b.index;
      }
      if (a.ms !== null) return -1;
      if (b.ms !== null) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.raw);
}

export interface NormalizedSyncItem {
  ProviderThreadID: string;
  ProviderMessageID: string;
  InternetMessageID?: string | null;
  InReplyTo?: string | null;
  References?: ReadonlyArray<string> | null;
  SourceChannelKind?: MJInboxMessageEntity['SourceChannelKind'];
  Direction: MJInboxMessageEntity['Direction'];
  AuthoredBy?: MJInboxMessageEntity['AuthoredBy'];
  SenderName?: string | null;
  SenderAddress?: string | null;
  Recipients: InboxRecipient[];
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
  Attachments?: ReadonlyArray<PersistedInboxAttachmentMetadata>;
  SentAt?: Date | null;
  ReceivedAt?: Date | null;
  IsRead?: boolean;
  HasExplicitReadState?: boolean;
  GoogleChatSpaceReadWatermarkIso?: string | null;
  GoogleChatThreadReadWatermarkIso?: string | null;
  IsArchived?: boolean;
  /** When true, persists the synced item's thread directly in `Status = 'Trash'` (Deleted view). */
  IsDeleted?: boolean;
  OutboundVerified?: boolean;
  TrustState?: MJInboxMessageEntity['TrustState'];
  SanitizerStatus?: MJInboxMessageEntity['SanitizerStatus'];
  SanitizerSummaryJSON?: MJInboxMessageEntity['SanitizerSummaryJSON'];
  RuleEvaluationJSON?: MJInboxMessageEntity['RuleEvaluationJSON'];
  AuthoritativeIsExternal?: boolean;
  ExtraMetadata?: Record<string, unknown>;
  SourceTags?: string[];
  SkipDedupeCheck?: boolean;
  CursorTimestampMs: number | null;
  AlreadyPersisted?: boolean;
}

/** Max base conversation IDs queried per SQL batch when hydrating existing email thread branches. */
const EMAIL_BRANCH_DB_LOOKUP_BATCH_SIZE = 20; // keeps SQL IN/OR predicate compact across SQL Server and PostgreSQL

function isEmailSyncItemForBranching(
  ctx: InboxChannelProviderContext,
  item: NormalizedSyncItem,
): boolean {
  const effectiveKind = item.SourceChannelKind ?? DeriveSourceChannelKind(ctx.ChannelType);
  if (effectiveKind !== 'Email') {
    return false;
  }
  const tid = item.ProviderThreadID.trim();
  if (!tid || tid.startsWith('teams-') || tid.startsWith('slack-') || tid.startsWith('cal-')) {
    return false;
  }
  return true;
}

function hydrateBranchStateFromMessages(
  thread: { ID: string; ProviderThreadID: string; Subject?: string | null },
  messages: ReadonlyArray<{
    SenderAddress?: string | null;
    RecipientsJSON?: string | null;
    Subject?: string | null;
    MetadataJSON?: string | null;
  }>,
): EmailThreadBranchState {
  const cohortSet = new Set<string>();
  const messageIds = new Set<string>();
  let isForwardBranch = IsEmailThreadBranchId(thread.ProviderThreadID);

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const recipients = parseStoredRecipients(m.RecipientsJSON);
    for (const addr of ComputeCanonicalParticipantCohort(m.SenderAddress, recipients)) {
      cohortSet.add(addr);
    }
    const rfcId = NormalizeEmailMessageIdToken(readInternetMessageIdFromMetadata(m.MetadataJSON));
    if (rfcId) {
      messageIds.add(rfcId);
    }
    if (i === 0 && IsExplicitForwardSubject(m.Subject)) {
      isForwardBranch = true;
    }
  }
  if (messages.length === 0 && IsExplicitForwardSubject(thread.Subject)) {
    isForwardBranch = true;
  }

  return {
    ProviderThreadID: thread.ProviderThreadID,
    BaseConversationID: StripEmailThreadBranchSuffix(thread.ProviderThreadID),
    Cohort: [...cohortSet].sort(),
    MessageIDs: messageIds,
    IsForwardBranch: isForwardBranch,
  };
}

async function loadExistingEmailBranchesByBaseId(
  ctx: InboxChannelProviderContext,
  baseConversationIds: ReadonlyArray<string>,
): Promise<{
  BranchesByBaseId: Map<string, EmailThreadBranchState[]>;
  PersistedThreadIdByProviderMsgId: Map<string, string>;
}> {
  const branchesByBaseId = new Map<string, EmailThreadBranchState[]>();
  const persistedThreadIdByProviderMsgId = new Map<string, string>();
  if (baseConversationIds.length === 0) {
    return { BranchesByBaseId: branchesByBaseId, PersistedThreadIdByProviderMsgId: persistedThreadIdByProviderMsgId };
  }

  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
  const lookupUser = isOrgShared
    ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
    : ctx.Principal.ContextUser;
  const targetBaseSet = new Set(baseConversationIds);
  const matchingThreads: Array<{ ID: string; ProviderThreadID: string; Subject?: string | null }> = [];

  for (let i = 0; i < baseConversationIds.length; i += EMAIL_BRANCH_DB_LOOKUP_BATCH_SIZE) {
    const chunk = baseConversationIds.slice(i, i + EMAIL_BRANCH_DB_LOOKUP_BATCH_SIZE);
    const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const likeClauses = chunk.map(
      (id) =>
        `ProviderThreadID LIKE '${EscapeSQLString(escapeSqlLikePattern(id))}${EMAIL_THREAD_BRANCH_SEPARATOR}%' ESCAPE '\\'`,
    );
    const threadRes = await rv.RunView<{ ID: string; ProviderThreadID: string; Subject?: string | null }>(
      {
        EntityName: 'MJ: Inbox Threads',
        Fields: ['ID', 'ProviderThreadID', 'Subject'],
        ExtraFilter:
          `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ` +
          `(ProviderThreadID IN (${inList}) OR ${likeClauses.join(' OR ')})`,
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (!threadRes.Success || threadRes.Results.length === 0) {
      continue;
    }
    for (const row of threadRes.Results) {
      if (!row.ProviderThreadID) continue;
      const baseId = StripEmailThreadBranchSuffix(row.ProviderThreadID);
      if (targetBaseSet.has(baseId)) {
        matchingThreads.push(row);
      }
    }
  }

  if (matchingThreads.length === 0) {
    return { BranchesByBaseId: branchesByBaseId, PersistedThreadIdByProviderMsgId: persistedThreadIdByProviderMsgId };
  }

  const threadById = new UUIDMap<{ ID: string; ProviderThreadID: string; Subject?: string | null }>();
  const messagesByThreadId = new UUIDMap<
    Array<{
      ThreadID: string;
      ProviderMessageID?: string | null;
      SenderAddress?: string | null;
      RecipientsJSON?: string | null;
      Subject?: string | null;
      MetadataJSON?: string | null;
    }>
  >();
  for (const t of matchingThreads) {
    threadById.Set(t.ID, t);
    messagesByThreadId.Set(t.ID, []);
  }

  const threadIds = matchingThreads.map((t) => t.ID);
  for (let i = 0; i < threadIds.length; i += EMAIL_BRANCH_DB_LOOKUP_BATCH_SIZE) {
    const chunk = threadIds.slice(i, i + EMAIL_BRANCH_DB_LOOKUP_BATCH_SIZE);
    const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const msgRes = await rv.RunView<{
      ThreadID: string;
      ProviderMessageID?: string | null;
      SenderAddress?: string | null;
      RecipientsJSON?: string | null;
      Subject?: string | null;
      MetadataJSON?: string | null;
    }>(
      {
        EntityName: 'MJ: Inbox Messages',
        Fields: ['ThreadID', 'ProviderMessageID', 'SenderAddress', 'RecipientsJSON', 'Subject', 'MetadataJSON'],
        ExtraFilter: `ThreadID IN (${inList})`,
        OrderBy: 'ReceivedAt ASC, __mj_CreatedAt ASC',
        ResultType: 'simple',
      },
      lookupUser,
    );
    if (!msgRes.Success || msgRes.Results.length === 0) {
      continue;
    }
    for (const msgRow of msgRes.Results) {
      const bucket = messagesByThreadId.Get(msgRow.ThreadID);
      if (bucket) {
        bucket.push(msgRow);
      }
      const thr = threadById.Get(msgRow.ThreadID);
      if (thr && msgRow.ProviderMessageID) {
        persistedThreadIdByProviderMsgId.set(msgRow.ProviderMessageID, thr.ProviderThreadID);
      }
    }
  }

  for (const thr of matchingThreads) {
    const baseId = StripEmailThreadBranchSuffix(thr.ProviderThreadID);
    const state = hydrateBranchStateFromMessages(thr, messagesByThreadId.Get(thr.ID) ?? []);
    const list = branchesByBaseId.get(baseId) ?? [];
    list.push(state);
    branchesByBaseId.set(baseId, list);
  }

  return { BranchesByBaseId: branchesByBaseId, PersistedThreadIdByProviderMsgId: persistedThreadIdByProviderMsgId };
}

async function resolveEmailBranchThreadIdsForSyncItems(
  ctx: InboxChannelProviderContext,
  items: ReadonlyArray<NormalizedSyncItem>,
): Promise<Map<number, string>> {
  const resolvedByIndex = new Map<number, string>();
  const emailIndices: number[] = [];
  const baseIds = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.AlreadyPersisted || !isEmailSyncItemForBranching(ctx, item)) {
      continue;
    }
    emailIndices.push(i);
    const baseId = StripEmailThreadBranchSuffix(item.ProviderThreadID);
    if (baseId) {
      baseIds.add(baseId);
    }
  }

  if (emailIndices.length === 0) {
    return resolvedByIndex;
  }

  const { BranchesByBaseId, PersistedThreadIdByProviderMsgId } = await loadExistingEmailBranchesByBaseId(
    ctx,
    [...baseIds],
  );

  const pendingIndices: number[] = [];
  const pendingInputs = [];
  for (const idx of emailIndices) {
    const item = items[idx];
    const existingThreadId = PersistedThreadIdByProviderMsgId.get(item.ProviderMessageID);
    if (existingThreadId) {
      resolvedByIndex.set(idx, existingThreadId);
      continue;
    }
    pendingIndices.push(idx);
    pendingInputs.push({
      BaseConversationID: StripEmailThreadBranchSuffix(item.ProviderThreadID),
      Subject: item.Subject,
      SenderAddress: item.SenderAddress,
      Recipients: item.Recipients,
      InternetMessageID: item.InternetMessageID,
      InReplyTo: item.InReplyTo,
      References: item.References,
    });
  }

  const partitioned = PartitionEmailSyncBatchBranches(pendingInputs, BranchesByBaseId);
  for (let i = 0; i < pendingIndices.length; i++) {
    resolvedByIndex.set(pendingIndices[i], partitioned[i].ProviderThreadID);
  }
  return resolvedByIndex;
}

/**
 * Shared persistence-and-cursor engine used by mail providers (`persistFetchedMessages`) and
 * `MJCollaborationInboxProvider.SyncAccount`.
 *
 * On per-message persistence failure, records the error and continues persisting subsequent
 * items so one bad message never permanently blocks newer mail, while holding or rewinding
 * the incremental cursor strictly before the earliest failed message's timestamp so dedupe
 * handles re-fetch and retries succeed on the next incremental sync.
 */
/** Optional write-boundary hooks for {@link PersistNormalizedSyncItems}. */
export interface PersistNormalizedSyncItemsOptions {
  /** Invoked inside the per-item persistence transaction before writing; return `'skip'` to drop ineligible items. */
  BeforePersistItem?: (item: NormalizedSyncItem) => Promise<'allow' | 'skip'>;
  /** Invoked inside the per-item transaction after writing and before commit when transactions are supported. */
  AfterPersistItem?: (item: NormalizedSyncItem) => Promise<void>;
}

export async function PersistNormalizedSyncItems(
  ctx: InboxChannelProviderContext,
  items: ReadonlyArray<NormalizedSyncItem>,
  logContext: string,
  options?: PersistNormalizedSyncItemsOptions,
): Promise<InboxChannelSyncResult> {
  let syncedThreads = 0;
  let syncedMessages = 0;
  const newMessageIds: string[] = [];
  const sourceTagsByMessageId: Record<string, string[]> = {};
  const wokenSnoozedThreadIds: string[] = [];
  const wokenSnoozedThreadIdSet = new UUIDSet();
  const handledTimestampsMs: number[] = [];
  let earliestFailedMs: number | null = null;
  let hasFailedWithoutTimestamp = false;
  const errorMessages: string[] = [];
  let errorHealthStatus: MJInboxAccountEntity['HealthStatus'] | undefined;
  let maxRetryAfterSeconds: number | undefined;
  const syncBatchMemo = { ReclassifiedEmailThreadIds: new Set<string>() };
  if (ctx.AbortSignal?.aborted) {
    return {
      SyncedThreads: 0,
      SyncedMessages: 0,
      NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
      NewMessageIDs: [],
      ErrorMessage: 'Account sync lease aborted before message persistence.',
      ErrorHealthStatus: 'Disconnected',
    };
  }
  const resolvedEmailBranchThreadIds = await resolveEmailBranchThreadIdsForSyncItems(ctx, items);

  for (let idx = 0; idx < items.length; idx++) {
    if (ctx.AbortSignal?.aborted) {
      errorMessages.push('Account sync lease aborted during message persistence.');
      hasFailedWithoutTimestamp = true;
      break;
    }
    const item = items[idx];
    if (item.AlreadyPersisted) {
      if (item.CursorTimestampMs !== null) {
        handledTimestampsMs.push(item.CursorTimestampMs);
      }
      continue;
    }

    const effectiveProviderThreadId = resolvedEmailBranchThreadIds.get(idx) ?? item.ProviderThreadID;
    const hasDurableSourceTags = Boolean(item.SourceTags && item.SourceTags.length > 0);
    const mergedExtraMetadata =
      item.InReplyTo || (item.References && item.References.length > 0) || hasDurableSourceTags
        ? {
            ...(item.ExtraMetadata ?? {}),
            ...(item.InReplyTo ? { inReplyTo: item.InReplyTo } : {}),
            ...(item.References && item.References.length > 0 ? { references: [...item.References] } : {}),
            ...(hasDurableSourceTags ? { triageImportedSourceTags: [...item.SourceTags!] } : {}),
          }
        : item.ExtraMetadata;

    try {
      const outcome = await upsertSyncedMessage(
        ctx,
        {
          ProviderThreadID: effectiveProviderThreadId,
          ProviderMessageID: item.ProviderMessageID,
          InternetMessageID: item.InternetMessageID,
          SourceChannelKind: item.SourceChannelKind,
          Direction: item.Direction,
          AuthoredBy: item.AuthoredBy,
          SenderName: item.SenderName,
          SenderAddress: item.SenderAddress,
          Recipients: item.Recipients,
          Subject: item.Subject,
          BodyPlainText: item.BodyPlainText,
          BodyHTML: item.BodyHTML,
          Attachments: item.Attachments,
          SentAt: item.SentAt,
          ReceivedAt: item.ReceivedAt,
          IsRead: item.IsRead,
          HasExplicitReadState: item.HasExplicitReadState,
          ...(item.GoogleChatSpaceReadWatermarkIso !== undefined
            ? { GoogleChatSpaceReadWatermarkIso: item.GoogleChatSpaceReadWatermarkIso }
            : {}),
          ...(item.GoogleChatThreadReadWatermarkIso !== undefined
            ? { GoogleChatThreadReadWatermarkIso: item.GoogleChatThreadReadWatermarkIso }
            : {}),
          IsArchived: item.IsArchived,
          IsDeleted: item.IsDeleted,
          OutboundVerified: item.OutboundVerified,
          TrustState: item.TrustState,
          SanitizerStatus: item.SanitizerStatus,
          SanitizerSummaryJSON: item.SanitizerSummaryJSON,
          RuleEvaluationJSON: item.RuleEvaluationJSON,
          AuthoritativeIsExternal: item.AuthoritativeIsExternal,
          ExtraMetadata: mergedExtraMetadata,
          SkipDedupeCheck: item.SkipDedupeCheck,
        },
        syncBatchMemo,
        options?.BeforePersistItem || options?.AfterPersistItem
          ? {
              BeforePersist: options.BeforePersistItem
                ? () => options.BeforePersistItem!(item)
                : undefined,
              AfterPersist: options.AfterPersistItem
                ? () => options.AfterPersistItem!(item)
                : undefined,
            }
          : undefined,
      );
      if (outcome.Skipped === true) {
        continue;
      }
      if (outcome.CreatedThread) syncedThreads++;
      if (outcome.CreatedMessage) {
        syncedMessages++;
        if (outcome.MessageID) newMessageIds.push(outcome.MessageID);
      }
      if (outcome.WokeSnoozedThread && outcome.ThreadID && !wokenSnoozedThreadIdSet.Has(outcome.ThreadID)) {
        wokenSnoozedThreadIdSet.Add(outcome.ThreadID);
        wokenSnoozedThreadIds.push(outcome.ThreadID);
      }
      if (outcome.MessageID && item.SourceTags && item.SourceTags.length > 0) {
        sourceTagsByMessageId[outcome.MessageID] = item.SourceTags;
      }
      if (item.CursorTimestampMs !== null) {
        handledTimestampsMs.push(item.CursorTimestampMs);
      }
    } catch (err) {
      if (err instanceof InboxAccountSyncLeaseLostError) {
        throw err;
      }
      const rawErrMessage = err instanceof Error ? err.message : String(err);
      const errMessage = SanitizeInboxSyncErrorMessage(rawErrMessage);
      errorMessages.push(errMessage);
      const retrySec = ExtractRetryAfterSecondsFromError(err);
      if (retrySec !== undefined) {
        maxRetryAfterSeconds = maxRetryAfterSeconds === undefined ? retrySec : Math.max(maxRetryAfterSeconds, retrySec);
      }
      if (!errorHealthStatus || errorHealthStatus === 'Disconnected') {
        errorHealthStatus =
          err instanceof InboxChannelError
            ? err.HealthStatus
            : retrySec !== undefined
              ? 'Throttled'
              : 'Disconnected';
      }
      LogError(
        `Inbox ${logContext} failed on message '${item.ProviderMessageID}' (thread '${item.ProviderThreadID}'): ${errMessage}`,
      );
      if (item.CursorTimestampMs !== null) {
        earliestFailedMs =
          earliestFailedMs === null
            ? item.CursorTimestampMs
            : Math.min(earliestFailedMs, item.CursorTimestampMs);
      } else {
        hasFailedWithoutTimestamp = true;
      }
    }
  }

  const nextCursorJson = computeNextSyncCursorJson(
    ctx.Account.SyncCursorJSON,
    handledTimestampsMs,
    earliestFailedMs,
    hasFailedWithoutTimestamp,
  );

  return {
    SyncedThreads: syncedThreads,
    SyncedMessages: syncedMessages,
    NextCursorJSON: nextCursorJson,
    NewMessageIDs: newMessageIds,
    ...(Object.keys(sourceTagsByMessageId).length > 0
      ? { SourceTagsByMessageID: sourceTagsByMessageId }
      : {}),
    ...(wokenSnoozedThreadIds.length > 0
      ? { WokenSnoozedThreadIDs: wokenSnoozedThreadIds }
      : {}),
    ...(errorMessages.length > 0
      ? {
          ErrorMessage: errorMessages.join('; '),
          ErrorHealthStatus: errorHealthStatus,
          ...(maxRetryAfterSeconds !== undefined ? { RetryAfterSeconds: maxRetryAfterSeconds } : {}),
        }
      : {}),
  };
}

async function resolveSentFolderIdsForMailSync(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  sourceMetadataByMessageId?: Map<string, ExtractedSourceItemMetadata>,
): Promise<Set<string>> {
  const sentIds = new Set<string>(['sentitems', 'sent', 'sent items']);
  let hasParentFolderId = false;
  if (sourceMetadataByMessageId) {
    for (const meta of sourceMetadataByMessageId.values()) {
      if (meta.ParentFolderID) {
        hasParentFolderId = true;
        break;
      }
    }
  }
  if (!hasParentFolderId || typeof driver.ListFolders !== 'function') {
    return sentIds;
  }
  try {
    const foldersRes = await driver.ListFolders(
      { IncludeCounts: false, ContextData: { Email: mailbox } },
      credentials,
    );
    if (foldersRes.Success && Array.isArray(foldersRes.Folders)) {
      for (const f of foldersRes.Folders) {
        const nameLower = (f.Name ?? '').trim().toLowerCase();
        if (f.SystemFolderType === 'sent' || nameLower === 'sent items' || nameLower === 'sentitems' || nameLower === 'sent') {
          if (f.ID?.trim()) sentIds.add(f.ID.trim().toLowerCase());
        }
      }
    }
  } catch {
    // Non-fatal: fall back to well-known Sent folder names.
  }
  return sentIds;
}

async function persistFetchedMessages(
  ctx: InboxChannelProviderContext,
  messages: ReadonlyArray<GetMessageMessage>,
  sourceMetadataByMessageId?: Map<string, ExtractedSourceItemMetadata>,
  attachmentsByMessageId?: Map<string, PersistedInboxAttachmentMetadata[]>,
  reactionsSynced: boolean = false,
  sentFolderIds?: ReadonlySet<string>,
  meetingInvitesByMessageId?: Map<string, InboxMeetingInviteModel>,
): Promise<InboxChannelSyncResult> {
  const internalDomains = ctx.InternalDomains ?? [];
  const effectiveSentFolderIds = sentFolderIds ?? new Set<string>(['sentitems', 'sent', 'sent items']);

  // Process oldest-to-newest so thread state and NewMessageIDs (rules/triage) reflect the newest message.
  const ordered = sortMessagesChronologically(messages);
  const items: NormalizedSyncItem[] = [];

  for (const raw of ordered) {
    const providerMessageId = raw.ExternalSystemRecordID?.trim();
    if (!providerMessageId) {
      continue;
    }
    const providerThreadId = raw.ThreadID?.trim() || providerMessageId;
    const rawBody = raw.Body ?? '';
    const sourceMeta = sourceMetadataByMessageId?.get(providerMessageId);
    const declared = sourceMeta?.DeclaredBody;
    const isDeclaredHtml = declared?.ContentType === 'html' && declared.Content !== null;
    const extractedHtml = isDeclaredHtml ? declared.Content : null;
    const plainBody =
      isDeclaredHtml && rawBody === declared.Content
        ? StripHtmlToPlainText(declared.Content)
        : rawBody;
    const rawTime = raw.ReceivedAt ?? raw.SentAt ?? raw.CreatedAt;
    const receivedAt = rawTime ?? new Date();
    const receivedMs = rawTime != null ? new Date(rawTime).getTime() : Number.NaN;
    const fallbackReplyTo = Array.isArray(raw.ReplyTo)
      ? raw.ReplyTo.find((addr): addr is string => typeof addr === 'string' && addr.trim().length > 0)?.trim()
      : undefined;
    const senderAddress = raw.From?.trim() || sourceMeta?.SenderAddress || fallbackReplyTo || raw.From;
    const parentFolderLower = (sourceMeta?.ParentFolderID ?? '').trim().toLowerCase();
    const inSentFolder = parentFolderLower.length > 0 && effectiveSentFolderIds.has(parentFolderLower);
    const isExplicitNonSentFolder = parentFolderLower.length > 0 && !inSentFolder;
    // Only treat an outbound mail message as verified-sent when it resides in Sent Items;
    // an unread message sitting explicitly in a non-Sent folder (e.g. forged From or note-to-self in Inbox)
    // stays Inbound/unread and never clears earlier thread unread state.
    const direction = inSentFolder
      ? 'Outbound'
      : isExplicitNonSentFolder && sourceMeta?.IsRead === false
        ? 'Inbound'
        : (raw.Direction ?? 'Inbound');
    const outboundVerified = inSentFolder;
    const hasExplicitReadState = inSentFolder || direction === 'Outbound' || typeof sourceMeta?.IsRead === 'boolean';
    const isRead = inSentFolder ? true : direction === 'Outbound' ? true : (sourceMeta?.IsRead ?? false);

    const sourceMetaMatchesSender =
      !sourceMeta?.SenderAddress ||
      !senderAddress ||
      sourceMeta.SenderAddress.trim().toLowerCase() === senderAddress.trim().toLowerCase();
    const senderName = (sourceMetaMatchesSender ? sourceMeta?.SenderName : null) || senderAddress;

    items.push({
      ProviderThreadID: providerThreadId,
      ProviderMessageID: providerMessageId,
      InternetMessageID: sourceMeta?.InternetMessageID ?? null,
      InReplyTo: sourceMeta?.InReplyTo ?? null,
      References: sourceMeta?.References ?? null,
      Direction: direction,
      SenderName: senderName,
      SenderAddress: senderAddress,
      Recipients: toInboxRecipients(raw, internalDomains),
      Subject: raw.Subject ?? '(No Subject)',
      BodyPlainText: plainBody,
      BodyHTML: extractedHtml,
      Attachments: attachmentsByMessageId?.get(providerMessageId),
      SentAt: raw.SentAt ?? null,
      ReceivedAt: receivedAt,
      IsRead: isRead,
      HasExplicitReadState: hasExplicitReadState,
      OutboundVerified: outboundVerified,
      ...(sourceMeta?.SourceTags && sourceMeta.SourceTags.length > 0
        ? { SourceTags: sourceMeta.SourceTags }
        : {}),
      ...(() => {
        const extraMeta: Record<string, unknown> = {};
        if (reactionsSynced || (sourceMeta?.Reactions && sourceMeta.Reactions.length > 0)) {
          extraMeta['reactions'] = sourceMeta?.Reactions ?? [];
        }
        const meetingInvite = meetingInvitesByMessageId?.get(providerMessageId);
        if (meetingInvite) {
          extraMeta['meetingInvite'] = meetingInvite;
        }
        if (sourceMeta?.ParentFolderID && sourceMeta.ParentFolderID.trim()) {
          extraMeta['sourceFolderId'] = sourceMeta.ParentFolderID.trim();
        }
        if (sourceMeta?.NotificationDedup) {
          extraMeta['mjNotification'] = sourceMeta.NotificationDedup;
        }
        if (sourceMeta?.WebUrl) {
          extraMeta['webUrl'] = sourceMeta.WebUrl;
        }
        return Object.keys(extraMeta).length > 0 ? { ExtraMetadata: extraMeta } : {};
      })(),
      CursorTimestampMs: Number.isFinite(receivedMs) ? receivedMs : null,
    });
  }

  return PersistNormalizedSyncItems(ctx, items, 'persistFetchedMessages');
}

interface DispatchCommunicationOptions {
  UseImmutableId?: boolean;
  UseDraftSend?: boolean;
}

async function lookupSentMessageReceipt(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  input: InboxDispatchInput,
  sentAfter: Date,
  useImmutableId: boolean = false,
): Promise<InboxDispatchReceipt> {
  const sentIso = new Date().toISOString();
  try {
    const lookback = new Date(sentAfter.getTime() - 5_000);
    const res = await driver.GetMessages(
      {
        Identifier: mailbox,
        NumMessages: 10,
        ReceivedAfter: lookback,
        ExcludeFolders: [...GRAPH_SYNC_EXCLUDED_FOLDERS],
        ContextData: useImmutableId ? { Email: mailbox, UseImmutableId: true } : { Email: mailbox },
      },
      credentials,
    );
    if (res.Success && Array.isArray(res.Messages)) {
      const sourceArr = Array.isArray(res.SourceData) ? res.SourceData : [];
      const expectedCoreSubject = stripSubjectReplyForwardPrefixes(input.Subject);
      const matchIdx = res.Messages.findIndex((m, idx) => {
        if (isDraftSourceItem(sourceArr[idx])) return false;
        if (m.Direction !== 'Outbound' || !m.ExternalSystemRecordID) return false;
        if (
          input.ThreadProviderID &&
          m.ThreadID &&
          StripEmailThreadBranchSuffix(m.ThreadID) !== StripEmailThreadBranchSuffix(input.ThreadProviderID)
        ) {
          return false;
        }
        if (expectedCoreSubject && stripSubjectReplyForwardPrefixes(m.Subject ?? '') !== expectedCoreSubject) {
          return false;
        }
        const mRecipients = extractRawMessageRecipients(m);
        if (mRecipients.length > 0 && input.Recipients.length > 0 && !recipientsMatch(mRecipients, input.Recipients)) {
          return false;
        }
        const mBody = m.Body ?? '';
        if (mBody.trim().length > 0 && input.BodyPlainText.trim().length > 0 && !sentBodyMatchesPlaceholder(mBody, input.BodyPlainText)) {
          return false;
        }
        return true;
      });
      if (matchIdx >= 0) {
        const match = res.Messages[matchIdx];
        if (match?.ExternalSystemRecordID) {
          return {
            ProviderMessageID: match.ExternalSystemRecordID,
            ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
              input.ThreadProviderID,
              match.ThreadID,
              match.ExternalSystemRecordID,
            ),
            InternetMessageID: extractInternetMessageIdFromSourceItem(sourceArr[matchIdx]),
            SentAt: match.SentAt ? new Date(match.SentAt).toISOString() : sentIso,
          };
        }
      }
    }
  } catch {
    // Best-effort lookup only: never fail after provider accepted the send (prevents double-sends).
  }
  const sentinelId = `graph-sent-${randomUUID()}`;
  return {
    ProviderMessageID: sentinelId,
    ProviderThreadID: input.ThreadProviderID || sentinelId,
    SentAt: sentIso,
  };
}

async function dispatchViaCommunicationProvider(
  driver: BaseCommunicationProvider,
  credentials: ProviderCredentialsBase,
  mailbox: string,
  input: InboxDispatchInput,
  options: DispatchCommunicationOptions = {},
): Promise<InboxDispatchReceipt> {
  const now = new Date();
  const nowIso = now.toISOString();
  const useImmutableId = options.UseImmutableId === true;
  const useDraftSend = options.UseDraftSend === true;
  const baseContextData: Record<string, unknown> = {
    Email: mailbox,
    ...(useImmutableId ? { UseImmutableId: true } : {}),
    ...(useDraftSend ? { UseDraftSend: true } : {}),
  };
  if (input.MessageKind === 'Forward' && input.ReplyToProviderMessageID) {
    const to = input.Recipients.filter((r) => (r.Role ?? 'To') === 'To').map((r) => r.Address);
    const cc = input.Recipients.filter((r) => r.Role === 'CC').map((r) => r.Address);
    const bcc = input.Recipients.filter((r) => r.Role === 'BCC').map((r) => r.Address);
    const normalizedForwardPlain = NormalizePlainTextBody(input.BodyPlainText ?? '');
    const resolvedForwardHtml = input.BodyHTML?.trim()
      ? NormalizeOutboundInboxHtml(input.BodyHTML)
      : RenderInboxMarkdownToSafeHtml(normalizedForwardPlain) || undefined;
    const res = await driver.ForwardMessage(
      {
        MessageID: input.ReplyToProviderMessageID,
        Message: normalizedForwardPlain,
        HTMLMessage: resolvedForwardHtml,
        Subject: input.Subject || undefined,
        ToRecipients: to,
        CCRecipients: cc.length > 0 ? cc : undefined,
        BCCRecipients: bcc.length > 0 ? bcc : undefined,
        Attachments:
          input.Attachments && input.Attachments.length > 0
            ? input.Attachments.map(
                (att): OutboundMessageAttachment => ({
                  ID: att.ID,
                  FileName: att.FileName,
                  ContentType: att.ContentType,
                  ContentBase64: att.ContentBase64,
                  SizeBytes: att.SizeBytes,
                }),
              )
            : undefined,
        ContextData: baseContextData,
      },
      credentials,
    );
    if (!res.Success) {
      const errMsg = res.ErrorMessage || 'ForwardMessage failed.';
      throw new InboxChannelError(errMsg, 'Disconnected', ClassifyProviderFailureKind(errMsg));
    }
    const resultObj = res.Result as { MessageID?: string; ThreadID?: string; InternetMessageID?: string } | undefined;
    if (resultObj?.MessageID) {
      return {
        ProviderMessageID: resultObj.MessageID,
        ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
          input.ThreadProviderID,
          resultObj.ThreadID,
          resultObj.MessageID,
        ),
        InternetMessageID: resultObj.InternetMessageID ?? null,
        SentAt: nowIso,
      };
    }
    // 202 empty-body fallback: treat accepted send as Sent and look up real ID best-effort.
    return lookupSentMessageReceipt(driver, credentials, mailbox, input, now, useImmutableId);
  }

  if ((input.MessageKind === 'Reply' || input.MessageKind === 'Reply All') && input.ReplyToProviderMessageID) {
    const message = buildProcessedMessage(mailbox, input);
    const res = await driver.ReplyToMessage(
      {
        MessageID: input.ReplyToProviderMessageID,
        Message: message,
        ContextData: {
          ...baseContextData,
          ...(input.MessageKind === 'Reply All' ? { ReplyAll: true } : {}),
        },
      },
      credentials,
    );
    if (!res.Success) {
      const errMsg = res.ErrorMessage || 'ReplyToMessage failed.';
      throw new InboxChannelError(errMsg, 'Disconnected', ClassifyProviderFailureKind(errMsg));
    }
    const resultObj = res.Result as { MessageID?: string; ThreadID?: string; InternetMessageID?: string } | undefined;
    if (resultObj?.MessageID) {
      return {
        ProviderMessageID: resultObj.MessageID,
        ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
          input.ThreadProviderID,
          resultObj.ThreadID,
          resultObj.MessageID,
        ),
        InternetMessageID: resultObj.InternetMessageID ?? null,
        SentAt: nowIso,
      };
    }
    // 202 empty-body fallback: treat accepted send as Sent and look up real ID best-effort.
    return lookupSentMessageReceipt(driver, credentials, mailbox, input, now, useImmutableId);
  }

  const message = buildProcessedMessage(mailbox, input);
  message.ContextData = {
    ...baseContextData,
    saveToSentItems: true,
  };
  const res = await driver.SendSingleMessage(message, credentials);
  if (!res.Success) {
    const errMsg = res.Error || 'SendSingleMessage failed.';
    throw new InboxChannelError(errMsg, 'Disconnected', ClassifyProviderFailureKind(errMsg));
  }
  const providerId = res.ProviderMessageID || (res as { ExternalSystemRecordID?: string }).ExternalSystemRecordID;
  if (providerId) {
    return {
      ProviderMessageID: providerId,
      ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
        input.ThreadProviderID,
        res.ProviderThreadID,
        providerId,
      ),
      InternetMessageID: res.InternetMessageID ?? null,
      SentAt: nowIso,
    };
  }
  // 202 empty-body fallback: NEVER throw after accepted send (avoids double-sends).
  return lookupSentMessageReceipt(driver, credentials, mailbox, input, now, useImmutableId);
}

/** Timeout in milliseconds for non-blocking Microsoft Graph directory autocomplete lookups. */
const GRAPH_DIRECTORY_SEARCH_TIMEOUT_MS = 5_000; // fails soft quickly so local correspondents remain instant

/** Maximum characters forwarded to Microsoft Graph directory `$search` / `$filter` queries. */
const MAX_GRAPH_DIRECTORY_QUERY_LENGTH = 80; // prevents oversized OData URLs

/**
 * Strictly sanitize a user query for Microsoft Graph `$search="..."` so quotes, backslashes,
 * and control characters can never break out of the search literal.
 */
export function SanitizeGraphODataSearchTerm(raw: string): string {
  return raw
    .replace(/[\x00-\x1f\x7f"\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_GRAPH_DIRECTORY_QUERY_LENGTH);
}

/**
 * Strictly sanitize a user query for an OData v4 `startswith(prop,'...')` single-quoted literal.
 * Strips control characters and doubles single quotes per OData v4 §5.1.1.11.
 */
export function SanitizeGraphODataFilterLiteral(raw: string): string {
  return raw
    .replace(/[\x00-\x1f\x7f"\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_GRAPH_DIRECTORY_QUERY_LENGTH)
    .replace(/'/g, "''");
}

async function graphSearchDirectoryRecipients(
  ctx: InboxChannelProviderContext,
  query: string,
  limit: number,
): Promise<InboxDirectoryRecipientResult[]> {
  const resolved = await resolveGraphRestEndpoint(ctx);
  if (resolved.Ok === false) {
    return [];
  }
  const isDelegated = Boolean(ctx.Account.UserConnectedAccountID);
  return fetchGraphDirectoryWithBearerToken(resolved.Endpoint.AccessToken, isDelegated, query, limit);
}

interface GraphPersonRecord {
  id?: string;
  displayName?: string;
  companyName?: string;
  jobTitle?: string;
  scoredEmailAddresses?: Array<{ address?: string }>;
}

interface GraphDirectoryUserRecord {
  id?: string;
  displayName?: string;
  mail?: string;
  userPrincipalName?: string;
  jobTitle?: string;
  department?: string;
}

async function fetchGraphDirectoryWithBearerToken(
  accessToken: string,
  includeMePeople: boolean,
  query: string,
  limit: number,
): Promise<InboxDirectoryRecipientResult[]> {
  const searchTerm = SanitizeGraphODataSearchTerm(query);
  const filterLiteral = SanitizeGraphODataFilterLiteral(query);
  if (!searchTerm || searchTerm.length < 2) {
    return [];
  }
  const top = Math.max(1, Math.min(20, Math.floor(limit)));
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };

  const peoplePromise = includeMePeople
    ? fetchGraphPeopleEndpoint(headers, searchTerm, top)
    : Promise.resolve<InboxDirectoryRecipientResult[]>([]);
  const usersPromise = fetchGraphUsersEndpoint(headers, filterLiteral, top);

  const [people, users] = await Promise.all([peoplePromise, usersPromise]);
  const seen = new Set<string>();
  const combined: InboxDirectoryRecipientResult[] = [];
  for (const item of [...people, ...users]) {
    const key = item.Address.trim().toLowerCase();
    if (!key || !key.includes('@') || seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
    if (combined.length >= top) break;
  }
  return combined;
}

async function fetchGraphPeopleEndpoint(
  headers: Record<string, string>,
  searchTerm: string,
  top: number,
): Promise<InboxDirectoryRecipientResult[]> {
  try {
    const params = new URLSearchParams({
      $search: `"${searchTerm}"`,
      $top: String(top),
      $select: 'id,displayName,scoredEmailAddresses,companyName,jobTitle',
    });
    const res = await fetch(`${GRAPH_V1_BASE_URL}/me/people?${params.toString()}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(GRAPH_DIRECTORY_SEARCH_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { value?: GraphPersonRecord[] };
    const out: InboxDirectoryRecipientResult[] = [];
    for (const p of data.value ?? []) {
      const addr = p.scoredEmailAddresses?.find((e) => typeof e.address === 'string' && e.address.includes('@'))?.address?.trim();
      if (!addr) continue;
      out.push({
        ID: p.id ? `graph-person:${p.id}` : `graph-person:${addr.toLowerCase()}`,
        Name: p.displayName?.trim() || addr,
        Address: addr,
        Organization: p.companyName?.trim() || p.jobTitle?.trim() || 'Microsoft 365',
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchGraphUsersEndpoint(
  headers: Record<string, string>,
  filterLiteral: string,
  top: number,
): Promise<InboxDirectoryRecipientResult[]> {
  try {
    const filterExpr = `startswith(displayName,'${filterLiteral}') or startswith(mail,'${filterLiteral}')`;
    const params = new URLSearchParams({
      $filter: filterExpr,
      $top: String(top),
      $select: 'id,displayName,mail,userPrincipalName,jobTitle,department',
    });
    const res = await fetch(`${GRAPH_V1_BASE_URL}/users?${params.toString()}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(GRAPH_DIRECTORY_SEARCH_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { value?: GraphDirectoryUserRecord[] };
    const out: InboxDirectoryRecipientResult[] = [];
    for (const u of data.value ?? []) {
      const addr = (u.mail?.trim() || (u.userPrincipalName?.includes('@') ? u.userPrincipalName.trim() : '')) ?? '';
      if (!addr || !addr.includes('@')) continue;
      out.push({
        ID: u.id ? `graph-user:${u.id}` : `graph-user:${addr.toLowerCase()}`,
        Name: u.displayName?.trim() || addr,
        Address: addr,
        Organization: u.department?.trim() || u.jobTitle?.trim() || 'Directory',
      });
    }
    return out;
  } catch {
    return [];
  }
}
