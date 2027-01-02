import { LogError, RunView, WellKnownUserSource } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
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
import { SanitizeInboundInboxMessageTier0 } from '../security/inbox-tier0-sanitizer.js';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  ClassifyRecipientsServerSide,
  InboxChannelError,
  PersistNormalizedSyncItems,
  ResolveEffectiveSyncReceivedAfter,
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
  GoogleChatApiError,
  ListGoogleChatMessages,
  ListGoogleChatReactions,
  ListGoogleChatSpaceMembers,
  ListGoogleChatSpaces,
  type GoogleChatMessage,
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
  type GoogleChatErrorKind,
  type GoogleChatMessage,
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
  GOOGLE_CHAT_REACTIONS_SCOPE,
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
    const threadId = composeTarget.ThreadID ? ExtractGoogleChatThreadId(composeTarget.ThreadID) : null;
    return { SpaceID: spaceId, ThreadID: threadId };
  }
  return ParseGoogleChatThreadProviderId(threadProviderId);
}

function extractCachedReactionResourceName(
  metadataJson: string | null | undefined,
  emoji: string,
): string | null {
  if (!metadataJson || !metadataJson.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const map = (parsed as Record<string, unknown>)['googleChatReactionResources'];
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    const val = (map as Record<string, unknown>)[emoji];
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

/**
 * First-party Google Chat channel provider (`GoogleChat`) backed by the Google Chat REST API v1
 * (`https://chat.googleapis.com/v1`) using the user's delegated Google Workspace OAuth connection.
 *
 * - Opt-in at the organization level (`MJ: Inbox Channel Types.IsActive` defaults to `false`).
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
    SupportsQuoteReply: true,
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
    DeletionSemantics: 'NativeSoftDelete',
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
    const memberRes = await ListGoogleChatSpaceMembers(identity.AccessToken, target.SpaceID, {
      AbortSignal: ctx.AbortSignal,
      AccountEmail: identity.ExternalEmail,
    });
    const recipients = this.buildAudienceRecipientsFromMembers(
      target.SpaceID,
      memberRes.Members,
      identity,
      ctx.InternalDomains ?? [],
    );

    return {
      Authoritative: true,
      Recipients: recipients,
      ...(memberRes.MissingMembershipScope ? { MemberRosterUnverified: true } : {}),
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
      AbortSignal: ctx.AbortSignal,
      AccountEmail: identity.ExternalEmail,
    });
    const effectiveThreadId =
      input.ThreadProviderID?.trim() ||
      BuildGoogleChatThreadProviderId(target.SpaceID, created.ThreadID);
    return {
      ProviderMessageID: BuildGoogleChatMessageProviderId(target.SpaceID, created.MessageID),
      ProviderThreadID: effectiveThreadId,
      SentAt: created.CreateTime ?? new Date().toISOString(),
    };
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

    try {
      const resourceName = await this.resolveReactionResourceForRemoval(
        identity,
        parsedMsg.SpaceID,
        parsedMsg.MessageID,
        validation.CanonicalEmoji,
        input.MetadataJSON,
        ctx.AbortSignal,
      );
      if (!resourceName) {
        return { Success: true, PropagatedToSource: true };
      }
      await DeleteGoogleChatReaction(identity.AccessToken, resourceName, {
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
    metadataJson: string | null | undefined,
    abortSignal?: AbortSignal,
  ): Promise<string | null> {
    const cached = extractCachedReactionResourceName(metadataJson, emoji);
    if (cached) return cached;

    const reactions = await ListGoogleChatReactions(identity.AccessToken, spaceId, messageId, {
      UnicodeEmoji: emoji,
      AbortSignal: abortSignal,
      AccountEmail: identity.ExternalEmail,
    });
    const own = reactions.find((r) => {
      if (r.Emoji !== emoji) return false;
      if (!identity.SelfUserKey) return true;
      return NormalizeGoogleChatUserKey(r.UserID) === identity.SelfUserKey;
    });
    return own?.ResourceName ?? null;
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
    for (const space of spaces) {
      if (abortSignal?.aborted) break;
      const isNamedSpace = IsGoogleChatNamedSpace(space.SpaceType, space.SingleUserBotDm);
      let label = space.DisplayName;
      let memberCount: number | null = null;
      if (!label) {
        const memRes = await ListGoogleChatSpaceMembers(identity.AccessToken, space.SpaceID, {
          AbortSignal: abortSignal,
          AccountEmail: identity.ExternalEmail,
        });
        memberCount = memRes.Members.length > 0 ? memRes.Members.length : null;
        label = FormatGoogleChatSpaceLabel({
          SpaceID: space.SpaceID,
          SpaceType: space.SpaceType,
          DisplayName: space.DisplayName,
          Members: memRes.Members,
          SelfUserKey: identity.SelfUserKey,
          SelfEmail: identity.ExternalEmail,
        });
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
    };
    const collectedItems: NormalizedSyncItem[] = [];
    const unexpectedErrors: string[] = [];
    let succeededSpaces = 0;
    let skippedCount = 0;
    let fatalError: InboxChannelError | null = null;

    for (const space of eligible) {
      if (ctx.AbortSignal?.aborted) break;
      const storedWatermark = !forceFullSync ? storedCursor.SpaceWatermarks[space.SpaceID] : undefined;
      const pendingBackfill = !forceFullSync ? storedCursor.PendingBackfills[space.SpaceID] ?? null : null;
      const effectiveSinceIso =
        pendingBackfill?.SinceIso ??
        MaxIsoTimestamp(storedWatermark, lookbackFloorIso) ??
        lookbackFloorIso;

      try {
        const outcome = await this.syncSingleSpace(
          ctx,
          identity,
          space,
          effectiveSinceIso,
          pendingBackfill,
          policy,
        );
        succeededSpaces++;
        collectedItems.push(...outcome.Items);
        this.applySpaceCursorOutcome(candidateState, space.SpaceID, outcome);
      } catch (err) {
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
    pendingBackfill: GoogleChatSpacePendingBackfill | null,
    policy: GoogleChatSubscriptionPolicy,
  ): Promise<GoogleChatSpaceSyncOutcome> {
    const memberRes = await ListGoogleChatSpaceMembers(identity.AccessToken, space.SpaceID, {
      AbortSignal: ctx.AbortSignal,
      AccountEmail: identity.ExternalEmail,
    });
    const memberByKey = new Map<string, GoogleChatMemberIdentity>();
    for (const m of memberRes.Members) {
      memberByKey.set(NormalizeGoogleChatUserKey(m.UserID), m);
    }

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
      space,
      pageRes.Messages,
      policy.FilterMode,
      identity.SelfUserKey,
    );

    if (keptMessages.length === 0) {
      return {
        Items: [],
        NextWatermarkIso: pageRes.Aborted ? null : highestCreateTime,
        PendingBackfill: nextPendingBackfill,
      };
    }

    const spaceLabel = FormatGoogleChatSpaceLabel({
      SpaceID: space.SpaceID,
      SpaceType: space.SpaceType,
      DisplayName: space.DisplayName,
      Members: memberRes.Members,
      SelfUserKey: identity.SelfUserKey,
      SelfEmail: identity.ExternalEmail,
    });

    const firstTextByThreadId = new Map<string, string>();
    for (const msg of keptMessages) {
      const key = msg.ThreadID || msg.MessageID;
      if (!firstTextByThreadId.has(key) && msg.Text.trim()) {
        firstTextByThreadId.set(key, msg.Text);
      }
    }

    const items = keptMessages.map((msg) =>
      this.mapMessageToNormalizedSyncItem(
        ctx,
        identity,
        space,
        spaceLabel,
        memberRes.Members,
        memberByKey,
        firstTextByThreadId,
        msg,
      ),
    );

    return {
      Items: items,
      NextWatermarkIso: pageRes.Aborted ? null : highestCreateTime,
      PendingBackfill: nextPendingBackfill,
    };
  }

  private async filterMessagesBySubscriptionMode(
    ctx: InboxChannelProviderContext,
    space: GoogleChatSpace,
    messages: ReadonlyArray<GoogleChatMessage>,
    filterMode: GoogleChatSubscriptionPolicy['FilterMode'],
    selfUserKey: string | null,
  ): Promise<GoogleChatMessage[]> {
    if (filterMode === 'all_messages' || IsGoogleChatDmOrGroup(space.SpaceType, space.SingleUserBotDm)) {
      return [...messages];
    }
    if (!selfUserKey) return [];

    const matchedThreadIds = new Set<string>();
    const unmatchedThreadIds = new Set<string>();
    for (const msg of messages) {
      const threadKey = msg.ThreadID || msg.MessageID;
      const isAuthor = NormalizeGoogleChatUserKey(msg.SenderUserID) === selfUserKey;
      const mentionsMe = msg.MentionedUserIDs.some((id) => NormalizeGoogleChatUserKey(id) === selfUserKey);
      if (isAuthor || mentionsMe) {
        matchedThreadIds.add(threadKey);
        unmatchedThreadIds.delete(threadKey);
      } else if (!matchedThreadIds.has(threadKey)) {
        unmatchedThreadIds.add(threadKey);
      }
    }

    if (unmatchedThreadIds.size > 0) {
      const existing = await this.findExistingSyncedThreadIds(ctx, space.SpaceID, unmatchedThreadIds);
      for (const id of existing) matchedThreadIds.add(id);
    }

    return messages.filter((msg) => matchedThreadIds.has(msg.ThreadID || msg.MessageID));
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
    firstTextByThreadId: ReadonlyMap<string, string>,
    msg: GoogleChatMessage,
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
    const isExternalSpace = space.ExternalUserAllowed;
    const shouldSanitizeExternalInbound = isExternalSpace && !isOutbound;
    const sanitizer = shouldSanitizeExternalInbound
      ? SanitizeInboundInboxMessageTier0({ Subject: subject, BodyPlainText: msg.Text, BodyHTML: null })
      : null;

    const deepLink = isNamedSpace
      ? (space.SpaceUri ?? BuildGoogleChatDeepLink(space.SpaceID, false))
      : null;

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
      ),
      Subject: subject,
      BodyPlainText: msg.Text,
      BodyHTML: null,
      ...(attachments.length > 0 ? { Attachments: attachments } : {}),
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: isOutbound,
      HasExplicitReadState: isOutbound,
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
  ): InboxRecipient[] {
    const raw: InboxRecipient[] = [];
    for (const m of members) {
      const key = NormalizeGoogleChatUserKey(m.UserID);
      if (identity.SelfUserKey && key === identity.SelfUserKey) continue;
      raw.push({
        Address: m.Email || m.UserID,
        Name: m.DisplayName || undefined,
        ExternalUserID: m.UserID,
        Role: 'To',
        IsExternal: false,
      });
    }
    if (raw.length === 0) {
      return [
        {
          Address: BuildGoogleChatSpaceAudienceAddress(spaceId),
          Name: 'Google Chat Space',
          Role: 'To',
          IsExternal: false,
        },
      ];
    }
    const emailRecipients = raw.filter((r) => !isOpaqueChatAddress(r.Address));
    const opaqueRecipients = raw.filter((r) => isOpaqueChatAddress(r.Address));
    return [
      ...ClassifyRecipientsServerSide(emailRecipients, internalDomains),
      ...opaqueRecipients,
    ];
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
    const persisted = await PersistNormalizedSyncItems(ctx, sorted, 'GoogleChatInboxProvider.SyncAccount');
    const finalCursorState = persisted.ErrorMessage ? storedCursor : sweep.CandidateState;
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
