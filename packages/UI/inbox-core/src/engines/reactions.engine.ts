/**
 * Pure L0 Unified Inbox Message Reaction capability, normalization, validation, and optimistic
 * toggle helpers. Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

import { LookupEmojiEntry } from './emoji-catalog.engine.js';
import type {
  InboxMessageReactionModel,
  InboxMessageReactionUserModel,
  InboxReactionCapabilities,
  InboxThreadModel,
} from '../types/inbox-models.js';

/** Default maximum visible individual reactors in a reaction hover card before "+N more" truncation. */
export const DEFAULT_REACTION_HOVERCARD_MAX_VISIBLE_USERS = 8; // keeps hover card compact on large group threads while revealing overflow count

/** Default fail-closed reaction capabilities for providers/channels that do not support reactions. */
export const UNSUPPORTED_REACTION_CAPABILITIES: Readonly<InboxReactionCapabilities> = Object.freeze({
  Supported: false,
  AllowedEmojis: null,
  SupportsRemove: false,
});

/** Ordered set of emojis supported by Microsoft 365 Outlook Email reactions. */
export const OUTLOOK_EMAIL_ALLOWED_EMOJIS: ReadonlyArray<string> = Object.freeze([
  '👍',
  '❤️',
  '🎉',
  '😂',
  '😮',
  '😢',
]);

/** Ordered set of quick-reaction emojis surfaced on Microsoft Teams hover bars (full Unicode supported via `+`). */
export const TEAMS_QUICK_REACTIONS: ReadonlyArray<string> = Object.freeze([
  '👍',
  '❤️',
  '😂',
  '😮',
  '😢',
  '😡',
]);

/** Backward-compatible alias for {@link TEAMS_QUICK_REACTIONS}. */
export const TEAMS_ALLOWED_EMOJIS: ReadonlyArray<string> = TEAMS_QUICK_REACTIONS;

/** Default quick-reaction bar emojis for unrestricted providers (`AllowedEmojis === null`). */
export const DEFAULT_UNRESTRICTED_QUICK_EMOJIS: ReadonlyArray<string> = Object.freeze([
  '👍',
  '❤️',
  '🎉',
  '😂',
  '😮',
  '😢',
]);

/** Additional standard emojis exposed in the expanded picker ONLY when `AllowedEmojis === null`. */
export const UNRESTRICTED_PICKER_EXTRA_EMOJIS: ReadonlyArray<string> = Object.freeze([
  '🔥',
  '🚀',
  '👀',
  '🙌',
  '✅',
  '🙏',
  '💯',
  '👏',
  '💡',
  '😡',
]);

const TOKEN_TO_EMOJI: Readonly<Record<string, string>> = {
  like: '👍',
  thumbsup: '👍',
  thumbs_up: '👍',
  '+1': '👍',
  heart: '❤️',
  love: '❤️',
  red_heart: '❤️',
  celebrate: '🎉',
  tada: '🎉',
  party: '🎉',
  party_popper: '🎉',
  laugh: '😂',
  joy: '😂',
  laughing: '😂',
  haha: '😂',
  surprised: '😮',
  open_mouth: '😮',
  wow: '😮',
  astonished: '😮',
  sad: '😢',
  cry: '😢',
  crying: '😢',
  disappointed: '😢',
  angry: '😡',
  rage: '😡',
  pouting_face: '😡',
  fire: '🔥',
  rocket: '🚀',
  eyes: '👀',
  raised_hands: '🙌',
  white_check_mark: '✅',
  pray: '🙏',
  '100': '💯',
  clap: '👏',
  bulb: '💡',
  hand_over_mouth: '🤭',
  face_with_hand_over_mouth: '🤭',
  star_struck: '🤩',
  'star-struck': '🤩',
};

const VARIATION_EQUIVALENTS: Readonly<Record<string, string>> = {
  '❤': '❤️',
  '😠': '😡',
};

const EMOJI_TO_SLACK_SHORTCODE: Readonly<Record<string, string>> = {
  '👍': 'thumbsup',
  '❤️': 'heart',
  '❤': 'heart',
  '🎉': 'tada',
  '😂': 'joy',
  '😮': 'open_mouth',
  '😢': 'cry',
  '😡': 'rage',
  '😠': 'angry',
  '🔥': 'fire',
  '🚀': 'rocket',
  '👀': 'eyes',
  '🙌': 'raised_hands',
  '✅': 'white_check_mark',
  '🙏': 'pray',
  '💯': '100',
  '👏': 'clap',
  '💡': 'bulb',
};

