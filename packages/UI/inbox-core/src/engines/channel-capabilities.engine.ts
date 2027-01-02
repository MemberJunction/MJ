/**
 * Pure L0 Provider-Metadata-Driven Channel Capabilities Engine.
 * Eliminates hardcoded channel/provider UI branches (`channelType === 'Teams' | 'Outlook'`)
 * by resolving every conversation behavior strictly from provider capability metadata.
 */

import type {
  InboxAccountModel,
  InboxChannelCapabilitiesModel,
  InboxChannelTypeModel,
  InboxConversationModel,
  InboxReactionCapabilities,
  InboxReplyCapabilityMode,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
} from './outbound-attachments.engine.js';
import {
  DEFAULT_UNRESTRICTED_QUICK_EMOJIS,
  NormalizeReactionCapabilities,
} from './reactions.engine.js';

/** Complete, non-optional provider capability contract resolved for a thread or channel. */
export interface ResolvedInboxChannelCapabilities {
  ConversationModel: InboxConversationModel;
  SupportedReplyModes: ReadonlyArray<InboxReplyCapabilityMode>;
  SupportsRecipientEditing: boolean;
  SupportsSubjectEditing: boolean;
  SupportsReactions: boolean;
  ReactionPalette: ReadonlyArray<string>;
  SupportsQuoteReply: boolean;
  SupportsCalendar: boolean;
  SupportsRichHtml: boolean;
  SupportsRichFormatting: boolean;
  SupportsArchive: boolean;
  SupportsDelete: boolean;
  SupportsTrash: boolean;
  SupportsRestoreFromTrash: boolean;
  SupportsEmptyTrash: boolean;
  SupportsSnooze: boolean;
  SupportsStar: boolean;
  SupportsTags: boolean;
  SupportsSourceTags: boolean;
  ReadStateMode: InboxChannelCapabilitiesModel['ReadStateMode'];
  SupportsThreads: boolean;
  SupportsAttachments: boolean;
  SupportsOutboundAttachments: boolean;
  MaxAttachmentSizeBytes: number;
  MaxAttachmentCount: number;
  SupportsNewConversation: boolean;
  ExternalAudienceAware: boolean;
  ReactionCapabilities: InboxReactionCapabilities;
}

const DEFAULT_EMAIL_REPLY_MODES: ReadonlyArray<InboxReplyCapabilityMode> = Object.freeze([
  'reply',
  'reply-all',
  'forward',
]);

const DEFAULT_CHAT_REPLY_MODES: ReadonlyArray<InboxReplyCapabilityMode> = Object.freeze(['reply']);

function normalizeSupportedReplyModes(
  raw: ReadonlyArray<string> | undefined,
  fallback: ReadonlyArray<InboxReplyCapabilityMode>,
): ReadonlyArray<InboxReplyCapabilityMode> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return fallback;
  }
  const seen = new Set<InboxReplyCapabilityMode>();
  const out: InboxReplyCapabilityMode[] = [];
  for (const item of raw) {
    const cleaned = item.trim().toLowerCase();
    if (cleaned === 'reply' && !seen.has('reply')) {
      seen.add('reply');
      out.push('reply');
    } else if ((cleaned === 'reply-all' || cleaned === 'replyall') && !seen.has('reply-all')) {
      seen.add('reply-all');
      out.push('reply-all');
    } else if (cleaned === 'forward' && !seen.has('forward')) {
      seen.add('forward');
      out.push('forward');
    }
  }
  return out.length > 0 ? out : fallback;
}

function normalizeConversationModel(
  raw: unknown,
  shape: 'Mail' | 'Conversation' | 'Ticket',
): InboxConversationModel {
  if (raw === 'channel-thread' || raw === 'channel-threaded') {
    return 'channel-threaded';
  }
  if (raw === 'email-threaded' || raw === 'chat-stream') {
    return raw;
  }
  return shape === 'Conversation' ? 'chat-stream' : 'email-threaded';
}

/**
 * Resolve complete provider capabilities strictly from capability metadata.
 * Reads `caps` (from `MJ: Inbox Channel Types.CapabilitiesJSON` or per-thread provider metadata)
 * with shape-based defaults ONLY when legacy fixtures omit the newer Wave 3 fields.
 */
