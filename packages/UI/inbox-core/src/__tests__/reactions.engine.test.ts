import { describe, it, expect } from 'vitest';
import {
  ApplyOptimisticReactionToggle,
  BuildReactionHovercardModel,
  BuildReactionHovercardSummary,
  DEFAULT_UNRESTRICTED_QUICK_EMOJIS,
  DeriveCanonicalReactionType,
  EmojiToSlackShortcode,
  GetReactionEmojiLabel,
  IsValidUnicodeEmoji,
  NormalizeMessageReactions,
  NormalizeReactionCapabilities,
  NormalizeReactionEmoji,
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  ProviderSupportsFullUnicodeReactions,
  ReactionEmojisEqual,
  ResolveEffectiveReactionCapabilities,
  ResolveReactionPickerEmojis,
  SlackShortcodeToEmoji,
  TEAMS_ALLOWED_EMOJIS,
  TEAMS_QUICK_REACTIONS,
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
      // Expanded catalog shortcodes round-trip cleanly for Slack reactions
      expect(EmojiToSlackShortcode('🎯')).toBe('dart');
      expect(EmojiToSlackShortcode('🥳')).toBe('partying_face');
      expect(EmojiToSlackShortcode('🤭')).toBe('face_with_hand_over_mouth');
      expect(EmojiToSlackShortcode('🤩')).toBe('star-struck');
      expect(SlackShortcodeToEmoji('dart')).toBe('🎯');
      expect(SlackShortcodeToEmoji('partying_face')).toBe('🥳');
      expect(SlackShortcodeToEmoji('face_with_hand_over_mouth')).toBe('🤭');
      expect(SlackShortcodeToEmoji('hand_over_mouth')).toBe('🤭');
      expect(SlackShortcodeToEmoji('star-struck')).toBe('🤩');
      expect(SlackShortcodeToEmoji('star_struck')).toBe('🤩');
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
      expect(
        ResolveReactionPickerEmojis({
          Supported: true,
          AllowedEmojis: null,
          SupportsFullUnicodeReactions: true,
          QuickReactions: TEAMS_QUICK_REACTIONS,
        }),
      ).toEqual(['👍', '❤️', '😂', '😮', '😢', '😡']);
      expect(
        ProviderSupportsFullUnicodeReactions({
          Supported: true,
          AllowedEmojis: null,
          SupportsFullUnicodeReactions: true,
          QuickReactions: TEAMS_QUICK_REACTIONS,
        }),
      ).toBe(true);
      expect(
        ProviderSupportsFullUnicodeReactions({
          Supported: true,
          AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
        }),
      ).toBe(false);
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

      // Teams-style RequireUnicodeEmoji rejects non-emoji ASCII words and unknown shortcodes fail-closed
      const teamsCaps: InboxReactionCapabilities = {
        Supported: true,
        AllowedEmojis: null,
        SupportsFullUnicodeReactions: true,
        RequireUnicodeEmoji: true,
        SupportsRemove: true,
      };
      expect(IsValidUnicodeEmoji('🎉')).toBe(true);
      expect(IsValidUnicodeEmoji('❤️‍🔥')).toBe(true);
      expect(IsValidUnicodeEmoji('foo')).toBe(false);
      expect(IsValidUnicodeEmoji(':shipit:')).toBe(false);
      expect(ValidateReactionAgainstCapabilities(teamsCaps, '🎉', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '🎉',
      });
      expect(ValidateReactionAgainstCapabilities(teamsCaps, 'like', 'add')).toEqual({
        Valid: true,
        CanonicalEmoji: '👍',
      });
      expect(ValidateReactionAgainstCapabilities(teamsCaps, 'foo', 'add').Valid).toBe(false);
      expect(ValidateReactionAgainstCapabilities(teamsCaps, ':shipit:', 'add').Valid).toBe(false);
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

    it('removes server-hydrated self entry by IsSelf/Email when toggling off optimistically', () => {
      const initial: InboxMessageReactionModel[] = [
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 2,
          Users: [
            { ID: 'u-claire', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', IsSelf: true },
            { ID: 'u-marco', Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
          ],
          ReactedByMe: true,
        },
      ];
      const next = ApplyOptimisticReactionToggle(initial, 'like', '👍', 'remove', {
        SelfEmail: 'claire@cheese-federation.org',
      });
      expect(next).toEqual([
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 1,
          Users: [{ ID: 'u-marco', Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' }],
          ReactedByMe: false,
        },
      ]);
    });
  });

  describe('NormalizeMessageReactions & Reaction Hover Card View Models', () => {
    it('normalizes rich reactor metadata while staying resilient to legacy count-only and ID-only payloads', () => {
      const normalized = NormalizeMessageReactions([
        {
          Emoji: 'like',
          Count: 2,
          ReactedByMe: true,
          Users: [
            {
              ID: 'u-claire',
              Name: 'Claire Dubois',
              Email: 'claire@cheese-federation.org',
              IsSelf: true,
              ReactedAt: '2026-12-30T12:00:00.000Z',
            },
            {
              ID: 'u-marco',
              Email: 'marco@cheese-federation.org',
            },
          ],
        },
        {
          Emoji: '🎉',
          ReactionType: 'celebrate',
          Count: 3,
        },
      ]);

      expect(normalized).toHaveLength(2);
      expect(normalized[0]!.Emoji).toBe('👍');
      expect(normalized[0]!.ReactionType).toBe('like');
      expect(normalized[0]!.Users[0]).toEqual({
        ID: 'u-claire',
        Name: 'Claire Dubois',
        Email: 'claire@cheese-federation.org',
        IsSelf: true,
        ReactedAt: '2026-12-30T12:00:00.000Z',
      });
      // Missing Name falls back cleanly to Email.
      expect(normalized[0]!.Users[1]).toEqual({
        ID: 'u-marco',
        Name: 'marco@cheese-federation.org',
        Email: 'marco@cheese-federation.org',
      });
      // Legacy count-only bucket preserves Count with empty Users array.
      expect(normalized[1]).toEqual({
        Emoji: '🎉',
        ReactionType: 'celebrate',
        Count: 3,
        Users: [],
        ReactedByMe: false,
      });
    });

    it('orders "You" first, handles UUID/opaque IDs, truncates large rosters, and synthesizes fallbacks without inflating counts (M2/M6)', () => {
      const bucket = BuildReactionHovercardModel(
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 5,
          ReactedByMe: true,
          Users: [
            { ID: '11111111-1111-4111-8111-111111111111', Name: '11111111-1111-4111-8111-111111111111' },
            { ID: 'u-claire', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
            { ID: 'u-marco', Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
            { ID: 'u-elena', Name: 'Elena Rossi' },
            { ID: 'u-hans', Name: 'Hans Weber' },
          ],
        },
        { CurrentUserAddress: 'claire@cheese-federation.org' },
        3,
      );

      expect(bucket.VisibleReactors).toHaveLength(3);
      expect(bucket.VisibleReactors[0]!.IsSelf).toBe(true);
      expect(bucket.VisibleReactors[0]!.DisplayName).toBe('You');
      expect(bucket.VisibleReactors[0]!.SecondaryText).toBe('Claire Dubois · claire@cheese-federation.org');
      // Raw UUID falls back cleanly to "Team member" + short ID hint.
      expect(bucket.VisibleReactors[1]!.DisplayName).toBe('Team member');
      expect(bucket.VisibleReactors[1]!.SecondaryText).toBe('ID 11111111');
      expect(bucket.OverflowCount).toBe(2);
      expect(bucket.FallbackSummary).toBe('+2 more');

      // M2: Legacy reaction with ReactedByMe=true and ALL users already listed must NOT synthesize a duplicate "You" or inflate Count!
      const legacyFullRoster = BuildReactionHovercardModel({
        Emoji: '👍',
        ReactionType: 'like',
        Count: 2,
        ReactedByMe: true,
        Users: [
          { ID: 'U_CLAIRE', Name: 'Claire Dubois' },
          { ID: 'U_MARCO', Name: 'Marco Bellini' },
        ],
      });
      expect(legacyFullRoster.Count).toBe(2);
      expect(legacyFullRoster.VisibleReactors).toHaveLength(2);
      expect(legacyFullRoster.VisibleReactors.map((r) => r.DisplayName)).toEqual(['Claire Dubois', 'Marco Bellini']);

      // Legacy count-only with ReactedByMe=true synthesizes "You" + "+2 others" while keeping Count=3.
      const legacySelf = BuildReactionHovercardModel({
        Emoji: '❤️',
        ReactionType: 'heart',
        Count: 3,
        ReactedByMe: true,
        Users: [],
      });
      expect(legacySelf.Count).toBe(3);
      expect(legacySelf.VisibleReactors).toHaveLength(1);
      expect(legacySelf.VisibleReactors[0]!.DisplayName).toBe('You');
      expect(legacySelf.FallbackSummary).toBe('+2 others');

      // M6: Namesake collision guard — two users named "Chris Lee" with distinct IDs/emails never both match as "You".
      const namesakeBucket = BuildReactionHovercardModel(
        {
          Emoji: '👍',
          ReactionType: 'like',
          Count: 2,
          ReactedByMe: true,
          Users: [
            { ID: 'u-chris-1', Name: 'Chris Lee', Email: 'chris.1@cheese-federation.org' },
            { ID: 'u-chris-2', Name: 'Chris Lee', Email: 'chris.2@cheese-federation.org' },
          ],
        },
        { CurrentUserID: 'u-chris-1', CurrentUserAddress: 'chris.1@cheese-federation.org', CurrentUserName: 'Chris Lee' },
      );
      expect(namesakeBucket.VisibleReactors).toHaveLength(2);
      expect(namesakeBucket.VisibleReactors[0]!.IsSelf).toBe(true);
      expect(namesakeBucket.VisibleReactors[0]!.DisplayName).toBe('You');
      expect(namesakeBucket.VisibleReactors[1]!.IsSelf).toBe(false);
      expect(namesakeBucket.VisibleReactors[1]!.DisplayName).toBe('Chris Lee');

      // Distinct anonymous "Someone" entries are not collapsed into one row.
      const anonBucket = BuildReactionHovercardModel({
        Emoji: '🔥',
        ReactionType: 'fire',
        Count: 2,
        ReactedByMe: false,
        Users: [{ Name: 'Someone' }, { Name: 'Someone' }],
      });
      expect(anonBucket.VisibleReactors).toHaveLength(2);

      // Multi-emoji summary exposes ShowTabs=true and total count.
      const summary = BuildReactionHovercardSummary(
        [
          { Emoji: '👍', ReactionType: 'like', Count: 2, ReactedByMe: true, Users: [{ Name: 'You' }, { Name: 'Marco' }] },
          { Emoji: '❤️', ReactionType: 'heart', Count: 1, ReactedByMe: false, Users: [{ Name: 'Elena' }] },
        ],
        'heart',
      );
      expect(summary.ShowTabs).toBe(true);
      expect(summary.TotalCount).toBe(3);
      expect(summary.ActiveReactionType).toBe('heart');
    });
  });
});
