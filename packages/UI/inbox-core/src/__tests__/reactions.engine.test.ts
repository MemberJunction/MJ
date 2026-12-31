import { describe, it, expect } from 'vitest';
import {
  ApplyOptimisticReactionToggle,
  DEFAULT_UNRESTRICTED_QUICK_EMOJIS,
  DeriveCanonicalReactionType,
  EmojiToSlackShortcode,
  GetReactionEmojiLabel,
  NormalizeReactionCapabilities,
  NormalizeReactionEmoji,
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  ReactionEmojisEqual,
  ResolveEffectiveReactionCapabilities,
  ResolveReactionPickerEmojis,
  SlackShortcodeToEmoji,
  TEAMS_ALLOWED_EMOJIS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  ValidateReactionAgainstCapabilities,
} from '../engines/reactions.engine.js';
import type { InboxMessageReactionModel, InboxReactionCapabilities } from '../types/inbox-models.js';

describe('Inbox Reactions L0 Engine', () => {
  describe('Emoji & shortcode normalization', () => {
    it('normalizes provider tokens, colons, and variation selectors to canonical Unicode emojis', () => {
      expect(NormalizeReactionEmoji('like')).toBe('👍');
      expect(NormalizeReactionEmoji('thumbsup')).toBe('👍');
      expect(NormalizeReactionEmoji('❤')).toBe('❤️');
      expect(NormalizeReactionEmoji('love')).toBe('❤️');
      expect(NormalizeReactionEmoji('celebrate')).toBe('🎉');
      expect(NormalizeReactionEmoji(':tada:')).toBe('🎉');
      expect(NormalizeReactionEmoji(':fire:')).toBe('🔥');
      expect(NormalizeReactionEmoji('😠')).toBe('😡');
      expect(NormalizeReactionEmoji('  🧀  ')).toBe('🧀');
      expect(NormalizeReactionEmoji('   ')).toBe('');
    });

    it('maps Unicode emojis and Slack shortcodes bidirectionally', () => {
      expect(EmojiToSlackShortcode('👍')).toBe('thumbsup');
      expect(EmojiToSlackShortcode('❤️')).toBe('heart');
      expect(EmojiToSlackShortcode('🎉')).toBe('tada');
      expect(EmojiToSlackShortcode('🔥')).toBe('fire');
      expect(EmojiToSlackShortcode(':shipit:')).toBe('shipit');
      expect(SlackShortcodeToEmoji('thumbsup')).toBe('👍');
      expect(SlackShortcodeToEmoji('heart')).toBe('❤️');
      expect(SlackShortcodeToEmoji('tada')).toBe('🎉');
      expect(SlackShortcodeToEmoji('fire')).toBe('🔥');
      expect(SlackShortcodeToEmoji('custom_cheese')).toBe(':custom_cheese:');
    });

    it('compares reaction emojis across tokens and variation selectors', () => {
      expect(ReactionEmojisEqual('❤', '❤️')).toBe(true);
      expect(ReactionEmojisEqual('like', '👍')).toBe(true);
      expect(ReactionEmojisEqual('celebrate', '🎉')).toBe(true);
      expect(ReactionEmojisEqual('👍', '❤️')).toBe(false);
    });

    it('provides accessible labels and canonical reaction types', () => {
      expect(GetReactionEmojiLabel('👍')).toBe('Thumbs up');
      expect(GetReactionEmojiLabel('celebrate')).toBe('Celebrate');
      expect(GetReactionEmojiLabel('🧀')).toBe('🧀');
      expect(DeriveCanonicalReactionType('👍')).toBe('like');
      expect(DeriveCanonicalReactionType('🎉')).toBe('celebrate');
      expect(DeriveCanonicalReactionType('🔥')).toBe('🔥');
    });
  });

  describe('Capability normalization & resolution', () => {
    it('normalizes valid capability payloads and rejects malformed ones', () => {
      expect(NormalizeReactionCapabilities(null)).toBeNull();
      expect(NormalizeReactionCapabilities('invalid')).toBeNull();
      expect(NormalizeReactionCapabilities({ Supported: false })).toEqual({
        Supported: false,
        AllowedEmojis: null,
        SupportsRemove: false,
      });
      expect(
        NormalizeReactionCapabilities({
          Supported: true,
          AllowedEmojis: ['👍', '👍', '❤', '🎉'],
          SupportsRemove: true,
          MaxPerMessagePerUser: 1,
        }),
      ).toEqual({
        Supported: true,
        AllowedEmojis: ['👍', '❤', '🎉'],
        SupportsRemove: true,
        MaxPerMessagePerUser: 1,
      });
      expect(NormalizeReactionCapabilities({ Supported: true, AllowedEmojis: null })).toEqual({
        Supported: true,
        AllowedEmojis: null,
        SupportsRemove: true,
      });
    });

    it('resolves thread capabilities strictly from payload without guessing by channel name', () => {
      expect(ResolveEffectiveReactionCapabilities(null)).toEqual(UNSUPPORTED_REACTION_CAPABILITIES);
      expect(ResolveEffectiveReactionCapabilities({})).toEqual(UNSUPPORTED_REACTION_CAPABILITIES);
      expect(
        ResolveEffectiveReactionCapabilities({
          ReactionCapabilities: {
            Supported: true,
            AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
            SupportsRemove: true,
          },
          SupportsReactions: false,
        }),
      ).toEqual({
        Supported: true,
        AllowedEmojis: [...OUTLOOK_EMAIL_ALLOWED_EMOJIS],
        SupportsRemove: true,
      });
      // Explicit ReactionCapabilities.Supported=false overrides legacy SupportsReactions=true
      expect(
        ResolveEffectiveReactionCapabilities({
          ReactionCapabilities: { Supported: false, AllowedEmojis: null },
          SupportsReactions: true,
        }),
      ).toEqual(UNSUPPORTED_REACTION_CAPABILITIES);
    });

    it('returns exact picker emojis for restricted, unrestricted, and unsupported providers', () => {
      expect(ResolveReactionPickerEmojis(UNSUPPORTED_REACTION_CAPABILITIES)).toEqual([]);
      expect(
        ResolveReactionPickerEmojis({ Supported: true, AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS }),
      ).toEqual(['👍', '❤️', '🎉', '😂', '😮', '😢']);
      expect(
        ResolveReactionPickerEmojis({ Supported: true, AllowedEmojis: TEAMS_ALLOWED_EMOJIS }),
      ).toEqual(['👍', '❤️', '😂', '😮', '😢', '😡']);
      expect(ResolveReactionPickerEmojis({ Supported: true, AllowedEmojis: null })).toEqual(
        DEFAULT_UNRESTRICTED_QUICK_EMOJIS,
      );
    });
  });

  describe('ValidateReactionAgainstCapabilities', () => {
    const outlookCaps: InboxReactionCapabilities = {
      Supported: true,
      AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
      SupportsRemove: true,
      MaxPerMessagePerUser: 1,
    };

    it('fails closed for unsupported providers and disallowed removals', () => {
      const unsupported = ValidateReactionAgainstCapabilities(UNSUPPORTED_REACTION_CAPABILITIES, '👍', 'add');
      expect(unsupported.Valid).toBe(false);

      const noRemove = ValidateReactionAgainstCapabilities(
        { Supported: true, AllowedEmojis: ['👍'], SupportsRemove: false },
        '👍',
        'remove',
      );
      expect(noRemove.Valid).toBe(false);
    });

    it('accepts allowed emojis (including token aliases) and rejects disallowed emojis on restricted providers', () => {
      expect(ValidateReactionAgainstCapabilities(outlookCaps, '👍', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '👍',
      });
      expect(ValidateReactionAgainstCapabilities(outlookCaps, 'celebrate', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '🎉',
      });
      expect(ValidateReactionAgainstCapabilities(outlookCaps, '❤', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '❤️',
      });

      const rejectedFire = ValidateReactionAgainstCapabilities(outlookCaps, '🔥', 'add');
      expect(rejectedFire.Valid).toBe(false);

      const rejectedAngry = ValidateReactionAgainstCapabilities(outlookCaps, '😡', 'add');
      expect(rejectedAngry.Valid).toBe(false);

      // M1: Removing a legacy/external reaction outside AllowedEmojis is still permitted when SupportsRemove is true.
      expect(ValidateReactionAgainstCapabilities(outlookCaps, '🔥', 'remove')).toEqual({
        Valid: true,
        CanonicalEmoji: '🔥',
      });
    });

    it('allows any non-empty emoji on unrestricted providers', () => {
      const unrestricted: InboxReactionCapabilities = {
        Supported: true,
        AllowedEmojis: null,
        SupportsRemove: true,
      };
      expect(ValidateReactionAgainstCapabilities(unrestricted, '🧀', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '🧀',
      });
      expect(ValidateReactionAgainstCapabilities(unrestricted, ':rocket:', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '🚀',
      });
    });
  });

  describe('ApplyOptimisticReactionToggle', () => {
    it('replaces own prior reaction when MaxPerMessagePerUser === 1 while preserving others', () => {
      const initial: InboxMessageReactionModel[] = [
        { Emoji: '👍', ReactionType: 'like', Count: 2, Users: [{ Name: 'Marco Bellini' }, { Name: 'You' }], ReactedByMe: true },
      ];
      const next = ApplyOptimisticReactionToggle(initial, 'heart', '❤️', 'add', { MaxPerMessagePerUser: 1 });
      expect(next).toEqual([
        { Emoji: '👍', ReactionType: 'like', Count: 1, Users: [{ Name: 'Marco Bellini' }], ReactedByMe: false },
        { Emoji: '❤️', ReactionType: 'heart', Count: 1, Users: [{ Name: 'You' }], ReactedByMe: true },
      ]);
    });

    it('keeps multiple reactions on unrestricted channels without MaxPerMessagePerUser cap', () => {
      const initial: InboxMessageReactionModel[] = [
        { Emoji: '👍', ReactionType: 'like', Count: 1, Users: [{ Name: 'You' }], ReactedByMe: true },
      ];
      const next = ApplyOptimisticReactionToggle(initial, '🔥', '🔥', 'add');
      expect(next).toHaveLength(2);
      expect(next[0]!.ReactedByMe).toBe(true);
      expect(next[1]!.Emoji).toBe('🔥');
    });
  });
});