const EMOJI_LABELS: Readonly<Record<string, string>> = {
  '👍': 'Thumbs up',
  '❤️': 'Heart',
  '🎉': 'Celebrate',
  '😂': 'Laugh',
  '😮': 'Surprised',
  '😢': 'Sad',
  '😡': 'Angry',
  '😠': 'Angry',
  '🔥': 'Fire',
  '🚀': 'Rocket',
  '👀': 'Eyes',
  '🙌': 'Raising hands',
  '✅': 'Check mark',
  '🙏': 'Thanks',
  '💯': '100',
  '👏': 'Clap',
  '💡': 'Idea',
};

const EMOJI_TO_DEFAULT_REACTION_TYPE: Readonly<Record<string, string>> = {
  '👍': 'like',
  '❤️': 'heart',
  '🎉': 'celebrate',
  '😂': 'laugh',
  '😮': 'surprised',
  '😢': 'sad',
  '😡': 'angry',
  '😠': 'angry',
};

/** Strip Unicode variation selector-16 (`U+FE0F`) for forgiving emoji equality comparison. */
function stripVariationSelectors(value: string): string {
  return value.replace(/\uFE0F/g, '').trim();
}

/**
 * Normalize a provider reaction token, `:shortcode:`, or raw Unicode emoji into a canonical
 * display Unicode emoji string.
 */
export function NormalizeReactionEmoji(reactionTypeOrEmoji: string): string {
  const trimmed = reactionTypeOrEmoji.trim();
  if (!trimmed) return '';
  const unwrapped = trimmed.startsWith(':') && trimmed.endsWith(':') && trimmed.length > 2
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  const variant = VARIATION_EQUIVALENTS[unwrapped];
  if (variant) return variant;
  const fromToken = TOKEN_TO_EMOJI[unwrapped.toLowerCase()];
  if (fromToken) return fromToken;
  const fromCatalog = LookupEmojiEntry(unwrapped);
  if (fromCatalog) return fromCatalog.Emoji;
  return unwrapped;
}

/**
 * Derive a canonical reaction type token (e.g. `'like'`, `'heart'`, `'celebrate'`) when the
 * emoji is a standard well-known reaction, or return the normalized emoji string itself.
 */
export function DeriveCanonicalReactionType(reactionTypeOrEmoji: string): string {
  const emoji = NormalizeReactionEmoji(reactionTypeOrEmoji);
  if (!emoji) return '';
  return EMOJI_TO_DEFAULT_REACTION_TYPE[emoji] ?? emoji;
}

/** Return an accessible human-readable label for an emoji or provider reaction token. */
export function GetReactionEmojiLabel(emojiOrToken: string): string {
  const emoji = NormalizeReactionEmoji(emojiOrToken);
  if (!emoji) return 'Reaction';
  return EMOJI_LABELS[emoji] ?? LookupEmojiEntry(emoji)?.Name ?? emoji;
}

/** Convert a Unicode emoji or `:shortcode:` into a Slack Web API reaction `name` (without colons). */
export function EmojiToSlackShortcode(emojiOrShortcode: string): string {
  const trimmed = emojiOrShortcode.trim();
  if (!trimmed) return '';
  const unwrapped = trimmed.startsWith(':') && trimmed.endsWith(':') && trimmed.length > 2
    ? trimmed.slice(1, -1).trim()
    : trimmed;
  const direct = EMOJI_TO_SLACK_SHORTCODE[unwrapped];
  if (direct) return direct;
  const normalizedEmoji = NormalizeReactionEmoji(unwrapped);
  const fromNorm = EMOJI_TO_SLACK_SHORTCODE[normalizedEmoji];
  if (fromNorm) return fromNorm;
  const catalogEntry = LookupEmojiEntry(unwrapped) ?? LookupEmojiEntry(normalizedEmoji);
  if (catalogEntry) return catalogEntry.Shortcode;
  // Pass through existing ASCII Slack shortcodes cleanly (e.g. 'shipit', 'partyparrot').
  if (/^[a-z0-9_+-]+$/i.test(unwrapped)) {
    return unwrapped.toLowerCase();
  }
  return unwrapped;
}

function stripOuterColons(value: string): string {
  const trimmed = value.trim();
  let start = 0;
  let end = trimmed.length;
  while (start < end && trimmed[start] === ':') start++;
  while (end > start && trimmed[end - 1] === ':') end--;
  return trimmed.slice(start, end);
}

/** Convert a Slack reaction `name` (shortcode without colons) to a canonical Unicode emoji when known. */
export function SlackShortcodeToEmoji(shortcode: string): string {
  const cleaned = stripOuterColons(shortcode);
  if (!cleaned) return '';
  const mapped = TOKEN_TO_EMOJI[cleaned.toLowerCase()] ?? LookupEmojiEntry(cleaned)?.Emoji;
  return mapped ?? `:${cleaned}:`;
}

