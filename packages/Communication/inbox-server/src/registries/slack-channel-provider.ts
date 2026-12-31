import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  EmojiToSlackShortcode,
  SlackShortcodeToEmoji,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
  type InboxChannelType,
  type InboxReactionCapabilities,
} from '@memberjunction/inbox-core';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  InboxChannelError,
  ParseRetryAfterSeconds,
  type InboxChannelCapabilities,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxMessageReaction,
  type InboxMessageReactionInput,
  type InboxToggleReactionResult,
} from './base-channel-provider.js';
import { ParseSlackThreadProviderId } from './local-json-multisource-helpers.js';

/** Base URL for Slack Web API RPC endpoints (`reactions.add`, `reactions.remove`, etc.). */
export const SLACK_WEB_API_BASE_URL = 'https://slack.com/api';

/** Raw Slack message reaction object as returned by `conversations.history` / `reactions.get`. */
export interface SlackRawReaction {
  name?: string | null;
  count?: number | null;
  users?: ReadonlyArray<string> | null;
}

function stripOuterColons(value: string): string {
  const trimmed = value.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed[start] === ':') start++;
  while (end > start && trimmed[end - 1] === ':') end--;
  return trimmed.slice(start, end);
}

/** Resolved Slack user profile descriptor for enriching synced reaction rosters. */
export interface SlackReactionUserProfile {
  Name: string;
  Email?: string;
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
  if (!Array.isArray(rawReactions) || rawReactions.length === 0) {
    return [];
  }
  const selfLower = (selfSlackUserId ?? '').trim().toLowerCase();
  const out: InboxMessageReaction[] = [];

  for (const raw of rawReactions) {
    const name = stripOuterColons(raw?.name ?? '');
    if (!name) continue;
    const emoji = SlackShortcodeToEmoji(name);
    const rawUsers = Array.isArray(raw.users) ? raw.users.filter((u): u is string => typeof u === 'string' && u.trim().length > 0) : [];
    const users = rawUsers.map((uid) => {
      const profile = displayNamesByUserId?.get(uid);
      const resolvedName =
        typeof profile === 'string'
          ? profile.trim() || uid
          : profile?.Name?.trim() || uid;
      const resolvedEmail = typeof profile === 'object' && profile?.Email?.trim() ? profile.Email.trim() : undefined;
      const isSelf = selfLower.length > 0 && uid.trim().toLowerCase() === selfLower;
      return {
        ID: uid,
        Name: resolvedName,
        ...(resolvedEmail ? { Email: resolvedEmail } : {}),
        ...(isSelf ? { IsSelf: true } : {}),
      };
    });
    const count = typeof raw.count === 'number' && raw.count > 0 ? raw.count : users.length;
    if (count <= 0) continue;
    const reactedByMe =
      selfLower.length > 0 && rawUsers.some((u) => u.trim().toLowerCase() === selfLower);
    out.push({
      Emoji: emoji,
      ReactionType: name,
      Count: count,
      Users: users,
      ReactedByMe: reactedByMe,
    });
  }
  return out;
}

function parseSlackReactionTarget(input: InboxMessageReactionInput): {
  Channel: string;
  Timestamp: string;
} {
  let channel = '';
  let timestamp = '';

  if (input.MetadataJSON) {
    try {
      const meta = JSON.parse(input.MetadataJSON) as {
        slackChannelId?: string;
        slackMessageTs?: string;
        channelId?: string;
        ts?: string;
      };
      if (meta.slackChannelId?.trim()) channel = meta.slackChannelId.trim();
      else if (meta.channelId?.trim()) channel = meta.channelId.trim();
      if (meta.slackMessageTs?.trim()) timestamp = meta.slackMessageTs.trim();
      else if (meta.ts?.trim()) timestamp = meta.ts.trim();
    } catch {
      // fall back to provider ID parsing
    }
  }

  const rawThread = input.ThreadProviderID.trim();
  if (!channel && rawThread.startsWith('slack-')) {
    const rest = rawThread.slice('slack-'.length);
    const colonIdx = rest.indexOf(':');
    channel = (colonIdx >= 0 ? rest.slice(0, colonIdx) : rest).trim();
  }

  const rawMsg = input.ProviderMessageID.trim();
  if (!timestamp && rawMsg) {
    const prefix = channel ? `slack-${channel}-` : '';
    if (prefix && rawMsg.startsWith(prefix)) {
      timestamp = rawMsg.slice(prefix.length).trim();
    } else if (rawMsg.startsWith('slack-')) {
      const parts = rawMsg.split('-');
      if (parts.length >= 3) {
        if (!channel) channel = parts[1]!.trim();
        timestamp = parts.slice(2).join('-').trim();
      }
    } else {
      timestamp = rawMsg;
    }
  }

  return { Channel: channel, Timestamp: timestamp };
}

/**
 * First-party Slack channel provider supporting full unrestricted emoji reactions
 * (`AllowedEmojis: null`) via Slack Web API `reactions.add` / `reactions.remove`.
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
    EditableMessages: true,
    PushTransport: 'SocketMode',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 90,
    DeletionSemantics: 'NativeSoftDelete',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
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

  public override GetReactionCapabilities(channelType: InboxChannelType): InboxReactionCapabilities {
    if (channelType === 'Slack') {
      return {
        Supported: true,
        AllowedEmojis: null,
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

  public async SyncAccount(
    _ctx: InboxChannelProviderContext,
    _forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    throw new InboxChannelError(
      'SlackInboxProvider.SyncAccount is not yet implemented for live Slack workspaces.',
      'Disconnected',
      'Definite',
    );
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
    const target = parseSlackReactionTarget({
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
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel: channelId,
        text: input.BodyPlainText,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      }),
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

  private async resolveSlackAccessToken(ctx: InboxChannelProviderContext): Promise<string> {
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
    return accessToken;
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
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: validation.ErrorMessage,
      };
    }

    const { Channel, Timestamp } = parseSlackReactionTarget(input);
    if (!Channel || !Timestamp) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: 'Slack message is missing channel or message timestamp metadata.',
      };
    }

    const shortcode = EmojiToSlackShortcode(validation.CanonicalEmoji);
    if (!shortcode) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Unable to map reaction '${validation.CanonicalEmoji}' to a Slack emoji shortcode.`,
      };
    }

    let accessToken: string;
    try {
      accessToken = await this.resolveSlackAccessToken(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const endpoint = action === 'remove' ? 'reactions.remove' : 'reactions.add';
    try {
      const res = await fetch(`${SLACK_WEB_API_BASE_URL}/${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify({
          channel: Channel,
          timestamp: Timestamp,
          name: shortcode,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && payload.ok) {
        return { Success: true, PropagatedToSource: true };
      }
      // Treat Slack's idempotent already-in-target-state errors as success.
      if (
        (action === 'add' && payload.error === 'already_reacted') ||
        (action === 'remove' && payload.error === 'no_reaction')
      ) {
        return { Success: true, PropagatedToSource: true };
      }
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Slack ${endpoint} failed: ${payload.error || `HTTP ${res.status}`}`,
      };
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: `Slack ${endpoint} request failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
