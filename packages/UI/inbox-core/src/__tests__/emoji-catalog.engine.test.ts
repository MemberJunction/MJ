import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_RECENT_EMOJIS,
  FilterRecentEmojis,
  GetEmojiCatalog,
  GetEmojiCatalogByCategory,
  INBOX_EMOJI_CATALOG,
  INBOX_EMOJI_CATEGORIES,
  LookupEmojiEntry,
  RecordRecentEmoji,
  SearchEmojiCatalog,
} from '../engines/emoji-catalog.engine.js';

describe('Inbox Emoji Catalog L0 Engine', () => {
  it('provides a rich curated workplace catalog (~160-200 emojis) across all 5 categories with unique shortcodes', () => {
    expect(INBOX_EMOJI_CATEGORIES.map((c) => c.Key)).toEqual([
      'smileys',
      'gestures',
      'celebration',
      'objects',
      'symbols',
    ]);
    expect(INBOX_EMOJI_CATALOG.length).toBeGreaterThanOrEqual(160);
    expect(INBOX_EMOJI_CATALOG.length).toBeLessThanOrEqual(220);

    for (const cat of INBOX_EMOJI_CATEGORIES) {
      const items = GetEmojiCatalogByCategory(cat.Key);
      expect(items.length).toBeGreaterThanOrEqual(25);
    }

    const shortcodes = new Set(INBOX_EMOJI_CATALOG.map((e) => e.Shortcode.toLowerCase()));
    expect(shortcodes.size).toBe(INBOX_EMOJI_CATALOG.length);
  });

  it('filters instantly by name, shortcode, keyword, and exact emoji with strong relevance ranking', () => {
    expect(SearchEmojiCatalog('party').map((e) => e.Emoji)).toEqual(
      expect.arrayContaining(['🎉', '🥳']),
    );
    expect(SearchEmojiCatalog('thumbs')[0]!.Emoji).toBe('👍');
    expect(SearchEmojiCatalog('fire')[0]!.Emoji).toBe('🔥');
    expect(SearchEmojiCatalog('check')[0]!.Emoji).toBe('✅');
    expect(SearchEmojiCatalog('rocket')[0]!.Emoji).toBe('🚀');
    expect(SearchEmojiCatalog('heart').map((e) => e.Emoji)).toContain('❤️');
    expect(SearchEmojiCatalog('eyes')[0]!.Emoji).toBe('👀');
    expect(SearchEmojiCatalog('clap')[0]!.Emoji).toBe('👏');
    expect(SearchEmojiCatalog('🚀')[0]!.Shortcode).toBe('rocket');
    expect(SearchEmojiCatalog('nonexistent-xyz-emoji')).toEqual([]);
  });

  it('respects restricted provider allowlists and synthesizes entries for custom provider emojis', () => {
    const restricted = ['👍', '❤️', '🧀'];
    const catalog = GetEmojiCatalog(restricted);
    expect(catalog.map((e) => e.Emoji)).toEqual(['👍', '❤️', '🧀']);
    expect(catalog[0]!.Name).toBe('Thumbs up');
    expect(catalog[2]!.Name).toBe('🧀');

    const searchParty = SearchEmojiCatalog('party', restricted);
    expect(searchParty).toEqual([]);

    const searchHeart = SearchEmojiCatalog('heart', restricted);
    expect(searchHeart.map((e) => e.Emoji)).toEqual(['❤️']);
  });

  it('maintains deduplicated MRU recent emojis across variation selectors and filters against allowlists', () => {
    let recents: string[] = [];
    recents = RecordRecentEmoji(recents, '🎉');
    recents = RecordRecentEmoji(recents, '🚀');
    recents = RecordRecentEmoji(recents, '❤'); // variation-selector-less heart -> canonical ❤️
    expect(recents).toEqual(['❤️', '🚀', '🎉']);

    // Re-selecting 🎉 moves it to the front without duplicating
    recents = RecordRecentEmoji(recents, '🎉');
    expect(recents).toEqual(['🎉', '❤️', '🚀']);

    // Capped cleanly at DEFAULT_MAX_RECENT_EMOJIS
    let many: string[] = [];
    for (const entry of INBOX_EMOJI_CATALOG.slice(0, DEFAULT_MAX_RECENT_EMOJIS + 5)) {
      many = RecordRecentEmoji(many, entry.Emoji);
    }
    expect(many).toHaveLength(DEFAULT_MAX_RECENT_EMOJIS);

    // Restricted allowlist strips disallowed recents
    expect(FilterRecentEmojis(['🎉', '🚀', '❤️', '👍'], ['👍', '❤️'])).toEqual(['❤️', '👍']);
  });

  it('looks up entries by Unicode emoji, variation-stripped emoji, and Slack shortcode', () => {
    expect(LookupEmojiEntry('🎉')?.Shortcode).toBe('tada');
    expect(LookupEmojiEntry(':tada:')?.Emoji).toBe('🎉');
    expect(LookupEmojiEntry('❤')?.Emoji).toBe('❤️');
    expect(LookupEmojiEntry('rocket')?.Emoji).toBe('🚀');
    expect(LookupEmojiEntry('face_with_hand_over_mouth')?.Emoji).toBe('🤭');
    expect(LookupEmojiEntry('star-struck')?.Emoji).toBe('🤩');
    expect(LookupEmojiEntry('pink_heart')?.Emoji).toBe('🩷');
    expect(LookupEmojiEntry('heart_on_fire')?.Emoji).toBe('❤️‍🔥');
    expect(LookupEmojiEntry('unknown_custom_shortcode')).toBeUndefined();
  });

  it('uses valid Slack shortcode syntax for every catalog entry (table-driven)', () => {
    for (const entry of INBOX_EMOJI_CATALOG) {
      expect(entry.Shortcode).toMatch(/^[a-z0-9_+-]+$/);
      expect(LookupEmojiEntry(entry.Shortcode)?.Emoji).toBe(entry.Emoji);
    }
  });
});