/** Check whether two reaction emojis or provider tokens represent the same logical reaction. */
export function ReactionEmojisEqual(left: string, right: string): boolean {
  const a = NormalizeReactionEmoji(left);
  const b = NormalizeReactionEmoji(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return stripVariationSelectors(a) === stripVariationSelectors(b);
}

/** Safely parse and normalize an untrusted `InboxReactionCapabilities` payload from JSON. */
export function NormalizeReactionCapabilities(raw: unknown): InboxReactionCapabilities | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec['Supported'] !== 'boolean') {
    return null;
  }
  if (!rec['Supported']) {
    return {
      Supported: false,
      AllowedEmojis: null,
      SupportsRemove: false,
    };
  }

  let allowedEmojis: string[] | null = null;
  if (Array.isArray(rec['AllowedEmojis'])) {
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const entry of rec['AllowedEmojis']) {
      if (typeof entry !== 'string') continue;
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const key = stripVariationSelectors(NormalizeReactionEmoji(trimmed));
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(trimmed);
    }
    allowedEmojis = cleaned;
  } else if (rec['AllowedEmojis'] === null || rec['AllowedEmojis'] === undefined) {
    allowedEmojis = null;
  }

  let quickReactions: string[] | undefined;
  if (Array.isArray(rec['QuickReactions'])) {
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const entry of rec['QuickReactions']) {
      if (typeof entry !== 'string') continue;
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const key = stripVariationSelectors(NormalizeReactionEmoji(trimmed));
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(trimmed);
    }
    if (cleaned.length > 0) {
      quickReactions = cleaned;
    }
  }

  const supportsFullUnicode =
    typeof rec['SupportsFullUnicodeReactions'] === 'boolean'
      ? rec['SupportsFullUnicodeReactions']
      : undefined;

  const requireUnicodeEmoji =
    typeof rec['RequireUnicodeEmoji'] === 'boolean'
      ? rec['RequireUnicodeEmoji']
      : undefined;

  const supportsRemove = typeof rec['SupportsRemove'] === 'boolean' ? rec['SupportsRemove'] : true;
  const maxPerUser =
    typeof rec['MaxPerMessagePerUser'] === 'number' &&
    Number.isFinite(rec['MaxPerMessagePerUser']) &&
    rec['MaxPerMessagePerUser'] > 0
      ? Math.floor(rec['MaxPerMessagePerUser'])
      : undefined;

  return {
    Supported: true,
    AllowedEmojis: allowedEmojis,
    ...(supportsFullUnicode !== undefined ? { SupportsFullUnicodeReactions: supportsFullUnicode } : {}),
    ...(requireUnicodeEmoji !== undefined ? { RequireUnicodeEmoji: requireUnicodeEmoji } : {}),
    ...(quickReactions !== undefined ? { QuickReactions: quickReactions } : {}),
    SupportsRemove: supportsRemove,
    ...(maxPerUser !== undefined ? { MaxPerMessagePerUser: maxPerUser } : {}),
  };
}

const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/u;
const ASCII_WORD_OR_COLON_RE = /[a-z0-9:]/i;

/**
 * Return `true` when `value` contains a valid Unicode pictographic emoji (and is not an
 * unresolved ASCII word or `:shortcode:` that providers like Microsoft Graph reject with HTTP 400).
 */
export function IsValidUnicodeEmoji(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 32) return false;
  if (ASCII_WORD_OR_COLON_RE.test(trimmed)) return false;
  return UNICODE_EMOJI_RE.test(trimmed);
}

/** Return `true` when the provider supports full Unicode emoji reactions (not restricted to a fixed allowlist). */
export function ProviderSupportsFullUnicodeReactions(
  caps: InboxReactionCapabilities | null | undefined,
): boolean {
  if (!caps || !caps.Supported) return false;
  if (caps.AllowedEmojis !== null) return false;
  return caps.SupportsFullUnicodeReactions !== false;
}

/**
 * Resolve the effective {@link InboxReactionCapabilities} for a thread without guessing by
 * channel name: honors explicit `thread.ReactionCapabilities` or `thread.Capabilities` first,
 * falls back only to legacy `thread.SupportsReactions === true` for backward-compatible fixtures,
 * and defaults fail-closed.
 */