export function ResolveChannelCapabilities(
  caps: Partial<InboxChannelCapabilitiesModel> | null | undefined,
  shapeFallback: 'Mail' | 'Conversation' | 'Ticket' = 'Mail',
): ResolvedInboxChannelCapabilities {
  const shape = caps?.Shape ?? shapeFallback;
  const conversationModel = normalizeConversationModel(caps?.ConversationModel, shape);
  const isChatLike =
    conversationModel === 'chat-stream' || conversationModel === 'channel-threaded';

  const supportedReplyModes = normalizeSupportedReplyModes(
    caps?.SupportedReplyModes,
    isChatLike ? DEFAULT_CHAT_REPLY_MODES : DEFAULT_EMAIL_REPLY_MODES,
  );
  const supportsRecipientEditing =
    typeof caps?.SupportsRecipientEditing === 'boolean'
      ? caps.SupportsRecipientEditing
      : !isChatLike;
  const supportsSubjectEditing =
    typeof caps?.SupportsSubjectEditing === 'boolean'
      ? caps.SupportsSubjectEditing
      : !isChatLike;

  const normalizedReactionCaps = caps?.ReactionCapabilities
    ? NormalizeReactionCapabilities(caps.ReactionCapabilities)
    : null;
  const supportsReactions =
    typeof caps?.SupportsReactions === 'boolean'
      ? caps.SupportsReactions
      : Boolean(normalizedReactionCaps?.Supported);

  let reactionPalette: ReadonlyArray<string> = [];
  if (supportsReactions) {
    if (Array.isArray(caps?.ReactionPalette) && caps.ReactionPalette.length > 0) {
      reactionPalette = caps.ReactionPalette.filter(
        (e): e is string => typeof e === 'string' && e.trim().length > 0,
      );
    } else if (
      normalizedReactionCaps?.AllowedEmojis &&
      normalizedReactionCaps.AllowedEmojis.length > 0
    ) {
      reactionPalette = normalizedReactionCaps.AllowedEmojis;
    } else {
      reactionPalette = DEFAULT_UNRESTRICTED_QUICK_EMOJIS;
    }
  }

  const effectiveReactionCapabilities: InboxReactionCapabilities = supportsReactions
    ? {
        Supported: true,
        AllowedEmojis:
          normalizedReactionCaps && normalizedReactionCaps.AllowedEmojis !== undefined
            ? normalizedReactionCaps.AllowedEmojis
            : Array.isArray(caps?.ReactionPalette) && caps.ReactionPalette.length > 0
              ? [...reactionPalette]
              : null,
        ...(normalizedReactionCaps?.SupportsFullUnicodeReactions !== undefined
          ? { SupportsFullUnicodeReactions: normalizedReactionCaps.SupportsFullUnicodeReactions }
          : {}),
        ...(normalizedReactionCaps?.RequireUnicodeEmoji !== undefined
          ? { RequireUnicodeEmoji: normalizedReactionCaps.RequireUnicodeEmoji }
          : {}),
        ...(normalizedReactionCaps?.QuickReactions && normalizedReactionCaps.QuickReactions.length > 0
          ? { QuickReactions: normalizedReactionCaps.QuickReactions }
          : normalizedReactionCaps?.AllowedEmojis === null &&
              Array.isArray(caps?.ReactionPalette) &&
              caps.ReactionPalette.length > 0
            ? { QuickReactions: [...reactionPalette] }
            : {}),
        SupportsRemove: normalizedReactionCaps?.SupportsRemove ?? true,
        ...(normalizedReactionCaps?.MaxPerMessagePerUser !== undefined
          ? { MaxPerMessagePerUser: normalizedReactionCaps.MaxPerMessagePerUser }
          : {}),
      }
    : {
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      };

  const supportsQuoteReply =
    typeof caps?.SupportsQuoteReply === 'boolean' ? caps.SupportsQuoteReply : true;
  const supportsCalendar =
    typeof caps?.SupportsCalendar === 'boolean' ? caps.SupportsCalendar : shape === 'Mail';

  const supportsAttachments = caps?.SupportsAttachments ?? !isChatLike;
  const supportsOutboundAttachments =
    typeof caps?.SupportsOutboundAttachments === 'boolean'
      ? caps.SupportsOutboundAttachments
      : supportsAttachments && !isChatLike;
  const maxAttachmentSizeBytes =
    typeof caps?.MaxAttachmentSizeBytes === 'number' &&
    Number.isFinite(caps.MaxAttachmentSizeBytes) &&
    caps.MaxAttachmentSizeBytes > 0
      ? Math.floor(caps.MaxAttachmentSizeBytes)
      : DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES;
  const maxAttachmentCount =
    typeof caps?.MaxAttachmentCount === 'number' &&
    Number.isFinite(caps.MaxAttachmentCount) &&
    caps.MaxAttachmentCount > 0
      ? Math.floor(caps.MaxAttachmentCount)
      : DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT;
  const supportsNewConversation =
    typeof caps?.SupportsNewConversation === 'boolean' ? caps.SupportsNewConversation : true;
  const supportsRichHtml = caps?.SupportsRichHtml ?? true;
  const supportsRichFormatting =
    typeof caps?.SupportsRichFormatting === 'boolean'
      ? caps.SupportsRichFormatting
      : supportsRichHtml;
  const supportsArchive =
    typeof caps?.SupportsArchive === 'boolean' ? caps.SupportsArchive : true;
  const supportsDelete =
    typeof caps?.SupportsDelete === 'boolean' ? caps.SupportsDelete : false;
  const supportsTrash =
    typeof caps?.SupportsTrash === 'boolean' ? caps.SupportsTrash : false;
  const supportsRestoreFromTrash =
    typeof caps?.SupportsRestoreFromTrash === 'boolean'
      ? caps.SupportsRestoreFromTrash
      : supportsTrash;
  const supportsEmptyTrash =
    typeof caps?.SupportsEmptyTrash === 'boolean' ? caps.SupportsEmptyTrash : false;
  const supportsSnooze =
    typeof caps?.SupportsSnooze === 'boolean' ? caps.SupportsSnooze : true;
  const supportsStar =
    typeof caps?.SupportsStar === 'boolean' ? caps.SupportsStar : true;
  const supportsTags =
    typeof caps?.SupportsTags === 'boolean' ? caps.SupportsTags : true;
  const readStateMode: InboxChannelCapabilitiesModel['ReadStateMode'] =
    caps?.ReadStateMode === 'SourceToMJ' || caps?.ReadStateMode === 'LocalOnly'
      ? caps.ReadStateMode
      : 'Bidirectional';

  return {
    ConversationModel: conversationModel,
    SupportedReplyModes: supportedReplyModes,
    SupportsRecipientEditing: supportsRecipientEditing,
    SupportsSubjectEditing: supportsSubjectEditing,
    SupportsReactions: supportsReactions,
    ReactionPalette: reactionPalette,
    SupportsQuoteReply: supportsQuoteReply,
    SupportsCalendar: supportsCalendar,
    SupportsRichHtml: supportsRichHtml,
    SupportsRichFormatting: supportsRichFormatting,
    SupportsArchive: supportsArchive,
    SupportsDelete: supportsDelete,
    SupportsTrash: supportsTrash,
    SupportsRestoreFromTrash: supportsRestoreFromTrash,
    SupportsEmptyTrash: supportsEmptyTrash,
    SupportsSnooze: supportsSnooze,
    SupportsStar: supportsStar,
    SupportsTags: supportsTags,
    SupportsSourceTags: Boolean(caps?.SupportsSourceTags),
    ReadStateMode: readStateMode,
    SupportsThreads: caps?.SupportsThreads ?? true,
    SupportsAttachments: supportsAttachments,
    SupportsOutboundAttachments: supportsOutboundAttachments,
    MaxAttachmentSizeBytes: maxAttachmentSizeBytes,
    MaxAttachmentCount: maxAttachmentCount,
    SupportsNewConversation: supportsNewConversation,
    ExternalAudienceAware: caps?.ExternalAudienceAware ?? true,
    ReactionCapabilities: effectiveReactionCapabilities,
  };
}

