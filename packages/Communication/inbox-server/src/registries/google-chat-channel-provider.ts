import { LogError, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type { MJInboxMessageEntity, MJInboxThreadEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  ValidateReactionAgainstCapabilities,
  type InboxChannelType,
  type InboxDiscoverableChannelModel,
  type InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import {
  ComputeAudienceHash,
  type InboxRecipient,
} from '../crypto/inbox-crypto.js';
import { RunInInboxServerWriteScope } from '../entities/inbox-server-scope.js';
import { SanitizeInboundInboxMessageTier0 } from '../security/inbox-tier0-sanitizer.js';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  ClassifyRecipientsServerSide,
  HasPendingLocalReadStatePush,
  InboxChannelError,
  PersistNormalizedSyncItems,
  ResolveEffectiveSyncReceivedAfter,
  type InboxChannelActionInput,
  type InboxChannelActionResult,
  type InboxChannelCapabilities,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxConversationAudienceInput,
  type InboxConversationAudienceResult,
  type InboxDiscoverableChannelsProviderResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxMessageReactionInput,
  type InboxOutboundValidationInput,
  type InboxOutboundValidationResult,
  type InboxReplyAudience,
  type InboxToggleReactionResult,
  type NormalizedSyncItem,
  type PersistedInboxAttachmentMetadata,
} from './base-channel-provider.js';
import {
  CreateGoogleChatMessage,
  CreateGoogleChatReaction,
  DeleteGoogleChatReaction,
  GetGoogleChatSpace,
  GetGoogleChatSpaceReadState,
  GetGoogleChatThreadReadState,
  GoogleChatApiError,
  ListGoogleChatMessages,
  ListGoogleChatReactions,
  ListGoogleChatSpaceMembers,
  ListGoogleChatSpaces,
  ListGoogleChatThreadMessages,
  UpdateGoogleChatSpaceReadState,
  UpdateGoogleChatThreadReadState,
  type GoogleChatMessage,
  type GoogleChatReadState,
  type GoogleChatSpace,
} from './google-chat-api-client.js';
import {
  BuildGoogleChatDeepLink,
  BuildGoogleChatMessageProviderId,
  BuildGoogleChatSpaceAudienceAddress,
  BuildGoogleChatThreadProviderId,
  DeriveGoogleChatThreadSubject,
  ExtractGoogleChatSpaceId,
  ExtractGoogleChatThreadId,
  FormatGoogleChatSpaceLabel,
  GOOGLE_CHAT_ORG_ENABLED_SETTING,
  GOOGLE_CHAT_SPACE_AUDIENCE_PREFIX,
  IsConsumerGoogleAccountEmail,
  IsGoogleChatDmOrGroup,
  IsGoogleChatNamedSpace,
  MapGoogleChatReactions,
  MaxIsoTimestamp,
  NormalizeGoogleChatUserKey,
  ParseGoogleChatMessageProviderId,
  ParseGoogleChatSubscriptionPolicy,
  ParseGoogleChatSyncCursor,
  ParseGoogleChatThreadProviderId,
  SerializeGoogleChatSyncCursor,
  ShouldSyncGoogleChatSpace,
  type GoogleChatMemberIdentity,
  type GoogleChatSpacePendingBackfill,
  type GoogleChatSubscriptionPolicy,
  type GoogleChatSyncCursorState,
} from './google-chat-helpers.js';

export {
  GOOGLE_CHAT_API_BASE_URL,
  GoogleChatApiError,
  ClassifyGoogleChatApiError,
  GetGoogleChatSpaceReadState,
  GetGoogleChatThreadReadState,
  UpdateGoogleChatSpaceReadState,
  UpdateGoogleChatThreadReadState,
  type GoogleChatErrorKind,
  type GoogleChatMessage,
  type GoogleChatReadState,
  type GoogleChatSpace,
} from './google-chat-api-client.js';
export {
  BuildGoogleChatDeepLink,
  BuildGoogleChatMessageProviderId,
  BuildGoogleChatSpaceAudienceAddress,
  BuildGoogleChatThreadProviderId,
  DeriveGoogleChatThreadSubject,
  ExtractGoogleChatMessageId,
  ExtractGoogleChatSpaceId,
  ExtractGoogleChatThreadId,
  FormatGoogleChatSpaceLabel,
  GOOGLE_CHAT_MEMBERSHIPS_SCOPE,
  GOOGLE_CHAT_MESSAGE_READ_SCOPES,
  GOOGLE_CHAT_ORG_ENABLED_SETTING,
  GOOGLE_CHAT_REACTIONS_SCOPE,
  GOOGLE_CHAT_READSTATE_READONLY_SCOPE,
  GOOGLE_CHAT_READSTATE_SCOPE,
  GOOGLE_CHAT_READ_SCOPES,
  GOOGLE_CHAT_SEND_SCOPES,
  GOOGLE_CHAT_SPACE_AUDIENCE_PREFIX,
  GOOGLE_CHAT_THREAD_PREFIX,
  IsConsumerGoogleAccountEmail,
  IsGoogleChatDmOrGroup,
  IsGoogleChatNamedSpace,
  IsSafeGoogleChatSegment,
  IsValidGoogleChatReactionResourceName,
  MapGoogleChatReactions,
  ParseGoogleChatMessageProviderId,
  ParseGoogleChatSubscriptionPolicy,
  ParseGoogleChatSyncCursor,
  ParseGoogleChatThreadProviderId,
  SerializeGoogleChatSyncCursor,
  ShouldSyncGoogleChatSpace,
  type GoogleChatDetailedReaction,
  type GoogleChatMemberIdentity,
  type GoogleChatSpacePendingBackfill,
  type GoogleChatSpaceType,
  type GoogleChatSubscriptionPolicy,
  type GoogleChatSyncCursorState,
} from './google-chat-helpers.js';

/** Default quick-reaction palette surfaced in the UI alongside full Unicode emoji support. */
const GOOGLE_CHAT_REACTION_PALETTE: ReadonlyArray<string> = ['👍', '❤️', '😂', '🎉', '👀', '🙏'];

/** Maximum newly-mentioned threads backfilled via `thread.name` filter per space per sync sweep. */
const MAX_GOOGLE_CHAT_THREAD_BACKFILLS_PER_SPACE = 10; // bounds per-sweep API calls while preserving prior thread context

/** Maximum distinct threads per space queried for `threadReadState` during a single sync sweep. */
const MAX_GOOGLE_CHAT_THREAD_READSTATE_LOOKUPS = 40; // bounds per-space threadReadState HTTP calls per sweep

/** Mutable per-sync-cycle read-state scope availability tracker (caches 403/401 degradation across spaces). */
interface GoogleChatReadStateSyncGuard {
  ScopeUnavailable: boolean;
  SyncStartedAtIso: string;
}

/** Input for evaluating a Google Chat message's read state with native readState or pre-sync=read fallback. */
export interface GoogleChatMessageReadStateInput {
  IsOutbound: boolean;
  MessageCreateTimeIso: string | null;
  SpaceLastReadTimeIso: string | null;
  ThreadLastReadTimeIso: string | null;
  ReadStateScopeUnavailable: boolean;
  IsInitialSpaceSync: boolean;
  IsHistoricalBackfill: boolean;
  SpaceBaselineIso: string | null;
  LatestSelfMessageMs: number | null;
}

/**
 * Evaluate read state for a Google Chat message:
 * 1. Outbound messages are always read (`HasExplicitReadState: true`).
 * 2. When native `spaceReadState` / `threadReadState` returned a valid `lastReadTime` and scope is
 *    available, compare `createTime <= max(spaceReadState.lastReadTime, threadReadState.lastReadTime)`.
 * 3. Messages at or before a later self-authored message in the same thread are read.
 * 4. When `chat.users.readstate(.readonly)` is unavailable (HTTP 403/401) or no readState exists yet,
 *    fall back cleanly to the pre-sync = read rule for initial sync / historical backfill messages.
 */
export function ResolveGoogleChatMessageReadState(
  input: GoogleChatMessageReadStateInput,
): { IsRead: boolean; HasExplicitReadState: boolean } {
  if (input.IsOutbound) {
    return { IsRead: true, HasExplicitReadState: true };
  }
  const msgMs = input.MessageCreateTimeIso ? Date.parse(input.MessageCreateTimeIso) : Number.NaN;
  const effectiveLastReadIso = MaxIsoTimestamp(input.SpaceLastReadTimeIso, input.ThreadLastReadTimeIso);
  if (!input.ReadStateScopeUnavailable && effectiveLastReadIso) {
    const lastReadMs = Date.parse(effectiveLastReadIso);
    if (Number.isFinite(lastReadMs) && Number.isFinite(msgMs)) {
      return { IsRead: msgMs <= lastReadMs, HasExplicitReadState: true };
    }
  }
  if (
    input.LatestSelfMessageMs !== null &&
    Number.isFinite(msgMs) &&
    msgMs <= input.LatestSelfMessageMs
  ) {
    return { IsRead: true, HasExplicitReadState: true };
  }
  const baselineMs = input.SpaceBaselineIso ? Date.parse(input.SpaceBaselineIso) : Number.NaN;
  if (Number.isFinite(baselineMs) && Number.isFinite(msgMs)) {
    return { IsRead: msgMs <= baselineMs, HasExplicitReadState: false };
  }
  if (input.IsInitialSpaceSync || input.IsHistoricalBackfill) {
    return { IsRead: true, HasExplicitReadState: false };
  }
  return { IsRead: false, HasExplicitReadState: false };
}

/**
 * Evaluates whether Google Chat has been explicitly enabled at the organization level via the
 * runtime-only `MJ: Application Settings` row (`Inbox.GoogleChatEnabled`, `ApplicationID IS NULL`).
 * Fails closed (`false`) when the setting row is absent or unreadable so Google Chat remains
 * strictly opt-in and immune to `mj sync push` / release metadata migrations.
 */
export async function IsGoogleChatEnabledForOrg(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<boolean> {
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const systemUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, user);
    const res = await rv.RunView<{ Value: string | null }>(
      {
        EntityName: 'MJ: Application Settings',
        ExtraFilter: `ApplicationID IS NULL AND Name = '${EscapeSQLString(GOOGLE_CHAT_ORG_ENABLED_SETTING)}'`,
        OrderBy: '__mj_UpdatedAt DESC',
        Fields: ['Value'],
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!res.Success || res.Results.length === 0) {
      return false;
    }
    const norm = (res.Results[0]?.Value ?? '').trim().toLowerCase();
    return norm === 'true' || norm === '1';
  } catch {
    return false;
  }
}

/**
 * Evaluates whether an Inbox channel driver is permitted by organization-level opt-in settings.
 * Non-opt-in drivers return `true` immediately without issuing any database query.
 */
export async function IsInboxChannelDriverEnabledForOrg(
  provider: IMetadataProvider,
  user: UserInfo,
  driverClass: string | null | undefined,
): Promise<boolean> {
  if ((driverClass ?? '').trim() === 'GoogleChat') {
    return IsGoogleChatEnabledForOrg(provider, user);
  }
  return true;
}

interface GoogleChatDelegatedIdentity {
  AccessToken: string;
  ExternalEmail: string | null;
  ExternalAccountID: string | null;
  SelfUserKey: string | null;
  WorkspaceDomain: string | null;
}

interface GoogleChatSpaceSyncOutcome {
  Items: NormalizedSyncItem[];
  NextWatermarkIso: string | null;
  PendingBackfill: GoogleChatSpacePendingBackfill | null;
  NextPendingReadStateThreads: string[];
}

interface GoogleChatSweepOutcome {
  CollectedItems: NormalizedSyncItem[];
  CandidateState: GoogleChatSyncCursorState;
  SucceededSpaces: number;
  SkippedCount: number;
  UnexpectedErrors: string[];
  FatalError: InboxChannelError | null;
}

function extractEmailDomain(email: string | null | undefined): string | null {
  const cleaned = (email ?? '').trim().toLowerCase();
  const at = cleaned.lastIndexOf('@');
  if (at < 0) return null;
  const domain = cleaned.slice(at + 1).trim();
  return domain || null;
}

function buildPersonalGmailNotice(): string {
  return (
    'Google Chat requires a Google Workspace organization account with the Google Chat API enabled. ' +
    'Personal @gmail.com accounts are not supported by the Google Chat API — Gmail remains unaffected.'
  );
}

function groupNameForSpace(space: GoogleChatSpace): string {
  if (IsGoogleChatNamedSpace(space.SpaceType, space.SingleUserBotDm)) {
    return 'Google Chat Spaces';
  }
  if (space.SpaceType === 'GROUP_CHAT') {
    return 'Group Chats';
  }
  return 'Direct Messages';
}

function extractDomainFromAddress(address: string | null | undefined): string {
  const cleaned = (address ?? '').trim().toLowerCase();
  const at = cleaned.lastIndexOf('@');
  return at >= 0 ? cleaned.slice(at + 1).trim() : '';
}

function isOpaqueChatAddress(addr: string): boolean {
  const lower = addr.toLowerCase();
  return (
    !addr.includes('@') ||
    lower.startsWith(GOOGLE_CHAT_SPACE_AUDIENCE_PREFIX) ||
    lower.startsWith('users/')
  );
}

function resolveSpaceTargetFromInput(
  threadProviderId: string | null | undefined,
  composeTarget: InboxDispatchInput['ComposeTarget'],
): { SpaceID: string; ThreadID: string | null } | null {
  if (composeTarget?.Source === 'GoogleChat') {
    const spaceId = ExtractGoogleChatSpaceId(composeTarget.SpaceID);
    if (!spaceId) return null;
    const rawThread = composeTarget.ThreadID?.trim() || '';
    if (rawThread) {
      const threadId = ExtractGoogleChatThreadId(rawThread, spaceId);
      if (!threadId) return null;
      return { SpaceID: spaceId, ThreadID: threadId };
    }
    return { SpaceID: spaceId, ThreadID: null };
  }
  return ParseGoogleChatThreadProviderId(threadProviderId);
}

/**
 * First-party Google Chat channel provider (`GoogleChat`) backed by the Google Chat REST API v1
 * (`https://chat.googleapis.com/v1`) using the user's delegated Google Workspace OAuth connection.
 *
 * - Opt-in at the organization level via runtime `MJ: Application Settings` (`Inbox.GoogleChatEnabled`,
 *   default `false` when unset, immune to `mj sync push` / release metadata migrations).
 * - Supports Spaces (`SPACE` → `channel-threaded` via `MJ#8654`), Group Chats (`GROUP_CHAT` →
 *   `chat-stream`), and 1:1 Direct Messages (`DIRECT_MESSAGE` → `chat-stream`).
 * - Supports unified channel discovery & `ChannelSubscriptionConfig` filtering, threaded replies,
 *   new space posts, full Unicode emoji reactions (`spaces.messages.reactions.create`/`delete`),
 *   and actionable error guidance for personal `@gmail.com` accounts or missing Chat API / OAuth scopes.
 */
@RegisterClass(BaseInboxChannelProvider, 'GoogleChat')
export class GoogleChatInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'GoogleChat';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Conversation',
    ConversationModel: 'channel-threaded',
    SupportedReplyModes: ['reply'],
    SupportsRecipientEditing: false,
    SupportsSubjectEditing: false,
    ReactionPalette: [...GOOGLE_CHAT_REACTION_PALETTE],
    SupportsQuoteReply: false,
    SupportsRichHtml: false,
    SupportsThreads: true,
    ReadState: { Granularity: 'Cursor', Bidirectional: false },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsOutboundAttachments: false,
    SupportsNewConversation: true,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: false,
    PushTransport: 'PollOnly',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'ProbeConfirmed',
    ExternalAudienceAware: true,
    SupportsProviderSearch: false,
    SupportsReactions: true,
    ReactionCapabilities: {
      Supported: true,
      AllowedEmojis: null,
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

  public override GetReactionCapabilities(_channelType: InboxChannelType): InboxReactionCapabilities {
    return {
      Supported: true,
      AllowedEmojis: null,
      SupportsRemove: true,
    };
  }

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
      if (isOpaqueChatAddress(addr)) {
        return { ...r, IsExternal: Boolean(r.IsExternal) };
      }
      const domain = extractDomainFromAddress(addr);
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

  /**
   * Discover Google Chat Spaces, Group Chats, and 1:1 Direct Messages accessible to the user.
   * Degrades gracefully on personal `@gmail.com` accounts, missing Workspace Chat API enablement,
   * or missing Google Chat OAuth scopes so Connected Accounts & Channels renders actionable guidance.
   */
  public override async ListDiscoverableChannels(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxDiscoverableChannelsProviderResult> {
    const identity = await this.resolveGoogleChatIdentity(ctx);
    if (IsConsumerGoogleAccountEmail(identity.ExternalEmail)) {
      return {
        Channels: [],
        WarningMessage: buildPersonalGmailNotice(),
      };
    }

    let spaces: GoogleChatSpace[];
    try {
      spaces = await ListGoogleChatSpaces(identity.AccessToken, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      });
    } catch (err) {
      if (err instanceof GoogleChatApiError) {
        if (err.Kind === 'missing_scopes') {
          return {
            Channels: [],
            AdminConsentRequired: true,
            MissingScopes: [...err.MissingScopes],
            WarningMessage: err.message,
          };
        }
        if (err.Kind === 'workspace_required' || err.Kind === 'api_not_enabled') {
          return {
            Channels: [],
            WarningMessage: err.message,
          };
        }
      }
      throw err;
    }

    const channels = await this.buildDiscoverableChannelModels(identity, spaces, ctx.AbortSignal);
    return { Channels: channels };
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
        ErrorMessage: 'Account sync lease aborted before Google Chat sync.',
        ErrorHealthStatus: 'Disconnected',
      };
    }

    const policy = ParseGoogleChatSubscriptionPolicy(ctx.Account.SyncPolicyJSON);
    if (policy.Mode === 'none') {
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
      };
    }

    const identity = await this.resolveGoogleChatIdentity(ctx);
    if (IsConsumerGoogleAccountEmail(identity.ExternalEmail)) {
      const msg = buildPersonalGmailNotice();
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
        NewMessageIDs: [],
        ErrorMessage: msg,
        ErrorHealthStatus: 'Disconnected',
        ScopeStatusMessage: msg,
      };
    }

    const storedCursor = ParseGoogleChatSyncCursor(ctx.Account.SyncCursorJSON, forceFullSync);
    const lookbackFloorIso = ResolveEffectiveSyncReceivedAfter(
      null,
      ctx.Account.SyncPolicyJSON,
      true,
      ctx.MaxSyncLookbackDays,
    ).toISOString();

    let spaces: GoogleChatSpace[];
    try {
      spaces = await ListGoogleChatSpaces(identity.AccessToken, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      });
    } catch (err) {
      return this.handleListSpacesFailure(ctx, err);
    }

    const eligible = this.orderEligibleSpaces(spaces, policy, storedCursor, forceFullSync);
    const sweep = await this.sweepEligibleSpaces(
      ctx,
      identity,
      eligible,
      storedCursor,
      lookbackFloorIso,
      policy,
      forceFullSync,
    );

    if (sweep.FatalError && sweep.CollectedItems.length === 0) {
      throw sweep.FatalError;
    }

    return this.persistAndFinalizeSync(ctx, storedCursor, sweep, eligible.length);
  }

  public override async ResolveConversationReplyAudience(
    ctx: InboxChannelProviderContext,
    input: InboxConversationAudienceInput,
  ): Promise<InboxConversationAudienceResult> {
    if (input.MessageKind === 'Forward') {
      return {
        Authoritative: true,
        Recipients: [],
        ErrorMessage: 'Google Chat does not support forwarding messages directly.',
      };
    }
    const target = resolveSpaceTargetFromInput(input.ThreadProviderID, input.ComposeTarget);
    if (!target) {
      return {
        Authoritative: true,
        Recipients: [],
        ErrorMessage:
          'Google Chat requires either a valid Google Chat thread ID (for replies) or a GoogleChat ComposeTarget (for new posts).',
      };
    }

    const identity = await this.resolveGoogleChatIdentity(ctx);
    let spaceLookupFailed = false;
    const [space, memberRes] = await Promise.all([
      GetGoogleChatSpace(identity.AccessToken, target.SpaceID, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      }).catch((err) => {
        spaceLookupFailed = true;
        LogError(
          `[GoogleChatInboxProvider] Failed to verify space external policy for '${target.SpaceID}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }),
      ListGoogleChatSpaceMembers(identity.AccessToken, target.SpaceID, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      }),
    ]);

    const selfMember = identity.SelfUserKey
      ? memberRes.Members.find((m) => NormalizeGoogleChatUserKey(m.UserID) === identity.SelfUserKey)
      : undefined;
    const selfDomainId = selfMember?.DomainID ?? null;
    const selfDomainUnresolved = !selfDomainId && (memberRes.Members.length > 0 || !identity.SelfUserKey);
    const rosterUnverified =
      memberRes.MissingMembershipScope ||
      memberRes.Failed ||
      memberRes.Truncated ||
      spaceLookupFailed ||
      selfDomainUnresolved;

    const recipients = this.buildAudienceRecipientsFromMembers(
      target.SpaceID,
      memberRes.Members,
      identity,
      ctx.InternalDomains ?? [],
      {
        SpaceExternalUserAllowed: space?.ExternalUserAllowed === true,
        SelfDomainID: selfDomainId,
        SpaceLookupFailed: spaceLookupFailed,
        SelfDomainUnresolved: selfDomainUnresolved,
      },
    );

    return {
      Authoritative: true,
      Recipients: recipients,
      ...(rosterUnverified ? { MemberRosterUnverified: true } : {}),
    };
  }

  public override async ValidateOutboundDispatch(
    _ctx: InboxChannelProviderContext,
    input: InboxOutboundValidationInput,
  ): Promise<InboxOutboundValidationResult> {
    if (input.MessageKind === 'Forward') {
      return { Valid: false, ErrorMessage: 'Google Chat does not support forwarding messages directly.' };
    }
    if (input.CalendarResponse) {
      return { Valid: false, ErrorMessage: 'Google Chat does not support CalendarResponse RSVP operations.' };
    }
    if (input.Attachments && input.Attachments.length > 0) {
      return { Valid: false, ErrorMessage: 'Google Chat does not yet support outbound file attachments.' };
    }
    const target = resolveSpaceTargetFromInput(input.ThreadProviderID, input.ComposeTarget);
    if (!target) {
      return {
        Valid: false,
        ErrorMessage: 'Google Chat requires a valid target space or thread.',
      };
    }
    return { Valid: true };
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    if (input.Attachments && input.Attachments.length > 0) {
      throw new InboxChannelError(
        'GoogleChatInboxProvider.DispatchMessage does not yet support outbound file attachments.',
        'Healthy',
        'Definite',
      );
    }
    const target = resolveSpaceTargetFromInput(input.ThreadProviderID, input.ComposeTarget);
    if (!target) {
      throw new InboxChannelError(
        'Google Chat dispatch requires a valid target space or thread.',
        'Healthy',
        'Definite',
      );
    }
    const identity = await this.resolveGoogleChatIdentity(ctx);
    const created = await CreateGoogleChatMessage(identity.AccessToken, target.SpaceID, {
      Text: input.BodyPlainText,
      ThreadID: target.ThreadID,
      RequestID: input.CorrelationMessageID ?? null,
      AbortSignal: ctx.AbortSignal,
      AccountEmail: identity.ExternalEmail,
    });

    const effectiveThreadId = await this.resolveDispatchedThreadProviderId(
      identity,
      target,
      input.ThreadProviderID,
      created,
      ctx.AbortSignal,
    );

    return {
      ProviderMessageID: BuildGoogleChatMessageProviderId(target.SpaceID, created.MessageID),
      ProviderThreadID: effectiveThreadId,
      SentAt: created.CreateTime ?? new Date().toISOString(),
    };
  }

  private async resolveDispatchedThreadProviderId(
    identity: GoogleChatDelegatedIdentity,
    target: { SpaceID: string; ThreadID: string | null },
    existingThreadProviderId: string | null | undefined,
    created: GoogleChatMessage,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    // Reply to a threaded Space post: honor created.ThreadID in case REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD created a new thread.
    if (target.ThreadID) {
      return BuildGoogleChatThreadProviderId(target.SpaceID, created.ThreadID ?? target.ThreadID);
    }
    // Reply to an existing DM or Group Chat stream (`gchat-<spaceId>`): keep the unified stream thread ID.
    const existingParsed = ParseGoogleChatThreadProviderId(existingThreadProviderId);
    if (existingParsed && !existingParsed.ThreadID) {
      return BuildGoogleChatThreadProviderId(target.SpaceID, null);
    }
    // New post via ComposeTarget without ThreadID: preserve unified DM/Group Chat stream IDs vs threaded Space IDs.
    let spaceType = created.SpaceType;
    let singleUserBotDm = false;
    if (!spaceType) {
      const space = await GetGoogleChatSpace(identity.AccessToken, target.SpaceID, {
        AbortSignal: abortSignal,
        AccountEmail: identity.ExternalEmail,
      }).catch(() => null);
      if (space) {
        spaceType = space.SpaceType;
        singleUserBotDm = space.SingleUserBotDm;
      }
    }
    if (spaceType && IsGoogleChatDmOrGroup(spaceType, singleUserBotDm)) {
      return BuildGoogleChatThreadProviderId(target.SpaceID, null);
    }
    return BuildGoogleChatThreadProviderId(target.SpaceID, created.ThreadID);
  }

  public override async ApplyAction(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    if (input.Action !== 'MarkRead') {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const target = ParseGoogleChatThreadProviderId(input.ThreadProviderID);
    if (!target) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    let identity: GoogleChatDelegatedIdentity;
    try {
      identity = await this.resolveGoogleChatIdentity(ctx);
    } catch {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    const lastReadIso = await this.resolveSyncedMarkReadCursorIso(ctx, input);
    if (!lastReadIso) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }
    try {
      if (target.ThreadID) {
        try {
          await UpdateGoogleChatThreadReadState(
            identity.AccessToken,
            target.SpaceID,
            target.ThreadID,
            lastReadIso,
            { AbortSignal: ctx.AbortSignal, AccountEmail: identity.ExternalEmail },
          );
          return { Success: true, PropagatedToSource: true, UpdatedCount: 1 };
        } catch (threadErr) {
          // Never widen a failed thread-specific mark-read into a space-wide PATCH, which would
          // mark unrelated top-level messages in the same space as read.
          if (
            threadErr instanceof GoogleChatApiError &&
            (threadErr.StatusCode === 404 ||
              threadErr.StatusCode === 405 ||
              threadErr.StatusCode === 400 ||
              threadErr.StatusCode === 403 ||
              threadErr.StatusCode === 401)
          ) {
            return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
          }
          throw threadErr;
        }
      }
      await UpdateGoogleChatSpaceReadState(identity.AccessToken, target.SpaceID, lastReadIso, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      });
      return { Success: true, PropagatedToSource: true, UpdatedCount: 1 };
    } catch (err) {
      // Degrade gracefully when the user's OAuth token lacks `chat.users.readstate` scope (403/401).
      if (err instanceof GoogleChatApiError && (err.StatusCode === 403 || err.StatusCode === 401)) {
        return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
      }
      return {
        Success: false,
        PropagatedToSource: false,
        UpdatedCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async resolveSyncedMarkReadCursorIso(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<string | null> {
    if (input.CursorTimestamp && Number.isFinite(Date.parse(input.CursorTimestamp))) {
      return new Date(Date.parse(input.CursorTimestamp)).toISOString();
    }
    const threadProviderId = input.ThreadProviderID?.trim();
    if (!threadProviderId) {
      return null;
    }
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const thrRes = await rv.RunView<Pick<MJInboxThreadEntity, 'ID'>>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID = '${EscapeSQLString(threadProviderId)}'`,
          Fields: ['ID'],
          MaxRows: 1,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      const threadId = thrRes.Success ? thrRes.Results[0]?.ID : null;
      if (!threadId) {
        return null;
      }
      const msgRes = await rv.RunView<Pick<MJInboxMessageEntity, 'SentAt' | 'ReceivedAt' | 'IsDraft' | 'OutboxState'>>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ThreadID = '${EscapeSQLString(threadId)}'`,
          Fields: ['SentAt', 'ReceivedAt', 'IsDraft', 'OutboxState'],
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!msgRes.Success || msgRes.Results.length === 0) {
        return null;
      }
      let latestMs: number | null = null;
      for (const m of msgRes.Results) {
        if (m.IsDraft || m.OutboxState === 'Cancelled' || m.OutboxState === 'Failed') {
          continue;
        }
        const rawTime = m.SentAt ?? m.ReceivedAt;
        if (!rawTime) continue;
        const ms = new Date(rawTime).getTime();
        if (Number.isFinite(ms) && (latestMs === null || ms > latestMs)) {
          latestMs = ms;
        }
      }
      return latestMs !== null ? new Date(latestMs).toISOString() : null;
    } catch {
      return null;
    }
  }

  public override async AddMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Other';
    const validation = ValidateReactionAgainstCapabilities(
      this.GetReactionCapabilities(channelType),
      input.Emoji || input.ReactionType || '',
      'add',
    );
    if (validation.Valid === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: validation.ErrorMessage };
    }
    const parsedMsg = ParseGoogleChatMessageProviderId(input.ProviderMessageID);
    if (!parsedMsg) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Google Chat message is missing valid space or message identifiers.',
      };
    }
    let identity: GoogleChatDelegatedIdentity;
    try {
      identity = await this.resolveGoogleChatIdentity(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    try {
      await CreateGoogleChatReaction(
        identity.AccessToken,
        parsedMsg.SpaceID,
        parsedMsg.MessageID,
        validation.CanonicalEmoji,
        { AbortSignal: ctx.AbortSignal, AccountEmail: identity.ExternalEmail },
      );
      return { Success: true, PropagatedToSource: true };
    } catch (err) {
      if (err instanceof GoogleChatApiError && err.StatusCode === 409) {
        return { Success: true, PropagatedToSource: true };
      }
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public override async RemoveMessageReaction(
    ctx: InboxChannelProviderContext,
    input: InboxMessageReactionInput,
  ): Promise<InboxToggleReactionResult> {
    const channelType = input.ChannelType ?? 'Other';
    const validation = ValidateReactionAgainstCapabilities(
      this.GetReactionCapabilities(channelType),
      input.Emoji || input.ReactionType || '',
      'remove',
    );
    if (validation.Valid === false) {
      return { Success: false, PropagatedToSource: false, ErrorMessage: validation.ErrorMessage };
    }
    const parsedMsg = ParseGoogleChatMessageProviderId(input.ProviderMessageID);
    if (!parsedMsg) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Google Chat message is missing valid space or message identifiers.',
      };
    }
    let identity: GoogleChatDelegatedIdentity;
    try {
      identity = await this.resolveGoogleChatIdentity(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    if (!identity.SelfUserKey) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage:
          'Unable to determine your Google Chat user ID to remove your reaction. Reconnect your Google account and try again.',
      };
    }

    try {
      const lookup = await this.resolveReactionResourceForRemoval(
        identity,
        parsedMsg.SpaceID,
        parsedMsg.MessageID,
        validation.CanonicalEmoji,
        ctx.AbortSignal,
      );
      if (lookup.Status === 'truncated') {
        return {
          Success: false,
          PropagatedToSource: false,
          ErrorMessage:
            'Unable to verify or locate your reaction because this message has too many reactions to scan.',
        };
      }
      if (lookup.Status === 'not_found') {
        return { Success: true, PropagatedToSource: true };
      }
      await DeleteGoogleChatReaction(identity.AccessToken, lookup.ResourceName, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      });
      return { Success: true, PropagatedToSource: true };
    } catch (err) {
      if (err instanceof GoogleChatApiError && err.Kind === 'not_found') {
        return { Success: true, PropagatedToSource: true };
      }
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async resolveReactionResourceForRemoval(
    identity: GoogleChatDelegatedIdentity,
    spaceId: string,
    messageId: string,
    emoji: string,
    abortSignal?: AbortSignal,
  ): Promise<
    | { Status: 'found'; ResourceName: string }
    | { Status: 'not_found' }
    | { Status: 'truncated' }
  > {
    const listRes = await ListGoogleChatReactions(identity.AccessToken, spaceId, messageId, {
      UnicodeEmoji: emoji,
      UserID: `users/${identity.SelfUserKey}`,
      AbortSignal: abortSignal,
      AccountEmail: identity.ExternalEmail,
    });
    const own = listRes.Reactions.find(
      (r) => r.Emoji === emoji && NormalizeGoogleChatUserKey(r.UserID) === identity.SelfUserKey,
    );
    if (own) {
      return { Status: 'found', ResourceName: own.ResourceName };
    }
    return listRes.Truncated ? { Status: 'truncated' } : { Status: 'not_found' };
  }

  private async resolveGoogleChatIdentity(
    ctx: InboxChannelProviderContext,
  ): Promise<GoogleChatDelegatedIdentity> {
    if (!ctx.ChannelType.IsActive) {
      throw new InboxChannelError(
        `Channel type '${ctx.ChannelType.Name}' is disabled for this organization.`,
        'Disconnected',
        'Definite',
      );
    }
    const orgEnabled = await IsGoogleChatEnabledForOrg(ctx.Provider, ctx.Principal.ContextUser);
    if (!orgEnabled) {
      throw new InboxChannelError(
        'Google Chat is disabled for this organization. Ask an organization Owner to enable Google Chat in Connected Accounts.',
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
    if (!ctx.Account.UserConnectedAccountID) {
      throw new InboxChannelError(
        `Google Chat account '${ctx.Account.DisplayLabel}' is missing a linked UserConnectedAccountID.`,
        'Reauth Required',
        'Definite',
      );
    }
    const resolver = new DefaultUserDelegatedOAuthTokenResolver();
    const resolved = await resolver.ResolveTokenForCommunicationProvider(
      'Google',
      ctx.Principal.ContextUser,
      ctx.Provider,
      {
        ConnectedAccountID: ctx.Account.UserConnectedAccountID,
        SkipMailboxScopeCheck: true,
      },
    );
    if (!resolved || !UUIDsEqual(resolved.ConnectedAccountID, ctx.Account.UserConnectedAccountID)) {
      throw new InboxChannelError(
        `Connected Google account '${ctx.Account.UserConnectedAccountID}' requires re-authentication or does not belong to the caller.`,
        'Reauth Required',
        'Definite',
      );
    }
    const accessToken = resolved.AccessToken?.trim();
    if (!accessToken) {
      throw new InboxChannelError(
        'Connected Google account returned an empty OAuth access token.',
        'Reauth Required',
        'Definite',
      );
    }
    const email = resolved.ExternalEmail?.trim() || ctx.Account.AddressOrHandle?.trim() || null;
    const externalId = await this.loadConnectedAccountExternalId(ctx);
    return {
      AccessToken: accessToken,
      ExternalEmail: email,
      ExternalAccountID: externalId,
      SelfUserKey: externalId ? NormalizeGoogleChatUserKey(externalId) : null,
      WorkspaceDomain: extractEmailDomain(email),
    };
  }

  private async loadConnectedAccountExternalId(ctx: InboxChannelProviderContext): Promise<string | null> {
    const accountId = ctx.Account.UserConnectedAccountID?.trim();
    if (!accountId) return null;
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const res = await rv.RunView<{ ExternalAccountID?: string | null }>(
        {
          EntityName: 'MJ: User Connected Accounts',
          Fields: ['ExternalAccountID'],
          ExtraFilter: `ID = '${EscapeSQLString(accountId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (res.Success && res.Results[0]?.ExternalAccountID) {
        const trimmed = res.Results[0].ExternalAccountID.trim();
        return trimmed || null;
      }
    } catch {
      // Non-fatal: fall back to email matching when external account ID lookup is unavailable
    }
    return null;
  }

  private async buildDiscoverableChannelModels(
    identity: GoogleChatDelegatedIdentity,
    spaces: ReadonlyArray<GoogleChatSpace>,
    abortSignal?: AbortSignal,
  ): Promise<InboxDiscoverableChannelModel[]> {
    const channels: InboxDiscoverableChannelModel[] = [];
    let skipMembershipLookups = false;
    for (const space of spaces) {
      if (abortSignal?.aborted) break;
      const isNamedSpace = IsGoogleChatNamedSpace(space.SpaceType, space.SingleUserBotDm);
      let label = space.DisplayName;
      let memberCount: number | null = null;
      if (!label) {
        if (!skipMembershipLookups) {
          const memRes = await ListGoogleChatSpaceMembers(identity.AccessToken, space.SpaceID, {
            AbortSignal: abortSignal,
            AccountEmail: identity.ExternalEmail,
          });
          if (memRes.MissingMembershipScope) {
            skipMembershipLookups = true;
          }
          memberCount = memRes.Members.length > 0 ? memRes.Members.length : null;
          label = FormatGoogleChatSpaceLabel({
            SpaceID: space.SpaceID,
            SpaceType: space.SpaceType,
            DisplayName: space.DisplayName,
            Members: memRes.Members,
            SelfUserKey: identity.SelfUserKey,
            SelfEmail: identity.ExternalEmail,
          });
        } else {
          label = FormatGoogleChatSpaceLabel({
            SpaceID: space.SpaceID,
            SpaceType: space.SpaceType,
            DisplayName: space.DisplayName,
            Members: [],
            SelfUserKey: identity.SelfUserKey,
            SelfEmail: identity.ExternalEmail,
          });
        }
      }
      const groupName = groupNameForSpace(space);
      channels.push({
        ID: space.Name,
        Name: label,
        GroupID: groupName,
        GroupName: groupName,
        Description: space.Description,
        IsPrivate: !isNamedSpace,
        IsShared: space.ExternalUserAllowed,
        IsArchived: false,
        IsMember: true,
        MemberCount: memberCount,
        WebUrl: space.SpaceUri ?? BuildGoogleChatDeepLink(space.SpaceID, !isNamedSpace),
      });
    }
    return channels;
  }

  private handleListSpacesFailure(
    ctx: InboxChannelProviderContext,
    err: unknown,
  ): InboxChannelSyncResult {
    if (err instanceof GoogleChatApiError) {
      if (err.Kind === 'missing_scopes') {
        return {
          SyncedThreads: 0,
          SyncedMessages: 0,
          NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
          NewMessageIDs: [],
          AdminConsentRequired: true,
          MissingScopes: [...err.MissingScopes],
          ScopeStatusMessage: err.message,
        };
      }
      if (err.Kind === 'workspace_required' || err.Kind === 'api_not_enabled') {
        return {
          SyncedThreads: 0,
          SyncedMessages: 0,
          NextCursorJSON: ctx.Account.SyncCursorJSON ?? null,
          NewMessageIDs: [],
          ErrorMessage: err.message,
          ErrorHealthStatus: 'Disconnected',
          ScopeStatusMessage: err.message,
        };
      }
    }
    throw err;
  }

  private orderEligibleSpaces(
    spaces: ReadonlyArray<GoogleChatSpace>,
    policy: GoogleChatSubscriptionPolicy,
    storedCursor: GoogleChatSyncCursorState,
    forceFullSync: boolean,
  ): GoogleChatSpace[] {
    const eligible = spaces.filter((s) => ShouldSyncGoogleChatSpace(s.SpaceID, policy));
    if (forceFullSync || !storedCursor.ResumeFromSpaceID) {
      return eligible;
    }
    const idx = eligible.findIndex((s) => s.SpaceID === storedCursor.ResumeFromSpaceID);
    return idx > 0 ? [...eligible.slice(idx), ...eligible.slice(0, idx)] : eligible;
  }

  private async sweepEligibleSpaces(
    ctx: InboxChannelProviderContext,
    identity: GoogleChatDelegatedIdentity,
    eligible: ReadonlyArray<GoogleChatSpace>,
    storedCursor: GoogleChatSyncCursorState,
    lookbackFloorIso: string,
    policy: GoogleChatSubscriptionPolicy,
    forceFullSync: boolean,
  ): Promise<GoogleChatSweepOutcome> {
    const candidateState: GoogleChatSyncCursorState = {
      SpaceWatermarks: { ...storedCursor.SpaceWatermarks },
      PendingBackfills: { ...storedCursor.PendingBackfills },
      SpaceBaselines: { ...(storedCursor.SpaceBaselines ?? {}) },
      PendingReadStateThreads: { ...(storedCursor.PendingReadStateThreads ?? {}) },
    };
    const readStateGuard: GoogleChatReadStateSyncGuard = {
      ScopeUnavailable: false,
      SyncStartedAtIso: new Date().toISOString(),
    };
    const collectedItems: NormalizedSyncItem[] = [];
    const unexpectedErrors: string[] = [];
    let succeededSpaces = 0;
    let skippedCount = 0;
    let fatalError: InboxChannelError | null = null;

    let abortedEarly = false;
    for (const space of eligible) {
      if (ctx.AbortSignal?.aborted) {
        candidateState.ResumeFromSpaceID = space.SpaceID;
        abortedEarly = true;
        break;
      }
      const storedWatermark = !forceFullSync ? storedCursor.SpaceWatermarks[space.SpaceID] : undefined;
      const pendingBackfill = !forceFullSync ? storedCursor.PendingBackfills[space.SpaceID] ?? null : null;
      const priorBaselineIso = candidateState.SpaceBaselines?.[space.SpaceID] ?? null;
      const isInitialSpaceSync = !storedWatermark && !pendingBackfill && !priorBaselineIso;
      const effectiveBaselineIso = priorBaselineIso ?? readStateGuard.SyncStartedAtIso;
      const effectiveSinceIso =
        pendingBackfill?.SinceIso ??
        MaxIsoTimestamp(storedWatermark, lookbackFloorIso) ??
        lookbackFloorIso;

      const pendingReadStateThreads = storedCursor.PendingReadStateThreads?.[space.SpaceID] ?? [];

      try {
        const outcome = await this.syncSingleSpace(
          ctx,
          identity,
          space,
          effectiveSinceIso,
          lookbackFloorIso,
          pendingBackfill,
          policy,
          readStateGuard,
          isInitialSpaceSync,
          forceFullSync || Boolean(pendingBackfill),
          effectiveBaselineIso,
          pendingReadStateThreads,
        );
        succeededSpaces++;
        if (candidateState.SpaceBaselines && !candidateState.SpaceBaselines[space.SpaceID]) {
          candidateState.SpaceBaselines[space.SpaceID] = effectiveBaselineIso;
        }
        collectedItems.push(...outcome.Items);
        this.applySpaceCursorOutcome(candidateState, space.SpaceID, outcome);
      } catch (err) {
        if (ctx.AbortSignal?.aborted) {
          candidateState.ResumeFromSpaceID = space.SpaceID;
          abortedEarly = true;
          break;
        }
        if (err instanceof InboxChannelError && (err.HealthStatus === 'Throttled' || err.HealthStatus === 'Reauth Required')) {
          if (err.HealthStatus === 'Throttled') {
            candidateState.ResumeFromSpaceID = space.SpaceID;
          }
          fatalError = err;
          break;
        }
        if (err instanceof GoogleChatApiError && err.Kind === 'not_found') {
          skippedCount++;
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`[GoogleChatInboxProvider] Isolated error syncing space '${space.SpaceID}': ${msg}`);
        unexpectedErrors.push(`Space ${space.SpaceID}: ${msg}`);
      }
    }

    if (!abortedEarly && !fatalError) {
      delete candidateState.ResumeFromSpaceID;
    }

    return {
      CollectedItems: collectedItems,
      CandidateState: candidateState,
      SucceededSpaces: succeededSpaces,
      SkippedCount: skippedCount,
      UnexpectedErrors: unexpectedErrors,
      FatalError: fatalError,
    };
  }

  private applySpaceCursorOutcome(
    state: GoogleChatSyncCursorState,
    spaceId: string,
    outcome: GoogleChatSpaceSyncOutcome,
  ): void {
    if (!state.PendingReadStateThreads) {
      state.PendingReadStateThreads = {};
    }
    if (outcome.NextPendingReadStateThreads.length > 0) {
      state.PendingReadStateThreads[spaceId] = outcome.NextPendingReadStateThreads;
    } else {
      delete state.PendingReadStateThreads[spaceId];
    }
    if (outcome.PendingBackfill) {
      state.PendingBackfills[spaceId] = outcome.PendingBackfill;
      return;
    }
    delete state.PendingBackfills[spaceId];
    if (outcome.NextWatermarkIso) {
      const next = MaxIsoTimestamp(state.SpaceWatermarks[spaceId], outcome.NextWatermarkIso);
      if (next) state.SpaceWatermarks[spaceId] = next;
    }
  }

  private async syncSingleSpace(
    ctx: InboxChannelProviderContext,
    identity: GoogleChatDelegatedIdentity,
    space: GoogleChatSpace,
    effectiveSinceIso: string,
    lookbackFloorIso: string,
    pendingBackfill: GoogleChatSpacePendingBackfill | null,
    policy: GoogleChatSubscriptionPolicy,
    readStateGuard: GoogleChatReadStateSyncGuard,
    isInitialSpaceSync: boolean,
    isHistoricalBackfill: boolean,
    spaceBaselineIso: string,
    pendingReadStateThreads: ReadonlyArray<string>,
  ): Promise<GoogleChatSpaceSyncOutcome> {
    const pageRes = await ListGoogleChatMessages(identity.AccessToken, space.SpaceID, {
      SinceIso: effectiveSinceIso,
      InitialPageToken: pendingBackfill?.PageToken ?? null,
      AbortSignal: ctx.AbortSignal,
      AccountEmail: identity.ExternalEmail,
    });

    let highestCreateTime = pendingBackfill?.HighestCreateTime ?? null;
    for (const msg of pageRes.Messages) {
      highestCreateTime = MaxIsoTimestamp(highestCreateTime, msg.CreateTime ?? msg.LastUpdateTime);
    }

    const nextPendingBackfill: GoogleChatSpacePendingBackfill | null =
      pageRes.NextPageToken && !pageRes.Aborted
        ? {
            SinceIso: effectiveSinceIso,
            PageToken: pageRes.NextPageToken,
            HighestCreateTime: highestCreateTime,
          }
        : pageRes.Aborted && pendingBackfill
          ? pendingBackfill
          : null;

    const keptMessages = await this.filterMessagesBySubscriptionMode(
      ctx,
      identity,
      space,
      pageRes.Messages,
      policy.FilterMode,
      lookbackFloorIso,
    );

    const localUnreadThreads =
      !isInitialSpaceSync && !readStateGuard.ScopeUnavailable
        ? await this.loadLocalUnreadThreadsForSpace(ctx, space.SpaceID)
        : [];
    const localUnreadThreadIds = localUnreadThreads
      .map((t) => ParseGoogleChatThreadProviderId(t.ProviderThreadID)?.ThreadID ?? null)
      .filter((tid): tid is string => Boolean(tid));
    const hasReadStateWork =
      localUnreadThreads.length > 0 || pendingReadStateThreads.length > 0;

    // Avoid calling spaces.members.list on quiet spaces, while still reconciling native read
    // states for any locally unread or deferred threads when no new messages arrived.
    if (keptMessages.length === 0) {
      let nextPendingReadState: string[] = [...pendingReadStateThreads];
      if (hasReadStateWork && !readStateGuard.ScopeUnavailable) {
        const readStates = await this.fetchSpaceAndThreadReadStates(
          ctx,
          identity,
          space,
          [],
          readStateGuard,
          [...pendingReadStateThreads, ...localUnreadThreadIds],
        );
        nextPendingReadState = readStates.DeferredThreadIDs;
        if (!readStateGuard.ScopeUnavailable && localUnreadThreads.length > 0) {
          await this.reconcileLocalUnreadThreadsWithReadStates(
            ctx,
            localUnreadThreads,
            readStates.SpaceLastReadTimeIso,
            readStates.ThreadLastReadByThreadId,
          );
        }
      }
      return {
        Items: [],
        NextWatermarkIso: pageRes.Aborted ? null : highestCreateTime,
        PendingBackfill: nextPendingBackfill,
        NextPendingReadStateThreads: nextPendingReadState,
      };
    }

    const [memberRes, readStates] = await Promise.all([
      ListGoogleChatSpaceMembers(identity.AccessToken, space.SpaceID, {
        AbortSignal: ctx.AbortSignal,
        AccountEmail: identity.ExternalEmail,
      }),
      this.fetchSpaceAndThreadReadStates(
        ctx,
        identity,
        space,
        keptMessages,
        readStateGuard,
        [...pendingReadStateThreads, ...localUnreadThreadIds],
      ),
    ]);
    if (!readStateGuard.ScopeUnavailable && localUnreadThreads.length > 0) {
      await this.reconcileLocalUnreadThreadsWithReadStates(
        ctx,
        localUnreadThreads,
        readStates.SpaceLastReadTimeIso,
        readStates.ThreadLastReadByThreadId,
      );
    }
    const memberByKey = new Map<string, GoogleChatMemberIdentity>();
    for (const m of memberRes.Members) {
      memberByKey.set(NormalizeGoogleChatUserKey(m.UserID), m);
    }
    const selfDomainId = identity.SelfUserKey
      ? (memberByKey.get(identity.SelfUserKey)?.DomainID ?? null)
      : null;
    const memberRosterUnverified =
      memberRes.MissingMembershipScope || memberRes.Failed || memberRes.Truncated || !selfDomainId;

    const spaceLabel = FormatGoogleChatSpaceLabel({
      SpaceID: space.SpaceID,
      SpaceType: space.SpaceType,
      DisplayName: space.DisplayName,
      Members: memberRes.Members,
      SelfUserKey: identity.SelfUserKey,
      SelfEmail: identity.ExternalEmail,
    });

    const isNamedSpace = IsGoogleChatNamedSpace(space.SpaceType, space.SingleUserBotDm);
    const firstTextByThreadId = new Map<string, string>();
    const latestSelfMsByThreadKey = new Map<string, number>();
    for (const msg of keptMessages) {
      const key = msg.ThreadID || msg.MessageID;
      if (!firstTextByThreadId.has(key) && msg.Text.trim()) {
        firstTextByThreadId.set(key, msg.Text);
      }
      const senderKey = NormalizeGoogleChatUserKey(msg.SenderUserID);
      if (identity.SelfUserKey && senderKey && senderKey === identity.SelfUserKey) {
        const selfThreadKey = isNamedSpace ? key : space.SpaceID;
        const msgMs = Date.parse(msg.CreateTime ?? msg.LastUpdateTime ?? '');
        const prev = latestSelfMsByThreadKey.get(selfThreadKey);
        if (Number.isFinite(msgMs) && (prev === undefined || msgMs > prev)) {
          latestSelfMsByThreadKey.set(selfThreadKey, msgMs);
        }
      }
    }

    const items = keptMessages.map((msg) => {
      const selfThreadKey = isNamedSpace ? (msg.ThreadID || msg.MessageID) : space.SpaceID;
      const threadLastReadIso =
        msg.ThreadID ? (readStates.ThreadLastReadByThreadId.get(msg.ThreadID) ?? null) : null;
      return this.mapMessageToNormalizedSyncItem(
        ctx,
        identity,
        space,
        spaceLabel,
        memberRes.Members,
        memberByKey,
        selfDomainId,
        memberRosterUnverified,
        firstTextByThreadId,
        msg,
        {
          SpaceLastReadTimeIso: readStates.SpaceLastReadTimeIso,
          ThreadLastReadTimeIso: threadLastReadIso,
          ReadStateScopeUnavailable: readStateGuard.ScopeUnavailable,
          IsInitialSpaceSync: isInitialSpaceSync,
          IsHistoricalBackfill: isHistoricalBackfill,
          SpaceBaselineIso: spaceBaselineIso,
          LatestSelfMessageMs: latestSelfMsByThreadKey.get(selfThreadKey) ?? null,
        },
      );
    });

    return {
      Items: items,
      NextWatermarkIso: pageRes.Aborted ? null : highestCreateTime,
      PendingBackfill: nextPendingBackfill,
      NextPendingReadStateThreads: readStates.DeferredThreadIDs,
    };
  }

  private async loadLocalUnreadThreadsForSpace(
    ctx: InboxChannelProviderContext,
    spaceId: string,
  ): Promise<MJInboxThreadEntity[]> {
    try {
      const spacePrefix = BuildGoogleChatThreadProviderId(spaceId, null);
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const res = await rv.RunView<MJInboxThreadEntity>(
        {
          EntityName: 'MJ: Inbox Threads',
          ExtraFilter:
            `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ` +
            `(ProviderThreadID = '${EscapeSQLString(spacePrefix)}' OR ProviderThreadID LIKE '${EscapeSQLString(spacePrefix)}::%') AND ` +
            `(IsRead = 0 OR UnreadCount > 0)`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      );
      if (!res.Success || !Array.isArray(res.Results)) {
        return [];
      }
      return res.Results.filter((t) => {
        if (!t || HasPendingLocalReadStatePush(t.ID)) {
          return false;
        }
        const parsed = ParseGoogleChatThreadProviderId(t.ProviderThreadID);
        if (!parsed || parsed.SpaceID !== spaceId) {
          return false;
        }
        return !t.IsRead || (t.UnreadCount ?? 0) > 0;
      });
    } catch {
      return [];
    }
  }

  private async reconcileLocalUnreadThreadsWithReadStates(
    ctx: InboxChannelProviderContext,
    unreadThreads: ReadonlyArray<MJInboxThreadEntity>,
    spaceLastReadTimeIso: string | null,
    threadLastReadByThreadId: ReadonlyMap<string, string>,
  ): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    for (const thread of unreadThreads) {
      if (ctx.AbortSignal?.aborted || HasPendingLocalReadStatePush(thread.ID)) {
        continue;
      }
      const parsed = ParseGoogleChatThreadProviderId(thread.ProviderThreadID);
      const threadLastReadIso = parsed?.ThreadID
        ? (threadLastReadByThreadId.get(parsed.ThreadID) ?? null)
        : null;
      const effectiveLastReadIso = MaxIsoTimestamp(spaceLastReadTimeIso, threadLastReadIso);
      if (!effectiveLastReadIso) {
        continue;
      }
      const lastReadMs = Date.parse(effectiveLastReadIso);
      if (!Number.isFinite(lastReadMs)) {
        continue;
      }
      const msgRes = await rv.RunView<MJInboxMessageEntity>(
        {
          EntityName: 'MJ: Inbox Messages',
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ThreadID = '${EscapeSQLString(thread.ID)}'`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'entity_object',
        },
        ctx.Principal.ContextUser,
      );
      if (!msgRes.Success || !Array.isArray(msgRes.Results)) {
        continue;
      }
      let remainingUnread = 0;
      let anyUpdated = false;
      for (const msg of msgRes.Results) {
        if (msg.ThreadID && !UUIDsEqual(msg.ThreadID, thread.ID)) {
          continue;
        }
        if (msg.IsDraft || msg.OutboxState === 'Cancelled' || msg.OutboxState === 'Failed') {
          continue;
        }
        if (msg.Direction !== 'Inbound' || msg.IsRead) {
          continue;
        }
        const rawTime = msg.SentAt ?? msg.ReceivedAt;
        const msgMs = rawTime ? new Date(rawTime).getTime() : Number.NaN;
        if (Number.isFinite(msgMs) && msgMs <= lastReadMs) {
          msg.IsRead = true;
          anyUpdated = true;
          if (typeof msg.Save === 'function') {
            await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Messages'], () => msg.Save());
          }
        } else {
          remainingUnread++;
        }
      }
      if (anyUpdated || (thread.UnreadCount ?? 0) !== remainingUnread || Boolean(thread.IsRead) !== (remainingUnread === 0)) {
        thread.UnreadCount = remainingUnread;
        thread.IsRead = remainingUnread === 0;
        if (typeof thread.Save === 'function') {
          await RunInInboxServerWriteScope(ctx.Principal.UserID, ['MJ: Inbox Threads'], () => thread.Save());
        }
      }
    }
  }

  private async fetchSpaceAndThreadReadStates(
    ctx: InboxChannelProviderContext,
    identity: GoogleChatDelegatedIdentity,
    space: GoogleChatSpace,
    messages: ReadonlyArray<GoogleChatMessage>,
    readStateGuard: GoogleChatReadStateSyncGuard,
    priorityThreadIds: ReadonlyArray<string> = [],
  ): Promise<{
    SpaceLastReadTimeIso: string | null;
    ThreadLastReadByThreadId: Map<string, string>;
    DeferredThreadIDs: string[];
  }> {
    const threadLastReadByThreadId = new Map<string, string>();
    if (readStateGuard.ScopeUnavailable || ctx.AbortSignal?.aborted) {
      return {
        SpaceLastReadTimeIso: null,
        ThreadLastReadByThreadId: threadLastReadByThreadId,
        DeferredThreadIDs: [],
      };
    }

    let spaceLastReadTimeIso: string | null = null;
    try {
      const spaceReadState: GoogleChatReadState | null = await GetGoogleChatSpaceReadState(
        identity.AccessToken,
        space.SpaceID,
        { AbortSignal: ctx.AbortSignal, AccountEmail: identity.ExternalEmail },
      );
      spaceLastReadTimeIso = spaceReadState?.LastReadTime ?? null;
    } catch (err) {
      if (err instanceof GoogleChatApiError && (err.StatusCode === 403 || err.StatusCode === 401)) {
        readStateGuard.ScopeUnavailable = true;
      }
      return {
        SpaceLastReadTimeIso: null,
        ThreadLastReadByThreadId: threadLastReadByThreadId,
        DeferredThreadIDs: [],
      };
    }

    if (!IsGoogleChatNamedSpace(space.SpaceType, space.SingleUserBotDm)) {
      return {
        SpaceLastReadTimeIso: spaceLastReadTimeIso,
        ThreadLastReadByThreadId: threadLastReadByThreadId,
        DeferredThreadIDs: [],
      };
    }

    const allDistinctThreadIds: string[] = [];
    const seen = new Set<string>();
    const enqueueThread = (rawTid: string | null | undefined): void => {
      const tid = rawTid?.trim();
      if (tid && !seen.has(tid)) {
        seen.add(tid);
        allDistinctThreadIds.push(tid);
      }
    };
    for (const tid of priorityThreadIds) {
      enqueueThread(tid);
    }
    for (const msg of messages) {
      enqueueThread(msg.ThreadID);
    }

    const batchToQuery = allDistinctThreadIds.slice(0, MAX_GOOGLE_CHAT_THREAD_READSTATE_LOOKUPS);
    const deferredThreadIds = allDistinctThreadIds.slice(MAX_GOOGLE_CHAT_THREAD_READSTATE_LOOKUPS);

    for (let i = 0; i < batchToQuery.length; i++) {
      const threadId = batchToQuery[i]!;
      if (readStateGuard.ScopeUnavailable || ctx.AbortSignal?.aborted) {
        if (!readStateGuard.ScopeUnavailable) {
          deferredThreadIds.unshift(...batchToQuery.slice(i));
        }
        break;
      }
      try {
        const threadReadState = await GetGoogleChatThreadReadState(
          identity.AccessToken,
          space.SpaceID,
          threadId,
          { AbortSignal: ctx.AbortSignal, AccountEmail: identity.ExternalEmail },
        );
        if (threadReadState?.LastReadTime) {
          threadLastReadByThreadId.set(threadId, threadReadState.LastReadTime);
        }
      } catch (err) {
        if (err instanceof GoogleChatApiError && (err.StatusCode === 403 || err.StatusCode === 401)) {
          readStateGuard.ScopeUnavailable = true;
          break;
        }
        // Non-fatal per-thread readState failure: continue with spaceReadState / pre-sync fallback.
      }
    }

    return {
      SpaceLastReadTimeIso: spaceLastReadTimeIso,
      ThreadLastReadByThreadId: threadLastReadByThreadId,
      DeferredThreadIDs: readStateGuard.ScopeUnavailable ? [] : deferredThreadIds,
    };
  }

  private async filterMessagesBySubscriptionMode(
    ctx: InboxChannelProviderContext,
    identity: GoogleChatDelegatedIdentity,
    space: GoogleChatSpace,
    messages: ReadonlyArray<GoogleChatMessage>,
    filterMode: GoogleChatSubscriptionPolicy['FilterMode'],
    lookbackFloorIso: string,
  ): Promise<GoogleChatMessage[]> {
    if (filterMode === 'all_messages' || IsGoogleChatDmOrGroup(space.SpaceType, space.SingleUserBotDm)) {
      return [...messages];
    }
    const selfUserKey = identity.SelfUserKey;
    if (!selfUserKey) return [];

    const newlyTriggeredThreadIds = new Set<string>();
    const allCandidateThreadIds = new Set<string>();
    for (const msg of messages) {
      const threadKey = msg.ThreadID || msg.MessageID;
      allCandidateThreadIds.add(threadKey);
      const isAuthor = NormalizeGoogleChatUserKey(msg.SenderUserID) === selfUserKey;
      const mentionsMe = msg.MentionedUserIDs.some((id) => NormalizeGoogleChatUserKey(id) === selfUserKey);
      if (isAuthor || mentionsMe) {
        newlyTriggeredThreadIds.add(threadKey);
      }
    }

    const existingSyncedThreadIds =
      allCandidateThreadIds.size > 0
        ? await this.findExistingSyncedThreadIds(ctx, space.SpaceID, allCandidateThreadIds)
        : new Set<string>();

    const matchedThreadIds = new Set<string>([...newlyTriggeredThreadIds, ...existingSyncedThreadIds]);
    const keptById = new Map<string, GoogleChatMessage>();
    for (const msg of messages) {
      if (matchedThreadIds.has(msg.ThreadID || msg.MessageID)) {
        keptById.set(msg.MessageID, msg);
      }
    }

    // Backfill prior messages (bounded to the org lookback window) for newly mentioned/participating Space threads.
    const lookbackFloorMs = Date.parse(lookbackFloorIso);
    const threadsToBackfill = [...newlyTriggeredThreadIds]
      .filter((tid) => !existingSyncedThreadIds.has(tid))
      .slice(0, MAX_GOOGLE_CHAT_THREAD_BACKFILLS_PER_SPACE);

    for (const threadId of threadsToBackfill) {
      if (ctx.AbortSignal?.aborted) break;
      try {
        const history = await ListGoogleChatThreadMessages(identity.AccessToken, space.SpaceID, threadId, {
          AbortSignal: ctx.AbortSignal,
          AccountEmail: identity.ExternalEmail,
        });
        for (const histMsg of history) {
          const histMs = Date.parse(histMsg.CreateTime ?? histMsg.LastUpdateTime ?? '');
          if (Number.isFinite(lookbackFloorMs) && Number.isFinite(histMs) && histMs < lookbackFloorMs) {
            continue;
          }
          if (!keptById.has(histMsg.MessageID)) {
            keptById.set(histMsg.MessageID, histMsg);
          }
        }
      } catch (err) {
        LogError(
          `[GoogleChatInboxProvider] Non-fatal thread history backfill error for space '${space.SpaceID}' thread '${threadId}': ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return [...keptById.values()].sort((a, b) => {
      const aMs = Date.parse(a.CreateTime ?? a.LastUpdateTime ?? '') || 0;
      const bMs = Date.parse(b.CreateTime ?? b.LastUpdateTime ?? '') || 0;
      return aMs - bMs;
    });
  }

  private async findExistingSyncedThreadIds(
    ctx: InboxChannelProviderContext,
    spaceId: string,
    candidateThreadIds: ReadonlySet<string>,
  ): Promise<Set<string>> {
    const matched = new Set<string>();
    const providerToThread = new Map<string, string>();
    for (const tid of candidateThreadIds) {
      providerToThread.set(BuildGoogleChatThreadProviderId(spaceId, tid), tid);
    }
    if (providerToThread.size === 0) return matched;
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const isOrgShared = ctx.Account.AccountScope === 'Org Shared';
      const lookupUser = isOrgShared
        ? await WellKnownUserSource.Instance.GetSystemUserOr(ctx.Provider, ctx.Principal.ContextUser)
        : ctx.Principal.ContextUser;
      const inList = [...providerToThread.keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
      const existing = await rv.RunView<{ ProviderThreadID: string }>(
        {
          EntityName: 'MJ: Inbox Threads',
          Fields: ['ProviderThreadID'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderThreadID IN (${inList})`,
          MaxRows: providerToThread.size,
          ResultType: 'simple',
        },
        lookupUser,
      );
      if (existing.Success) {
        for (const row of existing.Results) {
          const tid = providerToThread.get(row.ProviderThreadID);
          if (tid) matched.add(tid);
        }
      }
    } catch {
      // Non-fatal fallback: keep direct mention/participation matches only.
    }
    return matched;
  }

  private mapMessageToNormalizedSyncItem(
    ctx: InboxChannelProviderContext,
    identity: GoogleChatDelegatedIdentity,
    space: GoogleChatSpace,
    spaceLabel: string,
    members: ReadonlyArray<GoogleChatMemberIdentity>,
    memberByKey: ReadonlyMap<string, GoogleChatMemberIdentity>,
    selfDomainId: string | null,
    memberRosterUnverified: boolean,
    firstTextByThreadId: ReadonlyMap<string, string>,
    msg: GoogleChatMessage,
    readStateCtx: Omit<GoogleChatMessageReadStateInput, 'IsOutbound' | 'MessageCreateTimeIso'>,
  ): NormalizedSyncItem {
    const isNamedSpace = IsGoogleChatNamedSpace(space.SpaceType, space.SingleUserBotDm);
    const threadKey = isNamedSpace ? (msg.ThreadID || msg.MessageID) : null;
    const providerThreadId = BuildGoogleChatThreadProviderId(space.SpaceID, threadKey);
    const senderKey = NormalizeGoogleChatUserKey(msg.SenderUserID);
    const memberInfo = senderKey ? memberByKey.get(senderKey) : undefined;
    const isOutbound = Boolean(identity.SelfUserKey && senderKey && senderKey === identity.SelfUserKey);

    const senderName =
      msg.SenderDisplayName ||
      memberInfo?.DisplayName ||
      (isOutbound ? ctx.Principal.ContextUser.Name : null) ||
      msg.SenderUserID ||
      'Google Chat User';
    const senderAddress =
      memberInfo?.Email ||
      (isOutbound ? (identity.ExternalEmail || ctx.Account.AddressOrHandle || ctx.Principal.ContextUser.Email) : null) ||
      msg.SenderUserID;

    const subject = DeriveGoogleChatThreadSubject({
      IsNamedSpace: isNamedSpace,
      SpaceLabel: spaceLabel,
      FirstMessageText: firstTextByThreadId.get(msg.ThreadID || msg.MessageID) ?? msg.Text,
    });

    const eventMs = Date.parse(msg.CreateTime ?? msg.LastUpdateTime ?? '');
    const eventDate = Number.isFinite(eventMs) ? new Date(eventMs) : new Date();
    const attachments: PersistedInboxAttachmentMetadata[] = msg.Attachments.map((att, idx) => ({
      ID: att.Name || att.DriveFileID || `gchat-att-${msg.MessageID}-${idx}`,
      FileName: att.FileName,
      ContentType: att.ContentType,
      SizeBytes: 0,
      IsInline: false,
      ...(att.DownloadUri ? { ExternalUrl: att.DownloadUri } : {}),
    }));
    const reactions = MapGoogleChatReactions(msg.ReactionSummaries, null, identity.SelfUserKey);
    const selfDomainLower = selfDomainId?.trim().toLowerCase() || null;
    const hasCrossDomainOrConsumerMember = Boolean(
      selfDomainLower &&
        members.some((m) => {
          const key = NormalizeGoogleChatUserKey(m.UserID);
          if (identity.SelfUserKey && key === identity.SelfUserKey) return false;
          const mDom = m.DomainID?.trim().toLowerCase() || null;
          if (!m.IsBot && !mDom) return true; // consumer @gmail.com / non-Workspace guest
          return Boolean(mDom && mDom !== selfDomainLower);
        }),
    );
    const senderDomainLower = (msg.SenderDomainID ?? memberInfo?.DomainID ?? '').trim().toLowerCase() || null;
    const isBotSender = (msg.SenderType ?? '').trim().toUpperCase() === 'BOT' || memberInfo?.IsBot === true;
    const senderIsExternal =
      !isOutbound &&
      !isBotSender &&
      (selfDomainLower
        ? !senderDomainLower || senderDomainLower !== selfDomainLower
        : true);
    const isExternalSpace = space.ExternalUserAllowed || hasCrossDomainOrConsumerMember || senderIsExternal;
    // Fail closed on inbound Tier-0 prompt-injection sanitization when membership/domain cannot be verified.
    const shouldSanitizeExternalInbound = !isOutbound && (isExternalSpace || memberRosterUnverified);
    const sanitizer = shouldSanitizeExternalInbound
      ? SanitizeInboundInboxMessageTier0({ Subject: subject, BodyPlainText: msg.Text, BodyHTML: null })
      : null;

    const spaceWebUrl = space.SpaceUri ?? BuildGoogleChatDeepLink(space.SpaceID, !isNamedSpace);
    const deepLink = isNamedSpace ? spaceWebUrl : null;
    const readState = ResolveGoogleChatMessageReadState({
      IsOutbound: isOutbound,
      MessageCreateTimeIso: msg.CreateTime ?? msg.LastUpdateTime ?? null,
      ...readStateCtx,
    });

    return {
      ProviderThreadID: providerThreadId,
      ProviderMessageID: BuildGoogleChatMessageProviderId(space.SpaceID, msg.MessageID),
      SourceChannelKind: 'Other',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: senderName,
      SenderAddress: senderAddress,
      Recipients: this.buildAudienceRecipientsFromMembers(
        space.SpaceID,
        members,
        identity,
        ctx.InternalDomains ?? [],
        {
          SpaceExternalUserAllowed: space.ExternalUserAllowed,
          SelfDomainID: selfDomainId,
          SelfDomainUnresolved: memberRosterUnverified,
        },
      ),
      Subject: subject,
      BodyPlainText: msg.Text,
      BodyHTML: null,
      ...(attachments.length > 0 ? { Attachments: attachments } : {}),
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: readState.IsRead,
      HasExplicitReadState: readState.HasExplicitReadState,
      IsArchived: false,
      OutboundVerified: isOutbound,
      ...(isExternalSpace ? { AuthoritativeIsExternal: true } : {}),
      ...(sanitizer
        ? {
            TrustState: sanitizer.SanitizerStatus === 'Held' ? 'Quarantined' : 'Untrusted',
            SanitizerStatus: sanitizer.SanitizerStatus,
            SanitizerSummaryJSON: JSON.stringify(sanitizer.Summary),
          }
        : {}),
      ExtraMetadata: {
        source: 'GoogleChat',
        conversationModel: isNamedSpace ? 'channel-threaded' : 'chat-stream',
        ...(isNamedSpace
          ? {
              containerName: identity.WorkspaceDomain ?? 'Google Chat',
              subContainerName: spaceLabel,
              ...(deepLink ? { containerDeepLinkUrl: deepLink } : {}),
            }
          : {
              isDirectMessage: true,
            }),
        ...(spaceWebUrl ? { webUrl: spaceWebUrl } : {}),
        googleChatSpaceId: space.SpaceID,
        googleChatSpaceType: space.SpaceType,
        googleChatThreadId: msg.ThreadID,
        googleChatMessageName: msg.Name,
        ...(memberInfo?.AvatarUrl ? { senderAvatarUrl: memberInfo.AvatarUrl } : {}),
        reactions,
        ...(sanitizer ? { isExternalGoogleChat: true, sanitizerStatus: sanitizer.SanitizerStatus } : {}),
      },
      CursorTimestampMs: eventDate.getTime(),
    };
  }

  private buildAudienceRecipientsFromMembers(
    spaceId: string,
    members: ReadonlyArray<GoogleChatMemberIdentity>,
    identity: GoogleChatDelegatedIdentity,
    internalDomains: ReadonlyArray<string>,
    externalCtx?: {
      SpaceExternalUserAllowed?: boolean;
      SelfDomainID?: string | null;
      SpaceLookupFailed?: boolean;
      SelfDomainUnresolved?: boolean;
    },
  ): InboxRecipient[] {
    const spaceAllowsExternal = externalCtx?.SpaceExternalUserAllowed === true;
    const spaceLookupFailed = externalCtx?.SpaceLookupFailed === true;
    const selfDomainLower = externalCtx?.SelfDomainID?.trim().toLowerCase() || null;
    const selfDomainUnresolved = externalCtx?.SelfDomainUnresolved === true || !selfDomainLower;

    const raw: InboxRecipient[] = [];
    for (const m of members) {
      const key = NormalizeGoogleChatUserKey(m.UserID);
      if (identity.SelfUserKey && key === identity.SelfUserKey) continue;
      const memberDomainLower = m.DomainID?.trim().toLowerCase() || null;
      // Fail closed:
      // - When selfDomainLower is known: human members missing domainId (e.g. consumer @gmail.com guests)
      //   or carrying a different domainId are external.
      // - When selfDomainLower is unknown: non-bot members cannot be verified as internal, so fail closed.
      const isCrossDomainOrConsumer = selfDomainLower
        ? (!m.IsBot && !memberDomainLower) || Boolean(memberDomainLower && memberDomainLower !== selfDomainLower)
        : !m.IsBot && selfDomainUnresolved;
      const isExternal = isCrossDomainOrConsumer || spaceAllowsExternal || spaceLookupFailed;
      raw.push({
        Address: m.Email || m.UserID,
        Name: m.DisplayName || undefined,
        ExternalUserID: m.UserID,
        Role: 'To',
        IsExternal: isExternal,
      });
    }
    if (raw.length === 0) {
      return [
        {
          Address: BuildGoogleChatSpaceAudienceAddress(spaceId),
          Name: 'Google Chat Space',
          Role: 'To',
          IsExternal: spaceAllowsExternal || spaceLookupFailed,
        },
      ];
    }
    const emailRecipients = raw.filter((r) => !isOpaqueChatAddress(r.Address));
    const opaqueRecipients = raw.filter((r) => isOpaqueChatAddress(r.Address));
    const classifiedEmails = ClassifyRecipientsServerSide(emailRecipients, internalDomains).map((r, idx) => ({
      ...r,
      IsExternal: r.IsExternal || Boolean(emailRecipients[idx]?.IsExternal),
    }));
    return [...classifiedEmails, ...opaqueRecipients];
  }

  private async persistAndFinalizeSync(
    ctx: InboxChannelProviderContext,
    storedCursor: GoogleChatSyncCursorState,
    sweep: GoogleChatSweepOutcome,
    eligibleCount: number,
  ): Promise<InboxChannelSyncResult> {
    const sorted = sweep.CollectedItems.sort(
      (a, b) => (a.CursorTimestampMs ?? 0) - (b.CursorTimestampMs ?? 0),
    );
    if (sorted.length === 0 && ctx.AbortSignal?.aborted && !sweep.FatalError) {
      const nextCursorJson = SerializeGoogleChatSyncCursor(
        ctx.Account.SyncCursorJSON,
        sweep.CandidateState,
      );
      return {
        SyncedThreads: 0,
        SyncedMessages: 0,
        NextCursorJSON: nextCursorJson,
        NewMessageIDs: [],
      };
    }
    const persisted = await PersistNormalizedSyncItems(ctx, sorted, 'GoogleChatInboxProvider.SyncAccount');
    const finalCursorState: GoogleChatSyncCursorState = persisted.ErrorMessage
      ? {
          ...storedCursor,
          ...(sweep.CandidateState.ResumeFromSpaceID
            ? { ResumeFromSpaceID: sweep.CandidateState.ResumeFromSpaceID }
            : {}),
        }
      : sweep.CandidateState;
    const nextCursorJson = SerializeGoogleChatSyncCursor(
      persisted.NextCursorJSON ?? ctx.Account.SyncCursorJSON,
      finalCursorState,
    );

    const allFailedUnexpected =
      eligibleCount > 0 &&
      sweep.SucceededSpaces === 0 &&
      sweep.SkippedCount === 0 &&
      sweep.UnexpectedErrors.length > 0;

    const errors: string[] = [];
    if (sweep.FatalError) errors.push(sweep.FatalError.message);
    if (persisted.ErrorMessage) errors.push(persisted.ErrorMessage);
    if (allFailedUnexpected) errors.push(...sweep.UnexpectedErrors);

    const effectiveHealth =
      sweep.FatalError?.HealthStatus ??
      persisted.ErrorHealthStatus ??
      (allFailedUnexpected ? 'Disconnected' : undefined);
    const effectiveRetryAfter = sweep.FatalError?.RetryAfterSeconds ?? persisted.RetryAfterSeconds;

    return {
      ...persisted,
      NextCursorJSON: nextCursorJson,
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; '), ErrorHealthStatus: effectiveHealth } : {}),
      ...(effectiveRetryAfter !== undefined ? { RetryAfterSeconds: effectiveRetryAfter } : {}),
    };
  }
}