export function ResolveEffectiveReactionCapabilities(
  thread:
    | Pick<InboxThreadModel, 'ReactionCapabilities' | 'SupportsReactions' | 'Capabilities'>
    | null
    | undefined,
): InboxReactionCapabilities {
  if (!thread) {
    return UNSUPPORTED_REACTION_CAPABILITIES;
  }
  if (thread.ReactionCapabilities) {
    return NormalizeReactionCapabilities(thread.ReactionCapabilities) ?? UNSUPPORTED_REACTION_CAPABILITIES;
  }
  if (thread.Capabilities?.ReactionCapabilities) {
    return (
      NormalizeReactionCapabilities(thread.Capabilities.ReactionCapabilities) ??
      UNSUPPORTED_REACTION_CAPABILITIES
    );
  }
  if (typeof thread.Capabilities?.SupportsReactions === 'boolean') {
    if (!thread.Capabilities.SupportsReactions) {
      return UNSUPPORTED_REACTION_CAPABILITIES;
    }
    const palette = Array.isArray(thread.Capabilities.ReactionPalette)
      ? thread.Capabilities.ReactionPalette.filter(
          (e): e is string => typeof e === 'string' && e.trim().length > 0,
        )
      : [];
    return {
      Supported: true,
      AllowedEmojis: palette.length > 0 ? palette : null,
      SupportsRemove: true,
    };
  }
  if (thread.SupportsReactions === true) {
    return { Supported: true, AllowedEmojis: null, SupportsRemove: true };
  }
  return UNSUPPORTED_REACTION_CAPABILITIES;
}

/**
 * Return the ordered list of emojis to display in the quick-reaction picker for a provider's
 * {@link InboxReactionCapabilities}. Returns `[]` when reactions are unsupported.
 */
export function ResolveReactionPickerEmojis(
  caps: InboxReactionCapabilities | null | undefined,
): ReadonlyArray<string> {
  if (!caps || !caps.Supported) {
    return [];
  }
  if (Array.isArray(caps.QuickReactions) && caps.QuickReactions.length > 0) {
    if (Array.isArray(caps.AllowedEmojis)) {
      const restricted = caps.QuickReactions.filter((q) =>
        caps.AllowedEmojis!.some((allowed) => ReactionEmojisEqual(allowed, q)),
      );
      if (restricted.length > 0) return restricted;
    } else {
      return caps.QuickReactions;
    }
  }
  if (Array.isArray(caps.AllowedEmojis)) {
    return caps.AllowedEmojis;
  }
  return DEFAULT_UNRESTRICTED_QUICK_EMOJIS;
}

/** Outcome returned by {@link ValidateReactionAgainstCapabilities}. */
export type InboxReactionValidationResult =
  | { Valid: true; CanonicalEmoji: string }
  | { Valid: false; ErrorMessage: string };

/**
 * Validate a requested emoji/reaction toggle against a provider's {@link InboxReactionCapabilities}.
 * Fails closed whenever reactions are unsupported, removal is disallowed, or the emoji is not in
 * a restricted provider's `AllowedEmojis` list.
 */
export function ValidateReactionAgainstCapabilities(
  caps: InboxReactionCapabilities | null | undefined,
  reactionTypeOrEmoji: string,
  action: 'add' | 'remove',
): InboxReactionValidationResult {
  if (!caps || !caps.Supported) {
    return {
      Valid: false,
      ErrorMessage: 'This channel provider does not support message reactions.',
    };
  }
  if (action === 'remove' && caps.SupportsRemove === false) {
    return {
      Valid: false,
      ErrorMessage: 'This channel provider does not support removing message reactions.',
    };
  }
  const trimmed = reactionTypeOrEmoji.trim();
  if (!trimmed) {
    return {
      Valid: false,
      ErrorMessage: 'A reaction emoji is required.',
    };
  }

  const canonical = NormalizeReactionEmoji(trimmed);
  // Enforce AllowedEmojis strictly on 'add' so users can always remove legacy or external
  // reactions that already exist on a message without getting permanently stuck (M1).
  if (action === 'add' && Array.isArray(caps.AllowedEmojis)) {
    const matched = caps.AllowedEmojis.find((allowed) => ReactionEmojisEqual(allowed, canonical));
    if (!matched) {
      return {
        Valid: false,
        ErrorMessage: `Reaction '${trimmed}' is not supported by this provider. Allowed reactions: ${caps.AllowedEmojis.join(' ')}`,
      };
    }
    return { Valid: true, CanonicalEmoji: matched };
  }
  if (action === 'remove' && Array.isArray(caps.AllowedEmojis)) {
    const matched = caps.AllowedEmojis.find((allowed) => ReactionEmojisEqual(allowed, canonical));
    return { Valid: true, CanonicalEmoji: matched ?? canonical };
  }

  if (action === 'add' && caps.RequireUnicodeEmoji && !IsValidUnicodeEmoji(canonical)) {
    return {
      Valid: false,
      ErrorMessage: `Reaction '${trimmed}' is not a valid Unicode emoji for this provider.`,
    };
  }

  return { Valid: true, CanonicalEmoji: canonical };
}