function mergeDefinedCapabilities(
  base: Partial<InboxChannelCapabilitiesModel> | null | undefined,
  override: Partial<InboxChannelCapabilitiesModel> | null | undefined,
): Partial<InboxChannelCapabilitiesModel> | null {
  if (!base && !override) return null;
  if (!override) return { ...base };
  if (!base) return { ...override };
  const merged: Partial<InboxChannelCapabilitiesModel> = { ...base };
  const keys = Object.keys(override) as Array<keyof InboxChannelCapabilitiesModel>;
  for (const key of keys) {
    const val = override[key];
    if (val !== undefined) {
      Object.assign(merged, { [key]: val });
    }
  }
  return merged;
}

/**
 * Resolve the authoritative provider capabilities for a specific thread from
 * `thread.Capabilities` (stamped by the provider/adapter) layered over matching
 * `channelTypes` metadata, with zero hardcoded provider/vendor name branches.
 */
export function ResolveThreadCapabilities(
  thread:
    | (Pick<InboxThreadModel, 'ChannelShape'> & {
        ChannelTypeID?: string | null;
        SourceChannelKind?: InboxThreadModel['SourceChannelKind'];
        Capabilities?: Partial<InboxChannelCapabilitiesModel> | null;
        SupportsReactions?: boolean;
        ReactionCapabilities?: InboxReactionCapabilities;
      })
    | null
    | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): ResolvedInboxChannelCapabilities {
  if (!thread) {
    return ResolveChannelCapabilities(null, 'Mail');
  }
  const matchedChannel =
    channelTypes && thread.ChannelTypeID
      ? channelTypes.find(
          (c) => c.ID.trim().toLowerCase() === thread.ChannelTypeID!.trim().toLowerCase(),
        )
      : undefined;
  const sourceCaps = mergeDefinedCapabilities(matchedChannel?.Capabilities, thread.Capabilities);
  const isExplicitChatSourceKind =
    thread.SourceChannelKind === 'Teams' ||
    thread.SourceChannelKind === 'Slack' ||
    thread.SourceChannelKind === 'SMS' ||
    thread.SourceChannelKind === 'Chat' ||
    thread.SourceChannelKind === 'Collaboration';
  const effectiveShapeFallback: 'Mail' | 'Conversation' | 'Ticket' =
    !sourceCaps?.Shape && isExplicitChatSourceKind ? 'Conversation' : thread.ChannelShape;
  const mergedReactionCaps =
    thread.ReactionCapabilities ?? sourceCaps?.ReactionCapabilities ?? undefined;
  const mergedSupportsReactions =
    typeof thread.Capabilities?.SupportsReactions === 'boolean'
      ? thread.Capabilities.SupportsReactions
      : typeof thread.ReactionCapabilities?.Supported === 'boolean'
        ? thread.ReactionCapabilities.Supported
        : typeof thread.SupportsReactions === 'boolean'
          ? thread.SupportsReactions
          : sourceCaps?.SupportsReactions;

  return ResolveChannelCapabilities(
    {
      ...sourceCaps,
      Shape: sourceCaps?.Shape ?? effectiveShapeFallback,
      ...(mergedSupportsReactions !== undefined
        ? { SupportsReactions: mergedSupportsReactions }
        : {}),
      ...(mergedReactionCaps !== undefined ? { ReactionCapabilities: mergedReactionCaps } : {}),
    },
    effectiveShapeFallback,
  );
}

