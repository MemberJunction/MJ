/**
 * Pure L0 Unified Inbox Message Reaction capability, normalization, validation, and optimistic
 * toggle helpers. Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

import type {
  InboxMessageReactionModel,
  InboxReactionCapabilities,
  InboxThreadModel,
} from '../types/inbox-models.js';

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

/** Ordered set of emojis supported by Microsoft Teams standard reactions. */
export const TEAMS_ALLOWED_EMOJIS: ReadonlyArray<string> = Object.freeze([
  '👍',
  '❤️',
  '😂',
  '😮',
  '😢',
  '😡',
]);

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
  return EMOJI_LABELS[emoji] ?? emoji;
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
  const mapped = TOKEN_TO_EMOJI[cleaned.toLowerCase()];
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
    SupportsRemove: supportsRemove,
    ...(maxPerUser !== undefined ? { MaxPerMessagePerUser: maxPerUser } : {}),
  };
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

  return { Valid: true, CanonicalEmoji: canonical };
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
  options?: { MaxPerMessagePerUser?: number },
): InboxMessageReactionModel[] {
  const canonicalEmoji = NormalizeReactionEmoji(emoji || reactionType);
  const typeLower = reactionType.trim().toLowerCase();
  const singlePerUser = options?.MaxPerMessagePerUser === 1;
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
            Users: item.Users.filter((u) => u.Name !== 'You').map((u) => ({ ...u })),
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
        : [...item.Users.map((u) => ({ ...u })), { Name: 'You' }];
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
          Users: item.Users.filter((u) => u.Name !== 'You').map((u) => ({ ...u })),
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
      Users: [{ Name: 'You' }],
      ReactedByMe: true,
    });
  }

  return out;
}