/** Viewer identity context used to highlight "You" accurately in reaction hover cards. */
export interface ReactionHovercardViewerContext {
  CurrentUserID?: string | null;
  CurrentUserAddress?: string | null;
  CurrentUserName?: string | null;
}

/** Normalized single reactor row rendered inside a reaction hover card. */
export interface ReactionHovercardReactorViewModel {
  Key: string;
  DisplayName: string;
  SecondaryText: string | null;
  Initials: string;
  AvatarToneSeed: string;
  AvatarLookupId: string | null;
  IsSelf: boolean;
  ReactedAt: string | null;
}

/** Normalized single-emoji reaction bucket rendered inside a reaction hover card. */
export interface ReactionHovercardBucketViewModel {
  Emoji: string;
  ReactionType: string;
  Label: string;
  Count: number;
  ReactedByMe: boolean;
  VisibleReactors: ReactionHovercardReactorViewModel[];
  OverflowCount: number;
  HasAnonymousCount: boolean;
  FallbackSummary: string | null;
}

/** Multi-emoji reaction hover card view model (supports single-emoji header or tabbed breakdown). */
export interface ReactionHovercardSummaryModel {
  TotalCount: number;
  Buckets: ReactionHovercardBucketViewModel[];
  ActiveReactionType: string | null;
  ShowTabs: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_SLACK_USER_ID_RE = /^[UW][A-Z0-9]{6,}$/;

function normalizeReactionUser(rawUser: unknown): InboxMessageReactionUserModel | null {
  if (typeof rawUser === 'string') {
    const trimmed = rawUser.trim();
    return trimmed ? { Name: trimmed } : null;
  }
  if (!rawUser || typeof rawUser !== 'object' || Array.isArray(rawUser)) {
    return null;
  }
  const rec = rawUser as Record<string, unknown>;
  const id = typeof rec['ID'] === 'string' && rec['ID'].trim() ? rec['ID'].trim() : undefined;
  const email = typeof rec['Email'] === 'string' && rec['Email'].trim() ? rec['Email'].trim() : undefined;
  const rawName = typeof rec['Name'] === 'string' && rec['Name'].trim() ? rec['Name'].trim() : '';
  const name = rawName || email || id || '';
  if (!name && !id && !email) return null;
  const reactedAt =
    typeof rec['ReactedAt'] === 'string' && rec['ReactedAt'].trim()
      ? rec['ReactedAt'].trim()
      : undefined;
  return {
    ...(id ? { ID: id } : {}),
    Name: name || 'Someone',
    ...(email ? { Email: email } : {}),
    ...(rec['IsSelf'] === true ? { IsSelf: true } : {}),
    ...(reactedAt ? { ReactedAt: reactedAt } : {}),
  };
}

/**
 * Safely normalize an untrusted reaction array (from `MetadataJSON` or API payloads) into
 * canonical {@link InboxMessageReactionModel} buckets. Preserves rich reactor metadata
 * (`ID`, `Name`, `Email`, `IsSelf`, `ReactedAt`) while remaining fully compatible with legacy
 * count-only or ID-only payloads.
 */
export function NormalizeMessageReactions(raw: unknown): InboxMessageReactionModel[] {
  if (!Array.isArray(raw)) return [];
  const out: InboxMessageReactionModel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawType = typeof rec['ReactionType'] === 'string' ? rec['ReactionType'].trim() : '';
    const rawEmoji = typeof rec['Emoji'] === 'string' ? rec['Emoji'].trim() : '';
    const emoji = rawEmoji ? NormalizeReactionEmoji(rawEmoji) : rawType ? NormalizeReactionEmoji(rawType) : '';
    if (!emoji) continue;
    const users = Array.isArray(rec['Users'])
      ? rec['Users'].map(normalizeReactionUser).filter((u): u is InboxMessageReactionUserModel => u !== null)
      : [];
    const rawCount = typeof rec['Count'] === 'number' && Number.isFinite(rec['Count']) ? Math.floor(rec['Count']) : 0;
    const count = rawCount > 0 ? rawCount : users.length;
    if (count <= 0) continue;
    const reactionType = rawType || DeriveCanonicalReactionType(emoji) || emoji;
    const reactedByMe = rec['ReactedByMe'] === true || users.some((u) => u.IsSelf === true);
    out.push({
      Emoji: emoji,
      ReactionType: reactionType,
      Count: count,
      Users: users,
      ReactedByMe: reactedByMe,
    });
  }
  return out;
}