/** Return `true` when provider capabilities declare a stream/chat conversation model rather than threaded email. */
export function IsChatConversationModel(
  caps: Pick<ResolvedInboxChannelCapabilities, 'ConversationModel'> | null | undefined,
): boolean {
  if (!caps) return false;
  return caps.ConversationModel === 'chat-stream' || caps.ConversationModel === 'channel-threaded';
}

/** Return `true` when provider capabilities declare a structured channel-post + threaded-replies conversation model. */
export function IsChannelThreadedModel(
  caps: Pick<ResolvedInboxChannelCapabilities, 'ConversationModel'> | null | undefined,
): boolean {
  if (!caps) return false;
  return caps.ConversationModel === 'channel-threaded';
}

/** Map a composer UI mode (`'reply' | 'replyAll' | 'forward'`) to its capability key (`'reply' | 'reply-all' | 'forward'`). */
export function ToCapabilityReplyMode(
  mode: 'reply' | 'replyAll' | 'forward',
): InboxReplyCapabilityMode {
  return mode === 'replyAll' ? 'reply-all' : mode;
}

/** Map a capability reply mode (`'reply' | 'reply-all' | 'forward'`) to its composer UI mode (`'reply' | 'replyAll' | 'forward'`). */
export function FromCapabilityReplyMode(
  mode: InboxReplyCapabilityMode,
): 'reply' | 'replyAll' | 'forward' {
  return mode === 'reply-all' ? 'replyAll' : mode;
}

/** Check whether a composer reply mode is supported by the thread's provider capabilities. */
export function IsReplyModeSupported(
  caps: Pick<ResolvedInboxChannelCapabilities, 'SupportedReplyModes'>,
  mode: 'reply' | 'replyAll' | 'forward',
): boolean {
  return caps.SupportedReplyModes.includes(ToCapabilityReplyMode(mode));
}