function isReactionUserSelf(
  user: InboxMessageReactionUserModel,
  viewer: ReactionHovercardViewerContext | undefined,
): boolean {
  if (user.IsSelf === true) return true;
  const uidLower = (user.ID ?? '').trim().toLowerCase();
  const emailLower = (user.Email ?? '').trim().toLowerCase();
  const nameLower = (user.Name ?? '').trim().toLowerCase();

  // Only treat a literal "You" name as self for anonymous/optimistic entries without ID or email (N1).
  if (!uidLower && !emailLower && nameLower === 'you') return true;
  if (!viewer) return false;

  const viewerIdLower = (viewer.CurrentUserID ?? '').trim().toLowerCase();
  if (uidLower && viewerIdLower && uidLower === viewerIdLower) return true;

  const currentAddr = (viewer.CurrentUserAddress ?? '').trim().toLowerCase();
  if (emailLower && currentAddr && emailLower === currentAddr) {
    return true;
  }

  // Only fall back to name/address-as-name comparison when the reactor has no concrete ID or email
  // so two distinct people with the same display name (e.g. "Chris Lee") are never conflated (M6).
  if (uidLower || emailLower) {
    return false;
  }
  if (nameLower && currentAddr && nameLower === currentAddr) {
    return true;
  }
  const viewerNameLower = (viewer.CurrentUserName ?? '').trim().toLowerCase();
  return Boolean(viewerNameLower && nameLower && nameLower === viewerNameLower);
}