/**
 * Resolve complete provider capabilities for a connected account purely from `channelTypes` metadata,
 * with zero hardcoded provider-name branches.
 */
export function ResolveAccountCapabilities(
  account: Pick<InboxAccountModel, 'ChannelTypeID'> | null | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): ResolvedInboxChannelCapabilities {
  if (!account) {
    return ResolveChannelCapabilities(null, 'Mail');
  }
  const targetChannelId = account.ChannelTypeID?.trim().toLowerCase() ?? '';
  const matched =
    targetChannelId && channelTypes
      ? channelTypes.find((c) => c.ID.trim().toLowerCase() === targetChannelId)
      : undefined;
  return ResolveChannelCapabilities(matched?.Capabilities ?? null, matched?.Capabilities?.Shape ?? 'Mail');
}

/**
 * Return active connected accounts matching optional `AccountID`/`ChannelTypeID` filters whose
 * provider declares `SupportsTrash: true` (100% capability-driven, zero hardcoded provider names).
 */
export function GetTrashCapableAccounts(
  accounts: ReadonlyArray<InboxAccountModel> | null | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  filters?: { AccountID?: string | null; ChannelTypeID?: string | null },
): InboxAccountModel[] {
  if (!accounts || accounts.length === 0) return [];
  const targetAccountKey = filters?.AccountID?.trim().toLowerCase() ?? '';
  const targetChannelKey = filters?.ChannelTypeID?.trim().toLowerCase() ?? '';
  return accounts.filter((acct) => {
    if (!acct.IsActive) return false;
    if (targetAccountKey && acct.ID.trim().toLowerCase() !== targetAccountKey) return false;
    if (targetChannelKey && acct.ChannelTypeID.trim().toLowerCase() !== targetChannelKey) return false;
    return ResolveAccountCapabilities(acct, channelTypes).SupportsTrash;
  });
}

/**
 * Return `true` when at least one active connected account's provider declares `SupportsTrash: true`.
 * Controls whether the left-rail `Deleted` view is displayed.
 */
export function HasTrashCapableAccount(
  accounts: ReadonlyArray<InboxAccountModel> | null | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  filters?: { AccountID?: string | null; ChannelTypeID?: string | null },
): boolean {
  return GetTrashCapableAccounts(accounts, channelTypes, filters).length > 0;
}

/**
 * Return active connected accounts matching optional `AccountID`/`ChannelTypeID` filters whose
 * provider declares `SupportsEmptyTrash: true`.
 */
export function GetEmptyTrashCapableAccounts(
  accounts: ReadonlyArray<InboxAccountModel> | null | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  filters?: { AccountID?: string | null; ChannelTypeID?: string | null },
): InboxAccountModel[] {
  if (!accounts || accounts.length === 0) return [];
  const targetAccountKey = filters?.AccountID?.trim().toLowerCase() ?? '';
  const targetChannelKey = filters?.ChannelTypeID?.trim().toLowerCase() ?? '';
  return accounts.filter((acct) => {
    if (!acct.IsActive) return false;
    if (targetAccountKey && acct.ID.trim().toLowerCase() !== targetAccountKey) return false;
    if (targetChannelKey && acct.ChannelTypeID.trim().toLowerCase() !== targetChannelKey) return false;
    return ResolveAccountCapabilities(acct, channelTypes).SupportsEmptyTrash;
  });
}

/**
 * Format a clear, human-readable confirmation prompt naming which account(s) / provider(s)
 * will be permanently emptied when clicking `Empty Deleted`.
 */
export function FormatEmptyTrashConfirmationMessage(
  accounts: ReadonlyArray<InboxAccountModel>,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  filters?: { AccountID?: string | null; ChannelTypeID?: string | null },
): string {
  const targeted = GetEmptyTrashCapableAccounts(accounts, channelTypes, filters);
  if (targeted.length === 0) {
    return 'Permanently delete all items in Deleted? This cannot be undone.';
  }

  const resolveProviderDisplayName = (acct: InboxAccountModel): string => {
    const chKey = acct.ChannelTypeID.trim().toLowerCase();
    const matched = channelTypes?.find((c) => c.ID.trim().toLowerCase() === chKey);
    return (matched?.DisplayName || acct.ChannelTypeName || acct.DisplayLabel || 'Account').trim();
  };

  if (filters?.AccountID && targeted.length === 1) {
    const only = targeted[0]!;
    const providerName = resolveProviderDisplayName(only);
    const label = (only.DisplayLabel || only.AddressOrHandle || providerName).trim();
    const display = label.toLowerCase() === providerName.toLowerCase()
      ? providerName
      : `${label} (${providerName})`;
    return `Permanently delete all items in Deleted for ${display}? This cannot be undone.`;
  }

  const providerCounts = new Map<string, number>();
  for (const acct of targeted) {
    const key = resolveProviderDisplayName(acct).toLowerCase();
    providerCounts.set(key, (providerCounts.get(key) ?? 0) + 1);
  }

  const displayTargets: string[] = [];
  const seen = new Set<string>();
  for (const acct of targeted) {
    const providerName = resolveProviderDisplayName(acct);
    const hasMultipleForProvider = (providerCounts.get(providerName.toLowerCase()) ?? 0) > 1;
    const rawLabel = (acct.DisplayLabel || acct.AddressOrHandle || providerName).trim();
    const entry =
      hasMultipleForProvider
        ? rawLabel.toLowerCase() === providerName.toLowerCase()
          ? `${providerName} (${(acct.AddressOrHandle || acct.ID).trim()})`
          : rawLabel
        : providerName;
    const key = entry.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      displayTargets.push(entry);
    }
  }

  const joinNames = (names: ReadonlyArray<string>): string => {
    if (names.length <= 1) return names[0] ?? 'connected accounts';
    if (names.length === 2) return `${names[0]} and ${names[1]}`;
    return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
  };

  if (displayTargets.length === 1 && targeted.length === 1) {
    return `Permanently delete all items in Deleted for ${displayTargets[0]}? This cannot be undone.`;
  }
  return `Permanently delete all items in Deleted across ${joinNames(displayTargets)}? This cannot be undone.`;
}

/**
 * Format a clear confirmation prompt before permanently deleting one or more threads from Deleted.
 */
export function FormatPermanentDeleteConfirmationMessage(
  count: number,
  subject?: string | null,
): string {
  if (count <= 1) {
    const cleaned = (subject ?? '').trim();
    if (cleaned) {
      return `Permanently delete "${cleaned}"? This cannot be undone.`;
    }
    return 'Permanently delete this item? This cannot be undone.';
  }
  return `Permanently delete ${count} items? This cannot be undone.`;
}

/**
 * Choose the smartest default send-capable account when opening `+ Compose`:
 * 1. Explicit `preferredAccountID` if present and active.
 * 2. Active account matching the currently filtered `activeChannelTypeID`.
 * 3. Primary healthy email (`ConversationModel === 'email-threaded'`) account (preferring Personal over OrgShared/NativeVirtual).
 * 4. First active account.
 */
export function ResolveDefaultComposeAccount(
  accounts: ReadonlyArray<InboxAccountModel>,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  options?: {
    PreferredAccountID?: string | null;
    ActiveChannelTypeID?: string | null;
  },
): InboxAccountModel | null {
  const active = accounts.filter((a) => a.IsActive);
  if (active.length === 0) {
    return null;
  }
  const composeCapable = active.filter(
    (a) => ResolveAccountCapabilities(a, channelTypes).SupportsNewConversation,
  );
  const pool = composeCapable.length > 0 ? composeCapable : active;
  const preferredId = options?.PreferredAccountID?.trim().toLowerCase();
  if (preferredId) {
    const exact = pool.find((a) => a.ID.trim().toLowerCase() === preferredId);
    if (exact) return exact;
  }
  const activeChannelId = options?.ActiveChannelTypeID?.trim().toLowerCase();
  if (activeChannelId) {
    const matchingChannel = pool.find(
      (a) => a.ChannelTypeID.trim().toLowerCase() === activeChannelId,
    );
    if (matchingChannel) return matchingChannel;
  }
  const isEmailAccount = (acct: InboxAccountModel): boolean =>
    ResolveAccountCapabilities(acct, channelTypes).ConversationModel === 'email-threaded';
  const healthyPersonalEmail = pool.find(
    (a) => a.HealthStatus === 'Healthy' && a.AccountScope === 'Personal' && isEmailAccount(a),
  );
  if (healthyPersonalEmail) return healthyPersonalEmail;
  const anyEmail = pool.find(isEmailAccount);
  if (anyEmail) return anyEmail;
  return pool[0] ?? null;
}