function extractReactorInitials(displayName: string, fallbackSeed: string): string {
  const cleaned = displayName.trim();
  if (!cleaned || UUID_RE.test(cleaned)) {
    const seed = fallbackSeed.trim();
    return seed && !UUID_RE.test(seed) ? seed.slice(0, 2).toUpperCase() : '?';
  }
  if (OPAQUE_SLACK_USER_ID_RE.test(cleaned)) {
    return cleaned.slice(0, 2).toUpperCase();
  }
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

function formatReactorViewModel(
  user: InboxMessageReactionUserModel,
  isSelf: boolean,
  index: number,
): ReactionHovercardReactorViewModel {
  const rawName = (user.Name ?? '').trim();
  const email = (user.Email ?? '').trim() || null;
  const id = (user.ID ?? '').trim() || null;
  const isUuidName = Boolean(rawName && UUID_RE.test(rawName));
  const isOpaqueId = Boolean(rawName && OPAQUE_SLACK_USER_ID_RE.test(rawName));

  let displayName: string;
  let secondaryText: string | null = null;
  if (isSelf) {
    displayName = 'You';
    if (rawName && rawName.toLowerCase() !== 'you' && !isUuidName && !isOpaqueId) {
      secondaryText = email && email.toLowerCase() !== rawName.toLowerCase() ? `${rawName} · ${email}` : rawName;
    } else if (email) {
      secondaryText = email;
    }
  } else if (isUuidName) {
    displayName = email ?? 'Team member';
    secondaryText = email ? null : `ID ${rawName.slice(0, 8)}`;
  } else if (rawName) {
    displayName = rawName;
    if (email && email.toLowerCase() !== rawName.toLowerCase()) {
      secondaryText = email;
    }
  } else if (email) {
    displayName = email;
  } else if (id) {
    displayName = UUID_RE.test(id) ? 'Team member' : id;
    secondaryText = UUID_RE.test(id) ? `ID ${id.slice(0, 8)}` : null;
  } else {
    displayName = 'Someone';
  }

  const avatarSeed = email || rawName || id || `reactor-${index}`;
  const initialsSource =
    isSelf && rawName && rawName.toLowerCase() !== 'you' && !isUuidName
      ? rawName
      : displayName;
  const avatarLookupId = email || id;
  const isGenericAnonymous = !id && !email && (!rawName || rawName.toLowerCase() === 'someone');
  const key = (
    isSelf
      ? '__self__'
      : isGenericAnonymous
        ? `anon-${index}`
        : id || email || rawName || `anon-${index}`
  ).toLowerCase();

  return {
    Key: key,
    DisplayName: displayName,
    SecondaryText: secondaryText,
    Initials: extractReactorInitials(initialsSource, email ?? rawName),
    AvatarToneSeed: avatarSeed,
    AvatarLookupId: avatarLookupId,
    IsSelf: isSelf,
    ReactedAt: user.ReactedAt?.trim() || null,
  };
}

function buildFallbackSummary(
  totalCount: number,
  visibleCount: number,
  knownCount: number,
  hasSelf: boolean,
): string | null {
  if (visibleCount === 0 && totalCount > 0) {
    return totalCount === 1 ? '1 person reacted' : `${totalCount} people reacted`;
  }
  const overflow = Math.max(0, totalCount - visibleCount);
  if (overflow <= 0) return null;
  if (knownCount < totalCount && visibleCount === knownCount) {
    const noun = hasSelf || visibleCount > 0 ? (overflow === 1 ? 'other' : 'others') : (overflow === 1 ? 'person' : 'people');
    return `+${overflow} ${noun}`;
  }
  return `+${overflow} more`;
}

/**
 * Build a polished, null-safe view model for hovering/focusing a single reaction pill.
 * Orders "You" first when present, deduplicates reactors, handles legacy count-only or ID-only
 * payloads gracefully, and caps visible rows with an accurate "+N more" / "+N others" summary.
 */
export function BuildReactionHovercardModel(
  reaction: InboxMessageReactionModel,
  viewer?: ReactionHovercardViewerContext,
  maxVisibleUsers = DEFAULT_REACTION_HOVERCARD_MAX_VISIBLE_USERS,
): ReactionHovercardBucketViewModel {
  const emoji = NormalizeReactionEmoji(reaction.Emoji || reaction.ReactionType) || reaction.Emoji;
  const safeMax = Math.max(1, Math.floor(maxVisibleUsers));
  const rawUsers = Array.isArray(reaction.Users) ? reaction.Users : [];
  const seenKeys = new Set<string>();
  const selfEntries: ReactionHovercardReactorViewModel[] = [];
  const otherEntries: ReactionHovercardReactorViewModel[] = [];

  for (let i = 0; i < rawUsers.length; i++) {
    const u = rawUsers[i]!;
    // Match at most one self entry per reaction bucket so namesakes are never merged/duplicated (M6).
    const isSelf = selfEntries.length === 0 && isReactionUserSelf(u, viewer);
    const vm = formatReactorViewModel(u, isSelf, i);
    if (seenKeys.has(vm.Key)) continue;
    seenKeys.add(vm.Key);
    if (isSelf) {
      selfEntries.push(vm);
    } else {
      otherEntries.push(vm);
    }
  }

  const realOrderedCount = selfEntries.length + otherEntries.length;

  // Synthesize "You" ONLY when ReactedByMe is true AND fewer real users are present than Count
  // (e.g. legacy count-only reactions); never add a duplicate row or inflate Count when all users are listed (M2).
  if (reaction.ReactedByMe && selfEntries.length === 0 && realOrderedCount < reaction.Count) {
    selfEntries.push(
      formatReactorViewModel(
        {
          Name: viewer?.CurrentUserName?.trim() || 'You',
          ...(viewer?.CurrentUserAddress?.trim() ? { Email: viewer.CurrentUserAddress.trim() } : {}),
          IsSelf: true,
        },
        true,
        rawUsers.length,
      ),
    );
  }

  const ordered = [...selfEntries, ...otherEntries];
  const effectiveCount = Math.max(reaction.Count, realOrderedCount);
  const visible = ordered.slice(0, safeMax);
  const overflowCount = Math.max(0, effectiveCount - visible.length);
  const hasAnonymousCount = effectiveCount > ordered.length;
  const fallbackSummary = buildFallbackSummary(
    effectiveCount,
    visible.length,
    ordered.length,
    selfEntries.length > 0,
  );

  return {
    Emoji: emoji,
    ReactionType: reaction.ReactionType || DeriveCanonicalReactionType(emoji) || emoji,
    Label: GetReactionEmojiLabel(emoji),
    Count: effectiveCount,
    ReactedByMe: Boolean(reaction.ReactedByMe) || selfEntries.length > 0,
    VisibleReactors: visible,
    OverflowCount: overflowCount,
    HasAnonymousCount: hasAnonymousCount,
    FallbackSummary: fallbackSummary,
  };
}

/**
 * Build a full reaction hover card summary covering all active reactions on a message, enabling
 * both single-emoji inspection and multi-emoji tab / "All" grouped breakdown.
 */
export function BuildReactionHovercardSummary(
  reactions: ReadonlyArray<InboxMessageReactionModel>,
  activeReactionType: string | null,
  viewer?: ReactionHovercardViewerContext,
  maxVisibleUsers = DEFAULT_REACTION_HOVERCARD_MAX_VISIBLE_USERS,
): ReactionHovercardSummaryModel {
  const buckets = reactions
    .filter((r) => r.Count > 0)
    .map((r) => BuildReactionHovercardModel(r, viewer, maxVisibleUsers));
  const totalCount = buckets.reduce((sum, b) => sum + b.Count, 0);
  let resolvedActive: string | null = null;
  if (activeReactionType !== null) {
    const match = buckets.find(
      (b) =>
        b.ReactionType.toLowerCase() === activeReactionType.trim().toLowerCase() ||
        ReactionEmojisEqual(b.Emoji, activeReactionType),
    );
    resolvedActive = match ? match.ReactionType : (buckets[0]?.ReactionType ?? null);
  }
  return {
    TotalCount: totalCount,
    Buckets: buckets,
    ActiveReactionType: resolvedActive,
    ShowTabs: buckets.length > 1,
  };
}

/**
 * Compute an immutable optimistic reaction array for UI feedback, respecting
 * `MaxPerMessagePerUser === 1` single-reaction replacement when declared by the provider.
 */
export function ApplyOptimisticReactionToggle(
  current: ReadonlyArray<InboxMessageReactionModel>,
  reactionType: string,
  emoji: string,
  action: 'add' | 'remove',
  options?: { MaxPerMessagePerUser?: number; SelfName?: string | null; SelfEmail?: string | null },
): InboxMessageReactionModel[] {
  const canonicalEmoji = NormalizeReactionEmoji(emoji || reactionType);
  const typeLower = reactionType.trim().toLowerCase();
  const singlePerUser = options?.MaxPerMessagePerUser === 1;
  const selfNameTrimmed = options?.SelfName?.trim() || '';
  const selfEmailTrimmed = options?.SelfEmail?.trim() || '';
  const viewerCtx: ReactionHovercardViewerContext | undefined =
    selfNameTrimmed || selfEmailTrimmed
      ? { CurrentUserName: selfNameTrimmed || null, CurrentUserAddress: selfEmailTrimmed || null }
      : undefined;
  const buildSelfEntry = (): InboxMessageReactionUserModel =>
    selfNameTrimmed || selfEmailTrimmed
      ? {
          Name: selfNameTrimmed || 'You',
          ...(selfEmailTrimmed ? { Email: selfEmailTrimmed } : {}),
          IsSelf: true,
          ReactedAt: new Date().toISOString(),
        }
      : { Name: 'You' };
  const isSelfUser = (u: InboxMessageReactionUserModel): boolean => isReactionUserSelf(u, viewerCtx);
  const removeAtMostOneSelf = (users: ReadonlyArray<InboxMessageReactionUserModel>): InboxMessageReactionUserModel[] => {
    let removed = false;
    const kept: InboxMessageReactionUserModel[] = [];
    for (const u of users) {
      if (!removed && isSelfUser(u)) {
        removed = true;
        continue;
      }
      kept.push({ ...u });
    }
    return kept;
  };

  const out: InboxMessageReactionModel[] = [];
  let matched = false;

  for (const item of current) {
    const isSame =
      item.ReactionType.trim().toLowerCase() === typeLower ||
      ReactionEmojisEqual(item.Emoji, canonicalEmoji);

    if (!isSame) {
      if (action === 'add' && singlePerUser && item.ReactedByMe) {
        const reducedCount = Math.max(0, item.Count - 1);
        if (reducedCount > 0) {
          out.push({
            ...item,
            Count: reducedCount,
            Users: removeAtMostOneSelf(item.Users),
            ReactedByMe: false,
          });
        }
      } else {
        out.push({ ...item, Users: item.Users.map((u) => ({ ...u })) });
      }
      continue;
    }

    matched = true;
    if (action === 'add') {
      const alreadyMe = item.ReactedByMe;
      const users = alreadyMe
        ? item.Users.map((u) => ({ ...u }))
        : [...item.Users.map((u) => ({ ...u })), buildSelfEntry()];
      out.push({
        ...item,
        Count: alreadyMe ? item.Count : item.Count + 1,
        Users: users,
        ReactedByMe: true,
      });
    } else {
      const nextCount = Math.max(0, item.Count - (item.ReactedByMe ? 1 : 0));
      if (nextCount > 0) {
        out.push({
          ...item,
          Count: nextCount,
          Users: removeAtMostOneSelf(item.Users),
          ReactedByMe: false,
        });
      }
    }
  }

  if (!matched && action === 'add') {
    out.push({
      Emoji: canonicalEmoji || emoji,
      ReactionType: reactionType,
      Count: 1,
      Users: [buildSelfEntry()],
      ReactedByMe: true,
    });
  }

  return out;
}
